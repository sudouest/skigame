import * as THREE from 'three';
import { clamp, clampFinite, lerp, smoothstep } from '../../core/math';
import {
  createDeckSurfaceOut,
  createMountainSampleOut,
  evaluateDeckSurfaceAt,
  type ReadonlySimState,
  type SpineView,
} from '../../sim/contracts';
import { evaluateSkiRampDeckY } from './models/skiRampModel';

const SKI_CONTACT_HALF_WIDTH = 0.07;
const SKI_CONTACT_HALF_LEN = 0.775;
const SKI_EDGE_BASE_CLEARANCE = 0.012;
const MOCK_TERRAIN_MISMATCH_M = 0.75;
const RAGDOLL_TERRAIN_MISMATCH_M = 1.6;

// 7 Verlet particles (flat Float32Array[21] layout: 3 floats per particle)
export const RAGDOLL_PARTICLE_COUNT = 7;
export const RP_PELVIS = 0;
export const RP_CHEST = 1;
export const RP_HEAD = 2;
export const RP_LEFT_FOOT = 3;
export const RP_RIGHT_FOOT = 4;
export const RP_LEFT_HAND = 5;
export const RP_RIGHT_HAND = 6;

// Canonical bone lengths at visualScale = 1.0 (matching SkierRig rest geometry)
const L_SPINE = 0.72;
const L_NECK = 0.24;
const L_LEG = 0.44;
const L_ARM = 0.42;

const RAD_PELVIS = 0.22;
const RAD_CHEST = 0.24;
const RAD_HEAD = 0.24;
const RAD_FOOT = 0.06;
const RAD_HAND = 0.12;

const PARTICLE_RADII = [
  RAD_PELVIS,
  RAD_CHEST,
  RAD_HEAD,
  RAD_FOOT,
  RAD_FOOT,
  RAD_HAND,
  RAD_HAND,
] as const;

const RAGDOLL_GRAVITY = 22.0;
const RAGDOLL_MAX_SUBSTEP_DT = 1 / 120;
const RAGDOLL_CONSTRAINT_ITERS = 6;

export interface SkierSurfaceEvalOut {
  y: number;
  normalX: number;
  normalY: number;
  normalZ: number;
}

export function createSkierSurfaceEvalOut(): SkierSurfaceEvalOut {
  return { y: 0, normalX: 0, normalY: 1, normalZ: 0 };
}

export interface SkiConformedPoseOut {
  worldY: number;
  pitchRad: number;
  rollRad: number;
  valid: boolean;
}

export function createSkiConformedPoseOut(): SkiConformedPoseOut {
  return { worldY: 0, pitchRad: 0, rollRad: 0, valid: false };
}

export interface RagdollInitialWorldPoints {
  readonly pelvis: THREE.Vector3;
  readonly chest: THREE.Vector3;
  readonly head: THREE.Vector3;
  readonly leftFoot: THREE.Vector3;
  readonly rightFoot: THREE.Vector3;
  readonly leftHand: THREE.Vector3;
  readonly rightHand: THREE.Vector3;
  readonly leftSkiQuat: THREE.Quaternion;
  readonly rightSkiQuat: THREE.Quaternion;
}

export interface RagdollPoseOutput {
  readonly pelvisLocal: THREE.Vector3;
  readonly upperBodyLocalQuat: THREE.Quaternion;
  readonly headRelQuat: THREE.Quaternion;
  readonly leftHipLocal: THREE.Vector3;
  readonly rightHipLocal: THREE.Vector3;
  readonly leftLegLocalQuat: THREE.Quaternion;
  readonly rightLegLocalQuat: THREE.Quaternion;
  readonly leftArmRelQuat: THREE.Quaternion;
  readonly rightArmRelQuat: THREE.Quaternion;
  readonly leftSkiLocal: THREE.Vector3;
  readonly rightSkiLocal: THREE.Vector3;
  readonly leftSkiLocalQuat: THREE.Quaternion;
  readonly rightSkiLocalQuat: THREE.Quaternion;
}

// Module-level zero-allocation scratch instances
const _mountainOut = createMountainSampleOut();
const _deckOut = createDeckSurfaceOut();
const _surfTmp = createSkierSurfaceEvalOut();
const _rampEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _rampNormalVec = new THREE.Vector3();
const _skiEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _skiMat = new THREE.Matrix4();

const _up = new THREE.Vector3(0, 1, 0);
const _down = new THREE.Vector3(0, -1, 0);
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vD = new THREE.Vector3();
const _tRight = new THREE.Vector3();
const _tUp = new THREE.Vector3();
const _tFwd = new THREE.Vector3();
const _basisMat = new THREE.Matrix4();
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _invRootQuat = new THREE.Quaternion();
const _invTorsoQuat = new THREE.Quaternion();
const _rootYAxis = new THREE.Vector3(0, 1, 0);

const MAX_NEARBY_RAMPS = 16;
const _spinesScratch: SpineView[] = [];
const _nearbyRampIndices = new Int32Array(MAX_NEARBY_RAMPS);
let _nearbyRampCount = 0;
let _activeSpines: readonly SpineView[] | undefined;

const SKI_CONTACT_POINTS_X = [0, 0, 0, -SKI_CONTACT_HALF_WIDTH, SKI_CONTACT_HALF_WIDTH, -SKI_CONTACT_HALF_WIDTH, SKI_CONTACT_HALF_WIDTH] as const;
const SKI_CONTACT_POINTS_Z = [0, -0.39, 0.39, -SKI_CONTACT_HALF_LEN, -SKI_CONTACT_HALF_LEN, SKI_CONTACT_HALF_LEN, SKI_CONTACT_HALF_LEN] as const;

/**
 * Pre-collects candidate trail spines and nearby ski ramps once per skier/ragdoll step
 * so subsequent height/surface queries avoid rescanning all spines and ramps. Zero allocations.
 */
export function prepareSkierSurfaceContext(
  cx: number,
  cz: number,
  radiusM: number,
  simState: ReadonlySimState,
): void {
  const field = simState.mountainField;
  _activeSpines = undefined;
  if (typeof field.collectSpinesInBounds === 'function') {
    _spinesScratch.length = 0;
    field.collectSpinesInBounds(
      cx - radiusM,
      cx + radiusM,
      cz - radiusM,
      cz + radiusM,
      12,
      _spinesScratch,
    );
    if (_spinesScratch.length > 0) {
      _activeSpines = _spinesScratch;
    }
  }

  const ramps = simState.entities.ramps;
  _nearbyRampCount = 0;
  for (let i = 0; i < ramps.count; i++) {
    const maxSpan = ramps.width[i]! * 0.5 + ramps.length[i]! * 0.5 + 1.0 + radiusM;
    const dx = cx - ramps.posX[i]!;
    const dz = cz - ramps.posZ[i]!;
    if (dx * dx + dz * dz <= maxSpan * maxSpan && _nearbyRampCount < MAX_NEARBY_RAMPS) {
      _nearbyRampIndices[_nearbyRampCount++] = i;
    }
  }
}

