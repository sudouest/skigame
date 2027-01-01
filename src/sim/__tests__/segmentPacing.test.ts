import { describe, expect, it } from 'vitest';
import {
  CAMPAIGN_LEVELS,
  getCampaignLevelDef,
  resolveBandCourierEnvelope,
} from '../../content/campaignLevels';
import {
  SKIER_BADGER,
  SKIER_FOX,
  SKIER_GNOME,
  SKIER_JACKALOPE,
  getAllSkiers,
} from '../../content/characters';
import { PROGRESSIVE_DIFFICULTY_TUNING } from '../../content/gameplayTuning';
import { classifyForkPair } from '../../content/stageDifficulty';
import { STAGE_ORDER, getStageDef } from '../../content/stages';
import type { MacroFeatureKind, MicroSetpieceKind } from '../../content/types';
import { FIXED_DT } from '../../core/fixedLoop';
import { radToDeg } from '../../core/math';
import { SeededRng } from '../../core/rng';
import {
  createMutablePlayerIntent,
  createSpineFrameOut,
  createSpineProjectionOut,
  type CampaignTreeConfig,
} from '../contracts';
import { buildCampaignTreeConfig } from '../campaignController';
import { EntityPools } from '../entityPools';
import { LayoutEngine } from '../layoutEngine';
import { MountainField } from '../mountainField';
import { resolveDefaultPhysicsRuntime } from '../physics/joltRuntime';
import {
  TIER1_COOLDOWN_CAPACITY,
  addPeakFadeCushion,
  applyTier1CooldownWeights,
  assignForkContracts,
  canSkierClearCrevassePitch,
  composeSegmentBudget,
  createSegmentRhythmPlan,
  estimateApproachSpeedMps,
  getChapterPhaseProfile,
  getForkContractBudget,
  getForkContractInfo,
  getRhythmObstacleSpacingMult,
  isForkContractAllowedForBranch,
  isLethalHazardForbiddenByRhythm,
  planSegmentMicroSetpieces,
  pushTier1Cooldown,
  resolveChapterPhase,
  sampleRhythmStateAtS,
  validateJumpReachability,
} from '../segmentPacing';
import { SkiSimulation } from '../skiSimulation';
import { DEFAULT_FORK_PRUNE_DISTANCE_M, TrailWindow } from '../trailWindow';
import { runCampaignLevelEra } from '../../../scripts/lib/eraMetrics';
import {
  detectPlaytestFlags,
  evaluateSkillSeparation,
  runPlaytestEpisode,
} from '../../../scripts/lib/playtestPersonas';

const ALL_FIVE_SETPIECES: readonly MicroSetpieceKind[] = [
  'berm_apex_ribbon',
  'slalom_kicker_combo',
  'crevasse_vista_sprint',
  'twin_lane_cabin',
  'forest_slalom_weave',
];

function createStandaloneWorld(
  seed: number,
  startStageId: string,
  opts?: {
    readonly forkMode?: 'normal' | 'lock' | 'tour';
    readonly progressiveDifficulty?: boolean;
    readonly campaignTree?: CampaignTreeConfig | null;
  },
): {
  readonly pools: EntityPools;
  readonly layoutEngine: LayoutEngine;
  readonly trailWindow: TrailWindow;
  readonly mountainField: MountainField;
} {
  const pools = new EntityPools();
  const layoutEngine = new LayoutEngine(seed);
  let mf: MountainField | undefined;
  let ready = false;
  const campaignTree = opts?.campaignTree ?? null;
  const trailWindow = new TrailWindow(
    seed,
    startStageId,
    (seg) => {
      if (ready) {
        layoutEngine.bakeSegment(seg, pools, mf);
      }
    },
    undefined,
    opts?.progressiveDifficulty ?? false,
    PROGRESSIVE_DIFFICULTY_TUNING,
    opts?.forkMode ?? 'normal',
    campaignTree,
  );
  mf = new MountainField(trailWindow);
  ready = true;
  pools.clear();
  layoutEngine.reset(seed);
  mf.setWorldSeed(seed);
  trailWindow.reset(seed, startStageId, {
    forkMode: opts?.forkMode ?? 'normal',
    progressiveDifficulty: opts?.progressiveDifficulty ?? false,
    ...(campaignTree !== null ? { campaignTree } : {}),
  });
  return { pools, layoutEngine, trailWindow, mountainField: mf };
}

