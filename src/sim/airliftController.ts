import type { EventBus } from '../core/eventBus';
import { clamp, lerp, lerpAngle, smootherstep, smoothstep } from '../core/math';
import { GOAL_STOP_TARGET_S } from '../content/campaignLevels';
import type { GameplayTuning } from '../content/gameplayTuning';
import type { SkierDef } from '../content/types';
import type { CameraRig } from './cameraRig';
import {
  createSpineFrameOut,
  STRUCTURE_RECOVERY_AIRLIFT,
  STRUCTURE_RECOVERY_LOCAL,
  type AirliftPhase,
  type SimEventMap,
  type SpineFrameOut,
  type SurfaceSample,
} from './contracts';
import type { EntityPools } from './entityPools';
import type { MountainField } from './mountainField';
import type { WorldContactSolver } from './physics/worldContactSolver';
import {
  CHASM_TRAP_DEPTH_FRACTION,
  copySkierPose,
  type MutableSkierPose,
  type SkiPhysics,
} from './skiPhysics';
import type { MountainSurfaceSampler } from './surfaceSampler';
import type { TrailWindow } from './trailWindow';

const AIRLIFT_DEPART_SEC = 1.25;
const AIRLIFT_HELI_OFFSET_Y_M = 6.8;
const AIRLIFT_CRUISE_CLEARANCE_M = 9.0;

export interface MutableAirliftState {
  active: boolean;
  phase: AirliftPhase;
  progress: number;
  phaseProgress: number;
  startX: number;
  startY: number;
  startZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  heliX: number;
  heliY: number;
  heliZ: number;
  heliYawRad: number;
  heliPitchRad: number;
  heliBankRad: number;
  cableLengthM: number;
  flareActive: boolean;
}

export interface AirliftSimState {
  skierState: 'skiing' | 'wipeout' | 'recovering' | 'airlift';
  readonly prevSkier: MutableSkierPose;
  readonly currSkier: MutableSkierPose;
  readonly surfaceSample: SurfaceSample;
  wipeoutTimerSec: number;
  wipeoutDurationSec: number;
  invulnerableTimerSec: number;
  invulnerableDurationSec: number;
  readonly airlift: MutableAirliftState;
}

export interface AirliftControllerDeps {
  readonly state: AirliftSimState;
  readonly trailWindow: TrailWindow;
  readonly mountainField: MountainField;
  readonly surfaceSampler: MountainSurfaceSampler;
  readonly pools: EntityPools;
  readonly physics: SkiPhysics;
  readonly contactSolver: WorldContactSolver;
  readonly cameraRig: CameraRig;
  readonly eventBus: EventBus<SimEventMap>;
  readonly gameplayTuning: GameplayTuning;
  readonly initialSkierDef: SkierDef;
  readonly findOverlappingStructure: (
    wx: number,
    wy: number,
    wz: number,
    extraRadius: number,
    recoveryModeFilter?: number,
  ) => number;
  readonly nudgeClearOfNearbyHazards: (curr: { posX: number; posZ: number }) => void;
  readonly triggerRescueWipeout: (
    hazardId: 'chasm_fall' | 'off_piste',
    speedRetention: number,
  ) => void;
}

/**
 * Pure headless helicopter airlift rescue & wipeout recovery controller owned by
 * `SkiSimulation`. Coordinates chasm/off-piste rescue timers, local stand-up recovery,
 * and the `approach -> hoist -> transit -> dropoff -> depart` airlift state machine.
 */
export class AirliftController {
  private readonly state: AirliftSimState;
  private readonly trailWindow: TrailWindow;
  private readonly mountainField: MountainField;
  private readonly surfaceSampler: MountainSurfaceSampler;
  private readonly pools: EntityPools;
  private readonly physics: SkiPhysics;
  private readonly contactSolver: WorldContactSolver;
  private readonly cameraRig: CameraRig;
  private readonly eventBus: EventBus<SimEventMap>;
  private readonly gameplayTuning: GameplayTuning;
  private readonly findOverlappingStructure: AirliftControllerDeps['findOverlappingStructure'];
  private readonly nudgeClearOfNearbyHazards: AirliftControllerDeps['nudgeClearOfNearbyHazards'];
  private readonly triggerRescueWipeout: AirliftControllerDeps['triggerRescueWipeout'];

