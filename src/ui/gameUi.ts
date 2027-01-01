import './styles/tokens.css';
import './styles/hud.css';
import './styles/cover-menu.css';
import './styles/overlays.css';

import type { EventBus, Unsubscribe } from '../core/eventBus';
import { isEditableKeyboardTarget } from '../core/input';
import { nonNegativeFiniteOr, positiveFiniteOr } from '../core/math';
import type { ReadonlySimState, SimEventMap } from '../sim/contracts';
import {
  detectDeviceInputCapabilities,
  type DeviceInputCapabilities,
} from './controlsCopy';
import { clearTimer, isFullscreenSupported, nowMs, setAttr, setInputIgnore } from './domUtils';
import { SVG_SPRITE_SHEET_HTML } from './svgSpriteSheet';
import type {
  GameUICallbacks,
  GameUIMenuShellData,
  GameUIUpdateData,
  OverlayMode,
} from './types';
import { BagFullCalloutView } from './views/bagFullCalloutView';
import { BookmarkCardView } from './views/bookmarkCardView';
import { BottomMessageViews } from './views/bottomMessageViews';
import { DeliveryPopupPool } from './views/deliveryPopupPool';
import { FpsBadgeView } from './views/fpsBadgeView';
import { SettingsDialogView } from './views/settingsDialogView';
import { StorybookOverlayView } from './views/storybookOverlayView';
import { TelemetryPanelView } from './views/telemetryPanelView';
import { TopBarView } from './views/topBarView';
import { WipeoutBannerView } from './views/wipeoutBannerView';

export { isFullscreenSupported };

/**
 * Warm Parchment & Carved-Wood Storybook Folk-Tale HTML/CSS HUD orchestrator.
 * Composes 8 focused view modules, mounts the shared SVG sprite sheet once,
 * and enforces zero per-frame DOM allocations and zero renderer imports.
 */
export class GameUI {
  private readonly mountEl: HTMLElement;
  private readonly ownerDoc: Document;
  private readonly callbacks: GameUICallbacks;
  private readonly rootEl: HTMLDivElement;
  private readonly overlayEl: HTMLDivElement;
  private readonly toastEl: HTMLDivElement;
  private readonly unsubscribers: Unsubscribe[] = [];

  private readonly topBarView: TopBarView;
  private readonly deliveryPopups: DeliveryPopupPool;
  private readonly bagFullCallout: BagFullCalloutView;
  private readonly wipeoutBanner: WipeoutBannerView;
  private readonly bottomMessages: BottomMessageViews;
  private readonly fpsBadge: FpsBadgeView;
  private readonly telemetryPanel: TelemetryPanelView;
  private readonly storybookView: StorybookOverlayView;
  private readonly bookmarkView: BookmarkCardView;
  private readonly settingsView: SettingsDialogView;

  private resizeObserver: ResizeObserver | null = null;
  private toastTimerSec = 0;
  private toastAutoHideTimerId: ReturnType<typeof setTimeout> | null = null;
  private toastShownAtMs = 0;
  private lastWorldGeneration = -1;
  private lastOverlayMode: OverlayMode | '' = '';
  private lastRebaseCount = 0;
  private lastOriginOffsetX = 0;
  private lastOriginOffsetY = 0;
  private lastOriginOffsetZ = 0;
  private lastMuted: boolean | null = null;
  private hasDeliveredGift = false;
  private lastDeliveredTotal = 0;
  private disposed = false;

  private readonly onWindowResize = (): void => {
    this.refreshViewportSize();
  };

