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
  name: 'Common Parcel',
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
  basePoints: 40,
  pickupPoints: 10,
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
  name: 'Uncommon Gift',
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
  pickupPoints: 25,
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
  name: 'Classic Gift',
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
  pickupPoints: 50,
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
  name: 'Rare Gift',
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
  basePoints: 400,
  pickupPoints: 100,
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
  name: 'Deluxe Gift',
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
  basePoints: 1000,
  pickupPoints: 250,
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

export function getAllPresents(): readonly PresentDef[] {
  return ALL_PRESENTS;
}

export function getPresentDef(id: string): PresentDef | undefined {
  return PRESENTS[id];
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
