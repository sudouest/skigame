import { clamp, lerp, smootherstep, smoothstep } from '../core/math';
import {
  createPisteHeightOut,
  createSpineProjectionOut,
  type PisteHeightOut,
  type SpineProjectionOut,
  type SpineView,
  type TerrainGridSampleOut,
} from './contracts';
import { createCrevasseEvalOut, evaluateCrevasseCutout } from './crevasseFissure';
import {
  applyTerraceShaping,
  computeCorridorSmoothDenom,
  computeEffectivePisteWeight,
  computePisteHeightBlendW,
  evaluateAlpineUndulation,
  evaluateOuterValleyRim,
  evaluateRimModulation,
  evaluateSideModulation,
  evaluateSpinePistePowderWeight,
  isCorridorChasmZone,
  MACRO_DOWN_EXT_R0_SQ,
  MACRO_EDGE_SMOOTH_SQ,
  MACRO_FAR_BLEND_START_SQ,
  MACRO_LOCAL_R0_SQ,
  MACRO_R0_SQ,
  MACRO_WIN_IN_M,
  MACRO_WIN_OUT_M,
  MACRO_WIN_OUT_SQ,
  OUTER_RIM_START_M,
  packTerrainColumnFlags,
  PISTE_BARRIER_EPS,
  PISTE_GRID_AABB_PAD_M,
  PISTE_LONG_HANDOFF_M,
  resolveLandscape,
  writeGridTexelSurfaceWeights,
} from './terrainFieldMath';
import type { TerrainMacroCache } from './terrainMacroCache';

/**
 * Vectorized 1D clipmap strip fast-path evaluator (`256 x 1` or `1 x 256`, `skipNormals = true`).
 * Uses pre-allocated typed arrays for zero per-strip heap allocations while preserving
 * exact on-piste evaluation and sub-centimeter off-piste accuracy.
 */
// Snapshot imported constants/helpers to module-local consts so Vite SSR
// avoids live ESM getter lookups inside terrain hot loops.
const _clamp = clamp;
const _lerp = lerp;
const _smootherstep = smootherstep;
const _smoothstep = smoothstep;
const _applyTerraceShaping = applyTerraceShaping;
const _computeCorridorSmoothDenom = computeCorridorSmoothDenom;
const _computeEffectivePisteWeight = computeEffectivePisteWeight;
const _computePisteHeightBlendW = computePisteHeightBlendW;
const _evaluateAlpineUndulation = evaluateAlpineUndulation;
const _evaluateCrevasseCutout = evaluateCrevasseCutout;
const _evaluateOuterValleyRim = evaluateOuterValleyRim;
const _evaluateRimModulation = evaluateRimModulation;
const _evaluateSideModulation = evaluateSideModulation;
const _evaluateSpinePistePowderWeight = evaluateSpinePistePowderWeight;
const _isCorridorChasmZone = isCorridorChasmZone;
const _packTerrainColumnFlags = packTerrainColumnFlags;
const _resolveLandscape = resolveLandscape;
const _writeGridTexelSurfaceWeights = writeGridTexelSurfaceWeights;
const _MACRO_DOWN_EXT_R0_SQ = MACRO_DOWN_EXT_R0_SQ;
const _MACRO_EDGE_SMOOTH_SQ = MACRO_EDGE_SMOOTH_SQ;
const _MACRO_FAR_BLEND_START_SQ = MACRO_FAR_BLEND_START_SQ;
const _MACRO_LOCAL_R0_SQ = MACRO_LOCAL_R0_SQ;
const _MACRO_R0_SQ = MACRO_R0_SQ;
const _MACRO_WIN_IN_M = MACRO_WIN_IN_M;
const _MACRO_WIN_OUT_M = MACRO_WIN_OUT_M;
const _MACRO_WIN_OUT_SQ = MACRO_WIN_OUT_SQ;
const _OUTER_RIM_START_M = OUTER_RIM_START_M;
const _PISTE_BARRIER_EPS = PISTE_BARRIER_EPS;
const _PISTE_GRID_AABB_PAD_M = PISTE_GRID_AABB_PAD_M;
const _PISTE_LONG_HANDOFF_M = PISTE_LONG_HANDOFF_M;

export class TerrainStripEvaluator {
  private readonly internStageId: (stageId: string) => number;
  private readonly projScratch: SpineProjectionOut = createSpineProjectionOut();
  private readonly pisteScratch: PisteHeightOut = createPisteHeightOut();
  private readonly crevasseScratch = createCrevasseEvalOut();
  private readonly crevasseAccum = createCrevasseEvalOut();

  private readonly stripIsFullPiste = new Uint8Array(256);
  private readonly stripHasPiste = new Uint8Array(256);
  private readonly stripFinalPisteH = new Float64Array(256);
  private readonly stripTotalPisteW = new Float64Array(256);
  private readonly stripMaterialPisteMask = new Float64Array(256);
  private readonly stripPistePowderW = new Float64Array(256);
  private readonly stripOneMinusRelief = new Float64Array(256);
  private readonly stripDomSpine: (SpineView | null)[] = new Array(256).fill(null);
  private readonly stripDomS = new Float64Array(256);
  private readonly stripDomSignedX = new Float64Array(256);
  private readonly stripDomHalfW = new Float32Array(256);
  private readonly stripDomDivHalfW = new Float32Array(256);
  private readonly stripDomStageIdx = new Uint8Array(256);
  private readonly stripDomSpineY = new Float64Array(256);
  private readonly stripDomFwdX = new Float64Array(256);
  private readonly stripDomFwdZ = new Float64Array(256);
  private readonly stripDomInDiv = new Uint8Array(256);
  private readonly stripDomDivMask = new Float32Array(256);
  private readonly stripDomInCutoutChasm = new Uint8Array(256);

  private readonly stripPosD = new Float64Array(256);
  private readonly stripPosW = new Float64Array(256);
  private readonly stripNegD = new Float64Array(256);
  private readonly stripNegW = new Float64Array(256);
  private readonly stripChasmD = new Float64Array(256);
  private readonly stripChasmW = new Float64Array(256);
  private readonly stripTerraceD = new Float64Array(256);
  private readonly stripMaxChasmDepth = new Float32Array(256);
  private readonly stripSideD = new Float64Array(256);
  private readonly stripSideAmp = new Float64Array(256);
  private readonly stripRimD = new Float64Array(256);
  private readonly stripRimAmp = new Float64Array(256);
  private readonly stripAlpineNoise = new Float32Array(256);
  private readonly stripOuterRimNoise = new Float32Array(256);
  private readonly stripSideModKnot = new Float32Array(256);
  private readonly stripRimModKnot = new Float32Array(256);

  private readonly stripKnotMacroY = new Float64Array(256);
  private readonly stripKnotMinEdge = new Float64Array(256);
  private readonly stripKnotDhX = new Float64Array(256);
  private readonly stripKnotDhZ = new Float64Array(256);
  private readonly stripKnotSumW = new Float64Array(256);
  private readonly stripKnotClosestIdx = new Int32Array(256);
  private readonly stripKnotSecondIdx = new Int32Array(256);
  private readonly stripKnotSecondDistSq = new Float64Array(256);
  private readonly stripKnotSecStageIdx = new Int32Array(256);
  private readonly stripKnotSecStageW = new Float32Array(256);
  private readonly stripKnotValid = new Uint8Array(256);

