import { clamp, degToRad } from '../core/math';
import { getSkierDef, SKIER_BADGER, SKIER_JACKALOPE } from './characters';
import {
  OFF_PISTE_THEME_ALPINE_SPIRE,
  OFF_PISTE_THEME_BOULDER_GORGE,
  OFF_PISTE_THEME_CEDAR_RIDGE,
  OFF_PISTE_THEME_FROSTBITE_RIM,
  OFF_PISTE_THEME_GLACIER_CHUTE,
  OFF_PISTE_THEME_GRANITE_SWITCHBACK,
  OFF_PISTE_THEME_MORNING_MEADOW,
  OFF_PISTE_THEME_PINECREST_CATHEDRAL,
  OFF_PISTE_THEME_RAZORBACK_PASS,
  OFF_PISTE_THEME_SUNLIT_TERRACES,
  OFF_PISTE_THEME_SUNSET_SUMMIT,
  OFF_PISTE_THEME_WHITEOUT_WALL,
} from './offPisteThemes';
import {
  DEFAULT_PACING_EXPERIMENT_MODE,
  type ChapterBeatSpec,
  type ChapterThemeDef,
  type PacingExperimentMode,
  type SkierDef,
} from './types';

export type CampaignBand = 'badger' | 'gnome' | 'fox' | 'jackalope';
export type GoalGateChoice = 'next' | 'replay' | 'restart';
export type ChapterStarCount = 0 | 1 | 2 | 3;

export interface ChapterStarRatioThresholds {
  readonly twoStar: number;
  readonly threeStar: number;
}

/**
 * Empirically calibrated `levelScore / levelMaxScore` star thresholds per difficulty band
 * (1★ = chapter completed; 2★/3★ scale down from Band 1 to Band 4 to reflect steeper pitch,
 * tighter spacing, higher airtime, and smaller courier bags).
 */
export const CHAPTER_STAR_RATIO_THRESHOLDS_BY_BAND: Readonly<
  Record<CampaignBand, ChapterStarRatioThresholds>
> = {
  badger: { twoStar: 0.28, threeStar: 0.42 },
  gnome: { twoStar: 0.25, threeStar: 0.39 },
  fox: { twoStar: 0.22, threeStar: 0.33 },
  jackalope: { twoStar: 0.19, threeStar: 0.29 },
};

/**
 * Empirically calibrated peak/p90 achievable `levelScore / levelMaxScore` fractions per
 * difficulty band from headless 60 Hz playtests (3★ sits around majority-hard p50 and
 * ~69-78% of estimated achievable max under opportunity-based fork rewards).
 */
export const CHAPTER_ESTIMATED_MAX_ACHIEVABLE_RATIO_BY_BAND: Readonly<
  Record<CampaignBand, number>
> = {
  badger: 0.55,
  gnome: 0.52,
  fox: 0.5,
  jackalope: 0.37,
};

export const CAMPAIGN_MODE_NAME = 'Alpine Journey';
export const ENDLESS_MODE_NAME = 'Endless Slopes';

/**
 * Full Day -> Night -> Day ambient cycle duration (seconds) in Endless Slopes (Free Ski).
 * Each 120s half-cycle (day -> night or night -> day) runs at ~1/2 the speed of the ~62s average campaign level.
 */
export const ENDLESS_DAY_NIGHT_CYCLE_SEC = 240;

export function computeEndlessDayNightProgress(cycleElapsedSec: number): number {
  if (!Number.isFinite(cycleElapsedSec) || cycleElapsedSec <= 0) {
    return 0;
  }
  const phase =
    (cycleElapsedSec % ENDLESS_DAY_NIGHT_CYCLE_SEC) / ENDLESS_DAY_NIGHT_CYCLE_SEC;
  return 0.5 * (1 - Math.cos(phase * Math.PI * 2));
}

export const CAMPAIGN_LEVEL_COUNT = 12;

export interface LevelDifficultyModifiers {
  readonly extraHalfWidthM: number;
  readonly pitchScale: number;
  readonly obstacleSpacingScale: number;
  readonly creaturesEnabled: boolean;
}

export interface CourierReachabilityEnvelope {
  readonly minSkier: SkierDef;
  readonly maxSkier: SkierDef;
}

export const DEFAULT_COURIER_REACHABILITY_ENVELOPE: CourierReachabilityEnvelope = {
  minSkier: SKIER_BADGER,
  maxSkier: SKIER_JACKALOPE,
};

const COURIER_ENVELOPE_CACHE = new Map<string, CourierReachabilityEnvelope>([
  [SKIER_BADGER.id, DEFAULT_COURIER_REACHABILITY_ENVELOPE],
]);

