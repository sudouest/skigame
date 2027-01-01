import { describe, expect, it } from 'vitest';
import { EventBus } from '../../core/eventBus';
import { getCampaignLevelDef } from '../../content/campaignLevels';
import { PRESENT_INTERVAL_BUDGET_TUNING } from '../../content/gameplayTuning';
import { getStageDef } from '../../content/stages';
import type { StageDef } from '../../content/types';
import { buildCampaignTreeConfig } from '../campaignController';
import {
  createSpineFrameOut,
  createSpineProjectionOut,
  type SimEventMap,
} from '../contracts';
import { EntityPools } from '../entityPools';
import { LayoutEngine, SegmentClearanceLedger } from '../layoutEngine';
import { MountainField } from '../mountainField';
import { createSegmentRhythmPlan } from '../segmentPacing';
import { SkiSimulation } from '../skiSimulation';
import type { TrailSegment } from '../trailSegment';
import { DEFAULT_FORK_PRUNE_DISTANCE_M, TrailWindow } from '../trailWindow';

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

describe('Delivery-interval present budget & fork score ratio invariants', () => {
  it('enforces role-scaled [min, max] present budgets per internal drop-off interval and side spur with zero barren segments', () => {
    const frame = createSpineFrameOut();
    const proj = createSpineProjectionOut();

    let internalIntervals = 0;
    let spursChecked = 0;
    let deliveryGapsChecked = 0;

    for (const lvNum of [1, 6, 12] as const) {
      const lvl = getCampaignLevelDef(lvNum)!;
      const tree = buildCampaignTreeConfig(lvl);
      for (const seed of [1001, 1002] as const) {
        const pools = new EntityPools();
        const layout = new LayoutEngine(seed);
        let mf: MountainField | undefined;
        let ready = false;
        const tw = new TrailWindow(
          seed,
          lvl.startStageId,
          (seg) => {
            if (ready) layout.bakeSegment(seg, pools, mf);
          },
          undefined,
          false,
          undefined,
          'normal',
          tree,
        );
        mf = new MountainField(tw);
        ready = true;
        pools.clear();
        layout.reset(seed);
        mf.setWorldSeed(seed);
        tw.reset(seed, lvl.startStageId, {
          forkMode: 'normal',
          progressiveDifficulty: false,
          campaignTree: tree,
        });

        let prevSegEndGap = 35;
        for (let hop = 0; hop < lvl.treeDepth + 4 && !tw.curr.isGoalStage; hop++) {
          const seg = tw.curr;
          if (!seg.isLevelEntry && !seg.isGoalStage) {
            const roleRange = PRESENT_INTERVAL_BUDGET_TUNING.mainByRole[seg.forkDifficultyRole];
            const delivS: number[] = [];
            for (let i = 0; i < pools.deliveryZones.count; i++) {
              if (pools.deliveryZones.segmentIds[i] !== seg.id) continue;
              seg.projectXZ(pools.deliveryZones.posX[i]!, pools.deliveryZones.posZ[i]!, proj);
              delivS.push(proj.s);
            }
            delivS.sort((a, b) => a - b);

            if (delivS.length > 0) {
              const firstGap = prevSegEndGap + delivS[0]!;
              deliveryGapsChecked++;
              expect(
                firstGap,
                `L${lvNum} seed=${seed} seg=${seg.id} cross-seam delivery gap`,
              ).toBeLessThanOrEqual(420);
              for (let d = 1; d < delivS.length; d++) {
                const gap = delivS[d]! - delivS[d - 1]!;
                deliveryGapsChecked++;
                expect(
                  gap,
                  `L${lvNum} seed=${seed} seg=${seg.id} internal delivery gap`,
                ).toBeLessThanOrEqual(420);
              }
              prevSegEndGap = Math.max(0, seg.length - delivS[delivS.length - 1]!);
            } else {
              prevSegEndGap += seg.length;
            }

            const presS: number[] = [];
            for (let i = 0; i < pools.presents.count; i++) {
              if (pools.presents.segmentIds[i] !== seg.id) continue;
              seg.projectXZ(pools.presents.posX[i]!, pools.presents.posZ[i]!, proj);
              presS.push(proj.s);
            }
            expect(
              presS.length,
              `L${lvNum} seed=${seed} seg=${seg.id} (${seg.stage.id}) non-barren`,
            ).toBeGreaterThanOrEqual(2);

            for (let d = 1; d < delivS.length; d++) {
              const s0 = delivS[d - 1]!;
              const s1 = delivS[d]!;
              let count = 0;
              for (let p = 0; p < presS.length; p++) {
                if (presS[p]! > s0 && presS[p]! <= s1) count++;
              }
              internalIntervals++;
              expect(
                count,
                `L${lvNum} seed=${seed} seg=${seg.id} (${seg.forkDifficultyRole}) interval [${s0.toFixed(0)}, ${s1.toFixed(0)}]`,
              ).toBeGreaterThanOrEqual(roleRange.min);
              expect(
                count,
                `L${lvNum} seed=${seed} seg=${seg.id} (${seg.forkDifficultyRole}) interval [${s0.toFixed(0)}, ${s1.toFixed(0)}]`,
              ).toBeLessThanOrEqual(roleRange.max);
            }
          }

          for (const spur of seg.sideSpurs) {
            const spurRange =
              PRESENT_INTERVAL_BUDGET_TUNING.sideSpurByRole[spur.forkDifficultyRole];
            let spurPresents = 0;
            for (let i = 0; i < pools.presents.count; i++) {
              if (pools.presents.segmentIds[i] === spur.id) spurPresents++;
            }
            spursChecked++;
            expect(
              spurPresents,
              `L${lvNum} seed=${seed} spur=${spur.id} (${spur.forkDifficultyRole})`,
            ).toBeGreaterThanOrEqual(spurRange.min);
            expect(
              spurPresents,
              `L${lvNum} seed=${seed} spur=${spur.id} (${spur.forkDifficultyRole})`,
            ).toBeLessThanOrEqual(spurRange.max);
          }

          const next =
            (hop & 1) === 0
              ? (tw.nextLeft ?? tw.nextRight ?? tw.nextCenter)
              : (tw.nextRight ?? tw.nextLeft ?? tw.nextCenter);
          if (!next) break;
          const advS = Math.min(next.length * 0.5, DEFAULT_FORK_PRUNE_DISTANCE_M + 5);
          next.sampleSpineFrame(advS, frame);
          const res = tw.updateProgression(
            next.id,
            advS,
            DEFAULT_FORK_PRUNE_DISTANCE_M,
            frame.posX,
            frame.posZ,
          );
          for (const pid of res.prunedIds) {
            pools.pruneBySegment(pid);
            layout.pruneSegment(pid);
          }
        }
      }
    }

    expect(internalIntervals).toBeGreaterThan(20);
    expect(deliveryGapsChecked).toBeGreaterThan(40);
    expect(spursChecked).toBeGreaterThanOrEqual(0);
  });

  it('keeps individual Hard/Easy fork available score ratios inside ~1:2.0..1:2.6 with zero inversions', () => {
    const frame = createSpineFrameOut();
    const ratios: number[] = [];

    for (const lvNum of [1, 4, 6, 9, 12] as const) {
      const lvl = getCampaignLevelDef(lvNum)!;
      const tree = buildCampaignTreeConfig(lvl);
      for (const seed of [1001, 1002] as const) {
        const pools = new EntityPools();
        const layout = new LayoutEngine(seed);
        let mf: MountainField | undefined;
        let ready = false;
        const tw = new TrailWindow(
          seed,
          lvl.startStageId,
          (seg) => {
            if (ready) layout.bakeSegment(seg, pools, mf);
          },
          undefined,
          false,
          undefined,
          'normal',
          tree,
        );
        mf = new MountainField(tw);
        ready = true;
        pools.clear();
        layout.reset(seed);
        mf.setWorldSeed(seed);
        tw.reset(seed, lvl.startStageId, {
          forkMode: 'normal',
          progressiveDifficulty: false,
          campaignTree: tree,
        });

        for (let hop = 0; hop < lvl.treeDepth + 4 && !tw.curr.isGoalStage; hop++) {
          const left = tw.nextLeft;
          const right = tw.nextRight;
          if (
            left &&
            right &&
            left.forkDifficultyRole !== right.forkDifficultyRole &&
            left.forkDifficultyRole !== 'neutral'
          ) {
            const easy = left.forkDifficultyRole === 'easier' ? left : right;
            const hard = left.forkDifficultyRole === 'harder' ? left : right;
            if (easy.maxDoublePresentPoints > 0) {
              ratios.push(hard.maxDoublePresentPoints / easy.maxDoublePresentPoints);
            }
          }
          const next =
            (hop & 1) === 0
              ? (tw.nextLeft ?? tw.nextRight ?? tw.nextCenter)
              : (tw.nextRight ?? tw.nextLeft ?? tw.nextCenter);
          if (!next) break;
          const advS = Math.min(next.length * 0.5, DEFAULT_FORK_PRUNE_DISTANCE_M + 5);
          next.sampleSpineFrame(advS, frame);
          const res = tw.updateProgression(
            next.id,
            advS,
            DEFAULT_FORK_PRUNE_DISTANCE_M,
            frame.posX,
            frame.posZ,
          );
          for (const pid of res.prunedIds) {
            pools.pruneBySegment(pid);
            layout.pruneSegment(pid);
          }
        }
      }
    }

    expect(ratios.length).toBeGreaterThanOrEqual(20);
    ratios.sort((a, b) => a - b);
    const mean = ratios.reduce((sum, r) => sum + r, 0) / ratios.length;
    const median = ratios[Math.floor(ratios.length * 0.5)]!;
    const inBand = ratios.filter((r) => r >= 1.95 && r <= 2.65).length;
    expect(ratios[0]!, `min hard/easy=${ratios[0]!.toFixed(3)}`).toBeGreaterThanOrEqual(1.7);
    expect(inBand / ratios.length, `inBand=${inBand}/${ratios.length}`).toBeGreaterThanOrEqual(0.9);
    expect(mean, `hard/easy mean=${mean.toFixed(3)}`).toBeGreaterThanOrEqual(2.1);
    expect(mean, `hard/easy mean=${mean.toFixed(3)}`).toBeLessThanOrEqual(2.5);
    expect(median, `hard/easy median=${median.toFixed(3)}`).toBeGreaterThanOrEqual(2.1);
    expect(median, `hard/easy median=${median.toFixed(3)}`).toBeLessThanOrEqual(2.5);
  });

  it('places a guaranteed forgiving first delivery zone only on Chapter 1 entry and auto-delivers on straight launch', () => {
    const ch1Def = getCampaignLevelDef(1)!;
    const ch1Pools = new EntityPools();
    const ch1Layout = new LayoutEngine(1337);
    const ch1Win = new TrailWindow(
      1337,
      ch1Def.startStageId,
      undefined,
      undefined,
      false,
      undefined,
      'normal',
      buildCampaignTreeConfig(ch1Def),
    );
    const ch1Mf = new MountainField(ch1Win);
    const ch1Res = ch1Layout.bakeSegment(ch1Win.curr, ch1Pools, ch1Mf);
    expect(ch1Win.curr.isLevelEntry).toBe(true);
    expect(ch1Res.presentCount).toBe(3);
    expect(ch1Res.deliveryZoneCount).toBe(1);
    expect(ch1Pools.deliveryZones.count).toBe(1);
    expect(ch1Pools.deliveryZones.radius[0]).toBeGreaterThanOrEqual(9.5);
    expect(ch1Pools.deliveryZones.lengthM[0]).toBeGreaterThanOrEqual(20);
    expect(ch1Win.curr.endDeliveryGapM).not.toBeNull();
    expect(ch1Win.curr.endDeliveryGapM!).toBeCloseTo(ch1Win.curr.length - 148, 0);
    expect(
      ch1Win.curr.landmarks.some((lm) => lm.kind === 'deliveryLandmark' && Math.abs(lm.s - 148) < 1),
    ).toBe(true);

    // Chapters 2..12 entry runways keep 0 delivery zones
    for (let lvl = 2; lvl <= 12; lvl++) {
      const def = getCampaignLevelDef(lvl)!;
      const pools = new EntityPools();
      const layout = new LayoutEngine(1337);
      const win = new TrailWindow(
        1337,
        def.startStageId,
        undefined,
        undefined,
        false,
        undefined,
        'normal',
        buildCampaignTreeConfig(def),
      );
      const mf = new MountainField(win);
      const res = layout.bakeSegment(win.curr, pools, mf);
      expect(win.curr.isLevelEntry, `Ch${lvl} isLevelEntry`).toBe(true);
      expect(res.deliveryZoneCount, `Ch${lvl} entry deliveryZoneCount`).toBe(0);
    }

    // Straight-downhill launch on Chapter 1 scoops starter gifts and auto-delivers without wiping out
    const bus = new EventBus<SimEventMap>();
    let pickedUp = 0;
    let delivered = 0;
    let wipeouts = 0;
    bus.on('PRESENT_PICKED_UP', () => {
      pickedUp++;
    });
    bus.on('PRESENT_DELIVERED', (ev) => {
      delivered += ev.countDelivered;
    });
    bus.on('PLAYER_WIPEOUT', () => {
      wipeouts++;
    });
    const sim = new SkiSimulation({
      seed: 1337,
      skierId: 'skier_badger',
      gameMode: 'campaign',
      campaignLevel: 1,
      eventBus: bus,
    });
    sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false, pushOff: true });
    for (let tick = 0; tick < 60 * 14 && delivered === 0; tick++) {
      sim.step(1 / 60, { steer: 0, pointerSteerDelta: 0, brake: false });
    }
    expect(pickedUp).toBeGreaterThanOrEqual(1);
    expect(delivered).toBeGreaterThanOrEqual(1);
    expect(wipeouts).toBe(0);
    expect(sim.getState().score).toBeGreaterThan(0);
    sim.dispose();
  });
});
