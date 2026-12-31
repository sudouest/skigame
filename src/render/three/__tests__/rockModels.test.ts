import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { getStageDef, resolveStageRockStyle } from '../../../content/stages';
import { EventBus } from '../../../core/eventBus';
import { FIXED_DT } from '../../../core/fixedLoop';
import {
  createMountainColumnOut,
  createMutablePlayerIntent,
  type ReadonlySimState,
  type SimEvents,
  type TerrainSegmentView,
  type TrailSlotRole,
  type TrailWindowView,
} from '../../../sim/contracts';
import { SkiSimulation } from '../../../sim/skiSimulation';
import { createBillboardQuadGeometry } from '../billboardMaterial';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import {
  InstancePools,
  MAX_ROCKS_PER_VARIANT,
  MAX_STATIC_ROCKS_PER_VARIANT,
} from '../instancePools';
import { createProceduralMeshAssets } from '../meshFactory';
import {
  ALPINE_BOULDER_ARCHETYPES,
  ALPINE_SPIKY_ARCHETYPES,
  BOULDER_ROCK_ARCHETYPES,
  buildRockGeometry,
  computeHazardRockScale,
  computeOffPisteRockScale,
  computeOffPisteRockSnowChance,
  computeOnPisteRockSnowChance,
  CRAG_BOULDER_ARCHETYPES,
  CRAG_SPIKY_ARCHETYPES,
  createRockModelAssets,
  LARGE_BOULDER_ARCHETYPES,
  LARGE_SPIKY_ARCHETYPES,
  pickHazardRockArchetype,
  pickOffPisteRockArchetype,
  ROCK_ARCHETYPE_METRICS,
  ROCK_ARCHETYPES,
  SMALL_BOULDER_ARCHETYPES,
  SMALL_SPIKY_ARCHETYPES,
  SPIKY_ROCK_ARCHETYPES,
} from '../models/rockModels';
import { createSmoothOutlineMaterial } from '../outlineShader';
import { ThreeRenderer } from '../renderer';
import { SceneryCellStreamer, type SceneryProvider } from '../sceneryCellStreamer';
import { createSharedToonMaterials } from '../toonMaterials';

function isSnowVertexColor(r: number, g: number, b: number): boolean {
  return r > 0.55 && g > 0.68 && b > 0.8;
}

function assertValidRockGeometry(
  geo: THREE.BufferGeometry,
  archetype: (typeof ROCK_ARCHETYPES)[number],
  snowy: boolean,
): { vertCount: number; snowVertCount: number } {
  expect(geo.getIndex()).toBeNull();

  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const smooth = geo.getAttribute('aSmoothNormal') as THREE.BufferAttribute;
  const color = geo.getAttribute('color') as THREE.BufferAttribute;

  expect(pos).toBeDefined();
  expect(norm).toBeDefined();
  expect(smooth).toBeDefined();
  expect(color).toBeDefined();
  expect(pos.count).toBeGreaterThan(30);
  expect(pos.count % 3).toBe(0);
  expect(norm.count).toBe(pos.count);
  expect(smooth.count).toBe(pos.count);
  expect(color.count).toBe(pos.count);

  const metrics = ROCK_ARCHETYPE_METRICS[archetype];
  let minY = Infinity;
  let maxY = -Infinity;
  let maxHorizAboveGround = 0;
  let snowVertCount = 0;
  let exposedUpperSnowVerts = 0;
  const smoothByPos = new Map<string, [number, number, number]>();

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    expect(Number.isFinite(x)).toBe(true);
    expect(Number.isFinite(y)).toBe(true);
    expect(Number.isFinite(z)).toBe(true);

    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (y >= -0.02) {
      const r = Math.hypot(x, z);
      if (r > maxHorizAboveGround) maxHorizAboveGround = r;
    }

    const nLen = Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i));
    expect(nLen).toBeCloseTo(1, 3);

    const sx = smooth.getX(i);
    const sy = smooth.getY(i);
    const sz = smooth.getZ(i);
    const sLen = Math.hypot(sx, sy, sz);
    expect(sLen).toBeCloseTo(1, 2);

    const posKey = `${Math.round(x * 10000)},${Math.round(y * 10000)},${Math.round(z * 10000)}`;
    const prevSmooth = smoothByPos.get(posKey);
    if (prevSmooth) {
      expect(sx).toBeCloseTo(prevSmooth[0], 4);
      expect(sy).toBeCloseTo(prevSmooth[1], 4);
      expect(sz).toBeCloseTo(prevSmooth[2], 4);
    } else {
      smoothByPos.set(posKey, [sx, sy, sz]);
    }

    const cr = color.getX(i);
    const cg = color.getY(i);
    const cb = color.getZ(i);
    expect(cr).toBeGreaterThanOrEqual(0);
    expect(cr).toBeLessThanOrEqual(1);
    expect(cg).toBeGreaterThanOrEqual(0);
    expect(cg).toBeLessThanOrEqual(1);
    expect(cb).toBeGreaterThanOrEqual(0);
    expect(cb).toBeLessThanOrEqual(1);

    if (isSnowVertexColor(cr, cg, cb)) {
      snowVertCount++;
      if (y > metrics.canonicalHeight * 0.22) {
        exposedUpperSnowVerts++;
      }
    }
  }

  let signedVol6 = 0;
  const directedEdges = new Map<string, number>();
  const vertKey = (idx: number): string =>
    `${Math.round(pos.getX(idx) * 10000)},${Math.round(pos.getY(idx) * 10000)},${Math.round(pos.getZ(idx) * 10000)}`;
  const addEdge = (u: string, v: string): void => {
    const k = `${u}|${v}`;
    directedEdges.set(k, (directedEdges.get(k) ?? 0) + 1);
  };

  for (let i = 0; i < pos.count; i += 3) {
    const ax = pos.getX(i);
    const ay = pos.getY(i);
    const az = pos.getZ(i);
    const bx = pos.getX(i + 1);
    const by = pos.getY(i + 1);
    const bz = pos.getZ(i + 1);
    const cxp = pos.getX(i + 2);
    const cyp = pos.getY(i + 2);
    const czp = pos.getZ(i + 2);

    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cxp - ax;
    const e2y = cyp - ay;
    const e2z = czp - az;
    const cx = e1y * e2z - e1z * e2y;
    const cy = e1z * e2x - e1x * e2z;
    const cz = e1x * e2y - e1y * e2x;
    const area2 = Math.hypot(cx, cy, cz);
    expect(area2).toBeGreaterThan(1e-7);
    const dot = (cx * norm.getX(i) + cy * norm.getY(i) + cz * norm.getZ(i)) / area2;
    expect(dot).toBeGreaterThan(0.99);

    signedVol6 +=
      ax * (by * czp - bz * cyp) +
      ay * (bz * cxp - bx * czp) +
      az * (bx * cyp - by * cxp);

    const ka = vertKey(i);
    const kb = vertKey(i + 1);
    const kc = vertKey(i + 2);
    addEdge(ka, kb);
    addEdge(kb, kc);
    addEdge(kc, ka);
  }

  expect(signedVol6).toBeGreaterThan(0);
  for (const [edgeKey, count] of directedEdges) {
    const sep = edgeKey.indexOf('|');
    const reverseKey = `${edgeKey.slice(sep + 1)}|${edgeKey.slice(0, sep)}`;
    expect(directedEdges.get(reverseKey)).toBe(count);
  }

  expect(minY).toBeLessThan(-0.15);
  expect(minY).toBeGreaterThanOrEqual(-metrics.baseDepth - 0.01);
  expect(maxHorizAboveGround).toBeGreaterThan(0.95);
  expect(maxHorizAboveGround).toBeLessThanOrEqual(1.06);

  if (snowy) {
    expect(maxY).toBeGreaterThanOrEqual(metrics.canonicalHeight - 1e-3);
    expect(maxY).toBeLessThanOrEqual(metrics.canonicalHeight + 0.2);
    expect(snowVertCount).toBeGreaterThan(0);
    expect(exposedUpperSnowVerts).toBeGreaterThan(0);

    // Every connected snow piece must intersect a closed rock lobe (or seat into y <= 0 snowline) — never float in midair
    const triCount = pos.count / 3;
    const isSnowTri = new Uint8Array(triCount);
    const triKeys: Array<[string, string, string]> = [];
    const keyToTris = new Map<string, number[]>();
    for (let t = 0; t < triCount; t++) {
      const vi = t * 3;
      const snowTri = isSnowVertexColor(color.getX(vi), color.getY(vi), color.getZ(vi));
      isSnowTri[t] = snowTri ? 1 : 0;
      const keys: [string, string, string] = [vertKey(vi), vertKey(vi + 1), vertKey(vi + 2)];
      triKeys.push(keys);
      for (const k of keys) {
        const tag = `${snowTri ? 'S' : 'R'}:${k}`;
        let list = keyToTris.get(tag);
        if (!list) {
          list = [];
          keyToTris.set(tag, list);
        }
        list.push(t);
      }
    }

    const visited = new Uint8Array(triCount);
    const rockComponents: number[][] = [];
    const snowComponents: number[][] = [];
    for (let t = 0; t < triCount; t++) {
      if (visited[t]) continue;
      const wantSnow = isSnowTri[t]!;
      const comp: number[] = [];
      const stack = [t];
      visited[t] = 1;
      while (stack.length > 0) {
        const cur = stack.pop()!;
        comp.push(cur);
        for (const k of triKeys[cur]!) {
          const neighbors = keyToTris.get(`${wantSnow ? 'S' : 'R'}:${k}`);
          if (!neighbors) continue;
          for (const nb of neighbors) {
            if (!visited[nb] && isSnowTri[nb] === wantSnow) {
              visited[nb] = 1;
              stack.push(nb);
            }
          }
        }
      }
      if (wantSnow === 1) snowComponents.push(comp);
      else rockComponents.push(comp);
    }

    const rayIntersectsComponentOdd = (
      ox: number,
      oy: number,
      oz: number,
      dx: number,
      dy: number,
      dz: number,
      comp: readonly number[],
    ): boolean => {
      let hits = 0;
      for (const triIdx of comp) {
        const vi = triIdx * 3;
        const ax = pos.getX(vi);
        const ay = pos.getY(vi);
        const az = pos.getZ(vi);
        const e1x = pos.getX(vi + 1) - ax;
        const e1y = pos.getY(vi + 1) - ay;
        const e1z = pos.getZ(vi + 1) - az;
        const e2x = pos.getX(vi + 2) - ax;
        const e2y = pos.getY(vi + 2) - ay;
        const e2z = pos.getZ(vi + 2) - az;
        const px = dy * e2z - dz * e2y;
        const py = dz * e2x - dx * e2z;
        const pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-10) continue;
        const invDet = 1 / det;
        const tx = ox - ax;
        const ty = oy - ay;
        const tz = oz - az;
        const u = (tx * px + ty * py + tz * pz) * invDet;
        if (u < 0 || u > 1) continue;
        const qx = ty * e1z - tz * e1y;
        const qy = tz * e1x - tx * e1z;
        const qz = tx * e1y - ty * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * invDet;
        if (v < 0 || u + v > 1) continue;
        const tHit = (e2x * qx + e2y * qy + e2z * qz) * invDet;
        if (tHit > 1e-6) hits++;
      }
      return (hits & 1) === 1;
    };

    expect(snowComponents.length).toBeGreaterThan(0);
    for (const sComp of snowComponents) {
      let anchored = false;
      for (const triIdx of sComp) {
        for (let k = 0; k < 3; k++) {
          const vi = triIdx * 3 + k;
          const vx = pos.getX(vi);
          const vy = pos.getY(vi);
          const vz = pos.getZ(vi);
          if (vy <= 0.01) {
            anchored = true;
            break;
          }
          for (const rComp of rockComponents) {
            if (rayIntersectsComponentOdd(vx, vy, vz, 1, 0.37123, 0.7391, rComp)) {
              anchored = true;
              break;
            }
          }
          if (anchored) break;
        }
        if (anchored) break;
      }
      expect(anchored).toBe(true);
    }
  } else {
    expect(maxY).toBeCloseTo(metrics.canonicalHeight, 3);
    expect(snowVertCount).toBe(0);
  }

  return { vertCount: pos.count, snowVertCount };
}

