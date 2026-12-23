import { clamp, lerp, smootherstep } from '../core/math';
import type { LandscapeProfile } from '../content/types';
import { createSpineFrameOut, type SpineFrameOut, type SpineView } from './contracts';
import type { SpineClearanceEntry, TerrainClearanceCache } from './terrainClearanceCache';
import {
  MACRO_DOWN_EXT_R0_SQ,
  MACRO_EDGE_SMOOTH_SQ,
  MACRO_FAR_BLEND_END_M,
  MACRO_FAR_BLEND_START_M,
  MACRO_FAR_R0_SQ,
  MACRO_FAR_WIN_IN_OFFSET_M,
  MACRO_FAR_WIN_OUT_OFFSET_M,
  MACRO_LOCAL_R0_SQ,
  MACRO_R0_SQ,
  MACRO_WIN_IN_M,
  MACRO_WIN_OUT_M,
  MACRO_WIN_OUT_SQ,
  OUTER_RIM_END_M,
  OUTER_RIM_SATURATE_DIST_M,
  PISTE_GRID_AABB_PAD_M,
  resolveLandscape,
} from './terrainFieldMath';
import { MACRO_LEAF_EXTENSION_M, MACRO_NODE_STEP_M } from './trailSpine';

export interface MacroEvalOut {
  macroY: number;
  sumW: number;
  downhillAccX: number;
  downhillAccY: number;
  downhillAccZ: number;
  minNodeDistSq: number;
  minEdgeDist: number;
  closestSpineIdx: number;
  closestSpineDistSq: number;
  secondClosestSpineIdx: number;
  secondClosestDistSq: number;
  closestSpine: SpineView | null;
  secondClosestSpine: SpineView | null;
  touchedStages: number;
}

export interface SecondaryStageResult {
  stageIdx: number;
  weight: number;
}

interface FallbackNearAccum {
  blendW: number;
  localW: number;
  localY: number;
  dhX: number;
  dhY: number;
  dhZ: number;
  minRSq: number;
  minEdgeDist: number;
}

/**
 * Persistent flat TypedArray macro-node cache, per-strip AABB pre-filter caches,
 * and unified Near + Far Macro Sheet evaluators shared by scalar, 2D grid, and
 * 1D strip paths in `MountainField`. Zero hot-loop heap allocations.
 */
// Snapshot imported constants/helpers to module-local consts so Vite SSR
// avoids live ESM getter lookups inside terrain hot loops.
const _clamp = clamp;
const _lerp = lerp;
const _smootherstep = smootherstep;
const _resolveLandscape = resolveLandscape;
const _MACRO_R0_SQ = MACRO_R0_SQ;
const _MACRO_LOCAL_R0_SQ = MACRO_LOCAL_R0_SQ;
const _MACRO_DOWN_EXT_R0_SQ = MACRO_DOWN_EXT_R0_SQ;
const _MACRO_EDGE_SMOOTH_SQ = MACRO_EDGE_SMOOTH_SQ;
const _MACRO_WIN_IN_M = MACRO_WIN_IN_M;
const _MACRO_WIN_OUT_M = MACRO_WIN_OUT_M;
const _MACRO_WIN_OUT_SQ = MACRO_WIN_OUT_SQ;
const _MACRO_FAR_BLEND_START_M = MACRO_FAR_BLEND_START_M;
const _MACRO_FAR_BLEND_END_M = MACRO_FAR_BLEND_END_M;
const _MACRO_FAR_R0_SQ = MACRO_FAR_R0_SQ;
const _MACRO_FAR_WIN_IN_OFFSET_M = MACRO_FAR_WIN_IN_OFFSET_M;
const _MACRO_FAR_WIN_OUT_OFFSET_M = MACRO_FAR_WIN_OUT_OFFSET_M;
const _OUTER_RIM_END_M = OUTER_RIM_END_M;
const _OUTER_RIM_SATURATE_DIST_M = OUTER_RIM_SATURATE_DIST_M;
const _PISTE_GRID_AABB_PAD_M = PISTE_GRID_AABB_PAD_M;
const _MACRO_LEAF_EXTENSION_M = MACRO_LEAF_EXTENSION_M;
const _MACRO_NODE_STEP_M = MACRO_NODE_STEP_M;

export class TerrainMacroCache {
  private readonly internStageId: (stageId: string) => number;

  // Persistent flat macro-node cache (rebuilt only on topology revision / rebase)
  private cacheRevision = -1;
  private cacheOriginX = NaN;
  private cacheOriginY = NaN;
  private cacheOriginZ = NaN;
  private cacheSpineCount = -1;
  private cacheFirstId = -1;
  private cacheLastId = -1;
  valid = false;
  allCount = 0;

  private nodeCap = 0;
  private totalNodeCount = 0;
  nodeX = new Float64Array(0);
  nodeY = new Float64Array(0);
  nodeZ = new Float64Array(0);
  nodeHw = new Float32Array(0);
  nodeScale = new Float32Array(0);
  nodeFwdX = new Float32Array(0);
  nodeFwdY = new Float32Array(0);
  nodeFwdZ = new Float32Array(0);
  spineStart = new Int32Array(0);
  spineEnd = new Int32Array(0);
  spineStageIdx = new Uint8Array(0);
  spineMinX = new Float64Array(0);
  spineMaxX = new Float64Array(0);
  spineMinZ = new Float64Array(0);
  spineMaxZ = new Float64Array(0);
  readonly farDownClearScratch: (Float32Array | null)[] = [];
  farHintSpineIdx = 0;

  // Per-strip pre-filtered spine caches
  readonly stripPisteSpines: SpineView[] = [];
  readonly stripPisteStageIdx: number[] = [];
  readonly stripNearSpines: SpineView[] = [];
  readonly stripNearSpineIdx: number[] = [];
  readonly stripNearDownClear: (Float32Array | null)[] = [];
  readonly stripCorridorSpines: SpineView[] = [];
  readonly stripCorridorClear: (SpineClearanceEntry | undefined)[] = [];
  readonly stripCorridorLandscape: LandscapeProfile[] = [];

  // Shared zero-alloc evaluation outputs & stage-weight accumulators
  readonly macroOut: MacroEvalOut = {
    macroY: 0,
    sumW: 0,
    downhillAccX: 0,
    downhillAccY: 0,
    downhillAccZ: 0,
    minNodeDistSq: Infinity,
    minEdgeDist: Infinity,
    closestSpineIdx: -1,
    closestSpineDistSq: Infinity,
    secondClosestSpineIdx: -1,
    secondClosestDistSq: Infinity,
    closestSpine: null,
    secondClosestSpine: null,
    touchedStages: 0,
  };
  readonly stageWeightsScratch = new Float64Array(256);
  readonly stageTouchedScratch = new Int32Array(256);
  readonly secondaryStageScratch: SecondaryStageResult = { stageIdx: -1, weight: 0 };

  private readonly frameScratch: SpineFrameOut = createSpineFrameOut();
  private readonly fallbackAccumScratch: FallbackNearAccum = {
    blendW: 0,
    localW: 0,
    localY: 0,
    dhX: 0,
    dhY: 0,
    dhZ: 0,
    minRSq: Infinity,
    minEdgeDist: Infinity,
  };

  constructor(internStageId: (stageId: string) => number) {
    this.internStageId = internStageId;
  }

  shiftOrigin(
    dx: number,
    dy: number,
    dz: number,
    expectedPrevX: number,
    expectedPrevY: number,
    expectedPrevZ: number,
  ): void {
    if (
      !this.valid ||
      this.cacheOriginX !== expectedPrevX ||
      this.cacheOriginY !== expectedPrevY ||
      this.cacheOriginZ !== expectedPrevZ
    ) {
      return;
    }
    const nX = this.nodeX;
    const nY = this.nodeY;
    const nZ = this.nodeZ;
    const totalNodes = this.totalNodeCount;
    for (let j = 0; j < totalNodes; j++) {
      nX[j] = nX[j]! - dx;
      nY[j] = nY[j]! - dy;
      nZ[j] = nZ[j]! - dz;
    }
    const sMinX = this.spineMinX;
    const sMaxX = this.spineMaxX;
    const sMinZ = this.spineMinZ;
    const sMaxZ = this.spineMaxZ;
    const spCount = this.allCount;
    for (let i = 0; i < spCount; i++) {
      sMinX[i] = sMinX[i]! - dx;
      sMaxX[i] = sMaxX[i]! - dx;
      sMinZ[i] = sMinZ[i]! - dz;
      sMaxZ[i] = sMaxZ[i]! - dz;
    }
    this.cacheOriginX += dx;
    this.cacheOriginY += dy;
    this.cacheOriginZ += dz;
  }

