import type {
  StageDef,
  StageDerivationSpec,
  WeatherProfile,
} from './types';

export const WEATHER_SUNNY: WeatherProfile = {
  id: 'weather_sunny',
  snowParticleCount: 24,
  windLateral: 1.5,
  fogMinDist: 210,
  fogMaxDist: 320,
  blizzardDim: 0,
  durationRangeSec: [30, 60],
  precipitationStyle: 'sunny',
};

export const WEATHER_CRISP_MOUNTAIN: WeatherProfile = {
  id: 'weather_crisp_mountain',
  snowParticleCount: 85,
  windLateral: 4.5,
  fogMinDist: 100,
  fogMaxDist: 210,
  blizzardDim: 0.12,
  durationRangeSec: [25, 50],
  precipitationStyle: 'crisp',
};

export const WEATHER_BLIZZARD: WeatherProfile = {
  id: 'weather_blizzard',
  snowParticleCount: 240,
  windLateral: 12.5,
  fogMinDist: 68,
  fogMaxDist: 125,
  blizzardDim: 0.35,
  durationRangeSec: [18, 35],
  precipitationStyle: 'blizzard',
};

export const STAGE_IDS = {
  powderBowl: 'powder-bowl',
  sunnyBlue: 'sunny-blue',
  graniteGorge: 'granite-gorge',
  icyBlack: 'icy-black',
  blizzardRidge: 'blizzard-ridge',
} as const;

export type PlayableStageId = (typeof STAGE_IDS)[keyof typeof STAGE_IDS];

/** Default entry stage for campaign Level 1, Endless Slopes, and fresh runs. */
export const DEFAULT_ENTRY_STAGE_ID: PlayableStageId = STAGE_IDS.powderBowl;
/** Default fallback stage for headless sim construction and out-of-bounds queries. */
export const DEFAULT_STAGE_ID: PlayableStageId = STAGE_IDS.sunnyBlue;
/** Ordered playable stage IDs from gentlest to most intense. */
export const STAGE_ORDER: readonly PlayableStageId[] = [
  STAGE_IDS.powderBowl,
  STAGE_IDS.sunnyBlue,
  STAGE_IDS.graniteGorge,
  STAGE_IDS.icyBlack,
  STAGE_IDS.blizzardRidge,
];