/**
 * Resolves the cached reachability courier envelope for a campaign band (or Endless default).
 * `minSkier` matches the chapter's recommended courier (floor for jump/crevasse eligibility),
 * while `maxSkier` stays anchored at least as fast as Jackalope for landing runout clearance.
 */
export function resolveBandCourierEnvelope(
  recommendedSkierId?: string | null,
): CourierReachabilityEnvelope {
  if (!recommendedSkierId) {
    return DEFAULT_COURIER_REACHABILITY_ENVELOPE;
  }
  const cached = COURIER_ENVELOPE_CACHE.get(recommendedSkierId);
  if (cached) {
    return cached;
  }
  const minSkier = getSkierDef(recommendedSkierId) ?? SKIER_BADGER;
  const existing = COURIER_ENVELOPE_CACHE.get(minSkier.id);
  if (existing) {
    COURIER_ENVELOPE_CACHE.set(recommendedSkierId, existing);
    return existing;
  }
  const maxSkier =
    minSkier.stats.maxSpeed > SKIER_JACKALOPE.stats.maxSpeed ? minSkier : SKIER_JACKALOPE;
  const envelope: CourierReachabilityEnvelope = { minSkier, maxSkier };
  COURIER_ENVELOPE_CACHE.set(minSkier.id, envelope);
  return envelope;
}

export interface CampaignLevelDef {
  readonly levelNumber: number;
  readonly id: string;
  readonly name: string;
  readonly band: CampaignBand;
  readonly theme: ChapterThemeDef;
  readonly recommendedSkierId: string;
  /** Number of playable trail segments traversed before reaching the Goal Stage. */
  readonly treeDepth: number;
  /** Optional half-width (m) for the 175 m `isLevelEntry` opening runway; defaults to `startStageId`'s midpoint half-width. */
  readonly entryHalfWidthM?: number;
  readonly startStageId: string;
  readonly allowedStageIds: readonly string[];
  /** Level-wide daylight countdown budget (seconds). */
  readonly clockLimitSec: number;
  /** Optional calibrated daylight budget used only when 'chapter-arc' or 'all' pacing mode is active. */
  readonly chapterArcClockLimitSec?: number;
  /** Optional Kishōtenketsu per-depth beat script applied when 'chapter-arc' or 'all' pacing mode is active. */
  readonly beats?: readonly ChapterBeatSpec[];
  readonly segmentLengthRangeM?: readonly [min: number, max: number];
  readonly starRatioThresholds?: ChapterStarRatioThresholds;
  readonly estimatedMaxAchievableRatio?: number;
  readonly modifiers: LevelDifficultyModifiers;
}

export function resolveLevelEntryHalfWidthM(
  entryHalfWidthM: number | undefined,
  fallbackHalfWidthM: number,
): number {
  return entryHalfWidthM !== undefined && Number.isFinite(entryHalfWidthM) && entryHalfWidthM > 0
    ? entryHalfWidthM
    : fallbackHalfWidthM;
}

export function resolveCampaignClockLimitSec(
  levelDef: Pick<CampaignLevelDef, 'clockLimitSec' | 'chapterArcClockLimitSec'>,
  pacingMode: PacingExperimentMode = DEFAULT_PACING_EXPERIMENT_MODE,
): number {
  if (
    (pacingMode === 'chapter-arc' || pacingMode === 'all') &&
    levelDef.chapterArcClockLimitSec !== undefined &&
    Number.isFinite(levelDef.chapterArcClockLimitSec) &&
    levelDef.chapterArcClockLimitSec > 0
  ) {
    return levelDef.chapterArcClockLimitSec;
  }
  return levelDef.clockLimitSec;
}

export type GoalSignBadgeShape = 'circle' | 'square' | 'diamond' | 'star';

export interface GoalSignDef {
  readonly id: string;
  readonly label: string;
  readonly badgeShape: GoalSignBadgeShape;
}

export interface GoalChoiceGateSpec {
  readonly choice: GoalGateChoice;
  readonly lateralX: number;
  readonly signId: string;
  readonly label: string;
  readonly badgeShape: GoalSignBadgeShape;
  readonly finaleSignId?: string;
  readonly finaleLabel?: string;
  readonly finaleBadgeShape?: GoalSignBadgeShape;
}