  private skierDef: SkierDef;
  private wipeoutRecoveryMode: 'local' | 'safeX' = 'local';
  private chasmTrapTimerSec = 0;
  private offPisteTrapTimerSec = 0;
  private phaseTimerSec = 0;
  private targetSegmentId = -1;
  private targetS = 0;
  private approachStartX = 0;
  private approachStartY = 0;
  private approachStartZ = 0;
  private departOriginX = 0;
  private departOriginY = 0;
  private departOriginZ = 0;

  private readonly recoverFrameScratch: SpineFrameOut = createSpineFrameOut();
  private readonly structurePushScratch: { x: number; z: number } = { x: 0, z: 0 };
  private readonly evRecovered = {
    worldX: 0,
    worldY: 0,
    worldZ: 0,
    invulnerableSec: 0,
  };

  constructor(deps: AirliftControllerDeps) {
    this.state = deps.state;
    this.trailWindow = deps.trailWindow;
    this.mountainField = deps.mountainField;
    this.surfaceSampler = deps.surfaceSampler;
    this.pools = deps.pools;
    this.physics = deps.physics;
    this.contactSolver = deps.contactSolver;
    this.cameraRig = deps.cameraRig;
    this.eventBus = deps.eventBus;
    this.gameplayTuning = deps.gameplayTuning;
    this.skierDef = deps.initialSkierDef;
    this.findOverlappingStructure = deps.findOverlappingStructure;
    this.nudgeClearOfNearbyHazards = deps.nudgeClearOfNearbyHazards;
    this.triggerRescueWipeout = deps.triggerRescueWipeout;
  }

  setSkierDef(skierDef: SkierDef): void {
    this.skierDef = skierDef;
  }

  resetAll(): void {
    this.wipeoutRecoveryMode = 'local';
    this.chasmTrapTimerSec = 0;
    this.offPisteTrapTimerSec = 0;
    this.phaseTimerSec = 0;
    this.targetSegmentId = -1;
    this.targetS = 0;
    this.resetAirliftState();
  }

  resetTrapTimers(): void {
    this.chasmTrapTimerSec = 0;
    this.offPisteTrapTimerSec = 0;
  }

  onWipeoutStarted(recoveryMode: 'local' | 'safeX'): void {
    this.wipeoutRecoveryMode = recoveryMode;
    if (recoveryMode === 'safeX') {
      this.beginAirliftApproach(this.state.currSkier);
    }
  }

  checkChasmAndOffPisteRescue(
    dt: number,
    suppressHazards: boolean,
    alreadyWipedOut: boolean,
  ): boolean {
    const curr = this.state.currSkier;
    const surf = this.state.surfaceSample;
    let triggeredWipeout = alreadyWipedOut;

    // Relative-relief chasm fall hazard bypasses invulnerability and triggers safeX recovery.
    // Also guard against stalling deep inside a macro-blended chasm bowl (prevents soft-locks!).
    const chasmDrop = surf.macroY - curr.posY;
    if (
      !suppressHazards &&
      !triggeredWipeout &&
      surf.inChasmZone &&
      surf.chasmWipeoutDepth > 0 &&
      chasmDrop >= surf.chasmWipeoutDepth * CHASM_TRAP_DEPTH_FRACTION &&
      (curr.speed < 2.5 || curr.walking)
    ) {
      this.chasmTrapTimerSec += dt;
    } else {
      this.chasmTrapTimerSec = 0;
    }

    if (
      !suppressHazards &&
      !triggeredWipeout &&
      surf.inChasmZone &&
      surf.chasmWipeoutDepth > 0 &&
      (chasmDrop >= surf.chasmWipeoutDepth || this.chasmTrapTimerSec >= 1.0)
    ) {
      this.chasmTrapTimerSec = 0;
      this.triggerRescueWipeout('chasm_fall', 0.0);
      triggeredWipeout = true;
    }

    // Off-piste boundary rescue check: triggers helicopter airlift if far off-trail or bogged down off-piste
    if (!suppressHazards && this.state.invulnerableTimerSec <= 0) {
      const rr = this.gameplayTuning.recoveryAndRescue;
      const edgeOvershoot = surf.valid ? Math.abs(surf.x) - surf.halfWidth : 0;
      if (
        !triggeredWipeout &&
        edgeOvershoot > rr.offPisteSoftRescueM &&
        (curr.speed < 4.5 || curr.walking)
      ) {
        this.offPisteTrapTimerSec += dt;
      } else {
        this.offPisteTrapTimerSec = 0;
      }
      if (
        !triggeredWipeout &&
        (edgeOvershoot > rr.offPisteHardRescueM ||
          this.offPisteTrapTimerSec >= rr.offPisteStallDelaySec)
      ) {
        this.offPisteTrapTimerSec = 0;
        this.triggerRescueWipeout('off_piste', 0.08);
        triggeredWipeout = true;
      }
    } else {
      this.offPisteTrapTimerSec = 0;
    }

    return triggeredWipeout;
  }

