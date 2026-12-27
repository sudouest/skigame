import { describe, expect, it } from 'vitest';
import {
  INPUT_IGNORE_ATTR,
  InputManager,
  createInputFrameState,
  isInteractiveUiTarget,
  type InputEventTarget,
} from './input';
import type { TiltPermissionHost } from './tiltInput';

class MockDomTarget implements InputEventTarget {
  readonly clientWidth = 1000;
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

  dispatch(type: string, event: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(event);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

class MockSensorWindow extends MockDomTarget implements TiltPermissionHost {
  isSecureContext = true;
  orientation = 0;
  navigator = { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)' };
  DeviceOrientationEvent = {};
  DeviceMotionEvent = {};
}

describe('InputManager', () => {
  it('handles keyboard steering, brake, edge toggles, repeat guard, blur reset, and ignores jump keys', () => {
    const input = new InputManager();
    const state = createInputFrameState();

    // Space, KeyW, and ArrowUp have no effect (no manual jumping)
    input.handleKeyDown({ code: 'Space' });
    input.handleKeyDown({ code: 'KeyW' });
    input.handleKeyDown({ code: 'ArrowUp' });
    input.sampleFrameInto(state);
    expect(state.steer).toBe(0);
    expect(state.brakeHeld).toBe(false);
    expect(state.hasSteered).toBe(false);
    expect(state.toggleBlizzardPressed).toBe(false);
    expect(state.toggleDebugPressed).toBe(false);
    expect(state.toggleProfilerPressed).toBe(false);
    expect(state.togglePausePressed).toBe(false);
    input.handleKeyUp({ code: 'Space' });
    input.handleKeyUp({ code: 'KeyW' });
    input.handleKeyUp({ code: 'ArrowUp' });

    input.handleKeyDown({ code: 'KeyA' });
    input.handleKeyDown({ code: 'KeyB' });
    input.handleKeyDown({ code: 'KeyG' });
    input.handleKeyDown({ code: 'KeyP' });
    input.handleKeyDown({ code: 'Escape' });
    input.handleKeyDown({ code: 'KeyS' });

    input.sampleFrameInto(state);
    expect(state.steer).toBe(-0.5);
    expect(state.brakeHeld).toBe(true);
    expect(state.toggleBlizzardPressed).toBe(true);
    expect(state.toggleDebugPressed).toBe(true);
    expect(state.toggleProfilerPressed).toBe(true);
    expect(state.togglePausePressed).toBe(true);
    expect(state.hasSteered).toBe(true);

    // Repeat presses should not re-trigger edge toggles
    input.handleKeyDown({ code: 'KeyB', repeat: true });
    input.sampleFrameInto(state);
    expect(state.toggleBlizzardPressed).toBe(false);
    expect(state.steer).toBe(-0.5);

    input.handleKeyUp({ code: 'KeyA' });
    input.handleKeyDown({ code: 'ArrowRight' });
    input.sampleFrameInto(state);
    expect(state.steer).toBe(0.5);

    input.resetHeldInputs();
    input.sampleFrameInto(state);
    expect(state.steer).toBe(0);
    expect(state.brakeHeld).toBe(false);
  });

  it('supports injectable DOM attachment, relative horizontal drag, 2-finger brake, and clean tap/swipe release', () => {
    const keyboardTarget = new MockDomTarget();
    const pointerTarget = new MockDomTarget();
    const input = new InputManager({
      dragSensitivity: 1.0,
    });
    const state = createInputFrameState();

    input.attach(keyboardTarget, pointerTarget);
    expect(input.isAttached).toBe(true);
    expect(keyboardTarget.listenerCount('keydown')).toBe(1);
    expect(pointerTarget.listenerCount('pointerdown')).toBe(1);

    // Quick tap and quick vertical swipe-up produce no steering/brake side effects and release tracking cleanly
    pointerTarget.dispatch('pointerdown', { pointerId: 10, clientX: 300, clientY: 300, isPrimary: true });
    pointerTarget.dispatch('pointerup', { pointerId: 10, clientX: 302, clientY: 301 });
    input.sampleFrameInto(state);
    expect(state.dragDeltaPx).toBe(0);
    expect(state.brakeHeld).toBe(false);
    expect(state.hasSteered).toBe(false);

    pointerTarget.dispatch('pointerdown', { pointerId: 11, clientX: 300, clientY: 300, isPrimary: true });
    pointerTarget.dispatch('pointermove', { pointerId: 11, clientX: 302, clientY: 250 });
    pointerTarget.dispatch('pointerup', { pointerId: 11, clientX: 302, clientY: 250 });
    input.sampleFrameInto(state);
    expect(state.dragDeltaPx).toBe(2);
    expect(state.brakeHeld).toBe(false);
    expect(state.hasSteered).toBe(false);

    // Relative drag of +100px on 1000px viewport -> dragDelta = 0.1
    pointerTarget.dispatch('pointerdown', { pointerId: 1, clientX: 400, clientY: 500, isPrimary: true });
    pointerTarget.dispatch('pointermove', { pointerId: 1, clientX: 500, clientY: 502 });
    input.sampleFrameInto(state);
    expect(state.dragDeltaPx).toBe(100);
    expect(state.dragDelta).toBeCloseTo(0.1, 6);
    expect(state.hasSteered).toBe(true);

    // Drag accumulator resets after sampleInto
    input.sampleFrameInto(state);
    expect(state.dragDeltaPx).toBe(0);

    // Second finger activates touch brake
    pointerTarget.dispatch('pointerdown', { pointerId: 2, clientX: 200, clientY: 500 });
    input.sampleFrameInto(state);
    expect(state.brakeHeld).toBe(true);

    pointerTarget.dispatch('pointerup', { pointerId: 2, clientX: 200, clientY: 500 });
    pointerTarget.dispatch('pointerup', { pointerId: 1, clientX: 500, clientY: 502 });
    input.sampleFrameInto(state);
    expect(state.brakeHeld).toBe(false);

    // Touch cancel releases touch tracking cleanly
    input.handleTouchStart({
      touches: [{ identifier: 1, clientX: 200, clientY: 200 }],
      changedTouches: [{ identifier: 1, clientX: 200, clientY: 200 }],
    });
    input.handleTouchCancel({
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 200, clientY: 200 }],
    });
    input.sampleFrameInto(state);
    expect(state.brakeHeld).toBe(false);

    // High pointerId (>= 100000) works cleanly and suppresses duplicate touch events
    pointerTarget.dispatch('pointerdown', { pointerId: 150000, clientX: 400, clientY: 400, isPrimary: true });
    input.handleTouchStart({
      touches: [{ identifier: 150000, clientX: 400, clientY: 400 }],
      changedTouches: [{ identifier: 150000, clientX: 400, clientY: 400 }],
    });
    pointerTarget.dispatch('pointermove', { pointerId: 150000, clientX: 460, clientY: 400 });
    input.handleTouchMove({
      touches: [{ identifier: 150000, clientX: 460, clientY: 400 }],
      changedTouches: [{ identifier: 150000, clientX: 460, clientY: 400 }],
    });
    input.sampleFrameInto(state);
    expect(state.dragDeltaPx).toBe(60); // Not double-counted to 120
    expect(state.brakeHeld).toBe(false); // Not treated as 2nd finger
    pointerTarget.dispatch('pointerup', { pointerId: 150000, clientX: 460, clientY: 400 });

    input.detach();
    expect(input.isAttached).toBe(false);
    expect(keyboardTarget.listenerCount('keydown')).toBe(0);
    expect(pointerTarget.listenerCount('pointerdown')).toBe(0);
  });

  it('integrates tilt steering with touch-and-hold brake, keyboard override, drag suppression, and UI isolation', async () => {
    let now = 2000;
    const sensorWindow = new MockSensorWindow();
    const pointerTarget = new MockDomTarget();
    const input = new InputManager({
      dragSensitivity: 1.0,
      nowMs: () => now,
      tilt: { noSensorTimeoutMs: 1200 },
    });
    const state = createInputFrameState();

    input.attach(sensorWindow, pointerTarget);
    expect(input.tiltStatus).toBe('inactive');

    await input.enableTilt();
    expect(input.tiltEnabled).toBe(true);
    expect(input.tiltStatus).toBe('waiting');

    // While waiting (not yet active), horizontal touch drag still works as fallback
    pointerTarget.dispatch('pointerdown', { pointerId: 1, clientX: 400, clientY: 500, isPrimary: true });
    pointerTarget.dispatch('pointermove', { pointerId: 1, clientX: 450, clientY: 500 });
    input.sampleFrameInto(state);
    expect(state.dragDeltaPx).toBe(50);
    pointerTarget.dispatch('pointerup', { pointerId: 1, clientX: 450, clientY: 500 });
    input.resetHasSteered();

    // Deliver initial neutral sample -> active, then pitch phone steeply upright: NEVER triggers braking
    sensorWindow.dispatch('deviceorientation', { alpha: 0, beta: 30, gamma: 0 });
    for (const beta of [56, 78, 86]) {
      now += 60;
      sensorWindow.dispatch('deviceorientation', { alpha: 0, beta, gamma: 0 });
    }
    now += 60;
    sensorWindow.dispatch('devicemotion', { accelerationIncludingGravity: { x: 0, y: 8.9, z: 4.1 } });
    input.sampleFrameInto(state);
    expect(input.tiltStatus).toBe('active');
    expect(state.brakeAmount).toBe(0);
    expect(state.brakeHeld).toBe(false);
    expect(state.hasSteered).toBe(false);

    // 1-finger touch-and-hold on screen brakes immediately, suppresses drag steering jitter,
    // and moving the braking finger alone does NOT falsely latch hasSteered before tilting
    pointerTarget.dispatch('pointerdown', { pointerId: 2, clientX: 300, clientY: 300, isPrimary: true });
    pointerTarget.dispatch('pointermove', { pointerId: 2, clientX: 380, clientY: 300 });
    input.sampleFrameInto(state);
    expect(state.brakeAmount).toBe(1);
    expect(state.brakeHeld).toBe(true);
    expect(state.dragDeltaPx).toBe(0);
    expect(state.hasSteered).toBe(false);

    // Adding a 2nd finger keeps brake held until ALL fingers lift
    pointerTarget.dispatch('pointerdown', { pointerId: 3, clientX: 200, clientY: 300 });
    input.sampleFrameInto(state);
    expect(state.brakeAmount).toBe(1);
    expect(state.brakeHeld).toBe(true);

    pointerTarget.dispatch('pointerup', { pointerId: 2, clientX: 380, clientY: 300 });
    input.sampleFrameInto(state);
    expect(state.brakeAmount).toBe(1);
    expect(state.brakeHeld).toBe(true);

    // Releasing the remaining finger cleanly on window (keyboardTarget) ends screen brake without getting stuck
    sensorWindow.dispatch('pointerup', { pointerId: 3, clientX: 200, clientY: 300 });
    input.sampleFrameInto(state);
    expect(state.brakeAmount).toBe(0);
    expect(state.brakeHeld).toBe(false);

    // Touch event fallback path also brakes on 1-finger hold in tilt mode and releases cleanly
    pointerTarget.dispatch('touchstart', {
      touches: [{ identifier: 21, clientX: 300, clientY: 400 }],
      changedTouches: [{ identifier: 21, clientX: 300, clientY: 400 }],
    });
    input.sampleFrameInto(state);
    expect(state.brakeAmount).toBe(1);
    expect(state.brakeHeld).toBe(true);
    pointerTarget.dispatch('touchcancel', {
      touches: [],
      changedTouches: [{ identifier: 21, clientX: 300, clientY: 400 }],
    });
    input.sampleFrameInto(state);
    expect(state.brakeAmount).toBe(0);
    expect(state.brakeHeld).toBe(false);

    // Interactive UI controls (native tags or generic data-input-ignore="true" containers)
    // must NEVER trigger braking or disturb active playfield holds
    const qaToggleTarget = {
      tagName: 'BUTTON',
      parentElement: { getAttribute: (name: string) => (name === INPUT_IGNORE_ATTR ? 'true' : null) },
    };
    const qaSelectTarget = {
      tagName: 'SELECT',
      parentElement: { dataset: { inputIgnore: 'true' } },
    };
    const sunMarkerTarget = {
      tagName: 'DIV',
      parentElement: {
        tagName: 'DIV',
        parentElement: {
          tagName: 'DIV',
          dataset: { inputIgnore: 'true' },
        },
      },
    };
    const playfieldChild = { tagName: 'DIV', parentElement: { tagName: 'DIV' } };
    expect(isInteractiveUiTarget(sunMarkerTarget)).toBe(true);
    expect(isInteractiveUiTarget(playfieldChild)).toBe(false);
    for (const uiTarget of [qaToggleTarget, qaSelectTarget, sunMarkerTarget]) {
      pointerTarget.dispatch('pointerdown', {
        pointerId: 91,
        button: 0,
        clientX: 150,
        clientY: 24,
        isPrimary: true,
        target: uiTarget,
      });
      pointerTarget.dispatch('touchstart', {
        touches: [{ identifier: 92, clientX: 150, clientY: 24 }],
        changedTouches: [{ identifier: 92, clientX: 150, clientY: 24 }],
        target: uiTarget,
      });
    }
    input.sampleFrameInto(state);
    expect(state.brakeAmount).toBe(0);
    expect(state.brakeHeld).toBe(false);

    // Unrelated pointerup bubbling on window must not cancel an active playfield touch brake
    pointerTarget.dispatch('pointerdown', { pointerId: 40, clientX: 300, clientY: 300, isPrimary: true });
    sensorWindow.dispatch('pointerup', { pointerId: 999, clientX: 150, clientY: 24 });
    input.sampleFrameInto(state);
    expect(state.brakeAmount).toBe(1);
    expect(state.brakeHeld).toBe(true);
    pointerTarget.dispatch('pointerup', { pointerId: 40, clientX: 300, clientY: 300 });
    input.sampleFrameInto(state);
    expect(state.brakeHeld).toBe(false);

    // Tilt right still steers cleanly and latches hasSteered
    now += 200;
    sensorWindow.dispatch('deviceorientation', { alpha: 0, beta: 30, gamma: 24 });
    input.sampleFrameInto(state);
    expect(state.steer).toBeGreaterThan(0.5);
    expect(state.hasSteered).toBe(true);

    // Extreme tilt remains capped at <= 0.6
    now += 200;
    sensorWindow.dispatch('deviceorientation', { alpha: 0, beta: 0, gamma: 45 });
    input.sampleFrameInto(state);
    expect(state.steer).toBeLessThanOrEqual(0.6);
    expect(state.steer).toBeCloseTo(0.6, 3);

    // Subtle tilt (5 deg -> ~0.105 >= 0.08) latches hasSteered during active play
    input.resetHasSteered();
    now += 200;
    sensorWindow.dispatch('deviceorientation', { alpha: 0, beta: 0, gamma: 5 });
    input.sampleFrameInto(state, true);
    expect(state.hasSteered).toBe(true);

    // Quick screen tap while tilt is active is ignored cleanly
    pointerTarget.dispatch('pointerdown', { pointerId: 4, clientX: 300, clientY: 300, isPrimary: true });
    now += 60;
    pointerTarget.dispatch('pointerup', { pointerId: 4, clientX: 301, clientY: 300 });
    input.sampleFrameInto(state);
    expect(state.dragDeltaPx).toBe(0);
    expect(state.brakeHeld).toBe(false);

    // Keyboard input overrides tilt cleanly & S still brakes
    input.handleKeyDown({ code: 'KeyA' });
    input.handleKeyDown({ code: 'KeyS' });
    input.sampleFrameInto(state);
    expect(state.steer).toBe(-0.5);
    expect(state.brakeHeld).toBe(true);
    input.handleKeyUp({ code: 'KeyA' });
    input.handleKeyUp({ code: 'KeyS' });

    // DeviceMotion fallback & resetAll() keep tilt enabled, and menu sampling does not latch hasSteered
    input.handleDeviceMotion({ accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 } });
    input.resetAll();
    expect(input.tiltEnabled).toBe(true);
    input.sampleFrameInto(state);
    expect(state.steer).toBe(0);

    input.resetHasSteered();
    now += 200;
    sensorWindow.dispatch('deviceorientation', { alpha: 0, beta: 0, gamma: 24 });
    input.sampleFrameInto(state, false);
    expect(state.hasSteered).toBe(false);

    // Timeout to no-sensor restores touch drag AND 2-finger screen brake fallback (1-finger does NOT brake)
    input.disableTilt();
    await input.enableTilt();
    now += 1500;
    input.sampleFrameInto(state);
    expect(input.tiltStatus).toBe('no-sensor');
    pointerTarget.dispatch('pointerdown', { pointerId: 5, clientX: 300, clientY: 500, isPrimary: true });
    pointerTarget.dispatch('pointermove', { pointerId: 5, clientX: 345, clientY: 500 });
    input.sampleFrameInto(state);
    expect(state.dragDeltaPx).toBe(45);
    expect(state.brakeHeld).toBe(false);

    pointerTarget.dispatch('pointerdown', { pointerId: 6, clientX: 200, clientY: 500 });
    input.sampleFrameInto(state);
    expect(state.brakeHeld).toBe(true);
    expect(state.brakeAmount).toBe(1);
    pointerTarget.dispatch('pointerup', { pointerId: 6, clientX: 200, clientY: 500 });
    pointerTarget.dispatch('pointerup', { pointerId: 5, clientX: 345, clientY: 500 });

    input.detach();
    expect(input.tiltEnabled).toBe(false);
    expect(sensorWindow.listenerCount('deviceorientation')).toBe(0);
    expect(sensorWindow.listenerCount('pointerup')).toBe(0);
    expect(sensorWindow.listenerCount('touchend')).toBe(0);
    expect(pointerTarget.listenerCount('pointerup')).toBe(0);
  });

