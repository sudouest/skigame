import { describe, expect, it } from 'vitest';
import {
  CAMPAIGN_LEVELS,
  getCampaignLevelDef,
  resolveBandCourierEnvelope,
  resolveCampaignClockLimitSec,
} from '../../content/campaignLevels';
import {
  SKIER_BADGER,
  SKIER_FOX,
  SKIER_GNOME,
  SKIER_JACKALOPE,
  getAllSkiers,
} from '../../content/characters';
import { PROGRESSIVE_DIFFICULTY_TUNING } from '../../content/gameplayTuning';
import { STAGE_ORDER, getStageDef } from '../../content/stages';
import {
  DEFAULT_PACING_EXPERIMENT_MODE,
  PACING_EXPERIMENT_MODES,
  isPacingExperimentMode,
  resolvePacingExperimentMode,
  type MacroFeatureKind,
  type MicroSetpieceKind,
  type PacingExperimentMode,
} from '../../content/types';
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
import {
  TIER1_COOLDOWN_CAPACITY,
  applyTier1CooldownWeights,
  assignForkContracts,
  buildSegmentTensionEnvelope,
  canSkierClearCrevassePitch,
  composeSegmentBudget,
  computeSegmentZoneBlueprint,
  estimateApproachSpeedMps,
  getForkContractBudget,
  getForkContractInfo,
  isLethalHazardForbiddenByDirector,
  planSegmentMicroSetpieces,
  pushTier1Cooldown,
  resolveChapterBeatForDepth,
  resolvePacingFlags,
  sampleDirectorStateAtS,
  validateJumpReachability,
} from '../pacingExperiments';
import { resolveDefaultPhysicsRuntime } from '../physics/joltRuntime';
import { SkiSimulation } from '../skiSimulation';
import { DEFAULT_FORK_PRUNE_DISTANCE_M, TrailWindow } from '../trailWindow';
import {
  detectPlaytestFlags,
  evaluateSkillSeparation,
  runPlaytestEpisode,
} from '../../../scripts/lib/playtestPersonas';
import { runCampaignLevelEra } from '../../../scripts/lib/eraMetrics';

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
  pacingMode: PacingExperimentMode,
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
  layoutEngine.setPacingMode(pacingMode);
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
    pacingMode,
  );
  mf = new MountainField(trailWindow);
  ready = true;
  pools.clear();
  layoutEngine.reset(seed, pacingMode);
  mf.setWorldSeed(seed);
  trailWindow.reset(seed, startStageId, {
    forkMode: opts?.forkMode ?? 'normal',
    progressiveDifficulty: opts?.progressiveDifficulty ?? false,
    ...(campaignTree !== null ? { campaignTree } : {}),
    pacingMode,
  });
  return { pools, layoutEngine, trailWindow, mountainField: mf };
}

describe('Track B Pacing Experiments — Mode Resolution & Baseline Bit-for-Bit Identity', () => {
  it('resolves valid PacingExperimentMode strings and never exposes removed splitShelf', () => {
    expect(PACING_EXPERIMENT_MODES).toEqual([
      'baseline',
      'bag2zone',
      'director',
      'forks',
      'setpieces',
      'chapter-arc',
      'all',
    ]);
    for (const mode of PACING_EXPERIMENT_MODES) {
      expect(isPacingExperimentMode(mode)).toBe(true);
      expect(resolvePacingExperimentMode(mode.toUpperCase())).toBe(mode);
      const flags = resolvePacingFlags(mode);
      expect(flags.mode).toBe(mode);
    }
    expect(DEFAULT_PACING_EXPERIMENT_MODE).toBe('all');
    expect(resolvePacingFlags()).toEqual(resolvePacingFlags('all'));
    expect(isPacingExperimentMode('splitShelf')).toBe(false);
    expect(resolvePacingExperimentMode('invalid')).toBeNull();
    expect(resolvePacingFlags('all')).toEqual({
      mode: 'all',
      bag2zone: true,
      director: true,
      forks: true,
      setpieces: true,
      chapterArc: true,
    });
  });

  it('defaults unset pacingMode to all (bit-for-bit identical) while keeping explicit baseline opt-out intact across 180 ticks of Jolt simulation', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    const simDefault = new SkiSimulation({
      seed: 4242,
      skierId: 'skier_fox',
      gameMode: 'campaign',
      campaignLevel: 6,
      physicsRuntime: runtime!,
    });
    const simExplicitAll = new SkiSimulation({
      seed: 4242,
      skierId: 'skier_fox',
      gameMode: 'campaign',
      campaignLevel: 6,
      pacingMode: 'all',
      physicsRuntime: runtime!,
    });
    const simBaselineA = new SkiSimulation({
      seed: 4242,
      skierId: 'skier_fox',
      gameMode: 'campaign',
      campaignLevel: 6,
      pacingMode: 'baseline',
      physicsRuntime: runtime!,
    });
    const simBaselineB = new SkiSimulation({
      seed: 4242,
      skierId: 'skier_fox',
      gameMode: 'campaign',
      campaignLevel: 6,
      pacingMode: 'baseline',
      physicsRuntime: runtime!,
    });

    try {
      const stA = simDefault.getState();
      const stB = simExplicitAll.getState();
      const stBaseA = simBaselineA.getState();
      const stBaseB = simBaselineB.getState();
      expect(stA.pacingMode).toBe(DEFAULT_PACING_EXPERIMENT_MODE);
      expect(stB.pacingMode).toBe('all');
      expect(stBaseA.pacingMode).toBe('baseline');
      expect(stBaseB.pacingMode).toBe('baseline');
      expect(stA.maxTimeSec).toBe(stB.maxTimeSec);
      expect(stA.timeRemainingSec).toBe(stB.timeRemainingSec);
      expect(stA.trailWindow.curr.id).toBe(stB.trailWindow.curr.id);
      expect(stA.trailWindow.curr.length).toBe(stB.trailWindow.curr.length);
      expect(stA.entities.hazards.count).toBe(stB.entities.hazards.count);
      expect(stA.entities.presents.count).toBe(stB.entities.presents.count);
      expect(stA.entities.ramps.count).toBe(stB.entities.ramps.count);
      expect(stA.entities.slalomGates.count).toBe(stB.entities.slalomGates.count);
      expect(stA.entities.deliveryZones.count).toBe(stB.entities.deliveryZones.count);

      // Baseline opt-out preserves legacy clock limits and zero fork contracts
      expect(stBaseA.maxTimeSec).toBe(stBaseB.maxTimeSec);
      expect(stBaseA.trailWindow.curr.forkContract).toBeNull();
      expect(stBaseB.trailWindow.curr.forkContract).toBeNull();
      expect(stBaseA.trailWindow.curr.landmarks.every((lm) => lm.forkContract === undefined)).toBe(true);
      expect(stBaseB.trailWindow.curr.landmarks.every((lm) => lm.forkContract === undefined)).toBe(true);

      // Step default vs explicit 'all' AND baseline A vs baseline B for 180 ticks
      const intentA = createMutablePlayerIntent();
      const intentB = createMutablePlayerIntent();
      const intentBaseA = createMutablePlayerIntent();
      const intentBaseB = createMutablePlayerIntent();
      for (let t = 0; t < 180; t++) {
        const push = t === 0;
        const steer = Math.sin(t * 0.08) * 0.45;
        for (const intent of [intentA, intentB, intentBaseA, intentBaseB]) {
          intent.pushOff = push;
          intent.pushOffPower = 0.85;
          intent.steer = steer;
        }
        simDefault.step(FIXED_DT, intentA);
        simExplicitAll.step(FIXED_DT, intentB);
        simBaselineA.step(FIXED_DT, intentBaseA);
        simBaselineB.step(FIXED_DT, intentBaseB);
      }

      const endA = simDefault.getState();
      const endB = simExplicitAll.getState();
      expect(endA.currSkier.posX).toBe(endB.currSkier.posX);
      expect(endA.currSkier.posY).toBe(endB.currSkier.posY);
      expect(endA.currSkier.posZ).toBe(endB.currSkier.posZ);
      expect(endA.currSkier.speed).toBe(endB.currSkier.speed);
      expect(endA.distanceM).toBe(endB.distanceM);
      expect(endA.score).toBe(endB.score);
      expect(endA.timeRemainingSec).toBe(endB.timeRemainingSec);

      const endBaseA = simBaselineA.getState();
      const endBaseB = simBaselineB.getState();
      expect(endBaseA.currSkier.posX).toBe(endBaseB.currSkier.posX);
      expect(endBaseA.currSkier.posY).toBe(endBaseB.currSkier.posY);
      expect(endBaseA.currSkier.posZ).toBe(endBaseB.currSkier.posZ);
      expect(endBaseA.currSkier.speed).toBe(endBaseB.currSkier.speed);
      expect(endBaseA.distanceM).toBe(endBaseB.distanceM);
      expect(endBaseA.score).toBe(endBaseB.score);
      expect(endBaseA.timeRemainingSec).toBe(endBaseB.timeRemainingSec);
    } finally {
      simDefault.dispose();
      simExplicitAll.dispose();
      simBaselineA.dispose();
      simBaselineB.dispose();
    }
  });
});

