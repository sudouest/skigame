import { clamp, damp, nonNegativeFiniteOr, positiveFiniteOr } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import {
  clearInputIgnore,
  createBtn,
  createEl,
  createHtmlEl,
  quantizeDistanceKey,
  removeAttr,
  setAttr,
  setInputIgnore,
} from '../domUtils';
import { formatDistanceM, formatScore } from '../hudFormatting';
import {
  computeDaylightElapsedRatio,
  computeSunsetPulseFreqHz,
  createSunsetBarVisualState,
  evaluateSunsetBarVisualState,
  evaluateSunsetColorPalette,
  getClockUrgency,
  getSunsetHeatTier,
  type ClockUrgency,
  type SunsetBarVisualState,
  type SunsetHeatTier,
} from '../sunsetPalette';
import { PAUSE_PLAY_ICON_SVG, SOUND_MUTE_ICON_SVG, SUN_EMBLEM_SVG, svgUse } from '../svgSpriteSheet';
import type { OverlayMode } from '../types';

type SvgAttrEl = { setAttribute?: (name: string, val: string) => void };

const SCORE_BUMP_KEYFRAMES: Keyframe[] = [
  { transform: 'scale(1)' },
  { transform: 'scale(1.09)', offset: 0.45 },
  { transform: 'scale(1)' },
];
const SCORE_BUMP_OPTIONS: KeyframeAnimationOptions = {
  duration: 180,
  easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
};

export interface TopBarCallbacks {
  readonly onTogglePause: () => void;
  readonly onToggleMute?: () => void;
  readonly onScrubClockRatio?: (elapsedRatio01: number) => void;
}

export class TopBarView {
  readonly sunsetVignetteEl: HTMLDivElement;
  readonly topBarEl: HTMLDivElement;

  private readonly callbacks: TopBarCallbacks;
  private readonly prefersReducedMotion: boolean;
  private readonly hudBarEl: HTMLDivElement;
  private readonly scoreValueEl: HTMLSpanElement;
  private readonly barDividerEl: HTMLSpanElement;
  private readonly distanceSegEl: HTMLDivElement;
  private readonly distanceValueEl: HTMLSpanElement;
  private readonly sunsetTrackWrapEl: HTMLDivElement;
  private readonly sunsetRimGlowEl: HTMLDivElement;
  private readonly sunsetWarmthEl: HTMLDivElement;
  private readonly sunLaneEl: HTMLDivElement;
  private readonly sunMarkerEl: HTMLDivElement;
  private readonly sunHaloEl: HTMLSpanElement;
  private readonly sunRaysEl: HTMLSpanElement;
  private readonly sunEmblemEl: HTMLSpanElement;
  private readonly sunOuterRaysEl: SvgAttrEl | null;
  private readonly sunInnerRaysEl: SvgAttrEl | null;
  private readonly sunFaceEl: SvgAttrEl | null;
  private readonly sunCheekEls: SvgAttrEl[] = [];
  private readonly sunDetailEls: SvgAttrEl[] = [];
  private readonly muteBtn: HTMLButtonElement;
  private readonly pauseBtn: HTMLButtonElement;

  private readonly sunsetVisualScratch: SunsetBarVisualState = createSunsetBarVisualState();
  private lastTrackedScore = 0;
  private lastRenderedScore = -1;
  private lastShowDistance = false;
  private lastRenderedDistKey = -1;
  private lastGoldenActive = false;
  private lastClockEnabled: boolean | null = null;
  private lastClockHidden: boolean | null = null;
  private displayedSunProgress = -1;
  private displayedActiveBlend = 0;
  private sunPulsePhaseRad = 0;
  private scrubEnabled = false;
  private isScrubbingClock = false;
  private activeScrubPointerId: number | null = null;
  private snapSunProgressOnce = false;
  private lastClockUrgency: ClockUrgency = 'normal';
  private lastHeatTier: SunsetHeatTier = 'cool';
  private lastJourneyStep = -1;
  private lastBlueStep = -1;
  private lastSunPosQ = -1;
  private lastWarmthQ = -1;
  private lastHaloOpQ = -1;
  private lastRaysOpQ = -1;
  private lastSunScaleQ = -1;
  private lastHaloScaleQ = -1;
  private lastRaysScaleQ = -1;
  private lastRaysAngleQ = -1;
  private lastRimGlowQ = -1;
  private lastVignetteQ = -1;
  private lastProgressAriaNum = 100;
  private activeScoreBumpAnim: Animation | null = null;

