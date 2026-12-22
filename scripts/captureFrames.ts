import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import {
  CAPTURE_GROUPS,
  CAPTURE_VIEWPORTS,
  CAPTURE_VIEWPORT_IDS,
  type CaptureApplyResult,
  type CaptureGroup,
  type CaptureManifest,
  type CaptureManifestEntry,
  type CaptureScenarioSpec,
  type CaptureViewportId,
  type CaptureViewportPreset,
} from './captureTypes.ts';
import { decodeRgbaPng, encodeRgbaPng } from './importSpriteStrip.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT_DIR = '.captures/latest';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export const BUILTIN_SMOKE_SCENARIOS: readonly CaptureScenarioSpec[] = [
  {
    id: 'smoke-powder-bowl',
    group: 'biomes',
    title: 'Smoke: Powder Bowl Meadow + HUD',
    description:
      'Built-in smoke capture skiing down Powder Bowl Meadow with active gameplay HUD and sunny weather.',
    viewports: ['desktop'],
    seed: 1042,
    gameMode: 'campaign',
    campaignLevel: 1,
    startStageId: 'powder-bowl',
    skierId: 'skier_badger',
    overlayMode: 'playing',
    clockElapsedRatio: 0.08,
    blizzardEnabled: false,
    hideHud: false,
    carriedPresentsCount: 4,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 60, steer: 0 },
    ],
  },
  {
    id: 'smoke-blizzard-strip',
    group: 'weather',
    title: 'Smoke: Blizzard Ridge 2-Frame Strip',
    description:
      'Built-in 2-frame horizontal contact-sheet smoke capture on Blizzard Ridge with blizzard forced on.',
    viewports: ['desktop'],
    seed: 3091,
    gameMode: 'endless',
    startStageId: 'blizzard-ridge',
    forkMode: 'lock',
    skierId: 'skier_fox',
    overlayMode: 'playing',
    clockElapsedRatio: 0.0,
    blizzardEnabled: true,
    hideHud: true,
    warmupSteps: [
      { ticks: 1, pushOff: true },
      { ticks: 75, steer: 0.1 },
    ],
    strip: {
      frames: 2,
      stepTicksBetweenFrames: 12,
      steer: 0.1,
    },
  },
];

export interface CaptureCliArgs {
  readonly help: boolean;
  readonly list: boolean;
  readonly scenarios: readonly string[];
  readonly allScenarios: boolean;
  readonly groups: readonly CaptureGroup[];
  readonly viewportArg?: string;
  readonly outDir: string;
  readonly chromiumPath?: string;
  readonly baseUrl?: string;
  readonly port?: number;
}

export interface ChromiumLaunchSpec {
  readonly binaryPath: string;
  readonly isHeadlessShell: boolean;
  readonly source: string;
}

export interface ChromiumDiscoveryOptions {
  readonly explicitPath?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly homeDir?: string;
  readonly pathExists?: (p: string) => boolean;
  readonly readDirNames?: (dir: string) => string[];
}

export interface DecodedRgbaImage {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

const VALID_GROUP_SET = new Set<string>(CAPTURE_GROUPS);
const VALID_VIEWPORT_SET = new Set<string>(CAPTURE_VIEWPORT_IDS);

function splitCsvValues(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Parses CLI flags for `scripts/captureFrames.ts`.
 */
export function parseCaptureCliArgs(argv: readonly string[]): CaptureCliArgs {
  let help = false;
  let list = false;
  let allScenarios = false;
  const scenarios: string[] = [];
  const groups: CaptureGroup[] = [];
  let viewportArg: string | undefined;
  let outDir = DEFAULT_OUT_DIR;
  let chromiumPath: string | undefined;
  let baseUrl: string | undefined;
  let port: number | undefined;

  const requireValue = (flag: string, idx: number): string => {
    const val = argv[idx + 1];
    if (!val || val.startsWith('-')) {
      throw new Error(`Missing value for ${flag}`);
    }
    return val;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--list') {
      list = true;
    } else if (arg === '--scenario' || arg.startsWith('--scenario=')) {
      const raw = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : requireValue('--scenario', i++);
      for (const token of splitCsvValues(raw)) {
        if (token.toLowerCase() === 'all') {
          allScenarios = true;
        } else {
          scenarios.push(token);
        }
      }
    } else if (arg === '--group' || arg.startsWith('--group=')) {
      const raw = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : requireValue('--group', i++);
      for (const token of splitCsvValues(raw)) {
        if (!VALID_GROUP_SET.has(token)) {
          throw new Error(
            `Unknown capture group '${token}'. Valid groups: ${CAPTURE_GROUPS.join(', ')}`,
          );
        }
        groups.push(token as CaptureGroup);
      }
    } else if (arg === '--viewport' || arg.startsWith('--viewport=')) {
      viewportArg = arg.includes('=')
        ? arg.slice(arg.indexOf('=') + 1).trim()
        : requireValue('--viewport', i++).trim();
      // Validate eagerly
      resolveViewportListFromArg(viewportArg);
    } else if (arg === '--out' || arg.startsWith('--out=')) {
      outDir = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : requireValue('--out', i++);
    } else if (arg === '--chromium' || arg.startsWith('--chromium=')) {
      chromiumPath = arg.includes('=')
        ? arg.slice(arg.indexOf('=') + 1)
        : requireValue('--chromium', i++);
    } else if (arg === '--url' || arg.startsWith('--url=')) {
      baseUrl = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : requireValue('--url', i++);
    } else if (arg === '--port' || arg.startsWith('--port=')) {
      const raw = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : requireValue('--port', i++);
      const parsed = Number.parseInt(raw, 10);
      if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
        throw new Error(`Invalid port '${raw}'`);
      }
      port = parsed;
    } else {
      throw new Error(`Unknown CLI option '${arg}'. Run with --help for usage.`);
    }
  }

