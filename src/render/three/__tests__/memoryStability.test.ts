import { describe, expect, it } from 'vitest';
import { getSelectableSkiers } from '../../../content/characters';
import { getAllStages } from '../../../content/stages';
import { EventBus } from '../../../core/eventBus';
import { FIXED_DT } from '../../../core/fixedLoop';
import { type SimEvents } from '../../../sim/contracts';
import { SkiSimulation } from '../../../sim/skiSimulation';
import { getForceGc, waitForWeakRefCollected } from '../../../test/memoryTestUtils';
import { ThreeRenderer } from '../renderer';

function mountSyncAndDropSim(renderer: ThreeRenderer): {
  fieldRef: WeakRef<object>;
  segRef: WeakRef<object>;
} {
  const sim = new SkiSimulation({ seed: 313, skierId: 'skier_fox', startStageId: 'sunny-blue' });
  const intent = { steer: 0, pointerSteerDelta: 0, brake: false };
  for (let t = 0; t < 15; t++) {
    sim.savePreviousPoses();
    sim.step(FIXED_DT, intent);
  }
  const st = sim.getState();
  renderer.sync(st, 1, FIXED_DT, 50, false);
  renderer.sync(st, 1, FIXED_DT, 50, false);

  const fieldRef = new WeakRef<object>(st.mountainField);
  const segRef = new WeakRef<object>(st.trailWindow.curr);

  sim.dispose();
  renderer.resetForNewRun();
  return { fieldRef, segRef };
}

describe('Tier 1 Renderer Memory Stability', () => {
  it('releases previous MountainField and TrailSegment references on resetForNewRun() while renderer stays alive', async () => {
    expect(getForceGc()).not.toBeNull();
    const bus = new EventBus<SimEvents>();
    const renderer = new ThreeRenderer(null, bus, undefined, { headless: true });

    try {
      const { fieldRef, segRef } = mountSyncAndDropSim(renderer);
      expect(await waitForWeakRefCollected(fieldRef)).toBe(true);
      expect(await waitForWeakRefCollected(segRef)).toBe(true);
      expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);
    } finally {
      renderer.dispose();
    }
    const afterDispose = renderer.getStats().graphics;
    expect(afterDispose.activeObjects).toBe(0);
    expect(afterDispose.activeGeometries).toBe(0);
    expect(afterDispose.activeMaterials).toBe(0);
    expect(afterDispose.activeTextures).toBe(0);
    expect(afterDispose.cachedGeometries).toBe(0);
    expect(afterDispose.cachedMaterials).toBe(0);
    expect(afterDispose.cachedTextures).toBe(0);
  });

  it(
    'plateaus GraphicsTracker active and cached counts across all skiers, stages, and Goal Stages',
    { timeout: 15_000 },
    () => {
    const bus = new EventBus<SimEvents>();
    const renderer = new ThreeRenderer(null, bus, undefined, { headless: true });
    const sim = new SkiSimulation({ seed: 909, skierId: 'skier_fox', startStageId: 'sunny-blue' });
    const skiers = getSelectableSkiers();
    const stages = getAllStages();
    const goalLevels = [1, 6, 12] as const;

    const runCatalogPass = (passSeed: number): void => {
      for (let i = 0; i < skiers.length; i++) {
        sim.reset(passSeed + i, skiers[i]!.id, {
          gameMode: 'endless',
          startStageId: 'sunny-blue',
          progressiveDifficulty: false,
        });
        renderer.resetForNewRun(sim.getState());
        renderer.sync(sim.getState(), 1, FIXED_DT, 50, false);
      }
      for (let i = 0; i < stages.length; i++) {
        sim.reset(passSeed + 100 + i, 'skier_fox', {
          gameMode: 'endless',
          startStageId: stages[i]!.id,
          progressiveDifficulty: false,
        });
        renderer.resetForNewRun(sim.getState());
        renderer.sync(sim.getState(), 1, FIXED_DT, 50, false);
      }
      for (let i = 0; i < goalLevels.length; i++) {
        sim.startCampaignLevel(goalLevels[i]!, 'qa');
        expect(sim.jumpToGoalStageForQA()).toBe(true);
        renderer.resetForNewRun(sim.getState());
        renderer.sync(sim.getState(), 1, FIXED_DT, 50, false);
      }
    };

    try {
      // Pass 1 warms every skier rig, stage sign cache, and Goal Village landmark archetype
      runCatalogPass(1000);
      const stats1 = renderer.getStats().graphics;
      expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);

      // Pass 2 (same catalog seeds) must plateau exactly with zero extra cached or active entries
      runCatalogPass(1000);
      const stats2 = renderer.getStats().graphics;
      expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);
      expect(stats2.cachedGeometries).toBe(stats1.cachedGeometries);
      expect(stats2.cachedMaterials).toBe(stats1.cachedMaterials);
      expect(stats2.cachedTextures).toBe(stats1.cachedTextures);
      expect(stats2.activeObjects).toBe(stats1.activeObjects);
      expect(stats2.activeGeometries).toBe(stats1.activeGeometries);
      expect(stats2.activeMaterials).toBe(stats1.activeMaterials);
      expect(stats2.activeTextures).toBe(stats1.activeTextures);

      // Pass 3 (new seeds) may populate remaining lazy chapter-gate combinations, capped strictly
      runCatalogPass(2000);
      const stats3 = renderer.getStats().graphics;
      expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);
      expect(stats3.cachedGeometries).toBeLessThanOrEqual(stats1.cachedGeometries + 24);
      expect(stats3.activeObjects).toBe(stats1.activeObjects);
    } finally {
      renderer.dispose();
      sim.dispose();
    }
    const afterDispose = renderer.getStats().graphics;
    expect(afterDispose.activeObjects).toBe(0);
    expect(afterDispose.activeGeometries).toBe(0);
    expect(afterDispose.activeMaterials).toBe(0);
    expect(afterDispose.activeTextures).toBe(0);
    expect(afterDispose.cachedGeometries).toBe(0);
    expect(afterDispose.cachedMaterials).toBe(0);
    expect(afterDispose.cachedTextures).toBe(0);
  });
});
