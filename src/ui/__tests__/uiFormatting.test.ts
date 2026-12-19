import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { getAllSkiers, getSelectableSkiers } from '../../content/characters';
import { createInactiveLevelTransitionState } from '../../sim/contracts';
import {
  buildControlsHelpModel,
  computeDaylightElapsedRatio,
  computeRatio01,
  computeSunsetWarmth,
  createSunsetBarVisualState,
  createTransitionVisualsOut,
  detectDeviceInputCapabilities,
  evaluateSunsetBarVisualState,
  evaluateSunsetColorPalette,
  evaluateTransitionVisuals,
  formatCampaignBandLabel,
  formatControlsHint,
  formatCreatureEdgeBeacon,
  formatDeliveryScrollCallout,
  formatDistanceM,
  formatLeakCheckSummary,
  formatLevelTransitionCopy,
  formatPushOffPrompt,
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
      'skier_badger',
      'skier_gnome',
      'skier_fox',
      'skier_jackalope',
      'skier_nutcracker',
      'skier_clockwork',
    ]);

    const selectableSkiers = getSelectableSkiers();
    expect(selectableSkiers.map((s) => s.id)).toEqual([
      'skier_badger',
      'skier_gnome',
      'skier_fox',
      'skier_jackalope',
    ]);

    const cards = selectableSkiers.map((s) => formatSkierCardInfo(s));
    expect(cards.map((c) => c.name)).toEqual(['Badger', 'Gnome', 'Fox', 'Jackalope']);
    expect(cards.map((c) => c.variant)).toEqual(['badger', 'gnome', 'fox', 'jackalope']);
    expect(cards.map((c) => c.skillTier)).toEqual([
      'Novice',
      'Balanced',
      'Intermediate',
      'Expert',
    ]);
    expect(cards.map((c) => c.tagline)).toEqual([
      'Steady grip on steep slopes.',
      'Smooth, nimble carving.',
      'Fast, sharp, and agile.',
      'Blistering speed on the edge.',
    ]);
    expect(cards.map((c) => c.tierColor)).toEqual([
      '#3F735B',
      '#3E6E8C',
      '#B55820',
      '#B83A2D',
    ]);
    for (const card of cards) {
      expect(card.portraitSvg).toContain('<svg');
      expect(card.portraitSvg).toContain('viewBox="0 0 40 40"');
      expect('maxSpeedLabel' in card).toBe(false);
      expect('capacityLabel' in card).toBe(false);
      expect('perkLabel' in card).toBe(false);
    }

    // Preserved unused characters still format cleanly with portraits intact
    const hiddenCards = allSkiers.filter((s) => !s.selectable).map((s) => formatSkierCardInfo(s));
    expect(hiddenCards.map((c) => c.name)).toEqual(['Nutcracker', 'Clockwork Man']);
    for (const card of hiddenCards) {
      expect(card.portraitSvg).toContain('<svg');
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
    expect(formatTiltStatusText(true, 'active')).toContain('Touch & hold to brake');
    expect(formatTiltStatusText(true, 'active')).not.toMatch(/jump|tap|space/i);
    expect(formatTiltStatusText(true, 'no-sensor')).toContain('standard controls');
    expect(formatControlsHint(false)).toContain('Drag');
    expect(formatControlsHint(false)).not.toMatch(/jump|tap|space/i);
    expect(formatControlsHint(true)).toContain('Touch & Hold');
    expect(formatControlsHint(true)).not.toMatch(/jump|tap|space/i);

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
    // Storybook folk-tale modal & refinement rules
    expect(HUD_STYLES).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));');
    expect(HUD_STYLES).toContain('#F7EEDB');
    expect(HUD_STYLES).toContain('#F8E5B5');
    expect(HUD_STYLES).toContain('#356347');
    expect(HUD_STYLES).toContain('#C23B2B');
    expect(HUD_STYLES).toContain('backdrop-filter: blur(4px);');
    expect(HUD_STYLES).toContain(".sg-toast-pill[data-overlay='true']");
    expect(HUD_STYLES).toContain(".sg-help-btn[data-alert='true']::after");
    expect(HUD_STYLES).not.toContain('.sg-steer-status');
  });

  it('detects device input capabilities and builds targeted controls help models', () => {
    const phone = detectDeviceInputCapabilities({
      hasDeviceOrientation: true,
      hasDeviceMotion: true,
      coarsePointer: true,
      finePointer: false,
      maxTouchPoints: 5,
      platform: 'iPhone',
    });
    expect(phone).toEqual({
      hasTouch: true,
      hasKeyboard: false,
      definitivelyNoTilt: false,
    });

    const macLaptop = detectDeviceInputCapabilities({
      hasDeviceOrientation: true,
      hasDeviceMotion: true,
      coarsePointer: false,
      finePointer: true,
      maxTouchPoints: 0,
      platform: 'MacIntel',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    });
    expect(macLaptop).toEqual({
      hasTouch: false,
      hasKeyboard: true,
      definitivelyNoTilt: true,
    });

    // iPadOS Desktop Mode uses MacIntel platform but reports maxTouchPoints > 1
    const ipadDesktopMode = detectDeviceInputCapabilities({
      hasDeviceOrientation: true,
      hasDeviceMotion: true,
      coarsePointer: false,
      finePointer: true,
      maxTouchPoints: 5,
      platform: 'MacIntel',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    });
    expect(ipadDesktopMode).toEqual({
      hasTouch: true,
      hasKeyboard: true,
      definitivelyNoTilt: false,
    });

    // Windows non-touch laptop with motion APIs present -> do not guess definitivelyNoTilt
    const windowsLaptop = detectDeviceInputCapabilities({
      hasDeviceOrientation: true,
      hasDeviceMotion: true,
      coarsePointer: false,
      finePointer: true,
      maxTouchPoints: 0,
      platform: 'Win32',
    });
    expect(windowsLaptop.definitivelyNoTilt).toBe(false);

    // Browser missing motion APIs completely -> definitivelyNoTilt: true
    const noMotionApi = detectDeviceInputCapabilities({
      hasDeviceOrientation: false,
      hasDeviceMotion: false,
      coarsePointer: false,
      finePointer: true,
      maxTouchPoints: 0,
      platform: 'Linux x86_64',
    });
    expect(noMotionApi.definitivelyNoTilt).toBe(true);

    // Help model: phone + Standard -> Touch Controls only (no keyboard / tilt)
    const phoneStandard = buildControlsHelpModel(phone, false, false, 'inactive', false);
    expect(phoneStandard.sections.map((s) => s.heading)).toEqual(['Touch Controls']);
    const phoneStandardText = phoneStandard.sections[0]!.linesHtml.join(' ');
    expect(phoneStandardText).toContain('Drag');
    expect(phoneStandardText).toContain('2-finger');
    expect(phoneStandardText).not.toContain('Space');
    expect(phoneStandardText).not.toMatch(/jump|tap/i);
    expect(phoneStandard.hasAlert).toBe(false);

    // Help model: phone + Tilt active -> Tilt Controls only, no extra alert banner
    const phoneTilt = buildControlsHelpModel(phone, true, true, 'active', false);
    expect(phoneTilt.sections.map((s) => s.heading)).toEqual(['Tilt Controls']);
    const phoneTiltText = phoneTilt.sections[0]!.linesHtml.join(' ');
    expect(phoneTiltText).toContain('Touch & hold screen');
    expect(phoneTiltText).not.toMatch(/jump|tap|space/i);
    expect(phoneTilt.statusText).toBe('');
    expect(phoneTilt.hasAlert).toBe(false);

    // Help model: non-touch desktop -> Keyboard Controls only
    const desktopModel = buildControlsHelpModel(macLaptop, false, false, 'unsupported', true);
    expect(desktopModel.sections.map((s) => s.heading)).toEqual(['Keyboard Controls']);
    const desktopText = desktopModel.sections[0]!.linesHtml.join(' ');
    expect(desktopText).toContain('Carve');
    expect(desktopText).toContain('Brake');
    expect(desktopText).toContain('Esc');
    expect(desktopText).not.toContain('Space');
    expect(desktopText).not.toMatch(/jump/i);
    expect(desktopText).not.toContain('2-finger');
    expect(desktopModel.statusText).toBe('');
    expect(desktopModel.hasAlert).toBe(false);

    // Help model: hybrid touchscreen laptop in Standard vs Tilt
    const hybridStandard = buildControlsHelpModel(ipadDesktopMode, false, false, 'inactive', false);
    expect(hybridStandard.sections.map((s) => s.heading)).toEqual(['Keyboard', 'Touch']);
    expect(hybridStandard.sections.flatMap((s) => s.linesHtml).join(' ')).not.toMatch(/jump|tap|space/i);
    const hybridTilt = buildControlsHelpModel(ipadDesktopMode, true, true, 'waiting', false);
    expect(hybridTilt.sections.map((s) => s.heading)).toEqual(['Tilt Controls', 'Keyboard']);
    expect(hybridTilt.sections.flatMap((s) => s.linesHtml).join(' ')).not.toMatch(/jump|tap|space/i);
    expect(hybridTilt.statusTone).toBe('info');
    expect(hybridTilt.hasAlert).toBe(false);

    // Help model: error status when toggle is visible sets warn tone + alert
    const deniedModel = buildControlsHelpModel(phone, false, false, 'denied', false);
    expect(deniedModel.statusTone).toBe('warn');
    expect(deniedModel.statusText).toContain('denied');
    expect(deniedModel.hasAlert).toBe(true);

    // Push-off prompt matches active input method cleanly
    expect(formatPushOffPrompt(macLaptop, false, 'none')).toBe('Space to push off');
    expect(formatPushOffPrompt(phone, false, 'none')).toBe('Swipe forward to push off');
    expect(formatPushOffPrompt(macLaptop, true, 'keyboard')).toBe('Swipe forward to push off');
    expect(formatPushOffPrompt(ipadDesktopMode, false, 'touch')).toBe('Swipe forward to push off');
    expect(formatPushOffPrompt(ipadDesktopMode, false, 'keyboard')).toBe('Space to push off');
  });

  it('prevents src/ui/ from importing three, render/three internals, or sim implementations', () => {
    const uiRoot = path.resolve(__dirname, '..');
    const files = collectTsFiles(uiRoot);
    const violations: string[] = [];

    for (const filePath of files) {
      if (filePath.includes(`${path.sep}__tests__${path.sep}`) || filePath.endsWith('.test.ts')) {
        continue;
      }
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

  it('evaluates transition opacity curves and formats all transition copy variants', () => {
    const out = createTransitionVisualsOut();
    const base = createInactiveLevelTransitionState();

    evaluateTransitionVisuals(base, out);
    expect(out.veilOpacity).toBe(0);
    expect(out.cardOpacity).toBe(0);

    // dawn_banner opening: veil stays 0, card fades in -> peaks -> fades out
    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'dawn_banner', stage: 'banner', phaseProgress: 0.08 },
      out,
    );
    expect(out.veilOpacity).toBe(0);
    expect(out.cardOpacity).toBeGreaterThan(0.2);
    expect(out.cardOpacity).toBeLessThan(1);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'dawn_banner', stage: 'banner', phaseProgress: 0.4 },
      out,
    );
    expect(out.veilOpacity).toBe(0);
    expect(out.cardOpacity).toBeCloseTo(1, 5);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'dawn_banner', stage: 'banner', phaseProgress: 1.0 },
      out,
    );
    expect(out.veilOpacity).toBe(0);
    expect(out.cardOpacity).toBeCloseTo(0, 5);

    // dusk_dawn closing / hold / opening
    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'closing', theme: 'dusk_dawn', stage: 'dusk', phaseProgress: 0.5 },
      out,
    );
    expect(out.veilOpacity).toBeCloseTo(0.5, 5);
    expect(out.cardOpacity).toBe(0);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'closing', theme: 'dusk_dawn', stage: 'dusk', phaseProgress: 0.8 },
      out,
    );
    expect(out.veilOpacity).toBeGreaterThan(0.8);
    expect(out.cardOpacity).toBeGreaterThan(0.4);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'hold', theme: 'dusk_dawn', stage: 'dawn', phaseProgress: 0.5 },
      out,
    );
    expect(out.veilOpacity).toBe(1);
    expect(out.cardOpacity).toBe(1);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'dusk_dawn', stage: 'dawn', phaseProgress: 0.5 },
      out,
    );
    expect(out.veilOpacity).toBeCloseTo(0.5, 5);
    expect(out.cardOpacity).toBe(0);

    expect(formatCampaignBandLabel('badger')).toBe('Badger Band');
    expect(formatCampaignBandLabel('gnome')).toBe('Gnome Band');
    expect(formatCampaignBandLabel('fox')).toBe('Fox Band');
    expect(formatCampaignBandLabel('jackalope')).toBe('Jackalope Band');

    expect(
      formatLevelTransitionCopy({
        ...base,
        kind: 'timeout',
        stage: 'dusk',
        levelNumber: 3,
        levelName: 'Sunlit Valley',
        snapshotScore: 1250,
      }),
    ).toEqual({
      kicker: 'NIGHT FELL',
      title: 'Nightfall · Level 3',
      subtitle: 'Sunlit Valley · Rewinding to Dawn · Score 1,250',
    });

    expect(
      formatLevelTransitionCopy({
        ...base,
        kind: 'timeout',
        stage: 'dawn',
        levelNumber: 3,
        levelName: 'Sunlit Valley',
        attemptNumber: 2,
        snapshotScore: 1250,
      }),
    ).toEqual({
      kicker: 'DAWN RETRY',
      title: 'Level 3 · Sunlit Valley',
      subtitle: 'Attempt 2 · Score 1,250',
    });

    expect(formatLevelTransitionCopy({ ...base, kind: 'endless', stage: 'banner' })).toEqual({
      kicker: 'CAMPAIGN COMPLETE',
      title: 'Endless Slopes',
      subtitle: 'Free Ski · No Timer',
    });

    expect(
      formatLevelTransitionCopy({
        ...base,
        kind: 'next',
        stage: 'banner',
        levelNumber: 4,
        levelName: 'Cedar Ridge',
        band: 'gnome',
      }),
    ).toEqual({
      kicker: 'LEVEL 4 OF 12',
      title: 'Cedar Ridge',
      subtitle: 'Gnome Band',
    });

    expect(
      formatLevelTransitionCopy({
        ...base,
        kind: 'replay',
        stage: 'banner',
        levelNumber: 2,
        levelName: 'Pinecrest Trail',
        attemptNumber: 3,
        snapshotScore: 450,
      }),
    ).toEqual({
      kicker: 'REPLAYING LEVEL 2',
      title: 'Pinecrest Trail',
      subtitle: 'Attempt 3 · Score 450',
    });

    expect(
      formatLevelTransitionCopy({
        ...base,
        kind: 'restart',
        stage: 'banner',
        levelNumber: 1,
        levelName: 'Morning Meadow',
      }),
    ).toEqual({
      kicker: 'FRESH JOURNEY · LEVEL 1',
      title: 'Morning Meadow',
      subtitle: 'Starting from Level 1',
    });

    expect(formatLevelTransitionCopy(base)).toEqual({
      kicker: '',
      title: '',
      subtitle: '',
    });
  });
});
