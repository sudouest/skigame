import { describe, expect, it } from 'vitest';
import {
  CREATURE_BEAR_PATROL,
  CREATURES,
  DEFAULT_HAZARD_SHADOW_RADIUS_MULT,
  DEFAULT_TREE_HAZARD_SHADOW_RADIUS_MULT,
  DELIVERY_CHILD_SOLO,
  DELIVERY_SLED_DUO,
  DELIVERY_VILLAGE_PLAZA,
  DELIVERY_ZONES,
  HAZARD_BOULDER_LARGE,
  HAZARD_BOULDER_SMALL,
  HAZARD_PINE_TREE,
  HAZARDS,
  PRESENT_COMMON,
  PRESENT_DELUXE,
  PRESENT_RARE,
  PRESENT_TIERS,
  PRESENTS,
  RAMP_GENTLE,
  RAMP_STANDARD,
  RAMP_STEEP,
  RAMPS,
  demotePresentDefIdOneTier,
  getCreatureDefByRole,
  getDeliveryZoneDefByRole,
  getHazardDefByRole,
  getPresentDefByTier,
  getPresentIdByTier,
  getPresentTierIndex,
  getRampDefByTier,
  isGoalPlazaDeliveryZone,
  isHoveringPresentDef,
  isPresentTier,
  promotePresentDefId,
  rampTriggersPeakFadeCushion,
  resolveHazardRenderPool,
  resolveHazardRockSize,
  resolveHazardShadowRadiusMult,
  resolveHazardYawMode,
  resolveRampAerialDeluxeApexChance,
  resolveRampAerialSpeedMult,
  resolveRampTier,
  type DeliveryZoneDef,
  type HazardDef,
  type RampDef,
} from '../index';

