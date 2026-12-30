import { clamp, lerp } from '../core/math';
import { GOLDEN_GLOW_TUNING } from '../content/gameplayTuning';
import {
  MAX_DECKS,
  MAX_RAMPS,
  MAX_SLALOM_GATES,
  MAX_SPEED_PATCHES,
  SPEED_PATCH_SAMPLE_COUNT,
  STRUCTURE_RECOVERY_AIRLIFT,
  type CreaturePoolView,
  type DeliveryZonePoolView,
  type EntityPoolViews,
  type HazardPoolView,
  type PoolPruneKind,
  type PresentPoolView,
  type RampPoolView,
  type RideableDeckPoolView,
  type SkiTrackPoolView,
  type SlalomGatePoolView,
  type SpeedPatchPoolView,
  type StructurePoolView,
  type TossedPresentPoolView,
} from './contracts';

export {
  MAX_DECKS,
  MAX_RAMPS,
  MAX_SLALOM_GATES,
  MAX_SPEED_PATCHES,
  SPEED_PATCH_SAMPLE_COUNT,
  type PoolPruneKind,
};

export const MAX_HAZARDS = 1024;
export const MAX_PRESENTS = 1024;
export const MAX_TOSSED_PRESENTS = 64;
export const MAX_DELIVERY_ZONES = 64;
export const MAX_CREATURES = 64;
export const MAX_SKI_TRACKS = 256;
export const MAX_STRUCTURES = 128;

export type PoolSwapRemoveCallback = (
  kind: PoolPruneKind,
  removedIdx: number,
  movedFromIdx: number,
) => void;

type NumericPoolCol = Float32Array | Int32Array | Uint8Array | Uint16Array | Int8Array;

interface PoolCopySchema {
  readonly numeric: readonly NumericPoolCol[];
  readonly strings?: readonly string[][];
}

function swapRemovePoolRow(pool: { count: number }, schema: PoolCopySchema, idx: number): number {
  const last = --pool.count;
  if (idx !== last) {
    const numCols = schema.numeric;
    for (let c = 0; c < numCols.length; c++) {
      const col = numCols[c]!;
      col[idx] = col[last]!;
    }
    const strCols = schema.strings;
    if (strCols !== undefined) {
      for (let c = 0; c < strCols.length; c++) {
        const col = strCols[c]!;
        col[idx] = col[last]!;
      }
    }
  }
  return last;
}

function prunePoolBySegment(
  pool: { count: number; readonly segmentIds: Int32Array },
  schema: PoolCopySchema,
  segmentId: number,
  pruneKind?: PoolPruneKind,
  onSwapRemove?: PoolSwapRemoveCallback,
): void {
  let i = 0;
  while (i < pool.count) {
    if (pool.segmentIds[i] === segmentId) {
      const last = swapRemovePoolRow(pool, schema, i);
      if (pruneKind !== undefined && onSwapRemove !== undefined) {
        onSwapRemove(pruneKind, i, last);
      }
    } else {
      i++;
    }
  }
}

function shiftPoolXYZ(
  count: number,
  x: Float32Array,
  y: Float32Array,
  z: Float32Array,
  dx: number,
  dy: number,
  dz: number,
): void {
  for (let i = 0; i < count; i++) {
    x[i] = x[i]! - dx;
    y[i] = y[i]! - dy;
    z[i] = z[i]! - dz;
  }
}

export class HazardPool implements HazardPoolView {
  count = 0;
  readonly capacity: number;
  readonly defIds: string[];
  readonly segmentIds: Int32Array;
  readonly posX: Float32Array;
  readonly posY: Float32Array;
  readonly posZ: Float32Array;
  readonly normalX: Float32Array;
  readonly normalY: Float32Array;
  readonly normalZ: Float32Array;
  readonly yawRad: Float32Array;
  readonly scale: Float32Array;
  readonly radius: Float32Array;
  readonly height: Float32Array;
  readonly triggered: Uint8Array;
  readonly lethalFlags: Uint8Array;
  private readonly copySchema: PoolCopySchema;

  constructor(capacity = MAX_HAZARDS) {
    this.capacity = capacity;
    this.defIds = new Array<string>(capacity).fill('');
    this.segmentIds = new Int32Array(capacity);
    this.posX = new Float32Array(capacity);
    this.posY = new Float32Array(capacity);
    this.posZ = new Float32Array(capacity);
    this.normalX = new Float32Array(capacity);
    this.normalY = new Float32Array(capacity);
    this.normalZ = new Float32Array(capacity);
    this.yawRad = new Float32Array(capacity);
    this.scale = new Float32Array(capacity);
    this.radius = new Float32Array(capacity);
    this.height = new Float32Array(capacity);
    this.triggered = new Uint8Array(capacity);
    this.lethalFlags = new Uint8Array(capacity);
    this.copySchema = {
      strings: [this.defIds],
      numeric: [
        this.segmentIds, this.posX, this.posY, this.posZ,
        this.normalX, this.normalY, this.normalZ, this.yawRad,
        this.scale, this.radius, this.height, this.triggered, this.lethalFlags,
      ],
    };
  }

  add(
    defId: string,
    segmentId: number,
    posX: number,
    posY: number,
    posZ: number,
    normalX: number,
    normalY: number,
    normalZ: number,
    yawRad: number,
    scale: number,
    radius: number,
    height: number,
    lethal: boolean,
  ): number {
    if (this.count >= this.capacity) return -1;
    const i = this.count++;
    this.defIds[i] = defId;
    this.segmentIds[i] = segmentId;
    this.posX[i] = posX;
    this.posY[i] = posY;
    this.posZ[i] = posZ;
    this.normalX[i] = normalX;
    this.normalY[i] = normalY;
    this.normalZ[i] = normalZ;
    this.yawRad[i] = yawRad;
    this.scale[i] = scale;
    this.radius[i] = radius;
    this.height[i] = height;
    this.triggered[i] = 0;
    this.lethalFlags[i] = lethal ? 1 : 0;
    return i;
  }

  pruneBySegment(segmentId: number, onSwapRemove?: PoolSwapRemoveCallback): void {
    prunePoolBySegment(this, this.copySchema, segmentId, 'hazard', onSwapRemove);
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    shiftPoolXYZ(this.count, this.posX, this.posY, this.posZ, dx, dy, dz);
  }

  clear(): void {
    this.count = 0;
  }
}

export class PresentPool implements PresentPoolView {
  count = 0;
  readonly capacity: number;
  readonly defIds: string[];
  readonly segmentIds: Int32Array;
  readonly posX: Float32Array;
  readonly posY: Float32Array;
  readonly posZ: Float32Array;
  readonly normalX: Float32Array;
  readonly normalY: Float32Array;
  readonly normalZ: Float32Array;
  readonly bobPhase: Float32Array;
  readonly collected: Uint8Array;
  readonly deflected: Uint8Array;
  readonly prevPosX: Float32Array;
  readonly prevPosY: Float32Array;
  readonly prevPosZ: Float32Array;
  readonly prevDeflectSpinRad: Float32Array;
  readonly deflectSpinRad: Float32Array;
  readonly deflectProgress: Float32Array;
  readonly deflectAxisX: Float32Array;
  readonly deflectAxisZ: Float32Array;

  private readonly deflectStartX: Float32Array;
  private readonly deflectStartY: Float32Array;
  private readonly deflectStartZ: Float32Array;
  private readonly deflectTargetX: Float32Array;
  private readonly deflectTargetY: Float32Array;
  private readonly deflectTargetZ: Float32Array;
  private readonly deflectArcHeight: Float32Array;
  private readonly deflectDurationSec: Float32Array;
  private readonly deflectElapsedSec: Float32Array;
  private readonly deflectSpinRate: Float32Array;
  private anyDeflectActive = false;
  private deflectPrevSyncNeeded = false;
  private readonly copySchema: PoolCopySchema;

