import type { SkierDef } from './types';

export const DEFAULT_SKIER_ID = 'skier_fox';

export const SKIER_FOX: SkierDef = {
  id: 'skier_fox',
  name: 'Fox',
  visual: {
    kind: 'procedural',
    preset: 'skier',
    palette: ['#2b6b84', '#cc5c2c', '#d9a63d', '#2d7b92'],
    scale: 1.0,
    variant: 'fox',
    outline: true,
  },
  stats: {
    maxSpeed: 39.5,
    carveGrip: 1.05,
    jumpImpulse: 9.4,
    presentCapacity: 12,
    wipeoutRecoverySec: 1.15,
    invulnerableSec: 1.5,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  perk: {
    type: 'pickupMagnet',
    value: 1.55,
  },
};

export const SKIER_BADGER: SkierDef = {
  id: 'skier_badger',
  name: 'Badger',
  visual: {
    kind: 'procedural',
    preset: 'skier',
    palette: ['#ece0cb', '#6a5f4d', '#a83834', '#8b6d4b'],
    scale: 1.0,
    variant: 'badger',
    outline: true,
  },
  stats: {
    maxSpeed: 37.5,
    carveGrip: 1.04,
    jumpImpulse: 8.6,
    presentCapacity: 16,
    wipeoutRecoverySec: 1.0,
    invulnerableSec: 1.85,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  perk: {
    type: 'stumbleGuard',
    value: 1,
  },
};

export const SKIER_JACKALOPE: SkierDef = {
  id: 'skier_jackalope',
  name: 'Jackalope',
  visual: {
    kind: 'procedural',
    preset: 'skier',
    palette: ['#8f7356', '#725941', '#b63842', '#cfd8e3'],
    scale: 1.0,
    variant: 'jackalope',
    outline: true,
  },
  stats: {
    maxSpeed: 43,
    carveGrip: 1.06,
    jumpImpulse: 10.8,
    presentCapacity: 10,
    wipeoutRecoverySec: 1.1,
    invulnerableSec: 1.4,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  perk: {
    type: 'airBoost',
    value: 1.24,
  },
};

export const SKIER_GNOME: SkierDef = {
  id: 'skier_gnome',
  name: 'Gnome',
  visual: {
    kind: 'procedural',
    preset: 'skier',
    palette: ['#3b6987', '#5d4536', '#9b2c2a', '#c29b68'],
    scale: 1.0,
    variant: 'gnome',
    outline: true,
  },
  stats: {
    maxSpeed: 38.5,
    carveGrip: 1.08,
    jumpImpulse: 9.0,
    presentCapacity: 14,
    wipeoutRecoverySec: 1.15,
    invulnerableSec: 1.65,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  perk: {
    type: 'powderFloat',
    value: 1.45,
  },
};

export const SKIER_NUTCRACKER: SkierDef = {
  id: 'skier_nutcracker',
  name: 'Nutcracker',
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
    jumpImpulse: 9.0,
    presentCapacity: 11,
    wipeoutRecoverySec: 1.1,
    invulnerableSec: 1.5,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  perk: {
    type: 'iceGrip',
    value: 1.65,
  },
};

export const SKIER_CLOCKWORK: SkierDef = {
  id: 'skier_clockwork',
  name: 'Clockwork Man',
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
    jumpImpulse: 9.2,
    presentCapacity: 13,
    wipeoutRecoverySec: 1.05,
    invulnerableSec: 1.6,
    collisionRadius: 0.55,
    skierHeight: 1.7,
  },
  perk: {
    type: 'daylightClock',
    value: 1.35,
  },
};

export const SKIER_ORDER: readonly string[] = [
  SKIER_FOX.id,
  SKIER_BADGER.id,
  SKIER_JACKALOPE.id,
  SKIER_GNOME.id,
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
