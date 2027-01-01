import {
  clamp,
  clampFinite,
  finiteOr,
  lerp,
  nonNegativeFiniteOr,
  positiveFiniteOr,
  smoothstep,
} from '../core/math';

/**
 * Controls Sunset mode's daylight budget and elapsed-time acceleration.
 *
 * The clock begins at `initialClockSec` (capped at `maxClockSec`) and drains at
 * `baseDrainRate * (1 + elapsedSec / doubleRateElapsedSec)` sunset-seconds per real second:
 * - At 0:00 elapsed: 1.0x speed
 * - At 1:00 elapsed: 1.5x speed
 * - At 2:00 elapsed (`doubleRateElapsedSec`): 2.0x speed
 * - Capped at `maxDrainRate` (4.0x by 6:00)
 *
 * Physics `dt`, animation timers, and `Golden Glow` duration stay in real time.
 */
export interface SunsetClockTuning {
  /** Starting sunset daylight budget in sunset-seconds at the beginning of a run. */
  readonly initialClockSec: number;
  /** Maximum sunset daylight cap (sunset-seconds) when delivery time bonuses are awarded. */
  readonly maxClockSec: number;
  /** Initial clock drain multiplier at run start (`elapsedSec = 0`). */
  readonly baseDrainRate: number;
  /** Active run seconds until clock drain reaches `2 * baseDrainRate`. Set `<= 0` or `Infinity` for constant rate. */
  readonly doubleRateElapsedSec: number;
  /** Upper bound on the clock drain multiplier so late runs stay legible. Set `Infinity` to uncap. */
  readonly maxDrainRate: number;
}

export const SUNSET_CLOCK_TUNING: SunsetClockTuning = {
  initialClockSec: 75,
  maxClockSec: 90,
  baseDrainRate: 1.0,
  doubleRateElapsedSec: 120,
  maxDrainRate: 4.0,
};

/**
 * Tuning for the slalom-gate Golden Glow bonus window.
 */
export interface GoldenGlowTuning {
  /** Real-time duration (seconds) granted or refreshed when skiing through a slalom gate. */
  readonly durationSec: number;
  /** Point multiplier locked onto gifts collected while Golden Glow is active (time bonus stays 1x). */
  readonly pointMultiplier: number;
}

export const GOLDEN_GLOW_TUNING: GoldenGlowTuning = {
  durationSec: 6.0,
  pointMultiplier: 2,
};

/**
 * Weight scale multipliers indexed by present tier order:
 * `[gift_common, gift_uncommon, gift_classic, gift_rare, gift_deluxe]`.
 */
export type PresentTierWeightScale = readonly [
  common: number,
  uncommon: number,
  classic: number,
  rare: number,
  deluxe: number,
];

/**
 * Declarative opportunity-based reward tuning for harder vs. easier fork branches.
 * Controls blue 2x slalom gate frequency, micro-setpiece gate frequency, crimson 3x
 * gates exclusive to harder branches, per-tier present weight shifts, selective
 * centerpiece promotions, crevasse treasure, and side-spur loot scaling.
 */
export interface ForkRewardTuning {
  /** Mid-trail slalom gate chance multiplier on easier fork branches. */
  readonly easyBranchSlalomGateChanceMult: number;
  /** Mid-trail slalom gate chance multiplier on neutral/entry segments. */
  readonly neutralBranchSlalomGateChanceMult: number;
  /** Mid-trail slalom gate chance multiplier on harder fork branches. */
  readonly hardBranchSlalomGateChanceMult: number;
  /** Probability [0, 1] that a micro-setpiece gate spawns on easier fork branches. */
  readonly easyBranchSetpieceGateChance: number;
  /** Probability [0, 1] that a micro-setpiece gate spawns on neutral/entry segments. */
  readonly neutralBranchSetpieceGateChance: number;
  /** Probability [0, 1] that a micro-setpiece gate spawns on harder fork branches. */
  readonly hardBranchSetpieceGateChance: number;
  /** Probability [0, 1] that a scoring gate on a harder branch upgrades to a crimson 3x gate. */
  readonly hardBranchTripleGateChance: number;
  /** Golden Glow point multiplier granted by crimson harder-branch gates (default 3). */
  readonly hardBranchTripleGateMultiplier: number;
  /** Present tier weight multipliers applied on easier fork branches. */
  readonly easyBranchPresentWeightScale: PresentTierWeightScale;
  /** Present tier weight multipliers applied on harder fork branches. */
  readonly hardBranchPresentWeightScale: PresentTierWeightScale;
  /** Selective tier shift (+0..+2) for risky/edge/setpiece/aerial/crevasse presents on harder branches. */
  readonly hardBranchSelectiveTierShift: number;
  /** Spawn a centerpiece rare/royal treasure gift on harder-branch crevasse crossings. */
  readonly crevasseTreasureEnabled: boolean;
  /** Boost side-spur weave gift quality on harder branches vs. easier branches. */
  readonly hardBranchSideSpurBoost: boolean;
}

export const FORK_REWARD_TUNING: ForkRewardTuning = {
  easyBranchSlalomGateChanceMult: 0.45,
  neutralBranchSlalomGateChanceMult: 0.75,
  hardBranchSlalomGateChanceMult: 1.25,
  easyBranchSetpieceGateChance: 0.25,
  neutralBranchSetpieceGateChance: 0.55,
  hardBranchSetpieceGateChance: 0.90,
  hardBranchTripleGateChance: 0.75,
  hardBranchTripleGateMultiplier: 3,
  easyBranchPresentWeightScale: [1.45, 1.12, 0.62, 0.35, 0.20],
  hardBranchPresentWeightScale: [0.82, 1.04, 1.30, 1.18, 1.05],
  hardBranchSelectiveTierShift: 0,
  crevasseTreasureEnabled: false,
  hardBranchSideSpurBoost: true,
};

