import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CAMPAIGN_LEVELS } from '../src/content/campaignLevels';
import { SKIER_FOX, SKIER_JACKALOPE } from '../src/content/characters';
import { STAGE_ORDER } from '../src/content/stages';
import { createSpineFrameOut } from '../src/sim/contracts';
import { EntityPools } from '../src/sim/entityPools';
import { LayoutEngine } from '../src/sim/layoutEngine';
import { MountainField } from '../src/sim/mountainField';
import { TrailWindow } from '../src/sim/trailWindow';
import {
  AASHTO_CAMERA_EYE_HEIGHT_M,
  AASHTO_CAMERA_UPSTREAM_M,
  AASHTO_MIN_VISIBLE_LEAD_SEC,
  computeGiniCoefficient,
  computeNormalizedSensitivity,
  computeQuantile,
  DANESH_KNOBS,
  detectCorridorPinchesFromInput,
  evaluateSightlinesFromProfile,
  getAvailableStageIds,
  runCampaignEra,
  runDaneshSmoothness,
  runEraReport,
  validateSegmentSightlines,
  type CorridorBlocker,
  type CorridorPresent,
  type SightlineEvaluatorInput,
} from './lib/eraMetrics.ts';
import {
  evaluateStrictViolations,
  formatEraReport,
  parseEraCliArgs,
  runEraCli,
  type EraMetricsModule,
} from './eraReport.ts';

describe('scripts/lib/eraMetrics pure statistical helpers', () => {
  it('computes exact quantiles and Gini clustering coefficients', () => {
    expect(computeQuantile([], 0.5)).toBeNull();
    expect(computeQuantile([42], 0.05)).toBe(42);
    expect(computeQuantile([10, 20, 30, 40, 50], 0.5)).toBe(30);
    expect(computeQuantile([10, 20, 30, 40, 50], 0)).toBe(10);
    expect(computeQuantile([10, 20, 30, 40, 50], 1)).toBe(50);

    // Uniform spacing -> Gini = 0
    expect(computeGiniCoefficient([15, 15, 15, 15, 15])).toBeCloseTo(0, 8);
    expect(computeGiniCoefficient([])).toBe(0);
    expect(computeGiniCoefficient([12])).toBe(0);

    // Extreme clustering + barren dead zone -> high Gini
    expect(computeGiniCoefficient([0, 0, 0, 100])).toBeCloseTo(0.75, 6);
    expect(computeGiniCoefficient([1, 1, 1, 1, 1, 200])).toBeGreaterThan(0.75);
  });

  it('computes normalized Danesh arc-elasticity cleanly', () => {
    // 10% param perturbation (+/-0.10 => relDelta = 0.20) producing proportional +/-10% metric swing => S = 1.0
    const linear = computeNormalizedSensitivity(20, 18, 22, 0.2);
    expect(linear.delta).toBeCloseTo(4, 6);
    expect(linear.normalizedSensitivity).toBeCloseTo(1.0, 6);

    // Zero delta stays 0 even when baseline is 0
    const zero = computeNormalizedSensitivity(0, 0, 0, 0.2);
    expect(zero.normalizedSensitivity).toBe(0);
  });
});

