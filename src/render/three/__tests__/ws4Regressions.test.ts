import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { EventBus } from '../../../core/eventBus';
import { FIXED_DT } from '../../../core/fixedLoop';
import { clamp } from '../../../core/math';
import {
  createStubEntityPools,
  createStubSegmentView,
  createStubSimState,
  createStubTerrainField,
} from '../../../test/simTestFixtures';
import {
  createMutablePlayerIntent,
  type MountainColumnOut,
  type MountainSampleOut,
  type ReadonlySimState,
  type SegmentLandmarkRequirement,
  type SimEventMap,
  type TerrainDirtyRect,
  type TerrainFieldView,
  type TerrainGridSampleOut,
} from '../../../sim/contracts';
import { SkiSimulation } from '../../../sim/skiSimulation';
import { createBillboardQuadGeometry, createCylindricalBillboardMaterial } from '../billboardMaterial';
import { ClipmapDataStore } from '../clipmapDataStore';
import { ContactShadows, DeliveryChildPlacementCache } from '../contactShadows';
import { DebugOverlay3D } from '../debugOverlay';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils, markAttributeUploadRange } from '../graphicsUtils';
import { InstancePools } from '../instancePools';
import { createProceduralMeshAssets } from '../meshFactory';
import { createSlalomGateAssets } from '../models/slalomGateModel';
import { createSmoothOutlineMaterial } from '../outlineShader';
import { ThreeRenderer } from '../renderer';
import { SceneryCellStreamer } from '../sceneryCellStreamer';
import { SkyDome } from '../skyDome';
import { createCartoonSpriteAtlasTexture } from '../spriteAtlas';
import { TerrainClipmap } from '../terrainClipmap';
import { bindClipmapStoreToMaterial, createSharedToonMaterials } from '../toonMaterials';

function makeDynamicTerrainField(opts: {
  heightFn: (x: number, z: number) => number;
  onPisteFn?: (x: number, z: number) => boolean;
  stageIdFn?: (x: number, z: number) => string;
  getRev?: () => number;
  getDirty?: () => TerrainDirtyRect[];
}): TerrainFieldView {
  const onPisteFn = opts.onPisteFn ?? (() => false);
  const stageIdFn = opts.stageIdFn ?? (() => 'sunny-blue');
  const base = createStubTerrainField({
    evaluateHeight: (wx, wz) => opts.heightFn(wx, wz),
    evaluateColumn: (wx, wz, out: MountainColumnOut) => {
      const h = opts.heightFn(wx, wz);
      const onP = onPisteFn(wx, wz);
      out.heightY = h;
      out.macroY = h;
      out.onPiste = onP;
      out.pisteWeight = onP ? 1 : 0;
      out.dividerMask = 0;
      out.inChasmZone = false;
      out.nearestSignedX = onP ? 0 : 30;
      out.nearestHalfWidth = 14;
      out.nearestStageId = stageIdFn(wx, wz);
      return out;
    },
    evaluate: (wx, wz, out: MountainSampleOut) => {
      const h = opts.heightFn(wx, wz);
      const onP = onPisteFn(wx, wz);
      out.heightY = h;
      out.macroY = h;
      out.normalX = 0;
      out.normalY = 1;
      out.normalZ = 0;
      out.onPiste = onP;
      out.pisteWeight = onP ? 1 : 0;
      out.dividerMask = 0;
      out.inChasmZone = false;
      out.nearestSignedX = onP ? 0 : 30;
      out.nearestHalfWidth = 14;
      out.nearestStageId = stageIdFn(wx, wz);
      return out;
    },
    sampleColumnGrid: (
      originAbsX: number,
      originAbsZ: number,
      cols: number,
      rows: number,
      stepM: number,
      blockOriginY: number,
      out: TerrainGridSampleOut,
    ) => {
      for (let r = 0; r < rows; r++) {
        const z = originAbsZ + r * stepM;
        for (let c = 0; c < cols; c++) {
          const x = originAbsX + c * stepM;
          const idx = r * cols + c;
          const h = opts.heightFn(x, z) - blockOriginY;
          const onP = onPisteFn(x, z);
          out.heights[idx] = h;
          out.macroY[idx] = h;
          out.normals[idx * 3] = 0;
          out.normals[idx * 3 + 1] = 1;
          out.normals[idx * 3 + 2] = 0;
          out.pisteWeight[idx] = onP ? 1 : 0;
          out.iceWeight[idx] = 0;
          out.powderWeight[idx] = onP ? 0 : 1;
          out.dividerMask[idx] = 0;
          out.flowXZ[idx * 2] = 0;
          out.flowXZ[idx * 2 + 1] = -1;
          out.offPisteDist[idx] = onP ? 0 : 16;
          out.primaryStageIdx[idx] = 1;
          out.secondaryStageIdx[idx] = 1;
          out.secondaryStageWeightU8[idx] = 0;
          out.flags[idx] = 0;
        }
      }
    },
  });
  if (opts.getRev) {
    Object.defineProperty(base, 'fieldRevision', { get: opts.getRev });
  }
  if (opts.getDirty) {
    Object.defineProperty(base, 'dirtyRects', { get: opts.getDirty });
  }
  return base;
}