  it('ignores keydown shortcuts when focus target is an editable form control', () => {
    const input = new InputManager();
    const state = createInputFrameState();

    for (const target of [
      { tagName: 'INPUT' },
      { tagName: 'select' },
      { tagName: 'TEXTAREA' },
      { tagName: 'DIV', isContentEditable: true },
    ]) {
      input.handleKeyDown({ code: 'KeyA', target });
      input.handleKeyDown({ code: 'KeyS', target });
      input.handleKeyDown({ code: 'KeyB', target });
      input.handleKeyDown({ code: 'KeyG', target });
      input.handleKeyDown({ code: 'KeyP', target });
      input.handleKeyDown({ code: 'Escape', target });
    }

    input.sampleFrameInto(state);
    expect(state.steer).toBe(0);
    expect(state.brakeHeld).toBe(false);
    expect(state.hasSteered).toBe(false);
    expect(state.toggleBlizzardPressed).toBe(false);
    expect(state.toggleDebugPressed).toBe(false);
    expect(state.toggleProfilerPressed).toBe(false);
    expect(state.togglePausePressed).toBe(false);
    expect(state.toggleMutePressed).toBe(false);
  });

  it('handles KeyM mute toggle while ignoring repeats, editable targets, and modifier chords', () => {
    const input = new InputManager();
    const state = createInputFrameState();

    input.handleKeyDown({ code: 'KeyM' });
    input.sampleFrameInto(state);
    expect(state.toggleMutePressed).toBe(true);

    // Edge-triggered: clears on next frame
    input.sampleFrameInto(state);
    expect(state.toggleMutePressed).toBe(false);

    // Fallback key: 'm' / 'M'
    input.handleKeyDown({ key: 'm' });
    input.sampleFrameInto(state);
    expect(state.toggleMutePressed).toBe(true);

    // Repeat presses ignored
    input.handleKeyDown({ code: 'KeyM', repeat: true });
    input.sampleFrameInto(state);
    expect(state.toggleMutePressed).toBe(false);

    // Modifier chords (Ctrl/Meta/Alt + M) ignored
    input.handleKeyDown({ code: 'KeyM', ctrlKey: true });
    input.handleKeyDown({ code: 'KeyM', metaKey: true });
    input.handleKeyDown({ code: 'KeyM', altKey: true });
    input.sampleFrameInto(state);
    expect(state.toggleMutePressed).toBe(false);

    // Editable targets ignored
    for (const target of [
      { tagName: 'INPUT' },
      { tagName: 'TEXTAREA' },
      { tagName: 'SELECT' },
      { tagName: 'DIV', isContentEditable: true },
    ]) {
      input.handleKeyDown({ code: 'KeyM', target });
    }
    input.sampleFrameInto(state);
    expect(state.toggleMutePressed).toBe(false);
  });

