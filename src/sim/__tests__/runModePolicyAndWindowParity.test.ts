import { describe, expect, it } from 'vitest';
import { getCampaignLevelDef } from '../../content/campaignLevels';
import { PROGRESSIVE_DIFFICULTY_TUNING, DEFAULT_GAMEPLAY_TUNING } from '../../content/gameplayTuning';
import { DEFAULT_ENTRY_STAGE_ID, getStageDef, STAGE_BLIZZARD_RIDGE, STAGE_POWDER_BOWL } from '../../content/stages';
import { buildCampaignTreeConfig } from '../campaignController';
import type { GameMode, TrailBranchSlot } from '../contracts';
import {
  CAMPAIGN_RUN_MODE_POLICY,
  collectBranchEligibleForkTargets,
  ENDLESS_RUN_MODE_POLICY,
  isBranchChildGoalStage,
  resolveBranchExtraHalfWidthM,
  resolveBranchPitchScale,
  resolveRunModePolicy,
  shouldBranchSegmentFork,
  shouldHighlightClimaxCrevasseBranch,
  SUNSET_RUN_MODE_POLICY,
} from '../runModePolicy';
import { SkiSimulation } from '../skiSimulation';
import type { TrailSegment } from '../trailSegment';
import type { TrailSpine } from '../trailSpine';
import { TrailWindow } from '../trailWindow';

/**
 * Pure-JS 64-bit FNV-1a hasher (zero Node-only imports) that quantizes float64 values
 * (~3.6e-12 relative precision) so 1-ULP transcendental differences across V8/Node versions
 * (e.g. Math.pow on Node 22 vs 24) hash identically while still catching sub-nanometer drift.
 */
class BitHasher {
  private readonly buf = new ArrayBuffer(8);
  private readonly view = new DataView(this.buf);
  private hash = 0xcbf29ce484222325n;
  private static readonly PRIME = 0x100000001b3n;
  private static readonly MASK = 0xffffffffffffffffn;

  byte(b: number): this {
    this.hash ^= BigInt(b & 0xff);
    this.hash = (this.hash * BitHasher.PRIME) & BitHasher.MASK;
    return this;
  }

  i32(n: number): this {
    this.view.setInt32(0, n, true);
    for (let i = 0; i < 4; i++) this.byte(this.view.getUint8(i));
    return this;
  }

  bool(b: boolean): this {
    return this.byte(b ? 1 : 0);
  }

  f64(n: number): this {
    if (Number.isNaN(n)) {
      this.view.setBigUint64(0, 0x7ff8000000000000n, true);
    } else if (!Number.isFinite(n)) {
      this.view.setFloat64(0, n, true);
    } else if (Math.abs(n) < 1e-12) {
      this.view.setBigUint64(0, 0n, true);
    } else {
      this.view.setFloat64(0, n, true);
      // Round away the bottom 14 mantissa bits (~3.6e-12 relative precision) so 1-ULP
      // transcendental differences across V8/Node versions (e.g. Math.pow on Node 22 vs 24)
      // hash identically while still catching sub-nanometer geometry drift.
      const raw = this.view.getBigUint64(0, true);
      const sign = raw & 0x8000000000000000n;
      const mag = raw & 0x7fffffffffffffffn;
      const roundedMag = (mag + 0x2000n) & ~0x3fffn;
      this.view.setBigUint64(0, sign | roundedMag, true);
    }
    for (let i = 0; i < 8; i++) this.byte(this.view.getUint8(i));
    return this;
  }

  str(s: string | null | undefined): this {
    if (s == null) return this.byte(0xff);
    this.i32(s.length);
    for (let i = 0; i < s.length; i++) {
      const code = s.charCodeAt(i);
      this.byte(code & 0xff);
      this.byte((code >>> 8) & 0xff);
    }
    return this;
  }

  hex(): string {
    return this.hash.toString(16).padStart(16, '0');
  }
}