  ensureCache(
    allSpines: readonly SpineView[],
    fieldRevision: number,
    originX: number,
    originY: number,
    originZ: number,
    clearanceCache: TerrainClearanceCache,
  ): void {
    const n = allSpines.length;
    const firstId = n > 0 ? allSpines[0]!.id : -1;
    const lastId = n > 0 ? allSpines[n - 1]!.id : -1;
    if (
      this.cacheRevision === fieldRevision &&
      this.cacheOriginX === originX &&
      this.cacheOriginY === originY &&
      this.cacheOriginZ === originZ &&
      this.cacheSpineCount === n &&
      this.cacheFirstId === firstId &&
      this.cacheLastId === lastId
    ) {
      return;
    }

    this.cacheRevision = fieldRevision;
    this.cacheOriginX = originX;
    this.cacheOriginY = originY;
    this.cacheOriginZ = originZ;
    this.cacheSpineCount = n;
    this.cacheFirstId = firstId;
    this.cacheLastId = lastId;
    this.allCount = n;

    if (n === 0) {
      this.valid = false;
      return;
    }

    let totalNodes = 0;
    for (let i = 0; i < n; i++) {
      const sp = allSpines[i]!;
      const mn = sp.macroNodes;
      if (mn === undefined) {
        this.valid = false;
        return;
      }
      totalNodes += mn.count;
      if (mn.useUpstreamExt) totalNodes += mn.upExtCount;
      if (mn.useDownstreamExt) totalNodes += mn.downExtCount;
    }

    if (this.spineStart.length < n) {
      const cap = Math.max(64, n * 2);
      this.spineStart = new Int32Array(cap);
      this.spineEnd = new Int32Array(cap);
      this.spineStageIdx = new Uint8Array(cap);
      this.spineMinX = new Float64Array(cap);
      this.spineMaxX = new Float64Array(cap);
      this.spineMinZ = new Float64Array(cap);
      this.spineMaxZ = new Float64Array(cap);
    }
    if (this.nodeCap < totalNodes) {
      const cap = Math.max(2048, totalNodes * 2);
      this.nodeCap = cap;
      this.nodeX = new Float64Array(cap);
      this.nodeY = new Float64Array(cap);
      this.nodeZ = new Float64Array(cap);
      this.nodeHw = new Float32Array(cap);
      this.nodeScale = new Float32Array(cap);
      this.nodeFwdX = new Float32Array(cap);
      this.nodeFwdY = new Float32Array(cap);
      this.nodeFwdZ = new Float32Array(cap);
    }

    const nX = this.nodeX;
    const nY = this.nodeY;
    const nZ = this.nodeZ;
    const nHw = this.nodeHw;
    const nSc = this.nodeScale;
    const nFx = this.nodeFwdX;
    const nFy = this.nodeFwdY;
    const nFz = this.nodeFwdZ;
    const sStart = this.spineStart;
    const sEnd = this.spineEnd;
    const sStage = this.spineStageIdx;
    const sMinXArr = this.spineMinX;
    const sMaxXArr = this.spineMaxX;
    const sMinZArr = this.spineMinZ;
    const sMaxZArr = this.spineMaxZ;
    const farClear = this.farDownClearScratch;
    farClear.length = n;

    let ptr = 0;
    for (let i = 0; i < n; i++) {
      const sp = allSpines[i]!;
      const mn = sp.macroNodes!;
      const clearEntry = clearanceCache.get(sp.id);
      const downExtClear = clearEntry?.downExt ?? null;
      farClear[i] = downExtClear;
      sStage[i] = this.internStageId(sp.stageId);
      sStart[i] = ptr;

      let sMinX = sp.boundsMinX;
      let sMaxX = sp.boundsMaxX;
      let sMinZ = sp.boundsMinZ;
      let sMaxZ = sp.boundsMaxZ;

      const cnt = mn.count;
      for (let j = 0; j < cnt; j++) {
        nX[ptr] = mn.posX[j]!;
        nY[ptr] = mn.posY[j]!;
        nZ[ptr] = mn.posZ[j]!;
        nHw[ptr] = mn.halfWidth[j]!;
        nSc[ptr] = 1;
        nFx[ptr] = mn.fwdX[j]!;
        nFy[ptr] = mn.fwdY[j]!;
        nFz[ptr] = mn.fwdZ[j]!;
        ptr++;
      }

      if (mn.useUpstreamExt) {
        if (mn.upBoundsMinX <= mn.upBoundsMaxX) {
          if (mn.upBoundsMinX < sMinX) sMinX = mn.upBoundsMinX;
          if (mn.upBoundsMaxX > sMaxX) sMaxX = mn.upBoundsMaxX;
          if (mn.upBoundsMinZ < sMinZ) sMinZ = mn.upBoundsMinZ;
          if (mn.upBoundsMaxZ > sMaxZ) sMaxZ = mn.upBoundsMaxZ;
        }
        const uCnt = mn.upExtCount;
        const uHw = mn.upExtHalfWidth;
        const uFx = mn.upExtFwdX;
        const uFy = mn.upExtFwdY;
        const uFz = mn.upExtFwdZ;
        for (let j = 0; j < uCnt; j++) {
          nX[ptr] = mn.upExtX[j]!;
          nY[ptr] = mn.upExtY[j]!;
          nZ[ptr] = mn.upExtZ[j]!;
          nHw[ptr] = uHw;
          nSc[ptr] = 1;
          nFx[ptr] = uFx;
          nFy[ptr] = uFy;
          nFz[ptr] = uFz;
          ptr++;
        }
      }

      if (mn.useDownstreamExt) {
        if (mn.downBoundsMinX <= mn.downBoundsMaxX) {
          if (mn.downBoundsMinX < sMinX) sMinX = mn.downBoundsMinX;
          if (mn.downBoundsMaxX > sMaxX) sMaxX = mn.downBoundsMaxX;
          if (mn.downBoundsMinZ < sMinZ) sMinZ = mn.downBoundsMinZ;
          if (mn.downBoundsMaxZ > sMaxZ) sMaxZ = mn.downBoundsMaxZ;
        }
        const dCnt = mn.downExtCount;
        const dHw = mn.downExtHalfWidth;
        const dFx = mn.downExtFwdX;
        const dFy = mn.downExtFwdY;
        const dFz = mn.downExtFwdZ;
        for (let j = 0; j < dCnt; j++) {
          const extScale = downExtClear ? downExtClear[j]! : 1;
          if (extScale <= 0) continue;
          nX[ptr] = mn.downExtX[j]!;
          nY[ptr] = mn.downExtY[j]!;
          nZ[ptr] = mn.downExtZ[j]!;
          nHw[ptr] = dHw;
          nSc[ptr] = extScale;
          nFx[ptr] = dFx;
          nFy[ptr] = dFy;
          nFz[ptr] = dFz;
          ptr++;
        }
      }

      sEnd[i] = ptr;
      sMinXArr[i] = sMinX;
      sMaxXArr[i] = sMaxX;
      sMinZArr[i] = sMinZ;
      sMaxZArr[i] = sMaxZ;
    }

    this.totalNodeCount = ptr;
    this.valid = true;
  }

