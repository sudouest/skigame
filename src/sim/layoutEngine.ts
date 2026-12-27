import { clamp, degToRad, lerp } from '../core/math';
import { SeededRng } from '../core/rng';
import { SpatialGrid } from '../core/spatialGrid';
import {
  computeGateHalfSpanM,
  GATE_UPRIGHT_COLLIDER_SPECS,
} from '../content/cameraClearance';
import { GOAL_FINISH_ARCH_S, type LevelDifficultyModifiers } from '../content/campaignLevels';
import { getCreatureDef } from '../content/creatures';
import { getDeliveryZoneDef } from '../content/deliveryZones';
import {
  getHazardDef,
  getRampDef,
  SNOW_BRIDGE_ARCH_DROP_M,
  SNOW_BRIDGE_DEF_ID,
  SNOW_BRIDGE_WIDTH_M,
} from '../content/hazards';
import {
  computeProgressiveObstacleSpacingScale,
  GOLDEN_GLOW_TUNING,
  PROGRESSIVE_DIFFICULTY_TUNING,
  SKI_FEEL_TUNING,
  type ProgressiveDifficultyTuning,
} from '../content/gameplayTuning';
import { getPresentDef } from '../content/presents';
import {
  BASE_CHILD_SLOT_SPREAD_M,
  CHARACTER_SCALE_TUNING,
  resolveChildSlotSpreadMultiplier,
} from '../content/visibilityTuning';
import {
  resolveLandmarkWorldYaw,
  type DeliveryZoneDef,
  type HazardDef,
  type LandmarkColliderSpec,
  type LandmarkYawPolicy,
  type PlacementBand,
  type RampDef,
  type StageCreatureRule,
  type StageDeliveryRule,
  type StageRampRule,
  type StageSpawnRule,
  type VisualSpec,
} from '../content/types';
import {
  createMountainSampleOut,
  createPisteHeightOut,
  createSpineFrameOut,
  createSpineProjectionOut,
  DECK_SURFACE_PACKED,
  MACRO_SPINE_QUERY_PAD_M,
  SNOW_BRIDGE_APRON_LENGTH_M,
  SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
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
import type { EntityPools } from './entityPools';
import {
  AIR_DRAG_LINEAR,
  AIR_DRAG_QUADRATIC,
  computeRampLaunchPitchRad,
} from './skiPhysics';
import type { TrailSegment } from './trailSegment';
import {
  HALFPIPE_WEAVE_HALF_PERIOD_M,
  computeHalfpipeFraming,
  createHalfpipeFramingOut,
  type HalfpipeFramingOut,
} from './trailSpine';

export interface LayoutBakeResult {
  readonly deliveryZoneCount: number;
  readonly hazardCount: number;
  readonly presentCount: number;
  readonly maxDoublePresentPoints: number;
  readonly creatureCount: number;
  readonly rampCount: number;
  readonly slalomGateCount: number;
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
  ): void {
    outPositions.length = 0;

    const prevGap =
      segment.prevSegmentId !== null
        ? (this.endDeliveryGapBySegment.get(segment.prevSegmentId) ?? 35)
        : 35;

    const [baseMin, baseMax] = segment.stage.layout.deliveryCadenceM;
    const minCadence = Math.max(150, baseMin);
    const maxCadence = Math.min(220, baseMax);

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
        if (s >= bw.startS && s <= bw.endS) return bw;
      }
      return null;
    };
    const resolveUnblockedS = (s: number, lastS: number): number | null => {
      const bw = findBlockingWindow(s);
      if (bw === null) return s;
      const beforeS = bw.startS - 2;
      const afterS = bw.endS + 2;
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
            const jumpS = bw.endS + 2;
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

    this.endDeliveryGapBySegment.set(segment.id, Math.max(0, segment.length - lastPlacedS));
  }
}

interface RampWindow {
  readonly startS: number;
  readonly endS: number;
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
const MAX_ARC_STEPS = 160;
const AERIAL_PRESENT_MIN_CLEARANCE_M = 2.25;
const AERIAL_ARC_GENTLE = ['gift_uncommon', 'gift_classic', 'gift_uncommon'] as const;
const AERIAL_ARC_GENTLE_HIGH = ['gift_uncommon', 'gift_rare', 'gift_uncommon'] as const;
const AERIAL_ARC_STANDARD = ['gift_uncommon', 'gift_classic', 'gift_rare', 'gift_classic'] as const;
const AERIAL_ARC_STEEP = [
  'gift_classic',
  'gift_rare',
  'gift_deluxe',
  'gift_rare',
  'gift_classic',
] as const;
const HALFPIPE_BEAR_OFFSETS_M = [0, 8, -8, 15, -15, 22, -22] as const;

/**
 * Multi-track declarative layout engine baking placements once via trackToWorld(s, x)
 * into authoritative World Space (X, Y, Z) while enforcing safeX, post-brow, and fork runway invariants.
 */
export class LayoutEngine {
  private readonly pacing: PacingDirector;
  private readonly difficultyTuning: ProgressiveDifficultyTuning;
  private readonly gravityMps2: number;
  private readonly goldenGlowPointMultiplier: number;
  private rng: SeededRng;

  private readonly segmentOccupationGrid = new SpatialGrid<number>(12);
  private readonly scratchFrame: SpineFrameOut = createSpineFrameOut();
  private readonly scratchMountain: MountainSampleOut = createMountainSampleOut();
  private readonly scratchPiste: PisteHeightOut = createPisteHeightOut();
  private readonly halfpipeFramingScratch: HalfpipeFramingOut = createHalfpipeFramingOut();
  private readonly halfpipeCountsScratch = {
    hazardCount: 0,
    presentCount: 0,
    creatureCount: 0,
    slalomGateCount: 0,
  };
  private readonly overlapInfoScratch = {
    parentS: 0,
    parentD: 0,
    parentHw: 0,
    spurHw: 0,
  };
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
  ) {
    this.rng = new SeededRng(seed);
    this.pacing = pacing ?? new PacingDirector(seed);
    this.difficultyTuning = difficultyTuning;
    this.gravityMps2 = gravityMps2;
    this.goldenGlowPointMultiplier =
      Number.isFinite(goldenGlowPointMultiplier) && goldenGlowPointMultiplier > 0
        ? goldenGlowPointMultiplier
        : GOLDEN_GLOW_TUNING.pointMultiplier;
  }

