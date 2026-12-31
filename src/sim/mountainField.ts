import { clamp, lerp, smootherstep, smoothstep } from '../core/math';
import { DEFAULT_STAGE_ID, getAllRegisteredStages, GOAL_STAGE_ID } from '../content/stages';
import type { LandscapeProfile, PisteSurfaceType } from '../content/types';
import {
  createMountainColumnOut,
  createMountainSampleOut,
  createPisteHeightOut,
  createSpineProjectionOut,
  MACRO_SPINE_QUERY_PAD_M,
  type MountainColumnOut,
  type MountainSampleOut,
  type MountainSpineSource,
  type PisteHeightOut,
  type SpineProjectionOut,
  type SpineView,
  type TerrainDirtyRect,
  type TerrainFieldView,
  type TerrainGridSampleOut,
  type WorldDirtyRect,
} from './contracts';
import { createCrevasseEvalOut, evaluateCrevasseCutout } from './crevasseFissure';
import { type SpineClearanceEntry, TerrainClearanceCache } from './terrainClearanceCache';
import {
  accumulateCorridorSideScalar,
  computeEffectivePisteWeight,
  computePisteHeightBlendW,
  copyProjection,
  createCorridorReliefAccum,
  createCorridorReliefOut,
  evaluateOuterValleyRim,
  evaluateSpinePistePowderWeight,
  expandSpineBounds,
  finalizeCorridorRelief,
  GRID_SKIP_PROJ_EDGE_DIST_M,
  isCorridorChasmZone,
  MACRO_FAR_BLEND_START_SQ,
  MACRO_WIN_OUT_M,
  MAX_ACCUMULATED_DIRTY_RECTS,
  NORMAL_SAMPLE_EPS_M,
  OUTER_RIM_END_M,
  packTerrainColumnFlags,
  PISTE_AABB_PAD_M,
  PISTE_BARRIER_EPS,
  PISTE_GRID_AABB_PAD_M,
  PISTE_LONG_HANDOFF_M,
  populateFullPisteColumnOut,
  resetCorridorReliefAccum,
  resolveChasmWipeoutDepth,
  resolveLandscape,
  ROCK_SLOPE_NORMAL_Y_THRESHOLD,
  writeGridTexelSurfaceWeights,
} from './terrainFieldMath';
import { TerrainMacroCache } from './terrainMacroCache';
import { TerrainStripEvaluator } from './terrainStripEvaluator';

/**
 * Model 3 Continuous Terrain Heightfield (`TerrainFieldView` & `MountainFieldView`):
 * - Inverse-barrier partition-of-unity piste blending inside injective piste support (Jacobian >= 0.60)
 * - Compact-support inverse-distance macro sheet over coarse 16m spine nodes + open-leaf extensions
 * - Subtle zero-mean C^2 off-piste alpine undulation faded to 0 on piste
 * - Medial-safe curvature-clamped 2D side corridor kernels with dynamic cross-spine clearance masking,
 *   normalized opposing-relief blending (|A|/R <= 0.82), and flat-topped outer valley rim (0 inside 110m)
 * - Vectorized rebase-invariant `sampleColumnGrid` + monotonic `fieldRevision` & `dirtyRects`
 * Zero Three.js/DOM dependencies and zero hot-loop heap allocations.
 */
// Snapshot imported constants/helpers to module-local consts so Vite SSR
// avoids live ESM getter lookups inside terrain hot loops.
const _clamp = clamp;
const _lerp = lerp;
const _smootherstep = smootherstep;
const _smoothstep = smoothstep;
const _accumulateCorridorSideScalar = accumulateCorridorSideScalar;
const _computeEffectivePisteWeight = computeEffectivePisteWeight;
const _computePisteHeightBlendW = computePisteHeightBlendW;
const _copyProjection = copyProjection;
const _evaluateCrevasseCutout = evaluateCrevasseCutout;
const _evaluateOuterValleyRim = evaluateOuterValleyRim;
const _evaluateSpinePistePowderWeight = evaluateSpinePistePowderWeight;
const _finalizeCorridorRelief = finalizeCorridorRelief;
const _isCorridorChasmZone = isCorridorChasmZone;
const _packTerrainColumnFlags = packTerrainColumnFlags;
const _populateFullPisteColumnOut = populateFullPisteColumnOut;
const _resetCorridorReliefAccum = resetCorridorReliefAccum;
const _resolveChasmWipeoutDepth = resolveChasmWipeoutDepth;
const _resolveLandscape = resolveLandscape;
const _writeGridTexelSurfaceWeights = writeGridTexelSurfaceWeights;
const _GRID_SKIP_PROJ_EDGE_DIST_M = GRID_SKIP_PROJ_EDGE_DIST_M;
const _MACRO_FAR_BLEND_START_SQ = MACRO_FAR_BLEND_START_SQ;
const _MACRO_WIN_OUT_M = MACRO_WIN_OUT_M;
const _MAX_ACCUMULATED_DIRTY_RECTS = MAX_ACCUMULATED_DIRTY_RECTS;
const _NORMAL_SAMPLE_EPS_M = NORMAL_SAMPLE_EPS_M;
const _OUTER_RIM_END_M = OUTER_RIM_END_M;
const _PISTE_AABB_PAD_M = PISTE_AABB_PAD_M;
const _PISTE_BARRIER_EPS = PISTE_BARRIER_EPS;
const _PISTE_GRID_AABB_PAD_M = PISTE_GRID_AABB_PAD_M;
const _PISTE_LONG_HANDOFF_M = PISTE_LONG_HANDOFF_M;
const _ROCK_SLOPE_NORMAL_Y_THRESHOLD = ROCK_SLOPE_NORMAL_Y_THRESHOLD;

export class MountainField implements TerrainFieldView {
  worldSeed = 1;
  originOffsetX = 0;
  originOffsetY = 0;
  originOffsetZ = 0;

  private _fieldRevision = 1;
  private readonly _dirtyRects: TerrainDirtyRect[] = [];
  private readonly _stageIdTable: string[] = [];
  private readonly stageIdToIndex = new Map<string, number>();

  private readonly spineSource: MountainSpineSource;
  private readonly clearanceCache = new TerrainClearanceCache();
  private readonly internStageIdBound = (stageId: string): number => this.internStageId(stageId);
  private readonly macroCache = new TerrainMacroCache(this.internStageIdBound);
  private readonly stripEvaluator = new TerrainStripEvaluator(this.internStageIdBound);

  // Pre-allocated scratch buffers (zero hot-loop heap allocations)
  private readonly projScratch: SpineProjectionOut = createSpineProjectionOut();
  private readonly nearestProjScratch: SpineProjectionOut = createSpineProjectionOut();
  private readonly altProjScratch: SpineProjectionOut = createSpineProjectionOut();
  private readonly pass1BestProjScratch: SpineProjectionOut = createSpineProjectionOut();
  private readonly pisteScratch: PisteHeightOut = createPisteHeightOut();
  private readonly heightColumnScratch: MountainColumnOut = createMountainColumnOut();
  private readonly gridSampleScratch: MountainSampleOut = createMountainSampleOut();
  private readonly evalSpinesScratch: SpineView[] = [];
  private readonly reliefAccum = createCorridorReliefAccum();
  private readonly reliefOut = createCorridorReliefOut();
  private readonly crevasseEvalScratch = createCrevasseEvalOut();
  private readonly crevasseAccumScratch = createCrevasseEvalOut();
  private lastGridCrevasseIceWeight = 0;
  private readonly boundsScratch = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
  private interiorSinglePisteSpine: SpineView | null = null;
  private static readonly PISTE_HINT_CAP = 16;
  private lastPisteHintWx = NaN;
  private lastPisteHintWz = NaN;
  private lastPisteHintOx = NaN;
  private lastPisteHintOz = NaN;
  private lastPisteHintRev = -1;
  private pisteHintCount = 0;
  private readonly pisteHintSpineIds = new Int32Array(MountainField.PISTE_HINT_CAP);
  private readonly pisteHintS = new Float64Array(MountainField.PISTE_HINT_CAP);

