export interface WakeLockSentinelLike {
  readonly released?: boolean;
  release(): Promise<void>;
  addEventListener?(type: 'release', listener: () => void): void;
  removeEventListener?(type: 'release', listener: () => void): void;
}

export interface WakeLockLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

export interface WakeLockNavigatorLike {
  readonly wakeLock?: WakeLockLike;
}

export interface WakeLockDocumentLike {
  readonly hidden?: boolean;
  addEventListener?(type: 'visibilitychange', listener: () => void): void;
  removeEventListener?(type: 'visibilitychange', listener: () => void): void;
}

export interface ScreenWakeLockOptions {
  readonly navigator?: WakeLockNavigatorLike | null;
  readonly document?: WakeLockDocumentLike | null;
}

/**
 * Manages the standard Screen Wake Lock API (`navigator.wakeLock.request('screen')`)
 * via dependency-injected browser capabilities so screens remain awake during active
 * runs and release cleanly on pause, game over, backgrounding, or disposal.
 */
export class ScreenWakeLock {
  private readonly nav: WakeLockNavigatorLike | null;
  private readonly doc: WakeLockDocumentLike | null;
  private sentinel: WakeLockSentinelLike | null = null;
  private desired = false;
  private disposed = false;
  private generation = 0;
  private inFlightGen = 0;

  constructor(options: ScreenWakeLockOptions = {}) {
    this.nav = options.navigator ?? null;
    this.doc = options.document ?? null;
    if (this.doc && typeof this.doc.addEventListener === 'function') {
      this.doc.addEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  get isSupported(): boolean {
    return Boolean(this.nav?.wakeLock && typeof this.nav.wakeLock.request === 'function');
  }

  get isActive(): boolean {
    return Boolean(this.sentinel && !this.sentinel.released);
  }

  get isDesired(): boolean {
    return this.desired;
  }

  acquire(): void {
    if (this.disposed) return;
    this.desired = true;
    this.requestLock();
  }

  release(): void {
    this.desired = false;
    this.releaseActiveSentinel();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.desired = false;
    this.releaseActiveSentinel();
    if (this.doc && typeof this.doc.removeEventListener === 'function') {
      this.doc.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  private requestLock(): void {
    if (this.disposed || !this.desired || !this.isSupported || this.doc?.hidden) {
      return;
    }
    if (this.sentinel && !this.sentinel.released) {
      return;
    }
    if (this.inFlightGen === this.generation && this.inFlightGen !== 0) {
      return;
    }
    const wakeLock = this.nav?.wakeLock;
    if (!wakeLock) return;

    const gen = ++this.generation;
    this.inFlightGen = gen;

    try {
      // Call wakeLock.request synchronously to preserve click/tap user activation.
      const requestPromise = wakeLock.request('screen');
      Promise.resolve(requestPromise).then(
        (sentinel) => {
          if (this.inFlightGen === gen) {
            this.inFlightGen = 0;
          }
          if (
            this.disposed ||
            !this.desired ||
            gen !== this.generation ||
            this.doc?.hidden
          ) {
            try {
              void Promise.resolve(sentinel.release()).catch(() => {});
            } catch {
              // Ignore synchronous release errors on superseded wake locks
            }
            return;
          }
          this.sentinel = sentinel;
          sentinel.addEventListener?.('release', this.onSentinelRelease);
        },
        () => {
          if (this.inFlightGen === gen) {
            this.inFlightGen = 0;
          }
        },
      );
    } catch {
      if (this.inFlightGen === gen) {
        this.inFlightGen = 0;
      }
    }
  }

  private releaseActiveSentinel(): void {
    this.generation++;
    this.inFlightGen = 0;
    const active = this.sentinel;
    this.sentinel = null;
    if (active) {
      active.removeEventListener?.('release', this.onSentinelRelease);
      if (!active.released) {
        try {
          void Promise.resolve(active.release()).catch(() => {});
        } catch {
          // Ignore synchronous release errors
        }
      }
    }
  }

  private readonly onSentinelRelease = (): void => {
    const active = this.sentinel;
    this.sentinel = null;
    active?.removeEventListener?.('release', this.onSentinelRelease);
  };

  private readonly onVisibilityChange = (): void => {
    if (this.disposed) return;
    if (this.doc?.hidden) {
      // Release while backgrounded while preserving desired state for resume on return
      this.releaseActiveSentinel();
    } else if (this.desired) {
      this.requestLock();
    }
  };
}
