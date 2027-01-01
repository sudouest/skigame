import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GameRuntimeMountOptions, SkiGameAppHandle } from '../gameRuntime';
import { bootSkiGameShell, type GameRuntimeModuleLike } from '../main';
import type { JoltRuntime } from '../sim/physics/joltRuntime';
import { hasAnyQaBootQueryParam } from '../ui/devModePref';
import { RUN_CHECKPOINT_STORAGE_KEY, peekSavedRunSummary } from '../ui/runCheckpointPeek';

class MockClassList {
  private readonly classes = new Set<string>();
  constructor(private readonly owner: MockElement) {}

  syncFromString(str: string): void {
    this.classes.clear();
    for (const part of str.split(/\s+/)) {
      if (part) this.classes.add(part);
    }
  }

  add(...tokens: string[]): void {
    for (const t of tokens) this.classes.add(t);
    this.owner._syncClassName(Array.from(this.classes).join(' '));
  }

  remove(...tokens: string[]): void {
    for (const t of tokens) this.classes.delete(t);
    this.owner._syncClassName(Array.from(this.classes).join(' '));
  }

  toggle(token: string, force?: boolean): boolean {
    const next = force !== undefined ? force : !this.classes.has(token);
    if (next) this.classes.add(token);
    else this.classes.delete(token);
    this.owner._syncClassName(Array.from(this.classes).join(' '));
    return next;
  }

  contains(token: string): boolean {
    return this.classes.has(token);
  }
}

class MockElement {
  readonly children: MockElement[] = [];
  readonly dataset: Record<string, string> = {};
  readonly attributes: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly classList: MockClassList;
  parentElement: MockElement | null = null;
  clientWidth = 1280;
  clientHeight = 720;
  textContent = '';
  innerHTML = '';
  type = '';
  src = '';
  alt = '';
  disabled = false;
  complete = false;
  private _className = '';
  private readonly listeners = new Map<string, Set<(ev?: unknown) => void>>();

  constructor(
    readonly tagName: string,
    readonly ownerDocument: MockDocument,
  ) {
    this.classList = new MockClassList(this);
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }

  removeAttribute(name: string): void {
    delete this.attributes[name];
  }

  get className(): string {
    return this._className;
  }

  set className(val: string) {
    this._className = val;
    this.classList.syncFromString(val);
  }

  _syncClassName(val: string): void {
    this._className = val;
  }

