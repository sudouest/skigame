import { describe, expect, it } from 'vitest';
import {
  CAMPAIGN_LEVEL_COUNT,
  CHAPTER_START_GATE_S,
  ENDLESS_DAY_NIGHT_CYCLE_SEC,
  GOAL_CHOICE_GATE_HALF_WIDTH_M,
  GOAL_CHOICE_GATE_S,
  GOAL_STAGE_HALF_WIDTH_M,
  GOAL_STAGE_LENGTH_M,
  GOAL_STOP_TARGET_S,
  LEVEL_ENTRY_LENGTH_M,
  LEVEL_TRANSITION_TUNING,
  PUSH_OFF_TUNING,
  computeEndlessDayNightProgress,
  getCampaignLevelDef,
  getChapterSignId,
  resolveCampaignClockLimitSec,
  resolveGoalChoiceSignId,
} from '../../content/campaignLevels';
import { GOLDEN_GLOW_TUNING } from '../../content/gameplayTuning';
import { getPresentDef } from '../../content/presents';
import { GOAL_STAGE_ID } from '../../content/stages';
import { FIXED_DT } from '../../core/fixedLoop';
import {
  CampaignController,
  deriveCampaignLevelSeed,
} from '../campaignController';
import {
  createMountainSampleOut,
  createMutablePlayerIntent,
  createSpineFrameOut,
  createSpineProjectionOut,
  createTerrainGridSampleOut,
  type SimEventMap,
} from '../contracts';
import { EntityPools } from '../entityPools';
import { LayoutEngine } from '../layoutEngine';
import { MountainField } from '../mountainField';
import { SkiSimulation } from '../skiSimulation';
import { TrailWindow } from '../trailWindow';

function advanceWindowToGoalStage(win: TrailWindow): void {
  const frame = createSpineFrameOut();
  for (let hop = 0; hop < 24 && !win.curr.isGoalStage; hop++) {
    const next = win.nextLeft;
    if (!next) break;
    const advS = Math.max(45, next.length * 0.45);
    next.sampleSpineFrame(advS, frame);
    win.updateProgression(next.id, advS, 40, frame.posX, frame.posZ);
  }
}

