import { isEditableKeyboardTarget, isInteractiveUiTarget } from './core/input';
import { clamp } from './core/math';
import type { ReadonlySimState } from './sim/contracts';

export interface InspectCameraRendererTarget {
  setCameraOverride(
    posX: number,
    posY: number,
    posZ: number,
    lookAtX: number,
    lookAtY: number,
    lookAtZ: number,
    fovDeg?: number,
  ): void;
  clearCameraOverride(): void;
}

export interface InspectPointerTarget {
  addEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void;
  removeEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void;
}

export interface InspectKeyboardTarget {
  addEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void;
  removeEventListener(type: string, listener: (event: unknown) => void, options?: unknown): void;
}

interface InspectPointerEventLike {
  readonly pointerId?: number;
  readonly button?: number;
  readonly clientX?: number;
  readonly clientY?: number;
  readonly shiftKey?: boolean;
  readonly target?: unknown;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

interface InspectWheelEventLike {
  readonly deltaY?: number;
  readonly target?: unknown;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

interface InspectKeyboardEventLike {
  readonly code?: string;
  readonly key?: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly target?: unknown;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

interface InspectGenericEventLike {
  readonly target?: unknown;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

interface ActivePointer {
  x: number;
  y: number;
  button: number;
  shift: boolean;
}

const MIN_DISTANCE_M = 1.5;
const MAX_DISTANCE_M = 160.0;
const MIN_ELEVATION_RAD = -1.48;
const MAX_ELEVATION_RAD = 1.48;
const ORBIT_SENSITIVITY_AZ = 0.0065;
const ORBIT_SENSITIVITY_EL = 0.0055;
const PAN_SCALE = 0.0018;
const WHEEL_ZOOM_SCALE = 0.0012;
const MIN_FLY_SPEED_MPS = 8.0;
const MAX_FLY_SPEED_MPS = 45.0;
const FAST_FLY_MULT = 2.5;
const MAX_FLY_DT_SEC = 0.1;

const KEY_FWD = 1 << 0;
const KEY_BACK = 1 << 1;
const KEY_LEFT = 1 << 2;
const KEY_RIGHT = 1 << 3;
const KEY_UP = 1 << 4;
const KEY_DOWN = 1 << 5;
const KEY_FAST = 1 << 6;
const MAX_POINTER_POOL_SIZE = 16;

const CAPTURE_LISTENER_OPTS = { capture: true } as const;
const CAPTURE_NON_PASSIVE_OPTS = { capture: true, passive: false } as const;

function resolveMoveBit(code: string | undefined, key: string | undefined): number {
  switch (code) {
    case 'KeyW':
    case 'ArrowUp':
      return KEY_FWD;
    case 'KeyS':
    case 'ArrowDown':
      return KEY_BACK;
    case 'KeyA':
    case 'ArrowLeft':
      return KEY_LEFT;
    case 'KeyD':
    case 'ArrowRight':
      return KEY_RIGHT;
    case 'KeyE':
      return KEY_UP;
    case 'KeyQ':
      return KEY_DOWN;
    case 'ShiftLeft':
    case 'ShiftRight':
      return KEY_FAST;
    default:
      break;
  }
  switch (key) {
    case 'w':
    case 'W':
    case 'ArrowUp':
      return KEY_FWD;
    case 's':
    case 'S':
    case 'ArrowDown':
      return KEY_BACK;
    case 'a':
    case 'A':
    case 'ArrowLeft':
      return KEY_LEFT;
    case 'd':
    case 'D':
    case 'ArrowRight':
      return KEY_RIGHT;
    case 'e':
    case 'E':
      return KEY_UP;
    case 'q':
    case 'Q':
      return KEY_DOWN;
    case 'Shift':
      return KEY_FAST;
    default:
      return 0;
  }
}

/**
 * Interactive free-maneuver QA inspect camera (orbit / pan / zoom / 2-finger pinch+pan / WASD+QE fly).
 * Anchors seamlessly to the live gameplay camera on `enter()` and preserves live FOV.
 * Zero Three.js imports, zero singletons, Node-safe, zero hot-loop heap allocations.
 */
export class QaInspectCamera {
  private active = false;
  private pointerTarget: InspectPointerTarget | null = null;
  private keyboardTarget: InspectKeyboardTarget | null = null;
  private readonly activePointers = new Map<number, ActivePointer>();
  private readonly pointerPool: ActivePointer[] = [];