describe('Track B Experiment Invariants — Every Mode Passes Curvature/Yaw/SafeX and 0 B Jolt WASM Leak', () => {
  it('validates all 7 modes for spline invariants and exact 0 B Jolt WASM leak', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();
    const frame = createSpineFrameOut();

    // Warm up Jolt pool once before measuring exact 0 B leak per mode
    const warmup = new SkiSimulation({
      seed: 101,
      gameMode: 'endless',
      pacingMode: 'all',
      physicsRuntime: runtime!,
    });
    warmup.dispose();
    expect(runtime!.getActiveWorldSlotCount()).toBe(0);

    for (const mode of PACING_EXPERIMENT_MODES) {
      const freeBefore = runtime!.getFreeMemory();
      const sim = new SkiSimulation({
        seed: 2026,
        skierId: 'skier_fox',
        gameMode: mode === 'chapter-arc' ? 'campaign' : 'endless',
        campaignLevel: mode === 'chapter-arc' ? 6 : undefined,
        progressiveDifficulty: mode !== 'chapter-arc',
        pacingMode: mode,
        physicsRuntime: runtime!,
      });

      try {
        const intent = createMutablePlayerIntent();
        intent.pushOff = true;
        intent.pushOffPower = 0.85;
        sim.step(FIXED_DT, intent);
        intent.pushOff = false;

        for (let t = 0; t < 90; t++) {
          sim.savePreviousPoses();
          sim.step(FIXED_DT, intent);
        }

        const st = sim.getState();
        expect(st.pacingMode).toBe(mode);
        expect(Number.isFinite(st.currSkier.posX)).toBe(true);
        expect(Number.isFinite(st.currSkier.posY)).toBe(true);
        expect(Number.isFinite(st.currSkier.posZ)).toBe(true);

        // Check curvature & yaw invariants across all loaded segments
        const loaded = [
          st.trailWindow.prev,
          st.trailWindow.curr,
          st.trailWindow.nextLeft,
          st.trailWindow.nextCenter,
          st.trailWindow.nextRight,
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
        sim.dispose();
      }

      expect(runtime!.getActiveWorldSlotCount()).toBe(0);
      expect(runtime!.getFreeMemory()).toBe(freeBefore);
    }
  }, 15_000);
});

