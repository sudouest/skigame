import {
  deriveStage,
  STAGE_BLIZZARD_RIDGE,
  STAGE_GRANITE_GORGE,
  STAGE_ICY_BLACK,
  STAGE_POWDER_BOWL,
  STAGE_SUNNY_BLUE,
} from './baseStages';
import { getRampDef } from './hazards';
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
import type {
  ChapterThemeDef,
  RampTier,
  StageDef,
  StageLayoutConfig,
  StageMacroFeatureWeights,
  StageNarrowPinchSpec,
  StageRampRule,
  StageSideSpurThemeWeights,
  StageSpawnRule,
  StageTerrainFeaturesSpec,
  StageTerrainProfile,
  StageTightTurnsSpec,
} from './types';

const WIDTH_EXTRA_WIDE: readonly [number, number] = [19, 23];
const WIDTH_WIDE: readonly [number, number] = [15.5, 19.5];
const WIDTH_MED_WIDE: readonly [number, number] = [13.5, 16.5];
const WIDTH_MEDIUM: readonly [number, number] = [12, 14.5];
const WIDTH_NARROW_GENTLE: readonly [number, number] = [9.5, 12];
const WIDTH_NARROW: readonly [number, number] = [9, 11.5];
const WIDTH_NARROW_TIGHT: readonly [number, number] = [8.5, 11];

const PINCH_TIGHT: StageNarrowPinchSpec = {
  minHalfWidth: [3.0, 3.5],
  spanM: [90, 130],
  countRange: [1, 2],
  rampM: 28,
};
const PINCH_MODERATE: StageNarrowPinchSpec = {
  minHalfWidth: [3.2, 3.8],
  spanM: [85, 125],
  countRange: [1, 2],
  rampM: 28,
};
const PINCH_CANYON: StageNarrowPinchSpec = {
  minHalfWidth: [3.5, 4.0],
  spanM: [80, 115],
  countRange: [1, 2],
  rampM: 28,
};

const TIGHT_TURNS_CRISP: StageTightTurnsSpec = {
  motifWeights: { sCurveChain: 0.38, sharpCorner: 0.28, compoundSwitchback: 0.20, sweeping: 0.14 },
  peakClampFrac: [0.62, 0.74],
  sCurveSwingDeg: [27, 35],
  sCurveCountRange: [3, 5],
  sharpTurnDeg: [64, 76],
  pinchCurvatureRetention: 0.68,
};

const TIGHT_TURNS_CANYON: StageTightTurnsSpec = {
  motifWeights: { sCurveChain: 0.34, sharpCorner: 0.32, compoundSwitchback: 0.24, sweeping: 0.10 },
  peakClampFrac: [0.68, 0.80],
  sCurveSwingDeg: [28, 37],
  sCurveCountRange: [3, 5],
  sharpTurnDeg: [70, 84],
  pinchCurvatureRetention: 0.72,
};

const TIGHT_TURNS_ALPINE: StageTightTurnsSpec = {
  motifWeights: { sCurveChain: 0.30, sharpCorner: 0.34, compoundSwitchback: 0.28, sweeping: 0.08 },
  peakClampFrac: [0.72, 0.83],
  sCurveSwingDeg: [30, 40],
  sCurveCountRange: [3, 5],
  sharpTurnDeg: [72, 84],
  pinchCurvatureRetention: 0.76,
};

const TIGHT_TURNS_SUMMIT: StageTightTurnsSpec = {
  motifWeights: { sCurveChain: 0.28, sharpCorner: 0.38, compoundSwitchback: 0.28, sweeping: 0.06 },
  peakClampFrac: [0.76, 0.86],
  sCurveSwingDeg: [32, 42],
  sCurveCountRange: [3, 5],
  sharpTurnDeg: [76, 88],
  pinchCurvatureRetention: 0.80,
};

const MACRO_NONE_ONLY: StageMacroFeatureWeights = { none: 1 };
const SPUR_POWDER_GULLY_ONLY: StageSideSpurThemeWeights = { powderGully: 1, treeHalfpipe: 0 };

