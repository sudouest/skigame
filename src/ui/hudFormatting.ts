import {
  CAMPAIGN_LEVEL_COUNT,
  ENDLESS_MODE_NAME,
  LEVEL_TRANSITION_TUNING,
  type CampaignBand,
  type CampaignLevelDef,
} from '../content/campaignLevels';
import type { SkierDef, SkierSkillTier } from '../content/types';
import type { TiltControlStatus } from '../core/input';
import {
  clamp,
  clampFinite,
  finiteOr,
  lerp,
  nonNegativeFiniteOr,
  positiveFiniteOr,
  smoothstep,
  smootherstep,
} from '../core/math';
import type {
  CampaignState,
  LevelTransitionState,
  ReadonlySimState,
  SimEventMap,
} from '../sim/contracts';
import {
  createBottomMessageMotionOut,
  evaluateBottomMessageMotion,
  getBottomMessageConfig,
  getTransitionMessageId,
  type BottomMessageId,
  type BottomMessageMotionConfig,
} from './bottomMessageMotion';
import type { LeakCheckStatus } from './types';

export interface SkierCardDisplayInfo {
  readonly id: string;
  readonly name: string;
  readonly variant: string;
  readonly skillTier: SkierSkillTier;
  readonly tierColor: string;
  readonly tagline: string;
  readonly primaryColor: string;
  readonly accentColor: string;
  readonly portraitSvg: string;
}

