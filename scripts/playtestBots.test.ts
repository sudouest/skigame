import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CAMPAIGN_LEVELS } from '../src/content/campaignLevels';
import { STAGE_ORDER } from '../src/content/stages';
import { FIXED_DT } from '../src/core/fixedLoop';
import { SeededRng } from '../src/core/rng';
import { resolveDefaultPhysicsRuntime } from '../src/sim/physics/joltRuntime';
import {
  CameraMotionTracker,
  ObservationDelayRingBuffer,
  PERSONA_ORDER,
  PERSONA_PROFILES,
  StallDetector,
  checkCameraLineOfSightOccluded,
  chooseForkSideForPolicy,
  computeCameraPitchRad,
  computePercentile,
  computeStageIntensityRank,
  createEmptyObservationSnapshot,
  detectPlaytestFlags,
  evaluateRiskVsSafeEv,
  evaluateSkillSeparation,
  runPlaytestEpisode,
  type PersonaId,
  type PlaytestRunMetrics,
  type PlaytestSuiteReport,
} from './lib/playtestPersonas';
import {
  PLAYTEST_USAGE_TEXT,
  formatPlaytestReport,
  parsePlaytestCliArgs,
  runPlaytestCli,
} from './playtestBots';

function makeSyntheticRun(overrides: Partial<PlaytestRunMetrics>): PlaytestRunMetrics {
  return {
    personaId: 'average',
    mode: 'campaign',
    seed: 1001,
    levelNumber: 1,
    levelName: 'Morning Meadow',
    skierId: 'skier_badger',
    completed: true,
    failureReason: 'none',
    hasNonFinite: false,
    wipeouts: 0,
    stumbles: 0,
    wipeoutsPerKm: 0,
    distanceM: 1200,
    elapsedSec: 50,
    clockMarginSec: 12,
    clockRemainingFrac: 0.25,
    minTimeRemainingSec: 10,
    peakSunsetProgress: 0.75,
    starsEarned: 2,
    score: 4000,
    maxScore: 8000,
    scoreRatio: 0.5,
    deliveredTotal: 25,
    avgSpeedMps: 20,
    p95SpeedMps: 26,
    airtimeFrac: 0.05,
    stallSec: 0,
    maxConsecutiveStallSec: 0,
    maxCamPitchJerkRadS2: 18,
    camOccludedTicks: 0,
    camOccludedTerrainTicks: 0,
    camOccludedStructureTicks: 0,
    forksTotal: 2,
    forksSafe: 1,
    forksIntense: 1,
    forksRelativeHard: 1,
    spursAvailable: 1,
    spursEntered: 0,
    highTierGiftsCollected: 1,
    slalomGatesPassed: 4,
    rampsHit: 1,
    presentsDroppedFromWipeouts: 0,
    riskySegments: {
      distanceM: 600,
      pickupPoints: 2400,
      wipeouts: 0,
      presentsDropped: 0,
      segmentsVisited: 1,
    },
    safeSegments: {
      distanceM: 600,
      pickupPoints: 1600,
      wipeouts: 0,
      presentsDropped: 0,
      segmentsVisited: 1,
    },
    ...overrides,
  };
}