  stepWipeoutRecovery(dt: number): void {
    const curr = this.state.currSkier;
    if (this.state.airlift.active && this.state.airlift.phase === 'approach') {
      this.stepAirliftApproach(dt, curr);
    }

    this.state.wipeoutTimerSec = Math.max(0, this.state.wipeoutTimerSec - dt);
    if (this.state.wipeoutTimerSec <= 0) {
      this.recoverFromWipeout();
    }
  }

  stepAirliftCarry(dt: number): void {
    const curr = this.state.currSkier;
    const a = this.state.airlift;
    const rr = this.gameplayTuning.recoveryAndRescue;
    const hoistSec = rr.airliftHoistSec;
    const transitSec = rr.airliftTransitSec;
    const dropoffSec = rr.airliftDropoffSec;
    const carryTotalSec = hoistSec + transitSec + dropoffSec;

    this.phaseTimerSec += dt;
    const t = this.phaseTimerSec;
    const cruiseY = Math.max(a.startY, a.targetY) + AIRLIFT_CRUISE_CLEARANCE_M;
    const hoistEnd = hoistSec;
    const transitEnd = hoistEnd + transitSec;

    let nx = a.startX;
    let ny = a.startY;
    let nz = a.startZ;
    let targetHeliPitch = 0;
    let targetHeliBank = 0;
    let cableM = AIRLIFT_HELI_OFFSET_Y_M;

    if (t < hoistEnd) {
      const u = clamp(t / hoistSec, 0, 1);
      const s = smootherstep(0, 1, u);
      a.phase = 'hoist';
      a.phaseProgress = u;
      nx = a.startX;
      ny = lerp(a.startY, cruiseY, s);
      nz = a.startZ;
      targetHeliPitch = -0.04;
      targetHeliBank = 0;
      cableM = lerp(AIRLIFT_HELI_OFFSET_Y_M + 1.0, AIRLIFT_HELI_OFFSET_Y_M, s);
      a.flareActive = true;
    } else if (t < transitEnd) {
      const u = clamp((t - hoistEnd) / transitSec, 0, 1);
      const s = smootherstep(0, 1, u);
      a.phase = 'transit';
      a.phaseProgress = u;
      const rawX = lerp(a.startX, a.targetX, s);
      const rawZ = lerp(a.startZ, a.targetZ, s);
      this.pushOutOfNearbyStructures(
        rawX,
        rawZ,
        this.skierDef.stats.collisionRadius + 0.5,
        this.structurePushScratch,
      );
      nx = this.structurePushScratch.x;
      nz = this.structurePushScratch.z;
      ny = cruiseY + Math.sin(u * Math.PI) * 1.4;
      targetHeliPitch = -0.22 * Math.sin(u * Math.PI);
      const dirX = a.targetX - a.startX;
      const dirZ = a.targetZ - a.startZ;
      if (dirX * dirX + dirZ * dirZ > 1.0) {
        const flyYaw = Math.atan2(-dirX, -dirZ);
        a.heliYawRad = lerpAngle(a.heliYawRad, flyYaw, clamp(dt * 8, 0, 1));
      }
      targetHeliBank = clamp((a.startX - a.targetX) * 0.015, -0.28, 0.28) * Math.sin(u * Math.PI);
      cableM = AIRLIFT_HELI_OFFSET_Y_M;
      a.flareActive = false;
    } else {
      const u = clamp((t - transitEnd) / dropoffSec, 0, 1);
      const s = smootherstep(0, 1, u);
      a.phase = 'dropoff';
      a.phaseProgress = u;
      nx = a.targetX;
      nz = a.targetZ;
      ny = lerp(cruiseY, a.targetY, s);
      targetHeliPitch = 0.06;
      targetHeliBank = 0;
      cableM = lerp(AIRLIFT_HELI_OFFSET_Y_M, AIRLIFT_HELI_OFFSET_Y_M + 1.2, s);
      a.flareActive = false;
    }

    a.progress = clamp(t / carryTotalSec, 0, 1);
    a.heliX = nx;
    a.heliZ = nz;
    a.heliY = ny + cableM + 0.9;
    a.heliPitchRad = lerp(a.heliPitchRad, targetHeliPitch, clamp(dt * 8, 0, 1));
    a.heliBankRad = lerp(a.heliBankRad, targetHeliBank, clamp(dt * 8, 0, 1));
    a.cableLengthM = cableM;

    curr.posX = nx;
    curr.posY = ny;
    curr.posZ = nz;
    curr.velX = 0;
    curr.velY = 0;
    curr.velZ = 0;
    curr.speed = 0;
    curr.grounded = false;
    curr.walking = false;
    curr.braking = false;
    curr.brakeAmount = 0;
    curr.tuckAmount = 0;

    this.surfaceSampler.sampleSurface(
      curr.posX,
      curr.posZ,
      this.targetSegmentId >= 0 ? this.targetSegmentId : this.trailWindow.curr.id,
      this.targetS,
      this.state.surfaceSample,
    );
    curr.groundY = this.state.surfaceSample.groundY;
    curr.normalX = this.state.surfaceSample.normalX;
    curr.normalY = this.state.surfaceSample.normalY;
    curr.normalZ = this.state.surfaceSample.normalZ;

    const downhillYaw = Math.atan2(
      -this.state.surfaceSample.tangentX,
      -this.state.surfaceSample.tangentZ,
    );
    curr.headingRad = lerpAngle(curr.headingRad, downhillYaw, clamp(dt * 6, 0, 1));
    curr.carveAngleRad = 0;
    curr.pitchRad = 0;

    this.contactSolver.teleportCharacter(curr.posX, curr.posY, curr.posZ, 0, 0, 0);

    if (this.phaseTimerSec >= carryTotalSec) {
      this.finishAirlift();
    }
  }

