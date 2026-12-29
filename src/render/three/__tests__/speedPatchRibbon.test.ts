import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../../../core/eventBus';
import {
  SPEED_PATCH_KIND_OPEN_TRAIL,
  SPEED_PATCH_SAMPLE_COUNT,
  type SimEvents,
} from '../../../sim/contracts';
import { SkiTrackPool, SpeedPatchPool } from '../../../sim/entityPools';
import { SkiSimulation } from '../../../sim/skiSimulation';
import { createStubSimState, createStubSkierPose } from '../../../test/simTestFixtures';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { ThreeRenderer } from '../renderer';
import { SkiTracks } from '../skiTracks';
import {
  SpeedPatchRibbons,
  drawTailwindRibbonTexture,
} from '../speedPatchRibbons';

function makeMockCanvas2DContext(): {
  ctx: CanvasRenderingContext2D;
  drawCalls: number;
  nonFiniteArgs: number;
} {
  let drawCalls = 0;
  let nonFiniteArgs = 0;

  const checkNums = (...args: number[]): void => {
    for (let i = 0; i < args.length; i++) {
      if (!Number.isFinite(args[i])) nonFiniteArgs++;
    }
  };

  const mockGrad = {
    addColorStop(offset: number, _color: string): void {
      checkNums(offset);
    },
  };

  const ctx = {
    lineCap: 'butt',
    lineJoin: 'miter',
    lineWidth: 1,
    strokeStyle: '#000',
    fillStyle: '#000',
    save(): void {},
    restore(): void {},
    clearRect(x: number, y: number, w: number, h: number): void {
      checkNums(x, y, w, h);
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      checkNums(x0, y0, x1, y1);
      return mockGrad;
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkNums(x, y, w, h);
      drawCalls++;
    },
    beginPath(): void {},
    closePath(): void {},
    moveTo(x: number, y: number): void {
      checkNums(x, y);
    },
    lineTo(x: number, y: number): void {
      checkNums(x, y);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkNums(cpx, cpy, x, y);
    },
    arc(x: number, y: number, r: number, s: number, e: number): void {
      checkNums(x, y, r, s, e);
    },
    translate(x: number, y: number): void {
      checkNums(x, y);
    },
    rotate(angle: number): void {
      checkNums(angle);
    },
    stroke(): void {
      drawCalls++;
    },
    fill(): void {
      drawCalls++;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    get drawCalls() {
      return drawCalls;
    },
    get nonFiniteArgs() {
      return nonFiniteArgs;
    },
  };
}

function addSamplePatch(pool: SpeedPatchPool, offsetX = 0, offsetZ = 0): void {
  const S = SPEED_PATCH_SAMPLE_COUNT;
  const cx = new Float32Array(S);
  const cy = new Float32Array(S);
  const cz = new Float32Array(S);
  const lx = new Float32Array(S);
  const ly = new Float32Array(S);
  const lz = new Float32Array(S);
  const rx = new Float32Array(S);
  const ry = new Float32Array(S);
  const rz = new Float32Array(S);
  const nx = new Float32Array(S);
  const ny = new Float32Array(S).fill(1);
  const nz = new Float32Array(S);
  for (let r = 0; r < S; r++) {
    const u = r / (S - 1);
    const z = offsetZ - 10 - u * 26;
    cx[r] = offsetX + Math.sin(u * Math.PI * 2) * 1.1;
    cy[r] = -u * 5;
    cz[r] = z;
    lx[r] = cx[r]! - 1.9;
    ly[r] = cy[r]! + 0.12;
    lz[r] = z;
    rx[r] = cx[r]! + 1.9;
    ry[r] = cy[r]! + 0.12;
    rz[r] = z;
  }
  pool.add(
    1,
    26,
    1.9,
    1.0,
    SPEED_PATCH_KIND_OPEN_TRAIL,
    cx,
    cy,
    cz,
    lx,
    ly,
    lz,
    rx,
    ry,
    rz,
    nx,
    ny,
    nz,
  );
}

describe('SpeedPatchRibbons renderer', () => {
  it('paints finite, non-throwing folk wind-swirl Canvas2D artwork', () => {
    const mock = makeMockCanvas2DContext();
    expect(() => drawTailwindRibbonTexture(mock.ctx, 512, 1024)).not.toThrow();
    expect(mock.drawCalls).toBeGreaterThan(50);
    expect(mock.nonFiniteArgs).toBe(0);
  });

  it('constructs headless, enforces frustumCulled=false & castShadow=false, and rebuilds only on version/rebase change', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const ribbons = new SpeedPatchRibbons(gfx);

    expect(ribbons.mesh.frustumCulled).toBe(false);
    expect(ribbons.mesh.castShadow).toBe(false);
    expect(ribbons.mesh.receiveShadow).toBe(false);
    expect(ribbons.mesh.renderOrder).toBe(1);
    expect(ribbons.mesh.visible).toBe(false);
    expect(ribbons.mesh.geometry.drawRange.count).toBe(0);

    const pool = new SpeedPatchPool();
    addSamplePatch(pool, 0, 0);

    const state1 = createStubSimState({
      entities: { speedPatches: pool },
      speedBoostIntensity: 0.5,
    });
    ribbons.sync(state1, 1 / 60);

    expect(ribbons.mesh.visible).toBe(true);
    // 1 patch * 2 layers * 15 spans * 2 quads * 6 indices = 360 indices
    expect(ribbons.mesh.geometry.drawRange.count).toBe(360);
    const posAttr = ribbons.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const versionAfterFirstSync = posAttr.version;

    // Repeated sync with unchanged version & rebaseCount must NOT re-upload vertex buffers
    ribbons.sync(state1, 1 / 60);
    expect(posAttr.version).toBe(versionAfterFirstSync);

    // Floating-origin rebase shifts pool vertices and forces clean rebuild
    const prevX0 = posAttr.getX(0);
    pool.shiftOrigin(128, -32, -128);
    const stateRebased = createStubSimState({
      entities: { speedPatches: pool },
      rebase: { rebaseCount: 1, offsetX: 128, offsetY: -32, offsetZ: -128 },
    });
    ribbons.sync(stateRebased, 1 / 60);
    expect(posAttr.version).toBeGreaterThan(versionAfterFirstSync);
    expect(posAttr.getX(0)).toBeCloseTo(prevX0 - 128, 3);

    // All written vertices stay finite
    for (let v = 0; v < 96; v++) {
      expect(Number.isFinite(posAttr.getX(v))).toBe(true);
      expect(Number.isFinite(posAttr.getY(v))).toBe(true);
      expect(Number.isFinite(posAttr.getZ(v))).toBe(true);
    }

    // Empty pool hides mesh and resets drawRange to 0
    pool.clear();
    ribbons.sync(stateRebased, 1 / 60);
    expect(ribbons.mesh.visible).toBe(false);
    expect(ribbons.mesh.geometry.drawRange.count).toBe(0);

    tracker.disposeAll();
  });

  it('integrates cleanly into headless ThreeRenderer with 0 GPU leaks across sync and reset cycles', () => {
    let fakeNowSec = 0;
    const bus = new EventBus<SimEvents>();
    const sim = new SkiSimulation({
      seed: 1337,
      gameMode: 'campaign',
      campaignLevel: 1,
      skierId: 'skier_badger',
      eventBus: bus,
    });
    const renderer = new ThreeRenderer(null, bus, undefined, {
      headless: true,
      nowSec: () => fakeNowSec,
    });

    try {
      expect(renderer.speedPatchRibbons.mesh.frustumCulled).toBe(false);
      expect(renderer.speedPatchRibbons.mesh.castShadow).toBe(false);
      expect(renderer.scene.children).toContain(renderer.speedPatchRibbons.mesh);

      expect(sim.seekFeatureForQA('speed-patch', -16, { stationary: true })).toBe(true);
      renderer.sync(sim.getState(), 1, 1 / 60, 20, false);
      expect(renderer.speedPatchRibbons.mesh.visible).toBe(true);
      expect(renderer.speedPatchRibbons.mesh.geometry.drawRange.count).toBeGreaterThanOrEqual(360);

      fakeNowSec = 30;
      const report1 = renderer.runLeakCheck(20, true);
      expect(report1.totalLeaks).toBe(0);
      expect(report1.untrackedSceneObjects).toHaveLength(0);

      sim.reset(2048, 'skier_fox', {
        gameMode: 'endless',
        startStageId: 'granite-gorge',
        forkMode: 'lock',
        terrainExperiment: { kind: 'halfpipe' },
      });
      renderer.sync(sim.getState(), 1, 1 / 60, 20, false);
      expect(renderer.speedPatchRibbons.mesh.visible).toBe(true);

      fakeNowSec = 60;
      const report2 = renderer.runLeakCheck(20, true);
      expect(report2.totalLeaks).toBe(0);
      expect(report2.untrackedSceneObjects).toHaveLength(0);
    } finally {
      renderer.dispose();
      sim.dispose();
    }
  });

  it('integrates scroll phase monotonically without shader-jump rewinds across boost 0->1->0 at t=200s and wraps cleanly', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const ribbons = new SpeedPatchRibbons(gfx);

    try {
      const baseState = createStubSimState({ speedBoostIntensity: 0, paused: false });
      // Advance animTimeSec to t = 200 s (800 steps * 0.25 s)
      for (let i = 0; i < 800; i++) {
        ribbons.sync(baseState, 0.25);
      }
      expect(ribbons.currentScrollPhase).toBeCloseTo(200 * 0.36, 4);

      // Toggle speedBoostIntensity 0 -> 1 -> 0 -> 1 -> 0 at 60 Hz: strictly monotonic, bounded deltas
      const dt = 1 / 60;
      const sequence = [0, 0, 0.5, 1, 1, 1, 0.4, 0, 0, 1, 0];
      let prevPhase = ribbons.currentScrollPhase;
      for (const boost of sequence) {
        const st = createStubSimState({ speedBoostIntensity: boost, paused: false });
        ribbons.sync(st, dt);
        const currPhase = ribbons.currentScrollPhase;
        expect(Number.isFinite(currPhase)).toBe(true);
        const delta = currPhase - prevPhase;
        expect(delta).toBeGreaterThan(0);
        expect(delta).toBeLessThanOrEqual(dt * 0.85);
        const expectedRate = 0.36 + (0.82 - 0.36) * boost;
        expect(delta).toBeCloseTo(dt * expectedRate, 6);
        prevPhase = currPhase;
      }

      // Paused frames freeze scrollPhase
      const pausedPhase = ribbons.currentScrollPhase;
      ribbons.sync(createStubSimState({ speedBoostIntensity: 1, paused: true }), dt);
      expect(ribbons.currentScrollPhase).toBe(pausedPhase);

      // Advance past SCROLL_PHASE_WRAP_TILES (1024) at boost=1: clean modulo wrap, zero NaN, positive wrapped delta
      const boostedState = createStubSimState({ speedBoostIntensity: 1, paused: false });
      let sawWrap = false;
      for (let i = 0; i < 5000; i++) {
        const before = ribbons.currentScrollPhase;
        ribbons.sync(boostedState, 0.25);
        const after = ribbons.currentScrollPhase;
        expect(Number.isFinite(after)).toBe(true);
        expect(after).toBeGreaterThanOrEqual(0);
        expect(after).toBeLessThan(1024);
        if (after < before) {
          sawWrap = true;
          const wrappedDelta = after + 1024 - before;
          expect(wrappedDelta).toBeCloseTo(0.25 * 0.82, 5);
          break;
        }
      }
      expect(sawWrap).toBe(true);

      ribbons.reset();
      expect(ribbons.currentScrollPhase).toBe(0);
    } finally {
      tracker.disposeAll();
    }
  });

  it('orders SkiTracks above SpeedPatchRibbons and drives golden tracks promptly from speedBoostIntensity', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const ribbons = new SpeedPatchRibbons(gfx);
    const tracks = new SkiTracks(gfx, 32);

    try {
      expect(ribbons.mesh.renderOrder).toBe(1);
      expect(tracks.mesh.renderOrder).toBe(2);
      expect(tracks.mesh.renderOrder).toBeGreaterThan(ribbons.mesh.renderOrder);

      const pool = new SkiTrackPool(32);
      for (let i = 0; i < 4; i++) {
        pool.pushSample(0, 0, -i * 1.2, 0, 1, 0, 1, 0, 0, true);
      }

      // Baseline: no golden glow, no speed boost -> liveGold == 0
      tracks.sync(
        createStubSimState({
          entities: { skiTracks: pool },
          goldenGlowRemainingSec: 0,
          speedBoostIntensity: 0,
          tickCount: 1,
          elapsedSec: 0.05,
        }),
        0.05,
      );
      expect(tracks.liveGoldIntensity).toBe(0);

      // Speed boost kicks in (with goldenGlowRemainingSec === 0): rapid fade-in over 0.08 s to 0.85
      pool.pushSample(0, 0, -4.8, 0, 1, 0, 1, 0, 0, true);
      tracks.sync(
        createStubSimState({
          entities: { skiTracks: pool },
          goldenGlowRemainingSec: 0,
          speedBoostIntensity: 1.0,
          tickCount: 2,
          elapsedSec: 0.09,
        }),
        0.04,
      );
      expect(tracks.liveGoldIntensity).toBeCloseTo(0.5, 4);

      pool.pushSample(0, 0, -6.0, 0, 1, 0, 1, 0, 0, true);
      tracks.sync(
        createStubSimState({
          entities: { skiTracks: pool },
          goldenGlowRemainingSec: 0,
          speedBoostIntensity: 1.0,
          tickCount: 3,
          elapsedSec: 0.14,
        }),
        0.05,
      );
      expect(tracks.liveGoldIntensity).toBeCloseTo(0.85, 4);
      const dataAttr = tracks.mesh.geometry.getAttribute('aTrackData') as THREE.BufferAttribute;
      expect(dataAttr.getZ((pool.count - 1) * 4)).toBeGreaterThan(0.85);

      // Speed boost ends: smoothly decays back to 0
      let tick = 3;
      let elapsed = 0.14;
      for (let i = 0; i < 30; i++) {
        tick++;
        elapsed += 0.05;
        pool.pushSample(0, 0, -7.2 - i * 1.2, 0, 1, 0, 1, 0, 0, true);
        tracks.sync(
          createStubSimState({
            entities: { skiTracks: pool },
            goldenGlowRemainingSec: 0,
            speedBoostIntensity: 0,
            tickCount: tick,
            elapsedSec: elapsed,
          }),
          0.05,
        );
      }
      expect(tracks.liveGoldIntensity).toBe(0);

      // Paused QA frame with active speedBoostIntensity change reflects boost immediately
      tracks.sync(
        createStubSimState({
          entities: { skiTracks: pool },
          goldenGlowRemainingSec: 0,
          speedBoostIntensity: 0.8,
          tickCount: tick,
          elapsedSec: elapsed,
          paused: true,
        }),
        0,
      );
      expect(tracks.liveGoldIntensity).toBeCloseTo(0.8 * 0.85, 4);
    } finally {
      tracker.disposeAll();
    }
  });

  it('fires CarveSprayVfx tailwind burst on SPEED_PATCH_ENTERED and trailing wisps while boosted with 0 GPU leaks', () => {
    let fakeNowSec = 0;
    const bus = new EventBus<SimEvents>();
    const renderer = new ThreeRenderer(null, bus, undefined, {
      headless: true,
      nowSec: () => fakeNowSec,
    });

    try {
      const calmPose = createStubSkierPose({
        posX: 0,
        posY: 0,
        posZ: -12,
        speed: 18,
        carveAngleRad: 0,
        brakeAmount: 0,
        grounded: true,
      });
      const baseState = createStubSimState({
        currSkier: calmPose,
        prevSkier: calmPose,
        speedBoostIntensity: 0,
        paused: false,
      });
      // Initial sync attaches renderer to worldGeneration before gameplay event fires
      renderer.sync(baseState, 1, 1 / 60, 20, false);
      expect(renderer.carveSprayVfx.instancedMesh.count).toBe(0);

      // Emit SPEED_PATCH_ENTERED -> should populate CarveSprayVfx pool on next sync
      bus.emit('SPEED_PATCH_ENTERED', {
        patchIndex: 0,
        kind: SPEED_PATCH_KIND_OPEN_TRAIL,
        strength: 1.0,
        worldX: 0,
        worldY: 0,
        worldZ: -12,
      });

      renderer.sync({ ...baseState, tickCount: 1, elapsedSec: 1 / 60 }, 1, 1 / 60, 20, false);
      expect(renderer.carveSprayVfx.instancedMesh.count).toBeGreaterThanOrEqual(10);

      // Let initial burst expire, then verify sustained boost emits trailing golden wisps (even with 0 carve)
      for (let i = 0; i < 60; i++) {
        renderer.sync(
          { ...baseState, tickCount: 2 + i, elapsedSec: (2 + i) / 60 },
          1,
          1 / 60,
          20,
          false,
        );
      }
      expect(renderer.carveSprayVfx.instancedMesh.count).toBe(0);

      const boostedState = createStubSimState({
        currSkier: calmPose,
        prevSkier: calmPose,
        speedBoostIntensity: 0.9,
        paused: false,
      });
      for (let i = 0; i < 10; i++) {
        renderer.sync(
          { ...boostedState, tickCount: 70 + i, elapsedSec: (70 + i) / 60 },
          1,
          1 / 60,
          20,
          false,
        );
      }
      expect(renderer.carveSprayVfx.instancedMesh.count).toBeGreaterThan(0);

      fakeNowSec = 30;
      const report = renderer.runLeakCheck(20, true);
      expect(report.totalLeaks).toBe(0);
      expect(report.untrackedSceneObjects).toHaveLength(0);
    } finally {
      renderer.dispose();
    }
  });
});