function evaluateSkiRampHitY(
  ramps: ReadonlySimState['entities']['ramps'],
  i: number,
  wx: number,
  wz: number,
  bestY: number,
  refY: number,
): number {
  const rx = ramps.posX[i]!;
  const ry = ramps.posY[i]!;
  const rz = ramps.posZ[i]!;
  const w = ramps.width[i]!;
  const h = ramps.height[i]!;
  const l = ramps.length[i]!;
  const maxSpan = w * 0.5 + l * 0.5 + 1.0;
  const dx = wx - rx;
  const dz = wz - rz;
  if (dx * dx + dz * dz > maxSpan * maxSpan) return Number.NaN;

  const yaw = ramps.yawRad[i]!;
  const pitch = ramps.pitchRad[i]!;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);

  const localX = dx * cosY - dz * sinY;
  if (Math.abs(localX) > w * 0.5 + 0.08) return Number.NaN;

  const zHoriz = dx * sinY + dz * cosY;
  const slope = h / Math.max(1e-4, l);
  const denom = cosP - slope * sinP;
  if (denom <= 0.15) return Number.NaN;

  const localZ = (zHoriz - 0.5 * h * sinP) / denom;
  if (Math.abs(localZ) > l * 0.5 + 0.05) return Number.NaN;

  const localY = clamp(evaluateSkiRampDeckY(localZ, h, l), 0, h);
  const rampWorldY = ry + localY * cosP - localZ * sinP;
  if (rampWorldY >= bestY - 0.15 && Math.abs(rampWorldY - refY) <= 1.35) {
    return rampWorldY;
  }
  return Number.NaN;
}

function evaluateSkierSurfaceYFast(
  wx: number,
  wz: number,
  refY: number,
  simState: ReadonlySimState,
  useContext: boolean,
): number {
  let bestY = simState.mountainField.evaluateHeight(wx, wz, useContext ? _activeSpines : undefined);

  const ramps = simState.entities.ramps;
  const loopCount = useContext ? _nearbyRampCount : ramps.count;
  for (let n = 0; n < loopCount; n++) {
    const i = useContext ? _nearbyRampIndices[n]! : n;
    const rampWorldY = evaluateSkiRampHitY(ramps, i, wx, wz, bestY, refY);
    if (Number.isFinite(rampWorldY)) {
      bestY = rampWorldY;
    }
  }

  const decks = simState.entities.decks;
  if (
    decks.count > 0 &&
    evaluateDeckSurfaceAt(wx, wz, refY, decks, _deckOut, 1.6, 1.6) &&
    _deckOut.heightY >= bestY - 0.15
  ) {
    bestY = _deckOut.heightY;
  }

  return bestY;
}

function evaluateSkierSurfaceInternal(
  wx: number,
  wz: number,
  refY: number,
  simState: ReadonlySimState,
  out: SkierSurfaceEvalOut,
  useContext: boolean,
): SkierSurfaceEvalOut {
  simState.mountainField.evaluate(wx, wz, _mountainOut, useContext ? _activeSpines : undefined);
  let bestY = _mountainOut.heightY;
  let bestNx = _mountainOut.normalX;
  let bestNy = _mountainOut.normalY;
  let bestNz = _mountainOut.normalZ;

  const ramps = simState.entities.ramps;
  const loopCount = useContext ? _nearbyRampCount : ramps.count;
  for (let n = 0; n < loopCount; n++) {
    const i = useContext ? _nearbyRampIndices[n]! : n;
    const rampWorldY = evaluateSkiRampHitY(ramps, i, wx, wz, bestY, refY);
    if (Number.isFinite(rampWorldY)) {
      bestY = rampWorldY;
      const slope = ramps.height[i]! / Math.max(1e-4, ramps.length[i]!);
      _rampNormalVec.set(0, 1, slope).normalize();
      _rampEuler.set(ramps.pitchRad[i]!, ramps.yawRad[i]!, 0, 'YXZ');
      _rampNormalVec.applyEuler(_rampEuler);
      bestNx = _rampNormalVec.x;
      bestNy = _rampNormalVec.y;
      bestNz = _rampNormalVec.z;
    }
  }

  const decks = simState.entities.decks;
  if (
    decks.count > 0 &&
    evaluateDeckSurfaceAt(wx, wz, refY, decks, _deckOut, 1.6, 1.6) &&
    _deckOut.heightY >= bestY - 0.15
  ) {
    bestY = _deckOut.heightY;
    bestNx = _deckOut.normalX;
    bestNy = _deckOut.normalY;
    bestNz = _deckOut.normalZ;
  }

  const len = Math.hypot(bestNx, bestNy, bestNz);
  if (len > 1e-5 && Number.isFinite(len)) {
    out.y = bestY;
    out.normalX = bestNx / len;
    out.normalY = bestNy / len;
    out.normalZ = bestNz / len;
  } else {
    out.y = bestY;
    out.normalX = 0;
    out.normalY = 1;
    out.normalZ = 0;
  }
  return out;
}

function quatFromUnitVectorsSafe(from: THREE.Vector3, to: THREE.Vector3, out: THREE.Quaternion): void {
  const dot = from.dot(to);
  if (dot < -0.9999) {
    out.set(1, 0, 0, 0);
    return;
  }
  out.setFromUnitVectors(from, to);
}

/**
 * Evaluates terrain + active ski ramp deck surface height and upward normal at world `(wx, wz)`.
 * Zero allocations.
 */
export function evaluateSkierSurface(
  wx: number,
  wz: number,
  refY: number,
  simState: ReadonlySimState,
  out: SkierSurfaceEvalOut,
): SkierSurfaceEvalOut {
  return evaluateSkierSurfaceInternal(wx, wz, refY, simState, out, false);
}

/**
 * Convenience wrapper returning only surface elevation at `(wx, wz)`.
 * Uses height-only terrain evaluation (zero wasted normal taps). Zero allocations.
 */
export function evaluateSkierSurfaceY(
  wx: number,
  wz: number,
  refY: number,
  simState: ReadonlySimState,
): number {
  return evaluateSkierSurfaceYFast(wx, wz, refY, simState, false);
}

/**
 * Fits a single ski's pitch, cross-slope bank + carve roll, and minimum non-penetrating center Y
 * across all 7 bottom sole contact points (center, fore/aft mid, and 4 sole corners).
 * Zero allocations.
 */
