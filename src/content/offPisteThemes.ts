import type { ChapterThemeDef } from './types';

export const OFF_PISTE_THEME_MORNING_MEADOW: ChapterThemeDef = {
  id: 'morning_meadow',
  landscape: {
    left: { archetype: 'rollingHills', reliefScale: 10, transitionWidth: 30, noiseFrequency: 0.012 },
    right: { archetype: 'rollingHills', reliefScale: 12, transitionWidth: 30, noiseFrequency: 0.012 },
  },
  scenery: {
    offPisteTreeDensity: 0.42,
    rockDensity: 0.08,
    shrubDensity: 0.4,
    frostedPineChance: 0.0,
    groundMinRadius: 2.2,
    canopyMinRadius: 4.4,
    rockStyle: 'boulder',
  },
};

export const OFF_PISTE_THEME_PINECREST_CATHEDRAL: ChapterThemeDef = {
  id: 'pinecrest_cathedral',
  landscape: {
    left: { archetype: 'alpineBowl', reliefScale: 22, transitionWidth: 24, noiseFrequency: 0.014 },
    right: { archetype: 'canyonWalls', reliefScale: 19, transitionWidth: 24, noiseFrequency: 0.016 },
  },
  scenery: {
    offPisteTreeDensity: 0.92,
    rockDensity: 0.16,
    shrubDensity: 0.22,
    frostedPineChance: 0.35,
    groundMinRadius: 2.1,
    canopyMinRadius: 3.8,
    rockStyle: 'boulder',
  },
};

export const OFF_PISTE_THEME_SUNLIT_TERRACES: ChapterThemeDef = {
  id: 'sunlit_terraces',
  landscape: {
    left: { archetype: 'terracedCliffs', reliefScale: 18, transitionWidth: 24, noiseFrequency: 0.013 },
    right: { archetype: 'alpineBowl', reliefScale: 22, transitionWidth: 26, noiseFrequency: 0.014 },
  },
  scenery: {
    offPisteTreeDensity: 0.28,
    rockDensity: 0.24,
    shrubDensity: 0.46,
    frostedPineChance: 0.78,
    groundMinRadius: 2.2,
    canopyMinRadius: 4.5,
    rockStyle: 'boulder',
  },
};

export const OFF_PISTE_THEME_CEDAR_RIDGE: ChapterThemeDef = {
  id: 'cedar_ridge',
  landscape: {
    left: { archetype: 'canyonWalls', reliefScale: 24, transitionWidth: 20, noiseFrequency: 0.019 },
    right: { archetype: 'rollingHills', reliefScale: 15, transitionWidth: 26, noiseFrequency: 0.014 },
  },
  scenery: {
    offPisteTreeDensity: 0.76,
    rockDensity: 0.38,
    shrubDensity: 0.16,
    frostedPineChance: 0.18,
    groundMinRadius: 2.1,
    canopyMinRadius: 4.1,
    rockStyle: 'boulder',
  },
};

export const OFF_PISTE_THEME_GRANITE_SWITCHBACK: ChapterThemeDef = {
  id: 'granite_switchback',
  landscape: {
    left: { archetype: 'terracedCliffs', reliefScale: 28, transitionWidth: 16, noiseFrequency: 0.016 },
    right: { archetype: 'terracedCliffs', reliefScale: 26, transitionWidth: 17, noiseFrequency: 0.016 },
  },
  scenery: {
    offPisteTreeDensity: 0.26,
    rockDensity: 0.72,
    shrubDensity: 0.06,
    frostedPineChance: 0.72,
    groundMinRadius: 2.0,
    canopyMinRadius: 4.3,
    rockStyle: 'spiky',
  },
};

export const OFF_PISTE_THEME_BOULDER_GORGE: ChapterThemeDef = {
  id: 'boulder_gorge',
  landscape: {
    left: { archetype: 'canyonWalls', reliefScale: 30, transitionWidth: 15, noiseFrequency: 0.021 },
    right: { archetype: 'canyonWalls', reliefScale: 32, transitionWidth: 15, noiseFrequency: 0.022 },
  },
  scenery: {
    offPisteTreeDensity: 0.4,
    rockDensity: 0.76,
    shrubDensity: 0.1,
    frostedPineChance: 0.42,
    groundMinRadius: 2.0,
    canopyMinRadius: 4.2,
    rockStyle: 'boulder',
  },
};

export const OFF_PISTE_THEME_ALPINE_SPIRE: ChapterThemeDef = {
  id: 'alpine_spire',
  landscape: {
    left: { archetype: 'terracedCliffs', reliefScale: 35, transitionWidth: 13, noiseFrequency: 0.015 },
    right: { archetype: 'alpineBowl', reliefScale: 28, transitionWidth: 20, noiseFrequency: 0.016 },
  },
  scenery: {
    offPisteTreeDensity: 0.58,
    rockDensity: 0.52,
    shrubDensity: 0.08,
    frostedPineChance: 0.8,
    groundMinRadius: 2.0,
    canopyMinRadius: 4.1,
    rockStyle: 'spiky',
  },
};