export interface GoalStageMotionTuning {
  readonly minCoastDecelMps2: number;
  readonly maxCoastDecelMps2: number;
  readonly brakeEngageDecelMps2: number;
  readonly minCoastApproachSpeedMps: number;
  readonly postTargetDecelMps2: number;
  readonly stopSnapSpeedMps: number;
  readonly glideTargetSpeedMps: number;
  readonly glideAccelMps2: number;
  readonly reGlideSpeedThresholdMps: number;
  readonly reGlideSteerThreshold: number;
  readonly reGlideDwellSec: number;
  readonly lowSpeedTurnScale: number;
  readonly lowSpeedTurnThresholdMps: number;
  readonly maxGoalYawRad: number;
  readonly lateralSoftLimitM: number;
}

export const GOAL_STAGE_LENGTH_M = 125;
export const GOAL_STAGE_HALF_WIDTH_M = 30;
export const LEVEL_ENTRY_LENGTH_M = 175;
export const GOAL_WIDEN_RAMP_M = 56;
export const CHAPTER_START_GATE_S = 28;
export const GOAL_FINISH_ARCH_S = 4;
export const GOAL_STOP_TARGET_S = 68;
export const GOAL_CHOICE_GATE_S = 125;
export const GOAL_CHOICE_GATE_HALF_WIDTH_M = 9.0;
export const GOAL_LANE_BOUNDARY_X = 9.25;
export const GOAL_SIGN_ID_PREFIX = 'goal:';
export const GOAL_CHAPTER_SIGN_ID_PREFIX = 'goal:chapter_';
export const GOAL_FINISH_SIGN_ID = 'goal:finish';

export function getChapterSignId(levelNumber: number): string {
  const safeLevel = Number.isFinite(levelNumber) ? Math.round(levelNumber) : 1;
  const clamped = clamp(safeLevel, 1, CAMPAIGN_LEVEL_COUNT);
  return `${GOAL_CHAPTER_SIGN_ID_PREFIX}${clamped}`;
}

export const GOAL_FINISH_SIGN_DEF: GoalSignDef = {
  id: GOAL_FINISH_SIGN_ID,
  label: 'Finish',
  badgeShape: 'star',
};

export const GOAL_CHOICE_GATES: readonly GoalChoiceGateSpec[] = [
  {
    choice: 'replay',
    lateralX: -18.5,
    signId: 'goal:replay',
    label: 'Replay Chapter',
    badgeShape: 'square',
  },
  {
    choice: 'next',
    lateralX: 0.0,
    signId: 'goal:next',
    label: 'Next Chapter',
    badgeShape: 'circle',
    finaleSignId: 'goal:endless',
    finaleLabel: ENDLESS_MODE_NAME,
    finaleBadgeShape: 'star',
  },
  {
    choice: 'restart',
    lateralX: 18.5,
    signId: 'goal:restart',
    label: 'Begin Again',
    badgeShape: 'diamond',
  },
];

export function resolveGoalChoiceSignId(
  choice: GoalGateChoice,
  isFinaleEndless = false,
): string {
  const spec = GOAL_CHOICE_GATES.find((gate) => gate.choice === choice);
  if (!spec) {
    return 'goal:next';
  }
  if (isFinaleEndless && spec.finaleSignId) {
    return spec.finaleSignId;
  }
  return spec.signId;
}

export const GOAL_STATIC_SIGN_DEFS: readonly GoalSignDef[] = [
  GOAL_FINISH_SIGN_DEF,
  ...GOAL_CHOICE_GATES.flatMap((gate): GoalSignDef[] => {
    const defs: GoalSignDef[] = [
      { id: gate.signId, label: gate.label, badgeShape: gate.badgeShape },
    ];
    if (gate.finaleSignId && gate.finaleLabel && gate.finaleBadgeShape) {
      defs.push({
        id: gate.finaleSignId,
        label: gate.finaleLabel,
        badgeShape: gate.finaleBadgeShape,
      });
    }
    return defs;
  }),
];

export const GOAL_CHAPTER_SIGN_DEFS: readonly GoalSignDef[] = Array.from(
  { length: CAMPAIGN_LEVEL_COUNT },
  (_, index): GoalSignDef => {
    const levelNumber = index + 1;
    return {
      id: getChapterSignId(levelNumber),
      label: `Chapter ${levelNumber}`,
      badgeShape: 'circle',
    };
  },
);

export const GOAL_SIGN_DEFS: readonly GoalSignDef[] = [
  ...GOAL_STATIC_SIGN_DEFS,
  ...GOAL_CHAPTER_SIGN_DEFS,
];

const GOAL_SIGN_DEFS_BY_ID: Readonly<Record<string, GoalSignDef>> = Object.fromEntries(
  GOAL_SIGN_DEFS.map((def) => [def.id, def]),
);

export function getGoalSignDef(id: string): GoalSignDef | undefined {
  return GOAL_SIGN_DEFS_BY_ID[id];
}

