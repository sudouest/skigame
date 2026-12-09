import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../../../core/eventBus';
import { SkiSimulation } from '../../../sim/skiSimulation';
import {
  buildSlalomPennantGeometry,
  buildSlalomPoleGeometry,
  createSlalomGateAssets,
  drawSlalomGateAtlas,
  evalSlalomPennantBounds,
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
    createRadialGradient: () => noopGradient,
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

function computeSignedVolume(geometry: THREE.BufferGeometry): number {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const cross = new THREE.Vector3();
  let volume6 = 0;

  for (let i = 0; i < pos.count; i += 3) {
    v0.fromBufferAttribute(pos, i);
    v1.fromBufferAttribute(pos, i + 1);
    v2.fromBufferAttribute(pos, i + 2);
    cross.crossVectors(v1, v2);
    volume6 += v0.dot(cross);
  }
  return volume6 / 6;
}

describe('Storybook Slalom Gate Poles & Instanced Pool Rendering', () => {
  it('defines 6 non-overlapping 1024x1024 atlas tiles and paints finite sun-banner artwork', () => {
    const keys = Object.keys(SLALOM_GATE_ATLAS_TILES) as SlalomGateTileName[];
    expect(keys).toHaveLength(6);
    expect(SLALOM_GATE_ATLAS_SIZE).toBe(1024);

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

  it('evaluates wavy pennant bounds strictly inside (0, 1) with broad root and sharp tip', () => {
    for (let i = 0; i <= 20; i++) {
      const u = i / 20;
      const { topTy, botTy } = evalSlalomPennantBounds(u);
      expect(botTy).toBeGreaterThan(0);
      expect(topTy).toBeLessThan(1);
      expect(topTy).toBeGreaterThan(botTy);
    }

    const rootBounds = evalSlalomPennantBounds(0);
    const tipBounds = evalSlalomPennantBounds(1);
    expect(rootBounds.topTy - rootBounds.botTy).toBeGreaterThan(0.8);
    expect(tipBounds.topTy - tipBounds.botTy).toBeLessThan(0.06);
  });

  it('builds watertight outward-wound wavy pennant and smooth-normal leaned pole geometry', () => {
    const pennant = buildSlalomPennantGeometry();
    const pole = buildSlalomPoleGeometry('TestSlalomPole');

    for (const g of [pennant, pole]) {
      const pos = g.getAttribute('position') as THREE.BufferAttribute;
      const norm = g.getAttribute('normal') as THREE.BufferAttribute;
      const uv = g.getAttribute('uv') as THREE.BufferAttribute;
      expect(pos.count).toBeGreaterThan(0);
      for (let i = 0; i < pos.count; i++) {
        expect(Number.isFinite(pos.getX(i))).toBe(true);
        expect(Number.isFinite(pos.getY(i))).toBe(true);
        expect(Number.isFinite(pos.getZ(i))).toBe(true);
        expect(Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i))).toBeCloseTo(1, 3);
        expect(uv.getX(i)).toBeGreaterThanOrEqual(0);
        expect(uv.getX(i)).toBeLessThanOrEqual(1);
        expect(uv.getY(i)).toBeGreaterThanOrEqual(0);
        expect(uv.getY(i)).toBeLessThanOrEqual(1);
      }
    }

    expect(computeSignedVolume(pennant)).toBeGreaterThan(0);

    pole.computeBoundingBox();
    expect(pole.boundingBox!.min.y).toBeCloseTo(SLALOM_POLE_BASE_Y, 2);
    expect(pole.boundingBox!.max.y).toBeGreaterThan(SLALOM_POLE_TOP_Y + 0.3);
    expect(pole.boundingBox!.max.x).toBeGreaterThan(1.4);
    expect(pole.boundingBox!.min.x).toBeLessThan(-0.35);
    expect(pole.getAttribute('aSmoothNormal')).toBeDefined();

    pennant.dispose();
    pole.dispose();
  });

  it('mounts SlalomPolePool and SlalomPolePool_Outline cleanly inside ThreeRenderer with 0 GPU leaks', () => {
    const sim = new SkiSimulation({ seed: 101, startStageId: 'sunny-blue' });
    const eventBus = new EventBus<SimEventMap>();
    const renderer = new ThreeRenderer(null, eventBus, undefined, { headless: true });

    expect(sim.getState().entities.slalomGates.count).toBeGreaterThan(0);
    renderer.sync(sim.getState(), 1.0, 1 / 60, 50);

    const pool = renderer.scene.getObjectByName('SlalomPolePool') as THREE.InstancedMesh;
    const outlinePool = renderer.scene.getObjectByName('SlalomPolePool_Outline') as THREE.InstancedMesh;
    expect(pool).toBeDefined();
    expect(outlinePool).toBeDefined();
    expect(pool.frustumCulled).toBe(false);
    expect(outlinePool.frustumCulled).toBe(false);
    expect(pool.castShadow).toBe(true);
    expect(outlinePool.castShadow).toBe(false);
    expect(pool.count).toBe(sim.getState().entities.slalomGates.count * 2);
    expect(outlinePool.count).toBe(pool.count);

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