describe('AASHTO Blind-Crest Sightline Validator (synthetic crest vs clear slope)', () => {
  function buildSyntheticSlopeInput(opts: {
    readonly terrainHeightAtS: (s: number) => number;
    readonly targetS: number;
    readonly targetOffsetY: number;
    readonly cruiseSpeedMps: number;
    readonly fogMaxDistM: number;
  }): SightlineEvaluatorInput {
    const { terrainHeightAtS, targetS, targetOffsetY, cruiseSpeedMps, fogMaxDistM } = opts;
    return {
      lengthM: 220,
      fogMaxDistM,
      targets: [
        {
          id: 'synthetic_boulder',
          kind: 'lethal_hazard',
          s: targetS,
          x: 0,
          worldX: 0,
          worldY: terrainHeightAtS(targetS) + targetOffsetY,
          worldZ: -targetS,
        },
      ],
      sampleCameraAtSkierS: (skierS) => {
        const camS = skierS - AASHTO_CAMERA_UPSTREAM_M;
        return {
          s: skierS,
          camX: 0,
          camY: terrainHeightAtS(camS) + AASHTO_CAMERA_EYE_HEIGHT_M,
          camZ: -camS,
          speedMps: cruiseSpeedMps,
          cumTimeSec: skierS / cruiseSpeedMps,
        };
      },
      // Straight -Z synthetic track: s === -wz
      evaluateTerrainHeight: (_wx, wz) => terrainHeightAtS(-wz),
      rayStepM: 1.5,
    };
  }

  it('flags a steep blind convex crest hiding a lethal boulder immediately behind the brow', () => {
    // Flat approach until s = 100 m, then abrupt steep drop (-0.75 slope) hiding a boulder at s = 114 m
    const blindTerrain = (s: number): number => {
      if (s <= 100) return 0;
      return -(s - 100) * 0.85;
    };

    const result = evaluateSightlinesFromProfile(
      buildSyntheticSlopeInput({
        terrainHeightAtS: blindTerrain,
        targetS: 114,
        targetOffsetY: 1.4,
        cruiseSpeedMps: 30,
        fogMaxDistM: 210,
      }),
    );

    expect(result.targetCount).toBe(1);
    expect(result.violations.length).toBe(1);
    expect(result.violationsByKind.lethal_hazard).toBe(1);
    expect(result.minVisibleLeadSec).not.toBeNull();
    expect(result.minVisibleLeadSec!).toBeLessThan(AASHTO_MIN_VISIBLE_LEAD_SEC);
    expect(result.violations[0]!.fogLimited).toBe(false);
  });

  it('passes a smooth uniform slope with generous visible lead time', () => {
    const clearSlope = (s: number): number => -s * 0.25;

    const result = evaluateSightlinesFromProfile(
      buildSyntheticSlopeInput({
        terrainHeightAtS: clearSlope,
        targetS: 114,
        targetOffsetY: 1.4,
        cruiseSpeedMps: 30,
        fogMaxDistM: 210,
      }),
    );

    expect(result.targetCount).toBe(1);
    expect(result.violations.length).toBe(0);
    expect(result.minVisibleLeadSec).not.toBeNull();
    expect(result.minVisibleLeadSec!).toBeGreaterThan(2.5);
  });

  it('respects the stage fog/blizzard clamp when speed is high', () => {
    const clearSlope = (s: number): number => -s * 0.25;
    // Fog floor is 65m; at 85 m/s synthetic speed, 55m ahead of skier yields ~0.65s < 0.85s
    const fogClamped = evaluateSightlinesFromProfile(
      buildSyntheticSlopeInput({
        terrainHeightAtS: clearSlope,
        targetS: 120,
        targetOffsetY: 1.4,
        cruiseSpeedMps: 85,
        fogMaxDistM: 65,
      }),
    );

    expect(fogClamped.violations.length).toBe(1);
    expect(fogClamped.violations[0]!.fogLimited).toBe(true);
    expect(fogClamped.minVisibleLeadSec!).toBeLessThan(AASHTO_MIN_VISIBLE_LEAD_SEC);
  });

  it('maintains smooth camera sightline continuity across a 2-way fork seam when parent safeX ends on the opposite branch', () => {
    const pools = new EntityPools();
    const layoutEngine = new LayoutEngine(707);
    let mf: MountainField | undefined;
    let ready = false;
    const tw = new TrailWindow(
      707,
      STAGE_ORDER[1] ?? STAGE_ORDER[0]!,
      (seg) => {
        if (ready) layoutEngine.bakeSegment(seg, pools, mf);
      },
      undefined,
      false,
    );
    mf = new MountainField(tw);
    ready = true;
    pools.clear();
    layoutEngine.reset(707);
    tw.reset(707, STAGE_ORDER[1] ?? STAGE_ORDER[0]!, {
      forkMode: 'normal',
      progressiveDifficulty: false,
    });

    const parent = tw.curr;
    expect(parent.fork.hasFork).toBe(true);
    expect(tw.nextLeft).not.toBeNull();
    expect(tw.nextRight).not.toBeNull();

    // Pick the child branch on the OPPOSITE side from where parent.sampleSafeX(length) ends
    const parentEndSafeX = parent.sampleSafeX(parent.length);
    const oppositeChild = parentEndSafeX >= 0 ? tw.nextLeft! : tw.nextRight!;

    // Explicitly add a lethal boulder at s = 28 m on oppositeChild so camS < 0 rays are guaranteed
    // to cross the 2-way fork seam (previously a 27m lateral camera jump fabricated a ~0.55s violation).
    const frame = createSpineFrameOut();
    oppositeChild.sampleSpineFrame(28, frame);
    const boulderX = oppositeChild.sampleSafeX(28) + 3.5;
    const bx = frame.posX + boulderX * frame.rightX;
    const bz = frame.posZ + boulderX * frame.rightZ;
    const by = mf.evaluateHeight(bx, bz);
    pools.hazards.add('boulder_large', oppositeChild.id, bx, by, bz, 0, 1, 0, frame.yawRad, 1.85, 1.85, 2.35, true);

    const sight = validateSegmentSightlines(oppositeChild, pools, mf, {
      prevSegment: parent,
      skierDef: SKIER_FOX,
    });

    const earlySeamViolations = sight.violations.filter(
      (v) => v.targetS <= 45 && !v.fogLimited,
    );
    expect(earlySeamViolations.length).toBe(0);
    expect(sight.targetCount).toBeGreaterThan(0);
    expect(sight.minVisibleLeadSec!).toBeGreaterThanOrEqual(AASHTO_MIN_VISIBLE_LEAD_SEC);
  });

  it('samples steep L12 summit-crevasse leading rims on solid snow upstream of the chasm bevel', () => {
    const l12 = CAMPAIGN_LEVELS[11]!;
    let checked = 0;
    let rimViolations = 0;
    for (let seed = 4200; seed < 4210; seed++) {
      const pools = new EntityPools();
      const layoutEngine = new LayoutEngine(seed);
      let mf: MountainField | undefined;
      let ready = false;
      const tw = new TrailWindow(
        seed,
        'summit-crevasse',
        (seg) => {
          if (ready) layoutEngine.bakeSegment(seg, pools, mf);
        },
        undefined,
        false,
      );
      mf = new MountainField(tw);
      ready = true;
      pools.clear();
      layoutEngine.reset(seed);
      tw.reset(seed, 'summit-crevasse', {
        forkMode: 'normal',
        progressiveDifficulty: false,
        campaignTree: {
          levelNumber: l12.levelNumber,
          treeDepth: l12.treeDepth,
          recommendedSkierId: l12.recommendedSkierId,
          startStageId: 'summit-crevasse',
          allowedStageIds: l12.allowedStageIds,
          modifiers: l12.modifiers,
          entryHalfWidthM: l12.entryHalfWidthM,
          isFinaleLevel: true,
        },
        startWithLevelEntry: false,
      });
      const seg = tw.curr;
      if (seg.spine.pisteFeatureKind !== 'crevasse') continue;
      checked++;
      const sight = validateSegmentSightlines(seg, pools, mf, {
        skierDef: SKIER_JACKALOPE,
      });
      rimViolations += sight.violationsByKind.crevasse_rim;
    }
    expect(checked).toBeGreaterThanOrEqual(5);
    expect(rimViolations).toBe(0);
  });
});