  constructor(capacity = MAX_PRESENTS) {
    this.capacity = capacity;
    this.defIds = new Array<string>(capacity).fill('');
    this.segmentIds = new Int32Array(capacity);
    this.posX = new Float32Array(capacity);
    this.posY = new Float32Array(capacity);
    this.posZ = new Float32Array(capacity);
    this.normalX = new Float32Array(capacity);
    this.normalY = new Float32Array(capacity).fill(1);
    this.normalZ = new Float32Array(capacity);
    this.bobPhase = new Float32Array(capacity);
    this.collected = new Uint8Array(capacity);
    this.deflected = new Uint8Array(capacity);
    this.prevPosX = new Float32Array(capacity);
    this.prevPosY = new Float32Array(capacity);
    this.prevPosZ = new Float32Array(capacity);
    this.prevDeflectSpinRad = new Float32Array(capacity);
    this.deflectSpinRad = new Float32Array(capacity);
    this.deflectProgress = new Float32Array(capacity);
    this.deflectAxisX = new Float32Array(capacity);
    this.deflectAxisZ = new Float32Array(capacity).fill(1);

    this.deflectStartX = new Float32Array(capacity);
    this.deflectStartY = new Float32Array(capacity);
    this.deflectStartZ = new Float32Array(capacity);
    this.deflectTargetX = new Float32Array(capacity);
    this.deflectTargetY = new Float32Array(capacity);
    this.deflectTargetZ = new Float32Array(capacity);
    this.deflectArcHeight = new Float32Array(capacity);
    this.deflectDurationSec = new Float32Array(capacity);
    this.deflectElapsedSec = new Float32Array(capacity);
    this.deflectSpinRate = new Float32Array(capacity);
    this.copySchema = {
      strings: [this.defIds],
      numeric: [
        this.segmentIds, this.posX, this.posY, this.posZ,
        this.normalX, this.normalY, this.normalZ, this.bobPhase, this.collected,
        this.deflected, this.prevPosX, this.prevPosY, this.prevPosZ,
        this.prevDeflectSpinRad, this.deflectSpinRad, this.deflectProgress,
        this.deflectAxisX, this.deflectAxisZ,
        this.deflectStartX, this.deflectStartY, this.deflectStartZ,
        this.deflectTargetX, this.deflectTargetY, this.deflectTargetZ,
        this.deflectArcHeight, this.deflectDurationSec, this.deflectElapsedSec,
        this.deflectSpinRate,
      ],
    };
  }

  add(
    defId: string,
    segmentId: number,
    posX: number,
    posY: number,
    posZ: number,
    bobPhase: number,
    normalX = 0,
    normalY = 1,
    normalZ = 0,
  ): number {
    if (this.count >= this.capacity) return -1;
    const i = this.count++;
    this.defIds[i] = defId;
    this.segmentIds[i] = segmentId;
    this.posX[i] = posX;
    this.posY[i] = posY;
    this.posZ[i] = posZ;
    this.prevPosX[i] = posX;
    this.prevPosY[i] = posY;
    this.prevPosZ[i] = posZ;
    this.normalX[i] = normalX;
    this.normalY[i] = normalY;
    this.normalZ[i] = normalZ;
    this.bobPhase[i] = bobPhase;
    this.collected[i] = 0;
    this.deflected[i] = 0;
    this.prevDeflectSpinRad[i] = 0;
    this.deflectSpinRad[i] = 0;
    this.deflectProgress[i] = 0;
    this.deflectAxisX[i] = 0;
    this.deflectAxisZ[i] = 1;
    this.deflectStartX[i] = posX;
    this.deflectStartY[i] = posY;
    this.deflectStartZ[i] = posZ;
    this.deflectTargetX[i] = posX;
    this.deflectTargetY[i] = posY;
    this.deflectTargetZ[i] = posZ;
    this.deflectArcHeight[i] = 0;
    this.deflectDurationSec[i] = 0;
    this.deflectElapsedSec[i] = 0;
    this.deflectSpinRate[i] = 0;
    return i;
  }

  triggerDeflect(
    idx: number,
    targetX: number,
    targetY: number,
    targetZ: number,
    landNx: number,
    landNy: number,
    landNz: number,
    arcHeight: number,
    durationSec: number,
    spinRate: number,
  ): void {
    if (idx < 0 || idx >= this.count) return;
    const sx = this.posX[idx]!;
    const sy = this.posY[idx]!;
    const sz = this.posZ[idx]!;
    const dx = targetX - sx;
    const dz = targetZ - sz;
    const hLen = Math.hypot(dx, dz);
    const dirX = hLen > 1e-4 ? dx / hLen : 1;
    const dirZ = hLen > 1e-4 ? dz / hLen : 0;

    this.deflected[idx] = 1;
    this.prevPosX[idx] = sx;
    this.prevPosY[idx] = sy;
    this.prevPosZ[idx] = sz;
    this.deflectStartX[idx] = sx;
    this.deflectStartY[idx] = sy;
    this.deflectStartZ[idx] = sz;
    this.deflectTargetX[idx] = targetX;
    this.deflectTargetY[idx] = targetY;
    this.deflectTargetZ[idx] = targetZ;
    this.normalX[idx] = landNx;
    this.normalY[idx] = landNy;
    this.normalZ[idx] = landNz;
    // Unit horizontal tumble axis perpendicular to kick direction
    this.deflectAxisX[idx] = dirZ;
    this.deflectAxisZ[idx] = -dirX;
    this.deflectArcHeight[idx] = Math.max(0.15, arcHeight);
    this.deflectDurationSec[idx] = Math.max(0.15, durationSec);
    this.deflectElapsedSec[idx] = 0;
    this.deflectSpinRate[idx] = spinRate;
    this.prevDeflectSpinRad[idx] = 0;
    this.deflectSpinRad[idx] = 0;
    this.deflectProgress[idx] = 0.001;
    this.anyDeflectActive = true;
    this.deflectPrevSyncNeeded = true;
  }

  capturePrevious(): void {
    if (!this.anyDeflectActive && !this.deflectPrevSyncNeeded) return;
    for (let i = 0; i < this.count; i++) {
      if (this.deflected[i] !== 1) continue;
      this.prevPosX[i] = this.posX[i]!;
      this.prevPosY[i] = this.posY[i]!;
      this.prevPosZ[i] = this.posZ[i]!;
      this.prevDeflectSpinRad[i] = this.deflectSpinRad[i]!;
    }
    if (!this.anyDeflectActive) {
      this.deflectPrevSyncNeeded = false;
    }
  }

  stepDeflections(dt: number): void {
    if (!this.anyDeflectActive || dt <= 0) return;
    let stillHopping = false;
    for (let i = 0; i < this.count; i++) {
      if (this.deflected[i] !== 1 || this.deflectProgress[i]! >= 1) continue;
      const elapsed = this.deflectElapsedSec[i]! + dt;
      this.deflectElapsedSec[i] = elapsed;
      const dur = Math.max(0.15, this.deflectDurationSec[i]!);
      const p = clamp(elapsed / dur, 0, 1);
      const sx = this.deflectStartX[i]!;
      const sy = this.deflectStartY[i]!;
      const sz = this.deflectStartZ[i]!;
      const tx = this.deflectTargetX[i]!;
      const ty = this.deflectTargetY[i]!;
      const tz = this.deflectTargetZ[i]!;

      if (p >= 1) {
        this.posX[i] = tx;
        this.posY[i] = ty;
        this.posZ[i] = tz;
        this.deflectProgress[i] = 1;
        this.deflectPrevSyncNeeded = true;
        continue;
      }

      let lift = 0;
      if (p <= 0.78) {
        const sp = p / 0.78;
        lift = 4 * this.deflectArcHeight[i]! * sp * (1 - sp);
      } else {
        const bp = (p - 0.78) / 0.22;
        lift = 4 * (this.deflectArcHeight[i]! * 0.2) * bp * (1 - bp);
      }
      const hEase = 1 - (1 - p) * (1 - p);
      this.posX[i] = sx + (tx - sx) * hEase;
      this.posY[i] = sy + (ty - sy) * p + lift;
      this.posZ[i] = sz + (tz - sz) * hEase;
      this.deflectSpinRad[i] = this.deflectSpinRad[i]! + this.deflectSpinRate[i]! * dt;
      this.deflectProgress[i] = p;
      stillHopping = true;
    }
    this.anyDeflectActive = stillHopping;
  }

  pruneBySegment(segmentId: number): void {
    prunePoolBySegment(this, this.copySchema, segmentId);
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    shiftPoolXYZ(this.count, this.posX, this.posY, this.posZ, dx, dy, dz);
    shiftPoolXYZ(this.count, this.prevPosX, this.prevPosY, this.prevPosZ, dx, dy, dz);
    shiftPoolXYZ(
      this.count,
      this.deflectStartX,
      this.deflectStartY,
      this.deflectStartZ,
      dx,
      dy,
      dz,
    );
    shiftPoolXYZ(
      this.count,
      this.deflectTargetX,
      this.deflectTargetY,
      this.deflectTargetZ,
      dx,
      dy,
      dz,
    );
  }