/**
 * Inclusive `[min, max]` present count bounds for a single fork role.
 */
export interface RolePresentRange {
  readonly min: number;
  readonly max: number;
}

/**
 * Per-delivery-interval, per-side-spur, and upfront fork point budget tuning
 * preventing barren 0-gift runs, bag overflows, and wide per-fork value swings.
 */
export interface PresentIntervalBudgetTuning {
  /** Main-trail present count bounds per full drop-off interval (~185 m), keyed by fork role. */
  readonly mainByRole: Readonly<Record<'easier' | 'neutral' | 'harder', RolePresentRange>>;
  /** Side-spur total present count bounds (zero drop-offs inside), keyed by fork role. */
  readonly sideSpurByRole: Readonly<Record<'easier' | 'neutral' | 'harder', RolePresentRange>>;
  /** Reference arc-length of one full drop-off interval (m) used to scale partial head/tail spans. */
  readonly referenceIntervalM: number;
  /** Minimum usable span length (m) required before enforcing >= 1 present on a partial head/tail span. */
  readonly minPartialSpanM: number;
  /** Baseline maxDoublePresentPoints density (pts/km) for an easier fork branch (~1,050 pts / 550 m). */
  readonly easyBaselineMaxPtsPerKm: number;
  /** Upfront neutral-segment multiplier relative to easyBaselineMaxPtsPerKm (~1,525 pts / 550 m). */
  readonly neutralBudgetMultiplier: number;
  /** Inset upfront hard/easy target ratio range [min, max] keeping realized ratio in ~[2.0, 2.6]. */
  readonly hardOverEasyRatioRange: readonly [number, number];
}

export const PRESENT_INTERVAL_BUDGET_TUNING: PresentIntervalBudgetTuning = {
  mainByRole: {
    easier: { min: 2, max: 3 },
    neutral: { min: 2, max: 4 },
    harder: { min: 3, max: 5 },
  },
  sideSpurByRole: {
    easier: { min: 5, max: 6 },
    neutral: { min: 6, max: 8 },
    harder: { min: 7, max: 9 },
  },
  referenceIntervalM: 185,
  minPartialSpanM: 26,
  easyBaselineMaxPtsPerKm: 2200,
  neutralBudgetMultiplier: 1.35,
  hardOverEasyRatioRange: [2.15, 2.48],
};

/**
 * Tuning for Mountain Tailwind Ribbon speed patches (folk wind-swirl boost lanes).
 */
export interface SpeedPatchTuning {
  /** Forward downhill acceleration (m/s^2) applied while aligned inside a tailwind ribbon. */
  readonly accelMps2: number;
  /** Additional top-speed ceiling (m/s) granted while boosted. */
  readonly maxSpeedBonusMps: number;
  /** Linger duration (seconds) after leaving a tailwind ribbon before boost fades out. */
  readonly lingerDurationSec: number;
  /** Drag multiplier while boosted (in [0.1, 1.0]; lower = smoother tailwind glide). */
  readonly dragScaleWhileBoosted: number;
  /** Steepest downhill pitch (deg) for open-trail ribbons (full weight <= max-5 deg, 0 above). */
  readonly openTrailMaxPitchDeg: number;
}

export const SPEED_PATCH_TUNING: SpeedPatchTuning = {
  accelMps2: 14.0,
  maxSpeedBonusMps: 5.5,
  lingerDurationSec: 1.25,
  dragScaleWhileBoosted: 0.65,
  openTrailMaxPitchDeg: 21.5,
};

const OPEN_TRAIL_SLOPE_FADE_SPAN_DEG = 5.0;

/**
 * Computes open-trail slope suitability weight in [0, 1]:
 * full weight (`1.0`) at `pitchDeg <= maxPitchDeg - 5.0` (default `16.5 deg`),
 * smooth linear fade across `(maxPitchDeg - 5.0)..maxPitchDeg`, and `0` above `maxPitchDeg`.
 */
export function computeOpenTrailSlopeWeight(
  pitchDeg: number,
  maxPitchDeg: number = SPEED_PATCH_TUNING.openTrailMaxPitchDeg,
): number {
  if (!Number.isFinite(pitchDeg)) return 0;
  const safeMax = clampFinite(maxPitchDeg, 5.0, 45.0, SPEED_PATCH_TUNING.openTrailMaxPitchDeg);
  const fullWeightPitch = safeMax - OPEN_TRAIL_SLOPE_FADE_SPAN_DEG;
  if (pitchDeg <= fullWeightPitch) return 1;
  if (pitchDeg >= safeMax) return 0;
  return (safeMax - pitchDeg) / OPEN_TRAIL_SLOPE_FADE_SPAN_DEG;
}

/**
 * Distance-driven summit-to-valley progression curves used when `progressiveDifficulty` is enabled.
 */
