import * as THREE from 'three';
import { getSkierDef } from '../../content/characters';
import {
  CHARACTER_SCALE_TUNING,
  extractVisualScale,
  resolveSkierVisualScale,
  type CharacterScaleTuning,
} from '../../content/visibilityTuning';
import { clamp, lerp, lerpAngle, smoothstep } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import type { GraphicsUtils } from './graphicsUtils';
import { buildMergedColoredGeometry } from './meshFactory';
import {
  createSkiConformedPoseOut,
  SkierRagdoll,
  solveConformedSkiPose,
  type RagdollInitialWorldPoints,
} from './skierRagdoll';
import type { SharedToonMaterials } from './toonMaterials';

const STAND_UP_DURATION_SEC = 0.45;
const STUMBLE_POSE_DURATION_SEC = 0.34;
const LOCAL_RECOVERY_TELEPORT_THRESH_M = 2.5;

const _leftSkiOut = createSkiConformedPoseOut();
const _rightSkiOut = createSkiConformedPoseOut();
const _targetQuat = new THREE.Quaternion();
const _targetEuler = new THREE.Euler(0, 0, 0, 'YXZ');

const _initPelvis = new THREE.Vector3();
const _initChest = new THREE.Vector3();
const _initHead = new THREE.Vector3();
const _initLeftFoot = new THREE.Vector3();
const _initRightFoot = new THREE.Vector3();
const _initLeftHand = new THREE.Vector3();
const _initRightHand = new THREE.Vector3();
const _initLeftSkiQuat = new THREE.Quaternion();
const _initRightSkiQuat = new THREE.Quaternion();

const _initWorldPoints: RagdollInitialWorldPoints = {
  pelvis: _initPelvis,
  chest: _initChest,
  head: _initHead,
  leftFoot: _initLeftFoot,
  rightFoot: _initRightFoot,
  leftHand: _initLeftHand,
  rightHand: _initRightHand,
  leftSkiQuat: _initLeftSkiQuat,
  rightSkiQuat: _initRightSkiQuat,
};

interface StandPoseSnapshot {
  readonly leanPos: THREE.Vector3;
  readonly leanQuat: THREE.Quaternion;
  readonly upperPos: THREE.Vector3;
  readonly upperQuat: THREE.Quaternion;
  readonly headQuat: THREE.Quaternion;
  readonly leftLegPos: THREE.Vector3;
  readonly rightLegPos: THREE.Vector3;
  readonly leftLegQuat: THREE.Quaternion;
  readonly rightLegQuat: THREE.Quaternion;
  readonly leftArmQuat: THREE.Quaternion;
  readonly rightArmQuat: THREE.Quaternion;
}

function createStandPoseSnapshot(): StandPoseSnapshot {
  return {
    leanPos: new THREE.Vector3(),
    leanQuat: new THREE.Quaternion(),
    upperPos: new THREE.Vector3(),
    upperQuat: new THREE.Quaternion(),
    headQuat: new THREE.Quaternion(),
    leftLegPos: new THREE.Vector3(),
    rightLegPos: new THREE.Vector3(),
    leftLegQuat: new THREE.Quaternion(),
    rightLegQuat: new THREE.Quaternion(),
    leftArmQuat: new THREE.Quaternion(),
    rightArmQuat: new THREE.Quaternion(),
  };
}

/**
 * Stylized low-poly 3D skier character rig respecting right-handed `+Y`-up, `-Z`-forward
 * Euler `'YXZ'` conventions. Features per-ski 7-point surface conforming (zero terrain clipping),
 * articulated 7-particle Verlet ragdoll tumbles on wipeout with smooth stand-up recovery,
 * snowplow wedge on brake, diagonal stride/herringbone walking, smooth-normal inverted-hull
 * outlines, and a `backpackAnchor` Group for `BackpackStack`.
 */
export class SkierRig {
  readonly rootGroup: THREE.Group;
  readonly backpackAnchor: THREE.Group;

  private readonly leanGroup: THREE.Group;
  private readonly bodyGroup: THREE.Group;
  private readonly upperBodyGroup: THREE.Group;
  private readonly headGroup: THREE.Group;
  private readonly leftLegGroup: THREE.Group;
  private readonly rightLegGroup: THREE.Group;
  private readonly leftSkiGroup: THREE.Group;
  private readonly rightSkiGroup: THREE.Group;
  private readonly leftArmGroup: THREE.Group;
  private readonly rightArmGroup: THREE.Group;

  private activeSkierId = '';
  private currentVisualScale = 1.0;
  private skiBankRad = 0;
  private walkBlend = 0;
  private groundConformBlend = 1;
  private wasWipeout = false;
  private wasAirlift = false;
  private stumbleTimerSec = 0;
  private stumbleSide = 1;
  private lastTickCount = -1;
  private hasLastWorldPos = false;
  private readonly lastWorldPos = new THREE.Vector3();
  private readonly lastPreCrashVel = new THREE.Vector3(0, 0, -10);
  private standUpTimerSec = 0;
  private readonly standStart: StandPoseSnapshot = createStandPoseSnapshot();
  private readonly ragdoll = new SkierRagdoll();