  private readonly onMuteClick = (): void => {
    this.muteBtn.blur?.();
    this.callbacks.onToggleMute?.();
  };

  private readonly onPauseClick = (): void => {
    this.pauseBtn.blur?.();
    this.callbacks.onTogglePause();
  };

  private readonly onSunPointerDown = (ev: unknown): void => {
    const e = ev as {
      readonly clientX?: unknown;
      readonly pointerId?: unknown;
      readonly button?: unknown;
      stopPropagation?: () => void;
      preventDefault?: () => void;
    } | undefined;
    if (!e || typeof e.clientX !== 'number') return;
    if (typeof e.button === 'number' && e.button !== 0) return;
    e.stopPropagation?.();
    e.preventDefault?.();

    const pid = typeof e.pointerId === 'number' ? e.pointerId : 0;
    this.isScrubbingClock = true;
    this.activeScrubPointerId = pid;
    this.sunsetTrackWrapEl.classList.add('sg-sunset-scrubbing');

    const capEl = this.sunsetTrackWrapEl as unknown as {
      setPointerCapture?: (pointerId: number) => void;
    };
    if (typeof capEl.setPointerCapture === 'function' && typeof e.pointerId === 'number') {
      try {
        capEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer capture errors
      }
    }
    this.applySunScrubClientX(e.clientX);
  };

  private readonly onSunPointerMove = (ev: unknown): void => {
    if (!this.isScrubbingClock) return;
    const e = ev as {
      readonly clientX?: unknown;
      readonly pointerId?: unknown;
      stopPropagation?: () => void;
    } | undefined;
    if (!e || typeof e.clientX !== 'number') return;
    const pid = typeof e.pointerId === 'number' ? e.pointerId : 0;
    if (this.activeScrubPointerId !== null && pid !== this.activeScrubPointerId) return;
    e.stopPropagation?.();
    this.applySunScrubClientX(e.clientX);
  };

  private readonly onSunPointerUp = (ev: unknown): void => {
    if (!this.isScrubbingClock) return;
    const e = ev as { readonly pointerId?: unknown; stopPropagation?: () => void } | undefined;
    const pid = typeof e?.pointerId === 'number' ? e.pointerId : 0;
    if (this.activeScrubPointerId !== null && pid !== this.activeScrubPointerId) return;
    e?.stopPropagation?.();
    this.endSunScrub(typeof e?.pointerId === 'number' ? e.pointerId : undefined);
  };

  private readonly onSunTouchStopPropagation = (ev: unknown): void => {
    (ev as { stopPropagation?: () => void } | undefined)?.stopPropagation?.();
  };

