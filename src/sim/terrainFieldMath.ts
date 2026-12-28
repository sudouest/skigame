import { clamp, smootherstep, smoothstep } from '../core/math';
import { fbm2D, smoothRidgedNoise2D } from '../core/noise';
import { getStageDef, STAGE_SUNNY_BLUE } from '../content/stages';

// Snapshot imported functions to module-local consts so Vite's SSR runner avoids
// live ESM getter lookups inside terrain inner loops.
const _clamp = clamp;
const _smootherstep = smootherstep;
const _smoothstep = smoothstep;
const _fbm2D = fbm2D;
const _smoothRidgedNoise2D = smoothRidgedNoise2D;
import type {
  LandscapeProfile,
  PisteSurfaceType,
  SideLandscapeSpec,
} from '../content/types';
import {
  TERRAIN_FLAG_IN_CHASM,
  TERRAIN_FLAG_IN_DIVIDER,
  TERRAIN_FLAG_ON_PISTE,
  type MountainColumnOut,
  type SpineCorridorSideView,
  type SpineProjectionOut,
  type SpineView,
  type TerrainGridSampleOut,
} from './contracts';

export const PISTE_LONG_HANDOFF_M = 14;
export const PISTE_AABB_PAD_M = 64;
export const PISTE_GRID_AABB_PAD_M = 28;
export const PISTE_BARRIER_EPS = 1e-6;

export const MACRO_R0_SQ = 8.5 * 8.5;
export const MACRO_LOCAL_R0_SQ = 36 * 36;
export const MACRO_DOWN_EXT_R0_SQ = 48 * 48;
export const MACRO_EDGE_SMOOTH_SQ = 4;
export const MACRO_WIN_IN_M = 180;
export const MACRO_WIN_OUT_M = 400;
export const MACRO_WIN_OUT_SQ = MACRO_WIN_OUT_M * MACRO_WIN_OUT_M;
export const MACRO_FAR_BLEND_START_M = 170;
export const MACRO_FAR_BLEND_START_SQ = MACRO_FAR_BLEND_START_M * MACRO_FAR_BLEND_START_M;
export const MACRO_FAR_BLEND_END_M = 350;
export const MACRO_FAR_R0_SQ = 100 * 100;
export const MACRO_FAR_WIN_IN_OFFSET_M = 75;
export const MACRO_FAR_WIN_OUT_OFFSET_M = 200;
export const CLEARANCE_AABB_PAD_M = 96;
export const DOWN_EXT_OVERLAP_PAD_M = 540;

export const OUTER_RIM_START_M = 110;
export const OUTER_RIM_END_M = 200;
export const OUTER_RIM_SATURATE_DIST_M = OUTER_RIM_END_M + 32;
export const GRID_SKIP_PROJ_EDGE_DIST_M = 36;
export const ALPINE_UNDULATION_AMP_M = 3.2;
export const ALPINE_UNDULATION_FREQ = 0.0085;
export const CORRIDOR_SMAX_EPS_SQ = 0.02;

export const NORMAL_SAMPLE_EPS_M = 0.5;
export const ROCK_SLOPE_NORMAL_Y_THRESHOLD = 0.74;
export const MAX_ACCUMULATED_DIRTY_RECTS = 32;

export interface CorridorReliefAccum {
  posD: number;
  posW: number;
  negD: number;
  negW: number;
  chasmD: number;
  chasmW: number;
  terraceD: number;
  maxChasmWipeoutDepth: number;
}

export function createCorridorReliefAccum(): CorridorReliefAccum {
  return {
    posD: 0,
    posW: 0,
    negD: 0,
    negW: 0,
    chasmD: 0,
    chasmW: 0,
    terraceD: 0,
    maxChasmWipeoutDepth: 0,
  };
}

export function resetCorridorReliefAccum(acc: CorridorReliefAccum): void {
  acc.posD = 0;
  acc.posW = 0;
  acc.negD = 0;
  acc.negW = 0;
  acc.chasmD = 0;
  acc.chasmW = 0;
  acc.terraceD = 0;
  acc.maxChasmWipeoutDepth = 0;
}

export interface CorridorReliefOut {
  offPisteRelief: number;
  chasmD: number;
  chasmRelief: number;
  maxChasmWipeoutDepth: number;
}