export const STAGE_POWDER_BOWL: StageDef = {
  id: STAGE_IDS.powderBowl,
  name: 'Powder Bowl Meadow',
  shortName: 'Powder Bowl',
  subtitle: 'Broad alpine powder basin with gentle curves and pine glades',
  difficulty: 'green',
  pacingRole: 'breather',
  badge: {
    shape: 'circle',
    color: '#16a34a',
    label: 'GREEN BOWL',
  },
  terrain: {
    pitchDeg: [11, 19],
    curveStrength: [0.003, 0.009],
    halfWidth: [16, 20],
    skirtWidth: 12,
    bankingFactor: 0.42,
    mogulDensity: 0.22,
    icePatchChance: 0.02,
    powderPatchChance: 0.34,
    rollerFrequency: 0.014,
    rollerAmplitude: 1.8,
    rampChance: 0.45,
    slalomGateChance: 0.24,
    speedPatchChance: 0.85,
  },
  landscape: {
    left: {
      archetype: 'alpineBowl',
      reliefScale: 22,
      transitionWidth: 28,
      noiseFrequency: 0.013,
    },
    right: {
      archetype: 'alpineBowl',
      reliefScale: 24,
      transitionWidth: 28,
      noiseFrequency: 0.013,
    },
  },
  weather: WEATHER_SUNNY,
  palette: {
    skyTop: '#3da3e3',
    skyBottom: '#93d5f5',
    fogColor: '#bfe6fa',
    snowColor: '#ffffff',
    shadowSnowTint: '#c3ddf5',
    bankTint: '#eaf5ff',
    iceTint: '#9be7f2',
    powderTint: '#ffffff',
    cliffColor: '#5a5e66',
    sunColor: '#fff9df',
    ambientColor: '#9ecbfa',
    biomeTint: '#ffffff',
  },
  layout: {
    forkIntervalM: [510, 610],
    deliveryCadenceM: [155, 210],
    obstacles: [
      {
        targetId: 'boulder_small',
        weight: 0.55,
        pattern: 'scatter',
        band: 'slalom',
        countRange: [1, 3],
        spacingM: [26, 40],
        minSafeClearanceM: 1.8,
      },
      {
        targetId: 'pine_tree',
        weight: 0.35,
        pattern: 'staggered',
        band: 'nearEdge',
        countRange: [2, 4],
        spacingM: [24, 38],
        minSafeClearanceM: 3.6,
      },
      {
        targetId: 'boulder_large',
        weight: 0.1,
        pattern: 'scatter',
        band: 'nearEdge',
        countRange: [1, 1],
        spacingM: [40, 56],
        minSafeClearanceM: 3.4,
      },
    ],
    presents: [
      {
        targetId: 'gift_common',
        weight: 0.568,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [4, 6],
        spacingM: [8, 12],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_uncommon',
        weight: 0.26,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [3, 5],
        spacingM: [9, 13],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_classic',
        weight: 0.115,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [2, 3],
        spacingM: [11, 16],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_rare',
        weight: 0.035,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [1, 2],
        spacingM: [14, 20],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_deluxe',
        weight: 0.022,
        pattern: 'sequence',
        band: 'nearEdge',
        countRange: [1, 1],
        spacingM: [18, 24],
        minSafeClearanceM: 0,
      },
    ],
    deliveryZones: [
      { deliveryZoneId: 'village_plaza', weight: 0.45, band: 'nearEdge' },
      { deliveryZoneId: 'child_solo', weight: 0.35, band: 'nearEdge' },
      { deliveryZoneId: 'sled_duo', weight: 0.2, band: 'nearEdge' },
    ],
    creatures: [
      {
        creatureId: 'bear_patrol',
        weight: 1.0,
        band: 'middle',
        spacingM: [180, 260],
        maxPerSegment: 1,
      },
    ],
    ramps: [
      { rampId: 'ski_ramp_gentle', weight: 0.65 },
      { rampId: 'ski_ramp_standard', weight: 0.3 },
      { rampId: 'ski_ramp_steep', weight: 0.05 },
    ],
    scenery: {
      offPisteTreeDensity: 0.65,
      rockDensity: 0.15,
      shrubDensity: 0.28,
      frostedPineChance: 0.12,
      groundMinRadius: 2.2,
      canopyMinRadius: 4.4,
      rockStyle: 'boulder',
    },
  },
  terrainFeatures: {
    macroFeatureWeights: {
      none: 0.32,
      islandDivider: 0.19,
      sideSpur: 0.49,
    },
    sideSpurThemeWeights: {
      powderGully: 0.57,
      treeHalfpipe: 0.43,
    },
    bankedBermChance: 0.28,
  },
  forkTargets: ['sunny-blue', 'granite-gorge', 'icy-black'],
};

