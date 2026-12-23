import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Plugin, ResolvedConfig } from 'vite';

export const ASSET_DOWNSAMPLE_ALGO_VERSION = 'v2-sharp';
export const VIRTUAL_ASSET_PREFIX = '\0skigame-asset:';
export const DEV_ASSET_ROUTE_SEGMENT = '__skigame_asset__';

export type AssetOutputFormat = 'png' | 'webp';

export interface AssetDownsampleQuery {
  readonly width?: number;
  readonly height?: number;
  readonly cols: number;
  readonly rows: number;
  readonly dilate: number;
  readonly pad: number;
  readonly format: AssetOutputFormat;
  readonly canonicalQuery: string;
}

export interface ProcessedImageAsset {
  readonly width: number;
  readonly height: number;
  readonly format: AssetOutputFormat;
  readonly rgba: Uint8Array;
  readonly outputBuf: Buffer;
}

export interface CachedImageAssetResult {
  readonly hash: string;
  readonly cachePath: string;
  readonly cacheHit: boolean;
  readonly width: number;
  readonly height: number;
  readonly format: AssetOutputFormat;
  readonly outputBuf: Buffer;
}

export interface AssetDownsamplePluginOptions {
  /** Override disk cache directory (defaults to `<root>/node_modules/.cache/skigame-assets`). */
  readonly cacheDir?: string;
  /** Disable the fast Vitest string-URL bypass (used in plugin unit tests). */
  readonly disableVitestBypass?: boolean;
}

function parsePositiveIntParam(raw: string | null, name: string): number | undefined {
  if (raw === null || raw === '') return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid '${name}' query param '${raw}': expected positive integer`);
  }
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid '${name}' query param '${raw}': expected positive integer`);
  }
  return n;
}