function withoutObstacle(
  baseStage: StageDef,
  excludedTargetId: string,
): readonly StageSpawnRule[] {
  const kept = baseStage.layout.obstacles.filter(
    (rule) => rule.targetId !== excludedTargetId && rule.weight > 0,
  );
  const sum = kept.reduce((acc, rule) => acc + rule.weight, 0);
  if (sum <= 0) return [];
  return kept.map((rule) => ({ ...rule, weight: rule.weight / sum }));
}

function withoutRampTier(
  baseStage: StageDef,
  excludedTier: RampTier,
): readonly StageRampRule[] {
  const kept = (baseStage.layout.ramps ?? []).filter(
    (rule) => rule.weight > 0 && getRampDef(rule.rampId)?.tier !== excludedTier,
  );
  const sum = kept.reduce((acc, rule) => acc + rule.weight, 0);
  if (sum <= 0) return [];
  return kept.map((rule) => ({ ...rule, weight: rule.weight / sum }));
}

function withPresentWeightShift(
  baseStage: StageDef,
  fromTargetId: string,
  toTargetId: string,
  delta: number,
): readonly StageSpawnRule[] {
  return baseStage.layout.presents.map((rule) => {
    if (rule.targetId === fromTargetId) {
      return { ...rule, weight: rule.weight - delta };
    }
    if (rule.targetId === toTargetId) {
      return { ...rule, weight: rule.weight + delta };
    }
    return rule;
  });
}

function scaleNonCrevasseWeights(
  mw: StageMacroFeatureWeights,
  targetSum: number,
  crevasse: number,
): StageMacroFeatureWeights {
  const wNone = mw.none && mw.none > 0 ? mw.none : 0;
  const wDivider = mw.islandDivider && mw.islandDivider > 0 ? mw.islandDivider : 0;
  const wHalfpipe = mw.halfpipe && mw.halfpipe > 0 ? mw.halfpipe : 0;
  const wSideSpur = mw.sideSpur && mw.sideSpur > 0 ? mw.sideSpur : 0;
  const nonCrevasseSum = wNone + wDivider + wHalfpipe + wSideSpur;
  if (nonCrevasseSum <= 0) {
    return { crevasse };
  }
  const scale = targetSum / nonCrevasseSum;
  return {
    ...(wNone > 0 ? { none: wNone * scale } : {}),
    ...(wDivider > 0 ? { islandDivider: wDivider * scale } : {}),
    ...(wHalfpipe > 0 ? { halfpipe: wHalfpipe * scale } : {}),
    ...(wSideSpur > 0 ? { sideSpur: wSideSpur * scale } : {}),
    crevasse,
  };
}

function withoutCrevasses(baseStage: StageDef): Partial<StageTerrainFeaturesSpec> | undefined {
  const mw = baseStage.terrainFeatures?.macroFeatureWeights;
  if (!mw || !(mw.crevasse && mw.crevasse > 0)) {
    return undefined;
  }
  return {
    macroFeatureWeights: scaleNonCrevasseWeights(mw, 1, 0),
  };
}

function withGuaranteedCrevasse(): Partial<StageTerrainFeaturesSpec> {
  return {
    macroFeatureWeights: {
      crevasse: 1,
    },
  };
}

interface ChapterStageEntry {
  readonly baseStage: StageDef;
  readonly id: string;
  readonly name: string;
  readonly shortName: string;
  readonly subtitle: string;
  readonly terrain: Partial<StageTerrainProfile>;
  readonly layout?: Partial<StageLayoutConfig>;
  readonly terrainFeatures?: Partial<StageTerrainFeaturesSpec>;
  readonly forkTargets: readonly string[];
  readonly crevassePolicy?: 'none' | 'guaranteed';
}