const SKIER_PORTRAIT_SVGS: Readonly<Record<string, string>> = {
  fox:
    '<svg viewBox="0 0 40 40" aria-hidden="true">' +
    '<circle cx="20" cy="21" r="16.5" fill="#F2E2BF" stroke="#CBB389" stroke-width="1"/>' +
    '<path d="M8.5 37.5C10 31.5 14 29 20 29C26 29 30 31.5 31.5 37.5Z" fill="#3B6E7D" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<path d="M12.5 29.2C15 31.8 25 31.8 27.5 29.2L26.8 34C23.6 35.8 16.4 35.8 13.2 34Z" fill="#D89238" stroke="#3B2618" stroke-width="1.5" stroke-linejoin="round"/>' +
    '<path d="M15.5 30.8V34.6M20 31.2V35.1M24.5 30.8V34.6" stroke="#3B6E7D" stroke-width="1.4" stroke-linecap="round"/>' +
    '<path d="M10.5 18.2L8.4 6.5L16.5 12.2Z" fill="#D16434" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<path d="M9.6 11.4L8.6 7L12.6 9.8Z" fill="#3B2618"/>' +
    '<path d="M29.5 18.2L31.6 6.5L23.5 12.2Z" fill="#D16434" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<path d="M30.4 11.4L31.4 7L27.4 9.8Z" fill="#3B2618"/>' +
    '<path d="M10 19.5C10 13.8 14.4 10.6 20 10.6C25.6 10.6 30 13.8 30 19.5C30 25 24.5 29.2 20 29.8C15.5 29.2 10 25 10 19.5Z" fill="#D46634" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<path d="M10.6 21.4C13.2 21.8 15.8 24.4 20 29.3C24.2 24.4 26.8 21.8 29.4 21.4C28.2 25.6 23.6 29.2 20 29.7C16.4 29.2 11.8 25.6 10.6 21.4Z" fill="#FAF0DC" stroke="#3B2618" stroke-width="1.3" stroke-linejoin="round"/>' +
    '<rect x="10.2" y="11.2" width="19.6" height="5.4" rx="2.6" fill="#46505A" stroke="#3B2618" stroke-width="1.4"/>' +
    '<rect x="12" y="12.2" width="6.6" height="3.4" rx="1.4" fill="#89C6DE" stroke="#3B2618" stroke-width="1"/>' +
    '<rect x="21.4" y="12.2" width="6.6" height="3.4" rx="1.4" fill="#89C6DE" stroke="#3B2618" stroke-width="1"/>' +
    '<circle cx="15.4" cy="20.4" r="1.4" fill="#3B2618"/>' +
    '<circle cx="24.6" cy="20.4" r="1.4" fill="#3B2618"/>' +
    '<circle cx="15.8" cy="19.9" r="0.45" fill="#FFFDF7"/>' +
    '<circle cx="25" cy="19.9" r="0.45" fill="#FFFDF7"/>' +
    '<ellipse cx="20" cy="25.6" rx="1.9" ry="1.4" fill="#3B2618"/>' +
    '</svg>',
  badger:
    '<svg viewBox="0 0 40 40" aria-hidden="true">' +
    '<circle cx="20" cy="21" r="16.5" fill="#F2E7D0" stroke="#CBB389" stroke-width="1"/>' +
    '<path d="M8.5 37.5C10 31.2 14 29 20 29C26 29 30 31.2 31.5 37.5Z" fill="#6F5B48" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<path d="M11 32.5H29M10 35.2H30" stroke="#E8DAC1" stroke-width="1.7" stroke-linecap="round"/>' +
    '<path d="M13 30.2C15.8 32 24.2 32 27 30.2" fill="none" stroke="#B64738" stroke-width="1.8" stroke-linecap="round"/>' +
    '<circle cx="10.8" cy="15.5" r="2.8" fill="#6A5A4A" stroke="#3B2618" stroke-width="1.5"/>' +
    '<circle cx="29.2" cy="15.5" r="2.8" fill="#6A5A4A" stroke="#3B2618" stroke-width="1.5"/>' +
    '<ellipse cx="20" cy="22.4" rx="10.2" ry="8.4" fill="#F7EFE0" stroke="#3B2618" stroke-width="1.6"/>' +
    '<path d="M13.2 16.4C12.3 19.6 13.1 23.4 15.2 25.8L17.4 24.5C16.2 22.2 16.1 19.2 16.9 16.4Z" fill="#332B26"/>' +
    '<path d="M26.8 16.4C27.7 19.6 26.9 23.4 24.8 25.8L22.6 24.5C23.8 22.2 23.9 19.2 23.1 16.4Z" fill="#332B26"/>' +
    '<circle cx="15.2" cy="20.6" r="1.2" fill="#FFFDF7"/>' +
    '<circle cx="24.8" cy="20.6" r="1.2" fill="#FFFDF7"/>' +
    '<ellipse cx="20" cy="26.2" rx="2.2" ry="1.5" fill="#3B2618"/>' +
    '<path d="M10.4 16.5C11.2 10 14.8 7.2 20 7.2C25.2 7.2 28.8 10 29.6 16.5Z" fill="#C46B3C" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<path d="M11.6 13.4H28.4" stroke="#F0E2C8" stroke-width="2.2"/>' +
    '<rect x="9.8" y="14.8" width="20.4" height="3.6" rx="1.7" fill="#E8DAC1" stroke="#3B2618" stroke-width="1.5"/>' +
    '<circle cx="20" cy="5.6" r="2.7" fill="#F5EBDA" stroke="#3B2618" stroke-width="1.5"/>' +
    '</svg>',
  jackalope:
    '<svg viewBox="0 0 40 40" aria-hidden="true">' +
    '<circle cx="20" cy="21" r="16.5" fill="#EEF2E3" stroke="#BCC6A8" stroke-width="1"/>' +
    '<path d="M9 37.5C10.5 31.8 14.5 29.2 20 29.2C25.5 29.2 29.5 31.8 31 37.5Z" fill="#637E61" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<path d="M12.5 29.2C15.2 31.6 24.8 31.6 27.5 29.2L26.8 33.8C23.6 35.4 16.4 35.4 13.2 33.8Z" fill="#B83E35" stroke="#3B2618" stroke-width="1.5" stroke-linejoin="round"/>' +
    '<path d="M13.8 16.2L9.8 5.4C9.4 4.1 11.6 3.7 12.6 5L17 14.4Z" fill="#9A7C5C" stroke="#3B2618" stroke-width="1.5" stroke-linejoin="round"/>' +
    '<path d="M26.2 16.2L30.2 5.4C30.6 4.1 28.4 3.7 27.4 5L23 14.4Z" fill="#9A7C5C" stroke="#3B2618" stroke-width="1.5" stroke-linejoin="round"/>' +
    '<path d="M17.5 14.8L15.4 7.8M16.2 10.8L13.5 9.2M16.8 12.1L18.6 9.5" fill="none" stroke="#6E4E33" stroke-width="1.9" stroke-linecap="round"/>' +
    '<path d="M22.5 14.8L24.6 7.8M23.8 10.8L26.5 9.2M23.2 12.1L21.4 9.5" fill="none" stroke="#6E4E33" stroke-width="1.9" stroke-linecap="round"/>' +
    '<ellipse cx="20" cy="22.8" rx="8.6" ry="7.8" fill="#9B7E5E" stroke="#3B2618" stroke-width="1.6"/>' +
    '<ellipse cx="20" cy="25.6" rx="5.2" ry="3.4" fill="#E3D2BA"/>' +
    '<rect x="12.2" y="15.2" width="15.6" height="4.8" rx="2.3" fill="#46505B" stroke="#3B2618" stroke-width="1.4"/>' +
    '<rect x="13.6" y="16.1" width="5.2" height="3" rx="1.2" fill="#97C9D9"/>' +
    '<rect x="21.2" y="16.1" width="5.2" height="3" rx="1.2" fill="#97C9D9"/>' +
    '<circle cx="16.2" cy="22.4" r="1.25" fill="#3B2618"/>' +
    '<circle cx="23.8" cy="22.4" r="1.25" fill="#3B2618"/>' +
    '<ellipse cx="20" cy="25.2" rx="1.6" ry="1.1" fill="#633D36"/>' +
    '</svg>',
  gnome:
    '<svg viewBox="0 0 40 40" aria-hidden="true">' +
    '<circle cx="20" cy="21" r="16.5" fill="#EAF1F4" stroke="#B7C8D2" stroke-width="1"/>' +
    '<path d="M8.5 37.5C10 31.4 14 29 20 29C26 29 30 31.4 31.5 37.5Z" fill="#4B748B" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<path d="M11 20.6C11 28.8 14.8 34.8 20 35.4C25.2 34.8 29 28.8 29 20.6Z" fill="#FAF6ED" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<rect x="13.2" y="17.8" width="13.6" height="4.8" rx="2.4" fill="#F2C6AE"/>' +
    '<circle cx="16.2" cy="19.6" r="1.1" fill="#3B2618"/>' +
    '<circle cx="23.8" cy="19.6" r="1.1" fill="#3B2618"/>' +
    '<circle cx="14.5" cy="21.4" r="1.4" fill="#E69A8A" opacity="0.75"/>' +
    '<circle cx="25.5" cy="21.4" r="1.4" fill="#E69A8A" opacity="0.75"/>' +
    '<circle cx="20" cy="21.4" r="2.5" fill="#E28D78" stroke="#3B2618" stroke-width="1.4"/>' +
    '<path d="M13.8 24C15.6 22.3 18.2 23 20 24.5C21.8 23 24.4 22.3 26.2 24C24.4 26 21.8 26.2 20 25C18.2 26.2 15.6 26 13.8 24Z" fill="#FFFDF7" stroke="#3B2618" stroke-width="1.3" stroke-linejoin="round"/>' +
    '<path d="M10 18.4L20 3.8L30 18.4Z" fill="#BE3F32" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<path d="M13.2 13.6L16.6 11.8L20 13.8L23.4 11.8L26.8 13.6" fill="none" stroke="#F7EEDB" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>' +
    '<rect x="9.6" y="16.4" width="20.8" height="2.9" rx="1.4" fill="#F7EEDB" stroke="#3B2618" stroke-width="1.4"/>' +
    '</svg>',
  nutcracker:
    '<svg viewBox="0 0 40 40" aria-hidden="true">' +
    '<path d="M7.5 8.5H32.5V22.5C32.5 30.8 25.8 35.6 20 37.5C14.2 35.6 7.5 30.8 7.5 22.5Z" fill="#E7F1F6" stroke="#A8C4D4" stroke-width="1.3" stroke-linejoin="round"/>' +
    '<path d="M9.5 35.8C11 30.8 14.8 28.8 20 28.8C25.2 28.8 29 30.8 30.5 35.8C27.2 37 23.4 37.6 20 37.6C16.6 37.6 12.8 37 9.5 35.8Z" fill="#C44133" stroke="#3B2618" stroke-width="1.5" stroke-linejoin="round"/>' +
    '<path d="M14 31.8H26" stroke="#E5B74E" stroke-width="2.2" stroke-linecap="round"/>' +
    '<circle cx="11.5" cy="30.2" r="2.2" fill="#E5B74E" stroke="#3B2618" stroke-width="1.2"/>' +
    '<circle cx="28.5" cy="30.2" r="2.2" fill="#E5B74E" stroke="#3B2618" stroke-width="1.2"/>' +
    '<rect x="9.6" y="16.2" width="4" height="9.2" rx="1.8" fill="#E8EDF2" stroke="#3B2618" stroke-width="1.4"/>' +
    '<rect x="26.4" y="16.2" width="4" height="9.2" rx="1.8" fill="#E8EDF2" stroke="#3B2618" stroke-width="1.4"/>' +
    '<rect x="12.6" y="15.2" width="14.8" height="14" rx="3" fill="#F4D7B7" stroke="#3B2618" stroke-width="1.6"/>' +
    '<circle cx="15.6" cy="21.6" r="1.6" fill="#E07C6E"/>' +
    '<circle cx="24.4" cy="21.6" r="1.6" fill="#E07C6E"/>' +
    '<circle cx="16.5" cy="19" r="1.15" fill="#3B2618"/>' +
    '<circle cx="23.5" cy="19" r="1.15" fill="#3B2618"/>' +
    '<rect x="17.4" y="24.2" width="5.2" height="5.6" rx="1" fill="#FAF5EA" stroke="#3B2618" stroke-width="1.4"/>' +
    '<line x1="17.8" y1="26.3" x2="22.2" y2="26.3" stroke="#3B2618" stroke-width="1.1"/>' +
    '<path d="M13.5 22.8C15.6 21.8 18 22.4 20 23.6C22 22.4 24.4 21.8 26.5 22.8C25 24.5 22.4 24.7 20 23.7C17.6 24.7 15 24.5 13.5 22.8Z" fill="#FAF5EA" stroke="#3B2618" stroke-width="1.2" stroke-linejoin="round"/>' +
    '<path d="M12.2 15.4L11.2 4.8H28.8L27.8 15.4Z" fill="#2E3B4A" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<rect x="11.8" y="13" width="16.4" height="2.4" fill="#E5B74E" stroke="#3B2618" stroke-width="1.2"/>' +
    '<circle cx="20" cy="9" r="1.9" fill="#E5B74E"/>' +
    '</svg>',
  clockwork:
    '<svg viewBox="0 0 40 40" aria-hidden="true">' +
    '<circle cx="20" cy="21" r="16.5" fill="#F8E9C8" stroke="#D7BA84" stroke-width="1"/>' +
    '<path d="M8.5 37.5C10 31.4 14 29 20 29C26 29 30 31.4 31.5 37.5Z" fill="#B88E56" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<circle cx="20" cy="34" r="3" fill="#E6B24E" stroke="#3B2618" stroke-width="1.3"/>' +
    '<circle cx="20" cy="34" r="1.1" fill="#3B2618"/>' +
    '<rect x="8.6" y="19.2" width="3" height="5" rx="1" fill="#9A6E36" stroke="#3B2618" stroke-width="1.4"/>' +
    '<rect x="28.4" y="19.2" width="3" height="5" rx="1" fill="#9A6E36" stroke="#3B2618" stroke-width="1.4"/>' +
    '<circle cx="20" cy="21.6" r="9.1" fill="#D5A65A" stroke="#3B2618" stroke-width="1.6"/>' +
    '<circle cx="20" cy="22" r="6.6" fill="#F8F1DE" stroke="#3B2618" stroke-width="1.5"/>' +
    '<circle cx="17.2" cy="20.6" r="1.5" fill="#E9B84A" stroke="#3B2618" stroke-width="1.1"/>' +
    '<circle cx="22.8" cy="20.6" r="1.5" fill="#E9B84A" stroke="#3B2618" stroke-width="1.1"/>' +
    '<line x1="17.4" y1="24.5" x2="22.6" y2="24.5" stroke="#3B2618" stroke-width="1.3" stroke-linecap="round"/>' +
    '<line x1="19" y1="23.6" x2="19" y2="25.4" stroke="#3B2618" stroke-width="1"/>' +
    '<line x1="21" y1="23.6" x2="21" y2="25.4" stroke="#3B2618" stroke-width="1"/>' +
    '<path d="M11.2 16.5C11.8 10.2 15.2 7.2 20 7.2C24.8 7.2 28.2 10.2 28.8 16.5Z" fill="#B88E56" stroke="#3B2618" stroke-width="1.6" stroke-linejoin="round"/>' +
    '<path d="M10.2 15.8C13.6 14.3 26.4 14.3 29.8 15.8L28.8 17.5C25 16.2 15 16.2 11.2 17.5Z" fill="#8C6232" stroke="#3B2618" stroke-width="1.4" stroke-linejoin="round"/>' +
    '<circle cx="20" cy="6.2" r="1.5" fill="#E6B24E" stroke="#3B2618" stroke-width="1.2"/>' +
    '</svg>',
};

