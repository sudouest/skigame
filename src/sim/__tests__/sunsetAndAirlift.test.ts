import { describe, expect, it } from 'vitest';
import { RECOVERY_AND_RESCUE_TUNING } from '../../content/gameplayTuning';
import { FIXED_DT } from '../../core/fixedLoop';
import { angleDelta, clamp, degToRad } from '../../core/math';
import {
  createMutablePlayerIntent,
  createSpineFrameOut,
  createSurfaceSample,
  type SimEventMap,
} from '../contracts';
import { SkiSimulation } from '../skiSimulation';

describe('Sunset Delivery Clock, Helicopter Airlift Rescue & 10-14 km Difficulty Ramp', () => {
  it('ticks sunset clock across skiing/wipeout/airlift, adds delivery bonuses capped at maxTimeSec, and ends at 0', () => {
    const sim = new SkiSimulation({
      seed: 101,
      startStageId: 'powder-bowl',
      gameMode: 'sunset',
      progressiveDifficulty: true,
      initialClockSec: 30,
      maxClockSec: 45,
    });
    const intent = createMutablePlayerIntent();
    const st = sim.getState();

    expect(st.clockEnabled).toBe(true);
    expect(st.timeRemainingSec).toBe(30);
    expect(st.maxTimeSec).toBe(45);

    const deliveries: Array<SimEventMap['PRESENT_DELIVERED']> = [];
    sim.eventBus.on('PRESENT_DELIVERED', (ev) => deliveries.push(ev));

    // Step 2 seconds skiing -> clock decrements monotonically near 1.0x at run start and sunsetProgress advances
    for (let i = 0; i < 120; i++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
    }
    expect(st.timeRemainingSec).toBeCloseTo(27.98, 1);
    expect(st.clockDrainRate).toBeGreaterThan(1.0);
    expect(st.sunsetProgress).toBeGreaterThan(0.15);

    // Distance jumps alone do NOT alter clockDrainRate; elapsed run time drives acceleration (2.0x after 2 minutes)
    const internal = st as unknown as {
      elapsedSec: number;
      distanceM: number;
      carriedCount: number;
      carriedPresentDefIds: string[];
      carriedPresentPoints: Int32Array;
      carriedPresentTimeSec: Int16Array;
      carriedPresentGlowing: Uint8Array;
      timeRemainingSec: number;
      skierState: 'skiing' | 'wipeout' | 'recovering' | 'airlift';
      currSkier: { posX: number; posY: number; posZ: number };
      surfaceSample: { segmentId: number; s: number };
    };
    const prevDist = st.distanceM;
    const rateBeforeDistJump = st.clockDrainRate;
    internal.distanceM = 16000;
    const preHighDistClock = st.timeRemainingSec;
    for (let i = 0; i < 60; i++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
    }
    expect(preHighDistClock - st.timeRemainingSec).toBeCloseTo(1.02, 1);
    expect(st.clockDrainRate - rateBeforeDistJump).toBeLessThan(0.02);
    internal.distanceM = prevDist;

    // 1 minute elapsed -> ~1.5x drain rate
    internal.elapsedSec = 60;
    const pre60Clock = st.timeRemainingSec;
    for (let i = 0; i < 60; i++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
    }
    expect(pre60Clock - st.timeRemainingSec).toBeCloseTo(1.5, 1);
    expect(st.clockDrainRate).toBeCloseTo(1.51, 2);

    // 2 minutes elapsed -> 2.0x drain rate
    internal.elapsedSec = 120;
    const pre120Clock = st.timeRemainingSec;
    for (let i = 0; i < 60; i++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
    }
    expect(pre120Clock - st.timeRemainingSec).toBeCloseTo(2.0, 1);
    expect(st.clockDrainRate).toBeCloseTo(2.01, 2);

    // Extreme late elapsed time respects the 4.0x cap
    internal.elapsedSec = 600;
    sim.savePreviousPoses();
    sim.step(FIXED_DT, intent);
    expect(st.clockDrainRate).toBe(4.0);
    internal.elapsedSec = 0;
    internal.timeRemainingSec = 25;

    // Triggering a delivery awards exact base whole-second time bonus capped at maxTimeSec
    const zones = st.entities.deliveryZones;
    expect(zones.count).toBeGreaterThan(0);
    internal.carriedCount = 3;
    internal.carriedPresentDefIds[0] = 'gift_common';
    internal.carriedPresentDefIds[1] = 'gift_rare';
    internal.carriedPresentDefIds[2] = 'gift_deluxe';
    internal.carriedPresentPoints[0] = 0;
    internal.carriedPresentPoints[1] = 0;
    internal.carriedPresentPoints[2] = 0;
    internal.carriedPresentTimeSec[0] = 0;
    internal.carriedPresentTimeSec[1] = 0;
    internal.carriedPresentTimeSec[2] = 0;
    internal.carriedPresentGlowing[0] = 0;
    internal.carriedPresentGlowing[1] = 0;
    internal.carriedPresentGlowing[2] = 0;
    const preDeliveryTime = st.timeRemainingSec;
    internal.currSkier.posX = zones.posX[0]!;
    internal.currSkier.posY = zones.posY[0]!;
    internal.currSkier.posZ = zones.posZ[0]!;
    const zSurf = sim.sampleSurface(zones.posX[0]!, zones.posZ[0]!);
    internal.surfaceSample.segmentId = zSurf.segmentId;
    internal.surfaceSample.s = zSurf.s;

    sim.savePreviousPoses();
    sim.step(FIXED_DT, intent);
    expect(deliveries.length).toBeGreaterThanOrEqual(1);
    expect(deliveries[0]!.timeBonusSec).toBe(28);
    expect(st.timeRemainingSec).toBeGreaterThan(preDeliveryTime + 9.0);
    expect(st.timeRemainingSec).toBeLessThanOrEqual(45);

    // Exhaust clock during wipeout/normal play -> gameOver triggers cleanly at 0
    internal.timeRemainingSec = 0.25;
    internal.skierState = 'wipeout';
    for (let i = 0; i < 30 && !st.gameOver; i++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
    }
    expect(st.gameOver).toBe(true);
    expect(st.timeRemainingSec).toBe(0);

    sim.dispose();

    // Custom gameplayTuning override accelerates clock twice as fast (2.0x by 60s)
    const fastSim = new SkiSimulation({
      seed: 101,
      gameMode: 'sunset',
      gameplayTuning: { sunsetClock: { doubleRateElapsedSec: 60 } },
    });
    const fastState = fastSim.getState() as unknown as { elapsedSec: number; clockDrainRate: number };
    fastState.elapsedSec = 60;
    fastSim.savePreviousPoses();
    fastSim.step(FIXED_DT, intent);
    expect(fastState.clockDrainRate).toBeCloseTo(2.0, 2);
    fastSim.dispose();
  });

  it('rescues off-trail and chasm wipeouts via Helicopter Airlift across approach -> hoist -> transit -> dropoff -> depart & rebases safely', () => {
    const sim = new SkiSimulation({
      seed: 100,
      startStageId: 'icy-black',
      gameMode: 'sunset',
      progressiveDifficulty: false,
      initialClockSec: 75,
    });
    const st = sim.getState();
    const currSeg = st.trailWindow.curr;
    const frame = createSpineFrameOut();

    // Locate deep right-side chasm column on icy-black
    let chasmX = 0;
    let chasmZ = 0;
    let chasmSample = createSurfaceSample();
    let found = false;
    for (let s = 40; s <= 220 && !found; s += 20) {
      currSeg.sampleSpineFrame(s, frame);
      const rightX = Math.cos(frame.yawRad);
      const rightZ = -Math.sin(frame.yawRad);
      for (let off = 24; off <= 56; off += 8) {
        const cx = frame.posX + rightX * (frame.halfWidth + off);
        const cz = frame.posZ + rightZ * (frame.halfWidth + off);
        const samp = sim.sampleSurface(cx, cz, currSeg.id, s);
        if (samp.inChasmZone && samp.macroY - samp.groundY >= samp.chasmWipeoutDepth + 3.0) {
          chasmX = cx;
          chasmZ = cz;
          chasmSample = samp;
          found = true;
          break;
        }
      }
    }
    expect(found).toBe(true);

    const internal = st as unknown as {
      currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number };
      surfaceSample: { segmentId: number; s: number };
    };
    internal.currSkier.posX = chasmX;
    internal.currSkier.posZ = chasmZ;
    internal.currSkier.posY =
      Math.min(chasmSample.macroY, chasmSample.nearestSpineY) - (chasmSample.chasmWipeoutDepth + 1.0);
    internal.currSkier.velX = 0;
    internal.currSkier.velY = -5;
    internal.currSkier.velZ = -4;
    internal.surfaceSample.segmentId = chasmSample.segmentId;
    internal.surfaceSample.s = chasmSample.s;

    const phasesSeen = new Set<string>();
    const intent = createMutablePlayerIntent();
    const timeAtCrash = st.timeRemainingSec;

    for (let t = 0; t < 240; t++) {
      intent.brake = phasesSeen.has('dropoff');
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      if (st.airlift.active) {
        phasesSeen.add(st.airlift.phase);
      }
      expect(Number.isFinite(st.currSkier.posX)).toBe(true);
      expect(Number.isFinite(st.currSkier.posY)).toBe(true);
      expect(Number.isFinite(st.currSkier.posZ)).toBe(true);
      expect(Number.isFinite(st.airlift.heliY)).toBe(true);
    }

    expect(phasesSeen.has('approach')).toBe(true);
    expect(phasesSeen.has('hoist')).toBe(true);
    expect(phasesSeen.has('transit')).toBe(true);
    expect(phasesSeen.has('dropoff')).toBe(true);
    expect(phasesSeen.has('depart')).toBe(true);
    expect(st.skierState).toBe('skiing');
    expect(st.airlift.active).toBe(false);
    // Clock continued draining during tumble and helicopter rescue
    expect(st.timeRemainingSec).toBeLessThan(timeAtCrash - 3.5);

    sim.dispose();
  });

  it('stretches trail runs (~2x via 2-segment straight-through chaining) and ramps trail width, pitch, and unlocked fork stages gradually over 0 -> 14 km', () => {
    const sim = new SkiSimulation({
      seed: 4242,
      startStageId: 'powder-bowl',
      gameMode: 'sunset',
      progressiveDifficulty: true,
      pacingMode: 'baseline',
      initialClockSec: 2500,
      maxClockSec: 2500,
    });
    const st = sim.getState();
    const intent = createMutablePlayerIntent();

    // Each underlying spine spans 500-620m, while progressiveDifficulty chains
    // two same-stage segments straight through (hasFork: false -> hasFork: true)
    const startSeg = st.trailWindow.curr;
    const secondHalf = st.trailWindow.nextLeft;
    expect(startSeg.length).toBeGreaterThanOrEqual(500);
    expect(startSeg.length).toBeLessThanOrEqual(620);
    expect(startSeg.fork.hasFork).toBe(false);
    expect(secondHalf).not.toBeNull();
    expect(st.trailWindow.nextRight).toBeNull();
    expect(secondHalf!.stageId).toBe('powder-bowl');
    expect(secondHalf!.fork.hasFork).toBe(true);
    const chainedRunLen = startSeg.length + secondHalf!.length;
    expect(chainedRunLen).toBeGreaterThanOrEqual(1000);
    expect(chainedRunLen).toBeLessThanOrEqual(1240);

    const frame = createSpineFrameOut();
    startSeg.sampleSpineFrame(60, frame);
    const openingHalfWidth = frame.halfWidth;
    expect(openingHalfWidth).toBeGreaterThan(22);

    const earlyForkStages = new Set<string>();
    const lateForkStages = new Set<string>();
    let lateHalfWidth = openingHalfWidth;

    sim.eventBus.on('FORK_ENTERED', (ev) => {
      if (sim.getState().distanceM < 2400) {
        earlyForkStages.add(ev.newStageId);
      } else if (sim.getState().distanceM >= 10500) {
        lateForkStages.add(ev.newStageId);
      }
    });

    let forkCount = 0;
    let maxAbsVelY = 0;
    sim.eventBus.on('FORK_ENTERED', () => forkCount++);

    for (let tick = 0; tick < 36000; tick++) {
      const cur = sim.getState();
      if (cur.distanceM >= 14000) {
        cur.trailWindow.curr.sampleSpineFrame(60, frame);
        lateHalfWidth = frame.halfWidth;
        break;
      }

      const chooseRight = forkCount % 2 === 1;
      const activeSeg =
        cur.surfaceSample.segmentId === cur.trailWindow.nextLeft?.id && cur.trailWindow.nextLeft
          ? cur.trailWindow.nextLeft
          : cur.surfaceSample.segmentId === cur.trailWindow.nextRight?.id && cur.trailWindow.nextRight
            ? cur.trailWindow.nextRight
            : cur.trailWindow.curr;
      const lookS = clamp(cur.surfaceSample.s + 14, 0, activeSeg.length);
      let targetX = activeSeg.sampleSafeX(lookS);
      if (activeSeg.id === cur.trailWindow.curr.id && cur.trailWindow.curr.fork.hasFork && cur.surfaceSample.s > activeSeg.length - 45) {
        targetX = chooseRight ? 9 : -9;
      }
      const downhillYaw = Math.atan2(-cur.surfaceSample.tangentX, -cur.surfaceSample.tangentZ);
      const desiredYaw = downhillYaw - clamp((targetX - cur.surfaceSample.x) * 0.065, -0.55, 0.55);
      const headingErr = angleDelta(cur.currSkier.headingRad, desiredYaw);
      intent.steer = clamp(-headingErr * 2.2, -1, 1);

      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      maxAbsVelY = Math.max(maxAbsVelY, Math.abs(st.currSkier.velY));
    }

    expect(st.distanceM).toBeGreaterThanOrEqual(14000);
    // ~1050-1200m between chained forks across 14 km (~11-14 forks) and zero velocity spikes across seams
    expect(forkCount).toBeGreaterThanOrEqual(10);
    expect(forkCount).toBeLessThanOrEqual(18);
    expect(maxAbsVelY).toBeLessThan(48);
    // Early < 2.4km trails never jump straight into icy-black or blizzard-ridge
    expect(earlyForkStages.has('icy-black')).toBe(false);
    expect(earlyForkStages.has('blizzard-ridge')).toBe(false);
    // Late trails (>= 10.5 km) narrow cleanly relative to the wide opening meadow
    expect(lateHalfWidth).toBeLessThan(openingHalfWidth - 5.0);
    expect(lateForkStages.size).toBeGreaterThan(0);

    sim.dispose();
  }, 15_000);

  it('triggers early 4.5 m chasm momentum ragdoll with jump guard and preserves canyon tumble duration across setSkier', () => {
    const sim = new SkiSimulation({
      seed: 100,
      startStageId: 'icy-black',
      gameMode: 'endless',
      progressiveDifficulty: false,
      skierId: 'skier_fox',
    });
    const st = sim.getState();
    const currSeg = st.trailWindow.curr;
    const frame = createSpineFrameOut();

    // Locate right-side chasm column deep enough to test 5.0 m early lip drop (< 22 m full depth)
    let chasmX = 0;
    let chasmZ = 0;
    let chasmSample = createSurfaceSample();
    let found = false;
    for (let s = 40; s <= 220 && !found; s += 20) {
      currSeg.sampleSpineFrame(s, frame);
      const rightX = Math.cos(frame.yawRad);
      const rightZ = -Math.sin(frame.yawRad);
      for (let off = 14; off <= 28; off += 4) {
        const cx = frame.posX + rightX * (frame.halfWidth + off);
        const cz = frame.posZ + rightZ * (frame.halfWidth + off);
        const samp = sim.sampleSurface(cx, cz, currSeg.id, s);
        if (
          samp.inChasmZone &&
          samp.chasmWipeoutDepth >= 10 &&
          samp.macroY - samp.groundY >= 12 &&
          Math.abs(samp.x) - samp.halfWidth < RECOVERY_AND_RESCUE_TUNING.offPisteHardRescueM - 2
        ) {
          chasmX = cx;
          chasmZ = cz;
          chasmSample = samp;
          found = true;
          break;
        }
      }
    }
    expect(found).toBe(true);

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
      surfaceSample: { segmentId: number; s: number };
    };
    const wipeouts: string[] = [];
    sim.eventBus.on('PLAYER_WIPEOUT', (ev) => wipeouts.push(ev.hazardId));
    const intent = createMutablePlayerIntent();

    // 1. Jump safety guard: airborne at 5.0 m drop (< 6.5 m) with gentle velY (-0.5 >= -3.0)
    // does NOT trigger premature mid-air chasm_fall
    internal.currSkier.posX = chasmX;
    internal.currSkier.posZ = chasmZ;
    internal.currSkier.posY = chasmSample.macroY - 5.0;
    internal.currSkier.velX = 0;
    internal.currSkier.velY = -0.5;
    internal.currSkier.velZ = -12;
    internal.currSkier.grounded = false;
    internal.surfaceSample.segmentId = chasmSample.segmentId;
    internal.surfaceSample.s = chasmSample.s;
    sim.savePreviousPoses();
    sim.step(FIXED_DT, intent);
    expect(wipeouts).toEqual([]);
    expect(st.skierState).toBe('skiing');

    // 2. Early 4.5 m chasm lip fall with downward velocity triggers chasm_fall immediately,
    // retains ~75% velocity into tumble, and uses canyonFallTumbleSec (0.85 s)
    internal.currSkier.posX = chasmX;
    internal.currSkier.posZ = chasmZ;
    internal.currSkier.posY = chasmSample.macroY - 5.0;
    internal.currSkier.velX = 6;
    internal.currSkier.velY = -6;
    internal.currSkier.velZ = -12;
    internal.currSkier.grounded = false;
    internal.surfaceSample.segmentId = chasmSample.segmentId;
    internal.surfaceSample.s = chasmSample.s;
    const preSpeed = Math.hypot(6, -6, -12);
    sim.savePreviousPoses();
    sim.step(FIXED_DT, intent);

    expect(wipeouts).toEqual(['chasm_fall']);
    expect(st.skierState).toBe('wipeout');
    expect(st.airlift.active).toBe(true);
    expect(st.airlift.phase).toBe('approach');
    expect(st.wipeoutDurationSec).toBeCloseTo(0.85, 4);
    expect(st.currSkier.speed).toBeGreaterThan(preSpeed * 0.65);

    // 3. Switching skier mid-canyon-fall preserves the 0.85 s canyon override (scaled by Badger's 0.85 stumbleGuard)
    sim.setSkier('skier_badger');
    expect(st.wipeoutDurationSec).toBeCloseTo(0.85 * 0.85, 4);

    // 4. Completes helicopter airlift cleanly onto groomed trail
    let recovered = false;
    sim.eventBus.on('PLAYER_RECOVERED', () => {
      recovered = true;
    });
    for (let t = 0; t < 160 && !recovered; t++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
    }
    expect(recovered).toBe(true);
    expect(st.skierState).toBe('skiing');
    expect(st.surfaceSample.onPiste).toBe(true);
    sim.dispose();
  });

  it('triggers steep_rock_fall on >=46 deg off-piste rock after slip grace with 3.5 m/s lip nudge and protects glancing shoulders', () => {
    const sim = new SkiSimulation({
      seed: 100,
      startStageId: 'icy-black',
      gameMode: 'endless',
      progressiveDifficulty: false,
      skierId: 'skier_fox',
    });
    const st = sim.getState();
    const currSeg = st.trailWindow.curr;
    const frame = createSpineFrameOut();

    // Locate a steep (>= 47 deg) off-piste rock face on the left canyon wall (non-chasm)
    const maxRockNy = Math.cos(degToRad(47));
    let rockX = 0;
    let rockZ = 0;
    let rockSample = createSurfaceSample();
    let found = false;
    for (let s = 40; s <= 240 && !found; s += 10) {
      currSeg.sampleSpineFrame(s, frame);
      const rightX = Math.cos(frame.yawRad);
      const rightZ = -Math.sin(frame.yawRad);
      for (let off = 4; off <= 36; off += 2) {
        const cx = frame.posX - rightX * (frame.halfWidth + off);
        const cz = frame.posZ - rightZ * (frame.halfWidth + off);
        const samp = sim.sampleSurface(cx, cz, currSeg.id, s);
        if (
          !samp.onPiste &&
          !samp.inChasmZone &&
          samp.surfaceType === 'rock' &&
          samp.normalY < maxRockNy &&
          Math.abs(samp.x) > samp.halfWidth + 2.5
        ) {
          rockX = cx;
          rockZ = cz;
          rockSample = samp;
          found = true;
          break;
        }
      }
    }
    expect(found).toBe(true);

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
      surfaceSample: {
        segmentId: number;
        s: number;
        x: number;
        halfWidth: number;
        onPiste: boolean;
        surfaceType: 'packed' | 'powder' | 'ice' | 'rock';
        normalY: number;
        tangentX: number;
        tangentZ: number;
        fallLineX: number;
        fallLineY: number;
        fallLineZ: number;
        groundY: number;
      };
    };
    const wipeouts: string[] = [];
    sim.eventBus.on('PLAYER_WIPEOUT', (ev) => wipeouts.push(ev.hazardId));
    const intent = createMutablePlayerIntent();

    // 1. Shoulder guard: glancing steep rock within |x| <= hw + 2.5 while turning back INWARD
    // (surf.x * vLatOut < 0) and not dropping fast (velY >= -2.5) must NOT trigger steep_rock_fall
    const airliftCtrl = (
      sim as unknown as {
        airliftController: {
          checkChasmAndOffPisteRescue(dt: number, suppress: boolean, already: boolean): boolean;
          resetTrapTimers(): void;
        };
      }
    ).airliftController;
    internal.surfaceSample.onPiste = false;
    internal.surfaceSample.surfaceType = 'rock';
    internal.surfaceSample.normalY = Math.cos(degToRad(48));
    internal.surfaceSample.halfWidth = 10;
    internal.surfaceSample.x = 11.5; // right shoulder, within hw + 2.5 (= 12.5)
    internal.surfaceSample.tangentX = 0;
    internal.surfaceSample.tangentZ = -1;
    internal.surfaceSample.fallLineX = 0.7;
    internal.surfaceSample.fallLineY = -0.7;
    internal.surfaceSample.fallLineZ = 0;
    internal.surfaceSample.groundY = 0;
    internal.currSkier.posY = 0.1;
    internal.currSkier.velX = -5.0; // steering inward toward trail (x * vLatOut < 0)
    internal.currSkier.velY = -1.0; // not plunging fast (> -2.5)
    internal.currSkier.velZ = -10.0;
    internal.currSkier.grounded = false;
    for (let t = 0; t < 25; t++) {
      airliftCtrl.checkChasmAndOffPisteRescue(FIXED_DT, false, false);
    }
    expect(wipeouts).toEqual([]);
    airliftCtrl.resetTrapTimers();

    // 2. Creeping over the steep off-piste rock lip (< 3.5 m/s) triggers steep_rock_fall after ~0.22 s
    // and imparts a >= 3.5 m/s downhill fall-line nudge so the ragdoll pitches into the canyon
    internal.currSkier.posX = rockX;
    internal.currSkier.posZ = rockZ;
    internal.currSkier.posY = rockSample.groundY + 0.05;
    internal.currSkier.velX = 0;
    internal.currSkier.velY = 0;
    internal.currSkier.velZ = 0;
    internal.currSkier.grounded = false;
    internal.surfaceSample.segmentId = rockSample.segmentId;
    internal.surfaceSample.s = rockSample.s;

    let speedAtTrigger = 0;
    let triggerTick = -1;
    for (let t = 0; t < 40; t++) {
      // Keep skier near the steep rock face while creeping before trigger
      if (wipeouts.length === 0) {
        internal.currSkier.posX = rockX;
        internal.currSkier.posZ = rockZ;
        internal.currSkier.posY = rockSample.groundY + 0.05;
        internal.currSkier.velX = 0;
        internal.currSkier.velY = 0;
        internal.currSkier.velZ = 0;
      }
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      if (wipeouts.length > 0) {
        triggerTick = t + 1;
        speedAtTrigger = st.currSkier.speed;
        break;
      }
    }

    expect(wipeouts).toEqual(['steep_rock_fall']);
    // Respects ~0.22 s slip grace (13-14 ticks at 60 Hz, not tick 1)
    expect(triggerTick).toBeGreaterThanOrEqual(12);
    expect(triggerTick).toBeLessThanOrEqual(18);
    expect(st.wipeoutDurationSec).toBeCloseTo(0.85, 4);
    expect(st.airlift.active).toBe(true);
    expect(st.airlift.phase).toBe('approach');
    // Creeping over lip received the 3.5 m/s fall-line downhill nudge
    expect(speedAtTrigger).toBeGreaterThanOrEqual(3.4);

    // Recovers cleanly onto safeX via helicopter airlift
    let recovered = false;
    sim.eventBus.on('PLAYER_RECOVERED', () => {
      recovered = true;
    });
    for (let t = 0; t < 180 && !recovered; t++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
    }
    expect(recovered).toBe(true);
    expect(st.skierState).toBe('skiing');
    expect(st.surfaceSample.onPiste).toBe(true);
    sim.dispose();
  });

  it('always airlifts failed crevasse jumps well past the opposite rim onto solid piste snow', () => {
    for (const offsetX of [4.2, -4.2] as const) {
      const sim = new SkiSimulation({
        seed: 3072,
        startStageId: 'sunny-blue',
        gameMode: 'endless',
        forkMode: 'lock',
        progressiveDifficulty: false,
      });
      sim.reset(3072, 'skier_fox', {
        gameMode: 'endless',
        startStageId: 'sunny-blue',
        forkMode: 'lock',
        progressiveDifficulty: false,
        terrainExperiment: { kind: 'crevasse', crossing: 'jump', offsetX },
      });
      expect(sim.seekFeatureForQA('terrain-feature')).toBe(true);

      const st = sim.getState();
      const currSeg = (sim as unknown as {
        trailWindow: { curr: { id: number; spine: { featureStartS: number; featureEndS: number } } };
      }).trailWindow.curr;
      const featureStartS = currSeg.spine.featureStartS;
      const featureEndS = currSeg.spine.featureEndS;

      const intent = createMutablePlayerIntent();
      const wipeouts: string[] = [];
      let recovered = false;
      let recoveryS = -1;
      sim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
        wipeouts.push(ev.hazardId);
      });
      sim.eventBus.on('PLAYER_RECOVERED', () => {
        recovered = true;
        recoveryS = st.surfaceSample.s;
      });

      // Approach slowly by braking intermittently so the skier launches short and hits the crevasse wall
      let fellInCrevasse = false;
      for (let t = 0; t < 360 && !fellInCrevasse; t++) {
        intent.pushOff = t === 0;
        const speed = st.currSkier.speed;
        const beforeCrevasse = st.surfaceSample.s < featureStartS + 2;
        intent.brake = beforeCrevasse && speed > 10.5;
        intent.brakeAmount = intent.brake ? 0.9 : 0;
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
        if (wipeouts.length > 0 && st.airlift.active) {
          fellInCrevasse = true;
        }
      }
      expect(fellInCrevasse, `offsetX=${offsetX} should crash into crevasse`).toBe(true);
      expect(wipeouts[0]).toBe('chasm_fall');

      // Wait for helicopter airlift recovery
      intent.pushOff = false;
      intent.brake = false;
      intent.brakeAmount = 0;
      for (let t = 0; t < 240 && !recovered; t++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }
      expect(recovered, `offsetX=${offsetX} should recover`).toBe(true);
      expect(st.skierState).toBe('skiing');
      expect(st.surfaceSample.onPiste).toBe(true);
      expect(st.surfaceSample.inChasmZone).toBe(false);
      expect(st.surfaceSample.chasmWipeoutDepth).toBe(0);
      expect(st.surfaceSample.s).toBeGreaterThanOrEqual(featureEndS + 12);

      // Continue skiing along safeX for 3 seconds after dropoff: zero second wipeouts, clean downhill progress
      const wipeoutsAfterRecovery = wipeouts.length;
      const seg = st.trailWindow.curr;
      for (let t = 0; t < 180; t++) {
        const lookS = Math.min(seg.length, st.surfaceSample.s + 12);
        const targetX = seg.sampleSafeX(lookS);
        const latErr = targetX - st.surfaceSample.x;
        const downhillYaw = Math.atan2(-st.surfaceSample.tangentX, -st.surfaceSample.tangentZ);
        const desiredYaw = downhillYaw - Math.max(-0.55, Math.min(0.55, latErr * 0.11));
        let yawDiff = desiredYaw - st.currSkier.headingRad;
        while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
        while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
        intent.steer = Math.max(-1, Math.min(1, -yawDiff * 2.5));
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
        expect(st.skierState, `offsetX=${offsetX} tick=${t}`).toBe('skiing');
        expect(st.surfaceSample.inChasmZone, `offsetX=${offsetX} tick=${t} chasm`).toBe(false);
      }
      expect(wipeouts.length).toBe(wipeoutsAfterRecovery);
      expect(st.surfaceSample.s).toBeGreaterThan(recoveryS + 15);
      sim.dispose();
    }
  });

  it('sweeps findSafeAirliftTarget across bridge and jump crevasse positions without dropping back into the chasm', () => {
    const cases = [
      { kind: 'crevasse' as const, crossing: 'jump' as const, offsetX: 4.2 },
      { kind: 'crevasse' as const, crossing: 'bridge' as const, offsetX: -4.8 },
    ];
    for (const exp of cases) {
      const sim = new SkiSimulation({
        seed: 3072,
        startStageId: 'sunny-blue',
        gameMode: 'endless',
        forkMode: 'lock',
        progressiveDifficulty: false,
      });
      sim.reset(3072, 'skier_fox', {
        gameMode: 'endless',
        startStageId: 'sunny-blue',
        forkMode: 'lock',
        progressiveDifficulty: false,
        terrainExperiment: exp,
      });

      const internal = sim as unknown as {
        trailWindow: {
          curr: {
            id: number;
            length: number;
            spine: { featureStartS: number; featureEndS: number };
            sampleSafeX: (s: number) => number;
            sampleSpineFrame: (s: number, out: ReturnType<typeof createSpineFrameOut>) => void;
          };
        };
        airliftController: {
          findSafeAirliftTarget: (
            surface: ReturnType<typeof createSurfaceSample>,
            out: { x: number; y: number; z: number; segmentId: number; s: number },
          ) => void;
        };
        surfaceSampler: {
          sampleSurface: (
            wx: number,
            wz: number,
            segId: number,
            s: number,
            out: ReturnType<typeof createSurfaceSample>,
          ) => void;
        };
      };
      const curr = internal.trailWindow.curr;
      const frame = createSpineFrameOut();
      const surf = createSurfaceSample();
      const checkSurf = createSurfaceSample();
      const lookSurf = createSurfaceSample();
      const target = { x: 0, y: 0, z: 0, segmentId: -1, s: 0 };

      for (let s = curr.spine.featureStartS - 12; s <= curr.spine.featureEndS + 8; s += 4) {
        surf.valid = true;
        surf.segmentId = curr.id;
        surf.s = s;
        internal.airliftController.findSafeAirliftTarget(surf, target);

        expect(target.segmentId, `${exp.crossing} s=${s}`).toBe(curr.id);
        expect(target.s, `${exp.crossing} s=${s}`).toBeGreaterThanOrEqual(curr.spine.featureEndS + 12);

        internal.surfaceSampler.sampleSurface(target.x, target.z, target.segmentId, target.s, checkSurf);
        expect(checkSurf.onPiste, `${exp.crossing} s=${s} onPiste`).toBe(true);
        expect(checkSurf.inChasmZone, `${exp.crossing} s=${s} inChasmZone`).toBe(false);
        expect(checkSurf.chasmWipeoutDepth, `${exp.crossing} s=${s} wipeoutDepth`).toBe(0);
        expect(checkSurf.surfaceType, `${exp.crossing} s=${s} surfaceType`).not.toBe('rock');
        expect(checkSurf.normalY, `${exp.crossing} s=${s} normalY`).toBeGreaterThanOrEqual(0.68);

        const lookS = Math.min(curr.length - 4, target.s + 4);
        const lookX = curr.sampleSafeX(lookS);
        curr.sampleSpineFrame(lookS, frame);
        internal.surfaceSampler.sampleSurface(
          frame.posX + lookX * frame.rightX,
          frame.posZ + lookX * frame.rightZ,
          curr.id,
          lookS,
          lookSurf,
        );
        expect(lookSurf.inChasmZone, `${exp.crossing} s=${s} lookahead`).toBe(false);
      }

      sim.dispose();
    }
  });
});
