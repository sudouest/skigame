import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

export interface DecodedRgbaImage {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

/**
 * Decodes any PNG/WebP/JPEG/image buffer into tightly packed 8-bit RGBA pixels via `sharp` (libvips).
 */
export async function decodePngToRgba(imageBytes: Uint8Array): Promise<DecodedRgbaImage> {
  const input = Buffer.isBuffer(imageBytes)
    ? imageBytes
    : Buffer.from(imageBytes.buffer, imageBytes.byteOffset, imageBytes.byteLength);
  const { data, info } = await sharp(input)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    width: info.width,
    height: info.height,
    rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
  };
}

/**
 * Decodes an RGBA PNG buffer into raw 8-bit RGBA pixels via `sharp` (libvips).
 */
export async function decodeRgbaPng(pngBytes: Uint8Array): Promise<DecodedRgbaImage> {
  return decodePngToRgba(pngBytes);
}

/**
 * Encodes an 8-bit RGBA pixel buffer into a lossless RGBA PNG via `sharp` (libpng + zlib-ng),
 * keeping `palette: false` so dilated `alpha === 0` RGB edge pixels are preserved bit-exactly.
 */
export async function encodeRgbaPng(
  width: number,
  height: number,
  rgba: Uint8Array,
): Promise<Buffer> {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  const expected = width * height * 4;
  if (rgba.length < expected) {
    throw new Error(`RGBA buffer too small (${rgba.length}) for ${width}x${height}`);
  }
  return sharp(Buffer.from(rgba.buffer, rgba.byteOffset, expected), {
    raw: { width, height, channels: 4 },
  })
    .png({ compressionLevel: 9, adaptiveFiltering: true, palette: false })
    .toBuffer();
}

export type BackgroundKeyMode = 'auto' | 'border' | 'none';
export type OutlineMatteMode = 'auto' | 'dark-ink' | 'bg-decontaminate' | 'none';
export type PoseAnchorMode = 'band-core' | 'core' | 'bbox';
export type VerticalAnchorMode = 'per-frame' | 'shared-ground';

export interface RgbaFrame {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

export interface VideoMetadata {
  readonly width: number;
  readonly height: number;
  readonly durationSec: number;
  readonly fps: number;
  readonly frameCount: number;
}

export interface PixelPoint {
  readonly x: number;
  readonly y: number;
}

export interface BackgroundKeyOptions {
  readonly bgMode?: BackgroundKeyMode;
  readonly outlineMatteMode?: OutlineMatteMode;
  readonly fringeStripPasses?: number;
  readonly bgTolerance?: number;
  readonly chromaTolerance?: number;
  readonly clearEnclosedMinArea?: number;
  readonly seedPoints?: readonly PixelPoint[];
}

export interface BackgroundKeyResult {
  readonly keyed: boolean;
  readonly resolvedOutlineMatte: Exclude<OutlineMatteMode, 'auto'>;
  readonly bgColor: readonly [number, number, number];
  readonly clearedExteriorCount: number;
  readonly clearedInteriorCount: number;
}

export interface PoseDetectionOptions {
  readonly expectedFrames?: number;
  readonly gapMergePx?: number;
  readonly minPoseAreaPx?: number;
  readonly minSpeckAreaPx?: number;
  readonly alphaThreshold?: number;
  readonly anchorMode?: PoseAnchorMode;
}

export interface PoseSpan {
  readonly index: number;
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  readonly wx0: number;
  readonly wx1: number;
  readonly anchorX: number;
  readonly areaPx: number;
}

export interface SpriteStripImportOptions extends BackgroundKeyOptions, PoseDetectionOptions {
  readonly cellSize?: number;
  readonly padPx?: number;
  readonly innerMarginPx?: number;
  readonly fillRatio?: number;
  readonly scale?: number;
  readonly dilatePasses?: number;
  readonly anchorYMode?: VerticalAnchorMode;
  readonly keepIndices?: readonly number[];
  readonly startSec?: number;
  readonly endSec?: number;
}

export interface SpriteStripImportResult {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
  readonly poses: readonly PoseSpan[];
  readonly scale: number;
  readonly groundY: number;
  readonly bgKeyResult: BackgroundKeyResult;
}

export interface CliImportArgs {
  readonly help: boolean;
  readonly inputPath: string;
  readonly outputPath: string;
  readonly previewPath?: string;
  readonly options: SpriteStripImportOptions;
}

const VIDEO_EXTENSIONS = new Set(['.mov', '.mp4', '.m4v', '.webm', '.mkv', '.avi', '.gif']);

export function isVideoFilePath(filePath: string): boolean {
  return VIDEO_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

/**
 * Computes `sampleCount` evenly-spaced 0-based frame indices across `[0, totalFrames)` suitable
 * for seamless loop extraction (omitting the duplicate end frame).
 */
export function computeEvenFrameIndices(totalFrames: number, sampleCount: number): number[] {
  if (!Number.isInteger(totalFrames) || totalFrames <= 0) {
    throw new Error(`Invalid totalFrames: ${totalFrames}`);
  }
  if (!Number.isInteger(sampleCount) || sampleCount <= 0) {
    throw new Error(`Invalid sampleCount: ${sampleCount}`);
  }
  const indices: number[] = [];
  for (let k = 0; k < sampleCount; k++) {
    indices.push(Math.min(totalFrames - 1, Math.floor((k * totalFrames) / sampleCount)));
  }
  return indices;
}

function parseFpsFraction(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return 24;
  const parts = trimmed.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && num > 0 && den > 0) {
      return num / den;
    }
  }
  const val = Number(trimmed);
  return Number.isFinite(val) && val > 0 ? val : 24;
}

