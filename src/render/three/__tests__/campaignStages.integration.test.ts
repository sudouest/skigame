import { describe, expect, it } from 'vitest';
import { OFF_PISTE_THEMES } from '../../../content/offPisteThemes';
import { getStageDef } from '../../../content/stages';
import { EventBus } from '../../../core/eventBus';
import type { SimEvents } from '../../../sim/contracts';
import type { MountainField } from '../../../sim/mountainField';
import { SkiSimulation } from '../../../sim/skiSimulation';
import { ThreeRenderer } from '../index';
import { resolveTrailGateSignSpec } from '../models/trailGateModel';

describe('campaignStages integration', () => {
  it('integrates with SkiSimulation, TrailGateModel, MountainField, and headless ThreeRenderer', () => {
    const ch1Sim = new SkiSimulation({ seed: 42, gameMode: 'campaign', campaignLevel: 1 });
    try {
      const ch1St = ch1Sim.getState();
      expect(ch1St.activeStageId).toBe('meadow-bowl');
      const ch1Sign = resolveTrailGateSignSpec('meadow-cruiser');
      expect(ch1Sign.trailName).toBe('Meadow Run');
      expect(ch1Sign.badgeShape).toBe('square');
    } finally {
      ch1Sim.dispose();
    }

    const ch6Sim = new SkiSimulation({ seed: 42, gameMode: 'campaign', campaignLevel: 6 });
    const bus = new EventBus<SimEvents>();
    const renderer = new ThreeRenderer(null, bus, undefined, { headless: true });
    try {
      const ch6St = ch6Sim.getState();
      expect(ch6St.activeStageId).toBe('gorge-descent');

      ch6Sim.seekFeatureForQA('fork', -20, { stationary: true });
      const tw = ch6Sim.getState().trailWindow;
      const leftDef = getStageDef(tw.nextLeft!.stageId)!;
      const rightDef = getStageDef(tw.nextRight!.stageId)!;
      expect(leftDef.landscape).toEqual(OFF_PISTE_THEMES[5]!.landscape);
      expect(rightDef.landscape).toEqual(OFF_PISTE_THEMES[5]!.landscape);
      expect(leftDef.layout.scenery).toEqual(OFF_PISTE_THEMES[5]!.scenery);
      expect(rightDef.layout.scenery).toEqual(OFF_PISTE_THEMES[5]!.scenery);
      expect(leftDef.weather).toBe(getStageDef(leftDef.baseStageId!)!.weather);
      expect(rightDef.palette).toBe(getStageDef(rightDef.baseStageId!)!.palette);

      const mf = ch6St.mountainField as unknown as MountainField;
      expect(mf.stageIdTable).toHaveLength(38);

      renderer.sync(ch6Sim.getState(), 1, 1 / 60, 4, false);

      ch6Sim.reset(42, undefined, { gameMode: 'endless', startStageId: 'powder-bowl' });
      expect(ch6Sim.getState().activeStageId).toBe('powder-bowl');
      renderer.sync(ch6Sim.getState(), 1, 1 / 60, 4, false);
    } finally {
      renderer.dispose();
      ch6Sim.dispose();
    }
  });
});
