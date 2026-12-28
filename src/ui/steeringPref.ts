import type { InputEventTarget, TiltControlStatus } from '../core/input';
import type { DeviceInputCapabilities } from './controlsCopy';
import {
  getDefaultStorage,
  safeGetStorageItem,
  safeRemoveStorageItem,
  safeSetStorageItem,
  type StorageReader,
  type StorageRemover,
  type StorageWriter,
} from './storageUtils';
import type { BookOpenSource } from './types';

export const TILT_PREF_STORAGE_KEY = 'skigame:tiltSteering';

export type SavedSteeringPref = 'auto' | 'standard' | 'tilt';
export type ResolvedSteeringMode = 'standard' | 'tilt';

export interface AutoSteeringInput {
  readonly savedPref: SavedSteeringPref;
  readonly capabilities: DeviceInputCapabilities;
  readonly tiltStatus: TiltControlStatus;
  readonly openSource: BookOpenSource;
}

/**
 * Reads persisted steering preference (`'auto' | 'standard' | 'tilt'`),
 * staying backwards-compatible with legacy `'true'` / `'false'` entries.
 */
export function readSavedSteeringPref(
  storage: StorageReader | null = getDefaultStorage(),
): SavedSteeringPref {
  const raw = safeGetStorageItem(TILT_PREF_STORAGE_KEY, storage);
  if (!raw) return 'auto';
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === 'tilt') return 'tilt';
  if (normalized === 'false' || normalized === 'standard') return 'standard';
  return 'auto';
}

/**
 * Persists steering preference cleanly (removing the key for `'auto'` and ignoring storage errors).
 */
export function writeSavedSteeringPref(
  pref: SavedSteeringPref,
  storage: (StorageWriter & StorageRemover) | null = getDefaultStorage(),
): void {
  if (pref === 'tilt') {
    safeSetStorageItem(TILT_PREF_STORAGE_KEY, 'true', storage);
  } else if (pref === 'standard') {
    safeSetStorageItem(TILT_PREF_STORAGE_KEY, 'false', storage);
  } else {
    safeRemoveStorageItem(TILT_PREF_STORAGE_KEY, storage);
  }
}

/**
 * Chooses the best steering mode on open-book:
 * - Respects explicit saved `'standard'` / `'tilt'` choices from Settings.
 * - Under `'auto'`, defaults ambiguous/hybrid/keyboard/non-touch devices to `'standard'`
 *   and selects `'tilt'` only on touch-only devices with available motion sensors.
 */
export function resolveAutoSteeringMode(input: AutoSteeringInput): ResolvedSteeringMode {
  const { savedPref, capabilities, tiltStatus, openSource } = input;

  if (savedPref === 'standard') return 'standard';

  if (savedPref === 'tilt') {
    return tiltStatus === 'unsupported' || tiltStatus === 'insecure' ? 'standard' : 'tilt';
  }

  if (openSource === 'keyboard' || capabilities.hasKeyboard || capabilities.definitivelyNoTilt) {
    return 'standard';
  }
  if (!capabilities.hasTouch) return 'standard';
  if (
    tiltStatus === 'unsupported' ||
    tiltStatus === 'insecure' ||
    tiltStatus === 'denied' ||
    tiltStatus === 'no-sensor'
  ) {
    return 'standard';
  }
  return 'tilt';
}

export interface AutoTiltControllerDeps {
  readonly capabilities: DeviceInputCapabilities;
  readonly getSavedPref: () => SavedSteeringPref;
  readonly onPersistStandard: () => void;
  readonly isTiltEnabled: () => boolean;
  readonly getTiltStatus: () => TiltControlStatus;
  readonly isPermissionGestureBlocked: () => boolean;
  readonly enableTilt: () => Promise<TiltControlStatus>;
  readonly disableTilt: () => void;
  readonly gestureTarget: InputEventTarget | null;
  readonly shouldIgnoreClickTarget?: (target: unknown) => boolean;
}

const CAPTURE_GESTURE_OPTIONS = { capture: true } as const;

/**
 * Coordinates automatic tilt activation when initially opening the storybook,
 * recovering cleanly when the initial open-book gesture loses WebKit user-gesture activation
 * by retrying on `touchend` and, if still blocked, on the next valid `click`.
 */
