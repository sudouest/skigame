import {
  CAMPAIGN_LEVELS,
  getCampaignLevelDef,
  type CampaignLevelDef,
} from '../../src/content/campaignLevels';
import { getSkierDef } from '../../src/content/characters';
import { getAllPresents, getPresentTierIndex } from '../../src/content/presents';
import { clamp } from '../../src/core/math';
import { resolveDefaultPhysicsRuntime, type JoltRuntime } from '../../src/sim/physics/joltRuntime';
import {
  DEFAULT_BASE_SEED,
  computePercentile,
  derivePlaytestSeed,
  runPlaytestEpisode,
  type PersonaId,
  type PersonaProfile,
  type PlaytestRunMetrics,
} from './playtestPersonas';

export type ChapterBandRole = 'opener' | 'mid' | 'capstone';

export type CalibrationProfileId =
  | 'casual'
  | 'band_mid'
  | 'skilled_2star'
  | 'master_3star'
  | 'capstone_easy_forks'
  | 'capstone_slow'
  | 'capstone_low_delivery'
  | 'capstone_wipeout_prone';

export const CAPSTONE_COUNTERFACTUAL_IDS: readonly CalibrationProfileId[] = [
  'capstone_easy_forks',
  'capstone_slow',
  'capstone_low_delivery',
  'capstone_wipeout_prone',
];

export interface CalibrationProfileSpec {
  readonly id: CalibrationProfileId;
  readonly label: string;
  readonly basePersona: PersonaId;
  readonly override: Partial<PersonaProfile>;
}

const SKILLED_2STAR_OVERRIDE: Partial<PersonaProfile> = {
  observationDelayMs: 60,
  lookAheadM: 20,
  steerNoiseAmp: 0,
  steerNoiseRateHz: 0,
  lineDriftAmpM: 0,
  forkPolicy: 'majority-hard',
  spurSeek: false,
  rampSeekWeight: 0.35,
  slalomSeekWeight: 0.35,
  giftSeekWeight: 0.85,
  highTierGiftBoost: 1.9,
  maxDetourFromSafeXM: 5.2,
  deliverySeekWeight: 1.35,
  hazardAvoidanceStrength: 1.0,
  hazardSafetyMarginM: 3.25,
  edgeMarginM: 2.7,
  brakeHeadingThresholdRad: 0.34,
  brakeAmount: 0.42,
  pushOffPower: 0.96,
};

export const CALIBRATION_PROFILES: Readonly<Record<CalibrationProfileId, CalibrationProfileSpec>> = {
  casual: {
    id: 'casual',
    label: 'casual',
    basePersona: 'average',
    override: {
      observationDelayMs: 190,
      lookAheadM: 13,
      steerNoiseAmp: 0.06,
      steerNoiseRateHz: 1.2,
      lineDriftAmpM: 0.65,
      forkPolicy: 'safe',
      spurSeek: false,
      rampSeekWeight: 0,
      slalomSeekWeight: 0.25,
      giftSeekWeight: 0.45,
      highTierGiftBoost: 1.15,
      maxDetourFromSafeXM: 3.5,
      deliverySeekWeight: 0.9,
      brakeSpeedFracOfMax: 0.78,
      enforceCruiseCap: true,
      hazardAvoidanceStrength: 0.72,
      hazardSafetyMarginM: 1.9,
      edgeMarginM: 2.1,
      brakeAmount: 0.38,
      pushOffPower: 0.7,
    },
  },
  band_mid: {
    id: 'band_mid',
    label: 'band_mid',
    basePersona: 'average',
    override: {
      observationDelayMs: 130,
      lookAheadM: 15,
      steerNoiseAmp: 0.03,
      steerNoiseRateHz: 1.2,
      lineDriftAmpM: 0.25,
      forkPolicy: 'alternate',
      spurSeek: false,
      rampSeekWeight: 0,
      slalomSeekWeight: 0.5,
      giftSeekWeight: 0.58,
      highTierGiftBoost: 1.35,
      maxDetourFromSafeXM: 4.5,
      deliverySeekWeight: 1.1,
      brakeSpeedFracOfMax: 0.85,
      hazardAvoidanceStrength: 0.92,
      hazardSafetyMarginM: 2.5,
      edgeMarginM: 2.4,
      brakeAmount: 0.38,
      pushOffPower: 0.82,
    },
  },
  skilled_2star: {
    id: 'skilled_2star',
    label: 'skilled_2star',
    basePersona: 'expert',
    override: SKILLED_2STAR_OVERRIDE,
  },
  master_3star: {
    id: 'master_3star',
    label: 'master_3star',
    basePersona: 'expert',
    override: {
      observationDelayMs: 60,
      lookAheadM: 20,
      steerNoiseAmp: 0,
      steerNoiseRateHz: 0,
      lineDriftAmpM: 0,
      forkPolicy: 'intense',
      spurSeek: false,
      rampSeekWeight: 0.95,
      slalomSeekWeight: 1.5,
      giftSeekWeight: 1.15,
      highTierGiftBoost: 2.0,
      maxDetourFromSafeXM: 7.0,
      deliverySeekWeight: 1.45,
      hazardAvoidanceStrength: 1.0,
      hazardSafetyMarginM: 3.25,
      edgeMarginM: 2.7,
      brakeHeadingThresholdRad: 0.34,
      brakeAmount: 0.42,
      pushOffPower: 0.98,
    },
  },
  capstone_easy_forks: {
    id: 'capstone_easy_forks',
    label: 'cf_easy_forks',
    basePersona: 'expert',
    override: {
      ...SKILLED_2STAR_OVERRIDE,
      forkPolicy: 'safe',
    },
  },
  capstone_slow: {
    id: 'capstone_slow',
    label: 'cf_slow',
    basePersona: 'expert',
    override: {
      ...SKILLED_2STAR_OVERRIDE,
      brakeSpeedFracOfMax: 0.62,
      enforceCruiseCap: true,
      pushOffPower: 0.55,
      brakeAmount: 0.65,
    },
  },
  capstone_low_delivery: {
    id: 'capstone_low_delivery',
    label: 'cf_low_deliv',
    basePersona: 'expert',
    override: {
      ...SKILLED_2STAR_OVERRIDE,
      giftSeekWeight: 0,
      slalomSeekWeight: 0,
      rampSeekWeight: 0,
      maxDetourFromSafeXM: 0,
      deliverySeekWeight: 0.4,
      presentAvoidanceStrength: 0.95,
    },
  },
  capstone_wipeout_prone: {
    id: 'capstone_wipeout_prone',
    label: 'cf_wipeouts',
    basePersona: 'expert',
    override: {
      ...SKILLED_2STAR_OVERRIDE,
      observationDelayMs: 175,
      steerNoiseAmp: 0.09,
      steerNoiseRateHz: 1.3,
      lineDriftAmpM: 1.45,
      hazardAvoidanceStrength: 0.8,
      hazardSafetyMarginM: 0.15,
    },
  },
};