  constructor(doc: Document, prefersReducedMotion: boolean, callbacks: TopBarCallbacks) {
    this.callbacks = callbacks;
    this.prefersReducedMotion = prefersReducedMotion;

    this.sunsetVignetteEl = createEl(doc, 'div', 'sg-sunset-vignette sg-hidden');
    this.sunsetVignetteEl.dataset.urgency = 'normal';

    this.topBarEl = createEl(doc, 'div', 'sg-topbar sg-hidden');
    this.hudBarEl = createEl(doc, 'div', 'sg-hud-bar');

    const vineSvg = svgUse('sg-sym-corner-vine');
    const flourishLeft = createHtmlEl(doc, 'span', 'sg-bar-flourish sg-bar-flourish-left', vineSvg);
    const flourishRight = createHtmlEl(doc, 'span', 'sg-bar-flourish sg-bar-flourish-right', vineSvg);

    const scoreSeg = createEl(doc, 'div', 'sg-score-seg');
    const giftIcon = createHtmlEl(doc, 'span', 'sg-gift-icon', svgUse('sg-sym-gift'));
    this.scoreValueEl = createEl(doc, 'span', 'sg-score-value', '0');
    scoreSeg.append(giftIcon, this.scoreValueEl);

    this.barDividerEl = createHtmlEl(doc, 'span', 'sg-bar-divider', svgUse('sg-sym-bar-divider'));

    this.sunsetTrackWrapEl = createEl(doc, 'div', 'sg-sunset-track-wrap');
    this.sunsetTrackWrapEl.dataset.urgency = 'normal';
    this.sunsetTrackWrapEl.dataset.heat = 'cool';
    setAttr(this.sunsetTrackWrapEl, 'role', 'progressbar');
    setAttr(this.sunsetTrackWrapEl, 'aria-label', 'Daylight remaining until sunset');
    setAttr(this.sunsetTrackWrapEl, 'aria-valuemin', '0');
    setAttr(this.sunsetTrackWrapEl, 'aria-valuemax', '100');
    setAttr(this.sunsetTrackWrapEl, 'aria-valuenow', '100');

    this.sunsetRimGlowEl = createEl(doc, 'div', 'sg-sunset-rim-glow');
    setAttr(this.sunsetRimGlowEl, 'aria-hidden', 'true');

    const sunsetTrackEl = createEl(doc, 'div', 'sg-sunset-track');
    this.sunsetWarmthEl = createEl(doc, 'div', 'sg-sunset-sky-warmth');
    const morningArt = createHtmlEl(doc, 'div', 'sg-sunset-morning-art', svgUse('sg-sym-sunset-morning'));
    const ridgeArt = createHtmlEl(doc, 'div', 'sg-sunset-ridge-art', svgUse('sg-sym-sunset-ridge'));
    sunsetTrackEl.append(this.sunsetWarmthEl, morningArt, ridgeArt);

    this.sunLaneEl = createEl(doc, 'div', 'sg-sunset-sun-lane');
    this.sunMarkerEl = createEl(doc, 'div', 'sg-sunset-sun-marker');
    this.sunHaloEl = createEl(doc, 'span', 'sg-sunset-sun-halo');
    this.sunRaysEl = createHtmlEl(doc, 'span', 'sg-sunset-sun-rays', svgUse('sg-sym-sun-rays'));
    this.sunEmblemEl = createHtmlEl(doc, 'span', 'sg-sunset-sun-emblem', SUN_EMBLEM_SVG);

    const sunQuery = (this.sunEmblemEl as unknown as { querySelector?: (sel: string) => unknown })
      .querySelector;
    const sunQueryAll = (
      this.sunEmblemEl as unknown as { querySelectorAll?: (sel: string) => Iterable<unknown> }
    ).querySelectorAll;
    this.sunOuterRaysEl =
      typeof sunQuery === 'function'
        ? ((sunQuery.call(this.sunEmblemEl, '.sg-sun-rays-outer') as SvgAttrEl | null) ?? null)
        : null;
    this.sunInnerRaysEl =
      typeof sunQuery === 'function'
        ? ((sunQuery.call(this.sunEmblemEl, '.sg-sun-rays-inner') as SvgAttrEl | null) ?? null)
        : null;
    this.sunFaceEl =
      typeof sunQuery === 'function'
        ? ((sunQuery.call(this.sunEmblemEl, '.sg-sun-face') as SvgAttrEl | null) ?? null)
        : null;
    if (typeof sunQueryAll === 'function') {
      for (const el of sunQueryAll.call(this.sunEmblemEl, '.sg-sun-cheek')) {
        this.sunCheekEls.push(el as SvgAttrEl);
      }
      for (const el of sunQueryAll.call(this.sunEmblemEl, '.sg-sun-detail')) {
        this.sunDetailEls.push(el as SvgAttrEl);
      }
    }

    this.sunMarkerEl.append(this.sunHaloEl, this.sunRaysEl, this.sunEmblemEl);
    this.sunLaneEl.appendChild(this.sunMarkerEl);
    this.sunsetTrackWrapEl.append(this.sunsetRimGlowEl, sunsetTrackEl, this.sunLaneEl);

    this.setClockScrubEnabled(typeof callbacks.onScrubClockRatio === 'function');

    this.distanceSegEl = createEl(doc, 'div', 'sg-distance-seg sg-hidden');
    setAttr(this.distanceSegEl, 'aria-label', 'Distance travelled');
    const distanceIcon = createHtmlEl(doc, 'span', 'sg-distance-icon', svgUse('sg-sym-distance'));
    this.distanceValueEl = createEl(doc, 'span', 'sg-distance-value', '0 m');
    this.distanceSegEl.append(distanceIcon, this.distanceValueEl);

    const hudActions = createEl(doc, 'div', 'sg-hud-actions');

    this.muteBtn = createBtn(doc, 'sg-icon-btn sg-btn-mute', undefined, this.onMuteClick);
    this.muteBtn.dataset.muted = 'false';
    setInputIgnore(this.muteBtn);
    setAttr(this.muteBtn, 'aria-label', 'Mute sound');
    setAttr(this.muteBtn, 'aria-pressed', 'false');
    setAttr(this.muteBtn, 'title', 'Toggle Sound [M]');
    this.muteBtn.innerHTML = SOUND_MUTE_ICON_SVG;

    this.pauseBtn = createBtn(doc, 'sg-icon-btn sg-btn-pause', undefined, this.onPauseClick);
    this.pauseBtn.dataset.paused = 'false';
    setAttr(this.pauseBtn, 'aria-label', 'Pause');
    setAttr(this.pauseBtn, 'title', 'Pause [Esc]');
    this.pauseBtn.innerHTML = PAUSE_PLAY_ICON_SVG;

    hudActions.append(this.muteBtn, this.pauseBtn);

    this.hudBarEl.append(
      flourishLeft,
      scoreSeg,
      this.barDividerEl,
      this.sunsetTrackWrapEl,
      this.distanceSegEl,
      hudActions,
      flourishRight,
    );
    this.topBarEl.append(this.hudBarEl);
  }