export function probeVideoMetadata(filePath: string): VideoMetadata {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Input video not found: ${filePath}`);
  }
  const out = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,r_frame_rate,nb_frames,duration',
      '-of',
      'default=noprint_wrappers=1',
      filePath,
    ],
    { encoding: 'utf8' },
  );
  const map = new Map<string, string>();
  for (const line of out.split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq > 0) {
      map.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim());
    }
  }
  const width = Number.parseInt(map.get('width') ?? '', 10);
  const height = Number.parseInt(map.get('height') ?? '', 10);
  const fps = parseFpsFraction(map.get('r_frame_rate') ?? '24/1');
  const durationSec = Number(map.get('duration') ?? '0');
  const rawNbFrames = Number.parseInt(map.get('nb_frames') ?? '', 10);
  const frameCount =
    Number.isFinite(rawNbFrames) && rawNbFrames > 0
      ? rawNbFrames
      : Number.isFinite(durationSec) && durationSec > 0
        ? Math.max(1, Math.round(durationSec * fps))
        : 0;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error(`Failed to probe video dimensions for ${filePath}`);
  }
  if (frameCount <= 0) {
    throw new Error(`Failed to determine video frame count for ${filePath}`);
  }
  return {
    width,
    height,
    durationSec: Number.isFinite(durationSec) && durationSec > 0 ? durationSec : frameCount / fps,
    fps,
    frameCount,
  };
}

/**
 * Extracts `sampleCount` evenly-spaced RGBA frames from a video file (optionally trimmed to
 * `[startSec, endSec)`) via `ffmpeg`.
 */
export function extractVideoFramesViaFfmpeg(
  filePath: string,
  sampleCount: number,
  startSec = 0,
  endSec?: number,
): RgbaFrame[] {
  const meta = probeVideoMetadata(filePath);
  const safeStart = Math.max(0, startSec);
  const safeEnd = endSec !== undefined ? Math.min(meta.durationSec, endSec) : meta.durationSec;
  if (safeEnd <= safeStart) {
    throw new Error(`Invalid video trim window: startSec=${safeStart} >= endSec=${safeEnd}`);
  }

  const startFrame = Math.min(meta.frameCount - 1, Math.max(0, Math.round(safeStart * meta.fps)));
  const endFrameExclusive = Math.min(
    meta.frameCount,
    Math.max(startFrame + 1, Math.round(safeEnd * meta.fps)),
  );
  const windowFrames = endFrameExclusive - startFrame;
  const relIndices = computeEvenFrameIndices(windowFrames, sampleCount);
  const absIndices = relIndices.map((r) => startFrame + r);
  const uniqueAbs = Array.from(new Set(absIndices));
  const selectExpr = uniqueAbs.map((idx) => `eq(n\\,${idx})`).join('+');

  const raw = execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      filePath,
      '-vf',
      `select=${selectExpr}`,
      '-vsync',
      '0',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-',
    ],
    { maxBuffer: 256 * 1024 * 1024 },
  );

  const frameBytes = meta.width * meta.height * 4;
  const extractedCount = Math.floor(raw.length / frameBytes);
  if (extractedCount === 0) {
    throw new Error(`ffmpeg extracted 0 video frames from ${filePath}`);
  }

  const uniqueFrames = new Map<number, Uint8Array>();
  for (let i = 0; i < Math.min(uniqueAbs.length, extractedCount); i++) {
    const start = i * frameBytes;
    const buf = new Uint8Array(frameBytes);
    buf.set(raw.subarray(start, start + frameBytes));
    uniqueFrames.set(uniqueAbs[i]!, buf);
  }

  const fallbackBuf = uniqueFrames.values().next().value!;
  return absIndices.map((absIdx) => {
    const src = uniqueFrames.get(absIdx) ?? fallbackBuf;
    return {
      width: meta.width,
      height: meta.height,
      rgba: new Uint8Array(src),
    };
  });
}

/**
 * Decodes PNG, JPEG, WebP, and other still image formats natively via `sharp`,
 * falling back to `ffmpeg`/`ffprobe` only for exotic codecs unsupported by libvips.
 */
export async function decodeImageViaFfmpeg(filePath: string): Promise<{
  width: number;
  height: number;
  rgba: Uint8Array;
}> {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Input image not found: ${filePath}`);
  }
  try {
    return await decodeRgbaPng(fs.readFileSync(filePath));
  } catch {
    // Fall through to ffmpeg for exotic codecs unsupported by libvips
  }

  const dimsText = execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'csv=p=0',
      filePath,
    ],
    { encoding: 'utf8' },
  ).trim();
  const [wStr, hStr] = dimsText.split(',');
  const width = Number.parseInt(wStr ?? '', 10);
  const height = Number.parseInt(hStr ?? '', 10);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error(`Failed to read dimensions via ffprobe for ${filePath}: '${dimsText}'`);
  }

  const raw = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', filePath, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
    { maxBuffer: 128 * 1024 * 1024 },
  );
  const expectedBytes = width * height * 4;
  if (raw.length < expectedBytes) {
    throw new Error(
      `Decoded RGBA payload too small (${raw.length} < ${expectedBytes}) for ${filePath}`,
    );
  }
  return {
    width,
    height,
    rgba: new Uint8Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + expectedBytes)),
  };
}

/**
 * Cell-border-safe BFS frontier RGB edge dilation into `alpha === 0` pixels.
 * Clamps neighbor lookups inside each `(cols × rows)` grid cell so adjacent cells never bleed,
 * while keeping `alpha === 0` so bilinear mipmaps never produce dark fringes along cutout edges.
 */
export function dilateRgbaCells(
  rgba: Uint8Array,
  width: number,
  height: number,
  cols: number,
  rows: number,
  passes: number,
): void {
  if (rgba.length < width * height * 4) {
    throw new Error('RGBA buffer too small for dilation');
  }
  if (passes <= 0 || width <= 0 || height <= 0 || cols <= 0 || rows <= 0) return;

  const cellW = Math.floor(width / cols);
  const cellH = Math.floor(height / rows);
  const cellPixels = cellW * cellH;
  const hasColor = new Uint8Array(cellPixels);
  const queued = new Uint8Array(cellPixels);
  let frontier = new Int32Array(cellPixels);
  let nextFrontier = new Int32Array(cellPixels);
  const outRgb = new Uint8Array(cellPixels * 3);

  const enqueueNeighbors = (
    lx: number,
    ly: number,
    buf: Int32Array,
    len: number,
  ): number => {
    const ny0 = ly > 0 ? ly - 1 : 0;
    const ny1 = ly + 1 < cellH ? ly + 1 : cellH - 1;
    const nx0 = lx > 0 ? lx - 1 : 0;
    const nx1 = lx + 1 < cellW ? lx + 1 : cellW - 1;
    for (let ny = ny0; ny <= ny1; ny++) {
      const nRow = ny * cellW;
      for (let nx = nx0; nx <= nx1; nx++) {
        const nIdx = nRow + nx;
        if (hasColor[nIdx] === 0 && queued[nIdx] === 0) {
          queued[nIdx] = 1;
          buf[len++] = nIdx;
        }
      }
    }
    return len;
  };

  for (let row = 0; row < rows; row++) {
    const y0 = row * cellH;
    for (let col = 0; col < cols; col++) {
      const x0 = col * cellW;
      hasColor.fill(0);
      queued.fill(0);

      for (let ly = 0; ly < cellH; ly++) {
        const gRow = (y0 + ly) * width + x0;
        const lRow = ly * cellW;
        for (let lx = 0; lx < cellW; lx++) {
          if (rgba[(gRow + lx) * 4 + 3]! > 0) hasColor[lRow + lx] = 1;
        }
      }

      let frontierLen = 0;
      for (let ly = 0; ly < cellH; ly++) {
        const lRow = ly * cellW;
        for (let lx = 0; lx < cellW; lx++) {
          if (hasColor[lRow + lx] === 1) {
            frontierLen = enqueueNeighbors(lx, ly, frontier, frontierLen);
          }
        }
      }

      for (let pass = 0; pass < passes && frontierLen > 0; pass++) {
        for (let f = 0; f < frontierLen; f++) {
          const lIdx = frontier[f]!;
          const ly = Math.floor(lIdx / cellW);
          const lx = lIdx - ly * cellW;
          const ny0 = ly > 0 ? ly - 1 : 0;
          const ny1 = ly + 1 < cellH ? ly + 1 : cellH - 1;
          const nx0 = lx > 0 ? lx - 1 : 0;
          const nx1 = lx + 1 < cellW ? lx + 1 : cellW - 1;
          let rSum = 0;
          let gSum = 0;
          let bSum = 0;
          let count = 0;
          for (let ny = ny0; ny <= ny1; ny++) {
            const nRow = ny * cellW;
            const gNRow = (y0 + ny) * width + x0;
            for (let nx = nx0; nx <= nx1; nx++) {
              if (hasColor[nRow + nx] === 1) {
                const gBase = (gNRow + nx) * 4;
                rSum += rgba[gBase]!;
                gSum += rgba[gBase + 1]!;
                bSum += rgba[gBase + 2]!;
                count++;
              }
            }
          }
          const o3 = f * 3;
          outRgb[o3] = count > 0 ? Math.round(rSum / count) : 0;
          outRgb[o3 + 1] = count > 0 ? Math.round(gSum / count) : 0;
          outRgb[o3 + 2] = count > 0 ? Math.round(bSum / count) : 0;
        }

        let nextLen = 0;
        const collectNext = pass + 1 < passes;
        for (let f = 0; f < frontierLen; f++) {
          const lIdx = frontier[f]!;
          const ly = Math.floor(lIdx / cellW);
          const lx = lIdx - ly * cellW;
          const gBase = ((y0 + ly) * width + (x0 + lx)) * 4;
          const o3 = f * 3;
          rgba[gBase] = outRgb[o3]!;
          rgba[gBase + 1] = outRgb[o3 + 1]!;
          rgba[gBase + 2] = outRgb[o3 + 2]!;
          rgba[gBase + 3] = 0;
          hasColor[lIdx] = 1;
          if (collectNext) {
            nextLen = enqueueNeighbors(lx, ly, nextFrontier, nextLen);
          }
        }

        const tmp = frontier;
        frontier = nextFrontier;
        nextFrontier = tmp;
        frontierLen = nextLen;
      }
    }
  }
}

