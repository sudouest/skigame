import { clamp, smootherstep } from '../core/math';
import {
  createSpineProjectionOut,
  type SpineCorridorSideView,
  type SpineProjectionOut,
  type SpineView,
} from './contracts';
import {
  DOWN_EXT_OVERLAP_PAD_M,
  downExtOverlapsSpineBounds,
  sideOverlapsSpineBounds,
} from './terrainFieldMath';

export interface SpineClearanceEntry {
  readonly spine: SpineView;
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly downExt: Float32Array | null;
  downExtActive: boolean;
}

/**
 * Maintains cross-spine corridor and open-leaf downstream extension clearance masks
 * with incremental add/remove updates keyed by topology `fieldRevision`.
 * Zero Three.js/DOM dependencies and zero hot-loop heap allocations.
 */
export class TerrainClearanceCache {
  private readonly clearScaleCache = new Map<number, SpineClearanceEntry>();
  private readonly activeIdsScratch = new Set<number>();
  private readonly addedIdsScratch = new Set<number>();
  private readonly downRecomputedIdsScratch = new Set<number>();
  private readonly addedSpinesScratch: SpineView[] = [];
  private readonly removedSpinesScratch: SpineView[] = [];
  private readonly projScratch: SpineProjectionOut = createSpineProjectionOut();

  private topologySyncedRevision = -1;
  private syncedSpineCount = -1;
  private syncedFirstId = -1;
  private syncedLastId = -1;

  get(spineId: number): SpineClearanceEntry | undefined {
    return this.clearScaleCache.get(spineId);
  }

  syncIfNeeded(allSpines: readonly SpineView[], fieldRevision: number): void {
    const count = allSpines.length;
    const firstId = count > 0 ? allSpines[0]!.id : -1;
    const lastId = count > 0 ? allSpines[count - 1]!.id : -1;
    if (
      this.topologySyncedRevision === fieldRevision &&
      this.syncedSpineCount === count &&
      this.syncedFirstId === firstId &&
      this.syncedLastId === lastId
    ) {
      return;
    }
    this.rebuild(allSpines, fieldRevision, false);
  }

