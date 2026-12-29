import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../core/eventBus';
import {
  InputManager,
  createInputFrameState,
  type InputEventTarget,
  type TiltPermissionHost,
} from '../core/input';
import type { ProfilerSnapshot } from '../core/profiler';
import type { ReadonlySimState, SimEventMap } from '../sim/contracts';
import {
  createStubSegmentView,
  createStubSimState,
  createStubTrailWindow,
} from '../test/simTestFixtures';
import {
  DevPanel,
  DEV_MODE_STORAGE_KEY,
  DEV_TIME_SCALES,
  QA_LEVEL_ENTRY_STAGE_VALUE,
  clearAllSavedState,
  readSavedDevModePref,
  resolveDevModeEnabled,
  writeSavedDevModePref,
} from './devPanel';
import { GOAL_STAGE_ID, STAGE_ORDER } from '../content/stages';
import { CAMPAIGN_PROGRESS_STORAGE_KEY } from './campaignProgress';
import { TILT_PREF_STORAGE_KEY } from './steeringPref';
import { GameUI } from './gameUi';
import { HUD_STYLES } from './__tests__/loadHudStyles';
import { createLeakCheckStatus, createRenderTelemetryStats } from './types';

class MockClassList {
  private readonly classes = new Set<string>();
  constructor(private readonly owner: MockElement) {}

  syncFromString(value: string): void {
    this.classes.clear();
    for (const part of value.split(/\s+/)) {
      if (part) this.classes.add(part);
    }
  }

  private flush(): void {
    this.owner._setClassNameRaw(Array.from(this.classes).join(' '));
  }

  add(...tokens: string[]): void {
    for (const t of tokens) {
      if (t) this.classes.add(t);
    }
    this.flush();
  }

  remove(...tokens: string[]): void {
    for (const t of tokens) {
      this.classes.delete(t);
    }
    this.flush();
  }

  toggle(token: string, force?: boolean): boolean {
    const shouldAdd = force !== undefined ? force : !this.classes.has(token);
    if (shouldAdd) {
      this.classes.add(token);
    } else {
      this.classes.delete(token);
    }
    this.flush();
    return shouldAdd;
  }

  contains(token: string): boolean {
    return this.classes.has(token);
  }
}

class MockElement {
  readonly tagName: string;
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly children: MockElement[] = [];
  readonly classList: MockClassList;
  parentElement: MockElement | null = null;
  id = '';
  type = '';
  disabled = false;
  value = '';
  textContent = '';
  innerHTML = '';
  clientWidth = 1280;
  clientHeight = 720;

  private _className = '';
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  rectProvider: (() => { left: number; width: number; top: number; height: number }) | null = null;

  constructor(
    tagName: string,
    readonly ownerDocument: MockDocument,
  ) {
    this.tagName = tagName.toUpperCase();
    this.classList = new MockClassList(this);
  }

  get className(): string {
    return this._className;
  }

  set className(val: string) {
    this._className = val;
    this.classList.syncFromString(val);
  }

  _setClassNameRaw(val: string): void {
    this._className = val;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  append(...nodes: MockElement[]): void {
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  appendChild(node: MockElement): MockElement {
    node.parentElement = this;
    this.children.push(node);
    if (this.tagName === 'SELECT' && node.tagName === 'OPTION' && this.value === '') {
      this.value = node.value;
    }
    return node;
  }

  removeChild(node: MockElement): MockElement {
    const idx = this.children.indexOf(node);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      node.parentElement = null;
    }
    return node;
  }

  addEventListener(type: string, listener: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(ev);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  blur(): void {}

  setPointerCapture(_id: number): void {}

  releasePointerCapture(_id: number): void {}

  getBoundingClientRect(): { left: number; width: number; top: number; height: number } {
    if (this.rectProvider) {
      return this.rectProvider();
    }
    return { left: 0, width: 0, top: 0, height: 0 };
  }

  findByClass(cls: string): MockElement | null {
    if (this.classList.contains(cls)) return this;
    for (const child of this.children) {
      const hit = child.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }

  findAllByClass(cls: string, out: MockElement[] = []): MockElement[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const child of this.children) {
      child.findAllByClass(cls, out);
    }
    return out;
  }
}

class MockDocument {
  readonly documentElement = {};
  readonly fullscreenEnabled = false;
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

  createElement(tag: string): MockElement {
    return new MockElement(tag, this);
  }

  addEventListener(type: string, listener: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }
}

class MockKeyboardTarget implements InputEventTarget {
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, ev: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(ev);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function makeMockSimState(overrides?: {
  activeStageId?: string;
  isLevelEntry?: boolean;
  hasFork?: boolean;
  leftStageId?: string | null;
  rightStageId?: string | null;
  nextLeftStageId?: string | null;
  timeRemainingSec?: number;
  maxTimeSec?: number;
}): ReadonlySimState {
  const activeStageId = overrides?.activeStageId ?? 'powder-bowl';
  const isLevelEntry = overrides?.isLevelEntry ?? false;
  const hasFork = overrides?.hasFork ?? true;
  const leftStageId = overrides?.leftStageId !== undefined ? overrides.leftStageId : 'sunny-blue';
  const rightStageId = overrides?.rightStageId !== undefined ? overrides.rightStageId : 'icy-black';
  const nextLeftStageId = overrides?.nextLeftStageId ?? 'powder-bowl';

  return createStubSimState({
    tickCount: 0,
    gameMode: 'sunset',
    clockEnabled: true,
    timeRemainingSec: overrides?.timeRemainingSec ?? 90,
    maxTimeSec: overrides?.maxTimeSec ?? 90,
    wipeoutDurationSec: 1.15,
    activeStageId,
    activeWeather: {
      snowParticleCount: 24,
      windLateral: 1.5,
      fogDistanceM: 210,
    },
    trailWindow: createStubTrailWindow({
      curr: createStubSegmentView({
        stageId: activeStageId,
        isLevelEntry,
        fork: {
          hasFork,
          leftStageId,
          rightStageId,
        },
      }),
      nextLeft: nextLeftStageId
        ? createStubSegmentView({ id: 2, slot: 'nextLeft', stageId: nextLeftStageId })
        : null,
    }),
  });
}

const ZERO_PROFILER: ProfilerSnapshot = {
  frameMs: 0,
  simMs: 0,
  renderMs: 0,
  streamMs: 0,
  avgFrameMs: 0,
  avgSimMs: 0,
  avgRenderMs: 0,
  maxFrameMs: 0,
  maxSimMs: 0,
  fps: 60,
  simSteps: 0,
};

describe('resolveDevModeEnabled', () => {
  it('enables in dev builds by default, obeys saved preferences, and gives ?dev=1/?dev=0 highest precedence', () => {
    expect(resolveDevModeEnabled(true)).toBe(true);
    expect(resolveDevModeEnabled(false)).toBe(false);
    expect(resolveDevModeEnabled(false, '', true)).toBe(true);
    expect(resolveDevModeEnabled(true, '', false)).toBe(false);
    expect(resolveDevModeEnabled(false, '', null)).toBe(false);
    expect(resolveDevModeEnabled(true, '', null)).toBe(true);
    expect(resolveDevModeEnabled(false, '?dev=1', false)).toBe(true);
    expect(resolveDevModeEnabled(false, '?foo=bar&dev=true', false)).toBe(true);
    expect(resolveDevModeEnabled(true, '?dev=0', true)).toBe(false);
    expect(resolveDevModeEnabled(true, '?dev=false', true)).toBe(false);
  });

  it('reads and writes saved dev mode preferences defensively', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string): string | null => store.get(key) ?? null,
      setItem: (key: string, value: string): void => {
        store.set(key, value);
      },
    };

    expect(readSavedDevModePref(storage)).toBeNull();

    writeSavedDevModePref(true, storage);
    expect(store.get(DEV_MODE_STORAGE_KEY)).toBe('true');
    expect(readSavedDevModePref(storage)).toBe(true);

    writeSavedDevModePref(false, storage);
    expect(store.get(DEV_MODE_STORAGE_KEY)).toBe('false');
    expect(readSavedDevModePref(storage)).toBe(false);

    store.set(DEV_MODE_STORAGE_KEY, 'unexpected');
    expect(readSavedDevModePref(storage)).toBeNull();

    const throwingStorage = {
      getItem: (): string | null => {
        throw new Error('blocked');
      },
      setItem: (): void => {
        throw new Error('blocked');
      },
    };
    expect(readSavedDevModePref(throwingStorage)).toBeNull();
    expect(() => writeSavedDevModePref(true, throwingStorage)).not.toThrow();
  });
});