export class AutoTiltController {
  private readonly deps: AutoTiltControllerDeps;
  private disposed = false;
  private attempted = false;
  private autoActivated = false;
  private retryPending = false;
  private touchRetried = false;
  private touchListenerArmed = false;
  private clickListenerArmed = false;

  private readonly onTouchEndCapture = (): void => {
    if (
      this.disposed ||
      !this.retryPending ||
      this.touchRetried ||
      this.deps.isTiltEnabled() ||
      this.autoActivated
    ) {
      return;
    }
    this.touchRetried = true;
    this.disarmTouchListener();
    this.triggerEnable('touchend');
  };

  private readonly onClickCapture = (ev: unknown): void => {
    if (this.disposed || !this.retryPending || this.deps.isTiltEnabled()) {
      this.disarmRetries();
      return;
    }
    if (this.autoActivated) return;
    const target = (ev as { target?: unknown } | undefined)?.target;
    if (this.deps.shouldIgnoreClickTarget?.(target)) return;
    this.disarmRetries();
    this.triggerEnable('click');
  };

  constructor(deps: AutoTiltControllerDeps) {
    this.deps = deps;
  }

  get isAutoActivated(): boolean {
    return this.autoActivated;
  }

  get isRetryPending(): boolean {
    return this.retryPending;
  }

  markAttempted(): void {
    this.attempted = true;
  }

  cancelAutoTilt(): void {
    this.autoActivated = false;
    this.disarmRetries();
  }

  reset(): void {
    this.attempted = false;
    this.autoActivated = false;
    this.disarmRetries();
  }

  attemptOnOpenBook(openSource: BookOpenSource): void {
    if (this.disposed || this.attempted || this.deps.isTiltEnabled()) return;
    this.attempted = true;

    const targetMode = resolveAutoSteeringMode({
      savedPref: this.deps.getSavedPref(),
      capabilities: this.deps.capabilities,
      tiltStatus: this.deps.getTiltStatus(),
      openSource,
    });
    if (targetMode !== 'tilt') return;

    this.triggerEnable('initial');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.autoActivated = false;
    this.disarmRetries();
  }

  private triggerEnable(stage: 'initial' | 'touchend' | 'click'): void {
    this.autoActivated = true;
    void this.deps.enableTilt().then((status) => {
      if (this.disposed || !this.autoActivated) return;
      if (status === 'denied' && this.deps.isPermissionGestureBlocked()) {
        this.autoActivated = false;
        this.deps.disableTilt(); // Resets status from 'denied' to 'inactive' without error UI or saving 'standard'
        if (stage === 'initial') {
          this.armRetries();
        } else if (stage === 'click') {
          this.disarmRetries();
        }
        return;
      }
      this.disarmRetries();
      if (status === 'denied') {
        this.autoActivated = false;
        this.deps.onPersistStandard();
        this.deps.disableTilt();
      } else if (status === 'insecure' || status === 'unsupported') {
        this.autoActivated = false;
        this.deps.disableTilt();
      }
    });
  }

  private armRetries(): void {
    const target = this.deps.gestureTarget;
    if (!target || typeof target.addEventListener !== 'function') return;
    this.retryPending = true;
    this.touchRetried = false;
    if (!this.touchListenerArmed) {
      this.touchListenerArmed = true;
      target.addEventListener('touchend', this.onTouchEndCapture, CAPTURE_GESTURE_OPTIONS);
    }
    if (!this.clickListenerArmed) {
      this.clickListenerArmed = true;
      target.addEventListener('click', this.onClickCapture, CAPTURE_GESTURE_OPTIONS);
    }
  }

  private disarmTouchListener(): void {
    if (!this.touchListenerArmed) return;
    this.touchListenerArmed = false;
    this.deps.gestureTarget?.removeEventListener?.(
      'touchend',
      this.onTouchEndCapture,
      CAPTURE_GESTURE_OPTIONS,
    );
  }

  private disarmRetries(): void {
    this.retryPending = false;
    this.touchRetried = false;
    this.disarmTouchListener();
    if (this.clickListenerArmed) {
      this.clickListenerArmed = false;
      this.deps.gestureTarget?.removeEventListener?.(
        'click',
        this.onClickCapture,
        CAPTURE_GESTURE_OPTIONS,
      );
    }
  }
}