describe('ObservationDelayRingBuffer', () => {
  it('computes exact delay ticks for all four skill-tiered personas', () => {
    expect(new ObservationDelayRingBuffer(PERSONA_PROFILES.novice.observationDelayMs).delayTicks).toBe(19);
    expect(new ObservationDelayRingBuffer(PERSONA_PROFILES.average.observationDelayMs).delayTicks).toBe(9);
    expect(new ObservationDelayRingBuffer(PERSONA_PROFILES.expert.observationDelayMs).delayTicks).toBe(4);
    expect(new ObservationDelayRingBuffer(PERSONA_PROFILES.greedy.observationDelayMs).delayTicks).toBe(6);
    expect(new ObservationDelayRingBuffer(0).delayTicks).toBe(0);
  });

  it('returns oldest snapshot during warmup and exact (t - delayTicks) once filled', () => {
    const ring = new ObservationDelayRingBuffer(50, FIXED_DT); // 3 ticks at 60 Hz
    expect(ring.delayTicks).toBe(3);
    const snap = createEmptyObservationSnapshot();

    const observedTicks: number[] = [];
    for (let t = 0; t < 10; t++) {
      snap.tick = t;
      snap.x = t * 0.5;
      snap.posX = t * 2;
      snap.posY = -t;
      snap.posZ = -t * 10;
      const delayed = ring.push(snap);
      observedTicks.push(delayed.tick);
    }

    expect(observedTicks).toEqual([0, 0, 0, 0, 1, 2, 3, 4, 5, 6]);
    expect(ring.peekDelayed().x).toBeCloseTo(3.0, 6);
  });

  it('shifts buffered world coordinates coherently across WORLD_REBASED and resets cleanly', () => {
    const ring = new ObservationDelayRingBuffer(50, FIXED_DT); // 3 ticks
    const snap = createEmptyObservationSnapshot();
    for (let t = 0; t < 4; t++) {
      snap.tick = t;
      snap.posX = 100 + t;
      snap.posY = 50 - t;
      snap.posZ = -200 - t * 5;
      ring.push(snap);
    }

    ring.shiftOrigin(128, -32, -128);
    const delayed = ring.peekDelayed();
    expect(delayed.tick).toBe(0);
    expect(delayed.posX).toBeCloseTo(100 - 128, 6);
    expect(delayed.posY).toBeCloseTo(50 - -32, 6);
    expect(delayed.posZ).toBeCloseTo(-200 - -128, 6);

    ring.reset();
    expect(ring.size).toBe(0);
  });
});

