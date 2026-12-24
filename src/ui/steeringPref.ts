import type { TiltControlStatus } from '../core/input';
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
