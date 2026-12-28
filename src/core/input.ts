import { clamp, positiveFiniteOr } from './math';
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
  readonly clientHeight?: number;
  readonly innerWidth?: number;
  readonly innerHeight?: number;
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
  readonly shiftKey?: boolean;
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

export const INPUT_IGNORE_ATTR = 'data-input-ignore';

const INTERACTIVE_UI_SELECTOR =
  `[${INPUT_IGNORE_ATTR}="true"], button, a, input, select, textarea, label, [role="button"], [role="switch"], [role="slider"]`;

interface TargetLike {
  readonly tagName?: unknown;
  readonly dataset?: { readonly inputIgnore?: string } | null;
  readonly parentElement?: unknown;
  getAttribute?(name: string): string | null;
  closest?(selector: string): unknown;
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
    if (
      (typeof el.getAttribute === 'function' && el.getAttribute(INPUT_IGNORE_ATTR) === 'true') ||
      el.dataset?.inputIgnore === 'true'
    ) {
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
  readonly pushOffPressed: boolean;
  readonly pushOffDir: number;
  readonly pushOffPower: number;
  readonly lastInputSource: 'none' | 'keyboard' | 'touch';
  readonly toggleBlizzardPressed: boolean;
  readonly toggleDebugPressed: boolean;
  readonly toggleProfilerPressed: boolean;
  readonly togglePausePressed: boolean;
  readonly toggleMutePressed: boolean;
  readonly hasSteered: boolean;
}

export interface MutableInputFrameState {
  steer: number;
  dragDelta: number;
  dragDeltaPx: number;
  brakeHeld: boolean;
  brakeAmount: number;
  pushOffPressed: boolean;
  pushOffDir: number;
  pushOffPower: number;
  lastInputSource: 'none' | 'keyboard' | 'touch';
  toggleBlizzardPressed: boolean;
  toggleDebugPressed: boolean;
  toggleProfilerPressed: boolean;
  togglePausePressed: boolean;
  toggleMutePressed: boolean;
  hasSteered: boolean;
}

export function createInputFrameState(): MutableInputFrameState {
  return {
    steer: 0,
    dragDelta: 0,
    dragDeltaPx: 0,
    brakeHeld: false,
    brakeAmount: 0,
    pushOffPressed: false,
    pushOffDir: 0,
    pushOffPower: 0.5,
    lastInputSource: 'none',
    toggleBlizzardPressed: false,
    toggleDebugPressed: false,
    toggleProfilerPressed: false,
    togglePausePressed: false,
    toggleMutePressed: false,
    hasSteered: false,
  };
}

export interface InputManagerOptions {
  readonly dragSensitivity?: number;
  readonly defaultViewportWidthPx?: number;
  readonly defaultViewportHeightPx?: number;
  readonly maxSwipeConeRad?: number;
  readonly nowMs?: () => number;
  readonly tilt?: TiltInputOptions;
}

const DEFAULT_MAX_SWIPE_CONE_RAD = (35 * Math.PI) / 180;
const MIN_PUSH_OFF_SWIPE_PX = 28;
const MAX_PUSH_OFF_SWIPE_MS = 650;
const MIN_SWIPE_FORWARD_RATIO = -0.25;
const MIN_SWIPE_NORM_SPEED = 0.45;
const MAX_SWIPE_NORM_SPEED = 4.2;
const KEYBOARD_STEER_SCALE = 0.5;
const TILT_STEER_ACTIVITY_THRESHOLD = 0.08;

interface ActivePointerTrack {
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  startTimeMs: number;
  wasMultiTouch: boolean;
  pointerType: string;
}

/**
 * Headless-capable keyboard, pointer, and touch input manager.
 * Supports injectable DOM targets via attach()/detach() or direct synthetic event handlers in tests.
 */
export class InputManager {
  private readonly dragSensitivity: number;
  private readonly defaultViewportWidthPx: number;
  private readonly defaultViewportHeightPx: number;
  private readonly maxSwipeConeRad: number;
  private readonly nowMs: () => number;

  private viewportWidthPx: number;
  private viewportHeightPx: number;
  private resizeObserver: ResizeObserver | null = null;

  private keyboardTarget: InputEventTarget | null = null;
  private pointerTarget: InputEventTarget | null = null;

  private leftHeld = false;
  private rightHeld = false;
  private brakeHeld = false;
  private touchBrakeHeld = false;