  return {
    help,
    list,
    scenarios,
    allScenarios,
    groups,
    viewportArg,
    outDir,
    chromiumPath,
    baseUrl,
    port,
  };
}

/**
 * Resolves a CLI `--viewport` argument (`desktop`, `portrait`, `compact-portrait`,
 * `short-landscape`, `both`, `all`, or comma-separated IDs) into ordered viewport presets.
 */
export function resolveViewportListFromArg(viewportArg: string): readonly CaptureViewportPreset[] {
  const tokens = splitCsvValues(viewportArg);
  if (tokens.length === 0) {
    throw new Error('Empty --viewport value');
  }
  const ids: CaptureViewportId[] = [];
  const seen = new Set<CaptureViewportId>();
  const addId = (id: CaptureViewportId): void => {
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  };

  for (const token of tokens) {
    if (token === 'both') {
      addId('desktop');
      addId('portrait');
    } else if (token === 'all') {
      for (const id of CAPTURE_VIEWPORT_IDS) {
        addId(id);
      }
    } else if (VALID_VIEWPORT_SET.has(token)) {
      addId(token as CaptureViewportId);
    } else {
      throw new Error(
        `Unknown viewport '${token}'. Valid viewports: ${CAPTURE_VIEWPORT_IDS.join(', ')}, both, all`,
      );
    }
  }
  return ids.map((id) => CAPTURE_VIEWPORTS[id]);
}

/**
 * Resolves the active viewports for a given scenario (CLI `--viewport` overrides scenario defaults;
 * scenario defaults fall back to `['desktop']`).
 */
export function resolveScenarioViewports(
  scenario: CaptureScenarioSpec,
  viewportArg?: string,
): readonly CaptureViewportPreset[] {
  if (viewportArg) {
    return resolveViewportListFromArg(viewportArg);
  }
  const specIds =
    scenario.viewports && scenario.viewports.length > 0 ? scenario.viewports : (['desktop'] as const);
  const out: CaptureViewportPreset[] = [];
  const seen = new Set<CaptureViewportId>();
  for (const id of specIds) {
    if (!seen.has(id) && VALID_VIEWPORT_SET.has(id)) {
      seen.add(id);
      out.push(CAPTURE_VIEWPORTS[id]);
    }
  }
  return out.length > 0 ? out : [CAPTURE_VIEWPORTS.desktop];
}

/**
 * Filters a catalog of scenarios according to `--scenario` and `--group` CLI flags.
 */
