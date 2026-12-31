import { describe, expect, it } from 'vitest';
import {
  GOLDEN_GLOW_TUNING,
} from '../../content/gameplayTuning';
import { getPresentDef } from '../../content/presents';
import { resolveDefaultPhysicsRuntime } from '../physics/joltRuntime';
import { validateRunCheckpoint } from '../runCheckpoint';
import { SkiSimulation } from '../skiSimulation';
import { createSpineFrameOut, createSpineProjectionOut } from '../contracts';
import type { TrailSegment } from '../trailSegment';
import { DEFAULT_FORK_PRUNE_DISTANCE_M } from '../trailWindow';

function getInternalTrailWindow(sim: SkiSimulation): {
  curr: TrailSegment;
  nextLeft: TrailSegment | null;
  nextRight: TrailSegment | null;
  updateProgression: (
    activeSegmentId: number,
    activeS: number,
    pruneDistanceM: number,
    wx: number,
    wz: number,
  ) => { prunedIds: readonly number[] };
} {
  return (sim as unknown as { trailWindow: ReturnType<typeof getInternalTrailWindow> }).trailWindow;
}

describe('Opportunity-Based Harder-Fork Rewards & Blue 2x / Crimson 3x Gates', () => {
  it('tags fork siblings with deterministic role without flat route multiplier badges, and propagates role to side spurs', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    const sim = new SkiSimulation({
      seed: 1001,
      gameMode: 'campaign',
      campaignLevel: 6,
      physicsRuntime: runtime!,
    });
    try {
      const tw = getInternalTrailWindow(sim);
      const frame = createSpineFrameOut();

      if (tw.curr.isLevelEntry && tw.nextLeft) {
        const advS = Math.min(tw.nextLeft.length * 0.5, DEFAULT_FORK_PRUNE_DISTANCE_M + 5);
        tw.nextLeft.sampleSpineFrame(advS, frame);
        tw.updateProgression(tw.nextLeft.id, advS, DEFAULT_FORK_PRUNE_DISTANCE_M, frame.posX, frame.posZ);
      }

      expect(tw.curr.fork.hasFork).toBe(true);
      expect(tw.nextLeft).not.toBeNull();
      expect(tw.nextRight).not.toBeNull();
      const left = tw.nextLeft!;
      const right = tw.nextRight!;

      expect([left.forkDifficultyRole, right.forkDifficultyRole].sort()).toEqual(['easier', 'harder']);

      // Fork-arch landmarks carry no multiplier badge, and match sibling difficulty roles
      const arches = tw.curr.landmarks.filter((lm) => lm.kind === 'forkArch');
      expect(arches).toHaveLength(2);
      for (const arch of arches) {
        expect('forkRewardMultiplier' in arch).toBe(false);
      }
      const leftArch = arches.find((lm) => lm.forkSide === 'left');
      const rightArch = arches.find((lm) => lm.forkSide === 'right');
      expect(leftArch?.forkDifficultyRole).toBe(left.forkDifficultyRole);
      expect(rightArch?.forkDifficultyRole).toBe(right.forkDifficultyRole);
      expect(
        [leftArch?.forkDifficultyRole, rightArch?.forkDifficultyRole].sort(),
      ).toEqual(['easier', 'harder']);
      const harderArch = leftArch?.forkDifficultyRole === 'harder' ? leftArch : rightArch;
      const harderSibling = left.forkDifficultyRole === 'harder' ? left : right;
      const easierSibling = left.forkDifficultyRole === 'harder' ? right : left;
      expect(harderArch?.badgeStageId).toBe(harderSibling.stageId);
      expect(harderSibling.maxDoublePresentPoints).toBeGreaterThan(
        easierSibling.maxDoublePresentPoints,
      );

      // Route-independent forkBenchmarkMaxPoints equals max(left, right) on BOTH siblings
      const expectedPairMax = Math.max(left.maxDoublePresentPoints, right.maxDoublePresentPoints);
      expect(left.forkBenchmarkMaxPoints).toBe(expectedPairMax);
      expect(right.forkBenchmarkMaxPoints).toBe(expectedPairMax);

      // Any side spur inherits parent's difficulty role
      for (const seg of [left, right]) {
        for (const spur of seg.sideSpurs) {
          expect(spur.forkDifficultyRole).toBe(seg.forkDifficultyRole);
        }
      }
    } finally {
      sim.dispose();
    }
  });

  it('produces higher average present values, more gates, and exclusive 3x gates on harder branches', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    let easyBasePts = 0;
    let easyPresCount = 0;
    let hardBasePts = 0;
    let hardPresCount = 0;
    let easyGates = 0;
    let hardGates = 0;
    let easyTripleGates = 0;
    let hardTripleGates = 0;
    let hardSegments = 0;
    let hardSegmentsWithTriple = 0;
    const forkRatios: number[] = [];

    for (let seed = 1001; seed <= 1018; seed++) {
      const sim = new SkiSimulation({
        seed,
        gameMode: 'campaign',
        campaignLevel: 6,
        physicsRuntime: runtime!,
      });
      try {
        const tw = getInternalTrailWindow(sim);
        const frame = createSpineFrameOut();
        if (tw.curr.isLevelEntry && tw.nextLeft) {
          const advS = Math.min(tw.nextLeft.length * 0.5, DEFAULT_FORK_PRUNE_DISTANCE_M + 5);
          tw.nextLeft.sampleSpineFrame(advS, frame);
          tw.updateProgression(tw.nextLeft.id, advS, DEFAULT_FORK_PRUNE_DISTANCE_M, frame.posX, frame.posZ);
        }
        const left = tw.nextLeft!;
        const right = tw.nextRight!;
        if (left.forkDifficultyRole === right.forkDifficultyRole) continue;
        const hard = left.forkDifficultyRole === 'harder' ? left : right;
        const easy = left.forkDifficultyRole === 'harder' ? right : left;
        hardSegments++;
        if (easy.maxDoublePresentPoints > 0) {
          forkRatios.push(hard.maxDoublePresentPoints / easy.maxDoublePresentPoints);
        }

        const st = sim.getState();
        const presents = st.entities.presents;
        for (let i = 0; i < presents.count; i++) {
          const segId = presents.segmentIds[i]!;
          const def = getPresentDef(presents.defIds[i]!);
          if (!def) continue;
          if (segId === hard.id) {
            hardBasePts += def.basePoints;
            hardPresCount++;
          } else if (segId === easy.id) {
            easyBasePts += def.basePoints;
            easyPresCount++;
          }
        }

        let thisHardHasTriple = false;
        const gates = st.entities.slalomGates;
        for (let i = 0; i < gates.count; i++) {
          if (gates.markerStyle[i] !== 0) continue;
          const segId = gates.segmentIds[i]!;
          const mult = gates.pointMultiplier[i]!;
          if (segId === hard.id) {
            hardGates++;
            if (mult >= 2.5) {
              hardTripleGates++;
              thisHardHasTriple = true;
            }
            expect(mult === 2 || mult === 3).toBe(true);
          } else if (segId === easy.id) {
            easyGates++;
            expect(mult).toBe(2);
            if (mult >= 2.5) easyTripleGates++;
          }
        }
        if (thisHardHasTriple) hardSegmentsWithTriple++;
      } finally {
        sim.dispose();
      }
    }

    expect(easyPresCount).toBeGreaterThan(20);
    expect(hardPresCount).toBeGreaterThan(easyPresCount);
    expect(hardBasePts / hardPresCount).toBeGreaterThan((easyBasePts / easyPresCount) * 1.02);
    expect(hardGates).toBeGreaterThan(easyGates);
    expect(hardTripleGates).toBeGreaterThan(0);
    expect(easyTripleGates).toBe(0);
    expect(hardSegmentsWithTriple / Math.max(1, hardSegments)).toBeGreaterThanOrEqual(0.85);
    expect(Math.min(...forkRatios)).toBeGreaterThan(1.0);
    const meanRatio = forkRatios.reduce((a, b) => a + b, 0) / forkRatios.length;
    expect(meanRatio).toBeGreaterThanOrEqual(2.05);
    expect(meanRatio).toBeLessThanOrEqual(2.55);
  });

  it('immediately switches activeGoldenGlowMultiplier to each crossed gate (3x -> 2x drop included) while keeping timeBonusSec at 1x', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    const sim = new SkiSimulation({
      seed: 1001,
      gameMode: 'campaign',
      campaignLevel: 6,
      physicsRuntime: runtime!,
    });
    try {
      const tw = getInternalTrailWindow(sim);
      const frame = createSpineFrameOut();
      if (tw.curr.isLevelEntry && tw.nextLeft) {
        const advS = Math.min(tw.nextLeft.length * 0.5, DEFAULT_FORK_PRUNE_DISTANCE_M + 5);
        tw.nextLeft.sampleSpineFrame(advS, frame);
        tw.updateProgression(tw.nextLeft.id, advS, DEFAULT_FORK_PRUNE_DISTANCE_M, frame.posX, frame.posZ);
      }

      const hard = tw.nextLeft!.forkDifficultyRole === 'harder' ? tw.nextLeft! : tw.nextRight!;
      const easy = tw.nextLeft!.forkDifficultyRole === 'harder' ? tw.nextRight! : tw.nextLeft!;
      const st = sim.getState();

      // Inject deterministic 3x and 2x gates along the curr segment
      const slalomPool = (
        sim as unknown as {
          pools: {
            slalomGates: {
              add: (
                segmentId: number,
                gx: number,
                gy: number,
                gz: number,
                yawRad: number,
                halfW: number,
                colorCode: number,
                leftPosY?: number,
                rightPosY?: number,
                markerStyle?: number,
                tiltRad?: number,
                pointMultiplier?: number,
              ) => number;
            };
          };
        }
      ).pools.slalomGates;
      const g3Idx = slalomPool.add(hard.id, 0, 0, -50, 0, 4, 0, 0, 0, 0, 0, 3);
      const g2Idx = slalomPool.add(easy.id, 0, 0, -100, 0, 4, 0, 0, 0, 0, 0, 2);
      expect(g3Idx).toBeGreaterThanOrEqual(0);
      expect(g2Idx).toBeGreaterThanOrEqual(0);

      const emittedMults: Array<number | undefined> = [];
      sim.eventBus.on('GOLDEN_GLOW_ACTIVATED', (ev) => {
        emittedMults.push(ev.pointMultiplier);
      });

      const mutState = st as unknown as {
        skierState: 'skiing';
        goldenGlowRemainingSec: number;
        activeGoldenGlowMultiplier: number;
        currSkier: { posX: number; posY: number; posZ: number };
        surfaceSample: { groundY: number };
      };
      const colSys = (sim as unknown as {
        collisionSystem: { stepActiveCollisions: (px: number, py: number, pz: number, out: unknown) => void };
      }).collisionSystem;
      const noopOutcome = {
        wallImpactKind: 'none',
        wallImpactSpeed: 0,
        landingImpactKind: 'none',
        landingImpactSpeed: 0,
        hitHazardIndex: -1,
        hitCreatureIndex: -1,
        hitStructureIndex: -1,
        rampLaunched: false,
        enteredSpeedPatchIndex: -1,
        enteredSpeedPatchKind: 0,
        enteredSpeedPatchStrength: 0,
      };

      // Cross crimson 3x gate -> immediate 3x Golden Glow
      mutState.currSkier.posX = 0;
      mutState.currSkier.posY = 0;
      mutState.currSkier.posZ = -51;
      mutState.surfaceSample.groundY = 0;
      colSys.stepActiveCollisions(0, 0, -49, noopOutcome);
      expect(st.activeGoldenGlowMultiplier).toBe(3);
      expect(st.goldenGlowRemainingSec).toBe(GOLDEN_GLOW_TUNING.durationSec);
      expect(emittedMults).toEqual([3]);

      // Pick up a present while 3x active -> 3x points, 1x timeBonusSec
      const presents = st.entities.presents;
      let pIdx = -1;
      for (let i = 0; i < presents.count; i++) {
        if (presents.segmentIds[i] === hard.id && presents.collected[i] === 0) {
          pIdx = i;
          break;
        }
      }
      expect(pIdx).toBeGreaterThanOrEqual(0);
      const pDef = getPresentDef(presents.defIds[pIdx]!)!;
      mutState.currSkier.posX = presents.posX[pIdx]!;
      mutState.currSkier.posY = presents.posY[pIdx]!;
      mutState.currSkier.posZ = presents.posZ[pIdx]!;
      mutState.surfaceSample.groundY = presents.posY[pIdx]!;
      colSys.stepActiveCollisions(
        mutState.currSkier.posX,
        mutState.currSkier.posY,
        mutState.currSkier.posZ,
        noopOutcome,
      );
      expect(st.carriedCount).toBe(1);
      expect(st.carriedPresentPoints[0]).toBe(Math.round(pDef.basePoints * 3));
      expect(st.carriedPresentTimeSec[0]).toBe(pDef.timeBonusSec);

      // Immediately cross blue 2x gate while 3x is still active -> drops immediately to 2x!
      mutState.currSkier.posX = 0;
      mutState.currSkier.posY = 0;
      mutState.currSkier.posZ = -101;
      mutState.surfaceSample.groundY = 0;
      colSys.stepActiveCollisions(0, 0, -99, noopOutcome);
      expect(st.activeGoldenGlowMultiplier).toBe(2);
      expect(st.goldenGlowRemainingSec).toBe(GOLDEN_GLOW_TUNING.durationSec);
      expect(emittedMults).toEqual([3, 2]);

      // Picking up a second present after the drop locks at 2x (not 3x)
      let p2Idx = -1;
      for (let i = 0; i < presents.count; i++) {
        if (presents.segmentIds[i] === hard.id && presents.collected[i] === 0 && i !== pIdx) {
          p2Idx = i;
          break;
        }
      }
      expect(p2Idx).toBeGreaterThanOrEqual(0);
      const p2Def = getPresentDef(presents.defIds[p2Idx]!)!;
      mutState.currSkier.posX = presents.posX[p2Idx]!;
      mutState.currSkier.posY = presents.posY[p2Idx]!;
      mutState.currSkier.posZ = presents.posZ[p2Idx]!;
      mutState.surfaceSample.groundY = presents.posY[p2Idx]!;
      colSys.stepActiveCollisions(
        mutState.currSkier.posX,
        mutState.currSkier.posY,
        mutState.currSkier.posZ,
        noopOutcome,
      );
      expect(st.carriedCount).toBe(2);
      expect(st.carriedPresentPoints[1]).toBe(Math.round(p2Def.basePoints * 2));
      expect(st.carriedPresentTimeSec[1]).toBe(p2Def.timeBonusSec);
    } finally {
      sim.dispose();
    }
  });

  it('defaults crevasseTreasureEnabled to false (zero centerpiece gifts on crevasse crossings)', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();
    const proj = createSpineProjectionOut();
    let sawCrevasse = false;

    for (let seed = 1001; seed <= 1020; seed++) {
      const sim = new SkiSimulation({
        seed,
        gameMode: 'campaign',
        campaignLevel: 6,
        physicsRuntime: runtime!,
      });
      try {
        const tw = getInternalTrailWindow(sim);
        const frame = createSpineFrameOut();
        if (tw.curr.isLevelEntry && tw.nextLeft) {
          const advS = Math.min(tw.nextLeft.length * 0.5, DEFAULT_FORK_PRUNE_DISTANCE_M + 5);
          tw.nextLeft.sampleSpineFrame(advS, frame);
          tw.updateProgression(tw.nextLeft.id, advS, DEFAULT_FORK_PRUNE_DISTANCE_M, frame.posX, frame.posZ);
        }
        for (const seg of [tw.nextLeft, tw.nextRight]) {
          if (!seg || seg.spine.pisteFeatureKind !== 'crevasse' || seg.forkDifficultyRole !== 'harder') {
            continue;
          }
          sawCrevasse = true;
          const s0 = seg.spine.featureStartS;
          const s1 = seg.spine.featureEndS;
          const padEnd = seg.spine.featureCrevasseCrossing === 'bridge' ? 6 : 22;
          const presents = sim.getState().entities.presents;
          let crossingGifts = 0;
          for (let i = 0; i < presents.count; i++) {
            if (presents.segmentIds[i] !== seg.id) continue;
            seg.projectXZ(presents.posX[i]!, presents.posZ[i]!, proj);
            if (proj.s >= s0 - 6 && proj.s <= s1 + padEnd) {
              crossingGifts++;
            }
          }
          expect(crossingGifts).toBe(0);
        }
      } finally {
        sim.dispose();
      }
    }
    expect(sawCrevasse).toBe(true);
  });

  it('supports swapping cleanly via ForkRewardTuning (disabling 3x gates back to all 2x gates)', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    let scoringGates = 0;
    for (let seed = 1001; seed <= 1008; seed++) {
      const sim = new SkiSimulation({
        seed,
        gameMode: 'campaign',
        campaignLevel: 6,
        gameplayTuning: {
          forkReward: {
            hardBranchTripleGateChance: 0,
          },
        },
        physicsRuntime: runtime!,
      });
      try {
        const tw = getInternalTrailWindow(sim);
        const frame = createSpineFrameOut();
        if (tw.curr.isLevelEntry && tw.nextLeft) {
          const advS = Math.min(tw.nextLeft.length * 0.5, DEFAULT_FORK_PRUNE_DISTANCE_M + 5);
          tw.nextLeft.sampleSpineFrame(advS, frame);
          tw.updateProgression(tw.nextLeft.id, advS, DEFAULT_FORK_PRUNE_DISTANCE_M, frame.posX, frame.posZ);
        }

        const gates = sim.getState().entities.slalomGates;
        for (let i = 0; i < gates.count; i++) {
          if (gates.markerStyle[i] === 0) {
            scoringGates++;
            expect(gates.pointMultiplier[i]).toBe(2);
          }
        }
      } finally {
        sim.dispose();
      }
    }
    expect(scoringGates).toBeGreaterThan(0);
  });

  it('spawns a centerpiece crevasse treasure present on harder crevasse branches while keeping >=55m slalom gap', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    const proj = createSpineProjectionOut();
    let sawCrevasseBridge = false;
    let sawCrevasseJump = false;

    for (let seed = 1001; seed <= 1030 && (!sawCrevasseBridge || !sawCrevasseJump); seed++) {
      const sim = new SkiSimulation({
        seed,
        gameMode: 'campaign',
        campaignLevel: 6,
        gameplayTuning: {
          forkReward: {
            crevasseTreasureEnabled: true,
          },
        },
        physicsRuntime: runtime!,
      });
      try {
        const tw = getInternalTrailWindow(sim);
        const frame = createSpineFrameOut();
        if (tw.curr.isLevelEntry && tw.nextLeft) {
          const advS = Math.min(tw.nextLeft.length * 0.5, DEFAULT_FORK_PRUNE_DISTANCE_M + 5);
          tw.nextLeft.sampleSpineFrame(advS, frame);
          tw.updateProgression(tw.nextLeft.id, advS, DEFAULT_FORK_PRUNE_DISTANCE_M, frame.posX, frame.posZ);
        }

        const candSegs = [tw.nextLeft, tw.nextRight].filter((s): s is TrailSegment => s !== null);
        for (const seg of candSegs) {
          if (seg.spine.pisteFeatureKind !== 'crevasse' || seg.forkDifficultyRole !== 'harder') {
            continue;
          }
          const s0 = seg.spine.featureStartS;
          const s1 = seg.spine.featureEndS;
          const presents = sim.getState().entities.presents;
          const padEnd = seg.spine.featureCrevasseCrossing === 'bridge' ? 6 : 22;
          let crossingGifts = 0;
          for (let i = 0; i < presents.count; i++) {
            if (presents.segmentIds[i] !== seg.id) continue;
            seg.projectXZ(presents.posX[i]!, presents.posZ[i]!, proj);
            if (proj.s >= s0 - 6 && proj.s <= s1 + padEnd) {
              crossingGifts++;
            }
          }
          if (seg.spine.featureCrevasseCrossing === 'bridge') {
            expect(crossingGifts).toBe(1);
            sawCrevasseBridge = true;
          } else {
            expect(crossingGifts).toBe(1);
            sawCrevasseJump = true;
          }

          const gates = sim.getState().entities.slalomGates;
          const gateSs: number[] = [];
          for (let i = 0; i < gates.count; i++) {
            if (gates.segmentIds[i] !== seg.id || gates.markerStyle[i] !== 0) continue;
            seg.projectXZ(gates.posX[i]!, gates.posZ[i]!, proj);
            gateSs.push(proj.s);
          }
          gateSs.sort((a, b) => a - b);
          for (let i = 1; i < gateSs.length; i++) {
            expect(gateSs[i]! - gateSs[i - 1]!).toBeGreaterThanOrEqual(55);
          }
        }
      } finally {
        sim.dispose();
      }
    }

    expect(sawCrevasseBridge || sawCrevasseJump).toBe(true);
  });

  it('locks fork-pair benchmark into fork checkpoint levelMaxScore when taking the easier branch', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    const sim = new SkiSimulation({
      seed: 1001,
      gameMode: 'campaign',
      campaignLevel: 6,
      physicsRuntime: runtime!,
    });
    try {
      const tw = getInternalTrailWindow(sim);
      const frame = createSpineFrameOut();
      if (tw.curr.isLevelEntry && tw.nextLeft) {
        const advS = Math.min(tw.nextLeft.length * 0.5, DEFAULT_FORK_PRUNE_DISTANCE_M + 5);
        tw.nextLeft.sampleSpineFrame(advS, frame);
        tw.updateProgression(tw.nextLeft.id, advS, DEFAULT_FORK_PRUNE_DISTANCE_M, frame.posX, frame.posZ);
      }

      const easy = tw.nextLeft!.forkDifficultyRole === 'easier' ? tw.nextLeft! : tw.nextRight!;
      const hard = tw.nextLeft!.forkDifficultyRole === 'harder' ? tw.nextLeft! : tw.nextRight!;
      const expectedPairMax = Math.max(easy.maxDoublePresentPoints, hard.maxDoublePresentPoints);
      expect(easy.forkBenchmarkMaxPoints).toBe(expectedPairMax);

      const preForkMaxScore = sim.getState().campaign.levelMaxScore;
      easy.sampleSpineFrame(12, frame);
      const mutState = sim.getState() as unknown as {
        currSkier: { posX: number; posY: number; posZ: number };
        surfaceSample: { segmentId: number; s: number; groundY: number };
      };
      mutState.currSkier.posX = frame.posX;
      mutState.currSkier.posY = frame.posY;
      mutState.currSkier.posZ = frame.posZ;
      mutState.surfaceSample.segmentId = easy.id;
      mutState.surfaceSample.s = 12;
      mutState.surfaceSample.groundY = frame.posY;

      let sawForkEvent = false;
      sim.eventBus.on('FORK_ENTERED', () => {
        sawForkEvent = true;
      });
      const stepProg = (
        sim as unknown as {
          stepTrailProgressionAndCampaign: (dt: number, dist: number) => TrailSegment | null;
        }
      ).stepTrailProgressionAndCampaign;
      stepProg.call(sim, 1 / 60, 0);

      expect(sawForkEvent).toBe(true);
      const forkCp = sim.getLatestCheckpoint()!;
      expect(forkCp.kind).toBe('fork');
      expect(forkCp.campaign.levelMaxScore).toBe(preForkMaxScore + expectedPairMax);
      expect(forkCp.campaign.countedMaxScoreSegmentIds).toContain(easy.id);

      const restored = new SkiSimulation({
        seed: 9999,
        gameMode: 'endless',
        physicsRuntime: runtime!,
      });
      try {
        expect(restored.restoreFromCheckpoint(forkCp)).toBe(true);
        expect(restored.getState().campaign.levelMaxScore).toBe(preForkMaxScore + expectedPairMax);
      } finally {
        restored.dispose();
      }
    } finally {
      sim.dispose();
    }
  });

  it('round-trips active 3x Golden Glow multiplier across checkpoint capture and restore', () => {
    const runtime = resolveDefaultPhysicsRuntime();
    expect(runtime).not.toBeNull();

    const sim = new SkiSimulation({
      seed: 1001,
      gameMode: 'campaign',
      campaignLevel: 6,
      physicsRuntime: runtime!,
    });
    try {
      const mutState = sim.getState() as unknown as {
        goldenGlowRemainingSec: number;
        activeGoldenGlowMultiplier: number;
      };
      mutState.goldenGlowRemainingSec = 4.5;
      mutState.activeGoldenGlowMultiplier = 3;

      const latch = (
        sim as unknown as {
          latchCheckpoint: (kind: 'chapter_start' | 'endless_start' | 'fork' | 'goal_stage', seg: TrailSegment) => void;
        }
      ).latchCheckpoint;
      latch.call(sim, 'chapter_start', getInternalTrailWindow(sim).curr);

      const cp = sim.getLatestCheckpoint()!;
      expect(cp.activeGoldenGlowMultiplier).toBe(3);
      expect(cp.goldenGlowRemainingSec).toBeCloseTo(4.5, 5);

      // Stale multiplier with zero remaining glow normalizes to 1; out-of-range (>5) is rejected
      const staleNormalized = validateRunCheckpoint({
        ...cp,
        goldenGlowRemainingSec: 0,
        activeGoldenGlowMultiplier: 3,
      });
      expect(staleNormalized?.activeGoldenGlowMultiplier).toBe(1);
      expect(
        validateRunCheckpoint({
          ...cp,
          activeGoldenGlowMultiplier: 9,
        }),
      ).toBeNull();
      // Legacy checkpoints omitting activeGoldenGlowMultiplier fall back to 2x while glowing
      const { activeGoldenGlowMultiplier: _omitted, ...legacyCp } = cp;
      expect(validateRunCheckpoint(legacyCp)?.activeGoldenGlowMultiplier).toBe(
        GOLDEN_GLOW_TUNING.pointMultiplier,
      );

      const restored = new SkiSimulation({
        seed: 42,
        gameMode: 'campaign',
        campaignLevel: 6,
        physicsRuntime: runtime!,
      });
      try {
        expect(restored.restoreFromCheckpoint(cp)).toBe(true);
        expect(restored.getState().goldenGlowRemainingSec).toBeCloseTo(4.5, 5);
        expect(restored.getState().activeGoldenGlowMultiplier).toBe(3);
      } finally {
        restored.dispose();
      }
    } finally {
      sim.dispose();
    }
  });
});