describe('Synthetic stall, camera jerk, and camera line-of-sight occlusion detectors', () => {
  it('detects skiing stalls (< 1.5 m/s) while excluding goal stage, airlift, push-off, and wipeouts', () => {
    const stall = new StallDetector(1.5);

    // Excluded states should contribute zero stall time
    for (let i = 0; i < 60; i++) {
      stall.sample({ speedMps: 0.2, inGoalStage: true, airliftActive: false, dt: FIXED_DT });
      stall.sample({ speedMps: 0.0, inGoalStage: false, airliftActive: true, dt: FIXED_DT });
      stall.sample({
        speedMps: 0.0,
        inGoalStage: false,
        airliftActive: false,
        awaitingPushOff: true,
        dt: FIXED_DT,
      });
      stall.sample({
        speedMps: 0.4,
        inGoalStage: false,
        airliftActive: false,
        wipeoutActive: true,
        dt: FIXED_DT,
      });
    }
    expect(stall.getSummary()).toEqual({
      stallSec: 0,
      maxConsecutiveStallSec: 0,
      stallEpisodes: 0,
    });

    // Episode 1: 30 ticks (0.5 s) stuck at 0.8 m/s
    for (let i = 0; i < 30; i++) {
      expect(
        stall.sample({ speedMps: 0.8, inGoalStage: false, airliftActive: false, dt: FIXED_DT }),
      ).toBe(true);
    }
    // Moving freely resets consecutive streak
    expect(
      stall.sample({ speedMps: 12.0, inGoalStage: false, airliftActive: false, dt: FIXED_DT }),
    ).toBe(false);
    // Episode 2: 90 ticks (1.5 s) stuck at 1.1 m/s
    for (let i = 0; i < 90; i++) {
      stall.sample({ speedMps: 1.1, inGoalStage: false, airliftActive: false, dt: FIXED_DT });
    }

    const summary = stall.getSummary();
    expect(summary.stallEpisodes).toBe(2);
    expect(summary.stallSec).toBeCloseTo(2.0, 5);
    expect(summary.maxConsecutiveStallSec).toBeCloseTo(1.5, 5);
  });

  it('measures translation-invariant camera pitch jerk and honors continuity breaks', () => {
    const basePose = { posX: 0, posY: 6, posZ: 10, lookAtX: 0, lookAtY: 2, lookAtZ: -10 };
    const rebasedPose = {
      posX: basePose.posX - 128,
      posY: basePose.posY + 64,
      posZ: basePose.posZ + 256,
      lookAtX: basePose.lookAtX - 128,
      lookAtY: basePose.lookAtY + 64,
      lookAtZ: basePose.lookAtZ + 256,
    };
    expect(computeCameraPitchRad(basePose)).toBeCloseTo(computeCameraPitchRad(rebasedPose), 10);

    const tracker = new CameraMotionTracker();
    const dt = 0.1;
    // Constant pitch angular velocity (0.1 rad/s) => zero acceleration/jerk
    for (let i = 0; i < 6; i++) {
      const pitch = -0.2 + i * 0.01;
      tracker.sample(
        {
          posX: 0,
          posY: 0,
          posZ: 0,
          lookAtX: 0,
          lookAtY: Math.sin(pitch) * 10,
          lookAtZ: -Math.cos(pitch) * 10,
        },
        dt,
        true,
      );
    }
    expect(tracker.getSnapshot().maxCamPitchJerkRadS2).toBeCloseTo(0, 6);

    // Continuity break (e.g. airlift/reset) prevents an artificial spike on teleport
    tracker.sample(basePose, dt, false);
    const afterTeleportPitch = -0.6;
    tracker.sample(
      {
        posX: 0,
        posY: 0,
        posZ: 0,
        lookAtX: 0,
        lookAtY: Math.sin(afterTeleportPitch) * 10,
        lookAtZ: -Math.cos(afterTeleportPitch) * 10,
      },
      dt,
      true,
    );
    expect(tracker.getSnapshot().maxCamPitchJerkRadS2).toBeCloseTo(0, 6);

    // Inject a sharp pitch acceleration step: +0.0 rad over dt then +0.2 rad over dt => 20 rad/s^2
    tracker.reset();
    const stepPitches = [0, 0, 0.2];
    for (const p of stepPitches) {
      tracker.sample(
        {
          posX: 0,
          posY: 0,
          posZ: 0,
          lookAtX: 0,
          lookAtY: Math.sin(p) * 10,
          lookAtZ: -Math.cos(p) * 10,
        },
        dt,
        true,
      );
    }
    expect(tracker.getSnapshot().maxCamPitchJerkRadS2).toBeCloseTo(20.0, 4);
  });

  it('detects terrain crest occlusion and solid rotated structure OBB occlusion along camera sightline', () => {
    const emptyStructures = {
      count: 0,
      defIds: [],
      posX: [],
      posY: [],
      posZ: [],
      yawRad: [],
      halfWidth: [],
      halfDepth: [],
      height: [],
      skirtDepth: [],
      boundingRadius: [],
    };

    // Clear sightline over flat terrain
    const clearRes = checkCameraLineOfSightOccluded({
      camX: 0,
      camY: 5,
      camZ: 10,
      targetX: 0,
      targetY: 2,
      targetZ: 0,
      structures: emptyStructures,
      evaluateTerrainHeight: () => 0,
    });
    expect(clearRes).toEqual({ occluded: false, reason: 'none' });

    // Terrain hump peaking at z = 5 blocks sightline (line height at z=5 is 3.5 m, crest is 4.5 m)
    const terrainRes = checkCameraLineOfSightOccluded({
      camX: 0,
      camY: 5,
      camZ: 10,
      targetX: 0,
      targetY: 2,
      targetZ: 0,
      structures: emptyStructures,
      evaluateTerrainHeight: (_wx, wz) => (Math.abs(wz - 5) < 2 ? 4.5 : 0),
    });
    expect(terrainRes).toEqual({ occluded: true, reason: 'terrain' });

    // Solid cabin OBB sitting between camera (0, 4, 10) and skier (0, 2, 0)
    const cabinPool = {
      count: 1,
      defIds: ['goal_cabin_test'],
      posX: [0],
      posY: [0],
      posZ: [5],
      yawRad: [Math.PI / 4],
      halfWidth: [2.0],
      halfDepth: [1.5],
      height: [6.0],
      skirtDepth: [1.0],
      boundingRadius: [3.0],
    };
    const structHit = checkCameraLineOfSightOccluded({
      camX: 0,
      camY: 4,
      camZ: 10,
      targetX: 0,
      targetY: 2,
      targetZ: 0,
      structures: cabinPool,
      evaluateTerrainHeight: () => 0,
    });
    expect(structHit).toEqual({
      occluded: true,
      reason: 'structure',
      structureDefId: 'goal_cabin_test',
    });

    // Ray passing cleanly beside the cabin should not report occlusion
    const structMiss = checkCameraLineOfSightOccluded({
      camX: 6,
      camY: 4,
      camZ: 10,
      targetX: 6,
      targetY: 2,
      targetZ: 0,
      structures: cabinPool,
      evaluateTerrainHeight: () => 0,
    });
    expect(structMiss).toEqual({ occluded: false, reason: 'none' });

    // Cabin behind camera (z = 18) should not occlude forward sightline
    const behindPool = { ...cabinPool, posZ: [18] };
    expect(
      checkCameraLineOfSightOccluded({
        camX: 0,
        camY: 4,
        camZ: 10,
        targetX: 0,
        targetY: 2,
        targetZ: 0,
        structures: behindPool,
        evaluateTerrainHeight: () => 0,
      }).occluded,
    ).toBe(false);
  });
});