export interface ProgressiveDifficultyTuning {
  /** Extra piste half-width (meters) added at 0 m that narrows smoothly toward `0`. */
  readonly openingExtraHalfWidthM: number;
  /** Downhill distance (meters) over which `openingExtraHalfWidthM` eases down to `0`. */
  readonly widthRampDistanceM: number;
  /** Slope pitch multiplier at 0 m (`< 1` keeps opening runs gentler before easing to `1.0`). */
  readonly openingPitchScale: number;
  /** Downhill distance (meters) over which slope pitch reaches `1.0`x stage steepness. */
  readonly pitchRampDistanceM: number;
  /** Static obstacle spacing multiplier at 0 m (`> 1` makes the opening meadow sparser). */
  readonly openingObstacleSpacingScale: number;
  /** Downhill distance (meters) over which obstacle spacing tightens linearly to `1.0`x. */
  readonly obstacleRampDistanceM: number;
  /** Minimum cumulative run distance (meters) before each stage ID can appear at a fork. */
  readonly stageUnlockDistanceM: Readonly<Record<string, number>>;
}

export const PROGRESSIVE_DIFFICULTY_TUNING: ProgressiveDifficultyTuning = {
  openingExtraHalfWidthM: 7.5,
  widthRampDistanceM: 12500,
  openingPitchScale: 0.78,
  pitchRampDistanceM: 10000,
  openingObstacleSpacingScale: 1.65,
  obstacleRampDistanceM: 13000,
  stageUnlockDistanceM: {
    'powder-bowl': 0,
    'sunny-blue': 0,
    'granite-gorge': 2500,
    'icy-black': 6500,
    'blizzard-ridge': 10500,
  },
};

/**
 * Crash recovery speeds, off-piste rescue thresholds, and helicopter airlift phase timings.
 */
export interface RecoveryAndRescueTuning {
  /** Brief post-stumble invulnerability grace period (real seconds). */
  readonly stumbleInvulnerableSec: number;
  /** Wipeout tumble duration multiplier for `stumbleGuard` couriers (e.g. Badger). */
  readonly stumbleGuardWipeoutRecoveryScale: number;
  /** Meters beyond the piste edge where slowing/walking triggers delayed helicopter rescue. */
  readonly offPisteSoftRescueM: number;
  /** Real seconds spent stalled beyond `offPisteSoftRescueM` before airlift triggers. */
  readonly offPisteStallDelaySec: number;
  /** Meters beyond the piste edge that immediately triggers off-piste helicopter rescue. */
  readonly offPisteHardRescueM: number;
  /** Meters beyond the piste edge after a wipeout tumble that escalates local recovery to airlift. */
  readonly wipeoutOffPisteRescueM: number;
  /** Initial tumble seconds while the distress flare burns before helicopter hoist. */
  readonly airliftTumbleSec: number;
  /** Duration (seconds) to hoist the skier up to cruise height. */
  readonly airliftHoistSec: number;
  /** Duration (seconds) of the helicopter flight back to the safe trail spine. */
  readonly airliftTransitSec: number;
  /** Duration (seconds) to lower the skier onto the groomed trail. */
  readonly airliftDropoffSec: number;
  /** Initial downhill launch speed (m/s) when starting or resetting a run. */
  readonly initialRunSpeedMps: number;
  /** Forward speed (m/s) restored after standing up from a local wipeout. */
  readonly localRecoverSpeedMps: number;
  /** Forward speed (m/s) restored when dropped off by the rescue helicopter. */
  readonly airliftRecoverSpeedMps: number;
  /** Drop (m) below `macroY` inside a chasm zone that triggers early momentum canyon ragdoll. */
  readonly chasmEarlyWipeoutDropM: number;
  /** Steep off-piste rock slope angle (deg) where sustained slipping triggers `steep_rock_fall`. */
  readonly steepRockFallSlopeDeg: number;
  /** Sustained slip grace seconds on steep off-piste rock before `steep_rock_fall` triggers. */
  readonly steepRockSlipDelaySec: number;
  /** Fraction ([0, 1]) of 3D velocity preserved into canyon / steep-rock wipeout tumbles. */
  readonly canyonFallSpeedRetention: number;
  /** Tumble duration (seconds) before helicopter hoist begins on canyon / steep-rock falls. */
  readonly canyonFallTumbleSec: number;
}

export const RECOVERY_AND_RESCUE_TUNING: RecoveryAndRescueTuning = {
  stumbleInvulnerableSec: 0.55,
  stumbleGuardWipeoutRecoveryScale: 0.85,
  offPisteSoftRescueM: 20,
  offPisteStallDelaySec: 0.75,
  offPisteHardRescueM: 30,
  wipeoutOffPisteRescueM: 20,
  airliftTumbleSec: 0.5,
  airliftHoistSec: 0.25,
  airliftTransitSec: 0.72,
  airliftDropoffSec: 0.28,
  initialRunSpeedMps: 14.0,
  localRecoverSpeedMps: 10.0,
  airliftRecoverSpeedMps: 11.0,
  chasmEarlyWipeoutDropM: 4.5,
  steepRockFallSlopeDeg: 46,
  steepRockSlipDelaySec: 0.22,
  canyonFallSpeedRetention: 0.75,
  canyonFallTumbleSec: 0.85,
};

/**
 * Core feel and forgivingness knobs for skiing gravity, turning, braking, and impact thresholds.
 * Low-level solver/numerical tolerances remain inside `skiPhysics.ts` and `joltContactSolver.ts`.
 */
