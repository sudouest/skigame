import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../src/core/eventBus';
import { FIXED_DT } from '../src/core/fixedLoop';
import { ThreeRenderer } from '../src/render/three/renderer';
import { createMutablePlayerIntent, type SimEventMap } from '../src/sim/contracts';
import { SkiSimulation } from '../src/sim/skiSimulation';
import {
  BUILTIN_SMOKE_SCENARIOS,
  buildChromiumArgs,
  buildChromiumLibraryPath,
  buildPlaywrightEnv,
  decodePngToRgba,
  discoverChromiumBinary,
  loadCaptureScenarios,
  parseCaptureCliArgs,
  resolveScenarioList,
  resolveScenarioViewports,
  stitchHorizontalStripPng,
} from './captureFrames';
import { CAPTURE_VIEWPORTS, type CaptureScenarioSpec } from './captureTypes';
import { decodeRgbaPng, encodeRgbaPng } from './importSpriteStrip';

async function makeSolidRgbaPng(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): Promise<Buffer> {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    rgba[o] = r;
    rgba[o + 1] = g;
    rgba[o + 2] = b;
    rgba[o + 3] = a;
  }
  return encodeRgbaPng(width, height, rgba);
}

/**
 * Encodes an 8-bit RGB PNG (Color Type 2, matching Chromium Page.captureScreenshot output)
 * via `sharp` adaptive PNG filtering.
 */
async function encodeRgb24Png(width: number, height: number, rgb: Uint8Array): Promise<Buffer> {
  return sharp(Buffer.from(rgb.buffer, rgb.byteOffset, rgb.byteLength), {
    raw: { width, height, channels: 3 },
  })
    .png({ compressionLevel: 9, adaptiveFiltering: true })
    .toBuffer();
}

