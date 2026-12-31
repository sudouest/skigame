import { clamp, degToRad } from '../../core/math';
import type { SeededRng } from '../../core/rng';
import {
  computeGateHalfSpanM,
  GATE_UPRIGHT_COLLIDER_SPECS,
} from '../../content/cameraClearance';
import type { CourierReachabilityEnvelope } from '../../content/campaignLevels';
import { DEFAULT_COURIER_REACHABILITY_ENVELOPE } from '../../content/campaignLevels';
import type {
  ForkRewardTuning,
  PresentIntervalBudgetTuning,
  ProgressiveDifficultyTuning,
  SpeedPatchTuning,
} from '../../content/gameplayTuning';
import {
  getPresentDef,
  getPresentIdByTier,
  getPresentTierIndex,
} from '../../content/presents';
import type { ForkDifficultyRole } from '../../content/stageDifficulty';
import {
  resolveLandmarkWorldYaw,
  type LandmarkColliderSpec,
  type LandmarkYawPolicy,
  type PlacementBand,
  type PresentTier,
  type StageCreatureRule,
  type StageDeliveryRule,
  type StageRampRule,
  type StageSpawnRule,
  type VisualSpec,
} from '../../content/types';
import {
  createDeckSurfaceOut,
  createMountainSampleOut,
  createPisteHeightOut,
  createSpineFrameOut,
  createSpineProjectionOut,
  SPEED_PATCH_SAMPLE_COUNT,
  STRUCTURE_DROPS_ALL,
  STRUCTURE_RECOVERY_AIRLIFT,
  STRUCTURE_RECOVERY_LOCAL,
  type MountainFieldView,
  type MountainSampleOut,
  type PisteHeightOut,
  type SegmentLandmarkRequirement,
  type SpineFrameOut,
  type SpineProjectionOut,
  type SpineView,
} from '../contracts';
import type { EntityPools } from '../entityPools';
import type {
  ComposedSegmentBudget,
  SegmentRhythmPlan,
} from '../segmentPacing';
import type { TrailSegment } from '../trailSegment';
import {
  createHalfpipeFramingOut,
  createHalfpipeWeavePathOut,
  createSideSpurWeavePathOut,
  createSpurPeelOffRangeOut,
  createSpurSeparatedRangeOut,
  type HalfpipeFramingOut,
  type HalfpipeWeavePathOut,
  type SideSpurWeavePathOut,
  type SpurPeelOffRangeOut,
  type SpurSeparatedRangeOut,
} from '../trailSpine';
import type { PlacedRampRecord, SegmentClearanceLedger } from './clearanceLedger';

export const STANDARD_SLALOM_GATE_HALF_WIDTH_M = 3.4;
export const MAX_ARC_STEPS = 160;
export const AERIAL_PRESENT_MIN_CLEARANCE_M = 2.25;
export const AERIAL_ARC_GENTLE: readonly PresentTier[] = ['common', 'uncommon', 'common'];
export const AERIAL_ARC_GENTLE_HIGH: readonly PresentTier[] = ['common', 'classic', 'common'];
export const AERIAL_ARC_STANDARD: readonly PresentTier[] = [
  'common',
  'uncommon',
  'classic',
  'uncommon',
];
export const AERIAL_ARC_STEEP: readonly PresentTier[] = [
  'uncommon',
  'classic',
  'rare',
  'classic',
  'uncommon',
];
export const CREVASSE_BRIDGE_GIFT_TIERS: readonly PresentTier[] = ['rare'];
export const CREVASSE_JUMP_GIFT_TIERS: readonly PresentTier[] = ['rare'];

export interface LayoutBakeResult {
  readonly deliveryZoneCount: number;
  readonly hazardCount: number;
  readonly presentCount: number;
  readonly maxDoublePresentPoints: number;
  readonly creatureCount: number;
  readonly rampCount: number;
  readonly slalomGateCount: number;
  readonly speedPatchCount?: number;
}