export interface DeliveryScrollDisplay {
  readonly text: string;
  readonly pointsText: string;
  readonly timeText: string;
  readonly durationSec: number;
}

export type ClockUrgency = 'normal' | 'warn' | 'critical';
export type SunsetHeatTier = 'cool' | 'warm' | 'hot' | 'critical';

export function formatTimeBonusTag(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0.05) {
    return '';
  }
  const rounded = Math.round(seconds * 10) / 10;
  return Number.isInteger(rounded) ? `+${rounded}s` : `+${rounded.toFixed(1)}s`;
}

export function computeDaylightElapsedRatio(timeRemainingSec: number, maxTimeSec: number): number {
  if (!Number.isFinite(timeRemainingSec) || !Number.isFinite(maxTimeSec) || maxTimeSec <= 0) {
    return 0;
  }
  return clamp(1 - timeRemainingSec / maxTimeSec, 0, 1);
}

export function computeSunsetWarmth(timeRemainingSec: number, maxTimeSec: number): number {
  const elapsed = computeDaylightElapsedRatio(timeRemainingSec, maxTimeSec);
  return smoothstep(0.45, 0.96, elapsed);
}

export interface SunsetBarVisualState {
  sunJourney: number;
  warmth: number;
  criticalFactor: number;
  bluePulseMix: number;
  skyWarmthOpacity: number;
  haloOpacity: number;
  raysOpacity: number;
  pulseStrength: number;
  pulseFreqHz: number;
  sunScale: number;
  haloScale: number;
  raysScale: number;
  raysAngleDeg: number;
  rimGlowAlpha: number;
  rimGlowBlurPx: number;
  vignetteOpacity: number;
}

export function createSunsetBarVisualState(): SunsetBarVisualState {
  return {
    sunJourney: 0,
    warmth: 0,
    criticalFactor: 0,
    bluePulseMix: 0,
    skyWarmthOpacity: 0,
    haloOpacity: 0,
    raysOpacity: 0,
    pulseStrength: 0,
    pulseFreqHz: 0.55,
    sunScale: 1,
    haloScale: 0.78,
    raysScale: 0.9,
    raysAngleDeg: 0,
    rimGlowAlpha: 0,
    rimGlowBlurPx: 7,
    vignetteOpacity: 0,
  };
}

/**
 * Evaluates the sunset pulse frequency (Hz) from normalized elapsed daylight ratio `[0, 1]`.
 * Pure helper so callers can advance `pulsePhaseRad` before invoking `evaluateSunsetBarVisualState` once.
 */
export function computeSunsetPulseFreqHz(elapsedRatio: number): number {
  const elapsed = clampFinite(elapsedRatio, 0, 1);
  const pulseOnset = smoothstep(0.5, 0.8333, elapsed);
  const criticalFactor = smoothstep(0.8333, 0.9444, elapsed);
  return 0.5 + 0.25 * pulseOnset + 0.7 * criticalFactor;
}

/**
 * Evaluates smooth C1 curves for full-bar yellow->orange->red solar progression, halo fade-in,
 * stronger pulse amplitude/frequency, deepening twilight-blue pulse mix, and rim glow. Zero allocations.
 */