describe('scripts/captureFrames CLI parsing, filtering, and viewport resolution', () => {
  it('parses all supported flags including CSV lists and equals-form values', () => {
    const parsed = parseCaptureCliArgs([
      '--scenario',
      'a,b',
      '--scenario=c',
      '--group',
      'weather,biomes',
      '--viewport=both',
      '--out',
      '.captures/custom',
      '--chromium',
      '/opt/chrome/chrome',
      '--url=http://127.0.0.1:5173/skigame/',
      '--port',
      '4199',
    ]);
    expect(parsed.help).toBe(false);
    expect(parsed.list).toBe(false);
    expect(parsed.scenarios).toEqual(['a', 'b', 'c']);
    expect(parsed.allScenarios).toBe(false);
    expect(parsed.groups).toEqual(['weather', 'biomes']);
    expect(parsed.viewportArg).toBe('both');
    expect(parsed.outDir).toBe('.captures/custom');
    expect(parsed.chromiumPath).toBe('/opt/chrome/chrome');
    expect(parsed.baseUrl).toBe('http://127.0.0.1:5173/skigame/');
    expect(parsed.port).toBe(4199);

    const allParsed = parseCaptureCliArgs(['--list', '--scenario', 'all']);
    expect(allParsed.list).toBe(true);
    expect(allParsed.allScenarios).toBe(true);
    expect(allParsed.outDir).toBe('.captures/latest');
  });

  it('rejects invalid groups, viewports, ports, URLs, empty equals-values, missing values, and unknown flags', () => {
    expect(() => parseCaptureCliArgs(['--group', 'bogus'])).toThrow(/Unknown capture group/);
    expect(() => parseCaptureCliArgs(['--viewport', '4k'])).toThrow(/Unknown viewport/);
    expect(() => parseCaptureCliArgs(['--port', '99999'])).toThrow(/Invalid port/);
    expect(() => parseCaptureCliArgs(['--port', '8080abc'])).toThrow(/Invalid port/);
    expect(() => parseCaptureCliArgs(['--port=8080abc'])).toThrow(/Invalid port/);
    expect(() => parseCaptureCliArgs(['--out'])).toThrow(/Missing value/);
    expect(() => parseCaptureCliArgs(['--out='])).toThrow(/Empty --out value/);
    expect(() => parseCaptureCliArgs(['--out=   '])).toThrow(/Empty --out value/);
    expect(() => parseCaptureCliArgs(['--chromium='])).toThrow(/Empty --chromium value/);
    expect(() => parseCaptureCliArgs(['--url='])).toThrow(/Empty --url value/);
    expect(() => parseCaptureCliArgs(['--url', 'not-a-url'])).toThrow(/Invalid --url/);
    expect(() => parseCaptureCliArgs(['--url', 'ftp://127.0.0.1/foo'])).toThrow(/Invalid --url/);
    expect(() => parseCaptureCliArgs(['--unknown'])).toThrow(/Unknown CLI option '--unknown'/);
    expect(() => parseCaptureCliArgs(['--'])).toThrow(/Unknown CLI option '--'/);
    expect(() => parseCaptureCliArgs(['--', '--out'])).toThrow(/Unknown CLI option '--'/);
    expect(() => parseCaptureCliArgs(['--help=true'])).toThrow(/does not take an argument/);
    expect(() => parseCaptureCliArgs(['--list=false'])).toThrow(/does not take an argument/);
  });

  it('filters scenarios by ID, group, and allScenarios', () => {
    const sample: CaptureScenarioSpec[] = [
      { id: 'w1', group: 'weather', title: 'W1', description: 'Weather 1' },
      { id: 'b1', group: 'biomes', title: 'B1', description: 'Biome 1' },
      { id: 'u1', group: 'ui', title: 'U1', description: 'UI 1', viewports: ['desktop', 'portrait'] },
    ];

    expect(
      resolveScenarioList(sample, { scenarios: [], allScenarios: false, groups: ['weather'] }).map(
        (s) => s.id,
      ),
    ).toEqual(['w1']);

    expect(
      resolveScenarioList(sample, { scenarios: ['b1', 'u1'], allScenarios: false, groups: [] }).map(
        (s) => s.id,
      ),
    ).toEqual(['b1', 'u1']);

    expect(
      resolveScenarioList(sample, {
        scenarios: ['w1', 'b1'],
        allScenarios: true,
        groups: ['biomes'],
      }).map((s) => s.id),
    ).toEqual(['b1']);

    expect(() =>
      resolveScenarioList(sample, { scenarios: ['missing'], allScenarios: false, groups: [] }),
    ).toThrow(/Unknown scenario ID/);

    // BUG-CORE-12: unknown scenario IDs must still fail even when combined with 'all'
    expect(() =>
      resolveScenarioList(sample, {
        scenarios: ['nonexistent_xyz'],
        allScenarios: true,
        groups: [],
      }),
    ).toThrow(/Unknown scenario ID.*nonexistent_xyz/);
  });

  it('resolves default, scenario-specified, and CLI-overridden viewports', () => {
    const desktopDefault: CaptureScenarioSpec = {
      id: 'd1',
      group: 'biomes',
      title: 'D1',
      description: 'Default desktop',
    };
    const multiVp: CaptureScenarioSpec = {
      id: 'm1',
      group: 'ui',
      title: 'M1',
      description: 'Multi',
      viewports: ['portrait', 'compact-portrait'],
    };

    expect(resolveScenarioViewports(desktopDefault)).toEqual([CAPTURE_VIEWPORTS.desktop]);
    expect(resolveScenarioViewports(multiVp)).toEqual([
      CAPTURE_VIEWPORTS.portrait,
      CAPTURE_VIEWPORTS['compact-portrait'],
    ]);
    expect(resolveScenarioViewports(desktopDefault, 'both')).toEqual([
      CAPTURE_VIEWPORTS.desktop,
      CAPTURE_VIEWPORTS.portrait,
    ]);
    expect(resolveScenarioViewports(desktopDefault, 'all').map((v) => v.id)).toEqual([
      'desktop',
      'portrait',
      'compact-portrait',
      'short-landscape',
    ]);
  });
});

