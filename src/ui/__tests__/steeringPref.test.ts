import { describe, expect, it } from 'vitest';
import type { DeviceInputCapabilities } from '../hudFormatting';
import {
  TILT_PREF_STORAGE_KEY,
  readSavedSteeringPref,
  resolveAutoSteeringMode,
  writeSavedSteeringPref,
} from '../steeringPref';

function createMockStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string): string | null => map.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      map.set(key, value);
    },
    removeItem: (key: string): void => {
      map.delete(key);
    },
    raw: map,
  };
}

const phoneCaps: DeviceInputCapabilities = {
  hasTouch: true,
  hasKeyboard: false,
  definitivelyNoTilt: false,
};

const desktopCaps: DeviceInputCapabilities = {
  hasTouch: false,
  hasKeyboard: true,
  definitivelyNoTilt: true,
};

const hybridCaps: DeviceInputCapabilities = {
  hasTouch: true,
  hasKeyboard: true,
  definitivelyNoTilt: false,
};

const unknownCaps: DeviceInputCapabilities = {
  hasTouch: false,
  hasKeyboard: false,
  definitivelyNoTilt: false,
};

describe('steeringPref persistence & auto selection', () => {
  it('reads and writes tri-state preferences with legacy compatibility', () => {
    const storage = createMockStorage();
    expect(readSavedSteeringPref(storage)).toBe('auto');

    writeSavedSteeringPref('tilt', storage);
    expect(storage.raw.get(TILT_PREF_STORAGE_KEY)).toBe('true');
    expect(readSavedSteeringPref(storage)).toBe('tilt');

    writeSavedSteeringPref('standard', storage);
    expect(storage.raw.get(TILT_PREF_STORAGE_KEY)).toBe('false');
    expect(readSavedSteeringPref(storage)).toBe('standard');

    writeSavedSteeringPref('auto', storage);
    expect(storage.raw.has(TILT_PREF_STORAGE_KEY)).toBe(false);
    expect(readSavedSteeringPref(storage)).toBe('auto');

    expect(readSavedSteeringPref(createMockStorage({ [TILT_PREF_STORAGE_KEY]: 'tilt' }))).toBe(
      'tilt',
    );
    expect(readSavedSteeringPref(createMockStorage({ [TILT_PREF_STORAGE_KEY]: 'standard' }))).toBe(
      'standard',
    );
    expect(readSavedSteeringPref(createMockStorage({ [TILT_PREF_STORAGE_KEY]: 'invalid' }))).toBe(
      'auto',
    );
    expect(readSavedSteeringPref(null)).toBe('auto');

    const throwingStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readSavedSteeringPref(throwingStorage)).toBe('auto');
    expect(() => writeSavedSteeringPref('tilt', throwingStorage)).not.toThrow();
    expect(() => writeSavedSteeringPref('auto', throwingStorage)).not.toThrow();
  });

  it('respects explicit saved standard and tilt preferences', () => {
    expect(
      resolveAutoSteeringMode({
        savedPref: 'standard',
        capabilities: phoneCaps,
        tiltStatus: 'inactive',
        openSource: 'pointer',
      }),
    ).toBe('standard');

    expect(
      resolveAutoSteeringMode({
        savedPref: 'tilt',
        capabilities: hybridCaps,
        tiltStatus: 'inactive',
        openSource: 'keyboard',
      }),
    ).toBe('tilt');

    expect(
      resolveAutoSteeringMode({
        savedPref: 'tilt',
        capabilities: phoneCaps,
        tiltStatus: 'unsupported',
        openSource: 'pointer',
      }),
    ).toBe('standard');

    expect(
      resolveAutoSteeringMode({
        savedPref: 'tilt',
        capabilities: phoneCaps,
        tiltStatus: 'insecure',
        openSource: 'pointer',
      }),
    ).toBe('standard');
  });

  it('selects tilt only for touch-only devices with sensors under auto, defaulting ambiguous cases to standard', () => {
    // Phone / handheld tablet tapped open with sensors available -> tilt
    expect(
      resolveAutoSteeringMode({
        savedPref: 'auto',
        capabilities: phoneCaps,
        tiltStatus: 'inactive',
        openSource: 'pointer',
      }),
    ).toBe('tilt');

    // Phone / tablet opened with keyboard Enter/Space -> standard
    expect(
      resolveAutoSteeringMode({
        savedPref: 'auto',
        capabilities: phoneCaps,
        tiltStatus: 'inactive',
        openSource: 'keyboard',
      }),
    ).toBe('standard');

    // Desktop -> standard
    expect(
      resolveAutoSteeringMode({
        savedPref: 'auto',
        capabilities: desktopCaps,
        tiltStatus: 'inactive',
        openSource: 'pointer',
      }),
    ).toBe('standard');

    // Hybrid touch laptop / iPad with Magic Keyboard -> standard
    expect(
      resolveAutoSteeringMode({
        savedPref: 'auto',
        capabilities: hybridCaps,
        tiltStatus: 'inactive',
        openSource: 'pointer',
      }),
    ).toBe('standard');

    // Phone over plain HTTP (insecure) or missing motion APIs -> standard
    expect(
      resolveAutoSteeringMode({
        savedPref: 'auto',
        capabilities: phoneCaps,
        tiltStatus: 'insecure',
        openSource: 'pointer',
      }),
    ).toBe('standard');
    expect(
      resolveAutoSteeringMode({
        savedPref: 'auto',
        capabilities: phoneCaps,
        tiltStatus: 'unsupported',
        openSource: 'pointer',
      }),
    ).toBe('standard');
    expect(
      resolveAutoSteeringMode({
        savedPref: 'auto',
        capabilities: { ...phoneCaps, definitivelyNoTilt: true },
        tiltStatus: 'inactive',
        openSource: 'pointer',
      }),
    ).toBe('standard');

    // Denied or no-sensor -> standard
    expect(
      resolveAutoSteeringMode({
        savedPref: 'auto',
        capabilities: phoneCaps,
        tiltStatus: 'denied',
        openSource: 'pointer',
      }),
    ).toBe('standard');
    expect(
      resolveAutoSteeringMode({
        savedPref: 'auto',
        capabilities: phoneCaps,
        tiltStatus: 'no-sensor',
        openSource: 'pointer',
      }),
    ).toBe('standard');

    // Unknown non-touch device -> standard
    expect(
      resolveAutoSteeringMode({
        savedPref: 'auto',
        capabilities: unknownCaps,
        tiltStatus: 'inactive',
        openSource: 'pointer',
      }),
    ).toBe('standard');
  });
});
