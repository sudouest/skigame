import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SkiTrackPool } from '../../../sim/entityPools';
import { MountainField } from '../../../sim/mountainField';
import { TrailWindow } from '../../../sim/trailWindow';
import {
  createStubSimState,
  createStubSkierPose,
  createStubTerrainField,
} from '../../../test/simTestFixtures';
import { BackpackStack } from '../backpackStack';
import { CarveSprayVfx, MAX_CARVE_SPRAY_PARTICLES } from '../carveSprayVfx';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { createSmoothOutlineMaterial } from '../outlineShader';
import { RescueHelicopter } from '../rescueHelicopter';
import { RP_LEFT_HAND, RP_PELVIS, SkierRagdoll } from '../skierRagdoll';
import { SkierRig } from '../skierRig';
import { SkiTracks } from '../skiTracks';
import { SnowVfx } from '../snowVfx';
import { createSharedToonMaterials } from '../toonMaterials';
import { TossedPresents } from '../tossedPresents';
import { TransitionAngels } from '../transitionAngels';
import { WhiteoutStormVfx } from '../whiteoutStormVfx';

function createTrackPoolStub(capacity: number) {
  return {
    capacity,
    count: 0,
    head: 0,
    posX: new Float32Array(capacity),
    posY: new Float32Array(capacity),
    posZ: new Float32Array(capacity),
    normalX: new Float32Array(capacity),
    normalY: new Float32Array(capacity).fill(1),
    normalZ: new Float32Array(capacity),
    rightX: new Float32Array(capacity).fill(1),
    rightY: new Float32Array(capacity),
    rightZ: new Float32Array(capacity),
    grounded: new Uint8Array(capacity),
    ageSec: new Float32Array(capacity),
  };
}