  stepDepartIfActive(dt: number): void {
    if (
      this.state.skierState !== 'airlift' &&
      this.state.airlift.active &&
      this.state.airlift.phase === 'depart'
    ) {
      this.stepAirliftDepart(dt);
    }
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    if (!this.state.airlift.active) return;
    const a = this.state.airlift;
    a.startX -= dx;
    a.startY -= dy;
    a.startZ -= dz;
    a.targetX -= dx;
    a.targetY -= dy;
    a.targetZ -= dz;
    a.heliX -= dx;
    a.heliY -= dy;
    a.heliZ -= dz;
    this.approachStartX -= dx;
    this.approachStartY -= dy;
    this.approachStartZ -= dz;
    this.departOriginX -= dx;
    this.departOriginY -= dy;
    this.departOriginZ -= dz;
  }

  private resetAirliftState(): void {
    const a = this.state.airlift;
    a.active = false;
    a.phase = 'none';
    a.progress = 0;
    a.phaseProgress = 0;
    a.startX = 0;
    a.startY = 0;
    a.startZ = 0;
    a.targetX = 0;
    a.targetY = 0;
    a.targetZ = 0;
    a.heliX = 0;
    a.heliY = 0;
    a.heliZ = 0;
    a.heliYawRad = 0;
    a.heliPitchRad = 0;
    a.heliBankRad = 0;
    a.cableLengthM = 0;
    a.flareActive = false;
  }

  private beginAirliftApproach(curr: MutableSkierPose): void {
    const surf = this.state.surfaceSample;
    const rightX = Math.cos(curr.headingRad);
    const rightZ = -Math.sin(curr.headingRad);
    const fwdX = surf.valid ? surf.tangentX : -Math.sin(curr.headingRad);
    const fwdZ = surf.valid ? surf.tangentZ : -Math.cos(curr.headingRad);
    const side = surf.x >= 0 ? 1 : -1;

    this.approachStartX = curr.posX + rightX * side * 18 - fwdX * 14;
    this.approachStartY = curr.posY + 24;
    this.approachStartZ = curr.posZ + rightZ * side * 18 - fwdZ * 14;

    const a = this.state.airlift;
    a.active = true;
    a.phase = 'approach';
    a.progress = 0;
    a.phaseProgress = 0;
    a.startX = curr.posX;
    a.startY = curr.posY;
    a.startZ = curr.posZ;
    a.targetX = curr.posX;
    a.targetY = curr.posY;
    a.targetZ = curr.posZ;
    a.heliX = this.approachStartX;
    a.heliY = this.approachStartY;
    a.heliZ = this.approachStartZ;
    a.heliYawRad = Math.atan2(-(curr.posX - a.heliX), -(curr.posZ - a.heliZ));
    a.heliPitchRad = -0.22;
    a.heliBankRad = 0.16 * -side;
    a.cableLengthM = 0;
    a.flareActive = true;
  }