export function isGoalSignId(id: string | undefined | null): boolean {
  return Boolean(id && id.startsWith(GOAL_SIGN_ID_PREFIX));
}

export interface PushOffTuning {
  /** Max launch angle off trail forward axis (+/-35 deg stays inside Goal gate cone). */
  readonly maxLaunchAngleRad: number;
  readonly minStartSpeedMps: number;
  readonly maxStartSpeedMps: number;
  readonly keyboardStartPower: number;
  readonly minGoalSpeedMps: number;
  readonly maxGoalSpeedMps: number;
  readonly keyboardGoalPower: number;
  /** Initial velocity fraction applied immediately on launch before smooth pole-push boost. */
  readonly initialImpulseFraction: number;
  /** Duration of smooth forward acceleration from initial impulse to target launch speed. */
  readonly boostDurationSec: number;
  /** Goal Stage post-launch acceleration rate (m/s^2) up to the chosen launch speed. */
  readonly goalBoostAccelMps2: number;
  /** Maximum auto-steer magnitude while curving into the swipe launch heading. */
  readonly turnMaxSteer: number;
  /** Proportional steering gain from heading error (rad) to steer input. */
  readonly turnProportionalGain: number;
  /** Ease-in duration (seconds) so the turn ramps in naturally from straight launch. */
  readonly turnEaseInSec: number;
  /** Heading error threshold (rad) below which the push-off turn completes. */
  readonly turnCompleteThresholdRad: number;
  /** Safety timeout (seconds) ending the push-off auto-turn. */
  readonly maxTurnDurationSec: number;
  /** Manual steer magnitude above which the player immediately overrides the push-off turn. */
  readonly manualSteerOverrideThreshold: number;
}

export const PUSH_OFF_TUNING: PushOffTuning = {
  maxLaunchAngleRad: degToRad(35),
  minStartSpeedMps: 8.5,
  maxStartSpeedMps: 18.0,
  keyboardStartPower: 0.5,
  minGoalSpeedMps: 7.5,
  maxGoalSpeedMps: 16.0,
  keyboardGoalPower: 0.5,
  initialImpulseFraction: 0.62,
  boostDurationSec: 0.16,
  goalBoostAccelMps2: 24.0,
  turnMaxSteer: 0.78,
  turnProportionalGain: 2.6,
  turnEaseInSec: 0.08,
  turnCompleteThresholdRad: degToRad(0.75),
  maxTurnDurationSec: 0.9,
  manualSteerOverrideThreshold: 0.35,
};

export const GOAL_STAGE_MOTION_TUNING: GoalStageMotionTuning = {
  minCoastDecelMps2: 4.2,
  maxCoastDecelMps2: 14.5,
  brakeEngageDecelMps2: 8.5,
  minCoastApproachSpeedMps: 10.5,
  postTargetDecelMps2: 9.0,
  stopSnapSpeedMps: 0.08,
  glideTargetSpeedMps: 11.5,
  glideAccelMps2: 10.0,
  reGlideSpeedThresholdMps: 2.5,
  reGlideSteerThreshold: 0.32,
  reGlideDwellSec: 0.18,
  lowSpeedTurnScale: 0.35,
  lowSpeedTurnThresholdMps: 3.0,
  maxGoalYawRad: degToRad(65),
  lateralSoftLimitM: 27.5,
};

export interface LevelTransitionTuning {
  readonly timeoutClosingSec: number;
  readonly timeoutHoldSec: number;
  readonly timeoutOpeningSec: number;
  readonly timeoutDismissSec: number;
  readonly whiteoutTouchdownResidual: number;
  readonly whiteoutClearAfterDepartSec: number;
  readonly angelDropHeightM: number;
  readonly angelDepartSec: number;
  readonly dawnSweepDurationSec: number;
  readonly dawnSweepClockGraceSec: number;
  readonly arrivalBannerDurationSec: number;
  readonly continueBannerEnterSec: number;
}

export const LEVEL_TRANSITION_TUNING: LevelTransitionTuning = {
  timeoutClosingSec: 1.45,
  timeoutHoldSec: 0.50,
  timeoutOpeningSec: 2.60,
  timeoutDismissSec: 0.45,
  whiteoutTouchdownResidual: 0.36,
  whiteoutClearAfterDepartSec: 0.35,
  angelDropHeightM: 11.2,
  angelDepartSec: 1.65,
  dawnSweepDurationSec: 2.6,
  dawnSweepClockGraceSec: 1.4,
  arrivalBannerDurationSec: 3.1,
  continueBannerEnterSec: 1.35,
};