describe('Swept-Corridor Pinch-Wall & Unreachable Present Detector (synthetic)', () => {
  function makeCircleBlocker(id: string, s: number, x: number, radius: number): CorridorBlocker {
    return {
      id,
      kind: 'hazard',
      s,
      x,
      halfWidthX: radius,
      halfDepthS: radius,
      worldX: x,
      worldZ: -s,
      yawRad: 0,
      obbHalfWidth: radius,
      obbHalfDepth: radius,
      shape: 'circle',
      height: 2.35,
      baseY: 0,
    };
  }

  function makePresent(id: string, s: number, x: number, pickupRadius = 2.2): CorridorPresent {
    return {
      id,
      s,
      x,
      worldX: x,
      worldY: 0.2,
      worldZ: -s,
      groundY: 0,
      pickupRadius,
      isAerial: false,
    };
  }

  it('detects a synthetic two-boulder pinch-wall straddling safeX and an impassable wall across the piste', () => {
    // Two large boulders (r=1.85m) at x=-2.4 and x=+2.4 => edge gap = 4.8 - 3.7 = 1.1m (< 3.2m)
    const pinchRes = detectCorridorPinchesFromInput({
      segmentId: 1,
      stageId: 'synthetic',
      lengthM: 120,
      sampleHalfWidth: () => 12,
      sampleDividerHalfWidth: () => 0,
      sampleSafeX: () => 0,
      sampleTrackToWorld: (s, x, out) => {
        out.x = x;
        out.z = -s;
      },
      blockers: [
        makeCircleBlocker('boulder_left', 60, -2.4, 1.85),
        makeCircleBlocker('boulder_right', 61, 2.4, 1.85),
      ],
      presents: [makePresent('gift_ok', 30, 0)],
    });

    expect(pinchRes.safeXPinchWalls).toBe(1);
    expect(pinchRes.safeXEnvelopeViolations).toBe(2);
    expect(pinchRes.minStraddlingGapM).toBeCloseTo(1.1, 4);
    expect(pinchRes.impassableWalls).toBe(0); // flanks at [-12..-4.25] and [4.25..12] still open
    expect(pinchRes.unreachablePresents).toBe(0);

    // Full impassable wall spanning [-8, +8] with every gap < 3.2m + trapped present embedded in boulder wall
    const wallBlockers: CorridorBlocker[] = [
      makeCircleBlocker('w1', 70, -6.5, 2.2),
      makeCircleBlocker('w2', 70, -2.2, 2.2),
      makeCircleBlocker('w3', 70, 2.2, 2.2),
      makeCircleBlocker('w4', 70, 6.5, 2.2),
    ];
    const wallRes = detectCorridorPinchesFromInput({
      segmentId: 2,
      stageId: 'synthetic',
      lengthM: 120,
      sampleHalfWidth: () => 8.5,
      sampleDividerHalfWidth: () => 0,
      sampleSafeX: () => 0,
      sampleTrackToWorld: (s, x, out) => {
        out.x = x;
        out.z = -s;
      },
      blockers: wallBlockers,
      presents: [
        makePresent('gift_trapped', 70, 0, 1.2),
        makePresent('gift_oob', 40, 14, 2.2),
      ],
    });

    expect(wallRes.impassableWalls).toBeGreaterThanOrEqual(1);
    expect(wallRes.unreachablePresents).toBe(2);
    expect(wallRes.unreachablePresentFindings.map((f) => f.reason)).toEqual([
      'blocked_by_lethal',
      'outside_corridor',
    ]);
  });

  it('detects staggered full-width walls whose overlapping midpoint falls between blocker centers', () => {
    // Staggered boulders at s=50.0 and s=53.2 (r=1.85m, slop=2.0m => half-window 2.85m):
    // Neither center s=50.0 nor s=53.2 sees the other row (3.2 > 2.85), but midpoint s=51.6 sees all 4!
    const staggeredWall = detectCorridorPinchesFromInput({
      segmentId: 4,
      stageId: 'synthetic',
      lengthM: 120,
      sampleHalfWidth: () => 8.5,
      sampleDividerHalfWidth: () => 0,
      sampleSafeX: () => 0,
      sampleTrackToWorld: (s, x, out) => {
        out.x = x;
        out.z = -s;
      },
      blockers: [
        makeCircleBlocker('s1', 50.0, -6.5, 1.85),
        makeCircleBlocker('s2', 53.2, -2.2, 1.85),
        makeCircleBlocker('s3', 50.0, 2.2, 1.85),
        makeCircleBlocker('s4', 53.2, 6.5, 1.85),
      ],
      presents: [],
    });

    expect(staggeredWall.impassableWalls).toBe(1);
    expect(staggeredWall.minCrossSectionMaxGapM).toBeLessThan(3.2);
  });

  it('passes a wide boulder gate with > 3.2m clearance, rideable IslandDivider, and catches unbridged crevasse presents', () => {
    const passRes = detectCorridorPinchesFromInput({
      segmentId: 3,
      stageId: 'synthetic',
      lengthM: 120,
      sampleHalfWidth: () => 14,
      sampleDividerHalfWidth: (s) => (s >= 40 && s <= 80 ? 3.2 : 0),
      sampleSafeX: () => 6.0,
      sampleTrackToWorld: (s, x, out) => {
        out.x = x;
        out.z = -s;
      },
      isUnbridgedCrevasseAt: (_wx, wz) => -wz >= 92 && -wz <= 104,
      blockers: [
        makeCircleBlocker('gate_l', 60, 0.5, 1.85),
        makeCircleBlocker('gate_r', 60, 11.5, 1.85),
      ],
      presents: [
        makePresent('gift_lane', 60, 6.0),
        makePresent('gift_divider_shoulder', 55, 2.0),
        makePresent('gift_over_crevasse', 98, 0),
      ],
    });

    expect(passRes.safeXEnvelopeViolations).toBe(0);
    expect(passRes.safeXPinchWalls).toBe(0);
    expect(passRes.impassableWalls).toBe(0);
    expect(passRes.minStraddlingGapM).toBeCloseTo(7.3, 4);
    expect(passRes.navigableCorridorWidthFrac).toBeLessThan(0.95);
    // Only the present over the unbridged crevasse is unreachable (divider shoulder stays reachable)
    expect(passRes.unreachablePresents).toBe(1);
    expect(passRes.unreachablePresentFindings[0]!.presentId).toBe('gift_over_crevasse');
    expect(passRes.unreachablePresentFindings[0]!.reason).toBe('unbridged_crevasse');
  });
});