describe('Monotonic skill separation, Risk-vs-Safe EV, dynamic stage ranking, and diagnostic flags', () => {
  it('passes when completion(expert) >= average >= novice and wipeoutsPerKm(novice) >= expert', () => {
    const runs: PlaytestRunMetrics[] = [
      makeSyntheticRun({ personaId: 'novice', levelNumber: 1, completed: false, failureReason: 'timeout', wipeouts: 3, wipeoutsPerKm: 2.5, score: 1200 }),
      makeSyntheticRun({ personaId: 'average', levelNumber: 1, completed: true, wipeouts: 1, wipeoutsPerKm: 0.8, score: 4500 }),
      makeSyntheticRun({ personaId: 'expert', levelNumber: 1, completed: true, wipeouts: 0, wipeoutsPerKm: 0.0, score: 6200 }),
      makeSyntheticRun({ personaId: 'greedy', levelNumber: 1, completed: true, wipeouts: 2, wipeoutsPerKm: 1.5, score: 6800, highTierGiftsCollected: 5, spursEntered: 1 }),
    ];

    const sep = evaluateSkillSeparation(runs);
    expect(sep.passed).toBe(true);
    expect(sep.anomalies).toEqual([]);
    expect(sep.levelAnomalies).toEqual([]);

    const ev = evaluateRiskVsSafeEv(runs);
    expect(ev.pointsPer100mDelta).toBeGreaterThan(0);
    expect(ev.greedyVsAverageScoreDelta).toBe(2300);
    expect(ev.greedyVsExpertScoreDelta).toBe(600);
  });

  it('reports clear anomalies when completion or wipeoutsPerKm violate monotonicity', () => {
    // Inverted completion (expert < average) AND inverted wipeouts (novice < expert)
    const badRuns: PlaytestRunMetrics[] = [
      makeSyntheticRun({ personaId: 'novice', levelNumber: 4, completed: true, wipeoutsPerKm: 0.2 }),
      makeSyntheticRun({ personaId: 'average', levelNumber: 4, completed: true, wipeoutsPerKm: 0.5 }),
      makeSyntheticRun({ personaId: 'expert', levelNumber: 4, completed: false, failureReason: 'timeout', wipeoutsPerKm: 1.8 }),
    ];
    const sep = evaluateSkillSeparation(badRuns);
    expect(sep.passed).toBe(false);
    expect(sep.anomalies.some((a) => a.metric === 'completion')).toBe(true);
    expect(sep.anomalies.some((a) => a.metric === 'wipeoutsPerKm')).toBe(true);

    // Direct novice vs expert subset (without average) also catches completion inversion
    const pairBad: PlaytestRunMetrics[] = [
      makeSyntheticRun({ personaId: 'novice', levelNumber: 1, completed: true, wipeoutsPerKm: 1.0 }),
      makeSyntheticRun({ personaId: 'expert', levelNumber: 1, completed: false, failureReason: 'timeout', wipeoutsPerKm: 0.5 }),
    ];
    const pairSep = evaluateSkillSeparation(pairBad);
    expect(pairSep.passed).toBe(false);
    expect(pairSep.anomalies[0]?.metric).toBe('completion');
  });

  it('flags impossible/tight clocks, stall traps, camera jerk/occlusion spikes, and non-finite states', () => {
    const problematic: PlaytestRunMetrics[] = [
      makeSyntheticRun({
        personaId: 'expert',
        levelNumber: 9,
        completed: false,
        failureReason: 'timeout',
        clockMarginSec: 0,
        maxConsecutiveStallSec: 2.5,
        stallSec: 3.5,
        maxCamPitchJerkRadS2: 180,
        camOccludedTicks: 22,
        hasNonFinite: true,
      }),
      makeSyntheticRun({
        personaId: 'expert',
        levelNumber: 4,
        completed: true,
        clockMarginSec: 2.1,
      }),
    ];
    const sep = evaluateSkillSeparation(problematic);
    const flags = detectPlaytestFlags(problematic, sep);
    const kinds = new Set(flags.map((f) => f.kind));
    expect(kinds.has('impossible_clock')).toBe(true);
    expect(kinds.has('tight_clock')).toBe(true);
    expect(kinds.has('stall_trap')).toBe(true);
    expect(kinds.has('camera_jerk')).toBe(true);
    expect(kinds.has('camera_occlusion')).toBe(true);
    expect(kinds.has('non_finite')).toBe(true);
  });

  it('avoids false tight_clock on all-crevasse failures and catches partial-timeout seeds', () => {
    // 1. All-crevasse failure (0 timeouts) must NOT emit tight_clock or impossible_clock
    const crevasseOnly: PlaytestRunMetrics[] = [
      makeSyntheticRun({
        personaId: 'expert',
        levelNumber: 8,
        seed: 1001,
        completed: false,
        failureReason: 'crevasse',
        clockMarginSec: 24.0,
      }),
      makeSyntheticRun({
        personaId: 'average',
        levelNumber: 8,
        seed: 1001,
        completed: false,
        failureReason: 'crevasse',
        clockMarginSec: 19.0,
      }),
    ];
    const crevasseFlags = detectPlaytestFlags(crevasseOnly, evaluateSkillSeparation(crevasseOnly));
    expect(
      crevasseFlags.filter((f) => f.kind === 'tight_clock' || f.kind === 'impossible_clock'),
    ).toEqual([]);

    // 2. Partial timeouts (even when completed seed has generous margin >= 5s) MUST emit tight_clock
    const partialTimeouts: PlaytestRunMetrics[] = [
      makeSyntheticRun({
        personaId: 'expert',
        levelNumber: 11,
        seed: 1001,
        completed: false,
        failureReason: 'timeout',
        clockMarginSec: 0,
      }),
      makeSyntheticRun({
        personaId: 'expert',
        levelNumber: 11,
        seed: 1102,
        completed: false,
        failureReason: 'timeout',
        clockMarginSec: 0,
      }),
      makeSyntheticRun({
        personaId: 'expert',
        levelNumber: 11,
        seed: 1203,
        completed: true,
        failureReason: 'none',
        clockMarginSec: 14.0,
      }),
      makeSyntheticRun({
        personaId: 'average',
        levelNumber: 11,
        seed: 1001,
        completed: false,
        failureReason: 'timeout',
        clockMarginSec: 0,
      }),
      makeSyntheticRun({
        personaId: 'average',
        levelNumber: 11,
        seed: 1102,
        completed: true,
        failureReason: 'none',
        clockMarginSec: 9.5,
      }),
    ];
    const partialFlags = detectPlaytestFlags(
      partialTimeouts,
      evaluateSkillSeparation(partialTimeouts),
    );
    const expertTight = partialFlags.find(
      (f) => f.kind === 'tight_clock' && f.personaId === 'expert' && f.levelNumber === 11,
    );
    const avgTight = partialFlags.find(
      (f) => f.kind === 'tight_clock' && f.personaId === 'average' && f.levelNumber === 11,
    );
    expect(expertTight).toBeDefined();
    expect(expertTight?.message).toContain('2/3 timeouts');
    expect(avgTight).toBeDefined();
    expect(avgTight?.message).toContain('1/2 timeouts');
  });

  it('emits loose_clock on non-opener chapters and makes average tight_clock role-aware on capstones', () => {
    const runs: PlaytestRunMetrics[] = [
      // L1 opener with high remaining clock should NOT emit loose_clock
      makeSyntheticRun({
        personaId: 'expert',
        levelNumber: 1,
        clockRemainingFrac: 0.92,
        clockMarginSec: 90,
      }),
      // L2 midpoint with high remaining clock SHOULD emit loose_clock
      makeSyntheticRun({
        personaId: 'expert',
        levelNumber: 2,
        clockRemainingFrac: 0.92,
        clockMarginSec: 90,
      }),
      // L3 capstone where average times out should NOT emit average tight_clock
      makeSyntheticRun({
        personaId: 'average',
        levelNumber: 3,
        completed: false,
        failureReason: 'timeout',
        clockMarginSec: 0,
        clockRemainingFrac: 0,
        starsEarned: 0,
      }),
      // L3 capstone where expert completes with twilight margin should NOT flag tight_clock or loose_clock
      makeSyntheticRun({
        personaId: 'expert',
        levelNumber: 3,
        completed: true,
        failureReason: 'none',
        clockMarginSec: 10,
        clockRemainingFrac: 0.14,
        starsEarned: 2,
      }),
    ];
    const flags = detectPlaytestFlags(runs, evaluateSkillSeparation(runs));
    expect(flags.find((f) => f.kind === 'loose_clock' && f.levelNumber === 1)).toBeUndefined();
    expect(
      flags.find((f) => f.kind === 'loose_clock' && f.levelNumber === 2 && f.personaId === 'expert'),
    ).toBeDefined();
    expect(
      flags.find((f) => f.kind === 'tight_clock' && f.levelNumber === 3 && f.personaId === 'average'),
    ).toBeUndefined();
    expect(
      flags.find((f) => f.kind === 'tight_clock' && f.levelNumber === 3 && f.personaId === 'expert'),
    ).toBeUndefined();
    expect(
      flags.find((f) => f.kind === 'loose_clock' && f.levelNumber === 3 && f.personaId === 'expert'),
    ).toBeUndefined();
  });

  it('ranks stages dynamically from STAGE_ORDER and routes fork policies accurately', () => {
    const firstStage = STAGE_ORDER[0]!;
    const lastStage = STAGE_ORDER[STAGE_ORDER.length - 1]!;
    expect(computeStageIntensityRank(lastStage)).toBeGreaterThan(
      computeStageIntensityRank(firstStage),
    );

    const rng = new SeededRng(42);
    expect(chooseForkSideForPolicy('safe', firstStage, lastStage, 0, rng)).toBe('left');
    expect(chooseForkSideForPolicy('intense', firstStage, lastStage, 0, rng)).toBe('right');
    expect(chooseForkSideForPolicy('alternate', firstStage, lastStage, 0, rng)).toBe('left');
    expect(chooseForkSideForPolicy('alternate', firstStage, lastStage, 1, rng)).toBe('right');
    expect(computePercentile([10, 20, 30, 40, 50], 0.95)).toBeCloseTo(48, 6);
  });
});

