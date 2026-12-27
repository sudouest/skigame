import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../../core/eventBus';
import { QaInspectCamera, type InspectPointerTarget } from '../../qaInspectCamera';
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
  nextQaCameraPreset,
  parseQaBootParams,
  QA_CAMERA_PRESETS,
  resolveQaCameraPreset,
  resolveQaFeaturePreset,
} from '../qaPresets';

class MockCaptureTarget implements InspectPointerTarget {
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
  const preset = getQaFeaturePreset('snowBridge');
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
  it('resolves feature and camera preset aliases case-insensitively and cycles camera presets', () => {
    expect(resolveQaFeaturePreset('bridge')).toBe('snowBridge');
    expect(resolveQaFeaturePreset('SNOW-BRIDGE')).toBe('snowBridge');
    expect(resolveQaFeaturePreset('snowBridge')).toBe('snowBridge');
    expect(resolveQaFeaturePreset('jump')).toBe('snowBridgeJump');
    expect(resolveQaFeaturePreset('bridge-jump')).toBe('snowBridgeJump');
    expect(resolveQaFeaturePreset('bridge-center')).toBe('snowBridgeCenter');
    expect(resolveQaFeaturePreset('half-pipe')).toBe('halfpipe');
    expect(resolveQaFeaturePreset('berm')).toBe('bankedBerm');
    expect(resolveQaFeaturePreset('shelf')).toBe('splitShelf');
    expect(resolveQaFeaturePreset('cliffs')).toBe('terracedCliffs');
    expect(resolveQaFeaturePreset('spur-pipe')).toBe('sideSpurPipe');
    expect(resolveQaFeaturePreset('spur-gully')).toBe('sideSpurGully');
    expect(resolveQaFeaturePreset('none')).toBe('none');
    expect(resolveQaFeaturePreset('unknown')).toBeNull();
    expect(resolveQaFeaturePreset('')).toBeNull();

    expect(resolveQaCameraPreset('chase')).toBe('chase');
    expect(resolveQaCameraPreset('3/4')).toBe('overview');
    expect(resolveQaCameraPreset('34')).toBe('overview');
    expect(resolveQaCameraPreset('OVERVIEW')).toBe('overview');
    expect(resolveQaCameraPreset('arch')).toBe('side');
    expect(resolveQaCameraPreset('profile')).toBe('side');
    expect(resolveQaCameraPreset('lip')).toBe('abutment');
    expect(resolveQaCameraPreset('closeup')).toBe('abutment');
    expect(resolveQaCameraPreset('gorge')).toBe('under');
    expect(resolveQaCameraPreset('underside')).toBe('under');
    expect(resolveQaCameraPreset('nope')).toBeNull();

    const cycled: string[] = [];
    let cur = QA_CAMERA_PRESETS[0]!.id;
    for (let i = 0; i < QA_CAMERA_PRESETS.length; i++) {
      cur = nextQaCameraPreset(cur);
      cycled.push(cur);
    }
    expect(cycled).toEqual(['overview', 'side', 'abutment', 'under', 'chase']);
  });

  it('parses valid URL boot params, clamps tod, rejects invalid stages/seeds, and flags hasAny', () => {
    expect(parseQaBootParams('').hasAny).toBe(false);
    expect(parseQaBootParams('?foo=bar').hasAny).toBe(false);

    const parsed = parseQaBootParams(
      '?feature=bridge&stage=granite-gorge&cam=side&tod=0.58&blizzard=1&debug=true&seed=3072&qa=open',
    );
    expect(parsed).toEqual({
      feature: 'snowBridge',
      stage: 'granite-gorge',
      camera: 'side',
      tod: 0.58,
      blizzard: true,
      debug: true,
      seed: 3072,
      qaOpen: true,
      hasAny: true,
    });

    const clamped = parseQaBootParams('?tod=2.5&blizzard=0&debug=false&stage=goal-basin&seed=1.5');
    expect(clamped.tod).toBe(1);
    expect(clamped.blizzard).toBe(false);
    expect(clamped.debug).toBe(false);
    expect(clamped.stage).toBeNull();
    expect(clamped.seed).toBeNull();
    expect(clamped.hasAny).toBe(true);

    const negTod = parseQaBootParams('?tod=-0.4&camera=under');
    expect(negTod.tod).toBe(0);
    expect(negTod.camera).toBe('under');
  });
});