  rebuild(allSpines: readonly SpineView[], fieldRevision: number, forceFull: boolean): void {
    this.topologySyncedRevision = fieldRevision;
    this.syncedSpineCount = allSpines.length;
    this.syncedFirstId = allSpines.length > 0 ? allSpines[0]!.id : -1;
    this.syncedLastId = allSpines.length > 0 ? allSpines[allSpines.length - 1]!.id : -1;

    this.activeIdsScratch.clear();
    this.addedIdsScratch.clear();
    this.downRecomputedIdsScratch.clear();
    this.addedSpinesScratch.length = 0;
    this.removedSpinesScratch.length = 0;
    if (forceFull) {
      this.clearScaleCache.clear();
    }

    try {
      for (let i = 0; i < allSpines.length; i++) {
        this.activeIdsScratch.add(allSpines[i]!.id);
      }
      for (const [id, entry] of this.clearScaleCache.entries()) {
        if (!this.activeIdsScratch.has(id)) {
          this.removedSpinesScratch.push(entry.spine);
          this.clearScaleCache.delete(id);
        }
      }

      let needFullRebuild = forceFull;
      for (let i = 0; i < allSpines.length; i++) {
        const sp = allSpines[i]!;
        const left = sp.corridorLeft;
        const right = sp.corridorRight;
        if (!left || !right) continue;
        const mn = sp.macroNodes;
        const downLen = mn ? mn.downExtCount : 0;
        const downActive = mn ? mn.useDownstreamExt : false;

        let entry = this.clearScaleCache.get(sp.id);
        if (!entry) {
          entry = {
            spine: sp,
            left: new Float32Array(left.count),
            right: new Float32Array(right.count),
            downExt: downLen > 0 ? new Float32Array(downLen) : null,
            downExtActive: downActive,
          };
          this.clearScaleCache.set(sp.id, entry);
          this.addedSpinesScratch.push(sp);
          this.addedIdsScratch.add(sp.id);
        } else if (
          entry.spine !== sp ||
          (entry.downExt ? entry.downExt.length : 0) !== downLen ||
          entry.left.length !== left.count ||
          entry.right.length !== right.count
        ) {
          entry = {
            spine: sp,
            left: new Float32Array(left.count),
            right: new Float32Array(right.count),
            downExt: downLen > 0 ? new Float32Array(downLen) : null,
            downExtActive: downActive,
          };
          this.clearScaleCache.set(sp.id, entry);
          needFullRebuild = true;
        } else if (downActive && !entry.downExtActive && entry.downExt && mn) {
          // Open-leaf extension just re-enabled on a ghost spine: compute its cross-spine clearance
          entry.downExtActive = true;
          this.computeDownExtClearance(sp, mn, entry.downExt, allSpines);
          this.downRecomputedIdsScratch.add(sp.id);
        } else {
          entry.downExtActive = downActive;
        }
      }

      if (needFullRebuild) {
        for (let i = 0; i < allSpines.length; i++) {
          const sp = allSpines[i]!;
          const left = sp.corridorLeft;
          const right = sp.corridorRight;
          if (!left || !right) continue;
          const entry = this.clearScaleCache.get(sp.id)!;
          this.computeSideClearance(sp, left, entry.left, allSpines);
          this.computeSideClearance(sp, right, entry.right, allSpines);
          if (entry.downExt && sp.macroNodes?.useDownstreamExt) {
            this.computeDownExtClearance(sp, sp.macroNodes, entry.downExt, allSpines);
          }
        }
        return;
      }

      // 1. Newly added spines: compute full clearance against allSpines
      for (let i = 0; i < this.addedSpinesScratch.length; i++) {
        const sp = this.addedSpinesScratch[i]!;
        const left = sp.corridorLeft;
        const right = sp.corridorRight;
        if (!left || !right) continue;
        const entry = this.clearScaleCache.get(sp.id)!;
        this.computeSideClearance(sp, left, entry.left, allSpines);
        this.computeSideClearance(sp, right, entry.right, allSpines);
        if (entry.downExt && sp.macroNodes?.useDownstreamExt) {
          this.computeDownExtClearance(sp, sp.macroNodes, entry.downExt, allSpines);
        }
      }

      // 2. Existing spines: recompute only if corridor/downExt AABB overlapped a removed spine;
      //    otherwise incrementally multiply in any newly added spine whose AABB overlaps.
      const remCount = this.removedSpinesScratch.length;
      const addCount = this.addedSpinesScratch.length;
      if (remCount === 0 && addCount === 0) return;

      for (let i = 0; i < allSpines.length; i++) {
        const sp = allSpines[i]!;
        if (this.addedIdsScratch.has(sp.id)) continue;
        const left = sp.corridorLeft;
        const right = sp.corridorRight;
        if (!left || !right) continue;
        const entry = this.clearScaleCache.get(sp.id)!;

        this.updateExistingSideClearance(sp, left, entry.left, allSpines);
        this.updateExistingSideClearance(sp, right, entry.right, allSpines);
        if (
          entry.downExt &&
          sp.macroNodes?.useDownstreamExt &&
          !this.downRecomputedIdsScratch.has(sp.id)
        ) {
          this.updateExistingDownExtClearance(sp, sp.macroNodes, entry.downExt, allSpines);
        }
      }
    } finally {
      this.activeIdsScratch.clear();
      this.addedIdsScratch.clear();
      this.downRecomputedIdsScratch.clear();
      this.addedSpinesScratch.length = 0;
      this.removedSpinesScratch.length = 0;
    }
  }

  private updateExistingDownExtClearance(
    owner: SpineView,
    mn: NonNullable<SpineView['macroNodes']>,
    outClear: Float32Array,
    allSpines: readonly SpineView[],
  ): void {
    if (mn.downBoundsMinX > mn.downBoundsMaxX) return;
    for (let r = 0; r < this.removedSpinesScratch.length; r++) {
      if (downExtOverlapsSpineBounds(mn, this.removedSpinesScratch[r]!)) {
        this.computeDownExtClearance(owner, mn, outClear, allSpines);
        return;
      }
    }
    for (let a = 0; a < this.addedSpinesScratch.length; a++) {
      const added = this.addedSpinesScratch[a]!;
      if (added.id === owner.id) continue;
      if (downExtOverlapsSpineBounds(mn, added)) {
        this.applyOtherToDownExtClearance(mn, outClear, added);
      }
    }
  }

  private computeDownExtClearance(
    owner: SpineView,
    mn: NonNullable<SpineView['macroNodes']>,
    outClear: Float32Array,
    allSpines: readonly SpineView[],
  ): void {
    outClear.fill(1.0);
    if (allSpines.length <= 1 || mn.downBoundsMinX > mn.downBoundsMaxX) return;
    for (let j = 0; j < allSpines.length; j++) {
      const other = allSpines[j]!;
      if (other.id === owner.id) continue;
      if (!downExtOverlapsSpineBounds(mn, other)) continue;
      this.applyOtherToDownExtClearance(mn, outClear, other);
    }
  }