  private pendingPushOff = false;
  private pendingPushOffDir = 0;
  private pendingPushOffPower = 0.5;
  private lastInputSource: 'none' | 'keyboard' | 'touch' = 'none';
  private pendingBlizzardToggle = false;
  private pendingDebugToggle = false;
  private pendingProfilerToggle = false;
  private pendingPauseToggle = false;
  private pendingMuteToggle = false;
  private accumulatedDragPx = 0;
  private pendingSteerActivity = false;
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
  private readonly onResizeListener = (): void => {
    this.refreshViewportSize();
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
    this.defaultViewportWidthPx = positiveFiniteOr(options.defaultViewportWidthPx, 800);
    this.defaultViewportHeightPx = positiveFiniteOr(options.defaultViewportHeightPx, 800);
    this.viewportWidthPx = this.defaultViewportWidthPx;
    this.viewportHeightPx = this.defaultViewportHeightPx;
    this.maxSwipeConeRad = options.maxSwipeConeRad ?? DEFAULT_MAX_SWIPE_CONE_RAD;
    this.nowMs =
      options.nowMs ??
      (typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? () => performance.now()
        : () => Date.now());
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

  get tiltPermissionGestureBlocked(): boolean {
    return this.tilt.lastPermissionWasGestureError;
  }

  enableTilt(): Promise<TiltControlStatus> {
    return this.tilt.enable();
  }

  disableTilt(): void {
    this.tilt.disable();
  }

  resetHasSteered(): void {
    this._hasSteered = false;
    this.pendingSteerActivity = false;
  }

  setViewportSize(widthPx: number, heightPx: number): void {
    this.viewportWidthPx = positiveFiniteOr(widthPx, this.viewportWidthPx);
    this.viewportHeightPx = positiveFiniteOr(heightPx, this.viewportHeightPx);
  }

  refreshViewportSize(): void {
    this.viewportWidthPx = this.readViewportWidthFromTargets();
    this.viewportHeightPx = this.readViewportHeightFromTargets();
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
    keyboardTarget.addEventListener('resize', this.onResizeListener);

    this.refreshViewportSize();
    const ResizeObserverCtor = (globalThis as { ResizeObserver?: typeof ResizeObserver })
      .ResizeObserver;
    if (
      typeof ResizeObserverCtor === 'function' &&
      (pointerTarget as { nodeType?: unknown }).nodeType === 1
    ) {
      this.resizeObserver = new ResizeObserverCtor((entries) => {
        const rect = entries[0]?.contentRect;
        if (rect && rect.width > 0 && rect.height > 0) {
          this.setViewportSize(rect.width, rect.height);
        } else {
          this.refreshViewportSize();
        }
      });
      this.resizeObserver.observe(pointerTarget as unknown as Element);
    }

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
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (prevKeyboardTarget) {
      prevKeyboardTarget.removeEventListener('keydown', this.onKeyDownListener);
      prevKeyboardTarget.removeEventListener('keyup', this.onKeyUpListener);
      prevKeyboardTarget.removeEventListener('blur', this.onBlurListener);
      prevKeyboardTarget.removeEventListener('resize', this.onResizeListener);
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
    this.viewportWidthPx = this.defaultViewportWidthPx;
    this.viewportHeightPx = this.defaultViewportHeightPx;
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
    this.pendingPushOff = false;
    this.pendingPushOffDir = 0;
    this.pendingPushOffPower = 0.5;
    this.pendingBlizzardToggle = false;
    this.pendingDebugToggle = false;
    this.pendingProfilerToggle = false;
    this.pendingPauseToggle = false;
    this.pendingMuteToggle = false;
    this.accumulatedDragPx = 0;
    this.pendingSteerActivity = false;
  }

  handleKeyDown(event: KeyboardInputEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    if (isEditableKeyboardTarget(event.target)) {
      return;
    }
    const id = this.normalizeKeyIdentifier(event);
    switch (id) {
      case 'pushOff':
        if (isInteractiveUiTarget(event.target)) {
          return;
        }
        this.lastInputSource = 'keyboard';
        if (!event.repeat) {
          this.pendingPushOff = true;
          this.pendingPushOffDir = 0;
          this.pendingPushOffPower = 0.5;
        }
        event.preventDefault?.();
        break;
      case 'left':
        this.lastInputSource = 'keyboard';
        this.leftHeld = true;
        this.pendingSteerActivity = true;
        event.preventDefault?.();
        break;
      case 'right':
        this.lastInputSource = 'keyboard';
        this.rightHeld = true;
        this.pendingSteerActivity = true;
        event.preventDefault?.();
        break;
      case 'brake':
        this.lastInputSource = 'keyboard';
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
      case 'mute':
        if (!event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) {
          this.pendingMuteToggle = true;
        }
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
      event.clientY,
      Boolean(event.isPrimary),
      event.pointerType ?? 'touch',
    );
  }

  handlePointerMove(event: PointerInputEvent): void {
    if (this.activeInputMode !== 'pointer') return;
    this.moveTrack(event.pointerId ?? 0, event.clientX, event.clientY);
  }

  handlePointerUp(event: PointerInputEvent): void {
    if (this.activeInputMode !== 'pointer') return;
    this.releaseTrack(event.pointerId ?? 0, false);
  }

  handlePointerCancel(event: PointerInputEvent): void {
    if (this.activeInputMode !== 'pointer') return;
    this.releaseTrack(event.pointerId ?? 0, true);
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
        t.clientY,
        i === 0 && this.primaryPointerId === null,
        'touch',
      );
    }
  }