export function getChapterBandRole(levelNumber: number): ChapterBandRole {
  const offset = (Math.max(1, Math.round(levelNumber)) - 1) % 3;
  if (offset === 0) return 'opener';
  if (offset === 1) return 'mid';
  return 'capstone';
}

export function getProfilesForRole(role: ChapterBandRole): readonly CalibrationProfileId[] {
  switch (role) {
    case 'opener':
      return ['casual', 'skilled_2star', 'master_3star'];
    case 'mid':
      return ['casual', 'band_mid', 'skilled_2star', 'master_3star'];
    case 'capstone':
      return ['skilled_2star', 'master_3star', ...CAPSTONE_COUNTERFACTUAL_IDS];
  }
}

export type TimeBonusTuple = readonly [
  common: number,
  uncommon: number,
  classic: number,
  rare: number,
  deluxe: number,
];

export const CANDIDATE_TIME_BONUS_TUPLES: readonly TimeBonusTuple[] = [
  [1, 2, 3, 4, 5],
  [1, 2, 3, 5, 8],
  [1, 2, 4, 6, 9],
];

export function getCurrentTimeBonusTuple(): TimeBonusTuple {
  const all = getAllPresents();
  return [
    all[0]?.timeBonusSec ?? 1,
    all[1]?.timeBonusSec ?? 2,
    all[2]?.timeBonusSec ?? 3,
    all[3]?.timeBonusSec ?? 4,
    all[4]?.timeBonusSec ?? 5,
  ];
}

export interface DeliveryTimelineEvent {
  readonly elapsedSec: number;
  readonly presentDefIds: readonly string[];
}

export interface ClockTrajectoryResult {
  readonly survived: boolean;
  readonly finishMarginSec: number;
  readonly minTimeRemainingSec: number;
  readonly clippedBonusSec: number;
  readonly peakSunsetProgress: number;
  readonly totalRawBonusSec: number;
}

export function computeDeliveryBonusSec(
  presentDefIds: readonly string[],
  timeBonusTuple: TimeBonusTuple,
): number {
  let sum = 0;
  for (let i = 0; i < presentDefIds.length; i++) {
    const idx = getPresentTierIndex(presentDefIds[i]!);
    if (idx >= 0 && idx < timeBonusTuple.length) {
      sum += timeBonusTuple[idx]!;
    }
  }
  return sum;
}

/**
 * Pure analytical daylight clock simulation mirroring `DaylightClockController`
 * (`1.0x` real-time drain + delivery bonuses clamped at `clockLimitSec`).
 */
