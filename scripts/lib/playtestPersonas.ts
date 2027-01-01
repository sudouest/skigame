import {
  CAMPAIGN_LEVELS,
  GOAL_FINISH_ARCH_S,
  evaluateChapterStars,
  getCampaignLevelDef,
  type CampaignLevelDef,
  type ChapterStarCount,
} from '../../src/content/campaignLevels';
import { DEFAULT_SKIER_ID, getSkierDef } from '../../src/content/characters';
import { getPresentDef, resolvePresentTier } from '../../src/content/presents';
import {
  DEFAULT_ENTRY_STAGE_ID,
  STAGE_ORDER,
  getStageDef,
} from '../../src/content/stages';
import { evaluateStageDifficultyScore } from '../../src/content/stageDifficulty';
import { FIXED_DT } from '../../src/core/fixedLoop';
import { angleDelta, clamp } from '../../src/core/math';
import { SeededRng } from '../../src/core/rng';
import {
  MACRO_SPINE_QUERY_PAD_M,
  createMutablePlayerIntent,
  createSpineFrameOut,
  type CameraPose,
  type ReadonlySimState,
  type SpineFrameOut,
  type SpineView,
  type StructurePoolView,
  type TerrainSegmentView,
} from '../../src/sim/contracts';
import { resolveDefaultPhysicsRuntime, type JoltRuntime } from '../../src/sim/physics/joltRuntime';
import { SkiSimulation } from '../../src/sim/skiSimulation';

export type PersonaId = 'novice' | 'average' | 'expert' | 'greedy';
export type PlaytestMode = 'campaign' | 'endless';
export type ForkPolicy = 'safe' | 'alternate' | 'intense' | 'majority-hard';
export type RunFailureReason = 'none' | 'timeout' | 'crevasse' | 'max_ticks';

export const PERSONA_ORDER: readonly PersonaId[] = [
  'novice',
  'average',
  'expert',
  'greedy',
];

export const DEFAULT_STALL_SPEED_THRESHOLD_MPS = 1.5;
export const DEFAULT_BASE_SEED = 1001;
export const DEFAULT_SEED_STRIDE = 101;

export interface PersonaProfile {
  readonly id: PersonaId;
  readonly label: string;
  readonly description: string;
  /** Sensory/reaction delay (ms) enforced by the observation ring buffer. */
  readonly observationDelayMs: number;
  /** Forward lookahead distance (m) along active segment safeX(s). */
  readonly lookAheadM: number;
  /** Proportional heading-error to steer gain. */
  readonly steerGain: number;
  /** Lateral error (m) to desired yaw offset (rad) gain. */
  readonly latGain: number;
  /** Max yaw offset (rad) from downhill tangent when correcting laterally. */
  readonly maxYawOffsetRad: number;
  /** Deterministic correlated steer-noise amplitude (0 = laser-clean). */
  readonly steerNoiseAmp: number;
  /** Rate (Hz) at which smooth steer wobble updates. */
  readonly steerNoiseRateHz: number;
  /** Deterministic lateral line-drift amplitude (m) around safeX for imperfect line-holding. */
  readonly lineDriftAmpM: number;
  /** Start push-off launch power in [0, 1]. */
  readonly pushOffPower: number;
  /** Branch selection policy at trail forks. */
  readonly forkPolicy: ForkPolicy;
  /** Whether this persona actively peels off into optional side spurs. */
  readonly spurSeek: boolean;
  /** Weight for aligning with ski ramps (0 = ignores ramps). */
  readonly rampSeekWeight: number;
  /** Weight for threading scoring slalom gates (0 = ignores gates). */
  readonly slalomSeekWeight: number;
  /** Weight for detouring to collect presents (0 = ignores gifts). */
  readonly giftSeekWeight: number;
  /** Extra priority multiplier for rare/deluxe gifts. */
  readonly highTierGiftBoost: number;
  /** Max lateral deviation (m) from safeX when chasing gifts/gates/ramps. */
  readonly maxDetourFromSafeXM: number;
  /** Weight for steering into active delivery zones while carrying gifts. */
  readonly deliverySeekWeight: number;
  /** Lateral safety clearance (m) added around hazard/creature/structure radii. */
  readonly hazardSafetyMarginM: number;
  /** Blend strength [0, 1] of active obstacle-avoidance lateral push. */
  readonly hazardAvoidanceStrength: number;
  /** Optional blend strength [0, 1] to steer laterally around uncollected presents (for low-delivery counterfactuals). */
  readonly presentAvoidanceStrength?: number;
  /** Minimum margin (m) kept inside +/- halfWidth edges. */
  readonly edgeMarginM: number;
  /** Speed (m/s) above which cautious braking engages on turns. */
  readonly brakeSpeedThresholdMps: number;
  /** Optional fraction of the active skier's maxSpeed overriding `brakeSpeedThresholdMps`. */
  readonly brakeSpeedFracOfMax?: number;
  /** When true, actively brake whenever speed exceeds the effective cruise cap (outside jumps). */
  readonly enforceCruiseCap?: boolean;
  /** Heading error (rad) above which cautious braking engages. */
  readonly brakeHeadingThresholdRad: number;
  /** Proportional snowplow brake intensity in [0, 1]. */
  readonly brakeAmount: number;
}

export const PERSONA_PROFILES: Readonly<Record<PersonaId, PersonaProfile>> = {
  novice: {
    id: 'novice',
    label: 'Novice',
    description:
      '320 ms delay, 9 m lookahead, steer wobble & drift; ignores spurs, ramps, and risky forks.',
    observationDelayMs: 320,
    lookAheadM: 9,
    steerGain: 0.85,
    latGain: 0.036,
    maxYawOffsetRad: 0.42,
    steerNoiseAmp: 0.15,
    steerNoiseRateHz: 1.1,
    lineDriftAmpM: 3.1,
    pushOffPower: 0.6,
    forkPolicy: 'safe',
    spurSeek: false,
    rampSeekWeight: 0,
    slalomSeekWeight: 0,
    giftSeekWeight: 0,
    highTierGiftBoost: 1.0,
    maxDetourFromSafeXM: 0,
    deliverySeekWeight: 0,
    hazardSafetyMarginM: 0.5,
    hazardAvoidanceStrength: 0.0,
    edgeMarginM: 1.2,
    brakeSpeedThresholdMps: 25.0,
    brakeHeadingThresholdRad: 0.52,
    brakeAmount: 0.25,
  },
  average: {
    id: 'average',
    label: 'Average',
    description:
      '150 ms delay, 14 m lookahead; collects nearby safe presents & slalom gates, alternates forks.',
    observationDelayMs: 150,
    lookAheadM: 14,
    steerGain: 1.55,
    latGain: 0.056,
    maxYawOffsetRad: 0.52,
    steerNoiseAmp: 0.05,
    steerNoiseRateHz: 1.2,
    lineDriftAmpM: 0.4,
    pushOffPower: 0.78,
    forkPolicy: 'alternate',
    spurSeek: false,
    rampSeekWeight: 0,
    slalomSeekWeight: 0.65,
    giftSeekWeight: 0.68,
    highTierGiftBoost: 1.25,
    maxDetourFromSafeXM: 5.0,
    deliverySeekWeight: 1.0,
    hazardSafetyMarginM: 2.35,
    hazardAvoidanceStrength: 0.9,
    edgeMarginM: 2.4,
    brakeSpeedThresholdMps: 31.0,
    brakeHeadingThresholdRad: 0.45,
    brakeAmount: 0.35,
  },
  expert: {
    id: 'expert',
    label: 'Expert',
    description:
      '60 ms delay, 20 m lookahead; chains slalom Golden Glow, hits ramps, takes high-value lines & intense forks.',
    observationDelayMs: 60,
    lookAheadM: 20,
    steerGain: 2.25,
    latGain: 0.072,
    maxYawOffsetRad: 0.6,
    steerNoiseAmp: 0,
    steerNoiseRateHz: 0,
    lineDriftAmpM: 0,
    pushOffPower: 0.96,
    forkPolicy: 'intense',
    spurSeek: false,
    rampSeekWeight: 0.95,
    slalomSeekWeight: 1.5,
    giftSeekWeight: 1.15,
    highTierGiftBoost: 2.0,
    maxDetourFromSafeXM: 7.0,
    deliverySeekWeight: 1.45,
    hazardSafetyMarginM: 3.25,
    hazardAvoidanceStrength: 1.0,
    edgeMarginM: 2.7,
    brakeSpeedThresholdMps: 33.5,
    brakeHeadingThresholdRad: 0.34,
    brakeAmount: 0.42,
  },
  greedy: {
    id: 'greedy',
    label: 'Greedy',
    description:
      '100 ms delay, 16 m lookahead; chases rare/deluxe gifts, side spurs, and intense forks to probe risk-vs-reward EV.',
    observationDelayMs: 100,
    lookAheadM: 16,
    steerGain: 1.95,
    latGain: 0.068,
    maxYawOffsetRad: 0.62,
    steerNoiseAmp: 0.04,
    steerNoiseRateHz: 1.4,
    lineDriftAmpM: 0.25,
    pushOffPower: 0.88,
    forkPolicy: 'intense',
    spurSeek: true,
    rampSeekWeight: 0.35,
    slalomSeekWeight: 0.55,
    giftSeekWeight: 1.65,
    highTierGiftBoost: 5.5,
    maxDetourFromSafeXM: 16.0,
    deliverySeekWeight: 1.25,
    hazardSafetyMarginM: 1.15,
    hazardAvoidanceStrength: 0.45,
    edgeMarginM: 0.85,
    brakeSpeedThresholdMps: 32.0,
    brakeHeadingThresholdRad: 0.46,
    brakeAmount: 0.34,
  },
};

export function getPersonaProfile(id: PersonaId): PersonaProfile {
  return PERSONA_PROFILES[id];
}

export function isPersonaId(value: string): value is PersonaId {
  return Object.prototype.hasOwnProperty.call(PERSONA_PROFILES, value);
}

export function derivePlaytestSeed(seedIndex: number, baseSeed = DEFAULT_BASE_SEED): number {
  return baseSeed + seedIndex * DEFAULT_SEED_STRIDE;
}

// ---------------------------------------------------------------------------
// Delayed-Observation Ring Buffer (zero hot-loop heap allocations)
// ---------------------------------------------------------------------------

export interface ObservationSnapshot {
  tick: number;
  segmentId: number;
  s: number;
  x: number;
  halfWidth: number;
  posX: number;
  posY: number;
  posZ: number;
  headingRad: number;
  speed: number;
  tangentX: number;
  tangentZ: number;
  grounded: boolean;
  inChasmZone: boolean;
  inGoalStage: boolean;
  goldenGlowRemainingSec: number;
  carriedCount: number;
  maxCarryCapacity: number;
}

export function createEmptyObservationSnapshot(): ObservationSnapshot {
  return {
    tick: 0,
    segmentId: -1,
    s: 0,
    x: 0,
    halfWidth: 14,
    posX: 0,
    posY: 0,
    posZ: 0,
    headingRad: 0,
    speed: 0,
    tangentX: 0,
    tangentZ: -1,
    grounded: true,
    inChasmZone: false,
    inGoalStage: false,
    goldenGlowRemainingSec: 0,
    carriedCount: 0,
    maxCarryCapacity: 12,
  };
}

function copyObservationInto(
  src: Readonly<ObservationSnapshot>,
  dst: ObservationSnapshot,
): void {
  dst.tick = src.tick;
  dst.segmentId = src.segmentId;
  dst.s = src.s;
  dst.x = src.x;
  dst.halfWidth = src.halfWidth;
  dst.posX = src.posX;
  dst.posY = src.posY;
  dst.posZ = src.posZ;
  dst.headingRad = src.headingRad;
  dst.speed = src.speed;
  dst.tangentX = src.tangentX;
  dst.tangentZ = src.tangentZ;
  dst.grounded = src.grounded;
  dst.inChasmZone = src.inChasmZone;
  dst.inGoalStage = src.inGoalStage;
  dst.goldenGlowRemainingSec = src.goldenGlowRemainingSec;
  dst.carriedCount = src.carriedCount;
  dst.maxCarryCapacity = src.maxCarryCapacity;
}

/**
 * Fixed-capacity delayed-observation ring buffer for skill-tiered sensory latency.
 * Pre-allocates slots once; supports floating-origin WORLD_REBASED shifts with zero allocations.
 */
export class ObservationDelayRingBuffer {
  readonly delayMs: number;
  readonly delayTicks: number;
  readonly capacity: number;
  private readonly slots: ObservationSnapshot[];
  private writeIndex = 0;
  private count = 0;

  constructor(delayMs: number, fixedDt = FIXED_DT) {
    this.delayMs = Math.max(0, Number.isFinite(delayMs) ? delayMs : 0);
    this.delayTicks =
      fixedDt > 0 ? Math.max(0, Math.round(this.delayMs / 1000 / fixedDt)) : 0;
    this.capacity = this.delayTicks + 1;
    this.slots = Array.from({ length: this.capacity }, () =>
      createEmptyObservationSnapshot(),
    );
  }

  get size(): number {
    return this.count;
  }

  reset(): void {
    this.writeIndex = 0;
    this.count = 0;
  }

  push(sample: Readonly<ObservationSnapshot>): Readonly<ObservationSnapshot> {
    copyObservationInto(sample, this.slots[this.writeIndex]!);
    this.writeIndex = (this.writeIndex + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count++;
    }
    return this.peekDelayed();
  }

  /**
   * Returns the observation from `delayTicks` ago (or the oldest buffered sample during warmup).
   */
  peekDelayed(): Readonly<ObservationSnapshot> {
    if (this.count === 0) {
      return this.slots[0]!;
    }
    const readIndex =
      this.count < this.capacity
        ? 0
        : this.writeIndex; // oldest entry when buffer is full
    return this.slots[readIndex]!;
  }

  /**
   * Keeps buffered world coordinates coherent across 128 m WORLD_REBASED translations.
   */
  shiftOrigin(deltaX: number, deltaY: number, deltaZ: number): void {
    for (let i = 0; i < this.count; i++) {
      const slot = this.slots[i]!;
      slot.posX -= deltaX;
      slot.posY -= deltaY;
      slot.posZ -= deltaZ;
    }
  }
}

// ---------------------------------------------------------------------------
// Stall, Camera Pitch Jerk, and Camera Line-of-Sight Occlusion Detectors
// ---------------------------------------------------------------------------

export interface StallSampleInput {
  readonly speedMps: number;
  readonly inGoalStage: boolean;
  readonly airliftActive: boolean;
  readonly awaitingPushOff?: boolean;
  readonly wipeoutActive?: boolean;
  readonly dt: number;
}

export interface StallSummary {
  readonly stallSec: number;
  readonly maxConsecutiveStallSec: number;
  readonly stallEpisodes: number;
}

export class StallDetector {
  readonly speedThresholdMps: number;
  private totalStallSec = 0;
  private consecutiveStallSec = 0;
  private maxConsecutiveStallSec = 0;
  private stallEpisodes = 0;
  private inStallEpisode = false;

  constructor(speedThresholdMps = DEFAULT_STALL_SPEED_THRESHOLD_MPS) {
    this.speedThresholdMps = speedThresholdMps;
  }

  reset(): void {
    this.totalStallSec = 0;
    this.consecutiveStallSec = 0;
    this.maxConsecutiveStallSec = 0;
    this.stallEpisodes = 0;
    this.inStallEpisode = false;
  }