describe('DevPanel', () => {
  it('supports expand/collapse, controls, live readout, speed hotkeys, propagation isolation, and dispose', () => {
    const doc = new MockDocument();
    const mount = doc.createElement('div');
    const kb = new MockKeyboardTarget();

    const onSelectStage = vi.fn();
    const onSelectStageFlow = vi.fn();
    const onSetAutoTimerEnabled = vi.fn();
    const onSetTimeScale = vi.fn();
    const onStepSingleTick = vi.fn();

    const panel = new DevPanel(
      mount as unknown as HTMLElement,
      {
        onSelectStage,
        onSelectStageFlow,
        onSetAutoTimerEnabled,
        onSetTimeScale,
        onStepSingleTick,
      },
      kb,
    );

    const dock = mount.findByClass('sg-dev-dock')!;
    const toggleBtn = mount.findByClass('sg-dev-toggle')!;
    const card = mount.findByClass('sg-dev-card')!;
    const closeBtn = mount.findByClass('sg-dev-close')!;
    const meta = mount.findByClass('sg-dev-meta')!;
    const select = mount.findByClass('sg-dev-select')!;
    const stepBtn = mount.findByClass('sg-dev-step-btn')!;

    expect(panel.isOpen).toBe(false);
    expect(card.classList.contains('sg-hidden')).toBe(true);
    expect(toggleBtn.classList.contains('sg-hidden')).toBe(false);

    // Toggle open via QA button & close via X button
    toggleBtn.dispatch('click');
    expect(panel.isOpen).toBe(true);
    expect(card.classList.contains('sg-hidden')).toBe(false);
    expect(toggleBtn.classList.contains('sg-hidden')).toBe(true);

    closeBtn.dispatch('click');
    expect(panel.isOpen).toBe(false);

    // Backtick toggles open/close
    kb.dispatch('keydown', { code: 'Backquote', key: '`' });
    expect(panel.isOpen).toBe(true);

    // Pointer/touch events on dock stop propagation so they don't steer the skier
    const stopProp = vi.fn();
    dock.dispatch('pointerdown', { stopPropagation: stopProp });
    dock.dispatch('touchstart', { stopPropagation: stopProp });
    expect(stopProp).toHaveBeenCalledTimes(2);

    // Stage select callback
    select.value = 'blizzard-ridge';
    select.dispatch('change');
    expect(onSelectStage).toHaveBeenCalledWith('blizzard-ridge');

    // Flow, Auto Timer switch, and Sim Speed buttons
    const allBtns = mount.findAllByClass('sg-dev-btn');
    const timerSwitch = mount.findByClass('sg-dev-switch')!;
    expect(timerSwitch.getAttribute('role')).toBe('switch');
    expect(timerSwitch.dataset.checked).toBe('true');
    expect(timerSwitch.getAttribute('aria-checked')).toBe('true');

    allBtns.find((b) => b.dataset.flow === 'tour')!.dispatch('click');
    expect(onSelectStageFlow).toHaveBeenCalledWith('tour');

    timerSwitch.dispatch('click');
    expect(onSetAutoTimerEnabled).toHaveBeenCalledWith(false);

    allBtns.find((b) => b.dataset.scale === '0.25')!.dispatch('click');
    expect(onSetTimeScale).toHaveBeenCalledWith(0.25);

    // Update reflects active state, live fork readout, and +1 Step enabled state
    panel.update({
      simState: makeMockSimState({
        activeStageId: 'granite-gorge',
        hasFork: true,
        leftStageId: 'icy-black',
        rightStageId: 'blizzard-ridge',
      }),
      overlayMode: 'playing',
      selectedStageId: 'granite-gorge',
      stageFlow: 'tour',
      autoTimerEnabled: false,
      timeScale: 0,
    });

    expect(select.value).toBe('granite-gorge');
    expect(meta.textContent).toBe('Granite Gorge · Next: L Icy Black Diamond · R Blizzard Ridge');
    expect(stepBtn.disabled).toBe(false);
    expect(allBtns.find((b) => b.dataset.flow === 'tour')!.dataset.active).toBe('true');
    expect(timerSwitch.dataset.checked).toBe('false');
    expect(timerSwitch.getAttribute('aria-checked')).toBe('false');
    expect(allBtns.find((b) => b.dataset.scale === '0')!.dataset.active).toBe('true');

    timerSwitch.dispatch('click');
    expect(onSetAutoTimerEnabled).toHaveBeenLastCalledWith(true);

    // Non-forking readout & +1 Step click
    stepBtn.dispatch('click');
    expect(onStepSingleTick).toHaveBeenCalledTimes(1);

    // '.' steps when frozen & playing, '[' / ']' / '\' adjust speed
    kb.dispatch('keydown', { code: 'Period', key: '.' });
    expect(onStepSingleTick).toHaveBeenCalledTimes(2);

    kb.dispatch('keydown', { code: 'BracketRight', key: ']' });
    expect(onSetTimeScale).toHaveBeenLastCalledWith(DEV_TIME_SCALES[1]); // 0 -> 0.25

    panel.update({
      simState: makeMockSimState({
        activeStageId: 'powder-bowl',
        hasFork: false,
        nextLeftStageId: 'sunny-blue',
      }),
      overlayMode: 'paused',
      selectedStageId: 'powder-bowl',
      stageFlow: 'normal',
      autoTimerEnabled: true,
      timeScale: 0.5,
    });
    expect(meta.textContent).toBe('Powder Bowl Meadow · Next: Sunny Blue Run');
    expect(stepBtn.disabled).toBe(true);
    expect(timerSwitch.dataset.checked).toBe('true');
    expect(timerSwitch.getAttribute('aria-checked')).toBe('true');

    kb.dispatch('keydown', { code: 'BracketLeft', key: '[' });
    expect(onSetTimeScale).toHaveBeenLastCalledWith(0.25);

    kb.dispatch('keydown', { code: 'Backslash', key: '\\' });
    expect(onSetTimeScale).toHaveBeenLastCalledWith(0);

    // Editable target & modifier combos are ignored
    const prevCalls = onSetTimeScale.mock.calls.length;
    kb.dispatch('keydown', { code: 'Backslash', key: '\\', target: { tagName: 'SELECT' } });
    kb.dispatch('keydown', { code: 'BracketLeft', key: '[', ctrlKey: true });
    expect(onSetTimeScale.mock.calls.length).toBe(prevCalls);

    expect(mount.findByClass('sg-dev-disable-btn')).toBeNull();

    panel.dispose();
    expect(mount.children.length).toBe(0);
    expect(kb.listenerCount('keydown')).toBe(0);
  });

  it('renders and disposes the Disable QA Mode button when onDisableDevMode is provided', () => {
    const doc = new MockDocument();
    const mount = doc.createElement('div');
    const kb = new MockKeyboardTarget();
    const onDisableDevMode = vi.fn();

    const panel = new DevPanel(
      mount as unknown as HTMLElement,
      {
        onSelectStage: vi.fn(),
        onSelectStageFlow: vi.fn(),
        onSetAutoTimerEnabled: vi.fn(),
        onSetTimeScale: vi.fn(),
        onStepSingleTick: vi.fn(),
        onDisableDevMode,
      },
      kb,
    );

    const disableBtn = mount.findByClass('sg-dev-disable-btn')!;
    expect(disableBtn).not.toBeNull();
    expect(disableBtn.textContent).toBe('Disable QA Mode');
    expect(disableBtn.listenerCount('click')).toBe(1);

    disableBtn.dispatch('click');
    expect(onDisableDevMode).toHaveBeenCalledTimes(1);

    panel.dispose();
    expect(disableBtn.listenerCount('click')).toBe(0);
  });

  it('scopes dev button and footer disable hover styling on hover-capable devices and enables banner taps', () => {
    expect(HUD_STYLES).toContain('@media (hover: hover)');
    expect(HUD_STYLES).toContain(".sg-dev-btn:not([data-active='true']):not(:disabled):hover");
    expect(HUD_STYLES).not.toContain('.sg-dev-btn:hover:not(:disabled)');
    expect(HUD_STYLES).toContain('.sg-dev-disable-btn:hover');
    expect(HUD_STYLES).toMatch(/\.sg-modal-banner\s*\{[^}]*pointer-events:\s*auto/);
    expect(HUD_STYLES).toMatch(/\.sg-modal-banner\s*\{[^}]*touch-action:\s*manipulation/);
  });

  it('wires Feature selector, Reset button/R hotkey, Inspect Mode toggle/I hotkey/Reset View, and disposes cleanly', () => {
    const doc = new MockDocument();
    const mount = doc.createElement('div');
    const kb = new MockKeyboardTarget();

    const onSelectFeature = vi.fn();
    const onResetFeature = vi.fn();
    const onToggleInspectMode = vi.fn();
    const onResetInspectCamera = vi.fn();

    const panel = new DevPanel(
      mount as unknown as HTMLElement,
      {
        onSelectStage: vi.fn(),
        onSelectStageFlow: vi.fn(),
        onSetAutoTimerEnabled: vi.fn(),
        onSetTimeScale: vi.fn(),
        onStepSingleTick: vi.fn(),
        onSelectFeature,
        onResetFeature,
        onToggleInspectMode,
        onResetInspectCamera,
      },
      kb,
    );

    const featureSelect = mount
      .findAllByClass('sg-dev-select')
      .find((el) => el.id === 'sg-dev-feature-select')!;
    const resetBtn = mount.findByClass('sg-dev-reset-feature-btn')!;
    const inspectBtn = mount.findByClass('sg-dev-inspect-btn')!;
    const resetCamBtn = mount.findByClass('sg-dev-inspect-reset-btn')!;
    const toggleBtn = mount.findByClass('sg-dev-toggle')!;

    expect(featureSelect).toBeDefined();
    expect(resetBtn.disabled).toBe(true);
    expect(inspectBtn.textContent).toBe('Enter Inspect');
    expect(inspectBtn.dataset.active).toBe('false');
    expect(resetCamBtn.disabled).toBe(true);
    expect(toggleBtn.textContent).toBe('QA');

    // R hotkey does nothing while feature is 'none'
    kb.dispatch('keydown', { code: 'KeyR', key: 'r' });
    expect(onResetFeature).not.toHaveBeenCalled();

    // Selecting a feature calls onSelectFeature
    featureSelect.value = 'crevasseBridge';
    featureSelect.dispatch('change');
    expect(onSelectFeature).toHaveBeenCalledWith('crevasseBridge');

    // Update enables Reset button & activates Inspect Mode UI + collapsed badge
    panel.update({
      simState: makeMockSimState(),
      overlayMode: 'playing',
      selectedStageId: 'sunny-blue',
      stageFlow: 'lock',
      autoTimerEnabled: false,
      timeScale: 0,
      selectedFeatureId: 'crevasseBridge',
      inspectModeActive: true,
    });
    expect(featureSelect.value).toBe('crevasseBridge');
    expect(resetBtn.disabled).toBe(false);
    expect(inspectBtn.textContent).toBe('Exit Inspect');
    expect(inspectBtn.dataset.active).toBe('true');
    expect(resetCamBtn.disabled).toBe(false);
    expect(toggleBtn.textContent).toBe('QA · Inspect');
    expect(toggleBtn.dataset.inspect).toBe('true');

    // Reset feature button and R hotkey trigger onResetFeature
    resetBtn.dispatch('click');
    expect(onResetFeature).toHaveBeenCalledTimes(1);
    kb.dispatch('keydown', { code: 'KeyR', key: 'r' });
    expect(onResetFeature).toHaveBeenCalledTimes(2);

    // Inspect button click, Reset View button click, and I hotkey
    inspectBtn.dispatch('click');
    expect(onToggleInspectMode).toHaveBeenCalledTimes(1);
    resetCamBtn.dispatch('click');
    expect(onResetInspectCamera).toHaveBeenCalledTimes(1);
    kb.dispatch('keydown', { code: 'KeyI', key: 'i' });
    expect(onToggleInspectMode).toHaveBeenCalledTimes(2);

    // Editable targets and modifier combos are ignored
    kb.dispatch('keydown', { code: 'KeyI', key: 'i', target: { tagName: 'SELECT' } });
    kb.dispatch('keydown', { code: 'KeyI', key: 'i', ctrlKey: true });
    expect(onToggleInspectMode).toHaveBeenCalledTimes(2);

    panel.dispose();
    expect(featureSelect.listenerCount('change')).toBe(0);
    expect(resetBtn.listenerCount('click')).toBe(0);
    expect(inspectBtn.listenerCount('click')).toBe(0);
    expect(resetCamBtn.listenerCount('click')).toBe(0);
    expect(kb.listenerCount('keydown')).toBe(0);
  });
});