  private readonly gfx: GraphicsUtils;
  private readonly materials: SharedToonMaterials;
  private readonly outlineMat: THREE.Material;
  private readonly scaleTuning: CharacterScaleTuning;

  constructor(
    gfx: GraphicsUtils,
    materials: SharedToonMaterials,
    outlineMat: THREE.Material,
    initialSkierId = 'skier_alpine',
    scaleTuning: CharacterScaleTuning = CHARACTER_SCALE_TUNING,
  ) {
    this.gfx = gfx;
    this.materials = materials;
    this.outlineMat = outlineMat;
    this.scaleTuning = scaleTuning;

    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'SkierRoot';
    this.rootGroup.rotation.order = 'YXZ';

    // Skis attach directly to rootGroup (outside leanGroup) so carve leans never plunge edges underground
    this.leftSkiGroup = new THREE.Group();
    this.leftSkiGroup.name = 'SkierLeftSkiGroup';
    this.leftSkiGroup.rotation.order = 'YXZ';
    this.leftSkiGroup.position.set(-0.22, 0.04, 0);
    this.rightSkiGroup = new THREE.Group();
    this.rightSkiGroup.name = 'SkierRightSkiGroup';
    this.rightSkiGroup.rotation.order = 'YXZ';
    this.rightSkiGroup.position.set(0.22, 0.04, 0);
    this.rootGroup.add(this.leftSkiGroup, this.rightSkiGroup);

    this.leanGroup = new THREE.Group();
    this.leanGroup.name = 'SkierLeanGroup';
    this.leanGroup.rotation.order = 'YXZ';
    this.rootGroup.add(this.leanGroup);

    this.bodyGroup = new THREE.Group();
    this.bodyGroup.name = 'SkierBodyGroup';
    this.bodyGroup.rotation.order = 'YXZ';
    this.leanGroup.add(this.bodyGroup);

    this.leftLegGroup = new THREE.Group();
    this.leftLegGroup.name = 'SkierLeftLegGroup';
    this.leftLegGroup.rotation.order = 'YXZ';
    this.leftLegGroup.position.set(-0.15, 0.47, 0);
    this.rightLegGroup = new THREE.Group();
    this.rightLegGroup.name = 'SkierRightLegGroup';
    this.rightLegGroup.rotation.order = 'YXZ';
    this.rightLegGroup.position.set(0.15, 0.47, 0);
    this.bodyGroup.add(this.leftLegGroup, this.rightLegGroup);

    this.upperBodyGroup = new THREE.Group();
    this.upperBodyGroup.name = 'SkierUpperBodyGroup';
    this.upperBodyGroup.rotation.order = 'YXZ';
    this.upperBodyGroup.position.set(0, 0.42, 0);
    this.bodyGroup.add(this.upperBodyGroup);

    this.headGroup = new THREE.Group();
    this.headGroup.name = 'SkierHeadGroup';
    this.headGroup.rotation.order = 'YXZ';
    this.headGroup.position.set(0, 0.72, 0);
    this.upperBodyGroup.add(this.headGroup);

    this.leftArmGroup = new THREE.Group();
    this.leftArmGroup.name = 'SkierLeftArmGroup';
    this.leftArmGroup.rotation.order = 'YXZ';
    this.leftArmGroup.position.set(-0.34, 0.62, 0);
    this.rightArmGroup = new THREE.Group();
    this.rightArmGroup.name = 'SkierRightArmGroup';
    this.rightArmGroup.rotation.order = 'YXZ';
    this.rightArmGroup.position.set(0.34, 0.62, 0);
    this.upperBodyGroup.add(this.leftArmGroup, this.rightArmGroup);

    // Backpack rack mounts on the skier's back (+Z is behind the -Z forward facing skier).
    this.backpackAnchor = new THREE.Group();
    this.backpackAnchor.name = 'SkierBackpackAnchor';
    this.backpackAnchor.position.set(0, 0.56, 0.34);
    this.backpackAnchor.rotation.x = 0.14;
    this.upperBodyGroup.add(this.backpackAnchor);

    this.buildMeshes(initialSkierId);
  }

  get visualScale(): number {
    return this.currentVisualScale;
  }

  get isRagdollActive(): boolean {
    return this.ragdoll.isActive && this.wasWipeout;
  }

  get isStandingUp(): boolean {
    return this.standUpTimerSec > 0;
  }

  getRagdollParticleWorldPosition(idx: number, out: THREE.Vector3): THREE.Vector3 {
    return this.ragdoll.getParticleWorldPosition(idx, out);
  }

  handleWorldRebased(dx: number, dy: number, dz: number): void {
    this.ragdoll.shiftOrigin(dx, dy, dz);
    if (this.hasLastWorldPos) {
      this.lastWorldPos.x -= dx;
      this.lastWorldPos.y -= dy;
      this.lastWorldPos.z -= dz;
    }
  }

  reset(): void {
    this.ragdoll.reset();
    this.wasWipeout = false;
    this.wasAirlift = false;
    this.standUpTimerSec = 0;
    this.stumbleTimerSec = 0;
    this.hasLastWorldPos = false;
    this.lastTickCount = -1;
    this.skiBankRad = 0;
    this.walkBlend = 0;
    this.groundConformBlend = 1;
    this.lastPreCrashVel.set(0, 0, -10);
  }