  prepareStripCaches(
    allSpines: readonly SpineView[],
    fieldRevision: number,
    originX: number,
    originY: number,
    originZ: number,
    clearanceCache: TerrainClearanceCache,
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
  ): void {
    this.ensureCache(allSpines, fieldRevision, originX, originY, originZ, clearanceCache);

    const pisteList = this.stripPisteSpines;
    const pisteStageIdx = this.stripPisteStageIdx;
    const nearList = this.stripNearSpines;
    const nearIdxList = this.stripNearSpineIdx;
    const nearClear = this.stripNearDownClear;
    const corrList = this.stripCorridorSpines;
    const corrClear = this.stripCorridorClear;
    const corrLand = this.stripCorridorLandscape;

    pisteList.length = 0;
    pisteStageIdx.length = 0;
    nearList.length = 0;
    nearIdxList.length = 0;
    nearClear.length = 0;
    corrList.length = 0;
    corrClear.length = 0;
    corrLand.length = 0;

    const n = allSpines.length;
    if (!this.valid) return;

    const pisteMinX = minX - _PISTE_GRID_AABB_PAD_M;
    const pisteMaxX = maxX + _PISTE_GRID_AABB_PAD_M;
    const pisteMinZ = minZ - _PISTE_GRID_AABB_PAD_M;
    const pisteMaxZ = maxZ + _PISTE_GRID_AABB_PAD_M;

    const nearMinX = minX - _MACRO_WIN_OUT_M;
    const nearMaxX = maxX + _MACRO_WIN_OUT_M;
    const nearMinZ = minZ - _MACRO_WIN_OUT_M;
    const nearMaxZ = maxZ + _MACRO_WIN_OUT_M;

    const sMinXArr = this.spineMinX;
    const sMaxXArr = this.spineMaxX;
    const sMinZArr = this.spineMinZ;
    const sMaxZArr = this.spineMaxZ;
    const sStageArr = this.spineStageIdx;
    const farClear = this.farDownClearScratch;

    for (let i = 0; i < n; i++) {
      const sp = allSpines[i]!;
      if (
        sp.boundsMaxX >= pisteMinX &&
        sp.boundsMinX <= pisteMaxX &&
        sp.boundsMaxZ >= pisteMinZ &&
        sp.boundsMinZ <= pisteMaxZ
      ) {
        pisteList.push(sp);
        pisteStageIdx.push(sStageArr[i]!);
      }

      if (
        sMaxXArr[i]! >= nearMinX &&
        sMinXArr[i]! <= nearMaxX &&
        sMaxZArr[i]! >= nearMinZ &&
        sMinZArr[i]! <= nearMaxZ
      ) {
        nearList.push(sp);
        nearIdxList.push(i);
        nearClear.push(farClear[i] ?? null);
      }

      const cl = sp.corridorLeft;
      const cr = sp.corridorRight;
      if (cl && cr) {
        const hitLeft =
          cl.boundsMinX <= cl.boundsMaxX &&
          cl.boundsMaxX >= minX &&
          cl.boundsMinX <= maxX &&
          cl.boundsMaxZ >= minZ &&
          cl.boundsMinZ <= maxZ;
        const hitRight =
          cr.boundsMinX <= cr.boundsMaxX &&
          cr.boundsMaxX >= minX &&
          cr.boundsMinX <= maxX &&
          cr.boundsMaxZ >= minZ &&
          cr.boundsMinZ <= maxZ;
        if (hitLeft || hitRight) {
          corrList.push(sp);
          corrClear.push(clearanceCache.get(sp.id));
          corrLand.push(_resolveLandscape(sp));
        }
      }
    }

    if (this.farHintSpineIdx >= n) {
      this.farHintSpineIdx = 0;
    }
  }

  evalNearMacroForGrid(wx: number, wz: number, includeMetadata: boolean): void {
    const mOut = this.macroOut;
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

    const nearSpines = this.stripNearSpines;
    const nearIdxList = this.stripNearSpineIdx;
    const nearClear = this.stripNearDownClear;
    const stageIdxArr = this.spineStageIdx;
    const stageW = this.stageWeightsScratch;
    const stageTouched = this.stageTouchedScratch;
    const nCountSp = nearSpines.length;

    for (let i = 0; i < nCountSp; i++) {
      const sp = nearSpines[i]!;
      const spGlobalIdx = nearIdxList[i]!;
      const mn = sp.macroNodes!;
      let spineBlendW = 0;
      let spineLocalW = 0;
      let spineLocalY = 0;
      let spineDhX = 0;
      let spineDhZ = 0;
      let spineMinRSq = Infinity;

      const aabbDx =
        wx < sp.boundsMinX ? sp.boundsMinX - wx : wx > sp.boundsMaxX ? wx - sp.boundsMaxX : 0;
      const aabbDz =
        wz < sp.boundsMinZ ? sp.boundsMinZ - wz : wz > sp.boundsMaxZ ? wz - sp.boundsMaxZ : 0;
      if (aabbDx * aabbDx + aabbDz * aabbDz <= _MACRO_WIN_OUT_SQ) {
        const nCount = mn.count;
        const xs = mn.posX;
        const ys = mn.posY;
        const zs = mn.posZ;
        const hws = mn.halfWidth;
        const fwdX = mn.fwdX;
        const fwdZ = mn.fwdZ;
        for (let j = 0; j < nCount; j++) {
          const dx = wx - xs[j]!;
          const dz = wz - zs[j]!;
          const rSq = dx * dx + dz * dz;
          if (rSq < spineMinRSq) spineMinRSq = rSq;
          if (rSq >= _MACRO_WIN_OUT_SQ) continue;
          const r = Math.sqrt(rSq);
          const rawEdge = r - hws[j]!;
          if (rawEdge < minEdgeDist) minEdgeDist = rawEdge > 0 ? rawEdge : 0;
          const win = r <= _MACRO_WIN_IN_M ? 1 : 1 - _smootherstep(_MACRO_WIN_IN_M, _MACRO_WIN_OUT_M, r);
          const smoothEdge = 0.5 * (rawEdge + Math.sqrt(rawEdge * rawEdge + _MACRO_EDGE_SMOOTH_SQ));
          const seSq = smoothEdge * smoothEdge;
          const wBlend = win / (seSq + _MACRO_R0_SQ);
          const wLocal = wBlend / (seSq + _MACRO_LOCAL_R0_SQ);
          spineBlendW += wBlend;
          spineLocalW += wLocal;
          spineLocalY += wLocal * ys[j]!;
          if (includeMetadata) {
            spineDhX += wLocal * fwdX[j]!;
            spineDhZ += wLocal * fwdZ[j]!;
          }
        }
      }

      if (mn.useUpstreamExt) {
        const uDx =
          wx < mn.upBoundsMinX
            ? mn.upBoundsMinX - wx
            : wx > mn.upBoundsMaxX
              ? wx - mn.upBoundsMaxX
              : 0;
        const uDz =
          wz < mn.upBoundsMinZ
            ? mn.upBoundsMinZ - wz
            : wz > mn.upBoundsMaxZ
              ? wz - mn.upBoundsMaxZ
              : 0;
        if (uDx * uDx + uDz * uDz <= _MACRO_WIN_OUT_SQ) {
          const uCount = mn.upExtCount;
          const ux = mn.upExtX;
          const uy = mn.upExtY;
          const uz = mn.upExtZ;
          const uHw = mn.upExtHalfWidth;
          let uLocalW = 0;
          for (let j = 0; j < uCount; j++) {
            const dx = wx - ux[j]!;
            const dz = wz - uz[j]!;
            const rSq = dx * dx + dz * dz;
            if (rSq < spineMinRSq) spineMinRSq = rSq;
            if (rSq >= _MACRO_WIN_OUT_SQ) continue;
            const r = Math.sqrt(rSq);
            const rawEdge = r - uHw;
            if (rawEdge < minEdgeDist) minEdgeDist = rawEdge > 0 ? rawEdge : 0;
            const win = r <= _MACRO_WIN_IN_M ? 1 : 1 - _smootherstep(_MACRO_WIN_IN_M, _MACRO_WIN_OUT_M, r);
            const smoothEdge = 0.5 * (rawEdge + Math.sqrt(rawEdge * rawEdge + _MACRO_EDGE_SMOOTH_SQ));
            const seSq = smoothEdge * smoothEdge;
            const wBlend = win / (seSq + _MACRO_R0_SQ);
            const wLocal = wBlend / (seSq + _MACRO_LOCAL_R0_SQ);
            spineBlendW += wBlend;
            uLocalW += wLocal;
            spineLocalY += wLocal * uy[j]!;
          }
          if (uLocalW > 0) {
            spineLocalW += uLocalW;
            if (includeMetadata) {
              spineDhX += uLocalW * mn.upExtFwdX;
              spineDhZ += uLocalW * mn.upExtFwdZ;
            }
          }
        }
      }

      if (mn.useDownstreamExt) {
        const dDx =
          wx < mn.downBoundsMinX
            ? mn.downBoundsMinX - wx
            : wx > mn.downBoundsMaxX
              ? wx - mn.downBoundsMaxX
              : 0;
        const dDz =
          wz < mn.downBoundsMinZ
            ? mn.downBoundsMinZ - wz
            : wz > mn.downBoundsMaxZ
              ? wz - mn.downBoundsMaxZ
              : 0;
        if (dDx * dDx + dDz * dDz <= _MACRO_WIN_OUT_SQ) {
          const dClear = nearClear[i] ?? null;
          const dCount = mn.downExtCount;
          const dxArr = mn.downExtX;
          const dyArr = mn.downExtY;
          const dzArr = mn.downExtZ;
          const dHw = mn.downExtHalfWidth;
          let dLocalW = 0;
          for (let j = 0; j < dCount; j++) {
            const extScale = dClear ? dClear[j]! : 1;
            if (extScale <= 0) continue;
            const dx = wx - dxArr[j]!;
            const dz = wz - dzArr[j]!;
            const rSq = dx * dx + dz * dz;
            if (rSq < spineMinRSq) spineMinRSq = rSq;
            if (rSq >= _MACRO_WIN_OUT_SQ) continue;
            const r = Math.sqrt(rSq);
            const rawEdge = r - dHw;
            if (rawEdge < minEdgeDist) minEdgeDist = rawEdge > 0 ? rawEdge : 0;
            const win = r <= _MACRO_WIN_IN_M ? 1 : 1 - _smootherstep(_MACRO_WIN_IN_M, _MACRO_WIN_OUT_M, r);
            const invD2 = 1 / (rSq + _MACRO_DOWN_EXT_R0_SQ);
            const wBlend = win * extScale * invD2;
            const wLocal = wBlend * invD2;
            spineBlendW += wBlend;
            dLocalW += wLocal;
            spineLocalY += wLocal * dyArr[j]!;
          }
          if (dLocalW > 0) {
            spineLocalW += dLocalW;
            if (includeMetadata) {
              spineDhX += dLocalW * mn.downExtFwdX;
              spineDhZ += dLocalW * mn.downExtFwdZ;
            }
          }
        }
      }

      if (spineBlendW > 0 && spineLocalW > 1e-24) {
        const scale = spineBlendW / spineLocalW;
        sumW += spineBlendW;
        weightedMacroY += spineLocalY * scale;
        if (includeMetadata) {
          downhillAccX += spineDhX * scale;
          downhillAccZ += spineDhZ * scale;
          const sIdx = stageIdxArr[spGlobalIdx]!;
          if (stageW[sIdx] === 0) {
            stageTouched[touchedStages++] = sIdx;
          }
          stageW[sIdx] = stageW[sIdx]! + spineBlendW;
        }
      }

      if (spineMinRSq < minNodeDistSq) minNodeDistSq = spineMinRSq;
      if (spineMinRSq < closestSpineDistSq) {
        secondClosestSpineIdx = closestSpineIdx;
        secondClosestDistSq = closestSpineDistSq;
        closestSpineIdx = spGlobalIdx;
        closestSpineDistSq = spineMinRSq;
      } else if (spineMinRSq < secondClosestDistSq) {
        secondClosestSpineIdx = spGlobalIdx;
        secondClosestDistSq = spineMinRSq;
      }
    }

    mOut.sumW = sumW;
    mOut.macroY = sumW > 1e-12 ? weightedMacroY / sumW : 0;
    mOut.downhillAccX = downhillAccX;
    mOut.downhillAccY = 0;
    mOut.downhillAccZ = downhillAccZ;
    mOut.minNodeDistSq = minNodeDistSq;
    mOut.minEdgeDist = minEdgeDist;
    mOut.closestSpineIdx = closestSpineIdx;
    mOut.closestSpineDistSq = closestSpineDistSq;
    mOut.secondClosestSpineIdx = secondClosestSpineIdx;
    mOut.secondClosestDistSq = secondClosestDistSq;
    mOut.closestSpine = null;
    mOut.secondClosestSpine = null;
    mOut.touchedStages = touchedStages;
  }

