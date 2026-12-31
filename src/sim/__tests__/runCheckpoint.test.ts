import { describe, expect, it } from 'vitest';
import { FIXED_DT } from '../../core/fixedLoop';
import { clamp } from '../../core/math';
import {
  computeEndlessDayNightProgress,
  GOAL_STOP_TARGET_S,
  PUSH_OFF_TUNING,
} from '../../content/campaignLevels';
import {
  RUN_CHECKPOINT_SCHEMA_VERSION,
  createMutablePlayerIntent,
  createSpineFrameOut,
  validateRunCheckpoint,
  type ReadonlySimState,
  type RunCheckpoint,
  type TrailBranchSlot,
} from '../contracts';
import { EntityPools } from '../entityPools';
import { LayoutEngine } from '../layoutEngine';
import { MountainField } from '../mountainField';
import { SkiSimulation } from '../skiSimulation';
import { TrailWindow } from '../trailWindow';

interface AbsEntitySummary {
  readonly defId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

function summarizeSegmentPool(
  pool: {
    readonly count: number;
    readonly segmentIds: { readonly length: number; readonly [i: number]: number };
    readonly defIds?: readonly string[];
    readonly posX: { readonly [i: number]: number };
    readonly posY: { readonly [i: number]: number };
    readonly posZ: { readonly [i: number]: number };
  },
  segmentIds: ReadonlySet<number>,
  ox: number,
  oy: number,
  oz: number,
): AbsEntitySummary[] {
  const out: AbsEntitySummary[] = [];
  for (let i = 0; i < pool.count; i++) {
    const segId = pool.segmentIds[i]!;
    if (!segmentIds.has(segId)) continue;
    out.push({
      defId: pool.defIds ? pool.defIds[i]! : 'gate',
      x: pool.posX[i]! + ox,
      y: pool.posY[i]! + oy,
      z: pool.posZ[i]! + oz,
    });
  }
  out.sort((a, b) => {
    if (a.defId !== b.defId) return a.defId < b.defId ? -1 : 1;
    if (Math.abs(a.x - b.x) > 1e-4) return a.x - b.x;
    if (Math.abs(a.z - b.z) > 1e-4) return a.z - b.z;
    return a.y - b.y;
  });
  return out;
}

function expectPoolMatchesAbs(
  actual: AbsEntitySummary[],
  expected: AbsEntitySummary[],
  tol = 1e-3,
): void {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < expected.length; i++) {
    expect(actual[i]!.defId).toBe(expected[i]!.defId);
    expect(actual[i]!.x).toBeCloseTo(expected[i]!.x, Math.max(0, Math.round(-Math.log10(tol))));
    expect(actual[i]!.y).toBeCloseTo(expected[i]!.y, Math.max(0, Math.round(-Math.log10(tol))));
    expect(actual[i]!.z).toBeCloseTo(expected[i]!.z, Math.max(0, Math.round(-Math.log10(tol))));
  }
}

function activeNonPrevSegmentIds(state: ReadonlySimState): Set<number> {
  const ids = new Set<number>();
  const tw = state.trailWindow;
  const addWithSpurs = (seg: typeof tw.curr | null): void => {
    if (!seg) return;
    ids.add(seg.id);
    if (seg.sideSpurs) {
      for (let i = 0; i < seg.sideSpurs.length; i++) {
        ids.add(seg.sideSpurs[i]!.id);
      }
    }
  };
  addWithSpurs(tw.curr);
  addWithSpurs(tw.nextLeft);
  addWithSpurs(tw.nextCenter);
  addWithSpurs(tw.nextRight);
  return ids;
}

function pushOffSkier(sim: SkiSimulation, dir = 0, power = 0.7): void {
  const intent = createMutablePlayerIntent();
  intent.pushOff = true;
  intent.pushOffDir = dir;
  intent.pushOffPower = power;
  sim.savePreviousPoses();
  sim.step(FIXED_DT, intent);
}

function steerTowardSafeLine(
  sim: SkiSimulation,
  intent: ReturnType<typeof createMutablePlayerIntent>,
  biasX = 0,
): void {
  const st = sim.getState();
  const tw = st.trailWindow;
  const activeId = st.surfaceSample.segmentId;
  const targetSeg =
    tw.curr.id === activeId
      ? tw.curr
      : tw.nextLeft?.id === activeId
        ? tw.nextLeft
        : tw.nextCenter?.id === activeId
          ? tw.nextCenter
          : tw.nextRight?.id === activeId
            ? tw.nextRight
            : tw.curr;
  const lookS =
    st.surfaceSample.segmentId === targetSeg.id
      ? Math.min(targetSeg.length, st.surfaceSample.s + 14)
      : 14;
  const targetX = targetSeg.sampleSafeX(lookS) + biasX;
  intent.steer = clamp((targetX - st.surfaceSample.x) * 0.16, -1, 1);
  intent.brake = false;
  intent.pushOff = false;
}