describe('GameUI sunset timer scrubbing', () => {
  function makeBaseCallbacks() {
    return {
      onStart: vi.fn(),
      onResume: vi.fn(),
      onRestart: vi.fn(),
      onSelectSkier: vi.fn(),
      onTogglePause: vi.fn(),
      onToggleBlizzard: vi.fn(),
      onToggleDebugDraw: vi.fn(),
      onToggleTelemetry: vi.fn(),
      onSetTiltEnabled: vi.fn(),
    };
  }

  it('keeps the sunset bar non-scrubbable unless onScrubClockRatio is provided', () => {
    const doc = new MockDocument();
    const mount = doc.createElement('div');
    const bus = new EventBus<SimEventMap>();

    const ui = new GameUI(mount as unknown as HTMLElement, bus, makeBaseCallbacks());
    const wrap = mount.findByClass('sg-sunset-track-wrap')!;
    expect(wrap.classList.contains('sg-sunset-scrubbable')).toBe(false);
    expect(wrap.listenerCount('pointerdown')).toBe(0);
    ui.dispose();
  });

  it('scrubs time of day via sunLaneEl bounds, isolates pointer/touch events, and snaps sun marker at dt=0', () => {
    const doc = new MockDocument();
    const mount = doc.createElement('div');
    const bus = new EventBus<SimEventMap>();
    const onScrubClockRatio = vi.fn();

    const ui = new GameUI(mount as unknown as HTMLElement, bus, {
      ...makeBaseCallbacks(),
      onScrubClockRatio,
    });

    const wrap = mount.findByClass('sg-sunset-track-wrap')!;
    const sunLane = mount.findByClass('sg-sunset-sun-lane')!;
    const sunMarker = mount.findByClass('sg-sunset-sun-marker')!;

    expect(wrap.classList.contains('sg-sunset-scrubbable')).toBe(true);
    sunLane.rectProvider = () => ({ left: 100, width: 200, top: 10, height: 0 });

    const stopPropagation = vi.fn();
    const preventDefault = vi.fn();

    // Pointer down at 25% of lane (x=150)
    wrap.dispatch('pointerdown', {
      pointerId: 1,
      button: 0,
      clientX: 150,
      stopPropagation,
      preventDefault,
    });
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onScrubClockRatio).toHaveBeenLastCalledWith(0.25);
    expect(wrap.classList.contains('sg-sunset-scrubbing')).toBe(true);

    // Even with dt=0 (frozen simulation), update snaps sun marker immediately
    ui.update(
      {
        simState: makeMockSimState({ timeRemainingSec: 90 * 0.75, maxTimeSec: 90 }),
        profiler: ZERO_PROFILER,
        renderStats: createRenderTelemetryStats(),
        leakStatus: createLeakCheckStatus(),
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'inactive',
        overlayMode: 'playing',
      },
      0,
    );
    expect(sunMarker.style.transform).toBe('translate3d(25.00%, 0, 0)');

    // Drag past right edge clamps to 1.0
    wrap.dispatch('pointermove', { pointerId: 1, clientX: 380, stopPropagation });
    expect(onScrubClockRatio).toHaveBeenLastCalledWith(1);

    wrap.dispatch('pointerup', { pointerId: 1, stopPropagation });
    expect(wrap.classList.contains('sg-sunset-scrubbing')).toBe(false);

    // Touch events stop propagation
    wrap.dispatch('touchstart', { stopPropagation });
    expect(stopPropagation).toHaveBeenCalledTimes(4);

    ui.dispose();
    expect(wrap.listenerCount('pointerdown')).toBe(0);
  });

  it('dynamically toggles sunset clock scrubbing cleanly and cancels in-progress drags', () => {
    const doc = new MockDocument();
    const mount = doc.createElement('div');
    const bus = new EventBus<SimEventMap>();
    const onScrubClockRatio = vi.fn();

    const ui = new GameUI(mount as unknown as HTMLElement, bus, {
      ...makeBaseCallbacks(),
      onScrubClockRatio,
    });

    const wrap = mount.findByClass('sg-sunset-track-wrap')!;
    const sunLane = mount.findByClass('sg-sunset-sun-lane')!;
    sunLane.rectProvider = () => ({ left: 0, width: 100, top: 0, height: 0 });

    expect(wrap.classList.contains('sg-sunset-scrubbable')).toBe(true);
    expect(wrap.getAttribute('title')).toBe('Drag sun to scrub time of day');
    expect(wrap.listenerCount('pointerdown')).toBe(1);

    // Start dragging then disable scrubbing dynamically
    wrap.dispatch('pointerdown', { pointerId: 2, button: 0, clientX: 40 });
    expect(wrap.classList.contains('sg-sunset-scrubbing')).toBe(true);

    ui.setClockScrubEnabled(false);
    expect(wrap.classList.contains('sg-sunset-scrubbable')).toBe(false);
    expect(wrap.classList.contains('sg-sunset-scrubbing')).toBe(false);
    expect(wrap.getAttribute('title')).toBeNull();
    expect(wrap.listenerCount('pointerdown')).toBe(0);
    expect(wrap.listenerCount('touchstart')).toBe(0);

    // Re-enable scrubbing dynamically
    ui.setClockScrubEnabled(true);
    expect(wrap.classList.contains('sg-sunset-scrubbable')).toBe(true);
    expect(wrap.getAttribute('title')).toBe('Drag sun to scrub time of day');
    expect(wrap.listenerCount('pointerdown')).toBe(1);
    expect(wrap.listenerCount('touchstart')).toBe(1);

    ui.dispose();
    expect(wrap.listenerCount('pointerdown')).toBe(0);
  });

  it('unlocks/toggles dev mode via 5 quick taps on the modal title banner and shows toast feedback', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1000);
      const doc = new MockDocument();
      const mount = doc.createElement('div');
      const bus = new EventBus<SimEventMap>();
      const onToggleDevMode = vi.fn();

      const ui = new GameUI(mount as unknown as HTMLElement, bus, {
        ...makeBaseCallbacks(),
        onToggleDevMode,
      });

      const banner = mount.findByClass('sg-modal-banner')!;
      const toast = mount.findByClass('sg-toast-pill')!;
      expect(banner.listenerCount('click')).toBe(1);

      // 4 quick taps do not trigger
      for (let i = 0; i < 4; i++) {
        banner.dispatch('click');
        vi.advanceTimersByTime(150);
      }
      expect(onToggleDevMode).not.toHaveBeenCalled();

      // Gap > 800 ms resets counter, so next 4 taps still do not trigger
      vi.advanceTimersByTime(900);
      for (let i = 0; i < 4; i++) {
        banner.dispatch('click');
        vi.advanceTimersByTime(150);
      }
      expect(onToggleDevMode).not.toHaveBeenCalled();

      // 5th quick tap within 800 ms triggers once and resets counter
      banner.dispatch('click');
      expect(onToggleDevMode).toHaveBeenCalledTimes(1);

      // Next single tap does not immediately re-trigger
      vi.advanceTimersByTime(100);
      banner.dispatch('click');
      expect(onToggleDevMode).toHaveBeenCalledTimes(1);

      // showToast displays confirmation toast
      ui.showToast('QA mode enabled');
      expect(toast.textContent).toBe('QA mode enabled');
      expect(toast.classList.contains('sg-hidden')).toBe(false);

      ui.dispose();
      expect(banner.listenerCount('click')).toBe(0);
      expect(banner.listenerCount('pointerdown')).toBe(0);
      expect(banner.listenerCount('pointerup')).toBe(0);
      expect(banner.listenerCount('pointercancel')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('triggers 5-tap dev mode unlock from rapid touch pointerup while deduplicating trailing clicks and ignoring drags', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(2000);
      expect(HUD_STYLES).toMatch(/\.sg-banner-art-wrap\s*\{[^}]*pointer-events:\s*none/);
      expect(HUD_STYLES).toMatch(/\.sg-banner-backdrop\s*\{[^}]*pointer-events:\s*none/);
      expect(HUD_STYLES).toMatch(/\.sg-modal-title\s*\{[^}]*pointer-events:\s*none/);

      const doc = new MockDocument();
      const mount = doc.createElement('div');
      const bus = new EventBus<SimEventMap>();
      const onToggleDevMode = vi.fn();

      const ui = new GameUI(mount as unknown as HTMLElement, bus, {
        ...makeBaseCallbacks(),
        onToggleDevMode,
      });

      const banner = mount.findByClass('sg-modal-banner')!;
      expect(banner.listenerCount('pointerdown')).toBe(1);
      expect(banner.listenerCount('pointerup')).toBe(1);
      expect(banner.listenerCount('pointercancel')).toBe(1);

      const tapTouch = (dx = 0, dy = 0): void => {
        banner.dispatch('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: 100, clientY: 50 });
        banner.dispatch('pointerup', {
          pointerId: 1,
          pointerType: 'touch',
          clientX: 100 + dx,
          clientY: 50 + dy,
        });
      };

      // Drag >= 24px is ignored
      tapTouch(30, 0);
      expect(onToggleDevMode).not.toHaveBeenCalled();

      // 4 touch taps with trailing synthetic clicks must NOT double-count to 8 and toggle early
      for (let i = 0; i < 4; i++) {
        tapTouch();
        banner.dispatch('click');
        vi.advanceTimersByTime(100);
      }
      expect(onToggleDevMode).not.toHaveBeenCalled();

      // 5th touch tap triggers once; its trailing synthetic click is suppressed
      tapTouch();
      banner.dispatch('click');
      expect(onToggleDevMode).toHaveBeenCalledTimes(1);

      ui.dispose();
      expect(banner.listenerCount('click')).toBe(0);
      expect(banner.listenerCount('pointerdown')).toBe(0);
      expect(banner.listenerCount('pointerup')).toBe(0);
      expect(banner.listenerCount('pointercancel')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders FpsBadgeView hidden by default, updates rounded FPS tiers without DOM allocs, and falls back to profiler.fps', () => {
    let createdCount = 0;
    const origCreate = MockDocument.prototype.createElement;
    MockDocument.prototype.createElement = function (tag: string): MockElement {
      createdCount++;
      return origCreate.call(this, tag);
    };
    try {
      const doc = new MockDocument();
      const mount = doc.createElement('div');
      const bus = new EventBus<SimEventMap>();
      const ui = new GameUI(mount as unknown as HTMLElement, bus, makeBaseCallbacks());
      const badge = mount.findByClass('sg-fps-badge')!;
      expect(badge.classList.contains('sg-hidden')).toBe(true);
      const countAfterInit = createdCount;

      const updateFps = (visible: boolean, displayFps: number | undefined, profilerFps = 42): void => {
        ui.update(
          {
            simState: makeMockSimState(),
            profiler: { ...ZERO_PROFILER, fps: profilerFps },
            renderStats: createRenderTelemetryStats(),
            leakStatus: createLeakCheckStatus(),
            hasSteered: true,
            debugDrawEnabled: false,
            telemetryVisible: false,
            fpsDisplayVisible: visible,
            ...(displayFps !== undefined ? { displayFps } : {}),
            tiltEnabled: false,
            tiltStatus: 'inactive',
            overlayMode: 'playing',
          },
          0.016,
        );
      };

      updateFps(true, 59.6);
      expect(badge.classList.contains('sg-hidden')).toBe(false);
      expect(badge.textContent).toBe('60 FPS');
      expect(badge.dataset.tier).toBe('good');

      updateFps(true, 35.2);
      expect(badge.textContent).toBe('35 FPS');
      expect(badge.dataset.tier).toBe('warn');

      updateFps(true, 22.1);
      expect(badge.textContent).toBe('22 FPS');
      expect(badge.dataset.tier).toBe('low');

      updateFps(true, 0, 0);
      expect(badge.textContent).toBe('-- FPS');
      expect(badge.dataset.tier).toBe('idle');

      // Falls back to profiler.fps when displayFps is omitted
      updateFps(true, undefined, 47.8);
      expect(badge.textContent).toBe('48 FPS');
      expect(badge.dataset.tier).toBe('warn');

      updateFps(false, 60);
      expect(badge.classList.contains('sg-hidden')).toBe(true);
      expect(createdCount).toBe(countAfterInit);

      ui.dispose();
    } finally {
      MockDocument.prototype.createElement = origCreate;
    }
  });

  it('keeps QA button and daylight slider unobstructed and free of screen-hold braking during active tilt mode', async () => {
    expect(HUD_STYLES).toMatch(
      /\.sg-sunset-track-wrap\.sg-sunset-scrubbable\s+\.sg-sunset-sun-marker\s*\{[^}]*pointer-events:\s*auto/,
    );

    class MockSensorHost extends MockKeyboardTarget implements TiltPermissionHost {
      isSecureContext = true;
      orientation = 0;
      navigator = { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)' };
      DeviceOrientationEvent = {};
      DeviceMotionEvent = {};
    }

    const doc = new MockDocument();
    const mount = doc.createElement('div');
    const bus = new EventBus<SimEventMap>();
    const onScrubClockRatio = vi.fn();
    const sensorHost = new MockSensorHost();

    const viewportTarget = new MockKeyboardTarget();
    const input = new InputManager();
    const frameState = createInputFrameState();
    input.attach(sensorHost, viewportTarget, sensorHost);
    await input.enableTilt();
    sensorHost.dispatch('deviceorientation', { alpha: 0, beta: 30, gamma: 0 });
    expect(input.tiltStatus).toBe('active');

    const ui = new GameUI(mount as unknown as HTMLElement, bus, {
      ...makeBaseCallbacks(),
      onScrubClockRatio,
    });
    const panel = new DevPanel(
      mount as unknown as HTMLElement,
      {
        onSelectStage: vi.fn(),
        onSelectStageFlow: vi.fn(),
        onSetAutoTimerEnabled: vi.fn(),
        onSetTimeScale: vi.fn(),
        onStepSingleTick: vi.fn(),
      },
      sensorHost,
    );

    const wrap = mount.findByClass('sg-sunset-track-wrap')!;
    const sunLane = mount.findByClass('sg-sunset-sun-lane')!;
    const sunMarker = mount.findByClass('sg-sunset-sun-marker')!;
    const toggleBtn = mount.findByClass('sg-dev-toggle')!;
    sunLane.rectProvider = () => ({ left: 100, width: 200, top: 10, height: 0 });

    // 1. Interacting with the QA button opens the QA drawer and never triggers tilt screen-hold brake
    toggleBtn.dispatch('click');
    expect(panel.isOpen).toBe(true);
    viewportTarget.dispatch('pointerdown', {
      pointerId: 1,
      button: 0,
      clientX: 300,
      clientY: 600,
      isPrimary: true,
      target: toggleBtn,
    });
    input.sampleFrameInto(frameState);
    expect(frameState.brakeHeld).toBe(false);
    expect(frameState.brakeAmount).toBe(0);

    // 2. Scrubbing the daylight slider (including via the sun marker) updates clock ratio cleanly with zero braking
    const scrubStop = vi.fn();
    wrap.dispatch('pointerdown', {
      pointerId: 2,
      button: 0,
      clientX: 200,
      clientY: 20,
      stopPropagation: scrubStop,
      preventDefault: vi.fn(),
    });
    expect(scrubStop).toHaveBeenCalledTimes(1);
    expect(onScrubClockRatio).toHaveBeenLastCalledWith(0.5);

    viewportTarget.dispatch('pointerdown', {
      pointerId: 2,
      button: 0,
      clientX: 200,
      clientY: 20,
      isPrimary: true,
      target: sunMarker,
    });
    input.sampleFrameInto(frameState);
    expect(frameState.brakeHeld).toBe(false);
    expect(frameState.brakeAmount).toBe(0);

    wrap.dispatch('pointerup', { pointerId: 2, stopPropagation: scrubStop });
    expect(wrap.classList.contains('sg-sunset-scrubbing')).toBe(false);

    panel.dispose();
    ui.dispose();
    input.detach();
  });

  it('scopes the Stage dropdown to the selected Campaign level (including Level Entry and Goal) and removes the standalone Goal button', () => {
    let createdCount = 0;
    const origCreate = MockDocument.prototype.createElement;
    MockDocument.prototype.createElement = function (tag: string): MockElement {
      createdCount++;
      return origCreate.call(this, tag);
    };
    try {
      const doc = new MockDocument();
      const mount = doc.createElement('div');
      const keyboardTarget = new MockKeyboardTarget();
      const onSelectStage = vi.fn();
      const onSelectCampaignLevel = vi.fn();

      const panel = new DevPanel(
        mount as unknown as HTMLElement,
        {
          onSelectStage,
          onSelectStageFlow: vi.fn(),
          onSetAutoTimerEnabled: vi.fn(),
          onSetTimeScale: vi.fn(),
          onStepSingleTick: vi.fn(),
          onSelectCampaignLevel,
        },
        keyboardTarget,
      );

      expect(mount.findByClass('sg-dev-campaign-row')).toBeNull();
      expect(mount.findAllByClass('sg-dev-btn').find((el) => el.textContent === 'Goal')).toBeUndefined();

      const selects = mount.findAllByClass('sg-dev-select');
      expect(selects).toHaveLength(2);
      const campSelect = selects[0]!;
      const stageSelect = selects[1]!;
      const meta = mount.findByClass('sg-dev-meta')!;
      expect(campSelect.getAttribute('aria-label')).toBe('Campaign Level');
      expect(campSelect.children).toHaveLength(12);
      expect(campSelect.children[0]!.textContent).toContain('Morning Meadow');
      expect(campSelect.children[11]!.textContent).toContain('Sunset Summit');

      // Initializes directly with Level 1 stages: Level Entry, allowed stages, Finish Basin (Goal)
      expect(stageSelect.children.map((o) => o.value)).toEqual([
        QA_LEVEL_ENTRY_STAGE_VALUE,
        'meadow-bowl',
        'meadow-cruiser',
        GOAL_STAGE_ID,
      ]);
      expect(stageSelect.children.map((o) => o.textContent)).toEqual([
        'Level Entry (Start)',
        'Morning Meadow Bowl',
        'Morning Meadow Run',
        'Finish Basin (Goal)',
      ]);

      campSelect.value = '6';
      campSelect.dispatch('change');
      expect(onSelectCampaignLevel).toHaveBeenCalledWith(6);

      // Switching to Level 8 dynamically updates Stage options and readout
      panel.update({
        simState: makeMockSimState({
          activeStageId: 'glacier-chute',
          isLevelEntry: true,
          hasFork: false,
          nextLeftStageId: 'glacier-chute',
        }),
        overlayMode: 'playing',
        selectedStageId: QA_LEVEL_ENTRY_STAGE_VALUE,
        stageFlow: 'normal',
        autoTimerEnabled: true,
        timeScale: 1,
        campaignLevel: 8,
      });
      expect(campSelect.value).toBe('8');
      expect(stageSelect.children.map((o) => o.value)).toEqual([
        QA_LEVEL_ENTRY_STAGE_VALUE,
        'glacier-moraine',
        'glacier-chute',
        'glacier-squall',
        GOAL_STAGE_ID,
      ]);
      expect(stageSelect.value).toBe(QA_LEVEL_ENTRY_STAGE_VALUE);
      expect(meta.textContent).toMatch(/^Level Entry · Next: /);
      const goalOpt = stageSelect.children.find((o) => o.value === GOAL_STAGE_ID)!;
      expect(goalOpt.disabled).toBe(false);

      // Zero DOM allocations on steady-state update when campaignLevel is unchanged
      const countAfterLevel8 = createdCount;
      panel.update({
        simState: makeMockSimState({
          activeStageId: 'glacier-chute',
          isLevelEntry: false,
          hasFork: false,
          nextLeftStageId: 'glacier-moraine',
        }),
        overlayMode: 'playing',
        selectedStageId: 'glacier-chute',
        stageFlow: 'normal',
        autoTimerEnabled: true,
        timeScale: 1,
        campaignLevel: 8,
      });
      expect(createdCount).toBe(countAfterLevel8);
      expect(stageSelect.value).toBe('glacier-chute');

      // Selecting Level Entry, regular stage, and Goal forwards exact values
      stageSelect.value = QA_LEVEL_ENTRY_STAGE_VALUE;
      stageSelect.dispatch('change');
      expect(onSelectStage).toHaveBeenLastCalledWith(QA_LEVEL_ENTRY_STAGE_VALUE);
      stageSelect.value = 'glacier-chute';
      stageSelect.dispatch('change');
      expect(onSelectStage).toHaveBeenLastCalledWith('glacier-chute');
      stageSelect.value = GOAL_STAGE_ID;
      stageSelect.dispatch('change');
      expect(onSelectStage).toHaveBeenLastCalledWith(GOAL_STAGE_ID);

      // Gameover disables the Goal option inside the Stage dropdown
      panel.update({
        simState: makeMockSimState({ activeStageId: 'glacier-chute' }),
        overlayMode: 'gameover',
        selectedStageId: 'glacier-chute',
        stageFlow: 'normal',
        autoTimerEnabled: true,
        timeScale: 1,
        campaignLevel: 8,
      });
      expect(goalOpt.disabled).toBe(true);

      // Endless mode (campaignLevel: 0) switches back to the 5 Endless base stages
      panel.update({
        simState: makeMockSimState({ activeStageId: 'powder-bowl' }),
        overlayMode: 'playing',
        selectedStageId: 'powder-bowl',
        stageFlow: 'normal',
        autoTimerEnabled: true,
        timeScale: 1,
        campaignLevel: 0,
      });
      expect(stageSelect.children.map((o) => o.value)).toEqual([...STAGE_ORDER]);
      expect(stageSelect.children.some((o) => o.value === GOAL_STAGE_ID)).toBe(false);
      expect(stageSelect.children.some((o) => o.value === QA_LEVEL_ENTRY_STAGE_VALUE)).toBe(false);

      panel.dispose();
      expect(keyboardTarget.listenerCount('keydown')).toBe(0);
      expect(mount.children).toHaveLength(0);
    } finally {
      MockDocument.prototype.createElement = origCreate;
    }
  });

  it('clears all saved skigame:* state defensively without touching unrelated keys', () => {
    const store = new Map<string, string>([
      [CAMPAIGN_PROGRESS_STORAGE_KEY, '{"highestUnlockedLevel":6}'],
      [TILT_PREF_STORAGE_KEY, 'true'],
      [DEV_MODE_STORAGE_KEY, 'true'],
      ['skigame:futureKey', '123'],
      ['otherApp:setting', 'keep'],
    ]);
    const storage = {
      get length() {
        return store.size;
      },
      key: (i: number): string | null => Array.from(store.keys())[i] ?? null,
      removeItem: (key: string): void => {
        store.delete(key);
      },
    };

    clearAllSavedState(storage);
    expect(store.has(CAMPAIGN_PROGRESS_STORAGE_KEY)).toBe(false);
    expect(store.has(TILT_PREF_STORAGE_KEY)).toBe(false);
    expect(store.has(DEV_MODE_STORAGE_KEY)).toBe(false);
    expect(store.has('skigame:futureKey')).toBe(false);
    expect(store.get('otherApp:setting')).toBe('keep');

    expect(() => clearAllSavedState(null)).not.toThrow();
    const throwingStorage = {
      get length(): number {
        throw new Error('blocked');
      },
      key: (): string | null => {
        throw new Error('blocked');
      },
      removeItem: (): void => {
        throw new Error('blocked');
      },
    };
    expect(() => clearAllSavedState(throwingStorage)).not.toThrow();
  });

  it('mounts Reset Saved State button only when callback is provided, invokes it, and cleans up on dispose', () => {
    const doc = new MockDocument();
    const mountWithout = doc.createElement('div');
    const panelWithout = new DevPanel(
      mountWithout as unknown as HTMLElement,
      {
        onSelectStage: vi.fn(),
        onSelectStageFlow: vi.fn(),
        onSetAutoTimerEnabled: vi.fn(),
        onSetTimeScale: vi.fn(),
        onStepSingleTick: vi.fn(),
      },
      null,
    );
    expect(mountWithout.findByClass('sg-dev-reset-btn')).toBeNull();
    panelWithout.dispose();

    const mountWith = doc.createElement('div');
    const onResetSavedState = vi.fn();
    const panelWith = new DevPanel(
      mountWith as unknown as HTMLElement,
      {
        onSelectStage: vi.fn(),
        onSelectStageFlow: vi.fn(),
        onSetAutoTimerEnabled: vi.fn(),
        onSetTimeScale: vi.fn(),
        onStepSingleTick: vi.fn(),
        onResetSavedState,
      },
      null,
    );
    const resetBtn = mountWith.findByClass('sg-dev-reset-btn')!;
    expect(resetBtn).not.toBeNull();
    expect(resetBtn.textContent).toBe('Reset Saved State');
    expect(resetBtn.listenerCount('click')).toBe(1);
    resetBtn.dispatch('click');
    expect(onResetSavedState).toHaveBeenCalledTimes(1);

    panelWith.dispose();
    expect(resetBtn.listenerCount('click')).toBe(0);
    expect(HUD_STYLES).toContain('.sg-dev-reset-btn');
  });

  it('normalizes whitespace/case in dev mode prefs and binds stage label for/id (BUG-UI-12)', () => {
    expect(readSavedDevModePref({ getItem: () => ' TRUE ' })).toBe(true);
    expect(readSavedDevModePref({ getItem: () => ' 1 ' })).toBe(true);
    expect(readSavedDevModePref({ getItem: () => ' False ' })).toBe(false);
    expect(readSavedDevModePref({ getItem: () => ' 0 ' })).toBe(false);
    expect(resolveDevModeEnabled(false, '?dev=TRUE')).toBe(true);
    expect(resolveDevModeEnabled(true, '?dev= FALSE ')).toBe(false);

    const doc = new MockDocument();
    const mount = doc.createElement('div');
    const panel = new DevPanel(
      mount as unknown as HTMLElement,
      {
        onSelectStage: vi.fn(),
        onSelectStageFlow: vi.fn(),
        onSetAutoTimerEnabled: vi.fn(),
        onSetTimeScale: vi.fn(),
        onStepSingleTick: vi.fn(),
      },
      null,
    );
    const stageSelect = mount.findByClass('sg-dev-select')!;
    const labels = mount.findAllByClass('sg-dev-label').filter((el) => el.tagName === 'LABEL');
    expect(stageSelect.id).toBe('sg-dev-stage-select');
    expect(labels.some((lbl) => lbl.getAttribute('for') === stageSelect.id)).toBe(true);
    panel.dispose();
  });

  it('mounts FPS Display switch only when callback is provided, toggles it, and disposes cleanly', () => {
    const doc = new MockDocument();
    const mountWithout = doc.createElement('div');
    const panelWithout = new DevPanel(
      mountWithout as unknown as HTMLElement,
      {
        onSelectStage: vi.fn(),
        onSelectStageFlow: vi.fn(),
        onSetAutoTimerEnabled: vi.fn(),
        onSetTimeScale: vi.fn(),
        onStepSingleTick: vi.fn(),
      },
      null,
    );
    expect(mountWithout.findByClass('sg-dev-fps-switch')).toBeNull();
    panelWithout.dispose();

    const mountWith = doc.createElement('div');
    const onSetFpsDisplayEnabled = vi.fn();
    const panelWith = new DevPanel(
      mountWith as unknown as HTMLElement,
      {
        onSelectStage: vi.fn(),
        onSelectStageFlow: vi.fn(),
        onSetAutoTimerEnabled: vi.fn(),
        onSetFpsDisplayEnabled,
        onSetTimeScale: vi.fn(),
        onStepSingleTick: vi.fn(),
      },
      null,
    );
    const fpsSwitch = mountWith.findByClass('sg-dev-fps-switch')!;
    expect(fpsSwitch.getAttribute('role')).toBe('switch');
    expect(fpsSwitch.getAttribute('aria-label')).toBe('FPS Display');
    expect(fpsSwitch.dataset.checked).toBe('false');
    expect(fpsSwitch.getAttribute('aria-checked')).toBe('false');
    expect(fpsSwitch.listenerCount('click')).toBe(1);

    fpsSwitch.dispatch('click');
    expect(onSetFpsDisplayEnabled).toHaveBeenLastCalledWith(true);

    panelWith.update({
      simState: makeMockSimState(),
      overlayMode: 'playing',
      selectedStageId: 'powder-bowl',
      stageFlow: 'normal',
      autoTimerEnabled: true,
      fpsDisplayEnabled: true,
      timeScale: 1,
    });
    expect(fpsSwitch.dataset.checked).toBe('true');
    expect(fpsSwitch.getAttribute('aria-checked')).toBe('true');

    fpsSwitch.dispatch('click');
    expect(onSetFpsDisplayEnabled).toHaveBeenLastCalledWith(false);

    panelWith.dispose();
    expect(fpsSwitch.listenerCount('click')).toBe(0);
  });

  it('mounts Telemetry switch only when callback is provided, toggles it, and disposes cleanly', () => {
    const doc = new MockDocument();
    const mountWithout = doc.createElement('div');
    const panelWithout = new DevPanel(
      mountWithout as unknown as HTMLElement,
      {
        onSelectStage: vi.fn(),
        onSelectStageFlow: vi.fn(),
        onSetAutoTimerEnabled: vi.fn(),
        onSetTimeScale: vi.fn(),
        onStepSingleTick: vi.fn(),
      },
      null,
    );
    expect(mountWithout.findByClass('sg-dev-telemetry-switch')).toBeNull();
    panelWithout.dispose();

    const mountWith = doc.createElement('div');
    const onSetTelemetryEnabled = vi.fn();
    const panelWith = new DevPanel(
      mountWith as unknown as HTMLElement,
      {
        onSelectStage: vi.fn(),
        onSelectStageFlow: vi.fn(),
        onSetAutoTimerEnabled: vi.fn(),
        onSetTelemetryEnabled,
        onSetTimeScale: vi.fn(),
        onStepSingleTick: vi.fn(),
      },
      null,
    );
    const telemetrySwitch = mountWith.findByClass('sg-dev-telemetry-switch')!;
    expect(telemetrySwitch.getAttribute('role')).toBe('switch');
    expect(telemetrySwitch.getAttribute('aria-label')).toBe('Telemetry Panel');
    expect(telemetrySwitch.dataset.checked).toBe('false');
    expect(telemetrySwitch.getAttribute('aria-checked')).toBe('false');
    expect(telemetrySwitch.listenerCount('click')).toBe(1);

    telemetrySwitch.dispatch('click');
    expect(onSetTelemetryEnabled).toHaveBeenLastCalledWith(true);

    panelWith.update({
      simState: makeMockSimState(),
      overlayMode: 'playing',
      selectedStageId: 'powder-bowl',
      stageFlow: 'normal',
      autoTimerEnabled: true,
      telemetryEnabled: true,
      timeScale: 1,
    });
    expect(telemetrySwitch.dataset.checked).toBe('true');
    expect(telemetrySwitch.getAttribute('aria-checked')).toBe('true');

    telemetrySwitch.dispatch('click');
    expect(onSetTelemetryEnabled).toHaveBeenLastCalledWith(false);

    panelWith.dispose();
    expect(telemetrySwitch.listenerCount('click')).toBe(0);
  });

  it('mounts Pacing Experiment dropdown only when callback is provided, syncs mode, and disposes cleanly', () => {
    const doc = new MockDocument();
    const mountWithout = doc.createElement('div');
    const panelWithout = new DevPanel(
      mountWithout as unknown as HTMLElement,
      {
        onSelectStage: vi.fn(),
        onSelectStageFlow: vi.fn(),
        onSetAutoTimerEnabled: vi.fn(),
        onSetTimeScale: vi.fn(),
        onStepSingleTick: vi.fn(),
      },
      null,
    );
    expect(
      mountWithout.findAllByClass('sg-dev-select').find((el) => el.id === 'sg-dev-pacing-select') ??
        null,
    ).toBeNull();
    panelWithout.dispose();

    const mountWith = doc.createElement('div');
    const onSelectPacingMode = vi.fn();
    const panelWith = new DevPanel(
      mountWith as unknown as HTMLElement,
      {
        onSelectStage: vi.fn(),
        onSelectStageFlow: vi.fn(),
        onSetAutoTimerEnabled: vi.fn(),
        onSelectPacingMode,
        onSetTimeScale: vi.fn(),
        onStepSingleTick: vi.fn(),
      },
      null,
    );
    const pacingSelect = mountWith
      .findAllByClass('sg-dev-select')
      .find((el) => el.id === 'sg-dev-pacing-select')!;
    expect(pacingSelect).toBeDefined();
    expect(pacingSelect.id).toBe('sg-dev-pacing-select');
    expect(pacingSelect.children.map((o) => o.value)).toEqual([
      'baseline',
      'bag2zone',
      'director',
      'forks',
      'setpieces',
      'chapter-arc',
      'all',
    ]);
    expect(pacingSelect.children.find((o) => o.value === 'all')?.textContent).toBe(
      'All Pacing (Default)',
    );
    expect(pacingSelect.children.find((o) => o.value === 'baseline')?.textContent).toBe(
      'Baseline (Legacy)',
    );
    expect(makeMockSimState().pacingMode).toBe('all');
    expect(pacingSelect.listenerCount('change')).toBe(1);

    pacingSelect.value = 'forks';
    pacingSelect.dispatch('change');
    expect(onSelectPacingMode).toHaveBeenLastCalledWith('forks');

    panelWith.update({
      simState: makeMockSimState(),
      overlayMode: 'playing',
      selectedStageId: 'powder-bowl',
      stageFlow: 'normal',
      autoTimerEnabled: true,
      pacingMode: 'chapter-arc',
      timeScale: 1,
    });
    expect(pacingSelect.value).toBe('chapter-arc');

    panelWith.dispose();
    expect(pacingSelect.listenerCount('change')).toBe(0);
  });

  it('renders TelemetryPanelView with displayFps, CPU timings, simSteps, canvas metrics, and zero DOM allocs', () => {
    let createdCount = 0;
    const origCreate = MockDocument.prototype.createElement;
    MockDocument.prototype.createElement = function (tag: string): MockElement {
      createdCount++;
      return origCreate.call(this, tag);
    };
    try {
      const doc = new MockDocument();
      const mount = doc.createElement('div');
      const bus = new EventBus<SimEventMap>();
      const ui = new GameUI(mount as unknown as HTMLElement, bus, {
        onStart: vi.fn(),
        onResume: vi.fn(),
        onRestart: vi.fn(),
        onSelectSkier: vi.fn(),
        onTogglePause: vi.fn(),
        onToggleBlizzard: vi.fn(),
        onToggleDebugDraw: vi.fn(),
        onToggleTelemetry: vi.fn(),
        onSetTiltEnabled: vi.fn(),
      });
      const panel = mount.findByClass('sg-telemetry')!;
      expect(panel.classList.contains('sg-hidden')).toBe(true);
      const countAfterInit = createdCount;

      const rowMap = (): Map<string, string> => {
        const out = new Map<string, string>();
        for (const row of panel.findAllByClass('sg-tele-row')) {
          const key = row.findByClass('sg-tele-key')?.textContent ?? '';
          const val = row.findByClass('sg-tele-val')?.textContent ?? '';
          out.set(key, val);
        }
        return out;
      };

      ui.update(
        {
          simState: makeMockSimState(),
          profiler: {
            frameMs: 5.4,
            simMs: 1.8,
            renderMs: 2.9,
            streamMs: 0.7,
            avgFrameMs: 6.2,
            avgSimMs: 1.5,
            avgRenderMs: 2.7,
            maxFrameMs: 9.0,
            maxSimMs: 2.2,
            fps: 161.3,
            simSteps: 2,
          },
          renderStats: {
            ...createRenderTelemetryStats(),
            drawCalls: 42,
            triangles: 18450,
            canvasWidth: 2732,
            canvasHeight: 2048,
            pixelRatio: 2,
            antialias: true,
          },
          leakStatus: createLeakCheckStatus(),
          hasSteered: true,
          debugDrawEnabled: false,
          telemetryVisible: true,
          displayFps: 30.2,
          tiltEnabled: false,
          tiltStatus: 'inactive',
          overlayMode: 'playing',
        },
        0.033,
      );

      expect(panel.classList.contains('sg-hidden')).toBe(false);
      let rows = rowMap();
      expect(rows.get('FPS')).toBe('30.2');
      expect(rows.get('CPU (cur/avg)')).toBe('5.40 / 6.20 ms');
      expect(rows.get('Sim/Rnd/Strm')).toBe('1.80/2.90/0.70 (2x)');
      expect(rows.get('Canvas')).toBe('2732×2048 @2x AA');
      expect(rows.get('Draws / Tris')).toBe('42 / 18.4k');

      // Fallback to profiler.fps when displayFps omitted, fractional DPR without AA
      ui.update(
        {
          simState: makeMockSimState(),
          profiler: { ...ZERO_PROFILER, fps: 47.8, simSteps: 1 },
          renderStats: {
            ...createRenderTelemetryStats(),
            drawCalls: 30,
            triangles: 900,
            canvasWidth: 1688,
            canvasHeight: 780,
            pixelRatio: 1.5,
            antialias: false,
          },
          leakStatus: createLeakCheckStatus(),
          hasSteered: true,
          debugDrawEnabled: false,
          telemetryVisible: true,
          tiltEnabled: false,
          tiltStatus: 'inactive',
          overlayMode: 'playing',
        },
        0.016,
      );
      rows = rowMap();
      expect(rows.get('FPS')).toBe('47.8');
      expect(rows.get('Sim/Rnd/Strm')).toBe('0.00/0.00/0.00 (1x)');
      expect(rows.get('Canvas')).toBe('1688×780 @1.50x');
      expect(rows.get('Draws / Tris')).toBe('30 / 900');

      // Headless / 0x0 canvas renders em dash
      ui.update(
        {
          simState: makeMockSimState(),
          profiler: ZERO_PROFILER,
          renderStats: createRenderTelemetryStats(),
          leakStatus: createLeakCheckStatus(),
          hasSteered: true,
          debugDrawEnabled: false,
          telemetryVisible: true,
          tiltEnabled: false,
          tiltStatus: 'inactive',
          overlayMode: 'playing',
        },
        0.016,
      );
      expect(rowMap().get('Canvas')).toBe('—');
      expect(createdCount).toBe(countAfterInit);

      ui.dispose();
    } finally {
      MockDocument.prototype.createElement = origCreate;
    }
  });
});