export const STAGE_SUNNY_BLUE: StageDef = {
  id: STAGE_IDS.sunnyBlue,
  name: 'Sunny Blue Run',
  shortName: 'Sunny Blue',
  subtitle: 'Wide packed-snow cruiser with gentle rollers and steady gifts',
  difficulty: 'blue',
  pacingRole: 'breather',
  badge: {
    shape: 'square',
    color: '#2563eb',
    label: 'BLUE RUN',
  },
  terrain: {
    pitchDeg: [13, 22],
    curveStrength: [0.004, 0.011],
    halfWidth: [14, 18],
    skirtWidth: 12,
    bankingFactor: 0.46,
    mogulDensity: 0.26,
    icePatchChance: 0.06,
    powderPatchChance: 0.18,
    rollerFrequency: 0.016,
    rollerAmplitude: 2.3,
    rampChance: 0.5,
    slalomGateChance: 0.32,
    speedPatchChance: 0.65,
  },
  landscape: {
    left: {
      archetype: 'rollingHills',
      reliefScale: 14,
      transitionWidth: 26,
      noiseFrequency: 0.014,
    },
    right: {
      archetype: 'rollingHills',
      reliefScale: 14,
      transitionWidth: 26,
      noiseFrequency: 0.014,
    },
  },
  weather: WEATHER_SUNNY,
  palette: {
    skyTop: '#3598dc',
    skyBottom: '#8acff2',
    fogColor: '#b8e2f8',
    snowColor: '#f8fbff',
    shadowSnowTint: '#b8d4f2',
    bankTint: '#e3f0fc',
    iceTint: '#90e0ef',
    powderTint: '#ffffff',
    cliffColor: '#525760',
    sunColor: '#fff6d6',
    ambientColor: '#90c2f9',
    biomeTint: '#ffffff',
  },
  layout: {
    forkIntervalM: [520, 620],
    deliveryCadenceM: [155, 220],
    obstacles: [
      {
        targetId: 'boulder_small',
        weight: 0.45,
        pattern: 'scatter',
        band: 'slalom',
        countRange: [2, 4],
        spacingM: [22, 36],
        minSafeClearanceM: 1.5,
      },
      {
        targetId: 'pine_tree',
        weight: 0.35,
        pattern: 'staggered',
        band: 'nearEdge',
        countRange: [2, 5],
        spacingM: [20, 34],
        minSafeClearanceM: 3.2,
      },
      {
        targetId: 'boulder_large',
        weight: 0.2,
        pattern: 'scatter',
        band: 'middle',
        countRange: [1, 2],
        spacingM: [32, 48],
        minSafeClearanceM: 3.0,
      },
    ],
    presents: [
      {
        targetId: 'gift_common',
        weight: 0.536,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [4, 6],
        spacingM: [8, 13],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_uncommon',
        weight: 0.27,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [3, 5],
        spacingM: [9, 14],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_classic',
        weight: 0.125,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [2, 3],
        spacingM: [11, 16],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_rare',
        weight: 0.043,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [1, 2],
        spacingM: [14, 20],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_deluxe',
        weight: 0.026,
        pattern: 'sequence',
        band: 'nearEdge',
        countRange: [1, 1],
        spacingM: [18, 24],
        minSafeClearanceM: 0,
      },
    ],
    deliveryZones: [
      { deliveryZoneId: 'child_solo', weight: 0.5, band: 'nearEdge' },
      { deliveryZoneId: 'sled_duo', weight: 0.35, band: 'nearEdge' },
      { deliveryZoneId: 'village_plaza', weight: 0.15, band: 'nearEdge' },
    ],
    creatures: [
      {
        creatureId: 'bear_patrol',
        weight: 1.0,
        band: 'middle',
        spacingM: [160, 240],
        maxPerSegment: 1,
      },
    ],
    ramps: [
      { rampId: 'ski_ramp_gentle', weight: 0.35 },
      { rampId: 'ski_ramp_standard', weight: 0.5 },
      { rampId: 'ski_ramp_steep', weight: 0.15 },
    ],
    scenery: {
      offPisteTreeDensity: 0.55,
      rockDensity: 0.25,
      shrubDensity: 0.22,
      frostedPineChance: 0.2,
      groundMinRadius: 2.2,
      canopyMinRadius: 4.5,
      rockStyle: 'boulder',
    },
  },
  terrainFeatures: {
    macroFeatureWeights: {
      none: 0.2,
      islandDivider: 0.23,
      crevasse: 0.21,
      sideSpur: 0.36,
    },
    sideSpurThemeWeights: {
      treeHalfpipe: 0.56,
      powderGully: 0.44,
    },
    bankedBermChance: 0.32,
  },
  forkTargets: ['powder-bowl', 'granite-gorge', 'icy-black'],
};