  clear(): void {
    this.count = 0;
    this.anyDeflectActive = false;
    this.deflectPrevSyncNeeded = false;
  }
}

export class TossedPresentPool implements TossedPresentPoolView {
  count = 0;
  readonly capacity: number;
  readonly defIds: string[];
  readonly prevPosX: Float32Array;
  readonly prevPosY: Float32Array;
  readonly prevPosZ: Float32Array;
  readonly posX: Float32Array;
  readonly posY: Float32Array;
  readonly posZ: Float32Array;
  readonly prevSpinRad: Float32Array;
  readonly spinRad: Float32Array;
  readonly progress: Float32Array;
  readonly kind: Uint8Array;

  // Internal arc endpoints & durations
  private readonly startX: Float32Array;
  private readonly startY: Float32Array;
  private readonly startZ: Float32Array;
  private readonly targetX: Float32Array;
  private readonly targetY: Float32Array;
  private readonly targetZ: Float32Array;
  private readonly arcHeight: Float32Array;
  private readonly durationSec: Float32Array;
  private readonly elapsedSec: Float32Array;
  private readonly copySchema: PoolCopySchema;

  constructor(capacity = MAX_TOSSED_PRESENTS) {
    this.capacity = capacity;
    this.defIds = new Array<string>(capacity).fill('');
    this.prevPosX = new Float32Array(capacity);
    this.prevPosY = new Float32Array(capacity);
    this.prevPosZ = new Float32Array(capacity);
    this.posX = new Float32Array(capacity);
    this.posY = new Float32Array(capacity);
    this.posZ = new Float32Array(capacity);
    this.prevSpinRad = new Float32Array(capacity);
    this.spinRad = new Float32Array(capacity);
    this.progress = new Float32Array(capacity);
    this.kind = new Uint8Array(capacity);

    this.startX = new Float32Array(capacity);
    this.startY = new Float32Array(capacity);
    this.startZ = new Float32Array(capacity);
    this.targetX = new Float32Array(capacity);
    this.targetY = new Float32Array(capacity);
    this.targetZ = new Float32Array(capacity);
    this.arcHeight = new Float32Array(capacity);
    this.durationSec = new Float32Array(capacity);
    this.elapsedSec = new Float32Array(capacity);
    this.copySchema = {
      strings: [this.defIds],
      numeric: [
        this.prevPosX, this.prevPosY, this.prevPosZ, this.posX, this.posY, this.posZ,
        this.prevSpinRad, this.spinRad, this.progress, this.kind,
        this.startX, this.startY, this.startZ, this.targetX, this.targetY, this.targetZ,
        this.arcHeight, this.durationSec, this.elapsedSec,
      ],
    };
  }

  spawnArc(
    defId: string,
    kind: 0 | 1,
    sx: number,
    sy: number,
    sz: number,
    tx: number,
    ty: number,
    tz: number,
    arcHeight: number,
    durationSec: number,
    delaySec = 0,
  ): void {
    if (this.count >= this.capacity) {
      // Recycle oldest finished/active slot cleanly without allocating
      this.swapRemove(0);
    }
    const i = this.count++;
    this.defIds[i] = defId;
    this.kind[i] = kind;
    this.startX[i] = sx;
    this.startY[i] = sy;
    this.startZ[i] = sz;
    this.targetX[i] = tx;
    this.targetY[i] = ty;
    this.targetZ[i] = tz;
    this.arcHeight[i] = arcHeight;
    this.durationSec[i] = Math.max(0.1, durationSec);
    this.elapsedSec[i] = -Math.max(0, delaySec);
    this.prevPosX[i] = sx;
    this.prevPosY[i] = sy;
    this.prevPosZ[i] = sz;
    this.posX[i] = sx;
    this.posY[i] = sy;
    this.posZ[i] = sz;
    this.prevSpinRad[i] = 0;
    this.spinRad[i] = 0;
    this.progress[i] = 0;
  }

  capturePrevious(): void {
    for (let i = 0; i < this.count; i++) {
      this.prevPosX[i] = this.posX[i]!;
      this.prevPosY[i] = this.posY[i]!;
      this.prevPosZ[i] = this.posZ[i]!;
      this.prevSpinRad[i] = this.spinRad[i]!;
    }
  }

  step(dt: number): void {
    let i = 0;
    while (i < this.count) {
      const elapsed = this.elapsedSec[i]! + dt;
      this.elapsedSec[i] = elapsed;
      if (elapsed < 0) {
        i++;
        continue;
      }
      const dur = this.durationSec[i]!;
      const p = elapsed / dur;
      if (p >= 1.0) {
        this.swapRemove(i);
        continue;
      }
      this.progress[i] = p;
      const sx = this.startX[i]!;
      const sy = this.startY[i]!;
      const sz = this.startZ[i]!;
      const tx = this.targetX[i]!;
      const ty = this.targetY[i]!;
      const tz = this.targetZ[i]!;
      const isScatter = this.kind[i] === 1;
      let lift = 0;
      if (isScatter && p > 0.68) {
        const bp = (p - 0.68) / 0.32;
        lift = 4 * (this.arcHeight[i]! * 0.28) * bp * (1 - bp);
      } else if (isScatter) {
        const sp = p / 0.68;
        lift = 4 * this.arcHeight[i]! * sp * (1 - sp);
      } else {
        lift = 4 * this.arcHeight[i]! * p * (1 - p);
      }
      this.posX[i] = sx + (tx - sx) * p;
      this.posY[i] = sy + (ty - sy) * p + lift;
      this.posZ[i] = sz + (tz - sz) * p;
      this.spinRad[i] = this.spinRad[i]! + (isScatter ? 12.0 : 7.5) * dt;
      i++;
    }
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    shiftPoolXYZ(this.count, this.prevPosX, this.prevPosY, this.prevPosZ, dx, dy, dz);
    shiftPoolXYZ(this.count, this.posX, this.posY, this.posZ, dx, dy, dz);
    shiftPoolXYZ(this.count, this.startX, this.startY, this.startZ, dx, dy, dz);
    shiftPoolXYZ(this.count, this.targetX, this.targetY, this.targetZ, dx, dy, dz);
  }

  clear(): void {
    this.count = 0;
  }

  private swapRemove(idx: number): void {
    swapRemovePoolRow(this, this.copySchema, idx);
  }
}

export class DeliveryZonePool implements DeliveryZonePoolView {
  count = 0;
  readonly capacity: number;
  readonly defIds: string[];
  readonly segmentIds: Int32Array;
  readonly posX: Float32Array;
  readonly posY: Float32Array;
  readonly posZ: Float32Array;
  readonly yawRad: Float32Array;
  readonly radius: Float32Array;
  readonly lengthM: Float32Array;
  readonly deliveredCount: Uint16Array;
  readonly active: Uint8Array;
  readonly celebratingTimer: Float32Array;
  private readonly copySchema: PoolCopySchema;

  constructor(capacity = MAX_DELIVERY_ZONES) {
    this.capacity = capacity;
    this.defIds = new Array<string>(capacity).fill('');
    this.segmentIds = new Int32Array(capacity);
    this.posX = new Float32Array(capacity);
    this.posY = new Float32Array(capacity);
    this.posZ = new Float32Array(capacity);
    this.yawRad = new Float32Array(capacity);
    this.radius = new Float32Array(capacity);
    this.lengthM = new Float32Array(capacity);
    this.deliveredCount = new Uint16Array(capacity);
    this.active = new Uint8Array(capacity);
    this.celebratingTimer = new Float32Array(capacity);
    this.copySchema = {
      strings: [this.defIds],
      numeric: [
        this.segmentIds, this.posX, this.posY, this.posZ, this.yawRad,
        this.radius, this.lengthM, this.deliveredCount, this.active, this.celebratingTimer,
      ],
    };
  }

  add(
    defId: string,
    segmentId: number,
    posX: number,
    posY: number,
    posZ: number,
    yawRad: number,
    radius: number,
    lengthM: number,
  ): number {
    if (this.count >= this.capacity) return -1;
    const i = this.count++;
    this.defIds[i] = defId;
    this.segmentIds[i] = segmentId;
    this.posX[i] = posX;
    this.posY[i] = posY;
    this.posZ[i] = posZ;
    this.yawRad[i] = yawRad;
    this.radius[i] = radius;
    this.lengthM[i] = lengthM;
    this.deliveredCount[i] = 0;
    this.active[i] = 1;
    this.celebratingTimer[i] = 0;
    return i;
  }