/**
 * Propagates neighbor RGB values outward into transparent texels (`alpha === 0`) across a single cell.
 */
export function dilateRgbaEdges(
  rgba: Uint8Array,
  width: number,
  height: number,
  passes = 6,
): void {
  dilateRgbaCells(rgba, width, height, 1, 1, passes);
}

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

function medianSorted(values: number[]): number {
  if (values.length === 0) return 255;
  values.sort((a, b) => a - b);
  const mid = values.length >> 1;
  if ((values.length & 1) === 1) {
    return values[mid]!;
  }
  return Math.round((values[mid - 1]! + values[mid]!) * 0.5);
}

function hasTransparentNeighbor8(
  rgba: Uint8Array,
  x: number,
  y: number,
  width: number,
  height: number,
): boolean {
  for (let dy = -1; dy <= 1; dy++) {
    const ny = y + dy;
    if (ny < 0 || ny >= height) continue;
    for (let dx = -1; dx <= 1; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      if (nx < 0 || nx >= width) continue;
      if (rgba[(ny * width + nx) * 4 + 3] === 0) {
        return true;
      }
    }
  }
  return false;
}

function hasDarkOutlineInBoundaryBand(
  rgba: Uint8Array,
  origAlpha: Uint8Array,
  width: number,
  height: number,
  bgR: number,
  bgG: number,
  bgB: number,
): boolean {
  let darkInkCount = 0;
  let lightEdgeCount = 0;
  let sampleCount = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const i4 = p * 4;
      if (origAlpha[p]! < 240 || rgba[i4 + 3] === 0) continue;

      let nearTransparent = false;
      for (let dy = -2; dy <= 2 && !nearTransparent; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          if (rgba[(ny * width + nx) * 4 + 3] === 0) {
            nearTransparent = true;
            break;
          }
        }
      }
      if (!nearTransparent) continue;

      const r = rgba[i4]!;
      const g = rgba[i4 + 1]!;
      const b = rgba[i4 + 2]!;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const diffBg = Math.max(Math.abs(r - bgR), Math.abs(g - bgG), Math.abs(b - bgB));
      if (diffBg <= 70 && Math.max(r, g, b) - Math.min(r, g, b) <= 32) {
        // Likely outer ringing still touching dark outline
        continue;
      }
      sampleCount++;
      if (lum < 110) {
        darkInkCount++;
      } else if (lum >= 190) {
        lightEdgeCount++;
      }
    }
  }

  return sampleCount > 0 && darkInkCount >= Math.max(4, lightEdgeCount) && darkInkCount / sampleCount >= 0.35;
}

/**
 * Keys out solid border-connected backgrounds (preserving interior whites like teeth or snowflakes
 * unless explicitly opted into via `clearEnclosedMinArea` or `seedPoints`) and cleans outer halos
 * safely for both dark-ink outlines and light/white-fur sprites.
 */