  it('supports keyboard push-off keys with repeat & interactive-UI guards', () => {
    const input = new InputManager();
    const state = createInputFrameState();

    for (const ev of [
      { code: 'Space' },
      { code: 'Enter' },
      { code: 'KeyW' },
      { code: 'ArrowUp' },
    ]) {
      input.handleKeyDown(ev);
      input.sampleFrameInto(state);
      expect(state.pushOffPressed).toBe(true);
      expect(state.pushOffDir).toBe(0);
      expect(state.pushOffPower).toBe(0.5);
      expect(state.lastInputSource).toBe('keyboard');
      expect(state.steer).toBe(0);
      expect(state.brakeHeld).toBe(false);

      // Edge-triggered: clears next frame and ignores key repeat
      input.handleKeyDown({ ...ev, repeat: true });
      input.sampleFrameInto(state);
      expect(state.pushOffPressed).toBe(false);
      input.handleKeyUp(ev);
    }

    // Focused button must still receive Space/Enter without triggering push-off
    let prevented = false;
    input.handleKeyDown({
      code: 'Space',
      target: { tagName: 'BUTTON' },
      preventDefault: () => {
        prevented = true;
      },
    });
    input.handleKeyDown({
      code: 'Enter',
      target: { tagName: 'BUTTON' },
      preventDefault: () => {
        prevented = true;
      },
    });
    input.sampleFrameInto(state);
    expect(state.pushOffPressed).toBe(false);
    expect(prevented).toBe(false);
  });