  stepTimers(dt: number): void {
    for (let i = 0; i < this.count; i++) {
      const t = this.celebratingTimer[i]!;
      if (t > 0) {
        this.celebratingTimer[i] = Math.max(0, t - dt);
      }
    }
  }

  pruneBySegment(segmentId: number): void {
    prunePoolBySegment(this, this.copySchema, segmentId);
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    shiftPoolXYZ(this.count, this.posX, this.posY, this.posZ, dx, dy, dz);
  }

  clear(): void {
    this.count = 0;
  }
}

export class CreaturePool implements CreaturePoolView {
  count = 0;
  readonly capacity: number;
  readonly defIds: string[];
  readonly segmentIds: Int32Array;
  readonly prevPosX: Float32Array;
  readonly prevPosY: Float32Array;
  readonly prevPosZ: Float32Array;
  readonly posX: Float32Array;
  readonly posY: Float32Array;
  readonly posZ: Float32Array;
  readonly normalX: Float32Array;
  readonly normalY: Float32Array;
  readonly normalZ: Float32Array;
  readonly prevHeadingRad: Float32Array;
  readonly headingRad: Float32Array;
  readonly groundY: Float32Array;
  readonly stateCode: Uint8Array;
  readonly stateTimer: Float32Array;
  readonly telegraphProgress: Float32Array;
  readonly radius: Float32Array;
  readonly patrolHalfWidth: Float32Array;

  // Non-authoritative query hint cache & patrol state per creature
  readonly height: Float32Array;
  readonly hintSegId: Int32Array;
  readonly hintS: Float32Array;
  readonly patrolDir: Int8Array;
  readonly telegraphed: Uint8Array;
  readonly patrolAnchorX: Float32Array;
  readonly patrolAnchorZ: Float32Array;
  private readonly copySchema: PoolCopySchema;

  constructor(capacity = MAX_CREATURES) {
    this.capacity = capacity;
    this.defIds = new Array<string>(capacity).fill('');
    this.segmentIds = new Int32Array(capacity);
    this.prevPosX = new Float32Array(capacity);
    this.prevPosY = new Float32Array(capacity);
    this.prevPosZ = new Float32Array(capacity);
    this.posX = new Float32Array(capacity);
    this.posY = new Float32Array(capacity);
    this.posZ = new Float32Array(capacity);
    this.normalX = new Float32Array(capacity);
    this.normalY = new Float32Array(capacity);
    this.normalZ = new Float32Array(capacity);
    this.prevHeadingRad = new Float32Array(capacity);
    this.headingRad = new Float32Array(capacity);
    this.groundY = new Float32Array(capacity);
    this.stateCode = new Uint8Array(capacity);
    this.stateTimer = new Float32Array(capacity);
    this.telegraphProgress = new Float32Array(capacity);
    this.radius = new Float32Array(capacity);
    this.patrolHalfWidth = new Float32Array(capacity);

    this.height = new Float32Array(capacity);
    this.hintSegId = new Int32Array(capacity);
    this.hintS = new Float32Array(capacity);
    this.patrolDir = new Int8Array(capacity);
    this.telegraphed = new Uint8Array(capacity);
    this.patrolAnchorX = new Float32Array(capacity);
    this.patrolAnchorZ = new Float32Array(capacity);
    this.copySchema = {
      strings: [this.defIds],
      numeric: [
        this.segmentIds, this.prevPosX, this.prevPosY, this.prevPosZ,
        this.posX, this.posY, this.posZ, this.normalX, this.normalY, this.normalZ,
        this.prevHeadingRad, this.headingRad, this.groundY, this.stateCode,
        this.stateTimer, this.telegraphProgress, this.radius, this.patrolHalfWidth, this.height,
        this.hintSegId, this.hintS, this.patrolDir, this.telegraphed,
        this.patrolAnchorX, this.patrolAnchorZ,
      ],
    };
  }

  add(
    defId: string,
    segmentId: number,
    posX: number,
    posY: number,
    posZ: number,
    normalX: number,
    normalY: number,
    normalZ: number,
    headingRad: number,
    radius: number,
    height: number,
    hintS: number,
    patrolDir: 1 | -1,
    patrolHalfWidth = 0,
  ): number {
    if (this.count >= this.capacity) return -1;
    const i = this.count++;
    this.defIds[i] = defId;
    this.segmentIds[i] = segmentId;
    this.prevPosX[i] = posX;
    this.prevPosY[i] = posY;
    this.prevPosZ[i] = posZ;
    this.posX[i] = posX;
    this.posY[i] = posY;
    this.posZ[i] = posZ;
    this.normalX[i] = normalX;
    this.normalY[i] = normalY;
    this.normalZ[i] = normalZ;
    this.prevHeadingRad[i] = headingRad;
    this.headingRad[i] = headingRad;
    this.groundY[i] = posY;
    this.stateCode[i] = 0;
    this.stateTimer[i] = 0;
    this.telegraphProgress[i] = 0;
    this.radius[i] = radius;
    this.patrolHalfWidth[i] = patrolHalfWidth;
    this.height[i] = height;
    this.hintSegId[i] = segmentId;
    this.hintS[i] = hintS;
    this.patrolDir[i] = patrolDir;
    this.telegraphed[i] = 0;
    this.patrolAnchorX[i] = posX;
    this.patrolAnchorZ[i] = posZ;
    return i;
  }

  capturePrevious(): void {
    for (let i = 0; i < this.count; i++) {
      this.prevPosX[i] = this.posX[i]!;
      this.prevPosY[i] = this.posY[i]!;
      this.prevPosZ[i] = this.posZ[i]!;
      this.prevHeadingRad[i] = this.headingRad[i]!;
    }
  }

  pruneBySegment(segmentId: number, onSwapRemove?: PoolSwapRemoveCallback): void {
    prunePoolBySegment(this, this.copySchema, segmentId, 'creature', onSwapRemove);
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    shiftPoolXYZ(this.count, this.prevPosX, this.prevPosY, this.prevPosZ, dx, dy, dz);
    shiftPoolXYZ(this.count, this.posX, this.posY, this.posZ, dx, dy, dz);
    for (let i = 0; i < this.count; i++) {
      this.groundY[i] = this.groundY[i]! - dy;
      this.patrolAnchorX[i] = this.patrolAnchorX[i]! - dx;
      this.patrolAnchorZ[i] = this.patrolAnchorZ[i]! - dz;
    }
  }

  clear(): void {
    this.count = 0;
  }
}

export class SkiTrackPool implements SkiTrackPoolView {
  count = 0;
  readonly capacity: number;
  head = 0;
  readonly posX: Float32Array;
  readonly posY: Float32Array;
  readonly posZ: Float32Array;
  readonly normalX: Float32Array;
  readonly normalY: Float32Array;
  readonly normalZ: Float32Array;
  readonly rightX: Float32Array;
  readonly rightY: Float32Array;
  readonly rightZ: Float32Array;
  readonly ageSec: Float32Array;
  readonly grounded: Uint8Array;

  constructor(capacity = MAX_SKI_TRACKS) {
    this.capacity = capacity;
    this.posX = new Float32Array(capacity);
    this.posY = new Float32Array(capacity);
    this.posZ = new Float32Array(capacity);
    this.normalX = new Float32Array(capacity);
    this.normalY = new Float32Array(capacity);
    this.normalZ = new Float32Array(capacity);
    this.rightX = new Float32Array(capacity);
    this.rightY = new Float32Array(capacity);
    this.rightZ = new Float32Array(capacity);
    this.ageSec = new Float32Array(capacity);
    this.grounded = new Uint8Array(capacity);
  }