describe('scripts/captureFrames horizontal PNG contact-sheet stitching', () => {
  it('stitches RGBA8 frames horizontally with crisp divider gaps', async () => {
    const f0 = await makeSolidRgbaPng(6, 4, 240, 40, 30, 255);
    const f1 = await makeSolidRgbaPng(6, 4, 30, 180, 90, 255);
    const f2 = await makeSolidRgbaPng(6, 4, 40, 90, 230, 255);

    const sheet = await stitchHorizontalStripPng([f0, f1, f2], 2);
    const decoded = await decodeRgbaPng(sheet);

    expect(decoded.width).toBe(6 * 3 + 2 * 2);
    expect(decoded.height).toBe(4);

    // Frame 0 pixel (0, 0) -> red
    expect(Array.from(decoded.rgba.subarray(0, 4))).toEqual([240, 40, 30, 255]);
    // Gap 0 pixel (6, 0) -> charcoal divider
    const gap0 = 6 * 4;
    expect(Array.from(decoded.rgba.subarray(gap0, gap0 + 4))).toEqual([22, 28, 40, 255]);
    // Frame 1 pixel (8, 0) -> green
    const f1Px = 8 * 4;
    expect(Array.from(decoded.rgba.subarray(f1Px, f1Px + 4))).toEqual([30, 180, 90, 255]);
    // Frame 2 pixel (16, 2) -> blue
    const f2Px = (2 * decoded.width + 16) * 4;
    expect(Array.from(decoded.rgba.subarray(f2Px, f2Px + 4))).toEqual([40, 90, 230, 255]);
  });

  it('decodes and stitches 24-bit RGB PNGs (Color Type 2 as emitted by Chromium)', async () => {
    const w = 5;
    const h = 6;
    const rgbA = new Uint8Array(w * h * 3);
    const rgbB = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 3;
        rgbA[o] = 20 + x * 30;
        rgbA[o + 1] = 40 + y * 25;
        rgbA[o + 2] = 200;
        rgbB[o] = 180;
        rgbB[o + 1] = 90;
        rgbB[o + 2] = 15 + x * 40;
      }
    }

    const pngA = await encodeRgb24Png(w, h, rgbA);
    const pngB = await encodeRgb24Png(w, h, rgbB);

    const decodedA = await decodePngToRgba(pngA);
    expect(decodedA.width).toBe(w);
    expect(decodedA.height).toBe(h);
    expect(decodedA.rgba[0]).toBe(20);
    expect(decodedA.rgba[1]).toBe(40);
    expect(decodedA.rgba[2]).toBe(200);
    expect(decodedA.rgba[3]).toBe(255);

    const stitched = await stitchHorizontalStripPng([pngA, pngB], 3);
    const out = await decodeRgbaPng(stitched);
    expect(out.width).toBe(w * 2 + 3);
    expect(out.height).toBe(h);

    const sampleA = (3 * out.width + 2) * 4;
    expect(Array.from(out.rgba.subarray(sampleA, sampleA + 4))).toEqual([80, 115, 200, 255]);
    const sampleB = (1 * out.width + (w + 3 + 4)) * 4;
    expect(Array.from(out.rgba.subarray(sampleB, sampleB + 4))).toEqual([180, 90, 175, 255]);

    await expect(stitchHorizontalStripPng([])).rejects.toThrow(/empty frame list/);
  });
});