  private stripNearNodeCap = 0;
  private stripNearNodeVar = new Float64Array(0);
  private stripNearNodeY = new Float64Array(0);
  private stripNearNodeConstSq = new Float64Array(0);
  private stripNearNodeHw = new Float32Array(0);
  private stripNearNodeScale = new Float32Array(0);
  private stripNearNodeFwdX = new Float32Array(0);
  private stripNearNodeFwdZ = new Float32Array(0);
  private stripNearNodeIsDown = new Uint8Array(0);
  private stripNearSpStart = new Int32Array(64);
  private stripNearSpEnd = new Int32Array(64);
  private stripNearSpGlobalIdx = new Int32Array(64);
  private stripNearSpMinVar = new Float64Array(64);
  private stripNearSpMaxVar = new Float64Array(64);
  private stripNearSpCount = 0;
  private stripBuildVMin = Infinity;
  private stripBuildVMax = -Infinity;

  private readonly stripFullCount = new Uint8Array(256);
  private readonly stripFullHSum = new Float64Array(256);
  private readonly stripFullMaskSum = new Float64Array(256);
  private readonly stripFullPowderSum = new Float64Array(256);
  private readonly stripBarrierWSum = new Float64Array(256);
  private readonly stripBarrierHSum = new Float64Array(256);
  private readonly stripBarrierMaskSum = new Float64Array(256);
  private readonly stripBarrierPowderSum = new Float64Array(256);
  private readonly stripOneMinusTotalW = new Float64Array(256);
  private readonly stripMaxPisteW = new Float64Array(256);
  private readonly stripDomNormAbsX = new Float64Array(256);

  constructor(internStageId: (stageId: string) => number) {
    this.internStageId = internStageId;
  }

  clearTransientRefs(): void {
    this.stripDomSpine.fill(null);
  }

