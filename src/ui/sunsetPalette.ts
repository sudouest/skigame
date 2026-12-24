import { clamp, clampFinite, finiteOr, lerp, smoothstep } from '../core/math';

export type ClockUrgency = 'normal' | 'warn' | 'critical';
export type SunsetHeatTier = 'cool' | 'warm' | 'hot' | 'critical';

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
}

type RgbTriplet = readonly [number, number, number, number, number, number, number, number, number];

function sampleTripletChannel(c0: number, c1: number, c2: number, t: number): number {
  return t <= 0.5 ? lerp(c0, c1, clamp(t * 2, 0, 1)) : lerp(c1, c2, clamp((t - 0.5) * 2, 0, 1));
}

function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;

  let h = 0;
  if (delta > 1e-6) {
    if (max === rn) h = 60 * (((gn - bn) / delta) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / delta + 2);
    else h = 60 * ((rn - gn) / delta + 4);
  }
  if (h < 0) h += 360;
  return { h, s: max > 1e-6 ? delta / max : 0, v: max };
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

function sampleWarmVsBlueRgb(
  warmStops: RgbTriplet,
  blueStops: RgbTriplet,
  journey: number,
  blueMix: number,
): string {
  const wr = sampleTripletChannel(warmStops[0], warmStops[3], warmStops[6], journey);
  const wg = sampleTripletChannel(warmStops[1], warmStops[4], warmStops[7], journey);
  const wb = sampleTripletChannel(warmStops[2], warmStops[5], warmStops[8], journey);
  if (blueMix <= 1e-4) return `${Math.round(wr)}, ${Math.round(wg)}, ${Math.round(wb)}`;

  const br = sampleTripletChannel(blueStops[0], blueStops[3], blueStops[6], journey);
  const bg = sampleTripletChannel(blueStops[1], blueStops[4], blueStops[7], journey);
  const bb = sampleTripletChannel(blueStops[2], blueStops[5], blueStops[8], journey);
  if (blueMix >= 1 - 1e-4) return `${Math.round(br)}, ${Math.round(bg)}, ${Math.round(bb)}`;

  const w = rgbToHsv(wr, wg, wb);
  const b = rgbToHsv(br, bg, bb);
  const deltaH = b.h > w.h ? b.h - 360 - w.h : b.h - w.h;
  const h = (((w.h + deltaH * blueMix) % 360) + 360) % 360;
  return hsvToRgbTuple(h, lerp(w.s, b.s, blueMix), lerp(w.v, b.v, blueMix));
}

const SUN_OUTER_WARM: RgbTriplet = [255, 224, 92, 255, 146, 36, 235, 36, 30];
const SUN_OUTER_BLUE: RgbTriplet = [52, 78, 178, 26, 44, 126, 14, 26, 84];
const SUN_INNER_WARM: RgbTriplet = [248, 186, 44, 236, 102, 24, 188, 22, 26];
const SUN_INNER_BLUE: RgbTriplet = [36, 58, 152, 18, 32, 104, 10, 18, 68];
const SUN_FACE_WARM: RgbTriplet = [255, 240, 134, 255, 178, 56, 255, 68, 42];
const SUN_FACE_BLUE: RgbTriplet = [86, 114, 206, 46, 66, 154, 22, 38, 108];
const SUN_CHEEK_WARM: RgbTriplet = [245, 166, 74, 238, 98, 44, 196, 28, 34];
const SUN_CHEEK_BLUE: RgbTriplet = [58, 82, 180, 32, 48, 130, 16, 28, 88];
const SUN_STROKE_WARM: RgbTriplet = [141, 82, 24, 120, 44, 18, 76, 15, 12];
const SUN_STROKE_BLUE: RgbTriplet = [18, 30, 84, 10, 18, 56, 6, 10, 36];
const HALO_CORE_WARM: RgbTriplet = [255, 226, 104, 255, 150, 42, 255, 58, 38];
const HALO_CORE_BLUE: RgbTriplet = [72, 104, 206, 36, 58, 154, 18, 36, 112];
const HALO_MID_WARM: RgbTriplet = [255, 186, 56, 242, 96, 28, 214, 26, 28];
const HALO_MID_BLUE: RgbTriplet = [36, 60, 162, 18, 34, 114, 9, 18, 76];
const RAYS_WARM: RgbTriplet = [255, 204, 72, 255, 136, 36, 255, 58, 36];
const RAYS_BLUE: RgbTriplet = [80, 112, 212, 44, 68, 164, 28, 48, 128];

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
  };
}

export function getClockUrgency(seconds: number, clockEnabled: boolean): ClockUrgency {
  if (!clockEnabled || !Number.isFinite(seconds)) return 'normal';
  if (seconds <= 5.0) return 'critical';
  if (seconds <= 15.0) return 'warn';
  return 'normal';
}

export function getSunsetHeatTier(
  timeRemainingSec: number,
  maxTimeSec: number,
  active: boolean,
): SunsetHeatTier {
  if (!active || !Number.isFinite(timeRemainingSec)) return 'cool';
  if (timeRemainingSec <= 5.0) return 'critical';
  if (timeRemainingSec <= 15.0) return 'hot';
  if (computeSunsetWarmth(timeRemainingSec, maxTimeSec) >= 0.2) return 'warm';
  return 'cool';
}