  evalNearMacroForSpines(
    wx: number,
    wz: number,
    spines: readonly SpineView[],
    clearanceCache: TerrainClearanceCache,
    includeMetadata: boolean,
  ): void {
    const mOut = this.macroOut;
    let sumW = 0;
    let weightedMacroY = 0;
    let downhillAccX = 0;
    let downhillAccY = 0;
    let downhillAccZ = 0;
    let minNodeDistSq = Infinity;
    let minEdgeDist = Infinity;
    let closestSpine: SpineView | null = null;
    let closestSpineDistSq = Infinity;
    let secondClosestSpine: SpineView | null = null;
    let secondClosestDistSq = Infinity;
    let touchedStages = 0;

    const stageW = this.stageWeightsScratch;
    const stageTouched = this.stageTouchedScratch;

    for (let i = 0; i < spines.length; i++) {
      const sp = spines[i]!;
      const mn = sp.macroNodes;
      let spineBlendW = 0;
      let spineLocalW = 0;
      let spineLocalY = 0;
      let spineDhX = 0;
      let spineDhY = 0;
      let spineDhZ = 0;
      let spineMinRSq = Infinity;

      if (mn !== undefined) {
        const aabbDx =
          wx < sp.boundsMinX ? sp.boundsMinX - wx : wx > sp.boundsMaxX ? wx - sp.boundsMaxX : 0;
        const aabbDz =
          wz < sp.boundsMinZ ? sp.boundsMinZ - wz : wz > sp.boundsMaxZ ? wz - sp.boundsMaxZ : 0;
        if (aabbDx * aabbDx + aabbDz * aabbDz <= _MACRO_WIN_OUT_SQ) {
          const nCount = mn.count;
          const xs = mn.posX;
          const ys = mn.posY;
          const zs = mn.posZ;
          const hws = mn.halfWidth;
          const fwdX = mn.fwdX;
          const fwdY = mn.fwdY;
          const fwdZ = mn.fwdZ;
          for (let j = 0; j < nCount; j++) {
            const dx = wx - xs[j]!;
            const dz = wz - zs[j]!;
            const rSq = dx * dx + dz * dz;
            if (rSq < spineMinRSq) spineMinRSq = rSq;
            if (rSq >= _MACRO_WIN_OUT_SQ) continue;
            const r = Math.sqrt(rSq);
            const rawEdge = r - hws[j]!;
            if (rawEdge < minEdgeDist) minEdgeDist = rawEdge > 0 ? rawEdge : 0;
            const win =
              r <= _MACRO_WIN_IN_M ? 1 : 1 - _smootherstep(_MACRO_WIN_IN_M, _MACRO_WIN_OUT_M, r);
            const smoothEdge =
              0.5 * (rawEdge + Math.sqrt(rawEdge * rawEdge + _MACRO_EDGE_SMOOTH_SQ));
            const seSq = smoothEdge * smoothEdge;
            const wBlend = win / (seSq + _MACRO_R0_SQ);
            const wLocal = wBlend / (seSq + _MACRO_LOCAL_R0_SQ);
            spineBlendW += wBlend;
            spineLocalW += wLocal;
            spineLocalY += wLocal * ys[j]!;
            if (includeMetadata) {
              spineDhX += wLocal * fwdX[j]!;
              spineDhY += wLocal * fwdY[j]!;
              spineDhZ += wLocal * fwdZ[j]!;
            }
          }
        }

        if (mn.useUpstreamExt) {
          const uDx =
            wx < mn.upBoundsMinX
              ? mn.upBoundsMinX - wx
              : wx > mn.upBoundsMaxX
                ? wx - mn.upBoundsMaxX
                : 0;
          const uDz =
            wz < mn.upBoundsMinZ
              ? mn.upBoundsMinZ - wz
              : wz > mn.upBoundsMaxZ
                ? wz - mn.upBoundsMaxZ
                : 0;
          if (uDx * uDx + uDz * uDz <= _MACRO_WIN_OUT_SQ) {
            const uCount = mn.upExtCount;
            const ux = mn.upExtX;
            const uy = mn.upExtY;
            const uz = mn.upExtZ;
            const uHw = mn.upExtHalfWidth;
            let uLocalW = 0;
            for (let j = 0; j < uCount; j++) {
              const dx = wx - ux[j]!;
              const dz = wz - uz[j]!;
              const rSq = dx * dx + dz * dz;
              if (rSq < spineMinRSq) spineMinRSq = rSq;
              if (rSq >= _MACRO_WIN_OUT_SQ) continue;
              const r = Math.sqrt(rSq);
              const rawEdge = r - uHw;
              if (rawEdge < minEdgeDist) minEdgeDist = rawEdge > 0 ? rawEdge : 0;
              const win =
                r <= _MACRO_WIN_IN_M ? 1 : 1 - _smootherstep(_MACRO_WIN_IN_M, _MACRO_WIN_OUT_M, r);
              const smoothEdge =
                0.5 * (rawEdge + Math.sqrt(rawEdge * rawEdge + _MACRO_EDGE_SMOOTH_SQ));
              const seSq = smoothEdge * smoothEdge;
              const wBlend = win / (seSq + _MACRO_R0_SQ);
              const wLocal = wBlend / (seSq + _MACRO_LOCAL_R0_SQ);
              spineBlendW += wBlend;
              uLocalW += wLocal;
              spineLocalY += wLocal * uy[j]!;
            }
            if (uLocalW > 0) {
              spineLocalW += uLocalW;
              if (includeMetadata) {
                spineDhX += uLocalW * mn.upExtFwdX;
                spineDhY += uLocalW * mn.upExtFwdY;
                spineDhZ += uLocalW * mn.upExtFwdZ;
              }
            }
          }
        }

        if (mn.useDownstreamExt) {
          const dDx =
            wx < mn.downBoundsMinX
              ? mn.downBoundsMinX - wx
              : wx > mn.downBoundsMaxX
                ? wx - mn.downBoundsMaxX
                : 0;
          const dDz =
            wz < mn.downBoundsMinZ
              ? mn.downBoundsMinZ - wz
              : wz > mn.downBoundsMaxZ
                ? wz - mn.downBoundsMaxZ
                : 0;
          if (dDx * dDx + dDz * dDz <= _MACRO_WIN_OUT_SQ) {
            const dClear = clearanceCache.get(sp.id)?.downExt;
            const dCount = mn.downExtCount;
            const dxArr = mn.downExtX;
            const dyArr = mn.downExtY;
            const dzArr = mn.downExtZ;
            const dHw = mn.downExtHalfWidth;
            let dLocalW = 0;
            for (let j = 0; j < dCount; j++) {
              const extScale = dClear ? dClear[j]! : 1;
              if (extScale <= 0) continue;
              const dx = wx - dxArr[j]!;
              const dz = wz - dzArr[j]!;
              const rSq = dx * dx + dz * dz;
              if (rSq < spineMinRSq) spineMinRSq = rSq;
              if (rSq >= _MACRO_WIN_OUT_SQ) continue;
              const r = Math.sqrt(rSq);
              const rawEdge = r - dHw;
              if (rawEdge < minEdgeDist) minEdgeDist = rawEdge > 0 ? rawEdge : 0;
              const win =
                r <= _MACRO_WIN_IN_M ? 1 : 1 - _smootherstep(_MACRO_WIN_IN_M, _MACRO_WIN_OUT_M, r);
              const invD2 = 1 / (rSq + _MACRO_DOWN_EXT_R0_SQ);
              const wBlend = win * extScale * invD2;
              const wLocal = wBlend * invD2;
              spineBlendW += wBlend;
              dLocalW += wLocal;
              spineLocalY += wLocal * dyArr[j]!;
            }
            if (dLocalW > 0) {
              spineLocalW += dLocalW;
              if (includeMetadata) {
                spineDhX += dLocalW * mn.downExtFwdX;
                spineDhY += dLocalW * mn.downExtFwdY;
                spineDhZ += dLocalW * mn.downExtFwdZ;
              }
            }
          }
        }
      } else {
        const fb = this.fallbackAccumScratch;
        fb.minEdgeDist = minEdgeDist;
        this.accumFallbackNearMacro(wx, wz, sp, includeMetadata, fb);
        spineBlendW = fb.blendW;
        spineLocalW = fb.localW;
        spineLocalY = fb.localY;
        spineDhX = fb.dhX;
        spineDhY = fb.dhY;
        spineDhZ = fb.dhZ;
        spineMinRSq = fb.minRSq;
        minEdgeDist = fb.minEdgeDist;
      }

      if (spineBlendW > 0 && spineLocalW > 1e-24) {
        const scale = spineBlendW / spineLocalW;
        sumW += spineBlendW;
        weightedMacroY += spineLocalY * scale;
        if (includeMetadata) {
          downhillAccX += spineDhX * scale;
          downhillAccY += spineDhY * scale;
          downhillAccZ += spineDhZ * scale;
          const sIdx = this.internStageId(sp.stageId);
          if (stageW[sIdx] === 0) {
            stageTouched[touchedStages++] = sIdx;
          }
          stageW[sIdx] = stageW[sIdx]! + spineBlendW;
        }
      }

      if (spineMinRSq < minNodeDistSq) minNodeDistSq = spineMinRSq;
      if (spineMinRSq < closestSpineDistSq) {
        secondClosestSpine = closestSpine;
        secondClosestDistSq = closestSpineDistSq;
        closestSpine = sp;
        closestSpineDistSq = spineMinRSq;
      } else if (spineMinRSq < secondClosestDistSq) {
        secondClosestSpine = sp;
        secondClosestDistSq = spineMinRSq;
      }
    }

    mOut.sumW = sumW;
    mOut.macroY = sumW > 1e-12 ? weightedMacroY / sumW : 0;
    mOut.downhillAccX = downhillAccX;
    mOut.downhillAccY = downhillAccY;
    mOut.downhillAccZ = downhillAccZ;
    mOut.minNodeDistSq = minNodeDistSq;
    mOut.minEdgeDist = minEdgeDist;
    mOut.closestSpineIdx = -1;
    mOut.closestSpineDistSq = closestSpineDistSq;
    mOut.secondClosestSpineIdx = -1;
    mOut.secondClosestDistSq = secondClosestDistSq;
    mOut.closestSpine = closestSpine;
    mOut.secondClosestSpine = secondClosestSpine;
    mOut.touchedStages = touchedStages;
  }