export const STAGE_GRANITE_GORGE: StageDef = {
  id: STAGE_IDS.graniteGorge,
  name: 'Granite Gorge',
  shortName: 'Granite Gorge',
  subtitle: 'Towering alpine canyon walls with rocky slalom gates and brisk cruisers',
  difficulty: 'blue',
  pacingRole: 'intense',
  badge: {
    shape: 'square',
    color: '#2563eb',
    label: 'BLUE GORGE',
  },
  terrain: {
    pitchDeg: [19, 29],
    curveStrength: [0.006, 0.014],
    halfWidth: [11, 14],
    skirtWidth: 11,
    bankingFactor: 0.54,
    mogulDensity: 0.36,
    icePatchChance: 0.16,
    powderPatchChance: 0.14,
    rollerFrequency: 0.019,
    rollerAmplitude: 2.9,
    rampChance: 0.58,
    slalomGateChance: 0.38,
    speedPatchChance: 0.35,
  },
  landscape: {
    left: {
      archetype: 'canyonWalls',
      reliefScale: 26,
      transitionWidth: 18,
      noiseFrequency: 0.02,
    },
    right: {
      archetype: 'canyonWalls',
      reliefScale: 28,
      transitionWidth: 18,
      noiseFrequency: 0.022,
    },
  },
  weather: WEATHER_CRISP_MOUNTAIN,
  palette: {
    skyTop: '#264b78',
    skyBottom: '#a7c8e8',
    fogColor: '#c8dfef',
    snowColor: '#f3f8fe',
    shadowSnowTint: '#9dc0de',
    bankTint: '#dcebf7',
    iceTint: '#72d6e8',
    powderTint: '#ffffff',
    cliffColor: '#484d55',
    sunColor: '#ffefc7',
    ambientColor: '#7faed9',
    biomeTint: '#eaf3ff',
  },
  layout: {
    forkIntervalM: [500, 600],
    deliveryCadenceM: [155, 215],
    obstacles: [
      {
        targetId: 'boulder_large',
        weight: 0.42,
        pattern: 'gate',
        band: 'slalom',
        countRange: [2, 3],
        spacingM: [20, 30],
        minSafeClearanceM: 2.8,
      },
      {
        targetId: 'boulder_small',
        weight: 0.34,
        pattern: 'scatter',
        band: 'slalom',
        countRange: [2, 4],
        spacingM: [18, 28],
        minSafeClearanceM: 1.3,
      },
      {
        targetId: 'pine_tree',
        weight: 0.24,
        pattern: 'cluster',
        band: 'nearEdge',
        countRange: [2, 3],
        spacingM: [18, 28],
        minSafeClearanceM: 3.1,
      },
    ],
    presents: [
      {
        targetId: 'gift_common',
        weight: 0.495,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [3, 5],
        spacingM: [8, 13],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_uncommon',
        weight: 0.27,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [3, 4],
        spacingM: [9, 14],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_classic',
        weight: 0.145,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [2, 3],
        spacingM: [11, 16],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_rare',
        weight: 0.059,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [1, 2],
        spacingM: [14, 20],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_deluxe',
        weight: 0.031,
        pattern: 'sequence',
        band: 'nearEdge',
        countRange: [1, 1],
        spacingM: [18, 24],
        minSafeClearanceM: 0,
      },
    ],
    deliveryZones: [
      { deliveryZoneId: 'sled_duo', weight: 0.45, band: 'nearEdge' },
      { deliveryZoneId: 'child_solo', weight: 0.35, band: 'nearEdge' },
      { deliveryZoneId: 'village_plaza', weight: 0.2, band: 'nearEdge' },
    ],
    creatures: [
      {
        creatureId: 'bear_patrol',
        weight: 1.0,
        band: 'slalom',
        spacingM: [140, 210],
        maxPerSegment: 2,
      },
    ],
    ramps: [
      { rampId: 'ski_ramp_gentle', weight: 0.15 },
      { rampId: 'ski_ramp_standard', weight: 0.5 },
      { rampId: 'ski_ramp_steep', weight: 0.35 },
    ],
    scenery: {
      offPisteTreeDensity: 0.32,
      rockDensity: 0.72,
      shrubDensity: 0.12,
      frostedPineChance: 0.45,
      groundMinRadius: 2.0,
      canopyMinRadius: 4.2,
      rockStyle: 'boulder',
    },
  },
  terrainFeatures: {
    macroFeatureWeights: {
      none: 0.16,
      islandDivider: 0.25,
      crevasse: 0.27,
      sideSpur: 0.32,
    },
    sideSpurThemeWeights: {
      treeHalfpipe: 0.76,
      powderGully: 0.24,
    },
    bankedBermChance: 0.38,
  },
  forkTargets: ['powder-bowl', 'sunny-blue', 'icy-black', 'blizzard-ridge'],
};

