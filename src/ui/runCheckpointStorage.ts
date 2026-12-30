import { validateRunCheckpoint, type RunCheckpoint } from '../sim/contracts';
import { CAMPAIGN_LEVEL_COUNT } from '../content/campaignLevels';
import { isChapterUnlocked } from './campaignProgress';
import { RUN_CHECKPOINT_STORAGE_KEY } from './runCheckpointPeek';
import {
  getDefaultStorage,
  safeGetStorageItem,
  safeRemoveStorageItem,
  safeSetStorageItem,
  type StorageReader,
  type StorageRemover,
  type StorageWriter,
} from './storageUtils';

export { RUN_CHECKPOINT_STORAGE_KEY };
const MAX_STORED_CHECKPOINT_CHARS = 64 * 1024;
const IDLE_FLUSH_TIMEOUT_MS = 1500;

interface IdleCallbackGlobal {
  requestIdleCallback?: (cb: () => void, options?: { timeout?: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
}

function defaultScheduleIdle(cb: () => void): number {
  const host = globalThis as unknown as IdleCallbackGlobal;
  if (typeof host.requestIdleCallback === 'function') {
    return host.requestIdleCallback(cb, { timeout: IDLE_FLUSH_TIMEOUT_MS });
  }
  return Number(setTimeout(cb, 0));
}

function defaultCancelIdle(handle: number): void {
  const host = globalThis as unknown as IdleCallbackGlobal;
  if (typeof host.cancelIdleCallback === 'function') {
    host.cancelIdleCallback(handle);
    return;
  }
  clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
}

/**
 * Reads and validates the persisted `RunCheckpoint` from storage, returning `null`
 * if unset, oversized, malformed, schema-incompatible, or if storage throws.
 */
export function readSavedRunCheckpoint(
  storage: StorageReader | null = getDefaultStorage(),
): RunCheckpoint | null {
  const raw = safeGetStorageItem(RUN_CHECKPOINT_STORAGE_KEY, storage);
  if (!raw || raw.length > MAX_STORED_CHECKPOINT_CHARS) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return validateRunCheckpoint(parsed);
  } catch {
    return null;
  }
}

/**
 * Validates and persists a `RunCheckpoint` to storage. Returns `true` when written cleanly.
 */
export function writeSavedRunCheckpoint(
  checkpoint: RunCheckpoint,
  storage: StorageWriter | null = getDefaultStorage(),
): boolean {
  const validated = validateRunCheckpoint(checkpoint);
  if (!validated || !storage) {
    return false;
  }
  try {
    const serialized = JSON.stringify(validated);
    if (serialized.length > MAX_STORED_CHECKPOINT_CHARS) {
      return false;
    }
    safeSetStorageItem(RUN_CHECKPOINT_STORAGE_KEY, serialized, storage);
    return true;
  } catch {
    return false;
  }
}

/**
 * Removes any persisted `RunCheckpoint` from storage (ignoring storage errors).
 */
export function clearSavedRunCheckpoint(
  storage: StorageRemover | null = getDefaultStorage(),
): void {
  safeRemoveStorageItem(RUN_CHECKPOINT_STORAGE_KEY, storage);
}

/**
 * Checks whether a persisted checkpoint is eligible to be offered as "Continue Run"
 * on the Main Menu under the player's current chapter unlock state.
 */
export function isSavedCheckpointResumable(
  checkpoint: RunCheckpoint,
  highestUnlockedChapter = CAMPAIGN_LEVEL_COUNT,
  unlockAll = true,
): boolean {
  if (checkpoint.world.forkMode !== 'normal') {
    return false;
  }
  if (checkpoint.campaign.active) {
    return isChapterUnlocked(checkpoint.campaign.levelNumber, highestUnlockedChapter, unlockAll);
  }
  return checkpoint.gameMode === 'endless';
}

export interface RunCheckpointPersistenceDeps {
  readonly getCheckpointSequence: () => number;
  readonly getLatestCheckpoint: () => RunCheckpoint | null;
  readonly canPersistCurrentRun: () => boolean;
  readonly isResumable: (cp: RunCheckpoint) => boolean;
  readonly storage?: (StorageReader & StorageWriter & StorageRemover) | null;
  readonly scheduleIdle?: (cb: () => void) => number;
  readonly cancelIdle?: (handle: number) => void;
}

/**
 * Coordinates deferred idle persistence of latched `RunCheckpoint` snapshots during active
 * runs and synchronous flushes on pause, backgrounding, menu exit, and teardown.
 * Hot-path `poll()` performs a single integer sequence comparison with zero heap allocations.
 */
export class RunCheckpointPersistenceController {
  private readonly deps: RunCheckpointPersistenceDeps;
  private readonly storage: (StorageReader & StorageWriter & StorageRemover) | null;
  private readonly scheduleIdle: (cb: () => void) => number;
  private readonly cancelIdle: (handle: number) => void;