  pushSample(
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    rx: number,
    ry: number,
    rz: number,
    grounded: boolean,
  ): void {
    const idx = this.head;
    this.posX[idx] = px;
    this.posY[idx] = py;
    this.posZ[idx] = pz;
    this.normalX[idx] = nx;
    this.normalY[idx] = ny;
    this.normalZ[idx] = nz;
    this.rightX[idx] = rx;
    this.rightY[idx] = ry;
    this.rightZ[idx] = rz;
    this.ageSec[idx] = 0;
    this.grounded[idx] = grounded ? 1 : 0;

    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count++;
    }
  }

  stepAges(dt: number, maxAgeSec = 6.0): void {
    for (let i = 0; i < this.count; i++) {
      const slot = (this.head - this.count + i + this.capacity) % this.capacity;
      this.ageSec[slot] = this.ageSec[slot]! + dt;
    }
    while (this.count > 0) {
      const oldest = (this.head - this.count + this.capacity) % this.capacity;
      if (this.ageSec[oldest]! > maxAgeSec) {
        this.count--;
      } else {
        break;
      }
    }
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    for (let i = 0; i < this.count; i++) {
      const slot = (this.head - this.count + i + this.capacity) % this.capacity;
      this.posX[slot] = this.posX[slot]! - dx;
      this.posY[slot] = this.posY[slot]! - dy;
      this.posZ[slot] = this.posZ[slot]! - dz;
    }
  }

  clear(): void {
    this.count = 0;
    this.head = 0;
  }
}

export class RampPool implements RampPoolView {
  count = 0;
  readonly capacity: number;
  readonly defIds: string[];
  readonly segmentIds: Int32Array;
  readonly posX: Float32Array;
  readonly posY: Float32Array;
  readonly posZ: Float32Array;
  readonly yawRad: Float32Array;
  readonly pitchRad: Float32Array;
  readonly width: Float32Array;
  readonly length: Float32Array;
  readonly height: Float32Array;
  readonly lipPitchBoostDeg: Float32Array;
  private readonly copySchema: PoolCopySchema;

  constructor(capacity = MAX_RAMPS) {
    this.capacity = capacity;
    this.defIds = new Array<string>(capacity).fill('');
    this.segmentIds = new Int32Array(capacity);
    this.posX = new Float32Array(capacity);
    this.posY = new Float32Array(capacity);
    this.posZ = new Float32Array(capacity);
    this.yawRad = new Float32Array(capacity);
    this.pitchRad = new Float32Array(capacity);
    this.width = new Float32Array(capacity);
    this.length = new Float32Array(capacity);
    this.height = new Float32Array(capacity);
    this.lipPitchBoostDeg = new Float32Array(capacity);
    this.copySchema = {
      strings: [this.defIds],
      numeric: [
        this.segmentIds, this.posX, this.posY, this.posZ, this.yawRad,
        this.pitchRad, this.width, this.length, this.height, this.lipPitchBoostDeg,
      ],
    };
  }

  add(
    defId: string,
    segmentId: number,
    posX: number,
    posY: number,
    posZ: number,
    yawRad: number,
    pitchRad: number,
    width: number,
    length: number,
    height: number,
    lipPitchBoostDeg: number,
  ): number {
    if (this.count >= this.capacity) return -1;
    const i = this.count++;
    this.defIds[i] = defId;
    this.segmentIds[i] = segmentId;
    this.posX[i] = posX;
    this.posY[i] = posY;
    this.posZ[i] = posZ;
    this.yawRad[i] = yawRad;
    this.pitchRad[i] = pitchRad;
    this.width[i] = width;
    this.length[i] = length;
    this.height[i] = height;
    this.lipPitchBoostDeg[i] = lipPitchBoostDeg;
    return i;
  }

  pruneBySegment(segmentId: number, onSwapRemove?: PoolSwapRemoveCallback): void {
    prunePoolBySegment(this, this.copySchema, segmentId, 'ramp', onSwapRemove);
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    shiftPoolXYZ(this.count, this.posX, this.posY, this.posZ, dx, dy, dz);
  }

  clear(): void {
    this.count = 0;
  }
}

export class StructurePool implements StructurePoolView {
  count = 0;
  readonly capacity: number;
  readonly defIds: string[];
  readonly segmentIds: Int32Array;
  readonly posX: Float32Array;
  readonly posY: Float32Array;
  readonly posZ: Float32Array;
  readonly yawRad: Float32Array;
  readonly halfWidth: Float32Array;
  readonly halfDepth: Float32Array;
  readonly height: Float32Array;
  readonly skirtDepth: Float32Array;
  readonly boundingRadius: Float32Array;
  readonly lethalFlags: Uint8Array;
  readonly presentsDropped: Uint8Array;
  readonly speedRetention: Float32Array;
  readonly recoveryModes: Uint8Array;
  readonly cameraLiftFlags: Uint8Array;
  private readonly copySchema: PoolCopySchema;

  constructor(capacity = MAX_STRUCTURES) {
    this.capacity = capacity;
    this.defIds = new Array<string>(capacity).fill('');
    this.segmentIds = new Int32Array(capacity);
    this.posX = new Float32Array(capacity);
    this.posY = new Float32Array(capacity);
    this.posZ = new Float32Array(capacity);
    this.yawRad = new Float32Array(capacity);
    this.halfWidth = new Float32Array(capacity);
    this.halfDepth = new Float32Array(capacity);
    this.height = new Float32Array(capacity);
    this.skirtDepth = new Float32Array(capacity);
    this.boundingRadius = new Float32Array(capacity);
    this.lethalFlags = new Uint8Array(capacity);
    this.presentsDropped = new Uint8Array(capacity);
    this.speedRetention = new Float32Array(capacity);
    this.recoveryModes = new Uint8Array(capacity);
    this.cameraLiftFlags = new Uint8Array(capacity);
    this.copySchema = {
      strings: [this.defIds],
      numeric: [
        this.segmentIds, this.posX, this.posY, this.posZ, this.yawRad,
        this.halfWidth, this.halfDepth, this.height, this.skirtDepth,
        this.boundingRadius, this.lethalFlags, this.presentsDropped,
        this.speedRetention, this.recoveryModes, this.cameraLiftFlags,
      ],
    };
  }

  add(
    defId: string,
    segmentId: number,
    posX: number,
    posY: number,
    posZ: number,
    yawRad: number,
    halfWidth: number,
    halfDepth: number,
    height: number,
    skirtDepth: number,
    boundingRadius: number,
    lethal: boolean,
    presentsDropped: number,
    speedRetention: number,
    recoveryMode: number = STRUCTURE_RECOVERY_AIRLIFT,
    cameraLift: number = 1,
  ): number {
    if (this.count >= this.capacity) return -1;
    const i = this.count++;
    this.defIds[i] = defId;
    this.segmentIds[i] = segmentId;
    this.posX[i] = posX;
    this.posY[i] = posY;
    this.posZ[i] = posZ;
    this.yawRad[i] = yawRad;
    this.halfWidth[i] = halfWidth;
    this.halfDepth[i] = halfDepth;
    this.height[i] = height;
    this.skirtDepth[i] = skirtDepth;
    this.boundingRadius[i] = boundingRadius;
    this.lethalFlags[i] = lethal ? 1 : 0;
    this.presentsDropped[i] = presentsDropped;
    this.speedRetention[i] = speedRetention;
    this.recoveryModes[i] = recoveryMode;
    this.cameraLiftFlags[i] = cameraLift;
    return i;
  }

  pruneBySegment(segmentId: number, onSwapRemove?: PoolSwapRemoveCallback): void {
    prunePoolBySegment(this, this.copySchema, segmentId, 'structure', onSwapRemove);
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    shiftPoolXYZ(this.count, this.posX, this.posY, this.posZ, dx, dy, dz);
  }

  clear(): void {
    this.count = 0;
  }
}

const SLALOM_BEND_OMEGA = 3.8;
const SLALOM_BEND_ZETA = 0.32;
const SLALOM_BEND_MAX_LEVEL_RAD = 1.50;
const SLALOM_BEND_MAX_DOWNHILL_RAD = 1.68;
const SLALOM_BEND_KICK_RAD = 0.48;
const SLALOM_BEND_COOLDOWN_SEC = 0.22;

function slalomMaxBendRad(bz: number, mag: number): number {
  if (mag <= 1e-6 || bz >= 0) return SLALOM_BEND_MAX_LEVEL_RAD;
  const downhillT = clamp(-bz / mag, 0, 1);
  return lerp(SLALOM_BEND_MAX_LEVEL_RAD, SLALOM_BEND_MAX_DOWNHILL_RAD, downhillT);
}

