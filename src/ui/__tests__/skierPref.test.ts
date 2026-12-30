import { describe, expect, it } from 'vitest';
import { DEFAULT_SKIER_ID } from '../../content/characters';
import { clearAllSavedState } from '../devPanel';
import {
  clearLastPlayedSkierId,
  LAST_SKIER_STORAGE_KEY,
  readLastPlayedSkierId,
  writeLastPlayedSkierId,
} from '../skierPref';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

describe('skierPref', () => {
  it('defaults to DEFAULT_SKIER_ID when unset, malformed, invalid, non-selectable, or storage throws', () => {
    const storage = createMemoryStorage();
    expect(readLastPlayedSkierId(storage)).toBe(DEFAULT_SKIER_ID);
    expect(readLastPlayedSkierId(null)).toBe(DEFAULT_SKIER_ID);

    storage.setItem(LAST_SKIER_STORAGE_KEY, '   ');
    expect(readLastPlayedSkierId(storage)).toBe(DEFAULT_SKIER_ID);

    storage.setItem(LAST_SKIER_STORAGE_KEY, 'skier_unknown');
    expect(readLastPlayedSkierId(storage)).toBe(DEFAULT_SKIER_ID);

    storage.setItem(LAST_SKIER_STORAGE_KEY, 'skier_nutcracker');
    expect(readLastPlayedSkierId(storage)).toBe(DEFAULT_SKIER_ID);

    storage.setItem(LAST_SKIER_STORAGE_KEY, 'skier_clockwork');
    expect(readLastPlayedSkierId(storage)).toBe(DEFAULT_SKIER_ID);

    const throwingStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readLastPlayedSkierId(throwingStorage)).toBe(DEFAULT_SKIER_ID);
    expect(() => writeLastPlayedSkierId('skier_gnome', throwingStorage)).not.toThrow();
    expect(() => clearLastPlayedSkierId(throwingStorage)).not.toThrow();
  });

  it('persists only selectable skiers and clears cleanly via clearLastPlayedSkierId and clearAllSavedState', () => {
    const storage = createMemoryStorage();

    expect(writeLastPlayedSkierId('skier_gnome', storage)).toBe('skier_gnome');
    expect(storage.getItem(LAST_SKIER_STORAGE_KEY)).toBe('skier_gnome');
    expect(readLastPlayedSkierId(storage)).toBe('skier_gnome');

    // Reject non-selectable and unknown skiers without overwriting a valid saved skier
    expect(writeLastPlayedSkierId('skier_nutcracker', storage)).toBe(DEFAULT_SKIER_ID);
    expect(writeLastPlayedSkierId('skier_unknown', storage)).toBe(DEFAULT_SKIER_ID);
    expect(storage.getItem(LAST_SKIER_STORAGE_KEY)).toBe('skier_gnome');

    clearLastPlayedSkierId(storage);
    expect(storage.getItem(LAST_SKIER_STORAGE_KEY)).toBeNull();
    expect(readLastPlayedSkierId(storage)).toBe(DEFAULT_SKIER_ID);

    writeLastPlayedSkierId('skier_badger', storage);
    expect(storage.getItem(LAST_SKIER_STORAGE_KEY)).toBe('skier_badger');
    clearAllSavedState(storage);
    expect(storage.getItem(LAST_SKIER_STORAGE_KEY)).toBeNull();
  });
});