  sampleStrip1DFast(
    baseWx: number,
    baseWz: number,
    len: number,
    isRow: boolean,
    stepM: number,
    blockOriginY: number,
    ox: number,
    oy: number,
    oz: number,
    allSpines: readonly SpineView[],
    macroCache: TerrainMacroCache,
    out: TerrainGridSampleOut,
  ): void {
    const invStep = 1 / stepM;
    const baseVar = isRow ? baseWx : baseWz;
    const constCoord = isRow ? baseWz : baseWx;

    // ── Pass 1: Sphere-traced exact Piste pass (100% mathematically exact via triangle inequality!) ──
    const isFull = this.stripIsFullPiste;
    const hasPisteArr = this.stripHasPiste;
    const finalPisteHArr = this.stripFinalPisteH;
    const totalPisteWArr = this.stripTotalPisteW;
    const materialMaskArr = this.stripMaterialPisteMask;
    const pistePowderWArr = this.stripPistePowderW;
    const oneMinusRelArr = this.stripOneMinusRelief;
    const domSpineArr = this.stripDomSpine;
    const domSArr = this.stripDomS;
    const domSignedXArr = this.stripDomSignedX;
    const domHalfWArr = this.stripDomHalfW;
    const domDivHalfWArr = this.stripDomDivHalfW;
    const domStageIdxArr = this.stripDomStageIdx;
    const domSpineYArr = this.stripDomSpineY;
    const domFwdXArr = this.stripDomFwdX;
    const domFwdZArr = this.stripDomFwdZ;
    const domInDivArr = this.stripDomInDiv;
    const domDivMaskArr = this.stripDomDivMask;
    const domInCutoutChasmArr = this.stripDomInCutoutChasm;
    const fullCountArr = this.stripFullCount;
    const fullHSumArr = this.stripFullHSum;
    const fullMaskSumArr = this.stripFullMaskSum;
    const fullPowderSumArr = this.stripFullPowderSum;
    const barrierWSumArr = this.stripBarrierWSum;
    const barrierHSumArr = this.stripBarrierHSum;
    const barrierMaskSumArr = this.stripBarrierMaskSum;
    const barrierPowderSumArr = this.stripBarrierPowderSum;
    const oneMinusTotArr = this.stripOneMinusTotalW;
    const maxPisteWArr = this.stripMaxPisteW;
    const domNormAbsXArr = this.stripDomNormAbsX;

    for (let t = 0; t < len; t++) {
      isFull[t] = 0;
      hasPisteArr[t] = 0;
      totalPisteWArr[t] = 0;
      materialMaskArr[t] = 1;
      pistePowderWArr[t] = 0;
      oneMinusRelArr[t] = 1;
      domSpineArr[t] = null;
      domInCutoutChasmArr[t] = 0;
      fullCountArr[t] = 0;
      fullHSumArr[t] = 0;
      fullMaskSumArr[t] = 0;
      fullPowderSumArr[t] = 0;
      barrierWSumArr[t] = 0;
      barrierHSumArr[t] = 0;
      barrierMaskSumArr[t] = 0;
      barrierPowderSumArr[t] = 0;
      oneMinusTotArr[t] = 1;
      maxPisteWArr[t] = 0;
      domNormAbsXArr[t] = Infinity;
    }

    const PISTE_SPHERE_SKIP_M = 43.0;
    const pisteSpines = macroCache.stripPisteSpines;
    const pisteStageIdx = macroCache.stripPisteStageIdx;
    const proj = this.projScratch;
    const pisteOut = this.pisteScratch;
    let pisteDirtyMin = len;
    let pisteDirtyMax = -1;

    for (let i = 0; i < pisteSpines.length; i++) {
      const sp = pisteSpines[i]!;
      const spStageIdx = pisteStageIdx[i]!;
      const cMin = isRow ? sp.boundsMinZ - _PISTE_GRID_AABB_PAD_M : sp.boundsMinX - _PISTE_GRID_AABB_PAD_M;
      const cMax = isRow ? sp.boundsMaxZ + _PISTE_GRID_AABB_PAD_M : sp.boundsMaxX + _PISTE_GRID_AABB_PAD_M;
      if (constCoord < cMin || constCoord > cMax) continue;
      const vMin = isRow ? sp.boundsMinX - _PISTE_GRID_AABB_PAD_M : sp.boundsMinZ - _PISTE_GRID_AABB_PAD_M;
      const vMax = isRow ? sp.boundsMaxX + _PISTE_GRID_AABB_PAD_M : sp.boundsMaxZ + _PISTE_GRID_AABB_PAD_M;
      let t0 = Math.floor((vMin - baseVar) * invStep);
      let t1 = Math.ceil((vMax - baseVar) * invStep);
      if (t0 < 0) t0 = 0;
      if (t1 >= len) t1 = len - 1;
      if (t0 > t1) continue;

      const landscape = _resolveLandscape(sp);
      const blendW = 14.5;
      const sphereSkipM = Math.max(
        PISTE_SPHERE_SKIP_M,
        Math.hypot(_PISTE_LONG_HANDOFF_M + 1.0, (sp.maxHalfWidth ?? 22) + blendW + 2.0),
      );
      const sphereSkipSq = sphereSkipM * sphereSkipM;
      const latSlopeFactor = Math.max(1.18, 1.03 + (sp.maxHalfWidthSlope ?? 0.15));
      const useHint = stepM <= 2.0 && sp.projectXZHinted !== undefined;
      let prevHintS = NaN;

      for (let t = t0; t <= t1; t++) {
        const wx = isRow ? baseWx + t * stepM : baseWx;
        const wz = isRow ? baseWz : baseWz + t * stepM;
        if (useHint && Number.isFinite(prevHintS)) {
          sp.projectXZHinted!(wx, wz, prevHintS, proj);
        } else {
          sp.projectXZ(wx, wz, proj);
        }
        prevHintS = proj.s;

        const dSq = proj.distSq;
        if (dSq > sphereSkipSq) {
          const skipSteps = Math.floor((Math.sqrt(dSq) - sphereSkipM) * invStep);
          if (skipSteps > 0) {
            t += skipSteps;
            prevHintS = NaN;
          }
          continue;
        }

        const absLongExt = Math.abs(proj.longExt);
        if (absLongExt >= _PISTE_LONG_HANDOFF_M + 1.0) {
          const skipLong = Math.floor((absLongExt - (_PISTE_LONG_HANDOFF_M + 1.5)) * invStep);
          if (skipLong > 0) {
            t += skipLong;
            prevHintS = NaN;
          }
          continue;
        }

        const absSignedX = Math.abs(proj.signedX);
        const maxSupportX = proj.halfWidth + blendW + 1.0;
        if (absSignedX >= maxSupportX) {
          const skipLat = Math.floor((absSignedX - maxSupportX - 1.0) / (latSlopeFactor * stepM));
          if (skipLat > 0) {
            t += skipLat;
            prevHintS = NaN;
          }
          continue;
        }

        const longMask = absLongExt <= 0 ? 1 : 1 - _smootherstep(0, _PISTE_LONG_HANDOFF_M, absLongExt);
        if (longMask <= 0) continue;

        let reliefW: number;
        let pisteW: number;
        if (absSignedX <= proj.halfWidth) {
          reliefW = longMask;
          pisteW = longMask;
        } else {
          const sideSpec = proj.signedX < 0 ? landscape.left : landscape.right;
          const reliefBlendW = _clamp(sideSpec.transitionWidth * 0.72, 9.5, 11.0);
          reliefW =
            (1 - _smoothstep(proj.halfWidth, proj.halfWidth + reliefBlendW, absSignedX)) * longMask;
          pisteW =
            (1 - _smoothstep(proj.halfWidth, proj.halfWidth + blendW, absSignedX)) * longMask;
        }
        if (reliefW > 1e-7) {
          oneMinusRelArr[t] = oneMinusRelArr[t]! * (1 - reliefW);
        }

        if (pisteW > 1e-7) {
          if (t < pisteDirtyMin) pisteDirtyMin = t;
          if (t > pisteDirtyMax) pisteDirtyMax = t;

          const extDeltaY =
            proj.longExt !== 0 ? proj.longExt * Math.tan(_clamp(proj.pitchRad, -1.2, 1.2)) : 0;
          sp.evaluatePisteHeight(proj.s, proj.signedX, pisteOut);
          const pisteH = pisteOut.heightY + extDeltaY;
          const surfMask = pisteOut.surfacePisteMask;
          const spinePowderW = _evaluateSpinePistePowderWeight(
            sp,
            proj.s,
            proj.signedX,
            proj.halfWidth,
            proj.dividerHalfWidth,
          );

          const coreW =
            (1 - _smootherstep(proj.halfWidth * 0.25, proj.halfWidth + blendW, absSignedX)) *
            longMask;
          if (coreW >= 1 - 1e-9) {
            fullCountArr[t] = fullCountArr[t]! + 1;
            fullHSumArr[t] = fullHSumArr[t]! + pisteH;
            fullMaskSumArr[t] = fullMaskSumArr[t]! + surfMask;
            fullPowderSumArr[t] = fullPowderSumArr[t]! + spinePowderW;
          } else {
            const phi = pisteW / (1 - coreW + _PISTE_BARRIER_EPS);
            barrierWSumArr[t] = barrierWSumArr[t]! + phi;
            barrierHSumArr[t] = barrierHSumArr[t]! + phi * pisteH;
            barrierMaskSumArr[t] = barrierMaskSumArr[t]! + phi * surfMask;
            barrierPowderSumArr[t] = barrierPowderSumArr[t]! + phi * spinePowderW;
          }
          oneMinusTotArr[t] = oneMinusTotArr[t]! * (1 - pisteW);

          const normAbsX = absSignedX / Math.max(1, proj.halfWidth);
          const prevMaxW = maxPisteWArr[t]!;
          const betterWeight = pisteW > prevMaxW + 1e-6;
          const tiedCloser =
            Math.abs(pisteW - prevMaxW) <= 1e-6 && normAbsX < domNormAbsXArr[t]!;
          if (betterWeight || tiedCloser) {
            maxPisteWArr[t] = pisteW;
            domNormAbsXArr[t] = normAbsX;
            domSpineArr[t] = sp;
            domStageIdxArr[t] = spStageIdx;
            domSArr[t] = proj.s;
            domSignedXArr[t] = proj.signedX;
            domHalfWArr[t] = proj.halfWidth;
            domDivHalfWArr[t] = proj.dividerHalfWidth;
            domSpineYArr[t] = proj.spineY;
            domFwdXArr[t] = proj.forwardX;
            domFwdZArr[t] = proj.forwardZ;
            domInDivArr[t] = pisteOut.inDivider ? 1 : 0;
            domDivMaskArr[t] = pisteOut.dividerMask;
            domInCutoutChasmArr[t] = pisteOut.inCutoutChasm ? 1 : 0;
          }
        }
      }
    }

    for (let t = pisteDirtyMin; t <= pisteDirtyMax; t++) {
      const tw = _clamp(1 - oneMinusTotArr[t]!, 0, 1);
      totalPisteWArr[t] = tw;
      const fc = fullCountArr[t]!;
      const bw = barrierWSumArr[t]!;
      if (fc > 0 || bw > 1e-12) {
        hasPisteArr[t] = 1;
        finalPisteHArr[t] = fc > 0 ? fullHSumArr[t]! / fc : barrierHSumArr[t]! / bw;
        materialMaskArr[t] = fc > 0 ? fullMaskSumArr[t]! / fc : barrierMaskSumArr[t]! / bw;
        pistePowderWArr[t] = fc > 0 ? fullPowderSumArr[t]! / fc : barrierPowderSumArr[t]! / bw;
      }
      if (tw >= 1 - 1e-6 && domSpineArr[t] !== null) {
        isFull[t] = 1;
      }
    }

    // ── Pass 2A + Far-Field: Constant-axis pre-filtered & strided smooth macro sheet ──
    const macroStride = stepM <= 0.5 ? 8 : stepM <= 2.0 ? 4 : 2;
    this.buildStripNearNodes(constCoord, isRow, macroCache);

    const kMacroY = this.stripKnotMacroY;
    const kMinEdge = this.stripKnotMinEdge;
    const kDhX = this.stripKnotDhX;
    const kDhZ = this.stripKnotDhZ;
    const kSumW = this.stripKnotSumW;
    const kClosest = this.stripKnotClosestIdx;
    const kSecond = this.stripKnotSecondIdx;
    const kSecondDSq = this.stripKnotSecondDistSq;
    const kSecStage = this.stripKnotSecStageIdx;
    const kSecW = this.stripKnotSecStageW;
    const kValid = this.stripKnotValid;

    for (let t = 0; t < len; t += macroStride) {
      this.evalMacroKnotIfNeeded(
        t,
        macroStride,
        len,
        baseWx,
        baseWz,
        stepM,
        isRow,
        allSpines,
        macroCache,
      );
    }
    const lastIdx = len - 1;
    if (lastIdx % macroStride !== 0) {
      this.evalMacroKnotIfNeeded(
        lastIdx,
        macroStride,
        len,
        baseWx,
        baseWz,
        stepM,
        isRow,
        allSpines,
        macroCache,
      );
    }

    // ── Pass 2B: Loop-inverted disc-clamped exact Corridor Kernels ──
    const posD = this.stripPosD;
    const posW = this.stripPosW;
    const negD = this.stripNegD;
    const negW = this.stripNegW;
    const chasmD = this.stripChasmD;
    const chasmW = this.stripChasmW;
    const terraceD = this.stripTerraceD;
    const maxChasmDepth = this.stripMaxChasmDepth;

    for (let t = 0; t < len; t++) {
      posD[t] = 0;
      posW[t] = 0;
      negD[t] = 0;
      negW[t] = 0;
      chasmD[t] = 0;
      chasmW[t] = 0;
      terraceD[t] = 0;
      maxChasmDepth[t] = 0;
    }

    const corrSpines = macroCache.stripCorridorSpines;
    const corrClear = macroCache.stripCorridorClear;
    const corrLand = macroCache.stripCorridorLandscape;
    const sideDArr = this.stripSideD;
    const sideAmpArr = this.stripSideAmp;
    const rimDArr = this.stripRimD;
    const rimAmpArr = this.stripRimAmp;

    for (let i = 0; i < corrSpines.length; i++) {
      const sp = corrSpines[i]!;
      const clearEntry = corrClear[i];
      const landscape = corrLand[i]!;

      for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
        const side = sideIdx === 0 ? sp.corridorLeft! : sp.corridorRight!;
        const sMinC = isRow ? side.boundsMinZ : side.boundsMinX;
        const sMaxC = isRow ? side.boundsMaxZ : side.boundsMaxX;
        if (constCoord < sMinC || constCoord > sMaxC) continue;
        const sMinV = isRow ? side.boundsMinX : side.boundsMinZ;
        const sMaxV = isRow ? side.boundsMaxX : side.boundsMaxZ;
        let bStart = Math.floor((sMinV - baseVar) * invStep);
        let bEnd = Math.ceil((sMaxV - baseVar) * invStep);
        if (bStart < 0) bStart = 0;
        if (bEnd >= len) bEnd = len - 1;
        if (bStart > bEnd) continue;

        const clearArr = sideIdx === 0 ? clearEntry?.left : clearEntry?.right;
        const count = side.count;
        const varArr = isRow ? side.posX : side.posZ;
        const constArr = isRow ? side.posZ : side.posX;
        const invRSqs = side.invRadiusSq;
        const radii = side.radius;
        const kWeights = side.kernelWeight;
        const amps = side.ampMag;

        let dirtyMin = len;
        let dirtyMax = -1;
        for (let t = bStart; t <= bEnd; t++) {
          sideDArr[t] = 0;
          sideAmpArr[t] = 0;
          rimDArr[t] = 0;
          rimAmpArr[t] = 0;
        }

        for (let k = 0; k < count; k++) {
          const cScale = clearArr ? clearArr[k]! : 1;
          const kw = kWeights[k]!;
          if (cScale <= 0 || kw <= 0) continue;
          const dc = constCoord - constArr[k]!;
          const dcSq = dc * dc;
          const invR2 = invRSqs[k]!;
          if (dcSq * invR2 >= 1) continue;

          const r = radii[k]!;
          const remSq = r * r - dcSq;
          if (remSq <= 0) continue;
          const halfV = Math.sqrt(remSq);
          const kv = varArr[k]!;
          let t0 = Math.ceil((kv - halfV - baseVar) * invStep);
          let t1 = Math.floor((kv + halfV - baseVar) * invStep);
          if (t0 < bStart) t0 = bStart;
          if (t1 > bEnd) t1 = bEnd;
          if (t0 > t1) continue;

          if (t0 < dirtyMin) dirtyMin = t0;
          if (t1 > dirtyMax) dirtyMax = t1;

          const kwScale = kw * cScale;
          const a = amps[k]!;
          if (a >= 0) {
            for (let t = t0; t <= t1; t++) {
              if (isFull[t] !== 0) continue;
              const dv = baseVar + t * stepM - kv;
              const q = (dv * dv + dcSq) * invR2;
              if (q >= 1) continue;
              const u = 1 - q;
              const kern = kwScale * (u * u * u);
              sideDArr[t] = sideDArr[t]! + kern;
              sideAmpArr[t] = sideAmpArr[t]! + kern * a;
            }
          } else {
            const negA = -a;
            for (let t = t0; t <= t1; t++) {
              if (isFull[t] !== 0) continue;
              const dv = baseVar + t * stepM - kv;
              const q = (dv * dv + dcSq) * invR2;
              if (q >= 1) continue;
              const u = 1 - q;
              const kern = kwScale * (u * u * u);
              rimDArr[t] = rimDArr[t]! + kern;
              rimAmpArr[t] = rimAmpArr[t]! + kern * negA;
            }
          }
        }

        if (dirtyMin <= dirtyMax) {
          const spec = sideIdx === 0 ? landscape.left : landscape.right;
          const isChasm = spec.archetype === 'chasm';
          const isTerraced = spec.archetype === 'terracedCliffs';
          const chasmDepth = spec.archetype === 'chasm' ? spec.chasmWipeoutDepth : 0;
          const modStride = stepM <= 1.0 ? 4 : stepM <= 4.0 ? 2 : 1;
          const sModArr = this.stripSideModKnot;
          const rModArr = this.stripRimModKnot;
          if (modStride > 1) {
            const kFirst = dirtyMin - (dirtyMin % modStride);
            for (let k = kFirst; k <= dirtyMax + modStride; k += modStride) {
              const kt = k < len ? k : lastIdx;
              const wx = isRow ? baseWx + kt * stepM : baseWx;
              const wz = isRow ? baseWz : baseWz + kt * stepM;
              const absX = wx + ox;
              const absZ = wz + oz;
              const lo = kt - modStride + 1 > dirtyMin ? kt - modStride + 1 : dirtyMin;
              const hi = kt + modStride - 1 < dirtyMax ? kt + modStride - 1 : dirtyMax;
              let needSide = false;
              let needRim = false;
              for (let u = lo; u <= hi; u++) {
                if (sideDArr[u]! > 1e-7) needSide = true;
                if (rimDArr[u]! > 1e-7) needRim = true;
                if (needSide && needRim) break;
              }
              if (needSide) {
                sModArr[kt] = _evaluateSideModulation(spec, absX, absZ);
              }
              if (needRim) {
                rModArr[kt] = _evaluateRimModulation(spec, absX, absZ);
              }
              if (kt === lastIdx) break;
            }
          }

          for (let t = dirtyMin; t <= dirtyMax; t++) {
            const sd = sideDArr[t]!;
            const rd = rimDArr[t]!;
            if (sd <= 1e-7 && rd <= 1e-7) continue;
            let mod = 0;
            let rimMod = 0;
            if (modStride === 1) {
              const absX = (isRow ? baseWx + t * stepM : baseWx) + ox;
              const absZ = (isRow ? baseWz : baseWz + t * stepM) + oz;
              if (sd > 1e-7) mod = _evaluateSideModulation(spec, absX, absZ);
              if (rd > 1e-7) rimMod = _evaluateRimModulation(spec, absX, absZ);
            } else {
              const k0 = t - (t % modStride);
              const k1 = k0 + modStride < len ? k0 + modStride : lastIdx;
              const span = k1 - k0;
              const frac = span > 0 ? (t - k0) / span : 0;
              if (sd > 1e-7) {
                mod = frac === 0 ? sModArr[k0]! : _lerp(sModArr[k0]!, sModArr[k1]!, frac);
              }
              if (rd > 1e-7) {
                rimMod = frac === 0 ? rModArr[k0]! : _lerp(rModArr[k0]!, rModArr[k1]!, frac);
              }
            }
            if (sd > 1e-7) {
              const signedW = sideAmpArr[t]! * mod;
              if (signedW >= 0) {
                posD[t] = posD[t]! + sd;
                posW[t] = posW[t]! + signedW;
              } else {
                negD[t] = negD[t]! + sd;
                negW[t] = negW[t]! + signedW;
              }
              if (isChasm) {
                chasmD[t] = chasmD[t]! + sd;
                chasmW[t] = chasmW[t]! + signedW;
                if (chasmDepth > maxChasmDepth[t]!) {
                  maxChasmDepth[t] = chasmDepth;
                }
              } else if (isTerraced) {
                terraceD[t] = terraceD[t]! + sd;
              }
            }
            if (rd > 1e-7) {
              posD[t] = posD[t]! + rd;
              posW[t] = posW[t]! + rimAmpArr[t]! * rimMod;
            }
          }
        }
      }
    }