export function createCorridorReliefOut(): CorridorReliefOut {
  return {
    offPisteRelief: 0,
    chasmD: 0,
    chasmRelief: 0,
    maxChasmWipeoutDepth: 0,
  };
}

/**
 * Rational C^1/C^2 piste-to-macro blend: p(w) = (0.31*w) / (1 - 0.69*w).
 * Preserves p(0)=0, p(1)=1, and C^1 tangency while reducing shoulder slope amplification.
 */
export function computePisteHeightBlendW(totalPisteW: number): number {
  if (totalPisteW >= 1 - 1e-9) return 1;
  if (totalPisteW <= 0) return 0;
  return (0.31 * totalPisteW) / (1 - 0.69 * totalPisteW);
}

/** Smooth C^inf normalized opposing blend denominator for corridor relief. */
export function computeCorridorSmoothDenom(totalD: number): number {
  return 0.5 * (1 + totalD + Math.sqrt((totalD - 1) * (totalD - 1) + CORRIDOR_SMAX_EPS_SQ));
}

export function evaluateSideModulation(
  side: SideLandscapeSpec,
  absX: number,
  absZ: number,
): number {
  const nx = absX * side.noiseFrequency;
  const nz = absZ * side.noiseFrequency;
  switch (side.archetype) {
    case 'canyonWalls':
      return 0.74 + 0.26 * _smoothRidgedNoise2D(nx, nz, 202, 3, 2.0, 0.5);
    case 'terracedCliffs':
      return 0.88 + 0.12 * _fbm2D(nx, nz, 101, 2, 2.0, 0.5);
    case 'alpineBowl':
      return 0.65 + 0.2 * _fbm2D(nx, nz, 101, 3, 2.0, 0.5);
    case 'chasm':
      return -(0.88 + 0.12 * _smoothRidgedNoise2D(nx, nz, 202, 2, 2.0, 0.5));
    case 'rollingHills':
    default:
      return 0.8 * _fbm2D(nx, nz, 101, 3, 2.0, 0.5);
  }
}

export function evaluateRimModulation(
  side: SideLandscapeSpec,
  absX: number,
  absZ: number,
): number {
  return (
    0.78 +
    0.22 *
      _smoothRidgedNoise2D(
        absX * side.noiseFrequency,
        absZ * side.noiseFrequency,
        202,
        2,
        2.0,
        0.5,
      )
  );
}

export function evaluateOuterValleyRim(
  minEdgeDist: number,
  absX: number,
  absZ: number,
): number {
  if (minEdgeDist <= OUTER_RIM_START_M) return 0;
  const t = _smootherstep(OUTER_RIM_START_M, OUTER_RIM_END_M, minEdgeDist);
  const nRidged = _smoothRidgedNoise2D(absX * 0.01, absZ * 0.01, 303, 3, 2.0, 0.5);
  return t * (38 + 14 * nRidged);
}

export function evaluateAlpineUndulation(absX: number, absZ: number): number {
  return (
    ALPINE_UNDULATION_AMP_M *
    _fbm2D(absX * ALPINE_UNDULATION_FREQ, absZ * ALPINE_UNDULATION_FREQ, 404, 2, 2.0, 0.5)
  );
}

export function aabbDistSqXZ(
  wx: number,
  wz: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
): number {
  const dx = wx < minX ? minX - wx : wx > maxX ? wx - maxX : 0;
  const dz = wz < minZ ? minZ - wz : wz > maxZ ? wz - maxZ : 0;
  return dx * dx + dz * dz;
}

export function resolveLandscape(spine: SpineView): LandscapeProfile {
  return spine.landscape ?? getStageDef(spine.stageId)?.landscape ?? STAGE_SUNNY_BLUE.landscape;
}

export function copyProjection(src: SpineProjectionOut, dst: SpineProjectionOut): void {
  dst.s = src.s;
  dst.signedX = src.signedX;
  dst.longExt = src.longExt;
  dst.distSq = src.distSq;
  dst.spineX = src.spineX;
  dst.spineY = src.spineY;
  dst.spineZ = src.spineZ;
  dst.forwardX = src.forwardX;
  dst.forwardY = src.forwardY;
  dst.forwardZ = src.forwardZ;
  dst.rightX = src.rightX;
  dst.rightZ = src.rightZ;
  dst.pitchRad = src.pitchRad;
  dst.halfWidth = src.halfWidth;
  dst.dividerHalfWidth = src.dividerHalfWidth;
}