describe('SegmentPacing — Single-Owner Determinism, Spline Invariants & 0 B Jolt WASM Leak', () => {
  it('runs identically across repeated Campaign L6 instances and keeps spline invariants clean with 0 B Jolt WASM leak', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();
    const frame = createSpineFrameOut();

    const warmup = new SkiSimulation({
      seed: 101,
      gameMode: 'endless',
      physicsRuntime: runtime!,
    });
    warmup.dispose();
    expect(runtime!.getActiveWorldSlotCount()).toBe(0);

    const freeBefore = runtime!.getFreeMemory();
    const simA = new SkiSimulation({
      seed: 4242,
      skierId: 'skier_fox',
      gameMode: 'campaign',
      campaignLevel: 6,
      physicsRuntime: runtime!,
    });
    const simB = new SkiSimulation({
      seed: 4242,
      skierId: 'skier_fox',
      gameMode: 'campaign',
      campaignLevel: 6,
      physicsRuntime: runtime!,
    });

    try {
      const stA0 = simA.getState();
      const stB0 = simB.getState();
      expect(stA0.maxTimeSec).toBe(getCampaignLevelDef(6)!.clockLimitSec);
      expect(stA0.maxTimeSec).toBe(stB0.maxTimeSec);
      expect(stA0.timeRemainingSec).toBe(stB0.timeRemainingSec);
      expect(stA0.trailWindow.curr.id).toBe(stB0.trailWindow.curr.id);
      expect(stA0.trailWindow.curr.length).toBe(stB0.trailWindow.curr.length);
      expect(stA0.entities.hazards.count).toBe(stB0.entities.hazards.count);
      expect(stA0.entities.presents.count).toBe(stB0.entities.presents.count);
      expect(stA0.entities.ramps.count).toBe(stB0.entities.ramps.count);
      expect(stA0.entities.slalomGates.count).toBe(stB0.entities.slalomGates.count);
      expect(stA0.entities.deliveryZones.count).toBe(stB0.entities.deliveryZones.count);

      const intentA = createMutablePlayerIntent();
      const intentB = createMutablePlayerIntent();
      for (let t = 0; t < 180; t++) {
        const push = t === 0;
        const steer = Math.sin(t * 0.08) * 0.45;
        intentA.pushOff = push;
        intentB.pushOff = push;
        intentA.pushOffPower = 0.85;
        intentB.pushOffPower = 0.85;
        intentA.steer = steer;
        intentB.steer = steer;
        simA.savePreviousPoses();
        simB.savePreviousPoses();
        simA.step(FIXED_DT, intentA);
        simB.step(FIXED_DT, intentB);
      }

      const endA = simA.getState();
      const endB = simB.getState();
      expect(endA.currSkier.posX).toBe(endB.currSkier.posX);
      expect(endA.currSkier.posY).toBe(endB.currSkier.posY);
      expect(endA.currSkier.posZ).toBe(endB.currSkier.posZ);
      expect(endA.currSkier.speed).toBe(endB.currSkier.speed);
      expect(endA.distanceM).toBe(endB.distanceM);
      expect(endA.score).toBe(endB.score);
      expect(endA.timeRemainingSec).toBe(endB.timeRemainingSec);

      const loaded = [
        endA.trailWindow.prev,
        endA.trailWindow.curr,
        endA.trailWindow.nextLeft,
        endA.trailWindow.nextCenter,
        endA.trailWindow.nextRight,
      ];
      for (const seg of loaded) {
        if (!seg) continue;
        for (let s = 0; s <= seg.length; s += 12) {
          seg.sampleSpineFrame(s, frame);
          expect(Math.abs(frame.curvature) * (frame.halfWidth + frame.skirtWidth)).toBeLessThanOrEqual(
            0.405,
          );
          expect(Math.abs(radToDeg(frame.yawRad))).toBeLessThanOrEqual(60.5);
          const sx = seg.sampleSafeX(s);
          expect(Math.abs(sx)).toBeLessThanOrEqual(frame.halfWidth + 0.01);
        }
      }
    } finally {
      simA.dispose();
      simB.dispose();
    }

    expect(runtime!.getActiveWorldSlotCount()).toBe(0);
    expect(runtime!.getFreeMemory()).toBe(freeBefore);
  }, 15_000);
});