  sample(input: StallSampleInput): boolean {
    const dt = Number.isFinite(input.dt) && input.dt > 0 ? input.dt : 0;
    const eligible =
      !input.inGoalStage &&
      !input.airliftActive &&
      !input.awaitingPushOff &&
      !input.wipeoutActive;
    const stalled = eligible && input.speedMps < this.speedThresholdMps;
    if (stalled) {
      this.totalStallSec += dt;
      this.consecutiveStallSec += dt;
      if (this.consecutiveStallSec > this.maxConsecutiveStallSec) {
        this.maxConsecutiveStallSec = this.consecutiveStallSec;
      }
      if (!this.inStallEpisode) {
        this.inStallEpisode = true;
        this.stallEpisodes++;
      }
    } else {
      this.consecutiveStallSec = 0;
      this.inStallEpisode = false;
    }
    return stalled;
  }

  getSummary(): StallSummary {
    return {
      stallSec: this.totalStallSec,
      maxConsecutiveStallSec: this.maxConsecutiveStallSec,
      stallEpisodes: this.stallEpisodes,
    };
  }
}

export type CameraPosePoints = Pick<
  CameraPose,
  'posX' | 'posY' | 'posZ' | 'lookAtX' | 'lookAtY' | 'lookAtZ'
>;

/**
 * Computes signed camera pitch angle (rad) from `(lookAt - pos)`:
 * negative pitch looks downhill/downward; translation-invariant across WORLD_REBASED.
 */
export function computeCameraPitchRad(pose: CameraPosePoints): number {
  const dx = pose.lookAtX - pose.posX;
  const dy = pose.lookAtY - pose.posY;
  const dz = pose.lookAtZ - pose.posZ;
  const horiz = Math.hypot(dx, dz);
  return Math.atan2(dy, Math.max(1e-6, horiz));
}

export interface CameraMotionSnapshot {
  readonly maxCamPitchJerkRadS2: number;
  readonly sampleCount: number;
}

/**
 * Tracks camera pitch angular acceleration (`|d^2(pitch)/dt^2|`, rad/s^2).
 * Call `breakContinuity()` across teleports, airlift handoffs, or resets.
 */
export class CameraMotionTracker {
  private prevPitchRad = 0;
  private prevPitchVelRadS = 0;
  private streak = 0;
  private sampleCount = 0;
  private maxPitchJerkRadS2 = 0;

  reset(): void {
    this.prevPitchRad = 0;
    this.prevPitchVelRadS = 0;
    this.streak = 0;
    this.sampleCount = 0;
    this.maxPitchJerkRadS2 = 0;
  }

  breakContinuity(): void {
    this.streak = 0;
  }

  sample(pose: CameraPosePoints, dt: number, active = true): number {
    if (!active || !Number.isFinite(dt) || dt <= 1e-6) {
      this.breakContinuity();
      return 0;
    }
    const pitchRad = computeCameraPitchRad(pose);
    if (!Number.isFinite(pitchRad)) {
      this.breakContinuity();
      return 0;
    }

    this.sampleCount++;
    if (this.streak === 0) {
      this.prevPitchRad = pitchRad;
      this.streak = 1;
      return 0;
    }

    const pitchVel = (pitchRad - this.prevPitchRad) / dt;
    this.prevPitchRad = pitchRad;
    if (this.streak === 1) {
      this.prevPitchVelRadS = pitchVel;
      this.streak = 2;
      return 0;
    }

    const pitchAccel = (pitchVel - this.prevPitchVelRadS) / dt;
    this.prevPitchVelRadS = pitchVel;
    const absJerk = Math.abs(pitchAccel);
    if (absJerk > this.maxPitchJerkRadS2) {
      this.maxPitchJerkRadS2 = absJerk;
    }
    return absJerk;
  }

  getSnapshot(): CameraMotionSnapshot {
    return {
      maxCamPitchJerkRadS2: this.maxPitchJerkRadS2,
      sampleCount: this.sampleCount,
    };
  }
}

export interface CameraOcclusionCheckParams {
  readonly camX: number;
  readonly camY: number;
  readonly camZ: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly targetZ: number;
  readonly structures?: Pick<
    StructurePoolView,
    | 'count'
    | 'defIds'
    | 'posX'
    | 'posY'
    | 'posZ'
    | 'yawRad'
    | 'halfWidth'
    | 'halfDepth'
    | 'height'
    | 'skirtDepth'
    | 'boundingRadius'
  >;
  readonly evaluateTerrainHeight?: (wx: number, wz: number) => number;
  readonly terrainSamples?: number;
  readonly terrainMarginM?: number;
}

export interface CameraOcclusionCheckResult {
  readonly occluded: boolean;
  readonly reason: 'none' | 'terrain' | 'structure';
  readonly structureDefId?: string;
}

/**
 * 3D slab segment-AABB intersection for `t in [tMin, tMax]`.
 */
function segmentIntersectsAabb(
  ax: number,
  ay: number,
  az: number,
  dx: number,
  dy: number,
  dz: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minZ: number,
  maxZ: number,
  tMinInit: number,
  tMaxInit: number,
): boolean {
  let tMin = tMinInit;
  let tMax = tMaxInit;

  // X slab
  if (Math.abs(dx) < 1e-8) {
    if (ax < minX || ax > maxX) return false;
  } else {
    const inv = 1 / dx;
    let t0 = (minX - ax) * inv;
    let t1 = (maxX - ax) * inv;
    if (t0 > t1) {
      const tmp = t0;
      t0 = t1;
      t1 = tmp;
    }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin > tMax) return false;
  }

  // Y slab
  if (Math.abs(dy) < 1e-8) {
    if (ay < minY || ay > maxY) return false;
  } else {
    const inv = 1 / dy;
    let t0 = (minY - ay) * inv;
    let t1 = (maxY - ay) * inv;
    if (t0 > t1) {
      const tmp = t0;
      t0 = t1;
      t1 = tmp;
    }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin > tMax) return false;
  }

  // Z slab
  if (Math.abs(dz) < 1e-8) {
    if (az < minZ || az > maxZ) return false;
  } else {
    const inv = 1 / dz;
    let t0 = (minZ - az) * inv;
    let t1 = (maxZ - az) * inv;
    if (t0 > t1) {
      const tmp = t0;
      t0 = t1;
      t1 = tmp;
    }
    if (t0 > tMin) tMin = t0;
    if (t1 < tMax) tMax = t1;
    if (tMin > tMax) return false;
  }

  return tMax >= tMin;
}

/**
 * Headless camera-to-skier line-of-sight check against solid structure OBBs and terrain profile.
 * Uses the exact yaw OBB frame convention shared with `CameraRig` and `soak50km.test.ts`.
 */
export function checkCameraLineOfSightOccluded(
  params: CameraOcclusionCheckParams,
): CameraOcclusionCheckResult {
  const { camX, camY, camZ, targetX, targetY, targetZ, structures, evaluateTerrainHeight } =
    params;
  const segDx = targetX - camX;
  const segDy = targetY - camY;
  const segDz = targetZ - camZ;
  const segLenSq = segDx * segDx + segDy * segDy + segDz * segDz;
  if (segLenSq <= 1e-6) {
    return { occluded: false, reason: 'none' };
  }

  // 1. Structure OBB intersection along camera -> skier segment
  if (structures && structures.count > 0) {
    const midX = (camX + targetX) * 0.5;
    const midZ = (camZ + targetZ) * 0.5;
    const halfSegXZ = Math.hypot(segDx, segDz) * 0.5;
    for (let i = 0; i < structures.count; i++) {
      const sx = structures.posX[i]!;
      const sz = structures.posZ[i]!;
      const broadR = structures.boundingRadius[i]! + halfSegXZ + 0.5;
      const mdx = midX - sx;
      const mdz = midZ - sz;
      if (mdx * mdx + mdz * mdz > broadR * broadR) continue;

      const sy = structures.posY[i]!;
      const yaw = structures.yawRad[i]!;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);

      const cDx = camX - sx;
      const cDz = camZ - sz;
      const tDx = targetX - sx;
      const tDz = targetZ - sz;

      const aX = cDx * cosY - cDz * sinY;
      const aY = camY - sy;
      const aZ = cDx * sinY + cDz * cosY;

      const bX = tDx * cosY - tDz * sinY;
      const bY = targetY - sy;
      const bZ = tDx * sinY + tDz * cosY;

      const hw = structures.halfWidth[i]!;
      const hd = structures.halfDepth[i]!;
      const minY = -structures.skirtDepth[i]!;
      const maxY = structures.height[i]!;

      if (
        segmentIntersectsAabb(
          aX,
          aY,
          aZ,
          bX - aX,
          bY - aY,
          bZ - aZ,
          -hw,
          hw,
          minY,
          maxY,
          -hd,
          hd,
          0.02,
          0.98,
        )
      ) {
        return {
          occluded: true,
          reason: 'structure',
          structureDefId: structures.defIds[i],
        };
      }
    }
  }

  // 2. Terrain heightfield crest intersection along interior segment points
  if (evaluateTerrainHeight) {
    const samples = Math.max(1, Math.round(params.terrainSamples ?? 6));
    const marginM = params.terrainMarginM ?? 0.18;
    const denom = samples + 1;
    for (let k = 1; k <= samples; k++) {
      const t = k / denom;
      const px = camX + segDx * t;
      const py = camY + segDy * t;
      const pz = camZ + segDz * t;
      const groundY = evaluateTerrainHeight(px, pz);
      if (Number.isFinite(groundY) && groundY > py + marginM) {
        return { occluded: true, reason: 'terrain' };
      }
    }
  }

  return { occluded: false, reason: 'none' };
}

// ---------------------------------------------------------------------------
// Dynamic Stage Intensity & Fork Routing Helpers
// ---------------------------------------------------------------------------

/**
 * Computes a dynamic stage intensity rank purely from `getStageDef` and `STAGE_ORDER`
 * (never hardcoding stage or feature names).
 */
export function computeStageIntensityRank(stageId: string | null | undefined): number {
  if (!stageId) return 0;
  const stage = getStageDef(stageId);
  if (!stage) return 0;
  return evaluateStageDifficultyScore(stage);
}

export function isRiskyStageId(stageId: string | null | undefined): boolean {
  if (!stageId) return false;
  const stage = getStageDef(stageId);
  if (stage) {
    return stage.pacingRole === 'intense' || stage.difficulty === 'black';
  }
  const orderIdx = STAGE_ORDER.indexOf(stageId as (typeof STAGE_ORDER)[number]);
  return orderIdx >= Math.floor(STAGE_ORDER.length / 2);
}

export function chooseForkSideForPolicy(
  policy: ForkPolicy,
  leftStageId: string | null,
  rightStageId: string | null,
  forkIndex: number,
  rng: SeededRng,
): 'left' | 'right' {
  if (policy === 'alternate') {
    return forkIndex % 2 === 1 ? 'right' : 'left';
  }
  const leftRank = computeStageIntensityRank(leftStageId);
  const rightRank = computeStageIntensityRank(rightStageId);
  if (Math.abs(leftRank - rightRank) <= 1e-6) {
    return rng.nextBool(0.5) ? 'right' : 'left';
  }
  if (policy === 'majority-hard') {
    // Take 1 easy branch every 4th fork starting at the 2nd fork (index 1, 5, 9, ...).
    const takeEasy = forkIndex % 4 === 1;
    if (takeEasy) {
      return rightRank < leftRank ? 'right' : 'left';
    }
    return rightRank > leftRank ? 'right' : 'left';
  }
  if (policy === 'intense') {
    return rightRank > leftRank ? 'right' : 'left';
  }
  // 'safe'
  return rightRank < leftRank ? 'right' : 'left';
}

// ---------------------------------------------------------------------------
// Run Metrics, Aggregation, Risk-vs-Safe EV, Skill Separation & Flagging
// ---------------------------------------------------------------------------

export interface SegmentRiskBucketStats {
  readonly distanceM: number;
  readonly pickupPoints: number;
  readonly wipeouts: number;
  readonly presentsDropped: number;
  readonly segmentsVisited: number;
}

export interface PlaytestRunMetrics {
  readonly personaId: PersonaId;
  readonly mode: PlaytestMode;
  readonly seed: number;
  readonly levelNumber: number | null;
  readonly levelName: string | null;
  readonly skierId: string;
  readonly completed: boolean;
  readonly failureReason: RunFailureReason;
  readonly hasNonFinite: boolean;
  readonly wipeouts: number;
  readonly stumbles: number;
  readonly wipeoutsPerKm: number;
  readonly distanceM: number;
  readonly elapsedSec: number;
  readonly clockMarginSec: number;
  readonly clockRemainingFrac: number;
  readonly minTimeRemainingSec: number;
  readonly peakSunsetProgress: number;
  readonly starsEarned: ChapterStarCount;
  readonly score: number;
  readonly maxScore: number;
  readonly scoreRatio: number;
  readonly deliveredTotal: number;
  readonly avgSpeedMps: number;
  readonly p95SpeedMps: number;
  readonly airtimeFrac: number;
  readonly stallSec: number;
  readonly maxConsecutiveStallSec: number;
  readonly maxCamPitchJerkRadS2: number;
  readonly camOccludedTicks: number;
  readonly camOccludedTerrainTicks: number;
  readonly camOccludedStructureTicks: number;
  readonly forksTotal: number;
  readonly forksSafe: number;
  readonly forksIntense: number;
  readonly forksRelativeHard: number;
  readonly spursAvailable: number;
  readonly spursEntered: number;
  readonly highTierGiftsCollected: number;
  readonly slalomGatesPassed: number;
  readonly rampsHit: number;
  readonly presentsDroppedFromWipeouts: number;
  readonly riskySegments: SegmentRiskBucketStats;
  readonly safeSegments: SegmentRiskBucketStats;
}

export interface PersonaAggregateStats {
  readonly personaId: PersonaId;
  readonly runCount: number;
  readonly completedCount: number;
  readonly timeoutCount: number;
  readonly crevasseFailCount: number;
  readonly completionRate: number;
  readonly meanWipeoutsPerKm: number;
  readonly meanDistanceM: number;
  readonly meanElapsedSec: number;
  readonly meanClockMarginSec: number;
  readonly minClockMarginSec: number;
  readonly meanClockRemainingFrac: number;
  readonly meanStarsEarned: number;
  readonly meanScore: number;
  readonly meanScoreRatio: number;
  readonly meanDeliveredTotal: number;
  readonly meanAvgSpeedMps: number;
  readonly meanP95SpeedMps: number;
  readonly meanAirtimeFrac: number;
  readonly meanStallSec: number;
  readonly maxStallSec: number;
  readonly maxConsecutiveStallSec: number;
  readonly maxCamPitchJerkRadS2: number;
  readonly maxCamOccludedTicks: number;
  readonly meanHighTierGifts: number;
  readonly meanSpursEntered: number;
  readonly meanSpursAvailable: number;
  readonly meanSlalomGatesPassed: number;
  readonly meanRampsHit: number;
  readonly meanPresentsDropped: number;
  readonly intenseForkShare: number;
}

export interface ChapterPersonaSummaryRow extends PersonaAggregateStats {
  readonly levelNumber: number;
  readonly levelName: string;
}

export interface SkillSeparationAnomaly {
  readonly scope: 'overall' | 'level';
  readonly levelNumber: number | null;
  readonly metric: 'completion' | 'wipeoutsPerKm';
  readonly message: string;
}

export interface SkillSeparationReport {
  readonly passed: boolean;
  readonly personaStats: Readonly<Partial<Record<PersonaId, PersonaAggregateStats>>>;
  readonly anomalies: readonly SkillSeparationAnomaly[];
  readonly levelAnomalies: readonly SkillSeparationAnomaly[];
}

