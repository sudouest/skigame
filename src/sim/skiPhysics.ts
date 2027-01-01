import {
  angleDelta,
  clamp,
  clampAngleAround,
  degToRad,
  lerp,
  lerpAngle,
  smoothstep,
  wrapAngle,
} from '../core/math';
import {
  GOAL_STAGE_MOTION_TUNING,
  GOAL_STOP_TARGET_S,
  PUSH_OFF_TUNING,
} from '../content/campaignLevels';
import {
  SKI_FEEL_TUNING,
  SPEED_PATCH_TUNING,
  type SkiFeelTuning,
  type SpeedPatchTuning,
} from '../content/gameplayTuning';
import {
  createGoalVillageRailSampleOut,
  sampleGoalVillageRailSide,
  type GoalStageThemeId,
  type GoalVillageLayout,
} from '../content/goalVillage';
import type { SkierDef, SurfaceType } from '../content/types';
import {
  createDeckSurfaceOut,
  createMountainSampleOut,
  createSpeedPatchEvalOut,
  decodeDeckSurfaceType,
  evaluateDeckSurfaceAt,
  evaluateSpeedPatchAt,
  type DeckSurfaceOut,
  type MountainSampleOut,
  type PlayerIntent,
  type ReadonlySurfaceSample,
  type SkierPose,
  type SpeedPatchEvalOut,
  type SurfaceQueryView,
  type SurfaceSample,
  type TerrainFieldView,
} from './contracts';
import type { EntityPools, RampPool, SkiTrackPool } from './entityPools';
import {
  createHeightPatchNormalOut,
  createWorldMoveRequest,
  createWorldMoveResult,
  MAX_CLIMBABLE_SLOPE_RAD,
  type HeightPatchNormalOut,
  type WorldContactSolver,
  type WorldMoveRequest,
  type WorldMoveResult,
} from './physics/worldContactSolver';

export const SKI_GRAVITY = SKI_FEEL_TUNING.gravityMps2;
export const AIR_DRAG_LINEAR = 0.04;
export const AIR_DRAG_QUADRATIC = 0.0055;
const POINTER_STEER_GAIN = 8.0;
const MAX_CARVE_ANGLE_RAD = 0.55;
const SKI_TRACK_SAMPLE_DIST_M = 0.85;

const RESTORE_TORQUE_START_RAD = degToRad(80);
const RESTORE_TORQUE_FULL_RAD = degToRad(115);
const RESTORE_TORQUE_MAX_RAD_PER_SEC = 5.8;

const AIRBORNE_HYSTERESIS_SEC = 0.07;
const AIRBORNE_MICROHOP_CLEARANCE_M = 0.12;
const CREST_LOOKAHEAD_SEC = 0.08;
const STICK_TO_FLOOR_STEP_DOWN_M = 0.65;
const FLOOR_SEAT_BIAS_MPS = 0.65;
const FLOOR_SAFETY_PENETRATION_M = 0.60;

function computeCapsuleSlopeHoverM(radius: number, padding: number, normalY: number): number {
  const safeNy = Math.max(0.35, normalY);
  return radius * (1 / safeNy - 1) + padding / safeNy;
}

// Leg-suspension crest detach budgets (m) at T = 0.08 s — strictly above the +0.165 m
// single 4.00 deg 0.5 m heightfield facet noise floor at 42 m/s.
const DETACH_SUSP_POWDER_M = 0.28;
const DETACH_SUSP_PACKED_M = 0.24;
const DETACH_SUSP_ICE_M = 0.22;
const DETACH_SUSP_ROCK_M = 0.0;

// Speed- and edge-set leg-suspension scaling on groomed snow.
const DETACH_SPEED_START_MPS = 22.0;
const DETACH_SPEED_FULL_MPS = 38.0;
const DETACH_SPEED_BONUS_M = 0.24;
const DETACH_EDGE_BONUS_M = 0.14;
const DETACH_OFF_PISTE_BONUS_SCALE = 0.35;

// Non-ramp airborne downforce pulls involuntary high-speed terrain pops back onto snow
// without affecting intentional ramp launches, rock drops, or chasm jumps.
const AIR_DOWNFORCE_SPEED_START_MPS = 21.0;
const AIR_DOWNFORCE_SPEED_FULL_MPS = 36.0;
const AIR_DOWNFORCE_MAX_EXTRA_GRAV_MULT = 0.85;
const AIR_DOWNFORCE_EDGE_EXTRA_MULT = 0.35;
const AIR_DOWNFORCE_CLEARANCE_FADE_START_M = 2.5;
const AIR_DOWNFORCE_MAX_CLEARANCE_M = 4.5;

// Continuous snow-bite compliance envelopes (m) for contactWeight in [0, 1].
const CONTACT_ENV_POWDER_M = 0.75;
const CONTACT_ENV_PACKED_M = 0.55;
const CONTACT_ENV_ICE_M = 0.32;
const CONTACT_ENV_ROCK_M = 0.0;

const V_SEP_FADE_START_MPS = 1.2;
const V_SEP_FADE_END_MPS = 3.5;
const CARVE_CATCHUP_DURATION_SEC = 0.22;
const CATCHUP_MAX_RAD_PER_SEC = 2.4;
const TUCK_PARTIAL_DECAY_SEC = 0.35;
const TUCK_AIR_DECAY_SEC = 0.14;
const TRACK_CONTACT_THRESHOLD = 0.30;
const TRACK_MAX_CLEARANCE_M = 0.22;

function getDetachSuspensionM(surfaceType: SurfaceType): number {
  switch (surfaceType) {
    case 'powder':
      return DETACH_SUSP_POWDER_M;
    case 'packed':
      return DETACH_SUSP_PACKED_M;
    case 'ice':
      return DETACH_SUSP_ICE_M;
    case 'rock':
      return DETACH_SUSP_ROCK_M;
    default: {
      const _exhaustive: never = surfaceType;
      throw new Error(`Unhandled surface type: ${String(_exhaustive)}`);
    }
  }
}

function computeDetachSuspensionM(
  surfaceType: SurfaceType,
  onPiste: boolean,
  inDeepChasm: boolean,
  speed: number,
  steerAbs: number,
  rawBrake: number,
): number {
  const base = getDetachSuspensionM(surfaceType);
  if (base <= 0 || inDeepChasm) return 0;
  const speedBonus =
    DETACH_SPEED_BONUS_M * smoothstep(DETACH_SPEED_START_MPS, DETACH_SPEED_FULL_MPS, speed);
  const edgeEngage = clamp(Math.max(rawBrake, smoothstep(0.15, 0.75, steerAbs)), 0, 1);
  const edgeBonus = DETACH_EDGE_BONUS_M * edgeEngage;
  const pisteScale = onPiste ? 1.0 : DETACH_OFF_PISTE_BONUS_SCALE;
  return base + (speedBonus + edgeBonus) * pisteScale;
}

function getContactEnvelopeM(surfaceType: SurfaceType): number {
  switch (surfaceType) {
    case 'powder':
      return CONTACT_ENV_POWDER_M;
    case 'packed':
      return CONTACT_ENV_PACKED_M;
    case 'ice':
      return CONTACT_ENV_ICE_M;
    case 'rock':
      return CONTACT_ENV_ROCK_M;
    default: {
      const _exhaustive: never = surfaceType;
      throw new Error(`Unhandled surface type: ${String(_exhaustive)}`);
    }
  }
}

const WIPEOUT_TUMBLE_MU = 0.65;

const WALK_ENTER_FWD_SPEED_MPS = 0.25;
const WALK_ENTER_MAX_BACK_SPEED_MPS = 1.2;
const WALK_ENTER_MAX_LAT_SPEED_MPS = 2.5;
const WALK_STALL_DWELL_SEC = 0.18;
const WALK_ENTER_GRAV_MARGIN_MPS2 = 0.15;
const WALK_EXIT_GRAV_ACCEL_MPS2 = 0.60;
const WALK_BASE_SPEED_MPS = 3.2;
const WALK_MIN_UPHILL_SPEED_MPS = 1.2;
const WALK_ACCEL_MPS2 = 12.0;
const WALK_COS_MAX_ROCK_SLOPE = Math.cos(degToRad(35));
const WALK_STRIDE_LENGTH_M = 1.45;
const POLE_ACCEL_GAIN = 16.0;
const POLE_MAX_BRAKE_AMOUNT = 0.2;
const POLE_WALL_NY_ZERO = 0.65; // ~49.5 deg steep wall
const POLE_WALL_NY_FULL = 0.82; // ~35 deg normal slope ceiling
const POLE_VISUAL_ENTER_ACCEL_MPS2 = 0.45;
const POLE_VISUAL_EXIT_ACCEL_MPS2 = 0.15;
const POLE_CADENCE_MIN_RAD_PER_SEC = 7.0;
const POLE_CADENCE_MAX_RAD_PER_SEC = 10.5;
const TUCK_DWELL_SEC = 0.55;
const TUCK_MIN_SPEED_MPS = 10.0;
const TUCK_MAX_STEER_INPUT = 0.015;
const TUCK_MAX_CARVE_RAD = 0.07;
const TUCK_MAX_FALL_ANGLE_RAD = degToRad(18);
const TUCK_MIN_DOWNHILL_SIN = 0.06;
export const CHASM_TRAP_DEPTH_FRACTION = 0.5;

export interface MutableSkierPose {
  posX: number;
  posY: number;
  posZ: number;
  velX: number;
  velY: number;
  velZ: number;
  headingRad: number;
  carveAngleRad: number;
  pitchRad: number;
  speed: number;
  groundY: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  grounded: boolean;
  contactWeight: number;
  braking: boolean;
  brakeAmount: number;
  tuckAmount: number;
  walking: boolean;
  walkPhaseRad: number;
  poling: boolean;
  polingPhaseRad: number;
}

export function createMutableSkierPose(): MutableSkierPose {
  return {
    posX: 0,
    posY: 0,
    posZ: 0,
    velX: 0,
    velY: 0,
    velZ: -12,
    headingRad: 0,
    carveAngleRad: 0,
    pitchRad: -0.22,
    speed: 12,
    groundY: 0,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    grounded: true,
    contactWeight: 1,
    braking: false,
    brakeAmount: 0,
    tuckAmount: 0,
    walking: false,
    walkPhaseRad: 0,
    poling: false,
    polingPhaseRad: 0,
  };
}

export function copySkierPose(src: SkierPose, dst: MutableSkierPose): void {
  dst.posX = src.posX;
  dst.posY = src.posY;
  dst.posZ = src.posZ;
  dst.velX = src.velX;
  dst.velY = src.velY;
  dst.velZ = src.velZ;
  dst.headingRad = src.headingRad;
  dst.carveAngleRad = src.carveAngleRad;
  dst.pitchRad = src.pitchRad;
  dst.speed = src.speed;
  dst.groundY = src.groundY;
  dst.normalX = src.normalX;
  dst.normalY = src.normalY;
  dst.normalZ = src.normalZ;
  dst.grounded = src.grounded;
  dst.contactWeight = src.contactWeight;
  dst.braking = src.braking;
  dst.brakeAmount = src.brakeAmount;
  dst.tuckAmount = src.tuckAmount;
  dst.walking = src.walking;
  dst.walkPhaseRad = src.walkPhaseRad;
  dst.poling = src.poling;
  dst.polingPhaseRad = src.polingPhaseRad;
}

export interface PhysicsStepOutcome {
  wallImpactKind: 'none' | 'wall_scrape' | 'wall_crash';
  wallImpactSpeed: number;
  landingImpactKind: 'none' | 'hard_landing_stumble' | 'hard_landing_wipeout';
  landingImpactSpeed: number;
  hitHazardIndex: number;
  hitCreatureIndex: number;
  hitStructureIndex: number;
  rampLaunched: boolean;
  enteredSpeedPatchIndex: number;
  enteredSpeedPatchKind: 0 | 1;
  enteredSpeedPatchStrength: number;
}

export function createPhysicsStepOutcome(): PhysicsStepOutcome {
  return {
    wallImpactKind: 'none',
    wallImpactSpeed: 0,
    landingImpactKind: 'none',
    landingImpactSpeed: 0,
    hitHazardIndex: -1,
    hitCreatureIndex: -1,
    hitStructureIndex: -1,
    rampLaunched: false,
    enteredSpeedPatchIndex: -1,
    enteredSpeedPatchKind: 0,
    enteredSpeedPatchStrength: 0,
  };
}

export interface PhysicsStepContext {
  readonly skierDef: SkierDef;
  readonly surfaceQuery: SurfaceQueryView;
  readonly terrain: TerrainFieldView;
  readonly pools: EntityPools;
  readonly contactSolver: WorldContactSolver;
  readonly surface: SurfaceSample;
  readonly ramps: RampPool;
  readonly skiTracks: SkiTrackPool;
  readonly invulnerable: boolean;
  readonly inGoalStage?: boolean;
  readonly goalThemeId?: GoalStageThemeId;
  readonly goalVillageLayout?: GoalVillageLayout | null;
}

/**
 * Computes directional ramp lip launch pitch (rad) with smooth speed saturation above 28 m/s
 * so faster speeds yield noticeably bigger hang time while preserving ramp tier separation.
 */
export function computeRampLaunchPitchRad(
  speed3d: number,
  rampPitchRad: number,
  rampHeight: number,
  rampLength: number,
  rawBoostDeg: number,
): number {
  const geometricDeckDeg =
    (Math.atan2(Math.max(0, rampHeight), Math.max(1e-4, rampLength)) * 180) / Math.PI;
  const highSpeedFloorDeg = Math.min(rawBoostDeg, geometricDeckDeg + 1.0);
  const highSpeedBoostDeg = clamp(rawBoostDeg * 0.78, highSpeedFloorDeg, rawBoostDeg);
  const satBoostDeg = lerp(rawBoostDeg, highSpeedBoostDeg, smoothstep(28, 42, speed3d));
  return clamp(rampPitchRad * 0.55 + degToRad(satBoostDeg), -0.35, 0.62);
}

/**
 * Computes the material- and speed-aware max climbable slope angle (rad):
 * - Rock: strictly capped at `feel.rockMaxSlopeDeg` (default 42 deg), never boosted by speed.
 * - Groomed on-piste snow while skiing (not walking): ramps smoothly from 52 deg up to
 *   `feel.snowWallMaxSlopeDeg` (default 70 deg) across `[snowWallMinSpeedMps, snowWallFullSpeedMps]`.
 * - Walking or off-piste snow: strictly capped at `MAX_CLIMBABLE_SLOPE_RAD` (52 deg).
 */
export function computeDynamicMaxSlopeRad(
  onPiste: boolean,
  surfaceType: SurfaceType,
  speed: number,
  walkingActive: boolean,
  feel: SkiFeelTuning,
): number {
  if (surfaceType === 'rock') {
    return degToRad(feel.rockMaxSlopeDeg);
  }
  if (onPiste && !walkingActive) {
    const t = smoothstep(feel.snowWallMinSpeedMps, feel.snowWallFullSpeedMps, speed);
    return lerp(MAX_CLIMBABLE_SLOPE_RAD, degToRad(feel.snowWallMaxSlopeDeg), t);
  }
  return MAX_CLIMBABLE_SLOPE_RAD;
}

interface SurfaceDynamicsParams {
  muK: number;
  cAero: number;
  cPlough: number;
  effectiveGrip: number;
  surfaceTurnScale: number;
}

/**
 * Layer A True-3D Ski Dynamics (`SkiPhysics` / `SkiDynamics`) backed by Layer B (`WorldContactSolver`).
 *
 * Guarantees:
 * - True 3D orthonormal tangent-plane basis (f_hat, r_hat perp n_hat) and exact 3D tangential gravity
 *   (-g f_y, -g r_y) with ZERO `velY = slopeVelY` vertical velocity fabrication.
 * - Hard 52 deg climbability invariant (`grounded === false` whenever `n_y < cos(52 deg)`).
 * - Hybrid carve-arc + controlled breakaway: exact norm-preserving 3D tangent-plane rotation up to
 *   the surface edge-grip ceiling, with dissipative skid damping on overflow, ice, and braking.
 * - High-drag rock (`mu_k = 0.40`, `c_plough = 0.20`), lively snow/powder, slippery ice + `iceGrip` perk.
 * - Continuous angular restoring torque + safe local `fallLine` stall pivot (zero hard snap teleports).
 * - dt-invariant normal-away convex crest detachment toggling Jolt `StickToFloor` + airborne hysteresis.
 * - Solid 3D wipeout tumble with 3D tangential gravity, tumble friction (`mu = 0.65`), and solid obstacle deflection.
 */
