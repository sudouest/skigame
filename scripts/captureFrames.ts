import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type CDPSession,
  type Page,
  type Request,
} from 'playwright-core';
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
  type CaptureWindowController,
} from './captureTypes.ts';
import {
  decodePngToRgba,
  encodeRgbaPng,
  parseStrictCliArgs,
  type DecodedRgbaImage,
} from './importSpriteStrip.ts';

export { decodePngToRgba, type DecodedRgbaImage };

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT_DIR = '.captures/latest';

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

const VALID_GROUP_SET = new Set<string>(CAPTURE_GROUPS);
const VALID_VIEWPORT_SET = new Set<string>(CAPTURE_VIEWPORT_IDS);

function validateHttpBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Empty --url value');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid --url '${trimmed}': expected http:// or https:// URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid --url '${trimmed}': expected http:// or https:// URL`);
  }
  return trimmed;
}

function splitCsvValues(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const CAPTURE_CLI_OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  list: { type: 'boolean' },
  scenario: { type: 'string', multiple: true },
  group: { type: 'string', multiple: true },
  viewport: { type: 'string' },
  out: { type: 'string' },
  chromium: { type: 'string' },
  url: { type: 'string' },
  port: { type: 'string' },
} as const;

const CAPTURE_VALUE_FLAGS = new Set([
  '--scenario', '--group', '--viewport', '--out', '--chromium', '--url', '--port',
]);

/**
 * Parses CLI flags for `scripts/captureFrames.ts`.
 */
export function parseCaptureCliArgs(argv: readonly string[]): CaptureCliArgs {
  const values = parseStrictCliArgs(argv, CAPTURE_CLI_OPTIONS, {
    valueFlags: CAPTURE_VALUE_FLAGS,
    formatUnknown: (detail) => `Unknown CLI option '${detail}'. Run with --help for usage.`,
  });

  let allScenarios = false;
  const scenarios: string[] = [];
  for (const raw of values.scenario ?? []) {
    for (const token of splitCsvValues(raw)) {
      if (token.toLowerCase() === 'all') {
        allScenarios = true;
      } else {
        scenarios.push(token);
      }
    }
  }

  const groups: CaptureGroup[] = [];
  for (const raw of values.group ?? []) {
    for (const token of splitCsvValues(raw)) {
      if (!VALID_GROUP_SET.has(token)) {
        throw new Error(
          `Unknown capture group '${token}'. Valid groups: ${CAPTURE_GROUPS.join(', ')}`,
        );
      }
      groups.push(token as CaptureGroup);
    }
  }

  let viewportArg: string | undefined;
  if (values.viewport !== undefined) {
    viewportArg = values.viewport.trim();
    resolveViewportListFromArg(viewportArg);
  }

  let outDir = DEFAULT_OUT_DIR;
  if (values.out !== undefined) {
    const val = values.out.trim();
    if (!val) throw new Error('Empty --out value');
    outDir = val;
  }

  let chromiumPath: string | undefined;
  if (values.chromium !== undefined) {
    const val = values.chromium.trim();
    if (!val) throw new Error('Empty --chromium value');
    chromiumPath = val;
  }

  const baseUrl = values.url !== undefined ? validateHttpBaseUrl(values.url) : undefined;

  let port: number | undefined;
  if (values.port !== undefined) {
    const raw = values.port.trim();
    if (!/^\d+$/.test(raw)) throw new Error(`Invalid port '${raw}'`);
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
      throw new Error(`Invalid port '${raw}'`);
    }
    port = parsed;
  }

  return {
    help: Boolean(values.help),
    list: Boolean(values.list),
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
  const hasExplicitIds = args.scenarios.length > 0;
  const filterByIds = hasExplicitIds && !args.allScenarios;
  const hasGroups = args.groups.length > 0;

  if (hasExplicitIds) {
    const knownIds = new Set(catalog.map((s) => s.id));
    const unknown = args.scenarios.filter((id) => !knownIds.has(id));
    if (unknown.length > 0) {
      throw new Error(
        `Unknown scenario ID(s): ${unknown.join(', ')}. Run --list to inspect available scenarios.`,
      );
    }
  }

  const idSet = filterByIds ? new Set(args.scenarios) : null;
  const groupSet = hasGroups ? new Set<CaptureGroup>(args.groups) : null;

  return catalog.filter((scenario) => {
    if (idSet && !idSet.has(scenario.id)) return false;
    if (groupSet && !groupSet.has(scenario.group)) return false;
    return true;
  });
}

/**
 * Stitches one or more PNG frames horizontally into a single contact-sheet PNG
 * separated by a subtle charcoal divider of `gapPx` pixels.
 */
