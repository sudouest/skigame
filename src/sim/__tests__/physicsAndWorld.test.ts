import { describe, expect, it } from 'vitest';
import { computeGateHalfSpanM } from '../../content/cameraClearance';
import {
  BASE_CHILD_SLOT_SPREAD_M,
  CAMERA_FRAMING_TUNING,
  CHARACTER_SCALE_TUNING,
  LEGACY_CAMERA_FRAMING_TUNING,
  resolveChildSlotSpreadMultiplier,
} from '../../content/visibilityTuning';
import { getDeliveryZoneDef } from '../../content/deliveryZones';
import { getSkierDef } from '../../content/characters';
import { getHazardDef, getRampDef } from '../../content/hazards';
import { getStageDef } from '../../content/stages';
import type { StageDef } from '../../content/types';
import { FIXED_DT } from '../../core/fixedLoop';
import { degToRad } from '../../core/math';
import { CameraRig, clampLookAtYForSkierFraming } from '../cameraRig';
import {
  createInactiveAirliftState,
  createMountainSampleOut,
  createMutablePlayerIntent,
  createSpineFrameOut,
  createSurfaceSample,
  type MountainColumnOut,
  type MountainSampleOut,
  type SegmentLandmarkRequirement,
  type SpineView,
  type SurfaceQueryView,
  type SurfaceSample,
  type TerrainFieldView,
  type TerrainGridSampleOut,
} from '../contracts';
import { createStubSegmentView, createStubTrailWindow } from '../../test/simTestFixtures';
import { EntityPools, PresentPool, SlalomGatePool } from '../entityPools';
import { LayoutEngine } from '../layoutEngine';
import { JoltContactSolver } from '../physics/joltContactSolver';
import { resolveDefaultPhysicsRuntime } from '../physics/joltRuntime';
import { createMutableSkierPose, createPhysicsStepOutcome, SkiPhysics, type PhysicsStepContext } from '../skiPhysics';
import { SkiSimulation } from '../skiSimulation';
import { TrailSegment } from '../trailSegment';
import { TrailWindow } from '../trailWindow';

