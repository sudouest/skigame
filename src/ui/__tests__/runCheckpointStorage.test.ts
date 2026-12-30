import { describe, expect, it, vi } from 'vitest';
import { FIXED_DT } from '../../core/fixedLoop';
import { createMutablePlayerIntent } from '../../sim/contracts';
import { SkiSimulation } from '../../sim/skiSimulation';
import { clearAllSavedState } from '../devPanel';
import {
  clearSavedRunCheckpoint,
  isSavedCheckpointResumable,
  readSavedRunCheckpoint,
  RUN_CHECKPOINT_STORAGE_KEY,
  RunCheckpointPersistenceController,
  writeSavedRunCheckpoint,
} from '../runCheckpointStorage';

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

function createFakeScheduler() {
  let nextId = 1;
  const pending = new Map<number, () => void>();
  return {
    pending,
    schedule: vi.fn((cb: () => void) => {
      const id = nextId++;
      pending.set(id, cb);
      return id;
    }),
    cancel: vi.fn((id: number) => {
      pending.delete(id);
    }),
    runNext() {
      const first = pending.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      pending.delete(id);
      cb();
      return true;
    },
  };
}

function createSampleCheckpoint() {
  const sim = new SkiSimulation({ seed: 2026, gameMode: 'campaign', campaignLevel: 2 });
  const cp = sim.getLatestCheckpoint()!;
  sim.dispose();
  return cp;
}