const TERRACE_STEP_M = 6.0;
const TERRACE_TREAD_FRAC = 0.54;
const TERRACE_TREAD_SLOPE = 0.06;
const TERRACE_WARP_FREQ = 0.01;
const TERRACE_WARP_AMP = 0.1;

/**
 * Per-texel C1 geological staircase shaping for `terracedCliffs`:
 * wide near-flat snow treads (54% of each 6 m step) alternating with sheer
 * dark-granite risers, gated by `terraceD / denom` and `smoothstep` near base.
 */
export function applyTerraceShaping(
  corridorDH: number,
  terraceD: number,
  denom: number,
  absX: number,
  absZ: number,
): number {
  if (terraceD <= 1e-7 || corridorDH <= 0) return corridorDH;
  const wT = _clamp(terraceD / denom, 0, 1);
  if (wT <= 1e-5) return corridorDH;
  const baseFade = _smoothstep(0, TERRACE_STEP_M * 0.45, corridorDH);
  if (baseFade <= 0) return corridorDH;
  const phiWarp =
    TERRACE_WARP_AMP *
    _fbm2D(absX * TERRACE_WARP_FREQ, absZ * TERRACE_WARP_FREQ, 505, 2, 2.0, 0.5);
  const u = corridorDH / TERRACE_STEP_M + phiWarp;
  const k = Math.floor(u);
  const f = u - k;
  const riser = _smoothstep(TERRACE_TREAD_FRAC, 1.0, f);
  const rawTerraced =
    (k + TERRACE_TREAD_SLOPE * f + (1 - TERRACE_TREAD_SLOPE) * riser - phiWarp) *
    TERRACE_STEP_M;
  const terraced = rawTerraced > 0 ? rawTerraced : 0;
  return corridorDH + (terraced - corridorDH) * wT * baseFade;
}

/**
 * Accumulates one corridor side (left or right) into `acc`.
 * Unifies the duplicated corridor kernel loops across scalar and 2D grid evaluation paths.
 */
export function accumulateCorridorSideScalar(
  wx: number,
  wz: number,
  absX: number,
  absZ: number,
  side: SpineCorridorSideView,
  clearArr: Float32Array | undefined,
  spec: SideLandscapeSpec,
  acc: CorridorReliefAccum,
): void {
  const count = side.count;
  const xs = side.posX;
  const zs = side.posZ;
  const invRSqs = side.invRadiusSq;
  const kWeights = side.kernelWeight;
  const amps = side.ampMag;
  let sideD = 0;
  let sideAmp = 0;
  let rimD = 0;
  let rimAmp = 0;

  for (let k = 0; k < count; k++) {
    const dx = wx - xs[k]!;
    const dz = wz - zs[k]!;
    const q = (dx * dx + dz * dz) * invRSqs[k]!;
    if (q >= 1) continue;
    const cScale = clearArr !== undefined ? clearArr[k]! : 1;
    const kw = kWeights[k]!;
    if (cScale <= 0 || kw <= 0) continue;
    const u = 1 - q;
    const kern = kw * cScale * (u * u * u);
    const a = amps[k]!;
    if (a >= 0) {
      sideD += kern;
      sideAmp += kern * a;
    } else {
      rimD += kern;
      rimAmp += kern * -a;
    }
  }

  if (sideD > 1e-7) {
    const mod = evaluateSideModulation(spec, absX, absZ);
    const signedW = sideAmp * mod;
    if (signedW >= 0) {
      acc.posD += sideD;
      acc.posW += signedW;
    } else {
      acc.negD += sideD;
      acc.negW += signedW;
    }
    if (spec.archetype === 'chasm') {
      acc.chasmD += sideD;
      acc.chasmW += signedW;
      if (spec.chasmWipeoutDepth > acc.maxChasmWipeoutDepth) {
        acc.maxChasmWipeoutDepth = spec.chasmWipeoutDepth;
      }
    } else if (spec.archetype === 'terracedCliffs') {
      acc.terraceD += sideD;
    }
  }
  if (rimD > 1e-7) {
    const rimMod = evaluateRimModulation(spec, absX, absZ);
    acc.posD += rimD;
    acc.posW += rimAmp * rimMod;
  }
}