export function resolveScenarioList(
  catalog: readonly CaptureScenarioSpec[],
  args: Pick<CaptureCliArgs, 'scenarios' | 'allScenarios' | 'groups'>,
): readonly CaptureScenarioSpec[] {
  const hasIds = args.scenarios.length > 0 && !args.allScenarios;
  const hasGroups = args.groups.length > 0;

  if (hasIds) {
    const knownIds = new Set(catalog.map((s) => s.id));
    const unknown = args.scenarios.filter((id) => !knownIds.has(id));
    if (unknown.length > 0) {
      throw new Error(
        `Unknown scenario ID(s): ${unknown.join(', ')}. Run --list to inspect available scenarios.`,
      );
    }
  }

  const idSet = hasIds ? new Set(args.scenarios) : null;
  const groupSet = hasGroups ? new Set<CaptureGroup>(args.groups) : null;

  return catalog.filter((scenario) => {
    if (idSet && !idSet.has(scenario.id)) return false;
    if (groupSet && !groupSet.has(scenario.group)) return false;
    return true;
  });
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decodes an 8-bit non-interlaced PNG (both Color Type 6 RGBA via `importSpriteStrip.ts` and
 * Color Type 2 RGB commonly returned by Chromium `Page.captureScreenshot`) into tightly packed RGBA.
 */
export function decodePngToRgba(pngBytes: Uint8Array): DecodedRgbaImage {
  const buf = Buffer.isBuffer(pngBytes)
    ? pngBytes
    : Buffer.from(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature');
  }

  // Peek IHDR to route RGBA8 (colorType 6) directly through importSpriteStrip.decodeRgbaPng
  const ihdrLen = buf.readUInt32BE(8);
  const ihdrTag = buf.subarray(12, 16).toString('ascii');
  if (ihdrTag === 'IHDR' && ihdrLen >= 13) {
    const colorType = buf[16 + 9] ?? 0;
    if (colorType === 6) {
      return decodeRgbaPng(buf);
    }
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let seenIend = false;
  const idatChunks: Buffer[] = [];

  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const tag = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataEnd = offset + 8 + len;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk ${tag}`);
    }
    const data = buf.subarray(offset + 8, dataEnd);
    if (tag === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8] ?? 0;
      colorType = data[9] ?? 0;
      interlace = data[12] ?? 0;
    } else if (tag === 'IDAT') {
      idatChunks.push(data);
    } else if (tag === 'IEND') {
      seenIend = true;
      break;
    }
    offset = dataEnd + 4;
  }

  if (!seenIend) {
    throw new Error('Truncated PNG: missing IEND chunk');
  }
  if (idatChunks.length === 0) {
    throw new Error('PNG missing IDAT chunk');
  }
  if (colorType === 6) {
    return decodeRgbaPng(buf);
  }
  if (width <= 0 || height <= 0 || bitDepth !== 8 || colorType !== 2 || interlace !== 0) {
    throw new Error(
      `Unsupported PNG format (${width}x${height}, depth=${bitDepth}, color=${colorType}, interlace=${interlace})`,
    );
  }

  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const bpp = 3;
  const stride = width * bpp;
  if (inflated.length < (stride + 1) * height) {
    throw new Error('Truncated PNG pixel payload');
  }

  const rgb = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const srcRow = y * (stride + 1);
    const filter = inflated[srcRow]!;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let i = 0; i < stride; i++) {
      const rawByte = inflated[srcRow + 1 + i]!;
      const left = i >= bpp ? rgb[dstRow + i - bpp]! : 0;
      const up = y > 0 ? rgb[prevRow + i]! : 0;
      const upLeft = y > 0 && i >= bpp ? rgb[prevRow + i - bpp]! : 0;
      let recon: number;
      switch (filter) {
        case 0:
          recon = rawByte;
          break;
        case 1:
          recon = (rawByte + left) & 0xff;
          break;
        case 2:
          recon = (rawByte + up) & 0xff;
          break;
        case 3:
          recon = (rawByte + ((left + up) >> 1)) & 0xff;
          break;
        case 4:
          recon = (rawByte + paethPredictor(left, up, upLeft)) & 0xff;
          break;
        default:
          throw new Error(`Unsupported PNG scanline filter ${filter}`);
      }
      rgb[dstRow + i] = recon;
    }
  }

  const pixelCount = width * height;
  const rgba = new Uint8Array(pixelCount * 4);
  for (let p = 0; p < pixelCount; p++) {
    const s = p * 3;
    const d = p * 4;
    rgba[d] = rgb[s]!;
    rgba[d + 1] = rgb[s + 1]!;
    rgba[d + 2] = rgb[s + 2]!;
    rgba[d + 3] = 255;
  }
  return { width, height, rgba };
}

/**
 * Stitches one or more PNG frames horizontally into a single contact-sheet PNG
 * separated by a subtle charcoal divider of `gapPx` pixels.
 */
export function stitchHorizontalStripPng(
  framePngs: readonly Uint8Array[],
  gapPx = 4,
): Buffer {
  if (framePngs.length === 0) {
    throw new Error('Cannot stitch empty frame list');
  }
  if (framePngs.length === 1) {
    return Buffer.from(framePngs[0]!);
  }
  const safeGap = Math.max(0, Math.floor(gapPx));
  const decoded = framePngs.map((bytes) => decodePngToRgba(bytes));
  let totalWidth = safeGap * (decoded.length - 1);
  let maxHeight = 0;
  for (const img of decoded) {
    totalWidth += img.width;
    if (img.height > maxHeight) maxHeight = img.height;
  }

  const out = new Uint8Array(totalWidth * maxHeight * 4);
  // Fill background / frame-divider gaps with dark charcoal slate
  for (let i = 0; i < totalWidth * maxHeight; i++) {
    const o = i * 4;
    out[o] = 22;
    out[o + 1] = 28;
    out[o + 2] = 40;
    out[o + 3] = 255;
  }

  let cursorX = 0;
  for (const img of decoded) {
    const rowBytes = img.width * 4;
    for (let y = 0; y < img.height; y++) {
      const srcStart = y * rowBytes;
      const dstStart = (y * totalWidth + cursorX) * 4;
      out.set(img.rgba.subarray(srcStart, srcStart + rowBytes), dstStart);
    }
    cursorX += img.width + safeGap;
  }

  return encodeRgbaPng(totalWidth, maxHeight, out);
}

/**
 * Dynamically loads `CAPTURE_SCENARIOS` from `./captureScenarios.ts` when present,
 * gracefully falling back to `BUILTIN_SMOKE_SCENARIOS` before the catalog branch merges.
 */
export async function loadCaptureScenarios(
  scenariosPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'captureScenarios.ts'),
): Promise<{
  readonly scenarios: readonly CaptureScenarioSpec[];
  readonly source: 'catalog' | 'smoke-fallback';
}> {
  if (!fs.existsSync(scenariosPath)) {
    return {
      scenarios: BUILTIN_SMOKE_SCENARIOS,
      source: 'smoke-fallback',
    };
  }
  const mod = (await import(pathToFileURL(scenariosPath).href)) as {
    CAPTURE_SCENARIOS?: unknown;
  };
  if (Array.isArray(mod.CAPTURE_SCENARIOS) && mod.CAPTURE_SCENARIOS.length > 0) {
    return {
      scenarios: mod.CAPTURE_SCENARIOS as readonly CaptureScenarioSpec[],
      source: 'catalog',
    };
  }
  return {
    scenarios: BUILTIN_SMOKE_SCENARIOS,
    source: 'smoke-fallback',
  };
}

function isHeadlessShellBinary(binaryPath: string): boolean {
  return path.basename(binaryPath).toLowerCase().includes('headless-shell') ||
    path.basename(binaryPath).toLowerCase().includes('headless_shell');
}

function compareDescByRevision(a: string, b: string): number {
  const numA = Number.parseInt(a.replace(/\D+/g, ''), 10) || 0;
  const numB = Number.parseInt(b.replace(/\D+/g, ''), 10) || 0;
  if (numA !== numB) return numB - numA;
  return b.localeCompare(a);
}

/**
 * Discovers a usable Chromium / Chrome / Playwright headless-shell binary without hardcoding
 * host-specific store hashes.
 */
export function discoverChromiumBinary(
  options: ChromiumDiscoveryOptions = {},
): ChromiumLaunchSpec | null {
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();
  const pathExists =
    options.pathExists ??
    ((p: string): boolean => {
      try {
        return fs.statSync(p).isFile();
      } catch {
        return false;
      }
    });
  const readDirNames =
    options.readDirNames ??
    ((dir: string): string[] => {
      try {
        return fs.readdirSync(dir);
      } catch {
        return [];
      }
    });

  const checkCandidate = (candidate: string | undefined, source: string): ChromiumLaunchSpec | null => {
    if (!candidate) return null;
    if (pathExists(candidate)) {
      return {
        binaryPath: candidate,
        isHeadlessShell: isHeadlessShellBinary(candidate),
        source,
      };
    }
    return null;
  };

  // 1. Explicit --chromium / env overrides
  const explicit =
    checkCandidate(options.explicitPath, '--chromium') ??
    checkCandidate(env.CHROME_BIN, 'CHROME_BIN') ??
    checkCandidate(env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, 'PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH');
  if (explicit) return explicit;

  // 2. PATH binaries
  const pathDirs = (env.PATH ?? '').split(path.delimiter).filter((d) => d.length > 0);
  const pathNames = ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];
  for (const dir of pathDirs) {
    for (const binName of pathNames) {
      const hit = checkCandidate(path.join(dir, binName), `PATH:${binName}`);
      if (hit) return hit;
    }
  }

  // 3. Playwright cache (~/.cache/ms-playwright)
  const pwCacheDir = env.PLAYWRIGHT_BROWSERS_PATH || path.join(homeDir, '.cache', 'ms-playwright');
  const entries = readDirNames(pwCacheDir);
  const fullDirs = entries.filter((e) => e.startsWith('chromium-')).sort(compareDescByRevision);
  for (const dir of fullDirs) {
    for (const rel of [
      path.join('chrome-linux64', 'chrome'),
      path.join('chrome-linux', 'chrome'),
    ]) {
      const hit = checkCandidate(path.join(pwCacheDir, dir, rel), 'ms-playwright:chromium');
      if (hit) return hit;
    }
  }
  const shellDirs = entries
    .filter((e) => e.startsWith('chromium_headless_shell-'))
    .sort(compareDescByRevision);
  for (const dir of shellDirs) {
    for (const rel of [
      path.join('chrome-headless-shell-linux64', 'chrome-headless-shell'),
      path.join('chrome-linux', 'headless_shell'),
    ]) {
      const hit = checkCandidate(
        path.join(pwCacheDir, dir, rel),
        'ms-playwright:chromium-headless-shell',
      );
      if (hit) return hit;
    }
  }

  return null;
}

const CHROMIUM_NIX_REQUIRED_LIBS: ReadonlyArray<{
  readonly soName: string;
  readonly pkgHints: readonly string[];
}> = [
  { soName: 'libnspr4.so', pkgHints: ['nspr'] },
  { soName: 'libnss3.so', pkgHints: ['nss'] },
  { soName: 'libnssutil3.so', pkgHints: ['nss'] },
  { soName: 'libsmime3.so', pkgHints: ['nss'] },
  { soName: 'libatk-1.0.so.0', pkgHints: ['at-spi2-core', 'atk'] },
  { soName: 'libatk-bridge-2.0.so.0', pkgHints: ['at-spi2-core', 'at-spi2-atk'] },
  { soName: 'libatspi.so.0', pkgHints: ['at-spi2-core'] },
  { soName: 'libcups.so.2', pkgHints: ['cups'] },
  { soName: 'libgbm.so.1', pkgHints: ['mesa-libgbm', 'libgbm', 'mesa'] },
];

/**
 * Builds `LD_LIBRARY_PATH` for launching Playwright/Chromium on NixOS without hardcoding
 * `/nix/store` hashes: combines `LD_LIBRARY_PATH`, `NIX_LD_LIBRARY_PATH`, and any missing
 * Chromium shared-library directories discovered dynamically under `/nix/store`.
 */
export function buildChromiumLibraryPath(
  env: NodeJS.ProcessEnv = process.env,
  nixStoreDir = '/nix/store',
): string | undefined {
  const dirs: string[] = [];
  const seen = new Set<string>();
  const addDir = (dir: string): void => {
    const trimmed = dir.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      dirs.push(trimmed);
    }
  };

  for (const raw of [env.LD_LIBRARY_PATH, env.NIX_LD_LIBRARY_PATH]) {
    if (!raw) continue;
    for (const part of raw.split(path.delimiter)) {
      addDir(part);
    }
  }

  const hasSoInDirs = (soName: string): boolean =>
    dirs.some((d) => {
      try {
        return fs.existsSync(path.join(d, soName));
      } catch {
        return false;
      }
    });

  const missing = CHROMIUM_NIX_REQUIRED_LIBS.filter((lib) => !hasSoInDirs(lib.soName));
  if (missing.length > 0 && fs.existsSync(nixStoreDir)) {
    let storeEntries: string[] = [];
    try {
      storeEntries = fs.readdirSync(nixStoreDir);
    } catch {
      storeEntries = [];
    }

    for (const req of missing) {
      if (hasSoInDirs(req.soName)) continue;
      for (const entry of storeEntries) {
        if (entry.endsWith('.drv') || entry.includes('-cacert-')) continue;
        if (!req.pkgHints.some((hint) => entry.includes(hint))) continue;
        const libDir = path.join(nixStoreDir, entry, 'lib');
        if (fs.existsSync(path.join(libDir, req.soName))) {
          addDir(libDir);
          break;
        }
      }
    }
  }

  return dirs.length > 0 ? dirs.join(path.delimiter) : undefined;
}

/**
 * Constructs verified SwiftShader WebGL2 headless Chromium launch arguments.
 */
export function buildChromiumArgs(binaryPath: string, userDataDir: string): string[] {
  const args: string[] = [];
  if (!isHeadlessShellBinary(binaryPath)) {
    args.push('--headless=new');
  }
  args.push(
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--hide-scrollbars',
    '--mute-audio',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  );
  return args;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to allocate ephemeral TCP port')));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

async function waitForHttpReady(url: string, timeoutMs: number, child?: ChildProcess): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) {
      throw new Error(`Vite dev server exited early with code ${child.exitCode}`);
    }
    try {
      const resp = await fetch(url);
      if (resp.ok) {
        return;
      }
    } catch {
      // Server still booting
    }
    await sleep(150);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for Vite dev server at ${url}`);
}

interface SpawnedViteServer {
  readonly baseUrl: string;
  readonly stop: () => Promise<void>;
}

async function startViteServer(requestedPort?: number): Promise<SpawnedViteServer> {
  const port = requestedPort ?? (await allocateFreePort());
  const viteBin = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DISABLE_HTTPS: '1',
  };

  let child: ChildProcess;
  if (fs.existsSync(viteBin)) {
    child = spawn(
      process.execPath,
      [viteBin, '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
      { cwd: REPO_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } else {
    child = spawn(
      'npx',
      ['vite', '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
      { cwd: REPO_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  }

  let stderrBuf = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrBuf += chunk.toString('utf8');
    if (stderrBuf.length > 8192) stderrBuf = stderrBuf.slice(-8192);
  });

  const baseUrl = `http://127.0.0.1:${port}/skigame/`;
  const stop = async (): Promise<void> => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    await Promise.race([
      new Promise<void>((resolve) => child.once('exit', () => resolve())),
      sleep(1500).then(() => {
        if (child.exitCode === null) {
          child.kill('SIGKILL');
        }
      }),
    ]);
  };

  try {
    await waitForHttpReady(baseUrl, 20000, child);
  } catch (err) {
    await stop();
    const detail = stderrBuf.trim() ? `\nVite stderr:\n${stderrBuf.trim()}` : '';
    throw new Error(`${(err as Error).message}${detail}`);
  }

  return { baseUrl, stop };
}

interface SpawnedChromium {
  readonly wsEndpoint: string;
  readonly debugPort: number;
  readonly stop: () => Promise<void>;
}

async function launchChromium(spec: ChromiumLaunchSpec): Promise<SpawnedChromium> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skigame-capture-chrome-'));
  const args = buildChromiumArgs(spec.binaryPath, userDataDir);
  const env: NodeJS.ProcessEnv = { ...process.env };
  const libPath = buildChromiumLibraryPath(env);
  if (libPath) {
    env.LD_LIBRARY_PATH = libPath;
  }

  const child = spawn(spec.binaryPath, args, {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const stop = async (): Promise<void> => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([
        new Promise<void>((resolve) => child.once('exit', () => resolve())),
        sleep(1500).then(() => {
          if (child.exitCode === null) {
            child.kill('SIGKILL');
          }
        }),
      ]);
    }
    fs.rmSync(userDataDir, { recursive: true, force: true });
  };

  let stderrBuf = '';
  const wsEndpoint = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for Chromium DevTools endpoint.\nStderr:\n${stderrBuf}`));
    }, 20000);

    const onData = (chunk: Buffer): void => {
      stderrBuf += chunk.toString('utf8');
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrBuf);
      if (match?.[1]) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };

    child.stderr?.on('data', onData);
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Chromium exited before DevTools became ready (code=${code}, signal=${signal}).\nStderr:\n${stderrBuf}`,
        ),
      );
    });
  }).catch(async (err) => {
    await stop();
    throw err;
  });

  const parsedUrl = new URL(wsEndpoint);
  const debugPort = Number.parseInt(parsedUrl.port, 10);
  return { wsEndpoint, debugPort, stop };
}

