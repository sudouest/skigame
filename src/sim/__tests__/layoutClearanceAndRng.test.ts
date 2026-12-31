import { describe, expect, it } from 'vitest';
import { getStageDef } from '../../content/stages';
import type { StageDef } from '../../content/types';
import { EntityPools } from '../entityPools';
import { LayoutEngine, SegmentClearanceLedger } from '../layoutEngine';
import { MountainField } from '../mountainField';
import { createSegmentRhythmPlan } from '../segmentPacing';
import type { TrailSegment } from '../trailSegment';
import { TrailWindow } from '../trailWindow';

function summarizePool(
  pool: {
    readonly count: number;
    readonly segmentIds: { readonly [i: number]: number };
    readonly posX: { readonly [i: number]: number };
    readonly posY: { readonly [i: number]: number };
    readonly posZ: { readonly [i: number]: number };
  },
  segId: number,
): Array<{ readonly x: number; readonly y: number; readonly z: number }> {
  const out: Array<{ readonly x: number; readonly y: number; readonly z: number }> = [];
  for (let i = 0; i < pool.count; i++) {
    if (pool.segmentIds[i] !== segId) continue;
    out.push({ x: pool.posX[i]!, y: pool.posY[i]!, z: pool.posZ[i]! });
  }
  return out;
}

function buildSingleBakedWorld(
  seed: number,
  stageId: string,
  stageOverride?: StageDef,
): {
  readonly pools: EntityPools;
  readonly trailWindow: TrailWindow;
  readonly layoutEngine: LayoutEngine;
} {
  const resolver = stageOverride
    ? (id: string) => (id === stageId ? stageOverride : getStageDef(id))
    : undefined;
  const pools = new EntityPools();
  const layoutEngine = new LayoutEngine(seed);
  const trailWindow = new TrailWindow(
    seed,
    stageId,
    undefined,
    resolver,
    false,
    undefined,
    'lock',
    null,
  );
  const mf = new MountainField(trailWindow);
  layoutEngine.bakeSegment(trailWindow.curr, pools, mf);
  return { pools, trailWindow, layoutEngine };
}

describe('SegmentClearanceLedger', () => {
  it('consolidates occupation, windows, narrow pinches, slalom gaps, crevasse run-ins, PeakFade cushions, and clean resets', () => {
    const seg = {
      id: 42,
      length: 560,
      narrowPinches: [{ startS: 200, endS: 250, rampM: 20, minHalfWidthM: 6 }],
      fork: { hasFork: true, isForkChild: false, obstacleFreeStartS: 500 },
      sideSpurs: [],
      spine: {
        pisteFeatureKind: 'crevasse' as const,
        hasBankedBerms: false,
        featureStartS: 120,
        featureEndS: 148,
        featureOffsetX: 2.5,
        featureCrevasseCrossing: 'jump' as const,
        divider: null,
      },
    } as unknown as TrailSegment;

    const ledger = new SegmentClearanceLedger();
    const rhythm = createSegmentRhythmPlan(seg, 32, { startS: 120, endS: 148 });
    ledger.reset(seg, rhythm);

    // Occupation grid
    ledger.addOccupation(1, 10, 20, 3);
    expect(ledger.hasOccupationOverlap(12, 20, 1.5)).toBe(true);
    expect(ledger.hasOccupationOverlap(30, 20, 1.5)).toBe(false);

    // Ramp & setpiece windows
    ledger.addRampWindow(100, 160, 30);
    expect(ledger.isInsideRampWindow(130)).toBe(true);
    expect(ledger.isInsideRampWindow(90)).toBe(false);
    expect(ledger.overlapsRampWindow(155, 175)).toBe(true);
    expect(ledger.overlapsRampWindow(161, 180)).toBe(false);

    ledger.addSetpieceWindow(300, 380);
    expect(ledger.isInsideSetpieceWindow(340)).toBe(true);
    expect(ledger.overlapsSetpieceWindow(280, 305)).toBe(true);
    expect(ledger.overlapsSetpieceWindow(381, 410)).toBe(false);

    // Delivery blocked windows merge ramp windows + padded narrow pinches
    const blocked = ledger.buildDeliveryBlockedWindows();
    expect(blocked).toHaveLength(2);
    expect(blocked[1]).toEqual({ startS: 194, endS: 256, deliveryPadM: 10 });
    expect(ledger.isInsideNarrowPinch(196, 6)).toBe(true);
    expect(ledger.isInsideNarrowPinchCore(225)).toBe(true);
    expect(ledger.isInsideNarrowPinchCore(202)).toBe(false);
    expect(ledger.overlapsNarrowPinch(255, 270, 6)).toBe(true);

    // Delivery positions & slalom clearance/spacing
    ledger.deliveryPositions.push(280);
    expect(ledger.overlapsDeliveryWindow(270, 290)).toBe(true);
    expect(ledger.overlapsDeliveryWindow(291, 310)).toBe(false);

    ledger.recordSlalomGate(210, 5, -10, 5.9);
    expect(ledger.isInsideSlalomClearance(7, -10, 4)).toBe(true);
    expect(ledger.isInsideSlalomClearance(25, -10, 4)).toBe(false);
    expect(ledger.hasNearbySlalomGateS(260)).toBe(true);
    expect(ledger.hasNearbySlalomGateS(266)).toBe(false);

    // Crevasse run-in lane guard
    expect(ledger.isInCrevasseRunInSpan(80)).toBe(true);
    expect(ledger.isInCrevasseRunInSpan(75)).toBe(false);
    expect(ledger.isInsideCrevasseRunIn(100, 2.5, 0.95)).toBe(true);
    expect(ledger.isInsideCrevasseRunIn(100, 8.0, 0.95)).toBe(false);
    expect(ledger.isInsideCrevasseRunIn(120, 2.5, 0.95)).toBe(false);

    // Rhythm PeakFade cushions + O(1) steep ramp cushion
    expect(ledger.isLethalHazardForbidden(160)).toBe(true);
    ledger.addSteepRampPeakFadeCushion(360);
    expect(ledger.isLethalHazardForbidden(400)).toBe(true);

    // Clean reset clears every list & count
    ledger.clear();
    expect(ledger.rampWindows).toHaveLength(0);
    expect(ledger.deliveryBlockedWindows).toHaveLength(0);
    expect(ledger.setpieceWindows).toHaveLength(0);
    expect(ledger.deliveryPositions).toHaveLength(0);
    expect(ledger.placedRampCount).toBe(0);
    expect(ledger.slalomClearanceCount).toBe(0);
    expect(ledger.placedSlalomCount).toBe(0);
    expect(ledger.hasOccupationOverlap(10, 20, 5)).toBe(false);
    expect(ledger.hasNearbySlalomGateS(210)).toBe(false);
    expect(ledger.isInCrevasseRunInSpan(80)).toBe(false);
    expect(ledger.isLethalHazardForbidden(160)).toBe(false);
  });
});