export const CAMPAIGN_LEVELS: readonly CampaignLevelDef[] = [
  // Band 1: Badger (Levels 1-3)
  {
    levelNumber: 1,
    id: 'level-1',
    name: 'Morning Meadow',
    band: 'badger',
    theme: OFF_PISTE_THEME_MORNING_MEADOW,
    recommendedSkierId: 'skier_badger',
    treeDepth: 7,
    entryHalfWidthM: 21,
    startStageId: 'meadow-bowl',
    allowedStageIds: ['meadow-bowl', 'meadow-cruiser'],
    clockLimitSec: 98,
    chapterArcClockLimitSec: 102,
    beats: [
      {
        depth: 1,
        role: 'ki',
        label: 'Ki: Sunlit Meadow & Cabin Welcome',
        preferredStageId: 'meadow-bowl',
        preferredMacroFeature: 'none',
        preferredSetpiece: 'twin_lane_cabin',
        pitchScaleMult: 1.0,
        obstacleSpacingMult: 1.12,
        presentDensityMult: 1.08,
        deliveryCadenceMult: 0.95,
      },
      {
        depth: 2,
        role: 'sho',
        label: 'Shō: Meadow Carve & Berm Flow',
        preferredStageId: 'meadow-bowl',
        preferredMacroFeature: 'sideSpur',
        preferredSpurTheme: 'powderGully',
        preferredSetpiece: 'berm_apex_ribbon',
        forceBankedBerm: true,
        pitchScaleMult: 1.02,
        obstacleSpacingMult: 1.08,
        presentDensityMult: 1.1,
      },
      {
        depth: 3,
        role: 'ten',
        label: 'Ten: Twin-Lane Valley Challenge',
        preferredStageId: 'meadow-cruiser',
        preferredMacroFeature: 'islandDivider',
        preferredSetpiece: 'forest_slalom_weave',
        pitchScaleMult: 1.04,
        obstacleSpacingMult: 1.05,
        presentDensityMult: 1.12,
      },
      {
        depth: 4,
        role: 'ketsu',
        label: 'Ketsu: Powder Gully Twist & Finish Sprint',
        preferredStageId: 'meadow-cruiser',
        preferredMacroFeature: 'sideSpur',
        preferredSpurTheme: 'powderGully',
        preferredSetpiece: 'slalom_kicker_combo',
        forceBankedBerm: true,
        pitchScaleMult: 1.02,
        obstacleSpacingMult: 1.08,
        rampChanceMult: 1.3,
        presentDensityMult: 1.12,
      },
    ],
    modifiers: {
      extraHalfWidthM: 0.0,
      pitchScale: 0.78,
      obstacleSpacingScale: 1.75,
      creaturesEnabled: false,
    },
  },
  {
    levelNumber: 2,
    id: 'level-2',
    name: 'Pinecrest Trail',
    band: 'badger',
    theme: OFF_PISTE_THEME_PINECREST_CATHEDRAL,
    recommendedSkierId: 'skier_badger',
    treeDepth: 8,
    entryHalfWidthM: 10,
    startStageId: 'pinecrest-trail',
    allowedStageIds: ['pinecrest-glade', 'pinecrest-trail'],
    clockLimitSec: 102,
    chapterArcClockLimitSec: 106,
    modifiers: {
      extraHalfWidthM: 0.0,
      pitchScale: 0.84,
      obstacleSpacingScale: 1.55,
      creaturesEnabled: false,
    },
  },
  {
    levelNumber: 3,
    id: 'level-3',
    name: 'Sunlit Valley',
    band: 'badger',
    theme: OFF_PISTE_THEME_SUNLIT_TERRACES,
    recommendedSkierId: 'skier_badger',
    treeDepth: 9,
    entryHalfWidthM: 10,
    startStageId: 'sunlit-valley',
    allowedStageIds: ['sunlit-basin', 'sunlit-valley', 'sunlit-cut'],
    clockLimitSec: 104,
    chapterArcClockLimitSec: 108,
    modifiers: {
      extraHalfWidthM: 0.0,
      pitchScale: 0.90,
      obstacleSpacingScale: 1.38,
      creaturesEnabled: true,
    },
  },
  // Band 2: Gnome (Levels 4-6)
  {
    levelNumber: 4,
    id: 'level-4',
    name: 'Cedar Ridge',
    band: 'gnome',
    theme: OFF_PISTE_THEME_CEDAR_RIDGE,
    recommendedSkierId: 'skier_gnome',
    treeDepth: 9,
    entryHalfWidthM: 17,
    startStageId: 'cedar-ridge',
    allowedStageIds: ['cedar-hollow', 'cedar-ridge', 'cedar-gully'],
    clockLimitSec: 98,
    chapterArcClockLimitSec: 104,
    modifiers: {
      extraHalfWidthM: 0.0,
      pitchScale: 0.95,
      obstacleSpacingScale: 1.24,
      creaturesEnabled: true,
    },
  },
  {
    levelNumber: 5,
    id: 'level-5',
    name: 'Granite Switchback',
    band: 'gnome',
    theme: OFF_PISTE_THEME_GRANITE_SWITCHBACK,
    recommendedSkierId: 'skier_gnome',
    treeDepth: 10,
    entryHalfWidthM: 13.5,
    startStageId: 'granite-switchback',
    allowedStageIds: ['switchback-bench', 'granite-switchback', 'switchback-drop'],
    clockLimitSec: 102,
    chapterArcClockLimitSec: 108,
    modifiers: {
      extraHalfWidthM: 0.0,
      pitchScale: 0.98,
      obstacleSpacingScale: 1.12,
      creaturesEnabled: true,
    },
  },
  {
    levelNumber: 6,
    id: 'level-6',
    name: 'Gorge Descent',
    band: 'gnome',
    theme: OFF_PISTE_THEME_BOULDER_GORGE,
    recommendedSkierId: 'skier_gnome',
    treeDepth: 11,
    entryHalfWidthM: 10.5,
    startStageId: 'gorge-descent',
    allowedStageIds: ['gorge-runout', 'gorge-descent', 'gorge-crevasse'],
    clockLimitSec: 104,
    chapterArcClockLimitSec: 110,
    beats: [
      {
        depth: 1,
        role: 'ki',
        label: 'Ki: Canyon Entrance Slalom',
        preferredStageId: 'gorge-descent',
        preferredMacroFeature: 'islandDivider',
        preferredSetpiece: 'forest_slalom_weave',
        pitchScaleMult: 0.96,
        obstacleSpacingMult: 1.12,
        presentDensityMult: 1.06,
      },
      {
        depth: 2,
        role: 'sho',
        label: 'Shō: Banked Berm & Tree Halfpipe',
        preferredStageId: 'gorge-descent',
        preferredMacroFeature: 'sideSpur',
        preferredSpurTheme: 'treeHalfpipe',
        preferredSetpiece: 'berm_apex_ribbon',
        forceBankedBerm: true,
        pitchScaleMult: 1.0,
        obstacleSpacingMult: 1.02,
        rampChanceMult: 1.2,
        presentDensityMult: 1.1,
      },
      {
        depth: 3,
        role: 'ten',
        label: 'Ten: Crevasse Gorge Crossing',
        preferredStageId: 'gorge-crevasse',
        preferredMacroFeature: 'crevasse',
        preferredCrevasseCrossing: 'bridge',
        preferredSetpiece: 'crevasse_vista_sprint',
        pitchScaleMult: 1.0,
        obstacleSpacingMult: 1.05,
        presentDensityMult: 1.12,
      },
      {
        depth: 4,
        role: 'ketsu',
        label: 'Ketsu: Sunlit Valley Resolution',
        preferredStageId: 'gorge-runout',
        preferredMacroFeature: 'none',
        preferredSetpiece: 'slalom_kicker_combo',
        pitchScaleMult: 0.98,
        obstacleSpacingMult: 1.22,
        rampChanceMult: 1.35,
        presentDensityMult: 1.15,
        deliveryCadenceMult: 0.9,
      },
    ],
    modifiers: {
      extraHalfWidthM: 0.0,
      pitchScale: 1.00,
      obstacleSpacingScale: 1.04,
      creaturesEnabled: true,
    },
  },
  // Band 3: Fox (Levels 7-9)
  {
    levelNumber: 7,
    id: 'level-7',
    name: 'Alpine Spire',
    band: 'fox',
    theme: OFF_PISTE_THEME_ALPINE_SPIRE,
    recommendedSkierId: 'skier_fox',
    treeDepth: 11,
    entryHalfWidthM: 16.5,
    startStageId: 'alpine-spire',
    allowedStageIds: ['spire-traverse', 'alpine-spire', 'spire-plunge'],
    clockLimitSec: 102,
    chapterArcClockLimitSec: 108,
    modifiers: {
      extraHalfWidthM: 0.0,
      pitchScale: 1.02,
      obstacleSpacingScale: 0.96,
      creaturesEnabled: true,
    },
  },
  {
    levelNumber: 8,
    id: 'level-8',
    name: 'Glacier Chute',
    band: 'fox',
    theme: OFF_PISTE_THEME_GLACIER_CHUTE,
    recommendedSkierId: 'skier_fox',
    treeDepth: 12,
    entryHalfWidthM: 10,
    startStageId: 'glacier-chute',
    allowedStageIds: ['glacier-moraine', 'glacier-chute', 'glacier-squall'],
    clockLimitSec: 108,
    chapterArcClockLimitSec: 114,
    modifiers: {
      extraHalfWidthM: 0.0,
      pitchScale: 1.05,
      obstacleSpacingScale: 0.91,
      creaturesEnabled: true,
    },
  },
  {
    levelNumber: 9,
    id: 'level-9',
    name: 'Frostbite Run',
    band: 'fox',
    theme: OFF_PISTE_THEME_FROSTBITE_RIM,
    recommendedSkierId: 'skier_fox',
    treeDepth: 13,
    entryHalfWidthM: 10,
    startStageId: 'frostbite-run',
    allowedStageIds: ['frostbite-ledge', 'frostbite-run', 'frostbite-crevasse'],
    clockLimitSec: 110,
    chapterArcClockLimitSec: 116,
    modifiers: {
      extraHalfWidthM: 0.0,
      pitchScale: 1.08,
      obstacleSpacingScale: 0.86,
      creaturesEnabled: true,
    },
  },
  // Band 4: Jackalope (Levels 10-12)
  {
    levelNumber: 10,
    id: 'level-10',
    name: 'Razorback Pass',
    band: 'jackalope',
    theme: OFF_PISTE_THEME_RAZORBACK_PASS,
    recommendedSkierId: 'skier_jackalope',
    treeDepth: 13,
    entryHalfWidthM: 10,
    startStageId: 'razorback-pass',
    allowedStageIds: ['razorback-shelf', 'razorback-pass', 'razorback-storm'],
    clockLimitSec: 115,
    chapterArcClockLimitSec: 118,
    modifiers: {
      extraHalfWidthM: 0.0,
      pitchScale: 1.10,
      obstacleSpacingScale: 0.82,
      creaturesEnabled: true,
    },
  },
  {
    levelNumber: 11,
    id: 'level-11',
    name: 'Whiteout Wall',
    band: 'jackalope',
    theme: OFF_PISTE_THEME_WHITEOUT_WALL,
    recommendedSkierId: 'skier_jackalope',
    treeDepth: 14,
    entryHalfWidthM: 17,
    startStageId: 'whiteout-wall',
    allowedStageIds: ['whiteout-ice', 'whiteout-wall'],
    clockLimitSec: 120,
    chapterArcClockLimitSec: 122,
    modifiers: {
      extraHalfWidthM: 0.0,
      pitchScale: 1.13,
      obstacleSpacingScale: 0.78,
      creaturesEnabled: true,
    },
  },
  {
    levelNumber: 12,
    id: 'level-12',
    name: 'Sunset Summit',
    band: 'jackalope',
    theme: OFF_PISTE_THEME_SUNSET_SUMMIT,
    recommendedSkierId: 'skier_jackalope',
    treeDepth: 15,
    entryHalfWidthM: 15,
    startStageId: 'sunset-summit',
    allowedStageIds: ['summit-crevasse', 'sunset-summit'],
    clockLimitSec: 135,
    chapterArcClockLimitSec: 135,
    beats: [
      {
        depth: 1,
        role: 'ki',
        label: 'Ki: Summit Ridge Launch',
        preferredStageId: 'sunset-summit',
        preferredMacroFeature: 'islandDivider',
        preferredSetpiece: 'forest_slalom_weave',
        pitchScaleMult: 0.94,
        obstacleSpacingMult: 1.18,
        presentDensityMult: 1.06,
      },
      {
        depth: 2,
        role: 'sho',
        label: 'Shō: Glacial Banked S-Carve',
        preferredStageId: 'sunset-summit',
        preferredMacroFeature: 'sideSpur',
        preferredSpurTheme: 'treeHalfpipe',
        preferredSetpiece: 'berm_apex_ribbon',
        forceBankedBerm: true,
        pitchScaleMult: 0.97,
        obstacleSpacingMult: 1.1,
        presentDensityMult: 1.08,
      },
      {
        depth: 3,
        role: 'sho',
        label: 'Shō: Ridge Kicker Escalation',
        preferredStageId: 'sunset-summit',
        preferredMacroFeature: 'none',
        preferredSetpiece: 'slalom_kicker_combo',
        forceBankedBerm: true,
        pitchScaleMult: 0.98,
        obstacleSpacingMult: 1.08,
        rampChanceMult: 1.45,
        presentDensityMult: 1.1,
      },
      {
        depth: 4,
        role: 'ten',
        label: 'Ten: Abyss Bridge Confrontation',
        preferredStageId: 'summit-crevasse',
        preferredMacroFeature: 'crevasse',
        preferredCrevasseCrossing: 'bridge',
        preferredSetpiece: 'crevasse_vista_sprint',
        pitchScaleMult: 0.98,
        obstacleSpacingMult: 1.12,
        presentDensityMult: 1.12,
      },
      {
        depth: 5,
        role: 'ten',
        label: 'Ten: Twin-Line Finale Gauntlet',
        preferredStageId: 'sunset-summit',
        preferredMacroFeature: 'sideSpur',
        preferredSpurTheme: 'powderGully',
        preferredSetpiece: 'twin_lane_cabin',
        pitchScaleMult: 0.96,
        obstacleSpacingMult: 1.1,
        presentDensityMult: 1.14,
        deliveryCadenceMult: 0.9,
      },
      {
        depth: 6,
        role: 'ketsu',
        label: 'Ketsu: Golden Summit Finale Sprint',
        preferredStageId: 'sunset-summit',
        preferredMacroFeature: 'none',
        preferredSetpiece: 'slalom_kicker_combo',
        pitchScaleMult: 0.94,
        obstacleSpacingMult: 1.28,
        rampChanceMult: 1.4,
        presentDensityMult: 1.15,
        deliveryCadenceMult: 0.88,
      },
    ],
    modifiers: {
      extraHalfWidthM: 0.0,
      pitchScale: 1.16,
      obstacleSpacingScale: 0.74,
      creaturesEnabled: true,
    },
  },
];