describe('WS-5B Entity & VFX Regressions (BUG-ENT-01..08, 11 & PERF-ENT-03, 07)', () => {
  it('BUG-ENT-01: SkierRagdoll rescales Verlet prev displacement for substep h (no launch overshoot across 60/120/144 Hz)', () => {
    const simState = createStubSimState({
      mountainField: createStubTerrainField({ evaluateHeight: () => -100 }),
    });
    const initPoints = {
      pelvis: new THREE.Vector3(0, 10, 0),
      chest: new THREE.Vector3(0, 10.72, 0),
      head: new THREE.Vector3(0, 10.96, 0),
      leftFoot: new THREE.Vector3(-0.2, 9.56, 0),
      rightFoot: new THREE.Vector3(0.2, 9.56, 0),
      leftHand: new THREE.Vector3(-0.4, 10.4, 0),
      rightHand: new THREE.Vector3(0.4, 10.4, 0),
      leftSkiQuat: new THREE.Quaternion(),
      rightSkiQuat: new THREE.Quaternion(),
    };

    // 60 Hz step (2 substeps of h = 1/120) — no +34% launch overshoot
    const rag60 = new SkierRagdoll();
    rag60.activate(simState, 1.0, 10, 0, 0, initPoints, 0);
    rag60.step(1 / 60, simState, 1.0, 10 / 60, 10, 0, 0, 0);
    const out60 = rag60.getParticleWorldPosition(RP_PELVIS, new THREE.Vector3());
    const hand60 = rag60.getParticleWorldPosition(RP_LEFT_HAND, new THREE.Vector3());
    const expectedDx60 = 10 / 60;
    expect(out60.x).toBeGreaterThan(expectedDx60 * 0.65);
    expect(out60.x).toBeLessThan(expectedDx60 * 1.15);
    expect(hand60.x - initPoints.leftHand.x).toBeLessThan(expectedDx60 * 1.15);

    // 120 Hz step (1 substep of h = 1/120) — no 2.11x overshoot, and 2x(1/120) matches 1x(1/60)
    const rag120 = new SkierRagdoll();
    rag120.activate(simState, 1.0, 10, 0, 0, initPoints, 0);
    rag120.step(1 / 120, simState, 1.0, 10 / 120, 10, 0, 0, 0);
    const out120 = rag120.getParticleWorldPosition(RP_PELVIS, new THREE.Vector3());
    const expectedDx120 = 10 / 120;
    expect(out120.x).toBeGreaterThan(expectedDx120 * 0.65);
    expect(out120.x).toBeLessThan(expectedDx120 * 1.25);

    rag120.step(1 / 120, simState, 1.0, 10 / 60, 10, 0, 0, 0);
    const out2x120 = rag120.getParticleWorldPosition(RP_PELVIS, new THREE.Vector3());
    expect(Math.abs(out2x120.x - out60.x)).toBeLessThan(0.015);

    // Variable framerate transition (144 Hz -> 60 Hz) matches uniform-dt trajectory over identical elapsed time T
    const dtA = 1 / 144;
    const dtB = 1 / 60;
    const totalT = dtA + dtB;
    const ragVar = new SkierRagdoll();
    ragVar.activate(simState, 1.0, 10, 0, 0, initPoints, 0);
    ragVar.step(dtA, simState, 1.0, 10 * dtA, 10, 0, 0, 0);
    const after144 = ragVar.getParticleWorldPosition(RP_PELVIS, new THREE.Vector3());
    expect(after144.x).toBeGreaterThan((10 * dtA) * 0.65);
    expect(after144.x).toBeLessThan((10 * dtA) * 1.25);
    ragVar.step(dtB, simState, 1.0, 10 * totalT, 10, 0, 0, 0);
    const afterVar = ragVar.getParticleWorldPosition(RP_PELVIS, new THREE.Vector3());

    const ragUniform = new SkierRagdoll();
    ragUniform.activate(simState, 1.0, 10, 0, 0, initPoints, 0);
    for (let k = 1; k <= 3; k++) {
      ragUniform.step(totalT / 3, simState, 1.0, 10 * ((totalT * k) / 3), 10, 0, 0, 0);
    }
    const afterUniform = ragUniform.getParticleWorldPosition(RP_PELVIS, new THREE.Vector3());
    expect(Math.abs(afterVar.x - afterUniform.x)).toBeLessThan(0.02);
    expect(afterVar.x).toBeLessThan(10 * totalT * 1.15);

    // Micro-dt frames (5e-7s, 2e-6s) near ±128 m must leave Verlet velocity intact (no kill or Float32 ULP explosion)
    const farInit = {
      pelvis: new THREE.Vector3(120, 10, 0),
      chest: new THREE.Vector3(120, 10.72, 0),
      head: new THREE.Vector3(120, 10.96, 0),
      leftFoot: new THREE.Vector3(119.8, 9.56, 0),
      rightFoot: new THREE.Vector3(120.2, 9.56, 0),
      leftHand: new THREE.Vector3(119.6, 10.4, 0),
      rightHand: new THREE.Vector3(120.4, 10.4, 0),
      leftSkiQuat: new THREE.Quaternion(),
      rightSkiQuat: new THREE.Quaternion(),
    };
    const ragClean = new SkierRagdoll();
    ragClean.activate(simState, 1.0, 10, 0, 0, farInit, 0);
    ragClean.step(1 / 60, simState, 1.0, 120 + 10 / 60, 10, 0, 0, 0);
    const outClean = ragClean.getParticleWorldPosition(RP_PELVIS, new THREE.Vector3());

    const ragMicro = new SkierRagdoll();
    ragMicro.activate(simState, 1.0, 10, 0, 0, farInit, 0);
    ragMicro.step(5e-7, simState, 1.0, 120, 10, 0, 0, 0);
    ragMicro.step(2e-6, simState, 1.0, 120, 10, 0, 0, 0);
    ragMicro.step(1 / 60, simState, 1.0, 120 + 10 / 60, 10, 0, 0, 0);
    const outMicro = ragMicro.getParticleWorldPosition(RP_PELVIS, new THREE.Vector3());
    expect(outMicro.x).toBeCloseTo(outClean.x, 4);
    expect(outMicro.y).toBeCloseTo(outClean.y, 4);
    expect(outMicro.z).toBeCloseTo(outClean.z, 4);
  });

  it('BUG-ENT-02: SkiTracks suppresses isolated gaps and emits exact zero-area degenerate break quads between disconnected runs', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    try {
      const tracks = new SkiTracks(gfx);
      const base = createStubSimState({ tickCount: 1, elapsedSec: 1.0 });

      // 1. Two isolated grounded points separated by 20 m -> 0 triangles drawn (no 20 m spike!)
      const gapOnlyPool = createTrackPoolStub(16);
      gapOnlyPool.count = 2;
      gapOnlyPool.head = 2;
      gapOnlyPool.posZ[0] = 0;
      gapOnlyPool.grounded[0] = 1;
      gapOnlyPool.ageSec[0] = 0.1;
      gapOnlyPool.posZ[1] = -20;
      gapOnlyPool.grounded[1] = 1;
      gapOnlyPool.ageSec[1] = 0.0;

      tracks.sync(
        { ...base, entities: { ...base.entities, skiTracks: gapOnlyPool } },
        1 / 60,
      );
      expect(tracks.mesh.geometry.drawRange.count).toBe(0);

      // 2. Two continuous grounded runs separated by a 19 m jump gap: [0, -1] and [-20, -21]
      const twoRunsPool = createTrackPoolStub(16);
      twoRunsPool.count = 4;
      twoRunsPool.head = 4;
      twoRunsPool.posZ[0] = 0;
      twoRunsPool.grounded[0] = 1;
      twoRunsPool.posZ[1] = -1;
      twoRunsPool.grounded[1] = 1;
      twoRunsPool.posZ[2] = -20;
      twoRunsPool.grounded[2] = 1;
      twoRunsPool.posZ[3] = -21;
      twoRunsPool.grounded[3] = 1;

      tracks.sync(
        { ...base, tickCount: 2, elapsedSec: 1.05, entities: { ...base.entities, skiTracks: twoRunsPool } },
        1 / 60,
      );

      const drawCount = tracks.mesh.geometry.drawRange.count;
      expect(drawCount).toBe(60); // 6 rows (2 + 2 break + 2) -> 5 quad pairs * 12 indices

      const pos = tracks.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const idxAttr = tracks.mesh.geometry.getIndex()!;
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      const c = new THREE.Vector3();
      const ab = new THREE.Vector3();
      const ac = new THREE.Vector3();
      const cross = new THREE.Vector3();

      let nonZeroAreaTris = 0;
      for (let t = 0; t < drawCount; t += 3) {
        const i0 = idxAttr.getX(t);
        const i1 = idxAttr.getX(t + 1);
        const i2 = idxAttr.getX(t + 2);
        a.fromBufferAttribute(pos, i0);
        b.fromBufferAttribute(pos, i1);
        c.fromBufferAttribute(pos, i2);
        const area = cross.crossVectors(ab.subVectors(b, a), ac.subVectors(c, a)).length() * 0.5;
        const zSpan = Math.max(a.z, b.z, c.z) - Math.min(a.z, b.z, c.z);
        if (zSpan > 6) {
          // Every triangle bridging the 19 m gap MUST have exact zero area!
          expect(area).toBe(0);
        } else if (area > 1e-5) {
          nonZeroAreaTris++;
        }
      }
      // Exactly 2 runs * 2 skis * 2 triangles = 8 visible non-zero triangles (zero spikes!)
      expect(nonZeroAreaTris).toBe(8);
    } finally {
      tracker.disposeAll();
    }
  });

  it('BUG-ENT-03: SkierRig airlift raises arms overhead/forward (-Z) and keeps Badger hanging lantern upright during cheer & airlift', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const rig = new SkierRig(gfx, mats, outlineMat, 'skier_badger');

    try {
      const airliftState = createStubSimState({
        skierId: 'skier_badger',
        skierState: 'airlift',
        currSkier: createStubSkierPose({ grounded: false, speed: 0, velZ: 0 }),
        prevSkier: createStubSkierPose({ grounded: false, speed: 0, velZ: 0 }),
      });
      rig.sync(airliftState, 1, 1 / 60);
      rig.rootGroup.updateMatrixWorld(true);

      const leftArmGroup = rig.rootGroup.getObjectByName('SkierLeftArmGroup') as THREE.Group;
      const rightArmGroup = rig.rootGroup.getObjectByName('SkierRightArmGroup') as THREE.Group;
      const leftTipInUpper = new THREE.Vector3(0, -1, 0).applyEuler(leftArmGroup.rotation);
      const rightTipInUpper = new THREE.Vector3(0, -1, 0).applyEuler(rightArmGroup.rotation);
      // Both arms reach overhead (+Y) and forward (-Z), clear of the +Z backpack
      expect(leftTipInUpper.y).toBeGreaterThan(0.5);
      expect(leftTipInUpper.z).toBeLessThan(-0.6);
      expect(rightTipInUpper.y).toBeGreaterThan(0.5);
      expect(rightTipInUpper.z).toBeLessThan(-0.6);

      // Badger lantern hangs downward (-Y in upperBody space) during airlift instead of flipping upside-down
      const lanternGroup = rig.rootGroup.getObjectByName('SkierBadgerLanternGroup') as THREE.Group;
      const upperBodyGroup = rig.rootGroup.getObjectByName('SkierUpperBodyGroup') as THREE.Group;
      const invUpper = upperBodyGroup.matrixWorld.clone().invert();
      const lanternPivotInUpper = new THREE.Vector3(0, 0, 0)
        .applyMatrix4(lanternGroup.matrixWorld)
        .applyMatrix4(invUpper);
      const lanternBottomInUpper = new THREE.Vector3(0, -0.24, 0)
        .applyMatrix4(lanternGroup.matrixWorld)
        .applyMatrix4(invUpper);
      const lanternDirY = lanternBottomInUpper.y - lanternPivotInUpper.y;
      expect(lanternDirY).toBeLessThan(-0.18);

      // Delivery cheer (from normal skiing, not post-airlift stand-up) also keeps Badger lantern hanging downward
      rig.reset();
      rig.triggerDeliveryCheer();
      const skiState = createStubSimState({
        tickCount: 5,
        skierId: 'skier_badger',
        skierState: 'skiing',
        currSkier: createStubSkierPose({ grounded: true, speed: 15, velZ: -15 }),
        prevSkier: createStubSkierPose({ grounded: true, speed: 15, velZ: -15 }),
      });
      for (let i = 0; i < 16; i++) {
        rig.sync({ ...skiState, tickCount: 6 + i }, 1, 1 / 60);
      }
      expect(rightArmGroup.rotation.x).toBeGreaterThan(1.8);
      rig.rootGroup.updateMatrixWorld(true);
      const invUpperCheer = upperBodyGroup.matrixWorld.clone().invert();
      const cheerPivot = new THREE.Vector3(0, 0, 0)
        .applyMatrix4(lanternGroup.matrixWorld)
        .applyMatrix4(invUpperCheer);
      const cheerBottom = new THREE.Vector3(0, -0.24, 0)
        .applyMatrix4(lanternGroup.matrixWorld)
        .applyMatrix4(invUpperCheer);
      expect(cheerBottom.y - cheerPivot.y).toBeLessThan(-0.16);
    } finally {
      rig.dispose();
      tracker.disposeAll();
    }
  });

  it('BUG-ENT-04: NaN/Infinity frameDtSec and camera.aspect never poison SnowVfx, CarveSprayVfx, BackpackStack, SkierRig, TransitionAngels, RescueHelicopter, TossedPresents, or WhiteoutStormVfx', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const scene = new THREE.Scene();
    const dirLight = new THREE.DirectionalLight();
    const hemiLight = new THREE.HemisphereLight();
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
    cam.position.set(0, 4, 6);
    cam.lookAt(0, 1, -16);
    cam.updateMatrixWorld();

    const snow = new SnowVfx(gfx, scene, dirLight, hemiLight, mats.sharedUniforms);
    const spray = new CarveSprayVfx(gfx, scene);
    const bpAnchor = new THREE.Group();
    const bp = new BackpackStack(gfx, mats, undefined, bpAnchor);
    const tossed = new TossedPresents(gfx, mats);
    const rig = new SkierRig(gfx, mats, outlineMat);
    const angels = new TransitionAngels(gfx, mats.sharedUniforms);
    const heli = new RescueHelicopter(gfx, mats, outlineMat);
    const whiteout = new WhiteoutStormVfx(gfx);

    try {
      const simState = createStubSimState({ tickCount: 1, elapsedSec: 1.0 });

      // 1. SnowVfx
      snow.sync(simState, cam, 1 / 60);
      cam.aspect = Number.NaN;
      snow.sync(simState, cam, Number.NaN);
      snow.sync(simState, cam, 1 / 60);
      expect(Number.isFinite(snow.fog.density)).toBe(true);
      expect(Number.isFinite(snow.snowGpuUniforms.uPortraitScale.value)).toBe(true);
      cam.aspect = 16 / 9;

      // 2. CarveSprayVfx
      const carvingPose = createStubSkierPose({ speed: 20, carveAngleRad: 0.4, grounded: true });
      spray.update(1 / 60, carvingPose, 'powder', 0, cam, 1);
      expect(spray.instancedMesh.count).toBeGreaterThan(0);
      spray.update(Number.NaN, carvingPose, 'powder', Number.NaN, cam, 1);
      const nanCwPose = createStubSkierPose({
        speed: 18,
        carveAngleRad: 0.45,
        grounded: false,
        contactWeight: Number.NaN,
      });
      spray.update(Number.NaN, nanCwPose, 'powder', 0, cam, 1);
      expect(Number.isFinite((spray as unknown as { trueAirSec: number }).trueAirSec)).toBe(true);
      expect(Number.isFinite((spray as unknown as { cushionTimeSec: number }).cushionTimeSec)).toBe(true);
      const idlePose = createStubSkierPose({ speed: 0, carveAngleRad: 0, grounded: false });
      for (let i = 0; i < 120; i++) {
        spray.update(1 / 60, idlePose, 'powder', 0, cam, 1);
      }
      expect(spray.instancedMesh.count).toBe(0);

      // 3. BackpackStack & TossedPresents
      const bpState = createStubSimState({ carriedCount: 1 });
      (bpState.carriedPresentDefIds as string[])[0] = 'gift_common';
      bp.sync(bpState, 1 / 60);
      bp.sync(bpState, Number.NaN);
      expect(Number.isFinite((bp as unknown as { popTimers: Float32Array }).popTimers[0]!)).toBe(true);
      tossed.sync(bpState, Number.NaN);

      // 4. SkierRig timers (including contactWeight: NaN & dt: NaN guards)
      rig.triggerStumble();
      rig.triggerDeliveryCheer();
      const nanCwState = createStubSimState({
        tickCount: 5,
        currSkier: createStubSkierPose({ grounded: false, contactWeight: Number.NaN }),
        prevSkier: createStubSkierPose({ grounded: true, contactWeight: Number.NaN }),
      });
      rig.sync(nanCwState, Number.NaN, Number.NaN);
      expect(Number.isFinite((rig as unknown as { stumbleTimerSec: number }).stumbleTimerSec)).toBe(true);
      expect(Number.isFinite((rig as unknown as { cheerTimerSec: number }).cheerTimerSec)).toBe(true);
      expect(Number.isFinite((rig as unknown as { airTimeSec: number }).airTimeSec)).toBe(true);
      expect(Number.isFinite((rig as unknown as { cushionTimeSec: number }).cushionTimeSec)).toBe(true);
      expect(Number.isFinite((rig as unknown as { groundConformBlend: number }).groundConformBlend)).toBe(true);

      // 5. TransitionAngels, RescueHelicopter & WhiteoutStormVfx
      angels.sync(simState, Number.NaN, Number.NaN, cam, Number.NaN);
      expect(Number.isFinite(angels.currentFrameIndex)).toBe(true);
      heli.sync(simState, Number.NaN, Number.NaN, cam);
      expect(Number.isFinite((heli as unknown as { mainRotorAngleRad: number }).mainRotorAngleRad)).toBe(true);
      whiteout.sync(simState, Number.NaN, Number.NaN);
      expect(Number.isFinite(whiteout.uniforms.uTime.value)).toBe(true);
      expect(Number.isFinite(whiteout.uniforms.uAspect.value)).toBe(true);
    } finally {
      snow.dispose();
      spray.dispose();
      rig.dispose();
      angels.dispose();
      heli.dispose();
      whiteout.dispose();
      tracker.disposeAll();
    }
  });

  it('BUG-ENT-05: SkiTracks grows slotGold for pool capacity > maxSamples and handles reset+refill race cleanly', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    try {
      const tracks = new SkiTracks(gfx, 8); // maxSamples = 8
      const base = createStubSimState({ goldenGlowRemainingSec: 5, tickCount: 10, elapsedSec: 1 });
      const tPool = createTrackPoolStub(16); // capacity 16 > maxSamples 8
      tPool.grounded.fill(1);

      // Fill slots 9..11 while Golden Glow is active
      tPool.count = 3;
      tPool.head = 12;
      for (let i = 9; i < 12; i++) tPool.posZ[i] = -i;

      const glowState = { ...base, entities: { ...base.entities, skiTracks: tPool } };
      tracks.sync(glowState, 1 / 60);
      const dataAttr = tracks.mesh.geometry.getAttribute('aTrackData') as THREE.BufferAttribute;
      expect(dataAttr.getZ(4)).toBeGreaterThan(0.9);

      // Drain liveGold completely over 1.5 s (6 * 0.25 s): slot 10 decays gradually (~0.37), NOT snapped to 0!
      for (let k = 1; k <= 6; k++) {
        tracks.sync(
          { ...glowState, goldenGlowRemainingSec: 0, tickCount: 10 + k, elapsedSec: 1 + k * 0.25 },
          0.25,
        );
      }
      expect(tracks.liveGoldIntensity).toBe(0);
      expect(dataAttr.getZ(4)).toBeGreaterThan(0.2);

      // Non-tick reset + 2 new samples without intermediate sync while glow is active:
      // slots 12..15 must NOT be polluted by bogus delta=6, and slots 0..1 must get exact liveGold
      tPool.count = 2;
      tPool.head = 2;
      tPool.posZ[0] = 0;
      tPool.posZ[1] = -1;
      tracks.sync(
        { ...glowState, goldenGlowRemainingSec: 4, tickCount: 20, elapsedSec: 3.0 },
        0.16,
      );
      const slotGold = (tracks as unknown as { slotGold: Float32Array }).slotGold;
      expect(slotGold.length).toBeGreaterThanOrEqual(16);
      expect(slotGold[12]).toBe(0);
      expect(slotGold[13]).toBe(0);
      expect(slotGold[14]).toBe(0);
      expect(slotGold[15]).toBe(0);
      expect(slotGold[0]).toBeCloseTo(tracks.liveGoldIntensity, 5);
      expect(slotGold[1]).toBeCloseTo(tracks.liveGoldIntensity, 5);

      // 0 -> 1 -> 2 sample stamping during active Golden Glow: sample 0 must receive liveGold on count === 1
      tracks.reset();
      const seqPool = createTrackPoolStub(16);
      seqPool.grounded.fill(1);
      const seqBase = { ...base, entities: { ...base.entities, skiTracks: seqPool } };
      // Frame 0: count = 0, no glow
      tracks.sync({ ...seqBase, goldenGlowRemainingSec: 0, tickCount: 30, elapsedSec: 4.0 }, 1 / 60);
      // Frame 1: count = 1, glow activates mid-fade-in (dt = 0.08 -> liveGold = 0.5)
      seqPool.count = 1;
      seqPool.head = 1;
      seqPool.posZ[0] = 0;
      tracks.sync({ ...seqBase, goldenGlowRemainingSec: 5, tickCount: 31, elapsedSec: 4.08 }, 0.08);
      expect(tracks.liveGoldIntensity).toBeCloseTo(0.5, 4);
      // Frame 2: count = 2, glow finishes fade-in (dt = 0.08 -> liveGold = 1.0)
      seqPool.count = 2;
      seqPool.head = 2;
      seqPool.posZ[1] = -1;
      tracks.sync({ ...seqBase, goldenGlowRemainingSec: 5, tickCount: 32, elapsedSec: 4.16 }, 0.08);
      expect(slotGold[0]).toBeCloseTo(0.5, 4);
      expect(slotGold[1]).toBeCloseTo(1.0, 4);
      expect(dataAttr.getZ(0)).toBeCloseTo(0.5, 4);
      expect(dataAttr.getZ(4)).toBeCloseTo(1.0, 4);
    } finally {
      tracker.disposeAll();
    }
  });

  it('BUG-ENT-06 & BUG-ENT-07: SkierRig skiBankRad is framerate-independent (0 mutation paused) and stumbleTimerSec decays across all states', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const rig60 = new SkierRig(gfx, mats, outlineMat);
    const rig144 = new SkierRig(gfx, mats, outlineMat);

    try {
      const tiltedPaused = createStubSimState({
        paused: true,
        currSkier: createStubSkierPose({ normalX: 0.4, normalY: 0.916, normalZ: 0, grounded: true }),
        prevSkier: createStubSkierPose({ normalX: 0.4, normalY: 0.916, normalZ: 0, grounded: true }),
      });
      rig60.sync(tiltedPaused, 1, 0);
      const bank1 = (rig60 as unknown as { skiBankRad: number }).skiBankRad;
      rig60.sync(tiltedPaused, 1, 0);
      const bank2 = (rig60 as unknown as { skiBankRad: number }).skiBankRad;
      expect(bank2).toBe(bank1);

      // Converge for 0.1 s at 60 Hz (6 steps) vs 144 Hz (~14.4 -> 0.1s exact via 12 steps of 1/120)
      const tiltedActive = createStubSimState({
        tickCount: 1,
        paused: false,
        currSkier: createStubSkierPose({ normalX: 0.4, normalY: 0.916, normalZ: 0, grounded: true }),
        prevSkier: createStubSkierPose({ normalX: 0.4, normalY: 0.916, normalZ: 0, grounded: true }),
      });
      for (let i = 0; i < 6; i++) {
        rig60.sync({ ...tiltedActive, tickCount: 1 + i }, 1, 1 / 60);
      }
      for (let i = 0; i < 12; i++) {
        rig144.sync({ ...tiltedActive, tickCount: 1 + i }, 1, 1 / 120);
      }
      const bank60 = (rig60 as unknown as { skiBankRad: number }).skiBankRad;
      const bank120 = (rig144 as unknown as { skiBankRad: number }).skiBankRad;
      expect(Math.abs(bank60)).toBeGreaterThan(0.1);
      expect(bank120).toBeCloseTo(bank60, 4);

      // BUG-ENT-07: stumbleTimerSec decays cleanly during wipeout, airlift, and angel descent
      rig60.reset();
      rig60.triggerStumble();
      const wipeoutState = createStubSimState({
        skierState: 'wipeout',
        wipeoutTimerSec: 0.5,
        wipeoutDurationSec: 1.0,
      });
      for (let i = 0; i < 30; i++) {
        rig60.sync({ ...wipeoutState, tickCount: 1 + i }, 1, 1 / 60);
      }
      expect((rig60 as unknown as { stumbleTimerSec: number }).stumbleTimerSec).toBe(0);

      rig60.triggerStumble();
      const airliftState = createStubSimState({ skierState: 'airlift' });
      for (let i = 0; i < 30; i++) {
        rig60.sync({ ...airliftState, tickCount: 40 + i }, 1, 1 / 60);
      }
      expect((rig60 as unknown as { stumbleTimerSec: number }).stumbleTimerSec).toBe(0);

      rig60.triggerStumble();
      const baseAngel = createStubSimState({ skierState: 'skiing' });
      const angelState = {
        ...baseAngel,
        campaign: {
          ...baseAngel.campaign,
          transition: {
            ...baseAngel.campaign.transition,
            angelPhase: 'descending' as const,
            angelProgress: 0.5,
          },
        },
      };
      for (let i = 0; i < 30; i++) {
        rig60.sync({ ...angelState, tickCount: 80 + i }, 1, 1 / 60);
      }
      expect((rig60 as unknown as { stumbleTimerSec: number }).stumbleTimerSec).toBe(0);
    } finally {
      rig60.dispose();
      rig144.dispose();
      tracker.disposeAll();
    }
  });

  it('BUG-ENT-08: RescueHelicopter freezes rotors and particles when simState.paused is true even if caller passes non-zero dt', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const heli = new RescueHelicopter(gfx, mats, outlineMat);
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);

    try {
      const pausedAirlift = createStubSimState({
        paused: true,
        airlift: {
          active: true,
          phase: 'transit',
          progress: 0.5,
          phaseProgress: 0.5,
          startX: 0,
          startY: 0,
          startZ: 0,
          targetX: 0,
          targetY: 0,
          targetZ: -10,
          heliX: 0,
          heliY: 12,
          heliZ: -5,
          heliYawRad: 0,
          heliPitchRad: 0,
          heliBankRad: 0,
          cableLengthM: 6,
          flareActive: true,
        },
      });
      const before = (heli as unknown as { mainRotorAngleRad: number }).mainRotorAngleRad;
      heli.sync(pausedAirlift, 1, 0.05, cam);
      const after = (heli as unknown as { mainRotorAngleRad: number }).mainRotorAngleRad;
      expect(after).toBe(before);
      expect(heli.fxMesh.count).toBe(0);
    } finally {
      heli.dispose();
      tracker.disposeAll();
    }
  });

  it('BUG-ENT-11: CarveSprayVfx, RescueHelicopter, and TransitionAngels advance ring overwrite cursors on saturation instead of clobbering index 0', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const scene = new THREE.Scene();
    const spray = new CarveSprayVfx(gfx, scene);
    const heli = new RescueHelicopter(gfx, mats, outlineMat);
    const angels = new TransitionAngels(gfx, mats.sharedUniforms);

    try {
      // 1. CarveSprayVfx
      const spInt = spray as unknown as {
        spawnParticle: (...args: number[]) => void;
        px: Float32Array;
      };
      for (let i = 0; i < MAX_CARVE_SPRAY_PARTICLES; i++) {
        spInt.spawnParticle(i, 0, 0, 0, 0, 0, 1.0, 0.3, 1, 1, 1, 1, 1, 1);
      }
      spInt.spawnParticle(9001, 0, 0, 0, 0, 0, 1.0, 0.3, 1, 1, 1, 1, 1, 1);
      spInt.spawnParticle(9002, 0, 0, 0, 0, 0, 1.0, 0.3, 1, 1, 1, 1, 1, 1);
      spInt.spawnParticle(9003, 0, 0, 0, 0, 0, 1.0, 0.3, 1, 1, 1, 1, 1, 1);
      expect(spInt.px[0]).toBe(9001);
      expect(spInt.px[1]).toBe(9002);
      expect(spInt.px[2]).toBe(9003);

      // 2. RescueHelicopter
      const hInt = heli as unknown as {
        emitParticle: (...args: number[]) => void;
        fxPx: Float32Array;
        fxCount: number;
      };
      for (let i = 0; i < hInt.fxCount; i++) {
        hInt.emitParticle(i, 0, 0, 0, 0, 0, 1.0, 0.5, 1, 1, 1);
      }
      hInt.emitParticle(7001, 0, 0, 0, 0, 0, 1.0, 0.5, 1, 1, 1);
      hInt.emitParticle(7002, 0, 0, 0, 0, 0, 1.0, 0.5, 1, 1, 1);
      expect(hInt.fxPx[0]).toBe(7001);
      expect(hInt.fxPx[1]).toBe(7002);

      // 3. TransitionAngels
      const aInt = angels as unknown as {
        emitParticle: (...args: number[]) => void;
        fxPx: Float32Array;
      };
      for (let i = 0; i < 64; i++) {
        aInt.emitParticle(i, 0, 0, 0, 0, 0, 1.0, 0.3, 1, 1, 1);
      }
      aInt.emitParticle(8001, 0, 0, 0, 0, 0, 1.0, 0.3, 1, 1, 1);
      aInt.emitParticle(8002, 0, 0, 0, 0, 0, 1.0, 0.3, 1, 1, 1);
      expect(aInt.fxPx[0]).toBe(8001);
      expect(aInt.fxPx[1]).toBe(8002);
    } finally {
      spray.dispose();
      heli.dispose();
      angels.dispose();
      tracker.disposeAll();
    }
  });

  it('PERF-ENT-07: SkiTracks skips GPU uploads when paused (0 B) and both SkiTracks & CarveSprayVfx emit bounded updateRanges', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const scene = new THREE.Scene();
    const tracks = new SkiTracks(gfx, 512, undefined, shared.sharedUniforms);
    const spray = new CarveSprayVfx(gfx, scene);
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.25, 500);

    try {
      const pool = new SkiTrackPool(512);
      for (let i = 0; i < 20; i++) {
        pool.pushSample(0, -i * 0.2, -i * 1.1, 0, 1, 0, 1, 0, 0, true);
      }
      const base = createStubSimState({ tickCount: 20, elapsedSec: 1.5 });
      const activeState = { ...base, entities: { ...base.entities, skiTracks: pool } };
      const pausedState = { ...activeState, paused: true };

      const posAttr = tracks.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const dataAttr = tracks.mesh.geometry.getAttribute('aTrackData') as THREE.BufferAttribute;

      tracks.sync(activeState, 1 / 60);
      expect(posAttr.updateRanges.length).toBe(1);
      expect(posAttr.updateRanges[0]!.start).toBe(0);
      expect(posAttr.updateRanges[0]!.count).toBe(20 * 12);
      expect(dataAttr.updateRanges[0]!.count).toBe(20 * 12);

      // Clear ranges & snapshot versions -> paused sync must NOT bump version (0 B GPU upload)
      posAttr.clearUpdateRanges();
      dataAttr.clearUpdateRanges();
      const posVerBefore = posAttr.version;
      const dataVerBefore = dataAttr.version;
      for (let i = 0; i < 10; i++) {
        tracks.sync(pausedState, 0);
      }
      expect(posAttr.version).toBe(posVerBefore);
      expect(dataAttr.version).toBe(dataVerBefore);

      // Paused mid-fade-in Golden Glow (0 < liveGold < 1) must also perform 0 B GPU uploads
      const midGlowActive = {
        ...activeState,
        goldenGlowRemainingSec: 5,
        tickCount: 21,
        elapsedSec: 1.54,
      };
      tracks.sync(midGlowActive, 0.04); // liveGold = 0.25 (strictly between 0 and 1)
      expect(tracks.liveGoldIntensity).toBeGreaterThan(0);
      expect(tracks.liveGoldIntensity).toBeLessThan(1);
      const posVerMid = posAttr.version;
      const dataVerMid = dataAttr.version;
      const midGlowPaused = { ...midGlowActive, paused: true };
      for (let i = 0; i < 10; i++) {
        tracks.sync(midGlowPaused, 0);
      }
      expect(posAttr.version).toBe(posVerMid);
      expect(dataAttr.version).toBe(dataVerMid);

      // CarveSprayVfx emits partial updateRanges matching activeCount
      const carvingPose = createStubSkierPose({ speed: 22, carveAngleRad: 0.45, grounded: true });
      spray.update(1 / 60, carvingPose, 'powder', 0, cam, 1);
      const count = spray.instancedMesh.count;
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThan(MAX_CARVE_SPRAY_PARTICLES);
      expect(spray.instancedMesh.instanceMatrix.updateRanges[0]!.count).toBe(count * 16);
      expect(spray.instancedMesh.instanceColor!.updateRanges[0]!.count).toBe(count * 3);
      const alphaAttr = spray.instancedMesh.geometry.getAttribute('aParticleAlpha') as THREE.BufferAttribute;
      expect(alphaAttr.updateRanges[0]!.count).toBe(count);
    } finally {
      spray.dispose();
      tracker.disposeAll();
    }
  });

  it('PERF-ENT-03: SkierRagdoll wipeout step uses height-only cached queries (0 full evaluate() calls) with bounded query count', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const rig = new SkierRig(gfx, shared, outlineMat, 'skier_fox');
    const win = new TrailWindow(4099, 'blizzard-ridge');
    const mf = new MountainField(win);
    mf.setWorldSeed(4099);

    try {
      let fullEvalCalls = 0;
      let heightCalls = 0;
      const origEval = mf.evaluate.bind(mf);
      const origEvalH = mf.evaluateHeight.bind(mf);
      mf.evaluate = (wx, wz, out, spines) => {
        fullEvalCalls++;
        return origEval(wx, wz, out, spines);
      };
      mf.evaluateHeight = (wx, wz, spines) => {
        heightCalls++;
        return origEvalH(wx, wz, spines);
      };

      const gy = origEvalH(0, -20);
      const baseSki = createStubSimState({
        tickCount: 1,
        elapsedSec: 0.5,
        skierState: 'skiing',
        mountainField: mf,
        trailWindow: win,
        currSkier: createStubSkierPose({ posX: 0, posY: gy, posZ: -20, velZ: -18, speed: 18, groundY: gy }),
        prevSkier: createStubSkierPose({ posX: 0, posY: gy, posZ: -20, velZ: -18, speed: 18, groundY: gy }),
      });
      rig.sync(baseSki, 1, 1 / 60);

      // Step wipeout frame at worst-case dt = 0.05s (6 substeps)
      fullEvalCalls = 0;
      heightCalls = 0;
      const wipeState = {
        ...baseSki,
        tickCount: 2,
        elapsedSec: 0.55,
        skierState: 'wipeout' as const,
        wipeoutTimerSec: 1.0,
        wipeoutDurationSec: 1.2,
      };
      rig.sync(wipeState, 1, 0.05);

      // Zero full 4-tap evaluate() calls during ragdoll, and far fewer than baseline ~275 evals!
      expect(fullEvalCalls).toBe(0);
      expect(heightCalls).toBeLessThan(90);
    } finally {
      rig.dispose();
      tracker.disposeAll();
    }
  });

  it('CarveSprayVfx suppresses micro-hop bursts (<0.12s), fires on >=0.12s jumps, and scales spray by contactWeight', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
    const spray = new CarveSprayVfx(gfx, scene);
    try {
      const groundedIdle = createStubSkierPose({ speed: 18, carveAngleRad: 0, grounded: true, contactWeight: 1 });
      const trueAir = createStubSkierPose({ speed: 18, carveAngleRad: 0, grounded: false, contactWeight: 0 });
      const cushion = createStubSkierPose({ speed: 18, carveAngleRad: 0, grounded: false, contactWeight: 0.5 });

      // 1. Short micro-hop (0.08 s < 0.12 s) suppresses touchdown burst
      spray.update(1 / 60, groundedIdle, 'packed', 0, cam, 1);
      spray.update(0.08, trueAir, 'packed', 0, cam, 1);
      spray.update(1 / 60, groundedIdle, 'packed', 0, cam, 1);
      expect(spray.instancedMesh.count).toBe(0);

      // 2. Real jump (0.16 s >= 0.12 s) + soft powder cushion pass-through (0.10 s) still fires burst on touchdown
      spray.reset();
      spray.update(1 / 60, groundedIdle, 'powder', 0, cam, 1);
      spray.update(0.10, trueAir, 'powder', 0, cam, 1);
      spray.update(0.06, trueAir, 'powder', 0, cam, 1);
      spray.update(0.10, cushion, 'powder', 0, cam, 1);
      spray.update(1 / 60, groundedIdle, 'powder', 0, cam, 1);
      expect(spray.instancedMesh.count).toBeGreaterThan(0);

      // 3. Sustained partial-contact skim (>= 0.25 s at cw=0.5) clears stale air time and suppresses burst
      spray.reset();
      spray.update(1 / 60, groundedIdle, 'powder', 0, cam, 1);
      spray.update(0.10, trueAir, 'powder', 0, cam, 1);
      spray.update(0.06, trueAir, 'powder', 0, cam, 1);
      spray.update(0.10, cushion, 'powder', 0, cam, 1);
      spray.update(0.10, cushion, 'powder', 0, cam, 1);
      spray.update(0.10, cushion, 'powder', 0, cam, 1);
      spray.update(1 / 60, groundedIdle, 'powder', 0, cam, 1);
      expect(spray.instancedMesh.count).toBe(0);

      // 4. Continuous spray remains active at grounded=false, cw=0.6 and scales below cw=1.0
      spray.reset();
      const fullCarve = createStubSkierPose({ speed: 24, carveAngleRad: 0.45, grounded: true, contactWeight: 1 });
      const partialCarve = createStubSkierPose({ speed: 24, carveAngleRad: 0.45, grounded: false, contactWeight: 0.6 });
      spray.update(1 / 60, fullCarve, 'powder', 0, cam, 1);
      const fullCount = spray.instancedMesh.count;
      spray.reset();
      spray.update(1 / 60, partialCarve, 'powder', 0, cam, 1);
      const partialCount = spray.instancedMesh.count;
      expect(partialCount).toBeGreaterThan(0);
      expect(partialCount).toBeLessThan(fullCount);
    } finally {
      spray.dispose();
      tracker.disposeAll();
    }
  });
});