describe('scripts/captureFrames Chromium discovery, NixOS libs, and catalog fallback', () => {
  it('discovers Chromium in priority order and formats Playwright-compatible SwiftShader args', () => {
    const explicitHit = discoverChromiumBinary({
      explicitPath: '/custom/chrome',
      pathExists: (p) => p === '/custom/chrome',
      readDirNames: () => [],
      env: {},
    });
    expect(explicitHit?.binaryPath).toBe('/custom/chrome');
    expect(explicitHit?.isHeadlessShell).toBe(false);

    const pwShellHit = discoverChromiumBinary({
      homeDir: '/home/tester',
      env: {},
      readDirNames: (dir) =>
        dir === '/home/tester/.cache/ms-playwright'
          ? ['chromium_headless_shell-1255']
          : [],
      pathExists: (p) =>
        p ===
        '/home/tester/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell',
    });
    expect(pwShellHit?.isHeadlessShell).toBe(true);

    const args = buildChromiumArgs();
    expect(args).toEqual(
      expect.arrayContaining([
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist',
        '--hide-scrollbars',
        '--mute-audio',
      ]),
    );
    expect(args).not.toContain('--headless=new');
    expect(args).not.toContain('--remote-debugging-port=0');
    expect(args).not.toContain('about:blank');
    expect(args.some((a) => a.startsWith('--user-data-dir'))).toBe(false);
    expect(args.some((a) => !a.startsWith('-'))).toBe(false);
  });

  it('builds a strict Playwright env stripping undefined values and populating LD_LIBRARY_PATH', () => {
    const tmpStore = fs.mkdtempSync(path.join(os.tmpdir(), 'skigame-pw-env-test-'));
    try {
      const nsprLib = path.join(tmpStore, 'abc-nspr-4.35', 'lib');
      fs.mkdirSync(nsprLib, { recursive: true });
      fs.writeFileSync(path.join(nsprLib, 'libnspr4.so'), '');

      const env = buildPlaywrightEnv(
        {
          PATH: '/usr/bin',
          EMPTY_VAR: undefined,
          NIX_LD_LIBRARY_PATH: '/base/lib',
        },
        tmpStore,
      );
      expect(env.PATH).toBe('/usr/bin');
      expect('EMPTY_VAR' in env).toBe(false);
      expect(env.LD_LIBRARY_PATH?.split(path.delimiter)).toEqual(
        expect.arrayContaining(['/base/lib', nsprLib]),
      );
    } finally {
      fs.rmSync(tmpStore, { recursive: true, force: true });
    }
  });

  it('scans a Nix store directory dynamically for missing Chromium shared libraries', () => {
    const tmpStore = fs.mkdtempSync(path.join(os.tmpdir(), 'skigame-nix-lib-test-'));
    try {
      const nsprLib = path.join(tmpStore, 'abc-nspr-4.35', 'lib');
      const gbmLib = path.join(tmpStore, 'def-mesa-libgbm-24.0', 'lib');
      fs.mkdirSync(nsprLib, { recursive: true });
      fs.mkdirSync(gbmLib, { recursive: true });
      fs.writeFileSync(path.join(nsprLib, 'libnspr4.so'), '');
      fs.writeFileSync(path.join(gbmLib, 'libgbm.so.1'), '');

      const ld = buildChromiumLibraryPath({ NIX_LD_LIBRARY_PATH: '/base/lib' }, tmpStore);
      expect(ld).toBeDefined();
      const parts = ld!.split(path.delimiter);
      expect(parts).toContain('/base/lib');
      expect(parts).toContain(nsprLib);
      expect(parts).toContain(gbmLib);
    } finally {
      fs.rmSync(tmpStore, { recursive: true, force: true });
    }
  });

  it('falls back cleanly to built-in smoke scenarios when captureScenarios.ts is absent', async () => {
    const res = await loadCaptureScenarios(path.join(os.tmpdir(), 'nonexistent-capture-scenarios.ts'));
    expect(res.source).toBe('smoke-fallback');
    expect(res.scenarios).toEqual(BUILTIN_SMOKE_SCENARIOS);
    expect(res.scenarios.length).toBeGreaterThanOrEqual(2);
  });
});