export const STAGE_ICY_BLACK: StageDef = {
  id: STAGE_IDS.icyBlack,
  name: 'Icy Black Diamond',
  shortName: 'Icy Black',
  subtitle: 'Narrow glacial chute with steep crest drops, jump ramps, and rare & deluxe gifts',
  difficulty: 'black',
  pacingRole: 'intense',
  badge: {
    shape: 'diamond',
    color: '#111827',
    label: 'BLACK DIAMOND',
  },
  terrain: {
    pitchDeg: [25, 36],
    curveStrength: [0.008, 0.017],
    halfWidth: [8.5, 11.5],
    skirtWidth: 10,
    bankingFactor: 0.6,
    mogulDensity: 0.46,
    icePatchChance: 0.36,
    powderPatchChance: 0.12,
    rollerFrequency: 0.022,
    rollerAmplitude: 3.6,
    rampChance: 0.68,
    slalomGateChance: 0.45,
    speedPatchChance: 0.15,
  },
  landscape: {
    left: {
      archetype: 'canyonWalls',
      reliefScale: 24,
      transitionWidth: 20,
      noiseFrequency: 0.022,
    },
    right: {
      archetype: 'chasm',
      reliefScale: 34,
      transitionWidth: 16,
      noiseFrequency: 0.024,
      chasmWipeoutDepth: 22,
      farWallOffsetM: 75,
    },
  },
  weather: WEATHER_CRISP_MOUNTAIN,
  palette: {
    skyTop: '#1d3557',
    skyBottom: '#8fb8de',
    fogColor: '#b7d4ec',
    snowColor: '#eef6ff',
    shadowSnowTint: '#8eb6db',
    bankTint: '#cfe4f7',
    iceTint: '#5ce1e6',
    powderTint: '#f5faff',
    cliffColor: '#3d4552',
    chasmFloorColor: '#1e293b',
    sunColor: '#e0f2fe',
    ambientColor: '#72a3d4',
    biomeTint: '#d8ebff',
  },
  layout: {
    forkIntervalM: [500, 600],
    deliveryCadenceM: [155, 215],
    obstacles: [
      {
        targetId: 'boulder_large',
        weight: 0.38,
        pattern: 'gate',
        band: 'slalom',
        countRange: [2, 3],
        spacingM: [20, 30],
        minSafeClearanceM: 2.8,
      },
      {
        targetId: 'pine_tree',
        weight: 0.34,
        pattern: 'cluster',
        band: 'nearEdge',
        countRange: [2, 4],
        spacingM: [16, 26],
        minSafeClearanceM: 3.0,
      },
      {
        targetId: 'boulder_small',
        weight: 0.28,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [2, 3],
        spacingM: [18, 28],
        minSafeClearanceM: 1.2,
      },
    ],
    presents: [
      {
        targetId: 'gift_common',
        weight: 0.464,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [3, 5],
        spacingM: [8, 12],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_uncommon',
        weight: 0.27,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [3, 4],
        spacingM: [9, 13],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_classic',
        weight: 0.16,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [2, 3],
        spacingM: [10, 15],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_rare',
        weight: 0.069,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [1, 2],
        spacingM: [13, 18],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_deluxe',
        weight: 0.037,
        pattern: 'sequence',
        band: 'nearEdge',
        countRange: [1, 1],
        spacingM: [16, 22],
        minSafeClearanceM: 0,
      },
    ],
    deliveryZones: [
      { deliveryZoneId: 'sled_duo', weight: 0.5, band: 'nearEdge' },
      { deliveryZoneId: 'village_plaza', weight: 0.3, band: 'nearEdge' },
      { deliveryZoneId: 'child_solo', weight: 0.2, band: 'nearEdge' },
    ],
    creatures: [
      {
        creatureId: 'bear_patrol',
        weight: 1.0,
        band: 'slalom',
        spacingM: [120, 190],
        maxPerSegment: 2,
      },
    ],
    ramps: [
      { rampId: 'ski_ramp_gentle', weight: 0.1 },
      { rampId: 'ski_ramp_standard', weight: 0.35 },
      { rampId: 'ski_ramp_steep', weight: 0.55 },
    ],
    scenery: {
      offPisteTreeDensity: 0.35,
      rockDensity: 0.55,
      shrubDensity: 0.1,
      frostedPineChance: 0.65,
      groundMinRadius: 2.0,
      canopyMinRadius: 4.2,
      rockStyle: 'spiky',
    },
  },
  terrainFeatures: {
    macroFeatureWeights: {
      none: 0.14,
      islandDivider: 0.26,
      crevasse: 0.31,
      sideSpur: 0.29,
    },
    sideSpurThemeWeights: {
      treeHalfpipe: 0.73,
      powderGully: 0.27,
    },
    bankedBermChance: 0.35,
  },
  forkTargets: ['powder-bowl', 'sunny-blue', 'granite-gorge', 'blizzard-ridge'],
};

