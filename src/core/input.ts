import {
  TiltInputController,
  type DeviceMotionInputEvent,
  type DeviceOrientationInputEvent,
  type TiltControlStatus,
  type TiltInputOptions,
  type TiltPermissionHost,
} from './tiltInput';

export type {
  DeviceMotionAccelerationLike,
  DeviceMotionInputEvent,
  DeviceOrientationInputEvent,
  ScreenOrientationDeg,
  TiltControlStatus,
  TiltInputOptions,
  TiltPermissionHost,
} from './tiltInput';

export interface InputEventTarget {
  addEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void;
  removeEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void;
  readonly clientWidth?: number;
  readonly innerWidth?: number;
}

export interface KeyboardInputTargetLike {
  readonly tagName?: string;
  readonly isContentEditable?: boolean;
}

export interface KeyboardInputEvent {
  readonly code?: string;
  readonly key?: string;
  readonly repeat?: boolean;
  readonly target?: KeyboardInputTargetLike | null;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  preventDefault?: () => void;
}

export function isEditableKeyboardTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const candidate = target as KeyboardInputTargetLike;
  if (candidate.isContentEditable === true) return true;
  const tag = typeof candidate.tagName === 'string' ? candidate.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
}

export interface PointerInputEvent {
  readonly pointerId?: number;
  readonly pointerType?: string;
  readonly button?: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly isPrimary?: boolean;
  readonly target?: unknown;
}

export interface TouchPointLike {
  readonly identifier: number;
  readonly clientX: number;
  readonly clientY: number;
}

export interface TouchInputEvent {
  readonly touches: {
    readonly length: number;
    [index: number]: TouchPointLike | undefined;
  };
  readonly changedTouches?: {
    readonly length: number;
    [index: number]: TouchPointLike | undefined;
  };
  readonly target?: unknown;
}

const INTERACTIVE_UI_SELECTOR =
  '.sg-dev-dock, .sg-sunset-track-wrap.sg-sunset-scrubbable, .sg-overlay, .sg-help-backdrop, button, a, input, select, textarea, label, [role="button"], [role="switch"], [role="slider"]';

const INTERACTIVE_UI_CLASSES = [
  'sg-dev-dock',
  'sg-dev-toggle',
  'sg-sunset-scrubbable',
  'sg-overlay',
  'sg-help-backdrop',
] as const;

interface TargetLike {
  readonly tagName?: unknown;
  readonly className?: unknown;
  readonly classList?: { contains?(token: string): boolean } | null;
  readonly parentElement?: unknown;
  getAttribute?(name: string): string | null;
  closest?(selector: string): unknown;
}

function hasAnyInteractiveClass(el: TargetLike): boolean {
  if (el.classList && typeof el.classList.contains === 'function') {
    for (let i = 0; i < INTERACTIVE_UI_CLASSES.length; i++) {
      if (el.classList.contains(INTERACTIVE_UI_CLASSES[i]!)) {
        return true;
      }
    }
  }
  if (typeof el.className === 'string' && el.className.length > 0) {
    const tokens = el.className.trim().split(/\s+/);
    for (let i = 0; i < INTERACTIVE_UI_CLASSES.length; i++) {
      if (tokens.includes(INTERACTIVE_UI_CLASSES[i]!)) {
        return true;
      }
    }
  }
  return false;
}

export function isInteractiveUiTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const candidate = target as TargetLike;
  if (typeof candidate.closest === 'function') {
    return Boolean(candidate.closest(INTERACTIVE_UI_SELECTOR));
  }

  let current: unknown = candidate;
  for (let hop = 0; hop < 12 && current && typeof current === 'object'; hop++) {
    const el = current as TargetLike;
    const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
    if (
      tag === 'BUTTON' ||
      tag === 'A' ||
      tag === 'INPUT' ||
      tag === 'SELECT' ||
      tag === 'TEXTAREA' ||
      tag === 'LABEL'
    ) {
      return true;
    }
    const role = typeof el.getAttribute === 'function' ? el.getAttribute('role') : null;
    if (role === 'button' || role === 'switch' || role === 'slider') {
      return true;
    }
    if (hasAnyInteractiveClass(el)) {
      return true;
    }
    current = el.parentElement;
  }

  return false;
}

export interface InputFrameState {
  readonly steer: number;
  readonly dragDelta: number;
  readonly dragDeltaPx: number;
  readonly brakeHeld: boolean;
  readonly brakeAmount: number;
  readonly toggleBlizzardPressed: boolean;
  readonly toggleDebugPressed: boolean;
  readonly toggleProfilerPressed: boolean;
  readonly togglePausePressed: boolean;
  readonly hasSteered: boolean;
}