export function getCampaignLevelDef(levelNumber: number): CampaignLevelDef | undefined {
  if (!Number.isInteger(levelNumber) || levelNumber < 1 || levelNumber > CAMPAIGN_LEVELS.length) {
    return undefined;
  }
  return CAMPAIGN_LEVELS[levelNumber - 1];
}

export function getAllCampaignLevels(): readonly CampaignLevelDef[] {
  return CAMPAIGN_LEVELS;
}

export function resolveChapterStarThresholds(
  levelNumber: number,
): ChapterStarRatioThresholds {
  const def = getCampaignLevelDef(Math.round(levelNumber));
  return def?.starRatioThresholds ?? CHAPTER_STAR_RATIO_THRESHOLDS_BY_BAND[def?.band ?? 'badger'];
}

export function resolveChapterEstimatedMaxAchievableRatio(
  levelNumber?: number | null,
): number {
  const def =
    levelNumber !== null && levelNumber !== undefined && Number.isFinite(levelNumber)
      ? getCampaignLevelDef(Math.round(levelNumber))
      : undefined;
  const override = def?.estimatedMaxAchievableRatio;
  if (override !== undefined && Number.isFinite(override) && override > 0 && override <= 1) {
    return override;
  }
  return CHAPTER_ESTIMATED_MAX_ACHIEVABLE_RATIO_BY_BAND[def?.band ?? 'badger'];
}

