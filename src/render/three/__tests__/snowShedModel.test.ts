import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import type { AtlasTileRect } from '../models/proceduralModelUtils';
import {
  buildSnowBridgeGeometry,
  createSnowBridgeAssets,
  drawSnowBridgeAtlas,
  SNOW_BRIDGE_ABUTMENT_MOUND_LENGTH_M,
  SNOW_BRIDGE_ATLAS_TILES,
  SNOW_BRIDGE_BASE_DIMS,
  SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
  SNOW_BRIDGE_WING_SKIRT_DROP_M,
  SNOW_BRIDGE_WING_SKIRT_HALF_WIDTH_M,
} from '../models/snowBridgeModel';
import {
  buildSnowShedGeometries,
  computeColonnadePostZOffsets,
  createOverhangModelGroup,
  createSnowShedAssets,
  drawSnowShedAtlas,
  evaluateGlacialIceArchCeilingY,
  evaluateTimberSnowShedCeilingY,
  GLACIAL_ICE_ARCH_DEF_ID,
  GLACIAL_ICE_ARCH_DIMS,
  GLACIAL_ICE_ARCH_MIN_CLEARANCE_HEIGHT_M,
  OVERHANG_MODEL_DIMS,
  OVERHANG_OPEN_SIDE_BOTH,
  OVERHANG_OPEN_SIDE_POS_X,
  SNOW_SHED_ATLAS_SIZE,
  SNOW_SHED_ATLAS_TILES,
  SNOW_SHED_MIN_ROOF_THICKNESS_M,
  type SnowShedTileName,
  TIMBER_SNOW_SHED_DEF_ID,
  TIMBER_SNOW_SHED_DIMS,
  TIMBER_SNOW_SHED_MIN_CLEARANCE_HEIGHT_M,
  TIMBER_SNOW_SHED_POST_Z_OFFSETS,
} from '../models/snowShedModel';
import { createSmoothOutlineMaterial } from '../outlineShader';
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

function assertValidNonIndexedMeshGeometry(
  geo: THREE.BufferGeometry,
  mode: 'textured' | 'colored',
  requireSmoothNormals: boolean,
): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
  expect(pos).toBeDefined();
  expect(norm).toBeDefined();
  expect(pos.count).toBeGreaterThan(0);
  expect(norm.count).toBe(pos.count);
  expect(geo.getIndex()).toBeNull();
  expect(pos.count % 3).toBe(0);

  const uv = mode === 'textured' ? (geo.getAttribute('uv') as THREE.BufferAttribute) : null;
  const color = mode === 'colored' ? (geo.getAttribute('color') as THREE.BufferAttribute) : null;
  if (mode === 'textured') {
    expect(uv).toBeDefined();
    expect(uv!.count).toBe(pos.count);
  } else {
    expect(color).toBeDefined();
    expect(color!.count).toBe(pos.count);
  }

  for (let i = 0; i < pos.count; i++) {
    expect(Number.isFinite(pos.getX(i))).toBe(true);
    expect(Number.isFinite(pos.getY(i))).toBe(true);
    expect(Number.isFinite(pos.getZ(i))).toBe(true);
    const nLen = Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i));
    expect(nLen).toBeCloseTo(1, 3);
    if (uv) {
      expect(uv.getX(i)).toBeGreaterThanOrEqual(0);
      expect(uv.getX(i)).toBeLessThanOrEqual(1);
      expect(uv.getY(i)).toBeGreaterThanOrEqual(0);
      expect(uv.getY(i)).toBeLessThanOrEqual(1);
    }
    if (color) {
      expect(color.getX(i)).toBeGreaterThanOrEqual(0);
      expect(color.getY(i)).toBeGreaterThanOrEqual(0);
      expect(color.getZ(i)).toBeGreaterThanOrEqual(0);
    }
  }

  if (requireSmoothNormals) {
    const smooth = geo.getAttribute('aSmoothNormal') as THREE.BufferAttribute;
    expect(smooth).toBeDefined();
    expect(smooth.count).toBe(pos.count);
    for (let i = 0; i < smooth.count; i++) {
      const sLen = Math.hypot(smooth.getX(i), smooth.getY(i), smooth.getZ(i));
      expect(sLen).toBeCloseTo(1, 2);
    }
  }

  // Every triangle must have non-zero area and outward CCW winding aligned with its vertex normal
  for (let i = 0; i < pos.count; i += 3) {
    const ax = pos.getX(i);
    const ay = pos.getY(i);
    const az = pos.getZ(i);
    const e1x = pos.getX(i + 1) - ax;
    const e1y = pos.getY(i + 1) - ay;
    const e1z = pos.getZ(i + 1) - az;
    const e2x = pos.getX(i + 2) - ax;
    const e2y = pos.getY(i + 2) - ay;
    const e2z = pos.getZ(i + 2) - az;
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const area2 = Math.hypot(cx, cy, cz);
    expect(area2).toBeGreaterThan(1e-7);
    const dot = (cx * norm.getX(i) + cy * norm.getY(i) + cz * norm.getZ(i)) / area2;
    expect(dot).toBeGreaterThan(0.99);
  }
}