export interface RiskBucketEvSummary {
  readonly distanceKm: number;
  readonly pickupPoints: number;
  readonly pointsPer100m: number;
  readonly wipeouts: number;
  readonly wipeoutsPerKm: number;
  readonly presentsDropped: number;
  readonly dropsPerKm: number;
  readonly segmentsVisited: number;
}

export interface RiskVsSafeEvReport {
  readonly riskySegments: RiskBucketEvSummary;
  readonly safeSegments: RiskBucketEvSummary;
  readonly pointsPer100mDelta: number;
  readonly wipeoutsPerKmDelta: number;
  readonly personaComparison: readonly {
    readonly personaId: PersonaId;
    readonly meanScore: number;
    readonly meanScoreRatio: number;
    readonly meanHighTierGifts: number;
    readonly meanSpursEntered: number;
    readonly intenseForkShare: number;
    readonly meanWipeoutsPerKm: number;
    readonly meanPresentsDropped: number;
    readonly completionRate: number;
  }[];
  readonly greedyVsAverageScoreDelta: number | null;
  readonly greedyVsExpertScoreDelta: number | null;
  readonly greedyVsAverageWipeoutsPerKmDelta: number | null;
}

export type PlaytestFlagSeverity = 'warn' | 'error';
export type PlaytestFlagKind =
  | 'impossible_clock'
  | 'tight_clock'
  | 'loose_clock'
  | 'stall_trap'
  | 'camera_jerk'
  | 'camera_occlusion'
  | 'skill_separation'
  | 'non_finite';

export interface PlaytestDiagnosticFlag {
  readonly severity: PlaytestFlagSeverity;
  readonly kind: PlaytestFlagKind;
  readonly levelNumber: number | null;
  readonly personaId: PersonaId | null;
  readonly message: string;
}

export interface PlaytestFlagThresholds {
  readonly expertTightClockMarginSec: number;
  readonly averageTightClockMarginSec: number;
  readonly looseClockRemainingFrac: number;
  readonly stallSecWarn: number;
  readonly consecutiveStallSecError: number;
  readonly maxCamPitchJerkRadS2: number;
  readonly maxCamOccludedTicks: number;
}

export const DEFAULT_PLAYTEST_FLAG_THRESHOLDS: PlaytestFlagThresholds = {
  expertTightClockMarginSec: 5.0,
  averageTightClockMarginSec: 3.0,
  looseClockRemainingFrac: 0.78,
  stallSecWarn: 3.0,
  consecutiveStallSecError: 2.0,
  maxCamPitchJerkRadS2: 120.0,
  maxCamOccludedTicks: 15,
};

export function computePercentile(values: readonly number[], percentile01: number): number {
  if (values.length === 0) return 0;
  const sorted = Array.from(values).sort((a, b) => a - b);
  const p = clamp(percentile01, 0, 1);
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}

export function aggregatePersonaRuns(
  personaId: PersonaId,
  runs: readonly PlaytestRunMetrics[],
): PersonaAggregateStats {
  const n = runs.length;
  if (n === 0) {
    return {
      personaId,
      runCount: 0,
      completedCount: 0,
      timeoutCount: 0,
      crevasseFailCount: 0,
      completionRate: 0,
      meanWipeoutsPerKm: 0,
      meanDistanceM: 0,
      meanElapsedSec: 0,
      meanClockMarginSec: 0,
      minClockMarginSec: 0,
      meanClockRemainingFrac: 0,
      meanStarsEarned: 0,
      meanScore: 0,
      meanScoreRatio: 0,
      meanDeliveredTotal: 0,
      meanAvgSpeedMps: 0,
      meanP95SpeedMps: 0,
      meanAirtimeFrac: 0,
      meanStallSec: 0,
      maxStallSec: 0,
      maxConsecutiveStallSec: 0,
      maxCamPitchJerkRadS2: 0,
      maxCamOccludedTicks: 0,
      meanHighTierGifts: 0,
      meanSpursEntered: 0,
      meanSpursAvailable: 0,
      meanSlalomGatesPassed: 0,
      meanRampsHit: 0,
      meanPresentsDropped: 0,
      intenseForkShare: 0,
    };
  }

  let completedCount = 0;
  let timeoutCount = 0;
  let crevasseFailCount = 0;
  let sumWipePerKm = 0;
  let sumDist = 0;
  let sumElapsed = 0;
  let sumClock = 0;
  let minClock = Infinity;
  let sumClockRemainingFrac = 0;
  let sumStars = 0;
  let sumScore = 0;
  let sumRatio = 0;
  let sumDelivered = 0;
  let sumAvgSpeed = 0;
  let sumP95Speed = 0;
  let sumAirtime = 0;
  let sumStall = 0;
  let maxStall = 0;
  let maxConsecStall = 0;
  let maxJerk = 0;
  let maxOccl = 0;
  let sumHighTier = 0;
  let sumSpursEntered = 0;
  let sumSpursAvailable = 0;
  let sumSlalom = 0;
  let sumRamps = 0;
  let sumDrops = 0;
  let totalForks = 0;
  let intenseForks = 0;

  for (let i = 0; i < n; i++) {
    const r = runs[i]!;
    if (r.completed) {
      completedCount++;
      sumClock += r.clockMarginSec;
      sumClockRemainingFrac += r.clockRemainingFrac;
      if (r.clockMarginSec < minClock) minClock = r.clockMarginSec;
    } else if (r.failureReason === 'timeout') {
      timeoutCount++;
    } else if (r.failureReason === 'crevasse') {
      crevasseFailCount++;
    }
    sumStars += r.starsEarned;
    sumWipePerKm += r.wipeoutsPerKm;
    sumDist += r.distanceM;
    sumElapsed += r.elapsedSec;
    sumScore += r.score;
    sumRatio += r.scoreRatio;
    sumDelivered += r.deliveredTotal;
    sumAvgSpeed += r.avgSpeedMps;
    sumP95Speed += r.p95SpeedMps;
    sumAirtime += r.airtimeFrac;
    sumStall += r.stallSec;
    if (r.stallSec > maxStall) maxStall = r.stallSec;
    if (r.maxConsecutiveStallSec > maxConsecStall) {
      maxConsecStall = r.maxConsecutiveStallSec;
    }
    if (r.maxCamPitchJerkRadS2 > maxJerk) maxJerk = r.maxCamPitchJerkRadS2;
    if (r.camOccludedTicks > maxOccl) maxOccl = r.camOccludedTicks;
    sumHighTier += r.highTierGiftsCollected;
    sumSpursEntered += r.spursEntered;
    sumSpursAvailable += r.spursAvailable;
    sumSlalom += r.slalomGatesPassed;
    sumRamps += r.rampsHit;
    sumDrops += r.presentsDroppedFromWipeouts;
    totalForks += r.forksTotal;
    intenseForks += r.forksIntense;
  }

  return {
    personaId,
    runCount: n,
    completedCount,
    timeoutCount,
    crevasseFailCount,
    completionRate: completedCount / n,
    meanWipeoutsPerKm: sumWipePerKm / n,
    meanDistanceM: sumDist / n,
    meanElapsedSec: sumElapsed / n,
    meanClockMarginSec: completedCount > 0 ? sumClock / completedCount : 0,
    minClockMarginSec: completedCount > 0 && Number.isFinite(minClock) ? minClock : 0,
    meanClockRemainingFrac: completedCount > 0 ? sumClockRemainingFrac / completedCount : 0,
    meanStarsEarned: sumStars / n,
    meanScore: sumScore / n,
    meanScoreRatio: sumRatio / n,
    meanDeliveredTotal: sumDelivered / n,
    meanAvgSpeedMps: sumAvgSpeed / n,
    meanP95SpeedMps: sumP95Speed / n,
    meanAirtimeFrac: sumAirtime / n,
    meanStallSec: sumStall / n,
    maxStallSec: maxStall,
    maxConsecutiveStallSec: maxConsecStall,
    maxCamPitchJerkRadS2: maxJerk,
    maxCamOccludedTicks: maxOccl,
    meanHighTierGifts: sumHighTier / n,
    meanSpursEntered: sumSpursEntered / n,
    meanSpursAvailable: sumSpursAvailable / n,
    meanSlalomGatesPassed: sumSlalom / n,
    meanRampsHit: sumRamps / n,
    meanPresentsDropped: sumDrops / n,
    intenseForkShare: totalForks > 0 ? intenseForks / totalForks : 0,
  };
}

function checkMonotonicityForScope(
  statsByPersona: Readonly<Partial<Record<PersonaId, PersonaAggregateStats>>>,
  scope: 'overall' | 'level',
  levelNumber: number | null,
  outAnomalies: SkillSeparationAnomaly[],
): void {
  const compEps = 1e-6;
  const wipeEps = 0.01;
  const novice = statsByPersona.novice;
  const average = statsByPersona.average;
  const expert = statsByPersona.expert;
  const scopeTag = scope === 'level' && levelNumber !== null ? `L${levelNumber}` : 'overall';

  if (expert && average && expert.completionRate + compEps < average.completionRate) {
    outAnomalies.push({
      scope,
      levelNumber,
      metric: 'completion',
      message: `${scopeTag}: completion(expert=${(expert.completionRate * 100).toFixed(1)}%) < average(${(average.completionRate * 100).toFixed(1)}%)`,
    });
  }
  if (average && novice && average.completionRate + compEps < novice.completionRate) {
    outAnomalies.push({
      scope,
      levelNumber,
      metric: 'completion',
      message: `${scopeTag}: completion(average=${(average.completionRate * 100).toFixed(1)}%) < novice(${(novice.completionRate * 100).toFixed(1)}%)`,
    });
  }
  if (
    expert &&
    novice &&
    !average &&
    expert.completionRate + compEps < novice.completionRate
  ) {
    outAnomalies.push({
      scope,
      levelNumber,
      metric: 'completion',
      message: `${scopeTag}: completion(expert=${(expert.completionRate * 100).toFixed(1)}%) < novice(${(novice.completionRate * 100).toFixed(1)}%)`,
    });
  }
  if (novice && expert && novice.meanWipeoutsPerKm + wipeEps < expert.meanWipeoutsPerKm) {
    outAnomalies.push({
      scope,
      levelNumber,
      metric: 'wipeoutsPerKm',
      message: `${scopeTag}: wipeoutsPerKm(novice=${novice.meanWipeoutsPerKm.toFixed(2)}) < expert(${expert.meanWipeoutsPerKm.toFixed(2)})`,
    });
  }
}

/**
 * Verifies monotonic skill separation across runs:
 * - `completion(expert) >= completion(average) >= completion(novice)`
 * - `wipeoutsPerKm(novice) >= wipeoutsPerKm(expert)`
 */
export function evaluateSkillSeparation(
  runs: readonly PlaytestRunMetrics[],
): SkillSeparationReport {
  const byPersona = new Map<PersonaId, PlaytestRunMetrics[]>();
  const byLevel = new Map<number, Map<PersonaId, PlaytestRunMetrics[]>>();

  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    let pList = byPersona.get(r.personaId);
    if (!pList) {
      pList = [];
      byPersona.set(r.personaId, pList);
    }
    pList.push(r);

    if (r.mode === 'campaign' && r.levelNumber !== null) {
      let lvlMap = byLevel.get(r.levelNumber);
      if (!lvlMap) {
        lvlMap = new Map<PersonaId, PlaytestRunMetrics[]>();
        byLevel.set(r.levelNumber, lvlMap);
      }
      let lpList = lvlMap.get(r.personaId);
      if (!lpList) {
        lpList = [];
        lvlMap.set(r.personaId, lpList);
      }
      lpList.push(r);
    }
  }

  const personaStats: Partial<Record<PersonaId, PersonaAggregateStats>> = {};
  for (const id of PERSONA_ORDER) {
    const list = byPersona.get(id);
    if (list && list.length > 0) {
      personaStats[id] = aggregatePersonaRuns(id, list);
    }
  }

  const anomalies: SkillSeparationAnomaly[] = [];
  checkMonotonicityForScope(personaStats, 'overall', null, anomalies);

  const levelAnomalies: SkillSeparationAnomaly[] = [];
  const sortedLevels = Array.from(byLevel.keys()).sort((a, b) => a - b);
  for (const lvl of sortedLevels) {
    const lvlMap = byLevel.get(lvl)!;
    const lvlStats: Partial<Record<PersonaId, PersonaAggregateStats>> = {};
    for (const id of PERSONA_ORDER) {
      const list = lvlMap.get(id);
      if (list && list.length > 0) {
        lvlStats[id] = aggregatePersonaRuns(id, list);
      }
    }
    checkMonotonicityForScope(lvlStats, 'level', lvl, levelAnomalies);
  }

  return {
    passed: anomalies.length === 0,
    personaStats,
    anomalies,
    levelAnomalies,
  };
}

function finalizeRiskBucket(
  distanceM: number,
  pickupPoints: number,
  wipeouts: number,
  presentsDropped: number,
  segmentsVisited: number,
): RiskBucketEvSummary {
  const distanceKm = distanceM / 1000;
  return {
    distanceKm,
    pickupPoints,
    pointsPer100m: distanceM > 1 ? (pickupPoints * 100) / distanceM : 0,
    wipeouts,
    wipeoutsPerKm: distanceKm > 0.001 ? wipeouts / distanceKm : 0,
    presentsDropped,
    dropsPerKm: distanceKm > 0.001 ? presentsDropped / distanceKm : 0,
    segmentsVisited,
  };
}

export function evaluateRiskVsSafeEv(
  runs: readonly PlaytestRunMetrics[],
): RiskVsSafeEvReport {
  let riskyDist = 0;
  let riskyPts = 0;
  let riskyWipes = 0;
  let riskyDrops = 0;
  let riskySegs = 0;

  let safeDist = 0;
  let safePts = 0;
  let safeWipes = 0;
  let safeDrops = 0;
  let safeSegs = 0;

  const byPersona = new Map<PersonaId, PlaytestRunMetrics[]>();
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    riskyDist += r.riskySegments.distanceM;
    riskyPts += r.riskySegments.pickupPoints;
    riskyWipes += r.riskySegments.wipeouts;
    riskyDrops += r.riskySegments.presentsDropped;
    riskySegs += r.riskySegments.segmentsVisited;

    safeDist += r.safeSegments.distanceM;
    safePts += r.safeSegments.pickupPoints;
    safeWipes += r.safeSegments.wipeouts;
    safeDrops += r.safeSegments.presentsDropped;
    safeSegs += r.safeSegments.segmentsVisited;

    let list = byPersona.get(r.personaId);
    if (!list) {
      list = [];
      byPersona.set(r.personaId, list);
    }
    list.push(r);
  }

  const riskySegments = finalizeRiskBucket(
    riskyDist,
    riskyPts,
    riskyWipes,
    riskyDrops,
    riskySegs,
  );
  const safeSegments = finalizeRiskBucket(
    safeDist,
    safePts,
    safeWipes,
    safeDrops,
    safeSegs,
  );

  const personaComparison: RiskVsSafeEvReport['personaComparison'][number][] = [];
  const statsByPersona = new Map<PersonaId, PersonaAggregateStats>();
  for (const id of PERSONA_ORDER) {
    const list = byPersona.get(id);
    if (!list || list.length === 0) continue;
    const agg = aggregatePersonaRuns(id, list);
    statsByPersona.set(id, agg);
    personaComparison.push({
      personaId: id,
      meanScore: agg.meanScore,
      meanScoreRatio: agg.meanScoreRatio,
      meanHighTierGifts: agg.meanHighTierGifts,
      meanSpursEntered: agg.meanSpursEntered,
      intenseForkShare: agg.intenseForkShare,
      meanWipeoutsPerKm: agg.meanWipeoutsPerKm,
      meanPresentsDropped: agg.meanPresentsDropped,
      completionRate: agg.completionRate,
    });
  }

  const greedy = statsByPersona.get('greedy');
  const average = statsByPersona.get('average');
  const expert = statsByPersona.get('expert');

  return {
    riskySegments,
    safeSegments,
    pointsPer100mDelta: riskySegments.pointsPer100m - safeSegments.pointsPer100m,
    wipeoutsPerKmDelta: riskySegments.wipeoutsPerKm - safeSegments.wipeoutsPerKm,
    personaComparison,
    greedyVsAverageScoreDelta:
      greedy && average ? greedy.meanScore - average.meanScore : null,
    greedyVsExpertScoreDelta:
      greedy && expert ? greedy.meanScore - expert.meanScore : null,
    greedyVsAverageWipeoutsPerKmDelta:
      greedy && average ? greedy.meanWipeoutsPerKm - average.meanWipeoutsPerKm : null,
  };
}