describe('Wave B WS-4 Regression & Performance Invariants', () => {
  it('BUG-REND-01: cascades cold-boot across L0->L1->L2 so 100m teleport never collapses near effectiveRanges', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const store = new ClipmapDataStore(gfx);
    const mats = createSharedToonMaterials(gfx);
    bindClipmapStoreToMaterial(gfx, mats, store);
    const clipmap = new TerrainClipmap(gfx, mats.terrainMaterial, mats.clipmapUniforms);
    const field = makeDynamicTerrainField({ heightFn: () => 0 });

    store.update(field, 0, 0, 0, null);
    clipmap.update(store, 0, 0, 0, 0, 0, null);
    expect(clipmap.effectiveRanges[0]).toBeGreaterThan(0);
    expect(clipmap.effectiveRanges[1]).toBeGreaterThan(0);

    // 100m & 185-190m X jumps: cascade L0->L1->L2->L3 keeps full [24, 56, 116, 240, 640] ranges (0 ring collapse!)
    for (const jumpX of [100, 185, 190, 350]) {
      store.reset();
      store.update(field, 0, 0, 0, null);
      store.update(field, jumpX, 0, 0, null);
      clipmap.update(store, jumpX, 0, 0, 0, 0, null);
      expect(clipmap.effectiveRanges[0]).toBeGreaterThan(20);
      expect(clipmap.effectiveRanges[1]).toBeGreaterThan(50);
      expect(clipmap.effectiveRanges[2]).toBeGreaterThan(100);
      expect(clipmap.effectiveRanges[3]).toBeGreaterThan(200);
    }
    expect(store.getLoadedMinTexelX(1)).toBe(store.getAbsOriginTexelX(1) - 120);

    clipmap.dispose();
    tracker.disposeAll();
  });

  it('BUG-REND-02: invalidates cached SceneryCellStreamer cells on fieldRevision/dirtyRects, ack ordering, and landmark changes', () => {
    const streamer = new SceneryCellStreamer();
    const baseState = createStubSimState();

    let onPisteNow = false;
    let heightNow = 0;
    let rev = 1;
    const dirty: TerrainDirtyRect[] = [];
    const field = makeDynamicTerrainField({
      heightFn: () => heightNow,
      onPisteFn: () => onPisteNow,
      stageIdFn: () => 'powder-bowl',
      getRev: () => rev,
      getDirty: () => dirty,
    });

    for (let i = 0; i < 20; i++) {
      streamer.step(baseState.trailWindow, field, 0, 0, 0, -1, 50);
    }
    expect(streamer.queuedCellCount).toBe(0);
    const revBefore = streamer.sceneryRevision;
    let countBefore = 0;
    streamer.forEachActiveScenery(() => {
      countBefore++;
      return true;
    });
    expect(countBefore).toBeGreaterThan(0);

    // Mutate terrain to onPiste=true + height=15, bump fieldRevision & push dirtyRect
    onPisteNow = true;
    heightNow = 15;
    rev = 2;
    dirty.push({ minAbsX: -300, maxAbsX: 300, minAbsZ: -300, maxAbsZ: 300 });

    // Simulate ThreeRenderer ordering: invalidate BEFORE clipmapStore.ackDirtyRects() clears dirty!
    streamer.invalidateForFieldChange(field);
    dirty.length = 0;

    expect(streamer.queuedCellCount).toBeGreaterThan(0);
    for (let i = 0; i < 20 && streamer.queuedCellCount > 0; i++) {
      streamer.step(baseState.trailWindow, field, 0, 0, 0, -1, 50);
    }
    let countAfter = 0;
    streamer.forEachActiveScenery(() => {
      countAfter++;
      return true;
    });
    expect(streamer.sceneryRevision).toBeGreaterThan(revBefore);
    expect(countAfter).toBe(0);

    // Verify landmark change invalidates overlapping populated cells
    onPisteNow = false;
    rev = 3;
    streamer.invalidateForFieldChange(field);
    for (let i = 0; i < 20 && streamer.queuedCellCount > 0; i++) {
      streamer.step(baseState.trailWindow, field, 0, 0, 0, -1, 50);
    }
    expect(streamer.queuedCellCount).toBe(0);
    const revBeforeLm = streamer.sceneryRevision;
    const newLandmark: SegmentLandmarkRequirement = {
      id: 'lm_new_cabin',
      kind: 'deliveryLandmark',
      segmentId: 99,
      s: 20,
      x: 0,
      worldX: 10,
      worldY: 0,
      worldZ: -30,
      yawRad: 0,
      clearanceRadius: 12,
      visual: { kind: 'procedural', preset: 'cabin', palette: ['#7f4f24'] },
    };
    const nextSegWithLm = createStubSegmentView({ id: 99, landmarks: [newLandmark] });
    const updatedWindow = { ...baseState.trailWindow, nextLeft: nextSegWithLm };
    streamer.step(updatedWindow, field, 0, 0, 0, -1, 50);
    expect(streamer.sceneryRevision).toBeGreaterThan(revBeforeLm);

    // Same-length lookaheadLandmarks replacement at a different position must also invalidate overlapping cells
    const lookA: SegmentLandmarkRequirement = { ...newLandmark, id: 'lm_look_a', worldX: 20, worldZ: -40 };
    const lookB: SegmentLandmarkRequirement = { ...newLandmark, id: 'lm_look_b', worldX: -20, worldZ: -20 };
    const winLookA = { ...updatedWindow, lookaheadLandmarks: [lookA] };
    for (let i = 0; i < 20; i++) streamer.step(winLookA, field, 0, 0, 0, -1, 50);
    expect(streamer.queuedCellCount).toBe(0);
    const revBeforeSwap = streamer.sceneryRevision;
    const winLookB = { ...updatedWindow, lookaheadLandmarks: [lookB] };
    streamer.step(winLookB, field, 0, 0, 0, -1, 50);
    expect(streamer.sceneryRevision).toBeGreaterThan(revBeforeSwap);
  });

  it('BUG-REND-03: GraphicsTracker.releaseMaterial uses acquired texture snapshot when mat.map is swapped', () => {
    const tracker = new GraphicsTracker();
    const texA = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const texB = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    let disposedA = false;
    let disposedB = false;
    texA.addEventListener('dispose', () => { disposedA = true; });
    texB.addEventListener('dispose', () => { disposedB = true; });

    const mat = new THREE.MeshBasicMaterial({ map: texA });
    tracker.acquireMaterial(mat, 'TestMat');
    tracker.acquireTexture(texB, 'SharedTexB');

    mat.map = texB;
    tracker.releaseMaterial(mat);

    expect(disposedA).toBe(true);
    expect(disposedB).toBe(false);
    expect(tracker.getTextureRefCount(texA)).toBe(0);
    expect(tracker.getTextureRefCount(texB)).toBe(1);
    tracker.disposeAll();
  });

  it('BUG-REND-04: GraphicsTracker.assignMaterial and assignGeometry safely track unregistered objects without leaks', () => {
    const tracker = new GraphicsTracker();
    const geoA = new THREE.BoxGeometry();
    const geoB = new THREE.BoxGeometry();
    const matA = new THREE.MeshBasicMaterial();
    const matB = new THREE.MeshBasicMaterial();
    const mesh = new THREE.Mesh(geoA, matA);

    tracker.assignMaterial(mesh, matB);
    expect(tracker.isTracked(mesh)).toBe(true);
    tracker.assignGeometry(mesh, geoB);
    tracker.disposeObject(mesh);

    expect(tracker.getMaterialRefCount(matB)).toBe(0);
    expect(tracker.getGeometryRefCount(geoB)).toBe(0);
    expect(tracker.getStats().activeObjects).toBe(0);

    const geoC = new THREE.BoxGeometry();
    const geoD = new THREE.BoxGeometry();
    const matC = new THREE.MeshBasicMaterial();
    const mesh2 = new THREE.Mesh(geoC, matC);
    tracker.assignGeometry(mesh2, geoD);
    expect(tracker.isTracked(mesh2)).toBe(true);
    tracker.disposeObject(mesh2);
    expect(tracker.getGeometryRefCount(geoD)).toBe(0);
    expect(tracker.getMaterialRefCount(matC)).toBe(0);
    expect(tracker.getStats().activeObjects).toBe(0);

    geoA.dispose();
    matA.dispose();
    geoC.dispose();
    tracker.disposeAll();
  });

  it('BUG-REND-05: InstancePools.sync uses passed override camera forward for Golden Glow culling and bear flipX', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const atlasTex = createCartoonSpriteAtlasTexture(gfx);
    const bbMat = createCylindricalBillboardMaterial(gfx, atlasTex, mats.sharedUniforms, false);
    const bbGeo = createBillboardQuadGeometry(gfx);
    const assets = createProceduralMeshAssets(gfx);
    const pools = new InstancePools(gfx, mats, outlineMat, bbMat, bbGeo, assets);
    const scenery = new SceneryCellStreamer();

    const entities = createStubEntityPools({
      presents: {
        count: 1,
        capacity: 1,
        defIds: ['present_common'],
        segmentIds: new Int32Array([1]),
        posX: new Float32Array([0]),
        posY: new Float32Array([0.5]),
        posZ: new Float32Array([20]), // behind simCamera (-Z), ahead of overrideCam (+Z)
        normalX: new Float32Array([0]),
        normalY: new Float32Array([1]),
        normalZ: new Float32Array([0]),
        bobPhase: new Float32Array([0]),
        collected: new Uint8Array([0]),
      },
      creatures: {
        count: 1,
        capacity: 1,
        defIds: ['bear_patrol'],
        segmentIds: new Int32Array([1]),
        prevPosX: new Float32Array([0]),
        prevPosY: new Float32Array([0]),
        prevPosZ: new Float32Array([10]),
        posX: new Float32Array([0]),
        posY: new Float32Array([0]),
        posZ: new Float32Array([10]),
        normalX: new Float32Array([0]),
        normalY: new Float32Array([1]),
        normalZ: new Float32Array([0]),
        prevHeadingRad: new Float32Array([-Math.PI * 0.5]),
        headingRad: new Float32Array([-Math.PI * 0.5]),
        groundY: new Float32Array([0]),
        stateCode: new Uint8Array([0]),
        stateTimer: new Float32Array([0]),
        telegraphProgress: new Float32Array([0]),
        radius: new Float32Array([1.2]),
      },
    });
    const simState = createStubSimState({
      goldenGlowRemainingSec: 5.0,
      prevCamera: { posX: 0, posY: 4, posZ: 6, lookAtX: 0, lookAtY: 1, lookAtZ: -16, rollRad: 0, minHorizontalFovDeg: 66, speedFovBoostDeg: 0 },
      currCamera: { posX: 0, posY: 4, posZ: 6, lookAtX: 0, lookAtY: 1, lookAtZ: -16, rollRad: 0, minHorizontalFovDeg: 66, speedFovBoostDeg: 0 },
      entities,
    });

    const camPosZ = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
    camPosZ.position.set(0, 4, 0);
    camPosZ.lookAt(0, 1, 25);
    camPosZ.updateMatrixWorld();

    pools.sync(simState, 1, scenery, camPosZ, 1 / 60);
    const glowHaloMesh = pools.rootGroup.children.find((c) => c.name.includes('Halo')) as THREE.InstancedMesh;
    const charMesh = pools.rootGroup.children.find((c) => c.name === 'CharacterBillboardPool') as THREE.InstancedMesh;
    const uvAttr = charMesh.geometry.getAttribute('aUvRect') as THREE.InstancedBufferAttribute;
    expect(glowHaloMesh.count).toBeGreaterThan(0);
    const uScalePosZ = uvAttr.getZ(0);

    const camNegZ = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
    camNegZ.position.set(0, 4, 25);
    camNegZ.lookAt(0, 1, 0);
    camNegZ.updateMatrixWorld();
    pools.sync(simState, 1, scenery, camNegZ, 1 / 60);
    const uScaleNegZ = uvAttr.getZ(0);
    expect(Math.sign(uScalePosZ)).toBe(-Math.sign(uScaleNegZ));

    tracker.disposeAll();
  });

  it('BUG-REND-06: ThreeRenderer shifts cameraOverride on WORLD_REBASED, sanitizes NaN, and restores pose on clearCameraOverride', () => {
    const bus = new EventBus<SimEventMap>();
    const renderer = new ThreeRenderer(null, bus, undefined, { headless: true });

    const simState0 = createStubSimState({
      prevCamera: { posX: 2, posY: 6, posZ: 12, lookAtX: 0, lookAtY: 1, lookAtZ: -10, rollRad: 0, minHorizontalFovDeg: 66, speedFovBoostDeg: 0 },
      currCamera: { posX: 2, posY: 6, posZ: 12, lookAtX: 0, lookAtY: 1, lookAtZ: -10, rollRad: 0, minHorizontalFovDeg: 66, speedFovBoostDeg: 0 },
    });
    renderer.sync(simState0, 1, 0);
    expect(renderer.camera.position.z).toBeCloseTo(12, 4);

    renderer.setCameraOverride(10, 5, 10, 0, 0, 0, 50);
    expect(renderer.camera.position.z).toBeCloseTo(10, 4);

    renderer.setCameraOverride(Number.NaN, 5, 10, Number.POSITIVE_INFINITY, 0, 0, 50);
    expect(Number.isFinite(renderer.camera.position.x)).toBe(true);
    expect(renderer.camera.position.x).toBeCloseTo(10, 4);

    bus.emit('WORLD_REBASED', {
      rebaseCount: 1,
      deltaX: 0,
      deltaY: 0,
      deltaZ: -128,
      totalOffsetX: 0,
      totalOffsetY: 0,
      totalOffsetZ: -128,
    });
    const simState1 = createStubSimState({
      rebase: { rebaseCount: 1, offsetX: 0, offsetY: 0, offsetZ: -128 },
    });
    renderer.sync(simState1, 1, 0);
    expect(renderer.camera.position.z).toBeCloseTo(138, 4);

    renderer.clearCameraOverride();
    expect(renderer.camera.position.x).toBeCloseTo(2, 4);
    expect(renderer.camera.position.z).toBeCloseTo(140, 4);

    renderer.dispose();
  });

  it('BUG-REND-07 & slalom dedup: outlineShader and SlalomGateOutlineMaterial share cofactor inverse-transpose instanced normals', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const baseOutline = createSmoothOutlineMaterial(gfx);
    const slalom = createSlalomGateAssets(gfx, shared, baseOutline);

    for (const mat of [baseOutline, slalom.outlineMaterial]) {
      expect(mat.vertexShader).not.toContain('localNorm = instanceMatrix * localNorm;');
      expect(mat.vertexShader).toContain('cross(instBasis[1], instBasis[2])');
      expect(mat.vertexShader).toContain('detSign');
      expect(mat.vertexShader).toContain('length(viewN) > 1e-5');
    }
    expect(slalom.outlineMaterial.fragmentShader).toBe(baseOutline.fragmentShader);
    tracker.disposeAll();
  });

  it('BUG-REND-08: DebugOverlay3D ringMat uses white 0xffffff so instanceColor is not double-tinted', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const overlay = new DebugOverlay3D(gfx);
    const rings = overlay.rootGroup.getObjectByName('DebugDeliveryRings') as THREE.InstancedMesh;
    const mat = rings.material as THREE.MeshBasicMaterial;

    expect(mat.color.getHex()).toBe(0xffffff);
    tracker.disposeAll();
  });

  it('BUG-REND-09: ClipmapDataStore.ingestDirtyRects drains stale dirtyQueue entries on full terrain reset', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const store = new ClipmapDataStore(gfx);
    let rev = 1;
    let dirty: TerrainDirtyRect[] = [];
    const field = makeDynamicTerrainField({
      heightFn: () => 0,
      getRev: () => rev,
      getDirty: () => dirty,
    });

    store.update(field, 0, 0, 0, null);
    rev = 2;
    dirty = [{ minAbsX: -120, maxAbsX: 120, minAbsZ: -120, maxAbsZ: 120 }];
    store.update(field, 0, 0, 0, null, 0.01);
    expect(store.queuedDirtyRectCount).toBeGreaterThan(0);

    rev = 3;
    dirty = [];
    store.update(field, 0, 0, 0, null, 0.01);
    expect(store.queuedDirtyRectCount).toBe(0);
    tracker.disposeAll();
  });

  it('BUG-REND-10: GraphicsUtils.cloneObject preserves customDepthMaterial, customDistanceMaterial, userData, and instanceColor.normalized', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const geo = new THREE.BoxGeometry();
    const mat = new THREE.MeshBasicMaterial();
    const depthMat = new THREE.MeshDepthMaterial();
    const distMat = new THREE.MeshDistanceMaterial();
    const mesh = gfx.createMesh(geo, mat, 'SrcMesh');
    mesh.customDepthMaterial = depthMat;
    mesh.customDistanceMaterial = distMat;
    mesh.userData.customTag = 42;

    const cloned = gfx.cloneObject(mesh) as THREE.Mesh;
    expect(cloned.customDepthMaterial).toBe(depthMat);
    expect(cloned.customDistanceMaterial).toBe(distMat);
    expect(cloned.userData.customTag).toBe(42);
    cloned.userData.customTag = 99;
    expect(mesh.userData.customTag).toBe(42);

    const inst = gfx.createInstancedMesh(geo, mat, 4, 'SrcInst');
    inst.customDepthMaterial = depthMat;
    inst.instanceColor = new THREE.InstancedBufferAttribute(new Uint8Array(12), 3, true);
    const clonedInst = gfx.cloneObject(inst) as THREE.InstancedMesh;
    expect(clonedInst.customDepthMaterial).toBe(depthMat);
    expect(clonedInst.instanceColor?.normalized).toBe(true);
    expect(clonedInst.instanceColor?.array).toBeInstanceOf(Uint8Array);

    depthMat.dispose();
    distMat.dispose();
    tracker.disposeAll();
  });

  it('BUG-REND-11: flushStreaming exits immediately when contextLost and dispose() cleans tracker before renderer.dispose()', () => {
    const bus = new EventBus<SimEventMap>();
    const renderer = new ThreeRenderer(null, bus, undefined, { headless: true });
    const simState = createStubSimState();

    (renderer as unknown as { contextLost: boolean }).contextLost = true;
    const res = renderer.flushStreaming(simState, 7);
    expect(res.steps).toBe(0);

    const order: string[] = [];
    const origShadowDispose = renderer.dirLight.shadow.dispose.bind(renderer.dirLight.shadow);
    const origTrackerDispose = renderer.tracker.disposeAll.bind(renderer.tracker);
    renderer.dirLight.shadow.dispose = () => {
      order.push('shadow');
      origShadowDispose();
    };
    renderer.tracker.disposeAll = () => {
      order.push('tracker');
      origTrackerDispose();
    };
    (renderer as unknown as { renderer: unknown }).renderer = {
      domElement: {
        removeEventListener: () => undefined,
        parentElement: null,
      },
      dispose: () => {
        order.push('renderer');
      },
    };
    renderer.dispose();
    expect(order).toEqual(['shadow', 'tracker', 'renderer']);
  });

  it('BUG-REND-12 & PERF-REND-08: TerrainClipmap emits patches near-to-far with partial upload ranges, and SkyDome uses early-Z far plane', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const store = new ClipmapDataStore(gfx);
    const mats = createSharedToonMaterials(gfx);
    bindClipmapStoreToMaterial(gfx, mats, store);
    const clipmap = new TerrainClipmap(gfx, mats.terrainMaterial, mats.clipmapUniforms);
    const field = makeDynamicTerrainField({ heightFn: () => 0 });

    store.update(field, 0, 0, 0, null);
    clipmap.update(store, 0, 0, 0, 0, 0, null);

    const count = clipmap.mesh.count;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(512);
    const firstDist = Math.hypot(
      clipmap.patchWorldArray[0]!,
      clipmap.patchWorldArray[2]!,
    );
    const lastBase = (count - 1) * 4;
    const lastDist = Math.hypot(
      clipmap.patchWorldArray[lastBase]!,
      clipmap.patchWorldArray[lastBase + 2]!,
    );
    expect(firstDist).toBeLessThan(lastDist);
    expect(clipmap.patchWorldAttr.updateRanges).toEqual([{ start: 0, count: count * 4 }]);
    expect(clipmap.patchTexAttr.updateRanges).toEqual([{ start: 0, count: count * 4 }]);

    const skyDome = new SkyDome(gfx, scene);
    expect(skyDome.mesh.renderOrder).toBe(1000);
    expect(skyDome.material.depthTest).toBe(true);
    expect(skyDome.material.depthFunc).toBe(THREE.LessEqualDepth);
    expect(skyDome.material.depthWrite).toBe(false);
    expect(skyDome.material.vertexShader).toContain('vec4(clipPos.xy, clipPos.w, clipPos.w)');

    skyDome.dispose();
    clipmap.dispose();
    tracker.disposeAll();
  });

  it('PERF-REND-01/03/04: hoists GL batch state (1 getParameter per batch, 0 on rebase), skips pre-boot reanchor uploads, and shrinks Y bounds on Z scroll', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const store = new ClipmapDataStore(gfx);

    let getParamCalls = 0;
    let pixelStoreCalls = 0;
    let texSubCalls = 0;
    const sentinel = { id: 999 };
    let boundTex: unknown = sentinel;
    const props = new WeakMap<object, Record<string, unknown>>();
    let nextId = 1;
    let contextLost = false;
    const gl = {
      TEXTURE_2D_ARRAY: 0x8c1a,
      TEXTURE_BINDING_2D_ARRAY: 0x8c1d,
      UNPACK_ALIGNMENT: 0x0cf5,
      UNPACK_FLIP_Y_WEBGL: 0x9240,
      UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
      UNPACK_ROW_LENGTH: 0x0cf2,
      UNPACK_IMAGE_HEIGHT: 0x806e,
      UNPACK_SKIP_PIXELS: 0x0cf4,
      UNPACK_SKIP_ROWS: 0x0cf3,
      UNPACK_SKIP_IMAGES: 0x806d,
      RED: 0x1903,
      RGBA: 0x1908,
      FLOAT: 0x1406,
      UNSIGNED_BYTE: 0x1401,
      isContextLost: () => contextLost,
      getParameter: () => { getParamCalls++; return boundTex; },
      pixelStorei: () => { pixelStoreCalls++; },
      bindTexture: (_t: number, tex: unknown) => { boundTex = tex; },
      texSubImage3D: () => { texSubCalls++; },
    };
    const mockRenderer = {
      getContext: () => gl,
      properties: {
        get(obj: object) {
          let p = props.get(obj);
          if (!p) { p = {}; props.set(obj, p); }
          return p;
        },
      },
      initTexture(tex: THREE.Texture) {
        (mockRenderer.properties.get(tex) as Record<string, unknown>).__webglTexture = { id: nextId++ };
      },
    } as unknown as THREE.WebGLRenderer;

    // Terrain has a +400m spike at z=-24 (so anchor at z=0 is 0m), flat 0m for z <= -40
    const field = makeDynamicTerrainField({
      heightFn: (_x, z) => (Math.abs(z + 24) < 10 ? 400 : 0),
    });

    store.update(field, 0, 0, 0, mockRenderer, 50);
    expect(store.getLayerMaxRelY(0)).toBeGreaterThan(350);

    // Multi-strip refinement in ONE update() call must hoist getParameter & pixelStorei ONCE and restore binding
    getParamCalls = 0; pixelStoreCalls = 0; texSubCalls = 0;
    store.update(field, 0, 0, 0, mockRenderer, 50);
    expect(texSubCalls).toBeGreaterThan(8);
    expect(getParamCalls).toBe(1);
    expect(pixelStoreCalls).toBe(8);
    expect(boundTex).toBe(sentinel);

    // Full teleport + >2048m vertical jump skips redundant pre-boot reanchor height uploads (20 uploads, not 25)
    getParamCalls = 0; pixelStoreCalls = 0; texSubCalls = 0;
    store.update(field, 0, -2500, -1200, mockRenderer, 50);
    expect(texSubCalls).toBe(20);
    expect(getParamCalls).toBe(1);
    expect(boundTex).toBe(sentinel);

    // Scroll L0 cleanly past the +400m peak at z=-24 -> Y bounds shrink back to flat 0m!
    store.reset();
    store.update(field, 0, 0, 0, mockRenderer, 50);
    expect(store.getLayerMaxRelY(0)).toBeGreaterThan(350);
    for (let z = -8; z >= -220; z -= 8) {
      for (let step = 0; step < 30 && (step === 0 || store.pendingWorkCount > 0); step++) {
        store.update(field, 0, 0, z, mockRenderer, 50);
      }
    }
    expect(store.getLayerMaxRelY(0)).toBeLessThan(30);

    // Drain any remaining L1..L4 refinement at z=-220 before asserting 0 GL calls on steady frame
    for (let step = 0; step < 300 && (step === 0 || store.pendingWorkCount > 0); step++) {
      store.update(field, 0, 0, -220, mockRenderer, 50);
    }
    expect(store.pendingWorkCount).toBe(0);
    getParamCalls = 0; pixelStoreCalls = 0; texSubCalls = 0;
    store.update(field, 0, 0, -220, mockRenderer, 50);
    expect(getParamCalls).toBe(0);
    expect(pixelStoreCalls).toBe(0);
    expect(texSubCalls).toBe(0);

    // Lost WebGL context must skip all GL calls cleanly without throwing or mutating state
    contextLost = true;
    store.reset();
    getParamCalls = 0; pixelStoreCalls = 0; texSubCalls = 0;
    store.update(field, 0, 0, 0, mockRenderer, 50);
    expect(getParamCalls).toBe(0);
    expect(pixelStoreCalls).toBe(0);
    expect(texSubCalls).toBe(0);
    contextLost = false;

    tracker.disposeAll();
  });

  it('PERF-REND-02/07 & PERF-ENT-07: shares DeliveryChildPlacementCache (0 steady terrain evals) and skips static InstancePools uploads when unchanged', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const atlasTex = createCartoonSpriteAtlasTexture(gfx);
    const bbMat = createCylindricalBillboardMaterial(gfx, atlasTex, mats.sharedUniforms, false);
    const bbGeo = createBillboardQuadGeometry(gfx);
    const assets = createProceduralMeshAssets(gfx);
    const pools = new InstancePools(gfx, mats, outlineMat, bbMat, bbGeo, assets);
    const shadows = new ContactShadows(gfx);
    const scenery = new SceneryCellStreamer();
    const childCache = new DeliveryChildPlacementCache();

    let evalHeightCalls = 0;
    let evaluateCalls = 0;
    const baseField = makeDynamicTerrainField({ heightFn: (x, z) => x * 0.05 + z * 0.02 });
    const trackedField: TerrainFieldView = {
      ...baseField,
      evaluateHeight(x: number, z: number) {
        evalHeightCalls++;
        return baseField.evaluateHeight(x, z);
      },
      evaluate(x: number, z: number, out: MountainSampleOut) {
        evaluateCalls++;
        return baseField.evaluate(x, z, out);
      },
    };

    const zoneDefIds = ['village_plaza', 'village_plaza'];
    const hazardDefIds = ['boulder_small', 'pine_tree'];
    const hazardRadius = new Float32Array([1, 1]);
    const presentNormalX = new Float32Array([0]);
    const entities = createStubEntityPools({
      deliveryZones: {
        count: 2,
        capacity: 2,
        defIds: zoneDefIds,
        segmentIds: new Int32Array([1, 1]),
        posX: new Float32Array([-4, 4]),
        posY: new Float32Array([0, 0]),
        posZ: new Float32Array([-20, -40]),
        yawRad: new Float32Array([0, 0.2]),
        radius: new Float32Array([8, 8]),
        deliveredCount: new Uint8Array([0, 0]),
        active: new Uint8Array([1, 1]),
        celebratingTimer: new Float32Array([0, 0]),
      },
      hazards: {
        count: 2,
        capacity: 2,
        defIds: hazardDefIds,
        segmentIds: new Int32Array([1, 1]),
        posX: new Float32Array([2, -2]),
        posY: new Float32Array([0, 0]),
        posZ: new Float32Array([-15, -18]),
        normalX: new Float32Array([0, 0]),
        normalY: new Float32Array([1, 1]),
        normalZ: new Float32Array([0, 0]),
        yawRad: new Float32Array([0, 0]),
        scale: new Float32Array([1, 1]),
        radius: hazardRadius,
        height: new Float32Array([1, 5]),
        triggered: new Uint8Array([0, 0]),
      },
      presents: {
        count: 1,
        capacity: 1,
        defIds: ['present_common'],
        segmentIds: new Int32Array([1]),
        posX: new Float32Array([1]),
        posY: new Float32Array([0.5]),
        posZ: new Float32Array([-12]),
        normalX: presentNormalX,
        normalY: new Float32Array([1]),
        normalZ: new Float32Array([0]),
        bobPhase: new Float32Array([0]),
        collected: new Uint8Array([0]),
      },
    });
    const simState = createStubSimState({ mountainField: trackedField, entities });

    // Frame 1 populates multi-child cache (2 village_plaza * 3 = 6 children) & static pools
    shadows.sync(simState as ReadonlySimState, 1, childCache);
    const evalsAfterShadows = evaluateCalls;
    const evalHAfterShadows = evalHeightCalls;
    pools.sync(simState as ReadonlySimState, 1, scenery, undefined, 1 / 60, childCache);
    expect(childCache.count).toBe(6);
    expect(evalHAfterShadows).toBe(2); // 1 per multi-child zone (never duplicated in InstancePools)
    // InstancePools reused ContactShadows' cache -> 0 duplicate terrain evals even on Frame 1!
    expect(evaluateCalls).toBe(evalsAfterShadows);
    expect(evalHeightCalls).toBe(evalHAfterShadows);

    const dynBb = pools.rootGroup.getObjectByName('DynamicBillboardPool') as THREE.InstancedMesh;
    const dynBbVerBefore = dynBb.instanceMatrix.version;
    evalHeightCalls = 0;
    evaluateCalls = 0;

    // Frame 2 (steady): 0 terrain evals across BOTH ContactShadows & InstancePools,
    // 0 uploads for unchanged static hazards, and single-entry partial updateRanges on shadows!
    shadows.sync(simState as ReadonlySimState, 1, childCache);
    pools.sync(simState as ReadonlySimState, 1, scenery, undefined, 1 / 60, childCache);

    expect(evalHeightCalls).toBe(0);
    expect(evaluateCalls).toBe(0);
    expect(dynBb.instanceMatrix.version).toBe(dynBbVerBefore);
    expect(shadows.instancedMesh.instanceMatrix.updateRanges).toHaveLength(1);
    expect(shadows.instancedMesh.instanceMatrix.updateRanges[0]!.count).toBe(
      shadows.instancedMesh.count * 16,
    );

    // Dirty-tracking sensitivity: same-length/first-char defId swap (boulder_small -> boulder_large) + radius change
    const rockMeshes: THREE.InstancedMesh[] = [];
    pools.rootGroup.traverse((o) => {
      if (o instanceof THREE.InstancedMesh && o.name.startsWith('RockPool_') && !o.name.endsWith('_Outline')) {
        rockMeshes.push(o);
      }
    });
    const rockVersBefore = rockMeshes.map((m) => m.instanceMatrix.version);
    hazardDefIds[0] = 'boulder_large';
    hazardRadius[0] = 3;
    pools.sync(simState as ReadonlySimState, 1, scenery, undefined, 1 / 60, childCache);
    expect(rockMeshes.some((m, i) => m.instanceMatrix.version !== rockVersBefore[i])).toBe(true);

    // DeliveryZone defId swap (village_plaza -> child_solo) refreshes childCount (6 -> 4)
    zoneDefIds[0] = 'child_solo';
    shadows.sync(simState as ReadonlySimState, 1, childCache);
    expect(childCache.count).toBe(4);

    // Present normal mutation invalidates cached present shadow normal
    evalHeightCalls = 0; evaluateCalls = 0;
    presentNormalX[0] = 0.5;
    shadows.sync(simState as ReadonlySimState, 1, childCache);
    expect(evaluateCalls).toBeGreaterThan(0);

    // markAttributeUploadRange unions pending prefix [0, 32) with suffix [16, 32) before render clears updateRanges
    const testAttr = new THREE.InstancedBufferAttribute(new Float32Array(64), 16);
    markAttributeUploadRange(testAttr, 0, 32);
    markAttributeUploadRange(testAttr, 16, 16);
    expect(testAttr.updateRanges).toHaveLength(1);
    expect(testAttr.updateRanges[0]).toEqual({ start: 0, count: 32 });
    testAttr.clearUpdateRanges();
    markAttributeUploadRange(testAttr, 16, 16);
    expect(testAttr.updateRanges[0]).toEqual({ start: 16, count: 16 });

    tracker.disposeAll();
  });

  it('SceneryCellStreamer is stale-while-revalidate across field/landmark invalidations, pruning, and floating-origin rebases', () => {
    let clockMs = 0;
    const streamer = new SceneryCellStreamer({
      halfExtentCells: 2,
      nowMs: () => {
        clockMs += 1.0;
        return clockMs;
      },
    });
    const baseState = createStubSimState();

    let rev = 1;
    let ox = 0;
    let oz = 0;
    const dirty: TerrainDirtyRect[] = [];
    const field = makeDynamicTerrainField({
      heightFn: () => 0,
      onPisteFn: () => false,
      stageIdFn: () => 'powder-bowl',
      getRev: () => rev,
      getDirty: () => dirty,
    });
    Object.defineProperty(field, 'originOffsetX', { get: () => ox });
    Object.defineProperty(field, 'originOffsetZ', { get: () => oz });

    const countActiveItems = (): number => {
      let n = 0;
      streamer.forEachActiveScenery(() => {
        n++;
        return true;
      });
      return n;
    };

    const readFirstItem = (): [number, number, number] => {
      let x = 0;
      let y = 0;
      let z = 0;
      streamer.forEachActiveScenery((ix, iy, iz, item) => {
        x = ix + item.localX;
        y = iy + item.localY;
        z = iz + item.localZ;
        return false;
      });
      return [x, y, z];
    };

    const baseLook: SegmentLandmarkRequirement = {
      id: 'lm_look_rebase',
      kind: 'deliveryLandmark',
      segmentId: 77,
      s: 0,
      x: 0,
      worldX: 12.3,
      worldY: 0,
      worldZ: -45.7,
      yawRad: 0,
      clearanceRadius: 5,
      visual: { kind: 'procedural', preset: 'cabin', palette: ['#7f4f24'] },
    };
    const winWithLook = { ...baseState.trailWindow, lookaheadLandmarks: [baseLook] };

    // 1. Populate all cells cleanly (1 cell per step under 0.5 ms budget)
    for (let i = 0; i < 40 && (i === 0 || streamer.queuedCellCount > 0); i++) {
      streamer.step(winWithLook, field, 0, 0, 0, -1, 0.5);
    }
    expect(streamer.queuedCellCount).toBe(0);
    const totalCells = streamer.activeCellCount;
    const initialCount = countActiveItems();
    expect(totalCells).toBe(25);
    expect(initialCount).toBeGreaterThan(50);

    // 2. Full field invalidation preserves ALL cached trees while rebuilding 1 cell per frame
    rev = 2;
    dirty.push({ minAbsX: -300, maxAbsX: 300, minAbsZ: -300, maxAbsZ: 300 });
    streamer.invalidateForFieldChange(field);
    dirty.length = 0;
    expect(streamer.queuedCellCount).toBe(totalCells);
    expect(countActiveItems()).toBe(initialCount);

    let drainedSteps = 0;
    while (streamer.queuedCellCount > 0 && drainedSteps < totalCells + 5) {
      streamer.step(winWithLook, field, 0, 0, 0, -1, 0.5);
      drainedSteps++;
      expect(countActiveItems()).toBe(initialCount);
    }
    expect(drainedSteps).toBe(totalCells);
    expect(streamer.queuedCellCount).toBe(0);

    // 3. Duplicate field + landmark invalidations never double-count pendingCellCount
    rev = 3;
    dirty.push({ minAbsX: -300, maxAbsX: 300, minAbsZ: -300, maxAbsZ: 300 });
    streamer.invalidateForFieldChange(field);
    dirty.length = 0;
    expect(streamer.queuedCellCount).toBe(totalCells);

    const overlappingSeg = createStubSegmentView({
      id: 99,
      landmarks: [{ ...baseLook, id: 'lm_overlap', worldX: 10, worldZ: -30, clearanceRadius: 200 }],
    });
    const winOverlap = { ...winWithLook, nextLeft: overlappingSeg };
    streamer.step(winOverlap, field, 0, 0, 0, -1, 0.5);
    expect(streamer.queuedCellCount).toBe(totalCells - 1);

    // 4. handleWorldRebased translates populated-but-dirty cached cells cleanly
    const beforeRebase = readFirstItem();
    streamer.handleWorldRebased(16, -32, -128);
    expect(countActiveItems()).toBeGreaterThan(0);
    const afterRebase = readFirstItem();
    expect(afterRebase[0]).toBeCloseTo(beforeRebase[0] - 16, 5);
    expect(afterRebase[1]).toBeCloseTo(beforeRebase[1] + 32, 5);
    expect(afterRebase[2]).toBeCloseTo(beforeRebase[2] + 128, 5);

    // 5. Pruning dirty-but-populated cells drains queuedCellCount cleanly back to 0
    for (let i = 0; i < 60 && streamer.queuedCellCount > 0; i++) {
      streamer.step(winOverlap, field, 1200, -1200, 0, -1, 0.5);
    }
    expect(streamer.queuedCellCount).toBe(0);

    // 6. Quantized lookSig prevents spurious invalidation across fractional floating-origin rebases
    const revBeforeShift = streamer.sceneryRevision;
    const dx = 128.1;
    const dz = -128.3;
    ox = dx;
    oz = dz;
    const shiftedLook: SegmentLandmarkRequirement = {
      ...baseLook,
      worldX: baseLook.worldX - dx,
      worldZ: baseLook.worldZ - dz,
    };
    const shiftedWin = { ...winOverlap, lookaheadLandmarks: [shiftedLook] };
    streamer.step(shiftedWin, field, 1200 - dx, -1200 - dz, 0, -1, 0.5);
    expect(streamer.queuedCellCount).toBe(0);
    expect(streamer.sceneryRevision).toBe(revBeforeShift);
  });

  it('keeps off-piste trees visible without sudden drops after passing through a fork gate', () => {
    let clockMs = 0;
    const sim = new SkiSimulation({
      seed: 1337,
      startStageId: 'powder-bowl',
      gameMode: 'endless',
      progressiveDifficulty: false,
    });
    const renderer = new ThreeRenderer(null, sim.eventBus, undefined, {
      headless: true,
      nowMs: () => {
        clockMs += 0.5;
        return clockMs;
      },
    });
    const intent = createMutablePlayerIntent();

    try {
      // Drain initial clipmap and scenery streaming cleanly
      for (let f = 0; f < 120; f++) {
        renderer.sync(sim.getState(), 1, FIXED_DT, 50);
        if (
          renderer.clipmapStore.pendingWorkCount === 0 &&
          renderer.sceneryStreamer.queuedCellCount === 0
        ) {
          break;
        }
      }

      const staticBb = renderer.scene.getObjectByName(
        'StaticSceneryBillboardPool',
      ) as THREE.InstancedMesh;
      expect(staticBb).toBeDefined();
      expect(staticBb.count).toBeGreaterThan(50);

      const startFieldRev = sim.getState().mountainField.fieldRevision;
      let prevCount = staticBb.count;
      let sawTopologyAdvance = false;
      let framesAfterRev = 0;

      for (let frame = 0; frame < 3000; frame++) {
        const st0 = sim.getState();
        const targetX = st0.trailWindow.curr.sampleSafeX(st0.surfaceSample.s + 14);
        const downhillYaw = Math.atan2(
          -st0.surfaceSample.tangentX,
          -st0.surfaceSample.tangentZ,
        );
        const desiredYaw = downhillYaw - clamp((targetX - st0.surfaceSample.x) * 0.065, -0.55, 0.55);
        let headingErr = desiredYaw - st0.currSkier.headingRad;
        while (headingErr > Math.PI) headingErr -= Math.PI * 2;
        while (headingErr < -Math.PI) headingErr += Math.PI * 2;
        intent.steer = clamp(-headingErr * 2.2, -1, 1);

        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
        const st = sim.getState();
        renderer.sync(st, 1, FIXED_DT, 5);

        const currCount = staticBb.count;
        expect(
          currCount,
          `frame ${frame} (fieldRev ${st.mountainField.fieldRevision}, dist ${st.distanceM.toFixed(1)}m) dropped from ${prevCount} to ${currCount}`,
        ).toBeGreaterThanOrEqual(prevCount * 0.75);
        prevCount = currCount;

        if (st.mountainField.fieldRevision > startFieldRev) {
          sawTopologyAdvance = true;
          framesAfterRev++;
          if (framesAfterRev >= 30) {
            break;
          }
        }
      }

      expect(sawTopologyAdvance).toBe(true);
      expect(framesAfterRev).toBeGreaterThanOrEqual(30);
    } finally {
      renderer.dispose();
      sim.dispose();
    }
  });
});