describe('B1 (`bag2zone`) — Tier-1 Cooldown Ring & 2-Zone Segment Blueprints', () => {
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

    // Step-down fallback when ONLY 2 candidates are eligible and both are cooling down
    const twoOnly = { none: 0, islandDivider: 0, crevasse: 0.5, halfpipe: 0.5, sideSpur: 0 };
    const stepped = applyTier1CooldownWeights(twoOnly, ['crevasse', 'halfpipe']);
    expect(stepped.crevasse).toBe(0);
    expect(stepped.halfpipe).toBe(0.5);

    // Full fallback when ONLY 1 candidate is eligible and it is cooling down
    const singleOnly = { none: 0, islandDivider: 0, crevasse: 0.5, halfpipe: 0, sideSpur: 0 };
    const fullFallback = applyTier1CooldownWeights(singleOnly, ['crevasse']);
    expect(fullFallback.crevasse).toBe(0.5);
  });

  it('eliminates consecutive identical Tier-1 macro repeats across promoted chains and preserves 2-zone + sideSpur blueprints', () => {
    const frame = createSpineFrameOut();
    const world = createStandaloneWorld(777, 'granite-gorge', 'bag2zone', {
      forkMode: 'lock',
      progressiveDifficulty: false,
    });

    const realizedMacros: MacroFeatureKind[] = [];
    let saw2ZoneBlueprint = false;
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
      const kind = resolveKind(curr);
      realizedMacros.push(kind);

      const bp = curr.zoneBlueprint ?? computeSegmentZoneBlueprint(curr);
      if (curr.length >= 420) {
        expect(bp.enabled).toBe(true);
        expect(bp.zoneA.startS).toBe(45);
        expect(bp.zoneA.endS).toBeLessThanOrEqual(220);
        expect(bp.transition.startS).toBeGreaterThanOrEqual(240);
        expect(bp.transition.endS).toBeLessThanOrEqual(310);
        expect(bp.zoneB.startS).toBeGreaterThanOrEqual(320);
        expect(bp.zoneB.endS).toBeLessThanOrEqual(520);
        saw2ZoneBlueprint = true;
      }
      if (curr.sideSpurs.length > 0) {
        sawParallelSpur = true;
        expect(bp.hasParallelSpur).toBe(true);
        expect(bp.zoneBKind).toBe('complementary_weave');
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

    expect(saw2ZoneBlueprint).toBe(true);
    expect(world.trailWindow.recentTier1.length).toBeLessThanOrEqual(TIER1_COOLDOWN_CAPACITY);

    // Zero consecutive identical Tier-1 macro repeats (none or non-none) on granite-gorge (which has 5 eligible kinds)
    for (let i = 1; i < realizedMacros.length; i++) {
      expect(realizedMacros[i]).not.toBe(realizedMacros[i - 1]);
    }
    // Check parallel sideSpur across a few seeds if not hit on seed 777
    if (!sawParallelSpur) {
      for (let seed = 100; seed < 115 && !sawParallelSpur; seed++) {
        const w2 = createStandaloneWorld(seed, 'powder-bowl', 'bag2zone', { forkMode: 'lock' });
        for (const seg of [w2.trailWindow.curr, w2.trailWindow.nextLeft, w2.trailWindow.nextRight]) {
          if (seg && seg.sideSpurs.length > 0) {
            sawParallelSpur = true;
            expect(seg.zoneBlueprint?.hasParallelSpur).toBe(true);
            expect(seg.zoneBlueprint?.zoneBKind).toBe('complementary_weave');
          }
        }
      }
    }
    expect(sawParallelSpur).toBe(true);
  });
});

describe('B2 (`director`) — 4-State Tension-Release Envelope & Lethal-Free PeakFade Cushion', () => {
  it('builds a 4-state envelope with 100-130 m PeakFade cushion and 180-220 m RelaxVista window', () => {
    const env = buildSegmentTensionEnvelope({
      segmentId: 12,
      lengthM: 560,
      hasFork: true,
      approachSpeedMps: 24,
      crevasseRange: { startS: 140, endS: 176 },
      steepRampRanges: [{ startS: 210, endS: 255 }],
      deliveryPositions: [280, 460],
    });
    expect(env.enabled).toBe(true);
    const states = env.windows.map((w) => w.state);
    expect(states[0]).toBe('BuildUp');
    expect(states[1]).toBe('SustainPeak');
    expect(states[2]).toBe('PeakFade');
    expect(states[states.length - 1]).toBe('RelaxVista');
    expect(env.peakFadeCushions.length).toBe(2);
    const crevCushion = env.peakFadeCushions[0]!;
    expect(crevCushion.startS).toBe(176);
    expect(crevCushion.endS - crevCushion.startS).toBeGreaterThanOrEqual(100);
    expect(crevCushion.endS - crevCushion.startS).toBeLessThanOrEqual(130);
    expect(isLethalHazardForbiddenByDirector(env, 205)).toBe(true);
    expect(sampleDirectorStateAtS(env, 205)).toBe('PeakFade');

    // Steep-ramp PeakFade cushion anchors at landing r.endS (255), NOT takeoff r.startS (210)
    const steepCushion = env.peakFadeCushions[1]!;
    expect(steepCushion.source).toBe('steep_ramp');
    expect(steepCushion.startS).toBe(255);
    const expectedPeakFadeLen = crevCushion.endS - crevCushion.startS;
    expect(steepCushion.endS).toBe(Math.min(560, 255 + expectedPeakFadeLen));
    expect(steepCushion.endS - steepCushion.startS).toBeGreaterThanOrEqual(100);
    expect(steepCushion.endS - steepCushion.startS).toBeLessThanOrEqual(130);
    expect(isLethalHazardForbiddenByDirector(env, 255 + expectedPeakFadeLen - 5)).toBe(true);

    const vista = env.relaxVistaWindows[0]!;
    expect(vista.endS - vista.startS).toBeGreaterThanOrEqual(180);
    expect(vista.endS - vista.startS).toBeLessThanOrEqual(220);
    expect(sampleDirectorStateAtS(env, 500)).toBe('RelaxVista');
  });

  it('keeps PeakFade cushions strictly free of lethal hazards and patrolling bears during LayoutEngine baking', () => {
    let checkedCushions = 0;
    const frame = createSpineFrameOut();
    const proj = createSpineProjectionOut();

    for (const mode of ['director', 'all'] as const) {
      for (let seed = 10; seed < 35; seed++) {
        const world = createStandaloneWorld(seed, 'granite-gorge', mode, {
          forkMode: 'lock',
        });
        const segs = [world.trailWindow.curr, world.trailWindow.nextLeft, world.trailWindow.nextRight];
        for (const seg of segs) {
          if (!seg) continue;
          const env = seg.tensionEnvelope;
          expect(env).not.toBeNull();
          expect(env!.enabled).toBe(true);
          if (env!.peakFadeCushions.length === 0) continue;

          for (const cushion of env!.peakFadeCushions) {
            checkedCushions++;
            // Check every lethal hazard on this segment
            const haz = world.pools.hazards;
            for (let i = 0; i < haz.count; i++) {
              if (haz.segmentIds[i] !== seg.id || !haz.lethalFlags[i]) continue;
              seg.projectXZ(haz.posX[i]!, haz.posZ[i]!, proj);
              const sApprox = proj.s;
              const inCushion = sApprox >= cushion.startS + 1 && sApprox <= cushion.endS - 1;
              expect(
                inCushion,
                `[${mode}] lethal hazard at s=${sApprox.toFixed(1)} inside ${cushion.source} PeakFade [${cushion.startS}, ${cushion.endS}]`,
              ).toBe(false);
            }
            // Check every patrolling bear/creature on this segment
            const creatures = world.pools.creatures;
            for (let i = 0; i < creatures.count; i++) {
              if (creatures.segmentIds[i] !== seg.id) continue;
              seg.projectXZ(creatures.posX[i]!, creatures.posZ[i]!, proj);
              const sApprox = proj.s;
              const inCushion = sApprox >= cushion.startS + 1 && sApprox <= cushion.endS - 1;
              expect(
                inCushion,
                `[${mode}] creature at s=${sApprox.toFixed(1)} inside ${cushion.source} PeakFade [${cushion.startS}, ${cushion.endS}]`,
              ).toBe(false);
            }
          }
          // Keep `frame` exercised cleanly
          seg.sampleSpineFrame(Math.min(seg.length * 0.5, 100), frame);
        }
      }
    }

    expect(checkedCushions).toBeGreaterThan(0);
  });
});

