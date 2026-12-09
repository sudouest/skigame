import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../../../core/eventBus';
import { SkiSimulation } from '../../../sim/skiSimulation';
import {
  buildSlalomPennantGeometry,
  buildSlalomPoleGeometry,
  createSlalomGateAssets,
  drawSlalomGateAtlas,
  SLALOM_GATE_ATLAS_SIZE,
  SLALOM_GATE_ATLAS_TILES,
  SLALOM_POLE_BASE_Y,
  SLALOM_POLE_TOP_Y,
  type SlalomGateTileName,
} from '../models/slalomGateModel';
import { createSharedToonMaterials } from '../toonMaterials';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { ThreeRenderer } from '../renderer';
import type { SimEventMap } from '../../../sim/contracts';

function createRecordingCanvas2DContext(): CanvasRenderingContext2D {
  const noopGradient = { addColorStop: () => undefined };
  const target: Record<string, unknown> = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineJoin: 'round',
    lineCap: 'round',
    createLinearGradient: () => noopGradient,
  };
  return new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return obj[prop as string];
      return (...args: unknown[]) => {
        for (const arg of args) {
          if (typeof arg === 'number') {
            expect(Number.isFinite(arg)).toBe(true);
          }
        }
        return undefined;
      };
    },
  }) as unknown as CanvasRenderingContext2D;
}

describe('Storybook Slalom Gate Poles & Instanced Pool Rendering', () => {
  it('defines non-overlapping 512x512 atlas tiles and paints finite folk-art flags', () => {
    const keys = Object.keys(SLALOM_GATE_ATLAS_TILES) as SlalomGateTileName[];
    expect(keys).toHaveLength(4);
    for (let i = 0; i < keys.length; i++) {
      const a = SLALOM_GATE_ATLAS_TILES[keys[i]!];
      expect(a.px + a.pw).toBeLessThanOrEqual(SLALOM_GATE_ATLAS_SIZE);
      expect(a.py + a.ph).toBeLessThanOrEqual(SLALOM_GATE_ATLAS_SIZE);
      for (let j = i + 1; j < keys.length; j++) {
        const b = SLALOM_GATE_ATLAS_TILES[keys[j]!];
        const overlapX = a.px < b.px + b.pw && a.px + a.pw > b.px;
        const overlapY = a.py < b.py + b.ph && a.py + a.ph > b.py;
        expect(overlapX && overlapY).toBe(false);
      }
    }
    expect(() => drawSlalomGateAtlas(createRecordingCanvas2DContext())).not.toThrow();
  });

  it('builds finite smooth-normal grounded pole geometries with inward pennants', () => {
    const pennant = buildSlalomPennantGeometry();
    const redPole = buildSlalomPoleGeometry('redFlag', 'TestRedPole');
    const bluePole = buildSlalomPoleGeometry('blueFlag', 'TestBluePole');

    for (const g of [pennant, redPole, bluePole]) {
      const pos = g.getAttribute('position') as THREE.BufferAttribute;
      const norm = g.getAttribute('normal') as THREE.BufferAttribute;
      expect(pos.count).toBeGreaterThan(0);
      for (let i = 0; i < pos.count; i++) {
        expect(Number.isFinite(pos.getX(i))).toBe(true);
        expect(Number.isFinite(pos.getY(i))).toBe(true);
        expect(Number.isFinite(pos.getZ(i))).toBe(true);
        expect(Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i))).toBeCloseTo(1, 3);
      }
    }

    redPole.computeBoundingBox();
    expect(redPole.boundingBox!.min.y).toBeCloseTo(SLALOM_POLE_BASE_Y, 2);
    expect(redPole.boundingBox!.max.y).toBeGreaterThanOrEqual(SLALOM_POLE_TOP_Y);
    expect(redPole.boundingBox!.max.x).toBeGreaterThan(1.0);
    expect(redPole.getAttribute('aSmoothNormal')).toBeDefined();

    pennant.dispose();
    redPole.dispose();
    bluePole.dispose();
  });

  it('mounts red and blue SlalomPolePool instances cleanly inside ThreeRenderer with 0 GPU leaks', () => {
    const sim = new SkiSimulation({ seed: 101, startStageId: 'sunny-blue' });
    const eventBus = new EventBus<SimEventMap>();
    const renderer = new ThreeRenderer(null, eventBus, undefined, { headless: true });

    expect(sim.getState().entities.slalomGates.count).toBeGreaterThan(0);
    renderer.sync(sim.getState(), 1.0, 1 / 60, 50);

    const redPool = renderer.scene.getObjectByName('SlalomPolePool_red') as THREE.InstancedMesh;
    const bluePool = renderer.scene.getObjectByName('SlalomPolePool_blue') as THREE.InstancedMesh;
    expect(redPool).toBeDefined();
    expect(bluePool).toBeDefined();
    expect(redPool.frustumCulled).toBe(false);
    expect(bluePool.frustumCulled).toBe(false);
    expect(redPool.count + bluePool.count).toBe(sim.getState().entities.slalomGates.count * 2);

    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    createSlalomGateAssets(gfx, shared);
    tracker.markAllForContextRestore();
    tracker.disposeAll();

    expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);
    renderer.dispose();
    const stats = renderer.getGraphicsTracker().getStats();
    expect(stats.activeObjects + stats.cachedObjects).toBe(0);
    expect(stats.activeGeometries + stats.cachedGeometries).toBe(0);
    expect(stats.activeMaterials + stats.cachedMaterials).toBe(0);
    expect(stats.activeTextures + stats.cachedTextures).toBe(0);
    sim.dispose();
  });
});