  private readonly onDocKeyDown = (ev?: {
    key?: string;
    code?: string;
    repeat?: boolean;
    shiftKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    target?: unknown;
    preventDefault?: () => void;
    stopPropagation?: () => void;
  }): void => {
    if (!ev || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (this.settingsView.isOpen && (ev.key === 'Tab' || ev.code === 'Tab')) {
      this.settingsView.trapFocus(ev);
      return;
    }
    if (ev.repeat || isEditableKeyboardTarget(ev.target)) return;
    const key = ev.key;
    const code = ev.code;
    if (key === 'Escape') {
      if (this.settingsView.isOpen) {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        this.settingsView.setOpen(false);
        return;
      }
      if (this.storybookView.isHelpOpen) {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        this.storybookView.setHelpOpen(false);
        return;
      }
      if (this.lastOverlayMode === 'start' && typeof this.callbacks.onCloseBook === 'function') {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        this.storybookView.triggerCloseBook();
        return;
      }
    }
    if (
      this.lastOverlayMode === 'cover' &&
      (key === 'Enter' || key === ' ' || code === 'Enter' || code === 'Space')
    ) {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      this.storybookView.triggerOpenBook('keyboard');
    }
  };

  constructor(
    mountEl: HTMLElement,
    eventBus: EventBus<SimEventMap>,
    callbacks: GameUICallbacks,
    capabilities: DeviceInputCapabilities = detectDeviceInputCapabilities(),
  ) {
    this.mountEl = mountEl;
    this.callbacks = callbacks;
    const doc = mountEl.ownerDocument;
    this.ownerDoc = doc;

    const prefersReducedMotion =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
        : false;

    this.rootEl = doc.createElement('div');
    this.rootEl.className = 'sg-root';

    const spriteHost = doc.createElement('div');
    spriteHost.innerHTML = SVG_SPRITE_SHEET_HTML;
    this.rootEl.appendChild(spriteHost);

    this.topBarView = new TopBarView(doc, prefersReducedMotion, {
      onTogglePause: callbacks.onTogglePause,
      onToggleMute: callbacks.onToggleMute,
      onScrubClockRatio: callbacks.onScrubClockRatio,
    });
    this.deliveryPopups = new DeliveryPopupPool(doc, prefersReducedMotion);
    this.bagFullCallout = new BagFullCalloutView(doc, prefersReducedMotion);
    this.wipeoutBanner = new WipeoutBannerView(doc);
    this.bottomMessages = new BottomMessageViews(doc, capabilities, prefersReducedMotion);
    this.fpsBadge = new FpsBadgeView(doc);
    this.telemetryPanel = new TelemetryPanelView(doc);

    this.toastEl = doc.createElement('div');
    this.toastEl.className = 'sg-toast-pill sg-hidden';
    this.toastEl.dataset.overlay = 'true';
    setAttr(this.toastEl, 'role', 'status');
    setAttr(this.toastEl, 'aria-live', 'polite');

    this.overlayEl = doc.createElement('div');
    this.overlayEl.className = 'sg-overlay';
    this.overlayEl.dataset.mode = 'cover';
    setInputIgnore(this.overlayEl);

    this.bookmarkView = new BookmarkCardView(doc, prefersReducedMotion, {
      onResume: callbacks.onResume,
      onRestart: callbacks.onRestart,
      onReturnToMenu: callbacks.onReturnToMenu,
      onCloseSubpages: () => this.closeSubpages(),
    });

    this.storybookView = new StorybookOverlayView(
      doc,
      this.overlayEl,
      capabilities,
      prefersReducedMotion,
      {
        onOpenBook: callbacks.onOpenBook,
        onCloseBook: callbacks.onCloseBook,
        onSelectChapter: callbacks.onSelectChapter,
        onStart: callbacks.onStart,
        onStartEndless: callbacks.onStartEndless,
        onResume: callbacks.onResume,
        onContinueSavedRun: callbacks.onContinueSavedRun,
        onSelectSkier: callbacks.onSelectSkier,
        onToggleDevMode: callbacks.onToggleDevMode,
        onToggleSettings: () => this.settingsView.setOpen(!this.settingsView.isOpen),
        onCloseSettings: () => this.settingsView.setOpen(false),
        onCloseSubpages: () => this.closeSubpages(),
        onHideGameover: () => this.bookmarkView.setGameoverVisible(false),
        onShowToast: (msg) => this.showToastWarning(msg),
        getOverlayMode: () => this.lastOverlayMode,
      },
    );

    this.settingsView = new SettingsDialogView(
      doc,
      capabilities,
      this.overlayEl,
      this.storybookView.settingsBtn,
      {
        onSetTiltEnabled: callbacks.onSetTiltEnabled,
        onToggleMute: callbacks.onToggleMute,
        onShowToast: (msg) => this.showToastWarning(msg),
        onHideToast: () => this.hideToast(),
      },
    );

    this.overlayEl.append(
      this.storybookView.bookStageEl,
      this.storybookView.coverStageEl,
      this.bookmarkView.gameoverWrapEl,
    );

    this.rootEl.append(
      this.topBarView.sunsetVignetteEl,
      this.deliveryPopups.el,
      this.bagFullCallout.el,
      this.topBarView.topBarEl,
      this.wipeoutBanner.el,
      this.bottomMessages.transitionVeilEl,
      this.bottomMessages.bottomStackEl,
      this.fpsBadge.el,
      this.telemetryPanel.el,
      this.bookmarkView.pauseScrimEl,
      this.overlayEl,
      this.bookmarkView.bookmarkWrapEl,
      this.storybookView.bookExitVeilEl,
      this.settingsView.backdropEl,
      this.toastEl,
    );
    this.mountEl.appendChild(this.rootEl);

    this.refreshViewportSize();
    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('keydown', this.onDocKeyDown as EventListener);
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', this.onWindowResize);
    }
    const ResizeObserverCtor = (globalThis as { ResizeObserver?: typeof ResizeObserver })
      .ResizeObserver;
    if (
      typeof ResizeObserverCtor === 'function' &&
      (this.mountEl as { nodeType?: unknown }).nodeType === 1
    ) {
      this.resizeObserver = new ResizeObserverCtor((entries) => {
        const rect = entries[0]?.contentRect;
        if (rect && rect.width > 0 && rect.height > 0) {
          this.setViewportSize(rect.width, rect.height);
        } else {
          this.refreshViewportSize();
        }
      });
      this.resizeObserver.observe(this.mountEl);
    }

    const helpSync = this.storybookView.syncControlsHelp(
      false,
      false,
      'inactive',
      this.settingsView.isSteerToggleHidden,
    );
    if (helpSync) this.settingsView.setStatus(helpSync.statusText, helpSync.statusTone);

    this.unsubscribers.push(
      eventBus.on('PRESENT_DELIVERED', (ev) => {
        this.hasDeliveredGift = true;
        this.deliveryPopups.spawn(ev);
        this.bagFullCallout.clearOnDelivery();
      }),
      eventBus.on('PRESENT_PICKED_UP', (ev) => {
        if (ev.maxCapacity > 0 && ev.carriedCount >= ev.maxCapacity) {
          this.bagFullCallout.triggerFilled();
        } else if (!this.hasDeliveredGift && this.lastDeliveredTotal <= 0) {
          this.bagFullCallout.triggerDeliveryHint();
        }
      }),
      eventBus.on('PRESENT_PICKUP_BLOCKED', (ev) => {
        if (ev.maxCapacity > 0 && ev.carriedCount >= ev.maxCapacity) {
          this.bagFullCallout.triggerBlocked();
        }
      }),
      eventBus.on('WORLD_REBASED', (ev) => {
        if (ev.rebaseCount > this.lastRebaseCount) {
          const dx = ev.totalOffsetX - this.lastOriginOffsetX;
          const dy = ev.totalOffsetY - this.lastOriginOffsetY;
          const dz = ev.totalOffsetZ - this.lastOriginOffsetZ;
          this.lastRebaseCount = ev.rebaseCount;
          this.lastOriginOffsetX = ev.totalOffsetX;
          this.lastOriginOffsetY = ev.totalOffsetY;
          this.lastOriginOffsetZ = ev.totalOffsetZ;
          this.deliveryPopups.shiftAnchors(dx, dy, dz);
        }
      }),
    );
  }