describe('SkiPhysics, Entities, Bear, Rebase & CameraRig', () => {
  it('simulates carving, continuous downhill restoring torque without heading teleports, and ski track ring buffer', () => {
    const simFox = new SkiSimulation({ seed: 55, skierId: 'skier_fox' });
    const intent = createMutablePlayerIntent();
    intent.steer = 1; // hard right carve for 60 ticks checking smooth restoring torque
    let maxStepHeadingJump = 0;
    for (let i = 0; i < 60; i++) {
      const preYaw = simFox.getState().currSkier.headingRad;
      simFox.savePreviousPoses();
      simFox.step(FIXED_DT, intent);
      const postYaw = simFox.getState().currSkier.headingRad;
      const stepDelta = Math.abs(
        Math.atan2(Math.sin(postYaw - preYaw), Math.cos(postYaw - preYaw)),
      );
      if (stepDelta > maxStepHeadingJump) maxStepHeadingJump = stepDelta;
    }

    const s1 = simFox.getState();
    const downhillYaw = Math.atan2(-s1.surfaceSample.tangentX, -s1.surfaceSample.tangentZ);
    const delta = Math.abs(
      Math.atan2(
        Math.sin(s1.currSkier.headingRad - downhillYaw),
        Math.cos(s1.currSkier.headingRad - downhillYaw),
      ),
    );
    // Continuous restoring torque smoothly bounds yaw within <= 115 deg with zero snap teleports
    expect(delta).toBeLessThanOrEqual((115 * Math.PI) / 180 + 1e-4);
    expect(maxStepHeadingJump).toBeLessThan((15 * Math.PI) / 180);
    expect(s1.currSkier.speed).toBeGreaterThan(10);
    expect(s1.entities.skiTracks.count).toBeGreaterThan(5);
    simFox.dispose();
  });

  it('reduces lateral ice drift with skier_nutcracker iceGrip perk vs skier_fox and has no invisible fork apex bumper deflection', () => {
    const simFox = new SkiSimulation({ seed: 10, skierId: 'skier_fox' });
    const simNutcracker = new SkiSimulation({ seed: 10, skierId: 'skier_nutcracker' });

    const setIceAndSteer = (sim: SkiSimulation): number => {
      // Set an ice patch directly on the segment so sampleSurface evaluates 'ice'
      const seg = sim.getState().trailWindow.curr as unknown as {
        patches: { s: number; x: number; radiusS: number; radiusX: number; surfaceType: 'ice' }[];
      };
      seg.patches.push({ s: 25, x: 0, radiusS: 40, radiusX: 25, surfaceType: 'ice' });

      const intent = createMutablePlayerIntent();
      intent.steer = 0.8;
      for (let i = 0; i < 45; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }
      const post = sim.getState().currSkier;
      const rightX = Math.cos(post.headingRad);
      const rightZ = -Math.sin(post.headingRad);
      return Math.abs(post.velX * rightX + post.velZ * rightZ);
    };

    const latFox = setIceAndSteer(simFox);
    const latNutcracker = setIceAndSteer(simNutcracker);
    expect(latNutcracker).toBeLessThan(latFox);
    simFox.dispose();
    simNutcracker.dispose();

    // Verify invisible fork apex bumper is removed (zero lateral nudge at seam apex)
    const simBumper = new SkiSimulation({ seed: 10 });
    const curr = simBumper.getState().trailWindow.curr;
    const fork = curr.fork;
    const internal = simBumper.getState() as unknown as {
      currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };
    const rightX = Math.cos(fork.seamYawRad);
    const rightZ = -Math.sin(fork.seamYawRad);
    internal.currSkier.posX = fork.seamWorldX - rightX * 0.4;
    internal.currSkier.posY = fork.seamWorldY;
    internal.currSkier.posZ = fork.seamWorldZ - rightZ * 0.4;
    internal.currSkier.velX = 0;
    internal.currSkier.velY = 0;
    internal.currSkier.velZ = 0;
    internal.surfaceSample.segmentId = curr.id;
    internal.surfaceSample.s = curr.length;

    const zeroIntent = createMutablePlayerIntent();
    simBumper.savePreviousPoses();
    simBumper.step(FIXED_DT, zeroIntent);
    const distFromNose = Math.hypot(
      simBumper.getState().currSkier.posX - fork.seamWorldX,
      simBumper.getState().currSkier.posZ - fork.seamWorldZ,
    );
    expect(distFromNose).toBeLessThan(fork.seamNoseRadius);
    simBumper.dispose();
  });

  it('launches into true 3D ballistic airtime from terrain/ramps and breaks ski tracks when airborne', () => {
    let sim: SkiSimulation | null = null;
    let rampIdx = -1;
    for (let seed = 1; seed < 40; seed++) {
      const candidate = new SkiSimulation({ seed, startStageId: 'icy-black' });
      const ramps = candidate.getState().entities.ramps;
      if (ramps.count > 0) {
        sim = candidate;
        rampIdx = 0;
        break;
      }
      candidate.dispose();
    }
    expect(sim).not.toBeNull();
    const state = sim!.getState();
    const ramps = state.entities.ramps;
    const rx = ramps.posX[rampIdx]!;
    const rz = ramps.posZ[rampIdx]!;
    const ryaw = ramps.yawRad[rampIdx]!;
    const fwdX = -Math.sin(ryaw);
    const fwdZ = -Math.cos(ryaw);

    const internal = state as unknown as {
      currSkier: {
        posX: number;
        posY: number;
        posZ: number;
        velX: number;
        velY: number;
        velZ: number;
        headingRad: number;
        grounded: boolean;
      };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };

    const startX = rx - fwdX * 7;
    const startZ = rz - fwdZ * 7;
    const s = sim!.sampleSurface(startX, startZ);
    internal.currSkier.posX = startX;
    internal.currSkier.posY = s.groundY;
    internal.currSkier.posZ = startZ;
    internal.currSkier.headingRad = ryaw;
    internal.currSkier.velX = fwdX * 26;
    internal.currSkier.velZ = fwdZ * 26;
    internal.currSkier.velY = s.tangentY * 26;
    internal.currSkier.grounded = true;
    internal.surfaceSample.segmentId = s.segmentId;
    internal.surfaceSample.s = s.s;

    const intent = createMutablePlayerIntent();
    let peakClearance = 0;
    for (let i = 0; i < 80; i++) {
      sim!.savePreviousPoses();
      sim!.step(FIXED_DT, intent);
      const st = sim!.getState();
      const clearance = st.currSkier.posY - st.currSkier.groundY;
      if (clearance > peakClearance) peakClearance = clearance;
    }

    // Physics-driven ramp launch clears low obstacles cleanly
    expect(peakClearance).toBeGreaterThan(0.8);

    // Verify ski tracks contain both grounded snow samples and an airborne break (grounded === 0)
    const tracks = sim!.getState().entities.skiTracks;
    let sawGrounded = false;
    let sawBreak = false;
    for (let i = 0; i < tracks.count; i++) {
      const slot = (tracks.head - tracks.count + i + tracks.capacity) % tracks.capacity;
      if (tracks.grounded[slot] === 1) sawGrounded = true;
      if (tracks.grounded[slot] === 0) sawBreak = true;
    }
    expect(sawGrounded).toBe(true);
    expect(sawBreak).toBe(true);
    sim!.dispose();
  });

  it('launches off explicit ski ramps in RampPoolView and populates pitchRad & defIds', () => {
    // Find a seed whose icy-black or sunny-blue spawn has a ramp on segment 1
    let sim: SkiSimulation | null = null;
    let rampIdx = -1;
    for (let seed = 1; seed < 40; seed++) {
      const candidate = new SkiSimulation({ seed, startStageId: 'icy-black' });
      const ramps = candidate.getState().entities.ramps;
      if (ramps.count > 0) {
        sim = candidate;
        rampIdx = 0;
        break;
      }
      candidate.dispose();
    }
    expect(sim).not.toBeNull();
    const state = sim!.getState();
    const ramps = state.entities.ramps;
    expect(getRampDef(ramps.defIds[rampIdx]!)).toBeDefined();
    expect(ramps.pitchRad[rampIdx]!).toBeLessThan(0);

    // Position skier just upstream of ramp entry aligned with ramp yaw
    const rx = ramps.posX[rampIdx]!;
    const rz = ramps.posZ[rampIdx]!;
    const ryaw = ramps.yawRad[rampIdx]!;
    const fwdX = -Math.sin(ryaw);
    const fwdZ = -Math.cos(ryaw);

    const internal = state as unknown as {
      currSkier: {
        posX: number;
        posY: number;
        posZ: number;
        velX: number;
        velY: number;
        velZ: number;
        headingRad: number;
        grounded: boolean;
      };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };

    const startX = rx - fwdX * 6;
    const startZ = rz - fwdZ * 6;
    const s = sim!.sampleSurface(startX, startZ);
    internal.currSkier.posX = startX;
    internal.currSkier.posY = s.groundY;
    internal.currSkier.posZ = startZ;
    internal.currSkier.headingRad = ryaw;
    internal.currSkier.velX = fwdX * 26;
    internal.currSkier.velZ = fwdZ * 26;
    internal.currSkier.velY = s.tangentY * 26;
    internal.currSkier.grounded = true;
    internal.surfaceSample.segmentId = s.segmentId;
    internal.surfaceSample.s = s.s;

    const intent = createMutablePlayerIntent();
    let maxAirClearance = 0;
    for (let i = 0; i < 70; i++) {
      sim!.savePreviousPoses();
      sim!.step(FIXED_DT, intent);
      const st = sim!.getState();
      const clr = st.currSkier.posY - st.currSkier.groundY;
      if (clr > maxAirClearance) maxAirClearance = clr;
    }

    expect(maxAirClearance).toBeGreaterThan(2.2);
    sim!.dispose();
  });

  it('collects presents, auto-tosses at Delivery Zones with Golden Glow scoring, and triggers Wipeout-and-Recover onto safeX', () => {
    const sim = new SkiSimulation({ seed: 12 });
    const events: string[] = [];
    sim.eventBus.on('PRESENT_PICKED_UP', () => events.push('pickup'));
    sim.eventBus.on('PRESENT_DELIVERED', () => events.push('deliver'));
    sim.eventBus.on('PLAYER_WIPEOUT', () => events.push('wipeout'));
    sim.eventBus.on('PLAYER_RECOVERED', () => events.push('recover'));

    const state = sim.getState();
    const internal = state as unknown as {
      currSkier: {
        posX: number;
        posY: number;
        posZ: number;
        velX: number;
        velY: number;
        velZ: number;
      };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };

    // Move directly over first present
    const presents = state.entities.presents;
    expect(presents.count).toBeGreaterThan(0);
    const px = presents.posX[0]!;
    const py = presents.posY[0]!;
    const pz = presents.posZ[0]!;
    const sPres = sim.sampleSurface(px, pz);
    internal.currSkier.posX = px;
    internal.currSkier.posY = py;
    internal.currSkier.posZ = pz;
    internal.surfaceSample.segmentId = sPres.segmentId;
    internal.surfaceSample.s = sPres.s;

    const intent = createMutablePlayerIntent();
    sim.savePreviousPoses();
    sim.step(FIXED_DT, intent);
    expect(sim.getState().carriedCount).toBeGreaterThanOrEqual(1);
    expect(sim.getState().score).toBe(0);
    expect(events).toContain('pickup');

    // Move directly into first active Delivery Zone
    const zones = state.entities.deliveryZones;
    expect(zones.count).toBeGreaterThan(0);
    const zx = zones.posX[0]!;
    const zy = zones.posY[0]!;
    const zz = zones.posZ[0]!;
    const sZone = sim.sampleSurface(zx, zz);
    internal.currSkier.posX = zx;
    internal.currSkier.posY = zy;
    internal.currSkier.posZ = zz;
    internal.surfaceSample.segmentId = sZone.segmentId;
    internal.surfaceSample.s = sZone.s;

    sim.savePreviousPoses();
    sim.step(FIXED_DT, intent);
    expect(sim.getState().carriedCount).toBe(0);
    expect(sim.getState().deliveredTotal).toBeGreaterThanOrEqual(1);
    expect(sim.getState().score).toBeGreaterThan(0);
    expect(sim.getState().pendingDeliveryPoints).toBe(0);
    expect(sim.getState().entities.tossedPresents.count).toBeGreaterThanOrEqual(1);
    expect(events).toContain('deliver');

    // Pick up another present and collide with a lethal hazard
    if (presents.count > 1 && presents.collected[1] === 0) {
      internal.currSkier.posX = presents.posX[1]!;
      internal.currSkier.posY = presents.posY[1]!;
      internal.currSkier.posZ = presents.posZ[1]!;
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
    }

    const hazards = state.entities.hazards;
    let lethalIdx = -1;
    for (let i = 0; i < hazards.count; i++) {
      if (hazards.defIds[i] === 'pine_tree' || hazards.defIds[i] === 'boulder_large') {
        lethalIdx = i;
        expect(hazards.normalY[i]!).toBeGreaterThan(0.5);
        break;
      }
    }
    expect(lethalIdx).toBeGreaterThanOrEqual(0);

    const hx = hazards.posX[lethalIdx]!;
    const hy = hazards.posY[lethalIdx]!;
    const hz = hazards.posZ[lethalIdx]!;
    const sHaz = sim.sampleSurface(hx, hz);
    internal.currSkier.posX = hx;
    internal.currSkier.posY = hy;
    internal.currSkier.posZ = hz;
    internal.surfaceSample.segmentId = sHaz.segmentId;
    internal.surfaceSample.s = sHaz.s;

    sim.savePreviousPoses();
    sim.step(FIXED_DT, intent);
    expect(sim.getState().skierState).toBe('wipeout');
    expect(sim.getState().wipeoutTimerSec).toBeGreaterThan(0);
    expect(events).toContain('wipeout');

    // Advance through recovery duration
    for (let i = 0; i < 90; i++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
    }
    expect(sim.getState().skierState).toBe('skiing');
    expect(sim.getState().invulnerableTimerSec).toBeGreaterThan(0);
    expect(events).toContain('recover');
    sim.dispose();
  });

  it('telegraphs and patrols Bear seamlessly in world space with normals populated', () => {
    let sim: SkiSimulation | null = null;
    for (let seed = 1; seed < 30; seed++) {
      const candidate = new SkiSimulation({ seed, startStageId: 'icy-black' });
      if (candidate.getState().entities.creatures.count > 0) {
        sim = candidate;
        break;
      }
      candidate.dispose();
    }
    expect(sim).not.toBeNull();
    let telegraphed = false;
    sim!.eventBus.on('CREATURE_TELEGRAPH', (ev) => {
      expect(ev.creatureDefId).toBe('bear_patrol');
      telegraphed = true;
    });

    const state = sim!.getState();
    const creatures = state.entities.creatures;
    expect(creatures.normalY[0]!).toBeGreaterThan(0.5);

    // Move skier within warningRange of the first Bear
    const bx = creatures.posX[0]!;
    const bz = creatures.posZ[0]!;
    const sBear = sim!.sampleSurface(bx, bz + 20);
    const internal = state as unknown as {
      currSkier: { posX: number; posY: number; posZ: number };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };
    internal.currSkier.posX = bx;
    internal.currSkier.posY = sBear.groundY;
    internal.currSkier.posZ = bz + 20;
    internal.surfaceSample.segmentId = sBear.segmentId;
    internal.surfaceSample.s = sBear.s;

    const intent = createMutablePlayerIntent();
    const initX = creatures.posX[0]!;
    for (let i = 0; i < 90; i++) {
      sim!.savePreviousPoses();
      sim!.step(FIXED_DT, intent);
      // Keep skier near bear's lane to avoid outrunning it during test
      internal.currSkier.posX = creatures.posX[0]!;
      internal.currSkier.posZ = creatures.posZ[0]! + 25;
    }

    expect(telegraphed).toBe(true);
    expect(Math.abs(creatures.posX[0]! - initX)).toBeGreaterThan(0.5);
    expect(creatures.normalY[0]!).toBeGreaterThan(0.5);

    // Place a Bear just upstream of the fork seam and confirm it crosses seamlessly onto child segment
    const curr = state.trailWindow.curr;
    const fork = curr.fork;
    const fwdX = -Math.sin(fork.seamYawRad);
    const fwdZ = -Math.cos(fork.seamYawRad);
    const rightX = Math.cos(fork.seamYawRad);
    const rightZ = -Math.sin(fork.seamYawRad);
    const cPool = state.entities.creatures as unknown as {
      posX: Float32Array;
      posY: Float32Array;
      posZ: Float32Array;
      hintSegId: Int32Array;
      hintS: Float32Array;
      segmentIds: Int32Array;
      stateCode: Uint8Array;
      patrolDir: Int8Array;
    };
    cPool.posX[0] = fork.seamWorldX - fwdX * 0.4 - rightX * 3.0;
    cPool.posY[0] = fork.seamWorldY;
    cPool.posZ[0] = fork.seamWorldZ - fwdZ * 0.4 - rightZ * 3.0;
    cPool.hintSegId[0] = curr.id;
    cPool.hintS[0] = curr.length - 0.4;
    cPool.segmentIds[0] = curr.id;
    cPool.stateCode[0] = 2; // CREATURE_PHASE_ATTACK
    cPool.patrolDir[0] = -1;

    // Position skier within the 85m creature active range upstream of the fork seam
    const skierForkX = fork.seamWorldX - fwdX * 50;
    const skierForkZ = fork.seamWorldZ - fwdZ * 50;
    const sNearFork = sim!.sampleSurface(skierForkX, skierForkZ, curr.id, curr.length - 50);
    internal.currSkier.posX = skierForkX;
    internal.currSkier.posY = sNearFork.groundY;
    internal.currSkier.posZ = skierForkZ;
    internal.surfaceSample.segmentId = sNearFork.segmentId;
    internal.surfaceSample.s = sNearFork.s;

    for (let i = 0; i < 60; i++) {
      sim!.savePreviousPoses();
      sim!.step(FIXED_DT, intent);
    }
    expect(cPool.segmentIds[0]).toBe(state.trailWindow.nextLeft!.id);
    expect(creatures.normalY[0]!).toBeGreaterThan(0.5);
    sim!.dispose();
  });

  it('performs translation-only 128m floating-origin rebase without pose discontinuity', () => {
    const sim = new SkiSimulation({ seed: 314, debugDrawEnabled: true });
    const rebasedEvents: { rebaseCount: number; deltaZ: number }[] = [];
    sim.eventBus.on('WORLD_REBASED', (ev) => {
      rebasedEvents.push({ rebaseCount: ev.rebaseCount, deltaZ: ev.deltaZ });
    });

    const intent = createMutablePlayerIntent();
    let sawRebase = false;
    for (let i = 0; i < 1500; i++) {
      const pre = sim.getState();
      const targetX = pre.trailWindow.curr.sampleSafeX(pre.surfaceSample.s + 10);
      intent.steer = Math.max(-1, Math.min(1, (targetX - pre.surfaceSample.x) * 0.12));

      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      const st = sim.getState();

      if (st.rebase.rebaseCount > 0 && !sawRebase) {
        sawRebase = true;
        // Verify prevSkier and currSkier shifted together (no 128m interpolation jump)
        const dz = Math.abs(st.currSkier.posZ - st.prevSkier.posZ);
        expect(dz).toBeLessThan(2.0);
        const camDz = Math.abs(st.currCamera.posZ - st.prevCamera.posZ);
        expect(camDz).toBeLessThan(2.0);
        expect(Math.abs(st.currSkier.posZ)).toBeLessThan(128);
        expect(st.debugDraw.enabled).toBe(true);
        expect(st.debugDraw.safePathPointCount).toBeGreaterThan(0);
        expect(st.debugDraw.colliderCount).toBeGreaterThan(0);
        break;
      }
    }

    expect(sawRebase).toBe(true);
    expect(rebasedEvents.length).toBeGreaterThanOrEqual(1);
    expect(sim.getState().rebase.offsetZ).toBeLessThan(0); // Skied toward -Z
    sim.dispose();
  });

  it('updates CameraRig with responsive minHorizontalFovDeg, speed FOV boost, and blizzard fog floor >= 65m', () => {
    const sim = new SkiSimulation({ seed: 9 });
    sim.setBlizzardEnabled(true);
    const intent = createMutablePlayerIntent();

    for (let i = 0; i < 120; i++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
    }

    const st = sim.getState();
    expect(st.currCamera.minHorizontalFovDeg).toBeGreaterThanOrEqual(70);
    expect(st.currCamera.speedFovBoostDeg).toBeGreaterThan(0);
    expect(st.activeWeather.blizzardEnabled).toBe(true);
    expect(st.activeWeather.fogDistanceM).toBeGreaterThanOrEqual(65);
    expect(st.activeWeather.blizzardDim).toBeGreaterThan(0.2);
    sim.dispose();
  });

  it('keeps chase camera above terrain with front-facing normals on both sunny-blue and icy-black slopes', () => {
    const intent = createMutablePlayerIntent();
    const camSurfOut = createSurfaceSample();

    for (const stageId of ['sunny-blue', 'icy-black'] as const) {
      const sim = new SkiSimulation({ seed: 1337, startStageId: stageId });
      for (let tick = 0; tick < 600; tick++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
        const st = sim.getState();
        const cam = st.currCamera;
        const sk = st.currSkier;
        const camSurf = sim.sampleSurface(
          cam.posX,
          cam.posZ,
          st.surfaceSample.segmentId,
          Math.max(0, st.surfaceSample.s - 10),
          camSurfOut,
        );
        expect(cam.posY - camSurf.groundY).toBeGreaterThanOrEqual(1.9);

        const toCamX = cam.posX - sk.posX;
        const toCamY = cam.posY - sk.posY;
        const toCamZ = cam.posZ - sk.posZ;
        const len = Math.hypot(toCamX, toCamY, toCamZ);
        expect(len).toBeGreaterThan(1e-3);
        const dot = (sk.normalX * toCamX + sk.normalY * toCamY + sk.normalZ * toCamZ) / len;
        expect(dot).toBeGreaterThan(0.1);
      }
      sim.dispose();
    }
  });

  it('allows open-mountain off-piste carving > 35m past corridor walls and off-piste fork branch switching/progression', () => {
    const sim = new SkiSimulation({ seed: 55, startStageId: 'sunny-blue' });
    const intent = createMutablePlayerIntent();
    intent.steer = 1; // carve right off-piste continuously

    let maxAbsX = 0;
    let sawOffPiste = false;
    const stMut = sim.getState() as unknown as { invulnerableTimerSec: number };
    for (let i = 0; i < 240; i++) {
      // Isolate open-mountain corridor-wall absence from off-piste tree/rock impacts & rescue
      stMut.invulnerableTimerSec = 1.0;
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      const st = sim.getState();
      const absX = Math.abs(st.surfaceSample.x);
      if (absX > maxAbsX) maxAbsX = absX;
      if (!st.surfaceSample.onPiste) {
        sawOffPiste = true;
        const fieldH = st.mountainField.evaluateHeight(st.currSkier.posX, st.currSkier.posZ);
        expect(st.surfaceSample.groundY).toBeCloseTo(fieldH, 3);
      }
    }

    // Legacy corridor wall clamped at halfWidth + skirtWidth (~28m); open-mountain allows free travel
    expect(maxAbsX).toBeGreaterThan(35);
    expect(sawOffPiste).toBe(true);
    sim.dispose();

    // Pre-commit fork branch switching & progression while far off-piste (no safeX rail)
    const forkSim = new SkiSimulation({ seed: 777, startStageId: 'sunny-blue' });
    const fState = forkSim.getState();
    const curr = fState.trailWindow.curr;
    const nextLeft = fState.trailWindow.nextLeft!;
    const nextRight = fState.trailWindow.nextRight!;
    const fork = curr.fork;
    const fwdX = -Math.sin(fork.seamYawRad);
    const fwdZ = -Math.cos(fork.seamYawRad);
    const rightX = Math.cos(fork.seamYawRad);
    const rightZ = -Math.sin(fork.seamYawRad);

    // 15m past seam, 38m left off-piste -> resolves to nextLeft; 38m right -> resolves to nextRight
    const offLeft = forkSim.sampleSurface(
      fork.seamWorldX + fwdX * 15 - rightX * 38,
      fork.seamWorldZ + fwdZ * 15 - rightZ * 38,
      nextRight.id,
      15,
    );
    expect(offLeft.segmentId).toBe(nextLeft.id);
    expect(offLeft.onPiste).toBe(false);

    const offRight = forkSim.sampleSurface(
      fork.seamWorldX + fwdX * 15 + rightX * 38,
      fork.seamWorldZ + fwdZ * 15 + rightZ * 38,
      nextLeft.id,
      15,
    );
    expect(offRight.segmentId).toBe(nextRight.id);
    expect(offRight.onPiste).toBe(false);

    // Advance skier off-piste past 40m prune threshold -> TrailWindow promotes chosen branch
    let forkEntered = false;
    forkSim.eventBus.on('FORK_ENTERED', () => {
      forkEntered = true;
    });
    const internal = fState as unknown as {
      currSkier: {
        posX: number;
        posY: number;
        posZ: number;
        velX: number;
        velY: number;
        velZ: number;
        headingRad: number;
      };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };
    const startOffX = fork.seamWorldX + fwdX * 45 + rightX * 32;
    const startOffZ = fork.seamWorldZ + fwdZ * 45 + rightZ * 32;
    const sStart = forkSim.sampleSurface(startOffX, startOffZ, curr.id, curr.length);
    internal.currSkier.posX = startOffX;
    internal.currSkier.posY = sStart.groundY;
    internal.currSkier.posZ = startOffZ;
    internal.currSkier.headingRad = fork.seamYawRad;
    internal.currSkier.velX = fwdX * 18;
    internal.currSkier.velY = -4;
    internal.currSkier.velZ = fwdZ * 18;
    internal.surfaceSample.segmentId = sStart.segmentId;
    internal.surfaceSample.s = sStart.s;

    const zeroIntent = createMutablePlayerIntent();
    forkSim.savePreviousPoses();
    forkSim.step(FIXED_DT, zeroIntent);
    expect(forkEntered).toBe(true);
    expect(forkSim.getState().trailWindow.curr.id).toBe(nextRight.id);
    forkSim.dispose();

    // Explicitly verify left-branch off-piste updateProgression (activeSegmentId still curr.id) promotes horizonLL/horizonLR cleanly
    const leftWin = new TrailWindow(777, 'sunny-blue');
    const lCurr = leftWin.curr;
    const expectedChosenLeft = leftWin.nextLeft!;
    const expectedHorizonLL = leftWin.horizonSpines[0]!;
    const expectedHorizonLR = leftWin.horizonSpines[1]!;
    const lFork = lCurr.fork;
    const lFwdX = -Math.sin(lFork.seamYawRad);
    const lFwdZ = -Math.cos(lFork.seamYawRad);
    const lRightX = Math.cos(lFork.seamYawRad);
    const lRightZ = -Math.sin(lFork.seamYawRad);
    const offAdvanceLeft = leftWin.updateProgression(
      lCurr.id,
      lCurr.length,
      40,
      lFork.seamWorldX + lFwdX * 45 - lRightX * 32,
      lFork.seamWorldZ + lFwdZ * 45 - lRightZ * 32,
    );
    expect(offAdvanceLeft.forkEntered?.chosenSide).toBe('left');
    expect(leftWin.curr.id).toBe(expectedChosenLeft.id);
    expect(leftWin.nextLeft!.spine).toBe(expectedHorizonLL);
    expect(leftWin.nextRight!.spine).toBe(expectedHorizonLR);
    const chosenEnd = expectedChosenLeft.getEndPose();
    const childLeftStart = createSpineFrameOut();
    leftWin.nextLeft!.sampleSpineFrame(0, childLeftStart);
    expect(Math.hypot(childLeftStart.posX - chosenEnd.posX, childLeftStart.posZ - chosenEnd.posZ)).toBeLessThan(
      chosenEnd.halfWidth + 1.0,
    );
  });

  it('triggers chasm_fall even while invulnerable, falls continuously with gravity, and recovers onto safeX without prevSkier ghosting', () => {
    const sim = new SkiSimulation({ seed: 100, startStageId: 'icy-black', skierId: 'skier_fox' });
    const state = sim.getState();
    const curr = state.trailWindow.curr;
    const frame = createSpineFrameOut();
    curr.sampleSpineFrame(120, frame);

    // Right side on icy-black is 'chasm' (chasmWipeoutDepth = 22m, reliefScale = 34m)
    let chasmX = 0;
    let chasmZ = 0;
    let chasmSample = createSurfaceSample();
    let foundDeepChasm = false;
    for (let s = 40; s <= 220 && !foundDeepChasm; s += 20) {
      curr.sampleSpineFrame(s, frame);
      const rightX = Math.cos(frame.yawRad);
      const rightZ = -Math.sin(frame.yawRad);
      for (let off = 24; off <= 56; off += 8) {
        const cx = frame.posX + rightX * (frame.halfWidth + off);
        const cz = frame.posZ + rightZ * (frame.halfWidth + off);
        const sample = sim.sampleSurface(cx, cz, curr.id, s);
        if (
          sample.inChasmZone &&
          sample.macroY - sample.groundY >= sample.chasmWipeoutDepth + 3.0
        ) {
          chasmX = cx;
          chasmZ = cz;
          chasmSample = sample;
          foundDeepChasm = true;
          break;
        }
      }
    }
    expect(foundDeepChasm).toBe(true);
    expect(chasmSample.chasmWipeoutDepth).toBe(22);

    const wipeouts: string[] = [];
    let recovered = false;
    sim.eventBus.on('PLAYER_WIPEOUT', (ev) => wipeouts.push(ev.hazardId));
    sim.eventBus.on('PLAYER_RECOVERED', () => {
      recovered = true;
    });

    const internal = state as unknown as {
      currSkier: {
        posX: number;
        posY: number;
        posZ: number;
        velX: number;
        velY: number;
        velZ: number;
        grounded: boolean;
      };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
      invulnerableTimerSec: number;
    };

    // Place skier airborne just past chasmWipeoutDepth (with >= 2.5m drop remaining) while invulnerable
    internal.invulnerableTimerSec = 2.0;
    internal.currSkier.posX = chasmX;
    internal.currSkier.posZ = chasmZ;
    internal.currSkier.posY =
      Math.min(chasmSample.macroY, chasmSample.nearestSpineY) - (chasmSample.chasmWipeoutDepth + 0.5);
    expect(internal.currSkier.posY - chasmSample.groundY).toBeGreaterThan(2.0);
    internal.currSkier.velX = 0;
    internal.currSkier.velY = -4;
    internal.currSkier.velZ = -4;
    internal.currSkier.grounded = false;
    internal.surfaceSample.segmentId = chasmSample.segmentId;
    internal.surfaceSample.s = chasmSample.s;

    const intent = createMutablePlayerIntent();
    sim.savePreviousPoses();
    sim.step(FIXED_DT, intent);

    expect(wipeouts).toEqual(['chasm_fall']);
    expect(state.skierState).toBe('wipeout');
    // Gravity integration: did NOT snap instantly down to chasm floor on tick 1
    expect(state.currSkier.posY).toBeGreaterThan(state.currSkier.groundY + 1.0);

    // Step through tumble recovery and verify prevSkier/currSkier snap onto safeX with no ghosting
    let sawRecover = false;
    for (let i = 0; i < 160; i++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      if (recovered && !sawRecover) {
        sawRecover = true;
        expect(state.skierState).toBe('skiing');
        expect(state.surfaceSample.onPiste).toBe(true);
        const safeX = curr.sampleSafeX(state.surfaceSample.s);
        expect(Math.abs(state.surfaceSample.x - safeX)).toBeLessThan(1.5);
        expect(state.prevSkier.posX).toBeCloseTo(state.currSkier.posX, 6);
        expect(state.prevSkier.posY).toBeCloseTo(state.currSkier.posY, 6);
        expect(state.prevSkier.posZ).toBeCloseTo(state.currSkier.posZ, 6);
        const camSurf = sim.sampleSurface(state.currCamera.posX, state.currCamera.posZ);
        expect(state.currCamera.posY - camSurf.groundY).toBeGreaterThanOrEqual(1.9);
        break;
      }
    }
    expect(sawRecover).toBe(true);
    sim.dispose();
  });

  it('slows steep canyon uphill climbs without uphill brake thrust or zero-clamp stall, and recovers skiable off-piste wipeouts locally', () => {
    // 1. Uphill brake & gravity slide-back on icy-black left canyonWalls
    const wallSim = new SkiSimulation({ seed: 100, startStageId: 'icy-black' });
    const wState = wallSim.getState();
    const frame = createSpineFrameOut();
    wState.trailWindow.curr.sampleSpineFrame(120, frame);
    const rightX = Math.cos(frame.yawRad);
    const rightZ = -Math.sin(frame.yawRad);

    // Find a steep skiable canyon wall column on the left side facing uphill into the wall
    let wallX = frame.posX - rightX * 32;
    let wallZ = frame.posZ - rightZ * 32;
    let wallSample = wallSim.sampleSurface(wallX, wallZ, wState.trailWindow.curr.id, 120);
    for (let d = 24; d <= 52; d += 2) {
      const cx = frame.posX - rightX * d;
      const cz = frame.posZ - rightZ * d;
      const s = wallSim.sampleSurface(cx, cz, wState.trailWindow.curr.id, 120);
      if (s.normalY < 0.78 && s.normalY >= 0.64) {
        wallX = cx;
        wallZ = cz;
        wallSample = s;
        break;
      }
    }
    const fallLineYaw = Math.atan2(-wallSample.fallLineX, -wallSample.fallLineZ);
    // Point nose-up into the canyon wall (opposite to true local fall-line descent)
    const wallHeading = Math.atan2(wallSample.fallLineX, wallSample.fallLineZ) - 0.35;
    const hFwdX = -Math.sin(wallHeading);
    const hFwdZ = -Math.cos(wallHeading);

    const wInternal = wState as unknown as {
      currSkier: {
        posX: number;
        posY: number;
        posZ: number;
        velX: number;
        velY: number;
        velZ: number;
        headingRad: number;
        grounded: boolean;
      };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };
    wInternal.currSkier.posX = wallX;
    wInternal.currSkier.posZ = wallZ;
    wInternal.currSkier.posY = wallSample.groundY;
    wInternal.currSkier.headingRad = wallHeading;
    wInternal.currSkier.velX = hFwdX * 2.0;
    wInternal.currSkier.velY = 0;
    wInternal.currSkier.velZ = hFwdZ * 2.0;
    wInternal.currSkier.grounded = true;
    wInternal.surfaceSample.segmentId = wallSample.segmentId;
    wInternal.surfaceSample.s = wallSample.s;

    // Braking slowly at low speed on steep terrain must decelerate toward 0, never boost to 4.5 m/s
    const brakeIntent = createMutablePlayerIntent();
    brakeIntent.brake = true;
    wallSim.savePreviousPoses();
    wallSim.step(FIXED_DT, brakeIntent);
    const postBrakeFwd =
      wState.currSkier.velX * -Math.sin(wState.currSkier.headingRad) +
      wState.currSkier.velZ * -Math.cos(wState.currSkier.headingRad);
    expect(postBrakeFwd).toBeLessThan(2.0);

    // Without braking, uphill stall pivots heading toward true local fallLine down the canyon wall
    const preHeadingErr = Math.abs(
      Math.atan2(
        Math.sin(wState.currSkier.headingRad - fallLineYaw),
        Math.cos(wState.currSkier.headingRad - fallLineYaw),
      ),
    );
    const freeIntent = createMutablePlayerIntent();
    for (let i = 0; i < 30; i++) {
      wallSim.savePreviousPoses();
      wallSim.step(FIXED_DT, freeIntent);
    }
    const postFallYaw = Math.atan2(-wState.surfaceSample.fallLineX, -wState.surfaceSample.fallLineZ);
    const postHeadingErr = Math.abs(
      Math.atan2(
        Math.sin(wState.currSkier.headingRad - postFallYaw),
        Math.cos(wState.currSkier.headingRad - postFallYaw),
      ),
    );
    expect(postHeadingErr).toBeLessThan(preHeadingErr);
    wallSim.dispose();

    // 2. Normal skiable off-piste wipeout recovers locally in place (sunny-blue, normalY >= 0.72)
    const offSim = new SkiSimulation({ seed: 12, startStageId: 'sunny-blue' });
    const oState = offSim.getState();
    const oFrame = createSpineFrameOut();
    oState.trailWindow.curr.sampleSpineFrame(80, oFrame);
    const oRightX = Math.cos(oFrame.yawRad);
    const oRightZ = -Math.sin(oFrame.yawRad);
    const offX = oFrame.posX + oRightX * 32;
    const offZ = oFrame.posZ + oRightZ * 32;
    const offSurf = offSim.sampleSurface(offX, offZ, oState.trailWindow.curr.id, 80);
    expect(offSurf.onPiste).toBe(false);
    expect(offSurf.inChasmZone).toBe(false);
    expect(offSurf.normalY).toBeGreaterThanOrEqual(0.72);

    let recoveredLocal = false;
    offSim.eventBus.on('PLAYER_RECOVERED', () => {
      recoveredLocal = true;
    });

    const oInternal = oState as unknown as {
      currSkier: {
        posX: number;
        posY: number;
        posZ: number;
        velX: number;
        velY: number;
        velZ: number;
        grounded: boolean;
      };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
      skierState: 'skiing' | 'wipeout' | 'recovering';
      wipeoutTimerSec: number;
    };
    oInternal.currSkier.posX = offX;
    oInternal.currSkier.posZ = offZ;
    oInternal.currSkier.posY = offSurf.groundY;
    oInternal.currSkier.velX = 0;
    oInternal.currSkier.velY = 0;
    oInternal.currSkier.velZ = 0;
    oInternal.currSkier.grounded = true;
    oInternal.surfaceSample.segmentId = offSurf.segmentId;
    oInternal.surfaceSample.s = offSurf.s;
    oInternal.surfaceSample.onPiste = offSurf.onPiste;
    oInternal.surfaceSample.inChasmZone = offSurf.inChasmZone;
    oInternal.surfaceSample.normalY = offSurf.normalY;
    oInternal.skierState = 'wipeout';
    oInternal.wipeoutTimerSec = 0.04;

    const zeroIntent = createMutablePlayerIntent();
    for (let i = 0; i < 6 && !recoveredLocal; i++) {
      offSim.savePreviousPoses();
      offSim.step(FIXED_DT, zeroIntent);
    }
    expect(recoveredLocal).toBe(true);
    expect(oState.skierState).toBe('skiing');
    expect(oState.surfaceSample.onPiste).toBe(false);
    expect(Math.hypot(oState.currSkier.posX - offX, oState.currSkier.posZ - offZ)).toBeLessThan(3.0);
    offSim.dispose();
  });

  it('tracks uphill walking heading in CameraRig and keeps chasm_fall trap active if walking in a chasm', () => {
    // 1. CameraRig smoothly rotates behind skier.headingRad while walking (even facing away from downhill)
    const sim = new SkiSimulation({ seed: 22, startStageId: 'sunny-blue' });
    const baseState = sim.getState();
    const camRig = new CameraRig();
    const walkingPose = {
      ...baseState.currSkier,
      headingRad: Math.PI * 0.85,
      speed: 2.2,
      walking: true,
      walkPhaseRad: 1.0,
    };
    const surface = { ...baseState.surfaceSample };
    const surfaceQuery = {
      sampleSurface: (
        px: number,
        pz: number,
        hintSegId: number,
        hintS: number,
        out: ReturnType<typeof createSurfaceSample>,
      ) => {
        const s = sim.sampleSurface(px, pz, hintSegId, hintS);
        Object.assign(out, s);
        return out;
      },
      evaluateHeight: (wx: number, wz: number) => baseState.mountainField.evaluateHeight(wx, wz),
    };
    camRig.reset({ ...baseState.currSkier, headingRad: 0 }, surface, surfaceQuery);
    for (let i = 0; i < 60; i++) {
      camRig.capturePrevious();
      camRig.update(FIXED_DT, walkingPose, surface, surfaceQuery);
    }
    const camPose = camRig.getReadonlyCurr();
    const camFwdX = camPose.lookAtX - camPose.posX;
    const camFwdZ = camPose.lookAtZ - camPose.posZ;
    const camYaw = Math.atan2(-camFwdX, -camFwdZ);
    const yawErr = Math.abs(
      Math.atan2(
        Math.sin(camYaw - walkingPose.headingRad),
        Math.cos(camYaw - walkingPose.headingRad),
      ),
    );
    expect(yawErr).toBeLessThan(0.35);

    // Crossing downhillYaw +/- pi while walking dead-uphill must be smooth (zero ~29 deg antipodal whip)
    let prevCamYaw = camYaw;
    let maxWalkYawJump = 0;
    for (let i = 0; i < 40; i++) {
      const h = Math.atan2(Math.sin(Math.PI - 0.15 + i * 0.008), Math.cos(Math.PI - 0.15 + i * 0.008));
      camRig.capturePrevious();
      camRig.update(FIXED_DT, { ...walkingPose, headingRad: h }, surface, surfaceQuery);
      const cp = camRig.getReadonlyCurr();
      const cy = Math.atan2(-(cp.lookAtX - cp.posX), -(cp.lookAtZ - cp.posZ));
      const dYaw = Math.abs(Math.atan2(Math.sin(cy - prevCamYaw), Math.cos(cy - prevCamYaw)));
      if (dYaw > maxWalkYawJump) maxWalkYawJump = dYaw;
      prevCamYaw = cy;
    }
    expect(maxWalkYawJump).toBeLessThan(0.12);

    // 1b. Parametric CameraRig framing brings chase camera closer by default and reverts when disabled
    const tightRig = new CameraRig(CAMERA_FRAMING_TUNING);
    const legacyRig = new CameraRig({ ...CAMERA_FRAMING_TUNING, enabled: false });
    const zeroSkier = { ...baseState.currSkier, speed: 12 };
    const fastSkier = { ...baseState.currSkier, speed: 36 };
    tightRig.reset(zeroSkier, surface, surfaceQuery);
    legacyRig.reset(zeroSkier, surface, surfaceQuery);
    const tightDist0 = Math.hypot(
      tightRig.currCamera.posX - zeroSkier.posX,
      tightRig.currCamera.posZ - zeroSkier.posZ,
    );
    const legacyDist0 = Math.hypot(
      legacyRig.currCamera.posX - zeroSkier.posX,
      legacyRig.currCamera.posZ - zeroSkier.posZ,
    );
    expect(tightDist0).toBeCloseTo(CAMERA_FRAMING_TUNING.resetTrailDistM, 3);
    expect(legacyDist0).toBeCloseTo(LEGACY_CAMERA_FRAMING_TUNING.resetTrailDistM, 3);
    expect(tightDist0).toBeLessThan(legacyDist0);
    expect(tightRig.currCamera.posY).toBeLessThan(legacyRig.currCamera.posY);
    const tightLook0 = Math.hypot(
      tightRig.currCamera.lookAtX - zeroSkier.posX,
      tightRig.currCamera.lookAtZ - zeroSkier.posZ,
    );
    const legacyLook0 = Math.hypot(
      legacyRig.currCamera.lookAtX - zeroSkier.posX,
      legacyRig.currCamera.lookAtZ - zeroSkier.posZ,
    );
    expect(tightLook0).toBeCloseTo(CAMERA_FRAMING_TUNING.lookAheadM, 3);
    expect(legacyLook0).toBeCloseTo(LEGACY_CAMERA_FRAMING_TUNING.lookAheadM, 3);

    for (let i = 0; i < 120; i++) {
      tightRig.capturePrevious();
      legacyRig.capturePrevious();
      tightRig.update(FIXED_DT, fastSkier, surface, surfaceQuery);
      legacyRig.update(FIXED_DT, fastSkier, surface, surfaceQuery);
    }
    const tightSteadyDist = Math.hypot(
      tightRig.currCamera.posX - fastSkier.posX,
      tightRig.currCamera.posZ - fastSkier.posZ,
    );
    const legacySteadyDist = Math.hypot(
      legacyRig.currCamera.posX - fastSkier.posX,
      legacyRig.currCamera.posZ - fastSkier.posZ,
    );
    expect(tightSteadyDist).toBeLessThan(legacySteadyDist);
    expect(tightRig.currCamera.posY).toBeLessThan(legacyRig.currCamera.posY);
    expect(tightRig.currCamera.speedFovBoostDeg).toBeCloseTo(
      CAMERA_FRAMING_TUNING.maxSpeedFovBoostDeg,
      1,
    );
    expect(legacyRig.currCamera.speedFovBoostDeg).toBeCloseTo(
      LEGACY_CAMERA_FRAMING_TUNING.maxSpeedFovBoostDeg,
      1,
    );

    // 1b-ext. High-speed sightline extends downhill lookAhead > 28m, raises vantage, and tracks convex drops
    const slowRig = new CameraRig(CAMERA_FRAMING_TUNING);
    slowRig.reset(zeroSkier, surface, surfaceQuery);
    for (let i = 0; i < 120; i++) {
      slowRig.capturePrevious();
      slowRig.update(FIXED_DT, zeroSkier, surface, surfaceQuery);
    }
    const slowLookDist = Math.hypot(
      slowRig.currCamera.lookAtX - zeroSkier.posX,
      slowRig.currCamera.lookAtZ - zeroSkier.posZ,
    );
    const fastLookDist = Math.hypot(
      tightRig.currCamera.lookAtX - fastSkier.posX,
      tightRig.currCamera.lookAtZ - fastSkier.posZ,
    );
    expect(fastLookDist).toBeGreaterThan(28);
    expect(fastLookDist).toBeGreaterThan(slowLookDist + 8);
    expect(tightRig.currCamera.posY).toBeGreaterThan(slowRig.currCamera.posY + 1.5);

    const dropRig = new CameraRig(CAMERA_FRAMING_TUNING);
    const dropQuery = {
      ...surfaceQuery,
      evaluateHeight: (wx: number, wz: number) =>
        wz < -10 ? surface.groundY + (wz + 10) * 0.75 : surfaceQuery.evaluateHeight(wx, wz),
    };
    dropRig.reset(fastSkier, surface, dropQuery);
    for (let i = 0; i < 90; i++) {
      dropRig.capturePrevious();
      dropRig.update(FIXED_DT, fastSkier, surface, dropQuery);
    }
    expect(dropRig.currCamera.posY).toBeGreaterThan(tightRig.currCamera.posY + 1.0);
    expect(dropRig.currCamera.lookAtY).toBeLessThan(tightRig.currCamera.lookAtY - 2.0);

    // 1c. SkiSimulationOptions.cameraFraming forwards DI framing cleanly
    const legacySim = new SkiSimulation({
      seed: 22,
      startStageId: 'sunny-blue',
      cameraFraming: { ...CAMERA_FRAMING_TUNING, enabled: false },
    });
    const lsState = legacySim.getState();
    const lsDist = Math.hypot(
      lsState.currCamera.posX - lsState.currSkier.posX,
      lsState.currCamera.posZ - lsState.currSkier.posZ,
    );
    expect(lsDist).toBeCloseTo(LEGACY_CAMERA_FRAMING_TUNING.resetTrailDistM, 3);
    legacySim.dispose();

    // 1d. Village plaza children stay outside cabin OBB colliders across both wide and narrow stages
    const effectiveSpread =
      BASE_CHILD_SLOT_SPREAD_M * resolveChildSlotSpreadMultiplier(CHARACTER_SCALE_TUNING);
    let checkedPlazas = 0;
    for (const stageId of ['powder-bowl', 'icy-black'] as const) {
      for (let sSeed = 1; sSeed <= 20; sSeed++) {
        const plazaSim = new SkiSimulation({ seed: sSeed, startStageId: stageId });
        const ps = plazaSim.getState();
        const zones = ps.entities.deliveryZones;
        const structs = ps.entities.structures;
        for (let zi = 0; zi < zones.count; zi++) {
          if (zones.defIds[zi] !== 'village_plaza') continue;
          const zx = zones.posX[zi]!;
          const zz = zones.posZ[zi]!;
          const zYaw = zones.yawRad[zi]!;
          const segId = zones.segmentIds[zi]!;
          let bestSi = -1;
          let bestD2 = Infinity;
          for (let si = 0; si < structs.count; si++) {
            if (structs.segmentIds[si] !== segId) continue;
            const d2 = (structs.posX[si]! - zx) ** 2 + (structs.posZ[si]! - zz) ** 2;
            if (d2 < bestD2) {
              bestD2 = d2;
              bestSi = si;
            }
          }
          expect(bestSi).toBeGreaterThanOrEqual(0);
          const sx = structs.posX[bestSi]!;
          const sz = structs.posZ[bestSi]!;
          const sYaw = structs.yawRad[bestSi]!;
          const hw = structs.halfWidth[bestSi]!;
          const hd = structs.halfDepth[bestSi]!;
          const cosY = Math.cos(sYaw);
          const sinY = Math.sin(sYaw);
          const childCount = getDeliveryZoneDef('village_plaza')?.childVisuals.length ?? 3;
          for (let c = 0; c < childCount; c++) {
            const spread = (c - (childCount - 1) * 0.5) * effectiveSpread;
            const cx = zx + Math.cos(zYaw) * spread;
            const cz = zz - Math.sin(zYaw) * spread;
            const dx = cx - sx;
            const dz = cz - sz;
            const lx = dx * cosY - dz * sinY;
            const lz = dx * sinY + dz * cosY;
            const qx = Math.abs(lx) - hw;
            const qz = Math.abs(lz) - hd;
            const signedDist =
              Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0);
            expect(signedDist).toBeGreaterThan(0.3);
          }
          checkedPlazas++;
        }
        plazaSim.dispose();
        if (checkedPlazas >= 4) break;
      }
    }
    expect(checkedPlazas).toBeGreaterThanOrEqual(2);

    sim.dispose();

    // 2. Deep chasm trap still triggers chasm_fall wipeout even if currSkier.walking === true
    let chasmWipeout = false;
    const chasmSim = new SkiSimulation({ seed: 100, startStageId: 'icy-black' });
    const cState = chasmSim.getState();
    chasmSim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
      if (ev.hazardId === 'chasm_fall') chasmWipeout = true;
    });
    const cf = createSpineFrameOut();
    let chasmX = 0;
    let chasmZ = 0;
    let chasmSample = createSurfaceSample();
    let foundChasm = false;
    for (let s = 40; s <= 220 && !foundChasm; s += 20) {
      cState.trailWindow.curr.sampleSpineFrame(s, cf);
      const cRightX = Math.cos(cf.yawRad);
      const cRightZ = -Math.sin(cf.yawRad);
      for (let off = 24; off <= 56; off += 8) {
        const cx = cf.posX + cRightX * (cf.halfWidth + off);
        const cz = cf.posZ + cRightZ * (cf.halfWidth + off);
        const sample = chasmSim.sampleSurface(cx, cz, cState.trailWindow.curr.id, s);
        if (
          sample.inChasmZone &&
          sample.chasmWipeoutDepth > 0 &&
          sample.macroY - sample.groundY >= sample.chasmWipeoutDepth * 0.75
        ) {
          chasmX = cx;
          chasmZ = cz;
          chasmSample = sample;
          foundChasm = true;
          break;
        }
      }
    }
    expect(foundChasm).toBe(true);

    const cInternal = cState as unknown as {
      currSkier: {
        posX: number;
        posY: number;
        posZ: number;
        velX: number;
        velY: number;
        velZ: number;
        walking: boolean;
      };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };
    cInternal.currSkier.posX = chasmX;
    cInternal.currSkier.posZ = chasmZ;
    cInternal.currSkier.posY = chasmSample.groundY;
    cInternal.currSkier.velX = 0;
    cInternal.currSkier.velY = 0;
    cInternal.currSkier.velZ = 0;
    cInternal.currSkier.walking = true;
    cInternal.surfaceSample.segmentId = chasmSample.segmentId;
    cInternal.surfaceSample.s = chasmSample.s;

    const zeroIntent = createMutablePlayerIntent();
    for (let t = 0; t < 150 && !chasmWipeout; t++) {
      chasmSim.savePreviousPoses();
      chasmSim.step(FIXED_DT, zeroIntent);
    }
    expect(chasmWipeout).toBe(true);
    chasmSim.dispose();
  });

  it('triggers wipeout on building impact, prevents passing through before and during invulnerability, and recovers safely', () => {
    const findCabinIdx = (s: SkiSimulation): number => {
      const structs = s.getState().entities.structures;
      for (let i = 0; i < structs.count; i++) {
        if (structs.defIds[i] === 'building_folk_log' || structs.defIds[i] === 'building_folk_aframe') {
          return i;
        }
      }
      return -1;
    };
    let sim: SkiSimulation | null = null;
    let cabinIdx = -1;
    for (let seed = 1; seed <= 40; seed++) {
      const candidate = new SkiSimulation({ seed, startStageId: 'powder-bowl' });
      const idx = findCabinIdx(candidate);
      if (idx >= 0) {
        sim = candidate;
        cabinIdx = idx;
        break;
      }
      candidate.dispose();
    }
    expect(sim).not.toBeNull();
    const activeSim = sim!;

    const st = activeSim.getState();
    const structures = st.entities.structures;
    const targetDefId = structures.defIds[cabinIdx]!;
    const sx = structures.posX[cabinIdx]!;
    const sz = structures.posZ[cabinIdx]!;
    const sYaw = structures.yawRad[cabinIdx]!;
    const hw = structures.halfWidth[cabinIdx]!;
    const hd = structures.halfDepth[cabinIdx]!;

    expect(targetDefId === 'building_folk_log' || targetDefId === 'building_folk_aframe').toBe(true);

    const obbSignedDist = (px: number, pz: number): number => {
      const cosY = Math.cos(sYaw);
      const sinY = Math.sin(sYaw);
      const dx = px - sx;
      const dz = pz - sz;
      const lx = dx * cosY - dz * sinY;
      const lz = dx * sinY + dz * cosY;
      const ax = Math.abs(lx) - hw;
      const az = Math.abs(lz) - hd;
      return ax > 0 || az > 0 ? Math.hypot(Math.max(0, ax), Math.max(0, az)) : Math.max(ax, az);
    };

    const internal = st as unknown as {
      currSkier: {
        posX: number;
        posY: number;
        posZ: number;
        velX: number;
        velY: number;
        velZ: number;
        headingRad: number;
        speed: number;
        grounded: boolean;
      };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };

    // Place skier uphill (+Z / opposite trail tangent toward structure) heading straight into the building center
    const approachSurf = activeSim.sampleSurface(sx, sz + 12);
    internal.currSkier.posX = sx;
    internal.currSkier.posZ = sz + 12;
    internal.currSkier.posY = approachSurf.groundY;
    internal.currSkier.headingRad = 0;
    internal.currSkier.grounded = true;
    internal.surfaceSample.segmentId = approachSurf.segmentId;
    internal.surfaceSample.s = approachSurf.s;

    const dirX = sx - internal.currSkier.posX;
    const dirZ = sz - internal.currSkier.posZ;
    const dirLen = Math.hypot(dirX, dirZ) || 1;
    internal.currSkier.velX = (dirX / dirLen) * 22;
    internal.currSkier.velZ = (dirZ / dirLen) * 22;
    internal.currSkier.velY = -4;
    internal.currSkier.speed = 22;

    const wipeouts: Array<{ hazardId: string; effect: string }> = [];
    let recoveredCount = 0;
    activeSim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
      wipeouts.push({ hazardId: ev.hazardId, effect: ev.effect });
    });
    activeSim.eventBus.on('PLAYER_RECOVERED', () => {
      recoveredCount++;
    });

    const intent = createMutablePlayerIntent();
    let minSignedDist = Infinity;
    for (let t = 0; t < 60 && wipeouts.length === 0; t++) {
      activeSim.savePreviousPoses();
      activeSim.step(FIXED_DT, intent);
      minSignedDist = Math.min(minSignedDist, obbSignedDist(st.currSkier.posX, st.currSkier.posZ));
    }

    expect(wipeouts).toHaveLength(1);
    expect(wipeouts[0]).toEqual({ hazardId: targetDefId, effect: 'wipeout' });
    expect(st.skierState).toBe('wipeout');
    expect(minSignedDist).toBeGreaterThanOrEqual(0.2);

    // Step through tumble and recovery until recovered
    for (let t = 0; t < 120 && recoveredCount === 0; t++) {
      activeSim.savePreviousPoses();
      activeSim.step(FIXED_DT, intent);
      expect(obbSignedDist(st.currSkier.posX, st.currSkier.posZ)).toBeGreaterThanOrEqual(0.2);
    }

    expect(recoveredCount).toBe(1);
    expect(st.skierState).toBe('skiing');
    expect(st.invulnerableTimerSec).toBeGreaterThan(0);
    expect(obbSignedDist(st.currSkier.posX, st.currSkier.posZ)).toBeGreaterThanOrEqual(0.35);

    // Drive straight at the building wall while invulnerable: still physically impassable & no double wipeout
    const invSurf = activeSim.sampleSurface(sx, sz + 9);
    internal.currSkier.posX = sx;
    internal.currSkier.posZ = sz + 9;
    internal.currSkier.posY = invSurf.groundY;
    internal.currSkier.headingRad = 0;
    internal.currSkier.velX = 0;
    internal.currSkier.velY = -3;
    internal.currSkier.velZ = -20;
    internal.currSkier.grounded = true;
    internal.surfaceSample.segmentId = invSurf.segmentId;
    internal.surfaceSample.s = invSurf.s;

    let minInvDist = Infinity;
    for (let t = 0; t < 30 && st.invulnerableTimerSec > FIXED_DT; t++) {
      activeSim.savePreviousPoses();
      activeSim.step(FIXED_DT, intent);
      minInvDist = Math.min(minInvDist, obbSignedDist(st.currSkier.posX, st.currSkier.posZ));
    }
    expect(minInvDist).toBeGreaterThanOrEqual(0.2);
    expect(wipeouts).toHaveLength(1);
    expect(st.currSkier.posZ).toBeGreaterThan(sz - hd * 0.5);

    activeSim.dispose();
  });

  it('bakes variable ramp presets across all 5 stages, respects clearances/fallback, and protects delivery zones', () => {
    const buildStraightSeg = (stage: StageDef, segId: number): TrailSegment =>
      new TrailSegment({
        id: segId,
        slot: 'curr',
        stage,
        seed: segId * 131,
        length: 300,
        startPosX: 0,
        startPosY: 0,
        startPosZ: 0,
        startYawRad: 0,
        startPitchRad: -0.25,
        startHalfWidth: stage.terrain.halfWidth[0],
        endHalfWidth: stage.terrain.halfWidth[0],
        prevSegmentId: null,
        hasFork: false,
        leftStageId: null,
        rightStageId: null,
        isForkChild: false,
        forkSide: 'none',
        seamWorldX: 0,
        seamWorldY: -75,
        seamWorldZ: -300,
        seamYawRad: 0,
      });

    const bakeAndAuditStage = (stage: StageDef): Record<string, number> => {
      const engine = new LayoutEngine(42);
      const pools = new EntityPools();
      const counts: Record<string, number> = {
        ski_ramp_gentle: 0,
        ski_ramp_standard: 0,
        ski_ramp_steep: 0,
      };
      const frameStart = createSpineFrameOut();

      for (let segId = 1; segId <= 120; segId++) {
        pools.clear();
        const seg = buildStraightSeg(stage, segId);
        engine.bakeSegment(seg, pools);

        // Nearest-spine-sample projection (1 m steps) so curved spines map world XZ back to s
        const sampleCount = Math.floor(seg.length) + 1;
        const spineX = new Float64Array(sampleCount);
        const spineZ = new Float64Array(sampleCount);
        for (let k = 0; k < sampleCount; k++) {
          seg.sampleSpineFrame(k, frameStart);
          spineX[k] = frameStart.posX;
          spineZ[k] = frameStart.posZ;
        }
        const projectS = (wx: number, wz: number): number => {
          let best = 0;
          let bestD = Infinity;
          for (let k = 0; k < sampleCount; k++) {
            const d = (wx - spineX[k]!) ** 2 + (wz - spineZ[k]!) ** 2;
            if (d < bestD) {
              bestD = d;
              best = k;
            }
          }
          return best;
        };
        const tol = 2.0; // projection resolution tolerance (m)

        for (let r = 0; r < pools.ramps.count; r++) {
          const id = pools.ramps.defIds[r]!;
          counts[id] = (counts[id] ?? 0) + 1;

          const rampS = projectS(pools.ramps.posX[r]!, pools.ramps.posZ[r]!);
          // A ramp truly inside a crest window would have both tolerance probes inside it
          expect(seg.isNearCrestPocket(rampS - 1.5) && seg.isNearCrestPocket(rampS + 1.5)).toBe(false);

          const clearAfter = getRampDef(id)?.landingClearanceM ?? 28;
          for (let d = 0; d < pools.deliveryZones.count; d++) {
            const ds = projectS(pools.deliveryZones.posX[d]!, pools.deliveryZones.posZ[d]!);
            const clearsDelivery = ds < rampS - 10 + tol || ds > rampS + clearAfter + 10 - tol;
            expect(clearsDelivery).toBe(true);
          }
          for (let h = 0; h < pools.hazards.count; h++) {
            const hDef = getHazardDef(pools.hazards.defIds[h]!);
            if (!hDef?.lethal) continue;
            const hs = projectS(pools.hazards.posX[h]!, pools.hazards.posZ[h]!);
            const clearsHazard = hs < rampS - 4 + tol || hs > rampS + clearAfter - tol;
            expect(clearsHazard).toBe(true);
          }
        }
      }
      return counts;
    };

    const stageIds = ['powder-bowl', 'sunny-blue', 'granite-gorge', 'icy-black', 'blizzard-ridge'] as const;
    const byStage = new Map<string, Record<string, number>>();
    for (const stageId of stageIds) {
      const counts = bakeAndAuditStage(getStageDef(stageId)!);
      const total =
        counts.ski_ramp_gentle! + counts.ski_ramp_standard! + counts.ski_ramp_steep!;
      expect(total).toBeGreaterThan(0);
      byStage.set(stageId, counts);
    }

    const powderCounts = byStage.get('powder-bowl')!;
    const icyCounts = byStage.get('icy-black')!;
    const blizzardCounts = byStage.get('blizzard-ridge')!;

    expect(powderCounts.ski_ramp_gentle!).toBeGreaterThan(powderCounts.ski_ramp_steep!);
    expect(powderCounts.ski_ramp_gentle!).toBeGreaterThan(0);
    expect(icyCounts.ski_ramp_steep!).toBeGreaterThan(icyCounts.ski_ramp_gentle!);
    expect(blizzardCounts.ski_ramp_steep!).toBeGreaterThan(blizzardCounts.ski_ramp_gentle!);

    // Stage without layout.ramps falls back cleanly to ski_ramp_standard
    const sunnyBase = getStageDef('sunny-blue')!;
    const fallbackStage: StageDef = {
      ...sunnyBase,
      terrain: { ...sunnyBase.terrain, rampChance: 1.0 },
      layout: { ...sunnyBase.layout, ramps: undefined },
    };
    const fallbackCounts = bakeAndAuditStage(fallbackStage);
    expect(fallbackCounts.ski_ramp_standard!).toBeGreaterThan(0);
    expect(fallbackCounts.ski_ramp_gentle!).toBe(0);
    expect(fallbackCounts.ski_ramp_steep!).toBe(0);
  });

  it('spawns floating aerial presents on ramp arcs that cannot be collected from the ground but are collected mid-air', () => {
    let sim: SkiSimulation | null = null;
    let rIdx = -1;
    for (let seed = 100; seed <= 300; seed++) {
      const candidate = new SkiSimulation({ seed, startStageId: 'icy-black', skierId: 'skier_fox' });
      const cst = candidate.getState();
      const currId = cst.trailWindow.curr.id;
      for (let r = 0; r < cst.entities.ramps.count; r++) {
        if (cst.entities.ramps.segmentIds[r] === currId) {
          sim = candidate;
          rIdx = r;
          break;
        }
      }
      if (sim) break;
      candidate.dispose();
    }
    expect(sim).not.toBeNull();
    expect(rIdx).toBeGreaterThanOrEqual(0);
    const s = sim!;
    const st = s.getState();
    const mf = st.mountainField;
    const ramps = st.entities.ramps;
    const presents = st.entities.presents;

    const rx = ramps.posX[rIdx]!;
    const rz = ramps.posZ[rIdx]!;
    const ryaw = ramps.yawRad[rIdx]!;
    const rpitch = ramps.pitchRad[rIdx]!;
    const segId = ramps.segmentIds[rIdx]!;

    // Locate aerial presents floating cleanly downhill of the selected ramp
    const fwdX = -Math.sin(ryaw);
    const fwdZ = -Math.cos(ryaw);
    const aerialIndices: number[] = [];
    for (let i = 0; i < presents.count; i++) {
      if (presents.segmentIds[i] !== segId) continue;
      const gy = mf.evaluateHeight(presents.posX[i]!, presents.posZ[i]!);
      const along = (presents.posX[i]! - rx) * fwdX + (presents.posZ[i]! - rz) * fwdZ;
      if (presents.posY[i]! - gy >= 2.2 && along > 3 && along < 68) {
        aerialIndices.push(i);
      }
    }
    expect(aerialIndices.length).toBeGreaterThan(0);

    // 1. Passing directly underneath on the ground must NOT collect the floating gift
    const p0 = aerialIndices[0]!;
    const px = presents.posX[p0]!;
    const pz = presents.posZ[p0]!;
    const groundUnderY = mf.evaluateHeight(px, pz);
    const internal = st as unknown as {
      currSkier: {
        posX: number;
        posY: number;
        posZ: number;
        velX: number;
        velY: number;
        velZ: number;
        headingRad: number;
        grounded: boolean;
      };
    };
    internal.currSkier.posX = px;
    internal.currSkier.posY = groundUnderY;
    internal.currSkier.posZ = pz;
    internal.currSkier.velX = fwdX * 12;
    internal.currSkier.velY = 0;
    internal.currSkier.velZ = fwdZ * 12;
    internal.currSkier.headingRad = ryaw;
    internal.currSkier.grounded = true;
    const intent = createMutablePlayerIntent();
    s.savePreviousPoses();
    s.step(FIXED_DT, intent);
    expect(presents.collected[p0]).toBe(0);

    // 2. Re-read ramp position in case step 1 triggered WORLD_REBASED, then launch off the ramp!
    const rx2 = ramps.posX[rIdx]!;
    const rz2 = ramps.posZ[rIdx]!;
    const entryX = rx2 - fwdX * 8;
    const entryZ = rz2 - fwdZ * 8;
    const entryY = mf.evaluateHeight(entryX, entryZ);
    const launchSpd = 34;
    internal.currSkier.posX = entryX;
    internal.currSkier.posY = entryY;
    internal.currSkier.posZ = entryZ;
    internal.currSkier.headingRad = ryaw;
    internal.currSkier.velX = fwdX * launchSpd * Math.cos(rpitch);
    internal.currSkier.velY = launchSpd * Math.sin(rpitch);
    internal.currSkier.velZ = fwdZ * launchSpd * Math.cos(rpitch);
    internal.currSkier.grounded = true;

    for (let t = 0; t < 180; t++) {
      s.savePreviousPoses();
      s.step(FIXED_DT, intent);
      if (aerialIndices.some((idx) => presents.collected[idx] === 1)) break;
    }
    expect(aerialIndices.some((idx) => presents.collected[idx] === 1)).toBe(true);
    s.dispose();
  });

  it('applies continuous brakeAmount proportionally from parallel glide (0) to full snowplow wedge (1)', () => {
    const runWithBrakeAmount = (brakeAmount: number): { endSpeed: number; brakeAmount: number } => {
      const sim = new SkiSimulation({ seed: 21, startStageId: 'powder-bowl' });
      const st = sim.getState();
      const internal = st as unknown as {
        currSkier: { velX: number; velY: number; velZ: number; speed: number };
      };
      // Start at 22 m/s downhill on powder-bowl
      const surf = st.surfaceSample;
      internal.currSkier.velX = surf.tangentX * 22;
      internal.currSkier.velY = surf.tangentY * 22;
      internal.currSkier.velZ = surf.tangentZ * 22;
      internal.currSkier.speed = 22;

      const intent = createMutablePlayerIntent();
      intent.brake = brakeAmount > 0.08;
      intent.brakeAmount = brakeAmount;
      for (let i = 0; i < 30; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }
      const res = {
        endSpeed: st.currSkier.speed,
        brakeAmount: st.currSkier.brakeAmount ?? 0,
      };
      sim.dispose();
      return res;
    };

    const parallel = runWithBrakeAmount(0);
    const half = runWithBrakeAmount(0.5);
    const full = runWithBrakeAmount(1.0);

    expect(parallel.brakeAmount).toBe(0);
    expect(half.brakeAmount).toBeCloseTo(0.5, 4);
    expect(full.brakeAmount).toBe(1);
    expect(parallel.endSpeed).toBeGreaterThan(half.endSpeed + 2.0);
    expect(half.endSpeed).toBeGreaterThan(full.endSpeed + 2.0);
  });

  it('exercises distinct perks & handling abilities across Fox, Badger, Jackalope, Gnome, Nutcracker, and Clockwork Man', () => {
    // 1. Badger (pickupRadiusScale: 1.45, deliveryRadiusScale: 1.30) collects parcel at 2.85m and delivers wider than Nutcracker/Fox
    const probePickupRadius = (skierId: string): number => {
      const sim = new SkiSimulation({ seed: 31, startStageId: 'powder-bowl', skierId });
      const st = sim.getState();
      const presents = st.entities.presents;
      let targetIdx = -1;
      for (let i = 0; i < presents.count; i++) {
        if (presents.defIds[i] === 'gift_common' && presents.collected[i] === 0) {
          targetIdx = i;
          break;
        }
      }
      expect(targetIdx).toBeGreaterThanOrEqual(0);
      const px = presents.posX[targetIdx]!;
      const py = presents.posY[targetIdx]!;
      const pz = presents.posZ[targetIdx]!;
      const surf = sim.sampleSurface(px + 2.85, pz);
      const internal = st as unknown as {
        currSkier: {
          posX: number;
          posY: number;
          posZ: number;
          velX: number;
          velY: number;
          velZ: number;
          grounded: boolean;
        };
        surfaceSample: ReturnType<typeof createSurfaceSample>;
      };
      internal.currSkier.posX = px + 2.85;
      internal.currSkier.posY = Math.abs(surf.groundY - py) <= 0.8 ? surf.groundY : py;
      internal.currSkier.posZ = pz;
      internal.currSkier.velX = 0;
      internal.currSkier.velY = 0;
      internal.currSkier.velZ = 0;
      internal.currSkier.grounded = true;
      internal.surfaceSample.segmentId = surf.segmentId;
      internal.surfaceSample.s = surf.s;

      sim.savePreviousPoses();
      sim.step(FIXED_DT, createMutablePlayerIntent());
      const carried = sim.getState().carriedCount;
      sim.dispose();
      return carried;
    };
    expect(probePickupRadius('skier_badger')).toBe(1);
    expect(probePickupRadius('skier_fox')).toBe(0);
    expect(probePickupRadius('skier_nutcracker')).toBe(0);

    const probeWideDelivery = (skierId: string): number => {
      const sim = new SkiSimulation({ seed: 101, startStageId: 'powder-bowl', skierId });
      const st = sim.getState();
      const zones = st.entities.deliveryZones;
      expect(zones.count).toBeGreaterThan(0);
      const zx = zones.posX[0]!;
      const zz = zones.posZ[0]!;
      const yaw = zones.yawRad[0]!;
      const rad = zones.radius[0]!;
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);
      const offsetX = zx + rightX * (rad * 1.15);
      const offsetZ = zz + rightZ * (rad * 1.15);
      const zSurf = sim.sampleSurface(offsetX, offsetZ);
      const internal = st as unknown as {
        carriedCount: number;
        carriedPresentDefIds: string[];
        currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number };
        surfaceSample: ReturnType<typeof createSurfaceSample>;
      };
      internal.carriedCount = 1;
      internal.carriedPresentDefIds[0] = 'gift_common';
      internal.currSkier.posX = offsetX;
      internal.currSkier.posY = zSurf.groundY;
      internal.currSkier.posZ = offsetZ;
      internal.currSkier.velX = 0;
      internal.currSkier.velY = 0;
      internal.currSkier.velZ = 0;
      internal.surfaceSample.segmentId = zSurf.segmentId;
      internal.surfaceSample.s = zSurf.s;

      sim.savePreviousPoses();
      sim.step(FIXED_DT, createMutablePlayerIntent());
      const delivered = sim.getState().deliveredTotal;
      sim.dispose();
      return delivered;
    };
    expect(probeWideDelivery('skier_badger')).toBe(1);
    expect(probeWideDelivery('skier_fox')).toBe(0);

    // 2. Badger (stumbleGuard: 1) drops fewer gifts & keeps more speed on stumble, and reduces wipeout duration,
    //    while wipeouts always drop all carried gifts for every courier
    const probeHazardImpact = (
      skierId: string,
      hazardDefId: 'boulder_small' | 'boulder_large',
      initialGifts: number,
    ): { dropped: number; postSpeed: number; wipeoutDurationSec: number; effect: string } => {
      let foundSeed = -1;
      for (let seed = 10; seed <= 120; seed++) {
        const probe = new SkiSimulation({ seed, startStageId: 'sunny-blue', skierId });
        const haz = probe.getState().entities.hazards;
        let hasTarget = false;
        for (let i = 0; i < haz.count; i++) {
          if (haz.defIds[i] === hazardDefId) {
            hasTarget = true;
            break;
          }
        }
        probe.dispose();
        if (hasTarget) {
          foundSeed = seed;
          break;
        }
      }
      expect(foundSeed).toBeGreaterThanOrEqual(0);

      const sim = new SkiSimulation({ seed: foundSeed, startStageId: 'sunny-blue', skierId });
      const st = sim.getState();
      const hazards = st.entities.hazards;
      let idx = -1;
      for (let i = 0; i < hazards.count; i++) {
        if (hazards.defIds[i] === hazardDefId) {
          idx = i;
          break;
        }
      }
      expect(idx).toBeGreaterThanOrEqual(0);

      let impactEvent: { effect: string; presentsDropped: number } | null = null;
      sim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
        impactEvent = { effect: ev.effect, presentsDropped: ev.presentsDropped };
      });

      const internal = st as unknown as {
        carriedCount: number;
        carriedPresentDefIds: string[];
        currSkier: {
          posX: number;
          posY: number;
          posZ: number;
          velX: number;
          velY: number;
          velZ: number;
          speed: number;
          grounded: boolean;
        };
        surfaceSample: ReturnType<typeof createSurfaceSample>;
      };
      internal.carriedCount = initialGifts;
      for (let k = 0; k < initialGifts; k++) {
        internal.carriedPresentDefIds[k] = 'gift_common';
      }

      const hx = hazards.posX[idx]!;
      const hy = hazards.posY[idx]!;
      const hz = hazards.posZ[idx]!;
      const hSurf = sim.sampleSurface(hx, hz);
      internal.currSkier.posX = hx;
      internal.currSkier.posY = hy;
      internal.currSkier.posZ = hz;
      internal.currSkier.velX = hSurf.tangentX * 20;
      internal.currSkier.velY = hSurf.tangentY * 20;
      internal.currSkier.velZ = hSurf.tangentZ * 20;
      internal.currSkier.speed = 20;
      internal.currSkier.grounded = true;
      internal.surfaceSample.segmentId = hSurf.segmentId;
      internal.surfaceSample.s = hSurf.s;

      sim.savePreviousPoses();
      sim.step(FIXED_DT, createMutablePlayerIntent());
      const result = {
        dropped: impactEvent!.presentsDropped,
        postSpeed: st.currSkier.speed,
        wipeoutDurationSec: st.wipeoutDurationSec,
        effect: impactEvent!.effect,
      };
      sim.dispose();
      return result;
    };

    const badgerStumble = probeHazardImpact('skier_badger', 'boulder_small', 2);
    const jackalopeStumble = probeHazardImpact('skier_jackalope', 'boulder_small', 2);
    expect(badgerStumble.effect).toBe('stumble');
    expect(badgerStumble.dropped).toBe(0);
    expect(jackalopeStumble.dropped).toBe(1);
    expect(badgerStumble.postSpeed).toBeGreaterThan(jackalopeStumble.postSpeed + 2.5);

    const badgerWipeout = probeHazardImpact('skier_badger', 'boulder_large', 3);
    const jackalopeWipeout = probeHazardImpact('skier_jackalope', 'boulder_large', 3);
    expect(badgerWipeout.effect).toBe('wipeout');
    expect(badgerWipeout.dropped).toBe(3);
    expect(jackalopeWipeout.dropped).toBe(3);
    expect(badgerWipeout.wipeoutDurationSec).toBeCloseTo(0.7225, 4);
    expect(jackalopeWipeout.wipeoutDurationSec).toBeCloseTo(1.25, 4);

    // 3. Jackalope (airBoost: 1.24) achieves higher ramp lip launch velY & airtime + sharper mid-air steering than Badger
    let rampSeed = -1;
    for (let seed = 100; seed <= 300; seed++) {
      const candidate = new SkiSimulation({ seed, startStageId: 'icy-black', skierId: 'skier_jackalope' });
      const cst = candidate.getState();
      const currId = cst.trailWindow.curr.id;
      for (let r = 0; r < cst.entities.ramps.count; r++) {
        if (cst.entities.ramps.segmentIds[r] === currId) {
          rampSeed = seed;
          break;
        }
      }
      candidate.dispose();
      if (rampSeed >= 0) break;
    }
    expect(rampSeed).toBeGreaterThanOrEqual(0);

    const runRampLaunch = (skierId: string): { peakVelY: number; peakClearance: number } => {
      const sim = new SkiSimulation({ seed: rampSeed, startStageId: 'icy-black', skierId });
      const st = sim.getState();
      const ramps = st.entities.ramps;
      const mf = st.mountainField;
      let rIdx = -1;
      for (let r = 0; r < ramps.count; r++) {
        if (ramps.segmentIds[r] === st.trailWindow.curr.id) {
          rIdx = r;
          break;
        }
      }
      expect(rIdx).toBeGreaterThanOrEqual(0);

      const rx = ramps.posX[rIdx]!;
      const rz = ramps.posZ[rIdx]!;
      const ryaw = ramps.yawRad[rIdx]!;
      const rpitch = ramps.pitchRad[rIdx]!;
      const fwdX = -Math.sin(ryaw);
      const fwdZ = -Math.cos(ryaw);
      const entryX = rx - fwdX * 7.5;
      const entryZ = rz - fwdZ * 7.5;
      const entryY = mf.evaluateHeight(entryX, entryZ);
      const entrySurf = sim.sampleSurface(entryX, entryZ);

      const internal = st as unknown as {
        currSkier: {
          posX: number;
          posY: number;
          posZ: number;
          velX: number;
          velY: number;
          velZ: number;
          headingRad: number;
          grounded: boolean;
        };
        surfaceSample: ReturnType<typeof createSurfaceSample>;
      };
      internal.currSkier.posX = entryX;
      internal.currSkier.posY = entryY;
      internal.currSkier.posZ = entryZ;
      internal.currSkier.headingRad = ryaw;
      internal.currSkier.velX = fwdX * 32 * Math.cos(rpitch);
      internal.currSkier.velY = 32 * Math.sin(rpitch);
      internal.currSkier.velZ = fwdZ * 32 * Math.cos(rpitch);
      internal.currSkier.grounded = true;
      internal.surfaceSample.segmentId = entrySurf.segmentId;
      internal.surfaceSample.s = entrySurf.s;

      let peakVelY = -Infinity;
      let peakClearance = 0;
      const intent = createMutablePlayerIntent();
      for (let t = 0; t < 120; t++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
        const groundUnder = mf.evaluateHeight(st.currSkier.posX, st.currSkier.posZ);
        peakVelY = Math.max(peakVelY, st.currSkier.velY);
        peakClearance = Math.max(peakClearance, st.currSkier.posY - groundUnder);
      }
      sim.dispose();
      return { peakVelY, peakClearance };
    };

    const jackalopeLip = runRampLaunch('skier_jackalope');
    const badgerLip = runRampLaunch('skier_badger');
    expect(jackalopeLip.peakVelY).toBeGreaterThan(badgerLip.peakVelY + 0.5);
    expect(jackalopeLip.peakClearance).toBeGreaterThan(badgerLip.peakClearance + 0.3);

    const measureAirTurn = (skierId: string): number => {
      const sim = new SkiSimulation({ seed: 14, startStageId: 'powder-bowl', skierId });
      const st = sim.getState();
      const internal = st as unknown as {
        currSkier: { posY: number; velY: number; grounded: boolean; headingRad: number };
      };
      const startHeading = st.currSkier.headingRad;
      internal.currSkier.posY += 5.0;
      internal.currSkier.velY = 8.0;
      internal.currSkier.grounded = false;
      const intent = createMutablePlayerIntent();
      intent.steer = 1;
      for (let i = 0; i < 20; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }
      const endHeading = st.currSkier.headingRad;
      sim.dispose();
      return Math.abs(Math.atan2(Math.sin(endHeading - startHeading), Math.cos(endHeading - startHeading)));
    };
    expect(measureAirTurn('skier_jackalope')).toBeGreaterThan(measureAirTurn('skier_badger') + 0.08);

    // 4. Gnome (powderFloat: 1.45) loses less speed to deep powder drag than Nutcracker
    const runPowderGlide = (skierId: string): number => {
      const sim = new SkiSimulation({ seed: 25, startStageId: 'powder-bowl', skierId });
      const st = sim.getState();
      const seg = st.trailWindow.curr as unknown as {
        patches: { s: number; x: number; radiusS: number; radiusX: number; surfaceType: 'powder' }[];
      };
      seg.patches.push({ s: 35, x: 0, radiusS: 60, radiusX: 30, surfaceType: 'powder' });
      const internal = st as unknown as {
        currSkier: { velX: number; velY: number; velZ: number; speed: number };
      };
      const surf = st.surfaceSample;
      internal.currSkier.velX = surf.tangentX * 26;
      internal.currSkier.velY = surf.tangentY * 26;
      internal.currSkier.velZ = surf.tangentZ * 26;
      internal.currSkier.speed = 26;

      const intent = createMutablePlayerIntent();
      for (let i = 0; i < 60; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }
      const endSpeed = st.currSkier.speed;
      sim.dispose();
      return endSpeed;
    };
    expect(runPowderGlide('skier_gnome')).toBeGreaterThan(runPowderGlide('skier_nutcracker') + 0.5);

    // 5. Clockwork Man (daylightClock: 1) adds flat +1s per delivered gift without artificial per-delivery caps
    const runClockDelivery = (skierId: string, giftIds: readonly string[]): number => {
      const sim = new SkiSimulation({
        seed: 101,
        startStageId: 'powder-bowl',
        gameMode: 'sunset',
        initialClockSec: 30,
        maxClockSec: 90,
        skierId,
      });
      let bonus = 0;
      sim.eventBus.on('PRESENT_DELIVERED', (ev) => {
        bonus = ev.timeBonusSec;
      });
      const st = sim.getState();
      const zones = st.entities.deliveryZones;
      expect(zones.count).toBeGreaterThan(0);
      const internal = st as unknown as {
        carriedCount: number;
        carriedPresentDefIds: string[];
        currSkier: { posX: number; posY: number; posZ: number };
        surfaceSample: ReturnType<typeof createSurfaceSample>;
      };
      internal.carriedCount = giftIds.length;
      for (let k = 0; k < giftIds.length; k++) {
        internal.carriedPresentDefIds[k] = giftIds[k]!;
      }
      internal.currSkier.posX = zones.posX[0]!;
      internal.currSkier.posY = zones.posY[0]!;
      internal.currSkier.posZ = zones.posZ[0]!;
      const zSurf = sim.sampleSurface(zones.posX[0]!, zones.posZ[0]!);
      internal.surfaceSample.segmentId = zSurf.segmentId;
      internal.surfaceSample.s = zSurf.s;

      sim.savePreviousPoses();
      sim.step(FIXED_DT, createMutablePlayerIntent());
      sim.dispose();
      return bonus;
    };

    // gift_common (3s) + gift_rare (10s) + gift_deluxe (15s) = 28s base; Clockwork adds +3s (3 gifts)
    const foxNormalDelivery = runClockDelivery('skier_fox', ['gift_common', 'gift_rare', 'gift_deluxe']);
    const clockworkNormalDelivery = runClockDelivery('skier_clockwork', [
      'gift_common',
      'gift_rare',
      'gift_deluxe',
    ]);
    expect(foxNormalDelivery).toBe(28);
    expect(clockworkNormalDelivery).toBe(31);

    // 4 x gift_deluxe = 60s base; Clockwork adds +4s = 64s (zero artificial 18s cap)
    const foxLargeDelivery = runClockDelivery('skier_fox', [
      'gift_deluxe',
      'gift_deluxe',
      'gift_deluxe',
      'gift_deluxe',
    ]);
    const clockworkLargeDelivery = runClockDelivery('skier_clockwork', [
      'gift_deluxe',
      'gift_deluxe',
      'gift_deluxe',
      'gift_deluxe',
    ]);
    expect(foxLargeDelivery).toBe(60);
    expect(clockworkLargeDelivery).toBe(64);
  });

  it('activates/refreshes 6s Golden Glow on slalom gates, ramps, and forks, locks 2x gift points, and respects full pack cap', () => {
    const sim = new SkiSimulation({
      seed: 101,
      startStageId: 'blizzard-ridge',
      gameMode: 'sunset',
      skierId: 'skier_fox',
      initialClockSec: 75,
      maxClockSec: 90,
    });
    const st = sim.getState();
    const internal = st as unknown as {
      goldenGlowRemainingSec: number;
      currSkier: {
        posX: number;
        posY: number;
        posZ: number;
        velX: number;
        velY: number;
        velZ: number;
        headingRad: number;
        grounded: boolean;
      };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };
    const glowSources: string[] = [];
    const pickups: Array<{ lockedPoints: number; timeBonusSec: number; isGlowing: boolean }> = [];
    const deliveries: Array<{ pointsAwarded: number; timeBonusSec: number }> = [];
    sim.eventBus.on('GOLDEN_GLOW_ACTIVATED', (ev) => glowSources.push(ev.source));
    sim.eventBus.on('PRESENT_PICKED_UP', (ev) =>
      pickups.push({
        lockedPoints: ev.lockedPoints,
        timeBonusSec: ev.timeBonusSec,
        isGlowing: ev.isGlowing,
      }),
    );
    sim.eventBus.on('PRESENT_DELIVERED', (ev) =>
      deliveries.push({ pointsAwarded: ev.pointsAwarded, timeBonusSec: ev.timeBonusSec }),
    );

    const gates = st.entities.slalomGates;
    expect(gates.count).toBeGreaterThan(0);
    const gx = gates.posX[0]!;
    const gy = gates.posY[0]!;
    const gz = gates.posZ[0]!;
    const gyaw = gates.yawRad[0]!;
    const gfwdX = -Math.sin(gyaw);
    const gfwdZ = -Math.cos(gyaw);

    // Passing outside the gate poles does NOT activate Golden Glow
    const grightX = Math.cos(gyaw);
    const grightZ = -Math.sin(gyaw);
    internal.currSkier.posX = gx - gfwdX * 1.0 + grightX * (gates.halfWidth[0]! + 2.5);
    internal.currSkier.posY = gy;
    internal.currSkier.posZ = gz - gfwdZ * 1.0 + grightZ * (gates.halfWidth[0]! + 2.5);
    internal.currSkier.velX = gfwdX * 24;
    internal.currSkier.velY = 0;
    internal.currSkier.velZ = gfwdZ * 24;
    sim.savePreviousPoses();
    sim.step(0.05, createMutablePlayerIntent());
    sim.savePreviousPoses();
    sim.step(0.05, createMutablePlayerIntent());
    expect(glowSources).toEqual([]);
    expect(gates.passed[0]).toBe(0);
    expect(st.goldenGlowRemainingSec).toBe(0);

    // Cleanly crossing between the poles activates 6.0s Golden Glow
    // Re-read gate coordinates in case the outside pass triggered a 128 m origin rebase.
    const gx2 = gates.posX[0]!;
    const gy2 = gates.posY[0]!;
    const gz2 = gates.posZ[0]!;
    internal.currSkier.posX = gx2 - gfwdX * 0.5;
    internal.currSkier.posY = gy2;
    internal.currSkier.posZ = gz2 - gfwdZ * 0.5;
    internal.currSkier.velX = gfwdX * 30;
    internal.currSkier.velY = -4;
    internal.currSkier.velZ = gfwdZ * 30;
    sim.savePreviousPoses();
    sim.step(0.05, createMutablePlayerIntent());
    expect(glowSources).toContain('slalom_gate');
    expect(gates.passed[0]).toBe(1);
    expect(st.goldenGlowRemainingSec).toBeCloseTo(6.0, 2);

    // Pick up first present while glowing -> points lock at 2x basePoints, time stays base whole seconds
    const presents = st.entities.presents;
    expect(presents.count).toBeGreaterThanOrEqual(2);
    const p0Def = presents.defIds[0]!;
    const p0Surf = sim.sampleSurface(presents.posX[0]!, presents.posZ[0]!);
    internal.currSkier.posX = presents.posX[0]!;
    internal.currSkier.posY = presents.posY[0]!;
    internal.currSkier.posZ = presents.posZ[0]!;
    internal.surfaceSample.segmentId = p0Surf.segmentId;
    internal.surfaceSample.s = p0Surf.s;
    sim.savePreviousPoses();
    sim.step(FIXED_DT, createMutablePlayerIntent());
    expect(pickups.length).toBeGreaterThanOrEqual(1);
    const firstPickup = pickups[0]!;
    expect(firstPickup.isGlowing).toBe(true);
    expect(st.goldenPickupsTotal).toBeGreaterThanOrEqual(1);

    // Wait for Golden Glow to expire and collect another uncollected present -> 1x base points
    const prevGlowCount = pickups.length;
    internal.goldenGlowRemainingSec = 0;
    let secondIdx = -1;
    for (let i = 1; i < presents.count; i++) {
      if (presents.collected[i] === 0) {
        secondIdx = i;
        break;
      }
    }
    expect(secondIdx).toBeGreaterThan(0);
    const p1Surf = sim.sampleSurface(presents.posX[secondIdx]!, presents.posZ[secondIdx]!);
    internal.currSkier.posX = presents.posX[secondIdx]!;
    internal.currSkier.posY = presents.posY[secondIdx]!;
    internal.currSkier.posZ = presents.posZ[secondIdx]!;
    internal.surfaceSample.segmentId = p1Surf.segmentId;
    internal.surfaceSample.s = p1Surf.s;
    sim.savePreviousPoses();
    sim.step(FIXED_DT, createMutablePlayerIntent());
    expect(pickups.length).toBeGreaterThan(prevGlowCount);
    const secondPickup = pickups[pickups.length - 1]!;
    expect(secondPickup.isGlowing).toBe(false);
    expect(p0Def.length).toBeGreaterThan(0);

    // Delivery pays the exact sum of locked points and whole daylight seconds (no stage/combo multipliers)
    const expectedSum = st.pendingDeliveryPoints;
    const expectedTime = st.pendingDeliveryTimeSec;
    const zones = st.entities.deliveryZones;
    expect(zones.count).toBeGreaterThan(0);
    const zSurf = sim.sampleSurface(zones.posX[0]!, zones.posZ[0]!);
    internal.currSkier.posX = zones.posX[0]!;
    internal.currSkier.posY = zones.posY[0]!;
    internal.currSkier.posZ = zones.posZ[0]!;
    internal.surfaceSample.segmentId = zSurf.segmentId;
    internal.surfaceSample.s = zSurf.s;
    sim.savePreviousPoses();
    sim.step(FIXED_DT, createMutablePlayerIntent());
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.pointsAwarded).toBe(expectedSum);
    expect(deliveries[0]!.timeBonusSec).toBe(expectedTime);
    expect(st.score).toBe(expectedSum);
    expect(st.pendingDeliveryPoints).toBe(0);

    // Full pack does NOT collect extra trail presents
    let thirdIdx = -1;
    for (let i = 0; i < presents.count; i++) {
      if (presents.collected[i] === 0) {
        thirdIdx = i;
        break;
      }
    }
    expect(thirdIdx).toBeGreaterThanOrEqual(0);
    (internal as unknown as { carriedCount: number }).carriedCount = st.maxCarryCapacity;
    const pickupsBeforeFull = pickups.length;
    internal.currSkier.posX = presents.posX[thirdIdx]!;
    internal.currSkier.posY = presents.posY[thirdIdx]!;
    internal.currSkier.posZ = presents.posZ[thirdIdx]!;
    sim.savePreviousPoses();
    sim.step(FIXED_DT, createMutablePlayerIntent());
    expect(presents.collected[thirdIdx]).toBe(0);
    expect(pickups.length).toBe(pickupsBeforeFull);
    sim.dispose();

    // Launching off a ramp deck does NOT activate Golden Glow
    let rampSeed = -1;
    for (let seed = 100; seed <= 300; seed++) {
      const probe = new SkiSimulation({ seed, startStageId: 'icy-black', skierId: 'skier_jackalope' });
      const pst = probe.getState();
      for (let r = 0; r < pst.entities.ramps.count; r++) {
        if (pst.entities.ramps.segmentIds[r] === pst.trailWindow.curr.id) {
          rampSeed = seed;
          break;
        }
      }
      probe.dispose();
      if (rampSeed >= 0) break;
    }
    expect(rampSeed).toBeGreaterThanOrEqual(0);
    const rampSim = new SkiSimulation({
      seed: rampSeed,
      startStageId: 'icy-black',
      skierId: 'skier_jackalope',
    });
    const rEvents: string[] = [];
    rampSim.eventBus.on('GOLDEN_GLOW_ACTIVATED', (ev) => rEvents.push(ev.source));
    const rst = rampSim.getState();
    const rInternal = rst as unknown as {
      currSkier: {
        posX: number;
        posY: number;
        posZ: number;
        velX: number;
        velY: number;
        velZ: number;
        headingRad: number;
        grounded: boolean;
      };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };
    let rIdx = -1;
    for (let r = 0; r < rst.entities.ramps.count; r++) {
      if (rst.entities.ramps.segmentIds[r] === rst.trailWindow.curr.id) {
        rIdx = r;
        break;
      }
    }
    const rx = rst.entities.ramps.posX[rIdx]!;
    const rz = rst.entities.ramps.posZ[rIdx]!;
    const ryaw = rst.entities.ramps.yawRad[rIdx]!;
    const rpitch = rst.entities.ramps.pitchRad[rIdx]!;
    const rFwdX = -Math.sin(ryaw);
    const rFwdZ = -Math.cos(ryaw);
    const eX = rx - rFwdX * 7.0;
    const eZ = rz - rFwdZ * 7.0;
    const eSurf = rampSim.sampleSurface(eX, eZ);
    rInternal.currSkier.posX = eX;
    rInternal.currSkier.posY = rst.mountainField.evaluateHeight(eX, eZ);
    rInternal.currSkier.posZ = eZ;
    rInternal.currSkier.headingRad = ryaw;
    rInternal.currSkier.velX = rFwdX * 30 * Math.cos(rpitch);
    rInternal.currSkier.velY = 30 * Math.sin(rpitch);
    rInternal.currSkier.velZ = rFwdZ * 30 * Math.cos(rpitch);
    rInternal.currSkier.grounded = true;
    rInternal.surfaceSample.segmentId = eSurf.segmentId;
    rInternal.surfaceSample.s = eSurf.s;

    let maxAir = 0;
    const rIntent = createMutablePlayerIntent();
    for (let k = 0; k < 45; k++) {
      rampSim.savePreviousPoses();
      rampSim.step(FIXED_DT, rIntent);
      const air = rst.currSkier.posY - rst.currSkier.groundY;
      if (air > maxAir) maxAir = air;
    }
    expect(maxAir).toBeGreaterThan(1.2);
    expect(rEvents).toEqual([]);
    expect(rst.goldenGlowRemainingSec).toBe(0);
    rampSim.dispose();

    // Passing through a big stage-entry fork gate does NOT activate Golden Glow either
    const forkSim = new SkiSimulation({ seed: 101, startStageId: 'sunny-blue', skierId: 'skier_fox' });
    const fst = forkSim.getState();
    expect(fst.trailWindow.curr.fork.hasFork).toBe(true);
    const fGlow: string[] = [];
    let forkEnteredCount = 0;
    forkSim.eventBus.on('GOLDEN_GLOW_ACTIVATED', (ev) => fGlow.push(ev.source));
    forkSim.eventBus.on('FORK_ENTERED', () => {
      forkEnteredCount++;
    });
    const fInternal = fst as unknown as {
      currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };
    const fork = fst.trailWindow.curr.fork;
    const seamFwdX = -Math.sin(fork.seamYawRad);
    const seamFwdZ = -Math.cos(fork.seamYawRad);
    const nextSeg = fst.trailWindow.nextLeft!;
    const enterX = fork.seamWorldX + seamFwdX * 3.5;
    const enterZ = fork.seamWorldZ + seamFwdZ * 3.5;
    const enterSurf = forkSim.sampleSurface(enterX, enterZ, nextSeg.id, 3.5);
    fInternal.currSkier.posX = enterX;
    fInternal.currSkier.posY = fst.mountainField.evaluateHeight(enterX, enterZ);
    fInternal.currSkier.posZ = enterZ;
    fInternal.currSkier.velX = seamFwdX * 20;
    fInternal.currSkier.velY = 0;
    fInternal.currSkier.velZ = seamFwdZ * 20;
    fInternal.surfaceSample.segmentId = enterSurf.segmentId;
    fInternal.surfaceSample.s = enterSurf.s;
    forkSim.savePreviousPoses();
    forkSim.step(FIXED_DT, createMutablePlayerIntent());
    expect(forkEnteredCount).toBe(1);
    expect(fGlow).toEqual([]);
    expect(fst.goldenGlowRemainingSec).toBe(0);
    forkSim.dispose();
  });

  it('clears truncated metadata on setSkier shrink and never bypasses solid building collisions during stumble immunity', () => {
    // 1. Collect > 12 gifts with Badger (capacity 16), then shrink capacity via setSkier('skier_fox')
    const sim = new SkiSimulation({ seed: 77, startStageId: 'sunny-blue', skierId: 'skier_badger' });
    const st = sim.getState();
    const simInternals = sim as unknown as {
      pools: EntityPools;
      rebuildSpatialGrids(): void;
    };
    const startX = st.currSkier.posX;
    const startY = st.currSkier.posY;
    const startZ = st.currSkier.posZ;
    for (let i = 0; i < 14; i++) {
      simInternals.pools.presents.add(
        i % 2 === 0 ? 'gift_rare' : 'gift_uncommon',
        st.trailWindow.curr.id,
        startX,
        startY,
        startZ,
        i * 0.2,
      );
    }
    simInternals.rebuildSpatialGrids();
    sim.savePreviousPoses();
    sim.step(FIXED_DT, createMutablePlayerIntent());
    expect(st.carriedCount).toBe(14);
    const prevCount = st.carriedCount;

    let expectedFoxPoints = 0;
    let expectedFoxTime = 0;
    for (let i = 0; i < 12; i++) {
      expectedFoxPoints += st.carriedPresentPoints[i]!;
      expectedFoxTime += st.carriedPresentTimeSec[i]!;
    }

    sim.setSkier('skier_fox');
    expect(st.carriedCount).toBe(12);
    expect(st.pendingDeliveryPoints).toBe(expectedFoxPoints);
    expect(st.pendingDeliveryTimeSec).toBe(expectedFoxTime);
    for (let i = 12; i < prevCount; i++) {
      expect(st.carriedPresentDefIds[i]).toBe('');
      expect(st.carriedPresentPoints[i]).toBe(0);
      expect(st.carriedPresentTimeSec[i]).toBe(0);
      expect(st.carriedPresentGlowing[i]).toBe(0);
    }

    // 2. Solid building collision must STILL trigger even when invulnerableTimerSec > 0 from a stumble
    let structIdx = -1;
    for (let i = 0; i < st.entities.structures.count; i++) {
      if (st.entities.structures.segmentIds[i] === st.trailWindow.curr.id) {
        structIdx = i;
        break;
      }
    }
    sim.dispose();

    let bSeed = structIdx >= 0 ? 77 : -1;
    if (bSeed < 0) {
      for (let seed = 1; seed <= 50; seed++) {
        const probe = new SkiSimulation({ seed, startStageId: 'sunny-blue', skierId: 'skier_fox' });
        if (probe.getState().entities.structures.count > 0) {
          bSeed = seed;
          probe.dispose();
          break;
        }
        probe.dispose();
      }
    }
    expect(bSeed).toBeGreaterThanOrEqual(0);

    const bSim = new SkiSimulation({ seed: bSeed, startStageId: 'sunny-blue', skierId: 'skier_fox' });
    const bSt = bSim.getState();
    const bInternal = bSt as unknown as {
      currSkier: { posX: number; posY: number; posZ: number };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
      invulnerableTimerSec: number;
    };
    const structures = bSt.entities.structures;
    expect(structures.count).toBeGreaterThan(0);
    const sx = structures.posX[0]!;
    const sy = structures.posY[0]!;
    const sz = structures.posZ[0]!;
    const sStruct = bSim.sampleSurface(sx, sz);

    let hitHazardId = '';
    bSim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
      hitHazardId = ev.hazardId;
    });
    bInternal.invulnerableTimerSec = 0.55;
    bInternal.currSkier.posX = sx;
    bInternal.currSkier.posY = sy;
    bInternal.currSkier.posZ = sz;
    bInternal.surfaceSample.segmentId = sStruct.segmentId;
    bInternal.surfaceSample.s = sStruct.s;
    bSim.savePreviousPoses();
    bSim.step(FIXED_DT, createMutablePlayerIntent());
    expect(hitHazardId).toBe(structures.defIds[0]);
    bSim.dispose();
  });

  it('enforces 4-tier handling physics progression across Badger, Gnome, Fox, and Jackalope', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const slopeAngleDeg = 26;
    const slopeTan = Math.tan(degToRad(slopeAngleDeg));
    const slopeSin = Math.sin(degToRad(slopeAngleDeg));
    const slopeCos = Math.cos(degToRad(slopeAngleDeg));
    const heightAt = (_x: number, z: number): number => z * slopeTan;

    const evalNormal = (): [number, number, number] => [0, slopeCos, -slopeSin];
    const [nx, ny, nz] = evalNormal();

    const terrain: TerrainFieldView = {
      worldSeed: 1,
      originOffsetX: 0,
      originOffsetY: 0,
      originOffsetZ: 0,
      fieldRevision: 1,
      dirtyRects: [],
      stageIdTable: ['sunny-blue'],
      ackDirtyRects() {},
      collectSpinesInBounds(_minX, _maxX, _minZ, _maxZ, _padM, outSpines: SpineView[]) {
        outSpines.length = 0;
      },
      evaluateHeight: (wx, wz) => heightAt(wx, wz),
      evaluateColumn(wx, wz, out: MountainColumnOut): MountainColumnOut {
        const s = this.evaluateSample(wx, wz, createMountainSampleOut());
        Object.assign(out, s);
        return out;
      },
      evaluate(wx, wz, out: MountainSampleOut): MountainSampleOut {
        return this.evaluateSample(wx, wz, out);
      },
      evaluateSample(wx, wz, out: MountainSampleOut): MountainSampleOut {
        const h = heightAt(wx, wz);
        out.heightY = h;
        out.macroY = h;
        out.pisteWeight = 1;
        out.onPiste = true;
        out.pisteSurfaceType = 'packed';
        out.inDivider = false;
        out.dividerMask = 0;
        out.inChasmZone = false;
        out.chasmWipeoutDepth = 0;
        out.chasmRelief = 0;
        out.chasmDepthBelowSpine = 0;
        out.nearestSpineY = h;
        out.nearestSegmentId = 1;
        out.nearestStageId = 'sunny-blue';
        out.secondaryStageId = null;
        out.secondaryStageWeight = 0;
        out.nearestS = Math.max(0, -wz);
        out.nearestSignedX = wx;
        out.nearestHalfWidth = 30;
        out.downhillX = 0;
        out.downhillY = -slopeSin;
        out.downhillZ = -slopeCos;
        out.normalX = nx;
        out.normalY = ny;
        out.normalZ = nz;
        out.surfaceType = 'packed';
        return out;
      },
      sampleColumnGrid(
        originAbsX: number,
        originAbsZ: number,
        cols: number,
        rows: number,
        stepM: number,
        blockOriginY: number,
        out: TerrainGridSampleOut,
      ): void {
        for (let r = 0; r < rows; r++) {
          const wz = originAbsZ + r * stepM;
          const rowOff = r * cols;
          for (let c = 0; c < cols; c++) {
            const wx = originAbsX + c * stepM;
            const idx = rowOff + c;
            const h = heightAt(wx, wz);
            out.heights[idx] = h - blockOriginY;
            out.macroY[idx] = h - blockOriginY;
            out.normals[idx * 3] = nx;
            out.normals[idx * 3 + 1] = ny;
            out.normals[idx * 3 + 2] = nz;
            out.pisteWeight[idx] = 1;
          }
        }
      },
    };

    const surfaceQuery: SurfaceQueryView = {
      evaluateHeight: (wx, wz) => heightAt(wx, wz),
      sampleSurface(posX, posZ, _hSeg, _hS, out: SurfaceSample): SurfaceSample {
        const h = heightAt(posX, posZ);
        out.segmentId = 1;
        out.s = Math.max(0, -posZ);
        out.x = posX;
        out.groundY = h;
        out.macroY = h;
        out.normalX = nx;
        out.normalY = ny;
        out.normalZ = nz;
        out.tangentX = 0;
        out.tangentY = -slopeSin;
        out.tangentZ = -slopeCos;
        out.fallLineX = 0;
        out.fallLineY = -slopeSin;
        out.fallLineZ = -slopeCos;
        out.halfWidth = 30;
        out.surfaceType = 'packed';
        out.onPiste = true;
        out.pisteWeight = 1;
        out.inDivider = false;
        out.inChasmZone = false;
        out.chasmWipeoutDepth = 0;
        out.chasmRelief = 0;
        out.nearestSpineY = h;
        out.valid = true;
        return out;
      },
    };

    const runSlopeProbe = (
      skierId: string,
      opts: {
        initSpeed: number;
        initHeadingRad?: number;
        ticks: number;
        steerAtTick?: (t: number) => number;
        brakeAtTick?: (t: number) => boolean;
      },
    ): { endSpeed: number; endHeadingRad: number; endTuck: number } => {
      const skierDef = getSkierDef(skierId)!;
      const pools = new EntityPools();
      const solver = new JoltContactSolver(runtime, {
        skierRadius: skierDef.stats.collisionRadius,
        skierHeight: skierDef.stats.skierHeight,
      });
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const surface = createSurfaceSample();
      const intent = createMutablePlayerIntent();
      const outcome = createPhysicsStepOutcome();

      const heading = opts.initHeadingRad ?? 0;
      const fwdX = -Math.sin(heading);
      const fwdZ = -Math.cos(heading);
      const fDotN = fwdX * nx + fwdZ * nz;
      const rawFx = fwdX - fDotN * nx;
      const rawFy = -fDotN * ny;
      const rawFz = fwdZ - fDotN * nz;
      const fLen = Math.hypot(rawFx, rawFy, rawFz);

      pose.posX = 0;
      pose.posY = 0;
      pose.posZ = 0;
      pose.headingRad = heading;
      pose.velX = (rawFx / fLen) * opts.initSpeed;
      pose.velY = (rawFy / fLen) * opts.initSpeed;
      pose.velZ = (rawFz / fLen) * opts.initSpeed;
      pose.speed = opts.initSpeed;
      pose.grounded = true;

      const ctx: PhysicsStepContext = {
        skierDef,
        surfaceQuery,
        terrain,
        pools,
        contactSolver: solver,
        surface,
        ramps: pools.ramps,
        skiTracks: pools.skiTracks,
        invulnerable: false,
      };

      try {
        for (let t = 0; t < opts.ticks; t++) {
          intent.steer = opts.steerAtTick ? opts.steerAtTick(t) : 0;
          intent.brake = opts.brakeAtTick ? opts.brakeAtTick(t) : false;
          physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        }
        return {
          endSpeed: pose.speed,
          endHeadingRad: pose.headingRad,
          endTuck: pose.tuckAmount,
        };
      } finally {
        solver.dispose();
      }
    };

    // 1. Passive cruise / terminal velocity ordering (subtle weave keeps tuck inactive): Badger < Gnome < Fox < Jackalope
    const passiveWeave = (t: number) => Math.sin(t * 0.45) * 0.14;
    const badgerPassive = runSlopeProbe('skier_badger', { initSpeed: 18, ticks: 360, steerAtTick: passiveWeave });
    const gnomePassive = runSlopeProbe('skier_gnome', { initSpeed: 18, ticks: 360, steerAtTick: passiveWeave });
    const foxPassive = runSlopeProbe('skier_fox', { initSpeed: 18, ticks: 360, steerAtTick: passiveWeave });
    const jackalopePassive = runSlopeProbe('skier_jackalope', { initSpeed: 18, ticks: 360, steerAtTick: passiveWeave });
    expect(badgerPassive.endTuck).toBe(0);
    expect(badgerPassive.endSpeed).toBeLessThan(gnomePassive.endSpeed - 2.0);
    expect(gnomePassive.endSpeed).toBeLessThan(foxPassive.endSpeed - 2.0);
    expect(foxPassive.endSpeed).toBeLessThan(jackalopePassive.endSpeed - 2.0);

    // 2. Steep-slope acceleration ordering from 14 m/s (before tuck dwell finishes): Badger < Gnome < Fox < Jackalope
    const badgerAccel = runSlopeProbe('skier_badger', { initSpeed: 14, ticks: 18 });
    const gnomeAccel = runSlopeProbe('skier_gnome', { initSpeed: 14, ticks: 18 });
    const foxAccel = runSlopeProbe('skier_fox', { initSpeed: 14, ticks: 18 });
    const jackalopeAccel = runSlopeProbe('skier_jackalope', { initSpeed: 14, ticks: 18 });
    expect(badgerAccel.endSpeed).toBeLessThan(gnomeAccel.endSpeed);
    expect(gnomeAccel.endSpeed).toBeLessThan(foxAccel.endSpeed);
    expect(foxAccel.endSpeed).toBeLessThan(jackalopeAccel.endSpeed);

    // 3. Turn speed-scrubbing:
    //    - Badger scrubs noticeably more on moderate carves than Gnome/Fox/Jackalope
    //    - Gnome preserves momentum in shallow carves while scrubbing meaningfully on wide across-fall-line carves
    //    - Jackalope scrubs least on wide carves
    const badgerShallow = runSlopeProbe('skier_badger', { initSpeed: 28, ticks: 25, steerAtTick: () => 0.35 });
    const gnomeShallow = runSlopeProbe('skier_gnome', { initSpeed: 28, ticks: 25, steerAtTick: () => 0.35 });
    const foxShallow = runSlopeProbe('skier_fox', { initSpeed: 28, ticks: 25, steerAtTick: () => 0.35 });
    const jackalopeShallow = runSlopeProbe('skier_jackalope', { initSpeed: 28, ticks: 25, steerAtTick: () => 0.35 });
    expect(badgerShallow.endSpeed).toBeLessThan(gnomeShallow.endSpeed - 1.0);
    expect(gnomeShallow.endSpeed).toBeGreaterThan(26.5);
    expect(foxShallow.endSpeed).toBeGreaterThan(gnomeShallow.endSpeed);
    expect(jackalopeShallow.endSpeed).toBeGreaterThan(foxShallow.endSpeed);

    const gnomeWide = runSlopeProbe('skier_gnome', {
      initSpeed: 28,
      initHeadingRad: degToRad(40),
      ticks: 40,
      steerAtTick: () => 0.85,
    });
    const jackalopeWide = runSlopeProbe('skier_jackalope', {
      initSpeed: 28,
      initHeadingRad: degToRad(40),
      ticks: 40,
      steerAtTick: () => 0.85,
    });
    expect(gnomeWide.endSpeed).toBeLessThan(gnomeShallow.endSpeed - 3.5);
    expect(jackalopeWide.endSpeed).toBeGreaterThan(gnomeWide.endSpeed + 3.0);

    // 4. Straight-line tuck: engages automatically on straight descent, cancels on steer/brake, and Fox surges hardest
    const badgerTuck = runSlopeProbe('skier_badger', { initSpeed: 24, ticks: 240 });
    const gnomeTuck = runSlopeProbe('skier_gnome', { initSpeed: 24, ticks: 240 });
    const foxTuck = runSlopeProbe('skier_fox', { initSpeed: 24, ticks: 240 });
    expect(foxTuck.endTuck).toBeCloseTo(1, 3);
    const foxTuckGain = foxTuck.endSpeed - foxPassive.endSpeed;
    const gnomeTuckGain = gnomeTuck.endSpeed - gnomePassive.endSpeed;
    const badgerTuckGain = badgerTuck.endSpeed - badgerPassive.endSpeed;
    expect(foxTuckGain).toBeGreaterThan(gnomeTuckGain + 1.5);
    expect(foxTuckGain).toBeGreaterThan(badgerTuckGain + 2.0);

    const foxSteerBreak = runSlopeProbe('skier_fox', {
      initSpeed: 24,
      ticks: 180,
      steerAtTick: (t) => (t >= 120 ? 0.7 : 0),
    });
    expect(foxSteerBreak.endTuck).toBeLessThan(0.01);

    const foxBrakeBreak = runSlopeProbe('skier_fox', {
      initSpeed: 24,
      ticks: 180,
      brakeAtTick: (t) => t >= 120,
    });
    expect(foxBrakeBreak.endTuck).toBeLessThan(0.01);

    // 5. Turn responsiveness: Badger turns tighter on packed snow than Jackalope
    const badgerTurn = runSlopeProbe('skier_badger', { initSpeed: 20, ticks: 20, steerAtTick: () => 1.0 });
    const jackalopeTurn = runSlopeProbe('skier_jackalope', { initSpeed: 20, ticks: 20, steerAtTick: () => 1.0 });
    expect(Math.abs(badgerTurn.endHeadingRad)).toBeGreaterThan(Math.abs(jackalopeTurn.endHeadingRad) + 0.12);

    // 6. High-velocity pickup & delivery radius tightening on Jackalope (42 m/s vs 16 m/s)
    const probeJackalopePickupAtSpeed = (speed: number, lateralDistM: number): number => {
      const sim = new SkiSimulation({ seed: 31, startStageId: 'powder-bowl', skierId: 'skier_jackalope' });
      const st = sim.getState();
      const presents = st.entities.presents;
      let targetIdx = -1;
      for (let i = 0; i < presents.count; i++) {
        if (presents.defIds[i] === 'gift_common' && presents.collected[i] === 0) {
          targetIdx = i;
          break;
        }
      }
      expect(targetIdx).toBeGreaterThanOrEqual(0);
      const px = presents.posX[targetIdx]!;
      const py = presents.posY[targetIdx]!;
      const pz = presents.posZ[targetIdx]!;
      const pSurf = sim.sampleSurface(px, pz);
      const tLen = Math.hypot(pSurf.tangentX, pSurf.tangentZ);
      const tx = tLen > 1e-4 ? pSurf.tangentX / tLen : 0;
      const tz = tLen > 1e-4 ? pSurf.tangentZ / tLen : -1;
      const rx = -tz;
      const rz = tx;
      const startX = px + rx * lateralDistM - tx * (speed * FIXED_DT);
      const startZ = pz + rz * lateralDistM - tz * (speed * FIXED_DT);
      const surf = sim.sampleSurface(startX, startZ);
      const fDotN = tx * surf.normalX + tz * surf.normalZ;
      const rawFx = tx - fDotN * surf.normalX;
      const rawFy = -fDotN * surf.normalY;
      const rawFz = tz - fDotN * surf.normalZ;
      const fLen = Math.hypot(rawFx, rawFy, rawFz) || 1;
      const internal = st as unknown as {
        currSkier: {
          posX: number;
          posY: number;
          posZ: number;
          velX: number;
          velY: number;
          velZ: number;
          headingRad: number;
          speed: number;
          grounded: boolean;
        };
        surfaceSample: ReturnType<typeof createSurfaceSample>;
      };
      internal.currSkier.posX = startX;
      internal.currSkier.posY = Math.abs(surf.groundY - py) <= 0.8 ? surf.groundY : py;
      internal.currSkier.posZ = startZ;
      internal.currSkier.headingRad = Math.atan2(-tx, -tz);
      internal.currSkier.velX = (rawFx / fLen) * speed;
      internal.currSkier.velY = (rawFy / fLen) * speed;
      internal.currSkier.velZ = (rawFz / fLen) * speed;
      internal.currSkier.speed = speed;
      internal.currSkier.grounded = true;
      internal.surfaceSample.segmentId = surf.segmentId;
      internal.surfaceSample.s = surf.s;

      sim.savePreviousPoses();
      sim.step(FIXED_DT, createMutablePlayerIntent());
      const carried = sim.getState().carriedCount;
      sim.dispose();
      return carried;
    };
    // gift_common pickupRadius is 2.2m; at 42 m/s Jackalope's 0.84x scale tightens it to 1.848m (< 2.02m)
    expect(probeJackalopePickupAtSpeed(16, 2.02)).toBe(1);
    expect(probeJackalopePickupAtSpeed(42, 2.02)).toBe(0);

    const probeJackalopeDeliveryAtSpeed = (speed: number, latFraction: number): number => {
      const sim = new SkiSimulation({ seed: 101, startStageId: 'powder-bowl', skierId: 'skier_jackalope' });
      const st = sim.getState();
      const zones = st.entities.deliveryZones;
      expect(zones.count).toBeGreaterThan(0);
      const zx = zones.posX[0]!;
      const zz = zones.posZ[0]!;
      const yaw = zones.yawRad[0]!;
      const rad = zones.radius[0]!;
      const fwdX = -Math.sin(yaw);
      const fwdZ = -Math.cos(yaw);
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);
      // Pick the lateral side of the delivery circle clear of adjacent village cabins
      const structs = st.entities.structures;
      const minStructDist = (candX: number, candZ: number): number => {
        let best = Infinity;
        for (let i = 0; i < structs.count; i++) {
          const d = Math.hypot(structs.posX[i]! - candX, structs.posZ[i]! - candZ);
          if (d < best) best = d;
        }
        return best;
      };
      const negX = zx - rightX * (rad * latFraction) - fwdX * (speed * FIXED_DT);
      const negZ = zz - rightZ * (rad * latFraction) - fwdZ * (speed * FIXED_DT);
      const posX = zx + rightX * (rad * latFraction) - fwdX * (speed * FIXED_DT);
      const posZ = zz + rightZ * (rad * latFraction) - fwdZ * (speed * FIXED_DT);
      const useNeg = minStructDist(negX, negZ) >= minStructDist(posX, posZ);
      const ox = useNeg ? negX : posX;
      const oz = useNeg ? negZ : posZ;
      const zSurf = sim.sampleSurface(ox, oz);
      const fDotN = fwdX * zSurf.normalX + fwdZ * zSurf.normalZ;
      const rawFx = fwdX - fDotN * zSurf.normalX;
      const rawFy = -fDotN * zSurf.normalY;
      const rawFz = fwdZ - fDotN * zSurf.normalZ;
      const fLen = Math.hypot(rawFx, rawFy, rawFz) || 1;
      const internal = st as unknown as {
        carriedCount: number;
        carriedPresentDefIds: string[];
        currSkier: {
          posX: number;
          posY: number;
          posZ: number;
          velX: number;
          velY: number;
          velZ: number;
          headingRad: number;
          speed: number;
          grounded: boolean;
        };
        surfaceSample: ReturnType<typeof createSurfaceSample>;
      };
      internal.carriedCount = 1;
      internal.carriedPresentDefIds[0] = 'gift_common';
      internal.currSkier.posX = ox;
      internal.currSkier.posY = zSurf.groundY;
      internal.currSkier.posZ = oz;
      internal.currSkier.headingRad = yaw;
      internal.currSkier.velX = (rawFx / fLen) * speed;
      internal.currSkier.velY = (rawFy / fLen) * speed;
      internal.currSkier.velZ = (rawFz / fLen) * speed;
      internal.currSkier.speed = speed;
      internal.currSkier.grounded = true;
      internal.surfaceSample.segmentId = zSurf.segmentId;
      internal.surfaceSample.s = zSurf.s;

      sim.savePreviousPoses();
      sim.step(FIXED_DT, createMutablePlayerIntent());
      const delivered = sim.getState().deliveredTotal;
      sim.dispose();
      return delivered;
    };
    expect(probeJackalopeDeliveryAtSpeed(16, 0.92)).toBe(1);
    expect(probeJackalopeDeliveryAtSpeed(42, 0.92)).toBe(0);
  });

  it('loses all carried packages on every wipeout collision (bear, pine, building, chasm, off-piste) while stumbles drop 1 (or 0 for Badger)', () => {
    const loadPackages = (sim: SkiSimulation, count: number): void => {
      const st = sim.getState();
      const internal = st as unknown as {
        carriedCount: number;
        carriedPresentDefIds: string[];
        carriedPresentPoints: Int32Array;
        carriedPresentTimeSec: Int16Array;
        carriedPresentGlowing: Uint8Array;
        pendingDeliveryPoints: number;
        pendingDeliveryTimeSec: number;
      };
      const ids = ['gift_common', 'gift_uncommon', 'gift_classic', 'gift_rare', 'gift_deluxe'] as const;
      const pts = [50, 100, 200, 350, 600] as const;
      const secs = [3, 5, 7, 10, 15] as const;
      let totalPts = 0;
      let totalSecs = 0;
      internal.carriedCount = count;
      for (let i = 0; i < count; i++) {
        const k = i % ids.length;
        internal.carriedPresentDefIds[i] = ids[k]!;
        internal.carriedPresentPoints[i] = pts[k]!;
        internal.carriedPresentTimeSec[i] = secs[k]!;
        internal.carriedPresentGlowing[i] = k === 2 ? 1 : 0;
        totalPts += pts[k]!;
        totalSecs += secs[k]!;
      }
      internal.pendingDeliveryPoints = totalPts;
      internal.pendingDeliveryTimeSec = totalSecs;
    };

    const assertAllPackagesCleared = (sim: SkiSimulation, capacityToCheck: number): void => {
      const st = sim.getState();
      expect(st.carriedCount).toBe(0);
      expect(st.pendingDeliveryPoints).toBe(0);
      expect(st.pendingDeliveryTimeSec).toBe(0);
      for (let i = 0; i < capacityToCheck; i++) {
        expect(st.carriedPresentDefIds[i]).toBe('');
        expect(st.carriedPresentPoints[i]).toBe(0);
        expect(st.carriedPresentTimeSec[i]).toBe(0);
        expect(st.carriedPresentGlowing[i]).toBe(0);
      }
    };

    // 1. Bear collision drops all carried packages for both standard couriers and Badger (stumbleGuard)
    let bearSeed = -1;
    for (let seed = 1; seed <= 40; seed++) {
      const probe = new SkiSimulation({ seed, startStageId: 'icy-black' });
      if (probe.getState().entities.creatures.count > 0) {
        bearSeed = seed;
        probe.dispose();
        break;
      }
      probe.dispose();
    }
    expect(bearSeed).toBeGreaterThanOrEqual(0);

    for (const skierId of ['skier_fox', 'skier_badger'] as const) {
      const bearSim = new SkiSimulation({ seed: bearSeed, startStageId: 'icy-black', skierId });
      const bSt = bearSim.getState();
      (bSt.entities.deliveryZones.active as Uint8Array).fill(0);
      (bSt.entities.presents.collected as Uint8Array).fill(1);
      loadPackages(bearSim, 5);
      expect(bSt.pendingDeliveryPoints).toBe(1300);
      expect(bSt.pendingDeliveryTimeSec).toBe(40);

      const bx = bSt.entities.creatures.posX[0]!;
      const by = bSt.entities.creatures.posY[0]!;
      const bz = bSt.entities.creatures.posZ[0]!;
      const bSurf = bearSim.sampleSurface(bx, bz);
      const bInternal = bSt as unknown as {
        currSkier: {
          posX: number;
          posY: number;
          posZ: number;
          velX: number;
          velY: number;
          velZ: number;
          speed: number;
          grounded: boolean;
        };
        surfaceSample: ReturnType<typeof createSurfaceSample>;
      };
      bInternal.currSkier.posX = bx;
      bInternal.currSkier.posY = by;
      bInternal.currSkier.posZ = bz;
      bInternal.currSkier.velX = bSurf.tangentX * 18;
      bInternal.currSkier.velY = bSurf.tangentY * 18;
      bInternal.currSkier.velZ = bSurf.tangentZ * 18;
      bInternal.currSkier.speed = 18;
      bInternal.currSkier.grounded = true;
      bInternal.surfaceSample.segmentId = bSurf.segmentId;
      bInternal.surfaceSample.s = bSurf.s;

      const bearEvents: Array<{ hazardId: string; effect: string; presentsDropped: number }> = [];
      bearSim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
        bearEvents.push({
          hazardId: ev.hazardId,
          effect: ev.effect,
          presentsDropped: ev.presentsDropped,
        });
      });

      bearSim.savePreviousPoses();
      bearSim.step(FIXED_DT, createMutablePlayerIntent());

      expect(bearEvents).toEqual([{ hazardId: 'bear_patrol', effect: 'wipeout', presentsDropped: 5 }]);
      expect(bSt.skierState).toBe('wipeout');
      expect(bSt.entities.tossedPresents.count).toBeGreaterThanOrEqual(5);
      assertAllPackagesCleared(bearSim, 5);
      bearSim.dispose();
    }

    // 2. Pine tree collision drops all carried packages
    let pineSeed = -1;
    for (let seed = 1; seed <= 40; seed++) {
      const probe = new SkiSimulation({ seed, startStageId: 'sunny-blue' });
      const haz = probe.getState().entities.hazards;
      for (let i = 0; i < haz.count; i++) {
        if (haz.defIds[i] === 'pine_tree') {
          pineSeed = seed;
          break;
        }
      }
      probe.dispose();
      if (pineSeed >= 0) break;
    }
    expect(pineSeed).toBeGreaterThanOrEqual(0);

    const pineSim = new SkiSimulation({ seed: pineSeed, startStageId: 'sunny-blue', skierId: 'skier_fox' });
    const pSt = pineSim.getState();
    (pSt.entities.deliveryZones.active as Uint8Array).fill(0);
    (pSt.entities.presents.collected as Uint8Array).fill(1);
    loadPackages(pineSim, 5);

    let pineIdx = -1;
    for (let i = 0; i < pSt.entities.hazards.count; i++) {
      if (pSt.entities.hazards.defIds[i] === 'pine_tree') {
        pineIdx = i;
        break;
      }
    }
    expect(pineIdx).toBeGreaterThanOrEqual(0);
    const px = pSt.entities.hazards.posX[pineIdx]!;
    const py = pSt.entities.hazards.posY[pineIdx]!;
    const pz = pSt.entities.hazards.posZ[pineIdx]!;
    const pSurf = pineSim.sampleSurface(px, pz);
    const pInternal = pSt as unknown as {
      currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };
    pInternal.currSkier.posX = px;
    pInternal.currSkier.posY = py;
    pInternal.currSkier.posZ = pz;
    pInternal.currSkier.velX = 0;
    pInternal.currSkier.velY = 0;
    pInternal.currSkier.velZ = 0;
    pInternal.surfaceSample.segmentId = pSurf.segmentId;
    pInternal.surfaceSample.s = pSurf.s;

    let pineDropEv: { hazardId: string; effect: string; presentsDropped: number } | null = null;
    pineSim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
      pineDropEv = { hazardId: ev.hazardId, effect: ev.effect, presentsDropped: ev.presentsDropped };
    });
    pineSim.savePreviousPoses();
    pineSim.step(FIXED_DT, createMutablePlayerIntent());
    expect(pineDropEv).toEqual({ hazardId: 'pine_tree', effect: 'wipeout', presentsDropped: 5 });
    assertAllPackagesCleared(pineSim, 5);
    pineSim.dispose();

    // 3. Solid building collision drops all carried packages
    let bldgSeed = -1;
    for (let seed = 1; seed <= 50; seed++) {
      const probe = new SkiSimulation({ seed, startStageId: 'powder-bowl' });
      if (probe.getState().entities.structures.count > 0) {
        bldgSeed = seed;
        probe.dispose();
        break;
      }
      probe.dispose();
    }
    expect(bldgSeed).toBeGreaterThanOrEqual(0);

    const bldgSim = new SkiSimulation({ seed: bldgSeed, startStageId: 'powder-bowl', skierId: 'skier_fox' });
    const sSt = bldgSim.getState();
    (sSt.entities.deliveryZones.active as Uint8Array).fill(0);
    (sSt.entities.presents.collected as Uint8Array).fill(1);
    loadPackages(bldgSim, 5);

    const sx = sSt.entities.structures.posX[0]!;
    const sy = sSt.entities.structures.posY[0]!;
    const sz = sSt.entities.structures.posZ[0]!;
    const sSurf = bldgSim.sampleSurface(sx, sz);
    const sInternal = sSt as unknown as {
      currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };
    sInternal.currSkier.posX = sx;
    sInternal.currSkier.posY = sy;
    sInternal.currSkier.posZ = sz;
    sInternal.currSkier.velX = 0;
    sInternal.currSkier.velY = 0;
    sInternal.currSkier.velZ = 0;
    sInternal.surfaceSample.segmentId = sSurf.segmentId;
    sInternal.surfaceSample.s = sSurf.s;

    let bldgDropEv: { hazardId: string; effect: string; presentsDropped: number } | null = null;
    bldgSim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
      bldgDropEv = { hazardId: ev.hazardId, effect: ev.effect, presentsDropped: ev.presentsDropped };
    });
    bldgSim.savePreviousPoses();
    bldgSim.step(FIXED_DT, createMutablePlayerIntent());
    expect(bldgDropEv).toEqual({
      hazardId: sSt.entities.structures.defIds[0]!,
      effect: 'wipeout',
      presentsDropped: 5,
    });
    assertAllPackagesCleared(bldgSim, 5);
    bldgSim.dispose();

    // 4. Chasm fall wipeout drops all carried packages
    const chasmSim = new SkiSimulation({ seed: 100, startStageId: 'icy-black', skierId: 'skier_fox' });
    const cSt = chasmSim.getState();
    (cSt.entities.deliveryZones.active as Uint8Array).fill(0);
    (cSt.entities.presents.collected as Uint8Array).fill(1);
    loadPackages(chasmSim, 5);

    const cFrame = createSpineFrameOut();
    let chasmX = 0;
    let chasmZ = 0;
    let chasmSamp = createSurfaceSample();
    let foundChasm = false;
    for (let s = 40; s <= 220 && !foundChasm; s += 20) {
      cSt.trailWindow.curr.sampleSpineFrame(s, cFrame);
      const rightX = Math.cos(cFrame.yawRad);
      const rightZ = -Math.sin(cFrame.yawRad);
      for (let off = 24; off <= 56; off += 8) {
        const cx = cFrame.posX + rightX * (cFrame.halfWidth + off);
        const cz = cFrame.posZ + rightZ * (cFrame.halfWidth + off);
        const samp = chasmSim.sampleSurface(cx, cz, cSt.trailWindow.curr.id, s);
        if (samp.inChasmZone && samp.macroY - samp.groundY >= samp.chasmWipeoutDepth + 3.0) {
          chasmX = cx;
          chasmZ = cz;
          chasmSamp = samp;
          foundChasm = true;
          break;
        }
      }
    }
    expect(foundChasm).toBe(true);
    const cInternal = cSt as unknown as {
      currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number; grounded: boolean };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };
    cInternal.currSkier.posX = chasmX;
    cInternal.currSkier.posZ = chasmZ;
    cInternal.currSkier.posY =
      Math.min(chasmSamp.macroY, chasmSamp.nearestSpineY) - (chasmSamp.chasmWipeoutDepth + 1.0);
    cInternal.currSkier.velX = 0;
    cInternal.currSkier.velY = -4;
    cInternal.currSkier.velZ = -4;
    cInternal.currSkier.grounded = false;
    cInternal.surfaceSample.segmentId = chasmSamp.segmentId;
    cInternal.surfaceSample.s = chasmSamp.s;

    let chasmDropEv: { hazardId: string; effect: string; presentsDropped: number } | null = null;
    chasmSim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
      chasmDropEv = { hazardId: ev.hazardId, effect: ev.effect, presentsDropped: ev.presentsDropped };
    });
    chasmSim.savePreviousPoses();
    chasmSim.step(FIXED_DT, createMutablePlayerIntent());
    expect(chasmDropEv).toEqual({ hazardId: 'chasm_fall', effect: 'wipeout', presentsDropped: 5 });
    assertAllPackagesCleared(chasmSim, 5);
    chasmSim.dispose();

    // 5. Off-piste rescue wipeout drops all carried packages
    const offSim = new SkiSimulation({ seed: 12, startStageId: 'sunny-blue', skierId: 'skier_fox' });
    const oSt = offSim.getState();
    (oSt.entities.deliveryZones.active as Uint8Array).fill(0);
    (oSt.entities.presents.collected as Uint8Array).fill(1);
    loadPackages(offSim, 5);

    const oFrame = createSpineFrameOut();
    oSt.trailWindow.curr.sampleSpineFrame(80, oFrame);
    const oRightX = Math.cos(oFrame.yawRad);
    const oRightZ = -Math.sin(oFrame.yawRad);
    const offX = oFrame.posX + oRightX * (oFrame.halfWidth + 36);
    const offZ = oFrame.posZ + oRightZ * (oFrame.halfWidth + 36);
    const offSamp = offSim.sampleSurface(offX, offZ, oSt.trailWindow.curr.id, 80);
    const oInternal = oSt as unknown as {
      currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };
    oInternal.currSkier.posX = offX;
    oInternal.currSkier.posY = offSamp.groundY;
    oInternal.currSkier.posZ = offZ;
    oInternal.currSkier.velX = 0;
    oInternal.currSkier.velY = 0;
    oInternal.currSkier.velZ = 0;
    oInternal.surfaceSample.segmentId = offSamp.segmentId;
    oInternal.surfaceSample.s = offSamp.s;

    let offDropEv: { hazardId: string; effect: string; presentsDropped: number } | null = null;
    offSim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
      offDropEv = { hazardId: ev.hazardId, effect: ev.effect, presentsDropped: ev.presentsDropped };
    });
    offSim.savePreviousPoses();
    offSim.step(FIXED_DT, createMutablePlayerIntent());
    expect(offDropEv).toEqual({ hazardId: 'off_piste', effect: 'wipeout', presentsDropped: 5 });
    assertAllPackagesCleared(offSim, 5);
    offSim.dispose();

    // 6. Stumble collisions (boulder_small) still only drop 1 for Fox and 0 for Badger
    let smallSeed = -1;
    for (let seed = 10; seed <= 120; seed++) {
      const probe = new SkiSimulation({ seed, startStageId: 'sunny-blue' });
      const haz = probe.getState().entities.hazards;
      for (let i = 0; i < haz.count; i++) {
        if (haz.defIds[i] === 'boulder_small') {
          smallSeed = seed;
          break;
        }
      }
      probe.dispose();
      if (smallSeed >= 0) break;
    }
    expect(smallSeed).toBeGreaterThanOrEqual(0);

    for (const [skierId, expectedDropped, expectedRemaining] of [
      ['skier_fox', 1, 3],
      ['skier_badger', 0, 4],
    ] as const) {
      const stumSim = new SkiSimulation({ seed: smallSeed, startStageId: 'sunny-blue', skierId });
      const stumSt = stumSim.getState();
      (stumSt.entities.deliveryZones.active as Uint8Array).fill(0);
      (stumSt.entities.presents.collected as Uint8Array).fill(1);
      loadPackages(stumSim, 4);

      let smallIdx = -1;
      for (let i = 0; i < stumSt.entities.hazards.count; i++) {
        if (stumSt.entities.hazards.defIds[i] === 'boulder_small') {
          smallIdx = i;
          break;
        }
      }
      expect(smallIdx).toBeGreaterThanOrEqual(0);
      const hx = stumSt.entities.hazards.posX[smallIdx]!;
      const hy = stumSt.entities.hazards.posY[smallIdx]!;
      const hz = stumSt.entities.hazards.posZ[smallIdx]!;
      const hSurf = stumSim.sampleSurface(hx, hz);
      const stumInternal = stumSt as unknown as {
        currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number };
        surfaceSample: ReturnType<typeof createSurfaceSample>;
      };
      stumInternal.currSkier.posX = hx;
      stumInternal.currSkier.posY = hy;
      stumInternal.currSkier.posZ = hz;
      stumInternal.currSkier.velX = hSurf.tangentX * 18;
      stumInternal.currSkier.velY = hSurf.tangentY * 18;
      stumInternal.currSkier.velZ = hSurf.tangentZ * 18;
      stumInternal.surfaceSample.segmentId = hSurf.segmentId;
      stumInternal.surfaceSample.s = hSurf.s;

      let stumEv: { hazardId: string; effect: string; presentsDropped: number } | null = null;
      stumSim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
        stumEv = { hazardId: ev.hazardId, effect: ev.effect, presentsDropped: ev.presentsDropped };
      });
      stumSim.savePreviousPoses();
      stumSim.step(FIXED_DT, createMutablePlayerIntent());

      expect(stumEv).toEqual({
        hazardId: 'boulder_small',
        effect: 'stumble',
        presentsDropped: expectedDropped,
      });
      expect(stumSt.carriedCount).toBe(expectedRemaining);
      stumSim.dispose();
    }
  });

  it('implements hybrid carve-arc rotation, high-speed breakaway reversal, zero cross-slope gravity harvest, and brake+steer drift', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const foxDef = getSkierDef('skier_fox')!;

    const createProbe = (initSpeed: number, initHeadingRad = 0, slopeDeg = 20) => {
      const slopeAngle = degToRad(slopeDeg);
      const slopeSin = Math.sin(slopeAngle);
      const slopeCos = Math.cos(slopeAngle);
      const slopeTan = Math.tan(slopeAngle);
      const ny = slopeCos;
      const nz = -slopeSin;
      const heightAt = (_wx: number, wz: number) => wz * slopeTan;

      const terrain: TerrainFieldView = {
        worldSeed: 1,
        originOffsetX: 0,
        originOffsetY: 0,
        originOffsetZ: 0,
        fieldRevision: 1,
        dirtyRects: [],
        stageIdTable: ['sunny-blue'],
        ackDirtyRects() {},
        collectSpinesInBounds(_minX, _maxX, _minZ, _maxZ, _padM, outSpines: SpineView[]) {
          outSpines.length = 0;
        },
        evaluateHeight: (wx, wz) => heightAt(wx, wz),
        evaluateColumn(wx, wz, out: MountainColumnOut): MountainColumnOut {
          const s = this.evaluateSample(wx, wz, createMountainSampleOut());
          Object.assign(out, s);
          return out;
        },
        evaluate(wx, wz, out: MountainSampleOut): MountainSampleOut {
          return this.evaluateSample(wx, wz, out);
        },
        evaluateSample(wx, wz, out: MountainSampleOut): MountainSampleOut {
          const h = heightAt(wx, wz);
          out.heightY = h;
          out.macroY = h;
          out.pisteWeight = 1;
          out.onPiste = true;
          out.pisteSurfaceType = 'packed';
          out.inDivider = false;
          out.dividerMask = 0;
          out.inChasmZone = false;
          out.chasmWipeoutDepth = 0;
          out.chasmRelief = 0;
          out.chasmDepthBelowSpine = 0;
          out.nearestSpineY = h;
          out.nearestSegmentId = 1;
          out.nearestStageId = 'sunny-blue';
          out.secondaryStageId = null;
          out.secondaryStageWeight = 0;
          out.nearestS = Math.max(0, -wz);
          out.nearestSignedX = wx;
          out.nearestHalfWidth = 30;
          out.downhillX = 0;
          out.downhillY = -slopeSin;
          out.downhillZ = -slopeCos;
          out.normalX = 0;
          out.normalY = ny;
          out.normalZ = nz;
          out.surfaceType = 'packed';
          return out;
        },
        sampleColumnGrid(
          originAbsX: number,
          originAbsZ: number,
          cols: number,
          rows: number,
          stepM: number,
          blockOriginY: number,
          out: TerrainGridSampleOut,
        ): void {
          for (let r = 0; r < rows; r++) {
            const wz = originAbsZ + r * stepM;
            const rowOff = r * cols;
            for (let c = 0; c < cols; c++) {
              const wx = originAbsX + c * stepM;
              const idx = rowOff + c;
              const h = heightAt(wx, wz);
              out.heights[idx] = h - blockOriginY;
              out.macroY[idx] = h - blockOriginY;
              out.normals[idx * 3] = 0;
              out.normals[idx * 3 + 1] = ny;
              out.normals[idx * 3 + 2] = nz;
              out.pisteWeight[idx] = 1;
            }
          }
        },
      };
      const surfaceQuery: SurfaceQueryView = {
        evaluateHeight: (wx, wz) => heightAt(wx, wz),
        sampleSurface(posX, posZ, _hSeg, _hS, out: SurfaceSample): SurfaceSample {
          const h = heightAt(posX, posZ);
          out.segmentId = 1;
          out.s = Math.max(0, -posZ);
          out.x = posX;
          out.groundY = h;
          out.macroY = h;
          out.normalX = 0;
          out.normalY = ny;
          out.normalZ = nz;
          out.tangentX = 0;
          out.tangentY = -slopeSin;
          out.tangentZ = -slopeCos;
          out.fallLineX = 0;
          out.fallLineY = -slopeSin;
          out.fallLineZ = -slopeCos;
          out.halfWidth = 30;
          out.surfaceType = 'packed';
          out.onPiste = true;
          out.pisteWeight = 1;
          out.inDivider = false;
          out.inChasmZone = false;
          out.chasmWipeoutDepth = 0;
          out.chasmRelief = 0;
          out.nearestSpineY = h;
          out.valid = true;
          return out;
        },
      };

      const pools = new EntityPools();
      const solver = new JoltContactSolver(runtime, {
        skierRadius: foxDef.stats.collisionRadius,
        skierHeight: foxDef.stats.skierHeight,
      });
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const surface = createSurfaceSample();
      const intent = createMutablePlayerIntent();
      const outcome = createPhysicsStepOutcome();

      const basis3D = (hRad: number) => {
        const fwdX = -Math.sin(hRad);
        const fwdZ = -Math.cos(hRad);
        const fDotN = fwdZ * nz;
        const rawFx = fwdX;
        const rawFy = -fDotN * ny;
        const rawFz = fwdZ - fDotN * nz;
        const fInv = 1 / Math.max(1e-5, Math.hypot(rawFx, rawFy, rawFz));
        const fHatX = rawFx * fInv;
        const fHatY = rawFy * fInv;
        const fHatZ = rawFz * fInv;
        const rHatX = fHatY * nz - fHatZ * ny;
        const rHatY = -fHatX * nz;
        const rHatZ = fHatX * ny;
        return { fHatX, fHatY, fHatZ, rHatX, rHatY, rHatZ };
      };

      const b0 = basis3D(initHeadingRad);
      pose.posX = 0;
      pose.posY = 0;
      pose.posZ = 0;
      pose.headingRad = initHeadingRad;
      pose.velX = b0.fHatX * initSpeed;
      pose.velY = b0.fHatY * initSpeed;
      pose.velZ = b0.fHatZ * initSpeed;
      pose.speed = initSpeed;
      pose.grounded = true;

      const ctx: PhysicsStepContext = {
        skierDef: foxDef,
        surfaceQuery,
        terrain,
        pools,
        contactSolver: solver,
        surface,
        ramps: pools.ramps,
        skiTracks: pools.skiTracks,
        invulnerable: false,
      };
      return {
        pose,
        intent,
        step: () => physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome),
        latVel: () => {
          const b = basis3D(pose.headingRad);
          return pose.velX * b.rHatX + pose.velY * b.rHatY + pose.velZ * b.rHatZ;
        },
        fwdVel: () => {
          const b = basis3D(pose.headingRad);
          return pose.velX * b.fHatX + pose.velY * b.fHatY + pose.velZ * b.fHatZ;
        },
        dispose: () => solver.dispose(),
      };
    };

    const slopeAngle = degToRad(20);

    // 1a. Pure zero-slip packed-snow carve-arc on flat plane at 20 m/s
    const cruise = createProbe(20, 0, 0);
    try {
      cruise.intent.steer = 1;
      for (let t = 0; t < 15; t++) cruise.step();
      expect(Math.abs(cruise.latVel())).toBeLessThan(0.05);
      expect(Math.abs(cruise.pose.headingRad)).toBeGreaterThan(0.6);
    } finally {
      cruise.dispose();
    }

    // 1b. Tight downhill packed-snow carve on 20 deg slope at 20 m/s (< 2.5 deg slip)
    const slopeCruise = createProbe(20, 0, 20);
    try {
      slopeCruise.intent.steer = 1;
      for (let t = 0; t < 15; t++) slopeCruise.step();
      expect(Math.abs(slopeCruise.latVel())).toBeLessThan(0.85);
      expect(Math.abs(slopeCruise.pose.headingRad)).toBeGreaterThan(0.6);
    } finally {
      slopeCruise.dispose();
    }

    // 2. High-speed controlled breakaway at 32 m/s + rapid counter-steer reversal (<= 6 ticks)
    const fast = createProbe(32);
    try {
      fast.intent.steer = 1;
      for (let t = 0; t < 15; t++) fast.step();
      const peakLatBeforeReversal = fast.latVel();
      expect(Math.abs(peakLatBeforeReversal)).toBeGreaterThan(0.5);

      const signBefore = Math.sign(peakLatBeforeReversal);
      fast.intent.steer = -1;
      let reversedAtTick = -1;
      for (let t = 1; t <= 10; t++) {
        fast.step();
        if (Math.sign(fast.latVel()) === -signBefore || Math.abs(fast.latVel()) < 0.05) {
          reversedAtTick = t;
          break;
        }
      }
      expect(reversedAtTick).toBeGreaterThan(0);
      expect(reversedAtTick).toBeLessThanOrEqual(6);
    } finally {
      fast.dispose();
    }

    // 3. Cross-slope traverse with steer = 0 never harvests lateral gravity into forward speed
    const traverse = createProbe(18, degToRad(60));
    try {
      const startFwd = traverse.fwdVel();
      traverse.intent.steer = 0;
      for (let t = 0; t < 15; t++) {
        traverse.step();
        // Forward speed may accelerate under downhill component -g*fHatY, never via rotated cross-slope velocity
        const expectedMaxFwd = startFwd + 22.0 * Math.sin(slopeAngle) * Math.cos(degToRad(60)) * ((t + 1) * FIXED_DT) + 0.05;
        expect(traverse.fwdVel()).toBeLessThanOrEqual(expectedMaxFwd);
      }
      expect(Math.abs(traverse.latVel())).toBeGreaterThan(0.5);
    } finally {
      traverse.dispose();
    }

    // 4. Brake + Steer hockey-stop drift produces larger |vLat| and lower speed than clean carve
    const cleanCarve = createProbe(25);
    const hockeyStop = createProbe(25);
    try {
      cleanCarve.intent.steer = 1;
      cleanCarve.intent.brake = false;
      hockeyStop.intent.steer = 1;
      hockeyStop.intent.brake = true;
      for (let t = 0; t < 12; t++) {
        cleanCarve.step();
        hockeyStop.step();
      }
      expect(Math.abs(hockeyStop.latVel())).toBeGreaterThan(Math.abs(cleanCarve.latVel()) + 0.5);
      expect(hockeyStop.pose.speed).toBeLessThan(cleanCarve.pose.speed - 2.0);
    } finally {
      cleanCarve.dispose();
      hockeyStop.dispose();
    }
  });

  it('pushes CameraRig cleanly outside cabin OBBs (axis-aligned, yaw-rotated, roof-lift, reset, and terrain-safe)', () => {
    const flatQuery: SurfaceQueryView = {
      evaluateHeight: () => 0,
      sampleSurface: (_x, _z, _segId, _s, out) => {
        out.groundY = 0;
        out.normalX = 0;
        out.normalY = 1;
        out.normalZ = 0;
        out.tangentX = 0;
        out.tangentY = -0.2;
        out.tangentZ = -0.98;
        out.valid = true;
        return out;
      },
    };
    const surf: SurfaceSample = createSurfaceSample();
    surf.valid = true;
    surf.groundY = 0;
    surf.normalX = 0;
    surf.normalY = 1;
    surf.normalZ = 0;
    surf.tangentX = 0;
    surf.tangentY = -0.2;
    surf.tangentZ = -0.98;
    surf.pisteWeight = 1;

    const skier = createMutableSkierPose();
    skier.posX = 0;
    skier.posY = 0;
    skier.posZ = 0;
    skier.headingRad = 0;
    skier.speed = 18;
    skier.grounded = true;

    const isInsidePaddedObb = (
      px: number,
      py: number,
      pz: number,
      pools: EntityPools,
      margin: number,
      topMargin: number,
    ): boolean => {
      for (let i = 0; i < pools.structures.count; i++) {
        const s = pools.structures;
        const dx = px - s.posX[i]!;
        const dz = pz - s.posZ[i]!;
        const yaw = s.yawRad[i]!;
        const cosY = Math.cos(yaw);
        const sinY = Math.sin(yaw);
        const lx = dx * cosY - dz * sinY;
        const lz = dx * sinY + dz * cosY;
        const inXZ = Math.abs(lx) < s.halfWidth[i]! + margin - 1e-3 && Math.abs(lz) < s.halfDepth[i]! + margin - 1e-3;
        const inY = py >= s.posY[i]! - s.skirtDepth[i]! && py < s.posY[i]! + s.height[i]! + topMargin - 1e-3;
        if (inXZ && inY) return true;
      }
      return false;
    };

    // 1. reset() directly overlapping an axis-aligned cabin pushes camera trail-inward/outside and above terrain
    const pools = new EntityPools();
    pools.structures.add('cabin_a', 1, 1.5, 0, 9.0, 0, 2.55, 3.3, 5.4, 2.0, Math.hypot(2.55, 3.3), true, 255, 0);
    const rig = new CameraRig();
    rig.reset(skier, surf, flatQuery, 0, pools.structures);
    expect(isInsidePaddedObb(rig.currCamera.posX, rig.currCamera.posY, rig.currCamera.posZ, pools, 0.95, 0.85)).toBe(false);
    expect(rig.currCamera.posY).toBeGreaterThanOrEqual(2.0);
    // Skier is at x=0 (left of cabin center 1.5), so lateral push favors -X (skier/trail side) or roof
    expect(rig.currCamera.posX <= -1.9 || rig.currCamera.posY >= 6.2).toBe(true);

    // 1b. Empty structures pool leaves camera unchanged, and explicit roof-lift lifts above topY
    const emptyPools = new EntityPools();
    rig.reset(skier, surf, flatQuery, 0, emptyPools.structures);
    const baseCamZ = rig.currCamera.posZ;
    expect(baseCamZ).toBeGreaterThan(7);

    const lowRoofPools = new EntityPools();
    lowRoofPools.structures.add('cabin_roof', 1, 0, 0, 8.8, 0, 4.0, 4.0, 3.0, 2.0, Math.hypot(4, 4), true, 255, 0);
    const roofRig = new CameraRig();
    roofRig.update(FIXED_DT, skier, surf, flatQuery, undefined, 0, lowRoofPools.structures); // uninitialized forwards structures
    expect(isInsidePaddedObb(roofRig.currCamera.posX, roofRig.currCamera.posY, roofRig.currCamera.posZ, lowRoofPools, 0.95, 0.85)).toBe(false);
    expect(roofRig.currCamera.posY).toBeGreaterThanOrEqual(3.85);

    // 2. Yaw-rotated cabins (both +0.55 and -0.55) never trap camera inside OBB
    for (const yaw of [0.55, -0.55]) {
      const rotPools = new EntityPools();
      rotPools.structures.add('cabin_rot', 1, 0.5, 0, 9.0, yaw, 2.6, 3.0, 6.2, 2.0, Math.hypot(2.6, 3.0), true, 255, 0);
      rig.reset(skier, surf, flatQuery, 0);
      for (let step = 0; step < 30; step++) {
        rig.capturePrevious();
        rig.update(FIXED_DT, skier, surf, flatQuery, undefined, 0, rotPools.structures);
        expect(isInsidePaddedObb(rig.currCamera.posX, rig.currCamera.posY, rig.currCamera.posZ, rotPools, 0.95, 0.85)).toBe(false);
        expect(rig.currCamera.posY).toBeGreaterThanOrEqual(2.0);
      }
    }

    // 2b. Adjacent cabins (pass-2 resolution) keep camera outside both OBBs
    const twinPools = new EntityPools();
    twinPools.structures.add('cabin_l', 1, -2.2, 0, 9.0, 0, 2.2, 3.0, 6.0, 2.0, Math.hypot(2.2, 3.0), true, 255, 0);
    twinPools.structures.add('cabin_r', 1, 2.2, 0, 9.0, 0, 2.2, 3.0, 6.0, 2.0, Math.hypot(2.2, 3.0), true, 255, 0);
    rig.reset(skier, surf, flatQuery, 0, twinPools.structures);
    expect(isInsidePaddedObb(rig.currCamera.posX, rig.currCamera.posY, rig.currCamera.posZ, twinPools, 0.95, 0.85)).toBe(false);

    // 2c. Steep cross-slope after push-out still keeps camera above terrain & outside cabin
    const steepQuery: SurfaceQueryView = {
      evaluateHeight: (x, z) => z * 0.28 + Math.abs(x) * 0.35,
      sampleSurface: flatQuery.sampleSurface,
    };
    const steepRig = new CameraRig();
    steepRig.reset(skier, surf, steepQuery, 0, pools.structures);
    expect(isInsidePaddedObb(steepRig.currCamera.posX, steepRig.currCamera.posY, steepRig.currCamera.posZ, pools, 0.95, 0.85)).toBe(false);
    expect(steepRig.currCamera.posY).toBeGreaterThanOrEqual(
      steepQuery.evaluateHeight(steepRig.currCamera.posX, steepRig.currCamera.posZ) + 2.0,
    );

    // 2d. Continuous skier-side bias avoids abrupt 1-frame side flip crossing local centerline
    const crossRig = new CameraRig();
    const crossPools = new EntityPools();
    crossPools.structures.add('cabin_c', 1, 0, 0, 9.0, 0, 2.55, 3.3, 9.0, 2.0, Math.hypot(2.55, 3.3), true, 255, 0);
    const crossSkier = { ...skier, posX: -0.05 };
    crossRig.reset(crossSkier, surf, flatQuery, 0, crossPools.structures);
    const xBefore = crossRig.currCamera.posX;
    crossSkier.posX = 0.05;
    crossRig.capturePrevious();
    crossRig.update(FIXED_DT, crossSkier, surf, flatQuery, undefined, 0, crossPools.structures);
    expect(Math.abs(crossRig.currCamera.posX - xBefore)).toBeLessThan(1.0);

    // 3. Rebase shift preserves camera delta continuity (< 2m step)
    const preZ = rig.currCamera.posZ;
    rig.shiftOrigin(0, 0, -128);
    expect(rig.currCamera.posZ).toBeCloseTo(preZ + 128, 4);
    expect(Math.abs(rig.prevCamera.posZ - rig.currCamera.posZ)).toBeLessThan(2.0);

    // 4. Full SkiSimulation run sweeping beside a village_plaza cabin keeps chase camera outside OBB
    const sim = new SkiSimulation({ seed: 1042, startStageId: 'powder-bowl', gameMode: 'endless' });
    const found = sim.seekFeatureForQA('delivery', -22, { stationary: false, initialSpeedMps: 18 });
    expect(found).toBe(true);
    const intent = createMutablePlayerIntent();
    for (let t = 0; t < 180; t++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      const st = sim.getState();
      const s = st.entities.structures;
      for (let i = 0; i < s.count; i++) {
        const dx = st.currCamera.posX - s.posX[i]!;
        const dz = st.currCamera.posZ - s.posZ[i]!;
        const yaw = s.yawRad[i]!;
        const cosY = Math.cos(yaw);
        const sinY = Math.sin(yaw);
        const lx = dx * cosY - dz * sinY;
        const lz = dx * sinY + dz * cosY;
        const inXZ = Math.abs(lx) < s.halfWidth[i]! + 0.95 - 1e-2 && Math.abs(lz) < s.halfDepth[i]! + 0.95 - 1e-2;
        const inY = st.currCamera.posY >= s.posY[i]! - s.skirtDepth[i]! && st.currCamera.posY < s.posY[i]! + s.height[i]! + 0.85 - 1e-2;
        expect(inXZ && inY).toBe(false);
      }
    }
    sim.dispose();
  });

  it('lifts CameraRig smoothly over pine trees, cabins, and off-piste canopies, ducks under forkArch gates, and preserves lift across rebases', () => {
    const makeFlatQuery = (pisteWeight: number, normalY = 1): SurfaceQueryView => ({
      evaluateHeight: () => 0,
      sampleSurface: (_x, _z, _segId, _s, out) => {
        out.groundY = 0;
        out.normalX = 0;
        out.normalY = normalY;
        out.normalZ = normalY < 1 ? Math.sqrt(1 - normalY * normalY) : 0;
        out.tangentX = 0;
        out.tangentY = -0.2;
        out.tangentZ = -0.98;
        out.pisteWeight = pisteWeight;
        out.valid = true;
        return out;
      },
    });
    const makeSurf = (pisteWeight = 1, normalY = 1): SurfaceSample => {
      const s = createSurfaceSample();
      s.valid = true;
      s.groundY = 0;
      s.normalX = 0;
      s.normalY = normalY;
      s.normalZ = normalY < 1 ? Math.sqrt(1 - normalY * normalY) : 0;
      s.tangentX = 0;
      s.tangentY = -0.2;
      s.tangentZ = -0.98;
      s.pisteWeight = pisteWeight;
      return s;
    };

    const skier = createMutableSkierPose();
    skier.posX = 0;
    skier.posY = 0;
    skier.posZ = 0;
    skier.headingRad = 0;
    skier.speed = 18;
    skier.grounded = true;

    const flatOnPiste = makeFlatQuery(1);
    const onPisteSurf = makeSurf(1);

    // Baseline unobstructed camera height
    const baseRig = new CameraRig();
    baseRig.reset(skier, onPisteSurf, flatOnPiste);
    for (let i = 0; i < 60; i++) {
      baseRig.update(FIXED_DT, skier, onPisteSurf, flatOnPiste);
    }
    const baselineY = baseRig.currCamera.posY;

    // 1. On-piste pine_tree (height 6.5 m) between skier and camera lifts >= 7.5 m and settles after passing
    const treePools = new EntityPools();
    treePools.hazards.add('pine_tree', 1, 0, 0, 4.5, 0, 1, 0, 0, 1.0, 0.8, 6.5, true);
    const treeRig = new CameraRig();
    treeRig.reset(skier, onPisteSurf, flatOnPiste, 0, treePools.structures, treePools.hazards);
    expect(treeRig.currCamera.posY).toBeGreaterThanOrEqual(7.5);
    for (let i = 0; i < 60; i++) {
      treeRig.capturePrevious();
      treeRig.update(FIXED_DT, skier, onPisteSurf, flatOnPiste, undefined, 0, treePools.structures, treePools.hazards);
    }
    expect(treeRig.currCamera.posY).toBeGreaterThanOrEqual(7.5);
    const elevatedY = treeRig.currCamera.posY;
    // Clear the tree (skier has skied past it) and verify smooth settle back toward baseline
    treePools.hazards.clear();
    for (let i = 0; i < 180; i++) {
      treeRig.capturePrevious();
      treeRig.update(FIXED_DT, skier, onPisteSurf, flatOnPiste, undefined, 0, treePools.structures, treePools.hazards);
    }
    expect(treeRig.currCamera.posY).toBeLessThan(elevatedY - 1.5);
    expect(Math.abs(treeRig.currCamera.posY - baselineY)).toBeLessThan(0.5);

    // 2. Cabin (height 5.4 m) strictly between skier and camera (no OBB overlap) lifts >= 6.8 m
    const cabinPools = new EntityPools();
    cabinPools.structures.add('folk_log', 1, 0, 0, 4.5, 0, 2.55, 2.0, 5.4, 2.0, Math.hypot(2.55, 2.0), true, 255, 0);
    const cabinRig = new CameraRig();
    cabinRig.reset(skier, onPisteSurf, flatOnPiste, 0, cabinPools.structures);
    expect(cabinRig.currCamera.posZ).toBeGreaterThan(7.5);
    expect(cabinRig.currCamera.posY).toBeGreaterThanOrEqual(6.8);
    for (let i = 0; i < 60; i++) {
      cabinRig.capturePrevious();
      cabinRig.update(FIXED_DT, skier, onPisteSurf, flatOnPiste, undefined, 0, cabinPools.structures);
    }
    expect(cabinRig.currCamera.posY).toBeGreaterThanOrEqual(6.8);

    // 3. Off-piste forest canopy lift (pisteWeight = 0, normalY = 1) lifts toward ~9.8 m; on-piste stays normal
    const offPisteQuery = makeFlatQuery(0, 1);
    const offPisteSurf = makeSurf(0, 1);
    const canopyRig = new CameraRig();
    canopyRig.reset(skier, offPisteSurf, offPisteQuery);
    for (let i = 0; i < 90; i++) {
      canopyRig.capturePrevious();
      canopyRig.update(FIXED_DT, skier, offPisteSurf, offPisteQuery);
    }
    expect(canopyRig.currCamera.posY).toBeGreaterThan(baselineY + 2.5);
    expect(canopyRig.currCamera.posY).toBeCloseTo(9.8, 0);

    // 4. forkArch gate pass-under (gateHalfWidth 10 and 16) ducks below gateClearY while staying >= groundY + 2.0 m
    for (const gateHalfWidth of [10, 16]) {
      const halfSpan = Math.min(13.2, Math.max(6.2, gateHalfWidth - 2.8));
      const signScale = Math.min(1.35, Math.max(1.0, halfSpan / 7.5));
      const expectedClearY = Math.max(3.6, 9.84 - 3.46 * signScale - 0.95);

      const gateLm: SegmentLandmarkRequirement = {
        id: `gate_${gateHalfWidth}`,
        kind: 'forkArch',
        segmentId: 1,
        s: 50,
        x: 0,
        worldX: 0,
        worldY: 0,
        worldZ: 9.0,
        yawRad: 0,
        clearanceRadius: 4.5,
        visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f', '#fbbf24', '#fef3c7'], scale: 1.0, variant: 'fork_arch', outline: true },
        gateHalfWidth,
      };
      const gateWindow = createStubTrailWindow({
        curr: createStubSegmentView({ landmarks: [gateLm] }),
      });

      // Tree directly between skier and camera would otherwise push camera well above gateClearY
      const gateTreePools = new EntityPools();
      gateTreePools.hazards.add('pine_tree', 1, 0, 0, 4.5, 0, 1, 0, 0, 1.0, 0.8, 6.5, true);
      const gateRig = new CameraRig();
      gateRig.reset(skier, onPisteSurf, flatOnPiste, 0, gateTreePools.structures, gateTreePools.hazards, gateWindow);
      expect(gateRig.currCamera.posY).toBeLessThanOrEqual(expectedClearY + 1e-3);
      expect(gateRig.currCamera.posY).toBeGreaterThanOrEqual(2.0);
      for (let i = 0; i < 45; i++) {
        gateRig.capturePrevious();
        gateRig.update(
          FIXED_DT,
          skier,
          onPisteSurf,
          flatOnPiste,
          undefined,
          0,
          gateTreePools.structures,
          gateTreePools.hazards,
          gateWindow,
        );
        if (Math.abs(gateRig.currCamera.posZ - gateLm.worldZ) < 2.2) {
          expect(gateRig.currCamera.posY).toBeLessThanOrEqual(expectedClearY + 1e-3);
        }
        expect(gateRig.currCamera.posY).toBeGreaterThanOrEqual(2.0);
      }

      // Far outside gate width (|camRight| > halfSpan + 3) does NOT duck
      const farGateLm: SegmentLandmarkRequirement = {
        ...gateLm,
        id: `gate_far_${gateHalfWidth}`,
        worldX: halfSpan + 4.5,
      };
      const farGateWindow = createStubTrailWindow({
        curr: createStubSegmentView({ landmarks: [farGateLm] }),
      });
      const farGateRig = new CameraRig();
      farGateRig.reset(skier, onPisteSurf, flatOnPiste, 0, gateTreePools.structures, gateTreePools.hazards, farGateWindow);
      expect(farGateRig.currCamera.posY).toBeGreaterThanOrEqual(7.5);
    }

    // 5. Origin rebase preserves elevated lift smoothly with zero jump
    const rebasePools = new EntityPools();
    rebasePools.hazards.add('pine_tree', 1, 0, 0, 4.5, 0, 1, 0, 0, 1.0, 0.8, 6.5, true);
    treeRig.reset(skier, onPisteSurf, flatOnPiste, 0, rebasePools.structures, rebasePools.hazards);
    const elevatedPreRebaseY = treeRig.currCamera.posY;
    expect(elevatedPreRebaseY).toBeGreaterThan(baselineY + 2.0);
    treeRig.capturePrevious();
    treeRig.shiftOrigin(0, 12, -128);
    expect(treeRig.currCamera.posY).toBeCloseTo(elevatedPreRebaseY - 12, 4);
    expect(treeRig.prevCamera.posY).toBeCloseTo(elevatedPreRebaseY - 12, 4);
    rebasePools.hazards.shiftOrigin(0, 12, -128);
    const shiftedSkier = { ...skier, posY: skier.posY - 12, posZ: skier.posZ + 128 };
    const shiftedSurf = makeSurf(1);
    shiftedSurf.groundY = -12;
    const shiftedQuery: SurfaceQueryView = {
      evaluateHeight: () => -12,
      sampleSurface: (_x, _z, _segId, _s, out) => {
        out.groundY = -12;
        out.normalX = 0;
        out.normalY = 1;
        out.normalZ = 0;
        out.tangentX = 0;
        out.tangentY = -0.2;
        out.tangentZ = -0.98;
        out.pisteWeight = 1;
        out.valid = true;
        return out;
      },
    };
    treeRig.update(
      FIXED_DT,
      shiftedSkier,
      shiftedSurf,
      shiftedQuery,
      undefined,
      0,
      rebasePools.structures,
      rebasePools.hazards,
    );
    expect(Math.abs(treeRig.currCamera.posY - (elevatedPreRebaseY - 12))).toBeLessThan(0.25);

    // 6. Active helicopter airlift smoothly suppresses forkArch gate ceiling so camera is not slammed down
    const airliftGateHalfWidth = 10;
    const airliftHalfSpan = Math.min(13.2, Math.max(6.2, airliftGateHalfWidth - 2.8));
    const airliftSignScale = Math.min(1.35, Math.max(1.0, airliftHalfSpan / 7.5));
    const airliftExpectedClearY = Math.max(3.6, 9.84 - 3.46 * airliftSignScale - 0.95);
    const airliftGateLm: SegmentLandmarkRequirement = {
      id: 'gate_airlift_10',
      kind: 'forkArch',
      segmentId: 1,
      s: 50,
      x: 0,
      worldX: 0,
      worldY: 0,
      worldZ: 9.0,
      yawRad: 0,
      clearanceRadius: 4.5,
      visual: {
        kind: 'procedural',
        preset: 'arch',
        palette: ['#78350f', '#fbbf24', '#fef3c7'],
        scale: 1.0,
        variant: 'fork_arch',
        outline: true,
      },
      gateHalfWidth: airliftGateHalfWidth,
    };
    const airliftGateWindow = createStubTrailWindow({
      curr: createStubSegmentView({ landmarks: [airliftGateLm] }),
    });
    const airliftState = {
      ...createInactiveAirliftState(),
      active: true,
      phase: 'transit' as const,
      heliY: 16,
    };
    const airliftRig = new CameraRig();
    airliftRig.reset(skier, onPisteSurf, flatOnPiste);
    for (let i = 0; i < 45; i++) {
      airliftRig.capturePrevious();
      airliftRig.update(
        FIXED_DT,
        skier,
        onPisteSurf,
        flatOnPiste,
        airliftState,
        0,
        undefined,
        undefined,
        airliftGateWindow,
      );
    }
    expect(airliftRig.currCamera.posY).toBeGreaterThan(airliftExpectedClearY + 1.5);

    // 7. Generic non-forkArch landmark with overheadClearanceY ducks camera automatically,
    // and boulder_large lifts above its authored spiky-spire visual envelope (4.6 m + 0.95 m)
    const bridgeLm: SegmentLandmarkRequirement = {
      id: 'bridge_arch_1',
      kind: 'deliveryLandmark',
      segmentId: 1,
      s: 40,
      x: 0,
      worldX: 0,
      worldY: 0,
      worldZ: 9.0,
      yawRad: 0,
      clearanceRadius: 6.0,
      visual: {
        kind: 'procedural',
        preset: 'arch',
        palette: ['#78350f', '#fbbf24', '#fef3c7'],
        scale: 1.0,
        variant: 'bridge',
        outline: true,
      },
      overheadClearanceY: 4.1,
    };
    const bridgeWindow = createStubTrailWindow({
      curr: createStubSegmentView({ landmarks: [bridgeLm] }),
    });
    const bridgeTreePools = new EntityPools();
    bridgeTreePools.hazards.add('pine_tree', 1, 0, 0, 4.5, 0, 1, 0, 0, 1.0, 0.8, 6.5, true);
    const bridgeRig = new CameraRig();
    bridgeRig.reset(
      skier,
      onPisteSurf,
      flatOnPiste,
      0,
      bridgeTreePools.structures,
      bridgeTreePools.hazards,
      bridgeWindow,
    );
    expect(bridgeRig.currCamera.posY).toBeLessThanOrEqual(4.1 + 1e-3);
    expect(bridgeRig.currCamera.posY).toBeGreaterThanOrEqual(2.0);

    const spirePools = new EntityPools();
    spirePools.hazards.add('boulder_large', 1, 0, 0, 4.5, 0, 1, 0, 0, 1.85, 1.85, 2.35, true);
    const spireRig = new CameraRig();
    spireRig.reset(skier, onPisteSurf, flatOnPiste, 0, spirePools.structures, spirePools.hazards);
    expect(spireRig.currCamera.posY).toBeGreaterThanOrEqual(6.5);
  });

  it('smooths CameraRig across steep lateral bevel spikes and high-speed forkArch pass-unders without single-tick vertical snaps', () => {
    const slopeRad = degToRad(18);
    const slopeTan = Math.tan(slopeRad);
    const slopeNy = Math.cos(slopeRad);
    const slopeNz = Math.sin(slopeRad);
    const evalSlopeY = (z: number) => z * slopeTan;

    const slopeQuery: SurfaceQueryView = {
      evaluateHeight: (_x, z) => evalSlopeY(z),
      sampleSurface: (_x, z, _segId, _s, out) => {
        out.groundY = evalSlopeY(z);
        out.normalX = 0;
        out.normalY = slopeNy;
        out.normalZ = slopeNz;
        out.tangentX = 0;
        out.tangentY = -slopeNz;
        out.tangentZ = -slopeNy;
        out.pisteWeight = 1;
        out.valid = true;
        return out;
      },
    };

    const skier = createMutableSkierPose();
    skier.posX = 0;
    skier.posY = 0;
    skier.posZ = 0;
    skier.headingRad = 0;
    skier.speed = 24;
    skier.velZ = -24;
    skier.grounded = true;

    const surf = createSurfaceSample();
    surf.valid = true;
    surf.pisteWeight = 1;
    surf.groundY = 0;
    surf.normalX = 0;
    surf.normalY = slopeNy;
    surf.normalZ = slopeNz;
    surf.tangentX = 0;
    surf.tangentY = -slopeNz;
    surf.tangentZ = -slopeNy;

    // 1. Inject a 3-tick 53° lateral bevel normal while slightly airborne; zero single-tick vertical snap
    const bevelRig = new CameraRig();
    bevelRig.reset(skier, surf, slopeQuery);
    for (let i = 0; i < 60; i++) {
      skier.posZ -= skier.speed * FIXED_DT;
      surf.groundY = evalSlopeY(skier.posZ);
      skier.posY = surf.groundY;
      bevelRig.capturePrevious();
      bevelRig.update(FIXED_DT, skier, surf, slopeQuery);
    }
    for (let i = 0; i < 12; i++) {
      skier.posZ -= skier.speed * FIXED_DT;
      surf.groundY = evalSlopeY(skier.posZ);
      const inBevel = i >= 2 && i <= 4;
      skier.grounded = !inBevel;
      skier.posY = surf.groundY + (inBevel ? 0.55 : 0);
      surf.normalX = inBevel ? 0.76 : 0;
      surf.normalY = inBevel ? 0.59 : slopeNy;
      surf.normalZ = inBevel ? -0.25 : slopeNz;
      const prevY = bevelRig.currCamera.posY;
      bevelRig.capturePrevious();
      bevelRig.update(FIXED_DT, skier, surf, slopeQuery);
      const dy = bevelRig.currCamera.posY - prevY;
      expect(Math.abs(dy)).toBeLessThan(0.8);
      expect(bevelRig.currCamera.posY).toBeGreaterThanOrEqual(
        evalSlopeY(bevelRig.currCamera.posZ) + 2.0,
      );
    }

    // 2. High-speed forkArch pass-under (36 m/s) while initially lifted stays <= clearY inside |camFwd| <= 2.2 m
    // with no single-tick vertical ceiling snap
    const flatQuery: SurfaceQueryView = {
      evaluateHeight: () => 0,
      sampleSurface: (_x, _z, _segId, _s, out) => {
        out.groundY = 0;
        out.normalX = 0;
        out.normalY = 1;
        out.normalZ = 0;
        out.tangentX = 0;
        out.tangentY = -0.2;
        out.tangentZ = -0.98;
        out.pisteWeight = 1;
        out.valid = true;
        return out;
      },
    };
    const flatSurf = createSurfaceSample();
    flatSurf.valid = true;
    flatSurf.pisteWeight = 1;
    flatSurf.groundY = 0;
    flatSurf.normalX = 0;
    flatSurf.normalY = 1;
    flatSurf.normalZ = 0;
    flatSurf.tangentX = 0;
    flatSurf.tangentY = -0.2;
    flatSurf.tangentZ = -0.98;

    const gateHalfWidth = 10;
    const halfSpan = Math.min(13.2, Math.max(6.2, gateHalfWidth - 2.8));
    const signScale = Math.min(1.35, Math.max(1.0, halfSpan / 7.5));
    const expectedClearY = Math.max(3.6, 9.84 - 3.46 * signScale - 0.95);
    const gateZ = -36;
    const gateLm: SegmentLandmarkRequirement = {
      id: 'gate_smooth_10',
      kind: 'forkArch',
      segmentId: 1,
      s: 80,
      x: 0,
      worldX: 0,
      worldY: 0,
      worldZ: gateZ,
      yawRad: 0,
      clearanceRadius: 4.5,
      visual: {
        kind: 'procedural',
        preset: 'arch',
        palette: ['#78350f', '#fbbf24', '#fef3c7'],
        scale: 1.0,
        variant: 'fork_arch',
        outline: true,
      },
      gateHalfWidth,
    };
    const gateWindow = createStubTrailWindow({
      curr: createStubSegmentView({ landmarks: [gateLm] }),
    });
    const gatePools = new EntityPools();
    gatePools.hazards.add('pine_tree', 1, 0, 0, 4.5, 0, 1, 0, 0, 1.0, 0.8, 6.5, true);

    const fastSkier = createMutableSkierPose();
    fastSkier.posX = 0;
    fastSkier.posY = 0;
    fastSkier.posZ = 0;
    fastSkier.headingRad = 0;
    fastSkier.speed = 36;
    fastSkier.velZ = -36;
    fastSkier.grounded = true;

    const gateRig = new CameraRig();
    gateRig.reset(
      fastSkier,
      flatSurf,
      flatQuery,
      0,
      gatePools.structures,
      gatePools.hazards,
      gateWindow,
    );
    expect(gateRig.currCamera.posY).toBeGreaterThan(expectedClearY + 1.5);
    let sawUnderGate = false;
    for (let i = 0; i < 140; i++) {
      fastSkier.posZ -= fastSkier.speed * FIXED_DT;
      const prevY = gateRig.currCamera.posY;
      gateRig.capturePrevious();
      gateRig.update(
        FIXED_DT,
        fastSkier,
        flatSurf,
        flatQuery,
        undefined,
        0,
        gatePools.structures,
        gatePools.hazards,
        gateWindow,
      );
      const dy = gateRig.currCamera.posY - prevY;
      expect(Math.abs(dy)).toBeLessThan(0.65);
      if (Math.abs(gateRig.currCamera.posZ - gateZ) <= 2.2) {
        sawUnderGate = true;
        expect(gateRig.currCamera.posY).toBeLessThanOrEqual(expectedClearY + 1e-3);
      }
      expect(gateRig.currCamera.posY).toBeGreaterThanOrEqual(2.0);
    }
    expect(sawUnderGate).toBe(true);
  });

  it('makes lantern posts and all gate uprights wipeout with local recovery (no airlift) and no vertical camera surge', () => {
    // 1. Lantern post collider (cameraLiftFlags === 0) causes NO vertical lift on CameraRig
    const flatQuery: SurfaceQueryView = {
      evaluateHeight: () => 0,
      sampleSurface: (_x, _z, _segId, _s, out) => {
        out.groundY = 0;
        out.normalX = 0;
        out.normalY = 1;
        out.normalZ = 0;
        out.tangentX = 0;
        out.tangentY = -0.2;
        out.tangentZ = -0.98;
        out.pisteWeight = 1;
        out.valid = true;
        return out;
      },
    };
    const surf = createSurfaceSample();
    surf.valid = true;
    surf.pisteWeight = 1;
    surf.tangentY = -0.2;
    surf.tangentZ = -0.98;
    const skier = createMutableSkierPose();
    skier.posX = 0;
    skier.posY = 0;
    skier.posZ = 0;
    skier.headingRad = 0;
    skier.speed = 18;
    skier.grounded = true;
    const baseRig = new CameraRig();
    baseRig.reset(skier, surf, flatQuery);
    const postPools = new EntityPools();
    postPools.structures.add('landmark_lantern_post', 1, 0, 0, 4.5, 0, 0.28, 0.28, 5.24, 1.2, 0.4, true, 255, 0, 0, 0);
    const postRig = new CameraRig();
    postRig.reset(skier, surf, flatQuery, 0, postPools.structures);
    expect(postRig.currCamera.posY).toBeCloseTo(baseRig.currCamera.posY, 4);

    // 2. Live lantern post wipeout uses local stand-up recovery (never helicopter airlift)
    const lanternSim = new SkiSimulation({ seed: 25, startStageId: 'sunny-blue', gameMode: 'endless' });
    let lanternIdx = -1;
    for (let i = 0; i < lanternSim.getState().entities.structures.count; i++) {
      if (lanternSim.getState().entities.structures.defIds[i] === 'landmark_lantern_post') {
        lanternIdx = i;
        break;
      }
    }
    expect(lanternIdx).toBeGreaterThanOrEqual(0);
    const lSt = lanternSim.getState();
    const lInt = lSt as unknown as {
      currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
      awaitingStartPushOff: boolean;
    };
    lInt.awaitingStartPushOff = false;
    const lStruct = lSt.entities.structures;
    const lx = lStruct.posX[lanternIdx]!;
    const lz = lStruct.posZ[lanternIdx]!;
    const lSurf = lanternSim.sampleSurface(lx, lz);
    let lastHazardId = '';
    lanternSim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
      lastHazardId = ev.hazardId;
    });
    lInt.currSkier.posX = lx;
    lInt.currSkier.posY = lStruct.posY[lanternIdx]!;
    lInt.currSkier.posZ = lz;
    lInt.surfaceSample.segmentId = lSurf.segmentId;
    lInt.surfaceSample.s = lSurf.s;
    lanternSim.savePreviousPoses();
    lanternSim.step(FIXED_DT, createMutablePlayerIntent());
    expect(lastHazardId).toBe('landmark_lantern_post');
    expect(lSt.skierState).toBe('wipeout');
    expect(lSt.airlift.active).toBe(false);
    for (let t = 0; t < 120; t++) {
      lanternSim.savePreviousPoses();
      lanternSim.step(FIXED_DT, createMutablePlayerIntent());
      expect(lSt.airlift.active).toBe(false);
    }
    expect(lSt.skierState).toBe('skiing');
    lanternSim.dispose();

    // 3. Fork gate upright triggers wipeout + local recovery
    const forkSim = new SkiSimulation({ seed: 10, startStageId: 'sunny-blue', gameMode: 'endless' });
    const fSt = forkSim.getState();
    const fCurr = fSt.trailWindow.curr;
    const forkLm = fCurr.landmarks.find((lm) => lm.kind === 'forkArch');
    expect(forkLm).toBeDefined();
    const fHalfSpan = computeGateHalfSpanM(forkLm!.gateHalfWidth);
    const fRx = Math.cos(forkLm!.yawRad);
    const fRz = -Math.sin(forkLm!.yawRad);
    const fPostX = forkLm!.worldX + fHalfSpan * fRx;
    const fPostZ = forkLm!.worldZ + fHalfSpan * fRz;
    const fInt = fSt as unknown as {
      currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
      awaitingStartPushOff: boolean;
    };
    fInt.awaitingStartPushOff = false;
    let fHit = '';
    forkSim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
      fHit = ev.hazardId;
    });
    fInt.currSkier.posX = fPostX;
    fInt.currSkier.posY = forkLm!.worldY;
    fInt.currSkier.posZ = fPostZ;
    fInt.surfaceSample.segmentId = fCurr.id;
    fInt.surfaceSample.s = forkLm!.s;
    forkSim.savePreviousPoses();
    forkSim.step(FIXED_DT, createMutablePlayerIntent());
    expect(fHit).toBe('gate_upright_trail');
    expect(fSt.skierState).toBe('wipeout');
    expect(fSt.airlift.active).toBe(false);
    forkSim.dispose();

    // 4. Campaign Chapter start gate, Goal Finish arch & Goal choice gate uprights all wipeout with local recovery
    const campSim = new SkiSimulation({ seed: 303, gameMode: 'campaign', campaignLevel: 1 });
    const cSt = campSim.getState();
    const cInt = cSt as unknown as {
      currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };
    (campSim as unknown as { awaitingStartPushOff: boolean }).awaitingStartPushOff = false;
    const chGate = cSt.trailWindow.curr.landmarks.find((lm) => lm.kind === 'forkArch')!;
    expect(chGate).toBeDefined();
    const chSpan = computeGateHalfSpanM(chGate.gateHalfWidth);
    let cHit = '';
    campSim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
      cHit = ev.hazardId;
    });
    cInt.currSkier.posX = chGate.worldX - chSpan * Math.cos(chGate.yawRad);
    cInt.currSkier.posY = chGate.worldY;
    cInt.currSkier.posZ = chGate.worldZ + chSpan * Math.sin(chGate.yawRad);
    cInt.surfaceSample.segmentId = cSt.trailWindow.curr.id;
    cInt.surfaceSample.s = chGate.s;
    campSim.savePreviousPoses();
    campSim.step(FIXED_DT, createMutablePlayerIntent());
    expect(cHit).toBe('gate_upright_chapter');
    expect(cSt.airlift.active).toBe(false);

    // Jump to Goal Stage -> Finish arch upright wipeout
    expect(campSim.jumpToGoalStageForQA()).toBe(true);
    const finGate = cSt.trailWindow.curr.landmarks.find((lm) => lm.kind === 'forkArch')!;
    expect(finGate).toBeDefined();
    const finSpan = computeGateHalfSpanM(finGate.gateHalfWidth);
    cHit = '';
    cInt.currSkier.posX = finGate.worldX + finSpan * Math.cos(finGate.yawRad);
    cInt.currSkier.posY = finGate.worldY;
    cInt.currSkier.posZ = finGate.worldZ - finSpan * Math.sin(finGate.yawRad);
    cInt.surfaceSample.segmentId = cSt.trailWindow.curr.id;
    cInt.surfaceSample.s = finGate.s;
    campSim.savePreviousPoses();
    campSim.step(FIXED_DT, createMutablePlayerIntent());
    expect(cHit).toBe('gate_upright_trail');
    expect(cSt.airlift.active).toBe(false);

    // Goal choice gate upright wipeout -> local stand-up at rest (speed 0) ready for push-off without entering gate
    expect(campSim.jumpToGoalStageForQA()).toBe(true);
    const choiceSeg = cSt.trailWindow.nextCenter!;
    const choiceGate = choiceSeg.landmarks.find((lm) => lm.kind === 'forkArch')!;
    expect(choiceGate).toBeDefined();
    const chGateSpan = computeGateHalfSpanM(choiceGate.gateHalfWidth);
    cHit = '';
    cInt.currSkier.posX = choiceGate.worldX - chGateSpan * Math.cos(choiceGate.yawRad);
    cInt.currSkier.posY = choiceGate.worldY;
    cInt.currSkier.posZ = choiceGate.worldZ + chGateSpan * Math.sin(choiceGate.yawRad);
    cInt.surfaceSample.segmentId = cSt.trailWindow.curr.id;
    cInt.surfaceSample.s = cSt.trailWindow.curr.length;
    campSim.savePreviousPoses();
    campSim.step(FIXED_DT, createMutablePlayerIntent());
    expect(cHit).toBe('gate_upright_chapter');
    expect(cSt.skierState).toBe('wipeout');
    expect(cSt.airlift.active).toBe(false);
    for (let t = 0; t < 120; t++) {
      campSim.savePreviousPoses();
      campSim.step(FIXED_DT, createMutablePlayerIntent());
      expect(cSt.airlift.active).toBe(false);
    }
    expect(cSt.skierState).toBe('skiing');
    expect(cSt.campaign.inGoalStage).toBe(true);
    expect(cSt.currSkier.speed).toBe(0);
    campSim.dispose();
  });

  it('bends only the clipped slalom pole and springs back to zero without altering Golden Glow or speed', () => {
    const sim = new SkiSimulation({ seed: 101, startStageId: 'sunny-blue' });
    try {
      const st = sim.getState();
      const gates = st.entities.slalomGates;
      expect(gates.count).toBeGreaterThan(0);
      const gx = gates.posX[0]!;
      const gy = gates.posY[0]!;
      const gz = gates.posZ[0]!;
      const gyaw = gates.yawRad[0]!;
      const hw = gates.halfWidth[0]!;
      const rX = Math.cos(gyaw);
      const rZ = -Math.sin(gyaw);
      const fX = -Math.sin(gyaw);
      const fZ = -Math.cos(gyaw);

      const internal = st as unknown as {
        currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number; speed: number; headingRad: number };
        surfaceSample: ReturnType<typeof createSurfaceSample>;
        awaitingStartPushOff: boolean;
      };
      internal.awaitingStartPushOff = false;
      const px = gx - rX * hw;
      const pz = gz - rZ * hw;
      const sClip = sim.sampleSurface(px, pz);
      internal.currSkier.posX = px - fX * 0.6;
      internal.currSkier.posY = gy;
      internal.currSkier.posZ = pz - fZ * 0.6;
      internal.currSkier.headingRad = gyaw;
      internal.currSkier.velX = fX * 22;
      internal.currSkier.velY = 0;
      internal.currSkier.velZ = fZ * 22;
      internal.currSkier.speed = 22;
      internal.surfaceSample.segmentId = sClip.segmentId;
      internal.surfaceSample.s = sClip.s;

      const intent = createMutablePlayerIntent();
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);

      // Left pole bends forward (-Z in gate-local space); right pole stays at exact 0
      expect(gates.leftBendZ[0]!).toBeLessThan(-0.15);
      expect(gates.rightBendX[0]!).toBe(0);
      expect(gates.rightBendZ[0]!).toBe(0);
      // Golden Glow & skier skiing state preserved cleanly (no wipeout/stumble)
      expect(st.skierState).toBe('skiing');
      expect(st.goldenGlowRemainingSec).toBeGreaterThan(5.0);
      expect(st.currSkier.speed).toBeGreaterThan(15);

      // Brake after clipping so the skier stays near gate 0 during the slower settle window
      intent.brake = true;
      intent.brakeAmount = 1;
      let minBendZ = gates.leftBendZ[0]!;
      let maxBendZ = gates.leftBendZ[0]!;
      let bendAt300ms = 0;
      for (let t = 0; t < 420; t++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
        const bz = gates.leftBendZ[0]!;
        if (bz < minBendZ) minBendZ = bz;
        if (bz > maxBendZ) maxBendZ = bz;
        if (t === 15) bendAt300ms = bz;
      }
      expect(minBendZ).toBeLessThanOrEqual(-1.60);
      expect(bendAt300ms).toBeLessThan(-0.85);
      expect(maxBendZ).toBeGreaterThan(0.30);
      expect(gates.leftBendX[0]!).toBe(0);
      expect(gates.leftBendZ[0]!).toBe(0);
    } finally {
      sim.dispose();
    }
  });

  it('flattens low-speed downhill slalom hits and caps sideways bends at the level limit', () => {
    const pool = new SlalomGatePool(4);
    const gateIdx = pool.add(1, 0, 0, 0, 0, 3.0, 0);
    expect(gateIdx).toBe(0);

    // Low-speed (6 m/s) downhill hit on left pole should still flatten near-flush downhill
    expect(pool.triggerPoleBend(gateIdx, 0, 0, -1, 6)).toBe(true);
    let minDownhillZ = pool.leftBendZ[gateIdx]!;
    for (let t = 0; t < 420; t++) {
      pool.stepBends(FIXED_DT);
      if (pool.leftBendZ[gateIdx]! < minDownhillZ) minDownhillZ = pool.leftBendZ[gateIdx]!;
    }
    expect(minDownhillZ).toBeLessThanOrEqual(-1.60);
    expect(pool.leftBendX[gateIdx]!).toBe(0);
    expect(pool.leftBendZ[gateIdx]!).toBe(0);

    // Purely sideways hit on right pole clamps at the level limit (<= 1.505 rad)
    expect(pool.triggerPoleBend(gateIdx, 1, 1, 0, 24)).toBe(true);
    let maxSidewaysX = pool.rightBendX[gateIdx]!;
    for (let t = 0; t < 420; t++) {
      pool.stepBends(FIXED_DT);
      if (pool.rightBendX[gateIdx]! > maxSidewaysX) maxSidewaysX = pool.rightBendX[gateIdx]!;
    }
    expect(maxSidewaysX).toBeGreaterThan(1.45);
    expect(maxSidewaysX).toBeLessThanOrEqual(1.505);
    expect(pool.rightBendX[gateIdx]!).toBe(0);
    expect(pool.rightBendZ[gateIdx]!).toBe(0);
  });

  it('clamps lookAtY to keep skier framed on steep uphill slopes without altering normal downhill framing', () => {
    // Normal downhill lookAtY stays completely untouched
    const downhillLookY = clampLookAtYForSkierFraming(0, 5.5, 9.0, 0, 0, 0, 0, -3.5, -18, 52);
    expect(downhillLookY).toBeCloseTo(-3.5, 5);

    // Steep upward slope lookAtY with canopy-lifted camera clamps sharply downward so feet stay inside vFOV
    const uphillClampedY = clampLookAtYForSkierFraming(0, 9.8, 8.8, 0, 0, 0, 0, 12.0, -20, 52);
    expect(uphillClampedY).toBeLessThan(0);

    // Going uphill off-piste removes phantom downhill slopeRise compared to flat normal
    const flatSurf = createSurfaceSample();
    flatSurf.valid = true;
    flatSurf.normalX = 0;
    flatSurf.normalY = 1;
    flatSurf.normalZ = 0;
    flatSurf.tangentX = 0;
    flatSurf.tangentY = -0.35;
    flatSurf.tangentZ = -0.937;
    flatSurf.pisteWeight = 0;

    const uphillSurf = {
      ...flatSurf,
      normalX: 0,
      normalY: Math.cos(degToRad(25)),
      normalZ: Math.sin(degToRad(25)),
    };
    const skier = createMutableSkierPose();
    skier.posX = 0;
    skier.posY = 0;
    skier.posZ = 0;
    skier.headingRad = 0;
    skier.speed = 14;
    skier.grounded = true;

    const flatQuery: SurfaceQueryView = {
      evaluateHeight: () => 0,
      sampleSurface: (_x, _z, _seg, _s, out) => {
        Object.assign(out, flatSurf);
        return out;
      },
    };
    const uphillQuery: SurfaceQueryView = {
      evaluateHeight: (_x, z) => -z * Math.tan(degToRad(25)),
      sampleSurface: (_x, _z, _seg, _s, out) => {
        Object.assign(out, uphillSurf);
        return out;
      },
    };

    const flatRig = new CameraRig();
    const upRig = new CameraRig();
    flatRig.reset(skier, flatSurf, flatQuery);
    upRig.reset(skier, uphillSurf, uphillQuery);
    // Uphill camera must NOT sit higher than flat-normal canopy-lifted camera from phantom downhill slopeRise
    expect(upRig.currCamera.posY).toBeLessThanOrEqual(flatRig.currCamera.posY + 1e-4);
    expect(upRig.currCamera.lookAtY).toBeLessThan(0);
  });

  it('deflects uncollectible presents once when full, settles onto terrain, survives rebase, and aligns swap-remove columns', () => {
    const sim = new SkiSimulation({ seed: 12, startStageId: 'sunny-blue' });
    const blockedEvents: Array<{
      presentDefId: string;
      worldX: number;
      worldZ: number;
      deflectDirX: number;
      deflectDirZ: number;
    }> = [];
    sim.eventBus.on('PRESENT_PICKUP_BLOCKED', (ev) => {
      blockedEvents.push({
        presentDefId: ev.presentDefId,
        worldX: ev.worldX,
        worldZ: ev.worldZ,
        deflectDirX: ev.deflectDirX,
        deflectDirZ: ev.deflectDirZ,
      });
    });

    const st = sim.getState();
    sim.setCarriedPresentsCountForQA(st.maxCarryCapacity);
    expect(st.entities.presents.count).toBeGreaterThan(0);

    // Pick first uncollected present and place skier right on top of it
    const pIdx = 0;
    const origX = st.entities.presents.posX[pIdx]!;
    const origY = st.entities.presents.posY[pIdx]!;
    const origZ = st.entities.presents.posZ[pIdx]!;
    const internal = st as unknown as {
      currSkier: {
        posX: number;
        posY: number;
        posZ: number;
        velX: number;
        velY: number;
        velZ: number;
        speed: number;
      };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };
    const surf = sim.sampleSurface(origX, origZ);
    internal.currSkier.posX = origX;
    internal.currSkier.posY = origY;
    internal.currSkier.posZ = origZ;
    internal.currSkier.velX = 0;
    internal.currSkier.velY = 0;
    internal.currSkier.velZ = 0;
    internal.currSkier.speed = 0;
    internal.surfaceSample.segmentId = surf.segmentId;
    internal.surfaceSample.s = surf.s;

    const zeroIntent = createMutablePlayerIntent();
    sim.savePreviousPoses();
    sim.step(FIXED_DT, zeroIntent);
    expect(blockedEvents.length).toBeGreaterThanOrEqual(1);
    const firstForSlot = blockedEvents[0]!;
    expect(st.entities.presents.collected[pIdx]).toBe(0);
    expect(st.entities.presents.deflected?.[pIdx]).toBe(1);
    expect(st.entities.presents.deflectProgress?.[pIdx] ?? 0).toBeGreaterThan(0);
    expect(Math.hypot(firstForSlot.deflectDirX, firstForSlot.deflectDirZ)).toBeCloseTo(1, 3);

    // Repeated steps near the same present must NOT re-emit for slot 0
    const countAfterFirst = blockedEvents.length;
    for (let k = 0; k < 45; k++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, zeroIntent);
    }
    expect(blockedEvents.length).toBe(countAfterFirst);
    expect(st.entities.presents.collected[pIdx]).toBe(0);
    expect(st.entities.presents.deflectProgress?.[pIdx]).toBe(1);

    const landedX = st.entities.presents.posX[pIdx]!;
    const landedY = st.entities.presents.posY[pIdx]!;
    const landedZ = st.entities.presents.posZ[pIdx]!;
    const movedDist = Math.hypot(landedX - origX, landedZ - origZ);
    expect(movedDist).toBeGreaterThan(1.5);
    const groundAtLand = st.mountainField.evaluateHeight(landedX, landedZ);
    expect(Math.abs(landedY - groundAtLand)).toBeLessThan(0.25);

    // Emptying the bag allows collecting the deflected present from the outer edge of its NEW landing spot
    sim.setCarriedPresentsCountForQA(0);
    const edgeDirX = firstForSlot.deflectDirX;
    const edgeDirZ = firstForSlot.deflectDirZ;
    internal.currSkier.posX = landedX + edgeDirX * 1.9;
    internal.currSkier.posZ = landedZ + edgeDirZ * 1.9;
    internal.currSkier.posY = st.mountainField.evaluateHeight(
      internal.currSkier.posX,
      internal.currSkier.posZ,
    );
    internal.currSkier.velX = 0;
    internal.currSkier.velY = 0;
    internal.currSkier.velZ = 0;
    internal.currSkier.speed = 0;
    sim.savePreviousPoses();
    sim.step(FIXED_DT, zeroIntent);
    expect(st.entities.presents.collected[pIdx]).toBe(1);

    // maxCarryCapacity === 0 must NOT emit PRESENT_PICKUP_BLOCKED
    const blockedBeforeZeroCap = blockedEvents.length;
    (st as unknown as { maxCarryCapacity: number }).maxCarryCapacity = 0;
    (st as unknown as { carriedCount: number }).carriedCount = 0;
    const pIdx2 = 1;
    if (st.entities.presents.count > pIdx2) {
      const p2x = st.entities.presents.posX[pIdx2]!;
      const p2y = st.entities.presents.posY[pIdx2]!;
      const p2z = st.entities.presents.posZ[pIdx2]!;
      internal.currSkier.posX = p2x;
      internal.currSkier.posY = p2y;
      internal.currSkier.posZ = p2z;
      sim.savePreviousPoses();
      sim.step(FIXED_DT, zeroIntent);
      expect(blockedEvents.length).toBe(blockedBeforeZeroCap);
    }

    sim.dispose();

    // Unit test PresentPool.shiftOrigin mid-hop + pruneBySegment swap-remove column alignment
    const pool = new PresentPool(8);
    const a = pool.add('gift_common', 1, 0, 0, -10, 0.2);
    const b = pool.add('gift_deluxe', 2, 5, 1, -20, 0.9);
    pool.triggerDeflect(b, 7.5, 1.0, -22, 0, 1, 0, 0.8, 0.4, 12);
    pool.stepDeflections(0.1);
    const midX = pool.posX[b]!;
    const midY = pool.posY[b]!;
    const midZ = pool.posZ[b]!;
    expect(midY).toBeGreaterThan(1.1);
    pool.shiftOrigin(128, -16, -64);
    expect(pool.posX[b]).toBeCloseTo(midX - 128, 4);
    expect(pool.posY[b]).toBeCloseTo(midY + 16, 4);
    expect(pool.posZ[b]).toBeCloseTo(midZ + 64, 4);
    pool.stepDeflections(0.4);
    expect(pool.posX[b]).toBeCloseTo(7.5 - 128, 4);
    expect(pool.posY[b]).toBeCloseTo(1.0 + 16, 4);
    expect(pool.posZ[b]).toBeCloseTo(-22 + 64, 4);
    expect(pool.deflectProgress[b]).toBe(1);

    // Pruning segment 1 swaps slot `b` down into index `a` (0) — all deflected columns must stay intact
    pool.pruneBySegment(1);
    expect(pool.count).toBe(1);
    expect(pool.defIds[a]).toBe('gift_deluxe');
    expect(pool.deflected[a]).toBe(1);
    expect(pool.deflectProgress[a]).toBe(1);
    expect(pool.posX[a]).toBeCloseTo(7.5 - 128, 4);
    expect(pool.posY[a]).toBeCloseTo(1.0 + 16, 4);
    expect(pool.posZ[a]).toBeCloseTo(-22 + 64, 4);
  });
});