export class SlalomGatePool implements SlalomGatePoolView {
  count = 0;
  readonly capacity: number;
  readonly segmentIds: Int32Array;
  readonly posX: Float32Array;
  readonly posY: Float32Array;
  readonly posZ: Float32Array;
  readonly leftPosY: Float32Array;
  readonly rightPosY: Float32Array;
  readonly yawRad: Float32Array;
  readonly halfWidth: Float32Array;
  readonly tiltRad: Float32Array;
  readonly colorCode: Uint8Array;
  readonly markerStyle: Uint8Array;
  readonly pointMultiplier: Float32Array;
  readonly passed: Uint8Array;
  readonly prevLeftBendX: Float32Array;
  readonly prevLeftBendZ: Float32Array;
  readonly leftBendX: Float32Array;
  readonly leftBendZ: Float32Array;
  readonly prevRightBendX: Float32Array;
  readonly prevRightBendZ: Float32Array;
  readonly rightBendX: Float32Array;
  readonly rightBendZ: Float32Array;
  private readonly leftBendVelX: Float32Array;
  private readonly leftBendVelZ: Float32Array;
  private readonly rightBendVelX: Float32Array;
  private readonly rightBendVelZ: Float32Array;
  private readonly leftHitCooldown: Float32Array;
  private readonly rightHitCooldown: Float32Array;
  private anyBendActive = false;
  private prevBendNeedsZeroSync = false;
  private readonly copySchema: PoolCopySchema;

  constructor(capacity = MAX_SLALOM_GATES) {
    this.capacity = capacity;
    this.segmentIds = new Int32Array(capacity);
    this.posX = new Float32Array(capacity);
    this.posY = new Float32Array(capacity);
    this.posZ = new Float32Array(capacity);
    this.leftPosY = new Float32Array(capacity);
    this.rightPosY = new Float32Array(capacity);
    this.yawRad = new Float32Array(capacity);
    this.halfWidth = new Float32Array(capacity);
    this.tiltRad = new Float32Array(capacity);
    this.colorCode = new Uint8Array(capacity);
    this.markerStyle = new Uint8Array(capacity);
    this.pointMultiplier = new Float32Array(capacity);
    this.passed = new Uint8Array(capacity);
    this.prevLeftBendX = new Float32Array(capacity);
    this.prevLeftBendZ = new Float32Array(capacity);
    this.leftBendX = new Float32Array(capacity);
    this.leftBendZ = new Float32Array(capacity);
    this.prevRightBendX = new Float32Array(capacity);
    this.prevRightBendZ = new Float32Array(capacity);
    this.rightBendX = new Float32Array(capacity);
    this.rightBendZ = new Float32Array(capacity);
    this.leftBendVelX = new Float32Array(capacity);
    this.leftBendVelZ = new Float32Array(capacity);
    this.rightBendVelX = new Float32Array(capacity);
    this.rightBendVelZ = new Float32Array(capacity);
    this.leftHitCooldown = new Float32Array(capacity);
    this.rightHitCooldown = new Float32Array(capacity);
    this.copySchema = {
      numeric: [
        this.segmentIds, this.posX, this.posY, this.posZ,
        this.leftPosY, this.rightPosY,
        this.yawRad, this.halfWidth, this.tiltRad, this.colorCode, this.markerStyle,
        this.pointMultiplier, this.passed,
        this.prevLeftBendX, this.prevLeftBendZ, this.leftBendX, this.leftBendZ,
        this.prevRightBendX, this.prevRightBendZ, this.rightBendX, this.rightBendZ,
        this.leftBendVelX, this.leftBendVelZ, this.rightBendVelX, this.rightBendVelZ,
        this.leftHitCooldown, this.rightHitCooldown,
      ],
    };
  }

  add(
    segmentId: number,
    posX: number,
    posY: number,
    posZ: number,
    yawRad: number,
    halfWidth: number,
    colorCode: number,
    leftPosY = posY,
    rightPosY = posY,
    markerStyle = 0,
    tiltRad = 0,
    pointMultiplier = GOLDEN_GLOW_TUNING.pointMultiplier,
  ): number {
    if (this.count >= this.capacity) return -1;
    const i = this.count++;
    this.segmentIds[i] = segmentId;
    this.posX[i] = posX;
    this.posY[i] = posY;
    this.posZ[i] = posZ;
    this.leftPosY[i] = leftPosY;
    this.rightPosY[i] = rightPosY;
    this.yawRad[i] = yawRad;
    this.halfWidth[i] = halfWidth;
    this.tiltRad[i] = tiltRad;
    this.colorCode[i] = colorCode;
    this.markerStyle[i] = markerStyle;
    this.pointMultiplier[i] =
      Number.isFinite(pointMultiplier) && pointMultiplier >= 1
        ? pointMultiplier
        : GOLDEN_GLOW_TUNING.pointMultiplier;
    this.passed[i] = 0;
    this.prevLeftBendX[i] = 0;
    this.prevLeftBendZ[i] = 0;
    this.leftBendX[i] = 0;
    this.leftBendZ[i] = 0;
    this.prevRightBendX[i] = 0;
    this.prevRightBendZ[i] = 0;
    this.rightBendX[i] = 0;
    this.rightBendZ[i] = 0;
    this.leftBendVelX[i] = 0;
    this.leftBendVelZ[i] = 0;
    this.rightBendVelX[i] = 0;
    this.rightBendVelZ[i] = 0;
    this.leftHitCooldown[i] = 0;
    this.rightHitCooldown[i] = 0;
    return i;
  }

  capturePreviousBends(): void {
    if (!this.anyBendActive && !this.prevBendNeedsZeroSync) return;
    const n = this.count;
    for (let i = 0; i < n; i++) {
      this.prevLeftBendX[i] = this.leftBendX[i]!;
      this.prevLeftBendZ[i] = this.leftBendZ[i]!;
      this.prevRightBendX[i] = this.rightBendX[i]!;
      this.prevRightBendZ[i] = this.rightBendZ[i]!;
    }
    if (!this.anyBendActive) {
      this.prevBendNeedsZeroSync = false;
    }
  }

  triggerPoleBend(
    idx: number,
    side: 0 | 1,
    localDirX: number,
    localDirZ: number,
    skierSpeedMps: number,
  ): boolean {
    if (idx < 0 || idx >= this.count) return false;
    const cooldownArr = side === 0 ? this.leftHitCooldown : this.rightHitCooldown;
    if (cooldownArr[idx]! > 0) return false;

    const dirLen = Math.hypot(localDirX, localDirZ);
    const dx = dirLen > 1e-4 ? localDirX / dirLen : 0;
    const dz = dirLen > 1e-4 ? localDirZ / dirLen : -1;

    const bendX = side === 0 ? this.leftBendX : this.rightBendX;
    const bendZ = side === 0 ? this.leftBendZ : this.rightBendZ;
    const velX = side === 0 ? this.leftBendVelX : this.rightBendVelX;
    const velZ = side === 0 ? this.leftBendVelZ : this.rightBendVelZ;

    const impulse = lerp(12.5, 22.0, clamp((skierSpeedMps - 4) / 20, 0, 1));
    let nx = bendX[idx]! + dx * SLALOM_BEND_KICK_RAD;
    let nz = bendZ[idx]! + dz * SLALOM_BEND_KICK_RAD;
    const bMag = Math.hypot(nx, nz);
    const maxRad = slalomMaxBendRad(nz, bMag);
    if (bMag > maxRad) {
      const s = maxRad / bMag;
      nx *= s;
      nz *= s;
    }
    bendX[idx] = nx;
    bendZ[idx] = nz;
    velX[idx] = velX[idx]! + dx * impulse;
    velZ[idx] = velZ[idx]! + dz * impulse;
    cooldownArr[idx] = SLALOM_BEND_COOLDOWN_SEC;
    this.anyBendActive = true;
    return true;
  }

