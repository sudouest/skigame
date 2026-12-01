import { describe, expect, it } from 'vitest';
import { EventBus } from '../../core/eventBus';
import type { ProfilerSnapshot } from '../../core/profiler';
import type { SimEventMap } from '../../sim/contracts';
import { SkiSimulation } from '../../sim/skiSimulation';
import { GameUI } from '../gameUi';
import { createLeakCheckStatus, createRenderTelemetryStats, type GameUICallbacks } from '../types';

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
  textContent = '';
  innerHTML = '';
  type = '';
  private _className = '';
  private readonly listeners = new Map<string, Set<() => void>>();

  constructor(
    readonly tagName: string,
    readonly ownerDocument: MockDocument,
  ) {
    this.classList = new MockClassList(this);
  }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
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

  addEventListener(type: string, fn: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  click(): void {
    for (const fn of this.listeners.get('click') ?? []) {
      fn();
    }
  }

  blur(): void {}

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
  createElement(tag: string): MockElement {
    this.createdCount++;
    return new MockElement(tag, this);
  }
}

describe('GameUI lifecycle, pooled popups, banners, and dispose', () => {
  it('updates HUD without per-frame DOM node creation, fires pooled event popups, and cleans up on dispose()', () => {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ seed: 42, eventBus });

    let startCalls = 0;
    let blizzardCalls = 0;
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
      onToggleBlizzard: () => {
        blizzardCalls++;
      },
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
    expect(mountEl.findByClass('sg-edge-pulse')).toHaveLength(0);
    expect(mountEl.findByClass('sg-edge-left')).toHaveLength(0);
    expect(mountEl.findByClass('sg-edge-right')).toHaveLength(0);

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

    // Verify all 6 storybook skier cards render in exact roster order with portrait medallions
    const skierCards = mountEl.findByClass('sg-skier-card');
    expect(skierCards.map((c) => c.dataset.skierId)).toEqual([
      'skier_fox',
      'skier_badger',
      'skier_jackalope',
      'skier_gnome',
      'skier_nutcracker',
      'skier_clockwork',
    ]);
    const portraits = mountEl.findByClass('sg-skier-portrait');
    expect(portraits).toHaveLength(6);
    for (const portrait of portraits) {
      expect(portrait.innerHTML).toContain('<svg');
    }

    // Click Start + Skier cards + Snow toggle + Tilt steering buttons (modal & HUD)
    mountEl.findByClass('sg-cta-primary')[0]!.click();
    skierCards[1]!.click();
    expect(selectedSkier).toBe('skier_badger');
    skierCards[5]!.click();
    expect(selectedSkier).toBe('skier_clockwork');
    mountEl.findByClass('sg-btn-snow')[0]!.click();
    mountEl.findByClass('sg-btn-steer-tilt')[0]!.click();
    mountEl.findByClass('sg-btn-steer-drag')[0]!.click();
    mountEl.findByClass('sg-btn-tilt')[0]!.click();
    expect(startCalls).toBe(1);
    expect(blizzardCalls).toBe(1);
    expect(tiltCalls).toEqual([true, false, true]);

    // Emit multiple events to saturate & recycle the 5-slot popup pool
    const sampleGifts = ['gift_common', 'gift_uncommon', 'gift_classic', 'gift_rare', 'gift_deluxe'] as const;
    for (let i = 0; i < 8; i++) {
      eventBus.emit('PRESENT_PICKED_UP', {
        presentDefId: sampleGifts[i % sampleGifts.length]!,
        worldX: 0,
        worldY: 0,
        worldZ: -i * 5,
        pickupPoints: 25,
        carriedCount: i + 1,
        maxCapacity: 12,
      });
    }
    eventBus.emit('CREATURE_TELEGRAPH', {
      creatureDefId: 'bear_patrol',
      soundId: 'bear_roar',
      worldX: -4,
      worldY: 0,
      worldZ: -25,
      distanceToPlayerM: 24,
      showEdgeIndicator: true,
      edgeSide: 'left',
    });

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

    // Zero additional DOM elements created during updates or event bursts!
    expect(doc.createdCount).toBe(createdAtInit);
    expect(mountEl.findByClass('sg-fork-banner')).toHaveLength(0);
    expect(mountEl.findByClass('sg-hint-pill')[0]!.classList.contains('sg-hidden')).toBe(false);
    expect(mountEl.findByClass('sg-hint-pill')[0]!.textContent).toContain('Tilt Device');
    expect(mountEl.findByClass('sg-steer-status')[0]!.textContent).toContain('Tilt device');
    expect(mountEl.findByClass('sg-steer-status')[0]!.dataset.tone).toBe('ok');
    expect(mountEl.findByClass('sg-btn-steer-recenter')).toHaveLength(0);
    expect(mountEl.findByClass('sg-btn-hud-recenter')).toHaveLength(0);
    expect(mountEl.findByClass('sg-btn-tilt')[0]!.attributes['aria-pressed']).toBe('true');
    expect(mountEl.findByClass('sg-telemetry')[0]!.classList.contains('sg-hidden')).toBe(false);
    expect(mountEl.findByClass('sg-overlay')[0]!.classList.contains('sg-hidden')).toBe(true);

    // Warning ribbon triggers if HUD Tilt fails while playing, and unsupported hides HUD Tilt button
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
    mountEl.findByClass('sg-btn-tilt')[0]!.click();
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
    expect(mountEl.findByClass('sg-broadcast-ribbon')[0]!.dataset.tone).toBe('warning');
    expect(mountEl.findByClass('sg-steer-status')[0]!.dataset.tone).toBe('warn');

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
        overlayMode: 'start',
      },
      0.016,
    );
    expect(mountEl.findByClass('sg-btn-tilt')[0]!.classList.contains('sg-hidden')).toBe(true);
    expect(mountEl.findByClass('sg-btn-steer-tilt')[0]!.dataset.disabled).toBe('true');
    expect(mountEl.findByClass('sg-btn-steer-tilt')[0]!.attributes['aria-disabled']).toBe('true');
    expect(doc.createdCount).toBe(createdAtInit);

    // Dispose unsubscribes every EventBus listener and unmounts cleanly
    ui.dispose();
    sim.dispose();
    expect(eventBus.listenerCount()).toBe(0);
    expect(mountEl.children.length).toBe(0);
  });

  function createHarness() {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ seed: 99, eventBus });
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
    const stepUi = (dtSec: number): void => {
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
        dtSec,
      );
    };
    const dispose = (): void => {
      ui.dispose();
      sim.dispose();
    };
    return { doc, mountEl, eventBus, ui, createdAtInit, stepUi, dispose };
  }

  it('coalesces rapid PRESENT_PICKED_UP events into a single pickup chip with zero DOM allocation', () => {
    const { doc, mountEl, eventBus, createdAtInit, stepUi, dispose } = createHarness();
    const chip = mountEl.findByClass('sg-pickup-chip')[0]!;
    const pointsEl = mountEl.findByClass('sg-pickup-points')[0]!;
    const starEl = mountEl.findByClass('sg-pickup-star')[0]!;
    const countEl = mountEl.findByClass('sg-pickup-count')[0]!;

    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_common',
      worldX: 0,
      worldY: 0,
      worldZ: -10,
      pickupPoints: 10,
      carriedCount: 1,
      maxCapacity: 12,
    });
    expect(chip.classList.contains('sg-hidden')).toBe(false);
    expect(chip.dataset.tone).toBe('gift');
    expect(pointsEl.textContent).toBe('+10');
    expect(starEl.classList.contains('sg-hidden')).toBe(true);
    expect(countEl.classList.contains('sg-hidden')).toBe(true);

    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_rare',
      worldX: 0,
      worldY: 0,
      worldZ: -15,
      pickupPoints: 100,
      carriedCount: 2,
      maxCapacity: 12,
    });
    expect(chip.dataset.tone).toBe('rare');
    expect(pointsEl.textContent).toBe('+110');
    expect(starEl.classList.contains('sg-hidden')).toBe(false);
    expect(countEl.classList.contains('sg-hidden')).toBe(false);
    expect(countEl.textContent).toBe('×2');

    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_deluxe',
      worldX: 0,
      worldY: 0,
      worldZ: -20,
      pickupPoints: 250,
      carriedCount: 3,
      maxCapacity: 12,
    });
    expect(chip.dataset.tone).toBe('gold');
    expect(pointsEl.textContent).toBe('+360');
    expect(starEl.classList.contains('sg-hidden')).toBe(false);
    expect(countEl.classList.contains('sg-hidden')).toBe(false);
    expect(countEl.textContent).toBe('×3');
    expect(doc.createdCount).toBe(createdAtInit);

    stepUi(1.5);
    expect(chip.classList.contains('sg-hidden')).toBe(true);

    // Higher tier does not downgrade when a lower-tier gift follows inside the same burst window
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_rare',
      worldX: 0,
      worldY: 0,
      worldZ: -25,
      pickupPoints: 100,
      carriedCount: 4,
      maxCapacity: 12,
    });
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_common',
      worldX: 0,
      worldY: 0,
      worldZ: -30,
      pickupPoints: 10,
      carriedCount: 5,
      maxCapacity: 12,
    });
    expect(chip.dataset.tone).toBe('rare');
    expect(pointsEl.textContent).toBe('+110');
    expect(starEl.classList.contains('sg-hidden')).toBe(false);
    expect(countEl.textContent).toBe('×2');
    expect(doc.createdCount).toBe(createdAtInit);

    dispose();
  });

  it('shows PRESENT_DELIVERED in the single-slot broadcast ribbon with time bonus and replaces prior ribbon cleanly', () => {
    const { mountEl, eventBus, stepUi, dispose } = createHarness();
    const ribbon = mountEl.findByClass('sg-broadcast-ribbon')[0]!;
    const primary = mountEl.findByClass('sg-ribbon-primary')[0]!;
    const detail = mountEl.findByClass('sg-ribbon-detail')[0]!;
    const timeTag = mountEl.findByClass('sg-ribbon-time')[0]!;
    const combo = mountEl.findByClass('sg-ribbon-combo')[0]!;

    eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'child_solo',
      countDelivered: 2,
      pointsAwarded: 400,
      comboMultiplier: 1,
      totalScore: 400,
      timeBonusSec: 3.2,
      worldX: 0,
      worldY: 0,
      worldZ: -50,
    });
    expect(ribbon.classList.contains('sg-hidden')).toBe(false);
    expect(ribbon.dataset.tone).toBe('delivery');
    expect(primary.textContent).toBe('+400');
    expect(detail.textContent).toBe('2 DELIVERED');
    expect(timeTag.classList.contains('sg-hidden')).toBe(false);
    expect(timeTag.textContent).toBe('+3.2s');
    expect(combo.classList.contains('sg-hidden')).toBe(true);

    eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'village_plaza',
      countDelivered: 4,
      pointsAwarded: 1400,
      comboMultiplier: 3,
      totalScore: 1800,
      worldX: 0,
      worldY: 0,
      worldZ: -90,
    });
    expect(mountEl.findByClass('sg-broadcast-ribbon').length).toBe(1);
    expect(primary.textContent).toBe('+1,400');
    expect(detail.textContent).toBe('4 DELIVERED');
    expect(timeTag.classList.contains('sg-hidden')).toBe(true);
    expect(combo.classList.contains('sg-hidden')).toBe(false);
    expect(combo.textContent).toBe('×3');

    stepUi(2.2);
    expect(ribbon.classList.contains('sg-hidden')).toBe(true);
    dispose();
  });

  it('keeps bear beacons removed, auto-fades points HUD unless score changes, and drives Sunset Clock urgency cues', () => {
    const doc = new MockDocument();
    const mountEl = new MockElement('div', doc);
    const eventBus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ seed: 77, gameMode: 'sunset', eventBus });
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

    const pointsHud = mountEl.findByClass('sg-points-hud')[0]!;
    const clockWrap = mountEl.findByClass('sg-clock-wrap')[0]!;
    const clockPill = mountEl.findByClass('sg-clock-pill')[0]!;
    const clockTime = mountEl.findByClass('sg-clock-time')[0]!;
    const clockBonus = mountEl.findByClass('sg-clock-bonus')[0]!;
    const countdown = mountEl.findByClass('sg-clock-countdown')[0]!;
    const vignette = mountEl.findByClass('sg-sunset-vignette')[0]!;

    // 1. Points start hidden/faded out; CREATURE_TELEGRAPH emits zero peripheral beacons
    expect(pointsHud.classList.contains('sg-points-faded')).toBe(true);
    expect(pointsHud.classList.contains('sg-points-visible')).toBe(false);
    eventBus.emit('CREATURE_TELEGRAPH', {
      creatureDefId: 'bear_patrol',
      soundId: 'bear_roar',
      worldX: -6,
      worldY: 0,
      worldZ: -30,
      distanceToPlayerM: 22,
      showEdgeIndicator: true,
      edgeSide: 'left',
    });
    expect(mountEl.findByClass('sg-edge-pulse')).toHaveLength(0);

    // 2. Pickup loads backpack without revealing score HUD; delivery updates score & reveals points HUD for 2.4s
    eventBus.emit('PRESENT_PICKED_UP', {
      presentDefId: 'gift_rare',
      worldX: 0,
      worldY: 0,
      worldZ: -20,
      pickupPoints: 0,
      carriedCount: 1,
      maxCapacity: 12,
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
        tiltStatus: 'inactive',
        overlayMode: 'playing',
      },
      0.1,
    );
    expect(pointsHud.classList.contains('sg-points-faded')).toBe(true);
    expect(pointsHud.classList.contains('sg-points-visible')).toBe(false);
    expect(clockWrap.classList.contains('sg-hidden')).toBe(false);
    expect(clockTime.textContent).toBe('1:15');
    expect(clockPill.dataset.urgency).toBe('normal');

    (sim.getState() as unknown as { score: number }).score = 240;
    eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'child_solo',
      countDelivered: 1,
      pointsAwarded: 240,
      comboMultiplier: 1.5,
      totalScore: 240,
      timeBonusSec: 4.5,
      worldX: 0,
      worldY: 0,
      worldZ: -35,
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
        tiltStatus: 'inactive',
        overlayMode: 'playing',
      },
      0.016,
    );
    expect(pointsHud.classList.contains('sg-points-visible')).toBe(true);

    for (let i = 0; i < 6; i++) {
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
        0.5,
      );
    }
    expect(pointsHud.classList.contains('sg-points-faded')).toBe(true);
    expect(pointsHud.classList.contains('sg-points-visible')).toBe(false);

    // 3. Low-time warning & critical clock reminders + delivery bonus tag
    const internal = sim.getState() as unknown as {
      timeRemainingSec: number;
      skierState: 'skiing' | 'wipeout' | 'recovering' | 'airlift';
      airlift: {
        active: boolean;
        phase: 'approach' | 'hoist' | 'transit' | 'dropoff' | 'depart' | 'none';
        progress: number;
      };
    };
    internal.timeRemainingSec = 14.0;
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
    expect(clockPill.dataset.urgency).toBe('warn');
    expect(vignette.dataset.urgency).toBe('warn');

    internal.timeRemainingSec = 4.2;
    internal.skierState = 'airlift';
    internal.airlift.active = true;
    internal.airlift.phase = 'transit';
    internal.airlift.progress = 0.55;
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
    expect(clockTime.textContent).toBe('4.2s');
    expect(clockPill.dataset.urgency).toBe('critical');
    expect(vignette.dataset.urgency).toBe('critical');
    expect(countdown.classList.contains('sg-hidden')).toBe(false);
    expect(countdown.textContent).toBe('5s!');
    expect(mountEl.findByClass('sg-wipeout-title')[0]!.textContent).toContain('Helicopter Rescue');

    eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'village_plaza',
      countDelivered: 2,
      pointsAwarded: 500,
      comboMultiplier: 2,
      totalScore: 600,
      timeBonusSec: 5.5,
      worldX: 0,
      worldY: 0,
      worldZ: -80,
    });
    expect(clockBonus.classList.contains('sg-hidden')).toBe(false);
    expect(clockBonus.textContent).toBe('+5.5s');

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
        overlayMode: 'gameover',
      },
      0.016,
    );
    expect(mountEl.findByClass('sg-modal-kicker')[0]!.textContent).toBe('Sundown');
    expect(mountEl.findByClass('sg-cta-primary')[0]!.textContent).toBe('Ski Again');

    ui.dispose();
    sim.dispose();
  });

  it('announces FORK_ENTERED inline on stage pill, shows stumble chip without screen flash, and resets cleanly', () => {
    const { mountEl, eventBus, ui, stepUi, dispose } = createHarness();
    const stagePill = mountEl.findByClass('sg-stage-pill')[0]!;
    const chip = mountEl.findByClass('sg-pickup-chip')[0]!;
    const ribbon = mountEl.findByClass('sg-broadcast-ribbon')[0]!;
    expect(mountEl.findByClass('sg-stumble-flash')).toHaveLength(0);

    eventBus.emit('FORK_ENTERED', {
      chosenSide: 'right',
      newSegmentId: 2,
      newStageId: 'icy-black',
      previousStageId: 'sunny-blue',
    });
    expect(stagePill.classList.contains('sg-stage-announce')).toBe(true);
    stepUi(2.4);
    expect(stagePill.classList.contains('sg-stage-announce')).toBe(false);

    eventBus.emit('PLAYER_WIPEOUT', {
      hazardId: 'boulder_small',
      effect: 'stumble',
      presentsDropped: 1,
      worldX: 0,
      worldY: 0,
      worldZ: -40,
      recoverySec: 0,
    });
    expect(chip.classList.contains('sg-hidden')).toBe(false);
    expect(chip.dataset.tone).toBe('stumble');
    expect(chip.findByClass('sg-pickup-points')[0]!.textContent).toBe('STUMBLE · -1');
    expect(mountEl.findByClass('sg-stumble-flash')).toHaveLength(0);

    stepUi(0.35);

    eventBus.emit('FORK_ENTERED', {
      chosenSide: 'left',
      newSegmentId: 3,
      newStageId: 'sunny-blue',
      previousStageId: 'icy-black',
    });
    eventBus.emit('PRESENT_DELIVERED', {
      deliveryZoneId: 'child_solo',
      countDelivered: 1,
      pointsAwarded: 100,
      comboMultiplier: 1,
      totalScore: 100,
      worldX: 0,
      worldY: 0,
      worldZ: -60,
    });

    ui.resetRunState();
    expect(stagePill.classList.contains('sg-stage-announce')).toBe(false);
    expect(chip.classList.contains('sg-hidden')).toBe(true);
    expect(ribbon.classList.contains('sg-hidden')).toBe(true);
    dispose();
  });
});
