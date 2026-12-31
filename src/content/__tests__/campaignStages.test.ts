import { describe, expect, it } from 'vitest';
import {
  CAMPAIGN_LEVELS,
  DEFAULT_COURIER_REACHABILITY_ENVELOPE,
  resolveBandCourierEnvelope,
} from '../campaignLevels';
import {
  SKIER_BADGER,
  SKIER_FOX,
  SKIER_GNOME,
  SKIER_JACKALOPE,
} from '../characters';
import { getRampDef } from '../hazards';
import { CHAPTER_THEMES, OFF_PISTE_THEMES } from '../offPisteThemes';
import {
  BASE_STAGES,
  CAMPAIGN_STAGES,
  deriveStage,
  getAllRegisteredStages,
  getAllStages,
  getStageDef,
  GOAL_STAGE_ID,
  isValidStageTerrainFeaturesSpec,
  STAGE_ORDER,
  STAGE_POWDER_BOWL,
  STAGES,
} from '../stages';

describe('campaignStages & single-level deriveStage architecture', () => {
  it('keeps Endless Slopes on the 5 base stages while registering all 37 playable + goal stages', () => {
    const endlessStages = getAllStages();
    const registeredStages = getAllRegisteredStages();

    expect(endlessStages).toHaveLength(5);
    expect(endlessStages.map((s) => s.id)).toEqual(STAGE_ORDER);
    expect(BASE_STAGES).toHaveLength(5);
    expect(CAMPAIGN_STAGES).toHaveLength(32);
    expect(registeredStages).toHaveLength(37);
    expect(Object.keys(STAGES)).toHaveLength(37);

    const seenIds = new Set<string>();
    for (const st of registeredStages) {
      expect(seenIds.has(st.id), `duplicate stage id '${st.id}'`).toBe(false);
      seenIds.add(st.id);
      expect(getStageDef(st.id)).toBe(st);
    }

    const goal = getStageDef(GOAL_STAGE_ID);
    expect(goal).toBeDefined();
    expect(seenIds.has(GOAL_STAGE_ID)).toBe(false);
  });

  it('enforces strict depth-1 derivation and leaves base stages untouched', () => {
    const baseSnapshot = JSON.stringify(STAGE_POWDER_BOWL);

    const ch1Ids = new Set(CAMPAIGN_LEVELS[0]!.allowedStageIds);
    const ch1To3Ids = new Set(CAMPAIGN_LEVELS.slice(0, 3).flatMap((lv) => lv.allowedStageIds));

    for (const st of CAMPAIGN_STAGES) {
      expect(st.baseStageId, st.id).toBeDefined();
      expect(STAGE_ORDER).toContain(st.baseStageId);
      const base = getStageDef(st.baseStageId!)!;
      expect(base.baseStageId).toBeUndefined();

      // Base gameplay, weather, and palette references stay intact unless overridden
      expect(st.difficulty).toBe(base.difficulty);
      expect(st.pacingRole).toBe(base.pacingRole);
      expect(st.badge).toBe(base.badge);
      expect({
        ...st.terrain,
        halfWidth: base.terrain.halfWidth,
        narrowPinch: base.terrain.narrowPinch,
        tightTurns: base.terrain.tightTurns,
        icePatchChance: base.terrain.icePatchChance,
      }).toEqual(base.terrain);
      expect(st.terrain.icePatchChance, st.id).toBeGreaterThanOrEqual(0);
      expect(st.terrain.icePatchChance, st.id).toBeLessThanOrEqual(base.terrain.icePatchChance);
      expect(st.terrain.halfWidth[0], st.id).toBeGreaterThanOrEqual(8.5);
      expect(st.terrain.halfWidth[1], st.id).toBeLessThanOrEqual(24);
      expect(st.terrain.halfWidth[1], st.id).toBeGreaterThan(st.terrain.halfWidth[0]);
      expect(st.weather).toBe(base.weather);
      expect(st.palette).toBe(base.palette);
      expect(isValidStageTerrainFeaturesSpec(st.terrainFeatures), st.id).toBe(true);
      if (ch1To3Ids.has(st.id)) {
        expect(st.terrainFeatures?.bankedBermChance, st.id).toBe(
          base.terrainFeatures?.bankedBermChance,
        );
      } else {
        expect(st.terrainFeatures?.bankedBermChance ?? 0, st.id).toBeGreaterThanOrEqual(0.2);
        expect(st.terrainFeatures?.bankedBermChance ?? 0, st.id).toBeLessThanOrEqual(0.7);
        expect(st.layout.obstacles).toBe(base.layout.obstacles);
        expect(st.layout.ramps).toBe(base.layout.ramps);
      }
      expect(st.layout.forkIntervalM).toBe(base.layout.forkIntervalM);
      expect(st.layout.deliveryCadenceM).toBe(base.layout.deliveryCadenceM);
      if (!ch1Ids.has(st.id)) {
        expect(st.layout.presents).toBe(base.layout.presents);
      }
      expect(st.layout.deliveryZones).toBe(base.layout.deliveryZones);
      expect(st.layout.creatures).toBe(base.layout.creatures);
    }

    expect(() =>
      deriveStage(CAMPAIGN_STAGES[0]!, {
        id: 'illegal-grandchild',
        name: 'Illegal',
        shortName: 'Illegal',
        forkTargets: ['powder-bowl', 'sunny-blue'],
      }),
    ).toThrow(/canonical base stage/);

    const overridden = deriveStage(STAGE_POWDER_BOWL, {
      id: 'override-test',
      name: 'Override Test',
      shortName: 'Override',
      forkTargets: ['powder-bowl', 'sunny-blue'],
      terrain: { mogulDensity: 0.85 },
      landscape: {
        right: { archetype: 'canyonWalls', reliefScale: 30, transitionWidth: 16, noiseFrequency: 0.02 },
      },
      weather: { windLateral: 9.0 },
      palette: { cliffColor: '#112233' },
      layout: { scenery: { rockDensity: 0.66 } },
      terrainFeatures: null,
    });
    expect(overridden.baseStageId).toBe('powder-bowl');
    expect(overridden.terrain.mogulDensity).toBe(0.85);
    expect(overridden.landscape.left).toEqual(STAGE_POWDER_BOWL.landscape.left);
    expect(overridden.landscape.right.archetype).toBe('canyonWalls');
    expect(overridden.weather.windLateral).toBe(9.0);
    expect(overridden.palette.cliffColor).toBe('#112233');
    expect(overridden.layout.scenery.rockDensity).toBe(0.66);
    expect(overridden.layout.scenery.offPisteTreeDensity).toBe(
      STAGE_POWDER_BOWL.layout.scenery.offPisteTreeDensity,
    );
    expect(overridden.terrainFeatures).toBeUndefined();
    expect('terrainFeatures' in overridden).toBe(false);
    expect(JSON.stringify(STAGE_POWDER_BOWL)).toBe(baseSnapshot);
  });

  it('wires every campaign level to unique dedicated stages with consistent off-piste scenery and valid invariants', () => {
    const validArchetypes = new Set([
      'rollingHills',
      'alpineBowl',
      'canyonWalls',
      'terracedCliffs',
      'chasm',
    ]);
    const baseIdSet = new Set<string>(STAGE_ORDER);
    const usedCampaignIds = new Set<string>();

    expect(OFF_PISTE_THEMES).toHaveLength(12);

    for (let i = 0; i < CAMPAIGN_LEVELS.length; i++) {
      const level = CAMPAIGN_LEVELS[i]!;
      const theme = OFF_PISTE_THEMES[i]!;
      const allowedSet = new Set(level.allowedStageIds);

      expect(allowedSet.has(level.startStageId), level.id).toBe(true);

      for (const sid of level.allowedStageIds) {
        expect(baseIdSet.has(sid), `${level.id} must not use Endless base stage '${sid}'`).toBe(false);
        expect(usedCampaignIds.has(sid), `stage '${sid}' reused across chapters`).toBe(false);
        usedCampaignIds.add(sid);

        const st = getStageDef(sid)!;
        expect(st, sid).toBeDefined();
        expect(st.shortName.length, `${sid} shortName '${st.shortName}'`).toBeLessThanOrEqual(16);
        expect(st.landscape).toEqual(theme.landscape);
        expect(st.layout.scenery).toEqual(theme.scenery);

        expect(st.forkTargets.length, `${sid} forkTargets`).toBeGreaterThanOrEqual(2);
        for (const ft of st.forkTargets) {
          expect(allowedSet.has(ft), `${sid} fork target '${ft}' outside ${level.id}`).toBe(true);
        }

        const bothChasm =
          st.landscape.left.archetype === 'chasm' && st.landscape.right.archetype === 'chasm';
        expect(bothChasm, `${sid} must keep at least one non-chasm flank`).toBe(false);

        for (const side of [st.landscape.left, st.landscape.right]) {
          expect(validArchetypes.has(side.archetype), sid).toBe(true);
          expect(side.reliefScale).toBeGreaterThan(0);
          expect(side.transitionWidth).toBeGreaterThan(0);
          expect(side.noiseFrequency).toBeGreaterThan(0);
          if (side.archetype === 'chasm') {
            expect(side.chasmWipeoutDepth, sid).toBeGreaterThan(0);
            expect(side.chasmWipeoutDepth!, sid).toBeLessThan(side.reliefScale);
            if (side.farWallOffsetM !== undefined) {
              expect(side.farWallOffsetM, sid).toBeGreaterThan(side.transitionWidth);
            }
          }
        }

        const sc = st.layout.scenery;
        expect(sc.offPisteTreeDensity).toBeGreaterThanOrEqual(0);
        expect(sc.offPisteTreeDensity).toBeLessThanOrEqual(1);
        expect(sc.rockDensity).toBeGreaterThanOrEqual(0);
        expect(sc.rockDensity).toBeLessThanOrEqual(1);
        expect(sc.shrubDensity).toBeGreaterThanOrEqual(0);
        expect(sc.shrubDensity).toBeLessThanOrEqual(1);
        expect(sc.frostedPineChance).toBeGreaterThanOrEqual(0);
        expect(sc.frostedPineChance).toBeLessThanOrEqual(1);
        expect(sc.groundMinRadius).toBeGreaterThan(0);
        expect(sc.canopyMinRadius).toBeGreaterThanOrEqual(sc.groundMinRadius);
      }
    }

    expect(usedCampaignIds.size).toBe(CAMPAIGN_STAGES.length);
  });

  it('restricts campaign crevasses to 3 non-start named stages (Levels 6, 9, 12) while keeping Endless base stages unchanged', () => {
    const expectedCrevasseStages = new Map<string, number>([
      ['gorge-crevasse', 6],
      ['frostbite-crevasse', 9],
      ['summit-crevasse', 12],
    ]);

    const actualCrevasseIds: string[] = [];
    for (const st of CAMPAIGN_STAGES) {
      const wCrevasse = st.terrainFeatures?.macroFeatureWeights?.crevasse ?? 0;
      if (expectedCrevasseStages.has(st.id)) {
        actualCrevasseIds.push(st.id);
        const levelNumber = expectedCrevasseStages.get(st.id)!;
        const level = CAMPAIGN_LEVELS[levelNumber - 1]!;
        expect(level.allowedStageIds, st.id).toContain(st.id);
        expect(level.startStageId, st.id).not.toBe(st.id);
        expect(st.name, st.id).toContain('Crevasse');
        expect(st.shortName, st.id).toContain('Crevasse');
        expect(st.shortName.length, st.id).toBeLessThanOrEqual(16);
        const mw = st.terrainFeatures?.macroFeatureWeights;
        expect(mw?.crevasse, st.id).toBe(1);
        expect(mw?.none ?? 0, st.id).toBe(0);
        expect(mw?.islandDivider ?? 0, st.id).toBe(0);
        expect(mw?.halfpipe ?? 0, st.id).toBe(0);
        expect(mw?.sideSpur ?? 0, st.id).toBe(0);
      } else {
        expect(wCrevasse, `${st.id} must have zero crevasse weight`).toBe(0);
      }
    }

    expect(actualCrevasseIds.sort()).toEqual(Array.from(expectedCrevasseStages.keys()).sort());
    expect(
      BASE_STAGES.filter((s) => (s.terrainFeatures?.macroFeatureWeights?.crevasse ?? 0) > 0),
    ).toHaveLength(4);
  });

  it('maintains strong adjacent chapter-to-chapter off-piste landscape and decoration variety', () => {
    for (let i = 0; i < OFF_PISTE_THEMES.length - 1; i++) {
      const a = OFF_PISTE_THEMES[i]!;
      const b = OFF_PISTE_THEMES[i + 1]!;

      const flankA = `${a.landscape.left.archetype}|${a.landscape.right.archetype}`;
      const flankB = `${b.landscape.left.archetype}|${b.landscape.right.archetype}`;
      expect(flankA, `Ch ${i + 1} vs ${i + 2} landscape`).not.toBe(flankB);

      const treeDiff = Math.abs(a.scenery.offPisteTreeDensity - b.scenery.offPisteTreeDensity);
      const rockDiff = Math.abs(a.scenery.rockDensity - b.scenery.rockDensity);
      const frostDiff = Math.abs(a.scenery.frostedPineChance - b.scenery.frostedPineChance);
      const styleDiff = a.scenery.rockStyle !== b.scenery.rockStyle;
      expect(
        treeDiff >= 0.18 || rockDiff >= 0.18 || frostDiff >= 0.25 || styleDiff,
        `Ch ${i + 1} vs ${i + 2} scenery separation`,
      ).toBe(true);
    }
  });

  it('varies entry and stage corridor widths across chapters without level-wide extraHalfWidthM inflation', () => {
    for (const level of CAMPAIGN_LEVELS) {
      expect(level.modifiers.extraHalfWidthM, level.id).toBe(0);
      expect(level.entryHalfWidthM, `${level.id} entryHalfWidthM`).toBeDefined();
      expect(Number.isFinite(level.entryHalfWidthM!), level.id).toBe(true);
      expect(level.entryHalfWidthM!, level.id).toBeGreaterThanOrEqual(8.5);
      expect(level.entryHalfWidthM!, level.id).toBeLessThanOrEqual(24);
    }

    // Level 1: all wide (entry + allowed stages)
    const lv1 = CAMPAIGN_LEVELS[0]!;
    expect(lv1.entryHalfWidthM!).toBeGreaterThanOrEqual(18);
    for (const sid of lv1.allowedStageIds) {
      expect(getStageDef(sid)!.terrain.halfWidth[0], sid).toBeGreaterThanOrEqual(15);
    }

    // Level 2: narrow entry, narrow startStageId, one wide stage and one narrow stage
    const lv2 = CAMPAIGN_LEVELS[1]!;
    expect(lv2.entryHalfWidthM!).toBeLessThanOrEqual(11);
    expect(lv2.startStageId).toBe('pinecrest-trail');
    const lv2Stages = lv2.allowedStageIds.map((sid) => getStageDef(sid)!);
    expect(lv2Stages.filter((s) => s.terrain.halfWidth[0] >= 15)).toHaveLength(1);
    expect(lv2Stages.filter((s) => s.terrain.halfWidth[1] <= 12)).toHaveLength(1);

    // Levels 3 and 9: all narrow (entry + all allowed stages)
    for (const lvNum of [3, 9]) {
      const lv = CAMPAIGN_LEVELS[lvNum - 1]!;
      expect(lv.entryHalfWidthM!, lv.id).toBeLessThanOrEqual(11);
      for (const sid of lv.allowedStageIds) {
        expect(getStageDef(sid)!.terrain.halfWidth[1], sid).toBeLessThanOrEqual(12);
      }
    }

    // Chapters 7-12 include >= 6 wide stages and >= 2 wide black-difficulty stages
    const lateStages = CAMPAIGN_LEVELS.slice(6).flatMap((lv) =>
      lv.allowedStageIds.map((sid) => getStageDef(sid)!),
    );
    const lateWide = lateStages.filter((s) => s.terrain.halfWidth[0] >= 15);
    const lateWideBlack = lateWide.filter((s) => s.difficulty === 'black');
    expect(lateWide.length).toBeGreaterThanOrEqual(6);
    expect(lateWideBlack.length).toBeGreaterThanOrEqual(2);
  });

  it('restricts narrowPinch to the 6 approved green/blue non-chasm non-crevasse stages with valid bounds', () => {
    const expectedPinchedIds = [
      'alpine-spire',
      'cedar-gully',
      'gorge-descent',
      'pinecrest-trail',
      'sunlit-basin',
      'sunlit-valley',
    ];
    for (const base of BASE_STAGES) {
      expect(base.terrain.narrowPinch, base.id).toBeUndefined();
    }

    const actualPinchedIds: string[] = [];
    for (const st of CAMPAIGN_STAGES) {
      const pinch = st.terrain.narrowPinch;
      if (!pinch) continue;
      actualPinchedIds.push(st.id);
      expect(st.difficulty, st.id).not.toBe('black');
      expect(st.landscape.left.archetype, st.id).not.toBe('chasm');
      expect(st.landscape.right.archetype, st.id).not.toBe('chasm');
      expect(st.terrainFeatures?.macroFeatureWeights?.crevasse ?? 0, st.id).toBe(0);
      expect(pinch.minHalfWidth[0], st.id).toBeGreaterThanOrEqual(2.8);
      expect(pinch.minHalfWidth[1], st.id).toBeLessThanOrEqual(4.0);
      expect(pinch.minHalfWidth[1], st.id).toBeGreaterThanOrEqual(pinch.minHalfWidth[0]);
      expect(pinch.minHalfWidth[1], st.id).toBeLessThan(st.terrain.halfWidth[0]);
      expect(pinch.spanM[0], st.id).toBeGreaterThanOrEqual(65);
      expect(pinch.spanM[1], st.id).toBeGreaterThanOrEqual(pinch.spanM[0]);
      expect(pinch.countRange[0], st.id).toBeGreaterThanOrEqual(1);
      expect(pinch.countRange[1], st.id).toBeLessThanOrEqual(2);
      expect(pinch.countRange[1], st.id).toBeGreaterThanOrEqual(pinch.countRange[0]);
      expect(pinch.rampM, st.id).toBeGreaterThan(0);
    }

    expect(actualPinchedIds.sort()).toEqual(expectedPinchedIds);
  });

  it('binds CampaignLevelDef.theme, layers open palette/weather dials, and preserves ref identity when omitted', () => {
    expect(CHAPTER_THEMES).toBe(OFF_PISTE_THEMES);
    expect(CHAPTER_THEMES).toHaveLength(12);

    for (let i = 0; i < CAMPAIGN_LEVELS.length; i++) {
      const level = CAMPAIGN_LEVELS[i]!;
      expect(level.theme, level.id).toBe(OFF_PISTE_THEMES[i]!);
      for (const sid of level.allowedStageIds) {
        const st = getStageDef(sid)!;
        expect(st.landscape, sid).toEqual(level.theme.landscape);
        expect(st.layout.scenery, sid).toEqual(level.theme.scenery);
      }
    }

    const base = STAGE_POWDER_BOWL;
    const themeWithDials = {
      ...OFF_PISTE_THEMES[0]!,
      palette: { cliffColor: '#111111', skyTop: '#223344' },
      weather: { windLateral: 6.5, fogMinDist: 150 },
    };

    const themed = deriveStage(base, {
      id: 'themed-dials-test',
      name: 'Themed Dials',
      shortName: 'Themed',
      chapterTheme: themeWithDials,
      forkTargets: ['powder-bowl', 'sunny-blue'],
    });
    expect(themed.palette.cliffColor).toBe('#111111');
    expect(themed.palette.skyTop).toBe('#223344');
    expect(themed.palette.snowColor).toBe(base.palette.snowColor);
    expect(themed.weather.windLateral).toBe(6.5);
    expect(themed.weather.fogMinDist).toBe(150);
    expect(themed.weather.snowParticleCount).toBe(base.weather.snowParticleCount);

    const specOverridesTheme = deriveStage(base, {
      id: 'themed-override-test',
      name: 'Themed Override',
      shortName: 'Override',
      chapterTheme: themeWithDials,
      palette: { skyTop: '#abcdef' },
      weather: { windLateral: 9.0 },
      forkTargets: ['powder-bowl', 'sunny-blue'],
    });
    expect(specOverridesTheme.palette.cliffColor).toBe('#111111');
    expect(specOverridesTheme.palette.skyTop).toBe('#abcdef');
    expect(specOverridesTheme.weather.windLateral).toBe(9.0);
    expect(specOverridesTheme.weather.fogMinDist).toBe(150);

    const untouched = deriveStage(base, {
      id: 'untouched-dials-test',
      name: 'Untouched Dials',
      shortName: 'Untouched',
      chapterTheme: OFF_PISTE_THEMES[0]!,
      forkTargets: ['powder-bowl', 'sunny-blue'],
    });
    expect(untouched.palette).toBe(base.palette);
    expect(untouched.weather).toBe(base.weather);
  });

  it('caches band-calibrated courier reachability envelopes with Jackalope runout ceiling', () => {
    const endlessEnv = resolveBandCourierEnvelope(undefined);
    expect(endlessEnv).toBe(DEFAULT_COURIER_REACHABILITY_ENVELOPE);
    expect(endlessEnv.minSkier).toBe(SKIER_BADGER);
    expect(endlessEnv.maxSkier).toBe(SKIER_JACKALOPE);

    const badgerEnv = resolveBandCourierEnvelope('skier_badger');
    const gnomeEnv = resolveBandCourierEnvelope('skier_gnome');
    const foxEnv = resolveBandCourierEnvelope('skier_fox');
    const jackEnv = resolveBandCourierEnvelope('skier_jackalope');

    expect(badgerEnv).toBe(DEFAULT_COURIER_REACHABILITY_ENVELOPE);
    expect(gnomeEnv.minSkier).toBe(SKIER_GNOME);
    expect(gnomeEnv.maxSkier).toBe(SKIER_JACKALOPE);
    expect(foxEnv.minSkier).toBe(SKIER_FOX);
    expect(foxEnv.maxSkier).toBe(SKIER_JACKALOPE);
    expect(jackEnv.minSkier).toBe(SKIER_JACKALOPE);
    expect(jackEnv.maxSkier).toBe(SKIER_JACKALOPE);

    // Cached reference stability (zero per-call allocations)
    expect(resolveBandCourierEnvelope('skier_gnome')).toBe(gnomeEnv);
    expect(resolveBandCourierEnvelope('skier_fox')).toBe(foxEnv);
    expect(resolveBandCourierEnvelope('skier_jackalope')).toBe(jackEnv);
    expect(resolveBandCourierEnvelope('unknown_skier')).toBe(DEFAULT_COURIER_REACHABILITY_ENVELOPE);
  });

  it('enforces staged Campaign hazard and feature onboarding across Chapters 1-9', () => {
    const hasSteepRamp = (stageId: string): boolean =>
      (getStageDef(stageId)!.layout.ramps ?? []).some(
        (rule) => rule.weight > 0 && getRampDef(rule.rampId)?.tier === 'steep',
      );
    const hasObstacle = (stageId: string, targetId: string): boolean =>
      getStageDef(stageId)!.layout.obstacles.some(
        (rule) => rule.weight > 0 && rule.targetId === targetId,
      );
    const sumWeights = (weights: readonly { readonly weight: number }[] | undefined): number =>
      (weights ?? []).reduce((acc, item) => acc + item.weight, 0);

    // Ch 1: snow-only, no boulder_large, no steep ramps, no islandDivider/sideSpur, berms stay active
    for (const sid of CAMPAIGN_LEVELS[0]!.allowedStageIds) {
      const st = getStageDef(sid)!;
      expect(hasObstacle(sid, 'boulder_large'), sid).toBe(false);
      expect(sumWeights(st.layout.obstacles), sid).toBeCloseTo(1, 6);
      expect(st.terrain.icePatchChance, sid).toBe(0);
      expect(hasSteepRamp(sid), sid).toBe(false);
      expect(sumWeights(st.layout.ramps), sid).toBeCloseTo(1, 6);
      expect(st.terrainFeatures?.macroFeatureWeights?.islandDivider ?? 0, sid).toBe(0);
      expect(st.terrainFeatures?.macroFeatureWeights?.sideSpur ?? 0, sid).toBe(0);
      expect(st.terrainFeatures?.bankedBermChance ?? 0, sid).toBeGreaterThan(0);
      expect(sumWeights(st.layout.presents), sid).toBeCloseTo(1, 6);
      const rareW = st.layout.presents.find((r) => r.targetId === 'gift_rare')?.weight ?? 0;
      const deluxeW = st.layout.presents.find((r) => r.targetId === 'gift_deluxe')?.weight ?? 0;
      expect(deluxeW, sid).toBeLessThan(rareW);
    }

    // Ch 2: boulder_large, islandDivider, and powderGully sideSpurs debut; still no ice, bears, steep ramps, or treeHalfpipe
    expect(CAMPAIGN_LEVELS[1]!.modifiers.creaturesEnabled).toBe(false);
    for (const sid of CAMPAIGN_LEVELS[1]!.allowedStageIds) {
      const st = getStageDef(sid)!;
      expect(hasObstacle(sid, 'boulder_large'), sid).toBe(true);
      expect(st.terrainFeatures?.macroFeatureWeights?.islandDivider ?? 0, sid).toBeGreaterThan(0);
      expect(st.terrainFeatures?.macroFeatureWeights?.sideSpur ?? 0, sid).toBeGreaterThan(0);
      expect(st.terrainFeatures?.sideSpurThemeWeights?.powderGully ?? 0, sid).toBeGreaterThan(0);
      expect(st.terrainFeatures?.sideSpurThemeWeights?.treeHalfpipe ?? 0, sid).toBe(0);
      expect(st.terrain.icePatchChance, sid).toBe(0);
      expect(hasSteepRamp(sid), sid).toBe(false);
      expect(sumWeights(st.layout.ramps), sid).toBeCloseTo(1, 6);
    }

    // Ch 3: bears + ice + tight turns on valley/cut (basin breather stays non-tight); no steep ramps or treeHalfpipe yet
    expect(CAMPAIGN_LEVELS[2]!.modifiers.creaturesEnabled).toBe(true);
    for (const sid of CAMPAIGN_LEVELS[2]!.allowedStageIds) {
      const st = getStageDef(sid)!;
      expect(st.terrain.icePatchChance, sid).toBeGreaterThan(0);
      expect(st.terrainFeatures?.sideSpurThemeWeights?.treeHalfpipe ?? 0, sid).toBe(0);
      expect(hasSteepRamp(sid), sid).toBe(false);
      expect(sumWeights(st.layout.ramps), sid).toBeCloseTo(1, 6);
    }
    expect(getStageDef('sunlit-basin')!.terrain.tightTurns).toBeUndefined();
    expect(getStageDef('sunlit-valley')!.terrain.tightTurns).toBeDefined();
    expect(getStageDef('sunlit-cut')!.terrain.tightTurns).toBeDefined();

    // Ch 4-12: steep ramps active everywhere; treeHalfpipe active on all non-crevasse stages
    for (const level of CAMPAIGN_LEVELS.slice(3)) {
      for (const sid of level.allowedStageIds) {
        const st = getStageDef(sid)!;
        expect(hasSteepRamp(sid), sid).toBe(true);
        const isGuaranteedCrevasse =
          (st.terrainFeatures?.macroFeatureWeights?.crevasse ?? 0) >= 0.99;
        if (!isGuaranteedCrevasse) {
          expect(st.terrainFeatures?.sideSpurThemeWeights?.treeHalfpipe ?? 0, sid).toBeGreaterThan(
            0,
          );
        }
      }
    }

    // Crevasse crossing policy: Ch 6 bridge-only; Ch 9 & Ch 12 allow bridges + jumps
    expect(getStageDef('gorge-crevasse')!.terrainFeatures?.crevasseCrossing).toBe('bridgeOnly');
    expect(getStageDef('frostbite-crevasse')!.terrainFeatures?.crevasseCrossing).not.toBe(
      'bridgeOnly',
    );
    expect(getStageDef('summit-crevasse')!.terrainFeatures?.crevasseCrossing).not.toBe(
      'bridgeOnly',
    );

    // Endless base stages stay completely untouched
    for (const base of BASE_STAGES) {
      expect(hasObstacle(base.id, 'boulder_large'), base.id).toBe(true);
      expect(hasSteepRamp(base.id), base.id).toBe(true);
      expect(base.terrainFeatures?.sideSpurThemeWeights?.treeHalfpipe ?? 0, base.id).toBeGreaterThan(
        0,
      );
      expect(base.terrainFeatures?.crevasseCrossing, base.id).toBeUndefined();
    }

    // Validator checks for crevasseCrossing
    expect(isValidStageTerrainFeaturesSpec({ crevasseCrossing: 'any' })).toBe(true);
    expect(isValidStageTerrainFeaturesSpec({ crevasseCrossing: 'bridgeOnly' })).toBe(true);
    expect(
      isValidStageTerrainFeaturesSpec({
        crevasseCrossing: 'jumpOnly' as unknown as 'any',
      }),
    ).toBe(false);
  });

  it('maintains distinct back-half structural feature contrast across adjacent Chapters 4-12', () => {
    for (let idx = 3; idx < CAMPAIGN_LEVELS.length - 1; idx++) {
      const aLv = CAMPAIGN_LEVELS[idx]!;
      const bLv = CAMPAIGN_LEVELS[idx + 1]!;
      const aTf = getStageDef(aLv.startStageId)!.terrainFeatures!;
      const bTf = getStageDef(bLv.startStageId)!.terrainFeatures!;

      const divDiff = Math.abs(
        (aTf.macroFeatureWeights?.islandDivider ?? 0) -
          (bTf.macroFeatureWeights?.islandDivider ?? 0),
      );
      const spurDiff = Math.abs(
        (aTf.macroFeatureWeights?.sideSpur ?? 0) - (bTf.macroFeatureWeights?.sideSpur ?? 0),
      );
      const bermDiff = Math.abs((aTf.bankedBermChance ?? 0) - (bTf.bankedBermChance ?? 0));
      const pipeDiff = Math.abs(
        (aTf.sideSpurThemeWeights?.treeHalfpipe ?? 0) -
          (bTf.sideSpurThemeWeights?.treeHalfpipe ?? 0),
      );
      expect(
        divDiff >= 0.15 || spurDiff >= 0.15 || bermDiff >= 0.2 || pipeDiff >= 0.2,
        `Ch ${aLv.levelNumber} vs ${bLv.levelNumber} structural contrast`,
      ).toBe(true);
    }

    // Choice B1: alpine-spire (Ch 7) is pinched; all Ch 8-12 chasm chapters remain pinch-free
    expect(getStageDef('alpine-spire')!.terrain.narrowPinch).toBeDefined();
    for (const lv of CAMPAIGN_LEVELS.slice(7)) {
      for (const sid of lv.allowedStageIds) {
        expect(getStageDef(sid)!.terrain.narrowPinch, sid).toBeUndefined();
      }
    }

    // Endless Slopes base stages stay untouched
    for (const base of BASE_STAGES) {
      expect(base.terrain.narrowPinch, base.id).toBeUndefined();
      expect(base.terrainFeatures?.bankedBermChance ?? 0, base.id).toBeLessThanOrEqual(0.4);
    }
  });
});
