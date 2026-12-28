import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  SNOW_BRIDGE_ARCH_CAMBER_M,
  SNOW_BRIDGE_ARCH_DROP_M,
  SNOW_BRIDGE_DEF_ID,
  SNOW_BRIDGE_LENGTH_M,
  SNOW_BRIDGE_SUSPENSION_CAMBER_M,
  SNOW_BRIDGE_WIDTH_M,
} from '../../../content/hazards';
import { EventBus } from '../../../core/eventBus';
import { FIXED_DT } from '../../../core/fixedLoop';
import {
  createMutablePlayerIntent,
  DECK_SURFACE_PACKED,
  SNOW_BRIDGE_APRON_LENGTH_M,
  SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
  type SimEventMap,
} from '../../../sim/contracts';
import { EntityPools } from '../../../sim/entityPools';
import { SkiSimulation } from '../../../sim/skiSimulation';
import {
  createStubSimState,
  createStubTerrainField,
} from '../../../test/simTestFixtures';
import { ContactShadows } from '../contactShadows';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import {
  buildSuspensionBridgeGeometry,
  buildTimberArchBridgeGeometry,
  createSnowBridgeAssets,
  SNOW_BRIDGE_ATLAS_TILES,
} from '../models/snowBridgeModel';
import { ThreeRenderer } from '../renderer';
import { evaluateSkierSurface, createSkierSurfaceEvalOut } from '../skierRagdoll';
import { createSharedToonMaterials } from '../toonMaterials';