function isUvInsideTile(u: number, v: number, tile: AtlasTileRect, eps = 1e-4): boolean {
  return u >= tile.u0 - eps && u <= tile.u1 + eps && v >= tile.v0 - eps && v <= tile.v1 + eps;
}

/**
 * Intersects a vertical column `(x, z)` against every non-indexed triangle of `geo` and returns
 * all hit `y` elevations, verifying true 3D surface clearance & slab thickness (not just endpoints).
 */
function sampleVerticalSurfaceHitsY(geo: THREE.BufferGeometry, x: number, z: number): number[] {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const hits: number[] = [];
  for (let i = 0; i < pos.count; i += 3) {
    const ax = pos.getX(i);
    const ay = pos.getY(i);
    const az = pos.getZ(i);
    const bx = pos.getX(i + 1);
    const by = pos.getY(i + 1);
    const bz = pos.getZ(i + 1);
    const cx = pos.getX(i + 2);
    const cy = pos.getY(i + 2);
    const cz = pos.getZ(i + 2);

    const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(det) < 1e-8) continue;
    const l1 = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / det;
    const l2 = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / det;
    const l3 = 1 - l1 - l2;
    if (l1 >= -1e-5 && l2 >= -1e-5 && l3 >= -1e-5) {
      hits.push(l1 * ay + l2 * by + l3 * cy);
    }
  }
  return hits;
}

/**
 * Tests whether any triangle in non-indexed `geo` intersects the horizontal plane `y = yPlane`
 * at a point inside `[xMin, xMax] x [zMin, zMax]`. Catches tall single-span walls/posts whose
 * vertices lie strictly above and below `yPlane`.
 */
function hasSurfaceAtHeightInBox(
  geo: THREE.BufferGeometry,
  xMin: number,
  xMax: number,
  zMin: number,
  zMax: number,
  yPlane: number,
): boolean {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i += 3) {
    const ax = pos.getX(i), ay = pos.getY(i), az = pos.getZ(i);
    const bx = pos.getX(i + 1), by = pos.getY(i + 1), bz = pos.getZ(i + 1);
    const cx = pos.getX(i + 2), cy = pos.getY(i + 2), cz = pos.getZ(i + 2);
    const minY = Math.min(ay, by, cy);
    const maxY = Math.max(ay, by, cy);
    if (yPlane < minY - 1e-5 || yPlane > maxY + 1e-5) continue;

    // Collect edge crossings with y = yPlane and test segment midpoint/endpoints against box
    const edges: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
      [ax, ay, az, bx, by, bz],
      [bx, by, bz, cx, cy, cz],
      [cx, cy, cz, ax, ay, az],
    ];
    let hitX0 = 0, hitZ0 = 0, hitCount = 0;
    for (let e = 0; e < 3; e++) {
      const [x0, y0, z0, x1, y1, z1] = edges[e]!;
      const dy = y1 - y0;
      if (Math.abs(dy) < 1e-7) continue;
      const t = (yPlane - y0) / dy;
      if (t >= -1e-5 && t <= 1 + 1e-5) {
        const px = x0 + t * (x1 - x0);
        const pz = z0 + t * (z1 - z0);
        if (px >= xMin && px <= xMax && pz >= zMin && pz <= zMax) return true;
        if (hitCount === 0) {
          hitX0 = px;
          hitZ0 = pz;
        } else {
          // Check segment [hit0, p] intersection with [xMin, xMax] x [zMin, zMax] (Liang-Barsky)
          const dx = px - hitX0;
          const dz = pz - hitZ0;
          let t0 = 0, t1 = 1;
          const clip = (p: number, q: number): boolean => {
            if (Math.abs(p) < 1e-9) return q >= 0;
            const r = q / p;
            if (p < 0) {
              if (r > t1) return false;
              if (r > t0) t0 = r;
            } else {
              if (r < t0) return false;
              if (r < t1) t1 = r;
            }
            return true;
          };
          if (
            clip(-dx, hitX0 - xMin) &&
            clip(dx, xMax - hitX0) &&
            clip(-dz, hitZ0 - zMin) &&
            clip(dz, zMax - hitZ0)
          ) {
            return true;
          }
        }
        hitCount++;
      }
    }
  }
  return false;
}

