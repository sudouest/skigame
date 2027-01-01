import { SeededRng } from '../core/rng';
import {
  FORK_REWARD_TUNING,
  GOLDEN_GLOW_TUNING,
  PRESENT_INTERVAL_BUDGET_TUNING,
  PROGRESSIVE_DIFFICULTY_TUNING,
  SKI_FEEL_TUNING,
  SPEED_PATCH_TUNING,
  type ForkRewardTuning,
  type PresentIntervalBudgetTuning,
  type ProgressiveDifficultyTuning,
  type SpeedPatchTuning,
} from '../content/gameplayTuning';
import {
  getPresentDef,
  getPresentTierIndex,
  PRESENT_IDS_BY_TIER_INDEX,
} from '../content/presents';
import {
  MACRO_SPINE_QUERY_PAD_M,
  type MountainFieldView,
  type SpineView,
} from './contracts';
import type { EntityPools } from './entityPools';
import {
  composeSegmentBudget,
  createSegmentRhythmPlan,
  estimateApproachSpeedMps,
} from './segmentPacing';
import type { TrailSegment } from './trailSegment';
import { SegmentClearanceLedger } from './layout/clearanceLedger';
import {
  bakeCrevasseCrossing,
  populateHalfpipeFeatures,
} from './layout/crevasseAndHalfpipeTrack';
import {
  bakeDeliveryZones,
  bakeGoalStage,
  bakeLevelEntry,
} from './layout/deliveryAndGoalTrack';
import {
  bakeCreatures,
  bakeGroundPresents,
  bakeSlalomGates,
  bakeStaticHazards,
} from './layout/hazardPresentCreatureTrack';
import { LayoutBakeContext, type LayoutBakeResult } from './layout/layoutContext';
import { bakeMicroSetpieces } from './layout/microSetpieceTrack';
import { PacingDirector } from './layout/pacingDirector';
import {
  bakeOpenTrailRamps,
  bakeRampAerialPresentsTrack,
} from './layout/rampAndAerialTrack';
import { bakeSideSpur } from './layout/sideSpurTrack';
import { placeOpenTrailSpeedPatches } from './layout/speedPatchTrack';

export { PacingDirector } from './layout/pacingDirector';
export { SegmentClearanceLedger } from './layout/clearanceLedger';
export type { LayoutBakeResult } from './layout/layoutContext';

/**
 * Declarative multi-track layout facade orchestrating stateless track passes over
 * a reusable `SegmentClearanceLedger` and `LayoutBakeContext` with salted sub-RNG
 * isolation per track.
 */
export class LayoutEngine {
  private readonly pacing: PacingDirector;
  private readonly ledger = new SegmentClearanceLedger();
  private readonly ctx: LayoutBakeContext;
  private rng: SeededRng;
  private readonly bakeSpinesScratch: SpineView[] = [];

  constructor(
    seed: number | string = 1,
    pacing?: PacingDirector,
    difficultyTuning: ProgressiveDifficultyTuning = PROGRESSIVE_DIFFICULTY_TUNING,
    gravityMps2 = SKI_FEEL_TUNING.gravityMps2,
    goldenGlowPointMultiplier = GOLDEN_GLOW_TUNING.pointMultiplier,
    speedPatchTuning: SpeedPatchTuning = SPEED_PATCH_TUNING,
    forkRewardTuning: ForkRewardTuning = FORK_REWARD_TUNING,
    presentBudgetTuning: PresentIntervalBudgetTuning = PRESENT_INTERVAL_BUDGET_TUNING,
  ) {
    this.rng = new SeededRng(seed);
    this.pacing = pacing ?? new PacingDirector(seed);
    this.ctx = new LayoutBakeContext(
      {
        difficultyTuning,
        gravityMps2,
        goldenGlowPointMultiplier:
          Number.isFinite(goldenGlowPointMultiplier) && goldenGlowPointMultiplier > 0
            ? goldenGlowPointMultiplier
            : GOLDEN_GLOW_TUNING.pointMultiplier,
        speedPatchTuning,
        forkRewardTuning,
        presentBudgetTuning,
      },
      this.ledger,
    );
  }

  reset(seed: number | string): void {
    this.rng = new SeededRng(seed);
    this.pacing.reset(seed);
    this.ledger.clear();
    this.ctx.clearTransientBindings();
    this.bakeSpinesScratch.length = 0;
  }

