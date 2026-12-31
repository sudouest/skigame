import { clamp, lerp, smootherstep } from '../../core/math';
import type { SideLandscapeSpec } from '../../content/types';
import {
  CORRIDOR_MAX_AMP_TO_RADIUS,
  CORRIDOR_NODE_STEP_M,
  evalHermitePosY,
  MACRO_LEAF_EXTENSION_M,
  MACRO_NODE_STEP_M,
  RIEMANN_KERNEL_NORM,
  wrapAngleFast,
  type MutableCorridorSide,
  type MutableMacroNodes,
} from './spineConstants';

export function buildEmptyMacroNodes(): MutableMacroNodes {
  return {
    count: 0,
    posX: new Float64Array(0),
    posY: new Float64Array(0),
    posZ: new Float64Array(0),
    fwdX: new Float32Array(0),
    fwdY: new Float32Array(0),
    fwdZ: new Float32Array(0),
    halfWidth: new Float32Array(0),
    useUpstreamExt: false,
    useDownstreamExt: false,
    upExtCount: 0,
    upExtX: new Float64Array(0),
    upExtY: new Float64Array(0),
    upExtZ: new Float64Array(0),
    upExtFwdX: 0,
    upExtFwdY: 0,
    upExtFwdZ: -1,
    upExtHalfWidth: 0,
    upBoundsMinX: Infinity,
    upBoundsMaxX: -Infinity,
    upBoundsMinZ: Infinity,
    upBoundsMaxZ: -Infinity,
    downExtCount: 0,
    downExtX: new Float64Array(0),
    downExtY: new Float64Array(0),
    downExtZ: new Float64Array(0),
    downExtFwdX: 0,
    downExtFwdY: 0,
    downExtFwdZ: -1,
    downExtHalfWidth: 0,
    downBoundsMinX: Infinity,
    downBoundsMaxX: -Infinity,
    downBoundsMinZ: Infinity,
    downBoundsMaxZ: -Infinity,
  };
}

export function buildEmptyCorridorSide(sideSign: -1 | 1): MutableCorridorSide {
  return {
    sideSign,
    count: 0,
    posX: new Float64Array(0),
    posZ: new Float64Array(0),
    radius: new Float32Array(0),
    invRadiusSq: new Float32Array(0),
    kernelWeight: new Float32Array(0),
    ampMag: new Float32Array(0),
    boundsMinX: Infinity,
    boundsMaxX: -Infinity,
    boundsMinZ: Infinity,
    boundsMaxZ: -Infinity,
  };
}