  triggerStumble(): void {
    this.stumbleTimerSec = STUMBLE_POSE_DURATION_SEC;
    this.stumbleSide = -this.stumbleSide;
  }

  private buildMeshes(skierId: string): void {
    this.activeSkierId = skierId;
    const def = getSkierDef(skierId);
    this.currentVisualScale = resolveSkierVisualScale(
      extractVisualScale(def?.visual),
      this.scaleTuning,
    );
    this.rootGroup.scale.setScalar(this.currentVisualScale);
    const palette =
      def?.visual.kind === 'procedural'
        ? def.visual.palette
        : ['#e63946', '#1d3557', '#ffd166', '#f8fafc'];

    const jacketColor = palette[0] ?? '#e63946';
    const pantsColor = palette[1] ?? '#1d3557';
    const accentColor = palette[2] ?? '#ffd166';
    const skiColor = palette[3] ?? '#f8fafc';

    this.clearChildren(this.leftSkiGroup);
    this.clearChildren(this.rightSkiGroup);
    this.clearChildren(this.leftLegGroup);
    this.clearChildren(this.rightLegGroup);
    this.clearChildren(this.leftArmGroup);
    this.clearChildren(this.rightArmGroup);
    this.clearChildren(this.headGroup);

    // Remove previous torso meshes in upperBodyGroup except arm, head, and backpack anchors
    for (let i = this.upperBodyGroup.children.length - 1; i >= 0; i--) {
      const child = this.upperBodyGroup.children[i]!;
      if (
        child !== this.leftArmGroup &&
        child !== this.rightArmGroup &&
        child !== this.headGroup &&
        child !== this.backpackAnchor
      ) {
        this.gfx.disposeObject(child);
      }
    }

    // Skis with upturned -Z tips
    const makeSki = (side: string): THREE.Mesh => {
      const geo = buildMergedColoredGeometry(
        [
          { geometry: new THREE.BoxGeometry(0.14, 0.05, 1.55), color: accentColor, ty: 0.025 },
          { geometry: new THREE.BoxGeometry(0.14, 0.05, 0.34), color: skiColor, ty: 0.11, tz: -0.88, rx: 0.52 },
          { geometry: new THREE.BoxGeometry(0.16, 0.18, 0.24), color: '#1e293b', ty: 0.12, tz: 0.04 },
        ],
        `SkiGeo_${side}`,
        true,
      );
      const mesh = this.gfx.createMesh(geo, this.materials.propToonMaterial, `Ski_${side}`);
      mesh.castShadow = true;
      const outline = this.gfx.createMesh(geo, this.outlineMat, `SkiOutline_${side}`);
      outline.castShadow = false;
      mesh.add(outline);
      return mesh;
    };

    this.leftSkiGroup.add(makeSki('L'));
    this.rightSkiGroup.add(makeSki('R'));

    // Articulated hip-pivoted legs + ski boot cuffs
    const makeLeg = (side: string): THREE.Mesh => {
      const geo = buildMergedColoredGeometry(
        [
          { geometry: new THREE.BoxGeometry(0.18, 0.32, 0.21), color: pantsColor, ty: -0.16 },
          { geometry: new THREE.BoxGeometry(0.17, 0.14, 0.24), color: '#1e293b', ty: -0.35, tz: -0.02 },
        ],
        `SkierLegGeo_${skierId}_${side}`,
        true,
      );
      const legMesh = this.gfx.createMesh(geo, this.materials.propToonMaterial, `SkierLeg_${side}`);
      legMesh.castShadow = true;
      const legOutline = this.gfx.createMesh(geo, this.outlineMat, `SkierLegOutline_${side}`);
      legOutline.castShadow = false;
      legMesh.add(legOutline);
      return legMesh;
    };

    this.leftLegGroup.add(makeLeg('L'));
    this.rightLegGroup.add(makeLeg('R'));

    // Jacket torso & scarf collar
    const bodyGeo = buildMergedColoredGeometry(
      [
        { geometry: new THREE.BoxGeometry(0.56, 0.62, 0.36), color: jacketColor, ty: 0.36 },
        { geometry: new THREE.BoxGeometry(0.46, 0.14, 0.4), color: accentColor, ty: 0.7 },
      ],
      `SkierBodyGeo_${skierId}`,
      true,
    );
    const bodyMesh = this.gfx.createMesh(bodyGeo, this.materials.propToonMaterial, 'SkierBody');
    bodyMesh.castShadow = true;
    const bodyOutline = this.gfx.createMesh(bodyGeo, this.outlineMat, 'SkierBodyOutline');
    bodyOutline.castShadow = false;
    bodyMesh.add(bodyOutline);
    this.upperBodyGroup.add(bodyMesh);

    // Articulated head, helmet, pom-pom, goggles (mounted at upperBodyGroup y = 0.72)
    const headGeo = buildMergedColoredGeometry(
      [
        { geometry: new THREE.IcosahedronGeometry(0.22, 1), color: '#ffd7ba', ty: 0.22 },
        {
          geometry: new THREE.SphereGeometry(0.245, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.58),
          color: jacketColor,
          ty: 0.24,
        },
        { geometry: new THREE.OctahedronGeometry(0.09, 0), color: skiColor, ty: 0.52 },
        { geometry: new THREE.BoxGeometry(0.32, 0.12, 0.12), color: '#0f172a', ty: 0.25, tz: -0.19 },
        { geometry: new THREE.BoxGeometry(0.26, 0.08, 0.04), color: '#38bdf8', ty: 0.25, tz: -0.24 },
      ],
      `SkierHeadGeo_${skierId}`,
      true,
    );
    const headMesh = this.gfx.createMesh(headGeo, this.materials.propToonMaterial, 'SkierHead');
    headMesh.castShadow = true;
    const headOutline = this.gfx.createMesh(headGeo, this.outlineMat, 'SkierHeadOutline');
    headOutline.castShadow = false;
    headMesh.add(headOutline);
    this.headGroup.add(headMesh);

    // Arms + ski poles angled backward
    const makeArmAndPole = (side: string, sign: number): THREE.Mesh => {
      const geo = buildMergedColoredGeometry(
        [
          {
            geometry: new THREE.BoxGeometry(0.15, 0.42, 0.16),
            color: jacketColor,
            tx: sign * 0.06,
            ty: -0.18,
            rz: sign * 0.25,
          },
          {
            geometry: new THREE.OctahedronGeometry(0.09, 0),
            color: accentColor,
            tx: sign * 0.12,
            ty: -0.38,
            tz: -0.05,
          },
          {
            geometry: new THREE.CylinderGeometry(0.018, 0.018, 1.05, 6),
            color: '#cbd5e1',
            tx: sign * 0.14,
            ty: -0.48,
            tz: 0.38,
            rx: -0.78,
          },
          {
            geometry: new THREE.CylinderGeometry(0.06, 0.06, 0.03, 8),
            color: accentColor,
            tx: sign * 0.14,
            ty: -0.78,
            tz: 0.72,
            rx: -0.78,
          },
        ],
        `SkierArmGeo_${side}`,
        true,
      );
      const armMesh = this.gfx.createMesh(geo, this.materials.propToonMaterial, `SkierArm_${side}`);
      armMesh.castShadow = true;
      return armMesh;
    };

    this.leftArmGroup.add(makeArmAndPole('L', -1));
    this.rightArmGroup.add(makeArmAndPole('R', 1));
  }

