import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../core/eventBus';
import {
  QaInspectCamera,
  type InspectKeyboardTarget,
  type InspectPointerTarget,
} from '../../qaInspectCamera';
import { DebugOverlay3D } from '../../render/three/debugOverlay';
import { GraphicsTracker } from '../../render/three/graphicsTracker';
import { GraphicsUtils } from '../../render/three/graphicsUtils';
import { ThreeRenderer } from '../../render/three/renderer';
import {
  DECK_SURFACE_PACKED,
  SNOW_BRIDGE_APRON_LENGTH_M,
  SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
  type SimEventMap,
} from '../../sim/contracts';
import { SkiSimulation } from '../../sim/skiSimulation';
import { createStubEntityPools, createStubSimState } from '../../test/simTestFixtures';
import {
  getQaFeaturePreset,
  parseQaBootParams,
  QA_FEATURE_PRESETS,
  QA_PACING_OPTIONS,
  resolveQaFeaturePreset,
} from '../qaPresets';

class MockCaptureTarget implements InspectPointerTarget, InspectKeyboardTarget {
  private readonly listeners = new Map<
    string,
    Array<{ fn: (ev: unknown) => void; capture: boolean }>
  >();

  addEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void {
    const capture =
      typeof options === 'boolean'
        ? options
        : Boolean((options as { capture?: boolean } | undefined)?.capture);
    const list = this.listeners.get(type) ?? [];
    list.push({ fn: listener, capture });
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void {
    const capture =
      typeof options === 'boolean'
        ? options
        : Boolean((options as { capture?: boolean } | undefined)?.capture);
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((e) => e.fn === listener && e.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatch(type: string, ev: Record<string, unknown>): void {
    const list = this.listeners.get(type) ?? [];
    for (const entry of list) {
      entry.fn(ev);
    }
  }

  totalListenerCount(): number {
    let total = 0;
    for (const list of this.listeners.values()) {
      total += list.length;
    }
    return total;
  }
}

interface RecordedCameraPose {
  posX: number;
  posY: number;
  posZ: number;
  lookAtX: number;
  lookAtY: number;
  lookAtZ: number;
  fovDeg: number | undefined;
}

function makeMockRenderer() {
  let active: RecordedCameraPose | null = null;
  const setCameraOverride = vi.fn(
    (
      posX: number,
      posY: number,
      posZ: number,
      lookAtX: number,
      lookAtY: number,
      lookAtZ: number,
      fovDeg?: number,
    ) => {
      active = { posX, posY, posZ, lookAtX, lookAtY, lookAtZ, fovDeg };
    },
  );
  const clearCameraOverride = vi.fn(() => {
    active = null;
  });
  return {
    setCameraOverride,
    clearCameraOverride,
    getActive: () => active,
  };
}

function createBridgeSim(seed = 3072): SkiSimulation {
  const sim = new SkiSimulation({
    seed,
    gameMode: 'endless',
    startStageId: 'sunny-blue',
    forkMode: 'lock',
    progressiveDifficulty: false,
  });
  const preset = getQaFeaturePreset('crevasseBridge');
  sim.reset(seed, 'skier_fox', {
    gameMode: 'endless',
    startStageId: 'sunny-blue',
    forkMode: 'lock',
    progressiveDifficulty: false,
    startStationary: true,
    terrainExperiment: preset.experiment,
  });
  expect(sim.seekFeatureForQA('terrain-feature', undefined, { stationary: true })).toBe(true);
  return sim;
}

describe('qaPresets & URL boot params', () => {
  it('exposes exactly two Crevasse presets (Bridge and Jump) with no Snow Bridge or Center entries', () => {
    const crevassePresets = QA_FEATURE_PRESETS.filter((p) => p.label.includes('Crevasse'));
    expect(crevassePresets.map((p) => [p.id, p.label])).toEqual([
      ['crevasseBridge', 'Crevasse (Bridge)'],
      ['crevasseJump', 'Crevasse (Jump)'],
    ]);
    expect(QA_FEATURE_PRESETS.some((p) => p.label.includes('Snow Bridge'))).toBe(false);
    expect(QA_FEATURE_PRESETS.some((p) => p.label.includes('Center'))).toBe(false);
  });

  it('resolves feature preset aliases case-insensitively', () => {
    expect(resolveQaFeaturePreset('crevasse')).toBe('crevasseBridge');
    expect(resolveQaFeaturePreset('crevasse-bridge')).toBe('crevasseBridge');
    expect(resolveQaFeaturePreset('bridge')).toBe('crevasseBridge');
    expect(resolveQaFeaturePreset('SNOW-BRIDGE')).toBe('crevasseBridge');
    expect(resolveQaFeaturePreset('snowBridge')).toBe('crevasseBridge');
    expect(resolveQaFeaturePreset('crevasse-jump')).toBe('crevasseJump');
    expect(resolveQaFeaturePreset('jump')).toBe('crevasseJump');
    expect(resolveQaFeaturePreset('bridge-jump')).toBe('crevasseJump');
    expect(resolveQaFeaturePreset('bridge-center')).toBeNull();
    expect(resolveQaFeaturePreset('half-pipe')).toBe('halfpipe');
    expect(resolveQaFeaturePreset('berm')).toBe('bankedBerm');
    expect(resolveQaFeaturePreset('shelf')).toBeNull();
    expect(resolveQaFeaturePreset('split-shelf')).toBeNull();
    expect(QA_FEATURE_PRESETS.some((p) => (p.id as string) === 'splitShelf')).toBe(false);
    expect(resolveQaFeaturePreset('cliffs')).toBe('terracedCliffs');
    expect(resolveQaFeaturePreset('spur-pipe')).toBe('sideSpurPipe');
    expect(resolveQaFeaturePreset('spur-gully')).toBe('sideSpurGully');
    expect(resolveQaFeaturePreset('none')).toBe('none');
    expect(resolveQaFeaturePreset('unknown')).toBeNull();
    expect(resolveQaFeaturePreset('')).toBeNull();
  });

  it('parses valid URL boot params including inspect flag, clamps tod, rejects invalid stages/seeds, and flags hasAny', () => {
    expect(parseQaBootParams('').hasAny).toBe(false);
    expect(parseQaBootParams('').inspect).toBe(false);
    expect(parseQaBootParams('?foo=bar').hasAny).toBe(false);

    const parsed = parseQaBootParams(
      '?feature=bridge&stage=granite-gorge&inspect=1&tod=0.58&blizzard=1&debug=true&seed=3072&qa=open',
    );
    expect(parsed).toEqual({
      feature: 'crevasseBridge',
      stage: 'granite-gorge',
      inspect: true,
      tod: 0.58,
      blizzard: true,
      debug: true,
      seed: 3072,
      qaOpen: true,
      pacing: null,
      hasAny: true,
    });

    const pacingOnly = parseQaBootParams('?pacing=chapter-arc');
    expect(pacingOnly.pacing).toBe('chapter-arc');
    expect(pacingOnly.hasAny).toBe(true);
    expect(parseQaBootParams('?pacing=ALL').pacing).toBe('all');
    expect(parseQaBootParams('?pacing=baseline').pacing).toBe('baseline');
    expect(parseQaBootParams('?pacing=invalid-mode').pacing).toBeNull();
    expect(parseQaBootParams('?pacing=invalid-mode').hasAny).toBe(false);
    expect(QA_PACING_OPTIONS.find((o) => o.mode === 'all')?.label).toBe('All Pacing (Default)');
    expect(QA_PACING_OPTIONS.find((o) => o.mode === 'baseline')?.label).toBe('Baseline (Legacy)');

    const clamped = parseQaBootParams('?tod=2.5&blizzard=0&debug=false&stage=goal-basin&seed=1.5');
    expect(clamped.tod).toBe(1);
    expect(clamped.inspect).toBe(false);
    expect(clamped.blizzard).toBe(false);
    expect(clamped.debug).toBe(false);
    expect(clamped.stage).toBeNull();
    expect(clamped.seed).toBeNull();
    expect(clamped.hasAny).toBe(true);

    const negTod = parseQaBootParams('?tod=-0.4&cam=inspect');
    expect(negTod.tod).toBe(0);
    expect(negTod.inspect).toBe(true);
    expect(parseQaBootParams('?inspect=true').inspect).toBe(true);
    expect(parseQaBootParams('?inspect=0&cam=inspect').inspect).toBe(false);
  });
});

describe('QaInspectCamera', () => {
  it('enters seamlessly at live gameplay camera without FOV override, resets view, and clears on exit', () => {
    const sim = createBridgeSim();
    const cam = new QaInspectCamera();
    const renderer = makeMockRenderer();
    const st = sim.getState();

    expect(cam.isActive).toBe(false);
    cam.enter(st, renderer);
    expect(cam.isActive).toBe(true);
    expect(renderer.setCameraOverride).toHaveBeenCalledTimes(1);

    const entered = { ...renderer.getActive()! };
    expect(entered.posX).toBeCloseTo(st.currCamera.posX, 4);
    expect(entered.posY).toBeCloseTo(st.currCamera.posY, 4);
    expect(entered.posZ).toBeCloseTo(st.currCamera.posZ, 4);
    expect(entered.lookAtX).toBeCloseTo(st.currCamera.lookAtX, 4);
    expect(entered.lookAtY).toBeCloseTo(st.currCamera.lookAtY, 4);
    expect(entered.lookAtZ).toBeCloseTo(st.currCamera.lookAtZ, 4);
    expect(entered.fovDeg).toBeUndefined();

    // Move camera via orbit and fly, then resetView restores exact live camera pose
    const target = new MockCaptureTarget();
    const kb = new MockCaptureTarget();
    cam.attach(target, kb);
    target.dispatch('pointerdown', { pointerId: 1, button: 0, clientX: 200, clientY: 200 });
    target.dispatch('pointermove', { pointerId: 1, button: 0, clientX: 320, clientY: 140 });
    target.dispatch('pointerup', { pointerId: 1, button: 0, clientX: 320, clientY: 140 });
    kb.dispatch('keydown', { code: 'KeyW', key: 'w' });
    cam.sync(st, renderer, 0.05);
    kb.dispatch('keyup', { code: 'KeyW', key: 'w' });

    const moved = renderer.getActive()!;
    expect(Math.hypot(moved.posX - entered.posX, moved.posZ - entered.posZ)).toBeGreaterThan(0.5);

    cam.resetView(st, renderer);
    const resetPose = renderer.getActive()!;
    expect(resetPose.posX).toBeCloseTo(entered.posX, 4);
    expect(resetPose.posY).toBeCloseTo(entered.posY, 4);
    expect(resetPose.posZ).toBeCloseTo(entered.posZ, 4);
    expect(resetPose.lookAtX).toBeCloseTo(entered.lookAtX, 4);
    expect(resetPose.lookAtY).toBeCloseTo(entered.lookAtY, 4);
    expect(resetPose.lookAtZ).toBeCloseTo(entered.lookAtZ, 4);

    cam.exit(renderer);
    expect(cam.isActive).toBe(false);
    expect(renderer.clearCameraOverride).toHaveBeenCalledTimes(1);
    expect(renderer.getActive()).toBeNull();

    cam.detach();
    sim.dispose();
  });

  it('handles orbit, pan, wheel zoom [1.5, 160], simultaneous 2-finger pinch+pan, and UI pass-through', () => {
    const sim = createBridgeSim();
    const cam = new QaInspectCamera();
    const renderer = makeMockRenderer();
    const target = new MockCaptureTarget();
    const kb = new MockCaptureTarget();
    cam.attach(target, kb);
    const st = sim.getState();

    // While inactive, pointer events pass straight through untouched
    const inactiveStop = vi.fn();
    target.dispatch('pointerdown', {
      pointerId: 1,
      button: 0,
      clientX: 100,
      clientY: 100,
      stopPropagation: inactiveStop,
    });
    expect(inactiveStop).not.toHaveBeenCalled();

    cam.enter(st, renderer);
    const initial = { ...renderer.getActive()! };

    // Events targeting data-input-ignore="true" UI elements must NOT be swallowed
    const uiStop = vi.fn();
    target.dispatch('pointerdown', {
      pointerId: 9,
      button: 0,
      clientX: 50,
      clientY: 50,
      target: { dataset: { inputIgnore: 'true' } },
      stopPropagation: uiStop,
    });
    expect(uiStop).not.toHaveBeenCalled();

    // Left-drag orbits around target without shifting lookAt
    const orbitStop = vi.fn();
    target.dispatch('pointerdown', { pointerId: 1, button: 0, clientX: 200, clientY: 200, stopPropagation: orbitStop });
    target.dispatch('pointermove', { pointerId: 1, button: 0, clientX: 280, clientY: 160, stopPropagation: orbitStop });
    target.dispatch('pointerup', { pointerId: 1, button: 0, clientX: 280, clientY: 160, stopPropagation: orbitStop });
    expect(orbitStop).toHaveBeenCalledTimes(3);
    cam.sync(st, renderer);
    const orbited = { ...renderer.getActive()! };
    expect(orbited.lookAtX).toBeCloseTo(initial.lookAtX, 5);
    expect(orbited.lookAtY).toBeCloseTo(initial.lookAtY, 5);
    expect(orbited.lookAtZ).toBeCloseTo(initial.lookAtZ, 5);
    expect(Math.hypot(orbited.posX - initial.posX, orbited.posZ - initial.posZ)).toBeGreaterThan(1.0);

    // Right-drag pans target
    target.dispatch('pointerdown', { pointerId: 2, button: 2, clientX: 200, clientY: 200 });
    target.dispatch('pointermove', { pointerId: 2, button: 2, clientX: 260, clientY: 240 });
    target.dispatch('pointerup', { pointerId: 2, button: 2, clientX: 260, clientY: 240 });
    cam.sync(st, renderer);
    const panned = { ...renderer.getActive()! };
    expect(
      Math.hypot(panned.lookAtX - orbited.lookAtX, panned.lookAtY - orbited.lookAtY, panned.lookAtZ - orbited.lookAtZ),
    ).toBeGreaterThan(0.1);

    // Middle-drag pans target
    target.dispatch('pointerdown', { pointerId: 4, button: 1, clientX: 150, clientY: 150 });
    target.dispatch('pointermove', { pointerId: 4, button: 1, clientX: 200, clientY: 180 });
    target.dispatch('pointerup', { pointerId: 4, button: 1, clientX: 200, clientY: 180 });
    cam.sync(st, renderer);
    const middlePanned = { ...renderer.getActive()! };
    expect(
      Math.hypot(
        middlePanned.lookAtX - panned.lookAtX,
        middlePanned.lookAtY - panned.lookAtY,
        middlePanned.lookAtZ - panned.lookAtZ,
      ),
    ).toBeGreaterThan(0.1);

    // Shift+left-drag also pans target
    target.dispatch('pointerdown', { pointerId: 3, button: 0, shiftKey: true, clientX: 100, clientY: 100 });
    target.dispatch('pointermove', { pointerId: 3, button: 0, shiftKey: true, clientX: 150, clientY: 130 });
    target.dispatch('pointerup', { pointerId: 3, button: 0, shiftKey: true, clientX: 150, clientY: 130 });
    cam.sync(st, renderer);
    const shiftPanned = { ...renderer.getActive()! };
    expect(
      Math.hypot(
        shiftPanned.lookAtX - middlePanned.lookAtX,
        shiftPanned.lookAtY - middlePanned.lookAtY,
        shiftPanned.lookAtZ - middlePanned.lookAtZ,
      ),
    ).toBeGreaterThan(0.1);

    // Wheel zoom clamps cleanly within [1.5, 160] m
    const wheelPrevent = vi.fn();
    target.dispatch('wheel', { deltaY: -20000, preventDefault: wheelPrevent });
    expect(wheelPrevent).toHaveBeenCalled();
    cam.sync(st, renderer);
    const zoomedIn = renderer.getActive()!;
    expect(
      Math.hypot(
        zoomedIn.posX - zoomedIn.lookAtX,
        zoomedIn.posY - zoomedIn.lookAtY,
        zoomedIn.posZ - zoomedIn.lookAtZ,
      ),
    ).toBeCloseTo(1.5, 2);

    target.dispatch('wheel', { deltaY: 20000, preventDefault: wheelPrevent });
    cam.sync(st, renderer);
    const zoomedOut = renderer.getActive()!;
    expect(
      Math.hypot(
        zoomedOut.posX - zoomedOut.lookAtX,
        zoomedOut.posY - zoomedOut.lookAtY,
        zoomedOut.posZ - zoomedOut.lookAtZ,
      ),
    ).toBeCloseTo(160.0, 2);

    // 2-finger pinch zoom + simultaneous pan
    cam.resetView(st, renderer);
    const beforePinch = { ...renderer.getActive()! };
    const distBefore = Math.hypot(
      beforePinch.posX - beforePinch.lookAtX,
      beforePinch.posY - beforePinch.lookAtY,
      beforePinch.posZ - beforePinch.lookAtZ,
    );
    target.dispatch('pointerdown', { pointerId: 10, button: 0, clientX: 100, clientY: 100 });
    target.dispatch('pointerdown', { pointerId: 11, button: 0, clientX: 200, clientY: 100 });
    // Move both fingers right (+40) and spread apart (width 100 -> 200)
    target.dispatch('pointermove', { pointerId: 10, button: 0, clientX: 90, clientY: 100 });
    target.dispatch('pointermove', { pointerId: 11, button: 0, clientX: 290, clientY: 100 });
    target.dispatch('pointerup', { pointerId: 10, button: 0, clientX: 90, clientY: 100 });
    target.dispatch('pointerup', { pointerId: 11, button: 0, clientX: 290, clientY: 100 });
    cam.sync(st, renderer);
    const afterPinch = renderer.getActive()!;
    const distAfter = Math.hypot(
      afterPinch.posX - afterPinch.lookAtX,
      afterPinch.posY - afterPinch.lookAtY,
      afterPinch.posZ - afterPinch.lookAtZ,
    );
    expect(distAfter).toBeCloseTo(distBefore * 0.5, 1);
    expect(
      Math.hypot(
        afterPinch.lookAtX - beforePinch.lookAtX,
        afterPinch.lookAtY - beforePinch.lookAtY,
        afterPinch.lookAtZ - beforePinch.lookAtZ,
      ),
    ).toBeGreaterThan(0.05);

    cam.detach();
    expect(target.totalListenerCount()).toBe(0);
    expect(kb.totalListenerCount()).toBe(0);
    sim.dispose();
  });

  it('supports WASD/Arrows/Q/E/Shift keyboard free-fly, blocks propagation, respects editable targets, and clears inputs', () => {
    const cam = new QaInspectCamera();
    const renderer = makeMockRenderer();
    const target = new MockCaptureTarget();
    const kb = new MockCaptureTarget();
    cam.attach(target, kb);

    const st = createStubSimState({
      worldGeneration: 1,
      rebase: { rebaseCount: 0, offsetX: 0, offsetY: 0, offsetZ: 0 },
      currCamera: { posX: 0, posY: 8, posZ: 12, lookAtX: 0, lookAtY: 2, lookAtZ: 0 },
    });

    // While inactive, key events pass through untouched
    const inactiveStop = vi.fn();
    kb.dispatch('keydown', { code: 'KeyW', key: 'w', stopPropagation: inactiveStop });
    expect(inactiveStop).not.toHaveBeenCalled();

    cam.enter(st, renderer);
    const start = { ...renderer.getActive()! };

    // Editable targets and modifier combos pass through
    const editStop = vi.fn();
    kb.dispatch('keydown', { code: 'KeyW', key: 'w', target: { tagName: 'INPUT' }, stopPropagation: editStop });
    kb.dispatch('keydown', { code: 'KeyD', key: 'd', ctrlKey: true, stopPropagation: editStop });
    expect(editStop).not.toHaveBeenCalled();

    // Forward fly (KeyW) moves both camera and lookAt together and stops propagation
    const moveStop = vi.fn();
    const movePrevent = vi.fn();
    kb.dispatch('keydown', { code: 'KeyW', key: 'w', stopPropagation: moveStop, preventDefault: movePrevent });
    expect(moveStop).toHaveBeenCalledTimes(1);
    expect(movePrevent).toHaveBeenCalledTimes(1);
    cam.sync(st, renderer, 0.1);
    const afterFwd = { ...renderer.getActive()! };
    expect(afterFwd.lookAtZ).toBeLessThan(start.lookAtZ - 0.5);
    expect(afterFwd.posZ).toBeLessThan(start.posZ - 0.5);

    // Fast boost (ShiftLeft) increases speed noticeably
    kb.dispatch('keydown', { code: 'ShiftLeft', key: 'Shift' });
    cam.sync(st, renderer, 0.1);
    const afterFast = { ...renderer.getActive()! };
    const normDelta = Math.hypot(
      afterFwd.lookAtX - start.lookAtX,
      afterFwd.lookAtY - start.lookAtY,
      afterFwd.lookAtZ - start.lookAtZ,
    );
    const fastDelta = Math.hypot(
      afterFast.lookAtX - afterFwd.lookAtX,
      afterFast.lookAtY - afterFwd.lookAtY,
      afterFast.lookAtZ - afterFwd.lookAtZ,
    );
    expect(fastDelta).toBeGreaterThan(normDelta * 2.0);
    kb.dispatch('keyup', { code: 'ShiftLeft', key: 'Shift' });
    kb.dispatch('keyup', { code: 'KeyW', key: 'w' });

    // Up/Down (KeyE / KeyQ) and Strafe (ArrowRight / KeyA)
    kb.dispatch('keydown', { code: 'KeyE', key: 'e' });
    cam.sync(st, renderer, 0.05);
    const afterUp = { ...renderer.getActive()! };
    expect(afterUp.lookAtY).toBeGreaterThan(afterFast.lookAtY + 0.3);
    kb.dispatch('keyup', { code: 'KeyE', key: 'e' });

    kb.dispatch('keydown', { code: 'KeyQ', key: 'q' });
    cam.sync(st, renderer, 0.05);
    const afterDown = { ...renderer.getActive()! };
    expect(afterDown.lookAtY).toBeLessThan(afterUp.lookAtY - 0.3);
    kb.dispatch('keyup', { code: 'KeyQ', key: 'q' });

    kb.dispatch('keydown', { code: 'ArrowRight', key: 'ArrowRight' });
    cam.sync(st, renderer, 0.05);
    const afterRight = { ...renderer.getActive()! };
    expect(afterRight.lookAtX).toBeGreaterThan(afterDown.lookAtX + 0.3);

    // clearInputs() halts motion immediately
    cam.clearInputs();
    cam.sync(st, renderer, 0.1);
    const afterClear = renderer.getActive()!;
    expect(afterClear.lookAtX).toBeCloseTo(afterRight.lookAtX, 5);
    expect(afterClear.lookAtY).toBeCloseTo(afterRight.lookAtY, 5);
    expect(afterClear.lookAtZ).toBeCloseTo(afterRight.lookAtZ, 5);

    cam.detach();
    expect(target.totalListenerCount()).toBe(0);
    expect(kb.totalListenerCount()).toBe(0);
  });

  it('shifts target across WORLD_REBASED and re-anchors on worldGeneration change', () => {
    const cam = new QaInspectCamera();
    const renderer = makeMockRenderer();

    const baseState = createStubSimState({
      worldGeneration: 1,
      rebase: { rebaseCount: 0, offsetX: 0, offsetZ: 0, offsetY: 0 },
      currCamera: { posX: 2, posY: 11, posZ: 2, lookAtX: 2, lookAtY: 5, lookAtZ: -10 },
      currSkier: { posX: 2, posY: 5, posZ: -10, headingRad: 0 },
      entities: createStubEntityPools(),
    });
    cam.enter(baseState, renderer);
    const anchored = { ...renderer.getActive()! };
    expect(anchored.lookAtX).toBeCloseTo(2, 5);
    expect(anchored.lookAtY).toBeCloseTo(5, 5);
    expect(anchored.lookAtZ).toBeCloseTo(-10, 5);

    const rebasedState = createStubSimState({
      worldGeneration: 1,
      rebase: { rebaseCount: 1, offsetX: 10, offsetY: -4, offsetZ: -20 },
      currCamera: { posX: -8, posY: 15, posZ: 22, lookAtX: -8, lookAtY: 9, lookAtZ: 10 },
      currSkier: { posX: -8, posY: 9, posZ: 10, headingRad: 0 },
      entities: createStubEntityPools(),
    });
    cam.sync(rebasedState, renderer);
    const afterRebase = { ...renderer.getActive()! };
    expect(afterRebase.lookAtX).toBeCloseTo(-8, 5);
    expect(afterRebase.lookAtY).toBeCloseTo(9, 5);
    expect(afterRebase.lookAtZ).toBeCloseTo(10, 5);

    const newWorldState = createStubSimState({
      worldGeneration: 2,
      rebase: { rebaseCount: 0, offsetX: 0, offsetY: 0, offsetZ: 0 },
      currCamera: { posX: 50, posY: 18, posZ: -28, lookAtX: 50, lookAtY: 12, lookAtZ: -40 },
      currSkier: { posX: 50, posY: 12, posZ: -40, headingRad: 0 },
      entities: createStubEntityPools(),
    });
    cam.sync(newWorldState, renderer);
    const reanchored = renderer.getActive()!;
    expect(reanchored.lookAtX).toBeCloseTo(50, 5);
    expect(reanchored.lookAtY).toBeCloseTo(12, 5);
    expect(reanchored.lookAtZ).toBeCloseTo(-40, 5);
  });
});

describe('DebugOverlay3D deck wireframes & ThreeRenderer shadow focus', () => {
  it('draws 17 deck/apron/guardrail line segments (34 vertices) per rideable deck with zero leaks', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const overlay = new DebugOverlay3D(gfx);
    const lines = overlay.rootGroup.getObjectByName('DebugLinesMesh') as THREE.Line;
    expect(lines).toBeDefined();

    const emptyState = createStubSimState({ debugDraw: { enabled: true } });
    overlay.sync(emptyState);
    const baseVerts = lines.geometry.drawRange.count;

    const deckState = createStubSimState({
      debugDraw: { enabled: true },
      entities: createStubEntityPools({
        decks: {
          count: 1,
          capacity: 16,
          defIds: ['snow_bridge'],
          segmentIds: [1],
          posX: [0],
          posY: [10],
          posZ: [-80],
          yawRad: [0.1],
          pitchRad: [-0.2],
          width: [6.2],
          length: [32],
          archDrop: [5.5],
          apronLength: [SNOW_BRIDGE_APRON_LENGTH_M],
          guardrailHeight: [SNOW_BRIDGE_GUARDRAIL_HEIGHT_M],
          surfaceTypeCode: [DECK_SURFACE_PACKED],
        },
      }),
    });
    overlay.sync(deckState);
    expect(lines.geometry.drawRange.count - baseVerts).toBe(34);

    tracker.disposeAll();
    expect(tracker.checkLeaks(0, true).totalLeaks).toBe(0);
  });

  it('centers directional shadow frustum on cameraOverride.lookAt without forward bias', () => {
    const bus = new EventBus<SimEventMap>();
    const sim = createBridgeSim();
    sim.setDebugDrawEnabled(true);
    const renderer = new ThreeRenderer(null, bus, undefined, { headless: true });

    const st = sim.getState();
    const deckX = st.entities.decks.posX[0]!;
    const deckY = st.entities.decks.posY[0]!;
    const deckZ = st.entities.decks.posZ[0]!;

    renderer.setCameraOverride(deckX + 20, deckY + 2, deckZ, deckX, deckY - 2, deckZ, 52);
    renderer.sync(st, 1, 0, 10, false);

    // Texel-snapped directional shadow target sits near (deckX, deckY - 8, deckZ) with zero +28 m bias
    expect(Math.hypot(renderer.dirLight.target.position.x - deckX, renderer.dirLight.target.position.z - deckZ)).toBeLessThan(1.5);
    expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);

    renderer.dispose();
    sim.dispose();
  });
});