export const STAGE_BLIZZARD_RIDGE: StageDef = {
  id: STAGE_IDS.blizzardRidge,
  name: 'Blizzard Ridge',
  shortName: 'Blizzard Ridge',
  subtitle: 'Wind-scoured high peak pairing a left-side abyss with a banked alpine bowl',
  difficulty: 'black',
  pacingRole: 'intense',
  badge: {
    shape: 'diamond',
    color: '#111827',
    label: 'BLIZZARD PEAK',
  },
  terrain: {
    pitchDeg: [24, 34],
    curveStrength: [0.007, 0.015],
    halfWidth: [9.5, 12.5],
    skirtWidth: 10,
    bankingFactor: 0.58,
    mogulDensity: 0.42,
    icePatchChance: 0.28,
    powderPatchChance: 0.26,
    rollerFrequency: 0.021,
    rollerAmplitude: 3.3,
    rampChance: 0.62,
    slalomGateChance: 0.52,
    speedPatchChance: 0.1,
  },
  landscape: {
    left: {
      archetype: 'chasm',
      reliefScale: 36,
      transitionWidth: 16,
      noiseFrequency: 0.024,
      chasmWipeoutDepth: 22,
      farWallOffsetM: 80,
    },
    right: {
      archetype: 'alpineBowl',
      reliefScale: 26,
      transitionWidth: 22,
      noiseFrequency: 0.018,
    },
  },
  weather: WEATHER_BLIZZARD,
  palette: {
    skyTop: '#16243d',
    skyBottom: '#7894b5',
    fogColor: '#9fb8d4',
    snowColor: '#e9f2fc',
    shadowSnowTint: '#84a5c7',
    bankTint: '#c7dbf0',
    iceTint: '#48cae4',
    powderTint: '#f4f9ff',
    cliffColor: '#353d4a',
    chasmFloorColor: '#152033',
    sunColor: '#d9ecff',
    ambientColor: '#678cb5',
    biomeTint: '#c9dff7',
  },
  layout: {
    forkIntervalM: [500, 590],
    deliveryCadenceM: [155, 210],
    obstacles: [
      {
        targetId: 'boulder_large',
        weight: 0.4,
        pattern: 'gate',
        band: 'slalom',
        countRange: [2, 3],
        spacingM: [20, 30],
        minSafeClearanceM: 2.8,
      },
      {
        targetId: 'pine_tree',
        weight: 0.34,
        pattern: 'cluster',
        band: 'nearEdge',
        countRange: [2, 4],
        spacingM: [16, 26],
        minSafeClearanceM: 3.0,
      },
      {
        targetId: 'boulder_small',
        weight: 0.26,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [2, 3],
        spacingM: [18, 28],
        minSafeClearanceM: 1.2,
      },
    ],
    presents: [
      {
        targetId: 'gift_common',
        weight: 0.433,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [3, 5],
        spacingM: [8, 12],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_uncommon',
        weight: 0.27,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [3, 4],
        spacingM: [9, 13],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_classic',
        weight: 0.175,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [2, 3],
        spacingM: [10, 15],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_rare',
        weight: 0.08,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [1, 2],
        spacingM: [13, 18],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_deluxe',
        weight: 0.042,
        pattern: 'sequence',
        band: 'nearEdge',
        countRange: [1, 1],
        spacingM: [16, 22],
        minSafeClearanceM: 0,
      },
    ],
    deliveryZones: [
      { deliveryZoneId: 'sled_duo', weight: 0.45, band: 'nearEdge' },
      { deliveryZoneId: 'village_plaza', weight: 0.35, band: 'nearEdge' },
      { deliveryZoneId: 'child_solo', weight: 0.2, band: 'nearEdge' },
    ],
    creatures: [
      {
        creatureId: 'bear_patrol',
        weight: 1.0,
        band: 'slalom',
        spacingM: [120, 190],
        maxPerSegment: 2,
      },
    ],
    ramps: [
      { rampId: 'ski_ramp_gentle', weight: 0.1 },
      { rampId: 'ski_ramp_standard', weight: 0.4 },
      { rampId: 'ski_ramp_steep', weight: 0.5 },
    ],
    scenery: {
      offPisteTreeDensity: 0.28,
      rockDensity: 0.65,
      shrubDensity: 0.08,
      frostedPineChance: 0.85,
      groundMinRadius: 2.0,
      canopyMinRadius: 4.2,
      rockStyle: 'spiky',
    },
  },
  terrainFeatures: {
    macroFeatureWeights: {
      none: 0.16,
      islandDivider: 0.23,
      crevasse: 0.28,
      sideSpur: 0.33,
    },
    sideSpurThemeWeights: {
      powderGully: 0.52,
      treeHalfpipe: 0.48,
    },
    bankedBermChance: 0.38,
  },
  forkTargets: ['powder-bowl', 'sunny-blue', 'granite-gorge', 'icy-black'],
};