  private readonly pistePassOut = {
    isFullPiste: false,
    hasPiste: false,
    finalPisteH: 0,
    totalPisteW: 0,
    materialPisteMask: 1,
    pistePowderWeight: 0,
    oneMinusReliefPisteW: 1,
    dominantPisteSpine: null as SpineView | null,
    dominantPisteS: 0,
    dominantPisteSignedX: 0,
    dominantPisteInDivider: false,
    dominantPisteDividerMask: 0,
    dominantInCutoutChasm: false,
    dominantCutoutChasmDepth: 0,
    pisteNearCount: 0,
    bestProjSpine: null as SpineView | null,
    bestProjDistSq: Infinity,
  };

  constructor(spineSource: MountainSpineSource) {
    this.spineSource = spineSource;
    const stages = getAllRegisteredStages();
    for (let i = 0; i < stages.length; i++) {
      this.internStageId(stages[i]!.id);
    }
    this.internStageId(GOAL_STAGE_ID);
    this.spineSource.addTopologyListener?.((isReset, worldDirtyRects) => {
      this.handleTopologyChange(isReset, worldDirtyRects);
    });
    this.clearanceCache.syncIfNeeded(this.spineSource.elevationSpines, this._fieldRevision);
  }

  get fieldRevision(): number {
    return this._fieldRevision;
  }

  get dirtyRects(): readonly TerrainDirtyRect[] {
    return this._dirtyRects;
  }

  get stageIdTable(): readonly string[] {
    return this._stageIdTable;
  }

  ackDirtyRects(): void {
    this._dirtyRects.length = 0;
  }

  setWorldSeed(seed: number): void {
    this.worldSeed = seed >>> 0;
  }

  setOriginOffset(ox: number, oz: number, oy?: number): void {
    this.originOffsetX = ox;
    if (oy !== undefined) {
      this.originOffsetY = oy;
    }
    this.originOffsetZ = oz;
  }

  /**
   * Translates floating-origin offsets and shifts the flattened TerrainMacroCache in place
   * after `TrailWindow.rebaseOrigin(dx, dy, dz)` without triggering a full cache rebuild.
   */
  shiftOrigin(dx: number, dy: number, dz: number): void {
    if (dx === 0 && dy === 0 && dz === 0) return;
    const prevX = this.originOffsetX;
    const prevY = this.originOffsetY;
    const prevZ = this.originOffsetZ;
    this.originOffsetX = prevX + dx;
    this.originOffsetY = prevY + dy;
    this.originOffsetZ = prevZ + dz;
    this.macroCache.shiftOrigin(dx, dy, dz, prevX, prevY, prevZ);
  }

  collectSpinesInBounds(
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    padM: number,
    outSpines: SpineView[],
  ): void {
    this.spineSource.collectSpinesInBounds(minX, maxX, minZ, maxZ, padM, outSpines);
  }

  evaluateHeight(wx: number, wz: number, candidateSpines?: readonly SpineView[]): number {
    return this.evaluateColumnCore(wx, wz, this.heightColumnScratch, candidateSpines, false, true)
      .heightY;
  }

  evaluateColumn(
    wx: number,
    wz: number,
    out: MountainColumnOut,
    candidateSpines?: readonly SpineView[],
  ): MountainColumnOut {
    return this.evaluateColumnCore(wx, wz, out, candidateSpines, true, false);
  }

  evaluateSample(
    wx: number,
    wz: number,
    out: MountainSampleOut,
    candidateSpines?: readonly SpineView[],
  ): MountainSampleOut {
    return this.evaluate(wx, wz, out, candidateSpines);
  }

  evaluate(
    wx: number,
    wz: number,
    out: MountainSampleOut,
    candidateSpines?: readonly SpineView[],
  ): MountainSampleOut {
    this.evaluateColumnCore(wx, wz, out, candidateSpines, true, true);
    this.populateNormalAndSurface(wx, wz, out, candidateSpines);
    return out;
  }