  stepBends(dt: number): void {
    const n = this.count;
    if (!this.anyBendActive || n === 0 || dt <= 0) return;
    const substeps = dt > 0.025 ? 2 : 1;
    const subDt = dt / substeps;
    const k = SLALOM_BEND_OMEGA * SLALOM_BEND_OMEGA;
    const c = 2 * SLALOM_BEND_ZETA * SLALOM_BEND_OMEGA;
    let stillActive = false;

    for (let i = 0; i < n; i++) {
      const lc = this.leftHitCooldown[i]!;
      if (lc > 0) {
        const nextLc = Math.max(0, lc - dt);
        this.leftHitCooldown[i] = nextLc;
        if (nextLc > 0) stillActive = true;
      }
      const rc = this.rightHitCooldown[i]!;
      if (rc > 0) {
        const nextRc = Math.max(0, rc - dt);
        this.rightHitCooldown[i] = nextRc;
        if (nextRc > 0) stillActive = true;
      }

      if (
        this.leftBendX[i] !== 0 ||
        this.leftBendZ[i] !== 0 ||
        this.leftBendVelX[i] !== 0 ||
        this.leftBendVelZ[i] !== 0
      ) {
        let bx = this.leftBendX[i]!;
        let bz = this.leftBendZ[i]!;
        let vx = this.leftBendVelX[i]!;
        let vz = this.leftBendVelZ[i]!;
        for (let s = 0; s < substeps; s++) {
          vx += (-k * bx - c * vx) * subDt;
          vz += (-k * bz - c * vz) * subDt;
          bx += vx * subDt;
          bz += vz * subDt;
          const mag = Math.hypot(bx, bz);
          const maxRad = slalomMaxBendRad(bz, mag);
          if (mag > maxRad) {
            const sc = maxRad / mag;
            bx *= sc;
            bz *= sc;
            const outV = (vx * bx + vz * bz) / maxRad;
            if (outV > 0) {
              vx -= (bx / maxRad) * outV;
              vz -= (bz / maxRad) * outV;
            }
          }
        }
        if (Math.hypot(bx, bz) < 1e-3 && Math.hypot(vx, vz) < 1e-2) {
          this.leftBendX[i] = 0;
          this.leftBendZ[i] = 0;
          this.leftBendVelX[i] = 0;
          this.leftBendVelZ[i] = 0;
        } else {
          this.leftBendX[i] = bx;
          this.leftBendZ[i] = bz;
          this.leftBendVelX[i] = vx;
          this.leftBendVelZ[i] = vz;
          stillActive = true;
        }
      }

      if (
        this.rightBendX[i] !== 0 ||
        this.rightBendZ[i] !== 0 ||
        this.rightBendVelX[i] !== 0 ||
        this.rightBendVelZ[i] !== 0
      ) {
        let bx = this.rightBendX[i]!;
        let bz = this.rightBendZ[i]!;
        let vx = this.rightBendVelX[i]!;
        let vz = this.rightBendVelZ[i]!;
        for (let s = 0; s < substeps; s++) {
          vx += (-k * bx - c * vx) * subDt;
          vz += (-k * bz - c * vz) * subDt;
          bx += vx * subDt;
          bz += vz * subDt;
          const mag = Math.hypot(bx, bz);
          const maxRad = slalomMaxBendRad(bz, mag);
          if (mag > maxRad) {
            const sc = maxRad / mag;
            bx *= sc;
            bz *= sc;
            const outV = (vx * bx + vz * bz) / maxRad;
            if (outV > 0) {
              vx -= (bx / maxRad) * outV;
              vz -= (bz / maxRad) * outV;
            }
          }
        }
        if (Math.hypot(bx, bz) < 1e-3 && Math.hypot(vx, vz) < 1e-2) {
          this.rightBendX[i] = 0;
          this.rightBendZ[i] = 0;
          this.rightBendVelX[i] = 0;
          this.rightBendVelZ[i] = 0;
        } else {
          this.rightBendX[i] = bx;
          this.rightBendZ[i] = bz;
          this.rightBendVelX[i] = vx;
          this.rightBendVelZ[i] = vz;
          stillActive = true;
        }
      }
    }
    if (!stillActive) {
      this.anyBendActive = false;
      this.prevBendNeedsZeroSync = true;
    }
  }

  pruneBySegment(segmentId: number): void {
    prunePoolBySegment(this, this.copySchema, segmentId);
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    shiftPoolXYZ(this.count, this.posX, this.posY, this.posZ, dx, dy, dz);
    for (let i = 0; i < this.count; i++) {
      this.leftPosY[i] = this.leftPosY[i]! - dy;
      this.rightPosY[i] = this.rightPosY[i]! - dy;
    }
  }

  clear(): void {
    this.count = 0;
    this.anyBendActive = false;
    this.prevBendNeedsZeroSync = false;
  }
}

export class RideableDeckPool implements RideableDeckPoolView {
  count = 0;
  readonly capacity: number;
  readonly defIds: string[];
  readonly segmentIds: Int32Array;
  readonly posX: Float32Array;
  readonly posY: Float32Array;
  readonly posZ: Float32Array;
  readonly yawRad: Float32Array;
  readonly pitchRad: Float32Array;
  readonly width: Float32Array;
  readonly length: Float32Array;
  readonly archDrop: Float32Array;
  readonly apronLength: Float32Array;
  readonly guardrailHeight: Float32Array;
  readonly surfaceTypeCode: Uint8Array;
  private readonly copySchema: PoolCopySchema;

  constructor(capacity = MAX_DECKS) {
    this.capacity = capacity;
    this.defIds = new Array<string>(capacity).fill('');
    this.segmentIds = new Int32Array(capacity);
    this.posX = new Float32Array(capacity);
    this.posY = new Float32Array(capacity);
    this.posZ = new Float32Array(capacity);
    this.yawRad = new Float32Array(capacity);
    this.pitchRad = new Float32Array(capacity);
    this.width = new Float32Array(capacity);
    this.length = new Float32Array(capacity);
    this.archDrop = new Float32Array(capacity);
    this.apronLength = new Float32Array(capacity);
    this.guardrailHeight = new Float32Array(capacity);
    this.surfaceTypeCode = new Uint8Array(capacity);
    this.copySchema = {
      strings: [this.defIds],
      numeric: [
        this.segmentIds, this.posX, this.posY, this.posZ, this.yawRad, this.pitchRad,
        this.width, this.length, this.archDrop, this.apronLength,
        this.guardrailHeight, this.surfaceTypeCode,
      ],
    };
  }

  add(
    defId: string,
    segmentId: number,
    posX: number,
    posY: number,
    posZ: number,
    yawRad: number,
    pitchRad: number,
    width: number,
    length: number,
    archDrop: number,
    apronLength: number,
    guardrailHeight: number,
    surfaceTypeCode = 0,
  ): number {
    if (this.count >= this.capacity) return -1;
    const i = this.count++;
    this.defIds[i] = defId;
    this.segmentIds[i] = segmentId;
    this.posX[i] = posX;
    this.posY[i] = posY;
    this.posZ[i] = posZ;
    this.yawRad[i] = yawRad;
    this.pitchRad[i] = pitchRad;
    this.width[i] = width;
    this.length[i] = length;
    this.archDrop[i] = archDrop;
    this.apronLength[i] = apronLength;
    this.guardrailHeight[i] = guardrailHeight;
    this.surfaceTypeCode[i] = surfaceTypeCode;
    return i;
  }

  pruneBySegment(segmentId: number, onSwapRemove?: PoolSwapRemoveCallback): void {
    prunePoolBySegment(this, this.copySchema, segmentId, 'deck', onSwapRemove);
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    shiftPoolXYZ(this.count, this.posX, this.posY, this.posZ, dx, dy, dz);
  }

  clear(): void {
    this.count = 0;
  }
}

export class SpeedPatchPool implements SpeedPatchPoolView {
  count = 0;
  readonly capacity: number;
  readonly sampleCount: number;
  version = 0;
  readonly segmentIds: Int32Array;
  readonly posX: Float32Array;
  readonly posY: Float32Array;
  readonly posZ: Float32Array;
  readonly boundingRadius: Float32Array;
  readonly length: Float32Array;
  readonly halfWidth: Float32Array;
  readonly strength: Float32Array;
  readonly kind: Uint8Array;
  readonly centerX: Float32Array;
  readonly centerY: Float32Array;
  readonly centerZ: Float32Array;
  readonly leftX: Float32Array;
  readonly leftY: Float32Array;
  readonly leftZ: Float32Array;
  readonly rightX: Float32Array;
  readonly rightY: Float32Array;
  readonly rightZ: Float32Array;
  readonly normalX: Float32Array;
  readonly normalY: Float32Array;
  readonly normalZ: Float32Array;

  private readonly scalarSchema: PoolCopySchema;
  private readonly sampleBuffers: readonly Float32Array[];