export interface SkiFeelTuning {
  /** Downhill and ballistic gravity acceleration (m/s^2), shared with aerial gift arc generation. */
  readonly gravityMps2: number;
  /** Baseline carving yaw rate (rad/s) before surface turn and airborne multipliers. */
  readonly baseTurnRateRadPerSec: number;
  /** Baseline packed-snow clean-carve lateral acceleration ceiling (m/s^2) before breakaway drift. */
  readonly carveGripAccelMps2: number;
  /** Fraction ([0, 0.95]) of clean-carve grip released at full snowplow brake for hockey-stop drifts. */
  readonly brakeDriftFactor: number;
  /** Full-wedge snowplow deceleration (m/s^2). */
  readonly brakeDecelMps2: number;
  /** Minimum downhill speed (m/s) preserved while snowplow braking so braking never halts mid-run. */
  readonly brakeFloorSpeedMps: number;
  /** Normal impact speed (m/s) against >52 deg cliffs/walls that causes a stumble. */
  readonly wallScrapeSpeedMps: number;
  /** Normal impact speed (m/s) against >52 deg cliffs/walls that causes a full wipeout. */
  readonly wallCrashSpeedMps: number;
  /** Soft-snow landing normal impact speed (m/s) that causes a stumble. */
  readonly landingPisteStumbleMps: number;
  /** Soft-snow landing normal impact speed (m/s) that causes a full wipeout. */
  readonly landingPisteWipeoutMps: number;
  /** Hard-surface/rock landing normal impact speed (m/s) that causes a stumble. */
  readonly landingHardStumbleMps: number;
  /** Hard-surface/rock landing normal impact speed (m/s) that causes a full wipeout. */
  readonly landingHardWipeoutMps: number;
  /** Dynamic max climbable slope angle (deg) on groomed snow at full carving speed. */
  readonly snowWallMaxSlopeDeg: number;
  /** Speed (m/s) where groomed-snow dynamic slope support begins ramping above 52 deg. */
  readonly snowWallMinSpeedMps: number;
  /** Speed (m/s) where groomed-snow dynamic slope support reaches `snowWallMaxSlopeDeg`. */
  readonly snowWallFullSpeedMps: number;
  /** Strict max climbable slope angle (deg) on rock surfaces (never boosted by speed). */
  readonly rockMaxSlopeDeg: number;
  /** Minimum `uphillCarveScale` preserved when carving diagonally up a steep groomed snow wall at speed. */
  readonly snowWallCarveFloor: number;
  /** Rate (rad/s) at which heading passively aligns downhill toward velocity on banked groomed snow walls. */
  readonly bankFlowAlignRatePerSec: number;
  /** Fractional yaw turn-rate bonus applied on banked groomed snow walls (`0` on flat snow). */
  readonly bankTurnRateBoost: number;
  /** Maximum forward acceleration (m/s^2) a skier can apply with their poles when below minSpeed. */
  readonly poleMaxAccelMps2: number;
}

export const SKI_FEEL_TUNING: SkiFeelTuning = {
  gravityMps2: 22.0,
  baseTurnRateRadPerSec: 3.10,
  carveGripAccelMps2: 78.0,
  brakeDriftFactor: 0.65,
  brakeDecelMps2: 27.0,
  brakeFloorSpeedMps: 4.5,
  wallScrapeSpeedMps: 13.0,
  wallCrashSpeedMps: 20.0,
  landingPisteStumbleMps: 27.0,
  landingPisteWipeoutMps: 36.0,
  landingHardStumbleMps: 16.0,
  landingHardWipeoutMps: 24.0,
  snowWallMaxSlopeDeg: 70,
  snowWallMinSpeedMps: 10.0,
  snowWallFullSpeedMps: 17.0,
  rockMaxSlopeDeg: 42,
  snowWallCarveFloor: 0.65,
  bankFlowAlignRatePerSec: 1.8,
  bankTurnRateBoost: 0.22,
  poleMaxAccelMps2: 4.5,
};

/**
 * Cross-cutting gameplay tuning configuration injected into `SkiSimulation`.
 * Individual character/present/hazard/stage parameters intentionally stay on their content defs.
 */
export interface GameplayTuning {
  readonly sunsetClock: SunsetClockTuning;
  readonly goldenGlow: GoldenGlowTuning;
  readonly forkReward: ForkRewardTuning;
  readonly speedPatch: SpeedPatchTuning;
  readonly progressiveDifficulty: ProgressiveDifficultyTuning;
  readonly recoveryAndRescue: RecoveryAndRescueTuning;
  readonly skiFeel: SkiFeelTuning;
}

export interface PartialGameplayTuning {
  readonly sunsetClock?: Partial<SunsetClockTuning>;
  readonly goldenGlow?: Partial<GoldenGlowTuning>;
  readonly forkReward?: Partial<ForkRewardTuning>;
  readonly speedPatch?: Partial<SpeedPatchTuning>;
  readonly progressiveDifficulty?: Partial<ProgressiveDifficultyTuning>;
  readonly recoveryAndRescue?: Partial<RecoveryAndRescueTuning>;
  readonly skiFeel?: Partial<SkiFeelTuning>;
}

export const DEFAULT_GAMEPLAY_TUNING: GameplayTuning = {
  sunsetClock: SUNSET_CLOCK_TUNING,
  goldenGlow: GOLDEN_GLOW_TUNING,
  forkReward: FORK_REWARD_TUNING,
  speedPatch: SPEED_PATCH_TUNING,
  progressiveDifficulty: PROGRESSIVE_DIFFICULTY_TUNING,
  recoveryAndRescue: RECOVERY_AND_RESCUE_TUNING,
  skiFeel: SKI_FEEL_TUNING,
};

function sanitizeDoubleRateElapsedSec(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (value === Infinity) return Infinity;
  if (Number.isFinite(value) && value >= 0) return value;
  return fallback;
}