  /**
   * Vectorized rebase-invariant grid evaluator for GPU textures, Jolt SetHeights, and CDLOD strips.
   * Accepts integer-snapped absolute (originAbsX, originAbsZ) and explicit float64 blockOriginY.
   */
  sampleColumnGrid(
    originAbsX: number,
    originAbsZ: number,
    cols: number,
    rows: number,
    stepM: number,
    blockOriginY: number,
    out: TerrainGridSampleOut,
    skipNormals = false,
  ): void {
    if (cols <= 0 || rows <= 0) return;

    const baseWx = originAbsX - this.originOffsetX;
    const baseWz = originAbsZ - this.originOffsetZ;
    const maxWx = baseWx + (cols - 1) * stepM;
    const maxWz = baseWz + (rows - 1) * stepM;

    const allSpines = this.spineSource.elevationSpines;
    this.clearanceCache.syncIfNeeded(allSpines, this._fieldRevision);

    const epsPad = skipNormals ? 0 : _NORMAL_SAMPLE_EPS_M;
    this.macroCache.prepareStripCaches(
      allSpines,
      this._fieldRevision,
      this.originOffsetX,
      this.originOffsetY,
      this.originOffsetZ,
      this.clearanceCache,
      baseWx - epsPad,
      maxWx + epsPad,
      baseWz - epsPad,
      maxWz + epsPad,
    );

    if (
      skipNormals &&
      this.macroCache.valid &&
      ((rows === 1 && cols > 1 && cols <= 256) || (cols === 1 && rows > 1 && rows <= 256))
    ) {
      this.stripEvaluator.sampleStrip1DFast(
        baseWx,
        baseWz,
        rows === 1 ? cols : rows,
        rows === 1,
        stepM,
        blockOriginY,
        this.originOffsetX,
        this.originOffsetY,
        this.originOffsetZ,
        allSpines,
        this.macroCache,
        out,
      );
      return;
    }

    const colOut = this.gridSampleScratch;
    const oy = this.originOffsetY;
    const needPerPointTap = !skipNormals && !(cols > 1 && rows > 1 && stepM <= 4.0);
    const reuseXForNormal = !skipNormals && cols > 1 && stepM <= 2.0;
    const reuseZForNormal = !skipNormals && rows > 1 && stepM <= 2.0;

    for (let r = 0; r < rows; r++) {
      const wz = baseWz + r * stepM;
      const rowOff = r * cols;
      for (let c = 0; c < cols; c++) {
        const wx = baseWx + c * stepM;
        const idx = rowOff + c;

        this.evaluateGridColumnCore(wx, wz, colOut, allSpines, true);
        const gridPistePowderW = this.pistePassOut.pistePowderWeight;
        const gridCrevasseIceW = this.lastGridCrevasseIceWeight;

        out.heights[idx] = colOut.heightY + oy - blockOriginY;
        out.macroY[idx] = colOut.macroY + oy - blockOriginY;

        if (skipNormals) {
          const idx3 = idx * 3;
          out.normals[idx3] = 0;
          out.normals[idx3 + 1] = 1;
          out.normals[idx3 + 2] = 0;
        } else if (needPerPointTap && !reuseXForNormal && !reuseZForNormal) {
          this.populateFastForwardNormal(wx, wz, colOut.heightY, allSpines, out.normals, idx * 3);
        }

        const pw = _clamp(colOut.pisteWeight, 0, 1);
        out.pisteWeight[idx] = pw;
        _writeGridTexelSurfaceWeights(
          pw,
          colOut.pisteSurfaceType,
          out,
          idx,
          gridCrevasseIceW,
          gridPistePowderW,
        );
        out.dividerMask[idx] = _clamp(colOut.dividerMask * pw, 0, 1);

        const idx2 = idx * 2;
        const flowLen = Math.hypot(colOut.downhillX, colOut.downhillZ);
        if (flowLen > 1e-6) {
          out.flowXZ[idx2] = colOut.downhillX / flowLen;
          out.flowXZ[idx2 + 1] = colOut.downhillZ / flowLen;
        } else {
          out.flowXZ[idx2] = 0;
          out.flowXZ[idx2 + 1] = -1;
        }

        out.offPisteDist[idx] = Math.max(0, Math.abs(colOut.nearestSignedX) - colOut.nearestHalfWidth);

        const primIdx = this.internStageId(colOut.nearestStageId);
        const secIdx =
          colOut.secondaryStageId !== null
            ? this.internStageId(colOut.secondaryStageId)
            : primIdx;
        out.primaryStageIdx[idx] = primIdx;
        out.secondaryStageIdx[idx] = secIdx;
        out.secondaryStageWeightU8[idx] = Math.round(_clamp(colOut.secondaryStageWeight, 0, 1) * 255);

        out.flags[idx] = _packTerrainColumnFlags(
          colOut.onPiste,
          colOut.inDivider,
          colOut.inChasmZone,
        );
      }
    }

    if (skipNormals) return;

    // Zero-extra-eval grid finite-difference normals for 2D grids (stepM <= 4.0m)
    if (cols > 1 && rows > 1 && stepM <= 4.0) {
      const heights = out.heights;
      const normals = out.normals;
      const invStep = 1 / stepM;
      const inv2Step = 0.5 * invStep;
      for (let r = 0; r < rows; r++) {
        const rD = r > 0 ? r - 1 : 0;
        const rU = r < rows - 1 ? r + 1 : rows - 1;
        const invSpanZ = rD !== r && rU !== r ? inv2Step : invStep;
        const rowOff = r * cols;
        const rowDOff = rD * cols;
        const rowUOff = rU * cols;
        for (let c = 0; c < cols; c++) {
          const cL = c > 0 ? c - 1 : 0;
          const cR = c < cols - 1 ? c + 1 : cols - 1;
          const invSpanX = cL !== c && cR !== c ? inv2Step : invStep;
          const dHx = (heights[rowOff + cR]! - heights[rowOff + cL]!) * invSpanX;
          const dHz = (heights[rowUOff + c]! - heights[rowDOff + c]!) * invSpanZ;
          const invLen = 1 / Math.hypot(-dHx, 1, -dHz);
          const idx3 = (rowOff + c) * 3;
          normals[idx3] = -dHx * invLen;
          normals[idx3 + 1] = invLen;
          normals[idx3 + 2] = -dHz * invLen;
        }
      }
      return;
    }

    // 1-tap perpendicular forward-diff normals for 1D fine strips (reusing strip-axis heights!)
    if (reuseXForNormal && rows === 1) {
      const heights = out.heights;
      const normals = out.normals;
      const invStep = 1 / stepM;
      const inv2Step = 0.5 * invStep;
      const invEps = 1 / _NORMAL_SAMPLE_EPS_M;
      for (let c = 0; c < cols; c++) {
        const cL = c > 0 ? c - 1 : 0;
        const cR = c < cols - 1 ? c + 1 : cols - 1;
        const invSpanX = cL !== c && cR !== c ? inv2Step : invStep;
        const dHx = (heights[cR]! - heights[cL]!) * invSpanX;
        const h0 = heights[c]! + blockOriginY - oy;
        const hU = this.evaluateGridColumnCore(
          baseWx + c * stepM,
          baseWz + _NORMAL_SAMPLE_EPS_M,
          this.heightColumnScratch,
          allSpines,
          false,
        ).heightY;
        const dHz = (hU - h0) * invEps;
        const invLen = 1 / Math.hypot(-dHx, 1, -dHz);
        const idx3 = c * 3;
        normals[idx3] = -dHx * invLen;
        normals[idx3 + 1] = invLen;
        normals[idx3 + 2] = -dHz * invLen;
      }
    } else if (reuseZForNormal && cols === 1) {
      const heights = out.heights;
      const normals = out.normals;
      const invStep = 1 / stepM;
      const inv2Step = 0.5 * invStep;
      const invEps = 1 / _NORMAL_SAMPLE_EPS_M;
      for (let r = 0; r < rows; r++) {
        const rD = r > 0 ? r - 1 : 0;
        const rU = r < rows - 1 ? r + 1 : rows - 1;
        const invSpanZ = rD !== r && rU !== r ? inv2Step : invStep;
        const dHz = (heights[rU]! - heights[rD]!) * invSpanZ;
        const h0 = heights[r]! + blockOriginY - oy;
        const hR = this.evaluateGridColumnCore(
          baseWx + _NORMAL_SAMPLE_EPS_M,
          baseWz + r * stepM,
          this.heightColumnScratch,
          allSpines,
          false,
        ).heightY;
        const dHx = (hR - h0) * invEps;
        const invLen = 1 / Math.hypot(-dHx, 1, -dHz);
        const idx3 = r * 3;
        normals[idx3] = -dHx * invLen;
        normals[idx3 + 1] = invLen;
        normals[idx3 + 2] = -dHz * invLen;
      }
    }
  }