  private lastPinchDist = 0;
  private lastPinchMidX = 0;
  private lastPinchMidY = 0;
  private hasLastPinchMid = false;
  private heldMoveBits = 0;

  private targetX = 0;
  private targetY = 0;
  private targetZ = 0;
  private azimuthRad = 0;
  private elevationRad = 0.25;
  private distanceM = 16;

  private lastWorldGeneration = -1;
  private lastRebaseCount = 0;
  private lastOriginOffsetX = 0;
  private lastOriginOffsetY = 0;
  private lastOriginOffsetZ = 0;

  private readonly poseScratch = {
    posX: 0,
    posY: 0,
    posZ: 0,
  };
  private readonly pinchScratch = {
    dist: 0,
    midX: 0,
    midY: 0,
    valid: false,
  };

  private readonly onPointerDown = (raw: unknown): void => {
    if (!this.active) return;
    const ev = raw as InspectPointerEventLike | undefined;
    if (!ev || isInteractiveUiTarget(ev.target)) return;
    ev.stopPropagation?.();
    const id = ev.pointerId ?? 0;
    const x = ev.clientX ?? 0;
    const y = ev.clientY ?? 0;
    let entry = this.activePointers.get(id);
    if (!entry) {
      entry = this.pointerPool.pop() ?? { x: 0, y: 0, button: 0, shift: false };
      this.activePointers.set(id, entry);
    }
    entry.x = x;
    entry.y = y;
    entry.button = ev.button ?? 0;
    entry.shift = Boolean(ev.shiftKey);
    if (this.activePointers.size >= 2) {
      this.measurePinchInto();
      this.lastPinchDist = this.pinchScratch.dist;
      this.lastPinchMidX = this.pinchScratch.midX;
      this.lastPinchMidY = this.pinchScratch.midY;
      this.hasLastPinchMid = this.pinchScratch.valid;
    } else {
      this.lastPinchDist = 0;
      this.hasLastPinchMid = false;
    }
  };

  private readonly onPointerMove = (raw: unknown): void => {
    if (!this.active) return;
    const ev = raw as InspectPointerEventLike | undefined;
    if (!ev) return;
    const id = ev.pointerId ?? 0;
    const entry = this.activePointers.get(id);
    if (!entry) {
      if (this.activePointers.size === 0 && isInteractiveUiTarget(ev.target)) return;
      if (this.activePointers.size > 0) ev.stopPropagation?.();
      return;
    }
    ev.stopPropagation?.();
    const x = ev.clientX ?? entry.x;
    const y = ev.clientY ?? entry.y;
    const dx = x - entry.x;
    const dy = y - entry.y;
    entry.x = x;
    entry.y = y;
    if (ev.shiftKey !== undefined) {
      entry.shift = ev.shiftKey;
    }

    if (this.activePointers.size >= 2) {
      this.measurePinchInto();
      const pinch = this.pinchScratch;
      if (pinch.valid) {
        if (pinch.dist > 4 && this.lastPinchDist > 4) {
          this.distanceM = clamp(
            this.distanceM * (this.lastPinchDist / pinch.dist),
            MIN_DISTANCE_M,
            MAX_DISTANCE_M,
          );
        }
        if (this.hasLastPinchMid) {
          this.pan(pinch.midX - this.lastPinchMidX, pinch.midY - this.lastPinchMidY);
        }
        this.lastPinchDist = pinch.dist;
        this.lastPinchMidX = pinch.midX;
        this.lastPinchMidY = pinch.midY;
        this.hasLastPinchMid = true;
      }
      return;
    }

    if (entry.button === 2 || entry.button === 1 || entry.shift) {
      this.pan(dx, dy);
    } else {
      this.orbit(dx, dy);
    }
  };