  constructor(capacity = MAX_SPEED_PATCHES, sampleCount = SPEED_PATCH_SAMPLE_COUNT) {
    this.capacity = capacity;
    this.sampleCount = sampleCount;
    this.segmentIds = new Int32Array(capacity);
    this.posX = new Float32Array(capacity);
    this.posY = new Float32Array(capacity);
    this.posZ = new Float32Array(capacity);
    this.boundingRadius = new Float32Array(capacity);
    this.length = new Float32Array(capacity);
    this.halfWidth = new Float32Array(capacity);
    this.strength = new Float32Array(capacity);
    this.kind = new Uint8Array(capacity);

    const totalSamples = capacity * sampleCount;
    this.centerX = new Float32Array(totalSamples);
    this.centerY = new Float32Array(totalSamples);
    this.centerZ = new Float32Array(totalSamples);
    this.leftX = new Float32Array(totalSamples);
    this.leftY = new Float32Array(totalSamples);
    this.leftZ = new Float32Array(totalSamples);
    this.rightX = new Float32Array(totalSamples);
    this.rightY = new Float32Array(totalSamples);
    this.rightZ = new Float32Array(totalSamples);
    this.normalX = new Float32Array(totalSamples);
    this.normalY = new Float32Array(totalSamples).fill(1);
    this.normalZ = new Float32Array(totalSamples);

    this.scalarSchema = {
      numeric: [
        this.segmentIds,
        this.posX,
        this.posY,
        this.posZ,
        this.boundingRadius,
        this.length,
        this.halfWidth,
        this.strength,
        this.kind,
      ],
    };
    this.sampleBuffers = [
      this.centerX,
      this.centerY,
      this.centerZ,
      this.leftX,
      this.leftY,
      this.leftZ,
      this.rightX,
      this.rightY,
      this.rightZ,
      this.normalX,
      this.normalY,
      this.normalZ,
    ];
  }

  add(
    segmentId: number,
    length: number,
    halfWidth: number,
    strength: number,
    kind: 0 | 1,
    centerX: ArrayLike<number>,
    centerY: ArrayLike<number>,
    centerZ: ArrayLike<number>,
    leftX: ArrayLike<number>,
    leftY: ArrayLike<number>,
    leftZ: ArrayLike<number>,
    rightX: ArrayLike<number>,
    rightY: ArrayLike<number>,
    rightZ: ArrayLike<number>,
    normalX: ArrayLike<number>,
    normalY: ArrayLike<number>,
    normalZ: ArrayLike<number>,
  ): number {
    if (this.count >= this.capacity) return -1;
    const i = this.count++;
    const S = this.sampleCount;
    const base = i * S;

    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    for (let r = 0; r < S; r++) {
      const dst = base + r;
      const cx = centerX[r]!;
      const cy = centerY[r]!;
      const cz = centerZ[r]!;
      this.centerX[dst] = cx;
      this.centerY[dst] = cy;
      this.centerZ[dst] = cz;
      this.leftX[dst] = leftX[r]!;
      this.leftY[dst] = leftY[r]!;
      this.leftZ[dst] = leftZ[r]!;
      this.rightX[dst] = rightX[r]!;
      this.rightY[dst] = rightY[r]!;
      this.rightZ[dst] = rightZ[r]!;
      this.normalX[dst] = normalX[r]!;
      this.normalY[dst] = normalY[r]!;
      this.normalZ[dst] = normalZ[r]!;
      sumX += cx;
      sumY += cy;
      sumZ += cz;
    }

    const invS = 1 / S;
    const midX = sumX * invS;
    const midY = sumY * invS;
    const midZ = sumZ * invS;
    let maxDistSq = 0;
    for (let r = 0; r < S; r++) {
      const dst = base + r;
      const dcx = this.centerX[dst]! - midX;
      const dcz = this.centerZ[dst]! - midZ;
      const cSq = dcx * dcx + dcz * dcz;
      if (cSq > maxDistSq) maxDistSq = cSq;

      const dlx = this.leftX[dst]! - midX;
      const dlz = this.leftZ[dst]! - midZ;
      const lSq = dlx * dlx + dlz * dlz;
      if (lSq > maxDistSq) maxDistSq = lSq;

      const drx = this.rightX[dst]! - midX;
      const drz = this.rightZ[dst]! - midZ;
      const rSq = drx * drx + drz * drz;
      if (rSq > maxDistSq) maxDistSq = rSq;
    }

    this.segmentIds[i] = segmentId;
    this.posX[i] = midX;
    this.posY[i] = midY;
    this.posZ[i] = midZ;
    this.boundingRadius[i] = Math.sqrt(maxDistSq) + 0.5;
    this.length[i] = length;
    this.halfWidth[i] = halfWidth;
    this.strength[i] = strength;
    this.kind[i] = kind;
    this.version++;
    return i;
  }

  pruneBySegment(segmentId: number, onSwapRemove?: PoolSwapRemoveCallback): void {
    const S = this.sampleCount;
    let prunedAny = false;
    let i = 0;
    while (i < this.count) {
      if (this.segmentIds[i] === segmentId) {
        const last = swapRemovePoolRow(this, this.scalarSchema, i);
        if (i !== last) {
          const dstBase = i * S;
          const srcBase = last * S;
          for (let b = 0; b < this.sampleBuffers.length; b++) {
            const buf = this.sampleBuffers[b]!;
            for (let r = 0; r < S; r++) {
              buf[dstBase + r] = buf[srcBase + r]!;
            }
          }
        }
        onSwapRemove?.('speedPatch', i, last);
        prunedAny = true;
      } else {
        i++;
      }
    }
    if (prunedAny) {
      this.version++;
    }
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    if (this.count <= 0) return;
    shiftPoolXYZ(this.count, this.posX, this.posY, this.posZ, dx, dy, dz);
    const sampleCountTotal = this.count * this.sampleCount;
    shiftPoolXYZ(sampleCountTotal, this.centerX, this.centerY, this.centerZ, dx, dy, dz);
    shiftPoolXYZ(sampleCountTotal, this.leftX, this.leftY, this.leftZ, dx, dy, dz);
    shiftPoolXYZ(sampleCountTotal, this.rightX, this.rightY, this.rightZ, dx, dy, dz);
    this.version++;
  }

  clear(): void {
    this.count = 0;
    this.version++;
  }
}

export class EntityPools implements EntityPoolViews {
  readonly hazards = new HazardPool();
  readonly presents = new PresentPool();
  readonly tossedPresents = new TossedPresentPool();
  readonly deliveryZones = new DeliveryZonePool();
  readonly creatures = new CreaturePool();
  readonly skiTracks = new SkiTrackPool();
  readonly ramps = new RampPool();
  readonly structures = new StructurePool();
  readonly slalomGates = new SlalomGatePool();
  readonly decks = new RideableDeckPool();
  readonly speedPatches = new SpeedPatchPool();

  capturePreviousPoses(): void {
    this.presents.capturePrevious();
    this.tossedPresents.capturePrevious();
    this.creatures.capturePrevious();
    this.slalomGates.capturePreviousBends();
  }

  pruneBySegment(segmentId: number, onSwapRemove?: PoolSwapRemoveCallback): void {
    this.hazards.pruneBySegment(segmentId, onSwapRemove);
    this.presents.pruneBySegment(segmentId);
    this.deliveryZones.pruneBySegment(segmentId);
    this.creatures.pruneBySegment(segmentId, onSwapRemove);
    this.ramps.pruneBySegment(segmentId, onSwapRemove);
    this.structures.pruneBySegment(segmentId, onSwapRemove);
    this.slalomGates.pruneBySegment(segmentId);
    this.decks.pruneBySegment(segmentId, onSwapRemove);
    this.speedPatches.pruneBySegment(segmentId, onSwapRemove);
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    this.hazards.shiftOrigin(dx, dy, dz);
    this.presents.shiftOrigin(dx, dy, dz);
    this.tossedPresents.shiftOrigin(dx, dy, dz);
    this.deliveryZones.shiftOrigin(dx, dy, dz);
    this.creatures.shiftOrigin(dx, dy, dz);
    this.skiTracks.shiftOrigin(dx, dy, dz);
    this.ramps.shiftOrigin(dx, dy, dz);
    this.structures.shiftOrigin(dx, dy, dz);
    this.slalomGates.shiftOrigin(dx, dy, dz);
    this.decks.shiftOrigin(dx, dy, dz);
    this.speedPatches.shiftOrigin(dx, dy, dz);
  }

  clear(): void {
    this.hazards.clear();
    this.presents.clear();
    this.tossedPresents.clear();
    this.deliveryZones.clear();
    this.creatures.clear();
    this.skiTracks.clear();
    this.ramps.clear();
    this.structures.clear();
    this.slalomGates.clear();
    this.decks.clear();
    this.speedPatches.clear();
  }
}
