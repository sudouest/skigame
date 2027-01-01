import { describe, expect, it } from 'vitest';
import {
  clearHasDeliveredGift,
  DELIVERED_GIFT_STORAGE_KEY,
  readHasDeliveredGift,
  writeHasDeliveredGift,
} from '../deliveryHintPref';
import { clearAllSavedState } from '../devModePref';

describe('deliveryHintPref persistence helpers', () => {
  it('defaults to false when storage is missing, empty, malformed, or throws', () => {
    expect(readHasDeliveredGift(null)).toBe(false);
    expect(readHasDeliveredGift({ getItem: () => null })).toBe(false);
    expect(readHasDeliveredGift({ getItem: () => '' })).toBe(false);
    expect(readHasDeliveredGift({ getItem: () => 'false' })).toBe(false);
    expect(readHasDeliveredGift({ getItem: () => 'yes' })).toBe(false);
    expect(
      readHasDeliveredGift({
        getItem: () => {
          throw new Error('blocked');
        },
      }),
    ).toBe(false);
  });

  it('round-trips boolean values cleanly and clears via clearHasDeliveredGift and clearAllSavedState', () => {
    const map = new Map<string, string>();
    const storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => {
        map.set(k, v);
      },
      removeItem: (k) => {
        map.delete(k);
      },
    };

    writeHasDeliveredGift(true, storage);
    expect(map.get(DELIVERED_GIFT_STORAGE_KEY)).toBe('true');
    expect(readHasDeliveredGift(storage)).toBe(true);

    writeHasDeliveredGift(false, storage);
    expect(map.get(DELIVERED_GIFT_STORAGE_KEY)).toBe('false');
    expect(readHasDeliveredGift(storage)).toBe(false);

    map.set(DELIVERED_GIFT_STORAGE_KEY, '1');
    expect(readHasDeliveredGift(storage)).toBe(true);

    clearHasDeliveredGift(storage);
    expect(map.has(DELIVERED_GIFT_STORAGE_KEY)).toBe(false);
    expect(readHasDeliveredGift(storage)).toBe(false);

    writeHasDeliveredGift(true, storage);
    clearAllSavedState(storage);
    expect(map.has(DELIVERED_GIFT_STORAGE_KEY)).toBe(false);

    // Storage errors never throw
    expect(() =>
      writeHasDeliveredGift(true, {
        setItem: () => {
          throw new Error('quota');
        },
      }),
    ).not.toThrow();
    expect(() =>
      clearHasDeliveredGift({
        removeItem: () => {
          throw new Error('blocked');
        },
      }),
    ).not.toThrow();
  });
});
