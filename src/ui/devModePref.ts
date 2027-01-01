import { CAMPAIGN_PROGRESS_STORAGE_KEY } from './campaignProgress';
import { DELIVERED_GIFT_STORAGE_KEY } from './deliveryHintPref';
import { RUN_CHECKPOINT_STORAGE_KEY } from './runCheckpointPeek';
import { LAST_SKIER_STORAGE_KEY } from './skierPref';
import { TILT_PREF_STORAGE_KEY } from './steeringPref';
import {
  getDefaultStorage,
  safeGetStorageItem,
  safeSetStorageItem,
  type StorageReader,
  type StorageRemover,
  type StorageWriter,
} from './storageUtils';

export const DEV_MODE_STORAGE_KEY = 'skigame:devMode';

const SAVED_STATE_STORAGE_KEYS = [
  CAMPAIGN_PROGRESS_STORAGE_KEY,
  DELIVERED_GIFT_STORAGE_KEY,
  RUN_CHECKPOINT_STORAGE_KEY,
  LAST_SKIER_STORAGE_KEY,
  TILT_PREF_STORAGE_KEY,
  DEV_MODE_STORAGE_KEY,
] as const;

const QA_BOOT_QUERY_PARAMS = [
  'feature',
  'stage',
  'pacing',
  'inspect',
  'cam',
  'camera',
  'tod',
  'blizzard',
  'debug',
  'seed',
  'qa',
] as const;

/**
 * Removes all persisted `skigame:*` keys from storage (ignoring restricted-storage exceptions).
 */
export function clearAllSavedState(
  storage: (StorageRemover & Partial<Pick<Storage, 'length' | 'key'>>) | null = getDefaultStorage(),
): void {
  try {
    if (!storage) return;
    for (let i = 0; i < SAVED_STATE_STORAGE_KEYS.length; i++) {
      storage.removeItem(SAVED_STATE_STORAGE_KEYS[i]!);
    }
    if (typeof storage.length === 'number' && typeof storage.key === 'function') {
      const extraKeys: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && k.startsWith('skigame:')) extraKeys.push(k);
      }
      for (let i = 0; i < extraKeys.length; i++) {
        storage.removeItem(extraKeys[i]!);
      }
    }
  } catch {
    // Ignore storage failures in private browsing / restricted WebViews
  }
}

export function readSavedDevModePref(
  storage: StorageReader | null = getDefaultStorage(),
): boolean | null {
  const raw = safeGetStorageItem(DEV_MODE_STORAGE_KEY, storage)?.trim().toLowerCase();
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return null;
}

export function writeSavedDevModePref(
  enabled: boolean,
  storage: StorageWriter | null = getDefaultStorage(),
): void {
  safeSetStorageItem(DEV_MODE_STORAGE_KEY, enabled ? 'true' : 'false', storage);
}

export function resolveDevModeEnabled(
  isDevBuild: boolean,
  search?: string,
  savedPref?: boolean | null,
): boolean {
  if (search) {
    const query = search.startsWith('?') ? search.slice(1) : search;
    const raw = new URLSearchParams(query).get('dev')?.trim().toLowerCase();
    if (raw === '0' || raw === 'false') return false;
    if (raw === '1' || raw === 'true') return true;
  }
  return typeof savedPref === 'boolean' ? savedPref : isDevBuild;
}

/**
 * Pure string check for QA deep-link query params so the lean boot shell can
 * decide to eagerly load the runtime without importing `qaPresets.ts` or `stages.ts`.
 */
export function hasAnyQaBootQueryParam(search: string): boolean {
  if (!search) return false;
  const query = search.startsWith('?') ? search.slice(1) : search;
  const params = new URLSearchParams(query);
  for (let i = 0; i < QA_BOOT_QUERY_PARAMS.length; i++) {
    const val = params.get(QA_BOOT_QUERY_PARAMS[i]!);
    if (val !== null && val.trim().length > 0) {
      return true;
    }
  }
  return false;
}