function hashSpineSummary(h: BitHasher, sp: TrailSpine | null): void {
  if (!sp) {
    h.byte(0);
    return;
  }
  const end = sp.getEndPose();
  h.byte(1)
    .i32(sp.id)
    .str(sp.stageId)
    .i32(sp.seed)
    .f64(sp.length)
    .f64(sp.startDistanceM)
    .bool(sp.progressiveDifficulty)
    .i32(sp.treeDepth)
    .bool(sp.isGoalStage)
    .bool(sp.isFinaleGoalStage)
    .bool(sp.isLevelEntry)
    .bool(sp.isSideSpur)
    .str(sp.spurTheme)
    .str(sp.goalBranchChoice)
    .bool(sp.fork.hasFork)
    .str(sp.fork.leftStageId)
    .str(sp.fork.rightStageId)
    .str(sp.fork.leftContract?.kind ?? null)
    .str(sp.fork.rightContract?.kind ?? null)
    .str(sp.fork.leftDifficultyRole ?? null)
    .str(sp.fork.rightDifficultyRole ?? null)
    .str(sp.fork.forkSide)
    .f64(sp.fork.seamWorldX)
    .f64(sp.fork.seamWorldY)
    .f64(sp.fork.seamWorldZ)
    .f64(sp.fork.seamYawRad)
    .str(sp.pacingPlan.forkContract?.kind ?? null)
    .str(sp.pacingPlan.forkDifficultyRole)
    .str(sp.pacingPlan.chapterPhase ?? null)
    .str(sp.pacingPlan.courierEnvelope?.minSkier.id ?? null)
    .f64(end.posX)
    .f64(end.posY)
    .f64(end.posZ)
    .f64(end.yawRad)
    .f64(end.pitchRad)
    .f64(end.halfWidth)
    .f64(sp.boundsMinX)
    .f64(sp.boundsMaxX)
    .f64(sp.boundsMinZ)
    .f64(sp.boundsMaxZ);
}

function hashSegmentSummary(h: BitHasher, seg: TrailSegment | null): void {
  if (!seg) {
    h.byte(0);
    return;
  }
  h.byte(1).str(seg.slot).i32(seg.sideSpurs.length);
  hashSpineSummary(h, seg.spine);
  for (const spur of seg.sideSpurs) {
    hashSpineSummary(h, spur.spine);
  }
}

function hashWindow(tw: TrailWindow): string {
  const h = new BitHasher();
  h.bool(tw.isProgressiveDifficulty).str(tw.currentForkMode);
  const steps = tw.getCommittedBranchSteps();
  h.i32(steps.length);
  for (const st of steps) h.str(st);

  hashSegmentSummary(h, tw.prev);
  hashSegmentSummary(h, tw.curr);
  hashSegmentSummary(h, tw.nextLeft);
  hashSegmentSummary(h, tw.nextCenter);
  hashSegmentSummary(h, tw.nextRight);

  h.i32(tw.horizonSpines.length);
  for (const sp of tw.horizonSpines) hashSpineSummary(h, sp);

  h.i32(tw.horizon2Spines.length);
  for (const sp of tw.horizon2Spines) hashSpineSummary(h, sp);

  h.i32(tw.lookaheadLandmarks.length);
  for (const lm of tw.lookaheadLandmarks) {
    h.str(lm.id)
      .str(lm.kind)
      .i32(lm.segmentId)
      .str(lm.badgeStageId ?? null)
      .str(lm.forkSide ?? null)
      .f64(lm.worldX)
      .f64(lm.worldY)
      .f64(lm.worldZ)
      .f64(lm.yawRad);
  }

  h.i32(tw.ghostSpines.length);
  for (const sp of tw.ghostSpines) {
    h.i32(sp.id).str(sp.stageId);
  }
  return h.hex();
}

function advanceToGoalStage(tw: TrailWindow, pattern: readonly TrailBranchSlot[]): void {
  for (let i = 0; i < 40 && !tw.curr.isGoalStage; i++) {
    const slot: TrailBranchSlot =
      tw.nextRight !== null ? (pattern[i % pattern.length] ?? 'left') : 'left';
    const ok = tw.replayBranchSteps([slot]);
    if (!ok) {
      if (!tw.replayBranchSteps(['left'])) break;
    }
  }
}