  private stepAirliftApproach(dt: number, curr: MutableSkierPose): void {
    const a = this.state.airlift;
    const dur = Math.max(0.1, this.state.wipeoutDurationSec);
    const u = clamp(1 - this.state.wipeoutTimerSec / dur, 0, 1);
    const s = smootherstep(0, 1, u);

    a.startX = curr.posX;
    a.startY = curr.posY;
    a.startZ = curr.posZ;
    a.phase = 'approach';
    a.progress = 0;
    a.phaseProgress = u;
    a.heliX = lerp(this.approachStartX, curr.posX, s);
    a.heliY = lerp(this.approachStartY, curr.posY + AIRLIFT_HELI_OFFSET_Y_M + 2.5, s);
    a.heliZ = lerp(this.approachStartZ, curr.posZ, s);

    const dirX = curr.posX - a.heliX;
    const dirZ = curr.posZ - a.heliZ;
    if (dirX * dirX + dirZ * dirZ > 0.25) {
      const targetYaw = Math.atan2(-dirX, -dirZ);
      a.heliYawRad = lerpAngle(a.heliYawRad, targetYaw, clamp(dt * 6, 0, 1));
    }
    a.heliPitchRad = lerp(-0.24, 0.04, s);
    a.heliBankRad = lerp(a.heliBankRad, 0, clamp(dt * 5, 0, 1));
    a.cableLengthM = lerp(0, AIRLIFT_HELI_OFFSET_Y_M * 0.75, smoothstep(0.55, 1, u));
    a.flareActive = true;
  }

  private pushOutOfNearbyStructures(
    x: number,
    z: number,
    clearanceM: number,
    out: { x: number; z: number },
  ): void {
    let curX = x;
    let curZ = z;
    const structures = this.pools.structures;
    for (let i = 0; i < structures.count; i++) {
      const sx = structures.posX[i]!;
      const sz = structures.posZ[i]!;
      const maxR = structures.boundingRadius[i]! + clearanceM + 1.0;
      const dx = curX - sx;
      const dz = curZ - sz;
      if (dx * dx + dz * dz > maxR * maxR) continue;

      const yaw = structures.yawRad[i]!;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const lx = dx * cosY - dz * sinY;
      const lz = dx * sinY + dz * cosY;
      const limX = structures.halfWidth[i]! + clearanceM;
      const limZ = structures.halfDepth[i]! + clearanceM;
      if (Math.abs(lx) < limX && Math.abs(lz) < limZ) {
        const penX = limX - Math.abs(lx);
        const penZ = limZ - Math.abs(lz);
        let nextLX = lx;
        let nextLZ = lz;
        if (penX <= penZ) {
          nextLX = lx >= 0 ? limX : -limX;
        } else {
          nextLZ = lz >= 0 ? limZ : -limZ;
        }
        curX = sx + nextLX * cosY + nextLZ * sinY;
        curZ = sz - nextLX * sinY + nextLZ * cosY;
      }
    }
    out.x = curX;
    out.z = curZ;
  }

  private startAirliftCarry(
    targetX: number,
    targetY: number,
    targetZ: number,
    targetSegmentId: number,
    targetS: number,
  ): void {
    const curr = this.state.currSkier;
    const a = this.state.airlift;
    this.state.skierState = 'airlift';
    this.state.wipeoutTimerSec = 0;
    this.phaseTimerSec = 0;
    this.targetSegmentId = targetSegmentId;
    this.targetS = targetS;

    a.active = true;
    a.phase = 'hoist';
    a.progress = 0;
    a.phaseProgress = 0;
    a.startX = curr.posX;
    a.startY = curr.posY;
    a.startZ = curr.posZ;
    a.targetX = targetX;
    a.targetY = targetY;
    a.targetZ = targetZ;
    if (a.heliY < curr.posY + 2.0) {
      a.heliX = curr.posX;
      a.heliY = curr.posY + AIRLIFT_HELI_OFFSET_Y_M + 1.5;
      a.heliZ = curr.posZ;
    }
    a.cableLengthM = Math.max(1.5, a.heliY - (curr.posY + 1.1));
    a.flareActive = true;

    curr.grounded = false;
    curr.walking = false;
    curr.braking = false;
    curr.brakeAmount = 0;
    curr.tuckAmount = 0;
    curr.velX = 0;
    curr.velY = 0;
    curr.velZ = 0;
    curr.speed = 0;
    this.physics.reset();
  }

