import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  SNOW_BRIDGE_ARCH_DROP_M,
  SNOW_BRIDGE_DEF_ID,
  SNOW_BRIDGE_LENGTH_M,
  SNOW_BRIDGE_WIDTH_M,
} from '../../../content/hazards';
import { EventBus } from '../../../core/eventBus';
import { FIXED_DT } from '../../../core/fixedLoop';
import {
  createMutablePlayerIntent,
  createOverhangObbSampleOut,
  DECK_SURFACE_PACKED,
  findOverhangContainingPoint,
  OVERHANG_OPEN_SIDE_POS_X,
  SNOW_BRIDGE_APRON_LENGTH_M,
  SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
  TIMBER_SNOW_SHED_DEF_ID,
  TIMBER_SNOW_SHED_DIMS,
  TIMBER_SNOW_SHED_ROOF_RISE_M,
  type SimEventMap,
} from '../../../sim/contracts';
import { EntityPools } from '../../../sim/entityPools';
import { MountainField } from '../../../sim/mountainField';
import { SkiSimulation } from '../../../sim/skiSimulation';
import { TrailWindow } from '../../../sim/trailWindow';
import {
  createStubSimState,
  createStubTerrainField,
} from '../../../test/simTestFixtures';
import { ContactShadows } from '../contactShadows';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { ThreeRenderer } from '../renderer';
import { SceneryCellStreamer } from '../sceneryCellStreamer';
import { evaluateSkierSurface, createSkierSurfaceEvalOut } from '../skierRagdoll';
import {
  SNOW_GPU_STREAK_CACHE_KEY,
  SnowVfx,
} from '../snowVfx';
import { createSharedToonMaterials } from '../toonMaterials';