function hashSimAndCheckpoint(mode: GameMode, seed: number, campaignLevel?: number): string {
  const sim = new SkiSimulation({
    seed,
    gameMode: mode,
    campaignLevel,
    startStageId: mode === 'campaign' ? undefined : DEFAULT_ENTRY_STAGE_ID,
  });
  try {
    sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false, pushOff: true });
    for (let t = 0; t < 89; t++) {
      sim.step(1 / 60, { steer: Math.sin(t * 0.1) * 0.25, pointerSteerDelta: 0, brake: false });
    }
    const st1 = sim.getState();
    const h = new BitHasher();
    h.str(st1.gameMode)
      .bool(st1.clockEnabled)
      .f64(st1.timeRemainingSec)
      .f64(st1.maxTimeSec)
      .f64(st1.clockDrainRate)
      .f64(st1.sunsetProgress)
      .f64(st1.currSkier.posX)
      .f64(st1.currSkier.posY)
      .f64(st1.currSkier.posZ)
      .f64(st1.currSkier.velX)
      .f64(st1.currSkier.velY)
      .f64(st1.currSkier.velZ)
      .i32(st1.trailWindow.curr.id)
      .str(st1.trailWindow.curr.stageId)
      .i32(st1.trailWindow.curr.seed);

    const cp = sim.getLatestCheckpoint();
    if (!cp) throw new Error(`Expected checkpoint for mode=${mode}`);
    const cpClone = JSON.parse(JSON.stringify(cp));

    const sim2 = new SkiSimulation({
      seed: 99999,
      gameMode: 'endless',
      startStageId: DEFAULT_ENTRY_STAGE_ID,
    });
    try {
      const restored = sim2.restoreFromCheckpoint(cpClone);
      h.bool(restored);
      sim2.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false, pushOff: true });
      for (let t = 0; t < 59; t++) {
        sim2.step(1 / 60, { steer: 0.15, pointerSteerDelta: 0, brake: false });
      }
      const st2 = sim2.getState();
      h.str(st2.gameMode)
        .bool(st2.clockEnabled)
        .f64(st2.timeRemainingSec)
        .f64(st2.maxTimeSec)
        .f64(st2.clockDrainRate)
        .f64(st2.sunsetProgress)
        .f64(st2.currSkier.posX)
        .f64(st2.currSkier.posY)
        .f64(st2.currSkier.posZ)
        .f64(st2.currSkier.velX)
        .f64(st2.currSkier.velY)
        .f64(st2.currSkier.velZ)
        .i32(st2.trailWindow.curr.id)
        .str(st2.trailWindow.curr.stageId)
        .i32(st2.trailWindow.curr.seed);
      return h.hex();
    } finally {
      sim2.dispose();
    }
  } finally {
    sim.dispose();
  }
}

