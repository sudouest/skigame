import { describe, expect, it } from 'vitest';
import { getSelectableSkiers } from '../../../content/characters';
import { getAllStages } from '../../../content/stages';
import { EventBus } from '../../../core/eventBus';
import { FIXED_DT } from '../../../core/fixedLoop';
import { angleDelta, clamp } from '../../../core/math';
import { createMutablePlayerIntent, type SimEvents } from '../../../sim/contracts';
import { resolveDefaultPhysicsRuntime } from '../../../sim/physics/joltRuntime';
import { SkiSimulation } from '../../../sim/skiSimulation';
import { getForceGc, sampleHeapUsedBytes } from '../../../test/memoryTestUtils';
import { ThreeRenderer } from '../renderer';

const MIB = 1024 * 1024;

describe('Tier 2 Heap-Slope, WASM & GPU Memory Stability Soak', () => {
  it(
    'keeps V8 heap, Jolt WASM free memory, and active GPU counts bounded across a 10 km Endless + headless render soak',
    { timeout: 60_000 },
    async () => {
      expect(getForceGc()).not.toBeNull();
      const runtime = resolveDefaultPhysicsRuntime()!;
      expect(runtime).not.toBeNull();

      const bus = new EventBus<SimEvents>();
      const renderer = new ThreeRenderer(null, bus, undefined, { headless: true });
      const sim = new SkiSimulation({
        seed: 2027,
        skierId: 'skier_fox',
        physicsRuntime: runtime,
      });
      const intent = createMutablePlayerIntent();
      let forkCount = 0;
      sim.eventBus.on('FORK_ENTERED', () => {
        forkCount++;
      });

      let heapWarmup: number | null = null;
      let heapMid: number | null = null;
      let wasmWarmup = 0;
      let gpuWarmup = renderer.getStats().graphics;

      try {
        for (let tick = 0; tick < 45_000; tick++) {
          const st = sim.getState();
          if (st.distanceM >= 10_000) break;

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
            targetX = forkCount % 2 === 1 ? 9.0 : -9.0;
          }

          const downhillYaw = Math.atan2(-st.surfaceSample.tangentX, -st.surfaceSample.tangentZ);
          const latErr = targetX - st.surfaceSample.x;
          const desiredYaw = downhillYaw - clamp(latErr * 0.065, -0.55, 0.55);
          const headingErr = angleDelta(st.currSkier.headingRad, desiredYaw);
          intent.steer = clamp(-headingErr * 2.2, -1, 1);

          sim.savePreviousPoses();
          sim.step(FIXED_DT, intent);

          const post = sim.getState();
          if ((tick & 7) === 0) {
            renderer.sync(post, 1, FIXED_DT * 8, 2.0, false);
          }

          if (heapWarmup === null && post.distanceM >= 2_000) {
            heapWarmup = await sampleHeapUsedBytes();
            wasmWarmup = runtime.getFreeMemory();
            gpuWarmup = renderer.getStats().graphics;
          } else if (heapMid === null && post.distanceM >= 6_000) {
            heapMid = await sampleHeapUsedBytes();
          }
        }

        const finalState = sim.getState();
        expect(finalState.distanceM).toBeGreaterThanOrEqual(10_000);
        expect(heapWarmup).not.toBeNull();
        expect(heapMid).not.toBeNull();

        const heapEnd = await sampleHeapUsedBytes();
        const wasmEnd = runtime.getFreeMemory();
        const gpuEnd = renderer.getStats().graphics;

        expect(heapEnd - heapWarmup!).toBeLessThan(12 * MIB);
        expect(heapEnd - heapMid!).toBeLessThan(8 * MIB);
        expect(wasmWarmup - wasmEnd).toBeLessThanOrEqual(64 * 1024);
        expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);
        expect(gpuEnd.activeObjects).toBeLessThanOrEqual(gpuWarmup.activeObjects + 8);
        expect(gpuEnd.activeTextures).toBeLessThanOrEqual(gpuWarmup.activeTextures + 8);
      } finally {
        renderer.dispose();
        sim.dispose();
      }
      expect(runtime.getActiveWorldSlotCount()).toBe(0);
      const disposedStats = renderer.getStats().graphics;
      expect(disposedStats.activeObjects).toBe(0);
      expect(disposedStats.activeGeometries).toBe(0);
      expect(disposedStats.activeMaterials).toBe(0);
      expect(disposedStats.activeTextures).toBe(0);
      expect(disposedStats.cachedGeometries).toBe(0);
      expect(disposedStats.cachedMaterials).toBe(0);
      expect(disposedStats.cachedTextures).toBe(0);
    },
  );

  it(
    'keeps V8 heap bounded, WASM delta at 0 B, and cached GPU counts flat across 20+ live reset/Goal/stage/skier cycles',
    { timeout: 60_000 },
    async () => {
      expect(getForceGc()).not.toBeNull();
      const runtime = resolveDefaultPhysicsRuntime()!;
      expect(runtime).not.toBeNull();

      const bus = new EventBus<SimEvents>();
      const renderer = new ThreeRenderer(null, bus, undefined, { headless: true });
      const sim = new SkiSimulation({
        seed: 1000,
        skierId: 'skier_fox',
        startStageId: 'sunny-blue',
        physicsRuntime: runtime,
      });
      const intent = createMutablePlayerIntent();
      const skiers = getSelectableSkiers();
      const stages = getAllStages();

      const stepAndSync = (ticks = 20, syncEvery = 5): void => {
        for (let t = 0; t < ticks; t++) {
          sim.savePreviousPoses();
          sim.step(FIXED_DT, intent);
          if (t % syncEvery === 0) {
            renderer.sync(sim.getState(), 1, FIXED_DT * syncEvery, 50, false);
          }
        }
      };

      const resetToBaseline = (): void => {
        sim.reset(1000, 'skier_fox', {
          gameMode: 'endless',
          startStageId: 'sunny-blue',
        });
        renderer.resetForNewRun(sim.getState());
        renderer.sync(sim.getState(), 1, FIXED_DT, 50, false);
      };

      const runMixedCycle = (cycle: number): void => {
        const skier = skiers[cycle % skiers.length]!;
        if (cycle % 2 === 0) {
          const lvl = ((cycle / 2 - 1) % 12) + 1;
          sim.setSkier(skier.id);
          sim.startCampaignLevel(lvl, 'qa');
          expect(sim.jumpToGoalStageForQA()).toBe(true);
        } else {
          const stage = stages[cycle % stages.length]!;
          sim.reset(2000 + cycle, skier.id, {
            gameMode: 'endless',
            startStageId: stage.id,
            terrainExperiment:
              cycle % 4 === 1
                ? {
                    kind: 'crevasse',
                    crossing: 'bridge',
                    bridgeStyle: cycle % 8 === 1 ? 'suspension' : 'arch',
                  }
                : null,
          });
        }
        renderer.resetForNewRun(sim.getState());
        stepAndSync(20, 5);
      };

      try {
        // Warm up every skier, stage, and Goal Village cache across all 12 chapter archetypes
        for (let i = 0; i < skiers.length; i++) {
          sim.reset(300 + i, skiers[i]!.id, {
            gameMode: 'endless',
            startStageId: 'sunny-blue',
          });
          renderer.resetForNewRun(sim.getState());
          stepAndSync(10, 5);
        }
        for (let i = 0; i < stages.length; i++) {
          sim.reset(400 + i, 'skier_fox', {
            gameMode: 'endless',
            startStageId: stages[i]!.id,
          });
          renderer.resetForNewRun(sim.getState());
          stepAndSync(10, 5);
        }
        for (let lvl = 1; lvl <= 12; lvl++) {
          sim.startCampaignLevel(lvl, 'qa');
          expect(sim.jumpToGoalStageForQA()).toBe(true);
          renderer.resetForNewRun(sim.getState());
          stepAndSync(10, 5);
        }
        // Jolt's CharacterVirtual::mActiveContacts array grows monotonically to the peak
        // simultaneous contact count (e.g., 16 contacts on lvl 6). Warm up one full mixed
        // pass so allocator capacity reaches steady state before asserting exact 0 B delta.
        for (let cycle = 1; cycle <= 20; cycle++) {
          runMixedCycle(cycle);
        }

        resetToBaseline();
        const heapWarmup = await sampleHeapUsedBytes();
        const wasmWarmup = runtime.getFreeMemory();
        const gpuWarmup = renderer.getStats().graphics;

        let heapMid = 0;
        let wasmMid = 0;
        for (let cycle = 1; cycle <= 20; cycle++) {
          runMixedCycle(cycle);

          if (cycle === 10) {
            resetToBaseline();
            heapMid = await sampleHeapUsedBytes();
            wasmMid = runtime.getFreeMemory();
          }
        }

        resetToBaseline();
        const heapEnd = await sampleHeapUsedBytes();
        const wasmEnd = runtime.getFreeMemory();
        const gpuEnd = renderer.getStats().graphics;

        expect(heapEnd - heapWarmup).toBeLessThan(10 * MIB);
        expect(heapEnd - heapMid).toBeLessThan(6 * MIB);
        expect(wasmWarmup - wasmEnd).toBe(0);
        expect(wasmMid - wasmEnd).toBe(0);
        expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);
        expect(gpuEnd.cachedGeometries).toBeLessThanOrEqual(gpuWarmup.cachedGeometries + 24);
        expect(gpuEnd.cachedMaterials).toBeLessThanOrEqual(gpuWarmup.cachedMaterials + 24);
        expect(gpuEnd.cachedTextures).toBeLessThanOrEqual(gpuWarmup.cachedTextures + 24);
      } finally {
        renderer.dispose();
        sim.dispose();
      }
      expect(runtime.getActiveWorldSlotCount()).toBe(0);
      const disposedStats = renderer.getStats().graphics;
      expect(disposedStats.activeObjects).toBe(0);
      expect(disposedStats.activeGeometries).toBe(0);
      expect(disposedStats.activeMaterials).toBe(0);
      expect(disposedStats.activeTextures).toBe(0);
      expect(disposedStats.cachedGeometries).toBe(0);
      expect(disposedStats.cachedMaterials).toBe(0);
      expect(disposedStats.cachedTextures).toBe(0);
    },
  );
});
