import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  SNOW_BRIDGE_ARCH_DEF_ID,
  SNOW_BRIDGE_ARCH_DROP_M,
  SNOW_BRIDGE_DEF_ID,
  SNOW_BRIDGE_LENGTH_M,
  SNOW_BRIDGE_SUSPENSION_DEF_ID,
  SNOW_BRIDGE_WIDTH_M,
} from '../../../content/hazards';
import { EventBus } from '../../../core/eventBus';
import { FIXED_DT } from '../../../core/fixedLoop';
import {
  createMutablePlayerIntent,
  DECK_SURFACE_PACKED,
  SNOW_BRIDGE_APRON_DROP_M,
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
import { createBillboardQuadGeometry, createCylindricalBillboardMaterial } from '../billboardMaterial';
import { ContactShadows } from '../contactShadows';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { InstancePools } from '../instancePools';
import { createProceduralMeshAssets } from '../meshFactory';
import {
  buildSuspensionBridgeGeometry,
  buildTimberArchBridgeGeometry,
  SNOW_BRIDGE_BASE_DIMS,
} from '../models/snowBridgeModel';
import { createSmoothOutlineMaterial } from '../outlineShader';
import { ThreeRenderer } from '../renderer';
import { evaluateSkierSurface, createSkierSurfaceEvalOut } from '../skierRagdoll';
import { createCartoonSpriteAtlasTexture } from '../spriteAtlas';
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

  it('seats Timber Arch piers deeply in -Y and ±Z, matches -SNOW_BRIDGE_APRON_DROP_M on both bridge aprons, and keeps InstancePools bridge Y scale locked at 1.0', () => {
    const suspensionGeo = buildSuspensionBridgeGeometry();
    const archGeo = buildTimberArchBridgeGeometry();
    const hl = SNOW_BRIDGE_BASE_DIMS.length * 0.5;
    const apronTipZ = hl + SNOW_BRIDGE_APRON_LENGTH_M;

    try {
      // 1. Both suspension and timber arch aprons terminate vertically at -SNOW_BRIDGE_APRON_DROP_M (-0.22 m)
      for (const [label, geo] of [
        ['suspension', suspensionGeo],
        ['arch', archGeo],
      ] as const) {
        const pos = geo.getAttribute('position')!;
        for (const dir of [-1, 1] as const) {
          let maxTipY = -Infinity;
          for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i);
            const y = pos.getY(i);
            const z = pos.getZ(i);
            if (Math.abs(z - dir * apronTipZ) < 0.03 && Math.abs(x) <= SNOW_BRIDGE_BASE_DIMS.width * 0.5 + 0.7 && y > -0.35 && y < 0.05) {
              if (y > maxTipY) maxTipY = y;
            }
          }
          expect(maxTipY, `${label} dir=${dir} apron tip top Y`).toBeCloseTo(
            -SNOW_BRIDGE_APRON_DROP_M,
            3,
          );
        }
      }

      // 2. Timber Arch battered granite piers extend deeply in -Y (<= -14 m) and ±Z (|z| >= 21.5 m)
      archGeo.computeBoundingBox();
      const box = archGeo.boundingBox!;
      expect(box.min.y).toBeLessThanOrEqual(-14.0);
      expect(box.min.z).toBeLessThanOrEqual(-22.0);
      expect(box.max.z).toBeGreaterThanOrEqual(21.5);
    } finally {
      suspensionGeo.dispose();
      archGeo.dispose();
    }

    // 3. InstancePools preserves scale.y === 1.0 even when deck archDrop differs from SNOW_BRIDGE_BASE_DIMS.height
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const atlas = createCartoonSpriteAtlasTexture(gfx);
    const bbMat = createCylindricalBillboardMaterial(gfx, atlas, mats.sharedUniforms, false);
    const bbQuad = createBillboardQuadGeometry(gfx);
    const assets = createProceduralMeshAssets(gfx);
    const instancePools = new InstancePools(gfx, mats, outlineMat, bbMat, bbQuad, assets);
    try {
      const pools = new EntityPools();
      pools.decks.add(
        SNOW_BRIDGE_ARCH_DEF_ID,
        1,
        0,
        0,
        0,
        0,
        -0.3,
        SNOW_BRIDGE_WIDTH_M * 1.1,
        SNOW_BRIDGE_LENGTH_M * 1.05,
        SNOW_BRIDGE_ARCH_DROP_M * 1.6, // intentionally non-default archDrop
        SNOW_BRIDGE_APRON_LENGTH_M,
        SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
        DECK_SURFACE_PACKED,
      );
      pools.decks.add(
        SNOW_BRIDGE_SUSPENSION_DEF_ID,
        1,
        20,
        0,
        0,
        0,
        -0.25,
        SNOW_BRIDGE_WIDTH_M,
        SNOW_BRIDGE_LENGTH_M,
        SNOW_BRIDGE_ARCH_DROP_M * 0.7, // intentionally non-default archDrop
        SNOW_BRIDGE_APRON_LENGTH_M,
        SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
        DECK_SURFACE_PACKED,
      );
      const simState = createStubSimState({ entities: pools });
      instancePools.sync(simState, 1.0, { sceneryRevision: 0, forEachActiveScenery: () => {} });

      const mat = new THREE.Matrix4();
      const pos = new THREE.Vector3();
      const quat = new THREE.Quaternion();
      const scale = new THREE.Vector3();

      const archMesh = instancePools.rootGroup.getObjectByName('ArchBridgePool') as THREE.InstancedMesh;
      expect(archMesh.count).toBe(1);
      archMesh.getMatrixAt(0, mat);
      mat.decompose(pos, quat, scale);
      expect(scale.x).toBeCloseTo(1.1, 4);
      expect(scale.y).toBeCloseTo(1.0, 5);
      expect(scale.z).toBeCloseTo(1.05, 4);

      const suspMesh = instancePools.rootGroup.getObjectByName('SuspensionBridgePool') as THREE.InstancedMesh;
      expect(suspMesh.count).toBe(1);
      suspMesh.getMatrixAt(0, mat);
      mat.decompose(pos, quat, scale);
      expect(scale.x).toBeCloseTo(1.0, 4);
      expect(scale.y).toBeCloseTo(1.0, 5);
      expect(scale.z).toBeCloseTo(1.0, 4);
    } finally {
      gfx.disposeObject(instancePools.rootGroup);
      tracker.disposeAll();
    }
  });
});