describe('Tier-1 Cooldown Ring & Unified 2-Zone SegmentRhythmPlan', () => {
  it('enforces length-2 cooldown ring and falls back cleanly when all candidates are cooling down', () => {
    expect(TIER1_COOLDOWN_CAPACITY).toBe(2);
    let hist: readonly MacroFeatureKind[] = [];
    hist = pushTier1Cooldown(hist, 'crevasse');
    expect(hist).toEqual(['crevasse']);
    hist = pushTier1Cooldown(hist, 'halfpipe');
    expect(hist).toEqual(['halfpipe', 'crevasse']);
    hist = pushTier1Cooldown(hist, 'sideSpur');
    expect(hist).toEqual(['sideSpur', 'halfpipe']);

    const baseWeights = {
      none: 0.25,
      islandDivider: 0.2,
      crevasse: 0.2,
      halfpipe: 0.2,
      sideSpur: 0.15,
    };
    const filtered = applyTier1CooldownWeights(baseWeights, ['crevasse', 'halfpipe']);
    expect(filtered.crevasse).toBe(0);
    expect(filtered.halfpipe).toBe(0);
    expect(filtered.islandDivider).toBe(0.2);
    expect(filtered.sideSpur).toBe(0.15);

    const twoOnly = { none: 0, islandDivider: 0, crevasse: 0.5, halfpipe: 0.5, sideSpur: 0 };
    const stepped = applyTier1CooldownWeights(twoOnly, ['crevasse', 'halfpipe']);
    expect(stepped.crevasse).toBe(0);
    expect(stepped.halfpipe).toBe(0.5);

    const singleOnly = { none: 0, islandDivider: 0, crevasse: 0.5, halfpipe: 0, sideSpur: 0 };
    const fullFallback = applyTier1CooldownWeights(singleOnly, ['crevasse']);
    expect(fullFallback.crevasse).toBe(0.5);
  });

  it('eliminates consecutive identical Tier-1 macro repeats across promoted chains and populates unified 2-zone + sideSpur rhythm plans', () => {
    const frame = createSpineFrameOut();
    const world = createStandaloneWorld(777, 'granite-gorge', {
      forkMode: 'lock',
      progressiveDifficulty: false,
    });

    const realizedMacros: MacroFeatureKind[] = [];
    let sawTwoZonePlan = false;
    let sawParallelSpur = false;

    const resolveKind = (seg: typeof world.trailWindow.curr): MacroFeatureKind => {
      if (seg.divider !== null) return 'islandDivider';
      if (seg.sideSpurs.length > 0) return 'sideSpur';
      if (seg.spine.pisteFeatureKind === 'crevasse') return 'crevasse';
      if (seg.spine.pisteFeatureKind === 'halfpipe') return 'halfpipe';
      return 'none';
    };

    for (let step = 0; step < 16; step++) {
      const curr = world.trailWindow.curr;
      realizedMacros.push(resolveKind(curr));

      const plan = curr.rhythmPlan;
      expect(plan).not.toBeNull();
      if (curr.length >= 420) {
        expect(plan!.twoZoneEnabled).toBe(true);
        expect(plan!.zoneA.startS).toBe(45);
        expect(plan!.zoneA.endS).toBeLessThanOrEqual(220);
        expect(plan!.deliveryTransition.startS).toBeGreaterThanOrEqual(240);
        expect(plan!.deliveryTransition.endS).toBeLessThanOrEqual(310);
        expect(plan!.zoneB.startS).toBeGreaterThanOrEqual(320);
        expect(plan!.zoneB.endS).toBeLessThanOrEqual(520);
        sawTwoZonePlan = true;
      }
      if (curr.sideSpurs.length > 0) {
        sawParallelSpur = true;
        expect(plan!.hasParallelSpur).toBe(true);
        expect(plan!.zoneBKind).toBe('complementary_weave');
        const spurLen = curr.sideSpurs[0]!.length;
        expect(spurLen).toBeGreaterThanOrEqual(220);
        expect(spurLen).toBeLessThanOrEqual(380);
      }

      const next = world.trailWindow.nextLeft ?? world.trailWindow.nextRight;
      expect(next).not.toBeNull();
      const advanceS = Math.min(next!.length * 0.5, DEFAULT_FORK_PRUNE_DISTANCE_M + 5);
      next!.sampleSpineFrame(advanceS, frame);
      const res = world.trailWindow.updateProgression(
        next!.id,
        advanceS,
        DEFAULT_FORK_PRUNE_DISTANCE_M,
        frame.posX,
        frame.posZ,
      );
      for (const pid of res.prunedIds) {
        world.pools.pruneBySegment(pid);
        world.layoutEngine.pruneSegment(pid);
      }
    }

    expect(sawTwoZonePlan).toBe(true);
    expect(world.trailWindow.recentTier1.length).toBeLessThanOrEqual(TIER1_COOLDOWN_CAPACITY);
    for (let i = 1; i < realizedMacros.length; i++) {
      expect(realizedMacros[i]).not.toBe(realizedMacros[i - 1]);
    }
    if (!sawParallelSpur) {
      for (let seed = 100; seed < 115 && !sawParallelSpur; seed++) {
        const w2 = createStandaloneWorld(seed, 'powder-bowl', { forkMode: 'lock' });
        for (const seg of [w2.trailWindow.curr, w2.trailWindow.nextLeft, w2.trailWindow.nextRight]) {
          if (seg && seg.sideSpurs.length > 0) {
            sawParallelSpur = true;
            expect(seg.rhythmPlan?.hasParallelSpur).toBe(true);
            expect(seg.rhythmPlan?.zoneBKind).toBe('complementary_weave');
          }
        }
      }
    }
    expect(sawParallelSpur).toBe(true);
  });

  it('appends full-length O(1) PeakFade cushions without Band 4 RelaxVista clamping and exposes one non-stacked spacing multiplier', () => {
    const segLike = {
      id: 12,
      length: 560,
      spine: {
        pisteFeatureKind: 'crevasse' as const,
        hasBankedBerms: false,
        featureStartS: 140,
        featureEndS: 176,
        featureOffsetX: 0,
        featureCrevasseCrossing: 'jump' as const,
        divider: null,
      },
      fork: { hasFork: true, isForkChild: false, obstacleFreeStartS: 500 },
      sideSpurs: [],
    };
    const fastPlan = createSegmentRhythmPlan(segLike, 38, { startS: 140, endS: 176 });
    const slowPlan = createSegmentRhythmPlan({ ...segLike, id: 13 }, 18, null);

    // Band 4 RelaxVista and PeakFade overlay length both exceed Band 1 without clamping
    expect(fastPlan.relaxVista.endS - fastPlan.relaxVista.startS).toBeGreaterThan(
      slowPlan.relaxVista.endS - slowPlan.relaxVista.startS,
    );
    expect(fastPlan.peakFadeLenM).toBe(130);
    expect(slowPlan.peakFadeLenM).toBe(100);
    expect(fastPlan.relaxVista.endS - fastPlan.relaxVista.startS).toBe(220);
    expect(slowPlan.relaxVista.endS - slowPlan.relaxVista.startS).toBe(180);

    // Even when a steep ramp lands INSIDE the RelaxVista span (s=380 on 560 m), overlay cushion stays full 130 m
    addPeakFadeCushion(fastPlan, 380, 'steep_ramp');
    expect(fastPlan.peakFadeCushions).toHaveLength(2);
    const crevCushion = fastPlan.peakFadeCushions[0]!;
    const steepCushion = fastPlan.peakFadeCushions[1]!;
    expect(crevCushion.startS).toBe(176);
    expect(crevCushion.endS - crevCushion.startS).toBe(130);
    expect(steepCushion.startS).toBe(380);
    expect(steepCushion.endS - steepCushion.startS).toBe(130);

    expect(isLethalHazardForbiddenByRhythm(fastPlan, 420)).toBe(true);
    expect(sampleRhythmStateAtS(fastPlan, 420)).toBe('PeakFade');
    expect(getRhythmObstacleSpacingMult(fastPlan, 420)).toBe(1.55);
    expect(sampleRhythmStateAtS(fastPlan, 540)).toBe('RelaxVista');
    expect(getRhythmObstacleSpacingMult(fastPlan, 540)).toBe(1.25);
  });

  it('keeps PeakFade cushions strictly free of lethal hazards and patrolling bears during LayoutEngine baking', () => {
    let checkedCushions = 0;
    const frame = createSpineFrameOut();
    const proj = createSpineProjectionOut();

    for (let seed = 10; seed < 40; seed++) {
      const world = createStandaloneWorld(seed, 'granite-gorge', { forkMode: 'lock' });
      for (const seg of [world.trailWindow.curr, world.trailWindow.nextLeft, world.trailWindow.nextRight]) {
        if (!seg) continue;
        const plan = seg.rhythmPlan;
        expect(plan).not.toBeNull();
        for (const cushion of plan!.peakFadeCushions) {
          checkedCushions++;
          const haz = world.pools.hazards;
          for (let i = 0; i < haz.count; i++) {
            if (haz.segmentIds[i] !== seg.id || !haz.lethalFlags[i]) continue;
            seg.projectXZ(haz.posX[i]!, haz.posZ[i]!, proj);
            const inCushion = proj.s >= cushion.startS + 1 && proj.s <= cushion.endS - 1;
            expect(
              inCushion,
              `lethal hazard at s=${proj.s.toFixed(1)} inside ${cushion.source} PeakFade [${cushion.startS}, ${cushion.endS}]`,
            ).toBe(false);
          }
          const creatures = world.pools.creatures;
          for (let i = 0; i < creatures.count; i++) {
            if (creatures.segmentIds[i] !== seg.id) continue;
            seg.projectXZ(creatures.posX[i]!, creatures.posZ[i]!, proj);
            const inCushion = proj.s >= cushion.startS + 1 && proj.s <= cushion.endS - 1;
            expect(
              inCushion,
              `creature at s=${proj.s.toFixed(1)} inside ${cushion.source} PeakFade [${cushion.startS}, ${cushion.endS}]`,
            ).toBe(false);
          }
        }
        seg.sampleSpineFrame(Math.min(seg.length * 0.5, 100), frame);
      }
    }

    expect(checkedCushions).toBeGreaterThan(0);
  });
});

