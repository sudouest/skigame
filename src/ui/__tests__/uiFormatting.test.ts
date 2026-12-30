import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { LEVEL_TRANSITION_TUNING, getCampaignLevelDef } from '../../content/campaignLevels';
import { getAllSkiers, getSelectableSkiers } from '../../content/characters';
import { createInactiveLevelTransitionState } from '../../sim/contracts';
import { SkiSimulation } from '../../sim/skiSimulation';
import { BOTTOM_MESSAGE_PRESENTATIONS, getTransitionMessageId } from '../bottomMessageMotion';
import {
  buildControlsHelpModel,
  buildStorybookControlsCards,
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
  formatCampaignGoalDisplay,
  formatChapterBestScoreLabel,
  formatChapterStampLabel,
  formatChapterStarsAriaLabel,
  formatPlayChapterLabel,
  formatControlsHint,
  formatDeliveryScrollCallout,
  formatDistanceM,
  formatLeakCheckSummary,
  formatLevelTransitionCopy,
  formatPauseBookmarkSummary,
  formatPushOffPrompt,
  formatScore,
  formatSkierCardInfo,
  formatTiltStatusText,
  formatTimeBonusTag,
  formatTrianglesCount,
  getClockUrgency,
  getSunsetHeatTier,
} from '../hudFormatting';
import {
  COVER_CLASP_KEYHOLE_SVG,
  COVER_CLASP_STRAP_SVG,
  getChapterStampCropPosition,
} from '../storybookArt';
import { SVG_SPRITE_SHEET_HTML } from '../svgSpriteSheet';
import { HUD_STYLES } from './loadHudStyles';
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

  it('maps skier cards cleanly', () => {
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
      'Intermediate',
      'Expert',
      'Master',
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

  it('formats delivery parchment scrolls, tilt statuses, and sunset clock warmth', () => {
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
    // Storybook folk-tale book spread, opaque menus, translucent pause bookmark, and responsive layout rules
    expect(HUD_STYLES).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));');
    expect(HUD_STYLES).toContain('#F7EEDB');
    expect(HUD_STYLES).toContain('#F8E5B5');
    expect(HUD_STYLES).toContain('#356347');
    expect(HUD_STYLES).toContain('#C23B2B');
    expect(HUD_STYLES).toContain('@media (min-aspect-ratio: 11/10) and (min-width: 700px)');
    expect(HUD_STYLES).toContain('background: rgba(250, 241, 222, 0.90);');
    expect(HUD_STYLES).toContain(".sg-overlay[data-mode='paused']");
    expect(HUD_STYLES).toContain('.sg-pause-scrim');
    expect(HUD_STYLES).toContain('.sg-page-flip-fwd');
    expect(HUD_STYLES).toContain('.sg-page-flip-back');
    const flipFwdRule = /\.sg-page-flip-fwd\s*\{([^}]*)\}/.exec(HUD_STYLES)?.[1] ?? '';
    const flipBackRule = /\.sg-page-flip-back\s*\{([^}]*)\}/.exec(HUD_STYLES)?.[1] ?? '';
    expect(flipFwdRule).toContain('transform-origin: left center;');
    expect(flipBackRule).toContain('transform-origin: left center;');
    const menuPageRule = /\.sg-menu-page\s*\{([^}]*)\}/.exec(HUD_STYLES)?.[1] ?? '';
    const helpPageRule = /\.sg-help-page\s*\{([^}]*)\}/.exec(HUD_STYLES)?.[1] ?? '';
    expect(menuPageRule).toContain('position: absolute;');
    expect(menuPageRule).toContain('inset: 0;');
    expect(helpPageRule).toContain('position: absolute;');
    expect(helpPageRule).toContain('inset: 0;');
    const spreadTurnRule =
      /\.sg-book-spread\s*>\s*\.sg-page-flip-fwd,\s*\.sg-book-spread\s*>\s*\.sg-page-flip-back\s*\{([^}]*)\}/.exec(
        HUD_STYLES,
      )?.[1] ?? '';
    expect(spreadTurnRule).toContain('z-index: 4;');
    const pageCurlRule = /\.sg-book-page-curl\s*\{([^}]*)\}/.exec(HUD_STYLES)?.[1] ?? '';
    expect(pageCurlRule).toContain('z-index: 3;');
    const bookSpreadRule = /\.sg-book-spread\s*\{([^}]*)\}/.exec(HUD_STYLES)?.[1] ?? '';
    expect(bookSpreadRule).toContain('overflow: visible;');
    expect(bookSpreadRule).not.toContain('overflow: hidden;');
    expect(HUD_STYLES).not.toMatch(/\.sg-book-gutter\s*\{\s*display:\s*block;/);
    expect(HUD_STYLES).toContain(".sg-overlay[data-mode='cover'],\n.sg-overlay[data-mode='start'],\n.sg-overlay[data-mode='help']");
    expect(HUD_STYLES).not.toContain('#142231');
    expect(HUD_STYLES).toContain('.sg-cover-back-tab');
    expect(HUD_STYLES).toContain('.sg-cover-closing');
    expect(HUD_STYLES).toContain('grid-template-columns: repeat(6, minmax(0, 1fr));');
    expect(HUD_STYLES).not.toContain('.sg-turn-sheet');
    expect(HUD_STYLES).not.toContain('.sg-cover-tap-hint');
    const helpPanelsMatch = /\.sg-help-panels\s*\{([^}]*)\}/.exec(HUD_STYLES);
    expect(helpPanelsMatch).not.toBeNull();
    expect(helpPanelsMatch![1]).toContain('flex: 0 0 auto;');
    // Uniform outer dimensions across cover and open-book pages + safe vertical centering
    expect(HUD_STYLES.match(/width:\s*min\(100%, 468px\);/g)?.length).toBeGreaterThanOrEqual(2);
    expect(HUD_STYLES.match(/height:\s*min\(100%, 860px\);/g)?.length).toBeGreaterThanOrEqual(2);
    expect(HUD_STYLES.match(/width:\s*min\(94vw, 1060px\);/g)?.length).toBeGreaterThanOrEqual(2);
    expect(HUD_STYLES.match(/height:\s*min\(90dvh, 668px\);/g)?.length).toBeGreaterThanOrEqual(2);
    expect(HUD_STYLES.match(/width:\s*min\(94vw, 860px\);/g)?.length).toBeGreaterThanOrEqual(2);
    expect(HUD_STYLES.match(/height:\s*min\(94dvh, 420px\);/g)?.length).toBeGreaterThanOrEqual(2);
    expect(HUD_STYLES).toContain('margin: auto auto clamp(4px, 0.9dvh, 10px);');
    const helpBannerMatch = /\.sg-help-banner-wrap\s*\{([^}]*)\}/.exec(HUD_STYLES);
    expect(helpBannerMatch).not.toBeNull();
    expect(helpBannerMatch![1]).toContain('margin-top: auto;');
    const coverBookMatch = /\.sg-cover-book\s*\{([^}]*)\}/.exec(HUD_STYLES);
    expect(coverBookMatch).not.toBeNull();
    expect(coverBookMatch![1]).toContain('grid-template-rows: minmax(0, 1fr) auto minmax(0, 1fr);');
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

    // dawn_banner opening: two-stage center hero -> float down -> shrink/expand -> rest -> fade out
    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'dawn_banner', stage: 'banner', kind: 'endless', phaseProgress: 0.03 },
      out,
    );
    expect(out.veilOpacity).toBe(0);
    expect(out.cardOpacity).toBeGreaterThan(0.2);
    expect(out.cardOpacity).toBeLessThan(1);
    expect(out.cardLift).toBe(1);
    expect(out.kickerHero).toBe(1);
    expect(out.detailsExpand).toBe(0);
    expect(out.detailsOpacity).toBe(0);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'dawn_banner', stage: 'banner', kind: 'endless', phaseProgress: 0.08 },
      out,
    );
    expect(out.veilOpacity).toBe(0);
    expect(out.cardOpacity).toBeCloseTo(1, 5);
    expect(out.cardLift).toBe(1);
    expect(out.kickerHero).toBe(1);
    expect(out.detailsExpand).toBe(0);
    expect(out.detailsOpacity).toBe(0);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'dawn_banner', stage: 'banner', kind: 'endless', phaseProgress: 0.22 },
      out,
    );
    expect(out.cardLift).toBeGreaterThan(0);
    expect(out.cardLift).toBeLessThan(1);
    expect(out.kickerHero).toBe(1);
    expect(out.detailsExpand).toBe(0);
    expect(out.detailsOpacity).toBe(0);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'dawn_banner', stage: 'banner', kind: 'endless', phaseProgress: 0.35 },
      out,
    );
    expect(out.cardLift).toBe(0);
    expect(out.kickerHero).toBeGreaterThan(0);
    expect(out.kickerHero).toBeLessThan(1);
    expect(out.detailsExpand).toBeGreaterThan(0);
    expect(out.detailsExpand).toBeLessThan(1);
    expect(out.detailsOpacity).toBeGreaterThan(0);
    expect(out.detailsOpacity).toBeLessThan(1);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'dawn_banner', stage: 'banner', kind: 'endless', phaseProgress: 0.55 },
      out,
    );
    expect(out.veilOpacity).toBe(0);
    expect(out.cardOpacity).toBeCloseTo(1, 5);
    expect(out.cardLift).toBe(0);
    expect(out.kickerHero).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'dawn_banner', stage: 'banner', kind: 'endless', phaseProgress: 1.0 },
      out,
    );
    expect(out.veilOpacity).toBe(0);
    expect(out.cardOpacity).toBeCloseTo(0, 5);

    // dawn_banner respects prefersReducedMotion and per-message style overrides
    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'dawn_banner', stage: 'banner', kind: 'endless', phaseProgress: 0.08 },
      out,
      true,
    );
    expect(out.cardLift).toBe(0);
    expect(out.kickerHero).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'dawn_banner', stage: 'banner', kind: 'endless', phaseProgress: 0.08 },
      out,
      false,
      { banner_endless: { ...BOTTOM_MESSAGE_PRESENTATIONS.banner_endless, style: 'float_down' } },
    );
    expect(out.cardLift).toBe(1);
    expect(out.kickerHero).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'dawn_banner', stage: 'banner', kind: 'endless', phaseProgress: 0.08 },
      out,
      false,
      { banner_endless: { ...BOTTOM_MESSAGE_PRESENTATIONS.banner_endless, style: 'bottom_fade' } },
    );
    expect(out.cardLift).toBe(0);
    expect(out.kickerHero).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);

    // whiteout_angels also respects per-message style overrides
    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'closing', theme: 'whiteout_angels', stage: 'whiteout', kind: 'timeout', phaseProgress: 0.25, whiteoutIntensity: 0.25 },
      out,
      false,
      { timeout: { ...BOTTOM_MESSAGE_PRESENTATIONS.timeout, style: 'float_down' } },
    );
    expect(out.cardLift).toBeGreaterThan(0);
    expect(out.kickerHero).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'closing', theme: 'whiteout_angels', stage: 'whiteout', kind: 'timeout', phaseProgress: 0.25, whiteoutIntensity: 0.25 },
      out,
      false,
      { timeout: { ...BOTTOM_MESSAGE_PRESENTATIONS.timeout, style: 'bottom_fade' } },
    );
    expect(out.cardLift).toBe(0);
    expect(out.kickerHero).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);

    // whiteout_angels closing (center hero NIGHT HAS FALLEN floating down) / hold (shrink -> expand -> fade) / opening / awaiting_push_off / dismissing
    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'closing', theme: 'whiteout_angels', stage: 'whiteout', phaseProgress: 0.1 },
      out,
    );
    expect(out.cardLift).toBe(1);
    expect(out.kickerHero).toBe(1);
    expect(out.detailsExpand).toBe(0);
    expect(out.detailsOpacity).toBe(0);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'closing', theme: 'whiteout_angels', stage: 'whiteout', phaseProgress: 0.5, whiteoutIntensity: 0.5 },
      out,
    );
    expect(out.veilOpacity).toBeCloseTo(0.5, 5);
    expect(out.cardOpacity).toBe(1);
    expect(out.cardLift).toBeGreaterThan(0);
    expect(out.cardLift).toBeLessThan(1);
    expect(out.kickerHero).toBe(1);
    expect(out.detailsOpacity).toBe(0);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'closing', theme: 'whiteout_angels', stage: 'whiteout', phaseProgress: 0.98, whiteoutIntensity: 0.98 },
      out,
    );
    expect(out.veilOpacity).toBeCloseTo(0.98, 5);
    expect(out.cardOpacity).toBe(1);
    expect(out.cardLift).toBe(0);
    expect(out.kickerHero).toBe(1);
    expect(out.detailsOpacity).toBe(0);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'hold', theme: 'whiteout_angels', stage: 'angels', phaseProgress: 0.4, whiteoutIntensity: 1 },
      out,
    );
    expect(out.veilOpacity).toBe(1);
    expect(out.cardOpacity).toBe(1);
    expect(out.cardLift).toBe(0);
    expect(out.kickerHero).toBeGreaterThan(0);
    expect(out.kickerHero).toBeLessThan(1);
    expect(out.detailsExpand).toBeGreaterThan(0);
    expect(out.detailsExpand).toBeLessThan(1);
    expect(out.detailsOpacity).toBe(0);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'hold', theme: 'whiteout_angels', stage: 'angels', phaseProgress: 0.9, whiteoutIntensity: 1 },
      out,
    );
    expect(out.kickerHero).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBeGreaterThan(0);
    expect(out.detailsOpacity).toBeLessThanOrEqual(0.35);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'whiteout_angels', stage: 'angels', phaseProgress: 0.07, whiteoutIntensity: 0.95 },
      out,
    );
    expect(out.detailsOpacity).toBeGreaterThan(0.35);
    expect(out.detailsOpacity).toBeLessThan(1);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'whiteout_angels', stage: 'angels', phaseProgress: 0.35, whiteoutIntensity: 0.78 },
      out,
    );
    const earlyOpenVeil = out.veilOpacity;
    expect(earlyOpenVeil).toBeCloseTo(0.78, 5);
    expect(out.cardOpacity).toBe(1);
    expect(out.cardLift).toBe(0);
    expect(out.kickerHero).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'opening', theme: 'whiteout_angels', stage: 'angels', phaseProgress: 0.65, whiteoutIntensity: 0.55 },
      out,
    );
    expect(out.veilOpacity).toBeCloseTo(0.55, 5);
    expect(out.veilOpacity).toBeLessThan(earlyOpenVeil);
    expect(out.cardOpacity).toBe(1);

    // prefersReducedMotion keeps card docked with full final text layout
    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'closing', theme: 'whiteout_angels', stage: 'whiteout', phaseProgress: 0.25, whiteoutIntensity: 0.25 },
      out,
      true,
    );
    expect(out.cardLift).toBe(0);
    expect(out.kickerHero).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);
    expect(out.veilOpacity).toBeCloseTo(0.25, 5);

    expect(LEVEL_TRANSITION_TUNING.whiteoutTouchdownResidual).toBeGreaterThan(0);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'awaiting_push_off', theme: 'whiteout_angels', stage: 'angels', phaseProgress: 0, whiteoutIntensity: 0.25 },
      out,
    );
    expect(out.veilOpacity).toBeCloseTo(0.25, 5);
    expect(out.cardOpacity).toBe(1);
    expect(out.cardLift).toBe(0);
    expect(out.kickerHero).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);

    evaluateTransitionVisuals(
      { ...base, active: true, phase: 'dismissing', theme: 'whiteout_angels', stage: 'angels', phaseProgress: 0.5, whiteoutIntensity: 0.15 },
      out,
    );
    expect(out.veilOpacity).toBeCloseTo(0.15, 5);
    expect(out.cardOpacity).toBeCloseTo(0.5, 5);
    expect(out.cardLift).toBe(0);
    expect(out.kickerHero).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);

    evaluateTransitionVisuals(
      { ...base, active: false, phase: 'none', theme: 'whiteout_angels', stage: 'angels', phaseProgress: 0, whiteoutIntensity: 0.08 },
      out,
    );
    expect(out.veilOpacity).toBeCloseTo(0.08, 5);
    expect(out.cardOpacity).toBe(0);

    evaluateTransitionVisuals(
      { ...base, active: false, phase: 'none', theme: 'whiteout_angels', stage: 'angels', phaseProgress: 0, whiteoutIntensity: 0 },
      out,
    );
    expect(out.veilOpacity).toBe(0);
    expect(out.cardOpacity).toBe(0);

    // continue dawn_banner lifecycle: opening (center -> bottom) -> awaiting_push_off (held opaque) -> dismissing (fade out)
    evaluateTransitionVisuals(
      { ...base, active: true, kind: 'continue', theme: 'dawn_banner', stage: 'banner', phase: 'opening', phaseProgress: 0.2 },
      out,
    );
    expect(out.veilOpacity).toBe(0);
    expect(out.cardOpacity).toBeCloseTo(1, 3);
    expect(out.cardLift).toBeCloseTo(1, 3);
    expect(out.detailsOpacity).toBe(0);

    evaluateTransitionVisuals(
      { ...base, active: true, kind: 'continue', theme: 'dawn_banner', stage: 'banner', phase: 'opening', phaseProgress: 1.0 },
      out,
    );
    expect(out.cardOpacity).toBe(1);
    expect(out.cardLift).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);

    evaluateTransitionVisuals(
      { ...base, active: true, kind: 'continue', theme: 'dawn_banner', stage: 'banner', phase: 'awaiting_push_off', phaseProgress: 0 },
      out,
    );
    expect(out.cardOpacity).toBe(1);
    expect(out.cardLift).toBe(0);
    expect(out.kickerHero).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);

    evaluateTransitionVisuals(
      { ...base, active: true, kind: 'continue', theme: 'dawn_banner', stage: 'banner', phase: 'dismissing', phaseProgress: 0.5 },
      out,
    );
    expect(out.cardOpacity).toBeCloseTo(0.5, 5);
    expect(out.cardLift).toBe(0);
    expect(out.detailsOpacity).toBe(1);

    evaluateTransitionVisuals(
      { ...base, active: true, kind: 'continue', theme: 'dawn_banner', stage: 'banner', phase: 'dismissing', phaseProgress: 1.0 },
      out,
    );
    expect(out.cardOpacity).toBe(0);

    expect(formatCampaignBandLabel('badger')).toBe('Novice Trail');
    expect(formatCampaignBandLabel('gnome')).toBe('Intermediate Trail');
    expect(formatCampaignBandLabel('fox')).toBe('Expert Trail');
    expect(formatCampaignBandLabel('jackalope')).toBe('Master Trail');

    const expectedTimeoutCopy = {
      kicker: 'NIGHT HAS FALLEN',
      title: 'Chapter 3 · Sunlit Valley',
      subtitle: 'Back to first light · Try 2 · Score 1,250',
    };
    expect(
      formatLevelTransitionCopy({
        ...base,
        kind: 'timeout',
        stage: 'whiteout',
        levelNumber: 3,
        levelName: 'Sunlit Valley',
        attemptNumber: 2,
        snapshotScore: 1250,
      }),
    ).toEqual(expectedTimeoutCopy);

    expect(
      formatLevelTransitionCopy({
        ...base,
        kind: 'timeout',
        stage: 'angels',
        levelNumber: 3,
        levelName: 'Sunlit Valley',
        attemptNumber: 2,
        snapshotScore: 1250,
      }),
    ).toEqual(expectedTimeoutCopy);

    const expectedCrevasseCopy = {
      kicker: 'INTO THE CREVASSE',
      title: 'Chapter 3 · Sunlit Valley',
      subtitle: 'Replaying chapter · Try 2 · Score 1,250',
    };
    const crevasseState = {
      ...base,
      kind: 'crevasse' as const,
      stage: 'whiteout' as const,
      levelNumber: 3,
      levelName: 'Sunlit Valley',
      attemptNumber: 2,
      snapshotScore: 1250,
    };
    expect(getTransitionMessageId(crevasseState)).toBe('timeout');
    expect(formatLevelTransitionCopy(crevasseState)).toEqual(expectedCrevasseCopy);
    expect(formatLevelTransitionCopy({ ...crevasseState, stage: 'angels' })).toEqual(
      expectedCrevasseCopy,
    );

    expect(formatLevelTransitionCopy({ ...base, kind: 'endless', stage: 'banner' })).toEqual({
      kicker: 'STORY COMPLETE',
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
      kicker: 'CHAPTER 4 OF 12',
      title: 'Cedar Ridge',
      subtitle: 'Intermediate Trail',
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
      kicker: 'REPLAYING CHAPTER 2',
      title: 'Pinecrest Trail',
      subtitle: 'Try 3 · Score 450',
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
      kicker: 'A FRESH START · CHAPTER 1',
      title: 'Morning Meadow',
      subtitle: 'Starting from Chapter 1',
    });

    expect(
      formatLevelTransitionCopy({
        ...base,
        kind: 'continue',
        stage: 'banner',
        levelNumber: 4,
        levelName: 'Cedar Ridge',
        stageName: 'Cedar Hollow',
        band: 'gnome',
      }),
    ).toEqual({
      kicker: 'CONTINUING CHAPTER 4',
      title: 'Cedar Ridge',
      subtitle: 'Cedar Hollow · Intermediate Trail',
    });

    expect(
      formatLevelTransitionCopy({
        ...base,
        kind: 'continue',
        stage: 'banner',
        levelNumber: 4,
        levelName: 'Cedar Ridge',
        stageName: '',
        band: 'gnome',
      }),
    ).toEqual({
      kicker: 'CONTINUING CHAPTER 4',
      title: 'Cedar Ridge',
      subtitle: 'Intermediate Trail',
    });

    expect(
      formatLevelTransitionCopy({
        ...base,
        kind: 'continue',
        stage: 'banner',
        levelNumber: 0,
        stageName: 'Powder Bowl Meadow',
      }),
    ).toEqual({
      kicker: 'CONTINUING ENDLESS',
      title: 'Endless Slopes',
      subtitle: 'Powder Bowl Meadow · Free Ski',
    });

    expect(
      formatLevelTransitionCopy({
        ...base,
        kind: 'continue',
        stage: 'banner',
        levelNumber: 0,
        stageName: '',
      }),
    ).toEqual({
      kicker: 'CONTINUING ENDLESS',
      title: 'Endless Slopes',
      subtitle: 'Free Ski · No Timer',
    });

    expect(formatLevelTransitionCopy(base)).toEqual({
      kicker: '',
      title: '',
      subtitle: '',
    });

    const ch1 = getCampaignLevelDef(1)!;
    expect(formatChapterStampLabel(ch1)).toEqual({
      numberText: '1',
      name: 'Morning Meadow',
      bandLabel: 'Novice Trail',
    });

    const campaignSim = new SkiSimulation({ seed: 7, gameMode: 'campaign', campaignLevel: 3 });
    expect(formatPauseBookmarkSummary(campaignSim.getState())).toEqual({
      isCampaign: true,
      chapterHeading: 'Chapter 3',
      chapterName: 'Sunlit Valley',
      primaryStatLabel: 'Score',
      primaryStatValue: '0',
      secondaryStatLabel: 'Delivered',
      secondaryStatValue: '0',
    });
    campaignSim.dispose();

    const endlessSim = new SkiSimulation({ seed: 8, gameMode: 'endless' });
    expect(formatPauseBookmarkSummary(endlessSim.getState())).toEqual({
      isCampaign: false,
      chapterHeading: 'Endless Slopes',
      chapterName: 'Free Ski · No Timer',
      primaryStatLabel: 'Distance',
      primaryStatValue: '0 m',
      secondaryStatLabel: 'Score',
      secondaryStatValue: '0',
    });
    endlessSim.dispose();

    const deskCards = buildStorybookControlsCards(
      { hasTouch: false, hasKeyboard: true, definitivelyNoTilt: true },
      false,
      true,
    );
    expect(deskCards.map((c) => c.diagramKind)).toEqual(['keyboard']);
    const touchCards = buildStorybookControlsCards(
      { hasTouch: true, hasKeyboard: false, definitivelyNoTilt: false },
      false,
      false,
    );
    expect(touchCards.map((c) => c.diagramKind)).toEqual(['touch', 'tilt']);
    const tiltCards = buildStorybookControlsCards(
      { hasTouch: true, hasKeyboard: true, definitivelyNoTilt: false },
      true,
      false,
    );
    expect(tiltCards.map((c) => c.diagramKind)).toEqual(['tilt', 'keyboard']);

    // Chapter stamp crops center Badger meadow trail nicely & brass SVGs have no duplicate id attributes
    expect(getChapterStampCropPosition(1, 'badger')).toBe('36% 52%');
    expect(getChapterStampCropPosition(1, 'fox')).toBe('22% 50%');
    expect(COVER_CLASP_KEYHOLE_SVG).not.toContain('id="');
    expect(COVER_CLASP_STRAP_SVG).not.toContain('id="');
  });

  it('sanitizes non-finite sunset/transition inputs and uses dynamic campaign totalLevels (BUG-UI-02, BUG-UI-07, BUG-UI-11)', () => {
    const sunsetOut = evaluateSunsetBarVisualState(
      0.9,
      Number.NaN,
      1,
      false,
      createSunsetBarVisualState(),
    );
    for (const val of Object.values(sunsetOut)) {
      expect(Number.isFinite(val)).toBe(true);
    }

    const sim = new SkiSimulation({ seed: 11, gameMode: 'campaign', campaignLevel: 1 });
    const baseState = sim.getState();
    const trOut = evaluateTransitionVisuals(
      {
        ...baseState.campaign.transition,
        active: true,
        theme: 'whiteout_angels',
        phase: 'closing',
        phaseProgress: Number.NaN,
        whiteoutIntensity: Number.NaN,
      },
      createTransitionVisualsOut(),
    );
    expect(Number.isFinite(trOut.veilOpacity)).toBe(true);
    expect(Number.isFinite(trOut.cardOpacity)).toBe(true);
    expect(Number.isFinite(trOut.cardLift)).toBe(true);
    expect(Number.isFinite(trOut.kickerHero)).toBe(true);

    const customGoal = formatCampaignGoalDisplay({
      ...baseState.campaign,
      active: true,
      levelNumber: 5,
      totalLevels: 5,
    });
    expect(customGoal.goalSubtext).toContain('All 5 chapters');
    expect(customGoal.goalSubtext).not.toContain('All 12 chapters');

    const badSummary = formatPauseBookmarkSummary({
      ...baseState,
      deliveredTotal: Number.NaN,
    });
    expect(badSummary.secondaryStatValue).toBe('0');
    sim.dispose();
  });

  it('formats chapter best score, star aria labels, and Play/Replay Chapter labels, and ships a clean sg-sym-star sprite symbol', () => {
    expect(formatChapterBestScoreLabel(9850)).toBe('Best 9,850');
    expect(formatChapterBestScoreLabel(-5)).toBe('Best 0');
    expect(formatChapterStarsAriaLabel(0)).toBe('');
    expect(formatChapterStarsAriaLabel(2)).toBe('2 of 3 stars');
    expect(formatChapterStarsAriaLabel(3, 11250)).toBe('3 of 3 stars, best score 11,250');

    expect(formatPlayChapterLabel(1)).toBe('Play Chapter 1');
    expect(formatPlayChapterLabel(12)).toBe('Play Chapter 12');
    expect(formatPlayChapterLabel(0)).toBe('Play Chapter 1');
    expect(formatPlayChapterLabel(99)).toBe('Play Chapter 12');
    expect(formatPlayChapterLabel(Number.NaN)).toBe('Play Chapter 1');
    expect(formatPlayChapterLabel(1, true)).toBe('Replay Chapter 1');
    expect(formatPlayChapterLabel(12, true)).toBe('Replay Chapter 12');

    const starSymMatch = SVG_SPRITE_SHEET_HTML.match(/<symbol id="sg-sym-star"[\s\S]*?<\/symbol>/);
    expect(starSymMatch).not.toBeNull();
    expect(starSymMatch![0]).toContain('viewBox="0 0 16 16"');
    expect(starSymMatch![0].match(/\bid="/g)).toHaveLength(1);
  });
});
