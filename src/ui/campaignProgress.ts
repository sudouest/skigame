import { CAMPAIGN_LEVEL_COUNT } from '../content/campaignLevels';
import { clamp } from '../core/math';
import {
  getDefaultStorage,
  safeGetStorageItem,
  safeSetStorageItem,
  type StorageReader,
  type StorageWriter,
} from './storageUtils';

export const CAMPAIGN_PROGRESS_STORAGE_KEY = 'skigame:campaignProgress';

function clampChapter(level: number): number {
  if (!Number.isFinite(level)) return 1;
  return clamp(Math.floor(level), 1, CAMPAIGN_LEVEL_COUNT);
}

/**
 * Reads persisted highest unlocked campaign chapter (`1..CAMPAIGN_LEVEL_COUNT`),
 * defaulting safely to `1` when unset, malformed, or storage throws.
 */
export function readHighestUnlockedChapter(
  storage: StorageReader | null = getDefaultStorage(),
): number {
  const raw = safeGetStorageItem(CAMPAIGN_PROGRESS_STORAGE_KEY, storage);
  if (!raw) return 1;
  const trimmed = raw.trim();
  if (!trimmed) return 1;

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as { highestUnlockedLevel?: unknown };
      if (parsed && typeof parsed.highestUnlockedLevel === 'number') {
        return clampChapter(parsed.highestUnlockedLevel);
      }
      if (parsed && typeof parsed.highestUnlockedLevel === 'string') {
        return clampChapter(Number.parseInt(parsed.highestUnlockedLevel, 10));
      }
      return 1;
    } catch {
      return 1;
    }
  }

  return clampChapter(Number.parseInt(trimmed, 10));
}

/**
 * Persists the clamped highest unlocked campaign chapter cleanly (ignoring storage errors).
 */
export function writeHighestUnlockedChapter(
  level: number,
  storage: StorageWriter | null = getDefaultStorage(),
): number {
  const clamped = clampChapter(level);
  safeSetStorageItem(
    CAMPAIGN_PROGRESS_STORAGE_KEY,
    JSON.stringify({ highestUnlockedLevel: clamped }),
    storage,
  );
  return clamped;
}

/**
 * Computes the monotonic next highest unlocked chapter after completing `completedLevel`.
 */
export function computeNextUnlockedChapter(
  currentHighest: number,
  completedLevel: number,
): number {
  const safeHighest = clampChapter(currentHighest);
  const safeCompleted = Number.isFinite(completedLevel) ? Math.floor(completedLevel) : 0;
  return Math.max(safeHighest, clampChapter(safeCompleted + 1));
}

/**
 * Returns whether a chapter stamp is unlocked for selection.
 */
export function isChapterUnlocked(
  levelNumber: number,
  highestUnlocked: number,
  unlockAll: boolean,
): boolean {
  if (!Number.isInteger(levelNumber) || levelNumber < 1 || levelNumber > CAMPAIGN_LEVEL_COUNT) {
    return false;
  }
  if (unlockAll) return true;
  return levelNumber <= clampChapter(highestUnlocked);
}
