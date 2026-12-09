import { describe, expect, it } from 'vitest';
import { FIXED_DT } from '../../core/fixedLoop';
import { angleDelta, clamp } from '../../core/math';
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
    expect(deliveries[0]!.timeBonusSec).toBe(10);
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
      initialClockSec: 2500,
      maxClockSec: 2500,
    });
    const st = sim.getState();
    const intent = createMutablePlayerIntent();

    // Each underlying spine uses the proven 250-320m length, while progressiveDifficulty chains
    // two same-stage segments straight through (hasFork: false -> hasFork: true) for ~2x longer trails
    const startSeg = st.trailWindow.curr;
    const secondHalf = st.trailWindow.nextLeft;
    expect(startSeg.length).toBeGreaterThanOrEqual(250);
    expect(startSeg.length).toBeLessThanOrEqual(320);
    expect(startSeg.fork.hasFork).toBe(false);
    expect(secondHalf).not.toBeNull();
    expect(st.trailWindow.nextRight).toBeNull();
    expect(secondHalf!.stageId).toBe('powder-bowl');
    expect(secondHalf!.fork.hasFork).toBe(true);
    const chainedRunLen = startSeg.length + secondHalf!.length;
    expect(chainedRunLen).toBeGreaterThanOrEqual(500);
    expect(chainedRunLen).toBeLessThanOrEqual(640);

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
    // ~550-620m between forks across 14 km (~22-26 forks) and zero velocity spikes across seams
    expect(forkCount).toBeGreaterThanOrEqual(18);
    expect(forkCount).toBeLessThanOrEqual(34);
    expect(maxAbsVelY).toBeLessThan(48);
    // Early < 2.4km trails never jump straight into icy-black or blizzard-ridge
    expect(earlyForkStages.has('icy-black')).toBe(false);
    expect(earlyForkStages.has('blizzard-ridge')).toBe(false);
    // Late trails (>= 10.5 km) narrow cleanly relative to the wide opening meadow
    expect(lateHalfWidth).toBeLessThan(openingHalfWidth - 5.0);
    expect(lateForkStages.size).toBeGreaterThan(0);

    sim.dispose();
  }, 15_000);
});
