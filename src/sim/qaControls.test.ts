import { describe, expect, it } from 'vitest';
import { FIXED_DT } from '../core/fixedLoop';
import { clamp } from '../core/math';
import { getAllStages } from '../content/stages';
import { createMutablePlayerIntent } from './contracts';
import { SkiSimulation } from './skiSimulation';
import { TrailWindow } from './trailWindow';

function steerToward(
  skierX: number,
  skierZ: number,
  headingRad: number,
  targetX: number,
  targetZ: number,
): number {
  const dx = targetX - skierX;
  const dz = targetZ - skierZ;
  const rightX = Math.cos(headingRad);
  const rightZ = -Math.sin(headingRad);
  const lat = dx * rightX + dz * rightZ;
  return clamp(lat * 0.45, -1, 1);
}

describe('QA walkthrough simulation controls', () => {
  it('supports forkMode=lock across forks and horizon spines with progressiveDifficulty disabled', () => {
    const trailWindow = new TrailWindow(
      42,
      'granite-gorge',
      undefined,
      undefined,
      false,
      undefined,
      'lock',
    );

    expect(trailWindow.currentForkMode).toBe('lock');
    expect(trailWindow.isProgressiveDifficulty).toBe(false);
    expect(trailWindow.curr.stageId).toBe('granite-gorge');
    expect(trailWindow.curr.fork.hasFork).toBe(true);
    expect(trailWindow.nextLeft?.stageId).toBe('granite-gorge');
    expect(trailWindow.nextRight?.stageId).toBe('granite-gorge');
    for (const sp of trailWindow.horizonSpines) {
      expect(sp.stageId).toBe('granite-gorge');
    }

    // Advance alternately left and right across several forks — stage stays locked
    for (let step = 0; step < 4; step++) {
      const branch = step % 2 === 0 ? trailWindow.nextLeft! : trailWindow.nextRight!;
      const res = trailWindow.updateProgression(branch.id, 60);
      expect(res.forkEntered?.newSegment.stageId).toBe('granite-gorge');
      expect(trailWindow.curr.stageId).toBe('granite-gorge');
      expect(trailWindow.nextLeft?.stageId).toBe('granite-gorge');
      expect(trailWindow.nextRight?.stageId).toBe('granite-gorge');
    }
  });

  it('supports forkMode=tour stepping deterministically through all 5 stages on both left and right branches', () => {
    const expectedOrder = getAllStages().map((s) => s.id);
    expect(expectedOrder).toEqual([
      'powder-bowl',
      'sunny-blue',
      'granite-gorge',
      'icy-black',
      'blizzard-ridge',
    ]);

    for (const side of ['left', 'right'] as const) {
      const trailWindow = new TrailWindow(
        99,
        'powder-bowl',
        undefined,
        undefined,
        false,
        undefined,
        'tour',
      );
      const visited: string[] = [trailWindow.curr.stageId];

      for (let i = 0; i < expectedOrder.length; i++) {
        const chosen = side === 'left' ? trailWindow.nextLeft! : trailWindow.nextRight!;
        expect(chosen.stageId).toBe(expectedOrder[(i + 1) % expectedOrder.length]);
        trailWindow.updateProgression(chosen.id, 60);
        visited.push(trailWindow.curr.stageId);
      }

      expect(visited).toEqual([...expectedOrder, expectedOrder[0]!]);
    }
  });

  it('supports SkiSimulation.reset() options, auto-timer freeze, delivery bonus suppression, and immediate clock scrubbing', () => {
    const sim = new SkiSimulation({
      seed: 1337,
      startStageId: 'powder-bowl',
      gameMode: 'sunset',
      progressiveDifficulty: true,
    });
    const intent = createMutablePlayerIntent();
    let lastDeliveryBonusSec = -1;
    sim.eventBus.on('PRESENT_DELIVERED', (ev) => {
      lastDeliveryBonusSec = ev.timeBonusSec;
    });

    // Switch via reset options to Granite Gorge in Tour mode with progressiveDifficulty disabled
    sim.reset(1337, undefined, {
      startStageId: 'granite-gorge',
      forkMode: 'tour',
      progressiveDifficulty: false,
    });
    expect(sim.getStartStageId()).toBe('granite-gorge');
    expect(sim.getForkMode()).toBe('tour');
    expect(sim.getProgressiveDifficulty()).toBe(false);
    expect(sim.getState().activeStageId).toBe('granite-gorge');
    expect(sim.getState().trailWindow.curr.fork.leftStageId).toBe('icy-black');
    expect(sim.getState().trailWindow.curr.fork.rightStageId).toBe('icy-black');

    // Switch to Powder Bowl (gentle green run) to test steering through a pickup & delivery while frozen
    sim.reset(1337, undefined, {
      startStageId: 'powder-bowl',
      forkMode: 'lock',
      progressiveDifficulty: false,
    });
    sim.setAutoTimerEnabled(false);
    expect(sim.getAutoTimerEnabled()).toBe(false);
    sim.setClockElapsedRatio(0.5);
    const frozenTimeSec = sim.getState().maxTimeSec * 0.5;
    const frozenSunset = sim.getState().sunsetProgress;
    expect(sim.getState().timeRemainingSec).toBeCloseTo(frozenTimeSec, 5);
    expect(frozenSunset).toBeGreaterThan(0);

    // Ski down the run following safeX, collecting a gift and delivering it while auto-timer is off
    const lookFrame = {
      posX: 0,
      posY: 0,
      posZ: 0,
      forwardX: 0,
      forwardY: 0,
      forwardZ: -1,
      rightX: 1,
      rightY: 0,
      rightZ: 0,
      yawRad: 0,
      pitchRad: 0,
      bankRad: 0,
      curvature: 0,
      halfWidth: 16,
      skirtWidth: 12,
      dividerHalfWidth: 0,
    };
    for (let tick = 0; tick < 2400 && sim.getState().deliveredTotal === 0; tick++) {
      const state = sim.getState();
      const skier = state.currSkier;
      const seg =
        state.trailWindow.curr.id === state.surfaceSample.segmentId
          ? state.trailWindow.curr
          : state.trailWindow.nextLeft && state.trailWindow.nextLeft.id === state.surfaceSample.segmentId
            ? state.trailWindow.nextLeft
            : state.trailWindow.curr;
      const lookS = Math.min(seg.length, Math.max(0, state.surfaceSample.s + 14));
      seg.sampleSpineFrame(lookS, lookFrame);
      const safeX = seg.sampleSafeX(lookS);
      let targetX = lookFrame.posX + safeX * lookFrame.rightX;
      let targetZ = lookFrame.posZ + safeX * lookFrame.rightZ;

      if (state.carriedCount === 0) {
        const presents = state.entities.presents;
        const fwdX = -Math.sin(skier.headingRad);
        const fwdZ = -Math.cos(skier.headingRad);
        let bestDistSq = 35 * 35;
        for (let i = 0; i < presents.count; i++) {
          if (presents.collected[i] !== 0) continue;
          const px = presents.posX[i]!;
          const pz = presents.posZ[i]!;
          const dx = px - skier.posX;
          const dz = pz - skier.posZ;
          if (dx * fwdX + dz * fwdZ <= 1) continue;
          const dSq = dx * dx + dz * dz;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            targetX = px;
            targetZ = pz;
          }
        }
      } else {
        const zones = state.entities.deliveryZones;
        const fwdX = -Math.sin(skier.headingRad);
        const fwdZ = -Math.cos(skier.headingRad);
        let bestDistSq = 55 * 55;
        for (let i = 0; i < zones.count; i++) {
          if (zones.active[i] === 0) continue;
          const zx = zones.posX[i]!;
          const zz = zones.posZ[i]!;
          const dx = zx - skier.posX;
          const dz = zz - skier.posZ;
          if (dx * fwdX + dz * fwdZ <= -4) continue;
          const dSq = dx * dx + dz * dz;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            targetX = zx;
            targetZ = zz;
          }
        }
      }

      intent.steer = steerToward(skier.posX, skier.posZ, skier.headingRad, targetX, targetZ);
      sim.step(FIXED_DT, intent);
    }

    expect(sim.getState().deliveredTotal).toBeGreaterThan(0);
    expect(lastDeliveryBonusSec).toBe(0);
    expect(sim.getState().timeRemainingSec).toBeCloseTo(frozenTimeSec, 5);
    expect(sim.getState().sunsetProgress).toBeCloseTo(frozenSunset, 5);
    expect(sim.getState().clockDrainRate).toBe(0);

    // Scrubbing back to 0 snaps cleanly to bright morning, and scrubbing to 1 holds at dusk without game over
    sim.setClockElapsedRatio(0);
    expect(sim.getState().timeRemainingSec).toBeCloseTo(sim.getState().maxTimeSec, 5);
    expect(sim.getState().sunsetProgress).toBe(0);

    sim.setClockElapsedRatio(1);
    expect(sim.getState().timeRemainingSec).toBe(0);
    expect(sim.getState().sunsetProgress).toBe(1);
    for (let i = 0; i < 10; i++) {
      sim.step(FIXED_DT, intent);
    }
    expect(sim.getState().gameOver).toBe(false);

    // Turning Auto Timer back On restores drain and ends the run when clock is at 0
    sim.setAutoTimerEnabled(true);
    expect(sim.getAutoTimerEnabled()).toBe(true);
    expect(sim.getState().clockDrainRate).toBeGreaterThan(0);
    sim.step(FIXED_DT, intent);
    expect(sim.getState().gameOver).toBe(true);

    sim.dispose();
  });

  it('acts as single source of truth for campaign level, fork mode, start stage, auto-timer, and debugDraw across transitions', () => {
    const sim = new SkiSimulation({
      seed: 1337,
      gameMode: 'campaign',
      campaignLevel: 1,
    });

    expect(sim.getCurrentCampaignLevel()).toBe(1);
    expect(sim.getAutoTimerEnabled()).toBe(true);
    expect(sim.getState().debugDraw.enabled).toBe(false);
    expect(sim.getForkMode()).toBe('normal');

    sim.setDebugDrawEnabled(true);
    sim.setAutoTimerEnabled(false);

    sim.startCampaignLevel(4, 'qa');
    expect(sim.getCurrentCampaignLevel()).toBe(4);
    expect(sim.getAutoTimerEnabled()).toBe(false);
    expect(sim.getState().debugDraw.enabled).toBe(true);

    sim.retryCurrentLevel();
    expect(sim.getCurrentCampaignLevel()).toBe(4);
    expect(sim.getAutoTimerEnabled()).toBe(false);
    expect(sim.getState().debugDraw.enabled).toBe(true);

    expect(sim.jumpToGoalStageForQA()).toBe(true);
    expect(sim.getCurrentCampaignLevel()).toBe(4);
    expect(sim.getAutoTimerEnabled()).toBe(false);
    expect(sim.getState().debugDraw.enabled).toBe(true);

    sim.startEndlessMode(2000);
    expect(sim.getState().gameMode).toBe('endless');
    expect(sim.getCurrentCampaignLevel()).toBe(4);
    expect(sim.getAutoTimerEnabled()).toBe(false);
    expect(sim.getState().debugDraw.enabled).toBe(true);

    sim.reset(2001, undefined, {
      startStageId: 'icy-black',
      gameMode: 'endless',
      forkMode: 'lock',
      progressiveDifficulty: false,
    });
    expect(sim.getStartStageId()).toBe('icy-black');
    expect(sim.getForkMode()).toBe('lock');
    expect(sim.getAutoTimerEnabled()).toBe(false);
    expect(sim.getState().debugDraw.enabled).toBe(true);

    sim.reset(2002, undefined, {
      gameMode: 'campaign',
      campaignLevel: 1,
      forkMode: 'normal',
    });
    expect(sim.getCurrentCampaignLevel()).toBe(1);
    expect(sim.getForkMode()).toBe('normal');
    expect(sim.getAutoTimerEnabled()).toBe(false);
    expect(sim.getState().debugDraw.enabled).toBe(true);

    sim.dispose();
  });

  it('supports starting a campaign level directly on a specific stage with or without the entry segment', () => {
    const sim = new SkiSimulation({
      seed: 1337,
      gameMode: 'campaign',
      campaignLevel: 1,
    });

    sim.startCampaignLevel(6, 'qa', undefined, {
      startStageId: 'gorge-crevasse',
      startWithLevelEntry: false,
    });
    const st = sim.getState();
    expect(st.campaign.active).toBe(true);
    expect(st.campaign.levelNumber).toBe(6);
    expect(st.trailWindow.curr.isLevelEntry).toBe(false);
    expect(st.trailWindow.curr.stageId).toBe('gorge-crevasse');
    expect(st.trailWindow.curr.crevasseCutout).toBeDefined();
    expect(st.activeStageId).toBe('gorge-crevasse');

    sim.reset(2005, undefined, {
      gameMode: 'campaign',
      campaignLevel: 6,
      startStageId: 'gorge-crevasse',
      startWithLevelEntry: false,
      forkMode: 'lock',
    });
    const locked = sim.getState();
    expect(locked.campaign.active).toBe(true);
    expect(locked.campaign.levelNumber).toBe(6);
    expect(locked.trailWindow.curr.isLevelEntry).toBe(false);
    expect(locked.trailWindow.curr.stageId).toBe('gorge-crevasse');
    expect(locked.trailWindow.curr.crevasseCutout).toBeDefined();
    expect(locked.trailWindow.nextLeft?.stageId).toBe('gorge-crevasse');
    expect(locked.trailWindow.nextLeft?.crevasseCutout).toBeDefined();
    expect(locked.trailWindow.nextRight?.stageId).toBe('gorge-crevasse');
    expect(locked.trailWindow.nextRight?.crevasseCutout).toBeDefined();

    sim.dispose();
  });
});