export function keyOutBackground(
  rgba: Uint8Array,
  width: number,
  height: number,
  options: BackgroundKeyOptions = {},
): BackgroundKeyResult {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`Invalid dimensions for keyOutBackground: ${width}x${height}`);
  }
  if (rgba.length < width * height * 4) {
    throw new Error(`RGBA buffer too small (${rgba.length}) for ${width}x${height}`);
  }

  const bgMode = options.bgMode ?? 'auto';
  const outlineMatteMode = options.outlineMatteMode ?? 'auto';
  const bgTolerance = options.bgTolerance ?? 30;
  const chromaTolerance = options.chromaTolerance ?? 26;
  const clearEnclosedMinArea = options.clearEnclosedMinArea ?? 0;
  const seedPoints = options.seedPoints ?? [];

  if (bgMode === 'none') {
    return {
      keyed: false,
      resolvedOutlineMatte: 'none',
      bgColor: [255, 255, 255],
      clearedExteriorCount: 0,
      clearedInteriorCount: 0,
    };
  }

  // Sample entire perimeter: solid backgrounds have ~0% alpha=0 perimeter, while transparent PNGs
  // (even tightly cropped sprites touching a corner/bottom edge) retain >=25% transparent perimeter
  // (`--bg border` remains available to force keying explicitly).
  let perimeterTotal = 0;
  let perimeterTransparent = 0;
  const opR: number[] = [];
  const opG: number[] = [];
  const opB: number[] = [];

  const inspectPerimeter = (p: number): void => {
    const i4 = p * 4;
    perimeterTotal++;
    if (rgba[i4 + 3]! < 16) {
      perimeterTransparent++;
    } else {
      opR.push(rgba[i4]!);
      opG.push(rgba[i4 + 1]!);
      opB.push(rgba[i4 + 2]!);
    }
  };

  for (let x = 0; x < width; x++) {
    inspectPerimeter(x);
    if (height > 1) inspectPerimeter((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    inspectPerimeter(y * width);
    if (width > 1) inspectPerimeter(y * width + (width - 1));
  }

  if (bgMode === 'auto' && perimeterTotal > 0 && perimeterTransparent / perimeterTotal >= 0.25) {
    return {
      keyed: false,
      resolvedOutlineMatte: 'none',
      bgColor: [0, 0, 0],
      clearedExteriorCount: 0,
      clearedInteriorCount: 0,
    };
  }
  if (opR.length === 0) {
    return {
      keyed: false,
      resolvedOutlineMatte: 'none',
      bgColor: [0, 0, 0],
      clearedExteriorCount: 0,
      clearedInteriorCount: 0,
    };
  }

  const bgR = medianSorted(opR);
  const bgG = medianSorted(opG);
  const bgB = medianSorted(opB);
  const bgChroma = Math.max(bgR, bgG, bgB) - Math.min(bgR, bgG, bgB);
  const neutralBg = bgChroma <= chromaTolerance;

  const totalPixels = width * height;
  const origAlpha = new Uint8Array(totalPixels);
  for (let p = 0; p < totalPixels; p++) {
    origAlpha[p] = rgba[p * 4 + 3]!;
  }

  const isBgCandidate = (p: number): boolean => {
    const i = p * 4;
    if (rgba[i + 3]! < 16) return true;
    const r = rgba[i]!;
    const g = rgba[i + 1]!;
    const b = rgba[i + 2]!;
    const maxDiff = Math.max(Math.abs(r - bgR), Math.abs(g - bgG), Math.abs(b - bgB));
    if (maxDiff > bgTolerance) return false;
    if (neutralBg) {
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      if (chroma > chromaTolerance) return false;
    }
    return true;
  };

  const bgMask = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);
  let head = 0;
  let tail = 0;

  const tryEnqueue = (p: number): void => {
    if (bgMask[p] === 0 && isBgCandidate(p)) {
      bgMask[p] = 1;
      queue[tail++] = p;
    }
  };

  for (let x = 0; x < width; x++) {
    tryEnqueue(x);
    tryEnqueue((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    tryEnqueue(y * width);
    tryEnqueue(y * width + (width - 1));
  }

  for (let i = 0; i < seedPoints.length; i++) {
    const pt = seedPoints[i]!;
    const sx = Math.max(0, Math.min(width - 1, Math.round(pt.x)));
    const sy = Math.max(0, Math.min(height - 1, Math.round(pt.y)));
    tryEnqueue(sy * width + sx);
  }

  while (head < tail) {
    const p = queue[head++]!;
    const x = p % width;
    const y = (p - x) / width;
    if (x > 0) tryEnqueue(p - 1);
    if (x + 1 < width) tryEnqueue(p + 1);
    if (y > 0) tryEnqueue(p - width);
    if (y + 1 < height) tryEnqueue(p + width);
  }
  const clearedExteriorCount = tail;

  // 4-connected interior pocket clearing matching exterior BFS so 1-px diagonal outlines stay sealed
  let clearedInteriorCount = 0;
  if (clearEnclosedMinArea > 0) {
    const seen = new Uint8Array(bgMask);
    const compQueue = new Int32Array(totalPixels);
    for (let p = 0; p < totalPixels; p++) {
      if (seen[p] === 1 || !isBgCandidate(p)) continue;
      let compHead = 0;
      let compTail = 0;
      seen[p] = 1;
      compQueue[compTail++] = p;
      while (compHead < compTail) {
        const cp = compQueue[compHead++]!;
        const cx = cp % width;
        const cy = (cp - cx) / width;
        if (cx > 0 && seen[cp - 1] === 0 && isBgCandidate(cp - 1)) {
          seen[cp - 1] = 1;
          compQueue[compTail++] = cp - 1;
        }
        if (cx + 1 < width && seen[cp + 1] === 0 && isBgCandidate(cp + 1)) {
          seen[cp + 1] = 1;
          compQueue[compTail++] = cp + 1;
        }
        if (cy > 0 && seen[cp - width] === 0 && isBgCandidate(cp - width)) {
          seen[cp - width] = 1;
          compQueue[compTail++] = cp - width;
        }
        if (cy + 1 < height && seen[cp + width] === 0 && isBgCandidate(cp + width)) {
          seen[cp + width] = 1;
          compQueue[compTail++] = cp + width;
        }
      }
      if (compTail >= clearEnclosedMinArea) {
        for (let k = 0; k < compTail; k++) {
          bgMask[compQueue[k]!] = 1;
        }
        clearedInteriorCount += compTail;
      }
    }
  }

  for (let p = 0; p < totalPixels; p++) {
    if (bgMask[p] === 1) {
      rgba[p * 4 + 3] = 0;
    }
  }

  let resolvedOutlineMatte: Exclude<OutlineMatteMode, 'auto'>;
  if (outlineMatteMode === 'auto') {
    resolvedOutlineMatte = hasDarkOutlineInBoundaryBand(
      rgba,
      origAlpha,
      width,
      height,
      bgR,
      bgG,
      bgB,
    )
      ? 'dark-ink'
      : 'bg-decontaminate';
  } else {
    resolvedOutlineMatte = outlineMatteMode;
  }

  const fringeStripPasses =
    options.fringeStripPasses ?? (resolvedOutlineMatte === 'dark-ink' ? 2 : 0);

  if (resolvedOutlineMatte !== 'none' && fringeStripPasses > 0) {
    const clearList: number[] = [];
    const ringTol = resolvedOutlineMatte === 'dark-ink' ? Math.max(bgTolerance, 80) : bgTolerance;
    for (let pass = 0; pass < fringeStripPasses; pass++) {
      clearList.length = 0;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const p = y * width + x;
          const i4 = p * 4;
          if (origAlpha[p] !== 255 || rgba[i4 + 3] === 0) continue;
          if (!hasTransparentNeighbor8(rgba, x, y, width, height)) continue;
          const r = rgba[i4]!;
          const g = rgba[i4 + 1]!;
          const b = rgba[i4 + 2]!;
          const maxDiff = Math.max(Math.abs(r - bgR), Math.abs(g - bgG), Math.abs(b - bgB));
          if (neutralBg) {
            const chroma = Math.max(r, g, b) - Math.min(r, g, b);
            if (maxDiff <= ringTol && chroma <= 32) {
              clearList.push(p);
            }
          } else if (maxDiff <= ringTol) {
            clearList.push(p);
          }
        }
      }
      for (let k = 0; k < clearList.length; k++) {
        rgba[clearList[k]! * 4 + 3] = 0;
      }
    }
  }

  const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
  if (resolvedOutlineMatte === 'dark-ink' && neutralBg && bgLum >= 180) {
    const adjustIdx: number[] = [];
    const adjustR: number[] = [];
    const adjustG: number[] = [];
    const adjustB: number[] = [];
    const adjustA: number[] = [];

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x;
        const i4 = p * 4;
        if (origAlpha[p] !== 255 || rgba[i4 + 3] === 0) continue;
        if (!hasTransparentNeighbor8(rgba, x, y, width, height)) continue;
        const r = rgba[i4]!;
        const g = rgba[i4 + 1]!;
        const b = rgba[i4 + 2]!;
        const minC = Math.min(r, g, b);
        const chroma = Math.max(r, g, b) - minC;
        if (minC >= 95 && chroma <= 38) {
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          if (lum >= bgLum - 2) continue;
          const a = Math.max(0.04, Math.min(1, (bgLum - lum) / Math.max(1, bgLum - 42)));
          adjustIdx.push(i4);
          adjustR.push(clampByte((r - bgR * (1 - a)) / a));
          adjustG.push(clampByte((g - bgG * (1 - a)) / a));
          adjustB.push(clampByte((b - bgB * (1 - a)) / a));
          adjustA.push(clampByte(a * 255));
        }
      }
    }

    for (let k = 0; k < adjustIdx.length; k++) {
      const i4 = adjustIdx[k]!;
      rgba[i4] = adjustR[k]!;
      rgba[i4 + 1] = adjustG[k]!;
      rgba[i4 + 2] = adjustB[k]!;
      rgba[i4 + 3] = adjustA[k]!;
    }
  } else if (resolvedOutlineMatte === 'bg-decontaminate') {
    // Softly decontaminate newly exposed boundary pixels blended toward colored/neutral backgrounds
    // without eroding light-fur edges.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x;
        const i4 = p * 4;
        const aByte = rgba[i4 + 3]!;
        if (aByte === 0 || aByte === 255) continue;
        if (!hasTransparentNeighbor8(rgba, x, y, width, height)) continue;
        const a = aByte / 255;
        rgba[i4] = clampByte((rgba[i4]! - bgR * (1 - a)) / a);
        rgba[i4 + 1] = clampByte((rgba[i4 + 1]! - bgG * (1 - a)) / a);
        rgba[i4 + 2] = clampByte((rgba[i4 + 2]! - bgB * (1 - a)) / a);
      }
    }
  }

  return {
    keyed: true,
    resolvedOutlineMatte,
    bgColor: [bgR, bgG, bgB],
    clearedExteriorCount,
    clearedInteriorCount,
  };
}

/**
 * Clears tiny 2D isolated foreground dust specks before horizontal column projection so specks
 * near or above/below a pose never merge into `x0..x1` or corrupt `y0..y1`.
 */
function filterIsolatedForegroundSpecks(
  rgba: Uint8Array,
  width: number,
  height: number,
  alphaThreshold: number,
  minSpeckAreaPx: number,
  clearInBuffer: boolean,
): Uint8Array {
  const totalPixels = width * height;
  const fgMask = new Uint8Array(totalPixels);
  for (let p = 0; p < totalPixels; p++) {
    if (rgba[p * 4 + 3]! >= alphaThreshold) {
      fgMask[p] = 1;
    }
  }
  if (minSpeckAreaPx <= 1) {
    return fgMask;
  }

  const visited = new Uint8Array(totalPixels);
  const queue = new Int32Array(totalPixels);

  for (let p = 0; p < totalPixels; p++) {
    if (fgMask[p] === 0 || visited[p] === 1) continue;
    let head = 0;
    let tail = 0;
    visited[p] = 1;
    queue[tail++] = p;

    while (head < tail) {
      const cp = queue[head++]!;
      const cx = cp % width;
      const cy = (cp - cx) / width;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= width) continue;
          const np = ny * width + nx;
          if (fgMask[np] === 1 && visited[np] === 0) {
            visited[np] = 1;
            queue[tail++] = np;
          }
        }
      }
    }

    if (tail < minSpeckAreaPx) {
      for (let k = 0; k < tail; k++) {
        const kp = queue[k]!;
        fgMask[kp] = 0;
        if (clearInBuffer) {
          rgba[kp * 4 + 3] = 0;
        }
      }
    }
  }

  return fgMask;
}