  seedSegmentEndDeliveryGap(segmentId: number, gapM: number): void {
    this.pacing.seedSegmentEndDeliveryGap(segmentId, gapM);
  }

  pruneSegment(segmentId: number): void {
    this.pacing.pruneSegment(segmentId);
  }

  bakeSegment(
    segment: TrailSegment,
    pools: EntityPools,
    mountainField?: MountainFieldView,
  ): LayoutBakeResult {
    try {
      return this.bakeSegmentInner(segment, pools, mountainField);
    } finally {
      this.ctx.clearTransientBindings();
      this.bakeSpinesScratch.length = 0;
    }
  }

  private bakeSegmentInner(
    segment: TrailSegment,
    pools: EntityPools,
    mountainField?: MountainFieldView,
  ): LayoutBakeResult {
    let segSpines: readonly SpineView[] | undefined;
    if (mountainField !== undefined) {
      this.bakeSpinesScratch.length = 0;
      mountainField.collectSpinesInBounds(
        segment.boundsMinX,
        segment.boundsMaxX,
        segment.boundsMinZ,
        segment.boundsMaxZ,
        MACRO_SPINE_QUERY_PAD_M + 30,
        this.bakeSpinesScratch,
      );
      if (this.bakeSpinesScratch.length > 0) {
        segSpines = this.bakeSpinesScratch;
      }
    }

    const startPresentIdx = pools.presents.count;
    this.ledger.reset(segment, null);
    this.ctx.bindSegment(segment, pools, mountainField, segSpines);

    if (segment.isGoalStage) {
      return bakeGoalStage(this.ctx);
    }
    if (segment.isSideSpur) {
      return bakeSideSpur(this.ctx, startPresentIdx);
    }

    const segRng = this.rng.fork(segment.id * 97 + 13);
    this.ctx.registerGateUprightStructures(true);
    segment.rhythmPlan = null;
    segment.appliedSetpieces = [];

    if (segment.isLevelEntry) {
      return bakeLevelEntry(this.ctx, this.pacing, segRng.fork('level_entry'), startPresentIdx);
    }

    const pacingPlan = segment.pacingPlan;
    const composedBudget = composeSegmentBudget(
      pacingPlan.forkContract,
      pacingPlan.chapterPhase,
    );
    this.ctx.composedBudget = composedBudget;

    let deliveryZoneCount = 0;
    let hazardCount = 0;
    let presentCount = 0;
    let creatureCount = 0;
    let rampCount = 0;
    let slalomGateCount = 0;
    let speedPatchCount = 0;

    // 0. Crevasse crossing (bridge deck OR steep jump ramp)
    const crevRes = bakeCrevasseCrossing(this.ctx, segRng.fork('crevasse'));
    rampCount += crevRes.rampCount;
    presentCount += crevRes.presentCount;

    // 0b. Superpipe active choreography
    if (segment.spine.pisteFeatureKind === 'halfpipe') {
      const counts = this.ctx.halfpipeCountsScratch;
      counts.hazardCount = 0;
      counts.presentCount = 0;
      counts.creatureCount = 0;
      counts.slalomGateCount = 0;
      counts.speedPatchCount = 0;
      populateHalfpipeFeatures(
        this.ctx,
        segRng.fork('halfpipe'),
        segment.spine.difficultyOverrides,
        counts,
      );
      hazardCount += counts.hazardCount;
      presentCount += counts.presentCount;
      creatureCount += counts.creatureCount;
      slalomGateCount += counts.slalomGateCount;
      speedPatchCount += counts.speedPatchCount;
    }

    // 0c. Build unified SegmentRhythmPlan once crevasse geometry is known
    const approachSpeedMps = estimateApproachSpeedMps(
      segment,
      segment.length * 0.5,
      this.ctx.courierEnvelope.minSkier,
    ).speedMps;
    const rhythmPlan = createSegmentRhythmPlan(
      segment,
      approachSpeedMps,
      crevRes.crevasseRange,
    );
    segment.rhythmPlan = rhythmPlan;
    this.ledger.setRhythmPlan(rhythmPlan);
    this.ctx.rhythmPlan = rhythmPlan;

    // 1. Guaranteed Delivery Zones (+ SegmentLandmarkRequirement)
    deliveryZoneCount += bakeDeliveryZones(this.ctx, this.pacing, segRng.fork('delivery_zones'));
    this.ledger.buildPresentIntervals(
      this.ctx.config.presentBudgetTuning,
      this.ctx.minContentS,
      segment.length - 18,
    );
    if (crevRes.presentCount > 0 && crevRes.crevasseRange !== null) {
      const crevMidS = 0.5 * (crevRes.crevasseRange.startS + crevRes.crevasseRange.endS);
      for (let g = 0; g < crevRes.presentCount; g++) {
        this.ledger.recordPlacedPresentAtS(crevMidS);
      }
    }
    for (let i = startPresentIdx; i < this.ctx.pools.presents.count; i++) {
      if (this.ctx.pools.presents.segmentIds[i] !== segment.id) continue;
      this.ledger.placedBasePoints +=
        getPresentDef(this.ctx.pools.presents.defIds[i]!)?.basePoints ?? 50;
    }

    // 1c. Terrain-Coupled 60-120 m Micro-Setpieces
    const spCounts = bakeMicroSetpieces(
      this.ctx,
      segRng.fork('micro_setpieces'),
      segRng.fork('setpiece_slalom_tier'),
    );
    hazardCount += spCounts.hazardCount;
    presentCount += spCounts.presentCount;
    rampCount += spCounts.rampCount;
    slalomGateCount += spCounts.slalomGateCount;

    // 2. Explicit Playable Ski Ramps
    rampCount += bakeOpenTrailRamps(this.ctx, segRng.fork('ramps'));

    // 2b. Mid-trail Slalom Flag Gates
    slalomGateCount += bakeSlalomGates(
      this.ctx,
      segRng.fork('slalom_gates'),
      segRng.fork('open_slalom_tier'),
    );

    // 3. Static Hazards Track
    hazardCount += bakeStaticHazards(this.ctx, segRng.fork('hazards'));

    // 3B. Slope-biased Open-Trail Tailwind Speed Patches
    speedPatchCount += placeOpenTrailSpeedPatches(
      this.ctx,
      segRng.fork('speed_patches'),
      this.ctx.minContentS,
      this.ctx.maxHazardS - 18,
      false,
      composedBudget.speedPatchChanceMult,
    );

    // Compute target raw base points once all slalom gates (Tracks 1c & 2b) are placed
    if (segment.targetMaxPresentPoints > 0) {
      const segMaxMult = this.ctx.computeSegmentMaxSlalomMult();
      this.ctx.targetBasePoints = Math.max(
        100,
        Math.round(segment.targetMaxPresentPoints / segMaxMult / 50) * 50,
      );
    } else {
      this.ctx.targetBasePoints = 0;
    }

    // 4. Floating Aerial Present Arcs (budgeted before ground fill so arcs never overflow intervals)
    presentCount += bakeRampAerialPresentsTrack(this.ctx, segRng.fork('aerial_presents'));

    // 4B. Ground Presents Track (fills remaining role-scaled [min, max] per delivery interval)
    presentCount += bakeGroundPresents(this.ctx, segRng.fork('presents'));

    // 4C. Stage B end-of-segment tier reconciliation toward upfront point budget
    reconcileSegmentPresentBudget(this.ctx, startPresentIdx);

    // 5. World-Space Creature Spawns
    creatureCount += bakeCreatures(this.ctx, segRng.fork('creatures'));

    const maxDoublePresentPoints = this.ctx.computeBakedDoublePresentPoints(startPresentIdx);
    segment.maxDoublePresentPoints = maxDoublePresentPoints;
    if (segment.forkBenchmarkMaxPoints <= 0) {
      segment.forkBenchmarkMaxPoints = maxDoublePresentPoints;
    }
    return {
      deliveryZoneCount,
      hazardCount,
      presentCount,
      maxDoublePresentPoints,
      creatureCount,
      rampCount,
      slalomGateCount,
      speedPatchCount,
    };
  }
}