  setMuted(muted: boolean): void {
    const mutedStr = String(muted);
    this.muteBtn.dataset.muted = mutedStr;
    setAttr(this.muteBtn, 'aria-pressed', mutedStr);
    setAttr(this.muteBtn, 'aria-label', muted ? 'Unmute sound' : 'Mute sound');
  }

  setOverlayState(showOverlay: boolean, paused: boolean): void {
    if (showOverlay && this.isScrubbingClock) {
      this.endSunScrub(this.activeScrubPointerId ?? undefined);
    }
    this.topBarEl.classList.toggle('sg-hidden', showOverlay);
    this.pauseBtn.dataset.paused = String(paused);
    setAttr(this.pauseBtn, 'aria-label', paused ? 'Resume' : 'Pause');
  }

  setClockScrubEnabled(enabled: boolean): void {
    const next = enabled && typeof this.callbacks.onScrubClockRatio === 'function';
    if (next === this.scrubEnabled) return;
    this.scrubEnabled = next;

    const scrubEvents: ReadonlyArray<[string, EventListener, AddEventListenerOptions?]> = [
      ['pointerdown', this.onSunPointerDown as EventListener],
      ['pointermove', this.onSunPointerMove as EventListener],
      ['pointerup', this.onSunPointerUp as EventListener],
      ['pointercancel', this.onSunPointerUp as EventListener],
      ['touchstart', this.onSunTouchStopPropagation as EventListener, { passive: true }],
      ['touchmove', this.onSunTouchStopPropagation as EventListener, { passive: true }],
    ];
    if (next) {
      this.sunsetTrackWrapEl.classList.add('sg-sunset-scrubbable');
      setInputIgnore(this.sunsetTrackWrapEl);
      setAttr(this.sunsetTrackWrapEl, 'title', 'Drag sun to scrub time of day');
      for (const [type, fn, opts] of scrubEvents) {
        this.sunsetTrackWrapEl.addEventListener(type, fn, opts);
      }
      return;
    }

    if (this.isScrubbingClock) {
      this.endSunScrub(this.activeScrubPointerId ?? undefined);
    }
    this.sunsetTrackWrapEl.classList.remove('sg-sunset-scrubbable');
    clearInputIgnore(this.sunsetTrackWrapEl);
    removeAttr(this.sunsetTrackWrapEl, 'title');
    for (const [type, fn] of scrubEvents) {
      this.sunsetTrackWrapEl.removeEventListener(type, fn);
    }
  }