  private readonly onPointerUp = (raw: unknown): void => {
    if (!this.active) return;
    const ev = raw as InspectPointerEventLike | undefined;
    if (!ev) return;
    const id = ev.pointerId ?? 0;
    const entry = this.activePointers.get(id);
    if (!entry) return;
    ev.stopPropagation?.();
    this.activePointers.delete(id);
    if (this.pointerPool.length < MAX_POINTER_POOL_SIZE) {
      this.pointerPool.push(entry);
    }
    if (this.activePointers.size >= 2) {
      this.measurePinchInto();
      this.lastPinchDist = this.pinchScratch.dist;
      this.lastPinchMidX = this.pinchScratch.midX;
      this.lastPinchMidY = this.pinchScratch.midY;
      this.hasLastPinchMid = this.pinchScratch.valid;
    } else {
      this.lastPinchDist = 0;
      this.hasLastPinchMid = false;
    }
  };

  private readonly onWindowBlur = (): void => {
    this.clearInputs();
  };

  private readonly onWheel = (raw: unknown): void => {
    if (!this.active) return;
    const ev = raw as InspectWheelEventLike | undefined;
    if (!ev || isInteractiveUiTarget(ev.target)) return;
    ev.stopPropagation?.();
    ev.preventDefault?.();
    const deltaY = ev.deltaY ?? 0;
    if (Number.isFinite(deltaY) && deltaY !== 0) {
      this.distanceM = clamp(
        this.distanceM * Math.exp(deltaY * WHEEL_ZOOM_SCALE),
        MIN_DISTANCE_M,
        MAX_DISTANCE_M,
      );
    }
  };

  private readonly onContextMenu = (raw: unknown): void => {
    if (!this.active) return;
    const ev = raw as InspectGenericEventLike | undefined;
    if (!ev || isInteractiveUiTarget(ev.target)) return;
    ev.preventDefault?.();
    ev.stopPropagation?.();
  };

  private readonly onTouchBlock = (raw: unknown): void => {
    if (!this.active) return;
    const ev = raw as InspectGenericEventLike | undefined;
    if (!ev || isInteractiveUiTarget(ev.target)) return;
    ev.stopPropagation?.();
  };

  private readonly onTouchMoveBlock = (raw: unknown): void => {
    if (!this.active) return;
    const ev = raw as InspectGenericEventLike | undefined;
    if (!ev || isInteractiveUiTarget(ev.target)) return;
    ev.preventDefault?.();
    ev.stopPropagation?.();
  };

  private readonly onKeyDown = (raw: unknown): void => {
    if (!this.active) return;
    const ev = raw as InspectKeyboardEventLike | undefined;
    if (!ev || ev.ctrlKey || ev.metaKey || ev.altKey || isEditableKeyboardTarget(ev.target)) return;
    const bit = resolveMoveBit(ev.code, ev.key);
    if (bit === 0) return;
    this.heldMoveBits |= bit;
    if (bit !== KEY_FAST) {
      ev.preventDefault?.();
      ev.stopPropagation?.();
    }
  };

  private readonly onKeyUp = (raw: unknown): void => {
    const ev = raw as InspectKeyboardEventLike | undefined;
    if (!ev) return;
    const bit = resolveMoveBit(ev.code, ev.key);
    if (bit === 0 || (this.heldMoveBits & bit) === 0) return;
    this.heldMoveBits &= ~bit;
  };

  get isActive(): boolean {
    return this.active;
  }

