import { CAMPAIGN_LEVEL_COUNT, type ChapterStarCount } from '../content/campaignLevels';
import { clamp } from '../core/math';
import {
  getDefaultStorage,
  safeGetStorageItem,
  safeSetStorageItem,
  type StorageReader,
  type StorageWriter,
} from './storageUtils';

export const CAMPAIGN_PROGRESS_STORAGE_KEY = 'skigame:campaignProgress';

export interface ChapterScoreRecord {
  readonly bestScore: number;
  readonly bestStars: 1 | 2 | 3;
}

export type ChapterScoreRecords = Readonly<Record<number, ChapterScoreRecord>>;

export interface CampaignProgressData {
  readonly highestUnlockedLevel: number;
  readonly chapters: ChapterScoreRecords;
}

export interface ChapterRecordMergeResult {
  readonly records: ChapterScoreRecords;
  readonly changed: boolean;
  readonly isNewBestScore: boolean;
  readonly isNewBestStars: boolean;
}

function clampChapter(level: number): number {
  if (!Number.isFinite(level)) return 1;
  return clamp(Math.floor(level), 1, CAMPAIGN_LEVEL_COUNT);
}

function sanitizeChapterRecords(raw: unknown): Record<number, ChapterScoreRecord> {
  const out: Record<number, ChapterScoreRecord> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return out;
  }
  const source = raw as Record<string, unknown>;
  for (const key of Object.keys(source)) {
    if (!/^\d+$/.test(key)) continue;
    const levelNumber = Number.parseInt(key, 10);
    if (levelNumber < 1 || levelNumber > CAMPAIGN_LEVEL_COUNT) continue;
    const entry = source[key];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as { bestScore?: unknown; bestStars?: unknown };
    if (typeof rec.bestScore !== 'number' || !Number.isFinite(rec.bestScore) || rec.bestScore < 0) {
      continue;
    }
    if (typeof rec.bestStars !== 'number' || !Number.isFinite(rec.bestStars) || rec.bestStars < 1) {
      continue;
    }
    out[levelNumber] = {
      bestScore: Math.round(rec.bestScore),
      bestStars: clamp(Math.floor(rec.bestStars), 1, 3) as 1 | 2 | 3,
    };
  }
  return out;
}

/**
 * Reads persisted campaign progress (highest unlocked chapter and per-chapter best score/stars),
 * defaulting safely to chapter 1 with empty records when unset, malformed, or storage throws.
 */
export function readCampaignProgress(
  storage: StorageReader | null = getDefaultStorage(),
): CampaignProgressData {
  const raw = safeGetStorageItem(CAMPAIGN_PROGRESS_STORAGE_KEY, storage);
  if (!raw) return { highestUnlockedLevel: 1, chapters: {} };
  const trimmed = raw.trim();
  if (!trimmed) return { highestUnlockedLevel: 1, chapters: {} };

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        highestUnlockedLevel?: unknown;
        chapters?: unknown;
      };
      let highestUnlockedLevel = 1;
      if (parsed && typeof parsed.highestUnlockedLevel === 'number') {
        highestUnlockedLevel = clampChapter(parsed.highestUnlockedLevel);
      } else if (parsed && typeof parsed.highestUnlockedLevel === 'string') {
        highestUnlockedLevel = clampChapter(Number.parseInt(parsed.highestUnlockedLevel, 10));
      }
      return {
        highestUnlockedLevel,
        chapters: sanitizeChapterRecords(parsed?.chapters),
      };
    } catch {
      return { highestUnlockedLevel: 1, chapters: {} };
    }
  }

  return {
    highestUnlockedLevel: clampChapter(Number.parseInt(trimmed, 10)),
    chapters: {},
  };
}

/**
 * Persists sanitized campaign progress cleanly (ignoring storage errors).
 * Omits `chapters` when empty to stay byte-compatible with the legacy storage shape.
 */
export function writeCampaignProgress(
  progress: CampaignProgressData,
  storage: StorageWriter | null = getDefaultStorage(),
): CampaignProgressData {
  const highestUnlockedLevel = clampChapter(progress.highestUnlockedLevel);
  const chapters = sanitizeChapterRecords(progress.chapters);
  const payload =
    Object.keys(chapters).length > 0
      ? { highestUnlockedLevel, chapters }
      : { highestUnlockedLevel };
  safeSetStorageItem(CAMPAIGN_PROGRESS_STORAGE_KEY, JSON.stringify(payload), storage);
  return { highestUnlockedLevel, chapters };
}

/**
 * Reads persisted highest unlocked campaign chapter (`1..CAMPAIGN_LEVEL_COUNT`),
 * defaulting safely to `1` when unset, malformed, or storage throws.
 */
export function readHighestUnlockedChapter(
  storage: StorageReader | null = getDefaultStorage(),
): number {
  return readCampaignProgress(storage).highestUnlockedLevel;
}

/**
 * Persists the clamped highest unlocked campaign chapter cleanly (ignoring storage errors),
 * preserving any existing per-chapter best score/star records when `storage` supports reading.
 */
export function writeHighestUnlockedChapter(
  level: number,
  storage: (StorageWriter & Partial<StorageReader>) | null = getDefaultStorage(),
): number {
  const existingChapters =
    storage && typeof storage.getItem === 'function'
      ? readCampaignProgress(storage as StorageReader).chapters
      : {};
  return writeCampaignProgress({ highestUnlockedLevel: level, chapters: existingChapters }, storage)
    .highestUnlockedLevel;
}

/**
 * Monotonically merges a completed chapter's score and earned stars into `existing`.
 * Returns `existing` unchanged when `levelNumber` is invalid or neither best improves.
 */
export function mergeChapterCompletionRecord(
  existing: ChapterScoreRecords,
  levelNumber: number,
  levelScore: number,
  stars: ChapterStarCount,
): ChapterRecordMergeResult {
  if (!Number.isInteger(levelNumber) || levelNumber < 1 || levelNumber > CAMPAIGN_LEVEL_COUNT) {
    return { records: existing, changed: false, isNewBestScore: false, isNewBestStars: false };
  }
  const safeScore = Math.max(0, Math.round(Number.isFinite(levelScore) ? levelScore : 0));
  const safeStars = clamp(Math.floor(Number.isFinite(stars) ? stars : 1), 1, 3) as 1 | 2 | 3;
  const prev = existing[levelNumber];
  const nextScore = prev ? Math.max(prev.bestScore, safeScore) : safeScore;
  const nextStars = prev ? (Math.max(prev.bestStars, safeStars) as 1 | 2 | 3) : safeStars;
  const changed = !prev || nextScore !== prev.bestScore || nextStars !== prev.bestStars;
  const isNewBestScore = prev !== undefined && safeScore > prev.bestScore;
  const isNewBestStars = prev !== undefined && safeStars > prev.bestStars;
  if (!changed) {
    return { records: existing, changed: false, isNewBestScore, isNewBestStars };
  }
  return {
    records: {
      ...existing,
      [levelNumber]: { bestScore: nextScore, bestStars: nextStars },
    },
    changed: true,
    isNewBestScore,
    isNewBestStars,
  };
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
 * All chapters `1..CAMPAIGN_LEVEL_COUNT` are always unlocked and playable in any order.
 */
export function isChapterUnlocked(
  levelNumber: number,
  _highestUnlocked?: number,
  _unlockAll?: boolean,
): boolean {
  return Number.isInteger(levelNumber) && levelNumber >= 1 && levelNumber <= CAMPAIGN_LEVEL_COUNT;
}
