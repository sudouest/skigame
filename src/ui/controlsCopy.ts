import type { TiltControlStatus } from '../core/input';

export function formatTiltStatusText(enabled: boolean, status: TiltControlStatus): string {
  switch (status) {
    case 'insecure':
      return 'Tilt steering requires HTTPS';
    case 'denied':
      return 'Motion access denied — allow in browser settings';
    case 'requesting':
      return 'Waiting for motion sensor permission…';
    case 'waiting':
      return enabled ? 'Waiting for motion sensors…' : '';
    case 'active':
      return 'Tilt device to carve · Touch & hold to brake';
    case 'no-sensor':
      return 'No accelerometer detected — using standard controls';
    case 'unsupported':
      return 'Motion sensors unavailable in this browser';
    case 'inactive':
    default:
      return '';
  }
}

export interface DeviceInputCapabilities {
  readonly hasTouch: boolean;
  readonly hasKeyboard: boolean;
  readonly definitivelyNoTilt: boolean;
}

export interface DeviceCapabilityEnv {
  readonly hasDeviceOrientation?: boolean;
  readonly hasDeviceMotion?: boolean;
  readonly coarsePointer?: boolean;
  readonly finePointer?: boolean;
  readonly maxTouchPoints?: number;
  readonly userAgent?: string;
  readonly platform?: string;
}

export function detectDeviceInputCapabilities(
  env?: DeviceCapabilityEnv,
): DeviceInputCapabilities {
  const hasWin = typeof window !== 'undefined';
  const hasMatchMedia = hasWin && typeof window.matchMedia === 'function';
  const hasNav = typeof navigator !== 'undefined';

  const hasDeviceOrientation =
    env?.hasDeviceOrientation ?? (hasWin ? 'DeviceOrientationEvent' in window : undefined);
  const hasDeviceMotion =
    env?.hasDeviceMotion ?? (hasWin ? 'DeviceMotionEvent' in window : undefined);
  const coarsePointer =
    env?.coarsePointer ??
    (hasMatchMedia
      ? window.matchMedia('(any-pointer: coarse)').matches ||
        window.matchMedia('(pointer: coarse)').matches
      : false);
  const finePointer =
    env?.finePointer ??
    (hasMatchMedia
      ? window.matchMedia('(any-pointer: fine)').matches ||
        window.matchMedia('(pointer: fine)').matches
      : undefined);

  const maxTouchPoints =
    env?.maxTouchPoints ??
    (hasNav && typeof navigator.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0);
  const userAgent = env?.userAgent ?? (hasNav ? (navigator.userAgent ?? '') : '');
  const platform = env?.platform ?? (hasNav ? (navigator.platform ?? '') : '');

  const hasTouch = Boolean(coarsePointer || maxTouchPoints > 0);
  const hasKeyboard = finePointer !== undefined ? finePointer || !hasTouch : !hasTouch;

  const missingMotionApis =
    (hasDeviceOrientation !== undefined || hasDeviceMotion !== undefined) &&
    !hasDeviceOrientation &&
    !hasDeviceMotion;
  const isDesktopMacWithoutTouch =
    (platform === 'MacIntel' || /\bMacintosh\b/i.test(userAgent)) &&
    maxTouchPoints === 0 &&
    !coarsePointer;

  return {
    hasTouch,
    hasKeyboard,
    definitivelyNoTilt: Boolean(missingMotionApis || isDesktopMacWithoutTouch),
  };
}

export interface ControlsHelpSection {
  readonly heading: string;
  readonly linesHtml: readonly string[];
}

export interface StorybookControlsCardInfo {
  readonly diagramKind: 'tilt' | 'touch' | 'keyboard';
  readonly heading: string;
  readonly summaryHtml: string;
}

export interface ControlsHelpModel {
  readonly sections: readonly ControlsHelpSection[];
  readonly cards: readonly StorybookControlsCardInfo[];
  readonly statusText: string;
  readonly statusTone: '' | 'info' | 'warn';
  readonly hasAlert: boolean;
}

const KEYBOARD_COMPACT_SECTION: ControlsHelpSection = {
  heading: 'Keyboard',
  linesHtml: [
    '<span class="sg-kbd">A</span>/<span class="sg-kbd">D</span> or Arrows carve · <span class="sg-kbd">S</span> brake · <span class="sg-kbd">Esc</span> pause',
  ],
};

const KEYBOARD_COMPACT_CARD: StorybookControlsCardInfo = {
  diagramKind: 'keyboard',
  heading: 'Keyboard',
  summaryHtml:
    '<span class="sg-kbd">A</span>/<span class="sg-kbd">D</span> or Arrows carve · <span class="sg-kbd">S</span> brake · <span class="sg-kbd">Space</span> push off · <span class="sg-kbd">Esc</span> pause',
};

