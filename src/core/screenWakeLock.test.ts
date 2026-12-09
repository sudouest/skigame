import { describe, expect, it } from 'vitest';
import {
  ScreenWakeLock,
  type WakeLockDocumentLike,
  type WakeLockNavigatorLike,
  type WakeLockSentinelLike,
} from './screenWakeLock';

class MockWakeLockSentinel implements WakeLockSentinelLike {
  released = false;
  releaseCalls = 0;
  readonly releaseListeners = new Set<() => void>();

  release(): Promise<void> {
    this.releaseCalls++;
    this.released = true;
    return Promise.resolve();
  }

  addEventListener(type: 'release', listener: () => void): void {
    if (type === 'release') {
      this.releaseListeners.add(listener);
    }
  }

  removeEventListener(type: 'release', listener: () => void): void {
    if (type === 'release') {
      this.releaseListeners.delete(listener);
    }
  }

  triggerOsRelease(): void {
    this.released = true;
    for (const listener of Array.from(this.releaseListeners)) {
      listener();
    }
  }
}

class MockWakeLockDocument implements WakeLockDocumentLike {
  hidden = false;
  readonly visibilityListeners = new Set<() => void>();

  addEventListener(type: 'visibilitychange', listener: () => void): void {
    if (type === 'visibilitychange') {
      this.visibilityListeners.add(listener);
    }
  }

  removeEventListener(type: 'visibilitychange', listener: () => void): void {
    if (type === 'visibilitychange') {
      this.visibilityListeners.delete(listener);
    }
  }