export function simulateClockTrajectory(
  totalElapsedSec: number,
  deliveries: readonly DeliveryTimelineEvent[],
  timeBonusTuple: TimeBonusTuple,
  clockLimitSec: number,
): ClockTrajectoryResult {
  if (!Number.isFinite(clockLimitSec) || clockLimitSec <= 0) {
    return {
      survived: false,
      finishMarginSec: 0,
      minTimeRemainingSec: 0,
      clippedBonusSec: 0,
      peakSunsetProgress: 1,
      totalRawBonusSec: 0,
    };
  }
  if (!Number.isFinite(totalElapsedSec) || totalElapsedSec <= 0) {
    return {
      survived: true,
      finishMarginSec: clockLimitSec,
      minTimeRemainingSec: clockLimitSec,
      clippedBonusSec: 0,
      peakSunsetProgress: 0,
      totalRawBonusSec: 0,
    };
  }

  let ordered = deliveries;
  for (let i = 1; i < deliveries.length; i++) {
    if (deliveries[i]!.elapsedSec < deliveries[i - 1]!.elapsedSec) {
      ordered = [...deliveries].sort((a, b) => a.elapsedSec - b.elapsedSec);
      break;
    }
  }

  let rem = clockLimitSec;
  let t = 0;
  let minRem = clockLimitSec;
  let clippedBonusSec = 0;
  let totalRawBonusSec = 0;
  let peakSunsetProgress = 0;

  for (let i = 0; i < ordered.length; i++) {
    const ev = ordered[i]!;
    if (!Number.isFinite(ev.elapsedSec) || ev.elapsedSec < 0 || ev.elapsedSec > totalElapsedSec) {
      continue;
    }
    const evT = Math.max(t, ev.elapsedSec);
    rem -= evT - t;
    if (rem <= 0) {
      return {
        survived: false,
        finishMarginSec: 0,
        minTimeRemainingSec: 0,
        clippedBonusSec,
        peakSunsetProgress: 1,
        totalRawBonusSec,
      };
    }
    if (rem < minRem) minRem = rem;
    const sunset = clamp(1 - rem / clockLimitSec, 0, 1);
    if (sunset > peakSunsetProgress) peakSunsetProgress = sunset;

    const bonus = computeDeliveryBonusSec(ev.presentDefIds, timeBonusTuple);
    totalRawBonusSec += bonus;
    const rawNext = rem + bonus;
    const clampedNext = Math.min(clockLimitSec, rawNext);
    if (rawNext > clampedNext) {
      clippedBonusSec += rawNext - clampedNext;
    }
    rem = clampedNext;
    t = evT;
  }

  rem -= totalElapsedSec - t;
  if (rem <= 0) {
    return {
      survived: false,
      finishMarginSec: 0,
      minTimeRemainingSec: 0,
      clippedBonusSec,
      peakSunsetProgress: 1,
      totalRawBonusSec,
    };
  }
  if (rem < minRem) minRem = rem;
  const finalSunset = clamp(1 - rem / clockLimitSec, 0, 1);
  if (finalSunset > peakSunsetProgress) peakSunsetProgress = finalSunset;

  return {
    survived: true,
    finishMarginSec: rem,
    minTimeRemainingSec: minRem,
    clippedBonusSec,
    peakSunsetProgress,
    totalRawBonusSec,
  };
}

/**
 * Monotone binary search for the tightest `clockLimitSec` allowing survival
 * across a recorded delivery trajectory (returns `Infinity` if `maxSearchSec` fails).
 */
export function solveMinClockLimitSec(
  totalElapsedSec: number,
  deliveries: readonly DeliveryTimelineEvent[],
  timeBonusTuple: TimeBonusTuple,
  maxSearchSec = 400,
): number {
  if (!Number.isFinite(totalElapsedSec) || totalElapsedSec <= 0) {
    return 0;
  }
  if (!simulateClockTrajectory(totalElapsedSec, deliveries, timeBonusTuple, maxSearchSec).survived) {
    return Infinity;
  }
  let lo = 0;
  let hi = maxSearchSec;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) * 0.5;
    if (simulateClockTrajectory(totalElapsedSec, deliveries, timeBonusTuple, mid).survived) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return hi;
}

export interface CalibrationEnvelopeOpener {
  readonly casualMinCompletion: number;
  readonly casualMinMedianMarginSec: number;
  readonly skilledMinCompletion: number;
  readonly masterMinCompletion: number;
  readonly masterMaxClockRemainingFrac: number;
}

export interface CalibrationEnvelopeMid {
  readonly bandMidMinCompletion: number;
  readonly bandMidMinMedianMarginSec: number;
  readonly skilledMinCompletion: number;
  readonly skilledMinMedianMarginSec: number;
  readonly masterMinCompletion: number;
  readonly masterMaxClockRemainingFrac: number;
  readonly casualMaxCompletion: number;
}

export interface CalibrationEnvelopeCapstone {
  readonly skilledMinCompletion: number;
  readonly skilledMedianMarginRangeSec: readonly [min: number, max: number];
  readonly skilledMinMeanStars: number;
  readonly masterMinCompletion: number;
  readonly masterMinMedianMarginSec: number;
  readonly masterMaxClockRemainingFrac: number;
  readonly counterfactualMinTimeoutRate: number;
  readonly counterfactualMaxCompletion: number;
  readonly easyForkMaxCompletion: number;
  readonly easyForkMinTimeoutRate: number;
  readonly easyForkMinCompletionGap: number;
}

export const CLOCK_CALIBRATION_ENVELOPES = {
  opener: {
    casualMinCompletion: 0.85,
    casualMinMedianMarginSec: 10,
    skilledMinCompletion: 1.0,
    masterMinCompletion: 1.0,
    masterMaxClockRemainingFrac: 0.88,
  } satisfies CalibrationEnvelopeOpener,
  mid: {
    bandMidMinCompletion: 0.75,
    bandMidMinMedianMarginSec: 8,
    skilledMinCompletion: 0.85,
    skilledMinMedianMarginSec: 12,
    masterMinCompletion: 1.0,
    masterMaxClockRemainingFrac: 0.82,
    casualMaxCompletion: 0.75,
  } satisfies CalibrationEnvelopeMid,
  capstone: {
    skilledMinCompletion: 0.8,
    skilledMedianMarginRangeSec: [4, 32],
    skilledMinMeanStars: 1.9,
    masterMinCompletion: 0.85,
    masterMinMedianMarginSec: 15,
    masterMaxClockRemainingFrac: 0.78,
    counterfactualMinTimeoutRate: 0.62,
    counterfactualMaxCompletion: 0.38,
    easyForkMaxCompletion: 0.5,
    easyForkMinTimeoutRate: 0.5,
    easyForkMinCompletionGap: 0.25,
  } satisfies CalibrationEnvelopeCapstone,
} as const;