export function evaluateSunsetBarVisualState(
  elapsedRatio: number,
  pulsePhaseRad: number,
  activeBlend: number,
  prefersReducedMotion: boolean,
  out: SunsetBarVisualState,
): SunsetBarVisualState {
  const elapsed = clampFinite(elapsedRatio, 0, 1);
  const active = clampFinite(activeBlend, 0, 1);
  const phase = finiteOr(pulsePhaseRad, 0);
  const sunJourney = smoothstep(0.05, 0.96, elapsed);
  const warmth = smoothstep(0.45, 0.96, elapsed);
  // Pulse timeline for the 90s track: begins in the last 45s (elapsed 0.5), stays inconspicuous
  // until the last 15s (elapsed ~0.833), then ramps to full intensity by the last 5s (~0.944).
  const pulseOnset = smoothstep(0.5, 0.8333, elapsed);
  const criticalFactor = smoothstep(0.8333, 0.9444, elapsed);
  const pulseLevel = 0.15 * pulseOnset + 0.85 * criticalFactor;

  const haloBase = smoothstep(0.2, 0.92, elapsed);
  const raysBase = smoothstep(0.32, 0.92, elapsed);
  const pulseStrength = pulseLevel * active;
  const pulseFreqHz = 0.5 + 0.25 * pulseOnset + 0.7 * criticalFactor;
  const pulseWave = prefersReducedMotion ? 0 : 0.5 - 0.5 * Math.cos(phase);

  const rimEnvelope = smoothstep(0.8333, 0.9444, elapsed);
  const rimPulse = rimEnvelope * (0.45 + 0.5 * pulseWave) * active;

  out.sunJourney = sunJourney;
  out.warmth = warmth;
  out.criticalFactor = criticalFactor;
  out.bluePulseMix = pulseWave * pulseStrength * lerp(0.42, 0.9, criticalFactor);
  out.skyWarmthOpacity = warmth * 0.85;
  out.haloOpacity = haloBase * (1 - 0.36 * (1 - pulseWave) * pulseStrength);
  out.raysOpacity = raysBase * (1 - 0.48 * (1 - pulseWave) * pulseStrength);
  out.pulseStrength = pulseStrength;
  out.pulseFreqHz = pulseFreqHz;
  out.sunScale = 1 + pulseWave * lerp(0.1, 0.28, criticalFactor) * pulseStrength;
  out.haloScale =
    0.78 + 0.24 * haloBase + pulseWave * lerp(0.24, 0.5, criticalFactor) * pulseStrength;
  out.raysScale =
    0.9 + 0.14 * raysBase + pulseWave * lerp(0.18, 0.38, criticalFactor) * pulseStrength;
  out.raysAngleDeg = prefersReducedMotion ? 0 : ((phase * 180) / Math.PI) * 0.25;
  out.rimGlowAlpha = rimPulse;
  out.rimGlowBlurPx = 7 + rimEnvelope * (8 + 10 * pulseWave);
  out.vignetteOpacity =
    smoothstep(0.8333, 0.96, elapsed) * (0.58 + 0.28 * criticalFactor * pulseWave) * active;
  return out;
}

export interface SunsetColorPalette {
  readonly outerRays: string;
  readonly innerRays: string;
  readonly face: string;
  readonly cheek: string;
  readonly stroke: string;
  readonly raysTint: string;
  readonly haloBackground: string;
  readonly rimRgb: string;
}

function sampleTripletChannel(c0: number, c1: number, c2: number, t: number): number {
  if (t <= 0.5) {
    return lerp(c0, c1, clamp(t * 2, 0, 1));
  }
  return lerp(c1, c2, clamp((t - 0.5) * 2, 0, 1));
}

function rgbToHsv(
  r: number,
  g: number,
  b: number,
): { h: number; s: number; v: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;

  let h = 0;
  if (delta > 1e-6) {
    if (max === rn) {
      h = 60 * (((gn - bn) / delta) % 6);
    } else if (max === gn) {
      h = 60 * ((bn - rn) / delta + 2);
    } else {
      h = 60 * ((rn - gn) / delta + 4);
    }
  }
  if (h < 0) h += 360;
  const s = max > 1e-6 ? delta / max : 0;
  return { h, s, v: max };
}

function hsvToRgbTuple(h: number, s: number, v: number): string {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (h < 60) {
    rn = c;
    gn = x;
  } else if (h < 120) {
    rn = x;
    gn = c;
  } else if (h < 180) {
    gn = c;
    bn = x;
  } else if (h < 240) {
    gn = x;
    bn = c;
  } else if (h < 300) {
    rn = x;
    bn = c;
  } else {
    rn = c;
    bn = x;
  }
  const r = Math.round(clamp((rn + m) * 255, 0, 255));
  const g = Math.round(clamp((gn + m) * 255, 0, 255));
  const b = Math.round(clamp((bn + m) * 255, 0, 255));
  return `${r}, ${g}, ${b}`;
}

/**
 * Blends warm gold/orange/red solar RGB into a deepening blue via the crimson->violet twilight arc
 * so the color pulse never passes through murky green or desaturated gray.
 */
function mixWarmToBlueRgb(
  warmR: number,
  warmG: number,
  warmB: number,
  blueR: number,
  blueG: number,
  blueB: number,
  mix: number,
): string {
  if (mix <= 1e-4) {
    return `${Math.round(warmR)}, ${Math.round(warmG)}, ${Math.round(warmB)}`;
  }
  if (mix >= 1 - 1e-4) {
    return `${Math.round(blueR)}, ${Math.round(blueG)}, ${Math.round(blueB)}`;
  }
  const w = rgbToHsv(warmR, warmG, warmB);
  const b = rgbToHsv(blueR, blueG, blueB);
  const deltaH = b.h > w.h ? b.h - 360 - w.h : b.h - w.h;
  const h = (((w.h + deltaH * mix) % 360) + 360) % 360;
  const s = lerp(w.s, b.s, mix);
  const v = lerp(w.v, b.v, mix);
  return hsvToRgbTuple(h, s, v);
}

function sampleWarmVsBlueRgb(
  warmStops: readonly [number, number, number, number, number, number, number, number, number],
  blueStops: readonly [number, number, number, number, number, number, number, number, number],
  journey: number,
  blueMix: number,
): string {
  const wr = sampleTripletChannel(warmStops[0], warmStops[3], warmStops[6], journey);
  const wg = sampleTripletChannel(warmStops[1], warmStops[4], warmStops[7], journey);
  const wb = sampleTripletChannel(warmStops[2], warmStops[5], warmStops[8], journey);
  const br = sampleTripletChannel(blueStops[0], blueStops[3], blueStops[6], journey);
  const bg = sampleTripletChannel(blueStops[1], blueStops[4], blueStops[7], journey);
  const bb = sampleTripletChannel(blueStops[2], blueStops[5], blueStops[8], journey);
  return mixWarmToBlueRgb(wr, wg, wb, br, bg, bb, blueMix);
}