interface CdpMessage {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code?: number; readonly message?: string };
}

class CdpClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    {
      resolve: (val: Record<string, unknown>) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private readonly eventListeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (event) => {
      let msg: CdpMessage;
      try {
        msg = JSON.parse(String(event.data)) as CdpMessage;
      } catch {
        return;
      }
      if (typeof msg.id === 'number') {
        const slot = this.pending.get(msg.id);
        if (!slot) return;
        this.pending.delete(msg.id);
        clearTimeout(slot.timer);
        if (msg.error) {
          slot.reject(new Error(`CDP error (${msg.error.code ?? '?'}): ${msg.error.message ?? 'unknown'}`));
        } else {
          slot.resolve(msg.result ?? {});
        }
        return;
      }
      if (msg.method) {
        const listeners = this.eventListeners.get(msg.method);
        if (listeners) {
          for (const fn of listeners) {
            fn(msg.params ?? {});
          }
        }
      }
    });

    ws.addEventListener('close', () => {
      this.closed = true;
      for (const [, slot] of this.pending) {
        clearTimeout(slot.timer);
        slot.reject(new Error('CDP WebSocket closed unexpectedly'));
      }
      this.pending.clear();
    });
  }

  static async connect(wsUrl: string): Promise<CdpClient> {
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out connecting to CDP at ${wsUrl}`)), 10000);
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error(`Failed to open CDP WebSocket at ${wsUrl}`));
        },
        { once: true },
      );
    });
    return new CdpClient(ws);
  }

  on(method: string, handler: (params: Record<string, unknown>) => void): void {
    let set = this.eventListeners.get(method);
    if (!set) {
      set = new Set();
      this.eventListeners.set(method, set);
    }
    set.add(handler);
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30000,
  ): Promise<Record<string, unknown>> {
    if (this.closed) {
      return Promise.reject(new Error(`CDP client already closed before '${method}'`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command '${method}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate<T>(expression: string, awaitPromise = true, timeoutMs = 45000): Promise<T> {
    const res = await this.send(
      'Runtime.evaluate',
      {
        expression,
        awaitPromise,
        returnByValue: true,
      },
      timeoutMs,
    );
    const exception = res.exceptionDetails as
      | { text?: string; exception?: { description?: string } }
      | undefined;
    if (exception) {
      const detail = exception.exception?.description || exception.text || 'Runtime evaluation error';
      throw new Error(`Page evaluation failed: ${detail}`);
    }
    const result = res.result as { value?: T } | undefined;
    return result?.value as T;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      // Ignore close errors
    }
  }
}

async function resolvePageTargetWsUrl(debugPort: number): Promise<string> {
  const listUrl = `http://127.0.0.1:${debugPort}/json/list`;
  const resp = await fetch(listUrl);
  if (!resp.ok) {
    throw new Error(`Failed to query CDP target list at ${listUrl} (HTTP ${resp.status})`);
  }
  const targets = (await resp.json()) as Array<{
    readonly type?: string;
    readonly webSocketDebuggerUrl?: string;
  }>;
  const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (pageTarget?.webSocketDebuggerUrl) {
    return pageTarget.webSocketDebuggerUrl;
  }
  const createResp = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, {
    method: 'PUT',
  });
  if (createResp.ok) {
    const created = (await createResp.json()) as { readonly webSocketDebuggerUrl?: string };
    if (created.webSocketDebuggerUrl) {
      return created.webSocketDebuggerUrl;
    }
  }
  throw new Error(`No inspectable CDP page target available on port ${debugPort}`);
}

