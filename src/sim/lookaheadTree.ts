import type { TrailSpine } from './trailSpine';

export type LookaheadSlot = 'left' | 'center' | 'right';

export interface LookaheadBranchSlots {
  left: TrailSpine | null;
  center: TrailSpine | null;
  right: TrailSpine | null;
}

export function createEmptyBranchSlots(): LookaheadBranchSlots {
  return {
    left: null,
    center: null,
    right: null,
  };
}

/**
 * Strongly-typed, allocation-amortized N-ary lookahead tree indexing Tier-1 and Tier-2
 * `TrailSpine` children by parent segment/spine ID in canonical left-to-right order.
 * Reuses pooled slot records across segment advances to avoid per-advance heap churn.
 */
export class TrailLookaheadTree {
  private readonly childrenByParentId = new Map<number, LookaheadBranchSlots>();
  private readonly sideSpurByParentId = new Map<number, TrailSpine>();
  private readonly slotPool: LookaheadBranchSlots[] = [];
  private poolCursor = 0;
  private readonly _tier1Spines: TrailSpine[] = [];
  private readonly _tier1SideSpurs: TrailSpine[] = [];
  private readonly _tier2Spines: TrailSpine[] = [];

  get tier1Spines(): readonly TrailSpine[] {
    return this._tier1Spines;
  }

  get tier1SideSpurs(): readonly TrailSpine[] {
    return this._tier1SideSpurs;
  }

  get tier2Spines(): readonly TrailSpine[] {
    return this._tier2Spines;
  }

  clear(): void {
    this.childrenByParentId.clear();
    this.sideSpurByParentId.clear();
    for (let i = 0; i < this.slotPool.length; i++) {
      const slot = this.slotPool[i]!;
      slot.left = null;
      slot.center = null;
      slot.right = null;
    }
    this.poolCursor = 0;
    this._tier1Spines.length = 0;
    this._tier1SideSpurs.length = 0;
    this._tier2Spines.length = 0;
  }

  setSideSpur(parentId: number, spur: TrailSpine | null): void {
    if (spur === null) {
      this.sideSpurByParentId.delete(parentId);
    } else {
      this.sideSpurByParentId.set(parentId, spur);
    }
  }

  getSideSpur(parentId: number): TrailSpine | null {
    return this.sideSpurByParentId.get(parentId) ?? null;
  }

  setChild(parentId: number, slot: LookaheadSlot, spine: TrailSpine | null): void {
    let entry = this.childrenByParentId.get(parentId);
    if (!entry) {
      if (spine === null) return;
      entry = this.acquireSlots();
      this.childrenByParentId.set(parentId, entry);
    }
    entry[slot] = spine;
  }

  getChild(parentId: number, slot: LookaheadSlot): TrailSpine | null {
    const entry = this.childrenByParentId.get(parentId);
    return entry ? entry[slot] : null;
  }

  hasChildren(parentId: number): boolean {
    const entry = this.childrenByParentId.get(parentId);
    if (!entry) return false;
    return entry.left !== null || entry.center !== null || entry.right !== null;
  }

  copyChildrenOf(parentId: number, out: LookaheadBranchSlots): LookaheadBranchSlots {
    const entry = this.childrenByParentId.get(parentId);
    if (entry) {
      out.left = entry.left;
      out.center = entry.center;
      out.right = entry.right;
    } else {
      out.left = null;
      out.center = null;
      out.right = null;
    }
    return out;
  }

  collectChildrenOf(parentId: number, out: TrailSpine[]): void {
    const entry = this.childrenByParentId.get(parentId);
    if (!entry) return;
    if (entry.left !== null) out.push(entry.left);
    if (entry.center !== null) out.push(entry.center);
    if (entry.right !== null) out.push(entry.right);
  }

  rebuildTier1List(activeNextSegmentIds: readonly number[]): void {
    this._tier1Spines.length = 0;
    this._tier1SideSpurs.length = 0;
    for (let i = 0; i < activeNextSegmentIds.length; i++) {
      this.collectChildrenOf(activeNextSegmentIds[i]!, this._tier1Spines);
    }
    for (let i = 0; i < this._tier1Spines.length; i++) {
      const spur = this.sideSpurByParentId.get(this._tier1Spines[i]!.id);
      if (spur !== undefined) {
        this._tier1SideSpurs.push(spur);
      }
    }
  }

  rebuildTier2List(): void {
    this._tier2Spines.length = 0;
    for (let i = 0; i < this._tier1Spines.length; i++) {
      this.collectChildrenOf(this._tier1Spines[i]!.id, this._tier2Spines);
    }
  }

  private acquireSlots(): LookaheadBranchSlots {
    let slots = this.slotPool[this.poolCursor];
    if (!slots) {
      slots = createEmptyBranchSlots();
      this.slotPool.push(slots);
    } else {
      slots.left = null;
      slots.center = null;
      slots.right = null;
    }
    this.poolCursor++;
    return slots;
  }
}