export interface MutableInputFrameState {
  steer: number;
  dragDelta: number;
  dragDeltaPx: number;
  brakeHeld: boolean;
  brakeAmount: number;
  toggleBlizzardPressed: boolean;
  toggleDebugPressed: boolean;
  toggleProfilerPressed: boolean;
  togglePausePressed: boolean;
  hasSteered: boolean;
}

export function createInputFrameState(): MutableInputFrameState {
  return {
    steer: 0,
    dragDelta: 0,
    dragDeltaPx: 0,
    brakeHeld: false,
    brakeAmount: 0,
    toggleBlizzardPressed: false,
    toggleDebugPressed: false,
    toggleProfilerPressed: false,
    togglePausePressed: false,
    hasSteered: false,
  };
}

export interface InputManagerOptions {
  readonly dragSensitivity?: number;
  readonly defaultViewportWidthPx?: number;
  readonly nowMs?: () => number;
  readonly tilt?: TiltInputOptions;
}

interface ActivePointerTrack {
  startX: number;
  lastX: number;
}

/**
 * Headless-capable keyboard, pointer, and touch input manager.
 * Supports injectable DOM targets via attach()/detach() or direct synthetic event handlers in tests.
 */
export class InputManager {
  private readonly dragSensitivity: number;
  private readonly defaultViewportWidthPx: number;
  private readonly nowMs: () => number;

  private keyboardTarget: InputEventTarget | null = null;
  private pointerTarget: InputEventTarget | null = null;

  private leftHeld = false;
  private rightHeld = false;
  private brakeHeld = false;
  private touchBrakeHeld = false;

  private pendingBlizzardToggle = false;
  private pendingDebugToggle = false;
  private pendingProfilerToggle = false;
  private pendingPauseToggle = false;
  private accumulatedDragPx = 0;
  private _hasSteered = false;

  private activeInputMode: 'none' | 'pointer' | 'touch' = 'none';
  private primaryPointerId: number | null = null;
  private readonly activePointers = new Map<number, ActivePointerTrack>();
  private readonly pointerTrackPool: ActivePointerTrack[] = [];
  private readonly tilt: TiltInputController;

  private readonly onKeyDownListener = (ev: unknown): void => {
    this.handleKeyDown(ev as KeyboardInputEvent);
  };
  private readonly onKeyUpListener = (ev: unknown): void => {
    this.handleKeyUp(ev as KeyboardInputEvent);
  };
  private readonly onBlurListener = (): void => {
    this.resetHeldInputs();
  };
  private readonly onPointerDownListener = (ev: unknown): void => {
    this.handlePointerDown(ev as PointerInputEvent);
  };
  private readonly onPointerMoveListener = (ev: unknown): void => {
    this.handlePointerMove(ev as PointerInputEvent);
  };
  private readonly onPointerUpListener = (ev: unknown): void => {
    this.handlePointerUp(ev as PointerInputEvent);
  };
  private readonly onPointerCancelListener = (ev: unknown): void => {
    this.handlePointerCancel(ev as PointerInputEvent);
  };
  private readonly onTouchStartListener = (ev: unknown): void => {
    this.handleTouchStart(ev as TouchInputEvent);
  };
  private readonly onTouchMoveListener = (ev: unknown): void => {
    this.handleTouchMove(ev as TouchInputEvent);
  };
  private readonly onTouchEndListener = (ev: unknown): void => {
    this.handleTouchEnd(ev as TouchInputEvent);
  };
  private readonly onTouchCancelListener = (ev: unknown): void => {
    this.handleTouchCancel(ev as TouchInputEvent);
  };

  constructor(options: InputManagerOptions = {}) {
    this.dragSensitivity = options.dragSensitivity ?? 1.0;
    this.defaultViewportWidthPx = options.defaultViewportWidthPx ?? 800;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.tilt = new TiltInputController({
      ...options.tilt,
      nowMs: options.tilt?.nowMs ?? this.nowMs,
    });
  }

  get isAttached(): boolean {
    return this.keyboardTarget !== null || this.pointerTarget !== null;
  }

  get hasSteered(): boolean {
    return this._hasSteered;
  }

  get tiltEnabled(): boolean {
    return this.tilt.enabled;
  }

  get tiltStatus(): TiltControlStatus {
    return this.tilt.status;
  }

  get tiltRequiresPermission(): boolean {
    return this.tilt.requiresExplicitPermission;
  }

  enableTilt(): Promise<TiltControlStatus> {
    return this.tilt.enable();
  }