  reset(seed: number | string): void {
    this.rng = new SeededRng(seed);
    this.pacing.reset(seed);
    this.segmentOccupationGrid.clear();
  }

  pruneSegment(segmentId: number): void {
    this.pacing.pruneSegment(segmentId);
  }

  bakeSegment(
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
    this.placedRampCount = 0;
    this.slalomClearanceCount = 0;
    this.registerGateUprightStructures(segment, pools, true);

    let deliveryZoneCount = 0;
    let hazardCount = 0;
    let presentCount = 0;
    let creatureCount = 0;
    let rampCount = 0;
    let slalomGateCount = 0;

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
      const maxDoublePresentPoints = this.computeBakedDoublePresentPoints(pools, startPresentIdx);
      segment.maxDoublePresentPoints = maxDoublePresentPoints;
      return {
        deliveryZoneCount,
        hazardCount,
        presentCount,
        maxDoublePresentPoints,
        creatureCount,
        rampCount,
        slalomGateCount,
      };
    }

    const minContentS = segment.fork.isForkChild ? 20 : 22;
    const maxHazardS = segment.fork.hasFork
      ? segment.fork.obstacleFreeStartS - 2
      : segment.length - 12;

    // 0. Optional Snow Bridge deck spanning the recessed gorge cutout
    if (segment.spine.pisteFeatureKind === 'snowBridge') {
      const s0 = segment.spine.featureStartS;
      const s1 = segment.spine.featureEndS;
      const offsetX = segment.spine.featureOffsetX;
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

      const bridgeIdx = pools.decks.add(
        SNOW_BRIDGE_DEF_ID,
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
        // Pure safe/fast bridge crossing: zero gifts on the snowBridge deck
        this.rampWindows.push({ startS: s0 - 18, endS: s1 + 18 });
      }

      if (segment.spine.featureWithJumpOption) {
        const steepDef = getRampDef('ski_ramp_steep');
        if (steepDef) {
          const rampS = s0 - 2.0;
          segment.sampleSpineFrame(rampS, this.scratchFrame);
          const jumpMag = Math.min(5.2, Math.max(3.6, this.scratchFrame.halfWidth - 4.2));
          const jumpX = offsetX <= 0 ? jumpMag : -jumpMag;
          const rampYaw = this.scratchFrame.yawRad;
          const rampPitch = this.scratchFrame.pitchRad;
          this.samplePlacementSurface(segment, rampS, jumpX, mountainField, false, segSpines);
          const rPosX = this.scratchPlacement.posX;
          const rPosY = this.scratchPlacement.posY;
          const rPosZ = this.scratchPlacement.posZ;
          const rIdx = pools.ramps.add(
            steepDef.id,
            segment.id,
            rPosX,
            rPosY,
            rPosZ,
            rampYaw,
            rampPitch,
            steepDef.width,
            steepDef.length,
            steepDef.height,
            steepDef.lipPitchBoostDeg,
          );
          if (rIdx >= 0) {
            rampCount++;
            // Integrate ballistic trajectory across the turquoise chasm and place a clean
            // 3-gift parabolic aerial arc (gift_rare -> gift_deluxe apex -> gift_rare, ~5.5 m apart).
            const rCosY = Math.cos(rampYaw);
            const rSinY = Math.sin(rampYaw);
            const rCosP = Math.cos(rampPitch);
            const rSinP = Math.sin(rampPitch);
            const fwdX = -rSinY;
            const fwdZ = -rCosY;
            const halfL = steepDef.length * 0.5;
            const pitchedHalfL = halfL * rCosP - steepDef.height * rSinP;
            const lipX = rPosX + fwdX * pitchedHalfL;
            const lipZ = rPosZ + fwdZ * pitchedHalfL;
            const lipY = rPosY + steepDef.height * rCosP + halfL * rSinP;

            const vLaunch = 24.0;
            const launchPitch = computeRampLaunchPitchRad(
              vLaunch,
              rampPitch,
              steepDef.height,
              steepDef.length,
              steepDef.lipPitchBoostDeg,
            );
            const cosLP = Math.cos(launchPitch);
            let vx = fwdX * vLaunch * cosLP;
            let vy = vLaunch * Math.sin(launchPitch);
            let vz = fwdZ * vLaunch * cosLP;
            let ax = lipX;
            let ay = lipY;
            let az = lipZ;
            const dt = 1 / 60;
            let stepCount = 0;
            for (let k = 0; k < 96 && k < MAX_ARC_STEPS; k++) {
              this.arcX[k] = ax;
              this.arcY[k] = ay;
              this.arcZ[k] = az;
              stepCount = k + 1;
              if (k > 10 && mountainField !== undefined) {
                const gy = mountainField.evaluateHeight(ax, az, segSpines);
                if (ay <= gy + 0.6) break;
              }
              vy -= this.gravityMps2 * dt;
              const airSpd = Math.hypot(vx, vy, vz);
              const airDrag = Math.exp(-(AIR_DRAG_LINEAR + AIR_DRAG_QUADRATIC * airSpd) * dt);
              vx *= airDrag;
              vy *= airDrag;
              vz *= airDrag;
              ax += vx * dt;
              ay += vy * dt;
              az += vz * dt;
            }
            if (stepCount >= 18) {
              const lastIdx = stepCount - 1;
              const midK = clamp(Math.round(0.46 * lastIdx), 4, lastIdx - 4);
              const targetSpacingM = 5.5;

              let prevK = midK;
              let distBack = 0;
              while (prevK > 2 && distBack < targetSpacingM) {
                const prev = prevK - 1;
                distBack += Math.hypot(
                  this.arcX[prevK]! - this.arcX[prev]!,
                  this.arcY[prevK]! - this.arcY[prev]!,
                  this.arcZ[prevK]! - this.arcZ[prev]!,
                );
                prevK = prev;
              }

              let nextK = midK;
              let distFwd = 0;
              while (nextK < lastIdx - 2 && distFwd < targetSpacingM) {
                const next = nextK + 1;
                distFwd += Math.hypot(
                  this.arcX[next]! - this.arcX[nextK]!,
                  this.arcY[next]! - this.arcY[nextK]!,
                  this.arcZ[next]! - this.arcZ[nextK]!,
                );
                nextK = next;
              }

              const arcIndices = [prevK, midK, nextK] as const;
              const arcGiftIds = ['gift_rare', 'gift_deluxe', 'gift_rare'] as const;
              for (let m = 0; m < 3; m++) {
                const k = arcIndices[m]!;
                const pIdx = pools.presents.add(
                  arcGiftIds[m]!,
                  segment.id,
                  this.arcX[k]!,
                  this.arcY[k]!,
                  this.arcZ[k]!,
                  segRng.nextRange(0, Math.PI * 2),
                  0,
                  1,
                  0,
                );
                if (pIdx >= 0) presentCount++;
              }
            }
          }
        }
      }
    }