function parseNonNegativeIntParam(raw: string | null, name: string, defaultVal: number): number {
  if (raw === null || raw === '') return defaultVal;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid '${name}' query param '${raw}': expected non-negative integer`);
  }
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`Invalid '${name}' query param '${raw}': expected non-negative integer`);
  }
  return n;
}

/**
 * Parses `*.png?...` query params for build-time sharp downsampling, format transcoding,
 * and cell-safe edge dilation. Returns `null` for untouched plain PNG imports.
 */
export function parseAssetDownsampleQuery(queryString: string): AssetDownsampleQuery | null {
  if (!queryString) return null;
  const search = new URLSearchParams(queryString);
  if (!search.has('w') && !search.has('h') && !search.has('dilate') && !search.has('format')) {
    return null;
  }

  const width = parsePositiveIntParam(search.get('w'), 'w');
  const height = parsePositiveIntParam(search.get('h'), 'h');
  const cols = parsePositiveIntParam(search.get('cols'), 'cols') ?? 1;
  const rows = parsePositiveIntParam(search.get('rows'), 'rows') ?? 1;
  const rawDilate = parseNonNegativeIntParam(search.get('dilate'), 'dilate', 0);
  const dilate = Math.min(8, rawDilate);
  const pad = parseNonNegativeIntParam(search.get('pad'), 'pad', 1);

  const rawFormat = (search.get('format') ?? 'png').toLowerCase();
  if (rawFormat !== 'png' && rawFormat !== 'webp') {
    throw new Error(`Invalid 'format' query param '${rawFormat}': expected png|webp`);
  }
  const format: AssetOutputFormat = rawFormat;

  const canonicalParts: string[] = [];
  if (width !== undefined) canonicalParts.push(`w=${width}`);
  if (height !== undefined) canonicalParts.push(`h=${height}`);
  canonicalParts.push(`cols=${cols}`, `rows=${rows}`, `dilate=${dilate}`, `pad=${pad}`);
  canonicalParts.push(`format=${format}`);

  return {
    width,
    height,
    cols,
    rows,
    dilate,
    pad,
    format,
    canonicalQuery: canonicalParts.join('&'),
  };
}

/**
 * Clears the outer `pad` pixel border of every `(cols × rows)` grid cell to transparent `(0,0,0,0)`
 * so mipmaps and bilinear filtering never bleed across adjacent sprite cells.
 */
export function clearCellBorders(
  rgba: Uint8Array,
  width: number,
  height: number,
  cols: number,
  rows: number,
  pad: number,
): void {
  if (pad <= 0) return;
  const cellW = Math.floor(width / cols);
  const cellH = Math.floor(height / rows);
  const effectivePad = Math.min(pad, Math.floor((Math.min(cellW, cellH) - 1) / 2));
  if (effectivePad <= 0) return;

  for (let r = 0; r < rows; r++) {
    const y0 = r * cellH;
    const y1 = y0 + cellH;
    for (let c = 0; c < cols; c++) {
      const x0 = c * cellW;
      const x1 = x0 + cellW;

      for (let py = 0; py < effectivePad; py++) {
        const topRow = (y0 + py) * width;
        const botRow = (y1 - 1 - py) * width;
        for (let x = x0; x < x1; x++) {
          const ti = (topRow + x) * 4;
          const bi = (botRow + x) * 4;
          rgba[ti] = 0;
          rgba[ti + 1] = 0;
          rgba[ti + 2] = 0;
          rgba[ti + 3] = 0;
          rgba[bi] = 0;
          rgba[bi + 1] = 0;
          rgba[bi + 2] = 0;
          rgba[bi + 3] = 0;
        }
      }

      for (let y = y0 + effectivePad; y < y1 - effectivePad; y++) {
        const row = y * width;
        for (let px = 0; px < effectivePad; px++) {
          const li = (row + x0 + px) * 4;
          const ri = (row + x1 - 1 - px) * 4;
          rgba[li] = 0;
          rgba[li + 1] = 0;
          rgba[li + 2] = 0;
          rgba[li + 3] = 0;
          rgba[ri] = 0;
          rgba[ri + 1] = 0;
          rgba[ri + 2] = 0;
          rgba[ri + 3] = 0;
        }
      }
    }
  }
}

/**
 * Cell-border-safe BFS frontier RGB edge dilation into `alpha === 0` pixels.
 * Strictly clamps neighbor lookups inside each `(cols × rows)` cell so adjacent cells never bleed,
 * while preserving exact `alpha === 0` transparency.
 */
export function dilateRgbaCells(
  rgba: Uint8Array,
  width: number,
  height: number,
  cols: number,
  rows: number,
  passes: number,
): void {
  if (passes <= 0) return;
  const cellW = Math.floor(width / cols);
  const cellH = Math.floor(height / rows);
  const cellPixels = cellW * cellH;
  const hasColor = new Uint8Array(cellPixels);
  const queued = new Uint8Array(cellPixels);
  let frontier = new Int32Array(cellPixels);
  let nextFrontier = new Int32Array(cellPixels);
  const outRgb = new Uint8Array(cellPixels * 3);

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
          if (rgba[(gRow + lx) * 4 + 3]! > 0) {
            hasColor[lRow + lx] = 1;
          }
        }
      }

      let frontierLen = 0;
      for (let ly = 0; ly < cellH; ly++) {
        const lRow = ly * cellW;
        for (let lx = 0; lx < cellW; lx++) {
          const lIdx = lRow + lx;
          if (hasColor[lIdx] !== 1) continue;
          const nyStart = ly > 0 ? ly - 1 : 0;
          const nyEnd = ly + 1 < cellH ? ly + 1 : cellH - 1;
          const nxStart = lx > 0 ? lx - 1 : 0;
          const nxEnd = lx + 1 < cellW ? lx + 1 : cellW - 1;
          for (let ny = nyStart; ny <= nyEnd; ny++) {
            const nRow = ny * cellW;
            for (let nx = nxStart; nx <= nxEnd; nx++) {
              const nIdx = nRow + nx;
              if (hasColor[nIdx] === 0 && queued[nIdx] === 0) {
                queued[nIdx] = 1;
                frontier[frontierLen++] = nIdx;
              }
            }
          }
        }
      }

      for (let pass = 0; pass < passes && frontierLen > 0; pass++) {
        for (let f = 0; f < frontierLen; f++) {
          const lIdx = frontier[f]!;
          const ly = Math.floor(lIdx / cellW);
          const lx = lIdx - ly * cellW;
          const nyStart = ly > 0 ? ly - 1 : 0;
          const nyEnd = ly + 1 < cellH ? ly + 1 : cellH - 1;
          const nxStart = lx > 0 ? lx - 1 : 0;
          const nxEnd = lx + 1 < cellW ? lx + 1 : cellW - 1;

          let rSum = 0;
          let gSum = 0;
          let bSum = 0;
          let count = 0;
          for (let ny = nyStart; ny <= nyEnd; ny++) {
            const nRow = ny * cellW;
            const gNRow = (y0 + ny) * width + x0;
            for (let nx = nxStart; nx <= nxEnd; nx++) {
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
            const nyStart = ly > 0 ? ly - 1 : 0;
            const nyEnd = ly + 1 < cellH ? ly + 1 : cellH - 1;
            const nxStart = lx > 0 ? lx - 1 : 0;
            const nxEnd = lx + 1 < cellW ? lx + 1 : cellW - 1;
            for (let ny = nyStart; ny <= nyEnd; ny++) {
              const nRow = ny * cellW;
              for (let nx = nxStart; nx <= nxEnd; nx++) {
                const nIdx = nRow + nx;
                if (hasColor[nIdx] === 0 && queued[nIdx] === 0) {
                  queued[nIdx] = 1;
                  nextFrontier[nextLen++] = nIdx;
                }
              }
            }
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
 * `sharp`-powered image processing pipeline:
 * decode & Lanczos3 premultiplied downsample -> per-cell transparent outer border clamp ->
 * cell-border-safe RGB edge dilation -> lossless PNG or alpha-preserving WebP (`exact: true`).
 */
export async function processImageAsset(
  srcBytes: Uint8Array,
  query: AssetDownsampleQuery,
): Promise<ProcessedImageAsset> {
  const input = Buffer.isBuffer(srcBytes)
    ? srcBytes
    : Buffer.from(srcBytes.buffer, srcBytes.byteOffset, srcBytes.byteLength);

  const meta = await sharp(input).metadata();
  const srcW = meta.width ?? 0;
  const srcH = meta.height ?? 0;
  if (srcW <= 0 || srcH <= 0) {
    throw new Error('Failed to read source image dimensions');
  }

  let dstW = query.width ?? srcW;
  let dstH = query.height ?? srcH;
  if (query.width !== undefined && query.height === undefined) {
    dstH = Math.max(1, Math.round((srcH * query.width) / srcW));
  } else if (query.height !== undefined && query.width === undefined) {
    dstW = Math.max(1, Math.round((srcW * query.height) / srcH));
  }

  if ((query.cols > 1 && dstW % query.cols !== 0) || (query.rows > 1 && dstH % query.rows !== 0)) {
    throw new Error(
      `Downsampled image dimensions ${dstW}x${dstH} are not evenly divisible by grid ${query.cols}x${query.rows}`,
    );
  }

  let pipeline = sharp(input).ensureAlpha();
  if (dstW !== srcW || dstH !== srcH) {
    pipeline = pipeline.resize(dstW, dstH, {
      kernel: sharp.kernel.lanczos3,
      fit: 'fill',
    });
  }

  const { data, info } = await pipeline.raw().toBuffer({ resolveWithObject: true });
  const rgba = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

  clearCellBorders(rgba, info.width, info.height, query.cols, query.rows, query.pad);
  if (query.dilate > 0) {
    dilateRgbaCells(rgba, info.width, info.height, query.cols, query.rows, query.dilate);
  }

  const encoder = sharp(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), {
    raw: { width: info.width, height: info.height, channels: 4 },
  });

  // Lossless exact WebP (`lossless: true, exact: true`) avoids 4:2:0 chroma subsampling blur
  // AND preserves dilated RGB values on `alpha === 0` pixels bit-exactly.
  const outputBuf =
    query.format === 'webp'
      ? await encoder.webp({ lossless: true, exact: true, effort: 6 }).toBuffer()
      : await encoder
          .png({ compressionLevel: 9, adaptiveFiltering: true, palette: false })
          .toBuffer();

  return {
    width: info.width,
    height: info.height,
    format: query.format,
    rgba,
    outputBuf,
  };
}

export function computeAssetCacheHash(
  srcBytes: Uint8Array,
  canonicalQuery: string,
  algoVersion = ASSET_DOWNSAMPLE_ALGO_VERSION,
): string {
  const hasher = crypto.createHash('sha256');
  hasher.update(srcBytes);
  hasher.update('\0');
  hasher.update(canonicalQuery);
  hasher.update('\0');
  hasher.update(algoVersion);
  return hasher.digest('hex').slice(0, 24);
}

/**
 * Loads a content-hashed processed image from `cacheDir` or builds and atomically persists it.
 */
export async function getOrBuildCachedImageAsset(
  absPath: string,
  query: AssetDownsampleQuery,
  cacheDir: string,
): Promise<CachedImageAssetResult> {
  const srcBytes = fs.readFileSync(absPath);
  const hash = computeAssetCacheHash(srcBytes, query.canonicalQuery);
  const ext = query.format;
  const cachePath = path.join(cacheDir, `${hash}.${ext}`);

  if (fs.existsSync(cachePath)) {
    const outputBuf = fs.readFileSync(cachePath);
    try {
      const meta = await sharp(outputBuf).metadata();
      if (meta.width && meta.height) {
        return {
          hash,
          cachePath,
          cacheHit: true,
          width: meta.width,
          height: meta.height,
          format: query.format,
          outputBuf,
        };
      }
    } catch {
      // Corrupt cache entry: fall through and rebuild
    }
  }

  const processed = await processImageAsset(srcBytes, query);
  fs.mkdirSync(cacheDir, { recursive: true });
  const tmpPath = `${cachePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmpPath, processed.outputBuf);
  try {
    fs.renameSync(tmpPath, cachePath);
  } catch {
    if (!fs.existsSync(cachePath)) {
      fs.writeFileSync(cachePath, processed.outputBuf);
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup race
    }
  }

  return {
    hash,
    cachePath,
    cacheHit: false,
    width: processed.width,
    height: processed.height,
    format: query.format,
    outputBuf: processed.outputBuf,
  };
}