  disableTilt(): void {
    this.tilt.disable();
  }

  resetHasSteered(): void {
    this._hasSteered = false;
  }

  handleDeviceOrientation(event: DeviceOrientationInputEvent): void {
    this.tilt.handleDeviceOrientation(event);
  }

  handleDeviceMotion(event: DeviceMotionInputEvent): void {
    this.tilt.handleDeviceMotion(event);
  }

  /**
   * Attaches DOM listeners to injectable targets (e.g., window + canvas).
   * Safe to omit in headless tests and drive via handleKeyDown/handlePointer* instead.
   */
  attach(
    keyboardTarget: InputEventTarget,
    pointerTarget: InputEventTarget = keyboardTarget,
    sensorHost: TiltPermissionHost = keyboardTarget as unknown as TiltPermissionHost,
  ): void {
    this.detach();
    this.keyboardTarget = keyboardTarget;
    this.pointerTarget = pointerTarget;
    this.tilt.attach(sensorHost);

    keyboardTarget.addEventListener('keydown', this.onKeyDownListener);
    keyboardTarget.addEventListener('keyup', this.onKeyUpListener);
    keyboardTarget.addEventListener('blur', this.onBlurListener);

    pointerTarget.addEventListener('pointerdown', this.onPointerDownListener);
    pointerTarget.addEventListener('pointermove', this.onPointerMoveListener);
    pointerTarget.addEventListener('pointerup', this.onPointerUpListener);
    pointerTarget.addEventListener('pointercancel', this.onPointerCancelListener);
    pointerTarget.addEventListener('touchstart', this.onTouchStartListener, { passive: true });
    pointerTarget.addEventListener('touchmove', this.onTouchMoveListener, { passive: true });
    pointerTarget.addEventListener('touchend', this.onTouchEndListener, { passive: true });
    pointerTarget.addEventListener('touchcancel', this.onTouchCancelListener, { passive: true });

    if (keyboardTarget !== pointerTarget) {
      keyboardTarget.addEventListener('pointerup', this.onPointerUpListener);
      keyboardTarget.addEventListener('pointercancel', this.onPointerCancelListener);
      keyboardTarget.addEventListener('touchend', this.onTouchEndListener, { passive: true });
      keyboardTarget.addEventListener('touchcancel', this.onTouchCancelListener, { passive: true });
    }
  }

  detach(): void {
    const prevKeyboardTarget = this.keyboardTarget;
    const prevPointerTarget = this.pointerTarget;
    this.tilt.detach();
    if (prevKeyboardTarget) {
      prevKeyboardTarget.removeEventListener('keydown', this.onKeyDownListener);
      prevKeyboardTarget.removeEventListener('keyup', this.onKeyUpListener);
      prevKeyboardTarget.removeEventListener('blur', this.onBlurListener);
      if (prevKeyboardTarget !== prevPointerTarget) {
        prevKeyboardTarget.removeEventListener('pointerup', this.onPointerUpListener);
        prevKeyboardTarget.removeEventListener('pointercancel', this.onPointerCancelListener);
        prevKeyboardTarget.removeEventListener('touchend', this.onTouchEndListener);
        prevKeyboardTarget.removeEventListener('touchcancel', this.onTouchCancelListener);
      }
      this.keyboardTarget = null;
    }
    if (prevPointerTarget) {
      prevPointerTarget.removeEventListener('pointerdown', this.onPointerDownListener);
      prevPointerTarget.removeEventListener('pointermove', this.onPointerMoveListener);
      prevPointerTarget.removeEventListener('pointerup', this.onPointerUpListener);
      prevPointerTarget.removeEventListener('pointercancel', this.onPointerCancelListener);
      prevPointerTarget.removeEventListener('touchstart', this.onTouchStartListener);
      prevPointerTarget.removeEventListener('touchmove', this.onTouchMoveListener);
      prevPointerTarget.removeEventListener('touchend', this.onTouchEndListener);
      prevPointerTarget.removeEventListener('touchcancel', this.onTouchCancelListener);
      this.pointerTarget = null;
    }
    this.resetAll();
  }

  resetHeldInputs(): void {
    this.leftHeld = false;
    this.rightHeld = false;
    this.brakeHeld = false;
    this.touchBrakeHeld = false;
    this.activeInputMode = 'none';
    this.primaryPointerId = null;
    for (const track of this.activePointers.values()) {
      this.pointerTrackPool.push(track);
    }
    this.activePointers.clear();
    this.tilt.resetForTransition();
  }