  private finishAirlift(): void {
    const curr = this.state.currSkier;
    const a = this.state.airlift;

    this.surfaceSampler.sampleSurface(
      a.targetX,
      a.targetZ,
      this.targetSegmentId >= 0 ? this.targetSegmentId : this.trailWindow.curr.id,
      this.targetS,
      this.state.surfaceSample,
    );

    curr.posX = a.targetX;
    curr.posZ = a.targetZ;
    curr.posY = this.state.surfaceSample.groundY;
    curr.groundY = this.state.surfaceSample.groundY;
    curr.normalX = this.state.surfaceSample.normalX;
    curr.normalY = this.state.surfaceSample.normalY;
    curr.normalZ = this.state.surfaceSample.normalZ;
    curr.headingRad = Math.atan2(
      -this.state.surfaceSample.tangentX,
      -this.state.surfaceSample.tangentZ,
    );
    const recoverSpeed = this.gameplayTuning.recoveryAndRescue.airliftRecoverSpeedMps;
    curr.velX = this.state.surfaceSample.tangentX * recoverSpeed;
    curr.velY = this.state.surfaceSample.tangentY * recoverSpeed;
    curr.velZ = this.state.surfaceSample.tangentZ * recoverSpeed;
    curr.speed = recoverSpeed;
    curr.carveAngleRad = 0;
    curr.pitchRad = Math.asin(clamp(this.state.surfaceSample.tangentY, -0.9, 0.9));
    curr.grounded = true;
    curr.braking = false;
    curr.brakeAmount = 0;
    curr.tuckAmount = 0;
    curr.walking = false;
    curr.walkPhaseRad = 0;

    this.physics.reset();
    this.contactSolver.syncWorld(
      curr.posX,
      curr.posY,
      curr.posZ,
      1 / 60,
      this.mountainField,
      this.pools,
      false,
    );
    this.contactSolver.teleportCharacter(
      curr.posX,
      curr.posY,
      curr.posZ,
      curr.velX,
      curr.velY,
      curr.velZ,
    );
    this.physics.syncSolverPose(curr.posX, curr.posY, curr.posZ);
    copySkierPose(curr, this.state.prevSkier);
    this.wipeoutRecoveryMode = 'local';

    this.state.skierState = 'skiing';
    this.state.wipeoutTimerSec = 0;
    this.state.invulnerableDurationSec = this.skierDef.stats.invulnerableSec;
    this.state.invulnerableTimerSec = this.state.invulnerableDurationSec;

    // Transition helicopter into graceful banked climb-out while player is free to ski
    this.phaseTimerSec = 0;
    this.departOriginX = a.heliX;
    this.departOriginY = a.heliY;
    this.departOriginZ = a.heliZ;
    a.active = true;
    a.phase = 'depart';
    a.progress = 1;
    a.phaseProgress = 0;
    a.cableLengthM = 0;
    a.flareActive = false;

    this.evRecovered.worldX = curr.posX;
    this.evRecovered.worldY = curr.posY;
    this.evRecovered.worldZ = curr.posZ;
    this.evRecovered.invulnerableSec = this.state.invulnerableTimerSec;
    this.eventBus.emit('PLAYER_RECOVERED', this.evRecovered);
  }