export function computeChapterScoreRatio(
  levelScore: number,
  levelMaxScore: number,
  levelNumber?: number,
): number {
  if (!Number.isFinite(levelScore) || levelScore <= 0) {
    return 0;
  }
  const treeDepth =
    levelNumber !== undefined && Number.isFinite(levelNumber)
      ? (getCampaignLevelDef(Math.round(levelNumber))?.treeDepth ?? 7)
      : 7;
  const denom =
    Number.isFinite(levelMaxScore) && levelMaxScore > 0
      ? levelMaxScore
      : Math.max(2500, 1500 * treeDepth);
  return clamp(levelScore / denom, 0, 1);
}

export function evaluateChapterStars(
  levelScore: number,
  levelMaxScore: number,
  levelNumber: number,
  completed = true,
): ChapterStarCount {
  if (!completed) {
    return 0;
  }
  const ratio = computeChapterScoreRatio(levelScore, levelMaxScore, levelNumber);
  const thresholds = resolveChapterStarThresholds(levelNumber);
  if (ratio >= thresholds.threeStar) {
    return 3;
  }
  if (ratio >= thresholds.twoStar) {
    return 2;
  }
  return 1;
}

/**
 * Resolves lateral position across the Goal Stage choice lane plane (s >= GOAL_CHOICE_GATE_S):
 * - Left lane (< -9.25 m) -> Replay Level
 * - Center lane ([-9.25 m, +9.25 m]) -> Next Level (or Endless Slopes on Level 12)
 * - Right lane (> +9.25 m) -> Restart from Level 1
 */
export function resolveGoalGateChoice(lateralX: number): GoalGateChoice {
  if (!Number.isFinite(lateralX)) return 'next';
  if (lateralX < -GOAL_LANE_BOUNDARY_X) return 'replay';
  if (lateralX > GOAL_LANE_BOUNDARY_X) return 'restart';
  return 'next';
}