  evalFarMacroFromCache(
    wx: number,
    wz: number,
    allSpines: readonly SpineView[],
    includeMetadata: boolean,
    trustNearMinDistSq: boolean,
  ): void {
    const mOut = this.macroOut;
    const allCount = this.allCount;
    const sStart = this.spineStart;
    const sEnd = this.spineEnd;
    const sMinX = this.spineMinX;
    const sMaxX = this.spineMaxX;
    const sMinZ = this.spineMinZ;
    const sMaxZ = this.spineMaxZ;
    const nX = this.nodeX;
    const nY = this.nodeY;
    const nZ = this.nodeZ;
    const nHw = this.nodeHw;
    const nSc = this.nodeScale;
    const nFx = this.nodeFwdX;
    const nFy = this.nodeFwdY;
    const nFz = this.nodeFwdZ;

    // 1. Exact global trueMinSq (skip completely when near pass already covers allSpines < _MACRO_WIN_OUT_M)
    let trueMinSq =
      trustNearMinDistSq && mOut.minNodeDistSq < _MACRO_WIN_OUT_SQ ? mOut.minNodeDistSq : Infinity;
    if (trueMinSq >= _MACRO_WIN_OUT_SQ) {
      const hintIdx = this.farHintSpineIdx < allCount ? this.farHintSpineIdx : 0;
      for (let pass = 0; pass < 2; pass++) {
        const iStart = pass === 0 ? hintIdx : 0;
        const iEnd = pass === 0 ? hintIdx + 1 : allCount;
        for (let i = iStart; i < iEnd; i++) {
          if (pass === 1 && i === hintIdx) continue;
          const x0 = sMinX[i]!;
          const x1 = sMaxX[i]!;
          const z0 = sMinZ[i]!;
          const z1 = sMaxZ[i]!;
          const cDx = wx < x0 ? x0 - wx : wx > x1 ? wx - x1 : 0;
          const cDz = wz < z0 ? z0 - wz : wz > z1 ? wz - z1 : 0;
          if (cDx * cDx + cDz * cDz >= trueMinSq) continue;

          const start = sStart[i]!;
          const end = sEnd[i]!;
          for (let j = start; j < end; j++) {
            const dx = wx - nX[j]!;
            const dz = wz - nZ[j]!;
            const rSq = dx * dx + dz * dz;
            if (rSq < trueMinSq) {
              trueMinSq = rSq;
              this.farHintSpineIdx = i;
            }
          }
        }
      }
    }

    // 2. Single flat-TypedArray accumulation loop over spines within farWinOut
    const trueMinDist = Math.sqrt(trueMinSq);
    const farWinIn = trueMinDist + _MACRO_FAR_WIN_IN_OFFSET_M;
    const farWinInSq = farWinIn * farWinIn;
    const farWinOut = trueMinDist + _MACRO_FAR_WIN_OUT_OFFSET_M;
    const farWinOutSq = farWinOut * farWinOut;
    const needEdgeDist = trueMinDist < _OUTER_RIM_SATURATE_DIST_M;

    let minEdgeDist = mOut.minEdgeDist;
    if (!needEdgeDist && minEdgeDist > _OUTER_RIM_END_M) {
      minEdgeDist = _OUTER_RIM_END_M;
    }

    let farSumW = 0;
    let farWeightedY = 0;
    let farDownhillX = 0;
    let farDownhillY = 0;
    let farDownhillZ = 0;
    let closestSpineIdx = mOut.closestSpineIdx;
    let closestSpineDistSq = mOut.closestSpineDistSq;
    let secondClosestSpineIdx = mOut.secondClosestSpineIdx;
    let secondClosestDistSq = mOut.secondClosestDistSq;
    let closestSpine = mOut.closestSpine;
    let secondClosestSpine = mOut.secondClosestSpine;
    const needFarStage = includeMetadata && mOut.sumW <= 1e-12;
    let touchedStages = mOut.touchedStages;
    const stageIdxArr = this.spineStageIdx;
    const stageW = this.stageWeightsScratch;
    const stageTouched = this.stageTouchedScratch;

    for (let i = 0; i < allCount; i++) {
      const x0 = sMinX[i]!;
      const x1 = sMaxX[i]!;
      const z0 = sMinZ[i]!;
      const z1 = sMaxZ[i]!;
      const cDx = wx < x0 ? x0 - wx : wx > x1 ? wx - x1 : 0;
      const cDz = wz < z0 ? z0 - wz : wz > z1 ? wz - z1 : 0;
      if (cDx * cDx + cDz * cDz >= farWinOutSq) continue;

      const start = sStart[i]!;
      const end = sEnd[i]!;
      let spineFarW = 0;
      let spineMinRSq = Infinity;

      if (!needEdgeDist) {
        for (let j = start; j < end; j++) {
          const dx = wx - nX[j]!;
          const dz = wz - nZ[j]!;
          const rSq = dx * dx + dz * dz;
          if (rSq < spineMinRSq) spineMinRSq = rSq;
          if (rSq >= farWinOutSq) continue;
          const win =
            rSq <= farWinInSq ? 1 : 1 - _smootherstep(farWinIn, farWinOut, Math.sqrt(rSq));
          const w = (win * nSc[j]!) / (rSq + _MACRO_FAR_R0_SQ);
          farSumW += w;
          farWeightedY += w * nY[j]!;
          spineFarW += w;
          if (includeMetadata) {
            farDownhillX += w * nFx[j]!;
            farDownhillY += w * nFy[j]!;
            farDownhillZ += w * nFz[j]!;
          }
        }
      } else {
        for (let j = start; j < end; j++) {
          const dx = wx - nX[j]!;
          const dz = wz - nZ[j]!;
          const rSq = dx * dx + dz * dz;
          if (rSq < spineMinRSq) spineMinRSq = rSq;
          if (rSq >= farWinOutSq) continue;
          const r = Math.sqrt(rSq);
          const edgeD = r - nHw[j]!;
          if (edgeD < minEdgeDist) minEdgeDist = edgeD > 0 ? edgeD : 0;
          const win = rSq <= farWinInSq ? 1 : 1 - _smootherstep(farWinIn, farWinOut, r);
          const w = (win * nSc[j]!) / (rSq + _MACRO_FAR_R0_SQ);
          farSumW += w;
          farWeightedY += w * nY[j]!;
          spineFarW += w;
          if (includeMetadata) {
            farDownhillX += w * nFx[j]!;
            farDownhillY += w * nFy[j]!;
            farDownhillZ += w * nFz[j]!;
          }
        }
      }

      if (spineMinRSq < closestSpineDistSq) {
        secondClosestSpineIdx = closestSpineIdx;
        secondClosestDistSq = closestSpineDistSq;
        secondClosestSpine = closestSpine;
        closestSpineIdx = i;
        closestSpineDistSq = spineMinRSq;
        closestSpine = allSpines[i]!;
      } else if (spineMinRSq < secondClosestDistSq) {
        secondClosestSpineIdx = i;
        secondClosestDistSq = spineMinRSq;
        secondClosestSpine = allSpines[i]!;
      }
      if (needFarStage && spineFarW > 0) {
        const sIdx = stageIdxArr[i]!;
        if (stageW[sIdx] === 0) {
          stageTouched[touchedStages++] = sIdx;
        }
        stageW[sIdx] = stageW[sIdx]! + spineFarW;
      }
    }

    const farMacroY = farSumW > 1e-24 ? farWeightedY / farSumW : 0;
    if (mOut.sumW <= 1e-12) {
      mOut.macroY = farMacroY;
      mOut.sumW = farSumW;
      if (includeMetadata) {
        mOut.downhillAccX = farDownhillX;
        mOut.downhillAccY = farDownhillY;
        mOut.downhillAccZ = farDownhillZ;
      }
    } else {
      const farT = _smootherstep(_MACRO_FAR_BLEND_START_M, _MACRO_FAR_BLEND_END_M, trueMinDist);
      mOut.macroY = _lerp(mOut.macroY, farMacroY, farT);
      if (includeMetadata && farT > 0 && farSumW > 1e-24) {
        const invNear = 1 / mOut.sumW;
        const invFar = 1 / farSumW;
        mOut.downhillAccX = _lerp(mOut.downhillAccX * invNear, farDownhillX * invFar, farT);
        mOut.downhillAccY = _lerp(mOut.downhillAccY * invNear, farDownhillY * invFar, farT);
        mOut.downhillAccZ = _lerp(mOut.downhillAccZ * invNear, farDownhillZ * invFar, farT);
      }
    }

    mOut.minEdgeDist = minEdgeDist;
    mOut.closestSpineIdx = closestSpineIdx;
    mOut.closestSpineDistSq = closestSpineDistSq;
    mOut.secondClosestSpineIdx = secondClosestSpineIdx;
    mOut.secondClosestDistSq = secondClosestDistSq;
    mOut.closestSpine = closestSpine;
    mOut.secondClosestSpine = secondClosestSpine;
    mOut.touchedStages = touchedStages;
  }

