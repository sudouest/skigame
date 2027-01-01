import { describe, expect, it } from 'vitest';
import {
  applySceneryVariantProportions,
  CAMERA_CANOPY_CLEARANCE_SPECS,
  CAMERA_FRAMING_TUNING,
  CHARACTER_SCALE_TUNING,
  computeGateCameraClearHeightM,
  computeGateHalfSpanM,
  computeOffPisteRockRenderedHeight,
  CREATURES,
  classifyForkPair,
  DEFAULT_GAMEPLAY_TUNING,
  DEFAULT_SCENERY_TIER_RULES,
  DEFAULT_SKIER_ID,
  DEFAULT_VISIBILITY_TUNING,
  DELIVERY_ZONES,
  evaluateStageDifficultyScore,
  FOLK_AFRAME_COLLIDER,
  FOLK_LOG_COLLIDER,
  FORK_REWARD_TUNING,
  FROSTED_TREE_VARIANT_PROPORTIONS,
  GATE_CLEARANCE_SPECS,
  GATE_UPRIGHT_COLLIDER_SPECS,
  GOLDEN_GLOW_TUNING,
  GREEN_TREE_VARIANT_PROPORTIONS,
  HAZARDS,
  LANTERN_POST_COLLIDER,
  LEGACY_CAMERA_FRAMING_TUNING,
  OFF_PISTE_COLLISION_PISTE_WEIGHT_MAX,
  OFF_PISTE_MAX_COLLIDER_RADIUS_M,
  OUTLINE_VISIBILITY_TUNING,
  PORTRAIT_FOV_TUNING,
  PRESENT_COMMON,
  PRESENT_TIERS,
  PRESENTS,
  PROGRESSIVE_DIFFICULTY_TUNING,
  RAMPS,
  RAMP_GENTLE,
  RAMP_STANDARD,
  RAMP_STEEP,
  RECOVERY_AND_RESCUE_TUNING,
  resolveHazardCameraEnvelope,
  resolveOffPisteImpactSpec,
  resolveOffPisteSceneryCollider,
  SCENERY_SPAWN_SPECS,
  SHRUB_VARIANT_PROPORTIONS,
  SKIER_ORDER,
  SKIERS,
  SKI_FEEL_TUNING,
  SPEED_PATCH_TUNING,
  STAGES,
  SUNSET_CLOCK_TUNING,
  WEATHER_PROFILES,
  computeOpenTrailSlopeWeight,
  computePortraitAspectFactor,
  computeProgressiveExtraHalfWidthM,
  computeProgressiveObstacleSpacingScale,
  computeProgressivePitchScale,
  computeSunsetClockDrainRate,
  evaluatePresentBobY,
  extractVisualScale,
  getAllPresents,
  getAllRegisteredStages,
  getAllSkiers,
  getAllStages,
  getCreatureDef,
  getDeliveryZoneDef,
  getHazardDef,
  getPresentDef,
  getProgressiveStageUnlockDistanceM,
  getRampDef,
  getSelectableSkiers,
  getSkierDef,
  getStageDef,
  resolveActiveCameraFraming,
  resolveChildScaleMultiplier,
  resolveChildSlotSpreadMultiplier,
  resolveCreatureScaleMultiplier,
  resolveGameplayTuning,
  resolvePresentTier,
  resolveSkierVisualScale,
  resolveStageRockStyle,
  CAMPAIGN_LEVEL_COUNT,
  CAMPAIGN_MODE_NAME,
  CHAPTER_ESTIMATED_MAX_ACHIEVABLE_RATIO_BY_BAND,
  CHAPTER_STAR_RATIO_THRESHOLDS_BY_BAND,
  CHAPTER_START_GATE_S,
  computeChapterScoreRatio,
  DEFAULT_ENTRY_STAGE_ID,
  DEFAULT_STAGE_ID,
  ENDLESS_MODE_NAME,
  evaluateChapterStars,
  getAllCampaignLevels,
  getCampaignLevelDef,
  getChapterSignId,
  getGoalSignDef,
  GOAL_CHAPTER_SIGN_DEFS,
  GOAL_SIGN_DEFS,
  GOAL_STAGE_ID,
  GOAL_STATIC_SIGN_DEFS,
  resolveChapterEstimatedMaxAchievableRatio,
  resolveChapterStarThresholds,
  computeGoalVillageCheerRatio,
  computeGoalVillageDutyWindow,
  computeGoalVillageFenceHalfWidth,
  computeGoalVillageFenceSlope,
  computeGoalVillageSideCheerRatio,
  createGoalVillageCheerTimelineSample,
  createGoalVillageDutyWindowOut,
  generateGoalVillageLayout,
  GOAL_VILLAGE_CHEER_ENTRY_DELAY_SEC,
  GOAL_VILLAGE_CHEER_HOP_CYCLE_SEC,
  GOAL_VILLAGE_CHEER_MIN_HOPS,
  GOAL_VILLAGE_CHEER_PROPORTIONALITY_K,
  GOAL_VILLAGE_CHEER_WELCOME_MAX_OFFSET_SEC,
  GOAL_VILLAGE_CHEER_WINDOW_MAX_SEC,
  GOAL_VILLAGE_CHEER_WINDOW_MIN_SEC,
  isGoalSignId,
  isValidStageTerrainFeaturesSpec,
  isValidStageTightTurnsSpec,
  resolveGoalChoiceSignId,
  resolveGoalGateChoice,
  resolveGoalStageTheme,
  resolveGoalVillageEstimatedMaxScore,
  sampleGoalVillageCheerTimeline,
  sampleGoalVillageRailSide,
  createGoalVillageRailSampleOut,
  sanitizeNonNegativeWeight,
  sanitizeUnitProbability,
  STAGE_ORDER,
} from './index';