export function detectPlaytestFlags(
  runs: readonly PlaytestRunMetrics[],
  skillSeparation: SkillSeparationReport,
  thresholds: PlaytestFlagThresholds = DEFAULT_PLAYTEST_FLAG_THRESHOLDS,
): readonly PlaytestDiagnosticFlag[] {
  const flags: PlaytestDiagnosticFlag[] = [];

  // 1. Per-run severe issues (non-finite values, stall traps, camera jerk/occlusion spikes)
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    const tag =
      r.mode === 'campaign' && r.levelNumber !== null
        ? `L${r.levelNumber} ${r.personaId} seed=${r.seed}`
        : `endless ${r.personaId} seed=${r.seed}`;
    if (r.hasNonFinite) {
      flags.push({
        severity: 'error',
        kind: 'non_finite',
        levelNumber: r.levelNumber,
        personaId: r.personaId,
        message: `${tag}: detected non-finite simulation state`,
      });
    }
    if (
      r.maxConsecutiveStallSec >= thresholds.consecutiveStallSecError ||
      r.failureReason === 'max_ticks'
    ) {
      flags.push({
        severity: 'error',
        kind: 'stall_trap',
        levelNumber: r.levelNumber,
        personaId: r.personaId,
        message: `${tag}: stall trap (maxConsec=${r.maxConsecutiveStallSec.toFixed(2)}s, total=${r.stallSec.toFixed(2)}s, reason=${r.failureReason})`,
      });
    } else if (r.stallSec >= thresholds.stallSecWarn) {
      flags.push({
        severity: 'warn',
        kind: 'stall_trap',
        levelNumber: r.levelNumber,
        personaId: r.personaId,
        message: `${tag}: elevated stall time (${r.stallSec.toFixed(2)}s, maxConsec=${r.maxConsecutiveStallSec.toFixed(2)}s)`,
      });
    }
    if (r.maxCamPitchJerkRadS2 >= thresholds.maxCamPitchJerkRadS2) {
      flags.push({
        severity: 'warn',
        kind: 'camera_jerk',
        levelNumber: r.levelNumber,
        personaId: r.personaId,
        message: `${tag}: camera pitch jerk spike (${r.maxCamPitchJerkRadS2.toFixed(1)} rad/s^2 >= ${thresholds.maxCamPitchJerkRadS2})`,
      });
    }
    if (r.camOccludedTicks >= thresholds.maxCamOccludedTicks) {
      flags.push({
        severity: 'warn',
        kind: 'camera_occlusion',
        levelNumber: r.levelNumber,
        personaId: r.personaId,
        message: `${tag}: camera line-of-sight occluded for ${r.camOccludedTicks} ticks (terrain=${r.camOccludedTerrainTicks}, struct=${r.camOccludedStructureTicks})`,
      });
    }
  }

  // 2. Per-chapter clock margin checks (campaign mode)
  const campaignByLevel = new Map<number, PlaytestRunMetrics[]>();
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.mode === 'campaign' && r.levelNumber !== null) {
      let list = campaignByLevel.get(r.levelNumber);
      if (!list) {
        list = [];
        campaignByLevel.set(r.levelNumber, list);
      }
      list.push(r);
    }
  }

  const sortedLevels = Array.from(campaignByLevel.keys()).sort((a, b) => a - b);
  for (const lvl of sortedLevels) {
    const lvlRuns = campaignByLevel.get(lvl)!;
    const expertRuns = lvlRuns.filter((r) => r.personaId === 'expert');
    const avgRuns = lvlRuns.filter((r) => r.personaId === 'average');
    const allTimedOut =
      lvlRuns.length > 0 && lvlRuns.every((r) => !r.completed && r.failureReason === 'timeout');

    const isOpener = lvl % 3 === 1;
    const isCapstone = lvl % 3 === 0;

    if (expertRuns.length > 0) {
      const expAgg = aggregatePersonaRuns('expert', expertRuns);
      const expTimeouts = expertRuns.filter((r) => r.failureReason === 'timeout').length;
      if (expAgg.completedCount === 0 && expTimeouts > 0) {
        flags.push({
          severity: 'error',
          kind: 'impossible_clock',
          levelNumber: lvl,
          personaId: 'expert',
          message: `L${lvl}: impossible clock margin for expert (0/${expertRuns.length} completed, ${expTimeouts} timeouts)`,
        });
      } else if (expTimeouts > 0) {
        flags.push({
          severity: 'warn',
          kind: 'tight_clock',
          levelNumber: lvl,
          personaId: 'expert',
          message: `L${lvl}: tight clock margin for expert (${expTimeouts}/${expertRuns.length} timeouts, completed mean=${expAgg.meanClockMarginSec.toFixed(1)}s, min=${expAgg.minClockMarginSec.toFixed(1)}s)`,
        });
      } else if (
        expAgg.completedCount > 0 &&
        expAgg.meanClockMarginSec < thresholds.expertTightClockMarginSec
      ) {
        flags.push({
          severity: 'warn',
          kind: 'tight_clock',
          levelNumber: lvl,
          personaId: 'expert',
          message: `L${lvl}: tight clock margin for expert (mean=${expAgg.meanClockMarginSec.toFixed(1)}s, min=${expAgg.minClockMarginSec.toFixed(1)}s)`,
        });
      } else if (
        !isOpener &&
        expAgg.completedCount > 0 &&
        expAgg.meanClockRemainingFrac >= thresholds.looseClockRemainingFrac
      ) {
        flags.push({
          severity: 'warn',
          kind: 'loose_clock',
          levelNumber: lvl,
          personaId: 'expert',
          message: `L${lvl}: loose clock margin for expert (${(expAgg.meanClockRemainingFrac * 100).toFixed(0)}% remaining >= ${(thresholds.looseClockRemainingFrac * 100).toFixed(0)}%)`,
        });
      }
    } else if (allTimedOut) {
      flags.push({
        severity: 'error',
        kind: 'impossible_clock',
        levelNumber: lvl,
        personaId: null,
        message: `L${lvl}: all ${lvlRuns.length} runs timed out`,
      });
    }

    if (avgRuns.length > 0) {
      const avgAgg = aggregatePersonaRuns('average', avgRuns);
      const avgTimeouts = avgRuns.filter((r) => r.failureReason === 'timeout').length;
      if (!isCapstone && avgTimeouts > 0) {
        const compDetail =
          avgAgg.completedCount > 0
            ? `, completed mean=${avgAgg.meanClockMarginSec.toFixed(1)}s, min=${avgAgg.minClockMarginSec.toFixed(1)}s`
            : '';
        flags.push({
          severity: 'warn',
          kind: 'tight_clock',
          levelNumber: lvl,
          personaId: 'average',
          message: `L${lvl}: tight clock margin for average (${avgTimeouts}/${avgRuns.length} timeouts${compDetail})`,
        });
      } else if (
        !isCapstone &&
        avgAgg.completedCount > 0 &&
        avgAgg.meanClockMarginSec < thresholds.averageTightClockMarginSec
      ) {
        flags.push({
          severity: 'warn',
          kind: 'tight_clock',
          levelNumber: lvl,
          personaId: 'average',
          message: `L${lvl}: tight clock margin for average (mean=${avgAgg.meanClockMarginSec.toFixed(1)}s, min=${avgAgg.minClockMarginSec.toFixed(1)}s)`,
        });
      } else if (
        !isOpener &&
        avgAgg.completedCount > 0 &&
        avgAgg.meanClockRemainingFrac >= thresholds.looseClockRemainingFrac
      ) {
        flags.push({
          severity: 'warn',
          kind: 'loose_clock',
          levelNumber: lvl,
          personaId: 'average',
          message: `L${lvl}: loose clock margin for average (${(avgAgg.meanClockRemainingFrac * 100).toFixed(0)}% remaining >= ${(thresholds.looseClockRemainingFrac * 100).toFixed(0)}%)`,
        });
      }
    }
  }

  // 3. Overall skill separation anomalies
  for (const anomaly of skillSeparation.anomalies) {
    flags.push({
      severity: 'warn',
      kind: 'skill_separation',
      levelNumber: anomaly.levelNumber,
      personaId: null,
      message: `Skill separation anomaly: ${anomaly.message}`,
    });
  }

  return flags;
}

// ---------------------------------------------------------------------------
// Headless Segment Lookup & Tactical Steering Controller
// ---------------------------------------------------------------------------

function findSegmentById(
  state: ReadonlySimState,
  segmentId: number,
): TerrainSegmentView {
  const tw = state.trailWindow;
  if (tw.curr.id === segmentId) return tw.curr;
  if (tw.curr.sideSpurs) {
    for (let i = 0; i < tw.curr.sideSpurs.length; i++) {
      const spur = tw.curr.sideSpurs[i]!;
      if (spur.id === segmentId) return spur;
    }
  }
  if (tw.nextLeft?.id === segmentId) return tw.nextLeft;
  if (tw.nextCenter?.id === segmentId) return tw.nextCenter;
  if (tw.nextRight?.id === segmentId) return tw.nextRight;
  if (tw.prev?.id === segmentId) return tw.prev;
  if (tw.prev?.sideSpurs) {
    for (let i = 0; i < tw.prev.sideSpurs.length; i++) {
      const spur = tw.prev.sideSpurs[i]!;
      if (spur.id === segmentId) return spur;
    }
  }
  return tw.curr;
}

function isSideSpurSegmentId(state: ReadonlySimState, segmentId: number): boolean {
  const tw = state.trailWindow;
  if (tw.curr.sideSpurs) {
    for (let i = 0; i < tw.curr.sideSpurs.length; i++) {
      if (tw.curr.sideSpurs[i]!.id === segmentId) return true;
    }
  }
  if (tw.prev?.sideSpurs) {
    for (let i = 0; i < tw.prev.sideSpurs.length; i++) {
      if (tw.prev.sideSpurs[i]!.id === segmentId) return true;
    }
  }
  return false;
}

interface SteerComputeScratch {
  readonly frameA: SpineFrameOut;
  readonly frameB: SpineFrameOut;
  readonly frameC: SpineFrameOut;
  noiseCurrent: number;
  noiseTarget: number;
  noiseTimerSec: number;
  driftCurrent: number;
  driftTarget: number;
  driftTimerSec: number;
  forkSegmentId: number;
  forkChosenSide: 'left' | 'right';
}

function createSteerScratch(): SteerComputeScratch {
  return {
    frameA: createSpineFrameOut(),
    frameB: createSpineFrameOut(),
    frameC: createSpineFrameOut(),
    noiseCurrent: 0,
    noiseTarget: 0,
    noiseTimerSec: 0,
    driftCurrent: 0,
    driftTarget: 0,
    driftTimerSec: 0,
    forkSegmentId: -1,
    forkChosenSide: 'left',
  };
}

function projectToSegmentLateralX(
  seg: TerrainSegmentView,
  approxS: number,
  wx: number,
  wz: number,
  frameScratch: SpineFrameOut,
): number {
  const clampedS = clamp(approxS, 0, seg.length);
  seg.sampleSpineFrame(clampedS, frameScratch);
  const dx = wx - frameScratch.posX;
  const dz = wz - frameScratch.posZ;
  return dx * frameScratch.rightX + dz * frameScratch.rightZ;
}

type ReadonlyNumBuf = { readonly [index: number]: number };

function isObstaclePoolClearOnLine(
  count: number,
  posX: ReadonlyNumBuf,
  posZ: ReadonlyNumBuf,
  radii: ReadonlyNumBuf,
  skipMask: ReadonlyNumBuf | undefined,
  activeSeg: TerrainSegmentView,
  obs: Readonly<ObservationSnapshot>,
  fwdX: number,
  fwdZ: number,
  maxAhead: number,
  denom: number,
  candLat: number,
  marginM: number,
  frameScratch: SpineFrameOut,
): boolean {
  for (let i = 0; i < count; i++) {
    if (skipMask && skipMask[i] !== 0) continue;
    const dx = posX[i]! - obs.posX;
    const dz = posZ[i]! - obs.posZ;
    const ahead = dx * fwdX + dz * fwdZ;
    if (ahead < 1.0 || ahead > maxAhead) continue;
    const obsLat = projectToSegmentLateralX(
      activeSeg,
      obs.s + ahead,
      posX[i]!,
      posZ[i]!,
      frameScratch,
    );
    const t = clamp(ahead / denom, 0, 1);
    const lineX = obs.x + (candLat - obs.x) * t;
    if (Math.abs(lineX - obsLat) < radii[i]! + marginM) {
      return false;
    }
  }
  return true;
}

function isLineClearOfObstacles(
  state: ReadonlySimState,
  activeSeg: TerrainSegmentView,
  obs: Readonly<ObservationSnapshot>,
  fwdX: number,
  fwdZ: number,
  candAhead: number,
  candLat: number,
  safetyMarginM: number,
  frameScratch: SpineFrameOut,
): boolean {
  const maxAhead = candAhead + 8;
  const denom = Math.max(4, candAhead);
  const { hazards, creatures, structures } = state.entities;
  if (
    !isObstaclePoolClearOnLine(
      hazards.count,
      hazards.posX,
      hazards.posZ,
      hazards.radius,
      hazards.triggered,
      activeSeg,
      obs,
      fwdX,
      fwdZ,
      maxAhead,
      denom,
      candLat,
      safetyMarginM,
      frameScratch,
    )
  ) {
    return false;
  }
  if (
    !isObstaclePoolClearOnLine(
      creatures.count,
      creatures.posX,
      creatures.posZ,
      creatures.radius,
      undefined,
      activeSeg,
      obs,
      fwdX,
      fwdZ,
      maxAhead + 4,
      denom,
      candLat,
      safetyMarginM + 1.4,
      frameScratch,
    )
  ) {
    return false;
  }
  return isObstaclePoolClearOnLine(
    structures.count,
    structures.posX,
    structures.posZ,
    structures.boundingRadius,
    undefined,
    activeSeg,
    obs,
    fwdX,
    fwdZ,
    maxAhead + 4,
    denom,
    candLat,
    safetyMarginM + 0.6,
    frameScratch,
  );
}