    const bgStride = stepM <= 1.0 ? 4 : 2;
    const alpineArr = this.stripAlpineNoise;
    const outerRimArr = this.stripOuterRimNoise;
    for (let k = 0; k < len; k += bgStride) {
      this.evalBgNoiseKnot(k, bgStride, len, macroStride, lastIdx, baseWx, baseWz, ox, oz, stepM, isRow);
    }
    if (lastIdx % bgStride !== 0) {
      this.evalBgNoiseKnot(lastIdx, bgStride, len, macroStride, lastIdx, baseWx, baseWz, ox, oz, stepM, isRow);
    }

    // ── Final Assembly into TerrainGridSampleOut ──
    const spineStageIdx = macroCache.spineStageIdx;
    const crevasseSpines = macroCache.stripCrevasseSpines;
    const hasCrevasse = crevasseSpines.length > 0;
    // Clear unused scratch reference hints (kValid/kSumW/kSecond/kSecondDSq are updated in evalMacroKnotIfNeeded)
    void kValid;
    void kSumW;
    void kSecond;
    void kSecondDSq;

    for (let t = 0; t < len; t++) {
      const idx3 = t * 3;
      out.normals[idx3] = 0;
      out.normals[idx3 + 1] = 1;
      out.normals[idx3 + 2] = 0;

      if (isFull[t] !== 0) {
        const domSp = domSpineArr[t]!;
        let heightY = finalPisteHArr[t]!;
        const macroY = domSpineYArr[t]!;
        let matMask = materialMaskArr[t]!;
        let inCutoutChasm = domInCutoutChasmArr[t]! !== 0;
        let crevasseIceW = 0;
        let crevasseWallMask = 0;
        if (hasCrevasse) {
          const wx = isRow ? baseWx + t * stepM : baseWx;
          const wz = isRow ? baseWz : baseWz + t * stepM;
          if (this.applyCrevasseAtPoint(wx, wz, heightY, crevasseSpines, domSp.id, totalPisteWArr[t]!)) {
            const c = this.crevasseAccum;
            heightY = c.heightY;
            matMask *= c.surfacePisteMask;
            inCutoutChasm = inCutoutChasm || c.inChasmZone;
            crevasseIceW = c.crevasseIceWeight;
            crevasseWallMask = c.wallMask;
          }
        }
        const pw = _computeEffectivePisteWeight(totalPisteWArr[t]!, matMask);
        const onPiste = pw >= 0.5;

        out.heights[t] = heightY + oy - blockOriginY;
        out.macroY[t] = macroY + oy - blockOriginY;
        out.pisteWeight[t] = pw;
        let surfType = domSp.evaluatePisteSurfaceWithWidths
          ? domSp.evaluatePisteSurfaceWithWidths(
              domSArr[t]!,
              domSignedXArr[t]!,
              domHalfWArr[t]!,
              domDivHalfWArr[t]!,
            )
          : domSp.evaluatePisteSurface(domSArr[t]!, domSignedXArr[t]!);
        if (crevasseWallMask > 0.5) surfType = 'ice';
        _writeGridTexelSurfaceWeights(pw, surfType, out, t, crevasseIceW, pistePowderWArr[t]!);
        out.dividerMask[t] = _clamp(domDivMaskArr[t]! * pw, 0, 1);

        const idx2 = t * 2;
        const fx = domFwdXArr[t]!;
        const fz = domFwdZArr[t]!;
        const fLenSq = fx * fx + fz * fz;
        if (fLenSq > 1e-12) {
          const invF = 1 / Math.sqrt(fLenSq);
          out.flowXZ[idx2] = fx * invF;
          out.flowXZ[idx2 + 1] = fz * invF;
        } else {
          out.flowXZ[idx2] = 0;
          out.flowXZ[idx2 + 1] = -1;
        }

        out.offPisteDist[t] = Math.max(0, Math.abs(domSignedXArr[t]!) - domHalfWArr[t]!);
        const primIdx = domStageIdxArr[t]!;
        out.primaryStageIdx[t] = primIdx;
        out.secondaryStageIdx[t] = primIdx;
        out.secondaryStageWeightU8[t] = 0;

        out.flags[t] = _packTerrainColumnFlags(
          onPiste,
          domInDivArr[t]! !== 0,
          inCutoutChasm,
        );
        continue;
      }

      const k0 = t - (t % macroStride);
      const k1 = k0 + macroStride < len ? k0 + macroStride : lastIdx;
      const span = k1 - k0;
      const frac = span > 0 ? (t - k0) / span : 0;

      const macroY = frac === 0 ? kMacroY[k0]! : _lerp(kMacroY[k0]!, kMacroY[k1]!, frac);
      const minEdgeDist = frac === 0 ? kMinEdge[k0]! : _lerp(kMinEdge[k0]!, kMinEdge[k1]!, frac);
      const dhAccX = frac === 0 ? kDhX[k0]! : _lerp(kDhX[k0]!, kDhX[k1]!, frac);
      const dhAccZ = frac === 0 ? kDhZ[k0]! : _lerp(kDhZ[k0]!, kDhZ[k1]!, frac);
      const kNear = frac < 0.5 ? k0 : k1;

      const td = posD[t]! + negD[t]!;
      const denom = _computeCorridorSmoothDenom(td);
      let corridorDH = td > 1e-7 ? (posW[t]! + negW[t]!) / denom : 0;
      const terD = terraceD[t]!;
      if (terD > 1e-7 && corridorDH > 0) {
        const absX = (isRow ? baseWx + t * stepM : baseWx) + ox;
        const absZ = (isRow ? baseWz : baseWz + t * stepM) + oz;
        corridorDH = _applyTerraceShaping(corridorDH, terD, denom, absX, absZ);
      }
      const reliefOffMask = _clamp(oneMinusRelArr[t]!, 0, 1);
      const reliefFade = reliefOffMask * reliefOffMask;
      const chD = chasmD[t]!;
      const chRelief = chD > 1e-7 ? (chasmW[t]! / denom) * reliefFade : 0;

      const b0 = t - (t % bgStride);
      const b1 = b0 + bgStride < len ? b0 + bgStride : lastIdx;
      const bSpan = b1 - b0;
      const bFrac = bSpan > 0 ? (t - b0) / bSpan : 0;
      const alpineUndulation =
        bFrac === 0 ? alpineArr[b0]! : _lerp(alpineArr[b0]!, alpineArr[b1]!, bFrac);
      const outerRim =
        minEdgeDist <= _OUTER_RIM_START_M
          ? 0
          : bFrac === 0
            ? outerRimArr[b0]!
            : _lerp(outerRimArr[b0]!, outerRimArr[b1]!, bFrac);
      const offPisteRelief = (corridorDH + alpineUndulation + outerRim) * reliefFade;

      const totalPisteW = totalPisteWArr[t]!;
      const pisteTargetH = hasPisteArr[t] !== 0 ? finalPisteHArr[t]! : macroY;
      const heightBlendW = _computePisteHeightBlendW(totalPisteW);
      let heightY = _lerp(macroY, pisteTargetH, heightBlendW) + offPisteRelief;

      const domSp = domSpineArr[t] ?? null;
      let matMask = materialMaskArr[t]!;
      let crevasseInChasm = false;
      let crevasseIceW = 0;
      let crevasseWallMask = 0;
      if (hasCrevasse) {
        const wx = isRow ? baseWx + t * stepM : baseWx;
        const wz = isRow ? baseWz : baseWz + t * stepM;
        if (this.applyCrevasseAtPoint(wx, wz, heightY, crevasseSpines, domSp ? domSp.id : -1, totalPisteW)) {
          const c = this.crevasseAccum;
          heightY = c.heightY;
          matMask *= c.surfacePisteMask;
          crevasseInChasm = c.inChasmZone;
          crevasseIceW = c.crevasseIceWeight;
          crevasseWallMask = c.wallMask;
        }
      }

      out.heights[t] = heightY + oy - blockOriginY;
      out.macroY[t] = macroY + oy - blockOriginY;

      const cIdx = kClosest[kNear]!;
      const closestSp = cIdx >= 0 ? allSpines[cIdx]! : allSpines[0]!;
      const nearestSpine = domSp ?? closestSp;
      let offPisteDist: number;
      let fallbackFwdX = 0;
      let fallbackFwdZ = -1;

      if (domSp !== null) {
        offPisteDist = Math.max(0, Math.abs(domSignedXArr[t]!) - domHalfWArr[t]!);
        fallbackFwdX = domFwdXArr[t]!;
        fallbackFwdZ = domFwdZArr[t]!;
      } else {
        offPisteDist = minEdgeDist < 1e6 ? minEdgeDist : 100;
      }

      const pw = _computeEffectivePisteWeight(heightBlendW, matMask);
      out.pisteWeight[t] = pw;
      const onPiste = pw >= 0.5;
      let divMask = 0;
      let inDiv = false;
      if (totalPisteW > 0 && domSp !== null) {
        let surfType = domSp.evaluatePisteSurfaceWithWidths
          ? domSp.evaluatePisteSurfaceWithWidths(
              domSArr[t]!,
              domSignedXArr[t]!,
              domHalfWArr[t]!,
              domDivHalfWArr[t]!,
            )
          : domSp.evaluatePisteSurface(domSArr[t]!, domSignedXArr[t]!);
        if (crevasseWallMask > 0.5) surfType = 'ice';
        _writeGridTexelSurfaceWeights(pw, surfType, out, t, crevasseIceW, pistePowderWArr[t]!);
        inDiv = domInDivArr[t] !== 0;
        divMask = domDivMaskArr[t]!;
      } else {
        _writeGridTexelSurfaceWeights(pw, 'powder', out, t, crevasseIceW, 0);
      }
      out.dividerMask[t] = _clamp(divMask * pw, 0, 1);

      const idx2 = t * 2;
      const dLenSq = dhAccX * dhAccX + dhAccZ * dhAccZ;
      if (dLenSq > 1e-12) {
        const invD = 1 / Math.sqrt(dLenSq);
        out.flowXZ[idx2] = dhAccX * invD;
        out.flowXZ[idx2 + 1] = dhAccZ * invD;
      } else {
        const fLenSq = fallbackFwdX * fallbackFwdX + fallbackFwdZ * fallbackFwdZ;
        if (fLenSq > 1e-12) {
          const invF = 1 / Math.sqrt(fLenSq);
          out.flowXZ[idx2] = fallbackFwdX * invF;
          out.flowXZ[idx2 + 1] = fallbackFwdZ * invF;
        } else {
          out.flowXZ[idx2] = 0;
          out.flowXZ[idx2 + 1] = -1;
        }
      }

      out.offPisteDist[t] = offPisteDist;

      const primIdx =
        domSp !== null
          ? domStageIdxArr[t]!
          : cIdx >= 0
            ? spineStageIdx[cIdx]!
            : this.internStageId(nearestSpine.stageId);
      const secIdx = kSecStage[kNear]!;
      const secW = secIdx >= 0 && secIdx !== primIdx ? kSecW[kNear]! : 0;
      out.primaryStageIdx[t] = primIdx;
      out.secondaryStageIdx[t] = secW > 0 ? secIdx : primIdx;
      out.secondaryStageWeightU8[t] = (secW * 255 + 0.5) | 0;

      const corridorChasm = _isCorridorChasmZone(onPiste, chD, maxChasmDepth[t]!, chRelief);
      const cutoutChasm = (totalPisteW > 0 && domInCutoutChasmArr[t]! !== 0) || crevasseInChasm;
      const inChasmZone = corridorChasm || cutoutChasm;
      out.flags[t] = _packTerrainColumnFlags(onPiste, inDiv, inChasmZone);
    }
    for (let t = 0; t < len; t++) {
      domSpineArr[t] = null;
    }
  }

  private applyCrevasseAtPoint(
    wx: number,
    wz: number,
    baseHeightY: number,
    crevasseSpines: readonly SpineView[],
    domSpineId: number,
    totalPisteW: number,
  ): boolean {
    const scratch = this.crevasseScratch;
    const acc = this.crevasseAccum;
    let hitAny = false;
    let curH = baseHeightY;

    for (let i = 0; i < crevasseSpines.length; i++) {
      const sp = crevasseSpines[i]!;
      const cc = sp.crevasseCutout;
      if (cc === undefined) continue;
      const foreignPisteW = domSpineId >= 0 && domSpineId !== sp.id ? totalPisteW : 0;
      if (!_evaluateCrevasseCutout(cc, wx, wz, curH, foreignPisteW, scratch)) continue;
      if (!hitAny) {
        hitAny = true;
        acc.heightY = scratch.heightY;
        acc.wallMask = scratch.wallMask;
        acc.surfacePisteMask = scratch.surfacePisteMask;
        acc.crevasseIceWeight = scratch.crevasseIceWeight;
        acc.inChasmZone = scratch.inChasmZone;
        acc.chasmWipeoutDepth = scratch.chasmWipeoutDepth;
      } else {
        if (scratch.heightY < acc.heightY) acc.heightY = scratch.heightY;
        if (scratch.wallMask > acc.wallMask) acc.wallMask = scratch.wallMask;
        if (scratch.surfacePisteMask < acc.surfacePisteMask) {
          acc.surfacePisteMask = scratch.surfacePisteMask;
        }
        if (scratch.crevasseIceWeight > acc.crevasseIceWeight) {
          acc.crevasseIceWeight = scratch.crevasseIceWeight;
        }
        if (scratch.inChasmZone) acc.inChasmZone = true;
        if (scratch.chasmWipeoutDepth > acc.chasmWipeoutDepth) {
          acc.chasmWipeoutDepth = scratch.chasmWipeoutDepth;
        }
      }
      curH = acc.heightY;
    }

    return hitAny;
  }

  private buildStripNearNodes(
    constCoord: number,
    isRow: boolean,
    macroCache: TerrainMacroCache,
  ): void {
    const nearSpines = macroCache.stripNearSpines;
    const nearIdxList = macroCache.stripNearSpineIdx;
    const nearClear = macroCache.stripNearDownClear;
    const spCount = nearSpines.length;

    if (this.stripNearSpStart.length < spCount) {
      const cap = Math.max(64, spCount * 2);
      this.stripNearSpStart = new Int32Array(cap);
      this.stripNearSpEnd = new Int32Array(cap);
      this.stripNearSpGlobalIdx = new Int32Array(cap);
      this.stripNearSpMinVar = new Float64Array(cap);
      this.stripNearSpMaxVar = new Float64Array(cap);
    }

    let maxNodes = 0;
    for (let i = 0; i < spCount; i++) {
      const mn = nearSpines[i]!.macroNodes!;
      maxNodes +=
        mn.count +
        (mn.useUpstreamExt ? mn.upExtCount : 0) +
        (mn.useDownstreamExt ? mn.downExtCount : 0);
    }
    if (this.stripNearNodeCap < maxNodes) {
      const cap = Math.max(1024, maxNodes * 2);
      this.stripNearNodeCap = cap;
      this.stripNearNodeVar = new Float64Array(cap);
      this.stripNearNodeY = new Float64Array(cap);
      this.stripNearNodeConstSq = new Float64Array(cap);
      this.stripNearNodeHw = new Float32Array(cap);
      this.stripNearNodeScale = new Float32Array(cap);
      this.stripNearNodeFwdX = new Float32Array(cap);
      this.stripNearNodeFwdZ = new Float32Array(cap);
      this.stripNearNodeIsDown = new Uint8Array(cap);
    }

    const nVar = this.stripNearNodeVar;
    const nY = this.stripNearNodeY;
    const nCSq = this.stripNearNodeConstSq;
    const nHw = this.stripNearNodeHw;
    const nSc = this.stripNearNodeScale;
    const nFx = this.stripNearNodeFwdX;
    const nFz = this.stripNearNodeFwdZ;
    const nDown = this.stripNearNodeIsDown;
    const spStart = this.stripNearSpStart;
    const spEnd = this.stripNearSpEnd;
    const spGIdx = this.stripNearSpGlobalIdx;
    const spMinVar = this.stripNearSpMinVar;
    const spMaxVar = this.stripNearSpMaxVar;

    let ptr = 0;
    let outSp = 0;

    for (let i = 0; i < spCount; i++) {
      const sp = nearSpines[i]!;
      const mn = sp.macroNodes!;
      const start = ptr;
      this.stripBuildVMin = Infinity;
      this.stripBuildVMax = -Infinity;

      const bMinC = isRow ? sp.boundsMinZ : sp.boundsMinX;
      const bMaxC = isRow ? sp.boundsMaxZ : sp.boundsMaxX;
      if (constCoord >= bMinC - _MACRO_WIN_OUT_M && constCoord <= bMaxC + _MACRO_WIN_OUT_M) {
        const cnt = mn.count;
        const varArr = isRow ? mn.posX : mn.posZ;
        const constArr = isRow ? mn.posZ : mn.posX;
        const ys = mn.posY;
        const hws = mn.halfWidth;
        const fxs = mn.fwdX;
        const fzs = mn.fwdZ;
        let vMin = this.stripBuildVMin;
        let vMax = this.stripBuildVMax;
        for (let j = 0; j < cnt; j++) {
          const dc = constCoord - constArr[j]!;
          const dcSq = dc * dc;
          if (dcSq >= _MACRO_WIN_OUT_SQ) continue;
          const v = varArr[j]!;
          if (v < vMin) vMin = v;
          if (v > vMax) vMax = v;
          nVar[ptr] = v;
          nY[ptr] = ys[j]!;
          nCSq[ptr] = dcSq;
          nHw[ptr] = hws[j]!;
          nSc[ptr] = 1;
          nFx[ptr] = fxs[j]!;
          nFz[ptr] = fzs[j]!;
          nDown[ptr] = 0;
          ptr++;
        }
        this.stripBuildVMin = vMin;
        this.stripBuildVMax = vMax;
      }

      if (mn.useUpstreamExt) {
        ptr = this.appendStripExtNodes(
          constCoord, isRow ? mn.upBoundsMinZ : mn.upBoundsMinX, isRow ? mn.upBoundsMaxZ : mn.upBoundsMaxX,
          mn.upExtCount, isRow ? mn.upExtX : mn.upExtZ, isRow ? mn.upExtZ : mn.upExtX,
          mn.upExtY, mn.upExtHalfWidth, mn.upExtFwdX, mn.upExtFwdZ, null, 0, ptr,
        );
      }

      if (mn.useDownstreamExt) {
        ptr = this.appendStripExtNodes(
          constCoord, isRow ? mn.downBoundsMinZ : mn.downBoundsMinX, isRow ? mn.downBoundsMaxZ : mn.downBoundsMaxX,
          mn.downExtCount, isRow ? mn.downExtX : mn.downExtZ, isRow ? mn.downExtZ : mn.downExtX,
          mn.downExtY, mn.downExtHalfWidth, mn.downExtFwdX, mn.downExtFwdZ, nearClear[i] ?? null, 1, ptr,
        );
      }

      if (ptr > start) {
        spStart[outSp] = start;
        spEnd[outSp] = ptr;
        spGIdx[outSp] = nearIdxList[i]!;
        spMinVar[outSp] = this.stripBuildVMin;
        spMaxVar[outSp] = this.stripBuildVMax;
        outSp++;
      }
    }

    this.stripNearSpCount = outSp;
  }

  private appendStripExtNodes(
    constCoord: number,
    bMinC: number,
    bMaxC: number,
    cnt: number,
    varArr: Float64Array,
    constArr: Float64Array,
    ys: Float64Array,
    hw: number,
    fx: number,
    fz: number,
    clearArr: Float32Array | null,
    isDown: number,
    ptr: number,
  ): number {
    if (constCoord < bMinC - _MACRO_WIN_OUT_M || constCoord > bMaxC + _MACRO_WIN_OUT_M) {
      return ptr;
    }
    const nVar = this.stripNearNodeVar;
    const nY = this.stripNearNodeY;
    const nCSq = this.stripNearNodeConstSq;
    const nHw = this.stripNearNodeHw;
    const nSc = this.stripNearNodeScale;
    const nFx = this.stripNearNodeFwdX;
    const nFz = this.stripNearNodeFwdZ;
    const nDown = this.stripNearNodeIsDown;
    let vMin = this.stripBuildVMin;
    let vMax = this.stripBuildVMax;
    for (let j = 0; j < cnt; j++) {
      const sc = clearArr !== null ? clearArr[j]! : 1;
      if (sc <= 0) continue;
      const dc = constCoord - constArr[j]!;
      const dcSq = dc * dc;
      if (dcSq >= _MACRO_WIN_OUT_SQ) continue;
      const v = varArr[j]!;
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
      nVar[ptr] = v;
      nY[ptr] = ys[j]!;
      nCSq[ptr] = dcSq;
      nHw[ptr] = hw;
      nSc[ptr] = sc;
      nFx[ptr] = fx;
      nFz[ptr] = fz;
      nDown[ptr] = isDown;
      ptr++;
    }
    this.stripBuildVMin = vMin;
    this.stripBuildVMax = vMax;
    return ptr;
  }

  private evalStripNearMacroAtPoint(varCoord: number, macroCache: TerrainMacroCache): void {
    let sumW = 0;
    let weightedMacroY = 0;
    let downhillAccX = 0;
    let downhillAccZ = 0;
    let minNodeDistSq = Infinity;
    let minEdgeDist = Infinity;
    let closestSpineIdx = -1;
    let closestSpineDistSq = Infinity;
    let secondClosestSpineIdx = -1;
    let secondClosestDistSq = Infinity;
    let touchedStages = 0;

    const nVar = this.stripNearNodeVar;
    const nY = this.stripNearNodeY;
    const nCSq = this.stripNearNodeConstSq;
    const nHw = this.stripNearNodeHw;
    const nSc = this.stripNearNodeScale;
    const nFx = this.stripNearNodeFwdX;
    const nFz = this.stripNearNodeFwdZ;
    const nDown = this.stripNearNodeIsDown;
    const spStart = this.stripNearSpStart;
    const spEnd = this.stripNearSpEnd;
    const spGIdx = this.stripNearSpGlobalIdx;
    const spMinVar = this.stripNearSpMinVar;
    const spMaxVar = this.stripNearSpMaxVar;
    const spCount = this.stripNearSpCount;
    const stageIdxArr = macroCache.spineStageIdx;

    for (let i = 0; i < spCount; i++) {
      if (varCoord < spMinVar[i]! - _MACRO_WIN_OUT_M || varCoord > spMaxVar[i]! + _MACRO_WIN_OUT_M) {
        continue;
      }
      const start = spStart[i]!;
      const end = spEnd[i]!;
      let spineBlendW = 0;
      let spineLocalW = 0;
      let spineLocalY = 0;
      let spineDhX = 0;
      let spineDhZ = 0;
      let spineMinRSq = Infinity;

      for (let j = start; j < end; j++) {
        const dv = varCoord - nVar[j]!;
        const rSq = dv * dv + nCSq[j]!;
        if (rSq < spineMinRSq) spineMinRSq = rSq;
        if (rSq >= _MACRO_WIN_OUT_SQ) continue;
        const r = Math.sqrt(rSq);
        const rawEdge = r - nHw[j]!;
        if (rawEdge < minEdgeDist) minEdgeDist = rawEdge > 0 ? rawEdge : 0;
        let win = 1;
        if (r > _MACRO_WIN_IN_M) {
          const u = (r - _MACRO_WIN_IN_M) * (1 / (_MACRO_WIN_OUT_M - _MACRO_WIN_IN_M));
          win = 1 - u * u * u * (u * (u * 6 - 15) + 10);
        }
        let wBlend: number;
        let wLocal: number;
        if (nDown[j] === 0) {
          const smoothEdge =
            rawEdge >= 16
              ? rawEdge + 1 / rawEdge
              : 0.5 * (rawEdge + Math.sqrt(rawEdge * rawEdge + _MACRO_EDGE_SMOOTH_SQ));
          const seSq = smoothEdge * smoothEdge;
          wBlend = win / (seSq + _MACRO_R0_SQ);
          wLocal = wBlend / (seSq + _MACRO_LOCAL_R0_SQ);
        } else {
          const invD2 = 1 / (rSq + _MACRO_DOWN_EXT_R0_SQ);
          wBlend = win * nSc[j]! * invD2;
          wLocal = wBlend * invD2;
        }
        spineBlendW += wBlend;
        spineLocalW += wLocal;
        spineLocalY += wLocal * nY[j]!;
        spineDhX += wLocal * nFx[j]!;
        spineDhZ += wLocal * nFz[j]!;
      }

      const gIdx = spGIdx[i]!;
      if (spineBlendW > 0 && spineLocalW > 1e-24) {
        const scale = spineBlendW / spineLocalW;
        sumW += spineBlendW;
        weightedMacroY += spineLocalY * scale;
        downhillAccX += spineDhX * scale;
        downhillAccZ += spineDhZ * scale;
        touchedStages = macroCache.accumulateStageWeight(
          stageIdxArr[gIdx]!,
          spineBlendW,
          touchedStages,
        );
      }

      if (spineMinRSq < minNodeDistSq) minNodeDistSq = spineMinRSq;
      if (spineMinRSq < closestSpineDistSq) {
        secondClosestSpineIdx = closestSpineIdx;
        secondClosestDistSq = closestSpineDistSq;
        closestSpineIdx = gIdx;
        closestSpineDistSq = spineMinRSq;
      } else if (spineMinRSq < secondClosestDistSq) {
        secondClosestSpineIdx = gIdx;
        secondClosestDistSq = spineMinRSq;
      }
    }

    macroCache.writeNearMacroOut(
      sumW, weightedMacroY, downhillAccX, 0, downhillAccZ,
      minNodeDistSq, minEdgeDist, closestSpineIdx, closestSpineDistSq,
      secondClosestSpineIdx, secondClosestDistSq, null, null, touchedStages,
    );
  }

  private evalMacroKnotIfNeeded(
    t: number,
    stride: number,
    len: number,
    baseWx: number,
    baseWz: number,
    stepM: number,
    isRow: boolean,
    allSpines: readonly SpineView[],
    macroCache: TerrainMacroCache,
  ): void {
    const isFull = this.stripIsFullPiste;
    const lo = t - stride + 1 > 0 ? t - stride + 1 : 0;
    const hi = t + stride - 1 < len ? t + stride - 1 : len - 1;
    let needKnot = false;
    for (let u = lo; u <= hi; u++) {
      if (isFull[u] === 0) {
        needKnot = true;
        break;
      }
    }
    if (!needKnot) {
      this.stripKnotValid[t] = 0;
      return;
    }

    const wx = isRow ? baseWx + t * stepM : baseWx;
    const wz = isRow ? baseWz : baseWz + t * stepM;
    const mOut = macroCache.macroOut;
    this.evalStripNearMacroAtPoint(isRow ? wx : wz, macroCache);
    if (mOut.minNodeDistSq > _MACRO_FAR_BLEND_START_SQ || mOut.sumW <= 1e-12) {
      macroCache.evalFarMacroFromCache(wx, wz, allSpines, true, true);
    }

    this.stripKnotValid[t] = 1;
    this.stripKnotMacroY[t] = mOut.macroY;
    this.stripKnotMinEdge[t] = mOut.minEdgeDist;
    const dhLenSq =
      mOut.downhillAccX * mOut.downhillAccX + mOut.downhillAccZ * mOut.downhillAccZ;
    if (dhLenSq > 1e-12) {
      const invDh = 1 / Math.sqrt(dhLenSq);
      this.stripKnotDhX[t] = mOut.downhillAccX * invDh;
      this.stripKnotDhZ[t] = mOut.downhillAccZ * invDh;
    } else {
      this.stripKnotDhX[t] = 0;
      this.stripKnotDhZ[t] = 0;
    }
    this.stripKnotSumW[t] = mOut.sumW;
    this.stripKnotClosestIdx[t] = mOut.closestSpineIdx;
    this.stripKnotSecondIdx[t] = mOut.secondClosestSpineIdx;
    this.stripKnotSecondDistSq[t] = mOut.secondClosestDistSq;

    const primIdx = mOut.closestSpineIdx >= 0 ? macroCache.spineStageIdx[mOut.closestSpineIdx]! : 0;
    const sec = macroCache.resolveAndClearSecondaryStage(primIdx, mOut.sumW);
    this.stripKnotSecStageIdx[t] = sec.stageIdx;
    this.stripKnotSecStageW[t] = sec.weight;
  }

  private evalBgNoiseKnot(
    k: number,
    bgStride: number,
    len: number,
    macroStride: number,
    lastIdx: number,
    baseWx: number,
    baseWz: number,
    ox: number,
    oz: number,
    stepM: number,
    isRow: boolean,
  ): void {
    const isFull = this.stripIsFullPiste;
    const lo = k - bgStride + 1 > 0 ? k - bgStride + 1 : 0;
    const hi = k + bgStride - 1 < len ? k + bgStride - 1 : len - 1;
    let need = false;
    for (let u = lo; u <= hi; u++) {
      if (isFull[u] === 0) {
        need = true;
        break;
      }
    }
    if (!need) {
      this.stripAlpineNoise[k] = 0;
      this.stripOuterRimNoise[k] = 0;
      return;
    }
    const wx = isRow ? baseWx + k * stepM : baseWx;
    const wz = isRow ? baseWz : baseWz + k * stepM;
    const absX = wx + ox;
    const absZ = wz + oz;
    this.stripAlpineNoise[k] = _evaluateAlpineUndulation(absX, absZ);

    const m0 = k - (k % macroStride);
    const m1 = m0 + macroStride < len ? m0 + macroStride : lastIdx;
    const mSpan = m1 - m0;
    const mFrac = mSpan > 0 ? (k - m0) / mSpan : 0;
    const kMinEdge = this.stripKnotMinEdge;
    const edgeDist = mFrac === 0 ? kMinEdge[m0]! : _lerp(kMinEdge[m0]!, kMinEdge[m1]!, mFrac);
    this.stripOuterRimNoise[k] = _evaluateOuterValleyRim(edgeDist, absX, absZ);
  }
}