  private stepAirliftDepart(dt: number): void {
    const a = this.state.airlift;
    this.phaseTimerSec += dt;
    const u = clamp(this.phaseTimerSec / AIRLIFT_DEPART_SEC, 0, 1);
    const s = smootherstep(0, 1, u);

    const side = this.state.surfaceSample.x >= 0 ? -1 : 1;
    const fwdX = -Math.sin(this.state.currSkier.headingRad);
    const fwdZ = -Math.cos(this.state.currSkier.headingRad);
    const rightX = Math.cos(this.state.currSkier.headingRad);
    const rightZ = -Math.sin(this.state.currSkier.headingRad);

    a.phaseProgress = u;
    a.heliX = this.departOriginX + (fwdX * 36 + rightX * side * 32) * s;
    a.heliY = this.departOriginY + 26 * s;
    a.heliZ = this.departOriginZ + (fwdZ * 36 + rightZ * side * 32) * s;
    a.heliPitchRad = -0.26 * s;
    a.heliBankRad = side * 0.34 * s;
    const targetYaw = Math.atan2(-(fwdX + rightX * side), -(fwdZ + rightZ * side));
    a.heliYawRad = lerpAngle(a.heliYawRad, targetYaw, clamp(dt * 6, 0, 1));
    a.cableLengthM = 0;
    a.flareActive = false;

    if (this.phaseTimerSec >= AIRLIFT_DEPART_SEC) {
      this.resetAirliftState();
    }
  }

