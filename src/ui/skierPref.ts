import { DEFAULT_SKIER_ID, getSkierDef } from '../content/characters';
import {
  getDefaultStorage,
  safeGetStorageItem,
  safeRemoveStorageItem,
  safeSetStorageItem,
  type StorageReader,
  type StorageRemover,
  type StorageWriter,
} from './storageUtils';

export const LAST_SKIER_STORAGE_KEY = 'skigame:lastSkier';

/**
 * Reads the persisted last-played selectable skier id, defaulting to `DEFAULT_SKIER_ID`
 * when unset, malformed, non-selectable, or when storage throws.
 */
export function readLastPlayedSkierId(
  storage: StorageReader | null = getDefaultStorage(),
): string {
  const raw = safeGetStorageItem(LAST_SKIER_STORAGE_KEY, storage);
  if (!raw) return DEFAULT_SKIER_ID;
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_SKIER_ID;
  const def = getSkierDef(trimmed);
  return def && def.selectable ? def.id : DEFAULT_SKIER_ID;
}

/**
 * Persists a selectable skier id as the last-played character. Falls back to returning
 * `DEFAULT_SKIER_ID` without writing if `skierId` is invalid or non-selectable.
 */
export function writeLastPlayedSkierId(
  skierId: string,
  storage: StorageWriter | null = getDefaultStorage(),
): string {
  const def = getSkierDef(skierId);
  if (!def || !def.selectable) {
    return DEFAULT_SKIER_ID;
  }
  safeSetStorageItem(LAST_SKIER_STORAGE_KEY, def.id, storage);
  return def.id;
}

/**
 * Removes the persisted last-played skier preference cleanly (ignoring storage errors).
 */
export function clearLastPlayedSkierId(
  storage: StorageRemover | null = getDefaultStorage(),
): void {
  safeRemoveStorageItem(LAST_SKIER_STORAGE_KEY, storage);
}
