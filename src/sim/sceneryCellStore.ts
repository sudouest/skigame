import { SCENERY_SPAWN_SPECS } from '../content/cameraClearance';
import {
  applySceneryVariantProportions,
  computeOffPisteRockSnowChance,
  computeScenerySlopeSinkY,
  computeStageSceneryDensity,
  DEFAULT_SCENERY_TIER_RULES,
  pickOffPisteRockArchetype,
  resolveOffPisteSceneryCollider,
  selectWinningSceneryRule,
  type RockArchetype,
  type SceneryCollisionEffect,
  type SceneryEnvSignal,
} from '../content/sceneryRules';
import { getStageDef, resolveStageRockStyle, STAGE_SUNNY_BLUE } from '../content/stages';
import type { ScenerySpeciesKind, StageRockStyle } from '../content/types';
import { clamp, lerp } from '../core/math';
import { fbm2D } from '../core/noise';
import { hashCoords2DU32, SeededRng } from '../core/rng';
import { SpatialGrid } from '../core/spatialGrid';
import {
  createMountainColumnOut,
  createMountainSampleOut,
  MACRO_SPINE_QUERY_PAD_M,
  type MountainColumnOut,
  type MountainSampleOut,
  type SegmentLandmarkRequirement,
  type SpineView,
  type TerrainFieldView,
  type TerrainSegmentView,
  type TrailWindowView,
} from './terrainContracts';

export const SCENERY_CELL_SIZE_M = 32;
export const DEFAULT_SCENERY_STREAM_BUDGET_MS = 2.0;

const SCENERY_CELL_HALF_EXTENT = 4; // 9 x 9 = 81 deterministic 32 m cells (288 m x 288 m)
const SCENERY_FORWARD_SHIFT_M = 48;
const SCENERY_HYSTERESIS_CELLS = 0.2;
const MAX_SCENERY_PER_CELL = 28;
const MAX_NON_VISUAL_COLLISION_CELLS = 16;
const SCENERY_MAX_GROUND_PAD_M = 1.5; // Covers max groundMinRadius * 0.5 (1.1 m) with margin
const SCENERY_PISTE_WEIGHT_MAX = SCENERY_SPAWN_SPECS.pisteWeightMax;
const SCENERY_MIN_NORMAL_Y = SCENERY_SPAWN_SPECS.minNormalY;
const SPINE_BOUNDS_PAD_M = MACRO_SPINE_QUERY_PAD_M;
const NEAR_PRIORITY_RADIUS_CELLS = 2;

const CELL_KEY_BIAS = 0x800000;
const CELL_KEY_STRIDE = 0x1000000;

export function packSceneryCellKey(absCellX: number, absCellZ: number): number {
  const ux = (absCellX + CELL_KEY_BIAS) >>> 0;
  const uz = (absCellZ + CELL_KEY_BIAS) >>> 0;
  return ux * CELL_KEY_STRIDE + uz;
}

export interface HeadlessSceneryItem {
  species: ScenerySpeciesKind;
  localX: number;
  localY: number;
  localZ: number;
  width: number;
  height: number;
  variantRoll: number;
  flipX: boolean;
  rockStyle: StageRockStyle;
  rockArchetype: RockArchetype;
  rockSnowy: boolean;
  yawRad: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  collisionRadius: number;
  collisionHeight: number;
  collisionEffect: SceneryCollisionEffect;
}

export interface SceneryCellRecord {
  key: number;
  absCellX: number;
  absCellZ: number;
  originX: number;
  originY: number;
  originZ: number;
  readonly items: HeadlessSceneryItem[];
  itemCount: number;
  populated: boolean;
  dirty: boolean;
  inVisualWindow: boolean;
  populationSeq: number;
  priority: number;
  distCellsSq: number;
}

export interface SceneryFieldView {
  readonly managedBySimulation: boolean;
  readonly sceneryRevision: number;
  readonly activeCellCount: number;
  readonly queuedCellCount: number;
  readonly cellsPopulatedTotal: number;
  invalidateForFieldChange(terrainField: TerrainFieldView): void;
  invalidateForLandmarkChange(trailWindow: TrailWindowView, terrainField: TerrainFieldView): void;
  streamVisualCells(
    trailWindow: TrailWindowView,
    terrainField: TerrainFieldView,
    focusX: number,
    focusZ: number,
    camFwdX?: number,
    camFwdZ?: number,
    budgetMs?: number,
    nowMsOverride?: () => number,
  ): void;
  forEachActiveVisualItem(
    visitor: (
      originX: number,
      originY: number,
      originZ: number,
      item: Readonly<HeadlessSceneryItem>,
    ) => boolean | void,
  ): void;
  handleWorldRebased(deltaX: number, deltaY: number, deltaZ: number): void;
  clearAll(): void;
}

export interface SceneryCellStoreOptions {
  readonly nowMs?: () => number;
  readonly halfExtentCells?: number;
  readonly managedBySimulation?: boolean;
}

const compareCellPriority = (a: SceneryCellRecord, b: SceneryCellRecord): number => {
  if (a.populated !== b.populated) return a.populated ? 1 : -1;
  return a.priority - b.priority;
};

