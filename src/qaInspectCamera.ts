import { isInteractiveUiTarget } from './core/input';
import { clamp } from './core/math';
import type { ReadonlySimState } from './sim/contracts';
import type { QaCameraPresetId } from './ui/qaPresets';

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

const MIN_DISTANCE_M = 4.0;
const MAX_DISTANCE_M = 90.0;
const MIN_ELEVATION_RAD = -1.25;
const MAX_ELEVATION_RAD = 1.42;
const ORBIT_SENSITIVITY_AZ = 0.007;
const ORBIT_SENSITIVITY_EL = 0.006;
const PAN_SCALE = 0.0018;
const WHEEL_ZOOM_SCALE = 0.0012;

const CAPTURE_LISTENER_OPTS = { capture: true } as const;
const CAPTURE_NON_PASSIVE_OPTS = { capture: true, passive: false } as const;

interface SphericalPresetSpec {
  readonly lx: number;
  readonly ly: number;
  readonly lz: number;
  readonly azimuth: number;
  readonly elevation: number;
  readonly distance: number;
  readonly fovDeg: number;
}

const DECK_PRESET_SPECS: Readonly<Record<Exclude<QaCameraPresetId, 'chase'>, SphericalPresetSpec>> = {
  overview: {
    lx: 1.5,
    ly: -1.2,
    lz: 0,
    azimuth: 0.36,
    elevation: 0.58,
    distance: 34,
    fovDeg: 56,
  },
  side: {
    lx: 0,
    ly: -2.4,
    lz: 0,
    azimuth: 1.5,
    elevation: 0.16,
    distance: 20,
    fovDeg: 52,
  },
  abutment: {
    lx: 0.5,
    ly: -0.5,
    lz: -1.6, // offset from +hl
    azimuth: -0.45,
    elevation: 0.44,
    distance: 13.0,
    fovDeg: 46,
  },
  under: {
    lx: 0,
    ly: -2.0,
    lz: -1.0,
    azimuth: 1.05,
    elevation: -0.32,
    distance: 14.5,
    fovDeg: 54,
  },
};

const SKIER_FALLBACK_DISTANCES: Readonly<Record<Exclude<QaCameraPresetId, 'chase'>, number>> = {
  overview: 22,
  side: 14,
  abutment: 7,
  under: 10,
};

/**
 * Interactive deck-anchored orbit / pan / zoom inspection camera for QA viewing.
 * Zero Three.js imports, zero singletons, Node-safe, zero hot-loop heap allocations.
 */
export class QaInspectCamera {
  private preset: QaCameraPresetId = 'chase';
  private targetEl: InspectPointerTarget | null = null;
  private readonly activePointers = new Map<number, ActivePointer>();
  private readonly pointerPool: ActivePointer[] = [];
  private lastPinchDist = 0;

  private anchorYawRad = 0;
  private targetX = 0;
  private targetY = 0;
  private targetZ = 0;
  private azimuthRad = 0;
  private elevationRad = 0.2;
  private distanceM = 20;
  private fovDeg = 52;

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

  private readonly onPointerDown = (raw: unknown): void => {
    if (this.preset === 'chase') return;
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
    if (this.activePointers.size === 2) {
      this.lastPinchDist = this.measurePinchDistance();
    } else {
      this.lastPinchDist = 0;
    }
  };

  private readonly onPointerMove = (raw: unknown): void => {
    if (this.preset === 'chase') return;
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
      const dist = this.measurePinchDistance();
      if (dist > 4 && this.lastPinchDist > 4) {
        this.distanceM = clamp(
          this.distanceM * (this.lastPinchDist / dist),
          MIN_DISTANCE_M,
          MAX_DISTANCE_M,
        );
      }
      this.lastPinchDist = dist;
      return;
    }