describe('Campaign Progression, Lazy Trees, Timer Rollback, Goal Stage & Endless Transition', () => {
  it('manages level progression, level-start snapshots, timeout/replay rollback, and L12 finale unlock in CampaignController', () => {
    const ctrl = new CampaignController();
    const l1 = ctrl.startLevel(1337, 1, 'start');
    expect(ctrl.state.active).toBe(true);
    expect(ctrl.state.levelNumber).toBe(1);
    expect(ctrl.state.band).toBe('badger');
    expect(ctrl.state.treeDepth).toBe(7);
    expect(l1.snapshot.score).toBe(0);

    ctrl.syncTotals(420, 3, 1);
    expect(ctrl.state.levelScore).toBe(420);
    expect(ctrl.state.levelDelivered).toBe(3);
    expect(ctrl.state.levelGoldenPickups).toBe(1);

    // Timeout reverts totals back to snapshot at start of Level 1 and bumps attempt seed
    const timeoutRetry = ctrl.prepareTimeoutRetry();
    expect(timeoutRetry.reason).toBe('timeout');
    expect(timeoutRetry.levelDef.levelNumber).toBe(1);
    expect(timeoutRetry.snapshot.score).toBe(0);
    expect(ctrl.state.attemptNumber).toBe(2);
    expect(timeoutRetry.levelSeed).not.toBe(l1.levelSeed);
    expect(timeoutRetry.levelSeed).toBe(deriveCampaignLevelSeed(1337, 1, 2));

    // Completing Level 1 and choosing Center advances with carried score
    expect(ctrl.latchGoalReached(19.5, 500, 4, 1)).toBe(true);
    expect(ctrl.latchGoalReached(18.0, 500, 4, 1)).toBe(false);
    expect(ctrl.state.goalTimeRemainingSec).toBeCloseTo(19.5, 4);

    const adv = ctrl.resolveGateTransition(0, 500, 4, 1);
    expect(adv.kind).toBe('advance');
    if (adv.kind !== 'advance') throw new Error('expected advance');
    expect(adv.toLevel).toBe(2);
    expect(ctrl.state.levelNumber).toBe(2);
    expect(ctrl.state.levelStartScore).toBe(500);

    // Earn points on L2, then hit Left (Replay) -> reverts score back to L2 start snapshot (500)
    ctrl.syncTotals(880, 7, 2);
    const replay = ctrl.resolveGateTransition(-17, 880, 7, 2);
    expect(replay.kind).toBe('replay');
    expect(replay.snapshot.score).toBe(500);
    expect(replay.snapshot.deliveredTotal).toBe(4);
    expect(ctrl.state.levelScore).toBe(0);
    expect(ctrl.state.attemptNumber).toBe(2);

    // Hit Right (Restart) -> resets to Level 1 with score 0
    const restart = ctrl.resolveGateTransition(17, 900, 8, 2);
    expect(restart.kind).toBe('restart');
    if (restart.kind !== 'restart') throw new Error('expected restart');
    expect(restart.toLevel).toBe(1);
    expect(restart.snapshot.score).toBe(0);
    expect(ctrl.state.levelNumber).toBe(1);

    // Level 12 Finale -> marks campaignCompleted and unlocks Endless Slopes with carried totals
    ctrl.startLevel(1337, CAMPAIGN_LEVEL_COUNT, 'qa', {
      score: 4200,
      deliveredTotal: 25,
      goldenPickupsTotal: 6,
    });
    expect(ctrl.latchGoalReached(11.2, 4650, 28, 7)).toBe(true);
    expect(ctrl.state.campaignCompleted).toBe(true);
    const endless = ctrl.resolveGateTransition(0, 4650, 28, 7);
    expect(endless.kind).toBe('enter_endless');
    expect(endless.snapshot.score).toBe(4650);
    expect(ctrl.state.active).toBe(false);
    expect(ctrl.state.campaignCompleted).toBe(true);
    expect(ctrl.state.endlessUnlockedFromFinale).toBe(true);
  });

  it('lazily generates depth-bounded campaign stage trees terminating in a Goal Stage leaf', () => {
    const frame = createSpineFrameOut();
    const checkedLevels = [1, 5, 12];

    for (const lvlNum of checkedLevels) {
      const ctrl = new CampaignController();
      const started = ctrl.startLevel(9001, lvlNum, 'start');
      const def = started.levelDef;
      const treeCfg = ctrl.buildTreeConfig()!;

      const win = new TrailWindow(started.levelSeed, def.startStageId, undefined, undefined, false, undefined, 'normal', treeCfg);
      expect(win.curr.isLevelEntry).toBe(true);
      expect(win.curr.length).toBe(LEVEL_ENTRY_LENGTH_M);
      expect(win.curr.treeDepth).toBe(0);
      expect(win.curr.isGoalStage).toBe(false);
      expect(win.curr.fork.hasFork).toBe(false);
      expect(win.nextLeft).not.toBeNull();
      expect(win.nextLeft!.isLevelEntry).toBe(false);
      expect(win.nextLeft!.treeDepth).toBe(1);
      expect(win.nextLeft!.fork.hasFork).toBe(true);
      expect(win.nextRight).toBeNull();
      expect(def.allowedStageIds).toContain(win.curr.stageId);

      // Walk quiet entry -> alternating Left / Right forks lazily down to depth == treeDepth
      let depthSteps = 0;
      let preGoalLookahead: ReadonlyArray<{
        readonly id: string;
        readonly badgeStageId?: string;
        readonly worldX: number;
        readonly worldY: number;
        readonly worldZ: number;
      }> = [];
      for (let hop = 0; hop < def.treeDepth + 3 && !win.curr.isGoalStage; hop++) {
        const useRight = hop % 2 === 1 && win.nextRight !== null;
        const nextSeg = useRight ? win.nextRight! : win.nextLeft!;
        expect(nextSeg).toBeDefined();
        if (!nextSeg.isGoalStage) {
          expect(def.allowedStageIds).toContain(nextSeg.stageId);
          expect(nextSeg.treeDepth).toBe(depthSteps + 1);
          expect(nextSeg.fork.hasFork).toBe(nextSeg.treeDepth < def.treeDepth);
        }
        const advS = Math.max(45, nextSeg.length * 0.45);
        nextSeg.sampleSpineFrame(advS, frame);
        win.updateProgression(nextSeg.id, advS, 40, frame.posX, frame.posZ);
        if (!win.curr.isGoalStage) {
          depthSteps++;
          if (win.curr.treeDepth === def.treeDepth) {
            expect(win.curr.fork.hasFork).toBe(false);
            expect(win.nextLeft).not.toBeNull();
            expect(win.nextLeft!.isGoalStage).toBe(true);
            expect(win.nextLeft!.stageId).toBe(GOAL_STAGE_ID);
            expect(win.nextRight).toBeNull();
            expect(win.lookaheadLandmarks).toHaveLength(3);
            if (lvlNum === 5) {
              const beforeRebase = win.lookaheadLandmarks.map((lm) => ({
                worldX: lm.worldX,
                worldY: lm.worldY,
                worldZ: lm.worldZ,
              }));
              win.rebaseOrigin(128, -24, -128);
              for (let i = 0; i < win.lookaheadLandmarks.length; i++) {
                expect(win.lookaheadLandmarks[i]!.worldX).toBe(beforeRebase[i]!.worldX - 128);
                expect(win.lookaheadLandmarks[i]!.worldY).toBe(beforeRebase[i]!.worldY + 24);
                expect(win.lookaheadLandmarks[i]!.worldZ).toBe(beforeRebase[i]!.worldZ + 128);
              }
            }
            preGoalLookahead = win.lookaheadLandmarks.map((lm) => ({
              id: lm.id,
              badgeStageId: lm.badgeStageId,
              worldX: lm.worldX,
              worldY: lm.worldY,
              worldZ: lm.worldZ,
            }));
            const expectedBadges = [
              resolveGoalChoiceSignId('replay'),
              resolveGoalChoiceSignId('next', lvlNum === CAMPAIGN_LEVEL_COUNT),
              resolveGoalChoiceSignId('restart'),
            ];
            expect(preGoalLookahead.map((lm) => lm.badgeStageId)).toEqual(expectedBadges);
          }
        }
      }

      expect(win.curr.isGoalStage).toBe(true);
      expect(win.curr.stageId).toBe(GOAL_STAGE_ID);
      expect(win.curr.length).toBe(GOAL_STAGE_LENGTH_M);
      expect(win.curr.fork.hasFork).toBe(false);
      expect(win.lookaheadLandmarks).toHaveLength(0);
      expect(win.nextLeft?.isLevelEntry).toBe(true);
      expect(win.nextLeft?.goalBranchChoice).toBe('replay');
      expect(win.nextCenter?.isLevelEntry).toBe(true);
      expect(win.nextCenter?.goalBranchChoice).toBe('next');
      expect(win.nextRight?.isLevelEntry).toBe(true);
      expect(win.nextRight?.goalBranchChoice).toBe('restart');
      if (lvlNum === CAMPAIGN_LEVEL_COUNT) {
        expect(win.nextCenter!.branchCampaignTree).toBeNull();
        expect(win.nextCenter!.branchProgressiveDifficulty).toBe(true);
      } else {
        expect(win.nextCenter!.branchCampaignTree?.levelNumber).toBe(lvlNum + 1);
      }
      expect(win.curr.isFinaleGoalStage).toBe(lvlNum === CAMPAIGN_LEVEL_COUNT);
      expect(win.curr.landmarks).toHaveLength(1);
      expect(win.curr.landmarks[0]!.badgeStageId).toBe('goal:finish');

      const goalEnd = win.curr.getEndPose();
      const endRightX = Math.cos(goalEnd.yawRad);
      const endRightZ = -Math.sin(goalEnd.yawRad);
      const exitChecks = [
        { seg: win.nextLeft!, signId: 'goal:replay', offset: -18.5 },
        { seg: win.nextCenter!, signId: lvlNum === 12 ? 'goal:endless' : 'goal:next', offset: 0 },
        { seg: win.nextRight!, signId: 'goal:restart', offset: 18.5 },
      ];
      for (let i = 0; i < exitChecks.length; i++) {
        const check = exitChecks[i]!;
        expect(check.seg.landmarks).toHaveLength(1);
        const gate = check.seg.landmarks[0]!;
        expect(gate.kind).toBe('forkArch');
        expect(gate.s).toBe(0);
        expect(gate.x).toBe(0);
        expect(gate.badgeStageId).toBe(check.signId);
        expect(gate.gateHalfWidth).toBe(GOAL_CHOICE_GATE_HALF_WIDTH_M);
        expect(gate.worldX).toBeCloseTo(goalEnd.posX + check.offset * endRightX, 4);
        expect(gate.worldZ).toBeCloseTo(goalEnd.posZ + check.offset * endRightZ, 4);
        const pre = preGoalLookahead[i]!;
        expect(gate.id).toBe(pre.id);
        if (lvlNum === 5) {
          expect(gate.worldX).toBe(pre.worldX);
          expect(gate.worldY).toBe(pre.worldY);
          expect(gate.worldZ).toBe(pre.worldZ);
        } else {
          expect(gate.worldX).toBeCloseTo(pre.worldX, 5);
          expect(gate.worldY).toBeCloseTo(pre.worldY, 5);
          expect(gate.worldZ).toBeCloseTo(pre.worldZ, 5);
        }
      }
    }
  });

  it('maintains MountainField sampleColumnGrid 1D strip fast-path parity across the +/-30m Goal Stage widening ramp', () => {
    const ctrl = new CampaignController();
    const started = ctrl.startLevel(4242, 1, 'start');
    const win = new TrailWindow(
      started.levelSeed,
      started.levelDef.startStageId,
      undefined,
      undefined,
      false,
      undefined,
      'normal',
      ctrl.buildTreeConfig(),
    );
    advanceWindowToGoalStage(win);
    expect(win.curr.isGoalStage).toBe(true);
    expect(win.curr.spine.maxHalfWidth).toBeGreaterThanOrEqual(GOAL_STAGE_HALF_WIDTH_M - 0.1);

    const field = new MountainField(win);
    const frame = createSpineFrameOut();
    const ptOut = createMountainSampleOut();
    const stripOut = createTerrainGridSampleOut(256, 1);

    for (const sSample of [28, 120]) {
      win.curr.sampleSpineFrame(sSample, frame);
      const stepM = 0.5;
      const cols = 256;
      const originAbsX = Math.round(frame.posX - (cols * stepM) * 0.5);
      const originAbsZ = Math.round(frame.posZ);

      field.sampleColumnGrid(originAbsX, originAbsZ, cols, 1, stepM, 0, stripOut, true);

      let maxErr = 0;
      let pisteMatches = 0;
      for (let c = 0; c < cols; c++) {
        const wx = originAbsX + c * stepM;
        const wz = originAbsZ;
        field.evaluate(wx, wz, ptOut);
        const err = Math.abs(stripOut.heights[c]! - ptOut.heightY);
        if (err > maxErr) maxErr = err;
        if (ptOut.pisteWeight >= 0.99 && stripOut.pisteWeight[c]! >= 0.99) {
          pisteMatches++;
        }
      }
      expect(maxErr).toBeLessThan(0.05);
      expect(pisteMatches).toBeGreaterThan(Math.floor((GOAL_STAGE_HALF_WIDTH_M * 1.4) / stepM));
    }
  });

  it('tracks daylight-to-night countdown linearly, extends on deliveries, and resets current level on timeout with reverted score', () => {
    const sim = new SkiSimulation({
      seed: 2026,
      gameMode: 'campaign',
      campaignLevel: 2,
    });
    try {
      const intent = createMutablePlayerIntent();
      const st = sim.getState();

      const timeOutEvents: Array<SimEventMap['LEVEL_TIMED_OUT']> = [];
      const levelStartEvents: Array<SimEventMap['LEVEL_STARTED']> = [];
      sim.eventBus.on('LEVEL_TIMED_OUT', (ev) => timeOutEvents.push(ev));
      sim.eventBus.on('LEVEL_STARTED', (ev) => levelStartEvents.push(ev));

      expect(st.gameMode).toBe('campaign');
      expect(st.clockEnabled).toBe(true);
      expect(st.sunsetProgress).toBe(0);
      expect(st.pushOff?.ready).toBe(true);
      expect(st.clockDrainRate).toBe(0);
      const level2Def = getCampaignLevelDef(2)!;
      const level2ClockLimitSec = resolveCampaignClockLimitSec(level2Def, st.pacingMode);
      expect(st.timeRemainingSec).toBe(level2ClockLimitSec);

      // Push off explicitly before countdown runs
      sim.savePreviousPoses();
      sim.step(FIXED_DT, { ...intent, pushOff: true });
      expect(st.pushOff?.ready).toBe(false);
      expect(st.clockDrainRate).toBe(1.0);

      // Carry 300 baseline points into Level 2
      sim.startCampaignLevel(2, 'next', {
        score: 300,
        deliveredTotal: 2,
        goldenPickupsTotal: 0,
      });
      levelStartEvents.length = 0;
      sim.savePreviousPoses();
      sim.step(FIXED_DT, { ...intent, pushOff: true });

      const genBeforeTimeout = st.worldGeneration;
      const seedBeforeTimeout = st.trailWindow.curr.seed;

      // Scrub close to sunset and earn temporary level score before night falls
      sim.setClockElapsedRatio(0.99);
      (st as { score: number }).score = 480;
      (st as { deliveredTotal: number }).deliveredTotal = 3;
      expect(st.sunsetProgress).toBeCloseTo(0.99, 2);

      // Step past timeRemainingSec -> enters whiteout-and-angels closing transition before resetting Level 2
      for (let i = 0; i < 120 && timeOutEvents.length === 0; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }

      expect(timeOutEvents).toHaveLength(1);
      expect(timeOutEvents[0]!.levelNumber).toBe(2);
      expect(timeOutEvents[0]!.revertedScore).toBe(300);
      expect(st.campaign.transition.active).toBe(true);
      expect(st.campaign.transition.phase).toBe('closing');
      expect(st.campaign.transition.theme).toBe('whiteout_angels');
      expect(st.campaign.transition.stage).toBe('whiteout');
      expect(st.campaign.transition.kind).toBe('timeout');
      expect(st.worldGeneration).toBe(genBeforeTimeout);
      expect(levelStartEvents).toHaveLength(0);

      const totalRevealSec =
        LEVEL_TRANSITION_TUNING.timeoutClosingSec +
        LEVEL_TRANSITION_TUNING.timeoutHoldSec +
        LEVEL_TRANSITION_TUNING.timeoutOpeningSec;
      expect(totalRevealSec).toBeGreaterThanOrEqual(3.5);
      expect(totalRevealSec).toBeLessThanOrEqual(5.0);

      // Step through closing until whiteout hold swaps cleanly into fresh Level 2 attempt suspended aloft
      for (let i = 0; i < 240 && st.worldGeneration === genBeforeTimeout; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }

      expect(st.worldGeneration).toBe(genBeforeTimeout + 1);
      expect(st.campaign.transition.active).toBe(true);
      expect(st.campaign.transition.phase).toBe('hold');
      expect(st.campaign.transition.stage).toBe('angels');
      expect(st.campaign.transition.whiteoutIntensity).toBe(1);
      expect(st.campaign.transition.whiteoutDaylight).toBe(0);
      expect(st.campaign.transition.angelPhase).toBe('descending');
      expect(st.campaign.transition.attemptNumber).toBe(2);
      expect(st.currSkier.grounded).toBe(false);
      expect(st.currSkier.posY).toBeCloseTo(
        st.surfaceSample.groundY + LEVEL_TRANSITION_TUNING.angelDropHeightM,
        2,
      );
      expect(st.pushOff?.ready).toBe(false);
      expect(levelStartEvents).toHaveLength(1);
      expect(levelStartEvents[0]!.reason).toBe('timeout');
      expect(levelStartEvents[0]!.attemptNumber).toBe(2);

      expect(st.gameOver).toBe(false);
      expect(st.campaign.levelNumber).toBe(2);
      expect(st.campaign.attemptNumber).toBe(2);
      expect(st.score).toBe(300);
      expect(st.deliveredTotal).toBe(2);
      expect(st.timeRemainingSec).toBe(level2ClockLimitSec);
      expect(st.sunsetProgress).toBe(0);
      expect(st.trailWindow.curr.seed).not.toBe(seedBeforeTimeout);
      const holdCamY = st.currCamera.posY;

      // Hold & full opening keep skier aloft -> lowered smoothly, pushOff hidden, and clock frozen
      for (let i = 0; i < 240 && st.campaign.transition.phase === 'hold'; i++) {
        expect(st.pushOff?.ready).toBe(false);
        expect(st.timeRemainingSec).toBe(level2ClockLimitSec);
        expect(st.clockDrainRate).toBe(0);
        expect(st.currSkier.posY).toBeGreaterThan(st.surfaceSample.groundY + 1);
        sim.savePreviousPoses();
        sim.step(FIXED_DT, { ...intent, pushOff: true });
      }
      expect(st.campaign.transition.phase).toBe('opening');
      expect(st.timeRemainingSec).toBe(level2ClockLimitSec);

      let prevAltitude = st.currSkier.posY - st.surfaceSample.groundY;
      for (let i = 0; i < 240 && st.campaign.transition.phase === 'opening'; i++) {
        expect(st.pushOff?.ready).toBe(false);
        expect(st.currSkier.speed).toBe(0);
        expect(st.timeRemainingSec).toBe(level2ClockLimitSec);
        expect(st.clockDrainRate).toBe(0);
        sim.savePreviousPoses();
        sim.step(FIXED_DT, { ...intent, pushOff: true });
        if (st.campaign.transition.phase === 'opening') {
          const curAlt = st.currSkier.posY - st.surfaceSample.groundY;
          expect(curAlt).toBeLessThanOrEqual(prevAltitude + 1e-4);
          prevAltitude = curAlt;
        }
      }
      expect(st.campaign.transition.active).toBe(true);
      expect(st.campaign.transition.phase).toBe('awaiting_push_off');
      expect(st.campaign.transition.whiteoutIntensity).toBeCloseTo(
        LEVEL_TRANSITION_TUNING.whiteoutTouchdownResidual,
        2,
      );
      expect(st.campaign.transition.whiteoutDaylight).toBe(1);
      expect(st.campaign.transition.angelPhase).toBe('departing');
      expect(st.currSkier.grounded).toBe(true);
      expect(st.currSkier.posY).toBeCloseTo(st.surfaceSample.groundY, 2);
      // Camera stayed ground-anchored instead of jumping +8m into the sky with the skier
      expect(Math.abs(holdCamY - st.currCamera.posY)).toBeLessThan(1.5);
      // After touchdown, pushOff cue activates while skier stays stationary and clock stays frozen
      expect(st.pushOff?.ready).toBe(true);
      expect(st.pushOff?.context).toBe('start');
      expect(st.currSkier.speed).toBe(0);
      expect(st.timeRemainingSec).toBe(level2ClockLimitSec);
      expect(st.clockDrainRate).toBe(0);

      // Carve and brake inputs while awaiting push-off do not launch the skier or start the clock
      for (let i = 0; i < 15; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, { ...intent, steer: 1, brake: true, brakeAmount: 1 });
      }
      expect(st.campaign.transition.phase).toBe('awaiting_push_off');
      expect(st.pushOff?.ready).toBe(true);
      expect(st.currSkier.speed).toBe(0);
      expect(st.timeRemainingSec).toBe(level2ClockLimitSec);
      expect(st.clockDrainRate).toBe(0);

      // Explicit push-off launches the skier, starts the clock, and begins smooth card dismissal while angels depart
      sim.savePreviousPoses();
      sim.step(FIXED_DT, { ...intent, pushOff: true, pushOffDir: 0.25, pushOffPower: 0.6 });
      expect(st.pushOff?.ready).toBe(false);
      expect(st.clockDrainRate).toBe(1.0);
      expect(st.campaign.transition.active).toBe(true);
      expect(st.campaign.transition.phase).toBe('dismissing');
      expect(st.campaign.transition.angelPhase).toBe('departing');
      for (let i = 0; i < 120 && st.campaign.transition.active; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }
      expect(st.campaign.transition.active).toBe(false);
      expect(st.campaign.transition.phase).toBe('none');
      for (let i = 0; i < 150 && st.campaign.transition.angelPhase !== 'none'; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }
      expect(st.campaign.transition.angelPhase).toBe('none');
      // Storm is almost completely cleared just as the angels finish flying away
      expect(st.campaign.transition.whiteoutIntensity).toBeGreaterThan(0);
      expect(st.campaign.transition.whiteoutIntensity).toBeLessThan(0.1);
      for (let i = 0; i < 90 && st.campaign.transition.whiteoutIntensity > 0; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }
      expect(st.campaign.transition.whiteoutIntensity).toBe(0);
      expect(st.timeRemainingSec).toBeLessThan(level2ClockLimitSec);
      expect(st.clockDrainRate).toBeGreaterThan(0);
    } finally {
      sim.dispose();
    }
  });

  it('coasts to a stop on Goal Stage plaza, splits into 3 diverging level-entry trails at the gates, and seamlessly connects all levels + dawn sweep', () => {
    const sim = new SkiSimulation({
      seed: 303,
      gameMode: 'campaign',
      campaignLevel: 1,
    });
    try {
      const st = sim.getState();
      const goalEvents: Array<SimEventMap['GOAL_REACHED']> = [];
      const gateEvents: Array<SimEventMap['GOAL_GATE_ENTERED']> = [];
      sim.eventBus.on('GOAL_REACHED', (ev) => goalEvents.push(ev));
      sim.eventBus.on('GOAL_GATE_ENTERED', (ev) => gateEvents.push(ev));

      expect(sim.jumpToGoalStageForQA()).toBe(true);
      expect(st.campaign.inGoalStage).toBe(true);
      expect(st.clockDrainRate).toBe(0);
      expect(goalEvents).toHaveLength(1);
      expect(goalEvents[0]!.isCampaignFinale).toBe(false);

      // All 3 live exit trails attach directly to the Goal Stage gate plane with wide downstream separation
      const winL1 = st.trailWindow;
      expect(winL1.nextLeft).not.toBeNull();
      expect(winL1.nextCenter).not.toBeNull();
      expect(winL1.nextRight).not.toBeNull();
      expect(winL1.nextLeft!.isLevelEntry).toBe(true);
      expect(winL1.nextCenter!.isLevelEntry).toBe(true);
      expect(winL1.nextRight!.isLevelEntry).toBe(true);
      expect(winL1.nextLeft!.goalBranchChoice).toBe('replay');
      expect(winL1.nextCenter!.goalBranchChoice).toBe('next');
      expect(winL1.nextRight!.goalBranchChoice).toBe('restart');
      expect(winL1.nextCenter!.length).toBe(LEVEL_ENTRY_LENGTH_M);

      const fLeftEnd = createSpineFrameOut();
      const fCenterEnd = createSpineFrameOut();
      const fRightEnd = createSpineFrameOut();
      winL1.nextLeft!.sampleSpineFrame(LEVEL_ENTRY_LENGTH_M, fLeftEnd);
      winL1.nextCenter!.sampleSpineFrame(LEVEL_ENTRY_LENGTH_M, fCenterEnd);
      winL1.nextRight!.sampleSpineFrame(LEVEL_ENTRY_LENGTH_M, fRightEnd);
      expect(Math.hypot(fLeftEnd.posX - fCenterEnd.posX, fLeftEnd.posZ - fCenterEnd.posZ)).toBeGreaterThan(40);
      expect(Math.hypot(fRightEnd.posX - fCenterEnd.posX, fRightEnd.posZ - fCenterEnd.posZ)).toBeGreaterThan(40);

      const frozenTime = st.timeRemainingSec;
      const neutralIntent = createMutablePlayerIntent();
      for (let i = 0; i < 480; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutralIntent);
      }

      // Clock stayed frozen, skier came smoothly to rest well ahead of the gates awaiting Push Off
      expect(st.timeRemainingSec).toBe(frozenTime);
      expect(st.currSkier.walking).toBe(false);
      expect(st.currSkier.speed).toBeLessThanOrEqual(0.15);
      expect(st.pushOff?.ready).toBe(true);
      expect(st.pushOff?.context).toBe('goal');
      expect(st.pushOff?.goalPushedOff).toBe(false);
      expect(st.surfaceSample.s).toBeLessThan(GOAL_CHOICE_GATE_S - 10);
      expect(st.surfaceSample.s).toBeGreaterThan(20);
      expect(st.surfaceSample.s).toBeLessThanOrEqual(GOAL_STOP_TARGET_S + 8);

      // Scrub near twilight & give bonus score before pushing off through the Center gate -> seamless L1 -> L2 + dawn sweep
      sim.setClockElapsedRatio(0.8);
      expect(st.sunsetProgress).toBeGreaterThan(0.7);
      (st as { score: number }).score = 450;
      const genL1 = st.worldGeneration;

      sim.savePreviousPoses();
      sim.step(FIXED_DT, { ...neutralIntent, pushOff: true, pushOffDir: 0, pushOffPower: 0.5 });
      expect(st.pushOff?.goalPushedOff).toBe(true);
      expect(st.pushOff?.ready).toBe(false);
      expect(st.currSkier.speed).toBeGreaterThan(1.0);

      for (let i = 0; i < 600 && gateEvents.length === 0; i++) {
        const alignIntent = createMutablePlayerIntent();
        alignIntent.steer = Math.max(-0.35, Math.min(0.35, -st.surfaceSample.x * 0.08));
        sim.savePreviousPoses();
        sim.step(FIXED_DT, alignIntent);
      }

      expect(gateEvents).toHaveLength(1);
      expect(gateEvents[0]!.choice).toBe('next');
      expect(gateEvents[0]!.fromLevel).toBe(1);
      expect(gateEvents[0]!.toLevel).toBe(2);
      expect(st.worldGeneration).toBe(genL1);
      expect(st.campaign.inGoalStage).toBe(false);
      expect(st.campaign.levelNumber).toBe(2);
      expect(st.score).toBe(450);
      expect(st.campaign.transition.active).toBe(true);
      expect(st.campaign.transition.phase).toBe('opening');
      expect(st.campaign.transition.theme).toBe('dawn_banner');
      expect(st.campaign.transition.stage).toBe('banner');
      expect(st.campaign.transition.kind).toBe('next');
      expect(st.campaign.transition.levelNumber).toBe(2);
      expect(st.campaign.transition.phaseProgress).toBe(0);

      // Grace period holds Level 2 clock paused while night fast-forwards into morning
      for (let i = 0; i < 45; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutralIntent);
      }
      expect(st.clockDrainRate).toBe(0);
      expect(st.sunsetProgress).toBeGreaterThan(0.15);
      expect(st.sunsetProgress).toBeLessThan(0.75);

      // Completing ~2.6s dawn sweep promotes Level 2 entry track, prunes Left/Right exits, and restores daylight
      for (let i = 0; i < 200; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutralIntent);
      }
      expect(st.worldGeneration).toBe(genL1);
      expect(st.sunsetProgress).toBeLessThan(0.05);
      expect(st.clockDrainRate).toBeGreaterThan(0);
      expect(st.campaign.transition.active).toBe(false);
      expect(st.trailWindow.curr.isLevelEntry).toBe(true);
      expect(st.trailWindow.curr.goalBranchChoice).toBe('next');
      expect(st.trailWindow.nextCenter).toBeNull();

      // Test Left Gate (Replay) -> reverts score earned during L2 back to 450 without worldGeneration cut
      (st as { score: number }).score = 790;
      expect(sim.jumpToGoalStageForQA()).toBe(true);
      const genBeforeReplay = st.worldGeneration;
      const steerLeft = createMutablePlayerIntent();
      for (let i = 0; i < 900 && gateEvents.length < 2; i++) {
        const pushNow = Boolean(st.pushOff?.ready);
        steerLeft.pushOff = pushNow;
        steerLeft.pushOffDir = pushNow ? -0.45 : 0;
        steerLeft.pushOffPower = 0.6;
        steerLeft.steer = !pushNow && st.surfaceSample.x > -18.0 ? -0.9 : 0;
        sim.savePreviousPoses();
        sim.step(FIXED_DT, steerLeft);
      }
      expect(gateEvents[1]!.choice).toBe('replay');
      expect(st.worldGeneration).toBe(genBeforeReplay);
      expect(st.campaign.levelNumber).toBe(2);
      expect(st.score).toBe(450);

      for (let i = 0; i < 200; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutralIntent);
      }
      expect(st.trailWindow.curr.isLevelEntry).toBe(true);
      expect(st.trailWindow.curr.goalBranchChoice).toBe('replay');
      expect(st.campaign.levelNumber).toBe(2);

      // Test Right Gate (Restart from Level 1) -> seamlessly routes onto Level 1 branch and resets score to 0
      expect(sim.jumpToGoalStageForQA()).toBe(true);
      const genBeforeRestart = st.worldGeneration;
      const steerRight = createMutablePlayerIntent();
      for (let i = 0; i < 900 && gateEvents.length < 3; i++) {
        const pushNow = Boolean(st.pushOff?.ready);
        steerRight.pushOff = pushNow;
        steerRight.pushOffDir = pushNow ? 0.45 : 0;
        steerRight.pushOffPower = 0.6;
        steerRight.steer = !pushNow && st.surfaceSample.x < 18.0 ? 0.9 : 0;
        sim.savePreviousPoses();
        sim.step(FIXED_DT, steerRight);
      }
      expect(gateEvents[2]!.choice).toBe('restart');
      expect(gateEvents[2]!.toLevel).toBe(1);
      expect(st.worldGeneration).toBe(genBeforeRestart);
      expect(st.campaign.levelNumber).toBe(1);
      expect(st.score).toBe(0);

      // Test Level 12 Finale -> Center Gate seamlessly enters Endless Slopes & sweeps midnight to morning
      sim.startCampaignLevel(CAMPAIGN_LEVEL_COUNT, 'qa', {
        score: 2100,
        deliveredTotal: 14,
        goldenPickupsTotal: 3,
      });
      expect(sim.jumpToGoalStageForQA()).toBe(true);
      expect(goalEvents[goalEvents.length - 1]!.isCampaignFinale).toBe(true);
      sim.setClockElapsedRatio(0.85);
      const genL12 = st.worldGeneration;

      for (let i = 0; i < 900 && gateEvents.length < 4; i++) {
        const centerIntent = createMutablePlayerIntent();
        const pushNow = Boolean(st.pushOff?.ready);
        centerIntent.pushOff = pushNow;
        centerIntent.pushOffDir = 0;
        centerIntent.pushOffPower = 0.5;
        centerIntent.steer = pushNow
          ? 0
          : Math.max(-0.35, Math.min(0.35, -st.surfaceSample.x * 0.08));
        sim.savePreviousPoses();
        sim.step(FIXED_DT, centerIntent);
      }

      expect(gateEvents[3]!.choice).toBe('next');
      expect(gateEvents[3]!.fromLevel).toBe(12);
      expect(gateEvents[3]!.toLevel).toBeNull();
      expect(gateEvents[3]!.enteredEndless).toBe(true);
      expect(st.worldGeneration).toBe(genL12);
      expect(st.gameMode).toBe('endless');
      expect(st.clockEnabled).toBe(false);
      expect(st.campaign.active).toBe(false);
      expect(st.campaign.campaignCompleted).toBe(true);
      expect(st.campaign.endlessUnlockedFromFinale).toBe(true);
      expect(st.score).toBe(2100);
      expect(st.campaign.transition.theme).toBe('dawn_banner');
      expect(st.campaign.transition.kind).toBe('endless');

      // Endless mode sweeps twilight back to morning and skis cleanly with zero fail state
      for (let i = 0; i < 250; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutralIntent);
      }
      expect(st.worldGeneration).toBe(genL12);
      expect(st.sunsetProgress).toBeLessThan(0.05);
      expect(st.gameOver).toBe(false);
      expect(st.gameMode).toBe('endless');
      expect(st.distanceM).toBeGreaterThan(100);
    } finally {
      sim.dispose();
    }
  });

  it('holds stationary ready state at start and Goal Stage, ignores carve/brake until push-off, and clamps swipe launch angle/speed', () => {
    const sim = new SkiSimulation({
      seed: 404,
      gameMode: 'campaign',
      campaignLevel: 1,
    });
    try {
      const st = sim.getState();
      const neutral = createMutablePlayerIntent();
      const steerDragBrake = createMutablePlayerIntent();
      steerDragBrake.steer = 1;
      steerDragBrake.pointerSteerDelta = 0.25;
      steerDragBrake.brake = true;

      // 1. Campaign Lv1 start stays at rest ignoring steer/drag/brake until explicit push-off
      expect(st.pushOff?.ready).toBe(true);
      expect(st.pushOff?.context).toBe('start');
      expect(st.clockDrainRate).toBe(0);
      for (let i = 0; i < 30; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, steerDragBrake);
      }
      expect(st.currSkier.speed).toBe(0);
      expect(st.pushOff?.ready).toBe(true);
      expect(st.timeRemainingSec).toBe(st.maxTimeSec);

      // Endless Slopes start also waits at rest until push-off
      sim.startEndlessMode(405);
      expect(st.pushOff?.ready).toBe(true);
      expect(st.pushOff?.context).toBe('start');
      expect(st.currSkier.speed).toBe(0);
      for (let i = 0; i < 20; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, steerDragBrake);
      }
      expect(st.currSkier.speed).toBe(0);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: 0, pushOffPower: 0.5 });
      expect(st.pushOff?.ready).toBe(false);
      expect(st.currSkier.speed).toBeGreaterThan(4);

      // 2. Goal Stage standstill ignores steer/drag/brake until explicit push-off
      sim.startCampaignLevel(1, 'start');
      expect(sim.jumpToGoalStageForQA()).toBe(true);
      for (let i = 0; i < 480; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutral);
      }
      expect(st.currSkier.speed).toBe(0);
      expect(st.pushOff?.ready).toBe(true);
      expect(st.pushOff?.context).toBe('goal');
      expect(st.pushOff?.goalPushedOff).toBe(false);

      const restHeading = st.currSkier.headingRad;
      for (let i = 0; i < 30; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, steerDragBrake);
      }
      expect(st.currSkier.speed).toBe(0);
      expect(st.pushOff?.ready).toBe(true);
      expect(st.currSkier.headingRad).toBeCloseTo(restHeading, 5);

      // 3. Directional swipe push-off launches straight without jumping, then carves smoothly to +35 deg
      const goalTrailYaw = Math.atan2(-st.surfaceSample.tangentX, -st.surfaceSample.tangentZ);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: 2.5, pushOffPower: 2.0 });
      expect(st.pushOff?.ready).toBe(false);
      expect(st.pushOff?.goalPushedOff).toBe(true);
      expect(st.currSkier.speed).toBeGreaterThan(4);
      const goalTick0Delta = Math.atan2(
        Math.sin(st.currSkier.headingRad - restHeading),
        Math.cos(st.currSkier.headingRad - restHeading),
      );
      expect(Math.abs(goalTick0Delta)).toBeLessThan((5 * Math.PI) / 180);

      let goalPeakCarve = 0;
      let goalMaxYaw = 0;
      for (let i = 0; i < 45; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutral);
        if (st.currSkier.carveAngleRad > goalPeakCarve) {
          goalPeakCarve = st.currSkier.carveAngleRad;
        }
        const curYawDelta = Math.atan2(
          Math.sin(goalTrailYaw - st.currSkier.headingRad),
          Math.cos(goalTrailYaw - st.currSkier.headingRad),
        );
        if (curYawDelta > goalMaxYaw) goalMaxYaw = curYawDelta;
      }
      const yawDelta = Math.atan2(
        Math.sin(goalTrailYaw - st.currSkier.headingRad),
        Math.cos(goalTrailYaw - st.currSkier.headingRad),
      );
      expect(goalPeakCarve).toBeGreaterThan(0.05);
      expect(goalMaxYaw).toBeLessThanOrEqual(PUSH_OFF_TUNING.maxLaunchAngleRad + 0.01);
      expect(yawDelta).toBeCloseTo(PUSH_OFF_TUNING.maxLaunchAngleRad, 1);
      expect(Math.abs(yawDelta - PUSH_OFF_TUNING.maxLaunchAngleRad)).toBeLessThanOrEqual(0.03);
      expect(st.currSkier.speed).toBeGreaterThanOrEqual(PUSH_OFF_TUNING.minGoalSpeedMps);
      expect(st.currSkier.speed).toBeLessThanOrEqual(PUSH_OFF_TUNING.maxGoalSpeedMps + 0.5);

      // 4. Braking back to standstill inside Goal Stage cleanly re-arms pushOff.ready once released
      const brakeOnly = createMutablePlayerIntent();
      brakeOnly.brake = true;
      for (let i = 0; i < 180 && st.currSkier.speed > 0.05; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, brakeOnly);
      }
      expect(st.currSkier.speed).toBeLessThanOrEqual(0.05);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, neutral);
      expect(st.pushOff?.ready).toBe(true);
      expect(st.pushOff?.context).toBe('goal');
      expect(st.currSkier.speed).toBe(0);
    } finally {
      sim.dispose();
    }
  });

  it('launches forward along current heading and smoothly carves into swipe direction on push-off', () => {
    const sim = new SkiSimulation({
      seed: 406,
      gameMode: 'campaign',
      campaignLevel: 1,
    });
    try {
      const st = sim.getState();
      const neutral = createMutablePlayerIntent();
      const angleDiff = (a: number, b: number): number =>
        Math.atan2(Math.sin(a - b), Math.cos(a - b));

      // 1. Start left swipe: moves forward on tick 0 without heading jump, then carves left smoothly
      const startHeading = st.currSkier.headingRad;
      const startTrailYaw = Math.atan2(-st.surfaceSample.tangentX, -st.surfaceSample.tangentZ);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: -2.0, pushOffPower: 0.7 });
      expect(st.pushOff?.ready).toBe(false);
      expect(st.currSkier.speed).toBeGreaterThan(4);
      expect(Math.abs(angleDiff(st.currSkier.headingRad, startHeading))).toBeLessThan(
        (5 * Math.PI) / 180,
      );

      let minCarveLeft = 0;
      let minYawDelta = 0;
      for (let i = 0; i < 45; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutral);
        if (st.currSkier.carveAngleRad < minCarveLeft) {
          minCarveLeft = st.currSkier.carveAngleRad;
        }
        const curYawDelta = angleDiff(startTrailYaw, st.currSkier.headingRad);
        if (curYawDelta < minYawDelta) minYawDelta = curYawDelta;
      }
      const startFinalYawDelta = angleDiff(startTrailYaw, st.currSkier.headingRad);
      expect(minCarveLeft).toBeLessThan(-0.05);
      expect(minYawDelta).toBeGreaterThanOrEqual(-PUSH_OFF_TUNING.maxLaunchAngleRad - 0.01);
      expect(Math.abs(startFinalYawDelta + PUSH_OFF_TUNING.maxLaunchAngleRad)).toBeLessThanOrEqual(
        0.03,
      );

      // 2. Strong opposite manual steer cancels a right push-off turn immediately
      sim.startCampaignLevel(1, 'start');
      const oppTrailYaw = Math.atan2(-st.surfaceSample.tangentX, -st.surfaceSample.tangentZ);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: 1.0, pushOffPower: 0.6 });
      const steerLeftHard = createMutablePlayerIntent();
      steerLeftHard.steer = -1;
      for (let i = 0; i < 15; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, steerLeftHard);
      }
      expect(angleDiff(oppTrailYaw, st.currSkier.headingRad)).toBeLessThan(0);

      // 3. Mild ambient tilt does not cancel a left push-off turn
      sim.startCampaignLevel(1, 'start');
      const tiltTrailYaw = Math.atan2(-st.surfaceSample.tangentX, -st.surfaceSample.tangentZ);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: -1.0, pushOffPower: 0.6 });
      const mildTiltRight = createMutablePlayerIntent();
      mildTiltRight.steer = 0.2;
      for (let i = 0; i < 35; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, mildTiltRight);
      }
      expect(angleDiff(tiltTrailYaw, st.currSkier.headingRad)).toBeLessThan(
        -PUSH_OFF_TUNING.maxLaunchAngleRad * 0.5,
      );
    } finally {
      sim.dispose();
    }
  });

  it('cancels pending timeout closing transition cleanly when a manual level start or reset interrupts it', () => {
    const sim = new SkiSimulation({
      seed: 505,
      gameMode: 'campaign',
      campaignLevel: 2,
    });
    try {
      const st = sim.getState();
      const timeoutEvents: Array<SimEventMap['LEVEL_TIMED_OUT']> = [];
      sim.eventBus.on('LEVEL_TIMED_OUT', (ev) => timeoutEvents.push(ev));

      const neutral = createMutablePlayerIntent();
      sim.savePreviousPoses();
      sim.step(FIXED_DT, { ...neutral, pushOff: true });
      sim.setClockElapsedRatio(0.99);
      for (let i = 0; i < 120 && timeoutEvents.length === 0; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutral);
      }

      expect(timeoutEvents).toHaveLength(1);
      expect(st.campaign.transition.active).toBe(true);
      expect(st.campaign.transition.phase).toBe('closing');
      expect(st.campaign.transition.theme).toBe('whiteout_angels');
      expect(st.campaign.levelNumber).toBe(2);

      // Manual jump cancels the pending Level 2 timeout rollback immediately
      sim.startCampaignLevel(4, 'qa');
      expect(st.campaign.transition.active).toBe(false);
      expect(st.campaign.transition.phase).toBe('none');
      expect(st.campaign.levelNumber).toBe(4);

      for (let i = 0; i < 120; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutral);
      }
      expect(st.campaign.levelNumber).toBe(4);
      expect(st.campaign.transition.active).toBe(false);
    } finally {
      sim.dispose();
    }
  });

  it('starts both campaign Level 1 and Endless Slopes runs with a quiet level-entry stretch before the first stage', () => {
    const sim = new SkiSimulation({
      seed: 77,
      gameMode: 'campaign',
      campaignLevel: 1,
    });
    try {
      const checkQuietEntry = (label: string): void => {
        const st = sim.getState();
        const curr = st.trailWindow.curr;
        expect(curr.isLevelEntry, `${label}: isLevelEntry`).toBe(true);
        expect(curr.length, `${label}: length`).toBe(LEVEL_ENTRY_LENGTH_M);
        expect(curr.fork.hasFork, `${label}: no fork on entry`).toBe(false);
        expect(st.trailWindow.nextLeft, `${label}: nextLeft exists`).not.toBeNull();
        expect(st.trailWindow.nextLeft!.isLevelEntry, `${label}: nextLeft is real stage`).toBe(false);
        expect(st.trailWindow.nextLeft!.fork.hasFork, `${label}: nextLeft forks`).toBe(true);

        let hazardsOnEntry = 0;
        for (let i = 0; i < st.entities.hazards.count; i++) {
          if (st.entities.hazards.segmentIds[i] === curr.id) hazardsOnEntry++;
        }
        let zonesOnEntry = 0;
        for (let i = 0; i < st.entities.deliveryZones.count; i++) {
          if (st.entities.deliveryZones.segmentIds[i] === curr.id) zonesOnEntry++;
        }
        let presentsOnEntry = 0;
        for (let i = 0; i < st.entities.presents.count; i++) {
          if (st.entities.presents.segmentIds[i] === curr.id) presentsOnEntry++;
        }
        expect(hazardsOnEntry, `${label}: 0 hazards`).toBe(0);
        expect(zonesOnEntry, `${label}: 0 delivery zones`).toBe(0);
        expect(presentsOnEntry, `${label}: welcoming presents`).toBeGreaterThan(0);
      };

      checkQuietEntry('campaign Lv1');
      sim.startEndlessMode(88);
      checkQuietEntry('endless start');
    } finally {
      sim.dispose();
    }
  });

  it(
    'maintains non-crossing 3-way Goal Stage exits, Goal Stage horizon2 coverage, and sky-clear terrain across all 12 levels',
    { timeout: 30_000 },
    () => {
    const frameA = createSpineFrameOut();
    const frameB = createSpineFrameOut();
    const proj = createSpineProjectionOut();
    const sample = createMountainSampleOut();
    const rayAnglesRad = [-15, -7.5, 0, 7.5, 15].map((deg) => (deg * Math.PI) / 180);
    const farDists = [220, 320, 420, 520];
    const nearDists = [40, 80, 140, 200];
    const normalDists = [40, 100, 180, 260];

    const checkForwardRays = (
      win: TrailWindow,
      mf: MountainField,
      posX: number,
      posY: number,
      posZ: number,
      yawRad: number,
    ): void => {
      const eyeY = posY + 2.2;
      for (let ai = 0; ai < rayAnglesRad.length; ai++) {
        const rayYaw = yawRad + rayAnglesRad[ai]!;
        const rfx = -Math.sin(rayYaw);
        const rfz = -Math.cos(rayYaw);
        for (let di = 0; di < farDists.length; di++) {
          const d = farDists[di]!;
          mf.evaluate(posX + rfx * d, posZ + rfz * d, sample);
          const elevDeg = (Math.atan2(sample.heightY - eyeY, d) * 180) / Math.PI;
          expect(elevDeg).toBeLessThanOrEqual(5.0);
        }
        for (let di = 0; di < nearDists.length; di++) {
          const d = nearDists[di]!;
          mf.evaluate(posX + rfx * d, posZ + rfz * d, sample);
          const elevDeg = (Math.atan2(sample.heightY - eyeY, d) * 180) / Math.PI;
          expect(elevDeg).toBeLessThanOrEqual(10.0);
        }
        for (let di = 0; di < normalDists.length; di++) {
          const d = normalDists[di]!;
          const wx = posX + rfx * d;
          const wz = posZ + rfz * d;
          mf.evaluate(wx, wz, sample);
          let inCrevasse = false;
          for (let k = 0; k < win.elevationSpines.length; k++) {
            const cc = win.elevationSpines[k]!.crevasseCutout;
            if (
              cc !== undefined &&
              wx >= cc.boundsMinX &&
              wx <= cc.boundsMaxX &&
              wz >= cc.boundsMinZ &&
              wz <= cc.boundsMaxZ
            ) {
              inCrevasse = true;
              break;
            }
          }
          if (inCrevasse) {
            expect(sample.normalY).toBeGreaterThanOrEqual(0.09);
          } else if (sample.inChasmZone) {
            expect(sample.normalY).toBeGreaterThanOrEqual(0.25);
          } else {
            expect(sample.normalY).toBeGreaterThanOrEqual(0.35);
          }
        }
      }
    };

    const assertPairClearance = (
      segA: NonNullable<TrailWindow['nextLeft']>,
      segB: NonNullable<TrailWindow['nextLeft']>,
    ): void => {
      for (let s = 30; s <= segA.length; s += 10) {
        segA.sampleSpineFrame(s, frameA);
        segB.projectXZ(frameA.posX, frameA.posZ, proj);
        segB.sampleSpineFrame(proj.s, frameB);
        const clear = Math.sqrt(proj.distSq) - (frameA.halfWidth + frameB.halfWidth);
        expect(clear).toBeGreaterThanOrEqual(2.0);
      }
    };

    const seeds = [1337, 2026, 9001];
    for (const seed of seeds) {
      const ctrl = new CampaignController();
      const started = ctrl.startLevel(seed, 1, 'start');
      const win = new TrailWindow(
        started.levelSeed,
        started.levelDef.startStageId,
        undefined,
        undefined,
        false,
        undefined,
        'normal',
        ctrl.buildTreeConfig()!,
      );
      const mf = new MountainField(win);
      mf.setWorldSeed(started.levelSeed);
      let goalStagesSeen = 0;
      let checkedParity = false;

      for (let hop = 0; hop < 220 && goalStagesSeen < CAMPAIGN_LEVEL_COUNT; hop++) {
        const curr = win.curr;
        // horizon2 must be populated on Hop G-1, Hop G, and normal segments
        expect(win.horizon2Spines.length).toBeGreaterThan(0);

        if (curr.isGoalStage) {
          goalStagesSeen++;
          const left = win.nextLeft;
          const center = win.nextCenter;
          const right = win.nextRight;
          expect(left).not.toBeNull();
          expect(center).not.toBeNull();
          expect(right).not.toBeNull();

          const lEnd = left!.getEndPose();
          const cEnd = center!.getEndPose();
          const rEnd = right!.getEndPose();
          expect(lEnd.yawRad).toBeGreaterThan(cEnd.yawRad);
          expect(cEnd.yawRad).toBeGreaterThan(rEnd.yawRad);

          assertPairClearance(left!, center!);
          assertPairClearance(center!, right!);
          assertPairClearance(left!, right!);

          curr.sampleSpineFrame(curr.length * 0.5, frameA);
          checkForwardRays(win, mf, frameA.posX, frameA.posY, frameA.posZ, frameA.yawRad);

          // Advance seamlessly through center (next) exit
          const advS = Math.max(45, center!.length * 0.45);
          center!.sampleSpineFrame(advS, frameA);
          win.updateProgression(center!.id, advS, 40, frameA.posX, frameA.posZ);

          // Check newly entered level entry segment rays
          win.curr.sampleSpineFrame(Math.min(40, win.curr.length * 0.3), frameA);
          checkForwardRays(win, mf, frameA.posX, frameA.posY, frameA.posZ, frameA.yawRad);

          if (!checkedParity && goalStagesSeen === 2) {
            checkedParity = true;
            const freshMf = new MountainField(win);
            freshMf.setWorldSeed(started.levelSeed);
            const fx = frameA.forwardX;
            const fz = frameA.forwardZ;
            const rx = Math.cos(frameA.yawRad);
            const rz = -Math.sin(frameA.yawRad);
            for (let d = 0; d <= 360; d += 45) {
              for (let lat = -120; lat <= 120; lat += 60) {
                const wx = frameA.posX + fx * d + rx * lat;
                const wz = frameA.posZ + fz * d + rz * lat;
                const incH = mf.evaluateHeight(wx, wz);
                const freshH = freshMf.evaluateHeight(wx, wz);
                expect(Math.abs(incH - freshH)).toBeLessThan(1e-9);
              }
            }
          }
          continue;
        }

        if (curr.isLevelEntry) {
          curr.sampleSpineFrame(Math.min(40, curr.length * 0.3), frameA);
          checkForwardRays(win, mf, frameA.posX, frameA.posY, frameA.posZ, frameA.yawRad);
        }

        const nextSeg = win.nextCenter ?? win.nextLeft!;
        expect(nextSeg).toBeDefined();
        const advS = Math.max(45, nextSeg.length * 0.45);
        nextSeg.sampleSpineFrame(advS, frameA);
        win.updateProgression(nextSeg.id, advS, 40, frameA.posX, frameA.posZ);
      }

      expect(goalStagesSeen).toBe(CAMPAIGN_LEVEL_COUNT);
      expect(checkedParity).toBe(true);
    }

    // Secondary check: verify Left (replay) on Level 2 and Right (restart) on Level 5 remain non-crossing & sky-clear
    const branchChecks: Array<{ targetGoal: number; side: 'left' | 'right' }> = [
      { targetGoal: 2, side: 'left' },
      { targetGoal: 5, side: 'right' },
    ];
    for (const check of branchChecks) {
      const ctrl = new CampaignController();
      const started = ctrl.startLevel(1337, 1, 'start');
      const win = new TrailWindow(
        started.levelSeed,
        started.levelDef.startStageId,
        undefined,
        undefined,
        false,
        undefined,
        'normal',
        ctrl.buildTreeConfig()!,
      );
      const mf = new MountainField(win);
      mf.setWorldSeed(started.levelSeed);
      let goals = 0;
      for (let hop = 0; hop < 80; hop++) {
        if (win.curr.isGoalStage) {
          goals++;
          const left = win.nextLeft!;
          const center = win.nextCenter!;
          const right = win.nextRight!;
          assertPairClearance(left, center);
          assertPairClearance(center, right);
          assertPairClearance(left, right);
          const chosen = goals === check.targetGoal ? (check.side === 'left' ? left : right) : center;
          const advS = Math.max(45, chosen.length * 0.45);
          chosen.sampleSpineFrame(advS, frameA);
          win.updateProgression(chosen.id, advS, 40, frameA.posX, frameA.posZ);
          if (goals === check.targetGoal) {
            win.curr.sampleSpineFrame(Math.min(40, win.curr.length * 0.3), frameA);
            checkForwardRays(win, mf, frameA.posX, frameA.posY, frameA.posZ, frameA.yawRad);
            break;
          }
          continue;
        }
        const nextSeg = win.nextCenter ?? win.nextLeft!;
        const advS = Math.max(45, nextSeg.length * 0.45);
        nextSeg.sampleSpineFrame(advS, frameA);
        win.updateProgression(nextSeg.id, advS, 40, frameA.posX, frameA.posZ);
      }
      expect(goals).toBe(check.targetGoal);
    }
  });

  it('cycles Endless Slopes smoothly Day -> Night -> Day at half campaign pace with no fail state', () => {
    expect(computeEndlessDayNightProgress(0)).toBeCloseTo(0, 6);
    expect(computeEndlessDayNightProgress(ENDLESS_DAY_NIGHT_CYCLE_SEC * 0.25)).toBeCloseTo(0.5, 6);
    expect(computeEndlessDayNightProgress(ENDLESS_DAY_NIGHT_CYCLE_SEC * 0.5)).toBeCloseTo(1, 6);
    expect(computeEndlessDayNightProgress(ENDLESS_DAY_NIGHT_CYCLE_SEC * 0.75)).toBeCloseTo(0.5, 6);
    expect(computeEndlessDayNightProgress(ENDLESS_DAY_NIGHT_CYCLE_SEC)).toBeCloseTo(0, 6);
    expect(computeEndlessDayNightProgress(ENDLESS_DAY_NIGHT_CYCLE_SEC * 1.5)).toBeCloseTo(1, 6);

    const sim = new SkiSimulation({ seed: 707, gameMode: 'endless' });
    try {
      sim.startEndlessMode(707);
      const st = sim.getState();
      const neutral = createMutablePlayerIntent();

      // Holds crisp morning while awaiting start push-off
      expect(st.sunsetProgress).toBe(0);
      for (let i = 0; i < 60; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutral);
      }
      expect(st.sunsetProgress).toBe(0);

      // Push off and advance 30s -> matches relaxed cosine curve (~0.146), never fails
      sim.savePreviousPoses();
      sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: 0, pushOffPower: 0.5 });
      for (let i = 1; i < 1800; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutral);
      }
      const expected30s = computeEndlessDayNightProgress(1800 * FIXED_DT);
      expect(st.sunsetProgress).toBeCloseTo(expected30s, 3);
      expect(st.sunsetProgress).toBeGreaterThan(0.1);
      expect(st.sunsetProgress).toBeLessThan(0.2);
      expect(st.gameOver).toBe(false);

      // Auto-timer off freezes the ambient cycle
      const frozen = st.sunsetProgress;
      sim.setAutoTimerEnabled(false);
      for (let i = 0; i < 120; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutral);
      }
      expect(st.sunsetProgress).toBeCloseTo(frozen, 5);

      // Restarting Endless mode resets back to morning
      sim.setAutoTimerEnabled(true);
      sim.startEndlessMode(708);
      expect(st.sunsetProgress).toBe(0);
    } finally {
      sim.dispose();
    }
  });

  it('spawns a group of children at the final gate who receive any remaining carried packages', () => {
    const sim = new SkiSimulation({
      seed: 909,
      gameMode: 'campaign',
      campaignLevel: 1,
    });
    try {
      const st = sim.getState();
      const deliveredEvents: Array<SimEventMap['PRESENT_DELIVERED']> = [];
      sim.eventBus.on('PRESENT_DELIVERED', (ev) => deliveredEvents.push(ev));

      expect(sim.jumpToGoalStageForQA()).toBe(true);
      const goalSegId = st.trailWindow.curr.id;

      // Verify a village_plaza group of children is present on the Goal Stage
      const zones = st.entities.deliveryZones;
      let goalZoneIdx = -1;
      for (let i = 0; i < zones.count; i++) {
        if (zones.segmentIds[i] === goalSegId && zones.defIds[i] === 'village_plaza') {
          goalZoneIdx = i;
          break;
        }
      }
      expect(goalZoneIdx).toBeGreaterThanOrEqual(0);
      expect(zones.active[goalZoneIdx]).toBe(1);

      // Simulate still carrying 3 packages across the finish gate
      const mutableSt = st as unknown as {
        carriedCount: number;
        carriedPresentDefIds: string[];
        carriedPresentPoints: Int32Array;
        carriedPresentTimeSec: Int16Array;
      };
      mutableSt.carriedCount = 3;
      mutableSt.carriedPresentDefIds[0] = 'present_common';
      mutableSt.carriedPresentDefIds[1] = 'present_common';
      mutableSt.carriedPresentDefIds[2] = 'present_common';
      mutableSt.carriedPresentPoints[0] = 100;
      mutableSt.carriedPresentPoints[1] = 100;
      mutableSt.carriedPresentPoints[2] = 100;
      mutableSt.carriedPresentTimeSec[0] = 1;
      mutableSt.carriedPresentTimeSec[1] = 1;
      mutableSt.carriedPresentTimeSec[2] = 1;

      const neutral = createMutablePlayerIntent();
      for (let i = 0; i < 60 && st.carriedCount > 0; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutral);
      }

      expect(st.carriedCount).toBe(0);
      expect(deliveredEvents).toHaveLength(1);
      expect(deliveredEvents[0]!.deliveryZoneId).toBe('village_plaza');
      expect(deliveredEvents[0]!.countDelivered).toBe(3);
      expect(deliveredEvents[0]!.pointsAwarded).toBe(300);
      expect(st.deliveredTotal).toBe(3);
      expect(zones.active[goalZoneIdx]).toBe(0);
    } finally {
      sim.dispose();
    }
  });

  it('animates into a snowplow brake stance and halts crisply on the Goal Stage', () => {
    const sim = new SkiSimulation({
      seed: 910,
      gameMode: 'campaign',
      campaignLevel: 1,
    });
    try {
      const st = sim.getState();
      expect(sim.jumpToGoalStageForQA()).toBe(true);

      const neutral = createMutablePlayerIntent();
      let maxBrakeAmount = 0;
      let sawBraking = false;
      let ticksToRest = -1;

      for (let i = 0; i < 360; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutral);
        if (st.currSkier.brakeAmount > maxBrakeAmount) {
          maxBrakeAmount = st.currSkier.brakeAmount;
        }
        if (st.currSkier.braking) {
          sawBraking = true;
        }
        if (ticksToRest < 0 && st.currSkier.speed <= 0.15) {
          ticksToRest = i + 1;
        }
      }

      // Enters a clear snowplow wedge while stopping, then eases out at rest
      expect(sawBraking).toBe(true);
      expect(maxBrakeAmount).toBeGreaterThan(0.6);
      expect(st.currSkier.speed).toBeLessThanOrEqual(0.15);
      expect(st.currSkier.brakeAmount).toBe(0);
      expect(st.currSkier.braking).toBe(false);
      // Comes to rest faster than the previous ~6.9s coast (within 5s)
      expect(ticksToRest).toBeGreaterThan(0);
      expect(ticksToRest * FIXED_DT).toBeLessThan(5.0);
    } finally {
      sim.dispose();
    }
  });

  it('places a CHAPTER N gate ~2s into every non-goal-spawned chapter entry and triggers matching banners', () => {
    const sim = new SkiSimulation({
      seed: 911,
      gameMode: 'campaign',
      campaignLevel: 1,
    });
    try {
      const st = sim.getState();
      const neutral = createMutablePlayerIntent();

      // 1. Chapter 1 initial start carries a CHAPTER 1 gate at s = CHAPTER_START_GATE_S
      const entryGate = st.trailWindow.curr.landmarks.find(
        (lm) => lm.badgeStageId === getChapterSignId(1),
      );
      expect(entryGate).toBeDefined();
      expect(entryGate!.kind).toBe('forkArch');
      expect(entryGate!.s).toBe(CHAPTER_START_GATE_S);
      expect(entryGate!.x).toBe(0);

      // Hidden while awaiting push-off
      expect(st.pushOff?.ready).toBe(true);
      expect(st.campaign.transition.active).toBe(false);

      // Push off and ski until crossing the gate (~2s)
      sim.savePreviousPoses();
      sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: 0, pushOffPower: 0.5 });
      expect(st.pushOff?.ready).toBe(false);

      let ticksToGate = -1;
      for (let i = 0; i < 300; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutral);
        if (st.surfaceSample.s < CHAPTER_START_GATE_S) {
          expect(st.campaign.transition.active).toBe(false);
        } else {
          ticksToGate = i + 1;
          break;
        }
      }
      expect(ticksToGate).toBeGreaterThan(0);
      expect(ticksToGate * FIXED_DT).toBeGreaterThanOrEqual(1.6);
      expect(ticksToGate * FIXED_DT).toBeLessThanOrEqual(2.4);
      expect(st.campaign.transition.active).toBe(true);
      expect(st.campaign.transition.theme).toBe('dawn_banner');
      expect(st.campaign.transition.phase).toBe('opening');
      expect(st.campaign.transition.kind).toBe('next');
      expect(st.campaign.transition.stage).toBe('banner');
      expect(st.campaign.transition.levelNumber).toBe(1);
      expect(st.campaign.transition.levelName).toBe(st.campaign.levelName);

      for (let i = 0; i < 200 && st.campaign.transition.active; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutral);
      }
      expect(st.campaign.transition.active).toBe(false);

      // 2. Chapters 2..12 direct start / QA jump carry CHAPTER N gate and trigger 'next' banner
      for (let lvl = 2; lvl <= CAMPAIGN_LEVEL_COUNT; lvl++) {
        const reason = lvl % 2 === 0 ? 'start' : 'qa';
        sim.startCampaignLevel(lvl, reason);
        const gate = st.trailWindow.curr.landmarks.find(
          (lm) => lm.badgeStageId === getChapterSignId(lvl),
        );
        expect(gate, `Chapter ${lvl} gate`).toBeDefined();
        expect(gate!.s).toBe(CHAPTER_START_GATE_S);
      }
      sim.startCampaignLevel(4, 'qa');
      sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: 0, pushOffPower: 0.5 });
      for (let i = 0; i < 240 && st.surfaceSample.s < CHAPTER_START_GATE_S; i++) {
        sim.step(FIXED_DT, neutral);
      }
      expect(st.campaign.transition.active).toBe(true);
      expect(st.campaign.transition.kind).toBe('next');
      expect(st.campaign.transition.levelNumber).toBe(4);

      // 3. Pause -> Retry Chapter carries CHAPTER N gate and triggers 'replay' banner
      sim.retryCurrentLevel();
      const retryGate = st.trailWindow.curr.landmarks.find(
        (lm) => lm.badgeStageId === getChapterSignId(4),
      );
      expect(retryGate).toBeDefined();
      expect(retryGate!.s).toBe(CHAPTER_START_GATE_S);
      sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: 0, pushOffPower: 0.5 });
      for (let i = 0; i < 240 && st.surfaceSample.s < CHAPTER_START_GATE_S; i++) {
        sim.step(FIXED_DT, neutral);
      }
      expect(st.campaign.transition.active).toBe(true);
      expect(st.campaign.transition.kind).toBe('replay');
      expect(st.campaign.transition.levelNumber).toBe(4);

      // 4. Nightfall timeout retry keeps physical CHAPTER N gate without double-bannering or cutting whiteout tail
      sim.startCampaignLevel(6, 'qa');
      sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: 0, pushOffPower: 0.5 });
      sim.setClockElapsedRatio(0.999);
      for (let i = 0; i < 420 && st.campaign.transition.phase !== 'awaiting_push_off'; i++) {
        sim.step(FIXED_DT, neutral);
      }
      expect(st.campaign.transition.phase).toBe('awaiting_push_off');
      const timeoutGate = st.trailWindow.curr.landmarks.find(
        (lm) => lm.badgeStageId === getChapterSignId(6),
      );
      expect(timeoutGate).toBeDefined();
      expect(timeoutGate!.s).toBe(CHAPTER_START_GATE_S);
      sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: 0, pushOffPower: 0.5 });
      let sawWhiteoutTailPastGate = false;
      for (let i = 0; i < 240 && st.surfaceSample.s < CHAPTER_START_GATE_S + 2; i++) {
        sim.step(FIXED_DT, neutral);
        expect(st.campaign.transition.theme).not.toBe('dawn_banner');
        if (
          st.surfaceSample.s >= CHAPTER_START_GATE_S &&
          st.campaign.transition.whiteoutIntensity > 0
        ) {
          sawWhiteoutTailPastGate = true;
        }
      }
      expect(st.surfaceSample.s).toBeGreaterThanOrEqual(CHAPTER_START_GATE_S);
      expect(sawWhiteoutTailPastGate).toBe(true);

      // 5. Restart start triggers 'restart' banner at CHAPTER 1 gate
      sim.startCampaignLevel(1, 'restart');
      const restartGate = st.trailWindow.curr.landmarks.find(
        (lm) => lm.badgeStageId === getChapterSignId(1),
      );
      expect(restartGate).toBeDefined();
      expect(restartGate!.s).toBe(CHAPTER_START_GATE_S);
      sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: 0, pushOffPower: 0.5 });
      for (let i = 0; i < 240 && st.surfaceSample.s < CHAPTER_START_GATE_S; i++) {
        sim.step(FIXED_DT, neutral);
      }
      expect(st.campaign.transition.active).toBe(true);
      expect(st.campaign.transition.kind).toBe('restart');
      expect(st.campaign.transition.levelNumber).toBe(1);

      // 6. Default push-off travel time stays ~2s (1.5-2.5s) across slow and fast skier/chapter pairs
      const timingChecks: ReadonlyArray<{ lvl: number; skierId: string }> = [
        { lvl: 1, skierId: 'skier_badger' },
        { lvl: 1, skierId: 'skier_fox' },
        { lvl: 12, skierId: 'skier_fox' },
        { lvl: 12, skierId: 'skier_jackalope' },
      ];
      for (const tc of timingChecks) {
        sim.setSkier(tc.skierId);
        sim.startCampaignLevel(tc.lvl, 'qa');
        sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: 0, pushOffPower: 0.5 });
        let ticks = -1;
        for (let i = 0; i < 300; i++) {
          sim.step(FIXED_DT, neutral);
          if (st.surfaceSample.s >= CHAPTER_START_GATE_S) {
            ticks = i + 1;
            break;
          }
        }
        expect(ticks, `Ch ${tc.lvl} (${tc.skierId}) reached gate`).toBeGreaterThan(0);
        const elapsedSec = ticks * FIXED_DT;
        expect(elapsedSec, `Ch ${tc.lvl} (${tc.skierId}) time ${elapsedSec.toFixed(2)}s`).toBeGreaterThanOrEqual(1.5);
        expect(elapsedSec, `Ch ${tc.lvl} (${tc.skierId}) time ${elapsedSec.toFixed(2)}s`).toBeLessThanOrEqual(2.5);
      }
      sim.setSkier('skier_fox');

      // 7. Endless Slopes direct start has NO chapter gate
      sim.startEndlessMode(911);
      expect(st.trailWindow.curr.landmarks).toHaveLength(0);

      // 8. Interrupting Chapter 1 before reaching s = 28m via jumpToGoalStageForQA() clears pending gate
      sim.startCampaignLevel(1, 'start');
      expect(
        st.trailWindow.curr.landmarks.some((lm) => lm.badgeStageId === getChapterSignId(1)),
      ).toBe(true);
      expect(sim.jumpToGoalStageForQA()).toBe(true);
      for (let i = 0; i < 180; i++) {
        sim.step(FIXED_DT, neutral);
        expect(st.campaign.transition.active).toBe(false);
      }
    } finally {
      sim.dispose();
    }
  });

  it('triggers campaign timeout immediately if daylight runs out during a non-blocking dawn banner', () => {
    const sim = new SkiSimulation({
      seed: 912,
      gameMode: 'campaign',
      campaignLevel: 1,
    });
    try {
      const st = sim.getState();
      const neutral = createMutablePlayerIntent();
      const timeoutEvents: Array<SimEventMap['LEVEL_TIMED_OUT']> = [];
      sim.eventBus.on('LEVEL_TIMED_OUT', (ev) => timeoutEvents.push(ev));

      sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: 0, pushOffPower: 0.5 });
      for (let i = 0; i < 140 && !st.campaign.transition.active; i++) {
        sim.step(FIXED_DT, neutral);
      }
      expect(st.campaign.transition.theme).toBe('dawn_banner');
      expect(st.campaign.transition.phase).toBe('opening');

      sim.setClockElapsedRatio(0.999);
      for (let i = 0; i < 15 && timeoutEvents.length === 0; i++) {
        sim.step(FIXED_DT, neutral);
      }
      expect(timeoutEvents).toHaveLength(1);
      expect(st.campaign.transition.phase).toBe('closing');
      expect(st.campaign.transition.theme).toBe('whiteout_angels');
    } finally {
      sim.dispose();
    }
  });

  it('bakes scaling Alpine Village landmarks on all Ch 1-12 Goal Stages and settles fast/off-center arrivals wipeout-free', () => {
    const sim = new SkiSimulation({
      seed: 1042,
      gameMode: 'campaign',
      campaignLevel: 2,
    });
    try {
      const neutral = createMutablePlayerIntent();
      const st = sim.getState();

      // (a) All Ch 1-12 bake alpine_village + zero sled/lanterns + <= 1 church/side, growing Ch 1 < Ch 6 < Ch 12
      const countsByLevel = new Map<number, number>();
      for (let lvl = 1; lvl <= CAMPAIGN_LEVEL_COUNT; lvl++) {
        sim.startCampaignLevel(lvl, 'qa');
        expect(sim.jumpToGoalStageForQA()).toBe(true);
        const goalSeg = st.trailWindow.curr;
        expect(goalSeg.isGoalStage).toBe(true);
        expect(goalSeg.goalThemeId).toBe('alpine_village');
        expect(goalSeg.goalVillageLayout).toBeDefined();
        expect(goalSeg.landmarks.some((lm) => lm.id.includes('goal_sled'))).toBe(false);
        expect(goalSeg.landmarks.some((lm) => lm.id.includes('lantern'))).toBe(false);
        const churchesL = goalSeg.goalVillageLayout!.landmarks.filter(
          (lm) => lm.visual.kind === 'procedural' && lm.visual.variant === 'village_church' && lm.x < 0,
        ).length;
        const churchesR = goalSeg.goalVillageLayout!.landmarks.filter(
          (lm) => lm.visual.kind === 'procedural' && lm.visual.variant === 'village_church' && lm.x > 0,
        ).length;
        expect(churchesL).toBeLessThanOrEqual(1);
        expect(churchesR).toBeLessThanOrEqual(1);
        countsByLevel.set(lvl, goalSeg.goalVillageLayout!.buildingCount);
      }
      expect(countsByLevel.get(1)!).toBeGreaterThanOrEqual(6);
      expect(countsByLevel.get(1)!).toBeLessThan(countsByLevel.get(6)!);
      expect(countsByLevel.get(6)!).toBeLessThan(countsByLevel.get(12)!);
      expect(countsByLevel.get(12)!).toBeGreaterThanOrEqual(30);

      // (b) Badger (v=18 via QA jump) stops near GOAL_STOP_TARGET_S in < 5.0 s
      sim.setSkier('skier_badger');
      sim.startCampaignLevel(1, 'qa');
      expect(sim.jumpToGoalStageForQA()).toBe(true);
      let stopTicks = -1;
      for (let i = 0; i < 360; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutral);
        if (st.pushOff.ready) {
          stopTicks = i + 1;
          break;
        }
      }
      expect(stopTicks).toBeGreaterThan(0);
      expect(stopTicks * FIXED_DT).toBeLessThan(5.0);
      expect(st.surfaceSample.s).toBeGreaterThanOrEqual(64);
      expect(st.surfaceSample.s).toBeLessThanOrEqual(73);
      expect(st.skierState).toBe('skiing');

      // Fast arrival (Jackalope boosted into Goal Stage via 38 m/s velocity)
      sim.setSkier('skier_jackalope');
      sim.startCampaignLevel(2, 'qa');
      expect(sim.jumpToGoalStageForQA()).toBe(true);
      let fastStopTicks = -1;
      for (let i = 0; i < 420; i++) {
        if (i === 0) {
          const sf = st.surfaceSample;
          const m = st.currSkier as { velX: number; velY: number; velZ: number; speed: number };
          m.velX = sf.tangentX * 38;
          m.velY = sf.tangentY * 38;
          m.velZ = sf.tangentZ * 38;
          m.speed = 38;
        }
        sim.savePreviousPoses();
        sim.step(FIXED_DT, neutral);
        if (st.pushOff.ready) {
          fastStopTicks = i + 1;
          break;
        }
      }
      expect(fastStopTicks).toBeGreaterThan(0);
      expect(st.surfaceSample.s).toBeGreaterThanOrEqual(64);
      expect(st.surfaceSample.s).toBeLessThanOrEqual(73);
      expect(st.skierState).toBe('skiing');

      // (c) Off-center arrival (x = +/-15 m) stays wipeout-free & is allowed to stay off-center (no forced centering!)
      for (const offsetSign of [-1, 1]) {
        sim.setSkier('skier_fox');
        sim.startCampaignLevel(2, 'qa');
        expect(sim.jumpToGoalStageForQA()).toBe(true);
        const frame = createSpineFrameOut();
        st.trailWindow.curr.sampleSpineFrame(6, frame);
        const startX = frame.posX + offsetSign * 15 * frame.rightX;
        const startZ = frame.posZ + offsetSign * 15 * frame.rightZ;
        const m = st.currSkier as { posX: number; posY: number; posZ: number };
        const surf = sim.sampleSurface(startX, startZ, st.trailWindow.curr.id, 6);
        m.posX = startX;
        m.posY = surf.groundY;
        m.posZ = startZ;
        let sawWipeout = false;
        for (let i = 0; i < 420 && !st.pushOff.ready; i++) {
          sim.savePreviousPoses();
          sim.step(FIXED_DT, neutral);
          if (st.skierState !== 'skiing') sawWipeout = true;
        }
        expect(sawWipeout, `off-center ${offsetSign * 15}m caused wipeout`).toBe(false);
        expect(st.pushOff.ready).toBe(true);
        expect(Math.abs(st.surfaceSample.x)).toBeGreaterThan(6.0);
        expect(st.surfaceSample.s).toBeGreaterThanOrEqual(64);
        expect(st.surfaceSample.s).toBeLessThanOrEqual(73);
      }
    } finally {
      sim.dispose();
    }
  });

  it('enforces organic railing barriers with free snow roaming and launches all 3 choice gates wipeout-free', () => {
    const sim = new SkiSimulation({
      seed: 1042,
      gameMode: 'campaign',
      campaignLevel: 12,
    });
    try {
      const neutral = createMutablePlayerIntent();
      const st = sim.getState();

      // (d) Organic railing prevents skiing into Ch 12 left sleigh / right village even at hard steer
      sim.setSkier('skier_fox');
      sim.startCampaignLevel(12, 'qa');
      expect(sim.jumpToGoalStageForQA()).toBe(true);
      const layout12 = st.trailWindow.curr.goalVillageLayout!;
      for (let i = 0; i < 360 && !st.pushOff.ready; i++) {
        sim.step(FIXED_DT, neutral);
      }
      sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: -0.9, pushOffPower: 1.0 });
      for (let i = 0; i < 300 && st.campaign.inGoalStage; i++) {
        sim.step(FIXED_DT, { ...neutral, steer: -1.0 });
        expect(st.skierState).toBe('skiing');
        const rail = layout12.leftRail;
        const s = st.surfaceSample.s;
        if (s >= rail.s[0]! && s <= rail.s[rail.s.length - 1]!) {
          let railX = rail.x[0]!;
          for (let j = 0; j < rail.s.length - 1; j++) {
            if (s >= rail.s[j]! && s <= rail.s[j + 1]!) {
              const t = (s - rail.s[j]!) / (rail.s[j + 1]! - rail.s[j]!);
              railX = rail.x[j]! + (rail.x[j + 1]! - rail.x[j]!) * t;
              break;
            }
          }
          expect(st.surfaceSample.x).toBeGreaterThanOrEqual(railX + 0.5);
        }
      }

      // Hard-right steering on Ch 12 stays safely inside right organic railing & outer Choice Gate pillar
      sim.setSkier('skier_fox');
      sim.startCampaignLevel(12, 'qa');
      expect(sim.jumpToGoalStageForQA()).toBe(true);
      const layout12R = st.trailWindow.curr.goalVillageLayout!;
      for (let i = 0; i < 360 && !st.pushOff.ready; i++) {
        sim.step(FIXED_DT, neutral);
      }
      sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: 0.9, pushOffPower: 1.0 });
      for (let i = 0; i < 300 && st.campaign.inGoalStage; i++) {
        sim.step(FIXED_DT, { ...neutral, steer: 1.0 });
        expect(st.skierState).toBe('skiing');
        const rail = layout12R.rightRail;
        const s = st.surfaceSample.s;
        if (s >= rail.s[0]! && s <= rail.s[rail.s.length - 1]!) {
          let railX = rail.x[0]!;
          for (let j = 0; j < rail.s.length - 1; j++) {
            if (s >= rail.s[j]! && s <= rail.s[j + 1]!) {
              const t = (s - rail.s[j]!) / (rail.s[j + 1]! - rail.s[j]!);
              railX = rail.x[j]! + (rail.x[j + 1]! - rail.x[j]!) * t;
              break;
            }
          }
          expect(st.surfaceSample.x).toBeLessThanOrEqual(railX - 0.5);
        }
      }

      // (e) All 3 Choice Gate launches complete wipeout-free across Ch 1, 2, 6, 12
      for (const ch of [1, 2, 6, 12]) {
        const choices: ReadonlyArray<{
          label: string;
          targetX: number;
          pushDir: number;
          expectedLevel: number | null;
        }> = [
          { label: 'replay', targetX: -18.5, pushDir: -0.45, expectedLevel: ch },
          { label: 'next', targetX: 0.0, pushDir: 0.0, expectedLevel: ch === 12 ? null : ch + 1 },
          { label: 'restart', targetX: 18.5, pushDir: 0.45, expectedLevel: 1 },
        ];
        for (const choice of choices) {
          sim.setSkier('skier_fox');
          sim.startCampaignLevel(ch, 'qa');
          expect(sim.jumpToGoalStageForQA()).toBe(true);
          for (let i = 0; i < 360 && !st.pushOff.ready; i++) {
            sim.step(FIXED_DT, neutral);
          }
          expect(st.pushOff.ready).toBe(true);
          let sawWipeout = false;
          sim.step(FIXED_DT, { ...neutral, pushOff: true, pushOffDir: choice.pushDir, pushOffPower: 0.8 });
          for (let i = 0; i < 500; i++) {
            const steer = st.campaign.inGoalStage
              ? Math.max(-0.9, Math.min(0.9, (choice.targetX - st.surfaceSample.x) * 0.12))
              : 0;
            sim.step(FIXED_DT, { ...neutral, steer });
            if (st.skierState !== 'skiing') sawWipeout = true;
            if (!st.campaign.inGoalStage && st.surfaceSample.s > 8 && !st.trailWindow.curr.isGoalStage) {
              break;
            }
          }
          expect(sawWipeout, `Ch ${ch} choice gate ${choice.label} caused wipeout`).toBe(false);
          expect(st.campaign.inGoalStage, `Ch ${ch} choice gate ${choice.label} exited goal`).toBe(false);
          if (choice.expectedLevel !== null) {
            expect(st.campaign.levelNumber, `Ch ${ch} choice gate ${choice.label} level`).toBe(
              choice.expectedLevel,
            );
          } else {
            expect(st.gameMode).toBe('endless');
          }
        }
      }
    } finally {
      sim.dispose();
    }
  });

  it('computes exact double-value chapter Smax (levelMaxScore) across traversed segments without double-counting and ticks goalStageElapsedSec', () => {
    const ctrl = new CampaignController();
    ctrl.startLevel(1337, 1, 'start');
    ctrl.recordTraversedSegmentMaxScore(10, 600);
    ctrl.recordTraversedSegmentMaxScore(10, 600); // dedup same segment immediately
    ctrl.recordTraversedSegmentMaxScore(11, 1400);
    ctrl.recordTraversedSegmentMaxScore(10, 600); // dedup non-adjacent repeat
    ctrl.recordTraversedSegmentMaxScore(12, Number.NaN);
    ctrl.recordTraversedSegmentMaxScore(13, -50);
    expect(ctrl.state.levelMaxScore).toBe(2000);
    ctrl.stepActiveMetrics(0.5, 10, 1);
    expect(ctrl.state.levelElapsedSec).toBeCloseTo(0.5, 5);
    expect(ctrl.state.goalStageElapsedSec).toBe(0);

    expect(ctrl.latchGoalReached(12, 500, 3, 1, 98765)).toBe(true);
    ctrl.recordTraversedSegmentMaxScore(99, 9999); // ignored inside Goal Stage
    expect(ctrl.state.levelMaxScore).toBe(2000);
    expect(ctrl.state.goalStageSeed).toBe(98765);
    ctrl.stepActiveMetrics(0.75, 0, 3);
    expect(ctrl.state.levelElapsedSec).toBeCloseTo(0.5, 5);
    expect(ctrl.state.goalStageElapsedSec).toBeCloseTo(0.75, 5);

    // Replay resets levelMaxScore and goalStageElapsedSec cleanly
    ctrl.prepareReplay();
    expect(ctrl.state.levelMaxScore).toBe(0);
    expect(ctrl.state.goalStageElapsedSec).toBe(0);

    // LayoutEngine.bakeSegment matches exact sum of 2x basePoints across all spawned presents (entry, piste, aerial, goal)
    const win = new TrailWindow(4242, 'sunny-blue', undefined, undefined, false, undefined, 'normal', {
      levelNumber: 1,
      treeDepth: 2,
      startStageId: 'sunny-blue',
      allowedStageIds: ['sunny-blue', 'powder-bowl'],
      modifiers: { extraHalfWidthM: 0, pitchScale: 1, obstacleSpacingScale: 1, creaturesEnabled: false },
      isFinaleLevel: false,
    });
    const field = new MountainField(win);
    const engine = new LayoutEngine(4242);
    const pools = new EntityPools();
    const expectedDoublePts = (seg: { readonly id: number }): number => {
      let mult = GOLDEN_GLOW_TUNING.pointMultiplier;
      for (let i = 0; i < pools.slalomGates.count; i++) {
        if (
          pools.slalomGates.segmentIds[i] === seg.id &&
          pools.slalomGates.markerStyle[i] === 0
        ) {
          const gm = pools.slalomGates.pointMultiplier[i]!;
          if (gm > mult) mult = gm;
        }
      }
      let sum = 0;
      for (let i = 0; i < pools.presents.count; i++) {
        if (pools.presents.segmentIds[i] === seg.id) {
          const def = getPresentDef(pools.presents.defIds[i]!);
          if (def) {
            sum += Math.round(def.basePoints * mult);
          }
        }
      }
      return sum;
    };

    const entryBake = engine.bakeSegment(win.curr, pools, field);
    expect(entryBake.presentCount).toBeGreaterThan(0);
    expect(entryBake.maxDoublePresentPoints).toBe(expectedDoublePts(win.curr));
    expect(win.curr.maxDoublePresentPoints).toBe(entryBake.maxDoublePresentPoints);
    expect(win.curr.forkBenchmarkMaxPoints).toBeGreaterThanOrEqual(win.curr.maxDoublePresentPoints);

    const frame = createSpineFrameOut();
    for (let hop = 0; hop < 6 && !win.curr.isGoalStage; hop++) {
      const next = win.nextLeft ?? win.nextCenter;
      if (!next) break;
      const bake = engine.bakeSegment(next, pools, field);
      expect(bake.maxDoublePresentPoints).toBe(expectedDoublePts(next));
      expect(next.maxDoublePresentPoints).toBe(bake.maxDoublePresentPoints);
      expect(next.forkBenchmarkMaxPoints).toBeGreaterThanOrEqual(next.maxDoublePresentPoints);
      if (next.isGoalStage) {
        expect(bake.presentCount).toBe(0);
        expect(bake.maxDoublePresentPoints).toBe(0);
      }
      const advS = Math.max(45, next.length * 0.45);
      next.sampleSpineFrame(advS, frame);
      win.updateProgression(next.id, advS, 40, frame.posX, frame.posZ);
    }

    // End-to-end SkiSimulation verification
    const sim = new SkiSimulation({ seed: 2026, gameMode: 'campaign', campaignLevel: 1 });
    try {
      const st = sim.getState();
      const neutral = createMutablePlayerIntent();
      let entryExpected = 0;
      for (let i = 0; i < st.entities.presents.count; i++) {
        if (st.entities.presents.segmentIds[i] === st.trailWindow.curr.id) {
          const def = getPresentDef(st.entities.presents.defIds[i]!);
          if (def) entryExpected += Math.round(def.basePoints * GOLDEN_GLOW_TUNING.pointMultiplier);
        }
      }
      expect(entryExpected).toBeGreaterThan(0);
      expect(st.campaign.levelMaxScore).toBe(entryExpected);

      expect(sim.jumpToGoalStageForQA()).toBe(true);
      expect(st.campaign.inGoalStage).toBe(true);
      expect(st.campaign.levelMaxScore).toBeGreaterThan(entryExpected);
      expect(st.campaign.goalStageSeed).toBe(st.trailWindow.curr.seed);
      const frozenElapsed = st.campaign.levelElapsedSec;
      const startGoalElapsed = st.campaign.goalStageElapsedSec;
      for (let i = 0; i < 60; i++) {
        sim.step(FIXED_DT, neutral);
      }
      expect(st.campaign.goalStageElapsedSec).toBeGreaterThan(startGoalElapsed + 0.8);
      expect(st.campaign.levelElapsedSec).toBeCloseTo(frozenElapsed, 5);

      sim.startCampaignLevel(2, 'next');
      expect(st.campaign.goalStageElapsedSec).toBe(0);
      expect(st.campaign.levelNumber).toBe(2);
      let ch2EntryExpected = 0;
      for (let i = 0; i < st.entities.presents.count; i++) {
        if (st.entities.presents.segmentIds[i] === st.trailWindow.curr.id) {
          const def = getPresentDef(st.entities.presents.defIds[i]!);
          if (def) ch2EntryExpected += Math.round(def.basePoints * GOLDEN_GLOW_TUNING.pointMultiplier);
        }
      }
      expect(st.campaign.levelMaxScore).toBe(ch2EntryExpected);
    } finally {
      sim.dispose();
    }
  });

  it('replays the chapter with whiteout_angels on Campaign crevasse wipeout while keeping side-chasm airlift', () => {
    // 1. Find a deterministic Level 9 frostbite-crevasse seed with a crevasse and Level 8 seed with side-chasm only
    let crevasseSeed = -1;
    let sideChasmSeed = -1;
    for (let seed = 1; seed <= 80 && (crevasseSeed < 0 || sideChasmSeed < 0); seed++) {
      if (crevasseSeed < 0) {
        const crevProbe = new SkiSimulation({ seed, gameMode: 'campaign', campaignLevel: 9 });
        try {
          crevProbe.startCampaignLevel(9, 'qa', undefined, {
            startStageId: 'frostbite-crevasse',
            startWithLevelEntry: false,
          });
          const curr = (crevProbe as unknown as { trailWindow: TrailWindow }).trailWindow.curr;
          if (curr.crevasseCutout !== undefined) {
            crevasseSeed = seed;
          }
        } finally {
          crevProbe.dispose();
        }
      }
      if (sideChasmSeed < 0) {
        const sideProbe = new SkiSimulation({ seed, gameMode: 'campaign', campaignLevel: 8 });
        try {
          const nextL = (sideProbe as unknown as { trailWindow: TrailWindow }).trailWindow.nextLeft;
          if (
            nextL &&
            nextL.crevasseCutout === undefined &&
            nextL.stage.landscape.right.archetype === 'chasm'
          ) {
            sideChasmSeed = seed;
          }
        } finally {
          sideProbe.dispose();
        }
      }
    }
    expect(crevasseSeed).toBeGreaterThan(0);
    expect(sideChasmSeed).toBeGreaterThan(0);

    // 2. Crevasse wipeout in Campaign triggers whiteout_angels replay (zero helicopter airlift)
    const sim = new SkiSimulation({ seed: crevasseSeed, gameMode: 'campaign', campaignLevel: 9 });
    try {
      sim.startCampaignLevel(9, 'qa', undefined, {
        startStageId: 'frostbite-crevasse',
        startWithLevelEntry: false,
      });
      const st = sim.getState();
      const crevSeg = (sim as unknown as { trailWindow: TrailWindow }).trailWindow.curr;
      const cc = crevSeg.crevasseCutout!;
      const wipeouts: string[] = [];
      const crevasseEvents: Array<SimEventMap['LEVEL_CREVASSE_FALL']> = [];
      const timedOutEvents: Array<SimEventMap['LEVEL_TIMED_OUT']> = [];
      const startedEvents: Array<SimEventMap['LEVEL_STARTED']> = [];
      sim.eventBus.on('PLAYER_WIPEOUT', (ev) => wipeouts.push(ev.hazardId));
      sim.eventBus.on('LEVEL_CREVASSE_FALL', (ev) => crevasseEvents.push(ev));
      sim.eventBus.on('LEVEL_TIMED_OUT', (ev) => timedOutEvents.push(ev));
      sim.eventBus.on('LEVEL_STARTED', (ev) => startedEvents.push(ev));

      const startScore = st.campaign.levelStartScore;
      sim.setLevelScoreForQA(450, 3);
      expect(st.score).toBe(startScore + 450);

      // Advance progression onto the crevasse segment and drop cleanly into the fissure off-bridge/ramp
      const anchorX = Number.isFinite(cc.bridgeOffsetX)
        ? cc.bridgeOffsetX
        : Number.isFinite(cc.jumpX)
          ? cc.jumpX
          : 0;
      const lat =
        anchorX >= 0
          ? Math.max(-cc.pisteHalfWidth + 2, anchorX - 7)
          : Math.min(cc.pisteHalfWidth - 2, anchorX + 7);
      const wx = cc.originX + lat * cc.rightX;
      const wz = cc.originZ + lat * cc.rightZ;
      const samp = sim.sampleSurface(wx, wz, crevSeg.id, crevSeg.length * 0.5);
      expect(samp.inChasmZone).toBe(true);
      expect(samp.chasmWipeoutDepth).toBeGreaterThan(0);

      const internal = st as unknown as {
        currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number };
        surfaceSample: ReturnType<typeof sim.sampleSurface>;
      };
      (sim as unknown as { awaitingStartPushOff: boolean }).awaitingStartPushOff = false;
      internal.currSkier.posX = wx;
      internal.currSkier.posZ = wz;
      internal.currSkier.posY =
        Math.min(samp.macroY, samp.nearestSpineY) - (samp.chasmWipeoutDepth + 1.5);
      internal.currSkier.velX = 0;
      internal.currSkier.velY = -5;
      internal.currSkier.velZ = 0;
      internal.surfaceSample.segmentId = crevSeg.id;
      internal.surfaceSample.s = samp.s;
      internal.surfaceSample.inChasmZone = samp.inChasmZone;
      internal.surfaceSample.chasmWipeoutDepth = samp.chasmWipeoutDepth;
      internal.surfaceSample.macroY = samp.macroY;
      internal.surfaceSample.nearestSpineY = samp.nearestSpineY;

      const phasesSeen = new Set<string>();
      const intent = createMutablePlayerIntent();
      for (let t = 0; t < 360; t++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
        expect(st.airlift.active).toBe(false);
        if (st.campaign.transition.active) {
          phasesSeen.add(st.campaign.transition.phase);
          expect(st.campaign.transition.theme).toBe('whiteout_angels');
          expect(st.campaign.transition.kind).toBe('crevasse');
        }
        if (st.campaign.transition.phase === 'awaiting_push_off') {
          break;
        }
      }

      expect(wipeouts).toEqual(['chasm_fall']);
      expect(crevasseEvents).toHaveLength(1);
      expect(timedOutEvents).toHaveLength(0);
      expect(phasesSeen.has('closing')).toBe(true);
      expect(phasesSeen.has('hold')).toBe(true);
      expect(phasesSeen.has('opening')).toBe(true);
      expect(phasesSeen.has('awaiting_push_off')).toBe(true);
      expect(st.campaign.attemptNumber).toBe(2);
      expect(st.score).toBe(startScore);
      expect(startedEvents).toHaveLength(1);
      expect(startedEvents[0]!.reason).toBe('crevasse');
      expect(st.skierState).toBe('skiing');
      expect(st.pushOff.ready).toBe(true);

      // Pushing off exits awaiting_push_off and resumes skiing cleanly
      intent.pushOff = true;
      intent.pushOffPower = 0.75;
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      expect(st.pushOff.ready).toBe(false);
      expect(st.skierState).toBe('skiing');
      expect(st.airlift.active).toBe(false);
    } finally {
      sim.dispose();
    }

    // 3. Regular side-chasm fall outside any crevasse in Campaign STILL triggers helicopter airlift
    const sideSim = new SkiSimulation({
      seed: sideChasmSeed,
      gameMode: 'campaign',
      campaignLevel: 8,
    });
    try {
      const st = sideSim.getState();
      const seg = st.trailWindow.nextLeft!;
      const frame = createSpineFrameOut();
      let found = false;
      let cx = 0;
      let cz = 0;
      let cs = sideSim.sampleSurface(0, 0);
      for (let s = 40; s <= Math.min(220, seg.length - 40) && !found; s += 20) {
        seg.sampleSpineFrame(s, frame);
        const rx = Math.cos(frame.yawRad);
        const rz = -Math.sin(frame.yawRad);
        for (let off = 24; off <= 56; off += 8) {
          const qx = frame.posX + rx * (frame.halfWidth + off);
          const qz = frame.posZ + rz * (frame.halfWidth + off);
          const q = sideSim.sampleSurface(qx, qz, seg.id, s);
          if (q.inChasmZone && q.chasmWipeoutDepth > 0 && q.macroY - q.groundY >= q.chasmWipeoutDepth + 3) {
            cx = qx;
            cz = qz;
            cs = q;
            found = true;
            break;
          }
        }
      }
      expect(found).toBe(true);

      const crevasseEvents: Array<SimEventMap['LEVEL_CREVASSE_FALL']> = [];
      sideSim.eventBus.on('LEVEL_CREVASSE_FALL', (ev) => crevasseEvents.push(ev));

      const internal = st as unknown as {
        currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number };
        surfaceSample: ReturnType<typeof sideSim.sampleSurface>;
      };
      (sideSim as unknown as { awaitingStartPushOff: boolean }).awaitingStartPushOff = false;
      internal.currSkier.posX = cx;
      internal.currSkier.posZ = cz;
      internal.currSkier.posY =
        Math.min(cs.macroY, cs.nearestSpineY) - (cs.chasmWipeoutDepth + 1.0);
      internal.currSkier.velX = 0;
      internal.currSkier.velY = -5;
      internal.currSkier.velZ = 0;
      internal.surfaceSample.segmentId = seg.id;
      internal.surfaceSample.s = cs.s;
      internal.surfaceSample.inChasmZone = cs.inChasmZone;
      internal.surfaceSample.chasmWipeoutDepth = cs.chasmWipeoutDepth;
      internal.surfaceSample.macroY = cs.macroY;
      internal.surfaceSample.nearestSpineY = cs.nearestSpineY;

      let sawAirlift = false;
      const intent = createMutablePlayerIntent();
      for (let t = 0; t < 120; t++) {
        sideSim.savePreviousPoses();
        sideSim.step(FIXED_DT, intent);
        if (st.airlift.active) {
          sawAirlift = true;
          break;
        }
      }
      expect(sawAirlift).toBe(true);
      expect(crevasseEvents).toHaveLength(0);
    } finally {
      sideSim.dispose();
    }
  });

  it('never triggers false crevasse chapter replay for safeX wipeouts on bridge decks or shallow approach lips', () => {
    // Find a Campaign Level 9 frostbite-crevasse seed with a crevasse bridge
    let bridgeSeed = -1;
    for (let seed = 1; seed <= 120 && bridgeSeed < 0; seed++) {
      const probe = new SkiSimulation({ seed, gameMode: 'campaign', campaignLevel: 9 });
      try {
        probe.startCampaignLevel(9, 'qa', undefined, {
          startStageId: 'frostbite-crevasse',
          startWithLevelEntry: false,
        });
        const curr = (probe as unknown as { trailWindow: TrailWindow }).trailWindow.curr;
        if (
          curr.crevasseCutout !== undefined &&
          curr.spine.featureCrevasseCrossing === 'bridge'
        ) {
          bridgeSeed = seed;
        }
      } finally {
        probe.dispose();
      }
    }
    expect(bridgeSeed).toBeGreaterThan(0);

    const sim = new SkiSimulation({ seed: bridgeSeed, gameMode: 'campaign', campaignLevel: 9 });
    try {
      sim.startCampaignLevel(9, 'qa', undefined, {
        startStageId: 'frostbite-crevasse',
        startWithLevelEntry: false,
      });
      const st = sim.getState();
      const crevSeg = (sim as unknown as { trailWindow: TrailWindow }).trailWindow.curr;
      const cc = crevSeg.crevasseCutout!;
      const crevasseEvents: Array<SimEventMap['LEVEL_CREVASSE_FALL']> = [];
      sim.eventBus.on('LEVEL_CREVASSE_FALL', (ev) => crevasseEvents.push(ev));

      const decks = st.entities.decks;
      let bridgeIdx = -1;
      for (let i = 0; i < decks.count; i++) {
        if (decks.segmentIds[i] === crevSeg.id) {
          bridgeIdx = i;
          break;
        }
      }
      expect(bridgeIdx).toBeGreaterThanOrEqual(0);

      const simInternals = sim as unknown as {
        airliftController: {
          onWipeoutStarted: (mode: 'local' | 'safeX') => void;
          resetAll: () => void;
        };
      };
      const internalState = st as unknown as {
        currSkier: { posX: number; posY: number; posZ: number };
        surfaceSample: ReturnType<typeof sim.sampleSurface>;
      };

      // Case 1: Skier standing on bridge deck gets a 'safeX' wipeout -> must airlift, NEVER replay chapter!
      const bx = decks.posX[bridgeIdx]!;
      const by = decks.posY[bridgeIdx]!;
      const bz = decks.posZ[bridgeIdx]!;
      const deckSurf = sim.sampleSurface(bx, bz, crevSeg.id, crevSeg.spine.featureStartS + 14);
      internalState.currSkier.posX = bx;
      internalState.currSkier.posY = by;
      internalState.currSkier.posZ = bz;
      Object.assign(internalState.surfaceSample, deckSurf);
      internalState.surfaceSample.valid = true;
      // Even if macroY sits above deck Y, !onDeck must block crevasse chapter replay
      internalState.surfaceSample.macroY = by + 5.0;

      simInternals.airliftController.onWipeoutStarted('safeX');
      expect(crevasseEvents).toHaveLength(0);
      expect(st.campaign.transition.active).toBe(false);
      expect(st.airlift.active).toBe(true);

      // Case 2: Skier on approach lip (inside lipPadM of crevasse cutout, shallow depth < 1.8m) -> must NOT replay!
      simInternals.airliftController.resetAll();
      const lipX = cc.originX - (cc.halfSpanS + 0.5) * cc.fwdX;
      const lipZ = cc.originZ - (cc.halfSpanS + 0.5) * cc.fwdZ;
      const lipSurf = sim.sampleSurface(lipX, lipZ, crevSeg.id, crevSeg.spine.featureStartS - 1);
      internalState.currSkier.posX = lipX;
      internalState.currSkier.posY = lipSurf.macroY - 0.5;
      internalState.currSkier.posZ = lipZ;
      Object.assign(internalState.surfaceSample, lipSurf);
      internalState.surfaceSample.valid = true;

      simInternals.airliftController.onWipeoutStarted('safeX');
      expect(crevasseEvents).toHaveLength(0);
      expect(st.campaign.transition.active).toBe(false);
      expect(st.airlift.active).toBe(true);
    } finally {
      sim.dispose();
    }
  });

  it('applies per-level entryHalfWidthM independently of Depth 1 stage width and propagates across Goal exits', () => {
    const frame = createSpineFrameOut();
    const expectedEntries: ReadonlyArray<readonly [levelNumber: number, widthM: number]> = [
      [1, 21],
      [2, 10],
      [3, 10],
      [4, 17],
      [5, 13.5],
      [11, 17],
    ];

    for (const [levelNumber, expectedWidth] of expectedEntries) {
      const ctrl = new CampaignController();
      const started = ctrl.startLevel(31415, levelNumber, 'start');
      const win = new TrailWindow(
        started.levelSeed,
        started.levelDef.startStageId,
        undefined,
        undefined,
        false,
        undefined,
        'normal',
        ctrl.buildTreeConfig(),
      );
      expect(win.curr.isLevelEntry, `L${levelNumber} isLevelEntry`).toBe(true);
      win.curr.sampleSpineFrame(0, frame);
      expect(frame.halfWidth, `L${levelNumber} s=0`).toBeCloseTo(expectedWidth, 3);
      win.curr.sampleSpineFrame(80, frame);
      expect(frame.halfWidth, `L${levelNumber} s=80`).toBeCloseTo(expectedWidth, 3);

      const endHw = win.curr.getEndPose().halfWidth;
      expect(win.nextLeft).not.toBeNull();
      win.nextLeft!.sampleSpineFrame(0, frame);
      expect(Math.abs(endHw - frame.halfWidth), `L${levelNumber} seam match`).toBeLessThan(1e-4);
    }

    // Mismatched custom entryHalfWidthM (narrow 9.5m) into wide meadow-bowl ([19, 23] -> 21m)
    const lv1 = getCampaignLevelDef(1)!;
    const customTree = {
      levelNumber: lv1.levelNumber,
      treeDepth: lv1.treeDepth,
      entryHalfWidthM: 9.5,
      startStageId: 'meadow-bowl',
      allowedStageIds: lv1.allowedStageIds,
      modifiers: lv1.modifiers,
      isFinaleLevel: false,
    };
    const mismatchWin = new TrailWindow(
      27182,
      'meadow-bowl',
      undefined,
      undefined,
      false,
      undefined,
      'normal',
      customTree,
    );
    expect(mismatchWin.curr.isLevelEntry).toBe(true);
    for (const s of [0, 50, 100]) {
      mismatchWin.curr.sampleSpineFrame(s, frame);
      expect(frame.halfWidth, `mismatch s=${s}`).toBeCloseTo(9.5, 3);
    }
    const mismatchEndHw = mismatchWin.curr.getEndPose().halfWidth;
    expect(mismatchEndHw).toBeCloseTo(21, 3);
    mismatchWin.nextLeft!.sampleSpineFrame(0, frame);
    expect(Math.abs(mismatchEndHw - frame.halfWidth)).toBeLessThan(1e-4);

    // Goal Stage exit propagates destination level's entryHalfWidthM
    const l1Ctrl = new CampaignController();
    const l1Start = l1Ctrl.startLevel(4242, 1, 'start');
    const goalWin = new TrailWindow(
      l1Start.levelSeed,
      l1Start.levelDef.startStageId,
      undefined,
      undefined,
      false,
      undefined,
      'normal',
      l1Ctrl.buildTreeConfig(),
    );
    advanceWindowToGoalStage(goalWin);
    expect(goalWin.curr.isGoalStage).toBe(true);
    expect(goalWin.nextCenter?.branchCampaignTree?.entryHalfWidthM).toBe(10);
    expect(goalWin.nextLeft?.branchCampaignTree?.entryHalfWidthM).toBe(21);
  });
});