export function solveConformedSkiPose(
  cx: number,
  cz: number,
  worldYaw: number,
  visualScale: number,
  carveEdgeRad: number,
  refPosY: number,
  simState: ReadonlySimState,
  out: SkiConformedPoseOut,
  reuseSurfaceContext = false,
): SkiConformedPoseOut {
  const s = visualScale > 0 && Number.isFinite(visualScale) ? visualScale : 1.0;
  const fwdX = -Math.sin(worldYaw);
  const fwdZ = -Math.cos(worldYaw);
  const rightX = Math.cos(worldYaw);
  const rightZ = -Math.sin(worldYaw);
  const halfLen = SKI_CONTACT_HALF_LEN * s;

  if (!reuseSurfaceContext) {
    prepareSkierSurfaceContext(cx, cz, halfLen + 0.5, simState);
  }

  evaluateSkierSurfaceInternal(cx, cz, refPosY, simState, _surfTmp, true);
  const yMid = _surfTmp.y;
  const mnx = _surfTmp.normalX;
  const mny = _surfTmp.normalY;
  const mnz = _surfTmp.normalZ;

  // Guard synthetic unit tests whose mock mountainField doesn't match currSkier.groundY
  if (!Number.isFinite(yMid) || Math.abs(yMid - refPosY) > MOCK_TERRAIN_MISMATCH_M) {
    out.valid = false;
    out.worldY = refPosY;
    out.pitchRad = 0;
    out.rollRad = 0;
    return out;
  }

  const yTip = evaluateSkierSurfaceYFast(cx + fwdX * halfLen, cz + fwdZ * halfLen, refPosY, simState, true);
  const yTail = evaluateSkierSurfaceYFast(cx - fwdX * halfLen, cz - fwdZ * halfLen, refPosY, simState, true);

  const safeTip = Number.isFinite(yTip) ? yTip : yMid;
  const safeTail = Number.isFinite(yTail) ? yTail : yMid;
  const pitchRad = clamp(Math.atan2(safeTip - safeTail, 2 * halfLen), -0.85, 0.78);

  const dotRight = mnx * rightX + mnz * rightZ;
  const terrainBankRad = clamp(Math.atan2(-dotRight, Math.max(0.35, mny)), -0.65, 0.65);
  const rollRad = clamp(terrainBankRad + carveEdgeRad, -0.85, 0.85);

  _skiEuler.set(pitchRad, worldYaw, rollRad, 'YXZ');
  _skiMat.makeRotationFromEuler(_skiEuler);
  const me = _skiMat.elements;

  // Point 0 is (0, 0) which is already yMid; check remaining 6 fore/aft/corner sole points
  let requiredCenterY = yMid;
  for (let i = 1; i < SKI_CONTACT_POINTS_X.length; i++) {
    const lx = SKI_CONTACT_POINTS_X[i]! * s;
    const lz = SKI_CONTACT_POINTS_Z[i]! * s;
    // y_local = 0 for all sole points -> M * (lx, 0, lz)
    const wxOffset = me[0]! * lx + me[8]! * lz;
    const wyOffset = me[1]! * lx + me[9]! * lz;
    const wzOffset = me[2]! * lx + me[10]! * lz;
    const sy = evaluateSkierSurfaceYFast(cx + wxOffset, cz + wzOffset, refPosY, simState, true);
    if (Number.isFinite(sy)) {
      const candidateY = sy - wyOffset;
      if (candidateY > requiredCenterY) {
        requiredCenterY = candidateY;
      }
    }
  }

  out.valid = true;
  out.pitchRad = pitchRad;
  out.rollRad = rollRad;
  out.worldY = requiredCenterY + SKI_EDGE_BASE_CLEARANCE * s;
  return out;
}

/** Clears module-level surface context scratch references so pruned spines can be GC'd. */
export function clearSkierSurfaceContext(): void {
  _spinesScratch.length = 0;
  _activeSpines = undefined;
  _nearbyRampCount = 0;
}

/**
 * 7-particle Verlet ragdoll with per-particle snow collision, tumbling skis,
 * and late-wipeout gather & push-up motorization for seamless stand-up recovery.
 * Zero per-frame heap allocations.
 */
export class SkierRagdoll {
  private readonly pos = new Float32Array(RAGDOLL_PARTICLE_COUNT * 3);
  private readonly prev = new Float32Array(RAGDOLL_PARTICLE_COUNT * 3);
  private readonly target = new Float32Array(RAGDOLL_PARTICLE_COUNT * 3);
  private readonly cachedGroundX = new Float32Array(RAGDOLL_PARTICLE_COUNT);
  private readonly cachedGroundZ = new Float32Array(RAGDOLL_PARTICLE_COUNT);
  private readonly cachedGroundY = new Float32Array(RAGDOLL_PARTICLE_COUNT);
  private readonly cachedGroundValid = new Uint8Array(RAGDOLL_PARTICLE_COUNT);

  private readonly torsoRight = new THREE.Vector3(1, 0, 0);
  private readonly headOffsetDir = new THREE.Vector3(0, 1, 0);
  private torsoSpinVel = 0;
  private lastSubstepDt = RAGDOLL_MAX_SUBSTEP_DT;
  private active = false;

  readonly output: RagdollPoseOutput = {
    pelvisLocal: new THREE.Vector3(),
    upperBodyLocalQuat: new THREE.Quaternion(),
    headRelQuat: new THREE.Quaternion(),
    leftHipLocal: new THREE.Vector3(),
    rightHipLocal: new THREE.Vector3(),
    leftLegLocalQuat: new THREE.Quaternion(),
    rightLegLocalQuat: new THREE.Quaternion(),
    leftArmRelQuat: new THREE.Quaternion(),
    rightArmRelQuat: new THREE.Quaternion(),
    leftSkiLocal: new THREE.Vector3(),
    rightSkiLocal: new THREE.Vector3(),
    leftSkiLocalQuat: new THREE.Quaternion(),
    rightSkiLocalQuat: new THREE.Quaternion(),
  };

  private readonly leftSkiWorldQuat = new THREE.Quaternion();
  private readonly rightSkiWorldQuat = new THREE.Quaternion();

  get isActive(): boolean {
    return this.active;
  }

  reset(): void {
    clearSkierSurfaceContext();
    this.active = false;
    this.torsoSpinVel = 0;
    this.lastSubstepDt = RAGDOLL_MAX_SUBSTEP_DT;
    this.torsoRight.set(1, 0, 0);
    this.headOffsetDir.set(0, 1, 0);
    this.leftSkiWorldQuat.identity();
    this.rightSkiWorldQuat.identity();
    this.pos.fill(0);
    this.prev.fill(0);
    this.target.fill(0);
    this.cachedGroundValid.fill(0);
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    if (!this.active) return;
    for (let i = 0; i < RAGDOLL_PARTICLE_COUNT; i++) {
      const b = i * 3;
      this.pos[b] = this.pos[b]! - dx;
      this.pos[b + 1] = this.pos[b + 1]! - dy;
      this.pos[b + 2] = this.pos[b + 2]! - dz;
      this.prev[b] = this.prev[b]! - dx;
      this.prev[b + 1] = this.prev[b + 1]! - dy;
      this.prev[b + 2] = this.prev[b + 2]! - dz;
    }
    this.cachedGroundValid.fill(0);
  }

  getParticleWorldPosition(idx: number, out: THREE.Vector3): THREE.Vector3 {
    const b = idx * 3;
    return out.set(this.pos[b]!, this.pos[b + 1]!, this.pos[b + 2]!);
  }