    if (entry.button === 2 || entry.button === 1 || entry.shift) {
      this.pan(dx, dy);
    } else {
      this.orbit(dx, dy);
    }
  };

  private readonly onPointerUp = (raw: unknown): void => {
    if (this.preset === 'chase') return;
    const ev = raw as InspectPointerEventLike | undefined;
    if (!ev) return;
    const id = ev.pointerId ?? 0;
    const entry = this.activePointers.get(id);
    if (entry) {
      ev.stopPropagation?.();
      this.activePointers.delete(id);
      this.pointerPool.push(entry);
      this.lastPinchDist = this.activePointers.size === 2 ? this.measurePinchDistance() : 0;
    }
  };

  private readonly onWheel = (raw: unknown): void => {
    if (this.preset === 'chase') return;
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
    if (this.preset === 'chase') return;
    const ev = raw as InspectGenericEventLike | undefined;
    if (!ev || isInteractiveUiTarget(ev.target)) return;
    ev.preventDefault?.();
    ev.stopPropagation?.();
  };

  private readonly onTouchBlock = (raw: unknown): void => {
    if (this.preset === 'chase') return;
    const ev = raw as InspectGenericEventLike | undefined;
    if (!ev || isInteractiveUiTarget(ev.target)) return;
    ev.stopPropagation?.();
  };

  private readonly onTouchMoveBlock = (raw: unknown): void => {
    if (this.preset === 'chase') return;
    const ev = raw as InspectGenericEventLike | undefined;
    if (!ev || isInteractiveUiTarget(ev.target)) return;
    ev.preventDefault?.();
    ev.stopPropagation?.();
  };

  get currentPreset(): QaCameraPresetId {
    return this.preset;
  }

  attach(target: InspectPointerTarget): void {
    this.detach();
    this.targetEl = target;
    target.addEventListener('pointerdown', this.onPointerDown, CAPTURE_LISTENER_OPTS);
    target.addEventListener('pointermove', this.onPointerMove, CAPTURE_LISTENER_OPTS);
    target.addEventListener('pointerup', this.onPointerUp, CAPTURE_LISTENER_OPTS);
    target.addEventListener('pointercancel', this.onPointerUp, CAPTURE_LISTENER_OPTS);
    target.addEventListener('wheel', this.onWheel, CAPTURE_NON_PASSIVE_OPTS);
    target.addEventListener('contextmenu', this.onContextMenu, CAPTURE_LISTENER_OPTS);
    target.addEventListener('touchstart', this.onTouchBlock, CAPTURE_LISTENER_OPTS);
    target.addEventListener('touchmove', this.onTouchMoveBlock, CAPTURE_NON_PASSIVE_OPTS);
    target.addEventListener('touchend', this.onTouchBlock, CAPTURE_LISTENER_OPTS);
    target.addEventListener('touchcancel', this.onTouchBlock, CAPTURE_LISTENER_OPTS);
  }

  detach(): void {
    const t = this.targetEl;
    if (!t) return;
    t.removeEventListener('pointerdown', this.onPointerDown, CAPTURE_LISTENER_OPTS);
    t.removeEventListener('pointermove', this.onPointerMove, CAPTURE_LISTENER_OPTS);
    t.removeEventListener('pointerup', this.onPointerUp, CAPTURE_LISTENER_OPTS);
    t.removeEventListener('pointercancel', this.onPointerUp, CAPTURE_LISTENER_OPTS);
    t.removeEventListener('wheel', this.onWheel, CAPTURE_NON_PASSIVE_OPTS);
    t.removeEventListener('contextmenu', this.onContextMenu, CAPTURE_LISTENER_OPTS);
    t.removeEventListener('touchstart', this.onTouchBlock, CAPTURE_LISTENER_OPTS);
    t.removeEventListener('touchmove', this.onTouchMoveBlock, CAPTURE_NON_PASSIVE_OPTS);
    t.removeEventListener('touchend', this.onTouchBlock, CAPTURE_LISTENER_OPTS);
    t.removeEventListener('touchcancel', this.onTouchBlock, CAPTURE_LISTENER_OPTS);
    this.targetEl = null;
    this.clearPointers();
  }

  setPreset(
    preset: QaCameraPresetId,
    simState: ReadonlySimState,
    renderer: InspectCameraRendererTarget,
  ): void {
    this.preset = preset;
    this.clearPointers();
    if (preset === 'chase') {
      renderer.clearCameraOverride();
      return;
    }
    this.anchorPresetToState(preset, simState);
    this.lastWorldGeneration = simState.worldGeneration;
    this.lastRebaseCount = simState.rebase.rebaseCount;
    this.lastOriginOffsetX = simState.rebase.offsetX;
    this.lastOriginOffsetY = simState.rebase.offsetY;
    this.lastOriginOffsetZ = simState.rebase.offsetZ;
    this.applyToRenderer(renderer);
  }

  sync(simState: ReadonlySimState, renderer: InspectCameraRendererTarget): void {
    if (this.preset === 'chase') return;

    if (simState.worldGeneration !== this.lastWorldGeneration) {
      this.anchorPresetToState(this.preset, simState);
      this.lastWorldGeneration = simState.worldGeneration;
      this.lastRebaseCount = simState.rebase.rebaseCount;
      this.lastOriginOffsetX = simState.rebase.offsetX;
      this.lastOriginOffsetY = simState.rebase.offsetY;
      this.lastOriginOffsetZ = simState.rebase.offsetZ;
    } else if (simState.rebase.rebaseCount > this.lastRebaseCount) {
      const dx = simState.rebase.offsetX - this.lastOriginOffsetX;
      const dy = simState.rebase.offsetY - this.lastOriginOffsetY;
      const dz = simState.rebase.offsetZ - this.lastOriginOffsetZ;
      this.targetX -= dx;
      this.targetY -= dy;
      this.targetZ -= dz;
      this.lastRebaseCount = simState.rebase.rebaseCount;
      this.lastOriginOffsetX = simState.rebase.offsetX;
      this.lastOriginOffsetY = simState.rebase.offsetY;
      this.lastOriginOffsetZ = simState.rebase.offsetZ;
    }

    this.applyToRenderer(renderer);
  }

  private clearPointers(): void {
    for (const entry of this.activePointers.values()) {
      this.pointerPool.push(entry);
    }
    this.activePointers.clear();
    this.lastPinchDist = 0;
  }

  private measurePinchDistance(): number {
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
    return i >= 1 ? Math.hypot(x1 - x0, y1 - y0) : 0;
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
    const cosY = Math.cos(this.anchorYawRad);
    const sinY = Math.sin(this.anchorYawRad);

    // Camera-local right = (cosA, 0, -sinA), up = (-sinE*sinA, cosE, -sinE*cosA)
    const rLocalX = cosA;
    const rLocalZ = -sinA;
    const uLocalX = -sinE * sinA;
    const uLocalY = cosE;
    const uLocalZ = -sinE * cosA;

    const rWorldX = rLocalX * cosY + rLocalZ * sinY;
    const rWorldZ = -rLocalX * sinY + rLocalZ * cosY;

    const uWorldX = uLocalX * cosY + uLocalZ * sinY;
    const uWorldY = uLocalY;
    const uWorldZ = -uLocalX * sinY + uLocalZ * cosY;

    const scale = this.distanceM * PAN_SCALE;
    const moveR = -dx * scale;
    const moveU = dy * scale;

    this.targetX += rWorldX * moveR + uWorldX * moveU;
    this.targetY += uWorldY * moveU;
    this.targetZ += rWorldZ * moveR + uWorldZ * moveU;
  }

  private anchorPresetToState(
    preset: Exclude<QaCameraPresetId, 'chase'>,
    simState: ReadonlySimState,
  ): void {
    const spec = DECK_PRESET_SPECS[preset];
    const decks = simState.entities.decks;
    const sk = simState.currSkier;

    let bestIdx = -1;
    let bestDistSq = Infinity;
    for (let i = 0; i < decks.count; i++) {
      const dx = decks.posX[i]! - sk.posX;
      const dz = decks.posZ[i]! - sk.posZ;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0) {
      const ox = decks.posX[bestIdx]!;
      const oy = decks.posY[bestIdx]!;
      const oz = decks.posZ[bestIdx]!;
      const yaw = decks.yawRad[bestIdx]!;
      const pitch = decks.pitchRad[bestIdx]!;
      const hl = decks.length[bestIdx]! * 0.5;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);

      const lx = spec.lx;
      const ly = preset === 'abutment' ? -hl * Math.sin(pitch) - 0.5 : spec.ly;
      const lz = preset === 'abutment' ? hl + spec.lz : spec.lz;

      this.anchorYawRad = yaw;
      this.targetX = ox + lx * cosY + lz * sinY;
      this.targetY = oy + ly;
      this.targetZ = oz - lx * sinY + lz * cosY;
      this.azimuthRad = spec.azimuth;
      this.elevationRad = spec.elevation;
      this.distanceM = spec.distance;
      this.fovDeg = spec.fovDeg;
      return;
    }

    this.anchorYawRad = sk.headingRad;
    this.targetX = sk.posX;
    this.targetY = sk.posY + 1.0;
    this.targetZ = sk.posZ;
    this.azimuthRad = spec.azimuth;
    this.elevationRad = spec.elevation;
    this.distanceM = SKIER_FALLBACK_DISTANCES[preset];
    this.fovDeg = spec.fovDeg;
  }

  private computePoseInto(): void {
    const cosE = Math.cos(this.elevationRad);
    const sinE = Math.sin(this.elevationRad);
    const localX = cosE * Math.sin(this.azimuthRad) * this.distanceM;
    const localY = sinE * this.distanceM;
    const localZ = cosE * Math.cos(this.azimuthRad) * this.distanceM;
    const cosY = Math.cos(this.anchorYawRad);
    const sinY = Math.sin(this.anchorYawRad);

    this.poseScratch.posX = this.targetX + localX * cosY + localZ * sinY;
    this.poseScratch.posY = this.targetY + localY;
    this.poseScratch.posZ = this.targetZ - localX * sinY + localZ * cosY;
  }

  private applyToRenderer(renderer: InspectCameraRendererTarget): void {
    this.computePoseInto();
    renderer.setCameraOverride(
      this.poseScratch.posX,
      this.poseScratch.posY,
      this.poseScratch.posZ,
      this.targetX,
      this.targetY,
      this.targetZ,
      this.fovDeg,
    );
  }
}