export interface LayoutEngineConfig {
  readonly difficultyTuning: ProgressiveDifficultyTuning;
  readonly gravityMps2: number;
  readonly goldenGlowPointMultiplier: number;
  readonly speedPatchTuning: SpeedPatchTuning;
  readonly forkRewardTuning: ForkRewardTuning;
  readonly presentBudgetTuning: PresentIntervalBudgetTuning;
}

export function computePitchedRampHalfLengthM(
  length: number,
  height: number,
  pitchRad: number,
): number {
  return length * 0.5 * Math.cos(pitchRad) - height * Math.sin(pitchRad);
}

const NEUTRAL_BUDGET: ComposedSegmentBudget = {
  curveStrengthMult: 1,
  rampChanceMult: 1,
  preferSteepRamps: false,
  slalomGateChanceMult: 1,
  speedPatchChanceMult: 1,
  obstacleSpacingMult: 1,
  deliveryCadenceMult: 1,
  preferredSetpiece: null,
};

/**
 * Reusable per-bake context shared across all layout tracks. Owns every scratch buffer
 * and typed array so `LayoutEngine.bakeSegment()` stays zero-alloc for transient geometry
 * while keeping track modules stateless and strictly acyclic.
 */
export class LayoutBakeContext {
  readonly config: LayoutEngineConfig;
  readonly ledger: SegmentClearanceLedger;

  // Transient per-segment bindings (cleared in `finally`)
  segment!: TrailSegment;
  pools!: EntityPools;
  mountainField: MountainFieldView | undefined = undefined;
  segSpines: readonly SpineView[] | undefined = undefined;
  rhythmPlan: SegmentRhythmPlan | null = null;
  composedBudget: ComposedSegmentBudget = NEUTRAL_BUDGET;
  courierEnvelope: CourierReachabilityEnvelope = DEFAULT_COURIER_REACHABILITY_ENVELOPE;
  isHarderBranch = false;
  isEasierBranch = false;
  targetBasePoints = 0;
  minContentS = 22;
  maxHazardS = 0;

  // Pre-allocated scratch buffers (zero heap churn across bakes)
  readonly scratchFrame: SpineFrameOut = createSpineFrameOut();
  readonly scratchMountain: MountainSampleOut = createMountainSampleOut();
  readonly scratchPiste: PisteHeightOut = createPisteHeightOut();
  readonly crevasseDeckScratch = createDeckSurfaceOut();
  readonly crevasseRampScratch: PlacedRampRecord = {
    s: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    yawRad: 0,
    pitchRad: 0,
    rampDef: null,
  };
  readonly halfpipeFramingScratch: HalfpipeFramingOut = createHalfpipeFramingOut();
  readonly halfpipeWeaveScratch: HalfpipeWeavePathOut = createHalfpipeWeavePathOut();
  readonly halfpipeCountsScratch = {
    hazardCount: 0,
    presentCount: 0,
    creatureCount: 0,
    slalomGateCount: 0,
    speedPatchCount: 0,
  };
  readonly overlapInfoScratch = {
    parentS: 0,
    parentD: 0,
    parentHw: 0,
    spurHw: 0,
  };
  readonly spurPeelScratch: SpurPeelOffRangeOut = createSpurPeelOffRangeOut();
  readonly spurSepScratch: SpurSeparatedRangeOut = createSpurSeparatedRangeOut();
  readonly spurWeaveScratch: SideSpurWeavePathOut = createSideSpurWeavePathOut();
  readonly arcProjScratch: SpineProjectionOut = createSpineProjectionOut();
  readonly scratchPlacement = {
    posX: 0,
    posY: 0,
    posZ: 0,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
  };
  readonly rampSpinesScratch: SpineView[] = [];