const _colScratch: MountainColumnOut = createMountainColumnOut();
const _sampleScratch: MountainSampleOut = createMountainSampleOut();
const _dimsScratch = { width: 0, height: 0 };
const _colliderScratch: {
  collisionRadius: number;
  collisionHeight: number;
  collisionEffect: SceneryCollisionEffect;
} = {
  collisionRadius: 0,
  collisionHeight: 0,
  collisionEffect: 'none',
};

function forEachActiveWindowSegment(
  trailWindow: TrailWindowView,
  visit: (seg: TerrainSegmentView) => void,
): void {
  if (trailWindow.prev) visit(trailWindow.prev);
  visit(trailWindow.curr);
  if (trailWindow.nextLeft) visit(trailWindow.nextLeft);
  if (trailWindow.nextCenter) visit(trailWindow.nextCenter);
  if (trailWindow.nextRight) visit(trailWindow.nextRight);
}

function visitLandmarkList(
  list: readonly SegmentLandmarkRequirement[],
  isLookahead: boolean,
  visit: (lm: SegmentLandmarkRequirement, isLookahead: boolean, index: number) => void,
): void {
  for (let i = 0; i < list.length; i++) {
    visit(list[i]!, isLookahead, i);
  }
}

function visitSegmentAndSpurLandmarks(
  seg: TerrainSegmentView,
  visit: (lm: SegmentLandmarkRequirement, isLookahead: boolean, index: number) => void,
): void {
  visitLandmarkList(seg.landmarks, false, visit);
  const spurs = seg.sideSpurs;
  if (spurs) {
    for (let s = 0; s < spurs.length; s++) {
      visitLandmarkList(spurs[s]!.landmarks, false, visit);
    }
  }
}

function forEachActiveWindowLandmark(
  trailWindow: TrailWindowView,
  visit: (lm: SegmentLandmarkRequirement, isLookahead: boolean, index: number) => void,
): void {
  if (trailWindow.prev) visitSegmentAndSpurLandmarks(trailWindow.prev, visit);
  visitSegmentAndSpurLandmarks(trailWindow.curr, visit);
  if (trailWindow.nextLeft) visitSegmentAndSpurLandmarks(trailWindow.nextLeft, visit);
  if (trailWindow.nextCenter) visitSegmentAndSpurLandmarks(trailWindow.nextCenter, visit);
  if (trailWindow.nextRight) visitSegmentAndSpurLandmarks(trailWindow.nextRight, visit);
  if (trailWindow.lookaheadLandmarks) {
    visitLandmarkList(trailWindow.lookaheadLandmarks, true, visit);
  }
}

/**
 * Single authoritative headless `32 m x 32 m` world-grid scenery cache shared between
 * `CollisionSystem` (off-piste solid trunks & rocks) and `ThreeRenderer` / `SceneryCellStreamer`.
 * Each cell is deterministically generated at most once per invalidation cycle.
 * Zero Three.js imports, zero DOM globals, zero hot-loop heap allocations.
 */
export class SceneryCellStore implements SceneryFieldView {
  readonly managedBySimulation: boolean;
  private readonly nowMs: () => number;
  private readonly halfExtent: number;
  private readonly cells = new Map<number, SceneryCellRecord>();
  private readonly recordPool: SceneryCellRecord[] = [];
  private readonly desiredKeysScratch = new Set<number>();
  private readonly staleKeysScratch: number[] = [];
  private readonly pendingJobsScratch: SceneryCellRecord[] = [];
  private readonly candidateSpinesScratch: SpineView[] = [];
  private readonly groundGridScratch = new SpatialGrid<number>(8);
  private readonly canopyGridScratch = new SpatialGrid<number>(8);
  private readonly rngScratch = new SeededRng(1);
  private readonly envSignalScratch: SceneryEnvSignal = {
    minNormalY: 1,
    distFromTrail: 0,
    relElevation: 0,
    worldNoise01: 0.5,
    lod: 0,
    scenery: STAGE_SUNNY_BLUE.layout.scenery,
  };
  private readonly invSegCtx = { old0: -1, old1: -1, old2: -1, old3: -1, old4: -1, ox: 0, oz: 0 };
  private readonly insLmCtx = { originX: 0, originZ: 0, centerX: 0, centerZ: 0, maxReach: 0 };
  private readonly visitInvalidateSegment = (seg: TerrainSegmentView): void => {
    const c = this.invSegCtx;
    const id = seg.id;
    if (id !== c.old0 && id !== c.old1 && id !== c.old2 && id !== c.old3 && id !== c.old4) {
      this.invalidateCellsOverlappingLandmarks(seg.landmarks, c.ox, c.oz);
      const spurs = seg.sideSpurs;
      if (spurs) {
        for (let s = 0; s < spurs.length; s++) {
          this.invalidateCellsOverlappingLandmarks(spurs[s]!.landmarks, c.ox, c.oz);
        }
      }
    }
  };
  private readonly visitInsertLandmark = (
    lm: SegmentLandmarkRequirement,
    isLookahead: boolean,
    index: number,
  ): void => {
    const c = this.insLmCtx;
    const clearR = Math.max(2.5, lm.clearanceRadius);
    if (
      Math.abs(lm.worldX - c.centerX) > c.maxReach + clearR ||
      Math.abs(lm.worldZ - c.centerZ) > c.maxReach + clearR
    ) {
      return;
    }
    this.groundGridScratch.insert(
      (isLookahead ? 10_000 : 0) + index,
      lm.worldX - c.originX,
      lm.worldZ - c.originZ,
      clearR,
    );
  };

