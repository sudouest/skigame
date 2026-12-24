import * as THREE from 'three';
import { getStageDef, STAGE_SUNNY_BLUE } from '../../content/stages';
import type { StagePalette } from '../../content/types';
import { clamp, lerp } from '../../core/math';
import {
  createTerrainGridSampleOut,
  TERRAIN_FLAG_IN_CHASM,
  TERRAIN_FLAG_IN_DIVIDER,
  type TerrainFieldView,
  type TerrainGridSampleOut,
} from '../../sim/contracts';
import type { GraphicsUtils } from './graphicsUtils';

export const CLIPMAP_TEX_SIZE = 256;
export const CLIPMAP_TEX_MASK = CLIPMAP_TEX_SIZE - 1;
export const CLIPMAP_COMMITTED_SIZE = 240;
export const CLIPMAP_GUARD_TEXELS = CLIPMAP_TEX_SIZE - CLIPMAP_COMMITTED_SIZE; // 16 total (8 per side)
export const CLIPMAP_GUARD_HALF = CLIPMAP_GUARD_TEXELS >> 1; // 8 texels per side
export const CLIPMAP_PATCH_QUADS = 16;
export const CLIPMAP_LAYERS = 5;
export const CLIPMAP_SPACINGS_M: readonly [number, number, number, number, number] = [
  0.5, 1.0, 2.0, 4.0, 8.0,
];
export const CLIPMAP_LAYER_TEXELS = CLIPMAP_TEX_SIZE * CLIPMAP_TEX_SIZE;
export const CLIPMAP_TOTAL_TEXELS = CLIPMAP_LAYER_TEXELS * CLIPMAP_LAYERS;
export const CLIPMAP_ANCHOR_RECENTER_THRESHOLD_M = 2048;
export const DEFAULT_CLIPMAP_STREAM_BUDGET_MS = 4.0;

/** 1 row/col (256 texels) per strip step keeps single-step latency well within frame budget. */
const MAX_SCROLL_STRIP_STEP = 1;
const REFINE_ROWS_PER_STEP = 1;
const MAX_DIRTY_TEXELS_PER_STEP = CLIPMAP_TEX_SIZE;
const BOOT_EXACT_CORE_TEXELS = 48;
const BOOT_L1_L2_CORE_TEXELS = 24;
const X_SCROLLS_BEFORE_BOUNDS_RESCAN = 16;
/** Max texel lag each layer tolerates before `TerrainClipmap.effectiveRanges[L]` starts shrinking. */
const LAYER_SHRINK_LAG_TEXELS: readonly [number, number, number, number, number] = [
  39, 30, 29, 27, 23,
];
/** Parent lag threshold for ascending cold-boot cascade (prevents ring collapse across 80-600 m jumps without discarding L1 windows on ~64 m hops). */
const CASCADE_BOOT_LAG_TEXELS: readonly [number, number, number, number, number] = [
  128, 72, 32, 28, 24,
];
const COARSE_EMERGENCY_MARGIN_TEXELS = 2;
const L0_URGENT_LAG_TEXELS = 18;
const NEAR_SKIER_REFINE_RADIUS_L0 = 28;
const NEAR_SKIER_REFINE_RADIUS_L1 = 56;
const NEAR_SKIER_REFINE_RADIUS_L2 = 36;
const MAX_DIRTY_RECTS_PER_LAYER = 16;
const MAX_DIRTY_RECT_QUEUE = CLIPMAP_LAYERS * MAX_DIRTY_RECTS_PER_LAYER; // 80
/** Coarse-weighted layer schedule so L4/L3 topology updates drain promptly instead of waiting behind L0-L2 pad spills. */
const DIRTY_LAYER_SCHEDULE: readonly number[] = [4, 3, 4, 2, 4, 3, 4, 1, 0];
const ROW_BITMASK_WORDS_PER_LAYER = CLIPMAP_TEX_SIZE >>> 5; // 8 x Uint32 = 256 bits

type FastSampleGridField = TerrainFieldView & {
  sampleColumnGrid(
    originAbsX: number,
    originAbsZ: number,
    cols: number,
    rows: number,
    stepM: number,
    blockOriginY: number,
    out: TerrainGridSampleOut,
    skipNormals?: boolean,
  ): void;
};

interface ParsedStageColors {
  readonly snow: THREE.Color;
  readonly shadowSnow: THREE.Color;
  readonly bank: THREE.Color;
  readonly ice: THREE.Color;
  readonly powder: THREE.Color;
  readonly cliff: THREE.Color;
  readonly chasmFloor: THREE.Color;
}

interface QueuedDirtyRect {
  layer: number;
  minTx: number;
  maxTx: number;
  minTz: number;
  maxTz: number;
  nextTz: number;
}

const _dividerTint = new THREE.Color('#dbeafe');

/**
 * Converts a linear [0, 1] RGB channel to sRGB [0, 1] before Uint8 quantization
 * for `SRGBColorSpace` textures (`GL_SRGB8_ALPHA8`) so hardware sRGB decode never double-gammas.
 */