describe('Real Multi-Stage ERA & Danesh Smoothness Analysis (deterministic)', () => {
  it('evaluates all dynamic stages from STAGE_ORDER and CAMPAIGN_LEVELS deterministically', () => {
    const determinismStages = STAGE_ORDER.slice(0, Math.min(2, STAGE_ORDER.length));
    const reportA = runEraReport({
      seeds: 1,
      stages: STAGE_ORDER,
      baseSeed: 777,
      includeCampaign: false,
      includeSmoothness: false,
    });
    const reportB = runEraReport({
      seeds: 1,
      stages: determinismStages,
      baseSeed: 777,
      includeCampaign: false,
      includeSmoothness: false,
    });

    expect(reportA.stages.length).toBe(STAGE_ORDER.length);

    for (let i = 0; i < reportA.stages.length; i++) {
      const stA = reportA.stages[i]!;
      expect(stA.stageId).toBe(STAGE_ORDER[i]);
      expect(stA.segmentsEvaluated).toBe(2);
      expect(stA.meanPitchDeg).toBeGreaterThan(5);
      expect(stA.meanHalfWidthM).toBeGreaterThan(7);
      expect(stA.maxCurvatureRibbonRatio).toBeLessThanOrEqual(0.401);
      expect(stA.leniency.navigableCorridorWidthFrac).toBeGreaterThan(0.5);
      expect(stA.leniency.navigableCorridorWidthFrac).toBeLessThanOrEqual(1);
      expect(stA.spacing.hazards.gini).toBeGreaterThanOrEqual(0);
      expect(stA.spacing.hazards.gini).toBeLessThanOrEqual(1);
      expect(stA.spacing.presents.totalCount).toBeGreaterThan(0);
      expect(stA.forkContrast.forkCount).toBe(1);
      expect(stA.sightlines.targetsChecked).toBeGreaterThan(0);

      // Strict determinism check across identical seeds
      if (i < reportB.stages.length) {
        const stB = reportB.stages[i]!;
        expect(stA.meanPitchDeg).toBe(stB.meanPitchDeg);
        expect(stA.spacing.hazards.totalCount).toBe(stB.spacing.hazards.totalCount);
        expect(stA.sightlines.minVisibleLeadSec).toBe(stB.sightlines.minVisibleLeadSec);
      }
    }

    // Campaign progression check (earliest band vs finale band from CAMPAIGN_LEVELS)
    const campaignSample = runCampaignEra({
      seeds: 1,
      baseSeed: 777,
      levels: [CAMPAIGN_LEVELS[0]!, CAMPAIGN_LEVELS[CAMPAIGN_LEVELS.length - 1]!],
    });
    expect(campaignSample.length).toBe(2);
    const firstLevel = campaignSample[0]!;
    const lastLevel = campaignSample[1]!;
    expect(firstLevel.meanHalfWidthM).toBeGreaterThan(lastLevel.meanHalfWidthM);
    expect(lastLevel.meanPitchDeg).toBeGreaterThan(firstLevel.meanPitchDeg);
  }, 15_000);

  it('detects expected directional parameter sensitivities in Danesh +/-10% smoothness analysis', () => {
    const targetStage = STAGE_ORDER[1] ?? STAGE_ORDER[0]!;
    const smooth = runDaneshSmoothness(targetStage, {
      seeds: 3,
      baseSeed: 4242,
      perturbFrac: 0.10,
    });

    expect(smooth.stageId).toBe(targetStage);
    expect(smooth.knobs.map((k) => k.knob)).toEqual([...DANESH_KNOBS]);

    const getMetricSens = (knobName: string, metricName: string): number => {
      const knob = smooth.knobs.find((k) => k.knob === knobName);
      expect(knob).toBeDefined();
      const metric = knob!.metrics.find((m) => m.metric === metricName);
      expect(metric).toBeDefined();
      expect(Number.isFinite(metric!.normalizedSensitivity)).toBe(true);
      return metric!.normalizedSensitivity;
    };

    // Increasing pitchDeg increases realized meanPitchDeg smoothly (~+0.8..+1.2)
    const pitchSens = getMetricSens('pitchDeg', 'meanPitchDeg');
    expect(pitchSens).toBeGreaterThan(0.5);
    expect(pitchSens).toBeLessThan(1.5);

    // Increasing halfWidth increases realized meanHalfWidthM smoothly (~+0.7..+1.3)
    const widthSens = getMetricSens('halfWidth', 'meanHalfWidthM');
    expect(widthSens).toBeGreaterThan(0.5);
    expect(widthSens).toBeLessThan(1.5);

    // Increasing obstacleSpacingScale reduces hazard density (negative sensitivity)
    const obsSens = getMetricSens('obstacleSpacingScale', 'hazardsPerKm');
    expect(obsSens).toBeLessThan(0);
  }, 15_000);
});