describe('B3 (`forks`) — Progressive Endless Segment-1 Forks & Telegraphed Fork Contracts', () => {
  it('enables Progressive Endless Segment-1 forks with optional L/R ForkContractInfo exposed on segments and forkArch landmarks', () => {
    const baselineWorld = createStandaloneWorld(303, 'powder-bowl', 'baseline', {
      forkMode: 'normal',
      progressiveDifficulty: true,
    });
    expect(baselineWorld.trailWindow.curr.fork.hasFork).toBe(false);
    // Straight continuation sits in nextLeft while nextRight stays null in baseline progressive Segment 1
    expect(baselineWorld.trailWindow.nextRight).toBeNull();

    let sawUnflavored = false;
    let sawFlavored = false;
    for (let seed = 300; seed < 330; seed++) {
      const forksWorld = createStandaloneWorld(seed, 'powder-bowl', 'forks', {
        forkMode: 'normal',
        progressiveDifficulty: true,
      });
      const curr = forksWorld.trailWindow.curr;
      expect(curr.fork.hasFork).toBe(true);
      expect(forksWorld.trailWindow.nextLeft).not.toBeNull();
      expect(forksWorld.trailWindow.nextRight).not.toBeNull();

      const leftContract = forksWorld.trailWindow.nextLeft!.forkContract;
      const rightContract = forksWorld.trailWindow.nextRight!.forkContract;
      if (leftContract !== null && rightContract !== null) {
        expect(leftContract.kind).not.toBe(rightContract.kind);
      }
      if (leftContract === null || rightContract === null) sawUnflavored = true;
      if (leftContract !== null || rightContract !== null) sawFlavored = true;

      expect(curr.fork.leftContract ?? null).toEqual(leftContract);
      expect(curr.fork.rightContract ?? null).toEqual(rightContract);

      const forkArches = curr.landmarks.filter((lm) => lm.kind === 'forkArch');
      expect(forkArches).toHaveLength(2);
      const leftArch = forkArches.find((lm) => lm.forkSide === 'left');
      const rightArch = forkArches.find((lm) => lm.forkSide === 'right');
      expect(leftArch?.forkContract ?? null).toEqual(leftContract);
      expect(rightArch?.forkContract ?? null).toEqual(rightContract);
    }
    expect(sawUnflavored).toBe(true);
    expect(sawFlavored).toBe(true);
  });

  it('keeps unflavored (null) fork branches common (>=45%), emits zero gift_rush, surfaces null-vs-null forks, and keeps non-null pairs distinct across 200 forks', () => {
    const rng = new SeededRng(2026);
    const totalForks = 200;
    let nullBranches = 0;
    let bothNullForks = 0;
    const seenKinds = new Set<string>();

    for (let i = 0; i < totalForks; i++) {
      const sA = STAGE_ORDER[i % STAGE_ORDER.length]!;
      const sB = STAGE_ORDER[(Math.floor(i / STAGE_ORDER.length) + i) % STAGE_ORDER.length]!;
      const pair = assignForkContracts(getStageDef(sA)!, getStageDef(sB)!, rng);

      if (pair.left === null) {
        nullBranches++;
      } else {
        expect(pair.left.kind as string).not.toBe('gift_rush');
        expect(pair.left.steepnessPip).toBeGreaterThanOrEqual(1);
        expect(pair.left.steepnessPip).toBeLessThanOrEqual(3);
        seenKinds.add(pair.left.kind);
      }
      if (pair.right === null) {
        nullBranches++;
      } else {
        expect(pair.right.kind as string).not.toBe('gift_rush');
        expect(pair.right.steepnessPip).toBeGreaterThanOrEqual(1);
        expect(pair.right.steepnessPip).toBeLessThanOrEqual(3);
        seenKinds.add(pair.right.kind);
      }
      if (pair.left === null && pair.right === null) {
        bothNullForks++;
      }
      if (pair.left !== null && pair.right !== null) {
        expect(pair.left.kind).not.toBe(pair.right.kind);
      }
    }

    const nullBranchRate = nullBranches / (totalForks * 2);
    expect(nullBranchRate).toBeGreaterThanOrEqual(0.45);
    expect(bothNullForks).toBeGreaterThan(0);
    expect(seenKinds).toEqual(new Set(['big_air', 'safe_breather', 'express_cut']));
  });
});

