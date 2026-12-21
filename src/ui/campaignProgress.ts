import { CAMPAIGN_LEVEL_COUNT } from '../content/campaignLevels';
import { clamp } from '../core/math';

export const CAMPAIGN_PROGRESS_STORAGE_KEY = 'skigame:campaignProgress';

function getDefaultStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function clampChapter(level: number): number {
  if (!Number.isFinite(level)) return 1;
  return clamp(Math.floor(level), 1, CAMPAIGN_LEVEL_COUNT);
}

/**
 * Reads persisted highest unlocked campaign chapter (`1..CAMPAIGN_LEVEL_COUNT`),
 * defaulting safely to `1` when unset, malformed, or storage throws.
 */
export function readHighestUnlockedChapter(
  storage: Pick<Storage, 'getItem'> | null = getDefaultStorage(),
): number {
  try {
    if (!storage) return 1;
    const raw = storage.getItem(CAMPAIGN_PROGRESS_STORAGE_KEY);
    if (!raw) return 1;
    const trimmed = raw.trim();
    if (!trimmed) return 1;

    if (trimmed.startsWith('{')) {
      const parsed = JSON.parse(trimmed) as { highestUnlockedLevel?: unknown };
      if (parsed && typeof parsed.highestUnlockedLevel === 'number') {
        return clampChapter(parsed.highestUnlockedLevel);
      }
      if (parsed && typeof parsed.highestUnlockedLevel === 'string') {
        const asNum = Number.parseInt(parsed.highestUnlockedLevel, 10);
        return clampChapter(asNum);
      }
      return 1;
    }

    const asNum = Number.parseInt(trimmed, 10);
    return clampChapter(asNum);
  } catch {
    return 1;
  }
}

/**
 * Persists the clamped highest unlocked campaign chapter cleanly (ignoring storage errors).
 */
export function writeHighestUnlockedChapter(
  level: number,
  storage: Pick<Storage, 'setItem'> | null = getDefaultStorage(),
): number {
  const clamped = clampChapter(level);
  try {
    storage?.setItem(
      CAMPAIGN_PROGRESS_STORAGE_KEY,
      JSON.stringify({ highestUnlockedLevel: clamped }),
    );
  } catch {
    // Ignore storage failures in private browsing / restricted WebViews
  }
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