function appendCaptureQueryParam(baseUrl: string): string {
  const u = new URL(baseUrl);
  u.searchParams.set('capture', '1');
  return u.toString();
}

function formatScenarioListing(
  scenarios: readonly CaptureScenarioSpec[],
  source: 'catalog' | 'smoke-fallback',
): string {
  const lines: string[] = [
    `Available capture scenarios (${scenarios.length}, source=${source}):`,
    '',
  ];
  const byGroup = new Map<CaptureGroup, CaptureScenarioSpec[]>();
  for (const s of scenarios) {
    const list = byGroup.get(s.group) ?? [];
    list.push(s);
    byGroup.set(s.group, list);
  }
  for (const group of CAPTURE_GROUPS) {
    const items = byGroup.get(group);
    if (!items || items.length === 0) continue;
    lines.push(`[${group}] (${items.length})`);
    for (const s of items) {
      const vps = (s.viewports ?? ['desktop']).join(',');
      const stripTag = s.strip ? ` strip=${s.strip.frames}f` : '';
      lines.push(`  - ${s.id}  (${vps}${stripTag})  ${s.title}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

function printHelp(): void {
  console.log(`Usage: npm run capture -- [options]

Options:
  --list                         List all available scenarios and exit
  --scenario <id[,id2,...]|all>  Capture specific scenario ID(s) or all scenarios
  --group <group[,...]>          Filter by group (${CAPTURE_GROUPS.join(', ')})
  --viewport <vp>                Override viewport (${CAPTURE_VIEWPORT_IDS.join(', ')}, both, all)
  --out <dir>                    Output directory for PNGs & manifest.json (default: ${DEFAULT_OUT_DIR})
  --chromium <path>              Explicit Chromium / Chrome binary path
  --url <baseUrl>                Use an already-running Vite server URL instead of spawning Vite
  --port <num>                   Port for auto-spawned Vite server (default: free ephemeral port)
  -h, --help                     Show this help text
`);
}

async function runCaptureCli(argv: readonly string[]): Promise<void> {
  const args = parseCaptureCliArgs(argv);
  if (args.help) {
    printHelp();
    return;
  }

  const { scenarios: catalog, source } = await loadCaptureScenarios();
  const selected = resolveScenarioList(catalog, args);

  if (args.list) {
    console.log(formatScenarioListing(selected, source));
    return;
  }

  if (selected.length === 0) {
    throw new Error('No capture scenarios matched the given filters.');
  }

  const chromiumSpec = discoverChromiumBinary({ explicitPath: args.chromiumPath });
  if (!chromiumSpec) {
    throw new Error(
      [
        'No headless Chromium binary found.',
        'Provide --chromium <path>, set CHROME_BIN or PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,',
        'install Playwright Chromium (~/.cache/ms-playwright/), or run under `nix-shell -p chromium`.',
      ].join(' '),
    );
  }

  const outDirAbs = path.resolve(REPO_ROOT, args.outDir);
  fs.mkdirSync(outDirAbs, { recursive: true });

  let viteServer: SpawnedViteServer | null = null;
  let chromium: SpawnedChromium | null = null;
  let cdp: CdpClient | null = null;
  let cleaningUp = false;

  const cleanup = async (): Promise<void> => {
    if (cleaningUp) return;
    cleaningUp = true;
    cdp?.close();
    cdp = null;
    if (chromium) {
      const c = chromium;
      chromium = null;
      await c.stop();
    }
    if (viteServer) {
      const v = viteServer;
      viteServer = null;
      await v.stop();
    }
  };

  const onSignal = (sig: NodeJS.Signals): void => {
    void cleanup().finally(() => {
      process.exit(sig === 'SIGINT' ? 130 : 143);
    });
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    let baseUrl: string;
    if (args.baseUrl) {
      baseUrl = args.baseUrl;
    } else {
      viteServer = await startViteServer(args.port);
      baseUrl = viteServer.baseUrl;
    }

    const captureUrl = appendCaptureQueryParam(baseUrl);
    const localOrigin = new URL(captureUrl).origin;
    console.log(
      `[capture] Launching Chromium (${chromiumSpec.source}: ${chromiumSpec.binaryPath}) -> ${captureUrl}`,
    );
    chromium = await launchChromium(chromiumSpec);
    const pageWsUrl = await resolvePageTargetWsUrl(chromium.debugPort);
    cdp = await CdpClient.connect(pageWsUrl);

    const activeErrors: string[] = [];
    const inFlightLocal = new Set<string>();

    cdp.on('Runtime.exceptionThrown', (params) => {
      const details = params.exceptionDetails as
        | { text?: string; exception?: { description?: string } }
        | undefined;
      activeErrors.push(details?.exception?.description || details?.text || 'Uncaught page exception');
    });
    cdp.on('Log.entryAdded', (params) => {
      const entry = params.entry as { level?: string; text?: string } | undefined;
      if (entry?.level === 'error' && entry.text) {
        activeErrors.push(entry.text);
      }
    });
    cdp.on('Network.requestWillBeSent', (params) => {
      const reqId = typeof params.requestId === 'string' ? params.requestId : null;
      const req = params.request as { url?: string } | undefined;
      if (reqId && req?.url && req.url.startsWith(localOrigin)) {
        inFlightLocal.add(reqId);
      }
    });
    cdp.on('Network.loadingFinished', (params) => {
      const reqId = typeof params.requestId === 'string' ? params.requestId : null;
      if (reqId) inFlightLocal.delete(reqId);
    });
    cdp.on('Network.loadingFailed', (params) => {
      const reqId = typeof params.requestId === 'string' ? params.requestId : null;
      if (reqId) inFlightLocal.delete(reqId);
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });

    const initialVp = CAPTURE_VIEWPORTS.desktop;
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: initialVp.width,
      height: initialVp.height,
      deviceScaleFactor: initialVp.deviceScaleFactor,
      mobile: initialVp.mobile,
    });
    let currentViewportKey = `${initialVp.width}x${initialVp.height}@${initialVp.deviceScaleFactor}`;

    await cdp.send('Page.navigate', { url: captureUrl });

    // Wait for __SKIGAME_CAPTURE__.ready === true (and fail fast if boot error card rendered)
    const readyDeadline = Date.now() + 30000;
    let bootReady = false;
    while (Date.now() < readyDeadline) {
      const probe = await cdp.evaluate<{ ready: boolean; bootError: string | null }>(
        `(() => {
          const cap = window.__SKIGAME_CAPTURE__;
          if (cap && cap.ready === true) return { ready: true, bootError: null };
          const alert = document.querySelector('[role="alert"]');
          return { ready: false, bootError: alert ? alert.textContent : null };
        })()`,
        false,
      );
      if (probe?.bootError) {
        throw new Error(`App rendered boot error card: ${probe.bootError.trim()}`);
      }
      if (probe?.ready) {
        bootReady = true;
        break;
      }
      await sleep(100);
    }
    if (!bootReady) {
      throw new Error(
        `Timed out waiting for window.__SKIGAME_CAPTURE__.ready (errors: ${activeErrors.join('; ') || 'none'})`,
      );
    }

    // Wait briefly until all localhost Vite sprite PNG fetches have finished & decoded
    const netDeadline = Date.now() + 5000;
    let idleTicks = 0;
    while (Date.now() < netDeadline) {
      if (inFlightLocal.size === 0) {
        idleTicks++;
        if (idleTicks >= 3) break;
      } else {
        idleTicks = 0;
      }
      await sleep(60);
    }

    const entries: CaptureManifestEntry[] = [];
    const totalJobs = selected.reduce(
      (sum, s) => sum + resolveScenarioViewports(s, args.viewportArg).length,
      0,
    );
    let completed = 0;

    for (const scenario of selected) {
      const viewports = resolveScenarioViewports(scenario, args.viewportArg);
      for (const vp of viewports) {
        const startedAt = Date.now();
        activeErrors.length = 0;

        const vpKey = `${vp.width}x${vp.height}@${vp.deviceScaleFactor}`;
        if (vpKey !== currentViewportKey) {
          await cdp.send('Emulation.setDeviceMetricsOverride', {
            width: vp.width,
            height: vp.height,
            deviceScaleFactor: vp.deviceScaleFactor,
            mobile: vp.mobile,
          });
          await cdp.evaluate(
            `window.__SKIGAME_CAPTURE__.setViewport(${vp.width}, ${vp.height})`,
            false,
          );
          currentViewportKey = vpKey;
        }

        const applyRes = await cdp.evaluate<CaptureApplyResult>(
          `window.__SKIGAME_CAPTURE__.applyScenario(${JSON.stringify(scenario)})`,
          true,
          60000,
        );

        const stripSpec = scenario.strip;
        const isStrip = Boolean(stripSpec && stripSpec.frames > 1);
        const stripFrames = isStrip ? stripSpec!.frames : 1;

        let finalPng: Buffer;
        let finalTelemetry = applyRes.telemetry;
        let totalFlushSteps = applyRes.flushSteps;

        if (isStrip && stripSpec) {
          const framePngs: Buffer[] = [];
          const shot0 = await cdp.send('Page.captureScreenshot', { format: 'png' });
          framePngs.push(Buffer.from(String(shot0.data ?? ''), 'base64'));

          for (let f = 1; f < stripSpec.frames; f++) {
            const stepRes = await cdp.evaluate<CaptureApplyResult>(
              `window.__SKIGAME_CAPTURE__.stepStripFrame(${stripSpec.stepTicksBetweenFrames}, ${stripSpec.steer ?? 0}, ${Boolean(stripSpec.brake)})`,
              true,
              45000,
            );
            finalTelemetry = stepRes.telemetry;
            totalFlushSteps += stepRes.flushSteps;
            const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
            framePngs.push(Buffer.from(String(shot.data ?? ''), 'base64'));
          }
          finalPng = stitchHorizontalStripPng(framePngs, 4);
        } else {
          const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
          finalPng = Buffer.from(String(shot.data ?? ''), 'base64');
        }

        const fileName = `${scenario.id}__${vp.id}.png`;
        const outPath = path.join(outDirAbs, fileName);
        fs.writeFileSync(outPath, finalPng);

        const durationMs = Date.now() - startedAt;
        completed++;
        const seekNote = applyRes.seekFound === false ? ' [seek=MISS]' : '';
        console.log(
          `[capture] (${completed}/${totalJobs}) ${fileName} (${Math.round(finalPng.length / 1024)} KB, ${durationMs}ms, draws=${finalTelemetry.drawCalls}, queued=${finalTelemetry.queuedChunks}${seekNote})`,
        );

        entries.push({
          id: scenario.id,
          group: scenario.group,
          title: scenario.title,
          description: scenario.description,
          viewport: vp.id,
          width: vp.width,
          height: vp.height,
          deviceScaleFactor: vp.deviceScaleFactor,
          isStrip,
          stripFrames,
          file: fileName,
          durationMs,
          seekFound: applyRes.seekFound,
          flushSteps: totalFlushSteps,
          telemetry: finalTelemetry,
          consoleErrors: [...activeErrors],
        });
      }
    }

    const manifest: CaptureManifest = {
      generatedAt: new Date().toISOString(),
      source,
      baseUrl,
      totalCaptures: entries.length,
      entries,
    };
    const manifestPath = path.join(outDirAbs, 'manifest.json');
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(`[capture] Done: ${entries.length} capture(s) written to ${outDirAbs}`);
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await cleanup();
  }
}

const isMainModule = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url));
  }
})();

if (isMainModule) {
  runCaptureCli(process.argv.slice(2)).catch((err) => {
    console.error(`[capture] Error: ${(err as Error).message}`);
    process.exit(1);
  });
}
