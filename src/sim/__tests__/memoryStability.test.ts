import { describe, expect, it } from 'vitest';
import { FIXED_DT } from '../../core/fixedLoop';
import { angleDelta, clamp } from '../../core/math';
import { getForceGc, waitForWeakRefCollected } from '../../test/memoryTestUtils';
import { createMutablePlayerIntent } from '../contracts';
import { resolveDefaultPhysicsRuntime } from '../physics/joltRuntime';
import { SkiSimulation } from '../skiSimulation';
import type { TrailSegment } from '../trailSegment';

function getShapeCacheSize(sim: SkiSimulation): number {
  const internals = sim as unknown as {
    contactSolver: { shapeCache?: Map<string, unknown> };
  };
  return internals.contactSolver.shapeCache?.size ?? 0;
}

function captureCurrentAndReset(
  sim: SkiSimulation,
  nextSeed: number,
): { segRef: WeakRef<object>; spineRef: WeakRef<object> } {
  const currSeg = sim.getState().trailWindow.curr as unknown as TrailSegment;
  const segRef = new WeakRef<object>(currSeg);
  const spineRef = new WeakRef<object>(currSeg.spine);
  const intent = createMutablePlayerIntent();
  sim.reset(nextSeed, 'skier_fox', {
    gameMode: 'endless',
    startStageId: 'sunny-blue',
  });
  for (let t = 0; t < 5; t++) {
    sim.savePreviousPoses();
    sim.step(FIXED_DT, intent);
  }
  return { segRef, spineRef };
}

function captureInitialAndAdvancePastPrev(sim: SkiSimulation): {
  segRef: WeakRef<object>;
  advancedSegments: number;
} {
  const startId = sim.getState().trailWindow.curr.id;
  const segRef = new WeakRef<object>(sim.getState().trailWindow.curr);
  const intent = createMutablePlayerIntent();

  for (let tick = 0; tick < 6000; tick++) {
    const st = sim.getState();
    if (st.trailWindow.curr.id >= startId + 3) {
      break;
    }
    const activeSeg =
      st.trailWindow.curr.id === st.surfaceSample.segmentId
        ? st.trailWindow.curr
        : st.trailWindow.nextLeft?.id === st.surfaceSample.segmentId
          ? st.trailWindow.nextLeft
          : st.trailWindow.nextRight?.id === st.surfaceSample.segmentId
            ? st.trailWindow.nextRight
            : st.trailWindow.curr;
    const lookAheadS = clamp(st.surfaceSample.s + 14, 0, activeSeg.length);
    let targetX = activeSeg.sampleSafeX(lookAheadS);
    if (
      activeSeg.id === st.trailWindow.curr.id &&
      activeSeg.fork.hasFork &&
      st.surfaceSample.s > activeSeg.length - 45
    ) {
      targetX = -9.0;
    }
    const downhillYaw = Math.atan2(-st.surfaceSample.tangentX, -st.surfaceSample.tangentZ);
    const latErr = targetX - st.surfaceSample.x;
    const desiredYaw = downhillYaw - clamp(latErr * 0.065, -0.55, 0.55);
    const headingErr = angleDelta(st.currSkier.headingRad, desiredYaw);
    intent.steer = clamp(-headingErr * 2.2, -1, 1);
    sim.savePreviousPoses();
    sim.step(FIXED_DT, intent);
  }

  return {
    segRef,
    advancedSegments: sim.getState().trailWindow.curr.id - startId,
  };
}

describe('Tier 1 Simulation Memory Stability', () => {
  it('holds 0 B WASM delta across live Campaign Goal Village + crevasse bridge reset() cycles without dispose()', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    expect(runtime).not.toBeNull();
    expect(runtime.getActiveWorldSlotCount()).toBe(0);

    const sim = new SkiSimulation({
      seed: 4242,
      skierId: 'skier_fox',
      startStageId: 'sunny-blue',
      physicsRuntime: runtime,
    });
    const intent = createMutablePlayerIntent();
    const goalLevels = [1, 6, 12] as const;

    const runSessionCycle = (cycleIdx: number): void => {
      for (let i = 0; i < goalLevels.length; i++) {
        const lvl = goalLevels[i]!;
        sim.startCampaignLevel(lvl, 'qa');
        expect(sim.jumpToGoalStageForQA()).toBe(true);
        for (let t = 0; t < 60; t++) {
          sim.savePreviousPoses();
          sim.step(FIXED_DT, intent);
        }
        expect(getShapeCacheSize(sim)).toBeLessThanOrEqual(128);
      }

      sim.reset(1000 + cycleIdx, 'skier_fox', {
        gameMode: 'endless',
        startStageId: 'icy-black',
        terrainExperiment: {
          kind: 'crevasse',
          crossing: 'bridge',
          bridgeStyle: cycleIdx % 2 === 0 ? 'suspension' : 'arch',
        },
      });
      for (let t = 0; t < 60; t++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }
      expect(getShapeCacheSize(sim)).toBeLessThanOrEqual(128);

      sim.seekFeatureForQA('terrain-feature');
      for (let t = 0; t < 60; t++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }
      expect(getShapeCacheSize(sim)).toBeLessThanOrEqual(128);

      sim.reset(5000, 'skier_fox', {
        gameMode: 'endless',
        startStageId: 'sunny-blue',
      });
      // sim.reset() clears shapeCache to 0 and immediately runs tick-0 syncWorld() for spawn-area bodies
      expect(getShapeCacheSize(sim)).toBeLessThanOrEqual(8);
    };

    try {
      sim.reset(5000, 'skier_fox', {
        gameMode: 'endless',
        startStageId: 'sunny-blue',
      });
      // Warm up Jolt's internal broadphase/body allocator pools across both bridge styles
      runSessionCycle(0);
      runSessionCycle(1);
      const freeBefore = runtime.getFreeMemory();

      runSessionCycle(2);
      runSessionCycle(3);
      runSessionCycle(4);

      const freeAfter = runtime.getFreeMemory();
      expect(freeBefore - freeAfter).toBe(0);
      expect(getShapeCacheSize(sim)).toBeLessThanOrEqual(8);
    } finally {
      sim.dispose();
    }
    expect(runtime.getActiveWorldSlotCount()).toBe(0);
  });

  it('allows GC to reclaim pruned TrailSegment and TrailSpine graphs after reset() and segment advances', async () => {
    expect(getForceGc()).not.toBeNull();

    const sim = new SkiSimulation({ seed: 777, skierId: 'skier_fox', startStageId: 'sunny-blue' });
    const intent = createMutablePlayerIntent();
    try {
      for (let t = 0; t < 15; t++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }

      // 1. After sim.reset(), neither the old TrailSegment nor its TrailSpine may remain strongly reachable
      const { segRef: resetSegRef, spineRef: resetSpineRef } = captureCurrentAndReset(sim, 888);
      expect(await waitForWeakRefCollected(resetSegRef)).toBe(true);
      expect(await waitForWeakRefCollected(resetSpineRef)).toBe(true);

      // 2. After advancing 3 segments forward, the evicted initial TrailSegment must be reclaimable
      const { segRef: prunedSegRef, advancedSegments } = captureInitialAndAdvancePastPrev(sim);
      expect(advancedSegments).toBeGreaterThanOrEqual(3);
      expect(await waitForWeakRefCollected(prunedSegRef)).toBe(true);
    } finally {
      sim.dispose();
    }
  });
});