  /** Fallback far-field evaluator used only when `!this.valid` (synthetic mock spines without `macroNodes`). */
  evalFarMacroFallback(
    wx: number,
    wz: number,
    farSpines: readonly SpineView[],
    clearanceCache: TerrainClearanceCache,
    includeMetadata: boolean,
  ): void {
    const mOut = this.macroOut;
    let trueMinSq = Infinity;
    for (let i = 0; i < farSpines.length; i++) {
      const sp = farSpines[i]!;
      const mn = sp.macroNodes;
      if (mn !== undefined) {
        for (let j = 0; j < mn.count; j++) {
          const rSq = (wx - mn.posX[j]!) ** 2 + (wz - mn.posZ[j]!) ** 2;
          if (rSq < trueMinSq) trueMinSq = rSq;
        }
        if (mn.useUpstreamExt) {
          for (let j = 0; j < mn.upExtCount; j++) {
            const rSq = (wx - mn.upExtX[j]!) ** 2 + (wz - mn.upExtZ[j]!) ** 2;
            if (rSq < trueMinSq) trueMinSq = rSq;
          }
        }
        if (mn.useDownstreamExt) {
          const dClear = clearanceCache.get(sp.id)?.downExt;
          for (let j = 0; j < mn.downExtCount; j++) {
            if (dClear && dClear[j]! <= 0) continue;
            const rSq = (wx - mn.downExtX[j]!) ** 2 + (wz - mn.downExtZ[j]!) ** 2;
            if (rSq < trueMinSq) trueMinSq = rSq;
          }
        }
      } else {
        const nodeCount = Math.max(4, Math.round(sp.length / _MACRO_NODE_STEP_M));
        const step = sp.length / nodeCount;
        const extCount = Math.floor(_MACRO_LEAF_EXTENSION_M / _MACRO_NODE_STEP_M);
        sp.sampleSpineFrame(0, this.frameScratch);
        for (let j = 0; j < extCount; j++) {
          const ds = -((j + 0.5) * _MACRO_NODE_STEP_M);
          const rSq =
            (wx - (this.frameScratch.posX + this.frameScratch.forwardX * ds)) ** 2 +
            (wz - (this.frameScratch.posZ + this.frameScratch.forwardZ * ds)) ** 2;
          if (rSq < trueMinSq) trueMinSq = rSq;
        }
        for (let j = 0; j < nodeCount; j++) {
          sp.sampleSpineFrame((j + 0.5) * step, this.frameScratch);
          const rSq = (wx - this.frameScratch.posX) ** 2 + (wz - this.frameScratch.posZ) ** 2;
          if (rSq < trueMinSq) trueMinSq = rSq;
        }
        sp.sampleSpineFrame(sp.length, this.frameScratch);
        for (let j = 0; j < extCount; j++) {
          const ds = (j + 0.5) * _MACRO_NODE_STEP_M;
          const rSq =
            (wx - (this.frameScratch.posX + this.frameScratch.forwardX * ds)) ** 2 +
            (wz - (this.frameScratch.posZ + this.frameScratch.forwardZ * ds)) ** 2;
          if (rSq < trueMinSq) trueMinSq = rSq;
        }
      }
    }

    const trueMinDist = Math.sqrt(trueMinSq);
    const farWinIn = trueMinDist + _MACRO_FAR_WIN_IN_OFFSET_M;
    const farWinOut = trueMinDist + _MACRO_FAR_WIN_OUT_OFFSET_M;
    const farWinOutSq = farWinOut * farWinOut;
    let minEdgeDist = mOut.minEdgeDist;
    let farSumW = 0;
    let farWeightedY = 0;
    let farDhX = 0;
    let farDhY = 0;
    let farDhZ = 0;
    let closestSpine = mOut.closestSpine;
    let closestSpineDistSq = mOut.closestSpineDistSq;
    let secondClosestSpine = mOut.secondClosestSpine;
    let secondClosestDistSq = mOut.secondClosestDistSq;
    const needFarStage = includeMetadata && mOut.sumW <= 1e-12;
    let touchedStages = mOut.touchedStages;
    const stageW = this.stageWeightsScratch;
    const stageTouched = this.stageTouchedScratch;

    const addTap = (
      px: number,
      py: number,
      pz: number,
      hw: number,
      scale: number,
      fx: number,
      fy: number,
      fz: number,
    ): number => {
      const dx = wx - px;
      const dz = wz - pz;
      const rSq = dx * dx + dz * dz;
      if (rSq >= farWinOutSq) return 0;
      const r = Math.sqrt(rSq);
      const edgeD = r - hw;
      if (edgeD < minEdgeDist) minEdgeDist = edgeD > 0 ? edgeD : 0;
      const win = r <= farWinIn ? 1 : 1 - _smootherstep(farWinIn, farWinOut, r);
      const w = (win * scale) / (rSq + _MACRO_FAR_R0_SQ);
      farSumW += w;
      farWeightedY += w * py;
      if (includeMetadata) {
        farDhX += w * fx;
        farDhY += w * fy;
        farDhZ += w * fz;
      }
      return w;
    };

    for (let i = 0; i < farSpines.length; i++) {
      const sp = farSpines[i]!;
      const mn = sp.macroNodes;
      let spineFarW = 0;
      let spineMinRSq = Infinity;
      if (mn !== undefined) {
        for (let j = 0; j < mn.count; j++) {
          const rSq = (wx - mn.posX[j]!) ** 2 + (wz - mn.posZ[j]!) ** 2;
          if (rSq < spineMinRSq) spineMinRSq = rSq;
          spineFarW += addTap(
            mn.posX[j]!,
            mn.posY[j]!,
            mn.posZ[j]!,
            mn.halfWidth[j]!,
            1,
            mn.fwdX[j]!,
            mn.fwdY[j]!,
            mn.fwdZ[j]!,
          );
        }
        if (mn.useUpstreamExt) {
          for (let j = 0; j < mn.upExtCount; j++) {
            const rSq = (wx - mn.upExtX[j]!) ** 2 + (wz - mn.upExtZ[j]!) ** 2;
            if (rSq < spineMinRSq) spineMinRSq = rSq;
            spineFarW += addTap(
              mn.upExtX[j]!,
              mn.upExtY[j]!,
              mn.upExtZ[j]!,
              mn.upExtHalfWidth,
              1,
              mn.upExtFwdX,
              mn.upExtFwdY,
              mn.upExtFwdZ,
            );
          }
        }
        if (mn.useDownstreamExt) {
          const dClear = clearanceCache.get(sp.id)?.downExt;
          for (let j = 0; j < mn.downExtCount; j++) {
            const sc = dClear ? dClear[j]! : 1;
            if (sc <= 0) continue;
            const rSq = (wx - mn.downExtX[j]!) ** 2 + (wz - mn.downExtZ[j]!) ** 2;
            if (rSq < spineMinRSq) spineMinRSq = rSq;
            spineFarW += addTap(
              mn.downExtX[j]!,
              mn.downExtY[j]!,
              mn.downExtZ[j]!,
              mn.downExtHalfWidth,
              sc,
              mn.downExtFwdX,
              mn.downExtFwdY,
              mn.downExtFwdZ,
            );
          }
        }
      } else {
        const nodeCount = Math.max(4, Math.round(sp.length / _MACRO_NODE_STEP_M));
        const step = sp.length / nodeCount;
        const extCount = Math.floor(_MACRO_LEAF_EXTENSION_M / _MACRO_NODE_STEP_M);
        sp.sampleSpineFrame(0, this.frameScratch);
        for (let j = 0; j < extCount; j++) {
          const ds = -((j + 0.5) * _MACRO_NODE_STEP_M);
          const px = this.frameScratch.posX + this.frameScratch.forwardX * ds;
          const py = this.frameScratch.posY + this.frameScratch.forwardY * ds;
          const pz = this.frameScratch.posZ + this.frameScratch.forwardZ * ds;
          const rSq = (wx - px) ** 2 + (wz - pz) ** 2;
          if (rSq < spineMinRSq) spineMinRSq = rSq;
          spineFarW += addTap(
            px,
            py,
            pz,
            this.frameScratch.halfWidth,
            1,
            this.frameScratch.forwardX,
            this.frameScratch.forwardY,
            this.frameScratch.forwardZ,
          );
        }
        for (let j = 0; j < nodeCount; j++) {
          sp.sampleSpineFrame((j + 0.5) * step, this.frameScratch);
          const rSq = (wx - this.frameScratch.posX) ** 2 + (wz - this.frameScratch.posZ) ** 2;
          if (rSq < spineMinRSq) spineMinRSq = rSq;
          spineFarW += addTap(
            this.frameScratch.posX,
            this.frameScratch.posY,
            this.frameScratch.posZ,
            this.frameScratch.halfWidth,
            1,
            this.frameScratch.forwardX,
            this.frameScratch.forwardY,
            this.frameScratch.forwardZ,
          );
        }
        sp.sampleSpineFrame(sp.length, this.frameScratch);
        for (let j = 0; j < extCount; j++) {
          const ds = (j + 0.5) * _MACRO_NODE_STEP_M;
          const px = this.frameScratch.posX + this.frameScratch.forwardX * ds;
          const py = this.frameScratch.posY + this.frameScratch.forwardY * ds;
          const pz = this.frameScratch.posZ + this.frameScratch.forwardZ * ds;
          const rSq = (wx - px) ** 2 + (wz - pz) ** 2;
          if (rSq < spineMinRSq) spineMinRSq = rSq;
          spineFarW += addTap(
            px,
            py,
            pz,
            this.frameScratch.halfWidth,
            1,
            this.frameScratch.forwardX,
            this.frameScratch.forwardY,
            this.frameScratch.forwardZ,
          );
        }
      }

      if (spineMinRSq < closestSpineDistSq) {
        secondClosestSpine = closestSpine;
        secondClosestDistSq = closestSpineDistSq;
        closestSpine = sp;
        closestSpineDistSq = spineMinRSq;
      } else if (spineMinRSq < secondClosestDistSq) {
        secondClosestSpine = sp;
        secondClosestDistSq = spineMinRSq;
      }
      if (needFarStage && spineFarW > 0) {
        const sIdx = this.internStageId(sp.stageId);
        if (stageW[sIdx] === 0) {
          stageTouched[touchedStages++] = sIdx;
        }
        stageW[sIdx] = stageW[sIdx]! + spineFarW;
      }
    }

    const farMacroY = farSumW > 1e-24 ? farWeightedY / farSumW : 0;
    if (mOut.sumW <= 1e-12) {
      mOut.macroY = farMacroY;
      mOut.sumW = farSumW;
      if (includeMetadata) {
        mOut.downhillAccX = farDhX;
        mOut.downhillAccY = farDhY;
        mOut.downhillAccZ = farDhZ;
      }
    } else {
      const farT = _smootherstep(_MACRO_FAR_BLEND_START_M, _MACRO_FAR_BLEND_END_M, trueMinDist);
      mOut.macroY = _lerp(mOut.macroY, farMacroY, farT);
      if (includeMetadata && farT > 0 && farSumW > 1e-24) {
        const invNear = 1 / mOut.sumW;
        const invFar = 1 / farSumW;
        mOut.downhillAccX = _lerp(mOut.downhillAccX * invNear, farDhX * invFar, farT);
        mOut.downhillAccY = _lerp(mOut.downhillAccY * invNear, farDhY * invFar, farT);
        mOut.downhillAccZ = _lerp(mOut.downhillAccZ * invNear, farDhZ * invFar, farT);
      }
    }

    mOut.minEdgeDist = minEdgeDist;
    mOut.closestSpine = closestSpine;
    mOut.closestSpineDistSq = closestSpineDistSq;
    mOut.secondClosestSpine = secondClosestSpine;
    mOut.secondClosestDistSq = secondClosestDistSq;
    mOut.touchedStages = touchedStages;
  }

