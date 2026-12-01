import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { getAllSkiers } from '../../content/characters';
import {
  computeRatio01,
  formatControlsHint,
  formatCreatureEdgeBeacon,
  formatCreatureTelegraphPopup,
  formatDeliveryPopup,
  formatDeliveryRibbon,
  formatDistanceM,
  formatForkEnteredPopup,
  formatLeakCheckSummary,
  formatMultiplier,
  formatPickupBurstChip,
  formatPickupPopup,
  formatScore,
  formatSkierCardInfo,
  formatStageDisplay,
  formatStumbleChip,
  formatSunsetClock,
  formatTiltStatusText,
  formatTimeBonusTag,
  formatTrianglesCount,
  formatWipeoutEventPopup,
  getClockUrgency,
} from '../hudFormatting';
import { createLeakCheckStatus } from '../types';

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('UI formatting & architectural isolation', () => {
  it('formats scores, distances, multipliers, ratios, triangles, and leak summaries accurately', () => {
    expect(formatScore(0)).toBe('0');
    expect(formatScore(1254.6)).toBe('1,255');
    expect(formatScore(-10)).toBe('0');

    expect(formatDistanceM(0)).toBe('0 m');
    expect(formatDistanceM(428.9)).toBe('428 m');
    expect(formatDistanceM(1250)).toBe('1.25 km');

    expect(formatMultiplier(1)).toBe('x1');
    expect(formatMultiplier(2)).toBe('x2');
    expect(formatMultiplier(2.5)).toBe('x2.5');

    expect(computeRatio01(4, 8)).toBeCloseTo(0.5, 6);
    expect(computeRatio01(12, 8)).toBe(1);
    expect(computeRatio01(-1, 8)).toBe(0);
    expect(computeRatio01(2, 0)).toBe(0);

    expect(formatTrianglesCount(850)).toBe('850');
    expect(formatTrianglesCount(18420)).toBe('18.4k');

    const pending = createLeakCheckStatus();
    expect(formatLeakCheckSummary(pending)).toBe('pending (20s)');

    const clean = { ...pending, hasRun: true, totalLeaks: 0 };
    expect(formatLeakCheckSummary(clean)).toBe('0 leaks');

    const leaky = {
      ...pending,
      hasRun: true,
      totalLeaks: 3,
      detachedObjects: 1,
      uncollectedResources: 1,
      untrackedSceneObjects: 1,
    };
    expect(formatLeakCheckSummary(leaky)).toBe('3 leaks (det:1, res:1, scn:1)');
  });

  it('maps stage badges, skier cards, and simulation events cleanly', () => {
    const powder = formatStageDisplay('powder-bowl');
    expect(powder.name).toBe('Powder Bowl Meadow');
    expect(powder.badgeSymbol).toBe('●');
    expect(powder.badgeColor).toBe('#16a34a');
    expect(powder.multiplier).toBe(1);

    const blue = formatStageDisplay('sunny-blue');
    expect(blue.name).toBe('Sunny Blue Run');
    expect(blue.badgeSymbol).toBe('■');
    expect(blue.multiplier).toBe(1);

    const gorge = formatStageDisplay('granite-gorge');
    expect(gorge.name).toBe('Granite Gorge');
    expect(gorge.badgeSymbol).toBe('■');
    expect(gorge.multiplierLabel).toBe('1.5x');

    const black = formatStageDisplay('icy-black');
    expect(black.name).toBe('Icy Black Diamond');
    expect(black.badgeSymbol).toBe('◆');
    expect(black.multiplierLabel).toBe('2x');

    const blizzard = formatStageDisplay('blizzard-ridge');
    expect(blizzard.name).toBe('Blizzard Ridge');
    expect(blizzard.badgeSymbol).toBe('◆');
    expect(blizzard.multiplierLabel).toBe('2.5x');

    const allSkiers = getAllSkiers();
    expect(allSkiers.map((s) => s.id)).toEqual([
      'skier_fox',
      'skier_badger',
      'skier_jackalope',
      'skier_gnome',
      'skier_nutcracker',
      'skier_clockwork',
    ]);
    const cards = allSkiers.map((s) => formatSkierCardInfo(s));
    expect(cards.map((c) => c.name)).toEqual([
      'Fox',
      'Badger',
      'Jackalope',
      'Gnome',
      'Nutcracker',
      'Clockwork Man',
    ]);
    expect(cards.map((c) => c.variant)).toEqual([
      'fox',
      'badger',
      'jackalope',
      'gnome',
      'nutcracker',
      'clockwork',
    ]);
    expect(cards.map((c) => c.perkLabel)).toEqual([
      '+55% Gift Magnet',
      'Stumble Guard',
      '+24% Jump Boost',
      '-31% Powder Drag',
      '+65% Ice Grip',
      '+35% Delivery Time',
    ]);
    for (const card of cards) {
      expect(card.portraitSvg).toContain('<svg');
      expect(card.portraitSvg).toContain('viewBox="0 0 40 40"');
    }

    const pickupRare = formatPickupPopup({
      presentDefId: 'gift_rare',
      worldX: 0,
      worldY: 0,
      worldZ: 0,
      pickupPoints: 100,
      carriedCount: 6,
      maxCapacity: 12,
    });
    expect(pickupRare.tone).toBe('rare');
    expect(pickupRare.title).toContain('+100');
    expect(pickupRare.title).toContain('RARE GIFT');

    const pickup = formatPickupPopup({
      presentDefId: 'gift_deluxe',
      worldX: 0,
      worldY: 0,
      worldZ: 0,
      pickupPoints: 250,
      carriedCount: 12,
      maxCapacity: 12,
    });
    expect(pickup.tone).toBe('gold');
    expect(pickup.title).toContain('+250');
    expect(pickup.title).toContain('DELUXE GIFT');
    expect(pickup.subtitle).toContain('Pack Full');

    const delivered = formatDeliveryPopup({
      deliveryZoneId: 'village_plaza',
      countDelivered: 4,
      pointsAwarded: 1200,
      comboMultiplier: 2.5,
      totalScore: 2500,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    });
    expect(delivered.tone).toBe('delivery');
    expect(delivered.title).toContain('1,200');
    expect(delivered.subtitle).toContain('x2.5 COMBO');

    const fork = formatForkEnteredPopup({
      chosenSide: 'right',
      newSegmentId: 3,
      newStageId: 'icy-black',
      previousStageId: 'sunny-blue',
    });
    expect(fork.tone).toBe('fork');
    expect(fork.title).toContain('ICY BLACK DIAMOND');
    expect(fork.subtitle).toContain('Right Fork');

    const bear = formatCreatureTelegraphPopup({
      creatureDefId: 'bear_patrol',
      soundId: 'bear_roar',
      worldX: -5,
      worldY: 0,
      worldZ: -20,
      distanceToPlayerM: 22.4,
      showEdgeIndicator: true,
      edgeSide: 'left',
    });
    expect(bear.tone).toBe('warning');
    expect(bear.title).toContain('◀');
    expect(bear.subtitle).toContain('22 m');

    expect(
      formatWipeoutEventPopup({
        hazardId: 'boulder_small',
        effect: 'stumble',
        presentsDropped: 1,
        worldX: 0,
        worldY: 0,
        worldZ: 0,
        recoverySec: 0,
      })?.tone,
    ).toBe('stumble');
    expect(
      formatWipeoutEventPopup({
        hazardId: 'pine_tree',
        effect: 'wipeout',
        presentsDropped: 3,
        worldX: 0,
        worldY: 0,
        worldZ: 0,
        recoverySec: 1.2,
      }),
    ).toBeNull();
  });

  it('formats coalesced pickup chips, delivery ribbons, creature edge beacons, and stumble chips', () => {
    const singleGift = formatPickupBurstChip(10, 1, 'common');
    expect(singleGift).toEqual({
      pointsText: '+10',
      countText: '',
      highestTier: 'common',
      hasHighlight: false,
      tone: 'gift',
    });

    const rareBurst = formatPickupBurstChip(150, 2, 'rare');
    expect(rareBurst).toEqual({
      pointsText: '+150',
      countText: '×2',
      highestTier: 'rare',
      hasHighlight: true,
      tone: 'rare',
    });

    const multiGold = formatPickupBurstChip(350.4, 3, 'deluxe');
    expect(multiGold).toEqual({
      pointsText: '+350',
      countText: '×3',
      highestTier: 'deluxe',
      hasHighlight: true,
      tone: 'gold',
    });

    const deliveryWithCombo = formatDeliveryRibbon({
      deliveryZoneId: 'village_plaza',
      countDelivered: 4,
      pointsAwarded: 1400,
      comboMultiplier: 3,
      totalScore: 4250,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    });
    expect(deliveryWithCombo).toEqual({
      pointsText: '+1,400',
      detailText: '4 DELIVERED',
      comboText: '×3',
      durationSec: 2.1,
    });

    const deliveryNoCombo = formatDeliveryRibbon({
      deliveryZoneId: 'child_solo',
      countDelivered: 1,
      pointsAwarded: 100,
      comboMultiplier: 1,
      totalScore: 100,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    });
    expect(deliveryNoCombo.comboText).toBe('');
    expect(deliveryNoCombo.detailText).toBe('1 DELIVERED');

    const bearLeft = formatCreatureEdgeBeacon({
      creatureDefId: 'bear_patrol',
      soundId: 'bear_roar',
      worldX: -6,
      worldY: 0,
      worldZ: -34,
      distanceToPlayerM: 33.7,
      showEdgeIndicator: false,
      edgeSide: 'left',
    });
    expect(bearLeft).toEqual({
      side: 'left',
      distanceText: '34m',
      creatureName: 'MOUNTAIN BEAR',
      durationSec: 1.85,
    });

    const bearCenter = formatCreatureEdgeBeacon({
      creatureDefId: 'unknown_beast',
      soundId: 'roar',
      worldX: 0,
      worldY: 0,
      worldZ: -10,
      distanceToPlayerM: 0.2,
      showEdgeIndicator: true,
      edgeSide: 'center',
    });
    expect(bearCenter.side).toBe('center');
    expect(bearCenter.distanceText).toBe('1m');
    expect(bearCenter.creatureName).toBe('CREATURE');

    expect(
      formatStumbleChip({
        hazardId: 'boulder_small',
        effect: 'stumble',
        presentsDropped: 2,
        worldX: 0,
        worldY: 0,
        worldZ: 0,
        recoverySec: 0,
      }),
    ).toEqual({ text: 'STUMBLE · -2', durationSec: 1.35 });

    expect(
      formatStumbleChip({
        hazardId: 'boulder_small',
        effect: 'stumble',
        presentsDropped: 0,
        worldX: 0,
        worldY: 0,
        worldZ: 0,
        recoverySec: 0,
      }),
    ).toEqual({ text: 'STUMBLE', durationSec: 1.35 });

    expect(
      formatStumbleChip({
        hazardId: 'pine_tree',
        effect: 'wipeout',
        presentsDropped: 3,
        worldX: 0,
        worldY: 0,
        worldZ: 0,
        recoverySec: 1.2,
      }),
    ).toBeNull();

    expect(formatTiltStatusText(false, 'inactive')).toBe('');
    expect(formatTiltStatusText(false, 'insecure')).toContain('HTTPS');
    expect(formatTiltStatusText(false, 'denied')).toContain('denied');
    expect(formatTiltStatusText(false, 'requesting')).toContain('permission');
    expect(formatTiltStatusText(false, 'unsupported')).toContain('unavailable');
    expect(formatTiltStatusText(false, 'waiting')).toBe('');
    expect(formatTiltStatusText(true, 'waiting')).toContain('Waiting');
    expect(formatTiltStatusText(true, 'active')).toContain('upright to brake');
    expect(formatTiltStatusText(true, 'no-sensor')).toContain('touch drag');
    expect(formatControlsHint(false)).toContain('Drag');
    expect(formatControlsHint(true)).toContain('Tilt Upright');

    expect(formatSunsetClock(75)).toBe('1:15');
    expect(formatSunsetClock(14.2)).toBe('0:15');
    expect(formatSunsetClock(9.4)).toBe('9.4s');
    expect(formatSunsetClock(0)).toBe('0.0s');

    expect(formatTimeBonusTag(0)).toBe('');
    expect(formatTimeBonusTag(3)).toBe('+3s');
    expect(formatTimeBonusTag(4.5)).toBe('+4.5s');

    expect(getClockUrgency(30, false)).toBe('normal');
    expect(getClockUrgency(3, false)).toBe('normal');
    expect(getClockUrgency(20, true)).toBe('normal');
    expect(getClockUrgency(15, true)).toBe('warn');
    expect(getClockUrgency(5, true)).toBe('critical');
  });

  it('prevents src/ui/ from importing three, render/three internals, or sim implementations', () => {
    const uiRoot = path.resolve(__dirname, '..');
    const files = collectTsFiles(uiRoot);
    const violations: string[] = [];

    for (const filePath of files) {
      if (filePath.includes(`${path.sep}__tests__${path.sep}`)) continue;
      const text = fs.readFileSync(filePath, 'utf8');
      const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.ES2022, true);
      sf.forEachChild((node) => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          const spec = node.moduleSpecifier.text;
          if (spec === 'three' || spec.startsWith('three/')) {
            violations.push(`${path.basename(filePath)} imports '${spec}'`);
          }
          if (spec.includes('/render/')) {
            violations.push(`${path.basename(filePath)} imports renderer module '${spec}'`);
          }
          if (spec.includes('/sim/') && !spec.endsWith('/sim/contracts')) {
            violations.push(`${path.basename(filePath)} imports non-contract sim module '${spec}'`);
          }
        }
      });
    }

    expect(violations).toEqual([]);
  });
});