export function buildMacroNodes(
  length: number,
  lutCount: number,
  lutStep: number,
  lutPosX: Float64Array,
  lutPosY: Float64Array,
  lutPosZ: Float64Array,
  lutYaw: Float32Array,
  lutPitch: Float32Array,
  lutSinPitch: Float32Array,
  lutHalfWidth: Float32Array,
  useUpstreamExt: boolean,
): MutableMacroNodes {
  const count = Math.max(4, Math.round(length / MACRO_NODE_STEP_M));
  const step = length / count;
  const posX = new Float64Array(count);
  const posY = new Float64Array(count);
  const posZ = new Float64Array(count);
  const fwdX = new Float32Array(count);
  const fwdY = new Float32Array(count);
  const fwdZ = new Float32Array(count);
  const halfWidth = new Float32Array(count);

  const lastIdx = lutCount - 1;
  const invLutStep = 1 / lutStep;
  for (let i = 0; i < count; i++) {
    const s = (i + 0.5) * step;
    const fIdx = s * invLutStep;
    const i0 = Math.min(lastIdx - 1, Math.floor(fIdx));
    const i1 = i0 + 1;
    const s0 = i0 * lutStep;
    const s1 = i1 === lastIdx ? length : i1 * lutStep;
    const span = s1 - s0;
    const t = clamp((s - s0) / Math.max(1e-6, span), 0, 1);

    const yaw0 = lutYaw[i0]!;
    const yawRad = wrapAngleFast(yaw0 + wrapAngleFast(lutYaw[i1]! - yaw0) * t);
    const pitchRad = lerp(lutPitch[i0]!, lutPitch[i1]!, t);
    const cosP = Math.cos(pitchRad);

    posX[i] = lerp(lutPosX[i0]!, lutPosX[i1]!, t);
    posY[i] = evalHermitePosY(lutPosY, lutSinPitch, i0, i1, span, t);
    posZ[i] = lerp(lutPosZ[i0]!, lutPosZ[i1]!, t);
    fwdX[i] = -cosP * Math.sin(yawRad);
    fwdY[i] = Math.sin(pitchRad);
    fwdZ[i] = -cosP * Math.cos(yawRad);
    halfWidth[i] = lerp(lutHalfWidth[i0]!, lutHalfWidth[i1]!, t);
  }

  const extCount = Math.floor(MACRO_LEAF_EXTENSION_M / MACRO_NODE_STEP_M);
  const upExtX = new Float64Array(extCount);
  const upExtY = new Float64Array(extCount);
  const upExtZ = new Float64Array(extCount);
  const upYaw = lutYaw[0]!;
  const upPitch = lutPitch[0]!;
  const upCosP = Math.cos(upPitch);
  const upFwdX = -upCosP * Math.sin(upYaw);
  const upFwdY = Math.sin(upPitch);
  const upFwdZ = -upCosP * Math.cos(upYaw);
  const upHw = lutHalfWidth[0]!;
  const upBaseX = lutPosX[0]!;
  const upBaseY = lutPosY[0]!;
  const upBaseZ = lutPosZ[0]!;
  let upMinX = Infinity;
  let upMaxX = -Infinity;
  let upMinZ = Infinity;
  let upMaxZ = -Infinity;
  for (let i = 0; i < extCount; i++) {
    const ds = -((i + 0.5) * MACRO_NODE_STEP_M);
    const px = upBaseX + upFwdX * ds;
    const py = upBaseY + upFwdY * ds;
    const pz = upBaseZ + upFwdZ * ds;
    upExtX[i] = px;
    upExtY[i] = py;
    upExtZ[i] = pz;
    if (px < upMinX) upMinX = px;
    if (px > upMaxX) upMaxX = px;
    if (pz < upMinZ) upMinZ = pz;
    if (pz > upMaxZ) upMaxZ = pz;
  }

  const downExtX = new Float64Array(extCount);
  const downExtY = new Float64Array(extCount);
  const downExtZ = new Float64Array(extCount);
  const dnYaw = lutYaw[lastIdx]!;
  const dnPitch = lutPitch[lastIdx]!;
  const dnCosP = Math.cos(dnPitch);
  const dnFwdX = -dnCosP * Math.sin(dnYaw);
  const dnFwdY = Math.sin(dnPitch);
  const dnFwdZ = -dnCosP * Math.cos(dnYaw);
  const dnHw = lutHalfWidth[lastIdx]!;
  const dnBaseX = lutPosX[lastIdx]!;
  const dnBaseY = lutPosY[lastIdx]!;
  const dnBaseZ = lutPosZ[lastIdx]!;
  let dnMinX = Infinity;
  let dnMaxX = -Infinity;
  let dnMinZ = Infinity;
  let dnMaxZ = -Infinity;
  for (let i = 0; i < extCount; i++) {
    const ds = (i + 0.5) * MACRO_NODE_STEP_M;
    const px = dnBaseX + dnFwdX * ds;
    const py = dnBaseY + dnFwdY * ds;
    const pz = dnBaseZ + dnFwdZ * ds;
    downExtX[i] = px;
    downExtY[i] = py;
    downExtZ[i] = pz;
    if (px < dnMinX) dnMinX = px;
    if (px > dnMaxX) dnMaxX = px;
    if (pz < dnMinZ) dnMinZ = pz;
    if (pz > dnMaxZ) dnMaxZ = pz;
  }

  return {
    count,
    posX,
    posY,
    posZ,
    fwdX,
    fwdY,
    fwdZ,
    halfWidth,
    useUpstreamExt,
    useDownstreamExt: true,
    upExtCount: extCount,
    upExtX,
    upExtY,
    upExtZ,
    upExtFwdX: upFwdX,
    upExtFwdY: upFwdY,
    upExtFwdZ: upFwdZ,
    upExtHalfWidth: upHw,
    upBoundsMinX: upMinX,
    upBoundsMaxX: upMaxX,
    upBoundsMinZ: upMinZ,
    upBoundsMaxZ: upMaxZ,
    downExtCount: extCount,
    downExtX,
    downExtY,
    downExtZ,
    downExtFwdX: dnFwdX,
    downExtFwdY: dnFwdY,
    downExtFwdZ: dnFwdZ,
    downExtHalfWidth: dnHw,
    downBoundsMinX: dnMinX,
    downBoundsMaxX: dnMaxX,
    downBoundsMinZ: dnMinZ,
    downBoundsMaxZ: dnMaxZ,
  };
}

