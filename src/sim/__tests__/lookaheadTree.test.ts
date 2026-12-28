import { describe, expect, it } from 'vitest';
import { createEmptyBranchSlots, TrailLookaheadTree } from '../lookaheadTree';
import type { TrailSpine } from '../trailSpine';

function fakeSpine(id: number): TrailSpine {
  return { id } as unknown as TrailSpine;
}

describe('TrailLookaheadTree', () => {
  it('supports 1-way, 2-way, and 3-way child slots in canonical left-to-right order', () => {
    const tree = new TrailLookaheadTree();
    const s10 = fakeSpine(10);
    const s11 = fakeSpine(11);
    const s12 = fakeSpine(12);
    const s20 = fakeSpine(20);
    const s30 = fakeSpine(30);
    const s31 = fakeSpine(31);

    expect(tree.hasChildren(1)).toBe(false);
    expect(tree.getChild(1, 'left')).toBeNull();

    // Setting null on an absent parent does not allocate an entry
    tree.setChild(99, 'left', null);
    expect(tree.hasChildren(99)).toBe(false);

    // 3-way Goal Stage exit attached out of order -> collected left, center, right
    tree.setChild(1, 'right', s12);
    tree.setChild(1, 'left', s10);
    tree.setChild(1, 'center', s11);
    expect(tree.hasChildren(1)).toBe(true);
    expect(tree.getChild(1, 'left')).toBe(s10);
    expect(tree.getChild(1, 'center')).toBe(s11);
    expect(tree.getChild(1, 'right')).toBe(s12);

    // 1-way continuation on parent 2
    tree.setChild(2, 'left', s20);

    // 2-way fork on parent 3
    tree.setChild(3, 'right', s31);
    tree.setChild(3, 'left', s30);

    const out = createEmptyBranchSlots();
    tree.copyChildrenOf(1, out);
    expect(out).toEqual({ left: s10, center: s11, right: s12 });
    tree.copyChildrenOf(99, out);
    expect(out).toEqual({ left: null, center: null, right: null });

    const collected: TrailSpine[] = [];
    tree.collectChildrenOf(3, collected);
    expect(collected).toEqual([s30, s31]);

    tree.rebuildTier1List([1, 2, 3]);
    expect(tree.tier1Spines).toEqual([s10, s11, s12, s20, s30, s31]);
  });

  it('rebuilds tier2Spines in canonical parent-order and resets cleanly via pooled slots', () => {
    const tree = new TrailLookaheadTree();
    const hLL = fakeSpine(100);
    const hLR = fakeSpine(101);
    const hRL = fakeSpine(102);

    const t2A = fakeSpine(200);
    const t2B = fakeSpine(201);
    const t2C = fakeSpine(202);
    const t2D = fakeSpine(203);

    // Attach Tier-1 children out of order
    tree.setChild(1, 'right', hLR);
    tree.setChild(1, 'left', hLL);
    tree.setChild(2, 'left', hRL);

    // Attach Tier-2 children out of order
    tree.setChild(hRL.id, 'right', t2D);
    tree.setChild(hLL.id, 'right', t2B);
    tree.setChild(hLL.id, 'left', t2A);
    tree.setChild(hLR.id, 'left', t2C);

    tree.rebuildTier1List([1, 2]);
    tree.rebuildTier2List();
    expect(tree.tier1Spines).toEqual([hLL, hLR, hRL]);
    expect(tree.tier2Spines).toEqual([t2A, t2B, t2C, t2D]);

    // Clear and repopulate with fewer children: zero stale references from previous generation
    tree.clear();
    expect(tree.tier1Spines).toHaveLength(0);
    expect(tree.tier2Spines).toHaveLength(0);
    expect(tree.hasChildren(1)).toBe(false);
    expect(tree.hasChildren(hLL.id)).toBe(false);
    const slotPool = (tree as unknown as {
      slotPool: Array<{ left: unknown; center: unknown; right: unknown }>;
    }).slotPool;
    for (let i = 0; i < slotPool.length; i++) {
      expect(slotPool[i]!.left).toBeNull();
      expect(slotPool[i]!.center).toBeNull();
      expect(slotPool[i]!.right).toBeNull();
    }

    const fresh = fakeSpine(300);
    tree.setChild(1, 'left', fresh);
    expect(tree.getChild(1, 'left')).toBe(fresh);
    expect(tree.getChild(1, 'center')).toBeNull();
    expect(tree.getChild(1, 'right')).toBeNull();

    tree.rebuildTier1List([1]);
    tree.rebuildTier2List();
    expect(tree.tier1Spines).toEqual([fresh]);
    expect(tree.tier2Spines).toEqual([]);
  });
});