describe('Unified Endless Segment-1 Forks & Non-Contradictory Fork Contracts', () => {
  it('enables Endless Segment-1 forks unconditionally with L/R ForkContractInfo exposed on segments and forkArch landmarks', () => {
    let sawUnflavored = false;
    let sawFlavored = false;
    for (let seed = 300; seed < 330; seed++) {
      const world = createStandaloneWorld(seed, 'powder-bowl', {
        forkMode: 'normal',
        progressiveDifficulty: true,
      });
      const curr = world.trailWindow.curr;
      expect(curr.fork.hasFork).toBe(true);
      expect(world.trailWindow.nextLeft).not.toBeNull();
      expect(world.trailWindow.nextRight).not.toBeNull();

      const leftContract = world.trailWindow.nextLeft!.forkContract;
      const rightContract = world.trailWindow.nextRight!.forkContract;
      if (leftContract !== null && rightContract !== null) {
        expect(leftContract.kind).not.toBe(rightContract.kind);
      }
      if (leftContract === null || rightContract === null) sawUnflavored = true;
      if (leftContract !== null || rightContract !== null) sawFlavored = true;

      expect(curr.fork.leftContract ?? null).toEqual(leftContract);
      expect(curr.fork.rightContract ?? null).toEqual(rightContract);

      const forkArches = curr.landmarks.filter((lm) => lm.kind === 'forkArch');
      expect(forkArches).toHaveLength(2);
      expect(forkArches.find((lm) => lm.forkSide === 'left')?.forkContract ?? null).toEqual(
        leftContract,
      );
      expect(forkArches.find((lm) => lm.forkSide === 'right')?.forkContract ?? null).toEqual(
        rightContract,
      );
    }
    expect(sawUnflavored).toBe(true);
    expect(sawFlavored).toBe(true);
  });

  it('forbids contradictory fork contracts across 240 forks, keeps >= 40% unflavored, and boosts express_cut speed patches', () => {
    const rng = new SeededRng(2026);
    const totalForks = 240;
    let nullBranches = 0;
    let bothNullForks = 0;
    const seenKinds = new Set<string>();

    for (let i = 0; i < totalForks; i++) {
      const sA = getStageDef(STAGE_ORDER[i % STAGE_ORDER.length]!)!;
      const sB = getStageDef(
        STAGE_ORDER[(Math.floor(i / STAGE_ORDER.length) + i * 3) % STAGE_ORDER.length]!,
      )!;
      const pairDiff = classifyForkPair(sA, sB);
      const pair = assignForkContracts(sA, sB, rng, pairDiff);

      for (const [contract, stage, role] of [
        [pair.left, sA, pairDiff.left],
        [pair.right, sB, pairDiff.right],
      ] as const) {
        if (contract === null) {
          nullBranches++;
          continue;
        }
        seenKinds.add(contract.kind);
        expect(isForkContractAllowedForBranch(contract.kind, stage, role)).toBe(true);
        const isGuaranteedCrevasse =
          (stage.terrainFeatures?.macroFeatureWeights?.crevasse ?? 0) >= 0.99;
        if (contract.kind === 'safe_breather') {
          expect(role).not.toBe('harder');
          expect(isGuaranteedCrevasse).toBe(false);
        }
        if (contract.kind === 'express_cut') {
          expect(stage.terrain.tightTurns).toBeUndefined();
          expect(isGuaranteedCrevasse).toBe(false);
        }
      }
      if (pair.left === null && pair.right === null) bothNullForks++;
      if (pair.left !== null && pair.right !== null) {
        expect(pair.left.kind).not.toBe(pair.right.kind);
      }
    }

    const nullBranchRate = nullBranches / (totalForks * 2);
    expect(nullBranchRate).toBeGreaterThanOrEqual(0.4);
    expect(bothNullForks).toBeGreaterThan(0);
    expect(seenKinds).toEqual(new Set(['big_air', 'safe_breather', 'express_cut']));

    // Narrowed fork contract budgets: speedPatchChanceMult = 1.5 for express_cut, no pitch/economy overrides
    const expressBudget = getForkContractBudget(getForkContractInfo('express_cut'));
    expect(expressBudget.speedPatchChanceMult).toBe(1.5);
    const bigAirBudget = getForkContractBudget(getForkContractInfo('big_air'));
    expect(bigAirBudget.preferredSetpiece).toBe('slalom_kicker_combo');
    expect(bigAirBudget.preferSteepRamps).toBe(true);
    const composed = composeSegmentBudget(getForkContractInfo('express_cut'), 'climax');
    expect(composed.speedPatchChanceMult).toBe(1.5);
    expect(composed.slalomGateChanceMult).toBeLessThanOrEqual(1.25);
    expect('pitchScaleMult' in composed).toBe(false);
    expect('presentDensityMult' in composed).toBe(false);
    expect('presentTierShift' in composed).toBe(false);
  });
});