  resolveAndClearSecondaryStage(
    primStageIdx: number,
    sumW: number,
    out: SecondaryStageResult = this.secondaryStageScratch,
  ): SecondaryStageResult {
    const stageW = this.stageWeightsScratch;
    const stageTouched = this.stageTouchedScratch;
    const touchedCount = this.macroOut.touchedStages;
    let bestSecIdx = -1;
    let bestSecW = 0;
    for (let i = 0; i < touchedCount; i++) {
      const sIdx = stageTouched[i]!;
      const sw = stageW[sIdx]!;
      stageW[sIdx] = 0;
      if (sIdx !== primStageIdx && sw > bestSecW) {
        bestSecW = sw;
        bestSecIdx = sIdx;
      }
    }
    this.macroOut.touchedStages = 0;
    if (bestSecIdx >= 0 && bestSecW > 1e-12 && sumW > 1e-12) {
      out.stageIdx = bestSecIdx;
      out.weight = _clamp(bestSecW / sumW, 0, 1);
    } else {
      out.stageIdx = -1;
      out.weight = 0;
    }
    return out;
  }

  clearStageWeights(): void {
    const stageW = this.stageWeightsScratch;
    const stageTouched = this.stageTouchedScratch;
    const touchedCount = this.macroOut.touchedStages;
    for (let i = 0; i < touchedCount; i++) {
      stageW[stageTouched[i]!] = 0;
    }
    this.macroOut.touchedStages = 0;
  }