  /** Unified Pass-1 injective piste support + inverse-barrier partition-of-unity blend. */
  private evaluatePistePass(
    wx: number,
    wz: number,
    spines: readonly SpineView[],
    aabbPadM: number,
    trackBestProj: boolean,
  ): void {
    const p1 = this.pistePassOut;
    let fullCount = 0;
    let fullHSum = 0;
    let fullMaskSum = 0;
    let fullPowderSum = 0;
    let barrierWSum = 0;
    let barrierHSum = 0;
    let barrierMaskSum = 0;
    let barrierPowderSum = 0;
    let oneMinusTotalPisteW = 1;
    let oneMinusReliefPisteW = 1;
    let maxPisteW = 0;
    let dominantNormAbsX = Infinity;
    let dominantPisteSpine: SpineView | null = null;
    let dominantPisteS = 0;
    let dominantPisteSignedX = 0;
    let dominantPisteInDivider = false;
    let dominantPisteDividerMask = 0;
    let dominantInCutoutChasm = false;
    let dominantCutoutChasmDepth = 0;
    let pisteNearCount = 0;
    let bestProjSpine: SpineView | null = null;
    let bestProjDistSq = Infinity;

    const proj = this.projScratch;
    const blendW = 14.5;
    const rev = this._fieldRevision;
    const ox = this.originOffsetX;
    const oz = this.originOffsetZ;
    const hdx = wx - this.lastPisteHintWx;
    const hdz = wz - this.lastPisteHintWz;
    const canUseHints =
      rev === this.lastPisteHintRev &&
      ox === this.lastPisteHintOx &&
      oz === this.lastPisteHintOz &&
      this.pisteHintCount > 0 &&
      hdx * hdx + hdz * hdz <= 4.0;
    if (!canUseHints) {
      this.pisteHintCount = 0;
    }

    for (let i = 0; i < spines.length; i++) {
      const sp = spines[i]!;
      if (
        wx < sp.boundsMinX - aabbPadM ||
        wx > sp.boundsMaxX + aabbPadM ||
        wz < sp.boundsMinZ - aabbPadM ||
        wz > sp.boundsMaxZ + aabbPadM
      ) {
        continue;
      }

      let hitIdx = -1;
      for (let h = 0; h < this.pisteHintCount; h++) {
        if (this.pisteHintSpineIds[h] === sp.id) {
          hitIdx = h;
          break;
        }
      }
      if (hitIdx >= 0 && sp.projectXZHinted) {
        sp.projectXZHinted(wx, wz, this.pisteHintS[hitIdx]!, proj);
      } else {
        sp.projectXZ(wx, wz, proj);
      }
      if (hitIdx >= 0) {
        this.pisteHintS[hitIdx] = proj.s;
      } else if (this.pisteHintCount < MountainField.PISTE_HINT_CAP) {
        this.pisteHintSpineIds[this.pisteHintCount] = sp.id;
        this.pisteHintS[this.pisteHintCount] = proj.s;
        this.pisteHintCount++;
      }
      if (trackBestProj && proj.distSq < bestProjDistSq) {
        bestProjDistSq = proj.distSq;
        bestProjSpine = sp;
        _copyProjection(proj, this.pass1BestProjScratch);
      }

      const absLongExt = Math.abs(proj.longExt);
      if (absLongExt >= _PISTE_LONG_HANDOFF_M + 1.0) continue;

      const absSignedX = Math.abs(proj.signedX);
      if (absSignedX >= proj.halfWidth + blendW + 1.0) continue;
      pisteNearCount++;

      const longMask = absLongExt <= 0 ? 1 : 1 - _smootherstep(0, _PISTE_LONG_HANDOFF_M, absLongExt);
      if (longMask <= 0) continue;

      let reliefW: number;
      let pisteW: number;
      if (absSignedX <= proj.halfWidth) {
        reliefW = longMask;
        pisteW = longMask;
      } else {
        const landscape = _resolveLandscape(sp);
        const sideSpec = proj.signedX < 0 ? landscape.left : landscape.right;
        const reliefBlendW = _clamp(sideSpec.transitionWidth * 0.72, 9.5, 11.0);
        reliefW =
          (1 - _smoothstep(proj.halfWidth, proj.halfWidth + reliefBlendW, absSignedX)) * longMask;
        pisteW =
          (1 - _smoothstep(proj.halfWidth, proj.halfWidth + blendW, absSignedX)) * longMask;
      }
      if (reliefW > 1e-7) {
        oneMinusReliefPisteW *= 1 - reliefW;
      }

      if (pisteW > 1e-7) {
        const extDeltaY =
          proj.longExt !== 0 ? proj.longExt * Math.tan(_clamp(proj.pitchRad, -1.2, 1.2)) : 0;
        sp.evaluatePisteHeight(proj.s, proj.signedX, this.pisteScratch);
        const pisteH = this.pisteScratch.heightY + extDeltaY;
        const surfMask = this.pisteScratch.surfacePisteMask;
        const spinePowderW = _evaluateSpinePistePowderWeight(
          sp,
          proj.s,
          proj.signedX,
          proj.halfWidth,
          proj.dividerHalfWidth,
        );

        // Interior-core barrier weight keeps active centerlines locked against foreign corridor edges.
        const coreW =
          (1 - _smootherstep(proj.halfWidth * 0.25, proj.halfWidth + blendW, absSignedX)) *
          longMask;
        if (coreW >= 1 - 1e-9) {
          fullCount++;
          fullHSum += pisteH;
          fullMaskSum += surfMask;
          fullPowderSum += spinePowderW;
        } else {
          const phi = pisteW / (1 - coreW + _PISTE_BARRIER_EPS);
          barrierWSum += phi;
          barrierHSum += phi * pisteH;
          barrierMaskSum += phi * surfMask;
          barrierPowderSum += phi * spinePowderW;
        }
        oneMinusTotalPisteW *= 1 - pisteW;

        const normAbsX = absSignedX / Math.max(1, proj.halfWidth);
        const betterWeight = pisteW > maxPisteW + 1e-6;
        const tiedCloser = Math.abs(pisteW - maxPisteW) <= 1e-6 && normAbsX < dominantNormAbsX;
        if (betterWeight || tiedCloser) {
          maxPisteW = pisteW;
          dominantNormAbsX = normAbsX;
          dominantPisteSpine = sp;
          dominantPisteS = proj.s;
          dominantPisteSignedX = proj.signedX;
          dominantPisteInDivider = this.pisteScratch.inDivider;
          dominantPisteDividerMask = this.pisteScratch.dividerMask;
          dominantInCutoutChasm = this.pisteScratch.inCutoutChasm;
          dominantCutoutChasmDepth = this.pisteScratch.cutoutChasmDepth;
          _copyProjection(proj, this.nearestProjScratch);
        }
      }
    }

    const totalPisteW = _clamp(1 - oneMinusTotalPisteW, 0, 1);
    p1.totalPisteW = totalPisteW;
    p1.hasPiste = fullCount > 0 || barrierWSum > 1e-12;
    p1.finalPisteH =
      fullCount > 0
        ? fullHSum / fullCount
        : barrierWSum > 1e-12
          ? barrierHSum / barrierWSum
          : 0;
    p1.materialPisteMask =
      fullCount > 0
        ? fullMaskSum / fullCount
        : barrierWSum > 1e-12
          ? barrierMaskSum / barrierWSum
          : 1;
    p1.pistePowderWeight =
      fullCount > 0
        ? fullPowderSum / fullCount
        : barrierWSum > 1e-12
          ? barrierPowderSum / barrierWSum
          : 0;
    p1.isFullPiste = totalPisteW >= 1 - 1e-6;
    p1.oneMinusReliefPisteW = oneMinusReliefPisteW;
    p1.dominantPisteSpine = dominantPisteSpine;
    p1.dominantPisteS = dominantPisteS;
    p1.dominantPisteSignedX = dominantPisteSignedX;
    p1.dominantPisteInDivider = dominantPisteInDivider;
    p1.dominantPisteDividerMask = dominantPisteDividerMask;
    p1.dominantInCutoutChasm = dominantInCutoutChasm;
    p1.dominantCutoutChasmDepth = dominantCutoutChasmDepth;
    p1.pisteNearCount = pisteNearCount;
    p1.bestProjSpine = bestProjSpine;
    p1.bestProjDistSq = bestProjDistSq;
    this.lastPisteHintWx = wx;
    this.lastPisteHintWz = wz;
    this.lastPisteHintOx = ox;
    this.lastPisteHintOz = oz;
    this.lastPisteHintRev = rev;
  }