function defineChapterStages(
  theme: ChapterThemeDef,
  entries: readonly ChapterStageEntry[],
  defaultTerrainFeatures?: Partial<StageTerrainFeaturesSpec>,
): readonly StageDef[] {
  return entries.map((entry) => {
    const crevasseOverride =
      entry.crevassePolicy === 'guaranteed'
        ? withGuaranteedCrevasse()
        : withoutCrevasses(entry.baseStage);
    const mergedNonCrevasse =
      defaultTerrainFeatures && entry.terrainFeatures
        ? { ...defaultTerrainFeatures, ...entry.terrainFeatures }
        : (entry.terrainFeatures ?? defaultTerrainFeatures);
    const terrainFeatures =
      entry.crevassePolicy === 'guaranteed'
        ? entry.terrainFeatures
          ? { ...entry.terrainFeatures, ...crevasseOverride }
          : crevasseOverride
        : crevasseOverride && mergedNonCrevasse
          ? { ...crevasseOverride, ...mergedNonCrevasse }
          : (mergedNonCrevasse ?? crevasseOverride);
    return deriveStage(entry.baseStage, {
      id: entry.id,
      name: entry.name,
      shortName: entry.shortName,
      subtitle: entry.subtitle,
      chapterTheme: theme,
      terrain: entry.terrain,
      ...(entry.layout ? { layout: entry.layout } : {}),
      terrainFeatures,
      forkTargets: entry.forkTargets,
    });
  });
}

const FEATURES_CH04_CEDAR_RIDGE: Partial<StageTerrainFeaturesSpec> = {
  macroFeatureWeights: { islandDivider: 0.12, sideSpur: 0.58, none: 0.3 },
  sideSpurThemeWeights: { treeHalfpipe: 0.8, powderGully: 0.2 },
  bankedBermChance: 0.55,
};
const FEATURES_CH05_GRANITE_SWITCHBACK: Partial<StageTerrainFeaturesSpec> = {
  macroFeatureWeights: { islandDivider: 0.5, sideSpur: 0.25, none: 0.25 },
  sideSpurThemeWeights: { treeHalfpipe: 0.65, powderGully: 0.35 },
  bankedBermChance: 0.6,
};
const FEATURES_CH06_GORGE_DESCENT: Partial<StageTerrainFeaturesSpec> = {
  macroFeatureWeights: { islandDivider: 0.35, sideSpur: 0.35, none: 0.3 },
  sideSpurThemeWeights: { treeHalfpipe: 0.55, powderGully: 0.45 },
  bankedBermChance: 0.38,
};
const FEATURES_CH07_ALPINE_SPIRE: Partial<StageTerrainFeaturesSpec> = {
  macroFeatureWeights: { islandDivider: 0.13, sideSpur: 0.45, none: 0.42 },
  sideSpurThemeWeights: { treeHalfpipe: 0.35, powderGully: 0.65 },
  bankedBermChance: 0.62,
};
const FEATURES_CH08_GLACIER_CHUTE: Partial<StageTerrainFeaturesSpec> = {
  macroFeatureWeights: { islandDivider: 0.52, sideSpur: 0.24, none: 0.24 },
  sideSpurThemeWeights: { treeHalfpipe: 0.75, powderGully: 0.25 },
  bankedBermChance: 0.22,
};
const FEATURES_CH09_FROSTBITE_RUN: Partial<StageTerrainFeaturesSpec> = {
  macroFeatureWeights: { islandDivider: 0.18, sideSpur: 0.45, none: 0.37 },
  sideSpurThemeWeights: { treeHalfpipe: 0.75, powderGully: 0.25 },
  bankedBermChance: 0.65,
};
const FEATURES_CH10_RAZORBACK_PASS: Partial<StageTerrainFeaturesSpec> = {
  macroFeatureWeights: { islandDivider: 0.44, sideSpur: 0.18, none: 0.38 },
  sideSpurThemeWeights: { treeHalfpipe: 0.3, powderGully: 0.7 },
  bankedBermChance: 0.35,
};
const FEATURES_CH11_WHITEOUT_WALL: Partial<StageTerrainFeaturesSpec> = {
  macroFeatureWeights: { islandDivider: 0.16, sideSpur: 0.54, none: 0.3 },
  sideSpurThemeWeights: { treeHalfpipe: 0.35, powderGully: 0.65 },
  bankedBermChance: 0.6,
};
const FEATURES_CH12_SUNSET_SUMMIT: Partial<StageTerrainFeaturesSpec> = {
  macroFeatureWeights: { islandDivider: 0.35, sideSpur: 0.45, none: 0.2 },
  sideSpurThemeWeights: { treeHalfpipe: 0.55, powderGully: 0.45 },
  bankedBermChance: 0.55,
};