const reconcileTierCountsScratch = new Int32Array(5);

function reconcileSegmentPresentBudget(ctx: LayoutBakeContext, startPresentIdx: number): void {
  const targetBasePoints = ctx.targetBasePoints;
  const segment = ctx.segment;
  const presents = ctx.pools.presents;
  if (
    targetBasePoints <= 0 ||
    segment.stage.layout.presents.length === 0 ||
    presents.count <= startPresentIdx
  ) {
    return;
  }

  reconcileTierCountsScratch.fill(0);
  const endIdx = presents.count;
  let curSum = 0;
  for (let i = startPresentIdx; i < endIdx; i++) {
    if (presents.segmentIds[i] !== segment.id) continue;
    const defId = presents.defIds[i]!;
    const t = getPresentTierIndex(defId);
    if (t >= 0 && t < 5) {
      reconcileTierCountsScratch[t] = reconcileTierCountsScratch[t]! + 1;
    }
    curSum += getPresentDef(defId)?.basePoints ?? 50;
  }

  for (let iter = 0; iter < 20 && Math.abs(curSum - targetBasePoints) >= 50; iter++) {
    if (curSum < targetBasePoints) {
      const gap = targetBasePoints - curSum;
      let bestIdx = -1;
      let bestTier = -1;
      let bestDelta = 0;
      let bestScore = Infinity;

      for (let i = startPresentIdx; i < endIdx; i++) {
        if (presents.segmentIds[i] !== segment.id) continue;
        const defId = presents.defIds[i]!;
        const t = getPresentTierIndex(defId);
        // Never promote to deluxe (tier 4) during reconciliation to preserve Royal Gift rarity
        if (t < 0 || t >= 3) continue;
        const curPts = getPresentDef(defId)?.basePoints ?? 50;
        const nextId = PRESENT_IDS_BY_TIER_INDEX[t + 1]!;
        const nextPts = getPresentDef(nextId)?.basePoints ?? curPts;
        const delta = nextPts - curPts;
        if (delta <= 0) continue;
        const nextErr = Math.abs(gap - delta);
        if (nextErr >= gap) continue;
        const pyramidPenalty =
          t === 0 && reconcileTierCountsScratch[0]! - 1 <= reconcileTierCountsScratch[1]! + 1
            ? 25
            : 0;
        const score = nextErr + pyramidPenalty;
        if (score < bestScore) {
          bestScore = score;
          bestIdx = i;
          bestTier = t;
          bestDelta = delta;
        }
      }

      if (bestIdx < 0) break;
      presents.defIds[bestIdx] = PRESENT_IDS_BY_TIER_INDEX[bestTier + 1]!;
      reconcileTierCountsScratch[bestTier] = reconcileTierCountsScratch[bestTier]! - 1;
      reconcileTierCountsScratch[bestTier + 1] = reconcileTierCountsScratch[bestTier + 1]! + 1;
      curSum += bestDelta;
    } else {
      const excess = curSum - targetBasePoints;
      let bestIdx = -1;
      let bestTier = -1;
      let bestDelta = 0;
      let bestErr = excess;

      const maxProtectedDeluxe = ctx.isEasierBranch ? 0 : 1;
      for (let pass = 0; pass < 2 && bestIdx < 0; pass++) {
        for (let i = startPresentIdx; i < endIdx; i++) {
          if (presents.segmentIds[i] !== segment.id) continue;
          const defId = presents.defIds[i]!;
          const t = getPresentTierIndex(defId);
          if (t <= 0 || t >= 5) continue;
          if (pass === 0 && (t === 3 || t === 4)) continue;
          if (pass === 1 && t === 4 && reconcileTierCountsScratch[4]! <= maxProtectedDeluxe) {
            continue;
          }
          const curPts = getPresentDef(defId)?.basePoints ?? 50;
          const prevId = PRESENT_IDS_BY_TIER_INDEX[t - 1]!;
          const prevPts = getPresentDef(prevId)?.basePoints ?? curPts;
          const delta = curPts - prevPts;
          if (delta <= 0) continue;
          const nextErr = Math.abs(excess - delta);
          if (nextErr < bestErr) {
            bestErr = nextErr;
            bestIdx = i;
            bestTier = t;
            bestDelta = delta;
          }
        }
      }

      if (bestIdx < 0) break;
      presents.defIds[bestIdx] = PRESENT_IDS_BY_TIER_INDEX[bestTier - 1]!;
      reconcileTierCountsScratch[bestTier] = reconcileTierCountsScratch[bestTier]! - 1;
      reconcileTierCountsScratch[bestTier - 1] = reconcileTierCountsScratch[bestTier - 1]! + 1;
      curSum -= bestDelta;
    }
  }
}