  private clearChildren(group: THREE.Group): void {
    for (let i = group.children.length - 1; i >= 0; i--) {
      const child = group.children[i];
      if (child) {
        this.gfx.disposeObject(child);
      }
    }
  }

  private captureStandStart(teleportRescued: boolean): void {
    const s = this.standStart;
    if (teleportRescued) {
      // Canonical low push-up recovery crouch when rescued across long chasm/wall teleport
      s.leanPos.set(0, 0, 0);
      s.leanQuat.setFromEuler(_targetEuler.set(-0.22, 0, 0, 'YXZ'));
      s.upperPos.set(0, 0.27, 0.04);
      s.upperQuat.setFromEuler(_targetEuler.set(-0.52, 0, 0, 'YXZ'));
      s.headQuat.setFromEuler(_targetEuler.set(0.35, 0, 0, 'YXZ'));
      s.leftLegPos.set(-0.15, 0.34, 0);
      s.rightLegPos.set(0.15, 0.34, 0);
      s.leftLegQuat.setFromEuler(_targetEuler.set(0.28, 0, -0.14, 'YXZ'));
      s.rightLegQuat.setFromEuler(_targetEuler.set(0.28, 0, 0.14, 'YXZ'));
      s.leftArmQuat.setFromEuler(_targetEuler.set(-0.55, 0, -0.45, 'YXZ'));
      s.rightArmQuat.setFromEuler(_targetEuler.set(-0.55, 0, 0.45, 'YXZ'));
      return;
    }

    s.leanPos.copy(this.leanGroup.position);
    s.leanQuat.copy(this.leanGroup.quaternion);
    s.upperPos.copy(this.upperBodyGroup.position);
    s.upperQuat.copy(this.upperBodyGroup.quaternion);
    s.headQuat.copy(this.headGroup.quaternion);
    s.leftLegPos.copy(this.leftLegGroup.position);
    s.rightLegPos.copy(this.rightLegGroup.position);
    s.leftLegQuat.copy(this.leftLegGroup.quaternion);
    s.rightLegQuat.copy(this.rightLegGroup.quaternion);
    s.leftArmQuat.copy(this.leftArmGroup.quaternion);
    s.rightArmQuat.copy(this.rightArmGroup.quaternion);
  }