describe('Band-Calibrated Reachability & 5 Micro-Setpieces', () => {
  it('validates jump reachability and crevasse pitch clearance using clean minSkier/maxSkier band fields', () => {
    const steepWorld = createStandaloneWorld(707, 'icy-black', { forkMode: 'lock' });
    const steepSeg = steepWorld.trailWindow.nextLeft ?? steepWorld.trailWindow.curr;

    const badgerEst = estimateApproachSpeedMps(steepSeg, 180, SKIER_BADGER);
    const jackEst = estimateApproachSpeedMps(steepSeg, 180, SKIER_JACKALOPE);
    expect(badgerEst.speedMps).toBeGreaterThan(12);
    expect(badgerEst.speedMps).toBeLessThanOrEqual(SKIER_BADGER.stats.maxSpeed + 0.01);
    expect(jackEst.speedMps).toBeGreaterThanOrEqual(badgerEst.speedMps);
    expect(jackEst.speedMps).toBeLessThanOrEqual(SKIER_JACKALOPE.stats.maxSpeed + 0.01);

    const standardReach = validateJumpReachability(steepSeg, 160, 0, 'ski_ramp_standard');
    expect(standardReach.reachableForTargetBand).toBe(true);
    expect(standardReach.maxSkierRangeM).toBeGreaterThanOrEqual(standardReach.minSkierRangeM);
    expect('badgerRangeM' in standardReach).toBe(false);
    expect('jackalopeRangeM' in standardReach).toBe(false);
    expect('reachableForAllSkiers' in standardReach).toBe(false);

    const impossibleReach = validateJumpReachability(steepSeg, 160, 90, 'ski_ramp_standard');
    expect(impossibleReach.reachableForTargetBand).toBe(false);

    const badgerReach = validateJumpReachability(
      steepSeg,
      180,
      34,
      'ski_ramp_steep',
      resolveBandCourierEnvelope(SKIER_BADGER.id),
    );
    const foxReach = validateJumpReachability(
      steepSeg,
      180,
      34,
      'ski_ramp_steep',
      resolveBandCourierEnvelope(SKIER_FOX.id),
    );
    const jackReach = validateJumpReachability(
      steepSeg,
      180,
      34,
      'ski_ramp_steep',
      resolveBandCourierEnvelope(SKIER_JACKALOPE.id),
    );
    expect(badgerReach.minSkierId).toBe(SKIER_BADGER.id);
    expect(badgerReach.maxSkierId).toBe(SKIER_JACKALOPE.id);
    expect(badgerReach.reachableForTargetBand).toBe(false);
    expect(foxReach.minSkierId).toBe(SKIER_FOX.id);
    expect(foxReach.reachableForTargetBand).toBe(true);
    expect(jackReach.minSkierId).toBe(SKIER_JACKALOPE.id);
    expect(jackReach.reachableForTargetBand).toBe(true);

    expect(canSkierClearCrevassePitch(17.5, SKIER_BADGER)).toBe(false);
    expect(canSkierClearCrevassePitch(24.0, SKIER_BADGER)).toBe(true);
    expect(canSkierClearCrevassePitch(16.0, SKIER_GNOME)).toBe(true);
    expect(canSkierClearCrevassePitch(16.0, SKIER_FOX)).toBe(true);
    expect(canSkierClearCrevassePitch(16.0, SKIER_JACKALOPE)).toBe(true);
    expect(canSkierClearCrevassePitch(30.5, SKIER_BADGER, 36)).toBe(false);
    expect(canSkierClearCrevassePitch(30.5, SKIER_FOX, 36)).toBe(true);
    expect(canSkierClearCrevassePitch(30.5, SKIER_JACKALOPE, 36)).toBe(true);
  });

  it('materializes all 5 micro-setpieces cleanly across segments while preserving safeX clearance', () => {
    const observed = new Set<MicroSetpieceKind>();
    const rng = new SeededRng(2026);

    for (const stageId of STAGE_ORDER) {
      for (let seed = 1; seed <= 8; seed++) {
        const world = createStandaloneWorld(seed * 37, stageId, { forkMode: 'lock' });
        for (const seg of [world.trailWindow.curr, world.trailWindow.nextLeft, world.trailWindow.nextRight]) {
          if (!seg) continue;
          for (const sp of seg.appliedSetpieces) observed.add(sp.kind);

          for (const reqKind of ALL_FIVE_SETPIECES) {
            if (observed.has(reqKind)) continue;
            const planned = planSegmentMicroSetpieces(seg, [220, 380], [], reqKind, rng);
            if (planned.some((p) => p.kind === reqKind)) observed.add(reqKind);
          }

          const haz = world.pools.hazards;
          const proj = createSpineProjectionOut();
          for (let i = 0; i < haz.count; i++) {
            if (haz.segmentIds[i] !== seg.id || !haz.lethalFlags[i]) continue;
            seg.projectXZ(haz.posX[i]!, haz.posZ[i]!, proj);
            const safeX = seg.sampleSafeX(proj.s);
            expect(Math.abs(proj.signedX - safeX) - haz.radius[i]!).toBeGreaterThanOrEqual(0.5);
          }
        }
      }
    }

    for (const kind of ALL_FIVE_SETPIECES) {
      expect(observed.has(kind), `expected micro-setpiece '${kind}'`).toBe(true);
    }
  });

  it('spawns all 3 crevasse_vista_sprint approach gifts cleanly upstream of the crevasse ramp window', () => {
    const proj = createSpineProjectionOut();
    let verifiedCrevasseSprints = 0;

    for (let seed = 1; seed <= 40 && verifiedCrevasseSprints < 3; seed++) {
      const world = createStandaloneWorld(seed * 19, 'icy-black', { forkMode: 'lock' });
      for (const seg of [world.trailWindow.curr, world.trailWindow.nextLeft, world.trailWindow.nextRight]) {
        if (!seg || seg.spine.pisteFeatureKind !== 'crevasse') continue;
        if (!seg.appliedSetpieces.some((sp) => sp.kind === 'crevasse_vista_sprint')) continue;

        const s0 = seg.spine.featureStartS;
        const presents = world.pools.presents;
        const sprintGiftS: number[] = [];
        for (let i = 0; i < presents.count; i++) {
          if (presents.segmentIds[i] !== seg.id) continue;
          seg.projectXZ(presents.posX[i]!, presents.posZ[i]!, proj);
          if (proj.s >= s0 - 40 && proj.s <= s0 - 20) sprintGiftS.push(proj.s);
        }
        expect(sprintGiftS.length).toBeGreaterThanOrEqual(3);
        verifiedCrevasseSprints++;
      }
    }

    expect(verifiedCrevasseSprints).toBeGreaterThan(0);
  });

  it('keeps the crevasse crossing run-in lane [s0-44, s0] clear of all hazards and creatures', () => {
    const proj = createSpineProjectionOut();
    let checkedCrevasses = 0;

    for (const stageId of ['summit-crevasse', 'gorge-crevasse', 'frostbite-crevasse'] as const) {
      for (let seed = 1001; seed <= 1010; seed++) {
        const world = createStandaloneWorld(seed, stageId, { forkMode: 'lock' });
        for (const seg of [
          world.trailWindow.curr,
          world.trailWindow.nextLeft,
          world.trailWindow.nextRight,
        ]) {
          if (!seg || seg.spine.pisteFeatureKind !== 'crevasse') continue;
          checkedCrevasses++;
          const s0 = seg.spine.featureStartS;
          const offsetX = seg.spine.featureOffsetX;

          const haz = world.pools.hazards;
          for (let i = 0; i < haz.count; i++) {
            if (haz.segmentIds[i] !== seg.id) continue;
            seg.projectXZ(haz.posX[i]!, haz.posZ[i]!, proj);
            if (proj.s >= s0 - 44 && proj.s <= s0) {
              expect(
                Math.abs(proj.signedX - offsetX),
                `${stageId} seed=${seed} ${haz.defIds[i]} at s=${proj.s.toFixed(1)} (s0=${s0}) intrudes crevasse run-in`,
              ).toBeGreaterThanOrEqual(haz.radius[i]! + 3.0);
            }
          }

          const creatures = world.pools.creatures;
          for (let i = 0; i < creatures.count; i++) {
            if (creatures.segmentIds[i] !== seg.id) continue;
            seg.projectXZ(creatures.posX[i]!, creatures.posZ[i]!, proj);
            expect(
              proj.s >= s0 - 44 && proj.s <= s0,
              `${stageId} seed=${seed} creature at s=${proj.s.toFixed(1)} (s0=${s0}) inside crevasse run-in`,
            ).toBe(false);
          }
        }
      }
    }

    expect(checkedCrevasses).toBeGreaterThan(0);
  });
});