const SUN_OUTER_WARM = [255, 224, 92, 255, 146, 36, 235, 36, 30] as const;
const SUN_OUTER_BLUE = [52, 78, 178, 26, 44, 126, 14, 26, 84] as const;
const SUN_INNER_WARM = [248, 186, 44, 236, 102, 24, 188, 22, 26] as const;
const SUN_INNER_BLUE = [36, 58, 152, 18, 32, 104, 10, 18, 68] as const;
const SUN_FACE_WARM = [255, 240, 134, 255, 178, 56, 255, 68, 42] as const;
const SUN_FACE_BLUE = [86, 114, 206, 46, 66, 154, 22, 38, 108] as const;
const SUN_CHEEK_WARM = [245, 166, 74, 238, 98, 44, 196, 28, 34] as const;
const SUN_CHEEK_BLUE = [58, 82, 180, 32, 48, 130, 16, 28, 88] as const;
const SUN_STROKE_WARM = [141, 82, 24, 120, 44, 18, 76, 15, 12] as const;
const SUN_STROKE_BLUE = [18, 30, 84, 10, 18, 56, 6, 10, 36] as const;
const HALO_CORE_WARM = [255, 226, 104, 255, 150, 42, 255, 58, 38] as const;
const HALO_CORE_BLUE = [72, 104, 206, 36, 58, 154, 18, 36, 112] as const;
const HALO_MID_WARM = [255, 186, 56, 242, 96, 28, 214, 26, 28] as const;
const HALO_MID_BLUE = [36, 60, 162, 18, 34, 114, 9, 18, 76] as const;
const RAYS_WARM = [255, 204, 72, 255, 136, 36, 255, 58, 36] as const;
const RAYS_BLUE = [80, 112, 212, 44, 68, 164, 28, 48, 128] as const;
const RIM_WARM = [255, 182, 62, 248, 114, 38, 238, 46, 34] as const;

export function evaluateSunsetColorPalette(
  sunJourney: number,
  bluePulseMix = 0,
): SunsetColorPalette {
  const t = clampFinite(sunJourney, 0, 1);
  const mix = clampFinite(bluePulseMix, 0, 1);

  const outerRgb = sampleWarmVsBlueRgb(SUN_OUTER_WARM, SUN_OUTER_BLUE, t, mix);
  const innerRgb = sampleWarmVsBlueRgb(SUN_INNER_WARM, SUN_INNER_BLUE, t, mix);
  const faceRgb = sampleWarmVsBlueRgb(SUN_FACE_WARM, SUN_FACE_BLUE, t, mix);
  const cheekRgb = sampleWarmVsBlueRgb(SUN_CHEEK_WARM, SUN_CHEEK_BLUE, t, mix);
  const strokeRgb = sampleWarmVsBlueRgb(SUN_STROKE_WARM, SUN_STROKE_BLUE, t, mix);
  const raysRgb = sampleWarmVsBlueRgb(RAYS_WARM, RAYS_BLUE, t, mix);
  const haloCoreRgb = sampleWarmVsBlueRgb(HALO_CORE_WARM, HALO_CORE_BLUE, t, mix);
  const haloMidRgb = sampleWarmVsBlueRgb(HALO_MID_WARM, HALO_MID_BLUE, t, mix);
  // Track rim glow stays warm-only so it never reads as a dark border
  const rimRgb = sampleWarmVsBlueRgb(RIM_WARM, RIM_WARM, t, 0);

  const richFactor = Math.max(t, mix);
  const coreAlpha = lerp(0.68, 0.96, richFactor).toFixed(2);
  const midAlpha = lerp(0.36, 0.62, richFactor).toFixed(2);

  return {
    outerRays: `rgb(${outerRgb})`,
    innerRays: `rgb(${innerRgb})`,
    face: `rgb(${faceRgb})`,
    cheek: `rgb(${cheekRgb})`,
    stroke: `rgb(${strokeRgb})`,
    raysTint: `rgb(${raysRgb})`,
    haloBackground: `radial-gradient(circle, rgba(${haloCoreRgb}, ${coreAlpha}) 0%, rgba(${haloMidRgb}, ${midAlpha}) 54%, rgba(${haloMidRgb}, 0) 80%)`,
    rimRgb,
  };
}

export function getClockUrgency(seconds: number, clockEnabled: boolean): ClockUrgency {
  if (!clockEnabled || !Number.isFinite(seconds)) {
    return 'normal';
  }
  if (seconds <= 5.0) {
    return 'critical';
  }
  if (seconds <= 15.0) {
    return 'warn';
  }
  return 'normal';
}

export function getSunsetHeatTier(
  timeRemainingSec: number,
  maxTimeSec: number,
  active: boolean,
): SunsetHeatTier {
  if (!active || !Number.isFinite(timeRemainingSec)) {
    return 'cool';
  }
  if (timeRemainingSec <= 5.0) {
    return 'critical';
  }
  if (timeRemainingSec <= 15.0) {
    return 'hot';
  }
  if (computeSunsetWarmth(timeRemainingSec, maxTimeSec) >= 0.2) {
    return 'warm';
  }
  return 'cool';
}

export function formatScore(score: number): string {
  return Math.round(nonNegativeFiniteOr(score, 0)).toLocaleString('en-US');
}

export function formatDistanceM(distanceM: number): string {
  const safe = nonNegativeFiniteOr(distanceM, 0);
  if (safe >= 1000) {
    return `${(safe / 1000).toFixed(2)} km`;
  }
  return `${Math.floor(safe)} m`;
}

export function computeRatio01(current: number, duration: number): number {
  if (!Number.isFinite(current) || !Number.isFinite(duration) || duration <= 0) {
    return 0;
  }
  return clamp(current / duration, 0, 1);
}

export function formatTrianglesCount(triangles: number): string {
  const safe = Math.round(nonNegativeFiniteOr(triangles, 0));
  if (safe >= 1000) {
    return `${(safe / 1000).toFixed(1)}k`;
  }
  return `${safe}`;
}

export function formatLeakCheckSummary(status: LeakCheckStatus): string {
  if (!status.hasRun) {
    return 'pending (20s)';
  }
  if (status.totalLeaks === 0) {
    return '0 leaks';
  }
  return `${status.totalLeaks} leaks (det:${status.detachedObjects}, res:${status.uncollectedResources}, scn:${status.untrackedSceneObjects})`;
}

const SKIER_TIER_COLORS: Readonly<Record<SkierSkillTier, string>> = {
  Novice: '#3F735B',
  Intermediate: '#3E6E8C',
  Expert: '#B55820',
  Master: '#B83A2D',
};

export function formatSkierCardInfo(skier: SkierDef): SkierCardDisplayInfo {
  const palette = skier.visual.kind === 'procedural' ? skier.visual.palette : [];
  const variant =
    skier.visual.kind === 'procedural' && skier.visual.variant ? skier.visual.variant : 'fox';
  return {
    id: skier.id,
    name: skier.name,
    variant,
    skillTier: skier.skillTier,
    tierColor: SKIER_TIER_COLORS[skier.skillTier],
    tagline: skier.tagline,
    primaryColor: palette[0] ?? '#e63946',
    accentColor: palette[2] ?? '#ffd166',
    portraitSvg: SKIER_PORTRAIT_SVGS[variant] ?? SKIER_PORTRAIT_SVGS.fox!,
  };
}