  private applyCrevassePass(
    wx: number,
    wz: number,
    baseHeightY: number,
    spines: readonly SpineView[],
    domSpineId: number,
    totalPisteW: number,
  ): boolean {
    const scratch = this.crevasseEvalScratch;
    const acc = this.crevasseAccumScratch;
    let hitAny = false;
    let curH = baseHeightY;

    for (let i = 0; i < spines.length; i++) {
      const sp = spines[i]!;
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

  private tryPopulateFullPiste(
    wx: number,
    wz: number,
    crevasseSpines: readonly SpineView[],
    includeMetadata: boolean,
    skipMacroOnFullPiste: boolean,
    out: MountainColumnOut,
  ): boolean {
    const p1 = this.pistePassOut;
    if (!p1.isFullPiste || p1.dominantPisteSpine === null) return false;
    const domSp = p1.dominantPisteSpine;
    const crevasseHit =
      crevasseSpines.length > 0 &&
      this.applyCrevassePass(wx, wz, p1.finalPisteH, crevasseSpines, domSp.id, p1.totalPisteW);
    const c = this.crevasseAccumScratch;
    this.lastGridCrevasseIceWeight = crevasseHit ? c.crevasseIceWeight : 0;
    const finalH = crevasseHit ? c.heightY : p1.finalPisteH;
    if (!includeMetadata) {
      out.heightY = finalH;
      return true;
    }
    const np = this.nearestProjScratch;
    if (
      !crevasseHit &&
      domSp.crevasseCutout === undefined &&
      p1.pisteNearCount === 1 &&
      Math.abs(p1.dominantPisteSignedX) <= np.halfWidth - 0.75 &&
      p1.dominantPisteS >= 1.0 &&
      p1.dominantPisteS <= domSp.length - 1.0
    ) {
      this.interiorSinglePisteSpine = domSp;
    }
    if (!skipMacroOnFullPiste) return false;
    const effMask = crevasseHit ? p1.materialPisteMask * c.surfacePisteMask : p1.materialPisteMask;
    const inCutout = p1.dominantInCutoutChasm || (crevasseHit && c.inChasmZone);
    const cutDepth = Math.max(
      p1.dominantCutoutChasmDepth,
      crevasseHit ? c.chasmWipeoutDepth : 0,
    );
    _populateFullPisteColumnOut(
      finalH,
      p1.totalPisteW,
      effMask,
      domSp,
      p1.dominantPisteS,
      p1.dominantPisteSignedX,
      p1.dominantPisteInDivider,
      p1.dominantPisteDividerMask,
      inCutout,
      cutDepth,
      np,
      out,
    );
    if (crevasseHit && c.wallMask > 0.5) {
      out.pisteSurfaceType = 'ice';
    }
    return true;
  }

  private accumulateCorridorForSpine(
    wx: number,
    wz: number,
    absX: number,
    absZ: number,
    sp: SpineView,
    clearEntry: SpineClearanceEntry | undefined | null,
    landscape: LandscapeProfile | null,
  ): void {
    const left = sp.corridorLeft;
    const right = sp.corridorRight;
    if (!left || !right) return;
    const inLeft =
      wx >= left.boundsMinX &&
      wx <= left.boundsMaxX &&
      wz >= left.boundsMinZ &&
      wz <= left.boundsMaxZ;
    const inRight =
      wx >= right.boundsMinX &&
      wx <= right.boundsMaxX &&
      wz >= right.boundsMinZ &&
      wz <= right.boundsMaxZ;
    if (!inLeft && !inRight) return;
    const resolvedClear = clearEntry === null ? this.clearanceCache.get(sp.id) : clearEntry;
    const resolvedLand = landscape ?? _resolveLandscape(sp);
    if (inLeft) {
      _accumulateCorridorSideScalar(
        wx,
        wz,
        absX,
        absZ,
        left,
        resolvedClear?.left,
        resolvedLand.left,
        this.reliefAccum,
      );
    }
    if (inRight) {
      _accumulateCorridorSideScalar(
        wx,
        wz,
        absX,
        absZ,
        right,
        resolvedClear?.right,
        resolvedLand.right,
        this.reliefAccum,
      );
    }
  }

  private evaluateCorridorReliefForColumn(
    wx: number,
    wz: number,
    minEdgeDist: number,
    spines: readonly SpineView[] | null,
  ): void {
    const p1 = this.pistePassOut;
    if (p1.isFullPiste) {
      this.reliefOut.offPisteRelief = 0;
      this.reliefOut.chasmD = 0;
      this.reliefOut.chasmRelief = 0;
      this.reliefOut.maxChasmWipeoutDepth = 0;
      return;
    }
    const absX = wx + this.originOffsetX;
    const absZ = wz + this.originOffsetZ;
    _resetCorridorReliefAccum(this.reliefAccum);
    if (spines === null) {
      const corrSpines = this.macroCache.stripCorridorSpines;
      const corrClear = this.macroCache.stripCorridorClear;
      const corrLand = this.macroCache.stripCorridorLandscape;
      for (let i = 0; i < corrSpines.length; i++) {
        this.accumulateCorridorForSpine(
          wx,
          wz,
          absX,
          absZ,
          corrSpines[i]!,
          corrClear[i],
          corrLand[i]!,
        );
      }
    } else {
      for (let i = 0; i < spines.length; i++) {
        this.accumulateCorridorForSpine(wx, wz, absX, absZ, spines[i]!, null, null);
      }
    }
    _finalizeCorridorRelief(
      this.reliefAccum,
      minEdgeDist,
      p1.oneMinusReliefPisteW,
      absX,
      absZ,
      this.reliefOut,
    );
  }

  private finalizeColumnMetadata(
    out: MountainColumnOut,
    heightY: number,
    heightBlendW: number,
    macroY: number,
    nearestSpine: SpineView,
    nearestS: number,
    nearestSignedX: number,
    nearestHalfWidth: number,
    nearestSpineY: number,
    fallbackFwdX: number,
    fallbackFwdY: number,
    fallbackFwdZ: number,
    includeDownhillY: boolean,
    crevasseSurfaceMask = 1,
    crevasseInChasm = false,
    crevasseWipeoutDepth = 0,
    crevasseWallMask = 0,
  ): MountainColumnOut {
    const p1 = this.pistePassOut;
    const mOut = this.macroCache.macroOut;
    const relief = this.reliefOut;
    const dLen = includeDownhillY
      ? Math.hypot(mOut.downhillAccX, mOut.downhillAccY, mOut.downhillAccZ)
      : Math.hypot(mOut.downhillAccX, mOut.downhillAccZ);
    let dhX = fallbackFwdX;
    let dhY = includeDownhillY ? fallbackFwdY : 0;
    let dhZ = fallbackFwdZ;
    if (dLen > 1e-6) {
      const invD = 1 / dLen;
      dhX = mOut.downhillAccX * invD;
      dhY = includeDownhillY ? mOut.downhillAccY * invD : 0;
      dhZ = mOut.downhillAccZ * invD;
    }

    const primStageIdx = this.internStageId(nearestSpine.stageId);
    const sec = this.macroCache.resolveAndClearSecondaryStage(primStageIdx, mOut.sumW);
    const secondaryStageId = sec.stageIdx >= 0 ? (this._stageIdTable[sec.stageIdx] ?? null) : null;
    const secondaryStageWeight = secondaryStageId !== null ? sec.weight : 0;

    const effectivePisteW = _computeEffectivePisteWeight(
      heightBlendW,
      p1.materialPisteMask * crevasseSurfaceMask,
    );
    const onPiste = effectivePisteW >= 0.5;
    let pisteSurfaceType: PisteSurfaceType = 'powder';
    let inDivider = false;
    let dividerMask = 0;
    if (p1.totalPisteW > 0 && p1.dominantPisteSpine !== null) {
      pisteSurfaceType = p1.dominantPisteSpine.evaluatePisteSurface(
        p1.dominantPisteS,
        p1.dominantPisteSignedX,
      );
      inDivider = p1.dominantPisteInDivider;
      dividerMask = p1.dominantPisteDividerMask;
    }
    if (crevasseWallMask > 0.5) {
      pisteSurfaceType = 'ice';
    }

    const corridorChasm = _isCorridorChasmZone(
      onPiste,
      relief.chasmD,
      relief.maxChasmWipeoutDepth,
      relief.chasmRelief,
    );
    const domCutoutChasm = p1.totalPisteW > 0 && p1.dominantInCutoutChasm;
    const cutoutChasm = domCutoutChasm || crevasseInChasm;
    const cutoutDepth = Math.max(
      domCutoutChasm ? p1.dominantCutoutChasmDepth : 0,
      crevasseInChasm ? crevasseWipeoutDepth : 0,
    );
    const inChasmZone = corridorChasm || cutoutChasm;

    out.heightY = heightY;
    out.macroY = macroY;
    out.pisteWeight = effectivePisteW;
    out.onPiste = onPiste;
    out.pisteSurfaceType = pisteSurfaceType;
    out.inDivider = inDivider;
    out.dividerMask = dividerMask;
    out.inChasmZone = inChasmZone;
    out.chasmWipeoutDepth = _resolveChasmWipeoutDepth(
      corridorChasm,
      relief.maxChasmWipeoutDepth,
      cutoutChasm,
      cutoutDepth,
    );
    out.chasmRelief = relief.chasmRelief;
    out.chasmDepthBelowSpine = Math.max(0, macroY - heightY);
    out.nearestSpineY = nearestSpineY;
    out.nearestSegmentId = nearestSpine.id;
    out.nearestStageId = nearestSpine.stageId;
    out.secondaryStageId = secondaryStageId;
    out.secondaryStageWeight = secondaryStageWeight;
    out.nearestS = nearestS;
    out.nearestSignedX = nearestSignedX;
    out.nearestHalfWidth = nearestHalfWidth;
    out.downhillX = dhX;
    out.downhillY = dhY;
    out.downhillZ = dhZ;
    return out;
  }

  private evaluateGridColumnCore(
    wx: number,
    wz: number,
    out: MountainColumnOut,
    allSpines: readonly SpineView[],
    includeMetadata: boolean,
  ): MountainColumnOut {
    this.interiorSinglePisteSpine = null;
    this.lastGridCrevasseIceWeight = 0;
    if (allSpines.length === 0) {
      return this.populateEmptyFallback(wx, wz, out);
    }
    if (!this.macroCache.valid) {
      return this.evaluateColumnCore(wx, wz, out, allSpines, includeMetadata, true);
    }

    const crevasseSpines = this.macroCache.stripCrevasseSpines;
    this.evaluatePistePass(wx, wz, this.macroCache.stripPisteSpines, _PISTE_GRID_AABB_PAD_M, true);
    if (this.tryPopulateFullPiste(wx, wz, crevasseSpines, includeMetadata, true, out)) {
      return out;
    }

    this.macroCache.evalNearMacroForGrid(wx, wz, includeMetadata);
    const mOut = this.macroCache.macroOut;
    if (mOut.minNodeDistSq > _MACRO_FAR_BLEND_START_SQ || mOut.sumW <= 1e-12) {
      this.macroCache.evalFarMacroFromCache(wx, wz, allSpines, includeMetadata, true);
    }

    this.evaluateCorridorReliefForColumn(wx, wz, mOut.minEdgeDist, null);

    const p1 = this.pistePassOut;
    const macroY = mOut.macroY;
    const pisteTargetH = p1.hasPiste ? p1.finalPisteH : macroY;
    const heightBlendW = _computePisteHeightBlendW(p1.totalPisteW);
    const baseHeightY = _lerp(macroY, pisteTargetH, heightBlendW) + this.reliefOut.offPisteRelief;
    const crevasseHit =
      crevasseSpines.length > 0 &&
      this.applyCrevassePass(
        wx,
        wz,
        baseHeightY,
        crevasseSpines,
        p1.dominantPisteSpine?.id ?? -1,
        p1.totalPisteW,
      );
    const c = this.crevasseAccumScratch;
    this.lastGridCrevasseIceWeight = crevasseHit ? c.crevasseIceWeight : 0;
    const heightY = crevasseHit ? c.heightY : baseHeightY;

    if (!includeMetadata) {
      this.macroCache.clearStageWeights();
      out.heightY = heightY;
      return out;
    }

    const closestSp = mOut.closestSpineIdx >= 0 ? allSpines[mOut.closestSpineIdx]! : allSpines[0]!;
    const secondSp = mOut.secondClosestSpineIdx >= 0 ? allSpines[mOut.secondClosestSpineIdx]! : null;
    let nearestSpine: SpineView = p1.dominantPisteSpine ?? closestSp;
    let nearestSignedX: number;
    let nearestHalfWidth: number;
    let nearestSpineY: number;
    let nearestS: number;
    let fallbackFwdX = 0;
    let fallbackFwdZ = -1;

    if (p1.dominantPisteSpine !== null) {
      const np = this.nearestProjScratch;
      nearestSignedX = np.signedX;
      nearestHalfWidth = np.halfWidth;
      nearestSpineY = np.spineY;
      nearestS = np.s;
      fallbackFwdX = np.forwardX;
      fallbackFwdZ = np.forwardZ;
    } else if (mOut.minEdgeDist > _GRID_SKIP_PROJ_EDGE_DIST_M && mOut.sumW > 1e-12) {
      nearestHalfWidth = 14;
      nearestSignedX = mOut.minEdgeDist + 14;
      nearestSpineY = macroY;
      nearestS = 0;
    } else if (
      p1.bestProjSpine !== null &&
      p1.bestProjSpine.id === nearestSpine.id &&
      (secondSp === null ||
        secondSp.id === nearestSpine.id ||
        Math.sqrt(p1.bestProjDistSq) + 16 < Math.sqrt(mOut.secondClosestDistSq))
    ) {
      const bp = this.pass1BestProjScratch;
      nearestSignedX = bp.signedX;
      nearestHalfWidth = bp.halfWidth;
      nearestSpineY = bp.spineY;
      nearestS = bp.s;
      fallbackFwdX = bp.forwardX;
      fallbackFwdZ = bp.forwardZ;
    } else {
      nearestSpine.projectXZ(wx, wz, this.nearestProjScratch);
      if (secondSp !== null && secondSp.id !== nearestSpine.id) {
        secondSp.projectXZ(wx, wz, this.altProjScratch);
        if (this.altProjScratch.distSq < this.nearestProjScratch.distSq) {
          nearestSpine = secondSp;
          _copyProjection(this.altProjScratch, this.nearestProjScratch);
        }
      }
      const np = this.nearestProjScratch;
      nearestSignedX = np.signedX;
      nearestHalfWidth = np.halfWidth;
      nearestSpineY = np.spineY;
      nearestS = np.s;
      fallbackFwdX = np.forwardX;
      fallbackFwdZ = np.forwardZ;
    }

    return this.finalizeColumnMetadata(
      out,
      heightY,
      heightBlendW,
      macroY,
      nearestSpine,
      nearestS,
      nearestSignedX,
      nearestHalfWidth,
      nearestSpineY,
      fallbackFwdX,
      0,
      fallbackFwdZ,
      false,
      crevasseHit ? c.surfacePisteMask : 1,
      crevasseHit && c.inChasmZone,
      crevasseHit ? c.chasmWipeoutDepth : 0,
      crevasseHit ? c.wallMask : 0,
    );
  }

  private evaluateColumnCore(
    wx: number,
    wz: number,
    out: MountainColumnOut,
    candidateSpines: readonly SpineView[] | undefined,
    includeMetadata: boolean,
    skipMacroOnFullPiste: boolean,
  ): MountainColumnOut {
    this.interiorSinglePisteSpine = null;
    this.lastGridCrevasseIceWeight = 0;
    const allSpines = this.spineSource.elevationSpines;
    const hasCandidates = Boolean(candidateSpines && candidateSpines.length > 0);
    const spines = hasCandidates ? candidateSpines! : allSpines;

    if (spines.length === 0) {
      return this.populateEmptyFallback(wx, wz, out);
    }

    this.clearanceCache.syncIfNeeded(allSpines, this._fieldRevision);
    this.evaluatePistePass(wx, wz, spines, _PISTE_AABB_PAD_M, false);
    if (this.tryPopulateFullPiste(wx, wz, spines, includeMetadata, skipMacroOnFullPiste, out)) {
      return out;
    }

    this.macroCache.evalNearMacroForSpines(
      wx,
      wz,
      spines,
      this.clearanceCache,
      includeMetadata,
    );
    const mOut = this.macroCache.macroOut;
    if (mOut.minNodeDistSq > _MACRO_FAR_BLEND_START_SQ || mOut.sumW <= 1e-12) {
      this.macroCache.ensureCache(
        allSpines,
        this._fieldRevision,
        this.originOffsetX,
        this.originOffsetY,
        this.originOffsetZ,
        this.clearanceCache,
      );
      if (this.macroCache.valid && allSpines.length > 0) {
        this.macroCache.evalFarMacroFromCache(
          wx,
          wz,
          allSpines,
          includeMetadata,
          !hasCandidates,
        );
      } else {
        this.macroCache.evalFarMacroFallback(
          wx,
          wz,
          allSpines.length > 0 ? allSpines : spines,
          this.clearanceCache,
          includeMetadata,
        );
      }
    }

    this.evaluateCorridorReliefForColumn(wx, wz, mOut.minEdgeDist, spines);

    const p1 = this.pistePassOut;
    const macroY = mOut.macroY;
    const pisteTargetH = p1.hasPiste ? p1.finalPisteH : macroY;
    const heightBlendW = _computePisteHeightBlendW(p1.totalPisteW);
    const baseHeightY = _lerp(macroY, pisteTargetH, heightBlendW) + this.reliefOut.offPisteRelief;
    const crevasseHit = this.applyCrevassePass(
      wx,
      wz,
      baseHeightY,
      spines,
      p1.dominantPisteSpine?.id ?? -1,
      p1.totalPisteW,
    );
    const c = this.crevasseAccumScratch;
    this.lastGridCrevasseIceWeight = crevasseHit ? c.crevasseIceWeight : 0;
    const heightY = crevasseHit ? c.heightY : baseHeightY;

    if (!includeMetadata) {
      this.macroCache.clearStageWeights();
      out.heightY = heightY;
      return out;
    }

    let nearestSpine: SpineView = p1.dominantPisteSpine ?? mOut.closestSpine ?? spines[0]!;
    if (p1.dominantPisteSpine === null) {
      nearestSpine.projectXZ(wx, wz, this.nearestProjScratch);
      if (mOut.secondClosestSpine !== null && mOut.secondClosestSpine.id !== nearestSpine.id) {
        mOut.secondClosestSpine.projectXZ(wx, wz, this.altProjScratch);
        if (this.altProjScratch.distSq < this.nearestProjScratch.distSq) {
          nearestSpine = mOut.secondClosestSpine;
          _copyProjection(this.altProjScratch, this.nearestProjScratch);
        }
      }
    }

    const np = this.nearestProjScratch;
    return this.finalizeColumnMetadata(
      out,
      heightY,
      heightBlendW,
      macroY,
      nearestSpine,
      np.s,
      np.signedX,
      np.halfWidth,
      np.spineY,
      np.forwardX,
      np.forwardY,
      np.forwardZ,
      true,
      crevasseHit ? c.surfacePisteMask : 1,
      crevasseHit && c.inChasmZone,
      crevasseHit ? c.chasmWipeoutDepth : 0,
      crevasseHit ? c.wallMask : 0,
    );
  }

  private populateFastForwardNormal(
    wx: number,
    wz: number,
    h0: number,
    allSpines: readonly SpineView[],
    outNormals: Float32Array,
    idx3: number,
  ): void {
    let hR: number;
    let hU: number;
    const singleSp = this.interiorSinglePisteSpine;
    if (singleSp !== null) {
      const p = this.projScratch;
      const ph = this.pisteScratch;
      singleSp.projectXZ(wx + _NORMAL_SAMPLE_EPS_M, wz, p);
      singleSp.evaluatePisteHeight(p.s, p.signedX, ph);
      hR = ph.heightY;
      singleSp.projectXZ(wx, wz + _NORMAL_SAMPLE_EPS_M, p);
      singleSp.evaluatePisteHeight(p.s, p.signedX, ph);
      hU = ph.heightY;
    } else {
      hR = this.evaluateGridColumnCore(
        wx + _NORMAL_SAMPLE_EPS_M,
        wz,
        this.heightColumnScratch,
        allSpines,
        false,
      ).heightY;
      hU = this.evaluateGridColumnCore(
        wx,
        wz + _NORMAL_SAMPLE_EPS_M,
        this.heightColumnScratch,
        allSpines,
        false,
      ).heightY;
    }
    const invEps = 1 / _NORMAL_SAMPLE_EPS_M;
    const dHx = (hR - h0) * invEps;
    const dHz = (hU - h0) * invEps;
    const invLen = 1 / Math.hypot(-dHx, 1, -dHz);
    outNormals[idx3] = -dHx * invLen;
    outNormals[idx3 + 1] = invLen;
    outNormals[idx3 + 2] = -dHz * invLen;
  }

  private populateNormalAndSurface(
    wx: number,
    wz: number,
    out: MountainSampleOut,
    candidateSpines: readonly SpineView[] | undefined,
  ): void {
    let hL: number;
    let hR: number;
    let hD: number;
    let hU: number;
    const singleSp = this.interiorSinglePisteSpine;
    if (singleSp !== null) {
      const p = this.projScratch;
      const ph = this.pisteScratch;
      singleSp.projectXZ(wx - _NORMAL_SAMPLE_EPS_M, wz, p);
      singleSp.evaluatePisteHeight(p.s, p.signedX, ph);
      hL = ph.heightY;
      singleSp.projectXZ(wx + _NORMAL_SAMPLE_EPS_M, wz, p);
      singleSp.evaluatePisteHeight(p.s, p.signedX, ph);
      hR = ph.heightY;
      singleSp.projectXZ(wx, wz - _NORMAL_SAMPLE_EPS_M, p);
      singleSp.evaluatePisteHeight(p.s, p.signedX, ph);
      hD = ph.heightY;
      singleSp.projectXZ(wx, wz + _NORMAL_SAMPLE_EPS_M, p);
      singleSp.evaluatePisteHeight(p.s, p.signedX, ph);
      hU = ph.heightY;
    } else {
      let evalSpines = candidateSpines;
      if (!evalSpines || evalSpines.length === 0) {
        this.collectSpinesInBounds(
          wx - _NORMAL_SAMPLE_EPS_M,
          wx + _NORMAL_SAMPLE_EPS_M,
          wz - _NORMAL_SAMPLE_EPS_M,
          wz + _NORMAL_SAMPLE_EPS_M,
          MACRO_SPINE_QUERY_PAD_M,
          this.evalSpinesScratch,
        );
        evalSpines = this.evalSpinesScratch;
      }
      hL = this.evaluateHeight(wx - _NORMAL_SAMPLE_EPS_M, wz, evalSpines);
      hR = this.evaluateHeight(wx + _NORMAL_SAMPLE_EPS_M, wz, evalSpines);
      hD = this.evaluateHeight(wx, wz - _NORMAL_SAMPLE_EPS_M, evalSpines);
      hU = this.evaluateHeight(wx, wz + _NORMAL_SAMPLE_EPS_M, evalSpines);
    }

    const span = 2 * _NORMAL_SAMPLE_EPS_M;
    const dHx = (hR - hL) / span;
    const dHz = (hU - hD) / span;
    const invLen = 1 / Math.hypot(-dHx, 1, -dHz);

    out.normalX = -dHx * invLen;
    out.normalY = invLen;
    out.normalZ = -dHz * invLen;
    out.surfaceType =
      !out.onPiste && out.normalY < _ROCK_SLOPE_NORMAL_Y_THRESHOLD ? 'rock' : out.pisteSurfaceType;
  }

  clearTransientRefs(): void {
    this.evalSpinesScratch.length = 0;
    this.interiorSinglePisteSpine = null;
    this.pistePassOut.dominantPisteSpine = null;
    this.pistePassOut.bestProjSpine = null;
    this.macroCache.clearTransientRefs();
    this.stripEvaluator.clearTransientRefs();
  }

  private handleTopologyChange(
    isReset: boolean,
    worldDirtyRects: readonly WorldDirtyRect[],
  ): void {
    this._fieldRevision++;
    this.clearTransientRefs();
    if (isReset) {
      this._dirtyRects.length = 0;
      const spines = this.spineSource.elevationSpines;
      if (spines.length > 0) {
        const b = this.boundsScratch;
        for (let i = 0; i < spines.length; i++) {
          expandSpineBounds(spines[i]!, b, i === 0);
        }
        this._dirtyRects.push({
          minAbsX: b.minX - _MACRO_WIN_OUT_M + this.originOffsetX,
          maxAbsX: b.maxX + _MACRO_WIN_OUT_M + this.originOffsetX,
          minAbsZ: b.minZ - _MACRO_WIN_OUT_M + this.originOffsetZ,
          maxAbsZ: b.maxZ + _MACRO_WIN_OUT_M + this.originOffsetZ,
        });
      }
    } else {
      for (let i = 0; i < worldDirtyRects.length; i++) {
        const r = worldDirtyRects[i]!;
        this.pushDirtyRect(
          r.minX + this.originOffsetX,
          r.maxX + this.originOffsetX,
          r.minZ + this.originOffsetZ,
          r.maxZ + this.originOffsetZ,
        );
      }
    }
    this.clearanceCache.rebuild(this.spineSource.elevationSpines, this._fieldRevision, isReset);
  }

  private pushDirtyRect(
    minAbsX: number,
    maxAbsX: number,
    minAbsZ: number,
    maxAbsZ: number,
  ): void {
    if (this._dirtyRects.length >= _MAX_ACCUMULATED_DIRTY_RECTS) {
      let uMinX = minAbsX;
      let uMaxX = maxAbsX;
      let uMinZ = minAbsZ;
      let uMaxZ = maxAbsZ;
      for (let i = 0; i < this._dirtyRects.length; i++) {
        const cur = this._dirtyRects[i]!;
        if (cur.minAbsX < uMinX) uMinX = cur.minAbsX;
        if (cur.maxAbsX > uMaxX) uMaxX = cur.maxAbsX;
        if (cur.minAbsZ < uMinZ) uMinZ = cur.minAbsZ;
        if (cur.maxAbsZ > uMaxZ) uMaxZ = cur.maxAbsZ;
      }
      this._dirtyRects.length = 0;
      this._dirtyRects.push({
        minAbsX: uMinX,
        maxAbsX: uMaxX,
        minAbsZ: uMinZ,
        maxAbsZ: uMaxZ,
      });
      return;
    }
    this._dirtyRects.push({ minAbsX, maxAbsX, minAbsZ, maxAbsZ });
  }

  private populateEmptyFallback(wx: number, wz: number, out: MountainColumnOut): MountainColumnOut {
    const absX = wx + this.originOffsetX;
    const absZ = wz + this.originOffsetZ;
    out.heightY = _evaluateOuterValleyRim(_OUTER_RIM_END_M, absX, absZ);
    out.macroY = 0;
    out.pisteWeight = 0;
    out.onPiste = false;
    out.pisteSurfaceType = 'powder';
    out.inDivider = false;
    out.dividerMask = 0;
    out.inChasmZone = false;
    out.chasmWipeoutDepth = 0;
    out.chasmRelief = 0;
    out.chasmDepthBelowSpine = 0;
    out.nearestSpineY = 0;
    out.nearestSegmentId = -1;
    out.nearestStageId = DEFAULT_STAGE_ID;
    out.secondaryStageId = null;
    out.secondaryStageWeight = 0;
    out.nearestS = 0;
    out.nearestSignedX = 0;
    out.nearestHalfWidth = 14;
    out.downhillX = 0;
    out.downhillY = 0;
    out.downhillZ = -1;
    return out;
  }

  private internStageId(stageId: string): number {
    const existing = this.stageIdToIndex.get(stageId);
    if (existing !== undefined) return existing;
    if (this._stageIdTable.length >= 256) {
      return 255;
    }
    const nextIdx = this._stageIdTable.length;
    this._stageIdTable.push(stageId);
    this.stageIdToIndex.set(stageId, nextIdx);
    return nextIdx;
  }
}