function sanitizeMaxDrainRate(
  value: number | undefined,
  baseRate: number,
  fallback: number,
): number {
  if (value === undefined) return Math.max(baseRate, fallback);
  if (value === Infinity) return Infinity;
  if (Number.isFinite(value)) return Math.max(baseRate, value);
  return Math.max(baseRate, fallback);
}

/**
 * Computes the active Sunset clock drain multiplier at `elapsedSec` active play seconds.
 * Scales linearly from `baseDrainRate` at `0s` to `2 * baseDrainRate` at `doubleRateElapsedSec`,
 * clamped to `maxDrainRate` when finite.
 */
export function computeSunsetClockDrainRate(
  elapsedSec: number,
  tuning: SunsetClockTuning = SUNSET_CLOCK_TUNING,
): number {
  const baseRate = positiveFiniteOr(tuning.baseDrainRate, SUNSET_CLOCK_TUNING.baseDrainRate);
  const safeElapsed = nonNegativeFiniteOr(elapsedSec, 0);
  const doubleSec = tuning.doubleRateElapsedSec;
  if (doubleSec === Infinity || !Number.isFinite(doubleSec) || doubleSec <= 0) {
    return baseRate;
  }
  const rawRate = baseRate * (1 + safeElapsed / doubleSec);
  if (tuning.maxDrainRate === Infinity) {
    return rawRate;
  }
  const cap = Math.max(baseRate, finiteOr(tuning.maxDrainRate, SUNSET_CLOCK_TUNING.maxDrainRate));
  return Math.min(rawRate, cap);
}

/**
 * Returns extra piste half-width (meters) granted early in progressive runs before tapering to `0`.
 */
export function computeProgressiveExtraHalfWidthM(
  distanceM: number,
  progressiveDifficulty: boolean,
  tuning: ProgressiveDifficultyTuning = PROGRESSIVE_DIFFICULTY_TUNING,
): number {
  if (!progressiveDifficulty) return 0;
  const safeDist = Number.isFinite(distanceM) ? Math.max(0, distanceM) : 0;
  const extraHw = nonNegativeFiniteOr(
    tuning.openingExtraHalfWidthM,
    PROGRESSIVE_DIFFICULTY_TUNING.openingExtraHalfWidthM,
  );
  const rampDist = positiveFiniteOr(
    tuning.widthRampDistanceM,
    PROGRESSIVE_DIFFICULTY_TUNING.widthRampDistanceM,
  );
  return lerp(extraHw, 0, smoothstep(0, rampDist, safeDist));
}

/**
 * Returns the distance-scaled slope pitch multiplier (`openingPitchScale` -> `1.0`) for a segment start.
 */
export function computeProgressivePitchScale(
  distanceM: number,
  progressiveDifficulty: boolean,
  tuning: ProgressiveDifficultyTuning = PROGRESSIVE_DIFFICULTY_TUNING,
): number {
  if (!progressiveDifficulty) return 1.0;
  const safeDist = Number.isFinite(distanceM) ? Math.max(0, distanceM) : 0;
  const openingPitch = clamp(
    positiveFiniteOr(tuning.openingPitchScale, PROGRESSIVE_DIFFICULTY_TUNING.openingPitchScale),
    0.1,
    2.0,
  );
  const rampDist = positiveFiniteOr(
    tuning.pitchRampDistanceM,
    PROGRESSIVE_DIFFICULTY_TUNING.pitchRampDistanceM,
  );
  return lerp(openingPitch, 1.0, smoothstep(0, rampDist, safeDist));
}

/**
 * Returns the distance-scaled obstacle spacing multiplier (`openingObstacleSpacingScale` -> `1.0`).
 */
export function computeProgressiveObstacleSpacingScale(
  distanceM: number,
  progressiveDifficulty: boolean,
  tuning: ProgressiveDifficultyTuning = PROGRESSIVE_DIFFICULTY_TUNING,
): number {
  if (!progressiveDifficulty) return 1.0;
  const safeDist = Number.isFinite(distanceM) ? Math.max(0, distanceM) : 0;
  const openingSpacing = clamp(
    positiveFiniteOr(
      tuning.openingObstacleSpacingScale,
      PROGRESSIVE_DIFFICULTY_TUNING.openingObstacleSpacingScale,
    ),
    0.2,
    5.0,
  );
  const rampDist = positiveFiniteOr(
    tuning.obstacleRampDistanceM,
    PROGRESSIVE_DIFFICULTY_TUNING.obstacleRampDistanceM,
  );
  return lerp(openingSpacing, 1.0, clamp(safeDist / rampDist, 0, 1));
}

/**
 * Looks up the minimum cumulative distance (meters) before a fork can offer `stageId`.
 */
export function getProgressiveStageUnlockDistanceM(
  stageId: string,
  tuning: ProgressiveDifficultyTuning = PROGRESSIVE_DIFFICULTY_TUNING,
): number {
  const val = tuning.stageUnlockDistanceM[stageId];
  return val !== undefined && Number.isFinite(val) ? Math.max(0, val) : 0;
}

/**
 * Merges optional partial tuning overrides onto `DEFAULT_GAMEPLAY_TUNING` with full bounds sanitization.
 */