  it('decodes directional touch/pointer swipes for push-off with angle/speed clamping and tilt safety', async () => {
    let now = 1000;
    const sensorWindow = new MockSensorWindow();
    const pointerTarget = new MockDomTarget();
    const input = new InputManager({
      nowMs: () => now,
      defaultViewportHeightPx: 800,
    });
    const state = createInputFrameState();
    input.attach(sensorWindow, pointerTarget, sensorWindow);

    const swipe = (
      id: number,
      x0: number,
      y0: number,
      x1: number,
      y1: number,
      dtMs: number,
      pointerType = 'touch',
    ): void => {
      pointerTarget.dispatch('pointerdown', {
        pointerId: id,
        pointerType,
        clientX: x0,
        clientY: y0,
        isPrimary: true,
      });
      now += dtMs;
      pointerTarget.dispatch('pointermove', {
        pointerId: id,
        pointerType,
        clientX: x1,
        clientY: y1,
      });
      pointerTarget.dispatch('pointerup', {
        pointerId: id,
        pointerType,
        clientX: x1,
        clientY: y1,
      });
      input.sampleFrameInto(state);
    };

    // Straight upward swipe -> dir ~ 0
    swipe(1, 500, 500, 500, 320, 180);
    expect(state.pushOffPressed).toBe(true);
    expect(state.pushOffDir).toBeCloseTo(0, 4);
    expect(state.lastInputSource).toBe('touch');

    // Diagonal up-left & up-right -> negative & positive dir
    swipe(2, 500, 500, 440, 340, 180);
    expect(state.pushOffPressed).toBe(true);
    expect(state.pushOffDir).toBeLessThan(-0.3);
    expect(state.pushOffDir).toBeGreaterThan(-1);

    swipe(3, 500, 500, 560, 340, 180);
    expect(state.pushOffPressed).toBe(true);
    expect(state.pushOffDir).toBeGreaterThan(0.3);
    expect(state.pushOffDir).toBeLessThan(1);

    // Shallow/sideways swipe clamps strictly to +/-1
    swipe(4, 500, 500, 740, 470, 150);
    expect(state.pushOffPressed).toBe(true);
    expect(state.pushOffDir).toBe(1);

    swipe(5, 500, 500, 260, 470, 150);
    expect(state.pushOffPressed).toBe(true);
    expect(state.pushOffDir).toBe(-1);

    // Downward swipe rejected
    swipe(6, 500, 300, 500, 500, 180);
    expect(state.pushOffPressed).toBe(false);

    // Short tap (< 28 px) rejected
    swipe(7, 500, 500, 504, 480, 120);
    expect(state.pushOffPressed).toBe(false);

    // 2-finger gesture rejected
    pointerTarget.dispatch('pointerdown', {
      pointerId: 8,
      pointerType: 'touch',
      clientX: 400,
      clientY: 500,
      isPrimary: true,
    });
    pointerTarget.dispatch('pointerdown', {
      pointerId: 9,
      pointerType: 'touch',
      clientX: 600,
      clientY: 500,
    });
    now += 150;
    pointerTarget.dispatch('pointermove', {
      pointerId: 8,
      pointerType: 'touch',
      clientX: 400,
      clientY: 320,
    });
    pointerTarget.dispatch('pointerup', {
      pointerId: 9,
      pointerType: 'touch',
      clientX: 600,
      clientY: 500,
    });
    pointerTarget.dispatch('pointerup', {
      pointerId: 8,
      pointerType: 'touch',
      clientX: 400,
      clientY: 320,
    });
    input.sampleFrameInto(state);
    expect(state.pushOffPressed).toBe(false);

    // Speed power clamping [0, 1]
    swipe(10, 500, 500, 500, 460, 400); // slow short -> clamps to 0
    expect(state.pushOffPressed).toBe(true);
    expect(state.pushOffPower).toBe(0);
    swipe(11, 500, 600, 500, 100, 60); // fast long -> clamps to 1
    expect(state.pushOffPressed).toBe(true);
    expect(state.pushOffPower).toBe(1);

    // Tilt mode: tilting alone never launches, explicit swipe launches cleanly
    await input.enableTilt();
    now += 200;
    sensorWindow.dispatch('deviceorientation', { alpha: 0, beta: 0, gamma: 25 });
    input.sampleFrameInto(state);
    expect(input.tiltStatus).toBe('active');
    expect(state.pushOffPressed).toBe(false);

    swipe(12, 500, 500, 520, 320, 160);
    expect(state.pushOffPressed).toBe(true);
    expect(state.pushOffDir).toBeGreaterThan(0);

    input.detach();

    // Custom maxSwipeConeRad scales swipe direction clamping proportionally
    const narrowInput = new InputManager({
      nowMs: () => now,
      defaultViewportHeightPx: 800,
      maxSwipeConeRad: (10 * Math.PI) / 180,
    });
    const narrowTarget = new MockDomTarget();
    narrowInput.attach(sensorWindow, narrowTarget, sensorWindow);
    narrowTarget.dispatch('pointerdown', {
      pointerId: 20,
      pointerType: 'touch',
      clientX: 500,
      clientY: 500,
      isPrimary: true,
    });
    now += 150;
    narrowTarget.dispatch('pointermove', {
      pointerId: 20,
      pointerType: 'touch',
      clientX: 560,
      clientY: 340,
    });
    narrowTarget.dispatch('pointerup', {
      pointerId: 20,
      pointerType: 'touch',
      clientX: 560,
      clientY: 340,
    });
    narrowInput.sampleFrameInto(state);
    expect(state.pushOffPressed).toBe(true);
    expect(state.pushOffDir).toBe(1);
    narrowInput.detach();
  });