  append(...nodes: MockElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  appendChild(node: MockElement): MockElement {
    if (node.parentElement) {
      node.parentElement.removeChild(node);
    }
    node.parentElement = this;
    this.children.push(node);
    return node;
  }

  removeChild(node: MockElement): MockElement {
    const idx = this.children.indexOf(node);
    if (idx !== -1) {
      this.children.splice(idx, 1);
      node.parentElement = null;
    }
    return node;
  }

  addEventListener(type: string, fn: (ev?: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (ev?: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  click(): void {
    for (const fn of this.listeners.get('click') ?? []) {
      fn();
    }
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }

  findByClass(cls: string): MockElement[] {
    const out: MockElement[] = [];
    const visit = (el: MockElement): void => {
      if (el.classList.contains(cls)) out.push(el);
      for (const child of el.children) visit(child);
    };
    visit(this);
    return out;
  }

  findByRole(role: string): MockElement[] {
    const out: MockElement[] = [];
    const visit = (el: MockElement): void => {
      if (el.attributes['role'] === role) out.push(el);
      for (const child of el.children) visit(child);
    };
    visit(this);
    return out;
  }

  querySelector(selector: string): MockElement | null {
    if (selector.startsWith('.')) {
      return this.findByClass(selector.slice(1))[0] ?? null;
    }
    return null;
  }
}

class MockDocument {
  activeElement: MockElement | null = null;
  createElement(tag: string): MockElement {
    return new MockElement(tag, this);
  }
  addEventListener(): void {}
  removeEventListener(): void {}
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

describe('hasAnyQaBootQueryParam', () => {
  it('detects QA boot params without importing stages or qaPresets', () => {
    expect(hasAnyQaBootQueryParam('')).toBe(false);
    expect(hasAnyQaBootQueryParam('?dev=1')).toBe(false);
    expect(hasAnyQaBootQueryParam('?stage=')).toBe(false);
    expect(hasAnyQaBootQueryParam('?stage=sunny-blue')).toBe(true);
    expect(hasAnyQaBootQueryParam('?feature=bridge')).toBe(true);
    expect(hasAnyQaBootQueryParam('?qa=1')).toBe(true);
    expect(hasAnyQaBootQueryParam('?tod=0.5')).toBe(true);
  });
});

describe('peekSavedRunSummary', () => {
  const makeStorage = (raw: string | null) => ({
    getItem: (key: string) => (key === RUN_CHECKPOINT_STORAGE_KEY ? raw : null),
  });

  it('validates resumable campaign and endless summaries and rejects invalid payloads', () => {
    expect(peekSavedRunSummary(makeStorage(null))).toBeNull();
    expect(peekSavedRunSummary(makeStorage('{bad json'))).toBeNull();

    expect(
      peekSavedRunSummary(
        makeStorage(
          JSON.stringify({
            schemaVersion: 1,
            gameMode: 'campaign',
            skierId: 'skier_fox',
            world: { forkMode: 'normal' },
            campaign: { active: true, levelNumber: 5 },
          }),
        ),
        5,
        true,
      ),
    ).toEqual({
      campaignActive: true,
      levelNumber: 5,
      skierId: 'skier_fox',
      hasProgressed: false,
    });

    expect(
      peekSavedRunSummary(
        makeStorage(
          JSON.stringify({
            schemaVersion: 1,
            kind: 'chapter_start',
            gameMode: 'campaign',
            skierId: 'skier_fox',
            world: { forkMode: 'normal' },
            campaign: { active: true, levelNumber: 1, levelElapsedSec: 0 },
          }),
        ),
        1,
        true,
      ),
    ).toEqual({
      campaignActive: true,
      levelNumber: 1,
      skierId: 'skier_fox',
      hasProgressed: false,
    });

    expect(
      peekSavedRunSummary(
        makeStorage(
          JSON.stringify({
            schemaVersion: 1,
            kind: 'fork',
            gameMode: 'campaign',
            skierId: 'skier_fox',
            world: { forkMode: 'normal' },
            campaign: { active: true, levelNumber: 5, levelElapsedSec: 0 },
          }),
        ),
        5,
        true,
      ),
    ).toEqual({
      campaignActive: true,
      levelNumber: 5,
      skierId: 'skier_fox',
      hasProgressed: true,
    });

    expect(
      peekSavedRunSummary(
        makeStorage(
          JSON.stringify({
            schemaVersion: 1,
            kind: 'chapter_start',
            gameMode: 'campaign',
            skierId: 'skier_fox',
            world: { forkMode: 'normal' },
            campaign: { active: true, levelNumber: 2, levelElapsedSec: 12 },
          }),
        ),
        2,
        true,
      ),
    ).toEqual({
      campaignActive: true,
      levelNumber: 2,
      skierId: 'skier_fox',
      hasProgressed: true,
    });

    expect(
      peekSavedRunSummary(
        makeStorage(
          JSON.stringify({
            schemaVersion: 1,
            gameMode: 'endless',
            skierId: 'skier_badger',
            world: { forkMode: 'normal' },
            campaign: { active: false, levelNumber: 1 },
          }),
        ),
      ),
    ).toEqual({
      campaignActive: false,
      levelNumber: 1,
      skierId: 'skier_badger',
      hasProgressed: false,
    });

    // Wrong schemaVersion
    expect(
      peekSavedRunSummary(
        makeStorage(
          JSON.stringify({
            schemaVersion: 2,
            gameMode: 'endless',
            skierId: 'skier_fox',
            world: { forkMode: 'normal' },
            campaign: { active: false, levelNumber: 1 },
          }),
        ),
      ),
    ).toBeNull();

    // Non-normal forkMode
    expect(
      peekSavedRunSummary(
        makeStorage(
          JSON.stringify({
            schemaVersion: 1,
            gameMode: 'campaign',
            skierId: 'skier_fox',
            world: { forkMode: 'lock' },
            campaign: { active: true, levelNumber: 1 },
          }),
        ),
      ),
    ).toBeNull();
  });
});

describe('bootSkiGameShell', () => {
  const originalDocument = (globalThis as { document?: unknown }).document;

  afterEach(() => {
    vi.useRealTimers();
    if (originalDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = originalDocument;
    }
  });

  it('mounts Cover immediately, handles Book/chapter/skier/Start clicks while pending, and hands off pendingAction', async () => {
    vi.useFakeTimers();
    const doc = new MockDocument();
    const viewportEl = new MockElement('div', doc);
    const hudRootEl = new MockElement('div', doc);

    const runtimeDeferred = createDeferred<GameRuntimeModuleLike>();
    const wasmDeferred = createDeferred<WebAssembly.Module>();
    const loadRuntimeModule = vi.fn(() => runtimeDeferred.promise);
    const prefetchWasm = vi.fn(() => wasmDeferred.promise);

    const handle = bootSkiGameShell(
      viewportEl as unknown as HTMLElement,
      hudRootEl as unknown as HTMLElement,
      {
        search: '',
        isDevBuild: false,
        coverWaitTimeoutMs: 5000,
        loadRuntimeModule,
        prefetchWasm,
      },
    );

    // Cover mounted synchronously; background runtime has not even started yet
    const overlay = hudRootEl.findByClass('sg-overlay')[0]!;
    expect(overlay.dataset.mode).toBe('cover');
    expect(loadRuntimeModule).not.toHaveBeenCalled();
    expect(prefetchWasm).not.toHaveBeenCalled();

    // Open Book, select Chapter 4 and Badger courier before runtime loads
    hudRootEl.findByClass('sg-cover-open-btn')[0]!.click();
    expect(overlay.dataset.mode).toBe('start');

    const ch4Btn = hudRootEl
      .findByClass('sg-chapter-stamp')
      .find((el) => el.dataset.levelNumber === '4')!;
    ch4Btn.click();

    const badgerBtn = hudRootEl
      .findByClass('sg-skier-card')
      .find((el) => el.dataset.skierId === 'skier_badger')!;
    badgerBtn.click();

    // Clicking Start queues pendingAction, switches button to loading state, and triggers eager boot
    const primaryBtn = hudRootEl.findByClass('sg-cta-primary')[0]!;
    const primaryLabel = hudRootEl.findByClass('sg-cta-label')[0]!;
    primaryBtn.click();
    expect(primaryLabel.textContent).toBe('Preparing slopes…');
    expect(primaryBtn.disabled).toBe(true);
    expect(loadRuntimeModule).toHaveBeenCalledTimes(1);
    expect(prefetchWasm).toHaveBeenCalledTimes(1);
    expect(prefetchWasm).toHaveBeenCalledWith(expect.any(String), 'high');

    // Resolve runtime + WASM and verify handoff payload
    const capturedOpts: GameRuntimeMountOptions[] = [];
    const runtimeDispose = vi.fn();
    const physicsDispose = vi.fn();
    const fakePhysics = { dispose: physicsDispose } as unknown as JoltRuntime;
    const bootPhysicsRuntime = vi.fn(async (mod?: Promise<WebAssembly.Module>) => {
      await mod;
      return fakePhysics;
    });
    const mountGameRuntime = vi.fn((opts: GameRuntimeMountOptions): SkiGameAppHandle => {
      capturedOpts.push(opts);
      return { dispose: runtimeDispose };
    });

    wasmDeferred.resolve({} as WebAssembly.Module);
    runtimeDeferred.resolve({ bootPhysicsRuntime, mountGameRuntime });
    await flushMicrotasks();

    expect(bootPhysicsRuntime).toHaveBeenCalledTimes(1);
    expect(mountGameRuntime).toHaveBeenCalledTimes(1);
    expect(capturedOpts[0]!.physicsRuntime).toBe(fakePhysics);
    expect(capturedOpts[0]!.shell?.overlayMode).toBe('start');
    expect(capturedOpts[0]!.shell?.selectedChapter).toBe(4);
    expect(capturedOpts[0]!.shell?.selectedSkierId).toBe('skier_badger');
    expect(capturedOpts[0]!.shell?.pendingAction).toEqual({ kind: 'start', chapter: 4 });

    handle.dispose();
    expect(runtimeDispose).toHaveBeenCalledTimes(1);
    expect(physicsDispose).toHaveBeenCalledTimes(1);
  });

  it('starts runtime and WASM loading eagerly with high priority for ?capture=1 and QA params', () => {
    const doc = new MockDocument();
    const makeDeps = () => {
      const loadRuntimeModule = vi.fn(() => createDeferred<GameRuntimeModuleLike>().promise);
      const prefetchWasm = vi.fn(() => createDeferred<WebAssembly.Module>().promise);
      return { loadRuntimeModule, prefetchWasm };
    };

    const captureDeps = makeDeps();
    const h1 = bootSkiGameShell(
      new MockElement('div', doc) as unknown as HTMLElement,
      new MockElement('div', doc) as unknown as HTMLElement,
      { search: '?capture=1', isDevBuild: false, ...captureDeps },
    );
    expect(captureDeps.loadRuntimeModule).toHaveBeenCalledTimes(1);
    expect(captureDeps.prefetchWasm).toHaveBeenCalledWith(expect.any(String), 'high');
    h1.dispose();

    const qaDeps = makeDeps();
    const h2 = bootSkiGameShell(
      new MockElement('div', doc) as unknown as HTMLElement,
      new MockElement('div', doc) as unknown as HTMLElement,
      { search: '?stage=sunny-blue', isDevBuild: false, ...qaDeps },
    );
    expect(qaDeps.loadRuntimeModule).toHaveBeenCalledTimes(1);
    expect(qaDeps.prefetchWasm).toHaveBeenCalledWith(expect.any(String), 'high');
    h2.dispose();
  });

  it('disposes late-resolving physicsRuntime without mounting when shell is disposed first', async () => {
    const doc = new MockDocument();
    const runtimeDeferred = createDeferred<GameRuntimeModuleLike>();
    const wasmDeferred = createDeferred<WebAssembly.Module>();

    const handle = bootSkiGameShell(
      new MockElement('div', doc) as unknown as HTMLElement,
      new MockElement('div', doc) as unknown as HTMLElement,
      {
        search: '?capture=1',
        isDevBuild: false,
        loadRuntimeModule: () => runtimeDeferred.promise,
        prefetchWasm: () => wasmDeferred.promise,
      },
    );

    handle.dispose();

    const physicsDispose = vi.fn();
    const mountGameRuntime = vi.fn();
    wasmDeferred.resolve({} as WebAssembly.Module);
    runtimeDeferred.resolve({
      bootPhysicsRuntime: async () => ({ dispose: physicsDispose }) as unknown as JoltRuntime,
      mountGameRuntime,
    });
    await flushMicrotasks();

    expect(physicsDispose).toHaveBeenCalledTimes(1);
    expect(mountGameRuntime).not.toHaveBeenCalled();
  });

  it('clears CTA loading state and renders [role="alert"] error card when boot fails', async () => {
    const doc = new MockDocument();
    (globalThis as { document?: unknown }).document = doc;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const hudRootEl = new MockElement('div', doc);
    const runtimeDeferred = createDeferred<GameRuntimeModuleLike>();
    const wasmDeferred = createDeferred<WebAssembly.Module>();

    const handle = bootSkiGameShell(
      new MockElement('div', doc) as unknown as HTMLElement,
      hudRootEl as unknown as HTMLElement,
      {
        search: '',
        isDevBuild: false,
        coverWaitTimeoutMs: 5000,
        loadRuntimeModule: () => runtimeDeferred.promise,
        prefetchWasm: () => wasmDeferred.promise,
      },
    );

    hudRootEl.findByClass('sg-cover-open-btn')[0]!.click();
    const primaryBtn = hudRootEl.findByClass('sg-cta-primary')[0]!;
    const primaryLabel = hudRootEl.findByClass('sg-cta-label')[0]!;
    primaryBtn.click();
    expect(primaryLabel.textContent).toBe('Preparing slopes…');
    expect(primaryBtn.disabled).toBe(true);

    wasmDeferred.reject(new Error('network down'));
    runtimeDeferred.reject(new Error('chunk failed'));
    await flushMicrotasks();

    expect(primaryBtn.disabled).toBe(false);
    expect(primaryLabel.textContent).toBe('Play Chapter 1');
    expect(hudRootEl.findByRole('alert')).toHaveLength(1);
    expect(errorSpy).toHaveBeenCalled();

    errorSpy.mockRestore();
    handle.dispose();
  });

  it('does not backfill playedChaptersMask from un-pushed-off chapter_start checkpoints, and backfills progressed ones', async () => {
    const origStorage = (globalThis as { localStorage?: unknown }).localStorage;
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, val: string) => {
        store.set(key, val);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    };
    (globalThis as { localStorage?: unknown }).localStorage = mockStorage;

    try {
      // 1. Un-pushed-off chapter_start checkpoint (levelElapsedSec === 0)
      store.set(
        RUN_CHECKPOINT_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: 1,
          kind: 'chapter_start',
          gameMode: 'campaign',
          skierId: 'skier_fox',
          world: { forkMode: 'normal' },
          campaign: { active: true, levelNumber: 1, levelElapsedSec: 0 },
        }),
      );
      const doc1 = new MockDocument();
      (globalThis as { document?: unknown }).document = doc1;
      const hud1 = new MockElement('div', doc1);
      const h1 = bootSkiGameShell(
        new MockElement('div', doc1) as unknown as HTMLElement,
        hud1 as unknown as HTMLElement,
        {
          search: '',
          isDevBuild: false,
          coverWaitTimeoutMs: 5000,
          loadRuntimeModule: () => createDeferred<GameRuntimeModuleLike>().promise,
          prefetchWasm: () => new Promise<WebAssembly.Module>(() => {}),
        },
      );
      hud1.findByClass('sg-cover-open-btn')[0]!.click();
      expect(hud1.findByClass('sg-cta-label')[0]!.textContent).toBe('Play Chapter 1');
      const ch1Stars1 = hud1.findByClass('sg-chapter-stamp')[0]!.findByClass('sg-chapter-stars')[0]!;
      expect(ch1Stars1.classList.contains('sg-hidden')).toBe(true);
      h1.dispose();

      // 2. Progressed checkpoint (kind: 'fork' / levelElapsedSec > 0) backfills Chapter 2
      store.set(
        RUN_CHECKPOINT_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: 1,
          kind: 'fork',
          gameMode: 'campaign',
          skierId: 'skier_fox',
          world: { forkMode: 'normal' },
          campaign: { active: true, levelNumber: 2, levelElapsedSec: 12 },
        }),
      );
      const doc2 = new MockDocument();
      (globalThis as { document?: unknown }).document = doc2;
      const hud2 = new MockElement('div', doc2);
      const h2 = bootSkiGameShell(
        new MockElement('div', doc2) as unknown as HTMLElement,
        hud2 as unknown as HTMLElement,
        {
          search: '',
          isDevBuild: false,
          coverWaitTimeoutMs: 5000,
          loadRuntimeModule: () => createDeferred<GameRuntimeModuleLike>().promise,
          prefetchWasm: () => new Promise<WebAssembly.Module>(() => {}),
        },
      );
      hud2.findByClass('sg-cover-open-btn')[0]!.click();
      expect(hud2.findByClass('sg-cta-label')[0]!.textContent).toBe('Replay Chapter 2');
      const ch2Stars2 = hud2.findByClass('sg-chapter-stamp')[1]!.findByClass('sg-chapter-stars')[0]!;
      expect(ch2Stars2.classList.contains('sg-hidden')).toBe(false);
      h2.dispose();
    } finally {
      if (origStorage === undefined) {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      } else {
        (globalThis as { localStorage?: unknown }).localStorage = origStorage;
      }
    }
  });
});
