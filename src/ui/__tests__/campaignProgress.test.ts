import { describe, expect, it } from 'vitest';
import { CAMPAIGN_LEVEL_COUNT } from '../../content/campaignLevels';
import {
  CAMPAIGN_PROGRESS_STORAGE_KEY,
  computeNextUnlockedChapter,
  isChapterUnlocked,
  mergeChapterCompletionRecord,
  readCampaignProgress,
  readHighestUnlockedChapter,
  writeCampaignProgress,
  writeHighestUnlockedChapter,
} from '../campaignProgress';

describe('campaignProgress persistence helpers', () => {
  it('defaults to chapter 1 when storage is empty, null, malformed, or throws', () => {
    expect(readHighestUnlockedChapter(null)).toBe(1);
    expect(readHighestUnlockedChapter({ getItem: () => null })).toBe(1);
    expect(readHighestUnlockedChapter({ getItem: () => '' })).toBe(1);
    expect(readHighestUnlockedChapter({ getItem: () => '   ' })).toBe(1);
    expect(readHighestUnlockedChapter({ getItem: () => '{bad json' })).toBe(1);
    expect(readHighestUnlockedChapter({ getItem: () => '{"other":5}' })).toBe(1);
    expect(
      readHighestUnlockedChapter({
        getItem: () => {
          throw new Error('storage blocked');
        },
      }),
    ).toBe(1);
  });

  it('round-trips JSON and clamps integer values safely within [1, CAMPAIGN_LEVEL_COUNT]', () => {
    const map = new Map<string, string>();
    const storage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => {
        map.set(k, v);
      },
    };

    expect(writeHighestUnlockedChapter(0, storage)).toBe(1);
    expect(readHighestUnlockedChapter(storage)).toBe(1);

    expect(writeHighestUnlockedChapter(4, storage)).toBe(4);
    expect(map.get(CAMPAIGN_PROGRESS_STORAGE_KEY)).toBe('{"highestUnlockedLevel":4}');
    expect(readHighestUnlockedChapter(storage)).toBe(4);

    expect(writeHighestUnlockedChapter(99, storage)).toBe(CAMPAIGN_LEVEL_COUNT);
    expect(readHighestUnlockedChapter(storage)).toBe(CAMPAIGN_LEVEL_COUNT);

    // Also accepts plain integer strings
    map.set(CAMPAIGN_PROGRESS_STORAGE_KEY, '7');
    expect(readHighestUnlockedChapter(storage)).toBe(7);

    // Write errors do not throw
    expect(
      writeHighestUnlockedChapter(5, {
        setItem: () => {
          throw new Error('quota');
        },
      }),
    ).toBe(5);
  });

  it('advances unlocked chapter monotonically and keeps all valid chapters 1..12 unlocked', () => {
    expect(computeNextUnlockedChapter(1, 1)).toBe(2);
    expect(computeNextUnlockedChapter(5, 2)).toBe(5);
    expect(computeNextUnlockedChapter(11, 12)).toBe(12);
    expect(computeNextUnlockedChapter(12, 12)).toBe(12);

    expect(isChapterUnlocked(1, 1, false)).toBe(true);
    expect(isChapterUnlocked(2, 1, false)).toBe(true);
    expect(isChapterUnlocked(3, 4, false)).toBe(true);
    expect(isChapterUnlocked(12, 1, false)).toBe(true);
    expect(isChapterUnlocked(12, 1, true)).toBe(true);
    expect(isChapterUnlocked(0, 12, true)).toBe(false);
    expect(isChapterUnlocked(-1, 12, true)).toBe(false);
    expect(isChapterUnlocked(1.5, 12, true)).toBe(false);
    expect(isChapterUnlocked(13, 12, true)).toBe(false);
  });

  it('round-trips chapter score/star records, sanitizes malformed entries, preserves records across unlock writes, and merges monotonically', () => {
    const map = new Map<string, string>();
    const storage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => {
        map.set(k, v);
      },
    };

    // Writing empty chapters omits `chapters` for byte-compatibility with legacy format
    writeCampaignProgress({ highestUnlockedLevel: 3, chapters: {} }, storage);
    expect(map.get(CAMPAIGN_PROGRESS_STORAGE_KEY)).toBe('{"highestUnlockedLevel":3}');

    // Round-trip populated records
    const saved = writeCampaignProgress(
      {
        highestUnlockedLevel: 4,
        chapters: {
          1: { bestScore: 9850.4, bestStars: 3 },
          2: { bestScore: 5100, bestStars: 2 },
        },
      },
      storage,
    );
    expect(saved).toEqual({
      highestUnlockedLevel: 4,
      chapters: {
        1: { bestScore: 9850, bestStars: 3 },
        2: { bestScore: 5100, bestStars: 2 },
      },
    });
    expect(readCampaignProgress(storage)).toEqual(saved);

    // writeHighestUnlockedChapter preserves existing chapter score/star records
    expect(writeHighestUnlockedChapter(5, storage)).toBe(5);
    expect(readCampaignProgress(storage)).toEqual({
      highestUnlockedLevel: 5,
      chapters: {
        1: { bestScore: 9850, bestStars: 3 },
        2: { bestScore: 5100, bestStars: 2 },
      },
    });

    // Malformed entries and out-of-range chapter keys are dropped cleanly
    map.set(
      CAMPAIGN_PROGRESS_STORAGE_KEY,
      JSON.stringify({
        highestUnlockedLevel: 6,
        chapters: {
          0: { bestScore: 500, bestStars: 1 },
          13: { bestScore: 500, bestStars: 1 },
          bad: { bestScore: 500, bestStars: 1 },
          1: { bestScore: -10, bestStars: 2 },
          2: { bestScore: 500, bestStars: 0 },
          3: { bestScore: 4200, bestStars: 9 },
          4: { bestScore: 1800, bestStars: 1 },
        },
      }),
    );
    expect(readCampaignProgress(storage)).toEqual({
      highestUnlockedLevel: 6,
      chapters: {
        3: { bestScore: 4200, bestStars: 3 },
        4: { bestScore: 1800, bestStars: 1 },
      },
    });

    // Monotonic merge rules
    const m0 = mergeChapterCompletionRecord({}, 1, 5000, 2);
    expect(m0.changed).toBe(true);
    expect(m0.isNewBestScore).toBe(false);
    expect(m0.isNewBestStars).toBe(false);
    expect(m0.records[1]).toEqual({ bestScore: 5000, bestStars: 2 });

    const mSame = mergeChapterCompletionRecord(m0.records, 1, 4000, 1);
    expect(mSame.changed).toBe(false);
    expect(mSame.records).toBe(m0.records);
    expect(mSame.isNewBestScore).toBe(false);
    expect(mSame.isNewBestStars).toBe(false);

    const mBetterScore = mergeChapterCompletionRecord(m0.records, 1, 6200, 1);
    expect(mBetterScore.changed).toBe(true);
    expect(mBetterScore.isNewBestScore).toBe(true);
    expect(mBetterScore.isNewBestStars).toBe(false);
    expect(mBetterScore.records[1]).toEqual({ bestScore: 6200, bestStars: 2 });

    const mBetterStars = mergeChapterCompletionRecord(mBetterScore.records, 1, 5800, 3);
    expect(mBetterStars.changed).toBe(true);
    expect(mBetterStars.isNewBestScore).toBe(false);
    expect(mBetterStars.isNewBestStars).toBe(true);
    expect(mBetterStars.records[1]).toEqual({ bestScore: 6200, bestStars: 3 });

    expect(mergeChapterCompletionRecord(mBetterStars.records, 0, 9999, 3).changed).toBe(false);
    expect(mergeChapterCompletionRecord(mBetterStars.records, 99, 9999, 3).changed).toBe(false);
  });
});
