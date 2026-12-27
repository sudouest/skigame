import { describe, expect, it } from 'vitest';
import { CAMPAIGN_LEVEL_COUNT, getCampaignLevelDef } from '../src/content/campaignLevels';
import { getAllSkiers, getSkierDef } from '../src/content/characters';
import { getAllStages, getStageDef } from '../src/content/stages';
import { FIXED_DT } from '../src/core/fixedLoop';
import { createMutablePlayerIntent } from '../src/sim/contracts';
import { SkiSimulation } from '../src/sim/skiSimulation';
import {
  CAPTURE_GROUPS,
  CAPTURE_SCENARIOS,
  type CaptureGroup,
  type CaptureViewportId,
  filterCaptureScenarios,
} from './captureScenarios';

const VALID_GROUPS = new Set<CaptureGroup>([
  'weather',
  'biomes',
  'action',
  'characters',
  'gates',
  'landmarks',
  'tod',
  'vfx',
  'ui',
  'terrain',
  'bridges',
]);

const VALID_VIEWPORTS = new Set<CaptureViewportId>([
  'desktop',
  'portrait',
  'compact-portrait',
  'short-landscape',
]);

const VALID_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

describe('captureScenarios catalog', () => {
  it('defines unique, kebab-case scenario IDs with non-empty metadata', () => {
    const seenIds = new Set<string>();

    for (const scenario of CAPTURE_SCENARIOS) {
      expect(scenario.id).toMatch(VALID_ID_PATTERN);
      expect(seenIds.has(scenario.id)).toBe(false);
      seenIds.add(scenario.id);

      expect(scenario.title.trim().length).toBeGreaterThan(0);
      expect(scenario.description.trim().length).toBeGreaterThan(0);
    }
  });

  it('uses only valid groups and covers every group at least once', () => {
    expect(CAPTURE_GROUPS.length).toBe(VALID_GROUPS.size);
    const coveredGroups = new Set<CaptureGroup>();

    for (const group of CAPTURE_GROUPS) {
      expect(VALID_GROUPS.has(group)).toBe(true);
    }
    for (const scenario of CAPTURE_SCENARIOS) {
      expect(VALID_GROUPS.has(scenario.group)).toBe(true);
      coveredGroups.add(scenario.group);
    }
    expect(coveredGroups.size).toBe(VALID_GROUPS.size);
  });

  it('references valid viewports, stages, skiers, and campaign levels', () => {
    for (const scenario of CAPTURE_SCENARIOS) {
      if (scenario.viewports) {
        expect(scenario.viewports.length).toBeGreaterThan(0);
        for (const viewport of scenario.viewports) {
          expect(VALID_VIEWPORTS.has(viewport)).toBe(true);
        }
      }

      if (scenario.startStageId !== undefined) {
        expect(getStageDef(scenario.startStageId), scenario.id).toBeDefined();
      }

      if (scenario.skierId !== undefined) {
        expect(getSkierDef(scenario.skierId), scenario.id).toBeDefined();
      }

      if (scenario.campaignLevel !== undefined) {
        expect(Number.isInteger(scenario.campaignLevel), scenario.id).toBe(true);
        expect(scenario.campaignLevel, scenario.id).toBeGreaterThanOrEqual(1);
        expect(scenario.campaignLevel, scenario.id).toBeLessThanOrEqual(CAMPAIGN_LEVEL_COUNT);
        expect(getCampaignLevelDef(scenario.campaignLevel), scenario.id).toBeDefined();
      }

      if (scenario.carriedPresentsCount !== undefined) {
        expect(Number.isInteger(scenario.carriedPresentsCount), scenario.id).toBe(true);
        expect(scenario.carriedPresentsCount, scenario.id).toBeGreaterThanOrEqual(0);
      }

      if (scenario.goldenGlowSec !== undefined) {
        expect(Number.isFinite(scenario.goldenGlowSec), scenario.id).toBe(true);
        expect(scenario.goldenGlowSec, scenario.id).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('covers all playable stages, all skiers, and all key TOD waypoints', () => {
    const stageIdsInBiomes = new Set(
      CAPTURE_SCENARIOS.filter((s) => s.group === 'biomes' && s.startStageId).map(
        (s) => s.startStageId,
      ),
    );
    for (const stage of getAllStages()) {
      expect(stageIdsInBiomes.has(stage.id as never), `missing biome for ${stage.id}`).toBe(true);
    }

    const skierIdsInCharacters = new Set(
      CAPTURE_SCENARIOS.filter((s) => s.group === 'characters' && s.skierId).map((s) => s.skierId),
    );
    for (const skier of getAllSkiers()) {
      expect(
        skierIdsInCharacters.has(skier.id),
        `missing character showcase for ${skier.id}`,
      ).toBe(true);
    }

    const todRatios = new Set(
      CAPTURE_SCENARIOS.filter((s) => s.group === 'tod').map((s) => s.clockElapsedRatio),
    );
    for (const expectedRatio of [0.0, 0.22, 0.44, 0.68, 1.0]) {
      expect(todRatios.has(expectedRatio), `missing TOD waypoint ${expectedRatio}`).toBe(true);
    }
  });

  it('keeps clockElapsedRatio within [0, 1] and strip/warmup/camera specs valid', () => {
    for (const scenario of CAPTURE_SCENARIOS) {
      if (scenario.clockElapsedRatio !== undefined) {
        expect(Number.isFinite(scenario.clockElapsedRatio), scenario.id).toBe(true);
        expect(scenario.clockElapsedRatio, scenario.id).toBeGreaterThanOrEqual(0);
        expect(scenario.clockElapsedRatio, scenario.id).toBeLessThanOrEqual(1);
      }

      if (scenario.strip) {
        expect(Number.isInteger(scenario.strip.frames), scenario.id).toBe(true);
        expect(scenario.strip.frames, scenario.id).toBeGreaterThanOrEqual(2);
        expect(Number.isInteger(scenario.strip.stepTicksBetweenFrames), scenario.id).toBe(true);
        expect(scenario.strip.stepTicksBetweenFrames, scenario.id).toBeGreaterThan(0);
        if (scenario.strip.steer !== undefined) {
          expect(Math.abs(scenario.strip.steer), scenario.id).toBeLessThanOrEqual(1);
        }
      }

      if (scenario.warmupSteps) {
        for (const step of scenario.warmupSteps) {
          expect(Number.isInteger(step.ticks), scenario.id).toBe(true);
          expect(step.ticks, scenario.id).toBeGreaterThan(0);
          if (step.steer !== undefined) {
            expect(Math.abs(step.steer), scenario.id).toBeLessThanOrEqual(1);
          }
        }
      }

      if (scenario.camera) {
        const values = [
          scenario.camera.offsetX,
          scenario.camera.offsetY,
          scenario.camera.offsetZ,
          scenario.camera.lookAtOffsetX,
          scenario.camera.lookAtOffsetY,
          scenario.camera.lookAtOffsetZ,
        ];
        for (const value of values) {
          expect(Number.isFinite(value), scenario.id).toBe(true);
        }
        if (scenario.camera.fovDeg !== undefined) {
          expect(scenario.camera.fovDeg, scenario.id).toBeGreaterThan(10);
          expect(scenario.camera.fovDeg, scenario.id).toBeLessThan(120);
        }
      }
    }
  });

  it('keeps bear encounter on a campaign level with creatures enabled', () => {
    const bear = CAPTURE_SCENARIOS.find((s) => s.id === 'landmark-bear-patrol');
    expect(bear).toBeDefined();
    expect(bear?.campaignLevel).toBeDefined();
    const levelDef = getCampaignLevelDef(bear!.campaignLevel!);
    expect(levelDef?.modifiers.creaturesEnabled).toBe(true);
  });

  it('filters scenarios by id, group, groups, and combined predicates', () => {
    expect(filterCaptureScenarios()).toHaveLength(CAPTURE_SCENARIOS.length);

    const weatherOnly = filterCaptureScenarios({ group: 'weather' });
    expect(weatherOnly.length).toBeGreaterThanOrEqual(5);
    expect(weatherOnly.every((s) => s.group === 'weather')).toBe(true);

    const multiGroup = filterCaptureScenarios({ groups: ['vfx', 'ui'] });
    expect(multiGroup.every((s) => s.group === 'vfx' || s.group === 'ui')).toBe(true);
    expect(multiGroup.some((s) => s.group === 'vfx')).toBe(true);
    expect(multiGroup.some((s) => s.group === 'ui')).toBe(true);

    const byIds = filterCaptureScenarios({ ids: [' tod-day-00 ', 'ui-cover'] });
    expect(byIds.map((s) => s.id)).toEqual(['tod-day-00', 'ui-cover']);

    const intersected = filterCaptureScenarios({
      group: 'tod',
      ids: ['tod-day-00', 'ui-cover'],
    });
    expect(intersected.map((s) => s.id)).toEqual(['tod-day-00']);
  });

  it('keeps weather-parallax-fast-strip upright, grounded, fast, and clear of glow/stumbles', () => {
    const scenario = CAPTURE_SCENARIOS.find((s) => s.id === 'weather-parallax-fast-strip');
    expect(scenario).toBeDefined();
    expect(scenario?.strip).toBeDefined();

    const resetOptions = {
      gameMode: scenario!.gameMode ?? 'endless',
      startStageId: scenario!.startStageId ?? 'blizzard-ridge',
      forkMode: scenario!.forkMode ?? 'lock',
      progressiveDifficulty: false,
      startStationary: true,
    };

    const sim = new SkiSimulation();

    try {
      sim.reset(
        scenario!.seed ?? 4420,
        scenario!.skierId ?? 'skier_jackalope',
        resetOptions as Parameters<SkiSimulation['reset']>[2],
      );
      sim.setAutoTimerEnabled(false);
      sim.setBlizzardEnabled(Boolean(scenario!.blizzardEnabled));

      const intent = createMutablePlayerIntent();
      for (const step of scenario!.warmupSteps ?? []) {
        for (let t = 0; t < step.ticks; t++) {
          intent.steer = step.steer ?? 0;
          intent.pointerSteerDelta = 0;
          intent.brake = Boolean(step.brake);
          intent.brakeAmount = step.brake ? 1.0 : undefined;
          intent.pushOff = Boolean(step.pushOff && t === 0);
          intent.pushOffDir = 0;
          intent.pushOffPower = 0.75;
          sim.step(FIXED_DT, intent);

          const st = sim.getState();
          expect(st.skierState).toBe('skiing');
          expect(st.goldenGlowRemainingSec).toBe(0);
          expect(st.invulnerableTimerSec).toBe(0);
        }
      }

      const strip = scenario!.strip!;
      for (let frame = 0; frame < strip.frames; frame++) {
        if (frame > 0) {
          for (let t = 0; t < strip.stepTicksBetweenFrames; t++) {
            intent.steer = strip.steer ?? 0;
            intent.pointerSteerDelta = 0;
            intent.brake = Boolean(strip.brake);
            intent.brakeAmount = strip.brake ? 1.0 : undefined;
            intent.pushOff = false;
            intent.pushOffDir = 0;
            intent.pushOffPower = 0.75;
            sim.step(FIXED_DT, intent);

            const st = sim.getState();
            expect(st.skierState).toBe('skiing');
            expect(st.goldenGlowRemainingSec).toBe(0);
            expect(st.invulnerableTimerSec).toBe(0);
          }
        }

        const st = sim.getState();
        expect(st.skierState, `frame ${frame}`).toBe('skiing');
        expect(st.currSkier.grounded, `frame ${frame}`).toBe(true);
        expect(st.currSkier.speed, `frame ${frame}`).toBeGreaterThanOrEqual(24);
        expect(st.goldenGlowRemainingSec, `frame ${frame}`).toBe(0);
        expect(st.invulnerableTimerSec, `frame ${frame}`).toBe(0);
      }
    } finally {
      sim.dispose();
    }
  });

  it('spawns a bridge deck for every bridges scenario and crosses cleanly in bridge-crossing-strip', () => {
    const bridgeScenarios = CAPTURE_SCENARIOS.filter((s) => s.group === 'bridges');
    expect(bridgeScenarios.length).toBe(10);

    const sim = new SkiSimulation();
    const intent = createMutablePlayerIntent();
    try {
      for (const scenario of bridgeScenarios) {
        sim.reset(scenario.seed ?? 3072, scenario.skierId ?? 'skier_fox', {
          gameMode: 'endless',
          startStageId: scenario.startStageId ?? 'sunny-blue',
          forkMode: scenario.forkMode ?? 'lock',
          progressiveDifficulty: false,
          startStationary: true,
          terrainExperiment: scenario.terrainExperiment ?? null,
        });
        expect(
          sim.seekFeatureForQA(scenario.seekFeature ?? 'terrain-feature', scenario.targetDistanceOffsetM, {
            stationary: !scenario.warmupSteps?.some((step) => step.pushOff) && !scenario.strip,
          }),
          scenario.id,
        ).toBe(true);
        if (scenario.id === 'terrain-snowbridge-jump') {
          expect(sim.getState().entities.decks.count, scenario.id).toBe(0);
          expect(sim.getState().entities.ramps.count, scenario.id).toBeGreaterThanOrEqual(1);
        } else {
          expect(sim.getState().entities.decks.count, scenario.id).toBeGreaterThanOrEqual(1);
        }

        if (scenario.id === 'bridge-crossing-strip') {
          for (const step of scenario.warmupSteps ?? []) {
            for (let t = 0; t < step.ticks; t++) {
              intent.steer = step.steer ?? 0;
              intent.pointerSteerDelta = 0;
              intent.brake = Boolean(step.brake);
              intent.brakeAmount = step.brake ? 1.0 : undefined;
              intent.pushOff = Boolean(step.pushOff && t === 0);
              intent.pushOffDir = 0;
              intent.pushOffPower = 0.75;
              sim.step(FIXED_DT, intent);
            }
          }

          const strip = scenario.strip!;
          for (let frame = 0; frame < strip.frames; frame++) {
            if (frame > 0) {
              for (let t = 0; t < strip.stepTicksBetweenFrames; t++) {
                intent.steer = strip.steer ?? 0;
                intent.pointerSteerDelta = 0;
                intent.brake = Boolean(strip.brake);
                intent.brakeAmount = strip.brake ? 1.0 : undefined;
                intent.pushOff = false;
                intent.pushOffDir = 0;
                intent.pushOffPower = 0.75;
                sim.step(FIXED_DT, intent);
              }
            }
            const st = sim.getState();
            expect(st.skierState, `frame ${frame}`).toBe('skiing');
            expect(st.currSkier.grounded, `frame ${frame}`).toBe(true);
          }
        }
      }
    } finally {
      sim.dispose();
    }
  });
});