// Chapter 1: Morning Meadow (open green-pine & shrub rolling hills)
const CH01_STAGES = defineChapterStages(OFF_PISTE_THEME_MORNING_MEADOW, [
  {
    baseStage: STAGE_POWDER_BOWL,
    id: 'meadow-bowl',
    name: 'Morning Meadow Bowl',
    shortName: 'Meadow Bowl',
    subtitle: 'Open green-pine meadow bowl with gentle rolling hills',
    terrain: { halfWidth: WIDTH_EXTRA_WIDE, icePatchChance: 0 },
    layout: {
      obstacles: withoutObstacle(STAGE_POWDER_BOWL, 'boulder_large'),
      presents: withPresentWeightShift(STAGE_POWDER_BOWL, 'gift_common', 'gift_deluxe', 0.012),
      ramps: withoutRampTier(STAGE_POWDER_BOWL, 'steep'),
    },
    terrainFeatures: { macroFeatureWeights: MACRO_NONE_ONLY },
    forkTargets: ['meadow-cruiser', 'meadow-bowl'],
  },
  {
    baseStage: STAGE_SUNNY_BLUE,
    id: 'meadow-cruiser',
    name: 'Morning Meadow Run',
    shortName: 'Meadow Run',
    subtitle: 'Wide sunlit cruiser framed by rolling meadow hills',
    terrain: { halfWidth: WIDTH_WIDE, icePatchChance: 0 },
    layout: {
      obstacles: withoutObstacle(STAGE_SUNNY_BLUE, 'boulder_large'),
      presents: withPresentWeightShift(STAGE_SUNNY_BLUE, 'gift_common', 'gift_deluxe', 0.012),
      ramps: withoutRampTier(STAGE_SUNNY_BLUE, 'steep'),
    },
    terrainFeatures: { macroFeatureWeights: MACRO_NONE_ONLY },
    forkTargets: ['meadow-bowl', 'meadow-cruiser'],
  },
]);

// Chapter 2: Pinecrest Trail (dense pine cathedral, bowl left / canyon right)
const CH02_STAGES = defineChapterStages(OFF_PISTE_THEME_PINECREST_CATHEDRAL, [
  {
    baseStage: STAGE_POWDER_BOWL,
    id: 'pinecrest-glade',
    name: 'Pinecrest Glade',
    shortName: 'Pine Glade',
    subtitle: 'Dense mixed-pine powder glade tucked inside a timbered valley',
    terrain: { halfWidth: WIDTH_WIDE, icePatchChance: 0 },
    layout: { ramps: withoutRampTier(STAGE_POWDER_BOWL, 'steep') },
    terrainFeatures: { sideSpurThemeWeights: SPUR_POWDER_GULLY_ONLY },
    forkTargets: ['pinecrest-trail', 'pinecrest-glade'],
  },
  {
    baseStage: STAGE_SUNNY_BLUE,
    id: 'pinecrest-trail',
    name: 'Pinecrest Run',
    shortName: 'Pinecrest Run',
    subtitle: 'Narrow blue trail carved through a dense pine cathedral',
    terrain: { halfWidth: WIDTH_NARROW, narrowPinch: PINCH_TIGHT, icePatchChance: 0 },
    layout: { ramps: withoutRampTier(STAGE_SUNNY_BLUE, 'steep') },
    terrainFeatures: { sideSpurThemeWeights: SPUR_POWDER_GULLY_ONLY },
    forkTargets: ['pinecrest-glade', 'pinecrest-trail'],
  },
]);