export function formatDeliveryScrollCallout(
  ev: Pick<SimEventMap['PRESENT_DELIVERED'], 'pointsAwarded' | 'timeBonusSec'>,
): DeliveryScrollDisplay {
  const pointsText = `+${formatScore(ev.pointsAwarded)}`;
  const timeText = formatTimeBonusTag(ev.timeBonusSec);
  return {
    text: timeText.length > 0 ? `${pointsText} · ${timeText}` : pointsText,
    pointsText,
    timeText,
    durationSec: 1.35,
  };
}

export function formatTiltStatusText(enabled: boolean, status: TiltControlStatus): string {
  switch (status) {
    case 'insecure':
      return 'Tilt steering requires HTTPS';
    case 'denied':
      return 'Motion access denied — allow in browser settings';
    case 'requesting':
      return 'Waiting for motion sensor permission…';
    case 'waiting':
      return enabled ? 'Waiting for motion sensors…' : '';
    case 'active':
      return 'Tilt device to carve · Touch & hold to brake';
    case 'no-sensor':
      return 'No accelerometer detected — using standard controls';
    case 'unsupported':
      return 'Motion sensors unavailable in this browser';
    case 'inactive':
    default:
      return '';
  }
}

export interface DeviceInputCapabilities {
  readonly hasTouch: boolean;
  readonly hasKeyboard: boolean;
  readonly definitivelyNoTilt: boolean;
}

export interface DeviceCapabilityEnv {
  readonly hasDeviceOrientation?: boolean;
  readonly hasDeviceMotion?: boolean;
  readonly coarsePointer?: boolean;
  readonly finePointer?: boolean;
  readonly maxTouchPoints?: number;
  readonly userAgent?: string;
  readonly platform?: string;
}

export function detectDeviceInputCapabilities(
  env?: DeviceCapabilityEnv,
): DeviceInputCapabilities {
  const hasWin = typeof window !== 'undefined';
  const hasMatchMedia = hasWin && typeof window.matchMedia === 'function';
  const hasNav = typeof navigator !== 'undefined';

  const hasDeviceOrientation =
    env?.hasDeviceOrientation !== undefined
      ? env.hasDeviceOrientation
      : hasWin
        ? 'DeviceOrientationEvent' in window
        : undefined;
  const hasDeviceMotion =
    env?.hasDeviceMotion !== undefined
      ? env.hasDeviceMotion
      : hasWin
        ? 'DeviceMotionEvent' in window
        : undefined;

  const coarsePointer =
    env?.coarsePointer !== undefined
      ? env.coarsePointer
      : hasMatchMedia
        ? window.matchMedia('(any-pointer: coarse)').matches ||
          window.matchMedia('(pointer: coarse)').matches
        : false;
  const finePointer =
    env?.finePointer !== undefined
      ? env.finePointer
      : hasMatchMedia
        ? window.matchMedia('(any-pointer: fine)').matches ||
          window.matchMedia('(pointer: fine)').matches
        : undefined;

  const maxTouchPoints =
    env?.maxTouchPoints !== undefined
      ? env.maxTouchPoints
      : hasNav && typeof navigator.maxTouchPoints === 'number'
        ? navigator.maxTouchPoints
        : 0;
  const userAgent =
    env?.userAgent !== undefined ? env.userAgent : hasNav ? (navigator.userAgent ?? '') : '';
  const platform =
    env?.platform !== undefined ? env.platform : hasNav ? (navigator.platform ?? '') : '';

  const hasTouch = Boolean(coarsePointer || maxTouchPoints > 0);
  let hasKeyboard = finePointer !== undefined ? finePointer : !hasTouch;
  if (!hasTouch && !hasKeyboard) {
    hasKeyboard = true;
  }

  const missingMotionApis =
    (hasDeviceOrientation !== undefined || hasDeviceMotion !== undefined) &&
    !hasDeviceOrientation &&
    !hasDeviceMotion;
  const isDesktopMacWithoutTouch =
    (platform === 'MacIntel' || /\bMacintosh\b/i.test(userAgent)) &&
    maxTouchPoints === 0 &&
    !coarsePointer;

  return {
    hasTouch,
    hasKeyboard,
    definitivelyNoTilt: Boolean(missingMotionApis || isDesktopMacWithoutTouch),
  };
}

export interface ControlsHelpSection {
  readonly heading: string;
  readonly linesHtml: readonly string[];
}

export interface ControlsHelpModel {
  readonly sections: readonly ControlsHelpSection[];
  readonly statusText: string;
  readonly statusTone: '' | 'info' | 'warn';
  readonly hasAlert: boolean;
}

export function buildControlsHelpModel(
  capabilities: DeviceInputCapabilities,
  tiltSelected: boolean,
  tiltEnabled: boolean,
  tiltStatus: TiltControlStatus,
  tiltToggleHidden: boolean,
): ControlsHelpModel {
  const sections: ControlsHelpSection[] = [];

  if (tiltSelected && !tiltToggleHidden) {
    sections.push({
      heading: 'Tilt Controls',
      linesHtml: [
        '<strong>Carve:</strong> Tilt device left / right',
        '<strong>Brake:</strong> Touch & hold screen',
      ],
    });
    if (capabilities.hasKeyboard) {
      sections.push({
        heading: 'Keyboard',
        linesHtml: [
          '<span class="sg-kbd">A</span>/<span class="sg-kbd">D</span> or Arrows carve · <span class="sg-kbd">S</span> brake · <span class="sg-kbd">Esc</span> pause',
        ],
      });
    }
  } else if (capabilities.hasTouch && !capabilities.hasKeyboard) {
    sections.push({
      heading: 'Touch Controls',
      linesHtml: [
        '<strong>Carve:</strong> Drag left / right',
        '<strong>Brake:</strong> 2-finger hold',
      ],
    });
  } else if (capabilities.hasKeyboard && !capabilities.hasTouch) {
    sections.push({
      heading: 'Keyboard Controls',
      linesHtml: [
        '<strong>Carve:</strong> <span class="sg-kbd">A</span>/<span class="sg-kbd">D</span> or Arrows',
        '<strong>Brake:</strong> <span class="sg-kbd">S</span> (or <span class="sg-kbd">↓</span>) · <strong>Pause:</strong> <span class="sg-kbd">Esc</span>',
      ],
    });
  } else {
    sections.push(
      {
        heading: 'Keyboard',
        linesHtml: [
          '<span class="sg-kbd">A</span>/<span class="sg-kbd">D</span> or Arrows carve · <span class="sg-kbd">S</span> brake · <span class="sg-kbd">Esc</span> pause',
        ],
      },
      {
        heading: 'Touch',
        linesHtml: ['<strong>Drag</strong> carve · <strong>2-finger hold</strong> brake'],
      },
    );
  }

  let statusText = '';
  let statusTone: '' | 'info' | 'warn' = '';
  let hasAlert = false;

  if (!tiltToggleHidden) {
    if (
      tiltStatus === 'denied' ||
      tiltStatus === 'insecure' ||
      tiltStatus === 'no-sensor' ||
      tiltStatus === 'unsupported'
    ) {
      statusText = formatTiltStatusText(tiltEnabled, tiltStatus);
      statusTone = 'warn';
      hasAlert = statusText.length > 0;
    } else if (tiltStatus === 'requesting' || (tiltStatus === 'waiting' && tiltEnabled)) {
      statusText = formatTiltStatusText(tiltEnabled, tiltStatus);
      statusTone = 'info';
    }
  }

  return {
    sections,
    statusText,
    statusTone,
    hasAlert,
  };
}