describe('Stylized Snow-Field Rock Models (7 Archetypes x Bare/Snowy)', () => {
  it('builds 14 watertight CCW geometries with smooth outline normals, strict disjoint boulder/spiky families, and snow-cap contrast', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const assets = createRockModelAssets(gfx);

    expect(ROCK_ARCHETYPES).toHaveLength(7);
    expect(BOULDER_ROCK_ARCHETYPES).toHaveLength(4);
    expect(SPIKY_ROCK_ARCHETYPES).toHaveLength(3);
    const boulderSet = new Set(BOULDER_ROCK_ARCHETYPES);
    const spikySet = new Set(SPIKY_ROCK_ARCHETYPES);
    for (const a of SPIKY_ROCK_ARCHETYPES) {
      expect(boulderSet.has(a)).toBe(false);
    }
    expect(new Set([...BOULDER_ROCK_ARCHETYPES, ...SPIKY_ROCK_ARCHETYPES])).toEqual(
      new Set(ROCK_ARCHETYPES),
    );
    expect(spikySet.size + boulderSet.size).toBe(ROCK_ARCHETYPES.length);

    for (const archetype of ROCK_ARCHETYPES) {
      const variant = assets.variants[archetype];
      const bareStats = assertValidRockGeometry(variant.bare, archetype, false);
      const snowyStats = assertValidRockGeometry(variant.snowy, archetype, true);
      expect(snowyStats.vertCount).toBeGreaterThan(bareStats.vertCount);
    }
    expect(assets.variants.rounded_stones.snowy.getAttribute('position').count / 3).toBeLessThanOrEqual(260);
    expect(assets.variants.conical_cluster.snowy.getAttribute('position').count / 3).toBeLessThanOrEqual(280);
    expect(assets.variants.shard_cluster.snowy.getAttribute('position').count / 3).toBeLessThanOrEqual(220);

    // Distinct concept-art height ordering: Spiky Shard tallest, Flat Ledge lowest
    const hSpiky = ROCK_ARCHETYPE_METRICS.spiky_shard.canonicalHeight;
    const hCluster = ROCK_ARCHETYPE_METRICS.shard_cluster.canonicalHeight;
    const hConical = ROCK_ARCHETYPE_METRICS.conical_cluster.canonicalHeight;
    const hBoulder = ROCK_ARCHETYPE_METRICS.large_boulder.canonicalHeight;
    const hRounded = ROCK_ARCHETYPE_METRICS.rounded_stones.canonicalHeight;
    const hLowShards = ROCK_ARCHETYPE_METRICS.low_shards.canonicalHeight;
    const hLedge = ROCK_ARCHETYPE_METRICS.flat_ledge.canonicalHeight;
    expect(hSpiky).toBeGreaterThan(hCluster);
    expect(hCluster).toBeGreaterThan(hConical);
    expect(hConical).toBeGreaterThan(hBoulder);
    expect(hBoulder).toBeGreaterThan(hRounded);
    expect(hRounded).toBeGreaterThan(hLowShards);
    expect(hLowShards).toBeGreaterThan(hLedge);
    expect(hLowShards).toBeLessThanOrEqual(0.72);
    expect(hLedge).toBeLessThan(0.65);

    const standalone = buildRockGeometry('spiky_shard', true, 'StandaloneSpiky');
    expect(standalone.name).toBe('StandaloneSpiky');
    standalone.dispose();

    const lowShardsStandalone = buildRockGeometry('low_shards', true, 'StandaloneLowShards');
    expect(lowShardsStandalone.name).toBe('StandaloneLowShards');
    lowShardsStandalone.dispose();

    tracker.disposeAll();
    const stats = tracker.getStats();
    expect(stats.cachedGeometries).toBe(0);
    expect(stats.activeGeometries).toBe(0);
  });

  it('deterministically separates boulder vs spiky archetypes, computes monotonic snow probabilities, and preserves 3D aspect ratios', () => {
    const boulderSet = new Set(BOULDER_ROCK_ARCHETYPES);
    const spikySet = new Set(SPIKY_ROCK_ARCHETYPES);

    const seenHazardBoulder = new Set<string>();
    const seenHazardSpiky = new Set<string>();
    for (let h = 0; h < 16; h++) {
      const smallBoulder = pickHazardRockArchetype('boulder_small', h, 'boulder');
      const largeBoulder = pickHazardRockArchetype('boulder_large', h, 'boulder');
      expect(SMALL_BOULDER_ARCHETYPES).toContain(smallBoulder);
      expect(LARGE_BOULDER_ARCHETYPES).toContain(largeBoulder);
      expect(spikySet.has(smallBoulder)).toBe(false);
      expect(spikySet.has(largeBoulder)).toBe(false);
      seenHazardBoulder.add(smallBoulder);
      seenHazardBoulder.add(largeBoulder);

      const smallSpiky = pickHazardRockArchetype('boulder_small', h, 'spiky');
      const largeSpiky = pickHazardRockArchetype('boulder_large', h, 'spiky');
      expect(SMALL_SPIKY_ARCHETYPES).toContain(smallSpiky);
      expect(LARGE_SPIKY_ARCHETYPES).toContain(largeSpiky);
      expect(boulderSet.has(smallSpiky)).toBe(false);
      expect(boulderSet.has(largeSpiky)).toBe(false);
      seenHazardSpiky.add(smallSpiky);
      seenHazardSpiky.add(largeSpiky);
    }
    expect(seenHazardBoulder).toEqual(boulderSet);
    expect(seenHazardSpiky).toEqual(spikySet);

    const seenOffPisteBoulder = new Set<string>();
    const seenOffPisteSpiky = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const roll = i / 12 + 0.01;
      const alpineBoulder = pickOffPisteRockArchetype('alpine_rock', roll, 'boulder');
      const cragBoulder = pickOffPisteRockArchetype('rock_crag', roll, 'boulder');
      expect(ALPINE_BOULDER_ARCHETYPES).toContain(alpineBoulder);
      expect(CRAG_BOULDER_ARCHETYPES).toContain(cragBoulder);
      expect(spikySet.has(alpineBoulder)).toBe(false);
      expect(spikySet.has(cragBoulder)).toBe(false);
      seenOffPisteBoulder.add(alpineBoulder);
      seenOffPisteBoulder.add(cragBoulder);

      const alpineSpiky = pickOffPisteRockArchetype('alpine_rock', roll, 'spiky');
      const cragSpiky = pickOffPisteRockArchetype('rock_crag', roll, 'spiky');
      expect(ALPINE_SPIKY_ARCHETYPES).toContain(alpineSpiky);
      expect(CRAG_SPIKY_ARCHETYPES).toContain(cragSpiky);
      expect(boulderSet.has(alpineSpiky)).toBe(false);
      expect(boulderSet.has(cragSpiky)).toBe(false);
      seenOffPisteSpiky.add(alpineSpiky);
      seenOffPisteSpiky.add(cragSpiky);
    }
    expect(seenOffPisteBoulder).toEqual(boulderSet);
    expect(seenOffPisteSpiky).toEqual(spikySet);

    // Default rockStyle ('boulder'), negative/NaN hashU32, unknown defId fallback, & bounds sanitization
    expect(SMALL_BOULDER_ARCHETYPES).toContain(pickHazardRockArchetype('boulder_small', -7));
    expect(SMALL_BOULDER_ARCHETYPES).toContain(
      pickHazardRockArchetype('boulder_small', Number.NaN),
    );
    expect(LARGE_SPIKY_ARCHETYPES).toContain(pickHazardRockArchetype('unknown_def', 3, 'spiky'));
    expect(SMALL_BOULDER_ARCHETYPES).toContain(
      pickHazardRockArchetype(
        {
          id: 'ice_stump',
          name: 'Ice Stump',
          visual: {
            kind: 'procedural',
            preset: 'boulder',
            palette: ['#88aacc'],
            scale: 0.8,
            variant: 'custom',
            outline: true,
          },
          collider: { shape: 'cylinder', radius: 0.8, height: 0.6 },
          impact: { effect: 'stumble', presentsDropped: 1, speedRetention: 0.6 },
          lethal: false,
          rockSize: 'small',
        },
        3,
        'boulder',
      ),
    );
    expect(SMALL_SPIKY_ARCHETYPES).toContain(
      pickHazardRockArchetype(
        {
          id: 'slate_fin',
          name: 'Slate Fin',
          visual: {
            kind: 'procedural',
            preset: 'boulder',
            palette: ['#445566'],
            scale: 0.8,
            variant: 'custom',
            outline: true,
          },
          collider: { shape: 'cylinder', radius: 0.8, height: 0.6 },
          impact: { effect: 'stumble', presentsDropped: 1, speedRetention: 0.6 },
          lethal: false,
          placementRole: 'low_stumble',
        },
        5,
        'spiky',
      ),
    );
    expect(ALPINE_BOULDER_ARCHETYPES).toContain(pickOffPisteRockArchetype('alpine_rock', 0.25));
    expect(ALPINE_BOULDER_ARCHETYPES).toContain(
      pickOffPisteRockArchetype('alpine_rock', Number.NaN, 'boulder'),
    );
    expect(CRAG_BOULDER_ARCHETYPES).toContain(
      pickOffPisteRockArchetype('rock_crag', 2.5, 'boulder'),
    );
    expect(ALPINE_SPIKY_ARCHETYPES).toContain(
      pickOffPisteRockArchetype('alpine_rock', Number.NaN, 'spiky'),
    );
    expect(CRAG_SPIKY_ARCHETYPES).toContain(
      pickOffPisteRockArchetype('rock_crag', -1, 'spiky'),
    );

    // Monotonic snow probabilities
    expect(computeOnPisteRockSnowChance(0.85)).toBeGreaterThan(computeOnPisteRockSnowChance(0.12));
    expect(computeOffPisteRockSnowChance(0.85, 0.9)).toBeGreaterThan(
      computeOffPisteRockSnowChance(0.12, 0.9),
    );
    expect(computeOffPisteRockSnowChance(0.45, 0.95)).toBeGreaterThan(
      computeOffPisteRockSnowChance(0.45, 0.74),
    );
    expect(computeOnPisteRockSnowChance(Number.NaN)).toBeGreaterThanOrEqual(0);
    expect(computeOnPisteRockSnowChance(Number.NaN)).toBeLessThanOrEqual(1);
    expect(computeOffPisteRockSnowChance(Number.NaN, Number.NaN)).toBeGreaterThanOrEqual(0);
    expect(computeOffPisteRockSnowChance(Number.NaN, Number.NaN)).toBeLessThanOrEqual(1);

    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const rockAssets = createRockModelAssets(gfx);
    const scale = new THREE.Vector3();
    for (const archetype of [...SMALL_BOULDER_ARCHETYPES, ...SMALL_SPIKY_ARCHETYPES]) {
      computeHazardRockScale(archetype, 0.95, 0.72, 1.0, scale);
      expect(scale.y / scale.x).toBeGreaterThanOrEqual(0.85 - 1e-6);
      expect(scale.y / scale.x).toBeLessThanOrEqual(1.15 + 1e-6);
      expect(scale.y * ROCK_ARCHETYPE_METRICS[archetype].canonicalHeight).toBeLessThanOrEqual(
        0.72 + 1e-5,
      );
      expect(rockAssets.variants[archetype].bare.boundingBox!.max.y * scale.y).toBeLessThanOrEqual(
        0.72 + 1e-5,
      );
      expect(rockAssets.variants[archetype].snowy.boundingBox!.max.y * scale.y).toBeLessThanOrEqual(
        0.72 + 1e-5,
      );
      computeHazardRockScale(archetype, 0.95, 0.72, 0.65, scale);
      expect(scale.y / scale.x).toBeGreaterThanOrEqual(0.85 - 1e-6);
      expect(scale.y / scale.x).toBeLessThanOrEqual(1.15 + 1e-6);
      expect(rockAssets.variants[archetype].snowy.boundingBox!.max.y * scale.y).toBeLessThanOrEqual(
        0.72 * 0.65 + 1e-5,
      );
    }
    tracker.disposeAll();
    for (const archetype of [...LARGE_BOULDER_ARCHETYPES, ...LARGE_SPIKY_ARCHETYPES]) {
      computeHazardRockScale(archetype, 1.85, 2.35, 1.0, scale);
      expect(scale.y / scale.x).toBeGreaterThanOrEqual(0.85 - 1e-6);
      expect(scale.y / scale.x).toBeLessThanOrEqual(1.15 + 1e-6);
      expect(scale.y * ROCK_ARCHETYPE_METRICS[archetype].canonicalHeight).toBeGreaterThanOrEqual(
        2.34,
      );
    }
    for (const archetype of ROCK_ARCHETYPES) {
      computeOffPisteRockScale(archetype, 2.4, 2.2, scale);
      expect(scale.y / scale.x).toBeGreaterThanOrEqual(0.85 - 1e-6);
      expect(scale.y / scale.x).toBeLessThanOrEqual(1.18 + 1e-6);
    }

    // Degenerate/NaN inputs remain finite positive
    computeHazardRockScale('large_boulder', Number.NaN, -3, 0, scale);
    expect(Number.isFinite(scale.x) && scale.x > 0).toBe(true);
    expect(Number.isFinite(scale.y) && scale.y > 0).toBe(true);
    computeOffPisteRockScale('low_shards', 0, Number.NaN, scale);
    expect(Number.isFinite(scale.x) && scale.x > 0).toBe(true);
    expect(Number.isFinite(scale.y) && scale.y > 0).toBe(true);
  });

  it('routes off-piste rocks to 3D bare/snowy pools, preserves static+dynamic isolation, and stays rebase-invariant', () => {
    const sim = new SkiSimulation({ seed: 4242, startStageId: 'granite-gorge' });
    const simState = sim.getState();

    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const assets = createProceduralMeshAssets(gfx);
    const bbMat = new THREE.MeshBasicMaterial();
    gfx.markAsCache(bbMat, 'TestRockBbMat');
    const bbQuad = createBillboardQuadGeometry(gfx);

    const scenery = new SceneryCellStreamer({ halfExtentCells: 3 });
    const pools = new InstancePools(gfx, mats, outlineMat, bbMat, bbQuad, assets);

    for (let f = 0; f < 30 && (f === 0 || scenery.queuedCellCount > 0); f++) {
      scenery.step(
        simState.trailWindow,
        simState.mountainField,
        simState.currSkier.posX,
        simState.currSkier.posZ,
        0,
        -1,
        50,
      );
    }
    expect(scenery.queuedCellCount).toBe(0);

    let offPisteRocksTotal = 0;
    let offPisteRocksBare = 0;
    let offPisteRocksSnowy = 0;
    let offPisteBillboards = 0;
    const boulderSet = new Set(BOULDER_ROCK_ARCHETYPES);
    const observedOffPisteArchetypes = new Set<string>();
    scenery.forEachActiveScenery((_ox, _oy, _oz, item) => {
      if (item.kind === 'rock') {
        offPisteRocksTotal++;
        expect(boulderSet.has(item.rockArchetype)).toBe(true);
        observedOffPisteArchetypes.add(item.rockArchetype);
        if (item.rockSnowy) offPisteRocksSnowy++;
        else offPisteRocksBare++;
        expect(item.frame === 'alpine_rock' || item.frame === 'rock_crag').toBe(true);
      } else {
        offPisteBillboards++;
        expect(item.frame === 'alpine_rock' || item.frame === 'rock_crag').toBe(false);
      }
    });

    expect(offPisteRocksTotal).toBeGreaterThan(6);
    expect(offPisteRocksBare).toBeGreaterThan(0);
    expect(offPisteRocksSnowy).toBeGreaterThan(0);
    expect(observedOffPisteArchetypes.size).toBeGreaterThanOrEqual(3);

    // Sync with zero dynamic hazards -> rock pool counts equal off-piste rock counts
    const noHazardsState: ReadonlySimState = {
      ...simState,
      entities: {
        ...simState.entities,
        hazards: {
          count: 0,
          capacity: 16,
          defIds: [],
          segmentIds: new Int32Array(0),
          posX: new Float32Array(0),
          posY: new Float32Array(0),
          posZ: new Float32Array(0),
          normalX: new Float32Array(0),
          normalY: new Float32Array(0),
          normalZ: new Float32Array(0),
          yawRad: new Float32Array(0),
          scale: new Float32Array(0),
          radius: new Float32Array(0),
          height: new Float32Array(0),
          triggered: new Uint8Array(0),
        },
      },
    };
    pools.sync(noHazardsState, 0.5, scenery);

    const staticBbMesh = pools.rootGroup.getObjectByName(
      'StaticSceneryBillboardPool',
    ) as THREE.InstancedMesh;
    expect(staticBbMesh.count).toBe(offPisteBillboards);

    const getOnPistePoolCounts = (): Map<string, number> => {
      const m = new Map<string, number>();
      for (const archetype of ROCK_ARCHETYPES) {
        for (const snowState of ['bare', 'snowy'] as const) {
          const key = `RockPool_${archetype}_${snowState}`;
          const mesh = pools.rootGroup.getObjectByName(key) as THREE.InstancedMesh;
          const outline = pools.rootGroup.getObjectByName(`${key}_Outline`) as THREE.InstancedMesh;
          expect(outline.count).toBe(mesh.count);
          expect(mesh.castShadow).toBe(true);
          expect(mesh.frustumCulled).toBe(false);
          expect(outline.castShadow).toBe(false);
          m.set(key, mesh.count);
        }
      }
      return m;
    };
    const getOffPistePoolCounts = (): Map<string, number> => {
      const m = new Map<string, number>();
      for (const archetype of ROCK_ARCHETYPES) {
        for (const snowState of ['bare', 'snowy'] as const) {
          const key = `RockPool_${archetype}_${snowState}`;
          const mesh = pools.rootGroup.getObjectByName(`OffPiste${key}`) as THREE.InstancedMesh;
          const outline = pools.rootGroup.getObjectByName(`OffPiste${key}_Outline`) as THREE.InstancedMesh;
          expect(outline.count).toBeLessThanOrEqual(mesh.count);
          expect(mesh.castShadow).toBe(false);
          expect(mesh.frustumCulled).toBe(false);
          expect(outline.castShadow).toBe(false);
          m.set(key, mesh.count);
        }
      }
      return m;
    };
    const getPoolCounts = (): Map<string, number> => {
      const onPiste = getOnPistePoolCounts();
      const offPiste = getOffPistePoolCounts();
      const m = new Map<string, number>();
      for (const [k, v] of onPiste) {
        m.set(k, v + offPiste.get(k)!);
      }
      return m;
    };

    const staticOnlyCounts = getOffPistePoolCounts();
    let sumStatic = 0;
    let sumStaticSpiky = 0;
    for (const [k, c] of staticOnlyCounts) {
      sumStatic += c;
      if (SPIKY_ROCK_ARCHETYPES.some((a) => k.startsWith(`RockPool_${a}_`))) {
        sumStaticSpiky += c;
      }
    }
    expect(sumStatic).toBe(offPisteRocksTotal);
    expect(sumStaticSpiky).toBe(0);
    for (const c of getOnPistePoolCounts().values()) expect(c).toBe(0);
    expect(MAX_ROCKS_PER_VARIANT).toBeGreaterThan(MAX_STATIC_ROCKS_PER_VARIANT);

    // Add 2 dynamic hazard boulders WITHOUT changing sceneryRevision -> static counts stay preserved
    const currSegId = simState.trailWindow.curr.id;
    const twoHazardsState: ReadonlySimState = {
      ...simState,
      entities: {
        ...simState.entities,
        hazards: {
          count: 2,
          capacity: 8,
          defIds: ['boulder_small', 'boulder_large'],
          segmentIds: new Int32Array([currSegId, currSegId]),
          posX: new Float32Array([-3.25, 4.5]),
          posY: new Float32Array([-2.0, -5.0]),
          posZ: new Float32Array([-18.0, -30.0]),
          normalX: new Float32Array([0, 0]),
          normalY: new Float32Array([0.97, 0.96]),
          normalZ: new Float32Array([0.24, 0.28]),
          yawRad: new Float32Array([0.4, 1.2]),
          scale: new Float32Array([0.85, 1.85]),
          radius: new Float32Array([0.95, 1.85]),
          height: new Float32Array([0.72, 2.35]),
          triggered: new Uint8Array([0, 0]),
        },
      },
    };
    pools.sync(twoHazardsState, 0.5, scenery);

    const withTwoCounts = getPoolCounts();
    let sumWithTwo = 0;
    let sumWithTwoSpiky = 0;
    for (const [k, v] of withTwoCounts) {
      expect(v).toBeGreaterThanOrEqual(staticOnlyCounts.get(k)!);
      sumWithTwo += v;
      if (SPIKY_ROCK_ARCHETYPES.some((a) => k.startsWith(`RockPool_${a}_`))) {
        sumWithTwoSpiky += v;
      }
    }
    expect(sumWithTwo).toBe(offPisteRocksTotal + 2);
    expect(sumWithTwoSpiky).toBe(0);

    // Capture exact pool assignment for the 2 dynamic hazards, then apply a floating-origin rebase
    const changedBeforeRebase = Array.from(withTwoCounts.entries()).filter(
      ([k, v]) => v > staticOnlyCounts.get(k)!,
    );
    const rebasedDynamicOnly: ReadonlySimState = {
      ...twoHazardsState,
      rebase: {
        rebaseCount: 1,
        offsetX: 128,
        offsetY: -32,
        offsetZ: -512,
        lastDeltaX: 128,
        lastDeltaY: -32,
        lastDeltaZ: -512,
      },
      entities: {
        ...twoHazardsState.entities,
        hazards: {
          ...twoHazardsState.entities.hazards,
          posX: new Float32Array([-3.25 - 128, 4.5 - 128]),
          posY: new Float32Array([-2.0 + 32, -5.0 + 32]),
          posZ: new Float32Array([-18.0 + 512, -30.0 + 512]),
        },
      },
    };
    pools.sync(rebasedDynamicOnly, 0.5, scenery);
    const rebasedCounts = getPoolCounts();
    const changedAfterRebase = Array.from(rebasedCounts.entries()).filter(
      ([k, v]) => v > staticOnlyCounts.get(k)!,
    );
    expect(changedAfterRebase).toEqual(changedBeforeRebase);

    // Clear dynamic hazards back to 0 without changing scenery -> static off-piste counts restore exactly
    pools.sync(noHazardsState, 0.5, scenery);
    expect(getPoolCounts()).toEqual(staticOnlyCounts);

    // Verify dynamic hazards persist when sceneryProvider increments sceneryRevision to empty
    pools.sync(twoHazardsState, 0.5, scenery);
    const emptyProvider: SceneryProvider = {
      sceneryRevision: scenery.sceneryRevision + 1,
      forEachActiveScenery() {},
    };
    pools.sync(twoHazardsState, 0.5, emptyProvider);
    let dynamicOnlyAfterEmptyScenery = 0;
    for (const c of getPoolCounts().values()) dynamicOnlyAfterEmptyScenery += c;
    expect(dynamicOnlyAfterEmptyScenery).toBe(2);

    // Switching to another SceneryProvider with the same sceneryRevision still repacks cleanly
    const sameRevProvider: SceneryProvider = {
      sceneryRevision: emptyProvider.sceneryRevision,
      forEachActiveScenery(visitor) {
        visitor(10, 0, -10, {
          kind: 'rock',
          localX: 0,
          localY: 0,
          localZ: 0,
          width: 2.2,
          height: 1.6,
          frame: 'alpine_rock',
          flipX: false,
          rockArchetype: 'large_boulder',
          rockSnowy: true,
          yawRad: 0.5,
          normalX: 0,
          normalY: 1,
          normalZ: 0,
        });
      },
    };
    pools.sync(noHazardsState, 0.5, sameRevProvider);
    const sameRevBody = pools.rootGroup.getObjectByName(
      'OffPisteRockPool_large_boulder_snowy',
    ) as THREE.InstancedMesh;
    const sameRevOutline = pools.rootGroup.getObjectByName(
      'OffPisteRockPool_large_boulder_snowy_Outline',
    ) as THREE.InstancedMesh;
    expect(sameRevBody.count).toBe(1);
    expect(sameRevOutline.count).toBe(1);

    // Off-piste rock outline pruning: far ahead (> 110m) and far behind (< -28m) keep body but drop outline
    const prunedCamera = new THREE.PerspectiveCamera(60, 1.5, 0.25, 500);
    prunedCamera.position.set(0, 4, 6);
    prunedCamera.lookAt(0, 1, -16);
    prunedCamera.updateMatrixWorld();

    const farOffPisteProvider: SceneryProvider = {
      sceneryRevision: sameRevProvider.sceneryRevision + 1,
      forEachActiveScenery(visitor) {
        visitor(0, 0, -130, {
          kind: 'rock',
          localX: 0,
          localY: 0,
          localZ: 0,
          width: 2.2,
          height: 1.6,
          frame: 'alpine_rock',
          flipX: false,
          rockArchetype: 'large_boulder',
          rockSnowy: true,
          yawRad: 0.5,
          normalX: 0,
          normalY: 1,
          normalZ: 0,
        });
      },
    };
    pools.sync(noHazardsState, 0.5, farOffPisteProvider, prunedCamera);
    expect(sameRevBody.count).toBe(1);
    expect(sameRevOutline.count).toBe(0);

    const farBehindOffPisteProvider: SceneryProvider = {
      sceneryRevision: farOffPisteProvider.sceneryRevision + 1,
      forEachActiveScenery(visitor) {
        visitor(0, 0, 45, {
          kind: 'rock',
          localX: 0,
          localY: 0,
          localZ: 0,
          width: 2.2,
          height: 1.6,
          frame: 'alpine_rock',
          flipX: false,
          rockArchetype: 'large_boulder',
          rockSnowy: true,
          yawRad: 0.5,
          normalX: 0,
          normalY: 1,
          normalZ: 0,
        });
      },
    };
    pools.sync(noHazardsState, 0.5, farBehindOffPisteProvider, prunedCamera);
    expect(sameRevBody.count).toBe(1);
    expect(sameRevOutline.count).toBe(0);

    // Degenerate / non-finite hazard normals and NaN yaw produce strictly finite instance matrices
    const degenerateNormalsState: ReadonlySimState = {
      ...simState,
      entities: {
        ...simState.entities,
        hazards: {
          count: 3,
          capacity: 8,
          defIds: ['boulder_small', 'boulder_large', 'boulder_large'],
          segmentIds: new Int32Array([1, 1, 1]),
          posX: new Float32Array([-3.0, 4.0, -5.0]),
          posY: new Float32Array([-2.0, -5.0, -7.0]),
          posZ: new Float32Array([-18.0, -30.0, -40.0]),
          normalX: new Float32Array([0, 0, Infinity]),
          normalY: new Float32Array([0, -1, NaN]),
          normalZ: new Float32Array([0, 0, 0]),
          yawRad: new Float32Array([NaN, 0.5, -0.5]),
          scale: new Float32Array([0.85, 1.85, 1.85]),
          radius: new Float32Array([0.95, 1.85, 1.85]),
          height: new Float32Array([0.72, 2.35, 2.35]),
          triggered: new Uint8Array([0, 1, 0]),
        },
      },
    };
    pools.sync(degenerateNormalsState, 0.5, emptyProvider);
    const matCheck = new THREE.Matrix4();
    let degenerateRockTotal = 0;
    for (const archetype of ROCK_ARCHETYPES) {
      for (const snowState of ['bare', 'snowy'] as const) {
        const mesh = pools.rootGroup.getObjectByName(
          `RockPool_${archetype}_${snowState}`,
        ) as THREE.InstancedMesh;
        degenerateRockTotal += mesh.count;
        for (let idx = 0; idx < mesh.count; idx++) {
          mesh.getMatrixAt(idx, matCheck);
          for (const elem of matCheck.elements) {
            expect(Number.isFinite(elem)).toBe(true);
          }
        }
      }
    }
    expect(degenerateRockTotal).toBe(3);

    // End-to-end ThreeRenderer headless lifecycle + disposal leak check
    const eventBus = new EventBus<SimEvents>();
    const renderer = new ThreeRenderer(null, eventBus, undefined, { headless: true });
    for (let step = 0; step < 5; step++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, { steer: 0, pointerSteerDelta: 0, brake: false });
      renderer.sync(sim.getState(), 1, FIXED_DT, 50);
    }
    expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);
    renderer.dispose();
    const afterRendererDispose = renderer.getStats().graphics;
    expect(afterRendererDispose.activeGeometries).toBe(0);
    expect(afterRendererDispose.cachedGeometries).toBe(0);

    scenery.clearAll();
    tracker.disposeAll();
    sim.dispose();
  });

  it('routes spiky rock archetypes exclusively on difficult black-diamond pistes (icy-black, blizzard-ridge)', () => {
    const spikySet = new Set(SPIKY_ROCK_ARCHETYPES);
    const boulderSet = new Set(BOULDER_ROCK_ARCHETYPES);

    for (const stageId of ['icy-black', 'blizzard-ridge'] as const) {
      const sim = new SkiSimulation({ seed: 7171, startStageId: stageId });
      const simState = sim.getState();

      const tracker = new GraphicsTracker();
      const gfx = new GraphicsUtils(tracker);
      const mats = createSharedToonMaterials(gfx);
      const outlineMat = createSmoothOutlineMaterial(gfx);
      const assets = createProceduralMeshAssets(gfx);
      const bbMat = new THREE.MeshBasicMaterial();
      gfx.markAsCache(bbMat, `TestSpikyBbMat_${stageId}`);
      const bbQuad = createBillboardQuadGeometry(gfx);

      const scenery = new SceneryCellStreamer({ halfExtentCells: 3 });
      const pools = new InstancePools(gfx, mats, outlineMat, bbMat, bbQuad, assets);

      for (let f = 0; f < 30 && (f === 0 || scenery.queuedCellCount > 0); f++) {
        scenery.step(
          simState.trailWindow,
          simState.mountainField,
          simState.currSkier.posX,
          simState.currSkier.posZ,
          0,
          -1,
          50,
        );
      }
      expect(scenery.queuedCellCount).toBe(0);

      let offPisteRocksTotal = 0;
      const observedArchetypes = new Set<string>();
      scenery.forEachActiveScenery((_ox, _oy, _oz, item) => {
        if (item.kind === 'rock') {
          offPisteRocksTotal++;
          expect(spikySet.has(item.rockArchetype)).toBe(true);
          expect(boulderSet.has(item.rockArchetype)).toBe(false);
          observedArchetypes.add(item.rockArchetype);
        }
      });
      expect(offPisteRocksTotal).toBeGreaterThan(6);
      expect(observedArchetypes.size).toBeGreaterThanOrEqual(2);

      const currSegId = simState.trailWindow.curr.id;
      const spikyHazardsState: ReadonlySimState = {
        ...simState,
        entities: {
          ...simState.entities,
          hazards: {
            count: 2,
            capacity: 4,
            defIds: ['boulder_small', 'boulder_large'],
            segmentIds: new Int32Array([currSegId, currSegId]),
            posX: new Float32Array([-3.0, 4.0]),
            posY: new Float32Array([-2.0, -4.0]),
            posZ: new Float32Array([-20.0, -32.0]),
            normalX: new Float32Array([0, 0]),
            normalY: new Float32Array([0.96, 0.95]),
            normalZ: new Float32Array([0.28, 0.31]),
            yawRad: new Float32Array([0.4, 1.1]),
            scale: new Float32Array([0.85, 1.85]),
            radius: new Float32Array([0.95, 1.85]),
            height: new Float32Array([0.72, 2.35]),
            triggered: new Uint8Array([0, 0]),
          },
        },
      };
      pools.sync(spikyHazardsState, 0.5, scenery);

      let boulderPoolSum = 0;
      let spikyPoolSum = 0;
      let lowShardsCount = 0;
      let largeSpikyCount = 0;
      for (const archetype of ROCK_ARCHETYPES) {
        for (const snowState of ['bare', 'snowy'] as const) {
          const mesh = pools.rootGroup.getObjectByName(
            `RockPool_${archetype}_${snowState}`,
          ) as THREE.InstancedMesh;
          const offPisteMesh = pools.rootGroup.getObjectByName(
            `OffPisteRockPool_${archetype}_${snowState}`,
          ) as THREE.InstancedMesh;
          const totalCount = mesh.count + offPisteMesh.count;
          if (boulderSet.has(archetype)) boulderPoolSum += totalCount;
          if (spikySet.has(archetype)) spikyPoolSum += totalCount;
          if (archetype === 'low_shards') lowShardsCount += totalCount;
          if (archetype === 'spiky_shard' || archetype === 'shard_cluster') {
            largeSpikyCount += totalCount;
          }
        }
      }
      expect(boulderPoolSum).toBe(0);
      expect(spikyPoolSum).toBe(offPisteRocksTotal + 2);
      expect(lowShardsCount).toBeGreaterThanOrEqual(1);
      expect(largeSpikyCount).toBeGreaterThanOrEqual(1);

      scenery.clearAll();
      tracker.disposeAll();
      sim.dispose();
    }
  });

  it('isolates rock styles per segment across a sunny-blue -> icy-black fork with zero morphing on FORK_ENTERED', () => {
    const sim = new SkiSimulation({ seed: 3030, startStageId: 'sunny-blue' });
    const baseState = sim.getState();

    const makeSegStub = (
      id: number,
      slot: TrailSlotRole,
      stageId: string,
    ): TerrainSegmentView => ({
      ...baseState.trailWindow.curr,
      id,
      slot,
      stageId,
    });

    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const assets = createProceduralMeshAssets(gfx);
    const bbMat = new THREE.MeshBasicMaterial();
    gfx.markAsCache(bbMat, 'TestForkIsolationBbMat');
    const bbQuad = createBillboardQuadGeometry(gfx);
    const pools = new InstancePools(gfx, mats, outlineMat, bbMat, bbQuad, assets);
    const emptyProvider: SceneryProvider = {
      sceneryRevision: 1,
      forEachActiveScenery() {},
    };

    const segCurr = makeSegStub(10, 'curr', 'sunny-blue');
    const segNextLeft = makeSegStub(11, 'nextLeft', 'powder-bowl');
    const segNextRight = makeSegStub(12, 'nextRight', 'icy-black');
    const beforeForkWindow: TrailWindowView = {
      prev: null,
      curr: segCurr,
      nextLeft: segNextLeft,
      nextCenter: null,
      nextRight: segNextRight,
    };

    const sharedHazards = {
      count: 5,
      capacity: 8,
      defIds: [
        'boulder_small',
        'boulder_large',
        'boulder_small',
        'boulder_small',
        'boulder_large',
      ],
      segmentIds: new Int32Array([10, 10, 11, 12, 12]),
      posX: new Float32Array([-3.0, 3.0, -14.0, 12.0, 18.0]),
      posY: new Float32Array([-2.0, -4.0, -28.0, -30.0, -34.0]),
      posZ: new Float32Array([-18.0, -28.0, -135.0, -140.0, -155.0]),
      normalX: new Float32Array([0, 0, 0, 0, 0]),
      normalY: new Float32Array([0.97, 0.96, 0.96, 0.95, 0.94]),
      normalZ: new Float32Array([0.24, 0.28, 0.28, 0.31, 0.34]),
      yawRad: new Float32Array([0.3, 1.1, 0.5, 0.7, 2.2]),
      scale: new Float32Array([0.85, 1.85, 0.85, 0.85, 1.85]),
      radius: new Float32Array([0.95, 1.85, 0.95, 0.95, 1.85]),
      height: new Float32Array([0.72, 2.35, 0.72, 0.72, 2.35]),
      triggered: new Uint8Array([0, 0, 0, 0, 0]),
    };

    const snapshotPools = (): Map<string, number> => {
      const m = new Map<string, number>();
      for (const archetype of ROCK_ARCHETYPES) {
        for (const snowState of ['bare', 'snowy'] as const) {
          const key = `RockPool_${archetype}_${snowState}`;
          const mesh = pools.rootGroup.getObjectByName(key) as THREE.InstancedMesh;
          m.set(key, mesh.count);
        }
      }
      return m;
    };

    pools.sync(
      {
        ...baseState,
        activeStageId: 'sunny-blue',
        trailWindow: beforeForkWindow,
        entities: { ...baseState.entities, hazards: sharedHazards },
      },
      0.5,
      emptyProvider,
    );
    const beforeCounts = snapshotPools();
    let beforeBoulder = 0;
    let beforeSpiky = 0;
    for (const [k, v] of beforeCounts) {
      if (BOULDER_ROCK_ARCHETYPES.some((a) => k.startsWith(`RockPool_${a}_`))) beforeBoulder += v;
      if (SPIKY_ROCK_ARCHETYPES.some((a) => k.startsWith(`RockPool_${a}_`))) beforeSpiky += v;
    }
    expect(beforeBoulder).toBe(3);
    expect(beforeSpiky).toBe(2);

    // Cross the fork into icy-black: segment 10 moves to prev, segment 12 becomes curr (seg 11 absent -> falls back to activeStageId)
    const afterForkWindowSameSegs: TrailWindowView = {
      prev: makeSegStub(10, 'prev', 'sunny-blue'),
      curr: makeSegStub(12, 'curr', 'icy-black'),
      nextLeft: null,
      nextCenter: null,
      nextRight: null,
    };
    const sameSegsHazards = {
      ...sharedHazards,
      count: 4,
      segmentIds: new Int32Array([10, 10, 12, 12]),
      posX: new Float32Array([-3.0, 3.0, 12.0, 18.0]),
      posY: new Float32Array([-2.0, -4.0, -30.0, -34.0]),
      posZ: new Float32Array([-18.0, -28.0, -140.0, -155.0]),
    };
    pools.sync(
      {
        ...baseState,
        activeStageId: 'sunny-blue',
        trailWindow: beforeForkWindow,
        entities: { ...baseState.entities, hazards: sameSegsHazards },
      },
      0.5,
      emptyProvider,
    );
    const sameSegsBefore = snapshotPools();
    pools.sync(
      {
        ...baseState,
        activeStageId: 'icy-black',
        trailWindow: afterForkWindowSameSegs,
        entities: { ...baseState.entities, hazards: sameSegsHazards },
      },
      0.5,
      emptyProvider,
    );
    expect(snapshotPools()).toEqual(sameSegsBefore);

    // Unknown segmentId falls back safely to activeStageId
    pools.sync(
      {
        ...baseState,
        activeStageId: 'icy-black',
        trailWindow: afterForkWindowSameSegs,
        entities: {
          ...baseState.entities,
          hazards: {
            ...sameSegsHazards,
            count: 1,
            defIds: ['boulder_small'],
            segmentIds: new Int32Array([9999]),
          },
        },
      },
      0.5,
      emptyProvider,
    );
    const unknownFallbackCounts = snapshotPools();
    let fallbackSpiky = 0;
    for (const [k, v] of unknownFallbackCounts) {
      if (SPIKY_ROCK_ARCHETYPES.some((a) => k.startsWith(`RockPool_${a}_`))) fallbackSpiky += v;
    }
    expect(fallbackSpiky).toBe(1);

    tracker.disposeAll();
    sim.dispose();

    // End-to-end SkiSimulation traversal across a real fork into a spiky black stage firing FORK_ENTERED
    let spikyForkSim: SkiSimulation | null = null;
    let spikySide: 'left' | 'right' = 'right';
    for (let s = 1; s <= 32; s++) {
      const candidate = new SkiSimulation({ seed: s, startStageId: 'sunny-blue' });
      const win = candidate.getState().trailWindow;
      const leftId = win.nextLeft?.stageId;
      const rightId = win.nextRight?.stageId;
      if (leftId === 'icy-black' || leftId === 'blizzard-ridge') {
        spikyForkSim = candidate;
        spikySide = 'left';
        break;
      }
      if (rightId === 'icy-black' || rightId === 'blizzard-ridge') {
        spikyForkSim = candidate;
        spikySide = 'right';
        break;
      }
      candidate.dispose();
    }
    expect(spikyForkSim).not.toBeNull();
    const realSim = spikyForkSim!;

    const rTracker = new GraphicsTracker();
    const rGfx = new GraphicsUtils(rTracker);
    const rMats = createSharedToonMaterials(rGfx);
    const rOutline = createSmoothOutlineMaterial(rGfx);
    const rAssets = createProceduralMeshAssets(rGfx);
    const rBbMat = new THREE.MeshBasicMaterial();
    rGfx.markAsCache(rBbMat, 'RealForkBbMat');
    const rBbQuad = createBillboardQuadGeometry(rGfx);
    const rPools = new InstancePools(rGfx, rMats, rOutline, rBbMat, rBbQuad, rAssets);
    const rScenery = new SceneryCellStreamer({ halfExtentCells: 3 });

    let forkEventStage = '';
    realSim.eventBus.on('FORK_ENTERED', (ev) => {
      forkEventStage = ev.newStageId;
    });

    const realBefore = realSim.getState();
    const currSeg = realBefore.trailWindow.curr;
    const forkMeta = currSeg.fork;
    const targetBranch =
      spikySide === 'left' ? realBefore.trailWindow.nextLeft! : realBefore.trailWindow.nextRight!;

    // Populate scenery + pools prior to crossing the fork
    for (let f = 0; f < 25 && (f === 0 || rScenery.queuedCellCount > 0); f++) {
      rScenery.step(
        realBefore.trailWindow,
        realBefore.mountainField,
        realBefore.currSkier.posX,
        realBefore.currSkier.posZ,
        0,
        -1,
        50,
      );
    }
    rPools.sync(realBefore, 1, rScenery);
    expect(realBefore.activeStageId).toBe('sunny-blue');

    // Place skier smoothly inside the chosen spiky branch past the prune threshold and step FORK_ENTERED
    const fwdX = -Math.sin(forkMeta.seamYawRad);
    const fwdZ = -Math.cos(forkMeta.seamYawRad);
    const rightX = Math.cos(forkMeta.seamYawRad);
    const rightZ = -Math.sin(forkMeta.seamYawRad);
    const lateralDir = spikySide === 'left' ? -1 : 1;
    const branchX = forkMeta.seamWorldX + fwdX * 48 + rightX * lateralDir * 14;
    const branchZ = forkMeta.seamWorldZ + fwdZ * 48 + rightZ * lateralDir * 14;
    const branchSample = realSim.sampleSurface(branchX, branchZ, targetBranch.id, 48);
    const mutableReal = realBefore as unknown as {
      currSkier: {
        posX: number;
        posY: number;
        posZ: number;
        velX: number;
        velY: number;
        velZ: number;
        headingRad: number;
      };
      surfaceSample: { segmentId: number; s: number };
    };
    mutableReal.currSkier.posX = branchX;
    mutableReal.currSkier.posY = branchSample.groundY;
    mutableReal.currSkier.posZ = branchZ;
    mutableReal.currSkier.headingRad = forkMeta.seamYawRad;
    mutableReal.currSkier.velX = fwdX * 18;
    mutableReal.currSkier.velY = -4;
    mutableReal.currSkier.velZ = fwdZ * 18;
    mutableReal.surfaceSample.segmentId = branchSample.segmentId;
    mutableReal.surfaceSample.s = branchSample.s;

    realSim.savePreviousPoses();
    realSim.step(FIXED_DT, createMutablePlayerIntent());
    expect(forkEventStage).toBe(targetBranch.stageId);

    const realAfter = realSim.getState();
    for (let f = 0; f < 25 && (f === 0 || rScenery.queuedCellCount > 0); f++) {
      rScenery.step(
        realAfter.trailWindow,
        realAfter.mountainField,
        realAfter.currSkier.posX,
        realAfter.currSkier.posZ,
        0,
        -1,
        50,
      );
    }
    rPools.sync(realAfter, 1, rScenery);

    let afterForkTotalRocks = 0;
    for (const archetype of ROCK_ARCHETYPES) {
      for (const snowState of ['bare', 'snowy'] as const) {
        const mesh = rPools.rootGroup.getObjectByName(
          `RockPool_${archetype}_${snowState}`,
        ) as THREE.InstancedMesh;
        const offPisteMesh = rPools.rootGroup.getObjectByName(
          `OffPisteRockPool_${archetype}_${snowState}`,
        ) as THREE.InstancedMesh;
        afterForkTotalRocks += mesh.count + offPisteMesh.count;
      }
    }
    expect(afterForkTotalRocks).toBeGreaterThan(0);

    // Every off-piste rock must match authoritative MountainField.evaluateColumn nearestStageId rockStyle
    const colOut = createMountainColumnOut();
    let postForkSpikySceneryCount = 0;
    rScenery.forEachActiveScenery((ox, _oy, oz, item) => {
      if (item.kind !== 'rock') return;
      const wx = ox + item.localX;
      const wz = oz + item.localZ;
      realAfter.mountainField.evaluateColumn(wx, wz, colOut);
      const expectedStyle = resolveStageRockStyle(getStageDef(colOut.nearestStageId));
      if (expectedStyle === 'spiky') {
        expect(SPIKY_ROCK_ARCHETYPES).toContain(item.rockArchetype);
        if (colOut.nearestSegmentId === targetBranch.id) {
          postForkSpikySceneryCount++;
        }
      } else {
        expect(BOULDER_ROCK_ARCHETYPES).toContain(item.rockArchetype);
      }
    });
    expect(postForkSpikySceneryCount).toBeGreaterThan(0);

    // Verify real baked on-piste hazards on prev (sunny-blue) vs curr (spiky black) never mix families
    const extractSegRockHazards = (segId: number) => {
      const src = realAfter.entities.hazards;
      const indices: number[] = [];
      for (let i = 0; i < src.count; i++) {
        const defId = src.defIds[i]!;
        if (src.segmentIds[i] === segId && (defId === 'boulder_small' || defId === 'boulder_large')) {
          indices.push(i);
        }
      }
      const n = indices.length;
      const defIds = indices.map((idx) => src.defIds[idx]!);
      const segmentIds = new Int32Array(n);
      const posX = new Float32Array(n);
      const posY = new Float32Array(n);
      const posZ = new Float32Array(n);
      const normalX = new Float32Array(n);
      const normalY = new Float32Array(n);
      const normalZ = new Float32Array(n);
      const yawRad = new Float32Array(n);
      const scale = new Float32Array(n);
      const radius = new Float32Array(n);
      const height = new Float32Array(n);
      const triggered = new Uint8Array(n);
      for (let k = 0; k < n; k++) {
        const idx = indices[k]!;
        segmentIds[k] = src.segmentIds[idx]!;
        posX[k] = src.posX[idx]!;
        posY[k] = src.posY[idx]!;
        posZ[k] = src.posZ[idx]!;
        normalX[k] = src.normalX[idx]!;
        normalY[k] = src.normalY[idx]!;
        normalZ[k] = src.normalZ[idx]!;
        yawRad[k] = src.yawRad[idx]!;
        scale[k] = src.scale[idx]!;
        radius[k] = src.radius[idx]!;
        height[k] = src.height[idx]!;
        triggered[k] = src.triggered[idx]!;
      }
      return {
        count: n,
        capacity: Math.max(1, n),
        defIds,
        segmentIds,
        posX,
        posY,
        posZ,
        normalX,
        normalY,
        normalZ,
        yawRad,
        scale,
        radius,
        height,
        triggered,
      };
    };

    const countByFamily = (): { boulder: number; spiky: number } => {
      let boulder = 0;
      let spiky = 0;
      for (const a of BOULDER_ROCK_ARCHETYPES) {
        for (const s of ['bare', 'snowy'] as const) {
          boulder += (rPools.rootGroup.getObjectByName(`RockPool_${a}_${s}`) as THREE.InstancedMesh)
            .count;
        }
      }
      for (const a of SPIKY_ROCK_ARCHETYPES) {
        for (const s of ['bare', 'snowy'] as const) {
          spiky += (rPools.rootGroup.getObjectByName(`RockPool_${a}_${s}`) as THREE.InstancedMesh)
            .count;
        }
      }
      return { boulder, spiky };
    };

    const rEmptyProvider: SceneryProvider = {
      sceneryRevision: rScenery.sceneryRevision + 1,
      forEachActiveScenery() {},
    };
    const prevRocks = extractSegRockHazards(currSeg.id);
    const currRocks = extractSegRockHazards(targetBranch.id);
    expect(prevRocks.count).toBeGreaterThan(0);
    expect(currRocks.count).toBeGreaterThan(0);

    rPools.sync(
      { ...realAfter, entities: { ...realAfter.entities, hazards: prevRocks } },
      1,
      rEmptyProvider,
    );
    expect(countByFamily()).toEqual({ boulder: prevRocks.count, spiky: 0 });

    rPools.sync(
      { ...realAfter, entities: { ...realAfter.entities, hazards: currRocks } },
      1,
      rEmptyProvider,
    );
    expect(countByFamily()).toEqual({ boulder: 0, spiky: currRocks.count });

    rScenery.clearAll();
    rTracker.disposeAll();
    realSim.dispose();
  });
});