  private savedCheckpoint: RunCheckpoint | null;
  private lastObservedSeq: number;
  private lastPersistedSeq: number;
  private runActive = false;
  private flushHandle: number | null = null;
  private disposed = false;

  private readonly onIdleFlush = (): void => {
    this.flushHandle = null;
    this.flushNow();
  };

  constructor(deps: RunCheckpointPersistenceDeps) {
    this.deps = deps;
    this.storage = deps.storage === undefined ? getDefaultStorage() : deps.storage;
    this.scheduleIdle = deps.scheduleIdle ?? defaultScheduleIdle;
    this.cancelIdle = deps.cancelIdle ?? defaultCancelIdle;
    this.savedCheckpoint = readSavedRunCheckpoint(this.storage);
    const seq = deps.getCheckpointSequence();
    this.lastObservedSeq = seq;
    this.lastPersistedSeq = seq;
  }

  getSavedCheckpoint(): RunCheckpoint | null {
    if (!this.savedCheckpoint) return null;
    return this.deps.isResumable(this.savedCheckpoint) ? this.savedCheckpoint : null;
  }

  hasResumableSavedRun(): boolean {
    return this.getSavedCheckpoint() !== null;
  }

  onRunStarted(): void {
    if (this.disposed) return;
    if (this.deps.canPersistCurrentRun()) {
      this.runActive = true;
      this.lastObservedSeq = this.deps.getCheckpointSequence();
      // Force initial checkpoint write so a newly started run supersedes any prior save
      // even when reusing the boot Chapter 1 world (sequence === 1).
      this.lastPersistedSeq = this.lastObservedSeq - 1;
      this.scheduleDeferredFlush();
    } else {
      this.cancelPendingFlush();
      this.runActive = false;
      const seq = this.deps.getCheckpointSequence();
      this.lastObservedSeq = seq;
      this.lastPersistedSeq = seq;
    }
  }

  onRestoredFromSavedRun(restoredCheckpoint: RunCheckpoint): void {
    this.cancelPendingFlush();
    this.runActive = true;
    this.savedCheckpoint = restoredCheckpoint;
    const seq = this.deps.getCheckpointSequence();
    this.lastObservedSeq = seq;
    this.lastPersistedSeq = seq;
  }

  onRestoreFailed(): void {
    this.clearSavedRun();
  }

  onRunEndedOrCleared(): void {
    this.clearSavedRun();
  }

  onNonNormalReset(): void {
    this.cancelPendingFlush();
    this.runActive = false;
    const seq = this.deps.getCheckpointSequence();
    this.lastObservedSeq = seq;
    this.lastPersistedSeq = seq;
  }

  poll(): void {
    if (!this.runActive || this.disposed) return;
    const seq = this.deps.getCheckpointSequence();
    if (seq === this.lastObservedSeq) return;
    this.lastObservedSeq = seq;
    if (!this.deps.canPersistCurrentRun()) {
      this.lastPersistedSeq = seq;
      return;
    }
    this.scheduleDeferredFlush();
  }

  flushNow(): void {
    if (this.disposed) return;
    this.cancelPendingFlush();
    if (!this.runActive) return;
    const seq = this.deps.getCheckpointSequence();
    this.lastObservedSeq = seq;
    if (seq === this.lastPersistedSeq) return;
    if (!this.deps.canPersistCurrentRun()) {
      this.lastPersistedSeq = seq;
      return;
    }
    const cp = this.deps.getLatestCheckpoint();
    if (!cp) {
      this.lastPersistedSeq = seq;
      return;
    }
    this.savedCheckpoint = cp;
    writeSavedRunCheckpoint(cp, this.storage);
    this.lastPersistedSeq = seq;
  }

  clearSavedRun(): void {
    this.cancelPendingFlush();
    this.runActive = false;
    this.savedCheckpoint = null;
    const seq = this.deps.getCheckpointSequence();
    this.lastObservedSeq = seq;
    this.lastPersistedSeq = seq;
    clearSavedRunCheckpoint(this.storage);
  }

  dispose(): void {
    if (this.disposed) return;
    this.flushNow();
    this.disposed = true;
    this.cancelPendingFlush();
  }

  private scheduleDeferredFlush(): void {
    if (this.flushHandle !== null || this.disposed) return;
    this.flushHandle = this.scheduleIdle(this.onIdleFlush);
  }

  private cancelPendingFlush(): void {
    if (this.flushHandle === null) return;
    const handle = this.flushHandle;
    this.flushHandle = null;
    this.cancelIdle(handle);
  }
}