  activate(
    simState: ReadonlySimState,
    visualScale: number,
    preVelX: number,
    preVelY: number,
    preVelZ: number,
    initial: RagdollInitialWorldPoints,
    headingRad: number,
  ): void {
    const s = visualScale > 0 && Number.isFinite(visualScale) ? visualScale : 1.0;
    this.active = true;

    this.setParticle(RP_PELVIS, initial.pelvis);
    this.setParticle(RP_CHEST, initial.chest);
    this.setParticle(RP_HEAD, initial.head);
    this.setParticle(RP_LEFT_FOOT, initial.leftFoot);
    this.setParticle(RP_RIGHT_FOOT, initial.rightFoot);
    this.setParticle(RP_LEFT_HAND, initial.leftHand);
    this.setParticle(RP_RIGHT_HAND, initial.rightHand);

    this.leftSkiWorldQuat.copy(initial.leftSkiQuat);
    this.rightSkiWorldQuat.copy(initial.rightSkiQuat);
    this.torsoRight.set(Math.cos(headingRad), 0, -Math.sin(headingRad)).normalize();

    // Deterministic crash tumble hash from impact position
    const seed =
      Math.sin(initial.pelvis.x * 12.9898 + initial.pelvis.z * 78.233 + simState.elapsedSec * 3.17) *
      43758.5453;
    const h0 = seed - Math.floor(seed);
    const h1 = ((seed * 1.618) - Math.floor(seed * 1.618)) * 2 - 1;
    const tumbleDir = h0 < 0.5 ? -1 : 1;
    this.torsoSpinVel = tumbleDir * (4.2 + Math.abs(h1) * 3.5);

    const horizSpd = Math.hypot(preVelX, preVelZ);
    const horizCap = horizSpd > 11.5 ? 11.5 / horizSpd : 1.0;
    const baseVx = (Number.isFinite(preVelX) ? preVelX : 0) * horizCap;
    const baseVy = clamp(Number.isFinite(preVelY) ? preVelY : 0, -4, 4) + 2.8;
    const baseVz = (Number.isFinite(preVelZ) ? preVelZ : 0) * horizCap;

    const rightX = Math.cos(headingRad);
    const rightZ = -Math.sin(headingRad);
    const fwdX = -Math.sin(headingRad);
    const fwdZ = -Math.cos(headingRad);

    // Inject articulated angular whip per body segment at canonical substep dtRef (BUG-ENT-01)
    const dtRef = RAGDOLL_MAX_SUBSTEP_DT;
    this.lastSubstepDt = dtRef;
    this.cachedGroundValid.fill(0);
    this.addImpulse(RP_PELVIS, baseVx, baseVy, baseVz, dtRef);
    this.addImpulse(
      RP_CHEST,
      baseVx + fwdX * 2.4 + rightX * tumbleDir * 2.2,
      baseVy + 1.4,
      baseVz + fwdZ * 2.4 + rightZ * tumbleDir * 2.2,
      dtRef,
    );
    this.addImpulse(
      RP_HEAD,
      baseVx + fwdX * 3.1 + rightX * tumbleDir * 2.8,
      baseVy + 1.7,
      baseVz + fwdZ * 3.1 + rightZ * tumbleDir * 2.8,
      dtRef,
    );
    this.addImpulse(
      RP_LEFT_FOOT,
      baseVx - fwdX * 1.6 - rightX * (1.8 + 0.5 * s),
      baseVy + 0.6,
      baseVz - fwdZ * 1.6 - rightZ * (1.8 + 0.5 * s),
      dtRef,
    );
    this.addImpulse(
      RP_RIGHT_FOOT,
      baseVx - fwdX * 1.2 + rightX * (1.8 + 0.5 * s),
      baseVy + 1.0,
      baseVz - fwdZ * 1.2 + rightZ * (1.8 + 0.5 * s),
      dtRef,
    );
    this.addImpulse(
      RP_LEFT_HAND,
      baseVx + fwdX * 2.0 - rightX * 3.8,
      baseVy + 2.2,
      baseVz + fwdZ * 2.0 - rightZ * 3.8,
      dtRef,
    );
    this.addImpulse(
      RP_RIGHT_HAND,
      baseVx + fwdX * 2.0 + rightX * 3.8,
      baseVy + 2.0,
      baseVz + fwdZ * 2.0 + rightZ * 3.8,
      dtRef,
    );

    // Enforce initial ground clearance immediately on activation
    prepareSkierSurfaceContext(initial.pelvis.x, initial.pelvis.z, 4.5 * s, simState);
    try {
      this.enforceGroundContacts(simState, s, initial.pelvis.y, 0.0, true);
    } finally {
      clearSkierSurfaceContext();
    }
  }