  resetAll(): void {
    this.resetHeldInputs();
    this.pendingBlizzardToggle = false;
    this.pendingDebugToggle = false;
    this.pendingProfilerToggle = false;
    this.pendingPauseToggle = false;
    this.accumulatedDragPx = 0;
  }

  handleKeyDown(event: KeyboardInputEvent): void {
    if (isEditableKeyboardTarget(event.target)) {
      return;
    }
    const id = this.normalizeKeyIdentifier(event);
    switch (id) {
      case 'left':
        this.leftHeld = true;
        this._hasSteered = true;
        event.preventDefault?.();
        break;
      case 'right':
        this.rightHeld = true;
        this._hasSteered = true;
        event.preventDefault?.();
        break;
      case 'brake':
        this.brakeHeld = true;
        event.preventDefault?.();
        break;
      case 'blizzard':
        if (!event.repeat) this.pendingBlizzardToggle = true;
        break;
      case 'debug':
        if (!event.repeat) this.pendingDebugToggle = true;
        break;
      case 'profiler':
        if (!event.repeat) this.pendingProfilerToggle = true;
        break;
      case 'pause':
        if (!event.repeat) this.pendingPauseToggle = true;
        break;
      default:
        break;
    }
  }

  handleKeyUp(event: KeyboardInputEvent): void {
    const id = this.normalizeKeyIdentifier(event);
    switch (id) {
      case 'left':
        this.leftHeld = false;
        break;
      case 'right':
        this.rightHeld = false;
        break;
      case 'brake':
        this.brakeHeld = false;
        break;
      default:
        break;
    }
  }

  handlePointerDown(event: PointerInputEvent): void {
    if (typeof event.button === 'number' && event.button !== 0) return;
    if (isInteractiveUiTarget(event.target)) return;
    if (this.activeInputMode === 'touch') return;
    this.activeInputMode = 'pointer';
    this.beginTrack(
      event.pointerId ?? 0,
      event.clientX,
      Boolean(event.isPrimary),
    );
  }

  handlePointerMove(event: PointerInputEvent): void {
    if (this.activeInputMode !== 'pointer') return;
    this.moveTrack(event.pointerId ?? 0, event.clientX);
  }

  handlePointerUp(event: PointerInputEvent): void {
    if (this.activeInputMode !== 'pointer') return;
    this.releaseTrack(event.pointerId ?? 0);
  }

  handlePointerCancel(event: PointerInputEvent): void {
    if (this.activeInputMode !== 'pointer') return;
    this.releaseTrack(event.pointerId ?? 0);
  }

