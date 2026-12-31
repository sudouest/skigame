import type {
  HazardDef,
  HazardPlacementRole,
  HazardRenderPool,
  HazardRockSize,
  HazardYawMode,
  RampDef,
  RampTier,
} from './types';

export const DEFAULT_HAZARD_SHADOW_RADIUS_MULT = 1.15;
export const DEFAULT_TREE_HAZARD_SHADOW_RADIUS_MULT = 2.1;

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
  placementRole: 'low_stumble',
  renderPool: 'rock_mesh',
  rockSize: 'small',
  yawMode: 'trail_aligned',
  shadowRadiusMult: DEFAULT_HAZARD_SHADOW_RADIUS_MULT,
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
  placementRole: 'large_blocker',
  renderPool: 'rock_mesh',
  rockSize: 'large',
  yawMode: 'trail_aligned',
  shadowRadiusMult: DEFAULT_HAZARD_SHADOW_RADIUS_MULT,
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
  placementRole: 'framing_tree',
  renderPool: 'tree_billboard',
  yawMode: 'free',
  shadowRadiusMult: DEFAULT_TREE_HAZARD_SHADOW_RADIUS_MULT,
};

const RAMP_SHARED_PALETTE = ['#f5f8fc', '#7f6f5d', '#ff6a00', '#38f6ff', '#2e452d'] as const;

export const RAMP_GENTLE: RampDef = {
  id: 'ski_ramp_gentle',
  name: 'Gentle Roller Kicker',
  tier: 'gentle',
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
  aerialSpeedMult: 0.9,
  aerialDeluxeApexChance: 0,
  triggersPeakFadeCushion: false,
};

export const DEFAULT_RAMP: RampDef = {
  id: 'ski_ramp_standard',
  name: 'Powder Kicker Ramp',
  tier: 'standard',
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
  aerialSpeedMult: 0.97,
  aerialDeluxeApexChance: 0.12,
  triggersPeakFadeCushion: false,
};

export const RAMP_STANDARD: RampDef = DEFAULT_RAMP;

export const RAMP_STEEP: RampDef = {
  id: 'ski_ramp_steep',
  name: 'Big Air Steep Kicker',
  tier: 'steep',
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
  aerialSpeedMult: 1.04,
  aerialDeluxeApexChance: 0.28,
  triggersPeakFadeCushion: true,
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

const HAZARD_BY_ROLE: Readonly<Record<HazardPlacementRole, HazardDef>> = {
  framing_tree: HAZARD_PINE_TREE,
  low_stumble: HAZARD_BOULDER_SMALL,
  large_blocker: HAZARD_BOULDER_LARGE,
};

const RAMP_BY_TIER: Readonly<Record<RampTier, RampDef>> = {
  gentle: RAMP_GENTLE,
  standard: DEFAULT_RAMP,
  steep: RAMP_STEEP,
};

export function getHazardDefByRole(role: HazardPlacementRole): HazardDef {
  return HAZARD_BY_ROLE[role];
}

export function getRampDefByTier(tier: RampTier): RampDef {
  return RAMP_BY_TIER[tier];
}

export function resolveHazardRenderPool(def: HazardDef | undefined): HazardRenderPool {
  if (def?.renderPool !== undefined) return def.renderPool;
  return def?.visual.kind === 'billboard' ? 'tree_billboard' : 'rock_mesh';
}

export function resolveHazardRockSize(defOrId: HazardDef | string | undefined): HazardRockSize {
  const def = typeof defOrId === 'string' ? HAZARDS[defOrId] : defOrId;
  if (def?.rockSize !== undefined) return def.rockSize;
  if (
    def?.placementRole === 'low_stumble' ||
    (def?.visual.kind === 'procedural' && def.visual.variant === 'small')
  ) {
    return 'small';
  }
  return 'large';
}

export function resolveHazardYawMode(def: HazardDef | undefined): HazardYawMode {
  if (def?.yawMode !== undefined) return def.yawMode;
  return resolveHazardRenderPool(def) === 'tree_billboard' ? 'free' : 'trail_aligned';
}

export function resolveHazardShadowRadiusMult(def: HazardDef | undefined): number {
  const custom = def?.shadowRadiusMult;
  if (custom !== undefined && Number.isFinite(custom) && custom > 0) {
    return custom;
  }
  return resolveHazardRenderPool(def) === 'tree_billboard'
    ? DEFAULT_TREE_HAZARD_SHADOW_RADIUS_MULT
    : DEFAULT_HAZARD_SHADOW_RADIUS_MULT;
}

export function resolveRampTier(defOrId: RampDef | string | undefined): RampTier {
  const def = typeof defOrId === 'string' ? RAMPS[defOrId] : defOrId;
  if (def?.tier !== undefined) return def.tier;
  if (def?.visual.kind === 'procedural') {
    const v = def.visual.variant;
    if (v === 'gentle' || v === 'standard' || v === 'steep') return v;
  }
  return 'standard';
}

export function resolveRampAerialSpeedMult(def: RampDef | undefined): number {
  const custom = def?.aerialSpeedMult;
  if (custom !== undefined && Number.isFinite(custom) && custom > 0) {
    return custom;
  }
  const tier = resolveRampTier(def);
  if (tier === 'steep') return 1.04;
  if (tier === 'gentle') return 0.9;
  return 0.97;
}

export function resolveRampAerialDeluxeApexChance(def: RampDef | undefined): number {
  const custom = def?.aerialDeluxeApexChance;
  if (custom !== undefined && Number.isFinite(custom)) {
    return custom <= 0 ? 0 : custom >= 1 ? 1 : custom;
  }
  const tier = resolveRampTier(def);
  if (tier === 'steep') return 0.28;
  if (tier === 'gentle') return 0;
  return 0.12;
}

export function rampTriggersPeakFadeCushion(def: RampDef | undefined): boolean {
  if (def?.triggersPeakFadeCushion !== undefined) return def.triggersPeakFadeCushion;
  return resolveRampTier(def) === 'steep';
}

export function getRampDef(id: string): RampDef | undefined {
  return RAMPS[id];
}