  dismissSubpageIfOpen(): boolean {
    if (this.settingsView.isOpen) {
      this.settingsView.setOpen(false);
      return true;
    }
    if (this.storybookView.isHelpOpen) {
      this.storybookView.setHelpOpen(false);
      return true;
    }
    return false;
  }

  resetRunState(simState?: ReadonlySimState): void {
    this.storybookView.resetBannerTaps();
    this.storybookView.resetActionSwap();
    this.resetTransientRunVisuals(
      simState ? simState.worldGeneration : -1,
      simState ? simState.score : 0,
      simState?.rebase,
    );
    this.hideToast();
    this.settingsView.resetTransient();
  }

  updateMenuShell(data: GameUIMenuShellData): void {
    if (this.disposed) return;

    const muted = Boolean(data.muted);
    if (muted !== this.lastMuted) {
      this.lastMuted = muted;
      this.topBarView.setMuted(muted);
      this.settingsView.setMuted(muted);
    }

    const prevMode = this.lastOverlayMode;
    const overlayChanged = data.overlayMode !== prevMode;
    const nextTiltSelected = this.settingsView.syncSteering(
      data.tiltEnabled,
      data.tiltStatus,
      overlayChanged,
    );
    if (nextTiltSelected !== null) {
      const helpSync = this.storybookView.syncControlsHelp(
        nextTiltSelected,
        data.tiltEnabled,
        data.tiltStatus,
        this.settingsView.isSteerToggleHidden,
      );
      if (helpSync) this.settingsView.setStatus(helpSync.statusText, helpSync.statusTone);
    }

    this.storybookView.syncSelections(data);
    this.storybookView.setLoadingAction(data.loadingAction);

    if (overlayChanged) {
      this.lastOverlayMode = data.overlayMode;
      this.overlayEl.classList.remove('sg-hidden');
      this.topBarView.setOverlayState(true, false);
      this.toastEl.dataset.overlay = 'true';
      this.closeSubpages();
      this.bookmarkView.setGameoverVisible(false);
      this.bookmarkView.hidePauseBookmarkImmediate();
      this.overlayEl.dataset.mode = data.overlayMode;
      this.storybookView.syncOverlayTransition(prevMode, data.overlayMode);
    }
  }