describe('declarative content traits & extensibility helpers', () => {
  it('assigns explicit traits to all canonical hazards, ramps, creatures, delivery zones, and presents', () => {
    for (const def of Object.values(HAZARDS)) {
      expect(def.placementRole).toBeDefined();
      expect(def.renderPool).toBeDefined();
      expect(def.yawMode).toBeDefined();
      expect(def.shadowRadiusMult).toBeGreaterThan(0);
    }
    expect(getHazardDefByRole('framing_tree')).toBe(HAZARD_PINE_TREE);
    expect(getHazardDefByRole('low_stumble')).toBe(HAZARD_BOULDER_SMALL);
    expect(getHazardDefByRole('large_blocker')).toBe(HAZARD_BOULDER_LARGE);

    expect(resolveHazardRenderPool(HAZARD_PINE_TREE)).toBe('tree_billboard');
    expect(resolveHazardRenderPool(HAZARD_BOULDER_SMALL)).toBe('rock_mesh');
    expect(resolveHazardRenderPool(HAZARD_BOULDER_LARGE)).toBe('rock_mesh');
    expect(resolveHazardRockSize(HAZARD_BOULDER_SMALL)).toBe('small');
    expect(resolveHazardRockSize(HAZARD_BOULDER_LARGE)).toBe('large');
    expect(resolveHazardYawMode(HAZARD_PINE_TREE)).toBe('free');
    expect(resolveHazardYawMode(HAZARD_BOULDER_SMALL)).toBe('trail_aligned');
    expect(resolveHazardShadowRadiusMult(HAZARD_PINE_TREE)).toBe(
      DEFAULT_TREE_HAZARD_SHADOW_RADIUS_MULT,
    );
    expect(resolveHazardShadowRadiusMult(HAZARD_BOULDER_SMALL)).toBe(
      DEFAULT_HAZARD_SHADOW_RADIUS_MULT,
    );

    for (const ramp of Object.values(RAMPS)) {
      expect(ramp.tier).toBeDefined();
      expect(ramp.aerialSpeedMult).toBeGreaterThan(0);
      expect(ramp.aerialDeluxeApexChance).toBeGreaterThanOrEqual(0);
      expect(ramp.triggersPeakFadeCushion).toBeDefined();
    }
    expect(getRampDefByTier('gentle')).toBe(RAMP_GENTLE);
    expect(getRampDefByTier('standard')).toBe(RAMP_STANDARD);
    expect(getRampDefByTier('steep')).toBe(RAMP_STEEP);
    expect(rampTriggersPeakFadeCushion(RAMP_GENTLE)).toBe(false);
    expect(rampTriggersPeakFadeCushion(RAMP_STANDARD)).toBe(false);
    expect(rampTriggersPeakFadeCushion(RAMP_STEEP)).toBe(true);
    expect(resolveRampAerialSpeedMult(RAMP_GENTLE)).toBe(0.9);
    expect(resolveRampAerialSpeedMult(RAMP_STANDARD)).toBe(0.97);
    expect(resolveRampAerialSpeedMult(RAMP_STEEP)).toBe(1.04);
    expect(resolveRampAerialDeluxeApexChance(RAMP_GENTLE)).toBe(0);
    expect(resolveRampAerialDeluxeApexChance(RAMP_STANDARD)).toBe(0.12);
    expect(resolveRampAerialDeluxeApexChance(RAMP_STEEP)).toBe(0.28);

    for (const creature of Object.values(CREATURES)) {
      expect(creature.role).toBeDefined();
    }
    expect(getCreatureDefByRole('patrol')).toBe(CREATURE_BEAR_PATROL);

    for (const zone of Object.values(DELIVERY_ZONES)) {
      expect(zone.role).toBeDefined();
    }
    expect(getDeliveryZoneDefByRole('trailside')).toBe(DELIVERY_CHILD_SOLO);
    expect(getDeliveryZoneDefByRole('goal_plaza')).toBe(DELIVERY_VILLAGE_PLAZA);
    expect(isGoalPlazaDeliveryZone(DELIVERY_VILLAGE_PLAZA)).toBe(true);
    expect(isGoalPlazaDeliveryZone(DELIVERY_VILLAGE_PLAZA.id)).toBe(true);
    expect(isGoalPlazaDeliveryZone(DELIVERY_CHILD_SOLO)).toBe(false);
    expect(isGoalPlazaDeliveryZone(DELIVERY_SLED_DUO.id)).toBe(false);
    expect(isGoalPlazaDeliveryZone(undefined)).toBe(false);

    expect(Object.keys(PRESENTS)).toHaveLength(PRESENT_TIERS.length);
  });

  it('handles present tier lookups, hovering detection, demotion, and capped promotion without demoting deluxe gifts', () => {
    for (let i = 0; i < PRESENT_TIERS.length; i++) {
      const tier = PRESENT_TIERS[i]!;
      const def = getPresentDefByTier(tier);
      expect(def.tier).toBe(tier);
      expect(getPresentIdByTier(tier)).toBe(def.id);
      expect(getPresentTierIndex(def.id)).toBe(i);
      expect(isPresentTier(def.id, tier)).toBe(true);
      expect(isPresentTier(def.id, PRESENT_TIERS[(i + 1) % PRESENT_TIERS.length]!)).toBe(false);
    }

    expect(getPresentTierIndex('unknown_gift')).toBe(-1);
    expect(isPresentTier(undefined, 'common')).toBe(false);

    expect(isHoveringPresentDef(PRESENT_COMMON.id)).toBe(false);
    expect(isHoveringPresentDef(getPresentIdByTier('uncommon'))).toBe(true);
    expect(isHoveringPresentDef(PRESENT_RARE.id)).toBe(true);
    expect(isHoveringPresentDef(PRESENT_DELUXE.id)).toBe(true);
    expect(isHoveringPresentDef('unknown_gift')).toBe(false);
    expect(isHoveringPresentDef(undefined)).toBe(false);

    // Demotion
    expect(demotePresentDefIdOneTier(PRESENT_COMMON.id)).toBe(PRESENT_COMMON.id);
    expect(demotePresentDefIdOneTier(getPresentIdByTier('classic'))).toBe(
      getPresentIdByTier('uncommon'),
    );
    expect(demotePresentDefIdOneTier(PRESENT_DELUXE.id)).toBe(PRESENT_RARE.id);
    expect(demotePresentDefIdOneTier('unknown_gift')).toBe('unknown_gift');

    // Promotion (uncapped + capped + edge cases)
    expect(promotePresentDefId(PRESENT_COMMON.id, 0)).toBe(PRESENT_COMMON.id);
    expect(promotePresentDefId(PRESENT_COMMON.id, -2)).toBe(PRESENT_COMMON.id);
    expect(promotePresentDefId('unknown_gift', 2)).toBe('unknown_gift');
    expect(promotePresentDefId(PRESENT_COMMON.id, 1)).toBe(getPresentIdByTier('uncommon'));
    expect(promotePresentDefId(PRESENT_RARE.id, 3)).toBe(PRESENT_DELUXE.id);
    expect(promotePresentDefId(getPresentIdByTier('classic'), 2, 'rare')).toBe(PRESENT_RARE.id);
    // Crucial parity invariant: items already at or above maxTier are never demoted
    expect(promotePresentDefId(PRESENT_RARE.id, 1, 'rare')).toBe(PRESENT_RARE.id);
    expect(promotePresentDefId(PRESENT_DELUXE.id, 1, 'rare')).toBe(PRESENT_DELUXE.id);
  });

  it('dispatches novel custom content definitions purely through declarative traits', () => {
    const alpineLarch: HazardDef = {
      id: 'alpine_larch',
      name: 'Alpine Larch',
      visual: {
        kind: 'billboard',
        atlasId: 'trees',
        frame: 'pine_green',
        width: 4,
        height: 8,
      },
      collider: { shape: 'cylinder', radius: 0.9, height: 7 },
      impact: { effect: 'wipeout', presentsDropped: 'all', speedRetention: 0 },
      lethal: true,
      renderPool: 'tree_billboard',
      yawMode: 'free',
      shadowRadiusMult: 2.4,
    };
    const iceStump: HazardDef = {
      id: 'ice_stump',
      name: 'Glacier Stump',
      visual: {
        kind: 'procedural',
        preset: 'boulder',
        palette: ['#99ccff', '#cceeff', '#ffffff'],
        scale: 0.75,
        variant: 'custom_low',
        outline: true,
      },
      collider: { shape: 'cylinder', radius: 0.8, height: 0.65 },
      impact: { effect: 'stumble', presentsDropped: 1, speedRetention: 0.65 },
      lethal: false,
      placementRole: 'low_stumble',
      renderPool: 'rock_mesh',
      rockSize: 'small',
      yawMode: 'trail_aligned',
      shadowRadiusMult: 1.3,
    };
    const glacierSpire: HazardDef = {
      id: 'glacier_spire',
      name: 'Glacier Spire',
      visual: {
        kind: 'procedural',
        preset: 'boulder',
        palette: ['#5588aa', '#cceeff', '#ffffff'],
        scale: 1.9,
        variant: 'custom_tall',
        outline: true,
      },
      collider: { shape: 'cylinder', radius: 1.9, height: 2.6 },
      impact: { effect: 'wipeout', presentsDropped: 'all', speedRetention: 0 },
      lethal: true,
    };
    const megaKicker: RampDef = {
      id: 'mega_kicker',
      name: 'Mega Kicker',
      tier: 'steep',
      visual: {
        kind: 'procedural',
        preset: 'ramp',
        palette: ['#f5f8fc'],
        scale: 1,
        variant: 'custom_mega',
        outline: true,
      },
      width: 4.1,
      length: 6.2,
      height: 2.4,
      lipPitchBoostDeg: 31,
      aerialSpeedMult: 1.12,
      aerialDeluxeApexChance: 0.45,
      triggersPeakFadeCushion: true,
    };
    const summitLodge: DeliveryZoneDef = {
      ...DELIVERY_VILLAGE_PLAZA,
      id: 'summit_lodge',
      name: 'Summit Lodge',
      role: 'goal_plaza',
    };

    expect(resolveHazardRenderPool(alpineLarch)).toBe('tree_billboard');
    expect(resolveHazardYawMode(alpineLarch)).toBe('free');
    expect(resolveHazardShadowRadiusMult(alpineLarch)).toBe(2.4);

    expect(resolveHazardRenderPool(iceStump)).toBe('rock_mesh');
    expect(resolveHazardRockSize(iceStump)).toBe('small');
    expect(resolveHazardYawMode(iceStump)).toBe('trail_aligned');
    expect(resolveHazardShadowRadiusMult(iceStump)).toBe(1.3);

    // Fallback traits when optional fields are omitted
    expect(resolveHazardRenderPool(glacierSpire)).toBe('rock_mesh');
    expect(resolveHazardRockSize(glacierSpire)).toBe('large');
    expect(resolveHazardYawMode(glacierSpire)).toBe('trail_aligned');
    expect(resolveHazardShadowRadiusMult(glacierSpire)).toBe(DEFAULT_HAZARD_SHADOW_RADIUS_MULT);

    expect(resolveRampTier(megaKicker)).toBe('steep');
    expect(resolveRampAerialSpeedMult(megaKicker)).toBe(1.12);
    expect(resolveRampAerialDeluxeApexChance(megaKicker)).toBe(0.45);
    expect(rampTriggersPeakFadeCushion(megaKicker)).toBe(true);

    expect(isGoalPlazaDeliveryZone(summitLodge)).toBe(true);
  });
});