export async function stitchHorizontalStripPng(
  framePngs: readonly Uint8Array[],
  gapPx = 4,
): Promise<Buffer> {
  if (framePngs.length === 0) {
    throw new Error('Cannot stitch empty frame list');
  }
  if (framePngs.length === 1) {
    return Buffer.from(framePngs[0]!);
  }
  const safeGap = Math.max(0, Math.floor(gapPx));
  const decoded = await Promise.all(framePngs.map((bytes) => decodePngToRgba(bytes)));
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
 * Builds a strict `Record<string, string>` environment for `chromium.launch({ env })`,
 * stripping `undefined` entries and populating `LD_LIBRARY_PATH` via `buildChromiumLibraryPath`.
 */
export function buildPlaywrightEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  nixStoreDir = '/nix/store',
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  const libPath = buildChromiumLibraryPath(baseEnv, nixStoreDir);
  if (libPath) {
    env.LD_LIBRARY_PATH = libPath;
  }
  return env;
}

/**
 * Constructs verified SwiftShader WebGL2 headless Chromium launch arguments
 * compatible with Playwright (Playwright manages `--remote-debugging-pipe`,
 * `--user-data-dir`, headless mode, and initial pages).
 */
export function buildChromiumArgs(): string[] {
  return [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--ignore-gpu-blocklist',
    '--hide-scrollbars',
    '--mute-audio',
  ];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          void promise.catch(() => undefined);
          reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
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
  const onStderr = (chunk: Buffer): void => {
    stderrBuf += chunk.toString('utf8');
    if (stderrBuf.length > 8192) stderrBuf = stderrBuf.slice(-8192);
  };
  child.stderr?.on('data', onStderr);

  const baseUrl = `http://127.0.0.1:${port}/skigame/`;
  const stop = async (): Promise<void> => {
    child.stderr?.off('data', onStderr);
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
    child.stderr?.off('data', onStderr);
  } catch (err) {
    await stop();
    const detail = stderrBuf.trim() ? `\nVite stderr:\n${stderrBuf.trim()}` : '';
    throw new Error(`${(err as Error).message}${detail}`);
  }

  return { baseUrl, stop };
}