describe('B4 (`setpieces`) — 5 Terrain-Coupled Micro-Setpieces & Fake-Player Speed Estimator', () => {
  it('validates jump reachability across Badger (25.5 m/s) through Jackalope (42.5 m/s)', () => {
    const world = createStandaloneWorld(505, 'granite-gorge', 'setpieces', {
      forkMode: 'lock',
    });
    const seg = world.trailWindow.nextLeft ?? world.trailWindow.curr;

    const badgerEst = estimateApproachSpeedMps(seg, 180, SKIER_BADGER);
    const jackalopeEst = estimateApproachSpeedMps(seg, 180, SKIER_JACKALOPE);
    expect(badgerEst.speedMps).toBeGreaterThan(12);
    expect(badgerEst.speedMps).toBeLessThanOrEqual(SKIER_BADGER.stats.maxSpeed + 0.01);
    expect(jackalopeEst.speedMps).toBeGreaterThanOrEqual(badgerEst.speedMps);
    expect(jackalopeEst.speedMps).toBeLessThanOrEqual(SKIER_JACKALOPE.stats.maxSpeed + 0.01);

    const standardReach = validateJumpReachability(seg, 160, 0, 'ski_ramp_standard');
    expect(standardReach.reachableForAllSkiers).toBe(true);
    expect(standardReach.jackalopeRangeM).toBeGreaterThanOrEqual(standardReach.badgerRangeM);

    // Impossibly wide 90 m gap must fail reachability validation cleanly
    const impossibleReach = validateJumpReachability(seg, 160, 90, 'ski_ramp_standard');
    expect(impossibleReach.reachableForAllSkiers).toBe(false);
    expect(impossibleReach.reachableForTargetBand).toBe(false);
  });

  it('calibrates jump reachability and crevasse pitch gates to the chapter target courier band', () => {
    const steepWorld = createStandaloneWorld(707, 'icy-black', 'setpieces', {
      forkMode: 'lock',
    });
    const steepSeg = steepWorld.trailWindow.nextLeft ?? steepWorld.trailWindow.curr;

    // Wide 34 m gap on a steep black run: Badger falls short, Fox/Jackalope clear cleanly,
    // and landing clearance remains protected for Jackalope across all envelopes.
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
    expect(foxReach.maxSkierId).toBe(SKIER_JACKALOPE.id);
    expect(foxReach.reachableForTargetBand).toBe(true);
    expect(jackReach.minSkierId).toBe(SKIER_JACKALOPE.id);
    expect(jackReach.maxSkierId).toBe(SKIER_JACKALOPE.id);
    expect(jackReach.reachableForTargetBand).toBe(true);

    // Crevasse pitch clearance matches Badger's gentle-slope floor while scaling for faster bands
    expect(canSkierClearCrevassePitch(17.5, SKIER_BADGER)).toBe(false);
    expect(canSkierClearCrevassePitch(24.0, SKIER_BADGER)).toBe(true);
    expect(canSkierClearCrevassePitch(16.0, SKIER_GNOME)).toBe(true);
    expect(canSkierClearCrevassePitch(16.0, SKIER_FOX)).toBe(true);
    expect(canSkierClearCrevassePitch(16.0, SKIER_JACKALOPE)).toBe(true);
    expect(canSkierClearCrevassePitch(30.5, SKIER_BADGER, 36)).toBe(false);
    expect(canSkierClearCrevassePitch(30.5, SKIER_FOX, 36)).toBe(true);
    expect(canSkierClearCrevassePitch(30.5, SKIER_JACKALOPE, 36)).toBe(true);
  });

  it('sizes Band 4 tension-envelope cushions larger than Band 1 using the band minSkier speed', () => {
    const lv1 = getCampaignLevelDef(1)!;
    const lv12 = getCampaignLevelDef(12)!;
    const w1 = createStandaloneWorld(42, lv1.startStageId, 'all', {
      forkMode: 'normal',
      progressiveDifficulty: false,
      campaignTree: buildCampaignTreeConfig(lv1),
    });
    const w12 = createStandaloneWorld(42, lv12.startStageId, 'all', {
      forkMode: 'normal',
      progressiveDifficulty: false,
      campaignTree: buildCampaignTreeConfig(lv12),
    });

    const env1 = (w1.trailWindow.nextLeft ?? w1.trailWindow.curr).tensionEnvelope;
    const env12 = (w12.trailWindow.nextLeft ?? w12.trailWindow.curr).tensionEnvelope;
    expect(env1).not.toBeNull();
    expect(env12).not.toBeNull();

    const relax1 = env1!.relaxVistaWindows[0]!;
    const relax12 = env12!.relaxVistaWindows[0]!;
    expect(relax12.endS - relax12.startS).toBeGreaterThan(relax1.endS - relax1.startS);

    // Compare PeakFade cushion length directly without 500-600 m RelaxVista partition clamping
    const seg1 = w1.trailWindow.nextLeft ?? w1.trailWindow.curr;
    const seg12 = w12.trailWindow.nextLeft ?? w12.trailWindow.curr;
    const badgerSpeed = estimateApproachSpeedMps(seg1, seg1.length * 0.5, SKIER_BADGER).speedMps;
    const jackSpeed = estimateApproachSpeedMps(seg12, seg12.length * 0.5, SKIER_JACKALOPE).speedMps;
    const cushionEnv1 = buildSegmentTensionEnvelope({
      segmentId: 1,
      lengthM: 600,
      hasFork: true,
      approachSpeedMps: badgerSpeed,
      crevasseRange: null,
      steepRampRanges: [{ startS: 120, endS: 160 }],
      deliveryPositions: [],
    });
    const cushionEnv12 = buildSegmentTensionEnvelope({
      segmentId: 2,
      lengthM: 600,
      hasFork: true,
      approachSpeedMps: jackSpeed,
      crevasseRange: null,
      steepRampRanges: [{ startS: 120, endS: 160 }],
      deliveryPositions: [],
    });
    const c1 = cushionEnv1.peakFadeCushions[0]!;
    const c12 = cushionEnv12.peakFadeCushions[0]!;
    expect(c12.endS - c12.startS).toBeGreaterThan(c1.endS - c1.startS);
  });

  it('materializes all 5 micro-setpieces cleanly across segments while preserving safeX clearance', () => {
    const observed = new Set<MicroSetpieceKind>();
    const rng = new SeededRng(2026);

    for (const stageId of STAGE_ORDER) {
      for (let seed = 1; seed <= 8; seed++) {
        const world = createStandaloneWorld(seed * 37, stageId, 'setpieces', {
          forkMode: 'lock',
        });
        for (const seg of [world.trailWindow.curr, world.trailWindow.nextLeft, world.trailWindow.nextRight]) {
          if (!seg) continue;
          for (const sp of seg.appliedSetpieces) {
            observed.add(sp.kind);
          }

          // Also directly verify each preferred setpiece can be planned on compatible segments
          for (const reqKind of ALL_FIVE_SETPIECES) {
            if (observed.has(reqKind)) continue;
            const planned = planSegmentMicroSetpieces(seg, [220, 380], [], reqKind, rng);
            if (planned.some((p) => p.kind === reqKind)) {
              observed.add(reqKind);
            }
          }

          // Every lethal hazard baked alongside setpieces must still keep safeX clear
          const haz = world.pools.hazards;
          const proj = createSpineProjectionOut();
          for (let i = 0; i < haz.count; i++) {
            if (haz.segmentIds[i] !== seg.id || !haz.lethalFlags[i]) continue;
            seg.projectXZ(haz.posX[i]!, haz.posZ[i]!, proj);
            const safeX = seg.sampleSafeX(proj.s);
            const edgeClearance = Math.abs(proj.signedX - safeX) - haz.radius[i]!;
            expect(edgeClearance).toBeGreaterThanOrEqual(0.5);
          }
        }
      }
    }

    for (const kind of ALL_FIVE_SETPIECES) {
      expect(observed.has(kind), `expected micro-setpiece '${kind}' to be reachable/plannable`).toBe(
        true,
      );
    }
  });

  it('spawns all 3 crevasse_vista_sprint approach gifts cleanly upstream of the crevasse ramp window', () => {
    const proj = createSpineProjectionOut();
    let verifiedCrevasseSprints = 0;

    for (let seed = 1; seed <= 40 && verifiedCrevasseSprints < 3; seed++) {
      const world = createStandaloneWorld(seed * 19, 'icy-black', 'setpieces', {
        forkMode: 'lock',
      });
      for (const seg of [world.trailWindow.curr, world.trailWindow.nextLeft, world.trailWindow.nextRight]) {
        if (!seg || seg.spine.pisteFeatureKind !== 'crevasse') continue;
        if (!seg.appliedSetpieces.some((sp) => sp.kind === 'crevasse_vista_sprint')) continue;

        const s0 = seg.spine.featureStartS;
        const presents = world.pools.presents;
        const sprintGiftS: number[] = [];
        for (let i = 0; i < presents.count; i++) {
          if (presents.segmentIds[i] !== seg.id) continue;
          seg.projectXZ(presents.posX[i]!, presents.posZ[i]!, proj);
          if (proj.s >= s0 - 40 && proj.s <= s0 - 20) {
            sprintGiftS.push(proj.s);
          }
        }
        // All 3 sprint gifts (s0-38, s0-30, s0-22) must survive outside rampWindows & crevasse cutout
        expect(sprintGiftS.length).toBeGreaterThanOrEqual(3);
        verifiedCrevasseSprints++;
      }
    }

    expect(verifiedCrevasseSprints).toBeGreaterThan(0);
  });

  it('keeps TrailWindow, LayoutEngine, and SimState synchronized when setPacingMode is called directly', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const sim = new SkiSimulation({
      seed: 707,
      gameMode: 'endless',
      progressiveDifficulty: true,
      pacingMode: 'baseline',
      physicsRuntime: runtime,
    });
    try {
      expect(sim.getPacingMode()).toBe('baseline');
      expect(sim.getState().pacingMode).toBe('baseline');
      sim.setPacingMode('forks');
      expect(sim.getPacingMode()).toBe('forks');
      expect(sim.getState().pacingMode).toBe('forks');
      // After direct setPacingMode('forks'), resetting without explicit pacingMode retains 'forks'
      sim.reset(707, 'skier_fox', { gameMode: 'endless', progressiveDifficulty: true });
      expect(sim.getState().trailWindow.curr.fork.hasFork).toBe(true);
    } finally {
      sim.dispose();
    }
  });
});