export const OFF_PISTE_THEME_GLACIER_CHUTE: ChapterThemeDef = {
  id: 'glacier_chute',
  landscape: {
    left: { archetype: 'canyonWalls', reliefScale: 30, transitionWidth: 16, noiseFrequency: 0.022 },
    right: {
      archetype: 'chasm',
      reliefScale: 36,
      transitionWidth: 16,
      noiseFrequency: 0.024,
      chasmWipeoutDepth: 22,
      farWallOffsetM: 75,
    },
  },
  scenery: {
    offPisteTreeDensity: 0.14,
    rockDensity: 0.82,
    shrubDensity: 0.0,
    frostedPineChance: 0.95,
    groundMinRadius: 2.0,
    canopyMinRadius: 4.3,
    rockStyle: 'boulder',
  },
};

export const OFF_PISTE_THEME_FROSTBITE_RIM: ChapterThemeDef = {
  id: 'frostbite_rim',
  landscape: {
    left: {
      archetype: 'chasm',
      reliefScale: 36,
      transitionWidth: 16,
      noiseFrequency: 0.024,
      chasmWipeoutDepth: 22,
      farWallOffsetM: 80,
    },
    right: { archetype: 'terracedCliffs', reliefScale: 34, transitionWidth: 13, noiseFrequency: 0.015 },
  },
  scenery: {
    offPisteTreeDensity: 0.44,
    rockDensity: 0.58,
    shrubDensity: 0.04,
    frostedPineChance: 0.92,
    groundMinRadius: 2.0,
    canopyMinRadius: 4.2,
    rockStyle: 'spiky',
  },
};

export const OFF_PISTE_THEME_RAZORBACK_PASS: ChapterThemeDef = {
  id: 'razorback_pass',
  landscape: {
    left: { archetype: 'terracedCliffs', reliefScale: 38, transitionWidth: 12, noiseFrequency: 0.016 },
    right: {
      archetype: 'chasm',
      reliefScale: 40,
      transitionWidth: 15,
      noiseFrequency: 0.025,
      chasmWipeoutDepth: 22,
      farWallOffsetM: 70,
    },
  },
  scenery: {
    offPisteTreeDensity: 0.1,
    rockDensity: 0.9,
    shrubDensity: 0.0,
    frostedPineChance: 0.98,
    groundMinRadius: 2.0,
    canopyMinRadius: 4.3,
    rockStyle: 'spiky',
  },
};

export const OFF_PISTE_THEME_WHITEOUT_WALL: ChapterThemeDef = {
  id: 'whiteout_wall',
  landscape: {
    left: {
      archetype: 'chasm',
      reliefScale: 40,
      transitionWidth: 15,
      noiseFrequency: 0.025,
      chasmWipeoutDepth: 22,
      farWallOffsetM: 85,
    },
    right: { archetype: 'canyonWalls', reliefScale: 38, transitionWidth: 14, noiseFrequency: 0.024 },
  },
  scenery: {
    offPisteTreeDensity: 0.34,
    rockDensity: 0.56,
    shrubDensity: 0.0,
    frostedPineChance: 1.0,
    groundMinRadius: 2.0,
    canopyMinRadius: 4.2,
    rockStyle: 'spiky',
  },
};

export const OFF_PISTE_THEME_SUNSET_SUMMIT: ChapterThemeDef = {
  id: 'sunset_summit',
  landscape: {
    left: { archetype: 'canyonWalls', reliefScale: 40, transitionWidth: 14, noiseFrequency: 0.024 },
    right: {
      archetype: 'chasm',
      reliefScale: 42,
      transitionWidth: 15,
      noiseFrequency: 0.025,
      chasmWipeoutDepth: 22,
      farWallOffsetM: 90,
    },
  },
  scenery: {
    offPisteTreeDensity: 0.08,
    rockDensity: 0.92,
    shrubDensity: 0.0,
    frostedPineChance: 1.0,
    groundMinRadius: 2.0,
    canopyMinRadius: 4.3,
    rockStyle: 'spiky',
  },
};

export const OFF_PISTE_THEMES: readonly ChapterThemeDef[] = [
  OFF_PISTE_THEME_MORNING_MEADOW,
  OFF_PISTE_THEME_PINECREST_CATHEDRAL,
  OFF_PISTE_THEME_SUNLIT_TERRACES,
  OFF_PISTE_THEME_CEDAR_RIDGE,
  OFF_PISTE_THEME_GRANITE_SWITCHBACK,
  OFF_PISTE_THEME_BOULDER_GORGE,
  OFF_PISTE_THEME_ALPINE_SPIRE,
  OFF_PISTE_THEME_GLACIER_CHUTE,
  OFF_PISTE_THEME_FROSTBITE_RIM,
  OFF_PISTE_THEME_RAZORBACK_PASS,
  OFF_PISTE_THEME_WHITEOUT_WALL,
  OFF_PISTE_THEME_SUNSET_SUMMIT,
];

export const CHAPTER_THEMES: readonly ChapterThemeDef[] = OFF_PISTE_THEMES;
