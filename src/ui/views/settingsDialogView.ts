import type { TiltControlStatus } from '../../core/input';
import { formatTiltStatusText, type DeviceInputCapabilities } from '../controlsCopy';
import {
  createBtn,
  createEl,
  isDocumentFullscreen,
  isFullscreenSupported,
  removeAttr,
  setAttr,
  setInputIgnore,
  toggleDocumentFullscreen,
} from '../domUtils';

export interface SettingsDialogCallbacks {
  readonly onSetTiltEnabled: (enabled: boolean) => void;
  readonly onToggleMute?: () => void;
  readonly onUiSound?: (kind: 'click' | 'locked') => void;
  readonly onShowToast: (message: string) => void;
  readonly onHideToast: () => void;
}

export class SettingsDialogView {
  readonly backdropEl: HTMLDivElement;

  private readonly ownerDoc: Document;
  private readonly bgOverlayEl: HTMLElement;
  private readonly triggerBtn: HTMLButtonElement;
  private readonly callbacks: SettingsDialogCallbacks;
  private readonly fullscreenSupported: boolean;
  private readonly closeBtn: HTMLButtonElement;
  private readonly soundRowEl: HTMLDivElement;
  private readonly soundToggleBtn: HTMLButtonElement;
  private readonly steerRowEl: HTMLDivElement;
  private readonly steerSegmentEl: HTMLDivElement;
  private readonly dragModeBtn: HTMLButtonElement;
  private readonly tiltModeBtn: HTMLButtonElement;
  private readonly tiltStatusEl: HTMLDivElement;
  private readonly fullscreenRowEl: HTMLDivElement;
  private readonly fullscreenBtn: HTMLButtonElement;

  private open = false;
  private returnFocusEl: { focus?: () => void } | null = null;
  private steerToggleVisibilityLocked = false;
  private steerToggleHidden = false;
  private tiltFeedbackPending = false;
  private lastTiltEnabled = false;
  private lastTiltStatus: TiltControlStatus | '' = '';

  private readonly onCloseClick = (): void => {
    this.closeBtn.blur?.();
    this.callbacks.onUiSound?.('click');
    this.setOpen(false);
  };

  private readonly onSoundToggleClick = (): void => {
    this.soundToggleBtn.blur?.();
    this.callbacks.onToggleMute?.();
  };

  private readonly onBackdropClick = (ev?: { target?: unknown }): void => {
    if (!ev || ev.target === this.backdropEl) {
      if (this.open) {
        this.callbacks.onUiSound?.('click');
      }
      this.setOpen(false);
    }
  };

  private readonly onDragModeClick = (): void => {
    this.tiltFeedbackPending = false;
    this.callbacks.onHideToast();
    this.callbacks.onUiSound?.('click');
    this.callbacks.onSetTiltEnabled(false);
    this.dragModeBtn.blur?.();
  };

  private readonly onTiltModeClick = (): void => {
    this.tiltFeedbackPending = true;
    this.callbacks.onUiSound?.('click');
    this.callbacks.onSetTiltEnabled(true);
    this.tiltModeBtn.blur?.();
  };

  private readonly onFullscreenClick = (): void => {
    this.fullscreenBtn.blur?.();
    this.callbacks.onUiSound?.('click');
    if (!this.fullscreenSupported) return;
    toggleDocumentFullscreen(this.ownerDoc);
  };

  private readonly onFullscreenChange = (): void => {
    this.syncFullscreenButtonState();
  };