function repelTargetFromObstaclePool(
  count: number,
  posX: ReadonlyNumBuf,
  posZ: ReadonlyNumBuf,
  radii: ReadonlyNumBuf,
  skipMask: ReadonlyNumBuf | undefined,
  activeSeg: TerrainSegmentView,
  obs: Readonly<ObservationSnapshot>,
  fwdX: number,
  fwdZ: number,
  maxAhead: number,
  lookAheadM: number,
  baseSafeX: number,
  marginM: number,
  extraPushM: number,
  preferSepSign: boolean,
  strength: number,
  minAllowedX: number,
  maxAllowedX: number,
  targetX: number,
  frameScratch: SpineFrameOut,
): number {
  let outX = targetX;
  const denom = Math.max(6, lookAheadM);
  for (let i = 0; i < count; i++) {
    if (skipMask && skipMask[i] !== 0) continue;
    const dx = posX[i]! - obs.posX;
    const dz = posZ[i]! - obs.posZ;
    const ahead = dx * fwdX + dz * fwdZ;
    if (ahead < 1.0 || ahead > maxAhead) continue;
    const obsLat = projectToSegmentLateralX(
      activeSeg,
      obs.s + ahead,
      posX[i]!,
      posZ[i]!,
      frameScratch,
    );
    const clearR = radii[i]! + marginM;
    const frac = clamp(ahead / denom, 0, 1);
    const lineX = obs.x + (outX - obs.x) * frac;
    const sep = lineX - obsLat;
    if (Math.abs(sep) < clearR) {
      const pushDir =
        preferSepSign && Math.abs(sep) > 0.25
          ? sep >= 0
            ? 1
            : -1
          : baseSafeX >= obsLat
            ? 1
            : -1;
      const safeCandidate = clamp(
        obsLat + pushDir * (clearR + extraPushM),
        minAllowedX,
        maxAllowedX,
      );
      outX = outX + (safeCandidate - outX) * strength;
    }
  }
  return outX;
}