  setHidden(nextHidden: boolean): void {
    this.hidden = nextHidden;
    for (const listener of Array.from(this.visibilityListeners)) {
      listener();
    }
  }
}

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('ScreenWakeLock', () => {
  it('no-ops gracefully when navigator.wakeLock is missing', () => {
    const doc = new MockWakeLockDocument();
    const wakeLock = new ScreenWakeLock({ navigator: {}, document: doc });

    expect(wakeLock.isSupported).toBe(false);
    expect(wakeLock.isActive).toBe(false);
    expect(wakeLock.isDesired).toBe(false);

    expect(() => wakeLock.acquire()).not.toThrow();
    expect(wakeLock.isActive).toBe(false);
    expect(() => wakeLock.release()).not.toThrow();
    expect(() => wakeLock.dispose()).not.toThrow();
    expect(doc.visibilityListeners.size).toBe(0);
  });

  it('acquires screen wake lock synchronously, deduplicates acquire calls, and releases cleanly', async () => {
    const doc = new MockWakeLockDocument();
    const sentinels: MockWakeLockSentinel[] = [];
    let requestCalls = 0;
    const requestedTypes: string[] = [];

    const nav: WakeLockNavigatorLike = {
      wakeLock: {
        request(type: 'screen') {
          requestCalls++;
          requestedTypes.push(type);
          const s = new MockWakeLockSentinel();
          sentinels.push(s);
          return Promise.resolve(s);
        },
      },
    };

    const wakeLock = new ScreenWakeLock({ navigator: nav, document: doc });
    expect(wakeLock.isSupported).toBe(true);

    wakeLock.acquire();
    expect(requestCalls).toBe(1);
    expect(requestedTypes).toEqual(['screen']);
    expect(wakeLock.isDesired).toBe(true);

    // Duplicate acquire while request is pending should not issue another request
    wakeLock.acquire();
    expect(requestCalls).toBe(1);

    await flushMicrotasks();
    expect(wakeLock.isActive).toBe(true);
    expect(sentinels[0]!.releaseListeners.size).toBe(1);

    // Duplicate acquire while sentinel is active should not issue another request
    wakeLock.acquire();
    expect(requestCalls).toBe(1);

    wakeLock.release();
    expect(wakeLock.isDesired).toBe(false);
    expect(wakeLock.isActive).toBe(false);
    expect(sentinels[0]!.releaseCalls).toBe(1);
    expect(sentinels[0]!.releaseListeners.size).toBe(0);

    wakeLock.dispose();
    expect(doc.visibilityListeners.size).toBe(0);
  });

  it('releases a pending wake lock immediately if release() is called before request() resolves', async () => {
    const doc = new MockWakeLockDocument();
    const deferred = createDeferred<MockWakeLockSentinel>();
    const nav: WakeLockNavigatorLike = {
      wakeLock: {
        request() {
          return deferred.promise;
        },
      },
    };

    const wakeLock = new ScreenWakeLock({ navigator: nav, document: doc });
    wakeLock.acquire();
    wakeLock.release();

    const sentinel = new MockWakeLockSentinel();
    deferred.resolve(sentinel);
    await flushMicrotasks();

    expect(sentinel.releaseCalls).toBe(1);
    expect(wakeLock.isActive).toBe(false);
    expect(wakeLock.isDesired).toBe(false);
    expect(sentinel.releaseListeners.size).toBe(0);

    wakeLock.dispose();
  });

  it('releases while hidden and re-acquires on visibility restore only when still desired', async () => {
    const doc = new MockWakeLockDocument();
    const sentinels: MockWakeLockSentinel[] = [];
    let requestCalls = 0;
    const nav: WakeLockNavigatorLike = {
      wakeLock: {
        request() {
          requestCalls++;
          const s = new MockWakeLockSentinel();
          sentinels.push(s);
          return Promise.resolve(s);
        },
      },
    };

    const wakeLock = new ScreenWakeLock({ navigator: nav, document: doc });
    wakeLock.acquire();
    await flushMicrotasks();
    expect(requestCalls).toBe(1);
    expect(wakeLock.isActive).toBe(true);

    // Tab hidden releases active sentinel while preserving desired state
    doc.setHidden(true);
    expect(wakeLock.isActive).toBe(false);
    expect(wakeLock.isDesired).toBe(true);
    expect(sentinels[0]!.releaseCalls).toBe(1);

    // Returning to foreground re-acquires automatically
    doc.setHidden(false);
    expect(requestCalls).toBe(2);
    await flushMicrotasks();
    expect(wakeLock.isActive).toBe(true);

    // Calling release() while hidden prevents re-acquisition when becoming visible
    doc.setHidden(true);
    expect(sentinels[1]!.releaseCalls).toBe(1);
    wakeLock.release();
    expect(wakeLock.isDesired).toBe(false);
    doc.setHidden(false);
    expect(requestCalls).toBe(2);
    expect(wakeLock.isActive).toBe(false);

    // Calling acquire() while hidden defers request until document becomes visible
    doc.setHidden(true);
    wakeLock.acquire();
    expect(requestCalls).toBe(2);
    doc.setHidden(false);
    expect(requestCalls).toBe(3);
    await flushMicrotasks();
    expect(wakeLock.isActive).toBe(true);

    wakeLock.dispose();
  });

  it('clears active state on OS-initiated release without retry looping', async () => {
    const doc = new MockWakeLockDocument();
    const sentinel = new MockWakeLockSentinel();
    let requestCalls = 0;
    const nav: WakeLockNavigatorLike = {
      wakeLock: {
        request() {
          requestCalls++;
          return Promise.resolve(sentinel);
        },
      },
    };

    const wakeLock = new ScreenWakeLock({ navigator: nav, document: doc });
    wakeLock.acquire();
    await flushMicrotasks();
    expect(wakeLock.isActive).toBe(true);

    sentinel.triggerOsRelease();
    await flushMicrotasks();
    expect(wakeLock.isActive).toBe(false);
    expect(requestCalls).toBe(1);
    expect(sentinel.releaseListeners.size).toBe(0);

    wakeLock.dispose();
  });

  it('swallows rejected requests gracefully and allows retry on next acquire()', async () => {
    const doc = new MockWakeLockDocument();
    let shouldFail = true;
    let requestCalls = 0;
    const sentinel = new MockWakeLockSentinel();
    const nav: WakeLockNavigatorLike = {
      wakeLock: {
        request() {
          requestCalls++;
          if (shouldFail) {
            return Promise.reject(new Error('NotAllowedError'));
          }
          return Promise.resolve(sentinel);
        },
      },
    };

    const wakeLock = new ScreenWakeLock({ navigator: nav, document: doc });
    wakeLock.acquire();
    await flushMicrotasks();
    expect(requestCalls).toBe(1);
    expect(wakeLock.isActive).toBe(false);

    shouldFail = false;
    wakeLock.acquire();
    await flushMicrotasks();
    expect(requestCalls).toBe(2);
    expect(wakeLock.isActive).toBe(true);

    wakeLock.dispose();
  });

  it('releases active or pending lock on dispose() and ignores subsequent acquire()', async () => {
    const doc = new MockWakeLockDocument();
    const deferred = createDeferred<MockWakeLockSentinel>();
    let requestCalls = 0;
    const nav: WakeLockNavigatorLike = {
      wakeLock: {
        request() {
          requestCalls++;
          return deferred.promise;
        },
      },
    };

    const wakeLock = new ScreenWakeLock({ navigator: nav, document: doc });
    expect(doc.visibilityListeners.size).toBe(1);

    wakeLock.acquire();
    wakeLock.dispose();
    expect(doc.visibilityListeners.size).toBe(0);

    const pendingSentinel = new MockWakeLockSentinel();
    deferred.resolve(pendingSentinel);
    await flushMicrotasks();

    expect(pendingSentinel.releaseCalls).toBe(1);
    expect(wakeLock.isActive).toBe(false);
    expect(wakeLock.isDesired).toBe(false);

    wakeLock.acquire();
    expect(requestCalls).toBe(1);
  });
});