  resetTransient(initialScore: number): void {
    this.lastTrackedScore = initialScore;
    this.lastGoldenActive = false;
    this.hudBarEl.classList.remove('sg-golden-active');

    this.sunsetVignetteEl.dataset.urgency = 'normal';
    this.sunsetVignetteEl.style.opacity = '0';
    this.sunsetVignetteEl.classList.add('sg-hidden');
    this.sunsetTrackWrapEl.dataset.urgency = 'normal';
    this.sunsetTrackWrapEl.dataset.heat = 'cool';
    this.sunsetWarmthEl.style.opacity = '0';
    this.sunMarkerEl.style.transform = 'translate3d(0.00%, 0, 0)';
    this.sunHaloEl.style.opacity = '0';
    this.sunHaloEl.style.transform = 'scale(0.84)';
    this.sunRaysEl.style.opacity = '0';
    this.sunRaysEl.style.transform = 'scale(0.92)';
    this.sunEmblemEl.style.transform = 'scale(1)';
    this.sunsetRimGlowEl.style.opacity = '0';
    this.displayedSunProgress = -1;
    this.displayedActiveBlend = 0;
    this.sunPulsePhaseRad = 0;
    this.isScrubbingClock = false;
    this.activeScrubPointerId = null;
    this.snapSunProgressOnce = false;
    this.sunsetTrackWrapEl.classList.remove('sg-sunset-scrubbing');
    this.lastClockUrgency = 'normal';
    this.lastHeatTier = 'cool';
    this.lastJourneyStep = 0;
    this.lastBlueStep = 0;
    this.applySunsetColorPalette(0, 0);
    this.lastSunPosQ = 0;
    this.lastWarmthQ = 0;
    this.lastHaloOpQ = 0;
    this.lastRaysOpQ = 0;
    this.lastSunScaleQ = 1000;
    this.lastHaloScaleQ = 840;
    this.lastRaysScaleQ = 920;
    this.lastRaysAngleQ = 0;
    this.lastRimGlowQ = 0;
    this.lastVignetteQ = 0;
    this.lastProgressAriaNum = 100;
    setAttr(this.sunsetTrackWrapEl, 'aria-valuenow', '100');
  }

