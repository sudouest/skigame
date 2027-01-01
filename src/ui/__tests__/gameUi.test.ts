import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../core/eventBus';
import type { ProfilerSnapshot } from '../../core/profiler';
import { createMutablePlayerIntent, type SimEventMap } from '../../sim/contracts';
import { SkiSimulation } from '../../sim/skiSimulation';
import { createStubSimState } from '../../test/simTestFixtures';
import { playedChaptersToMask } from '../campaignProgress';
import { GameUI } from '../gameUi';
import type { DeviceInputCapabilities } from '../hudFormatting';
import {
  RIBBON_TEXT_PATH_D,
  SVG_SPRITE_SHEET_HTML,
  svgRibbonBanner,
} from '../svgSpriteSheet';
import { HUD_STYLES } from './loadHudStyles';
import {
  createLeakCheckStatus,
  createRenderTelemetryStats,
  type GameUICallbacks,
  type WorldToScreenProjector,
} from '../types';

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
  clientWidth = 1000;
  clientHeight = 700;
  textContent = '';
  innerHTML = '';
  type = '';
  src = '';
  inert = false;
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

  dispatch(type: string, ev?: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(ev);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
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

  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 200, height: 24 };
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
}

class MockDocument {
  createdCount = 0;
  activeElement: MockElement | null = null;
  private readonly listeners = new Map<string, Set<(ev?: unknown) => void>>();
  createElement(tag: string): MockElement {
    this.createdCount++;
    return new MockElement(tag, this);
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
  dispatch(type: string, ev?: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(ev);
    }
  }
  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

describe('Storybook GameUI lifecycle, two-pill HUD, pooled world-space popups, and dispose', () => {
  it('mounts parchment & carved-wood pills with zero per-frame DOM node creation and clean dispose()', () => {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ seed: 42, gameMode: 'sunset', eventBus });

    let startCalls = 0;
    let selectedSkier = '';
    const tiltCalls: boolean[] = [];
    const callbacks: GameUICallbacks = {
      onStart: () => {
        startCalls++;
      },
      onResume: () => {},
      onRestart: () => {},
      onSelectSkier: (id) => {
        selectedSkier = id;
      },
      onTogglePause: () => {},
      onToggleBlizzard: () => {},
      onToggleDebugDraw: () => {},
      onToggleTelemetry: () => {},
      onSetTiltEnabled: (enabled) => {
        tiltCalls.push(enabled);
      },
    };

    const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, callbacks);
    const createdAtInit = doc.createdCount;
    expect(eventBus.listenerCount()).toBe(4);
    expect(mountEl.children.length).toBe(1);

    // Unified carved-wood parchment HUD bar (score | sunset progress bar | pause); zero carry/numeric-clock/legacy chrome
    expect(mountEl.findByClass('sg-hud-bar')).toHaveLength(1);
    expect(mountEl.findByClass('sg-bar-flourish')).toHaveLength(2);
    expect(mountEl.findByClass('sg-sunset-track-wrap')).toHaveLength(1);
    expect(mountEl.findByClass('sg-sunset-sun-marker')).toHaveLength(1);
    expect(mountEl.findByClass('sg-btn-pause')).toHaveLength(1);
    expect(mountEl.findByClass('sg-bag-count')).toHaveLength(0);
    expect(mountEl.findByClass('sg-bag-seg')).toHaveLength(0);
    expect(mountEl.findByClass('sg-clock-time')).toHaveLength(0);
    expect(mountEl.findByClass('sg-hud-pill-left')).toHaveLength(0);
    expect(mountEl.findByClass('sg-hud-pill-right')).toHaveLength(0);
    expect(mountEl.findByClass('sg-combo-badge')).toHaveLength(0);
    expect(mountEl.findByClass('sg-broadcast-ribbon')).toHaveLength(0);
    expect(mountEl.findByClass('sg-stage-pill')).toHaveLength(0);
    expect(mountEl.findByClass('sg-world-pickup')).toHaveLength(0);
    expect(mountEl.findByClass('sg-world-delivery')).toHaveLength(4);

    // Decluttered modal: no standalone tilt, snow, debug, stats buttons, inline controls box, or shifting steer status text
    expect(mountEl.findByClass('sg-btn-tilt')).toHaveLength(0);
    expect(mountEl.findByClass('sg-btn-snow')).toHaveLength(0);
    expect(mountEl.findByClass('sg-btn-debug')).toHaveLength(0);
    expect(mountEl.findByClass('sg-btn-stats')).toHaveLength(0);
    expect(mountEl.findByClass('sg-controls-box')).toHaveLength(0);
    expect(mountEl.findByClass('sg-steer-status')).toHaveLength(0);
    expect(mountEl.findByClass('sg-btn-steer-drag')[0]!.textContent).toBe('Standard');
    expect(mountEl.findByClass('sg-topbar')[0]!.classList.contains('sg-hidden')).toBe(true);

    // Title ribbon banner & chapter caption (no redundant kicker subtitle or surrounding sprigs)
    expect(mountEl.findByClass('sg-modal-title')[0]!.textContent).toBe('Before Sunset');
    expect(mountEl.findByClass('sg-modal-kicker')).toHaveLength(0);
    expect(mountEl.findByClass('sg-sub-sprig')).toHaveLength(0);
    expect(mountEl.findByClass('sg-modal-sub')[0]!.textContent).toBe(
      'Chapter 1 · Morning Meadow — Novice Trail',
    );
    expect(mountEl.findByClass('sg-chapter-stamp')).toHaveLength(12);
    expect(mountEl.findByClass('sg-cover-stage')).toHaveLength(1);
    expect(mountEl.findByClass('sg-cover-tap-hint')).toHaveLength(0);
    expect(mountEl.findByClass('sg-bookmark-wrap')).toHaveLength(2);
    expect(mountEl.findByClass('sg-pause-scrim')).toHaveLength(1);
    expect(mountEl.findByClass('sg-turn-sheet')).toHaveLength(0);
    // Settings dialog sits directly on .sg-root (above DevPanel stacking context)
    const rootEl = mountEl.findByClass('sg-root')[0]!;
    const settingsBackdropEl = mountEl.findByClass('sg-settings-backdrop')[0]!;
    expect(settingsBackdropEl.parentElement).toBe(rootEl);

    const profiler: ProfilerSnapshot = {
      frameMs: 4.2,
      simMs: 1.1,
      renderMs: 2.8,
      streamMs: 0.3,
      avgFrameMs: 16.6,
      avgSimMs: 1.0,
      avgRenderMs: 2.5,
      maxFrameMs: 8.0,
      maxSimMs: 2.0,
      fps: 60.2,
      simSteps: 1,
    };
    const renderStats = {
      ...createRenderTelemetryStats(),
      drawCalls: 28,
      triangles: 12500,
      activeChunks: 12,
      activeObjects: 16,
      activeResources: 24,
      geometries: 10,
      textures: 3,
    };
    const leakStatus = {
      ...createLeakCheckStatus(),
      hasRun: true,
      totalLeaks: 0,
    };

    // Trimmed 4-tier skier roster renders in progression order with portrait, name, tier badge, and tagline (no stat bars/numbers)
    const skierCards = mountEl.findByClass('sg-skier-card');
    expect(skierCards.map((c) => c.dataset.skierId)).toEqual([
      'skier_badger',
      'skier_gnome',
      'skier_fox',
      'skier_jackalope',
    ]);
    expect(mountEl.findByClass('sg-skier-meta')).toHaveLength(0);
    expect(mountEl.findByClass('sg-skier-perk')).toHaveLength(0);
    expect(skierCards.map((c) => c.findByClass('sg-skier-name')[0]!.textContent)).toEqual([
      'Badger',
      'Gnome',
      'Fox',
      'Jackalope',
    ]);
    expect(skierCards.map((c) => c.findByClass('sg-skier-tier')[0]!.textContent)).toEqual([
      'Novice',
      'Intermediate',
      'Expert',
      'Master',
    ]);
    expect(skierCards.map((c) => c.findByClass('sg-skier-tier')[0]!.style.backgroundColor)).toEqual([
      '#3F735B',
      '#3E6E8C',
      '#B55820',
      '#B83A2D',
    ]);
    expect(skierCards.map((c) => c.findByClass('sg-skier-tagline')[0]!.textContent)).toEqual([
      'Steady grip on steep slopes.',
      'Smooth, nimble carving.',
      'Fast, sharp, and agile.',
      'Blistering speed on the edge.',
    ]);
    const portraits = mountEl.findByClass('sg-skier-portrait');
    expect(portraits).toHaveLength(4);
    for (const portrait of portraits) {
      expect(portrait.innerHTML).toContain('<svg');
    }

    // Opaque '?' Controls & Help book page toggles cleanly with zero DOM allocations and adapts to capabilities/mode
    const overlayEl = mountEl.findByClass('sg-overlay')[0]!;
    const menuPage = mountEl.findByClass('sg-menu-page')[0]!;
    const helpBtn = mountEl.findByClass('sg-btn-help')[0]!;
    const helpPage = mountEl.findByClass('sg-help-page')[0]!;
    const helpCloseBtn = mountEl.findByClass('sg-cover-back-tab')[0]!;
    const helpGroups = helpPage.findByClass('sg-help-group');
    expect(helpPage.classList.contains('sg-hidden')).toBe(true);
    expect(helpBtn.attributes['aria-expanded']).toBe('false');
    helpBtn.click();
    expect(helpPage.classList.contains('sg-hidden')).toBe(false);
    expect(helpPage.classList.contains('sg-page-flip-fwd')).toBe(false);
    expect(helpPage.classList.contains('sg-page-flip-back')).toBe(false);
    expect(menuPage.classList.contains('sg-page-flip-fwd')).toBe(true);
    expect(overlayEl.dataset.mode).toBe('help');
    expect(helpBtn.attributes['aria-expanded']).toBe('true');
    const initialPrimaryHeading = helpGroups[0]!.findByClass('sg-help-heading')[0]!.textContent;
    const initialPrimaryHtml = helpGroups[0]!.findByClass('sg-help-lines')[0]!.innerHTML;
    expect(initialPrimaryHeading).toBe('Keyboard');
    expect(initialPrimaryHtml).toContain('A');
    expect(initialPrimaryHtml).toContain('D');
    expect(initialPrimaryHtml).toContain('S');
    expect(initialPrimaryHtml).toContain('Esc');
    expect(initialPrimaryHtml).not.toMatch(/jump/i);
    expect(initialPrimaryHtml).not.toContain('2-finger');
    expect(helpGroups[1]!.classList.contains('sg-hidden')).toBe(true);
    helpCloseBtn.click();
    expect(helpPage.classList.contains('sg-hidden')).toBe(false);
    expect(helpPage.classList.contains('sg-page-flip-fwd')).toBe(false);
    expect(helpPage.classList.contains('sg-page-flip-back')).toBe(false);
    expect(menuPage.classList.contains('sg-hidden')).toBe(false);
    expect(menuPage.classList.contains('sg-page-flip-back')).toBe(true);
    expect(helpBtn.attributes['aria-expanded']).toBe('false');
    helpBtn.click();
    expect(helpPage.classList.contains('sg-hidden')).toBe(false);
    expect(menuPage.classList.contains('sg-page-flip-fwd')).toBe(true);

    // Start + Skier selection + steering toggle controls (inside Settings popover)
    const settingsBtn = mountEl.findByClass('sg-btn-settings')[0]!;
    const settingsBackdrop = mountEl.findByClass('sg-settings-backdrop')[0]!;
    expect(settingsBackdrop.classList.contains('sg-hidden')).toBe(true);
    settingsBtn.click();
    expect(settingsBackdrop.classList.contains('sg-hidden')).toBe(false);
    mountEl.findByClass('sg-cta-primary')[0]!.click();
    expect(helpPage.classList.contains('sg-hidden')).toBe(true);
    expect(settingsBackdrop.classList.contains('sg-hidden')).toBe(true);
    skierCards[0]!.click();
    expect(selectedSkier).toBe('skier_badger');
    skierCards[3]!.click();
    expect(selectedSkier).toBe('skier_jackalope');
    mountEl.findByClass('sg-btn-steer-tilt')[0]!.click();
    mountEl.findByClass('sg-btn-steer-drag')[0]!.click();
    expect(startCalls).toBe(1);
    expect(tiltCalls).toEqual([true, false]);

    // Burst pickups above pool size recycle cleanly with 0 DOM allocations
    const sampleGifts = ['gift_common', 'gift_uncommon', 'gift_classic', 'gift_rare', 'gift_deluxe'] as const;
    for (let i = 0; i < 14; i++) {
      eventBus.emit('PRESENT_PICKED_UP', {
        presentDefId: sampleGifts[i % sampleGifts.length]!,
        worldX: 0,
        worldY: 0,
        worldZ: -i * 5,
        lockedPoints: i % 2 === 0 ? 200 : 50,
        timeBonusSec: 2,
        isGlowing: i % 2 === 0,
        carriedCount: (i % 12) + 1,
        maxCapacity: 12,
      });
    }

    // Re-open help momentarily to verify transition to 'playing' auto-closes it
    helpBtn.click();
    expect(helpPage.classList.contains('sg-hidden')).toBe(false);

    // Advance 9 seconds without steering -> lazy hint appears
    for (let s = 0; s < 9; s++) {
      ui.update(
        {
          simState: sim.getState(),
          profiler,
          renderStats,
          leakStatus,
          hasSteered: false,
          debugDrawEnabled: true,
          telemetryVisible: true,
          tiltEnabled: true,
          tiltStatus: 'active',
          overlayMode: 'playing',
        },
        1.0,
      );
    }

    expect(doc.createdCount).toBe(createdAtInit);
    expect(helpPage.classList.contains('sg-hidden')).toBe(true);
    expect(mountEl.findByClass('sg-topbar')[0]!.classList.contains('sg-hidden')).toBe(false);
    expect(mountEl.findByClass('sg-hint-pill')[0]!.classList.contains('sg-hidden')).toBe(false);
    expect(mountEl.findByClass('sg-hint-pill')[0]!.textContent).toContain('Tilt Device');
    expect(mountEl.findByClass('sg-hint-pill')[0]!.textContent).not.toMatch(/jump|tap|space/i);
    expect(helpGroups[0]!.findByClass('sg-help-heading')[0]!.textContent).toBe('Tilt to Steer');
    expect(helpGroups[0]!.findByClass('sg-help-lines')[0]!.innerHTML).not.toMatch(/jump|tap|space/i);
    expect(helpGroups[1]!.classList.contains('sg-hidden')).toBe(false);
    expect(mountEl.findByClass('sg-btn-steer-tilt')[0]!.attributes['aria-pressed']).toBe('true');
    expect(mountEl.findByClass('sg-btn-steer-drag')[0]!.attributes['aria-pressed']).toBe('false');
    expect(mountEl.findByClass('sg-telemetry')[0]!.classList.contains('sg-hidden')).toBe(false);
    expect(overlayEl.classList.contains('sg-hidden')).toBe(true);

    // Warning toast triggers if tilt fails while playing, and unsupported disables tilt segment
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'inactive',
        overlayMode: 'playing',
      },
      0.016,
    );
    mountEl.findByClass('sg-btn-steer-tilt')[0]!.click();
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'denied',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(mountEl.findByClass('sg-toast-pill')[0]!.classList.contains('sg-hidden')).toBe(false);

    // Paused bookmark & Gameover bookmark hide topbar, keep overlay mode explicit, and show live actions
    ui.update(
      {
        simState: { ...sim.getState(), paused: true },
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'paused',
      },
      0.016,
    );
    expect(mountEl.findByClass('sg-topbar')[0]!.classList.contains('sg-hidden')).toBe(true);
    expect(overlayEl.dataset.mode).toBe('paused');
    expect(mountEl.findByClass('sg-book-stage')[0]!.classList.contains('sg-hidden')).toBe(true);
    const pauseBookmark = mountEl.findByClass('sg-pause-bookmark-wrap')[0]!;
    expect(pauseBookmark.classList.contains('sg-hidden')).toBe(false);
    expect(pauseBookmark.findByClass('sg-bookmark-title')[0]!.textContent).toBe('Journey Paused');
    expect(pauseBookmark.findByClass('sg-bookmark-resume')[0]!.textContent).toBe('Resume Run');
    expect(pauseBookmark.findByClass('sg-bookmark-menu')[0]!.children[1]!.textContent).toBe('Main Menu');
    expect(pauseBookmark.findByClass('sg-bookmark-restart')).toHaveLength(0);
    expect(pauseBookmark.findByClass('sg-bookmark-help')).toHaveLength(0);
    expect(mountEl.findByClass('sg-steer-segment')[0]!.classList.contains('sg-hidden')).toBe(false);
    expect(mountEl.findByClass('sg-btn-steer-tilt')[0]!.dataset.disabled).toBe('true');

    ui.update(
      {
        simState: { ...sim.getState(), gameOver: true, paused: true },
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'gameover',
      },
      0.016,
    );
    expect(mountEl.findByClass('sg-topbar')[0]!.classList.contains('sg-hidden')).toBe(true);
    expect(overlayEl.dataset.mode).toBe('gameover');
    expect(mountEl.findByClass('sg-gameover-wrap')[0]!.classList.contains('sg-hidden')).toBe(false);
    expect(mountEl.findByClass('sg-gameover-restart')[0]!.textContent).toBe('Ski Again');
    expect(doc.createdCount).toBe(createdAtInit);

    ui.dispose();
    sim.dispose();
    expect(eventBus.listenerCount()).toBe(0);
    expect(mountEl.children.length).toBe(0);
  });

  function createHarness() {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ seed: 99, gameMode: 'sunset', eventBus });
    const callbacks: GameUICallbacks = {
      onStart: () => {},
      onResume: () => {},
      onRestart: () => {},
      onSelectSkier: () => {},
      onTogglePause: () => {},
      onToggleBlizzard: () => {},
      onToggleDebugDraw: () => {},
      onToggleTelemetry: () => {},
      onSetTiltEnabled: () => {},
    };
    const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, callbacks);
    const createdAtInit = doc.createdCount;
    const profiler: ProfilerSnapshot = {
      frameMs: 4.0,
      simMs: 1.0,
      renderMs: 2.5,
      streamMs: 0.5,
      avgFrameMs: 16.6,
      avgSimMs: 1.0,
      avgRenderMs: 2.5,
      maxFrameMs: 8.0,
      maxSimMs: 2.0,
      fps: 60,
      simSteps: 1,
    };
    const renderStats = createRenderTelemetryStats();
    const leakStatus = createLeakCheckStatus();
    const stepUi = (
      dtSec: number,
      projectWorldToScreen?: WorldToScreenProjector,
      overlayMode: 'start' | 'playing' | 'paused' | 'gameover' = 'playing',
    ): void => {
      ui.update(
        {
          simState: sim.getState(),
          profiler,
          renderStats,
          leakStatus,
          hasSteered: true,
          debugDrawEnabled: false,
          telemetryVisible: false,
          tiltEnabled: false,
          tiltStatus: 'inactive',
          overlayMode,
          projectWorldToScreen,
        },
        dtSec,
      );
    };
    const dispose = (): void => {
      ui.dispose();
      sim.dispose();
    };
    return { doc, mountEl, eventBus, sim, ui, createdAtInit, stepUi, dispose };
  }

  it('keeps the unified Score & Sunset Progress Bar visible, highlights Golden Glow, and smoothly animates sun travel, halo fade-in, color, and pulse', () => {
    const { doc, mountEl, sim, createdAtInit, stepUi, dispose } = createHarness();
    const hudBar = mountEl.findByClass('sg-hud-bar')[0]!;
    const scoreVal = mountEl.findByClass('sg-score-value')[0]!;
    const divider = mountEl.findByClass('sg-bar-divider')[0]!;
    const sunsetWrap = mountEl.findByClass('sg-sunset-track-wrap')[0]!;
    const sunsetRimGlow = mountEl.findByClass('sg-sunset-rim-glow')[0]!;
    const sunsetTrack = mountEl.findByClass('sg-sunset-track')[0]!;
    const skyWarmth = mountEl.findByClass('sg-sunset-sky-warmth')[0]!;
    const sunMarker = mountEl.findByClass('sg-sunset-sun-marker')[0]!;
    const sunHalo = mountEl.findByClass('sg-sunset-sun-halo')[0]!;
    const sunEmblem = mountEl.findByClass('sg-sunset-sun-emblem')[0]!;
    const vignette = mountEl.findByClass('sg-sunset-vignette')[0]!;
    const parseSunPct = (): number => {
      const m = /translate3d\(([^%]+)%,/.exec(sunMarker.style.transform ?? '');
      return m ? parseFloat(m[1]!) : -1;
    };

    const internal = sim.getState() as unknown as {
      score: number;
      clockEnabled: boolean;
      goldenGlowRemainingSec: number;
      goldenPickupsTotal: number;
      timeRemainingSec: number;
      maxTimeSec: number;
    };
    internal.score = 2550;
    internal.timeRemainingSec = 75;
    internal.maxTimeSec = 90;
    stepUi(0.016);

    expect(scoreVal.textContent).toBe('2,550');
    expect(hudBar.classList.contains('sg-golden-active')).toBe(false);
    expect(parseSunPct()).toBeCloseTo(16.67, 1);
    expect(parseFloat(skyWarmth.style.opacity ?? '-1')).toBe(0);
    expect(parseFloat(sunHalo.style.opacity ?? '-1')).toBe(0);
    expect(sunsetWrap.dataset.heat).toBe('cool');
    expect(sunsetWrap.dataset.urgency).toBe('normal');
    expect(vignette.classList.contains('sg-hidden')).toBe(true);
    const initialHudBorder = hudBar.style.borderColor;
    const initialTrackBorder = sunsetTrack.style.borderColor;
    const coolHaloBg = sunHalo.style.background;

    // Golden Glow highlights unified bar without changing border colors
    internal.goldenGlowRemainingSec = 5.4;
    stepUi(0.016);
    expect(hudBar.classList.contains('sg-golden-active')).toBe(true);
    expect(hudBar.style.borderColor).toBe(initialHudBorder);

    // Sun moves smoothly into warm zone -> halo fades in gradually and colors begin shifting
    internal.timeRemainingSec = 24.0;
    for (let f = 0; f < 45; f++) stepUi(0.016);
    expect(parseSunPct()).toBeGreaterThan(70);
    expect(parseFloat(skyWarmth.style.opacity ?? '0')).toBeGreaterThan(0.35);
    const warmHaloOpacity = parseFloat(sunHalo.style.opacity ?? '0');
    expect(warmHaloOpacity).toBeGreaterThan(0.15);
    expect(warmHaloOpacity).toBeLessThan(0.9);
    expect(sunHalo.style.background).not.toBe(coolHaloBg);
    expect(sunsetTrack.style.borderColor).toBe(initialTrackBorder);
    expect(sunsetWrap.dataset.heat).toBe('warm');

    // Nearing ridge (<= 15s) -> hotter halo, continuous warn state, unchanging border colors
    internal.timeRemainingSec = 14.0;
    for (let f = 0; f < 45; f++) stepUi(0.016);
    expect(parseFloat(sunHalo.style.opacity ?? '0')).toBeGreaterThan(warmHaloOpacity);
    expect(sunsetTrack.style.borderColor).toBe(initialTrackBorder);
    expect(sunsetWrap.dataset.heat).toBe('hot');
    expect(sunsetWrap.dataset.urgency).toBe('warn');

    // Last 5 seconds -> stronger rhythmic pulse scale, live halo red<->inky-blue color pulse, compositor rim glow
    internal.timeRemainingSec = 4.2;
    let maxCritScale = 1;
    let minCritScale = 2;
    const seenHaloBgs = new Set<string>();
    for (let f = 0; f < 60; f++) {
      stepUi(0.016);
      const m = /scale\(([^)]+)\)/.exec(sunEmblem.style.transform ?? '');
      if (m) {
        const s = parseFloat(m[1]!);
        if (s > maxCritScale) maxCritScale = s;
        if (s < minCritScale) minCritScale = s;
      }
      if (sunHalo.style.background) {
        seenHaloBgs.add(sunHalo.style.background);
      }
    }
    const criticalLeft = parseSunPct();
    expect(criticalLeft).toBeGreaterThan(93);
    expect(parseFloat(skyWarmth.style.opacity ?? '0')).toBeGreaterThan(0.75);
    expect(maxCritScale - minCritScale).toBeGreaterThan(0.18);
    expect(seenHaloBgs.size).toBeGreaterThan(6);
    expect(parseFloat(sunsetRimGlow.style.opacity ?? '0')).toBeGreaterThan(0.3);
    expect(hudBar.style.borderColor).toBe(initialHudBorder);
    expect(sunsetTrack.style.borderColor).toBe(initialTrackBorder);
    expect(sunsetWrap.dataset.heat).toBe('critical');
    expect(sunsetWrap.dataset.urgency).toBe('critical');
    expect(parseFloat(vignette.style.opacity ?? '0')).toBeGreaterThan(0.4);
    expect(vignette.classList.contains('sg-hidden')).toBe(false);

    // Adding delivery time glides smoothly toward 50% rather than jumping in 1 frame
    internal.timeRemainingSec = 45.0;
    stepUi(0.016);
    const afterOneFrameLeft = parseSunPct();
    expect(afterOneFrameLeft).toBeLessThan(criticalLeft);
    expect(afterOneFrameLeft).toBeGreaterThan(85);
    for (let f = 0; f < 75; f++) stepUi(0.016);
    expect(parseSunPct()).toBeCloseTo(50, 0);
    expect(parseFloat(sunHalo.style.opacity ?? '1')).toBeLessThan(0.4);
    expect(sunsetWrap.dataset.heat).toBe('cool');
    expect(sunsetWrap.dataset.urgency).toBe('normal');
    expect(vignette.classList.contains('sg-hidden')).toBe(true);

    internal.timeRemainingSec = 75.0;
    for (let f = 0; f < 75; f++) stepUi(0.016);
    expect(parseFloat(sunHalo.style.opacity ?? '1')).toBeLessThan(0.05);
    expect(sunsetRimGlow.style.opacity).toBe('0');
    expect(vignette.classList.contains('sg-hidden')).toBe(true);

    // Disabling sunset clock hides progress bar + divider while preserving score bar
    internal.clockEnabled = false;
    stepUi(0.016);
    expect(sunsetWrap.classList.contains('sg-hidden')).toBe(true);
    expect(divider.classList.contains('sg-hidden')).toBe(true);
    expect(vignette.classList.contains('sg-hidden')).toBe(true);

    // Summary strip shows Golden Gifts on Sundown modal
    internal.goldenPickupsTotal = 7;
    stepUi(0.016, undefined, 'gameover');
    const summaryVals = mountEl.findByClass('sg-summary-stat-val');
    expect(summaryVals[3]!.textContent).toBe('7');
    expect(doc.createdCount).toBe(createdAtInit);

    dispose();
  });

  it('projects lightweight borderless delivery callouts anchored above children, hides pickup/stumble popups, rebases cleanly, and fades out', () => {
    const { doc, mountEl, eventBus, ui, createdAtInit, stepUi, dispose } = createHarness();
    const worldPopupsEl = mountEl.findByClass('sg-world-popups')[0]!;
    const deliveries = mountEl.findByClass('sg-world-delivery');

    // World-to-screen projector simulating camera at z = 6 looking forward along -Z
    let camZ = 6;
    let projY = 350;
    let allowBehind = false;
    const projector: WorldToScreenProjector = (wx, _wy, wz, out) => {
      if (wz > camZ - 0.5 && !allowBehind) {
        out.visible = false;
        return false;
      }
      out.x = 500 + wx * 20;
      out.y = projY;
      out.visible = true;
      return true;
    };

    // 1. Package pickups emit NO floating value callouts
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_common',
      worldX: -1,
      worldY: 0,
      worldZ: -14,
      lockedPoints: 50,
      timeBonusSec: 1,
      isGlowing: false,
      carriedCount: 1,
      maxCapacity: 12,
    });
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_uncommon',
      worldX: 2,
      worldY: 0,
      worldZ: -20,
      lockedPoints: 200,
      timeBonusSec: 2,
      isGlowing: true,
      carriedCount: 2,
      maxCapacity: 12,
    });
    expect(worldPopupsEl.findByClass('sg-world-pickup')).toHaveLength(0);
    expect(worldPopupsEl.findByClass('sg-world-delivery-bg')).toHaveLength(0);
    for (const d of deliveries) {
      expect(d.classList.contains('sg-hidden')).toBe(true);
    }

    // 2. Borderless stacked delivery callout (+1,400 over sun +9s) pops in and locks screen anchor
    eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'village_plaza',
      countDelivered: 4,
      pointsAwarded: 1400,
      totalScore: 2550,
      timeBonusSec: 9,
      worldX: 5,
      worldY: 0,
      worldZ: -30,
    });
    const d0 = deliveries[0]!;
    expect(d0.classList.contains('sg-hidden')).toBe(false);
    expect(d0.findByClass('sg-world-delivery-points')[0]!.textContent).toBe('+1,400');
    expect(d0.findByClass('sg-world-delivery-time')[0]!.textContent).toBe('+9s');
    expect(d0.findByClass('sg-world-delivery-time-row')[0]!.classList.contains('sg-hidden')).toBe(
      false,
    );

    stepUi(0.14, projector);
    expect(d0.style.transform).toContain('translate3d(600.0px, 350.0px, 0)');
    expect(parseFloat(d0.style.opacity ?? '0')).toBeGreaterThan(0.9);

    // Even as the skier passes and projector moves down/behind camera, callout stays anchored at (600, 350) without sliding down
    projY = 680;
    camZ = -200;
    allowBehind = false;
    stepUi(0.55, projector);
    expect(d0.style.transform).toContain('translate3d(600.0px, 350.0px, 0)');
    expect(parseFloat(d0.style.opacity ?? '0')).toBeGreaterThan(0.5);

    // Fades smoothly to hidden after durationSec (1.35s)
    stepUi(0.75, projector);
    expect(d0.classList.contains('sg-hidden')).toBe(true);

    // Zero time bonus hides the sun + seconds row cleanly
    projY = 350;
    camZ = 6;
    eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'child_solo',
      countDelivered: 1,
      pointsAwarded: 200,
      totalScore: 2750,
      timeBonusSec: 0,
      worldX: 2,
      worldY: 0,
      worldZ: -20,
    });
    const dNoTime = deliveries.find((el) => !el.classList.contains('sg-hidden'))!;
    expect(dNoTime.findByClass('sg-world-delivery-points')[0]!.textContent).toBe('+200');
    expect(
      dNoTime.findByClass('sg-world-delivery-time-row')[0]!.classList.contains('sg-hidden'),
    ).toBe(true);
    stepUi(1.4, projector);

    // WORLD_REBASED before first projection shifts unprojected world anchor accurately
    const { sim } = { sim: new SkiSimulation({ seed: 2 }) };
    const mutState = sim.getState() as unknown as {
      rebase: {
        rebaseCount: number;
        offsetX: number;
        offsetY: number;
        offsetZ: number;
        lastDeltaX: number;
        lastDeltaY: number;
        lastDeltaZ: number;
      };
    };
    mutState.rebase.rebaseCount = 0;
    ui.update(
      {
        simState: sim.getState(),
        profiler: {
          frameMs: 4.2,
          simMs: 1.1,
          renderMs: 2.8,
          streamMs: 0.3,
          avgFrameMs: 16.6,
          avgSimMs: 1.0,
          avgRenderMs: 2.5,
          maxFrameMs: 8.0,
          maxSimMs: 2.0,
          fps: 60.2,
          simSteps: 1,
        },
        renderStats: createRenderTelemetryStats(),
        leakStatus: createLeakCheckStatus(),
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'inactive',
        overlayMode: 'playing',
        projectWorldToScreen: projector,
      },
      0.016,
    );
    camZ = 6;
    eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'village_plaza',
      countDelivered: 2,
      pointsAwarded: 500,
      totalScore: 3050,
      timeBonusSec: 4,
      worldX: 5,
      worldY: 0,
      worldZ: -30,
    });
    camZ = 6 - (-128);
    eventBus.emit('WORLD_REBASED', {
      rebaseCount: 1,
      deltaX: 0,
      deltaY: 0,
      deltaZ: -128,
      totalOffsetX: 0,
      totalOffsetY: 0,
      totalOffsetZ: -128,
    });
    const d1 = deliveries.find((el) => !el.classList.contains('sg-hidden'))!;
    stepUi(0.05, projector);
    expect(d1.style.transform).toContain('translate3d(600.0px, 350.0px, 0)');
    sim.dispose();

    // 3. Stumbling over a rock emits NO stumble text
    eventBus.emit('PLAYER_WIPEOUT', {
      hazardId: 'boulder_small',
      effect: 'stumble',
      presentsDropped: 1,
      worldX: 0,
      worldY: 0,
      worldZ: -40,
      recoverySec: 0,
    });
    expect(worldPopupsEl.findByClass('sg-world-pickup')).toHaveLength(0);
    for (const d of deliveries) {
      expect(d.findByClass('sg-world-delivery-points')[0]!.textContent).not.toContain('STUMBLE');
    }

    ui.resetRunState();
    for (const d of deliveries) {
      expect(d.classList.contains('sg-hidden')).toBe(true);
    }
    expect(doc.createdCount).toBe(createdAtInit);

    dispose();
  });

  it('renders the wipeout/airlift banner with helicopter progress marker tracking airlift progress', () => {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ seed: 42, gameMode: 'sunset', eventBus });
    const callbacks: GameUICallbacks = {
      onStart: () => {},
      onResume: () => {},
      onRestart: () => {},
      onSelectSkier: () => {},
      onTogglePause: () => {},
      onToggleBlizzard: () => {},
      onToggleDebugDraw: () => {},
      onToggleTelemetry: () => {},
      onSetTiltEnabled: () => {},
    };
    const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, callbacks);
    const createdAtInit = doc.createdCount;

    const banner = mountEl.findByClass('sg-wipeout-banner')[0]!;
    const title = mountEl.findByClass('sg-wipeout-title')[0]!;
    const sub = mountEl.findByClass('sg-wipeout-sub')[0]!;
    const fill = mountEl.findByClass('sg-wipeout-fill')[0]!;
    const heli = mountEl.findByClass('sg-wipeout-heli')[0]!;
    expect(heli.innerHTML).toContain('<svg');

    const baseState = sim.getState();
    const profiler: ProfilerSnapshot = {
      frameMs: 4,
      simMs: 1,
      renderMs: 2,
      streamMs: 0.2,
      avgFrameMs: 16.6,
      avgSimMs: 1,
      avgRenderMs: 2,
      maxFrameMs: 6,
      maxSimMs: 2,
      fps: 60,
      simSteps: 1,
    };
    const renderStats = createRenderTelemetryStats();
    const leakStatus = createLeakCheckStatus();

    ui.update(
      {
        simState: {
          ...baseState,
          skierState: 'airlift',
          airlift: { ...baseState.airlift, active: true, progress: 0.65 },
        },
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'inactive',
        overlayMode: 'playing',
      },
      0.016,
    );

    expect(banner.classList.contains('sg-hidden')).toBe(false);
    expect(banner.dataset.mode).toBe('airlift');
    expect(title.textContent).toBe('Helicopter Rescue!');
    expect(sub.textContent).toBe('Airlifting back to trail — clock ticking!');
    expect(fill.style.transform).toBe('scaleX(0.65)');
    expect(heli.style.transform).toBe('translate3d(65%, 0, 0)');

    // Opening pause overlay suppresses wipeout/airlift banner so it does not compete behind the card
    ui.update(
      {
        simState: {
          ...baseState,
          paused: true,
          skierState: 'airlift',
          airlift: { ...baseState.airlift, active: true, progress: 0.65 },
        },
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'inactive',
        overlayMode: 'paused',
      },
      0.016,
    );
    expect(banner.classList.contains('sg-hidden')).toBe(true);
    expect(doc.createdCount).toBe(createdAtInit);

    ui.dispose();
    sim.dispose();
  });

  it('shows Main Menu escape hatch in paused mode and hides Fullscreen toggle when unsupported', () => {
    const doc = new MockDocument();
    const mountEl = doc.createElement('div');
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ seed: 21, eventBus });
    const baseState = sim.getState();

    let menuCalls = 0;
    const callbacks: GameUICallbacks = {
      onStart: () => {},
      onResume: () => {},
      onRestart: () => {},
      onReturnToMenu: () => {
        menuCalls++;
      },
      onSelectSkier: () => {},
      onTogglePause: () => {},
      onToggleBlizzard: () => {},
      onToggleDebugDraw: () => {},
      onToggleTelemetry: () => {},
      onSetTiltEnabled: () => {},
    };

    const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, callbacks);
    const profiler: ProfilerSnapshot = {
      frameMs: 4,
      simMs: 1,
      renderMs: 2,
      streamMs: 0.5,
      avgFrameMs: 16.6,
      avgSimMs: 1,
      avgRenderMs: 2,
      maxFrameMs: 6,
      maxSimMs: 2,
      fps: 60,
      simSteps: 1,
    };
    const renderStats = createRenderTelemetryStats();
    const leakStatus = createLeakCheckStatus();

    const fsBtn = mountEl.findByClass('sg-btn-fullscreen')[0]!;
    expect(fsBtn.classList.contains('sg-hidden')).toBe(true);

    const menuBtn = mountEl.findByClass('sg-bookmark-menu')[0]!;
    expect(mountEl.findByClass('sg-pause-bookmark-wrap')[0]!.classList.contains('sg-hidden')).toBe(true);

    ui.update(
      {
        simState: { ...baseState, paused: true },
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'inactive',
        overlayMode: 'paused',
      },
      0.016,
    );

    expect(mountEl.findByClass('sg-pause-bookmark-wrap')[0]!.classList.contains('sg-hidden')).toBe(false);
    expect(menuBtn.classList.contains('sg-hidden')).toBe(false);
    expect(menuBtn.children[1]!.textContent).toBe('Main Menu');
    expect(mountEl.findByClass('sg-pause-bookmark-wrap')[0]!.findByClass('sg-bookmark-restart')).toHaveLength(0);
    expect(mountEl.findByClass('sg-pause-bookmark-wrap')[0]!.findByClass('sg-bookmark-help')).toHaveLength(0);
    menuBtn.click();
    expect(menuCalls).toBe(1);

    ui.dispose();
    sim.dispose();
  });

  it('wires Fullscreen toggle when document.fullscreenEnabled and requestFullscreen are supported', () => {
    const doc = new MockDocument() as MockDocument & {
      fullscreenEnabled: boolean;
      fullscreenElement: unknown;
      documentElement: { requestFullscreen: () => Promise<void> };
      exitFullscreen: () => Promise<void>;
    };
    let reqCalls = 0;
    let exitCalls = 0;
    doc.fullscreenEnabled = true;
    doc.fullscreenElement = null;
    doc.documentElement = {
      requestFullscreen: () => {
        reqCalls++;
        doc.fullscreenElement = doc.documentElement;
        return Promise.resolve();
      },
    };
    doc.exitFullscreen = () => {
      exitCalls++;
      doc.fullscreenElement = null;
      return Promise.resolve();
    };

    const mountEl = doc.createElement('div');
    const eventBus = new EventBus<SimEventMap>();
    const callbacks: GameUICallbacks = {
      onStart: () => {},
      onResume: () => {},
      onRestart: () => {},
      onSelectSkier: () => {},
      onTogglePause: () => {},
      onToggleBlizzard: () => {},
      onToggleDebugDraw: () => {},
      onToggleTelemetry: () => {},
      onSetTiltEnabled: () => {},
    };

    const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, callbacks);
    const fsBtn = mountEl.findByClass('sg-btn-fullscreen')[0]!;
    expect(fsBtn.classList.contains('sg-hidden')).toBe(false);

    fsBtn.click();
    expect(reqCalls).toBe(1);

    fsBtn.click();
    expect(exitCalls).toBe(1);

    ui.dispose();
  });

  it('hides steering toggle only when tilt is known unavailable initially, handles Tilt errors via toast + ?, and scopes ? help to device capabilities', () => {
    const profiler: ProfilerSnapshot = {
      frameMs: 4,
      simMs: 1,
      renderMs: 2,
      streamMs: 0.5,
      avgFrameMs: 16.6,
      avgSimMs: 1,
      avgRenderMs: 2,
      maxFrameMs: 6,
      maxSimMs: 2,
      fps: 60,
      simSteps: 1,
    };
    const renderStats = createRenderTelemetryStats();
    const leakStatus = createLeakCheckStatus();
    const noopCallbacks: GameUICallbacks = {
      onStart: () => {},
      onResume: () => {},
      onRestart: () => {},
      onSelectSkier: () => {},
      onTogglePause: () => {},
      onToggleBlizzard: () => {},
      onToggleDebugDraw: () => {},
      onToggleTelemetry: () => {},
      onSetTiltEnabled: () => {},
    };

    // 1. Definitively no tilt at startup -> hides steering toggle immediately & desktop help hides tilt/touch
    const docMac = new MockDocument();
    const mountMac = docMac.createElement('div');
    const busMac = new EventBus<SimEventMap>();
    const simMac = new SkiSimulation({ seed: 11, eventBus: busMac });
    const macCaps: DeviceInputCapabilities = {
      hasTouch: false,
      hasKeyboard: true,
      definitivelyNoTilt: true,
    };
    const uiMac = new GameUI(
      mountMac as unknown as HTMLElement,
      busMac,
      noopCallbacks,
      macCaps,
    );
    expect(mountMac.findByClass('sg-steer-segment')[0]!.classList.contains('sg-hidden')).toBe(true);
    expect(mountMac.findByClass('sg-help-btn')[0]!.dataset.alert).toBe('false');
    expect(mountMac.findByClass('sg-help-heading')[0]!.textContent).toBe('Keyboard');
    expect(mountMac.findByClass('sg-help-group')[1]!.classList.contains('sg-hidden')).toBe(true);
    uiMac.dispose();
    simMac.dispose();

    // 2. First update reports tiltStatus === 'unsupported' -> hides toggle initially
    const docUnsup = new MockDocument();
    const mountUnsup = docUnsup.createElement('div');
    const busUnsup = new EventBus<SimEventMap>();
    const simUnsup = new SkiSimulation({ seed: 12, eventBus: busUnsup });
    const phoneCaps: DeviceInputCapabilities = {
      hasTouch: true,
      hasKeyboard: false,
      definitivelyNoTilt: false,
    };
    const uiUnsup = new GameUI(
      mountUnsup as unknown as HTMLElement,
      busUnsup,
      noopCallbacks,
      phoneCaps,
    );
    uiUnsup.update(
      {
        simState: simUnsup.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'start',
      },
      0,
    );
    expect(mountUnsup.findByClass('sg-steer-segment')[0]!.classList.contains('sg-hidden')).toBe(true);
    expect(mountUnsup.findByClass('sg-help-heading')[0]!.textContent).toBe('Touch & Drag');
    expect(mountUnsup.findByClass('sg-help-btn')[0]!.dataset.alert).toBe('false');
    uiUnsup.dispose();
    simUnsup.dispose();

    // 3. Uncertain initially (inactive), later fails with no-sensor/denied -> NEVER retroactively hides toggle, shows toast + ? status
    const docPhone = new MockDocument();
    const mountPhone = docPhone.createElement('div');
    const busPhone = new EventBus<SimEventMap>();
    const simPhone = new SkiSimulation({ seed: 13, eventBus: busPhone });
    const uiPhone = new GameUI(
      mountPhone as unknown as HTMLElement,
      busPhone,
      noopCallbacks,
      phoneCaps,
    );
    const createdPhone = docPhone.createdCount;
    const seg = mountPhone.findByClass('sg-steer-segment')[0]!;
    const tiltBtn = mountPhone.findByClass('sg-btn-steer-tilt')[0]!;
    const standardBtn = mountPhone.findByClass('sg-btn-steer-drag')[0]!;
    const toast = mountPhone.findByClass('sg-toast-pill')[0]!;
    const helpBtn = mountPhone.findByClass('sg-btn-help')[0]!;
    const helpStatus = mountPhone.findByClass('sg-help-status')[0]!;
    const helpGroups = mountPhone.findByClass('sg-help-group');

    uiPhone.update(
      {
        simState: simPhone.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'inactive',
        overlayMode: 'start',
      },
      0,
    );
    expect(seg.classList.contains('sg-hidden')).toBe(false);
    expect(helpGroups[0]!.findByClass('sg-help-heading')[0]!.textContent).toBe('Touch & Drag');
    expect(helpGroups[1]!.findByClass('sg-help-heading')[0]!.textContent).toBe('Optional Tilt');

    // Click Tilt on start menu -> fails with 'no-sensor' while paused (dt = 0)
    tiltBtn.click();
    uiPhone.update(
      {
        simState: simPhone.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: true,
        tiltStatus: 'no-sensor',
        overlayMode: 'start',
      },
      0,
    );
    expect(seg.classList.contains('sg-hidden')).toBe(false);
    expect(toast.classList.contains('sg-hidden')).toBe(false);
    expect(toast.dataset.overlay).toBe('true');
    expect(toast.textContent).toContain('standard controls');
    expect(helpStatus.classList.contains('sg-hidden')).toBe(false);
    expect(helpStatus.dataset.tone).toBe('warn');
    expect(helpStatus.textContent).toContain('standard controls');
    expect(helpBtn.dataset.alert).toBe('true');

    // Auto-dismisses via dt timer even on overlay
    uiPhone.update(
      {
        simState: simPhone.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: true,
        tiltStatus: 'no-sensor',
        overlayMode: 'start',
      },
      3.0,
    );
    expect(toast.classList.contains('sg-hidden')).toBe(true);

    // Clicking Tilt again with denied shows toast, and clicking Standard immediately clears it
    tiltBtn.click();
    uiPhone.update(
      {
        simState: simPhone.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'denied',
        overlayMode: 'start',
      },
      0,
    );
    expect(toast.classList.contains('sg-hidden')).toBe(false);
    standardBtn.click();
    expect(toast.classList.contains('sg-hidden')).toBe(true);

    // Switching to active Tilt on phone shows Tilt to Steer without keyboard section
    uiPhone.update(
      {
        simState: simPhone.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: true,
        tiltStatus: 'active',
        overlayMode: 'start',
      },
      0,
    );
    expect(helpGroups[0]!.findByClass('sg-help-heading')[0]!.textContent).toBe('Tilt to Steer');
    expect(helpGroups[0]!.findByClass('sg-help-lines')[0]!.innerHTML).not.toMatch(/jump|space/i);
    expect(helpGroups[1]!.classList.contains('sg-hidden')).toBe(true);
    expect(helpStatus.classList.contains('sg-hidden')).toBe(true);
    expect(helpBtn.dataset.alert).toBe('false');
    expect(mountPhone.findByClass('sg-btn-settings')[0]!.dataset.alert).toBe('false');
    expect(docPhone.createdCount).toBe(createdPhone);

    uiPhone.dispose();
    simPhone.dispose();

    // 4. Hybrid touchscreen laptop shows both Keyboard and Touch/Tilt appropriately
    const docHybrid = new MockDocument();
    const mountHybrid = docHybrid.createElement('div');
    const busHybrid = new EventBus<SimEventMap>();
    const simHybrid = new SkiSimulation({ seed: 14, eventBus: busHybrid });
    const hybridCaps: DeviceInputCapabilities = {
      hasTouch: true,
      hasKeyboard: true,
      definitivelyNoTilt: false,
    };
    const uiHybrid = new GameUI(
      mountHybrid as unknown as HTMLElement,
      busHybrid,
      noopCallbacks,
      hybridCaps,
    );
    const hybridGroups = mountHybrid.findByClass('sg-help-group');
    expect(hybridGroups[0]!.findByClass('sg-help-heading')[0]!.textContent).toBe('Keyboard');
    expect(hybridGroups[1]!.findByClass('sg-help-heading')[0]!.textContent).toBe('Touch & Drag');
    expect(hybridGroups[1]!.classList.contains('sg-hidden')).toBe(false);

    uiHybrid.update(
      {
        simState: simHybrid.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: true,
        tiltStatus: 'active',
        overlayMode: 'start',
      },
      0,
    );
    expect(hybridGroups[0]!.findByClass('sg-help-heading')[0]!.textContent).toBe('Tilt to Steer');
    expect(hybridGroups[1]!.findByClass('sg-help-heading')[0]!.textContent).toBe('Keyboard');

    uiHybrid.dispose();
    simHybrid.dispose();
  });

  it('handles Alpine Journey / Endless Slopes menu buttons, compact Endless HUD, and Goal Stage landing card', () => {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ seed: 77, gameMode: 'campaign', campaignLevel: 1, eventBus });

    let startCount = 0;
    let endlessCount = 0;
    const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, {
      onStart: () => {
        startCount++;
      },
      onStartEndless: () => {
        endlessCount++;
      },
      onResume: () => {},
      onRestart: () => {},
      onSelectSkier: () => {},
      onTogglePause: () => {},
      onToggleBlizzard: () => {},
      onToggleDebugDraw: () => {},
      onToggleTelemetry: () => {},
      onSetTiltEnabled: () => {},
    });
    const createdAtInit = doc.createdCount;

    const profiler: ProfilerSnapshot = {
      frameMs: 4,
      simMs: 1,
      renderMs: 2,
      streamMs: 0.2,
      avgFrameMs: 16,
      avgSimMs: 1,
      avgRenderMs: 2,
      maxFrameMs: 6,
      maxSimMs: 2,
      fps: 60,
      simSteps: 1,
    };
    const renderStats = createRenderTelemetryStats();
    const leakStatus = createLeakCheckStatus();

    const startBtn = mountEl.findByClass('sg-cta-primary')[0]!;
    const endlessBtn = mountEl.findByClass('sg-cta-endless')[0]!;
    expect(mountEl.findByClass('sg-cta-label')[0]!.textContent).toBe('Play Chapter 1');
    expect(endlessBtn.textContent).toContain('Endless Slopes');

    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'start',
      },
      0.016,
    );
    expect(endlessBtn.classList.contains('sg-hidden')).toBe(false);

    startBtn.click();
    endlessBtn.click();
    expect(startCount).toBe(1);
    expect(endlessCount).toBe(1);

    // Pause bookmark during active campaign only exposes Resume Run and Main Menu
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'paused',
      },
      0.016,
    );
    const pauseWrap = mountEl.findByClass('sg-pause-bookmark-wrap')[0]!;
    expect(pauseWrap.findByClass('sg-bookmark-resume')).toHaveLength(1);
    expect(pauseWrap.findByClass('sg-bookmark-menu')).toHaveLength(1);
    expect(pauseWrap.findByClass('sg-bookmark-restart')).toHaveLength(0);
    expect(pauseWrap.findByClass('sg-bookmark-help')).toHaveLength(0);

    // Goal Stage card renders stats cleanly & displays finale celebration on Level 12
    sim.startCampaignLevel(12, 'qa');
    expect(sim.jumpToGoalStageForQA()).toBe(true);
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    const goalPanel = mountEl.findByClass('sg-goal-panel')[0]!;
    expect(goalPanel.classList.contains('sg-hidden')).toBe(false);
    expect(goalPanel.dataset.finale).toBe('true');
    expect(mountEl.findByClass('sg-goal-heading')[0]!.textContent).toContain('Story Complete!');
    expect(mountEl.findByClass('sg-level-badge')).toHaveLength(0);
    expect(mountEl.findByClass('sg-goal-gates')).toHaveLength(0);
    expect(mountEl.findByClass('sg-goal-gate-pill')).toHaveLength(0);

    const goalPanelBlock = HUD_STYLES.match(/\.sg-bottom-stack\s*\{[^}]*\}/)?.[0] ?? '';
    expect(goalPanelBlock).toContain('bottom:');
    expect(goalPanelBlock).not.toMatch(/\btop\s*:/);
    expect(HUD_STYLES).not.toContain('.sg-level-badge');
    expect(HUD_STYLES).not.toContain('.sg-goal-gates');

    // Bottom onboarding hint stays hidden while the bottom-anchored Goal Stage panel is visible
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      10,
    );
    expect(goalPanel.classList.contains('sg-hidden')).toBe(false);
    expect(mountEl.findByClass('sg-hint-pill')[0]!.classList.contains('sg-hidden')).toBe(true);

    // Start-of-run push-off prompt switches cleanly between keyboard and tilt/touch wording
    sim.startCampaignLevel(1, 'start');
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        lastInputSource: 'keyboard',
        overlayMode: 'playing',
      },
      0.016,
    );
    const pushPrompt = mountEl.findByClass('sg-pushoff-prompt')[0]!;
    const pushGoal = pushPrompt.findByClass('sg-pushoff-goal')[0]!;
    const pushGoalText = pushPrompt.findByClass('sg-pushoff-goal-text')[0]!;
    const pushAction = pushPrompt.findByClass('sg-pushoff-action')[0]!;
    expect(pushPrompt.classList.contains('sg-hidden')).toBe(false);
    expect(pushPrompt.dataset.hasGoal).toBe('true');
    expect(pushGoal.classList.contains('sg-hidden')).toBe(false);
    expect(pushGoalText.textContent).toBe('Reach the village before night falls');
    expect(pushAction.textContent).toBe('Space to push off');
    expect(mountEl.findByClass('sg-hint-pill')[0]!.classList.contains('sg-hidden')).toBe(true);
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: true,
        tiltStatus: 'active',
        lastInputSource: 'touch',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(pushAction.textContent).toBe('Swipe forward to push off');
    expect(pushPrompt.dataset.hasGoal).toBe('true');

    // Active transition card suppresses goal line so it never crowds the transition card
    const campaignStartState = sim.getState();
    ui.update(
      {
        simState: {
          ...campaignStartState,
          campaign: {
            ...campaignStartState.campaign,
            transition: {
              ...campaignStartState.campaign.transition,
              active: true,
              phase: 'awaiting_push_off',
              kind: 'continue',
              theme: 'dawn_banner',
              stage: 'banner',
            },
          },
        },
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        lastInputSource: 'keyboard',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(pushPrompt.classList.contains('sg-hidden')).toBe(false);
    expect(pushPrompt.dataset.hasGoal).toBe('false');
    expect(pushGoal.classList.contains('sg-hidden')).toBe(true);
    expect(pushAction.textContent).toBe('Space to push off');

    // Endless Slopes launch omits goal line (no village finish or sunset timer)
    sim.startEndlessMode(42);
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        lastInputSource: 'keyboard',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(pushPrompt.classList.contains('sg-hidden')).toBe(false);
    expect(pushPrompt.dataset.hasGoal).toBe('false');
    expect(pushGoal.classList.contains('sg-hidden')).toBe(true);
    expect(pushAction.textContent).toBe('Space to push off');

    // Seamless L12 Center Goal Gate commits Endless Slopes immediately, hides Goal Stage panel & shows dawn_banner ribbon
    sim.startCampaignLevel(12, 'qa');
    expect(sim.jumpToGoalStageForQA()).toBe(true);
    for (let i = 0; i < 480; i++) {
      sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false });
    }
    expect(sim.getState().pushOff?.ready).toBe(true);
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        lastInputSource: 'keyboard',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(goalPanel.classList.contains('sg-hidden')).toBe(false);
    expect(pushPrompt.classList.contains('sg-hidden')).toBe(false);
    expect(pushPrompt.dataset.hasGoal).toBe('false');
    expect(pushGoal.classList.contains('sg-hidden')).toBe(true);

    // Explicit push-off immediately dismisses both the Goal Stage stats panel and the push-off prompt
    sim.step(1 / 60, {
      steer: 0,
      pointerSteerDelta: 0,
      brake: false,
      pushOff: true,
      pushOffDir: 0,
      pushOffPower: 0.5,
    });
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        lastInputSource: 'keyboard',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(goalPanel.classList.contains('sg-hidden')).toBe(true);
    expect(pushPrompt.classList.contains('sg-hidden')).toBe(true);

    const genL12 = sim.getState().worldGeneration;
    for (let i = 0; i < 900 && sim.getState().gameMode !== 'endless'; i++) {
      sim.step(1 / 60, {
        steer: Math.max(-0.35, Math.min(0.35, -sim.getState().surfaceSample.x * 0.08)),
        pointerSteerDelta: 0,
        brake: false,
      });
    }
    expect(sim.getState().gameMode).toBe('endless');
    expect(sim.getState().worldGeneration).toBe(genL12);
    expect(sim.getState().campaign.transition.active).toBe(true);
    expect(sim.getState().campaign.transition.theme).toBe('dawn_banner');
    expect(sim.getState().campaign.transition.stage).toBe('banner');

    // Step slightly into arrival banner fade-in so card opacity > 0.2
    for (
      let i = 0;
      i < 60 && sim.getState().campaign.transition.phaseProgress < 0.08;
      i++
    ) {
      sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false });
    }
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    const veil = mountEl.findByClass('sg-transition-veil')[0]!;
    const card = mountEl.findByClass('sg-transition-card')[0]!;
    const bottomStack = mountEl.findByClass('sg-bottom-stack')[0]!;
    expect(bottomStack.children).toContain(card);
    expect(goalPanel.classList.contains('sg-hidden')).toBe(true);
    expect(veil.classList.contains('sg-hidden')).toBe(true);
    expect(card.classList.contains('sg-hidden')).toBe(false);
    expect(card.dataset.theme).toBe('dawn_banner');
    expect(card.dataset.stage).toBe('banner');
    expect(card.dataset.kind).toBe('endless');
    expect(veil.style.opacity).toBe('0');
    expect(Number(card.style.opacity)).toBeGreaterThan(0.2);
    expect(doc.createdCount).toBe(createdAtInit);

    const bottomStackBlock =
      HUD_STYLES.match(/\.sg-bottom-stack\s*\{[^}]*\}/)?.[0] ?? '';
    expect(bottomStackBlock).toContain('bottom: max(18px, calc(env(safe-area-inset-bottom) + 12px));');
    expect(bottomStackBlock).toContain('env(safe-area-inset-left)');
    expect(bottomStackBlock).toContain('env(safe-area-inset-right)');
    expect(bottomStackBlock).toContain('box-sizing: border-box;');
    expect(bottomStackBlock).not.toMatch(/\btop\s*:/);

    const transitionCardBlock =
      HUD_STYLES.match(/\.sg-transition-card\s*\{[^}]*\}/)?.[0] ?? '';
    expect(transitionCardBlock).toContain('box-sizing: border-box;');
    expect(transitionCardBlock).toContain('max-width: 100%;');

    const goalPanelRuleBlock =
      HUD_STYLES.match(/\.sg-goal-panel\s*\{[^}]*\}/)?.[0] ?? '';
    expect(goalPanelRuleBlock).toContain('box-sizing: border-box;');

    // Bottom onboarding hint stays hidden while the bottom arrival banner is visible
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      10,
    );
    expect(card.classList.contains('sg-hidden')).toBe(false);
    expect(mountEl.findByClass('sg-hint-pill')[0]!.classList.contains('sg-hidden')).toBe(true);

    for (let i = 0; i < 200 && sim.getState().campaign.transition.active; i++) {
      sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false });
    }
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(veil.classList.contains('sg-hidden')).toBe(true);
    expect(card.classList.contains('sg-hidden')).toBe(true);
    expect(doc.createdCount).toBe(createdAtInit);

    // Endless mode shows Score | Distance | Pause when clock is hidden
    sim.startEndlessMode(88);
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    const distanceSeg = mountEl.findByClass('sg-distance-seg')[0]!;
    const distanceVal = mountEl.findByClass('sg-distance-value')[0]!;
    expect(mountEl.findByClass('sg-hud-bar')[0]!.dataset.clockHidden).toBe('true');
    expect(mountEl.findByClass('sg-sunset-track-wrap')[0]!.classList.contains('sg-hidden')).toBe(true);
    expect(mountEl.findByClass('sg-bar-divider')[0]!.classList.contains('sg-hidden')).toBe(false);
    expect(distanceSeg.classList.contains('sg-hidden')).toBe(false);
    expect(distanceVal.textContent).toBe('0 m');
    expect(goalPanel.classList.contains('sg-hidden')).toBe(true);
    expect(doc.createdCount).toBe(createdAtInit);

    (sim.getState() as { distanceM: number }).distanceM = 428.9;
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(distanceVal.textContent).toBe('428 m');

    (sim.getState() as { distanceM: number }).distanceM = 1250;
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(distanceVal.textContent).toBe('1.25 km');
    expect(doc.createdCount).toBe(createdAtInit);

    // In-step worldGeneration transition (nightfall timeout) snaps sunset bar and clears popups while preserving toast
    sim.startCampaignLevel(2, 'start');
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(distanceSeg.classList.contains('sg-hidden')).toBe(true);
    expect(mountEl.findByClass('sg-sunset-track-wrap')[0]!.classList.contains('sg-hidden')).toBe(false);
    eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'dz_1',
      countDelivered: 1,
      pointsAwarded: 100,
      totalScore: 100,
      timeBonusSec: 2,
      worldX: 0,
      worldY: 0,
      worldZ: -10,
    });
    const activePopups = mountEl
      .findByClass('sg-world-delivery')
      .filter((el) => !el.classList.contains('sg-hidden'));
    expect(activePopups).toHaveLength(1);

    ui.showToast('Preserve through sunset wipe');
    sim.step(1 / 60, {
      steer: 0,
      pointerSteerDelta: 0,
      brake: false,
      pushOff: true,
      pushOffDir: 0,
      pushOffPower: 0.5,
    });
    sim.setClockElapsedRatio(0.99);
    for (let i = 0; i < 120 && !sim.getState().campaign.transition.active; i++) {
      sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false });
    }
    expect(sim.getState().campaign.transition.phase).toBe('closing');
    expect(sim.getState().campaign.transition.theme).toBe('whiteout_angels');
    expect(sim.getState().campaign.transition.stage).toBe('whiteout');

    // 1. closing: Whiteout frost backdrop + single persistent bottom card, push-off cue hidden
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    const kickerEl = mountEl.findByClass('sg-transition-kicker')[0]!;
    const detailsEl = mountEl.findByClass('sg-transition-details')[0]!;
    const titleEl = mountEl.findByClass('sg-transition-title')[0]!;
    const subEl = mountEl.findByClass('sg-transition-sub')[0]!;
    const closingKicker = kickerEl.textContent;
    const closingTitle = titleEl.textContent;
    const closingSub = subEl.textContent;

    expect(veil.classList.contains('sg-hidden')).toBe(false);
    expect(veil.dataset.theme).toBe('whiteout_angels');
    expect(veil.dataset.stage).toBe('whiteout');
    expect(veil.dataset.lighting).toBe('night');
    expect(card.classList.contains('sg-hidden')).toBe(false);
    expect(card.dataset.stage).toBe('whiteout');
    expect(card.style.transform).toContain('translate3d(0, -');
    expect(kickerEl.style.transform).toBe('scale(1.920)');
    expect(detailsEl.style.maxHeight).toBe('0px');
    expect(detailsEl.style.opacity).toBe('0');
    expect(bottomStack.children).toContain(card);
    expect(pushPrompt.classList.contains('sg-hidden')).toBe(true);
    expect(closingKicker).toBe('NIGHT HAS FALLEN');
    expect(closingTitle).toContain('Chapter 2');
    expect(closingSub).toContain('Try 2');

    // 2. hold: World swaps behind peak whiteout, text stays strictly identical, sunset bar snaps to 0.00%
    for (let i = 0; i < 240 && sim.getState().campaign.attemptNumber === 1; i++) {
      sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false });
    }
    expect(sim.getState().campaign.attemptNumber).toBe(2);
    expect(sim.getState().campaign.transition.phase).toBe('hold');
    expect(sim.getState().campaign.transition.stage).toBe('angels');

    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    const toast = mountEl.findByClass('sg-toast-pill')[0]!;
    expect(toast.classList.contains('sg-hidden')).toBe(false);
    expect(toast.textContent).toContain('Preserve through sunset wipe');
    expect(veil.classList.contains('sg-hidden')).toBe(false);
    expect(veil.dataset.stage).toBe('angels');
    expect(veil.dataset.lighting).toBe('night');
    expect(veil.style.opacity).toBe('1');
    expect(card.classList.contains('sg-hidden')).toBe(false);
    expect(card.dataset.stage).toBe('angels');
    expect(kickerEl.textContent).toBe(closingKicker);
    expect(titleEl.textContent).toBe(closingTitle);
    expect(subEl.textContent).toBe(closingSub);
    expect(pushPrompt.classList.contains('sg-hidden')).toBe(true);
    expect(mountEl.findByClass('sg-sunset-sun-marker')[0]!.style.transform).toBe(
      'translate3d(0.00%, 0, 0)',
    );
    const postResetPopups = mountEl
      .findByClass('sg-world-delivery')
      .filter((el) => !el.classList.contains('sg-hidden'));
    expect(postResetPopups).toHaveLength(0);
    expect(doc.createdCount).toBe(createdAtInit);

    // 3. opening: Veil fades out over fresh morning while card stays at opacity 1 and push-off stays hidden
    for (let i = 0; i < 240 && sim.getState().campaign.transition.phase === 'hold'; i++) {
      sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false });
    }
    for (
      let i = 0;
      i < 60 && sim.getState().campaign.transition.phaseProgress < 0.35;
      i++
    ) {
      sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false });
    }
    expect(sim.getState().campaign.transition.phase).toBe('opening');
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(veil.classList.contains('sg-hidden')).toBe(false);
    expect(veil.dataset.lighting).toBe('day');
    expect(Number(veil.style.opacity)).toBeGreaterThan(0);
    expect(Number(veil.style.opacity)).toBeLessThan(1);
    expect(card.style.opacity).toBe('1');
    expect(card.style.transform).toBe('');
    expect(kickerEl.style.transform).toBe('');
    expect(detailsEl.style.maxHeight).toBe('');
    expect(detailsEl.style.opacity).toBe('');
    expect(kickerEl.textContent).toBe(closingKicker);
    expect(titleEl.textContent).toBe(closingTitle);
    expect(subEl.textContent).toBe(closingSub);
    expect(pushPrompt.classList.contains('sg-hidden')).toBe(true);
    expect(doc.createdCount).toBe(createdAtInit);

    // Late opening (0.7): whiteout haze is still softly visible while angels finish lowering skier & push-off stays hidden
    for (
      let i = 0;
      i < 120 && sim.getState().campaign.transition.phaseProgress < 0.7;
      i++
    ) {
      sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false });
    }
    expect(sim.getState().campaign.transition.phase).toBe('opening');
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(veil.classList.contains('sg-hidden')).toBe(false);
    expect(Number(veil.style.opacity)).toBeGreaterThan(0);
    expect(Number(veil.style.opacity)).toBeLessThan(1);
    expect(pushPrompt.classList.contains('sg-hidden')).toBe(true);

    // 4. awaiting_push_off: Lingering frost veil still gently visible, persistent card visible, push-off cue revealed, hint hidden
    for (let i = 0; i < 240 && sim.getState().campaign.transition.phase === 'opening'; i++) {
      sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false });
    }
    expect(sim.getState().campaign.transition.phase).toBe('awaiting_push_off');
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        lastInputSource: 'keyboard',
        overlayMode: 'playing',
      },
      10,
    );
    expect(veil.classList.contains('sg-hidden')).toBe(false);
    expect(Number(veil.style.opacity)).toBeGreaterThan(0);
    expect(Number(veil.style.opacity)).toBeLessThan(0.5);
    expect(card.classList.contains('sg-hidden')).toBe(false);
    expect(card.style.opacity).toBe('1');
    expect(kickerEl.textContent).toBe(closingKicker);
    expect(titleEl.textContent).toBe(closingTitle);
    expect(subEl.textContent).toBe(closingSub);
    expect(pushPrompt.classList.contains('sg-hidden')).toBe(false);
    expect(mountEl.findByClass('sg-hint-pill')[0]!.classList.contains('sg-hidden')).toBe(true);
    expect(doc.createdCount).toBe(createdAtInit);

    // 5. dismissing: Push-off immediately hides cue and smoothly fades card out while frost veil lingers
    sim.step(1 / 60, {
      steer: 0,
      pointerSteerDelta: 0,
      brake: false,
      pushOff: true,
      pushOffDir: 0,
      pushOffPower: 0.5,
    });
    for (
      let i = 0;
      i < 40 && sim.getState().campaign.transition.phaseProgress < 0.4;
      i++
    ) {
      sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false });
    }
    expect(sim.getState().campaign.transition.phase).toBe('dismissing');
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(pushPrompt.classList.contains('sg-hidden')).toBe(true);
    expect(veil.classList.contains('sg-hidden')).toBe(false);
    expect(card.classList.contains('sg-hidden')).toBe(false);
    expect(Number(card.style.opacity)).toBeGreaterThan(0);
    expect(Number(card.style.opacity)).toBeLessThan(1);
    expect(doc.createdCount).toBe(createdAtInit);

    for (let i = 0; i < 120 && sim.getState().campaign.transition.active; i++) {
      sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false });
    }
    expect(sim.getState().campaign.transition.active).toBe(false);
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(card.classList.contains('sg-hidden')).toBe(true);
    expect(veil.classList.contains('sg-hidden')).toBe(false);

    // Step until lingering storm finishes clearing after the angels fly away
    for (let i = 0; i < 200 && sim.getState().campaign.transition.whiteoutIntensity > 0; i++) {
      sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false });
    }
    expect(sim.getState().campaign.transition.whiteoutIntensity).toBe(0);
    expect(sim.getState().campaign.transition.angelPhase).toBe('none');
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(veil.classList.contains('sg-hidden')).toBe(true);
    expect(veil.style.opacity).toBe('0');
    expect(card.classList.contains('sg-hidden')).toBe(true);
    expect(doc.createdCount).toBe(createdAtInit);

    // Regression: resetRunState after a timeout reached 'day' must reset DOM dataset.lighting back to 'night'
    ui.resetRunState();
    expect(veil.dataset.lighting).toBe('night');
    sim.startCampaignLevel(2, 'replay');
    sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false, pushOff: true });
    sim.setClockElapsedRatio(0.99);
    for (let i = 0; i < 120 && !sim.getState().campaign.transition.active; i++) {
      sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false });
    }
    expect(sim.getState().campaign.transition.phase).toBe('closing');
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(veil.dataset.lighting).toBe('night');

    // Regression: wipeout/airlift banner is suppressed while whiteout timeout card is active
    const wipeoutBanner = mountEl.findByClass('sg-wipeout-banner')[0]!;
    const stDuringClosing = sim.getState() as { skierState: 'skiing' | 'wipeout' | 'airlift' };
    const savedSkierState = stDuringClosing.skierState;
    stDuringClosing.skierState = 'airlift';
    ui.update(
      {
        simState: sim.getState(),
        profiler,
        renderStats,
        leakStatus,
        hasSteered: true,
        debugDrawEnabled: false,
        telemetryVisible: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(wipeoutBanner.classList.contains('sg-hidden')).toBe(true);
    stDuringClosing.skierState = savedSkierState;

    ui.dispose();
    sim.dispose();
    expect(eventBus.listenerCount()).toBe(0);
  });

  it('keeps transition card docked with final text layout under prefers-reduced-motion', () => {
    const prevWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      matchMedia: (q: string) => ({ matches: q.includes('prefers-reduced-motion') }),
    };
    try {
      const doc = new MockDocument();
      const mountEl = new MockElement('div', doc);
      const eventBus = new EventBus<SimEventMap>();
      const sim = new SkiSimulation({ seed: 55, gameMode: 'campaign', campaignLevel: 2, eventBus });
      const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, {
        onStart: () => {},
        onStartEndless: () => {},
        onResume: () => {},
        onRestart: () => {},
        onSelectSkier: () => {},
        onTogglePause: () => {},
        onToggleBlizzard: () => {},
        onToggleDebugDraw: () => {},
        onToggleTelemetry: () => {},
        onSetTiltEnabled: () => {},
      });
      sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false, pushOff: true });
      sim.setClockElapsedRatio(0.99);
      for (let i = 0; i < 60 && !sim.getState().campaign.transition.active; i++) {
        sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false });
      }
      const profiler: ProfilerSnapshot = {
        frameMs: 4,
        simMs: 1,
        renderMs: 2,
        streamMs: 0.2,
        avgFrameMs: 16,
        avgSimMs: 1,
        avgRenderMs: 2,
        maxFrameMs: 6,
        maxSimMs: 2,
        fps: 60,
        simSteps: 1,
      };
      ui.update(
        {
          simState: sim.getState(),
          profiler,
          renderStats: createRenderTelemetryStats(),
          leakStatus: createLeakCheckStatus(),
          hasSteered: true,
          debugDrawEnabled: false,
          telemetryVisible: false,
          tiltEnabled: false,
          tiltStatus: 'unsupported',
          overlayMode: 'playing',
        },
        0.016,
      );
      const card = mountEl.findByClass('sg-transition-card')[0]!;
      const detailsEl = mountEl.findByClass('sg-transition-details')[0]!;
      expect(card.style.transform).toBe('');
      expect(detailsEl.style.opacity).toBe('');
      ui.dispose();
      sim.dispose();
    } finally {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  });

  it('drives full storybook navigation (cover -> menu -> chapter select -> help -> game -> pause bookmark -> menu -> resume)', () => {
    vi.useFakeTimers();
    try {
      const doc = new MockDocument();
      const mountEl = new MockElement('div', doc);
      const eventBus = new EventBus<SimEventMap>();
      const sim = new SkiSimulation({ seed: 303, gameMode: 'campaign', campaignLevel: 1, eventBus });

      let openBookCalls = 0;
      const openBookSources: Array<string | undefined> = [];
      let closeBookCalls = 0;
      const selectedChapters: number[] = [];
      const startedChapters: Array<number | undefined> = [];
      let resumeCalls = 0;
      let menuCalls = 0;

      const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, {
        onOpenBook: (source) => {
          openBookCalls++;
          openBookSources.push(source);
        },
        onCloseBook: () => {
          closeBookCalls++;
        },
        onSelectChapter: (lvl) => {
          selectedChapters.push(lvl);
        },
        onStart: (lvl) => {
          startedChapters.push(lvl);
        },
        onStartEndless: () => {},
        onResume: () => {
          resumeCalls++;
        },
        onRestart: () => {},
        onReturnToMenu: () => {
          menuCalls++;
        },
        onSelectSkier: () => {},
        onTogglePause: () => {},
        onToggleBlizzard: () => {},
        onToggleDebugDraw: () => {},
        onToggleTelemetry: () => {},
        onSetTiltEnabled: () => {},
      });
      const createdAtInit = doc.createdCount;

      const profiler: ProfilerSnapshot = {
        frameMs: 4,
        simMs: 1,
        renderMs: 2,
        streamMs: 0.2,
        avgFrameMs: 16,
        avgSimMs: 1,
        avgRenderMs: 2,
        maxFrameMs: 6,
        maxSimMs: 2,
        fps: 60,
        simSteps: 1,
      };
      const update = (
        overlayMode: 'cover' | 'start' | 'playing' | 'paused' | 'gameover',
        extras?: {
          selectedChapter?: number;
          highestUnlockedChapter?: number;
          allChaptersUnlocked?: boolean;
        },
      ): void => {
        ui.update(
          {
            simState: sim.getState(),
            profiler,
            renderStats: createRenderTelemetryStats(),
            leakStatus: createLeakCheckStatus(),
            hasSteered: true,
            debugDrawEnabled: false,
            telemetryVisible: false,
            tiltEnabled: false,
            tiltStatus: 'unsupported',
            overlayMode,
            ...extras,
          },
          0.016,
        );
      };

      const overlayEl = mountEl.findByClass('sg-overlay')[0]!;
      const coverStage = mountEl.findByClass('sg-cover-stage')[0]!;
      const coverBtn = mountEl.findByClass('sg-cover-open-btn')[0]!;
      const coverBackBtn = mountEl.findByClass('sg-cover-back-tab')[0]!;
      const topLeftBough = mountEl.findByClass('sg-book-bough-tl')[0]!;
      const bookStage = mountEl.findByClass('sg-book-stage')[0]!;
      const menuPage = mountEl.findByClass('sg-menu-page')[0]!;
      const helpPage = mountEl.findByClass('sg-help-page')[0]!;
      const settingsBtn = mountEl.findByClass('sg-btn-settings')[0]!;
      const settingsBackdrop = mountEl.findByClass('sg-settings-backdrop')[0]!;
      const pauseScrim = mountEl.findByClass('sg-pause-scrim')[0]!;
      const bookmarkWrap = mountEl.findByClass('sg-pause-bookmark-wrap')[0]!;
      const toast = mountEl.findByClass('sg-toast-pill')[0]!;
      const stamps = mountEl.findByClass('sg-chapter-stamp');

      // 1. Launch cover (opaque, no "Tap to Begin" hint, no back-to-cover tab)
      expect(mountEl.findByClass('sg-cover-tap-hint')).toHaveLength(0);
      expect(mountEl.findByClass('sg-turn-sheet')).toHaveLength(0);
      update('cover', { selectedChapter: 1, highestUnlockedChapter: 2, allChaptersUnlocked: false });
      expect(overlayEl.dataset.mode).toBe('cover');
      expect(coverStage.classList.contains('sg-hidden')).toBe(false);
      expect(bookStage.classList.contains('sg-hidden')).toBe(true);
      expect(coverBackBtn.classList.contains('sg-hidden')).toBe(true);
      coverBtn.click();
      coverBtn.click(); // duplicate click within same frame fires once
      expect(openBookCalls).toBe(1);
      expect(openBookSources).toEqual(['pointer']);

      // 2. Main Menu spread (opaque, stationary underneath opening cover) with all 12 chapters unlocked
      update('start', { selectedChapter: 1, highestUnlockedChapter: 2, allChaptersUnlocked: false });
      expect(overlayEl.dataset.mode).toBe('start');
      expect(coverStage.classList.contains('sg-cover-opening')).toBe(true);
      expect(coverStage.classList.contains('sg-hidden')).toBe(false);
      expect(bookStage.classList.contains('sg-hidden')).toBe(false);
      expect(menuPage.classList.contains('sg-hidden')).toBe(false);
      expect(menuPage.classList.contains('sg-page-flip-back')).toBe(false);
      expect(menuPage.classList.contains('sg-page-flip-fwd')).toBe(false);
      vi.advanceTimersByTime(460);
      expect(coverStage.classList.contains('sg-cover-opening')).toBe(false);
      expect(coverStage.classList.contains('sg-hidden')).toBe(true);
      expect(coverBackBtn.classList.contains('sg-hidden')).toBe(false);
      expect(topLeftBough.classList.contains('sg-hidden')).toBe(true);
      for (const stamp of stamps) {
        expect(stamp.dataset.locked).toBe('false');
      }

      // Clicking Chapter 12 directly selects it without any unlock toast & updates primary label
      stamps[11]!.click();
      expect(selectedChapters).toEqual([12]);
      expect(toast.classList.contains('sg-hidden')).toBe(true);
      expect(mountEl.findByClass('sg-cta-label')[0]!.textContent).toBe('Play Chapter 12');

      // Clicking Chapter 2 selects it, updates label, & passes chapter to onStart
      stamps[1]!.click();
      expect(selectedChapters).toEqual([12, 2]);
      expect(mountEl.findByClass('sg-cta-label')[0]!.textContent).toBe('Play Chapter 2');
      mountEl.findByClass('sg-cta-primary')[0]!.click();
      expect(startedChapters).toEqual([2]);

      // Clicking Chapter 12 again selects it and passes 12 to onStart
      update('start', { selectedChapter: 2, highestUnlockedChapter: 2, allChaptersUnlocked: true });
      expect(stamps[11]!.dataset.locked).toBe('false');
      stamps[11]!.click();
      expect(selectedChapters).toEqual([12, 2, 12]);
      mountEl.findByClass('sg-cta-primary')[0]!.click();
      expect(startedChapters).toEqual([2, 12]);

      // 3. Open Help from Main Menu -> outgoing Menu turns away over stationary Help
      mountEl.findByClass('sg-btn-help')[0]!.click();
      expect(overlayEl.dataset.mode).toBe('help');
      expect(menuPage.classList.contains('sg-hidden')).toBe(false);
      expect(menuPage.classList.contains('sg-page-flip-fwd')).toBe(true);
      expect(helpPage.classList.contains('sg-hidden')).toBe(false);
      expect(helpPage.classList.contains('sg-page-flip-fwd')).toBe(false);
      expect(helpPage.classList.contains('sg-page-flip-back')).toBe(false);
      expect(coverBackBtn.classList.contains('sg-hidden')).toBe(false);
      expect(topLeftBough.classList.contains('sg-hidden')).toBe(true);
      expect(coverBackBtn.attributes['aria-label']).toBe('Back to Menu');
      vi.advanceTimersByTime(460);
      expect(menuPage.classList.contains('sg-hidden')).toBe(true);
      expect(menuPage.classList.contains('sg-page-flip-fwd')).toBe(false);

      // Return to Menu -> incoming Menu turns back over stationary Help
      expect(ui.dismissSubpageIfOpen()).toBe(true);
      expect(overlayEl.dataset.mode).toBe('start');
      expect(helpPage.classList.contains('sg-hidden')).toBe(false);
      expect(helpPage.classList.contains('sg-page-flip-fwd')).toBe(false);
      expect(helpPage.classList.contains('sg-page-flip-back')).toBe(false);
      expect(menuPage.classList.contains('sg-hidden')).toBe(false);
      expect(menuPage.classList.contains('sg-page-flip-back')).toBe(true);
      expect(coverBackBtn.classList.contains('sg-hidden')).toBe(false);
      expect(topLeftBough.classList.contains('sg-hidden')).toBe(true);
      expect(coverBackBtn.attributes['aria-label']).toBe('Return to Cover');
      vi.advanceTimersByTime(460);
      expect(helpPage.classList.contains('sg-hidden')).toBe(true);
      expect(menuPage.classList.contains('sg-page-flip-back')).toBe(false);

      // 3b. Escape closes Settings/Help on Main Menu WITHOUT closing the book to Cover
      settingsBtn.click();
      expect(settingsBackdrop.classList.contains('sg-hidden')).toBe(false);
      doc.dispatch('keydown', { key: 'Escape' });
      expect(settingsBackdrop.classList.contains('sg-hidden')).toBe(true);
      expect(closeBookCalls).toBe(0);

      mountEl.findByClass('sg-btn-help')[0]!.click();
      expect(overlayEl.dataset.mode).toBe('help');
      doc.dispatch('keydown', { key: 'Escape' });
      expect(overlayEl.dataset.mode).toBe('start');
      expect(closeBookCalls).toBe(0);

      // 3c. Escape on Main Menu (no subpage open) closes book to Cover
      let menuEscStopped = false;
      let menuEscPrevented = false;
      doc.dispatch('keydown', {
        key: 'Escape',
        stopPropagation: () => {
          menuEscStopped = true;
        },
        preventDefault: () => {
          menuEscPrevented = true;
        },
      });
      expect(menuEscStopped).toBe(true);
      expect(menuEscPrevented).toBe(true);
      expect(closeBookCalls).toBe(1);

      // Cover tab click also triggers onCloseBook once (duplicate ignored) and cancels any in-flight help->start turn
      update('cover', { selectedChapter: 2, highestUnlockedChapter: 2, allChaptersUnlocked: false });
      expect(menuPage.classList.contains('sg-page-flip-back')).toBe(false);
      expect(helpPage.classList.contains('sg-hidden')).toBe(true);
      expect(coverStage.classList.contains('sg-cover-closing')).toBe(true);
      expect(bookStage.classList.contains('sg-book-closing')).toBe(true);
      expect(bookStage.classList.contains('sg-hidden')).toBe(false);
      expect(coverBackBtn.classList.contains('sg-hidden')).toBe(true);
      vi.advanceTimersByTime(460);
      expect(coverStage.classList.contains('sg-cover-closing')).toBe(false);
      expect(bookStage.classList.contains('sg-book-closing')).toBe(false);
      expect(bookStage.classList.contains('sg-hidden')).toBe(true);

      // Re-open book -> back to Main Menu (stationary under opening cover) with preserved chapter 2 selection
      coverBtn.click();
      expect(openBookCalls).toBe(2);
      update('start', { selectedChapter: 2, highestUnlockedChapter: 2, allChaptersUnlocked: false });
      expect(menuPage.classList.contains('sg-page-flip-back')).toBe(false);
      expect(menuPage.classList.contains('sg-page-flip-fwd')).toBe(false);
      expect(coverBackBtn.classList.contains('sg-hidden')).toBe(false);
      expect(topLeftBough.classList.contains('sg-hidden')).toBe(true);
      expect(stamps[1]!.dataset.selected).toBe('true');

      coverBackBtn.click();
      coverBackBtn.click(); // duplicate click ignored
      expect(closeBookCalls).toBe(2);
      update('cover', { selectedChapter: 2, highestUnlockedChapter: 2, allChaptersUnlocked: false });
      expect(coverStage.classList.contains('sg-cover-closing')).toBe(true);
      expect(bookStage.classList.contains('sg-hidden')).toBe(false);
      vi.advanceTimersByTime(460);
      expect(coverStage.classList.contains('sg-cover-closing')).toBe(false);
      expect(bookStage.classList.contains('sg-hidden')).toBe(true);

      coverBtn.click();
      update('start', { selectedChapter: 2, highestUnlockedChapter: 2, allChaptersUnlocked: false });
      expect(coverBackBtn.classList.contains('sg-hidden')).toBe(false);

      // 4. Active play -> Pause bookmark (frosted scrim fades in) -> resume (scrim/bookmark exit smoothly)
      update('playing');
      expect(overlayEl.classList.contains('sg-hidden')).toBe(true);
      expect(coverBackBtn.classList.contains('sg-hidden')).toBe(true);
      update('paused');
      expect(overlayEl.dataset.mode).toBe('paused');
      expect(coverBackBtn.classList.contains('sg-hidden')).toBe(true);
      expect(pauseScrim.classList.contains('sg-hidden')).toBe(false);
      expect(pauseScrim.classList.contains('sg-pause-scrim-visible')).toBe(true);
      expect(bookmarkWrap.classList.contains('sg-hidden')).toBe(false);
      expect(bookmarkWrap.classList.contains('sg-bookmark-entering')).toBe(true);
      expect(bookmarkWrap.attributes['data-input-ignore']).toBe('true');
      expect(bookStage.classList.contains('sg-hidden')).toBe(true);

      update('playing');
      expect(overlayEl.classList.contains('sg-hidden')).toBe(true);
      expect(pauseScrim.classList.contains('sg-pause-scrim-visible')).toBe(false);
      expect(bookmarkWrap.classList.contains('sg-bookmark-exiting')).toBe(true);
      expect(bookmarkWrap.attributes['data-input-ignore']).toBeUndefined();
      vi.advanceTimersByTime(260);
      expect(pauseScrim.classList.contains('sg-hidden')).toBe(true);
      expect(bookmarkWrap.classList.contains('sg-hidden')).toBe(true);

      update('paused');

      // 5. Pause bookmark only exposes Resume Run and Main Menu actions
      expect(bookmarkWrap.findByClass('sg-bookmark-restart')).toHaveLength(0);
      expect(bookmarkWrap.findByClass('sg-bookmark-help')).toHaveLength(0);
      bookmarkWrap.findByClass('sg-bookmark-resume')[0]!.click();
      bookmarkWrap.findByClass('sg-bookmark-menu')[0]!.click();
      expect(resumeCalls).toBe(1);
      expect(menuCalls).toBe(1);

      // Cover tab stays hidden on GameOver too
      update('gameover');
      expect(coverBackBtn.classList.contains('sg-hidden')).toBe(true);
      update('paused');

      // Zero per-frame DOM node allocations across full journey
      expect(doc.createdCount).toBe(createdAtInit);

      // Verify Enter/Space on Cover opens book cleanly, stops propagation, and ignores editable targets/modifiers
      update('cover', { selectedChapter: 1, highestUnlockedChapter: 2, allChaptersUnlocked: false });
      const prevOpenCalls = openBookCalls;
      doc.dispatch('keydown', { key: 'Enter', target: { tagName: 'SELECT' } });
      doc.dispatch('keydown', { key: ' ', ctrlKey: true });
      expect(openBookCalls).toBe(prevOpenCalls);
      let spaceStopped = false;
      let spacePrevented = false;
      doc.dispatch('keydown', {
        key: ' ',
        code: 'Space',
        stopPropagation: () => {
          spaceStopped = true;
        },
        preventDefault: () => {
          spacePrevented = true;
        },
      });
      expect(openBookCalls).toBe(prevOpenCalls + 1);
      expect(openBookSources[openBookSources.length - 1]).toBe('keyboard');
      expect(spaceStopped).toBe(true);
      expect(spacePrevented).toBe(true);

      // Verify book exit veil clears immediately when pausing right after starting
      update('start');
      update('playing');
      update('paused');
      expect(mountEl.findByClass('sg-book-exit-veil')[0]!.classList.contains('sg-hidden')).toBe(true);

      expect(doc.listenerCount('keydown')).toBe(1);
      ui.dispose();
      expect(doc.listenerCount('keydown')).toBe(0);
      sim.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('animates bottom-anchored Goal Panel, Push-Off Prompt, and Hint Pill inside .sg-bottom-stack without replaying on resume or allocating DOM', () => {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ seed: 91, gameMode: 'campaign', campaignLevel: 3, eventBus });

    const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, {
      onStart: () => {},
      onStartEndless: () => {},
      onResume: () => {},
      onRestart: () => {},
      onSelectSkier: () => {},
      onTogglePause: () => {},
      onToggleBlizzard: () => {},
      onToggleDebugDraw: () => {},
      onToggleTelemetry: () => {},
      onSetTiltEnabled: () => {},
    });
    const createdAtInit = doc.createdCount;

    const profiler: ProfilerSnapshot = {
      frameMs: 4,
      simMs: 1,
      renderMs: 2,
      streamMs: 0.2,
      avgFrameMs: 16,
      avgSimMs: 1,
      avgRenderMs: 2,
      maxFrameMs: 6,
      maxSimMs: 2,
      fps: 60,
      simSteps: 1,
    };
    const renderStats = createRenderTelemetryStats();
    const leakStatus = createLeakCheckStatus();

    const updateFrame = (
      dt: number,
      overlayMode: 'playing' | 'paused',
      hasSteered: boolean,
    ): void => {
      ui.update(
        {
          simState: sim.getState(),
          profiler,
          renderStats,
          leakStatus,
          hasSteered,
          debugDrawEnabled: false,
          telemetryVisible: false,
          tiltEnabled: false,
          tiltStatus: 'unsupported',
          lastInputSource: 'keyboard',
          overlayMode,
        },
        dt,
      );
    };

    const bottomStack = mountEl.findByClass('sg-bottom-stack')[0]!;
    const hintPill = mountEl.findByClass('sg-hint-pill')[0]!;
    const pushPrompt = mountEl.findByClass('sg-pushoff-prompt')[0]!;
    const goalPanel = mountEl.findByClass('sg-goal-panel')[0]!;
    const goalHeading = mountEl.findByClass('sg-goal-heading')[0]!;
    const goalDetails = mountEl.findByClass('sg-goal-details')[0]!;

    expect(bottomStack.children).toContain(hintPill);
    expect(bottomStack.children).toContain(pushPrompt);
    expect(bottomStack.children).toContain(goalPanel);

    const hintRule = HUD_STYLES.match(/\.sg-hint-pill\s*\{[^}]*\}/)?.[0] ?? '';
    expect(hintRule).not.toContain('position: absolute');
    expect(hintRule).not.toContain('translateX(-50%)');
    expect(HUD_STYLES).not.toContain('@keyframes sg-pushoff-reveal');

    // 1. Goal Panel: two-stage center hero -> expand -> dock; pause/resume must not replay lift
    sim.startCampaignLevel(3, 'qa');
    expect(sim.jumpToGoalStageForQA()).toBe(true);
    updateFrame(0.05, 'playing', true);
    expect(goalPanel.classList.contains('sg-hidden')).toBe(false);
    expect(goalPanel.style.transform).toContain('translate3d(0, -');
    expect(goalPanel.style.transform).toContain('dvh, 0)');
    expect(goalDetails.style.maxHeight).toBe('0px');
    expect(goalDetails.style.opacity).toBe('0');
    expect(goalHeading.style.transform).toContain('scale(');

    updateFrame(1.4, 'playing', true);
    expect(goalPanel.style.transform).toBe('');
    expect(goalDetails.style.maxHeight).not.toBe('0px');
    expect(goalDetails.style.opacity).not.toBe('0');

    updateFrame(0.6, 'playing', true);
    expect(goalPanel.style.transform).toBe('');
    expect(goalHeading.style.transform).toBe('');
    expect(goalDetails.style.maxHeight).toBe('');
    expect(goalDetails.style.opacity).toBe('');

    // Pause while on Goal Stage, then resume: remains docked with zero replay
    updateFrame(0.1, 'paused', true);
    expect(goalPanel.classList.contains('sg-hidden')).toBe(true);
    updateFrame(0.016, 'playing', true);
    expect(goalPanel.classList.contains('sg-hidden')).toBe(false);
    expect(goalPanel.style.transform).toBe('');
    expect(goalHeading.style.transform).toBe('');
    expect(goalDetails.style.maxHeight).toBe('');
    expect(goalDetails.style.opacity).toBe('');

    // 2. Push-Off Prompt: bottom_fade in place without vertical lift
    sim.startCampaignLevel(1, 'start');
    updateFrame(0.05, 'playing', false);
    expect(pushPrompt.classList.contains('sg-hidden')).toBe(false);
    expect(pushPrompt.style.transform).toBe('');
    expect(Number(pushPrompt.style.opacity)).toBeGreaterThan(0);
    expect(Number(pushPrompt.style.opacity)).toBeLessThan(1);
    updateFrame(1.2, 'playing', false);
    expect(pushPrompt.style.transform).toBe('');
    expect(pushPrompt.style.opacity).toBe('1');

    // 3. Controls Hint Pill: bottom_fade in place after 8s of unsteered active play
    sim.step(1 / 60, {
      steer: 0,
      pointerSteerDelta: 0,
      brake: false,
      pushOff: true,
      pushOffDir: 0,
      pushOffPower: 0.5,
    });
    updateFrame(6.7, 'playing', false);
    expect(hintPill.classList.contains('sg-hidden')).toBe(true);
    updateFrame(0.1, 'playing', false);
    expect(hintPill.classList.contains('sg-hidden')).toBe(false);
    expect(hintPill.style.transform).toBe('');
    expect(Number(hintPill.style.opacity)).toBeGreaterThan(0);
    expect(Number(hintPill.style.opacity)).toBeLessThan(1);
    updateFrame(1.5, 'playing', false);
    expect(hintPill.style.transform).toBe('');
    expect(hintPill.style.opacity).toBe('1');

    expect(doc.createdCount).toBe(createdAtInit);
    ui.dispose();
    sim.dispose();
  });

  it('does not page storybook overlays on horizontal swipe gestures and keeps tap/back-arrow navigation', () => {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ seed: 55, gameMode: 'campaign', campaignLevel: 1, eventBus });
    const winListeners = new Map<string, Set<(ev?: unknown) => void>>();
    const mockWin = {
      matchMedia: () => ({ matches: true }),
      addEventListener(type: string, fn: (ev?: unknown) => void): void {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev?: unknown) => void): void {
        winListeners.get(type)?.delete(fn);
      },
    };
    const prevWin = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = mockWin;

    try {
      let openBookCalls = 0;
      const openBookSources: Array<string | undefined> = [];
      let closeBookCalls = 0;
      const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, {
        onStart: () => {},
        onOpenBook: (source) => {
          openBookCalls++;
          openBookSources.push(source);
        },
        onCloseBook: () => {
          closeBookCalls++;
        },
        onResume: () => {},
        onRestart: () => {},
        onSelectSkier: () => {},
        onTogglePause: () => {},
        onToggleBlizzard: () => {},
        onToggleDebugDraw: () => {},
        onToggleTelemetry: () => {},
        onSetTiltEnabled: () => {},
      });

      const profiler: ProfilerSnapshot = {
        frameMs: 4,
        simMs: 1,
        renderMs: 2,
        streamMs: 0.2,
        avgFrameMs: 16,
        avgSimMs: 1,
        avgRenderMs: 2,
        maxFrameMs: 6,
        maxSimMs: 2,
        fps: 60,
        simSteps: 1,
      };
      const renderStats = createRenderTelemetryStats();
      const leakStatus = createLeakCheckStatus();
      const updateMode = (overlayMode: 'cover' | 'start' | 'paused'): void => {
        ui.update(
          {
            simState: sim.getState(),
            profiler,
            renderStats,
            leakStatus,
            hasSteered: false,
            debugDrawEnabled: false,
            telemetryVisible: false,
            tiltEnabled: false,
            tiltStatus: 'unsupported',
            overlayMode,
          },
          0.016,
        );
      };

      const overlayEl = mountEl.findByClass('sg-overlay')[0]!;
      const coverBookEl = mountEl.findByClass('sg-cover-book')[0]!;
      const helpBtn = mountEl.findByClass('sg-help-btn')[0]!;
      const coverBackTabBtn = mountEl.findByClass('sg-cover-back-tab')[0]!;

      // No swipe listeners registered on overlayEl or window
      expect(overlayEl.listenerCount('pointerdown')).toBe(0);
      expect(overlayEl.listenerCount('pointermove')).toBe(0);
      expect(overlayEl.listenerCount('pointerup')).toBe(0);
      expect(overlayEl.listenerCount('pointercancel')).toBe(0);
      expect(overlayEl.listenerCount('click')).toBe(0);
      expect(winListeners.get('pointerup')?.size ?? 0).toBe(0);
      expect(winListeners.get('pointercancel')?.size ?? 0).toBe(0);
      expect(winListeners.get('blur')?.size ?? 0).toBe(0);

      const swipe = (x1: number, y1: number, x2: number, y2: number): void => {
        overlayEl.dispatch('pointerdown', { pointerId: 1, pointerType: 'touch', clientX: x1, clientY: y1 });
        overlayEl.dispatch('pointermove', {
          pointerId: 1,
          clientX: (x1 + x2) / 2,
          clientY: (y1 + y2) / 2,
        });
        overlayEl.dispatch('pointerup', { pointerId: 1, clientX: x2, clientY: y2 });
      };

      // Cover: horizontal swipes do nothing; tap/click still opens book
      updateMode('cover');
      swipe(280, 200, 120, 205);
      swipe(100, 200, 240, 205);
      expect(openBookCalls).toBe(0);
      coverBookEl.click();
      expect(openBookCalls).toBe(1);
      expect(openBookSources).toEqual(['pointer']);

      // Straight arrow back symbol has no pine-bough/berry ornamentation
      const backSymMatch = SVG_SPRITE_SHEET_HTML.match(/<symbol id="sg-sym-cover-back"[\s\S]*?<\/symbol>/);
      expect(backSymMatch).not.toBeNull();
      expect(backSymMatch![0]).not.toContain('#467257');
      expect(backSymMatch![0]).not.toContain('#B93B30');

      // Main menu: horizontal swipes do nothing; ? button and back arrow still navigate
      updateMode('start');
      swipe(280, 200, 120, 210);
      swipe(120, 200, 280, 200);
      expect(overlayEl.dataset.mode).toBe('start');
      expect(closeBookCalls).toBe(0);

      helpBtn.click();
      expect(overlayEl.dataset.mode).toBe('help');
      swipe(120, 200, 280, 210);
      expect(overlayEl.dataset.mode).toBe('help');
      coverBackTabBtn.click();
      expect(overlayEl.dataset.mode).toBe('start');

      coverBackTabBtn.click();
      expect(closeBookCalls).toBe(1);

      const bookStageBlock = HUD_STYLES.match(/\.sg-book-stage\s*\{[^}]*\}/)?.[0] ?? '';
      expect(bookStageBlock).not.toContain('touch-action: pan-y;');
      const coverStageBlock = HUD_STYLES.match(/\.sg-cover-stage\s*\{[^}]*\}/)?.[0] ?? '';
      expect(coverStageBlock).not.toContain('touch-action: pan-y;');

      ui.dispose();
    } finally {
      (globalThis as { window?: unknown }).window = prevWin;
      sim.dispose();
    }
  });

  it('enforces UI audit regression invariants (BUG-UI-01..06, 08..10, PERF-UI-02/03/07)', () => {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    let clientWidthReads = 0;
    Object.defineProperty(mountEl, 'clientWidth', {
      get() {
        clientWidthReads++;
        return 1000;
      },
    });
    const bus = new EventBus<SimEventMap>();
    const onStart = vi.fn();
    const onCloseBook = vi.fn();
    const onScrubClockRatio = vi.fn();
    const ui = new GameUI(
      mountEl as unknown as HTMLElement,
      bus,
      {
        onStart,
        onResume: vi.fn(),
        onRestart: vi.fn(),
        onTogglePause: vi.fn(),
        onToggleBlizzard: vi.fn(),
        onToggleDebugDraw: vi.fn(),
        onToggleTelemetry: vi.fn(),
        onSelectSkier: vi.fn(),
        onSetTiltEnabled: vi.fn(),
        onCloseBook,
        onScrubClockRatio,
      },
      { hasTouch: true, hasKeyboard: false, definitivelyNoTilt: false },
    );
    const prof: ProfilerSnapshot = {
      frameMs: 16,
      avgFrameMs: 16,
      maxFrameMs: 16,
      fps: 60,
      simMs: 1,
      avgSimMs: 1,
      maxSimMs: 1,
      simSteps: 1,
      renderMs: 4,
      avgRenderMs: 4,
      streamMs: 0,
    };
    const renderStats = createRenderTelemetryStats();
    const leakStatus = createLeakCheckStatus();
    const step = (
      simOverrides: Parameters<typeof createStubSimState>[0] = {},
      dataOverrides: Partial<Parameters<GameUI['update']>[0]> = {},
      dt = 0.016,
    ): void => {
      ui.update(
        {
          simState: createStubSimState(simOverrides),
          profiler: prof,
          renderStats,
          leakStatus,
          hasSteered: false,
          debugDrawEnabled: false,
          telemetryVisible: false,
          tiltEnabled: false,
          tiltStatus: 'unsupported',
          overlayMode: 'start',
          ...dataOverrides,
        },
        dt,
      );
    };

    // BUG-UI-01: runtime tiltStatus='unsupported' hides BOTH steerSegment and parent steerRow
    step({}, { tiltStatus: 'unsupported', overlayMode: 'start' });
    const steerSegment = mountEl.findByClass('sg-steer-segment')[0]!;
    const steerRow = steerSegment.parentElement!;
    expect(steerSegment.classList.contains('sg-hidden')).toBe(true);
    expect(steerRow.classList.contains('sg-hidden')).toBe(true);

    // BUG-UI-03: NaN chapter props clamp cleanly to 1 and invoke onStart(1)
    step({}, { overlayMode: 'start', highestUnlockedChapter: Number.NaN, selectedChapter: Number.NaN });
    mountEl.findByClass('sg-cta-primary')[0]!.click();
    expect(onStart).toHaveBeenCalledWith(1);

    // BUG-UI-06: Settings modal manages focus, sets overlay aria-hidden/inert, traps Tab, restores focus on close
    const settingsBtn = mountEl.findByClass('sg-btn-settings')[0]!;
    const settingsCloseBtn = mountEl.findByClass('sg-settings-close')[0]!;
    const soundToggleInSettings = mountEl.findByClass('sg-btn-sound-toggle')[0]!;
    const overlayEl = mountEl.findByClass('sg-overlay')[0]!;
    settingsBtn.focus();
    settingsBtn.click();
    expect(overlayEl.attributes['aria-hidden']).toBe('true');
    expect(overlayEl.inert).toBe(true);
    expect(doc.activeElement).toBe(settingsCloseBtn);
    soundToggleInSettings.focus();
    let tabPrevented = false;
    doc.dispatch('keydown', {
      key: 'Tab',
      code: 'Tab',
      preventDefault: () => {
        tabPrevented = true;
      },
    });
    expect(tabPrevented).toBe(true);
    expect(doc.activeElement).toBe(settingsCloseBtn);
    doc.dispatch('keydown', { key: 'Escape', code: 'Escape' });
    expect(overlayEl.attributes['aria-hidden']).toBeUndefined();
    expect(overlayEl.inert).toBe(false);
    expect(doc.activeElement).toBe(settingsBtn);

    // Safari/WebKit: clicking button leaves activeElement === body; close must restore to settingsBtn
    const mockBody = new MockElement('body', doc);
    (doc as unknown as { body: MockElement }).body = mockBody;
    doc.activeElement = mockBody;
    settingsBtn.click();
    expect(doc.activeElement).toBe(settingsCloseBtn);
    doc.dispatch('keydown', { key: 'Escape', code: 'Escape' });
    expect(doc.activeElement).toBe(settingsBtn);

    // Telemetry leak breakdown dirty-check updates when breakdown shifts with equal totalLeaks
    step(
      {},
      {
        overlayMode: 'playing',
        telemetryVisible: true,
        leakStatus: {
          ...leakStatus,
          hasRun: true,
          totalLeaks: 2,
          detachedObjects: 2,
          uncollectedResources: 0,
          untrackedSceneObjects: 0,
        },
      },
    );
    const teleLeakEl = mountEl.findByClass('sg-leak-bad')[0]!;
    expect(teleLeakEl.textContent).toContain('det:2');
    step(
      {},
      {
        overlayMode: 'playing',
        telemetryVisible: true,
        leakStatus: {
          ...leakStatus,
          hasRun: true,
          totalLeaks: 2,
          detachedObjects: 0,
          uncollectedResources: 2,
          untrackedSceneObjects: 0,
        },
      },
    );
    expect(teleLeakEl.textContent).toContain('res:2');
    step({}, { overlayMode: 'start', telemetryVisible: false });

    // BUG-CORE-14 Pt.1: Escape on start menu closes book cleanly
    doc.dispatch('keydown', { key: 'Escape', code: 'Escape' });
    expect(onCloseBook).toHaveBeenCalledTimes(1);

    // PERF-UI-07: cover -> start transition performs zero offsetWidth reflows
    let offsetWidthReads = 0;
    const bookStage = mountEl.findByClass('sg-book-stage')[0]!;
    const coverBook = mountEl.findByClass('sg-cover-book')[0]!;
    Object.defineProperty(bookStage, 'offsetWidth', {
      get() {
        offsetWidthReads++;
        return 900;
      },
    });
    Object.defineProperty(coverBook, 'offsetWidth', {
      get() {
        offsetWidthReads++;
        return 900;
      },
    });
    step({}, { overlayMode: 'cover' });
    step({}, { overlayMode: 'start' });
    expect(offsetWidthReads).toBe(0);

    // BUG-UI-04: wipeout subtitle updates when airlift.active flips mid-wipeout & heli transform resets to 0%
    const wipeoutSub = mountEl.findByClass('sg-wipeout-sub')[0]!;
    const wipeoutHeli = mountEl.findByClass('sg-wipeout-heli')[0]!;
    const baseAir = createStubSimState().airlift;
    step({ skierState: 'wipeout', wipeoutTimerSec: 1, wipeoutDurationSec: 1 }, { overlayMode: 'playing' });
    expect(wipeoutSub.textContent).toBe('Back on your skis soon...');
    step(
      {
        skierState: 'wipeout',
        wipeoutTimerSec: 0.9,
        wipeoutDurationSec: 1,
        airlift: { ...baseAir, active: true, phase: 'approach' },
      },
      { overlayMode: 'playing' },
    );
    expect(wipeoutSub.textContent).toBe('Rescue flare lit — chopper inbound!');
    step(
      { skierState: 'airlift', airlift: { ...baseAir, active: true, phase: 'transit', progress: 0.85 } },
      { overlayMode: 'playing' },
    );
    expect(wipeoutHeli.style.transform).toBe('translate3d(85%, 0, 0)');
    step({ skierState: 'wipeout', wipeoutTimerSec: 1, wipeoutDurationSec: 1 }, { overlayMode: 'playing' });
    step(
      { skierState: 'airlift', airlift: { ...baseAir, active: true, phase: 'hoist', progress: 0 } },
      { overlayMode: 'playing' },
    );
    expect(wipeoutHeli.style.transform).toBe('translate3d(0%, 0, 0)');

    // BUG-UI-05: leaving playing clears active sun scrubbing state
    const trackWrap = mountEl.findByClass('sg-sunset-track-wrap')[0]!;
    trackWrap.dispatch('pointerdown', { clientX: 100, pointerId: 1, button: 0 });
    expect(trackWrap.classList.contains('sg-sunset-scrubbing')).toBe(true);
    step({}, { overlayMode: 'paused' });
    expect(trackWrap.classList.contains('sg-sunset-scrubbing')).toBe(false);

    // BUG-UI-09: re-enabling clockEnabled within same worldGeneration snaps marker cleanly to 0%
    const sunMarker = mountEl.findByClass('sg-sunset-sun-marker')[0]!;
    step({ clockEnabled: true, timeRemainingSec: 10, maxTimeSec: 90, worldGeneration: 1 }, { overlayMode: 'playing' });
    step({ clockEnabled: false, timeRemainingSec: 90, maxTimeSec: 90, worldGeneration: 1 }, { overlayMode: 'playing' });
    step({ clockEnabled: true, timeRemainingSec: 90, maxTimeSec: 90, worldGeneration: 1 }, { overlayMode: 'playing' });
    expect(sunMarker.style.transform).toBe('translate3d(0.00%, 0, 0)');

    // BUG-UI-10: pause bookmark updates stamp src when campaign.band changes
    const baseCamp = createStubSimState().campaign;
    step(
      { campaign: { ...baseCamp, active: true, levelNumber: 1, levelName: 'Test', band: 'badger' } },
      { overlayMode: 'paused' },
    );
    const stampImg = mountEl.findByClass('sg-bookmark-stamp-img')[0]!;
    const srcBadger = stampImg.src;
    step(
      { campaign: { ...baseCamp, active: true, levelNumber: 1, levelName: 'Test', band: 'fox' } },
      { overlayMode: 'paused' },
    );
    expect(stampImg.src).not.toBe(srcBadger);

    // PERF-UI-02: active world popups perform zero mountEl.clientWidth reads inside update()
    const readsBeforePopups = clientWidthReads;
    bus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'dz-1',
      countDelivered: 1,
      pointsAwarded: 150,
      totalScore: 150,
      timeBonusSec: 2,
      worldX: 0,
      worldY: 0,
      worldZ: -10,
    });
    for (let i = 0; i < 5; i++) {
      step({}, { overlayMode: 'playing' }, 0.016);
    }
    expect(clientWidthReads).toBe(readsBeforePopups);

    // PERF-UI-03 & BUG-UI-08 CSS checks
    const bookmarkRule = HUD_STYLES.match(/\.sg-bookmark\s*\{[^}]*\}/)?.[0] ?? '';
    expect(bookmarkRule).not.toContain('backdrop-filter');
    expect(HUD_STYLES).toContain('scroll-padding-top');

    // Open Settings then dispose(): must clear overlay aria-hidden/inert without throwing
    step({}, { overlayMode: 'start' });
    settingsBtn.click();
    expect(overlayEl.inert).toBe(true);
    ui.dispose();
    expect(overlayEl.attributes['aria-hidden']).toBeUndefined();
    expect(overlayEl.inert).toBe(false);
  });

  it('wires top-bar mute button, Settings Sound row, and dirty-checked muted sync', () => {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ seed: 77, gameMode: 'campaign', campaignLevel: 1, eventBus });

    let muteToggles = 0;
    const callbacks: GameUICallbacks = {
      onStart: () => {},
      onResume: () => {},
      onRestart: () => {},
      onSelectSkier: () => {},
      onTogglePause: () => {},
      onToggleMute: () => {
        muteToggles++;
      },
      onToggleBlizzard: () => {},
      onToggleDebugDraw: () => {},
      onToggleTelemetry: () => {},
      onSetTiltEnabled: () => {},
    };

    const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, callbacks);
    const createdAtInit = doc.createdCount;

    const muteBtn = mountEl.findByClass('sg-btn-mute')[0]!;
    const soundToggleBtn = mountEl.findByClass('sg-btn-sound-toggle')[0]!;

    expect(muteBtn.attributes['data-input-ignore']).toBe('true');
    expect(muteBtn.dataset.muted).toBe('false');
    expect(muteBtn.attributes['aria-pressed']).toBe('false');
    expect(muteBtn.attributes['aria-label']).toBe('Mute sound');
    expect(soundToggleBtn.textContent).toBe('On');
    expect(soundToggleBtn.dataset.active).toBe('true');
    expect(soundToggleBtn.attributes['aria-label']).toBe('Toggle sound');

    const profiler: ProfilerSnapshot = {
      frameMs: 4.0,
      simMs: 1.0,
      renderMs: 2.5,
      streamMs: 0.5,
      avgFrameMs: 16.6,
      avgSimMs: 1.0,
      avgRenderMs: 2.5,
      maxFrameMs: 8.0,
      maxSimMs: 2.0,
      fps: 60,
      simSteps: 1,
    };
    const renderStats = createRenderTelemetryStats();
    const leakStatus = createLeakCheckStatus();

    const syncMuted = (muted: boolean): void => {
      ui.update(
        {
          simState: sim.getState(),
          profiler,
          renderStats,
          leakStatus,
          hasSteered: true,
          debugDrawEnabled: false,
          telemetryVisible: false,
          muted,
          tiltEnabled: false,
          tiltStatus: 'inactive',
          overlayMode: 'playing',
        },
        0.016,
      );
    };

    // Sync muted = true updates both HUD button & Settings row cleanly with zero DOM allocs
    syncMuted(true);
    expect(muteBtn.dataset.muted).toBe('true');
    expect(muteBtn.attributes['aria-pressed']).toBe('true');
    expect(muteBtn.attributes['aria-label']).toBe('Unmute sound');
    expect(soundToggleBtn.textContent).toBe('Muted');
    expect(soundToggleBtn.dataset.active).toBe('false');
    expect(soundToggleBtn.attributes['aria-pressed']).toBe('false');
    expect(soundToggleBtn.attributes['aria-label']).toBe('Toggle sound');
    expect(doc.createdCount).toBe(createdAtInit);

    // Sync muted = false restores both controls
    syncMuted(false);
    expect(muteBtn.dataset.muted).toBe('false');
    expect(soundToggleBtn.textContent).toBe('On');
    expect(soundToggleBtn.dataset.active).toBe('true');

    // Clicking both controls triggers onToggleMute
    muteBtn.click();
    soundToggleBtn.click();
    expect(muteToggles).toBe(2);

    expect(muteBtn.listenerCount('click')).toBe(1);
    expect(soundToggleBtn.listenerCount('click')).toBe(1);
    ui.dispose();
    expect(muteBtn.listenerCount('click')).toBe(0);
    expect(soundToggleBtn.listenerCount('click')).toBe(0);
    sim.dispose();
  });

  it('shows storybook "Bag Full!" callout on filled/blocked events with cooldown, delivery clear, zero DOM allocs, and reduced motion', () => {
    const { ui, doc, mountEl, eventBus, sim, createdAtInit, stepUi, dispose } = createHarness();
    const layer = mountEl.findByClass('sg-bagfull-layer')[0]!;
    const callout = mountEl.findByClass('sg-world-bagfull')[0]!;
    const title = mountEl.findByClass('sg-world-bagfull-title')[0]!;
    const sub = mountEl.findByClass('sg-world-bagfull-sub')[0]!;
    const proj: WorldToScreenProjector = (_wx, _wy, _wz, out) => {
      out.x = 500;
      out.y = 320;
      out.visible = true;
      return true;
    };

    expect(layer.classList.contains('sg-hidden')).toBe(true);
    sim.setCarriedPresentsCountForQA(sim.getState().maxCarryCapacity);

    // 1. Final pickup filling the bag -> "Bag Full!" + "Deliver!"
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_classic',
      worldX: 0,
      worldY: 0,
      worldZ: -5,
      lockedPoints: 200,
      timeBonusSec: 3,
      isGlowing: false,
      carriedCount: sim.getState().maxCarryCapacity,
      maxCapacity: sim.getState().maxCarryCapacity,
    });
    stepUi(0.15, proj);
    expect(layer.classList.contains('sg-hidden')).toBe(false);
    expect(callout.dataset.kind).toBe('filled');
    expect(title.textContent).toBe('Bag Full!');
    expect(sub.classList.contains('sg-hidden')).toBe(false);
    expect(sub.textContent).toBe('Deliver!');
    expect(callout.style.transform).toContain('scale(');

    // 2. Rapid blocked contact inside 1.6s cooldown does NOT overwrite active filled callout
    eventBus.emit('PRESENT_PICKUP_BLOCKED', {
      presentDefId: 'gift_common',
      worldX: 0,
      worldY: 0,
      worldZ: -8,
      skierX: 0,
      skierY: 0,
      skierZ: -7,
      deflectDirX: 1,
      deflectDirZ: 0,
      carriedCount: sim.getState().maxCarryCapacity,
      maxCapacity: sim.getState().maxCarryCapacity,
    });
    stepUi(0.1, proj);
    expect(callout.dataset.kind).toBe('filled');
    expect(sub.classList.contains('sg-hidden')).toBe(false);

    // 3. After cooldown expires (> 1.6s total), blocked contact pops compact "Bag Full!" without sub-line
    stepUi(1.6, proj);
    expect(layer.classList.contains('sg-hidden')).toBe(true);
    eventBus.emit('PRESENT_PICKUP_BLOCKED', {
      presentDefId: 'gift_common',
      worldX: 0,
      worldY: 0,
      worldZ: -12,
      skierX: 0,
      skierY: 0,
      skierZ: -11,
      deflectDirX: -1,
      deflectDirZ: 0,
      carriedCount: sim.getState().maxCarryCapacity,
      maxCapacity: sim.getState().maxCarryCapacity,
    });
    stepUi(0.12, proj);
    expect(layer.classList.contains('sg-hidden')).toBe(false);
    expect(callout.dataset.kind).toBe('blocked');
    expect(title.textContent).toBe('Bag Full!');
    expect(sub.classList.contains('sg-hidden')).toBe(true);
    expect(callout.style.transform).toContain('rotate(');

    // 4. Delivery immediately clears callout and resets cooldown
    eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'child_solo',
      countDelivered: 12,
      pointsAwarded: 1200,
      totalScore: 1200,
      timeBonusSec: 12,
      worldX: 0,
      worldY: 0,
      worldZ: -20,
    });
    stepUi(0.016, proj);
    expect(layer.classList.contains('sg-hidden')).toBe(true);

    // 5. Dropping carriedCount below maxCarryCapacity also clears any active callout
    eventBus.emit('PRESENT_PICKUP_BLOCKED', {
      presentDefId: 'gift_common',
      worldX: 0,
      worldY: 0,
      worldZ: -12,
      skierX: 0,
      skierY: 0,
      skierZ: -11,
      deflectDirX: 1,
      deflectDirZ: 0,
      carriedCount: sim.getState().maxCarryCapacity,
      maxCapacity: sim.getState().maxCarryCapacity,
    });
    stepUi(0.05, proj);
    expect(layer.classList.contains('sg-hidden')).toBe(false);
    sim.setCarriedPresentsCountForQA(3);
    stepUi(0.016, proj);
    expect(layer.classList.contains('sg-hidden')).toBe(true);
    expect(doc.createdCount).toBe(createdAtInit);
    expect(ui).toBeDefined();
    dispose();
    expect(eventBus.listenerCount()).toBe(0);

    // 6. Reduced motion omits scale/rotate transforms
    const prevWin = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      matchMedia: () => ({ matches: true }),
    };
    try {
      const rmDoc = new MockDocument();
      const rmMount = new MockElement('div', rmDoc);
      const rmBus = new EventBus<SimEventMap>();
      const rmUi = new GameUI(rmMount as unknown as HTMLElement, rmBus, {
        onStart: () => {},
        onResume: () => {},
        onRestart: () => {},
        onSelectSkier: () => {},
        onTogglePause: () => {},
        onToggleBlizzard: () => {},
        onToggleDebugDraw: () => {},
        onToggleTelemetry: () => {},
        onSetTiltEnabled: () => {},
      });
      rmBus.emit('PRESENT_PICKUP_BLOCKED', {
        presentDefId: 'gift_common',
        worldX: 0,
        worldY: 0,
        worldZ: -10,
        skierX: 0,
        skierY: 0,
        skierZ: -9,
        deflectDirX: 1,
        deflectDirZ: 0,
        carriedCount: 12,
        maxCapacity: 12,
      });
      rmUi.update(
        {
          simState: createStubSimState({ carriedCount: 12, maxCarryCapacity: 12 }),
          profiler: {
            frameMs: 4, simMs: 1, renderMs: 2, streamMs: 1,
            avgFrameMs: 16, avgSimMs: 1, avgRenderMs: 2, maxFrameMs: 8, maxSimMs: 2,
            fps: 60, simSteps: 1,
          },
          renderStats: createRenderTelemetryStats(),
          leakStatus: createLeakCheckStatus(),
          hasSteered: true,
          debugDrawEnabled: false,
          telemetryVisible: false,
          tiltEnabled: false,
          tiltStatus: 'inactive',
          overlayMode: 'playing',
          projectWorldToScreen: proj,
        },
        0.15,
      );
      const rmCallout = rmMount.findByClass('sg-world-bagfull')[0]!;
      expect(rmCallout.style.transform).not.toContain('scale(');
      expect(rmCallout.style.transform).not.toContain('rotate(');
      rmUi.dispose();
    } finally {
      (globalThis as { window?: unknown }).window = prevWin;
    }
  });

  it('shows self-retiring first-delivery hint bubble on pickup with cooldown, priority over Bag Full!, and reduced motion', () => {
    const { ui, doc, mountEl, eventBus, sim, createdAtInit, stepUi, dispose } = createHarness();
    const layer = mountEl.findByClass('sg-bagfull-layer')[0]!;
    const callout = mountEl.findByClass('sg-world-bagfull')[0]!;
    const title = mountEl.findByClass('sg-world-bagfull-title')[0]!;
    const sub = mountEl.findByClass('sg-world-bagfull-sub')[0]!;
    const proj: WorldToScreenProjector = (_wx, _wy, _wz, out) => {
      out.x = 500;
      out.y = 320;
      out.visible = true;
      return true;
    };

    expect(layer.classList.contains('sg-hidden')).toBe(true);
    sim.setCarriedPresentsCountForQA(1);

    // 1. First pickup (< maxCapacity) with 0 delivered -> warm spruce/parchment delivery hint, zero shake/rotate
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_common',
      worldX: 0,
      worldY: 0,
      worldZ: -5,
      lockedPoints: 50,
      timeBonusSec: 1,
      isGlowing: false,
      carriedCount: 1,
      maxCapacity: sim.getState().maxCarryCapacity,
    });
    stepUi(0.25, proj);
    expect(layer.classList.contains('sg-hidden')).toBe(false);
    expect(callout.dataset.kind).toBe('delivery-hint');
    expect(title.textContent).toBe('Deliver gifts for points');
    expect(sub.classList.contains('sg-hidden')).toBe(false);
    expect(sub.textContent).toBe('Ski near kids to deliver');
    expect(callout.style.transform).toContain('scale(');
    expect(callout.style.transform).toContain('rotate(0.00deg)');

    // 2. Second pickup inside 4.5s cooldown does NOT restart/strobe the active hint
    const midTransform = callout.style.transform;
    const midOpacity = callout.style.opacity;
    sim.setCarriedPresentsCountForQA(2);
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_common',
      worldX: 0,
      worldY: 0,
      worldZ: -8,
      lockedPoints: 50,
      timeBonusSec: 1,
      isGlowing: false,
      carriedCount: 2,
      maxCapacity: sim.getState().maxCarryCapacity,
    });
    stepUi(0, proj);
    expect(callout.dataset.kind).toBe('delivery-hint');
    expect(callout.style.opacity).toBe(midOpacity);
    expect(callout.style.transform).toBe(midTransform);

    // 3. After 1.9s duration expires, bubble hides; pickup still inside 4.5s cooldown stays hidden
    stepUi(1.7, proj);
    expect(layer.classList.contains('sg-hidden')).toBe(true);
    sim.setCarriedPresentsCountForQA(3);
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_common',
      worldX: 0,
      worldY: 0,
      worldZ: -12,
      lockedPoints: 50,
      timeBonusSec: 1,
      isGlowing: false,
      carriedCount: 3,
      maxCapacity: sim.getState().maxCarryCapacity,
    });
    stepUi(0.1, proj);
    expect(layer.classList.contains('sg-hidden')).toBe(true);

    // 4. After 4.5s cooldown expires (still 0 delivered), next pickup shows hint again
    stepUi(3.0, proj);
    sim.setCarriedPresentsCountForQA(4);
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_common',
      worldX: 0,
      worldY: 0,
      worldZ: -16,
      lockedPoints: 50,
      timeBonusSec: 1,
      isGlowing: false,
      carriedCount: 4,
      maxCapacity: sim.getState().maxCarryCapacity,
    });
    stepUi(0.15, proj);
    expect(layer.classList.contains('sg-hidden')).toBe(false);
    expect(callout.dataset.kind).toBe('delivery-hint');

    // 5. Bag Full! overrides an active delivery-hint
    const maxCap = sim.getState().maxCarryCapacity;
    sim.setCarriedPresentsCountForQA(maxCap);
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_classic',
      worldX: 0,
      worldY: 0,
      worldZ: -20,
      lockedPoints: 200,
      timeBonusSec: 4,
      isGlowing: false,
      carriedCount: maxCap,
      maxCapacity: maxCap,
    });
    stepUi(0.15, proj);
    expect(callout.dataset.kind).toBe('filled');
    expect(title.textContent).toBe('Bag Full!');

    // 6. Delivery immediately clears bubble AND permanently retires hint across resetRunState()
    eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'child_solo',
      countDelivered: maxCap,
      pointsAwarded: 1200,
      totalScore: 1200,
      timeBonusSec: 12,
      worldX: 0,
      worldY: 0,
      worldZ: -28,
    });
    stepUi(0.05, proj);
    expect(layer.classList.contains('sg-hidden')).toBe(true);

    ui.resetRunState(sim.getState());
    sim.setCarriedPresentsCountForQA(1);
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_common',
      worldX: 0,
      worldY: 0,
      worldZ: -5,
      lockedPoints: 50,
      timeBonusSec: 1,
      isGlowing: false,
      carriedCount: 1,
      maxCapacity: maxCap,
    });
    stepUi(0.15, proj);
    expect(layer.classList.contains('sg-hidden')).toBe(true);

    // 7. Re-enabling via setHasDeliveredGift(false) restores hint, and dropping carriedCount to 0 hides it
    ui.setHasDeliveredGift(false);
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_common',
      worldX: 0,
      worldY: 0,
      worldZ: -8,
      lockedPoints: 50,
      timeBonusSec: 1,
      isGlowing: false,
      carriedCount: 1,
      maxCapacity: maxCap,
    });
    stepUi(0.15, proj);
    expect(layer.classList.contains('sg-hidden')).toBe(false);
    expect(callout.dataset.kind).toBe('delivery-hint');
    sim.setCarriedPresentsCountForQA(0);
    stepUi(0.016, proj);
    expect(layer.classList.contains('sg-hidden')).toBe(true);

    // 8. Zero DOM allocations across entire lifecycle
    expect(doc.createdCount).toBe(createdAtInit);
    dispose();
  });

  it('shows Resume Run, Play/Replay Chapter N, and Endless Slopes on the Main Menu while paused without mutating DOM or replaying Goal Panel', () => {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ seed: 123, gameMode: 'campaign', campaignLevel: 2, eventBus });

    const onResume = vi.fn();
    const onStart = vi.fn();
    const onStartEndless = vi.fn();
    const onCloseBook = vi.fn();

    const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, {
      onStart,
      onStartEndless,
      onResume,
      onRestart: vi.fn(),
      onCloseBook,
      onReturnToMenu: vi.fn(),
      onSelectSkier: vi.fn(),
      onTogglePause: vi.fn(),
      onToggleBlizzard: vi.fn(),
      onToggleDebugDraw: vi.fn(),
      onToggleTelemetry: vi.fn(),
      onSetTiltEnabled: vi.fn(),
    });
    const createdAtInit = doc.createdCount;

    const profiler: ProfilerSnapshot = {
      frameMs: 4,
      simMs: 1,
      renderMs: 2,
      streamMs: 0.2,
      avgFrameMs: 16,
      avgSimMs: 1,
      avgRenderMs: 2,
      maxFrameMs: 6,
      maxSimMs: 2,
      fps: 60,
      simSteps: 1,
    };
    const renderStats = createRenderTelemetryStats();
    const leakStatus = createLeakCheckStatus();

    const step = (
      overlayMode: 'cover' | 'start' | 'playing' | 'paused' | 'gameover',
      extras?: {
        hasPausedRun?: boolean;
        selectedChapter?: number;
        selectedSkierId?: string;
        highestUnlockedChapter?: number;
      },
      dt = 0.016,
    ): void => {
      ui.update(
        {
          simState: sim.getState(),
          profiler,
          renderStats,
          leakStatus,
          hasSteered: true,
          debugDrawEnabled: false,
          telemetryVisible: false,
          tiltEnabled: false,
          tiltStatus: 'unsupported',
          overlayMode,
          ...extras,
        },
        dt,
      );
    };

    const overlayEl = mountEl.findByClass('sg-overlay')[0]!;
    const actionsRow = mountEl.findByClass('sg-modal-actions')[0]!;
    const resumeBtn = mountEl.findByClass('sg-cta-resume')[0]!;
    const primaryBtn = mountEl.findByClass('sg-cta-primary')[0]!;
    const primaryLabel = mountEl.findByClass('sg-cta-label')[0]!;
    const endlessBtn = mountEl.findByClass('sg-cta-endless')[0]!;
    const helpBtn = mountEl.findByClass('sg-btn-help')[0]!;
    const settingsBtn = mountEl.findByClass('sg-btn-settings')[0]!;
    const settingsBackdrop = mountEl.findByClass('sg-settings-backdrop')[0]!;
    const skierCards = mountEl.findByClass('sg-skier-card');
    const goalPanel = mountEl.findByClass('sg-goal-panel')[0]!;
    const goalHeading = mountEl.findByClass('sg-goal-heading')[0]!;
    const goalDetails = mountEl.findByClass('sg-goal-details')[0]!;

    // 1. Default Main Menu (no paused run)
    step('start', { hasPausedRun: false, selectedChapter: 2, highestUnlockedChapter: 2 });
    expect(actionsRow.dataset.pausedRun).toBe('false');
    expect(resumeBtn.classList.contains('sg-hidden')).toBe(true);
    expect(primaryLabel.textContent).toBe('Play Chapter 2');
    expect(endlessBtn.classList.contains('sg-hidden')).toBe(false);

    // 2. Paused Main Menu reveals Resume Run, keeps Play Chapter 2, keeps Endless Slopes
    step('start', {
      hasPausedRun: true,
      selectedChapter: 2,
      selectedSkierId: 'skier_badger',
      highestUnlockedChapter: 2,
    });
    expect(actionsRow.dataset.pausedRun).toBe('true');
    expect(resumeBtn.classList.contains('sg-hidden')).toBe(false);
    expect(resumeBtn.textContent).toBe('Resume Run');
    expect(primaryLabel.textContent).toBe('Play Chapter 2');
    expect(endlessBtn.classList.contains('sg-hidden')).toBe(false);

    // Highlighted skier reflects selectedSkierId decoupled from simState.skierId while paused
    expect(skierCards.find((c) => c.dataset.skierId === 'skier_badger')?.dataset.selected).toBe('true');
    expect(skierCards.find((c) => c.dataset.skierId === sim.getState().skierId)?.dataset.selected).toBe('false');

    // Actions close open subpages and fire expected callbacks
    settingsBtn.click();
    expect(settingsBackdrop.classList.contains('sg-hidden')).toBe(false);
    resumeBtn.click();
    expect(settingsBackdrop.classList.contains('sg-hidden')).toBe(true);
    expect(onResume).toHaveBeenCalledTimes(1);

    primaryBtn.click();
    expect(onStart).toHaveBeenCalledWith(2);

    endlessBtn.click();
    expect(onStartEndless).toHaveBeenCalledTimes(1);

    // Selecting Chapter 5 updates primary label live while paused
    mountEl.findByClass('sg-chapter-stamp').find((b) => b.dataset.levelNumber === '5')!.click();
    expect(primaryLabel.textContent).toBe('Play Chapter 5');

    // Escape on Help opened from paused Main Menu returns to Main Menu without closing book to Cover
    helpBtn.click();
    expect(overlayEl.dataset.mode).toBe('help');
    doc.dispatch('keydown', { key: 'Escape' });
    expect(overlayEl.dataset.mode).toBe('start');
    expect(onCloseBook).not.toHaveBeenCalled();

    // Toggling hasPausedRun back to false hides Resume Run and keeps Play/Replay Chapter N
    step('start', { hasPausedRun: false, selectedChapter: 2, highestUnlockedChapter: 2 });
    expect(actionsRow.dataset.pausedRun).toBe('false');
    expect(resumeBtn.classList.contains('sg-hidden')).toBe(true);
    expect(primaryLabel.textContent).toBe('Play Chapter 2');

    // Goal Stage panel stays docked (does not replay entrance lift) across playing -> paused -> start (hasPausedRun) -> help -> start -> playing
    sim.startCampaignLevel(2, 'qa');
    expect(sim.jumpToGoalStageForQA()).toBe(true);
    step('playing', { hasPausedRun: false }, 0.05);
    expect(goalPanel.classList.contains('sg-hidden')).toBe(false);
    expect(goalPanel.style.transform).toContain('translate3d(0, -');
    step('playing', { hasPausedRun: false }, 2.0);
    expect(goalPanel.style.transform).toBe('');
    expect(goalHeading.style.transform).toBe('');
    expect(goalDetails.style.maxHeight).toBe('');
    expect(goalDetails.style.opacity).toBe('');

    step('paused', { hasPausedRun: true }, 0.1);
    expect(goalPanel.classList.contains('sg-hidden')).toBe(true);
    step('start', { hasPausedRun: true, selectedChapter: 2, highestUnlockedChapter: 2 }, 0.1);
    helpBtn.click();
    step('start', { hasPausedRun: true, selectedChapter: 2, highestUnlockedChapter: 2 }, 0.1);
    doc.dispatch('keydown', { key: 'Escape' });
    expect(overlayEl.dataset.mode).toBe('start');
    step('playing', { hasPausedRun: false }, 0.016);
    expect(goalPanel.classList.contains('sg-hidden')).toBe(false);
    expect(goalPanel.style.transform).toBe('');
    expect(goalHeading.style.transform).toBe('');
    expect(goalDetails.style.maxHeight).toBe('');
    expect(goalDetails.style.opacity).toBe('');

    expect(doc.createdCount).toBe(createdAtInit);
    ui.dispose();
    sim.dispose();
  });

  it('shows Continue Run + Play/Replay Chapter N when a saved run is available, gives Resume Run precedence while paused, and seeds rebase offsets on resetRunState(simState)', () => {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ seed: 123, gameMode: 'campaign', campaignLevel: 2, eventBus });

    const onResume = vi.fn();
    const onContinueSavedRun = vi.fn();
    const onStart = vi.fn();
    const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, {
      onStart,
      onStartEndless: vi.fn(),
      onResume,
      onContinueSavedRun,
      onRestart: vi.fn(),
      onReturnToMenu: vi.fn(),
      onSelectSkier: vi.fn(),
      onTogglePause: vi.fn(),
      onToggleBlizzard: vi.fn(),
      onToggleDebugDraw: vi.fn(),
      onToggleTelemetry: vi.fn(),
      onSetTiltEnabled: vi.fn(),
    });

    const profiler: ProfilerSnapshot = {
      frameMs: 4,
      simMs: 1,
      renderMs: 2,
      streamMs: 0.2,
      avgFrameMs: 16,
      avgSimMs: 1,
      avgRenderMs: 2,
      maxFrameMs: 6,
      maxSimMs: 2,
      fps: 60,
      simSteps: 1,
    };
    const renderStats = createRenderTelemetryStats();
    const leakStatus = createLeakCheckStatus();

    const step = (hasPausedRun: boolean, hasSavedRun: boolean): void => {
      ui.update(
        {
          simState: sim.getState(),
          profiler,
          renderStats,
          leakStatus,
          hasSteered: false,
          debugDrawEnabled: false,
          telemetryVisible: false,
          tiltEnabled: false,
          tiltStatus: 'unsupported',
          overlayMode: 'start',
          hasPausedRun,
          hasSavedRun,
          selectedChapter: 2,
          highestUnlockedChapter: 2,
        },
        0.016,
      );
    };

    const actionsRow = mountEl.findByClass('sg-modal-actions')[0]!;
    const resumeBtn = mountEl.findByClass('sg-cta-resume')[0]!;
    const primaryLabel = mountEl.findByClass('sg-cta-label')[0]!;

    // 1. Saved run available (no live pause): Continue Run + Play Chapter 2
    step(false, true);
    expect(actionsRow.dataset.pausedRun).toBe('false');
    expect(actionsRow.dataset.savedRun).toBe('true');
    expect(actionsRow.dataset.hasResume).toBe('true');
    expect(resumeBtn.classList.contains('sg-hidden')).toBe(false);
    expect(resumeBtn.textContent).toBe('Continue Run');
    expect(resumeBtn.dataset.action).toBe('continue');
    expect(primaryLabel.textContent).toBe('Play Chapter 2');

    resumeBtn.click();
    expect(onContinueSavedRun).toHaveBeenCalledTimes(1);
    expect(onResume).not.toHaveBeenCalled();

    // 2. Live pause takes precedence over saved run: Resume Run + Play Chapter 2
    step(true, true);
    expect(actionsRow.dataset.pausedRun).toBe('true');
    expect(actionsRow.dataset.savedRun).toBe('false');
    expect(actionsRow.dataset.hasResume).toBe('true');
    expect(resumeBtn.textContent).toBe('Resume Run');
    expect(resumeBtn.dataset.action).toBe('resume');
    expect(primaryLabel.textContent).toBe('Play Chapter 2');

    resumeBtn.click();
    expect(onResume).toHaveBeenCalledTimes(1);
    expect(onContinueSavedRun).toHaveBeenCalledTimes(1);

    // 3. No paused or saved run hides button and resets dataset flags
    step(false, false);
    expect(actionsRow.dataset.pausedRun).toBe('false');
    expect(actionsRow.dataset.savedRun).toBe('false');
    expect(actionsRow.dataset.hasResume).toBe('false');
    expect(resumeBtn.classList.contains('sg-hidden')).toBe(true);
    expect(primaryLabel.textContent).toBe('Play Chapter 2');

    // 4. resetRunState(simState) seeds rebase offsets and score cleanly
    const fakeState = {
      ...sim.getState(),
      worldGeneration: 7,
      score: 420,
      rebase: {
        rebaseCount: 0,
        offsetX: 120,
        offsetY: -30,
        offsetZ: 240,
        lastDeltaX: 0,
        lastDeltaY: 0,
        lastDeltaZ: 0,
      },
    };
    ui.resetRunState(fakeState);
    const popupInternals = (
      ui as unknown as {
        lastRebaseCount: number;
        lastOriginOffsetX: number;
        lastOriginOffsetY: number;
        lastOriginOffsetZ: number;
      }
    );
    expect(popupInternals.lastRebaseCount).toBe(0);
    expect(popupInternals.lastOriginOffsetX).toBe(120);
    expect(popupInternals.lastOriginOffsetY).toBe(-30);
    expect(popupInternals.lastOriginOffsetZ).toBe(240);

    ui.dispose();
    sim.dispose();
  });

  it('animates the Continue Run chapter/stage banner from center screen to bottom with zero per-frame DOM mutations', () => {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ seed: 123, gameMode: 'campaign', campaignLevel: 4, eventBus });
    const cp = sim.getLatestCheckpoint()!;
    expect(sim.restoreFromCheckpoint(cp, { showContinueBanner: true })).toBe(true);

    const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, {
      onStart: vi.fn(),
      onStartEndless: vi.fn(),
      onResume: vi.fn(),
      onRestart: vi.fn(),
      onReturnToMenu: vi.fn(),
      onSelectSkier: vi.fn(),
      onTogglePause: vi.fn(),
      onToggleBlizzard: vi.fn(),
      onToggleDebugDraw: vi.fn(),
      onToggleTelemetry: vi.fn(),
      onSetTiltEnabled: vi.fn(),
    });
    const createdAtInit = doc.createdCount;

    const profiler: ProfilerSnapshot = {
      frameMs: 4,
      simMs: 1,
      renderMs: 2,
      streamMs: 0.2,
      avgFrameMs: 16,
      avgSimMs: 1,
      avgRenderMs: 2,
      maxFrameMs: 6,
      maxSimMs: 2,
      fps: 60,
      simSteps: 1,
    };
    const renderStats = createRenderTelemetryStats();
    const leakStatus = createLeakCheckStatus();
    const intent = createMutablePlayerIntent();

    const pushFrame = (): void => {
      ui.update(
        {
          simState: sim.getState(),
          profiler,
          renderStats,
          leakStatus,
          hasSteered: false,
          debugDrawEnabled: false,
          telemetryVisible: false,
          tiltEnabled: false,
          tiltStatus: 'unsupported',
          overlayMode: 'playing',
        },
        1 / 60,
      );
    };

    const cardEl = mountEl.findByClass('sg-transition-card')[0]!;
    const kickerEl = mountEl.findByClass('sg-transition-kicker')[0]!;
    const titleEl = mountEl.findByClass('sg-transition-title')[0]!;
    const subEl = mountEl.findByClass('sg-transition-sub')[0]!;

    // Center hold (~0.27s): hero kicker centered and lifted, details collapsed
    for (let t = 0; t < 16; t++) {
      sim.savePreviousPoses();
      sim.step(1 / 60, intent);
    }
    pushFrame();
    expect(cardEl.classList.contains('sg-hidden')).toBe(false);
    expect(cardEl.dataset.kind).toBe('continue');
    expect(cardEl.dataset.stage).toBe('banner');
    expect(cardEl.dataset.endless).toBe('false');
    expect(kickerEl.textContent).toBe('CONTINUING CHAPTER 4');
    expect(titleEl.textContent).toBe('Cedar Ridge');
    expect(subEl.textContent).toContain('Intermediate Trail');
    expect(cardEl.style.transform).toContain('translate3d(0, -40.00dvh, 0)');

    // Settled at bottom and remains visible at full opacity after 4+ seconds without push-off
    for (let t = 0; t < 240; t++) {
      sim.savePreviousPoses();
      sim.step(1 / 60, intent);
      pushFrame();
    }
    expect(sim.getState().campaign.transition.phase).toBe('awaiting_push_off');
    expect(cardEl.classList.contains('sg-hidden')).toBe(false);
    expect(cardEl.style.opacity).toBe('1');
    expect(cardEl.style.transform).toBe('');
    expect(doc.createdCount).toBe(createdAtInit);

    // Pushing off fades out and hides the continue banner cleanly
    intent.pushOff = true;
    intent.pushOffPower = 0.75;
    sim.savePreviousPoses();
    sim.step(1 / 60, intent);
    intent.pushOff = false;
    pushFrame();
    for (let t = 0; t < 40; t++) {
      sim.savePreviousPoses();
      sim.step(1 / 60, intent);
      pushFrame();
    }
    expect(sim.getState().campaign.transition.active).toBe(false);
    expect(cardEl.classList.contains('sg-hidden')).toBe(true);
    expect(doc.createdCount).toBe(createdAtInit);

    // Endless continue switches dataset.endless to true
    const endSim = new SkiSimulation({ seed: 55, gameMode: 'endless' });
    const endCp = endSim.getLatestCheckpoint()!;
    expect(sim.restoreFromCheckpoint(endCp, { showContinueBanner: true })).toBe(true);
    for (let t = 0; t < 16; t++) {
      sim.savePreviousPoses();
      sim.step(1 / 60, intent);
    }
    pushFrame();
    expect(cardEl.dataset.endless).toBe('true');
    expect(kickerEl.textContent).toBe('CONTINUING ENDLESS');
    expect(titleEl.textContent).toBe('Endless Slopes');

    endSim.dispose();
    ui.dispose();
    sim.dispose();
  });

  it('swaps Continue Run and Play/Replay Chapter N via FLIP animation on chapter change, stays swapped on re-select, and respects prefers-reduced-motion', () => {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ seed: 123, gameMode: 'campaign', campaignLevel: 2, eventBus });
    const onSelectChapter = vi.fn();
    const onSelectSkier = vi.fn();

    const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, {
      onStart: vi.fn(),
      onStartEndless: vi.fn(),
      onResume: vi.fn(),
      onContinueSavedRun: vi.fn(),
      onRestart: vi.fn(),
      onReturnToMenu: vi.fn(),
      onSelectChapter,
      onSelectSkier,
      onTogglePause: vi.fn(),
      onToggleBlizzard: vi.fn(),
      onToggleDebugDraw: vi.fn(),
      onToggleTelemetry: vi.fn(),
      onSetTiltEnabled: vi.fn(),
    });

    const profiler: ProfilerSnapshot = {
      frameMs: 4,
      simMs: 1,
      renderMs: 2,
      streamMs: 0.2,
      avgFrameMs: 16,
      avgSimMs: 1,
      avgRenderMs: 2,
      maxFrameMs: 6,
      maxSimMs: 2,
      fps: 60,
      simSteps: 1,
    };
    const renderStats = createRenderTelemetryStats();
    const leakStatus = createLeakCheckStatus();

    const pushMenu = (overlayMode: 'start' | 'playing', hasSavedRun = true, selectedChapter = 2): void => {
      ui.update(
        {
          simState: sim.getState(),
          profiler,
          renderStats,
          leakStatus,
          hasSteered: false,
          debugDrawEnabled: false,
          telemetryVisible: false,
          tiltEnabled: false,
          tiltStatus: 'unsupported',
          overlayMode,
          hasPausedRun: false,
          hasSavedRun,
          selectedChapter,
          highestUnlockedChapter: 3,
        },
        0.016,
      );
    };

    const actionsRow = mountEl.findByClass('sg-modal-actions')[0]!;
    const resumeBtn = mountEl.findByClass('sg-cta-resume')[0]!;
    const primaryBtn = mountEl.findByClass('sg-cta-primary')[0]!;
    const chapterStamps = mountEl.findByClass('sg-chapter-stamp');
    const skierCards = mountEl.findByClass('sg-skier-card');

    // Mock FLIP measurement & Web Animations API
    const resumeAnimSpy = vi.fn(() => ({ cancel: vi.fn(), addEventListener: vi.fn() }));
    const primaryAnimSpy = vi.fn(() => ({ cancel: vi.fn(), addEventListener: vi.fn() }));
    Object.assign(resumeBtn, {
      getBoundingClientRect: () =>
        actionsRow.dataset.actionsSwapped === 'true'
          ? { left: 40, top: 200, width: 190, height: 40 }
          : { left: 100, top: 140, width: 268, height: 48 },
      animate: resumeAnimSpy,
    });
    Object.assign(primaryBtn, {
      getBoundingClientRect: () =>
        actionsRow.dataset.actionsSwapped === 'true'
          ? { left: 100, top: 140, width: 268, height: 48 }
          : { left: 40, top: 200, width: 190, height: 40 },
      animate: primaryAnimSpy,
    });

    const primaryLabel = mountEl.findByClass('sg-cta-label')[0]!;
    pushMenu('start', true, 2);
    expect(actionsRow.dataset.actionsSwapped).toBe('false');
    expect(primaryLabel.textContent).toBe('Play Chapter 2');

    // Already-selected chapter (2) and skier change do not swap
    chapterStamps.find((b) => b.dataset.levelNumber === '2')!.click();
    expect(actionsRow.dataset.actionsSwapped).toBe('false');
    skierCards.find((b) => b.dataset.skierId === 'skier_gnome')!.click();
    expect(onSelectSkier).toHaveBeenCalledWith('skier_gnome');
    expect(actionsRow.dataset.actionsSwapped).toBe('false');
    expect(resumeAnimSpy).not.toHaveBeenCalled();
    expect(primaryAnimSpy).not.toHaveBeenCalled();

    // Selecting Chapter 3 swaps with FLIP animations and updates label
    chapterStamps.find((b) => b.dataset.levelNumber === '3')!.click();
    expect(onSelectChapter).toHaveBeenCalledWith(3);
    expect(actionsRow.dataset.actionsSwapped).toBe('true');
    expect(primaryLabel.textContent).toBe('Play Chapter 3');
    expect(resumeAnimSpy).toHaveBeenCalledTimes(1);
    expect(primaryAnimSpy).toHaveBeenCalledTimes(1);

    // Re-selecting resume chapter (2) keeps them swapped without re-animating and updates label back
    chapterStamps.find((b) => b.dataset.levelNumber === '2')!.click();
    expect(actionsRow.dataset.actionsSwapped).toBe('true');
    expect(primaryLabel.textContent).toBe('Play Chapter 2');
    expect(resumeAnimSpy).toHaveBeenCalledTimes(1);
    expect(primaryAnimSpy).toHaveBeenCalledTimes(1);

    // Entering playing resets actionsSwapped back to false
    pushMenu('playing', false, 2);
    expect(actionsRow.dataset.actionsSwapped).toBe('false');

    ui.dispose();

    // Reduced-motion flips dataset immediately without invoking animate()
    const origWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      matchMedia: (q: string) => ({ matches: q.includes('prefers-reduced-motion') }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    try {
      const rmDoc = new MockDocument();
      const rmMount = new MockElement('div', rmDoc);
      const rmUi = new GameUI(rmMount as unknown as HTMLElement, eventBus, {
        onStart: vi.fn(),
        onStartEndless: vi.fn(),
        onResume: vi.fn(),
        onContinueSavedRun: vi.fn(),
        onRestart: vi.fn(),
        onReturnToMenu: vi.fn(),
        onSelectSkier: vi.fn(),
        onTogglePause: vi.fn(),
        onToggleBlizzard: vi.fn(),
        onToggleDebugDraw: vi.fn(),
        onToggleTelemetry: vi.fn(),
        onSetTiltEnabled: vi.fn(),
      });
      const rmActions = rmMount.findByClass('sg-modal-actions')[0]!;
      const rmResume = rmMount.findByClass('sg-cta-resume')[0]!;
      const rmPrimary = rmMount.findByClass('sg-cta-primary')[0]!;
      const rmAnimSpy = vi.fn();
      Object.assign(rmResume, {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 40 }),
        animate: rmAnimSpy,
      });
      Object.assign(rmPrimary, {
        getBoundingClientRect: () => ({ left: 0, top: 50, width: 200, height: 40 }),
        animate: rmAnimSpy,
      });
      rmUi.update(
        {
          simState: sim.getState(),
          profiler,
          renderStats,
          leakStatus,
          hasSteered: false,
          debugDrawEnabled: false,
          telemetryVisible: false,
          tiltEnabled: false,
          tiltStatus: 'unsupported',
          overlayMode: 'start',
          hasPausedRun: false,
          hasSavedRun: true,
          selectedChapter: 2,
          highestUnlockedChapter: 3,
        },
        0.016,
      );
      rmMount.findByClass('sg-chapter-stamp').find((b) => b.dataset.levelNumber === '3')!.click();
      expect(rmActions.dataset.actionsSwapped).toBe('true');
      expect(rmAnimSpy).not.toHaveBeenCalled();
      rmUi.dispose();
    } finally {
      (globalThis as { window?: unknown }).window = origWindow;
      sim.dispose();
    }
  });

  it('builds curved SVG textPath ribbon banners along RIBBON_TEXT_PATH_D with safe XML escaping and uppercasing', () => {
    const markup = svgRibbonBanner('gameover', "Time's Up!", 'sg-ribbon-text-bookmark');
    expect(markup).toContain('<svg viewBox="0 0 380 68" aria-hidden="true">');
    expect(markup).toContain(`<defs><path id="sg-ribbon-arc-gameover" d="${RIBBON_TEXT_PATH_D}"/></defs>`);
    expect(markup).toContain('<use href="#sg-sym-ribbon"/>');
    expect(markup).toContain('<text class="sg-ribbon-svg-text sg-ribbon-text-bookmark" dy="0.35em">');
    expect(markup).toContain(
      '<textPath href="#sg-ribbon-arc-gameover" startOffset="50%" text-anchor="middle">TIME&#39;S UP!</textPath>',
    );

    const escaped = svgRibbonBanner('test', `Sun & <Snow> "Ice" 'Peak'`, 'sg-ribbon-text-menu');
    expect(escaped).toContain('SUN &amp; &lt;SNOW&gt; &quot;ICE&quot; &#39;PEAK&#39;');
    expect(escaped).toContain('id="sg-ribbon-arc-test"');
    expect(escaped).toContain('href="#sg-ribbon-arc-test"');
  });

  it('mounts curved SVG textPath titles with unique arc IDs across all 4 ribbons while keeping semantic heading text', () => {
    const { mountEl, dispose } = createHarness();
    try {
      const coverWrap = mountEl.findByClass('sg-cover-ribbon-wrap')[0]!;
      const menuBackdrop = mountEl.findByClass('sg-banner-backdrop')[0]!;
      const pauseRibbon = mountEl.findByClass('sg-pause-bookmark-wrap')[0]!.findByClass('sg-bookmark-ribbon')[0]!;
      const gameoverRibbon = mountEl.findByClass('sg-gameover-wrap')[0]!.findByClass('sg-bookmark-ribbon')[0]!;

      const cases = [
        {
          slotId: 'cover',
          el: coverWrap,
          textClass: 'sg-ribbon-text-cover',
          expectedSvgText: 'TALES OF THE SNOWY SLOPES',
        },
        {
          slotId: 'menu',
          el: menuBackdrop,
          textClass: 'sg-ribbon-text-menu',
          expectedSvgText: 'BEFORE SUNSET',
        },
        {
          slotId: 'pause',
          el: pauseRibbon,
          textClass: 'sg-ribbon-text-bookmark',
          expectedSvgText: 'JOURNEY PAUSED',
        },
        {
          slotId: 'gameover',
          el: gameoverRibbon,
          textClass: 'sg-ribbon-text-bookmark',
          expectedSvgText: 'TIME&#39;S UP!',
        },
      ] as const;

      const seenArcIds = new Set<string>();
      for (const item of cases) {
        const expectedArcId = `sg-ribbon-arc-${item.slotId}`;
        expect(item.el.innerHTML).toContain('<use href="#sg-sym-ribbon"/>');
        expect(item.el.innerHTML).toContain(`<path id="${expectedArcId}" d="${RIBBON_TEXT_PATH_D}"/>`);
        expect(item.el.innerHTML).toContain(`class="sg-ribbon-svg-text ${item.textClass}"`);
        expect(item.el.innerHTML).toContain(
          `<textPath href="#${expectedArcId}" startOffset="50%" text-anchor="middle">${item.expectedSvgText}</textPath>`,
        );
        const match = /<path id="([^"]+)"/.exec(item.el.innerHTML);
        expect(match?.[1]).toBe(expectedArcId);
        seenArcIds.add(match![1]!);
      }
      expect(seenArcIds.size).toBe(4);

      // Semantic visually-hidden headings keep original casing for screen readers & DOM assertions
      expect(mountEl.findByClass('sg-cover-subtitle')[0]!.textContent).toBe('Tales of the Snowy Slopes');
      expect(mountEl.findByClass('sg-modal-title')[0]!.textContent).toBe('Before Sunset');
      expect(
        mountEl.findByClass('sg-pause-bookmark-wrap')[0]!.findByClass('sg-bookmark-title')[0]!.textContent,
      ).toBe('Journey Paused');
      expect(
        mountEl.findByClass('sg-gameover-wrap')[0]!.findByClass('sg-bookmark-title')[0]!.textContent,
      ).toBe("Time's Up!");

      // Styles define curved SVG text rules and keep visually-hidden semantic titles non-interactive
      expect(HUD_STYLES).toContain('.sg-ribbon-svg-text');
      expect(HUD_STYLES).toContain('.sg-ribbon-text-cover');
      expect(HUD_STYLES).toContain('.sg-ribbon-text-menu');
      expect(HUD_STYLES).toContain('.sg-ribbon-text-bookmark');
      expect(HUD_STYLES).toMatch(/\.sg-cover-subtitle[\s\S]*clip-path:\s*inset\(50%\)/);
    } finally {
      dispose();
    }
  });

  it('renders chapter stamp stars, selected best-score pill, and Goal Stage earned stars + New Best with zero DOM allocations', () => {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const bus = new EventBus<SimEventMap>();
    const ui = new GameUI(mountEl as unknown as HTMLElement, bus, {
      onStart: vi.fn(),
      onStartEndless: vi.fn(),
      onResume: vi.fn(),
      onRestart: vi.fn(),
      onSelectSkier: vi.fn(),
      onTogglePause: vi.fn(),
      onToggleBlizzard: vi.fn(),
      onToggleDebugDraw: vi.fn(),
      onToggleTelemetry: vi.fn(),
      onSetTiltEnabled: vi.fn(),
    });
    const createdAtInit = doc.createdCount;
    const prof: ProfilerSnapshot = {
      frameMs: 4, simMs: 1, renderMs: 2, streamMs: 0.2,
      avgFrameMs: 16, avgSimMs: 1, avgRenderMs: 2, maxFrameMs: 6, maxSimMs: 2,
      fps: 60, simSteps: 1,
    };
    const renderStats = createRenderTelemetryStats();
    const leakStatus = createLeakCheckStatus();
    const records = {
      1: { bestScore: 9850, bestStars: 3 as const },
      2: { bestScore: 6420, bestStars: 2 as const },
      4: { bestScore: 4100, bestStars: 1 as const },
    };

    const push = (
      overlayMode: 'start' | 'playing',
      simOverrides: Parameters<typeof createStubSimState>[0] = {},
      dataOverrides: Partial<Parameters<GameUI['update']>[0]> = {},
    ): void => {
      ui.update(
        {
          simState: createStubSimState(simOverrides),
          profiler: prof,
          renderStats,
          leakStatus,
          hasSteered: true,
          debugDrawEnabled: false,
          telemetryVisible: false,
          tiltEnabled: false,
          tiltStatus: 'unsupported',
          overlayMode,
          ...dataOverrides,
        },
        0.016,
      );
    };

    const stamps = mountEl.findByClass('sg-chapter-stamp');
    const modalSub = mountEl.findByClass('sg-modal-sub')[0]!;
    const primaryLabel = mountEl.findByClass('sg-cta-label')[0]!;
    const bestRow = mountEl.findByClass('sg-chapter-best-row')[0]!;
    const bestScoreEl = mountEl.findByClass('sg-chapter-best-score')[0]!;
    const bestStars = mountEl.findByClass('sg-chapter-best-star');
    const goalPanel = mountEl.findByClass('sg-goal-panel')[0]!;
    const goalStars = mountEl.findByClass('sg-goal-star');
    const goalNewBest = mountEl.findByClass('sg-goal-new-best')[0]!;

    // Main menu with all chapters unlocked: Ch 1 (3★), Ch 2 (2★), Ch 3 unplayed (0★), Ch 4 (1★), Ch 5+ unlocked-unplayed (0★)
    push(
      'start',
      {},
      { selectedChapter: 1, highestUnlockedChapter: 4, chapterRecords: records, chapterRecordsVersion: 1 },
    );
    expect(modalSub.textContent).toBe('Chapter 1 · Morning Meadow — Novice Trail');
    expect(primaryLabel.textContent).toBe('Replay Chapter 1');
    expect(stamps[0]!.dataset.stars).toBe('3');
    expect(stamps[0]!.findByClass('sg-chapter-stars')[0]!.classList.contains('sg-hidden')).toBe(false);
    expect(stamps[0]!.findByClass('sg-chapter-star').map((el) => el.dataset.filled)).toEqual([
      'true', 'true', 'true',
    ]);
    expect(stamps[0]!.attributes['aria-label']).toContain('3 of 3 stars');
    expect(stamps[1]!.dataset.stars).toBe('2');
    expect(stamps[1]!.findByClass('sg-chapter-star').map((el) => el.dataset.filled)).toEqual([
      'true', 'true', 'false',
    ]);
    expect(stamps[2]!.dataset.stars).toBe('0');
    expect(stamps[2]!.findByClass('sg-chapter-stars')[0]!.classList.contains('sg-hidden')).toBe(true);
    expect(stamps[3]!.dataset.stars).toBe('1');
    expect(stamps[4]!.dataset.locked).toBe('false');
    expect(stamps[4]!.dataset.stars).toBe('0');
    expect(stamps[4]!.findByClass('sg-chapter-stars')[0]!.classList.contains('sg-hidden')).toBe(true);

    expect(bestRow.classList.contains('sg-hidden')).toBe(false);
    expect(bestScoreEl.textContent).toBe('Best 9,850');
    expect(bestStars.map((el) => el.dataset.filled)).toEqual(['true', 'true', 'true']);

    // Selecting unplayed unlocked Chapter 3 hides best-score pill while keeping caption text intact
    push(
      'start',
      {},
      { selectedChapter: 3, highestUnlockedChapter: 4, chapterRecords: records, chapterRecordsVersion: 1 },
    );
    expect(modalSub.textContent).toBe('Chapter 3 · Sunlit Valley — Novice Trail');
    expect(primaryLabel.textContent).toBe('Play Chapter 3');
    expect(bestRow.classList.contains('sg-hidden')).toBe(true);

    // Starting Chapter 3 (without completing it) switches button to Replay Chapter 3 and shows 3 empty stars while keeping Best pill hidden
    const startedMask = playedChaptersToMask([3]);
    push(
      'start',
      {},
      {
        selectedChapter: 3,
        highestUnlockedChapter: 4,
        chapterRecords: records,
        chapterRecordsVersion: 1,
        playedChaptersMask: startedMask,
      },
    );
    expect(primaryLabel.textContent).toBe('Replay Chapter 3');
    expect(stamps[2]!.dataset.stars).toBe('0');
    expect(stamps[2]!.findByClass('sg-chapter-stars')[0]!.classList.contains('sg-hidden')).toBe(false);
    expect(stamps[2]!.findByClass('sg-chapter-star').map((el) => el.dataset.filled)).toEqual([
      'false', 'false', 'false',
    ]);
    expect(stamps[2]!.attributes['aria-label']).toContain('0 of 3 stars');
    expect(bestRow.classList.contains('sg-hidden')).toBe(true);

    // Never-started Chapter 5 still reads Play Chapter 5 and keeps stars hidden
    push(
      'start',
      {},
      {
        selectedChapter: 5,
        highestUnlockedChapter: 4,
        chapterRecords: records,
        chapterRecordsVersion: 1,
        playedChaptersMask: startedMask,
      },
    );
    expect(primaryLabel.textContent).toBe('Play Chapter 5');
    expect(stamps[4]!.findByClass('sg-chapter-stars')[0]!.classList.contains('sg-hidden')).toBe(true);

    // Selecting Chapter 2 shows 2★ + Best 6,420
    push(
      'start',
      {},
      { selectedChapter: 2, highestUnlockedChapter: 4, chapterRecords: records, chapterRecordsVersion: 1 },
    );
    expect(primaryLabel.textContent).toBe('Replay Chapter 2');
    expect(bestRow.classList.contains('sg-hidden')).toBe(false);
    expect(bestScoreEl.textContent).toBe('Best 6,420');
    expect(bestStars.map((el) => el.dataset.filled)).toEqual(['true', 'true', 'false']);

    // Goal Stage panel updates earned stars live when plaza delivery raises levelScore & toggles New Best!
    const baseCamp = createStubSimState().campaign;
    push(
      'playing',
      {
        score: 2000,
        campaign: {
          ...baseCamp,
          active: true,
          inGoalStage: true,
          levelNumber: 1,
          levelName: 'Morning Meadow',
          levelScore: 2000,
          levelMaxScore: 10000,
          levelDelivered: 20,
          goalTimeRemainingSec: 12,
        },
      },
      { goalNewBest: false },
    );
    expect(goalPanel.dataset.stars).toBe('1');
    expect(goalStars.map((el) => el.dataset.filled)).toEqual(['true', 'false', 'false']);
    expect(goalNewBest.classList.contains('sg-hidden')).toBe(true);

    // Plaza delivery bumps levelScore from 2,000 (20%, 1★) -> 7,000 (70%, 3★) and flags New Best!
    push(
      'playing',
      {
        score: 7000,
        campaign: {
          ...baseCamp,
          active: true,
          inGoalStage: true,
          levelNumber: 1,
          levelName: 'Morning Meadow',
          levelScore: 7000,
          levelMaxScore: 10000,
          levelDelivered: 30,
          goalTimeRemainingSec: 12,
        },
      },
      { goalNewBest: true },
    );
    expect(goalPanel.dataset.stars).toBe('3');
    expect(goalStars.map((el) => el.dataset.filled)).toEqual(['true', 'true', 'true']);
    expect(goalNewBest.classList.contains('sg-hidden')).toBe(false);

    expect(doc.createdCount).toBe(createdAtInit);
    ui.dispose();
  });

  it('sets high fetchpriority on cover hero art, lazy/low priority on hidden art, and supports seamless updateMenuShell handoff', () => {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const eventBus = new EventBus<SimEventMap>();
    const onStart = vi.fn();
    const onStartEndless = vi.fn();
    const onContinueSavedRun = vi.fn();
    const ui = new GameUI(mountEl as unknown as HTMLElement, eventBus, {
      onOpenBook: () => {},
      onCloseBook: () => {},
      onStart,
      onStartEndless,
      onResume: () => {},
      onContinueSavedRun,
      onRestart: () => {},
      onSelectSkier: () => {},
      onTogglePause: () => {},
      onToggleBlizzard: () => {},
      onToggleDebugDraw: () => {},
      onToggleTelemetry: () => {},
      onSetTiltEnabled: () => {},
    });

    const coverImg = mountEl.findByClass('sg-cover-art-img')[0]!;
    expect(coverImg.attributes['fetchpriority']).toBe('high');
    expect(coverImg.attributes['loading']).toBeUndefined();

    const lazyImgs = [
      ...mountEl.findByClass('sg-chapter-thumb-img'),
      ...mountEl.findByClass('sg-menu-vista-img'),
      ...mountEl.findByClass('sg-help-art-img'),
      ...mountEl.findByClass('sg-bookmark-stamp-img'),
    ];
    expect(lazyImgs.length).toBe(16);
    for (const img of lazyImgs) {
      expect(img.attributes['loading']).toBe('lazy');
      expect(img.attributes['fetchpriority']).toBe('low');
    }

    // Drive Cover -> Book -> loadingAction='start' via updateMenuShell
    const shellBase = {
      muted: false,
      tiltEnabled: false,
      tiltStatus: 'unsupported' as const,
      hasSavedRun: true,
      selectedChapter: 3,
      selectedSkierId: 'skier_badger',
      highestUnlockedChapter: 3,
      allChaptersUnlocked: true,
      chapterRecords: {},
      chapterRecordsVersion: 0,
    };
    ui.updateMenuShell({ ...shellBase, overlayMode: 'cover', loadingAction: null });
    const overlayEl = mountEl.findByClass('sg-overlay')[0]!;
    expect(overlayEl.dataset.mode).toBe('cover');

    ui.updateMenuShell({ ...shellBase, overlayMode: 'start', loadingAction: null });
    expect(overlayEl.dataset.mode).toBe('start');

    const menuImgs = [
      ...mountEl.findByClass('sg-chapter-thumb-img'),
      ...mountEl.findByClass('sg-menu-vista-img'),
    ];
    expect(menuImgs.length).toBe(13);
    for (const img of menuImgs) {
      expect(img.attributes['loading']).toBeUndefined();
      expect(img.attributes['fetchpriority']).toBeUndefined();
    }
    const helpImgs = mountEl.findByClass('sg-help-art-img');
    expect(helpImgs.length).toBe(2);
    for (const img of helpImgs) {
      expect(img.attributes['loading']).toBe('lazy');
      expect(img.attributes['fetchpriority']).toBe('low');
    }

    // Open Help subpage so we can verify handoff preserves it when overlayMode stays 'start'
    const helpBtn = mountEl.findByClass('sg-help-btn')[0]!;
    helpBtn.click();
    for (const img of helpImgs) {
      expect(img.attributes['loading']).toBeUndefined();
      expect(img.attributes['fetchpriority']).toBeUndefined();
    }
    const helpPage = mountEl.findByClass('sg-help-page')[0]!;
    expect(helpPage.classList.contains('sg-hidden')).toBe(false);

    const actionsRow = mountEl.findByClass('sg-modal-actions')[0]!;
    const primaryBtn = mountEl.findByClass('sg-cta-primary')[0] as unknown as MockElement & {
      disabled?: boolean;
    };
    const primaryLabel = mountEl.findByClass('sg-cta-label')[0]!;
    const resumeBtn = mountEl.findByClass('sg-cta-resume')[0] as unknown as MockElement & {
      disabled?: boolean;
    };
    const endlessBtn = mountEl.findByClass('sg-cta-endless')[0] as unknown as MockElement & {
      disabled?: boolean;
    };

    ui.updateMenuShell({ ...shellBase, overlayMode: 'start', loadingAction: 'start' });
    expect(actionsRow.dataset.loadingAction).toBe('start');
    expect(primaryLabel.textContent).toBe('Preparing slopes…');
    expect(primaryBtn.disabled).toBe(true);
    expect(resumeBtn.disabled).toBe(true);
    expect(endlessBtn.disabled).toBe(true);
    expect(primaryBtn.attributes['aria-busy']).toBe('true');
    expect(resumeBtn.attributes['aria-busy']).toBe('false');
    expect(endlessBtn.attributes['aria-busy']).toBe('false');

    // Clicking CTAs while loading is ignored
    primaryBtn.click();
    resumeBtn.click();
    endlessBtn.click();
    expect(onStart).not.toHaveBeenCalled();
    expect(onContinueSavedRun).not.toHaveBeenCalled();
    expect(onStartEndless).not.toHaveBeenCalled();

    // Seamless handoff to GameUI.update() keeps Help open and restores CTA labels/enabled state
    const stubSim = createStubSimState({ skierId: 'skier_badger' });
    const profiler: ProfilerSnapshot = {
      frameMs: 16,
      simMs: 1,
      renderMs: 2,
      streamMs: 0,
      avgFrameMs: 16,
      avgSimMs: 1,
      avgRenderMs: 2,
      maxFrameMs: 16,
      maxSimMs: 1,
      fps: 60,
      simSteps: 0,
    };
    ui.update(
      {
        simState: stubSim,
        profiler,
        renderStats: createRenderTelemetryStats(),
        leakStatus: createLeakCheckStatus(),
        hasSteered: false,
        debugDrawEnabled: false,
        telemetryVisible: false,
        muted: false,
        tiltEnabled: false,
        tiltStatus: 'unsupported',
        overlayMode: 'start',
        hasSavedRun: true,
        selectedChapter: 3,
        selectedSkierId: 'skier_badger',
        highestUnlockedChapter: 3,
        allChaptersUnlocked: true,
        chapterRecords: {},
        chapterRecordsVersion: 0,
        loadingAction: null,
      },
      0.016,
    );
    expect(helpPage.classList.contains('sg-hidden')).toBe(false);
    expect(actionsRow.dataset.loadingAction).toBeUndefined();
    expect(primaryLabel.textContent).toBe('Play Chapter 3');
    expect(primaryBtn.disabled).toBe(false);
    expect(resumeBtn.disabled).toBe(false);
    expect(endlessBtn.disabled).toBe(false);
    expect(primaryBtn.attributes['aria-busy']).toBe('false');

    ui.dispose();
  });
});