describe('runCheckpointStorage', () => {
  it('round-trips valid checkpoints and rejects corrupt, oversized, schema-mismatched, or throwing storage', () => {
    const storage = createMemoryStorage();
    const cp = createSampleCheckpoint();

    expect(readSavedRunCheckpoint(storage)).toBeNull();
    expect(writeSavedRunCheckpoint(cp, storage)).toBe(true);
    expect(readSavedRunCheckpoint(storage)).toEqual(cp);

    clearSavedRunCheckpoint(storage);
    expect(storage.getItem(RUN_CHECKPOINT_STORAGE_KEY)).toBeNull();
    expect(readSavedRunCheckpoint(storage)).toBeNull();

    storage.setItem(RUN_CHECKPOINT_STORAGE_KEY, '{not valid json');
    expect(readSavedRunCheckpoint(storage)).toBeNull();

    storage.setItem(RUN_CHECKPOINT_STORAGE_KEY, 'x'.repeat(65 * 1024));
    expect(readSavedRunCheckpoint(storage)).toBeNull();

    storage.setItem(
      RUN_CHECKPOINT_STORAGE_KEY,
      JSON.stringify({ ...cp, schemaVersion: cp.schemaVersion + 1 }),
    );
    expect(readSavedRunCheckpoint(storage)).toBeNull();

    expect(writeSavedRunCheckpoint(cp, null)).toBe(false);
    expect(readSavedRunCheckpoint(null)).toBeNull();
    expect(() => clearSavedRunCheckpoint(null)).not.toThrow();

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
    expect(readSavedRunCheckpoint(throwingStorage)).toBeNull();
    // writeSavedRunCheckpoint delegates to safeSetStorageItem, which swallows quota errors without throwing
    expect(() => writeSavedRunCheckpoint(cp, throwingStorage)).not.toThrow();
    expect(() => clearSavedRunCheckpoint(throwingStorage)).not.toThrow();
  });

  it('clears skigame:runCheckpoint inside clearAllSavedState', () => {
    const storage = createMemoryStorage();
    const cp = createSampleCheckpoint();
    expect(writeSavedRunCheckpoint(cp, storage)).toBe(true);
    expect(storage.getItem(RUN_CHECKPOINT_STORAGE_KEY)).not.toBeNull();

    clearAllSavedState(storage);
    expect(storage.getItem(RUN_CHECKPOINT_STORAGE_KEY)).toBeNull();
  });

  it('allows any valid campaign chapter and endless mode while rejecting non-normal forkMode and sunset mode', () => {
    const campaignCp = createSampleCheckpoint(); // level 2, forkMode normal
    expect(isSavedCheckpointResumable(campaignCp, 1, false)).toBe(true);
    expect(isSavedCheckpointResumable(campaignCp, 2, false)).toBe(true);
    expect(isSavedCheckpointResumable(campaignCp, 1, true)).toBe(true);

    const lockForkCp = {
      ...campaignCp,
      world: { ...campaignCp.world, forkMode: 'lock' as const },
    };
    expect(isSavedCheckpointResumable(lockForkCp, 12, true)).toBe(false);

    const sim = new SkiSimulation({ seed: 300, gameMode: 'endless' });
    const endlessCp = sim.getLatestCheckpoint()!;
    sim.dispose();
    expect(isSavedCheckpointResumable(endlessCp, 1, false)).toBe(true);

    const sunsetCp = { ...endlessCp, gameMode: 'sunset' as const };
    expect(isSavedCheckpointResumable(sunsetCp, 12, true)).toBe(false);
  });

  it('coordinates boot hydration, deferred idle coalescing, lifecycle flushes, non-normal resets, and restore failure clearing', () => {
    const storage = createMemoryStorage();
    const scheduler = createFakeScheduler();
    const initialCp = createSampleCheckpoint();
    writeSavedRunCheckpoint(initialCp, storage);

    let seq = 1;
    let currentCp = initialCp;
    let canPersist = true;
    const setItemSpy = vi.spyOn(storage, 'setItem');

    const ctrl = new RunCheckpointPersistenceController({
      getCheckpointSequence: () => seq,
      getLatestCheckpoint: () => currentCp,
      canPersistCurrentRun: () => canPersist,
      isResumable: (cp) => isSavedCheckpointResumable(cp, 2, false),
      storage,
      scheduleIdle: scheduler.schedule,
      cancelIdle: scheduler.cancel,
    });

    // Boot hydrates saved checkpoint without rewriting storage
    expect(ctrl.hasResumableSavedRun()).toBe(true);
    expect(ctrl.getSavedCheckpoint()).toEqual(initialCp);
    expect(setItemSpy).not.toHaveBeenCalled();

    // Cover/menu polling before run start does not schedule or persist
    seq = 2;
    ctrl.poll();
    expect(scheduler.schedule).not.toHaveBeenCalled();
    expect(setItemSpy).not.toHaveBeenCalled();

    // Starting a run schedules deferred flush even if sequence is unchanged (superseding prior save)
    ctrl.onRunStarted();
    expect(scheduler.schedule).toHaveBeenCalledTimes(1);
    expect(setItemSpy).not.toHaveBeenCalled();

    // Coalesces multiple rapid polls into the single pending idle callback
    seq = 3;
    currentCp = { ...initialCp, sequence: 3, score: 150 };
    ctrl.poll();
    seq = 4;
    currentCp = { ...initialCp, sequence: 4, score: 300 };
    ctrl.poll();
    expect(scheduler.schedule).toHaveBeenCalledTimes(1);

    // Executing idle flush writes the latest checkpoint once
    expect(scheduler.runNext()).toBe(true);
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(readSavedRunCheckpoint(storage)?.score).toBe(300);

    // Repeated flushNow() is idempotent when clean
    ctrl.flushNow();
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    // Pending idle write is cancelled and written synchronously on flushNow()
    seq = 5;
    currentCp = { ...initialCp, sequence: 5, score: 450 };
    ctrl.poll();
    expect(scheduler.pending.size).toBe(1);
    ctrl.flushNow();
    expect(scheduler.cancel).toHaveBeenCalledTimes(1);
    expect(scheduler.pending.size).toBe(0);
    expect(readSavedRunCheckpoint(storage)?.score).toBe(450);

    // Non-normal reset pauses persistence without wiping the saved normal run
    ctrl.onNonNormalReset();
    seq = 6;
    currentCp = { ...initialCp, sequence: 6, score: 9999 };
    ctrl.poll();
    ctrl.flushNow();
    expect(readSavedRunCheckpoint(storage)?.score).toBe(450);

    // Restoring from saved run resumes tracking at current sequence without immediate rewrite
    const savedBeforeRestore = ctrl.getSavedCheckpoint()!;
    ctrl.onRestoredFromSavedRun(savedBeforeRestore);
    ctrl.flushNow();
    expect(setItemSpy).toHaveBeenCalledTimes(2);

    // dispose() flushes any pending new checkpoint before marking disposed
    seq = 7;
    currentCp = { ...initialCp, sequence: 7, score: 600 };
    ctrl.poll();
    ctrl.dispose();
    expect(readSavedRunCheckpoint(storage)?.score).toBe(600);

    // Failed restore and run-end clear storage cleanly
    const ctrl2 = new RunCheckpointPersistenceController({
      getCheckpointSequence: () => seq,
      getLatestCheckpoint: () => currentCp,
      canPersistCurrentRun: () => canPersist,
      isResumable: () => true,
      storage,
      scheduleIdle: scheduler.schedule,
      cancelIdle: scheduler.cancel,
    });
    expect(ctrl2.hasResumableSavedRun()).toBe(true);
    ctrl2.onRestoreFailed();
    expect(ctrl2.hasResumableSavedRun()).toBe(false);
    expect(storage.getItem(RUN_CHECKPOINT_STORAGE_KEY)).toBeNull();

    // Non-persistable run start cancels tracking and skips writes
    canPersist = false;
    ctrl2.onRunStarted();
    ctrl2.flushNow();
    expect(storage.getItem(RUN_CHECKPOINT_STORAGE_KEY)).toBeNull();
    ctrl2.dispose();
  });

  it('round-trips a live SkiSimulation fork checkpoint through storage into a fresh simulation', () => {
    const storage = createMemoryStorage();
    const scheduler = createFakeScheduler();
    const sim = new SkiSimulation({
      seed: 4242,
      skierId: 'skier_gnome',
      gameMode: 'campaign',
      campaignLevel: 1,
    });
    const ctrl = new RunCheckpointPersistenceController({
      getCheckpointSequence: () => sim.getCheckpointSequence(),
      getLatestCheckpoint: () => sim.getLatestCheckpoint(),
      canPersistCurrentRun: () => sim.getForkMode() === 'normal' && !sim.getState().gameOver,
      isResumable: (cp) => isSavedCheckpointResumable(cp, 1, false),
      storage,
      scheduleIdle: scheduler.schedule,
      cancelIdle: scheduler.cancel,
    });

    ctrl.onRunStarted();
    const intent = createMutablePlayerIntent();
    intent.pushOff = true;
    intent.pushOffPower = 0.85;
    sim.savePreviousPoses();
    sim.step(FIXED_DT, intent);
    intent.pushOff = false;

    let enteredFork = false;
    sim.eventBus.on('FORK_ENTERED', () => {
      enteredFork = true;
    });

    for (let tick = 0; tick < 8000 && !enteredFork; tick++) {
      const st = sim.getState();
      const seg = st.trailWindow.curr;
      const safeX = seg.sampleSafeX(Math.min(seg.length, st.surfaceSample.s + 12));
      const err = safeX - st.surfaceSample.x;
      intent.steer = Math.max(-1, Math.min(1, err * 0.14));
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      ctrl.poll();
    }

    expect(enteredFork).toBe(true);
    ctrl.flushNow();

    const persisted = readSavedRunCheckpoint(storage);
    expect(persisted).not.toBeNull();
    expect(persisted!.kind).toBe('fork');
    expect(persisted!.skierId).toBe('skier_gnome');

    const restoredSim = new SkiSimulation({ seed: 99, gameMode: 'endless' });
    expect(restoredSim.restoreFromCheckpoint(persisted!)).toBe(true);
    expect(restoredSim.getState().gameMode).toBe('campaign');
    expect(restoredSim.getState().skierId).toBe('skier_gnome');
    expect(restoredSim.getState().pushOff.ready).toBe(true);
    expect(restoredSim.getState().score).toBe(persisted!.score);

    ctrl.dispose();
    restoredSim.dispose();
    sim.dispose();
  });
});