  update(data: GameUIUpdateData, frameDtSec: number): void {
    if (this.disposed) return;

    // Once the FixedLoop drives update(), let frameDtSec own toast dismissal deterministically.
    this.toastAutoHideTimerId = clearTimer(this.toastAutoHideTimerId);

    const { simState, overlayMode, tiltEnabled, tiltStatus, projectWorldToScreen } = data;
    const dt = nonNegativeFiniteOr(frameDtSec, 0);

    if (this.lastWorldGeneration < 0) {
      this.lastWorldGeneration = simState.worldGeneration;
    } else if (simState.worldGeneration !== this.lastWorldGeneration) {
      this.resetTransientRunVisuals(
        simState.worldGeneration,
        simState.score,
        simState.rebase,
        Boolean(simState.campaign.transition.active),
      );
    }

    if (simState.rebase.rebaseCount < this.lastRebaseCount) {
      this.lastRebaseCount = simState.rebase.rebaseCount;
      this.lastOriginOffsetX = simState.rebase.offsetX;
      this.lastOriginOffsetY = simState.rebase.offsetY;
      this.lastOriginOffsetZ = simState.rebase.offsetZ;
    }

    const inGoalStage = Boolean(simState.campaign.active && simState.campaign.inGoalStage);
    this.topBarView.update(simState, overlayMode, inGoalStage, dt);

    const muted = Boolean(data.muted);
    if (muted !== this.lastMuted) {
      this.lastMuted = muted;
      this.topBarView.setMuted(muted);
      this.settingsView.setMuted(muted);
    }

    const overlayChanged = overlayMode !== this.lastOverlayMode;
    const nextTiltSelected = this.settingsView.syncSteering(tiltEnabled, tiltStatus, overlayChanged);
    if (nextTiltSelected !== null) {
      const helpSync = this.storybookView.syncControlsHelp(
        nextTiltSelected,
        tiltEnabled,
        tiltStatus,
        this.settingsView.isSteerToggleHidden,
      );
      if (helpSync) this.settingsView.setStatus(helpSync.statusText, helpSync.statusTone);
    }

    this.wipeoutBanner.update(simState, overlayMode);
    this.bottomMessages.update(data, dt);

    const isActivelyPlaying = overlayMode === 'playing' && !simState.paused;
    const isPlayingOrPaused = overlayMode === 'playing' || overlayMode === 'paused';
    this.deliveryPopups.update(isPlayingOrPaused, isActivelyPlaying ? dt : 0, projectWorldToScreen);
    this.lastDeliveredTotal = simState.deliveredTotal;
    if (simState.deliveredTotal > 0) {
      this.bagFullCallout.clearDeliveryHint();
    }
    this.bagFullCallout.update(
      simState,
      isPlayingOrPaused,
      isActivelyPlaying ? dt : 0,
      projectWorldToScreen,
    );

    if (this.toastTimerSec > 0) {
      if (dt > 0) {
        this.toastTimerSec = Math.max(0, this.toastTimerSec - dt);
      } else if (nowMs() - this.toastShownAtMs >= 2800) {
        this.toastTimerSec = 0;
      }
      if (this.toastTimerSec === 0) {
        this.toastEl.classList.add('sg-hidden');
      }
    }

    this.storybookView.setLoadingAction(data.loadingAction ?? null);
    this.fpsBadge.update(Boolean(data.fpsDisplayVisible), data.displayFps ?? data.profiler.fps);
    this.telemetryPanel.update(data);
    this.updateOverlay(data);
  }

  setClockScrubEnabled(enabled: boolean): void {
    if (this.disposed) return;
    this.topBarView.setClockScrubEnabled(enabled);
  }

  setHasDeliveredGift(delivered: boolean): void {
    if (this.disposed) return;
    this.hasDeliveredGift = Boolean(delivered);
    if (this.hasDeliveredGift) {
      this.bagFullCallout.clearDeliveryHint();
    }
  }

  showToast(message: string): void {
    if (this.disposed || message.length === 0) return;
    this.showToastWarning(message);
  }

  setViewportSize(widthPx: number, heightPx: number): void {
    this.deliveryPopups.setViewportSize(widthPx, heightPx);
    this.bagFullCallout.setViewportSize(widthPx, heightPx);
  }