  readonly spS = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  readonly spLat = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  readonly spCenterX = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  readonly spCenterY = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  readonly spCenterZ = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  readonly spLeftX = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  readonly spLeftY = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  readonly spLeftZ = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  readonly spRightX = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  readonly spRightY = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  readonly spRightZ = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  readonly spNormalX = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  readonly spNormalY = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  readonly spNormalZ = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);

  readonly arcX = new Float64Array(MAX_ARC_STEPS);
  readonly arcY = new Float64Array(MAX_ARC_STEPS);
  readonly arcZ = new Float64Array(MAX_ARC_STEPS);
  readonly arcGroundY = new Float64Array(MAX_ARC_STEPS);

  constructor(config: LayoutEngineConfig, ledger: SegmentClearanceLedger) {
    this.config = config;
    this.ledger = ledger;
  }

  bindSegment(
    segment: TrailSegment,
    pools: EntityPools,
    mountainField: MountainFieldView | undefined,
    segSpines: readonly SpineView[] | undefined,
  ): void {
    this.segment = segment;
    this.pools = pools;
    this.mountainField = mountainField;
    this.segSpines = segSpines;
    this.rhythmPlan = null;
    this.composedBudget = NEUTRAL_BUDGET;
    this.courierEnvelope = segment.pacingPlan.courierEnvelope;
    this.isHarderBranch = segment.pacingPlan.forkDifficultyRole === 'harder';
    this.isEasierBranch = segment.pacingPlan.forkDifficultyRole === 'easier';
    this.targetBasePoints = 0;
    this.minContentS = segment.fork.isForkChild ? 20 : 22;
    this.maxHazardS = segment.fork.hasFork
      ? segment.fork.obstacleFreeStartS - 2
      : segment.length - 12;
  }

  clearTransientBindings(): void {
    this.mountainField = undefined;
    this.segSpines = undefined;
    this.rhythmPlan = null;
    this.rampSpinesScratch.length = 0;
  }

  resolveSlalomGateMultiplier(isHarderBranch: boolean, rng: SeededRng): number {
    const baseMult = this.config.goldenGlowPointMultiplier;
    if (!isHarderBranch) return baseMult;
    const fr = this.config.forkRewardTuning;
    if (fr.hardBranchTripleGateChance <= 0 || fr.hardBranchTripleGateMultiplier <= baseMult) {
      return baseMult;
    }
    const rolled = rng.nextBool(fr.hardBranchTripleGateChance);
    if (!this.ledger.hasPlacedTripleGate || rolled) {
      return fr.hardBranchTripleGateMultiplier;
    }
    return baseMult;
  }

  pickWeavePresentId(
    rng: SeededRng,
    absLatFrac: number,
    allowDeluxe: boolean,
    role: ForkDifficultyRole = 'neutral',
  ): string {
    const roll = rng.next();
    const boost = this.config.forkRewardTuning.hardBranchSideSpurBoost;
    if (absLatFrac >= 0.62) {
      if (boost && role === 'harder') {
        if (allowDeluxe && roll < 0.12) return getPresentIdByTier('deluxe');
        if (roll < 0.42) return getPresentIdByTier('rare');
        if (roll < 0.84) return getPresentIdByTier('classic');
        return getPresentIdByTier('uncommon');
      }
      if (boost && role === 'easier') {
        if (allowDeluxe && roll < 0.04) return getPresentIdByTier('deluxe');
        if (roll < 0.14) return getPresentIdByTier('rare');
        if (roll < 0.48) return getPresentIdByTier('classic');
        return getPresentIdByTier('uncommon');
      }
      if (allowDeluxe && roll < 0.1) return getPresentIdByTier('deluxe');
      if (roll < 0.28) return getPresentIdByTier('rare');
      if (roll < 0.68) return getPresentIdByTier('classic');
      return getPresentIdByTier('uncommon');
    }
    if (boost && role === 'harder') {
      if (roll < 0.16) return getPresentIdByTier('classic');
      if (roll < 0.62) return getPresentIdByTier('uncommon');
      return getPresentIdByTier('common');
    }
    if (boost && role === 'easier') {
      if (roll < 0.03) return getPresentIdByTier('classic');
      if (roll < 0.28) return getPresentIdByTier('uncommon');
      return getPresentIdByTier('common');
    }
    if (roll < 0.08) return getPresentIdByTier('classic');
    if (roll < 0.48) return getPresentIdByTier('uncommon');
    return getPresentIdByTier('common');
  }

  pickRoleWeightedPresentRule(
    rules: readonly StageSpawnRule[],
    role: ForkDifficultyRole,
    rng: SeededRng,
  ): StageSpawnRule | undefined {
    if (role === 'neutral') {
      return this.pickWeightedSpawnRule(rules, rng);
    }
    const scales =
      role === 'harder'
        ? this.config.forkRewardTuning.hardBranchPresentWeightScale
        : this.config.forkRewardTuning.easyBranchPresentWeightScale;
    let total = 0;
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i]!;
      const tierIdx = getPresentTierIndex(r.targetId);
      const scale = tierIdx >= 0 ? (scales[tierIdx] ?? 1) : 1;
      const w = r.weight * scale;
      if (w > 0) total += w;
    }
    if (total <= 0) {
      return this.pickWeightedSpawnRule(rules, rng);
    }
    let roll = rng.next() * total;
    let lastPositiveRule: StageSpawnRule | undefined;
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i]!;
      const tierIdx = getPresentTierIndex(r.targetId);
      const scale = tierIdx >= 0 ? (scales[tierIdx] ?? 1) : 1;
      const w = r.weight * scale;
      if (w <= 0) continue;
      lastPositiveRule = r;
      roll -= w;
      if (roll <= 0) return r;
    }
    return lastPositiveRule ?? rules[rules.length - 1];
  }

  pickBudgetGuidedPresentRule(
    rules: readonly StageSpawnRule[],
    role: ForkDifficultyRole,
    rng: SeededRng,
    remainingSlots: number,
  ): StageSpawnRule | undefined {
    if (this.targetBasePoints <= 0) {
      return this.pickRoleWeightedPresentRule(rules, role, rng);
    }
    const scales =
      role === 'harder'
        ? this.config.forkRewardTuning.hardBranchPresentWeightScale
        : role === 'easier'
          ? this.config.forkRewardTuning.easyBranchPresentWeightScale
          : null;
    const remainingPts = Math.max(50, this.targetBasePoints - this.ledger.placedBasePoints);
    const neededAvg = remainingPts / Math.max(1, remainingSlots);
    let total = 0;
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i]!;
      const tierIdx = getPresentTierIndex(r.targetId);
      const roleScale = scales && tierIdx >= 0 ? (scales[tierIdx] ?? 1) : 1;
      const basePts = getPresentDef(r.targetId)?.basePoints ?? 50;
      const rawGuide = clamp(1.65 / (1 + Math.abs(basePts - neededAvg) / 110), 0.3, 1.65);
      const guideFactor =
        tierIdx === 4
          ? Math.max(0.85, Math.min(1.0, rawGuide))
          : tierIdx === 3
            ? Math.max(0.65, rawGuide)
            : rawGuide;
      const w = r.weight * roleScale * guideFactor;
      if (w > 0) total += w;
    }
    if (total <= 0) {
      return this.pickRoleWeightedPresentRule(rules, role, rng);
    }
    let roll = rng.next() * total;
    let lastPositiveRule: StageSpawnRule | undefined;
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i]!;
      const tierIdx = getPresentTierIndex(r.targetId);
      const roleScale = scales && tierIdx >= 0 ? (scales[tierIdx] ?? 1) : 1;
      const basePts = getPresentDef(r.targetId)?.basePoints ?? 50;
      const rawGuide = clamp(1.65 / (1 + Math.abs(basePts - neededAvg) / 110), 0.3, 1.65);
      const guideFactor =
        tierIdx === 4
          ? Math.max(0.85, Math.min(1.0, rawGuide))
          : tierIdx === 3
            ? Math.max(0.65, rawGuide)
            : rawGuide;
      const w = r.weight * roleScale * guideFactor;
      if (w <= 0) continue;
      lastPositiveRule = r;
      roll -= w;
      if (roll <= 0) return r;
    }
    return lastPositiveRule ?? rules[rules.length - 1];
  }

  computeSegmentMaxSlalomMult(): number {
    let segMaxSlalomMult = this.config.goldenGlowPointMultiplier;
    const gates = this.pools.slalomGates;
    for (let i = 0; i < gates.count; i++) {
      if (gates.segmentIds[i] !== this.segment.id || gates.markerStyle[i] !== 0) continue;
      const gMult = gates.pointMultiplier[i]!;
      if (Number.isFinite(gMult) && gMult > segMaxSlalomMult) {
        segMaxSlalomMult = gMult;
      }
    }
    return segMaxSlalomMult;
  }

  computeBakedDoublePresentPoints(startPresentIdx: number): number {
    const segMaxSlalomMult = this.computeSegmentMaxSlalomMult();
    let sum = 0;
    const endIdx = this.pools.presents.count;
    for (let i = startPresentIdx; i < endIdx; i++) {
      const defId = this.pools.presents.defIds[i];
      if (!defId) continue;
      const def = getPresentDef(defId);
      if (def) {
        sum += Math.round(def.basePoints * segMaxSlalomMult);
      }
    }
    return sum;
  }

  /**
   * Samples world position and surface normal at (s, x) directly from MountainField
   * (omitting legacy 3.6m ribbon snowbank height discrepancies).
   */
  samplePlacementSurface(
    s: number,
    x: number,
    needNormal = true,
    candidateSpines: readonly SpineView[] | undefined = this.segSpines,
  ): void {
    const f = this.scratchFrame;
    const wx = f.posX + x * f.rightX;
    const wz = f.posZ + x * f.rightZ;
    this.scratchPlacement.posX = wx;
    this.scratchPlacement.posZ = wz;

    if (this.mountainField !== undefined) {
      if (needNormal) {
        const m = this.mountainField.evaluate(wx, wz, this.scratchMountain, candidateSpines);
        this.scratchPlacement.posY = m.heightY;
        this.scratchPlacement.normalX = m.normalX;
        this.scratchPlacement.normalY = m.normalY;
        this.scratchPlacement.normalZ = m.normalZ;
      } else {
        this.scratchPlacement.posY = this.mountainField.evaluateHeight(wx, wz, candidateSpines);
        this.scratchPlacement.normalX = 0;
        this.scratchPlacement.normalY = 1;
        this.scratchPlacement.normalZ = 0;
      }
      return;
    }

    this.segment.evaluatePisteHeight(s, x, this.scratchPiste);
    this.scratchPlacement.posY = this.scratchPiste.heightY;
    const nx = f.rightY * f.forwardZ - f.rightZ * f.forwardY;
    const ny = f.rightZ * f.forwardX - f.rightX * f.forwardZ;
    const nz = f.rightX * f.forwardY - f.rightY * f.forwardX;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-6) {
      this.scratchPlacement.normalX = nx / nLen;
      this.scratchPlacement.normalY = ny / nLen;
      this.scratchPlacement.normalZ = nz / nLen;
    } else {
      this.scratchPlacement.normalX = 0;
      this.scratchPlacement.normalY = 1;
      this.scratchPlacement.normalZ = 0;
    }
  }

  sampleGroundHeightAtXZ(
    s: number,
    lateralX: number,
    wx: number,
    wz: number,
    candidateSpines: readonly SpineView[] | undefined = this.segSpines,
  ): number {
    if (this.mountainField !== undefined) {
      return this.mountainField.evaluateHeight(wx, wz, candidateSpines);
    }
    this.segment.evaluatePisteHeight(s, lateralX, this.scratchPiste);
    return this.scratchPiste.heightY;
  }

  addSlalomGateWithPoleHeights(
    s: number,
    centerLateralX: number,
    gx: number,
    gy: number,
    gz: number,
    yawRad: number,
    gateHalfWidth: number,
    colorCode: number,
    markerStyle: 0 | 1,
    pointMultiplier = this.config.goldenGlowPointMultiplier,
  ): number {
    const poleRightX = Math.cos(yawRad);
    const poleRightZ = -Math.sin(yawRad);
    const leftWx = gx - poleRightX * gateHalfWidth;
    const leftWz = gz - poleRightZ * gateHalfWidth;
    const rightWx = gx + poleRightX * gateHalfWidth;
    const rightWz = gz + poleRightZ * gateHalfWidth;
    const leftPosY = this.sampleGroundHeightAtXZ(
      s,
      centerLateralX - gateHalfWidth,
      leftWx,
      leftWz,
    );
    const rightPosY = this.sampleGroundHeightAtXZ(
      s,
      centerLateralX + gateHalfWidth,
      rightWx,
      rightWz,
    );
    const idx = this.pools.slalomGates.add(
      this.segment.id,
      gx,
      gy,
      gz,
      yawRad,
      gateHalfWidth,
      colorCode,
      leftPosY,
      rightPosY,
      markerStyle,
      0,
      pointMultiplier,
    );
    if (
      idx >= 0 &&
      markerStyle === 0 &&
      pointMultiplier > this.config.goldenGlowPointMultiplier
    ) {
      this.ledger.hasPlacedTripleGate = true;
    }
    return idx;
  }

  placeThirdAlignedGate(
    gateS: number,
    lane: -1 | 0 | 1,
    effectiveHalfW: number,
    colorCode: number,
    parentSpine: SpineView | null,
    gatePointMult = this.config.goldenGlowPointMultiplier,
  ): number {
    if (this.ledger.hasNearbySlalomGateS(gateS)) return -1;
    this.segment.sampleSpineFrame(gateS, this.scratchFrame);
    const yawRad = this.scratchFrame.yawRad;
    const poleRx = Math.cos(yawRad);
    const poleRz = -Math.sin(yawRad);
    const thirdBound = effectiveHalfW / 3;
    const gateHalfW = Math.min(
      STANDARD_SLALOM_GATE_HALF_WIDTH_M,
      Math.max(1.8, thirdBound - 0.35),
    );
    const gateX = lane * 2 * thirdBound;
    const gx = this.scratchFrame.posX + gateX * poleRx;
    const gz = this.scratchFrame.posZ + gateX * poleRz;
    const leftWx = gx - poleRx * gateHalfW;
    const leftWz = gz - poleRz * gateHalfW;
    const rightWx = gx + poleRx * gateHalfW;
    const rightWz = gz + poleRz * gateHalfW;
    if (
      this.ledger.hasOccupationOverlap(leftWx, leftWz, 1.6) ||
      this.ledger.hasOccupationOverlap(rightWx, rightWz, 1.6)
    ) {
      return -1;
    }
    if (parentSpine !== null) {
      parentSpine.projectXZ(leftWx, leftWz, this.arcProjScratch);
      if (Math.abs(this.arcProjScratch.signedX) <= this.arcProjScratch.halfWidth + 0.8) {
        return -1;
      }
      parentSpine.projectXZ(rightWx, rightWz, this.arcProjScratch);
      if (Math.abs(this.arcProjScratch.signedX) <= this.arcProjScratch.halfWidth + 0.8) {
        return -1;
      }
    }
    const gy = this.sampleGroundHeightAtXZ(gateS, gateX, gx, gz);
    const leftPosY = this.sampleGroundHeightAtXZ(gateS, gateX - gateHalfW, leftWx, leftWz);
    const rightPosY = this.sampleGroundHeightAtXZ(gateS, gateX + gateHalfW, rightWx, rightWz);
    let tiltRad = 0;
    if (lane !== 0) {
      const rawTilt = Math.atan2(rightPosY - leftPosY, 2 * gateHalfW);
      const maxTilt = degToRad(48);
      tiltRad = lane > 0 ? clamp(rawTilt, 0, maxTilt) : clamp(rawTilt, -maxTilt, 0);
    }
    const idx = this.pools.slalomGates.add(
      this.segment.id,
      gx,
      gy,
      gz,
      yawRad,
      gateHalfW,
      colorCode,
      leftPosY,
      rightPosY,
      0,
      tiltRad,
      gatePointMult,
    );
    if (idx >= 0) {
      if (gatePointMult > this.config.goldenGlowPointMultiplier) {
        this.ledger.hasPlacedTripleGate = true;
      }
      this.ledger.addOccupation(idx, leftWx, leftWz, 1.6);
      this.ledger.addOccupation(idx, rightWx, rightWz, 1.6);
      this.ledger.recordSlalomGate(gateS, gx, gz, gateHalfW + 2.0);
    }
    return idx;
  }

  sampleBandX(
    s: number,
    hw: number,
    divHw: number,
    band: PlacementBand,
    sideSign: number,
    rng: SeededRng,
  ): number {
    const safeX = this.segment.sampleSafeX(s);
    switch (band) {
      case 'onPath':
        return clamp(safeX + rng.nextRange(-1.4, 1.4), -(hw - 1.5), hw - 1.5);
      case 'slalom':
        return clamp(
          safeX + sideSign * rng.nextRange(3.2, Math.max(4.0, hw * 0.55)),
          -(hw - 1.5),
          hw - 1.5,
        );
      case 'nearEdge':
        return (
          sideSign *
          rng.nextRange(Math.max(divHw + 2.0, hw * 0.62), Math.max(divHw + 2.5, hw - 1.0))
        );
      case 'offPiste':
        return sideSign * rng.nextRange(hw + 0.5, hw + 4.0);
      case 'middle':
      default:
        return rng.nextRange(-(hw * 0.72), hw * 0.72);
    }
  }

  registerLandmarkCollider(
    landmarkReq: SegmentLandmarkRequirement,
    visual: VisualSpec,
    yawPolicy: LandmarkYawPolicy,
    collider: LandmarkColliderSpec,
    scale: number,
  ): void {
    const meshYawOffset = visual.kind === 'mesh' ? visual.yawOffset : undefined;
    const resolvedYaw = resolveLandmarkWorldYaw(
      landmarkReq.yawRad,
      landmarkReq.x,
      yawPolicy,
      meshYawOffset,
    );
    const cosY = Math.cos(resolvedYaw);
    const sinY = Math.sin(resolvedYaw);
    const offX = collider.offsetX ?? 0;
    const offZ = collider.offsetZ ?? 0;
    const centerX = landmarkReq.worldX + (offX * cosY + offZ * sinY) * scale;
    const centerZ = landmarkReq.worldZ + (-offX * sinY + offZ * cosY) * scale;
    const halfW = collider.halfWidth * scale;
    const halfD = collider.halfDepth * scale;
    const height = collider.height * scale;
    const skirtDepth = (collider.skirtDepth ?? 1.5) * scale;
    const boundingRadius = Math.hypot(halfW, halfD);

    this.pools.structures.add(
      collider.id,
      this.segment.id,
      centerX,
      landmarkReq.worldY,
      centerZ,
      resolvedYaw,
      halfW,
      halfD,
      height,
      skirtDepth,
      boundingRadius,
      collider.impact.effect !== 'stumble',
      collider.impact.presentsDropped === 'all'
        ? STRUCTURE_DROPS_ALL
        : collider.impact.presentsDropped,
      collider.impact.speedRetention,
      collider.recoveryMode === 'local'
        ? STRUCTURE_RECOVERY_LOCAL
        : STRUCTURE_RECOVERY_AIRLIFT,
      collider.cameraLiftOver === false ? 0 : 1,
    );
  }

  registerGateUprightStructures(markOccupationGrid: boolean): void {
    const landmarks = this.segment.landmarks;
    for (let i = 0; i < landmarks.length; i++) {
      const lm = landmarks[i]!;
      if (lm.kind !== 'forkArch') continue;

      const halfSpan = computeGateHalfSpanM(lm.gateHalfWidth);
      const isChapterGate =
        lm.visual.kind === 'procedural' && lm.visual.variant === 'chapter_gate';
      const spec = isChapterGate
        ? GATE_UPRIGHT_COLLIDER_SPECS.chapterGate
        : GATE_UPRIGHT_COLLIDER_SPECS.trailGate;
      const skirtDepth = spec.skirtDepth ?? 2.4;
      const boundingRadius = Math.hypot(spec.halfWidth, spec.halfDepth);
      const rightX = Math.cos(lm.yawRad);
      const rightZ = -Math.sin(lm.yawRad);

      for (let sideSign = -1; sideSign <= 1; sideSign += 2) {
        const ux = lm.worldX + sideSign * halfSpan * rightX;
        const uz = lm.worldZ + sideSign * halfSpan * rightZ;
        const idx = this.pools.structures.add(
          spec.id,
          this.segment.id,
          ux,
          lm.worldY,
          uz,
          lm.yawRad,
          spec.halfWidth,
          spec.halfDepth,
          spec.height,
          skirtDepth,
          boundingRadius,
          true,
          STRUCTURE_DROPS_ALL,
          0,
          STRUCTURE_RECOVERY_LOCAL,
          0,
        );
        if (markOccupationGrid && idx >= 0) {
          this.ledger.addOccupation(idx, ux, uz, boundingRadius + 1.5);
        }
      }
    }
  }

  hasStaticObstacleOverlapOnSegment(wx: number, wz: number, clearanceM: number): boolean {
    const segmentId = this.segment.id;
    const hazards = this.pools.hazards;
    for (let i = 0; i < hazards.count; i++) {
      if (hazards.segmentIds[i] !== segmentId) continue;
      const dx = wx - hazards.posX[i]!;
      const dz = wz - hazards.posZ[i]!;
      const r = clearanceM + hazards.radius[i]!;
      if (dx * dx + dz * dz <= r * r) return true;
    }
    const ramps = this.pools.ramps;
    for (let i = 0; i < ramps.count; i++) {
      if (ramps.segmentIds[i] !== segmentId) continue;
      const dx = wx - ramps.posX[i]!;
      const dz = wz - ramps.posZ[i]!;
      const r = clearanceM + Math.max(ramps.width[i]!, ramps.length[i]!) * 0.5 + 1.0;
      if (dx * dx + dz * dz <= r * r) return true;
    }
    const structures = this.pools.structures;
    for (let i = 0; i < structures.count; i++) {
      if (structures.segmentIds[i] !== segmentId) continue;
      const dx = wx - structures.posX[i]!;
      const dz = wz - structures.posZ[i]!;
      const r = clearanceM + structures.boundingRadius[i]!;
      if (dx * dx + dz * dz <= r * r) return true;
    }
    return false;
  }

  pickWeightedSpawnRule(
    rules: readonly StageSpawnRule[],
    rng: SeededRng,
  ): StageSpawnRule | undefined {
    return rng.pickWeighted(rules, (r) => r.weight);
  }

  pickWeightedDeliveryRule(
    rules: readonly StageDeliveryRule[],
    rng: SeededRng,
  ): StageDeliveryRule | undefined {
    return rng.pickWeighted(rules, (r) => r.weight);
  }

  pickWeightedCreatureRule(
    rules: readonly StageCreatureRule[],
    rng: SeededRng,
  ): StageCreatureRule | undefined {
    return rng.pickWeighted(rules, (r) => r.weight);
  }

  pickWeightedRampRule(
    rules: readonly StageRampRule[],
    rng: SeededRng,
  ): StageRampRule | undefined {
    return rng.pickWeighted(rules, (r) => r.weight);
  }
}