describe('LayoutEngine salted sub-RNG track isolation & determinism', () => {
  it('isolates hazard-track changes from deliveryZones, appliedSetpieces, ramps, and slalomGates', () => {
    const baseStage = getStageDef('granite-gorge')!;
    const noObstaclesStage: StageDef = {
      ...baseStage,
      layout: {
        ...baseStage.layout,
        obstacles: [],
      },
    };

    const baseline = buildSingleBakedWorld(777, 'granite-gorge');
    const modified = buildSingleBakedWorld(777, 'granite-gorge', noObstaclesStage);
    const bId = baseline.trailWindow.curr.id;
    const mId = modified.trailWindow.curr.id;

    expect(summarizePool(modified.pools.deliveryZones, mId)).toEqual(
      summarizePool(baseline.pools.deliveryZones, bId),
    );
    expect(modified.trailWindow.curr.appliedSetpieces).toEqual(
      baseline.trailWindow.curr.appliedSetpieces,
    );
    expect(summarizePool(modified.pools.ramps, mId)).toEqual(
      summarizePool(baseline.pools.ramps, bId),
    );
    expect(summarizePool(modified.pools.slalomGates, mId)).toEqual(
      summarizePool(baseline.pools.slalomGates, bId),
    );
  });

  it('isolates present-track changes from hazards, ramps, slalomGates, deliveryZones, and creatures', () => {
    const baseStage = getStageDef('granite-gorge')!;
    const noPresentsStage: StageDef = {
      ...baseStage,
      layout: {
        ...baseStage.layout,
        presents: [],
      },
    };

    const baseline = buildSingleBakedWorld(909, 'granite-gorge');
    const modified = buildSingleBakedWorld(909, 'granite-gorge', noPresentsStage);
    const bId = baseline.trailWindow.curr.id;
    const mId = modified.trailWindow.curr.id;

    expect(summarizePool(modified.pools.hazards, mId)).toEqual(
      summarizePool(baseline.pools.hazards, bId),
    );
    expect(summarizePool(modified.pools.ramps, mId)).toEqual(
      summarizePool(baseline.pools.ramps, bId),
    );
    expect(summarizePool(modified.pools.slalomGates, mId)).toEqual(
      summarizePool(baseline.pools.slalomGates, bId),
    );
    expect(summarizePool(modified.pools.deliveryZones, mId)).toEqual(
      summarizePool(baseline.pools.deliveryZones, bId),
    );
    expect(summarizePool(modified.pools.creatures, mId)).toEqual(
      summarizePool(baseline.pools.creatures, bId),
    );
  });

  it('produces identical pools across repeated LayoutEngine.reset(seed) bakes', () => {
    const wA = buildSingleBakedWorld(4242, 'sunny-blue');
    const wB = buildSingleBakedWorld(4242, 'sunny-blue');
    const idA = wA.trailWindow.curr.id;
    const idB = wB.trailWindow.curr.id;

    expect(summarizePool(wB.pools.deliveryZones, idB)).toEqual(
      summarizePool(wA.pools.deliveryZones, idA),
    );
    expect(summarizePool(wB.pools.ramps, idB)).toEqual(summarizePool(wA.pools.ramps, idA));
    expect(summarizePool(wB.pools.slalomGates, idB)).toEqual(
      summarizePool(wA.pools.slalomGates, idA),
    );
    expect(summarizePool(wB.pools.hazards, idB)).toEqual(summarizePool(wA.pools.hazards, idA));
    expect(summarizePool(wB.pools.presents, idB)).toEqual(summarizePool(wA.pools.presents, idA));
    expect(summarizePool(wB.pools.creatures, idB)).toEqual(summarizePool(wA.pools.creatures, idA));
  });
});