  update(
    simState: ReadonlySimState,
    overlayMode: OverlayMode,
    inGoalStage: boolean,
    dt: number,
  ): void {
    const safeScore = Math.round(nonNegativeFiniteOr(simState.score, 0));
    if (safeScore > this.lastTrackedScore && !this.prefersReducedMotion) {
      const anim = (this.scoreValueEl as HTMLElement & { animate?: Element['animate'] }).animate;
      if (typeof anim === 'function') {
        if (this.activeScoreBumpAnim) {
          this.activeScoreBumpAnim.cancel?.();
          this.activeScoreBumpAnim = null;
        }
        const created = anim.call(this.scoreValueEl, SCORE_BUMP_KEYFRAMES, SCORE_BUMP_OPTIONS);
        this.activeScoreBumpAnim = created ?? null;
      }
    }
    this.lastTrackedScore = safeScore;
    if (safeScore !== this.lastRenderedScore) {
      this.lastRenderedScore = safeScore;
      this.scoreValueEl.textContent = formatScore(safeScore);
    }

    const goldenActive = simState.goldenGlowRemainingSec > 0;
    if (goldenActive !== this.lastGoldenActive) {
      this.lastGoldenActive = goldenActive;
      this.hudBarEl.classList.toggle('sg-golden-active', goldenActive);
    }

    const clockEnabled = Boolean(simState.clockEnabled);
    const showDistance = !clockEnabled && simState.gameMode === 'endless';
    if (clockEnabled !== this.lastClockEnabled || showDistance !== this.lastShowDistance) {
      this.lastClockEnabled = clockEnabled;
      this.lastShowDistance = showDistance;
      this.barDividerEl.classList.toggle('sg-hidden', !(clockEnabled || showDistance));
      this.sunsetTrackWrapEl.classList.toggle('sg-hidden', !clockEnabled);
      this.distanceSegEl.classList.toggle('sg-hidden', !showDistance);
    }
    if (showDistance) {
      const safeDistM = nonNegativeFiniteOr(simState.distanceM, 0);
      const distKey = quantizeDistanceKey(safeDistM);
      if (distKey !== this.lastRenderedDistKey) {
        this.lastRenderedDistKey = distKey;
        this.distanceValueEl.textContent = formatDistanceM(safeDistM);
      }
    }
    const clockHidden = !clockEnabled;
    if (clockHidden !== this.lastClockHidden) {
      this.lastClockHidden = clockHidden;
      this.hudBarEl.dataset.clockHidden = String(clockHidden);
    }

    if (clockEnabled) {
      const targetElapsed = computeDaylightElapsedRatio(simState.timeRemainingSec, simState.maxTimeSec);
      const isActive = overlayMode === 'playing' && !simState.paused && !inGoalStage;
      if (overlayMode !== 'playing' && this.isScrubbingClock) {
        this.endSunScrub(this.activeScrubPointerId ?? undefined);
      }

      if (this.displayedSunProgress < 0 || this.isScrubbingClock || this.snapSunProgressOnce) {
        this.displayedSunProgress = targetElapsed;
        this.snapSunProgressOnce = false;
      } else if (!simState.paused && !inGoalStage && dt > 0) {
        const lambda = targetElapsed < this.displayedSunProgress ? 5.5 : 10.0;
        this.displayedSunProgress = damp(this.displayedSunProgress, targetElapsed, lambda, dt);
        if (Math.abs(targetElapsed - this.displayedSunProgress) < 1e-4) {
          this.displayedSunProgress = targetElapsed;
        }
      }

      const targetActive = isActive ? 1 : 0;
      this.displayedActiveBlend =
        dt > 0 ? damp(this.displayedActiveBlend, targetActive, 8.0, dt) : targetActive;
      if (Math.abs(targetActive - this.displayedActiveBlend) < 1e-3) {
        this.displayedActiveBlend = targetActive;
      }

      if (isActive && dt > 0 && this.displayedSunProgress > 0.5 && this.displayedActiveBlend > 0.001) {
        const freqHz = computeSunsetPulseFreqHz(this.displayedSunProgress);
        this.sunPulsePhaseRad = (this.sunPulsePhaseRad + dt * freqHz * Math.PI * 2) % (Math.PI * 2);
      }
      const vis = evaluateSunsetBarVisualState(
        this.displayedSunProgress,
        this.sunPulsePhaseRad,
        this.displayedActiveBlend,
        this.prefersReducedMotion,
        this.sunsetVisualScratch,
      );

      const safeMaxTime = positiveFiniteOr(simState.maxTimeSec, 90);
      const displayedTimeSec = (1 - this.displayedSunProgress) * safeMaxTime;

      const sunPosQ = Math.round(this.displayedSunProgress * 10000);
      if (sunPosQ !== this.lastSunPosQ) {
        this.lastSunPosQ = sunPosQ;
        this.sunMarkerEl.style.transform = `translate3d(${(sunPosQ / 100).toFixed(2)}%, 0, 0)`;
      }

      const warmthQ = Math.round(vis.skyWarmthOpacity * 250);
      if (warmthQ !== this.lastWarmthQ) {
        this.lastWarmthQ = warmthQ;
        this.sunsetWarmthEl.style.opacity = (warmthQ / 250).toFixed(3);
      }

      const haloOpQ = Math.round(vis.haloOpacity * 250);
      if (haloOpQ !== this.lastHaloOpQ) {
        this.lastHaloOpQ = haloOpQ;
        this.sunHaloEl.style.opacity = (haloOpQ / 250).toFixed(3);
      }

      const raysOpQ = Math.round(vis.raysOpacity * 250);
      if (raysOpQ !== this.lastRaysOpQ) {
        this.lastRaysOpQ = raysOpQ;
        this.sunRaysEl.style.opacity = (raysOpQ / 250).toFixed(3);
      }

      const sunScaleQ = Math.round(vis.sunScale * 1000);
      if (sunScaleQ !== this.lastSunScaleQ) {
        this.lastSunScaleQ = sunScaleQ;
        this.sunEmblemEl.style.transform = `scale(${(sunScaleQ / 1000).toFixed(3)})`;
      }

      const haloScaleQ = Math.round(vis.haloScale * 1000);
      if (haloScaleQ !== this.lastHaloScaleQ) {
        this.lastHaloScaleQ = haloScaleQ;
        this.sunHaloEl.style.transform = `scale(${(haloScaleQ / 1000).toFixed(3)})`;
      }

      const raysScaleQ = Math.round(vis.raysScale * 1000);
      const raysAngleQ = Math.round(vis.raysAngleDeg * 10);
      if (raysScaleQ !== this.lastRaysScaleQ || raysAngleQ !== this.lastRaysAngleQ) {
        this.lastRaysScaleQ = raysScaleQ;
        this.lastRaysAngleQ = raysAngleQ;
        this.sunRaysEl.style.transform = `scale(${(raysScaleQ / 1000).toFixed(3)}) rotate(${(raysAngleQ / 10).toFixed(1)}deg)`;
      }

      const journeyStep = Math.round(vis.sunJourney * 30);
      const blueStep = Math.round(vis.bluePulseMix * 20);
      if (journeyStep !== this.lastJourneyStep || blueStep !== this.lastBlueStep) {
        this.lastJourneyStep = journeyStep;
        this.lastBlueStep = blueStep;
        this.applySunsetColorPalette(journeyStep / 30, blueStep / 20);
      }

      const rimQ = vis.rimGlowAlpha > 0.005 ? Math.round(vis.rimGlowAlpha * 200) : 0;
      if (rimQ !== this.lastRimGlowQ) {
        this.lastRimGlowQ = rimQ;
        this.sunsetRimGlowEl.style.opacity = rimQ > 0 ? (rimQ / 200).toFixed(3) : '0';
      }

      const vignetteQ = Math.round(vis.vignetteOpacity * 250);
      if (vignetteQ !== this.lastVignetteQ) {
        this.lastVignetteQ = vignetteQ;
        this.sunsetVignetteEl.style.opacity = (vignetteQ / 250).toFixed(3);
        this.sunsetVignetteEl.classList.toggle('sg-hidden', vignetteQ === 0);
      }

      const ariaPctNum = Math.round((1 - this.displayedSunProgress) * 100);
      if (ariaPctNum !== this.lastProgressAriaNum) {
        this.lastProgressAriaNum = ariaPctNum;
        setAttr(this.sunsetTrackWrapEl, 'aria-valuenow', String(ariaPctNum));
      }

      const heatTier = getSunsetHeatTier(displayedTimeSec, safeMaxTime, isActive);
      if (heatTier !== this.lastHeatTier) {
        this.lastHeatTier = heatTier;
        this.sunsetTrackWrapEl.dataset.heat = heatTier;
      }

      const urgency = getClockUrgency(displayedTimeSec, isActive);
      if (urgency !== this.lastClockUrgency) {
        this.lastClockUrgency = urgency;
        this.sunsetTrackWrapEl.dataset.urgency = urgency;
        this.sunsetVignetteEl.dataset.urgency = urgency;
      }
    } else {
      if (this.isScrubbingClock) {
        this.endSunScrub(this.activeScrubPointerId ?? undefined);
      }
      this.displayedSunProgress = -1;
      this.displayedActiveBlend = 0;
      this.sunPulsePhaseRad = 0;
      if (this.lastWarmthQ !== 0) {
        this.lastWarmthQ = 0;
        this.sunsetWarmthEl.style.opacity = '0';
      }
      if (this.lastHaloOpQ !== 0) {
        this.lastHaloOpQ = 0;
        this.sunHaloEl.style.opacity = '0';
      }
      if (this.lastRaysOpQ !== 0) {
        this.lastRaysOpQ = 0;
        this.sunRaysEl.style.opacity = '0';
      }
      if (this.lastRimGlowQ !== 0) {
        this.lastRimGlowQ = 0;
        this.sunsetRimGlowEl.style.opacity = '0';
      }
      if (this.lastVignetteQ !== 0) {
        this.lastVignetteQ = 0;
        this.sunsetVignetteEl.style.opacity = '0';
        this.sunsetVignetteEl.classList.add('sg-hidden');
      }
      if (this.lastClockUrgency !== 'normal') {
        this.lastClockUrgency = 'normal';
        this.sunsetTrackWrapEl.dataset.urgency = 'normal';
        this.sunsetVignetteEl.dataset.urgency = 'normal';
      }
      if (this.lastHeatTier !== 'cool') {
        this.lastHeatTier = 'cool';
        this.sunsetTrackWrapEl.dataset.heat = 'cool';
      }
    }
  }