  constructor(
    doc: Document,
    capabilities: DeviceInputCapabilities,
    bgOverlayEl: HTMLElement,
    triggerBtn: HTMLButtonElement,
    callbacks: SettingsDialogCallbacks,
  ) {
    this.ownerDoc = doc;
    this.bgOverlayEl = bgOverlayEl;
    this.triggerBtn = triggerBtn;
    this.callbacks = callbacks;
    this.fullscreenSupported = isFullscreenSupported(doc);

    this.backdropEl = createEl(doc, 'div', 'sg-settings-backdrop sg-hidden');
    setInputIgnore(this.backdropEl);
    this.backdropEl.addEventListener('click', this.onBackdropClick as EventListener);

    const modal = createEl(doc, 'div', 'sg-settings-modal');
    setAttr(modal, 'role', 'dialog');
    setAttr(modal, 'aria-modal', 'true');
    setAttr(modal, 'aria-label', 'Settings');

    const header = createEl(doc, 'div', 'sg-settings-header');
    this.closeBtn = createBtn(doc, 'sg-settings-close', '×', this.onCloseClick);
    setAttr(this.closeBtn, 'aria-label', 'Close settings');
    header.append(createEl(doc, 'h2', 'sg-settings-title', 'Settings'), this.closeBtn);

    this.soundRowEl = createEl(doc, 'div', 'sg-settings-row sg-settings-sound-row');
    this.soundToggleBtn = createBtn(
      doc,
      'sg-help-fs-btn sg-btn-sound-toggle',
      'On',
      this.onSoundToggleClick,
    );
    this.soundToggleBtn.dataset.muted = 'false';
    this.soundToggleBtn.dataset.active = 'true';
    setAttr(this.soundToggleBtn, 'aria-pressed', 'true');
    setAttr(this.soundToggleBtn, 'aria-label', 'Toggle sound');
    this.soundRowEl.append(
      createEl(doc, 'span', 'sg-settings-label', 'Sound'),
      this.soundToggleBtn,
    );

    this.steerRowEl = createEl(doc, 'div', 'sg-settings-row');
    this.steerSegmentEl = createEl(doc, 'div', 'sg-steer-segment');

    this.dragModeBtn = createBtn(doc, 'sg-steer-btn sg-btn-steer-drag', 'Standard', this.onDragModeClick);
    this.dragModeBtn.dataset.active = 'true';
    setAttr(this.dragModeBtn, 'aria-pressed', 'true');

    this.tiltModeBtn = createBtn(doc, 'sg-steer-btn sg-btn-steer-tilt', 'Tilt', this.onTiltModeClick);
    this.tiltModeBtn.dataset.active = 'false';
    setAttr(this.tiltModeBtn, 'aria-pressed', 'false');

    this.steerSegmentEl.append(this.dragModeBtn, this.tiltModeBtn);
    this.tiltStatusEl = createEl(doc, 'div', 'sg-settings-tilt-status sg-hidden');
    this.tiltStatusEl.dataset.tone = '';
    setAttr(this.tiltStatusEl, 'aria-live', 'polite');

    if (capabilities.definitivelyNoTilt) {
      this.steerToggleHidden = true;
      this.steerSegmentEl.classList.add('sg-hidden');
      this.steerRowEl.classList.add('sg-hidden');
    }
    this.steerRowEl.append(
      createEl(doc, 'span', 'sg-settings-label', 'Steering Mode'),
      this.steerSegmentEl,
      this.tiltStatusEl,
    );

    this.fullscreenRowEl = createEl(doc, 'div', 'sg-settings-row');
    this.fullscreenBtn = createBtn(doc, 'sg-help-fs-btn sg-btn-fullscreen', 'Fullscreen', this.onFullscreenClick);
    this.fullscreenBtn.dataset.active = 'false';
    setAttr(this.fullscreenBtn, 'aria-pressed', 'false');
    if (!this.fullscreenSupported) {
      this.fullscreenBtn.classList.add('sg-hidden');
      this.fullscreenRowEl.classList.add('sg-hidden');
    } else if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('fullscreenchange', this.onFullscreenChange);
      this.syncFullscreenButtonState();
    }
    this.fullscreenRowEl.append(createEl(doc, 'span', 'sg-settings-label', 'Display'), this.fullscreenBtn);

