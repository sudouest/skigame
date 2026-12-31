import {
  BASE_STAGES,
  DEFAULT_ENTRY_STAGE_ID,
  DEFAULT_STAGE_ID,
  deriveStage,
  GOAL_STAGE_ID,
  STAGE_BLIZZARD_RIDGE,
  STAGE_GOAL_BASIN,
  STAGE_GRANITE_GORGE,
  STAGE_ICY_BLACK,
  STAGE_IDS,
  STAGE_ORDER,
  STAGE_POWDER_BOWL,
  STAGE_SUNNY_BLUE,
  WEATHER_BLIZZARD,
  WEATHER_CRISP_MOUNTAIN,
  WEATHER_PROFILES,
  WEATHER_SUNNY,
  type PlayableStageId,
} from './baseStages';
import { CAMPAIGN_STAGES, CAMPAIGN_STAGES_BY_ID } from './campaignStages';
import type {
  StageDef,
  StageRockStyle,
  StageTerrainFeaturesSpec,
  StageTightTurnsSpec,
} from './types';

export {
  BASE_STAGES,
  CAMPAIGN_STAGES,
  DEFAULT_ENTRY_STAGE_ID,
  DEFAULT_STAGE_ID,
  deriveStage,
  GOAL_STAGE_ID,
  STAGE_BLIZZARD_RIDGE,
  STAGE_GOAL_BASIN,
  STAGE_GRANITE_GORGE,
  STAGE_ICY_BLACK,
  STAGE_IDS,
  STAGE_ORDER,
  STAGE_POWDER_BOWL,
  STAGE_SUNNY_BLUE,
  WEATHER_BLIZZARD,
  WEATHER_CRISP_MOUNTAIN,
  WEATHER_PROFILES,
  WEATHER_SUNNY,
  type PlayableStageId,
};

export const STAGES: Readonly<Record<string, StageDef>> = {
  [STAGE_POWDER_BOWL.id]: STAGE_POWDER_BOWL,
  [STAGE_SUNNY_BLUE.id]: STAGE_SUNNY_BLUE,
  [STAGE_GRANITE_GORGE.id]: STAGE_GRANITE_GORGE,
  [STAGE_ICY_BLACK.id]: STAGE_ICY_BLACK,
  [STAGE_BLIZZARD_RIDGE.id]: STAGE_BLIZZARD_RIDGE,
  ...CAMPAIGN_STAGES_BY_ID,
};

const SPECIAL_STAGES: Readonly<Record<string, StageDef>> = {
  [GOAL_STAGE_ID]: STAGE_GOAL_BASIN,
};

export function getStageDef(id: string): StageDef | undefined {
  return STAGES[id] ?? SPECIAL_STAGES[id];
}

export function resolveStageRockStyle(stage: StageDef | undefined): StageRockStyle {
  if (!stage) return 'boulder';
  return stage.layout.scenery.rockStyle ?? (stage.difficulty === 'black' ? 'spiky' : 'boulder');
}

export function sanitizeNonNegativeWeight(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
}

export function sanitizeUnitProbability(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return 0;
  return value >= 1 ? 1 : value;
}

export function isValidStageTerrainFeaturesSpec(
  spec: StageTerrainFeaturesSpec | undefined,
): boolean {
  if (spec === undefined) return true;
  const checkProb = (v: number | undefined): boolean =>
    v === undefined || (Number.isFinite(v) && v >= 0 && v <= 1);
  const checkWeight = (v: number | undefined): boolean =>
    v === undefined || (Number.isFinite(v) && v >= 0);

  if (!checkProb(spec.bankedBermChance)) {
    return false;
  }

  if (
    spec.crevasseCrossing !== undefined &&
    spec.crevasseCrossing !== 'any' &&
    spec.crevasseCrossing !== 'bridgeOnly'
  ) {
    return false;
  }

  const mw = spec.macroFeatureWeights;
  if (
    mw !== undefined &&
    (!checkWeight(mw.none) ||
      !checkWeight(mw.islandDivider) ||
      !checkWeight(mw.crevasse) ||
      !checkWeight(mw.sideSpur) ||
      !checkWeight(mw.halfpipe))
  ) {
    return false;
  }

  const sp = spec.sideSpurThemeWeights;
  if (sp !== undefined && (!checkWeight(sp.treeHalfpipe) || !checkWeight(sp.powderGully))) {
    return false;
  }

  return true;
}

export function isValidStageTightTurnsSpec(spec: StageTightTurnsSpec | undefined): boolean {
  if (spec === undefined) return true;
  const checkRange = (
    pair: readonly [number, number],
    lo: number,
    hi: number,
    strictLo = false,
  ): boolean => {
    const [min, max] = pair;
    if (!Number.isFinite(min) || !Number.isFinite(max)) return false;
    if (strictLo ? min <= lo : min < lo) return false;
    return min <= max && max <= hi;
  };

  if (!checkRange(spec.peakClampFrac, 0, 0.98, true)) return false;
  if (!checkRange(spec.sCurveSwingDeg, 10, 46)) return false;
  if (
    !checkRange(spec.sCurveCountRange, 2, 6) ||
    !Number.isInteger(spec.sCurveCountRange[0]) ||
    !Number.isInteger(spec.sCurveCountRange[1])
  ) {
    return false;
  }
  if (!checkRange(spec.sharpTurnDeg, 30, 100)) return false;

  if (
    spec.pinchCurvatureRetention !== undefined &&
    (!Number.isFinite(spec.pinchCurvatureRetention) ||
      spec.pinchCurvatureRetention < 0 ||
      spec.pinchCurvatureRetention > 1)
  ) {
    return false;
  }

  const mw = spec.motifWeights;
  const keys = ['sCurveChain', 'sharpCorner', 'compoundSwitchback', 'sweeping'] as const;
  let weightSum = 0;
  for (const key of keys) {
    const w = mw[key];
    if (w !== undefined) {
      if (!Number.isFinite(w) || w < 0) return false;
      weightSum += w;
    }
  }
  return weightSum > 0;
}

/** Returns the 5 canonical Endless Slopes base stages (matching `STAGE_ORDER`). */
export function getAllStages(): readonly StageDef[] {
  return [
    STAGE_POWDER_BOWL,
    STAGE_SUNNY_BLUE,
    STAGE_GRANITE_GORGE,
    STAGE_ICY_BLACK,
    STAGE_BLIZZARD_RIDGE,
  ];
}

const ALL_REGISTERED_STAGES: readonly StageDef[] = [...BASE_STAGES, ...CAMPAIGN_STAGES];

/** Returns all 37 registered playable stages (5 Endless base + 32 dedicated campaign stages). */
export function getAllRegisteredStages(): readonly StageDef[] {
  return ALL_REGISTERED_STAGES;
}