describe('B5 (`chapter-arc`) — Kishōtenketsu Beats on Ch 1, Ch 6, Ch 12 & Multi-Skier Completion', () => {
  it('authors Ki -> Shō -> Ten -> Ketsu beat scripts mapped across full treeDepth on Ch 1 (7), Ch 6 (11), and Ch 12 (15) and caps steep express_cut pitch', () => {
    const ch1 = getCampaignLevelDef(1)!;
    const ch6 = getCampaignLevelDef(6)!;
    const ch12 = getCampaignLevelDef(12)!;

    expect(ch1.treeDepth).toBe(7);
    expect(ch6.treeDepth).toBe(11);
    expect(ch12.treeDepth).toBe(15);
    expect(ch1.beats?.length).toBe(4);
    expect(ch6.beats?.length).toBe(4);
    expect(ch12.beats?.length).toBe(6);

    // Normalized-progress mapping across full treeDepth: depth 1 -> Ki, depth treeDepth -> Ketsu, early/late mid -> Shō/Ten
    for (const ch of [ch1, ch6, ch12]) {
      expect(resolveChapterBeatForDepth(ch.beats, 1, ch.treeDepth)?.role).toBe('ki');
      expect(resolveChapterBeatForDepth(ch.beats, 2, ch.treeDepth)?.role).toBe('sho');
      expect(resolveChapterBeatForDepth(ch.beats, ch.treeDepth - 1, ch.treeDepth)?.role).toBe('ten');
      expect(resolveChapterBeatForDepth(ch.beats, ch.treeDepth, ch.treeDepth)?.role).toBe('ketsu');
      expect(resolveChapterBeatForDepth(ch.beats, ch.treeDepth + 1, ch.treeDepth)).toBeNull();
    }

    // Legacy 2-arg exact lookup remains deterministic
    expect(resolveChapterBeatForDepth(ch6.beats, 1)?.role).toBe('ki');
    expect(resolveChapterBeatForDepth(ch6.beats, 4)?.role).toBe('ketsu');

    // Budget clamps: slalomGateChanceMult <= 1.25, presentDensityMult <= 1.05, presentTierShift === 0 on all 3 contracts, and steep express_cut pitch <= 1.0
    const bigAir = getForkContractInfo('big_air');
    const safeBreather = getForkContractInfo('safe_breather');
    const express = getForkContractInfo('express_cut');
    for (const contract of [bigAir, safeBreather, express]) {
      const cb = getForkContractBudget(contract);
      expect(cb.presentTierShift).toBe(0);
      expect(cb.presentDensityMult).toBeLessThanOrEqual(1.05);
    }
    expect(getForkContractBudget(bigAir).rampChanceMult).toBe(1.85);
    expect(getForkContractBudget(bigAir).preferSteepRamps).toBe(true);

    const gentleExpress = composeSegmentBudget(express, null, 15.0);
    const steepExpressIcy = composeSegmentBudget(express, null, 30.5);
    const steepExpressBlizz = composeSegmentBudget(express, null, 29.0);
    expect(gentleExpress.pitchScaleMult).toBeGreaterThan(1.0);
    expect(steepExpressIcy.pitchScaleMult).toBeLessThanOrEqual(1.0);
    expect(steepExpressBlizz.pitchScaleMult).toBeLessThanOrEqual(1.0);

    const bigAirBudget = composeSegmentBudget(bigAir, ch12.beats![5], 30.5);
    expect(bigAirBudget.slalomGateChanceMult).toBeLessThanOrEqual(1.25);
    expect(bigAirBudget.presentDensityMult).toBeLessThanOrEqual(1.15);
    expect(bigAirBudget.presentTierShift).toBe(0);
    expect(bigAirBudget.pitchScaleMult).toBeLessThanOrEqual(1.0);

    // Baseline clock limits remain completely untouched when pacingMode === 'baseline'
    for (const lvl of CAMPAIGN_LEVELS) {
      expect(resolveCampaignClockLimitSec(lvl, 'baseline')).toBe(lvl.clockLimitSec);
      expect(resolveCampaignClockLimitSec(lvl, 'chapter-arc')).toBeGreaterThanOrEqual(
        lvl.clockLimitSec,
      );
      expect(resolveCampaignClockLimitSec(lvl, 'all')).toBe(
        resolveCampaignClockLimitSec(lvl, 'chapter-arc'),
      );
    }

    // Character selection is NEVER locked or forced on Ch 1, Ch 6, or Ch 12
    const runtime = resolveDefaultPhysicsRuntime()!;
    for (const levelNumber of [1, 6, 12]) {
      for (const skier of getAllSkiers()) {
        const sim = new SkiSimulation({
          seed: 1001,
          skierId: skier.id,
          gameMode: 'campaign',
          campaignLevel: levelNumber,
          pacingMode: 'chapter-arc',
          physicsRuntime: runtime,
        });
        expect(sim.getState().skierId).toBe(skier.id);
        sim.dispose();
      }
    }
  });

  it('enforces >= 55 m minimum gap between scoring slalom gates across baseline, setpieces, and all, and keeps all-mode present density in 8-16/km', () => {
    const proj = createSpineProjectionOut();
    let totalAllPresents = 0;
    let totalAllLengthM = 0;
    let totalSlalomPairsChecked = 0;

    for (const mode of ['baseline', 'setpieces', 'all'] as const) {
      for (const stageId of STAGE_ORDER) {
        for (let seedIdx = 0; seedIdx < 4; seedIdx++) {
          const seed = 1100 + seedIdx * 97 + STAGE_ORDER.indexOf(stageId) * 17;
          const world = createStandaloneWorld(seed, stageId, mode, {
            forkMode: 'normal',
            progressiveDifficulty: false,
          });
          const segs = [
            world.trailWindow.curr,
            world.trailWindow.nextLeft,
            world.trailWindow.nextRight,
          ];
          const gates = world.pools.slalomGates;
          const presents = world.pools.presents;

          for (const seg of segs) {
            if (!seg) continue;
            // Check every pair of scoring slalom gates (markerStyle === 0) on this segment
            const gateSs: number[] = [];
            for (let i = 0; i < gates.count; i++) {
              if (gates.segmentIds[i] !== seg.id || gates.markerStyle[i] !== 0) continue;
              seg.projectXZ(gates.posX[i]!, gates.posZ[i]!, proj);
              gateSs.push(proj.s);
            }
            gateSs.sort((a, b) => a - b);
            for (let i = 1; i < gateSs.length; i++) {
              const gapM = gateSs[i]! - gateSs[i - 1]!;
              expect(
                gapM,
                `[${mode}] ${seg.stageId} seg#${seg.id} scoring slalom gap ${gapM.toFixed(2)} m < 55 m`,
              ).toBeGreaterThanOrEqual(55);
              totalSlalomPairsChecked++;
            }

            if (mode === 'all') {
              let segPresents = 0;
              for (let i = 0; i < presents.count; i++) {
                if (presents.segmentIds[i] === seg.id) segPresents++;
              }
              totalAllPresents += segPresents;
              totalAllLengthM += seg.length;
            }
          }
        }
      }
    }

    expect(totalSlalomPairsChecked).toBeGreaterThan(20);
    const allPresentsPerKm = totalAllPresents / (totalAllLengthM / 1000);
    expect(allPresentsPerKm).toBeGreaterThanOrEqual(8);
    expect(allPresentsPerKm).toBeLessThanOrEqual(16);
  });

  it('maintains thinned ~8-16 presents/km density and rare ~0.5-5 Royal Gifts (gift_deluxe) per full chapter across L1, L6, and L12', () => {
    const frame = createSpineFrameOut();
    const seeds = [1001, 1002, 1003, 1004, 1005];

    for (const mode of ['all', 'baseline'] as const) {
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
          const campaignConfig: CampaignTreeConfig = {
            levelNumber: lvl.levelNumber,
            treeDepth: lvl.treeDepth,
            startStageId: lvl.startStageId,
            allowedStageIds: lvl.allowedStageIds,
            modifiers: lvl.modifiers,
            isFinaleLevel: lvl.levelNumber === CAMPAIGN_LEVELS.length,
            ...(lvl.beats ? { beats: lvl.beats } : {}),
            ...(lvl.segmentLengthRangeM ? { segmentLengthRangeM: lvl.segmentLengthRangeM } : {}),
          };
          const { pools, layoutEngine, trailWindow } = createStandaloneWorld(
            seed,
            lvl.startStageId,
            mode,
            {
              forkMode: 'normal',
              progressiveDifficulty: false,
              campaignTree: campaignConfig,
            },
          );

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
            if (!seg.isGoalStage) {
              totalLengthM += seg.length;
            }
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
        expect(
          presPerKm,
          `[${mode}] L${levelNumber} pres/km=${presPerKm.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(8);
        expect(
          presPerKm,
          `[${mode}] L${levelNumber} pres/km=${presPerKm.toFixed(2)}`,
        ).toBeLessThanOrEqual(16);
        expect(
          meanDeluxePerLevel,
          `[${mode}] L${levelNumber} mean gift_deluxe/level=${meanDeluxePerLevel.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(0.5);
        expect(
          meanDeluxePerLevel,
          `[${mode}] L${levelNumber} mean gift_deluxe/level=${meanDeluxePerLevel.toFixed(2)}`,
        ).toBeLessThanOrEqual(5.0);
        expect(totalCommon).toBeGreaterThan(totalUncommon);
        expect(totalUncommon).toBeGreaterThan(totalClassic);
        expect(totalClassic).toBeGreaterThan(totalRare);
        expect(totalRare).toBeGreaterThan(totalDeluxe);
      }
    }
  }, 15_000);

  it('spans >= 3,600 m (L1), >= 5,500 m (L6), and >= 7,500 m (L12) course lengths', () => {
    const l1Era = runCampaignLevelEra(getCampaignLevelDef(1)!, { seeds: 2, pacing: 'all' });
    const l6Era = runCampaignLevelEra(getCampaignLevelDef(6)!, { seeds: 2, pacing: 'all' });
    const l12Era = runCampaignLevelEra(getCampaignLevelDef(12)!, { seeds: 2, pacing: 'all' });
    expect(l1Era.meanCourseLengthM).toBeGreaterThanOrEqual(3600);
    expect(l6Era.meanCourseLengthM).toBeGreaterThanOrEqual(5500);
    expect(l12Era.meanCourseLengthM).toBeGreaterThanOrEqual(7500);
  });

  it('completes L1 across BOTH Badger (25.5 m/s) and Jackalope (42.5 m/s) without impossible_clock', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    const ch1Badger = runPlaytestEpisode({
      personaId: 'expert',
      mode: 'campaign',
      levelNumber: 1,
      seed: 1001,
      skierId: SKIER_BADGER.id,
      pacing: 'all',
      physicsRuntime: runtime!,
    });
    const ch1Jackalope = runPlaytestEpisode({
      personaId: 'expert',
      mode: 'campaign',
      levelNumber: 1,
      seed: 1001,
      skierId: SKIER_JACKALOPE.id,
      pacing: 'all',
      physicsRuntime: runtime!,
    });

    for (const run of [ch1Badger, ch1Jackalope]) {
      expect(run.completed).toBe(true);
      expect(run.hasNonFinite).toBe(false);
      expect(run.clockMarginSec).toBeGreaterThan(0);
      expect(run.distanceM).toBeGreaterThanOrEqual(3600);
    }

    const flags = detectPlaytestFlags(
      [ch1Badger, ch1Jackalope],
      evaluateSkillSeparation([ch1Badger, ch1Jackalope]),
    );
    expect(flags.filter((f) => f.kind === 'impossible_clock')).toEqual([]);
  }, 15_000);

  it('completes L6 with Badger (25.5 m/s) without impossible_clock', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    const ch6Badger = runPlaytestEpisode({
      personaId: 'expert',
      mode: 'campaign',
      levelNumber: 6,
      seed: 1001,
      skierId: SKIER_BADGER.id,
      pacing: 'all',
      physicsRuntime: runtime!,
    });
    expect(ch6Badger.completed).toBe(true);
    expect(ch6Badger.hasNonFinite).toBe(false);
    expect(ch6Badger.clockMarginSec).toBeGreaterThan(0);
    expect(ch6Badger.distanceM).toBeGreaterThanOrEqual(5500);

    const flags = detectPlaytestFlags([ch6Badger], evaluateSkillSeparation([ch6Badger]));
    expect(flags.filter((f) => f.kind === 'impossible_clock')).toEqual([]);
  }, 15_000);

  it('completes L6 with Jackalope (42.5 m/s) without impossible_clock', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    const ch6Jackalope = runPlaytestEpisode({
      personaId: 'expert',
      mode: 'campaign',
      levelNumber: 6,
      seed: 1001,
      skierId: SKIER_JACKALOPE.id,
      pacing: 'all',
      physicsRuntime: runtime!,
    });
    expect(ch6Jackalope.completed).toBe(true);
    expect(ch6Jackalope.hasNonFinite).toBe(false);
    expect(ch6Jackalope.clockMarginSec).toBeGreaterThan(0);
    expect(ch6Jackalope.distanceM).toBeGreaterThanOrEqual(5500);

    const flags = detectPlaytestFlags([ch6Jackalope], evaluateSkillSeparation([ch6Jackalope]));
    expect(flags.filter((f) => f.kind === 'impossible_clock')).toEqual([]);
  }, 15_000);

  it('completes L12 with Badger (25.5 m/s) without impossible_clock', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    const ch12Badger = runPlaytestEpisode({
      personaId: 'expert',
      mode: 'campaign',
      levelNumber: 12,
      seed: 1001,
      skierId: SKIER_BADGER.id,
      pacing: 'all',
      physicsRuntime: runtime!,
    });

    expect(ch12Badger.completed).toBe(true);
    expect(ch12Badger.hasNonFinite).toBe(false);
    expect(ch12Badger.clockMarginSec).toBeGreaterThan(0);

    const flags = detectPlaytestFlags(
      [ch12Badger],
      evaluateSkillSeparation([ch12Badger]),
    );
    expect(flags.filter((f) => f.kind === 'impossible_clock')).toEqual([]);
  }, 15_000);

  it('completes L12 with Jackalope (42.5 m/s) without impossible_clock', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    const ch12Jackalope = runPlaytestEpisode({
      personaId: 'expert',
      mode: 'campaign',
      levelNumber: 12,
      seed: 1001,
      skierId: SKIER_JACKALOPE.id,
      pacing: 'all',
      physicsRuntime: runtime!,
    });

    expect(ch12Jackalope.completed).toBe(true);
    expect(ch12Jackalope.hasNonFinite).toBe(false);
    expect(ch12Jackalope.clockMarginSec).toBeGreaterThan(0);

    const flags = detectPlaytestFlags(
      [ch12Jackalope],
      evaluateSkillSeparation([ch12Jackalope]),
    );
    expect(flags.filter((f) => f.kind === 'impossible_clock')).toEqual([]);
  }, 15_000);

  it('preserves bitwise determinism and 0 B Jolt WASM leak across repeat campaign episodes', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    // Warm up Jolt pool once so high-water mark stabilizes before measuring repeat delta
    const warmup = new SkiSimulation({
      seed: 1001,
      gameMode: 'campaign',
      campaignLevel: 1,
      pacingMode: 'all',
      physicsRuntime: runtime!,
    });
    warmup.dispose();
    const freeBefore = runtime!.getFreeMemory();

    const freeBeforeRepeat = runtime!.getFreeMemory();
    const l1A = runPlaytestEpisode({
      personaId: 'expert',
      mode: 'campaign',
      levelNumber: 1,
      seed: 1001,
      skierId: SKIER_JACKALOPE.id,
      pacing: 'all',
      physicsRuntime: runtime!,
    });
    const freeAfterFirst = runtime!.getFreeMemory();
    const l1B = runPlaytestEpisode({
      personaId: 'expert',
      mode: 'campaign',
      levelNumber: 1,
      seed: 1001,
      skierId: SKIER_JACKALOPE.id,
      pacing: 'all',
      physicsRuntime: runtime!,
    });
    expect(l1A.completed).toBe(true);
    expect(l1B.completed).toBe(true);
    expect(l1B.score).toBe(l1A.score);
    expect(runtime!.getActiveWorldSlotCount()).toBe(0);
    expect(runtime!.getFreeMemory()).toBe(freeAfterFirst);
    expect(freeBeforeRepeat).toBeGreaterThan(0);
    expect(freeBefore).toBeGreaterThan(0);
  }, 15_000);
});
