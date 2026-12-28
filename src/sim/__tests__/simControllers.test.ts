import { describe, expect, it, vi } from 'vitest';
import {
  CAMPAIGN_LEVEL_COUNT,
  ENDLESS_DAY_NIGHT_CYCLE_SEC,
  LEVEL_TRANSITION_TUNING,
} from '../../content/campaignLevels';
import { SUNSET_CLOCK_TUNING } from '../../content/gameplayTuning';
import { EventBus } from '../../core/eventBus';
import { CampaignController } from '../campaignController';
import type { SimEventMap } from '../contracts';
import {
  DaylightClockController,
  type DaylightClockState,
} from '../daylightClockController';
import { LevelTransitionController } from '../levelTransitionController';

function makeClockState(overrides: Partial<DaylightClockState> = {}): DaylightClockState {
  return {
    gameMode: 'campaign',
    elapsedSec: 0,
    distanceM: 0,
    gameOver: false,
    clockEnabled: true,
    timeRemainingSec: 60,
    maxTimeSec: 90,
    clockDrainRate: 1,
    sunsetProgress: 0,
    ...overrides,
  };
}

describe('DaylightClockController', () => {
  it('handles campaign drain, goal/autoTimer freezes, ratio scrubbing, dawn sweep, and timeout signal', () => {
    const campaign = new CampaignController();
    campaign.startLevel(42, 1, 'start');
    const clock = new DaylightClockController({
      autoTimerEnabled: true,
      initialClockSec: 75,
      maxClockSec: 90,
      sunsetClockTuning: SUNSET_CLOCK_TUNING,
    });
    const st = makeClockState();
    clock.resetForWorld(st, 'campaign', 60, 60, false);

    // Linear countdown in campaign mode
    expect(clock.stepClock(2.5, st, campaign, false, 'none', false, false)).toBe('ok');
    expect(st.clockDrainRate).toBe(1.0);
    expect(st.timeRemainingSec).toBeCloseTo(57.5, 4);
    expect(st.sunsetProgress).toBeGreaterThan(0);

    // Goal-stage freeze halts drain
    expect(clock.stepClock(5.0, st, campaign, true, 'none', false, false)).toBe('ok');
    expect(st.clockDrainRate).toBe(0);
    expect(st.timeRemainingSec).toBeCloseTo(57.5, 4);

    // autoTimerEnabled=false freezes clock drain rate and time
    clock.setAutoTimerEnabled(false, st, false);
    expect(st.clockDrainRate).toBe(0);
    expect(clock.stepClock(5.0, st, campaign, false, 'none', false, false)).toBe('ok');
    expect(st.timeRemainingSec).toBeCloseTo(57.5, 4);
    clock.setAutoTimerEnabled(true, st, false);
    expect(st.clockDrainRate).toBe(1.0);

    // Dawn sweep sweeps smoothly during clock grace without draining time
    clock.beginDawnSweep(0.85);
    st.sunsetProgress = 0.85;
    const graceActive = clock.advanceDawnSweepTimer(LEVEL_TRANSITION_TUNING.dawnSweepClockGraceSec * 0.5);
    expect(graceActive).toBe(true);
    expect(clock.stepClock(0.1, st, campaign, false, 'none', false, graceActive)).toBe('ok');
    expect(st.clockDrainRate).toBe(0);
    expect(st.timeRemainingSec).toBeCloseTo(57.5, 4);
    expect(st.sunsetProgress).toBeLessThan(0.85);

    // setClockElapsedRatio snaps time and sunsetProgress and cancels dawn sweep
    clock.setClockElapsedRatio(0.95, st, campaign);
    expect(st.timeRemainingSec).toBeCloseTo(3.0, 4);
    expect(st.sunsetProgress).toBeCloseTo(0.95, 4);

    // Reaching 0 with no active transition emits 'campaign_timeout'
    expect(clock.stepClock(4.0, st, campaign, false, 'none', false, false)).toBe('campaign_timeout');
    expect(st.timeRemainingSec).toBe(0);
    expect(st.gameOver).toBe(false);

    // Hold and awaiting_push_off freeze campaign drain; dismissing resumes drain and allows timeout
    clock.setClockElapsedRatio(0.95, st, campaign);
    const heldTime = st.timeRemainingSec;
    expect(clock.stepClock(1.0, st, campaign, false, 'hold', false, false)).toBe('ok');
    expect(st.clockDrainRate).toBe(0);
    expect(st.timeRemainingSec).toBeCloseTo(heldTime, 4);

    expect(clock.stepClock(1.0, st, campaign, false, 'awaiting_push_off', false, false)).toBe('ok');
    expect(st.clockDrainRate).toBe(0);
    expect(st.timeRemainingSec).toBeCloseTo(heldTime, 4);

    expect(clock.stepClock(1.0, st, campaign, false, 'dismissing', false, false)).toBe('ok');
    expect(st.clockDrainRate).toBe(1.0);
    expect(st.timeRemainingSec).toBeCloseTo(heldTime - 1.0, 4);

    expect(clock.stepClock(3.0, st, campaign, false, 'dismissing', false, false)).toBe('campaign_timeout');
  });

  it('accelerates sunset clock, caps delivery time bonuses, and triggers sunset_game_over at 0', () => {
    const campaign = new CampaignController();
    const clock = new DaylightClockController({
      autoTimerEnabled: true,
      initialClockSec: 30,
      maxClockSec: 45,
      sunsetClockTuning: SUNSET_CLOCK_TUNING,
    });
    const st = makeClockState({ gameMode: 'sunset' });
    clock.resetForWorld(st, 'sunset', 45, 30, false);

    // At 120s elapsed, drain rate is 2.0x
    st.elapsedSec = 120;
    expect(clock.stepClock(1.0, st, campaign, false, 'none', false, false)).toBe('ok');
    expect(st.clockDrainRate).toBeCloseTo(2.0, 4);
    expect(st.timeRemainingSec).toBeCloseTo(28.0, 4);

    // Delivery time bonus respects maxTimeSec cap
    const bonus = clock.applyDeliveryTimeBonus(st, 20, 2, 1);
    expect(bonus).toBe(22);
    expect(st.timeRemainingSec).toBe(45);

    // Exhaustion sets gameOver and returns 'sunset_game_over'
    st.timeRemainingSec = 0.5;
    expect(clock.stepClock(1.0, st, campaign, false, 'none', false, false)).toBe('sunset_game_over');
    expect(st.timeRemainingSec).toBe(0);
    expect(st.gameOver).toBe(true);
  });

  it('cycles endless daylight continuously when autoTimerEnabled is true and freezes when false', () => {
    const campaign = new CampaignController();
    const clock = new DaylightClockController({
      autoTimerEnabled: true,
      initialClockSec: 75,
      maxClockSec: 90,
      sunsetClockTuning: SUNSET_CLOCK_TUNING,
    });
    const st = makeClockState({ gameMode: 'endless' });
    clock.resetForWorld(st, 'endless', 90, 0, false);

    expect(st.clockEnabled).toBe(false);
    expect(clock.stepClock(ENDLESS_DAY_NIGHT_CYCLE_SEC * 0.5, st, campaign, false, 'none', false, false)).toBe('ok');
    const midSunset = st.sunsetProgress;
    expect(midSunset).toBeGreaterThan(0);

    clock.setAutoTimerEnabled(false, st, false);
    expect(clock.stepClock(30, st, campaign, false, 'none', false, false)).toBe('ok');
    expect(st.sunsetProgress).toBe(midSunset);
  });
});