export function buildControlsHelpModel(
  capabilities: DeviceInputCapabilities,
  tiltSelected: boolean,
  tiltEnabled: boolean,
  tiltStatus: TiltControlStatus,
  tiltToggleHidden: boolean,
): ControlsHelpModel {
  const sections: ControlsHelpSection[] = [];
  const cards: StorybookControlsCardInfo[] = [];

  if (tiltSelected && !tiltToggleHidden) {
    sections.push({
      heading: 'Tilt Controls',
      linesHtml: [
        '<strong>Carve:</strong> Tilt device left / right',
        '<strong>Brake:</strong> Touch & hold screen',
      ],
    });
    cards.push({
      diagramKind: 'tilt',
      heading: 'Tilt to Steer',
      summaryHtml:
        '<strong>Carve:</strong> Lean device left / right<br/><strong>Brake:</strong> Touch &amp; hold screen<br/><strong>Push off:</strong> Swipe forward',
    });
    if (capabilities.hasKeyboard) {
      sections.push(KEYBOARD_COMPACT_SECTION);
      cards.push(KEYBOARD_COMPACT_CARD);
    }
  } else if (capabilities.hasTouch && !capabilities.hasKeyboard) {
    sections.push({
      heading: 'Touch Controls',
      linesHtml: [
        '<strong>Carve:</strong> Drag left / right',
        '<strong>Brake:</strong> 2-finger hold',
      ],
    });
    cards.push({
      diagramKind: 'touch',
      heading: 'Touch & Drag',
      summaryHtml:
        '<strong>Carve:</strong> Drag left / right<br/><strong>Brake:</strong> 2-finger hold<br/><strong>Push off:</strong> Swipe forward',
    });
    if (!tiltToggleHidden) {
      cards.push({
        diagramKind: 'tilt',
        heading: 'Optional Tilt',
        summaryHtml: 'Enable <strong>Tilt</strong> in Settings to lean left &amp; right.',
      });
    }
  } else if (capabilities.hasKeyboard && !capabilities.hasTouch) {
    sections.push({
      heading: 'Keyboard Controls',
      linesHtml: [
        '<strong>Carve:</strong> <span class="sg-kbd">A</span>/<span class="sg-kbd">D</span> or Arrows',
        '<strong>Brake:</strong> <span class="sg-kbd">S</span> (or <span class="sg-kbd">↓</span>) · <strong>Pause:</strong> <span class="sg-kbd">Esc</span>',
      ],
    });
    cards.push({
      diagramKind: 'keyboard',
      heading: 'Keyboard',
      summaryHtml:
        '<strong>Carve:</strong> <span class="sg-kbd">A</span>/<span class="sg-kbd">D</span> or Arrows<br/><strong>Brake:</strong> <span class="sg-kbd">S</span> or <span class="sg-kbd">↓</span><br/><strong>Push off:</strong> <span class="sg-kbd">Space</span> · <strong>Pause:</strong> <span class="sg-kbd">Esc</span>',
    });
  } else {
    sections.push(KEYBOARD_COMPACT_SECTION, {
      heading: 'Touch',
      linesHtml: ['<strong>Drag</strong> carve · <strong>2-finger hold</strong> brake'],
    });
    cards.push(KEYBOARD_COMPACT_CARD, {
      diagramKind: 'touch',
      heading: 'Touch & Drag',
      summaryHtml: '<strong>Drag</strong> carve · <strong>2-finger hold</strong> brake · <strong>Swipe</strong> push off',
    });
  }

  let statusText = '';
  let statusTone: '' | 'info' | 'warn' = '';
  let hasAlert = false;

  if (!tiltToggleHidden) {
    if (
      tiltStatus === 'denied' ||
      tiltStatus === 'insecure' ||
      tiltStatus === 'no-sensor' ||
      tiltStatus === 'unsupported'
    ) {
      statusText = formatTiltStatusText(tiltEnabled, tiltStatus);
      statusTone = 'warn';
      hasAlert = statusText.length > 0;
    } else if (tiltStatus === 'requesting' || (tiltStatus === 'waiting' && tiltEnabled)) {
      statusText = formatTiltStatusText(tiltEnabled, tiltStatus);
      statusTone = 'info';
    }
  }

  return { sections, cards, statusText, statusTone, hasAlert };
}

export function buildStorybookControlsCards(
  capabilities: DeviceInputCapabilities,
  tiltSelected: boolean,
  tiltToggleHidden: boolean,
): readonly StorybookControlsCardInfo[] {
  return buildControlsHelpModel(capabilities, tiltSelected, false, 'inactive', tiltToggleHidden).cards;
}

export function formatPushOffPrompt(
  capabilities: DeviceInputCapabilities,
  tiltEnabled: boolean,
  lastInputSource?: 'none' | 'keyboard' | 'touch',
): string {
  if (
    tiltEnabled ||
    lastInputSource === 'touch' ||
    (lastInputSource !== 'keyboard' && capabilities.hasTouch && !capabilities.hasKeyboard)
  ) {
    return 'Swipe forward to push off';
  }
  return 'Space to push off';
}

export function formatControlsHint(tiltActive: boolean): string {
  return tiltActive
    ? 'Carve: Tilt Device (or A/D) · Brake: Touch & Hold (or S)'
    : 'Carve: A/D, Arrows, or Drag · Brake: S or 2-Finger Hold';
}
