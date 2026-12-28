import v8 from 'node:v8';
import vm from 'node:vm';

let cachedGc: (() => void) | null | undefined;

/**
 * Returns V8's `gc()` trigger in Node/Vitest, enabling `--expose_gc` dynamically via
 * `node:v8` when Node was launched without the flag. Returns `null` if unavailable.
 */
export function getForceGc(): (() => void) | null {
  if (cachedGc !== undefined) return cachedGc;

  const existing = (globalThis as { gc?: unknown }).gc;
  if (typeof existing === 'function') {
    cachedGc = existing as () => void;
    return cachedGc;
  }

  try {
    v8.setFlagsFromString('--expose_gc');
    const fn = vm.runInNewContext('gc') as unknown;
    cachedGc = typeof fn === 'function' ? (fn as () => void) : null;
  } catch {
    cachedGc = null;
  }
  return cachedGc;
}

/**
 * Runs multiple GC + macrotask turns so ECMAScript `ClearKeptObjects` releases WeakRefs
 * deterministically before sampling collection or `heapUsed`.
 */
export async function collectGarbageCycles(cycles = 3): Promise<boolean> {
  const gc = getForceGc();
  if (!gc) return false;

  const count = Math.max(1, Math.floor(cycles));
  for (let i = 0; i < count; i++) {
    gc();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
  gc();
  return true;
}

/**
 * Repeatedly runs GC + macrotask turns until `ref` is cleared (`deref() === undefined`)
 * or `maxCycles` attempts elapse.
 */
export async function waitForWeakRefCollected(
  ref: WeakRef<object>,
  maxCycles = 6,
): Promise<boolean> {
  const gc = getForceGc();
  if (!gc) return false;

  const limit = Math.max(1, Math.floor(maxCycles));
  for (let i = 0; i < limit; i++) {
    gc();
    if (ref.deref() === undefined) return true;
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
  gc();
  return ref.deref() === undefined;
}

/**
 * Forces GC cycles and returns the settled `process.memoryUsage().heapUsed` byte count.
 */
export async function sampleHeapUsedBytes(cycles = 3): Promise<number> {
  await collectGarbageCycles(cycles);
  return process.memoryUsage().heapUsed;
}