export function computeBaseCorridorRadius(spec: SideLandscapeSpec): number {
  switch (spec.archetype) {
    case 'chasm': {
      const minSlopeR = spec.reliefScale / 0.84;
      let baseR = Math.max(minSlopeR, spec.transitionWidth * 2.1, 38);
      if (spec.farWallOffsetM !== undefined) {
        const maxFarR = Math.max(minSlopeR, spec.farWallOffsetM * 0.58);
        baseR = clamp(baseR, minSlopeR, maxFarR);
      }
      return baseR;
    }
    case 'canyonWalls':
      return Math.max(spec.reliefScale / 0.8, spec.transitionWidth * 1.5, 28);
    case 'terracedCliffs':
      return Math.max(spec.reliefScale / 0.72, spec.transitionWidth * 1.5, 36);
    case 'alpineBowl':
      return Math.max(spec.reliefScale / 0.6, spec.transitionWidth * 1.45, 34);
    case 'rollingHills':
    default:
      return Math.max(spec.reliefScale / 0.45, spec.transitionWidth * 1.35, 32);
  }
}

export function buildCorridorSide(
  sideSign: -1 | 1,
  spec: SideLandscapeSpec,
  includeUpstreamExt: boolean,
  length: number,
  lutCount: number,
  lutStep: number,
  lutPosX: Float64Array,
  lutPosZ: Float64Array,
  lutYaw: Float32Array,
  lutPitch: Float32Array,
  lutCurvature: Float32Array,
  lutHalfWidth: Float32Array,
  isSideSpur: boolean,
  isForkChild: boolean,
  forkSide: 'none' | 'left' | 'center' | 'right',
): MutableCorridorSide {
  const baseR = computeBaseCorridorRadius(spec);
  const spineNodeCount = Math.max(4, Math.round(length / CORRIDOR_NODE_STEP_M));
  const stepS = length / spineNodeCount;
  const upExtCount = includeUpstreamExt ? 8 : 0;
  const hasFarRim = spec.archetype === 'chasm' && spec.farWallOffsetM !== undefined;
  const farRimCount = hasFarRim ? spineNodeCount : 0;
  const baseCount = upExtCount + spineNodeCount;
  const totalCount = baseCount + farRimCount;

  const posX = new Float64Array(totalCount);
  const posZ = new Float64Array(totalCount);
  const radius = new Float32Array(totalCount);
  const invRadiusSq = new Float32Array(totalCount);
  const kernelWeight = new Float32Array(totalCount);
  const ampMag = new Float32Array(totalCount);
  const forkEnvArr = new Float32Array(totalCount);

  const isInnerForkSide =
    isForkChild &&
    (forkSide === 'center' ||
      (forkSide === 'left' && sideSign === 1) ||
      (forkSide === 'right' && sideSign === -1));

  const lastIdx = lutCount - 1;
  const invLutStep = 1 / lutStep;

  let writeIdx = 0;
  if (upExtCount > 0) {
    const upYaw = lutYaw[0]!;
    const upPitch = lutPitch[0]!;
    const cosY0 = Math.cos(upYaw);
    const sinY0 = Math.sin(upYaw);
    const cosP0 = Math.cos(upPitch);
    const fwdX0 = -cosP0 * sinY0;
    const fwdZ0 = -cosP0 * cosY0;
    const baseX0 = lutPosX[0]!;
    const baseZ0 = lutPosZ[0]!;
    const dEff = lutHalfWidth[0]! + baseR;
    const amp = Math.min(spec.reliefScale, CORRIDOR_MAX_AMP_TO_RADIUS * baseR);
    const invBaseRSq = 1 / (baseR * baseR);
    for (let i = upExtCount - 1; i >= 0; i--) {
      const ds = -((i + 0.5) * CORRIDOR_NODE_STEP_M);
      posX[writeIdx] = baseX0 + fwdX0 * ds + sideSign * dEff * cosY0;
      posZ[writeIdx] = baseZ0 + fwdZ0 * ds - sideSign * dEff * sinY0;
      radius[writeIdx] = baseR;
      invRadiusSq[writeIdx] = invBaseRSq;
      ampMag[writeIdx] = amp;
      forkEnvArr[writeIdx] = 1.0;
      writeIdx++;
    }
  }

  const farR = 36;
  const invFarRSq = 1 / (farR * farR);
  const farAmp = 18; // |A|/R = 0.50 (gentle <= 42 deg rim)
  const farOffsetBeyondHw =
    (spec.archetype === 'chasm' ? (spec.farWallOffsetM ?? 75) : 75) + 28;

  for (let i = 0; i < spineNodeCount; i++) {
    const s = (i + 0.5) * stepS;
    const fIdx = s * invLutStep;
    const i0 = Math.min(lastIdx - 1, Math.floor(fIdx));
    const i1 = i0 + 1;
    const s0 = i0 * lutStep;
    const s1 = i1 === lastIdx ? length : i1 * lutStep;
    const t = clamp((s - s0) / Math.max(1e-6, s1 - s0), 0, 1);

    const spX = lerp(lutPosX[i0]!, lutPosX[i1]!, t);
    const spZ = lerp(lutPosZ[i0]!, lutPosZ[i1]!, t);
    const yaw0 = lutYaw[i0]!;
    const yaw = wrapAngleFast(yaw0 + wrapAngleFast(lutYaw[i1]! - yaw0) * t);
    const pitch = lerp(lutPitch[i0]!, lutPitch[i1]!, t);
    const k = lerp(lutCurvature[i0]!, lutCurvature[i1]!, t);
    const hw = lerp(lutHalfWidth[i0]!, lutHalfWidth[i1]!, t);
    const dNom = hw + baseR;

    // Medial-safe inner-turn clamp: strictly inside 0.70 * cos(pitch) / |k(s)|
    let dEff = dNom;
    let innerCurvFrac = 0;
    let rXz = Infinity;
    const absK = Math.abs(k);
    if (k * sideSign < 0 && absK > 1e-5) {
      rXz = Math.cos(pitch) / absK;
      const maxInnerOffset = 0.7 * rXz;
      if (maxInnerOffset < dEff) {
        dEff = maxInnerOffset;
      }
      innerCurvFrac = clamp(dEff / Math.max(1, rXz), 0, 0.7);
    }

    // Keep ball inner edge tangential to own piste edge (dEff - rEff >= hw)
    const availR = Math.max(6, dEff - hw);
    const rEff = Math.min(baseR, availR);
    // Enforce strict slope budget |A| / R <= 0.82 (<= 0.85), smoothly attenuated on tight concave inner turns so normalY >= 0.42
    const tightInnerT = smootherstep(0.3, 0.7, innerCurvFrac);
    const slopeBudget = CORRIDOR_MAX_AMP_TO_RADIUS * lerp(1.0, 0.72, tightInnerT);
    const amp = Math.min(spec.reliefScale, slopeBudget * rEff);
    const r0X = Math.cos(yaw);
    const r0Z = -Math.sin(yaw);

    posX[writeIdx] = spX + sideSign * dEff * r0X;
    posZ[writeIdx] = spZ + sideSign * dEff * r0Z;
    radius[writeIdx] = rEff;
    invRadiusSq[writeIdx] = 1 / (rEff * rEff);
    ampMag[writeIdx] = amp;
    forkEnvArr[writeIdx] = isSideSpur
      ? smootherstep(18, 52, s) * (1 - smootherstep(length - 52, length - 18, s))
      : isInnerForkSide
        ? smootherstep(24, 84, s)
        : 1.0;
    writeIdx++;

    // Bounded chasm far rim over [farWallOffsetM, farWallOffsetM + 35]m (negative ampMag encodes positive far-rim lift!)
    // Strictly omitted/faded inside tight inner turns so it never crosses the center of curvature.
    if (hasFarRim) {
      const farIdx = baseCount + i;
      const dFar = hw + farOffsetBeyondHw;
      const innerFade =
        rXz < Infinity ? 1 - smootherstep(0.45, 0.7, dFar / Math.max(1, rXz)) : 1.0;
      posX[farIdx] = spX + sideSign * dFar * r0X;
      posZ[farIdx] = spZ + sideSign * dFar * r0Z;
      radius[farIdx] = farR;
      invRadiusSq[farIdx] = invFarRSq;
      ampMag[farIdx] = -farAmp;
      forkEnvArr[farIdx] = (isInnerForkSide ? smootherstep(40, 100, s) : 1.0) * innerFade;
    }
  }

  // Compute Riemann arc-length weights separately for primary chain [0..baseCount) and optional far rim [baseCount..totalCount)
  let bMinX = Infinity;
  let bMaxX = -Infinity;
  let bMinZ = Infinity;
  let bMaxZ = -Infinity;
  const finalizeRange = (start: number, end: number): void => {
    const len = end - start;
    for (let i = start; i < end; i++) {
      const px = posX[i]!;
      const pz = posZ[i]!;
      const rEff = radius[i]!;
      let segLen = stepS;
      if (len > 1) {
        if (i === start) {
          segLen = Math.hypot(posX[i + 1]! - px, posZ[i + 1]! - pz);
        } else if (i === end - 1) {
          segLen = Math.hypot(px - posX[i - 1]!, pz - posZ[i - 1]!);
        } else {
          const dPrev = Math.hypot(px - posX[i - 1]!, pz - posZ[i - 1]!);
          const dNext = Math.hypot(posX[i + 1]! - px, posZ[i + 1]! - pz);
          segLen = 0.5 * (dPrev + dNext);
        }
        segLen = clamp(segLen, 0.25 * stepS, 1.85 * stepS);
      }
      const kw = RIEMANN_KERNEL_NORM * (segLen / rEff) * forkEnvArr[i]!;
      kernelWeight[i] = kw;
      if (kw > 1e-5) {
        if (px - rEff < bMinX) bMinX = px - rEff;
        if (px + rEff > bMaxX) bMaxX = px + rEff;
        if (pz - rEff < bMinZ) bMinZ = pz - rEff;
        if (pz + rEff > bMaxZ) bMaxZ = pz + rEff;
      }
    }
  };
  finalizeRange(0, baseCount);
  if (farRimCount > 0) {
    finalizeRange(baseCount, totalCount);
  }

  return {
    sideSign,
    count: totalCount,
    posX,
    posZ,
    radius,
    invRadiusSq,
    kernelWeight,
    ampMag,
    boundsMinX: bMinX,
    boundsMaxX: bMaxX,
    boundsMinZ: bMinZ,
    boundsMaxZ: bMaxZ,
  };
}

export function rebaseCorridorSide(
  side: MutableCorridorSide,
  deltaX: number,
  deltaZ: number,
): void {
  for (let i = 0; i < side.count; i++) {
    side.posX[i] = side.posX[i]! - deltaX;
    side.posZ[i] = side.posZ[i]! - deltaZ;
  }
  side.boundsMinX -= deltaX;
  side.boundsMaxX -= deltaX;
  side.boundsMinZ -= deltaZ;
  side.boundsMaxZ -= deltaZ;
}