export function finalizeCorridorRelief(
  acc: CorridorReliefAccum,
  minEdgeDist: number,
  oneMinusReliefPisteW: number,
  absX: number,
  absZ: number,
  out: CorridorReliefOut,
): void {
  const totalD = acc.posD + acc.negD;
  const denom = computeCorridorSmoothDenom(totalD);
  let corridorDH = totalD > 1e-7 ? (acc.posW + acc.negW) / denom : 0;
  if (acc.terraceD > 1e-7 && corridorDH > 0) {
    corridorDH = applyTerraceShaping(corridorDH, acc.terraceD, denom, absX, absZ);
  }
  const reliefOffMask = _clamp(oneMinusReliefPisteW, 0, 1);
  // Quadratic relief fade over the full 9.5-11.5m shoulder keeps canyonWalls & chasms smooth at piste edges
  const reliefFade = reliefOffMask * reliefOffMask;
  const alpineUndulation = evaluateAlpineUndulation(absX, absZ);
  const outerRim = evaluateOuterValleyRim(minEdgeDist, absX, absZ);

  out.offPisteRelief = (corridorDH + alpineUndulation + outerRim) * reliefFade;
  out.chasmD = acc.chasmD;
  out.chasmRelief = acc.chasmD > 1e-7 ? (acc.chasmW / denom) * reliefFade : 0;
  out.maxChasmWipeoutDepth = acc.maxChasmWipeoutDepth;
}

export function computeEffectivePisteWeight(
  geometricPisteW: number,
  materialPisteMask: number,
): number {
  return _clamp(geometricPisteW * materialPisteMask, 0, 1);
}

export function isCorridorChasmZone(
  onPiste: boolean,
  chasmD: number,
  maxChasmWipeoutDepth: number,
  chasmRelief: number,
): boolean {
  return !onPiste && chasmD > 0.05 && maxChasmWipeoutDepth > 0 && chasmRelief < -3.0;
}

export function resolveChasmWipeoutDepth(
  corridorChasm: boolean,
  corridorDepth: number,
  cutoutChasm: boolean,
  cutoutDepth: number,
): number {
  const cDepth = corridorChasm ? corridorDepth : 0;
  const cutDepth = cutoutChasm ? cutoutDepth : 0;
  return cDepth >= cutDepth ? cDepth : cutDepth;
}

export function packTerrainColumnFlags(
  onPiste: boolean,
  inDivider: boolean,
  inChasmZone: boolean,
): number {
  let flags = 0;
  if (onPiste) flags |= TERRAIN_FLAG_ON_PISTE;
  if (inDivider) flags |= TERRAIN_FLAG_IN_DIVIDER;
  if (inChasmZone) flags |= TERRAIN_FLAG_IN_CHASM;
  return flags;
}

export function populateFullPisteColumnOut(
  finalPisteH: number,
  totalPisteW: number,
  materialPisteMask: number,
  domSpine: SpineView,
  domS: number,
  domSignedX: number,
  domInDivider: boolean,
  domDividerMask: number,
  domInCutoutChasm: boolean,
  domCutoutChasmDepth: number,
  nearestProj: SpineProjectionOut,
  out: MountainColumnOut,
): MountainColumnOut {
  const effectivePisteW = computeEffectivePisteWeight(totalPisteW, materialPisteMask);
  const onPiste = effectivePisteW >= 0.5;
  out.heightY = finalPisteH;
  out.macroY = nearestProj.spineY;
  out.pisteWeight = effectivePisteW;
  out.onPiste = onPiste;
  out.pisteSurfaceType = domSpine.evaluatePisteSurfaceWithWidths
    ? domSpine.evaluatePisteSurfaceWithWidths(
        domS,
        domSignedX,
        nearestProj.halfWidth,
        nearestProj.dividerHalfWidth,
      )
    : domSpine.evaluatePisteSurface(domS, domSignedX);
  out.inDivider = domInDivider;
  out.dividerMask = domDividerMask;
  out.inChasmZone = domInCutoutChasm;
  out.chasmWipeoutDepth = domInCutoutChasm ? domCutoutChasmDepth : 0;
  out.chasmRelief = 0;
  out.chasmDepthBelowSpine = Math.max(0, nearestProj.spineY - finalPisteH);
  out.nearestSpineY = nearestProj.spineY;
  out.nearestSegmentId = domSpine.id;
  out.nearestStageId = domSpine.stageId;
  out.secondaryStageId = null;
  out.secondaryStageWeight = 0;
  out.nearestS = domS;
  out.nearestSignedX = domSignedX;
  out.nearestHalfWidth = nearestProj.halfWidth;
  out.downhillX = nearestProj.forwardX;
  out.downhillY = nearestProj.forwardY;
  out.downhillZ = nearestProj.forwardZ;
  return out;
}