  private extractLiveCrashPoints(): void {
    this.rootGroup.updateMatrixWorld(true);
    _initPelvis.set(0, 0, 0).applyMatrix4(this.upperBodyGroup.matrixWorld);
    _initChest.set(0, 0, 0).applyMatrix4(this.headGroup.matrixWorld);
    _initHead.set(0, 0.24, 0).applyMatrix4(this.headGroup.matrixWorld);
    _initLeftFoot.set(0, 0.04, 0).applyMatrix4(this.leftSkiGroup.matrixWorld);
    _initRightFoot.set(0, 0.04, 0).applyMatrix4(this.rightSkiGroup.matrixWorld);
    _initLeftHand.set(-0.12, -0.38, -0.05).applyMatrix4(this.leftArmGroup.matrixWorld);
    _initRightHand.set(0.12, -0.38, -0.05).applyMatrix4(this.rightArmGroup.matrixWorld);
    this.leftSkiGroup.getWorldQuaternion(_initLeftSkiQuat);
    this.rightSkiGroup.getWorldQuaternion(_initRightSkiQuat);
  }

  sync(simState: ReadonlySimState, alpha: number, frameDtSec = 1 / 60): void {
    if (simState.skierId !== this.activeSkierId) {
      this.buildMeshes(simState.skierId);
    }

    if (this.lastTickCount >= 0 && simState.tickCount < this.lastTickCount) {
      this.reset();
    }
    this.lastTickCount = simState.tickCount;

    const t = clamp(alpha, 0, 1);
    const prev = simState.prevSkier;
    const curr = simState.currSkier;

    const posX = lerp(prev.posX, curr.posX, t);
    const posY = lerp(prev.posY, curr.posY, t);
    const posZ = lerp(prev.posZ, curr.posZ, t);
    const headingRad = lerpAngle(prev.headingRad, curr.headingRad, t);
    const pitchRad = lerp(prev.pitchRad, curr.pitchRad, t);
    const carveAngleRad = lerp(prev.carveAngleRad, curr.carveAngleRad, t);
    const speed = lerp(prev.speed, curr.speed, t);
    const safeDt = simState.paused ? 0 : clamp(frameDtSec, 0, 0.1);
    const s = this.currentVisualScale;

    this.rootGroup.position.set(posX, posY, posZ);
    this.rootGroup.rotation.set(0, headingRad, 0, 'YXZ');

    // Keep skier continuously visible after recovery (no distracting flicker)
    this.rootGroup.visible = true;

    // 1. Wipeout articulated Verlet ragdoll + gather/push-up phase
    if (simState.skierState === 'wipeout') {
      if (!this.wasWipeout || !this.ragdoll.isActive) {
        this.extractLiveCrashPoints();
        const useVel = curr.speed > 1.2 ? curr : prev;
        const preVx = useVel.speed > 1.0 ? useVel.velX : this.lastPreCrashVel.x;
        const preVy = useVel.speed > 1.0 ? useVel.velY : this.lastPreCrashVel.y;
        const preVz = useVel.speed > 1.0 ? useVel.velZ : this.lastPreCrashVel.z;
        this.ragdoll.activate(simState, s, preVx, preVy, preVz, _initWorldPoints, headingRad);
        this.wasWipeout = true;
        this.standUpTimerSec = 0;
      }

      const duration = Math.max(0.1, simState.wipeoutDurationSec);
      const progress = clamp(1 - simState.wipeoutTimerSec / duration, 0, 1);
      this.skiBankRad = 0;
      this.walkBlend = 0;
      this.groundConformBlend = 1;

      const out = this.ragdoll.step(safeDt, simState, s, posX, posY, posZ, headingRad, progress);

      this.leanGroup.position.set(0, 0, 0);
      this.leanGroup.rotation.set(0, 0, 0);
      this.bodyGroup.position.set(0, 0, 0);
      this.bodyGroup.rotation.set(0, 0, 0);

      this.upperBodyGroup.position.copy(out.pelvisLocal);
      this.upperBodyGroup.quaternion.copy(out.upperBodyLocalQuat);
      this.headGroup.position.set(0, 0.72, 0);
      this.headGroup.quaternion.copy(out.headRelQuat);

      this.leftLegGroup.position.copy(out.leftHipLocal);
      this.leftLegGroup.quaternion.copy(out.leftLegLocalQuat);
      this.rightLegGroup.position.copy(out.rightHipLocal);
      this.rightLegGroup.quaternion.copy(out.rightLegLocalQuat);

      this.leftArmGroup.position.set(-0.34, 0.62, 0);
      this.leftArmGroup.quaternion.copy(out.leftArmRelQuat);
      this.rightArmGroup.position.set(0.34, 0.62, 0);
      this.rightArmGroup.quaternion.copy(out.rightArmRelQuat);

      this.leftSkiGroup.position.copy(out.leftSkiLocal);
      this.leftSkiGroup.quaternion.copy(out.leftSkiLocalQuat);
      this.rightSkiGroup.position.copy(out.rightSkiLocal);
      this.rightSkiGroup.quaternion.copy(out.rightSkiLocalQuat);

      this.lastWorldPos.set(posX, posY, posZ);
      this.hasLastWorldPos = true;
      return;
    }

    // 1B. Helicopter winch airlift dangling harness pose
    if (simState.skierState === 'airlift') {
      if (this.wasWipeout) {
        this.wasWipeout = false;
        this.ragdoll.reset();
      }
      this.wasAirlift = true;
      this.standUpTimerSec = 0;
      this.skiBankRad = 0;
      this.walkBlend = 0;
      this.groundConformBlend = 0;

      const sway = Math.sin(simState.elapsedSec * 4.5) * 0.12;
      const dangleKick = Math.sin(simState.elapsedSec * 6.2) * 0.14;

      this.leanGroup.position.set(0, 0, 0);
      this.leanGroup.rotation.set(-0.16, 0, sway, 'YXZ');
      this.bodyGroup.position.set(0, 0, 0);
      this.bodyGroup.rotation.set(0, 0, 0);

      this.upperBodyGroup.position.set(0, 0.36, 0);
      this.upperBodyGroup.rotation.set(-0.18, 0, sway * 0.35, 'YXZ');
      this.headGroup.position.set(0, 0.72, 0);
      this.headGroup.rotation.set(0.18, 0, -sway * 0.25, 'YXZ');

      this.leftLegGroup.position.set(-0.15, 0.4, 0);
      this.rightLegGroup.position.set(0.15, 0.4, 0);
      this.leftLegGroup.rotation.set(0.16 + dangleKick, 0, -0.06, 'YXZ');
      this.rightLegGroup.rotation.set(0.16 - dangleKick, 0, 0.06, 'YXZ');

      // Raise both arms overhead gripping the rescue hoist sling
      this.leftArmGroup.position.set(-0.32, 0.62, 0);
      this.rightArmGroup.position.set(0.32, 0.62, 0);
      this.leftArmGroup.rotation.set(-2.35, 0, 0.22, 'YXZ');
      this.rightArmGroup.rotation.set(-2.35, 0, -0.22, 'YXZ');

      this.leftSkiGroup.position.set(-0.22, -0.04, 0);
      this.leftSkiGroup.rotation.set(-0.34 + dangleKick * 0.5, 0, -0.05, 'YXZ');
      this.rightSkiGroup.position.set(0.22, -0.04, 0);
      this.rightSkiGroup.rotation.set(-0.34 - dangleKick * 0.5, 0, 0.05, 'YXZ');

      this.lastWorldPos.set(posX, posY, posZ);
      this.hasLastWorldPos = true;
      return;
    }

    // Detect recovery transition out of wipeout or airlift and capture seamless stand-up start pose
    if (this.wasWipeout || this.wasAirlift) {
      const cameFromAirlift = this.wasAirlift;
      this.wasWipeout = false;
      this.wasAirlift = false;
      const jumpDist = this.hasLastWorldPos
        ? Math.hypot(posX - this.lastWorldPos.x, posY - this.lastWorldPos.y, posZ - this.lastWorldPos.z)
        : 999;
      this.captureStandStart(cameFromAirlift || jumpDist > LOCAL_RECOVERY_TELEPORT_THRESH_M);
      this.standUpTimerSec = cameFromAirlift ? STAND_UP_DURATION_SEC * 0.5 : STAND_UP_DURATION_SEC;
      this.ragdoll.reset();
    }

    // Track pre-crash velocity for subsequent wipeouts
    if (curr.speed > 0.5 && Number.isFinite(curr.velX)) {
      this.lastPreCrashVel.set(curr.velX, curr.velY, curr.velZ);
    } else if (this.hasLastWorldPos && safeDt > 1e-4) {
      this.lastPreCrashVel.set(
        (posX - this.lastWorldPos.x) / safeDt,
        (posY - this.lastWorldPos.y) / safeDt,
        (posZ - this.lastWorldPos.z) / safeDt,
      );
    }
    this.lastWorldPos.set(posX, posY, posZ);
    this.hasLastWorldPos = true;

    this.bodyGroup.position.set(0, 0, 0);
    this.bodyGroup.rotation.set(0, 0, 0);

    const prevBrake = prev.brakeAmount ?? (prev.braking ? 1 : 0);
    const currBrake = curr.brakeAmount ?? (curr.braking ? 1 : 0);
    const brakeAmount = clamp(lerp(prevBrake, currBrake, t), 0, 1);
    const grounded = curr.grounded;
    const speedNorm = clamp(speed / 35, 0, 1);
    const targetWalk = curr.walking && grounded ? 1 : 0;
    if (simState.tickCount === 0) {
      this.walkBlend = targetWalk;
      this.groundConformBlend = grounded ? 1 : 0;
    } else if (safeDt > 0) {
      this.walkBlend = lerp(this.walkBlend, targetWalk, 1 - Math.exp(-12 * safeDt));
      const conformRate = grounded ? 28 : 10;
      this.groundConformBlend = lerp(
        this.groundConformBlend,
        grounded ? 1 : 0,
        1 - Math.exp(-conformRate * safeDt),
      );
    }

    const walkPhase = lerp(prev.walkPhaseRad, curr.walkPhaseRad, t);
    const legSin = Math.sin(walkPhase);
    const legCos = Math.cos(walkPhase);
    const leftLift = Math.max(0, legCos);
    const rightLift = Math.max(0, -legCos);
    const wb = this.walkBlend;

    // Align fallback cross-slope terrain bank
    let targetBankRad = 0;
    if (grounded) {
      const nx = lerp(prev.normalX, curr.normalX, t);
      const ny = lerp(prev.normalY, curr.normalY, t);
      const nz = lerp(prev.normalZ, curr.normalZ, t);
      const rightX = Math.cos(headingRad);
      const rightZ = -Math.sin(headingRad);
      const dotRight = nx * rightX + nz * rightZ;
      targetBankRad = clamp(Math.atan2(-dotRight, Math.max(0.35, ny)), -0.6, 0.6);
    }
    this.skiBankRad = lerp(this.skiBankRad, targetBankRad, grounded ? 0.28 : 0.14);

    // Snowplow V-wedge on brake (continuous 0..1 parallel -> wedge), or herringbone when walking
    const wedgeYaw = 0.36 * brakeAmount;
    const uphillRatio = clamp((pitchRad - 0.03) / 0.35, 0, 1);
    const herringboneYaw = lerp(0.06, 0.34, uphillRatio);
    const leftSkiYaw = lerp(-wedgeYaw, herringboneYaw, wb);
    const rightSkiYaw = lerp(wedgeYaw, -herringboneYaw, wb);
    const leftWalkZ = -wb * legSin * 0.24;
    const rightWalkZ = wb * legSin * 0.24;

    // 2. Per-ski 7-point terrain + ramp surface conforming (keeps planted skis flush without clipping)
    const cosH = Math.cos(headingRad);
    const sinH = Math.sin(headingRad);
    const lBindWx = posX + (-0.22 * cosH + leftWalkZ * sinH) * s;
    const lBindWz = posZ + (0.22 * sinH + leftWalkZ * cosH) * s;
    const rBindWx = posX + (0.22 * cosH + rightWalkZ * sinH) * s;
    const rBindWz = posZ + (-0.22 * sinH + rightWalkZ * cosH) * s;
    const skiCarveRoll = -carveAngleRad * 0.35;

    solveConformedSkiPose(
      lBindWx,
      lBindWz,
      headingRad + leftSkiYaw,
      s,
      skiCarveRoll,
      posY,
      simState,
      _leftSkiOut,
    );
    solveConformedSkiPose(
      rBindWx,
      rBindWz,
      headingRad + rightSkiYaw,
      s,
      skiCarveRoll,
      posY,
      simState,
      _rightSkiOut,
    );

    const skiYOffset = 0.22 * Math.sin(this.skiBankRad);
    const lAirLocalY = 0.04 - skiYOffset + wb * leftLift * 0.13;
    const rAirLocalY = 0.04 + skiYOffset + wb * rightLift * 0.13;
    const lAirPitch = pitchRad + wb * leftLift * 0.16;
    const rAirPitch = pitchRad + wb * rightLift * 0.16;
    const fallbackRoll = this.skiBankRad - carveAngleRad * 0.25;

    let lLocalY = lAirLocalY;
    let lPitch = lAirPitch;
    let lRoll = fallbackRoll;
    if (_leftSkiOut.valid) {
      const conformL = this.groundConformBlend * (1 - wb * leftLift);
      const conformedLocalY = (_leftSkiOut.worldY - posY) / s;
      lLocalY = lerp(lAirLocalY, conformedLocalY, conformL);
      lPitch = lerp(lAirPitch, _leftSkiOut.pitchRad, conformL);
      lRoll = lerp(fallbackRoll, _leftSkiOut.rollRad, conformL);
    }

    let rLocalY = rAirLocalY;
    let rPitch = rAirPitch;
    let rRoll = fallbackRoll;
    if (_rightSkiOut.valid) {
      const conformR = this.groundConformBlend * (1 - wb * rightLift);
      const conformedLocalY = (_rightSkiOut.worldY - posY) / s;
      rLocalY = lerp(rAirLocalY, conformedLocalY, conformR);
      rPitch = lerp(rAirPitch, _rightSkiOut.pitchRad, conformR);
      rRoll = lerp(fallbackRoll, _rightSkiOut.rollRad, conformR);
    }

    const stumbleU = this.stumbleTimerSec > 0 ? clamp(this.stumbleTimerSec / STUMBLE_POSE_DURATION_SEC, 0, 1) : 0;
    const stumbleEnv =
      stumbleU > 0 ? Math.sin(((1 - stumbleU) * 0.7 + 0.3) * Math.PI) : 0;
    if (stumbleEnv > 0) {
      if (this.stumbleSide < 0) {
        lLocalY += 0.18 * stumbleEnv;
        lPitch += 0.26 * stumbleEnv;
      } else {
        rLocalY += 0.18 * stumbleEnv;
        rPitch += 0.26 * stumbleEnv;
      }
    }

    this.leftSkiGroup.position.set(-0.22, lLocalY, leftWalkZ);
    this.leftSkiGroup.rotation.set(lPitch, leftSkiYaw, lRoll, 'YXZ');
    this.rightSkiGroup.position.set(0.22, rLocalY, rightWalkZ);
    this.rightSkiGroup.rotation.set(rPitch, rightSkiYaw, rRoll, 'YXZ');

    // 3. Body, torso, head, legs & arms target pose (seated onto average binding height)
    const avgSkiLocalY = 0.5 * (lLocalY + rLocalY);
    const avgSkiPitch = 0.5 * (lPitch + rPitch);
    const leanBaseY = _leftSkiOut.valid || _rightSkiOut.valid ? avgSkiLocalY - 0.04 : 0;

    this.leanGroup.position.set(0, leanBaseY, 0);
    this.leanGroup.rotation.set(avgSkiPitch * 0.85, 0, -carveAngleRad * 0.85, 'YXZ');

    const skiCrouchY = !grounded ? 0.31 : lerp(0.42 - speedNorm * 0.08, 0.28, brakeAmount);
    const skiLeanX = !grounded ? -0.35 : lerp(-0.18 - speedNorm * 0.16, 0.12, brakeAmount);
    const walkTorsoY = 0.44 + Math.abs(legSin) * 0.045;
    const walkLeanX = -0.06 - uphillRatio * 0.16;
    const upperY = lerp(skiCrouchY, walkTorsoY, wb);

    this.upperBodyGroup.position.set(0, upperY, 0);
    this.upperBodyGroup.rotation.set(
      lerp(skiLeanX, walkLeanX, wb),
      0,
      wb * legSin * 0.065 + this.stumbleSide * 0.16 * stumbleEnv,
      'YXZ',
    );

    this.headGroup.position.set(0, 0.72, 0);
    this.headGroup.rotation.set(
      clamp(-pitchRad * 0.3, -0.25, 0.25),
      -carveAngleRad * 0.35,
      carveAngleRad * 0.15,
      'YXZ',
    );

    const hipY = upperY + 0.05;
    const lLegStepY = clamp((lLocalY - avgSkiLocalY) * 0.7, -0.08, 0.14);
    const rLegStepY = clamp((rLocalY - avgSkiLocalY) * 0.7, -0.08, 0.14);
    this.leftLegGroup.position.set(-0.15, hipY + lLegStepY, 0);
    this.rightLegGroup.position.set(0.15, hipY + rLegStepY, 0);
    this.leftLegGroup.rotation.set(wb * legSin * 0.5, lerp(0, herringboneYaw * 0.4, wb), 0);
    this.rightLegGroup.rotation.set(-wb * legSin * 0.5, lerp(0, -herringboneYaw * 0.4, wb), 0);

    const skiArmSwing = grounded ? Math.sin(simState.elapsedSec * 7.5) * 0.12 * speedNorm : -0.35;
    const skiArmZ = !grounded ? -0.45 : -0.15;
    this.leftArmGroup.position.set(-0.34, 0.62, 0);
    this.rightArmGroup.position.set(0.34, 0.62, 0);
    this.leftArmGroup.rotation.set(
      lerp(skiArmSwing, -legSin * 0.45 + 0.15, wb),
      0,
      lerp(skiArmZ, -0.18, wb) - 0.45 * stumbleEnv,
      'YXZ',
    );
    this.rightArmGroup.rotation.set(
      lerp(-skiArmSwing, legSin * 0.45 + 0.15, wb),
      0,
      lerp(-skiArmZ, 0.18, wb) + 0.45 * stumbleEnv,
      'YXZ',
    );

    // 4. Smooth post-wipeout stand-up blend onto conformed skis
    if (this.standUpTimerSec > 0) {
      const standProgress = clamp(1 - this.standUpTimerSec / STAND_UP_DURATION_SEC, 0, 1);
      const blend = smoothstep(0, 1, standProgress);
      const st = this.standStart;

      this.leanGroup.position.lerpVectors(st.leanPos, this.leanGroup.position, blend);
      _targetQuat.copy(this.leanGroup.quaternion);
      this.leanGroup.quaternion.copy(st.leanQuat).slerp(_targetQuat, blend);

      this.upperBodyGroup.position.lerpVectors(st.upperPos, this.upperBodyGroup.position, blend);
      _targetQuat.copy(this.upperBodyGroup.quaternion);
      this.upperBodyGroup.quaternion.copy(st.upperQuat).slerp(_targetQuat, blend);

      _targetQuat.copy(this.headGroup.quaternion);
      this.headGroup.quaternion.copy(st.headQuat).slerp(_targetQuat, blend);

      this.leftLegGroup.position.lerpVectors(st.leftLegPos, this.leftLegGroup.position, blend);
      this.rightLegGroup.position.lerpVectors(st.rightLegPos, this.rightLegGroup.position, blend);
      _targetQuat.copy(this.leftLegGroup.quaternion);
      this.leftLegGroup.quaternion.copy(st.leftLegQuat).slerp(_targetQuat, blend);
      _targetQuat.copy(this.rightLegGroup.quaternion);
      this.rightLegGroup.quaternion.copy(st.rightLegQuat).slerp(_targetQuat, blend);

      _targetQuat.copy(this.leftArmGroup.quaternion);
      this.leftArmGroup.quaternion.copy(st.leftArmQuat).slerp(_targetQuat, blend);
      _targetQuat.copy(this.rightArmGroup.quaternion);
      this.rightArmGroup.quaternion.copy(st.rightArmQuat).slerp(_targetQuat, blend);

      this.standUpTimerSec = Math.max(0, this.standUpTimerSec - safeDt);
    }
    if (this.stumbleTimerSec > 0) {
      this.stumbleTimerSec = Math.max(0, this.stumbleTimerSec - safeDt);
    }
  }

  dispose(): void {
    this.gfx.disposeObject(this.rootGroup);
  }
}