  private applyOtherToDownExtClearance(
    mn: NonNullable<SpineView['macroNodes']>,
    outClear: Float32Array,
    other: SpineView,
  ): void {
    const xs = mn.downExtX;
    const ys = mn.downExtY;
    const zs = mn.downExtZ;
    const pad = DOWN_EXT_OVERLAP_PAD_M;
    for (let k = 0; k < mn.downExtCount; k++) {
      const cur = outClear[k]!;
      if (cur <= 1e-4) continue;
      const nx = xs[k]!;
      const nz = zs[k]!;
      if (
        nx < other.boundsMinX - pad ||
        nx > other.boundsMaxX + pad ||
        nz < other.boundsMinZ - pad ||
        nz > other.boundsMaxZ + pad
      ) {
        continue;
      }
      other.projectXZ(nx, nz, this.projScratch);
      if (Math.abs(this.projScratch.longExt) > 360) continue;
      const d = Math.sqrt(this.projScratch.distSq);
      const otherY =
        this.projScratch.spineY +
        clamp(this.projScratch.longExt, -160, 160) *
          Math.tan(clamp(this.projScratch.pitchRad, -1.0, 1.0));
      const dyAbs = Math.abs(ys[k]! - otherY);
      const vertExtra = Math.min(350, dyAbs * 1.45);
      const hi = this.projScratch.halfWidth + 165 + vertExtra;
      if (d >= hi) continue;
      const lo = this.projScratch.halfWidth + 85 + vertExtra * 0.85;
      const atten = smootherstep(lo, hi, d);
      const next = cur * atten;
      outClear[k] = next < 1e-4 ? 0 : next;
    }
  }

  private updateExistingSideClearance(
    owner: SpineView,
    side: SpineCorridorSideView,
    outClear: Float32Array,
    allSpines: readonly SpineView[],
  ): void {
    if (side.boundsMinX > side.boundsMaxX) return;
    for (let r = 0; r < this.removedSpinesScratch.length; r++) {
      const rem = this.removedSpinesScratch[r]!;
      if (sideOverlapsSpineBounds(side, rem)) {
        this.computeSideClearance(owner, side, outClear, allSpines);
        return;
      }
    }
    for (let a = 0; a < this.addedSpinesScratch.length; a++) {
      const added = this.addedSpinesScratch[a]!;
      if (added.id === owner.id) continue;
      if (sideOverlapsSpineBounds(side, added)) {
        this.applyOtherSpineClearance(side, outClear, added);
      }
    }
  }

  private computeSideClearance(
    owner: SpineView,
    side: SpineCorridorSideView,
    outClear: Float32Array,
    allSpines: readonly SpineView[],
  ): void {
    outClear.fill(1.0);
    if (allSpines.length <= 1 || side.boundsMinX > side.boundsMaxX) return;

    for (let j = 0; j < allSpines.length; j++) {
      const other = allSpines[j]!;
      if (other.id === owner.id) continue;
      if (!sideOverlapsSpineBounds(side, other)) continue;
      this.applyOtherSpineClearance(side, outClear, other);
    }
  }

  private applyOtherSpineClearance(
    side: SpineCorridorSideView,
    outClear: Float32Array,
    other: SpineView,
  ): void {
    for (let k = 0; k < side.count; k++) {
      const curClear = outClear[k]!;
      if (curClear <= 1e-4) continue;
      const bx = side.posX[k]!;
      const bz = side.posZ[k]!;
      const rCap = side.radius[k]!;
      const pad = rCap + 12;
      if (
        bx < other.boundsMinX - pad ||
        bx > other.boundsMaxX + pad ||
        bz < other.boundsMinZ - pad ||
        bz > other.boundsMaxZ + pad
      ) {
        continue;
      }

      other.projectXZ(bx, bz, this.projScratch);
      const absLong = Math.abs(this.projScratch.longExt);
      if (absLong > rCap + 12) continue;

      const dOther = Math.sqrt(this.projScratch.distSq);
      const hwOther = this.projScratch.halfWidth;
      // Full +6m shoulder margin beside other spines; tangential touch (0m extra) past seam ends.
      // Fade corridor walls/chasms cleanly out before reaching another spine's piste shoulder so
      // corridor relief never stacks on top of an inter-spine hillside!
      const sideMask = 1 - smootherstep(0, 16, absLong);
      const sideMargin = 6.0 * (1 - smootherstep(0, 12, absLong));
      const hi = hwOther + rCap + sideMargin + 16.0 * sideMask;
      if (dOther >= hi) continue;

      const lo = hwOther + rCap * 0.88;
      const atten = smootherstep(lo, hi, dOther);
      const nextClear = curClear * atten;
      outClear[k] = nextClear < 1e-4 ? 0 : nextClear;
    }
  }
}
