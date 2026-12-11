import type { SkierDef } from './types';

export const DEFAULT_SKIER_ID = 'skier_fox';

export const SKIER_FOX: SkierDef = {
  id: 'skier_fox',
  name: 'Fox',
  selectable: true,
  skillTier: 'Intermediate',
  tagline: 'Fast, sharp, and agile.',
  visual: {
    kind: 'procedural',
    preset: 'skier',
    palette: ['#2b6b84', '#cc5c2c', '#d9a63d', '#2d7b92'],
    scale: 1.0,
    variant: 'fox',
    outline: true,
  },
  stats: {
    maxSpeed: 34.5,
    carveGrip: 1.08,
    presentCapacity: 12,
    wipeoutRecoverySec: 1.15,
    invulnerableSec: 1.5,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  handling: {
    snowDragScale: 1.00,
    airDragScale: 1.00,
    steepAccelScale: 1.10,
    turnResponsiveness: 1.07,
    shallowTurnScrub: 0.020,
    wideCarveScrub: 0.16,
    wideCarveThresholdSin: 0.58,
    carveEfficiencyScale: 1.06,
    tuckDragScale: 0.60,
    tuckSpeedBonusMps: 5.0,
    tuckAccelScale: 1.14,
    pickupRadiusScale: 1.00,
    deliveryRadiusScale: 1.00,
  },
};

export const SKIER_BADGER: SkierDef = {
  id: 'skier_badger',
  name: 'Badger',
  selectable: true,
  skillTier: 'Novice',
  tagline: 'Steady grip on steep slopes.',
  visual: {
    kind: 'procedural',
    preset: 'skier',
    palette: ['#ece0cb', '#6a5f4d', '#a83834', '#8b6d4b'],
    scale: 1.0,
    variant: 'badger',
    outline: true,
  },
  stats: {
    maxSpeed: 25.5,
    carveGrip: 1.18,
    presentCapacity: 16,
    wipeoutRecoverySec: 0.85,
    invulnerableSec: 1.9,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  handling: {
    snowDragScale: 1.65,
    airDragScale: 1.85,
    steepAccelScale: 0.90,
    turnResponsiveness: 1.16,
    shallowTurnScrub: 0.28,
    wideCarveScrub: 0.34,
    wideCarveThresholdSin: 0.25,
    carveEfficiencyScale: 0.72,
    tuckDragScale: 0.90,
    tuckSpeedBonusMps: 1.0,
    tuckAccelScale: 1.04,
    pickupRadiusScale: 1.45,
    deliveryRadiusScale: 1.30,
  },
  perk: {
    type: 'stumbleGuard',
    value: 1,
  },
};

export const SKIER_JACKALOPE: SkierDef = {
  id: 'skier_jackalope',
  name: 'Jackalope',
  selectable: true,
  skillTier: 'Expert',
  tagline: 'Blistering speed on the edge.',
  visual: {
    kind: 'procedural',
    preset: 'skier',
    palette: ['#8f7356', '#725941', '#b63842', '#cfd8e3'],
    scale: 1.0,
    variant: 'jackalope',
    outline: true,
  },
  stats: {
    maxSpeed: 42.5,
    carveGrip: 1.04,
    presentCapacity: 10,
    wipeoutRecoverySec: 1.25,
    invulnerableSec: 1.4,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  handling: {
    snowDragScale: 0.68,
    airDragScale: 0.64,
    steepAccelScale: 1.25,
    turnResponsiveness: 0.98,
    shallowTurnScrub: 0.010,
    wideCarveScrub: 0.10,
    wideCarveThresholdSin: 0.65,
    carveEfficiencyScale: 1.02,
    tuckDragScale: 0.76,
    tuckSpeedBonusMps: 2.5,
    tuckAccelScale: 1.08,
    pickupRadiusScale: 1.00,
    deliveryRadiusScale: 1.00,
    highSpeedRadiusScale: 0.84,
    highSpeedRadiusStartMps: 26,
    highSpeedRadiusFullMps: 40,
  },
  perk: {
    type: 'airBoost',
    value: 1.24,
  },
};

export const SKIER_GNOME: SkierDef = {
  id: 'skier_gnome',
  name: 'Gnome',
  selectable: true,
  skillTier: 'Balanced',
  tagline: 'Smooth, nimble carving.',
  visual: {
    kind: 'procedural',
    preset: 'skier',
    palette: ['#3b6987', '#5d4536', '#9b2c2a', '#c29b68'],
    scale: 1.0,
    variant: 'gnome',
    outline: true,
  },
  stats: {
    maxSpeed: 30.5,
    carveGrip: 1.14,
    presentCapacity: 14,
    wipeoutRecoverySec: 1.10,
    invulnerableSec: 1.65,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  handling: {
    snowDragScale: 1.20,
    airDragScale: 1.25,
    steepAccelScale: 1.00,
    turnResponsiveness: 1.08,
    shallowTurnScrub: 0.042,
    wideCarveScrub: 0.42,
    wideCarveThresholdSin: 0.40,
    carveEfficiencyScale: 1.12,
    tuckDragScale: 0.82,
    tuckSpeedBonusMps: 2.0,
    tuckAccelScale: 1.06,
    pickupRadiusScale: 1.00,
    deliveryRadiusScale: 1.00,
  },
  perk: {
    type: 'powderFloat',
    value: 1.65,
  },
};

export const SKIER_NUTCRACKER: SkierDef = {
  id: 'skier_nutcracker',
  name: 'Nutcracker',
  selectable: false,
  skillTier: 'Intermediate',
  tagline: 'Iron edges on sheer ice.',
  visual: {
    kind: 'procedural',
    preset: 'skier',
    palette: ['#246a5a', '#b82a2a', '#e3b64c', '#9f2b2a'],
    scale: 1.0,
    variant: 'nutcracker',
    outline: true,
  },
  stats: {
    maxSpeed: 41.5,
    carveGrip: 1.2,
    presentCapacity: 11,
    wipeoutRecoverySec: 1.1,
    invulnerableSec: 1.5,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  handling: {
    snowDragScale: 1.20,
    airDragScale: 1.25,
    steepAccelScale: 1.00,
    turnResponsiveness: 1.05,
    shallowTurnScrub: 0.04,
    wideCarveScrub: 0.28,
    wideCarveThresholdSin: 0.45,
    carveEfficiencyScale: 1.05,
    tuckDragScale: 0.82,
    tuckSpeedBonusMps: 2.0,
    tuckAccelScale: 1.06,
    pickupRadiusScale: 1.00,
    deliveryRadiusScale: 1.00,
  },
  perk: {
    type: 'iceGrip',
    value: 1.65,
  },
};

export const SKIER_CLOCKWORK: SkierDef = {
  id: 'skier_clockwork',
  name: 'Clockwork Man',
  selectable: false,
  skillTier: 'Balanced',
  tagline: 'Winds back the setting sun.',
  visual: {
    kind: 'procedural',
    preset: 'skier',
    palette: ['#c99c52', '#8f6530', '#f4efe2', '#b78e59'],
    scale: 1.0,
    variant: 'clockwork',
    outline: true,
  },
  stats: {
    maxSpeed: 40,
    carveGrip: 1.1,
    presentCapacity: 13,
    wipeoutRecoverySec: 1.05,
    invulnerableSec: 1.6,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  handling: {
    snowDragScale: 1.00,
    airDragScale: 1.00,
    steepAccelScale: 1.00,
    turnResponsiveness: 1.02,
    shallowTurnScrub: 0.05,
    wideCarveScrub: 0.28,
    wideCarveThresholdSin: 0.45,
    carveEfficiencyScale: 1.00,
    tuckDragScale: 0.80,
    tuckSpeedBonusMps: 2.5,
    tuckAccelScale: 1.08,
    pickupRadiusScale: 1.00,
    deliveryRadiusScale: 1.00,
  },
  perk: {
    type: 'daylightClock',
    value: 1,
  },
};

export const SKIER_ORDER: readonly string[] = [
  SKIER_BADGER.id,
  SKIER_GNOME.id,
  SKIER_FOX.id,
  SKIER_JACKALOPE.id,
  SKIER_NUTCRACKER.id,
  SKIER_CLOCKWORK.id,
];

export const SKIERS: Readonly<Record<string, SkierDef>> = {
  [SKIER_FOX.id]: SKIER_FOX,
  [SKIER_BADGER.id]: SKIER_BADGER,
  [SKIER_JACKALOPE.id]: SKIER_JACKALOPE,
  [SKIER_GNOME.id]: SKIER_GNOME,
  [SKIER_NUTCRACKER.id]: SKIER_NUTCRACKER,
  [SKIER_CLOCKWORK.id]: SKIER_CLOCKWORK,
};

export function getSkierDef(id: string): SkierDef | undefined {
  return SKIERS[id];
}

export function getAllSkiers(): readonly SkierDef[] {
  return SKIER_ORDER.map((id) => SKIERS[id]!);
}

export function getSelectableSkiers(): readonly SkierDef[] {
  return getAllSkiers().filter((skier) => skier.selectable);
}