describe('SkiSimulation & ThreeRenderer QA capture hooks', () => {
  it('supports deterministic QA hooks: carried gifts, golden glow, stumble, wipeout, whiteout phases, endless clock lock, and feature seeking', () => {
    const bus = new EventBus<SimEventMap>();
    const events: string[] = [];
    bus.on('GOLDEN_GLOW_ACTIVATED', () => events.push('golden'));
    bus.on('PLAYER_WIPEOUT', (ev) => events.push(`wipeout:${ev.effect}`));

    const sim = new SkiSimulation({
      seed: 1042,
      gameMode: 'endless',
      startStageId: 'powder-bowl',
      forkMode: 'lock',
      eventBus: bus,
    });
    const intent = createMutablePlayerIntent();

    // Endless mode clock ratio lock survives sim.step() when auto-timer is off
    sim.setAutoTimerEnabled(false);
    sim.setClockElapsedRatioForQA(0.68);
    expect(sim.getState().sunsetProgress).toBeCloseTo(0.68, 5);
    sim.step(FIXED_DT, intent);
    expect(sim.getState().sunsetProgress).toBeCloseTo(0.68, 5);

    // Carried gifts populate across tiers cleanly
    sim.setCarriedPresentsCountForQA(5);
    expect(sim.getState().carriedCount).toBe(5);
    expect(sim.getState().pendingDeliveryPoints).toBeGreaterThan(0);

    // Golden glow sets duration & emits GOLDEN_GLOW_ACTIVATED
    sim.setGoldenGlowForQA(4.5);
    expect(sim.getState().goldenGlowRemainingSec).toBeCloseTo(4.5, 5);
    expect(events).toContain('golden');

    // Stumble & wipeout triggers emit exact events and update state
    sim.triggerStumbleForQA();
    expect(events).toContain('wipeout:stumble');
    sim.triggerWipeoutForQA();
    expect(sim.getState().skierState).toBe('wipeout');
    expect(events).toContain('wipeout:wipeout');

    // Whiteout phases populate campaign transition state across all 4 phases
    sim.reset(1042, 'skier_badger', { gameMode: 'campaign', campaignLevel: 2 });
    sim.setWhiteoutPhaseForQA('closing');
    expect(sim.getState().campaign.transition.phase).toBe('closing');
    expect(sim.getState().campaign.transition.whiteoutIntensity).toBeGreaterThan(0.2);

    sim.setWhiteoutPhaseForQA('hold');
    expect(sim.getState().campaign.transition.phase).toBe('hold');
    expect(sim.getState().campaign.transition.whiteoutIntensity).toBe(1);

    sim.setWhiteoutPhaseForQA('opening-dawn');
    expect(sim.getState().campaign.transition.phase).toBe('opening');
    expect(sim.getState().campaign.transition.whiteoutDaylight).toBeGreaterThan(0.1);
    expect(sim.getState().campaign.transition.angelPhase).toBe('descending');

    sim.setWhiteoutPhaseForQA('opening-late');
    expect(sim.getState().campaign.transition.phase).toBe('opening');
    expect(sim.getState().campaign.transition.whiteoutDaylight).toBeGreaterThan(0.9);

    // Chapter gate seek on campaign Level 1
    sim.reset(1042, 'skier_badger', { gameMode: 'campaign', campaignLevel: 1 });
    expect(sim.seekFeatureForQA('chapter-gate', -18, { stationary: true })).toBe(true);
    expect(sim.getState().currSkier.speed).toBe(0);

    // Feature seeks on endless stages
    sim.reset(2219, 'skier_jackalope', {
      gameMode: 'endless',
      startStageId: 'icy-black',
      forkMode: 'lock',
      startStationary: true,
    });
    expect(sim.getState().currSkier.speed).toBe(0);
    expect(sim.seekFeatureForQA('ramp', -18, { stationary: false })).toBe(true);
    expect(sim.getState().currSkier.speed).toBeGreaterThan(20);
    expect(sim.seekFeatureForQA('ice', 0, { stationary: true })).toBe(true);
    expect(sim.seekFeatureForQA('slalom', -18, { stationary: true })).toBe(true);
    expect(sim.seekFeatureForQA('fork', -28, { stationary: true })).toBe(true);

    sim.reset(1882, 'skier_fox', {
      gameMode: 'endless',
      startStageId: 'granite-gorge',
      forkMode: 'lock',
    });
    expect(sim.seekFeatureForQA('divider', -16, { stationary: true })).toBe(true);
    expect(sim.seekFeatureForQA('delivery', -20, { stationary: true })).toBe(true);
    expect(sim.seekFeatureForQA('bear', -18, { stationary: true })).toBe(true);

    sim.reset(1042, 'skier_gnome', {
      gameMode: 'endless',
      startStageId: 'powder-bowl',
      forkMode: 'lock',
    });
    expect(sim.seekFeatureForQA('powder', 0, { stationary: true })).toBe(true);

    sim.dispose();
  });

  it('supports ThreeRenderer camera overrides, snapAtmosphere, flushStreaming, and zero GPU leaks', () => {
    const bus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({
      seed: 1042,
      gameMode: 'endless',
      startStageId: 'powder-bowl',
      forkMode: 'lock',
      eventBus: bus,
    });
    const renderer = new ThreeRenderer(null, bus, undefined, { headless: true });

    renderer.setCameraOverride(3, 5, 7, 0, 1, -10, 42);
    expect(renderer.camera.position.x).toBeCloseTo(3, 5);
    expect(renderer.camera.position.y).toBeCloseTo(5, 5);
    expect(renderer.camera.position.z).toBeCloseTo(7, 5);
    expect(renderer.camera.fov).toBeCloseTo(42, 5);

    renderer.snapAtmosphere();
    const flush = renderer.flushStreaming(sim.getState(), 140);
    expect(flush.steps).toBeGreaterThan(0);
    expect(flush.queuedChunks).toBe(0);
    expect(renderer.isAssetReady()).toBe(true);
    // Camera override must persist across sync/flush until cleared
    expect(renderer.camera.position.x).toBeCloseTo(3, 5);
    expect(renderer.camera.fov).toBeCloseTo(42, 5);

    renderer.clearCameraOverride();
    renderer.sync(sim.getState(), 1, 0, 10, false);
    expect(renderer.camera.position.x).not.toBeCloseTo(3, 2);

    expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);

    renderer.dispose();
    sim.dispose();
  });
});
