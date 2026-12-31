import type { PresentDef, PresentTier } from './types';

export const PRESENT_TIERS: readonly PresentTier[] = [
  'common',
  'uncommon',
  'classic',
  'rare',
  'deluxe',
];

export const DEFAULT_PRESENT_ID = 'gift_common';

export const PRESENT_COMMON: PresentDef = {
  id: 'gift_common',
  name: 'Parcel',
  tier: 'common',
  tierRank: 1,
  visual: {
    kind: 'procedural',
    preset: 'present',
    palette: ['#b8926e', '#9c4333', '#7d2f22'],
    scale: 1.0,
    variant: 'common',
    outline: true,
  },
  basePoints: 50,
  timeBonusSec: 3,
  bagWeight: 1,
  pickupRadius: 2.2,
  glowColor: '#c89f76',
  motion: {
    hoverHeightM: 0,
    bobAmplitudeM: 0,
    bobSpeedRad: 0,
    spinSpeedRad: 0,
    alignToSlope: true,
  },
  effects: {
    rimGlowIntensity: 0,
    hasGoldenHalo: false,
    hasRisingSparkles: false,
  },
};

export const PRESENT_UNCOMMON: PresentDef = {
  id: 'gift_uncommon',
  name: 'Ribbon Gift',
  tier: 'uncommon',
  tierRank: 2,
  visual: {
    kind: 'procedural',
    preset: 'present',
    palette: ['#4f7354', '#e3d2b4', '#cbb897'],
    scale: 1.0,
    variant: 'uncommon',
    outline: true,
  },
  basePoints: 100,
  timeBonusSec: 5,
  bagWeight: 1,
  pickupRadius: 2.3,
  glowColor: '#67a170',
  motion: {
    hoverHeightM: 0.24,
    bobAmplitudeM: 0.11,
    bobSpeedRad: 2.0,
    spinSpeedRad: 0,
    alignToSlope: false,
  },
  effects: {
    rimGlowIntensity: 0,
    hasGoldenHalo: false,
    hasRisingSparkles: false,
  },
};

export const PRESENT_CLASSIC: PresentDef = {
  id: 'gift_classic',
  name: 'Golden Gift',
  tier: 'classic',
  tierRank: 3,
  visual: {
    kind: 'procedural',
    preset: 'present',
    palette: ['#8e2130', '#d6a34a', '#f0c975'],
    scale: 1.0,
    variant: 'classic',
    outline: true,
  },
  basePoints: 200,
  timeBonusSec: 7,
  bagWeight: 1,
  pickupRadius: 2.4,
  glowColor: '#e03e52',
  motion: {
    hoverHeightM: 0.30,
    bobAmplitudeM: 0.14,
    bobSpeedRad: 2.6,
    spinSpeedRad: 1.05,
    alignToSlope: false,
  },
  effects: {
    rimGlowIntensity: 0,
    hasGoldenHalo: false,
    hasRisingSparkles: false,
  },
};

export const PRESENT_RARE: PresentDef = {
  id: 'gift_rare',
  name: 'Frost Gift',
  tier: 'rare',
  tierRank: 4,
  visual: {
    kind: 'procedural',
    preset: 'present',
    palette: ['#2d4785', '#dce8f8', '#7cc4ff'],
    scale: 1.0,
    variant: 'rare',
    outline: true,
  },
  basePoints: 350,
  timeBonusSec: 10,
  bagWeight: 1,
  pickupRadius: 2.5,
  glowColor: '#6cb8ff',
  motion: {
    hoverHeightM: 0.36,
    bobAmplitudeM: 0.16,
    bobSpeedRad: 3.0,
    spinSpeedRad: 1.45,
    alignToSlope: false,
  },
  effects: {
    rimGlowColor: '#7cc4ff',
    rimGlowIntensity: 0.62,
    hasGoldenHalo: false,
    hasRisingSparkles: false,
  },
};

export const PRESENT_DELUXE: PresentDef = {
  id: 'gift_deluxe',
  name: 'Royal Gift',
  tier: 'deluxe',
  tierRank: 5,
  visual: {
    kind: 'procedural',
    preset: 'present',
    palette: ['#5b2a57', '#d9a04e', '#ffdf73'],
    scale: 1.0,
    variant: 'deluxe',
    outline: true,
  },
  basePoints: 600,
  timeBonusSec: 15,
  bagWeight: 1,
  pickupRadius: 2.7,
  glowColor: '#ffd859',
  motion: {
    hoverHeightM: 0.42,
    bobAmplitudeM: 0.18,
    bobSpeedRad: 3.2,
    spinSpeedRad: 1.75,
    alignToSlope: false,
  },
  effects: {
    rimGlowColor: '#ffd45c',
    rimGlowIntensity: 0.45,
    hasGoldenHalo: true,
    hasRisingSparkles: true,
  },
};