  private nudgeClearOfLocalStructures(curr: { posX: number; posY: number; posZ: number }): void {
    const structures = this.pools.structures;
    const skierHeight = this.skierDef.stats.skierHeight;
    const minClear = this.skierDef.stats.collisionRadius + 0.95;

    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < structures.count; i++) {
        if (structures.recoveryModes[i] !== STRUCTURE_RECOVERY_LOCAL) continue;
        const sx = structures.posX[i]!;
        const sy = structures.posY[i]!;
        const sz = structures.posZ[i]!;
        const dx = curr.posX - sx;
        const dz = curr.posZ - sz;
        const hw = structures.halfWidth[i]!;
        const hd = structures.halfDepth[i]!;
        const maxR = Math.hypot(hw, hd) + minClear + 0.5;
        if (dx * dx + dz * dz > maxR * maxR) continue;
        if (
          curr.posY > sy + structures.height[i]! + 0.5 ||
          curr.posY + skierHeight < sy - structures.skirtDepth[i]!
        ) {
          continue;
        }

        const yaw = structures.yawRad[i]!;
        const cosY = Math.cos(yaw);
        const sinY = Math.sin(yaw);
        const lx = dx * cosY - dz * sinY;
        const lz = dx * sinY + dz * cosY;
        const limX = hw + minClear;
        const limZ = hd + minClear;
        if (Math.abs(lx) >= limX || Math.abs(lz) >= limZ) continue;

        const side =
          Math.abs(lx) > 0.15
            ? lx >= 0
              ? 1
              : -1
            : this.state.surfaceSample.x >= 0
              ? -1
              : 1;
        const nextLX = side * limX;
        curr.posX = sx + nextLX * cosY + lz * sinY;
        curr.posZ = sz - nextLX * sinY + lz * cosY;
      }
    }
  }

  private recoverFromWipeout(): void {
    this.chasmTrapTimerSec = 0;
    this.offPisteTrapTimerSec = 0;
    const curr = this.state.currSkier;
    const oldX = curr.posX;
    const oldY = curr.posY;
    const oldZ = curr.posZ;
    const surface = this.state.surfaceSample;

    const nearAirliftStructure =
      this.findOverlappingStructure(
        curr.posX,
        curr.posY,
        curr.posZ,
        this.skierDef.stats.collisionRadius + 1.2,
        STRUCTURE_RECOVERY_AIRLIFT,
      ) >= 0;

    const forceSafeX =
      this.wipeoutRecoveryMode === 'safeX' ||
      surface.inChasmZone ||
      surface.normalY < 0.72 ||
      nearAirliftStructure;

    if (!forceSafeX) {
      this.nudgeClearOfNearbyHazards(curr);
      this.nudgeClearOfLocalStructures(curr);
      this.surfaceSampler.sampleSurface(
        curr.posX,
        curr.posZ,
        surface.segmentId,
        surface.s,
        this.state.surfaceSample,
      );
      curr.posY = this.state.surfaceSample.groundY;
    }

    const postLocalNearStructure =
      !forceSafeX &&
      this.findOverlappingStructure(
        curr.posX,
        curr.posY,
        curr.posZ,
        this.skierDef.stats.collisionRadius + 0.35,
      ) >= 0;

    const farOffPiste =
      this.state.surfaceSample.valid &&
      Math.abs(this.state.surfaceSample.x) >
        this.state.surfaceSample.halfWidth +
          this.gameplayTuning.recoveryAndRescue.wipeoutOffPisteRescueM;

    if (
      forceSafeX ||
      this.state.surfaceSample.inChasmZone ||
      this.state.surfaceSample.normalY < 0.72 ||
      postLocalNearStructure ||
      farOffPiste
    ) {
      let seg = this.trailWindow.getActiveSegmentById(surface.segmentId);
      if (!seg || seg.id === this.trailWindow.prev?.id) {
        seg = this.trailWindow.curr;
      }
      const targetS =
        seg.id === surface.segmentId ? clamp(surface.s + 6, 0, Math.max(0, seg.length - 8)) : 8;
      const safeX = seg.sampleSafeX(targetS);
      seg.sampleSpineFrame(targetS, this.recoverFrameScratch);
      const wx = this.recoverFrameScratch.posX + safeX * this.recoverFrameScratch.rightX;
      const wz = this.recoverFrameScratch.posZ + safeX * this.recoverFrameScratch.rightZ;

      this.surfaceSampler.sampleSurface(wx, wz, seg.id, targetS, this.state.surfaceSample);
      const wy = this.state.surfaceSample.groundY;
      this.startAirliftCarry(wx, wy, wz, seg.id, targetS);
      return;
    }

    curr.groundY = this.state.surfaceSample.groundY;
    curr.normalX = this.state.surfaceSample.normalX;
    curr.normalY = this.state.surfaceSample.normalY;
    curr.normalZ = this.state.surfaceSample.normalZ;
    curr.headingRad = Math.atan2(
      -this.state.surfaceSample.tangentX,
      -this.state.surfaceSample.tangentZ,
    );
    const activeSeg = this.trailWindow.getActiveSegmentById(this.state.surfaceSample.segmentId);
    const stopAtGoalChoice =
      Boolean(activeSeg?.isGoalStage) && this.state.surfaceSample.s >= GOAL_STOP_TARGET_S;
    const recoverSpeed = stopAtGoalChoice
      ? 0
      : this.gameplayTuning.recoveryAndRescue.localRecoverSpeedMps;
    curr.velX = this.state.surfaceSample.tangentX * recoverSpeed;
    curr.velY = this.state.surfaceSample.tangentY * recoverSpeed;
    curr.velZ = this.state.surfaceSample.tangentZ * recoverSpeed;
    curr.speed = recoverSpeed;
    curr.carveAngleRad = 0;
    curr.pitchRad = Math.asin(clamp(this.state.surfaceSample.tangentY, -0.9, 0.9));
    curr.grounded = true;
    curr.braking = false;
    curr.brakeAmount = 0;
    curr.tuckAmount = 0;
    curr.walking = false;
    curr.walkPhaseRad = 0;
    this.physics.reset();
    this.contactSolver.syncWorld(
      curr.posX,
      curr.posY,
      curr.posZ,
      1 / 60,
      this.mountainField,
      this.pools,
      false,
    );
    this.contactSolver.teleportCharacter(
      curr.posX,
      curr.posY,
      curr.posZ,
      curr.velX,
      curr.velY,
      curr.velZ,
    );
    this.physics.syncSolverPose(curr.posX, curr.posY, curr.posZ);
    this.wipeoutRecoveryMode = 'local';

    this.state.skierState = 'skiing';
    this.state.wipeoutTimerSec = 0;
    this.state.invulnerableDurationSec = this.skierDef.stats.invulnerableSec;
    this.state.invulnerableTimerSec = this.state.invulnerableDurationSec;

    const jumpDist = Math.hypot(curr.posX - oldX, curr.posY - oldY, curr.posZ - oldZ);
    if (jumpDist > 18) {
      copySkierPose(curr, this.state.prevSkier);
      this.cameraRig.reset(
        curr,
        this.state.surfaceSample,
        this.surfaceSampler,
        0,
        this.pools.structures,
        this.pools.hazards,
        this.trailWindow,
      );
    }

    this.evRecovered.worldX = curr.posX;
    this.evRecovered.worldY = curr.posY;
    this.evRecovered.worldZ = curr.posZ;
    this.evRecovered.invulnerableSec = this.state.invulnerableTimerSec;
    this.eventBus.emit('PLAYER_RECOVERED', this.evRecovered);
  }
}
