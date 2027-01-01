import type { SkierDef } from './types';

export const DEFAULT_SKIER_ID = 'skier_fox';

export const SKIER_FOX: SkierDef = {
  id: 'skier_fox',
  name: 'Fox',
  selectable: true,
  skillTier: 'Expert',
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
    minSpeed: 14.5,
    maxSpeed: 34.5,
    presentCapacity: 12,
    wipeoutRecoverySec: 1.15,
    invulnerableSec: 1.5,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  handling: {
    dragScale: 1.00,
    turnRate: 1.08,
    edgeGrip: 1.00,
    carveScrub: 0.18,
    tuckBoost: 5.0,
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
    minSpeed: 11.0,
    maxSpeed: 25.5,
    presentCapacity: 16,
    wipeoutRecoverySec: 0.85,
    invulnerableSec: 1.9,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  handling: {
    dragScale: 1.75,
    turnRate: 1.18,
    edgeGrip: 1.22,
    carveScrub: 0.72,
    tuckBoost: 1.0,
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
  skillTier: 'Master',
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
    minSpeed: 17.0,
    maxSpeed: 42.5,
    presentCapacity: 10,
    wipeoutRecoverySec: 1.25,
    invulnerableSec: 1.4,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  handling: {
    dragScale: 0.66,
    turnRate: 0.92,
    edgeGrip: 0.86,
    carveScrub: 0.08,
    tuckBoost: 2.5,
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
  skillTier: 'Intermediate',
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
    minSpeed: 13.0,
    maxSpeed: 30.5,
    presentCapacity: 14,
    wipeoutRecoverySec: 1.10,
    invulnerableSec: 1.65,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  handling: {
    dragScale: 1.22,
    turnRate: 1.12,
    edgeGrip: 1.15,
    carveScrub: 0.50,
    tuckBoost: 2.0,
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
  skillTier: 'Expert',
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
    minSpeed: 16.5,
    maxSpeed: 41.5,
    presentCapacity: 11,
    wipeoutRecoverySec: 1.1,
    invulnerableSec: 1.5,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  handling: {
    dragScale: 1.18,
    turnRate: 1.02,
    edgeGrip: 1.28,
    carveScrub: 0.26,
    tuckBoost: 2.0,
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
  skillTier: 'Intermediate',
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
    minSpeed: 16.0,
    maxSpeed: 40,
    presentCapacity: 13,
    wipeoutRecoverySec: 1.05,
    invulnerableSec: 1.6,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  handling: {
    dragScale: 1.00,
    turnRate: 1.00,
    edgeGrip: 1.08,
    carveScrub: 0.26,
    tuckBoost: 2.5,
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