// Chapter 3: Sunlit Valley (open frosted-pine & shrub terraced basin)
const CH03_STAGES = defineChapterStages(OFF_PISTE_THEME_SUNLIT_TERRACES, [
  {
    baseStage: STAGE_POWDER_BOWL,
    id: 'sunlit-basin',
    name: 'Sunlit Basin',
    shortName: 'Sunlit Basin',
    subtitle: 'Open frosted-pine basin below sunlit terraced cliffs',
    terrain: {
      halfWidth: WIDTH_NARROW_GENTLE,
      narrowPinch: PINCH_TIGHT,
    },
    layout: { ramps: withoutRampTier(STAGE_POWDER_BOWL, 'steep') },
    terrainFeatures: { sideSpurThemeWeights: SPUR_POWDER_GULLY_ONLY },
    forkTargets: ['sunlit-valley', 'sunlit-cut'],
  },
  {
    baseStage: STAGE_SUNNY_BLUE,
    id: 'sunlit-valley',
    name: 'Sunlit Valley Run',
    shortName: 'Sunlit Run',
    subtitle: 'Narrow sunlit cruiser lined with snowy shrubs and terraces',
    terrain: {
      halfWidth: WIDTH_NARROW,
      narrowPinch: PINCH_MODERATE,
      tightTurns: TIGHT_TURNS_CRISP,
    },
    layout: { ramps: withoutRampTier(STAGE_SUNNY_BLUE, 'steep') },
    terrainFeatures: { sideSpurThemeWeights: SPUR_POWDER_GULLY_ONLY },
    forkTargets: ['sunlit-basin', 'sunlit-cut'],
  },
  {
    baseStage: STAGE_GRANITE_GORGE,
    id: 'sunlit-cut',
    name: 'Sunlit Terrace Cut',
    shortName: 'Terrace Cut',
    subtitle: 'Brisk stepped-cliff chute cutting across the open valley',
    terrain: { halfWidth: WIDTH_NARROW_TIGHT, tightTurns: TIGHT_TURNS_CRISP },
    layout: { ramps: withoutRampTier(STAGE_GRANITE_GORGE, 'steep') },
    terrainFeatures: { sideSpurThemeWeights: SPUR_POWDER_GULLY_ONLY },
    forkTargets: ['sunlit-basin', 'sunlit-valley'],
  },
]);

// Chapter 4: Cedar Ridge (dense green cedar ridge, canyon left / rolling right)
const CH04_STAGES = defineChapterStages(OFF_PISTE_THEME_CEDAR_RIDGE, [
  {
    baseStage: STAGE_POWDER_BOWL,
    id: 'cedar-hollow',
    name: 'Cedar Hollow',
    shortName: 'Cedar Hollow',
    subtitle: 'Soft powder pocket tucked beneath a timbered canyon wall',
    terrain: { halfWidth: WIDTH_WIDE },
    forkTargets: ['cedar-ridge', 'cedar-gully'],
  },
  {
    baseStage: STAGE_SUNNY_BLUE,
    id: 'cedar-ridge',
    name: 'Cedar Ridge Run',
    shortName: 'Cedar Ridge',
    subtitle: 'Fast ridge cruiser flanked by dense green cedars and granite',
    terrain: { halfWidth: WIDTH_WIDE },
    forkTargets: ['cedar-hollow', 'cedar-gully'],
  },
  {
    baseStage: STAGE_GRANITE_GORGE,
    id: 'cedar-gully',
    name: 'Cedar Gully',
    shortName: 'Cedar Gully',
    subtitle: 'Tight boulder slalom beneath steep cedar-clad walls',
    terrain: { halfWidth: WIDTH_NARROW, narrowPinch: PINCH_MODERATE },
    forkTargets: ['cedar-hollow', 'cedar-ridge'],
  },
], FEATURES_CH04_CEDAR_RIDGE);