describe('Upgraded Snow Bridge & Snow-Shed / Glacial Ice Arch 3D Models', () => {
  it('defines non-overlapping SnowShed atlas tiles inside 1024x1024 and paints finite Canvas2D artwork', () => {
    const keys = Object.keys(SNOW_SHED_ATLAS_TILES) as SnowShedTileName[];
    expect(keys).toHaveLength(11);

    for (let i = 0; i < keys.length; i++) {
      const a = SNOW_SHED_ATLAS_TILES[keys[i]!];
      expect(a.px).toBeGreaterThanOrEqual(0);
      expect(a.py).toBeGreaterThanOrEqual(0);
      expect(a.px + a.pw).toBeLessThanOrEqual(SNOW_SHED_ATLAS_SIZE);
      expect(a.py + a.ph).toBeLessThanOrEqual(SNOW_SHED_ATLAS_SIZE);
      expect(a.u1).toBeGreaterThan(a.u0);
      expect(a.v1).toBeGreaterThan(a.v0);

      for (let j = i + 1; j < keys.length; j++) {
        const b = SNOW_SHED_ATLAS_TILES[keys[j]!];
        const overlapPx =
          a.px < b.px + b.pw && a.px + a.pw > b.px && a.py < b.py + b.ph && a.py + a.ph > b.py;
        expect(overlapPx, `tiles ${keys[i]} and ${keys[j]} must not overlap`).toBe(false);
        const overlapUv = a.u0 < b.u1 && b.u0 < a.u1 && a.v0 < b.v1 && b.v0 < a.v1;
        expect(overlapUv, `UVs ${keys[i]} and ${keys[j]} must not overlap`).toBe(false);
      }
    }

    const ctx = createRecordingCanvas2DContext();
    expect(() => drawSnowShedAtlas(ctx)).not.toThrow();
    expect(() => drawSnowBridgeAtlas(ctx)).not.toThrow();
  });

  it('merges ±4.8 m / -5.5 m frosted-granite wing skirts and 3.5 m snow-drift abutment mounds into snowBridgeModel with zero extra draw calls', () => {
    expect(SNOW_BRIDGE_WING_SKIRT_HALF_WIDTH_M).toBe(4.8);
    expect(SNOW_BRIDGE_WING_SKIRT_DROP_M).toBe(5.5);
    expect(SNOW_BRIDGE_ABUTMENT_MOUND_LENGTH_M).toBe(3.5);
    expect(SNOW_BRIDGE_GUARDRAIL_HEIGHT_M).toBeGreaterThanOrEqual(0.55);

    const bodyGeo = buildSnowBridgeGeometry();
    assertValidNonIndexedMeshGeometry(bodyGeo, 'textured', true);
    bodyGeo.computeBoundingBox();
    const box = bodyGeo.boundingBox!;

    // Lateral wing skirt bounds reach exact ±4.8 m symmetrically
    expect(box.min.x).toBeCloseTo(-SNOW_BRIDGE_WING_SKIRT_HALF_WIDTH_M, 2);
    expect(box.max.x).toBeCloseTo(SNOW_BRIDGE_WING_SKIRT_HALF_WIDTH_M, 2);
    expect(box.min.y).toBeLessThanOrEqual(-SNOW_BRIDGE_WING_SKIRT_DROP_M);

    const pos = bodyGeo.getAttribute('position') as THREE.BufferAttribute;
    const uv = bodyGeo.getAttribute('uv') as THREE.BufferAttribute;
    const hw = SNOW_BRIDGE_BASE_DIMS.width * 0.5;
    const hl = SNOW_BRIDGE_BASE_DIMS.length * 0.5;

    // Verify granite wing skirts exist on all 4 abutment corners extending to ±4.8 m and <= -5.5 m
    for (const dir of [-1, 1] as const) {
      for (const side of [-1, 1] as const) {
        let maxAbsSkirtX = 0;
        let minSkirtY = Infinity;
        let minMoundZ = Infinity;
        let maxMoundZ = -Infinity;

        for (let i = 0; i < pos.count; i++) {
          const x = pos.getX(i);
          const y = pos.getY(i);
          const z = pos.getZ(i);
          const u = uv.getX(i);
          const v = uv.getY(i);

          if (Math.sign(x) !== side || Math.sign(z) !== dir) continue;
          const absX = Math.abs(x);
          const absZ = Math.abs(z);

          if (
            absX >= hw + 0.5 &&
            absZ >= hl - 5.0 &&
            absZ <= hl + 0.7 &&
            isUvInsideTile(u, v, SNOW_BRIDGE_ATLAS_TILES.stone)
          ) {
            if (absX > maxAbsSkirtX) maxAbsSkirtX = absX;
            if (y < minSkirtY) minSkirtY = y;
          }

          if (
            absX >= hw + 0.45 &&
            absZ >= hl - 2.0 &&
            y > -0.6 &&
            y <= 0.5 &&
            isUvInsideTile(u, v, SNOW_BRIDGE_ATLAS_TILES.snowDeck)
          ) {
            if (absZ < minMoundZ) minMoundZ = absZ;
            if (absZ > maxMoundZ) maxMoundZ = absZ;
          }
        }

        expect(maxAbsSkirtX).toBeCloseTo(SNOW_BRIDGE_WING_SKIRT_HALF_WIDTH_M, 2);
        expect(minSkirtY).toBeLessThanOrEqual(-SNOW_BRIDGE_WING_SKIRT_DROP_M);
        expect(maxMoundZ - minMoundZ).toBeCloseTo(SNOW_BRIDGE_ABUTMENT_MOUND_LENGTH_M, 1);
      }
    }

    // Riding lane inside |x| <= hw - 0.3 stays strictly clear above y = 0 and has exact y = 0 deck surface
    for (let i = 0; i < pos.count; i++) {
      const absX = Math.abs(pos.getX(i));
      const y = pos.getY(i);
      if (absX <= hw - 0.3) {
        expect(y).toBeLessThanOrEqual(0.01);
      }
    }
    for (const zSample of [-14, -6, 0, 6, 14]) {
      const hits = sampleVerticalSurfaceHitsY(bodyGeo, 0, zSample);
      expect(hits.length).toBeGreaterThan(0);
      expect(Math.max(...hits)).toBeCloseTo(0, 4);
    }

    bodyGeo.dispose();
  });

  it('builds timber_snow_shed with >= 5.8 m clearance, >= 0.85 m sloped snow roof, solid uphill wall, 6 m colonnade posts, and emissive sconces', () => {
    expect(TIMBER_SNOW_SHED_DIMS.defId).toBe(TIMBER_SNOW_SHED_DEF_ID);
    expect(TIMBER_SNOW_SHED_DIMS.clearanceHeight).toBeGreaterThanOrEqual(
      TIMBER_SNOW_SHED_MIN_CLEARANCE_HEIGHT_M,
    );
    expect(TIMBER_SNOW_SHED_DIMS.roofThickness).toBeGreaterThanOrEqual(
      SNOW_SHED_MIN_ROOF_THICKNESS_M,
    );
    expect(TIMBER_SNOW_SHED_DIMS.postSpacing).toBe(6.0);
    expect(TIMBER_SNOW_SHED_DIMS.openSideMask).toBe(OVERHANG_OPEN_SIDE_POS_X);
    expect(TIMBER_SNOW_SHED_POST_Z_OFFSETS).toEqual([-15, -9, -3, 3, 9, 15]);
    expect(computeColonnadePostZOffsets(12, 6)).toEqual([-12, -6, 0, 6, 12]);

    const { bodyGeo, glowGeo } = buildSnowShedGeometries(TIMBER_SNOW_SHED_DEF_ID);
    assertValidNonIndexedMeshGeometry(bodyGeo, 'textured', true);
    assertValidNonIndexedMeshGeometry(glowGeo, 'colored', false);

    bodyGeo.computeBoundingBox();
    const box = bodyGeo.boundingBox!;
    expect(box.min.y).toBeCloseTo(-TIMBER_SNOW_SHED_DIMS.foundationDepth, 2);

    const gPos = glowGeo.getAttribute('position') as THREE.BufferAttribute;
    const gCol = glowGeo.getAttribute('color') as THREE.BufferAttribute;

    // 1. True 3D surface clearance (>= 5.8 m) and roof slab thickness (>= 0.85 m) across travel corridor
    for (const xSample of [-5.5, -2.5, 0, 2.5, 5.5]) {
      const expectedCeiling = evaluateTimberSnowShedCeilingY(xSample);
      for (const zSample of [-12, -6, 0, 6, 12]) {
        const hits = sampleVerticalSurfaceHitsY(bodyGeo, xSample, zSample);
        expect(hits.length, `roof hits at (${xSample}, ${zSample})`).toBeGreaterThanOrEqual(2);
        const soffitY = Math.min(...hits);
        const topY = Math.max(...hits);
        expect(soffitY).toBeGreaterThanOrEqual(TIMBER_SNOW_SHED_MIN_CLEARANCE_HEIGHT_M);
        expect(soffitY).toBeGreaterThanOrEqual(expectedCeiling - 0.05);
        expect(soffitY).toBeLessThanOrEqual(expectedCeiling + 0.2);
        expect(topY - soffitY).toBeGreaterThanOrEqual(TIMBER_SNOW_SHED_DIMS.roofThickness);
      }
    }
    // Also verify valley-side colonnade ceiling line (+6.8 m) meets >= 5.8 m clearance & >= 0.85 m slab thickness
    const valleyHits = sampleVerticalSurfaceHitsY(bodyGeo, 6.8, 0);
    expect(valleyHits.length).toBeGreaterThanOrEqual(2);
    expect(Math.min(...valleyHits)).toBeGreaterThanOrEqual(TIMBER_SNOW_SHED_MIN_CLEARANCE_HEIGHT_M);
    expect(Math.max(...valleyHits) - Math.min(...valleyHits)).toBeGreaterThanOrEqual(
      SNOW_SHED_MIN_ROOF_THICKNESS_M,
    );

    // 2. Open valley-side colonnade: posts intersect y = 2.5 m at exact 6 m stations, bays are open at midpoints
    for (const postZ of TIMBER_SNOW_SHED_POST_Z_OFFSETS) {
      expect(
        hasSurfaceAtHeightInBox(
          bodyGeo,
          TIMBER_SNOW_SHED_DIMS.halfWidth - 0.5,
          TIMBER_SNOW_SHED_DIMS.halfWidth + 0.5,
          postZ - 0.5,
          postZ + 0.5,
          2.5,
        ),
        `post surface at z=${postZ}`,
      ).toBe(true);

      let lanternVerts = 0;
      for (let i = 0; i < gPos.count; i++) {
        if (Math.abs(gPos.getZ(i) - postZ) <= 0.5 && gPos.getX(i) > 6.0) {
          lanternVerts++;
          // Warm golden lantern color
          expect(gCol.getX(i)).toBeGreaterThan(0.9);
          expect(gCol.getY(i)).toBeGreaterThan(0.5);
        }
      }
      expect(lanternVerts, `emissive lantern sconce at z=${postZ}`).toBeGreaterThan(0);
    }

    for (const midBayZ of [-12, -6, 0, 6, 12]) {
      expect(
        hasSurfaceAtHeightInBox(bodyGeo, 6.0, 9.0, midBayZ - 1.5, midBayZ + 1.5, 2.5),
        `open valley colonnade bay at z=${midBayZ}`,
      ).toBe(false);
    }

    // 3. Solid uphill stone retaining wall spans full length continuously on -X side at y = 2.5 m
    for (const zSample of [-14, -12, -6, 0, 6, 12, 14]) {
      expect(
        hasSurfaceAtHeightInBox(
          bodyGeo,
          -TIMBER_SNOW_SHED_DIMS.halfWidth - 0.6,
          -TIMBER_SNOW_SHED_DIMS.halfWidth + 0.6,
          zSample - 0.5,
          zSample + 0.5,
          2.5,
        ),
        `continuous uphill stone wall at z=${zSample}`,
      ).toBe(true);
    }

    bodyGeo.dispose();
    glowGeo.dispose();

    // Clamping parity: under-minimum custom clearance/thickness clamps identically in evaluator & geometry
    const clampedTimberDims = {
      ...TIMBER_SNOW_SHED_DIMS,
      clearanceHeight: 4.0,
      roofThickness: 0.35,
    };
    expect(evaluateTimberSnowShedCeilingY(clampedTimberDims.halfWidth, clampedTimberDims)).toBeCloseTo(
      TIMBER_SNOW_SHED_MIN_CLEARANCE_HEIGHT_M,
      5,
    );
    const clampedTimber = buildSnowShedGeometries(TIMBER_SNOW_SHED_DEF_ID, clampedTimberDims);
    const clampedTimberHits = sampleVerticalSurfaceHitsY(clampedTimber.bodyGeo, 0, 0);
    expect(Math.min(...clampedTimberHits)).toBeGreaterThanOrEqual(
      evaluateTimberSnowShedCeilingY(0, clampedTimberDims) - 0.05,
    );
    expect(Math.max(...clampedTimberHits) - Math.min(...clampedTimberHits)).toBeGreaterThanOrEqual(
      SNOW_SHED_MIN_ROOF_THICKNESS_M,
    );
    clampedTimber.bodyGeo.dispose();
    clampedTimber.glowGeo.dispose();
  });

  it('builds glacial_ice_arch with >= 6.5 m apex clearance, >= 0.85 m crown thickness, 15-20 m span, and openSideMask = 3', () => {
    expect(GLACIAL_ICE_ARCH_DIMS.defId).toBe(GLACIAL_ICE_ARCH_DEF_ID);
    expect(GLACIAL_ICE_ARCH_DIMS.clearanceHeight).toBeGreaterThanOrEqual(
      GLACIAL_ICE_ARCH_MIN_CLEARANCE_HEIGHT_M,
    );
    expect(GLACIAL_ICE_ARCH_DIMS.roofThickness).toBeGreaterThanOrEqual(
      SNOW_SHED_MIN_ROOF_THICKNESS_M,
    );
    expect(GLACIAL_ICE_ARCH_DIMS.openSideMask).toBe(OVERHANG_OPEN_SIDE_BOTH);
    const span = GLACIAL_ICE_ARCH_DIMS.halfWidth * 2;
    const length = GLACIAL_ICE_ARCH_DIMS.halfLength * 2;
    expect(span).toBeGreaterThanOrEqual(15);
    expect(span).toBeLessThanOrEqual(20);
    expect(length).toBeGreaterThanOrEqual(15);
    expect(length).toBeLessThanOrEqual(20);
    expect(evaluateGlacialIceArchCeilingY(0)).toBeCloseTo(
      GLACIAL_ICE_ARCH_DIMS.clearanceHeight,
      5,
    );
    expect(OVERHANG_MODEL_DIMS.glacial_ice_arch).toBe(GLACIAL_ICE_ARCH_DIMS);

    const { bodyGeo, glowGeo } = buildSnowShedGeometries(GLACIAL_ICE_ARCH_DEF_ID);
    assertValidNonIndexedMeshGeometry(bodyGeo, 'textured', true);
    assertValidNonIndexedMeshGeometry(glowGeo, 'colored', false);

    bodyGeo.computeBoundingBox();
    const box = bodyGeo.boundingBox!;
    expect(box.min.y).toBeCloseTo(-GLACIAL_ICE_ARCH_DIMS.foundationDepth, 2);

    const gPos = glowGeo.getAttribute('position') as THREE.BufferAttribute;

    // 1. True 3D vault surface apex clearance (>= 6.5 m), evaluator parity, and crown thickness (>= 0.85 m)
    for (const zSample of [-7.5, -3.5, 0, 3.5, 7.5]) {
      const apexHits = sampleVerticalSurfaceHitsY(bodyGeo, 0, zSample);
      expect(apexHits.length, `apex vault hits at z=${zSample}`).toBeGreaterThanOrEqual(2);
      const soffitY = Math.min(...apexHits);
      const crownY = Math.max(...apexHits);
      expect(soffitY).toBeGreaterThanOrEqual(GLACIAL_ICE_ARCH_MIN_CLEARANCE_HEIGHT_M);
      expect(soffitY).toBeCloseTo(GLACIAL_ICE_ARCH_DIMS.clearanceHeight, 1);
      expect(crownY - soffitY).toBeGreaterThanOrEqual(GLACIAL_ICE_ARCH_DIMS.roofThickness);
    }
    for (const xSample of [-5.0, -3.0, 0, 3.0, 5.0]) {
      const hits = sampleVerticalSurfaceHitsY(bodyGeo, xSample, 0);
      expect(hits.length, `vault profile hits at x=${xSample}`).toBeGreaterThanOrEqual(2);
      const soffitY = Math.min(...hits);
      expect(soffitY).toBeCloseTo(evaluateGlacialIceArchCeilingY(xSample), 0);
      expect(Math.max(...hits) - soffitY).toBeGreaterThanOrEqual(SNOW_SHED_MIN_ROOF_THICKNESS_M);
    }
    for (let i = 0; i < gPos.count; i++) {
      if (Math.abs(gPos.getX(i)) <= 2.2) {
        expect(gPos.getY(i)).toBeGreaterThanOrEqual(GLACIAL_ICE_ARCH_MIN_CLEARANCE_HEIGHT_M);
      }
    }

    // 2. Open side bays on BOTH -X and +X (openSideMask = 3) with grounded corner piers at y = 1.5 m
    for (const side of [-1, 1] as const) {
      const xMin = side < 0 ? -10.5 : 7.0;
      const xMax = side < 0 ? -7.0 : 10.5;
      expect(
        hasSurfaceAtHeightInBox(bodyGeo, xMin, xMax, -4.0, 4.0, 1.5),
        `open side bay on side=${side}`,
      ).toBe(false);
      expect(
        hasSurfaceAtHeightInBox(bodyGeo, xMin, xMax, 5.5, 8.8, 1.5),
        `front corner buttress on side=${side}`,
      ).toBe(true);
      expect(
        hasSurfaceAtHeightInBox(bodyGeo, xMin, xMax, -8.8, -5.5, 1.5),
        `back corner buttress on side=${side}`,
      ).toBe(true);
    }

    bodyGeo.dispose();
    glowGeo.dispose();

    // Clamping parity: under-minimum custom clearance/thickness clamps identically in evaluator & geometry
    const clampedArchDims = {
      ...GLACIAL_ICE_ARCH_DIMS,
      clearanceHeight: 4.2,
      roofThickness: 0.4,
    };
    expect(evaluateGlacialIceArchCeilingY(0, clampedArchDims)).toBeCloseTo(
      GLACIAL_ICE_ARCH_MIN_CLEARANCE_HEIGHT_M,
      5,
    );
    const clampedArch = buildSnowShedGeometries(GLACIAL_ICE_ARCH_DEF_ID, clampedArchDims);
    const clampedArchHits = sampleVerticalSurfaceHitsY(clampedArch.bodyGeo, 0, 0);
    expect(Math.min(...clampedArchHits)).toBeCloseTo(GLACIAL_ICE_ARCH_MIN_CLEARANCE_HEIGHT_M, 1);
    expect(Math.max(...clampedArchHits) - Math.min(...clampedArchHits)).toBeGreaterThanOrEqual(
      SNOW_SHED_MIN_ROOF_THICKNESS_M,
    );
    clampedArch.bodyGeo.dispose();
    clampedArch.glowGeo.dispose();
  });

  it('adheres to GraphicsUtils + markAsCache, castShadow rules, zero point lights, and reports 0 GPU leaks via checkLeaks(20, true, scene)', () => {
    let timeSec = 0;
    const tracker = new GraphicsTracker({ nowSec: () => timeSec });
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();

    const materials = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const bridgeAssets = createSnowBridgeAssets(gfx, materials);
    const shedAssets = createSnowShedAssets(gfx, materials, outlineMat);

    // All shared GPU resources must be cached
    expect(tracker.isCached(bridgeAssets.bodyGeo)).toBe(true);
    expect(tracker.isCached(bridgeAssets.atlasTexture)).toBe(true);
    expect(tracker.isCached(bridgeAssets.toonMaterial)).toBe(true);
    expect(tracker.isCached(shedAssets.atlasTexture)).toBe(true);
    expect(tracker.isCached(shedAssets.toonMaterial)).toBe(true);
    expect(tracker.isCached(shedAssets.glowMaterial)).toBe(true);
    expect(tracker.isCached(shedAssets.variants.timber_snow_shed.bodyGeo)).toBe(true);
    expect(tracker.isCached(shedAssets.variants.timber_snow_shed.glowGeo)).toBe(true);
    expect(tracker.isCached(shedAssets.variants.glacial_ice_arch.bodyGeo)).toBe(true);
    expect(tracker.isCached(shedAssets.variants.glacial_ice_arch.glowGeo)).toBe(true);

    // Instanced snowBridge pair (0 extra draw calls)
    const bridgeBody = gfx.createInstancedMesh(
      bridgeAssets.bodyGeo,
      bridgeAssets.toonMaterial,
      4,
      'TestSnowBridgeBody',
    );
    bridgeBody.castShadow = true;
    bridgeBody.receiveShadow = true;
    const bridgeOutline = gfx.createInstancedMesh(
      bridgeAssets.bodyGeo,
      outlineMat,
      4,
      'TestSnowBridgeOutline',
    );
    bridgeOutline.castShadow = false;
    scene.add(bridgeBody, bridgeOutline);

    // Both overhang archetypes instantiated via GraphicsUtils
    const timberInst = createOverhangModelGroup(gfx, shedAssets, TIMBER_SNOW_SHED_DEF_ID, 0);
    const glacialInst = createOverhangModelGroup(gfx, shedAssets, GLACIAL_ICE_ARCH_DEF_ID, 1);
    scene.add(timberInst.group, glacialInst.group);

    for (const inst of [timberInst, glacialInst]) {
      expect(inst.bodyMesh.castShadow).toBe(true);
      expect(inst.bodyMesh.receiveShadow).toBe(true);
      expect(inst.outlineMesh).not.toBeNull();
      expect(inst.outlineMesh!.castShadow).toBe(false);
      expect(inst.glowMesh.castShadow).toBe(false);
      expect(tracker.isTracked(inst.bodyMesh)).toBe(true);
      expect(tracker.isTracked(inst.outlineMesh!)).toBe(true);
      expect(tracker.isTracked(inst.glowMesh)).toBe(true);

      // Zero real PointLights or any THREE.Light nodes inside overhang models
      let lightCount = 0;
      inst.group.traverse((node) => {
        if ((node as THREE.Light).isLight) lightCount++;
      });
      expect(lightCount).toBe(0);
    }

    // Advance past 20 s leak threshold and run strict checkLeaks(20, true, scene)
    timeSec = 25;
    const leakReport = tracker.checkLeaks(20, true, scene);
    expect(leakReport.totalLeaks).toBe(0);
    expect(leakReport.detachedObjects).toEqual([]);
    expect(leakReport.untrackedSceneObjects).toEqual([]);

    // Full disposal must drop every active & cached resource to 0
    gfx.disposeObject(bridgeBody);
    gfx.disposeObject(bridgeOutline);
    gfx.disposeObject(timberInst.group);
    gfx.disposeObject(glacialInst.group);
    tracker.disposeAll();

    const stats = tracker.getStats();
    expect(stats.activeObjects).toBe(0);
    expect(stats.activeGeometries).toBe(0);
    expect(stats.activeMaterials).toBe(0);
    expect(stats.activeTextures).toBe(0);
    expect(stats.cachedGeometries).toBe(0);
    expect(stats.cachedMaterials).toBe(0);
    expect(stats.cachedTextures).toBe(0);
  });

  it('forbids raw new THREE.Mesh/InstancedMesh/Line/Points/PointLight in snowBridgeModel.ts and snowShedModel.ts', () => {
    const modelsDir = path.resolve(__dirname, '..', 'models');
    const forbidden =
      /\bnew\s+THREE\.(Mesh|InstancedMesh|Line|LineSegments|LineLoop|Points|PointLight)\s*\(/;

    for (const file of ['snowBridgeModel.ts', 'snowShedModel.ts']) {
      const content = fs.readFileSync(path.join(modelsDir, file), 'utf8');
      expect(forbidden.test(content), `${file} must route renderables through GraphicsUtils and use zero PointLights`).toBe(
        false,
      );
    }
  });
});