describe('scripts/eraReport CLI parsing, formatting, JSON output, and strict gating', () => {
  it('parses valid flags and rejects malformed arguments', () => {
    const valid = parseEraCliArgs(
      [
        '--seeds',
        '40',
        '--stages',
        `${STAGE_ORDER[0]},${STAGE_ORDER[1]}`,
        '--campaign',
        '--smoothness',
        '--json',
        '.captures/era.json',
        '--strict',
      ],
      STAGE_ORDER,
    );
    expect(valid.help).toBe(false);
    expect(valid.seeds).toBe(40);
    expect(valid.allStages).toBe(false);
    expect(valid.stages).toEqual([STAGE_ORDER[0], STAGE_ORDER[1]]);
    expect(valid.campaign).toBe(true);
    expect(valid.smoothness).toBe(true);
    expect(valid.jsonPath).toBe('.captures/era.json');
    expect(valid.strict).toBe(true);

    expect(() => parseEraCliArgs(['--seeds', '0'])).toThrow(/positive integer/);
    expect(() => parseEraCliArgs(['--seeds', '-5'])).toThrow(/positive integer/);
    expect(() => parseEraCliArgs(['--seeds', 'abc'])).toThrow(/positive integer/);
    expect(() => parseEraCliArgs(['--stages', 'does-not-exist'], STAGE_ORDER)).toThrow(
      /Unknown stage/,
    );
    expect(() => parseEraCliArgs(['--json='])).toThrow(/Empty --json/);
    expect(() => parseEraCliArgs(['--unknown'])).toThrow(/Unknown CLI option/);
    expect(() => parseEraCliArgs(['--'])).toThrow(/Unknown CLI option/);
  });

  it('runs end-to-end CLI with formatting, JSON export, and strict exit code handling', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skigame-era-test-'));
    const jsonOut = path.join(tmpDir, 'report.json');
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];

    const mockModule: EraMetricsModule = {
      getAvailableStageIds,
      runEraReport,
    };

    try {
      const code = await runEraCli(
        ['--seeds', '2', '--stages', STAGE_ORDER[0]!, '--json', jsonOut],
        {
          loadModule: async () => ({ module: mockModule, close: async () => {} }),
          writeStdout: (s) => stdoutChunks.push(s),
          writeStderr: (s) => stderrChunks.push(s),
        },
      );

      expect(code).toBe(0);
      expect(stderrChunks.join('')).toBe('');
      const output = stdoutChunks.join('');
      expect(output).toContain('Expressive Range');
      expect(output).toContain('Gini Clustering');
      expect(output).toContain('AASHTO Blind-Crest Sightlines');
      expect(fs.existsSync(jsonOut)).toBe(true);

      const parsed = JSON.parse(fs.readFileSync(jsonOut, 'utf8')) as ReturnType<
        typeof runEraReport
      >;
      expect(parsed.stages.length).toBe(1);
      expect(parsed.stages[0]!.stageId).toBe(STAGE_ORDER[0]);

      // Verify strict violation detector catches injected sightline/pinch issues
      const syntheticBroken = {
        ...parsed,
        stages: [
          {
            ...parsed.stages[0]!,
            sightlines: {
              ...parsed.stages[0]!.sightlines,
              violationCount: 2,
              minVisibleLeadSec: 0.42,
            },
            pinchWalls: {
              ...parsed.stages[0]!.pinchWalls,
              impassableWalls: 1,
            },
          },
        ],
      };
      const strictIssues = evaluateStrictViolations(syntheticBroken);
      expect(strictIssues.length).toBe(2);
      const formattedFail = formatEraReport(syntheticBroken, strictIssues);
      expect(formattedFail).toContain('[STRICT] FAIL');

      // Verify --strict CLI exits 1 on violations and --help exits 0
      const strictFailCode = await runEraCli(['--seeds', '1', '--strict'], {
        loadModule: async () => ({
          module: {
            getAvailableStageIds,
            runEraReport: () => syntheticBroken,
          },
          close: async () => {},
        }),
        writeStdout: () => {},
        writeStderr: () => {},
      });
      expect(strictFailCode).toBe(1);

      const helpOut: string[] = [];
      const helpCode = await runEraCli(['--help'], {
        writeStdout: (s) => helpOut.push(s),
        writeStderr: () => {},
      });
      expect(helpCode).toBe(0);
      expect(helpOut.join('')).toContain('--smoothness');

      const loadErrOut: string[] = [];
      const loadFailCode = await runEraCli(['--seeds', '1'], {
        loadModule: async () => {
          throw new Error('simulated loader failure');
        },
        writeStdout: () => {},
        writeStderr: (s) => loadErrOut.push(s),
      });
      expect(loadFailCode).toBe(1);
      expect(loadErrOut.join('')).toContain('simulated loader failure');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