function buildParityDigests(): Record<string, string> {
  const digests: Record<string, string> = {};

  // 1. Campaign L1 -> Goal Stage -> 3-way exit (next, replay, restart)
  const lv1 = getCampaignLevelDef(1)!;
  const lv1Tree = buildCampaignTreeConfig(lv1);
  for (const exitSlot of ['center', 'left', 'right'] as const) {
    const tw = new TrailWindow(
      1001,
      lv1.startStageId,
      undefined,
      undefined,
      false,
      undefined,
      'normal',
      lv1Tree,
    );
    advanceToGoalStage(tw, ['left', 'right', 'left']);
    if (!tw.curr.isGoalStage) {
      throw new Error(`Expected L1 to reach Goal Stage (got ${tw.curr.stageId})`);
    }
    if (exitSlot === 'center') {
      digests.campaign_l1_goal_stage = hashWindow(tw);
    }
    tw.replayBranchSteps([exitSlot]);
    digests[`campaign_l1_after_${exitSlot}`] = hashWindow(tw);
  }

  // 2. Campaign L6 (climax crevasse highlighting) & L12 finale -> Endless exit
  const lv6 = getCampaignLevelDef(6)!;
  const twL6 = new TrailWindow(
    1006,
    lv6.startStageId,
    undefined,
    undefined,
    false,
    undefined,
    'normal',
    buildCampaignTreeConfig(lv6),
  );
  advanceToGoalStage(twL6, ['right', 'left', 'right']);
  digests.campaign_l6_goal_stage = hashWindow(twL6);

  const lv12 = getCampaignLevelDef(12)!;
  const twL12 = new TrailWindow(
    1012,
    lv12.startStageId,
    undefined,
    undefined,
    false,
    undefined,
    'normal',
    buildCampaignTreeConfig(lv12),
  );
  advanceToGoalStage(twL12, ['left', 'right']);
  digests.campaign_l12_goal_stage = hashWindow(twL12);
  twL12.replayBranchSteps(['center']);
  digests.campaign_l12_after_endless_exit = hashWindow(twL12);

  // 3. Endless progressive traversal (10 forks) + deferred replay parity + lock & tour modes
  const steps: TrailBranchSlot[] = [
    'left',
    'right',
    'left',
    'left',
    'right',
    'right',
    'left',
    'right',
    'left',
    'right',
  ];
  const twEndInc = new TrailWindow(2025, DEFAULT_ENTRY_STAGE_ID, undefined, undefined, true);
  for (let i = 0; i < steps.length; i++) {
    const slot = steps[i]!;
    const targetSeg = slot === 'left' ? twEndInc.nextLeft! : twEndInc.nextRight!;
    twEndInc.updateProgression(targetSeg.id, 60, 40, 0, 0);
  }
  const incDigest = hashWindow(twEndInc);

  const twEndDef = new TrailWindow(2025, DEFAULT_ENTRY_STAGE_ID, undefined, undefined, true, undefined, 'normal', null, true);
  twEndDef.reset(2025, DEFAULT_ENTRY_STAGE_ID, {
    progressiveDifficulty: true,
    deferSegmentCreation: true,
  });
  twEndDef.replayBranchSteps(steps, 40);
  twEndDef.finalizeDeferredReset();
  const defDigest = hashWindow(twEndDef);
  expect(defDigest).toBe(incDigest);
  digests.endless_10_forks = incDigest;

  const twLock = new TrailWindow(3001, DEFAULT_ENTRY_STAGE_ID, undefined, undefined, false, undefined, 'lock');
  twLock.replayBranchSteps(['left', 'right']);
  digests.fork_mode_lock = hashWindow(twLock);

  const twTour = new TrailWindow(3002, DEFAULT_ENTRY_STAGE_ID, undefined, undefined, false, undefined, 'tour');
  twTour.replayBranchSteps(['right', 'left']);
  digests.fork_mode_tour = hashWindow(twTour);

  // 4. SkiSimulation + DaylightClockController + RunCheckpoint parity across Campaign / Endless / Sunset
  digests.sim_cp_campaign = hashSimAndCheckpoint('campaign', 4001, 1);
  digests.sim_cp_endless = hashSimAndCheckpoint('endless', 4002);
  digests.sim_cp_sunset = hashSimAndCheckpoint('sunset', 4003);

  return digests;
}

// Baseline reflects cubic Hermite C1 lutPosY, uniform 0.5m snow physics, Float64 toroidal height cache, and per-character minSpeed pole propulsion.
const EXPECTED_DIGESTS: Readonly<Record<string, string>> = {
  campaign_l12_after_endless_exit: '6b9a7609ac35b7c9',
  campaign_l12_goal_stage: '7080d3f439befef6',
  campaign_l1_after_center: '21dd80e7e2c5cce1',
  campaign_l1_after_left: 'ba6b7ff73c44cde2',
  campaign_l1_after_right: '93dcb915f32735b5',
  campaign_l1_goal_stage: '9eedd70d4b0ebe7c',
  campaign_l6_goal_stage: 'e4b2e5511a3966ac',
  endless_10_forks: 'c2becc2abcab0e34',
  fork_mode_lock: 'a551031e3e798323',
  fork_mode_tour: '0999d169b7308b49',
  sim_cp_campaign: '1d74642295b16464',
  sim_cp_endless: '66a1574a075008d7',
  sim_cp_sunset: 'b92f998d8dac1f71',
};