function assertAbsStageAndTerrainParity(
  liveState: ReadonlySimState,
  restoredState: ReadonlySimState,
): void {
  const ltw = liveState.trailWindow;
  const rtw = restoredState.trailWindow;
  expect(rtw.curr.stageId).toBe(ltw.curr.stageId);
  expect(rtw.curr.seed).toBe(ltw.curr.seed);
  expect(rtw.curr.length).toBeCloseTo(ltw.curr.length, 6);
  expect(rtw.curr.isGoalStage).toBe(ltw.curr.isGoalStage);
  expect(rtw.nextLeft?.stageId ?? null).toBe(ltw.nextLeft?.stageId ?? null);
  expect(rtw.nextCenter?.stageId ?? null).toBe(ltw.nextCenter?.stageId ?? null);
  expect(rtw.nextRight?.stageId ?? null).toBe(ltw.nextRight?.stageId ?? null);
  expect(rtw.nextLeft?.seed ?? null).toBe(ltw.nextLeft?.seed ?? null);
  expect(rtw.nextCenter?.seed ?? null).toBe(ltw.nextCenter?.seed ?? null);
  expect(rtw.nextRight?.seed ?? null).toBe(ltw.nextRight?.seed ?? null);

  const lFrame = createSpineFrameOut();
  const rFrame = createSpineFrameOut();
  const lOx = liveState.rebase.offsetX;
  const lOy = liveState.rebase.offsetY;
  const lOz = liveState.rebase.offsetZ;
  const rOx = restoredState.rebase.offsetX;
  const rOy = restoredState.rebase.offsetY;
  const rOz = restoredState.rebase.offsetZ;

  for (const frac of [0, 0.25, 0.5, 0.75, 1.0]) {
    const s = ltw.curr.length * frac;
    ltw.curr.sampleSpineFrame(s, lFrame);
    rtw.curr.sampleSpineFrame(s, rFrame);
    expect(rFrame.posX + rOx).toBeCloseTo(lFrame.posX + lOx, 3);
    expect(rFrame.posY + rOy).toBeCloseTo(lFrame.posY + lOy, 3);
    expect(rFrame.posZ + rOz).toBeCloseTo(lFrame.posZ + lOz, 3);
    expect(rFrame.yawRad).toBeCloseTo(lFrame.yawRad, 5);

    const liveH = liveState.mountainField.evaluateHeight(lFrame.posX, lFrame.posZ) + lOy;
    const absX = lFrame.posX + lOx;
    const absZ = lFrame.posZ + lOz;
    const restH =
      restoredState.mountainField.evaluateHeight(absX - rOx, absZ - rOz) + rOy;
    expect(Math.abs(restH - liveH)).toBeLessThan(1e-3);
  }
}

function assertBakedEntitiesMatchAbs(
  expectedState: ReadonlySimState,
  restoredState: ReadonlySimState,
): void {
  const eIds = activeNonPrevSegmentIds(expectedState);
  const rIds = activeNonPrevSegmentIds(restoredState);
  const eOx = expectedState.rebase.offsetX;
  const eOy = expectedState.rebase.offsetY;
  const eOz = expectedState.rebase.offsetZ;
  const rOx = restoredState.rebase.offsetX;
  const rOy = restoredState.rebase.offsetY;
  const rOz = restoredState.rebase.offsetZ;

  expectPoolMatchesAbs(
    summarizeSegmentPool(restoredState.entities.deliveryZones, rIds, rOx, rOy, rOz),
    summarizeSegmentPool(expectedState.entities.deliveryZones, eIds, eOx, eOy, eOz),
  );
  expectPoolMatchesAbs(
    summarizeSegmentPool(restoredState.entities.presents, rIds, rOx, rOy, rOz),
    summarizeSegmentPool(expectedState.entities.presents, eIds, eOx, eOy, eOz),
  );
  expectPoolMatchesAbs(
    summarizeSegmentPool(restoredState.entities.hazards, rIds, rOx, rOy, rOz),
    summarizeSegmentPool(expectedState.entities.hazards, eIds, eOx, eOy, eOz),
  );
  expectPoolMatchesAbs(
    summarizeSegmentPool(restoredState.entities.slalomGates, rIds, rOx, rOy, rOz),
    summarizeSegmentPool(expectedState.entities.slalomGates, eIds, eOx, eOy, eOz),
  );
  expectPoolMatchesAbs(
    summarizeSegmentPool(restoredState.entities.ramps, rIds, rOx, rOy, rOz),
    summarizeSegmentPool(expectedState.entities.ramps, eIds, eOx, eOy, eOz),
  );
  expectPoolMatchesAbs(
    summarizeSegmentPool(restoredState.entities.creatures, rIds, rOx, rOy, rOz),
    summarizeSegmentPool(expectedState.entities.creatures, eIds, eOx, eOy, eOz),
  );
}