  step(
    frameDtSec: number,
    simState: ReadonlySimState,
    visualScale: number,
    anchorX: number,
    anchorY: number,
    anchorZ: number,
    headingRad: number,
    wipeoutProgress: number,
  ): RagdollPoseOutput {
    const s = visualScale > 0 && Number.isFinite(visualScale) ? visualScale : 1.0;
    const safeDt = clampFinite(frameDtSec, 0, 0.05, 0);
    const progress = clampFinite(wipeoutProgress, 0, 1, 0);

    // Pre-collect spines & nearby ramps once for the entire ragdoll step (PERF-ENT-03)
    prepareSkierSurfaceContext(anchorX, anchorZ, 4.5 * s, simState);
    try {
      this.cachedGroundValid.fill(0);

      // Stand-up / gather phase begins at 62% of wipeout duration (suppressed while awaiting helicopter hoist)
      const suppressGather = simState.airlift.active && simState.airlift.phase === 'approach';
      const gatherBlend = suppressGather ? 0 : smoothstep(0.62, 0.88, progress);
      const standBlend = suppressGather ? 0 : smoothstep(0.76, 1.0, progress);

      // Update target stand-up pose around Jolt's anchor position only when gather motor is active
      if (gatherBlend > 1e-3) {
        this.computeGatherTargets(
          simState,
          s,
          anchorX,
          anchorY,
          anchorZ,
          headingRad,
          gatherBlend,
          standBlend,
        );
      }

      // Skip integration on sub-0.1ms frames so Float32 (pos - prev) ULP quantization never kills or explodes velocity
      if (safeDt > 1e-4) {
        const substeps = Math.max(1, Math.ceil(safeDt / RAGDOLL_MAX_SUBSTEP_DT));
        const h = safeDt / substeps;
        // Rescale Verlet (pos - prev) displacement when substep duration changes (BUG-ENT-01)
        if (this.lastSubstepDt > 1e-6 && Math.abs(h - this.lastSubstepDt) > 1e-7) {
          const velScale = h / this.lastSubstepDt;
          for (let i = 0; i < RAGDOLL_PARTICLE_COUNT; i++) {
            const b = i * 3;
            this.prev[b] = this.pos[b]! - (this.pos[b]! - this.prev[b]!) * velScale;
            this.prev[b + 1] = this.pos[b + 1]! - (this.pos[b + 1]! - this.prev[b + 1]!) * velScale;
            this.prev[b + 2] = this.pos[b + 2]! - (this.pos[b + 2]! - this.prev[b + 2]!) * velScale;
          }
        }
        this.lastSubstepDt = h;

        const airDamp = Math.exp(-1.15 * h);
      const anchorK = lerp(18.0, 44.0, standBlend);

      for (let step = 0; step < substeps; step++) {
        const isLastSubstep = step === substeps - 1;
        // 1. Verlet integration + anchor tether + stand-up motorization
        for (let i = 0; i < RAGDOLL_PARTICLE_COUNT; i++) {
          const b = i * 3;
          const px = this.pos[b]!;
          const py = this.pos[b + 1]!;
          const pz = this.pos[b + 2]!;
          const vx = (px - this.prev[b]!) * airDamp;
          const vy = (py - this.prev[b + 1]!) * airDamp;
          const vz = (pz - this.prev[b + 2]!) * airDamp;

          this.prev[b] = px;
          this.prev[b + 1] = py;
          this.prev[b + 2] = pz;

          let nx = px + vx;
          let ny = py + vy - RAGDOLL_GRAVITY * h * h;
          let nz = pz + vz;

          // Keep pelvis loosely centered on Jolt's solid-deflecting wipeout capsule
          if (i === RP_PELVIS) {
            const targetPelvisY = anchorY + lerp(0.32, 0.42, standBlend) * s;
            const pull = 1 - Math.exp(-anchorK * h);
            nx = lerp(nx, anchorX, pull * 0.45);
            ny = lerp(ny, targetPelvisY, pull * 0.35);
            nz = lerp(nz, anchorZ, pull * 0.45);
          }

          // Motorized gather/push-up target springs in late wipeout
          if (gatherBlend > 1e-3) {
            const motorRate =
              i === RP_LEFT_HAND || i === RP_RIGHT_HAND
                ? lerp(10.0, 26.0, standBlend)
                : lerp(14.0, 34.0, standBlend);
            const motorAlpha = clamp(gatherBlend * (1 - Math.exp(-motorRate * h)), 0, 0.85);
            nx = lerp(nx, this.target[b]!, motorAlpha);
            ny = lerp(ny, this.target[b + 1]!, motorAlpha);
            nz = lerp(nz, this.target[b + 2]!, motorAlpha);
          }

          this.pos[b] = nx;
          this.pos[b + 1] = ny;
          this.pos[b + 2] = nz;
        }

        // 2. Iterative bilateral bone & anatomical min-distance constraints + snow collision
        for (let iter = 0; iter < RAGDOLL_CONSTRAINT_ITERS; iter++) {
          this.solveConstraints(s);
          const isFinalPass = isLastSubstep && iter === RAGDOLL_CONSTRAINT_ITERS - 1;
          this.enforceGroundContacts(simState, s, anchorY, 0.78, isFinalPass);
        }
      }

      // Spin torso facing smoothly during tumble, then align toward skier heading on stand-up
      this.torsoSpinVel *= Math.exp(-1.6 * safeDt);
      const targetRightX = Math.cos(headingRad);
      const targetRightZ = -Math.sin(headingRad);
      if (gatherBlend < 0.5) {
        _qA.setFromAxisAngle(_up, this.torsoSpinVel * safeDt * (1 - gatherBlend));
        this.torsoRight.applyQuaternion(_qA).normalize();
      } else {
        _vA.set(targetRightX, 0, targetRightZ);
        this.torsoRight.lerp(_vA, clamp(safeDt * 10.0 * gatherBlend, 0, 1)).normalize();
      }
    }

      // 3. Convert solved 7-particle state into SkierRoot local transforms
      return this.buildRigOutput(simState, s, anchorX, anchorY, anchorZ, headingRad, safeDt, gatherBlend, standBlend);
    } finally {
      clearSkierSurfaceContext();
    }
  }

  private setParticle(idx: number, v: THREE.Vector3): void {
    const b = idx * 3;
    this.pos[b] = v.x;
    this.pos[b + 1] = v.y;
    this.pos[b + 2] = v.z;
    this.prev[b] = v.x;
    this.prev[b + 1] = v.y;
    this.prev[b + 2] = v.z;
  }

  private addImpulse(idx: number, vx: number, vy: number, vz: number, dtRef: number): void {
    const b = idx * 3;
    this.prev[b] = this.pos[b]! - vx * dtRef;
    this.prev[b + 1] = this.pos[b + 1]! - vy * dtRef;
    this.prev[b + 2] = this.pos[b + 2]! - vz * dtRef;
  }