function computePersonaControl(
  profile: PersonaProfile,
  state: ReadonlySimState,
  obs: Readonly<ObservationSnapshot>,
  forkCount: number,
  rng: SeededRng,
  scratch: SteerComputeScratch,
  intent: {
    steer: number;
    pointerSteerDelta: number;
    brake: boolean;
    brakeAmount?: number;
    pushOff?: boolean;
    pushOffDir?: number;
    pushOffPower?: number;
  },
  skierMaxSpeed: number,
): void {
  const effBrakeThreshold =
    profile.brakeSpeedFracOfMax !== undefined
      ? clamp(skierMaxSpeed * profile.brakeSpeedFracOfMax, 16, 46)
      : profile.brakeSpeedThresholdMps;
  intent.pointerSteerDelta = 0;
  intent.pushOff = false;
  intent.pushOffDir = 0;
  intent.pushOffPower = profile.pushOffPower;
  intent.brake = false;
  intent.brakeAmount = 0;

  // Handle stationary start push-off immediately when ready
  if (state.pushOff.ready && state.pushOff.context === 'start') {
    intent.pushOff = true;
    intent.pushOffDir = 0;
    intent.pushOffPower = profile.pushOffPower;
    intent.steer = 0;
    return;
  }

  // Inside Goal Stage: cruise gently toward center of Finish Basin plaza
  if (state.campaign.inGoalStage) {
    const goalSeg = findSegmentById(state, state.surfaceSample.segmentId);
    const downhillYaw = Math.atan2(
      -state.surfaceSample.tangentX,
      -state.surfaceSample.tangentZ,
    );
    const latErr = 0 - state.surfaceSample.x;
    const desiredYaw = downhillYaw - clamp(latErr * 0.05, -0.35, 0.35);
    const headingErr = angleDelta(state.currSkier.headingRad, desiredYaw);
    intent.steer = clamp(-headingErr * 1.8, -1, 1);
    if (goalSeg.isGoalStage && state.surfaceSample.s > GOAL_FINISH_ARCH_S + 16) {
      intent.brake = true;
      intent.brakeAmount = 0.5;
    }
    return;
  }

  const activeSeg = findSegmentById(state, obs.segmentId);
  const lookAheadS = clamp(obs.s + profile.lookAheadM, 0, activeSeg.length);
  const baseSafeX = activeSeg.sampleSafeX(lookAheadS);
  activeSeg.sampleSpineFrame(lookAheadS, scratch.frameA);
  const lookHalfW = Math.max(4.0, scratch.frameA.halfWidth);
  const lookAheadYaw = scratch.frameA.yawRad;
  const lookAheadCurvature = scratch.frameA.curvature;
  activeSeg.sampleSpineFrame(clamp(obs.s, 0, activeSeg.length), scratch.frameB);
  const currCurvature = scratch.frameB.curvature;
  const stageDef = getStageDef(activeSeg.stageId);
  const chasmPad = profile.hazardAvoidanceStrength >= 0.8 ? 2.0 : 0.4;
  const leftMargin =
    profile.edgeMarginM +
    (stageDef?.landscape.left.archetype === 'chasm' ? chasmPad : 0);
  const rightMargin =
    profile.edgeMarginM +
    (stageDef?.landscape.right.archetype === 'chasm' ? chasmPad : 0);
  const minAllowedX = -Math.max(1.5, lookHalfW - leftMargin);
  const maxAllowedX = Math.max(1.5, lookHalfW - rightMargin);

  // Normalized XZ forward basis from delayed observation
  const tLen = Math.hypot(obs.tangentX, obs.tangentZ);
  const fwdX = tLen > 1e-5 ? obs.tangentX / tLen : 0;
  const fwdZ = tLen > 1e-5 ? obs.tangentZ / tLen : -1;

  // Smooth deterministic line-holding drift (models novice wandering off ideal safeX)
  if (profile.lineDriftAmpM > 0) {
    scratch.driftTimerSec -= FIXED_DT;
    if (scratch.driftTimerSec <= 0) {
      scratch.driftTimerSec = rng.nextRange(1.2, 2.4);
      scratch.driftTarget = (rng.next() * 2 - 1) * profile.lineDriftAmpM;
    }
    scratch.driftCurrent += (scratch.driftTarget - scratch.driftCurrent) * 0.04;
  } else {
    scratch.driftCurrent = 0;
  }

  let targetX = clamp(baseSafeX + scratch.driftCurrent, minAllowedX, maxAllowedX);
  let suppressTacticalDetours = false;

  // 1. Fork routing (last 48 m of curr segment before split)
  const approachingFork =
    activeSeg.id === state.trailWindow.curr.id &&
    activeSeg.fork.hasFork &&
    obs.s > activeSeg.length - 48;
  if (approachingFork) {
    if (scratch.forkSegmentId !== activeSeg.id) {
      scratch.forkSegmentId = activeSeg.id;
      scratch.forkChosenSide = chooseForkSideForPolicy(
        profile.forkPolicy,
        activeSeg.fork.leftStageId,
        activeSeg.fork.rightStageId,
        forkCount,
        rng,
      );
    }
    const forkOffset = Math.min(9.0, Math.max(5.5, lookHalfW * 0.62));
    targetX = scratch.forkChosenSide === 'right' ? forkOffset : -forkOffset;
    suppressTacticalDetours = true;
  }

  // 2. Crevasse bridge deck & jump ramp alignment guard (active segment only so unpruned sibling forks cannot pull sideways)
  let crevasseLocked = false;
  let crevasseAhead = -Infinity;
  let crevasseHalfSpan = 0;
  let approachingCrevasseJump = false;
  let approachingFastCrevasseJump = false;
  let approachingCrevasseBridge = false;
  const crev = activeSeg.crevasseCutout;
  if (!suppressTacticalDetours && crev !== undefined) {
    const dx = crev.originX - obs.posX;
    const dz = crev.originZ - obs.posZ;
    const ahead = dx * fwdX + dz * fwdZ;
    const halfSpan = crev.halfSpanS;
    crevasseAhead = ahead;
    crevasseHalfSpan = halfSpan;
    const leadWindow = profile.hazardAvoidanceStrength >= 0.8 ? halfSpan + 115 : halfSpan + 65;
    const lockWindow = halfSpan + Math.max(58, obs.speed * 2.0);
    if (ahead >= -halfSpan - 6 && ahead <= leadWindow) {
      // Do not cut hard across a sharp upstream fork-separation bend toward a crevasse
      // crossing >62 m away — baseSafeX already follows the curve onto the straightaway.
      const inUpstreamCurve =
        ahead > halfSpan + 62 && Math.abs(currCurvature) > 0.012;
      if (Number.isFinite(crev.jumpX)) {
        // Trim fast skiers (>30.0 m/s) upstream or when off-axis so they stay planted on snow
        // across rollers and align cleanly with the ramp (Badger at 25.5 m/s is unaffected).
        const offAxisJump = Math.abs(obs.x - crev.jumpX) > 1.5;
        const farOffAxisJump = Math.abs(obs.x - crev.jumpX) > 3.0;
        const trimJumpSpeed =
          profile.id !== 'novice' &&
          obs.speed > (skierMaxSpeed > 36 ? 25.5 : 30.0) &&
          (ahead > halfSpan + 26 ||
            (ahead > halfSpan + 14 && offAxisJump) ||
            (ahead > halfSpan + 4 && farOffAxisJump));
        approachingCrevasseJump = ahead <= halfSpan + 48 && !trimJumpSpeed;
        if (profile.id !== 'novice') {
          targetX = inUpstreamCurve ? baseSafeX : crev.jumpX;
          suppressTacticalDetours = true;
          crevasseLocked = ahead <= lockWindow;
          if (trimJumpSpeed) {
            approachingFastCrevasseJump = true;
          }
        }
      } else if (Number.isFinite(crev.bridgeOffsetX) && profile.id !== 'novice') {
        targetX = inUpstreamCurve ? baseSafeX : crev.bridgeOffsetX;
        suppressTacticalDetours = true;
        approachingCrevasseBridge = ahead > -halfSpan;
        crevasseLocked = ahead <= lockWindow;
      }
    }
  }
  const decks = state.entities.decks;
  if (!suppressTacticalDetours && decks.count > 0) {
    for (let i = 0; i < decks.count; i++) {
      if (decks.segmentIds[i] !== activeSeg.id) continue;
      const dx = decks.posX[i]! - obs.posX;
      const dz = decks.posZ[i]! - obs.posZ;
      const ahead = dx * fwdX + dz * fwdZ;
      const halfL = decks.length[i]! * 0.5;
      const leadWindow = profile.hazardAvoidanceStrength >= 0.8 ? halfL + 95 : halfL + 52;
      const lockWindow = halfL + Math.max(58, obs.speed * 2.0);
      if (ahead >= -halfL - 4 && ahead <= leadWindow) {
        const deckLat = projectToSegmentLateralX(
          activeSeg,
          obs.s + Math.max(0, ahead),
          decks.posX[i]!,
          decks.posZ[i]!,
          scratch.frameB,
        );
        targetX = profile.id === 'novice' ? baseSafeX : deckLat;
        suppressTacticalDetours = true;
        approachingCrevasseBridge = profile.id !== 'novice' && ahead > -halfL;
        crevasseLocked = profile.id !== 'novice' && ahead <= lockWindow;
        if (crevasseAhead === -Infinity) {
          crevasseAhead = ahead;
          crevasseHalfSpan = halfL;
        }
        break;
      }
    }
  }

  // 3. Optional side-spur peel-off targeting (greedy seeks spurs; others stay on main trail)
  let chasingSpur = false;
  if (
    !suppressTacticalDetours &&
    !activeSeg.isSideSpur &&
    activeSeg.sideSpurs &&
    activeSeg.sideSpurs.length > 0
  ) {
    for (let i = 0; i < activeSeg.sideSpurs.length; i++) {
      const spur = activeSeg.sideSpurs[i]!;
      const startS = spur.parentStartS ?? 0;
      const endS = spur.parentEndS ?? startS + spur.length;
      const peelWindowEnd = Math.min(endS - 30, startS + Math.max(55, spur.length * 0.55));
      if (obs.s >= startS - 14 && obs.s <= peelWindowEnd) {
        spur.sampleSpineFrame(spur.length * 0.5, scratch.frameB);
        const spurMidLat = projectToSegmentLateralX(
          activeSeg,
          (startS + endS) * 0.5,
          scratch.frameB.posX,
          scratch.frameB.posZ,
          scratch.frameA,
        );
        if (profile.spurSeek) {
          const probeSpurS = clamp(
            obs.s - startS + 26,
            18,
            Math.min(spur.length * 0.65, spur.length - 20),
          );
          spur.sampleSpineFrame(probeSpurS, scratch.frameB);
          const spurLat = projectToSegmentLateralX(
            activeSeg,
            clamp(obs.s + 18, 0, activeSeg.length),
            scratch.frameB.posX,
            scratch.frameB.posZ,
            scratch.frameA,
          );
          const minPeelPush = spurMidLat >= 0 ? lookHalfW * 0.72 : -lookHalfW * 0.72;
          const aimedLat =
            spurMidLat >= 0
              ? Math.max(spurLat, minPeelPush)
              : Math.min(spurLat, minPeelPush);
          targetX = clamp(aimedLat, -lookHalfW - 14, lookHalfW + 14);
          chasingSpur = true;
        } else {
          // Stay cleanly on the main-trail side opposite the optional spur peel-off mouth
          const awayBias = spurMidLat >= 0 ? -3.0 : 3.0;
          suppressTacticalDetours = true;
          targetX = clamp(
            baseSafeX + awayBias + scratch.driftCurrent * 0.2,
            minAllowedX,
            maxAllowedX,
          );
        }
        break;
      }
    }
  }

  // 4. Tactical target scoring (delivery zones, slalom gates, ramps, presents)
  const requireClearDetour = profile.hazardAvoidanceStrength >= 0.8;
  if (!suppressTacticalDetours && !chasingSpur && profile.maxDetourFromSafeXM > 0) {
    const scanMaxAhead = profile.lookAheadM + 14;
    let bestScore = 0;
    let bestTargetX = targetX;
    let chasingHighValueDetour = false;

    const minDetourX = Math.max(minAllowedX, baseSafeX - profile.maxDetourFromSafeXM);
    const maxDetourX = Math.min(maxAllowedX, baseSafeX + profile.maxDetourFromSafeXM);

    // Daylight urgency boost when the sunset clock drops below 65%
    const clockUrgency =
      state.clockEnabled && state.maxTimeSec > 0 && state.timeRemainingSec < state.maxTimeSec * 0.65
        ? 2.4
        : 1.0;

    // 4a. Delivery zones when carrying presents
    if (profile.deliverySeekWeight > 0 && obs.carriedCount > 0) {
      const zones = state.entities.deliveryZones;
      const bagUrgency =
        obs.carriedCount >= Math.max(3, Math.floor(obs.maxCarryCapacity * 0.45))
          ? 2.2
          : clockUrgency > 1.0
            ? 2.0
            : 1.0;
      for (let i = 0; i < zones.count; i++) {
        if (zones.active[i] === 0) continue;
        if (!profile.spurSeek && isSideSpurSegmentId(state, zones.segmentIds[i]!)) continue;
        const dx = zones.posX[i]! - obs.posX;
        const dz = zones.posZ[i]! - obs.posZ;
        const ahead = dx * fwdX + dz * fwdZ;
        if (ahead < 2 || ahead > scanMaxAhead + 10) continue;
        const lat = projectToSegmentLateralX(
          activeSeg,
          obs.s + ahead,
          zones.posX[i]!,
          zones.posZ[i]!,
          scratch.frameB,
        );
        const zoneR = zones.radius[i]!;
        const aimLat =
          Math.abs(lat - baseSafeX) <= zoneR * 0.55
            ? baseSafeX
            : lat > baseSafeX
              ? lat - zoneR * 0.45
              : lat + zoneR * 0.45;
        const clampedLat = clamp(aimLat, minDetourX, maxDetourX);
        if (
          requireClearDetour &&
          !isLineClearOfObstacles(
            state,
            activeSeg,
            obs,
            fwdX,
            fwdZ,
            ahead,
            clampedLat,
            profile.hazardSafetyMarginM * 0.68,
            scratch.frameC,
          )
        ) {
          continue;
        }
        const distPenalty = 1 / (1 + ahead * 0.05 + Math.abs(clampedLat - obs.x) * 0.08);
        const val = 280 * profile.deliverySeekWeight * bagUrgency * clockUrgency * distPenalty;
        if (val > bestScore) {
          bestScore = val;
          bestTargetX = clampedLat;
        }
      }
    }

    // 4b. Scoring slalom gates (Golden Glow chaining)
    if (profile.slalomSeekWeight > 0) {
      const gates = state.entities.slalomGates;
      const glowNeed = obs.goldenGlowRemainingSec < 2.8 ? 1.9 : 0.8;
      for (let i = 0; i < gates.count; i++) {
        if (gates.passed[i] !== 0 || gates.markerStyle[i] !== 0) continue;
        if (!profile.spurSeek && isSideSpurSegmentId(state, gates.segmentIds[i]!)) continue;
        const dx = gates.posX[i]! - obs.posX;
        const dz = gates.posZ[i]! - obs.posZ;
        const ahead = dx * fwdX + dz * fwdZ;
        if (ahead < 3 || ahead > scanMaxAhead) continue;
        const lat = projectToSegmentLateralX(
          activeSeg,
          obs.s + ahead,
          gates.posX[i]!,
          gates.posZ[i]!,
          scratch.frameB,
        );
        if (lat < minDetourX || lat > maxDetourX) continue;
        if (
          requireClearDetour &&
          !isLineClearOfObstacles(
            state,
            activeSeg,
            obs,
            fwdX,
            fwdZ,
            ahead,
            lat,
            profile.hazardSafetyMarginM * 0.68,
            scratch.frameC,
          )
        ) {
          continue;
        }
        const distPenalty = 1 / (1 + ahead * 0.055 + Math.abs(lat - obs.x) * 0.1);
        const val = 240 * profile.slalomSeekWeight * glowNeed * distPenalty;
        if (val > bestScore) {
          bestScore = val;
          bestTargetX = lat;
        }
      }
    }

    // 4c. Ski ramps (expert speed/airtime lines with landing-zone safety check; skip optional ramps under low-daylight bag urgency)
    if (profile.rampSeekWeight > 0 && !(clockUrgency > 1.0 && obs.carriedCount >= 2)) {
      const ramps = state.entities.ramps;
      for (let i = 0; i < ramps.count; i++) {
        if (!profile.spurSeek && isSideSpurSegmentId(state, ramps.segmentIds[i]!)) continue;
        const dx = ramps.posX[i]! - obs.posX;
        const dz = ramps.posZ[i]! - obs.posZ;
        const ahead = dx * fwdX + dz * fwdZ;
        if (ahead < 4 || ahead > scanMaxAhead) continue;
        const lat = projectToSegmentLateralX(
          activeSeg,
          obs.s + ahead,
          ramps.posX[i]!,
          ramps.posZ[i]!,
          scratch.frameB,
        );
        if (lat < minDetourX || lat > maxDetourX) continue;
        if (
          requireClearDetour &&
          !isLineClearOfObstacles(
            state,
            activeSeg,
            obs,
            fwdX,
            fwdZ,
            ahead + 16,
            lat,
            profile.hazardSafetyMarginM * 0.68,
            scratch.frameC,
          )
        ) {
          continue;
        }
        const distPenalty = 1 / (1 + ahead * 0.06 + Math.abs(lat - obs.x) * 0.12);
        const val = 210 * profile.rampSeekWeight * distPenalty;
        if (val > bestScore) {
          bestScore = val;
          bestTargetX = lat;
        }
      }
    }

    // 4d. Collectible presents (weighted by basePoints & tier boost)
    if (profile.giftSeekWeight > 0 && obs.carriedCount < obs.maxCarryCapacity) {
      const presents = state.entities.presents;
      const glowMult = obs.goldenGlowRemainingSec > 0.25 ? 1.5 : 1.0;
      for (let i = 0; i < presents.count; i++) {
        if (presents.collected[i] !== 0) continue;
        if (!profile.spurSeek && isSideSpurSegmentId(state, presents.segmentIds[i]!)) {
          continue;
        }
        const dx = presents.posX[i]! - obs.posX;
        const dz = presents.posZ[i]! - obs.posZ;
        const ahead = dx * fwdX + dz * fwdZ;
        if (ahead < 2.5 || ahead > scanMaxAhead) continue;
        const lat = projectToSegmentLateralX(
          activeSeg,
          obs.s + ahead,
          presents.posX[i]!,
          presents.posZ[i]!,
          scratch.frameB,
        );
        if (lat < minDetourX || lat > maxDetourX) continue;
        if (
          requireClearDetour &&
          !isLineClearOfObstacles(
            state,
            activeSeg,
            obs,
            fwdX,
            fwdZ,
            ahead,
            lat,
            profile.hazardSafetyMarginM * 0.68,
            scratch.frameC,
          )
        ) {
          continue;
        }
        const defId = presents.defIds[i]!;
        const def = getPresentDef(defId);
        const basePts = def ? def.basePoints : 50;
        const tier = resolvePresentTier(defId);
        const isHighTier = tier === 'rare' || tier === 'deluxe';
        const tierMult = isHighTier ? profile.highTierGiftBoost : 1.0;
        const latCost = isHighTier && profile.id === 'greedy' ? 0.04 : 0.13;
        const distPenalty = 1 / (1 + ahead * 0.06 + Math.abs(lat - obs.x) * latCost);
        const val = basePts * profile.giftSeekWeight * tierMult * glowMult * clockUrgency * distPenalty;
        if (val > bestScore) {
          bestScore = val;
          bestTargetX = lat;
          chasingHighValueDetour = isHighTier && Math.abs(lat - obs.x) > 3.5;
        }
      }
    }

    if (bestScore > 0) {
      targetX = bestTargetX;
    }

    // Greedy brakes lightly when snapping laterally toward a rare/deluxe edge gift
    if (
      profile.id === 'greedy' &&
      chasingHighValueDetour &&
      obs.speed > effBrakeThreshold * 0.85
    ) {
      intent.brake = true;
      intent.brakeAmount = profile.brakeAmount * 0.75;
    }
  }

  // 4e. Optional active present avoidance (runs before hazard avoidance so hazards take top priority)
  const presentAvoidStrength = profile.presentAvoidanceStrength ?? 0;
  if (
    presentAvoidStrength > 0 &&
    !chasingSpur &&
    !crevasseLocked &&
    !approachingFork
  ) {
    const presents = state.entities.presents;
    const scanAhead = profile.lookAheadM + 6;
    const denom = Math.max(6, profile.lookAheadM);
    const clearR = 4.8;
    for (let i = 0; i < presents.count; i++) {
      if (presents.collected[i] !== 0) continue;
      const dx = presents.posX[i]! - obs.posX;
      const dz = presents.posZ[i]! - obs.posZ;
      const ahead = dx * fwdX + dz * fwdZ;
      if (ahead < 1.5 || ahead > scanAhead) continue;
      const pLat = projectToSegmentLateralX(
        activeSeg,
        obs.s + ahead,
        presents.posX[i]!,
        presents.posZ[i]!,
        scratch.frameB,
      );
      const frac = clamp(ahead / denom, 0, 1);
      const lineX = obs.x + (targetX - obs.x) * frac;
      const sep = lineX - pLat;
      if (Math.abs(sep) < clearR) {
        const pushDir =
          Math.abs(sep) > 0.25 ? (sep >= 0 ? 1 : -1) : pLat >= 0 ? -1 : 1;
        const safeCand = clamp(pLat + pushDir * (clearR + 1.0), minAllowedX, maxAllowedX);
        targetX = targetX + (safeCand - targetX) * presentAvoidStrength;
      }
    }
  }

  // 5. Active hazard, creature, and solid structure avoidance
  if (profile.hazardAvoidanceStrength > 0 && !chasingSpur && !crevasseLocked) {
    const avoidScanAhead = Math.max(
      profile.lookAheadM + 8,
      profile.hazardAvoidanceStrength >= 0.8 ? obs.speed * 1.05 : 0,
    );
    const { hazards, creatures, structures } = state.entities;
    targetX = repelTargetFromObstaclePool(
      hazards.count,
      hazards.posX,
      hazards.posZ,
      hazards.radius,
      hazards.triggered,
      activeSeg,
      obs,
      fwdX,
      fwdZ,
      avoidScanAhead,
      profile.lookAheadM,
      baseSafeX,
      profile.hazardSafetyMarginM,
      0.6,
      true,
      profile.hazardAvoidanceStrength,
      minAllowedX,
      maxAllowedX,
      targetX,
      scratch.frameB,
    );
    targetX = repelTargetFromObstaclePool(
      creatures.count,
      creatures.posX,
      creatures.posZ,
      creatures.radius,
      undefined,
      activeSeg,
      obs,
      fwdX,
      fwdZ,
      avoidScanAhead + 6,
      profile.lookAheadM,
      baseSafeX,
      profile.hazardSafetyMarginM + 1.4,
      0.8,
      false,
      profile.hazardAvoidanceStrength,
      minAllowedX,
      maxAllowedX,
      targetX,
      scratch.frameB,
    );
    targetX = repelTargetFromObstaclePool(
      structures.count,
      structures.posX,
      structures.posZ,
      structures.boundingRadius,
      undefined,
      activeSeg,
      obs,
      fwdX,
      fwdZ,
      avoidScanAhead + 5,
      profile.lookAheadM,
      baseSafeX,
      profile.hazardSafetyMarginM + 0.6,
      0.8,
      false,
      profile.hazardAvoidanceStrength,
      minAllowedX,
      maxAllowedX,
      targetX,
      scratch.frameB,
    );
  }

  // Clamp final targetX within corridor bounds unless actively peeling into a side spur
  if (!chasingSpur) {
    targetX = clamp(targetX, minAllowedX, maxAllowedX);
  }

  // 6. Smooth correlated deterministic steer noise (zero Math.random(); disabled on crevasse lock)
  let steerNoise = 0;
  if (profile.steerNoiseAmp > 0 && profile.steerNoiseRateHz > 0 && !crevasseLocked) {
    scratch.noiseTimerSec -= FIXED_DT;
    if (scratch.noiseTimerSec <= 0) {
      scratch.noiseTimerSec = 1 / profile.steerNoiseRateHz;
      scratch.noiseTarget = (rng.next() * 2 - 1) * profile.steerNoiseAmp;
    }
    scratch.noiseCurrent += (scratch.noiseTarget - scratch.noiseCurrent) * 0.14;
    steerNoise = scratch.noiseCurrent;
  }

  // 7. PD heading control (matches soak50km.test.ts sign convention; critically damped lateral lead during crevasse alignment)
  const downhillYaw = Math.atan2(-fwdX, -fwdZ);
  const rawLatErr = targetX - obs.x;
  const headingRelDownhill = angleDelta(obs.headingRad, downhillYaw);
  // Turning right decreases headingRad relative to downhillYaw, so headingRelDownhill > 0 means +X drift
  const latVelEst = obs.speed * Math.sin(headingRelDownhill);
  const rawCrevasseLeadSec =
    profile.observationDelayMs * 0.001 +
    0.24 +
    Math.max(0, obs.speed - 22) * 0.016;
  const distToCrevasseLip = Math.max(0, crevasseAhead - crevasseHalfSpan - 4);
  const timeToCrevasseLipSec = distToCrevasseLip / Math.max(12, obs.speed);
  const crevasseLeadSec =
    crevasseAhead > -Infinity
      ? Math.min(rawCrevasseLeadSec, Math.max(0.08, timeToCrevasseLipSec * 0.75))
      : rawCrevasseLeadSec;
  const effectiveX = crevasseLocked
    ? obs.x + latVelEst * crevasseLeadSec
    : obs.x;
  const latErr = targetX - effectiveX;
  const maxYaw = crevasseLocked
    ? Math.min(
        profile.maxYawOffsetRad,
        Math.abs(rawLatErr) <= 2.5
          ? 0.32
          : Math.abs(rawLatErr) <= 5.0
            ? 0.45
            : profile.maxYawOffsetRad,
      )
    : profile.hazardAvoidanceStrength >= 0.8 && obs.speed > 34
      ? Math.min(profile.maxYawOffsetRad, 0.44)
      : profile.maxYawOffsetRad;
  // Right offset (+latErr) requires clockwise (-yaw) relative to downhillYaw
  const cornerLookaheadWeight =
    profile.hazardAvoidanceStrength >= 0.45 &&
    !crevasseLocked &&
    !approachingFork &&
    (Math.abs(lookAheadCurvature) > 0.009 || Math.abs(currCurvature) > 0.009)
      ? 0.42
      : 0;
  const cornerTargetYaw =
    cornerLookaheadWeight > 0
      ? downhillYaw + angleDelta(downhillYaw, lookAheadYaw) * cornerLookaheadWeight
      : downhillYaw;
  const desiredYaw =
    !obs.grounded && profile.hazardAvoidanceStrength >= 0.8
      ? downhillYaw
      : cornerTargetYaw - clamp(latErr * profile.latGain, -maxYaw, maxYaw);
  const headingErr = angleDelta(obs.headingRad, desiredYaw);
  // Negative headingErr means we must turn right (+steer)
  const rawSteer = -headingErr * profile.steerGain + steerNoise;
  intent.steer = clamp(rawSteer, -1, 1);

  // 8. Persona braking heuristic (speed control / corner recovery on steep narrow chutes; never brake slow skiers into crevasse jump!)
  const bridgeAlignBrake =
    approachingCrevasseBridge &&
    (obs.speed > 24.0 ||
      (obs.speed > 19.5 && Math.abs(rawLatErr) > 1.5) ||
      (obs.speed > 16.0 && Math.abs(rawLatErr) > 4.0));
  const jumpTrimBrake = approachingFastCrevasseJump;
  const crevasseEntrySpeedMps = skierMaxSpeed > 36 ? 25.5 : 29.5;
  const crevasseSegmentEntryBrake =
    activeSeg.crevasseCutout !== undefined &&
    crevasseAhead > -crevasseHalfSpan &&
    !approachingCrevasseJump &&
    profile.hazardAvoidanceStrength >= 0.8 &&
    obs.speed > crevasseEntrySpeedMps;
  const preForkTrim =
    activeSeg.id === state.trailWindow.curr.id &&
    activeSeg.fork.hasFork &&
    obs.s > activeSeg.length - 105;
  const isSteepOrNarrow = lookHalfW < 11.8 || stageDef?.difficulty === 'black';
  const inTightOrNarrow =
    lookHalfW < 11.8 ||
    Math.abs(lookAheadCurvature) > 0.011 ||
    Math.abs(currCurvature) > 0.011;
  const blackStageCap = Math.min(effBrakeThreshold, 32.5);
  const cornerCap = Math.min(effBrakeThreshold, 32.0);
  const highSpeedNarrowTurn =
    !approachingCrevasseJump &&
    profile.hazardAvoidanceStrength >= 0.8 &&
    (profile.brakeSpeedFracOfMax !== undefined
      ? (inTightOrNarrow && obs.speed > cornerCap - 1.5) ||
        (stageDef?.difficulty === 'black' && obs.speed > blackStageCap) ||
        ((approachingFork || preForkTrim) && obs.speed > cornerCap - 1.5) ||
        (obs.speed > effBrakeThreshold &&
          (Math.abs(headingErr) > profile.brakeHeadingThresholdRad ||
            obs.speed > effBrakeThreshold + 4.5))
      : (isSteepOrNarrow && obs.speed > effBrakeThreshold - 1.5) ||
        ((approachingFork || preForkTrim) && obs.speed > effBrakeThreshold - 1.5) ||
        (obs.speed > effBrakeThreshold &&
          (Math.abs(headingErr) > profile.brakeHeadingThresholdRad ||
            (lookHalfW < 11.5 && Math.abs(latErr) > 3.2) ||
            obs.speed > effBrakeThreshold + 4.5)));
  const cruiseCapBrake =
    Boolean(profile.enforceCruiseCap) &&
    !approachingCrevasseJump &&
    obs.speed > effBrakeThreshold;
  const noviceBrake =
    !approachingCrevasseJump &&
    profile.id === 'novice' &&
    obs.speed > effBrakeThreshold &&
    Math.abs(headingErr) > profile.brakeHeadingThresholdRad;
  if (
    bridgeAlignBrake ||
    jumpTrimBrake ||
    crevasseSegmentEntryBrake ||
    highSpeedNarrowTurn ||
    cruiseCapBrake ||
    noviceBrake
  ) {
    intent.brake = true;
    const highSpdBrake =
      obs.speed > Math.min(effBrakeThreshold, 34.0) + 1.0
        ? Math.max(0.68, profile.brakeAmount)
        : profile.brakeAmount;
    const bridgeBrake = bridgeAlignBrake
      ? obs.speed > 27.0 || Math.abs(rawLatErr) > 2.0
        ? 0.92
        : 0.72
      : 0;
    const jumpBrake = jumpTrimBrake ? 0.75 : 0;
    const entryBrake = crevasseSegmentEntryBrake ? 0.72 : 0;
    intent.brakeAmount = Math.max(
      intent.brakeAmount ?? 0,
      highSpdBrake,
      bridgeBrake,
      jumpBrake,
      entryBrake,
    );
  }
}

