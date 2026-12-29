import { describe, expect, it, vi } from 'vitest';
import type { InputEventTarget, TiltControlStatus } from '../../core/input';
import type { DeviceInputCapabilities } from '../hudFormatting';
import {
  AutoTiltController,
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

function createMockGestureTarget() {
  const listeners = new Map<string, Set<(ev: unknown) => void>>();
  const target: InputEventTarget & {
    dispatch(type: string, ev?: unknown): void;
    listenerCount(type: string): number;
  } = {
    addEventListener(type: string, listener: (event: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string, ev?: unknown) {
      for (const fn of Array.from(listeners.get(type) ?? [])) {
        fn(ev);
      }
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
  return target;
}

describe('AutoTiltController', () => {
  it('retries on touchend when initial open-book gesture loses user gesture without saving standard', async () => {
    const gestureTarget = createMockGestureTarget();
    let tiltEnabled = false;
    let tiltStatus: TiltControlStatus = 'inactive';
    let gestureBlocked = false;
    const onPersistStandard = vi.fn();
    const disableTilt = vi.fn(() => {
      tiltEnabled = false;
      tiltStatus = 'inactive';
      gestureBlocked = false;
    });
    const enableTilt = vi
      .fn<() => Promise<TiltControlStatus>>()
      .mockImplementationOnce(async () => {
        tiltStatus = 'denied';
        gestureBlocked = true;
        return 'denied';
      })
      .mockImplementationOnce(async () => {
        tiltEnabled = true;
        tiltStatus = 'waiting';
        gestureBlocked = false;
        return 'waiting';
      });

    const controller = new AutoTiltController({
      capabilities: phoneCaps,
      getSavedPref: () => 'auto',
      onPersistStandard,
      isTiltEnabled: () => tiltEnabled,
      getTiltStatus: () => tiltStatus,
      isPermissionGestureBlocked: () => gestureBlocked,
      enableTilt,
      disableTilt,
      gestureTarget,
    });

    controller.attemptOnOpenBook('pointer');
    await Promise.resolve();
    await Promise.resolve();

    expect(enableTilt).toHaveBeenCalledTimes(1);
    expect(onPersistStandard).not.toHaveBeenCalled();
    expect(disableTilt).toHaveBeenCalledTimes(1);
    expect(controller.isRetryPending).toBe(true);
    expect(gestureTarget.listenerCount('touchend')).toBe(1);
    expect(gestureTarget.listenerCount('click')).toBe(1);

    gestureTarget.dispatch('touchend');
    await Promise.resolve();
    await Promise.resolve();

    expect(enableTilt).toHaveBeenCalledTimes(2);
    expect(tiltEnabled).toBe(true);
    expect(controller.isRetryPending).toBe(false);
    expect(gestureTarget.listenerCount('touchend')).toBe(0);
    expect(gestureTarget.listenerCount('click')).toBe(0);
    controller.dispose();
  });

  it('falls back to the next valid click when touchend is also gesture-blocked and ignores settings/dev-dock clicks', async () => {
    const gestureTarget = createMockGestureTarget();
    let tiltEnabled = false;
    let tiltStatus: TiltControlStatus = 'inactive';
    let gestureBlocked = false;
    const onPersistStandard = vi.fn();
    const disableTilt = vi.fn(() => {
      tiltEnabled = false;
      tiltStatus = 'inactive';
      gestureBlocked = false;
    });
    const enableTilt = vi
      .fn<() => Promise<TiltControlStatus>>()
      .mockImplementationOnce(async () => {
        tiltStatus = 'denied';
        gestureBlocked = true;
        return 'denied';
      })
      .mockImplementationOnce(async () => {
        tiltStatus = 'denied';
        gestureBlocked = true;
        return 'denied';
      })
      .mockImplementationOnce(async () => {
        tiltEnabled = true;
        tiltStatus = 'waiting';
        gestureBlocked = false;
        return 'waiting';
      });

    const controller = new AutoTiltController({
      capabilities: phoneCaps,
      getSavedPref: () => 'auto',
      onPersistStandard,
      isTiltEnabled: () => tiltEnabled,
      getTiltStatus: () => tiltStatus,
      isPermissionGestureBlocked: () => gestureBlocked,
      enableTilt,
      disableTilt,
      gestureTarget,
      shouldIgnoreClickTarget: (t) =>
        Boolean((t as { ignored?: boolean } | undefined)?.ignored),
    });

    controller.attemptOnOpenBook('pointer');
    await Promise.resolve();
    await Promise.resolve();

    gestureTarget.dispatch('touchend');
    await Promise.resolve();
    await Promise.resolve();

    expect(enableTilt).toHaveBeenCalledTimes(2);
    expect(controller.isRetryPending).toBe(true);
    expect(gestureTarget.listenerCount('touchend')).toBe(0);
    expect(gestureTarget.listenerCount('click')).toBe(1);

    // Ignored click inside settings/dev-dock does not consume retry
    gestureTarget.dispatch('click', { target: { ignored: true } });
    expect(enableTilt).toHaveBeenCalledTimes(2);
    expect(controller.isRetryPending).toBe(true);

    // Next valid click activates tilt
    gestureTarget.dispatch('click', { target: { ignored: false } });
    await Promise.resolve();
    await Promise.resolve();

    expect(enableTilt).toHaveBeenCalledTimes(3);
    expect(onPersistStandard).not.toHaveBeenCalled();
    expect(tiltEnabled).toBe(true);
    expect(controller.isRetryPending).toBe(false);
    expect(gestureTarget.listenerCount('click')).toBe(0);
    controller.dispose();
  });

  it('persists standard and disarms retries on explicit user denial', async () => {
    const gestureTarget = createMockGestureTarget();
    let tiltStatus: TiltControlStatus = 'inactive';
    const onPersistStandard = vi.fn();
    const disableTilt = vi.fn(() => {
      tiltStatus = 'inactive';
    });
    const enableTilt = vi.fn<() => Promise<TiltControlStatus>>(async () => {
      tiltStatus = 'denied';
      return 'denied';
    });

    const controller = new AutoTiltController({
      capabilities: phoneCaps,
      getSavedPref: () => 'auto',
      onPersistStandard,
      isTiltEnabled: () => false,
      getTiltStatus: () => tiltStatus,
      isPermissionGestureBlocked: () => false,
      enableTilt,
      disableTilt,
      gestureTarget,
    });

    controller.attemptOnOpenBook('pointer');
    await Promise.resolve();
    await Promise.resolve();

    expect(onPersistStandard).toHaveBeenCalledTimes(1);
    expect(disableTilt).toHaveBeenCalledTimes(1);
    expect(controller.isAutoActivated).toBe(false);
    expect(controller.isRetryPending).toBe(false);
    expect(gestureTarget.listenerCount('touchend')).toBe(0);
    expect(gestureTarget.listenerCount('click')).toBe(0);
    controller.dispose();
  });

  it('cleans up retry listeners on cancelAutoTilt, reset, and dispose', async () => {
    const gestureTarget = createMockGestureTarget();
    const createController = () =>
      new AutoTiltController({
        capabilities: phoneCaps,
        getSavedPref: () => 'auto',
        onPersistStandard: vi.fn(),
        isTiltEnabled: () => false,
        getTiltStatus: () => 'inactive',
        isPermissionGestureBlocked: () => true,
        enableTilt: async () => 'denied',
        disableTilt: vi.fn(),
        gestureTarget,
      });

    const c1 = createController();
    c1.attemptOnOpenBook('pointer');
    await Promise.resolve();
    await Promise.resolve();
    expect(gestureTarget.listenerCount('touchend')).toBe(1);
    expect(gestureTarget.listenerCount('click')).toBe(1);
    c1.cancelAutoTilt();
    expect(gestureTarget.listenerCount('touchend')).toBe(0);
    expect(gestureTarget.listenerCount('click')).toBe(0);

    c1.reset();
    c1.attemptOnOpenBook('pointer');
    await Promise.resolve();
    await Promise.resolve();
    expect(gestureTarget.listenerCount('click')).toBe(1);
    c1.reset();
    expect(gestureTarget.listenerCount('touchend')).toBe(0);
    expect(gestureTarget.listenerCount('click')).toBe(0);

    c1.attemptOnOpenBook('pointer');
    await Promise.resolve();
    await Promise.resolve();
    expect(gestureTarget.listenerCount('click')).toBe(1);
    c1.dispose();
    expect(gestureTarget.listenerCount('touchend')).toBe(0);
    expect(gestureTarget.listenerCount('click')).toBe(0);
  });
});
