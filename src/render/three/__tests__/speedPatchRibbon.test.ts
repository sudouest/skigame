import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../../../core/eventBus';
import {
  SPEED_PATCH_KIND_OPEN_TRAIL,
  SPEED_PATCH_SAMPLE_COUNT,
  type SimEvents,
} from '../../../sim/contracts';
import { SpeedPatchPool } from '../../../sim/entityPools';
import { SkiSimulation } from '../../../sim/skiSimulation';
import { createStubSimState } from '../../../test/simTestFixtures';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { ThreeRenderer } from '../renderer';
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
});