export interface CalibrationProfileSummary {
  readonly profileId: CalibrationProfileId;
  readonly label: string;
  readonly runCount: number;
  readonly completedCount: number;
  readonly timeoutCount: number;
  readonly crevasseFailCount: number;
  readonly completionRate: number;
  readonly timeoutRate: number;
  readonly meanElapsedSec: number;
  readonly meanAvgSpeedMps: number;
  readonly skierMaxSpeedMps: number;
  readonly meanWipeouts: number;
  readonly meanWipeoutsPerKm: number;
  readonly hardForkShare: number;
  readonly meanScoreRatio: number;
  readonly meanStarsEarned: number;
  readonly meanCompletedStars: number;
  readonly meanDeliveredTotal: number;
  readonly medianClockMarginSec: number;
  readonly meanClockRemainingFrac: number;
  readonly meanRawBonusSec: number;
  readonly minClockLimitsSec: readonly number[];
  readonly p50MinClockSec: number;
  readonly p90MinClockSec: number;
  readonly maxMinClockSec: number;
}

export interface ChapterRecommendation {
  readonly recommendedClockLimitSec: number;
  readonly passAnchorSec: number;
  readonly counterfactualCeilSec: number | null;
  readonly separationGapSec: number | null;
}

export interface ChapterAuditResult {
  readonly passed: boolean;
  readonly failures: readonly string[];
}

export interface TupleComparisonRow {
  readonly tuple: TimeBonusTuple;
  readonly recommendation: ChapterRecommendation;
  readonly casualP50: number | null;
  readonly bandMidP50: number | null;
  readonly skilledP50: number | null;
  readonly skilledP90: number | null;
  readonly masterP50: number | null;
  readonly cfEasyP50: number | null;
  readonly cfSlowP50: number | null;
  readonly cfLowP50: number | null;
  readonly cfWipP50: number | null;
}

export interface ChapterCalibrationReport {
  readonly levelNumber: number;
  readonly levelName: string;
  readonly band: CampaignLevelDef['band'];
  readonly role: ChapterBandRole;
  readonly skierId: string;
  readonly skierMaxSpeedMps: number;
  readonly currentClockLimitSec: number;
  readonly profiles: readonly CalibrationProfileSummary[];
  readonly recommendation: ChapterRecommendation | null;
  readonly tupleComparisons?: readonly TupleComparisonRow[];
  readonly audit: ChapterAuditResult;
}

export interface ClockCalibrationSuiteReport {
  readonly mode: 'audit' | 'suggest';
  readonly timeBonusTuple: TimeBonusTuple;
  readonly seeds: readonly number[];
  readonly levels: readonly number[];
  readonly chapters: readonly ChapterCalibrationReport[];
  readonly allPassed: boolean;
  readonly joltMemoryDeltaBytes: number | null;
  readonly joltActiveWorldSlotsAfter: number | null;
  readonly wallTimeMs: number;
}

function meanOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) sum += values[i]!;
  return sum / values.length;
}