describe('Render: RideableDeckPool, ContactShadows, SkierRagdoll & 0 GPU Leaks', () => {
  it('maintains 0 GPU leaks across ThreeRenderer headless lifecycles with both crevasse bridge designs', () => {
    let nowSec = 0;
    const bus = new EventBus<SimEventMap>();
    const renderer = new ThreeRenderer(null, bus, undefined, {
      headless: true,
      nowMs: () => nowSec * 1000,
      nowSec: () => nowSec,
    });

    const sim = new SkiSimulation({
      seed: 3180,
      startStageId: 'granite-gorge',
      gameMode: 'endless',
      forkMode: 'lock',
      progressiveDifficulty: false,
    });
    const intent = createMutablePlayerIntent();

    for (const [bridgeStyle, poolName] of [
      ['suspension', 'SuspensionBridgePool'],
      ['arch', 'ArchBridgePool'],
    ] as const) {
      sim.reset(3180, 'skier_fox', {
        gameMode: 'endless',
        startStageId: 'granite-gorge',
        forkMode: 'lock',
        progressiveDifficulty: false,
        terrainExperiment: { kind: 'crevasse', crossing: 'bridge', bridgeStyle, offsetX: -4.8 },
      });
      sim.seekFeatureForQA('terrain-feature');
      intent.pushOff = true;
      sim.step(FIXED_DT, intent);
      intent.pushOff = false;

      for (let frame = 0; frame < 8; frame++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
        nowSec += FIXED_DT;
        renderer.sync(sim.getState(), 1.0, FIXED_DT, 4.0, false);
      }

      const bridgeMesh = renderer.scene.getObjectByName(poolName) as THREE.InstancedMesh | undefined;
      const bridgeOutline = renderer.scene.getObjectByName(`${poolName}_Outline`) as THREE.InstancedMesh | undefined;

      expect(bridgeMesh, poolName).toBeDefined();
      expect(bridgeOutline, `${poolName}_Outline`).toBeDefined();
      expect(bridgeMesh!.frustumCulled).toBe(false);
      expect(bridgeMesh!.castShadow).toBe(true);
      expect(bridgeMesh!.receiveShadow).toBe(true);
      expect(bridgeOutline!.frustumCulled).toBe(false);
      expect(bridgeOutline!.castShadow).toBe(false);
      expect(bridgeMesh!.count).toBe(1);
      expect(bridgeOutline!.count).toBe(1);
    }

    sim.dispose();

    // Advance age > 20s and assert exact 0 GPU leaks against live scene
    nowSec += 25;
    const leakReport = renderer.runLeakCheck(20, true);
    expect(leakReport.totalLeaks).toBe(0);

    renderer.dispose();
    const afterStats = renderer.getStats().graphics;
    expect(afterStats.activeObjects).toBe(0);
    expect(afterStats.activeGeometries).toBe(0);
    expect(afterStats.activeMaterials).toBe(0);
    expect(afterStats.activeTextures).toBe(0);
  });

  it('projects ContactShadows and SkierRagdoll surface onto RideableDeckPool decks above deep gorges', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const contactShadows = new ContactShadows(gfx);

    const pools = new EntityPools();
    pools.decks.add(
      SNOW_BRIDGE_DEF_ID,
      1,
      0,
      0,
      0,
      0,
      0,
      SNOW_BRIDGE_WIDTH_M,
      SNOW_BRIDGE_LENGTH_M,
      SNOW_BRIDGE_ARCH_DROP_M,
      SNOW_BRIDGE_APRON_LENGTH_M,
      SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
      DECK_SURFACE_PACKED,
    );
    pools.presents.add('gift_classic', 1, 0, 0, 0, 0, 0, 1, 0);

    const gorgeField = createStubTerrainField({
      evaluateHeight: () => -11.5,
      evaluate: (_wx, _wz, out) => {
        out.heightY = -11.5;
        out.macroY = -11.5;
        out.normalX = 0;
        out.normalY = 1;
        out.normalZ = 0;
        return out;
      },
    });

    const simState = createStubSimState({
      mountainField: gorgeField,
      entities: pools,
    });

    // 1. ContactShadows projects present shadow onto deckY (y ≈ 0), NOT -11.5 m gorge floor
    contactShadows.sync(simState, 1.0);
    expect(contactShadows.instancedMesh.count).toBe(2); // skier + 1 present
    const mat = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    contactShadows.instancedMesh.getMatrixAt(1, mat);
    pos.setFromMatrixPosition(mat);
    expect(pos.y).toBeGreaterThan(-0.1);
    expect(pos.y).toBeLessThan(0.2);

    // 2. SkierRagdoll evaluateSkierSurface reads pools.decks directly
    const surfOut = createSkierSurfaceEvalOut();
    evaluateSkierSurface(0, 0, 0.2, simState, surfOut);
    expect(surfOut.y).toBeCloseTo(0, 3);
    expect(surfOut.normalY).toBeCloseTo(1, 3);

    gfx.disposeObject(contactShadows.instancedMesh);
    tracker.disposeAll();
  });

  it('covers both bridge decks with a continuous snowDeck layer over timber structure and uses toon-snow-bridge-v1', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const materials = createSharedToonMaterials(gfx);
    const assets = createSnowBridgeAssets(gfx, materials);

    try {
      expect(assets.toonMaterial.customProgramCacheKey()).toBe('toon-snow-bridge-v1');

      const hl = SNOW_BRIDGE_LENGTH_M * 0.5;
      const snowTile = SNOW_BRIDGE_ATLAS_TILES.snowDeck;
      const eps = 1e-4;

      for (const [label, geo, camberM] of [
        ['suspension', buildSuspensionBridgeGeometry(), SNOW_BRIDGE_SUSPENSION_CAMBER_M],
        ['arch', buildTimberArchBridgeGeometry(), SNOW_BRIDGE_ARCH_CAMBER_M],
      ] as const) {
        try {
          const pos = geo.getAttribute('position')!;
          const norm = geo.getAttribute('normal')!;
          const uv = geo.getAttribute('uv')!;
          const evalDeckY = (z: number): number => {
            const u = Math.max(-1, Math.min(1, z / hl));
            return camberM * (1 - u * u);
          };

          const coveredSlices = new Set<number>();
          const woodSlices = new Set<number>();
          const triCount = Math.floor(pos.count / 3);

          for (let t = 0; t < triCount; t++) {
            const i0 = t * 3;
            const i1 = i0 + 1;
            const i2 = i0 + 2;
            const cx = (pos.getX(i0) + pos.getX(i1) + pos.getX(i2)) / 3;
            const cy = (pos.getY(i0) + pos.getY(i1) + pos.getY(i2)) / 3;
            const cz = (pos.getZ(i0) + pos.getZ(i1) + pos.getZ(i2)) / 3;
            if (Math.abs(cx) > 2.0 || Math.abs(cz) > hl - 0.5) continue;

            const ny = (norm.getY(i0) + norm.getY(i1) + norm.getY(i2)) / 3;
            const deckY = evalDeckY(cz);
            const sliceIdx = Math.floor((cz + hl) / 1.5);

            if (ny > 0.7 && cy >= deckY - 0.05 && cy <= deckY + 0.25) {
              expect(
                Math.abs(cy - deckY),
                `${label} top surface at z=${cz.toFixed(2)}`,
              ).toBeLessThanOrEqual(0.02);
              for (const vIdx of [i0, i1, i2]) {
                const u = uv.getX(vIdx);
                const v = uv.getY(vIdx);
                expect(
                  u >= snowTile.u0 - eps && u <= snowTile.u1 + eps &&
                  v >= snowTile.v0 - eps && v <= snowTile.v1 + eps,
                  `${label} top vertex UV (${u.toFixed(3)}, ${v.toFixed(3)}) must lie inside snowDeck tile`,
                ).toBe(true);
              }
              coveredSlices.add(sliceIdx);
            } else if (cy < deckY - 0.12 && cy > deckY - 1.2) {
              woodSlices.add(sliceIdx);
            }
          }

          expect(coveredSlices.size, `${label} snow coverage slices`).toBeGreaterThanOrEqual(20);
          expect(woodSlices.size, `${label} under-deck wood slices`).toBeGreaterThanOrEqual(10);
        } finally {
          geo.dispose();
        }
      }
    } finally {
      tracker.disposeAll();
    }

    expect(tracker.checkLeaks(20, true).totalLeaks).toBe(0);
  });
});