describe('Phase C Render: Decks, Overhangs, ContactShadows, SnowVfx, SceneryCellStreamer & 0 GPU Leaks', () => {
  it('maintains 0 GPU leaks across ThreeRenderer headless lifecycles with snowBridge, timber_snow_shed, and glacial_ice_arch', () => {
    let nowSec = 0;
    const bus = new EventBus<SimEventMap>();
    const renderer = new ThreeRenderer(null, bus, undefined, {
      headless: true,
      nowMs: () => nowSec * 1000,
      nowSec: () => nowSec,
    });

    const experiments = [
      { kind: 'snowBridge' as const, offsetX: -4.8, withJumpOption: true },
      { kind: 'snowShed' as const },
      { kind: 'iceArch' as const },
    ];

    for (const exp of experiments) {
      const sim = new SkiSimulation({
        seed: 3180,
        startStageId: exp.kind === 'iceArch' ? 'icy-black' : 'granite-gorge',
        gameMode: 'endless',
        forkMode: 'lock',
        progressiveDifficulty: false,
      });
      sim.reset(3180, 'skier_fox', {
        gameMode: 'endless',
        startStageId: exp.kind === 'iceArch' ? 'icy-black' : 'granite-gorge',
        forkMode: 'lock',
        progressiveDifficulty: false,
        terrainExperiment: exp,
      });
      sim.seekFeatureForQA('terrain-feature');
      const intent = createMutablePlayerIntent();
      intent.pushOff = true;
      sim.step(FIXED_DT, intent);
      intent.pushOff = false;

      for (let frame = 0; frame < 8; frame++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
        nowSec += FIXED_DT;
        renderer.sync(sim.getState(), 1.0, FIXED_DT, 4.0, false);
      }

      // Inspect InstancedMesh pool invariants in scene
      const bridgeMesh = renderer.scene.getObjectByName('SnowBridgePool') as THREE.InstancedMesh | undefined;
      const shedBody = renderer.scene.getObjectByName('TimberSnowShedPool') as THREE.InstancedMesh | undefined;
      const shedOutline = renderer.scene.getObjectByName('TimberSnowShedPool_Outline') as THREE.InstancedMesh | undefined;
      const shedGlow = renderer.scene.getObjectByName('TimberSnowShedPool_Glow') as THREE.InstancedMesh | undefined;
      const archBody = renderer.scene.getObjectByName('GlacialIceArchPool') as THREE.InstancedMesh | undefined;
      const archOutline = renderer.scene.getObjectByName('GlacialIceArchPool_Outline') as THREE.InstancedMesh | undefined;
      const archGlow = renderer.scene.getObjectByName('GlacialIceArchPool_Glow') as THREE.InstancedMesh | undefined;

      expect(bridgeMesh).toBeDefined();
      expect(shedBody).toBeDefined();
      expect(archBody).toBeDefined();
      expect(bridgeMesh!.frustumCulled).toBe(false);
      expect(shedBody!.frustumCulled).toBe(false);
      expect(shedBody!.castShadow).toBe(true);
      expect(shedBody!.receiveShadow).toBe(true);
      expect(shedOutline!.castShadow).toBe(false);
      expect(shedGlow!.castShadow).toBe(false);
      expect(archBody!.castShadow).toBe(true);
      expect(archBody!.receiveShadow).toBe(true);
      expect(archOutline!.castShadow).toBe(false);
      expect(archGlow!.castShadow).toBe(false);

      if (exp.kind === 'snowBridge') {
        expect(bridgeMesh!.count).toBe(1);
        expect(shedBody!.count).toBe(0);
        expect(archBody!.count).toBe(0);
      } else if (exp.kind === 'snowShed') {
        expect(shedBody!.count).toBe(1);
        expect(shedGlow!.count).toBe(1);
        expect(archBody!.count).toBe(0);
      } else {
        expect(archBody!.count).toBe(1);
        expect(archGlow!.count).toBe(1);
        expect(shedBody!.count).toBe(0);
      }

      sim.dispose();
    }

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

  it('updates SnowVfx v2 shelter uniforms, compiles shelter GLSL, and suppresses spindrift inside overhang OBBs', () => {
    expect(SNOW_GPU_STREAK_CACHE_KEY).toBe('snow-vfx-gpu-streak-v2');

    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const scene = new THREE.Scene();
    const dirLight = new THREE.DirectionalLight('#fff6d6', 1.15);
    const hemiLight = new THREE.HemisphereLight('#b0e1f8', '#72a3d4', 0.85);
    const snowVfx = new SnowVfx(gfx, scene, dirLight, hemiLight, shared.sharedUniforms);
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.25, 750);
    camera.position.set(0, 3, 4);
    camera.lookAt(0, 2, -20);
    camera.updateMatrixWorld();

    // Verify shader patch emits v2 shelter uniforms & sShelterVis
    const mockShader = {
      uniforms: {} as Record<string, unknown>,
      vertexShader: '#include <uv_pars_vertex>\n#include <begin_vertex>\n#include <project_vertex>',
      fragmentShader: '#include <common>\n#include <map_fragment>',
    };
    const snowMat = snowVfx.instancedMesh.material as THREE.MeshBasicMaterial;
    expect(snowMat.customProgramCacheKey()).toBe('snow-vfx-gpu-streak-v2');
    snowMat.onBeforeCompile(mockShader as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
    expect(mockShader.vertexShader).toContain('uniform float uShelterCount;');
    expect(mockShader.vertexShader).toContain('uniform vec3 uShelterCenter[2];');
    expect(mockShader.vertexShader).toContain('uniform vec4 uShelterTrig[2];');
    expect(mockShader.vertexShader).toContain('uniform vec3 uShelterHalfExtents[2];');
    expect(mockShader.vertexShader).toContain('sShelterVis');

    const pools = new EntityPools();
    pools.overhangs.add(
      TIMBER_SNOW_SHED_DEF_ID,
      1,
      0,
      0,
      -10,
      0,
      -0.18,
      TIMBER_SNOW_SHED_DIMS.halfWidth,
      TIMBER_SNOW_SHED_DIMS.halfLength,
      TIMBER_SNOW_SHED_DIMS.clearanceHeight,
      TIMBER_SNOW_SHED_DIMS.roofThickness,
      TIMBER_SNOW_SHED_DIMS.pillarThickness,
      OVERHANG_OPEN_SIDE_POS_X,
    );

    const flatField = createStubTerrainField({ evaluateHeight: () => 0 });
    const simState = createStubSimState({
      activeStageId: 'blizzard-ridge',
      mountainField: flatField,
      entities: pools,
      activeWeather: {
        profileId: 'weather_blizzard',
        blizzardEnabled: true,
        blizzardIntensity: 1.0,
        snowParticleCount: 160,
        windLateral: 12,
        fogDistanceM: 85,
        blizzardDim: 0.4,
      },
    });

    snowVfx.sync(simState, camera, FIXED_DT, true);
    expect(snowVfx.snowGpuUniforms.uShelterCount.value).toBe(1);
    expect(snowVfx.snowGpuUniforms.uShelterCenter.value[0]!.z).toBeCloseTo(-10, 4);
    expect(snowVfx.snowGpuUniforms.uShelterHalfExtents.value[0]!.x).toBeCloseTo(
      TIMBER_SNOW_SHED_DIMS.halfWidth,
      4,
    );
    expect(snowVfx.snowGpuUniforms.uShelterHalfExtents.value[0]!.y).toBeCloseTo(
      TIMBER_SNOW_SHED_DIMS.clearanceHeight + TIMBER_SNOW_SHED_ROOF_RISE_M * 0.5,
      4,
    );

    snowVfx.flushDeferredSpindrift(simState);
    const sdGeo = snowVfx.spindriftMesh.geometry;
    const alphaAttr = sdGeo.getAttribute('aParticleAlpha') as THREE.InstancedBufferAttribute;
    const mat = new THREE.Matrix4();
    const p = new THREE.Vector3();
    const ohSample = createOverhangObbSampleOut();
    let insideChecked = 0;
    let outsideVisible = 0;
    for (let i = 0; i < snowVfx.spindriftMesh.count; i++) {
      snowVfx.spindriftMesh.getMatrixAt(i, mat);
      p.setFromMatrixPosition(mat);
      const a = alphaAttr.array[i]!;
      if (findOverhangContainingPoint(p.x, p.z, pools.overhangs, ohSample, 0.25, 0.5, 0.5)) {
        insideChecked++;
        expect(a).toBe(0);
      } else if (a > 0.01) {
        outsideVisible++;
      }
    }
    expect(insideChecked).toBeGreaterThan(0);
    expect(outsideVisible).toBeGreaterThan(0);

    // Rebase shift updates live shelter center uniformly
    pools.shiftOrigin(0, 0, -128);
    snowVfx.handleWorldRebased(0, 0, -128);
    camera.position.z += 128;
    camera.updateMatrixWorld();
    snowVfx.sync(simState, camera, FIXED_DT, false);
    expect(snowVfx.snowGpuUniforms.uShelterCenter.value[0]!.z).toBeCloseTo(118, 4);

    snowVfx.dispose();
    tracker.disposeAll();
  });

  it('excludes scenery inside rotated overhang OBB (+1.5 m), invalidates cells on spawn/prune, and stays invariant across 128 m rebases', () => {
    const trailWindow = new TrailWindow(3180, 'granite-gorge');
    trailWindow.reset(3180, 'granite-gorge', {
      forkMode: 'lock',
      terrainExperiment: { kind: 'snowShed' },
    });
    const field = new MountainField(trailWindow);
    const streamer = new SceneryCellStreamer({ halfExtentCells: 3 });

    const pools = new EntityPools();
    // Place an off-piste overhang right in the tree zone (+22 m lateral) with 25 deg yaw
    const ohX = 24;
    const ohZ = -60;
    const ohYaw = 0.44;
    const ohHW = TIMBER_SNOW_SHED_DIMS.halfWidth;
    const ohHL = TIMBER_SNOW_SHED_DIMS.halfLength;

    // 1. Populate cells BEFORE overhang exists
    streamer.step(trailWindow, field, ohX, ohZ, 0, -1, 50, pools.overhangs);
    let preItemsInside = 0;
    const ohTestPools = new EntityPools();
    ohTestPools.overhangs.add(
      TIMBER_SNOW_SHED_DEF_ID,
      trailWindow.curr.id,
      ohX,
      0,
      ohZ,
      ohYaw,
      0,
      ohHW,
      ohHL,
      TIMBER_SNOW_SHED_DIMS.clearanceHeight,
      TIMBER_SNOW_SHED_DIMS.roofThickness,
      TIMBER_SNOW_SHED_DIMS.pillarThickness,
      OVERHANG_OPEN_SIDE_POS_X,
    );
    const ohSample = createOverhangObbSampleOut();
    streamer.forEachActiveScenery((ox, _oy, oz, item) => {
      if (
        findOverhangContainingPoint(
          ox + item.localX,
          oz + item.localZ,
          ohTestPools.overhangs,
          ohSample,
          1.5,
          1.5,
          1.5,
        )
      ) {
        preItemsInside++;
      }
    });
    expect(preItemsInside).toBeGreaterThan(0);

    // 2. Spawn overhang -> checksum detects change, invalidates overlapping 32m cells, clears OBB!
    pools.overhangs.add(
      TIMBER_SNOW_SHED_DEF_ID,
      trailWindow.curr.id,
      ohX,
      0,
      ohZ,
      ohYaw,
      0,
      ohHW,
      ohHL,
      TIMBER_SNOW_SHED_DIMS.clearanceHeight,
      TIMBER_SNOW_SHED_DIMS.roofThickness,
      TIMBER_SNOW_SHED_DIMS.pillarThickness,
      OVERHANG_OPEN_SIDE_POS_X,
    );
    const revBeforeSpawn = streamer.sceneryRevision;
    streamer.step(trailWindow, field, ohX, ohZ, 0, -1, 50, pools.overhangs);
    expect(streamer.sceneryRevision).toBeGreaterThan(revBeforeSpawn);

    let postItemsInside = 0;
    streamer.forEachActiveScenery((ox, _oy, oz, item) => {
      if (
        findOverhangContainingPoint(
          ox + item.localX,
          oz + item.localZ,
          pools.overhangs,
          ohSample,
          1.5,
          1.5,
          1.5,
        )
      ) {
        postItemsInside++;
      }
    });
    expect(postItemsInside).toBe(0);

    // 3. 128 m floating-origin rebase must trigger ZERO cell re-invalidations (queuedCellCount stays 0)
    trailWindow.rebaseOrigin(0, 0, -128);
    field.shiftOrigin(0, 0, -128);
    pools.shiftOrigin(0, 0, -128);
    streamer.handleWorldRebased(0, 0, -128);
    const revAfterRebase = streamer.sceneryRevision;
    streamer.step(trailWindow, field, ohX, ohZ + 128, 0, -1, 50, pools.overhangs);
    expect(streamer.queuedCellCount).toBe(0);
    expect(streamer.sceneryRevision).toBe(revAfterRebase);
  });
});