  it('ignores Ctrl/Meta/Alt browser shortcuts without calling preventDefault or triggering game inputs (BUG-CORE-01)', () => {
    const input = new InputManager();
    const frame = createInputFrameState();
    let preventedP = false;
    let preventedW = false;
    let preventedA = false;

    input.handleKeyDown({
      code: 'KeyP',
      ctrlKey: true,
      preventDefault: () => {
        preventedP = true;
      },
    });
    input.handleKeyDown({
      code: 'KeyW',
      metaKey: true,
      preventDefault: () => {
        preventedW = true;
      },
    });
    input.handleKeyDown({
      code: 'KeyA',
      altKey: true,
      preventDefault: () => {
        preventedA = true;
      },
    });
    input.sampleFrameInto(frame);

    expect(frame.toggleProfilerPressed).toBe(false);
    expect(frame.pushOffPressed).toBe(false);
    expect(frame.steer).toBe(0);
    expect(preventedP).toBe(false);
    expect(preventedW).toBe(false);
    expect(preventedA).toBe(false);
  });

  it('gates hasSteered during pause, updates lastInputSource on mouse drags, and avoids max power on clock skew (BUG-CORE-10)', () => {
    let fakeNow = 1000;
    const input = new InputManager({ nowMs: () => fakeNow });
    const frame = createInputFrameState();

    // Key steer during pause (recordSteer = false) must not flip hasSteered
    input.handleKeyDown({ code: 'KeyA' });
    input.handleKeyUp({ code: 'KeyA' });
    input.sampleFrameInto(frame, false);
    expect(frame.hasSteered).toBe(false);
    expect(frame.lastInputSource).toBe('keyboard');

    // Mouse drag updates lastInputSource and does not flip hasSteered while paused
    input.handlePointerDown({
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
      clientX: 200,
      clientY: 400,
      isPrimary: true,
    });
    input.handlePointerMove({ pointerId: 1, pointerType: 'mouse', clientX: 220, clientY: 200 });
    // Negative clock skew (elapsedMs <= 0) falls back to neutral 0.5 power instead of max 1.0
    fakeNow = 950;
    input.handlePointerUp({ pointerId: 1, pointerType: 'mouse', clientX: 220, clientY: 200 });
    input.sampleFrameInto(frame, false);

    expect(frame.hasSteered).toBe(false);
    expect(frame.lastInputSource).toBe('touch');
    expect(frame.pushOffPressed).toBe(true);
    expect(frame.pushOffPower).toBe(0.5);
  });