/**
 * Segments horizontal pose spans from an RGBA buffer, filtering 2D isolated dust specks before
 * merging narrow gaps, computing character-agnostic horizontal anchors, and optionally zeroing
 * rejected speck columns.
 */
export function detectPoseSpans(
  rgba: Uint8Array,
  width: number,
  height: number,
  options: PoseDetectionOptions = {},
  clearRejectedSpecks = false,
): PoseSpan[] {
  const alphaThreshold = options.alphaThreshold ?? 128;
  const gapMergePx = options.gapMergePx ?? 6;
  const expectedFrames = options.expectedFrames ?? 4;
  const anchorMode = options.anchorMode ?? 'band-core';
  const minPoseAreaPx =
    options.minPoseAreaPx ?? Math.max(20, Math.min(500, Math.round(width * height * 0.0015)));
  const minSpeckAreaPx =
    options.minSpeckAreaPx ?? Math.max(3, Math.min(12, Math.round(minPoseAreaPx * 0.05)));

  const fgMask = filterIsolatedForegroundSpecks(
    rgba,
    width,
    height,
    alphaThreshold,
    minSpeckAreaPx,
    clearRejectedSpecks,
  );

  const colCount = new Int32Array(width);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if (fgMask[rowOff + x] === 1) {
        colCount[x]!++;
      }
    }
  }

  const rawSpans: Array<{ x0: number; x1: number }> = [];
  let inSpan = false;
  let spanStart = 0;
  for (let x = 0; x < width; x++) {
    if (colCount[x]! > 0 && !inSpan) {
      spanStart = x;
      inSpan = true;
    } else if (colCount[x]! === 0 && inSpan) {
      rawSpans.push({ x0: spanStart, x1: x - 1 });
      inSpan = false;
    }
  }
  if (inSpan) {
    rawSpans.push({ x0: spanStart, x1: width - 1 });
  }

  const merged: Array<{ x0: number; x1: number }> = [];
  for (let i = 0; i < rawSpans.length; i++) {
    const cur = rawSpans[i]!;
    const prev = merged[merged.length - 1];
    if (prev && cur.x0 - prev.x1 - 1 <= gapMergePx) {
      prev.x1 = cur.x1;
    } else {
      merged.push({ x0: cur.x0, x1: cur.x1 });
    }
  }

  const kept: Array<{ x0: number; x1: number; areaPx: number }> = [];
  for (let i = 0; i < merged.length; i++) {
    const s = merged[i]!;
    let area = 0;
    for (let x = s.x0; x <= s.x1; x++) {
      area += colCount[x]!;
    }
    if (area >= minPoseAreaPx) {
      kept.push({ x0: s.x0, x1: s.x1, areaPx: area });
    } else if (clearRejectedSpecks) {
      for (let y = 0; y < height; y++) {
        const rowOff = y * width * 4;
        for (let x = s.x0; x <= s.x1; x++) {
          rgba[rowOff + x * 4 + 3] = 0;
        }
      }
    }
  }

  if (expectedFrames > 0 && kept.length !== expectedFrames) {
    const desc = kept.map((s, idx) => `#${idx}[x=${s.x0}..${s.x1},area=${s.areaPx}]`).join(', ');
    throw new Error(
      `Expected ${expectedFrames} pose frames but detected ${kept.length} (${desc || 'none'})`,
    );
  }

  const poses: PoseSpan[] = [];
  for (let i = 0; i < kept.length; i++) {
    const s = kept[i]!;
    let y0 = height;
    let y1 = -1;
    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      for (let x = s.x0; x <= s.x1; x++) {
        if (fgMask[rowOff + x] === 1) {
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }

    const wx0 = i === 0 ? 0 : Math.floor((kept[i - 1]!.x1 + s.x0) * 0.5) + 1;
    const wx1 = i === kept.length - 1 ? width - 1 : Math.floor((s.x1 + kept[i + 1]!.x0) * 0.5);

    let anchorX = (s.x0 + s.x1) * 0.5;
    if (anchorMode === 'core' || anchorMode === 'band-core') {
      const spanH = Math.max(1, y1 - y0 + 1);
      const by0 = anchorMode === 'band-core' ? Math.floor(y0 + spanH * 0.15) : y0;
      const by1 = anchorMode === 'band-core' ? Math.ceil(y0 + spanH * 0.85) : y1;
      let num = 0;
      let den = 0;
      for (let x = s.x0; x <= s.x1; x++) {
        let cnt = 0;
        for (let y = Math.max(y0, by0); y <= Math.min(y1, by1); y++) {
          if (fgMask[y * width + x] === 1) {
            cnt++;
          }
        }
        const w = cnt * cnt * cnt;
        num += x * w;
        den += w;
      }
      if (den > 0) {
        anchorX = num / den;
      }
    }

    poses.push({
      index: i,
      x0: s.x0,
      x1: s.x1,
      y0,
      y1,
      wx0,
      wx1,
      anchorX,
      areaPx: s.areaPx,
    });
  }

  return poses;
}

function samplePremulBilinear(
  srcRgba: Uint8Array,
  srcW: number,
  srcH: number,
  sx: number,
  sy: number,
  wx0: number,
  wx1: number,
): readonly [number, number, number, number] {
  if (sx < wx0 || sx > wx1 || sy < 0 || sy > srcH - 1) {
    return [0, 0, 0, 0];
  }
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const x1 = Math.min(wx1, x0 + 1);
  const y1 = Math.min(srcH - 1, y0 + 1);
  const fx = sx - x0;
  const fy = sy - y0;

  const i00 = (y0 * srcW + x0) * 4;
  const i10 = (y0 * srcW + x1) * 4;
  const i01 = (y1 * srcW + x0) * 4;
  const i11 = (y1 * srcW + x1) * 4;

  const a00 = srcRgba[i00 + 3]! / 255;
  const a10 = srcRgba[i10 + 3]! / 255;
  const a01 = srcRgba[i01 + 3]! / 255;
  const a11 = srcRgba[i11 + 3]! / 255;

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  const pr =
    srcRgba[i00]! * a00 * w00 +
    srcRgba[i10]! * a10 * w10 +
    srcRgba[i01]! * a01 * w01 +
    srcRgba[i11]! * a11 * w11;
  const pg =
    srcRgba[i00 + 1]! * a00 * w00 +
    srcRgba[i10 + 1]! * a10 * w10 +
    srcRgba[i01 + 1]! * a01 * w01 +
    srcRgba[i11 + 1]! * a11 * w11;
  const pb =
    srcRgba[i00 + 2]! * a00 * w00 +
    srcRgba[i10 + 2]! * a10 * w10 +
    srcRgba[i01 + 2]! * a01 * w01 +
    srcRgba[i11 + 2]! * a11 * w11;
  const pa = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11;

  return [pr, pg, pb, pa];
}

/**
 * Processes an in-memory RGBA sprite strip into uniformly scaled, anchor-centered, border-padded,
 * RGB-dilated `cellSize x cellSize` cells ready for `CharacterBillboardAtlas`.
 */