describe('LevelTransitionController', () => {
  it('runs full whiteout-and-angels timeout lifecycle: closing -> world swap -> hold -> opening -> awaiting_push_off -> dismissing -> clear with non-blocking angel departure', () => {
    const campaign = new CampaignController();
    campaign.startLevel(99, 2, 'next', { score: 250, deliveredTotal: 2, goldenPickupsTotal: 0 });
    const bus = new EventBus<SimEventMap>();
    const timedOut: Array<SimEventMap['LEVEL_TIMED_OUT']> = [];
    bus.on('LEVEL_TIMED_OUT', (ev) => timedOut.push(ev));

    const ctrl = new LevelTransitionController();
    ctrl.beginTimeout(campaign, bus);

    expect(timedOut).toHaveLength(1);
    expect(timedOut[0]!.levelNumber).toBe(2);
    expect(timedOut[0]!.attemptNumber).toBe(1);
    expect(timedOut[0]!.revertedScore).toBe(250);
    expect(ctrl.isClosing()).toBe(true);
    expect(ctrl.blocksStartPushOff()).toBe(true);
    expect(ctrl.getTimeoutClosingIntent()?.brake).toBe(true);
    expect(campaign.state.transition.phase).toBe('closing');
    expect(campaign.state.transition.theme).toBe('whiteout_angels');
    expect(campaign.state.transition.stage).toBe('whiteout');
    expect(campaign.state.transition.whiteoutIntensity).toBe(0);
    expect(campaign.state.transition.whiteoutDaylight).toBe(0);
    expect(campaign.state.transition.angelPhase).toBe('none');
    expect(campaign.state.transition.attemptNumber).toBe(2);

    const onSwap = vi.fn();
    expect(ctrl.stepClosing(LEVEL_TRANSITION_TUNING.timeoutClosingSec * 0.5, campaign, onSwap)).toBe(false);
    expect(onSwap).not.toHaveBeenCalled();
    expect(campaign.state.transition.whiteoutIntensity).toBeGreaterThan(0.4);
    expect(campaign.state.transition.whiteoutIntensity).toBeLessThan(0.6);

    expect(ctrl.stepClosing(LEVEL_TRANSITION_TUNING.timeoutClosingSec * 0.6, campaign, onSwap)).toBe(true);
    expect(onSwap).toHaveBeenCalledTimes(1);
    expect(ctrl.isHolding()).toBe(true);
    expect(ctrl.blocksStartPushOff()).toBe(true);
    expect(campaign.state.transition.phase).toBe('hold');
    expect(campaign.state.transition.stage).toBe('angels');
    expect(campaign.state.transition.whiteoutIntensity).toBe(1);
    expect(campaign.state.transition.whiteoutDaylight).toBe(0);
    expect(campaign.state.transition.angelPhase).toBe('descending');
    expect(campaign.state.transition.dropAltitudeM).toBe(LEVEL_TRANSITION_TUNING.angelDropHeightM);

    ctrl.stepHold(LEVEL_TRANSITION_TUNING.timeoutHoldSec + 0.01, campaign);
    expect(ctrl.getPhase()).toBe('opening');
    expect(ctrl.blocksStartPushOff()).toBe(true);
    expect(campaign.state.transition.whiteoutIntensity).toBe(1);
    expect(campaign.state.transition.whiteoutDaylight).toBe(0);

    const frozenMidDawn = ctrl.stepOpening(LEVEL_TRANSITION_TUNING.timeoutOpeningSec * 0.22, campaign);
    expect(frozenMidDawn).toBe(true);
    expect(campaign.state.transition.whiteoutDaylight).toBeGreaterThan(0);
    expect(campaign.state.transition.whiteoutDaylight).toBeLessThan(1);

    const frozenEarly = ctrl.stepOpening(LEVEL_TRANSITION_TUNING.timeoutOpeningSec * 0.18, campaign);
    expect(frozenEarly).toBe(true);
    expect(ctrl.blocksStartPushOff()).toBe(true);
    expect(campaign.state.transition.whiteoutIntensity).toBeGreaterThan(0.65);
    expect(campaign.state.transition.whiteoutIntensity).toBeLessThan(0.85);
    expect(campaign.state.transition.whiteoutDaylight).toBe(1);
    expect(campaign.state.transition.dropAltitudeM).toBeGreaterThan(0);
    expect(campaign.state.transition.dropAltitudeM).toBeLessThan(
      LEVEL_TRANSITION_TUNING.angelDropHeightM,
    );

    const frozenLate = ctrl.stepOpening(LEVEL_TRANSITION_TUNING.timeoutOpeningSec * 0.45, campaign);
    expect(frozenLate).toBe(true);
    expect(ctrl.blocksStartPushOff()).toBe(true);
    expect(campaign.state.transition.whiteoutIntensity).toBeGreaterThan(
      LEVEL_TRANSITION_TUNING.whiteoutTouchdownResidual,
    );
    expect(ctrl.getAngelCameraWeight(campaign)).toBeLessThan(1);

    const frozenAtReady = ctrl.stepOpening(LEVEL_TRANSITION_TUNING.timeoutOpeningSec * 0.2, campaign);
    expect(frozenAtReady).toBe(false);
    expect(ctrl.getPhase()).toBe('awaiting_push_off');
    expect(ctrl.isAwaitingPushOff()).toBe(true);
    expect(ctrl.blocksStartPushOff()).toBe(false);
    expect(campaign.state.transition.active).toBe(true);
    expect(campaign.state.transition.phase).toBe('awaiting_push_off');
    expect(campaign.state.transition.whiteoutIntensity).toBeCloseTo(
      LEVEL_TRANSITION_TUNING.whiteoutTouchdownResidual,
      4,
    );
    expect(campaign.state.transition.angelPhase).toBe('departing');
    expect(campaign.state.transition.dropAltitudeM).toBe(0);

    expect(ctrl.beginDismissIfAwaiting(campaign)).toBe(true);
    expect(ctrl.getPhase()).toBe('dismissing');
    expect(campaign.state.transition.active).toBe(true);
    expect(campaign.state.transition.phase).toBe('dismissing');
    expect(ctrl.beginDismissIfAwaiting(campaign)).toBe(false);

    ctrl.stepDismissing(LEVEL_TRANSITION_TUNING.timeoutDismissSec * 0.5, campaign);
    expect(ctrl.getPhase()).toBe('dismissing');
    expect(campaign.state.transition.phaseProgress).toBeCloseTo(0.5, 4);

    // Card dismisses cleanly while angels continue non-blocking departure and storm lingers
    ctrl.stepDismissing(LEVEL_TRANSITION_TUNING.timeoutDismissSec * 0.6, campaign);
    expect(ctrl.getPhase()).toBe('none');
    expect(campaign.state.transition.active).toBe(false);
    expect(campaign.state.transition.angelPhase).toBe('departing');
    expect(campaign.state.transition.whiteoutIntensity).toBeCloseTo(
      LEVEL_TRANSITION_TUNING.whiteoutTouchdownResidual,
      4,
    );

    ctrl.stepAngelDepart(LEVEL_TRANSITION_TUNING.angelDepartSec * 0.5, campaign);
    expect(campaign.state.transition.angelPhase).toBe('departing');
    expect(campaign.state.transition.angelProgress).toBeCloseTo(0.5, 4);
    expect(campaign.state.transition.whiteoutIntensity).toBeGreaterThan(0);

    // Right as angels finish flying away, a light tail of snow is almost cleared
    ctrl.stepAngelDepart(LEVEL_TRANSITION_TUNING.angelDepartSec * 0.55, campaign);
    expect(campaign.state.transition.angelPhase).toBe('none');
    expect(campaign.state.transition.angelProgress).toBe(0);
    expect(campaign.state.transition.whiteoutIntensity).toBeGreaterThan(0);
    expect(campaign.state.transition.whiteoutIntensity).toBeLessThan(0.1);

    // Shortly after angels fly away, the snowstorm finishes clearing and transition metadata resets cleanly
    ctrl.stepAngelDepart(LEVEL_TRANSITION_TUNING.whiteoutClearAfterDepartSec + 0.05, campaign);
    expect(campaign.state.transition.whiteoutIntensity).toBe(0);
    expect(campaign.state.transition.whiteoutDaylight).toBe(0);
    expect(campaign.state.transition.stage).toBe('whiteout');
    expect(campaign.state.transition.angelPhase).toBe('none');

    // Starting a chapter banner mid-departure clears any lingering angel/whiteout state
    ctrl.beginTimeout(campaign, bus);
    ctrl.stepClosing(LEVEL_TRANSITION_TUNING.timeoutClosingSec + 0.01, campaign, onSwap);
    ctrl.stepHold(LEVEL_TRANSITION_TUNING.timeoutHoldSec + 0.01, campaign);
    ctrl.stepOpening(LEVEL_TRANSITION_TUNING.timeoutOpeningSec + 0.01, campaign);
    expect(campaign.state.transition.angelPhase).toBe('departing');
    ctrl.beginChapterBanner(campaign, 'next');
    expect(campaign.state.transition.angelPhase).toBe('none');
    expect(campaign.state.transition.whiteoutIntensity).toBe(0);
    expect(campaign.state.transition.whiteoutDaylight).toBe(0);
  });

  it('runs whiteout-and-angels replay lifecycle for crevasse wipeouts with LEVEL_CREVASSE_FALL', () => {
    const campaign = new CampaignController();
    campaign.startLevel(99, 5, 'next', { score: 400, deliveredTotal: 3, goldenPickupsTotal: 1 });
    const bus = new EventBus<SimEventMap>();
    const crevasseEvents: Array<SimEventMap['LEVEL_CREVASSE_FALL']> = [];
    const timedOutEvents: Array<SimEventMap['LEVEL_TIMED_OUT']> = [];
    bus.on('LEVEL_CREVASSE_FALL', (ev) => crevasseEvents.push(ev));
    bus.on('LEVEL_TIMED_OUT', (ev) => timedOutEvents.push(ev));

    const ctrl = new LevelTransitionController();
    ctrl.beginCrevasseReplay(campaign, bus);

    expect(crevasseEvents).toHaveLength(1);
    expect(timedOutEvents).toHaveLength(0);
    expect(crevasseEvents[0]).toEqual({
      levelNumber: 5,
      attemptNumber: 1,
      revertedScore: 400,
    });
    expect(ctrl.getKind()).toBe('crevasse');
    expect(ctrl.isClosing()).toBe(true);
    expect(ctrl.blocksStartPushOff()).toBe(true);
    expect(ctrl.getTimeoutClosingIntent()?.brake).toBe(true);
    expect(campaign.state.transition.kind).toBe('crevasse');
    expect(campaign.state.transition.theme).toBe('whiteout_angels');
    expect(campaign.state.transition.attemptNumber).toBe(2);

    const onSwap = vi.fn();
    expect(ctrl.stepClosing(LEVEL_TRANSITION_TUNING.timeoutClosingSec + 0.01, campaign, onSwap)).toBe(true);
    expect(onSwap).toHaveBeenCalledTimes(1);
    expect(ctrl.getPhase()).toBe('hold');
    expect(campaign.state.transition.angelPhase).toBe('descending');

    ctrl.stepHold(LEVEL_TRANSITION_TUNING.timeoutHoldSec + 0.01, campaign);
    expect(ctrl.getPhase()).toBe('opening');
    ctrl.stepOpening(LEVEL_TRANSITION_TUNING.timeoutOpeningSec + 0.01, campaign);
    expect(ctrl.getPhase()).toBe('awaiting_push_off');
    expect(ctrl.blocksStartPushOff()).toBe(false);
    expect(ctrl.beginDismissIfAwaiting(campaign)).toBe(true);
    ctrl.stepDismissing(LEVEL_TRANSITION_TUNING.timeoutDismissSec + 0.01, campaign);
    expect(ctrl.getPhase()).toBe('none');
  });

  it('deduplicates seamless goal gates and emits GOAL_GATE_ENTERED for next, replay, restart, and finale endless', () => {
    const campaign = new CampaignController();
    const bus = new EventBus<SimEventMap>();
    const gateEvents: Array<SimEventMap['GOAL_GATE_ENTERED']> = [];
    bus.on('GOAL_GATE_ENTERED', (ev) => gateEvents.push({ ...ev }));

    const ctrl = new LevelTransitionController();
    campaign.startLevel(123, 1, 'start');
    expect(ctrl.canCommitGoalSegment(10)).toBe(true);
    expect(ctrl.canCommitGoalSegment(-1)).toBe(false);

    const adv = ctrl.resolveSeamlessGoalGate(10, 'next', campaign, bus, {
      score: 400,
      deliveredTotal: 4,
      goldenPickupsTotal: 1,
    });
    expect(ctrl.canCommitGoalSegment(10)).toBe(false);
    expect(adv.kind).toBe('advance');
    ctrl.beginArrivalBanner('next', adv, campaign);
    expect(ctrl.getPhase()).toBe('opening');
    expect(campaign.state.transition.theme).toBe('dawn_banner');
    expect(campaign.state.transition.stage).toBe('banner');

    ctrl.resetGoalSegmentLatch();
    expect(ctrl.canCommitGoalSegment(10)).toBe(true);
    const replay = ctrl.resolveSeamlessGoalGate(10, 'replay', campaign, bus, {
      score: 700,
      deliveredTotal: 7,
      goldenPickupsTotal: 2,
    });
    expect(replay.kind).toBe('replay');
    ctrl.beginArrivalBanner('replay', replay, campaign);
    expect(campaign.state.transition.kind).toBe('replay');

    const restart = ctrl.resolveSeamlessGoalGate(11, 'restart', campaign, bus, {
      score: 700,
      deliveredTotal: 7,
      goldenPickupsTotal: 2,
    });
    expect(restart.kind).toBe('restart');
    ctrl.beginArrivalBanner('restart', restart, campaign);
    expect(campaign.state.transition.levelNumber).toBe(1);

    campaign.startLevel(123, CAMPAIGN_LEVEL_COUNT, 'qa', {
      score: 5000,
      deliveredTotal: 30,
      goldenPickupsTotal: 5,
    });
    const endless = ctrl.resolveSeamlessGoalGate(12, 'next', campaign, bus, {
      score: 5500,
      deliveredTotal: 33,
      goldenPickupsTotal: 6,
    });
    expect(endless.kind).toBe('enter_endless');
    ctrl.beginArrivalBanner('next', endless, campaign);
    expect(campaign.state.transition.kind).toBe('endless');
    expect(gateEvents.map((e) => [e.choice, e.fromLevel, e.toLevel, e.enteredEndless])).toEqual([
      ['next', 1, 2, false],
      ['replay', 2, 2, false],
      ['restart', 2, 1, false],
      ['next', CAMPAIGN_LEVEL_COUNT, null, true],
    ]);
  });
});
