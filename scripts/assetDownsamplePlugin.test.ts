import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { ResolvedConfig, ViteDevServer } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  assetDownsamplePlugin,
  computeAssetCacheHash,
  coverImagePreloadPlugin,
  DEV_ASSET_ROUTE_SEGMENT,
  getOrBuildCachedImageAsset,
  parseAssetDownsampleQuery,
  processImageAsset,
  VIRTUAL_ASSET_PREFIX,
} from './assetDownsamplePlugin';
import { decodePngToRgba, encodeRgbaPng } from './importSpriteStrip';

async function makeTestGridPng(
  width: number,
  height: number,
  paint: (x: number, y: number) => [number, number, number, number],
): Promise<Buffer> {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = paint(x, y);
      const o = (y * width + x) * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = a;
    }
  }
  return encodeRgbaPng(width, height, rgba);
}

describe('scripts/assetDownsamplePlugin sharp-powered downsampling, WebP/PNG transcoding & caching', () => {
  it('parses downsample/dilate/format query parameters and ignores plain PNG imports', () => {
    expect(parseAssetDownsampleQuery('')).toBeNull();
    expect(parseAssetDownsampleQuery('url')).toBeNull();

    const parsedPng = parseAssetDownsampleQuery('w=1024&h=256&cols=8&rows=1&dilate=4');
    expect(parsedPng).toEqual({
      width: 1024,
      height: 256,
      cols: 8,
      rows: 1,
      dilate: 4,
      pad: 1,
      format: 'png',
      canonicalQuery: 'w=1024&h=256&cols=8&rows=1&dilate=4&pad=1&format=png',
    });

    const parsedWebp = parseAssetDownsampleQuery('w=512&h=128&cols=4&rows=1&dilate=4&format=webp');
    expect(parsedWebp).toEqual({
      width: 512,
      height: 128,
      cols: 4,
      rows: 1,
      dilate: 4,
      pad: 1,
      format: 'webp',
      canonicalQuery: 'w=512&h=128&cols=4&rows=1&dilate=4&pad=1&format=webp',
    });

    // Dilate clamps at 8; quality validates 1..100 and omits q from canonicalQuery when unset
    expect(parseAssetDownsampleQuery('dilate=99')?.dilate).toBe(8);
    expect(parseAssetDownsampleQuery('q=82&format=webp', 0)).toEqual({
      width: undefined,
      height: undefined,
      cols: 1,
      rows: 1,
      dilate: 0,
      pad: 0,
      quality: 82,
      format: 'webp',
      canonicalQuery: 'cols=1&rows=1&dilate=0&pad=0&q=82&format=webp',
    });
    expect(() => parseAssetDownsampleQuery('q=0&format=webp')).toThrow(/Invalid 'q'/);
    expect(() => parseAssetDownsampleQuery('q=101&format=webp')).toThrow(/Invalid 'q'/);
    expect(() => parseAssetDownsampleQuery('w=0')).toThrow(/Invalid 'w'/);
    expect(() => parseAssetDownsampleQuery('h=abc')).toThrow(/Invalid 'h'/);
    expect(() => parseAssetDownsampleQuery('format=gif')).toThrow(/Invalid 'format'/);
  });

  it('transcodes opaque JPEGs to 3-channel lossy WebP without border clearing and caches by quality', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skigame-jpeg-webp-test-'));
    try {
      const cacheDir = path.join(tmpDir, 'cache');
      const w = 64;
      const h = 48;
      const rgb = Buffer.alloc(w * h * 3);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const o = (y * w + x) * 3;
          rgb[o] = Math.min(255, 60 + x * 3 + ((x * 7 + y * 13) % 29));
          rgb[o + 1] = Math.min(255, 80 + y * 3 + ((x * 11 + y * 5) % 23));
          rgb[o + 2] = Math.min(255, 110 + ((x ^ y) * 3) % 90);
        }
      }
      const srcJpg = await sharp(rgb, { raw: { width: w, height: h, channels: 3 } })
        .jpeg({ quality: 92 })
        .toBuffer();
      const srcPath = path.join(tmpDir, 'coverScene.jpg');
      fs.writeFileSync(srcPath, srcJpg);

      const q82 = parseAssetDownsampleQuery('q=82&format=webp', 0)!;
      const first = await getOrBuildCachedImageAsset(srcPath, q82, cacheDir);
      expect(first.cacheHit).toBe(false);
      expect(first.width).toBe(w);
      expect(first.height).toBe(h);
      expect(first.format).toBe('webp');

      const outMeta = await sharp(first.outputBuf).metadata();
      expect(outMeta.format).toBe('webp');
      expect(outMeta.channels).toBe(3);
      expect(outMeta.hasAlpha).toBe(false);

      // Outer 1px border stays opaque and brightly colored (never zeroed by pad clearing)
      const { data: outRgb } = await sharp(first.outputBuf).raw().toBuffer({ resolveWithObject: true });
      expect(outRgb[0]! + outRgb[1]! + outRgb[2]!).toBeGreaterThan(150);

      // Lossy WebP is substantially smaller than lossless WebP on textured JPEG content
      const losslessBuf = await sharp(srcJpg).webp({ lossless: true, effort: 6 }).toBuffer();
      expect(first.outputBuf.length).toBeLessThan(losslessBuf.length);

      // Second call hits SHA-256 disk cache
      const second = await getOrBuildCachedImageAsset(srcPath, q82, cacheDir);
      expect(second.cacheHit).toBe(true);
      expect(second.hash).toBe(first.hash);

      // Changing q invalidates SHA-256 cache hash
      const q70 = parseAssetDownsampleQuery('q=70&format=webp', 0)!;
      const third = await getOrBuildCachedImageAsset(srcPath, q70, cacheDir);
      expect(third.cacheHit).toBe(false);
      expect(third.hash).not.toBe(first.hash);
      expect(third.outputBuf.length).toBeLessThanOrEqual(first.outputBuf.length);

      // Vite plugin resolves and emits .jpg?q=82&format=webp as .webp without pad=1
      const plugin = assetDownsamplePlugin({ cacheDir, disableVitestBypass: true });
      const cfgHook =
        typeof plugin.configResolved === 'function'
          ? plugin.configResolved
          : plugin.configResolved!.handler;
      cfgHook.call({} as never, { command: 'build', base: '/skigame/', root: tmpDir } as ResolvedConfig);
      const resolveHook =
        typeof plugin.resolveId === 'function' ? plugin.resolveId : plugin.resolveId!.handler;
      const loadHook = typeof plugin.load === 'function' ? plugin.load : plugin.load!.handler;
      const importerPath = path.join(tmpDir, 'storybookArt.ts');
      fs.writeFileSync(importerPath, '');

      const virtualId = await resolveHook.call(
        { resolve: async () => null } as never,
        './coverScene.jpg?q=82&format=webp',
        importerPath,
        { attributes: {}, isEntry: false },
      );
      expect(String(virtualId)).toContain('pad=0&q=82&format=webp');
      const emitted: Array<{ name?: string; source?: Uint8Array | string }> = [];
      await loadHook.call(
        {
          addWatchFile: () => {},
          emitFile: (asset: { name?: string; source?: Uint8Array | string }) => {
            emitted.push(asset);
            return 'ref_jpg';
          },
        } as never,
        String(virtualId),
      );
      expect(emitted).toHaveLength(1);
      expect(emitted[0]!.name).toBe('coverScene-64x48.webp');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('downsamples with sharp Lanczos3, preserves clean 1px transparent borders, and dilates RGB without cross-cell bleed (PNG + WebP)', async () => {
    // 2x1 grid of 16x16 cells (32x16 master):
    // Cell 0 (left): bright yellow-orange sprite on transparent background
    // Cell 1 (right): bright cyan sprite on transparent background
    const masterPng = await makeTestGridPng(32, 16, (x, y) => {
      if (x >= 2 && x <= 13 && y >= 2 && y <= 13) {
        const a = x === 2 ? 128 : 255;
        return [240, 180, 40, a];
      }
      if (x >= 18 && x <= 29 && y >= 2 && y <= 13) {
        return [40, 210, 240, 255];
      }
      return [0, 0, 0, 0];
    });

    for (const qStr of [
      'w=16&h=8&cols=2&rows=1&dilate=3&pad=1&format=png',
      'w=16&h=8&cols=2&rows=1&dilate=3&pad=1&format=webp',
    ]) {
      const query = parseAssetDownsampleQuery(qStr)!;
      const out = await processImageAsset(masterPng, query);
      expect(out.width).toBe(16);
      expect(out.height).toBe(8);
      expect(out.format).toBe(query.format);

      const decoded = await decodePngToRgba(out.outputBuf);
      expect(decoded.width).toBe(16);
      expect(decoded.height).toBe(8);
      // Every RGBA byte — including dilated RGB on alpha === 0 pixels — must round-trip verbatim!
      expect(decoded.rgba).toEqual(out.rgba);

      // Every outer 1px border of BOTH 8x8 cells must have alpha === 0
      for (let cell = 0; cell < 2; cell++) {
        const cx0 = cell * 8;
        for (let ly = 0; ly < 8; ly++) {
          for (let lx = 0; lx < 8; lx++) {
            const isBorder = lx === 0 || lx === 7 || ly === 0 || ly === 7;
            if (isBorder) {
              expect(decoded.rgba[(ly * 16 + cx0 + lx) * 4 + 3]).toBe(0);
            }
          }
        }
      }

      // Premultiplied Lanczos3 downsample keeps semi-transparent edge RGB bright (no dark halo!)
      const cell0EdgeIdx = (4 * 16 + 1) * 4;
      expect(decoded.rgba[cell0EdgeIdx]).toBeGreaterThan(200);
      expect(decoded.rgba[cell0EdgeIdx + 1]).toBeGreaterThan(150);
      expect(decoded.rgba[cell0EdgeIdx + 3]).toBeGreaterThan(0);

      // Dilated transparent border of Cell 0 (x=7, y=4) must have Cell 0 warm RGB — NEVER Cell 1 cyan!
      const cell0RightBorder = (4 * 16 + 7) * 4;
      expect(decoded.rgba[cell0RightBorder + 3]).toBe(0);
      expect(decoded.rgba[cell0RightBorder]).toBeGreaterThan(200);
      expect(decoded.rgba[cell0RightBorder + 2]).toBeLessThan(80);

      // Dilated transparent border of Cell 1 (x=8, y=4) must have Cell 1 cyan RGB — NEVER Cell 0 orange!
      const cell1LeftBorder = (4 * 16 + 8) * 4;
      expect(decoded.rgba[cell1LeftBorder + 3]).toBe(0);
      expect(decoded.rgba[cell1LeftBorder]).toBeLessThan(80);
      expect(decoded.rgba[cell1LeftBorder + 2]).toBeGreaterThan(200);
    }
  });

  it('caches processed assets by SHA-256 content hash and invalidates cleanly on source or param edits', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skigame-asset-cache-test-'));
    try {
      const cacheDir = path.join(tmpDir, 'cache');
      const srcPath = path.join(tmpDir, 'sprite.png');
      const pngA = await makeTestGridPng(16, 16, (x, y) =>
        x >= 4 && x <= 11 && y >= 4 && y <= 11 ? [220, 60, 40, 255] : [0, 0, 0, 0],
      );
      fs.writeFileSync(srcPath, pngA);

      const query1 = parseAssetDownsampleQuery('w=8&h=8&dilate=2&format=webp')!;
      const first = await getOrBuildCachedImageAsset(srcPath, query1, cacheDir);
      expect(first.cacheHit).toBe(false);
      expect(first.width).toBe(8);
      expect(first.height).toBe(8);
      expect(first.format).toBe('webp');
      expect(first.cachePath.endsWith('.webp')).toBe(true);
      expect(fs.existsSync(first.cachePath)).toBe(true);

      // Second build with identical source & params -> disk cache HIT
      const second = await getOrBuildCachedImageAsset(srcPath, query1, cacheDir);
      expect(second.cacheHit).toBe(true);
      expect(second.hash).toBe(first.hash);
      expect(second.outputBuf.equals(first.outputBuf)).toBe(true);

      // Changing query params -> cache MISS with new hash
      const query2 = parseAssetDownsampleQuery('w=8&h=8&dilate=4&format=png')!;
      const third = await getOrBuildCachedImageAsset(srcPath, query2, cacheDir);
      expect(third.cacheHit).toBe(false);
      expect(third.hash).not.toBe(first.hash);
      expect(third.cachePath.endsWith('.png')).toBe(true);

      // Changing source bytes -> cache MISS with new hash
      const pngB = await makeTestGridPng(16, 16, (x, y) =>
        x >= 4 && x <= 11 && y >= 4 && y <= 11 ? [40, 180, 90, 255] : [0, 0, 0, 0],
      );
      fs.writeFileSync(srcPath, pngB);
      const fourth = await getOrBuildCachedImageAsset(srcPath, query1, cacheDir);
      expect(fourth.cacheHit).toBe(false);
      expect(fourth.hash).not.toBe(first.hash);
      expect(computeAssetCacheHash(pngA, query1.canonicalQuery)).toBe(first.hash);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports Vite build emitFile and dev middleware hooks identically under base /skigame/ for WebP and PNG', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skigame-asset-plugin-test-'));
    try {
      const cacheDir = path.join(tmpDir, 'cache');
      const srcPath = path.join(tmpDir, 'treeSprites.png');
      const importerPath = path.join(tmpDir, 'spriteAtlas.ts');
      fs.writeFileSync(
        srcPath,
        await makeTestGridPng(16, 8, (x, y) =>
          x >= 2 && x <= 13 && y >= 2 && y <= 5 ? [50, 140, 70, 255] : [0, 0, 0, 0],
        ),
      );
      fs.writeFileSync(importerPath, '');

      const buildPlugin = assetDownsamplePlugin({ cacheDir, disableVitestBypass: true });
      const callConfigResolved = (
        plugin: ReturnType<typeof assetDownsamplePlugin>,
        cfg: Partial<ResolvedConfig>,
      ): void => {
        const hook = plugin.configResolved;
        if (typeof hook === 'function') {
          hook.call({} as never, cfg as ResolvedConfig);
        } else if (hook && 'handler' in hook) {
          hook.handler.call({} as never, cfg as ResolvedConfig);
        }
      };

      callConfigResolved(buildPlugin, { command: 'build', base: '/skigame/', root: tmpDir });

      const resolveHook =
        typeof buildPlugin.resolveId === 'function'
          ? buildPlugin.resolveId
          : buildPlugin.resolveId!.handler;
      const loadHook =
        typeof buildPlugin.load === 'function' ? buildPlugin.load : buildPlugin.load!.handler;

      const fakeResolveCtx = { resolve: async () => null };
      // Untouched plain PNG passes through
      const plainId = await resolveHook.call(
        fakeResolveCtx as never,
        './treeSprites.png',
        importerPath,
        { attributes: {}, isEntry: false },
      );
      expect(plainId).toBeNull();

      // Downsampled WebP resolves to virtual id
      const virtualId = await resolveHook.call(
        fakeResolveCtx as never,
        './treeSprites.png?w=8&h=4&cols=2&rows=1&dilate=2&format=webp',
        importerPath,
        { attributes: {}, isEntry: false },
      );
      expect(typeof virtualId).toBe('string');
      expect(String(virtualId).startsWith(VIRTUAL_ASSET_PREFIX)).toBe(true);

      const emittedAssets: Array<{ name?: string; source?: Uint8Array | string }> = [];
      const buildCode = await loadHook.call(
        {
          addWatchFile: () => {},
          emitFile: (asset: { name?: string; source?: Uint8Array | string }) => {
            emittedAssets.push(asset);
            return 'ref_123';
          },
        } as never,
        String(virtualId),
      );
      expect(buildCode).toBe('export default import.meta.ROLLUP_FILE_URL_ref_123;');
      expect(emittedAssets).toHaveLength(1);
      expect(emittedAssets[0]!.name).toBe('treeSprites-8x4.webp');
      const emittedImg = await decodePngToRgba(emittedAssets[0]!.source as Uint8Array);
      expect(emittedImg.width).toBe(8);
      expect(emittedImg.height).toBe(4);

      // 2. Serve mode registers middleware under /skigame/__skigame_asset__/<hash>.webp
      const servePlugin = assetDownsamplePlugin({ cacheDir, disableVitestBypass: true });
      callConfigResolved(servePlugin, { command: 'serve', base: '/skigame/', root: tmpDir });
      const serveLoadHook =
        typeof servePlugin.load === 'function' ? servePlugin.load : servePlugin.load!.handler;
      const serveCode = await serveLoadHook.call(
        { addWatchFile: () => {} } as never,
        String(virtualId),
      );
      expect(String(serveCode)).toContain(`/skigame/${DEV_ASSET_ROUTE_SEGMENT}/`);

      let registeredMw:
        | ((
            req: { url?: string },
            res: {
              statusCode: number;
              headers: Record<string, string>;
              setHeader: (k: string, v: string) => void;
              end: (body: Buffer) => void;
            },
            next: () => void,
          ) => void)
        | null = null;
      const cfgServerHook =
        typeof servePlugin.configureServer === 'function'
          ? servePlugin.configureServer
          : servePlugin.configureServer!.handler;
      cfgServerHook.call({} as never, {
        middlewares: {
          use: (fn: typeof registeredMw) => {
            registeredMw = fn;
          },
        },
      } as unknown as ViteDevServer);
      expect(registeredMw).not.toBeNull();

      const devUrlMatch = /"(\/skigame\/__skigame_asset__\/[a-f0-9]+\.webp)"/.exec(
        String(serveCode),
      );
      expect(devUrlMatch?.[1]).toBeDefined();

      let servedBody: Buffer | null = null;
      const headers: Record<string, string> = {};
      const resObj = {
        statusCode: 0,
        headers,
        setHeader(k: string, v: string) {
          headers[k] = v;
        },
        end(body: Buffer) {
          servedBody = body;
        },
      };
      let nextCalled = false;
      registeredMw!({ url: devUrlMatch![1] }, resObj, () => {
        nextCalled = true;
      });
      expect(nextCalled).toBe(false);
      expect(resObj.statusCode).toBe(200);
      expect(headers['Content-Type']).toBe('image/webp');
      expect(servedBody).not.toBeNull();
      const servedDecoded = await decodePngToRgba(servedBody!);
      expect(servedDecoded.width).toBe(8);
      expect(servedDecoded.height).toBe(4);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('coverImagePreloadPlugin', () => {
  it('injects a high-priority WebP preload link when coverScene-*.webp is in the bundle and returns [] otherwise', () => {
    const plugin = coverImagePreloadPlugin();
    (plugin.configResolved as (cfg: ResolvedConfig) => void)({
      base: '/skigame/',
    } as ResolvedConfig);

    const hook = plugin.transformIndexHtml as {
      order: string;
      handler: (html: string, ctx: { bundle?: Record<string, { type: string; fileName: string }> }) => unknown[];
    };
    expect(hook.order).toBe('post');

    expect(hook.handler('<html></html>', {})).toEqual([]);
    expect(
      hook.handler('<html></html>', {
        bundle: {
          'assets/menuVista-abc.webp': { type: 'asset', fileName: 'assets/menuVista-abc.webp' },
        },
      }),
    ).toEqual([]);

    expect(
      hook.handler('<html></html>', {
        bundle: {
          'assets/coverScene-1152x864-B9woPLUE.webp': {
            type: 'asset',
            fileName: 'assets/coverScene-1152x864-B9woPLUE.webp',
          },
          'assets/menuVista-abc.webp': { type: 'asset', fileName: 'assets/menuVista-abc.webp' },
        },
      }),
    ).toEqual([
      {
        tag: 'link',
        attrs: {
          rel: 'preload',
          as: 'image',
          type: 'image/webp',
          fetchpriority: 'high',
          href: '/skigame/assets/coverScene-1152x864-B9woPLUE.webp',
        },
        injectTo: 'head',
      },
    ]);
  });
});