export const GOAL_STAGE_ID = 'goal-basin';

export const STAGE_GOAL_BASIN: StageDef = {
  id: GOAL_STAGE_ID,
  name: 'Finish Basin',
  shortName: 'Finish',
  subtitle: 'Wide alpine landing plaza with three route gates',
  difficulty: 'green',
  pacingRole: 'breather',
  badge: {
    shape: 'circle',
    color: '#d97706',
    label: 'FINISH',
  },
  terrain: {
    pitchDeg: [1.0, 1.5],
    curveStrength: [0, 0],
    halfWidth: [30, 30],
    skirtWidth: 12,
    bankingFactor: 0,
    mogulDensity: 0,
    icePatchChance: 0,
    powderPatchChance: 0,
    rollerFrequency: 0,
    rollerAmplitude: 0,
    rampChance: 0,
    slalomGateChance: 0,
    speedPatchChance: 0,
  },
  landscape: {
    left: {
      archetype: 'alpineBowl',
      reliefScale: 18,
      transitionWidth: 28,
      noiseFrequency: 0.012,
    },
    right: {
      archetype: 'alpineBowl',
      reliefScale: 18,
      transitionWidth: 28,
      noiseFrequency: 0.012,
    },
  },
  weather: WEATHER_SUNNY,
  palette: {
    skyTop: '#3da3e3',
    skyBottom: '#93d5f5',
    fogColor: '#bfe6fa',
    snowColor: '#ffffff',
    shadowSnowTint: '#c3ddf5',
    bankTint: '#eaf5ff',
    iceTint: '#9be7f2',
    powderTint: '#ffffff',
    cliffColor: '#5a5e66',
    sunColor: '#fff9df',
    ambientColor: '#9ecbfa',
    biomeTint: '#ffffff',
  },
  layout: {
    forkIntervalM: [200, 200],
    deliveryCadenceM: [200, 200],
    obstacles: [],
    presents: [],
    deliveryZones: [],
    creatures: [],
    ramps: [],
    scenery: {
      offPisteTreeDensity: 0.45,
      rockDensity: 0.08,
      shrubDensity: 0.16,
      frostedPineChance: 0.1,
      groundMinRadius: 2.2,
      canopyMinRadius: 4.4,
      rockStyle: 'boulder',
    },
  },
  forkTargets: [],
};

