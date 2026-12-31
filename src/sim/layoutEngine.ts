import { clamp, degToRad } from '../core/math';
import { SeededRng } from '../core/rng';
import { SpatialGrid } from '../core/spatialGrid';
import {
  computeGateHalfSpanM,
  GATE_UPRIGHT_COLLIDER_SPECS,
} from '../content/cameraClearance';
import {
  GOAL_FINISH_ARCH_S,
  resolveBandCourierEnvelope,
  type LevelDifficultyModifiers,
} from '../content/campaignLevels';
import { getCreatureDef } from '../content/creatures';
import { getDeliveryZoneDef } from '../content/deliveryZones';
import {
  getHazardDef,
  getRampDef,
  SNOW_BRIDGE_ARCH_DEF_ID,
  SNOW_BRIDGE_ARCH_DROP_M,
  SNOW_BRIDGE_SUSPENSION_DEF_ID,
  SNOW_BRIDGE_WIDTH_M,
} from '../content/hazards';
import {
  computeOpenTrailSlopeWeight,
  computeProgressiveObstacleSpacingScale,
  FORK_REWARD_TUNING,
  GOLDEN_GLOW_TUNING,
  PROGRESSIVE_DIFFICULTY_TUNING,
  SKI_FEEL_TUNING,
  SPEED_PATCH_TUNING,
  type ForkRewardTuning,
  type ProgressiveDifficultyTuning,
  type SpeedPatchTuning,
} from '../content/gameplayTuning';
import { getPresentDef } from '../content/presents';
import type { ForkDifficultyRole } from '../content/stageDifficulty';
import { sanitizeUnitProbability } from '../content/stages';
import {
  BASE_CHILD_SLOT_SPREAD_M,
  CHARACTER_SCALE_TUNING,
  resolveChildSlotSpreadMultiplier,
} from '../content/visibilityTuning';
import {
  DEFAULT_PACING_EXPERIMENT_MODE,
  resolveLandmarkWorldYaw,
  type DeliveryZoneDef,
  type HazardDef,
  type LandmarkColliderSpec,
  type LandmarkYawPolicy,
  type PacingExperimentMode,
  type PlacementBand,
  type RampDef,
  type StageCreatureRule,
  type StageDeliveryRule,
  type StageRampRule,
  type StageSpawnRule,
  type VisualSpec,
} from '../content/types';
import {
  createDeckSurfaceOut,
  createMountainSampleOut,
  createPisteHeightOut,
  createSpineFrameOut,
  createSpineProjectionOut,
  DECK_SURFACE_PACKED,
  evaluateDeckSurfaceAt,
  getDeckCamberM,
  MACRO_SPINE_QUERY_PAD_M,
  SNOW_BRIDGE_APRON_LENGTH_M,
  SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
  SPEED_PATCH_KIND_HALFPIPE_FLOOR,
  SPEED_PATCH_KIND_OPEN_TRAIL,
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
} from './contracts';
import { CREVASSE_JUMP_LEAD_INSET_M, isPointAtCrevasseCutout } from './crevasseFissure';
import type { EntityPools } from './entityPools';
import {
  buildSegmentTensionEnvelope,
  composeSegmentBudget,
  computeSegmentZoneBlueprint,
  estimateApproachSpeedMps,
  getDirectorObstacleSpacingMult,
  getZoneBlueprintObstacleSpacingMult,
  isLethalHazardForbiddenByDirector,
  planSegmentMicroSetpieces,
  promotePresentDefId,
  resolvePacingFlags,
  validateJumpReachability,
  type PacingExperimentFlags,
  type PlannedMicroSetpiece,
  type SegmentTensionEnvelope,
  type SegmentZoneBlueprint,
} from './pacingExperiments';
import {
  AIR_DRAG_LINEAR,
  AIR_DRAG_QUADRATIC,
  computeRampLaunchPitchRad,
} from './skiPhysics';
import type { TrailSegment } from './trailSegment';
import {
  computeHalfpipeFraming,
  computeHalfpipeWeavePath,
  computeSideSpurWeavePath,
  createHalfpipeFramingOut,
  createHalfpipeWeavePathOut,
  createSideSpurWeavePathOut,
  createSpurPeelOffRangeOut,
  createSpurSeparatedRangeOut,
  evaluateHalfpipeWeaveX,
  evaluateSideSpurWeaveX,
  findSpurPeelOffRange,
  findSpurSeparatedRange,
  getHalfpipeWeaveStationLane,
  getSideSpurWeaveStationLane,
  type HalfpipeFramingOut,
  type HalfpipeWeavePathOut,
  type SideSpurWeavePathOut,
  type SpurPeelOffRangeOut,
  type SpurSeparatedRangeOut,
} from './trailSpine';

const STANDARD_SLALOM_GATE_HALF_WIDTH_M = 3.4;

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

/**
 * Coordinates delivery cadence across fork boundaries without pack-capacity acceleration
 * so pack limits (10-16 gifts) remain a clear strategic trade-off.
 */
export class PacingDirector {
  private readonly endDeliveryGapBySegment = new Map<number, number>();
  private rng: SeededRng;

  constructor(seed: number | string = 1) {
    this.rng = new SeededRng(seed);
  }

  reset(seed: number | string): void {
    this.rng = new SeededRng(seed);
    this.endDeliveryGapBySegment.clear();
  }

  seedSegmentEndDeliveryGap(segmentId: number, gapM: number): void {
    if (!Number.isFinite(gapM) || gapM < 0) return;
    this.endDeliveryGapBySegment.set(segmentId, gapM);
  }

  pruneSegment(segmentId: number): void {
    this.endDeliveryGapBySegment.delete(segmentId);
  }

  /**
   * Computes local s-positions along `segment` where guaranteed Delivery Zones spawn,
   * preserving steady 150-220m cadence across forks.
   */
  planDeliveryPositions(
    segment: TrailSegment,
    outPositions: number[],
    blockedWindows?: readonly RampWindow[],
    zoneBlueprint?: SegmentZoneBlueprint | null,
    cadenceMult = 1.0,
  ): void {
    outPositions.length = 0;

    const prevGap =
      segment.prevSegmentId !== null
        ? (this.endDeliveryGapBySegment.get(segment.prevSegmentId) ?? 35)
        : 35;
    segment.prevEndDeliveryGapM = prevGap;

    const [baseMin, baseMax] = segment.stage.layout.deliveryCadenceM;
    const rawMinCadence = Math.max(150, baseMin);
    const rawMaxCadence = Math.min(220, baseMax);
    const minCadence =
      cadenceMult === 1.0 ? rawMinCadence : Math.max(135, Math.round(rawMinCadence * cadenceMult));
    const maxCadence =
      cadenceMult === 1.0
        ? rawMaxCadence
        : Math.min(230, Math.max(minCadence + 15, Math.round(rawMaxCadence * cadenceMult)));

    const segRng = this.rng.fork(`deliv_${segment.id}`);
    const minStartS = segment.fork.isForkChild ? 28 : 26;
    const maxEndS = segment.fork.hasFork
      ? Math.max(minStartS + 10, segment.fork.obstacleFreeStartS - 5)
      : segment.length - 20;

    const hasBlocked = blockedWindows !== undefined && blockedWindows.length > 0;
    const findBlockingWindow = (s: number): RampWindow | null => {
      if (!hasBlocked) return null;
      for (let i = 0; i < blockedWindows.length; i++) {
        const bw = blockedWindows[i]!;
        const pad = bw.deliveryPadM ?? 2;
        if (s > bw.startS - pad && s < bw.endS + pad) return bw;
      }
      return null;
    };
    const resolveUnblockedS = (s: number, lastS: number): number | null => {
      const bw = findBlockingWindow(s);
      if (bw === null) return s;
      const pad = bw.deliveryPadM ?? 2;
      const beforeS = bw.startS - pad;
      const afterS = bw.endS + pad;
      const beforeGap = beforeS - lastS;
      const afterGap = afterS - lastS;
      const beforeOk =
        beforeS >= minStartS &&
        beforeS <= maxEndS &&
        beforeGap >= 85 &&
        beforeGap <= 240 &&
        findBlockingWindow(beforeS) === null;
      const afterOk =
        afterS >= minStartS &&
        afterS <= maxEndS &&
        afterGap >= 85 &&
        afterGap <= 240 &&
        findBlockingWindow(afterS) === null;
      if (beforeOk && afterOk) {
        if (afterGap > 235) return beforeS;
        if (beforeGap < 100) return afterS;
        return Math.abs(s - beforeS) <= Math.abs(afterS - s) ? beforeS : afterS;
      }
      if (beforeOk) return beforeS;
      if (afterOk) return afterS;
      return null;
    };

    // B1 2-Zone Transition Delivery Anchoring: place primary delivery inside [240..310 m] Transition vista
    if (zoneBlueprint?.enabled) {
      let lastPlacedS = -prevGap;
      const transS = clamp(zoneBlueprint.transitionDeliveryS, minStartS, maxEndS);
      if (transS - lastPlacedS > 225) {
        const earlyTarget = clamp(transS - 175, minStartS + 20, transS - 120);
        const earlyResolved = hasBlocked ? resolveUnblockedS(earlyTarget, lastPlacedS) : earlyTarget;
        if (earlyResolved !== null && earlyResolved < transS - 95) {
          outPositions.push(earlyResolved);
          lastPlacedS = earlyResolved;
        }
      }
      const transResolved = hasBlocked ? resolveUnblockedS(transS, lastPlacedS) : transS;
      if (transResolved !== null && transResolved - lastPlacedS >= 85) {
        outPositions.push(transResolved);
        lastPlacedS = transResolved;
      }
      if (zoneBlueprint.tailDeliveryS !== null) {
        const tailTarget = clamp(zoneBlueprint.tailDeliveryS, lastPlacedS + 135, maxEndS);
        const tailResolved = hasBlocked ? resolveUnblockedS(tailTarget, lastPlacedS) : tailTarget;
        if (tailResolved !== null && tailResolved - lastPlacedS >= 120) {
          outPositions.push(tailResolved);
          lastPlacedS = tailResolved;
        }
      }
      const endGap = Math.max(0, segment.length - lastPlacedS);
      this.endDeliveryGapBySegment.set(segment.id, endGap);
      segment.endDeliveryGapM = endGap;
      return;
    }

    let lastPlacedS = -prevGap;
    let targetGap = segRng.nextRange(minCadence, maxCadence);
    let candidateS = lastPlacedS + targetGap;

    while (candidateS <= maxEndS) {
      let clampedS = clamp(candidateS, minStartS, maxEndS);
      // If no second zone will fit after clampedS, nudge forward if needed so endGap <= 188m
      if (
        segment.length - clampedS > 188 &&
        maxEndS - clampedS < minCadence
      ) {
        const desiredTailS = segment.length - 188;
        if (desiredTailS - lastPlacedS <= maxCadence && desiredTailS <= maxEndS) {
          clampedS = Math.max(clampedS, desiredTailS);
        }
      }

      if (hasBlocked) {
        const resolved = resolveUnblockedS(clampedS, lastPlacedS);
        if (resolved !== null) {
          outPositions.push(resolved);
          lastPlacedS = resolved;
        } else {
          const bw = findBlockingWindow(clampedS);
          if (bw !== null) {
            const jumpS = bw.endS + (bw.deliveryPadM ?? 2);
            if (jumpS <= maxEndS && jumpS > candidateS) {
              candidateS = jumpS;
              continue;
            }
          }
          break;
        }
      } else if (clampedS - lastPlacedS >= 145) {
        outPositions.push(clampedS);
        lastPlacedS = clampedS;
      }
      targetGap = segRng.nextRange(minCadence, maxCadence);
      candidateS = lastPlacedS + targetGap;
    }

    // Ensure gap through end of segment stays within cadence on the next segment
    const tailGap = segment.length - lastPlacedS;
    if (tailGap > 188 && maxEndS - lastPlacedS >= (hasBlocked ? 85 : minCadence)) {
      const minStep = hasBlocked ? Math.min(minCadence, Math.max(85, maxEndS - lastPlacedS)) : minCadence;
      const rawSafetyS = clamp(
        lastPlacedS + segRng.nextRange(minStep, Math.min(maxCadence, maxEndS - lastPlacedS)),
        minStartS,
        maxEndS,
      );
      const safetyS = hasBlocked ? resolveUnblockedS(rawSafetyS, lastPlacedS) : rawSafetyS;
      if (safetyS !== null && safetyS - lastPlacedS >= (hasBlocked ? 85 : minCadence)) {
        outPositions.push(safetyS);
        lastPlacedS = safetyS;
      }
    }

    const endGap = Math.max(0, segment.length - lastPlacedS);
    this.endDeliveryGapBySegment.set(segment.id, endGap);
    segment.endDeliveryGapM = endGap;
  }
}

interface RampWindow {
  readonly startS: number;
  readonly endS: number;
  readonly deliveryPadM?: number;
}

interface PlacedRampRecord {
  posX: number;
  posY: number;
  posZ: number;
  yawRad: number;
  pitchRad: number;
  rampDef: RampDef | null;
}

const MAX_PLACED_RAMPS_PER_SEG = 24;
const MAX_PLACED_SLALOM_PER_SEG = 24;
const MIN_SLALOM_GATE_GAP_M = 55.5;

function computePitchedRampHalfLengthM(length: number, height: number, pitchRad: number): number {
  return length * 0.5 * Math.cos(pitchRad) - height * Math.sin(pitchRad);
}
const MAX_ARC_STEPS = 160;
const AERIAL_PRESENT_MIN_CLEARANCE_M = 2.25;
const AERIAL_ARC_GENTLE = ['gift_common', 'gift_uncommon', 'gift_common'] as const;
const AERIAL_ARC_GENTLE_HIGH = ['gift_common', 'gift_classic', 'gift_common'] as const;
const AERIAL_ARC_STANDARD = ['gift_common', 'gift_uncommon', 'gift_classic', 'gift_uncommon'] as const;
const AERIAL_ARC_STEEP = [
  'gift_uncommon',
  'gift_classic',
  'gift_rare',
  'gift_classic',
  'gift_uncommon',
] as const;
const CREVASSE_BRIDGE_GIFTS = ['gift_rare'] as const;
const CREVASSE_JUMP_GIFTS = ['gift_rare'] as const;
const PRESENT_TIER_ORDER = [
  'gift_common',
  'gift_uncommon',
  'gift_classic',
  'gift_rare',
  'gift_deluxe',
] as const;

function getPresentTierIndex(defId: string): number {
  if (defId === 'gift_common') return 0;
  if (defId === 'gift_uncommon') return 1;
  if (defId === 'gift_classic') return 2;
  if (defId === 'gift_rare') return 3;
  if (defId === 'gift_deluxe') return 4;
  return -1;
}

function demotePresentOneTier(defId: string): string {
  const idx = getPresentTierIndex(defId);
  if (idx <= 0) return defId;
  return PRESENT_TIER_ORDER[idx - 1]!;
}

function promotePresentWithCap(
  defId: string,
  shift: number,
  maxTierId: (typeof PRESENT_TIER_ORDER)[number],
): string {
  if (shift <= 0) return defId;
  const curIdx = getPresentTierIndex(defId);
  const maxIdx = getPresentTierIndex(maxTierId);
  if (curIdx < 0 || maxIdx < 0 || curIdx >= maxIdx) {
    return defId;
  }
  const promoted = promotePresentDefId(defId, shift);
  const promotedIdx = getPresentTierIndex(promoted);
  if (promotedIdx > maxIdx) {
    return maxTierId;
  }
  return promoted;
}

/**
 * Multi-track declarative layout engine baking placements once via trackToWorld(s, x)
 * into authoritative World Space (X, Y, Z) while enforcing safeX, post-brow, and fork runway invariants.
 */
export class LayoutEngine {
  private readonly pacing: PacingDirector;
  private readonly difficultyTuning: ProgressiveDifficultyTuning;
  private readonly gravityMps2: number;
  private readonly goldenGlowPointMultiplier: number;
  private readonly speedPatchTuning: SpeedPatchTuning;
  private readonly forkRewardTuning: ForkRewardTuning;
  private pacingMode: PacingExperimentMode = DEFAULT_PACING_EXPERIMENT_MODE;
  private pacingFlags: PacingExperimentFlags = resolvePacingFlags(DEFAULT_PACING_EXPERIMENT_MODE);
  private rng: SeededRng;

  private readonly segmentOccupationGrid = new SpatialGrid<number>(12);
  private readonly scratchFrame: SpineFrameOut = createSpineFrameOut();
  private readonly scratchMountain: MountainSampleOut = createMountainSampleOut();
  private readonly scratchPiste: PisteHeightOut = createPisteHeightOut();
  private readonly crevasseDeckScratch = createDeckSurfaceOut();
  private readonly halfpipeFramingScratch: HalfpipeFramingOut = createHalfpipeFramingOut();
  private readonly halfpipeWeaveScratch: HalfpipeWeavePathOut = createHalfpipeWeavePathOut();
  private readonly halfpipeCountsScratch = {
    hazardCount: 0,
    presentCount: 0,
    creatureCount: 0,
    slalomGateCount: 0,
    speedPatchCount: 0,
  };
  private readonly spS = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  private readonly spLat = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  private readonly spCenterX = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  private readonly spCenterY = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  private readonly spCenterZ = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  private readonly spLeftX = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  private readonly spLeftY = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  private readonly spLeftZ = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  private readonly spRightX = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  private readonly spRightY = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  private readonly spRightZ = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  private readonly spNormalX = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  private readonly spNormalY = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  private readonly spNormalZ = new Float32Array(SPEED_PATCH_SAMPLE_COUNT);
  private readonly overlapInfoScratch = {
    parentS: 0,
    parentD: 0,
    parentHw: 0,
    spurHw: 0,
  };
  private readonly spurPeelScratch: SpurPeelOffRangeOut = createSpurPeelOffRangeOut();
  private readonly spurSepScratch: SpurSeparatedRangeOut = createSpurSeparatedRangeOut();
  private readonly spurWeaveScratch: SideSpurWeavePathOut = createSideSpurWeavePathOut();
  private readonly arcProjScratch: SpineProjectionOut = createSpineProjectionOut();
  private readonly scratchPlacement = {
    posX: 0,
    posY: 0,
    posZ: 0,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
  };
  private readonly deliverySBuffer: number[] = [];
  private readonly rampWindows: RampWindow[] = [];
  private readonly deliveryBlockedWindows: RampWindow[] = [];
  private readonly setpieceWindows: RampWindow[] = [];
  private readonly steepRampRanges: RampWindow[] = [];
  private readonly placedRamps: PlacedRampRecord[] = Array.from(
    { length: MAX_PLACED_RAMPS_PER_SEG },
    () => ({
      posX: 0,
      posY: 0,
      posZ: 0,
      yawRad: 0,
      pitchRad: 0,
      rampDef: null,
    }),
  );
  private placedRampCount = 0;
  private slalomClearanceCount = 0;
  private readonly slalomClearX = new Float32Array(MAX_PLACED_SLALOM_PER_SEG);
  private readonly slalomClearZ = new Float32Array(MAX_PLACED_SLALOM_PER_SEG);
  private readonly slalomClearR = new Float32Array(MAX_PLACED_SLALOM_PER_SEG);
  private placedSlalomCount = 0;
  private readonly placedSlalomS = new Float32Array(MAX_PLACED_SLALOM_PER_SEG);
  private readonly arcX = new Float64Array(MAX_ARC_STEPS);
  private readonly arcY = new Float64Array(MAX_ARC_STEPS);
  private readonly arcZ = new Float64Array(MAX_ARC_STEPS);
  private readonly arcGroundY = new Float64Array(MAX_ARC_STEPS);
  private readonly bakeSpinesScratch: SpineView[] = [];
  private readonly rampSpinesScratch: SpineView[] = [];