export class SkiPhysics {
  private readonly feelTuning: SkiFeelTuning;
  private readonly speedPatchTuning: SpeedPatchTuning;
  private readonly cosRockMaxSlope: number;
  private readonly cosSnowWallMaxSlope: number;
  private activeRampIndex = -1;
  private activeDeckIndex = -1;
  private speedBoostRemainingSec = 0;
  private speedBoostIntensity = 0;
  private lastSpeedPatchIdx = -1;
  private trackAccumDist = 0;
  private wasTrackGrounded = true;
  private physicallyGrounded = true;
  private airborneTimeSec = 0;
  private contactWeight = 1;
  private rampLaunchActive = false;
  private carveCatchupTimerSec = 0;
  private lastSampleX = NaN;
  private lastSampleZ = NaN;
  private lastSampleSegId = -1;
  private lastSolverX = NaN;
  private lastSolverY = NaN;
  private lastSolverZ = NaN;
  private contactNormalX = 0;
  private contactNormalY = 1;
  private contactNormalZ = 0;
  private hasJoltContactNormal = false;
  private walkingActive = false;
  private walkStallTimerSec = 0;
  private polingActive = false;
  private tuckDwellSec = 0;
  private tuckAmount = 0;
  private goalAtRest = false;
  private goalGliding = false;
  private goalBrakeBlend = 0;
  private goalTargetSpeedMps = GOAL_STAGE_MOTION_TUNING.glideTargetSpeedMps;
  private pushBoostTimerSec = 0;
  private pushBoostTargetSpeedMps = 0;
  private pushTurnActive = false;
  private pushTurnTargetHeadingRad = 0;
  private pushTurnElapsedSec = 0;

  private readonly moveReq: WorldMoveRequest = createWorldMoveRequest();
  private readonly moveRes: WorldMoveResult = createWorldMoveResult();
  private readonly patchAheadScratch: HeightPatchNormalOut = createHeightPatchNormalOut();
  private readonly smoothNormalScratch: HeightPatchNormalOut = createHeightPatchNormalOut();
  private readonly cliffAheadScratch: HeightPatchNormalOut = createHeightPatchNormalOut();
  private readonly cliffAheadMountainScratch: MountainSampleOut = createMountainSampleOut();
  private readonly deckSurfaceScratch: DeckSurfaceOut = createDeckSurfaceOut();
  private readonly speedPatchScratch: SpeedPatchEvalOut = createSpeedPatchEvalOut();
  private readonly surfaceParamsScratch: SurfaceDynamicsParams = {
    muK: 0.03,
    cAero: 0.0055,
    cPlough: 0.018,
    effectiveGrip: 1.0,
    surfaceTurnScale: 1.0,
  };

  constructor(
    feelTuning: SkiFeelTuning = SKI_FEEL_TUNING,
    speedPatchTuning: SpeedPatchTuning = SPEED_PATCH_TUNING,
  ) {
    this.feelTuning = feelTuning;
    this.speedPatchTuning = speedPatchTuning;
    this.cosRockMaxSlope = Math.cos(degToRad(feelTuning.rockMaxSlopeDeg));
    this.cosSnowWallMaxSlope = Math.cos(degToRad(feelTuning.snowWallMaxSlopeDeg));
  }

  reset(): void {
    this.activeRampIndex = -1;
    this.activeDeckIndex = -1;
    this.speedBoostRemainingSec = 0;
    this.speedBoostIntensity = 0;
    this.lastSpeedPatchIdx = -1;
    this.trackAccumDist = 0;
    this.wasTrackGrounded = true;
    this.physicallyGrounded = true;
    this.airborneTimeSec = 0;
    this.contactWeight = 1;
    this.rampLaunchActive = false;
    this.carveCatchupTimerSec = 0;
    this.contactNormalX = 0;
    this.contactNormalY = 1;
    this.contactNormalZ = 0;
    this.hasJoltContactNormal = false;
    this.walkingActive = false;
    this.walkStallTimerSec = 0;
    this.polingActive = false;
    this.tuckDwellSec = 0;
    this.tuckAmount = 0;
    this.goalAtRest = false;
    this.goalGliding = false;
    this.goalBrakeBlend = 0;
    this.goalTargetSpeedMps = GOAL_STAGE_MOTION_TUNING.glideTargetSpeedMps;
    this.pushBoostTimerSec = 0;
    this.pushBoostTargetSpeedMps = 0;
    this.pushTurnActive = false;
    this.pushTurnTargetHeadingRad = 0;
    this.pushTurnElapsedSec = 0;
    this.invalidateSurfaceCache();
    this.invalidateSolverPose();
  }

  isGoalAtRest(): boolean {
    return this.goalAtRest;
  }

  setGoalAtRest(atRest: boolean): void {
    this.goalAtRest = atRest;
  }

  isGoalGliding(): boolean {
    return this.goalGliding;
  }

  getSpeedBoostRemainingSec(): number {
    return this.speedBoostRemainingSec;
  }

  getSpeedBoostIntensity(): number {
    return this.speedBoostIntensity;
  }

  resetSpeedBoost(): void {
    this.speedBoostRemainingSec = 0;
    this.speedBoostIntensity = 0;
    this.lastSpeedPatchIdx = -1;
  }

  private decaySpeedBoost(dt: number): void {
    if (this.speedBoostRemainingSec > 0) {
      this.speedBoostRemainingSec = Math.max(0, this.speedBoostRemainingSec - dt);
      const lingerDur = this.speedPatchTuning.lingerDurationSec;
      const lingerRatio =
        lingerDur > 1e-4 ? clamp(this.speedBoostRemainingSec / lingerDur, 0, 1) : 0;
      this.speedBoostIntensity = Math.min(this.speedBoostIntensity, lingerRatio);
    } else {
      this.speedBoostIntensity = 0;
    }
  }

  onSpeedPatchSlotRemoved(removedIdx: number, movedFromIdx: number): void {
    if (this.lastSpeedPatchIdx < 0) return;
    if (this.lastSpeedPatchIdx === removedIdx) {
      this.lastSpeedPatchIdx = -1;
    } else if (this.lastSpeedPatchIdx === movedFromIdx) {
      this.lastSpeedPatchIdx = removedIdx;
    }
  }

  triggerStartPushOff(
    targetHeadingRad: number,
    launchSpeedMps: number,
    surface: ReadonlySurfaceSample,
    skier: MutableSkierPose,
  ): void {
    this.applyForwardLaunchImpulse(launchSpeedMps, surface, skier);
    this.pushBoostTargetSpeedMps = Math.max(0, launchSpeedMps);
    this.pushBoostTimerSec = PUSH_OFF_TUNING.boostDurationSec;
    this.beginPushOffTurn(targetHeadingRad, skier.headingRad);
  }

  triggerGoalPushOff(
    targetHeadingRad: number,
    launchSpeedMps: number,
    surface: ReadonlySurfaceSample,
    skier: MutableSkierPose,
  ): void {
    this.goalAtRest = false;
    this.goalGliding = true;
    this.goalTargetSpeedMps = launchSpeedMps;
    this.applyForwardLaunchImpulse(launchSpeedMps, surface, skier);
    this.beginPushOffTurn(targetHeadingRad, skier.headingRad);
  }

  private applyForwardLaunchImpulse(
    launchSpeedMps: number,
    surface: ReadonlySurfaceSample,
    skier: MutableSkierPose,
  ): void {
    skier.carveAngleRad = 0;
    skier.braking = false;
    skier.brakeAmount = 0;

    let nx = surface.normalX;
    let ny = surface.normalY;
    let nz = surface.normalZ;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-5) {
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;
    } else {
      nx = 0;
      ny = 1;
      nz = 0;
    }