  it('caches viewport dimensions on attach/resize with zero per-frame clientWidth reads (PERF-CORE-01)', () => {
    let widthReads = 0;
    let currentWidth = 1000;
    const kb = new MockDomTarget();
    const ptr = new MockDomTarget();
    Object.defineProperty(ptr, 'clientWidth', {
      get() {
        widthReads++;
        return currentWidth;
      },
    });

    const input = new InputManager({ dragSensitivity: 1.0 });
    const frame = createInputFrameState();
    input.attach(kb, ptr);
    const readsAfterAttach = widthReads;
    expect(readsAfterAttach).toBeGreaterThan(0);

    // 10 frames of sampling must perform zero layout reads
    for (let i = 0; i < 10; i++) {
      input.sampleFrameInto(frame);
    }
    expect(widthReads).toBe(readsAfterAttach);

    // Resize updates cached viewport width cleanly
    currentWidth = 500;
    kb.dispatch('resize', {});
    expect(widthReads).toBeGreaterThan(readsAfterAttach);

    ptr.dispatch('pointerdown', { pointerId: 1, clientX: 100, clientY: 200, isPrimary: true });
    ptr.dispatch('pointermove', { pointerId: 1, clientX: 200, clientY: 200 });
    input.sampleFrameInto(frame);
    expect(frame.dragDelta).toBeCloseTo(100 / 500, 6);

    input.setViewportSize(250, 500);
    ptr.dispatch('pointermove', { pointerId: 1, clientX: 250, clientY: 200 });
    input.sampleFrameInto(frame);
    expect(frame.dragDelta).toBeCloseTo(50 / 250, 6);

    input.detach();
    expect(kb.listenerCount('resize')).toBe(0);
  });
});