  constructor(
    seed: number | string = 1,
    pacing?: PacingDirector,
    difficultyTuning: ProgressiveDifficultyTuning = PROGRESSIVE_DIFFICULTY_TUNING,
    gravityMps2 = SKI_FEEL_TUNING.gravityMps2,
    goldenGlowPointMultiplier = GOLDEN_GLOW_TUNING.pointMultiplier,
    pacingMode: PacingExperimentMode = DEFAULT_PACING_EXPERIMENT_MODE,
    speedPatchTuning: SpeedPatchTuning = SPEED_PATCH_TUNING,
    forkRewardTuning: ForkRewardTuning = FORK_REWARD_TUNING,
  ) {
    this.rng = new SeededRng(seed);
    this.pacing = pacing ?? new PacingDirector(seed);
    this.difficultyTuning = difficultyTuning;
    this.gravityMps2 = gravityMps2;
    this.goldenGlowPointMultiplier =
      Number.isFinite(goldenGlowPointMultiplier) && goldenGlowPointMultiplier > 0
        ? goldenGlowPointMultiplier
        : GOLDEN_GLOW_TUNING.pointMultiplier;
    this.speedPatchTuning = speedPatchTuning;
    this.forkRewardTuning = forkRewardTuning;
    this.pacingMode = pacingMode;
    this.pacingFlags = resolvePacingFlags(pacingMode);
  }

  getPacingMode(): PacingExperimentMode {
    return this.pacingMode;
  }

  setPacingMode(mode: PacingExperimentMode): void {
    this.pacingMode = mode;
    this.pacingFlags = resolvePacingFlags(mode);
  }

  reset(seed: number | string, pacingMode?: PacingExperimentMode): void {
    if (pacingMode !== undefined) {
      this.pacingMode = pacingMode;
      this.pacingFlags = resolvePacingFlags(pacingMode);
    }
    this.rng = new SeededRng(seed);
    this.pacing.reset(seed);
    this.segmentOccupationGrid.clear();
    this.bakeSpinesScratch.length = 0;
    this.rampSpinesScratch.length = 0;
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

    if (segment.isGoalStage) {
      this.registerGateUprightStructures(segment, pools, false);
      let deliveryZoneCount = 0;
      const plazaDef = getDeliveryZoneDef('village_plaza');
      if (plazaDef) {
        const s = Math.min(segment.length - 12, GOAL_FINISH_ARCH_S + 8);
        segment.sampleSpineFrame(s, this.scratchFrame);
        const hw = this.scratchFrame.halfWidth;
        const zoneX = clamp(6.0, -(hw - 3.5), hw - 3.5);
        this.samplePlacementSurface(segment, s, zoneX, mountainField, false, segSpines);
        const zoneRadius = Math.max(plazaDef.deliveryRadius, hw + Math.abs(zoneX) + 2.0);
        const zoneLength = Math.max(plazaDef.deliveryLength, 24);
        const idx = pools.deliveryZones.add(
          plazaDef.id,
          segment.id,
          this.scratchPlacement.posX,
          this.scratchPlacement.posY,
          this.scratchPlacement.posZ,
          this.scratchFrame.yawRad,
          zoneRadius,
          zoneLength,
        );
        if (idx >= 0) {
          deliveryZoneCount = 1;
        }
      }
      if (segment.goalThemeId === 'alpine_village' && segment.goalVillageLayout) {
        const villageLandmarks = segment.goalVillageLayout.landmarks;
        for (let i = 0; i < villageLandmarks.length; i++) {
          const lmSpec = villageLandmarks[i]!;
          segment.sampleSpineFrame(lmSpec.s, this.scratchFrame);
          this.samplePlacementSurface(segment, lmSpec.s, lmSpec.x, mountainField, false, segSpines);
          const landmarkReq: SegmentLandmarkRequirement = {
            id: `goal_village_${segment.id}_${lmSpec.id}`,
            kind: 'deliveryLandmark',
            segmentId: segment.id,
            s: lmSpec.s,
            x: lmSpec.x,
            worldX: this.scratchPlacement.posX,
            worldY: this.scratchPlacement.posY,
            worldZ: this.scratchPlacement.posZ,
            yawRad: this.scratchFrame.yawRad,
            clearanceRadius: lmSpec.clearanceRadius,
            visual: lmSpec.visual,
            yawPolicy: lmSpec.yawPolicy,
          };
          segment.addLandmarkRequirement(landmarkReq);
          if (lmSpec.collider) {
            const scale =
              lmSpec.visual.kind === 'procedural' || lmSpec.visual.kind === 'mesh'
                ? clamp(lmSpec.visual.scale ?? 1, 0.5, 2)
                : 1;
            this.registerLandmarkCollider(
              segment.id,
              landmarkReq,
              lmSpec.visual,
              lmSpec.yawPolicy,
              lmSpec.collider,
              scale,
              pools,
            );
          }
        }
      }
      segment.maxDoublePresentPoints = 0;
      return {
        deliveryZoneCount,
        hazardCount: 0,
        presentCount: 0,
        maxDoublePresentPoints: 0,
        creatureCount: 0,
        rampCount: 0,
        slalomGateCount: 0,
        speedPatchCount: 0,
      };
    }

    if (segment.isSideSpur) {
      return this.bakeSideSpur(segment, pools, mountainField, segSpines);
    }

    const startPresentIdx = pools.presents.count;
    const overrides = segment.spine.difficultyOverrides;
    const segRng = this.rng.fork(segment.id * 97 + 13);
    this.segmentOccupationGrid.clear();
    this.rampWindows.length = 0;
    this.deliveryBlockedWindows.length = 0;
    this.setpieceWindows.length = 0;
    this.steepRampRanges.length = 0;
    this.placedRampCount = 0;
    this.slalomClearanceCount = 0;
    this.placedSlalomCount = 0;
    this.registerGateUprightStructures(segment, pools, true);
    segment.zoneBlueprint = null;
    segment.tensionEnvelope = null;
    segment.appliedSetpieces = [];

    let deliveryZoneCount = 0;
    let hazardCount = 0;
    let presentCount = 0;
    let creatureCount = 0;
    let rampCount = 0;
    let slalomGateCount = 0;
    let speedPatchCount = 0;

    if (segment.isLevelEntry) {
      const presentRules = segment.stage.layout.presents;
      if (presentRules.length > 0) {
        const entryRule = this.pickWeightedSpawnRule(presentRules, segRng);
        const presentDef = entryRule ? getPresentDef(entryRule.targetId) : undefined;
        if (presentDef) {
          for (let i = 0; i < 3; i++) {
            const s = 68 + i * 34;
            if (s >= segment.length - 18) break;
            segment.sampleSpineFrame(s, this.scratchFrame);
            const hw = this.scratchFrame.halfWidth;
            const safeX = segment.sampleSafeX(s);
            const x = clamp(safeX + (i - 1) * 1.6, -(hw - 2.2), hw - 2.2);
            this.samplePlacementSurface(segment, s, x, mountainField, true, segSpines);
            const idx = pools.presents.add(
              presentDef.id,
              segment.id,
              this.scratchPlacement.posX,
              this.scratchPlacement.posY,
              this.scratchPlacement.posZ,
              segRng.nextRange(0, Math.PI * 2),
              this.scratchPlacement.normalX,
              this.scratchPlacement.normalY,
              this.scratchPlacement.normalZ,
            );
            if (idx >= 0) {
              presentCount++;
            }
          }
        }
      }
      const maxDoublePresentPoints = this.computeBakedDoublePresentPoints(
        pools,
        startPresentIdx,
        segment,
      );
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
        speedPatchCount: 0,
      };
    }

    const courierEnvelope = resolveBandCourierEnvelope(
      segment.branchCampaignTree?.recommendedSkierId,
    );
    const minContentS = segment.fork.isForkChild ? 20 : 22;
    const maxHazardS = segment.fork.hasFork
      ? segment.fork.obstacleFreeStartS - 2
      : segment.length - 12;

    const pacing = this.pacingFlags;
    const hasContractOrBeat =
      (pacing.forks && segment.forkContract !== null) ||
      (pacing.chapterArc && segment.chapterBeat !== null);
    const stageBasePitchDeg =
      0.5 * (segment.stage.terrain.pitchDeg[0] + segment.stage.terrain.pitchDeg[1]);
    const composedBudget = hasContractOrBeat
      ? composeSegmentBudget(
          pacing.forks ? segment.forkContract : null,
          pacing.chapterArc ? segment.chapterBeat : null,
          stageBasePitchDeg,
        )
      : null;
    const zoneBlueprint = pacing.bag2zone ? computeSegmentZoneBlueprint(segment) : null;
    if (zoneBlueprint !== null) {
      segment.zoneBlueprint = zoneBlueprint;
    }

    let crevasseRange: RampWindow | null = null;
    const isHarderBranch = segment.forkDifficultyRole === 'harder';
    const isEasierBranch = segment.forkDifficultyRole === 'easier';
    const fr = this.forkRewardTuning;
    const gateTierRng = segRng.fork('slalom_tier');

    // 0. Crevasse crossing: strictly either a bridge deck OR a jump ramp (never both).
    // On harder fork branches with crevasseTreasureEnabled, reward the crossing with a centerpiece gift.
    if (segment.spine.pisteFeatureKind === 'crevasse') {
      const s0 = segment.spine.featureStartS;
      const s1 = segment.spine.featureEndS;
      crevasseRange = { startS: s0, endS: s1 };
      const offsetX = segment.spine.featureOffsetX;
      if (segment.spine.featureCrevasseCrossing === 'bridge') {
        segment.sampleSpineFrame(s0, this.scratchFrame);
        const p0x = this.scratchFrame.posX + offsetX * this.scratchFrame.rightX;
        const p0y = this.scratchFrame.posY + offsetX * this.scratchFrame.rightY;
        const p0z = this.scratchFrame.posZ + offsetX * this.scratchFrame.rightZ;
        segment.sampleSpineFrame(s1, this.scratchFrame);
        const p1x = this.scratchFrame.posX + offsetX * this.scratchFrame.rightX;
        const p1y = this.scratchFrame.posY + offsetX * this.scratchFrame.rightY;
        const p1z = this.scratchFrame.posZ + offsetX * this.scratchFrame.rightZ;

        const dx = p1x - p0x;
        const dy = p1y - p0y;
        const dz = p1z - p0z;
        const horizLen = Math.hypot(dx, dz);
        const chordLen = Math.hypot(horizLen, dy);
        const bridgeYaw = Math.atan2(-dx, -dz);
        const bridgePitch = Math.atan2(dy, horizLen);
        const bridgeLen = chordLen + 4.0;
        const midX = 0.5 * (p0x + p1x);
        const midY = 0.5 * (p0y + p1y);
        const midZ = 0.5 * (p0z + p1z);

        const deckDefId =
          segment.spine.featureBridgeStyle === 'suspension'
            ? SNOW_BRIDGE_SUSPENSION_DEF_ID
            : SNOW_BRIDGE_ARCH_DEF_ID;
        const bridgeIdx = pools.decks.add(
          deckDefId,
          segment.id,
          midX,
          midY,
          midZ,
          bridgeYaw,
          bridgePitch,
          SNOW_BRIDGE_WIDTH_M,
          bridgeLen,
          SNOW_BRIDGE_ARCH_DROP_M,
          SNOW_BRIDGE_APRON_LENGTH_M,
          SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
          DECK_SURFACE_PACKED,
        );
        if (bridgeIdx >= 0) {
          this.rampWindows.push({
            startS: s0 - 18,
            endS: s1 + 18,
            deliveryPadM: pacing.setpieces ? 34 : 14,
          });
          if (isHarderBranch && fr.crevasseTreasureEnabled) {
            const crevGiftRng = segRng.fork('crevasse_treasure');
            const camberM = getDeckCamberM(deckDefId);
            for (let g = 0; g < CREVASSE_BRIDGE_GIFTS.length; g++) {
              const u = CREVASSE_BRIDGE_GIFTS.length === 1 ? 0.5 : 0.35 + g * 0.30;
              const gx = p0x + dx * u;
              const chordY = p0y + dy * u;
              const gz = p0z + dz * u;
              const deckHit = evaluateDeckSurfaceAt(
                gx,
                gz,
                chordY,
                pools.decks,
                this.crevasseDeckScratch,
                1.5,
                4.0,
              );
              const uCamber = 2 * u - 1;
              const gy = deckHit
                ? this.crevasseDeckScratch.heightY
                : chordY + camberM * (1 - uCamber * uCamber);
              const nx = deckHit ? this.crevasseDeckScratch.normalX : 0;
              const ny = deckHit ? this.crevasseDeckScratch.normalY : 1;
              const nz = deckHit ? this.crevasseDeckScratch.normalZ : 0;
              let giftId: string = CREVASSE_BRIDGE_GIFTS[g]!;
              if (fr.hardBranchSelectiveTierShift > 0) {
                giftId =
                  g === 0 && crevGiftRng.nextBool(0.20)
                    ? 'gift_deluxe'
                    : promotePresentWithCap(
                        giftId,
                        fr.hardBranchSelectiveTierShift,
                        'gift_rare',
                      );
              }
              const addedIdx = pools.presents.add(
                giftId,
                segment.id,
                gx,
                gy,
                gz,
                crevGiftRng.nextRange(0, Math.PI * 2),
                nx,
                ny,
                nz,
              );
              if (addedIdx >= 0) {
                presentCount++;
              }
            }
          }
        }
      } else {
        let jumpLandingEndS = s1 + 22;
        if (pacing.setpieces) {
          const reach = validateJumpReachability(
            segment,
            Math.max(12, s0 - 6),
            Math.max(12, s1 - s0 - 4),
            'ski_ramp_steep',
            courierEnvelope,
          );
          jumpLandingEndS = Math.max(jumpLandingEndS, s0 + reach.requiredClearanceM);
        }
        this.rampWindows.push({
          startS: s0 - 18,
          endS: jumpLandingEndS,
          deliveryPadM: pacing.setpieces ? 34 : 14,
        });
        const steepDef = getRampDef('ski_ramp_steep');
        if (steepDef) {
          const midS = 0.5 * (s0 + s1);
          const halfSpanS = 0.5 * (s1 - s0);
          const minJumpLeadDs = -halfSpanS + CREVASSE_JUMP_LEAD_INSET_M;
          segment.sampleSpineFrame(s0 - 2.0, this.scratchFrame);
          const approxCosP = Math.max(0.5, Math.cos(this.scratchFrame.pitchRad));
          const approxPitchedHalfL = computePitchedRampHalfLengthM(
            steepDef.length,
            steepDef.height,
            this.scratchFrame.pitchRad,
          );
          const maxCenterDs = minJumpLeadDs - 0.15 - approxPitchedHalfL;
          let rampS = clamp(midS + maxCenterDs / approxCosP, Math.max(12, s0 - 12.0), s0 - 2.0);
          segment.sampleSpineFrame(rampS, this.scratchFrame);
          const cc = segment.spine.crevasseCutout;
          if (cc !== undefined) {
            const cosP = Math.max(0.5, Math.cos(this.scratchFrame.pitchRad));
            const pitchedHalfL = computePitchedRampHalfLengthM(
              steepDef.length,
              steepDef.height,
              this.scratchFrame.pitchRad,
            );
            const fwdX = -Math.sin(this.scratchFrame.yawRad);
            const fwdZ = -Math.cos(this.scratchFrame.yawRad);
            const lipX =
              this.scratchFrame.posX + offsetX * this.scratchFrame.rightX + fwdX * pitchedHalfL;
            const lipZ =
              this.scratchFrame.posZ + offsetX * this.scratchFrame.rightZ + fwdZ * pitchedHalfL;
            const lipDs = (lipX - cc.originX) * cc.fwdX + (lipZ - cc.originZ) * cc.fwdZ;
            const overhang = lipDs - (minJumpLeadDs - 0.15);
            if (overhang > 0) {
              rampS = Math.max(12, rampS - overhang / cosP - 0.05);
              segment.sampleSpineFrame(rampS, this.scratchFrame);
            }
          }
          const rampYaw = this.scratchFrame.yawRad;
          const rampPitch = this.scratchFrame.pitchRad;
          this.samplePlacementSurface(segment, rampS, offsetX, mountainField, false, segSpines);
          const rIdx = pools.ramps.add(
            steepDef.id,
            segment.id,
            this.scratchPlacement.posX,
            this.scratchPlacement.posY,
            this.scratchPlacement.posZ,
            rampYaw,
            rampPitch,
            steepDef.width,
            steepDef.length,
            steepDef.height,
            steepDef.lipPitchBoostDeg,
          );
          if (rIdx >= 0) {
            rampCount++;
            if (isHarderBranch && fr.crevasseTreasureEnabled) {
              const crevGiftRng = segRng.fork('crevasse_treasure');
              presentCount += this.placeRampAerialPresents(
                segment,
                {
                  posX: this.scratchPlacement.posX,
                  posY: this.scratchPlacement.posY,
                  posZ: this.scratchPlacement.posZ,
                  yawRad: rampYaw,
                  pitchRad: rampPitch,
                  rampDef: steepDef,
                },
                crevGiftRng,
                pools,
                mountainField,
                0,
                CREVASSE_JUMP_GIFTS,
                true,
                fr.hardBranchSelectiveTierShift,
              );
            }
          }
        }
      }
    }

    // 0b. Superpipe active choreography: third-aligned 2x gates, full-bowl weaving presents,
    // and at most one minimal floor-clamped patrolling bear (or small boulder if creatures disabled).
    if (segment.spine.pisteFeatureKind === 'halfpipe') {
      const counts = this.halfpipeCountsScratch;
      counts.hazardCount = 0;
      counts.presentCount = 0;
      counts.creatureCount = 0;
      counts.slalomGateCount = 0;
      counts.speedPatchCount = 0;
      this.populateHalfpipeFeatures(
        segment,
        segRng,
        pools,
        mountainField,
        segSpines,
        overrides,
        counts,
      );
      hazardCount += counts.hazardCount;
      presentCount += counts.presentCount;
      creatureCount += counts.creatureCount;
      slalomGateCount += counts.slalomGateCount;
      speedPatchCount += counts.speedPatchCount;
    }

    // 1. Guaranteed Delivery Zones (+ SegmentLandmarkRequirement)
    this.deliveryBlockedWindows.length = 0;
    for (let i = 0; i < this.rampWindows.length; i++) {
      this.deliveryBlockedWindows.push(this.rampWindows[i]!);
    }
    const narrowPinches = segment.narrowPinches;
    for (let i = 0; i < narrowPinches.length; i++) {
      const p = narrowPinches[i]!;
      this.deliveryBlockedWindows.push({
        startS: p.startS - 6,
        endS: p.endS + 6,
        deliveryPadM: 10,
      });
    }
    this.pacing.planDeliveryPositions(
      segment,
      this.deliverySBuffer,
      this.deliveryBlockedWindows,
      zoneBlueprint,
      composedBudget ? composedBudget.deliveryCadenceMult : 1.0,
    );
    for (let i = 0; i < this.deliverySBuffer.length; i++) {
      const s = this.deliverySBuffer[i]!;
      if (this.isInsideRampWindow(s) || this.isInsideNarrowPinch(segment, s, 6)) continue;
      const rule = this.pickWeightedDeliveryRule(segment.stage.layout.deliveryZones, segRng);
      const def = rule ? getDeliveryZoneDef(rule.deliveryZoneId) : getDeliveryZoneDef('child_solo');
      if (!def) continue;

      if (this.placeDeliveryZone(segment, def, s, segRng, pools, mountainField, segSpines)) {
        deliveryZoneCount++;
      }
    }

    // 1b. Precompute initial B2 4-State Tension Envelope before setpieces & hazards
    let tensionEnvelope: SegmentTensionEnvelope | null = null;
    const directorApproachSpeedMps = pacing.director
      ? estimateApproachSpeedMps(segment, segment.length * 0.5, courierEnvelope.minSkier).speedMps
      : 24.0;
    if (pacing.director) {
      tensionEnvelope = buildSegmentTensionEnvelope({
        segmentId: segment.id,
        lengthM: segment.length,
        hasFork: segment.fork.hasFork,
        approachSpeedMps: directorApproachSpeedMps,
        crevasseRange,
        steepRampRanges: this.steepRampRanges,
        deliveryPositions: this.deliverySBuffer,
      });
      segment.tensionEnvelope = tensionEnvelope;
    }