export function processSpriteStripRgba(
  inputRgba: Uint8Array,
  width: number,
  height: number,
  options: SpriteStripImportOptions = {},
): SpriteStripImportResult {
  const cellSize = options.cellSize ?? 256;
  const padPx = options.padPx ?? 4;
  const innerMarginPx = options.innerMarginPx ?? 4;
  const fillRatio = options.fillRatio ?? 0.9;
  const dilatePasses = options.dilatePasses ?? 6;
  if (cellSize <= 0 || padPx < 0 || padPx * 2 >= cellSize) {
    throw new Error(`Invalid cellSize=${cellSize} / padPx=${padPx}`);
  }
  const groundY = cellSize - padPx - 2;

  const work = new Uint8Array(inputRgba);
  const bgKeyResult = keyOutBackground(work, width, height, options);
  const detectedPoses = detectPoseSpans(work, width, height, options, true);
  if (detectedPoses.length === 0) {
    throw new Error('No pose frames detected in sprite strip');
  }

  let poses = detectedPoses;
  if (options.keepIndices && options.keepIndices.length > 0) {
    poses = options.keepIndices.map((origIdx, newIdx) => {
      const p = detectedPoses[origIdx];
      if (!p) {
        throw new Error(
          `--keep index ${origIdx} out of range (detected ${detectedPoses.length} poses)`,
        );
      }
      return { ...p, index: newIdx };
    });
  }

  let scale = options.scale;
  if (scale === undefined) {
    let maxHalfReach = 1;
    let maxHeight = 1;
    for (let i = 0; i < poses.length; i++) {
      const pose = poses[i]!;
      const halfReach = Math.max(pose.anchorX - pose.x0, pose.x1 - pose.anchorX);
      const poseH = Math.max(1, pose.y1 - pose.y0 + 1);
      if (halfReach > maxHalfReach) maxHalfReach = halfReach;
      if (poseH > maxHeight) maxHeight = poseH;
    }
    const maxAllowedHalfW = cellSize * 0.5 - (padPx + innerMarginPx);
    const maxAllowedH = groundY - (padPx + innerMarginPx);
    const targetHeightPx = Math.min(maxAllowedH, Math.round(cellSize * fillRatio));
    scale = Math.min(maxAllowedHalfW / maxHalfReach, targetHeightPx / maxHeight);
  }
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error(`Computed invalid sprite scale: ${scale}`);
  }

  const sharedMaxY1 =
    options.anchorYMode === 'shared-ground'
      ? Math.max(...poses.map((p) => p.y1))
      : undefined;

  const outWidth = poses.length * cellSize;
  const outHeight = cellSize;
  const outRgba = new Uint8Array(outWidth * outHeight * 4);

  for (let col = 0; col < poses.length; col++) {
    const pose = poses[col]!;
    const dstCx = col * cellSize + cellSize * 0.5;
    const srcCx = pose.anchorX;
    const srcYBot = sharedMaxY1 ?? pose.y1;

    for (let dy = padPx; dy < cellSize - padPx; dy++) {
      for (let dx = padPx; dx < cellSize - padPx; dx++) {
        const ox = col * cellSize + dx;
        const oy = dy;
        let prSum = 0;
        let pgSum = 0;
        let pbSum = 0;
        let paSum = 0;

        for (let subY = -0.25; subY <= 0.25; subY += 0.5) {
          for (let subX = -0.25; subX <= 0.25; subX += 0.5) {
            const sx = srcCx + (ox + 0.5 + subX - dstCx) / scale;
            const sy = srcYBot + (oy + 0.5 + subY - groundY) / scale;
            const [pr, pg, pb, pa] = samplePremulBilinear(
              work,
              width,
              height,
              sx,
              sy,
              pose.wx0,
              pose.wx1,
            );
            prSum += pr;
            pgSum += pg;
            pbSum += pb;
            paSum += pa;
          }
        }

        const pr = prSum * 0.25;
        const pg = pgSum * 0.25;
        const pb = pbSum * 0.25;
        const pa = paSum * 0.25;
        if (pa > 0.01) {
          const i4 = (oy * outWidth + ox) * 4;
          outRgba[i4] = clampByte(pr / pa);
          outRgba[i4 + 1] = clampByte(pg / pa);
          outRgba[i4 + 2] = clampByte(pb / pa);
          outRgba[i4 + 3] = clampByte(pa * 255);
        }
      }
    }
  }

  if (dilatePasses > 0) {
    dilateRgbaEdges(outRgba, outWidth, outHeight, dilatePasses);
  }

  return {
    width: outWidth,
    height: outHeight,
    rgba: outRgba,
    poses,
    scale,
    groundY,
    bgKeyResult,
  };
}

/**
 * Processes an ordered sequence of isolated RGBA frames (e.g., extracted from a loopable character
 * video) into a uniformly scaled, anchor-centered, border-padded, RGB-dilated horizontal sprite strip.
 */
export function processSpriteFramesRgba(
  frames: readonly RgbaFrame[],
  options: SpriteStripImportOptions = {},
): SpriteStripImportResult {
  if (frames.length === 0) {
    throw new Error('No input frames provided to processSpriteFramesRgba');
  }
  const cellSize = options.cellSize ?? 256;
  const padPx = options.padPx ?? 4;
  const innerMarginPx = options.innerMarginPx ?? 4;
  const fillRatio = options.fillRatio ?? 0.9;
  const dilatePasses = options.dilatePasses ?? 6;
  const alphaThreshold = options.alphaThreshold ?? 128;
  const anchorMode = options.anchorMode ?? 'band-core';
  if (cellSize <= 0 || padPx < 0 || padPx * 2 >= cellSize) {
    throw new Error(`Invalid cellSize=${cellSize} / padPx=${padPx}`);
  }
  const groundY = cellSize - padPx - 2;

  const keyedFrames: Array<{ width: number; height: number; rgba: Uint8Array }> = [];
  const poses: PoseSpan[] = [];
  let firstBgKeyResult: BackgroundKeyResult | undefined;

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i]!;
    const work = new Uint8Array(frame.rgba);
    const bgKeyResult = keyOutBackground(work, frame.width, frame.height, options);
    if (!firstBgKeyResult) {
      firstBgKeyResult = bgKeyResult;
    }

    const minPoseAreaPx =
      options.minPoseAreaPx ??
      Math.max(20, Math.min(500, Math.round(frame.width * frame.height * 0.0015)));
    const minSpeckAreaPx =
      options.minSpeckAreaPx ?? Math.max(3, Math.min(12, Math.round(minPoseAreaPx * 0.05)));
    const fgMask = filterIsolatedForegroundSpecks(
      work,
      frame.width,
      frame.height,
      alphaThreshold,
      minSpeckAreaPx,
      true,
    );

    let x0 = frame.width;
    let x1 = -1;
    let y0 = frame.height;
    let y1 = -1;
    let areaPx = 0;
    for (let y = 0; y < frame.height; y++) {
      const rowOff = y * frame.width;
      for (let x = 0; x < frame.width; x++) {
        if (fgMask[rowOff + x] === 1) {
          areaPx++;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    if (areaPx === 0 || x1 < x0 || y1 < y0) {
      throw new Error(`Frame #${i} has no foreground pixels after background keying`);
    }

    let anchorX = (x0 + x1) * 0.5;
    if (anchorMode === 'core' || anchorMode === 'band-core') {
      const spanH = Math.max(1, y1 - y0 + 1);
      const by0 = anchorMode === 'band-core' ? Math.floor(y0 + spanH * 0.15) : y0;
      const by1 = anchorMode === 'band-core' ? Math.ceil(y0 + spanH * 0.85) : y1;
      let num = 0;
      let den = 0;
      for (let x = x0; x <= x1; x++) {
        let cnt = 0;
        for (let y = Math.max(y0, by0); y <= Math.min(y1, by1); y++) {
          if (fgMask[y * frame.width + x] === 1) {
            cnt++;
          }
        }
        const w = cnt * cnt * cnt;
        num += x * w;
        den += w;
      }
      if (den > 0) {
        anchorX = num / den;
      }
    }

    keyedFrames.push({ width: frame.width, height: frame.height, rgba: work });
    poses.push({
      index: i,
      x0,
      x1,
      y0,
      y1,
      wx0: 0,
      wx1: frame.width - 1,
      anchorX,
      areaPx,
    });
  }

  let scale = options.scale;
  if (scale === undefined) {
    let maxHalfReach = 1;
    let maxHeight = 1;
    for (let i = 0; i < poses.length; i++) {
      const pose = poses[i]!;
      const halfReach = Math.max(pose.anchorX - pose.x0, pose.x1 - pose.anchorX);
      const poseH = Math.max(1, pose.y1 - pose.y0 + 1);
      if (halfReach > maxHalfReach) maxHalfReach = halfReach;
      if (poseH > maxHeight) maxHeight = poseH;
    }
    const maxAllowedHalfW = cellSize * 0.5 - (padPx + innerMarginPx);
    const maxAllowedH = groundY - (padPx + innerMarginPx);
    const targetHeightPx = Math.min(maxAllowedH, Math.round(cellSize * fillRatio));
    scale = Math.min(maxAllowedHalfW / maxHalfReach, targetHeightPx / maxHeight);
  }
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error(`Computed invalid sprite scale: ${scale}`);
  }

  const sharedMaxY1 =
    options.anchorYMode === 'shared-ground'
      ? Math.max(...poses.map((p) => p.y1))
      : undefined;

  const outWidth = poses.length * cellSize;
  const outHeight = cellSize;
  const outRgba = new Uint8Array(outWidth * outHeight * 4);

  for (let col = 0; col < poses.length; col++) {
    const pose = poses[col]!;
    const frame = keyedFrames[col]!;
    const dstCx = col * cellSize + cellSize * 0.5;
    const srcCx = pose.anchorX;
    const srcYBot = sharedMaxY1 ?? pose.y1;

    for (let dy = padPx; dy < cellSize - padPx; dy++) {
      for (let dx = padPx; dx < cellSize - padPx; dx++) {
        const ox = col * cellSize + dx;
        const oy = dy;
        let prSum = 0;
        let pgSum = 0;
        let pbSum = 0;
        let paSum = 0;

        for (let subY = -0.25; subY <= 0.25; subY += 0.5) {
          for (let subX = -0.25; subX <= 0.25; subX += 0.5) {
            const sx = srcCx + (ox + 0.5 + subX - dstCx) / scale;
            const sy = srcYBot + (oy + 0.5 + subY - groundY) / scale;
            const [pr, pg, pb, pa] = samplePremulBilinear(
              frame.rgba,
              frame.width,
              frame.height,
              sx,
              sy,
              0,
              frame.width - 1,
            );
            prSum += pr;
            pgSum += pg;
            pbSum += pb;
            paSum += pa;
          }
        }

        const pr = prSum * 0.25;
        const pg = pgSum * 0.25;
        const pb = pbSum * 0.25;
        const pa = paSum * 0.25;
        if (pa > 0.01) {
          const i4 = (oy * outWidth + ox) * 4;
          outRgba[i4] = clampByte(pr / pa);
          outRgba[i4 + 1] = clampByte(pg / pa);
          outRgba[i4 + 2] = clampByte(pb / pa);
          outRgba[i4 + 3] = clampByte(pa * 255);
        }
      }
    }
  }

  if (dilatePasses > 0) {
    dilateRgbaEdges(outRgba, outWidth, outHeight, dilatePasses);
  }

  return {
    width: outWidth,
    height: outHeight,
    rgba: outRgba,
    poses,
    scale,
    groundY,
    bgKeyResult: firstBgKeyResult!,
  };
}

