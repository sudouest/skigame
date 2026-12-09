import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { getAllSkiers } from '../../content/characters';
import {
  computeDaylightElapsedRatio,
  computeRatio01,
  computeSunsetWarmth,
  createSunsetBarVisualState,
  evaluateSunsetBarVisualState,
  evaluateSunsetColorPalette,
  formatControlsHint,
  formatCreatureEdgeBeacon,
  formatDeliveryScrollCallout,
  formatDistanceM,
  formatLeakCheckSummary,
  formatScore,
  formatSkierCardInfo,
  formatStageDisplay,
  formatSunsetClock,
  formatTiltStatusText,
  formatTimeBonusTag,
  formatTrianglesCount,
  getClockUrgency,
  getSunsetHeatTier,
} from '../hudFormatting';
import { HUD_STYLES } from '../styles';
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
  it('formats scores, distances, ratios, triangles, and leak summaries accurately', () => {
    expect(formatScore(0)).toBe('0');
    expect(formatScore(1254.6)).toBe('1,255');
    expect(formatScore(-10)).toBe('0');

    expect(formatDistanceM(0)).toBe('0 m');
    expect(formatDistanceM(428.9)).toBe('428 m');
    expect(formatDistanceM(1250)).toBe('1.25 km');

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

    const blue = formatStageDisplay('sunny-blue');
    expect(blue.name).toBe('Sunny Blue Run');
    expect(blue.badgeSymbol).toBe('■');

    const gorge = formatStageDisplay('granite-gorge');
    expect(gorge.name).toBe('Granite Gorge');
    expect(gorge.badgeSymbol).toBe('■');

    const black = formatStageDisplay('icy-black');
    expect(black.name).toBe('Icy Black Diamond');
    expect(black.badgeSymbol).toBe('◆');

    const blizzard = formatStageDisplay('blizzard-ridge');
    expect(blizzard.name).toBe('Blizzard Ridge');
    expect(blizzard.badgeSymbol).toBe('◆');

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
      '+1s / Gift',
    ]);
    for (const card of cards) {
      expect(card.portraitSvg).toContain('<svg');
      expect(card.portraitSvg).toContain('viewBox="0 0 40 40"');
    }
  });

  it('formats delivery parchment scrolls, creature edge beacons, tilt statuses, and sunset clock', () => {
    const deliveryWithTime = formatDeliveryScrollCallout({
      pointsAwarded: 1400,
      timeBonusSec: 9,
    });
    expect(deliveryWithTime).toEqual({
      text: '+1,400 · +9s',
      pointsText: '+1,400',
      timeText: '+9s',
      durationSec: 1.35,
    });

    const deliveryNoTime = formatDeliveryScrollCallout({
      pointsAwarded: 200,
      timeBonusSec: 0,
    });
    expect(deliveryNoTime.text).toBe('+200');
    expect(deliveryNoTime.timeText).toBe('');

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

    // Sunset progress & warmth progression
    expect(computeDaylightElapsedRatio(90, 90)).toBe(0);
    expect(computeDaylightElapsedRatio(45, 90)).toBeCloseTo(0.5, 5);
    expect(computeDaylightElapsedRatio(0, 90)).toBe(1);
    expect(computeDaylightElapsedRatio(10, 0)).toBe(0);

    expect(computeSunsetWarmth(75, 90)).toBe(0);
    expect(computeSunsetWarmth(25, 90)).toBeGreaterThan(0.5);
    expect(computeSunsetWarmth(3, 90)).toBe(1);

    expect(getSunsetHeatTier(3, 90, false)).toBe('cool');
    expect(getSunsetHeatTier(75, 90, true)).toBe('cool');
    expect(getSunsetHeatTier(25, 90, true)).toBe('warm');
    expect(getSunsetHeatTier(15, 90, true)).toBe('hot');
    expect(getSunsetHeatTier(5, 90, true)).toBe('critical');

    // Continuous sunset curve: halo fade-in, monotonic frequency escalation, stronger pulse, blue oscillation
    const vis0 = createSunsetBarVisualState();
    const visMid = createSunsetBarVisualState();
    const visWarn = createSunsetBarVisualState();
    const visCrit = createSunsetBarVisualState();
    evaluateSunsetBarVisualState(0.18, Math.PI, 1, false, vis0);
    evaluateSunsetBarVisualState(0.55, Math.PI, 1, false, visMid);
    evaluateSunsetBarVisualState(0.8, Math.PI, 1, false, visWarn);
    evaluateSunsetBarVisualState(0.95, Math.PI, 1, false, visCrit);
    expect(vis0.haloOpacity).toBe(0);
    expect(visMid.haloOpacity).toBeGreaterThan(0.15);
    expect(visWarn.haloOpacity).toBeGreaterThan(visMid.haloOpacity);
    expect(visCrit.haloOpacity).toBeGreaterThan(visWarn.haloOpacity);
    expect(visCrit.pulseFreqHz).toBeGreaterThan(visWarn.pulseFreqHz);
    expect(visWarn.pulseFreqHz).toBeGreaterThan(visMid.pulseFreqHz);
    expect(visCrit.sunScale).toBeGreaterThan(1.2);
    expect(visCrit.bluePulseMix).toBeGreaterThan(0.7);

    // Pulse timeline on a 90s track: none before last 45s, subtle until last 15s, intense by last 5s
    const pulseAt = (remainingSec: number) => {
      const v = createSunsetBarVisualState();
      evaluateSunsetBarVisualState(1 - remainingSec / 90, Math.PI, 1, false, v);
      return v;
    };
    expect(pulseAt(50).sunScale).toBe(1);
    expect(pulseAt(50).bluePulseMix).toBe(0);
    expect(pulseAt(30).sunScale - 1).toBeGreaterThan(0);
    expect(pulseAt(30).sunScale - 1).toBeLessThan(0.03);
    expect(pulseAt(16).sunScale - 1).toBeLessThan(0.05);
    expect(pulseAt(10).sunScale - 1).toBeGreaterThan(pulseAt(16).sunScale - 1);
    expect(pulseAt(10).sunScale - 1).toBeLessThan(0.2);
    expect(pulseAt(4).sunScale - 1).toBeGreaterThan(0.26);
    expect(pulseAt(30).bluePulseMix).toBeLessThan(0.05);
    expect(pulseAt(4).bluePulseMix).toBeGreaterThan(0.8);

    const visReduced = createSunsetBarVisualState();
    evaluateSunsetBarVisualState(0.95, Math.PI, 1, true, visReduced);
    expect(visReduced.sunScale).toBe(1);
    expect(visReduced.bluePulseMix).toBe(0);

    // Sun & halo shift golden yellow -> orange -> crimson red, and pulse toward deepening blue
    const parseRgb = (css: string): [number, number, number] => {
      const m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(css)!;
      return [Number(m[1]), Number(m[2]), Number(m[3])];
    };
    const palGold = evaluateSunsetColorPalette(0, 0);
    const palOrange = evaluateSunsetColorPalette(0.5, 0);
    const palRed = evaluateSunsetColorPalette(1, 0);
    const [gR, gG] = parseRgb(palGold.face);
    const [oR, oG] = parseRgb(palOrange.face);
    const [rR, rG, rB] = parseRgb(palRed.face);
    expect(gR).toBeGreaterThan(240);
    expect(gG).toBeGreaterThan(220);
    expect(oR).toBeGreaterThan(240);
    expect(oG).toBeGreaterThan(130);
    expect(oG).toBeLessThan(200);
    expect(rR).toBeGreaterThan(240);
    expect(rG).toBeLessThan(90);
    expect(rB).toBeLessThan(70);
    expect(palRed.haloBackground).toContain('255, 58, 38');

    // Deepening inky night-sky blue pulse target gets darker/deeper over time
    const palEarlyBlue = evaluateSunsetColorPalette(0.3, 1);
    const palLateBlue = evaluateSunsetColorPalette(1.0, 1);
    const palTwilightMid = evaluateSunsetColorPalette(0.9, 0.5);
    const [ebR, ebG, ebB] = parseRgb(palEarlyBlue.face);
    const [lbR, lbG, lbB] = parseRgb(palLateBlue.face);
    const [twR, twG, twB] = parseRgb(palTwilightMid.face);
    expect(ebB).toBeGreaterThan(ebR);
    expect(lbB).toBeGreaterThan(lbR);
    expect(lbR).toBeLessThan(35);
    expect(lbG).toBeLessThan(50);
    expect(lbB).toBeLessThan(130);
    expect(lbG).toBeLessThan(ebG);
    expect(lbB).toBeLessThan(ebB);
    // Twilight magenta-violet arc avoids green spike when pulsing red <-> inky blue
    expect(twG).toBeLessThan(twR);
    expect(twG).toBeLessThan(twB);
    expect(palLateBlue.haloBackground).toContain('18, 36, 112');

    // Fixed score slot width in HUD_STYLES prevents progress bar shifting on digit changes
    expect(HUD_STYLES).toContain('flex: 0 0 132px;');
    // Fixed russet track border, starry night sky gradient, and static border color on .sg-hud-bar.sg-golden-active
    expect(HUD_STYLES).toContain('border: 2px solid #9B4A30;');
    expect(HUD_STYLES).toContain('#0E123C 100%');
    const goldenRuleMatch = /\.sg-hud-bar\.sg-golden-active\s*\{([^}]*)\}/.exec(HUD_STYLES);
    expect(goldenRuleMatch).not.toBeNull();
    expect(goldenRuleMatch![1]).not.toContain('border-color');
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