  handleTouchStart(event: TouchInputEvent): void {
    if (isInteractiveUiTarget(event.target)) return;
    if (this.activeInputMode === 'pointer') return;
    const list = event.changedTouches ?? event.touches;
    if (list.length === 0) return;
    this.activeInputMode = 'touch';
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (!t) continue;
      this.beginTrack(
        t.identifier,
        t.clientX,
        i === 0 && this.primaryPointerId === null,
      );
    }
  }

  handleTouchMove(event: TouchInputEvent): void {
    if (this.activeInputMode !== 'touch') return;
    const list = event.changedTouches ?? event.touches;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (!t) continue;
      this.moveTrack(t.identifier, t.clientX);
    }
  }

  handleTouchEnd(event: TouchInputEvent): void {
    if (this.activeInputMode !== 'touch') return;
    const list = event.changedTouches ?? event.touches;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (!t) continue;
      this.releaseTrack(t.identifier);
    }
  }

  handleTouchCancel(event: TouchInputEvent): void {
    if (this.activeInputMode !== 'touch') return;
    const list = event.changedTouches ?? event.touches;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (!t) continue;
      this.releaseTrack(t.identifier);
    }
  }

  private beginTrack(trackId: number, clientX: number, isPrimary: boolean): void {
    let track = this.activePointers.get(trackId);
    if (!track) {
      track = this.pointerTrackPool.pop() ?? {
        startX: 0,
        lastX: 0,
      };
      this.activePointers.set(trackId, track);
    }

    track.startX = clientX;
    track.lastX = clientX;

    if (this.primaryPointerId === null || isPrimary) {
      this.primaryPointerId = trackId;
    }
    this.touchBrakeHeld = this.activePointers.size >= 2;
  }

  private moveTrack(trackId: number, clientX: number): void {
    const track = this.activePointers.get(trackId);
    if (!track) return;

    const dx = clientX - track.lastX;
    track.lastX = clientX;

    if (trackId === this.primaryPointerId) {
      this.accumulatedDragPx += dx;
      if (!this.tilt.isActivelySteering && Math.abs(clientX - track.startX) >= 4) {
        this._hasSteered = true;
      }
    }
  }

  private releaseTrack(trackId: number): void {
    const track = this.activePointers.get(trackId);
    if (!track) return;
    this.activePointers.delete(trackId);
    this.pointerTrackPool.push(track);
    if (trackId === this.primaryPointerId) {
      const next = this.activePointers.keys().next();
      this.primaryPointerId = next.done ? null : next.value;
    }
    this.touchBrakeHeld = this.activePointers.size >= 2;
    if (this.activePointers.size === 0) {
      this.activeInputMode = 'none';
    }
  }

  /**
   * Writes current held state and consumes edge-triggered actions + drag deltas into `out`.
   * Zero-allocation when `out` is reused across frames.
   * Pass `recordTiltSteer = false` while paused or in menus so idle tilting does not dismiss
   * the onboarding hint before the run starts.
   */
  sampleFrameInto(out: MutableInputFrameState, recordTiltSteer = true): InputFrameState {
    const keySteer = (this.rightHeld ? 1 : 0) - (this.leftHeld ? 1 : 0);
    const tiltSteer = this.tilt.sampleSteer();
    const tiltActive = this.tilt.isActivelySteering;
    const steer = keySteer !== 0 ? keySteer : tiltActive ? tiltSteer : 0;
    if (recordTiltSteer && tiltActive && Math.abs(tiltSteer) >= 0.12) {
      this._hasSteered = true;
    }

    const screenBrakeHeld = tiltActive
      ? this.activePointers.size >= 1
      : this.touchBrakeHeld;
    const digitalBrake = this.brakeHeld || screenBrakeHeld;
    const brakeAmount = digitalBrake ? 1 : 0;

    const width = this.getViewportWidth();
    // Suppress accidental horizontal touch-drag jitter while live tilt steering is active;
    // touching and holding anywhere on the playfield brakes in tilt mode.
    const dragPx = tiltActive ? 0 : this.accumulatedDragPx;
    const dragNorm = (dragPx / Math.max(1, width)) * this.dragSensitivity;

    out.steer = steer;
    out.dragDelta = dragNorm;
    out.dragDeltaPx = dragPx;
    out.brakeAmount = brakeAmount;
    out.brakeHeld = brakeAmount > 0.08;
    out.toggleBlizzardPressed = this.pendingBlizzardToggle;
    out.toggleDebugPressed = this.pendingDebugToggle;
    out.toggleProfilerPressed = this.pendingProfilerToggle;
    out.togglePausePressed = this.pendingPauseToggle;
    out.hasSteered = this._hasSteered;

    this.accumulatedDragPx = 0;
    this.pendingBlizzardToggle = false;
    this.pendingDebugToggle = false;
    this.pendingProfilerToggle = false;
    this.pendingPauseToggle = false;

    return out;
  }

  private getViewportWidth(): number {
    if (this.pointerTarget?.clientWidth && this.pointerTarget.clientWidth > 0) {
      return this.pointerTarget.clientWidth;
    }
    if (this.pointerTarget?.innerWidth && this.pointerTarget.innerWidth > 0) {
      return this.pointerTarget.innerWidth;
    }
    if (this.keyboardTarget?.clientWidth && this.keyboardTarget.clientWidth > 0) {
      return this.keyboardTarget.clientWidth;
    }
    if (this.keyboardTarget?.innerWidth && this.keyboardTarget.innerWidth > 0) {
      return this.keyboardTarget.innerWidth;
    }
    return this.defaultViewportWidthPx;
  }

  private normalizeKeyIdentifier(
    event: KeyboardInputEvent,
  ): 'left' | 'right' | 'brake' | 'blizzard' | 'debug' | 'profiler' | 'pause' | null {
    const code = event.code;
    if (code) {
      switch (code) {
        case 'KeyA':
        case 'ArrowLeft':
          return 'left';
        case 'KeyD':
        case 'ArrowRight':
          return 'right';
        case 'KeyS':
        case 'ArrowDown':
          return 'brake';
        case 'KeyB':
          return 'blizzard';
        case 'KeyG':
          return 'debug';
        case 'KeyP':
          return 'profiler';
        case 'Escape':
          return 'pause';
        default:
          break;
      }
    }

    const key = event.key?.toLowerCase();
    switch (key) {
      case 'a':
      case 'arrowleft':
        return 'left';
      case 'd':
      case 'arrowright':
        return 'right';
      case 's':
      case 'arrowdown':
        return 'brake';
      case 'b':
        return 'blizzard';
      case 'g':
        return 'debug';
      case 'p':
        return 'profiler';
      case 'escape':
        return 'pause';
      default:
        return null;
    }
  }
}