    // 1c. B4 Terrain-Coupled 60-120 m Micro-Setpieces (also honors B5 chapter-arc preferredSetpiece)
    const preferredSetpiece =
      pacing.chapterArc && segment.chapterBeat?.preferredSetpiece
        ? segment.chapterBeat.preferredSetpiece
        : null;
    if (pacing.setpieces || preferredSetpiece !== null) {
      const setpieceRng = segRng.fork('micro_setpieces');
      const plannedSetpieces = planSegmentMicroSetpieces(
        segment,
        this.deliverySBuffer,
        this.deliveryBlockedWindows,
        preferredSetpiece,
        setpieceRng,
        courierEnvelope,
      );
      segment.appliedSetpieces = plannedSetpieces;
      const baseTierShift = composedBudget ? composedBudget.presentTierShift : 0;
      const selectiveTierShift = isHarderBranch ? fr.hardBranchSelectiveTierShift : 0;
      const setpieceGateChance = isHarderBranch
        ? fr.hardBranchSetpieceGateChance
        : isEasierBranch
          ? fr.easyBranchSetpieceGateChance
          : fr.neutralBranchSetpieceGateChance;
      for (let i = 0; i < plannedSetpieces.length; i++) {
        const sp = plannedSetpieces[i]!;
        const prevSteepCount = this.steepRampRanges.length;
        const spCounts = this.placeMicroSetpiece(
          segment,
          sp,
          setpieceRng,
          pools,
          mountainField,
          segSpines,
          tensionEnvelope,
          baseTierShift,
          selectiveTierShift,
          setpieceGateChance,
          isHarderBranch,
          isEasierBranch,
          gateTierRng,
        );
        hazardCount += spCounts.hazardCount;
        presentCount += spCounts.presentCount;
        rampCount += spCounts.rampCount;
        slalomGateCount += spCounts.slalomGateCount;
        if (
          sp.kind !== 'crevasse_vista_sprint' ||
          segment.spine.pisteFeatureKind !== 'crevasse'
        ) {
          this.setpieceWindows.push({ startS: sp.startS, endS: sp.endS });
        }
        // Refresh B2 Tension Envelope immediately if this setpiece placed a steep kicker so
        // downstream setpieces on the same segment honor its post-landing PeakFade cushion.
        if (pacing.director && this.steepRampRanges.length > prevSteepCount) {
          tensionEnvelope = buildSegmentTensionEnvelope({
            segmentId: segment.id,
            lengthM: segment.length,
            hasFork: segment.fork.hasFork,
            approachSpeedMps: directorApproachSpeedMps,
            crevasseRange,
            steepRampRanges: this.steepRampRanges,
            deliveryPositions: this.deliverySBuffer,
          });
          segment.tensionEnvelope = tensionEnvelope;
        }
      }
    }

    // 2. Explicit Playable Ski Ramps (weighted by stage difficulty)
    const rampRules = segment.stage.layout.ramps;
    const fallbackRampDef = getRampDef('ski_ramp_standard');
    const effectiveRampChance = composedBudget
      ? clamp(segment.stage.terrain.rampChance * composedBudget.rampChanceMult, 0, 0.95)
      : segment.stage.terrain.rampChance;
    if (((rampRules && rampRules.length > 0) || fallbackRampDef) && maxHazardS > minContentS + 40) {
      const rampSlotSpan = composedBudget && composedBudget.rampChanceMult > 1.3 ? 58 : 75;
      for (let slotS = minContentS + 24; slotS < maxHazardS - 32; slotS += rampSlotSpan) {
        if (!segRng.nextBool(effectiveRampChance)) continue;
        const rampVariantRng = segRng.fork(`ramp_var_${segment.id}_${Math.round(slotS)}`);
        const rampRule =
          rampRules && rampRules.length > 0
            ? this.pickWeightedRampRule(rampRules, rampVariantRng)
            : undefined;
        let rampDef =
          (rampRule ? getRampDef(rampRule.rampId) : undefined) ?? fallbackRampDef;
        if (composedBudget?.preferSteepRamps && rampVariantRng.nextBool(0.65)) {
          rampDef = getRampDef('ski_ramp_steep') ?? rampDef;
        }
        if (!rampDef) continue;

        const s = clamp(slotS + segRng.nextRange(-10, 10), minContentS + 10, maxHazardS - 30);
        let clearAfterM = rampDef.landingClearanceM ?? 28;
        if (pacing.setpieces) {
          const reach = validateJumpReachability(segment, s, 0, rampDef.id, courierEnvelope);
          if (!reach.reachableForTargetBand) continue;
          rampDef = getRampDef(reach.recommendedRampId) ?? rampDef;
          clearAfterM = Math.max(clearAfterM, reach.requiredClearanceM);
        }
        if (this.overlapsRampWindow(s - 6, s + clearAfterM + 6)) continue;
        if (this.overlapsNarrowPinch(segment, s - 6, s + clearAfterM + 6, 6)) continue;
        if (this.overlapsSetpieceWindow(s - 6, s + clearAfterM + 6)) continue;
        segment.sampleSpineFrame(s, this.scratchFrame);
        const safeX = segment.sampleSafeX(s);
        const x = clamp(
          safeX + segRng.nextRange(-3.2, 3.2),
          -(this.scratchFrame.halfWidth - 3.5),
          this.scratchFrame.halfWidth - 3.5,
        );
        if (Math.abs(x) < this.scratchFrame.dividerHalfWidth + 2.5) continue;
        if (
          segment.spine.hasActiveBermAt(
            s,
            x,
            this.scratchFrame.curvature,
            this.scratchFrame.halfWidth,
          )
        ) {
          continue;
        }
        if (this.isInsideSpurMouth(segment, s, x, this.scratchFrame.halfWidth)) continue;
        if (segment.isNearCrestPocket(s)) continue;
        if (
          segment.stage.terrain.tightTurns !== undefined &&
          this.maxAbsCurvatureInSpan(segment, s, s + Math.min(clearAfterM, 34)) > 0.0115
        ) {
          continue;
        }
        segment.sampleSpineFrame(s, this.scratchFrame);
        if (this.overlapsDeliveryWindow(s - 10, s + clearAfterM + 10)) continue;

        this.samplePlacementSurface(segment, s, x, mountainField, false, segSpines);
        if (
          this.segmentOccupationGrid.hasOverlap(
            this.scratchPlacement.posX,
            this.scratchPlacement.posZ,
            10,
          ) ||
          this.overlapsAttachedSideSpur(
            segment,
            this.scratchPlacement.posX,
            this.scratchPlacement.posZ,
            x * x,
            rampDef.width * 0.5 + 2.0,
          )
        ) {
          continue;
        }
        const idx = pools.ramps.add(
          rampDef.id,
          segment.id,
          this.scratchPlacement.posX,
          this.scratchPlacement.posY,
          this.scratchPlacement.posZ,
          this.scratchFrame.yawRad,
          this.scratchFrame.pitchRad,
          rampDef.width,
          rampDef.length,
          rampDef.height,
          rampDef.lipPitchBoostDeg,
        );
        if (idx >= 0) {
          this.segmentOccupationGrid.insert(
            idx,
            this.scratchPlacement.posX,
            this.scratchPlacement.posZ,
            8,
          );
          this.rampWindows.push({ startS: s - 4, endS: s + clearAfterM });
          if (rampDef.id === 'ski_ramp_steep') {
            this.steepRampRanges.push({ startS: s, endS: s + clearAfterM });
          }
          if (this.placedRampCount < this.placedRamps.length) {
            const rec = this.placedRamps[this.placedRampCount++]!;
            rec.posX = this.scratchPlacement.posX;
            rec.posY = this.scratchPlacement.posY;
            rec.posZ = this.scratchPlacement.posZ;
            rec.yawRad = this.scratchFrame.yawRad;
            rec.pitchRad = this.scratchFrame.pitchRad;
            rec.rampDef = rampDef;
          }
          rampCount++;
        }
      }
    }

    // Refresh B2 Tension Envelope once all steep jumps are known so every steep jump receives a PeakFade cushion
    if (pacing.director && this.steepRampRanges.length > 0) {
      tensionEnvelope = buildSegmentTensionEnvelope({
        segmentId: segment.id,
        lengthM: segment.length,
        hasFork: segment.fork.hasFork,
        approachSpeedMps: directorApproachSpeedMps,
        crevasseRange,
        steepRampRanges: this.steepRampRanges,
        deliveryPositions: this.deliverySBuffer,
      });
      segment.tensionEnvelope = tensionEnvelope;
    }

    // 2b. Mid-trail Slalom Flag Gates (blue 2x, plus crimson 3x exclusive to harder forks)
    if (maxHazardS > minContentS + 32) {
      const baseSlalomMult = composedBudget ? composedBudget.slalomGateChanceMult : 1.0;
      const roleSlalomMult = isHarderBranch
        ? fr.hardBranchSlalomGateChanceMult
        : isEasierBranch
          ? fr.easyBranchSlalomGateChanceMult
          : fr.neutralBranchSlalomGateChanceMult;
      const effectiveSlalomChance = clamp(
        segment.stage.terrain.slalomGateChance * baseSlalomMult * roleSlalomMult,
        0,
        0.95,
      );
      const gateSlotSpan = 136;
      const gateHalfWidth = STANDARD_SLALOM_GATE_HALF_WIDTH_M;
      const slalomSlotRng = segRng.fork('slalom_slots');
      for (let slotS = minContentS + 18; slotS < maxHazardS - 18; slotS += gateSlotSpan) {
        const forceOpening = segment.startDistanceM === 0 && slalomGateCount === 0 && slotS >= 36;
        if (!slalomSlotRng.nextBool(effectiveSlalomChance) && !forceOpening) {
          continue;
        }
        const s = clamp(slotS + slalomSlotRng.nextRange(-6, 6), minContentS + 8, maxHazardS - 14);
        if (this.hasNearbySlalomGateS(s)) continue;
        if (this.overlapsRampWindow(s - 6, s + 6)) continue;
        if (this.isInsideNarrowPinch(segment, s, 4)) continue;
        if (this.overlapsSetpieceWindow(s - 4, s + 4)) continue;
        if (this.isInSpurMouthSpan(segment, s)) continue;
        if (this.overlapsDeliveryWindow(s - 12, s + 12)) continue;

        segment.sampleSpineFrame(s, this.scratchFrame);
        const hw = this.scratchFrame.halfWidth;
        const divHw = this.scratchFrame.dividerHalfWidth;
        if (divHw > 0.1 && hw - divHw < gateHalfWidth * 2 + 2.5) continue;

        const maxCenterX = hw - gateHalfWidth - 1.5;
        if (maxCenterX <= 0.5) continue;

        const safeX = segment.sampleSafeX(s);
        const sideSign = (slalomGateCount & 1) === 0 ? -1 : 1;
        let x = clamp(safeX + sideSign * slalomSlotRng.nextRange(0.4, 2.2), -maxCenterX, maxCenterX);
        if (divHw > 0.1 && Math.abs(x) < divHw + gateHalfWidth + 1.0) {
          x = clamp(sideSign * (divHw + gateHalfWidth + 1.2), -maxCenterX, maxCenterX);
          if (Math.abs(x) < divHw + gateHalfWidth + 0.8) continue;
        }
        const gateK = this.scratchFrame.curvature;
        if (this.slalomGateHitsBerm(segment, s, x, gateHalfWidth, gateK, hw)) {
          const bermSign = gateK >= 0 ? 1 : -1;
          const maxSafeBermX = hw * 0.45 - gateHalfWidth - 0.1;
          const nudgedX = clamp(
            bermSign > 0 ? Math.min(x, maxSafeBermX) : Math.max(x, -maxSafeBermX),
            -maxCenterX,
            maxCenterX,
          );
          if (
            this.slalomGateHitsBerm(segment, s, nudgedX, gateHalfWidth, gateK, hw) ||
            (divHw > 0.1 && Math.abs(nudgedX) < divHw + gateHalfWidth + 0.8)
          ) {
            continue;
          }
          x = nudgedX;
        }

        this.samplePlacementSurface(segment, s, x, mountainField, false, segSpines);
        const gx = this.scratchPlacement.posX;
        const gy = this.scratchPlacement.posY;
        const gz = this.scratchPlacement.posZ;
        if (this.segmentOccupationGrid.hasOverlap(gx, gz, gateHalfWidth + 1.5)) {
          continue;
        }

        const colorCode = slalomGateCount & 1;
        const gatePointMult = this.resolveSlalomGateMultiplier(isHarderBranch, gateTierRng);
        const idx = this.addSlalomGateWithPoleHeights(
          segment,
          pools,
          s,
          x,
          gx,
          gy,
          gz,
          this.scratchFrame.yawRad,
          gateHalfWidth,
          colorCode,
          0,
          mountainField,
          segSpines,
          gatePointMult,
        );
        if (idx >= 0) {
          const rx = this.scratchFrame.rightX;
          const rz = this.scratchFrame.rightZ;
          this.segmentOccupationGrid.insert(idx, gx - rx * gateHalfWidth, gz - rz * gateHalfWidth, 1.6);
          this.segmentOccupationGrid.insert(idx, gx + rx * gateHalfWidth, gz + rz * gateHalfWidth, 1.6);
          if (this.slalomClearanceCount < MAX_PLACED_SLALOM_PER_SEG) {
            const c = this.slalomClearanceCount++;
            this.slalomClearX[c] = gx;
            this.slalomClearZ[c] = gz;
            this.slalomClearR[c] = gateHalfWidth + 2.5;
          }
          this.recordPlacedSlalomS(s);
          slalomGateCount++;
        }
      }
    }

    // 3. Static Hazards Track (enforcing safeX +/- 2.5m, post-brow, and 50m fork runway clearance)
    const isProg = segment.spine.progressiveDifficulty;
    const diffProg = isProg
      ? clamp(segment.startDistanceM / this.difficultyTuning.obstacleRampDistanceM, 0, 1)
      : 1.0;
    const baseObstacleSpacingScale =
      overrides !== null
        ? overrides.obstacleSpacingScale
        : computeProgressiveObstacleSpacingScale(
            segment.startDistanceM,
            isProg,
            this.difficultyTuning,
          );
    const obstacleSpacingScale = composedBudget
      ? baseObstacleSpacingScale * composedBudget.obstacleSpacingMult
      : baseObstacleSpacingScale;

    const obstacleRules = segment.stage.layout.obstacles;
    if (obstacleRules.length > 0 && maxHazardS > minContentS + 20) {
      let cursorS = minContentS + (isProg && segment.startDistanceM === 0 ? 28 : 8);
      while (cursorS < maxHazardS - 6) {
        const rule = this.pickWeightedSpawnRule(obstacleRules, segRng);
        if (!rule) break;
        const hazardDef = getHazardDef(rule.targetId);
        if (!hazardDef) {
          cursorS += 24;
          continue;
        }
        const count = segRng.nextInt(rule.countRange[0], rule.countRange[1] + 1);
        const localMult =
          getZoneBlueprintObstacleSpacingMult(zoneBlueprint, cursorS) *
          getDirectorObstacleSpacingMult(tensionEnvelope, cursorS);
        const baseSpacing =
          segRng.nextRange(rule.spacingM[0], rule.spacingM[1]) * obstacleSpacingScale * localMult;
        const placed = this.placeHazardPattern(
          segment,
          rule,
          hazardDef,
          cursorS,
          maxHazardS,
          count,
          baseSpacing,
          segRng,
          pools,
          mountainField,
          segSpines,
          tensionEnvelope,
        );
        hazardCount += placed;
        cursorS += Math.max(24, baseSpacing * Math.max(1, count * 0.65));
      }
    }

    // 3B. Slope-biased Open-Trail Tailwind Speed Patches (placed AFTER Pass 3 hazards using
    // dedicated salted RNG `segRng.fork('speed_patches')` so existing RNG streams stay untouched,
    // while checking `segmentOccupationGrid` along every row to guarantee zero obstacle overlap
    // and staying strictly clear of the fork runway `s > maxHazardS - 18`).
    speedPatchCount += this.placeOpenTrailSpeedPatches(
      segment,
      segRng,
      pools,
      mountainField,
      segSpines,
      minContentS,
      maxHazardS - 18,
      false,
    );

    // 4. Presents Track (onPath / slalom sequences & golden lines)
    const presentRules = segment.stage.layout.presents;
    if (presentRules.length > 0) {
      let cursorS = 24;
      const maxPresentS = segment.length - 18;
      const densityMult = composedBudget ? composedBudget.presentDensityMult : 1.0;
      const tierShift = composedBudget ? composedBudget.presentTierShift : 0;
      const selectiveTierShift = isHarderBranch ? fr.hardBranchSelectiveTierShift : 0;
      while (cursorS < maxPresentS) {
        const rule = this.pickRoleWeightedPresentRule(
          presentRules,
          segment.forkDifficultyRole,
          segRng,
        );
        if (!rule) break;
        const resolvedPresentId =
          tierShift > 0 ? promotePresentDefId(rule.targetId, tierShift) : rule.targetId;
        const presentDef = getPresentDef(resolvedPresentId);
        if (!presentDef) {
          cursorS += 48;
          continue;
        }
        const rawCount = segRng.nextInt(rule.countRange[0], rule.countRange[1] + 1);
        const cappedCount = Math.min(rawCount, 2);
        const count =
          densityMult !== 1.0
            ? clamp(Math.round(cappedCount * Math.sqrt(densityMult)), 1, 2)
            : cappedCount;
        const baseStepS = segRng.nextRange(rule.spacingM[0], rule.spacingM[1]) * 1.25;
        const stepS =
          densityMult > 1.0
            ? Math.max(9.0, baseStepS / Math.sqrt(densityMult))
            : baseStepS;
        const laneDir = segRng.nextBool(0.5) ? 1 : -1;

        for (let i = 0; i < count; i++) {
          const s = cursorS + i * stepS;
          if (s >= maxPresentS) break;
          if (this.isInsideRampWindow(s)) continue;
          if (this.overlapsSetpieceWindow(s - 34, s + 34)) continue;
          const inPinch = this.isInsideNarrowPinch(segment, s, 0);
          if (i > 0 && inPinch) continue;
          segment.sampleSpineFrame(s, this.scratchFrame);
          const hw = this.scratchFrame.halfWidth;
          let x = this.sampleBandX(
            segment,
            s,
            hw,
            this.scratchFrame.dividerHalfWidth,
            rule.band,
            laneDir,
            segRng,
          );
          if (inPinch) {
            const pinchMaxX = Math.max(0.4, hw - 1.6);
            x = clamp(x, -pinchMaxX, pinchMaxX);
          }
          if (segment.spine.hasActiveBermAt(s, x, this.scratchFrame.curvature, hw)) {
            if (segment.stage.terrain.tightTurns === undefined) {
              continue;
            }
            const flippedX = -x;
            const flippedIsChasm =
              (flippedX < 0 && segment.stage.landscape.left.archetype === 'chasm') ||
              (flippedX > 0 && segment.stage.landscape.right.archetype === 'chasm');
            const safeInboardMag = Math.max(this.scratchFrame.dividerHalfWidth + 1.8, hw * 0.42);
            const inboardX = (x >= 0 ? 1 : -1) * safeInboardMag;
            if (
              !flippedIsChasm &&
              Math.abs(flippedX) > this.scratchFrame.dividerHalfWidth + 1.4 &&
              !segment.spine.hasActiveBermAt(s, flippedX, this.scratchFrame.curvature, hw)
            ) {
              x = flippedX;
            } else if (
              safeInboardMag < hw - 1.5 &&
              !segment.spine.hasActiveBermAt(s, inboardX, this.scratchFrame.curvature, hw)
            ) {
              x = inboardX;
            } else {
              continue;
            }
          }
          const candX = this.scratchFrame.posX + x * this.scratchFrame.rightX;
          const candZ = this.scratchFrame.posZ + x * this.scratchFrame.rightZ;
          if (this.segmentOccupationGrid.hasOverlap(candX, candZ, 2.6)) {
            continue;
          }
          this.samplePlacementSurface(segment, s, x, mountainField, true, segSpines);
          let slotPresentId = resolvedPresentId;
          if (
            selectiveTierShift > 0 &&
            (rule.band === 'slalom' ||
              rule.band === 'nearEdge' ||
              rule.band === 'offPiste') &&
            i === count - 1
          ) {
            slotPresentId = promotePresentWithCap(
              slotPresentId,
              selectiveTierShift,
              'gift_rare',
            );
          }
          const idx = pools.presents.add(
            slotPresentId,
            segment.id,
            this.scratchPlacement.posX,
            this.scratchPlacement.posY,
            this.scratchPlacement.posZ,
            segRng.nextRange(0, Math.PI * 2),
            this.scratchPlacement.normalX,
            this.scratchPlacement.normalY,
            this.scratchPlacement.normalZ,
          );
          if (idx >= 0) {
            presentCount++;
          }
        }
        const rawGap =
          segment.stage.pacingRole === 'breather'
            ? segRng.nextRange(98, 144)
            : segRng.nextRange(68, 102);
        cursorS +=
          count * stepS + (densityMult !== 1.0 ? clamp(rawGap / densityMult, 60, 165) : rawGap);
      }
    }