  attach(
    pointerTarget: InspectPointerTarget,
    keyboardTarget?: InspectKeyboardTarget | null,
  ): void {
    this.detach();
    this.pointerTarget = pointerTarget;
    pointerTarget.addEventListener('pointerdown', this.onPointerDown, CAPTURE_LISTENER_OPTS);
    pointerTarget.addEventListener('pointermove', this.onPointerMove, CAPTURE_LISTENER_OPTS);
    pointerTarget.addEventListener('pointerup', this.onPointerUp, CAPTURE_LISTENER_OPTS);
    pointerTarget.addEventListener('pointercancel', this.onPointerUp, CAPTURE_LISTENER_OPTS);
    pointerTarget.addEventListener('wheel', this.onWheel, CAPTURE_NON_PASSIVE_OPTS);
    pointerTarget.addEventListener('contextmenu', this.onContextMenu, CAPTURE_LISTENER_OPTS);
    pointerTarget.addEventListener('touchstart', this.onTouchBlock, CAPTURE_LISTENER_OPTS);
    pointerTarget.addEventListener('touchmove', this.onTouchMoveBlock, CAPTURE_NON_PASSIVE_OPTS);
    pointerTarget.addEventListener('touchend', this.onTouchBlock, CAPTURE_LISTENER_OPTS);
    pointerTarget.addEventListener('touchcancel', this.onTouchBlock, CAPTURE_LISTENER_OPTS);

    if (keyboardTarget) {
      this.keyboardTarget = keyboardTarget;
      keyboardTarget.addEventListener('keydown', this.onKeyDown, CAPTURE_LISTENER_OPTS);
      keyboardTarget.addEventListener('keyup', this.onKeyUp, CAPTURE_LISTENER_OPTS);
      keyboardTarget.addEventListener('pointerup', this.onPointerUp, CAPTURE_LISTENER_OPTS);
      keyboardTarget.addEventListener('pointercancel', this.onPointerUp, CAPTURE_LISTENER_OPTS);
      keyboardTarget.addEventListener('blur', this.onWindowBlur, CAPTURE_LISTENER_OPTS);
    }
  }

  detach(): void {
    const p = this.pointerTarget;
    if (p) {
      p.removeEventListener('pointerdown', this.onPointerDown, CAPTURE_LISTENER_OPTS);
      p.removeEventListener('pointermove', this.onPointerMove, CAPTURE_LISTENER_OPTS);
      p.removeEventListener('pointerup', this.onPointerUp, CAPTURE_LISTENER_OPTS);
      p.removeEventListener('pointercancel', this.onPointerUp, CAPTURE_LISTENER_OPTS);
      p.removeEventListener('wheel', this.onWheel, CAPTURE_NON_PASSIVE_OPTS);
      p.removeEventListener('contextmenu', this.onContextMenu, CAPTURE_LISTENER_OPTS);
      p.removeEventListener('touchstart', this.onTouchBlock, CAPTURE_LISTENER_OPTS);
      p.removeEventListener('touchmove', this.onTouchMoveBlock, CAPTURE_NON_PASSIVE_OPTS);
      p.removeEventListener('touchend', this.onTouchBlock, CAPTURE_LISTENER_OPTS);
      p.removeEventListener('touchcancel', this.onTouchBlock, CAPTURE_LISTENER_OPTS);
      this.pointerTarget = null;
    }

    const k = this.keyboardTarget;
    if (k) {
      k.removeEventListener('keydown', this.onKeyDown, CAPTURE_LISTENER_OPTS);
      k.removeEventListener('keyup', this.onKeyUp, CAPTURE_LISTENER_OPTS);
      k.removeEventListener('pointerup', this.onPointerUp, CAPTURE_LISTENER_OPTS);
      k.removeEventListener('pointercancel', this.onPointerUp, CAPTURE_LISTENER_OPTS);
      k.removeEventListener('blur', this.onWindowBlur, CAPTURE_LISTENER_OPTS);
      this.keyboardTarget = null;
    }

    this.clearInputs();
    this.pointerPool.length = 0;
  }

  enter(simState: ReadonlySimState, renderer: InspectCameraRendererTarget): void {
    this.active = true;
    this.clearInputs();
    this.anchorToCurrentCamera(simState);
    this.recordSimTracking(simState);
    this.applyToRenderer(renderer);
  }