  private readonly centerCell: [number, number] = [NaN, NaN];
  private readonly lastLmSegIds = new Int32Array(5).fill(-2);
  private lastCenterCx = NaN;
  private lastCenterCz = NaN;
  private visualCellCount = 0;
  private nonVisualCellCount = 0;
  private pendingCellCount = 0;
  private _sceneryRevision = 0;
  private _cellsPopulatedTotal = 0;
  private lastWorldSeed = -1;
  private lastCurrSegId = -1;
  private lastCurrSegSeed = -1;
  private lastCurrStageId = '';
  private lastFieldRevision = -1;
  private lastLmLookaheadLen = -1;
  private lastLmLookaheadSig = 0;

  constructor(options: SceneryCellStoreOptions = {}) {
    this.nowMs = options.nowMs ?? (() => performance.now());
    this.halfExtent = Math.max(1, options.halfExtentCells ?? SCENERY_CELL_HALF_EXTENT);
    this.managedBySimulation = options.managedBySimulation ?? false;

    const gridSpan = this.halfExtent * 2 + 1;
    const poolSize = gridSpan * gridSpan + MAX_NON_VISUAL_COLLISION_CELLS + 24;
    for (let i = 0; i < poolSize; i++) {
      this.recordPool.push(this.createEmptyRecord());
    }
  }

  get sceneryRevision(): number {
    return this._sceneryRevision;
  }

  get activeCellCount(): number {
    return this.visualCellCount;
  }

  get queuedCellCount(): number {
    return this.pendingCellCount;
  }

  get cellsPopulatedTotal(): number {
    return this._cellsPopulatedTotal;
  }

  get cachedCellCount(): number {
    return this.cells.size;
  }

  invalidateForFieldChange(terrainField: TerrainFieldView): void {
    const rev = terrainField.fieldRevision;
    if (this.lastFieldRevision === -1 || rev === this.lastFieldRevision) {
      this.lastFieldRevision = rev;
      return;
    }
    this.lastFieldRevision = rev;
    const rects = terrainField.dirtyRects;
    for (const rec of this.cells.values()) {
      if (!rec.populated || rec.dirty) continue;
      if (rects.length === 0) {
        this.invalidateCellRecord(rec);
        continue;
      }
      const cMinX = rec.absCellX * SCENERY_CELL_SIZE_M;
      const cMinZ = rec.absCellZ * SCENERY_CELL_SIZE_M;
      for (let i = 0; i < rects.length; i++) {
        const r = rects[i]!;
        if (
          cMinX + SCENERY_CELL_SIZE_M >= r.minAbsX &&
          cMinX <= r.maxAbsX &&
          cMinZ + SCENERY_CELL_SIZE_M >= r.minAbsZ &&
          cMinZ <= r.maxAbsZ
        ) {
          this.invalidateCellRecord(rec);
          break;
        }
      }
    }
  }

  invalidateForLandmarkChange(
    trailWindow: TrailWindowView,
    terrainField: TerrainFieldView,
  ): void {
    const ids0 = trailWindow.prev?.id ?? -1;
    const ids1 = trailWindow.curr.id;
    const ids2 = trailWindow.nextLeft?.id ?? -1;
    const ids3 = trailWindow.nextCenter?.id ?? -1;
    const ids4 = trailWindow.nextRight?.id ?? -1;
    const look = trailWindow.lookaheadLandmarks;
    const lookLen = look?.length ?? 0;
    const ox = terrainField.originOffsetX;
    const oz = terrainField.originOffsetZ;
    let lookSig = 2166136261;
    if (look) {
      for (let i = 0; i < lookLen; i++) {
        const lm = look[i]!;
        const qx = Math.round((lm.worldX + ox) * 16) | 0;
        const qz = Math.round((lm.worldZ + oz) * 16) | 0;
        const qr = Math.round(lm.clearanceRadius * 16) | 0;
        lookSig = Math.imul(lookSig ^ qx, 16777619);
        lookSig = Math.imul(lookSig ^ qz, 16777619);
        lookSig = Math.imul(lookSig ^ qr, 16777619);
      }
    }
    lookSig = lookSig >>> 0;
    const prev = this.lastLmSegIds;
    if (
      ids0 === prev[0] &&
      ids1 === prev[1] &&
      ids2 === prev[2] &&
      ids3 === prev[3] &&
      ids4 === prev[4] &&
      lookLen === this.lastLmLookaheadLen &&
      lookSig === this.lastLmLookaheadSig
    ) {
      return;
    }

    const hadPrev = prev[1] !== -2;
    const old0 = prev[0]!;
    const old1 = prev[1]!;
    const old2 = prev[2]!;
    const old3 = prev[3]!;
    const old4 = prev[4]!;
    const oldLookLen = this.lastLmLookaheadLen;
    const oldLookSig = this.lastLmLookaheadSig;
    prev[0] = ids0;
    prev[1] = ids1;
    prev[2] = ids2;
    prev[3] = ids3;
    prev[4] = ids4;
    this.lastLmLookaheadLen = lookLen;
    this.lastLmLookaheadSig = lookSig;
    if (!hadPrev || this.cells.size === 0) return;

    const c = this.invSegCtx;
    c.old0 = old0;
    c.old1 = old1;
    c.old2 = old2;
    c.old3 = old3;
    c.old4 = old4;
    c.ox = ox;
    c.oz = oz;
    forEachActiveWindowSegment(trailWindow, this.visitInvalidateSegment);
    if ((lookLen !== oldLookLen || lookSig !== oldLookSig) && look) {
      this.invalidateCellsOverlappingLandmarks(look, ox, oz);
    }
  }