    modal.append(header, this.soundRowEl, this.steerRowEl, this.fullscreenRowEl);
    this.backdropEl.appendChild(modal);
  }

  get isOpen(): boolean {
    return this.open;
  }

  get isSteerToggleHidden(): boolean {
    return this.steerToggleHidden;
  }

  setMuted(muted: boolean): void {
    const mutedStr = String(muted);
    const soundOnStr = String(!muted);
    this.soundToggleBtn.textContent = muted ? 'Muted' : 'On';
    this.soundToggleBtn.dataset.muted = mutedStr;
    this.soundToggleBtn.dataset.active = soundOnStr;
    setAttr(this.soundToggleBtn, 'aria-pressed', soundOnStr);
  }

  resetTransient(): void {
    this.tiltFeedbackPending = false;
  }

  setStatus(statusText: string, statusTone: '' | 'info' | 'warn'): void {
    const hasStatus = statusText.length > 0;
    this.tiltStatusEl.textContent = hasStatus ? statusText : '';
    this.tiltStatusEl.dataset.tone = hasStatus ? statusTone : '';
    this.tiltStatusEl.classList.toggle('sg-hidden', !hasStatus);
  }

  syncSteering(
    tiltEnabled: boolean,
    tiltStatus: TiltControlStatus,
    overlayChanged: boolean,
  ): boolean | null {
    const lockingInitialToggle = !this.steerToggleVisibilityLocked;
    if (lockingInitialToggle) {
      this.steerToggleVisibilityLocked = true;
      if (!this.steerToggleHidden && tiltStatus === 'unsupported') {
        this.steerToggleHidden = true;
        this.steerSegmentEl.classList.add('sg-hidden');
        this.steerRowEl.classList.add('sg-hidden');
      }
    }

    let nextTiltSelected: boolean | null = null;
    if (
      lockingInitialToggle ||
      tiltEnabled !== this.lastTiltEnabled ||
      tiltStatus !== this.lastTiltStatus ||
      overlayChanged
    ) {
      this.lastTiltEnabled = tiltEnabled;
      this.lastTiltStatus = tiltStatus;
      const tiltActiveOrWaiting =
        tiltEnabled && (tiltStatus === 'active' || tiltStatus === 'waiting');
      const tiltSelected = tiltActiveOrWaiting || tiltStatus === 'requesting';
      const tiltUnavailable = tiltStatus === 'unsupported' || tiltStatus === 'insecure';

      const dragSelectedStr = String(!tiltSelected);
      const tiltSelectedStr = String(tiltSelected);
      this.dragModeBtn.dataset.active = dragSelectedStr;
      setAttr(this.dragModeBtn, 'aria-pressed', dragSelectedStr);
      this.tiltModeBtn.dataset.active = tiltSelectedStr;
      setAttr(this.tiltModeBtn, 'aria-pressed', tiltSelectedStr);
      this.tiltModeBtn.dataset.disabled = String(tiltUnavailable);
      setAttr(this.tiltModeBtn, 'aria-disabled', String(tiltUnavailable));
      nextTiltSelected = tiltSelected;
    }

    if (this.tiltFeedbackPending) {
      if (tiltStatus === 'active') {
        this.tiltFeedbackPending = false;
      } else if (
        tiltStatus === 'denied' ||
        tiltStatus === 'insecure' ||
        tiltStatus === 'no-sensor' ||
        tiltStatus === 'unsupported'
      ) {
        this.tiltFeedbackPending = false;
        const msg = formatTiltStatusText(tiltEnabled, tiltStatus);
        if (msg.length > 0) this.callbacks.onShowToast(msg);
      }
    }

    return nextTiltSelected;
  }

  setOpen(open: boolean, restoreFocus = true): void {
    if (this.open === open) return;
    this.open = open;
    this.backdropEl.classList.toggle('sg-hidden', !open);
    setAttr(this.triggerBtn, 'aria-expanded', String(open));
    const bgOverlay = this.bgOverlayEl as HTMLElement & { inert?: boolean };
    if (open) {
      const doc = this.ownerDoc as {
        activeElement?: { focus?: () => void } | null;
        body?: unknown;
        documentElement?: unknown;
      };
      const active = doc.activeElement;
      this.returnFocusEl =
        active &&
        active !== doc.body &&
        active !== doc.documentElement &&
        typeof active.focus === 'function'
          ? active
          : this.triggerBtn;
      setAttr(this.bgOverlayEl, 'aria-hidden', 'true');
      bgOverlay.inert = true;
      this.closeBtn.focus?.();
    } else {
      removeAttr(this.bgOverlayEl, 'aria-hidden');
      bgOverlay.inert = false;
      const returnEl = this.returnFocusEl ?? this.triggerBtn;
      this.returnFocusEl = null;
      if (restoreFocus) {
        returnEl.focus?.();
      }
    }
  }

  trapFocus(ev: { shiftKey?: boolean; preventDefault?: () => void }): void {
    const focusables: HTMLButtonElement[] = [this.closeBtn, this.soundToggleBtn];
    if (!this.steerRowEl.classList.contains('sg-hidden')) {
      focusables.push(this.dragModeBtn, this.tiltModeBtn);
    }
    if (!this.fullscreenRowEl.classList.contains('sg-hidden')) {
      focusables.push(this.fullscreenBtn);
    }
    const active = (this.ownerDoc as { activeElement?: unknown }).activeElement;
    const idx = focusables.indexOf(active as HTMLButtonElement);
    if (ev.shiftKey) {
      if (idx <= 0) {
        ev.preventDefault?.();
        focusables[focusables.length - 1]!.focus?.();
      }
    } else if (idx === -1 || idx === focusables.length - 1) {
      ev.preventDefault?.();
      focusables[0]!.focus?.();
    }
  }

  dispose(): void {
    this.setOpen(false, false);
    this.returnFocusEl = null;
    this.soundToggleBtn.removeEventListener('click', this.onSoundToggleClick);
    this.dragModeBtn.removeEventListener('click', this.onDragModeClick);
    this.tiltModeBtn.removeEventListener('click', this.onTiltModeClick);
    this.closeBtn.removeEventListener('click', this.onCloseClick);
    this.backdropEl.removeEventListener('click', this.onBackdropClick as EventListener);
    this.fullscreenBtn.removeEventListener('click', this.onFullscreenClick);
    if (this.fullscreenSupported && typeof this.ownerDoc.removeEventListener === 'function') {
      this.ownerDoc.removeEventListener('fullscreenchange', this.onFullscreenChange);
    }
  }

  private syncFullscreenButtonState(): void {
    const isFs = isDocumentFullscreen(this.ownerDoc);
    this.fullscreenBtn.dataset.active = String(isFs);
    setAttr(this.fullscreenBtn, 'aria-pressed', String(isFs));
  }
}