  exit(renderer: InspectCameraRendererTarget): void {
    if (!this.active) return;
    this.active = false;
    this.clearInputs();
    renderer.clearCameraOverride();
  }

  resetView(simState: ReadonlySimState, renderer: InspectCameraRendererTarget): void {
    if (!this.active) return;
    this.clearInputs();
    this.anchorToCurrentCamera(simState);
    this.recordSimTracking(simState);
    this.applyToRenderer(renderer);
  }

  clearInputs(): void {
    for (const entry of this.activePointers.values()) {
      this.pointerPool.push(entry);
    }
    this.activePointers.clear();
    this.lastPinchDist = 0;
    this.hasLastPinchMid = false;
    this.heldMoveBits = 0;
  }

  sync(
    simState: ReadonlySimState,
    renderer: InspectCameraRendererTarget,
    rawDtSec = 0,
  ): void {
    if (!this.active) return;

    if (simState.worldGeneration !== this.lastWorldGeneration) {
      this.anchorToCurrentCamera(simState);
      this.recordSimTracking(simState);
    } else if (simState.rebase.rebaseCount > this.lastRebaseCount) {
      const dx = simState.rebase.offsetX - this.lastOriginOffsetX;
      const dy = simState.rebase.offsetY - this.lastOriginOffsetY;
      const dz = simState.rebase.offsetZ - this.lastOriginOffsetZ;
      this.targetX -= dx;
      this.targetY -= dy;
      this.targetZ -= dz;
      this.recordSimTracking(simState);
    }

    if (this.heldMoveBits !== 0 && rawDtSec > 0 && Number.isFinite(rawDtSec)) {
      this.applyKeyboardFly(Math.min(rawDtSec, MAX_FLY_DT_SEC));
    }

    this.applyToRenderer(renderer);
  }

  private recordSimTracking(simState: ReadonlySimState): void {
    this.lastWorldGeneration = simState.worldGeneration;
    this.lastRebaseCount = simState.rebase.rebaseCount;
    this.lastOriginOffsetX = simState.rebase.offsetX;
    this.lastOriginOffsetY = simState.rebase.offsetY;
    this.lastOriginOffsetZ = simState.rebase.offsetZ;
  }

  private measurePinchInto(): void {
    let i = 0;
    let x0 = 0;
    let y0 = 0;
    let x1 = 0;
    let y1 = 0;
    for (const entry of this.activePointers.values()) {
      if (i === 0) {
        x0 = entry.x;
        y0 = entry.y;
      } else if (i === 1) {
        x1 = entry.x;
        y1 = entry.y;
        break;
      }
      i++;
    }
    const valid = i >= 1;
    this.pinchScratch.valid = valid;
    if (valid) {
      this.pinchScratch.dist = Math.hypot(x1 - x0, y1 - y0);
      this.pinchScratch.midX = 0.5 * (x0 + x1);
      this.pinchScratch.midY = 0.5 * (y0 + y1);
    } else {
      this.pinchScratch.dist = 0;
    }
  }

  private orbit(dx: number, dy: number): void {
    this.azimuthRad -= dx * ORBIT_SENSITIVITY_AZ;
    this.elevationRad = clamp(
      this.elevationRad + dy * ORBIT_SENSITIVITY_EL,
      MIN_ELEVATION_RAD,
      MAX_ELEVATION_RAD,
    );
  }

  private pan(dx: number, dy: number): void {
    const cosE = Math.cos(this.elevationRad);
    const sinE = Math.sin(this.elevationRad);
    const cosA = Math.cos(this.azimuthRad);
    const sinA = Math.sin(this.azimuthRad);

    // Camera-local right = (cosA, 0, -sinA), up = (-sinE*sinA, cosE, -sinE*cosA)
    const rX = cosA;
    const rZ = -sinA;
    const uX = -sinE * sinA;
    const uY = cosE;
    const uZ = -sinE * cosA;

    const scale = Math.max(this.distanceM, 6.0) * PAN_SCALE;
    const moveR = -dx * scale;
    const moveU = dy * scale;

    this.targetX += rX * moveR + uX * moveU;
    this.targetY += uY * moveU;
    this.targetZ += rZ * moveR + uZ * moveU;
  }