describe('QaInspectCamera', () => {
  it('anchors all presets to the snow bridge deck, keeps under above gorge floor, and clears on chase', () => {
    const sim = createBridgeSim();
    const cam = new QaInspectCamera();
    const renderer = makeMockRenderer();
    const st = sim.getState();

    expect(st.entities.decks.count).toBeGreaterThan(0);
    const deckY = st.entities.decks.posY[0]!;

    for (const preset of ['overview', 'side', 'abutment', 'under'] as const) {
      cam.setPreset(preset, st, renderer);
      expect(cam.currentPreset).toBe(preset);
      expect(renderer.setCameraOverride).toHaveBeenCalled();
      const pose = renderer.getActive()!;
      expect(Number.isFinite(pose.posX)).toBe(true);
      expect(Number.isFinite(pose.posY)).toBe(true);
      expect(Number.isFinite(pose.posZ)).toBe(true);
      expect(Number.isFinite(pose.lookAtX)).toBe(true);
      expect(Number.isFinite(pose.lookAtY)).toBe(true);
      expect(Number.isFinite(pose.lookAtZ)).toBe(true);

      if (preset === 'under') {
        expect(pose.posY).toBeLessThan(deckY);
        const gorgeFloorY = st.mountainField.evaluateHeight(pose.posX, pose.posZ);
        expect(pose.posY).toBeGreaterThan(gorgeFloorY + 1.0);
      }
    }

    cam.setPreset('chase', st, renderer);
    expect(cam.currentPreset).toBe('chase');
    expect(renderer.clearCameraOverride).toHaveBeenCalledTimes(1);
    expect(renderer.getActive()).toBeNull();

    sim.dispose();
  });

  it('handles orbit, pan, wheel zoom clamping, pinch zoom, and UI-safe capture-phase event isolation', () => {
    const sim = createBridgeSim();
    const cam = new QaInspectCamera();
    const renderer = makeMockRenderer();
    const target = new MockCaptureTarget();
    cam.attach(target);
    const st = sim.getState();

    // While in chase mode, pointer events must pass straight through untouched
    const chaseStop = vi.fn();
    target.dispatch('pointerdown', { pointerId: 1, button: 0, clientX: 100, clientY: 100, stopPropagation: chaseStop });
    expect(chaseStop).not.toHaveBeenCalled();

    cam.setPreset('side', st, renderer);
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
    ).toBeGreaterThan(0.2);

    // Shift+left-drag also pans target
    target.dispatch('pointerdown', { pointerId: 3, button: 0, shiftKey: true, clientX: 100, clientY: 100 });
    target.dispatch('pointermove', { pointerId: 3, button: 0, shiftKey: true, clientX: 150, clientY: 130 });
    target.dispatch('pointerup', { pointerId: 3, button: 0, shiftKey: true, clientX: 150, clientY: 130 });
    cam.sync(st, renderer);
    const shiftPanned = { ...renderer.getActive()! };
    expect(
      Math.hypot(
        shiftPanned.lookAtX - panned.lookAtX,
        shiftPanned.lookAtY - panned.lookAtY,
        shiftPanned.lookAtZ - panned.lookAtZ,
      ),
    ).toBeGreaterThan(0.1);

    // Wheel zoom clamps cleanly within [4, 90] m
    const wheelPrevent = vi.fn();
    target.dispatch('wheel', { deltaY: -10000, preventDefault: wheelPrevent });
    expect(wheelPrevent).toHaveBeenCalled();
    cam.sync(st, renderer);
    const zoomedIn = renderer.getActive()!;
    expect(
      Math.hypot(
        zoomedIn.posX - zoomedIn.lookAtX,
        zoomedIn.posY - zoomedIn.lookAtY,
        zoomedIn.posZ - zoomedIn.lookAtZ,
      ),
    ).toBeCloseTo(4.0, 2);

    target.dispatch('wheel', { deltaY: 10000, preventDefault: wheelPrevent });
    cam.sync(st, renderer);
    const zoomedOut = renderer.getActive()!;
    expect(
      Math.hypot(
        zoomedOut.posX - zoomedOut.lookAtX,
        zoomedOut.posY - zoomedOut.lookAtY,
        zoomedOut.posZ - zoomedOut.lookAtZ,
      ),
    ).toBeCloseTo(90.0, 2);

    // 2-pointer pinch zoom reduces distance when pointers move apart
    cam.setPreset('side', st, renderer);
    const beforePinch = renderer.getActive()!;
    const distBefore = Math.hypot(
      beforePinch.posX - beforePinch.lookAtX,
      beforePinch.posY - beforePinch.lookAtY,
      beforePinch.posZ - beforePinch.lookAtZ,
    );
    target.dispatch('pointerdown', { pointerId: 10, button: 0, clientX: 100, clientY: 100 });
    target.dispatch('pointerdown', { pointerId: 11, button: 0, clientX: 200, clientY: 100 });
    target.dispatch('pointermove', { pointerId: 11, button: 0, clientX: 300, clientY: 100 });
    target.dispatch('pointerup', { pointerId: 10, button: 0, clientX: 100, clientY: 100 });
    target.dispatch('pointerup', { pointerId: 11, button: 0, clientX: 300, clientY: 100 });
    cam.sync(st, renderer);
    const afterPinch = renderer.getActive()!;
    const distAfter = Math.hypot(
      afterPinch.posX - afterPinch.lookAtX,
      afterPinch.posY - afterPinch.lookAtY,
      afterPinch.posZ - afterPinch.lookAtZ,
    );
    expect(distAfter).toBeCloseTo(distBefore * 0.5, 1);

    cam.detach();
    expect(target.totalListenerCount()).toBe(0);
    sim.dispose();
  });

  it('shifts target across WORLD_REBASED, re-anchors on worldGeneration change, and falls back to skier without decks', () => {
    const cam = new QaInspectCamera();
    const renderer = makeMockRenderer();

    const baseState = createStubSimState({
      worldGeneration: 1,
      rebase: { rebaseCount: 0, offsetX: 0, offsetY: 0, offsetZ: 0 },
      currSkier: { posX: 2, posY: 5, posZ: -10, headingRad: 0 },
      entities: createStubEntityPools(),
    });
    cam.setPreset('overview', baseState, renderer);
    const anchoredSkier = { ...renderer.getActive()! };
    expect(anchoredSkier.lookAtX).toBeCloseTo(2, 5);
    expect(anchoredSkier.lookAtY).toBeCloseTo(6, 5);
    expect(anchoredSkier.lookAtZ).toBeCloseTo(-10, 5);

    const rebasedState = createStubSimState({
      worldGeneration: 1,
      rebase: { rebaseCount: 1, offsetX: 10, offsetY: -4, offsetZ: -20 },
      currSkier: { posX: -8, posY: 9, posZ: 10, headingRad: 0 },
      entities: createStubEntityPools(),
    });
    cam.sync(rebasedState, renderer);
    const afterRebase = { ...renderer.getActive()! };
    expect(afterRebase.lookAtX).toBeCloseTo(-8, 5);
    expect(afterRebase.lookAtY).toBeCloseTo(10, 5);
    expect(afterRebase.lookAtZ).toBeCloseTo(10, 5);

    const newWorldState = createStubSimState({
      worldGeneration: 2,
      rebase: { rebaseCount: 0, offsetX: 0, offsetY: 0, offsetZ: 0 },
      currSkier: { posX: 50, posY: 12, posZ: -40, headingRad: 0 },
      entities: createStubEntityPools(),
    });
    cam.sync(newWorldState, renderer);
    const reanchored = renderer.getActive()!;
    expect(reanchored.lookAtX).toBeCloseTo(50, 5);
    expect(reanchored.lookAtY).toBeCloseTo(13, 5);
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