describe('Uniform ChapterPhase Arc, Density/Slalom Cadence & Multi-Skier Completion', () => {
  it('resolves uniform opening -> escalation -> climax -> finale phases across all 12 chapters and highlights climax crevasses on Ch 6, 9, 12', () => {
    expect(resolveChapterPhase(1, undefined)).toBeNull();
    expect(resolveChapterPhase(0, 7)).toBeNull();

    for (const lvl of CAMPAIGN_LEVELS) {
      expect(resolveChapterPhase(1, lvl.treeDepth)).toBe('opening');
      expect(resolveChapterPhase(2, lvl.treeDepth)).toBe('escalation');
      expect(resolveChapterPhase(lvl.treeDepth - 1, lvl.treeDepth)).toBe('climax');
      expect(resolveChapterPhase(lvl.treeDepth, lvl.treeDepth)).toBe('finale');
      expect(resolveChapterPhase(lvl.treeDepth + 1, lvl.treeDepth)).toBeNull();
    }
    expect(getChapterPhaseProfile('climax').highlightCrevasseBranch).toBe(true);
    expect(getChapterPhaseProfile('finale').preferredSetpiece).toBe('slalom_kicker_combo');

    // Verify climax crevasse surfacing on Ch 6, 9, and 12 when a guaranteed-crevasse stage is allowed
    const frame = createSpineFrameOut();
    for (const levelNumber of [6, 9, 12] as const) {
      const lvl = getCampaignLevelDef(levelNumber)!;
      const hasCrevassePool = lvl.allowedStageIds.some(
        (id) => (getStageDef(id)?.terrainFeatures?.macroFeatureWeights?.crevasse ?? 0) >= 0.99,
      );
      if (!hasCrevassePool) continue;

      let sawClimaxCrevassePair = false;
      for (let seed = 1001; seed <= 1012 && !sawClimaxCrevassePair; seed++) {
        const w = createStandaloneWorld(seed, lvl.startStageId, {
          campaignTree: buildCampaignTreeConfig(lvl),
        });
        for (let step = 0; step < lvl.treeDepth - 1; step++) {
          const left = w.trailWindow.nextLeft;
          const right = w.trailWindow.nextRight;
          if (left && right && left.pacingPlan?.chapterPhase === 'climax') {
            const leftCrev =
              (left.stage.terrainFeatures?.macroFeatureWeights?.crevasse ?? 0) >= 0.99;
            const rightCrev =
              (right.stage.terrainFeatures?.macroFeatureWeights?.crevasse ?? 0) >= 0.99;
            if (leftCrev !== rightCrev) {
              sawClimaxCrevassePair = true;
              break;
            }
          }
          const next = left ?? right ?? w.trailWindow.nextCenter;
          if (!next) break;
          const advS = Math.min(next.length * 0.5, DEFAULT_FORK_PRUNE_DISTANCE_M + 5);
          next.sampleSpineFrame(advS, frame);
          w.trailWindow.updateProgression(
            next.id,
            advS,
            DEFAULT_FORK_PRUNE_DISTANCE_M,
            frame.posX,
            frame.posZ,
          );
        }
      }
      expect(sawClimaxCrevassePair, `expected climax crevasse branch pair on Ch ${levelNumber}`).toBe(
        true,
      );
    }

    // Character selection is never locked across Ch 1, 6, 12
    const runtime = resolveDefaultPhysicsRuntime()!;
    for (const levelNumber of [1, 6, 12]) {
      for (const skier of getAllSkiers()) {
        const sim = new SkiSimulation({
          seed: 1001,
          skierId: skier.id,
          gameMode: 'campaign',
          campaignLevel: levelNumber,
          physicsRuntime: runtime,
        });
        expect(sim.getState().skierId).toBe(skier.id);
        sim.dispose();
      }
    }
  });

  it('enforces >= 55 m minimum gap between scoring slalom gates and keeps present density in 8-16/km', () => {
    const proj = createSpineProjectionOut();
    let totalPresents = 0;
    let totalLengthM = 0;
    let totalSlalomPairsChecked = 0;

    for (const stageId of STAGE_ORDER) {
      for (let seedIdx = 0; seedIdx < 4; seedIdx++) {
        const seed = 1100 + seedIdx * 97 + STAGE_ORDER.indexOf(stageId) * 17;
        const world = createStandaloneWorld(seed, stageId, {
          forkMode: 'normal',
          progressiveDifficulty: false,
        });
        const gates = world.pools.slalomGates;
        const presents = world.pools.presents;

        for (const seg of [world.trailWindow.curr, world.trailWindow.nextLeft, world.trailWindow.nextRight]) {
          if (!seg) continue;
          const gateSs: number[] = [];
          for (let i = 0; i < gates.count; i++) {
            if (gates.segmentIds[i] !== seg.id || gates.markerStyle[i] !== 0) continue;
            seg.projectXZ(gates.posX[i]!, gates.posZ[i]!, proj);
            gateSs.push(proj.s);
          }
          gateSs.sort((a, b) => a - b);
          for (let i = 1; i < gateSs.length; i++) {
            expect(gateSs[i]! - gateSs[i - 1]!).toBeGreaterThanOrEqual(55);
            totalSlalomPairsChecked++;
          }

          let segPresents = 0;
          for (let i = 0; i < presents.count; i++) {
            if (presents.segmentIds[i] === seg.id) segPresents++;
          }
          totalPresents += segPresents;
          totalLengthM += seg.length;
        }
      }
    }

    expect(totalSlalomPairsChecked).toBeGreaterThan(20);
    const presentsPerKm = totalPresents / (totalLengthM / 1000);
    expect(presentsPerKm).toBeGreaterThanOrEqual(8);
    expect(presentsPerKm).toBeLessThanOrEqual(16);
  });

  it('maintains thinned 8-16 presents/km density and rare 0.5-5 Royal Gifts (gift_deluxe) per full chapter across L1, L6, and L12', () => {
    const frame = createSpineFrameOut();
    const seeds = [1001, 1002, 1003, 1004, 1005];

    for (const levelNumber of [1, 6, 12] as const) {
      const lvl = getCampaignLevelDef(levelNumber)!;
      let totalMainPresents = 0;
      let totalCommon = 0;
      let totalUncommon = 0;
      let totalClassic = 0;
      let totalRare = 0;
      let totalDeluxe = 0;
      let totalLengthM = 0;

      for (const seed of seeds) {
        const { pools, layoutEngine, trailWindow } = createStandaloneWorld(seed, lvl.startStageId, {
          forkMode: 'normal',
          progressiveDifficulty: false,
          campaignTree: buildCampaignTreeConfig(lvl),
        });

        const countedSegIds = new Set<number>();
        const tallyTier = (defId: string | undefined): void => {
          if (defId === 'gift_common') totalCommon++;
          else if (defId === 'gift_uncommon') totalUncommon++;
          else if (defId === 'gift_classic') totalClassic++;
          else if (defId === 'gift_rare') totalRare++;
          else if (defId === 'gift_deluxe') totalDeluxe++;
        };
        const countSeg = (seg: typeof trailWindow.curr): void => {
          if (countedSegIds.has(seg.id)) return;
          countedSegIds.add(seg.id);
          if (!seg.isGoalStage) totalLengthM += seg.length;
          for (let i = 0; i < pools.presents.count; i++) {
            if (pools.presents.segmentIds[i] !== seg.id) continue;
            totalMainPresents++;
            tallyTier(pools.presents.defIds[i]);
          }
          for (const spur of seg.sideSpurs) {
            for (let i = 0; i < pools.presents.count; i++) {
              if (pools.presents.segmentIds[i] !== spur.id) continue;
              tallyTier(pools.presents.defIds[i]);
            }
          }
        };

        countSeg(trailWindow.curr);
        for (let hop = 0; hop < lvl.treeDepth + 4 && !trailWindow.curr.isGoalStage; hop++) {
          const next =
            (hop & 1) === 0
              ? (trailWindow.nextLeft ?? trailWindow.nextRight ?? trailWindow.nextCenter)
              : (trailWindow.nextRight ?? trailWindow.nextLeft ?? trailWindow.nextCenter);
          if (!next) break;
          const advS = Math.min(next.length * 0.5, DEFAULT_FORK_PRUNE_DISTANCE_M + 5);
          next.sampleSpineFrame(advS, frame);
          const res = trailWindow.updateProgression(
            next.id,
            advS,
            DEFAULT_FORK_PRUNE_DISTANCE_M,
            frame.posX,
            frame.posZ,
          );
          countSeg(trailWindow.curr);
          for (const pid of res.prunedIds) {
            pools.pruneBySegment(pid);
            layoutEngine.pruneSegment(pid);
          }
        }
      }

      const presPerKm = totalMainPresents / (totalLengthM / 1000);
      const meanDeluxePerLevel = totalDeluxe / seeds.length;
      expect(presPerKm, `L${levelNumber} pres/km=${presPerKm.toFixed(2)}`).toBeGreaterThanOrEqual(8);
      expect(presPerKm, `L${levelNumber} pres/km=${presPerKm.toFixed(2)}`).toBeLessThanOrEqual(16);
      expect(meanDeluxePerLevel, `L${levelNumber} gift_deluxe/level`).toBeGreaterThanOrEqual(0.5);
      expect(meanDeluxePerLevel, `L${levelNumber} gift_deluxe/level`).toBeLessThanOrEqual(5.0);
      expect(totalCommon).toBeGreaterThan(totalUncommon);
      expect(totalUncommon).toBeGreaterThan(totalClassic);
      expect(totalClassic).toBeGreaterThan(totalRare);
      expect(totalRare).toBeGreaterThan(totalDeluxe);
    }
  }, 15_000);

  it('spans >= 3,600 m (L1), >= 5,500 m (L6), and >= 7,500 m (L12) course lengths', () => {
    const l1Era = runCampaignLevelEra(getCampaignLevelDef(1)!, { seeds: 2 });
    const l6Era = runCampaignLevelEra(getCampaignLevelDef(6)!, { seeds: 2 });
    const l12Era = runCampaignLevelEra(getCampaignLevelDef(12)!, { seeds: 2 });
    expect(l1Era.meanCourseLengthM).toBeGreaterThanOrEqual(3600);
    expect(l6Era.meanCourseLengthM).toBeGreaterThanOrEqual(5500);
    expect(l12Era.meanCourseLengthM).toBeGreaterThanOrEqual(7500);
  });

  for (const [levelNumber, minDistance] of [
    [1, 3600],
    [6, 5500],
    [12, 0],
  ] as const) {
    const levelDef = getCampaignLevelDef(levelNumber)!;
    const envelope = resolveBandCourierEnvelope(levelDef.recommendedSkierId);
    const skiers =
      envelope.minSkier.id === envelope.maxSkier.id
        ? [envelope.minSkier]
        : [envelope.minSkier, envelope.maxSkier];
    for (const skierDef of skiers) {
      it(`completes L${levelNumber} with ${skierDef.name} (${skierDef.stats.maxSpeed} m/s) without impossible_clock`, () => {
        const runtime = resolveDefaultPhysicsRuntime();
        expect(runtime).not.toBeNull();
        const run = runPlaytestEpisode({
          personaId: 'expert',
          mode: 'campaign',
          levelNumber,
          seed: 1001,
          skierId: skierDef.id,
          physicsRuntime: runtime!,
        });
        expect(run.completed, `L${levelNumber} ${run.skierId}`).toBe(true);
        expect(run.hasNonFinite).toBe(false);
        expect(run.clockMarginSec).toBeGreaterThan(0);
        if (minDistance > 0) expect(run.distanceM).toBeGreaterThanOrEqual(minDistance);
        const flags = detectPlaytestFlags([run], evaluateSkillSeparation([run]));
        expect(flags.filter((f) => f.kind === 'impossible_clock')).toEqual([]);
      }, 15_000);
    }
  }

  it('preserves bitwise determinism and 0 B Jolt WASM leak across repeat campaign episodes', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    const warmup = new SkiSimulation({
      seed: 1001,
      gameMode: 'campaign',
      campaignLevel: 1,
      physicsRuntime: runtime!,
    });
    warmup.dispose();

    const l1A = runPlaytestEpisode({
      personaId: 'expert',
      mode: 'campaign',
      levelNumber: 1,
      seed: 1001,
      skierId: SKIER_JACKALOPE.id,
      physicsRuntime: runtime!,
    });
    const freeAfterFirst = runtime!.getFreeMemory();
    const l1B = runPlaytestEpisode({
      personaId: 'expert',
      mode: 'campaign',
      levelNumber: 1,
      seed: 1001,
      skierId: SKIER_JACKALOPE.id,
      physicsRuntime: runtime!,
    });
    expect(l1A.completed).toBe(true);
    expect(l1B.completed).toBe(true);
    expect(l1B.score).toBe(l1A.score);
    expect(runtime!.getActiveWorldSlotCount()).toBe(0);
    expect(runtime!.getFreeMemory()).toBe(freeAfterFirst);
  }, 15_000);
});