    const fwdX = -Math.sin(skier.headingRad);
    const fwdZ = -Math.cos(skier.headingRad);
    const fDotN = fwdX * nx + fwdZ * nz;
    const rawFx = fwdX - fDotN * nx;
    const rawFy = -fDotN * ny;
    const rawFz = fwdZ - fDotN * nz;
    const fInvLen = 1 / Math.max(1e-5, Math.hypot(rawFx, rawFy, rawFz));
    const impulseSpeed = launchSpeedMps * PUSH_OFF_TUNING.initialImpulseFraction;
    skier.velX = rawFx * fInvLen * impulseSpeed;
    skier.velY = rawFy * fInvLen * impulseSpeed;
    skier.velZ = rawFz * fInvLen * impulseSpeed;
    skier.speed = impulseSpeed;
  }

  private beginPushOffTurn(targetHeadingRad: number, currentHeadingRad: number): void {
    const wrappedTarget = wrapAngle(targetHeadingRad);
    if (Math.abs(angleDelta(currentHeadingRad, wrappedTarget)) > PUSH_OFF_TUNING.turnCompleteThresholdRad) {
      this.pushTurnActive = true;
      this.pushTurnTargetHeadingRad = wrappedTarget;
      this.pushTurnElapsedSec = 0;
    } else {
      this.pushTurnActive = false;
      this.pushTurnElapsedSec = 0;
    }
  }

  invalidateSurfaceCache(): void {
    this.lastSampleX = NaN;
    this.lastSampleZ = NaN;
    this.lastSampleSegId = -1;
  }

  invalidateSolverPose(): void {
    this.lastSolverX = NaN;
    this.lastSolverY = NaN;
    this.lastSolverZ = NaN;
  }

  syncSolverPose(posX: number, posY: number, posZ: number): void {
    this.lastSolverX = posX;
    this.lastSolverY = posY;
    this.lastSolverZ = posZ;
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    if (!Number.isNaN(this.lastSampleX)) {
      this.lastSampleX -= dx;
      this.lastSampleZ -= dz;
    }
    if (!Number.isNaN(this.lastSolverX)) {
      this.lastSolverX -= dx;
      this.lastSolverY -= dy;
      this.lastSolverZ -= dz;
    }
  }

  stepSkiing(
    dt: number,
    intent: PlayerIntent,
    skier: MutableSkierPose,
    ctx: PhysicsStepContext,
    outcome: PhysicsStepOutcome,
  ): void {
    this.clearOutcome(outcome);
    const {
      skierDef,
      surfaceQuery,
      contactSolver,
      surface,
      ramps,
      skiTracks,
    } = ctx;

    const prevPosX = skier.posX;
    const prevPosY = skier.posY;
    const prevPosZ = skier.posZ;

    const inGoalStage = Boolean(ctx.inGoalStage);
    if (!inGoalStage) {
      this.goalAtRest = false;
      this.goalGliding = false;
      this.goalBrakeBlend = 0;
      this.goalTargetSpeedMps = GOAL_STAGE_MOTION_TUNING.glideTargetSpeedMps;
    }

    let syncPositionFirst = this.preparePhysicsStepPreamble(dt, skier, ctx, true, inGoalStage);

    if (inGoalStage && this.goalAtRest) {
      this.resetSpeedBoost();
      skier.velX = 0;
      skier.velY = 0;
      skier.velZ = 0;
      skier.speed = 0;
      skier.braking = false;
      skier.brakeAmount = 0;
      skier.contactWeight = 1;
      this.contactWeight = 1;
      this.rampLaunchActive = false;
      this.carveCatchupTimerSec = 0;
      skier.carveAngleRad = 0;
      skier.walking = false;
      this.walkingActive = false;
      this.walkStallTimerSec = 0;
      this.polingActive = false;
      skier.poling = false;
      this.tuckDwellSec = 0;
      this.tuckAmount = 0;
      this.pushTurnActive = false;
      this.pushTurnTargetHeadingRad = 0;
      this.pushTurnElapsedSec = 0;
      contactSolver.teleportCharacter(skier.posX, skier.posY, skier.posZ, 0, 0, 0);
      this.lastSampleX = skier.posX;
      this.lastSampleZ = skier.posZ;
      this.lastSampleSegId = surface.segmentId;
      this.syncSolverPose(skier.posX, skier.posY, skier.posZ);
      return;
    }

    // Use Jolt's actual supporting triangle normal when grounded (avoids smeared 1m central-diff
    // crease normals projecting horizontal speed upward into a >52 deg cliff!).
    const decks = ctx.pools.decks;
    const deckAtPose =
      decks.count > 0 &&
      evaluateDeckSurfaceAt(skier.posX, skier.posZ, skier.posY, decks, this.deckSurfaceScratch) &&
      this.deckSurfaceScratch.heightY > surface.groundY;
    const onDeckAtPose =
      deckAtPose && Math.abs(skier.posY - this.deckSurfaceScratch.heightY) <= 0.35;
    const trackedDeckValid = this.activeDeckIndex >= 0 && this.activeDeckIndex < decks.count;
    const activeDeckIdx = trackedDeckValid
      ? this.activeDeckIndex
      : onDeckAtPose
        ? this.deckSurfaceScratch.deckIndex
        : -1;
    const onActiveDeck = activeDeckIdx >= 0;
    const useJoltNormal =
      this.hasJoltContactNormal &&
      (this.physicallyGrounded || this.activeRampIndex >= 0 || onActiveDeck);
    let joltNx = useJoltNormal
      ? this.contactNormalX
      : onDeckAtPose
        ? this.deckSurfaceScratch.normalX
        : surface.normalX;
    let joltNy = useJoltNormal
      ? this.contactNormalY
      : onDeckAtPose
        ? this.deckSurfaceScratch.normalY
        : surface.normalY;
    let joltNz = useJoltNormal
      ? this.contactNormalZ
      : onDeckAtPose
        ? this.deckSurfaceScratch.normalZ
        : surface.normalZ;
    const nLen = Math.hypot(joltNx, joltNy, joltNz);
    if (nLen > 1e-5) {
      joltNx /= nLen;
      joltNy /= nLen;
      joltNz /= nLen;
    } else {
      joltNx = 0;
      joltNy = 1;
      joltNz = 0;
    }

    // Material-first dynamic slope ceiling: rock <= 42 deg, slow/off-piste/walk <= 52 deg,
    // high-speed groomed snow walls up to snowWallMaxSlopeDeg (70 deg).
    const surfaceType: SurfaceType = onActiveDeck
      ? decodeDeckSurfaceType(decks.surfaceTypeCode[activeDeckIdx]!)
      : this.activeRampIndex >= 0
        ? 'packed'
        : surface.surfaceType;
    const effectiveOnPiste = surface.onPiste || onActiveDeck;
    const preForceSpeed = Math.hypot(skier.velX, skier.velY, skier.velZ);
    const activeMaxSlopeRad = computeDynamicMaxSlopeRad(
      effectiveOnPiste,
      surfaceType,
      preForceSpeed,
      this.walkingActive,
      this.feelTuning,
    );
    const activeCosMaxSlope = Math.cos(activeMaxSlopeRad);

    const climbableHere = joltNy >= activeCosMaxSlope || this.activeRampIndex >= 0 || onActiveDeck;
    if (!climbableHere) {
      this.physicallyGrounded = false;
      skier.grounded = false;
      this.walkingActive = false;
      this.walkStallTimerSec = 0;
      this.polingActive = false;
    }

    // Smooth C0-continuous bilinear vertex normal for Layer A climbable snow dynamics;
    // keeps Jolt's raw triangle normal for seating, ramps, decks, rock, and steep cliff creases.
    let nx = joltNx;
    let ny = joltNy;
    let nz = joltNz;
    if (
      useJoltNormal &&
      climbableHere &&
      this.activeRampIndex < 0 &&
      !onActiveDeck &&
      surfaceType !== 'rock' &&
      contactSolver.samplePatchSmoothNormal
    ) {
      const smooth = contactSolver.samplePatchSmoothNormal(
        skier.posX,
        skier.posZ,
        activeCosMaxSlope,
        this.smoothNormalScratch,
      );
      if (smooth.valid && smooth.normalY >= activeCosMaxSlope) {
        let allowSmooth = true;
        const dotJolt =
          smooth.normalX * joltNx + smooth.normalY * joltNy + smooth.normalZ * joltNz;
        if (dotJolt < 0.990) {
          allowSmooth = false;
        } else {
          const hSpdPre = Math.hypot(skier.velX, skier.velZ);
          if (hSpdPre > 0.5) {
            const cellN = contactSolver.samplePatchNormal(
              skier.posX,
              skier.posZ,
              this.patchAheadScratch,
            );
            if (cellN.valid && cellN.normalY > 0.2) {
              const invH = 1 / hSpdPre;
              const dirX = skier.velX * invH;
              const dirZ = skier.velZ * invH;
              const smoothTan = -(dirX * smooth.normalX + dirZ * smooth.normalZ) / smooth.normalY;
              const cellTan = -(dirX * cellN.normalX + dirZ * cellN.normalZ) / cellN.normalY;
              if (smoothTan < cellTan - 0.025 || smoothTan > cellTan + 0.04) {
                allowSmooth = false;
              }
            }
          }
        }
        if (allowSmooth) {
          nx = smooth.normalX;
          ny = smooth.normalY;
          nz = smooth.normalZ;
        }
      }
    }

    const capRadius = contactSolver.capsuleRadius;
    const capPadding = contactSolver.capsulePadding;
    const terrainHoverM = computeCapsuleSlopeHoverM(capRadius, capPadding, joltNy);
    const preEffectiveGroundY = deckAtPose ? this.deckSurfaceScratch.heightY : surface.groundY;
    const preHoverM = !deckAtPose && !onActiveDeck && this.activeRampIndex < 0 ? terrainHoverM : 0;
    const preClearance = Math.max(0, skier.posY - preEffectiveGroundY - preHoverM);
    const effectiveGrounded =
      this.physicallyGrounded ||
      (this.airborneTimeSec < AIRBORNE_HYSTERESIS_SEC &&
        preClearance < AIRBORNE_MICROHOP_CLEARANCE_M &&
        climbableHere);

    const params = this.computeSurfaceDynamics(
      surfaceType,
      onActiveDeck ? 1.0 : surface.pisteWeight,
      skierDef,
    );
    const effectivePointerDelta = intent.pointerSteerDelta;
    const manualSteer = clamp(intent.steer + intent.pointerSteerDelta * POINTER_STEER_GAIN, -1, 1);
    const rawBrake = clamp(
      intent.brakeAmount !== undefined ? intent.brakeAmount : intent.brake ? 1 : 0,
      0,
      1,
    );
    const brakeAmount = effectiveGrounded ? rawBrake : 0;
    const braking = brakeAmount > 0.08;

    const rockWalkable = surfaceType !== 'rock' || ny >= WALK_COS_MAX_ROCK_SLOPE;
    const inDeepChasm =
      !onActiveDeck &&
      surface.inChasmZone &&
      surface.chasmWipeoutDepth > 0 &&
      surface.macroY - skier.posY >= surface.chasmWipeoutDepth * CHASM_TRAP_DEPTH_FRACTION;
    const canWalkHere =
      !inGoalStage &&
      this.physicallyGrounded &&
      climbableHere &&
      this.activeRampIndex < 0 &&
      brakeAmount < 0.25 &&
      rockWalkable &&
      !inDeepChasm;
    if (!canWalkHere) {
      this.walkingActive = false;
      this.walkStallTimerSec = 0;
    }

    // 2. Steering & continuous angular restoring torque (replaces hard +/-80 deg union-clamp snaps)
    const steerContactWeight =
      !this.rampLaunchActive &&
      !this.walkingActive &&
      !inGoalStage &&
      climbableHere &&
      surfaceType !== 'rock' &&
      !inDeepChasm
        ? this.contactWeight
        : 0;
    const steerGroundBlend = Math.max(effectiveGrounded ? 1 : 0, steerContactWeight);
    const isGroomedBank =
      effectiveGrounded &&
      !this.walkingActive &&
      !inGoalStage &&
      surface.onPiste &&
      surfaceType !== 'rock';
    const bankWeight = isGroomedBank ? smoothstep(0.95, 0.72, ny) : 0;
    const bankTurnScale = 1 + this.feelTuning.bankTurnRateBoost * bankWeight;
    const rawAirTurnScale = 0.58 * (skierDef.perk?.type === 'airBoost' ? 1.25 : 1.0);
    const airTurnScale = lerp(rawAirTurnScale, 1.0, steerGroundBlend);
    const groundedSurfaceTurn = this.walkingActive
      ? Math.max(params.surfaceTurnScale, 0.85)
      : params.surfaceTurnScale;
    const surfaceTurnScale = lerp(1.0, groundedSurfaceTurn, steerGroundBlend);
    const groundedResp = !this.walkingActive ? skierDef.handling.turnRate : 1.0;
    const responsiveness = lerp(1.0, groundedResp, steerGroundBlend);
    const baseTurnRateRad =
      this.feelTuning.baseTurnRateRadPerSec *
      airTurnScale *
      surfaceTurnScale *
      responsiveness *
      bankTurnScale;
    const turnRateRad = inGoalStage
      ? baseTurnRateRad *
        lerp(
          GOAL_STAGE_MOTION_TUNING.lowSpeedTurnScale,
          1.0,
          smoothstep(
            0.5,
            GOAL_STAGE_MOTION_TUNING.lowSpeedTurnThresholdMps,
            Math.hypot(skier.velX, skier.velZ),
          ),
        )
      : baseTurnRateRad;

    const trailYaw = Math.atan2(-surface.tangentX, -surface.tangentZ);
    const fallLineYaw = Math.atan2(-surface.fallLineX, -surface.fallLineZ);

    let steerInput = manualSteer;
    if (this.pushTurnActive) {
      this.pushTurnElapsedSec += dt;
      const err = angleDelta(skier.headingRad, this.pushTurnTargetHeadingRad);
      const absErr = Math.abs(err);
      const playerOverrode =
        braking ||
        !effectiveGrounded ||
        this.walkingActive ||
        Math.abs(effectivePointerDelta) > 0.01 ||
        Math.abs(intent.steer) >= PUSH_OFF_TUNING.manualSteerOverrideThreshold;

      if (
        playerOverrode ||
        absErr <= PUSH_OFF_TUNING.turnCompleteThresholdRad ||
        this.pushTurnElapsedSec >= PUSH_OFF_TUNING.maxTurnDurationSec
      ) {
        this.pushTurnActive = false;
        this.pushTurnElapsedSec = 0;
      } else {
        const easeIn = lerp(
          0.18,
          1.0,
          smoothstep(0, PUSH_OFF_TUNING.turnEaseInSec, this.pushTurnElapsedSec),
        );
        const maxSteer = PUSH_OFF_TUNING.turnMaxSteer * easeIn;
        const desiredSteer = clamp(
          -err * PUSH_OFF_TUNING.turnProportionalGain,
          -maxSteer,
          maxSteer,
        );
        const maxStepRad = Math.max(1e-4, turnRateRad * dt);
        const maxNoOvershootSteer = absErr / maxStepRad;
        const autoSteer =
          desiredSteer >= 0
            ? Math.min(desiredSteer, maxNoOvershootSteer)
            : Math.max(desiredSteer, -maxNoOvershootSteer);
        if (Math.abs(manualSteer) <= 0.01) {
          steerInput = autoSteer;
        } else {
          const handoffWeight = smoothstep(
            PUSH_OFF_TUNING.turnCompleteThresholdRad,
            degToRad(6),
            absErr,
          );
          steerInput = lerp(manualSteer, autoSteer, handoffWeight);
        }
      }
    }

    const prevHeadingRad = skier.headingRad;
    skier.headingRad = wrapAngle(skier.headingRad - steerInput * turnRateRad * dt);

    const deltaTrail = angleDelta(trailYaw, skier.headingRad);
    const absDeltaTrail = Math.abs(deltaTrail);

    if (inGoalStage) {
      this.tuckDwellSec = 0;
      this.tuckAmount = 0;
      skier.headingRad = clampAngleAround(
        skier.headingRad,
        trailYaw,
        GOAL_STAGE_MOTION_TUNING.maxGoalYawRad,
      );
    } else if (!this.walkingActive && absDeltaTrail > RESTORE_TORQUE_START_RAD) {
      const safeFallWeight =
        (1 - clamp(surface.pisteWeight, 0, 1)) * (surface.inChasmZone ? 0 : 1);
      const deltaFall = angleDelta(fallLineYaw, skier.headingRad);
      const fallAlignmentSuppression =
        safeFallWeight * (1 - smoothstep(degToRad(45), degToRad(80), Math.abs(deltaFall)));
      const torqueFactor =
        smoothstep(RESTORE_TORQUE_START_RAD, RESTORE_TORQUE_FULL_RAD, absDeltaTrail) *
        (1 - fallAlignmentSuppression);

      if (torqueFactor > 1e-4) {
        const pullSign = deltaTrail > 0 ? -1 : 1;
        const restoreMaxRadPerSec = RESTORE_TORQUE_MAX_RAD_PER_SEC * Math.max(1.0, responsiveness);
        const maxStep = Math.min(absDeltaTrail - RESTORE_TORQUE_START_RAD, restoreMaxRadPerSec * torqueFactor * dt);
        if (maxStep > 0) {
          skier.headingRad = wrapAngle(skier.headingRad + pullSign * maxStep);
        }
      }
    }

    const targetCarve = this.walkingActive ? 0 : steerInput * MAX_CARVE_ANGLE_RAD;
    skier.carveAngleRad = lerp(skier.carveAngleRad, targetCarve, 1 - Math.exp(-16.5 * dt));

    const fwdX = -Math.sin(skier.headingRad);
    const fwdZ = -Math.cos(skier.headingRad);
    const rightX = Math.cos(skier.headingRad);
    const rightZ = -Math.sin(skier.headingRad);

    // Check if a non-climbable cliff lies immediately ahead along travel direction.
    // O(1) heightfield patch normal check runs first; lazily query `ctx.terrain.evaluate`
    // ONLY when `normalY < cos(rockMaxSlopeDeg)` so flat/normal snow incurs zero extra cost.
    let cliffImmediatelyAhead = false;
    let aheadMaxSlopeRad = activeMaxSlopeRad;
    if (this.activeRampIndex < 0 && !onActiveDeck) {
      const hSpd = Math.hypot(skier.velX, skier.velZ);
      if (hSpd > 0.5) {
        const probeDist = Math.max(0.85, hSpd * dt * 1.6 + skierDef.stats.collisionRadius);
        const dirX = skier.velX / hSpd;
        const dirZ = skier.velZ / hSpd;
        const aheadX = skier.posX + dirX * probeDist;
        const aheadZ = skier.posZ + dirZ * probeDist;
        const cliffAhead = contactSolver.samplePatchNormal(
          aheadX,
          aheadZ,
          this.cliffAheadScratch,
        );
        if (cliffAhead.valid && cliffAhead.normalY < this.cosRockMaxSlope) {
          const aheadTerrain = ctx.terrain.evaluate(
            aheadX,
            aheadZ,
            this.cliffAheadMountainScratch,
          );
          aheadMaxSlopeRad = computeDynamicMaxSlopeRad(
            aheadTerrain.onPiste,
            aheadTerrain.surfaceType,
            preForceSpeed,
            this.walkingActive,
            this.feelTuning,
          );
          const aheadCosLimit = Math.cos(aheadMaxSlopeRad);
          if (
            this.physicallyGrounded &&
            hSpd > 2.0 &&
            cliffAhead.normalY < aheadCosLimit &&
            skier.velX * cliffAhead.normalX + skier.velZ * cliffAhead.normalZ < -1.0
          ) {
            cliffImmediatelyAhead = true;
          }
        }
      }
    }

    if (cliffImmediatelyAhead) {
      nx = joltNx;
      ny = joltNy;
      nz = joltNz;
    }

    // Compute partial-contact eligibility once cliffImmediatelyAhead is known, then update pose braking.
    const partialEligible =
      !this.rampLaunchActive &&
      !this.walkingActive &&
      !inGoalStage &&
      !cliffImmediatelyAhead &&
      climbableHere &&
      surfaceType !== 'rock' &&
      !inDeepChasm;
    const effPrevW = partialEligible ? this.contactWeight : 0;
    skier.brakeAmount = effectiveGrounded ? rawBrake : rawBrake * effPrevW;
    skier.braking = skier.brakeAmount > 0.08;

    if (this.carveCatchupTimerSec > 0) {
      if (this.walkingActive || rawBrake >= 0.25 || surfaceType === 'rock' || inGoalStage) {
        this.carveCatchupTimerSec = 0;
      } else {
        this.carveCatchupTimerSec = Math.max(0, this.carveCatchupTimerSec - dt);
      }
    }

    // 3. Apply Layer A 3D forces (strictly in 3D tangent plane when grounded; ballistic + XZ snow bite in air)
    let appliedRampLaunch = false;
    let appliedPoleAccel = 0;
    const wasOnRampIndex = this.activeRampIndex;
    const wasPhysicallyGrounded = this.physicallyGrounded;
    const preForceVelY = skier.velY;

    if (this.physicallyGrounded && climbableHere) {
      // Exact 3D orthonormal tangent-plane basis (f_hat, r_hat perpendicular to n_hat)
      const fDotN = fwdX * nx + fwdZ * nz;
      const rawFx = fwdX - fDotN * nx;
      const rawFy = -fDotN * ny;
      const rawFz = fwdZ - fDotN * nz;
      const fInvLen = 1 / Math.max(1e-5, Math.hypot(rawFx, rawFy, rawFz));
      const fHatX = rawFx * fInvLen;
      const fHatY = rawFy * fInvLen;
      const fHatZ = rawFz * fInvLen;

      // r_hat = f_hat x n_hat (right-handed, unit length since f_hat perp n_hat)
      const rHatX = fHatY * nz - fHatZ * ny;
      const rHatY = fHatZ * nx - fHatX * nz;
      const rHatZ = fHatX * ny - fHatY * nx;

      if (inGoalStage) {
        this.resetSpeedBoost();
        if (
          this.stepGoalStageMotion(
            dt,
            brakeAmount,
            ctx.goalThemeId ?? 'none',
            ctx.goalVillageLayout ?? null,
            ctx.surfaceQuery,
            surface,
            trailYaw,
            fHatX,
            fHatY,
            fHatZ,
            rHatX,
            rHatY,
            rHatZ,
            skier,
            contactSolver,
          )
        ) {
          syncPositionFirst = true;
        }
      } else {
        // Project current 3D velocity into tangent plane (strictly energy-conserving: ||v_t|| <= ||v||)
      let vFwd = skier.velX * fHatX + skier.velY * fHatY + skier.velZ * fHatZ;
      let vLat = skier.velX * rHatX + skier.velY * rHatY + skier.velZ * rHatZ;

      const gravity = this.feelTuning.gravityMps2;
      const normalLoad = gravity * ny;
      const netGravFwdAccel = -gravity * fHatY - params.muK * normalLoad;
      const minSpeed = clamp(skierDef.stats.minSpeed, 0, skierDef.stats.maxSpeed);
      const wallPoleScale = smoothstep(POLE_WALL_NY_ZERO, POLE_WALL_NY_FULL, ny);
      const canPoleHere =
        surfaceType !== 'rock' &&
        brakeAmount < POLE_MAX_BRAKE_AMOUNT &&
        !inDeepChasm &&
        this.feelTuning.poleMaxAccelMps2 > 0 &&
        wallPoleScale > 0;
      const effectivePoleMaxAccel = canPoleHere
        ? this.feelTuning.poleMaxAccelMps2 * wallPoleScale
        : 0;
      const netPoleFwdAccel = netGravFwdAccel + effectivePoleMaxAccel;
      if (this.walkingActive && netPoleFwdAccel > WALK_EXIT_GRAV_ACCEL_MPS2) {
        this.walkingActive = false;
        this.walkStallTimerSec = 0;
      }

      if (!this.walkingActive) {
        const handling = skierDef.handling;
        const deltaFall = angleDelta(fallLineYaw, skier.headingRad);
        const nyFactor = 0.45 + 0.55 * ny;

        // Pre-gravity norm-preserving 3D tangent-plane carve rotation (zero slip up to edge limit)
        const vTan = Math.hypot(vFwd, vLat);
        if (vFwd > 0.5 && vTan > 0.5 && surfaceType !== 'rock') {
          const baseUphillScale = 1 - smoothstep(0.0, 0.22, fHatY);
          const wallCarveBlend = surface.onPiste
            ? smoothstep(0.92, 0.72, ny) * smoothstep(8.0, 14.0, vTan)
            : 0;
          const wallUphillScale = lerp(
            1.0,
            this.feelTuning.snowWallCarveFloor,
            smoothstep(0.0, 0.62, fHatY),
          );
          const uphillCarveScale = lerp(baseUphillScale, wallUphillScale, wallCarveBlend);
          const aCarveMax =
            this.feelTuning.carveGripAccelMps2 *
            params.effectiveGrip *
            nyFactor *
            uphillCarveScale *
            (1 - this.feelTuning.brakeDriftFactor * brakeAmount);
          const maxCarveAngle = (aCarveMax * dt) / Math.max(vTan, 1.0);
          if (maxCarveAngle > 1e-6) {
            const prevFwdX = -Math.sin(prevHeadingRad);
            const prevFwdZ = -Math.cos(prevHeadingRad);
            const basisTurnRad = Math.atan2(
              -(prevFwdX * rHatX + prevFwdZ * rHatZ),
              prevFwdX * fHatX + prevFwdZ * fHatZ,
            );
            const desiredAlignRot = -Math.atan2(vLat, vFwd);
            let rotMag = 0;
            if (desiredAlignRot * basisTurnRad > 0) {
              rotMag = Math.min(Math.abs(desiredAlignRot), Math.abs(basisTurnRad), maxCarveAngle);
            } else if (this.carveCatchupTimerSec > 0 && Math.abs(basisTurnRad) < 1e-4) {
              rotMag = Math.min(
                Math.abs(desiredAlignRot),
                maxCarveAngle,
                CATCHUP_MAX_RAD_PER_SEC * dt,
              );
            }
            if (rotMag > 1e-6) {
              const carveRot = desiredAlignRot > 0 ? rotMag : -rotMag;
              const cosR = Math.cos(carveRot);
              const sinR = Math.sin(carveRot);
              const nextFwd = vFwd * cosR - vLat * sinR;
              const nextLat = vFwd * sinR + vLat * cosR;
              vFwd = nextFwd;
              vLat = nextLat;
            }
          }
        }

        const canTuckNow =
          brakeAmount < 0.05 &&
          Math.abs(steerInput) <= TUCK_MAX_STEER_INPUT &&
          Math.abs(skier.carveAngleRad) <= TUCK_MAX_CARVE_RAD &&
          Math.abs(deltaFall) <= TUCK_MAX_FALL_ANGLE_RAD &&
          -fHatY >= TUCK_MIN_DOWNHILL_SIN &&
          vFwd >= Math.max(TUCK_MIN_SPEED_MPS, minSpeed) &&
          surfaceType !== 'rock';

        if (canTuckNow) {
          this.tuckDwellSec += dt;
          if (this.tuckDwellSec >= TUCK_DWELL_SEC) {
            this.tuckAmount = Math.min(1, this.tuckAmount + dt / 0.65);
          }
        } else {
          this.tuckDwellSec = 0;
          this.tuckAmount = Math.max(0, this.tuckAmount - dt / 0.18);
        }

        if (this.pushBoostTimerSec > 0) {
          this.pushBoostTimerSec = Math.max(0, this.pushBoostTimerSec - dt);
          if (brakeAmount > 0.08) {
            this.pushBoostTimerSec = 0;
          } else if (vFwd < this.pushBoostTargetSpeedMps) {
            const boostAccel =
              (this.pushBoostTargetSpeedMps * (1 - PUSH_OFF_TUNING.initialImpulseFraction)) /
              Math.max(0.05, PUSH_OFF_TUNING.boostDurationSec);
            vFwd = Math.min(this.pushBoostTargetSpeedMps, vFwd + boostAccel * dt);
          }
        }

        // Exact 3D tangential gravity components with straight-line tuck surge
        const tuckNorm = clamp(handling.tuckBoost / 5.0, 0, 1);
        const tuckAccelScale = lerp(1.0, 1.14, tuckNorm);
        const tuckDragScale = lerp(1.0, 0.60, tuckNorm);
        const gravFwdScale = fHatY < 0 ? lerp(1.0, tuckAccelScale, this.tuckAmount) : 1.0;
        vFwd += -gravity * fHatY * gravFwdScale * dt;
        vLat += -gravity * rHatY * dt;

        // Force-limited pole propulsion below character minSpeed (yields to steep uphills)
        if (
          effectivePoleMaxAccel > 0 &&
          this.pushBoostTimerSec <= 0 &&
          vFwd < minSpeed &&
          vFwd >= -WALK_ENTER_MAX_BACK_SPEED_MPS
        ) {
          const deficit = minSpeed - vFwd;
          appliedPoleAccel = clamp(deficit * POLE_ACCEL_GAIN, 0, effectivePoleMaxAccel);
          vFwd += appliedPoleAccel * dt;
        }

        // Dissipative breakaway skid damping (handles edge-limit overflow, ice drift, and hockey-stop braking)
        const brakeSkidBoost = 1 + 0.35 * brakeAmount;
        const skidLatDamp = clamp(9.0 * params.effectiveGrip, 1.8, 15.0) * brakeSkidBoost;
        const maxSkidImpulse =
          0.5 * this.feelTuning.carveGripAccelMps2 * params.effectiveGrip * nyFactor * brakeSkidBoost * dt;
        const desiredLatDelta = vLat * (Math.exp(-skidLatDamp * dt) - 1);
        vLat += clamp(desiredLatDelta, -maxSkidImpulse, maxSkidImpulse);

        // Proportional snowplow braking (0 = parallel glide, 1 = full wedge; never boosts uphill)
        if (brakeAmount > 0.01) {
          const brakeDecel = this.feelTuning.brakeDecelMps2 * brakeAmount * dt;
          const brakeFloor = this.feelTuning.brakeFloorSpeedMps;
          if (vFwd > brakeFloor && fHatY <= 0.05) {
            vFwd = Math.max(brakeFloor, vFwd - brakeDecel);
          } else if (vFwd > 0) {
            vFwd = Math.max(0, vFwd - brakeDecel);
          } else if (vFwd < 0) {
            vFwd = Math.min(0, vFwd + brakeDecel);
          }
        }

        // Character-tuned turn speed-scrubbing (shallow carves vs wide across-fall-line carves)
        if (surfaceType !== 'rock' && vFwd > 0) {
          const carveNorm = clamp(Math.abs(skier.carveAngleRad) / MAX_CARVE_ANGLE_RAD, 0, 1);
          const crossFallSin = Math.abs(Math.sin(deltaFall));
          const wideFactor = smoothstep(0.35, 0.95, crossFallSin);
          const scrubFactor = 0.10 * carveNorm + 1.20 * wideFactor * Math.max(carveNorm, 0.75 * wideFactor);
          const turnScrubAccel = handling.carveScrub * scrubFactor * ((vFwd * vFwd) / 25.0);
          if (turnScrubAccel > 0) {
            vFwd = Math.max(0, vFwd - turnScrubAccel * dt);
          }
        }

        // Mountain Tailwind Ribbon speed-patch boost & linger decay
        const spTuning = this.speedPatchTuning;
        const speedPatchEligible =
          surfaceType !== 'rock' && brakeAmount <= 0.25 && !this.walkingActive && !inGoalStage;
        if (!speedPatchEligible) {
          this.resetSpeedBoost();
        } else {
          const patches = ctx.pools.speedPatches;
          const insidePatch =
            patches.count > 0 &&
            evaluateSpeedPatchAt(skier.posX, skier.posZ, patches, this.speedPatchScratch);
          if (insidePatch) {
            const fwdDotDir =
              fwdX * this.speedPatchScratch.dirX + fwdZ * this.speedPatchScratch.dirZ;
            if (fwdDotDir > 0.2 && fHatY <= 0.12) {
              this.speedBoostRemainingSec = spTuning.lingerDurationSec;
              this.speedBoostIntensity = Math.min(1, this.speedBoostIntensity + dt / 0.14);
              vFwd += spTuning.accelMps2 * this.speedPatchScratch.strength * dt;
              const pIdx = this.speedPatchScratch.patchIndex;
              if (pIdx !== this.lastSpeedPatchIdx) {
                this.lastSpeedPatchIdx = pIdx;
                outcome.enteredSpeedPatchIndex = pIdx;
                outcome.enteredSpeedPatchKind = patches.kind[pIdx] === 1 ? 1 : 0;
                outcome.enteredSpeedPatchStrength = this.speedPatchScratch.strength;
              }
            } else {
              this.decaySpeedBoost(dt);
            }
          } else {
            this.lastSpeedPatchIdx = -1;
            this.decaySpeedBoost(dt);
          }
        }

        // Signed Coulomb + viscous plough + aerodynamic drag (strictly dissipative)
        const boostDragScale =
          surfaceType === 'rock' || this.speedBoostIntensity <= 0
            ? 1.0
            : lerp(1.0, spTuning.dragScaleWhileBoosted, this.speedBoostIntensity);
        const effCAero =
          surfaceType === 'rock'
            ? params.cAero
            : params.cAero * lerp(1.0, tuckDragScale, this.tuckAmount) * boostDragScale;
        const speedT = Math.hypot(vFwd, vLat);
        const fwdDragDecel =
          (params.muK * normalLoad * boostDragScale +
            params.cPlough * Math.abs(vFwd) * boostDragScale +
            effCAero * speedT * Math.abs(vFwd)) *
          dt;
        if (vFwd > 0) {
          vFwd = Math.max(0, vFwd - fwdDragDecel);
        } else if (vFwd < 0) {
          vFwd = Math.min(0, vFwd + fwdDragDecel);
        }

        const latDragDecel = (params.muK * normalLoad * 0.65 + params.cPlough * 0.5 * Math.abs(vLat)) * dt;
        if (vLat > 0) {
          vLat = Math.max(0, vLat - latDragDecel);
        } else if (vLat < 0) {
          vLat = Math.min(0, vLat + latDragDecel);
        }

        // Soft aerodynamic top-speed governor around skierDef.stats.maxSpeed + tuck + tailwind boost
        const effectiveMaxSpeed =
          skierDef.stats.maxSpeed +
          handling.tuckBoost * this.tuckAmount +
          spTuning.maxSpeedBonusMps * this.speedBoostIntensity;
        if (vFwd > effectiveMaxSpeed) {
          const excess = vFwd - effectiveMaxSpeed;
          vFwd -= excess * (1 - Math.exp(-3.8 * dt));
        }

        // Enter walking fallback once momentum, gravity, and poles cannot sustain forward skiing
        const stalledWithoutGravity =
          canWalkHere &&
          vFwd <= WALK_ENTER_FWD_SPEED_MPS &&
          vFwd >= -WALK_ENTER_MAX_BACK_SPEED_MPS &&
          Math.abs(vLat) <= WALK_ENTER_MAX_LAT_SPEED_MPS &&
          netPoleFwdAccel <= WALK_ENTER_GRAV_MARGIN_MPS2;
        if (stalledWithoutGravity) {
          this.walkStallTimerSec += dt;
          if (this.walkStallTimerSec >= WALK_STALL_DWELL_SEC) {
            this.walkingActive = true;
            this.walkStallTimerSec = 0;
          }
        } else {
          this.walkStallTimerSec = 0;
        }

        if (this.walkingActive) {
          this.polingActive = false;
          appliedPoleAccel = 0;
        } else {
          const poleEnter =
            appliedPoleAccel >= POLE_VISUAL_ENTER_ACCEL_MPS2 && minSpeed - vFwd >= 0.15;
          const poleKeep = appliedPoleAccel >= POLE_VISUAL_EXIT_ACCEL_MPS2;
          this.polingActive = this.polingActive ? poleKeep : poleEnter;
        }
      }

      if (this.walkingActive) {
        this.resetSpeedBoost();
        this.tuckDwellSec = 0;
        this.tuckAmount = 0;
        const uphillFactor = clamp(fHatY, 0, 0.78);
        const slopeScale = lerp(
          1.0,
          WALK_MIN_UPHILL_SPEED_MPS / WALK_BASE_SPEED_MPS,
          smoothstep(0.05, 0.65, uphillFactor),
        );
        const rockScale = surfaceType === 'rock' ? 0.75 : 1.0;
        const targetWalkSpeed = WALK_BASE_SPEED_MPS * slopeScale * rockScale;
        const maxDelta = WALK_ACCEL_MPS2 * dt;
        if (vFwd < targetWalkSpeed) {
          vFwd = Math.min(targetWalkSpeed, Math.max(0, vFwd) + maxDelta);
        } else {
          vFwd = Math.max(targetWalkSpeed, vFwd - maxDelta);
        }
        vLat *= Math.exp(-16.0 * dt);
      }

      // Reconstruct exact 3D tangent velocity (NO velY = slopeVelY overwrite!)
      skier.velX = fHatX * vFwd + rHatX * vLat;
      skier.velY = fHatY * vFwd + rHatY * vLat;
      skier.velZ = fHatZ * vFwd + rHatZ * vLat;

      // Never allow cliff-crease normal projection to launch horizontal speed upward into a >52 deg cliff!
      if (cliffImmediatelyAhead && skier.velY > Math.max(0, preForceVelY)) {
        const preSpd = Math.hypot(skier.velX, skier.velY, skier.velZ);
        skier.velY = Math.max(0, preForceVelY);
        const curH = Math.hypot(skier.velX, skier.velZ);
        const targetH = Math.sqrt(Math.max(0, preSpd * preSpd - skier.velY * skier.velY));
        if (curH > 1e-4 && targetH > 0) {
          const hs = targetH / curH;
          skier.velX *= hs;
          skier.velZ *= hs;
        }
      }

        // Gentle passive bank-flow heading weathervane: when gravity curves velocity back downhill
        // along a banked groomed snow wall, smoothly align heading toward 3D tangent velocity
        // without fighting active uphill steering or snowplow braking (zero speed/energy change
        // and zero effect on flat snow, rock, goal stage, or walking).
        if (
          !this.walkingActive &&
          bankWeight > 1e-4 &&
          this.feelTuning.bankFlowAlignRatePerSec > 0 &&
          vFwd > 5.0 &&
          rHatY * vLat < 0
        ) {
          const uphillSteer = rHatY > 0 ? Math.max(0, steerInput) : Math.max(0, -steerInput);
          const assistScale = (1 - brakeAmount) * clamp(1 - uphillSteer * 2.0, 0, 1);
          if (assistScale > 1e-4) {
            const slipAngle = Math.atan2(vLat, vFwd);
            const maxAlign =
              this.feelTuning.bankFlowAlignRatePerSec * bankWeight * assistScale * dt;
            const alignStep = clamp(slipAngle, -maxAlign, maxAlign);
            skier.headingRad = wrapAngle(skier.headingRad - alignStep);
          }
        }

        // Safe local fall-line stall pivot when stalling nose-up (disabled while walking, poling uphill, braking, or about to walk, in chasms, or steering)
        if (
          !this.walkingActive &&
          !this.polingActive &&
          brakeAmount < 0.25 &&
          this.walkStallTimerSec <= 0 &&
          vFwd < 1.5 &&
          fHatY > 0.05 &&
          !surface.inChasmZone &&
          Math.abs(steerInput) <= 0.2
        ) {
          skier.headingRad = lerpAngle(skier.headingRad, fallLineYaw, 1 - Math.exp(-3.2 * dt));
        }
      }
    } else {
      this.walkingActive = false;
      this.walkStallTimerSec = 0;
      this.polingActive = false;
      this.lastSpeedPatchIdx = -1;
      if (inGoalStage) {
        this.resetSpeedBoost();
      } else {
        this.decaySpeedBoost(dt);
      }

      // Smooth tuck decay across micro-hops / partial-contact dips (hard-zero on brake/rock/cliff/goal)
      if (
        this.walkingActive ||
        rawBrake >= 0.05 ||
        !climbableHere ||
        surfaceType === 'rock' ||
        inGoalStage
      ) {
        this.tuckDwellSec = 0;
        this.tuckAmount = 0;
      } else if ((effPrevW > 0 || effectiveGrounded) && !this.rampLaunchActive) {
        this.tuckAmount = Math.max(0, this.tuckAmount - dt / TUCK_PARTIAL_DECAY_SEC);
      } else {
        this.tuckDwellSec = Math.max(0, this.tuckDwellSec - dt);
        this.tuckAmount = Math.max(0, this.tuckAmount - dt / TUCK_AIR_DECAY_SEC);
      }

      // True 3D ballistic vertical motion with physical quadratic aerodynamic drag (zero velY fabrication)
      const gravity = this.feelTuning.gravityMps2;
      let effectiveGravity = gravity;
      const nonRampDownforceEligible =
        !this.rampLaunchActive &&
        !this.walkingActive &&
        !inGoalStage &&
        !cliffImmediatelyAhead &&
        climbableHere &&
        surfaceType !== 'rock' &&
        !surface.inChasmZone &&
        preClearance >= 0 &&
        preClearance < AIR_DOWNFORCE_MAX_CLEARANCE_M;
      if (nonRampDownforceEligible) {
        const downforceSpeedScale = smoothstep(
          AIR_DOWNFORCE_SPEED_START_MPS,
          AIR_DOWNFORCE_SPEED_FULL_MPS,
          preForceSpeed,
        );
        if (downforceSpeedScale > 0) {
          const edgeEngage = clamp(
            Math.max(rawBrake, smoothstep(0.15, 0.75, Math.abs(steerInput))),
            0,
            1,
          );
          const clearanceFade =
            1 -
            smoothstep(
              AIR_DOWNFORCE_CLEARANCE_FADE_START_M,
              AIR_DOWNFORCE_MAX_CLEARANCE_M,
              preClearance,
            );
          const pisteScale = effectiveOnPiste ? 1.0 : 0.5;
          effectiveGravity =
            gravity *
            (1 +
              (AIR_DOWNFORCE_MAX_EXTRA_GRAV_MULT + AIR_DOWNFORCE_EDGE_EXTRA_MULT * edgeEngage) *
                downforceSpeedScale *
                clearanceFade *
                pisteScale);
        }
      }
      skier.velY -= effectiveGravity * dt;
      const airSpd = Math.hypot(skier.velX, skier.velY, skier.velZ);
      const airDragFactor = Math.exp(
        -(AIR_DRAG_LINEAR + AIR_DRAG_QUADRATIC * airSpd) * skierDef.handling.dragScale * dt,
      );
      skier.velY *= airDragFactor;

      if (effPrevW <= 0) {
        skier.velX *= airDragFactor;
        skier.velZ *= airDragFactor;
      } else {
        // Strictly horizontal XZ partial-contact snow bite (norm-preserving carve + dissipative skid/brake/drag)
        const preH = Math.hypot(skier.velX, skier.velZ);
        const xzAirFactor = lerp(airDragFactor, 1.0, effPrevW);
        let vFwd = (skier.velX * fwdX + skier.velZ * fwdZ) * xzAirFactor;
        let vLat = (skier.velX * rightX + skier.velZ * rightZ) * xzAirFactor;

        const handling = skierDef.handling;
        const deltaFall = angleDelta(fallLineYaw, skier.headingRad);
        const nyFactor = 0.45 + 0.55 * ny;
        const rawSlopeFHatY = -(fwdX * nx + fwdZ * nz) / Math.max(0.35, ny);
        const approxFHatY = rawSlopeFHatY / Math.hypot(1, rawSlopeFHatY);

        // 1. Norm-preserving XZ carve rotation (scaled by effPrevW, zero energy gain)
        const vTan = Math.hypot(vFwd, vLat);
        if (vFwd > 0.5 && vTan > 0.5) {
          const baseUphillScale = 1 - smoothstep(0.0, 0.22, approxFHatY);
          const wallCarveBlend = surface.onPiste
            ? smoothstep(0.92, 0.72, ny) * smoothstep(8.0, 14.0, vTan)
            : 0;
          const wallUphillScale = lerp(
            1.0,
            this.feelTuning.snowWallCarveFloor,
            smoothstep(0.0, 0.62, approxFHatY),
          );
          const uphillCarveScale = lerp(baseUphillScale, wallUphillScale, wallCarveBlend);
          const aCarveMax =
            this.feelTuning.carveGripAccelMps2 *
            params.effectiveGrip *
            nyFactor *
            uphillCarveScale *
            (1 - this.feelTuning.brakeDriftFactor * rawBrake) *
            effPrevW;
          const maxCarveAngle = (aCarveMax * dt) / Math.max(vTan, 1.0);
          if (maxCarveAngle > 1e-6) {
            const prevFwdX = -Math.sin(prevHeadingRad);
            const prevFwdZ = -Math.cos(prevHeadingRad);
            const basisTurnRad = Math.atan2(
              -(prevFwdX * rightX + prevFwdZ * rightZ),
              prevFwdX * fwdX + prevFwdZ * fwdZ,
            );
            const desiredAlignRot = -Math.atan2(vLat, vFwd);
            let rotMag = 0;
            if (desiredAlignRot * basisTurnRad > 0) {
              rotMag = Math.min(Math.abs(desiredAlignRot), Math.abs(basisTurnRad), maxCarveAngle);
            } else if (Math.abs(basisTurnRad) < 1e-4) {
              rotMag = Math.min(
                Math.abs(desiredAlignRot),
                maxCarveAngle,
                CATCHUP_MAX_RAD_PER_SEC * dt,
              );
            }
            if (rotMag > 1e-6) {
              const carveRot = desiredAlignRot > 0 ? rotMag : -rotMag;
              const cosR = Math.cos(carveRot);
              const sinR = Math.sin(carveRot);
              const nextFwd = vFwd * cosR - vLat * sinR;
              const nextLat = vFwd * sinR + vLat * cosR;
              vFwd = nextFwd;
              vLat = nextLat;
            }
          }
        }

        // 2. Dissipative XZ lateral skid damping
        const brakeSkidBoost = 1 + 0.35 * rawBrake;
        const skidLatDamp = clamp(9.0 * params.effectiveGrip, 1.8, 15.0) * brakeSkidBoost * effPrevW;
        const maxSkidImpulse =
          0.5 *
          this.feelTuning.carveGripAccelMps2 *
          params.effectiveGrip *
          nyFactor *
          brakeSkidBoost *
          effPrevW *
          dt;
        const desiredLatDelta = vLat * (Math.exp(-skidLatDamp * dt) - 1);
        vLat += clamp(desiredLatDelta, -maxSkidImpulse, maxSkidImpulse);

        // 3. Dissipative XZ snowplow braking (uses rawBrake directly — never squares effPrevW!)
        if (rawBrake > 0.01) {
          const brakeDecel = this.feelTuning.brakeDecelMps2 * rawBrake * effPrevW * dt;
          const brakeFloor = this.feelTuning.brakeFloorSpeedMps;
          if (vFwd > brakeFloor && approxFHatY <= 0.05) {
            vFwd = Math.max(brakeFloor, vFwd - brakeDecel);
          } else if (vFwd > 0) {
            vFwd = Math.max(0, vFwd - brakeDecel);
          } else if (vFwd < 0) {
            vFwd = Math.min(0, vFwd + brakeDecel);
          }
        }

        // 4. Dissipative turn speed-scrubbing
        if (vFwd > 0) {
          const carveNorm = clamp(Math.abs(skier.carveAngleRad) / MAX_CARVE_ANGLE_RAD, 0, 1);
          const crossFallSin = Math.abs(Math.sin(deltaFall));
          const wideFactor = smoothstep(0.35, 0.95, crossFallSin);
          const scrubFactor = 0.10 * carveNorm + 1.20 * wideFactor * Math.max(carveNorm, 0.75 * wideFactor);
          const turnScrubAccel = handling.carveScrub * scrubFactor * ((vFwd * vFwd) / 25.0);
          if (turnScrubAccel > 0) {
            vFwd = Math.max(0, vFwd - turnScrubAccel * effPrevW * dt);
          }
        }

        // 5. Combined ground Coulomb + plough + snow aero drag (C0 continuous, zero double-count)
        const normalLoad = gravity * ny;
        const speedT = Math.hypot(vFwd, vLat);
        const fwdDragDecel =
          effPrevW *
          (params.muK * normalLoad +
            params.cPlough * Math.abs(vFwd) +
            params.cAero * speedT * Math.abs(vFwd)) *
          dt;
        if (vFwd > 0) {
          vFwd = Math.max(0, vFwd - fwdDragDecel);
        } else if (vFwd < 0) {
          vFwd = Math.min(0, vFwd + fwdDragDecel);
        }

        const latDragDecel =
          effPrevW * (params.muK * normalLoad * 0.65 + params.cPlough * 0.5 * Math.abs(vLat)) * dt;
        if (vLat > 0) {
          vLat = Math.max(0, vLat - latDragDecel);
        } else if (vLat < 0) {
          vLat = Math.min(0, vLat + latDragDecel);
        }

        // 6. Reconstruct XZ velocity with strict energy conservation (||v+|| <= ||v-||)
        let nextVx = fwdX * vFwd + rightX * vLat;
        let nextVz = fwdZ * vFwd + rightZ * vLat;
        const nextH = Math.hypot(nextVx, nextVz);
        if (nextH > preH && nextH > 1e-6) {
          const s = preH / nextH;
          nextVx *= s;
          nextVz *= s;
        }
        skier.velX = nextVx;
        skier.velZ = nextVz;
      }
    }

    // Compute per-step dynamic slope ceiling for crest detachment and Jolt CharacterVirtual.
    // When currently on snow approaching a steep rock/off-piste cliff, cap to MAX_CLIMBABLE_SLOPE_RAD
    // (52 deg) so high-speed snow-wall boost cannot climb >52 deg cliffs while avoiding snagging on
    // sub-52 deg heightfield staircase crease triangles before reaching the cliff face.
    const preStepVelX = skier.velX;
    const preStepVelY = skier.velY;
    const preStepVelZ = skier.velZ;
    const preStepSpeed = Math.hypot(preStepVelX, preStepVelY, preStepVelZ);
    let stepMaxSlopeRad = computeDynamicMaxSlopeRad(
      effectiveOnPiste,
      surfaceType,
      preStepSpeed,
      this.walkingActive,
      this.feelTuning,
    );
    if (aheadMaxSlopeRad < stepMaxSlopeRad) {
      const aheadCap =
        surfaceType === 'rock'
          ? aheadMaxSlopeRad
          : Math.max(aheadMaxSlopeRad, MAX_CLIMBABLE_SLOPE_RAD);
      if (
        aheadCap < stepMaxSlopeRad &&
        (!this.physicallyGrounded || joltNy >= Math.cos(aheadCap) || cliffImmediatelyAhead)
      ) {
        stepMaxSlopeRad = aheadCap;
      }
    }
    const stepCosMaxSlope = Math.cos(stepMaxSlopeRad);

    // 4. dt-invariant convex crest detachment & ramp lip check -> control Jolt StickToFloor!
    let stickStepDownM = 0;
    let pendingLipLaunchRampIdx = -1;

    if (this.physicallyGrounded && !cliffImmediatelyAhead) {
      if (this.activeRampIndex >= 0) {
        // Check if moving past the ramp's forward lip this step -> release StickToFloor for clean lip launch
        const rIdx = this.activeRampIndex;
        if (rIdx < ramps.count && this.isExitingRampLip(skier, dt, ramps, rIdx)) {
          pendingLipLaunchRampIdx = rIdx;
          stickStepDownM = 0;
        } else {
          stickStepDownM = STICK_TO_FLOOR_STEP_DOWN_M;
        }
      } else if (onActiveDeck) {
        // Rideable deck carries its own solid slab & aprons; ignore underlying gorge heightfield normal
        stickStepDownM = STICK_TO_FLOOR_STEP_DOWN_M;
      } else {
        // Ballistic clearance vs. leg-suspension budget crest detachment (immune to <= 4 deg facet creases!)
        const T = CREST_LOOKAHEAD_SEC;
        const aheadX = skier.posX + skier.velX * T;
        const aheadZ = skier.posZ + skier.velZ * T;
        const ahead = contactSolver.samplePatchNormal(aheadX, aheadZ, this.patchAheadScratch);
        let detaching = false;
        let aheadHeightY = 0;
        let hasAheadHeight = false;
        let aheadNormalSteep = false;

        if (ahead.valid) {
          aheadHeightY = ahead.heightY;
          hasAheadHeight = true;
          aheadNormalSteep = ahead.normalY < stepCosMaxSlope;
        } else {
          // Lazy OOB fallback (fires only when v > 28.1 m/s near recenter boundary; lazyEvalCalls === 0 preserved!)
          aheadHeightY = surfaceQuery.evaluateHeight(aheadX, aheadZ);
          hasAheadHeight = Number.isFinite(aheadHeightY);
          if (contactSolver.samplePatchNormalClamped) {
            const clamped = contactSolver.samplePatchNormalClamped(
              skier.posX,
              skier.posZ,
              aheadX,
              aheadZ,
              this.patchAheadScratch,
            );
            if (clamped.valid && clamped.normalY < stepCosMaxSlope) {
              aheadNormalSteep = true;
            }
          }
        }

        if (aheadNormalSteep) {
          detaching = true;
        } else if (hasAheadHeight) {
          const predY =
            skier.posY - terrainHoverM + skier.velY * T - 0.5 * this.feelTuning.gravityMps2 * T * T;
          const dropM = predY - aheadHeightY;
          if (
            dropM >
            computeDetachSuspensionM(
              surfaceType,
              effectiveOnPiste,
              inDeepChasm,
              preStepSpeed,
              Math.abs(steerInput),
              rawBrake,
            )
          ) {
            detaching = true;
          }
        }
        stickStepDownM = detaching ? 0 : STICK_TO_FLOOR_STEP_DOWN_M;
      }
    }

    // 6. Execute Layer B Jolt CharacterVirtual swept contact step
    const req = this.moveReq;
    req.dt = dt;
    req.posX = skier.posX;
    req.posY = skier.posY;
    req.posZ = skier.posZ;
    req.velX = skier.velX;
    req.velY = skier.velY;
    req.velZ = skier.velZ;
    req.gravityY = -this.feelTuning.gravityMps2;
    req.stickToFloorStepDownM = stickStepDownM;
    req.seatBiasMps = stickStepDownM > 0 && this.activeRampIndex < 0 ? FLOOR_SEAT_BIAS_MPS : 0;
    req.seatNormalX = joltNx;
    req.seatNormalY = joltNy;
    req.seatNormalZ = joltNz;
    req.collideHazards = !inGoalStage;
    req.collideCreatures = !inGoalStage;
    req.isWipeoutTumble = false;
    req.syncPositionFirst = syncPositionFirst;
    req.maxSlopeAngleRad = stepMaxSlopeRad;

    const res = this.moveRes;
    contactSolver.stepCharacter(req, res);

    skier.posX = res.posX;
    skier.posY = res.posY;
    skier.posZ = res.posZ;
    skier.velX = res.velX;
    skier.velY = res.velY;
    skier.velZ = res.velZ;

    // 7. Re-sample terrain metadata at post-step world XZ
    surfaceQuery.sampleSurface(
      skier.posX,
      skier.posZ,
      surface.segmentId,
      surface.s,
      surface,
    );

    const postStepSpeed = Math.hypot(skier.velX, skier.velY, skier.velZ);
    const onDeckNow =
      res.groundKind === 'deck' && res.groundPoolIndex >= 0 && res.groundPoolIndex < decks.count;
    const postSurfaceType: SurfaceType = onDeckNow
      ? decodeDeckSurfaceType(decks.surfaceTypeCode[res.groundPoolIndex]!)
      : res.groundKind === 'ramp'
        ? 'packed'
        : surface.surfaceType;
    const postStepCosMaxSlope = Math.cos(
      computeDynamicMaxSlopeRad(
        surface.onPiste || onDeckNow,
        postSurfaceType,
        postStepSpeed,
        this.walkingActive,
        this.feelTuning,
      ),
    );

    // Defense-in-depth floor safety clamp: recover immediately if capsule ever dropped >0.60m below groundY
    if (this.enforceFloorSafetyClamp(skier, surface)) {
      contactSolver.teleportCharacter(
        skier.posX,
        skier.posY,
        skier.posZ,
        skier.velX,
        skier.velY,
        skier.velZ,
      );
      if (surface.normalY >= postStepCosMaxSlope) {
        res.isSupported = true;
        res.groundNormalX = surface.normalX;
        res.groundNormalY = surface.normalY;
        res.groundNormalZ = surface.normalZ;
        res.groundKind = 'terrain';
        res.groundPoolIndex = -1;
      }
    }

    // 8. Process Jolt swept contacts (hazards, creatures, structures, >52 deg wall impacts)
    for (let i = 0; i < res.contactCount; i++) {
      const c = res.contacts[i]!;
      if (c.kind === 'hazard' && outcome.hitHazardIndex < 0 && c.poolIndex >= 0) {
        outcome.hitHazardIndex = c.poolIndex;
      } else if (c.kind === 'creature' && outcome.hitCreatureIndex < 0 && c.poolIndex >= 0) {
        outcome.hitCreatureIndex = c.poolIndex;
      } else if (c.kind === 'structure' && outcome.hitStructureIndex < 0 && c.poolIndex >= 0) {
        outcome.hitStructureIndex = c.poolIndex;
      }
    }
    if (
      outcome.hitStructureIndex < 0 &&
      res.groundKind === 'structure' &&
      res.groundPoolIndex >= 0
    ) {
      outcome.hitStructureIndex = res.groundPoolIndex;
    }

    // 9. Enforce energy conservation & anti-climb on steep wall deflections
    const postSpeed = Math.hypot(skier.velX, skier.velY, skier.velZ);
    if (res.wallHit) {
      // Strictly prevent climbing steep cliffs or gaining upward KE from wall impact
      const maxAllowedUpY = Math.max(0, preStepVelY);
      if (skier.velY > maxAllowedUpY) {
        skier.velY = maxAllowedUpY;
      }
      // Wall scrape friction bleed proportional to impact closing speed (never dock 4% on 0 m/s grazes!)
      const scrapeRetain =
        res.wallImpactSpeed > 0.25 ? clamp(1 - 0.025 * res.wallImpactSpeed, 0.45, 0.995) : 1.0;
      const curSpd = Math.hypot(skier.velX, skier.velY, skier.velZ);
      const maxAllowedSpd = preStepSpeed * scrapeRetain;
      if (curSpd > maxAllowedSpd && curSpd > 1e-5) {
        const s = maxAllowedSpd / curSpd;
        skier.velX *= s;
        skier.velY *= s;
        skier.velZ *= s;
      }

      if (
        !ctx.invulnerable &&
        !inGoalStage &&
        res.wallImpactSpeed >= this.feelTuning.wallScrapeSpeedMps &&
        !this.isGroomedSnowWallTransition(skier, res, skierDef.stats.collisionRadius, ctx.terrain, preStepSpeed)
      ) {
        if (res.wallImpactSpeed >= this.feelTuning.wallCrashSpeedMps) {
          outcome.wallImpactKind = 'wall_crash';
          outcome.wallImpactSpeed = res.wallImpactSpeed;
        } else {
          outcome.wallImpactKind = 'wall_scrape';
          outcome.wallImpactSpeed = res.wallImpactSpeed;
        }
      }
    } else if (res.isSupported && postSpeed > preStepSpeed + 0.05 && preStepSpeed > 1e-4) {
      // Strictly energy-conserving concave transition / landing projection (||v+|| <= ||v-||)
      const s = preStepSpeed / postSpeed;
      skier.velX *= s;
      skier.velY *= s;
      skier.velZ *= s;
    }

    if (res.wallHit || (res.onSteepGround && res.groundKind === 'terrain')) {
      this.clampSteepSlopePopOff(skier, res, preStepVelX, preStepVelY, preStepVelZ);
    }

    // 10. Resolve grounded state, ramp deck latching, directional ramp lip launch & landing severity
    let nowSupported = res.isSupported;
    if (nowSupported && res.groundKind === 'terrain' && surface.normalY < postStepCosMaxSlope) {
      nowSupported = false;
    }

    // Check directional ramp lip launch (either detected pre-step or exited ramp deck this step)
    const exitedRampIdx =
      pendingLipLaunchRampIdx >= 0
        ? pendingLipLaunchRampIdx
        : wasOnRampIndex >= 0 && (!nowSupported || res.groundKind !== 'ramp')
          ? wasOnRampIndex
          : -1;

    if (exitedRampIdx >= 0 && exitedRampIdx < ramps.count) {
      if (this.tryApplyRampLipLaunch(skier, dt, ramps, exitedRampIdx, contactSolver, skierDef)) {
        appliedRampLaunch = true;
        nowSupported = false;
        this.activeRampIndex = -1;
        this.airborneTimeSec = AIRBORNE_HYSTERESIS_SEC;
        this.rampLaunchActive = true;
        this.carveCatchupTimerSec = 0;
        outcome.rampLaunched = true;
      }
    }

    if (nowSupported) {
      // Check surface-split landing severity when returning from real airtime
      if (!wasPhysicallyGrounded && this.airborneTimeSec >= 0.1) {
        const landNx = res.groundNormalX;
        const landNy = res.groundNormalY;
        const landNz = res.groundNormalZ;
        const normalImpact = Math.max(
          0,
          -(preStepVelX * landNx + preStepVelY * landNy + preStepVelZ * landNz),
        );
        const onSoftSnow =
          res.groundKind === 'ramp' ||
          res.groundKind === 'deck' ||
          (surface.onPiste && surface.surfaceType !== 'rock');
        const stumbleThresh = onSoftSnow
          ? this.feelTuning.landingPisteStumbleMps
          : this.feelTuning.landingHardStumbleMps;
        const wipeoutThresh = onSoftSnow
          ? this.feelTuning.landingPisteWipeoutMps
          : this.feelTuning.landingHardWipeoutMps;

        if (!ctx.invulnerable && !inGoalStage) {
          if (normalImpact >= wipeoutThresh) {
            outcome.landingImpactKind = 'hard_landing_wipeout';
            outcome.landingImpactSpeed = normalImpact;
          } else if (normalImpact >= stumbleThresh) {
            outcome.landingImpactKind = 'hard_landing_stumble';
            outcome.landingImpactSpeed = normalImpact;
          }
        }
      }

      if (!wasPhysicallyGrounded && postSurfaceType !== 'rock' && rawBrake < 0.25 && !inGoalStage) {
        this.carveCatchupTimerSec = CARVE_CATCHUP_DURATION_SEC;
      }
      this.rampLaunchActive = false;
      this.physicallyGrounded = true;
      this.airborneTimeSec = 0;
      this.contactNormalX = res.groundNormalX;
      this.contactNormalY = res.groundNormalY;
      this.contactNormalZ = res.groundNormalZ;
      this.hasJoltContactNormal = true;
      this.activeRampIndex = res.groundKind === 'ramp' ? res.groundPoolIndex : -1;
      this.activeDeckIndex = onDeckNow ? res.groundPoolIndex : -1;
    } else {
      this.physicallyGrounded = false;
      this.hasJoltContactNormal = false;
      this.activeRampIndex = -1;
      this.activeDeckIndex = -1;
      this.walkingActive = false;
      this.walkStallTimerSec = 0;
      this.polingActive = false;
      if (!appliedRampLaunch) {
        this.airborneTimeSec += dt;
      }
    }

    // Airborne hysteresis prevents <0.07s & <0.12m terrain micro-hops from flickering tracks/stance
    let postEffectiveGroundY = surface.groundY;
    let postOverDeck = this.activeDeckIndex >= 0;
    if (postOverDeck) {
      postEffectiveGroundY = skier.posY;
    } else if (
      decks.count > 0 &&
      evaluateDeckSurfaceAt(skier.posX, skier.posZ, skier.posY, decks, this.deckSurfaceScratch) &&
      this.deckSurfaceScratch.heightY > postEffectiveGroundY
    ) {
      postEffectiveGroundY = this.deckSurfaceScratch.heightY;
      postOverDeck = true;
    }
    const onSurfaceOverride = this.activeRampIndex >= 0 || this.activeDeckIndex >= 0;
    const postContactNx = onSurfaceOverride
      ? this.contactNormalX
      : postOverDeck
        ? this.deckSurfaceScratch.normalX
        : surface.normalX;
    const postContactNy = onSurfaceOverride
      ? this.contactNormalY
      : postOverDeck
        ? this.deckSurfaceScratch.normalY
        : surface.normalY;
    const postContactNz = onSurfaceOverride
      ? this.contactNormalZ
      : postOverDeck
        ? this.deckSurfaceScratch.normalZ
        : surface.normalZ;
    const postHoverM =
      !postOverDeck && this.activeRampIndex < 0
        ? computeCapsuleSlopeHoverM(capRadius, capPadding, postContactNy)
        : 0;
    const postClearance = Math.max(0, skier.posY - postEffectiveGroundY - postHoverM);
    const displayGrounded =
      this.physicallyGrounded ||
      (!appliedRampLaunch &&
        this.airborneTimeSec < AIRBORNE_HYSTERESIS_SEC &&
        postClearance < AIRBORNE_MICROHOP_CLEARANCE_M &&
        (postOverDeck || surface.normalY >= postStepCosMaxSlope));
    skier.grounded = displayGrounded;
    skier.walking = this.walkingActive;
    skier.tuckAmount = this.walkingActive || inGoalStage ? 0 : this.tuckAmount;
    skier.poling = this.polingActive && !skier.walking && !inGoalStage;
    if (skier.poling) {
      const effort01 = clamp(
        appliedPoleAccel / Math.max(0.5, this.feelTuning.poleMaxAccelMps2),
        0.25,
        1.0,
      );
      skier.polingPhaseRad +=
        dt * lerp(POLE_CADENCE_MIN_RAD_PER_SEC, POLE_CADENCE_MAX_RAD_PER_SEC, effort01);
    }

    const stepDist3d = Math.hypot(
      skier.posX - prevPosX,
      skier.posY - prevPosY,
      skier.posZ - prevPosZ,
    );
    if (skier.walking && stepDist3d > 1e-4) {
      skier.walkPhaseRad += (stepDist3d / WALK_STRIDE_LENGTH_M) * Math.PI * 2;
    }

    // Compute continuous post-step snow-bite contactWeight in [0, 1]
    const postContactSurfaceType: SurfaceType = onSurfaceOverride
      ? postSurfaceType
      : postOverDeck
        ? decodeDeckSurfaceType(decks.surfaceTypeCode[this.deckSurfaceScratch.deckIndex]!)
        : surface.surfaceType;
    const postClimbableHere =
      postOverDeck || this.activeRampIndex >= 0 || surface.normalY >= postStepCosMaxSlope;
    const postInDeepChasm =
      !postOverDeck &&
      surface.inChasmZone &&
      surface.chasmWipeoutDepth > 0 &&
      surface.macroY - skier.posY >= surface.chasmWipeoutDepth * CHASM_TRAP_DEPTH_FRACTION;
    const vSep = skier.velX * postContactNx + skier.velY * postContactNy + skier.velZ * postContactNz;

    if (this.physicallyGrounded && postClimbableHere && !this.rampLaunchActive) {
      this.contactWeight = 1;
    } else if (
      this.rampLaunchActive ||
      this.walkingActive ||
      inGoalStage ||
      cliffImmediatelyAhead ||
      !postClimbableHere ||
      postContactSurfaceType === 'rock' ||
      postInDeepChasm
    ) {
      this.contactWeight = 0;
    } else {
      const hEnv = getContactEnvelopeM(postContactSurfaceType);
      const baseW = hEnv > 0 ? 1 - smoothstep(0, hEnv, postClearance) : 0;
      const sepFade = 1 - smoothstep(V_SEP_FADE_START_MPS, V_SEP_FADE_END_MPS, vSep);
      this.contactWeight = baseW * sepFade;
    }
    skier.contactWeight = this.contactWeight;

    // Update cached sample & solver pose for teleport detection next tick
    this.lastSampleX = skier.posX;
    this.lastSampleZ = skier.posZ;
    this.lastSampleSegId = surface.segmentId;
    this.syncSolverPose(skier.posX, skier.posY, skier.posZ);

    // 11. Populate pose metadata (deck & ramp surface heights/normals override underlying terrain)
    skier.groundY = onSurfaceOverride ? skier.posY : postEffectiveGroundY;
    skier.normalX = postContactNx;
    skier.normalY = postContactNy;
    skier.normalZ = postContactNz;
    if (inGoalStage && this.goalAtRest) {
      this.resetSpeedBoost();
      skier.velX = 0;
      skier.velY = 0;
      skier.velZ = 0;
      skier.speed = 0;
    } else {
      skier.speed = Math.hypot(skier.velX, skier.velY, skier.velZ);
    }

    const horizSpeed = Math.max(0.5, Math.hypot(skier.velX, skier.velZ));
    if (skier.grounded) {
      const poseNx = skier.normalX;
      const poseNy = Math.max(0.35, skier.normalY);
      const poseNz = skier.normalZ;
      const fy = -(fwdX * poseNx + fwdZ * poseNz) / poseNy;
      skier.pitchRad = clamp(Math.atan2(fy, 1), -0.85, 0.65);
    } else {
      skier.pitchRad = clamp(Math.atan2(skier.velY, horizSpeed), -0.7, 0.65);
    }

    // 12. Update ski track ribbon ring buffer (PRESERVING M2 cross-slope rightY tangent projection!)
    const stepDist = Math.hypot(skier.posX - prevPosX, skier.posZ - prevPosZ);
    const trackNx = this.activeDeckIndex >= 0
      ? this.contactNormalX
      : postOverDeck
        ? this.deckSurfaceScratch.normalX
        : surface.normalX;
    const trackNy = this.activeDeckIndex >= 0
      ? this.contactNormalY
      : postOverDeck
        ? this.deckSurfaceScratch.normalY
        : surface.normalY;
    const trackNz = this.activeDeckIndex >= 0
      ? this.contactNormalZ
      : postOverDeck
        ? this.deckSurfaceScratch.normalZ
        : surface.normalZ;
    const rawTrackRightY = -(rightX * trackNx + rightZ * trackNz) / Math.max(0.35, trackNy);
    const trackRightLen = Math.hypot(rightX, rawTrackRightY, rightZ) || 1;
    const trackRightX = rightX / trackRightLen;
    const trackRightY = rawTrackRightY / trackRightLen;
    const trackRightZ = rightZ / trackRightLen;

    const trackGroundedNow =
      (skier.grounded ||
        (this.contactWeight >= TRACK_CONTACT_THRESHOLD &&
          postClearance <= TRACK_MAX_CLEARANCE_M &&
          postContactSurfaceType !== 'rock')) &&
      !skier.walking &&
      this.activeRampIndex < 0 &&
      res.groundKind !== 'structure';
    const trackBaseY = this.activeDeckIndex >= 0 ? skier.posY : postEffectiveGroundY;
    if (trackGroundedNow) {
      this.trackAccumDist += stepDist;
      if (!this.wasTrackGrounded || this.trackAccumDist >= SKI_TRACK_SAMPLE_DIST_M) {
        this.trackAccumDist = 0;
        skiTracks.pushSample(
          skier.posX,
          trackBaseY + 0.03,
          skier.posZ,
          trackNx,
          trackNy,
          trackNz,
          trackRightX,
          trackRightY,
          trackRightZ,
          true,
        );
      }
    } else if (this.wasTrackGrounded) {
      // Break ski track ribbon cleanly on takeoff
      skiTracks.pushSample(
        prevPosX,
        trackBaseY + 0.03,
        prevPosZ,
        trackNx,
        trackNy,
        trackNz,
        trackRightX,
        trackRightY,
        trackRightZ,
        false,
      );
      this.trackAccumDist = 0;
    }
    this.wasTrackGrounded = trackGroundedNow;
  }

  private preparePhysicsStepPreamble(
    dt: number,
    skier: MutableSkierPose,
    ctx: PhysicsStepContext,
    isSkiing: boolean,
    inGoalStage: boolean,
  ): boolean {
    const { surfaceQuery, terrain, pools, contactSolver, surface } = ctx;
    const teleported =
      Number.isNaN(this.lastSolverX) ||
      Math.abs(skier.posX - this.lastSolverX) > 1e-4 ||
      Math.abs(skier.posY - this.lastSolverY) > 1e-4 ||
      Math.abs(skier.posZ - this.lastSolverZ) > 1e-4;

    if (teleported) {
      this.physicallyGrounded = skier.grounded;
      this.contactWeight = skier.grounded ? 1 : 0;
      skier.contactWeight = this.contactWeight;
      this.rampLaunchActive = false;
      this.carveCatchupTimerSec = 0;
      this.tuckDwellSec = 0;
      this.tuckAmount = 0;
      if (isSkiing) {
        this.airborneTimeSec = skier.grounded ? 0 : AIRBORNE_HYSTERESIS_SEC;
        this.activeRampIndex = -1;
        this.activeDeckIndex = -1;
        this.hasJoltContactNormal = false;
        this.walkingActive = inGoalStage ? false : skier.walking;
        this.walkStallTimerSec = 0;
        this.polingActive = inGoalStage ? false : skier.poling;
        this.goalAtRest = false;
        this.goalGliding = false;
        this.goalBrakeBlend = 0;
        this.goalTargetSpeedMps = GOAL_STAGE_MOTION_TUNING.glideTargetSpeedMps;
        this.pushBoostTimerSec = 0;
        this.pushBoostTargetSpeedMps = 0;
        this.pushTurnActive = false;
        this.pushTurnTargetHeadingRad = 0;
        this.pushTurnElapsedSec = 0;
      }
      this.invalidateSurfaceCache();
    }

    if (
      !surface.valid ||
      surface.segmentId !== this.lastSampleSegId ||
      Math.abs(skier.posX - this.lastSampleX) > 1e-6 ||
      Math.abs(skier.posZ - this.lastSampleZ) > 1e-6
    ) {
      surfaceQuery.sampleSurface(skier.posX, skier.posZ, surface.segmentId, surface.s, surface);
      if (isSkiing && !this.hasJoltContactNormal) {
        this.contactNormalX = surface.normalX;
        this.contactNormalY = surface.normalY;
        this.contactNormalZ = surface.normalZ;
      }
    }

    const preClamped = this.enforceFloorSafetyClamp(skier, surface);
    contactSolver.syncWorld(skier.posX, skier.posY, skier.posZ, dt, terrain, pools, false);
    return teleported || preClamped;
  }

  /**
   * Solid 3D wipeout tumble step:
   * - Steps through Jolt `CharacterVirtual` with solid terrain, boulders, trees, ramps & walls.
   * - Applies 3D tangential gravity + isotropic tumble friction (mu = 0.65) when grounded,
   *   or ballistic gravity when airborne (e.g. falling into a chasm).
   * - Tumbling skiers slide downhill and physically deflect off walls/boulders/trees instead of
   *   sliding uphill or ghosting.
   */
  stepWipeout(
    dt: number,
    skier: MutableSkierPose,
    ctx: PhysicsStepContext,
  ): void {
    const { surfaceQuery, contactSolver, surface } = ctx;
    this.pushBoostTimerSec = 0;
    this.pushTurnActive = false;
    this.pushTurnTargetHeadingRad = 0;
    this.pushTurnElapsedSec = 0;
    this.rampLaunchActive = false;
    this.carveCatchupTimerSec = 0;
    this.resetSpeedBoost();

    const syncPositionFirst = this.preparePhysicsStepPreamble(dt, skier, ctx, false, false);

    const decks = ctx.pools.decks;
    const preDeckHit =
      decks.count > 0 &&
      evaluateDeckSurfaceAt(skier.posX, skier.posZ, skier.posY, decks, this.deckSurfaceScratch);
    const preOnDeck = preDeckHit && this.deckSurfaceScratch.heightY >= surface.groundY;
    const effectiveGroundY = preOnDeck ? this.deckSurfaceScratch.heightY : surface.groundY;
    const nx = preOnDeck ? this.deckSurfaceScratch.normalX : surface.normalX;
    const ny = preOnDeck ? this.deckSurfaceScratch.normalY : surface.normalY;
    const nz = preOnDeck ? this.deckSurfaceScratch.normalZ : surface.normalZ;
    const airborne = !this.physicallyGrounded || skier.posY > effectiveGroundY + 0.15;
    const wipeoutSurfaceType: SurfaceType = preOnDeck
      ? this.deckSurfaceScratch.surfaceType
      : surface.surfaceType;
    const wipeoutMaxSlopeRad = computeDynamicMaxSlopeRad(
      false,
      wipeoutSurfaceType,
      0,
      true,
      this.feelTuning,
    );
    const wipeoutCosMaxSlope = Math.cos(wipeoutMaxSlopeRad);

    const gravity = this.feelTuning.gravityMps2;
    if (!airborne && ny >= wipeoutCosMaxSlope) {
      // Exact 3D tangential gravity: g_t = g - (g . n) n
      const gx = gravity * ny * nx;
      const gy = -gravity * (1 - ny * ny);
      const gz = gravity * ny * nz;

      let vx = skier.velX + gx * dt;
      let vy = skier.velY + gy * dt;
      let vz = skier.velZ + gz * dt;

      // Project onto tangent plane
      const vDotN = vx * nx + vy * ny + vz * nz;
      vx -= vDotN * nx;
      vy -= vDotN * ny;
      vz -= vDotN * nz;

      // High isotropic tumble friction (mu = 0.65) + snow viscous damping
      const speed = Math.hypot(vx, vy, vz);
      const decel = (WIPEOUT_TUMBLE_MU * gravity * ny + 2.2 * speed) * dt;
      if (speed > 1e-5) {
        const newSpeed = Math.max(0, speed - decel);
        const scale = newSpeed / speed;
        vx *= scale;
        vy *= scale;
        vz *= scale;
      } else {
        vx = 0;
        vy = 0;
        vz = 0;
      }

      skier.velX = vx;
      skier.velY = vy;
      skier.velZ = vz;
    } else {
      // Ballistic tumble fall (e.g. chasm drop or airborne knockback)
      skier.velY -= gravity * dt;
      const damp = Math.exp(-0.25 * dt);
      skier.velX *= damp;
      skier.velZ *= damp;
    }

    const req = this.moveReq;
    req.dt = dt;
    req.posX = skier.posX;
    req.posY = skier.posY;
    req.posZ = skier.posZ;
    req.velX = skier.velX;
    req.velY = skier.velY;
    req.velZ = skier.velZ;
    req.gravityY = -this.feelTuning.gravityMps2;
    req.stickToFloorStepDownM = airborne || ny < wipeoutCosMaxSlope ? 0 : 0.25;
    req.seatBiasMps = 0;
    req.collideHazards = true;
    req.collideCreatures = true;
    req.isWipeoutTumble = true;
    req.syncPositionFirst = syncPositionFirst;
    req.maxSlopeAngleRad = wipeoutMaxSlopeRad;

    const res = this.moveRes;
    contactSolver.stepCharacter(req, res);

    skier.posX = res.posX;
    skier.posY = res.posY;
    skier.posZ = res.posZ;
    skier.velX = res.velX;
    skier.velY = res.velY;
    skier.velZ = res.velZ;
    this.physicallyGrounded = res.isSupported && res.groundNormalY >= wipeoutCosMaxSlope;
    this.activeDeckIndex =
      this.physicallyGrounded && res.groundKind === 'deck' ? res.groundPoolIndex : -1;
    skier.grounded = this.physicallyGrounded;
    skier.braking = false;
    skier.brakeAmount = 0;
    this.tuckDwellSec = 0;
    this.tuckAmount = 0;
    skier.tuckAmount = 0;
    this.walkingActive = false;
    this.walkStallTimerSec = 0;
    this.polingActive = false;
    skier.walking = false;
    skier.poling = false;

    // Damp bounce on obstacle or sharp wall deflections, while preserving downhill momentum
    // when continuously sliding/tumbling down steep rock faces or rideable decks.
    if (res.wallHit || res.contactCount > 0) {
      let hasObstacleContact = false;
      for (let i = 0; i < res.contactCount; i++) {
        const c = res.contacts[i]!;
        if (c.kind !== 'terrain' && c.kind !== 'deck') {
          hasObstacleContact = true;
          break;
        }
      }
      if (hasObstacleContact || res.wallHit) {
        const bleed = hasObstacleContact || res.wallImpactSpeed > 2.5 ? 0.82 : Math.exp(-0.85 * dt);
        skier.velX *= bleed;
        skier.velY = Math.min(skier.velY, 0);
        skier.velZ *= bleed;
      }
    }

    surfaceQuery.sampleSurface(
      skier.posX,
      skier.posZ,
      surface.segmentId,
      surface.s,
      surface,
    );
    const postWipeoutCosMaxSlope = Math.cos(
      computeDynamicMaxSlopeRad(false, surface.surfaceType, 0, true, this.feelTuning),
    );
    if (this.enforceFloorSafetyClamp(skier, surface)) {
      contactSolver.teleportCharacter(
        skier.posX,
        skier.posY,
        skier.posZ,
        skier.velX,
        skier.velY,
        skier.velZ,
      );
      if (surface.normalY >= postWipeoutCosMaxSlope) {
        this.physicallyGrounded = true;
        skier.grounded = true;
      }
    }
    this.contactWeight = this.physicallyGrounded ? 1 : 0;
    skier.contactWeight = this.contactWeight;
    const postDeckHit =
      decks.count > 0 &&
      evaluateDeckSurfaceAt(skier.posX, skier.posZ, skier.posY, decks, this.deckSurfaceScratch);
    const postOnDeck =
      this.activeDeckIndex >= 0 ||
      (postDeckHit &&
        this.deckSurfaceScratch.heightY >= surface.groundY &&
        Math.abs(skier.posY - this.deckSurfaceScratch.heightY) <= 0.45);
    if (postOnDeck) {
      skier.groundY = postDeckHit ? this.deckSurfaceScratch.heightY : skier.posY;
      skier.normalX =
        res.groundKind === 'deck' && res.isSupported
          ? res.groundNormalX
          : postDeckHit
            ? this.deckSurfaceScratch.normalX
            : surface.normalX;
      skier.normalY =
        res.groundKind === 'deck' && res.isSupported
          ? res.groundNormalY
          : postDeckHit
            ? this.deckSurfaceScratch.normalY
            : surface.normalY;
      skier.normalZ =
        res.groundKind === 'deck' && res.isSupported
          ? res.groundNormalZ
          : postDeckHit
            ? this.deckSurfaceScratch.normalZ
            : surface.normalZ;
    } else {
      skier.groundY = surface.groundY;
      skier.normalX = surface.normalX;
      skier.normalY = surface.normalY;
      skier.normalZ = surface.normalZ;
    }
    skier.speed = Math.hypot(skier.velX, skier.velY, skier.velZ);

    this.lastSampleX = skier.posX;
    this.lastSampleZ = skier.posZ;
    this.lastSampleSegId = surface.segmentId;
    this.syncSolverPose(skier.posX, skier.posY, skier.posZ);
  }

  private readonly railSampleScratch = createGoalVillageRailSampleOut();

  private stepGoalStageMotion(
    dt: number,
    brakeAmount: number,
    goalThemeId: GoalStageThemeId,
    goalVillageLayout: GoalVillageLayout | null,
    surfaceQuery: SurfaceQueryView,
    surface: SurfaceSample,
    trailYaw: number,
    fHatX: number,
    fHatY: number,
    fHatZ: number,
    rHatX: number,
    rHatY: number,
    rHatZ: number,
    skier: MutableSkierPose,
    contactSolver: WorldContactSolver,
  ): boolean {
    const tuning = GOAL_STAGE_MOTION_TUNING;
    this.tuckDwellSec = 0;
    this.tuckAmount = 0;
    this.walkingActive = false;
    this.walkStallTimerSec = 0;
    this.polingActive = false;

    let vFwd = skier.velX * fHatX + skier.velY * fHatY + skier.velZ * fHatZ;
    let vLat = skier.velX * rHatX + skier.velY * rHatY + skier.velZ * rHatZ;

    if (brakeAmount > 0.01) {
      const brakeDecel = this.feelTuning.brakeDecelMps2 * brakeAmount * dt;
      if (vFwd > 0) {
        vFwd = Math.max(0, vFwd - brakeDecel);
      } else if (vFwd < 0) {
        vFwd = Math.min(0, vFwd + brakeDecel);
      }
      vLat *= Math.exp(-12.0 * brakeAmount * dt);
      if (Math.abs(vFwd) <= tuning.stopSnapSpeedMps) {
        vFwd = 0;
        vLat = 0;
        this.goalGliding = false;
      }
      this.goalBrakeBlend = 0;
    } else if (!this.goalGliding) {
      if (Math.abs(vFwd) <= tuning.stopSnapSpeedMps) {
        vFwd = 0;
        vLat = 0;
        this.goalAtRest = true;
        this.goalBrakeBlend = 0;
      } else {
        const remDist = GOAL_STOP_TARGET_S - surface.s;
        const reqDecel =
          remDist > 2.0 ? (vFwd * vFwd) / (2 * remDist) : tuning.postTargetDecelMps2;
        if (remDist > 2.0 && reqDecel < tuning.brakeEngageDecelMps2) {
          // Coast naturally through the finish arch until crisp village snowplow braking engages
          if (vFwd > 12.0) {
            vFwd = Math.max(12.0, vFwd - 0.25 * dt);
          } else if (
            surface.s < 42.0 &&
            vFwd > tuning.stopSnapSpeedMps &&
            vFwd < tuning.minCoastApproachSpeedMps
          ) {
            vFwd = Math.min(tuning.minCoastApproachSpeedMps, vFwd + 3.5 * dt);
          }
          vLat *= Math.exp(-8.0 * dt);
          this.goalBrakeBlend = lerp(this.goalBrakeBlend, 0, 1 - Math.exp(-8.0 * dt));
        } else {
          const decel =
            remDist > 2.0
              ? clamp(reqDecel, tuning.minCoastDecelMps2, tuning.maxCoastDecelMps2)
              : tuning.postTargetDecelMps2;
          vFwd = vFwd > 0 ? Math.max(0, vFwd - decel * dt) : Math.min(0, vFwd + decel * dt);
          vLat *= Math.exp(-10.0 * dt);
          const targetBrake = clamp(smoothstep(0.15, 2.2, Math.abs(vFwd)) * 0.85, 0, 0.85);
          this.goalBrakeBlend = lerp(this.goalBrakeBlend, targetBrake, 1 - Math.exp(-8.0 * dt));
          if (this.goalBrakeBlend > skier.brakeAmount) {
            skier.brakeAmount = this.goalBrakeBlend;
            skier.braking = this.goalBrakeBlend > 0.08;
          }
        }
      }
    } else {
      this.goalBrakeBlend = 0;
      if (vFwd < this.goalTargetSpeedMps) {
        vFwd = Math.min(
          this.goalTargetSpeedMps,
          Math.max(0, vFwd) + PUSH_OFF_TUNING.goalBoostAccelMps2 * dt,
        );
      } else {
        vFwd = Math.max(this.goalTargetSpeedMps, vFwd - tuning.minCoastDecelMps2 * dt);
      }
      vLat *= Math.exp(-14.0 * dt);
    }

    if (surface.s <= 4.0 && vFwd < 0) {
      vFwd = 0;
    }

    skier.velX = fHatX * vFwd + rHatX * vLat;
    skier.velY = fHatY * vFwd + rHatY * vLat;
    skier.velZ = fHatZ * vFwd + rHatZ * vLat;

    // Enforce solid organic railing polylines on left and right (skier is free everywhere else!)
    let railClamped = false;
    if (goalThemeId === 'alpine_village' && goalVillageLayout && !this.goalAtRest) {
      const railClearanceM =
        surface.s <= 115 ? 1.15 : lerp(1.15, 3.3, smoothstep(115, 124, surface.s));
      const leftRailSample = sampleGoalVillageRailSide(
        goalVillageLayout.leftRail,
        surface.s,
        this.railSampleScratch,
      );
      let hitSign: -1 | 0 | 1 = 0;
      let boundaryX = 0;
      let dHalfWds = 0;
      if (leftRailSample.active && surface.x < leftRailSample.x + railClearanceM) {
        hitSign = -1;
        boundaryX = leftRailSample.x + railClearanceM;
        dHalfWds = -leftRailSample.slopeDxDs;
      } else {
        const rightRailSample = sampleGoalVillageRailSide(
          goalVillageLayout.rightRail,
          surface.s,
          this.railSampleScratch,
        );
        if (rightRailSample.active && surface.x > rightRailSample.x - railClearanceM) {
          hitSign = 1;
          boundaryX = rightRailSample.x - railClearanceM;
          dHalfWds = rightRailSample.slopeDxDs;
        }
      }

      if (hitSign !== 0) {
        const nx = surface.normalX;
        const ny = surface.normalY;
        const nz = surface.normalZ;
        const preSpeed = Math.hypot(skier.velX, skier.velY, skier.velZ);
        const fenceYawAngle = Math.atan(dHalfWds);
        const deltaTrail = angleDelta(trailYaw, skier.headingRad);
        const outwardDelta = -hitSign * deltaTrail;

        if (outwardDelta > fenceYawAngle) {
          const clampedHeading = wrapAngle(trailYaw - hitSign * fenceYawAngle);
          skier.headingRad = clampedHeading;
          const cfX = -Math.sin(clampedHeading);
          const cfZ = -Math.cos(clampedHeading);
          const cfY = -(cfX * nx + cfZ * nz) / Math.max(0.35, ny);
          const cfLen = Math.hypot(cfX, cfY, cfZ) || 1;
          const tangentMag = Math.hypot(vFwd, vLat) * (vFwd >= 0 ? 1 : -1);
          skier.velX = (cfX / cfLen) * tangentMag;
          skier.velY = (cfY / cfLen) * tangentMag;
          skier.velZ = (cfZ / cfLen) * tangentMag;
        }

        const tRightX = -surface.tangentZ;
        const tRightZ = surface.tangentX;
        const rLen = Math.hypot(tRightX, tRightZ);
        if (rLen > 1e-4) {
          const rx = tRightX / rLen;
          const rz = tRightZ / rLen;
          const penetration = hitSign === -1 ? boundaryX - surface.x : surface.x - boundaryX;
          if (vFwd > 0.5) {
            const restoreSpeed = -hitSign * clamp(penetration * 2.2, 0, 3.0);
            skier.velX += rx * restoreSpeed;
            skier.velZ += rz * restoreSpeed;
            const nLenSq = nx * nx + ny * ny + nz * nz;
            if (nLenSq > 1e-6) {
              const sProj = (skier.velX * nx + skier.velY * ny + skier.velZ * nz) / nLenSq;
              skier.velX -= sProj * nx;
              skier.velY -= sProj * ny;
              skier.velZ -= sProj * nz;
            }
            const postSpeed = Math.hypot(skier.velX, skier.velY, skier.velZ);
            if (postSpeed > preSpeed && postSpeed > 1e-6) {
              const clampScale = preSpeed / postSpeed;
              skier.velX *= clampScale;
              skier.velY *= clampScale;
              skier.velZ *= clampScale;
            }
          }
          // Hard anti-tunneling clamp so fast skiers never punch through into the village or sleigh
          if (penetration > 0.15) {
            const pushDist = (boundaryX - surface.x);
            skier.posX += rx * pushDist;
            skier.posZ += rz * pushDist;
            if (skier.grounded) {
              skier.posY = surfaceQuery.evaluateHeight(skier.posX, skier.posZ);
            }
            contactSolver.teleportCharacter(
              skier.posX,
              skier.posY,
              skier.posZ,
              skier.velX,
              skier.velY,
              skier.velZ,
            );
            this.syncSolverPose(skier.posX, skier.posY, skier.posZ);
            railClamped = true;
          }
        }
      }
    }

    // Wide outer mountain-edge soft limit outside any village railings (speed-preserving tangent slide)
    const baseLimitM = Math.min(
      tuning.lateralSoftLimitM,
      Math.max(8.0, surface.halfWidth - 2.0),
    );
    if (Math.abs(surface.x) > baseLimitM && !this.goalAtRest) {
      const signX = Math.sign(surface.x);
      const deltaTrail = angleDelta(trailYaw, skier.headingRad);
      if (-signX * deltaTrail > 0) {
        skier.headingRad = wrapAngle(trailYaw);
        const nx = surface.normalX;
        const ny = surface.normalY;
        const nz = surface.normalZ;
        const cfX = -Math.sin(trailYaw);
        const cfZ = -Math.cos(trailYaw);
        const cfY = -(cfX * nx + cfZ * nz) / Math.max(0.35, ny);
        const cfLen = Math.hypot(cfX, cfY, cfZ) || 1;
        const tangentMag = Math.hypot(vFwd, vLat) * (vFwd >= 0 ? 1 : -1);
        skier.velX = (cfX / cfLen) * tangentMag;
        skier.velY = (cfY / cfLen) * tangentMag;
        skier.velZ = (cfZ / cfLen) * tangentMag;
      }
    }
    return railClamped;
  }

  private enforceFloorSafetyClamp(
    skier: MutableSkierPose,
    surface: SurfaceSample,
  ): boolean {
    if (!surface.valid || skier.posY >= surface.groundY - FLOOR_SAFETY_PENETRATION_M) {
      return false;
    }
    skier.posY = surface.groundY;
    const nx = surface.normalX;
    const ny = surface.normalY;
    const nz = surface.normalZ;
    const nLenSq = nx * nx + ny * ny + nz * nz;
    const vDotN = skier.velX * nx + skier.velY * ny + skier.velZ * nz;
    if (vDotN < 0 && nLenSq > 1e-6) {
      const s = vDotN / nLenSq;
      skier.velX -= s * nx;
      skier.velY -= s * ny;
      skier.velZ -= s * nz;
    }
    return true;
  }

  private clearOutcome(out: PhysicsStepOutcome): void {
    out.wallImpactKind = 'none';
    out.wallImpactSpeed = 0;
    out.landingImpactKind = 'none';
    out.landingImpactSpeed = 0;
    out.hitHazardIndex = -1;
    out.hitCreatureIndex = -1;
    out.hitStructureIndex = -1;
    out.rampLaunched = false;
    out.enteredSpeedPatchIndex = -1;
    out.enteredSpeedPatchKind = 0;
    out.enteredSpeedPatchStrength = 0;
  }

  private computeSurfaceDynamics(
    surfaceType: SurfaceType,
    pisteWeight: number,
    skierDef: SkierDef,
  ): SurfaceDynamicsParams {
    const out = this.surfaceParamsScratch;
    const offPiste = 1 - clamp(pisteWeight, 0, 1);
    const { edgeGrip, dragScale } = skierDef.handling;

    switch (surfaceType) {
      case 'packed':
        out.muK = (0.024 + 0.045 * offPiste) * dragScale;
        out.cAero = 0.0044 * dragScale;
        out.cPlough = (0.014 + 0.045 * offPiste) * dragScale;
        out.effectiveGrip = 1.00 * edgeGrip;
        out.surfaceTurnScale = 1.00;
        break;
      case 'powder': {
        const floatPerk =
          skierDef.perk?.type === 'powderFloat' ? Math.max(1, skierDef.perk.value) : 1.0;
        out.muK = ((0.040 + 0.04 * offPiste) / floatPerk) * dragScale;
        out.cAero = 0.0058 * dragScale;
        out.cPlough = ((0.045 + 0.04 * offPiste) / floatPerk) * dragScale;
        out.effectiveGrip = 0.72 * (1 + (floatPerk - 1) * 0.45) * edgeGrip;
        out.surfaceTurnScale = 0.92;
        break;
      }
      case 'ice': {
        const icePerk = skierDef.perk?.type === 'iceGrip' ? skierDef.perk.value : 1.0;
        out.muK = Math.max(0.015, (0.015 + 0.04 * offPiste) * dragScale);
        out.cAero = 0.0038 * dragScale;
        out.cPlough = (0.006 + 0.03 * offPiste) * dragScale;
        out.effectiveGrip = 0.26 * icePerk * edgeGrip;
        out.surfaceTurnScale = 0.85;
        break;
      }
      case 'rock':
        // High rock drag with NO off-piste skip — prevents frictionless rock wall climbing
        out.muK = 0.40;
        out.cAero = 0.012;
        out.cPlough = 0.20;
        out.effectiveGrip = 0.18 * edgeGrip;
        out.surfaceTurnScale = 0.70;
        break;
      default: {
        const _exhaustive: never = surfaceType;
        throw new Error(`Unhandled surface type: ${String(_exhaustive)}`);
      }
    }
    return out;
  }

  private isExitingRampLip(
    skier: MutableSkierPose,
    dt: number,
    ramps: RampPool,
    rampIdx: number,
  ): boolean {
    if (ramps.lipPitchBoostDeg[rampIdx]! <= 0) return false;
    const yaw = ramps.yawRad[rampIdx]!;
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const vAlong = skier.velX * fwdX + skier.velZ * fwdZ;
    if (vAlong < 3.0) return false;

    const dx = skier.posX + skier.velX * dt - ramps.posX[rampIdx]!;
    const dz = skier.posZ + skier.velZ * dt - ramps.posZ[rampIdx]!;
    const longDist = dx * fwdX + dz * fwdZ;
    const rampPitch = ramps.pitchRad[rampIdx]!;
    const rampHeight = ramps.height[rampIdx]!;
    const halfLen = ramps.length[rampIdx]! * 0.5;
    const pitchedHalfLen = halfLen * Math.cos(rampPitch) - rampHeight * Math.sin(rampPitch);
    return longDist >= pitchedHalfLen - 0.15;
  }

  private tryApplyRampLipLaunch(
    skier: MutableSkierPose,
    dt: number,
    ramps: RampPool,
    rampIdx: number,
    contactSolver: WorldContactSolver,
    skierDef: SkierDef,
  ): boolean {
    if (ramps.lipPitchBoostDeg[rampIdx]! <= 0) return false;
    const yaw = ramps.yawRad[rampIdx]!;
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const rightX = Math.cos(yaw);
    const rightZ = -Math.sin(yaw);

    // Directional check: only fire lip launch when riding forward off the front kicker lip
    const vAlong = skier.velX * fwdX + skier.velZ * fwdZ;
    if (vAlong < 3.0) return false;

    const dx = skier.posX - ramps.posX[rampIdx]!;
    const dz = skier.posZ - ramps.posZ[rampIdx]!;
    const longDist = dx * fwdX + dz * fwdZ;
    const latDist = Math.abs(dx * rightX + dz * rightZ);
    const rampPitch = ramps.pitchRad[rampIdx]!;
    const rampHeight = ramps.height[rampIdx]!;
    const halfLen = ramps.length[rampIdx]! * 0.5;
    const halfWid = ramps.width[rampIdx]! * 0.5;
    const pitchedHalfLen = halfLen * Math.cos(rampPitch) - rampHeight * Math.sin(rampPitch);
    if (longDist < pitchedHalfLen * 0.65 || latDist > halfWid + 0.45) {
      return false;
    }

    const lipBoost =
      skierDef.perk?.type === 'airBoost' ? lerp(1, skierDef.perk.value, 0.65) : 1.0;
    const rawBoostDeg = ramps.lipPitchBoostDeg[rampIdx]! * lipBoost;
    const speed3d = Math.hypot(skier.velX, skier.velY, skier.velZ);
    const launchPitch = computeRampLaunchPitchRad(
      speed3d,
      rampPitch,
      rampHeight,
      ramps.length[rampIdx]!,
      rawBoostDeg,
    );

    const launchSpeed = Math.max(14, speed3d);
    const desiredVelY = launchSpeed * Math.sin(launchPitch);
    const finalVelY = Math.max(skier.velY, desiredVelY);
    const desiredHoriz = Math.sqrt(Math.max(0, launchSpeed * launchSpeed - finalVelY * finalVelY));
    const curHoriz = Math.max(1e-4, Math.hypot(skier.velX, skier.velZ));
    const hScale = desiredHoriz / curHoriz;

    skier.velX *= hScale;
    skier.velZ *= hScale;
    skier.velY = finalVelY;
    skier.posY += Math.max(0, skier.velY) * dt * 0.5;
    contactSolver.teleportCharacter(
      skier.posX,
      skier.posY,
      skier.posZ,
      skier.velX,
      skier.velY,
      skier.velZ,
    );
    return true;
  }
  /**
   * Inspects the actual wall-face material (stepping slightly into `-wallNormal`) so flat snow
   * immediately in front of a rock cliff never masks rock `wall_scrape`/`wall_crash`, while
   * stalling on a groomed snow transition suppresses spurious penalties.
   */
  private isGroomedSnowWallTransition(
    skier: Readonly<MutableSkierPose>,
    res: Readonly<WorldMoveResult>,
    skierRadius: number,
    terrain: TerrainFieldView,
    preStepSpeed: number,
  ): boolean {
    if (res.groundKind !== 'terrain' && res.groundKind !== 'none') return false;
    let wallProbeX = skier.posX - res.wallNormalX * (skierRadius + 0.35);
    let wallProbeZ = skier.posZ - res.wallNormalZ * (skierRadius + 0.35);
    let foundTerrainContact = false;
    for (let i = 0; i < res.contactCount; i++) {
      const c = res.contacts[i]!;
      if (!foundTerrainContact && c.kind === 'terrain') {
        wallProbeX = c.posX - res.wallNormalX * 0.35;
        wallProbeZ = c.posZ - res.wallNormalZ * 0.35;
        foundTerrainContact = true;
      }
    }
    const wallTerrain = terrain.evaluate(wallProbeX, wallProbeZ, this.cliffAheadMountainScratch);
    return (
      wallTerrain.onPiste &&
      wallTerrain.surfaceType !== 'rock' &&
      (preStepSpeed < this.feelTuning.snowWallMinSpeedMps ||
        res.wallNormalY >= this.cosSnowWallMaxSlope)
    );
  }

  /**
   * Strips residual uphill horizontal velocity into non-climbable steep slopes and caps `velY`
   * to the tangent plane so Jolt's anti-climb steep-ground constraint never pops skiers upward.
   */
  private clampSteepSlopePopOff(
    skier: MutableSkierPose,
    res: Readonly<WorldMoveResult>,
    preStepVelX: number,
    preStepVelY: number,
    preStepVelZ: number,
  ): void {
    const wnX = res.wallHit ? res.wallNormalX : res.groundNormalX;
    const wnY = res.wallHit ? res.wallNormalY : res.groundNormalY;
    const wnZ = res.wallHit ? res.wallNormalZ : res.groundNormalZ;
    const hLen = Math.hypot(wnX, wnZ);
    if (hLen > 1e-4) {
      const hx = wnX / hLen;
      const hz = wnZ / hLen;
      const vIntoWallHoriz = skier.velX * hx + skier.velZ * hz;
      if (vIntoWallHoriz < 0) {
        skier.velX -= vIntoWallHoriz * hx;
        skier.velZ -= vIntoWallHoriz * hz;
      }
    }
    if (wnY > 0.2) {
      const preDotN = Math.max(0, preStepVelX * wnX + preStepVelY * wnY + preStepVelZ * wnZ);
      const maxTangentVelY = (preDotN - (skier.velX * wnX + skier.velZ * wnZ)) / wnY;
      if (skier.velY > maxTangentVelY) {
        skier.velY = maxTangentVelY;
      }
    }
  }
}