export const PRESENTS: Readonly<Record<string, PresentDef>> = {
  [PRESENT_COMMON.id]: PRESENT_COMMON,
  [PRESENT_UNCOMMON.id]: PRESENT_UNCOMMON,
  [PRESENT_CLASSIC.id]: PRESENT_CLASSIC,
  [PRESENT_RARE.id]: PRESENT_RARE,
  [PRESENT_DELUXE.id]: PRESENT_DELUXE,
};

const ALL_PRESENTS: readonly PresentDef[] = [
  PRESENT_COMMON,
  PRESENT_UNCOMMON,
  PRESENT_CLASSIC,
  PRESENT_RARE,
  PRESENT_DELUXE,
];

export const PRESENT_DEFS_BY_TIER: Readonly<Record<PresentTier, PresentDef>> = {
  common: PRESENT_COMMON,
  uncommon: PRESENT_UNCOMMON,
  classic: PRESENT_CLASSIC,
  rare: PRESENT_RARE,
  deluxe: PRESENT_DELUXE,
};

export const PRESENT_IDS_BY_TIER_INDEX: readonly string[] = [
  PRESENT_COMMON.id,
  PRESENT_UNCOMMON.id,
  PRESENT_CLASSIC.id,
  PRESENT_RARE.id,
  PRESENT_DELUXE.id,
];

export function getAllPresents(): readonly PresentDef[] {
  return ALL_PRESENTS;
}

export function getPresentDef(id: string): PresentDef | undefined {
  return PRESENTS[id];
}

export function getPresentDefByTier(tier: PresentTier): PresentDef {
  return PRESENT_DEFS_BY_TIER[tier];
}

export function getPresentIdByTier(tier: PresentTier): string {
  return PRESENT_DEFS_BY_TIER[tier].id;
}

export function getPresentTierIndex(defId: string): number {
  const rank = PRESENTS[defId]?.tierRank;
  return rank === undefined ? -1 : rank - 1;
}

export function isPresentTier(defId: string | undefined, tier: PresentTier): boolean {
  return defId !== undefined && PRESENTS[defId]?.tier === tier;
}

export function isHoveringPresentDef(defId: string | undefined): boolean {
  return defId !== undefined && (PRESENTS[defId]?.motion.hoverHeightM ?? 0) > 0;
}

export function demotePresentDefIdOneTier(defId: string): string {
  const idx = getPresentTierIndex(defId);
  if (idx <= 0) return defId;
  return PRESENT_IDS_BY_TIER_INDEX[idx - 1] ?? defId;
}

/**
 * Promotes a present ID upward by `tierShift` tiers when positive.
 * When `maxTier` is specified, items already at or above `maxTier` are left unchanged (never demoted).
 */
export function promotePresentDefId(
  defId: string,
  tierShift: number,
  maxTier?: PresentTier,
): string {
  if (tierShift <= 0) return defId;
  const curIdx = getPresentTierIndex(defId);
  if (curIdx < 0) return defId;
  if (maxTier !== undefined) {
    const maxIdx = PRESENT_DEFS_BY_TIER[maxTier].tierRank - 1;
    if (curIdx >= maxIdx) return defId;
    const nextIdx = Math.min(maxIdx, curIdx + Math.round(tierShift));
    return PRESENT_IDS_BY_TIER_INDEX[nextIdx] ?? defId;
  }
  const nextIdx = Math.min(PRESENT_IDS_BY_TIER_INDEX.length - 1, curIdx + Math.round(tierShift));
  return PRESENT_IDS_BY_TIER_INDEX[nextIdx] ?? defId;
}

export function resolvePresentTier(id: string | undefined): PresentTier {
  if (!id) return 'common';
  return PRESENTS[id]?.tier ?? 'common';
}

/**
 * Computes the live vertical bob offset (meters above ground) for a collectible present.
 * Shared across rendering and contact shadows for 1:1 ground clearance parity.
 */
export function evaluatePresentBobY(
  def: PresentDef,
  bobPhase: number,
  elapsedSec: number,
): number {
  const { hoverHeightM, bobAmplitudeM, bobSpeedRad } = def.motion;
  if (hoverHeightM === 0 && bobAmplitudeM === 0) return 0;
  const safePhase = Number.isFinite(bobPhase) ? bobPhase : 0;
  const safeTime = Number.isFinite(elapsedSec) ? elapsedSec : 0;
  return hoverHeightM + Math.sin(safeTime * bobSpeedRad + safePhase) * bobAmplitudeM;
}