  /**
   * Returns a fresh, populated record for `(absCellX, absCellZ)` — O(1) cache hit when
   * already streamed by the renderer, or lazily populates once for headless/teleport reads.
   * Precondition: callers should invoke `invalidateForFieldChange` and
   * `invalidateForLandmarkChange` before querying if terrain or landmarks may have changed.
   */
  ensureCollisionCell(
    absCellX: number,
    absCellZ: number,
    trailWindow: TrailWindowView,
    terrainField: TerrainFieldView,
  ): Readonly<SceneryCellRecord> {
    this.syncWorldIdentity(trailWindow, terrainField);
    const key = packSceneryCellKey(absCellX, absCellZ);
    const existing = this.cells.get(key);
    if (existing) {
      if (existing.populated && !existing.dirty) {
        return existing;
      }
      const hadItems = existing.populated && existing.itemCount > 0;
      this.populateCell(existing, terrainField, trailWindow);
      if (existing.inVisualWindow && (hadItems || existing.itemCount > 0)) {
        this._sceneryRevision++;
      }
      return existing;
    }

    if (this.nonVisualCellCount >= MAX_NON_VISUAL_COLLISION_CELLS) {
      this.evictFarthestNonVisualCell(absCellX, absCellZ);
    }
    const rec = this.acquireRecord(key, absCellX, absCellZ, false);
    this.cells.set(key, rec);
    this.nonVisualCellCount++;
    this.populateCell(rec, terrainField, trailWindow);
    return rec;
  }

