import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { Plugin, ResolvedConfig } from 'vite';
import { dilateRgbaCells } from './importSpriteStrip';

export { dilateRgbaCells };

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
  readonly quality?: number;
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

function parseIntParam(
  raw: string | null,
  name: string,
  min: number,
  max?: number,
): number | undefined {
  if (raw === null || raw === '') return undefined;
  const range = max !== undefined ? `${min}..${max}` : `>= ${min}`;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid '${name}' query param '${raw}': expected integer ${range}`);
  }
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n < min || (max !== undefined && n > max)) {
    throw new Error(`Invalid '${name}' query param '${raw}': expected integer ${range}`);
  }
  return n;
}

/**
 * Parses `*.png?...` / `*.jpg?...` query params for build-time sharp downsampling,
 * format transcoding, and cell-safe edge dilation. Returns `null` for plain untouched imports.
 */
export function parseAssetDownsampleQuery(
  queryString: string,
  defaultPad = 1,
): AssetDownsampleQuery | null {
  if (!queryString) return null;
  const search = new URLSearchParams(queryString);
  if (
    !search.has('w') &&
    !search.has('h') &&
    !search.has('dilate') &&
    !search.has('format') &&
    !search.has('q')
  ) {
    return null;
  }

  const width = parseIntParam(search.get('w'), 'w', 1);
  const height = parseIntParam(search.get('h'), 'h', 1);
  const cols = parseIntParam(search.get('cols'), 'cols', 1) ?? 1;
  const rows = parseIntParam(search.get('rows'), 'rows', 1) ?? 1;
  const dilate = Math.min(8, parseIntParam(search.get('dilate'), 'dilate', 0) ?? 0);
  const pad = parseIntParam(search.get('pad'), 'pad', 0) ?? defaultPad;
  const quality = parseIntParam(search.get('q'), 'q', 1, 100);

  const rawFormat = (search.get('format') ?? 'png').toLowerCase();
  if (rawFormat !== 'png' && rawFormat !== 'webp') {
    throw new Error(`Invalid 'format' query param '${rawFormat}': expected png|webp`);
  }
  const format: AssetOutputFormat = rawFormat;

  const canonicalParts: string[] = [];
  if (width !== undefined) canonicalParts.push(`w=${width}`);
  if (height !== undefined) canonicalParts.push(`h=${height}`);
  canonicalParts.push(`cols=${cols}`, `rows=${rows}`, `dilate=${dilate}`, `pad=${pad}`);
  if (quality !== undefined) canonicalParts.push(`q=${quality}`);
  canonicalParts.push(`format=${format}`);

  return {
    width,
    height,
    cols,
    rows,
    dilate,
    pad,
    ...(quality !== undefined ? { quality } : {}),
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
        const topStart = ((y0 + py) * width + x0) * 4;
        const botStart = ((y1 - 1 - py) * width + x0) * 4;
        rgba.fill(0, topStart, topStart + cellW * 4);
        rgba.fill(0, botStart, botStart + cellW * 4);
      }
      for (let y = y0 + effectivePad; y < y1 - effectivePad; y++) {
        const rowBase = y * width;
        rgba.fill(0, (rowBase + x0) * 4, (rowBase + x0 + effectivePad) * 4);
        rgba.fill(0, (rowBase + x1 - effectivePad) * 4, (rowBase + x1) * 4);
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

  // Opaque JPEG fast path: keep 3-channel RGB without alpha border erasure or dilation,
  // and encode lossy WebP (`quality`) when format === 'webp'.
  if (meta.format === 'jpeg' && query.dilate === 0 && query.pad === 0) {
    let jpegPipeline = sharp(input);
    if (dstW !== srcW || dstH !== srcH) {
      jpegPipeline = jpegPipeline.resize(dstW, dstH, {
        kernel: sharp.kernel.lanczos3,
        fit: 'fill',
      });
    }
    const outputBuf =
      query.format === 'webp'
        ? await jpegPipeline.webp({ quality: query.quality ?? 82, effort: 6 }).toBuffer()
        : await jpegPipeline
            .png({ compressionLevel: 9, adaptiveFiltering: true, palette: false })
            .toBuffer();

    return {
      width: dstW,
      height: dstH,
      format: query.format,
      rgba: new Uint8Array(0),
      outputBuf,
    };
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

  // Lossless exact WebP (`lossless: true, exact: true`) preserves dilated RGB on `alpha === 0`
  // sprite pixels bit-exactly; explicit `q` without dilation opts into lossy WebP.
  const webpOptions =
    query.quality !== undefined && query.dilate === 0
      ? { quality: query.quality, effort: 6 }
      : { lossless: true, exact: true, effort: 6 };
  const outputBuf =
    query.format === 'webp'
      ? await encoder.webp(webpOptions).toBuffer()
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
      if (!/\.(png|jpe?g)$/i.test(filePart)) return null;

      const isJpeg = /\.jpe?g$/i.test(filePart);
      const queryStr = source.slice(qIdx + 1);
      const parsed = parseAssetDownsampleQuery(queryStr, isJpeg ? 0 : 1);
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
      const isJpeg = /\.jpe?g$/i.test(absPath);
      const parsed = parseAssetDownsampleQuery(queryStr, isJpeg ? 0 : 1);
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

/**
 * Injects a high-priority `<link rel="preload" as="image" type="image/webp" fetchpriority="high">`
 * tag for the emitted `coverScene-*.webp` hero artwork so it downloads in parallel with the shell JS.
 */
export function coverImagePreloadPlugin(): Plugin {
  let normalizedBase = '/';

  return {
    name: 'skigame-cover-image-preload',

    configResolved(config: ResolvedConfig): void {
      normalizedBase = normalizeBasePath(config.base);
    },

    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        if (!ctx.bundle) return [];
        for (const item of Object.values(ctx.bundle)) {
          if (item.type === 'asset' && /^assets\/coverScene-.*\.webp$/i.test(item.fileName)) {
            return [
              {
                tag: 'link',
                attrs: {
                  rel: 'preload',
                  as: 'image',
                  type: 'image/webp',
                  fetchpriority: 'high',
                  href: `${normalizedBase}${item.fileName}`,
                },
                injectTo: 'head',
              },
            ];
          }
        }
        return [];
      },
    },
  };
}
