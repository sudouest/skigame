import type { HazardDef, RampDef } from './types';

export const HAZARD_BOULDER_SMALL: HazardDef = {
  id: 'boulder_small',
  name: 'Low Boulder',
  visual: {
    kind: 'procedural',
    preset: 'boulder',
    palette: ['#4b5059', '#747b87', '#f4f8ff'],
    scale: 0.85,
    variant: 'small',
    outline: true,
  },
  collider: {
    shape: 'cylinder',
    radius: 0.95,
    height: 0.72,
  },
  impact: {
    effect: 'stumble',
    presentsDropped: 1,
    speedRetention: 0.58,
  },
  lethal: false,
};

export const HAZARD_BOULDER_LARGE: HazardDef = {
  id: 'boulder_large',
  name: 'Giant Granite Boulder',
  visual: {
    kind: 'procedural',
    preset: 'boulder',
    palette: ['#4b5059', '#747b87', '#f4f8ff'],
    scale: 1.85,
    variant: 'large',
    outline: true,
  },
  collider: {
    shape: 'cylinder',
    radius: 1.85,
    height: 2.35,
  },
  // Covers Black Diamond spiky_shard spires that render up to ~4.48 m tall despite the 2.35 m collider.
  cameraBounds: {
    radius: 2.45,
    height: 4.6,
    topMarginM: 0.95,
    scaleMode: 'fixed',
  },
  impact: {
    effect: 'wipeout',
    presentsDropped: 'all',
    speedRetention: 0,
  },
  lethal: true,
};

export const HAZARD_PINE_TREE: HazardDef = {
  id: 'pine_tree',
  name: 'Tall Alpine Pine',
  visual: {
    kind: 'procedural',
    preset: 'pine',
    palette: ['#1b4332', '#2d6a4f', '#5c4033', '#f8fafc'],
    scale: 1.0,
    variant: 'tall',
    outline: true,
  },
  collider: {
    shape: 'cylinder',
    radius: 0.8,
    height: 6.5,
  },
  cameraBounds: {
    radius: 2.1,
    height: 7.2,
    topMarginM: 1.15,
    scaleMode: 'instance',
  },
  impact: {
    effect: 'wipeout',
    presentsDropped: 'all',
    speedRetention: 0,
  },
  lethal: true,
};

const RAMP_SHARED_PALETTE = ['#f5f8fc', '#7f6f5d', '#ff6a00', '#38f6ff', '#2e452d'] as const;

export const RAMP_GENTLE: RampDef = {
  id: 'ski_ramp_gentle',
  name: 'Gentle Roller Kicker',
  visual: {
    kind: 'procedural',
    preset: 'ramp',
    palette: RAMP_SHARED_PALETTE,
    scale: 1.0,
    variant: 'gentle',
    outline: true,
  },
  width: 4.4,
  length: 6.8,
  height: 0.95,
  lipPitchBoostDeg: 16,
  landingClearanceM: 28,
};

export const DEFAULT_RAMP: RampDef = {
  id: 'ski_ramp_standard',
  name: 'Powder Kicker Ramp',
  visual: {
    kind: 'procedural',
    preset: 'ramp',
    palette: RAMP_SHARED_PALETTE,
    scale: 1.0,
    variant: 'standard',
    outline: true,
  },
  width: 4.2,
  length: 6.5,
  height: 1.35,
  lipPitchBoostDeg: 22,
  landingClearanceM: 38,
};

export const RAMP_STANDARD: RampDef = DEFAULT_RAMP;

export const RAMP_STEEP: RampDef = {
  id: 'ski_ramp_steep',
  name: 'Big Air Steep Kicker',
  visual: {
    kind: 'procedural',
    preset: 'ramp',
    palette: RAMP_SHARED_PALETTE,
    scale: 1.0,
    variant: 'steep',
    outline: true,
  },
  width: 4.0,
  length: 6.0,
  height: 2.25,
  lipPitchBoostDeg: 30,
  landingClearanceM: 58,
};

export const HAZARDS: Readonly<Record<string, HazardDef>> = {
  [HAZARD_BOULDER_SMALL.id]: HAZARD_BOULDER_SMALL,
  [HAZARD_BOULDER_LARGE.id]: HAZARD_BOULDER_LARGE,
  [HAZARD_PINE_TREE.id]: HAZARD_PINE_TREE,
};

export const RAMPS: Readonly<Record<string, RampDef>> = {
  [RAMP_GENTLE.id]: RAMP_GENTLE,
  [DEFAULT_RAMP.id]: DEFAULT_RAMP,
  [RAMP_STEEP.id]: RAMP_STEEP,
};

export function getHazardDef(id: string): HazardDef | undefined {
  return HAZARDS[id];
}

export const SNOW_BRIDGE_DEF_ID = 'snow_bridge';
export const SNOW_BRIDGE_SUSPENSION_DEF_ID = 'snow_bridge_suspension';
export const SNOW_BRIDGE_ARCH_DEF_ID = 'snow_bridge_arch';
export const CREVASSE_BRIDGE_DEF_IDS = [
  SNOW_BRIDGE_SUSPENSION_DEF_ID,
  SNOW_BRIDGE_ARCH_DEF_ID,
] as const;
export const SNOW_BRIDGE_SUSPENSION_CAMBER_M = -1.35;
export const SNOW_BRIDGE_ARCH_CAMBER_M = 1.15;
export const SNOW_BRIDGE_WIDTH_M = 6.2;
export const SNOW_BRIDGE_ARCH_DROP_M = 5.5;
export const SNOW_BRIDGE_LENGTH_M = 32.0;

export function getRampDef(id: string): RampDef | undefined {
  return RAMPS[id];
}