  /**
   * Reconciles active deterministic `32 m x 32 m` visual cells around `(focusX, focusZ)`
   * forward-biased along `(camFwdX, camFwdZ)` within `budgetMs`. Adopts any cells already
   * demand-populated by `ensureCollisionCell` with zero regeneration.
   */
  streamVisualCells(
    trailWindow: TrailWindowView,
    terrainField: TerrainFieldView,
    focusX: number,
    focusZ: number,
    camFwdX = 0,
    camFwdZ = -1,
    budgetMs = DEFAULT_SCENERY_STREAM_BUDGET_MS,
    nowMsOverride?: () => number,
  ): void {
    const clockFn = nowMsOverride ?? this.nowMs;
    const startMs = clockFn();
    const clampedBudgetMs = Math.max(0.5, budgetMs);

    this.syncWorldIdentity(trailWindow, terrainField);
    this.invalidateForFieldChange(terrainField);
    this.invalidateForLandmarkChange(trailWindow, terrainField);

    const fwdLen = Math.hypot(camFwdX, camFwdZ);
    const fx = fwdLen > 1e-4 ? camFwdX / fwdLen : 0;
    const fz = fwdLen > 1e-4 ? camFwdZ / fwdLen : -1;

    const absFocusX = focusX + terrainField.originOffsetX;
    const absFocusZ = focusZ + terrainField.originOffsetZ;
    const biasAbsX = absFocusX + fx * SCENERY_FORWARD_SHIFT_M;
    const biasAbsZ = absFocusZ + fz * SCENERY_FORWARD_SHIFT_M;

    const centerCx = this.stabilizeCell(biasAbsX, 0);
    const centerCz = this.stabilizeCell(biasAbsZ, 1);

    const neighborhoodMoved = centerCx !== this.lastCenterCx || centerCz !== this.lastCenterCz;
    if (!neighborhoodMoved && this.pendingCellCount === 0) {
      return;
    }

    let revisionDirty = false;
    this.pendingJobsScratch.length = 0;

    if (neighborhoodMoved) {
      this.lastCenterCx = centerCx;
      this.lastCenterCz = centerCz;

      // 1. Collect desired deterministic visual cell keys
      this.desiredKeysScratch.clear();
      const he = this.halfExtent;
      for (let cz = centerCz - he; cz <= centerCz + he; cz++) {
        for (let cx = centerCx - he; cx <= centerCx + he; cx++) {
          this.desiredKeysScratch.add(packSceneryCellKey(cx, cz));
        }
      }

      // 2. Prune stale cells outside visual window
      this.staleKeysScratch.length = 0;
      for (const key of this.cells.keys()) {
        if (!this.desiredKeysScratch.has(key)) {
          this.staleKeysScratch.push(key);
        }
      }
      for (let i = 0; i < this.staleKeysScratch.length; i++) {
        const key = this.staleKeysScratch[i]!;
        const rec = this.cells.get(key);
        if (rec) {
          if (rec.inVisualWindow) {
            if (rec.populated && rec.itemCount > 0) {
              revisionDirty = true;
            }
            if (rec.dirty) {
              this.pendingCellCount = Math.max(0, this.pendingCellCount - 1);
            }
            this.visualCellCount = Math.max(0, this.visualCellCount - 1);
          } else {
            this.nonVisualCellCount = Math.max(0, this.nonVisualCellCount - 1);
          }
          this.releaseRecord(rec);
          this.cells.delete(key);
        }
      }

      // 3. Adopt pre-populated collision cells or enqueue missing visual cells nearest-first
      for (let cz = centerCz - he; cz <= centerCz + he; cz++) {
        for (let cx = centerCx - he; cx <= centerCx + he; cx++) {
          const key = packSceneryCellKey(cx, cz);
          const dx = (cx + 0.5) * SCENERY_CELL_SIZE_M - absFocusX;
          const dz = (cz + 0.5) * SCENERY_CELL_SIZE_M - absFocusZ;
          const distSq = dx * dx + dz * dz;
          const dcx = cx - centerCx;
          const dcz = cz - centerCz;
          const distCellsSq = dcx * dcx + dcz * dcz;

          let rec = this.cells.get(key);
          if (!rec) {
            rec = this.acquireRecord(key, cx, cz, true);
            this.cells.set(key, rec);
            this.visualCellCount++;
            this.pendingCellCount++;
          } else if (!rec.inVisualWindow) {
            rec.inVisualWindow = true;
            this.nonVisualCellCount = Math.max(0, this.nonVisualCellCount - 1);
            this.visualCellCount++;
            if (rec.dirty) {
              this.pendingCellCount++;
            } else if (rec.populated && rec.itemCount > 0) {
              revisionDirty = true;
            }
          }
          rec.priority = distSq;
          rec.distCellsSq = distCellsSq;
          if (rec.dirty) {
            this.pendingJobsScratch.push(rec);
          }
        }
      }
    } else if (this.pendingCellCount > 0) {
      for (const rec of this.cells.values()) {
        if (rec.inVisualWindow && rec.dirty) {
          const dx = (rec.absCellX + 0.5) * SCENERY_CELL_SIZE_M - absFocusX;
          const dz = (rec.absCellZ + 0.5) * SCENERY_CELL_SIZE_M - absFocusZ;
          rec.priority = dx * dx + dz * dz;
          this.pendingJobsScratch.push(rec);
        }
      }
    }

    // 4. Populate unbuilt visual cells nearest-first within budget (always populating >= 1 cell if pending)
    if (this.pendingJobsScratch.length > 0) {
      this.pendingJobsScratch.sort(compareCellPriority);
      for (let i = 0; i < this.pendingJobsScratch.length; i++) {
        if (i > 0 && clockFn() - startMs >= clampedBudgetMs) {
          break;
        }
        const rec = this.pendingJobsScratch[i]!;
        const hadItems = rec.populated && rec.itemCount > 0;
        this.populateCell(rec, terrainField, trailWindow);
        if (hadItems || rec.itemCount > 0) {
          revisionDirty = true;
        }
      }
    }

    if (revisionDirty) {
      this._sceneryRevision++;
    }
  }

  /**
   * Emits near-field visual cells first, followed by outer cells so static billboard packing prioritizes
   * foreground scenery if ever approaching `MAX_STATIC_BILLBOARDS`.
   */
  forEachActiveVisualItem(
    visitor: (
      originX: number,
      originY: number,
      originZ: number,
      item: Readonly<HeadlessSceneryItem>,
    ) => boolean | void,
  ): void {
    const nearSq = NEAR_PRIORITY_RADIUS_CELLS * NEAR_PRIORITY_RADIUS_CELLS;

    for (const rec of this.cells.values()) {
      if (!rec.inVisualWindow || !rec.populated || rec.distCellsSq > nearSq) continue;
      const ox = rec.originX;
      const oy = rec.originY;
      const oz = rec.originZ;
      for (let i = 0; i < rec.itemCount; i++) {
        if (visitor(ox, oy, oz, rec.items[i]!) === false) return;
      }
    }

    for (const rec of this.cells.values()) {
      if (!rec.inVisualWindow || !rec.populated || rec.distCellsSq <= nearSq) continue;
      const ox = rec.originX;
      const oy = rec.originY;
      const oz = rec.originZ;
      for (let i = 0; i < rec.itemCount; i++) {
        if (visitor(ox, oy, oz, rec.items[i]!) === false) return;
      }
    }
  }

  /**
   * Translation-only floating-origin rebase handler: shifts cached origins on ALL populated
   * cells (visual and non-visual) with ZERO heightfield re-evaluations.
   */
  handleWorldRebased(deltaX: number, deltaY: number, deltaZ: number): void {
    for (const rec of this.cells.values()) {
      if (!rec.populated) continue;
      rec.originX -= deltaX;
      rec.originY -= deltaY;
      rec.originZ -= deltaZ;
    }
    this._sceneryRevision++;
  }