describe('scripts/playtestBots CLI parsing and report formatting', () => {
  it('parses all supported flags, defaults, CSV deduplication, and all PersonaIds', () => {
    const defaults = parsePlaytestCliArgs([]);
    expect(defaults).toEqual({
      help: false,
      mode: 'campaign',
      allLevels: true,
      levels: [],
      seeds: 3,
      allPersonas: true,
      personas: [...PERSONA_ORDER],
      endlessKm: 3,
      jsonPath: undefined,
    });

    const custom = parsePlaytestCliArgs([
      '--mode',
      'both',
      '--levels',
      '1,4,4,7',
      '--seeds=2',
      '--personas',
      PERSONA_ORDER.join(','),
      '--endless-km=2.5',
      '--json',
      '.captures/out.json',
    ]);
    expect(custom.mode).toBe('both');
    expect(custom.allLevels).toBe(false);
    expect(custom.levels).toEqual([1, 4, 7]);
    expect(custom.seeds).toBe(2);
    expect(custom.personas).toEqual([...PERSONA_ORDER]);
    expect(custom.endlessKm).toBe(2.5);
    expect(custom.jsonPath).toBe('.captures/out.json');
  });

  it('rejects unknown flags, invalid modes/personas/numbers, missing values, and --', () => {
    expect(() => parsePlaytestCliArgs(['--unknown'])).toThrow(/Unknown CLI option/);
    expect(() => parsePlaytestCliArgs(['--'])).toThrow(/Unknown CLI option/);
    expect(() => parsePlaytestCliArgs(['--mode', 'arcade'])).toThrow(/Invalid --mode/);
    expect(() => parsePlaytestCliArgs(['--personas', 'pro'])).toThrow(/Unknown persona/);
    expect(() => parsePlaytestCliArgs(['--seeds', '0'])).toThrow(/Invalid --seeds/);
    expect(() => parsePlaytestCliArgs(['--seeds', '-2'])).toThrow(/Invalid --seeds/);
    expect(() => parsePlaytestCliArgs(['--endless-km', '0'])).toThrow(/Invalid --endless-km/);
    expect(() => parsePlaytestCliArgs(['--levels', '0'])).toThrow(/Invalid --levels/);
    expect(() => parsePlaytestCliArgs(['--levels', '1,,4'])).toThrow(/Invalid --levels/);
    expect(() => parsePlaytestCliArgs(['--json'])).toThrow(/Missing value/);
    expect(() => parsePlaytestCliArgs(['--json=   '])).toThrow(/Missing value/);
    expect(() => parsePlaytestCliArgs(['--help=true'])).toThrow(/does not take an argument/);
  });

  it('handles --help, formats full reports, and writes --json output', async () => {
    const helpLogs: string[] = [];
    const helpRes = await runPlaytestCli(['--help'], { log: (m) => helpLogs.push(m) });
    expect(helpRes).toBeNull();
    expect(helpLogs.join('\n')).toBe(PLAYTEST_USAGE_TEXT);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skigame-playtest-'));
    const jsonOut = path.join(tmpDir, 'nested', 'report.json');
    try {
      const mockRun = makeSyntheticRun({ personaId: 'expert', levelNumber: 1 });
      const sep = evaluateSkillSeparation([mockRun]);
      const ev = evaluateRiskVsSafeEv([mockRun]);
      const mockReport: PlaytestSuiteReport = {
        config: {
          mode: 'campaign',
          levels: [1],
          seeds: [1001],
          personas: ['expert'],
          endlessKm: 3,
          stageOrder: [...STAGE_ORDER],
        },
        runs: [mockRun],
        chapterSummary: [
          {
            levelNumber: 1,
            levelName: CAMPAIGN_LEVELS[0]!.name,
            ...sep.personaStats.expert!,
          },
        ],
        endlessSummary: [],
        skillSeparation: sep,
        riskVsSafeEv: ev,
        flags: [],
        joltMemoryDeltaBytes: 0,
        joltActiveWorldSlotsAfter: 0,
        wallTimeMs: 420,
      };

      const logs: string[] = [];
      const res = await runPlaytestCli(['--levels', '1', '--seeds', '1', '--json', jsonOut], {
        log: (m) => logs.push(m),
        execute: async () => mockReport,
      });
      expect(res).toBe(mockReport);
      const rendered = formatPlaytestReport(mockReport);
      expect(logs.join('\n')).toBe(rendered);
      expect(rendered).toContain('Campaign Chapter x Persona');
      expect(rendered).toContain('Risk-vs-Safe Fork & Spur EV');
      expect(rendered).toContain('Skill Separation: PASS');
      expect(rendered).toContain('0 B delta');

      const parsedJson = JSON.parse(fs.readFileSync(jsonOut, 'utf8')) as PlaytestSuiteReport;
      expect(parsedJson.runs.length).toBe(1);
      expect(parsedJson.joltMemoryDeltaBytes).toBe(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Real Jolt headless campaign smoke run (L1 novice vs expert, fast CI verification)', () => {
  it('produces zero NaNs, exact 0 B Jolt WASM leak after warmup, deterministic telemetry, and monotonic skill separation', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();
    expect(runtime!.getActiveWorldSlotCount()).toBe(0);

    // Run full 3-4 min L1 for novice vs expert (fast ~4 s total in CI while CLI tests full multi-chapter suites)
    const smokeTargets: ReadonlyArray<{ readonly levelNumber: number; readonly personaId: PersonaId }> = [
      { levelNumber: 1, personaId: 'novice' },
      { levelNumber: 1, personaId: 'expert' },
    ];

    const runs: PlaytestRunMetrics[] = [];
    for (const target of smokeTargets) {
      const run = runPlaytestEpisode({
        personaId: target.personaId,
        mode: 'campaign',
        seed: 1001,
        levelNumber: target.levelNumber,
        physicsRuntime: runtime!,
      });
      runs.push(run);
      // Every episode must cleanly release its Jolt world slot in finally
      expect(runtime!.getActiveWorldSlotCount()).toBe(0);
    }

    // Verify zero NaNs and realistic bounded telemetry on every run
    for (const r of runs) {
      expect(r.hasNonFinite).toBe(false);
      expect(Number.isFinite(r.distanceM)).toBe(true);
      expect(Number.isFinite(r.elapsedSec)).toBe(true);
      expect(Number.isFinite(r.avgSpeedMps)).toBe(true);
      expect(Number.isFinite(r.p95SpeedMps)).toBe(true);
      expect(Number.isFinite(r.scoreRatio)).toBe(true);
      expect(Number.isFinite(r.maxCamPitchJerkRadS2)).toBe(true);
      expect(r.distanceM).toBeGreaterThan(800);
      expect(r.avgSpeedMps).toBeGreaterThan(10);
      expect(r.p95SpeedMps).toBeGreaterThanOrEqual(r.avgSpeedMps);
      expect(r.airtimeFrac).toBeGreaterThanOrEqual(0);
      expect(r.airtimeFrac).toBeLessThanOrEqual(1);
      expect(r.stallSec).toBeLessThan(2.0);
    }

    const [l1Novice, l1Expert] = runs as [PlaytestRunMetrics, PlaytestRunMetrics];

    // Expert completes full 3-4 min L1 with positive clock margin and realistic scoring
    expect(l1Expert.completed).toBe(true);
    expect(l1Expert.distanceM).toBeGreaterThanOrEqual(3600);
    expect(l1Expert.clockMarginSec).toBeGreaterThan(5);
    expect(l1Expert.score).toBeGreaterThan(0);
    expect(l1Expert.scoreRatio).toBeGreaterThan(0);
    expect(l1Expert.deliveredTotal).toBeGreaterThan(0);

    // Novice skis realistically on L1 without stalling; skill separation holds monotonically
    expect(l1Novice.distanceM).toBeGreaterThan(800);
    const separation = evaluateSkillSeparation(runs);
    expect(separation.passed).toBe(true);
    expect(separation.anomalies).toEqual([]);

    // Exact 0 B Jolt WASM leak + bitwise determinism verification on fast repeat slice after pool warmup
    const freeBeforeRepeat = runtime!.getFreeMemory();
    const detA = runPlaytestEpisode({
      personaId: 'expert',
      mode: 'campaign',
      seed: 1001,
      levelNumber: 1,
      maxTicks: 2400,
      physicsRuntime: runtime!,
    });
    const freeBetween = runtime!.getFreeMemory();
    const detB = runPlaytestEpisode({
      personaId: 'expert',
      mode: 'campaign',
      seed: 1001,
      levelNumber: 1,
      maxTicks: 2400,
      physicsRuntime: runtime!,
    });
    const freeAfterRepeat = runtime!.getFreeMemory();

    expect(runtime!.getActiveWorldSlotCount()).toBe(0);
    expect(freeBeforeRepeat - freeBetween).toBe(0);
    expect(freeBetween - freeAfterRepeat).toBe(0);
    expect(detB.score).toBe(detA.score);
    expect(detB.distanceM).toBe(detA.distanceM);
    expect(detB.wipeouts).toBe(detA.wipeouts);
    expect(detB.clockMarginSec).toBe(detA.clockMarginSec);
  }, 30_000);
});