// ---------------------------------------------------------------------------
// Real Headless 60 Hz Jolt Playtest Episode & Suite Runners
// ---------------------------------------------------------------------------

export interface DeliveryTimelineCallbackEvent {
  readonly elapsedSec: number;
  readonly presentDefIds: readonly string[];
}

export interface PlaytestRunOptions {
  readonly personaId: PersonaId;
  readonly mode: PlaytestMode;
  readonly seed: number;
  readonly levelNumber?: number;
  readonly endlessKm?: number;
  readonly skierId?: string;
  readonly physicsRuntime?: JoltRuntime;
  readonly maxTicks?: number;
  readonly forkPolicy?: ForkPolicy;
  readonly profileOverride?: Partial<PersonaProfile>;
  readonly unconstrainedClock?: boolean;
  readonly onDelivery?: (event: DeliveryTimelineCallbackEvent) => void;
}

export function runPlaytestEpisode(options: PlaytestRunOptions): PlaytestRunMetrics {
  const baseProfile = getPersonaProfile(options.personaId);
  const profile: PersonaProfile = {
    ...baseProfile,
    ...(options.profileOverride ?? {}),
    ...(options.forkPolicy !== undefined ? { forkPolicy: options.forkPolicy } : {}),
  };
  const mode = options.mode;
  const seed = Math.trunc(options.seed);
  const levelDef: CampaignLevelDef | undefined =
    mode === 'campaign' ? getCampaignLevelDef(options.levelNumber ?? 1) : undefined;
  if (mode === 'campaign' && !levelDef) {
    throw new Error(
      `Invalid campaign level ${String(options.levelNumber)} (valid: 1..${CAMPAIGN_LEVELS.length})`,
    );
  }
  const endlessTargetM = Math.max(0.1, options.endlessKm ?? 3.0) * 1000;
  const skierId =
    options.skierId ??
    (mode === 'campaign' && levelDef ? levelDef.recommendedSkierId : DEFAULT_SKIER_ID);
  const skierMaxSpeed = getSkierDef(skierId)?.stats.maxSpeed ?? 34.5;

  // Guard rail against infinite loops on stall traps (>= 420 s for full 3-4 min chapters across all skiers)
  const effectiveClockSec = mode === 'campaign' && levelDef ? levelDef.clockLimitSec : 0;
  const minCampaignMaxSec = Math.max(420, effectiveClockSec + 300);
  const defaultMaxTicks =
    mode === 'campaign' && levelDef
      ? Math.ceil(minCampaignMaxSec / FIXED_DT)
      : Math.max(12_000, Math.ceil((endlessTargetM / 6.0) / FIXED_DT));
  const maxTicks = options.maxTicks ?? defaultMaxTicks;

  const botRng = new SeededRng(seed).fork(
    `bot_${profile.id}_${mode}_l${levelDef?.levelNumber ?? 0}`,
  );
  const delayRing = new ObservationDelayRingBuffer(profile.observationDelayMs, FIXED_DT);
  const obsScratch = createEmptyObservationSnapshot();
  const stallDetector = new StallDetector(DEFAULT_STALL_SPEED_THRESHOLD_MPS);
  const camMotion = new CameraMotionTracker();
  const steerScratch = createSteerScratch();
  const intent = createMutablePlayerIntent();

  const sim = new SkiSimulation({
    seed,
    skierId,
    gameMode: mode,
    campaignLevel: levelDef?.levelNumber,
    startStageId: mode === 'campaign' ? levelDef!.startStageId : DEFAULT_ENTRY_STAGE_ID,
    progressiveDifficulty: mode === 'endless',
    physicsRuntime: options.physicsRuntime,
  });
  if (options.unconstrainedClock) {
    sim.setAutoTimerEnabled(false);
  }

  try {
    const runStatus: {
      completed: boolean;
      failureReason: RunFailureReason;
      goalReachedTick: number;
    } = {
      completed: false,
      failureReason: 'none',
      goalReachedTick: -1,
    };
    let hasNonFinite = false;
    let wipeouts = 0;
    let stumbles = 0;
    let forksTotal = 0;
    let forksSafe = 0;
    let forksIntense = 0;
    let forksRelativeHard = 0;
    const forkSiblingStageBySegId = new Map<number, string>();
    let highTierGiftsCollected = 0;
    let slalomGatesPassed = 0;
    let rampsHit = 0;
    let presentsDroppedFromWipeouts = 0;
    let camOccludedTicks = 0;
    let camOccludedTerrainTicks = 0;
    let camOccludedStructureTicks = 0;

    let activeSpeedSum = 0;
    let activeTickCount = 0;
    let airborneTickCount = 0;
    const speedSamples: number[] = [];

    // Segment risk/safe EV accounting
    const seenMainSegIds = new Set<number>();
    const seenAvailableSpurIds = new Set<number>();
    const seenEnteredSpurIds = new Set<number>();
    const visitedRiskySegIds = new Set<number>();
    const visitedSafeSegIds = new Set<number>();
    let riskyDist = 0;
    let riskyPickupPts = 0;
    let riskyWipes = 0;
    let riskyDrops = 0;
    let safeDist = 0;
    let safePickupPts = 0;
    let safeWipes = 0;
    let safeDrops = 0;

    let prevGrounded = true;
    let rampCooldownTicks = 0;
    let minTimeRemainingSec = mode === 'campaign' && levelDef ? levelDef.clockLimitSec : 0;
    let peakSunsetProgress = 0;
    const shadowCarriedDefIds: string[] = [];
    let shadowCarriedLen = 0;
    const onDelivery = options.onDelivery;

    const isInsideSpurBelly = (seg: TerrainSegmentView, s: number): boolean => {
      if (!seg.isSideSpur) return false;
      const minBellyS = Math.min(45, seg.length * 0.35);
      const maxBellyS = Math.max(minBellyS, seg.length * 0.78);
      return s >= minBellyS && s <= maxBellyS;
    };

    const isStateOnRiskySegment = (st: ReadonlySimState): boolean => {
      const seg = findSegmentById(st, st.surfaceSample.segmentId);
      if (seg.isSideSpur) {
        return isInsideSpurBelly(seg, st.surfaceSample.s) || seenEnteredSpurIds.has(seg.id);
      }
      return isRiskyStageId(seg.stageId);
    };

    sim.eventBus.on('WORLD_REBASED', (ev) => {
      delayRing.shiftOrigin(ev.deltaX, ev.deltaY, ev.deltaZ);
    });

    sim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
      const isRisky = isStateOnRiskySegment(sim.getState());
      if (ev.effect === 'wipeout') {
        wipeouts++;
        if (isRisky) riskyWipes++;
        else safeWipes++;
      } else {
        stumbles++;
      }
      if (ev.presentsDropped > 0) {
        shadowCarriedLen = Math.max(0, shadowCarriedLen - ev.presentsDropped);
      }
      presentsDroppedFromWipeouts += ev.presentsDropped;
      if (isRisky) riskyDrops += ev.presentsDropped;
      else safeDrops += ev.presentsDropped;
    });

    sim.eventBus.on('PRESENT_PICKED_UP', (ev) => {
      const isRisky = isStateOnRiskySegment(sim.getState());
      const tier = resolvePresentTier(ev.presentDefId);
      if (tier === 'rare' || tier === 'deluxe') {
        highTierGiftsCollected++;
      }
      if (ev.carriedCount > 0) {
        const slot = ev.carriedCount - 1;
        shadowCarriedDefIds[slot] = ev.presentDefId;
        shadowCarriedLen = ev.carriedCount;
      }
      if (isRisky) riskyPickupPts += ev.lockedPoints;
      else safePickupPts += ev.lockedPoints;
    });

    if (onDelivery) {
      sim.eventBus.on('PRESENT_DELIVERED', (ev) => {
        const take = Math.min(shadowCarriedLen, ev.countDelivered);
        const deliveredIds: string[] = [];
        for (let k = 0; k < take; k++) {
          const idx = shadowCarriedLen - 1 - k;
          const defId = shadowCarriedDefIds[idx];
          if (defId) deliveredIds.push(defId);
        }
        shadowCarriedLen -= take;
        const stNow = sim.getState();
        if (!runStatus.completed && !stNow.campaign.inGoalStage && deliveredIds.length > 0) {
          onDelivery({
            elapsedSec: stNow.elapsedSec,
            presentDefIds: deliveredIds,
          });
        }
      });
    }

    sim.eventBus.on('GOLDEN_GLOW_ACTIVATED', () => {
      slalomGatesPassed++;
    });

    sim.eventBus.on('FORK_ENTERED', (ev) => {
      forksTotal++;
      if (isRiskyStageId(ev.newStageId)) {
        forksIntense++;
      } else {
        forksSafe++;
      }
      const siblingStageId = forkSiblingStageBySegId.get(ev.newSegmentId);
      if (
        siblingStageId !== undefined &&
        computeStageIntensityRank(ev.newStageId) > computeStageIntensityRank(siblingStageId)
      ) {
        forksRelativeHard++;
      }
    });

    sim.eventBus.on('GOAL_REACHED', () => {
      runStatus.completed = true;
      runStatus.goalReachedTick = sim.getState().tickCount;
    });

    sim.eventBus.on('LEVEL_TIMED_OUT', () => {
      if (!runStatus.completed && runStatus.failureReason === 'none') {
        runStatus.failureReason = 'timeout';
      }
    });

    sim.eventBus.on('LEVEL_CREVASSE_FALL', () => {
      if (!runStatus.completed && runStatus.failureReason === 'none') {
        runStatus.failureReason = 'crevasse';
      }
    });

    // Cached candidate spines for exact-parity fast terrain LOS queries (mirrors MountainSurfaceSampler)
    const camSpinesScratch: SpineView[] = [];
    let camSpinesValid = false;
    let camSpinesX = 0;
    let camSpinesZ = 0;
    let camSpinesOx = 0;
    let camSpinesOz = 0;
    let camSpinesRev = -1;
    const camSpinePadM = MACRO_SPINE_QUERY_PAD_M + 36;
    const evalTerrainHeight = (wx: number, wz: number): number => {
      const mf = sim.getState().mountainField;
      const rev = mf.fieldRevision;
      const ox = mf.originOffsetX;
      const oz = mf.originOffsetZ;
      if (
        !camSpinesValid ||
        rev !== camSpinesRev ||
        ox !== camSpinesOx ||
        oz !== camSpinesOz ||
        Math.abs(wx - camSpinesX) > 18 ||
        Math.abs(wz - camSpinesZ) > 18
      ) {
        camSpinesScratch.length = 0;
        mf.collectSpinesInBounds(
          wx - 1,
          wx + 1,
          wz - 1,
          wz + 1,
          camSpinePadM,
          camSpinesScratch,
        );
        camSpinesValid = true;
        camSpinesX = wx;
        camSpinesZ = wz;
        camSpinesOx = ox;
        camSpinesOz = oz;
        camSpinesRev = rev;
      }
      return mf.evaluateHeight(
        wx,
        wz,
        camSpinesScratch.length > 0 ? camSpinesScratch : undefined,
      );
    };

    let prevDistM = sim.getState().distanceM;

    for (let tick = 0; tick < maxTicks; tick++) {
      const pre = sim.getState();

      // Track available side spurs and outgoing fork sibling stage ranks
      if (
        pre.trailWindow.curr.fork.hasFork &&
        pre.trailWindow.nextLeft &&
        pre.trailWindow.nextRight
      ) {
        forkSiblingStageBySegId.set(pre.trailWindow.nextLeft.id, pre.trailWindow.nextRight.stageId);
        forkSiblingStageBySegId.set(pre.trailWindow.nextRight.id, pre.trailWindow.nextLeft.stageId);
      }
      if (!seenMainSegIds.has(pre.trailWindow.curr.id)) {
        seenMainSegIds.add(pre.trailWindow.curr.id);
        const spurs = pre.trailWindow.curr.sideSpurs;
        if (spurs) {
          for (let s = 0; s < spurs.length; s++) {
            seenAvailableSpurIds.add(spurs[s]!.id);
          }
        }
      }

      // Push current observation into persona delay ring buffer
      obsScratch.tick = pre.tickCount;
      obsScratch.segmentId = pre.surfaceSample.segmentId;
      obsScratch.s = pre.surfaceSample.s;
      obsScratch.x = pre.surfaceSample.x;
      obsScratch.halfWidth = pre.surfaceSample.halfWidth;
      obsScratch.posX = pre.currSkier.posX;
      obsScratch.posY = pre.currSkier.posY;
      obsScratch.posZ = pre.currSkier.posZ;
      obsScratch.headingRad = pre.currSkier.headingRad;
      obsScratch.speed = pre.currSkier.speed;
      obsScratch.tangentX = pre.surfaceSample.tangentX;
      obsScratch.tangentZ = pre.surfaceSample.tangentZ;
      obsScratch.grounded = pre.currSkier.grounded;
      obsScratch.inChasmZone = pre.surfaceSample.inChasmZone;
      obsScratch.inGoalStage = pre.campaign.inGoalStage;
      obsScratch.goldenGlowRemainingSec = pre.goldenGlowRemainingSec;
      obsScratch.carriedCount = pre.carriedCount;
      obsScratch.maxCarryCapacity = pre.maxCarryCapacity;

      const delayedObs = delayRing.push(obsScratch);
      computePersonaControl(
        profile,
        pre,
        delayedObs,
        forksTotal,
        botRng,
        steerScratch,
        intent,
        skierMaxSpeed,
      );

      const awaitingPushOff = pre.pushOff.ready && pre.pushOff.context === 'start';

      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);

      const post = sim.getState();
      if (
        !Number.isFinite(post.currSkier.posX) ||
        !Number.isFinite(post.currSkier.posY) ||
        !Number.isFinite(post.currSkier.posZ) ||
        !Number.isFinite(post.currSkier.velX) ||
        !Number.isFinite(post.currSkier.velY) ||
        !Number.isFinite(post.currSkier.velZ) ||
        !Number.isFinite(post.currSkier.speed) ||
        !Number.isFinite(post.currCamera.posX) ||
        !Number.isFinite(post.currCamera.posY) ||
        !Number.isFinite(post.currCamera.posZ) ||
        !Number.isFinite(post.currCamera.lookAtX) ||
        !Number.isFinite(post.currCamera.lookAtY) ||
        !Number.isFinite(post.currCamera.lookAtZ) ||
        !Number.isFinite(post.surfaceSample.groundY)
      ) {
        hasNonFinite = true;
        break;
      }

      // Segment classification (risky = intense stage OR genuinely entered side spur belly)
      const activeSeg = findSegmentById(post, post.surfaceSample.segmentId);
      if (!activeSeg.isSideSpur && !seenMainSegIds.has(activeSeg.id)) {
        seenMainSegIds.add(activeSeg.id);
        const spurs = activeSeg.sideSpurs;
        if (spurs) {
          for (let s = 0; s < spurs.length; s++) {
            seenAvailableSpurIds.add(spurs[s]!.id);
          }
        }
      }
      if (activeSeg.isSideSpur) {
        seenAvailableSpurIds.add(activeSeg.id);
        if (isInsideSpurBelly(activeSeg, post.surfaceSample.s)) {
          seenEnteredSpurIds.add(activeSeg.id);
        }
      }
      const stepIsRisky = isStateOnRiskySegment(post);
      if (!activeSeg.isGoalStage) {
        if (stepIsRisky) visitedRiskySegIds.add(activeSeg.id);
        else visitedSafeSegIds.add(activeSeg.id);
      }

      const deltaDist = Math.max(0, post.distanceM - prevDistM);
      prevDistM = post.distanceM;
      if (!post.campaign.inGoalStage) {
        if (stepIsRisky) riskyDist += deltaDist;
        else safeDist += deltaDist;
      }

      const inGoal = post.campaign.inGoalStage;
      const inAirlift = post.airlift.active || post.skierState === 'airlift';
      const inTransition = post.campaign.transition.active;
      const inWipeout = post.skierState === 'wipeout';
      const activeSkiingTick = !awaitingPushOff && !inGoal && !inAirlift && !inTransition;

      // Speed, airtime & ramp-launch tracking
      if (activeSkiingTick) {
        activeTickCount++;
        activeSpeedSum += post.currSkier.speed;
        speedSamples.push(post.currSkier.speed);
        if (!post.currSkier.grounded) {
          airborneTickCount++;
        }
        if (mode === 'campaign') {
          if (post.timeRemainingSec < minTimeRemainingSec) {
            minTimeRemainingSec = post.timeRemainingSec;
          }
          if (post.sunsetProgress > peakSunsetProgress) {
            peakSunsetProgress = post.sunsetProgress;
          }
        }
      }

      if (rampCooldownTicks > 0) rampCooldownTicks--;
      if (
        activeSkiingTick &&
        rampCooldownTicks === 0 &&
        prevGrounded &&
        !post.currSkier.grounded &&
        post.currSkier.velY > 1.5
      ) {
        const ramps = post.entities.ramps;
        for (let r = 0; r < ramps.count; r++) {
          const rx = ramps.posX[r]!;
          const rz = ramps.posZ[r]!;
          const hitR = Math.max(ramps.width[r]!, ramps.length[r]!) * 0.75 + 2.5;
          // Use post.prevSkier (shifted identically with currSkier across WORLD_REBASED)
          const dPrev = Math.hypot(post.prevSkier.posX - rx, post.prevSkier.posZ - rz);
          const dCurr = Math.hypot(post.currSkier.posX - rx, post.currSkier.posZ - rz);
          if (Math.min(dPrev, dCurr) <= hitR) {
            rampsHit++;
            rampCooldownTicks = 30;
            break;
          }
        }
      }
      prevGrounded = post.currSkier.grounded;

      // Stall detector (speed < 1.5 m/s outside goal/airlift/pushoff/wipeout)
      stallDetector.sample({
        speedMps: post.currSkier.speed,
        inGoalStage: inGoal,
        airliftActive: inAirlift,
        awaitingPushOff,
        wipeoutActive: inWipeout,
        dt: FIXED_DT,
      });

      // Camera pitch jerk & line-of-sight occlusion
      const camActive = !awaitingPushOff && !inAirlift && !inTransition;
      camMotion.sample(post.currCamera, FIXED_DT, camActive);
      if (camActive) {
        const occ = checkCameraLineOfSightOccluded({
          camX: post.currCamera.posX,
          camY: post.currCamera.posY,
          camZ: post.currCamera.posZ,
          targetX: post.currSkier.posX,
          targetY: post.currSkier.posY + 1.15,
          targetZ: post.currSkier.posZ,
          structures: post.entities.structures,
          evaluateTerrainHeight: evalTerrainHeight,
        });
        if (occ.occluded) {
          camOccludedTicks++;
          if (occ.reason === 'terrain') camOccludedTerrainTicks++;
          else if (occ.reason === 'structure') camOccludedStructureTicks++;
        }
      }

      // Check termination conditions
      if (mode === 'campaign') {
        if (runStatus.failureReason !== 'none') {
          break;
        }
        if (runStatus.completed) {
          // Coast through Finish Basin plaza (~20 m) so carried presents auto-deliver before stopping
          const ticksSinceGoal = post.tickCount - runStatus.goalReachedTick;
          const deliveredInPlaza =
            post.carriedCount === 0 && post.surfaceSample.s >= GOAL_FINISH_ARCH_S + 14;
          if (
            deliveredInPlaza ||
            ticksSinceGoal >= 150 ||
            post.surfaceSample.s >= 55
          ) {
            break;
          }
        }
      } else if (post.distanceM >= endlessTargetM) {
        runStatus.completed = true;
        break;
      }
    }

    if (!runStatus.completed && runStatus.failureReason === 'none') {
      runStatus.failureReason = 'max_ticks';
    }

    const finalState = sim.getState();
    const distanceM =
      mode === 'campaign'
        ? Math.max(finalState.campaign.levelDistanceM, finalState.distanceM)
        : finalState.distanceM;
    const elapsedSec =
      mode === 'campaign'
        ? finalState.campaign.levelElapsedSec > 0
          ? finalState.campaign.levelElapsedSec
          : finalState.elapsedSec
        : finalState.elapsedSec;
    const score = mode === 'campaign' ? finalState.campaign.levelScore : finalState.score;
    const maxScore = mode === 'campaign' ? finalState.campaign.levelMaxScore : 0;
    const scoreRatio = maxScore > 0 ? score / maxScore : 0;
    const deliveredTotal =
      mode === 'campaign' ? finalState.campaign.levelDelivered : finalState.deliveredTotal;
    const clockMarginSec =
      mode === 'campaign'
        ? runStatus.completed
          ? finalState.campaign.goalTimeRemainingSec
          : runStatus.failureReason === 'timeout'
            ? 0
            : finalState.timeRemainingSec
        : 0;
    const clockRemainingFrac =
      mode === 'campaign' && levelDef && levelDef.clockLimitSec > 0
        ? clamp(clockMarginSec / levelDef.clockLimitSec, 0, 1)
        : 0;
    if (mode === 'campaign' && runStatus.failureReason === 'timeout') {
      minTimeRemainingSec = 0;
      peakSunsetProgress = 1;
    }
    const starsEarned: ChapterStarCount =
      mode === 'campaign' && levelDef
        ? evaluateChapterStars(score, maxScore, levelDef.levelNumber, runStatus.completed)
        : 0;
    const stallSummary = stallDetector.getSummary();
    const camSummary = camMotion.getSnapshot();

    return {
      personaId: profile.id,
      mode,
      seed,
      levelNumber: levelDef?.levelNumber ?? null,
      levelName: levelDef?.name ?? null,
      skierId,
      completed: runStatus.completed,
      failureReason: runStatus.failureReason,
      hasNonFinite,
      wipeouts,
      stumbles,
      wipeoutsPerKm: distanceM > 1 ? wipeouts / (distanceM / 1000) : 0,
      distanceM,
      elapsedSec,
      clockMarginSec,
      clockRemainingFrac,
      minTimeRemainingSec,
      peakSunsetProgress,
      starsEarned,
      score,
      maxScore,
      scoreRatio,
      deliveredTotal,
      avgSpeedMps: activeTickCount > 0 ? activeSpeedSum / activeTickCount : 0,
      p95SpeedMps: computePercentile(speedSamples, 0.95),
      airtimeFrac: activeTickCount > 0 ? airborneTickCount / activeTickCount : 0,
      stallSec: stallSummary.stallSec,
      maxConsecutiveStallSec: stallSummary.maxConsecutiveStallSec,
      maxCamPitchJerkRadS2: camSummary.maxCamPitchJerkRadS2,
      camOccludedTicks,
      camOccludedTerrainTicks,
      camOccludedStructureTicks,
      forksTotal,
      forksSafe,
      forksIntense,
      forksRelativeHard,
      spursAvailable: seenAvailableSpurIds.size,
      spursEntered: seenEnteredSpurIds.size,
      highTierGiftsCollected,
      slalomGatesPassed,
      rampsHit,
      presentsDroppedFromWipeouts,
      riskySegments: {
        distanceM: riskyDist,
        pickupPoints: riskyPickupPts,
        wipeouts: riskyWipes,
        presentsDropped: riskyDrops,
        segmentsVisited: visitedRiskySegIds.size,
      },
      safeSegments: {
        distanceM: safeDist,
        pickupPoints: safePickupPts,
        wipeouts: safeWipes,
        presentsDropped: safeDrops,
        segmentsVisited: visitedSafeSegIds.size,
      },
    };
  } finally {
    sim.dispose();
  }
}