describe('RunCheckpoint architecture & deterministic replay', () => {
  it('prunes TrailWindow ghostSpines deterministically regardless of live skierPosX/Z and activeS', () => {
    const winA = new TrailWindow(4242, 'sunny-blue');
    const winB = new TrailWindow(4242, 'sunny-blue');
    const frameA = createSpineFrameOut();
    const frameB = createSpineFrameOut();

    const steps: TrailBranchSlot[] = ['left', 'right', 'left', 'left', 'right', 'left', 'right', 'right', 'left', 'left'];
    for (let i = 0; i < steps.length; i++) {
      const slot = steps[i]!;
      const nextA = slot === 'left' ? winA.nextLeft! : winA.nextRight!;
      const nextB = slot === 'left' ? winB.nextLeft! : winB.nextRight!;
      nextA.sampleSpineFrame(40.5, frameA);
      nextB.sampleSpineFrame(65.0, frameB);
      // Wildly offset lateral skier coordinates must NOT affect pruning or downstream avoidSpines
      winA.updateProgression(nextA.id, 40.5, 40, frameA.posX - 85, frameA.posZ + 42);
      winB.updateProgression(nextB.id, 65.0, 40, frameB.posX + 120, frameB.posZ - 75);
    }

    expect(winA.getCommittedBranchSteps()).toEqual(steps);
    expect(winB.getCommittedBranchSteps()).toEqual(steps);
    expect(winA.curr.id).toBe(winB.curr.id);
    expect(winA.curr.seed).toBe(winB.curr.seed);
    expect(winA.nextLeft?.seed).toBe(winB.nextLeft?.seed);
    expect(winA.nextRight?.seed).toBe(winB.nextRight?.seed);
    expect(winA.ghostSpines.map((g) => g.id)).toEqual(winB.ghostSpines.map((g) => g.id));
    expect(winA.horizonSpines.map((h) => h.id)).toEqual(winB.horizonSpines.map((h) => h.id));

    for (const frac of [0, 0.5, 1]) {
      winA.curr.sampleSpineFrame(winA.curr.length * frac, frameA);
      winB.curr.sampleSpineFrame(winB.curr.length * frac, frameB);
      expect(frameA.posX).toBe(frameB.posX);
      expect(frameA.posY).toBe(frameB.posY);
      expect(frameA.posZ).toBe(frameB.posZ);
      expect(frameA.yawRad).toBe(frameB.yawRad);
    }
  });

  it('produces identical segment-local LayoutEngine/PacingDirector bakes after geometry-only replay', () => {
    const seed = 7771;
    const poolsLive = new EntityPools();
    const layoutLive = new LayoutEngine(seed);
    let liveField: MountainField | undefined;
    const liveWin = new TrailWindow(seed, 'powder-bowl', (seg) => {
      if (liveField) layoutLive.bakeSegment(seg, poolsLive, liveField);
    });
    liveField = new MountainField(liveWin);
    // Reset once so initial segments bake with MountainField attached
    poolsLive.clear();
    layoutLive.reset(seed);
    liveWin.reset(seed, 'powder-bowl');

    const steps: TrailBranchSlot[] = ['left', 'right', 'left', 'right'];
    for (let i = 0; i < steps.length; i++) {
      const slot = steps[i]!;
      const chosen = slot === 'left' ? liveWin.nextLeft! : liveWin.nextRight!;
      liveWin.updateProgression(chosen.id, 45);
    }

    const prevParentGap = liveWin.prev!.prevEndDeliveryGapM;
    const poolsReplay = new EntityPools();
    const layoutReplay = new LayoutEngine(seed);
    let replayField: MountainField | undefined;
    const replayWin = new TrailWindow(seed, 'powder-bowl', (seg) => {
      if (replayField) layoutReplay.bakeSegment(seg, poolsReplay, replayField);
    });
    replayField = new MountainField(replayWin);
    poolsReplay.clear();
    layoutReplay.reset(seed);
    replayWin.reset(seed, 'powder-bowl', { deferSegmentCreation: true });
    expect(replayWin.replayBranchSteps(steps)).toBe(true);
    if (replayWin.prev && replayWin.prev.prevSegmentId !== null) {
      layoutReplay.seedSegmentEndDeliveryGap(replayWin.prev.prevSegmentId, prevParentGap);
    }
    replayWin.finalizeDeferredReset();

    const ids = new Set<number>([
      replayWin.curr.id,
      ...(replayWin.nextLeft ? [replayWin.nextLeft.id] : []),
      ...(replayWin.nextCenter ? [replayWin.nextCenter.id] : []),
      ...(replayWin.nextRight ? [replayWin.nextRight.id] : []),
    ]);
    expectPoolMatchesAbs(
      summarizeSegmentPool(poolsReplay.deliveryZones, ids, 0, 0, 0),
      summarizeSegmentPool(poolsLive.deliveryZones, ids, 0, 0, 0),
      1e-6,
    );
    expectPoolMatchesAbs(
      summarizeSegmentPool(poolsReplay.presents, ids, 0, 0, 0),
      summarizeSegmentPool(poolsLive.presents, ids, 0, 0, 0),
      1e-6,
    );
    expectPoolMatchesAbs(
      summarizeSegmentPool(poolsReplay.hazards, ids, 0, 0, 0),
      summarizeSegmentPool(poolsLive.hazards, ids, 0, 0, 0),
      1e-6,
    );
    expectPoolMatchesAbs(
      summarizeSegmentPool(poolsReplay.slalomGates, ids, 0, 0, 0),
      summarizeSegmentPool(poolsLive.slalomGates, ids, 0, 0, 0),
      1e-6,
    );
    expectPoolMatchesAbs(
      summarizeSegmentPool(poolsReplay.ramps, ids, 0, 0, 0),
      summarizeSegmentPool(poolsLive.ramps, ids, 0, 0, 0),
      1e-6,
    );
    expectPoolMatchesAbs(
      summarizeSegmentPool(poolsReplay.creatures, ids, 0, 0, 0),
      summarizeSegmentPool(poolsLive.creatures, ids, 0, 0, 0),
      1e-6,
    );
  });

  it('rejects malformed checkpoints and leaves live simulation state untouched on failed restore', () => {
    const sim = new SkiSimulation({ seed: 1337, gameMode: 'campaign', campaignLevel: 1 });
    const valid = sim.getLatestCheckpoint()!;
    expect(valid).not.toBeNull();
    expect(validateRunCheckpoint(valid)).not.toBeNull();

    const invalidCases: unknown[] = [
      null,
      { ...valid, schemaVersion: RUN_CHECKPOINT_SCHEMA_VERSION + 1 },
      { ...valid, skierId: 'skier_nonexistent' },
      { ...valid, score: Number.NaN },
      { ...valid, elapsedSec: -1 },
      { ...valid, kind: 'goal_stage' },
      { ...valid, kind: 'endless_start' },
      { ...valid, gameMode: 'endless' },
      { ...valid, campaign: { ...valid.campaign, active: false } },
      { ...valid, campaign: { ...valid.campaign, inGoalStage: true } },
      { ...valid, campaign: { ...valid.campaign, goalStageSeed: 0x1_0000_0000 } },
      { ...valid, world: { ...valid.world, baseSeed: '   ' } },
      { ...valid, world: { ...valid.world, rootAttemptNumber: 0 } },
      { ...valid, world: { ...valid.world, rootGameMode: 'endless', rootCampaignLevel: 0 } },
      { ...valid, world: { ...valid.world, rootStartStageId: 'missing-stage' } },
      { ...valid, world: { ...valid.world, branchSteps: ['up'] } },
      { ...valid, world: { ...valid.world, prevParentEndDeliveryGapM: -5 } },
      {
        ...valid,
        clockEnabled: true,
        maxTimeSec: 60,
        timeRemainingSec: 61,
      },
      {
        ...valid,
        carriedPresents: [{ defId: 'missing_gift', points: 100, timeSec: 1, glowing: false }],
      },
    ];
    for (const bad of invalidCases) {
      expect(validateRunCheckpoint(bad)).toBeNull();
    }

    // terrainExperiment worlds must not latch a checkpoint, and returned checkpoints must be isolated copies
    const expSim = new SkiSimulation({ seed: 1337, gameMode: 'endless' });
    expSim.reset(1337, 'skier_fox', {
      gameMode: 'endless',
      startStageId: 'sunny-blue',
      terrainExperiment: { kind: 'halfpipe' },
    });
    expect(expSim.getLatestCheckpoint()).toBeNull();
    expSim.dispose();

    const copyA = sim.getLatestCheckpoint()!;
    (copyA.world.branchSteps as TrailBranchSlot[]).push('right');
    expect(sim.getLatestCheckpoint()!.world.branchSteps).toEqual([]);

    // Mutate state slightly and ensure failed restore (including invalid replay branch) leaves state intact
    pushOffSkier(sim, 0, 0.6);
    const intent = createMutablePlayerIntent();
    for (let i = 0; i < 40; i++) {
      steerTowardSafeLine(sim, intent);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
    }
    const beforeTick = sim.getState().tickCount;
    const beforeDist = sim.getState().distanceM;
    const beforeSegId = sim.getState().trailWindow.curr.id;

    expect(sim.restoreFromCheckpoint({ ...valid, schemaVersion: 999 })).toBe(false);
    // Right branch does not exist on the single-exit Level Entry segment
    expect(
      sim.restoreFromCheckpoint({
        ...valid,
        world: { ...valid.world, branchSteps: ['right'] },
      }),
    ).toBe(false);
    // Valid schema claiming goal_stage at root depth must fail atomic replay check
    const badGoalCp: RunCheckpoint = {
      ...valid,
      kind: 'goal_stage',
      campaign: { ...valid.campaign, inGoalStage: true },
    };
    expect(sim.restoreFromCheckpoint(badGoalCp)).toBe(false);

    expect(sim.getState().tickCount).toBe(beforeTick);
    expect(sim.getState().distanceM).toBe(beforeDist);
    expect(sim.getState().trailWindow.curr.id).toBe(beforeSegId);
    sim.dispose();
  });

  it('silently accepts legacy saved checkpoints containing world.pacingMode and restores cleanly', () => {
    const sim = new SkiSimulation({ seed: 1337, gameMode: 'campaign', campaignLevel: 1 });
    const base = JSON.parse(JSON.stringify(sim.getLatestCheckpoint())) as Record<string, unknown>;
    sim.dispose();

    for (const legacyMode of ['all', 'baseline']) {
      const legacyJson = {
        ...base,
        world: { ...(base.world as Record<string, unknown>), pacingMode: legacyMode },
      };
      const validated = validateRunCheckpoint(legacyJson);
      expect(validated).not.toBeNull();
      expect('pacingMode' in validated!.world).toBe(false);

      const rest = new SkiSimulation({ seed: 99, gameMode: 'endless' });
      expect(rest.restoreFromCheckpoint(validated!)).toBe(true);
      expect(rest.getState().campaign.levelNumber).toBe(1);
      expect(rest.getState().trailWindow.curr.isLevelEntry).toBe(true);
      rest.dispose();
    }
  });

  it('round-trips Campaign checkpoints across Chapter Start, Forks, Goal Stage, and seamless Chapter 2 exit', () => {
    const sim = new SkiSimulation({
      seed: 2026,
      gameMode: 'campaign',
      campaignLevel: 1,
      skierId: 'skier_fox',
    });

    // 1. Chapter Start checkpoint
    const cpStart = JSON.parse(JSON.stringify(sim.getLatestCheckpoint())) as RunCheckpoint;
    expect(cpStart.kind).toBe('chapter_start');
    expect(cpStart.campaign.levelNumber).toBe(1);
    const restoredStart = new SkiSimulation({ seed: 999, gameMode: 'endless' });
    expect(restoredStart.restoreFromCheckpoint(cpStart)).toBe(true);
    expect(restoredStart.getState().pushOff.ready).toBe(true);
    expect(restoredStart.getState().pushOff.context).toBe('start');
    expect(restoredStart.getState().clockDrainRate).toBe(0);
    assertAbsStageAndTerrainParity(sim.getState(), restoredStart.getState());
    assertBakedEntitiesMatchAbs(sim.getState(), restoredStart.getState());
    restoredStart.dispose();

    // 2. Ski through Chapter 1 forks, collecting presents & verifying Fork #1 and Fork #2 round-trips
    const forkSnapshots: Array<{
      cp: RunCheckpoint;
      score: number;
      delivered: number;
      golden: number;
      carriedCount: number;
      glowSec: number;
      timeRem: number;
      sunset: number;
      currStageId: string;
      currSeed: number;
      nextLeftSeed: number | null;
      nextRightSeed: number | null;
      currSampleX: number;
      currSampleY: number;
      currSampleZ: number;
      absHeightAtMid: number;
      rebaseOx: number;
      rebaseOy: number;
      rebaseOz: number;
      levelNumber: number;
      levelScore: number;
    }> = [];

    sim.eventBus.on('FORK_ENTERED', (ev) => {
      const st = sim.getState();
      const cp = JSON.parse(JSON.stringify(sim.getLatestCheckpoint())) as RunCheckpoint;
      expect(cp.kind).toBe('fork');
      const f = createSpineFrameOut();
      const chosen =
        st.trailWindow.nextLeft && st.trailWindow.nextLeft.id === ev.newSegmentId
          ? st.trailWindow.nextLeft
          : st.trailWindow.nextRight && st.trailWindow.nextRight.id === ev.newSegmentId
            ? st.trailWindow.nextRight
            : st.trailWindow.nextCenter && st.trailWindow.nextCenter.id === ev.newSegmentId
              ? st.trailWindow.nextCenter
              : st.trailWindow.curr;
      chosen.sampleSpineFrame(chosen.length * 0.5, f);
      forkSnapshots.push({
        cp,
        score: st.score,
        delivered: st.deliveredTotal,
        golden: st.goldenPickupsTotal,
        carriedCount: st.carriedCount,
        glowSec: st.goldenGlowRemainingSec,
        timeRem: st.timeRemainingSec,
        sunset: st.sunsetProgress,
        currStageId: chosen.stageId,
        currSeed: chosen.seed,
        nextLeftSeed: st.trailWindow.nextLeft?.seed ?? null,
        nextRightSeed: st.trailWindow.nextRight?.seed ?? null,
        currSampleX: f.posX + st.rebase.offsetX,
        currSampleY: f.posY + st.rebase.offsetY,
        currSampleZ: f.posZ + st.rebase.offsetZ,
        absHeightAtMid:
          st.mountainField.evaluateHeight(f.posX, f.posZ) + st.rebase.offsetY,
        rebaseOx: st.rebase.offsetX,
        rebaseOy: st.rebase.offsetY,
        rebaseOz: st.rebase.offsetZ,
        levelNumber: st.campaign.levelNumber,
        levelScore: st.campaign.levelScore,
      });
    });

    // Inject carried presents + golden glow before crossing Fork #1 to verify backpack + buff restore
    sim.setCarriedPresentsCountForQA(3);
    sim.setGoldenGlowForQA(4.5);
    pushOffSkier(sim, 0, 0.8);

    const intent = createMutablePlayerIntent();
    let goalCp: RunCheckpoint | null = null;
    let ch2StartCp: RunCheckpoint | null = null;
    let seenGoal = false;
    let lastSeq = sim.getCheckpointSequence();
    let goalLatchedState: {
      score: number;
      delivered: number;
      golden: number;
      carriedCount: number;
      stageId: string;
      seed: number;
      timeRem: number;
      levelScore: number;
      levelMaxScore: number;
      sunset: number;
    } | null = null;

    // Keep clock generous so Chapter 1 completes without timeout
    sim.setAutoTimerEnabled(false);
    for (let tick = 0; tick < 26000; tick++) {
      const st = sim.getState();
      if (st.campaign.inGoalStage && !seenGoal) {
        seenGoal = true;
      }
      const seq = sim.getCheckpointSequence();
      if (seq > lastSeq) {
        lastSeq = seq;
        const latest = sim.getLatestCheckpoint()!;
        if (latest.kind === 'goal_stage' && !goalCp) {
          goalCp = JSON.parse(JSON.stringify(latest)) as RunCheckpoint;
          goalLatchedState = {
            score: st.score,
            delivered: st.deliveredTotal,
            golden: st.goldenPickupsTotal,
            carriedCount: st.carriedCount,
            stageId: st.trailWindow.curr.stageId,
            seed: st.trailWindow.curr.seed,
            timeRem: st.timeRemainingSec,
            levelScore: st.campaign.levelScore,
            levelMaxScore: st.campaign.levelMaxScore,
            sunset: st.sunsetProgress,
          };
        } else if (latest.kind === 'chapter_start' && seenGoal && !ch2StartCp) {
          ch2StartCp = JSON.parse(JSON.stringify(latest)) as RunCheckpoint;
          break;
        }
      }

      if (st.pushOff.ready && st.pushOff.context === 'goal') {
        // Push straight through center 'Next Chapter' exit gate
        pushOffSkier(sim, 0, 0.85);
        continue;
      }
      if (st.campaign.inGoalStage) {
        intent.steer = clamp(-st.surfaceSample.x * 0.25, -1, 1);
        intent.brake = false;
        intent.pushOff = false;
      } else {
        steerTowardSafeLine(sim, intent);
      }
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
    }

    expect(forkSnapshots.length).toBeGreaterThanOrEqual(2);
    expect(goalCp).not.toBeNull();
    expect(goalLatchedState).not.toBeNull();
    expect(goalCp!.carriedPresents.length).toBe(0);
    expect(ch2StartCp).not.toBeNull();
    expect(ch2StartCp!.campaign.levelNumber).toBe(2);

    // Verify Fork #1 and Fork #2 restore with exact carried presents / glow / terrain / stage
    for (let i = 0; i < Math.min(2, forkSnapshots.length); i++) {
      const snap = forkSnapshots[i]!;
      const rest = new SkiSimulation({ seed: 11, gameMode: 'endless' });
      expect(rest.restoreFromCheckpoint(snap.cp)).toBe(true);
      const rs = rest.getState();
      expect(rs.pushOff.ready).toBe(true);
      expect(rs.pushOff.context).toBe('start');
      expect(rs.currSkier.speed).toBe(0);
      expect(rs.clockDrainRate).toBe(0);
      expect(rs.score).toBe(snap.score);
      expect(rs.deliveredTotal).toBe(snap.delivered);
      expect(rs.goldenPickupsTotal).toBe(snap.golden);
      expect(rs.carriedCount).toBe(snap.cp.carriedPresents.length);
      for (let k = 0; k < snap.cp.carriedPresents.length; k++) {
        const exp = snap.cp.carriedPresents[k]!;
        expect(rs.carriedPresentDefIds[k]).toBe(exp.defId);
        expect(rs.carriedPresentPoints[k]).toBe(exp.points);
        expect(rs.carriedPresentTimeSec[k]).toBe(exp.timeSec);
        expect(rs.carriedPresentGlowing[k]).toBe(exp.glowing ? 1 : 0);
      }
      expect(rs.goldenGlowRemainingSec).toBeCloseTo(snap.glowSec, 5);
      expect(rs.timeRemainingSec).toBeCloseTo(snap.timeRem, 5);
      expect(rs.sunsetProgress).toBeCloseTo(snap.sunset, 5);
      expect(rs.trailWindow.curr.stageId).toBe(snap.currStageId);
      expect(rs.trailWindow.curr.seed).toBe(snap.currSeed);
      expect(rs.campaign.levelNumber).toBe(snap.levelNumber);
      expect(rs.campaign.levelScore).toBe(snap.score - snap.cp.campaign.snapshotScore);

      const rf = createSpineFrameOut();
      rs.trailWindow.curr.sampleSpineFrame(rs.trailWindow.curr.length * 0.5, rf);
      expect(rf.posX + rs.rebase.offsetX).toBeCloseTo(snap.currSampleX, 3);
      expect(rf.posY + rs.rebase.offsetY).toBeCloseTo(snap.currSampleY, 3);
      expect(rf.posZ + rs.rebase.offsetZ).toBeCloseTo(snap.currSampleZ, 3);
      const restH =
        rs.mountainField.evaluateHeight(
          snap.currSampleX - rs.rebase.offsetX,
          snap.currSampleZ - rs.rebase.offsetZ,
        ) + rs.rebase.offsetY;
      expect(Math.abs(restH - snap.absHeightAtMid)).toBeLessThan(1e-3);

      // Push off resumes skiing cleanly
      pushOffSkier(rest, 0, 0.7);
      expect(rest.getState().pushOff.ready).toBe(false);
      expect(rest.getState().currSkier.speed).toBeGreaterThan(PUSH_OFF_TUNING.minStartSpeedMps * 0.5);
      rest.dispose();
    }

    // Verify Goal Stage restore spawns at GOAL_STOP_TARGET_S with goal push-off ready
    const restGoal = new SkiSimulation({ seed: 11, gameMode: 'endless' });
    expect(restGoal.restoreFromCheckpoint(goalCp!)).toBe(true);
    const gs = restGoal.getState();
    expect(gs.campaign.inGoalStage).toBe(true);
    expect(gs.trailWindow.curr.isGoalStage).toBe(true);
    expect(gs.trailWindow.curr.seed).toBe(goalCp!.campaign.goalStageSeed);
    expect(gs.carriedCount).toBe(0);
    expect(gs.score).toBe(goalLatchedState!.score);
    expect(gs.deliveredTotal).toBe(goalLatchedState!.delivered);
    expect(gs.campaign.levelScore).toBe(goalLatchedState!.levelScore);
    expect(gs.campaign.levelMaxScore).toBeCloseTo(goalLatchedState!.levelMaxScore, 4);
    expect(gs.surfaceSample.s).toBeCloseTo(
      Math.min(GOAL_STOP_TARGET_S, gs.trailWindow.curr.length - 10),
      1,
    );
    expect(gs.pushOff.ready).toBe(true);
    expect(gs.pushOff.context).toBe('goal');
    expect(gs.currSkier.speed).toBe(0);

    // Goal push-off on restored Goal Stage seamlessly enters Chapter 2
    pushOffSkier(restGoal, 0, 0.85);
    let enteredCh2 = false;
    for (let t = 0; t < 1500; t++) {
      intent.steer = clamp(-restGoal.getState().surfaceSample.x * 0.25, -1, 1);
      restGoal.savePreviousPoses();
      restGoal.step(FIXED_DT, intent);
      if (restGoal.getState().campaign.levelNumber === 2) {
        enteredCh2 = true;
        break;
      }
    }
    expect(enteredCh2).toBe(true);
    restGoal.dispose();

    // Verify seamless Chapter 2 start checkpoint restores cleanly into Chapter 2
    const restCh2 = new SkiSimulation({ seed: 11, gameMode: 'endless' });
    expect(restCh2.restoreFromCheckpoint(ch2StartCp!)).toBe(true);
    expect(restCh2.getState().campaign.levelNumber).toBe(2);
    expect(restCh2.getState().campaign.inGoalStage).toBe(false);
    expect(restCh2.getState().trailWindow.curr.isLevelEntry).toBe(true);
    expect(restCh2.getState().pushOff.ready).toBe(true);
    expect(restCh2.getState().pushOff.context).toBe('start');
    expect(restCh2.getState().score).toBe(ch2StartCp!.score);
    expect(restCh2.getState().deliveredTotal).toBe(ch2StartCp!.deliveredTotal);
    expect(restCh2.getState().sunsetProgress).toBe(0);
    restCh2.dispose();

    sim.dispose();
  });

  it('round-trips Endless Slopes multi-fork checkpoints across multiple 128m floating-origin rebases', () => {
    const sim = new SkiSimulation({ seed: 5511, gameMode: 'endless', skierId: 'skier_fox' });
    sim.startEndlessMode(5511);
    pushOffSkier(sim, 0, 0.85);

    const intent = createMutablePlayerIntent();
    let forkCount = 0;
    let lastForkCp: RunCheckpoint | null = null;
    sim.eventBus.on('FORK_ENTERED', () => {
      forkCount++;
      lastForkCp = JSON.parse(JSON.stringify(sim.getLatestCheckpoint())) as RunCheckpoint;
    });

    for (let tick = 0; tick < 12000; tick++) {
      steerTowardSafeLine(sim, intent);
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      if (forkCount >= 2 && sim.getState().rebase.rebaseCount >= 2 && lastForkCp !== null) {
        break;
      }
    }

    expect(forkCount).toBeGreaterThanOrEqual(2);
    expect(sim.getState().rebase.rebaseCount).toBeGreaterThanOrEqual(2);
    expect(lastForkCp).not.toBeNull();

    // Restore latest fork checkpoint into a brand-new Endless SkiSimulation (previously running Campaign)
    const rest = new SkiSimulation({ seed: 42, gameMode: 'campaign', campaignLevel: 3 });
    expect(rest.restoreFromCheckpoint(lastForkCp!)).toBe(true);
    // Campaign snapshot must be zeroed cleanly when restoring into an inactive (Endless) run
    const afterRestoreCp = rest.getLatestCheckpoint()!;
    expect(afterRestoreCp.campaign.snapshotScore).toBe(0);
    expect(afterRestoreCp.campaign.snapshotDeliveredTotal).toBe(0);
    expect(afterRestoreCp.campaign.snapshotGoldenPickupsTotal).toBe(0);

    // Reconstruct a ground-truth continuous Endless run stopped right at that same fork sequence
    const refSim = new SkiSimulation({ seed: 5511, gameMode: 'endless', skierId: 'skier_fox' });
    refSim.startEndlessMode(5511);
    pushOffSkier(refSim, 0, 0.85);
    for (let tick = 0; tick < 12000; tick++) {
      steerTowardSafeLine(refSim, intent);
      refSim.savePreviousPoses();
      refSim.step(FIXED_DT, intent);
      if (refSim.getState().tickCount === lastForkCp!.tickCount) {
        break;
      }
    }

    const rs = rest.getState();
    expect(rs.gameMode).toBe('endless');
    expect(rs.score).toBe(lastForkCp!.score);
    expect(rs.deliveredTotal).toBe(lastForkCp!.deliveredTotal);
    expect(rs.goldenPickupsTotal).toBe(lastForkCp!.goldenPickupsTotal);
    expect(rs.sunsetProgress).toBeCloseTo(lastForkCp!.sunsetProgress, 5);
    expect(rs.pushOff.ready).toBe(true);
    expect(rs.pushOff.context).toBe('start');

    // Note: at FORK_ENTERED the live sim still holds the parent as `curr` until s = 40m;
    // advance refSim slightly past the 40m prune point so its `curr` aligns with `rs.curr`
    for (let tick = 0; tick < 300; tick++) {
      if (refSim.getState().trailWindow.curr.stageId === rs.trailWindow.curr.stageId &&
          refSim.getState().trailWindow.curr.seed === rs.trailWindow.curr.seed) {
        break;
      }
      steerTowardSafeLine(refSim, intent);
      refSim.savePreviousPoses();
      refSim.step(FIXED_DT, intent);
    }

    const alignedRefState = refSim.getState();
    assertAbsStageAndTerrainParity(alignedRefState, rs);
    // Check baked static entities on curr and next* match identically in absolute world coordinates
    const refIds = activeNonPrevSegmentIds(alignedRefState);
    const rsIds = activeNonPrevSegmentIds(rs);
    expectPoolMatchesAbs(
      summarizeSegmentPool(
        rs.entities.deliveryZones,
        rsIds,
        rs.rebase.offsetX,
        rs.rebase.offsetY,
        rs.rebase.offsetZ,
      ),
      summarizeSegmentPool(
        alignedRefState.entities.deliveryZones,
        refIds,
        alignedRefState.rebase.offsetX,
        alignedRefState.rebase.offsetY,
        alignedRefState.rebase.offsetZ,
      ),
    );
    expectPoolMatchesAbs(
      summarizeSegmentPool(
        rs.entities.ramps,
        rsIds,
        rs.rebase.offsetX,
        rs.rebase.offsetY,
        rs.rebase.offsetZ,
      ),
      summarizeSegmentPool(
        alignedRefState.entities.ramps,
        refIds,
        alignedRefState.rebase.offsetX,
        alignedRefState.rebase.offsetY,
        alignedRefState.rebase.offsetZ,
      ),
    );
    expectPoolMatchesAbs(
      summarizeSegmentPool(
        rs.entities.slalomGates,
        rsIds,
        rs.rebase.offsetX,
        rs.rebase.offsetY,
        rs.rebase.offsetZ,
      ),
      summarizeSegmentPool(
        alignedRefState.entities.slalomGates,
        refIds,
        alignedRefState.rebase.offsetX,
        alignedRefState.rebase.offsetY,
        alignedRefState.rebase.offsetZ,
      ),
    );
    expectPoolMatchesAbs(
      summarizeSegmentPool(
        rs.entities.hazards,
        rsIds,
        rs.rebase.offsetX,
        rs.rebase.offsetY,
        rs.rebase.offsetZ,
      ),
      summarizeSegmentPool(
        alignedRefState.entities.hazards,
        refIds,
        alignedRefState.rebase.offsetX,
        alignedRefState.rebase.offsetY,
        alignedRefState.rebase.offsetZ,
      ),
    );
    // Bears on `curr` may already wake & patrol during refSim's s=0..40m advance, so assert
    // exact defId/count across curr+next* and exact absolute positions on untouched next* branches.
    const refNextIds = new Set(refIds);
    refNextIds.delete(alignedRefState.trailWindow.curr.id);
    const rsNextIds = new Set(rsIds);
    rsNextIds.delete(rs.trailWindow.curr.id);
    expectPoolMatchesAbs(
      summarizeSegmentPool(
        rs.entities.creatures,
        rsNextIds,
        rs.rebase.offsetX,
        rs.rebase.offsetY,
        rs.rebase.offsetZ,
      ),
      summarizeSegmentPool(
        alignedRefState.entities.creatures,
        refNextIds,
        alignedRefState.rebase.offsetX,
        alignedRefState.rebase.offsetY,
        alignedRefState.rebase.offsetZ,
      ),
    );
    const rsCreatureDefs = summarizeSegmentPool(
      rs.entities.creatures,
      rsIds,
      rs.rebase.offsetX,
      rs.rebase.offsetY,
      rs.rebase.offsetZ,
    ).map((c) => c.defId);
    const refCreatureDefs = summarizeSegmentPool(
      alignedRefState.entities.creatures,
      refIds,
      alignedRefState.rebase.offsetX,
      alignedRefState.rebase.offsetY,
      alignedRefState.rebase.offsetZ,
    ).map((c) => c.defId);
    expect(rsCreatureDefs).toEqual(refCreatureDefs);

    // Verify Endless day-night cycle continues smoothly after push-off instead of snapping to 0
    pushOffSkier(rest, 0, 0.7);
    for (let t = 0; t < 120; t++) {
      steerTowardSafeLine(rest, intent);
      rest.savePreviousPoses();
      rest.step(FIXED_DT, intent);
    }
    const expectedPostSunset = computeEndlessDayNightProgress(
      lastForkCp!.endlessDayCycleSec + 120 * FIXED_DT,
    );
    expect(rest.getState().sunsetProgress).toBeGreaterThan(0.05);
    expect(rest.getState().sunsetProgress).toBeCloseTo(expectedPostSunset, 1);

    rest.dispose();
    refSim.dispose();
    sim.dispose();
  });

  it('updates the initial tick-0 checkpoint skierId when setSkier() is called before launch, without mutating later checkpoints', () => {
    const sim = new SkiSimulation({
      seed: 1337,
      skierId: 'skier_fox',
      gameMode: 'campaign',
      campaignLevel: 1,
    });
    expect(sim.getState().tickCount).toBe(0);
    expect(sim.getLatestCheckpoint()!.skierId).toBe('skier_fox');

    sim.setSkier('skier_gnome');
    expect(sim.getLatestCheckpoint()!.skierId).toBe('skier_gnome');

    pushOffSkier(sim, 0, 0.7);
    expect(sim.getState().tickCount).toBeGreaterThan(0);
    sim.setSkier('skier_badger');
    expect(sim.getLatestCheckpoint()!.skierId).toBe('skier_gnome');

    sim.dispose();
  });

  it('triggers a continue dawn_banner with chapter and stage name only when showContinueBanner is set and not in Goal Stage', () => {
    const campSim = new SkiSimulation({
      seed: 1337,
      skierId: 'skier_gnome',
      gameMode: 'campaign',
      campaignLevel: 4,
    });
    const campCp = campSim.getLatestCheckpoint()!;

    // Default restore does not trigger a continue banner
    const defaultRest = new SkiSimulation({ seed: 1, gameMode: 'endless' });
    expect(defaultRest.restoreFromCheckpoint(campCp)).toBe(true);
    expect(defaultRest.getState().campaign.transition.active).toBe(false);
    defaultRest.dispose();

    // Continue banner activates for campaign chapter_start and advances while awaiting push-off
    const campRest = new SkiSimulation({ seed: 1, gameMode: 'endless' });
    expect(campRest.restoreFromCheckpoint(campCp, { showContinueBanner: true })).toBe(true);
    const startTr = campRest.getState().campaign.transition;
    expect(startTr.active).toBe(true);
    expect(startTr.kind).toBe('continue');
    expect(startTr.theme).toBe('dawn_banner');
    expect(startTr.stage).toBe('banner');
    expect(startTr.levelNumber).toBe(4);
    expect(startTr.levelName).toBe('Cedar Ridge');
    expect(startTr.stageName.length).toBeGreaterThan(0);

    const intent = createMutablePlayerIntent();
    // Stepping well past continueBannerEnterSec while stationary holds the banner in awaiting_push_off
    for (let t = 0; t < 300; t++) {
      campRest.savePreviousPoses();
      campRest.step(FIXED_DT, intent);
    }
    expect(campRest.getState().campaign.transition.active).toBe(true);
    expect(campRest.getState().campaign.transition.phase).toBe('awaiting_push_off');
    expect(campRest.getState().campaign.transition.stage).toBe('banner');

    // Pushing off transitions banner to dismissing -> cleared cleanly, with no second chapter banner
    pushOffSkier(campRest, 0, 0.85);
    expect(campRest.getState().campaign.transition.phase).toBe('dismissing');
    expect(campRest.getState().campaign.transition.stage).toBe('banner');
    let sawInactive = false;
    let sawSecondBanner = false;
    for (let t = 0; t < 400; t++) {
      campRest.savePreviousPoses();
      campRest.step(FIXED_DT, intent);
      const tr = campRest.getState().campaign.transition;
      if (!tr.active) {
        sawInactive = true;
      } else if (sawInactive && tr.theme === 'dawn_banner') {
        sawSecondBanner = true;
        break;
      }
    }
    expect(sawInactive).toBe(true);
    expect(sawSecondBanner).toBe(false);
    campRest.dispose();

    // Early push-off during opening still finishes entrance, dismisses, and clears cleanly
    const earlyRest = new SkiSimulation({ seed: 1, gameMode: 'endless' });
    expect(earlyRest.restoreFromCheckpoint(campCp, { showContinueBanner: true })).toBe(true);
    for (let t = 0; t < 15; t++) {
      earlyRest.savePreviousPoses();
      earlyRest.step(FIXED_DT, intent);
    }
    expect(earlyRest.getState().campaign.transition.phase).toBe('opening');
    pushOffSkier(earlyRest, 0, 0.85);
    let earlyCleared = false;
    let earlySawDismissing = false;
    for (let t = 0; t < 200; t++) {
      earlyRest.savePreviousPoses();
      earlyRest.step(FIXED_DT, intent);
      const tr = earlyRest.getState().campaign.transition;
      if (tr.phase === 'dismissing') earlySawDismissing = true;
      if (!tr.active && tr.phase === 'none') {
        earlyCleared = true;
        break;
      }
    }
    expect(earlySawDismissing).toBe(true);
    expect(earlyCleared).toBe(true);
    earlyRest.dispose();

    // Endless restore activates continue banner with levelNumber 0 and stageName populated
    const endlessSim = new SkiSimulation({ seed: 777, gameMode: 'endless' });
    const endlessCp = endlessSim.getLatestCheckpoint()!;
    const endlessRest = new SkiSimulation({ seed: 1, gameMode: 'campaign', campaignLevel: 1 });
    expect(endlessRest.restoreFromCheckpoint(endlessCp, { showContinueBanner: true })).toBe(true);
    const endTr = endlessRest.getState().campaign.transition;
    expect(endTr.active).toBe(true);
    expect(endTr.kind).toBe('continue');
    expect(endTr.levelNumber).toBe(0);
    expect(endTr.stageName.length).toBeGreaterThan(0);
    endlessRest.dispose();
    endlessSim.dispose();

    // Goal stage restore does not trigger a competing dawn_banner
    campSim.startCampaignLevel(4, 'qa');
    expect(campSim.jumpToGoalStageForQA()).toBe(true);
    for (let t = 0; t < 300; t++) {
      campSim.savePreviousPoses();
      campSim.step(FIXED_DT, intent);
      if (campSim.getLatestCheckpoint()?.kind === 'goal_stage') break;
    }
    const goalCp = campSim.getLatestCheckpoint()!;
    expect(goalCp.kind).toBe('goal_stage');
    const goalRest = new SkiSimulation({ seed: 1, gameMode: 'endless' });
    expect(goalRest.restoreFromCheckpoint(goalCp, { showContinueBanner: true })).toBe(true);
    expect(goalRest.getState().campaign.transition.active).toBe(false);
    goalRest.dispose();
    campSim.dispose();
  });
});
