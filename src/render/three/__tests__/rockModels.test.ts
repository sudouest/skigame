import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../../../core/eventBus';
import { FIXED_DT } from '../../../core/fixedLoop';
import {
  type ReadonlySimState,
  type SimEvents,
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
  ALPINE_ROCK_ARCHETYPES,
  buildRockGeometry,
  computeHazardRockScale,
  computeOffPisteRockScale,
  computeOffPisteRockSnowChance,
  computeOnPisteRockSnowChance,
  createRockModelAssets,
  LARGE_BOULDER_ARCHETYPES,
  pickHazardRockArchetype,
  pickOffPisteRockArchetype,
  ROCK_ARCHETYPE_METRICS,
  ROCK_ARCHETYPES,
  ROCK_CRAG_ARCHETYPES,
  SMALL_BOULDER_ARCHETYPES,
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
  } else {
    expect(maxY).toBeCloseTo(metrics.canonicalHeight, 3);
    expect(snowVertCount).toBe(0);
  }

  return { vertCount: pos.count, snowVertCount };
}

describe('Stylized Snow-Field Rock Models (6 Archetypes x Bare/Snowy)', () => {
  it('builds 12 watertight CCW geometries with smooth outline normals, distinct silhouettes, and snow-cap contrast', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const assets = createRockModelAssets(gfx);

    expect(ROCK_ARCHETYPES).toHaveLength(6);
    for (const archetype of ROCK_ARCHETYPES) {
      const variant = assets.variants[archetype];
      const bareStats = assertValidRockGeometry(variant.bare, archetype, false);
      const snowyStats = assertValidRockGeometry(variant.snowy, archetype, true);
      expect(snowyStats.vertCount).toBeGreaterThan(bareStats.vertCount);
    }

    // Distinct concept-art height ordering: Spiky Shard tallest, Flat Ledge lowest
    const hSpiky = ROCK_ARCHETYPE_METRICS.spiky_shard.canonicalHeight;
    const hCluster = ROCK_ARCHETYPE_METRICS.shard_cluster.canonicalHeight;
    const hConical = ROCK_ARCHETYPE_METRICS.conical_cluster.canonicalHeight;
    const hBoulder = ROCK_ARCHETYPE_METRICS.large_boulder.canonicalHeight;
    const hRounded = ROCK_ARCHETYPE_METRICS.rounded_stones.canonicalHeight;
    const hLedge = ROCK_ARCHETYPE_METRICS.flat_ledge.canonicalHeight;
    expect(hSpiky).toBeGreaterThan(hCluster);
    expect(hCluster).toBeGreaterThan(hConical);
    expect(hConical).toBeGreaterThan(hBoulder);
    expect(hBoulder).toBeGreaterThan(hRounded);
    expect(hRounded).toBeGreaterThan(hLedge);
    expect(hLedge).toBeLessThan(0.65);

    const standalone = buildRockGeometry('spiky_shard', true, 'StandaloneSpiky');
    expect(standalone.name).toBe('StandaloneSpiky');
    standalone.dispose();

    tracker.disposeAll();
    const stats = tracker.getStats();
    expect(stats.cachedGeometries).toBe(0);
    expect(stats.activeGeometries).toBe(0);
  });

  it('deterministically selects all 6 archetypes, computes monotonic snow probabilities, and preserves 3D aspect ratios', () => {
    const seenHazard = new Set<string>();
    for (let h = 0; h < 16; h++) {
      const small = pickHazardRockArchetype('boulder_small', h);
      const large = pickHazardRockArchetype('boulder_large', h);
      expect(SMALL_BOULDER_ARCHETYPES).toContain(small);
      expect(LARGE_BOULDER_ARCHETYPES).toContain(large);
      seenHazard.add(small);
      seenHazard.add(large);
    }
    expect(seenHazard.size).toBe(6);

    const seenOffPiste = new Set<string>();
    for (let i = 0; i < 8; i++) {
      const roll = i / 8 + 0.01;
      const alpine = pickOffPisteRockArchetype('alpine_rock', roll);
      const crag = pickOffPisteRockArchetype('rock_crag', roll);
      expect(ALPINE_ROCK_ARCHETYPES).toContain(alpine);
      expect(ROCK_CRAG_ARCHETYPES).toContain(crag);
      seenOffPiste.add(alpine);
      seenOffPiste.add(crag);
    }
    expect(seenOffPiste.size).toBe(6);

    // NaN & bounds sanitization
    expect(ALPINE_ROCK_ARCHETYPES).toContain(pickOffPisteRockArchetype('alpine_rock', Number.NaN));
    expect(ROCK_CRAG_ARCHETYPES).toContain(pickOffPisteRockArchetype('rock_crag', 2.5));
    expect(ROCK_CRAG_ARCHETYPES).toContain(pickOffPisteRockArchetype('rock_crag', -1));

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
    for (const archetype of SMALL_BOULDER_ARCHETYPES) {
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
    }
    tracker.disposeAll();
    for (const archetype of LARGE_BOULDER_ARCHETYPES) {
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
    computeOffPisteRockScale('spiky_shard', 0, Number.NaN, scale);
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
    const observedOffPisteArchetypes = new Set<string>();
    scenery.forEachActiveScenery((_ox, _oy, _oz, item) => {
      if (item.kind === 'rock') {
        offPisteRocksTotal++;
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
    expect(observedOffPisteArchetypes.size).toBeGreaterThanOrEqual(4);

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

    const getPoolCounts = (): Map<string, number> => {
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

    const staticOnlyCounts = getPoolCounts();
    let sumStatic = 0;
    for (const c of staticOnlyCounts.values()) sumStatic += c;
    expect(sumStatic).toBe(offPisteRocksTotal);
    expect(MAX_ROCKS_PER_VARIANT).toBeGreaterThan(MAX_STATIC_ROCKS_PER_VARIANT);

    // Add 2 dynamic hazard boulders WITHOUT changing sceneryRevision -> static counts stay preserved
    const twoHazardsState: ReadonlySimState = {
      ...simState,
      entities: {
        ...simState.entities,
        hazards: {
          count: 2,
          capacity: 8,
          defIds: ['boulder_small', 'boulder_large'],
          segmentIds: new Int32Array([1, 1]),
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
    for (const [k, v] of withTwoCounts) {
      expect(v).toBeGreaterThanOrEqual(staticOnlyCounts.get(k)!);
      sumWithTwo += v;
    }
    expect(sumWithTwo).toBe(offPisteRocksTotal + 2);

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
    expect(getPoolCounts().get('RockPool_large_boulder_snowy')).toBe(1);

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
      sim.step(FIXED_DT, { steer: 0, pointerSteerDelta: 0, jumpPressed: false, brake: false });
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
});