function appendCaptureQueryParam(baseUrl: string): string {
  const u = new URL(validateHttpBaseUrl(baseUrl));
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
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let cdpSession: CDPSession | null = null;
  let cleanupPromise: Promise<void> | null = null;

  const cleanup = (): Promise<void> => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      if (cdpSession) {
        const session = cdpSession;
        cdpSession = null;
        await session.detach().catch(() => undefined);
      }
      if (context) {
        const ctx = context;
        context = null;
        await ctx.close().catch(() => undefined);
      }
      if (browser) {
        const b = browser;
        browser = null;
        await b.close().catch(() => undefined);
      }
      if (viteServer) {
        const v = viteServer;
        viteServer = null;
        await v.stop();
      }
    })();
    return cleanupPromise;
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
    browser = await chromium.launch({
      executablePath: chromiumSpec.binaryPath,
      args: buildChromiumArgs(),
      env: buildPlaywrightEnv(),
      headless: true,
      handleSIGINT: false,
      handleSIGTERM: false,
    });

    const initialVp = CAPTURE_VIEWPORTS.desktop;
    context = await browser.newContext({
      viewport: { width: initialVp.width, height: initialVp.height },
      deviceScaleFactor: initialVp.deviceScaleFactor,
      isMobile: initialVp.mobile,
      hasTouch: initialVp.mobile,
      reducedMotion: 'reduce',
    });
    const page: Page = await context.newPage();
    cdpSession = await context.newCDPSession(page);

    const activeErrors: string[] = [];
    const inFlightLocal = new Set<Request>();

    page.on('pageerror', (err) => {
      activeErrors.push(err.stack || err.message || String(err));
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        activeErrors.push(msg.text());
      }
    });
    page.on('request', (req) => {
      if (req.url().startsWith(localOrigin)) {
        inFlightLocal.add(req);
      }
    });
    page.on('requestfinished', (req) => {
      inFlightLocal.delete(req);
    });
    page.on('requestfailed', (req) => {
      inFlightLocal.delete(req);
    });

    let currentViewportKey = `${initialVp.width}x${initialVp.height}@${initialVp.deviceScaleFactor}:${initialVp.mobile}`;

    await page.goto(captureUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

    // Wait for __SKIGAME_CAPTURE__.ready === true (and fail fast if boot error card rendered)
    const readyDeadline = Date.now() + 30000;
    let bootReady = false;
    while (Date.now() < readyDeadline) {
      const probe = await page.evaluate((): { ready: boolean; bootError: string | null } => {
        const cap = (window as unknown as { __SKIGAME_CAPTURE__?: CaptureWindowController })
          .__SKIGAME_CAPTURE__;
        if (cap && cap.ready === true) return { ready: true, bootError: null };
        const alert = document.querySelector('[role="alert"]');
        return { ready: false, bootError: alert ? alert.textContent : null };
      });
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
    const screenshotOpts = { type: 'png', animations: 'allow', timeout: 30000 } as const;
    const activeCdpSession = cdpSession;
    const captureViewportPng = async (vp: CaptureViewportPreset): Promise<Buffer> => {
      // Chromium applies Emulation.setDeviceMetricsOverride's deviceScaleFactor per CDP session:
      // Playwright's internal session keeps initialVp's immutable (deviceScaleFactor, isMobile),
      // so capture via our override CDPSession whenever DPR/mobile differs from initialVp.
      if (vp.deviceScaleFactor !== initialVp.deviceScaleFactor || vp.mobile !== initialVp.mobile) {
        const shot = await withTimeout(
          activeCdpSession.send('Page.captureScreenshot', { format: 'png' }),
          30000,
          'Page.captureScreenshot',
        );
        return Buffer.from(shot.data, 'base64');
      }
      return page.screenshot(screenshotOpts);
    };

    for (const scenario of selected) {
      const viewports = resolveScenarioViewports(scenario, args.viewportArg);
      for (const vp of viewports) {
        const startedAt = Date.now();
        activeErrors.length = 0;

        const vpKey = `${vp.width}x${vp.height}@${vp.deviceScaleFactor}:${vp.mobile}`;
        if (vpKey !== currentViewportKey) {
          await page.setViewportSize({ width: vp.width, height: vp.height });
          await activeCdpSession.send('Emulation.setDeviceMetricsOverride', {
            width: vp.width,
            height: vp.height,
            deviceScaleFactor: vp.deviceScaleFactor,
            mobile: vp.mobile,
          });
          await page.evaluate(
            ({ width, height }) => {
              const cap = (window as unknown as { __SKIGAME_CAPTURE__?: CaptureWindowController })
                .__SKIGAME_CAPTURE__;
              if (!cap) throw new Error('window.__SKIGAME_CAPTURE__ is not initialized');
              cap.setViewport(width, height);
            },
            { width: vp.width, height: vp.height },
          );
          currentViewportKey = vpKey;
        }

        const applyRes: CaptureApplyResult = await withTimeout(
          page.evaluate((spec) => {
            const cap = (window as unknown as { __SKIGAME_CAPTURE__?: CaptureWindowController })
              .__SKIGAME_CAPTURE__;
            if (!cap) throw new Error('window.__SKIGAME_CAPTURE__ is not initialized');
            return cap.applyScenario(spec);
          }, scenario),
          60000,
          `applyScenario(${scenario.id})`,
        );

        const stripSpec = scenario.strip;
        const isStrip = Boolean(stripSpec && stripSpec.frames > 1);
        const stripFrames = isStrip ? stripSpec!.frames : 1;

        let finalPng: Buffer;
        let finalTelemetry = applyRes.telemetry;
        let totalFlushSteps = applyRes.flushSteps;

        if (isStrip && stripSpec) {
          const framePngs: Buffer[] = [];
          framePngs.push(await captureViewportPng(vp));

          for (let f = 1; f < stripSpec.frames; f++) {
            const stepRes: CaptureApplyResult = await withTimeout(
              page.evaluate(
                ({ ticks, steer, brake }) => {
                  const cap = (
                    window as unknown as { __SKIGAME_CAPTURE__?: CaptureWindowController }
                  ).__SKIGAME_CAPTURE__;
                  if (!cap) throw new Error('window.__SKIGAME_CAPTURE__ is not initialized');
                  return cap.stepStripFrame(ticks, steer, brake);
                },
                {
                  ticks: stripSpec.stepTicksBetweenFrames,
                  steer: stripSpec.steer ?? 0,
                  brake: Boolean(stripSpec.brake),
                },
              ),
              45000,
              `stepStripFrame(${scenario.id}, frame=${f})`,
            );
            finalTelemetry = stepRes.telemetry;
            totalFlushSteps += stepRes.flushSteps;
            framePngs.push(await captureViewportPng(vp));
          }
          finalPng = await stitchHorizontalStripPng(framePngs, 4);
        } else {
          finalPng = await captureViewportPng(vp);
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