/**
 * Renders a 2x-height inspection sheet over dark slate (#1e293b) and bright snow (#f0f9ff)
 * with red vertical centerlines, ground baseline, and gray cell dividers.
 */
export function renderPreviewSheet(
  rgba: Uint8Array,
  width: number,
  height: number,
  cellSize: number,
  groundY: number,
): Uint8Array {
  const chkH = height * 2;
  const out = new Uint8Array(width * chkH * 4);
  const bgs: ReadonlyArray<readonly [number, number, number]> = [
    [30, 41, 59],
    [240, 249, 255],
  ];
  const halfCell = Math.floor(cellSize * 0.5);

  for (let half = 0; half < bgs.length; half++) {
    const bg = bgs[half]!;
    const yOff = half * height;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const si = (y * width + x) * 4;
        const di = ((y + yOff) * width + x) * 4;
        const a = rgba[si + 3]! / 255;
        let r = Math.round(rgba[si]! * a + bg[0] * (1 - a));
        let g = Math.round(rgba[si + 1]! * a + bg[1] * (1 - a));
        let b = Math.round(rgba[si + 2]! * a + bg[2] * (1 - a));
        if (x % cellSize === halfCell || y === groundY) {
          r = 239;
          g = 68;
          b = 68;
        } else if (x % cellSize === 0) {
          r = 100;
          g = 116;
          b = 139;
        }
        out[di] = r;
        out[di + 1] = g;
        out[di + 2] = b;
        out[di + 3] = 255;
      }
    }
  }

  return out;
}

function parseFiniteNum(raw: string | undefined, flag: string): number {
  const n = Number(raw);
  if (raw === undefined || !Number.isFinite(n)) {
    throw new Error(`Invalid numeric argument for ${flag}: '${raw ?? ''}'`);
  }
  return n;
}

