import * as THREE from 'three';
import { DEFAULT_SKIER_ID, getSkierDef } from '../../content/characters';
import {
  CHARACTER_SCALE_TUNING,
  extractVisualScale,
  resolveSkierVisualScale,
  type CharacterScaleTuning,
} from '../../content/visibilityTuning';
import { angleDelta, clamp, clampFinite, damp, finiteOr, lerp, lerpAngle, smoothstep } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import type { GraphicsUtils } from './graphicsUtils';
import {
  buildSkierCharacterGeometries,
  resolveSkierVariant,
  type SkierAnimatedSegmentDef,
  type SkierVariant,
} from './models/skierModels';
import {
  clearSkierSurfaceContext,
  createSkiConformedPoseOut,
  prepareSkierSurfaceContext,
  SkierRagdoll,
  solveConformedSkiPose,
  type RagdollInitialWorldPoints,
} from './skierRagdoll';
import type { SharedToonMaterials } from './toonMaterials';

const STAND_UP_DURATION_SEC = 0.45;
const STUMBLE_POSE_DURATION_SEC = 0.34;
const DELIVERY_CHEER_DURATION_SEC = 0.55;
const LOCAL_RECOVERY_TELEPORT_THRESH_M = 2.5;
const MAX_SPRING_SUBSTEP_DT = 1 / 60;

type RigMotionMode = 'skiing' | 'wipeout' | 'airlift' | 'angel';

const _leftSkiOut = createSkiConformedPoseOut();
const _rightSkiOut = createSkiConformedPoseOut();
const _targetQuat = new THREE.Quaternion();
const _targetEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _airDir = new THREE.Vector3();
const _upperWorldQuat = new THREE.Quaternion();
const _invUpperWorldQuat = new THREE.Quaternion();
const _invArmQuat = new THREE.Quaternion();
const _lanternPendulumQuat = new THREE.Quaternion();