  handleTouchMove(event: TouchInputEvent): void {
    if (this.activeInputMode !== 'touch') return;
    const list = event.changedTouches ?? event.touches;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (!t) continue;
      this.moveTrack(t.identifier, t.clientX, t.clientY);
    }
  }

  handleTouchEnd(event: TouchInputEvent): void {
    if (this.activeInputMode !== 'touch') return;
    const list = event.changedTouches ?? event.touches;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (!t) continue;
      this.releaseTrack(t.identifier, false);
    }
  }

  handleTouchCancel(event: TouchInputEvent): void {
    if (this.activeInputMode !== 'touch') return;
    const list = event.changedTouches ?? event.touches;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (!t) continue;
      this.releaseTrack(t.identifier, true);
    }
  }

  private beginTrack(
    trackId: number,
    clientX: number,
    clientY: number,
    isPrimary: boolean,
    pointerType: string,
  ): void {
    let track = this.activePointers.get(trackId);
    if (!track) {
      track = this.pointerTrackPool.pop() ?? {
        startX: 0,
        startY: 0,
        lastX: 0,
        lastY: 0,
        startTimeMs: 0,
        wasMultiTouch: false,
        pointerType: 'touch',
      };
      this.activePointers.set(trackId, track);
    }

    const isMulti = this.activePointers.size >= 2;
    track.startX = clientX;
    track.startY = clientY;
    track.lastX = clientX;
    track.lastY = clientY;
    track.startTimeMs = this.nowMs();
    track.wasMultiTouch = isMulti;
    track.pointerType = pointerType;

    if (isMulti) {
      for (const existing of this.activePointers.values()) {
        existing.wasMultiTouch = true;
      }
    }
    this.lastInputSource = 'touch';

    if (this.primaryPointerId === null || isPrimary) {
      this.primaryPointerId = trackId;
    }
    this.touchBrakeHeld = this.activePointers.size >= 2;
  }

  private moveTrack(trackId: number, clientX: number, clientY: number): void {
    const track = this.activePointers.get(trackId);
    if (!track) return;

    const dx = clientX - track.lastX;
    track.lastX = clientX;
    track.lastY = clientY;

    if (trackId === this.primaryPointerId) {
      this.accumulatedDragPx += dx;
      if (!this.tilt.isActivelySteering && Math.abs(clientX - track.startX) >= 4) {
        this.pendingSteerActivity = true;
      }
    }
  }

  private releaseTrack(trackId: number, cancelled: boolean): void {
    const track = this.activePointers.get(trackId);
    if (!track) return;

    if (!cancelled && !track.wasMultiTouch && trackId === this.primaryPointerId) {
      const totalDx = track.lastX - track.startX;
      const totalDy = track.lastY - track.startY;
      const distPx = Math.hypot(totalDx, totalDy);
      const elapsedMs = this.nowMs() - track.startTimeMs;
      const forwardDy = -totalDy;

      if (
        distPx >= MIN_PUSH_OFF_SWIPE_PX &&
        elapsedMs <= MAX_PUSH_OFF_SWIPE_MS &&
        forwardDy >= MIN_SWIPE_FORWARD_RATIO * distPx
      ) {
        const rawAngleRad =
          forwardDy > 0
            ? Math.atan2(totalDx, forwardDy)
            : totalDx >= 0
              ? Math.PI * 0.5
              : -Math.PI * 0.5;
        const dir = clamp(rawAngleRad / this.maxSwipeConeRad, -1, 1);
        const refSpan = Math.max(320, Math.min(this.getViewportWidth(), this.getViewportHeight()));
        let power = 0.5;
        if (elapsedMs > 0) {
          const effectiveSec = Math.max(0.04, elapsedMs / 1000);
          const normSpeed = distPx / refSpan / effectiveSec;
          power = clamp(
            (normSpeed - MIN_SWIPE_NORM_SPEED) / (MAX_SWIPE_NORM_SPEED - MIN_SWIPE_NORM_SPEED),
            0,
            1,
          );
        }
        this.pendingPushOff = true;
        this.pendingPushOffDir = dir;
        this.pendingPushOffPower = power;
      }
    }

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
    const keySteer = ((this.rightHeld ? 1 : 0) - (this.leftHeld ? 1 : 0)) * KEYBOARD_STEER_SCALE;
    const tiltSteer = this.tilt.sampleSteer();
    const tiltActive = this.tilt.isActivelySteering;
    const steer = keySteer !== 0 ? keySteer : tiltActive ? tiltSteer : 0;
    if (
      recordTiltSteer &&
      (this.pendingSteerActivity ||
        keySteer !== 0 ||
        (tiltActive && Math.abs(tiltSteer) >= TILT_STEER_ACTIVITY_THRESHOLD))
    ) {
      this._hasSteered = true;
    }
    this.pendingSteerActivity = false;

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
    out.pushOffPressed = this.pendingPushOff;
    out.pushOffDir = this.pendingPushOffDir;
    out.pushOffPower = this.pendingPushOffPower;
    out.lastInputSource = this.lastInputSource;
    out.toggleBlizzardPressed = this.pendingBlizzardToggle;
    out.toggleDebugPressed = this.pendingDebugToggle;
    out.toggleProfilerPressed = this.pendingProfilerToggle;
    out.togglePausePressed = this.pendingPauseToggle;
    out.toggleMutePressed = this.pendingMuteToggle;
    out.hasSteered = this._hasSteered;

    this.accumulatedDragPx = 0;
    this.pendingPushOff = false;
    this.pendingPushOffDir = 0;
    this.pendingPushOffPower = 0.5;
    this.pendingBlizzardToggle = false;
    this.pendingDebugToggle = false;
    this.pendingProfilerToggle = false;
    this.pendingPauseToggle = false;
    this.pendingMuteToggle = false;

    return out;
  }

  private getViewportWidth(): number {
    return this.viewportWidthPx;
  }

  private getViewportHeight(): number {
    return this.viewportHeightPx;
  }

  private readViewportWidthFromTargets(): number {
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

  private readViewportHeightFromTargets(): number {
    if (this.pointerTarget?.clientHeight && this.pointerTarget.clientHeight > 0) {
      return this.pointerTarget.clientHeight;
    }
    if (this.pointerTarget?.innerHeight && this.pointerTarget.innerHeight > 0) {
      return this.pointerTarget.innerHeight;
    }
    if (this.keyboardTarget?.clientHeight && this.keyboardTarget.clientHeight > 0) {
      return this.keyboardTarget.clientHeight;
    }
    if (this.keyboardTarget?.innerHeight && this.keyboardTarget.innerHeight > 0) {
      return this.keyboardTarget.innerHeight;
    }
    return this.defaultViewportHeightPx;
  }

  private normalizeKeyIdentifier(
    event: KeyboardInputEvent,
  ):
    | 'pushOff'
    | 'left'
    | 'right'
    | 'brake'
    | 'blizzard'
    | 'debug'
    | 'profiler'
    | 'pause'
    | 'mute'
    | null {
    const code = event.code;
    if (code) {
      switch (code) {
        case 'Space':
        case 'Enter':
        case 'KeyW':
        case 'ArrowUp':
          return 'pushOff';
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
        case 'KeyM':
          return 'mute';
        default:
          break;
      }
    }

    const key = event.key?.toLowerCase();
    switch (key) {
      case ' ':
      case 'enter':
      case 'w':
      case 'arrowup':
        return 'pushOff';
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
      case 'm':
        return 'mute';
      default:
        return null;
    }
  }
}