export interface PlaytestSuiteOptions {
  readonly mode: 'campaign' | 'endless' | 'both';
  readonly levels?: readonly number[];
  readonly seeds: number;
  readonly baseSeed?: number;
  readonly personas?: readonly PersonaId[];
  readonly endlessKm?: number;
  readonly skierId?: string;
  readonly physicsRuntime?: JoltRuntime;
  readonly flagThresholds?: PlaytestFlagThresholds;
}

export interface PlaytestSuiteReport {
  readonly config: {
    readonly mode: 'campaign' | 'endless' | 'both';
    readonly levels: readonly number[];
    readonly seeds: readonly number[];
    readonly personas: readonly PersonaId[];
    readonly endlessKm: number;
    readonly stageOrder: readonly string[];
  };
  readonly runs: readonly PlaytestRunMetrics[];
  readonly chapterSummary: readonly ChapterPersonaSummaryRow[];
  readonly endlessSummary: readonly PersonaAggregateStats[];
  readonly skillSeparation: SkillSeparationReport;
  readonly riskVsSafeEv: RiskVsSafeEvReport;
  readonly flags: readonly PlaytestDiagnosticFlag[];
  readonly joltMemoryDeltaBytes: number | null;
  readonly joltActiveWorldSlotsAfter: number | null;
  readonly wallTimeMs: number;
}

export function getAvailableCampaignLevelNumbers(): readonly number[] {
  return CAMPAIGN_LEVELS.map((lvl) => lvl.levelNumber);
}

export function runPlaytestSuite(options: PlaytestSuiteOptions): PlaytestSuiteReport {
  const startMs = Date.now();
  const personas: readonly PersonaId[] =
    options.personas && options.personas.length > 0 ? options.personas : PERSONA_ORDER;
  const levels: readonly number[] =
    options.mode === 'endless'
      ? []
      : options.levels && options.levels.length > 0
        ? options.levels
        : getAvailableCampaignLevelNumbers();

  for (const lvl of levels) {
    if (!getCampaignLevelDef(lvl)) {
      throw new Error(
        `Unknown campaign level ${lvl} (available: 1..${CAMPAIGN_LEVELS.length})`,
      );
    }
  }

  const seedCount = Math.max(1, Math.trunc(options.seeds));
  const baseSeed = options.baseSeed ?? DEFAULT_BASE_SEED;
  const seeds = Array.from({ length: seedCount }, (_, idx) =>
    derivePlaytestSeed(idx, baseSeed),
  );
  const endlessKm = Math.max(0.1, options.endlessKm ?? 3.0);

  const runtime = options.physicsRuntime ?? resolveDefaultPhysicsRuntime() ?? undefined;
  const freeBefore = runtime ? runtime.getFreeMemory() : null;

  const runs: PlaytestRunMetrics[] = [];

  if (options.mode === 'campaign' || options.mode === 'both') {
    for (const levelNumber of levels) {
      for (const personaId of personas) {
        for (const seed of seeds) {
          runs.push(
            runPlaytestEpisode({
              personaId,
              mode: 'campaign',
              seed,
              levelNumber,
              skierId: options.skierId,
              physicsRuntime: runtime,
            }),
          );
        }
      }
    }
  }

  if (options.mode === 'endless' || options.mode === 'both') {
    for (const personaId of personas) {
      for (const seed of seeds) {
        runs.push(
          runPlaytestEpisode({
            personaId,
            mode: 'endless',
            seed,
            endlessKm,
            skierId: options.skierId,
            physicsRuntime: runtime,
          }),
        );
      }
    }
  }

  const freeAfter = runtime ? runtime.getFreeMemory() : null;
  const joltMemoryDeltaBytes =
    freeBefore !== null && freeAfter !== null ? freeBefore - freeAfter : null;
  const joltActiveWorldSlotsAfter = runtime ? runtime.getActiveWorldSlotCount() : null;

  // Build chapter x persona summary rows
  const chapterSummary: ChapterPersonaSummaryRow[] = [];
  for (const lvl of levels) {
    const def = getCampaignLevelDef(lvl)!;
    for (const personaId of personas) {
      const subset = runs.filter(
        (r) =>
          r.mode === 'campaign' && r.levelNumber === lvl && r.personaId === personaId,
      );
      if (subset.length > 0) {
        chapterSummary.push({
          levelNumber: def.levelNumber,
          levelName: def.name,
          ...aggregatePersonaRuns(personaId, subset),
        });
      }
    }
  }

  // Build endless persona summary rows
  const endlessSummary: PersonaAggregateStats[] = [];
  if (options.mode === 'endless' || options.mode === 'both') {
    for (const personaId of personas) {
      const subset = runs.filter(
        (r) => r.mode === 'endless' && r.personaId === personaId,
      );
      if (subset.length > 0) {
        endlessSummary.push(aggregatePersonaRuns(personaId, subset));
      }
    }
  }

  const skillSeparation = evaluateSkillSeparation(runs);
  const riskVsSafeEv = evaluateRiskVsSafeEv(runs);
  const flags = detectPlaytestFlags(
    runs,
    skillSeparation,
    options.flagThresholds ?? DEFAULT_PLAYTEST_FLAG_THRESHOLDS,
  );

  return {
    config: {
      mode: options.mode,
      levels,
      seeds,
      personas,
      endlessKm,
      stageOrder: [...STAGE_ORDER],
    },
    runs,
    chapterSummary,
    endlessSummary,
    skillSeparation,
    riskVsSafeEv,
    flags,
    joltMemoryDeltaBytes,
    joltActiveWorldSlotsAfter,
    wallTimeMs: Date.now() - startMs,
  };
}