function percentileWithInf(values: readonly number[], p01: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = (sorted.length - 1) * clamp(p01, 0, 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  const a = sorted[lo]!;
  const b = sorted[hi]!;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Infinity;
  return a + (b - a) * (idx - lo);
}

export function summarizeCalibrationRuns(
  profileId: CalibrationProfileId,
  skierMaxSpeedMps: number,
  runs: readonly {
    readonly metrics: PlaytestRunMetrics;
    readonly rawBonusSec: number;
    readonly minClockSec: number;
  }[],
): CalibrationProfileSummary {
  const n = runs.length;
  const label = CALIBRATION_PROFILES[profileId].label;
  if (n === 0) {
    return {
      profileId,
      label,
      runCount: 0,
      completedCount: 0,
      timeoutCount: 0,
      crevasseFailCount: 0,
      completionRate: 0,
      timeoutRate: 0,
      meanElapsedSec: 0,
      meanAvgSpeedMps: 0,
      skierMaxSpeedMps,
      meanWipeouts: 0,
      meanWipeoutsPerKm: 0,
      hardForkShare: 0,
      meanScoreRatio: 0,
      meanStarsEarned: 0,
      meanCompletedStars: 0,
      meanDeliveredTotal: 0,
      medianClockMarginSec: 0,
      meanClockRemainingFrac: 0,
      meanRawBonusSec: 0,
      minClockLimitsSec: [],
      p50MinClockSec: 0,
      p90MinClockSec: 0,
      maxMinClockSec: 0,
    };
  }

  let completedCount = 0;
  let timeoutCount = 0;
  let crevasseFailCount = 0;
  let totalForks = 0;
  let hardForks = 0;
  const completedMargins: number[] = [];
  const completedFracs: number[] = [];
  const completedStars: number[] = [];
  const minClocks: number[] = [];

  for (let i = 0; i < n; i++) {
    const r = runs[i]!;
    const m = r.metrics;
    if (m.completed) {
      completedCount++;
      completedMargins.push(m.clockMarginSec);
      completedFracs.push(m.clockRemainingFrac);
      completedStars.push(m.starsEarned);
    } else if (m.failureReason === 'timeout') {
      timeoutCount++;
    } else if (m.failureReason === 'crevasse') {
      crevasseFailCount++;
    }
    totalForks += m.forksTotal;
    hardForks += m.forksRelativeHard;
    minClocks.push(r.minClockSec);
  }

  return {
    profileId,
    label,
    runCount: n,
    completedCount,
    timeoutCount,
    crevasseFailCount,
    completionRate: completedCount / n,
    timeoutRate: timeoutCount / n,
    meanElapsedSec: meanOf(runs.map((r) => r.metrics.elapsedSec)),
    meanAvgSpeedMps: meanOf(runs.map((r) => r.metrics.avgSpeedMps)),
    skierMaxSpeedMps,
    meanWipeouts: meanOf(runs.map((r) => r.metrics.wipeouts)),
    meanWipeoutsPerKm: meanOf(runs.map((r) => r.metrics.wipeoutsPerKm)),
    hardForkShare: totalForks > 0 ? hardForks / totalForks : 0,
    meanScoreRatio: meanOf(runs.map((r) => r.metrics.scoreRatio)),
    meanStarsEarned: meanOf(runs.map((r) => r.metrics.starsEarned)),
    meanCompletedStars: completedStars.length > 0 ? meanOf(completedStars) : 0,
    meanDeliveredTotal: meanOf(runs.map((r) => r.metrics.deliveredTotal)),
    medianClockMarginSec:
      completedMargins.length > 0 ? computePercentile(completedMargins, 0.5) : 0,
    meanClockRemainingFrac: completedFracs.length > 0 ? meanOf(completedFracs) : 0,
    meanRawBonusSec: meanOf(runs.map((r) => r.rawBonusSec)),
    minClockLimitsSec: minClocks,
    p50MinClockSec: percentileWithInf(minClocks, 0.5),
    p90MinClockSec: percentileWithInf(minClocks, 0.9),
    maxMinClockSec: percentileWithInf(minClocks, 1.0),
  };
}

export function recommendChapterClockLimitSec(
  role: ChapterBandRole,
  byProfile: ReadonlyMap<CalibrationProfileId, CalibrationProfileSummary>,
): ChapterRecommendation {
  const casual = byProfile.get('casual');
  const mid = byProfile.get('band_mid');
  const skilled = byProfile.get('skilled_2star');
  const master = byProfile.get('master_3star');

  if (role === 'opener') {
    const base = Math.max(
      casual ? casual.p90MinClockSec + 6 : 0,
      casual ? casual.p50MinClockSec + 14 : 0,
      skilled ? skilled.maxMinClockSec + 4 : 0,
      master ? master.maxMinClockSec + 4 : 0,
    );
    const rec = Number.isFinite(base) ? Math.max(20, Math.ceil(base)) : 400;
    return {
      recommendedClockLimitSec: rec,
      passAnchorSec: base,
      counterfactualCeilSec: null,
      separationGapSec: null,
    };
  }

  if (role === 'mid') {
    const midAnchor = Math.max(
      mid ? mid.p90MinClockSec + 5 : 0,
      mid ? mid.p50MinClockSec + 12 : 0,
      skilled ? skilled.maxMinClockSec + 8 : 0,
      master ? master.maxMinClockSec + 8 : 0,
    );
    const casualCeil = casual ? casual.p50MinClockSec + 2 : null;
    const chosen =
      casualCeil !== null && Number.isFinite(casualCeil) && Number.isFinite(midAnchor)
        ? Math.min(Math.max(midAnchor, 20), Math.max(midAnchor, casualCeil))
        : midAnchor;
    const rec = Number.isFinite(chosen) ? Math.max(20, Math.ceil(chosen)) : 400;
    return {
      recommendedClockLimitSec: rec,
      passAnchorSec: midAnchor,
      counterfactualCeilSec: casualCeil,
      separationGapSec:
        casualCeil !== null && Number.isFinite(casualCeil) && Number.isFinite(midAnchor)
          ? casualCeil - midAnchor
          : null,
    };
  }

  // capstone
  const passAnchor = Math.max(
    skilled ? skilled.p90MinClockSec + 4 : 0,
    skilled ? skilled.p50MinClockSec + 10 : 0,
    master ? master.maxMinClockSec + 6 : 0,
  );
  let cfCeil = Infinity;
  let sawCf = false;
  for (const cfId of CAPSTONE_COUNTERFACTUAL_IDS) {
    const cf = byProfile.get(cfId);
    if (!cf || cf.runCount === 0) continue;
    sawCf = true;
    // To guarantee >= 65% timeout rate (<= 35% completion), clockLimitSec should stay below p35(cf)
    const p35 = percentileWithInf(cf.minClockLimitsSec, 0.35);
    if (p35 < cfCeil) cfCeil = p35;
  }
  const ceil = sawCf ? cfCeil : null;
  const gap =
    ceil !== null && Number.isFinite(ceil) && Number.isFinite(passAnchor)
      ? ceil - passAnchor
      : null;
  const rec = Number.isFinite(passAnchor) ? Math.max(20, Math.ceil(passAnchor)) : 400;
  return {
    recommendedClockLimitSec: rec,
    passAnchorSec: passAnchor,
    counterfactualCeilSec: ceil,
    separationGapSec: gap,
  };
}

export function evaluateChapterAudit(
  levelNumber: number,
  role: ChapterBandRole,
  byProfile: ReadonlyMap<CalibrationProfileId, CalibrationProfileSummary>,
): ChapterAuditResult {
  const failures: string[] = [];
  const tag = `L${levelNumber} (${role})`;

  if (role === 'opener') {
    const env = CLOCK_CALIBRATION_ENVELOPES.opener;
    const casual = byProfile.get('casual');
    const skilled = byProfile.get('skilled_2star');
    const master = byProfile.get('master_3star');
    if (casual) {
      if (casual.completionRate < env.casualMinCompletion) {
        failures.push(
          `${tag} casual comp ${(casual.completionRate * 100).toFixed(0)}% < ${(env.casualMinCompletion * 100).toFixed(0)}%`,
        );
      }
      if (casual.completedCount > 0 && casual.medianClockMarginSec < env.casualMinMedianMarginSec) {
        failures.push(
          `${tag} casual med margin ${casual.medianClockMarginSec.toFixed(1)}s < ${env.casualMinMedianMarginSec}s`,
        );
      }
    }
    if (skilled && skilled.completionRate < env.skilledMinCompletion) {
      failures.push(
        `${tag} skilled_2star comp ${(skilled.completionRate * 100).toFixed(0)}% < ${(env.skilledMinCompletion * 100).toFixed(0)}%`,
      );
    }
    if (master) {
      if (master.completionRate < env.masterMinCompletion) {
        failures.push(
          `${tag} master_3star comp ${(master.completionRate * 100).toFixed(0)}% < ${(env.masterMinCompletion * 100).toFixed(0)}%`,
        );
      }
      if (master.meanClockRemainingFrac >= env.masterMaxClockRemainingFrac) {
        failures.push(
          `${tag} master_3star clk% ${(master.meanClockRemainingFrac * 100).toFixed(0)}% >= ${(env.masterMaxClockRemainingFrac * 100).toFixed(0)}%`,
        );
      }
    }
  } else if (role === 'mid') {
    const env = CLOCK_CALIBRATION_ENVELOPES.mid;
    const casual = byProfile.get('casual');
    const mid = byProfile.get('band_mid');
    const skilled = byProfile.get('skilled_2star');
    const master = byProfile.get('master_3star');
    if (mid) {
      if (mid.completionRate < env.bandMidMinCompletion) {
        failures.push(
          `${tag} band_mid comp ${(mid.completionRate * 100).toFixed(0)}% < ${(env.bandMidMinCompletion * 100).toFixed(0)}%`,
        );
      }
      if (mid.completedCount > 0 && mid.medianClockMarginSec < env.bandMidMinMedianMarginSec) {
        failures.push(
          `${tag} band_mid med margin ${mid.medianClockMarginSec.toFixed(1)}s < ${env.bandMidMinMedianMarginSec}s`,
        );
      }
    }
    if (casual && casual.completionRate > env.casualMaxCompletion) {
      failures.push(
        `${tag} casual comp ${(casual.completionRate * 100).toFixed(0)}% > ${(env.casualMaxCompletion * 100).toFixed(0)}%`,
      );
    }
    if (skilled) {
      if (skilled.completionRate < env.skilledMinCompletion) {
        failures.push(
          `${tag} skilled_2star comp ${(skilled.completionRate * 100).toFixed(0)}% < ${(env.skilledMinCompletion * 100).toFixed(0)}%`,
        );
      }
      if (skilled.completedCount > 0 && skilled.medianClockMarginSec < env.skilledMinMedianMarginSec) {
        failures.push(
          `${tag} skilled_2star med margin ${skilled.medianClockMarginSec.toFixed(1)}s < ${env.skilledMinMedianMarginSec}s`,
        );
      }
    }
    if (master) {
      if (master.completionRate < env.masterMinCompletion) {
        failures.push(
          `${tag} master_3star comp ${(master.completionRate * 100).toFixed(0)}% < ${(env.masterMinCompletion * 100).toFixed(0)}%`,
        );
      }
      if (master.meanClockRemainingFrac >= env.masterMaxClockRemainingFrac) {
        failures.push(
          `${tag} master_3star clk% ${(master.meanClockRemainingFrac * 100).toFixed(0)}% >= ${(env.masterMaxClockRemainingFrac * 100).toFixed(0)}%`,
        );
      }
    }
  } else {
    const env = CLOCK_CALIBRATION_ENVELOPES.capstone;
    const skilled = byProfile.get('skilled_2star');
    const master = byProfile.get('master_3star');
    if (skilled) {
      if (skilled.completionRate < env.skilledMinCompletion) {
        failures.push(
          `${tag} skilled_2star comp ${(skilled.completionRate * 100).toFixed(0)}% < ${(env.skilledMinCompletion * 100).toFixed(0)}%`,
        );
      }
      if (skilled.crevasseFailCount > 0) {
        failures.push(`${tag} skilled_2star crevasse fails ${skilled.crevasseFailCount} > 0`);
      }
      const [minM, maxM] = env.skilledMedianMarginRangeSec;
      if (
        skilled.completedCount > 0 &&
        (skilled.medianClockMarginSec < minM || skilled.medianClockMarginSec > maxM)
      ) {
        failures.push(
          `${tag} skilled_2star med margin ${skilled.medianClockMarginSec.toFixed(1)}s outside [${minM}, ${maxM}]s`,
        );
      }
      if (skilled.completedCount > 0 && skilled.meanCompletedStars < env.skilledMinMeanStars) {
        failures.push(
          `${tag} skilled_2star completed stars ${skilled.meanCompletedStars.toFixed(2)} < ${env.skilledMinMeanStars}`,
        );
      }
    }
    if (master) {
      if (master.completionRate < env.masterMinCompletion) {
        failures.push(
          `${tag} master_3star comp ${(master.completionRate * 100).toFixed(0)}% < ${(env.masterMinCompletion * 100).toFixed(0)}%`,
        );
      }
      if (master.crevasseFailCount > 0) {
        failures.push(`${tag} master_3star crevasse fails ${master.crevasseFailCount} > 0`);
      }
      if (master.completedCount > 0 && master.medianClockMarginSec < env.masterMinMedianMarginSec) {
        failures.push(
          `${tag} master_3star med margin ${master.medianClockMarginSec.toFixed(1)}s < ${env.masterMinMedianMarginSec}s`,
        );
      }
      if (master.meanClockRemainingFrac >= env.masterMaxClockRemainingFrac) {
        failures.push(
          `${tag} master_3star clk% ${(master.meanClockRemainingFrac * 100).toFixed(0)}% >= ${(env.masterMaxClockRemainingFrac * 100).toFixed(0)}%`,
        );
      }
    }
    for (const cfId of CAPSTONE_COUNTERFACTUAL_IDS) {
      const cf = byProfile.get(cfId);
      if (!cf) continue;
      if (cfId === 'capstone_easy_forks') {
        if (cf.completionRate > env.easyForkMaxCompletion) {
          failures.push(
            `${tag} ${cf.label} comp ${(cf.completionRate * 100).toFixed(0)}% > ${(env.easyForkMaxCompletion * 100).toFixed(0)}%`,
          );
        }
        if (cf.timeoutRate < env.easyForkMinTimeoutRate) {
          failures.push(
            `${tag} ${cf.label} timeout ${(cf.timeoutRate * 100).toFixed(0)}% < ${(env.easyForkMinTimeoutRate * 100).toFixed(0)}%`,
          );
        }
        if (skilled && skilled.completionRate - cf.completionRate < env.easyForkMinCompletionGap) {
          failures.push(
            `${tag} ${cf.label} comp gap ${((skilled.completionRate - cf.completionRate) * 100).toFixed(0)}% < ${(env.easyForkMinCompletionGap * 100).toFixed(0)}%`,
          );
        }
        continue;
      }
      if (cf.completionRate > env.counterfactualMaxCompletion) {
        failures.push(
          `${tag} ${cf.label} comp ${(cf.completionRate * 100).toFixed(0)}% > ${(env.counterfactualMaxCompletion * 100).toFixed(0)}%`,
        );
      }
      if (cfId !== 'capstone_wipeout_prone' && cf.timeoutRate < env.counterfactualMinTimeoutRate) {
        failures.push(
          `${tag} ${cf.label} timeout ${(cf.timeoutRate * 100).toFixed(0)}% < ${(env.counterfactualMinTimeoutRate * 100).toFixed(0)}%`,
        );
      }
    }
  }

  return { passed: failures.length === 0, failures };
}

export interface ClockCalibrationSuiteOptions {
  readonly mode: 'audit' | 'suggest';
  readonly levels?: readonly number[];
  readonly seeds: number;
  readonly baseSeed?: number;
  readonly timeBonusTuple?: TimeBonusTuple;
  readonly physicsRuntime?: JoltRuntime;
}

export function getAvailableCampaignLevelNumbers(): readonly number[] {
  return CAMPAIGN_LEVELS.map((l) => l.levelNumber);
}

export function runClockCalibrationSuite(
  options: ClockCalibrationSuiteOptions,
): ClockCalibrationSuiteReport {
  const startMs = Date.now();
  const candidateTuples: readonly TimeBonusTuple[] =
    options.mode === 'suggest'
      ? options.timeBonusTuple
        ? [options.timeBonusTuple]
        : CANDIDATE_TIME_BONUS_TUPLES
      : [options.timeBonusTuple ?? getCurrentTimeBonusTuple()];
  const timeBonusTuple =
    options.mode === 'suggest'
      ? (options.timeBonusTuple ?? candidateTuples[0]!)
      : (options.timeBonusTuple ?? getCurrentTimeBonusTuple());
  const levels =
    options.levels && options.levels.length > 0
      ? options.levels
      : getAvailableCampaignLevelNumbers();
  const seedCount = Math.max(1, Math.trunc(options.seeds));
  const baseSeed = options.baseSeed ?? DEFAULT_BASE_SEED;
  const seeds = Array.from({ length: seedCount }, (_, idx) =>
    derivePlaytestSeed(idx, baseSeed),
  );
  const runtime = options.physicsRuntime ?? resolveDefaultPhysicsRuntime() ?? undefined;
  const freeBefore = runtime ? runtime.getFreeMemory() : null;

  const chapters: ChapterCalibrationReport[] = [];

  for (const levelNumber of levels) {
    const levelDef = getCampaignLevelDef(levelNumber);
    if (!levelDef) {
      throw new Error(`Unknown campaign level ${levelNumber} (valid: 1..${CAMPAIGN_LEVELS.length})`);
    }
    const role = getChapterBandRole(levelNumber);
    const skierMaxSpeed = getSkierDef(levelDef.recommendedSkierId)?.stats.maxSpeed ?? 34.5;
    const profileIds = getProfilesForRole(role);
    const profileSummaries: CalibrationProfileSummary[] = [];
    const byProfile = new Map<CalibrationProfileId, CalibrationProfileSummary>();
    const rawDeliveriesByProfile = new Map<
      CalibrationProfileId,
      readonly {
        readonly metrics: PlaytestRunMetrics;
        readonly deliveries: readonly DeliveryTimelineEvent[];
      }[]
    >();

    for (const profileId of profileIds) {
      const spec = CALIBRATION_PROFILES[profileId];
      const runs: {
        readonly metrics: PlaytestRunMetrics;
        readonly rawBonusSec: number;
        readonly minClockSec: number;
      }[] = [];
      const rawRuns: {
        readonly metrics: PlaytestRunMetrics;
        readonly deliveries: readonly DeliveryTimelineEvent[];
      }[] = [];

      for (const seed of seeds) {
        const deliveries: DeliveryTimelineEvent[] = [];
        const metrics = runPlaytestEpisode({
          personaId: spec.basePersona,
          profileOverride: spec.override,
          mode: 'campaign',
          seed,
          levelNumber,
          skierId: levelDef.recommendedSkierId,
          physicsRuntime: runtime,
          unconstrainedClock: options.mode === 'suggest',
          onDelivery: (ev) => {
            deliveries.push(ev);
          },
        });
        let rawBonusSec = 0;
        for (let d = 0; d < deliveries.length; d++) {
          rawBonusSec += computeDeliveryBonusSec(deliveries[d]!.presentDefIds, timeBonusTuple);
        }
        const minClockSec =
          options.mode === 'suggest'
            ? metrics.completed
              ? solveMinClockLimitSec(metrics.elapsedSec, deliveries, timeBonusTuple)
              : Infinity
            : metrics.completed
              ? levelDef.clockLimitSec - metrics.clockMarginSec
              : Infinity;
        runs.push({ metrics, rawBonusSec, minClockSec });
        rawRuns.push({ metrics, deliveries });
      }

      const summary = summarizeCalibrationRuns(profileId, skierMaxSpeed, runs);
      profileSummaries.push(summary);
      byProfile.set(profileId, summary);
      rawDeliveriesByProfile.set(profileId, rawRuns);
    }

    let tupleComparisons: TupleComparisonRow[] | undefined;
    if (options.mode === 'suggest') {
      tupleComparisons = candidateTuples.map((tuple) => {
        const altByProfile = new Map<CalibrationProfileId, CalibrationProfileSummary>();
        for (const profileId of profileIds) {
          const rawList = rawDeliveriesByProfile.get(profileId) ?? [];
          const scoredRuns = rawList.map((entry) => {
            let bonus = 0;
            for (let d = 0; d < entry.deliveries.length; d++) {
              bonus += computeDeliveryBonusSec(entry.deliveries[d]!.presentDefIds, tuple);
            }
            const minClock = entry.metrics.completed
              ? solveMinClockLimitSec(entry.metrics.elapsedSec, entry.deliveries, tuple)
              : Infinity;
            return { metrics: entry.metrics, rawBonusSec: bonus, minClockSec: minClock };
          });
          altByProfile.set(profileId, summarizeCalibrationRuns(profileId, skierMaxSpeed, scoredRuns));
        }
        const rec = recommendChapterClockLimitSec(role, altByProfile);
        return {
          tuple,
          recommendation: rec,
          casualP50: altByProfile.get('casual')?.p50MinClockSec ?? null,
          bandMidP50: altByProfile.get('band_mid')?.p50MinClockSec ?? null,
          skilledP50: altByProfile.get('skilled_2star')?.p50MinClockSec ?? null,
          skilledP90: altByProfile.get('skilled_2star')?.p90MinClockSec ?? null,
          masterP50: altByProfile.get('master_3star')?.p50MinClockSec ?? null,
          cfEasyP50: altByProfile.get('capstone_easy_forks')?.p50MinClockSec ?? null,
          cfSlowP50: altByProfile.get('capstone_slow')?.p50MinClockSec ?? null,
          cfLowP50: altByProfile.get('capstone_low_delivery')?.p50MinClockSec ?? null,
          cfWipP50: altByProfile.get('capstone_wipeout_prone')?.p50MinClockSec ?? null,
        };
      });
    }

    const recommendation =
      options.mode === 'suggest'
        ? (tupleComparisons?.[0]?.recommendation ?? recommendChapterClockLimitSec(role, byProfile))
        : null;
    const audit =
      options.mode === 'audit'
        ? evaluateChapterAudit(levelNumber, role, byProfile)
        : { passed: true, failures: [] };

    chapters.push({
      levelNumber: levelDef.levelNumber,
      levelName: levelDef.name,
      band: levelDef.band,
      role,
      skierId: levelDef.recommendedSkierId,
      skierMaxSpeedMps: skierMaxSpeed,
      currentClockLimitSec: levelDef.clockLimitSec,
      profiles: profileSummaries,
      recommendation,
      ...(tupleComparisons ? { tupleComparisons } : {}),
      audit,
    });
  }

  const freeAfter = runtime ? runtime.getFreeMemory() : null;
  const allPassed = chapters.every((c) => c.audit.passed);

  return {
    mode: options.mode,
    timeBonusTuple,
    seeds,
    levels: [...levels],
    chapters,
    allPassed,
    joltMemoryDeltaBytes:
      freeBefore !== null && freeAfter !== null ? freeBefore - freeAfter : null,
    joltActiveWorldSlotsAfter: runtime ? runtime.getActiveWorldSlotCount() : null,
    wallTimeMs: Date.now() - startMs,
  };
}