  private accumFallbackNearMacro(
    wx: number,
    wz: number,
    sp: SpineView,
    includeMetadata: boolean,
    acc: FallbackNearAccum,
  ): void {
    const nodeCount = Math.max(4, Math.round(sp.length / _MACRO_NODE_STEP_M));
    const step = sp.length / nodeCount;
    const extCount = Math.floor(_MACRO_LEAF_EXTENSION_M / _MACRO_NODE_STEP_M);
    let spineBlendW = 0;
    let spineLocalW = 0;
    let spineLocalY = 0;
    let spineDhX = 0;
    let spineDhY = 0;
    let spineDhZ = 0;
    let spineMinRSq = Infinity;
    let minEdgeDist = acc.minEdgeDist;

    const addNode = (px: number, py: number, pz: number, isDownExt: boolean): void => {
      const dx = wx - px;
      const dz = wz - pz;
      const rSq = dx * dx + dz * dz;
      if (rSq < spineMinRSq) spineMinRSq = rSq;
      if (rSq >= _MACRO_WIN_OUT_SQ) return;
      const r = Math.sqrt(rSq);
      const rawEdge = r - this.frameScratch.halfWidth;
      if (rawEdge < minEdgeDist) minEdgeDist = rawEdge > 0 ? rawEdge : 0;
      const win = r <= _MACRO_WIN_IN_M ? 1 : 1 - _smootherstep(_MACRO_WIN_IN_M, _MACRO_WIN_OUT_M, r);
      let wBlend: number;
      let wLocal: number;
      if (isDownExt) {
        const invD2 = 1 / (rSq + _MACRO_DOWN_EXT_R0_SQ);
        wBlend = win * invD2;
        wLocal = wBlend * invD2;
      } else {
        const smoothEdge = 0.5 * (rawEdge + Math.sqrt(rawEdge * rawEdge + _MACRO_EDGE_SMOOTH_SQ));
        const seSq = smoothEdge * smoothEdge;
        wBlend = win / (seSq + _MACRO_R0_SQ);
        wLocal = wBlend / (seSq + _MACRO_LOCAL_R0_SQ);
      }
      spineBlendW += wBlend;
      spineLocalW += wLocal;
      spineLocalY += wLocal * py;
      if (includeMetadata) {
        spineDhX += wLocal * this.frameScratch.forwardX;
        spineDhY += wLocal * this.frameScratch.forwardY;
        spineDhZ += wLocal * this.frameScratch.forwardZ;
      }
    };

    sp.sampleSpineFrame(0, this.frameScratch);
    for (let j = 0; j < extCount; j++) {
      const ds = -((j + 0.5) * _MACRO_NODE_STEP_M);
      addNode(
        this.frameScratch.posX + this.frameScratch.forwardX * ds,
        this.frameScratch.posY + this.frameScratch.forwardY * ds,
        this.frameScratch.posZ + this.frameScratch.forwardZ * ds,
        false,
      );
    }
    for (let j = 0; j < nodeCount; j++) {
      sp.sampleSpineFrame((j + 0.5) * step, this.frameScratch);
      addNode(this.frameScratch.posX, this.frameScratch.posY, this.frameScratch.posZ, false);
    }
    sp.sampleSpineFrame(sp.length, this.frameScratch);
    for (let j = 0; j < extCount; j++) {
      const ds = (j + 0.5) * _MACRO_NODE_STEP_M;
      addNode(
        this.frameScratch.posX + this.frameScratch.forwardX * ds,
        this.frameScratch.posY + this.frameScratch.forwardY * ds,
        this.frameScratch.posZ + this.frameScratch.forwardZ * ds,
        true,
      );
    }

    acc.blendW = spineBlendW;
    acc.localW = spineLocalW;
    acc.localY = spineLocalY;
    acc.dhX = spineDhX;
    acc.dhY = spineDhY;
    acc.dhZ = spineDhZ;
    acc.minRSq = spineMinRSq;
    acc.minEdgeDist = minEdgeDist;
  }
}
