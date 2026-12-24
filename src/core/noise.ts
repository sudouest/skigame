import { clamp } from './math';

const GRAD2_X = new Float64Array(16);
const GRAD2_Z = new Float64Array(16);

for (let k = 0; k < 16; k++) {
  const angle = (k * Math.PI) / 8;
  GRAD2_X[k] = Math.cos(angle);
  GRAD2_Z[k] = Math.sin(angle);
}

/**
 * Unchecked hot-path 2D gradient (Perlin) noise in [-1, 1] with C^2 quintic fade
 * and Math.SQRT2 amplitude correction. Caller guarantees finite `x`/`z` and int32 `seed`.
 */
export function gradientNoise2DFast(x: number, z: number, seed: number): number {
  const fx0 = Math.floor(x);
  const fz0 = Math.floor(z);
  const fx = x - fx0;
  const fz = z - fz0;
  const ix = fx0 | 0;
  const iz = fz0 | 0;
  const hx0 = Math.imul(ix, 374761393);
  const hx1 = Math.imul((ix + 1) | 0, 374761393);
  const hz0 = Math.imul(iz, 668265263);
  const hz1 = Math.imul((iz + 1) | 0, 668265263);

  let h = (seed ^ hx0 ^ hz0) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  let idx = (h ^ (h >>> 16)) & 15;
  const n00 = GRAD2_X[idx]! * fx + GRAD2_Z[idx]! * fz;

  h = (seed ^ hx1 ^ hz0) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  idx = (h ^ (h >>> 16)) & 15;
  const fx1 = fx - 1;
  const n10 = GRAD2_X[idx]! * fx1 + GRAD2_Z[idx]! * fz;

  h = (seed ^ hx0 ^ hz1) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  idx = (h ^ (h >>> 16)) & 15;
  const fz1 = fz - 1;
  const n01 = GRAD2_X[idx]! * fx + GRAD2_Z[idx]! * fz1;

  h = (seed ^ hx1 ^ hz1) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  idx = (h ^ (h >>> 16)) & 15;
  const n11 = GRAD2_X[idx]! * fx1 + GRAD2_Z[idx]! * fz1;

  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const nx0 = n00 + (n10 - n00) * u;
  const nx1 = n01 + (n11 - n01) * u;
  const scaled = (nx0 + (nx1 - nx0) * v) * Math.SQRT2;
  return scaled < -1 ? -1 : scaled > 1 ? 1 : scaled;
}

/**
 * Stateless deterministic 2D gradient (Perlin) noise in [-1, 1] with C^2 quintic fade
 * and Math.SQRT2 amplitude correction for 2D unit gradients.
 */
export function gradientNoise2D(x: number, z: number, seed = 0): number {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return 0;
  return gradientNoise2DFast(x, z, seed | 0);
}

/**
 * Multi-octave fractional Brownian motion (fBm) 2D noise normalized to [-1, 1].
 */
export function fbm2D(
  x: number,
  z: number,
  seed = 0,
  octaves = 3,
  lacunarity = 2.0,
  gain = 0.5,
): number {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return 0;

  const oct = Math.max(1, Math.floor(Number.isFinite(octaves) ? octaves : 1));
  const lac = Number.isFinite(lacunarity) && lacunarity > 0 ? lacunarity : 2.0;
  const g = Number.isFinite(gain) && gain > 0 ? gain : 0.5;
  const baseSeed = seed | 0;

  let freq = 1;
  let amp = 1;
  let sum = 0;
  let ampSum = 0;

  for (let i = 0; i < oct; i++) {
    const octSeed = (baseSeed + Math.imul(i, 1013904223)) | 0;
    sum += amp * gradientNoise2DFast(x * freq, z * freq, octSeed);
    ampSum += amp;
    freq *= lac;
    amp *= g;
  }

  if (ampSum <= 0 || !Number.isFinite(ampSum) || !Number.isFinite(sum)) return 0;
  return clamp(sum / ampSum, -1, 1);
}