export interface CampaignGoalDisplayInfo {
  readonly goalHeading: string;
  readonly goalSubtext: string;
}

export function formatCampaignGoalDisplay(campaign: CampaignState): CampaignGoalDisplayInfo {
  if (!campaign.active) {
    return {
      goalHeading: '',
      goalSubtext: '',
    };
  }
  const totalLevels = Math.max(1, Math.floor(positiveFiniteOr(campaign.totalLevels, CAMPAIGN_LEVEL_COUNT)));
  const levelNum = Math.max(1, Math.floor(positiveFiniteOr(campaign.levelNumber, 1)));
  const isFinale = levelNum >= totalLevels;
  if (isFinale) {
    return {
      goalHeading: 'Story Complete! · Every Gift Delivered',
      goalSubtext: `All ${totalLevels} chapters complete — push off and carve center for Endless Slopes!`,
    };
  }
  return {
    goalHeading: `Chapter ${levelNum} Complete · ${campaign.levelName}`,
    goalSubtext: 'Push off when ready, then glide through one of the three gates ahead.',
  };
}

export function formatPushOffPrompt(
  capabilities: DeviceInputCapabilities,
  tiltEnabled: boolean,
  lastInputSource?: 'none' | 'keyboard' | 'touch',
): string {
  if (
    tiltEnabled ||
    lastInputSource === 'touch' ||
    (lastInputSource !== 'keyboard' && capabilities.hasTouch && !capabilities.hasKeyboard)
  ) {
    return 'Swipe forward to push off';
  }
  return 'Space to push off';
}

export function formatControlsHint(tiltActive: boolean): string {
  if (tiltActive) {
    return 'Carve: Tilt Device (or A/D) · Brake: Touch & Hold (or S)';
  }
  return 'Carve: A/D, Arrows, or Drag · Brake: S or 2-Finger Hold';
}

export interface TransitionVisualsOut {
  veilOpacity: number;
  cardOpacity: number;
  cardLift: number;
  kickerHero: number;
  detailsExpand: number;
  detailsOpacity: number;
}

export function createTransitionVisualsOut(): TransitionVisualsOut {
  return {
    veilOpacity: 0,
    cardOpacity: 0,
    cardLift: 0,
    kickerHero: 0,
    detailsExpand: 1,
    detailsOpacity: 1,
  };
}

const transitionMotionScratch = createBottomMessageMotionOut();

export function evaluateTransitionVisuals(
  tr: LevelTransitionState,
  out: TransitionVisualsOut,
  prefersReducedMotion = false,
  presentations?: Partial<Record<BottomMessageId, BottomMessageMotionConfig>>,
): TransitionVisualsOut {
  const p = clampFinite(tr.phaseProgress, 0, 1);
  const config = getBottomMessageConfig(getTransitionMessageId(tr), presentations);

  if (tr.theme === 'dawn_banner') {
    out.veilOpacity = 0;
    if (!tr.active || tr.phase !== 'opening') {
      out.cardOpacity = 0;
      out.cardLift = 0;
      out.kickerHero = 0;
      out.detailsExpand = 1;
      out.detailsOpacity = 1;
      return out;
    }
    const elapsedSec = p * LEVEL_TRANSITION_TUNING.arrivalBannerDurationSec;
    const fadeOut = 1 - smootherstep(0.80, 1.0, p);
    evaluateBottomMessageMotion(
      elapsedSec,
      config,
      transitionMotionScratch,
      prefersReducedMotion,
      fadeOut,
    );
    out.cardOpacity = transitionMotionScratch.cardOpacity;
    out.cardLift = transitionMotionScratch.cardLift;
    out.kickerHero = transitionMotionScratch.heroWeight;
    out.detailsExpand = transitionMotionScratch.detailsExpand;
    out.detailsOpacity = transitionMotionScratch.detailsOpacity;
    return out;
  }

  // Single source of truth: mirror simulation whiteoutIntensity directly
  out.veilOpacity = clampFinite(tr.whiteoutIntensity, 0, 1);

  if (!tr.active || tr.phase === 'none') {
    out.cardOpacity = 0;
    out.cardLift = 0;
    out.kickerHero = 0;
    out.detailsExpand = 1;
    out.detailsOpacity = 1;
    return out;
  }
  const isBottomFade = config.style === 'bottom_fade';
  const isFloatDown = config.style === 'float_down';
  if (prefersReducedMotion || isBottomFade) {
    out.cardLift = 0;
    out.kickerHero = 0;
    out.detailsExpand = 1;
    out.detailsOpacity = 1;
    if (tr.phase === 'closing') {
      out.cardOpacity = smootherstep(0.0, 0.18, p);
    } else if (tr.phase === 'dismissing') {
      out.cardOpacity = 1 - smootherstep(0.0, 1.0, p);
    } else {
      out.cardOpacity = 1;
    }
    return out;
  }
  if (tr.phase === 'closing') {
    out.cardOpacity = smootherstep(0.0, 0.18, p);
    out.cardLift = 1 - smootherstep(0.18, 0.96, p);
    out.kickerHero = isFloatDown ? 0 : 1;
    out.detailsExpand = isFloatDown ? 1 : 0;
    out.detailsOpacity = isFloatDown ? 1 : 0;
    return out;
  }
  if (tr.phase === 'hold') {
    out.cardOpacity = 1;
    out.cardLift = 0;
    out.kickerHero = isFloatDown ? 0 : 1 - smootherstep(0.0, 0.84, p);
    out.detailsExpand = isFloatDown ? 1 : smootherstep(0.15, 0.90, p);
    out.detailsOpacity = isFloatDown ? 1 : smootherstep(0.70, 1.0, p) * 0.35;
    return out;
  }
  if (tr.phase === 'opening') {
    out.cardOpacity = 1;
    out.cardLift = 0;
    out.kickerHero = 0;
    out.detailsExpand = 1;
    out.detailsOpacity = isFloatDown ? 1 : lerp(0.35, 1.0, smootherstep(0.0, 0.14, p));
    return out;
  }
  if (tr.phase === 'awaiting_push_off') {
    out.cardOpacity = 1;
    out.cardLift = 0;
    out.kickerHero = 0;
    out.detailsExpand = 1;
    out.detailsOpacity = 1;
    return out;
  }
  out.cardOpacity = 1 - smootherstep(0.0, 1.0, p);
  out.cardLift = 0;
  out.kickerHero = 0;
  out.detailsExpand = 1;
  out.detailsOpacity = 1;
  return out;
}