describe('TrailWindow & RunModePolicy bit-identity parity', () => {
  it('matches pre-refactor bit-exact topology, lookahead, and checkpoint hashes', () => {
    expect(buildParityDigests()).toEqual(EXPECTED_DIGESTS);
  });

  it('resolves RunModePolicy behaviors and branch topology helpers cleanly', () => {
    expect(resolveRunModePolicy('campaign')).toBe(CAMPAIGN_RUN_MODE_POLICY);
    expect(resolveRunModePolicy('endless')).toBe(ENDLESS_RUN_MODE_POLICY);
    expect(resolveRunModePolicy('sunset')).toBe(SUNSET_RUN_MODE_POLICY);

    const sunsetTuning = DEFAULT_GAMEPLAY_TUNING.sunsetClock;
    expect(CAMPAIGN_RUN_MODE_POLICY.hasFiniteChapters).toBe(true);
    expect(CAMPAIGN_RUN_MODE_POLICY.crevasseWipeoutConsequence).toBe('chapter_replay');
    expect(CAMPAIGN_RUN_MODE_POLICY.initialCheckpointKind).toBe('chapter_start');
    expect(CAMPAIGN_RUN_MODE_POLICY.resolveClockDrainRate(30, sunsetTuning)).toBe(1.0);
    expect(CAMPAIGN_RUN_MODE_POLICY.resolveInitialClockDrainRate(true, false, sunsetTuning)).toBe(1.0);
    expect(CAMPAIGN_RUN_MODE_POLICY.resolveInitialClockDrainRate(true, true, sunsetTuning)).toBe(0);

    expect(ENDLESS_RUN_MODE_POLICY.clockEnabled).toBe(false);
    expect(ENDLESS_RUN_MODE_POLICY.usesEndlessDayNightCycle).toBe(true);
    expect(ENDLESS_RUN_MODE_POLICY.crevasseWipeoutConsequence).toBe('airlift');
    expect(ENDLESS_RUN_MODE_POLICY.initialCheckpointKind).toBe('endless_start');
    expect(ENDLESS_RUN_MODE_POLICY.resolveInitialClockDrainRate(false, true, sunsetTuning)).toBe(1);

    expect(SUNSET_RUN_MODE_POLICY.defaultProgressiveDifficulty).toBe(true);
    expect(SUNSET_RUN_MODE_POLICY.clockEnabled).toBe(true);
    expect(SUNSET_RUN_MODE_POLICY.clockExpiryConsequence).toBe('sunset_game_over');
    expect(SUNSET_RUN_MODE_POLICY.resolveClockDrainRate(60, sunsetTuning)).toBeGreaterThanOrEqual(
      sunsetTuning.baseDrainRate,
    );
    expect(SUNSET_RUN_MODE_POLICY.resolveInitialClockDrainRate(true, false, sunsetTuning)).toBe(
      sunsetTuning.baseDrainRate,
    );

    const lv6 = getCampaignLevelDef(6)!;
    const lv6Tree = buildCampaignTreeConfig(lv6);
    expect(shouldBranchSegmentFork(1, false, lv6Tree)).toBe(true);
    expect(shouldBranchSegmentFork(lv6Tree.treeDepth, false, lv6Tree)).toBe(false);
    expect(shouldBranchSegmentFork(1, true, null)).toBe(false);
    expect(shouldBranchSegmentFork(10, false, null)).toBe(true);
    expect(isBranchChildGoalStage(lv6Tree.treeDepth, false, lv6Tree)).toBe(true);
    expect(isBranchChildGoalStage(lv6Tree.treeDepth, true, lv6Tree)).toBe(false);
    expect(isBranchChildGoalStage(10, false, null)).toBe(false);

    expect(resolveBranchExtraHalfWidthM(0, lv6Tree, false, PROGRESSIVE_DIFFICULTY_TUNING)).toBe(
      lv6Tree.modifiers.extraHalfWidthM,
    );
    expect(resolveBranchPitchScale(0, false, lv6Tree, false, PROGRESSIVE_DIFFICULTY_TUNING)).toBe(
      lv6Tree.modifiers.pitchScale,
    );
    expect(resolveBranchPitchScale(0, true, lv6Tree, false, PROGRESSIVE_DIFFICULTY_TUNING)).toBe(1.0);

    const outValid: string[] = [];
    collectBranchEligibleForkTargets(
      STAGE_POWDER_BOWL,
      0,
      lv6Tree,
      false,
      STAGE_POWDER_BOWL.id,
      PROGRESSIVE_DIFFICULTY_TUNING,
      getStageDef,
      outValid,
    );
    expect(outValid.length).toBeGreaterThanOrEqual(2);
    for (const id of outValid) {
      expect(lv6Tree.allowedStageIds).toContain(id);
    }

    collectBranchEligibleForkTargets(
      STAGE_POWDER_BOWL,
      0,
      null,
      true,
      STAGE_POWDER_BOWL.id,
      PROGRESSIVE_DIFFICULTY_TUNING,
      getStageDef,
      outValid,
    );
    expect(outValid).not.toContain(STAGE_BLIZZARD_RIDGE.id);
    expect(shouldHighlightClimaxCrevasseBranch(lv6Tree.treeDepth - 2, lv6Tree)).toBe(true);
    expect(shouldHighlightClimaxCrevasseBranch(1, null)).toBe(false);
  });
});
