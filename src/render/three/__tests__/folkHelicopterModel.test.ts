import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import {
  buildFolkHelicopterGeometries,
  drawFolkHelicopterAtlas,
  drawFolkMainRotorDisc,
  drawFolkTailRotorDisc,
  FOLK_HELI_ATLAS_SIZE,
  FOLK_HELI_ATLAS_TILES,
  type FolkHeliTileName,
} from '../models/folkHelicopterModel';
import { createSmoothOutlineMaterial } from '../outlineShader';
import { RescueHelicopter } from '../rescueHelicopter';
import { createSharedToonMaterials } from '../toonMaterials';

function createRecordingCanvas2DContext(): CanvasRenderingContext2D {
  const noopGradient = { addColorStop: () => undefined };
  const target: Record<string, unknown> = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineJoin: 'round',
    lineCap: 'round',
    createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => {
      for (const n of [x0, y0, x1, y1]) {
        expect(Number.isFinite(n)).toBe(true);
      }
      return noopGradient;
    },
    createRadialGradient: (
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) => {
      for (const n of [x0, y0, r0, x1, y1, r1]) {
        expect(Number.isFinite(n)).toBe(true);
      }
      return noopGradient;
    },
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

describe('Folk-Art Rescue Helicopter Model', () => {
  it('paints helicopter atlas and swirling rotor wash textures cleanly inside tile bounds', () => {
    const tileNames = Object.keys(FOLK_HELI_ATLAS_TILES) as FolkHeliTileName[];
    expect(tileNames.length).toBeGreaterThanOrEqual(10);
    for (const key of tileNames) {
      const t = FOLK_HELI_ATLAS_TILES[key];
      expect(t.px).toBeGreaterThanOrEqual(0);
      expect(t.py).toBeGreaterThanOrEqual(0);
      expect(t.px + t.pw).toBeLessThanOrEqual(FOLK_HELI_ATLAS_SIZE);
      expect(t.py + t.ph).toBeLessThanOrEqual(FOLK_HELI_ATLAS_SIZE);
    }

    expect(() => drawFolkHelicopterAtlas(createRecordingCanvas2DContext())).not.toThrow();
    expect(() => drawFolkMainRotorDisc(createRecordingCanvas2DContext())).not.toThrow();
    expect(() => drawFolkTailRotorDisc(createRecordingCanvas2DContext())).not.toThrow();
  });

  it('builds valid outward-wound fuselage, main rotor, and tail rotor geometries with unit normals & UVs', () => {
    const { fuselageGeo, mainBladesGeo, tailBladesGeo } = buildFolkHelicopterGeometries();

    for (const geo of [fuselageGeo, mainBladesGeo, tailBladesGeo]) {
      const pos = geo.getAttribute('position');
      const norm = geo.getAttribute('normal');
      const smooth = geo.getAttribute('aSmoothNormal');
      const uv = geo.getAttribute('uv');
      expect(pos).toBeDefined();
      expect(norm).toBeDefined();
      expect(smooth).toBeDefined();
      expect(uv).toBeDefined();
      expect(pos!.count).toBeGreaterThan(20);
      expect(uv!.count).toBe(pos!.count);

      for (let i = 0; i < pos!.count; i++) {
        expect(Number.isFinite(pos!.getX(i))).toBe(true);
        expect(Number.isFinite(pos!.getY(i))).toBe(true);
        expect(Number.isFinite(pos!.getZ(i))).toBe(true);
        const len = Math.hypot(norm!.getX(i), norm!.getY(i), norm!.getZ(i));
        expect(len).toBeCloseTo(1, 2);
        const u = uv!.getX(i);
        const v = uv!.getY(i);
        expect(u).toBeGreaterThanOrEqual(0);
        expect(u).toBeLessThanOrEqual(1);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }

      geo.computeBoundingBox();
      const box = geo.boundingBox!;
      expect(Number.isFinite(box.min.x)).toBe(true);
      expect(Number.isFinite(box.max.z)).toBe(true);
    }

    // Fuselage nose (-Z) to tail fin (+Z) span & main rotor diameter sanity checks
    fuselageGeo.computeBoundingBox();
    expect(fuselageGeo.boundingBox!.min.z).toBeLessThan(-1.8);
    expect(fuselageGeo.boundingBox!.max.z).toBeGreaterThan(4.0);
    expect(fuselageGeo.boundingBox!.min.y).toBeLessThan(-0.75);

    mainBladesGeo.computeBoundingBox();
    expect(mainBladesGeo.boundingBox!.max.x - mainBladesGeo.boundingBox!.min.x).toBeGreaterThan(5.0);

    fuselageGeo.dispose();
    mainBladesGeo.dispose();
    tailBladesGeo.dispose();
  });

  it('mounts textured fuselage, main & tail swirling blur discs in RescueHelicopter with 0 GPU leaks', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const materials = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const heli = new RescueHelicopter(gfx, materials, outlineMat);

    const fuselage = heli.rootGroup.getObjectByName('RescueHeliFuselage') as THREE.Mesh;
    const mainDisc = heli.rootGroup.getObjectByName('RescueHeliRotorBlurDisc') as THREE.Mesh;
    const tailDisc = heli.rootGroup.getObjectByName('RescueHeliTailBlurDisc') as THREE.Mesh;

    expect(fuselage).toBeDefined();
    expect((fuselage.material as THREE.MeshToonMaterial).map).toBeDefined();
    expect(fuselage.castShadow).toBe(true);
    expect(mainDisc).toBeDefined();
    expect(mainDisc.castShadow).toBe(false);
    expect((mainDisc.material as THREE.MeshBasicMaterial).transparent).toBe(true);
    expect(tailDisc).toBeDefined();
    expect(tailDisc.castShadow).toBe(false);

    const scene = new THREE.Scene();
    scene.add(heli.rootGroup, heli.fxMesh);
    expect(tracker.checkLeaks(0, true, scene).totalLeaks).toBe(0);

    heli.dispose();
    tracker.disposeAll();
    const stats = tracker.getStats();
    expect(stats.activeObjects).toBe(0);
    expect(stats.activeGeometries + stats.cachedGeometries).toBe(0);
    expect(stats.activeMaterials + stats.cachedMaterials).toBe(0);
    expect(stats.activeTextures + stats.cachedTextures).toBe(0);
  });
});