function normalizeBasePath(base: string): string {
  if (!base || base === './') return '/';
  const leading = base.startsWith('/') ? base : `/${base}`;
  return leading.endsWith('/') ? leading : `${leading}/`;
}

function contentTypeForFormat(format: AssetOutputFormat): string {
  return format === 'webp' ? 'image/webp' : 'image/png';
}

/**
 * `sharp`-powered Vite plugin that downsamples, transcodes (PNG or alpha-exact WebP), and
 * cell-dilates `*.png?w=...&h=...&dilate=...&format=webp` sprite sheets at build/dev time with
 * a content-hashed SHA-256 disk cache in `node_modules/.cache/skigame-assets/` while leaving
 * master PNGs on disk untouched.
 */
export function assetDownsamplePlugin(options: AssetDownsamplePluginOptions = {}): Plugin {
  let command: 'serve' | 'build' = 'serve';
  let normalizedBase = '/';
  let resolvedCacheDir = options.cacheDir ?? '';
  const servedBuffers = new Map<string, { readonly buf: Buffer; readonly format: AssetOutputFormat }>();

  return {
    name: 'skigame-asset-downsample',
    enforce: 'pre',

    configResolved(config: ResolvedConfig): void {
      command = config.command;
      normalizedBase = normalizeBasePath(config.base);
      resolvedCacheDir =
        options.cacheDir ?? path.join(config.root, 'node_modules', '.cache', 'skigame-assets');
    },

    async resolveId(source, importer) {
      const qIdx = source.indexOf('?');
      if (qIdx < 0) return null;
      const filePart = source.slice(0, qIdx);
      if (!filePart.toLowerCase().endsWith('.png')) return null;

      const queryStr = source.slice(qIdx + 1);
      const parsed = parseAssetDownsampleQuery(queryStr);
      if (!parsed) return null;

      let absPath: string | null = null;
      if (importer) {
        const cleanImporter = importer.split('?')[0] ?? importer;
        const resolved = await this.resolve(filePart, cleanImporter, { skipSelf: true });
        if (resolved?.id) {
          absPath = resolved.id.split('?')[0] ?? resolved.id;
        } else {
          absPath = path.resolve(path.dirname(cleanImporter), filePart);
        }
      } else if (path.isAbsolute(filePart)) {
        absPath = filePart;
      }

      if (!absPath) return null;
      return `${VIRTUAL_ASSET_PREFIX}${absPath}?${parsed.canonicalQuery}`;
    },

    async load(id) {
      if (!id.startsWith(VIRTUAL_ASSET_PREFIX)) return null;
      const payload = id.slice(VIRTUAL_ASSET_PREFIX.length);
      const qIdx = payload.indexOf('?');
      if (qIdx < 0) return null;

      const absPath = payload.slice(0, qIdx);
      const queryStr = payload.slice(qIdx + 1);
      const parsed = parseAssetDownsampleQuery(queryStr);
      if (!parsed) return null;

      if (process.env.VITEST && !options.disableVitestBypass) {
        const stubUrl = `/assets/${path.basename(absPath)}?${parsed.canonicalQuery}`;
        return `export default ${JSON.stringify(stubUrl)};`;
      }

      if (typeof this.addWatchFile === 'function') {
        this.addWatchFile(absPath);
      }

      const cacheDir =
        resolvedCacheDir || path.join(process.cwd(), 'node_modules', '.cache', 'skigame-assets');
      const result = await getOrBuildCachedImageAsset(absPath, parsed, cacheDir);
      const ext = result.format;

      if (command === 'build') {
        const baseName = path.basename(absPath, path.extname(absPath));
        const refId = this.emitFile({
          type: 'asset',
          name: `${baseName}-${result.width}x${result.height}.${ext}`,
          source: result.outputBuf,
        });
        return `export default import.meta.ROLLUP_FILE_URL_${refId};`;
      }

      const serveKey = `${result.hash}.${ext}`;
      servedBuffers.set(serveKey, { buf: result.outputBuf, format: result.format });
      const devUrl = `${normalizedBase}${DEV_ASSET_ROUTE_SEGMENT}/${serveKey}`;
      return `export default ${JSON.stringify(devUrl)};`;
    },

    configureServer(server) {
      const routeRe = new RegExp(`/${DEV_ASSET_ROUTE_SEGMENT}/([a-f0-9]+)\\.(png|webp)(?:\\?.*)?$`);

      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        const match = routeRe.exec(url);
        if (!match?.[1] || !match[2]) {
          next();
          return;
        }
        const hash = match[1];
        const format = match[2] as AssetOutputFormat;
        const serveKey = `${hash}.${format}`;
        let entry = servedBuffers.get(serveKey);
        if (!entry && resolvedCacheDir) {
          const diskPath = path.join(resolvedCacheDir, serveKey);
          if (fs.existsSync(diskPath)) {
            entry = { buf: fs.readFileSync(diskPath), format };
            servedBuffers.set(serveKey, entry);
          }
        }
        if (!entry) {
          next();
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', contentTypeForFormat(entry.format));
        res.setHeader('Content-Length', String(entry.buf.length));
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.end(entry.buf);
      });
    },
  };
}