  clearAll(): void {
    this.centerCell[0] = NaN;
    this.centerCell[1] = NaN;
    this.lastCenterCx = NaN;
    this.lastCenterCz = NaN;
    this.visualCellCount = 0;
    this.nonVisualCellCount = 0;
    this.pendingCellCount = 0;
    this.lastFieldRevision = -1;
    this.lastWorldSeed = -1;
    this.lastCurrSegId = -1;
    this.lastCurrSegSeed = -1;
    this.lastCurrStageId = '';
    this.lastLmSegIds.fill(-2);
    this.lastLmLookaheadLen = -1;
    this.lastLmLookaheadSig = 0;
    for (const rec of this.cells.values()) {
      this.releaseRecord(rec);
    }
    this.candidateSpinesScratch.length = 0;
    this.pendingJobsScratch.length = 0;
    this.cells.clear();
    this._sceneryRevision++;
  }

  private syncWorldIdentity(
    trailWindow: TrailWindowView,
    terrainField: TerrainFieldView,
  ): void {
    const curr = trailWindow.curr;
    if (
      this.lastWorldSeed !== -1 &&
      (terrainField.worldSeed !== this.lastWorldSeed ||
        curr.id < this.lastCurrSegId ||
        (curr.id === this.lastCurrSegId &&
          (curr.seed !== this.lastCurrSegSeed || curr.stageId !== this.lastCurrStageId)))
    ) {
      this.clearAll();
    }
    this.lastWorldSeed = terrainField.worldSeed;
    this.lastCurrSegId = curr.id;
    this.lastCurrSegSeed = curr.seed;
    this.lastCurrStageId = curr.stageId;
  }

  private evictFarthestNonVisualCell(refCx: number, refCz: number): void {
    let worstKey = -1;
    let worstRec: SceneryCellRecord | null = null;
    let worstDistSq = -1;
    for (const rec of this.cells.values()) {
      if (rec.inVisualWindow) continue;
      const dx = rec.absCellX - refCx;
      const dz = rec.absCellZ - refCz;
      const dSq = dx * dx + dz * dz;
      if (dSq > worstDistSq) {
        worstDistSq = dSq;
        worstKey = rec.key;
        worstRec = rec;
      }
    }
    if (worstRec !== null) {
      this.cells.delete(worstKey);
      this.nonVisualCellCount = Math.max(0, this.nonVisualCellCount - 1);
      this.releaseRecord(worstRec);
    }
  }

  private invalidateCellRecord(rec: SceneryCellRecord): void {
    if (!rec.populated || rec.dirty) return;
    rec.dirty = true;
    if (rec.inVisualWindow) {
      this.pendingCellCount++;
    }
  }

  private invalidateCellsOverlappingLandmarks(
    landmarks: readonly {
      readonly worldX: number;
      readonly worldZ: number;
      readonly clearanceRadius: number;
    }[],
    ox: number,
    oz: number,
  ): void {
    for (let i = 0; i < landmarks.length; i++) {
      const lm = landmarks[i]!;
      const r = Math.max(2.5, lm.clearanceRadius) + SCENERY_MAX_GROUND_PAD_M;
      const ax = lm.worldX + ox;
      const az = lm.worldZ + oz;
      for (const rec of this.cells.values()) {
        if (!rec.populated || rec.dirty) continue;
        const cMinX = rec.absCellX * SCENERY_CELL_SIZE_M;
        const cMinZ = rec.absCellZ * SCENERY_CELL_SIZE_M;
        if (
          cMinX + SCENERY_CELL_SIZE_M >= ax - r &&
          cMinX <= ax + r &&
          cMinZ + SCENERY_CELL_SIZE_M >= az - r &&
          cMinZ <= az + r
        ) {
          this.invalidateCellRecord(rec);
        }
      }
    }
  }

  private stabilizeCell(biasAbs: number, axis: 0 | 1): number {
    const raw = biasAbs / SCENERY_CELL_SIZE_M;
    const prev = this.centerCell[axis]!;
    if (Number.isNaN(prev) || Math.abs(raw - (prev + 0.5)) > 0.5 + SCENERY_HYSTERESIS_CELLS) {
      this.centerCell[axis] = Math.floor(raw);
    }
    return this.centerCell[axis]!;
  }

  private populateCell(
    rec: SceneryCellRecord,
    terrainField: TerrainFieldView,
    trailWindow: TrailWindowView,
  ): void {
    try {
      this.populateCellInner(rec, terrainField, trailWindow);
    } finally {
      this.candidateSpinesScratch.length = 0;
    }
  }