  dispose(): void {
    if (this.disposed) return;
    this.settingsView.dispose();
    this.disposed = true;
    this.toastAutoHideTimerId = clearTimer(this.toastAutoHideTimerId);

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('resize', this.onWindowResize);
    }
    if (typeof this.ownerDoc.removeEventListener === 'function') {
      this.ownerDoc.removeEventListener('keydown', this.onDocKeyDown as EventListener);
    }

    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers.length = 0;

    this.topBarView.dispose();
    this.storybookView.dispose();
    this.bookmarkView.dispose();

    if (this.rootEl.parentElement === this.mountEl) {
      this.mountEl.removeChild(this.rootEl);
    }
  }

  private resetTransientRunVisuals(
    worldGeneration: number,
    initialScore: number,
    rebase?: ReadonlySimState['rebase'],
    preserveTransition = false,
  ): void {
    this.lastWorldGeneration = worldGeneration;
    this.topBarView.resetTransient(initialScore);
    this.wipeoutBanner.reset();
    this.bottomMessages.reset(preserveTransition);
    this.deliveryPopups.reset();
    this.bagFullCallout.reset();
    this.lastDeliveredTotal = 0;
    this.lastRebaseCount = rebase ? rebase.rebaseCount : 0;
    this.lastOriginOffsetX = rebase ? rebase.offsetX : 0;
    this.lastOriginOffsetY = rebase ? rebase.offsetY : 0;
    this.lastOriginOffsetZ = rebase ? rebase.offsetZ : 0;
  }

  private updateOverlay(data: GameUIUpdateData): void {
    const { overlayMode, simState } = data;
    this.storybookView.syncSelections(data);

    const prevMode = this.lastOverlayMode;
    if (overlayMode !== prevMode) {
      this.lastOverlayMode = overlayMode;
      const showOverlay = overlayMode !== 'playing';
      this.overlayEl.classList.toggle('sg-hidden', !showOverlay);
      this.topBarView.setOverlayState(showOverlay, overlayMode === 'paused');
      this.toastEl.dataset.overlay = String(showOverlay);

      this.closeSubpages();
      this.bookmarkView.setGameoverVisible(overlayMode === 'gameover');
      this.storybookView.syncOverlayTransition(prevMode, overlayMode);

      if (overlayMode === 'playing') {
        if (prevMode === 'paused') {
          this.bookmarkView.exitPauseBookmarkToPlaying(() => this.lastOverlayMode);
        } else {
          this.bookmarkView.hidePauseBookmarkImmediate();
        }
      } else {
        this.overlayEl.dataset.mode = overlayMode;
        if (overlayMode === 'paused') {
          this.bookmarkView.showPauseBookmark();
        } else {
          this.bookmarkView.hidePauseBookmarkImmediate();
        }
      }
    }

    if (overlayMode === 'paused') {
      this.bookmarkView.updatePaused(simState);
    } else if (overlayMode === 'gameover') {
      this.bookmarkView.updateGameover(simState);
    }
  }

  private closeSubpages(): void {
    this.settingsView.setOpen(false, false);
    this.storybookView.closeHelpImmediate();
  }

  private refreshViewportSize(): void {
    const rawW = (this.mountEl as { clientWidth?: number }).clientWidth;
    const rawH = (this.mountEl as { clientHeight?: number }).clientHeight;
    const winW = typeof window !== 'undefined' ? window.innerWidth : 0;
    const winH = typeof window !== 'undefined' ? window.innerHeight : 0;
    this.deliveryPopups.setViewportSize(
      positiveFiniteOr(rawW, positiveFiniteOr(winW, 1280)),
      positiveFiniteOr(rawH, positiveFiniteOr(winH, 720)),
    );
    this.bagFullCallout.setViewportSize(
      positiveFiniteOr(rawW, positiveFiniteOr(winW, 1280)),
      positiveFiniteOr(rawH, positiveFiniteOr(winH, 720)),
    );
  }

  private showToastWarning(message: string): void {
    this.toastTimerSec = 2.8;
    this.toastShownAtMs = nowMs();
    this.toastEl.textContent = message;
    this.toastEl.classList.remove('sg-hidden');
    this.toastAutoHideTimerId = clearTimer(this.toastAutoHideTimerId);
    if (typeof setTimeout === 'function') {
      this.toastAutoHideTimerId = setTimeout(() => {
        this.toastAutoHideTimerId = null;
        if (!this.disposed && this.toastTimerSec > 0) {
          this.hideToast();
        }
      }, 2800);
    }
  }

  private hideToast(): void {
    this.toastAutoHideTimerId = clearTimer(this.toastAutoHideTimerId);
    this.toastTimerSec = 0;
    this.toastEl.classList.add('sg-hidden');
  }
}