    // 4B. Floating Aerial Present Arcs along ballistic kicker trajectories
    const aerialTierShift = composedBudget ? composedBudget.presentTierShift : 0;
    const selectiveApexShift = isHarderBranch ? fr.hardBranchSelectiveTierShift : 0;
    const capAerialDeluxe = isHarderBranch && (composedBudget?.presentTierShift ?? 0) === 0;
    const aerialRng = segRng.fork('aerial_presents');
    for (let i = 0; i < this.placedRampCount; i++) {
      presentCount += this.placeRampAerialPresents(
        segment,
        this.placedRamps[i]!,
        aerialRng,
        pools,
        mountainField,
        aerialTierShift,
        undefined,
        capAerialDeluxe,
        selectiveApexShift,
        isEasierBranch,
      );
    }

    // 5. World-Space Creature Spawns (Bear Patrol — delayed past opening summit meadow)
    const creatureRules = segment.stage.layout.creatures;
    if (
      (overrides === null || overrides.creaturesEnabled) &&
      creatureRules.length > 0 &&
      maxHazardS > minContentS + 45
    ) {
      const rule = this.pickWeightedCreatureRule(creatureRules, segRng);
      const creatureDef = rule ? getCreatureDef(rule.creatureId) : undefined;
      if (rule && creatureDef) {
        const maxSegCreatures =
          segment.length > 420 && (!isProg || diffProg > 0.45)
            ? Math.min(3, rule.maxPerSegment + 1)
            : rule.maxPerSegment;
        let placedForSeg = 0;
        let cursorS = minContentS + 45;
        while (cursorS < maxHazardS - 18 && placedForSeg < maxSegCreatures) {
          const s = clamp(cursorS, minContentS + 30, maxHazardS - 14);
          const absDist = segment.startDistanceM + s;
          if (
            (!isProg || overrides !== null || absDist >= 650) &&
            !this.isInsideRampWindow(s) &&
            !this.isInsideNarrowPinch(segment, s, 10) &&
            !this.isInsideSetpieceWindow(s) &&
            !isLethalHazardForbiddenByDirector(tensionEnvelope, s)
          ) {
            segment.sampleSpineFrame(s, this.scratchFrame);
            const hw = this.scratchFrame.halfWidth;
            const side = segRng.nextBool(0.5) ? 1 : -1;
            const x = clamp(
              side * hw * 0.55,
              -(hw - 2.5),
              hw - 2.5,
            );
            const candX = this.scratchFrame.posX + x * this.scratchFrame.rightX;
            const candZ = this.scratchFrame.posZ + x * this.scratchFrame.rightZ;
            if (
              !this.segmentOccupationGrid.hasOverlap(candX, candZ, 6.0) &&
              !this.isInsideSlalomClearance(candX, candZ, 2.5)
            ) {
              this.samplePlacementSurface(segment, s, x, mountainField, true, segSpines);
              const heading = this.scratchFrame.yawRad + (side > 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
              const idx = pools.creatures.add(
                creatureDef.id,
                segment.id,
                this.scratchPlacement.posX,
                this.scratchPlacement.posY,
                this.scratchPlacement.posZ,
                this.scratchPlacement.normalX,
                this.scratchPlacement.normalY,
                this.scratchPlacement.normalZ,
                heading,
                creatureDef.collider.radius,
                creatureDef.collider.height,
                s,
                side > 0 ? -1 : 1,
              );
              if (idx >= 0) {
                creatureCount++;
                placedForSeg++;
              }
            }
          }
          cursorS += segRng.nextRange(rule.spacingM[0], rule.spacingM[1]);
        }
      }
    }

    const maxDoublePresentPoints = this.computeBakedDoublePresentPoints(
      pools,
      startPresentIdx,
      segment,
    );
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

  private resolveSlalomGateMultiplier(isHarderBranch: boolean, rng: SeededRng): number {
    if (!isHarderBranch) return this.goldenGlowPointMultiplier;
    const fr = this.forkRewardTuning;
    if (
      fr.hardBranchTripleGateChance > 0 &&
      fr.hardBranchTripleGateMultiplier > this.goldenGlowPointMultiplier &&
      rng.nextBool(fr.hardBranchTripleGateChance)
    ) {
      return fr.hardBranchTripleGateMultiplier;
    }
    return this.goldenGlowPointMultiplier;
  }

  private pickRoleWeightedPresentRule(
    rules: readonly StageSpawnRule[],
    role: ForkDifficultyRole,
    rng: SeededRng,
  ): StageSpawnRule | undefined {
    if (role === 'neutral') {
      return this.pickWeightedSpawnRule(rules, rng);
    }
    const scales =
      role === 'harder'
        ? this.forkRewardTuning.hardBranchPresentWeightScale
        : this.forkRewardTuning.easyBranchPresentWeightScale;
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

  private computeBakedDoublePresentPoints(
    pools: EntityPools,
    startPresentIdx: number,
    segment: TrailSegment,
  ): number {
    let segMaxSlalomMult = this.goldenGlowPointMultiplier;
    const gates = pools.slalomGates;
    for (let i = 0; i < gates.count; i++) {
      if (gates.segmentIds[i] !== segment.id || gates.markerStyle[i] !== 0) continue;
      const gMult = gates.pointMultiplier[i]!;
      if (Number.isFinite(gMult) && gMult > segMaxSlalomMult) {
        segMaxSlalomMult = gMult;
      }
    }
    let sum = 0;
    const endIdx = pools.presents.count;
    for (let i = startPresentIdx; i < endIdx; i++) {
      const defId = pools.presents.defIds[i];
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
  private samplePlacementSurface(
    segment: TrailSegment,
    s: number,
    x: number,
    mountainField: MountainFieldView | undefined,
    needNormal = true,
    candidateSpines?: readonly SpineView[],
  ): void {
    const f = this.scratchFrame;
    const wx = f.posX + x * f.rightX;
    const wz = f.posZ + x * f.rightZ;
    this.scratchPlacement.posX = wx;
    this.scratchPlacement.posZ = wz;

    if (mountainField !== undefined) {
      if (needNormal) {
        const m = mountainField.evaluate(wx, wz, this.scratchMountain, candidateSpines);
        this.scratchPlacement.posY = m.heightY;
        this.scratchPlacement.normalX = m.normalX;
        this.scratchPlacement.normalY = m.normalY;
        this.scratchPlacement.normalZ = m.normalZ;
      } else {
        this.scratchPlacement.posY = mountainField.evaluateHeight(wx, wz, candidateSpines);
        this.scratchPlacement.normalX = 0;
        this.scratchPlacement.normalY = 1;
        this.scratchPlacement.normalZ = 0;
      }
      return;
    }

    // Fallback when invoked without MountainField in standalone unit tests (still omits 3.6m wall)
    segment.evaluatePisteHeight(s, x, this.scratchPiste);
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

  private sampleGroundHeightAtXZ(
    segment: TrailSegment,
    s: number,
    lateralX: number,
    wx: number,
    wz: number,
    mountainField: MountainFieldView | undefined,
    candidateSpines?: readonly SpineView[],
  ): number {
    if (mountainField !== undefined) {
      return mountainField.evaluateHeight(wx, wz, candidateSpines);
    }
    segment.evaluatePisteHeight(s, lateralX, this.scratchPiste);
    return this.scratchPiste.heightY;
  }

  private addSlalomGateWithPoleHeights(
    segment: TrailSegment,
    pools: EntityPools,
    s: number,
    centerLateralX: number,
    gx: number,
    gy: number,
    gz: number,
    yawRad: number,
    gateHalfWidth: number,
    colorCode: number,
    markerStyle: 0 | 1,
    mountainField: MountainFieldView | undefined,
    candidateSpines?: readonly SpineView[],
    pointMultiplier = this.goldenGlowPointMultiplier,
  ): number {
    const poleRightX = Math.cos(yawRad);
    const poleRightZ = -Math.sin(yawRad);
    const leftWx = gx - poleRightX * gateHalfWidth;
    const leftWz = gz - poleRightZ * gateHalfWidth;
    const rightWx = gx + poleRightX * gateHalfWidth;
    const rightWz = gz + poleRightZ * gateHalfWidth;
    const leftPosY = this.sampleGroundHeightAtXZ(
      segment,
      s,
      centerLateralX - gateHalfWidth,
      leftWx,
      leftWz,
      mountainField,
      candidateSpines,
    );
    const rightPosY = this.sampleGroundHeightAtXZ(
      segment,
      s,
      centerLateralX + gateHalfWidth,
      rightWx,
      rightWz,
      mountainField,
      candidateSpines,
    );
    return pools.slalomGates.add(
      segment.id,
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
  }

  private bakeSideSpur(
    spur: TrailSegment,
    pools: EntityPools,
    mountainField: MountainFieldView | undefined,
    segSpines: readonly SpineView[] | undefined,
  ): LayoutBakeResult {
    const startPresentIdx = pools.presents.count;
    const spurRng = new SeededRng(spur.seed).fork('spur_layout');
    this.segmentOccupationGrid.clear();
    this.rampWindows.length = 0;
    this.placedRampCount = 0;
    this.slalomClearanceCount = 0;
    this.placedSlalomCount = 0;

    let hazardCount = 0;
    let presentCount = 0;
    let creatureCount = 0;
    let slalomGateCount = 0;
    let speedPatchCount = 0;

    const sideSign: -1 | 1 = spur.spine.sideSpurSideSign < 0 ? -1 : 1;
    let parentSpine: SpineView | null = null;
    if (segSpines !== undefined && spur.parentSegmentId !== null) {
      for (let i = 0; i < segSpines.length; i++) {
        if (segSpines[i]!.id === spur.parentSegmentId) {
          parentSpine = segSpines[i]!;
          break;
        }
      }
    }
    const peel = findSpurPeelOffRange(spur.spine, this.spurPeelScratch);

    // 1. Distinct pine-tree island separating main trail and spur where gap >= 4.2 m
    const pineDef = getHazardDef('pine_tree');
    if (pineDef) {
      const baseScale =
        pineDef.visual.kind === 'procedural' && pineDef.visual.scale !== undefined
          ? pineDef.visual.scale
          : 1.0;
      const vNoseEndS = Math.min(spur.length * 0.34, 96);
      let s = 18;
      let rowIdx = 0;
      while (s <= spur.length - 18) {
        const isVNose = s <= vNoseEndS;
        const stepS = isVNose ? 5.8 : 7.8;
        if (spur.spine.sampleOverlapInfo(s, this.overlapInfoScratch)) {
          const absD = Math.abs(this.overlapInfoScratch.parentD);
          const parentHw = this.overlapInfoScratch.parentHw;
          const spurHw = this.overlapInfoScratch.spurHw;
          const gap = absD - parentHw - spurHw;
          if (gap >= 4.2) {
            spur.sampleSpineFrame(s, this.scratchFrame);
            const islandMidX = -sideSign * (spurHw + 0.5 * gap);
            const maxHalfSpread = Math.max(0, 0.5 * gap - 2.15);
            const treeSlots = gap >= 18.0 ? 3 : gap >= 9.5 ? 2 : 1;
            const staggerDir = (rowIdx & 1) === 0 ? 1 : -1;
            for (let k = 0; k < treeSlots; k++) {
              let offset: number;
              if (treeSlots === 3) {
                const slotT = k - 1; // -1, 0, +1 across widened 18-26 m island spine
                offset =
                  slotT * Math.min(maxHalfSpread, Math.max(3.6, maxHalfSpread * 0.78)) +
                  spurRng.nextRange(-1.1, 1.1);
              } else if (treeSlots === 2) {
                offset =
                  (k === 0 ? -1 : 1) * Math.min(maxHalfSpread, Math.max(2.4, maxHalfSpread * 0.65)) +
                  staggerDir * spurRng.nextRange(-0.8, 0.8);
              } else {
                offset = spurRng.nextRange(-maxHalfSpread, maxHalfSpread);
              }
              const treeX = islandMidX + clamp(offset, -maxHalfSpread, maxHalfSpread);
              if (Math.abs(treeX) < spurHw + 2.0) continue;
              const wx = this.scratchFrame.posX + treeX * this.scratchFrame.rightX;
              const wz = this.scratchFrame.posZ + treeX * this.scratchFrame.rightZ;
              if (this.segmentOccupationGrid.hasOverlap(wx, wz, isVNose ? 2.8 : 3.0)) continue;
              spur.projectXZ(wx, wz, this.arcProjScratch);
              if (Math.abs(this.arcProjScratch.signedX) <= this.arcProjScratch.halfWidth + 1.8) {
                continue;
              }
              if (parentSpine !== null) {
                parentSpine.projectXZ(wx, wz, this.arcProjScratch);
                if (Math.abs(this.arcProjScratch.signedX) <= this.arcProjScratch.halfWidth + 1.8) {
                  continue;
                }
              }
              if (mountainField !== undefined) {
                const m = mountainField.evaluate(wx, wz, this.scratchMountain, segSpines);
                if (
                  m.inChasmZone ||
                  m.normalY < 0.7 ||
                  Math.abs(m.nearestSignedX) <= m.nearestHalfWidth + 1.5
                ) {
                  continue;
                }
                this.scratchPlacement.posX = wx;
                this.scratchPlacement.posY = m.heightY;
                this.scratchPlacement.posZ = wz;
                this.scratchPlacement.normalX = m.normalX;
                this.scratchPlacement.normalY = m.normalY;
                this.scratchPlacement.normalZ = m.normalZ;
              } else {
                this.samplePlacementSurface(spur, s, treeX, mountainField, true, segSpines);
              }
              const hIdx = pools.hazards.add(
                pineDef.id,
                spur.id,
                this.scratchPlacement.posX,
                this.scratchPlacement.posY,
                this.scratchPlacement.posZ,
                this.scratchPlacement.normalX,
                this.scratchPlacement.normalY,
                this.scratchPlacement.normalZ,
                spurRng.nextRange(0, Math.PI * 2),
                baseScale * spurRng.nextRange(0.92, 1.15),
                pineDef.collider.radius,
                pineDef.collider.height,
                pineDef.lethal,
              );
              if (hIdx >= 0) {
                this.segmentOccupationGrid.insert(hIdx, wx, wz, isVNose ? 2.6 : 2.9);
                hazardCount++;
              }
            }
            rowIdx++;
          }
        }
        s += stepS;
      }
    }

    // 2. Third-aligned 2x slalom gates along weave stations inside the main-trail-separated span
    //    (parallel inward bank tilt on left/right thirds; standard flag width capped inside third).
    const theme = spur.spurTheme ?? 'powderGully';
    const isHalfpipe = theme === 'treeHalfpipe';
    const weavePath = computeSideSpurWeavePath(spur.spine, this.spurWeaveScratch);
    const sep = findSpurSeparatedRange(spur.spine, 1.5, this.spurSepScratch);
    const gateMinS = sep.valid
      ? Math.max(sep.startS, peel.entryPeelS + 16)
      : Math.max(spur.spine.spurReliefStartS + 10, peel.entryPeelS + 16);
    const gateMaxS = sep.valid
      ? Math.min(sep.endS, peel.exitRejoinS - 12)
      : Math.min(spur.spine.spurReliefEndS - 10, peel.exitRejoinS - 12);

    const sampleSpurEffHalfW = (gs: number): number => {
      spur.sampleSpineFrame(gs, this.scratchFrame);
      return isHalfpipe
        ? computeHalfpipeFraming(this.scratchFrame.halfWidth, this.halfpipeFramingScratch)
            .pipeOuterX
        : this.scratchFrame.halfWidth;
    };

    const quarterM = weavePath.halfPeriodM * 0.5;
    const spurIsHarder = spur.forkDifficultyRole === 'harder';
    const spurIsEasier = spur.forkDifficultyRole === 'easier';
    const spurGateTierRng = spurRng.fork('slalom_tier');
    const spurSlalomSlotRng = spurRng.fork('slalom_slots');
    const maxSpurGates = spurIsEasier ? 1 : 2;
    if (gateMaxS > gateMinS + 2 && (!spurIsEasier || spurSlalomSlotRng.nextBool(0.5))) {
      const kMin = Math.ceil((gateMinS - weavePath.phaseOriginS) / quarterM);
      const kMax = Math.floor((gateMaxS - weavePath.phaseOriginS) / quarterM);
      let curK = kMin;
      while (curK <= kMax && slalomGateCount < maxSpurGates) {
        const targetLane = (spurRng.nextInt(0, 3) - 1) as -1 | 0 | 1;
        let match0 = -1;
        let match1 = -1;
        const limitK = Math.min(kMax, curK + 3);
        for (let k = curK; k <= limitK; k++) {
          if (getSideSpurWeaveStationLane(weavePath, k) === targetLane) {
            if (match0 < 0) match0 = k;
            else if (match1 < 0) match1 = k;
          }
        }
        const pickedK =
          match1 >= 0 && spurRng.nextBool(0.5) ? match1 : match0 >= 0 ? match0 : curK;
        const gs = weavePath.phaseOriginS + pickedK * quarterM;
        const idx = this.placeThirdAlignedGate(
          spur,
          pools,
          gs,
          getSideSpurWeaveStationLane(weavePath, pickedK),
          sampleSpurEffHalfW(gs),
          slalomGateCount & 1,
          mountainField,
          segSpines,
          parentSpine,
          this.resolveSlalomGateMultiplier(spurIsHarder, spurGateTierRng),
        );
        if (idx >= 0) {
          slalomGateCount++;
          curK = pickedK + 5;
        } else {
          curK = pickedK + 1;
        }
      }
      if (slalomGateCount === 0) {
        const lane = (spurRng.nextInt(0, 3) - 1) as -1 | 0 | 1;
        const baseS = 0.5 * (gateMinS + gateMaxS);
        for (let attempt = 0; attempt < 3; attempt++) {
          const offset = attempt === 0 ? 0 : attempt === 1 ? -14 : 14;
          const gs = clamp(baseS + offset, gateMinS, gateMaxS);
          const idx = this.placeThirdAlignedGate(
            spur,
            pools,
            gs,
            lane,
            sampleSpurEffHalfW(gs),
            slalomGateCount & 1,
            mountainField,
            segSpines,
            parentSpine,
            this.resolveSlalomGateMultiplier(spurIsHarder, spurGateTierRng),
          );
          if (idx >= 0) {
            slalomGateCount++;
            break;
          }
        }
      }
    }

    // 3. Theme-specific floor-clamped bear & tailwind speed patches (placed BEFORE presents)
    if (isHalfpipe) {
      const rampM = spur.spine.getHalfpipeEnvelopeRampM();
      const fullStartS = spur.spine.featureStartS + rampM;
      const fullEndS = spur.spine.featureEndS - rampM;
      if (fullEndS > fullStartS + 12) {
        const counts = this.halfpipeCountsScratch;
        counts.hazardCount = 0;
        counts.presentCount = 0;
        counts.creatureCount = 0;
        counts.slalomGateCount = 0;
        counts.speedPatchCount = 0;
        const kMid = Math.round((0.5 * (fullStartS + fullEndS) - weavePath.phaseOriginS) / quarterM);
        const midCrestK = getSideSpurWeaveStationLane(weavePath, kMid) !== 0 ? kMid : kMid + 1;
        const midCrestS = clamp(
          weavePath.phaseOriginS + midCrestK * quarterM,
          fullStartS + 4,
          fullEndS - 4,
        );
        const midCrestWallSign: -1 | 1 =
          getSideSpurWeaveStationLane(weavePath, midCrestK) < 0 ? -1 : 1;
        this.placeHalfpipeFloorObstacle(
          spur,
          spurRng,
          pools,
          mountainField,
          segSpines,
          spur.spine.difficultyOverrides,
          midCrestS,
          midCrestWallSign,
          -weavePath.halfPeriodM,
          weavePath.halfPeriodM,
          3,
          fullStartS,
          fullEndS,
          counts,
        );
        creatureCount += counts.creatureCount;
        speedPatchCount += this.placeHalfpipeFloorSpeedPatches(
          spur,
          spurRng,
          pools,
          mountainField,
          segSpines,
          spur.spine.featureStartS,
          spur.spine.featureEndS,
          fullStartS,
          fullEndS,
          weavePath.phaseOriginS,
          weavePath.halfPeriodM,
          weavePath.startSign,
        );
      }
    } else {
      // Slope-biased tailwind speed patches along gentle powderGully floors
      speedPatchCount += this.placeOpenTrailSpeedPatches(
        spur,
        spurRng,
        pools,
        mountainField,
        segSpines,
        Math.max(spur.spine.spurReliefStartS + 14, peel.entryPeelS + 20),
        Math.min(spur.spine.spurReliefEndS - 12, spur.length - 18),
        true,
      );
    }

    // 4. Continuous weaving presents across the full spur (thinned density & rare Royal Gift pyramid,
    //    at most 1 gift_deluxe per spur, zero blanket spur tier promotion)
    let spurHasDeluxe = false;
    let cursorS = weavePath.startS + spurRng.nextRange(0, 3);
    while (cursorS <= weavePath.endS) {
      spur.sampleSpineFrame(cursorS, this.scratchFrame);
      const hw = this.scratchFrame.halfWidth;
      const effHalfW = isHalfpipe
        ? computeHalfpipeFraming(hw, this.halfpipeFramingScratch).pipeOuterX
        : hw;
      const xLat = evaluateSideSpurWeaveX(weavePath, cursorS, hw, isHalfpipe);
      this.samplePlacementSurface(spur, cursorS, xLat, mountainField, true, segSpines);
      const wx = this.scratchPlacement.posX;
      const wz = this.scratchPlacement.posZ;
      if (parentSpine !== null) {
        parentSpine.projectXZ(wx, wz, this.arcProjScratch);
        if (Math.abs(this.arcProjScratch.signedX) <= this.arcProjScratch.halfWidth + 1.2) {
          cursorS += spurRng.nextRange(4, 7);
          continue;
        }
      } else if (spur.spine.sampleOverlapInfo(cursorS, this.overlapInfoScratch)) {
        if (
          Math.abs(this.overlapInfoScratch.parentD + xLat) <=
          this.overlapInfoScratch.parentHw + 1.2
        ) {
          cursorS += spurRng.nextRange(4, 7);
          continue;
        }
      }
      if (!this.segmentOccupationGrid.hasOverlap(wx, wz, 0.45)) {
        const giftDefId = this.pickWeavePresentId(
          spurRng,
          Math.abs(xLat) / Math.max(1, effHalfW),
          !spurHasDeluxe,
          spur.forkDifficultyRole,
        );
        if (giftDefId === 'gift_deluxe') spurHasDeluxe = true;
        const pIdx = pools.presents.add(
          giftDefId,
          spur.id,
          wx,
          this.scratchPlacement.posY,
          wz,
          spurRng.nextRange(0, Math.PI * 2),
          this.scratchPlacement.normalX,
          this.scratchPlacement.normalY,
          this.scratchPlacement.normalZ,
        );
        if (pIdx >= 0) presentCount++;
      }
      cursorS += spurRng.nextRange(13.0, 17.5);
    }

    const maxDoublePresentPoints = this.computeBakedDoublePresentPoints(
      pools,
      startPresentIdx,
      spur,
    );
    spur.maxDoublePresentPoints = maxDoublePresentPoints;
    if (spur.forkBenchmarkMaxPoints <= 0) {
      spur.forkBenchmarkMaxPoints = maxDoublePresentPoints;
    }
    return {
      deliveryZoneCount: 0,
      hazardCount,
      presentCount,
      maxDoublePresentPoints,
      creatureCount,
      rampCount: 0,
      slalomGateCount,
      speedPatchCount,
    };
  }

  private placeThirdAlignedGate(
    segment: TrailSegment,
    pools: EntityPools,
    gateS: number,
    lane: -1 | 0 | 1,
    effectiveHalfW: number,
    colorCode: number,
    mountainField: MountainFieldView | undefined,
    segSpines: readonly SpineView[] | undefined,
    parentSpine: SpineView | null,
    gatePointMult = this.goldenGlowPointMultiplier,
  ): number {
    if (this.hasNearbySlalomGateS(gateS)) return -1;
    segment.sampleSpineFrame(gateS, this.scratchFrame);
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
      this.segmentOccupationGrid.hasOverlap(leftWx, leftWz, 1.6) ||
      this.segmentOccupationGrid.hasOverlap(rightWx, rightWz, 1.6)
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
    const gy = this.sampleGroundHeightAtXZ(
      segment,
      gateS,
      gateX,
      gx,
      gz,
      mountainField,
      segSpines,
    );
    const leftPosY = this.sampleGroundHeightAtXZ(
      segment,
      gateS,
      gateX - gateHalfW,
      leftWx,
      leftWz,
      mountainField,
      segSpines,
    );
    const rightPosY = this.sampleGroundHeightAtXZ(
      segment,
      gateS,
      gateX + gateHalfW,
      rightWx,
      rightWz,
      mountainField,
      segSpines,
    );
    let tiltRad = 0;
    if (lane !== 0) {
      const rawTilt = Math.atan2(rightPosY - leftPosY, 2 * gateHalfW);
      const maxTilt = degToRad(48);
      tiltRad = lane > 0 ? clamp(rawTilt, 0, maxTilt) : clamp(rawTilt, -maxTilt, 0);
    }
    const idx = pools.slalomGates.add(
      segment.id,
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
      this.segmentOccupationGrid.insert(idx, leftWx, leftWz, 1.6);
      this.segmentOccupationGrid.insert(idx, rightWx, rightWz, 1.6);
      if (this.slalomClearanceCount < MAX_PLACED_SLALOM_PER_SEG) {
        const c = this.slalomClearanceCount++;
        this.slalomClearX[c] = gx;
        this.slalomClearZ[c] = gz;
        this.slalomClearR[c] = gateHalfW + 2.0;
      }
      this.recordPlacedSlalomS(gateS);
    }
    return idx;
  }

  private populateHalfpipeFeatures(
    segment: TrailSegment,
    segRng: SeededRng,
    pools: EntityPools,
    mountainField: MountainFieldView | undefined,
    segSpines: readonly SpineView[] | undefined,
    overrides: LevelDifficultyModifiers | null,
    out: {
      hazardCount: number;
      presentCount: number;
      creatureCount: number;
      slalomGateCount: number;
      speedPatchCount: number;
    },
  ): void {
    const sStart = segment.spine.featureStartS;
    const sEnd = segment.spine.featureEndS;
    const rampM = segment.spine.getHalfpipeEnvelopeRampM();
    this.rampWindows.push({ startS: sStart - 6, endS: sEnd + 6 });

    const fullStartS = sStart + rampM;
    const fullEndS = sEnd - rampM;
    if (fullEndS <= fullStartS + 12) return;

    // 1. Deterministic weave path shared with `TrailSegment.safeX`
    const weavePath = computeHalfpipeWeavePath(segment.spine, this.halfpipeWeaveScratch);

    // 2. Single 2x Slalom Gate placed strictly within the left, center, or right third of the bowl
    //    (uniform 1/3 each across seeds)
    const fullSpan = fullEndS - fullStartS;
    const targetLane = (segRng.nextInt(0, 3) - 1) as -1 | 0 | 1;
    let gateS: number;
    if (fullSpan >= 60) {
      let match0 = -1;
      let match1 = -1;
      for (let k = 0; k < 4; k++) {
        if (getHalfpipeWeaveStationLane(weavePath, k) === targetLane) {
          if (match0 < 0) match0 = k;
          else match1 = k;
        }
      }
      const pickedStation =
        match1 >= 0 && segRng.nextBool(0.5) ? match1 : match0 >= 0 ? match0 : 0;
      gateS = weavePath.firstStationS + pickedStation * weavePath.quarterPeriodM;
    } else {
      gateS = 0.5 * (fullStartS + fullEndS);
    }
    gateS = clamp(gateS, fullStartS + 1, fullEndS - 1);
    segment.sampleSpineFrame(gateS, this.scratchFrame);
    const framing = computeHalfpipeFraming(
      this.scratchFrame.halfWidth,
      this.halfpipeFramingScratch,
    );
    const idx = this.placeThirdAlignedGate(
      segment,
      pools,
      gateS,
      targetLane,
      framing.pipeOuterX,
      out.slalomGateCount & 1,
      mountainField,
      segSpines,
      null,
    );
    if (idx >= 0) {
      out.slalomGateCount++;
    }

    // 3. Floor-clamped patrolling bear (or fallback small boulder when creatures are disabled)
    const midCrestIdx = weavePath.startsOnWall ? 2 : 1;
    const otherCrestIdx = weavePath.startsOnWall ? 0 : 3;
    const midCrestS = clamp(
      weavePath.firstStationS + midCrestIdx * weavePath.quarterPeriodM,
      fullStartS + 4,
      fullEndS - 4,
    );
    const otherCrestS = clamp(
      weavePath.firstStationS + otherCrestIdx * weavePath.quarterPeriodM,
      fullStartS + 4,
      fullEndS - 4,
    );
    const midCrestWallSign: -1 | 1 =
      getHalfpipeWeaveStationLane(weavePath, midCrestIdx) < 0 ? -1 : 1;
    this.placeHalfpipeFloorObstacle(
      segment,
      segRng,
      pools,
      mountainField,
      segSpines,
      overrides,
      midCrestS,
      midCrestWallSign,
      otherCrestS - midCrestS,
      0,
      2,
      fullStartS,
      fullEndS,
      out,
    );

    // 4. Presents placed along the continuous weaving path across the full halfpipe
    //    (thinned density & rare Royal Gift pyramid, max 1 gift_deluxe per halfpipe)
    let halfpipeHasDeluxe = false;
    let cursorS = weavePath.startS + segRng.nextRange(0, 3);
    while (cursorS <= weavePath.endS) {
      segment.sampleSpineFrame(cursorS, this.scratchFrame);
      const hw = this.scratchFrame.halfWidth;
      const pipeFraming = computeHalfpipeFraming(hw, this.halfpipeFramingScratch);
      const xGift = evaluateHalfpipeWeaveX(weavePath, cursorS, hw);
      this.samplePlacementSurface(segment, cursorS, xGift, mountainField, true, segSpines);
      const wx = this.scratchPlacement.posX;
      const wz = this.scratchPlacement.posZ;
      if (!this.segmentOccupationGrid.hasOverlap(wx, wz, 0.45)) {
        const giftDefId = this.pickWeavePresentId(
          segRng,
          Math.abs(xGift) / Math.max(1, pipeFraming.pipeOuterX),
          !halfpipeHasDeluxe,
          segment.forkDifficultyRole,
        );
        if (giftDefId === 'gift_deluxe') halfpipeHasDeluxe = true;
        const pIdx = pools.presents.add(
          giftDefId,
          segment.id,
          wx,
          this.scratchPlacement.posY,
          wz,
          segRng.nextRange(0, Math.PI * 2),
          this.scratchPlacement.normalX,
          this.scratchPlacement.normalY,
          this.scratchPlacement.normalZ,
        );
        if (pIdx >= 0) out.presentCount++;
      }
      cursorS += segRng.nextRange(13.0, 17.5);
    }

    // 5. Halfpipe Trough Floor Tailwind Ribbons (always placed 1-3 per pipe regardless of stage
    // steepness so carving wall-to-wall across the flat trough floor never bleeds momentum).
    out.speedPatchCount += this.placeHalfpipeFloorSpeedPatches(
      segment,
      segRng,
      pools,
      mountainField,
      segSpines,
      sStart,
      sEnd,
      fullStartS,
      fullEndS,
      weavePath.phaseOriginS,
      weavePath.halfPeriodM,
      weavePath.startSign,
    );
  }

  private pickWeavePresentId(
    rng: SeededRng,
    absLatFrac: number,
    allowDeluxe: boolean,
    role: ForkDifficultyRole = 'neutral',
  ): string {
    const roll = rng.next();
    const boost = this.forkRewardTuning.hardBranchSideSpurBoost;
    if (absLatFrac >= 0.62) {
      if (boost && role === 'harder') {
        if (allowDeluxe && roll < 0.12) return 'gift_deluxe';
        if (roll < 0.42) return 'gift_rare';
        if (roll < 0.84) return 'gift_classic';
        return 'gift_uncommon';
      }
      if (boost && role === 'easier') {
        if (allowDeluxe && roll < 0.04) return 'gift_deluxe';
        if (roll < 0.14) return 'gift_rare';
        if (roll < 0.48) return 'gift_classic';
        return 'gift_uncommon';
      }
      if (allowDeluxe && roll < 0.1) return 'gift_deluxe';
      if (roll < 0.28) return 'gift_rare';
      if (roll < 0.68) return 'gift_classic';
      return 'gift_uncommon';
    }
    if (boost && role === 'harder') {
      if (roll < 0.16) return 'gift_classic';
      if (roll < 0.62) return 'gift_uncommon';
      return 'gift_common';
    }
    if (boost && role === 'easier') {
      if (roll < 0.03) return 'gift_classic';
      if (roll < 0.28) return 'gift_uncommon';
      return 'gift_common';
    }
    if (roll < 0.08) return 'gift_classic';
    if (roll < 0.48) return 'gift_uncommon';
    return 'gift_common';
  }

  private placeHalfpipeFloorObstacle(
    segment: TrailSegment,
    segRng: SeededRng,
    pools: EntityPools,
    mountainField: MountainFieldView | undefined,
    segSpines: readonly SpineView[] | undefined,
    overrides: LevelDifficultyModifiers | null,
    primaryS: number,
    primaryWallSign: -1 | 1,
    fallbackOffset1: number,
    fallbackOffset2: number,
    fallbackCount: 1 | 2 | 3,
    fullStartS: number,
    fullEndS: number,
    out: {
      hazardCount: number;
      presentCount: number;
      creatureCount: number;
      slalomGateCount: number;
    },
  ): void {
    // 4. Minimal center obstacle at the chosen wall-crest station (pure carving flow):
    // Spawn at most 1 floor-clamped patrolling bear (`patrolHalfWidth = floorHalfW * 0.85`)
    // when creatures are allowed; zero boulders inside treeHalfpipe spurs (and at most 1 small
    // center boulder on standalone halfpipes ONLY when creatures are disabled).
    const bearDef = getCreatureDef('bear_patrol');
    const creaturesAllowed =
      (overrides === null || overrides.creaturesEnabled) && bearDef !== undefined;

    if (creaturesAllowed) {
      const minCandS = Math.min(primaryS, fullStartS + (segment.isSideSpur ? 10 : 16));
      const maxCandS = Math.max(primaryS, fullEndS - 10);
      for (let c = 0; c < fallbackCount; c++) {
        const offsetS = c === 0 ? 0 : c === 1 ? fallbackOffset1 : fallbackOffset2;
        const candS = clamp(primaryS + offsetS, minCandS, maxCandS);
        segment.sampleSpineFrame(candS, this.scratchFrame);
        const midFraming = computeHalfpipeFraming(
          this.scratchFrame.halfWidth,
          this.halfpipeFramingScratch,
        );
        const patrolHalfW = midFraming.floorHalfW * 0.85;
        const startSide = -primaryWallSign;
        const bearX = startSide * midFraming.floorHalfW * 0.5;
        this.samplePlacementSurface(segment, candS, bearX, mountainField, true, segSpines);
        const cx = this.scratchPlacement.posX;
        const cz = this.scratchPlacement.posZ;
        if (
          !this.segmentOccupationGrid.hasOverlap(cx, cz, 2.6) &&
          !this.isInsideSlalomClearance(cx, cz, 2.0)
        ) {
          const patrolDir: 1 | -1 = startSide > 0 ? -1 : 1;
          const heading =
            this.scratchFrame.yawRad + (startSide > 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
          const cIdx = pools.creatures.add(
            bearDef.id,
            segment.id,
            cx,
            this.scratchPlacement.posY,
            cz,
            this.scratchPlacement.normalX,
            this.scratchPlacement.normalY,
            this.scratchPlacement.normalZ,
            heading,
            bearDef.collider.radius,
            bearDef.collider.height,
            candS,
            patrolDir,
            patrolHalfW,
          );
          if (cIdx >= 0) {
            this.segmentOccupationGrid.insert(cIdx, cx, cz, 4.0);
            out.creatureCount++;
            break;
          }
        }
      }
    } else if (!segment.isSideSpur) {
      segment.sampleSpineFrame(primaryS, this.scratchFrame);
      const smallBoulderDef = getHazardDef('boulder_small');
      if (smallBoulderDef) {
        const absSafeX = Math.abs(segment.sampleSafeX(primaryS));
        if (absSafeX >= 2.5 + smallBoulderDef.collider.radius) {
          this.samplePlacementSurface(segment, primaryS, 0, mountainField, true, segSpines);
          const bx = this.scratchPlacement.posX;
          const bz = this.scratchPlacement.posZ;
          if (
            !this.segmentOccupationGrid.hasOverlap(bx, bz, smallBoulderDef.collider.radius + 2.4) &&
            !this.isInsideSlalomClearance(bx, bz, smallBoulderDef.collider.radius + 1.5)
          ) {
            const scale =
              smallBoulderDef.visual.kind === 'procedural' &&
              smallBoulderDef.visual.scale !== undefined
                ? smallBoulderDef.visual.scale
                : 1.0;
            const hIdx = pools.hazards.add(
              smallBoulderDef.id,
              segment.id,
              bx,
              this.scratchPlacement.posY,
              bz,
              this.scratchPlacement.normalX,
              this.scratchPlacement.normalY,
              this.scratchPlacement.normalZ,
              this.scratchFrame.yawRad + segRng.nextRange(-0.8, 0.8),
              scale * segRng.nextRange(0.94, 1.06),
              smallBoulderDef.collider.radius,
              smallBoulderDef.collider.height,
              smallBoulderDef.lethal,
            );
            if (hIdx >= 0) {
              this.segmentOccupationGrid.insert(
                hIdx,
                bx,
                bz,
                smallBoulderDef.collider.radius + 1.8,
              );
              out.hazardCount++;
            }
          }
        }
      }
    }
  }

  private hasStaticObstacleOverlapOnSegment(
    segmentId: number,
    wx: number,
    wz: number,
    clearanceM: number,
    pools: EntityPools,
  ): boolean {
    const hazards = pools.hazards;
    for (let i = 0; i < hazards.count; i++) {
      if (hazards.segmentIds[i] !== segmentId) continue;
      const dx = wx - hazards.posX[i]!;
      const dz = wz - hazards.posZ[i]!;
      const r = clearanceM + hazards.radius[i]!;
      if (dx * dx + dz * dz <= r * r) return true;
    }
    const ramps = pools.ramps;
    for (let i = 0; i < ramps.count; i++) {
      if (ramps.segmentIds[i] !== segmentId) continue;
      const dx = wx - ramps.posX[i]!;
      const dz = wz - ramps.posZ[i]!;
      const r = clearanceM + Math.max(ramps.width[i]!, ramps.length[i]!) * 0.5 + 1.0;
      if (dx * dx + dz * dz <= r * r) return true;
    }
    const structures = pools.structures;
    for (let i = 0; i < structures.count; i++) {
      if (structures.segmentIds[i] !== segmentId) continue;
      const dx = wx - structures.posX[i]!;
      const dz = wz - structures.posZ[i]!;
      const r = clearanceM + structures.boundingRadius[i]!;
      if (dx * dx + dz * dz <= r * r) return true;
    }
    return false;
  }

  private bakeSpeedPatchRibbon(
    segment: TrailSegment,
    pools: EntityPools,
    mountainField: MountainFieldView | undefined,
    segSpines: readonly SpineView[] | undefined,
    halfWidth: number,
    strength: number,
    kind: 0 | 1,
  ): boolean {
    const S = SPEED_PATCH_SAMPLE_COUNT;
    const cutout = segment.crevasseCutout;

    for (let r = 0; r < S; r++) {
      const rPrev = r > 0 ? r - 1 : 0;
      const rNext = r < S - 1 ? r + 1 : S - 1;
      let tx = this.spCenterX[rNext]! - this.spCenterX[rPrev]!;
      let tz = this.spCenterZ[rNext]! - this.spCenterZ[rPrev]!;
      const tLen = Math.hypot(tx, tz);
      if (tLen > 1e-5) {
        tx /= tLen;
        tz /= tLen;
      } else {
        segment.sampleSpineFrame(this.spS[r]!, this.scratchFrame);
        const fLen = Math.hypot(this.scratchFrame.forwardX, this.scratchFrame.forwardZ) || 1;
        tx = this.scratchFrame.forwardX / fLen;
        tz = this.scratchFrame.forwardZ / fLen;
      }

      // Right-handed XZ perpendicular to downhill forward (forward x +Y = (-tz, 0, tx))
      const rx = -tz;
      const rz = tx;
      const cx = this.spCenterX[r]!;
      const cz = this.spCenterZ[r]!;
      const lx = cx - rx * halfWidth;
      const lz = cz - rz * halfWidth;
      const rxp = cx + rx * halfWidth;
      const rzp = cz + rz * halfWidth;

      if (
        cutout !== undefined &&
        (isPointAtCrevasseCutout(cutout, cx, cz, 1.5) ||
          isPointAtCrevasseCutout(cutout, lx, lz, 1.5) ||
          isPointAtCrevasseCutout(cutout, rxp, rzp, 1.5))
      ) {
        return false;
      }

      this.spLeftX[r] = lx;
      this.spLeftZ[r] = lz;
      this.spRightX[r] = rxp;
      this.spRightZ[r] = rzp;

      if (mountainField !== undefined) {
        const mc = mountainField.evaluate(cx, cz, this.scratchMountain, segSpines);
        this.spCenterY[r] = mc.heightY;
        const cNx = mc.normalX;
        const cNy = mc.normalY;
        const cNz = mc.normalZ;

        const ml = mountainField.evaluate(lx, lz, this.scratchMountain, segSpines);
        this.spLeftY[r] = ml.heightY;
        const lNx = ml.normalX;
        const lNy = ml.normalY;
        const lNz = ml.normalZ;

        const mr = mountainField.evaluate(rxp, rzp, this.scratchMountain, segSpines);
        this.spRightY[r] = mr.heightY;
        const rNx = mr.normalX;
        const rNy = mr.normalY;
        const rNz = mr.normalZ;

        const avgNx = cNx * 0.5 + (lNx + rNx) * 0.25;
        const avgNy = cNy * 0.5 + (lNy + rNy) * 0.25;
        const avgNz = cNz * 0.5 + (lNz + rNz) * 0.25;
        const nLen = Math.hypot(avgNx, avgNy, avgNz);
        if (nLen > 1e-5) {
          this.spNormalX[r] = avgNx / nLen;
          this.spNormalY[r] = avgNy / nLen;
          this.spNormalZ[r] = avgNz / nLen;
        } else {
          this.spNormalX[r] = 0;
          this.spNormalY[r] = 1;
          this.spNormalZ[r] = 0;
        }
      } else {
        const rowS = this.spS[r]!;
        const rowLat = this.spLat[r]!;
        segment.sampleSpineFrame(rowS, this.scratchFrame);
        this.samplePlacementSurface(segment, rowS, rowLat, undefined, true, segSpines);
        this.spCenterY[r] = this.scratchPlacement.posY;
        this.spNormalX[r] = this.scratchPlacement.normalX;
        this.spNormalY[r] = this.scratchPlacement.normalY;
        this.spNormalZ[r] = this.scratchPlacement.normalZ;

        segment.evaluatePisteHeight(rowS, rowLat - halfWidth, this.scratchPiste);
        this.spLeftY[r] = this.scratchPiste.heightY;
        segment.evaluatePisteHeight(rowS, rowLat + halfWidth, this.scratchPiste);
        this.spRightY[r] = this.scratchPiste.heightY;
      }
    }

    let arcLength = 0;
    for (let r = 0; r < S - 1; r++) {
      arcLength += Math.hypot(
        this.spCenterX[r + 1]! - this.spCenterX[r]!,
        this.spCenterZ[r + 1]! - this.spCenterZ[r]!,
      );
    }

    const idx = pools.speedPatches.add(
      segment.id,
      arcLength,
      halfWidth,
      strength,
      kind,
      this.spCenterX,
      this.spCenterY,
      this.spCenterZ,
      this.spLeftX,
      this.spLeftY,
      this.spLeftZ,
      this.spRightX,
      this.spRightY,
      this.spRightZ,
      this.spNormalX,
      this.spNormalY,
      this.spNormalZ,
    );
    return idx >= 0;
  }

  private placeHalfpipeFloorSpeedPatches(
    segment: TrailSegment,
    baseRng: SeededRng,
    pools: EntityPools,
    mountainField: MountainFieldView | undefined,
    segSpines: readonly SpineView[] | undefined,
    sStart: number,
    sEnd: number,
    fullStartS: number,
    fullEndS: number,
    phaseOriginS: number,
    halfPeriodM: number,
    startSign: -1 | 1,
  ): number {
    const spRng = baseRng.fork('speed_patches');
    const S = SPEED_PATCH_SAMPLE_COUNT;
    let placed = 0;

    const tryBuildFloorPatch = (
      centerS: number,
      wallFrom: 1 | -1,
      patchLen: number,
      halfWidth: number,
    ): boolean => {
      const minBoundS = sStart + 8;
      const maxBoundS = sEnd - 8;
      if (maxBoundS - minBoundS < 14) return false;
      const clampedLen = Math.min(patchLen, maxBoundS - minBoundS);
      const startS = clamp(centerS - clampedLen * 0.5, minBoundS, maxBoundS - clampedLen);

      for (let r = 0; r < S; r++) {
        const u = r / (S - 1);
        const s = startS + u * clampedLen;
        segment.sampleSpineFrame(s, this.scratchFrame);
        const framing = computeHalfpipeFraming(
          this.scratchFrame.halfWidth,
          this.halfpipeFramingScratch,
        );
        const weaveAmp = Math.min(1.2, Math.max(0.55, framing.floorHalfW * 0.56));
        const maxLat = Math.max(0.4, framing.floorHalfW + 0.45 - halfWidth * 0.35);
        const latX = clamp(
          wallFrom * weaveAmp * Math.cos(Math.PI * u) + 0.22 * Math.sin(Math.PI * 2 * u),
          -maxLat,
          maxLat,
        );
        const cx = this.scratchFrame.posX + latX * this.scratchFrame.rightX;
        const cz = this.scratchFrame.posZ + latX * this.scratchFrame.rightZ;
        if (this.hasStaticObstacleOverlapOnSegment(segment.id, cx, cz, halfWidth + 1.4, pools)) {
          return false;
        }
        this.spS[r] = s;
        this.spLat[r] = latX;
        this.spCenterX[r] = cx;
        this.spCenterZ[r] = cz;
      }

      return this.bakeSpeedPatchRibbon(
        segment,
        pools,
        mountainField,
        segSpines,
        halfWidth,
        1.0,
        SPEED_PATCH_KIND_HALFPIPE_FLOOR,
      );
    };

    const safeHalfPeriod = Math.max(16, halfPeriodM);
    const mMin = Math.ceil((fullStartS - 6 - phaseOriginS) / safeHalfPeriod);
    const mMax = Math.floor((fullEndS + 6 - phaseOriginS) / safeHalfPeriod);
    const crossCount = mMax - mMin + 1;

    if (crossCount >= 1) {
      const targetCount = Math.min(3, crossCount);
      for (let slot = 0; slot < targetCount; slot++) {
        const m =
          targetCount === crossCount
            ? mMin + slot
            : mMin + Math.round((slot * (crossCount - 1)) / Math.max(1, targetCount - 1));
        const wallFrom: 1 | -1 = (m & 1) === 0 ? (startSign === 1 ? -1 : 1) : startSign;
        const crossCenterS = phaseOriginS + m * safeHalfPeriod;
        const patchLen = spRng.nextRange(20, 28);
        const halfWidth = spRng.nextRange(1.7, 1.9);
        if (tryBuildFloorPatch(crossCenterS, wallFrom, patchLen, halfWidth)) {
          placed++;
        }
      }
    }

    if (placed === 0) {
      const patchLen = clamp(spRng.nextRange(20, 28), 16, Math.max(16, fullEndS - fullStartS - 2));
      const halfWidth = spRng.nextRange(1.7, 1.9);
      if (tryBuildFloorPatch(0.5 * (fullStartS + fullEndS), startSign, patchLen, halfWidth)) {
        placed++;
      }
    }

    return placed;
  }

  private placeOpenTrailSpeedPatches(
    segment: TrailSegment,
    baseRng: SeededRng,
    pools: EntityPools,
    mountainField: MountainFieldView | undefined,
    segSpines: readonly SpineView[] | undefined,
    minStartS: number,
    maxEndS: number,
    isPowderGully: boolean,
  ): number {
    if (segment.isGoalStage || segment.isLevelEntry) return 0;
    const stageChance = sanitizeUnitProbability(segment.stage.terrain.speedPatchChance);
    if (stageChance <= 0) return 0;
    const availSpanM = maxEndS - minStartS;
    if (availSpanM < 24) return 0;

    const spRng = baseRng.fork('speed_patches');
    const S = SPEED_PATCH_SAMPLE_COUNT;
    const maxPitchDegLimit = this.speedPatchTuning.openTrailMaxPitchDeg;
    const slotStep = isPowderGully ? 52 : 56;
    const cutout = segment.crevasseCutout;
    let placed = 0;

    for (let slotS = minStartS; slotS <= maxEndS - 24; slotS += slotStep) {
      const rawPatchLen = spRng.nextRange(24, 34);
      const halfWidth = spRng.nextRange(1.8, 2.1);
      const jitterS = spRng.nextRange(-4, 6);
      const weaveAmp = spRng.nextRange(0.7, 1.35);
      const weavePhase = spRng.nextRange(0, Math.PI * 2);
      const weaveCycles = spRng.nextRange(0.65, 1.0);
      const baseLatOffset = spRng.nextRange(-1.2, 1.2);
      const roll = spRng.next();

      const patchLen = Math.min(rawPatchLen, availSpanM);
      if (patchLen < 24 || maxEndS - patchLen < minStartS) continue;
      const startS = clamp(slotS + jitterS, minStartS, maxEndS - patchLen);
      const endS = startS + patchLen;
      if (endS > maxEndS) continue;

      if (
        !isPowderGully &&
        (this.overlapsRampWindow(startS - 6, endS + 6) ||
          this.overlapsDeliveryWindow(startS - 12, endS + 12))
      ) {
        continue;
      }

      // Pass A: verify divider-free corridor and measure peak local downhill slope along the window
      let maxPitchDeg = 0;
      let windowValid = true;
      for (let r = 0; r < S; r++) {
        const u = r / (S - 1);
        const s = startS + u * patchLen;
        segment.sampleSpineFrame(s, this.scratchFrame);
        if (this.scratchFrame.dividerHalfWidth > 0.1) {
          windowValid = false;
          break;
        }
        const pitchDeg = (-this.scratchFrame.pitchRad * 180) / Math.PI;
        if (pitchDeg > maxPitchDeg) {
          maxPitchDeg = pitchDeg;
        }
      }
      if (!windowValid) continue;

      const slopeWeight = computeOpenTrailSlopeWeight(maxPitchDeg, maxPitchDegLimit);
      if (slopeWeight <= 0) continue;
      if (roll >= stageChance * slopeWeight) continue;

      // Pass B: attempt up to 3 lateral lane offsets around safeX(s) so a lone rock doesn't spoil a gentle meadow
      const altOffset = baseLatOffset >= 0 ? -2.2 : 2.2;
      let baked = false;
      for (let attempt = 0; attempt < 3; attempt++) {
        const candOffset = attempt === 0 ? baseLatOffset : attempt === 1 ? 0 : altOffset;
        let laneClear = true;

        for (let r = 0; r < S; r++) {
          const u = r / (S - 1);
          const s = startS + u * patchLen;
          segment.sampleSpineFrame(s, this.scratchFrame);
          const hw = this.scratchFrame.halfWidth;
          const k = this.scratchFrame.curvature;
          const maxLat = hw - halfWidth - 1.5;
          if (maxLat < 0.5) {
            laneClear = false;
            break;
          }

          const safeX = segment.sampleSafeX(s);
          const centerLat = clamp(
            safeX + candOffset + Math.sin(u * Math.PI * 2 * weaveCycles + weavePhase) * weaveAmp,
            -maxLat,
            maxLat,
          );
          if (
            segment.spine.hasActiveBermAt(s, centerLat, k, hw) ||
            segment.spine.hasActiveBermAt(s, centerLat - halfWidth, k, hw) ||
            segment.spine.hasActiveBermAt(s, centerLat + halfWidth, k, hw)
          ) {
            laneClear = false;
            break;
          }
          if (!isPowderGully && this.isInsideSpurMouth(segment, s, centerLat, hw)) {
            laneClear = false;
            break;
          }

          const cx = this.scratchFrame.posX + centerLat * this.scratchFrame.rightX;
          const cz = this.scratchFrame.posZ + centerLat * this.scratchFrame.rightZ;
          if (cutout !== undefined && isPointAtCrevasseCutout(cutout, cx, cz, halfWidth + 1.5)) {
            laneClear = false;
            break;
          }
          if (
            this.segmentOccupationGrid.hasOverlap(cx, cz, halfWidth + 1.4) ||
            this.hasStaticObstacleOverlapOnSegment(segment.id, cx, cz, halfWidth + 1.4, pools) ||
            (!isPowderGully &&
              this.overlapsAttachedSideSpur(
                segment,
                cx,
                cz,
                centerLat * centerLat,
                halfWidth + 1.5,
              ))
          ) {
            laneClear = false;
            break;
          }

          this.spS[r] = s;
          this.spLat[r] = centerLat;
          this.spCenterX[r] = cx;
          this.spCenterZ[r] = cz;
        }

        if (!laneClear) continue;

        const strength = clamp(0.85 + 0.15 * slopeWeight, 0.85, 1.0);
        if (
          this.bakeSpeedPatchRibbon(
            segment,
            pools,
            mountainField,
            segSpines,
            halfWidth,
            strength,
            SPEED_PATCH_KIND_OPEN_TRAIL,
          )
        ) {
          baked = true;
          placed++;
          break;
        }
      }

      if (baked) {
        slotS = Math.max(slotS, endS + 14 - slotStep);
      }
    }

    return placed;
  }

  private slalomGateHitsBerm(
    segment: TrailSegment,
    s: number,
    candX: number,
    gateHalfWidth: number,
    k: number,
    hw: number,
  ): boolean {
    return (
      segment.spine.hasActiveBermAt(s, candX, k, hw) ||
      segment.spine.hasActiveBermAt(s, candX - gateHalfWidth, k, hw) ||
      segment.spine.hasActiveBermAt(s, candX + gateHalfWidth, k, hw)
    );
  }

  private isSideBlockedBySpur(segment: TrailSegment, s: number, candSide: 1 | -1): boolean {
    for (let i = 0; i < segment.sideSpurs.length; i++) {
      const spur = segment.sideSpurs[i]!;
      if (
        spur.spine.sideSpurSideSign === candSide &&
        s >= spur.parentStartS - 28 &&
        s <= spur.parentEndS + 28
      ) {
        return true;
      }
    }
    return false;
  }

  private placeDeliveryZone(
    segment: TrailSegment,
    def: DeliveryZoneDef,
    s: number,
    rng: SeededRng,
    pools: EntityPools,
    mountainField: MountainFieldView | undefined,
    candidateSpines?: readonly SpineView[],
  ): boolean {
    segment.sampleSpineFrame(s, this.scratchFrame);
    const hw = this.scratchFrame.halfWidth;
    const k = this.scratchFrame.curvature;
    const safeX = segment.sampleSafeX(s);
    let side: 1 | -1 = safeX >= 0 ? -1 : 1;
    if (this.isSideBlockedBySpur(segment, s, side)) {
      side = side === 1 ? -1 : 1;
    }
    if (segment.spine.hasActiveBermAt(s, side * (hw * 0.85), k, hw)) {
      const innerSide: 1 | -1 = side === 1 ? -1 : 1;
      if (!this.isSideBlockedBySpur(segment, s, innerSide)) {
        side = innerSide;
      } else {
        return false;
      }
    }
    const zoneYaw = this.scratchFrame.yawRad + side * 0.45;

    // Resolve landmark visual/collider spec before finalizing zoneX so multi-child plazas stay clear of cabin OBBs.
    let chosenVisual = def.landmarkVisual;
    let chosenYawPolicy: LandmarkYawPolicy = def.landmarkYawPolicy ?? 'none';
    let chosenCollider: LandmarkColliderSpec | undefined = def.landmarkCollider;
    let clearanceRadius = 4.5;
    let lateralOffsetM = 3.0;
    if (def.landmarkVisualPool && def.landmarkVisualPool.length > 0) {
      const variantRng = rng.fork(`deliv_var_${segment.id}_${Math.round(s)}`);
      const picked = variantRng.pickWeighted(def.landmarkVisualPool, (o) => o.weight);
      if (picked) {
        chosenVisual = picked.visual;
        chosenYawPolicy = picked.yawPolicy ?? chosenYawPolicy;
        chosenCollider = picked.collider ?? chosenCollider;
        clearanceRadius = picked.clearanceRadius ?? clearanceRadius;
        lateralOffsetM = picked.lateralOffsetM ?? lateralOffsetM;
      }
    }

    const scale =
      chosenVisual.kind === 'procedural' || chosenVisual.kind === 'mesh'
        ? clamp(chosenVisual.scale ?? 1, 0.5, 2)
        : 1;

    const childCount = Math.max(1, def.childVisuals.length);
    const effectiveChildSpreadM =
      BASE_CHILD_SLOT_SPREAD_M * resolveChildSlotSpreadMultiplier(CHARACTER_SCALE_TUNING);
    const outerChildHalfSpanM = (childCount - 1) * 0.5 * effectiveChildSpreadM * Math.cos(0.45);

    let structExtentR = 0;
    let requiredZoneClearance = lateralOffsetM;
    if (chosenCollider) {
      const offX = chosenCollider.offsetX ?? 0;
      const offZ = chosenCollider.offsetZ ?? 0;
      structExtentR =
        (Math.hypot(chosenCollider.halfWidth, chosenCollider.halfDepth) + Math.hypot(offX, offZ)) *
        scale;
      requiredZoneClearance = Math.max(
        lateralOffsetM,
        structExtentR + outerChildHalfSpanM + 0.65,
      );
    }

    // Place children near safeX within deliveryRadius (7.5-9.0m) so safeX stays inside zone
    let zoneX = clamp(safeX + side * 4.2, -(hw - 2.4), hw - 2.4);
    let landmarkX = clamp(zoneX + side * requiredZoneClearance, -(hw + 2.0), hw + 2.0);
    if (chosenCollider) {
      if (Math.abs(landmarkX - safeX) < structExtentR + 2.5) {
        landmarkX = clamp(safeX + side * (structExtentR + 2.6), -(hw + 2.0), hw + 2.0);
      }
      if ((landmarkX - zoneX) * side < requiredZoneClearance) {
        zoneX = clamp(landmarkX - side * requiredZoneClearance, -(hw - 2.4), hw - 2.4);
      }
      clearanceRadius = Math.max(clearanceRadius, structExtentR + 0.5);
    }

    if (
      segment.spine.hasActiveBermAt(s, zoneX, k, hw) ||
      segment.spine.hasActiveBermAt(s, landmarkX, k, hw)
    ) {
      return false;
    }

    this.samplePlacementSurface(segment, s, zoneX, mountainField, false, candidateSpines);

    const idx = pools.deliveryZones.add(
      def.id,
      segment.id,
      this.scratchPlacement.posX,
      this.scratchPlacement.posY,
      this.scratchPlacement.posZ,
      zoneYaw,
      def.deliveryRadius,
      def.deliveryLength,
    );
    if (idx < 0) return false;

    this.segmentOccupationGrid.insert(
      idx,
      this.scratchPlacement.posX,
      this.scratchPlacement.posZ,
      def.deliveryRadius + 2.5,
    );

    this.samplePlacementSurface(segment, s, landmarkX, mountainField, false, candidateSpines);
    const landmarkReq: SegmentLandmarkRequirement = {
      id: `deliv_lm_${segment.id}_${Math.round(s)}_${rng.nextInt(100, 999)}`,
      kind: 'deliveryLandmark',
      segmentId: segment.id,
      s,
      x: landmarkX,
      worldX: this.scratchPlacement.posX,
      worldY: this.scratchPlacement.posY,
      worldZ: this.scratchPlacement.posZ,
      yawRad: this.scratchFrame.yawRad + side * 0.35,
      clearanceRadius,
      visual: chosenVisual,
      ...(chosenYawPolicy !== 'none' ? { yawPolicy: chosenYawPolicy } : {}),
    };
    segment.addLandmarkRequirement(landmarkReq);
    this.segmentOccupationGrid.insert(
      idx,
      this.scratchPlacement.posX,
      this.scratchPlacement.posZ,
      clearanceRadius,
    );

    if (chosenCollider) {
      this.registerLandmarkCollider(
        segment.id,
        landmarkReq,
        chosenVisual,
        chosenYawPolicy,
        chosenCollider,
        scale,
        pools,
      );
    }

    return true;
  }

  private registerLandmarkCollider(
    segmentId: number,
    landmarkReq: SegmentLandmarkRequirement,
    visual: VisualSpec,
    yawPolicy: LandmarkYawPolicy,
    collider: LandmarkColliderSpec,
    scale: number,
    pools: EntityPools,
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

    pools.structures.add(
      collider.id,
      segmentId,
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

  private registerGateUprightStructures(
    segment: TrailSegment,
    pools: EntityPools,
    markOccupationGrid: boolean,
  ): void {
    const landmarks = segment.landmarks;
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
        const idx = pools.structures.add(
          spec.id,
          segment.id,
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
          this.segmentOccupationGrid.insert(idx, ux, uz, boundingRadius + 1.5);
        }
      }
    }
  }

  private placeHazardPattern(
    segment: TrailSegment,
    rule: StageSpawnRule,
    hazardDef: HazardDef,
    startS: number,
    maxS: number,
    count: number,
    spacing: number,
    rng: SeededRng,
    pools: EntityPools,
    mountainField: MountainFieldView | undefined,
    candidateSpines?: readonly SpineView[],
    tensionEnvelope?: SegmentTensionEnvelope | null,
  ): number {
    let placed = 0;
    const baseSide = rng.nextBool(0.5) ? 1 : -1;

    for (let i = 0; i < count; i++) {
      const s = startS + i * (rule.pattern === 'gate' ? spacing * 0.4 : spacing * 0.65);
      if (s >= maxS) break;
      if (
        this.isInsideRampWindow(s) ||
        this.isInsideNarrowPinchCore(segment, s) ||
        this.isInsideSetpieceWindow(s) ||
        (hazardDef.lethal &&
          (segment.isNearCrestPocket(s) || isLethalHazardForbiddenByDirector(tensionEnvelope, s)))
      ) {
        continue;
      }

      segment.sampleSpineFrame(s, this.scratchFrame);
      const hw = this.scratchFrame.halfWidth;
      const divHw = this.scratchFrame.dividerHalfWidth;
      const safeX = segment.sampleSafeX(s);

      let x = 0;
      if (rule.pattern === 'gate') {
        // Gate frames safeX on left and right sides with wide safe clearance
        const gateSide = i % 2 === 0 ? -1 : 1;
        const minClear = Math.max(3.2, rule.minSafeClearanceM + hazardDef.collider.radius);
        x = safeX + gateSide * (minClear + rng.nextRange(0.4, 2.8));
      } else if (rule.pattern === 'staggered') {
        const stagSide = i % 2 === 0 ? baseSide : -baseSide;
        x = this.sampleBandX(segment, s, hw, divHw, rule.band, stagSide, rng);
      } else if (rule.pattern === 'cluster') {
        x = this.sampleBandX(segment, s, hw, divHw, rule.band, baseSide, rng) + rng.nextRange(-2, 2);
      } else {
        x = this.sampleBandX(segment, s, hw, divHw, rule.band, baseSide, rng);
      }

      // Keep hazards strictly on this child's own piste side inside the early fork V-wedge (s < 45m)
      const minX =
        segment.fork.isForkChild &&
        (segment.fork.forkSide === 'right' || segment.fork.forkSide === 'center') &&
        s < 45
          ? -(hw - 1.0)
          : -(hw + 1.0);
      const maxX =
        segment.fork.isForkChild &&
        (segment.fork.forkSide === 'left' || segment.fork.forkSide === 'center') &&
        s < 45
          ? hw - 1.0
          : hw + 1.0;
      x = clamp(x, minX, maxX);
      if (divHw > 0.1 && Math.abs(x) < divHw + 1.2) {
        continue;
      }
      if (segment.spine.hasActiveBermAt(s, x, this.scratchFrame.curvature, hw)) {
        continue;
      }
      if (this.isInsideSpurMouth(segment, s, x, hw)) {
        continue;
      }

      // Enforce hard safeX clearance for lethal hazards (>= 2.5m + collider radius)
      const distFromSafe = Math.abs(x - safeX);
      if (hazardDef.lethal) {
        const requiredClearance = Math.max(2.5, rule.minSafeClearanceM) + hazardDef.collider.radius;
        if (distFromSafe < requiredClearance) {
          const pushSign = x >= safeX ? 1 : -1;
          const nudgedX = safeX + pushSign * (requiredClearance + 0.5);
          const nudgedOk =
            nudgedX >= minX &&
            nudgedX <= maxX &&
            Math.abs(nudgedX) <= hw + 0.5 &&
            !(divHw > 0.1 && Math.abs(nudgedX) < divHw + 1.2);
          if (nudgedOk) {
            x = nudgedX;
          } else {
            const altX = safeX - pushSign * (requiredClearance + 0.5);
            const altOk =
              altX >= minX &&
              altX <= maxX &&
              Math.abs(altX) <= hw + 0.5 &&
              !(divHw > 0.1 && Math.abs(altX) < divHw + 1.2);
            if (altOk) {
              x = altX;
            } else {
              continue;
            }
          }
        }
      } else if (rule.band !== 'onPath' && distFromSafe < rule.minSafeClearanceM) {
        continue;
      }

      const minGap = hazardDef.collider.radius + 2.4;
      const candX = this.scratchFrame.posX + x * this.scratchFrame.rightX;
      const candZ = this.scratchFrame.posZ + x * this.scratchFrame.rightZ;
      if (
        this.segmentOccupationGrid.hasOverlap(candX, candZ, minGap) ||
        this.isInsideSlalomClearance(candX, candZ, hazardDef.collider.radius + 1.5) ||
        this.overlapsAttachedSideSpur(segment, candX, candZ, x * x, hazardDef.collider.radius + 2.2)
      ) {
        continue;
      }
      this.samplePlacementSurface(segment, s, x, mountainField, true, candidateSpines);

      const scale =
        hazardDef.visual.kind === 'procedural' && hazardDef.visual.scale !== undefined
          ? hazardDef.visual.scale
          : 1.0;
      const yaw =
        hazardDef.id === 'pine_tree'
          ? rng.nextRange(0, Math.PI * 2)
          : this.scratchFrame.yawRad + rng.nextRange(-0.8, 0.8);

      const idx = pools.hazards.add(
        hazardDef.id,
        segment.id,
        this.scratchPlacement.posX,
        this.scratchPlacement.posY,
        this.scratchPlacement.posZ,
        this.scratchPlacement.normalX,
        this.scratchPlacement.normalY,
        this.scratchPlacement.normalZ,
        yaw,
        scale * rng.nextRange(0.92, 1.08),
        hazardDef.collider.radius,
        hazardDef.collider.height,
        hazardDef.lethal,
      );

      if (idx >= 0) {
        this.segmentOccupationGrid.insert(
          idx,
          this.scratchPlacement.posX,
          this.scratchPlacement.posZ,
          hazardDef.collider.radius + 1.5,
        );
        placed++;
      }
    }
    return placed;
  }

  private placeRampAerialPresents(
    segment: TrailSegment,
    ramp: PlacedRampRecord,
    rng: SeededRng,
    pools: EntityPools,
    mountainField: MountainFieldView | undefined,
    tierShift = 0,
    customTiers?: readonly string[],
    capPromotionAtRare = false,
    selectiveApexShift = 0,
    isEasierBranch = false,
  ): number {
    try {
      return this.placeRampAerialPresentsInner(
        segment,
        ramp,
        rng,
        pools,
        mountainField,
        tierShift,
        customTiers,
        capPromotionAtRare,
        selectiveApexShift,
        isEasierBranch,
      );
    } finally {
      this.rampSpinesScratch.length = 0;
    }
  }

  private placeRampAerialPresentsInner(
    segment: TrailSegment,
    ramp: PlacedRampRecord,
    rng: SeededRng,
    pools: EntityPools,
    mountainField: MountainFieldView | undefined,
    tierShift = 0,
    customTiers?: readonly string[],
    capPromotionAtRare = false,
    selectiveApexShift = 0,
    isEasierBranch = false,
  ): number {
    const rampDef = ramp.rampDef;
    if (!rampDef) return 0;

    const cosY = Math.cos(ramp.yawRad);
    const sinY = Math.sin(ramp.yawRad);
    const cosP = Math.cos(ramp.pitchRad);
    const sinP = Math.sin(ramp.pitchRad);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const halfL = rampDef.length * 0.5;
    const pitchedHalfL = computePitchedRampHalfLengthM(
      rampDef.length,
      rampDef.height,
      ramp.pitchRad,
    );
    const lipX = ramp.posX + fwdX * pitchedHalfL;
    const lipZ = ramp.posZ + fwdZ * pitchedHalfL;
    const lipY = ramp.posY + rampDef.height * cosP + halfL * sinP;

    const avgPitchDeg =
      0.5 * (segment.stage.terrain.pitchDeg[0] + segment.stage.terrain.pitchDeg[1]);
    const stageCruise = clamp(15.5 + avgPitchDeg * 0.65, 20, 35);
    const speedMult =
      rampDef.id === 'ski_ramp_steep'
        ? 1.04
        : rampDef.id === 'ski_ramp_gentle'
          ? 0.90
          : 0.97;
    const vTarget = stageCruise * speedMult;
    const launchPitch = computeRampLaunchPitchRad(
      vTarget,
      ramp.pitchRad,
      rampDef.height,
      rampDef.length,
      rampDef.lipPitchBoostDeg,
    );

    const cosLP = Math.cos(launchPitch);
    let vx = fwdX * vTarget * cosLP;
    let vy = vTarget * Math.sin(launchPitch);
    let vz = fwdZ * vTarget * cosLP;
    let x = lipX;
    let y = lipY;
    let z = lipZ;

    const dt = 1 / 60;
    const maxClearanceM = (rampDef.landingClearanceM ?? 32) + 8;
    let rampSpines: readonly SpineView[] | undefined;
    if (mountainField !== undefined) {
      const boxPad = maxClearanceM + 8;
      this.rampSpinesScratch.length = 0;
      mountainField.collectSpinesInBounds(
        lipX - boxPad,
        lipX + boxPad,
        lipZ - boxPad,
        lipZ + boxPad,
        MACRO_SPINE_QUERY_PAD_M + 30,
        this.rampSpinesScratch,
      );
      if (this.rampSpinesScratch.length > 0) {
        rampSpines = this.rampSpinesScratch;
      }
    }

    let sampleCount = 0;
    let landStep = -1;

    for (let k = 0; k < MAX_ARC_STEPS; k++) {
      let gy = y - 1;
      if (mountainField !== undefined) {
        gy = mountainField.evaluateHeight(x, z, rampSpines);
      } else {
        segment.projectXZ(x, z, this.arcProjScratch);
        segment.evaluatePisteHeight(
          this.arcProjScratch.s,
          this.arcProjScratch.signedX,
          this.scratchPiste,
        );
        gy =
          this.scratchPiste.heightY +
          this.arcProjScratch.longExt *
            Math.tan(clamp(this.arcProjScratch.pitchRad, -1.0, 1.0));
      }

      this.arcX[k] = x;
      this.arcY[k] = y;
      this.arcZ[k] = z;
      this.arcGroundY[k] = gy;
      sampleCount = k + 1;

      const horizDist = Math.hypot(x - lipX, z - lipZ);
      if (k > 8 && (y <= gy + 0.45 || horizDist >= maxClearanceM)) {
        landStep = k;
        break;
      }

      vy -= this.gravityMps2 * dt;
      const airSpd = Math.hypot(vx, vy, vz);
      const airDragFactor = Math.exp(-(AIR_DRAG_LINEAR + AIR_DRAG_QUADRATIC * airSpd) * dt);
      vx *= airDragFactor;
      vy *= airDragFactor;
      vz *= airDragFactor;
      x += vx * dt;
      y += vy * dt;
      z += vz * dt;
    }

    const totalSteps = landStep > 0 ? landStep : sampleCount - 1;
    if (totalSteps < 14) return 0;

    const tiers =
      customTiers ??
      (isEasierBranch
        ? rampDef.id === 'ski_ramp_steep'
          ? AERIAL_ARC_STANDARD
          : AERIAL_ARC_GENTLE
        : rampDef.id === 'ski_ramp_steep'
          ? AERIAL_ARC_STEEP
          : rampDef.id === 'ski_ramp_gentle'
            ? avgPitchDeg >= 22
              ? AERIAL_ARC_GENTLE_HIGH
              : AERIAL_ARC_GENTLE
            : AERIAL_ARC_STANDARD);

    const startIdx = Math.max(4, Math.round(totalSteps * 0.22));
    const endIdx = Math.min(totalSteps - 3, Math.round(totalSteps * 0.78));
    if (endIdx <= startIdx) return 0;

    let placed = 0;
    const n = tiers.length;
    for (let i = 0; i < n; i++) {
      const t = n > 1 ? i / (n - 1) : 0.5;
      const stepIdx = Math.round(startIdx + (endIdx - startIdx) * t);
      const presentY = this.arcY[stepIdx]! + 0.5;
      const groundY = this.arcGroundY[stepIdx]!;
      if (presentY < groundY + AERIAL_PRESENT_MIN_CLEARANCE_M) continue;

      const px = this.arcX[stepIdx]!;
      const pz = this.arcZ[stepIdx]!;
      let nx = 0;
      let ny = 1;
      let nz = 0;
      if (mountainField !== undefined) {
        const m = mountainField.evaluate(px, pz, this.scratchMountain, rampSpines);
        nx = m.normalX;
        ny = m.normalY;
        nz = m.normalZ;
      }

      let baseDefId: string = tiers[i]!;
      const isApex = i === Math.floor(n * 0.5);
      if (customTiers) {
        if (isApex && (tierShift > 0 || selectiveApexShift > 0) && rng.nextBool(0.2)) {
          baseDefId = 'gift_deluxe';
        }
      } else if (!isEasierBranch && rampDef.id === 'ski_ramp_steep' && i === 2 && rng.nextBool(0.28)) {
        baseDefId = 'gift_deluxe';
      } else if (!isEasierBranch && rampDef.id === 'ski_ramp_standard' && i === 2 && rng.nextBool(0.12)) {
        baseDefId = 'gift_deluxe';
      }
      let aerialDefId =
        tierShift > 0
          ? capPromotionAtRare
            ? promotePresentWithCap(baseDefId, tierShift, 'gift_rare')
            : promotePresentDefId(baseDefId, tierShift)
          : baseDefId;
      if (selectiveApexShift > 0 && isApex) {
        aerialDefId = promotePresentWithCap(aerialDefId, selectiveApexShift, 'gift_rare');
      }
      const addedIdx = pools.presents.add(
        aerialDefId,
        segment.id,
        px,
        presentY,
        pz,
        rng.nextRange(0, Math.PI * 2),
        nx,
        ny,
        nz,
      );
      if (addedIdx >= 0) {
        placed++;
      }
    }
    return placed;
  }

  private sampleBandX(
    segment: TrailSegment,
    s: number,
    hw: number,
    divHw: number,
    band: PlacementBand,
    sideSign: number,
    rng: SeededRng,
  ): number {
    const safeX = segment.sampleSafeX(s);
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
        return sideSign * rng.nextRange(Math.max(divHw + 2.0, hw * 0.62), Math.max(divHw + 2.5, hw - 1.0));
      case 'offPiste':
        return sideSign * rng.nextRange(hw + 0.5, hw + 4.0);
      case 'middle':
      default:
        return rng.nextRange(-(hw * 0.72), hw * 0.72);
    }
  }

  private isSpurMouthS(spur: TrailSegment, s: number): boolean {
    const peel = findSpurPeelOffRange(spur.spine, this.spurPeelScratch);
    return (
      (s >= peel.entryPeelParentS - 18 && s <= peel.entryPeelParentS + 26) ||
      (s >= peel.exitRejoinParentS - 26 && s <= peel.exitRejoinParentS + 18)
    );
  }

  private isInSpurMouthSpan(segment: TrailSegment, s: number): boolean {
    const spurs = segment.sideSpurs;
    if (spurs.length === 0) return false;
    for (let i = 0; i < spurs.length; i++) {
      if (this.isSpurMouthS(spurs[i]!, s)) return true;
    }
    return false;
  }

  private isInsideSpurMouth(segment: TrailSegment, s: number, x: number, hw: number): boolean {
    const spurs = segment.sideSpurs;
    if (spurs.length === 0) return false;
    for (let i = 0; i < spurs.length; i++) {
      const spur = spurs[i]!;
      const side = spur.spine.sideSpurSideSign;
      if (side === 0 || x * side < hw * 0.25) continue;
      if (this.isSpurMouthS(spur, s)) {
        return true;
      }
    }
    return false;
  }

  private overlapsAttachedSideSpur(
    segment: TrailSegment,
    wx: number,
    wz: number,
    parentDistSq: number,
    extraMarginM: number,
  ): boolean {
    const spurs = segment.sideSpurs;
    for (let i = 0; i < spurs.length; i++) {
      const spur = spurs[i]!;
      spur.projectXZ(wx, wz, this.arcProjScratch);
      if (this.arcProjScratch.s <= 2 || this.arcProjScratch.s >= spur.length - 2) {
        continue;
      }
      if (
        Math.abs(this.arcProjScratch.signedX) <= this.arcProjScratch.halfWidth + extraMarginM ||
        this.arcProjScratch.distSq <= parentDistSq + 1.0
      ) {
        return true;
      }
    }
    return false;
  }

  private placeMicroSetpiece(
    segment: TrailSegment,
    setpiece: PlannedMicroSetpiece,
    rng: SeededRng,
    pools: EntityPools,
    mountainField: MountainFieldView | undefined,
    candidateSpines: readonly SpineView[] | undefined,
    tensionEnvelope: SegmentTensionEnvelope | null,
    tierShift: number,
    selectiveTierShift = 0,
    setpieceGateChance = 1.0,
    isHarderBranch = false,
    isEasierBranch = false,
    gateTierRng?: SeededRng,
  ): { hazardCount: number; presentCount: number; rampCount: number; slalomGateCount: number } {
    let hazardCount = 0;
    let presentCount = 0;
    let rampCount = 0;
    let slalomGateCount = 0;
    const gateHalfWidth = 3.4;

    const tryAddGift = (s: number, x: number, baseId: string): boolean => {
      if (s <= 18 || s >= segment.length - 16) return false;
      if (this.overlapsRampWindow(s - 3, s + 3)) return false;
      segment.sampleSpineFrame(s, this.scratchFrame);
      const hw = this.scratchFrame.halfWidth;
      const divHw = this.scratchFrame.dividerHalfWidth;
      const clampedX = clamp(x, -(hw - 2.0), hw - 2.0);
      if (divHw > 0.1 && Math.abs(clampedX) < divHw + 1.5) return false;
      if (segment.spine.hasActiveBermAt(s, clampedX, this.scratchFrame.curvature, hw)) return false;
      const wx = this.scratchFrame.posX + clampedX * this.scratchFrame.rightX;
      const wz = this.scratchFrame.posZ + clampedX * this.scratchFrame.rightZ;
      if (
        segment.crevasseCutout !== undefined &&
        isPointAtCrevasseCutout(segment.crevasseCutout, wx, wz)
      ) {
        return false;
      }
      if (this.segmentOccupationGrid.hasOverlap(wx, wz, 3.0)) return false;
      this.samplePlacementSurface(segment, s, clampedX, mountainField, true, candidateSpines);
      let defId = tierShift > 0 ? promotePresentDefId(baseId, tierShift) : baseId;
      if (isEasierBranch && defId !== 'gift_common') {
        defId = demotePresentOneTier(defId);
      } else if (selectiveTierShift > 0 && defId !== 'gift_common') {
        defId = promotePresentWithCap(defId, selectiveTierShift, 'gift_rare');
      }
      const idx = pools.presents.add(
        defId,
        segment.id,
        this.scratchPlacement.posX,
        this.scratchPlacement.posY,
        this.scratchPlacement.posZ,
        rng.nextRange(0, Math.PI * 2),
        this.scratchPlacement.normalX,
        this.scratchPlacement.normalY,
        this.scratchPlacement.normalZ,
      );
      if (idx >= 0) {
        presentCount++;
        return true;
      }
      return false;
    };

    const tryAddGate = (s: number, x: number, colorCode: number): boolean => {
      if (setpieceGateChance <= 0) return false;
      if (setpieceGateChance < 1 && !(gateTierRng ?? rng).nextBool(setpieceGateChance)) return false;
      if (s <= 24 || s >= segment.length - 28) return false;
      if (this.hasNearbySlalomGateS(s)) return false;
      if (this.isInsideNarrowPinch(segment, s, 4)) return false;
      if (this.isInSpurMouthSpan(segment, s)) return false;
      segment.sampleSpineFrame(s, this.scratchFrame);
      const hw = this.scratchFrame.halfWidth;
      const divHw = this.scratchFrame.dividerHalfWidth;
      const maxCx = hw - gateHalfWidth - 1.5;
      if (maxCx <= 0.5) return false;
      const clampedX = clamp(x, -maxCx, maxCx);
      if (divHw > 0.1 && Math.abs(clampedX) < divHw + gateHalfWidth + 1.0) return false;
      if (this.slalomGateHitsBerm(segment, s, clampedX, gateHalfWidth, this.scratchFrame.curvature, hw)) {
        return false;
      }
      this.samplePlacementSurface(segment, s, clampedX, mountainField, false, candidateSpines);
      const gx = this.scratchPlacement.posX;
      const gy = this.scratchPlacement.posY;
      const gz = this.scratchPlacement.posZ;
      if (this.segmentOccupationGrid.hasOverlap(gx, gz, gateHalfWidth + 1.4)) return false;
      const gatePointMult = this.resolveSlalomGateMultiplier(
        isHarderBranch,
        gateTierRng ?? rng,
      );
      const idx = this.addSlalomGateWithPoleHeights(
        segment,
        pools,
        s,
        clampedX,
        gx,
        gy,
        gz,
        this.scratchFrame.yawRad,
        gateHalfWidth,
        colorCode,
        0,
        mountainField,
        candidateSpines,
        gatePointMult,
      );
      if (idx >= 0) {
        const rx = this.scratchFrame.rightX;
        const rz = this.scratchFrame.rightZ;
        this.segmentOccupationGrid.insert(idx, gx - rx * gateHalfWidth, gz - rz * gateHalfWidth, 1.6);
        this.segmentOccupationGrid.insert(idx, gx + rx * gateHalfWidth, gz + rz * gateHalfWidth, 1.6);
        if (this.slalomClearanceCount < MAX_PLACED_SLALOM_PER_SEG) {
          const c = this.slalomClearanceCount++;
          this.slalomClearX[c] = gx;
          this.slalomClearZ[c] = gz;
          this.slalomClearR[c] = gateHalfWidth + 2.5;
        }
        this.recordPlacedSlalomS(s);
        slalomGateCount++;
        return true;
      }
      return false;
    };

    const tryAddFramingPine = (s: number, sideSign: 1 | -1): boolean => {
      const pineDef = getHazardDef('pine_tree');
      if (!pineDef) return false;
      if (
        segment.isNearCrestPocket(s) ||
        segment.isNearCrestPocket(Math.max(0, s - 14)) ||
        this.overlapsRampWindow(s - 3, s + 3) ||
        this.isInsideNarrowPinchCore(segment, s) ||
        isLethalHazardForbiddenByDirector(tensionEnvelope, s)
      ) {
        return false;
      }
      segment.sampleSpineFrame(s, this.scratchFrame);
      const hw = this.scratchFrame.halfWidth;
      const divHw = this.scratchFrame.dividerHalfWidth;
      const safeX = segment.sampleSafeX(s);
      const minClear = Math.max(4.4, 2.6 + pineDef.collider.radius + 1.1);
      const x = safeX + sideSign * minClear;
      if (Math.abs(x) > hw - 1.2) return false;
      if (divHw > 0.1 && Math.abs(x) < divHw + 1.5) return false;
      if (segment.spine.hasActiveBermAt(s, x, this.scratchFrame.curvature, hw)) return false;
      if (this.isInsideSpurMouth(segment, s, x, hw)) return false;
      const wx = this.scratchFrame.posX + x * this.scratchFrame.rightX;
      const wz = this.scratchFrame.posZ + x * this.scratchFrame.rightZ;
      if (
        this.segmentOccupationGrid.hasOverlap(wx, wz, pineDef.collider.radius + 2.6) ||
        this.isInsideSlalomClearance(wx, wz, pineDef.collider.radius + 1.8) ||
        this.overlapsAttachedSideSpur(segment, wx, wz, x * x, pineDef.collider.radius + 2.4)
      ) {
        return false;
      }
      this.samplePlacementSurface(segment, s, x, mountainField, true, candidateSpines);
      const scale =
        pineDef.visual.kind === 'procedural' && pineDef.visual.scale !== undefined
          ? pineDef.visual.scale
          : 1.0;
      const idx = pools.hazards.add(
        pineDef.id,
        segment.id,
        this.scratchPlacement.posX,
        this.scratchPlacement.posY,
        this.scratchPlacement.posZ,
        this.scratchPlacement.normalX,
        this.scratchPlacement.normalY,
        this.scratchPlacement.normalZ,
        rng.nextRange(0, Math.PI * 2),
        scale * rng.nextRange(0.94, 1.06),
        pineDef.collider.radius,
        pineDef.collider.height,
        pineDef.lethal,
      );
      if (idx >= 0) {
        this.segmentOccupationGrid.insert(idx, wx, wz, pineDef.collider.radius + 1.8);
        hazardCount++;
        return true;
      }
      return false;
    };

    if (setpiece.kind === 'berm_apex_ribbon') {
      const apexS = setpiece.anchorS;
      tryAddGate(apexS - 26, segment.sampleSafeX(apexS - 26), 0);
      for (let i = 0; i < 3; i++) {
        const gs = apexS - 14 + i * 14;
        const arcPush = Math.sin((i / 2) * Math.PI) * 1.8 * setpiece.directionSign;
        let giftId: string = 'gift_common';
        if (i === 1) {
          const centerRoll = rng.next();
          giftId =
            centerRoll < 0.05
              ? 'gift_deluxe'
              : centerRoll < 0.2
                ? 'gift_rare'
                : centerRoll < 0.68
                  ? 'gift_classic'
                  : 'gift_uncommon';
        }
        tryAddGift(gs, segment.sampleSafeX(gs) + arcPush, giftId);
      }
      tryAddFramingPine(apexS - 8, -setpiece.directionSign as 1 | -1);
      tryAddFramingPine(apexS + 20, -setpiece.directionSign as 1 | -1);
    } else if (setpiece.kind === 'slalom_kicker_combo') {
      const kickerS = setpiece.anchorS;
      tryAddGate(kickerS - 36, segment.sampleSafeX(kickerS - 36) - 0.6 * setpiece.directionSign, 0);
      const rampDef = getRampDef(setpiece.recommendedRampId) ?? getRampDef('ski_ramp_standard');
      const clearAfter = rampDef
        ? Math.max(rampDef.landingClearanceM ?? 28, setpiece.requiredLandingClearanceM)
        : setpiece.requiredLandingClearanceM;
      if (
        rampDef &&
        !this.overlapsRampWindow(kickerS - 4, kickerS + clearAfter) &&
        !this.overlapsNarrowPinch(segment, kickerS - 4, kickerS + clearAfter, 6) &&
        !this.overlapsDeliveryWindow(kickerS - 10, kickerS + clearAfter + 10)
      ) {
        segment.sampleSpineFrame(kickerS, this.scratchFrame);
        const safeX = segment.sampleSafeX(kickerS);
        const hw = this.scratchFrame.halfWidth;
        const rx = clamp(safeX, -(hw - 3.5), hw - 3.5);
        if (
          Math.abs(rx) >= this.scratchFrame.dividerHalfWidth + 2.5 &&
          !segment.spine.hasActiveBermAt(kickerS, rx, this.scratchFrame.curvature, hw) &&
          !this.isInsideSpurMouth(segment, kickerS, rx, hw) &&
          !segment.isNearCrestPocket(kickerS) &&
          !segment.isNearCrestPocket(kickerS - 1.5) &&
          !segment.isNearCrestPocket(kickerS + 1.5)
        ) {
          this.samplePlacementSurface(segment, kickerS, rx, mountainField, false, candidateSpines);
          if (
            !this.segmentOccupationGrid.hasOverlap(
              this.scratchPlacement.posX,
              this.scratchPlacement.posZ,
              9,
            ) &&
            !this.overlapsAttachedSideSpur(
              segment,
              this.scratchPlacement.posX,
              this.scratchPlacement.posZ,
              rx * rx,
              rampDef.width * 0.5 + 2.0,
            )
          ) {
            const idx = pools.ramps.add(
              rampDef.id,
              segment.id,
              this.scratchPlacement.posX,
              this.scratchPlacement.posY,
              this.scratchPlacement.posZ,
              this.scratchFrame.yawRad,
              this.scratchFrame.pitchRad,
              rampDef.width,
              rampDef.length,
              rampDef.height,
              rampDef.lipPitchBoostDeg,
            );
            if (idx >= 0) {
              this.segmentOccupationGrid.insert(
                idx,
                this.scratchPlacement.posX,
                this.scratchPlacement.posZ,
                8,
              );
              this.rampWindows.push({ startS: kickerS - 4, endS: kickerS + clearAfter });
              if (rampDef.id === 'ski_ramp_steep') {
                this.steepRampRanges.push({ startS: kickerS, endS: kickerS + clearAfter });
              }
              if (this.placedRampCount < this.placedRamps.length) {
                const rec = this.placedRamps[this.placedRampCount++]!;
                rec.posX = this.scratchPlacement.posX;
                rec.posY = this.scratchPlacement.posY;
                rec.posZ = this.scratchPlacement.posZ;
                rec.yawRad = this.scratchFrame.yawRad;
                rec.pitchRad = this.scratchFrame.pitchRad;
                rec.rampDef = rampDef;
              }
              rampCount++;
            }
          }
        }
      }
    } else if (setpiece.kind === 'crevasse_vista_sprint') {
      const finalSprintGift = rng.nextBool(0.25) ? 'gift_rare' : 'gift_classic';
      if (segment.spine.pisteFeatureKind === 'crevasse') {
        const s0 = segment.spine.featureStartS;
        const alignX = segment.spine.featureOffsetX;
        // Stay strictly upstream of the crevasse rampWindow (which starts at s0 - 18)
        // so all 3 sprint approach gifts spawn cleanly outside rampWindows & cutout.
        tryAddGate(s0 - 46, alignX, 0);
        tryAddGift(s0 - 36, alignX, 'gift_common');
        tryAddGift(s0 - 29, alignX, 'gift_uncommon');
        tryAddGift(s0 - 22, alignX, finalSprintGift);
      } else {
        const midS = setpiece.anchorS;
        tryAddGate(midS - 30, segment.sampleSafeX(midS - 30), 0);
        for (let i = 0; i < 3; i++) {
          const gs = midS - 14 + i * 14;
          const sprintGift =
            i === 0 ? 'gift_common' : i === 1 ? 'gift_uncommon' : finalSprintGift;
          tryAddGift(gs, segment.sampleSafeX(gs), sprintGift);
        }
      }
    } else if (setpiece.kind === 'twin_lane_cabin') {
      const delivS = setpiece.anchorS;
      const bonusDir = setpiece.directionSign;
      tryAddGate(delivS - 46, segment.sampleSafeX(delivS - 46) + bonusDir * 2.4, 0);
      for (let i = 0; i < 2; i++) {
        const gs = delivS - 48 + i * 18;
        const safeX = segment.sampleSafeX(gs);
        tryAddGift(gs, safeX, 'gift_common');
        let bonusGift: string = 'gift_uncommon';
        if (i === 1) {
          const bonusRoll = rng.next();
          bonusGift =
            bonusRoll < 0.05
              ? 'gift_deluxe'
              : bonusRoll < 0.25
                ? 'gift_rare'
                : 'gift_classic';
        }
        tryAddGift(gs, safeX + bonusDir * 3.8, bonusGift);
      }
    } else {
      // 'forest_slalom_weave' — at most 2 crisp gates >= 60 m apart with weaving gifts & framing pines
      const baseS = setpiece.startS + 14;
      for (let i = 0; i < 2; i++) {
        const gs = baseS + i * 62;
        const side: 1 | -1 =
          i === 0 ? setpiece.directionSign : (-setpiece.directionSign as 1 | -1);
        const safeX = segment.sampleSafeX(gs);
        tryAddGate(gs, safeX + side * 1.1, i);
        const giftS = baseS + 20 + i * 22;
        const weaveGift =
          i === 0 ? 'gift_common' : rng.nextBool(0.45) ? 'gift_classic' : 'gift_uncommon';
        tryAddGift(
          giftS,
          segment.sampleSafeX(giftS) - side * 1.2,
          weaveGift,
        );
        const pineS = baseS + 10 + i * 36;
        tryAddFramingPine(pineS, side);
        tryAddFramingPine(pineS, -side as 1 | -1);
      }
    }

    return { hazardCount, presentCount, rampCount, slalomGateCount };
  }

  private overlapsSetpieceWindow(startS: number, endS: number): boolean {
    for (let i = 0; i < this.setpieceWindows.length; i++) {
      const sw = this.setpieceWindows[i]!;
      if (sw.startS <= endS && sw.endS >= startS) return true;
    }
    return false;
  }

  private isInsideSetpieceWindow(s: number): boolean {
    for (let i = 0; i < this.setpieceWindows.length; i++) {
      const sw = this.setpieceWindows[i]!;
      if (s >= sw.startS && s <= sw.endS) return true;
    }
    return false;
  }

  private overlapsDeliveryWindow(startS: number, endS: number): boolean {
    for (let i = 0; i < this.deliverySBuffer.length; i++) {
      const ds = this.deliverySBuffer[i]!;
      if (ds >= startS && ds <= endS) return true;
    }
    return false;
  }

  private maxAbsCurvatureInSpan(segment: TrailSegment, startS: number, endS: number): number {
    const s0 = clamp(startS, 0, segment.length);
    const s2 = clamp(endS, s0, Math.max(s0, segment.length - 4));
    const s1 = 0.5 * (s0 + s2);
    segment.sampleSpineFrame(s0, this.scratchFrame);
    let maxK = Math.abs(this.scratchFrame.curvature);
    segment.sampleSpineFrame(s1, this.scratchFrame);
    const k1 = Math.abs(this.scratchFrame.curvature);
    if (k1 > maxK) maxK = k1;
    segment.sampleSpineFrame(s2, this.scratchFrame);
    const k2 = Math.abs(this.scratchFrame.curvature);
    return k2 > maxK ? k2 : maxK;
  }

  private overlapsRampWindow(startS: number, endS: number): boolean {
    for (let i = 0; i < this.rampWindows.length; i++) {
      const rw = this.rampWindows[i]!;
      if (rw.startS <= endS && rw.endS >= startS) return true;
    }
    return false;
  }

  private isInsideRampWindow(s: number): boolean {
    for (let i = 0; i < this.rampWindows.length; i++) {
      const rw = this.rampWindows[i]!;
      if (s >= rw.startS && s <= rw.endS) return true;
    }
    return false;
  }

  private isInsideNarrowPinch(segment: TrailSegment, s: number, padM: number): boolean {
    const pinches = segment.narrowPinches;
    for (let i = 0; i < pinches.length; i++) {
      const p = pinches[i]!;
      if (s >= p.startS - padM && s <= p.endS + padM) return true;
    }
    return false;
  }

  private isInsideNarrowPinchCore(segment: TrailSegment, s: number): boolean {
    const pinches = segment.narrowPinches;
    for (let i = 0; i < pinches.length; i++) {
      const p = pinches[i]!;
      const inset = p.rampM * 0.3;
      if (s >= p.startS + inset && s <= p.endS - inset) return true;
    }
    return false;
  }

  private overlapsNarrowPinch(
    segment: TrailSegment,
    startS: number,
    endS: number,
    padM: number,
  ): boolean {
    const pinches = segment.narrowPinches;
    for (let i = 0; i < pinches.length; i++) {
      const p = pinches[i]!;
      if (p.startS - padM <= endS && p.endS + padM >= startS) return true;
    }
    return false;
  }

  private isInsideSlalomClearance(wx: number, wz: number, extraRadius: number): boolean {
    for (let i = 0; i < this.slalomClearanceCount; i++) {
      const dx = wx - this.slalomClearX[i]!;
      const dz = wz - this.slalomClearZ[i]!;
      const r = this.slalomClearR[i]! + extraRadius;
      if (dx * dx + dz * dz <= r * r) return true;
    }
    return false;
  }

  private hasNearbySlalomGateS(s: number, minGapM = MIN_SLALOM_GATE_GAP_M): boolean {
    for (let i = 0; i < this.placedSlalomCount; i++) {
      if (Math.abs(s - this.placedSlalomS[i]!) < minGapM) return true;
    }
    return false;
  }

  private recordPlacedSlalomS(s: number): void {
    if (this.placedSlalomCount < MAX_PLACED_SLALOM_PER_SEG) {
      this.placedSlalomS[this.placedSlalomCount++] = s;
    }
  }

  private pickWeightedSpawnRule(
    rules: readonly StageSpawnRule[],
    rng: SeededRng,
  ): StageSpawnRule | undefined {
    return rng.pickWeighted(rules, (r) => r.weight);
  }

  private pickWeightedDeliveryRule(
    rules: readonly StageDeliveryRule[],
    rng: SeededRng,
  ): StageDeliveryRule | undefined {
    return rng.pickWeighted(rules, (r) => r.weight);
  }

  private pickWeightedCreatureRule(
    rules: readonly StageCreatureRule[],
    rng: SeededRng,
  ): StageCreatureRule | undefined {
    return rng.pickWeighted(rules, (r) => r.weight);
  }

  private pickWeightedRampRule(
    rules: readonly StageRampRule[],
    rng: SeededRng,
  ): StageRampRule | undefined {
    return rng.pickWeighted(rules, (r) => r.weight);
  }
}

export { degToRad };