export function formatCampaignBandLabel(band: CampaignBand): string {
  switch (band) {
    case 'badger':
      return 'Novice Trail';
    case 'gnome':
      return 'Intermediate Trail';
    case 'fox':
      return 'Expert Trail';
    case 'jackalope':
      return 'Master Trail';
  }
}

export interface TransitionCopyDisplay {
  readonly kicker: string;
  readonly title: string;
  readonly subtitle: string;
}

export function formatLevelTransitionCopy(tr: LevelTransitionState): TransitionCopyDisplay {
  const levelNum = Math.max(1, Math.floor(positiveFiniteOr(tr.levelNumber, 1)));
  const attempt = Math.max(1, Math.floor(positiveFiniteOr(tr.attemptNumber, 1)));
  switch (tr.kind) {
    case 'timeout':
      return {
        kicker: 'NIGHT HAS FALLEN',
        title: tr.levelName ? `Chapter ${levelNum} · ${tr.levelName}` : `Chapter ${levelNum}`,
        subtitle: `Back to first light · Try ${attempt} · Score ${formatScore(tr.snapshotScore)}`,
      };
    case 'endless':
      return {
        kicker: 'STORY COMPLETE',
        title: ENDLESS_MODE_NAME,
        subtitle: 'Free Ski · No Timer',
      };
    case 'next':
      return {
        kicker: `CHAPTER ${levelNum} OF ${CAMPAIGN_LEVEL_COUNT}`,
        title: tr.levelName,
        subtitle: formatCampaignBandLabel(tr.band),
      };
    case 'replay':
      return {
        kicker: `REPLAYING CHAPTER ${levelNum}`,
        title: tr.levelName,
        subtitle: `Try ${attempt} · Score ${formatScore(tr.snapshotScore)}`,
      };
    case 'restart':
      return {
        kicker: 'A FRESH START · CHAPTER 1',
        title: tr.levelName,
        subtitle: 'Starting from Chapter 1',
      };
    case 'none':
    default:
      return {
        kicker: '',
        title: '',
        subtitle: '',
      };
  }
}

export interface ChapterStampLabelInfo {
  readonly numberText: string;
  readonly name: string;
  readonly bandLabel: string;
}

export function formatChapterStampLabel(level: CampaignLevelDef): ChapterStampLabelInfo {
  return {
    numberText: `${level.levelNumber}`,
    name: level.name,
    bandLabel: formatCampaignBandLabel(level.band),
  };
}

export interface PauseBookmarkSummary {
  readonly isCampaign: boolean;
  readonly chapterHeading: string;
  readonly chapterName: string;
  readonly primaryStatLabel: string;
  readonly primaryStatValue: string;
  readonly secondaryStatLabel: string;
  readonly secondaryStatValue: string;
}

export function formatPauseBookmarkSummary(simState: ReadonlySimState): PauseBookmarkSummary {
  if (simState.campaign.active) {
    const levelNum = Math.max(1, Math.floor(positiveFiniteOr(simState.campaign.levelNumber, 1)));
    const delivered = Math.round(nonNegativeFiniteOr(simState.deliveredTotal, 0));
    return {
      isCampaign: true,
      chapterHeading: `Chapter ${levelNum}`,
      chapterName: simState.campaign.levelName,
      primaryStatLabel: 'Score',
      primaryStatValue: formatScore(simState.score),
      secondaryStatLabel: 'Delivered',
      secondaryStatValue: `${delivered}`,
    };
  }
  return {
    isCampaign: false,
    chapterHeading: ENDLESS_MODE_NAME,
    chapterName: 'Free Ski · No Timer',
    primaryStatLabel: 'Distance',
    primaryStatValue: formatDistanceM(simState.distanceM),
    secondaryStatLabel: 'Score',
    secondaryStatValue: formatScore(simState.score),
  };
}

export interface StorybookControlsCardInfo {
  readonly diagramKind: 'tilt' | 'touch' | 'keyboard';
  readonly heading: string;
  readonly summaryHtml: string;
}

/**
 * Produces accurate device-aware visual control guidance for the Help book page's
 * "The Controls" panel without mentioning non-existent postboxes or fallen logs.
 */
export function buildStorybookControlsCards(
  capabilities: DeviceInputCapabilities,
  tiltSelected: boolean,
  tiltToggleHidden: boolean,
): readonly StorybookControlsCardInfo[] {
  const cards: StorybookControlsCardInfo[] = [];

  if (tiltSelected && !tiltToggleHidden) {
    cards.push({
      diagramKind: 'tilt',
      heading: 'Tilt to Steer',
      summaryHtml:
        '<strong>Carve:</strong> Lean device left / right<br/><strong>Brake:</strong> Touch &amp; hold screen<br/><strong>Push off:</strong> Swipe forward',
    });
    if (capabilities.hasKeyboard) {
      cards.push({
        diagramKind: 'keyboard',
        heading: 'Keyboard',
        summaryHtml:
          '<span class="sg-kbd">A</span>/<span class="sg-kbd">D</span> or Arrows carve · <span class="sg-kbd">S</span> brake · <span class="sg-kbd">Space</span> push off · <span class="sg-kbd">Esc</span> pause',
      });
    }
    return cards;
  }

  if (capabilities.hasTouch && !capabilities.hasKeyboard) {
    cards.push({
      diagramKind: 'touch',
      heading: 'Touch & Drag',
      summaryHtml:
        '<strong>Carve:</strong> Drag left / right<br/><strong>Brake:</strong> 2-finger hold<br/><strong>Push off:</strong> Swipe forward',
    });
    if (!tiltToggleHidden) {
      cards.push({
        diagramKind: 'tilt',
        heading: 'Optional Tilt',
        summaryHtml: 'Enable <strong>Tilt</strong> in Settings to lean left &amp; right.',
      });
    }
    return cards;
  }

  if (capabilities.hasKeyboard && !capabilities.hasTouch) {
    cards.push({
      diagramKind: 'keyboard',
      heading: 'Keyboard',
      summaryHtml:
        '<strong>Carve:</strong> <span class="sg-kbd">A</span>/<span class="sg-kbd">D</span> or Arrows<br/><strong>Brake:</strong> <span class="sg-kbd">S</span> or <span class="sg-kbd">↓</span><br/><strong>Push off:</strong> <span class="sg-kbd">Space</span> · <strong>Pause:</strong> <span class="sg-kbd">Esc</span>',
    });
    return cards;
  }

  cards.push(
    {
      diagramKind: 'keyboard',
      heading: 'Keyboard',
      summaryHtml:
        '<span class="sg-kbd">A</span>/<span class="sg-kbd">D</span> or Arrows carve · <span class="sg-kbd">S</span> brake · <span class="sg-kbd">Space</span> push off · <span class="sg-kbd">Esc</span> pause',
    },
    {
      diagramKind: 'touch',
      heading: 'Touch & Drag',
      summaryHtml: '<strong>Drag</strong> carve · <strong>2-finger hold</strong> brake · <strong>Swipe</strong> push off',
    },
  );
  return cards;
}
