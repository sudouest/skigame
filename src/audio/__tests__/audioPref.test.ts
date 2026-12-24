import { describe, expect, it } from 'vitest';
import {
  AUDIO_MUTED_STORAGE_KEY,
  clearSavedAudioMutedPref,
  readSavedAudioMutedPref,
  writeSavedAudioMutedPref,
} from '../audioPref';

class MemoryStorage {
  private readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

describe('audioPref', () => {
  it('defaults to unmuted (false) when unset, null, or unrecognized', () => {
    const storage = new MemoryStorage();
    expect(readSavedAudioMutedPref(null)).toBe(false);
    expect(readSavedAudioMutedPref(storage)).toBe(false);

    storage.setItem(AUDIO_MUTED_STORAGE_KEY, 'unknown');
    expect(readSavedAudioMutedPref(storage)).toBe(false);

    storage.setItem(AUDIO_MUTED_STORAGE_KEY, 'false');
    expect(readSavedAudioMutedPref(storage)).toBe(false);
  });

  it('persists, reads, and clears the skigame:audioMuted key cleanly', () => {
    const storage = new MemoryStorage();

    writeSavedAudioMutedPref(true, storage);
    expect(storage.getItem(AUDIO_MUTED_STORAGE_KEY)).toBe('true');
    expect(readSavedAudioMutedPref(storage)).toBe(true);

    writeSavedAudioMutedPref(false, storage);
    expect(storage.getItem(AUDIO_MUTED_STORAGE_KEY)).toBe('false');
    expect(readSavedAudioMutedPref(storage)).toBe(false);

    storage.setItem(AUDIO_MUTED_STORAGE_KEY, ' 1 ');
    expect(readSavedAudioMutedPref(storage)).toBe(true);

    clearSavedAudioMutedPref(storage);
    expect(storage.getItem(AUDIO_MUTED_STORAGE_KEY)).toBeNull();
    expect(readSavedAudioMutedPref(storage)).toBe(false);
  });

  it('handles throwing/restricted storage and headless Node defaults safely', () => {
    const throwingStorage = {
      getItem(): string | null {
        throw new Error('SecurityError');
      },
      setItem(): void {
        throw new Error('QuotaExceededError');
      },
      removeItem(): void {
        throw new Error('SecurityError');
      },
    };

    expect(() => writeSavedAudioMutedPref(true, throwingStorage)).not.toThrow();
    expect(readSavedAudioMutedPref(throwingStorage)).toBe(false);
    expect(() => clearSavedAudioMutedPref(throwingStorage)).not.toThrow();

    // Node headless default (no localStorage)
    expect(() => readSavedAudioMutedPref()).not.toThrow();
    expect(() => writeSavedAudioMutedPref(true)).not.toThrow();
    expect(() => clearSavedAudioMutedPref()).not.toThrow();
  });
});