// Chapter 5: Granite Switchback (twin terraced cliffs with spiky crags)
const CH05_STAGES = defineChapterStages(OFF_PISTE_THEME_GRANITE_SWITCHBACK, [
  {
    baseStage: STAGE_SUNNY_BLUE,
    id: 'switchback-bench',
    name: 'Granite Bench',
    shortName: 'Granite Bench',
    subtitle: 'Wide granite bench between twin terraced crag walls',
    terrain: { halfWidth: WIDTH_WIDE },
    forkTargets: ['granite-switchback', 'switchback-drop'],
  },
  {
    baseStage: STAGE_GRANITE_GORGE,
    id: 'granite-switchback',
    name: 'Granite Switchback',
    shortName: 'Switchback',
    subtitle: 'Stepped granite chute ringed by jagged frosted crags',
    terrain: { halfWidth: WIDTH_MEDIUM },
    forkTargets: ['switchback-bench', 'switchback-drop'],
  },
  {
    baseStage: STAGE_ICY_BLACK,
    id: 'switchback-drop',
    name: 'Switchback Crag Drop',
    shortName: 'Crag Drop',
    subtitle: 'Steep icy drop plunging past tiered spiky granite ledges',
    terrain: { halfWidth: WIDTH_NARROW_TIGHT, tightTurns: TIGHT_TURNS_CRISP },
    forkTargets: ['switchback-bench', 'granite-switchback'],
  },
], FEATURES_CH05_GRANITE_SWITCHBACK);

// Chapter 6: Gorge Descent (enclosed twin-wall boulder gorge; dedicated crevasse branch)
const CH06_STAGES = defineChapterStages(OFF_PISTE_THEME_BOULDER_GORGE, [
  {
    baseStage: STAGE_SUNNY_BLUE,
    id: 'gorge-runout',
    name: 'Gorge Runout',
    shortName: 'Gorge Runout',
    subtitle: 'Opening cruiser along the boulder-strewn gorge floor',
    terrain: { halfWidth: WIDTH_WIDE },
    forkTargets: ['gorge-descent', 'gorge-crevasse'],
  },
  {
    baseStage: STAGE_GRANITE_GORGE,
    id: 'gorge-descent',
    name: 'Gorge Floor',
    shortName: 'Gorge Floor',
    subtitle: 'Deep canyon run enclosed by towering twin granite walls',
    terrain: {
      halfWidth: WIDTH_NARROW_GENTLE,
      narrowPinch: PINCH_CANYON,
      tightTurns: TIGHT_TURNS_CANYON,
    },
    forkTargets: ['gorge-runout', 'gorge-crevasse'],
  },
  {
    baseStage: STAGE_ICY_BLACK,
    id: 'gorge-crevasse',
    name: 'Gorge Crevasse',
    shortName: 'Gorge Crevasse',
    subtitle: 'Steep icy canyon slot riven by deep glacial crevasses',
    terrain: { halfWidth: WIDTH_NARROW, tightTurns: TIGHT_TURNS_CANYON },
    terrainFeatures: { crevasseCrossing: 'bridgeOnly' },
    crevassePolicy: 'guaranteed',
    forkTargets: ['gorge-runout', 'gorge-descent'],
  },
], FEATURES_CH06_GORGE_DESCENT);

// Chapter 7: Alpine Spire (high frosted timberline against sheer terraces)
const CH07_STAGES = defineChapterStages(OFF_PISTE_THEME_ALPINE_SPIRE, [
  {
    baseStage: STAGE_SUNNY_BLUE,
    id: 'spire-traverse',
    name: 'Spire Shelf',
    shortName: 'Spire Shelf',
    subtitle: 'High-altitude traverse past frosted pines and sheer terraces',
    terrain: { halfWidth: WIDTH_WIDE },
    forkTargets: ['alpine-spire', 'spire-plunge'],
  },
  {
    baseStage: STAGE_GRANITE_GORGE,
    id: 'alpine-spire',
    name: 'Alpine Spire',
    shortName: 'Alpine Spire',
    subtitle: 'Brisk rocky chute flanked by spiky alpine spire ledges',
    terrain: { halfWidth: WIDTH_WIDE, narrowPinch: PINCH_CANYON },
    forkTargets: ['spire-traverse', 'spire-plunge'],
  },
  {
    baseStage: STAGE_ICY_BLACK,
    id: 'spire-plunge',
    name: 'Spire Plunge',
    shortName: 'Spire Plunge',
    subtitle: 'Icy black drop plunging beside towering frosted spire walls',
    terrain: { halfWidth: WIDTH_NARROW_TIGHT },
    forkTargets: ['spire-traverse', 'alpine-spire'],
  },
], FEATURES_CH07_ALPINE_SPIRE);