  private applyKeyboardFly(dt: number): void {
    const bits = this.heldMoveBits;
    const moveFwd = (bits & KEY_FWD ? 1 : 0) - (bits & KEY_BACK ? 1 : 0);
    const moveRight = (bits & KEY_RIGHT ? 1 : 0) - (bits & KEY_LEFT ? 1 : 0);
    const moveUp = (bits & KEY_UP ? 1 : 0) - (bits & KEY_DOWN ? 1 : 0);
    if (moveFwd === 0 && moveRight === 0 && moveUp === 0) return;

    const cosE = Math.cos(this.elevationRad);
    const sinE = Math.sin(this.elevationRad);
    const cosA = Math.cos(this.azimuthRad);
    const sinA = Math.sin(this.azimuthRad);

    // Forward into scene = -(camera offset direction)
    const fwdX = -cosE * sinA;
    const fwdY = -sinE;
    const fwdZ = -cosE * cosA;
    const rightX = cosA;
    const rightZ = -sinA;

    let vx = fwdX * moveFwd + rightX * moveRight;
    let vy = fwdY * moveFwd + moveUp;
    let vz = fwdZ * moveFwd + rightZ * moveRight;
    const len = Math.hypot(vx, vy, vz);
    if (len <= 1e-4) return;
    const speed =
      clamp(this.distanceM * 0.85, MIN_FLY_SPEED_MPS, MAX_FLY_SPEED_MPS) *
      (bits & KEY_FAST ? FAST_FLY_MULT : 1.0);
    const scale = (speed * dt) / len;
    vx *= scale;
    vy *= scale;
    vz *= scale;

    this.targetX += vx;
    this.targetY += vy;
    this.targetZ += vz;
  }

  private anchorToCurrentCamera(simState: ReadonlySimState): void {
    const cam = simState.currCamera;
    const dx = cam.posX - cam.lookAtX;
    const dy = cam.posY - cam.lookAtY;
    const dz = cam.posZ - cam.lookAtZ;
    const dist = Math.hypot(dx, dy, dz);

    if (Number.isFinite(dist) && dist >= 0.5) {
      this.targetX = cam.lookAtX;
      this.targetY = cam.lookAtY;
      this.targetZ = cam.lookAtZ;
      this.distanceM = clamp(dist, MIN_DISTANCE_M, MAX_DISTANCE_M);
      this.azimuthRad = Math.atan2(dx, dz);
      this.elevationRad = clamp(
        Math.asin(clamp(dy / dist, -1, 1)),
        MIN_ELEVATION_RAD,
        MAX_ELEVATION_RAD,
      );
      return;
    }

    const sk = simState.currSkier;
    this.targetX = sk.posX;
    this.targetY = sk.posY + 1.0;
    this.targetZ = sk.posZ;
    this.distanceM = 16;
    this.azimuthRad = sk.headingRad;
    this.elevationRad = 0.35;
  }

  private computePoseInto(): void {
    const cosE = Math.cos(this.elevationRad);
    const sinE = Math.sin(this.elevationRad);
    this.poseScratch.posX = this.targetX + cosE * Math.sin(this.azimuthRad) * this.distanceM;
    this.poseScratch.posY = this.targetY + sinE * this.distanceM;
    this.poseScratch.posZ = this.targetZ + cosE * Math.cos(this.azimuthRad) * this.distanceM;
  }

  private applyToRenderer(renderer: InspectCameraRendererTarget): void {
    this.computePoseInto();
    // Leave fovDeg undefined so the renderer preserves the exact live gameplay FOV.
    renderer.setCameraOverride(
      this.poseScratch.posX,
      this.poseScratch.posY,
      this.poseScratch.posZ,
      this.targetX,
      this.targetY,
      this.targetZ,
    );
  }
}