const SMOOTH_RIDGE_EPS = 0.08;
const SMOOTH_RIDGE_EPS_SQ = SMOOTH_RIDGE_EPS * SMOOTH_RIDGE_EPS;
const SMOOTH_RIDGE_MIN_RAW =
  (1 - Math.sqrt(1 + SMOOTH_RIDGE_EPS_SQ) + SMOOTH_RIDGE_EPS) *
  (1 - Math.sqrt(1 + SMOOTH_RIDGE_EPS_SQ) + SMOOTH_RIDGE_EPS);
const SMOOTH_RIDGE_INV_SPAN = 1 / (1 - SMOOTH_RIDGE_MIN_RAW);

/**
 * Multi-octave C^2 smooth ridged 2D noise normalized cleanly to [0, 1].
 * Replaces the C^0 |n| cusp with `r_smooth(n) = (1 - sqrt(n^2 + eps^2) + eps)^2` (eps = 0.08),
 * rescaled affinely from [r_smooth(1), 1] to [0, 1].
 */
export function smoothRidgedNoise2D(
  x: number,
  z: number,
  seed = 0,
  octaves = 3,
  lacunarity = 2.0,
  gain = 0.5,
): number {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return 0;

  const oct = Math.max(1, Math.floor(Number.isFinite(octaves) ? octaves : 1));
  const lac = Number.isFinite(lacunarity) && lacunarity > 0 ? lacunarity : 2.0;
  const g = Number.isFinite(gain) && gain > 0 ? gain : 0.5;
  const baseSeed = seed | 0;

  let freq = 1;
  let amp = 1;
  let sum = 0;
  let ampSum = 0;

  for (let i = 0; i < oct; i++) {
    const octSeed = (baseSeed + Math.imul(i, 1013904223)) | 0;
    const n = gradientNoise2DFast(x * freq, z * freq, octSeed);
    const t = 1 - Math.sqrt(n * n + SMOOTH_RIDGE_EPS_SQ) + SMOOTH_RIDGE_EPS;
    const r = (t * t - SMOOTH_RIDGE_MIN_RAW) * SMOOTH_RIDGE_INV_SPAN;
    sum += amp * r;
    ampSum += amp;
    freq *= lac;
    amp *= g;
  }

  if (ampSum <= 0 || !Number.isFinite(ampSum) || !Number.isFinite(sum)) return 0;
  return clamp(sum / ampSum, 0, 1);
}

/**
 * Multi-octave ridged 2D noise normalized to [0, 1].
 * Uses squared ridge shaping: `r = (1 - Math.abs(n)) * (1 - Math.abs(n))` in [0, 1].
 */
export function ridgedNoise2D(
  x: number,
  z: number,
  seed = 0,
  octaves = 3,
  lacunarity = 2.0,
  gain = 0.5,
): number {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return 0;

  const oct = Math.max(1, Math.floor(Number.isFinite(octaves) ? octaves : 1));
  const lac = Number.isFinite(lacunarity) && lacunarity > 0 ? lacunarity : 2.0;
  const g = Number.isFinite(gain) && gain > 0 ? gain : 0.5;
  const baseSeed = seed | 0;

  let freq = 1;
  let amp = 1;
  let sum = 0;
  let ampSum = 0;

  for (let i = 0; i < oct; i++) {
    const octSeed = (baseSeed + Math.imul(i, 1013904223)) | 0;
    const n = gradientNoise2DFast(x * freq, z * freq, octSeed);
    const t = 1 - Math.abs(n);
    const r = t * t;
    sum += amp * r;
    ampSum += amp;
    freq *= lac;
    amp *= g;
  }

  if (ampSum <= 0 || !Number.isFinite(ampSum) || !Number.isFinite(sum)) return 0;
  return clamp(sum / ampSum, 0, 1);
}