  dispose(): void {
    if (this.activeScoreBumpAnim) {
      this.activeScoreBumpAnim.cancel?.();
      this.activeScoreBumpAnim = null;
    }
    this.setClockScrubEnabled(false);
    this.muteBtn.removeEventListener('click', this.onMuteClick);
    this.pauseBtn.removeEventListener('click', this.onPauseClick);
  }

  private applySunScrubClientX(clientX: number): void {
    const lane = this.sunLaneEl as unknown as {
      getBoundingClientRect?: () => { left: number; width: number };
    };
    const wrap = this.sunsetTrackWrapEl as unknown as {
      getBoundingClientRect?: () => { left: number; width: number };
    };
    const laneRect = typeof lane.getBoundingClientRect === 'function' ? lane.getBoundingClientRect() : null;
    const wrapRect = typeof wrap.getBoundingClientRect === 'function' ? wrap.getBoundingClientRect() : null;
    const rect = laneRect && laneRect.width > 0 ? laneRect : wrapRect;
    if (!rect || !Number.isFinite(rect.width) || rect.width <= 0) return;

    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
    this.displayedSunProgress = ratio;
    this.snapSunProgressOnce = true;
    this.callbacks.onScrubClockRatio?.(ratio);
  }

  private endSunScrub(pointerId?: number): void {
    this.isScrubbingClock = false;
    this.activeScrubPointerId = null;
    this.sunsetTrackWrapEl.classList.remove('sg-sunset-scrubbing');
    const capEl = this.sunsetTrackWrapEl as unknown as {
      releasePointerCapture?: (id: number) => void;
    };
    if (typeof capEl.releasePointerCapture === 'function' && pointerId !== undefined) {
      try {
        capEl.releasePointerCapture(pointerId);
      } catch {
        // Ignore if capture was already released
      }
    }
  }

  private applySunsetColorPalette(journey01: number, blueMix01: number): void {
    const palette = evaluateSunsetColorPalette(journey01, blueMix01);
    this.sunRaysEl.style.color = palette.raysTint;
    this.sunHaloEl.style.background = palette.haloBackground;

    this.sunOuterRaysEl?.setAttribute?.('fill', palette.outerRays);
    this.sunOuterRaysEl?.setAttribute?.('stroke', palette.stroke);
    this.sunInnerRaysEl?.setAttribute?.('fill', palette.innerRays);
    this.sunInnerRaysEl?.setAttribute?.('stroke', palette.stroke);
    this.sunFaceEl?.setAttribute?.('fill', palette.face);
    this.sunFaceEl?.setAttribute?.('stroke', palette.stroke);
    for (let i = 0; i < this.sunCheekEls.length; i++) {
      this.sunCheekEls[i]!.setAttribute?.('fill', palette.cheek);
    }
    for (let i = 0; i < this.sunDetailEls.length; i++) {
      this.sunDetailEls[i]!.setAttribute?.('stroke', palette.stroke);
    }
  }
}
