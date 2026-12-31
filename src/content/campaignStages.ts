import {
  deriveStage,
  STAGE_BLIZZARD_RIDGE,
  STAGE_GRANITE_GORGE,
  STAGE_ICY_BLACK,
  STAGE_POWDER_BOWL,
  STAGE_SUNNY_BLUE,
} from './baseStages';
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
  StageDef,
  StageMacroFeatureWeights,
  StageNarrowPinchSpec,
  StageTerrainFeaturesSpec,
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

const TIGHT_TURNS_PLAYFUL: StageTightTurnsSpec = {
  motifWeights: { sCurveChain: 0.44, sharpCorner: 0.24, compoundSwitchback: 0.14, sweeping: 0.18 },
  peakClampFrac: [0.55, 0.68],
  sCurveSwingDeg: [24, 31],
  sCurveCountRange: [3, 4],
  sharpTurnDeg: [56, 68],
  pinchCurvatureRetention: 0.62,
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

// Chapter 1: Morning Meadow (open green-pine & shrub rolling hills)
const CH01_MEADOW_BOWL = deriveStage(STAGE_POWDER_BOWL, {
  id: 'meadow-bowl',
  name: 'Morning Meadow Bowl',
  shortName: 'Meadow Bowl',
  subtitle: 'Open green-pine meadow bowl with gentle rolling hills',
  offPisteTheme: OFF_PISTE_THEME_MORNING_MEADOW,
  terrain: { halfWidth: WIDTH_EXTRA_WIDE },
  terrainFeatures: withoutCrevasses(STAGE_POWDER_BOWL),
  forkTargets: ['meadow-cruiser', 'meadow-bowl'],
});

const CH01_MEADOW_CRUISER = deriveStage(STAGE_SUNNY_BLUE, {
  id: 'meadow-cruiser',
  name: 'Morning Meadow Run',
  shortName: 'Meadow Run',
  subtitle: 'Wide sunlit cruiser framed by rolling meadow hills',
  offPisteTheme: OFF_PISTE_THEME_MORNING_MEADOW,
  terrain: { halfWidth: WIDTH_WIDE },
  terrainFeatures: withoutCrevasses(STAGE_SUNNY_BLUE),
  forkTargets: ['meadow-bowl', 'meadow-cruiser'],
});

// Chapter 2: Pinecrest Trail (dense pine cathedral, bowl left / canyon right)
const CH02_PINECREST_GLADE = deriveStage(STAGE_POWDER_BOWL, {
  id: 'pinecrest-glade',
  name: 'Pinecrest Glade',
  shortName: 'Pine Glade',
  subtitle: 'Dense mixed-pine powder glade tucked inside a timbered valley',
  offPisteTheme: OFF_PISTE_THEME_PINECREST_CATHEDRAL,
  terrain: { halfWidth: WIDTH_WIDE },
  terrainFeatures: withoutCrevasses(STAGE_POWDER_BOWL),
  forkTargets: ['pinecrest-trail', 'pinecrest-glade'],
});

const CH02_PINECREST_TRAIL = deriveStage(STAGE_SUNNY_BLUE, {
  id: 'pinecrest-trail',
  name: 'Pinecrest Run',
  shortName: 'Pinecrest Run',
  subtitle: 'Narrow blue trail carved through a dense pine cathedral',
  offPisteTheme: OFF_PISTE_THEME_PINECREST_CATHEDRAL,
  terrain: { halfWidth: WIDTH_NARROW, narrowPinch: PINCH_TIGHT },
  terrainFeatures: withoutCrevasses(STAGE_SUNNY_BLUE),
  forkTargets: ['pinecrest-glade', 'pinecrest-trail'],
});

// Chapter 3: Sunlit Valley (open frosted-pine & shrub terraced basin)
const CH03_SUNLIT_BASIN = deriveStage(STAGE_POWDER_BOWL, {
  id: 'sunlit-basin',
  name: 'Sunlit Basin',
  shortName: 'Sunlit Basin',
  subtitle: 'Open frosted-pine basin below sunlit terraced cliffs',
  offPisteTheme: OFF_PISTE_THEME_SUNLIT_TERRACES,
  terrain: {
    halfWidth: WIDTH_NARROW_GENTLE,
    narrowPinch: PINCH_TIGHT,
    tightTurns: TIGHT_TURNS_PLAYFUL,
  },
  terrainFeatures: withoutCrevasses(STAGE_POWDER_BOWL),
  forkTargets: ['sunlit-valley', 'sunlit-cut'],
});

const CH03_SUNLIT_VALLEY = deriveStage(STAGE_SUNNY_BLUE, {
  id: 'sunlit-valley',
  name: 'Sunlit Valley Run',
  shortName: 'Sunlit Run',
  subtitle: 'Narrow sunlit cruiser lined with snowy shrubs and terraces',
  offPisteTheme: OFF_PISTE_THEME_SUNLIT_TERRACES,
  terrain: {
    halfWidth: WIDTH_NARROW,
    narrowPinch: PINCH_MODERATE,
    tightTurns: TIGHT_TURNS_CRISP,
  },
  terrainFeatures: withoutCrevasses(STAGE_SUNNY_BLUE),
  forkTargets: ['sunlit-basin', 'sunlit-cut'],
});

const CH03_SUNLIT_CUT = deriveStage(STAGE_GRANITE_GORGE, {
  id: 'sunlit-cut',
  name: 'Sunlit Terrace Cut',
  shortName: 'Terrace Cut',
  subtitle: 'Brisk stepped-cliff chute cutting across the open valley',
  offPisteTheme: OFF_PISTE_THEME_SUNLIT_TERRACES,
  terrain: { halfWidth: WIDTH_NARROW_TIGHT, tightTurns: TIGHT_TURNS_CRISP },
  terrainFeatures: withoutCrevasses(STAGE_GRANITE_GORGE),
  forkTargets: ['sunlit-basin', 'sunlit-valley'],
});

// Chapter 4: Cedar Ridge (dense green cedar ridge, canyon left / rolling right)
const CH04_CEDAR_HOLLOW = deriveStage(STAGE_POWDER_BOWL, {
  id: 'cedar-hollow',
  name: 'Cedar Hollow',
  shortName: 'Cedar Hollow',
  subtitle: 'Soft powder pocket tucked beneath a timbered canyon wall',
  offPisteTheme: OFF_PISTE_THEME_CEDAR_RIDGE,
  terrain: { halfWidth: WIDTH_WIDE },
  terrainFeatures: withoutCrevasses(STAGE_POWDER_BOWL),
  forkTargets: ['cedar-ridge', 'cedar-gully'],
});

const CH04_CEDAR_RIDGE = deriveStage(STAGE_SUNNY_BLUE, {
  id: 'cedar-ridge',
  name: 'Cedar Ridge Run',
  shortName: 'Cedar Ridge',
  subtitle: 'Fast ridge cruiser flanked by dense green cedars and granite',
  offPisteTheme: OFF_PISTE_THEME_CEDAR_RIDGE,
  terrain: { halfWidth: WIDTH_WIDE },
  terrainFeatures: withoutCrevasses(STAGE_SUNNY_BLUE),
  forkTargets: ['cedar-hollow', 'cedar-gully'],
});

const CH04_CEDAR_GULLY = deriveStage(STAGE_GRANITE_GORGE, {
  id: 'cedar-gully',
  name: 'Cedar Gully',
  shortName: 'Cedar Gully',
  subtitle: 'Tight boulder slalom beneath steep cedar-clad walls',
  offPisteTheme: OFF_PISTE_THEME_CEDAR_RIDGE,
  terrain: { halfWidth: WIDTH_NARROW, narrowPinch: PINCH_MODERATE },
  terrainFeatures: withoutCrevasses(STAGE_GRANITE_GORGE),
  forkTargets: ['cedar-hollow', 'cedar-ridge'],
});

// Chapter 5: Granite Switchback (twin terraced cliffs with spiky crags)
const CH05_SWITCHBACK_BENCH = deriveStage(STAGE_SUNNY_BLUE, {
  id: 'switchback-bench',
  name: 'Granite Bench',
  shortName: 'Granite Bench',
  subtitle: 'Wide granite bench between twin terraced crag walls',
  offPisteTheme: OFF_PISTE_THEME_GRANITE_SWITCHBACK,
  terrain: { halfWidth: WIDTH_WIDE },
  terrainFeatures: withoutCrevasses(STAGE_SUNNY_BLUE),
  forkTargets: ['granite-switchback', 'switchback-drop'],
});

const CH05_GRANITE_SWITCHBACK = deriveStage(STAGE_GRANITE_GORGE, {
  id: 'granite-switchback',
  name: 'Granite Switchback',
  shortName: 'Switchback',
  subtitle: 'Stepped granite chute ringed by jagged frosted crags',
  offPisteTheme: OFF_PISTE_THEME_GRANITE_SWITCHBACK,
  terrain: { halfWidth: WIDTH_MEDIUM },
  terrainFeatures: withoutCrevasses(STAGE_GRANITE_GORGE),
  forkTargets: ['switchback-bench', 'switchback-drop'],
});

const CH05_SWITCHBACK_DROP = deriveStage(STAGE_ICY_BLACK, {
  id: 'switchback-drop',
  name: 'Switchback Crag Drop',
  shortName: 'Crag Drop',
  subtitle: 'Steep icy drop plunging past tiered spiky granite ledges',
  offPisteTheme: OFF_PISTE_THEME_GRANITE_SWITCHBACK,
  terrain: { halfWidth: WIDTH_NARROW_TIGHT, tightTurns: TIGHT_TURNS_CRISP },
  terrainFeatures: withoutCrevasses(STAGE_ICY_BLACK),
  forkTargets: ['switchback-bench', 'granite-switchback'],
});

// Chapter 6: Gorge Descent (enclosed twin-wall boulder gorge; dedicated crevasse branch)
const CH06_GORGE_RUNOUT = deriveStage(STAGE_SUNNY_BLUE, {
  id: 'gorge-runout',
  name: 'Gorge Runout',
  shortName: 'Gorge Runout',
  subtitle: 'Opening cruiser along the boulder-strewn gorge floor',
  offPisteTheme: OFF_PISTE_THEME_BOULDER_GORGE,
  terrain: { halfWidth: WIDTH_WIDE },
  terrainFeatures: withoutCrevasses(STAGE_SUNNY_BLUE),
  forkTargets: ['gorge-descent', 'gorge-crevasse'],
});

const CH06_GORGE_DESCENT = deriveStage(STAGE_GRANITE_GORGE, {
  id: 'gorge-descent',
  name: 'Gorge Floor',
  shortName: 'Gorge Floor',
  subtitle: 'Deep canyon run enclosed by towering twin granite walls',
  offPisteTheme: OFF_PISTE_THEME_BOULDER_GORGE,
  terrain: {
    halfWidth: WIDTH_NARROW_GENTLE,
    narrowPinch: PINCH_CANYON,
    tightTurns: TIGHT_TURNS_CANYON,
  },
  terrainFeatures: withoutCrevasses(STAGE_GRANITE_GORGE),
  forkTargets: ['gorge-runout', 'gorge-crevasse'],
});

const CH06_GORGE_CREVASSE = deriveStage(STAGE_ICY_BLACK, {
  id: 'gorge-crevasse',
  name: 'Gorge Crevasse',
  shortName: 'Gorge Crevasse',
  subtitle: 'Steep icy canyon slot riven by deep glacial crevasses',
  offPisteTheme: OFF_PISTE_THEME_BOULDER_GORGE,
  terrain: { halfWidth: WIDTH_NARROW, tightTurns: TIGHT_TURNS_CANYON },
  terrainFeatures: withGuaranteedCrevasse(),
  forkTargets: ['gorge-runout', 'gorge-descent'],
});

// Chapter 7: Alpine Spire (high frosted timberline against sheer terraces)
const CH07_SPIRE_TRAVERSE = deriveStage(STAGE_SUNNY_BLUE, {
  id: 'spire-traverse',
  name: 'Spire Shelf',
  shortName: 'Spire Shelf',
  subtitle: 'High-altitude traverse past frosted pines and sheer terraces',
  offPisteTheme: OFF_PISTE_THEME_ALPINE_SPIRE,
  terrain: { halfWidth: WIDTH_WIDE },
  terrainFeatures: withoutCrevasses(STAGE_SUNNY_BLUE),
  forkTargets: ['alpine-spire', 'spire-plunge'],
});

const CH07_ALPINE_SPIRE = deriveStage(STAGE_GRANITE_GORGE, {
  id: 'alpine-spire',
  name: 'Alpine Spire',
  shortName: 'Alpine Spire',
  subtitle: 'Brisk rocky chute flanked by spiky alpine spire ledges',
  offPisteTheme: OFF_PISTE_THEME_ALPINE_SPIRE,
  terrain: { halfWidth: WIDTH_WIDE },
  terrainFeatures: withoutCrevasses(STAGE_GRANITE_GORGE),
  forkTargets: ['spire-traverse', 'spire-plunge'],
});

const CH07_SPIRE_PLUNGE = deriveStage(STAGE_ICY_BLACK, {
  id: 'spire-plunge',
  name: 'Spire Plunge',
  shortName: 'Spire Plunge',
  subtitle: 'Icy black drop plunging beside towering frosted spire walls',
  offPisteTheme: OFF_PISTE_THEME_ALPINE_SPIRE,
  terrain: { halfWidth: WIDTH_NARROW_TIGHT },
  terrainFeatures: withoutCrevasses(STAGE_ICY_BLACK),
  forkTargets: ['spire-traverse', 'alpine-spire'],
});

// Chapter 8: Glacier Chute (stark glacial erratic boulders + right abyss)
const CH08_GLACIER_MORAINE = deriveStage(STAGE_GRANITE_GORGE, {
  id: 'glacier-moraine',
  name: 'Glacier Moraine Rim',
  shortName: 'Moraine Rim',
  subtitle: 'Boulder-choked moraine run poised above a sheer right abyss',
  offPisteTheme: OFF_PISTE_THEME_GLACIER_CHUTE,
  terrain: { halfWidth: WIDTH_WIDE },
  terrainFeatures: withoutCrevasses(STAGE_GRANITE_GORGE),
  forkTargets: ['glacier-chute', 'glacier-squall'],
});

const CH08_GLACIER_CHUTE = deriveStage(STAGE_ICY_BLACK, {
  id: 'glacier-chute',
  name: 'Glacier Chute',
  shortName: 'Glacier Chute',
  subtitle: 'Stark icy chute lined with glacial erratics and a right drop-off',
  offPisteTheme: OFF_PISTE_THEME_GLACIER_CHUTE,
  terrain: { halfWidth: WIDTH_NARROW_TIGHT, tightTurns: TIGHT_TURNS_CANYON },
  terrainFeatures: withoutCrevasses(STAGE_ICY_BLACK),
  forkTargets: ['glacier-moraine', 'glacier-squall'],
});

const CH08_GLACIER_SQUALL = deriveStage(STAGE_BLIZZARD_RIDGE, {
  id: 'glacier-squall',
  name: 'Glacier Ice Squall',
  shortName: 'Ice Squall',
  subtitle: 'Wind-whipped ridge run skirting stark boulders and the abyss',
  offPisteTheme: OFF_PISTE_THEME_GLACIER_CHUTE,
  terrain: { halfWidth: WIDTH_MEDIUM },
  terrainFeatures: withoutCrevasses(STAGE_BLIZZARD_RIDGE),
  forkTargets: ['glacier-moraine', 'glacier-chute'],
});

// Chapter 9: Frostbite Run (frosted pines on terraced cliff + left abyss; dedicated crevasse branch)
const CH09_FROSTBITE_LEDGE = deriveStage(STAGE_GRANITE_GORGE, {
  id: 'frostbite-ledge',
  name: 'Frostbite Ledge',
  shortName: 'Frost Ledge',
  subtitle: 'Rocky ledge hugging a left abyss beside frosted cliff pines',
  offPisteTheme: OFF_PISTE_THEME_FROSTBITE_RIM,
  terrain: { halfWidth: WIDTH_NARROW_GENTLE, tightTurns: TIGHT_TURNS_CANYON },
  terrainFeatures: withoutCrevasses(STAGE_GRANITE_GORGE),
  forkTargets: ['frostbite-run', 'frostbite-crevasse'],
});

const CH09_FROSTBITE_RUN = deriveStage(STAGE_ICY_BLACK, {
  id: 'frostbite-run',
  name: 'Frostbite Run',
  shortName: 'Frostbite Run',
  subtitle: 'Fast icy run clinging between terraced frost pines and an abyss',
  offPisteTheme: OFF_PISTE_THEME_FROSTBITE_RIM,
  terrain: { halfWidth: WIDTH_NARROW_TIGHT, tightTurns: TIGHT_TURNS_ALPINE },
  terrainFeatures: withoutCrevasses(STAGE_ICY_BLACK),
  forkTargets: ['frostbite-ledge', 'frostbite-crevasse'],
});

const CH09_FROSTBITE_CREVASSE = deriveStage(STAGE_BLIZZARD_RIDGE, {
  id: 'frostbite-crevasse',
  name: 'Frostbite Crevasse',
  shortName: 'Frost Crevasse',
  subtitle: 'Storm-swept cliff rim fractured by deep glacial crevasses',
  offPisteTheme: OFF_PISTE_THEME_FROSTBITE_RIM,
  terrain: { halfWidth: WIDTH_NARROW, tightTurns: TIGHT_TURNS_ALPINE },
  terrainFeatures: withGuaranteedCrevasse(),
  forkTargets: ['frostbite-ledge', 'frostbite-run'],
});

// Chapter 10: Razorback Pass (nearly treeless jagged crags + right abyss)
const CH10_RAZORBACK_SHELF = deriveStage(STAGE_GRANITE_GORGE, {
  id: 'razorback-shelf',
  name: 'Razorback Shelf',
  shortName: 'Razor Shelf',
  subtitle: 'Exposed granite shelf fringed by jagged spikes and a right chasm',
  offPisteTheme: OFF_PISTE_THEME_RAZORBACK_PASS,
  terrain: { halfWidth: WIDTH_WIDE },
  terrainFeatures: withoutCrevasses(STAGE_GRANITE_GORGE),
  forkTargets: ['razorback-pass', 'razorback-storm'],
});

const CH10_RAZORBACK_PASS = deriveStage(STAGE_ICY_BLACK, {
  id: 'razorback-pass',
  name: 'Razorback Pass',
  shortName: 'Razor Pass',
  subtitle: 'Barren knife-edge pass flanked by spiky cliffs and deep abyss',
  offPisteTheme: OFF_PISTE_THEME_RAZORBACK_PASS,
  terrain: { halfWidth: WIDTH_NARROW_TIGHT },
  terrainFeatures: withoutCrevasses(STAGE_ICY_BLACK),
  forkTargets: ['razorback-shelf', 'razorback-storm'],
});

const CH10_RAZORBACK_STORM = deriveStage(STAGE_BLIZZARD_RIDGE, {
  id: 'razorback-storm',
  name: 'Razorback Storm',
  shortName: 'Razor Storm',
  subtitle: 'Howling ridge gauntlet across jagged treeless crags',
  offPisteTheme: OFF_PISTE_THEME_RAZORBACK_PASS,
  terrain: { halfWidth: WIDTH_WIDE },
  terrainFeatures: withoutCrevasses(STAGE_BLIZZARD_RIDGE),
  forkTargets: ['razorback-shelf', 'razorback-pass'],
});

// Chapter 11: Whiteout Wall (ghostly frosted timberline + left abyss)
const CH11_WHITEOUT_ICE = deriveStage(STAGE_ICY_BLACK, {
  id: 'whiteout-ice',
  name: 'Whiteout Ice Chute',
  shortName: 'Whiteout Ice',
  subtitle: 'Ghostly frosted timberline chute along a sheer left abyss',
  offPisteTheme: OFF_PISTE_THEME_WHITEOUT_WALL,
  terrain: { halfWidth: WIDTH_NARROW_TIGHT, tightTurns: TIGHT_TURNS_ALPINE },
  terrainFeatures: withoutCrevasses(STAGE_ICY_BLACK),
  forkTargets: ['whiteout-wall', 'whiteout-ice'],
});

const CH11_WHITEOUT_WALL = deriveStage(STAGE_BLIZZARD_RIDGE, {
  id: 'whiteout-wall',
  name: 'Whiteout Wall',
  shortName: 'Whiteout Wall',
  subtitle: 'Blizzard-lashed wall framed by pale frosted pines and canyon rock',
  offPisteTheme: OFF_PISTE_THEME_WHITEOUT_WALL,
  terrain: { halfWidth: WIDTH_WIDE },
  terrainFeatures: withoutCrevasses(STAGE_BLIZZARD_RIDGE),
  forkTargets: ['whiteout-ice', 'whiteout-wall'],
});

// Chapter 12: Sunset Summit (barren summit crags + towering canyon & deep abyss; dedicated crevasse branch)
const CH12_SUMMIT_CREVASSE = deriveStage(STAGE_ICY_BLACK, {
  id: 'summit-crevasse',
  name: 'Summit Crevasse',
  shortName: 'Summit Crevasse',
  subtitle: 'Barren summit ice chute split by sheer glacial crevasses',
  offPisteTheme: OFF_PISTE_THEME_SUNSET_SUMMIT,
  terrain: { halfWidth: WIDTH_NARROW_TIGHT, tightTurns: TIGHT_TURNS_SUMMIT },
  terrainFeatures: withGuaranteedCrevasse(),
  forkTargets: ['sunset-summit', 'summit-crevasse'],
});

const CH12_SUNSET_SUMMIT = deriveStage(STAGE_BLIZZARD_RIDGE, {
  id: 'sunset-summit',
  name: 'Sunset Summit',
  shortName: 'Sunset Summit',
  subtitle: 'Final jagged summit ridge towering above the deep canyon abyss',
  offPisteTheme: OFF_PISTE_THEME_SUNSET_SUMMIT,
  terrain: { halfWidth: WIDTH_MED_WIDE },
  terrainFeatures: withoutCrevasses(STAGE_BLIZZARD_RIDGE),
  forkTargets: ['summit-crevasse', 'sunset-summit'],
});

export const CAMPAIGN_STAGES: readonly StageDef[] = [
  CH01_MEADOW_BOWL,
  CH01_MEADOW_CRUISER,
  CH02_PINECREST_GLADE,
  CH02_PINECREST_TRAIL,
  CH03_SUNLIT_BASIN,
  CH03_SUNLIT_VALLEY,
  CH03_SUNLIT_CUT,
  CH04_CEDAR_HOLLOW,
  CH04_CEDAR_RIDGE,
  CH04_CEDAR_GULLY,
  CH05_SWITCHBACK_BENCH,
  CH05_GRANITE_SWITCHBACK,
  CH05_SWITCHBACK_DROP,
  CH06_GORGE_RUNOUT,
  CH06_GORGE_DESCENT,
  CH06_GORGE_CREVASSE,
  CH07_SPIRE_TRAVERSE,
  CH07_ALPINE_SPIRE,
  CH07_SPIRE_PLUNGE,
  CH08_GLACIER_MORAINE,
  CH08_GLACIER_CHUTE,
  CH08_GLACIER_SQUALL,
  CH09_FROSTBITE_LEDGE,
  CH09_FROSTBITE_RUN,
  CH09_FROSTBITE_CREVASSE,
  CH10_RAZORBACK_SHELF,
  CH10_RAZORBACK_PASS,
  CH10_RAZORBACK_STORM,
  CH11_WHITEOUT_ICE,
  CH11_WHITEOUT_WALL,
  CH12_SUMMIT_CREVASSE,
  CH12_SUNSET_SUMMIT,
];

export const CAMPAIGN_STAGES_BY_ID: Readonly<Record<string, StageDef>> = Object.fromEntries(
  CAMPAIGN_STAGES.map((stage) => [stage.id, stage]),
);