export function parseCliArgs(argv: readonly string[]): CliImportArgs {
  let help = false;
  let inputPath = '';
  let outputPath = '';
  let previewPath: string | undefined;

  let expectedFrames: number | undefined;
  let cellSize = 256;
  let padPx = 4;
  let fillRatio = 0.9;
  let scale: number | undefined;
  let anchorMode: PoseAnchorMode = 'band-core';
  let anchorYMode: VerticalAnchorMode = 'per-frame';
  let bgMode: BackgroundKeyMode = 'auto';
  let outlineMatteMode: OutlineMatteMode = 'auto';
  let fringeStripPasses: number | undefined;
  let bgTolerance = 30;
  let clearEnclosedMinArea = 0;
  let dilatePasses = 6;
  let startSec: number | undefined;
  let endSec: number | undefined;
  let keepIndices: number[] | undefined;
  const seedPoints: PixelPoint[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    const takeValue = (flag: string, allowNegativeNumber = false): string => {
      const val = argv[i + 1];
      if (!val || (val.startsWith('-') && !(allowNegativeNumber && /^-\d/.test(val)))) {
        throw new Error(`Missing value for ${flag}`);
      }
      i++;
      return val;
    };

    switch (arg) {
      case '--in':
        inputPath = takeValue('--in');
        break;
      case '--out':
        outputPath = takeValue('--out');
        break;
      case '--preview':
        previewPath = takeValue('--preview');
        break;
      case '--frames':
        expectedFrames = Math.trunc(parseFiniteNum(takeValue('--frames', true), '--frames'));
        if (expectedFrames < 0) throw new Error('--frames must be >= 0');
        break;
      case '--cell-size':
        cellSize = Math.trunc(parseFiniteNum(takeValue('--cell-size', true), '--cell-size'));
        if (cellSize <= 0) throw new Error('--cell-size must be > 0');
        break;
      case '--pad':
        padPx = Math.trunc(parseFiniteNum(takeValue('--pad', true), '--pad'));
        if (padPx < 0) throw new Error('--pad must be >= 0');
        break;
      case '--fill-ratio':
        fillRatio = parseFiniteNum(takeValue('--fill-ratio', true), '--fill-ratio');
        if (fillRatio <= 0 || fillRatio > 1) throw new Error('--fill-ratio must be in (0, 1]');
        break;
      case '--scale':
        scale = parseFiniteNum(takeValue('--scale', true), '--scale');
        if (scale <= 0) throw new Error('--scale must be > 0');
        break;
      case '--anchor': {
        const next = takeValue('--anchor');
        if (next !== 'band-core' && next !== 'core' && next !== 'bbox') {
          throw new Error(`Invalid --anchor '${next}', expected band-core|core|bbox`);
        }
        anchorMode = next;
        break;
      }
      case '--anchor-y': {
        const next = takeValue('--anchor-y');
        if (next !== 'per-frame' && next !== 'shared-ground') {
          throw new Error(
            `Invalid --anchor-y '${next}', expected per-frame|shared-ground`,
          );
        }
        anchorYMode = next;
        break;
      }
      case '--start-sec':
        startSec = parseFiniteNum(takeValue('--start-sec', true), '--start-sec');
        if (startSec < 0) throw new Error('--start-sec must be >= 0');
        break;
      case '--end-sec':
        endSec = parseFiniteNum(takeValue('--end-sec', true), '--end-sec');
        if (endSec <= 0) throw new Error('--end-sec must be > 0');
        break;
      case '--keep': {
        const next = takeValue('--keep', true);
        const parts = next.split(',').filter((s) => s.length > 0);
        if (parts.length === 0) {
          throw new Error(`Invalid --keep '${next}', expected comma-separated indices`);
        }
        keepIndices = parts.map((p) => {
          const idx = Math.trunc(parseFiniteNum(p, '--keep'));
          if (idx < 0) throw new Error('--keep indices must be >= 0');
          return idx;
        });
        break;
      }
      case '--bg': {
        const next = takeValue('--bg');
        if (next !== 'auto' && next !== 'border' && next !== 'none') {
          throw new Error(`Invalid --bg '${next}', expected auto|border|none`);
        }
        bgMode = next;
        break;
      }
      case '--outline-matte': {
        const next = takeValue('--outline-matte');
        if (
          next !== 'auto' &&
          next !== 'dark-ink' &&
          next !== 'bg-decontaminate' &&
          next !== 'none'
        ) {
          throw new Error(
            `Invalid --outline-matte '${next}', expected auto|dark-ink|bg-decontaminate|none`,
          );
        }
        outlineMatteMode = next;
        break;
      }
      case '--fringe-passes':
        fringeStripPasses = Math.trunc(
          parseFiniteNum(takeValue('--fringe-passes', true), '--fringe-passes'),
        );
        if (fringeStripPasses < 0) throw new Error('--fringe-passes must be >= 0');
        break;
      case '--bg-tolerance':
        bgTolerance = parseFiniteNum(takeValue('--bg-tolerance', true), '--bg-tolerance');
        if (bgTolerance < 0) throw new Error('--bg-tolerance must be >= 0');
        break;
      case '--clear-enclosed-min-area':
        clearEnclosedMinArea = Math.trunc(
          parseFiniteNum(takeValue('--clear-enclosed-min-area', true), '--clear-enclosed-min-area'),
        );
        if (clearEnclosedMinArea < 0) throw new Error('--clear-enclosed-min-area must be >= 0');
        break;
      case '--dilate-passes':
        dilatePasses = Math.trunc(
          parseFiniteNum(takeValue('--dilate-passes', true), '--dilate-passes'),
        );
        if (dilatePasses < 0) throw new Error('--dilate-passes must be >= 0');
        break;
      case '--seed-bg': {
        const next = takeValue('--seed-bg', true);
        const parts = next.split(',');
        if (parts.length !== 2) {
          throw new Error(`Invalid --seed-bg '${next}', expected x,y`);
        }
        seedPoints.push({
          x: parseFiniteNum(parts[0], '--seed-bg x'),
          y: parseFiniteNum(parts[1], '--seed-bg y'),
        });
        break;
      }
      default:
        throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (startSec !== undefined && endSec !== undefined && endSec <= startSec) {
    throw new Error(`--end-sec (${endSec}) must be greater than --start-sec (${startSec})`);
  }

  if (padPx * 2 >= cellSize) {
    throw new Error(`--pad (${padPx}) must be less than half of --cell-size (${cellSize})`);
  }

  if (!help && (!inputPath || !outputPath)) {
    throw new Error('Both --in <path> and --out <path> are required (pass --help for usage)');
  }

  const resolvedFrames = expectedFrames ?? (isVideoFilePath(inputPath) ? 8 : 4);

  return {
    help,
    inputPath,
    outputPath,
    previewPath,
    options: {
      expectedFrames: resolvedFrames,
      cellSize,
      padPx,
      fillRatio,
      scale,
      anchorMode,
      anchorYMode,
      bgMode,
      outlineMatteMode,
      fringeStripPasses,
      bgTolerance,
      clearEnclosedMinArea,
      dilatePasses,
      seedPoints,
      startSec,
      endSec,
      keepIndices,
    },
  };
}

export async function importSpriteStripFile(
  inputPath: string,
  outputPath: string,
  options: SpriteStripImportOptions = {},
  previewPath?: string,
): Promise<SpriteStripImportResult> {
  let result: SpriteStripImportResult;
  if (isVideoFilePath(inputPath)) {
    const sampleCount =
      options.expectedFrames !== undefined && options.expectedFrames > 0
        ? options.expectedFrames
        : 8;
    const videoFrames = extractVideoFramesViaFfmpeg(
      inputPath,
      sampleCount,
      options.startSec ?? 0,
      options.endSec,
    );
    result = processSpriteFramesRgba(videoFrames, options);
  } else {
    const decoded = await decodeImageViaFfmpeg(inputPath);
    result = processSpriteStripRgba(decoded.rgba, decoded.width, decoded.height, options);
  }

  if (previewPath) {
    const previewRgba = renderPreviewSheet(
      result.rgba,
      result.width,
      result.height,
      options.cellSize ?? 256,
      result.groundY,
    );
    fs.mkdirSync(path.dirname(previewPath), { recursive: true });
    fs.writeFileSync(
      previewPath,
      await encodeRgbaPng(result.width, result.height * 2, previewRgba),
    );
  }

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, await encodeRgbaPng(result.width, result.height, result.rgba));
  return result;
}

const USAGE_TEXT = `Usage: npm run import:sprite -- --in <input-image-or-video> --out <output.png> [options]

Options:
  --frames <n>                      Poses to detect (image, default: 4, 0 = auto) or sample (video, default: 8)
  --start-sec <sec>                 Video only: trim start time in seconds (default: 0)
  --end-sec <sec>                   Video only: trim end time in seconds (default: full duration)
  --keep <i,j,...>                  Image only: keep subset of 0-based pose indices (e.g. 0,1)
  --cell-size <px>                  Output square cell size in px (default: 256)
  --pad <px>                        Transparent cell border padding in px (default: 4)
  --fill-ratio <0..1>               Target max sprite height fill within cell (default: 0.90)
  --scale <num>                     Optional explicit uniform scale factor
  --anchor <band-core|core|bbox>    Horizontal centering anchor (default: band-core)
  --anchor-y <per-frame|shared-ground> Vertical grounding mode (default: per-frame)
  --bg <auto|border|none>           Background removal mode (default: auto)
  --outline-matte <mode>            auto|dark-ink|bg-decontaminate|none (default: auto)
  --fringe-passes <n>               Outer halo passes (default: 2 for dark-ink, 0 otherwise)
  --bg-tolerance <n>                Max channel delta from corner bg color (default: 30)
  --clear-enclosed-min-area <px>    Optional min interior bg pocket area to clear (default: 0)
  --seed-bg <x,y>                   Optional enclosed background pixel seed (repeatable)
  --dilate-passes <n>               RGB edge dilation passes into alpha=0 texels (default: 6)
  --preview <path.png>              Write dark/light alignment inspection sheet
  -h, --help                        Show this help message
`;

const isCliMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isCliMain) {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.help) {
    console.log(USAGE_TEXT);
  } else {
    void importSpriteStripFile(
      parsed.inputPath,
      parsed.outputPath,
      parsed.options,
      parsed.previewPath,
    )
      .then((res) => {
        console.log(
          `Imported ${res.poses.length} frames -> ${parsed.outputPath} (${res.width}x${res.height}, scale=${res.scale.toFixed(4)}, matte=${res.bgKeyResult.resolvedOutlineMatte})`,
        );
      })
      .catch((err) => {
        console.error(`[import:sprite] Error: ${(err as Error).message}`);
        process.exit(1);
      });
  }
}
