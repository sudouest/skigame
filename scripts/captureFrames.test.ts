import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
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

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeSolidRgbaPng(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): Buffer {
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
 * using rotating scanline filters 0..4 to thoroughly verify RGB PNG decoding.
 */
function encodeRgb24PngWithFilters(width: number, height: number, rgb: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const bpp = 3;
  const stride = width * bpp;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const filter = y % 5;
    raw[y * (stride + 1)] = filter;
    for (let i = 0; i < stride; i++) {
      const cur = rgb[y * stride + i]!;
      const left = i >= bpp ? rgb[y * stride + i - bpp]! : 0;
      const up = y > 0 ? rgb[(y - 1) * stride + i]! : 0;
      const upLeft = y > 0 && i >= bpp ? rgb[(y - 1) * stride + i - bpp]! : 0;
      let pred = 0;
      if (filter === 1) pred = left;
      else if (filter === 2) pred = up;
      else if (filter === 3) pred = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      raw[y * (stride + 1) + 1 + i] = (cur - pred) & 0xff;
    }
  }
  const idat = zlib.deflateSync(raw);

  const makeChunk = (tag: string, data: Buffer): Buffer => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(tag, 4, 4, 'ascii');
    data.copy(out, 8);
    return out;
  };

  return Buffer.concat([
    PNG_SIG,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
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

  it('rejects invalid groups, viewports, ports, missing values, and unknown flags', () => {
    expect(() => parseCaptureCliArgs(['--group', 'bogus'])).toThrow(/Unknown capture group/);
    expect(() => parseCaptureCliArgs(['--viewport', '4k'])).toThrow(/Unknown viewport/);
    expect(() => parseCaptureCliArgs(['--port', '99999'])).toThrow(/Invalid port/);
    expect(() => parseCaptureCliArgs(['--out'])).toThrow(/Missing value/);
    expect(() => parseCaptureCliArgs(['--unknown'])).toThrow(/Unknown CLI option/);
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
  it('stitches RGBA8 frames horizontally with crisp divider gaps', () => {
    const f0 = makeSolidRgbaPng(6, 4, 240, 40, 30, 255);
    const f1 = makeSolidRgbaPng(6, 4, 30, 180, 90, 255);
    const f2 = makeSolidRgbaPng(6, 4, 40, 90, 230, 255);

    const sheet = stitchHorizontalStripPng([f0, f1, f2], 2);
    const decoded = decodeRgbaPng(sheet);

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

  it('decodes and stitches 24-bit RGB PNGs (Color Type 2 with filters 0..4, as emitted by Chromium)', () => {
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

    const pngA = encodeRgb24PngWithFilters(w, h, rgbA);
    const pngB = encodeRgb24PngWithFilters(w, h, rgbB);

    const decodedA = decodePngToRgba(pngA);
    expect(decodedA.width).toBe(w);
    expect(decodedA.height).toBe(h);
    expect(decodedA.rgba[0]).toBe(20);
    expect(decodedA.rgba[1]).toBe(40);
    expect(decodedA.rgba[2]).toBe(200);
    expect(decodedA.rgba[3]).toBe(255);

    const stitched = stitchHorizontalStripPng([pngA, pngB], 3);
    const out = decodeRgbaPng(stitched);
    expect(out.width).toBe(w * 2 + 3);
    expect(out.height).toBe(h);

    const sampleA = (3 * out.width + 2) * 4;
    expect(Array.from(out.rgba.subarray(sampleA, sampleA + 4))).toEqual([80, 115, 200, 255]);
    const sampleB = (1 * out.width + (w + 3 + 4)) * 4;
    expect(Array.from(out.rgba.subarray(sampleB, sampleB + 4))).toEqual([180, 90, 175, 255]);

    expect(() => stitchHorizontalStripPng([])).toThrow(/empty frame list/);
  });
});

describe('scripts/captureFrames Chromium discovery, NixOS libs, and catalog fallback', () => {
  it('discovers Chromium in priority order and formats args properly for chrome vs headless-shell', () => {
    const explicitHit = discoverChromiumBinary({
      explicitPath: '/custom/chrome',
      pathExists: (p) => p === '/custom/chrome',
      readDirNames: () => [],
      env: {},
    });
    expect(explicitHit?.binaryPath).toBe('/custom/chrome');
    expect(explicitHit?.isHeadlessShell).toBe(false);
    expect(buildChromiumArgs('/custom/chrome', '/tmp/u')).toContain('--headless=new');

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
    expect(buildChromiumArgs(pwShellHit!.binaryPath, '/tmp/u')).not.toContain('--headless=new');
    expect(buildChromiumArgs(pwShellHit!.binaryPath, '/tmp/u')).toContain('--use-angle=swiftshader');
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