export interface SpinePowderWeightView extends SpineView {
  evaluatePistePowderWeight?(
    s: number,
    x: number,
    halfWidth: number,
    dividerHalfWidth: number,
  ): number;
}

/**
 * Evaluates a spine's continuous [0, 1] piste-interior powder weight without snapping
 * off-piste shoulder samples (`|x| > hw`) to 1.0, allowing `1 - pisteWeight` to blend
 * smoothly across the piste-to-off-piste apron.
 */
export function evaluateSpinePistePowderWeight(
  sp: SpineView,
  s: number,
  signedX: number,
  halfWidth: number,
  dividerHalfWidth: number,
): number {
  const pwSp = sp as SpinePowderWeightView;
  if (pwSp.evaluatePistePowderWeight !== undefined) {
    return pwSp.evaluatePistePowderWeight(s, signedX, halfWidth, dividerHalfWidth);
  }
  if (Math.abs(signedX) > halfWidth) return 0;
  const surf = sp.evaluatePisteSurfaceWithWidths
    ? sp.evaluatePisteSurfaceWithWidths(s, signedX, halfWidth, dividerHalfWidth)
    : sp.evaluatePisteSurface(s, signedX);
  return surf === 'powder' ? 1 : 0;
}

export function writeGridTexelSurfaceWeights(
  pisteWeight: number,
  surfType: PisteSurfaceType,
  out: TerrainGridSampleOut,
  idx: number,
  crevasseIceWeight = 0,
  pistePowderWeight?: number,
): void {
  if (pistePowderWeight !== undefined) {
    const ppw = _clamp(pistePowderWeight, 0, 1);
    const basePowder = 1 - pisteWeight * (1 - ppw);
    if (crevasseIceWeight > 0) {
      const pisteIce = pisteWeight > 0 && surfType === 'ice' ? pisteWeight : 0;
      out.iceWeight[idx] = crevasseIceWeight > pisteIce ? crevasseIceWeight : pisteIce;
      out.powderWeight[idx] = basePowder * (1 - crevasseIceWeight);
      return;
    }
    if (pisteWeight > 0) {
      if (surfType === 'ice') {
        out.iceWeight[idx] = pisteWeight;
        out.powderWeight[idx] = 1 - pisteWeight;
      } else {
        out.iceWeight[idx] = 0;
        out.powderWeight[idx] = basePowder;
      }
    } else {
      out.iceWeight[idx] = 0;
      out.powderWeight[idx] = 1;
    }
    return;
  }
  if (crevasseIceWeight > 0) {
    const pisteIce = pisteWeight > 0 && surfType === 'ice' ? pisteWeight : 0;
    out.iceWeight[idx] = crevasseIceWeight > pisteIce ? crevasseIceWeight : pisteIce;
    out.powderWeight[idx] = (1 - pisteWeight) * (1 - crevasseIceWeight);
    return;
  }
  if (pisteWeight > 0) {
    if (surfType === 'ice') {
      out.iceWeight[idx] = pisteWeight;
      out.powderWeight[idx] = 1 - pisteWeight;
    } else if (surfType === 'powder') {
      out.iceWeight[idx] = 0;
      out.powderWeight[idx] = 1;
    } else {
      out.iceWeight[idx] = 0;
      out.powderWeight[idx] = 1 - pisteWeight;
    }
  } else {
    out.iceWeight[idx] = 0;
    out.powderWeight[idx] = 1;
  }
}

export function downExtOverlapsSpineBounds(
  mn: NonNullable<SpineView['macroNodes']>,
  other: SpineView,
): boolean {
  return !(
    mn.downBoundsMaxX < other.boundsMinX - DOWN_EXT_OVERLAP_PAD_M ||
    mn.downBoundsMinX > other.boundsMaxX + DOWN_EXT_OVERLAP_PAD_M ||
    mn.downBoundsMaxZ < other.boundsMinZ - DOWN_EXT_OVERLAP_PAD_M ||
    mn.downBoundsMinZ > other.boundsMaxZ + DOWN_EXT_OVERLAP_PAD_M
  );
}