  private enforceDistance(a: number, b: number, restLen: number, minOnly = false, stiffness = 1.0): void {
    const ba = a * 3;
    const bb = b * 3;
    const dx = this.pos[bb]! - this.pos[ba]!;
    const dy = this.pos[bb + 1]! - this.pos[ba + 1]!;
    const dz = this.pos[bb + 2]! - this.pos[ba + 2]!;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1e-6) {
      this.pos[bb + 1] = this.pos[bb + 1]! + restLen * 0.5;
      this.pos[ba + 1] = this.pos[ba + 1]! - restLen * 0.5;
      return;
    }
    if (minOnly && dist >= restLen) return;
    const diff = ((dist - restLen) / dist) * 0.5 * stiffness;
    const ox = dx * diff;
    const oy = dy * diff;
    const oz = dz * diff;
    this.pos[ba] = this.pos[ba]! + ox;
    this.pos[ba + 1] = this.pos[ba + 1]! + oy;
    this.pos[ba + 2] = this.pos[ba + 2]! + oz;
    this.pos[bb] = this.pos[bb]! - ox;
    this.pos[bb + 1] = this.pos[bb + 1]! - oy;
    this.pos[bb + 2] = this.pos[bb + 2]! - oz;
  }

  private solveConstraints(s: number): void {
    // Primary skeleton bilateral lengths
    this.enforceDistance(RP_PELVIS, RP_CHEST, L_SPINE * s, false, 1.0);
    this.enforceDistance(RP_CHEST, RP_HEAD, L_NECK * s, false, 1.0);

    // Derive torsoRight & torsoUp orthonormal frame to locate hip/shoulder sockets
    const px = this.pos[RP_PELVIS * 3]!;
    const py = this.pos[RP_PELVIS * 3 + 1]!;
    const pz = this.pos[RP_PELVIS * 3 + 2]!;
    const cx = this.pos[RP_CHEST * 3]!;
    const cy = this.pos[RP_CHEST * 3 + 1]!;
    const cz = this.pos[RP_CHEST * 3 + 2]!;

    _tUp.set(cx - px, cy - py, cz - pz);
    if (_tUp.lengthSq() < 1e-6) _tUp.set(0, 1, 0);
    _tUp.normalize();

    _tRight.copy(this.torsoRight);
    _tRight.addScaledVector(_tUp, -_tRight.dot(_tUp));
    if (_tRight.lengthSq() < 1e-5) {
      _tRight.set(1, 0, 0).addScaledVector(_tUp, -_tUp.x);
      if (_tRight.lengthSq() < 1e-5) _tRight.set(0, 0, 1);
    }
    _tRight.normalize();

    // Leg & arm bilateral tethers relative to actual hip/shoulder sockets
    const hipOffY = 0.05 * s;
    this.solveSocketLimb(
      RP_LEFT_FOOT,
      px - _tRight.x * 0.15 * s + _tUp.x * hipOffY,
      py - _tRight.y * 0.15 * s + _tUp.y * hipOffY,
      pz - _tRight.z * 0.15 * s + _tUp.z * hipOffY,
      L_LEG * s,
    );
    this.solveSocketLimb(
      RP_RIGHT_FOOT,
      px + _tRight.x * 0.15 * s + _tUp.x * hipOffY,
      py + _tRight.y * 0.15 * s + _tUp.y * hipOffY,
      pz + _tRight.z * 0.15 * s + _tUp.z * hipOffY,
      L_LEG * s,
    );
    this.solveSocketLimb(
      RP_LEFT_HAND,
      px - _tRight.x * 0.34 * s + _tUp.x * 0.62 * s,
      py - _tRight.y * 0.34 * s + _tUp.y * 0.62 * s,
      pz - _tRight.z * 0.34 * s + _tUp.z * 0.62 * s,
      L_ARM * s,
    );
    this.solveSocketLimb(
      RP_RIGHT_HAND,
      px + _tRight.x * 0.34 * s + _tUp.x * 0.62 * s,
      py + _tRight.y * 0.34 * s + _tUp.y * 0.62 * s,
      pz + _tRight.z * 0.34 * s + _tUp.z * 0.62 * s,
      L_ARM * s,
    );

    // Anatomical minimum separations prevent body parts collapsing inside each other
    this.enforceDistance(RP_PELVIS, RP_HEAD, 0.74 * (L_SPINE + L_NECK) * s, true, 0.9);
    this.enforceDistance(RP_LEFT_FOOT, RP_RIGHT_FOOT, 0.30 * s, true, 0.8);
    this.enforceDistance(RP_LEFT_HAND, RP_PELVIS, 0.34 * s, true, 0.7);
    this.enforceDistance(RP_RIGHT_HAND, RP_PELVIS, 0.34 * s, true, 0.7);
  }

  private solveSocketLimb(limbIdx: number, sx: number, sy: number, sz: number, restLen: number): void {
    const b = limbIdx * 3;
    const dx = this.pos[b]! - sx;
    const dy = this.pos[b + 1]! - sy;
    const dz = this.pos[b + 2]! - sz;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1e-6) {
      this.pos[b + 1] = sy - restLen;
      return;
    }
    const scale = restLen / dist;
    // Apply 78% correction directly to limb endpoint so torso keeps strong rigidity
    this.pos[b] = lerp(this.pos[b]!, sx + dx * scale, 0.78);
    this.pos[b + 1] = lerp(this.pos[b + 1]!, sy + dy * scale, 0.78);
    this.pos[b + 2] = lerp(this.pos[b + 2]!, sz + dz * scale, 0.78);
  }

  private enforceGroundContacts(
    simState: ReadonlySimState,
    s: number,
    anchorY: number,
    frictionKeep: number,
    finalPass = false,
  ): void {
    for (let i = 0; i < RAGDOLL_PARTICLE_COUNT; i++) {
      const b = i * 3;
      const px = this.pos[b]!;
      const py = this.pos[b + 1]!;
      const pz = this.pos[b + 2]!;
      const radius = PARTICLE_RADII[i]! * s;

      let groundY: number;
      let reuseCached = false;
      if (this.cachedGroundValid[i] === 1) {
        const dcx = px - this.cachedGroundX[i]!;
        const dcz = pz - this.cachedGroundZ[i]!;
        const distSq = dcx * dcx + dcz * dcz;
        const cachedY = this.cachedGroundY[i]!;
        if (finalPass) {
          // Final pass: verify exact surface height if near snow and moved > 5 mm in XZ;
          // disable the 12 cm airborne bypass near ramps where deck height jumps sharply.
          reuseCached =
            distSq <= 0.000025 ||
            (_nearbyRampCount === 0 && distSq <= 0.0144 && py > cachedY + radius + 0.25);
        } else {
          // Intermediate solver passes: reuse cached height within 8 cm (or 15 cm when well airborne)
          reuseCached =
            distSq <= 0.0064 || (distSq <= 0.0225 && py > cachedY + radius + 0.35);
        }
      }

      if (reuseCached) {
        groundY = this.cachedGroundY[i]!;
      } else {
        const rawY = evaluateSkierSurfaceYFast(px, pz, anchorY, simState, true);
        groundY =
          Number.isFinite(rawY) && Math.abs(rawY - anchorY) <= RAGDOLL_TERRAIN_MISMATCH_M
            ? rawY
            : anchorY;
        this.cachedGroundX[i] = px;
        this.cachedGroundZ[i] = pz;
        this.cachedGroundY[i] = groundY;
        this.cachedGroundValid[i] = 1;
      }
      const minY = groundY + radius;

      if (py < minY) {
        const vx = px - this.prev[b]!;
        const vy = py - this.prev[b + 1]!;
        const vz = pz - this.prev[b + 2]!;
        this.pos[b + 1] = minY;
        if (frictionKeep > 0) {
          this.prev[b] = px - vx * frictionKeep;
          this.prev[b + 2] = pz - vz * frictionKeep;
          // Small restitution on snow impact
          this.prev[b + 1] = minY + Math.max(0, -vy) * 0.14;
        } else {
          this.prev[b + 1] = minY;
        }
      }
    }
  }

  private computeGatherTargets(
    simState: ReadonlySimState,
    s: number,
    anchorX: number,
    anchorY: number,
    anchorZ: number,
    headingRad: number,
    gatherBlend: number,
    standBlend: number,
  ): void {
    const rightX = Math.cos(headingRad);
    const rightZ = -Math.sin(headingRad);
    const fwdX = -Math.sin(headingRad);
    const fwdZ = -Math.cos(headingRad);

    const rawAnchorY = evaluateSkierSurfaceYFast(anchorX, anchorZ, anchorY, simState, true);
    const groundY =
      Number.isFinite(rawAnchorY) && Math.abs(rawAnchorY - anchorY) <= RAGDOLL_TERRAIN_MISMATCH_M
        ? rawAnchorY
        : anchorY;

    // Feet gather underneath on the snow surface; hands brace beside hips during push-up then lift ready
    const footSpread = lerp(0.28, 0.22, standBlend) * s;
    const lfx = anchorX - rightX * footSpread;
    const lfz = anchorZ - rightZ * footSpread;
    const rfx = anchorX + rightX * footSpread;
    const rfz = anchorZ + rightZ * footSpread;
    const lfy = evaluateSkierSurfaceYFast(lfx, lfz, groundY, simState, true);
    const rfy = evaluateSkierSurfaceYFast(rfx, rfz, groundY, simState, true);
    const safeLfy = Number.isFinite(lfy) && Math.abs(lfy - groundY) <= 1.2 ? lfy : groundY;
    const safeRfy = Number.isFinite(rfy) && Math.abs(rfy - groundY) <= 1.2 ? rfy : groundY;

    const pelvisH = lerp(0.26, 0.38, standBlend) * s;
    const torsoLeanFwd = lerp(0.32, 0.14, standBlend) * s;
    const chestH = pelvisH + lerp(0.54, 0.68, standBlend) * s;
    const headH = chestH + L_NECK * s;

    this.setTarget(RP_LEFT_FOOT, lfx, safeLfy + 0.06 * s, lfz);
    this.setTarget(RP_RIGHT_FOOT, rfx, safeRfy + 0.06 * s, rfz);
    this.setTarget(RP_PELVIS, anchorX, groundY + pelvisH, anchorZ);
    this.setTarget(
      RP_CHEST,
      anchorX + fwdX * torsoLeanFwd,
      groundY + chestH,
      anchorZ + fwdZ * torsoLeanFwd,
    );
    this.setTarget(
      RP_HEAD,
      anchorX + fwdX * (torsoLeanFwd + 0.06 * s),
      groundY + headH,
      anchorZ + fwdZ * (torsoLeanFwd + 0.06 * s),
    );

    // Hands plant low beside body during push-up (standBlend ~ 0..0.5), then rise to pole-ready height
    const pushDown = smoothstep(0.0, 0.45, gatherBlend) * (1 - smoothstep(0.45, 1.0, standBlend));
    const handLat = lerp(0.48, 0.44, standBlend) * s;
    const handFwd = lerp(0.10, 0.04, standBlend) * s;
    const handYOffset = lerp(0.22, 0.62, standBlend) * (1 - pushDown * 0.55) * s;

    this.setTarget(
      RP_LEFT_HAND,
      anchorX - rightX * handLat + fwdX * handFwd,
      groundY + handYOffset,
      anchorZ - rightZ * handLat + fwdZ * handFwd,
    );
    this.setTarget(
      RP_RIGHT_HAND,
      anchorX + rightX * handLat + fwdX * handFwd,
      groundY + handYOffset,
      anchorZ + rightZ * handLat + fwdZ * handFwd,
    );
  }

  private setTarget(idx: number, x: number, y: number, z: number): void {
    const b = idx * 3;
    this.target[b] = x;
    this.target[b + 1] = y;
    this.target[b + 2] = z;
  }

  private worldToRootLocal(
    wx: number,
    wy: number,
    wz: number,
    ax: number,
    ay: number,
    az: number,
    invScale: number,
    out: THREE.Vector3,
  ): THREE.Vector3 {
    out.set((wx - ax) * invScale, (wy - ay) * invScale, (wz - az) * invScale);
    return out.applyQuaternion(_invRootQuat);
  }

  private buildRigOutput(
    simState: ReadonlySimState,
    s: number,
    ax: number,
    ay: number,
    az: number,
    headingRad: number,
    dt: number,
    gatherBlend: number,
    standBlend: number,
  ): RagdollPoseOutput {
    const invScale = 1 / s;
    _invRootQuat.setFromAxisAngle(_rootYAxis, -headingRad);

    // 1. Orthonormal torso frame in world space -> SkierRoot local upperBodyLocalQuat
    const px = this.pos[RP_PELVIS * 3]!;
    const py = this.pos[RP_PELVIS * 3 + 1]!;
    const pz = this.pos[RP_PELVIS * 3 + 2]!;
    const cx = this.pos[RP_CHEST * 3]!;
    const cy = this.pos[RP_CHEST * 3 + 1]!;
    const cz = this.pos[RP_CHEST * 3 + 2]!;

    _tUp.set(cx - px, cy - py, cz - pz);
    if (_tUp.lengthSq() < 1e-6) _tUp.set(0, 1, 0);
    _tUp.normalize();

    _tRight.copy(this.torsoRight);
    _tRight.addScaledVector(_tUp, -_tRight.dot(_tUp));
    if (_tRight.lengthSq() < 1e-5) {
      _tRight.set(1, 0, 0).addScaledVector(_tUp, -_tUp.x);
      if (_tRight.lengthSq() < 1e-5) _tRight.set(0, 0, 1);
    }
    _tRight.normalize();
    // Forward is -Z in local frame, so +Z = tRight x tUp
    _tFwd.crossVectors(_tRight, _tUp).normalize();
    _tRight.crossVectors(_tUp, _tFwd).normalize();

    _basisMat.makeBasis(_tRight, _tUp, _tFwd);
    _qA.setFromRotationMatrix(_basisMat); // torso world quat
    this.output.upperBodyLocalQuat.copy(_invRootQuat).multiply(_qA);
    _invTorsoQuat.copy(_qA).invert();

    this.worldToRootLocal(px, py, pz, ax, ay, az, invScale, this.output.pelvisLocal);

    // 2. Head relative orientation clamped within anatomical neck cone
    _vA
      .set(
        this.pos[RP_HEAD * 3]! - cx,
        this.pos[RP_HEAD * 3 + 1]! - cy,
        this.pos[RP_HEAD * 3 + 2]! - cz,
      );
    if (_vA.lengthSq() < 1e-6) _vA.copy(_tUp);
    _vA.normalize();
    _vA.applyQuaternion(_invTorsoQuat).normalize();
    // Clamp tilt <= ~42 deg (y >= 0.74) relative to torso up
    if (_vA.y < 0.74) {
      const horiz = Math.hypot(_vA.x, _vA.z);
      const horizScale = horiz > 1e-5 ? Math.sqrt(1 - 0.74 * 0.74) / horiz : 0;
      _vA.set(_vA.x * horizScale, 0.74, _vA.z * horizScale);
    }
    this.headOffsetDir.lerp(_vA, clamp(dt * 18 + 0.35, 0, 1)).normalize();
    quatFromUnitVectorsSafe(_up, this.headOffsetDir, this.output.headRelQuat);

    // 3. Hip positions & leg orientations in SkierRoot local frame
    const hipOffY = 0.05 * s;
    const lHipWx = px - _tRight.x * 0.15 * s + _tUp.x * hipOffY;
    const lHipWy = py - _tRight.y * 0.15 * s + _tUp.y * hipOffY;
    const lHipWz = pz - _tRight.z * 0.15 * s + _tUp.z * hipOffY;
    const rHipWx = px + _tRight.x * 0.15 * s + _tUp.x * hipOffY;
    const rHipWy = py + _tRight.y * 0.15 * s + _tUp.y * hipOffY;
    const rHipWz = pz + _tRight.z * 0.15 * s + _tUp.z * hipOffY;

    this.worldToRootLocal(lHipWx, lHipWy, lHipWz, ax, ay, az, invScale, this.output.leftHipLocal);
    this.worldToRootLocal(rHipWx, rHipWy, rHipWz, ax, ay, az, invScale, this.output.rightHipLocal);

    const lfx = this.pos[RP_LEFT_FOOT * 3]!;
    const lfy = this.pos[RP_LEFT_FOOT * 3 + 1]!;
    const lfz = this.pos[RP_LEFT_FOOT * 3 + 2]!;
    _vB.set(lfx - lHipWx, lfy - lHipWy, lfz - lHipWz);
    if (_vB.lengthSq() < 1e-6) _vB.set(0, -1, 0);
    _vB.normalize().applyQuaternion(_invRootQuat);
    quatFromUnitVectorsSafe(_down, _vB, this.output.leftLegLocalQuat);

    const rfx = this.pos[RP_RIGHT_FOOT * 3]!;
    const rfy = this.pos[RP_RIGHT_FOOT * 3 + 1]!;
    const rfz = this.pos[RP_RIGHT_FOOT * 3 + 2]!;
    _vB.set(rfx - rHipWx, rfy - rHipWy, rfz - rHipWz);
    if (_vB.lengthSq() < 1e-6) _vB.set(0, -1, 0);
    _vB.normalize().applyQuaternion(_invRootQuat);
    quatFromUnitVectorsSafe(_down, _vB, this.output.rightLegLocalQuat);

    // 4. Arm orientations relative to upperBodyGroup
    const lShWx = px - _tRight.x * 0.34 * s + _tUp.x * 0.62 * s;
    const lShWy = py - _tRight.y * 0.34 * s + _tUp.y * 0.62 * s;
    const lShWz = pz - _tRight.z * 0.34 * s + _tUp.z * 0.62 * s;
    _vC
      .set(
        this.pos[RP_LEFT_HAND * 3]! - lShWx,
        this.pos[RP_LEFT_HAND * 3 + 1]! - lShWy,
        this.pos[RP_LEFT_HAND * 3 + 2]! - lShWz,
      );
    if (_vC.lengthSq() < 1e-6) _vC.set(-0.3, -1, 0);
    _vC.normalize().applyQuaternion(_invTorsoQuat);
    quatFromUnitVectorsSafe(_down, _vC, this.output.leftArmRelQuat);

    const rShWx = px + _tRight.x * 0.34 * s + _tUp.x * 0.62 * s;
    const rShWy = py + _tRight.y * 0.34 * s + _tUp.y * 0.62 * s;
    const rShWz = pz + _tRight.z * 0.34 * s + _tUp.z * 0.62 * s;
    _vC
      .set(
        this.pos[RP_RIGHT_HAND * 3]! - rShWx,
        this.pos[RP_RIGHT_HAND * 3 + 1]! - rShWy,
        this.pos[RP_RIGHT_HAND * 3 + 2]! - rShWz,
      );
    if (_vC.lengthSq() < 1e-6) _vC.set(0.3, -1, 0);
    _vC.normalize().applyQuaternion(_invTorsoQuat);
    quatFromUnitVectorsSafe(_down, _vC, this.output.rightArmRelQuat);

    // 5. Attached skis at left/right feet, ground-clamped at both tip and tail
    this.solveRagdollSki(
      simState,
      s,
      ax,
      ay,
      az,
      lfx,
      lfy,
      lfz,
      this.output.leftLegLocalQuat,
      headingRad,
      -0.35,
      dt,
      gatherBlend,
      standBlend,
      this.leftSkiWorldQuat,
      this.output.leftSkiLocal,
      this.output.leftSkiLocalQuat,
    );
    this.solveRagdollSki(
      simState,
      s,
      ax,
      ay,
      az,
      rfx,
      rfy,
      rfz,
      this.output.rightLegLocalQuat,
      headingRad,
      0.35,
      dt,
      gatherBlend,
      standBlend,
      this.rightSkiWorldQuat,
      this.output.rightSkiLocal,
      this.output.rightSkiLocalQuat,
    );

    return this.output;
  }

  private solveRagdollSki(
    simState: ReadonlySimState,
    s: number,
    ax: number,
    ay: number,
    az: number,
    footX: number,
    footY: number,
    footZ: number,
    legLocalQuat: THREE.Quaternion,
    headingRad: number,
    tumbleSplaySign: number,
    dt: number,
    gatherBlend: number,
    standBlend: number,
    worldQuatState: THREE.Quaternion,
    outLocalPos: THREE.Vector3,
    outLocalQuat: THREE.Quaternion,
  ): void {
    // Target ski quaternion: tumbled splay aligned near terrain early -> clean heading aligned on gather
    const rawFootY = evaluateSkierSurfaceYFast(footX, footZ, ay, simState, true);
    const groundY =
      Number.isFinite(rawFootY) && Math.abs(rawFootY - ay) <= RAGDOLL_TERRAIN_MISMATCH_M
        ? rawFootY
        : ay;

    // Align ski forward direction with heading + subtle leg-driven splay during tumble
    const yaw = headingRad + tumbleSplaySign * (1 - gatherBlend) * 0.55;
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const halfLen = SKI_CONTACT_HALF_LEN * s;
    const yTip = evaluateSkierSurfaceYFast(footX + fwdX * halfLen, footZ + fwdZ * halfLen, groundY, simState, true);
    const yTail = evaluateSkierSurfaceYFast(footX - fwdX * halfLen, footZ - fwdZ * halfLen, groundY, simState, true);
    const safeTip = Number.isFinite(yTip) && Math.abs(yTip - groundY) <= 1.5 ? yTip : groundY;
    const safeTail = Number.isFinite(yTail) && Math.abs(yTail - groundY) <= 1.5 ? yTail : groundY;
    const slopePitch = clamp(Math.atan2(safeTip - safeTail, 2 * halfLen), -0.85, 0.78);

    // When foot is airborne during tumble, tilt ski dynamically with leg angle; flatten onto slope as it approaches snow
    const clearance = Math.max(0, footY - 0.08 * s - groundY);
    const airTilt = clamp(clearance * 1.4, 0, 1) * (1 - gatherBlend);
    _vD.set(0, -1, 0).applyQuaternion(legLocalQuat);
    const legPitch = clamp(-_vD.z * 0.55 * airTilt, -0.5, 0.5);
    const roll = tumbleSplaySign * 0.42 * airTilt;

    _skiEuler.set(slopePitch + legPitch, yaw, roll, 'YXZ');
    _qB.setFromEuler(_skiEuler);
    if (dt > 0) {
      const rate = lerp(12.0, 22.0, standBlend);
      worldQuatState.slerp(_qB, clamp(1 - Math.exp(-rate * dt), 0, 1));
    } else {
      worldQuatState.copy(_qB);
    }

    // Lift ski center vertically if either tip or tail sole corner dips below terrain
    // Point 0 is (0, 0) which is already groundY; check remaining 6 fore/aft/corner sole points
    _skiMat.makeRotationFromQuaternion(worldQuatState);
    const me = _skiMat.elements;
    let skiWorldY = Math.max(footY - 0.04 * s, groundY + SKI_EDGE_BASE_CLEARANCE * s);
    for (let i = 1; i < SKI_CONTACT_POINTS_X.length; i++) {
      const lx = SKI_CONTACT_POINTS_X[i]! * s;
      const lz = SKI_CONTACT_POINTS_Z[i]! * s;
      const wxOff = me[0]! * lx + me[8]! * lz;
      const wyOff = me[1]! * lx + me[9]! * lz;
      const wzOff = me[2]! * lx + me[10]! * lz;
      const sy = evaluateSkierSurfaceYFast(footX + wxOff, footZ + wzOff, groundY, simState, true);
      const safeSy = Number.isFinite(sy) && Math.abs(sy - groundY) <= RAGDOLL_TERRAIN_MISMATCH_M ? sy : groundY;
      const req = safeSy - wyOff + SKI_EDGE_BASE_CLEARANCE * s;
      if (req > skiWorldY) skiWorldY = req;
    }

    const invScale = 1 / s;
    _invRootQuat.setFromAxisAngle(_rootYAxis, -headingRad);
    this.worldToRootLocal(footX, skiWorldY, footZ, ax, ay, az, invScale, outLocalPos);
    outLocalQuat.copy(_invRootQuat).multiply(worldQuatState);
  }
}