export function linearToSRGBChannel(c: number): number {
  if (c <= 0) return 0;
  if (c >= 1) return 1;
  return c < 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

const SRGB_LUT_MAX = 4095;
const LINEAR_TO_SRGB_U8 = (() => {
  const lut = new Uint8Array(SRGB_LUT_MAX + 1);
  for (let i = 0; i <= SRGB_LUT_MAX; i++) {
    lut[i] = Math.round(linearToSRGBChannel(i / SRGB_LUT_MAX) * 255);
  }
  return lut;
})();

function linearToSRGBByte(c: number): number {
  if (c <= 0) return 0;
  if (c >= 1) return 255;
  return LINEAR_TO_SRGB_U8[(c * SRGB_LUT_MAX + 0.5) | 0]!;
}

/**
 * Inverse sRGB transfer (sRGB [0, 1] -> linear [0, 1]), useful for inspection and tests.
 */
export function srgbToLinearChannel(c: number): number {
  if (c <= 0) return 0;
  if (c >= 1) return 1;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function wrapTexel(t: number): number {
  return (t | 0) & CLIPMAP_TEX_MASK;
}

function buildPaletteColors(palette: StagePalette): ParsedStageColors {
  return {
    snow: new THREE.Color(palette.snowColor),
    shadowSnow: new THREE.Color(palette.shadowSnowTint),
    bank: new THREE.Color(palette.bankTint),
    ice: new THREE.Color(palette.iceTint),
    powder: new THREE.Color(palette.powderTint),
    cliff: new THREE.Color(palette.cliffColor),
    chasmFloor: new THREE.Color(palette.chasmFloorColor ?? palette.cliffColor),
  };
}

/** Center-outward row order `[128, 127, 129, 126, ...]` so near-skier rows refine first. */
const REFINEMENT_ROW_ORDER = (() => {
  const order = new Int16Array(CLIPMAP_TEX_SIZE);
  let ptr = 0;
  const mid = CLIPMAP_TEX_SIZE >> 1;
  order[ptr++] = mid;
  for (let d = 1; d <= mid; d++) {
    if (mid - d >= 0) order[ptr++] = mid - d;
    if (mid + d < CLIPMAP_TEX_SIZE) order[ptr++] = mid + d;
  }
  return order;
})();

export interface ClipmapDataStoreOptions {
  readonly nowMs?: () => number;
}

/**
 * Toroidal 5-layer `256 x 256 x 5` `DataArrayTexture` store (~5.00 MiB VRAM) + CPU mirrors
 * for De-Risked Synchronous Option 3A CDLOD terrain:
 * - `heightTex` (`R32F`, `NearestFilter`, `ClampToEdgeWrapping`): `absHeight - clipmapAnchorAbsY`
 * - `normalMaskTex` (`RGBA8`, `LinearFilter`, `RepeatWrapping`): `nx*0.5+0.5, nz*0.5+0.5, pisteWeight, iceWeight`
 * - `albedoTex` (`SRGB8_ALPHA8`, `LinearFilter`, `RepeatWrapping`): sRGB-encoded snow/bank/chasm RGB + linear `powderWeight`
 * - `flowElevTex` (`RGBA8`, `LinearFilter`, `RepeatWrapping`): `flowXZ*0.5+0.5, norm((h - macroY + 40)/80), aoCavity`
 *
 * Strictly obeys `three@0.181.0` WebGL2 rules:
 * - Sets `needsUpdate = true` BEFORE `renderer.initTexture(tex)` on initial upload and `webglcontextrestored`.
 * - Uploads incremental toroidal strips via raw `gl.texSubImage3D` (never `copyTextureToTexture` or scratch `THREE.Texture`s).
 * - Uses ONE shared global `clipmapAnchorAbsY` re-anchored across all 5 layers simultaneously at `> 2048 m`.
 * - Tracks per-layer refined rows in a 256-bit toroidal bitmask so scrolling mid-refinement never skips rows.
 * - Zero texel re-evaluations and zero GPU uploads on fractional `WORLD_REBASED`.
 */
export class ClipmapDataStore {
  readonly heightData: Float32Array;
  readonly normalMaskData: Uint8Array;
  readonly albedoData: Uint8Array;
  readonly flowElevData: Uint8Array;

  readonly heightTex: THREE.DataArrayTexture;
  readonly normalMaskTex: THREE.DataArrayTexture;
  readonly albedoTex: THREE.DataArrayTexture;
  readonly flowElevTex: THREE.DataArrayTexture;

  private readonly nowMs: () => number;
  private readonly defaultColors: ParsedStageColors;
  private readonly stageColorById = new Map<string, ParsedStageColors>();
  private readonly stageColorTable: ParsedStageColors[] = [];
  private stageTableRef: readonly string[] | null = null;
  private stageTableLen = 0;

  // Per-layer toroidal window origins in exact float64 integer texel coordinates
  private readonly absOriginTexelX = new Float64Array(CLIPMAP_LAYERS);
  private readonly absOriginTexelZ = new Float64Array(CLIPMAP_LAYERS);
  private readonly targetMinTexelX = new Float64Array(CLIPMAP_LAYERS);
  private readonly targetMinTexelZ = new Float64Array(CLIPMAP_LAYERS);
  private readonly loadedMinTexelX = new Float64Array(CLIPMAP_LAYERS);
  private readonly loadedMinTexelZ = new Float64Array(CLIPMAP_LAYERS);
  private readonly layerInitialized = new Uint8Array(CLIPMAP_LAYERS);
  private readonly bootedLayersScratch = new Uint8Array(CLIPMAP_LAYERS);
  /** 256-bit toroidal bitmask per layer tracking which modZ rows have exact sampleColumnGrid data. */
  private readonly refinedRowMask = new Uint32Array(CLIPMAP_LAYERS * ROW_BITMASK_WORDS_PER_LAYER);
  private readonly unrefinedRowCount = new Int16Array(CLIPMAP_LAYERS);
  private readonly layerMinRelY = new Float32Array(CLIPMAP_LAYERS);
  private readonly layerMaxRelY = new Float32Array(CLIPMAP_LAYERS);
  private readonly rowMinRelY = new Float32Array(CLIPMAP_LAYERS * CLIPMAP_TEX_SIZE);
  private readonly rowMaxRelY = new Float32Array(CLIPMAP_LAYERS * CLIPMAP_TEX_SIZE);
  private readonly xScrollsSinceTighten = new Uint8Array(CLIPMAP_LAYERS);

  // Lazy hoisted WebGL2 upload batch state (0 per-strip getParameter / pixelStorei calls)
  private glBatchDepth = 0;
  private glBatchStarted = false;
  private glBatchGl: WebGL2RenderingContext | null = null;
  private glBatchPrevBinding: WebGLTexture | null = null;
  private glBatchBoundHandle: WebGLTexture | null = null;
  private glBatchHeightHandle: WebGLTexture | null = null;
  private glBatchNmHandle: WebGLTexture | null = null;
  private glBatchAlbHandle: WebGLTexture | null = null;
  private glBatchFeHandle: WebGLTexture | null = null;

  // Pre-allocated scratch buffers (zero hot-loop heap allocations)
  private readonly coarse17Scratch: TerrainGridSampleOut = createTerrainGridSampleOut(17, 17);
  private readonly bootCoreScratch: TerrainGridSampleOut = createTerrainGridSampleOut(
    BOOT_EXACT_CORE_TEXELS,
    BOOT_EXACT_CORE_TEXELS,
  );
  private readonly stripScratch: TerrainGridSampleOut = createTerrainGridSampleOut(
    CLIPMAP_TEX_SIZE,
    MAX_SCROLL_STRIP_STEP,
  );
  private readonly scratchFloatUpload = new Float32Array(CLIPMAP_LAYER_TEXELS);
  private readonly scratchRgbaUpload = new Uint8Array(CLIPMAP_LAYER_TEXELS * 4);
  private readonly dirtyQueue: QueuedDirtyRect[] = [];
  private dirtyQueueCount = 0;
  private framesSinceDirtyWork = 0;
  private nextDirtyLayerCursor = 0;
  private nextRefineLayerCursor = 1;

  private _anchorAbsY = 0;
  private anchorInitialized = false;
  private gpuInitialized = false;
  private lastWorldSeed = -1;
  private lastFieldRevision = -1;

  // Telemetry / verification counters
  private _gpuUploadCount = 0;
  private _fullUploadCount = 0;
  private _dirtyStripUploadCount = 0;
  private _texelsEvaluatedCount = 0;
  private _reanchorCount = 0;

  constructor(gfx: GraphicsUtils, options: ClipmapDataStoreOptions = {}) {
    this.nowMs = options.nowMs ?? (() => performance.now());
    this.defaultColors = buildPaletteColors(STAGE_SUNNY_BLUE.palette);

    this.heightData = new Float32Array(CLIPMAP_TOTAL_TEXELS);
    this.normalMaskData = new Uint8Array(CLIPMAP_TOTAL_TEXELS * 4);
    this.albedoData = new Uint8Array(CLIPMAP_TOTAL_TEXELS * 4);
    this.flowElevData = new Uint8Array(CLIPMAP_TOTAL_TEXELS * 4);

    // Initialize neutral defaults so even before first sync, normals are +Y and AO is 1.0
    for (let i = 0; i < CLIPMAP_TOTAL_TEXELS; i++) {
      const o4 = i * 4;
      this.normalMaskData[o4] = 128;
      this.normalMaskData[o4 + 1] = 128;
      this.normalMaskData[o4 + 2] = 0;
      this.normalMaskData[o4 + 3] = 0;

      this.albedoData[o4] = 248;
      this.albedoData[o4 + 1] = 251;
      this.albedoData[o4 + 2] = 255;
      this.albedoData[o4 + 3] = 255;

      this.flowElevData[o4] = 128;
      this.flowElevData[o4 + 1] = 0;
      this.flowElevData[o4 + 2] = 128;
      this.flowElevData[o4 + 3] = 212; // ~1.0 AO
    }

    const makeArrayTex = (
      data: Float32Array | Uint8Array,
      name: string,
      format: THREE.PixelFormat,
      type: THREE.TextureDataType,
      filter: THREE.MagnificationTextureFilter,
      wrap: THREE.Wrapping,
      colorSpace: THREE.ColorSpace,
    ): THREE.DataArrayTexture => {
      const tex = new THREE.DataArrayTexture(data, CLIPMAP_TEX_SIZE, CLIPMAP_TEX_SIZE, CLIPMAP_LAYERS);
      tex.name = name;
      tex.format = format;
      tex.type = type;
      tex.minFilter = filter;
      tex.magFilter = filter;
      tex.wrapS = wrap;
      tex.wrapT = wrap;
      tex.generateMipmaps = false;
      tex.colorSpace = colorSpace;
      tex.unpackAlignment = 1;
      gfx.markAsCache(tex, name);
      return tex;
    };

    this.heightTex = makeArrayTex(this.heightData, 'ClipmapHeightArrayTex', THREE.RedFormat, THREE.FloatType, THREE.NearestFilter, THREE.ClampToEdgeWrapping, THREE.NoColorSpace);
    this.normalMaskTex = makeArrayTex(this.normalMaskData, 'ClipmapNormalMaskArrayTex', THREE.RGBAFormat, THREE.UnsignedByteType, THREE.LinearFilter, THREE.RepeatWrapping, THREE.NoColorSpace);
    this.albedoTex = makeArrayTex(this.albedoData, 'ClipmapAlbedoArrayTex', THREE.RGBAFormat, THREE.UnsignedByteType, THREE.LinearFilter, THREE.RepeatWrapping, THREE.SRGBColorSpace);
    this.flowElevTex = makeArrayTex(this.flowElevData, 'ClipmapFlowElevArrayTex', THREE.RGBAFormat, THREE.UnsignedByteType, THREE.LinearFilter, THREE.RepeatWrapping, THREE.NoColorSpace);

    for (let i = 0; i < MAX_DIRTY_RECT_QUEUE; i++) {
      this.dirtyQueue.push({ layer: 0, minTx: 0, maxTx: 0, minTz: 0, maxTz: 0, nextTz: 0 });
    }

    for (let L = 0; L < CLIPMAP_LAYERS; L++) {
      this.layerMinRelY[L] = -120;
      this.layerMaxRelY[L] = 120;
      this.unrefinedRowCount[L] = CLIPMAP_TEX_SIZE;
    }
    this.rowMinRelY.fill(-120);
    this.rowMaxRelY.fill(120);
  }

  get clipmapAnchorAbsY(): number {
    return this._anchorAbsY;
  }

  get gpuUploadCount(): number {
    return this._gpuUploadCount;
  }

  get fullUploadCount(): number {
    return this._fullUploadCount;
  }

  get dirtyStripUploadCount(): number {
    return this._dirtyStripUploadCount;
  }

  get texelsEvaluatedCount(): number {
    return this._texelsEvaluatedCount;
  }

  get reanchorCount(): number {
    return this._reanchorCount;
  }

  get isGpuInitialized(): boolean {
    return this.gpuInitialized;
  }

  get queuedDirtyRectCount(): number {
    return this.dirtyQueueCount;
  }

  get pendingWorkCount(): number {
    let total = this.dirtyQueueCount;
    for (let L = 0; L < CLIPMAP_LAYERS; L++) {
      if (!this.layerInitialized[L]) {
        total += CLIPMAP_TEX_SIZE;
        continue;
      }
      total += Math.abs(this.targetMinTexelX[L]! - this.loadedMinTexelX[L]!);
      total += Math.abs(this.targetMinTexelZ[L]! - this.loadedMinTexelZ[L]!);
      total += Math.max(0, this.unrefinedRowCount[L]!);
    }
    return total;
  }

  isLayerInitialized(layer: number): boolean {
    return this.layerInitialized[layer]! !== 0;
  }

  getUnrefinedRowCount(layer: number): number {
    return this.unrefinedRowCount[layer]!;
  }

  isToroidalRowRefined(layer: number, absTz: number): boolean {
    const modZ = wrapTexel(absTz);
    const word = this.refinedRowMask[layer * ROW_BITMASK_WORDS_PER_LAYER + (modZ >>> 5)]!;
    return (word & (1 << (modZ & 31))) !== 0;
  }

  getAbsOriginTexelX(layer: number): number {
    return this.absOriginTexelX[layer]!;
  }

  getAbsOriginTexelZ(layer: number): number {
    return this.absOriginTexelZ[layer]!;
  }

  getLoadedMinTexelX(layer: number): number {
    return this.loadedMinTexelX[layer]!;
  }

  getLoadedMinTexelZ(layer: number): number {
    return this.loadedMinTexelZ[layer]!;
  }

  getLayerMinRelY(layer: number): number {
    return this.layerMinRelY[layer]!;
  }

  getLayerMaxRelY(layer: number): number {
    return this.layerMaxRelY[layer]!;
  }

  getCommittedHalfSpanM(layer: number): number {
    return CLIPMAP_COMMITTED_SIZE * 0.5 * CLIPMAP_SPACINGS_M[layer]!;
  }

  /**
   * Returns true iff the inclusive texel rectangle `[minTx..maxTx] x [minTz..maxTz]`
   * lies strictly inside the committed non-apron domain of layer `L`.
   */
  isRectCommitted(
    layer: number,
    minTx: number,
    maxTx: number,
    minTz: number,
    maxTz: number,
  ): boolean {
    if (!this.layerInitialized[layer]) return false;
    const loX = this.loadedMinTexelX[layer]! + CLIPMAP_GUARD_HALF;
    const hiX = this.loadedMinTexelX[layer]! + CLIPMAP_TEX_SIZE - CLIPMAP_GUARD_HALF - 1;
    const loZ = this.loadedMinTexelZ[layer]! + CLIPMAP_GUARD_HALF;
    const hiZ = this.loadedMinTexelZ[layer]! + CLIPMAP_TEX_SIZE - CLIPMAP_GUARD_HALF - 1;
    return minTx >= loX && maxTx <= hiX && minTz >= loZ && maxTz <= hiZ;
  }

  /**
   * Reads the absolute world height stored in layer `L`'s CPU mirror at integer texel `(absTx, absTz)`.
   */
  sampleMirrorHeightAbs(layer: number, absTx: number, absTz: number): number {
    const idx =
      layer * CLIPMAP_LAYER_TEXELS + wrapTexel(absTz) * CLIPMAP_TEX_SIZE + wrapTexel(absTx);
    return this.heightData[idx]! + this._anchorAbsY;
  }

  /**
   * Bilinearly samples the absolute world height from layer `L`'s CPU mirror at `(absX, absZ)`.
   */
  sampleMirrorHeightBilinearAbs(layer: number, absX: number, absZ: number): number {
    const invS = 1 / CLIPMAP_SPACINGS_M[layer]!;
    const fx = absX * invS;
    const fz = absZ * invS;
    const tx0 = Math.floor(fx);
    const tz0 = Math.floor(fz);
    const u = fx - tx0;
    const v = fz - tz0;

    const h00 = this.sampleMirrorHeightAbs(layer, tx0, tz0);
    const h10 = this.sampleMirrorHeightAbs(layer, tx0 + 1, tz0);
    const h01 = this.sampleMirrorHeightAbs(layer, tx0, tz0 + 1);
    const h11 = this.sampleMirrorHeightAbs(layer, tx0 + 1, tz0 + 1);
    const hA = h00 + (h10 - h00) * u;
    const hB = h01 + (h11 - h01) * u;
    return hA + (hB - hA) * v;
  }

  /**
   * Returns true iff L0 CPU mirror is initialized, matches `worldSeed` and `fieldRevision`,
   * and has no pending L0 dirty invalidations queued.
   */
  isL0MirrorSynced(worldSeed: number, fieldRevision: number): boolean {
    if (
      !this.layerInitialized[0] ||
      this.lastWorldSeed !== worldSeed ||
      this.lastFieldRevision !== fieldRevision
    ) {
      return false;
    }
    for (let i = 0; i < this.dirtyQueueCount; i++) {
      if (this.dirtyQueue[i]!.layer === 0) return false;
    }
    return true;
  }

  /**
   * Bilinearly samples L0 CPU mirror height at absolute `(absX, absZ)` when the surrounding
   * 2x2 texel footprint is committed and refined. Returns `NaN` if unrefined/uncommitted.
   * Caller should pre-check `isL0MirrorSynced(field.worldSeed, field.fieldRevision)` once per frame.
   */
  trySampleRefinedL0HeightAbs(absX: number, absZ: number): number {
    const fx = absX * 2; // 1 / CLIPMAP_SPACINGS_M[0] (0.5 m)
    const fz = absZ * 2;
    const tx0 = Math.floor(fx);
    const tz0 = Math.floor(fz);
    if (
      !this.isRectCommitted(0, tx0, tx0 + 1, tz0, tz0 + 1) ||
      !this.isToroidalRowRefined(0, tz0) ||
      !this.isToroidalRowRefined(0, tz0 + 1)
    ) {
      return Number.NaN;
    }
    const u = fx - tx0;
    const v = fz - tz0;
    const h00 = this.sampleMirrorHeightAbs(0, tx0, tz0);
    const h10 = this.sampleMirrorHeightAbs(0, tx0 + 1, tz0);
    const h01 = this.sampleMirrorHeightAbs(0, tx0, tz0 + 1);
    const h11 = this.sampleMirrorHeightAbs(0, tx0 + 1, tz0 + 1);
    const hA = h00 + (h10 - h00) * u;
    const hB = h01 + (h11 - h01) * u;
    return hA + (hB - hA) * v;
  }

  /**
   * Reads the quantized sRGB [0..255] RGB + linear alpha from layer `L`'s `albedoData` mirror.
   */
  readMirrorAlbedoBytes(
    layer: number,
    absTx: number,
    absTz: number,
    out: [number, number, number, number],
  ): [number, number, number, number] {
    const o4 =
      (layer * CLIPMAP_LAYER_TEXELS + wrapTexel(absTz) * CLIPMAP_TEX_SIZE + wrapTexel(absTx)) * 4;
    out[0] = this.albedoData[o4]!;
    out[1] = this.albedoData[o4 + 1]!;
    out[2] = this.albedoData[o4 + 2]!;
    out[3] = this.albedoData[o4 + 3]!;
    return out;
  }

  /**
   * Marks all layers uninitialized so the next `update()` cold-boots cleanly on sim reset.
   */
  reset(): void {
    this.layerInitialized.fill(0);
    this.refinedRowMask.fill(0);
    this.unrefinedRowCount.fill(CLIPMAP_TEX_SIZE);
    this.dirtyQueueCount = 0;
    this.framesSinceDirtyWork = 0;
    this.nextDirtyLayerCursor = 0;
    this.nextRefineLayerCursor = 1;
    this.anchorInitialized = false;
    this.lastWorldSeed = -1;
    this.lastFieldRevision = -1;
    for (let L = 0; L < CLIPMAP_LAYERS; L++) {
      this.layerMinRelY[L] = -120;
      this.layerMaxRelY[L] = 120;
    }
    this.rowMinRelY.fill(-120);
    this.rowMaxRelY.fill(120);
    this.xScrollsSinceTighten.fill(0);
  }

  /**
   * Restores all 4 GPU `DataArrayTexture`s instantaneously from CPU mirrors after `webglcontextrestored`
   * without re-evaluating any terrain samples.
   */
  handleContextRestored(renderer: THREE.WebGLRenderer | null): void {
    this.gpuInitialized = false;
    if (renderer) {
      this.ensureGpuTexturesInitialized(renderer);
    }
  }

  /**
   * Explicitly allocates/uploads all 4 `DataArrayTexture`s using `needsUpdate = true` BEFORE
   * `renderer.initTexture(tex)` (mandatory `three@0.181.0` `#21` S1 guard).
   */
  ensureGpuTexturesInitialized(renderer: THREE.WebGLRenderer | null): void {
    if (!renderer || this.gpuInitialized) return;
    this.heightTex.needsUpdate = true;
    renderer.initTexture(this.heightTex);
    this.normalMaskTex.needsUpdate = true;
    renderer.initTexture(this.normalMaskTex);
    this.albedoTex.needsUpdate = true;
    renderer.initTexture(this.albedoTex);
    this.flowElevTex.needsUpdate = true;
    renderer.initTexture(this.flowElevTex);
    this.gpuInitialized = true;
    this._fullUploadCount++;
    this._gpuUploadCount += 4;
  }

  /**
   * Synchronizes all 5 toroidal clipmap rings against `(focusX, focusY, focusZ)` and `terrainField`:
   * - Zero texel evaluations & zero GPU uploads when `(absFocusX, absFocusZ)` stays inside its snapped
   *   16-texel cell (including across fractional `WORLD_REBASED`!).
   * - Re-anchors ONE global `clipmapAnchorAbsY` across all 5 layers if `|focusAbsY - anchor| > 2048 m`.
   * - Invalidates only clipped dirty rects on `fieldRevision` bumps (preserving non-booted layers on
   *   partial teleports) and calls `ackDirtyRects()`.
   * - Streams newly revealed 1-row/1-col strips and center-outward bitmask refinement within `budgetMs`.
   */
  update(
    terrainField: TerrainFieldView,
    focusX: number,
    focusY: number,
    focusZ: number,
    renderer: THREE.WebGLRenderer | null,
    budgetMs = DEFAULT_CLIPMAP_STREAM_BUDGET_MS,
  ): void {
    const startMs = this.nowMs();
    const clampedBudgetMs = Math.max(0.5, budgetMs);

    this.syncStageColorTable(terrainField.stageIdTable);

    if (this.lastWorldSeed !== -1 && terrainField.worldSeed !== this.lastWorldSeed) {
      this.reset();
    }
    this.lastWorldSeed = terrainField.worldSeed;

    const absFocusX = focusX + terrainField.originOffsetX;
    const absFocusY = focusY + terrainField.originOffsetY;
    const absFocusZ = focusZ + terrainField.originOffsetZ;

    // 1. Compute exact float64 16-texel snapped ring origins for all 5 layers
    for (let L = 0; L < CLIPMAP_LAYERS; L++) {
      const s = CLIPMAP_SPACINGS_M[L]!;
      const snapSpanM = CLIPMAP_PATCH_QUADS * s;
      const originTx = Math.floor(absFocusX / snapSpanM) * CLIPMAP_PATCH_QUADS;
      const originTz = Math.floor(absFocusZ / snapSpanM) * CLIPMAP_PATCH_QUADS;
      this.absOriginTexelX[L] = originTx;
      this.absOriginTexelZ[L] = originTz;
      // Center the 256-texel window on [originTx + 8] so focus stays within [-8, +8] texels of center
      this.targetMinTexelX[L] = originTx - 120;
      this.targetMinTexelZ[L] = originTz - 120;
    }

    // 2. Decide cold-boot / teleport layers (with ascending L0 -> L1 -> L2 -> L3 -> L4 cascade)
    //    BEFORE re-anchoring so full teleports skip redundant 327k-float height scans & uploads!
    let bootedCount = 0;
    this.bootedLayersScratch.fill(0);
    for (let L = 0; L < CLIPMAP_LAYERS; L++) {
      const dx = Math.abs(this.targetMinTexelX[L]! - this.loadedMinTexelX[L]!);
      const dz = Math.abs(this.targetMinTexelZ[L]! - this.loadedMinTexelZ[L]!);
      if (!this.layerInitialized[L] || dx >= 128 || dz >= 128) {
        this.bootedLayersScratch[L] = 1;
        bootedCount++;
      }
    }
    for (let L = 0; L < CLIPMAP_LAYERS - 1; L++) {
      if (this.bootedLayersScratch[L] === 1 && this.bootedLayersScratch[L + 1] === 0) {
        const lagX = Math.abs(this.targetMinTexelX[L + 1]! - this.loadedMinTexelX[L + 1]!);
        const lagZ = Math.abs(this.targetMinTexelZ[L + 1]! - this.loadedMinTexelZ[L + 1]!);
        const lag = lagX > lagZ ? lagX : lagZ;
        if (lag >= CASCADE_BOOT_LAG_TEXELS[L + 1]!) {
          this.bootedLayersScratch[L + 1] = 1;
          bootedCount++;
        }
      }
    }

    this.beginGlUploadBatch();
    try {
      // 3. Maintain ONE shared global clipmapAnchorAbsY across all 5 layers
      if (!this.anchorInitialized) {
        const groundY = terrainField.evaluateHeight(focusX, focusZ) + terrainField.originOffsetY;
        this._anchorAbsY = Math.round(Number.isFinite(groundY) ? groundY : absFocusY);
        this.anchorInitialized = true;
      } else if (Math.abs(absFocusY - this._anchorAbsY) > CLIPMAP_ANCHOR_RECENTER_THRESHOLD_M) {
        const newAnchorY = Math.round(absFocusY);
        if (bootedCount === CLIPMAP_LAYERS) {
          this._anchorAbsY = newAnchorY;
          this._reanchorCount++;
        } else {
          this.reanchorAllLayers(
            newAnchorY,
            renderer,
            bootedCount > 0 ? this.bootedLayersScratch : null,
          );
        }
      }

      if (bootedCount > 0) {
        for (let L = 0; L < CLIPMAP_LAYERS; L++) {
          if (!this.bootedLayersScratch[L]) continue;
          this.coldSeedLayer(L, terrainField);
          // Stamp exact near-skier core on L0 (48x48) and L1/L2 (24x24); L3/L4 refine progressively
          this.fillBootExactCore(L, terrainField);
        }

        // Remove stale dirty rects ONLY for layers that just cold-booted; preserve & ingest for un-booted layers!
        this.pruneDirtyQueueForLayers(this.bootedLayersScratch);
        if (this.lastFieldRevision !== -1 && terrainField.fieldRevision !== this.lastFieldRevision) {
          this.ingestDirtyRects(terrainField, this.bootedLayersScratch);
        }
        this.lastFieldRevision = terrainField.fieldRevision;
        terrainField.ackDirtyRects();

        if (renderer) {
          if (!this.gpuInitialized) {
            this.ensureGpuTexturesInitialized(renderer);
          } else {
            for (let L = 0; L < CLIPMAP_LAYERS; L++) {
              if (!this.bootedLayersScratch[L]) continue;
              this.uploadToroidalRect(
                renderer,
                L,
                this.loadedMinTexelX[L]!,
                this.loadedMinTexelZ[L]!,
                CLIPMAP_TEX_SIZE,
                CLIPMAP_TEX_SIZE,
                false,
              );
            }
          }
        }
        return;
      }

      // Ensure GPU textures exist if renderer just became available
      if (renderer && !this.gpuInitialized) {
        this.ensureGpuTexturesInitialized(renderer);
      }

      // 4. Handle TerrainFieldView.fieldRevision & dirtyRects invalidation
      if (terrainField.fieldRevision !== this.lastFieldRevision) {
        this.ingestDirtyRects(terrainField, null);
        this.lastFieldRevision = terrainField.fieldRevision;
        terrainField.ackDirtyRects();
      }

      let didAnyWork = false;
      let dirtySlicesThisFrame = 0;
      let coarseDribbleUsed = 0;
      const hasBudget = (): boolean => !didAnyWork || this.nowMs() - startMs < clampedBudgetMs;

      // 5. Anti-pileup 1-strip-per-iteration budget scheduler:
      while (hasBudget()) {
        // (1a) STRICT emergency coarse-pyramid protection (L4 -> L1): L0 can NEVER preempt this!
        let urgentCoarseLayer = -1;
        for (let L = CLIPMAP_LAYERS - 1; L >= 1; L--) {
          const lagX = Math.abs(this.targetMinTexelX[L]! - this.loadedMinTexelX[L]!);
          const lagZ = Math.abs(this.targetMinTexelZ[L]! - this.loadedMinTexelZ[L]!);
          const lag = lagX > lagZ ? lagX : lagZ;
          if (lag >= LAYER_SHRINK_LAG_TEXELS[L]! - COARSE_EMERGENCY_MARGIN_TEXELS) {
            urgentCoarseLayer = L;
            break;
          }
        }
        if (urgentCoarseLayer !== -1) {
          this.scrollLayerOneStrip(urgentCoarseLayer, terrainField, renderer);
          didAnyWork = true;
          coarseDribbleUsed++;
          continue;
        }

        // (1b) Smooth coarse dribble (1-2 strips/frame) so 16-texel snaps drain steadily without piling up!
        let totalCoarseLag = 0;
        let bestCoarse = -1;
        let bestPressure = 0;
        for (let L = CLIPMAP_LAYERS - 1; L >= 1; L--) {
          const lagX = Math.abs(this.targetMinTexelX[L]! - this.loadedMinTexelX[L]!);
          const lagZ = Math.abs(this.targetMinTexelZ[L]! - this.loadedMinTexelZ[L]!);
          const lag = lagX > lagZ ? lagX : lagZ;
          if (lag === 0) continue;
          totalCoarseLag += lagX + lagZ;
          const pressure = lag / LAYER_SHRINK_LAG_TEXELS[L]!;
          if (pressure > bestPressure) {
            bestPressure = pressure;
            bestCoarse = L;
          }
        }
        const dribbleCap = totalCoarseLag > 24 ? 2 : 1;
        if (bestCoarse !== -1 && coarseDribbleUsed < dribbleCap) {
          this.scrollLayerOneStrip(bestCoarse, terrainField, renderer);
          didAnyWork = true;
          coarseDribbleUsed++;
          continue;
        }

        // (1c) Anti-starvation dirty-rect guarantee if queued >= 2 frames
        if (this.dirtyQueueCount > 0 && dirtySlicesThisFrame === 0 && this.framesSinceDirtyWork >= 2) {
          this.stepDirtyRectQueue(terrainField, renderer, absFocusX, absFocusZ);
          didAnyWork = true;
          dirtySlicesThisFrame++;
          this.framesSinceDirtyWork = 0;
          continue;
        }

        // (1d) Urgent near-field L0 scroll before L0 approaches its 39-texel shrink threshold
        const l0LagX = Math.abs(this.targetMinTexelX[0]! - this.loadedMinTexelX[0]!);
        const l0LagZ = Math.abs(this.targetMinTexelZ[0]! - this.loadedMinTexelZ[0]!);
        if (Math.max(l0LagX, l0LagZ) >= L0_URGENT_LAG_TEXELS) {
          this.scrollLayerOneStrip(0, terrainField, renderer);
          didAnyWork = true;
          continue;
        }

        // (2) Up to 3 coarse-weighted dirty-rect slices per frame before steady scrolling so L3/L4 never lag
        if (this.dirtyQueueCount > 0 && dirtySlicesThisFrame < 3) {
          this.stepDirtyRectQueue(terrainField, renderer, absFocusX, absFocusZ);
          didAnyWork = true;
          dirtySlicesThisFrame++;
          this.framesSinceDirtyWork = 0;
          continue;
        }

        // (3) Near-skier exact-row guard on L0 (±14 m) before steady outer-edge scrolling
        if (
          this.unrefinedRowCount[0]! > 0 &&
          this.stepRefineNearSkierRow(0, absFocusZ, NEAR_SKIER_REFINE_RADIUS_L0, terrainField, renderer)
        ) {
          didAnyWork = true;
          continue;
        }

        // (4) Steady coarsest-first scroll drain (L4 -> L3 -> L2 -> L1 -> L0)
        let steadyScrollLayer = -1;
        for (let L = CLIPMAP_LAYERS - 1; L >= 0; L--) {
          if (
            this.loadedMinTexelZ[L]! !== this.targetMinTexelZ[L]! ||
            this.loadedMinTexelX[L]! !== this.targetMinTexelX[L]!
          ) {
            steadyScrollLayer = L;
            break;
          }
        }
        if (steadyScrollLayer !== -1) {
          this.scrollLayerOneStrip(steadyScrollLayer, terrainField, renderer);
          didAnyWork = true;
          continue;
        }

        // (5) Drain remaining dirty rects
        if (this.dirtyQueueCount > 0) {
          this.stepDirtyRectQueue(terrainField, renderer, absFocusX, absFocusZ);
          didAnyWork = true;
          dirtySlicesThisFrame++;
          this.framesSinceDirtyWork = 0;
          continue;
        }

        // (6a) Near-field L1 & L2 exact-row bands (±56 m / ±72 m) keeping nearby presents & landmarks exact
        if (
          this.unrefinedRowCount[1]! > 0 &&
          this.stepRefineNearSkierRow(1, absFocusZ, NEAR_SKIER_REFINE_RADIUS_L1, terrainField, renderer)
        ) {
          didAnyWork = true;
          continue;
        }
        if (
          this.unrefinedRowCount[2]! > 0 &&
          this.stepRefineNearSkierRow(2, absFocusZ, NEAR_SKIER_REFINE_RADIUS_L2, terrainField, renderer)
        ) {
          didAnyWork = true;
          continue;
        }

        // (6b) Progressive skier-centered refinement: drain L0 first, then round-robin L1..L4 so L4 never starves
        let refinedAny = false;
        if (this.unrefinedRowCount[0]! > 0) {
          this.stepRefineLayer(0, absFocusZ, terrainField, renderer);
          didAnyWork = true;
          refinedAny = true;
        } else {
          const coarseCount = CLIPMAP_LAYERS - 1;
          for (let k = 0; k < coarseCount; k++) {
            const L = 1 + ((this.nextRefineLayerCursor - 1 + k) % coarseCount);
            if (this.unrefinedRowCount[L]! > 0) {
              this.stepRefineLayer(L, absFocusZ, terrainField, renderer);
              this.nextRefineLayerCursor = 1 + ((L - 1 + 1) % coarseCount);
              didAnyWork = true;
              refinedAny = true;
              break;
            }
          }
        }
        if (!refinedAny) {
          break;
        }
      }

      if (this.dirtyQueueCount > 0 && dirtySlicesThisFrame === 0) {
        this.framesSinceDirtyWork++;
      } else if (this.dirtyQueueCount === 0) {
        this.framesSinceDirtyWork = 0;
      }
    } finally {
      this.endGlUploadBatch();
    }
  }

  /**
   * Scrolls a single 1-row or 1-col toroidal strip on `layer`, choosing whichever axis (Z or X)
   * currently has greater texel lag so neither axis can fall behind during diagonal skiing.
   */
  private scrollLayerOneStrip(
    layer: number,
    terrainField: TerrainFieldView,
    renderer: THREE.WebGLRenderer | null,
  ): void {
    const lagZ = Math.abs(this.targetMinTexelZ[layer]! - this.loadedMinTexelZ[layer]!);
    const lagX = Math.abs(this.targetMinTexelX[layer]! - this.loadedMinTexelX[layer]!);
    if (lagZ >= lagX && lagZ > 0) {
      this.scrollLayerZ(layer, terrainField, renderer);
    } else if (lagX > 0) {
      this.scrollLayerX(layer, terrainField, renderer);
    }
  }

  /**
   * Synchronously fills an exact texel rectangle `[minTx, minTx + cols) x [minTz, minTz + rows)`
   * in layer `L` via `terrainField.sampleColumnGrid`, updates Laplacian AO, and uploads to GPU.
   */
  fillRectExact(
    layer: number,
    minTx: number,
    minTz: number,
    cols: number,
    rows: number,
    terrainField: TerrainFieldView,
    renderer: THREE.WebGLRenderer | null,
  ): void {
    if (cols <= 0 || rows <= 0) return;
    this.syncStageColorTable(terrainField.stageIdTable);

    const s = CLIPMAP_SPACINGS_M[layer]!;
    const clampedCols = Math.min(cols, CLIPMAP_TEX_SIZE);
    const maxBatchRows = Math.max(1, Math.floor(MAX_DIRTY_TEXELS_PER_STEP / clampedCols));

    for (let rOff = 0; rOff < rows; rOff += maxBatchRows) {
      const batchRows = Math.min(maxBatchRows, rows - rOff);
      const tz0 = minTz + rOff;
      (terrainField as FastSampleGridField).sampleColumnGrid(
        minTx * s,
        tz0 * s,
        clampedCols,
        batchRows,
        s,
        this._anchorAbsY,
        this.stripScratch,
        true,
      );
      this._texelsEvaluatedCount += clampedCols * batchRows;
      this.writeGridToMirror(layer, minTx, tz0, clampedCols, batchRows, this.stripScratch, true);
      if (clampedCols === CLIPMAP_TEX_SIZE) {
        for (let r = 0; r < batchRows; r++) {
          this.markRowRefined(layer, wrapTexel(tz0 + r));
        }
      }
    }

    this.recomputeLaplacianAoAndNormalsRect(
      layer,
      minTx - 1,
      minTz - 1,
      clampedCols + 2,
      rows + 2,
      true,
    );
    this.beginGlUploadBatch();
    try {
      this.uploadToroidalRect(
        renderer,
        layer,
        minTx - 1,
        minTz - 1,
        Math.min(CLIPMAP_TEX_SIZE, clampedCols + 2),
        Math.min(CLIPMAP_TEX_SIZE, rows + 2),
        false,
      );
    } finally {
      this.endGlUploadBatch();
    }
  }

  private bakeAndUploadToroidalRect(
    layer: number,
    minTx: number,
    minTz: number,
    cols: number,
    rows: number,
    gridScratch: TerrainGridSampleOut,
    terrainField: TerrainFieldView,
    renderer: THREE.WebGLRenderer | null,
    markRefined: boolean,
    padX: number,
    padZ: number,
    upload: boolean,
  ): void {
    const s = CLIPMAP_SPACINGS_M[layer]!;
    (terrainField as FastSampleGridField).sampleColumnGrid(
      minTx * s,
      minTz * s,
      cols,
      rows,
      s,
      this._anchorAbsY,
      gridScratch,
      true,
    );
    this._texelsEvaluatedCount += cols * rows;
    this.writeGridToMirror(layer, minTx, minTz, cols, rows, gridScratch, true);
    if (markRefined && cols === CLIPMAP_TEX_SIZE) {
      for (let r = 0; r < rows; r++) {
        this.markRowRefined(layer, wrapTexel(minTz + r));
      }
    }

    const loX = this.loadedMinTexelX[layer]!;
    const hiX = loX + CLIPMAP_TEX_SIZE - 1;
    const loZ = this.loadedMinTexelZ[layer]!;
    const hiZ = loZ + CLIPMAP_TEX_SIZE - 1;
    const upMinX = padX > 0 ? Math.max(loX, minTx - padX) : minTx;
    const upMaxX = padX > 0 ? Math.min(hiX, minTx + cols - 1 + padX) : minTx + cols - 1;
    const upMinZ = padZ > 0 ? Math.max(loZ, minTz - padZ) : minTz;
    const upMaxZ = padZ > 0 ? Math.min(hiZ, minTz + rows - 1 + padZ) : minTz + rows - 1;
    const upCols = upMaxX - upMinX + 1;
    const upRows = upMaxZ - upMinZ + 1;
    this.recomputeLaplacianAoAndNormalsRect(layer, upMinX, upMinZ, upCols, upRows, true);
    if (upload) {
      this.uploadToroidalRect(renderer, layer, upMinX, upMinZ, upCols, upRows, false);
    }
  }

  private clearRefinedRowsForLayer(layer: number): void {
    const base = layer * ROW_BITMASK_WORDS_PER_LAYER;
    for (let w = 0; w < ROW_BITMASK_WORDS_PER_LAYER; w++) {
      this.refinedRowMask[base + w] = 0;
    }
    this.unrefinedRowCount[layer] = CLIPMAP_TEX_SIZE;
  }

  private markRowRefined(layer: number, modZ: number): void {
    const wordIdx = layer * ROW_BITMASK_WORDS_PER_LAYER + (modZ >>> 5);
    const bit = 1 << (modZ & 31);
    const prev = this.refinedRowMask[wordIdx]!;
    if ((prev & bit) === 0) {
      this.refinedRowMask[wordIdx] = prev | bit;
      this.unrefinedRowCount[layer] = Math.max(0, this.unrefinedRowCount[layer]! - 1);
    }
  }

  private reanchorAllLayers(
    newAnchorAbsY: number,
    renderer: THREE.WebGLRenderer | null,
    skipLayersMask: Uint8Array | null = null,
  ): void {
    const deltaY = this._anchorAbsY - newAnchorAbsY;
    this._anchorAbsY = newAnchorAbsY;
    this._reanchorCount++;

    const heights = this.heightData;
    for (let L = 0; L < CLIPMAP_LAYERS; L++) {
      if (skipLayersMask && skipLayersMask[L]) continue;
      const layerStart = L * CLIPMAP_LAYER_TEXELS;
      const layerEnd = layerStart + CLIPMAP_LAYER_TEXELS;
      for (let i = layerStart; i < layerEnd; i++) {
        heights[i] = heights[i]! + deltaY;
      }
      this.layerMinRelY[L] = this.layerMinRelY[L]! + deltaY;
      this.layerMaxRelY[L] = this.layerMaxRelY[L]! + deltaY;
      const rowBase = L * CLIPMAP_TEX_SIZE;
      for (let r = 0; r < CLIPMAP_TEX_SIZE; r++) {
        this.rowMinRelY[rowBase + r] = this.rowMinRelY[rowBase + r]! + deltaY;
        this.rowMaxRelY[rowBase + r] = this.rowMaxRelY[rowBase + r]! + deltaY;
      }
    }

    if (renderer) {
      if (!this.gpuInitialized) {
        this.ensureGpuTexturesInitialized(renderer);
      } else {
        this.beginGlUploadBatch();
        try {
          for (let L = 0; L < CLIPMAP_LAYERS; L++) {
            if (skipLayersMask && skipLayersMask[L]) continue;
            this.uploadToroidalRect(renderer, L, 0, 0, CLIPMAP_TEX_SIZE, CLIPMAP_TEX_SIZE, true);
          }
        } finally {
          this.endGlUploadBatch();
        }
      }
    }
  }

  /**
   * Evaluates a 17x17 coarse grid (hitting every 16-texel patch corner) and bilinearly upsamples
   * across all 256x256 texels of layer `L`, preventing any uninitialized zero-height texels on Frame 0.
   */
  private coldSeedLayer(layer: number, terrainField: TerrainFieldView): void {
    const minTx = this.targetMinTexelX[layer]!;
    const minTz = this.targetMinTexelZ[layer]!;
    this.loadedMinTexelX[layer] = minTx;
    this.loadedMinTexelZ[layer] = minTz;
    this.layerInitialized[layer] = 1;
    this.xScrollsSinceTighten[layer] = 0;
    this.clearRefinedRowsForLayer(layer);

    const s = CLIPMAP_SPACINGS_M[layer]!;
    const coarseStepM = CLIPMAP_PATCH_QUADS * s;
    const coarse = this.coarse17Scratch;
    (terrainField as FastSampleGridField).sampleColumnGrid(
      minTx * s,
      minTz * s,
      17,
      17,
      coarseStepM,
      this._anchorAbsY,
      coarse,
      true,
    );
    this._texelsEvaluatedCount += 17 * 17;

    // Derive coarse normals from 17x17 height finite differences (avoids 3x forward-diff field evals on L3/L4)
    const invCoarseStep = 1 / coarseStepM;
    const inv2CoarseStep = 0.5 * invCoarseStep;
    const cHeights = coarse.heights;
    const cNormals = coarse.normals;
    for (let cz = 0; cz < 17; cz++) {
      const z0 = cz > 0 ? cz - 1 : 0;
      const z1 = cz < 16 ? cz + 1 : 16;
      const invSpanZ = cz > 0 && cz < 16 ? inv2CoarseStep : invCoarseStep;
      const row = cz * 17;
      for (let cx = 0; cx < 17; cx++) {
        const x0 = cx > 0 ? cx - 1 : 0;
        const x1 = cx < 16 ? cx + 1 : 16;
        const invSpanX = cx > 0 && cx < 16 ? inv2CoarseStep : invCoarseStep;
        const dHx = (cHeights[row + x1]! - cHeights[row + x0]!) * invSpanX;
        const dHz = (cHeights[z1 * 17 + cx]! - cHeights[z0 * 17 + cx]!) * invSpanZ;
        const invLen = 1 / Math.sqrt(dHx * dHx + 1 + dHz * dHz);
        const n3 = (row + cx) * 3;
        cNormals[n3] = -dHx * invLen;
        cNormals[n3 + 1] = invLen;
        cNormals[n3 + 2] = -dHz * invLen;
      }
    }

    // Precompute all 12 [0..255] byte channels at the 17x17 coarse knots so the 65,536-texel upsample
    // runs with zero clamps, zero sRGB LUT lookups, and zero chasm branches.
    const knots = this.scratchFloatUpload; // 289 * 12 = 3,468 floats (well inside 65,536 capacity)
    const cMac = coarse.macroY;
    const cPiste = coarse.pisteWeight;
    const cIce = coarse.iceWeight;
    const cPowder = coarse.powderWeight;
    const cDiv = coarse.dividerMask;
    const cFlow = coarse.flowXZ;
    for (let i = 0; i < 17 * 17; i++) {
      const k12 = i * 12;
      this.computeLinearAlbedoForSample(coarse, i, knots, k12 + 4);
      const h = cHeights[i]!;
      const relElev = h - cMac[i]!;
      const chasmAo = relElev < -4 ? clamp((-relElev - 4) / 28, 0, 1) * 0.22 : 0;
      const baseAo = clamp(1.0 - chasmAo, 0.62, 1.06);
      knots[k12] = (clamp(cNormals[i * 3]!, -1, 1) * 0.5 + 0.5) * 255;
      knots[k12 + 1] = (clamp(cNormals[i * 3 + 2]!, -1, 1) * 0.5 + 0.5) * 255;
      knots[k12 + 2] = clamp(cPiste[i]!, 0, 1) * 255;
      knots[k12 + 3] = clamp(cIce[i]!, 0, 1) * 255;
      knots[k12 + 4] = linearToSRGBByte(knots[k12 + 4]!);
      knots[k12 + 5] = linearToSRGBByte(knots[k12 + 5]!);
      knots[k12 + 6] = linearToSRGBByte(knots[k12 + 6]!);
      knots[k12 + 7] = clamp(Math.max(cPowder[i]!, cDiv[i]!), 0, 1) * 255;
      knots[k12 + 8] = (clamp(cFlow[i * 2]!, -1, 1) * 0.5 + 0.5) * 255;
      knots[k12 + 9] = (clamp(cFlow[i * 2 + 1]!, -1, 1) * 0.5 + 0.5) * 255;
      knots[k12 + 10] = clamp((relElev + 40) / 80, 0, 1) * 255;
      knots[k12 + 11] = clamp((baseAo - 0.5) / 0.6, 0, 1) * 255;
    }

    const layerBase = layer * CLIPMAP_LAYER_TEXELS;
    const rowBoundsBase = layer * CLIPMAP_TEX_SIZE;
    const hData = this.heightData;
    const nmData = this.normalMaskData;
    const albData = this.albedoData;
    const feData = this.flowElevData;

    for (let gz = 0; gz < CLIPMAP_TEX_SIZE; gz++) {
      const cz = gz >> 4;
      const fz = (gz & 15) * (1 / 16);
      const omFz = 1 - fz;
      const row0 = cz * 17;
      const row1 = row0 + 17;
      const modZ = (minTz + gz) & CLIPMAP_TEX_MASK;
      const dstRow = layerBase + modZ * CLIPMAP_TEX_SIZE;
      let rowMinY = Infinity;
      let rowMaxY = -Infinity;

      for (let cx = 0; cx < 16; cx++) {
        const i00 = row0 + cx;
        const i01 = row1 + cx;
        const a00 = i00 * 12;
        const a10 = a00 + 12;
        const a01 = i01 * 12;
        const a11 = a01 + 12;

        let h = cHeights[i00]! * omFz + cHeights[i01]! * fz, dh = (cHeights[i00 + 1]! * omFz + cHeights[i01 + 1]! * fz - h) * (1 / 16);
        let k0 = knots[a00]! * omFz + knots[a01]! * fz, dk0 = (knots[a10]! * omFz + knots[a11]! * fz - k0) * (1 / 16);
        let k1 = knots[a00 + 1]! * omFz + knots[a01 + 1]! * fz, dk1 = (knots[a10 + 1]! * omFz + knots[a11 + 1]! * fz - k1) * (1 / 16);
        let k2 = knots[a00 + 2]! * omFz + knots[a01 + 2]! * fz, dk2 = (knots[a10 + 2]! * omFz + knots[a11 + 2]! * fz - k2) * (1 / 16);
        let k3 = knots[a00 + 3]! * omFz + knots[a01 + 3]! * fz, dk3 = (knots[a10 + 3]! * omFz + knots[a11 + 3]! * fz - k3) * (1 / 16);
        let k4 = knots[a00 + 4]! * omFz + knots[a01 + 4]! * fz, dk4 = (knots[a10 + 4]! * omFz + knots[a11 + 4]! * fz - k4) * (1 / 16);
        let k5 = knots[a00 + 5]! * omFz + knots[a01 + 5]! * fz, dk5 = (knots[a10 + 5]! * omFz + knots[a11 + 5]! * fz - k5) * (1 / 16);
        let k6 = knots[a00 + 6]! * omFz + knots[a01 + 6]! * fz, dk6 = (knots[a10 + 6]! * omFz + knots[a11 + 6]! * fz - k6) * (1 / 16);
        let k7 = knots[a00 + 7]! * omFz + knots[a01 + 7]! * fz, dk7 = (knots[a10 + 7]! * omFz + knots[a11 + 7]! * fz - k7) * (1 / 16);
        let k8 = knots[a00 + 8]! * omFz + knots[a01 + 8]! * fz, dk8 = (knots[a10 + 8]! * omFz + knots[a11 + 8]! * fz - k8) * (1 / 16);
        let k9 = knots[a00 + 9]! * omFz + knots[a01 + 9]! * fz, dk9 = (knots[a10 + 9]! * omFz + knots[a11 + 9]! * fz - k9) * (1 / 16);
        let k10 = knots[a00 + 10]! * omFz + knots[a01 + 10]! * fz, dk10 = (knots[a10 + 10]! * omFz + knots[a11 + 10]! * fz - k10) * (1 / 16);
        let k11 = knots[a00 + 11]! * omFz + knots[a01 + 11]! * fz, dk11 = (knots[a10 + 11]! * omFz + knots[a11 + 11]! * fz - k11) * (1 / 16);

        const baseTx = minTx + (cx << 4);
        for (let lx = 0; lx < 16; lx++) {
          const dstIdx = dstRow + ((baseTx + lx) & CLIPMAP_TEX_MASK);
          const o4 = dstIdx << 2;
          hData[dstIdx] = h;
          if (h < rowMinY) rowMinY = h;
          if (h > rowMaxY) rowMaxY = h;
          nmData[o4] = (k0 + 0.5) | 0; nmData[o4 + 1] = (k1 + 0.5) | 0; nmData[o4 + 2] = (k2 + 0.5) | 0; nmData[o4 + 3] = (k3 + 0.5) | 0;
          albData[o4] = (k4 + 0.5) | 0; albData[o4 + 1] = (k5 + 0.5) | 0; albData[o4 + 2] = (k6 + 0.5) | 0; albData[o4 + 3] = (k7 + 0.5) | 0;
          feData[o4] = (k8 + 0.5) | 0; feData[o4 + 1] = (k9 + 0.5) | 0; feData[o4 + 2] = (k10 + 0.5) | 0; feData[o4 + 3] = (k11 + 0.5) | 0;
          h += dh; k0 += dk0; k1 += dk1; k2 += dk2; k3 += dk3;
          k4 += dk4; k5 += dk5; k6 += dk6; k7 += dk7;
          k8 += dk8; k9 += dk9; k10 += dk10; k11 += dk11;
        }
      }

      this.rowMinRelY[rowBoundsBase + modZ] = Number.isFinite(rowMinY) ? rowMinY - 24 : -120;
      this.rowMaxRelY[rowBoundsBase + modZ] = Number.isFinite(rowMaxY) ? rowMaxY + 24 : 120;
    }

    this.recomputeLayerBoundsFromRows(layer);
  }

  private fillBootExactCore(layer: number, terrainField: TerrainFieldView): void {
    if (layer >= 3) return;
    const coreSize = layer === 0 ? BOOT_EXACT_CORE_TEXELS : BOOT_L1_L2_CORE_TEXELS;
    const marginX = (coreSize - CLIPMAP_PATCH_QUADS) >> 1;
    const marginZDown = layer === 0 ? marginX : coreSize - CLIPMAP_PATCH_QUADS - 2;
    this.bakeAndUploadToroidalRect(
      layer, this.absOriginTexelX[layer]! - marginX, this.absOriginTexelZ[layer]! - marginZDown,
      coreSize, coreSize, this.bootCoreScratch, terrainField, null, false, 1, 1, false,
    );
  }

  private scrollLayerZ(
    layer: number,
    terrainField: TerrainFieldView,
    renderer: THREE.WebGLRenderer | null,
  ): void {
    const oldMinZ = this.loadedMinTexelZ[layer]!;
    const step = clamp(this.targetMinTexelZ[layer]! - oldMinZ, -MAX_SCROLL_STRIP_STEP, MAX_SCROLL_STRIP_STEP);
    if (step === 0) return;
    const stripMinTz = step > 0 ? oldMinZ + CLIPMAP_TEX_SIZE : oldMinZ + step;
    this.loadedMinTexelZ[layer] = oldMinZ + step;
    this.bakeAndUploadToroidalRect(
      layer, this.loadedMinTexelX[layer]!, stripMinTz, CLIPMAP_TEX_SIZE, Math.abs(step),
      this.stripScratch, terrainField, renderer, true, 0, 1, true,
    );
  }

  private scrollLayerX(
    layer: number,
    terrainField: TerrainFieldView,
    renderer: THREE.WebGLRenderer | null,
  ): void {
    const oldMinX = this.loadedMinTexelX[layer]!;
    const step = clamp(this.targetMinTexelX[layer]! - oldMinX, -MAX_SCROLL_STRIP_STEP, MAX_SCROLL_STRIP_STEP);
    if (step === 0) return;
    const stripMinTx = step > 0 ? oldMinX + CLIPMAP_TEX_SIZE : oldMinX + step;
    this.loadedMinTexelX[layer] = oldMinX + step;
    this.bakeAndUploadToroidalRect(
      layer, stripMinTx, this.loadedMinTexelZ[layer]!, Math.abs(step), CLIPMAP_TEX_SIZE,
      this.stripScratch, terrainField, renderer, false, 1, 0, true,
    );
    const xScrolls = (this.xScrollsSinceTighten[layer] ?? 0) + 1;
    if (xScrolls >= X_SCROLLS_BEFORE_BOUNDS_RESCAN) {
      this.xScrollsSinceTighten[layer] = 0;
      this.rescanLayerRowBounds(layer);
    } else {
      this.xScrollsSinceTighten[layer] = xScrolls;
    }
  }

  private stepRefineLayer(
    layer: number,
    absFocusZ: number,
    terrainField: TerrainFieldView,
    renderer: THREE.WebGLRenderer | null,
  ): void {
    if (this.unrefinedRowCount[layer]! <= 0) return;
    const minTx = this.loadedMinTexelX[layer]!;
    const minTz = this.loadedMinTexelZ[layer]!;
    const maskBase = layer * ROW_BITMASK_WORDS_PER_LAYER;
    const centerOff = clamp(Math.round(absFocusZ / CLIPMAP_SPACINGS_M[layer]! - minTz), 0, CLIPMAP_TEX_SIZE - 1);
    let refinedThisStep = 0;

    for (let i = 0; i < CLIPMAP_TEX_SIZE && refinedThisStep < REFINE_ROWS_PER_STEP; i++) {
      const rel = (centerOff + (REFINEMENT_ROW_ORDER[i]! - (CLIPMAP_TEX_SIZE >> 1))) & CLIPMAP_TEX_MASK;
      const absTz = minTz + rel;
      const modZ = wrapTexel(absTz);
      if ((this.refinedRowMask[maskBase + (modZ >>> 5)]! & (1 << (modZ & 31))) !== 0) continue;
      this.bakeAndUploadToroidalRect(
        layer, minTx, absTz, CLIPMAP_TEX_SIZE, 1, this.stripScratch, terrainField, renderer, true, 0, 1, true,
      );
      refinedThisStep++;
    }
    if (refinedThisStep === 0) this.unrefinedRowCount[layer] = 0;
  }

  private stepRefineNearSkierRow(
    layer: number,
    absFocusZ: number,
    radiusTexels: number,
    terrainField: TerrainFieldView,
    renderer: THREE.WebGLRenderer | null,
  ): boolean {
    if (this.unrefinedRowCount[layer]! <= 0) return false;
    const minTx = this.loadedMinTexelX[layer]!;
    const minTz = this.loadedMinTexelZ[layer]!;
    const maxTz = minTz + CLIPMAP_TEX_SIZE - 1;
    const maskBase = layer * ROW_BITMASK_WORDS_PER_LAYER;
    const focusTz = Math.round(absFocusZ / CLIPMAP_SPACINGS_M[layer]!);

    for (let d = 0; d <= radiusTexels; d++) {
      const signCount = d === 0 ? 1 : 2;
      for (let k = 0; k < signCount; k++) {
        const absTz = k === 0 ? focusTz - d : focusTz + d;
        if (absTz < minTz || absTz > maxTz) continue;
        const modZ = wrapTexel(absTz);
        if ((this.refinedRowMask[maskBase + (modZ >>> 5)]! & (1 << (modZ & 31))) !== 0) continue;
        this.bakeAndUploadToroidalRect(
          layer, minTx, absTz, CLIPMAP_TEX_SIZE, 1, this.stripScratch, terrainField, renderer, true, 0, 1, true,
        );
        return true;
      }
    }
    return false;
  }

  private pruneDirtyQueueForLayers(bootedMask: Uint8Array): void {
    let i = 0;
    while (i < this.dirtyQueueCount) {
      if (bootedMask[this.dirtyQueue[i]!.layer]) {
        this.removeDirtyQueueIndex(i);
      } else {
        i++;
      }
    }
  }

  private ingestDirtyRects(
    terrainField: TerrainFieldView,
    skipLayersMask: Uint8Array | null,
  ): void {
    const rects = terrainField.dirtyRects;
    if (rects.length === 0) {
      // Full topology reset without narrow dirty rects -> drain stale queue entries and re-refine
      for (let i = this.dirtyQueueCount - 1; i >= 0; i--) {
        const L = this.dirtyQueue[i]!.layer;
        if (skipLayersMask && skipLayersMask[L]) continue;
        this.removeDirtyQueueIndex(i);
      }
      for (let L = 0; L < CLIPMAP_LAYERS; L++) {
        if (skipLayersMask && skipLayersMask[L]) continue;
        if (this.layerInitialized[L]) {
          this.clearRefinedRowsForLayer(L);
        }
      }
      return;
    }

    // Re-clip existing queued rects against current toroidal windows so scrolled rects never balloon
    for (let i = this.dirtyQueueCount - 1; i >= 0; i--) {
      const slot = this.dirtyQueue[i]!;
      const L = slot.layer;
      if (skipLayersMask && skipLayersMask[L]) continue;
      const loX = this.loadedMinTexelX[L]!;
      const hiX = loX + CLIPMAP_TEX_SIZE - 1;
      const loZ = this.loadedMinTexelZ[L]!;
      const hiZ = loZ + CLIPMAP_TEX_SIZE - 1;
      if (slot.minTx < loX) slot.minTx = loX;
      if (slot.maxTx > hiX) slot.maxTx = hiX;
      if (slot.minTz < loZ) slot.minTz = loZ;
      if (slot.maxTz > hiZ) slot.maxTz = hiZ;
      if (slot.nextTz < slot.minTz) slot.nextTz = slot.minTz;
      if (slot.minTx > slot.maxTx || slot.nextTz > slot.maxTz) {
        this.removeDirtyQueueIndex(i);
      }
    }

    // Insert each incoming rect per layer with tight overlap/proximity merging (capped at 16/layer)
    for (let r = 0; r < rects.length; r++) {
      const rect = rects[r]!;
      for (let L = 0; L < CLIPMAP_LAYERS; L++) {
        if (!this.layerInitialized[L]) continue;
        if (skipLayersMask && skipLayersMask[L]) continue;
        const s = CLIPMAP_SPACINGS_M[L]!;
        const loX = this.loadedMinTexelX[L]!;
        const hiX = loX + CLIPMAP_TEX_SIZE - 1;
        const loZ = this.loadedMinTexelZ[L]!;
        const hiZ = loZ + CLIPMAP_TEX_SIZE - 1;

        const minTx = Math.max(loX, Math.floor(rect.minAbsX / s) - 1);
        const maxTx = Math.min(hiX, Math.ceil(rect.maxAbsX / s) + 1);
        const minTz = Math.max(loZ, Math.floor(rect.minAbsZ / s) - 1);
        const maxTz = Math.min(hiZ, Math.ceil(rect.maxAbsZ / s) + 1);

        if (minTx > maxTx || minTz > maxTz) continue;

        const areaNew = (maxTx - minTx + 1) * (maxTz - minTz + 1);
        let layerCount = 0;
        let covered = false;
        let bestMergeIdx = -1;
        let bestMergeWaste = Infinity;
        let bestAnyIdx = -1;
        let bestAnyWaste = Infinity;

        for (let i = 0; i < this.dirtyQueueCount; i++) {
          const slot = this.dirtyQueue[i]!;
          if (slot.layer !== L) continue;
          layerCount++;

          if (
            slot.minTx <= minTx &&
            slot.maxTx >= maxTx &&
            slot.minTz <= minTz &&
            slot.maxTz >= maxTz &&
            slot.nextTz <= minTz
          ) {
            covered = true;
            break;
          }

          const uMinTx = minTx < slot.minTx ? minTx : slot.minTx;
          const uMaxTx = maxTx > slot.maxTx ? maxTx : slot.maxTx;
          const uMinTz = minTz < slot.minTz ? minTz : slot.minTz;
          const uMaxTz = maxTz > slot.maxTz ? maxTz : slot.maxTz;
          const mergedArea = (uMaxTx - uMinTx + 1) * (uMaxTz - uMinTz + 1);
          const slotArea = (slot.maxTx - slot.minTx + 1) * (slot.maxTz - slot.minTz + 1);
          const rewindArea =
            minTz < slot.nextTz ? (uMaxTx - uMinTx + 1) * (slot.nextTz - minTz) : 0;
          const waste = mergedArea - (slotArea + areaNew);
          const anyWaste = waste + rewindArea;

          if (anyWaste < bestAnyWaste) {
            bestAnyWaste = anyWaste;
            bestAnyIdx = i;
          }

          if (
            minTx <= slot.maxTx + 4 &&
            maxTx >= slot.minTx - 4 &&
            minTz <= slot.maxTz + 4 &&
            maxTz >= slot.minTz - 4 &&
            mergedArea <= (slotArea + areaNew) * 1.25 + 128 &&
            rewindArea <= 1024 &&
            waste < bestMergeWaste
          ) {
            bestMergeWaste = waste;
            bestMergeIdx = i;
          }
        }

        if (covered) continue;

        if (bestMergeIdx >= 0) {
          this.expandDirtySlot(this.dirtyQueue[bestMergeIdx]!, minTx, maxTx, minTz, maxTz, minTz);
        } else if (
          layerCount < MAX_DIRTY_RECTS_PER_LAYER &&
          this.dirtyQueueCount < MAX_DIRTY_RECT_QUEUE
        ) {
          const slot = this.dirtyQueue[this.dirtyQueueCount++]!;
          slot.layer = L; slot.minTx = minTx; slot.maxTx = maxTx;
          slot.minTz = minTz; slot.maxTz = maxTz; slot.nextTz = minTz;
        } else {
          // Layer is at its 16-rect cap: merge minimum-waste pair (never drop or overflow!)
          let pairA = -1, pairB = -1, pairWaste = Infinity;
          for (let i = 0; i < this.dirtyQueueCount; i++) {
            const a = this.dirtyQueue[i]!;
            if (a.layer !== L) continue;
            const areaA = (a.maxTx - a.minTx + 1) * (a.maxTz - a.minTz + 1);
            for (let j = i + 1; j < this.dirtyQueueCount; j++) {
              const b = this.dirtyQueue[j]!;
              if (b.layer !== L) continue;
              const uMinTx = a.minTx < b.minTx ? a.minTx : b.minTx;
              const uMaxTx = a.maxTx > b.maxTx ? a.maxTx : b.maxTx;
              const uMinTz = a.minTz < b.minTz ? a.minTz : b.minTz;
              const uMaxTz = a.maxTz > b.maxTz ? a.maxTz : b.maxTz;
              const w =
                (uMaxTx - uMinTx + 1) * (uMaxTz - uMinTz + 1) -
                (areaA + (b.maxTx - b.minTx + 1) * (b.maxTz - b.minTz + 1)) +
                (a.nextTz !== b.nextTz ? (uMaxTx - uMinTx + 1) * Math.abs(a.nextTz - b.nextTz) : 0);
              if (w < pairWaste) { pairWaste = w; pairA = i; pairB = j; }
            }
          }
          if (pairA >= 0 && pairB >= 0 && pairWaste < bestAnyWaste) {
            const a = this.dirtyQueue[pairA]!;
            const b = this.dirtyQueue[pairB]!;
            this.expandDirtySlot(a, b.minTx, b.maxTx, b.minTz, b.maxTz, b.nextTz);
            b.layer = L; b.minTx = minTx; b.maxTx = maxTx;
            b.minTz = minTz; b.maxTz = maxTz; b.nextTz = minTz;
          } else if (bestAnyIdx >= 0) {
            this.expandDirtySlot(this.dirtyQueue[bestAnyIdx]!, minTx, maxTx, minTz, maxTz, minTz);
          }
        }
      }
    }
  }

  private stepDirtyRectQueue(
    terrainField: TerrainFieldView,
    renderer: THREE.WebGLRenderer | null,
    absFocusX: number,
    absFocusZ: number,
  ): void {
    if (this.dirtyQueueCount <= 0) return;

    // Coarse-weighted schedule across layers, choosing the closest active rect to the skier within that layer
    let bestIdx = -1;
    let bestSchedIdx = this.nextDirtyLayerCursor;
    for (let k = 0; k < DIRTY_LAYER_SCHEDULE.length && bestIdx < 0; k++) {
      const schedIdx = (this.nextDirtyLayerCursor + k) % DIRTY_LAYER_SCHEDULE.length;
      const targetLayer = DIRTY_LAYER_SCHEDULE[schedIdx]!;
      const invS = 1 / CLIPMAP_SPACINGS_M[targetLayer]!;
      const focusTx = absFocusX * invS;
      const focusTz = absFocusZ * invS;
      let bestDistSq = Infinity;
      for (let i = 0; i < this.dirtyQueueCount; i++) {
        const e = this.dirtyQueue[i]!;
        if (e.layer !== targetLayer) continue;
        const activeMinTz = e.nextTz > e.minTz ? e.nextTz : e.minTz;
        const dx =
          focusTx < e.minTx ? e.minTx - focusTx : focusTx > e.maxTx ? focusTx - e.maxTx : 0;
        const dz =
          focusTz < activeMinTz
            ? activeMinTz - focusTz
            : focusTz > e.maxTz
              ? focusTz - e.maxTz
              : 0;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
          bestSchedIdx = schedIdx;
        }
      }
    }
    if (bestIdx < 0) {
      bestIdx = 0;
      this.nextDirtyLayerCursor = (this.nextDirtyLayerCursor + 1) % DIRTY_LAYER_SCHEDULE.length;
    } else {
      this.nextDirtyLayerCursor = (bestSchedIdx + 1) % DIRTY_LAYER_SCHEDULE.length;
    }

    const entry = this.dirtyQueue[bestIdx]!;
    const L = entry.layer;
    // Re-clip against current loaded toroidal window in case layer scrolled since enqueue
    const loX = this.loadedMinTexelX[L]!;
    const hiX = loX + CLIPMAP_TEX_SIZE - 1;
    const loZ = this.loadedMinTexelZ[L]!;
    const hiZ = loZ + CLIPMAP_TEX_SIZE - 1;

    const minTx = Math.max(loX, entry.minTx);
    const maxTx = Math.min(hiX, entry.maxTx);
    const curTz = Math.max(loZ, entry.nextTz);
    const maxTz = Math.min(hiZ, entry.maxTz);

    if (minTx > maxTx || curTz > maxTz) {
      this.removeDirtyQueueIndex(bestIdx);
      return;
    }

    // Cap dirty-rect step cleanly to <= 256 texels to stay inside frame budget
    const cols = maxTx - minTx + 1;
    const maxRows = Math.max(1, Math.floor(MAX_DIRTY_TEXELS_PER_STEP / cols));
    const batchRows = Math.min(maxRows, maxTz - curTz + 1);

    this.bakeAndUploadToroidalRect(
      L,
      minTx,
      curTz,
      cols,
      batchRows,
      this.stripScratch,
      terrainField,
      renderer,
      false,
      1,
      1,
      true,
    );

    entry.nextTz = curTz + batchRows;
    if (entry.nextTz > maxTz) {
      this.removeDirtyQueueIndex(bestIdx);
    }
  }

  private expandDirtySlot(
    s: QueuedDirtyRect,
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    nz: number,
  ): void {
    if (x0 < s.minTx) s.minTx = x0;
    if (x1 > s.maxTx) s.maxTx = x1;
    if (z0 < s.minTz) s.minTz = z0;
    if (z1 > s.maxTz) s.maxTz = z1;
    if (nz < s.nextTz) s.nextTz = nz;
  }

  private removeDirtyQueueIndex(idx: number): void {
    const lastIdx = this.dirtyQueueCount - 1;
    if (idx !== lastIdx) {
      const a = this.dirtyQueue[idx]!;
      const b = this.dirtyQueue[lastIdx]!;
      a.layer = b.layer;
      a.minTx = b.minTx;
      a.maxTx = b.maxTx;
      a.minTz = b.minTz;
      a.maxTz = b.maxTz;
      a.nextTz = b.nextTz;
    }
    this.dirtyQueueCount--;
  }

  private writeGridToMirror(
    layer: number,
    minTx: number,
    minTz: number,
    cols: number,
    rows: number,
    grid: TerrainGridSampleOut,
    skipNormals = false,
  ): void {
    const layerBase = layer * CLIPMAP_LAYER_TEXELS;
    const rowBoundsBase = layer * CLIPMAP_TEX_SIZE;
    const hData = this.heightData;
    const nmData = this.normalMaskData;
    const albData = this.albedoData;
    const feData = this.flowElevData;
    const rgbScratch = this.scratchFloatUpload; // first 3 floats used as zero-alloc RGB out
    const isFullWidth = cols === CLIPMAP_TEX_SIZE;

    let minY = this.layerMinRelY[layer]!;
    let maxY = this.layerMaxRelY[layer]!;

    for (let r = 0; r < rows; r++) {
      const modZ = wrapTexel(minTz + r);
      const dstRow = layerBase + modZ * CLIPMAP_TEX_SIZE;
      const srcRow = r * cols;
      let rowMinY = isFullWidth ? Infinity : this.rowMinRelY[rowBoundsBase + modZ]!;
      let rowMaxY = isFullWidth ? -Infinity : this.rowMaxRelY[rowBoundsBase + modZ]!;

      for (let c = 0; c < cols; c++) {
        const srcIdx = srcRow + c;
        const dstIdx = dstRow + wrapTexel(minTx + c);
        const o4 = dstIdx * 4;

        const h = grid.heights[srcIdx]!;
        const mac = grid.macroY[srcIdx]!;
        hData[dstIdx] = h;
        if (h < rowMinY) rowMinY = h;
        if (h > rowMaxY) rowMaxY = h;

        const pisteW = clamp(grid.pisteWeight[srcIdx]!, 0, 1);
        const iceW = clamp(grid.iceWeight[srcIdx]!, 0, 1);
        const divW = clamp(grid.dividerMask[srcIdx]!, 0, 1);
        const powderW = clamp(Math.max(grid.powderWeight[srcIdx]!, divW), 0, 1);

        if (!skipNormals) {
          const nx = clamp(grid.normals[srcIdx * 3]!, -1, 1);
          const nz = clamp(grid.normals[srcIdx * 3 + 2]!, -1, 1);
          nmData[o4] = ((nx * 0.5 + 0.5) * 255 + 0.5) | 0;
          nmData[o4 + 1] = ((nz * 0.5 + 0.5) * 255 + 0.5) | 0;
        }
        nmData[o4 + 2] = (pisteW * 255 + 0.5) | 0;
        nmData[o4 + 3] = (iceW * 255 + 0.5) | 0;

        this.computeLinearAlbedoForSample(grid, srcIdx, rgbScratch, 0);
        albData[o4] = linearToSRGBByte(rgbScratch[0]!);
        albData[o4 + 1] = linearToSRGBByte(rgbScratch[1]!);
        albData[o4 + 2] = linearToSRGBByte(rgbScratch[2]!);
        albData[o4 + 3] = (powderW * 255 + 0.5) | 0;

        const fx = clamp(grid.flowXZ[srcIdx * 2]!, -1, 1);
        const fz = clamp(grid.flowXZ[srcIdx * 2 + 1]!, -1, 1);
        const relElev = h - mac;
        const chasmAo = relElev < -4 ? clamp((-relElev - 4) / 28, 0, 1) * 0.22 : 0;
        const baseAo = clamp(1.0 - chasmAo, 0.62, 1.06);

        feData[o4] = ((fx * 0.5 + 0.5) * 255 + 0.5) | 0;
        feData[o4 + 1] = ((fz * 0.5 + 0.5) * 255 + 0.5) | 0;
        feData[o4 + 2] = (clamp((relElev + 40) / 80, 0, 1) * 255 + 0.5) | 0;
        feData[o4 + 3] = (clamp((baseAo - 0.5) / 0.6, 0, 1) * 255 + 0.5) | 0;
      }

      if (Number.isFinite(rowMinY)) {
        this.rowMinRelY[rowBoundsBase + modZ] = rowMinY;
        if (rowMinY < minY) minY = rowMinY;
      }
      if (Number.isFinite(rowMaxY)) {
        this.rowMaxRelY[rowBoundsBase + modZ] = rowMaxY;
        if (rowMaxY > maxY) maxY = rowMaxY;
      }
    }

    if (isFullWidth) {
      this.recomputeLayerBoundsFromRows(layer);
    } else {
      this.layerMinRelY[layer] = minY;
      this.layerMaxRelY[layer] = maxY;
    }
  }

  private recomputeLayerBoundsFromRows(layer: number): void {
    const base = layer * CLIPMAP_TEX_SIZE;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let r = 0; r < CLIPMAP_TEX_SIZE; r++) {
      const rMin = this.rowMinRelY[base + r]!;
      const rMax = this.rowMaxRelY[base + r]!;
      if (rMin < minY) minY = rMin;
      if (rMax > maxY) maxY = rMax;
    }
    this.layerMinRelY[layer] = Number.isFinite(minY) ? minY : -120;
    this.layerMaxRelY[layer] = Number.isFinite(maxY) ? maxY : 120;
  }

  private rescanLayerRowBounds(layer: number): void {
    const layerBase = layer * CLIPMAP_LAYER_TEXELS;
    const rowBase = layer * CLIPMAP_TEX_SIZE;
    const hData = this.heightData;
    let layerMin = Infinity;
    let layerMax = -Infinity;
    for (let r = 0; r < CLIPMAP_TEX_SIZE; r++) {
      const off = layerBase + r * CLIPMAP_TEX_SIZE;
      let rMin = Infinity;
      let rMax = -Infinity;
      for (let c = 0; c < CLIPMAP_TEX_SIZE; c++) {
        const h = hData[off + c]!;
        if (h < rMin) rMin = h;
        if (h > rMax) rMax = h;
      }
      this.rowMinRelY[rowBase + r] = rMin;
      this.rowMaxRelY[rowBase + r] = rMax;
      if (rMin < layerMin) layerMin = rMin;
      if (rMax > layerMax) layerMax = rMax;
    }
    this.layerMinRelY[layer] = Number.isFinite(layerMin) ? layerMin : -120;
    this.layerMaxRelY[layer] = Number.isFinite(layerMax) ? layerMax : 120;
  }

  /**
   * Computes CPU-baked 4-neighbor Laplacian + chasm cavity AO and (when `updateNormals` is true)
   * exact mirror-derived central-difference normals directly from `heightData` with ZERO extra
   * `MountainField` evaluations, clamping strictly inside the loaded toroidal window so seams never leak.
   */
  private recomputeLaplacianAoAndNormalsRect(
    layer: number,
    minTx: number,
    minTz: number,
    cols: number,
    rows: number,
    updateNormals: boolean,
  ): void {
    const winMinX = this.loadedMinTexelX[layer]!;
    const winMaxX = winMinX + CLIPMAP_TEX_SIZE - 1;
    const winMinZ = this.loadedMinTexelZ[layer]!;
    const winMaxZ = winMinZ + CLIPMAP_TEX_SIZE - 1;

    const startX = Math.max(updateNormals ? winMinX : winMinX + 1, minTx);
    const endX = Math.min(updateNormals ? winMaxX : winMaxX - 1, minTx + cols - 1);
    const startZ = Math.max(updateNormals ? winMinZ : winMinZ + 1, minTz);
    const endZ = Math.min(updateNormals ? winMaxZ : winMaxZ - 1, minTz + rows - 1);
    if (startX > endX || startZ > endZ) return;

    const layerBase = layer * CLIPMAP_LAYER_TEXELS;
    const hData = this.heightData;
    const nmData = this.normalMaskData;
    const feData = this.flowElevData;
    const invSpacing = 1 / CLIPMAP_SPACINGS_M[layer]!;
    const inv2Spacing = 0.5 * invSpacing;

    for (let tz = startZ; tz <= endZ; tz++) {
      const interiorZ = tz > winMinZ && tz < winMaxZ;
      const zC = wrapTexel(tz) * CLIPMAP_TEX_SIZE;
      const zD = wrapTexel(interiorZ || tz === winMaxZ ? tz - 1 : tz) * CLIPMAP_TEX_SIZE;
      const zU = wrapTexel(interiorZ || tz === winMinZ ? tz + 1 : tz) * CLIPMAP_TEX_SIZE;
      const invSpanZ = interiorZ ? inv2Spacing : invSpacing;

      for (let tx = startX; tx <= endX; tx++) {
        const interiorX = tx > winMinX && tx < winMaxX;
        const xC = wrapTexel(tx);
        const xL = wrapTexel(interiorX || tx === winMaxX ? tx - 1 : tx);
        const xR = wrapTexel(interiorX || tx === winMinX ? tx + 1 : tx);

        const idxC = layerBase + zC + xC;
        const hC = hData[idxC]!;
        const hL = hData[layerBase + zC + xL]!;
        const hR = hData[layerBase + zC + xR]!;
        const hD = hData[layerBase + zD + xC]!;
        const hU = hData[layerBase + zU + xC]!;
        const o4 = idxC * 4;

        if (interiorX && interiorZ) {
          const avgN = (hL + hR + hD + hU) * 0.25;
          const laplacian = (avgN - hC) * invSpacing;
          const relElev = feData[o4 + 2]! * (80 / 255) - 40;
          const chasmAo = relElev < -4 ? clamp((-relElev - 4) / 28, 0, 1) * 0.22 : 0;
          const cavityAo = clamp(laplacian * 0.65, -0.06, 0.24);
          const terrainAO = clamp(1.0 - cavityAo - chasmAo, 0.62, 1.06);
          feData[o4 + 3] = (clamp((terrainAO - 0.5) / 0.6, 0, 1) * 255 + 0.5) | 0;
        }

        if (updateNormals) {
          const invSpanX = interiorX ? inv2Spacing : invSpacing;
          const dHx = (hR - hL) * invSpanX;
          const dHz = (hU - hD) * invSpanZ;
          const invLen = 1 / Math.sqrt(dHx * dHx + 1 + dHz * dHz);
          nmData[o4] = ((clamp(-dHx * invLen, -1, 1) * 0.5 + 0.5) * 255 + 0.5) | 0;
          nmData[o4 + 1] = ((clamp(-dHz * invLen, -1, 1) * 0.5 + 0.5) * 255 + 0.5) | 0;
        }
      }
    }
  }

  /**
   * Computes stage-blended snow / ice / powder / bank / divider / chasm linear RGB for sample `idx`.
   */
  private computeLinearAlbedoForSample(
    grid: TerrainGridSampleOut,
    idx: number,
    outBuf: Float32Array,
    outOffset: number,
  ): void {
    const primColors = this.stageColorTable[grid.primaryStageIdx[idx]!] ?? this.defaultColors;
    const pisteW = clamp(grid.pisteWeight[idx]!, 0, 1);
    const iceW = clamp(grid.iceWeight[idx]!, 0, 1);
    const powderW = clamp(grid.powderWeight[idx]!, 0, 1);
    const divW = clamp(grid.dividerMask[idx]!, 0, 1);
    const offDist = grid.offPisteDist[idx]!;
    const flags = grid.flags[idx]!;
    const inDivider = (flags & TERRAIN_FLAG_IN_DIVIDER) !== 0;
    const inChasm = (flags & TERRAIN_FLAG_IN_CHASM) !== 0;
    const relElev = grid.heights[idx]! - grid.macroY[idx]!;

    const secWeight = grid.secondaryStageWeightU8[idx]! * (1 / 255);
    const secIdx = grid.secondaryStageIdx[idx]!;

    this.evalStageLinearRgb(
      primColors,
      pisteW,
      iceW,
      powderW,
      divW,
      inDivider,
      inChasm,
      offDist,
      relElev,
      outBuf,
      outOffset,
    );

    if (secWeight > 1e-3 && secIdx !== grid.primaryStageIdx[idx]!) {
      const r0 = outBuf[outOffset]!;
      const g0 = outBuf[outOffset + 1]!;
      const b0 = outBuf[outOffset + 2]!;
      const secColors = this.stageColorTable[secIdx] ?? this.defaultColors;
      this.evalStageLinearRgb(
        secColors,
        pisteW,
        iceW,
        powderW,
        divW,
        inDivider,
        inChasm,
        offDist,
        relElev,
        outBuf,
        outOffset,
      );
      outBuf[outOffset] = lerp(r0, outBuf[outOffset]!, secWeight);
      outBuf[outOffset + 1] = lerp(g0, outBuf[outOffset + 1]!, secWeight);
      outBuf[outOffset + 2] = lerp(b0, outBuf[outOffset + 2]!, secWeight);
    }
  }

  private evalStageLinearRgb(
    c: ParsedStageColors,
    pisteW: number,
    iceW: number,
    powderW: number,
    divW: number,
    inDivider: boolean,
    inChasm: boolean,
    offDist: number,
    relElev: number,
    outBuf: Float32Array,
    outOffset: number,
  ): void {
    // Piste linear RGB
    let pr = c.snow.r;
    let pg = c.snow.g;
    let pb = c.snow.b;

    if (pisteW > 1e-4) {
      const iceRatio = clamp(iceW / pisteW, 0, 1);
      if (iceRatio > 1e-4) {
        pr = lerp(pr, c.ice.r, iceRatio);
        pg = lerp(pg, c.ice.g, iceRatio);
        pb = lerp(pb, c.ice.b, iceRatio);
      }
      const pistePowder = clamp(powderW - (1 - pisteW), 0, 1);
      if (pistePowder > 1e-4) {
        pr = lerp(pr, c.powder.r, pistePowder);
        pg = lerp(pg, c.powder.g, pistePowder);
        pb = lerp(pb, c.powder.b, pistePowder);
      }
      const divBlend = inDivider ? Math.max(divW, 0.7) : divW;
      if (divBlend > 1e-4) {
        const dr = lerp(c.bank.r, _dividerTint.r, 0.35);
        const dg = lerp(c.bank.g, _dividerTint.g, 0.35);
        const db = lerp(c.bank.b, _dividerTint.b, 0.35);
        pr = lerp(pr, dr, divBlend);
        pg = lerp(pg, dg, divBlend);
        pb = lerp(pb, db, divBlend);
      }
    }

    // Off-piste bank + chasm linear RGB
    const bankRatio = clamp(offDist / 28, 0, 1);
    let or = lerp(c.bank.r, c.shadowSnow.r, bankRatio * 0.55);
    let og = lerp(c.bank.g, c.shadowSnow.g, bankRatio * 0.55);
    let ob = lerp(c.bank.b, c.shadowSnow.b, bankRatio * 0.55);

    if (inChasm) {
      const chasmT = clamp(Math.max(0, -relElev) / 32, 0, 1);
      or = lerp(or, c.chasmFloor.r, chasmT);
      og = lerp(og, c.chasmFloor.g, chasmT);
      ob = lerp(ob, c.chasmFloor.b, chasmT);
    }

    outBuf[outOffset] = lerp(or, pr, pisteW);
    outBuf[outOffset + 1] = lerp(og, pg, pisteW);
    outBuf[outOffset + 2] = lerp(ob, pb, pisteW);
  }

  private getWebGlTexHandle(
    renderer: THREE.WebGLRenderer,
    tex: THREE.Texture,
  ): WebGLTexture | null {
    return (renderer.properties.get(tex) as { __webglTexture?: WebGLTexture }).__webglTexture ?? null;
  }

  private beginGlUploadBatch(): void {
    this.glBatchDepth++;
  }

  private resetGlBatchState(): void {
    if (!this.glBatchStarted) return;
    if (this.glBatchGl && !(typeof this.glBatchGl.isContextLost === 'function' && this.glBatchGl.isContextLost())) {
      this.glBatchGl.bindTexture(this.glBatchGl.TEXTURE_2D_ARRAY, this.glBatchPrevBinding);
    }
    this.glBatchStarted = false;
    this.glBatchGl = null;
    this.glBatchPrevBinding = this.glBatchBoundHandle = null;
    this.glBatchHeightHandle = this.glBatchNmHandle = this.glBatchAlbHandle = this.glBatchFeHandle = null;
  }

  private endGlUploadBatch(): void {
    if (this.glBatchDepth > 0) this.glBatchDepth--;
    if (this.glBatchDepth === 0) this.resetGlBatchState();
  }

  private ensureGlUploadBatch(
    renderer: THREE.WebGLRenderer,
    heightOnly: boolean,
  ): WebGL2RenderingContext | null {
    const gl = renderer.getContext() as WebGL2RenderingContext | null;
    if (!gl || typeof gl.texSubImage3D !== 'function') return null;
    if (typeof gl.isContextLost === 'function' && gl.isContextLost()) return null;

    if (
      this.glBatchStarted && this.glBatchGl === gl && this.glBatchHeightHandle &&
      (heightOnly || (this.glBatchNmHandle && this.glBatchAlbHandle && this.glBatchFeHandle))
    ) {
      return gl;
    }

    if (!this.gpuInitialized) {
      this.resetGlBatchState();
      this.ensureGpuTexturesInitialized(renderer);
      return null;
    }

    const hHandle = this.getWebGlTexHandle(renderer, this.heightTex);
    const nmHandle = this.getWebGlTexHandle(renderer, this.normalMaskTex);
    const albHandle = this.getWebGlTexHandle(renderer, this.albedoTex);
    const feHandle = this.getWebGlTexHandle(renderer, this.flowElevTex);

    if (!hHandle || (!heightOnly && (!nmHandle || !albHandle || !feHandle))) {
      this.resetGlBatchState();
      this.gpuInitialized = false;
      this.ensureGpuTexturesInitialized(renderer);
      return null;
    }

    if (!this.glBatchStarted) {
      this.glBatchGl = gl;
      this.glBatchPrevBinding = gl.getParameter(gl.TEXTURE_BINDING_2D_ARRAY) as WebGLTexture | null;
      this.glBatchBoundHandle = this.glBatchPrevBinding;
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
      gl.pixelStorei(gl.UNPACK_IMAGE_HEIGHT, 0);
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
      gl.pixelStorei(gl.UNPACK_SKIP_IMAGES, 0);
      this.glBatchStarted = true;
    }
    this.glBatchHeightHandle = hHandle; this.glBatchNmHandle = nmHandle;
    this.glBatchAlbHandle = albHandle; this.glBatchFeHandle = feHandle;
    return gl;
  }

  private uploadToroidalRect(
    renderer: THREE.WebGLRenderer | null, layer: number,
    tx0: number, tz0: number, w: number, h: number, heightOnly: boolean,
  ): void {
    const cw = Math.min(CLIPMAP_TEX_SIZE, Math.max(0, w));
    const ch = Math.min(CLIPMAP_TEX_SIZE, Math.max(0, h));
    if (cw === 0 || ch === 0) return;

    this._dirtyStripUploadCount++;
    if (!renderer) return;

    const standalone = this.glBatchDepth === 0;
    if (standalone) this.beginGlUploadBatch();
    try {
      const gl = this.ensureGlUploadBatch(renderer, heightOnly);
      if (!gl) return;

      const modX = cw === CLIPMAP_TEX_SIZE ? 0 : wrapTexel(tx0);
      const w1 = cw === CLIPMAP_TEX_SIZE ? CLIPMAP_TEX_SIZE : Math.min(cw, CLIPMAP_TEX_SIZE - modX);
      const w2 = cw - w1;
      const modZ = ch === CLIPMAP_TEX_SIZE ? 0 : wrapTexel(tz0);
      const h1 = ch === CLIPMAP_TEX_SIZE ? CLIPMAP_TEX_SIZE : Math.min(ch, CLIPMAP_TEX_SIZE - modZ);
      const h2 = ch - h1;

      this.uploadSubRects(gl, this.glBatchHeightHandle!, this.heightData, 1, gl.RED, gl.FLOAT, this.scratchFloatUpload, layer, modX, w1, w2, modZ, h1, h2);
      if (!heightOnly) {
        this.uploadSubRects(gl, this.glBatchNmHandle!, this.normalMaskData, 4, gl.RGBA, gl.UNSIGNED_BYTE, this.scratchRgbaUpload, layer, modX, w1, w2, modZ, h1, h2);
        this.uploadSubRects(gl, this.glBatchAlbHandle!, this.albedoData, 4, gl.RGBA, gl.UNSIGNED_BYTE, this.scratchRgbaUpload, layer, modX, w1, w2, modZ, h1, h2);
        this.uploadSubRects(gl, this.glBatchFeHandle!, this.flowElevData, 4, gl.RGBA, gl.UNSIGNED_BYTE, this.scratchRgbaUpload, layer, modX, w1, w2, modZ, h1, h2);
      }
    } finally {
      if (standalone) this.endGlUploadBatch();
    }
  }

  private uploadSubRects(
    gl: WebGL2RenderingContext, handle: WebGLTexture, mirror: Float32Array | Uint8Array,
    components: 1 | 4, glFormat: number, glType: number, scratch: Float32Array | Uint8Array,
    layer: number, modX: number, w1: number, w2: number, modZ: number, h1: number, h2: number,
  ): void {
    if (this.glBatchBoundHandle !== handle) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, handle);
      this.glBatchBoundHandle = handle;
    }
    const layerBase = layer * CLIPMAP_LAYER_TEXELS * components;
    const rowStride = CLIPMAP_TEX_SIZE * components;

    for (let zi = 0; zi < 2; zi++) {
      const dstZ = zi === 0 ? modZ : 0;
      const subH = zi === 0 ? h1 : h2;
      if (subH <= 0) continue;
      for (let xi = 0; xi < 2; xi++) {
        const dstX = xi === 0 ? modX : 0;
        const subW = xi === 0 ? w1 : w2;
        if (subW <= 0) continue;
        let view: ArrayBufferView;
        if (subW === CLIPMAP_TEX_SIZE) {
          const srcStart = layerBase + dstZ * rowStride;
          view = mirror.subarray(srcStart, srcStart + rowStride * subH);
        } else {
          const rowElems = subW * components;
          for (let r = 0; r < subH; r++) {
            const srcOff = layerBase + (dstZ + r) * rowStride + dstX * components;
            const dstOff = r * rowElems;
            for (let k = 0; k < rowElems; k++) scratch[dstOff + k] = mirror[srcOff + k]!;
          }
          view = scratch.subarray(0, rowElems * subH);
        }
        gl.texSubImage3D(
          gl.TEXTURE_2D_ARRAY, 0, subW === CLIPMAP_TEX_SIZE ? 0 : dstX, dstZ, layer,
          subW, subH, 1, glFormat, glType, view, 0,
        );
        this._gpuUploadCount++;
      }
    }
  }

  private syncStageColorTable(stageIdTable: readonly string[]): void {
    if (this.stageTableRef === stageIdTable && this.stageTableLen === stageIdTable.length) {
      return;
    }
    this.stageTableRef = stageIdTable;
    this.stageTableLen = stageIdTable.length;
    this.stageColorTable.length = stageIdTable.length;

    for (let i = 0; i < stageIdTable.length; i++) {
      const id = stageIdTable[i]!;
      let cached = this.stageColorById.get(id);
      if (!cached) {
        const def = getStageDef(id);
        cached = def ? buildPaletteColors(def.palette) : this.defaultColors;
        this.stageColorById.set(id, cached);
      }
      this.stageColorTable[i] = cached;
    }
  }
}