describe('content registries & invariants', () => {
  it('exposes all 5 forkable stages covering every landscape archetype, difficulty badge, and weather profile', () => {
    const allStages = getAllStages();
    expect(allStages).toHaveLength(5);

    const powder = getStageDef('powder-bowl');
    const sunny = getStageDef('sunny-blue');
    const gorge = getStageDef('granite-gorge');
    const icy = getStageDef('icy-black');
    const blizzard = getStageDef('blizzard-ridge');

    expect(powder).toBeDefined();
    expect(sunny).toBeDefined();
    expect(gorge).toBeDefined();
    expect(icy).toBeDefined();
    expect(blizzard).toBeDefined();

    for (const stage of allStages) {
      expect(STAGES[stage.id]).toBe(stage);
      expect(stage.forkTargets.length).toBeGreaterThanOrEqual(2);
      for (const targetId of stage.forkTargets) {
        expect(STAGES[targetId]).toBeDefined();
      }
    }

    // Coverage across all 3 badge shapes & difficulties
    expect(new Set(allStages.map((s) => s.badge.shape))).toEqual(
      new Set(['circle', 'square', 'diamond']),
    );
    expect(new Set(allStages.map((s) => s.difficulty))).toEqual(
      new Set(['green', 'blue', 'black']),
    );

    // Coverage across all 4 landscape archetypes
    const archetypes = new Set<string>();
    for (const stage of allStages) {
      archetypes.add(stage.landscape.left.archetype);
      archetypes.add(stage.landscape.right.archetype);
    }
    expect(archetypes).toEqual(
      new Set(['rollingHills', 'alpineBowl', 'canyonWalls', 'chasm']),
    );

    // Coverage across all 3 weather profiles
    expect(new Set(allStages.map((s) => s.weather.id))).toEqual(
      new Set(['weather_sunny', 'weather_crisp_mountain', 'weather_blizzard']),
    );

    // Contrasting gameplay characteristics
    expect(sunny!.terrain.halfWidth[0]).toBeGreaterThan(icy!.terrain.halfWidth[1]);
    expect(icy!.terrain.pitchDeg[0]).toBeGreaterThan(sunny!.terrain.pitchDeg[1]);
    expect(icy!.terrain.icePatchChance).toBeGreaterThan(sunny!.terrain.icePatchChance);
    expect(icy!.terrain.rampChance).toBeGreaterThan(sunny!.terrain.rampChance);
    expect(icy!.terrain.slalomGateChance).toBeGreaterThan(sunny!.terrain.slalomGateChance);
    expect(powder!.terrain.speedPatchChance).toBe(0.85);
    expect(sunny!.terrain.speedPatchChance).toBe(0.65);
    expect(gorge!.terrain.speedPatchChance).toBe(0.35);
    expect(icy!.terrain.speedPatchChance).toBe(0.15);
    expect(blizzard!.terrain.speedPatchChance).toBe(0.1);
    expect(powder!.terrain.speedPatchChance!).toBeGreaterThan(sunny!.terrain.speedPatchChance!);
    expect(sunny!.terrain.speedPatchChance!).toBeGreaterThan(gorge!.terrain.speedPatchChance!);
    expect(gorge!.terrain.speedPatchChance!).toBeGreaterThan(icy!.terrain.speedPatchChance!);
    expect(icy!.terrain.speedPatchChance!).toBeGreaterThan(blizzard!.terrain.speedPatchChance!);
    expect(powder!.landscape.left.archetype).toBe('alpineBowl');
    expect(powder!.landscape.right.archetype).toBe('alpineBowl');
    expect(gorge!.landscape.left.archetype).toBe('canyonWalls');
    expect(gorge!.landscape.right.archetype).toBe('canyonWalls');
    expect(icy!.landscape.left.archetype).toBe('canyonWalls');
    expect(icy!.landscape.right.archetype).toBe('chasm');
    expect(blizzard!.landscape.left.archetype).toBe('chasm');
    expect(blizzard!.landscape.right.archetype).toBe('alpineBowl');

    // Stage rock style routing: spiky exclusively on difficult black stages, boulder on easier green/blue stages
    expect(resolveStageRockStyle(powder)).toBe('boulder');
    expect(resolveStageRockStyle(sunny)).toBe('boulder');
    expect(resolveStageRockStyle(gorge)).toBe('boulder');
    expect(resolveStageRockStyle(icy)).toBe('spiky');
    expect(resolveStageRockStyle(blizzard)).toBe('spiky');
    expect(resolveStageRockStyle(undefined)).toBe('boulder');

    const greenNoStyle = {
      ...powder!,
      layout: { ...powder!.layout, scenery: { ...powder!.layout.scenery, rockStyle: undefined } },
    };
    const blueNoStyle = {
      ...sunny!,
      layout: { ...sunny!.layout, scenery: { ...sunny!.layout.scenery, rockStyle: undefined } },
    };
    const blackNoStyle = {
      ...icy!,
      layout: { ...icy!.layout, scenery: { ...icy!.layout.scenery, rockStyle: undefined } },
    };
    expect(resolveStageRockStyle(greenNoStyle)).toBe('boulder');
    expect(resolveStageRockStyle(blueNoStyle)).toBe('boulder');
    expect(resolveStageRockStyle(blackNoStyle)).toBe('spiky');
  });

  it('satisfies terrain patch probabilities, landscape profiles, palette hex colors, and scenery tier rule invariants', () => {
    const hexColorRegex = /^#[0-9a-fA-F]{6}$/;
    const validArchetypes = new Set(['rollingHills', 'alpineBowl', 'canyonWalls', 'chasm']);

    expect(DEFAULT_SCENERY_TIER_RULES.length).toBeGreaterThanOrEqual(5);
    for (const rule of DEFAULT_SCENERY_TIER_RULES) {
      expect(rule.minNormalY).toBeGreaterThanOrEqual(0.72);
      expect(rule.normalYSpread).toBeGreaterThan(0);
      expect(rule.widthRange[1]).toBeGreaterThanOrEqual(rule.widthRange[0]);
      expect(rule.heightRange[1]).toBeGreaterThanOrEqual(rule.heightRange[0]);
    }

    for (const stage of getAllStages()) {
      expect(stage.terrain.icePatchChance).toBeGreaterThanOrEqual(0);
      expect(stage.terrain.powderPatchChance).toBeGreaterThanOrEqual(0);
      expect(
        stage.terrain.icePatchChance + stage.terrain.powderPatchChance,
      ).toBeLessThanOrEqual(1);

      expect(stage.palette.cliffColor).toMatch(hexColorRegex);
      if (stage.palette.chasmFloorColor !== undefined) {
        expect(stage.palette.chasmFloorColor).toMatch(hexColorRegex);
      }

      const sc = stage.layout.scenery;
      expect(sc.rockStyle).toBe(stage.difficulty === 'black' ? 'spiky' : 'boulder');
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

      for (const side of [stage.landscape.left, stage.landscape.right]) {
        expect(validArchetypes.has(side.archetype)).toBe(true);
        expect(side.reliefScale).toBeGreaterThan(0);
        expect(side.transitionWidth).toBeGreaterThan(0);
        expect(side.noiseFrequency).toBeGreaterThan(0);

        if (side.archetype === 'chasm') {
          expect(side.chasmWipeoutDepth).toBeGreaterThan(0);
          expect(side.chasmWipeoutDepth).toBeLessThan(side.reliefScale);
          if (side.farWallOffsetM !== undefined) {
            expect(side.farWallOffsetM).toBeGreaterThan(side.transitionWidth);
          }
          expect(stage.palette.chasmFloorColor).toBeDefined();
        }
      }
    }
  });

  it('satisfies ribbon curvature safety |k| * (halfWidth + skirtWidth) <= 0.4 and fog floor >= 65m', () => {
    for (const stage of getAllStages()) {
      const maxK = stage.terrain.curveStrength[1];
      const maxW = stage.terrain.halfWidth[1] + stage.terrain.skirtWidth;
      expect(maxK * maxW).toBeLessThanOrEqual(0.4);
      expect(stage.weather.fogMinDist).toBeGreaterThanOrEqual(65);
      expect(stage.layout.deliveryCadenceM[0]).toBeGreaterThanOrEqual(150);
      expect(stage.layout.deliveryCadenceM[1]).toBeLessThanOrEqual(250);
    }

    for (const weather of Object.values(WEATHER_PROFILES)) {
      expect(weather.fogMinDist).toBeGreaterThanOrEqual(65);
    }
  });

  it('registers all MVP hazards, creatures, presents, delivery zones, and skiers', () => {
    const smallBoulder = getHazardDef('boulder_small');
    const largeBoulder = getHazardDef('boulder_large');
    const pine = getHazardDef('pine_tree');
    expect(smallBoulder).toBeDefined();
    expect(largeBoulder).toBeDefined();
    expect(pine).toBeDefined();
    expect(Object.keys(HAZARDS)).toHaveLength(3);

    expect(smallBoulder!.lethal).toBe(false);
    expect(smallBoulder!.collider.height).toBeLessThan(1.0);
    expect(largeBoulder!.lethal).toBe(true);
    expect(largeBoulder!.collider.height).toBeGreaterThan(2.0);
    expect(pine!.lethal).toBe(true);

    const bear = getCreatureDef('bear_patrol');
    expect(bear).toBeDefined();
    expect(bear!.behavior.type).toBe('bearPatrol');
    expect(Object.keys(CREATURES)).toContain('bear_patrol');

    const allPresents = getAllPresents();
    expect(allPresents).toHaveLength(5);
    expect(Object.keys(PRESENTS)).toHaveLength(5);
    expect(allPresents.map((p) => p.name)).toEqual([
      'Parcel',
      'Ribbon Gift',
      'Golden Gift',
      'Frost Gift',
      'Royal Gift',
    ]);
    expect(allPresents.map((p) => p.tier)).toEqual(PRESENT_TIERS);
    expect(allPresents.map((p) => p.basePoints)).toEqual([50, 100, 200, 350, 600]);
    expect(allPresents.map((p) => p.timeBonusSec)).toEqual([1, 2, 4, 6, 9]);

    for (let i = 0; i < allPresents.length; i++) {
      const p = allPresents[i]!;
      expect(p.tierRank).toBe(i + 1);
      expect(Number.isInteger(p.timeBonusSec)).toBe(true);
      expect(p.timeBonusSec).toBeGreaterThan(0);
      expect(extractVisualScale(p.visual)).toBe(1.0);
      if (i > 0) {
        expect(p.basePoints).toBeGreaterThan(allPresents[i - 1]!.basePoints);
        expect(p.timeBonusSec).toBeGreaterThan(allPresents[i - 1]!.timeBonusSec);
      }
    }
    expect(allPresents[allPresents.length - 1]!.timeBonusSec).toBeLessThanOrEqual(10);

    expect(smallBoulder!.impact.presentsDropped).toBe(1);
    expect(largeBoulder!.impact.presentsDropped).toBe('all');
    expect(pine!.impact.presentsDropped).toBe('all');
    expect(bear!.impact.presentsDropped).toBe('all');
    expect(FOLK_LOG_COLLIDER.impact.presentsDropped).toBe('all');
    expect(FOLK_LOG_COLLIDER.recoveryMode).toBe('safeX');
    expect(FOLK_LOG_COLLIDER.cameraLiftOver).toBe(true);
    expect(FOLK_AFRAME_COLLIDER.impact.presentsDropped).toBe('all');
    expect(FOLK_AFRAME_COLLIDER.recoveryMode).toBe('safeX');
    expect(FOLK_AFRAME_COLLIDER.cameraLiftOver).toBe(true);

    expect(LANTERN_POST_COLLIDER.impact.effect).toBe('wipeout');
    expect(LANTERN_POST_COLLIDER.impact.presentsDropped).toBe('all');
    expect(LANTERN_POST_COLLIDER.recoveryMode).toBe('local');
    expect(LANTERN_POST_COLLIDER.cameraLiftOver).toBe(false);
    expect(getDeliveryZoneDef('child_solo')?.landmarkCollider).toBe(LANTERN_POST_COLLIDER);
    expect(getDeliveryZoneDef('sled_duo')?.landmarkCollider).toBe(LANTERN_POST_COLLIDER);

    for (const spec of [
      GATE_UPRIGHT_COLLIDER_SPECS.trailGate,
      GATE_UPRIGHT_COLLIDER_SPECS.chapterGate,
    ]) {
      expect(spec.shape).toBe('box');
      expect(spec.impact.effect).toBe('wipeout');
      expect(spec.impact.presentsDropped).toBe('all');
      expect(spec.recoveryMode).toBe('local');
      expect(spec.cameraLiftOver).toBe(false);
    }
    for (const def of [...Object.values(HAZARDS), ...Object.values(CREATURES)]) {
      if (def.impact.effect === 'wipeout') {
        expect(def.impact.presentsDropped).toBe('all');
      }
    }
    expect(getSkierDef('skier_clockwork')?.perk).toEqual({ type: 'daylightClock', value: 1 });

    const commonGift = getPresentDef('gift_common')!;
    const uncommonGift = getPresentDef('gift_uncommon')!;
    const classicGift = getPresentDef('gift_classic')!;
    const rareGift = getPresentDef('gift_rare')!;
    const deluxeGift = getPresentDef('gift_deluxe')!;
    expect(commonGift).toBe(PRESENT_COMMON);
    expect(commonGift.motion.alignToSlope).toBe(true);
    expect(evaluatePresentBobY(commonGift, 0.7, 10)).toBe(0);
    expect(uncommonGift.motion.bobAmplitudeM).toBeGreaterThan(0);
    expect(uncommonGift.motion.spinSpeedRad).toBe(0);
    expect(classicGift.motion.spinSpeedRad).toBeGreaterThan(0);
    expect(rareGift.effects.rimGlowIntensity).toBeGreaterThan(0);
    expect(rareGift.effects.hasGoldenHalo).toBe(false);
    expect(deluxeGift.effects.hasGoldenHalo).toBe(true);
    expect(deluxeGift.effects.hasRisingSparkles).toBe(true);
    expect(resolvePresentTier('gift_rare')).toBe('rare');
    expect(resolvePresentTier('unknown')).toBe('common');

    // Every stage includes all 5 tiers with strictly decreasing scarcity (weight & expected count)
    for (const stage of getAllStages()) {
      expect(stage.layout.presents).toHaveLength(5);
      for (let i = 0; i < PRESENT_TIERS.length; i++) {
        const rule = stage.layout.presents[i]!;
        const def = getPresentDef(rule.targetId);
        expect(def?.tier).toBe(PRESENT_TIERS[i]);
        if (i > 0) {
          const prev = stage.layout.presents[i - 1]!;
          expect(rule.weight).toBeLessThan(prev.weight);
          const avgCur = (rule.countRange[0] + rule.countRange[1]) * 0.5 * rule.weight;
          const avgPrev = (prev.countRange[0] + prev.countRange[1]) * 0.5 * prev.weight;
          expect(avgCur).toBeLessThan(avgPrev);
        }
      }
    }

    const powderRare = getStageDef('powder-bowl')!.layout.presents.find((r) => r.targetId === 'gift_rare')!;
    const blizzardDeluxe = getStageDef('blizzard-ridge')!.layout.presents.find((r) => r.targetId === 'gift_deluxe')!;
    const powderDeluxe = getStageDef('powder-bowl')!.layout.presents.find((r) => r.targetId === 'gift_deluxe')!;
    expect(blizzardDeluxe.weight).toBeGreaterThan(powderDeluxe.weight);
    expect(powderRare.weight).toBeGreaterThan(powderDeluxe.weight);

    expect(getDeliveryZoneDef('child_solo')).toBeDefined();
    expect(getDeliveryZoneDef('sled_duo')).toBeDefined();
    expect(getDeliveryZoneDef('village_plaza')).toBeDefined();
    expect(Object.keys(DELIVERY_ZONES)).toHaveLength(3);

    expect(DEFAULT_SKIER_ID).toBe('skier_fox');
    expect(Object.keys(SKIERS)).toHaveLength(6);
    expect(SKIER_ORDER).toEqual([
      'skier_badger',
      'skier_gnome',
      'skier_fox',
      'skier_jackalope',
      'skier_nutcracker',
      'skier_clockwork',
    ]);
    const allSkiers = getAllSkiers();
    expect(allSkiers.map((s) => s.id)).toEqual(SKIER_ORDER);
    expect(allSkiers.map((s) => s.name)).toEqual([
      'Badger',
      'Gnome',
      'Fox',
      'Jackalope',
      'Nutcracker',
      'Clockwork Man',
    ]);
    for (const id of SKIER_ORDER) {
      expect(getSkierDef(id)).toBeDefined();
    }

    // Preserved unused characters stay defined & hidden from active UI selection
    expect(getSkierDef('skier_nutcracker')?.selectable).toBe(false);
    expect(getSkierDef('skier_clockwork')?.selectable).toBe(false);

    const selectable = getSelectableSkiers();
    expect(selectable.map((s) => s.id)).toEqual([
      'skier_badger',
      'skier_gnome',
      'skier_fox',
      'skier_jackalope',
    ]);
    expect(selectable.map((s) => ({ name: s.name, tier: s.skillTier, tagline: s.tagline }))).toEqual([
      { name: 'Badger', tier: 'Novice', tagline: 'Steady grip on steep slopes.' },
      { name: 'Gnome', tier: 'Intermediate', tagline: 'Smooth, nimble carving.' },
      { name: 'Fox', tier: 'Expert', tagline: 'Fast, sharp, and agile.' },
      { name: 'Jackalope', tier: 'Master', tagline: 'Blistering speed on the edge.' },
    ]);

    // 4-tier handling physics progression invariants
    const [badger, gnome, fox, jackalope] = selectable as [
      NonNullable<(typeof selectable)[number]>,
      NonNullable<(typeof selectable)[number]>,
      NonNullable<(typeof selectable)[number]>,
      NonNullable<(typeof selectable)[number]>,
    ];
    expect(badger.handling.dragScale).toBeGreaterThan(gnome.handling.dragScale);
    expect(gnome.handling.dragScale).toBeGreaterThan(fox.handling.dragScale);
    expect(fox.handling.dragScale).toBeGreaterThan(jackalope.handling.dragScale);

    expect(badger.stats.maxSpeed).toBeLessThan(gnome.stats.maxSpeed);
    expect(gnome.stats.maxSpeed).toBeLessThan(fox.stats.maxSpeed);
    expect(fox.stats.maxSpeed).toBeLessThan(jackalope.stats.maxSpeed);

    for (const skier of allSkiers) {
      expect(skier.stats.minSpeed).toBeGreaterThan(0);
      expect(skier.stats.minSpeed).toBeLessThan(skier.stats.maxSpeed);
    }
    expect(badger.stats.minSpeed).toBeLessThan(gnome.stats.minSpeed);
    expect(gnome.stats.minSpeed).toBeLessThan(fox.stats.minSpeed);
    expect(fox.stats.minSpeed).toBeLessThan(jackalope.stats.minSpeed);

    expect(badger.handling.turnRate).toBeGreaterThan(gnome.handling.turnRate);
    expect(gnome.handling.turnRate).toBeGreaterThan(fox.handling.turnRate);
    expect(fox.handling.turnRate).toBeGreaterThan(jackalope.handling.turnRate);

    expect(badger.handling.edgeGrip).toBeGreaterThan(gnome.handling.edgeGrip);
    expect(gnome.handling.edgeGrip).toBeGreaterThan(fox.handling.edgeGrip);
    expect(fox.handling.edgeGrip).toBeGreaterThan(jackalope.handling.edgeGrip);
    expect(getSkierDef('skier_nutcracker')!.handling.edgeGrip).toBeGreaterThan(fox.handling.edgeGrip);

    expect(badger.handling.carveScrub).toBeGreaterThan(gnome.handling.carveScrub);
    expect(gnome.handling.carveScrub).toBeGreaterThan(fox.handling.carveScrub);
    expect(fox.handling.carveScrub).toBeGreaterThan(jackalope.handling.carveScrub);

    expect(badger.handling.pickupRadiusScale).toBeGreaterThan(1);
    expect(badger.handling.deliveryRadiusScale).toBeGreaterThan(1);
    expect(badger.stats.wipeoutRecoverySec).toBeLessThan(gnome.stats.wipeoutRecoverySec);
    expect(fox.handling.tuckBoost).toBeGreaterThan(jackalope.handling.tuckBoost);
    expect(jackalope.handling.tuckBoost).toBeGreaterThan(gnome.handling.tuckBoost);
    expect(gnome.handling.tuckBoost).toBeGreaterThan(badger.handling.tuckBoost);
    expect(jackalope.handling.highSpeedRadiusScale).toBeLessThan(1);
  });

  it('registers 3 ramp presets with increasing incline angles and difficulty-weighted stage distributions', () => {
    expect(Object.keys(RAMPS)).toHaveLength(3);
    expect(getRampDef('ski_ramp_gentle')).toBe(RAMP_GENTLE);
    expect(getRampDef('ski_ramp_standard')).toBe(RAMP_STANDARD);
    expect(getRampDef('ski_ramp_steep')).toBe(RAMP_STEEP);

    const gentleAngle = Math.atan2(RAMP_GENTLE.height, RAMP_GENTLE.length);
    const standardAngle = Math.atan2(RAMP_STANDARD.height, RAMP_STANDARD.length);
    const steepAngle = Math.atan2(RAMP_STEEP.height, RAMP_STEEP.length);
    expect(gentleAngle).toBeLessThan(standardAngle);
    expect(standardAngle).toBeLessThan(steepAngle);
    expect(RAMP_GENTLE.lipPitchBoostDeg).toBeLessThan(RAMP_STANDARD.lipPitchBoostDeg);
    expect(RAMP_STANDARD.lipPitchBoostDeg).toBeLessThan(RAMP_STEEP.lipPitchBoostDeg);
    expect(RAMP_GENTLE.landingClearanceM!).toBeLessThan(RAMP_STANDARD.landingClearanceM!);
    expect(RAMP_STANDARD.landingClearanceM!).toBeLessThan(RAMP_STEEP.landingClearanceM!);

    for (const stage of getAllStages()) {
      const rules = stage.layout.ramps;
      expect(rules).toBeDefined();
      expect(rules!.length).toBeGreaterThanOrEqual(3);
      for (const rule of rules!) {
        expect(getRampDef(rule.rampId)).toBeDefined();
        expect(rule.weight).toBeGreaterThan(0);
      }
    }

    const powderWeights = new Map(getStageDef('powder-bowl')!.layout.ramps!.map((r) => [r.rampId, r.weight]));
    const icyWeights = new Map(getStageDef('icy-black')!.layout.ramps!.map((r) => [r.rampId, r.weight]));
    expect(powderWeights.get('ski_ramp_gentle')!).toBeGreaterThan(icyWeights.get('ski_ramp_gentle')!);
    expect(icyWeights.get('ski_ramp_steep')!).toBeGreaterThan(powderWeights.get('ski_ramp_steep')!);
  });

  it('exposes parametric visibility tuning defaults, clean enabled=false toggles, and NaN/bounds sanitization', () => {
    expect(DEFAULT_VISIBILITY_TUNING.portraitFov).toBe(PORTRAIT_FOV_TUNING);
    expect(DEFAULT_VISIBILITY_TUNING.characterScale).toBe(CHARACTER_SCALE_TUNING);
    expect(DEFAULT_VISIBILITY_TUNING.cameraFraming).toBe(CAMERA_FRAMING_TUNING);
    expect(DEFAULT_VISIBILITY_TUNING.outline).toBe(OUTLINE_VISIBILITY_TUNING);

    expect(PORTRAIT_FOV_TUNING.enabled).toBe(true);
    expect(PORTRAIT_FOV_TUNING.hardMaxVerticalFovDeg).toBeGreaterThanOrEqual(
      PORTRAIT_FOV_TUNING.maxBaseVerticalFovDeg,
    );

    expect(resolveSkierVisualScale(1.0, CHARACTER_SCALE_TUNING)).toBeCloseTo(
      CHARACTER_SCALE_TUNING.skierScale,
      6,
    );
    expect(resolveSkierVisualScale(1.2, { ...CHARACTER_SCALE_TUNING, enabled: false })).toBeCloseTo(
      1.2,
      6,
    );
    expect(resolveSkierVisualScale(Number.NaN, { ...CHARACTER_SCALE_TUNING, skierScale: -2 })).toBe(
      1.0,
    );

    expect(resolveChildScaleMultiplier(CHARACTER_SCALE_TUNING)).toBeCloseTo(
      CHARACTER_SCALE_TUNING.childScale,
      6,
    );
    expect(resolveChildScaleMultiplier({ ...CHARACTER_SCALE_TUNING, enabled: false })).toBe(1.0);
    expect(resolveChildScaleMultiplier({ ...CHARACTER_SCALE_TUNING, childScale: Number.NaN })).toBe(
      1.0,
    );
    expect(resolveChildScaleMultiplier({ ...CHARACTER_SCALE_TUNING, childScale: 0 })).toBe(1.0);
    expect(resolveChildSlotSpreadMultiplier(CHARACTER_SCALE_TUNING)).toBeCloseTo(
      CHARACTER_SCALE_TUNING.childSlotSpreadScale,
      6,
    );
    expect(resolveChildSlotSpreadMultiplier({ ...CHARACTER_SCALE_TUNING, enabled: false })).toBe(
      1.0,
    );
    expect(
      resolveChildSlotSpreadMultiplier({ ...CHARACTER_SCALE_TUNING, childSlotSpreadScale: -1 }),
    ).toBe(1.0);
    expect(resolveCreatureScaleMultiplier(CHARACTER_SCALE_TUNING)).toBeCloseTo(
      CHARACTER_SCALE_TUNING.creatureScale,
      6,
    );
    expect(resolveCreatureScaleMultiplier({ ...CHARACTER_SCALE_TUNING, enabled: false })).toBe(1.0);
    expect(resolveCreatureScaleMultiplier({ ...CHARACTER_SCALE_TUNING, creatureScale: -0.5 })).toBe(
      1.0,
    );

    expect(extractVisualScale(undefined)).toBe(1.0);
    expect(extractVisualScale(getSkierDef('skier_fox')?.visual)).toBe(1.0);
    expect(extractVisualScale(getPresentDef('gift_deluxe')?.visual)).toBe(1.0);
    expect(
      extractVisualScale({
        kind: 'procedural',
        preset: 'present',
        palette: [],
        scale: 1.2,
      }),
    ).toBe(1.2);
    expect(
      extractVisualScale({
        kind: 'billboard',
        atlasId: 'a',
        frame: 'f',
        width: 2,
        height: 2,
      }),
    ).toBe(1.0);

    expect(resolveActiveCameraFraming(CAMERA_FRAMING_TUNING)).toEqual(CAMERA_FRAMING_TUNING);
    expect(resolveActiveCameraFraming({ ...CAMERA_FRAMING_TUNING, enabled: false })).toBe(
      LEGACY_CAMERA_FRAMING_TUNING,
    );
    const sanitizedFraming = resolveActiveCameraFraming({
      ...CAMERA_FRAMING_TUNING,
      trailDistMinM: 12,
      trailDistMaxM: 8,
      resetTrailDistM: 25,
      baseHeightMinM: 5,
      baseHeightMaxM: 2,
      resetBaseHeightM: 0.5,
      maxSpeedFovBoostDeg: -4,
      lookAheadM: Number.NaN,
    });
    expect(sanitizedFraming.trailDistMaxM).toBeGreaterThanOrEqual(sanitizedFraming.trailDistMinM);
    expect(sanitizedFraming.resetTrailDistM).toBeGreaterThanOrEqual(sanitizedFraming.trailDistMinM);
    expect(sanitizedFraming.resetTrailDistM).toBeLessThanOrEqual(sanitizedFraming.trailDistMaxM);
    expect(sanitizedFraming.baseHeightMaxM).toBeGreaterThanOrEqual(sanitizedFraming.baseHeightMinM);
    expect(sanitizedFraming.resetBaseHeightM).toBeGreaterThanOrEqual(
      sanitizedFraming.baseHeightMinM,
    );
    expect(sanitizedFraming.resetBaseHeightM).toBeLessThanOrEqual(sanitizedFraming.baseHeightMaxM);
    expect(sanitizedFraming.maxSpeedFovBoostDeg).toBe(
      CAMERA_FRAMING_TUNING.maxSpeedFovBoostDeg,
    );
    expect(sanitizedFraming.lookAheadM).toBe(CAMERA_FRAMING_TUNING.lookAheadM);

    expect(computePortraitAspectFactor(16 / 9)).toBe(0);
    expect(computePortraitAspectFactor(1.0)).toBe(0);
    expect(computePortraitAspectFactor(9 / 16)).toBeGreaterThan(0.7);
    expect(computePortraitAspectFactor(9 / 20)).toBe(1.0);
    expect(computePortraitAspectFactor(Number.NaN)).toBe(0);
  });

  it('exposes documented gameplay tuning defaults, sunset clock acceleration, and sanitized partial overrides', () => {
    expect(DEFAULT_GAMEPLAY_TUNING.sunsetClock).toBe(SUNSET_CLOCK_TUNING);
    expect(DEFAULT_GAMEPLAY_TUNING.goldenGlow).toBe(GOLDEN_GLOW_TUNING);
    expect(DEFAULT_GAMEPLAY_TUNING.speedPatch).toBe(SPEED_PATCH_TUNING);
    expect(DEFAULT_GAMEPLAY_TUNING.progressiveDifficulty).toBe(PROGRESSIVE_DIFFICULTY_TUNING);
    expect(DEFAULT_GAMEPLAY_TUNING.recoveryAndRescue).toBe(RECOVERY_AND_RESCUE_TUNING);
    expect(DEFAULT_GAMEPLAY_TUNING.skiFeel).toBe(SKI_FEEL_TUNING);

    // Open-trail speed patch slope suitability curve: full <= 16.5 deg, linear fade to 0 at 21.5 deg
    expect(computeOpenTrailSlopeWeight(10)).toBe(1);
    expect(computeOpenTrailSlopeWeight(16.5)).toBe(1);
    expect(computeOpenTrailSlopeWeight(19.0)).toBeCloseTo(0.5, 6);
    expect(computeOpenTrailSlopeWeight(21.5)).toBe(0);
    expect(computeOpenTrailSlopeWeight(28.0)).toBe(0);
    expect(computeOpenTrailSlopeWeight(Number.NaN)).toBe(0);

    // Default Sunset clock hits 2.0x after 2 minutes (120s) and caps at 4.0x
    expect(computeSunsetClockDrainRate(0)).toBeCloseTo(1.0, 6);
    expect(computeSunsetClockDrainRate(60)).toBeCloseTo(1.5, 6);
    expect(computeSunsetClockDrainRate(120)).toBeCloseTo(2.0, 6);
    expect(computeSunsetClockDrainRate(240)).toBeCloseTo(3.0, 6);
    expect(computeSunsetClockDrainRate(360)).toBeCloseTo(4.0, 6);
    expect(computeSunsetClockDrainRate(600)).toBeCloseTo(4.0, 6);
    expect(computeSunsetClockDrainRate(-15)).toBeCloseTo(1.0, 6);
    expect(computeSunsetClockDrainRate(Number.NaN)).toBeCloseTo(1.0, 6);
    expect(
      computeSunsetClockDrainRate(180, { ...SUNSET_CLOCK_TUNING, doubleRateElapsedSec: 0 }),
    ).toBe(SUNSET_CLOCK_TUNING.baseDrainRate);
    expect(
      computeSunsetClockDrainRate(600, { ...SUNSET_CLOCK_TUNING, maxDrainRate: Infinity }),
    ).toBeCloseTo(6.0, 6);
    // NaN maxDrainRate falls back to default cap instead of leaving drain rate uncapped (BUG-CORE-11)
    expect(
      computeSunsetClockDrainRate(1000, { ...SUNSET_CLOCK_TUNING, maxDrainRate: Number.NaN }),
    ).toBeCloseTo(SUNSET_CLOCK_TUNING.maxDrainRate, 6);

    // Progressive difficulty helpers respect toggle & ramp bounds
    expect(computeProgressiveExtraHalfWidthM(0, true)).toBeCloseTo(
      PROGRESSIVE_DIFFICULTY_TUNING.openingExtraHalfWidthM,
      6,
    );
    expect(
      computeProgressiveExtraHalfWidthM(PROGRESSIVE_DIFFICULTY_TUNING.widthRampDistanceM, true),
    ).toBe(0);
    expect(computeProgressiveExtraHalfWidthM(0, false)).toBe(0);
    expect(computeProgressivePitchScale(0, true)).toBeCloseTo(
      PROGRESSIVE_DIFFICULTY_TUNING.openingPitchScale,
      6,
    );
    expect(
      computeProgressivePitchScale(PROGRESSIVE_DIFFICULTY_TUNING.pitchRampDistanceM, true),
    ).toBeCloseTo(1.0, 6);
    expect(computeProgressivePitchScale(0, false)).toBe(1.0);
    expect(computeProgressiveObstacleSpacingScale(0, true)).toBeCloseTo(
      PROGRESSIVE_DIFFICULTY_TUNING.openingObstacleSpacingScale,
      6,
    );
    expect(
      computeProgressiveObstacleSpacingScale(
        PROGRESSIVE_DIFFICULTY_TUNING.obstacleRampDistanceM,
        true,
      ),
    ).toBeCloseTo(1.0, 6);
    expect(computeProgressiveObstacleSpacingScale(0, false)).toBe(1.0);
    expect(getProgressiveStageUnlockDistanceM('blizzard-ridge')).toBe(10500);
    expect(getProgressiveStageUnlockDistanceM('unknown-stage')).toBe(0);

    // Partial overrides merge cleanly and sanitize out-of-range inputs
    expect(resolveGameplayTuning()).toBe(DEFAULT_GAMEPLAY_TUNING);
    const custom = resolveGameplayTuning({
      sunsetClock: {
        initialClockSec: 120,
        maxClockSec: 60,
        baseDrainRate: -2,
        doubleRateElapsedSec: 90,
        maxDrainRate: Infinity,
      },
      progressiveDifficulty: {
        stageUnlockDistanceM: { 'granite-gorge': 1800 },
      },
      recoveryAndRescue: {
        offPisteSoftRescueM: 25,
        offPisteHardRescueM: 10,
      },
      skiFeel: {
        carveGripAccelMps2: -10,
        brakeDriftFactor: 1.5,
        wallScrapeSpeedMps: 18,
        wallCrashSpeedMps: 12,
        landingPisteStumbleMps: 30,
        landingPisteWipeoutMps: 20,
        landingHardStumbleMps: 20,
        landingHardWipeoutMps: 14,
      },
      speedPatch: {
        accelMps2: -5,
        maxSpeedBonusMps: Number.NaN,
        lingerDurationSec: 2.0,
        dragScaleWhileBoosted: 0.02,
        openTrailMaxPitchDeg: 60,
      },
    });
    expect(custom.speedPatch.accelMps2).toBe(SPEED_PATCH_TUNING.accelMps2);
    expect(custom.speedPatch.maxSpeedBonusMps).toBe(SPEED_PATCH_TUNING.maxSpeedBonusMps);
    expect(custom.speedPatch.lingerDurationSec).toBe(2.0);
    expect(custom.speedPatch.dragScaleWhileBoosted).toBe(0.1);
    expect(custom.speedPatch.openTrailMaxPitchDeg).toBe(45);
    expect(custom.sunsetClock.maxClockSec).toBe(60);
    expect(custom.sunsetClock.initialClockSec).toBe(60);
    expect(custom.sunsetClock.baseDrainRate).toBe(SUNSET_CLOCK_TUNING.baseDrainRate);
    expect(custom.sunsetClock.doubleRateElapsedSec).toBe(90);
    expect(custom.sunsetClock.maxDrainRate).toBe(Infinity);
    expect(custom.progressiveDifficulty.stageUnlockDistanceM['granite-gorge']).toBe(1800);
    expect(custom.progressiveDifficulty.stageUnlockDistanceM['icy-black']).toBe(6500);
    expect(custom.recoveryAndRescue.offPisteHardRescueM).toBe(25);
    expect(custom.skiFeel.carveGripAccelMps2).toBe(SKI_FEEL_TUNING.carveGripAccelMps2);
    expect(custom.skiFeel.brakeDriftFactor).toBe(0.95);
    expect(custom.skiFeel.wallCrashSpeedMps).toBe(18);
    expect(custom.skiFeel.landingPisteWipeoutMps).toBe(30);
    expect(custom.skiFeel.landingHardWipeoutMps).toBe(20);
    expect(resolveGameplayTuning({ skiFeel: { brakeDriftFactor: -0.4 } }).skiFeel.brakeDriftFactor).toBe(0);
    expect(resolveGameplayTuning({ skiFeel: { poleMaxAccelMps2: -2 } }).skiFeel.poleMaxAccelMps2).toBe(
      SKI_FEEL_TUNING.poleMaxAccelMps2,
    );
    expect(
      resolveGameplayTuning({ skiFeel: { poleMaxAccelMps2: Number.NaN } }).skiFeel.poleMaxAccelMps2,
    ).toBe(SKI_FEEL_TUNING.poleMaxAccelMps2);
    expect(resolveGameplayTuning({ skiFeel: { poleMaxAccelMps2: 0 } }).skiFeel.poleMaxAccelMps2).toBe(
      0,
    );
  });

  it('defines 12 progressive campaign levels across 4 character bands and keeps Goal Stage separate from forkable stages', () => {
    expect(CAMPAIGN_MODE_NAME).toBe('Alpine Journey');
    expect(ENDLESS_MODE_NAME).toBe('Endless Slopes');
    expect(CAMPAIGN_LEVEL_COUNT).toBe(12);

    const levels = getAllCampaignLevels();
    expect(levels).toHaveLength(12);
    expect(getAllStages()).toHaveLength(5);
    expect(STAGE_ORDER).toEqual(getAllStages().map((s) => s.id));
    expect(getStageDef(DEFAULT_ENTRY_STAGE_ID)).toBeDefined();
    expect(getStageDef(DEFAULT_STAGE_ID)).toBeDefined();
    for (const stage of getAllStages()) {
      expect(stage.shortName.length).toBeGreaterThan(0);
    }
    const goalStage = getStageDef(GOAL_STAGE_ID);
    expect(goalStage?.id).toBe(GOAL_STAGE_ID);
    expect(goalStage?.shortName).toBe('Finish');

    expect(CHAPTER_START_GATE_S).toBe(28);
    expect(GOAL_STATIC_SIGN_DEFS.map((d) => d.id)).toEqual([
      'goal:finish',
      'goal:replay',
      'goal:next',
      'goal:endless',
      'goal:restart',
    ]);
    expect(GOAL_CHAPTER_SIGN_DEFS).toHaveLength(CAMPAIGN_LEVEL_COUNT);
    for (let lvl = 1; lvl <= CAMPAIGN_LEVEL_COUNT; lvl++) {
      const def = GOAL_CHAPTER_SIGN_DEFS[lvl - 1]!;
      expect(def.id).toBe(getChapterSignId(lvl));
      expect(def.label).toBe(`Chapter ${lvl}`);
      expect(def.badgeShape).toBe('circle');
    }
    expect(getChapterSignId(0)).toBe('goal:chapter_1');
    expect(getChapterSignId(99)).toBe(`goal:chapter_${CAMPAIGN_LEVEL_COUNT}`);
    expect(getChapterSignId(NaN)).toBe('goal:chapter_1');
    expect(getChapterSignId(Infinity)).toBe('goal:chapter_1');
    expect(getChapterSignId(-Infinity)).toBe('goal:chapter_1');
    expect(resolveGoalChoiceSignId('replay')).toBe('goal:replay');
    expect(resolveGoalChoiceSignId('next', false)).toBe('goal:next');
    expect(resolveGoalChoiceSignId('next', true)).toBe('goal:endless');
    expect(resolveGoalChoiceSignId('restart')).toBe('goal:restart');
    expect(GOAL_SIGN_DEFS).toEqual([...GOAL_STATIC_SIGN_DEFS, ...GOAL_CHAPTER_SIGN_DEFS]);
    for (const def of GOAL_SIGN_DEFS) {
      expect(getGoalSignDef(def.id)).toBe(def);
      expect(isGoalSignId(def.id)).toBe(true);
    }
    expect(isGoalSignId('sunny-blue')).toBe(false);
    expect(isGoalSignId(null)).toBe(false);

    const expectedBands = [
      'badger',
      'badger',
      'badger',
      'gnome',
      'gnome',
      'gnome',
      'fox',
      'fox',
      'fox',
      'jackalope',
      'jackalope',
      'jackalope',
    ] as const;
    const expectedSkiers = {
      badger: 'skier_badger',
      gnome: 'skier_gnome',
      fox: 'skier_fox',
      jackalope: 'skier_jackalope',
    } as const;

    for (let i = 0; i < levels.length; i++) {
      const lvl = levels[i]!;
      expect(lvl.levelNumber).toBe(i + 1);
      expect(getCampaignLevelDef(i + 1)).toBe(lvl);
      expect(lvl.band).toBe(expectedBands[i]);
      expect(lvl.recommendedSkierId).toBe(expectedSkiers[lvl.band]);
      expect(getStageDef(lvl.startStageId)).toBeDefined();
      expect(Number.isFinite(lvl.clockLimitSec)).toBe(true);
      expect(lvl.clockLimitSec).toBeGreaterThan(0);
      expect(lvl.allowedStageIds.length).toBeGreaterThanOrEqual(2);
      for (const sid of lvl.allowedStageIds) {
        expect(getStageDef(sid)).toBeDefined();
      }
      if (i > 0) {
        const prev = levels[i - 1]!;
        expect(lvl.treeDepth).toBeGreaterThanOrEqual(prev.treeDepth);
        expect(lvl.modifiers.extraHalfWidthM).toBeLessThanOrEqual(prev.modifiers.extraHalfWidthM);
        expect(lvl.modifiers.pitchScale).toBeGreaterThanOrEqual(prev.modifiers.pitchScale);
        expect(lvl.modifiers.obstacleSpacingScale).toBeLessThanOrEqual(
          prev.modifiers.obstacleSpacingScale,
        );
      }
    }

    for (let bandStart = 0; bandStart < levels.length; bandStart += 3) {
      const opener = levels[bandStart]!;
      const mid = levels[bandStart + 1]!;
      const capstone = levels[bandStart + 2]!;
      expect(opener.clockLimitSec).toBeGreaterThan(mid.clockLimitSec);
      expect(mid.clockLimitSec).toBeGreaterThan(capstone.clockLimitSec);
    }

    expect(getCampaignLevelDef(0)).toBeUndefined();
    expect(getCampaignLevelDef(13)).toBeUndefined();
    expect(resolveGoalGateChoice(-18.5)).toBe('replay');
    expect(resolveGoalGateChoice(-9.25)).toBe('next');
    expect(resolveGoalGateChoice(0)).toBe('next');
    expect(resolveGoalGateChoice(9.25)).toBe('next');
    expect(resolveGoalGateChoice(18.5)).toBe('restart');
  });

  it('defines finite non-negative per-stage terrainFeatures weights across all 5 playable stages and none on Goal Stage', () => {
    const stages = getAllStages();
    let totalNone = 0;
    let totalDivider = 0;
    let totalHalfpipe = 0;
    let totalCrevasse = 0;
    let totalSideSpur = 0;
    let totalTreePipe = 0;
    let totalPowderGully = 0;

    for (const stage of stages) {
      const tf = stage.terrainFeatures;
      expect(tf, `${stage.id} terrainFeatures`).toBeDefined();
      expect(isValidStageTerrainFeaturesSpec(tf), `${stage.id} valid spec`).toBe(true);
      expect(tf!.bankedBermChance).toBeDefined();
      expect(tf!.bankedBermChance!).toBeGreaterThan(0);
      expect(tf!.bankedBermChance!).toBeLessThanOrEqual(1);

      const mw = tf!.macroFeatureWeights;
      expect(mw, `${stage.id} macroFeatureWeights`).toBeDefined();
      const wNone = sanitizeNonNegativeWeight(mw?.none);
      const wDivider = sanitizeNonNegativeWeight(mw?.islandDivider);
      const wHalfpipe = sanitizeNonNegativeWeight(mw?.halfpipe);
      const wCrevasse = sanitizeNonNegativeWeight(mw?.crevasse);
      const wSideSpur = sanitizeNonNegativeWeight(mw?.sideSpur);
      expect(
        wNone + wDivider + wHalfpipe + wCrevasse + wSideSpur,
        `${stage.id} macroFeatureWeights sum`,
      ).toBeCloseTo(1.0, 5);
      // Authoritative divider weight lives in terrainFeatures; avoid redundant stage-level layout drift
      expect(stage.layout.islandDividerChance, `${stage.id} no duplicate divider chance`).toBeUndefined();

      totalNone += wNone;
      totalDivider += wDivider;
      totalHalfpipe += wHalfpipe;
      totalCrevasse += wCrevasse;
      totalSideSpur += wSideSpur;
      totalTreePipe += sanitizeNonNegativeWeight(tf!.sideSpurThemeWeights?.treeHalfpipe);
      totalPowderGully += sanitizeNonNegativeWeight(tf!.sideSpurThemeWeights?.powderGully);
    }

    // Halfpipes live exclusively inside SideSpurs (`treeHalfpipe`), never on main trails.
    expect(totalHalfpipe).toBe(0);
    expect(totalNone).toBeGreaterThan(0);
    expect(totalDivider).toBeGreaterThan(0);
    expect(totalCrevasse).toBeGreaterThan(0);
    expect(totalSideSpur).toBeGreaterThan(0);
    expect(totalTreePipe).toBeGreaterThan(0);
    expect(totalPowderGully).toBeGreaterThan(0);

    // 2x average segment lengths (~500-620 m) across all 5 playable stages; Goal Stage stays [200, 200]
    for (const stage of stages) {
      expect(stage.layout.forkIntervalM[0]).toBeGreaterThanOrEqual(500);
      expect(stage.layout.forkIntervalM[1]).toBeLessThanOrEqual(620);
      expect(stage.layout.forkIntervalM[1]).toBeGreaterThan(stage.layout.forkIntervalM[0]);
    }
    expect(getStageDef(GOAL_STAGE_ID)?.layout.forkIntervalM).toEqual([200, 200]);

    // Goal Stage must never opt into terrain features
    expect(getStageDef(GOAL_STAGE_ID)?.terrainFeatures).toBeUndefined();

    // Validator & sanitizers reject NaN, Infinity, negative weights, and out-of-range probabilities
    expect(isValidStageTerrainFeaturesSpec(undefined)).toBe(true);
    expect(isValidStageTerrainFeaturesSpec({ bankedBermChance: -0.1 })).toBe(false);
    expect(isValidStageTerrainFeaturesSpec({ bankedBermChance: 1.2 })).toBe(false);
    expect(isValidStageTerrainFeaturesSpec({ bankedBermChance: Number.NaN })).toBe(false);
    expect(isValidStageTerrainFeaturesSpec({ bankedBermChance: Number.POSITIVE_INFINITY })).toBe(false);
    expect(isValidStageTerrainFeaturesSpec({ macroFeatureWeights: { halfpipe: -1 } })).toBe(false);
    expect(isValidStageTerrainFeaturesSpec({ macroFeatureWeights: { crevasse: Number.NaN } })).toBe(false);
    expect(isValidStageTerrainFeaturesSpec({ macroFeatureWeights: { islandDivider: -0.2 } })).toBe(false);
    expect(isValidStageTerrainFeaturesSpec({ macroFeatureWeights: { sideSpur: Number.POSITIVE_INFINITY } })).toBe(false);
    expect(isValidStageTerrainFeaturesSpec({ sideSpurThemeWeights: { powderGully: -0.5 } })).toBe(false);
    expect(isValidStageTerrainFeaturesSpec({ sideSpurThemeWeights: { treeHalfpipe: Number.POSITIVE_INFINITY } })).toBe(false);

    expect(sanitizeNonNegativeWeight(undefined)).toBe(0);
    expect(sanitizeNonNegativeWeight(-2)).toBe(0);
    expect(sanitizeNonNegativeWeight(Number.NaN)).toBe(0);
    expect(sanitizeNonNegativeWeight(Number.POSITIVE_INFINITY)).toBe(0);
    expect(sanitizeNonNegativeWeight(0.35)).toBe(0.35);

    expect(sanitizeUnitProbability(undefined)).toBe(0);
    expect(sanitizeUnitProbability(-0.2)).toBe(0);
    expect(sanitizeUnitProbability(Number.NaN)).toBe(0);
    expect(sanitizeUnitProbability(1.5)).toBe(1);
    expect(sanitizeUnitProbability(0.45)).toBe(0.45);
  });

  it('resolves Alpine Village Goal Stage themes for Ch 1-12 with V-funnel stagger, rapid growth, zero sled/lanterns, and building grandeur progression', () => {
    expect(DELIVERY_ZONES).toBeDefined();
    expect(Object.keys(DELIVERY_ZONES)).toHaveLength(3);

    for (let ch = 1; ch <= 12; ch++) {
      expect(resolveGoalStageTheme(ch)).toBe('alpine_village');
    }
    for (const ch of [0, -1, 13, 99, Number.NaN, Infinity, undefined, null]) {
      expect(resolveGoalStageTheme(ch)).toBe('none');
    }

    // Proportionality constant k = 1.0 and exact Sact / estimatedMaxAchievable scaling (Ch 2 badger: 0.55 * 4000 = 2200)
    expect(GOAL_VILLAGE_CHEER_PROPORTIONALITY_K).toBe(1.0);
    expect(resolveGoalVillageEstimatedMaxScore(4000, 2)).toBeCloseTo(2200, 6);
    expect(resolveGoalVillageEstimatedMaxScore(0, 2)).toBe(4500);
    expect(computeGoalVillageCheerRatio(0, 4000, 2)).toBe(0);
    expect(computeGoalVillageCheerRatio(-100, 4000, 2)).toBe(0);
    expect(computeGoalVillageCheerRatio(1100, 4000, 2)).toBeCloseTo(0.5, 6);
    expect(computeGoalVillageCheerRatio(2200, 4000, 2)).toBeCloseTo(1.0, 6);
    expect(computeGoalVillageCheerRatio(4000, 4000, 2)).toBe(1.0);
    expect(computeGoalVillageCheerRatio(550, 4000, 2, 2.0)).toBeCloseTo(0.5, 6);
    expect(computeGoalVillageCheerRatio(2250, 0, 2)).toBeCloseTo(0.5, 6);

    expect(computeGoalVillageSideCheerRatio(0, 4000, 2)).toBe(0);
    expect(computeGoalVillageSideCheerRatio(1100, 4000, 2)).toBeCloseTo(0.25, 6);
    expect(computeGoalVillageSideCheerRatio(2200, 4000, 2)).toBeCloseTo(0.5, 6);
    expect(computeGoalVillageSideCheerRatio(4000, 4000, 2)).toBeCloseTo(10 / 11, 6);
    expect(computeGoalVillageSideCheerRatio(2200, 4000, 2, 2.0)).toBeCloseTo(1.0, 6);

    // Shared M/N duty-cycle window helper preserves exact activeSec / windowSec === ratio
    const dutyOut = createGoalVillageDutyWindowOut();
    computeGoalVillageDutyWindow(0, 0.5, 0.45, dutyOut);
    expect(dutyOut.activeSec).toBe(0);
    expect(dutyOut.windowSec).toBe(0);

    for (const r of [0.25, 0.5, 0.75, 1.0]) {
      for (const u of [0, 0.35, 0.7, 1.0]) {
        computeGoalVillageDutyWindow(r, u, 0.45, dutyOut);
        expect(dutyOut.windowSec).toBeGreaterThanOrEqual(GOAL_VILLAGE_CHEER_WINDOW_MIN_SEC);
        expect(dutyOut.windowSec).toBeLessThanOrEqual(GOAL_VILLAGE_CHEER_WINDOW_MAX_SEC);
        expect(dutyOut.activeSec / dutyOut.windowSec).toBeCloseTo(r, 6);
      }
    }

    // Tiny ratio stretches N cleanly to preserve exact M/N without clipped micro-bursts
    computeGoalVillageDutyWindow(0.05, 0.2, 0.45, dutyOut);
    expect(dutyOut.activeSec).toBeCloseTo(0.45, 6);
    expect(dutyOut.windowSec).toBeCloseTo(9.0, 6);
    expect(dutyOut.activeSec / dutyOut.windowSec).toBeCloseTo(0.05, 6);

    // Independent per-side deterministic M/N timelines obey entry delay, offset bounds, exact ratio, prompt welcome, and large-t safety
    const tl = createGoalVillageCheerTimelineSample();
    const tlRight = createGoalVillageCheerTimelineSample();
    sampleGoalVillageCheerTimeline(0.1, 1337, 1.0, tl, -1);
    expect(tl.active).toBe(false);
    sampleGoalVillageCheerTimeline(10.0, 1337, 0, tl, 1);
    expect(tl.active).toBe(false);
    for (const r of [0.05, 0.15, 0.25, 0.5, 1.0]) {
      let promptWelcomeCount = 0;
      for (const side of [-1, 1] as const) {
        const seenCycles = new Set<number>();
        let t = GOAL_VILLAGE_CHEER_ENTRY_DELAY_SEC + 0.001;
        for (let k = 0; k < 16; k++) {
          sampleGoalVillageCheerTimeline(t, 1337, r, tl, side);
          expect(tl.activeSec / tl.windowSec).toBeCloseTo(r, 6);
          expect(tl.burstStartSec).toBeGreaterThanOrEqual(0);
          expect(tl.burstStartSec + tl.activeSec).toBeLessThanOrEqual(tl.windowSec + 1e-6);
          if (k === 0 && r < 1.0 && tl.burstStartSec <= GOAL_VILLAGE_CHEER_WELCOME_MAX_OFFSET_SEC + 1e-6) {
            promptWelcomeCount++;
          }
          const hops = tl.activeSec / GOAL_VILLAGE_CHEER_HOP_CYCLE_SEC;
          expect(Math.abs(hops - Math.round(hops))).toBeLessThan(1e-6);
          expect(Math.round(hops)).toBeGreaterThanOrEqual(GOAL_VILLAGE_CHEER_MIN_HOPS);
          expect(tl.continuous).toBe(r === 1.0);
          if (r === 1.0) expect(tl.active).toBe(true);
          seenCycles.add(tl.cycleIndex);
          t += tl.windowSec;
        }
        expect(seenCycles.size).toBe(16);
      }
      if (r < 1.0) {
        expect(promptWelcomeCount).toBeGreaterThanOrEqual(1);
      }
    }
    // Left and Right schedules differ independently for the same seed
    sampleGoalVillageCheerTimeline(GOAL_VILLAGE_CHEER_ENTRY_DELAY_SEC + 1.0, 1337, 0.25, tl, -1);
    sampleGoalVillageCheerTimeline(GOAL_VILLAGE_CHEER_ENTRY_DELAY_SEC + 1.0, 1337, 0.25, tlRight, 1);
    expect(
      tl.windowSec !== tlRight.windowSec || tl.burstStartSec !== tlRight.burstStartSec,
    ).toBe(true);

    const tlLargeA = createGoalVillageCheerTimelineSample();
    const tlLargeB = createGoalVillageCheerTimelineSample();
    sampleGoalVillageCheerTimeline(50000.25, 777, 0.25, tlLargeA, -1);
    sampleGoalVillageCheerTimeline(50000.25, 777, 0.25, tlLargeB, -1);
    expect(tlLargeA).toEqual(tlLargeB);
    expect(tlLargeA.activeSec / tlLargeA.windowSec).toBeCloseTo(0.25, 6);

    // Legacy compatibility helpers track generated Ch 2 railing cleanly
    expect(computeGoalVillageFenceHalfWidth(124.2)).toBeCloseTo(24.7, 1);
    expect(Number.isFinite(computeGoalVillageFenceSlope(100))).toBe(true);

    // Determinism & seed randomness
    const ch2A = generateGoalVillageLayout(2, 1337);
    const ch2B = generateGoalVillageLayout(2, 1337);
    const ch2C = generateGoalVillageLayout(2, 9999);
    expect(ch2A).toEqual(ch2B);
    expect(ch2A.landmarks.map((l) => `${l.s.toFixed(2)}:${l.x.toFixed(2)}`)).not.toEqual(
      ch2C.landmarks.map((l) => `${l.s.toFixed(2)}:${l.x.toFixed(2)}`),
    );

    const obbOffsets: ReadonlyArray<readonly [number, number]> = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ];
    const sample = createGoalVillageRailSampleOut();
    const seeds = [101, 4242, 7777, 1337, 99991, 1438137473];
    const ratioByCh: Record<number, number> = { 3: 0, 6: 0, 12: 0 };

    for (const seed of seeds) {
      const countByCh = new Map<number, number>();
      for (let ch = 1; ch <= 12; ch++) {
        const layout = generateGoalVillageLayout(ch, seed);
        countByCh.set(ch, layout.buildingCount);

        // Zero sled, cargo shed, or pole lanterns anywhere in village
        for (const lm of layout.landmarks) {
          expect(lm.id, `ch${ch} s${seed} no sled`).not.toContain('goal_sled');
          expect(lm.id, `ch${ch} s${seed} no shed`).not.toContain('goal_cargo_shed');
          expect(lm.id, `ch${ch} s${seed} no lantern`).not.toContain('lantern');
          if (lm.visual.kind === 'procedural') {
            expect(lm.visual.preset, `ch${ch} s${seed} no lantern preset`).not.toBe('lantern');
            expect(lm.visual.preset, `ch${ch} s${seed} no sled preset`).not.toBe('sled');
            expect(lm.visual.preset, `ch${ch} s${seed} no shed preset`).not.toBe('shed');
          }
        }

        // Strictly increasing s on both organic railings
        for (const rail of [layout.leftRail, layout.rightRail]) {
          expect(rail.s.length).toBeGreaterThanOrEqual(8);
          for (let i = 1; i < rail.s.length; i++) {
            expect(rail.s[i]!).toBeGreaterThan(rail.s[i - 1]!);
          }
        }

        // Exact rotated OBB-vs-railing clearance across all 12 chapters
        for (const lm of layout.landmarks) {
          if (!lm.collider) continue;
          const side: -1 | 1 = lm.x < 0 ? -1 : 1;
          const rail = side === -1 ? layout.leftRail : layout.rightRail;
          const yaw = typeof lm.yawPolicy === 'number' ? lm.yawPolicy : 0;
          const scale = lm.visual.kind === 'procedural' || lm.visual.kind === 'mesh' ? (lm.visual.scale ?? 1) : 1;
          const cosY = Math.cos(yaw);
          const sinY = Math.sin(yaw);
          const offX = lm.collider.offsetX ?? 0;
          const offZ = lm.collider.offsetZ ?? 0;
          for (const [sx, sz] of obbOffsets) {
            const lx = (offX + sx * lm.collider.halfWidth) * scale;
            const lz = (offZ + sz * lm.collider.halfDepth) * scale;
            const cornerX = lm.x + lx * cosY + lz * sinY;
            const cornerS = lm.s + lx * sinY - lz * cosY;
            expect(cornerS, `ch${ch} s${seed} ${lm.id} gate margin`).toBeLessThanOrEqual(122.0);
            if (cornerS < rail.s[0]!) {
              expect(
                side * cornerX,
                `ch${ch} s${seed} ${lm.id} upstream shoulder`,
              ).toBeGreaterThanOrEqual(Math.abs(rail.x[0]!) + 0.65);
            } else {
              sampleGoalVillageRailSide(rail, cornerS, sample);
              expect(sample.active, `ch${ch} s${seed} ${lm.id} rail sample`).toBe(true);
              expect(
                side * (cornerX - sample.x),
                `ch${ch} s${seed} ${lm.id} OBB rail margin`,
              ).toBeGreaterThanOrEqual(0.65);
            }
          }
        }

        const buildings = layout.landmarks.filter((lm) => lm.id.startsWith('building_'));
        expect(buildings.length).toBe(layout.buildingCount);

        // V-funnel non-occlusion invariant for front-row buildings on each side
        for (const prefix of ['building_L_', 'building_R_'] as const) {
          const sideFront = buildings
            .filter((b) => b.id.startsWith(prefix))
            .sort((a, b) => b.s - a.s);
          let prevAbsX = -Infinity;
          let prevRay = -Infinity;
          for (const b of sideFront) {
            const absX = Math.abs(b.x);
            if (Number.isFinite(prevAbsX)) {
              expect(absX, `ch${ch} s${seed} ${b.id} V-funnel wider`).toBeGreaterThanOrEqual(prevAbsX);
            }
            if (b.s >= 72.0) {
              const ray = absX / Math.max(8, b.s - 54.5);
              if (Number.isFinite(prevRay)) {
                expect(ray, `ch${ch} s${seed} ${b.id} camera ray`).toBeGreaterThanOrEqual(prevRay + 0.06);
              }
              prevRay = ray;
            }
            prevAbsX = absX;
          }
        }

        // Building unlock rules, strict church cap (<= 1 per side), and pool headroom
        const byVariant = new Map<string, number>();
        let churchL = 0;
        let churchR = 0;
        for (const b of buildings) {
          const v = b.visual.kind === 'procedural' ? (b.visual.variant ?? '') : '';
          byVariant.set(v, (byVariant.get(v) ?? 0) + 1);
          if (v === 'village_church') {
            if (b.x < 0) churchL++;
            else churchR++;
          }
        }
        expect(churchL, `ch${ch} s${seed} church L <= 1`).toBeLessThanOrEqual(1);
        expect(churchR, `ch${ch} s${seed} church R <= 1`).toBeLessThanOrEqual(1);

        if (ch <= 2) {
          expect(byVariant.get('village_timber_house') ?? 0, `ch${ch} no house2`).toBe(0);
        } else {
          expect(byVariant.get('village_timber_house') ?? 0, `ch${ch} house2 debut`).toBeGreaterThanOrEqual(1);
        }
        if (ch <= 3) {
          expect(byVariant.get('village_church') ?? 0, `ch${ch} no church`).toBe(0);
        } else {
          expect(byVariant.get('village_church') ?? 0, `ch${ch} church debut`).toBeGreaterThanOrEqual(1);
        }
        if (ch <= 5) {
          expect(byVariant.get('village_grand_chalet') ?? 0, `ch${ch} no chalet`).toBe(0);
        } else {
          expect(byVariant.get('village_grand_chalet') ?? 0, `ch${ch} chalet debut`).toBeGreaterThanOrEqual(1);
        }

        expect(byVariant.get('folk_log') ?? 0, `ch${ch} s${seed} folk_log`).toBeLessThanOrEqual(18);
        expect(byVariant.get('village_cottage') ?? 0, `ch${ch} s${seed} cottage`).toBeLessThanOrEqual(14);
        expect(byVariant.get('folk_aframe') ?? 0, `ch${ch} s${seed} aframe`).toBeLessThanOrEqual(12);
        expect(byVariant.get('village_timber_house') ?? 0, `ch${ch} s${seed} timber`).toBeLessThanOrEqual(20);
        expect(byVariant.get('village_grand_chalet') ?? 0, `ch${ch} s${seed} chalet`).toBeLessThanOrEqual(20);
        expect(byVariant.get('village_church') ?? 0, `ch${ch} s${seed} church`).toBeLessThanOrEqual(4);

        if (ch === 3 || ch === 6 || ch === 12) {
          const nonChurch = buildings.length - (byVariant.get('village_church') ?? 0);
          const grandCount =
            (byVariant.get('village_timber_house') ?? 0) +
            (byVariant.get('village_grand_chalet') ?? 0);
          ratioByCh[ch] = (ratioByCh[ch] ?? 0) + grandCount / Math.max(1, nonChurch);
        }

        if (ch === 12) {
          const minFrontS = Math.min(...buildings.map((b) => b.s));
          expect(minFrontS, `ch12 s${seed} fills nearly entire stage`).toBeLessThanOrEqual(24.0);
        }

        // Pairwise building & spectator clearance checks on Ch 1, 3, 6, 12
        if (ch === 1 || ch === 3 || ch === 6 || ch === 12) {
          const nonBuildingProps = layout.landmarks.filter(
            (lm) =>
              lm.id.startsWith('mailbox_') ||
              lm.id.startsWith('firewood_') ||
              lm.id.startsWith('festive_pine_'),
          );
          for (let i = 0; i < buildings.length; i++) {
            const a = buildings[i]!;
            for (let j = i + 1; j < buildings.length; j++) {
              const b = buildings[j]!;
              expect(
                Math.hypot(a.s - b.s, a.x - b.x),
                `ch${ch} s${seed} ${a.id} vs ${b.id}`,
              ).toBeGreaterThanOrEqual(7.0);
            }
          }
          let behindCount = 0;
          let frontCount = 0;
          for (const spec of layout.spectators) {
            const rail = spec.x < 0 ? layout.leftRail : layout.rightRail;
            sampleGoalVillageRailSide(rail, spec.s, sample);
            const isBehind = sample.active && (spec.x < 0 ? spec.x < sample.x : spec.x > sample.x);
            if (isBehind) {
              behindCount++;
              for (const prop of nonBuildingProps) {
                expect(
                  Math.hypot(spec.s - prop.s, spec.x - prop.x),
                  `ch${ch} s${seed} kid vs ${prop.id}`,
                ).toBeGreaterThanOrEqual(1.3);
              }
            } else {
              frontCount++;
            }
          }
          expect(behindCount, `ch${ch} s${seed} behind kids`).toBeGreaterThan(frontCount);
          expect(frontCount, `ch${ch} s${seed} front kids`).toBeGreaterThanOrEqual(1);
        }
      }

      expect(countByCh.get(1), `s${seed} ch1 >= 6`).toBeGreaterThanOrEqual(6);
      expect(countByCh.get(6), `s${seed} ch6 >= 16`).toBeGreaterThanOrEqual(16);
      expect(countByCh.get(12), `s${seed} ch12 >= 30`).toBeGreaterThanOrEqual(30);
      expect(countByCh.get(1)!).toBeLessThan(countByCh.get(3)!);
      expect(countByCh.get(3)!).toBeLessThan(countByCh.get(6)!);
      expect(countByCh.get(6)!).toBeLessThan(countByCh.get(12)!);
    }

    const avg3 = ratioByCh[3]! / seeds.length;
    const avg6 = ratioByCh[6]! / seeds.length;
    const avg12 = ratioByCh[12]! / seeds.length;
    expect(avg6).toBeGreaterThan(avg3);
    expect(avg12).toBeGreaterThan(avg6);
    expect(avg12).toBeGreaterThanOrEqual(0.7);
  });

  it('exposes consistent shared camera clearance specs and hazard envelopes', () => {
    expect(computeGateHalfSpanM(undefined)).toBe(GATE_CLEARANCE_SPECS.defaultHalfSpanM);
    expect(computeGateHalfSpanM(10)).toBeCloseTo(7.2, 5);
    expect(computeGateHalfSpanM(2)).toBe(GATE_CLEARANCE_SPECS.minHalfSpanM);
    expect(computeGateHalfSpanM(30)).toBe(GATE_CLEARANCE_SPECS.maxHalfSpanM);
    expect(computeGateCameraClearHeightM(7.2)).toBeCloseTo(5.43, 2);
    expect(computeGateCameraClearHeightM(13.2)).toBeCloseTo(4.219, 2);
    expect(CAMERA_CANOPY_CLEARANCE_SPECS.offPisteRampStartWeight).toBeGreaterThan(
      SCENERY_SPAWN_SPECS.pisteWeightMax,
    );
    expect(SCENERY_SPAWN_SPECS.minNormalY).toBeCloseTo(0.78, 5);
    expect(CAMERA_CANOPY_CLEARANCE_SPECS.offPisteMinNormalY).toBeLessThanOrEqual(
      SCENERY_SPAWN_SPECS.minNormalY,
    );

    const out = { radius: 0, height: 0, topMarginM: 0 };
    const pine = getHazardDef('pine_tree')!;
    resolveHazardCameraEnvelope(pine, pine.collider.radius, pine.collider.height, 1.2, out);
    expect(out.radius).toBeCloseTo(2.1 * 1.2, 5);
    expect(out.height).toBeCloseTo(7.2 * 1.2, 5);
    expect(out.topMarginM).toBeCloseTo(1.15, 5);

    const boulder = getHazardDef('boulder_large')!;
    resolveHazardCameraEnvelope(boulder, boulder.collider.radius, boulder.collider.height, 1.85, out);
    expect(out.radius).toBeCloseTo(2.45, 5);
    expect(out.height).toBeCloseTo(4.6, 5);
    expect(out.topMarginM).toBeCloseTo(0.95, 5);
  });

  it('resolves off-piste scenery colliders and shared variant proportions across all 5 species', () => {
    expect(OFF_PISTE_COLLISION_PISTE_WEIGHT_MAX).toBeGreaterThan(SCENERY_SPAWN_SPECS.pisteWeightMax);

    const colOut = {
      collisionRadius: 0,
      collisionHeight: 0,
      collisionEffect: 'none' as 'none' | 'stumble' | 'wipeout',
    };
    resolveOffPisteSceneryCollider('pine_green', 4.8, 5.2, 8.0, colOut);
    expect(colOut.collisionEffect).toBe('wipeout');
    expect(colOut.collisionRadius).toBeCloseTo(0.6, 5);
    expect(colOut.collisionHeight).toBeCloseTo(6.8, 5);

    resolveOffPisteSceneryCollider('pine_frosted', 10.0, 6.0, 9.0, colOut);
    expect(colOut.collisionEffect).toBe('wipeout');
    expect(colOut.collisionRadius).toBe(0.78);

    resolveOffPisteSceneryCollider('rock_crag', 2.4, 2.5, 3.0, colOut, 'large_boulder');
    expect(colOut.collisionEffect).toBe('wipeout');
    expect(colOut.collisionRadius).toBeCloseTo(1.1, 5);
    const cragRenderedH = computeOffPisteRockRenderedHeight('large_boulder', 2.5, 3.0);
    expect(colOut.collisionHeight).toBeCloseTo(cragRenderedH * 0.88, 5);

    // Low flat_ledge and tall spiky_shard match clamped rendered height rather than raw rule height
    resolveOffPisteSceneryCollider('alpine_rock', 2.0, 2.0, 1.8, colOut, 'flat_ledge');
    expect(colOut.collisionEffect).toBe('stumble');
    expect(colOut.collisionRadius).toBeCloseTo(0.84, 5);
    expect(colOut.collisionHeight).toBeCloseTo(
      computeOffPisteRockRenderedHeight('flat_ledge', 2.0, 1.8) * 0.85,
      5,
    );
    expect(colOut.collisionHeight).toBeLessThan(0.7);

    resolveOffPisteSceneryCollider('alpine_rock', 2.5, 2.5, 1.3, colOut, 'spiky_shard');
    expect(colOut.collisionHeight).toBeCloseTo(
      computeOffPisteRockRenderedHeight('spiky_shard', 2.5, 1.3) * 0.85,
      5,
    );
    expect(colOut.collisionHeight).toBeGreaterThan(2.4);

    // Giant custom rock width clamps strictly at OFF_PISTE_MAX_COLLIDER_RADIUS_M
    resolveOffPisteSceneryCollider('rock_crag', 6.0, 6.0, 4.0, colOut, 'spiky_shard');
    expect(colOut.collisionRadius).toBe(OFF_PISTE_MAX_COLLIDER_RADIUS_M);

    // All default tier rules stay strictly within OFF_PISTE_MAX_COLLIDER_RADIUS_M
    for (const rule of DEFAULT_SCENERY_TIER_RULES) {
      resolveOffPisteSceneryCollider(
        rule.species,
        rule.widthRange[1],
        rule.widthRange[1],
        rule.heightRange[1],
        colOut,
      );
      expect(colOut.collisionRadius).toBeLessThanOrEqual(OFF_PISTE_MAX_COLLIDER_RADIUS_M);
    }

    expect(resolveOffPisteImpactSpec('pine_green')?.hazardId).toBe('off_piste_pine');
    expect(resolveOffPisteImpactSpec('pine_frosted')?.effect).toBe('wipeout');
    expect(resolveOffPisteImpactSpec('rock_crag')?.hazardId).toBe('off_piste_crag');
    expect(resolveOffPisteImpactSpec('alpine_rock')?.effect).toBe('stumble');
    expect(resolveOffPisteImpactSpec('snow_shrub')).toBeNull();

    resolveOffPisteSceneryCollider('snow_shrub', 2.2, 2.4, 1.8, colOut);
    expect(colOut.collisionEffect).toBe('none');
    expect(colOut.collisionRadius).toBe(0);
    expect(colOut.collisionHeight).toBe(0);

    const dimOut = { width: 0, height: 0 };
    applySceneryVariantProportions('pine_green', 0.0, 5.0, 8.0, dimOut);
    expect(dimOut).toEqual({ width: 5.0, height: 8.0 });

    const g1 = GREEN_TREE_VARIANT_PROPORTIONS[1]!;
    applySceneryVariantProportions('pine_green', 0.25, 5.0, 8.0, dimOut);
    expect(dimOut.height).toBeCloseTo(8.0 * g1.heightScale, 5);
    expect(dimOut.width).toBeCloseTo(dimOut.height * g1.aspect, 5);

    const f2 = FROSTED_TREE_VARIANT_PROPORTIONS[2]!;
    applySceneryVariantProportions('pine_frosted', 0.5, 5.0, 8.0, dimOut);
    expect(dimOut.height).toBeCloseTo(8.0 * f2.heightScale, 5);
    expect(dimOut.width).toBeCloseTo(dimOut.height * f2.aspect, 5);

    const s4 = SHRUB_VARIANT_PROPORTIONS[4]!;
    applySceneryVariantProportions('snow_shrub', 0.99, 2.0, 1.6, dimOut);
    expect(dimOut.height).toBeCloseTo(1.6 * s4.heightScale, 5);
    expect(dimOut.width).toBeCloseTo(dimOut.height * s4.aspect, 5);

    applySceneryVariantProportions('alpine_rock', 0.4, 2.2, 1.5, dimOut);
    expect(dimOut).toEqual({ width: 2.2, height: 1.5 });
  });

  it('defines valid band-specific chapter star ratio thresholds and evaluates 0..3 stars cleanly', () => {
    const bands = ['badger', 'gnome', 'fox', 'jackalope'] as const;
    for (let i = 0; i < bands.length; i++) {
      const t = CHAPTER_STAR_RATIO_THRESHOLDS_BY_BAND[bands[i]!];
      expect(t.twoStar).toBeGreaterThan(0);
      expect(t.threeStar).toBeGreaterThan(t.twoStar);
      expect(t.threeStar).toBeLessThan(1);
      if (i > 0) {
        const prev = CHAPTER_STAR_RATIO_THRESHOLDS_BY_BAND[bands[i - 1]!];
        expect(t.twoStar).toBeLessThan(prev.twoStar);
        expect(t.threeStar).toBeLessThan(prev.threeStar);
      }
    }

    expect(resolveChapterStarThresholds(1)).toEqual(CHAPTER_STAR_RATIO_THRESHOLDS_BY_BAND.badger);
    expect(resolveChapterStarThresholds(5)).toEqual(CHAPTER_STAR_RATIO_THRESHOLDS_BY_BAND.gnome);
    expect(resolveChapterStarThresholds(8)).toEqual(CHAPTER_STAR_RATIO_THRESHOLDS_BY_BAND.fox);
    expect(resolveChapterStarThresholds(12)).toEqual(CHAPTER_STAR_RATIO_THRESHOLDS_BY_BAND.jackalope);

    for (let i = 0; i < bands.length; i++) {
      const band = bands[i]!;
      const t = CHAPTER_STAR_RATIO_THRESHOLDS_BY_BAND[band];
      const est = CHAPTER_ESTIMATED_MAX_ACHIEVABLE_RATIO_BY_BAND[band];
      expect(est).toBeGreaterThan(t.threeStar);
      expect(est).toBeLessThanOrEqual(1);
      if (i > 0) {
        expect(est).toBeLessThan(CHAPTER_ESTIMATED_MAX_ACHIEVABLE_RATIO_BY_BAND[bands[i - 1]!]);
      }
    }
    expect(resolveChapterEstimatedMaxAchievableRatio(1)).toBe(0.55);
    expect(resolveChapterEstimatedMaxAchievableRatio(5)).toBe(0.52);
    expect(resolveChapterEstimatedMaxAchievableRatio(8)).toBe(0.5);
    expect(resolveChapterEstimatedMaxAchievableRatio(12)).toBe(0.37);
    expect(resolveChapterEstimatedMaxAchievableRatio(undefined)).toBe(0.55);
    expect(resolveChapterEstimatedMaxAchievableRatio(null)).toBe(0.55);
    expect(resolveChapterEstimatedMaxAchievableRatio(Number.NaN)).toBe(0.55);
    expect(resolveChapterEstimatedMaxAchievableRatio(99)).toBe(0.55);

    // Same (levelScore=3600, levelMaxScore=10000) yields strictly increasing cheer ratios across bands
    const rCh1 = computeGoalVillageCheerRatio(3600, 10000, 1);
    const rCh5 = computeGoalVillageCheerRatio(3600, 10000, 5);
    const rCh8 = computeGoalVillageCheerRatio(3600, 10000, 8);
    const rCh12 = computeGoalVillageCheerRatio(3600, 10000, 12);
    expect(rCh1).toBeCloseTo(3600 / 5500, 6);
    expect(rCh5).toBeCloseTo(3600 / 5200, 6);
    expect(rCh8).toBeCloseTo(0.72, 6);
    expect(rCh12).toBeCloseTo(3600 / 3700, 6);
    expect(computeGoalVillageSideCheerRatio(3700, 10000, 12)).toBeCloseTo(0.5, 6);
    expect(rCh1).toBeLessThan(rCh5);
    expect(rCh5).toBeLessThan(rCh8);
    expect(rCh8).toBeLessThan(rCh12);

    expect(computeChapterScoreRatio(0, 10000, 1)).toBe(0);
    expect(computeChapterScoreRatio(Number.NaN, 10000, 1)).toBe(0);
    expect(computeChapterScoreRatio(15000, 10000, 1)).toBe(1);
    // Fallback denominator when levelMaxScore <= 0 uses max(2500, 1500 * treeDepth)
    const ch1 = getCampaignLevelDef(1)!;
    expect(computeChapterScoreRatio(1500 * ch1.treeDepth * 0.5, 0, 1)).toBeCloseTo(0.5, 6);

    // Uncompleted always yields 0 stars
    expect(evaluateChapterStars(9999, 10000, 1, false)).toBe(0);
    // Band 1 (badger: 0.28 / 0.42)
    expect(evaluateChapterStars(0, 10000, 1, true)).toBe(1);
    expect(evaluateChapterStars(2799, 10000, 1, true)).toBe(1);
    expect(evaluateChapterStars(2800, 10000, 1, true)).toBe(2);
    expect(evaluateChapterStars(4199, 10000, 1, true)).toBe(2);
    expect(evaluateChapterStars(4200, 10000, 1, true)).toBe(3);
    // Band 2 (gnome: 0.25 / 0.39)
    expect(evaluateChapterStars(2499, 10000, 5, true)).toBe(1);
    expect(evaluateChapterStars(2500, 10000, 5, true)).toBe(2);
    expect(evaluateChapterStars(3900, 10000, 5, true)).toBe(3);
    // Band 3 (fox: 0.22 / 0.33)
    expect(evaluateChapterStars(2199, 10000, 8, true)).toBe(1);
    expect(evaluateChapterStars(2200, 10000, 8, true)).toBe(2);
    expect(evaluateChapterStars(3299, 10000, 8, true)).toBe(2);
    expect(evaluateChapterStars(3300, 10000, 8, true)).toBe(3);
    // Band 4 (jackalope: 0.19 / 0.29)
    expect(evaluateChapterStars(1899, 10000, 12, true)).toBe(1);
    expect(evaluateChapterStars(1900, 10000, 12, true)).toBe(2);
    expect(evaluateChapterStars(2900, 10000, 12, true)).toBe(3);
  });

  it('strictly ranks every legal fork pair across all 12 campaign chapters and Endless stages with opportunity-based tuning', () => {
    const powder = getStageDef('powder-bowl')!;
    const sunny = getStageDef('sunny-blue')!;
    const gorge = getStageDef('granite-gorge')!;
    const icy = getStageDef('icy-black')!;
    const blizzard = getStageDef('blizzard-ridge')!;
    expect(powder.terrain.slalomGateChance).toBeLessThan(sunny.terrain.slalomGateChance);
    expect(sunny.terrain.slalomGateChance).toBeLessThan(gorge.terrain.slalomGateChance);
    expect(gorge.terrain.slalomGateChance).toBeLessThan(icy.terrain.slalomGateChance);
    expect(icy.terrain.slalomGateChance).toBeLessThan(blizzard.terrain.slalomGateChance);
    expect(blizzard.terrain.slalomGateChance).toBeLessThan(0.6);

    expect(FORK_REWARD_TUNING.easyBranchSlalomGateChanceMult).toBeLessThan(
      FORK_REWARD_TUNING.neutralBranchSlalomGateChanceMult,
    );
    expect(FORK_REWARD_TUNING.neutralBranchSlalomGateChanceMult).toBeLessThan(
      FORK_REWARD_TUNING.hardBranchSlalomGateChanceMult,
    );
    expect(FORK_REWARD_TUNING.easyBranchSetpieceGateChance).toBeLessThan(
      FORK_REWARD_TUNING.hardBranchSetpieceGateChance,
    );
    expect(FORK_REWARD_TUNING.hardBranchTripleGateMultiplier).toBe(3);
    expect(FORK_REWARD_TUNING.hardBranchTripleGateChance).toBeGreaterThan(0);
    expect(FORK_REWARD_TUNING.easyBranchPresentWeightScale[0]).toBeGreaterThan(
      FORK_REWARD_TUNING.hardBranchPresentWeightScale[0],
    );
    expect(FORK_REWARD_TUNING.hardBranchPresentWeightScale[3]).toBeGreaterThan(
      FORK_REWARD_TUNING.easyBranchPresentWeightScale[3],
    );
    expect(FORK_REWARD_TUNING.hardBranchPresentWeightScale[4]).toBeGreaterThan(
      FORK_REWARD_TUNING.easyBranchPresentWeightScale[4],
    );

    const sanitized = resolveGameplayTuning({
      forkReward: {
        hardBranchTripleGateChance: 99,
        easyBranchPresentWeightScale: [-1, Number.NaN, 2, 1, 99],
      },
    });
    expect(sanitized.forkReward.hardBranchTripleGateChance).toBe(1);
    expect(sanitized.forkReward.easyBranchPresentWeightScale[0]).toBe(0);
    expect(sanitized.forkReward.easyBranchPresentWeightScale[1]).toBe(
      FORK_REWARD_TUNING.easyBranchPresentWeightScale[1],
    );
    expect(sanitized.forkReward.easyBranchPresentWeightScale[4]).toBe(5);

    // Every legal 2-stage pair inside each campaign chapter strictly separates easier < harder
    for (const lvl of getAllCampaignLevels()) {
      for (const aId of lvl.allowedStageIds) {
        const a = getStageDef(aId)!;
        for (const bId of lvl.allowedStageIds) {
          if (aId === bId) continue;
          const b = getStageDef(bId)!;
          const pair = classifyForkPair(a, b);
          expect(
            [pair.left, pair.right].sort(),
            `L${lvl.levelNumber} ${aId} (${pair.leftScore}) vs ${bId} (${pair.rightScore})`,
          ).toEqual(['easier', 'harder']);
        }
      }
    }

    // Guaranteed crevasse stages outrank non-crevasse siblings
    for (const [easyId, hardId] of [
      ['gorge-descent', 'gorge-crevasse'],
      ['frostbite-run', 'frostbite-crevasse'],
      ['sunset-summit', 'summit-crevasse'],
      ['glacier-chute', 'glacier-squall'],
      ['razorback-pass', 'razorback-storm'],
      ['whiteout-ice', 'whiteout-wall'],
    ] as const) {
      const easy = getStageDef(easyId)!;
      const hard = getStageDef(hardId)!;
      expect(
        evaluateStageDifficultyScore(hard),
        `${hardId} must outrank ${easyId}`,
      ).toBeGreaterThan(evaluateStageDifficultyScore(easy));
    }

    // Base Endless order is strictly monotonic
    const baseOrder = ['powder-bowl', 'sunny-blue', 'granite-gorge', 'icy-black', 'blizzard-ridge'];
    for (let i = 1; i < baseOrder.length; i++) {
      const prev = getStageDef(baseOrder[i - 1]!)!;
      const cur = getStageDef(baseOrder[i]!)!;
      expect(evaluateStageDifficultyScore(cur)).toBeGreaterThan(evaluateStageDifficultyScore(prev));
    }
  });

  it('validates StageTightTurnsSpec and progressive chapter-band narrow-stage assignments', () => {
    for (const stage of getAllRegisteredStages()) {
      expect(
        isValidStageTightTurnsSpec(stage.terrain.tightTurns),
        `stage ${stage.id} has invalid tightTurns spec`,
      ).toBe(true);
    }

    // All 5 Endless Slopes base stages stay untouched
    for (const base of getAllStages()) {
      expect(base.terrain.tightTurns, `${base.id} should not enable tightTurns`).toBeUndefined();
    }

    // Negative validator checks
    const valid = getStageDef('sunlit-valley')!.terrain.tightTurns!;
    expect(isValidStageTightTurnsSpec(undefined)).toBe(true);
    expect(isValidStageTightTurnsSpec(valid)).toBe(true);
    expect(isValidStageTightTurnsSpec({ ...valid, peakClampFrac: [0, 0.7] })).toBe(false);
    expect(isValidStageTightTurnsSpec({ ...valid, peakClampFrac: [0.5, 0.99] })).toBe(false);
    expect(isValidStageTightTurnsSpec({ ...valid, peakClampFrac: [0.8, 0.6] })).toBe(false);
    expect(isValidStageTightTurnsSpec({ ...valid, sCurveSwingDeg: [30, 20] })).toBe(false);
    expect(isValidStageTightTurnsSpec({ ...valid, sCurveCountRange: [2.5, 4] })).toBe(false);
    expect(isValidStageTightTurnsSpec({ ...valid, sharpTurnDeg: [20, 70] })).toBe(false);
    expect(isValidStageTightTurnsSpec({ ...valid, sharpTurnDeg: [60, 110] })).toBe(false);
    expect(isValidStageTightTurnsSpec({ ...valid, pinchCurvatureRetention: -0.1 })).toBe(false);
    expect(isValidStageTightTurnsSpec({ ...valid, pinchCurvatureRetention: 1.1 })).toBe(false);
    expect(isValidStageTightTurnsSpec({ ...valid, motifWeights: { sCurveChain: 0, sharpCorner: 0 } })).toBe(false);
    expect(isValidStageTightTurnsSpec({ ...valid, motifWeights: { sweeping: Number.NaN } })).toBe(false);

    // Chapter breathers & non-tight stages stay untouched
    for (const nonTightId of [
      'meadow-bowl',
      'meadow-cruiser',
      'pinecrest-glade',
      'pinecrest-trail',
      'sunlit-basin',
      'cedar-hollow',
      'cedar-ridge',
      'cedar-gully',
      'switchback-bench',
      'granite-switchback',
      'gorge-runout',
      'spire-traverse',
      'alpine-spire',
      'spire-plunge',
      'glacier-moraine',
      'glacier-squall',
      'razorback-shelf',
      'razorback-pass',
      'razorback-storm',
      'whiteout-wall',
      'sunset-summit',
    ]) {
      expect(getStageDef(nonTightId)!.terrain.tightTurns, nonTightId).toBeUndefined();
    }

    // Chapter climaxes & narrow accents enable tightTurns
    for (const tightId of [
      'sunlit-valley',
      'sunlit-cut',
      'switchback-drop',
      'gorge-descent',
      'gorge-crevasse',
      'glacier-chute',
      'frostbite-ledge',
      'frostbite-run',
      'frostbite-crevasse',
      'whiteout-ice',
      'summit-crevasse',
    ]) {
      expect(getStageDef(tightId)!.terrain.tightTurns, tightId).toBeDefined();
    }

    // Peak curvature clamp fraction escalates monotonically across chapter band climaxes
    const climaxIds = [
      'sunlit-valley',
      'gorge-descent',
      'frostbite-run',
      'summit-crevasse',
    ];
    for (let i = 1; i < climaxIds.length; i++) {
      const prev = getStageDef(climaxIds[i - 1]!)!.terrain.tightTurns!;
      const cur = getStageDef(climaxIds[i]!)!.terrain.tightTurns!;
      expect(cur.peakClampFrac[0]).toBeGreaterThan(prev.peakClampFrac[0]);
      expect(cur.peakClampFrac[1]).toBeGreaterThan(prev.peakClampFrac[1]);
    }
  });
});
