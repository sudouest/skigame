import type {
  StageDef,
  StageRockStyle,
  StageTerrainFeaturesSpec,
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
    slalomGateChance: 0.45,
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
    forkIntervalM: [270, 350],
    islandDividerChance: 0.15,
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
        weight: 0.44,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [4, 6],
        spacingM: [8, 12],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_uncommon',
        weight: 0.28,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [3, 5],
        spacingM: [9, 13],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_classic',
        weight: 0.17,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [2, 3],
        spacingM: [11, 16],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_rare',
        weight: 0.08,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [1, 2],
        spacingM: [14, 20],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_deluxe',
        weight: 0.03,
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
    pisteFeatureWeights: {
      halfpipe: 0.14,
      splitShelf: 0.1,
      bankedBerm: 0.06,
    },
    overhangWeights: {
      timberSnowShed: 0.12,
    },
    sideSpurChance: 0.55,
    sideSpurThemeWeights: {
      powderGully: 0.5,
      treeHalfpipe: 0.38,
      shedShortcut: 0.12,
    },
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
    slalomGateChance: 0.58,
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
    forkIntervalM: [280, 360],
    islandDividerChance: 0.25,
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
        weight: 0.4,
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
        weight: 0.19,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [2, 3],
        spacingM: [11, 16],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_rare',
        weight: 0.1,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [1, 2],
        spacingM: [14, 20],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_deluxe',
        weight: 0.04,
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
    pisteFeatureWeights: {
      halfpipe: 0.1,
      bankedBerm: 0.12,
      splitShelf: 0.06,
      snowBridge: 0.09,
    },
    overhangWeights: {
      timberSnowShed: 0.16,
    },
    sideSpurChance: 0.55,
    sideSpurThemeWeights: {
      treeHalfpipe: 0.42,
      powderGully: 0.33,
      shedShortcut: 0.25,
    },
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
    slalomGateChance: 0.68,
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
    forkIntervalM: [260, 340],
    islandDividerChance: 0.4,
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
        weight: 0.34,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [3, 5],
        spacingM: [8, 13],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_uncommon',
        weight: 0.26,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [3, 4],
        spacingM: [9, 14],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_classic',
        weight: 0.21,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [2, 3],
        spacingM: [11, 16],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_rare',
        weight: 0.13,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [1, 2],
        spacingM: [14, 20],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_deluxe',
        weight: 0.06,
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
    pisteFeatureWeights: {
      bankedBerm: 0.16,
      snowBridge: 0.14,
      halfpipe: 0.06,
      splitShelf: 0.06,
    },
    overhangWeights: {
      timberSnowShed: 0.22,
    },
    sideSpurChance: 0.6,
    sideSpurThemeWeights: {
      treeHalfpipe: 0.48,
      shedShortcut: 0.37,
      powderGully: 0.15,
    },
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
    slalomGateChance: 0.78,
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
    forkIntervalM: [260, 340],
    islandDividerChance: 0.45,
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
        weight: 0.3,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [3, 5],
        spacingM: [8, 12],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_uncommon',
        weight: 0.25,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [3, 4],
        spacingM: [9, 13],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_classic',
        weight: 0.21,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [2, 3],
        spacingM: [10, 15],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_rare',
        weight: 0.15,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [1, 2],
        spacingM: [13, 18],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_deluxe',
        weight: 0.09,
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
    pisteFeatureWeights: {
      snowBridge: 0.13,
      splitShelf: 0.11,
      halfpipe: 0.1,
      bankedBerm: 0.06,
    },
    overhangWeights: {
      glacialIceArch: 0.24,
      timberSnowShed: 0.06,
    },
    sideSpurChance: 0.65,
    sideSpurThemeWeights: {
      shedShortcut: 0.45,
      treeHalfpipe: 0.4,
      powderGully: 0.15,
    },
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
    slalomGateChance: 0.85,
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
    forkIntervalM: [260, 330],
    islandDividerChance: 0.35,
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
        weight: 0.28,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [3, 5],
        spacingM: [8, 12],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_uncommon',
        weight: 0.24,
        pattern: 'sequence',
        band: 'onPath',
        countRange: [3, 4],
        spacingM: [9, 13],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_classic',
        weight: 0.21,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [2, 3],
        spacingM: [10, 15],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_rare',
        weight: 0.16,
        pattern: 'sequence',
        band: 'slalom',
        countRange: [1, 2],
        spacingM: [13, 18],
        minSafeClearanceM: 0,
      },
      {
        targetId: 'gift_deluxe',
        weight: 0.11,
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
    pisteFeatureWeights: {
      bankedBerm: 0.14,
      snowBridge: 0.12,
      splitShelf: 0.08,
      halfpipe: 0.06,
    },
    overhangWeights: {
      timberSnowShed: 0.18,
      glacialIceArch: 0.18,
    },
    sideSpurChance: 0.6,
    sideSpurThemeWeights: {
      shedShortcut: 0.42,
      powderGully: 0.3,
      treeHalfpipe: 0.28,
    },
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
    islandDividerChance: 0,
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

export const STAGES: Readonly<Record<string, StageDef>> = {
  [STAGE_POWDER_BOWL.id]: STAGE_POWDER_BOWL,
  [STAGE_SUNNY_BLUE.id]: STAGE_SUNNY_BLUE,
  [STAGE_GRANITE_GORGE.id]: STAGE_GRANITE_GORGE,
  [STAGE_ICY_BLACK.id]: STAGE_ICY_BLACK,
  [STAGE_BLIZZARD_RIDGE.id]: STAGE_BLIZZARD_RIDGE,
};

const SPECIAL_STAGES: Readonly<Record<string, StageDef>> = {
  [GOAL_STAGE_ID]: STAGE_GOAL_BASIN,
};

export const WEATHER_PROFILES: Readonly<Record<string, WeatherProfile>> = {
  [WEATHER_SUNNY.id]: WEATHER_SUNNY,
  [WEATHER_CRISP_MOUNTAIN.id]: WEATHER_CRISP_MOUNTAIN,
  [WEATHER_BLIZZARD.id]: WEATHER_BLIZZARD,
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

  if (
    !checkProb(spec.pisteFeatureChance) ||
    !checkProb(spec.overhangChance) ||
    !checkProb(spec.sideSpurChance)
  ) {
    return false;
  }

  const pf = spec.pisteFeatureWeights;
  if (
    pf !== undefined &&
    (!checkWeight(pf.halfpipe) ||
      !checkWeight(pf.bankedBerm) ||
      !checkWeight(pf.splitShelf) ||
      !checkWeight(pf.snowBridge))
  ) {
    return false;
  }

  const oh = spec.overhangWeights;
  if (oh !== undefined && (!checkWeight(oh.timberSnowShed) || !checkWeight(oh.glacialIceArch))) {
    return false;
  }

  const sp = spec.sideSpurThemeWeights;
  if (
    sp !== undefined &&
    (!checkWeight(sp.treeHalfpipe) ||
      !checkWeight(sp.powderGully) ||
      !checkWeight(sp.shedShortcut))
  ) {
    return false;
  }

  return true;
}

export function getAllStages(): readonly StageDef[] {
  return [
    STAGE_POWDER_BOWL,
    STAGE_SUNNY_BLUE,
    STAGE_GRANITE_GORGE,
    STAGE_ICY_BLACK,
    STAGE_BLIZZARD_RIDGE,
  ];
}