export function resolveGameplayTuning(overrides?: PartialGameplayTuning): GameplayTuning {
  if (!overrides) {
    return DEFAULT_GAMEPLAY_TUNING;
  }

  const sc = overrides.sunsetClock;
  const maxClockSec = Math.max(20, finiteOr(sc?.maxClockSec, SUNSET_CLOCK_TUNING.maxClockSec));
  const initialClockSec = clamp(
    finiteOr(sc?.initialClockSec, SUNSET_CLOCK_TUNING.initialClockSec),
    5,
    maxClockSec,
  );
  const baseDrainRate = positiveFiniteOr(sc?.baseDrainRate, SUNSET_CLOCK_TUNING.baseDrainRate);
  const sunsetClock: SunsetClockTuning = {
    initialClockSec,
    maxClockSec,
    baseDrainRate,
    doubleRateElapsedSec: sanitizeDoubleRateElapsedSec(
      sc?.doubleRateElapsedSec,
      SUNSET_CLOCK_TUNING.doubleRateElapsedSec,
    ),
    maxDrainRate: sanitizeMaxDrainRate(
      sc?.maxDrainRate,
      baseDrainRate,
      SUNSET_CLOCK_TUNING.maxDrainRate,
    ),
  };

  const gg = overrides.goldenGlow;
  const goldenGlow: GoldenGlowTuning = {
    durationSec: positiveFiniteOr(gg?.durationSec, GOLDEN_GLOW_TUNING.durationSec),
    pointMultiplier: positiveFiniteOr(gg?.pointMultiplier, GOLDEN_GLOW_TUNING.pointMultiplier),
  };

  const fr = overrides.forkReward;
  const sanitizeTierScale = (
    input: PresentTierWeightScale | undefined,
    fallback: PresentTierWeightScale,
  ): PresentTierWeightScale =>
    input
      ? [
          clampFinite(input[0], 0, 5, fallback[0]),
          clampFinite(input[1], 0, 5, fallback[1]),
          clampFinite(input[2], 0, 5, fallback[2]),
          clampFinite(input[3], 0, 5, fallback[3]),
          clampFinite(input[4], 0, 5, fallback[4]),
        ]
      : fallback;
  const forkReward: ForkRewardTuning = {
    easyBranchSlalomGateChanceMult: clampFinite(
      fr?.easyBranchSlalomGateChanceMult,
      0,
      2.5,
      FORK_REWARD_TUNING.easyBranchSlalomGateChanceMult,
    ),
    neutralBranchSlalomGateChanceMult: clampFinite(
      fr?.neutralBranchSlalomGateChanceMult,
      0,
      2.5,
      FORK_REWARD_TUNING.neutralBranchSlalomGateChanceMult,
    ),
    hardBranchSlalomGateChanceMult: clampFinite(
      fr?.hardBranchSlalomGateChanceMult,
      0,
      3.0,
      FORK_REWARD_TUNING.hardBranchSlalomGateChanceMult,
    ),
    easyBranchSetpieceGateChance: clampFinite(
      fr?.easyBranchSetpieceGateChance,
      0,
      1,
      FORK_REWARD_TUNING.easyBranchSetpieceGateChance,
    ),
    neutralBranchSetpieceGateChance: clampFinite(
      fr?.neutralBranchSetpieceGateChance,
      0,
      1,
      FORK_REWARD_TUNING.neutralBranchSetpieceGateChance,
    ),
    hardBranchSetpieceGateChance: clampFinite(
      fr?.hardBranchSetpieceGateChance,
      0,
      1,
      FORK_REWARD_TUNING.hardBranchSetpieceGateChance,
    ),
    hardBranchTripleGateChance: clampFinite(
      fr?.hardBranchTripleGateChance,
      0,
      1,
      FORK_REWARD_TUNING.hardBranchTripleGateChance,
    ),
    hardBranchTripleGateMultiplier: clampFinite(
      fr?.hardBranchTripleGateMultiplier,
      1,
      5,
      FORK_REWARD_TUNING.hardBranchTripleGateMultiplier,
    ),
    easyBranchPresentWeightScale: sanitizeTierScale(
      fr?.easyBranchPresentWeightScale,
      FORK_REWARD_TUNING.easyBranchPresentWeightScale,
    ),
    hardBranchPresentWeightScale: sanitizeTierScale(
      fr?.hardBranchPresentWeightScale,
      FORK_REWARD_TUNING.hardBranchPresentWeightScale,
    ),
    hardBranchSelectiveTierShift: Math.round(
      clampFinite(
        fr?.hardBranchSelectiveTierShift,
        0,
        2,
        FORK_REWARD_TUNING.hardBranchSelectiveTierShift,
      ),
    ),
    crevasseTreasureEnabled:
      fr?.crevasseTreasureEnabled ?? FORK_REWARD_TUNING.crevasseTreasureEnabled,
    hardBranchSideSpurBoost:
      fr?.hardBranchSideSpurBoost ?? FORK_REWARD_TUNING.hardBranchSideSpurBoost,
  };

  const sp = overrides.speedPatch;
  const speedPatch: SpeedPatchTuning = {
    accelMps2: nonNegativeFiniteOr(sp?.accelMps2, SPEED_PATCH_TUNING.accelMps2),
    maxSpeedBonusMps: nonNegativeFiniteOr(
      sp?.maxSpeedBonusMps,
      SPEED_PATCH_TUNING.maxSpeedBonusMps,
    ),
    lingerDurationSec: nonNegativeFiniteOr(
      sp?.lingerDurationSec,
      SPEED_PATCH_TUNING.lingerDurationSec,
    ),
    dragScaleWhileBoosted: clampFinite(
      sp?.dragScaleWhileBoosted,
      0.1,
      1.0,
      SPEED_PATCH_TUNING.dragScaleWhileBoosted,
    ),
    openTrailMaxPitchDeg: clampFinite(
      sp?.openTrailMaxPitchDeg,
      5.0,
      45.0,
      SPEED_PATCH_TUNING.openTrailMaxPitchDeg,
    ),
  };

  const pd = overrides.progressiveDifficulty;
  const mergedUnlocks: Record<string, number> = {
    ...PROGRESSIVE_DIFFICULTY_TUNING.stageUnlockDistanceM,
  };
  if (pd?.stageUnlockDistanceM) {
    for (const [id, dist] of Object.entries(pd.stageUnlockDistanceM)) {
      if (Number.isFinite(dist)) {
        mergedUnlocks[id] = Math.max(0, dist);
      }
    }
  }
  const progressiveDifficulty: ProgressiveDifficultyTuning = {
    openingExtraHalfWidthM: nonNegativeFiniteOr(
      pd?.openingExtraHalfWidthM,
      PROGRESSIVE_DIFFICULTY_TUNING.openingExtraHalfWidthM,
    ),
    widthRampDistanceM: positiveFiniteOr(
      pd?.widthRampDistanceM,
      PROGRESSIVE_DIFFICULTY_TUNING.widthRampDistanceM,
    ),
    openingPitchScale: clamp(
      positiveFiniteOr(pd?.openingPitchScale, PROGRESSIVE_DIFFICULTY_TUNING.openingPitchScale),
      0.1,
      2.0,
    ),
    pitchRampDistanceM: positiveFiniteOr(
      pd?.pitchRampDistanceM,
      PROGRESSIVE_DIFFICULTY_TUNING.pitchRampDistanceM,
    ),
    openingObstacleSpacingScale: clamp(
      positiveFiniteOr(
        pd?.openingObstacleSpacingScale,
        PROGRESSIVE_DIFFICULTY_TUNING.openingObstacleSpacingScale,
      ),
      0.2,
      5.0,
    ),
    obstacleRampDistanceM: positiveFiniteOr(
      pd?.obstacleRampDistanceM,
      PROGRESSIVE_DIFFICULTY_TUNING.obstacleRampDistanceM,
    ),
    stageUnlockDistanceM: mergedUnlocks,
  };

  const rr = overrides.recoveryAndRescue;
  const offPisteSoftRescueM = positiveFiniteOr(
    rr?.offPisteSoftRescueM,
    RECOVERY_AND_RESCUE_TUNING.offPisteSoftRescueM,
  );
  const offPisteHardRescueM = Math.max(
    offPisteSoftRescueM,
    positiveFiniteOr(rr?.offPisteHardRescueM, RECOVERY_AND_RESCUE_TUNING.offPisteHardRescueM),
  );
  const recoveryAndRescue: RecoveryAndRescueTuning = {
    stumbleInvulnerableSec: nonNegativeFiniteOr(
      rr?.stumbleInvulnerableSec,
      RECOVERY_AND_RESCUE_TUNING.stumbleInvulnerableSec,
    ),
    stumbleGuardWipeoutRecoveryScale: clamp(
      positiveFiniteOr(
        rr?.stumbleGuardWipeoutRecoveryScale,
        RECOVERY_AND_RESCUE_TUNING.stumbleGuardWipeoutRecoveryScale,
      ),
      0.1,
      2.0,
    ),
    offPisteSoftRescueM,
    offPisteStallDelaySec: positiveFiniteOr(
      rr?.offPisteStallDelaySec,
      RECOVERY_AND_RESCUE_TUNING.offPisteStallDelaySec,
    ),
    offPisteHardRescueM,
    wipeoutOffPisteRescueM: positiveFiniteOr(
      rr?.wipeoutOffPisteRescueM,
      RECOVERY_AND_RESCUE_TUNING.wipeoutOffPisteRescueM,
    ),
    airliftTumbleSec: positiveFiniteOr(
      rr?.airliftTumbleSec,
      RECOVERY_AND_RESCUE_TUNING.airliftTumbleSec,
    ),
    airliftHoistSec: positiveFiniteOr(
      rr?.airliftHoistSec,
      RECOVERY_AND_RESCUE_TUNING.airliftHoistSec,
    ),
    airliftTransitSec: positiveFiniteOr(
      rr?.airliftTransitSec,
      RECOVERY_AND_RESCUE_TUNING.airliftTransitSec,
    ),
    airliftDropoffSec: positiveFiniteOr(
      rr?.airliftDropoffSec,
      RECOVERY_AND_RESCUE_TUNING.airliftDropoffSec,
    ),
    initialRunSpeedMps: positiveFiniteOr(
      rr?.initialRunSpeedMps,
      RECOVERY_AND_RESCUE_TUNING.initialRunSpeedMps,
    ),
    localRecoverSpeedMps: positiveFiniteOr(
      rr?.localRecoverSpeedMps,
      RECOVERY_AND_RESCUE_TUNING.localRecoverSpeedMps,
    ),
    airliftRecoverSpeedMps: positiveFiniteOr(
      rr?.airliftRecoverSpeedMps,
      RECOVERY_AND_RESCUE_TUNING.airliftRecoverSpeedMps,
    ),
    chasmEarlyWipeoutDropM: positiveFiniteOr(
      rr?.chasmEarlyWipeoutDropM,
      RECOVERY_AND_RESCUE_TUNING.chasmEarlyWipeoutDropM,
    ),
    steepRockFallSlopeDeg: clampFinite(
      rr?.steepRockFallSlopeDeg,
      30,
      75,
      RECOVERY_AND_RESCUE_TUNING.steepRockFallSlopeDeg,
    ),
    steepRockSlipDelaySec: nonNegativeFiniteOr(
      rr?.steepRockSlipDelaySec,
      RECOVERY_AND_RESCUE_TUNING.steepRockSlipDelaySec,
    ),
    canyonFallSpeedRetention: clampFinite(
      rr?.canyonFallSpeedRetention,
      0,
      1,
      RECOVERY_AND_RESCUE_TUNING.canyonFallSpeedRetention,
    ),
    canyonFallTumbleSec: positiveFiniteOr(
      rr?.canyonFallTumbleSec,
      RECOVERY_AND_RESCUE_TUNING.canyonFallTumbleSec,
    ),
  };

  const sf = overrides.skiFeel;
  const wallScrapeSpeedMps = positiveFiniteOr(
    sf?.wallScrapeSpeedMps,
    SKI_FEEL_TUNING.wallScrapeSpeedMps,
  );
  const wallCrashSpeedMps = Math.max(
    wallScrapeSpeedMps,
    positiveFiniteOr(sf?.wallCrashSpeedMps, SKI_FEEL_TUNING.wallCrashSpeedMps),
  );
  const landingPisteStumbleMps = positiveFiniteOr(
    sf?.landingPisteStumbleMps,
    SKI_FEEL_TUNING.landingPisteStumbleMps,
  );
  const landingPisteWipeoutMps = Math.max(
    landingPisteStumbleMps,
    positiveFiniteOr(sf?.landingPisteWipeoutMps, SKI_FEEL_TUNING.landingPisteWipeoutMps),
  );
  const landingHardStumbleMps = positiveFiniteOr(
    sf?.landingHardStumbleMps,
    SKI_FEEL_TUNING.landingHardStumbleMps,
  );
  const landingHardWipeoutMps = Math.max(
    landingHardStumbleMps,
    positiveFiniteOr(sf?.landingHardWipeoutMps, SKI_FEEL_TUNING.landingHardWipeoutMps),
  );
  const brakeDriftFactor = clampFinite(
    sf?.brakeDriftFactor,
    0,
    0.95,
    SKI_FEEL_TUNING.brakeDriftFactor,
  );
  const snowWallMaxSlopeDeg = clampFinite(
    sf?.snowWallMaxSlopeDeg,
    52,
    74,
    SKI_FEEL_TUNING.snowWallMaxSlopeDeg,
  );
  const snowWallMinSpeedMps = nonNegativeFiniteOr(
    sf?.snowWallMinSpeedMps,
    SKI_FEEL_TUNING.snowWallMinSpeedMps,
  );
  const snowWallFullSpeedMps = Math.max(
    snowWallMinSpeedMps,
    positiveFiniteOr(sf?.snowWallFullSpeedMps, SKI_FEEL_TUNING.snowWallFullSpeedMps),
  );
  const rockMaxSlopeDeg = clampFinite(
    sf?.rockMaxSlopeDeg,
    30,
    52,
    SKI_FEEL_TUNING.rockMaxSlopeDeg,
  );
  const snowWallCarveFloor = clampFinite(
    sf?.snowWallCarveFloor,
    0,
    1,
    SKI_FEEL_TUNING.snowWallCarveFloor,
  );
  const bankFlowAlignRatePerSec = clampFinite(
    sf?.bankFlowAlignRatePerSec,
    0,
    6.0,
    SKI_FEEL_TUNING.bankFlowAlignRatePerSec,
  );
  const bankTurnRateBoost = clampFinite(
    sf?.bankTurnRateBoost,
    0,
    1.0,
    SKI_FEEL_TUNING.bankTurnRateBoost,
  );
  const poleMaxAccelMps2 = nonNegativeFiniteOr(
    sf?.poleMaxAccelMps2,
    SKI_FEEL_TUNING.poleMaxAccelMps2,
  );
  const skiFeel: SkiFeelTuning = {
    gravityMps2: positiveFiniteOr(sf?.gravityMps2, SKI_FEEL_TUNING.gravityMps2),
    baseTurnRateRadPerSec: positiveFiniteOr(
      sf?.baseTurnRateRadPerSec,
      SKI_FEEL_TUNING.baseTurnRateRadPerSec,
    ),
    carveGripAccelMps2: positiveFiniteOr(
      sf?.carveGripAccelMps2,
      SKI_FEEL_TUNING.carveGripAccelMps2,
    ),
    brakeDriftFactor,
    brakeDecelMps2: positiveFiniteOr(sf?.brakeDecelMps2, SKI_FEEL_TUNING.brakeDecelMps2),
    brakeFloorSpeedMps: nonNegativeFiniteOr(
      sf?.brakeFloorSpeedMps,
      SKI_FEEL_TUNING.brakeFloorSpeedMps,
    ),
    wallScrapeSpeedMps,
    wallCrashSpeedMps,
    landingPisteStumbleMps,
    landingPisteWipeoutMps,
    landingHardStumbleMps,
    landingHardWipeoutMps,
    snowWallMaxSlopeDeg,
    snowWallMinSpeedMps,
    snowWallFullSpeedMps,
    rockMaxSlopeDeg,
    snowWallCarveFloor,
    bankFlowAlignRatePerSec,
    bankTurnRateBoost,
    poleMaxAccelMps2,
  };

  return {
    sunsetClock,
    goldenGlow,
    forkReward,
    speedPatch,
    progressiveDifficulty,
    recoveryAndRescue,
    skiFeel,
  };
}