// Chapter 8: Glacier Chute (stark glacial erratic boulders + right abyss)
const CH08_STAGES = defineChapterStages(OFF_PISTE_THEME_GLACIER_CHUTE, [
  {
    baseStage: STAGE_GRANITE_GORGE,
    id: 'glacier-moraine',
    name: 'Glacier Moraine Rim',
    shortName: 'Moraine Rim',
    subtitle: 'Boulder-choked moraine run poised above a sheer right abyss',
    terrain: { halfWidth: WIDTH_WIDE },
    forkTargets: ['glacier-chute', 'glacier-squall'],
  },
  {
    baseStage: STAGE_ICY_BLACK,
    id: 'glacier-chute',
    name: 'Glacier Chute',
    shortName: 'Glacier Chute',
    subtitle: 'Stark icy chute lined with glacial erratics and a right drop-off',
    terrain: { halfWidth: WIDTH_NARROW_TIGHT, tightTurns: TIGHT_TURNS_CANYON },
    forkTargets: ['glacier-moraine', 'glacier-squall'],
  },
  {
    baseStage: STAGE_BLIZZARD_RIDGE,
    id: 'glacier-squall',
    name: 'Glacier Ice Squall',
    shortName: 'Ice Squall',
    subtitle: 'Wind-whipped ridge run skirting stark boulders and the abyss',
    terrain: { halfWidth: WIDTH_MEDIUM },
    forkTargets: ['glacier-moraine', 'glacier-chute'],
  },
], FEATURES_CH08_GLACIER_CHUTE);

// Chapter 9: Frostbite Run (frosted pines on terraced cliff + left abyss; dedicated crevasse branch)
const CH09_STAGES = defineChapterStages(OFF_PISTE_THEME_FROSTBITE_RIM, [
  {
    baseStage: STAGE_GRANITE_GORGE,
    id: 'frostbite-ledge',
    name: 'Frostbite Ledge',
    shortName: 'Frost Ledge',
    subtitle: 'Rocky ledge hugging a left abyss beside frosted cliff pines',
    terrain: { halfWidth: WIDTH_NARROW_GENTLE, tightTurns: TIGHT_TURNS_CANYON },
    forkTargets: ['frostbite-run', 'frostbite-crevasse'],
  },
  {
    baseStage: STAGE_ICY_BLACK,
    id: 'frostbite-run',
    name: 'Frostbite Run',
    shortName: 'Frostbite Run',
    subtitle: 'Fast icy run clinging between terraced frost pines and an abyss',
    terrain: { halfWidth: WIDTH_NARROW_TIGHT, tightTurns: TIGHT_TURNS_ALPINE },
    forkTargets: ['frostbite-ledge', 'frostbite-crevasse'],
  },
  {
    baseStage: STAGE_BLIZZARD_RIDGE,
    id: 'frostbite-crevasse',
    name: 'Frostbite Crevasse',
    shortName: 'Frost Crevasse',
    subtitle: 'Storm-swept cliff rim fractured by deep glacial crevasses',
    terrain: { halfWidth: WIDTH_NARROW, tightTurns: TIGHT_TURNS_ALPINE },
    crevassePolicy: 'guaranteed',
    forkTargets: ['frostbite-ledge', 'frostbite-run'],
  },
], FEATURES_CH09_FROSTBITE_RUN);