function sampleTurbulentFlutter(u: number, seed: number): number {
  const wave =
    Math.sin(u + seed) * 0.45 +
    Math.sin(u * 1.73205 + seed * 1.9) * 0.3 +
    Math.sin(u * 2.61803 + seed * 3.1) * 0.18 +
    Math.sin(u * 4.1917 + seed * 5.3) * 0.12;
  const gustEnv =
    0.62 + 0.38 * Math.sin(u * 0.37 + seed * 2.7) * Math.cos(u * 0.61 + seed * 1.3);
  const rawSnap = Math.sin(u * 0.89 + seed * 4.1) * Math.sin(u * 1.47 + seed * 2.3);
  const snap = rawSnap > 0 ? rawSnap * rawSnap * 0.85 : 0;
  return wave * gustEnv + snap * (wave >= 0 ? 1 : -1);
}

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
  private activeVariant: SkierVariant = 'fox';
  private readonly foxTailGroups: THREE.Group[] = [];
  private readonly foxScarfGroups: THREE.Group[] = [];
  private readonly jackalopeUpperScarfGroups: THREE.Group[] = [];
  private readonly jackalopeLowerScarfGroups: THREE.Group[] = [];
  private jackalopeLeftEarGroup: THREE.Group | null = null;
  private jackalopeRightEarGroup: THREE.Group | null = null;
  private badgerLanternGroup: THREE.Group | null = null;
  private badgerLanternGlowMesh: THREE.Mesh | null = null;
  private readonly gnomeHatGroups: THREE.Group[] = [];

  private currentVisualScale = 1.0;
  private skiBankRad = 0;
  private walkBlend = 0;
  private poleBlend = 0;
  private groundConformBlend = 1;
  private wasWipeout = false;
  private wasAirlift = false;
  private wasAngelDescent = false;
  private stumbleTimerSec = 0;
  private stumbleSide = 1;
  private cheerTimerSec = 0;
  private lastTickCount = -1;
  private hasLastWorldPos = false;
  private readonly lastWorldPos = new THREE.Vector3();
  private readonly lastPreCrashVel = new THREE.Vector3(0, 0, -10);
  private standUpTimerSec = 0;
  private standUpDurationSec = STAND_UP_DURATION_SEC;
  private readonly standStart: StandPoseSnapshot = createStandPoseSnapshot();
  private readonly ragdoll = new SkierRagdoll();

  // Zero-allocation procedural animation & damped-spring state
  private windPhaseRad = 0;
  private hasPrevHeading = false;
  private prevHeadingRad = 0;
  private headingRate = 0;
  private scarfBasePitch = 0;
  private scarfBaseYaw = 0;
  private carveLag = 0;
  private carveLagVel = 0;
  private wasGrounded = true;
  private airTimeSec = 0;
  private cushionTimeSec = 0;
  private peakAirDownSpeed = 0;
  private landingSquash = 0;
  private landingSquashVel = 0;
  private lanternPitch = 0;
  private lanternPitchVel = 0;
  private lanternRoll = 0;
  private lanternRollVel = 0;
  private hatMidPitch = 0;
  private hatMidPitchVel = 0;
  private hatMidRoll = 0;
  private hatMidRollVel = 0;
  private hatTipPitch = 0;
  private hatTipPitchVel = 0;
  private hatTipRoll = 0;
  private hatTipRollVel = 0;
  private earFold = 0;
  private earFoldVel = 0;
  private tailSwing = 0;
  private tailSwingVel = 0;
  private tailTipSwing = 0;
  private tailTipSwingVel = 0;
  private tailPitch = 0;
  private tailPitchVel = 0;

  private readonly gfx: GraphicsUtils;
  private readonly materials: SharedToonMaterials;
  private readonly outlineMat: THREE.Material;
  private readonly scaleTuning: CharacterScaleTuning;

  constructor(
    gfx: GraphicsUtils,
    materials: SharedToonMaterials,
    outlineMat: THREE.Material,
    initialSkierId = DEFAULT_SKIER_ID,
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
    clearSkierSurfaceContext();
    this.ragdoll.reset();
    this.wasWipeout = false;
    this.wasAirlift = false;
    this.wasAngelDescent = false;
    this.standUpTimerSec = 0;
    this.standUpDurationSec = STAND_UP_DURATION_SEC;
    this.stumbleTimerSec = 0;
    this.cheerTimerSec = 0;
    this.hasLastWorldPos = false;
    this.lastTickCount = -1;
    this.skiBankRad = 0;
    this.walkBlend = 0;
    this.poleBlend = 0;
    this.groundConformBlend = 1;
    this.lastPreCrashVel.set(0, 0, -10);
    this.windPhaseRad = 0;
    this.hasPrevHeading = false;
    this.prevHeadingRad = 0;
    this.headingRate = 0;
    this.wasGrounded = true;
    this.airTimeSec = 0;
    this.cushionTimeSec = 0;
    this.peakAirDownSpeed = 0;
    this.resetSecondarySprings();
  }

  private resetSecondarySprings(): void {
    this.scarfBasePitch = 0;
    this.scarfBaseYaw = 0;
    this.carveLag = 0;
    this.carveLagVel = 0;
    this.landingSquash = 0;
    this.landingSquashVel = 0;
    this.lanternPitch = 0;
    this.lanternPitchVel = 0;
    this.lanternRoll = 0;
    this.lanternRollVel = 0;
    this.hatMidPitch = 0;
    this.hatMidPitchVel = 0;
    this.hatMidRoll = 0;
    this.hatMidRollVel = 0;
    this.hatTipPitch = 0;
    this.hatTipPitchVel = 0;
    this.hatTipRoll = 0;
    this.hatTipRollVel = 0;
    this.earFold = 0;
    this.earFoldVel = 0;
    this.tailSwing = 0;
    this.tailSwingVel = 0;
    this.tailTipSwing = 0;
    this.tailTipSwingVel = 0;
    this.tailPitch = 0;
    this.tailPitchVel = 0;
  }

  triggerStumble(): void {
    this.stumbleTimerSec = STUMBLE_POSE_DURATION_SEC;
    this.stumbleSide = -this.stumbleSide;
    this.lanternPitchVel += 4.0;
    this.lanternRollVel += this.stumbleSide * 5.5;
    this.hatMidPitchVel -= 5.2;
    this.hatMidRollVel += this.stumbleSide * 6.0;
    this.hatTipPitchVel -= 7.5;
    this.hatTipRollVel += this.stumbleSide * 9.0;
    this.tailPitchVel += 3.8;
  }

  triggerDeliveryCheer(): void {
    this.cheerTimerSec = DELIVERY_CHEER_DURATION_SEC;
    this.lanternPitchVel += 3.2;
    this.lanternRollVel += 2.6;
    this.hatMidPitchVel -= 5.0;
    this.hatTipPitchVel -= 7.2;
    this.earFoldVel -= 3.5;
    this.tailPitchVel -= 4.2;
  }

  private buildMeshes(skierId: string): void {
    this.activeSkierId = skierId;
    const def = getSkierDef(skierId) ?? getSkierDef(DEFAULT_SKIER_ID);
    this.currentVisualScale = resolveSkierVisualScale(
      extractVisualScale(def?.visual),
      this.scaleTuning,
    );
    this.rootGroup.scale.setScalar(this.currentVisualScale);

    const visual = def?.visual;
    const palette = visual?.kind === 'procedural' ? visual.palette : undefined;
    const variant = visual?.kind === 'procedural' ? visual.variant : undefined;
    const resolvedVariant = resolveSkierVariant(variant ?? 'fox');
    const withOutline = visual?.kind === 'procedural' ? visual.outline !== false : true;
    this.activeVariant = resolvedVariant;
    this.resetSecondarySprings();

    this.foxTailGroups.length = 0;
    this.foxScarfGroups.length = 0;
    this.jackalopeUpperScarfGroups.length = 0;
    this.jackalopeLowerScarfGroups.length = 0;
    this.jackalopeLeftEarGroup = null;
    this.jackalopeRightEarGroup = null;
    this.badgerLanternGroup = null;
    this.badgerLanternGlowMesh = null;
    this.gnomeHatGroups.length = 0;

    this.clearChildren(this.leftSkiGroup);
    this.clearChildren(this.rightSkiGroup);
    this.clearChildren(this.leftLegGroup);
    this.clearChildren(this.rightLegGroup);
    this.clearChildren(this.leftArmGroup);
    this.clearChildren(this.rightArmGroup);
    this.clearChildren(this.headGroup);

    // Remove previous torso meshes and animated appendage chains in upperBodyGroup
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

    const attachPart = (
      group: THREE.Group,
      geo: THREE.BufferGeometry,
      name: string,
    ): void => {
      const mesh = this.gfx.createMesh(geo, this.materials.propToonMaterial, name);
      mesh.castShadow = true;
      if (withOutline) {
        const outline = this.gfx.createMesh(geo, this.outlineMat, `${name}Outline`);
        outline.castShadow = false;
        mesh.add(outline);
      }
      group.add(mesh);
    };

    const attachGlowPart = (
      group: THREE.Group,
      geo: THREE.BufferGeometry,
      name: string,
    ): THREE.Mesh => {
      const glowMesh = this.gfx.createMesh(geo, this.materials.beaconGlowMaterial, name);
      glowMesh.castShadow = false;
      group.add(glowMesh);
      return glowMesh;
    };

    const attachSegment = (
      parent: THREE.Group,
      segDef: SkierAnimatedSegmentDef,
    ): { group: THREE.Group; glowMesh: THREE.Mesh | null } => {
      const segGroup = new THREE.Group();
      segGroup.name = `${segDef.id}Group`;
      segGroup.rotation.order = 'YXZ';
      segGroup.position.set(segDef.pivot[0], segDef.pivot[1], segDef.pivot[2]);
      attachPart(segGroup, segDef.geo, segDef.id);
      const glowMesh = segDef.glowGeo
        ? attachGlowPart(segGroup, segDef.glowGeo, segDef.glowName ?? `${segDef.id}Glow`)
        : null;
      parent.add(segGroup);
      return { group: segGroup, glowMesh };
    };

    const attachChain = (
      parent: THREE.Group,
      defs: readonly SkierAnimatedSegmentDef[],
      outGroups: THREE.Group[],
    ): void => {
      let currParent = parent;
      for (let i = 0; i < defs.length; i++) {
        const { group } = attachSegment(currParent, defs[i]!);
        outGroups.push(group);
        currParent = group;
      }
    };

    const geos = buildSkierCharacterGeometries(resolvedVariant, palette);
    attachPart(this.leftSkiGroup, geos.leftSkiGeo, 'Ski_L');
    attachPart(this.rightSkiGroup, geos.rightSkiGeo, 'Ski_R');
    attachPart(this.leftLegGroup, geos.leftLegGeo, 'SkierLeg_L');
    attachPart(this.rightLegGroup, geos.rightLegGeo, 'SkierLeg_R');
    attachPart(this.upperBodyGroup, geos.upperBodyGeo, 'SkierBody');
    attachPart(this.headGroup, geos.headGeo, 'SkierHead');
    attachPart(this.leftArmGroup, geos.leftArmGeo, 'SkierArm_L');
    attachPart(this.rightArmGroup, geos.rightArmGeo, 'SkierArm_R');

    if (geos.headGlowGeo) {
      attachGlowPart(this.headGroup, geos.headGlowGeo, 'SkierHeadGlow');
    }
    if (geos.rightArmGlowGeo) {
      attachGlowPart(this.rightArmGroup, geos.rightArmGlowGeo, 'SkierRightArmGlow');
    }

    const anim = geos.animated;
    if (anim) {
      if (anim.foxTail) {
        attachChain(this.upperBodyGroup, anim.foxTail, this.foxTailGroups);
      }
      if (anim.foxScarf) {
        attachChain(this.upperBodyGroup, anim.foxScarf, this.foxScarfGroups);
      }
      if (anim.jackalopeUpperScarf) {
        attachChain(
          this.upperBodyGroup,
          anim.jackalopeUpperScarf,
          this.jackalopeUpperScarfGroups,
        );
      }
      if (anim.jackalopeLowerScarf) {
        attachChain(
          this.upperBodyGroup,
          anim.jackalopeLowerScarf,
          this.jackalopeLowerScarfGroups,
        );
      }
      if (anim.jackalopeLeftEar) {
        this.jackalopeLeftEarGroup = attachSegment(this.headGroup, anim.jackalopeLeftEar).group;
      }
      if (anim.jackalopeRightEar) {
        this.jackalopeRightEarGroup = attachSegment(this.headGroup, anim.jackalopeRightEar).group;
      }
      if (anim.badgerLantern) {
        const lantern = attachSegment(this.rightArmGroup, anim.badgerLantern);
        this.badgerLanternGroup = lantern.group;
        this.badgerLanternGlowMesh = lantern.glowMesh;
      }
      if (anim.gnomeHat) {
        attachChain(this.headGroup, anim.gnomeHat, this.gnomeHatGroups);
      }
    }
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

    const t = clampFinite(alpha, 0, 1, 1);
    const prev = simState.prevSkier;
    const curr = simState.currSkier;

    const posX = lerp(prev.posX, curr.posX, t);
    const posY = lerp(prev.posY, curr.posY, t);
    const posZ = lerp(prev.posZ, curr.posZ, t);
    const headingRad = lerpAngle(prev.headingRad, curr.headingRad, t);
    const pitchRad = lerp(prev.pitchRad, curr.pitchRad, t);
    const carveAngleRad = lerp(prev.carveAngleRad, curr.carveAngleRad, t);
    const speed = lerp(prev.speed, curr.speed, t);
    const safeDt = simState.paused ? 0 : clampFinite(frameDtSec, 0, 0.1, 0);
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
    this.standUpDurationSec = STAND_UP_DURATION_SEC;
      }

      const duration = Math.max(0.1, simState.wipeoutDurationSec);
      const progress = clamp(1 - simState.wipeoutTimerSec / duration, 0, 1);
      this.skiBankRad = 0;
      this.walkBlend = 0;
      this.poleBlend = 0;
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

      this.wasGrounded = curr.grounded;
      this.hasPrevHeading = false;
      this.headingRate = 0;
      this.airTimeSec = 0;
      this.cushionTimeSec = 0;
      this.peakAirDownSpeed = 0;
      this.updateSecondaryAnimations(
        simState,
        safeDt,
        'wipeout',
        clamp(speed / 35, 0, 1),
        speed,
        headingRad,
        pitchRad,
        carveAngleRad,
        0,
        0,
        false,
        0,
        0,
        0,
        0,
        0,
        t,
      );
      this.decayTransientTimers(safeDt);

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
      this.standUpDurationSec = STAND_UP_DURATION_SEC;
      this.skiBankRad = 0;
      this.walkBlend = 0;
      this.poleBlend = 0;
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

      // Raise both arms overhead/forward gripping the rescue hoist sling clear of backpack (BUG-ENT-03)
      this.leftArmGroup.position.set(-0.32, 0.62, 0);
      this.rightArmGroup.position.set(0.32, 0.62, 0);
      this.leftArmGroup.rotation.set(2.25, 0, 0.22, 'YXZ');
      this.rightArmGroup.rotation.set(2.25, 0, -0.22, 'YXZ');

      this.leftSkiGroup.position.set(-0.22, -0.04, 0);
      this.leftSkiGroup.rotation.set(-0.34 + dangleKick * 0.5, 0, -0.05, 'YXZ');
      this.rightSkiGroup.position.set(0.22, -0.04, 0);
      this.rightSkiGroup.rotation.set(-0.34 - dangleKick * 0.5, 0, 0.05, 'YXZ');

      this.wasGrounded = curr.grounded;
      this.hasPrevHeading = false;
      this.headingRate = 0;
      this.airTimeSec = 0;
      this.cushionTimeSec = 0;
      this.peakAirDownSpeed = 0;
      this.updateSecondaryAnimations(
        simState,
        safeDt,
        'airlift',
        0.25,
        0,
        headingRad,
        pitchRad,
        0,
        0,
        0,
        false,
        0,
        0,
        0,
        0,
        0,
        t,
      );
      this.decayTransientTimers(safeDt);

      this.lastWorldPos.set(posX, posY, posZ);
      this.hasLastWorldPos = true;
      return;
    }

    // 1C. Angel descent floating pose inside the glowing light ring
    if (simState.campaign.transition.angelPhase === 'descending') {
      if (this.wasWipeout) {
        this.wasWipeout = false;
        this.ragdoll.reset();
      }
      this.wasAirlift = false;
      this.wasAngelDescent = true;
      this.standUpTimerSec = 0;
      this.standUpDurationSec = STAND_UP_DURATION_SEC;
      this.skiBankRad = 0;
      this.walkBlend = 0;
      this.poleBlend = 0;
      this.groundConformBlend = 0;

      const angelP = clamp(simState.campaign.transition.angelProgress, 0, 1);
      const levelBlend = smoothstep(0.62, 0.98, angelP);
      const sway = Math.sin(simState.elapsedSec * 2.8) * 0.055 * (1 - levelBlend);
      const floatLeg = Math.sin(simState.elapsedSec * 3.4) * 0.07 * (1 - levelBlend);

      this.leanGroup.position.set(0, 0, 0);
      this.leanGroup.rotation.set(lerp(-0.04, 0, levelBlend), 0, sway, 'YXZ');
      this.bodyGroup.position.set(0, 0, 0);
      this.bodyGroup.rotation.set(0, 0, 0);

      this.upperBodyGroup.position.set(0, 0.41, 0);
      this.upperBodyGroup.rotation.set(lerp(-0.08, -0.04, levelBlend), 0, sway * 0.35, 'YXZ');
      this.headGroup.position.set(0, 0.72, 0);
      this.headGroup.rotation.set(lerp(-0.06, 0, levelBlend), 0, -sway * 0.25, 'YXZ');

      this.leftLegGroup.position.set(-0.15, 0.44, 0);
      this.rightLegGroup.position.set(0.15, 0.44, 0);
      this.leftLegGroup.rotation.set(0.08 + floatLeg, 0, -0.04, 'YXZ');
      this.rightLegGroup.rotation.set(0.08 - floatLeg, 0, 0.04, 'YXZ');

      // Calm slightly raised arms resting comfortably inside the glowing ring
      this.leftArmGroup.position.set(-0.34, 0.62, 0);
      this.rightArmGroup.position.set(0.34, 0.62, 0);
      this.leftArmGroup.rotation.set(-0.18, 0, -0.28, 'YXZ');
      this.rightArmGroup.rotation.set(-0.18, 0, 0.28, 'YXZ');

      const skiPitch = lerp(-0.18, pitchRad, levelBlend);
      this.leftSkiGroup.position.set(-0.22, 0.04, 0);
      this.leftSkiGroup.rotation.set(skiPitch + floatLeg * 0.35, 0, -0.02, 'YXZ');
      this.rightSkiGroup.position.set(0.22, 0.04, 0);
      this.rightSkiGroup.rotation.set(skiPitch - floatLeg * 0.35, 0, 0.02, 'YXZ');

      this.wasGrounded = curr.grounded;
      this.hasPrevHeading = false;
      this.headingRate = 0;
      this.airTimeSec = 0;
      this.cushionTimeSec = 0;
      this.peakAirDownSpeed = 0;
      this.updateSecondaryAnimations(
        simState,
        safeDt,
        'angel',
        0.18 * (1 - levelBlend),
        0,
        headingRad,
        pitchRad,
        0,
        0,
        0,
        false,
        0,
        0,
        0,
        0,
        0,
        t,
      );
      this.decayTransientTimers(safeDt);

      this.lastWorldPos.set(posX, posY, posZ);
      this.hasLastWorldPos = true;
      return;
    }

    // Detect recovery transition out of wipeout, airlift, or angel descent
    if (this.wasWipeout || this.wasAirlift || this.wasAngelDescent) {
      const cameFromAirlift = this.wasAirlift;
      const cameFromAngel = this.wasAngelDescent;
      this.wasWipeout = false;
      this.wasAirlift = false;
      this.wasAngelDescent = false;
      const jumpDist = this.hasLastWorldPos
        ? Math.hypot(posX - this.lastWorldPos.x, posY - this.lastWorldPos.y, posZ - this.lastWorldPos.z)
        : 999;
      this.captureStandStart(
        cameFromAngel ? false : cameFromAirlift || jumpDist > LOCAL_RECOVERY_TELEPORT_THRESH_M,
      );
      const standDur = cameFromAngel
        ? STAND_UP_DURATION_SEC * 0.65
        : cameFromAirlift
          ? STAND_UP_DURATION_SEC * 0.5
          : STAND_UP_DURATION_SEC;
      this.standUpDurationSec = standDur;
      this.standUpTimerSec = standDur;
      this.wasGrounded = curr.grounded;
      this.airTimeSec = 0;
      this.cushionTimeSec = 0;
      this.peakAirDownSpeed = 0;
      this.landingSquash = 0;
      this.landingSquashVel = 0;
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

    const brakeAmount = clamp(lerp(prev.brakeAmount, curr.brakeAmount, t), 0, 1);
    const tuckAmount = clamp(lerp(prev.tuckAmount, curr.tuckAmount, t), 0, 1);
    const prevCw = clampFinite(prev.contactWeight, 0, 1, prev.grounded ? 1 : 0);
    const currCw = clampFinite(curr.contactWeight, 0, 1, curr.grounded ? 1 : 0);
    const contactWeight = lerp(prevCw, currCw, t);
    const grounded = curr.grounded;
    const conformTarget = Math.max(grounded ? 1 : 0, contactWeight);
    const speedNorm = clamp(speed / 35, 0, 1);
    const targetWalk = curr.walking && grounded ? 1 : 0;
    const targetPole = curr.poling && !curr.walking && grounded ? 1 : 0;
    if (simState.tickCount === 0) {
      this.walkBlend = targetWalk;
      this.poleBlend = targetPole;
      this.groundConformBlend = conformTarget;
    } else if (safeDt > 0) {
      this.walkBlend = lerp(this.walkBlend, targetWalk, 1 - Math.exp(-12 * safeDt));
      const poleRate = targetPole > this.poleBlend ? 14 : 9;
      this.poleBlend = lerp(this.poleBlend, targetPole, 1 - Math.exp(-poleRate * safeDt));
      const conformRate = conformTarget >= this.groundConformBlend ? 28 : 10;
      this.groundConformBlend = lerp(
        this.groundConformBlend,
        conformTarget,
        1 - Math.exp(-conformRate * safeDt),
      );
    }

    const walkPhase = lerp(prev.walkPhaseRad, curr.walkPhaseRad, t);
    const legSin = Math.sin(walkPhase);
    const legCos = Math.cos(walkPhase);
    const leftLift = Math.max(0, legCos);
    const rightLift = Math.max(0, -legCos);
    const wb = this.walkBlend;
    const pb = this.poleBlend * (1 - wb) * (1 - clamp(brakeAmount * 2, 0, 1));
    const polePhase = lerp(prev.polingPhaseRad, curr.polingPhaseRad, t);
    const poleSin = Math.sin(polePhase);
    const poleStroke = poleSin + 0.18 * Math.sin(2 * polePhase);
    const polePush01 = clamp(0.5 - 0.5 * poleSin, 0, 1);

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
    // Framerate-independent exponential damping for cross-slope bank (zero mutation at dt <= 0, BUG-ENT-06)
    if (safeDt > 0) {
      this.skiBankRad = damp(this.skiBankRad, targetBankRad, grounded ? 20 : 9, safeDt);
    }

    // Snowplow V-wedge on brake (continuous 0..1 parallel -> wedge), or herringbone when walking
    const wedgeYaw = 0.36 * brakeAmount;
    const uphillRatio = clamp((pitchRad - 0.03) / 0.35, 0, 1);
    const herringboneYaw = lerp(0.06, 0.34, uphillRatio);
    const leftSkiYaw = lerp(-wedgeYaw, herringboneYaw, wb);
    const rightSkiYaw = lerp(wedgeYaw, -herringboneYaw, wb);
    const leftWalkZ = -wb * legSin * 0.24;
    const rightWalkZ = wb * legSin * 0.24;

    // 2. Per-ski 7-point terrain + ramp surface conforming (shared spine/ramp context per frame)
    const cosH = Math.cos(headingRad);
    const sinH = Math.sin(headingRad);
    const lBindWx = posX + (-0.22 * cosH + leftWalkZ * sinH) * s;
    const lBindWz = posZ + (0.22 * sinH + leftWalkZ * cosH) * s;
    const rBindWx = posX + (0.22 * cosH + rightWalkZ * sinH) * s;
    const rBindWz = posZ + (-0.22 * sinH + rightWalkZ * cosH) * s;
    const skiCarveRoll = -carveAngleRad * 0.35;

    prepareSkierSurfaceContext(posX, posZ, 3.0 * s, simState);
    try {
      solveConformedSkiPose(
        lBindWx,
        lBindWz,
        headingRad + leftSkiYaw,
        s,
        skiCarveRoll,
        posY,
        simState,
        _leftSkiOut,
        true,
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
        true,
      );
    } finally {
      clearSkierSurfaceContext();
    }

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

    // Track heading rate, lift-off impulse, and genuine airborne -> grounded landing squash impulse
    const animDt = clampFinite(safeDt, 0, 0.05, 0);
    if (simState.tickCount === 0 || !this.hasPrevHeading) {
      this.headingRate = 0;
    } else if (animDt > 1e-4) {
      const instRate = clamp(angleDelta(this.prevHeadingRad, headingRad) / animDt, -4, 4);
      this.headingRate = lerp(this.headingRate, instRate, 1 - Math.exp(-10 * animDt));
    }
    this.prevHeadingRad = headingRad;
    this.hasPrevHeading = true;

    const safeAnimDt = Number.isFinite(animDt) && animDt > 0 ? animDt : 0;
    if (simState.tickCount === 0) {
      this.wasGrounded = grounded;
      this.airTimeSec = 0;
      this.cushionTimeSec = 0;
      this.peakAirDownSpeed = 0;
    } else if (!grounded) {
      if (this.wasGrounded) {
        this.airTimeSec = 0;
        this.cushionTimeSec = 0;
        this.peakAirDownSpeed = 0;
        if (this.standUpTimerSec <= 0 && currCw < 0.5) {
          // Tail dips lower on lift-off (+rx lowers +Z tail); hat lags slightly back
          this.tailPitchVel += 6.2;
          this.hatMidPitchVel += 3.5;
        }
      }
      if (currCw < 0.15) {
        this.airTimeSec += safeAnimDt;
        this.cushionTimeSec = 0;
      } else {
        this.cushionTimeSec += safeAnimDt;
        if (this.cushionTimeSec >= 0.25) {
          this.airTimeSec = 0;
        }
      }
      if (-curr.velY > this.peakAirDownSpeed) {
        this.peakAirDownSpeed = -curr.velY;
      }
    } else if (!this.wasGrounded && this.airTimeSec > 0.12 && this.standUpTimerSec <= 0) {
      const impact = clamp(Math.max(this.peakAirDownSpeed / 14, this.airTimeSec / 0.75), 0.35, 1.0);
      this.landingSquashVel += impact * 12.0;
      this.lanternPitchVel += impact * 4.5;
      this.lanternRollVel += (carveAngleRad >= 0 ? -1 : 1) * impact * 3.5;
      this.hatMidPitchVel -= impact * 9.5;
      this.hatMidRollVel += (carveAngleRad >= 0 ? -1 : 1) * impact * 4.0;
      this.hatTipPitchVel -= impact * 13.0;
      this.hatTipRollVel += (carveAngleRad >= 0 ? -1 : 1) * impact * 6.5;
      this.earFoldVel -= impact * 5.0;
      // Tail raises slightly on landing (-rx raises +Z tail)
      this.tailPitchVel -= impact * 10.5;
      this.airTimeSec = 0;
      this.cushionTimeSec = 0;
      this.peakAirDownSpeed = 0;
    } else {
      this.airTimeSec = 0;
      this.cushionTimeSec = 0;
      this.peakAirDownSpeed = 0;
    }
    this.wasGrounded = grounded;

    // Step landingSquash spring before positioning upperBodyGroup
    if (animDt > 0) {
      const substeps = Math.max(1, Math.ceil(animDt / MAX_SPRING_SUBSTEP_DT));
      const h = animDt / substeps;
      for (let step = 0; step < substeps; step++) {
        this.landingSquashVel += (0 - this.landingSquash) * 120 * h - this.landingSquashVel * 14 * h;
        this.landingSquash = clamp(this.landingSquash + this.landingSquashVel * h, -0.25, 1.0);
      }
    }

    const squashActive = this.standUpTimerSec <= 0 ? clamp(this.landingSquash, -0.08, 0.9) : 0;
    const launchPop =
      !grounded && this.airTimeSec < 0.15 ? Math.sin((this.airTimeSec / 0.15) * Math.PI) * 0.06 : 0;
    const cheerU =
      this.cheerTimerSec > 0 ? clamp(1 - this.cheerTimerSec / DELIVERY_CHEER_DURATION_SEC, 0, 1) : 0;
    const cheerEnv = this.cheerTimerSec > 0 ? Math.sin(cheerU * Math.PI) : 0;
    const cheerPump = this.cheerTimerSec > 0 ? Math.sin(cheerU * Math.PI * 3) * 0.22 : 0;

    // 3. Body, torso, head, legs & arms target pose (seated onto average binding height)
    const avgSkiLocalY = 0.5 * (lLocalY + rLocalY);
    const avgSkiPitch = 0.5 * (lPitch + rPitch);
    const leanBaseY = _leftSkiOut.valid || _rightSkiOut.valid ? avgSkiLocalY - 0.04 : 0;

    this.leanGroup.position.set(0, leanBaseY, 0);
    this.leanGroup.rotation.set(avgSkiPitch * 0.85, 0, -carveAngleRad * 0.85, 'YXZ');

    const skiCrouchY = !grounded
      ? 0.31 + launchPop
      : lerp(0.42 - speedNorm * 0.08 - tuckAmount * 0.11, 0.28, brakeAmount);
    const skiLeanX = !grounded
      ? this.activeVariant === 'jackalope'
        ? -0.48
        : -0.35
      : lerp(-0.18 - speedNorm * 0.16 - tuckAmount * 0.34, 0.12, brakeAmount);
    const walkTorsoY = 0.44 + Math.abs(legSin) * 0.045;
    const walkLeanX = -0.06 - uphillRatio * 0.16;
    const upperY =
      lerp(skiCrouchY, walkTorsoY, wb) -
      squashActive * 0.22 * (1 - wb) +
      pb * lerp(0.02, -0.055, polePush01) +
      0.05 * cheerEnv;

    this.upperBodyGroup.position.set(0, upperY, 0);
    this.upperBodyGroup.rotation.set(
      lerp(skiLeanX, walkLeanX, wb) -
        squashActive * 0.2 * (1 - wb) +
        pb * lerp(0.06, -0.24, polePush01),
      carveAngleRad * 0.24 * (1 - wb),
      wb * legSin * 0.065 + this.stumbleSide * 0.16 * stumbleEnv,
      'YXZ',
    );

    this.headGroup.position.set(0, 0.72, 0);
    this.headGroup.rotation.set(
      clamp(
        -pitchRad * 0.3 + tuckAmount * 0.24 + pb * lerp(-0.04, 0.14, polePush01),
        -0.25,
        0.35,
      ),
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

    const carveNorm = clamp(carveAngleRad / 0.45, -1, 1);
    const carveAbs = Math.abs(carveNorm);
    const landingFlare = Math.max(0, squashActive) * 0.28;
    const tuckArmBlend = tuckAmount;

    let leftSkiArmX: number;
    let rightSkiArmX: number;
    let leftSkiArmZ: number;
    let rightSkiArmZ: number;

    if (this.activeVariant === 'jackalope') {
      if (!grounded) {
        // Compact aerial racer tuck showcasing Jackalope's Air Boost perk
        leftSkiArmX = 0.55;
        rightSkiArmX = 0.55;
        leftSkiArmZ = -0.26;
        rightSkiArmZ = 0.26;
      } else {
        const skaterBackX = lerp(lerp(-0.22, -0.78, speedNorm), -0.95, tuckArmBlend);
        const bob = Math.sin(this.windPhaseRad * 0.9) * 0.06 * speedNorm;
        leftSkiArmX = skaterBackX + bob + 0.22 * brakeAmount;
        rightSkiArmX = skaterBackX - bob + 0.22 * brakeAmount;
        leftSkiArmZ = -0.18 - landingFlare - 0.18 * brakeAmount;
        rightSkiArmZ = 0.18 + landingFlare + 0.18 * brakeAmount;
        if (carveNorm > 0) {
          leftSkiArmZ -= 0.34 * carveAbs;
          leftSkiArmX += 0.24 * carveAbs;
          rightSkiArmZ -= 0.06 * carveAbs;
        } else if (carveNorm < 0) {
          rightSkiArmZ += 0.34 * carveAbs;
          rightSkiArmX += 0.24 * carveAbs;
          leftSkiArmZ += 0.06 * carveAbs;
        }
      }
    } else if (!grounded) {
      const airBob = Math.sin(this.windPhaseRad * 0.9) * 0.18;
      leftSkiArmX = -0.25 + airBob;
      rightSkiArmX = -0.25 - airBob;
      leftSkiArmZ = -0.62;
      rightSkiArmZ = 0.62;
    } else {
      const skiArmSwing = Math.sin(this.windPhaseRad * 1.1) * 0.1 * speedNorm;
      leftSkiArmX = lerp(skiArmSwing, 0.34, tuckArmBlend) + 0.25 * brakeAmount;
      rightSkiArmX = lerp(-skiArmSwing, 0.34, tuckArmBlend) + 0.25 * brakeAmount;
      const baseArmOut = lerp(0.15, 0.05, tuckArmBlend) + landingFlare + 0.22 * brakeAmount;
      leftSkiArmZ = -baseArmOut;
      rightSkiArmZ = baseArmOut;
      if (carveNorm > 0) {
        leftSkiArmZ -= 0.42 * carveAbs;
        leftSkiArmX += 0.22 * carveAbs;
        rightSkiArmZ += 0.16 * carveAbs;
        rightSkiArmX += 0.34 * carveAbs;
      } else if (carveNorm < 0) {
        rightSkiArmZ += 0.42 * carveAbs;
        rightSkiArmX += 0.22 * carveAbs;
        leftSkiArmZ -= 0.16 * carveAbs;
        leftSkiArmX += 0.34 * carveAbs;
      }
    }

    if (pb > 1e-4) {
      const poleOutZ = lerp(0.24, 0.14, polePush01);
      const zBlend = pb * 0.65;
      if (this.activeVariant === 'badger' || this.activeVariant === 'clockwork') {
        const rightStaffX = lerp(-0.48, 0.56, clamp(0.5 + 0.45 * poleStroke, 0, 1));
        const leftPumpX = lerp(-0.42, 0.48, clamp(0.5 - 0.45 * poleStroke, 0, 1));
        leftSkiArmX = lerp(leftSkiArmX, leftPumpX, pb);
        rightSkiArmX = lerp(rightSkiArmX, rightStaffX, pb);
      } else if (this.activeVariant === 'jackalope') {
        const leftPumpX = lerp(-0.62, 0.46, clamp(0.5 + 0.45 * poleStroke, 0, 1));
        const rightPumpX = lerp(-0.62, 0.46, clamp(0.5 - 0.45 * poleStroke, 0, 1));
        leftSkiArmX = lerp(leftSkiArmX, leftPumpX, pb);
        rightSkiArmX = lerp(rightSkiArmX, rightPumpX, pb);
      } else {
        // Fox, Gnome, Nutcracker: synchronized double-poling
        const poleArmX = lerp(-0.58, 0.72, clamp(0.5 + 0.45 * poleStroke, 0, 1));
        leftSkiArmX = lerp(leftSkiArmX, poleArmX, pb);
        rightSkiArmX = lerp(rightSkiArmX, poleArmX, pb);
      }
      leftSkiArmZ = lerp(leftSkiArmZ, -poleOutZ, zBlend);
      rightSkiArmZ = lerp(rightSkiArmZ, poleOutZ, zBlend);
    }

    let leftArmX = lerp(leftSkiArmX, -legSin * 0.45 + 0.15, wb);
    let rightArmX = lerp(rightSkiArmX, legSin * 0.45 + 0.15, wb);
    let leftArmZ = lerp(leftSkiArmZ, -0.18, wb) - 0.45 * stumbleEnv;
    let rightArmZ = lerp(rightSkiArmZ, 0.18, wb) + 0.45 * stumbleEnv;

    if (cheerEnv > 0) {
      const cheerBlend = cheerEnv * (1 - wb * 0.5);
      rightArmX = lerp(rightArmX, 2.25 + cheerPump, cheerBlend);
      rightArmZ = lerp(rightArmZ, 0.48, cheerBlend);
      if (this.activeVariant === 'jackalope') {
        leftArmX = lerp(leftArmX, 1.65 + cheerPump * 0.7, cheerBlend);
        leftArmZ = lerp(leftArmZ, -0.42, cheerBlend);
      }
    }

    this.leftArmGroup.position.set(-0.34, 0.62, 0);
    this.rightArmGroup.position.set(0.34, 0.62, 0);
    this.leftArmGroup.rotation.set(leftArmX, 0, leftArmZ, 'YXZ');
    this.rightArmGroup.rotation.set(rightArmX, 0, rightArmZ, 'YXZ');

    // 4. Smooth post-wipeout stand-up blend onto conformed skis
    if (this.standUpTimerSec > 0) {
      const standProgress = clamp(
        1 - this.standUpTimerSec / Math.max(1e-4, this.standUpDurationSec),
        0,
        1,
      );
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

    // Update secondary appendages AFTER upperBodyGroup holds its final orientation
    this.updateSecondaryAnimations(
      simState,
      safeDt,
      'skiing',
      speedNorm,
      speed,
      headingRad,
      pitchRad,
      carveAngleRad,
      brakeAmount,
      tuckAmount,
      grounded,
      wb,
      legSin,
      pb,
      poleSin,
      stumbleEnv,
      t,
    );

    this.decayTransientTimers(safeDt);
  }

  private decayTransientTimers(safeDt: number): void {
    if (safeDt <= 0) return;
    if (this.stumbleTimerSec > 0) {
      this.stumbleTimerSec = Math.max(0, this.stumbleTimerSec - safeDt);
    }
    if (this.cheerTimerSec > 0) {
      this.cheerTimerSec = Math.max(0, this.cheerTimerSec - safeDt);
    }
  }

  private applyScarfChain(
    groups: readonly THREE.Group[],
    basePitch: number,
    baseYaw: number,
    carriedCount: number,
    flutterAmp: number,
    speedFreq: number,
    seed: number,
    pitchSplay: number,
    yawSplay: number,
  ): void {
    const count = groups.length;
    if (count === 0) return;
    const rawRootYaw = baseYaw + yawSplay;
    const rootBaseYaw = carriedCount > 0 ? Math.min(rawRootYaw, 0.08) : rawRootYaw;
    const clampedYawRem = rawRootYaw - rootBaseYaw;
    const rootBasePitch = basePitch + pitchSplay;

    for (let i = 0; i < count; i++) {
      const seg = groups[i]!;
      const segGain = i === 0 ? 0.22 : i === 1 ? 0.58 : i === 2 ? 0.95 : 1.28;
      const uP = this.windPhaseRad * speedFreq - i * 0.88;
      const uY = this.windPhaseRad * (speedFreq * 1.13) - i * 0.97;
      const uR = this.windPhaseRad * (speedFreq * 1.31) - i * 1.11;

      const flutP = sampleTurbulentFlutter(uP, seed) * 0.36 * segGain * flutterAmp;
      const flutY = sampleTurbulentFlutter(uY, seed + 3.7) * 0.42 * segGain * flutterAmp;
      const flutR = sampleTurbulentFlutter(uR, seed + 8.3) * 0.55 * segGain * flutterAmp;

      let rx = flutP;
      let ry = flutY;
      if (i === 0) {
        rx += rootBasePitch;
        ry += rootBaseYaw;
        if (carriedCount > 0) {
          ry = Math.min(ry, 0.08);
        }
      } else if (i === 1 && carriedCount > 0) {
        ry += clampedYawRem * 0.55;
      }

      seg.rotation.set(
        clamp(rx, -1.05, 1.25),
        clamp(ry, -1.2, 1.2),
        clamp(flutR, -1.1, 1.1),
        'YXZ',
      );
    }
  }

  private updateSecondaryAnimations(
    simState: ReadonlySimState,
    safeDt: number,
    mode: RigMotionMode,
    speedNorm: number,
    speed: number,
    headingRad: number,
    pitchRad: number,
    carveAngleRad: number,
    brakeAmount: number,
    tuckAmount: number,
    grounded: boolean,
    wb: number,
    legSin: number,
    pb: number,
    poleSin: number,
    stumbleEnv: number,
    alpha: number,
  ): void {
    const animDt = clampFinite(safeDt, 0, 0.05, 0);
    const blizzard = clampFinite(simState.activeWeather.blizzardIntensity, 0, 1, 0);
    const windLateral = finiteOr(simState.activeWeather.windLateral, 0);
    const windLateralNorm = clampFinite(windLateral / 8, -1, 1, 0);

    if (animDt > 0) {
      this.windPhaseRad += animDt * (3.6 + speedNorm * 6.8 + blizzard * 2.8);
    }

    const isSkiing = mode === 'skiing';
    const isWipeout = mode === 'wipeout';
    const isAirlift = mode === 'airlift';
    const elapsed = simState.elapsedSec;

    // World-space airflow opposing motion (+ lateral wind + gentle gravity droop)
    let airWx: number;
    let airWy: number;
    let airWz: number;
    if (isSkiing) {
      let vx = lerp(simState.prevSkier.velX, simState.currSkier.velX, alpha);
      let vy = lerp(simState.prevSkier.velY, simState.currSkier.velY, alpha);
      let vz = lerp(simState.prevSkier.velZ, simState.currSkier.velZ, alpha);
      if (Math.hypot(vx, vy, vz) < 0.05 && speed > 0.05) {
        vx = -Math.sin(headingRad) * speed;
        vy = Math.sin(pitchRad) * speed;
        vz = -Math.cos(headingRad) * speed;
      }
      airWx = -vx + windLateral * 0.45;
      airWy = -vy - 3.2;
      airWz = -vz;
    } else if (isAirlift) {
      airWx = windLateral * 0.6;
      airWy = -10.5;
      airWz = 3.0;
    } else if (isWipeout) {
      airWx = Math.sin(this.windPhaseRad * 1.3) * 8.0 + windLateral * 0.5;
      airWy = -2.0 + Math.cos(this.windPhaseRad * 1.7) * 5.0;
      airWz = 6.0;
    } else {
      airWx = Math.sin(elapsed * 2.2) * 1.8;
      airWy = 4.5;
      airWz = 1.6;
    }

    // Rotate world airflow into upperBodyGroup local space
    _upperWorldQuat
      .copy(this.rootGroup.quaternion)
      .multiply(this.leanGroup.quaternion)
      .multiply(this.bodyGroup.quaternion)
      .multiply(this.upperBodyGroup.quaternion);
    _invUpperWorldQuat.copy(_upperWorldQuat).invert();
    _airDir.set(airWx, airWy, airWz).applyQuaternion(_invUpperWorldQuat);
    if (isSkiing) {
      _airDir.x += this.headingRate * 1.4;
    }

    const scarfTargetYaw = clamp(Math.atan2(_airDir.x, Math.max(0.25, _airDir.z)), -1.15, 0.95);
    const scarfTargetPitch = clamp(
      Math.atan2(-_airDir.y, Math.max(0.25, Math.hypot(_airDir.x, _airDir.z))),
      -0.85,
      1.15,
    );
    if (simState.tickCount === 0) {
      this.scarfBasePitch = scarfTargetPitch;
      this.scarfBaseYaw = scarfTargetYaw;
    } else if (animDt > 0) {
      const scarfSmooth = 1 - Math.exp(-16 * animDt);
      this.scarfBasePitch = lerp(this.scarfBasePitch, scarfTargetPitch, scarfSmooth);
      this.scarfBaseYaw = lerp(this.scarfBaseYaw, scarfTargetYaw, scarfSmooth);
    }

    const airSpeedNorm = clamp(Math.hypot(airWx, airWy, airWz) / 32, 0, 1);

    const torsoCompRx = isSkiing ? clamp(-this.upperBodyGroup.rotation.x * 0.55, 0, 0.38) : 0;
    const tailSwingTarget = isSkiing
      ? clamp(
          -carveAngleRad * 1.45 -
            (carveAngleRad - this.carveLag) * 1.1 +
            clamp(_airDir.x / Math.max(6, speed), -0.35, 0.35) * 0.45,
          -1.25,
          1.25,
        )
      : isWipeout
        ? Math.sin(this.windPhaseRad * 2.0) * 0.65
        : 0;
    const tailPitchTarget = isSkiing
      ? !grounded
        ? clamp(0.42 + simState.currSkier.velY * 0.045, 0.08, 0.68)
        : torsoCompRx -
          clamp(this.landingSquash, 0, 1) * 0.65 -
          poleSin * 0.10 * pb +
          stumbleEnv * 0.38
      : isWipeout
        ? 0.2 * Math.sin(this.windPhaseRad * 1.1)
        : 0.14;
    const earFoldTarget = isSkiing
      ? !grounded
        ? -0.34
        : lerp(-0.24, 0.56, clamp(speedNorm * 0.9 + tuckAmount * 0.45, 0, 1)) - 0.08 * pb
      : isAirlift
        ? -0.22
        : isWipeout
          ? 0.25
          : -0.18;
    const lanternPitchTarget = isSkiing
      ? -(speedNorm * 0.58 + blizzard * 0.22) +
        brakeAmount * 0.62 +
        legSin * 0.25 * wb +
        poleSin * 0.24 * pb +
        (!grounded ? -0.22 : 0)
      : isAirlift
        ? -0.18 + Math.sin(elapsed * 4.5) * 0.16
        : isWipeout
          ? Math.sin(this.windPhaseRad * 2.6) * 0.55
          : 0.06 + Math.sin(elapsed * 2.8) * 0.08;
    const lanternRollTarget = isSkiing
      ? -carveAngleRad * 0.85 + windLateralNorm * 0.22
      : isAirlift
        ? Math.sin(elapsed * 4.5) * 0.18
        : isWipeout
          ? Math.cos(this.windPhaseRad * 2.2) * 0.55
          : Math.sin(elapsed * 2.8) * 0.09;
    const hatMidPitchTarget = isSkiing
      ? 0.24 +
        speedNorm * 0.68 +
        blizzard * 0.28 -
        brakeAmount * 0.95 +
        poleSin * 0.22 * pb +
        (!grounded ? 0.22 : 0)
      : isAirlift
        ? -0.28
        : isWipeout
          ? Math.sin(this.windPhaseRad * 2.1) * 0.55
          : 0.16;
    const hatMidRollTarget = isSkiing
      ? 0.22 * (1 - speedNorm) +
        carveAngleRad * 1.15 +
        (carveAngleRad - this.carveLag) * 2.2 +
        windLateralNorm * 0.35 +
        legSin * 0.35 * wb
      : isAirlift
        ? Math.sin(elapsed * 4.5) * 0.28
        : isWipeout
          ? Math.cos(this.windPhaseRad * 1.9) * 0.62
          : Math.sin(elapsed * 2.8) * 0.18;

    const tipFlutP =
      sampleTurbulentFlutter(this.windPhaseRad * 1.35, 11.2) *
      (0.14 + 0.38 * speedNorm + 0.26 * blizzard);
    const tipFlutR =
      sampleTurbulentFlutter(this.windPhaseRad * 1.52, 15.8) *
      (0.16 + 0.42 * speedNorm + 0.3 * blizzard);

    if (animDt > 0) {
      const substeps = Math.max(1, Math.ceil(animDt / MAX_SPRING_SUBSTEP_DT));
      const h = animDt / substeps;
      for (let step = 0; step < substeps; step++) {
        // carveLag (k = 55, c = 10)
        this.carveLagVel += (carveAngleRad - this.carveLag) * 55 * h - this.carveLagVel * 10 * h;
        this.carveLag = clamp(this.carveLag + this.carveLagVel * h, -1.2, 1.2);

        // Badger lantern 2-axis pendulum (k = 28, c = 3.8)
        this.lanternPitchVel +=
          (lanternPitchTarget - this.lanternPitch) * 28 * h - this.lanternPitchVel * 3.8 * h;
        this.lanternPitch = clamp(this.lanternPitch + this.lanternPitchVel * h, -1.05, 0.95);
        this.lanternRollVel +=
          (lanternRollTarget - this.lanternRoll) * 28 * h - this.lanternRollVel * 3.8 * h;
        this.lanternRoll = clamp(this.lanternRoll + this.lanternRollVel * h, -0.95, 0.95);

        // Gnome 3-segment floppy hat: cascaded soft mid (k = 24, c = 2.7) & whippy tip (k = 14, c = 1.65)
        this.hatMidPitchVel +=
          (hatMidPitchTarget - this.hatMidPitch) * 24 * h - this.hatMidPitchVel * 2.7 * h;
        this.hatMidPitch = clamp(this.hatMidPitch + this.hatMidPitchVel * h, -0.85, 1.05);
        this.hatMidRollVel +=
          (hatMidRollTarget - this.hatMidRoll) * 24 * h - this.hatMidRollVel * 2.7 * h;
        this.hatMidRoll = clamp(this.hatMidRoll + this.hatMidRollVel * h, -1.1, 1.1);

        const hatTipPitchTarget = this.hatMidPitch * 0.95 - this.hatMidPitchVel * 0.075 + tipFlutP;
        const hatTipRollTarget = this.hatMidRoll * 1.15 - this.hatMidRollVel * 0.1 + tipFlutR;
        this.hatTipPitchVel +=
          (hatTipPitchTarget - this.hatTipPitch) * 14 * h - this.hatTipPitchVel * 1.65 * h;
        this.hatTipPitch = clamp(this.hatTipPitch + this.hatTipPitchVel * h, -1.05, 1.15);
        this.hatTipRollVel +=
          (hatTipRollTarget - this.hatTipRoll) * 14 * h - this.hatTipRollVel * 1.65 * h;
        this.hatTipRoll = clamp(this.hatTipRoll + this.hatTipRollVel * h, -1.15, 1.15);

        // Jackalope hare ears (k = 55, c = 8)
        this.earFoldVel += (earFoldTarget - this.earFold) * 55 * h - this.earFoldVel * 8 * h;
        this.earFold = clamp(this.earFold + this.earFoldVel * h, -0.55, 0.78);

        // Fox tail base + cascaded tip lag (k = 65/42, c = 8.2/5.4)
        this.tailSwingVel +=
          (tailSwingTarget - this.tailSwing) * 65 * h - this.tailSwingVel * 8.2 * h;
        this.tailSwing = clamp(this.tailSwing + this.tailSwingVel * h, -1.25, 1.25);

        const tailTipSwingTarget = this.tailSwing * 0.85 - this.tailSwingVel * 0.04;
        this.tailTipSwingVel +=
          (tailTipSwingTarget - this.tailTipSwing) * 42 * h - this.tailTipSwingVel * 5.4 * h;
        this.tailTipSwing = clamp(this.tailTipSwing + this.tailTipSwingVel * h, -1.35, 1.35);

        this.tailPitchVel +=
          (tailPitchTarget - this.tailPitch) * 65 * h - this.tailPitchVel * 8.2 * h;
        this.tailPitch = clamp(this.tailPitch + this.tailPitchVel * h, -0.65, 0.85);
      }
    }

    // Fox bushy tail (3 segments pointing straight back along +Z)
    if (this.foxTailGroups.length >= 3) {
      const wag = Math.sin(this.windPhaseRad * 0.52) * (0.04 + 0.05 * speedNorm);
      const safePitch = Math.max(this.tailPitch, -0.52);
      const seg0Ry = clamp(this.tailSwing * 0.42 + wag * 0.15, -0.62, 0.62);
      const seg1Ry = clamp(
        this.tailSwing * 0.38 + this.tailTipSwing * 0.25 + wag * 0.32,
        -0.62,
        0.62,
      );
      const seg2Ry = clamp(this.tailTipSwing * 0.58 + wag * 0.55, -0.72, 0.72);
      this.foxTailGroups[0]!.rotation.set(clamp(safePitch * 0.38, -0.25, 0.35), seg0Ry, 0, 'YXZ');
      this.foxTailGroups[1]!.rotation.set(clamp(safePitch * 0.36, -0.25, 0.35), seg1Ry, 0, 'YXZ');
      this.foxTailGroups[2]!.rotation.set(clamp(safePitch * 0.26, -0.2, 0.28), seg2Ry, 0, 'YXZ');
    }

    const flutterAmp = isWipeout
      ? 0.95
      : isAirlift
        ? 0.5
        : clamp(0.14 + 0.92 * airSpeedNorm + 0.48 * blizzard, 0.12, 1.35);

    // Fox trailing ochre scarf (4 segments aiming opposite motion + turbulent 3-axis flutter)
    if (this.foxScarfGroups.length > 0) {
      this.applyScarfChain(
        this.foxScarfGroups,
        this.scarfBasePitch,
        this.scarfBaseYaw,
        simState.carriedCount,
        flutterAmp,
        1.65,
        0.4,
        0,
        0,
      );
    }

    // Jackalope twin crimson scarves (4 segments each, independent chaotic seeds & frequencies)
    if (this.jackalopeUpperScarfGroups.length > 0) {
      this.applyScarfChain(
        this.jackalopeUpperScarfGroups,
        this.scarfBasePitch,
        this.scarfBaseYaw,
        simState.carriedCount,
        flutterAmp,
        2.05,
        2.3,
        -0.06,
        -0.05,
      );
    }
    if (this.jackalopeLowerScarfGroups.length > 0) {
      this.applyScarfChain(
        this.jackalopeLowerScarfGroups,
        this.scarfBasePitch,
        this.scarfBaseYaw,
        simState.carriedCount,
        flutterAmp,
        2.32,
        6.9,
        0.09,
        0.04,
      );
    }

    // Jackalope long hare ears
    if (this.jackalopeLeftEarGroup && this.jackalopeRightEarGroup) {
      const earFlutter = Math.sin(this.windPhaseRad * 2.3) * 0.06 * speedNorm;
      const splay = Math.max(0, -this.earFold) * 0.28 + (isSkiing && !grounded ? 0.14 : 0);
      this.jackalopeLeftEarGroup.rotation.set(
        clamp(this.earFold + earFlutter, -0.55, 0.78),
        0,
        clamp(splay, -0.25, 0.45),
        'YXZ',
      );
      this.jackalopeRightEarGroup.rotation.set(
        clamp(this.earFold - earFlutter * 0.7, -0.55, 0.78),
        0,
        clamp(-splay, -0.45, 0.25),
        'YXZ',
      );
    }

    // Badger swinging hanging lantern & warm flame shimmer
    // Compensate rightArmGroup rotation during cheer/airlift so the hanging lantern never flips upside-down (BUG-ENT-03)
    if (this.badgerLanternGroup) {
      let armCompBlend = 0;
      if (isAirlift) {
        armCompBlend = 1;
      } else if (isSkiing) {
        if (this.cheerTimerSec > 0) {
          const cheerU = clamp(1 - this.cheerTimerSec / DELIVERY_CHEER_DURATION_SEC, 0, 1);
          const cheerEnv = Math.sin(cheerU * Math.PI);
          armCompBlend = smoothstep(0, 0.25, cheerEnv);
        }
        armCompBlend = Math.max(armCompBlend, pb * 0.55);
      }
      if (armCompBlend > 1e-4) {
        _targetEuler.set(this.lanternPitch, 0, this.lanternRoll, 'YXZ');
        _lanternPendulumQuat.setFromEuler(_targetEuler);
        _invArmQuat.copy(this.rightArmGroup.quaternion).invert().multiply(_lanternPendulumQuat);
        if (armCompBlend >= 0.999) {
          this.badgerLanternGroup.quaternion.copy(_invArmQuat);
        } else {
          this.badgerLanternGroup.quaternion
            .copy(_lanternPendulumQuat)
            .slerp(_invArmQuat, armCompBlend);
        }
      } else {
        this.badgerLanternGroup.rotation.set(this.lanternPitch, 0, this.lanternRoll, 'YXZ');
      }
      if (this.badgerLanternGlowMesh) {
        this.badgerLanternGlowMesh.scale.setScalar(1 + Math.sin(this.windPhaseRad * 1.9) * 0.055);
      }
    }

    // Gnome 3-segment floppy scarlet hat cone
    if (this.gnomeHatGroups.length >= 3) {
      this.gnomeHatGroups[0]!.rotation.set(
        clamp(this.hatMidPitch * 0.38, -0.52, 0.55),
        0,
        clamp(this.hatMidRoll * 0.38, -0.58, 0.58),
        'YXZ',
      );
      this.gnomeHatGroups[1]!.rotation.set(
        clamp(this.hatMidPitch * 0.62, -0.75, 0.78),
        0,
        clamp(this.hatMidRoll * 0.62, -0.82, 0.82),
        'YXZ',
      );
      this.gnomeHatGroups[2]!.rotation.set(
        clamp(this.hatTipPitch, -0.95, 1.05),
        0,
        clamp(this.hatTipRoll, -1.05, 1.05),
        'YXZ',
      );
    }
  }

  dispose(): void {
    clearSkierSurfaceContext();
    this.gfx.disposeObject(this.rootGroup);
  }
}
