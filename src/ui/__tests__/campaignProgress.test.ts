import { describe, expect, it } from 'vitest';
import { CAMPAIGN_LEVEL_COUNT } from '../../content/campaignLevels';
import {
  CAMPAIGN_PROGRESS_STORAGE_KEY,
  computeNextUnlockedChapter,
  isChapterUnlocked,
  readHighestUnlockedChapter,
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

  it('advances unlocked chapter monotonically and respects QA unlockAll override', () => {
    expect(computeNextUnlockedChapter(1, 1)).toBe(2);
    expect(computeNextUnlockedChapter(5, 2)).toBe(5);
    expect(computeNextUnlockedChapter(11, 12)).toBe(12);
    expect(computeNextUnlockedChapter(12, 12)).toBe(12);

    expect(isChapterUnlocked(1, 1, false)).toBe(true);
    expect(isChapterUnlocked(2, 1, false)).toBe(false);
    expect(isChapterUnlocked(3, 4, false)).toBe(true);
    expect(isChapterUnlocked(12, 1, true)).toBe(true);
    expect(isChapterUnlocked(0, 12, true)).toBe(false);
    expect(isChapterUnlocked(13, 12, true)).toBe(false);
  });
});