  private populateCellInner(
    rec: SceneryCellRecord,
    terrainField: TerrainFieldView,
    trailWindow: TrailWindowView,
  ): void {
    const cellSize = SCENERY_CELL_SIZE_M;
    const absOriginX = rec.absCellX * cellSize;
    const absOriginZ = rec.absCellZ * cellSize;
    const originX = absOriginX - terrainField.originOffsetX;
    const originZ = absOriginZ - terrainField.originOffsetZ;

    terrainField.collectSpinesInBounds(
      originX - 2,
      originX + cellSize + 2,
      originZ - 2,
      originZ + cellSize + 2,
      SPINE_BOUNDS_PAD_M,
      this.candidateSpinesScratch,
    );
    const spines = this.candidateSpinesScratch;

    const originY = terrainField.evaluateHeight(originX, originZ, spines);
    rec.originX = originX;
    rec.originY = originY;
    rec.originZ = originZ;
    rec.itemCount = 0;
    rec.populated = true;
    rec.populationSeq = ++this._cellsPopulatedTotal;
    if (rec.dirty) {
      rec.dirty = false;
      if (rec.inVisualWindow) {
        this.pendingCellCount = Math.max(0, this.pendingCellCount - 1);
      }
    }

    // Probe 5 anchor points (4 corners + center) to find peak biome density across straddling cells
    let maxDensity = 0;
    for (let p = 0; p < 5; p++) {
      const px = p === 4 ? originX + cellSize * 0.5 : originX + (p & 1) * cellSize;
      const pz = p === 4 ? originZ + cellSize * 0.5 : originZ + ((p >> 1) & 1) * cellSize;
      terrainField.evaluateColumn(px, pz, _colScratch, spines);
      const st = getStageDef(_colScratch.nearestStageId) ?? STAGE_SUNNY_BLUE;
      const d = computeStageSceneryDensity(st.layout.scenery);
      if (d > maxDensity) maxDensity = d;
    }

    const targetCount = Math.min(MAX_SCENERY_PER_CELL, Math.round(maxDensity * 22));
    if (targetCount <= 0) {
      return;
    }

    this.groundGridScratch.clear();
    this.canopyGridScratch.clear();
    this.insertActiveLandmarks(
      originX,
      originZ,
      trailWindow,
      originX + cellSize * 0.5,
      originZ + cellSize * 0.5,
      cellSize,
    );

    const cellSeed =
      (hashCoords2DU32(
        rec.absCellX,
        rec.absCellZ,
        (terrainField.worldSeed ^ 0x9e3779b9) >>> 0,
      ) >>>
        0) ||
      1;
    this.rngScratch.setState(cellSeed);

    const noiseSeed = (terrainField.worldSeed ^ 0x51a7) >>> 0;
    const maxAttempts = targetCount * 4;
    let effectiveSlotsUsed = 0;
    let attempts = 0;

    while (
      effectiveSlotsUsed < targetCount &&
      rec.itemCount < MAX_SCENERY_PER_CELL &&
      attempts < maxAttempts
    ) {
      attempts++;
      const localX = this.rngScratch.nextRange(0, cellSize);
      const localZ = this.rngScratch.nextRange(0, cellSize);
      const wx = originX + localX;
      const wz = originZ + localZ;

      terrainField.evaluate(wx, wz, _sampleScratch, spines);
      if (
        _sampleScratch.onPiste ||
        _sampleScratch.pisteWeight > SCENERY_PISTE_WEIGHT_MAX ||
        _sampleScratch.inChasmZone ||
        _sampleScratch.normalY < SCENERY_MIN_NORMAL_Y
      ) {
        continue;
      }

      const localStage = getStageDef(_sampleScratch.nearestStageId) ?? STAGE_SUNNY_BLUE;
      const sceneryCfg = localStage.layout.scenery;
      const groundR = sceneryCfg.groundMinRadius * 0.5;
      const canopyR = sceneryCfg.canopyMinRadius * 0.5;

      if (this.groundGridScratch.hasOverlap(localX, localZ, groundR)) {
        continue;
      }

      const canopyBlocked = this.canopyGridScratch.hasOverlap(localX, localZ, canopyR);
      const absWx = absOriginX + localX;
      const absWz = absOriginZ + localZ;
      const noise01 = clamp(
        fbm2D(absWx * 0.028, absWz * 0.028, noiseSeed, 2, 2.0, 0.5) * 0.5 + 0.5,
        0,
        1,
      );

      this.envSignalScratch.minNormalY = _sampleScratch.normalY;
      this.envSignalScratch.distFromTrail = Math.max(
        0,
        Math.abs(_sampleScratch.nearestSignedX) - _sampleScratch.nearestHalfWidth,
      );
      this.envSignalScratch.relElevation = _sampleScratch.heightY - _sampleScratch.macroY;
      this.envSignalScratch.worldNoise01 = noise01;
      this.envSignalScratch.lod = 0;
      this.envSignalScratch.scenery = sceneryCfg;

      const rules = sceneryCfg.tierRules ?? DEFAULT_SCENERY_TIER_RULES;
      const winner = selectWinningSceneryRule(
        rules,
        this.envSignalScratch,
        canopyBlocked,
        this.rngScratch.next(),
      );
      if (!winner) {
        continue;
      }

      // Count slot before spatial thinning so sparse biome halves stay proportional
      effectiveSlotsUsed++;
      const localDensity = computeStageSceneryDensity(sceneryCfg);
      if (
        maxDensity > 1e-6 &&
        localDensity < maxDensity &&
        !this.rngScratch.nextBool(localDensity / maxDensity)
      ) {
        continue;
      }

      const entryId = 1000 + rec.itemCount;
      this.groundGridScratch.insert(entryId, localX, localZ, groundR);
      if (winner.layer === 'canopy') {
        this.canopyGridScratch.insert(entryId, localX, localZ, canopyR);
      }

      const scaleT = this.rngScratch.next();
      const baseWidth = lerp(winner.widthRange[0], winner.widthRange[1], scaleT);
      const baseHeight = lerp(winner.heightRange[0], winner.heightRange[1], scaleT);
      const variantRoll = this.rngScratch.next();

      const item = rec.items[rec.itemCount++]!;
      applySceneryVariantProportions(winner.species, variantRoll, baseWidth, baseHeight, _dimsScratch);
      const sinkY = computeScenerySlopeSinkY(winner.species, _sampleScratch.normalY, _dimsScratch.width);
      const isRock = winner.species === 'alpine_rock' || winner.species === 'rock_crag';
      const rockStyle = isRock ? resolveStageRockStyle(localStage) : 'boulder';
      const rockArchetype = isRock
        ? pickOffPisteRockArchetype(winner.species, variantRoll, rockStyle)
        : 'large_boulder';
      resolveOffPisteSceneryCollider(
        winner.species,
        baseWidth,
        _dimsScratch.width,
        _dimsScratch.height,
        _colliderScratch,
        isRock ? rockArchetype : undefined,
      );

      item.species = winner.species;
      item.localX = localX;
      item.localY = _sampleScratch.heightY - originY - sinkY;
      item.localZ = localZ;
      item.width = _dimsScratch.width;
      item.height = _dimsScratch.height;
      item.variantRoll = variantRoll;
      item.flipX = this.rngScratch.nextBool(0.5);
      item.collisionRadius = _colliderScratch.collisionRadius;
      item.collisionHeight = _colliderScratch.collisionHeight;
      item.collisionEffect = _colliderScratch.collisionEffect;
      item.rockStyle = rockStyle;
      item.rockArchetype = rockArchetype;

      if (isRock) {
        item.rockSnowy =
          this.rngScratch.next() <
          computeOffPisteRockSnowChance(sceneryCfg.frostedPineChance, _sampleScratch.normalY);
        item.yawRad = this.rngScratch.nextRange(0, Math.PI * 2);
        item.normalX = _sampleScratch.normalX;
        item.normalY = _sampleScratch.normalY;
        item.normalZ = _sampleScratch.normalZ;
      } else {
        item.rockSnowy = false;
        item.yawRad = 0;
        item.normalX = 0;
        item.normalY = 1;
        item.normalZ = 0;
      }
    }
  }