export interface SpineBoundsOut {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * Expands `out` to enclose `sp`'s centerline bounds, active upstream/downstream macro
 * extensions, and left/right corridor kernel bounds (zero allocations).
 */
export function expandSpineBounds(sp: SpineView, out: SpineBoundsOut, init = false): void {
  let minX: number;
  let maxX: number;
  let minZ: number;
  let maxZ: number;
  if (init) {
    minX = sp.boundsMinX;
    maxX = sp.boundsMaxX;
    minZ = sp.boundsMinZ;
    maxZ = sp.boundsMaxZ;
  } else {
    minX = out.minX;
    maxX = out.maxX;
    minZ = out.minZ;
    maxZ = out.maxZ;
    if (sp.boundsMinX < minX) minX = sp.boundsMinX;
    if (sp.boundsMaxX > maxX) maxX = sp.boundsMaxX;
    if (sp.boundsMinZ < minZ) minZ = sp.boundsMinZ;
    if (sp.boundsMaxZ > maxZ) maxZ = sp.boundsMaxZ;
  }
  const mn = sp.macroNodes;
  if (mn !== undefined) {
    if (mn.useUpstreamExt && mn.upBoundsMinX <= mn.upBoundsMaxX) {
      if (mn.upBoundsMinX < minX) minX = mn.upBoundsMinX;
      if (mn.upBoundsMaxX > maxX) maxX = mn.upBoundsMaxX;
      if (mn.upBoundsMinZ < minZ) minZ = mn.upBoundsMinZ;
      if (mn.upBoundsMaxZ > maxZ) maxZ = mn.upBoundsMaxZ;
    }
    if (mn.useDownstreamExt && mn.downBoundsMinX <= mn.downBoundsMaxX) {
      if (mn.downBoundsMinX < minX) minX = mn.downBoundsMinX;
      if (mn.downBoundsMaxX > maxX) maxX = mn.downBoundsMaxX;
      if (mn.downBoundsMinZ < minZ) minZ = mn.downBoundsMinZ;
      if (mn.downBoundsMaxZ > maxZ) maxZ = mn.downBoundsMaxZ;
    }
  }
  const cl = sp.corridorLeft;
  if (cl !== undefined && cl.boundsMinX <= cl.boundsMaxX) {
    if (cl.boundsMinX < minX) minX = cl.boundsMinX;
    if (cl.boundsMaxX > maxX) maxX = cl.boundsMaxX;
    if (cl.boundsMinZ < minZ) minZ = cl.boundsMinZ;
    if (cl.boundsMaxZ > maxZ) maxZ = cl.boundsMaxZ;
  }
  const cr = sp.corridorRight;
  if (cr !== undefined && cr.boundsMinX <= cr.boundsMaxX) {
    if (cr.boundsMinX < minX) minX = cr.boundsMinX;
    if (cr.boundsMaxX > maxX) maxX = cr.boundsMaxX;
    if (cr.boundsMinZ < minZ) minZ = cr.boundsMinZ;
    if (cr.boundsMaxZ > maxZ) maxZ = cr.boundsMaxZ;
  }
  const cc = sp.crevasseCutout;
  if (cc !== undefined && cc.boundsMinX <= cc.boundsMaxX) {
    if (cc.boundsMinX < minX) minX = cc.boundsMinX;
    if (cc.boundsMaxX > maxX) maxX = cc.boundsMaxX;
    if (cc.boundsMinZ < minZ) minZ = cc.boundsMinZ;
    if (cc.boundsMaxZ > maxZ) maxZ = cc.boundsMaxZ;
  }
  out.minX = minX;
  out.maxX = maxX;
  out.minZ = minZ;
  out.maxZ = maxZ;
}

export function sideOverlapsSpineBounds(
  side: SpineCorridorSideView,
  other: SpineView,
): boolean {
  return !(
    side.boundsMaxX < other.boundsMinX - CLEARANCE_AABB_PAD_M ||
    side.boundsMinX > other.boundsMaxX + CLEARANCE_AABB_PAD_M ||
    side.boundsMaxZ < other.boundsMinZ - CLEARANCE_AABB_PAD_M ||
    side.boundsMinZ > other.boundsMaxZ + CLEARANCE_AABB_PAD_M
  );
}