export const WEATHER_PROFILES: Readonly<Record<string, WeatherProfile>> = {
  [WEATHER_SUNNY.id]: WEATHER_SUNNY,
  [WEATHER_CRISP_MOUNTAIN.id]: WEATHER_CRISP_MOUNTAIN,
  [WEATHER_BLIZZARD.id]: WEATHER_BLIZZARD,
};

/** The 5 canonical Endless Slopes / archetype base stages. */
export const BASE_STAGES: readonly StageDef[] = [
  STAGE_POWDER_BOWL,
  STAGE_SUNNY_BLUE,
  STAGE_GRANITE_GORGE,
  STAGE_ICY_BLACK,
  STAGE_BLIZZARD_RIDGE,
];

/**
 * Pure single-level stage derivation helper.
 * Derives a new immutable `StageDef` from a canonical base stage (never from an already-derived
 * stage), optionally layering a reusable `offPisteTheme` before explicit per-stage overrides.
 */
export function deriveStage(baseStage: StageDef, spec: StageDerivationSpec): StageDef {
  if (baseStage.baseStageId !== undefined) {
    throw new Error(
      `deriveStage('${spec.id}') must derive from a canonical base stage, not derived stage '${baseStage.id}'`,
    );
  }

  const theme = spec.chapterTheme ?? spec.offPisteTheme;
  const baseLandscape = theme ? theme.landscape : baseStage.landscape;
  const landscape = spec.landscape
    ? {
        left: spec.landscape.left ?? baseLandscape.left,
        right: spec.landscape.right ?? baseLandscape.right,
      }
    : baseLandscape;

  const baseScenery = theme ? theme.scenery : baseStage.layout.scenery;
  const scenery = spec.layout?.scenery
    ? { ...baseScenery, ...spec.layout.scenery }
    : baseScenery;

  const layout = spec.layout
    ? {
        ...baseStage.layout,
        ...spec.layout,
        scenery,
      }
    : scenery === baseStage.layout.scenery
      ? baseStage.layout
      : {
          ...baseStage.layout,
          scenery,
        };

  const terrain = spec.terrain ? { ...baseStage.terrain, ...spec.terrain } : baseStage.terrain;
  const weather =
    theme?.weather || spec.weather
      ? { ...baseStage.weather, ...theme?.weather, ...spec.weather }
      : baseStage.weather;
  const palette =
    theme?.palette || spec.palette
      ? { ...baseStage.palette, ...theme?.palette, ...spec.palette }
      : baseStage.palette;

  const derived: Omit<StageDef, 'terrainFeatures'> & {
    terrainFeatures?: StageDef['terrainFeatures'];
  } = {
    ...baseStage,
    id: spec.id,
    baseStageId: baseStage.id,
    name: spec.name,
    shortName: spec.shortName,
    subtitle: spec.subtitle ?? baseStage.subtitle,
    difficulty: spec.difficulty ?? baseStage.difficulty,
    pacingRole: spec.pacingRole ?? baseStage.pacingRole,
    badge: spec.badge ?? baseStage.badge,
    terrain,
    landscape,
    weather,
    palette,
    layout,
    forkTargets: spec.forkTargets,
  };

  if (spec.terrainFeatures === null) {
    delete derived.terrainFeatures;
  } else if (spec.terrainFeatures !== undefined) {
    derived.terrainFeatures = baseStage.terrainFeatures
      ? { ...baseStage.terrainFeatures, ...spec.terrainFeatures }
      : spec.terrainFeatures;
  }

  return derived;
}