  private insertActiveLandmarks(
    originX: number,
    originZ: number,
    trailWindow: TrailWindowView,
    centerX: number,
    centerZ: number,
    cellSize: number,
  ): void {
    const c = this.insLmCtx;
    c.originX = originX;
    c.originZ = originZ;
    c.centerX = centerX;
    c.centerZ = centerZ;
    c.maxReach = cellSize * 0.75 + 16;
    forEachActiveWindowLandmark(trailWindow, this.visitInsertLandmark);
  }

  private createEmptyRecord(): SceneryCellRecord {
    const items: HeadlessSceneryItem[] = [];
    for (let i = 0; i < MAX_SCENERY_PER_CELL; i++) {
      items.push({
        species: 'pine_green',
        localX: 0,
        localY: 0,
        localZ: 0,
        width: 4,
        height: 6,
        variantRoll: 0,
        flipX: false,
        rockStyle: 'boulder',
        rockArchetype: 'large_boulder',
        rockSnowy: false,
        yawRad: 0,
        normalX: 0,
        normalY: 1,
        normalZ: 0,
        collisionRadius: 0,
        collisionHeight: 0,
        collisionEffect: 'none',
      });
    }
    return {
      key: -1,
      absCellX: 0,
      absCellZ: 0,
      originX: 0,
      originY: 0,
      originZ: 0,
      items,
      itemCount: 0,
      populated: false,
      dirty: false,
      inVisualWindow: false,
      populationSeq: 0,
      priority: 0,
      distCellsSq: 0,
    };
  }

  private acquireRecord(
    key: number,
    absCellX: number,
    absCellZ: number,
    inVisualWindow: boolean,
  ): SceneryCellRecord {
    const rec = this.recordPool.pop() ?? this.createEmptyRecord();
    rec.key = key;
    rec.absCellX = absCellX;
    rec.absCellZ = absCellZ;
    rec.originX = 0;
    rec.originY = 0;
    rec.originZ = 0;
    rec.itemCount = 0;
    rec.populated = false;
    rec.dirty = true;
    rec.inVisualWindow = inVisualWindow;
    rec.populationSeq = 0;
    rec.priority = 0;
    rec.distCellsSq = 0;
    return rec;
  }

  private releaseRecord(rec: SceneryCellRecord): void {
    rec.key = -1;
    rec.absCellX = 0;
    rec.absCellZ = 0;
    rec.itemCount = 0;
    rec.populated = false;
    rec.dirty = false;
    rec.inVisualWindow = false;
    rec.populationSeq = 0;
    rec.priority = 0;
    rec.distCellsSq = 0;
    this.recordPool.push(rec);
  }
}