// Chapter 10: Razorback Pass (nearly treeless jagged crags + right abyss)
const CH10_STAGES = defineChapterStages(OFF_PISTE_THEME_RAZORBACK_PASS, [
  {
    baseStage: STAGE_GRANITE_GORGE,
    id: 'razorback-shelf',
    name: 'Razorback Shelf',
    shortName: 'Razor Shelf',
    subtitle: 'Exposed granite shelf fringed by jagged spikes and a right chasm',
    terrain: { halfWidth: WIDTH_WIDE },
    forkTargets: ['razorback-pass', 'razorback-storm'],
  },
  {
    baseStage: STAGE_ICY_BLACK,
    id: 'razorback-pass',
    name: 'Razorback Pass',
    shortName: 'Razor Pass',
    subtitle: 'Barren knife-edge pass flanked by spiky cliffs and deep abyss',
    terrain: { halfWidth: WIDTH_NARROW_TIGHT },
    forkTargets: ['razorback-shelf', 'razorback-storm'],
  },
  {
    baseStage: STAGE_BLIZZARD_RIDGE,
    id: 'razorback-storm',
    name: 'Razorback Storm',
    shortName: 'Razor Storm',
    subtitle: 'Howling ridge gauntlet across jagged treeless crags',
    terrain: { halfWidth: WIDTH_WIDE },
    forkTargets: ['razorback-shelf', 'razorback-pass'],
  },
], FEATURES_CH10_RAZORBACK_PASS);

// Chapter 11: Whiteout Wall (ghostly frosted timberline + left abyss)
const CH11_STAGES = defineChapterStages(OFF_PISTE_THEME_WHITEOUT_WALL, [
  {
    baseStage: STAGE_ICY_BLACK,
    id: 'whiteout-ice',
    name: 'Whiteout Ice Chute',
    shortName: 'Whiteout Ice',
    subtitle: 'Ghostly frosted timberline chute along a sheer left abyss',
    terrain: { halfWidth: WIDTH_NARROW_TIGHT, tightTurns: TIGHT_TURNS_ALPINE },
    forkTargets: ['whiteout-wall', 'whiteout-ice'],
  },
  {
    baseStage: STAGE_BLIZZARD_RIDGE,
    id: 'whiteout-wall',
    name: 'Whiteout Wall',
    shortName: 'Whiteout Wall',
    subtitle: 'Blizzard-lashed wall framed by pale frosted pines and canyon rock',
    terrain: { halfWidth: WIDTH_WIDE },
    forkTargets: ['whiteout-ice', 'whiteout-wall'],
  },
], FEATURES_CH11_WHITEOUT_WALL);

// Chapter 12: Sunset Summit (barren summit crags + towering canyon & deep abyss; dedicated crevasse branch)
const CH12_STAGES = defineChapterStages(OFF_PISTE_THEME_SUNSET_SUMMIT, [
  {
    baseStage: STAGE_ICY_BLACK,
    id: 'summit-crevasse',
    name: 'Summit Crevasse',
    shortName: 'Summit Crevasse',
    subtitle: 'Barren summit ice chute split by sheer glacial crevasses',
    terrain: { halfWidth: WIDTH_NARROW_TIGHT, tightTurns: TIGHT_TURNS_SUMMIT },
    crevassePolicy: 'guaranteed',
    forkTargets: ['sunset-summit', 'summit-crevasse'],
  },
  {
    baseStage: STAGE_BLIZZARD_RIDGE,
    id: 'sunset-summit',
    name: 'Sunset Summit',
    shortName: 'Sunset Summit',
    subtitle: 'Final jagged summit ridge towering above the deep canyon abyss',
    terrain: { halfWidth: WIDTH_MED_WIDE },
    forkTargets: ['summit-crevasse', 'sunset-summit'],
  },
], FEATURES_CH12_SUNSET_SUMMIT);

export const CAMPAIGN_STAGES: readonly StageDef[] = [
  ...CH01_STAGES,
  ...CH02_STAGES,
  ...CH03_STAGES,
  ...CH04_STAGES,
  ...CH05_STAGES,
  ...CH06_STAGES,
  ...CH07_STAGES,
  ...CH08_STAGES,
  ...CH09_STAGES,
  ...CH10_STAGES,
  ...CH11_STAGES,
  ...CH12_STAGES,
];

export const CAMPAIGN_STAGES_BY_ID: Readonly<Record<string, StageDef>> = Object.fromEntries(
  CAMPAIGN_STAGES.map((stage) => [stage.id, stage]),
);