    // 0b. Superpipe active choreography: coping pennants, tilted wall gates, wall-carve gift arcs,
    // center split boulders aligned with safeX weave, and floor-clamped patrolling bears.
    if (segment.spine.pisteFeatureKind === 'halfpipe') {
      const counts = this.halfpipeCountsScratch;
      counts.hazardCount = 0;
      counts.presentCount = 0;
      counts.creatureCount = 0;
      counts.slalomGateCount = 0;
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
    }

    // 1. Guaranteed Delivery Zones (+ SegmentLandmarkRequirement)
    this.pacing.planDeliveryPositions(segment, this.deliverySBuffer, this.rampWindows);
    for (let i = 0; i < this.deliverySBuffer.length; i++) {
      const s = this.deliverySBuffer[i]!;
      if (this.isInsideRampWindow(s)) continue;
      const rule = this.pickWeightedDeliveryRule(segment.stage.layout.deliveryZones, segRng);
      const def = rule ? getDeliveryZoneDef(rule.deliveryZoneId) : getDeliveryZoneDef('child_solo');
      if (!def) continue;

      if (this.placeDeliveryZone(segment, def, s, segRng, pools, mountainField, segSpines)) {
        deliveryZoneCount++;
      }
    }

    // 2. Explicit Playable Ski Ramps (weighted by stage difficulty)
    const rampRules = segment.stage.layout.ramps;
    const fallbackRampDef = getRampDef('ski_ramp_standard');
    if (((rampRules && rampRules.length > 0) || fallbackRampDef) && maxHazardS > minContentS + 40) {
      const rampSlotSpan = 75;
      for (let slotS = minContentS + 24; slotS < maxHazardS - 32; slotS += rampSlotSpan) {
        if (!segRng.nextBool(segment.stage.terrain.rampChance)) continue;
        const rampVariantRng = segRng.fork(`ramp_var_${segment.id}_${Math.round(slotS)}`);
        const rampRule =
          rampRules && rampRules.length > 0
            ? this.pickWeightedRampRule(rampRules, rampVariantRng)
            : undefined;
        const rampDef =
          (rampRule ? getRampDef(rampRule.rampId) : undefined) ?? fallbackRampDef;
        if (!rampDef) continue;

        const s = clamp(slotS + segRng.nextRange(-10, 10), minContentS + 10, maxHazardS - 30);
        const clearAfterM = rampDef.landingClearanceM ?? 28;
        if (this.overlapsRampWindow(s - 6, s + clearAfterM + 6)) continue;
        segment.sampleSpineFrame(s, this.scratchFrame);
        const safeX = segment.sampleSafeX(s);
        const x = clamp(
          safeX + segRng.nextRange(-3.2, 3.2),
          -(this.scratchFrame.halfWidth - 3.5),
          this.scratchFrame.halfWidth - 3.5,
        );
        if (Math.abs(x) < this.scratchFrame.dividerHalfWidth + 2.5) continue;
        if (
          segment.spine.pisteFeatureKind === 'splitShelf' &&
          s >= segment.spine.featureStartS - 6 &&
          s <= segment.spine.featureEndS + 6 &&
          Math.abs(x * segment.spine.featureHighSign) < 5.0
        ) {
          continue;
        }
        if (segment.spine.pisteFeatureKind === 'bankedBerm') {
          const k = this.scratchFrame.curvature;
          if (Math.abs(k) > 0.004 && x * (k >= 0 ? 1 : -1) > this.scratchFrame.halfWidth * 0.45) {
            continue;
          }
        }
        if (this.isInsideSpurMouth(segment, s, x, this.scratchFrame.halfWidth)) continue;
        if (segment.isNearCrestPocket(s)) continue;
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

    // 2b. Mid-trail Slalom Flag Gates (trigger 6s Golden Glow on clean passage)
    if (maxHazardS > minContentS + 32) {
      const gateSlotSpan = 58;
      const gateHalfWidth = 3.4;
      for (let slotS = minContentS + 18; slotS < maxHazardS - 18; slotS += gateSlotSpan) {
        const forceOpening = segment.startDistanceM === 0 && slalomGateCount === 0 && slotS >= 36;
        if (!segRng.nextBool(segment.stage.terrain.slalomGateChance) && !forceOpening) {
          continue;
        }
        const s = clamp(slotS + segRng.nextRange(-8, 8), minContentS + 8, maxHazardS - 14);
        if (this.isInsideRampWindow(s)) continue;
        if (this.overlapsDeliveryWindow(s - 12, s + 12)) continue;

        segment.sampleSpineFrame(s, this.scratchFrame);
        const hw = this.scratchFrame.halfWidth;
        const divHw = this.scratchFrame.dividerHalfWidth;
        if (divHw > 0.1 && hw - divHw < gateHalfWidth * 2 + 2.5) continue;

        const maxCenterX = hw - gateHalfWidth - 1.5;
        if (maxCenterX <= 0.5) continue;

        const safeX = segment.sampleSafeX(s);
        const sideSign = (slalomGateCount & 1) === 0 ? -1 : 1;
        let x = clamp(safeX + sideSign * segRng.nextRange(0.4, 2.2), -maxCenterX, maxCenterX);
        if (divHw > 0.1 && Math.abs(x) < divHw + gateHalfWidth + 1.0) {
          x = clamp(sideSign * (divHw + gateHalfWidth + 1.2), -maxCenterX, maxCenterX);
          if (Math.abs(x) < divHw + gateHalfWidth + 0.8) continue;
        }

        this.samplePlacementSurface(segment, s, x, mountainField, false, segSpines);
        const gx = this.scratchPlacement.posX;
        const gy = this.scratchPlacement.posY;
        const gz = this.scratchPlacement.posZ;
        if (this.segmentOccupationGrid.hasOverlap(gx, gz, gateHalfWidth + 1.5)) {
          continue;
        }

        const colorCode = slalomGateCount & 1;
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
          slalomGateCount++;
        }
      }
    }

    // 3. Static Hazards Track (enforcing safeX +/- 2.5m, post-brow, and 50m fork runway clearance)
    const isProg = segment.spine.progressiveDifficulty;
    const diffProg = isProg
      ? clamp(segment.startDistanceM / this.difficultyTuning.obstacleRampDistanceM, 0, 1)
      : 1.0;
    const obstacleSpacingScale =
      overrides !== null
        ? overrides.obstacleSpacingScale
        : computeProgressiveObstacleSpacingScale(
            segment.startDistanceM,
            isProg,
            this.difficultyTuning,
          );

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
        const baseSpacing = segRng.nextRange(rule.spacingM[0], rule.spacingM[1]) * obstacleSpacingScale;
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
        );
        hazardCount += placed;
        cursorS += Math.max(24, baseSpacing * Math.max(1, count * 0.65));
      }
    }

    // 4. Presents Track (onPath / slalom sequences & golden lines)
    const presentRules = segment.stage.layout.presents;
    if (presentRules.length > 0) {
      let cursorS = 24;
      const maxPresentS = segment.length - 18;
      while (cursorS < maxPresentS) {
        const rule = this.pickWeightedSpawnRule(presentRules, segRng);
        if (!rule) break;
        const presentDef = getPresentDef(rule.targetId);
        if (!presentDef) {
          cursorS += 28;
          continue;
        }
        const count = segRng.nextInt(rule.countRange[0], rule.countRange[1] + 1);
        const stepS = segRng.nextRange(rule.spacingM[0], rule.spacingM[1]);
        const laneDir = segRng.nextBool(0.5) ? 1 : -1;

        for (let i = 0; i < count; i++) {
          const s = cursorS + i * stepS;
          if (s >= maxPresentS) break;
          if (this.isInsideRampWindow(s)) continue;
          segment.sampleSpineFrame(s, this.scratchFrame);
          const hw = this.scratchFrame.halfWidth;
          const x = this.sampleBandX(
            segment,
            s,
            hw,
            this.scratchFrame.dividerHalfWidth,
            rule.band,
            laneDir,
            segRng,
          );
          const candX = this.scratchFrame.posX + x * this.scratchFrame.rightX;
          const candZ = this.scratchFrame.posZ + x * this.scratchFrame.rightZ;
          if (this.segmentOccupationGrid.hasOverlap(candX, candZ, 2.6)) {
            continue;
          }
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
        cursorS += count * stepS + segRng.nextRange(28, 46);
      }
    }

    // 4B. Floating Aerial Present Arcs along ballistic kicker trajectories
    for (let i = 0; i < this.placedRampCount; i++) {
      presentCount += this.placeRampAerialPresents(
        segment,
        this.placedRamps[i]!,
        segRng,
        pools,
        mountainField,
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
          if ((!isProg || overrides !== null || absDist >= 650) && !this.isInsideRampWindow(s)) {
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

    const maxDoublePresentPoints = this.computeBakedDoublePresentPoints(pools, startPresentIdx);
    segment.maxDoublePresentPoints = maxDoublePresentPoints;
    return {
      deliveryZoneCount,
      hazardCount,
      presentCount,
      maxDoublePresentPoints,
      creatureCount,
      rampCount,
      slalomGateCount,
    };
  }

  private computeBakedDoublePresentPoints(
    pools: EntityPools,
    startPresentIdx: number,
  ): number {
    let sum = 0;
    const endIdx = pools.presents.count;
    for (let i = startPresentIdx; i < endIdx; i++) {
      const defId = pools.presents.defIds[i];
      if (!defId) continue;
      const def = getPresentDef(defId);
      if (def) {
        sum += Math.round(def.basePoints * this.goldenGlowPointMultiplier);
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

    let hazardCount = 0;
    let presentCount = 0;
    let creatureCount = 0;
    let slalomGateCount = 0;

    const sideSign: -1 | 1 = spur.spine.sideSpurSideSign < 0 ? -1 : 1;

    // 1. Entrance beacon at parentStartS - 6 m on the spur-side edge of the parent trail
    spur.sampleSpineFrame(0, this.scratchFrame);
    const hasOverlapStart = spur.spine.sampleOverlapInfo(0, this.overlapInfoScratch);
    const parentStartHw = hasOverlapStart ? this.overlapInfoScratch.parentHw : 14.0;
    const f0Yaw = this.scratchFrame.yawRad;
    const f0FwdX = -Math.sin(f0Yaw);
    const f0FwdZ = -Math.cos(f0Yaw);
    const f0RightX = Math.cos(f0Yaw);
    const f0RightZ = -Math.sin(f0Yaw);

    const beaconBackM = 6.0;
    const beaconBaseX = this.scratchFrame.posX - f0FwdX * beaconBackM;
    const beaconBaseZ = this.scratchFrame.posZ - f0FwdZ * beaconBackM;
    const beaconEdgeX = sideSign * Math.max(4.0, parentStartHw - 2.4);
    const beaconWx = beaconBaseX + beaconEdgeX * f0RightX;
    const beaconWz = beaconBaseZ + beaconEdgeX * f0RightZ;
    const beaconWy = mountainField
      ? mountainField.evaluateHeight(beaconWx, beaconWz, segSpines)
      : this.scratchFrame.posY;
    const beaconYaw = f0Yaw - sideSign * 0.34;
    this.addSlalomGateWithPoleHeights(
      spur,
      pools,
      0,
      beaconEdgeX,
      beaconWx,
      beaconWy,
      beaconWz,
      beaconYaw,
      3.0,
      0,
      1,
      mountainField,
      segSpines,
    );

    // Directional trailhead wooden arrow lantern post on outer spur-side edge at parentStartS - 6 m
    // (yawPolicy='none' with yawRad = f0Yaw + sideSign * 0.45 aims the wooden arrow INTO the side spur
    // while setSideFacing(lm.x) overhangs the warm hanging lantern inward over the main trail).
    const lanternEdgeX = sideSign * (parentStartHw + 0.9);
    const lanternWx = beaconBaseX + lanternEdgeX * f0RightX;
    const lanternWz = beaconBaseZ + lanternEdgeX * f0RightZ;
    const lanternWy = mountainField
      ? mountainField.evaluateHeight(lanternWx, lanternWz, segSpines)
      : this.scratchFrame.posY;
    spur.addLandmarkRequirement({
      id: `spur_beacon_${spur.id}`,
      kind: 'deliveryLandmark',
      segmentId: spur.id,
      s: 0,
      x: lanternEdgeX,
      worldX: lanternWx,
      worldY: lanternWy,
      worldZ: lanternWz,
      yawRad: f0Yaw + sideSign * 0.45,
      clearanceRadius: 3.4,
      visual: {
        kind: 'procedural',
        preset: 'lantern',
        variant: 'trailhead',
        palette: ['#78350f', '#fbbf24', '#fef3c7'],
        scale: 1.0,
        outline: true,
      },
      yawPolicy: 'none',
      segmentSeed: spur.seed,
    });

    // Entry mouth framing pennant pair (s = 14 m) & rejoin exit pennant pair (s = length - 16 m)
    const entryMouthS = Math.min(14, spur.length * 0.15);
    spur.sampleSpineFrame(entryMouthS, this.scratchFrame);
    this.samplePlacementSurface(spur, entryMouthS, 0, mountainField, false, segSpines);
    this.addSlalomGateWithPoleHeights(
      spur,
      pools,
      entryMouthS,
      0,
      this.scratchPlacement.posX,
      this.scratchPlacement.posY,
      this.scratchPlacement.posZ,
      this.scratchFrame.yawRad,
      Math.min(4.2, this.scratchFrame.halfWidth * 0.52),
      1,
      1,
      mountainField,
      segSpines,
    );

    const exitMouthS = Math.max(entryMouthS + 20, spur.length - 16);
    spur.sampleSpineFrame(exitMouthS, this.scratchFrame);
    this.samplePlacementSurface(spur, exitMouthS, 0, mountainField, false, segSpines);
    this.addSlalomGateWithPoleHeights(
      spur,
      pools,
      exitMouthS,
      0,
      this.scratchPlacement.posX,
      this.scratchPlacement.posY,
      this.scratchPlacement.posZ,
      this.scratchFrame.yawRad,
      Math.min(4.2, this.scratchFrame.halfWidth * 0.52),
      0,
      1,
      mountainField,
      segSpines,
    );

    // 3 curved entry breadcrumb gifts beckoning skiers from the beacon into the spur mouth
    const crumbSs = [7, 15, 23];
    for (let i = 0; i < crumbSs.length; i++) {
      const cs = crumbSs[i]!;
      if (cs >= spur.length - 20) break;
      spur.sampleSpineFrame(cs, this.scratchFrame);
      this.samplePlacementSurface(spur, cs, 0, mountainField, true, segSpines);
      const pIdx = pools.presents.add(
        i === 1 ? 'gift_classic' : 'gift_uncommon',
        spur.id,
        this.scratchPlacement.posX,
        this.scratchPlacement.posY,
        this.scratchPlacement.posZ,
        spurRng.nextRange(0, Math.PI * 2),
        this.scratchPlacement.normalX,
        this.scratchPlacement.normalY,
        this.scratchPlacement.normalZ,
      );
      if (pIdx >= 0) presentCount++;
    }

    // 2. Distinct pine-tree island separating main trail and spur where gap >= 4.5 m
    let parentSpine: SpineView | null = null;
    if (segSpines !== undefined && spur.parentSegmentId !== null) {
      for (let i = 0; i < segSpines.length; i++) {
        if (segSpines[i]!.id === spur.parentSegmentId) {
          parentSpine = segSpines[i]!;
          break;
        }
      }
    }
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

    // 3. Theme-specific choreography reusing Wave 2 helpers
    const theme = spur.spurTheme ?? 'powderGully';
    if (theme === 'treeHalfpipe') {
      const counts = this.halfpipeCountsScratch;
      counts.hazardCount = 0;
      counts.presentCount = 0;
      counts.creatureCount = 0;
      counts.slalomGateCount = 0;
      this.populateHalfpipeFeatures(
        spur,
        spurRng,
        pools,
        mountainField,
        segSpines,
        spur.spine.difficultyOverrides,
        counts,
      );
      hazardCount += counts.hazardCount;
      presentCount += counts.presentCount;
      creatureCount += counts.creatureCount;
      slalomGateCount += counts.slalomGateCount;
    } else if (theme === 'powderGully') {
      const gullyStart = spur.spine.spurReliefStartS;
      const gullyEnd = spur.spine.spurReliefEndS;
      const gullySpan = gullyEnd - gullyStart;
      // 3-5 slalom flag gates weaving cleanly through the long sunken powder bowl (zero boulders!)
      const gateCount = clamp(Math.round(gullySpan / 46), 2, 5);
      const gateHalfW = 3.2;
      for (let g = 0; g < gateCount; g++) {
        const u = (g + 0.5) / gateCount;
        const gs = clamp(gullyStart + u * gullySpan, gullyStart + 10, gullyEnd - 10);
        spur.sampleSpineFrame(gs, this.scratchFrame);
        const maxCx = Math.max(0.5, this.scratchFrame.halfWidth - gateHalfW - 1.2);
        const weaveShift = ((g & 1) === 0 ? -1 : 1) * Math.min(1.6, maxCx * 0.45);
        const gxLat = clamp(spur.sampleSafeX(gs) + weaveShift, -maxCx, maxCx);
        this.samplePlacementSurface(spur, gs, gxLat, mountainField, false, segSpines);
        const idx = this.addSlalomGateWithPoleHeights(
          spur,
          pools,
          gs,
          gxLat,
          this.scratchPlacement.posX,
          this.scratchPlacement.posY,
          this.scratchPlacement.posZ,
          this.scratchFrame.yawRad,
          gateHalfW,
          g & 1,
          0,
          mountainField,
          segSpines,
        );
        if (idx >= 0) slalomGateCount++;
      }

      // Rich rare/deluxe glowing present ribbon weaving through the undulating powder bowl
      const giftOrder = ['gift_rare', 'gift_classic', 'gift_deluxe', 'gift_rare', 'gift_classic'] as const;
      let ribbonIdx = 0;
      for (let gs = gullyStart + 8; gs <= gullyEnd - 8; gs += 11.5) {
        spur.sampleSpineFrame(gs, this.scratchFrame);
        const ribbonWeave = Math.sin((gs - gullyStart) * 0.055) * 1.85;
        const xLat = clamp(
          spur.sampleSafeX(gs) + ribbonWeave,
          -(this.scratchFrame.halfWidth - 2.0),
          this.scratchFrame.halfWidth - 2.0,
        );
        this.samplePlacementSurface(spur, gs, xLat, mountainField, true, segSpines);
        const pIdx = pools.presents.add(
          giftOrder[ribbonIdx % giftOrder.length]!,
          spur.id,
          this.scratchPlacement.posX,
          this.scratchPlacement.posY,
          this.scratchPlacement.posZ,
          spurRng.nextRange(0, Math.PI * 2),
          this.scratchPlacement.normalX,
          this.scratchPlacement.normalY,
          this.scratchPlacement.normalZ,
        );
        if (pIdx >= 0) presentCount++;
        ribbonIdx++;
      }
    }

    const maxDoublePresentPoints = this.computeBakedDoublePresentPoints(pools, startPresentIdx);
    spur.maxDoublePresentPoints = maxDoublePresentPoints;
    return {
      deliveryZoneCount: 0,
      hazardCount,
      presentCount,
      maxDoublePresentPoints,
      creatureCount,
      rampCount: 0,
      slalomGateCount,
    };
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
    },
  ): void {
    const sStart = segment.spine.featureStartS;
    const sEnd = segment.spine.featureEndS;
    const rampM = segment.spine.getHalfpipeEnvelopeRampM();
    this.rampWindows.push({ startS: sStart - 6, endS: sEnd + 6 });

    const fullStartS = sStart + rampM;
    const fullEndS = sEnd - rampM;
    if (fullEndS <= fullStartS + 12) return;

    // 1. 3D Coping Marker Pennant Pairs (markerStyle = 1, wider-spaced ~24-28 m along wall apexes)
    let pennantIdx = 0;
    const pennantPad = segment.isSideSpur ? 14 : 18;
    const pennantStep = segment.isSideSpur ? 26.0 : 24.0;
    for (let s = sStart + pennantPad; s <= sEnd - (pennantPad - 2); s += pennantStep) {
      segment.sampleSpineFrame(s, this.scratchFrame);
      const framing = computeHalfpipeFraming(
        this.scratchFrame.halfWidth,
        this.halfpipeFramingScratch,
      );
      const pennantHalfW = framing.pipeOuterX + 0.45;
      this.samplePlacementSurface(segment, s, 0, mountainField, false, segSpines);
      this.addSlalomGateWithPoleHeights(
        segment,
        pools,
        s,
        0,
        this.scratchPlacement.posX,
        this.scratchPlacement.posY,
        this.scratchPlacement.posZ,
        this.scratchFrame.yawRad,
        pennantHalfW,
        pennantIdx & 1,
        1,
        mountainField,
        segSpines,
      );
      pennantIdx++;
    }

    // 2. 1-3 Tilted Mid-Wall Superpipe Slalom Gates (markerStyle = 0, halfWidth = 2.6 m)
    const fullSpan = fullEndS - fullStartS;
    const wallGateHalfW = 2.6;
    const wallGateMaxCount = segment.isSideSpur
      ? clamp(Math.floor(fullSpan / 58), 1, 3)
      : fullSpan >= 68
        ? 2
        : 1;
    const gateMinS = Math.min(fullStartS + 14, 0.5 * (fullStartS + fullEndS));
    const gateMaxS = Math.max(gateMinS, fullEndS - 12);
    for (let g = 0; g < wallGateMaxCount; g++) {
      const gateS = segment.isSideSpur
        ? clamp(
            lerp(gateMinS, gateMaxS, (g + 0.5) / wallGateMaxCount),
            gateMinS,
            gateMaxS,
          )
        : g === 0
          ? clamp(sStart + 43, gateMinS, gateMaxS)
          : clamp(sStart + 74.5, Math.min(fullStartS + 44, gateMaxS), gateMaxS);
      const wallSign = (g & 1) === 0 ? 1 : -1;
      segment.sampleSpineFrame(gateS, this.scratchFrame);
      const framing = computeHalfpipeFraming(
        this.scratchFrame.halfWidth,
        this.halfpipeFramingScratch,
      );
      const gateOffset = clamp(
        framing.floorHalfW + framing.wallRun * 0.56,
        framing.floorHalfW + 1.1,
        framing.pipeOuterX - wallGateHalfW - 0.35,
      );
      const gateX = wallSign * gateOffset;
      this.samplePlacementSurface(segment, gateS, gateX, mountainField, false, segSpines);
      const gx = this.scratchPlacement.posX;
      const gy = this.scratchPlacement.posY;
      const gz = this.scratchPlacement.posZ;
      const idx = this.addSlalomGateWithPoleHeights(
        segment,
        pools,
        gateS,
        gateX,
        gx,
        gy,
        gz,
        this.scratchFrame.yawRad,
        wallGateHalfW,
        g & 1,
        0,
        mountainField,
        segSpines,
      );
      if (idx >= 0) {
        const poleRightX = Math.cos(this.scratchFrame.yawRad);
        const poleRightZ = -Math.sin(this.scratchFrame.yawRad);
        this.segmentOccupationGrid.insert(
          idx,
          gx - poleRightX * wallGateHalfW,
          gz - poleRightZ * wallGateHalfW,
          1.6,
        );
        this.segmentOccupationGrid.insert(
          idx,
          gx + poleRightX * wallGateHalfW,
          gz + poleRightZ * wallGateHalfW,
          1.6,
        );
        if (this.slalomClearanceCount < MAX_PLACED_SLALOM_PER_SEG) {
          const c = this.slalomClearanceCount++;
          this.slalomClearX[c] = gx;
          this.slalomClearZ[c] = gz;
          this.slalomClearR[c] = wallGateHalfW + 2.0;
        }
        out.slalomGateCount++;
      }
    }

    // 3. Curved 4-Gift Wall-Carve Arcs (5-7 alternating arcs on long SideSpur pipes) + Coping Air Bonuses
    const arcSpanS = segment.isSideSpur ? 18 : 21;
    const placeWallCarveArc = (arcIdx: number, arcCenterS: number): void => {
      const wallSign = (arcIdx & 1) === 0 ? 1 : -1;
      for (let k = 0; k < 4; k++) {
        const u = k / 3;
        const sGift = clamp(
          arcCenterS + (u - 0.5) * arcSpanS,
          sStart + (segment.isSideSpur ? 14 : 24),
          sEnd - 14,
        );
        segment.sampleSpineFrame(sGift, this.scratchFrame);
        const framing = computeHalfpipeFraming(
          this.scratchFrame.halfWidth,
          this.halfpipeFramingScratch,
        );
        const xGift =
          wallSign *
          (framing.floorHalfW + framing.wallRun * (0.34 + 0.52 * Math.sin(Math.PI * u)));
        this.samplePlacementSurface(segment, sGift, xGift, mountainField, true, segSpines);
        const presentId = k === 1 || k === 2 ? 'gift_classic' : 'gift_uncommon';
        const pIdx = pools.presents.add(
          presentId,
          segment.id,
          this.scratchPlacement.posX,
          this.scratchPlacement.posY,
          this.scratchPlacement.posZ,
          segRng.nextRange(0, Math.PI * 2),
          this.scratchPlacement.normalX,
          this.scratchPlacement.normalY,
          this.scratchPlacement.normalZ,
        );
        if (pIdx >= 0) out.presentCount++;
      }

      if ((arcIdx & 1) === 0) {
        const sApex = clamp(
          arcCenterS,
          sStart + (segment.isSideSpur ? 14 : 24),
          sEnd - 16,
        );
        segment.sampleSpineFrame(sApex, this.scratchFrame);
        const framing = computeHalfpipeFraming(
          this.scratchFrame.halfWidth,
          this.halfpipeFramingScratch,
        );
        const xApex = wallSign * (framing.pipeOuterX - 0.35);
        this.samplePlacementSurface(segment, sApex, xApex, mountainField, false, segSpines);
        const bonusId = ((arcIdx >> 1) & 1) === 0 ? 'gift_rare' : 'gift_deluxe';
        const bIdx = pools.presents.add(
          bonusId,
          segment.id,
          this.scratchPlacement.posX,
          this.scratchPlacement.posY + 1.65,
          this.scratchPlacement.posZ,
          segRng.nextRange(0, Math.PI * 2),
          0,
          1,
          0,
        );
        if (bIdx >= 0) out.presentCount++;
      }
    };

    if (segment.isSideSpur && fullSpan >= 100) {
      const targetArcs = clamp(Math.round(fullSpan / 32), 5, 7);
      const firstArcS = fullStartS + 10;
      const lastArcS = fullEndS - 10;
      for (let a = 0; a < targetArcs; a++) {
        const u = targetArcs > 1 ? a / (targetArcs - 1) : 0.5;
        const centerS = clamp(
          lerp(firstArcS, lastArcS, u) + segRng.nextRange(-2.2, 2.2),
          firstArcS,
          lastArcS,
        );
        placeWallCarveArc(a, centerS);
      }
    } else {
      let arcIdx = 0;
      let arcCenterS = segment.isSideSpur ? fullStartS + 6 : sStart + 38;
      const arcStepMin = segment.isSideSpur ? 26 : 36;
      const arcStepMax = segment.isSideSpur ? 32 : 44;
      while (arcCenterS <= fullEndS) {
        placeWallCarveArc(arcIdx, arcCenterS);
        arcIdx++;
        arcCenterS += segRng.nextRange(arcStepMin, arcStepMax);
      }
    }

    // 4. Center-Floor Split Boulders aligned with alternating wall-weaving safeX(s)
    // (boulder_large/boulder_small on wide >= 11 m pipes; boulder_small only on narrow treeHalfpipe spurs)
    const largeBoulderDef = getHazardDef('boulder_large');
    const smallBoulderDef = getHazardDef('boulder_small');
    if (smallBoulderDef) {
      let stationIdx = 0;
      const firstBoulderS = segment.isSideSpur ? fullStartS + 14 : sStart + 50;
      const minScanS = segment.isSideSpur ? fullStartS + 8 : sStart + 44;
      for (
        let sNominal = firstBoulderS;
        sNominal <= fullEndS - 10;
        sNominal += HALFPIPE_WEAVE_HALF_PERIOD_M
      ) {
        let bestS = clamp(sNominal, minScanS, Math.max(minScanS, fullEndS - 10));
        let bestAbsSafeX = Math.abs(segment.sampleSafeX(bestS));
        const scanStart = Math.max(minScanS, sNominal - 6);
        const scanEnd = Math.min(fullEndS - 10, sNominal + 8);
        for (let sCand = scanStart; sCand <= scanEnd; sCand += 2) {
          const absSafeX = Math.abs(segment.sampleSafeX(sCand));
          if (absSafeX > bestAbsSafeX) {
            bestAbsSafeX = absSafeX;
            bestS = sCand;
          }
        }

        segment.sampleSpineFrame(bestS, this.scratchFrame);
        const hw = this.scratchFrame.halfWidth;
        const useLarge =
          !segment.isSideSpur &&
          hw >= 11 &&
          (stationIdx & 1) === 0 &&
          largeBoulderDef !== undefined &&
          bestAbsSafeX >= 2.5 + largeBoulderDef.collider.radius;
        const boulderDef = useLarge ? largeBoulderDef : smallBoulderDef;
        if (bestAbsSafeX < 2.5 + boulderDef.collider.radius) {
          stationIdx++;
          continue;
        }

        this.samplePlacementSurface(segment, bestS, 0, mountainField, true, segSpines);
        const bx = this.scratchPlacement.posX;
        const bz = this.scratchPlacement.posZ;
        if (
          !this.segmentOccupationGrid.hasOverlap(bx, bz, boulderDef.collider.radius + 2.4) &&
          !this.isInsideSlalomClearance(bx, bz, boulderDef.collider.radius + 1.5)
        ) {
          const scale =
            boulderDef.visual.kind === 'procedural' && boulderDef.visual.scale !== undefined
              ? boulderDef.visual.scale
              : 1.0;
          const hIdx = pools.hazards.add(
            boulderDef.id,
            segment.id,
            bx,
            this.scratchPlacement.posY,
            bz,
            this.scratchPlacement.normalX,
            this.scratchPlacement.normalY,
            this.scratchPlacement.normalZ,
            this.scratchFrame.yawRad + segRng.nextRange(-0.8, 0.8),
            scale * segRng.nextRange(0.94, 1.06),
            boulderDef.collider.radius,
            boulderDef.collider.height,
            boulderDef.lethal,
          );
          if (hIdx >= 0) {
            this.segmentOccupationGrid.insert(hIdx, bx, bz, boulderDef.collider.radius + 1.8);
            out.hazardCount++;
          }
        }
        stationIdx++;
      }
    }

    // 5. 1-2 Floor-Clamped Patrolling Bears (patrolHalfWidth = floorHalfW + 1.1) inside halfpipe troughs
    const bearDef = getCreatureDef('bear_patrol');
    if ((overrides === null || overrides.creaturesEnabled) && bearDef) {
      const bearMaxCount = segment.isSideSpur
        ? fullSpan >= 105
          ? 2
          : 1
        : fullSpan >= 76
          ? 2
          : 1;
      const bearMinS = fullStartS + (segment.isSideSpur ? 18 : 16);
      const bearMaxS = Math.max(bearMinS, fullEndS - (segment.isSideSpur ? 14 : 6));
      for (let b = 0; b < bearMaxCount; b++) {
        const nominalS = segment.isSideSpur
          ? clamp(
              lerp(fullStartS + 26, fullEndS - 18, bearMaxCount === 1 ? 0.5 : b === 0 ? 0.36 : 0.68),
              bearMinS,
              bearMaxS,
            )
          : b === 0
            ? clamp(sStart + 65, bearMinS, fullEndS - 10)
            : clamp(sStart + 106, fullStartS + 56, bearMaxS);
        const startSide = (b & 1) === 0 ? -1 : 1;
        const maxAttempts = segment.isSideSpur ? HALFPIPE_BEAR_OFFSETS_M.length : 1;
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          const bearS = clamp(nominalS + HALFPIPE_BEAR_OFFSETS_M[attempt]!, bearMinS, bearMaxS);
          segment.sampleSpineFrame(bearS, this.scratchFrame);
          const framing = computeHalfpipeFraming(
            this.scratchFrame.halfWidth,
            this.halfpipeFramingScratch,
          );
          const patrolHalfW = framing.floorHalfW + 1.1;
          const bearX = startSide * framing.floorHalfW * 0.55;
          this.samplePlacementSurface(segment, bearS, bearX, mountainField, true, segSpines);
          const cx = this.scratchPlacement.posX;
          const cz = this.scratchPlacement.posZ;
          if (
            !this.segmentOccupationGrid.hasOverlap(cx, cz, 4.5) &&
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
              bearS,
              patrolDir,
              patrolHalfW,
            );
            if (cIdx >= 0) {
              this.segmentOccupationGrid.insert(cIdx, cx, cz, 4.0);
              out.creatureCount++;
            }
            break;
          }
        }
      }
    }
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
    const safeX = segment.sampleSafeX(s);
    let side: 1 | -1 = safeX >= 0 ? -1 : 1;
    if (segment.sideSpurs.length > 0) {
      for (let i = 0; i < segment.sideSpurs.length; i++) {
        const spur = segment.sideSpurs[i]!;
        if (
          spur.spine.sideSpurSideSign === side &&
          s >= spur.parentStartS - 28 &&
          s <= spur.parentEndS + 28
        ) {
          side = side === 1 ? -1 : 1;
          break;
        }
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
  ): number {
    let placed = 0;
    const baseSide = rng.nextBool(0.5) ? 1 : -1;

    for (let i = 0; i < count; i++) {
      const s = startS + i * (rule.pattern === 'gate' ? spacing * 0.4 : spacing * 0.65);
      if (s >= maxS) break;
      if (this.isInsideRampWindow(s) || (hazardDef.lethal && segment.isNearCrestPocket(s))) {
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
      if (
        segment.spine.pisteFeatureKind === 'splitShelf' &&
        s >= segment.spine.featureStartS - 4 &&
        s <= segment.spine.featureEndS + 4 &&
        Math.abs(x * segment.spine.featureHighSign) < 5.0
      ) {
        continue;
      }
      if (segment.spine.pisteFeatureKind === 'bankedBerm') {
        const k = this.scratchFrame.curvature;
        if (Math.abs(k) > 0.004 && x * (k >= 0 ? 1 : -1) > hw * 0.45) {
          continue;
        }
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
    const pitchedHalfL = halfL * cosP - rampDef.height * sinP;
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
      rampDef.id === 'ski_ramp_steep'
        ? AERIAL_ARC_STEEP
        : rampDef.id === 'ski_ramp_gentle'
          ? avgPitchDeg >= 22
            ? AERIAL_ARC_GENTLE_HIGH
            : AERIAL_ARC_GENTLE
          : AERIAL_ARC_STANDARD;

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

      const addedIdx = pools.presents.add(
        tiers[i]!,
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

  private isInsideSpurMouth(segment: TrailSegment, s: number, x: number, hw: number): boolean {
    const spurs = segment.sideSpurs;
    if (spurs.length === 0) return false;
    for (let i = 0; i < spurs.length; i++) {
      const spur = spurs[i]!;
      const side = spur.spine.sideSpurSideSign;
      if (side === 0 || x * side < hw * 0.25) continue;
      if (
        (s >= spur.parentStartS - 14 && s <= spur.parentStartS + 34) ||
        (s >= spur.parentEndS - 34 && s <= spur.parentEndS + 14)
      ) {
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

  private overlapsDeliveryWindow(startS: number, endS: number): boolean {
    for (let i = 0; i < this.deliverySBuffer.length; i++) {
      const ds = this.deliverySBuffer[i]!;
      if (ds >= startS && ds <= endS) return true;
    }
    return false;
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

  private isInsideSlalomClearance(wx: number, wz: number, extraRadius: number): boolean {
    for (let i = 0; i < this.slalomClearanceCount; i++) {
      const dx = wx - this.slalomClearX[i]!;
      const dz = wz - this.slalomClearZ[i]!;
      const r = this.slalomClearR[i]! + extraRadius;
      if (dx * dx + dz * dz <= r * r) return true;
    }
    return false;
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
