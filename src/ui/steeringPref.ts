import type { TiltControlStatus } from '../core/input';
import type { DeviceInputCapabilities } from './hudFormatting';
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

function getDefaultStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Reads persisted steering preference (`'auto' | 'standard' | 'tilt'`),
 * staying backwards-compatible with legacy `'true'` / `'false'` entries.
 */
export function readSavedSteeringPref(
  storage: Pick<Storage, 'getItem'> | null = getDefaultStorage(),
): SavedSteeringPref {
  try {
    if (!storage) return 'auto';
    const raw = storage.getItem(TILT_PREF_STORAGE_KEY);
    if (!raw) return 'auto';
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true' || normalized === 'tilt') return 'tilt';
    if (normalized === 'false' || normalized === 'standard') return 'standard';
    return 'auto';
  } catch {
    return 'auto';
  }
}

/**
 * Persists steering preference cleanly (removing the key for `'auto'` and ignoring storage errors).
 */
export function writeSavedSteeringPref(
  pref: SavedSteeringPref,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | null = getDefaultStorage(),
): void {
  try {
    if (!storage) return;
    if (pref === 'tilt') {
      storage.setItem(TILT_PREF_STORAGE_KEY, 'true');
    } else if (pref === 'standard') {
      storage.setItem(TILT_PREF_STORAGE_KEY, 'false');
    } else {
      storage.removeItem(TILT_PREF_STORAGE_KEY);
    }
  } catch {
    // Ignore storage failures in private browsing / restricted WebViews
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

  if (savedPref === 'standard') {
    return 'standard';
  }

  if (savedPref === 'tilt') {
    if (tiltStatus === 'unsupported' || tiltStatus === 'insecure') {
      return 'standard';
    }
    return 'tilt';
  }

  if (openSource === 'keyboard') return 'standard';
  if (capabilities.hasKeyboard) return 'standard';
  if (capabilities.definitivelyNoTilt) return 'standard';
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
