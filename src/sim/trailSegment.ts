import {
  CHAPTER_START_GATE_S,
  GOAL_CHOICE_GATE_HALF_WIDTH_M,
  GOAL_FINISH_ARCH_S,
  GOAL_FINISH_SIGN_ID,
  getChapterSignId,
  resolveGoalChoiceSignId,
} from '../content/campaignLevels';
import {
  generateGoalVillageLayout,
  resolveGoalStageTheme,
  type GoalStageThemeId,
  type GoalVillageLayout,
} from '../content/goalVillage';
import { clamp, lerp, smootherstep, smoothstep } from '../core/math';
import { SeededRng } from '../core/rng';
import type { ProgressiveDifficultyTuning } from '../content/gameplayTuning';
import type { ForkDifficultyRole } from '../content/stageDifficulty';
import type { GoalGateChoice, LevelDifficultyModifiers } from '../content/campaignLevels';
import type {
  ForkContractInfo,
  LandscapeProfile,
  MacroFeatureKind,
  PisteSurfaceType,
  SideSpurTheme,
  StageDef,
  VisualSpec,
} from '../content/types';
import {
  createPisteHeightOut,
  createSpineFrameOut,
  type CampaignTreeConfig,
  type ChunkRangeOut,
  type PisteHeightOut,
  type RibbonPointOut,
  type SegmentForkMeta,
  type SegmentLandmarkRequirement,
  type SpineCorridorSideView,
  type SpineCrevasseCutoutView,
  type SpineFrameOut,
  type SpineMacroNodesView,
  type SpineProjectionOut,
  type SpineView,
  type TerrainSegmentView,
  type TrailSlotRole,
} from './contracts';
import type {
  PlannedMicroSetpiece,
  SegmentPacingPlan,
  SegmentRhythmPlan,
} from './segmentPacing';
import {
  HALFPIPE_ENVELOPE_RAMP_M,
  HALFPIPE_WEAVE_HALF_PERIOD_M,
  INNER_WALL_RAMP_LENGTH_M,
  MAX_CURVATURE_RIBBON_RATIO,
  POLYLINE_SPACING_M,
  SEAM_NOSE_RADIUS_M,
  SPINE_LUT_STEP_M,
  TrailSpine,
  computeHalfpipeCadence,
  computeHalfpipeFraming,
  computeHalfpipeWeavePath,
  computeSideSpurWeavePath,
  createHalfpipeCadenceOut,
  createHalfpipeFramingOut,
  createHalfpipeWeavePathOut,
  createSideSpurWeavePathOut,
  evaluateHalfpipeWeaveX,
  evaluateSideSpurWeaveX,
  mapRibbonUtoX,
  type CustomSpinePolyline,
  type HalfpipeCadenceOut,
  type HalfpipeFramingOut,
  type HalfpipeWeavePathOut,
  type IslandDividerConfig,
  type NarrowPinchSpan,
  type StageRolledTerrainFeature,
} from './trailSpine';

export {
  HALFPIPE_ENVELOPE_RAMP_M,
  HALFPIPE_WEAVE_HALF_PERIOD_M,
  INNER_WALL_RAMP_LENGTH_M,
  MAX_CURVATURE_RIBBON_RATIO,
  POLYLINE_SPACING_M,
  SEAM_NOSE_RADIUS_M,
  SPINE_LUT_STEP_M,
  computeHalfpipeCadence,
  computeHalfpipeFraming,
  computeHalfpipeWeavePath,
  computeSideSpurWeavePath,
  createHalfpipeCadenceOut,
  createHalfpipeFramingOut,
  createHalfpipeWeavePathOut,
  createSideSpurWeavePathOut,
  evaluateHalfpipeWeaveX,
  evaluateSideSpurWeaveX,
  mapRibbonUtoX,
  type HalfpipeCadenceOut,
  type HalfpipeFramingOut,
  type HalfpipeWeavePathOut,
  type IslandDividerConfig,
};

export const DEFAULT_CHUNK_LENGTH_M = 35;
export const SAFE_PATH_STEP_M = 2.0;
export const FORK_RUNWAY_OBSTACLE_FREE_M = 50;

export interface SurfacePatch {
  readonly s: number;
  readonly x: number;
  readonly radiusS: number;
  readonly radiusX: number;
  readonly surfaceType: PisteSurfaceType;
}

const CHAPTER_GATE_VISUAL: VisualSpec = {
  kind: 'procedural',
  preset: 'arch',
  palette: ['#78350f', '#fbbf24', '#fef3c7'],
  scale: 1.0,
  variant: 'chapter_gate',
  outline: true,
};

export function createLevelEntryChapterGateLandmark(
  spine: TrailSpine,
  frameScratch?: SpineFrameOut,
  pisteScratch?: PisteHeightOut,
): SegmentLandmarkRequirement | null {
  if (!spine.isLevelEntry) {
    return null;
  }
  const frame = frameScratch ?? createSpineFrameOut();
  const piste = pisteScratch ?? createPisteHeightOut();

  if (spine.goalBranchChoice !== null) {
    const isFinaleEndless =
      spine.goalBranchChoice === 'next' && spine.branchCampaignTree === null;
    const signId = resolveGoalChoiceSignId(spine.goalBranchChoice, isFinaleEndless);
    spine.sampleSpineFrame(0, frame);
    spine.evaluatePisteHeight(0, 0, piste);
    return {
      id: `chapter_gate_${spine.id}`,
      kind: 'forkArch',
      segmentId: spine.id,
      s: 0,
      x: 0,
      worldX: frame.posX,
      worldY: piste.heightY,
      worldZ: frame.posZ,
      yawRad: frame.yawRad,
      clearanceRadius: 4.5,
      visual: CHAPTER_GATE_VISUAL,
      segmentSeed: spine.seed,
      badgeStageId: signId,
      gateHalfWidth: GOAL_CHOICE_GATE_HALF_WIDTH_M,
    };
  }

  if (spine.branchCampaignTree !== null) {
    const gateS = Math.min(CHAPTER_START_GATE_S, spine.length * 0.5);
    const signId = getChapterSignId(spine.branchCampaignTree.levelNumber);
    spine.sampleSpineFrame(gateS, frame);
    spine.evaluatePisteHeight(gateS, 0, piste);
    return {
      id: `chapter_gate_${spine.id}`,
      kind: 'forkArch',
      segmentId: spine.id,
      s: gateS,
      x: 0,
      worldX: frame.posX,
      worldY: piste.heightY,
      worldZ: frame.posZ,
      yawRad: frame.yawRad,
      clearanceRadius: 5.0,
      visual: CHAPTER_GATE_VISUAL,
      segmentSeed: spine.seed,
      badgeStageId: signId,
      gateHalfWidth: clamp(frame.halfWidth, 9.0, 16.0),
    };
  }

  return null;
}

export const BASE_CREST_POCKET_LENGTH_M = 26;
export const CREST_POCKET_LEAD_SEC = 0.90;
export const SHARP_CREST_BROW_START_RAD_PER_M = 0.012;
export const SHARP_CREST_BROW_FULL_RAD_PER_M = 0.0165;

/**
 * Scales the post-brow blind-pocket lethal-hazard exclusion window for the target band courier
 * speed (26 m on Badger / Endless, 28 m Gnome, 32 m Fox, 39 m Jackalope).
 */
export function computeCrestPocketLengthM(maxSkierSpeedMps: number): number {
  if (!Number.isFinite(maxSkierSpeedMps) || maxSkierSpeedMps <= 0) {
    return BASE_CREST_POCKET_LENGTH_M;
  }
  return Math.max(
    BASE_CREST_POCKET_LENGTH_M,
    Math.ceil(maxSkierSpeedMps * CREST_POCKET_LEAD_SEC),
  );
}

/**
 * Grades a single crest brow's blind-pocket clearance smoothly from `BASE_CREST_POCKET_LENGTH_M`
 * on mild rollers (`|dropSlope| <= 0.012`) up to `maxPocketLengthM` on sharp brows (`>= 0.0165`).
 */
export function computeBrowPocketLengthM(
  dropSlopeRadPerM: number,
  maxPocketLengthM: number,
): number {
  const base = BASE_CREST_POCKET_LENGTH_M;
  const maxLen = Number.isFinite(maxPocketLengthM) ? Math.max(base, maxPocketLengthM) : base;
  if (maxLen <= base || !Number.isFinite(dropSlopeRadPerM)) return base;
  const severity = smoothstep(
    SHARP_CREST_BROW_START_RAD_PER_M,
    SHARP_CREST_BROW_FULL_RAD_PER_M,
    -dropSlopeRadPerM,
  );
  return lerp(base, maxLen, severity);
}

export interface TrailSegmentConfig {
  readonly id: number;
  readonly slot: TrailSlotRole;
  readonly stage: StageDef;
  readonly seed: number;
  readonly length: number;
  readonly startPosX: number;
  readonly startPosY: number;
  readonly startPosZ: number;
  readonly startYawRad: number;
  readonly startPitchRad: number;
  readonly startHalfWidth: number;
  readonly endHalfWidth: number;
  readonly prevSegmentId: number | null;
  readonly hasFork: boolean;
  readonly leftStageId: string | null;
  readonly rightStageId: string | null;
  readonly leftContract?: ForkContractInfo | null;
  readonly rightContract?: ForkContractInfo | null;
  readonly leftDifficultyRole?: ForkDifficultyRole;
  readonly rightDifficultyRole?: ForkDifficultyRole;
  readonly pacingPlan?: SegmentPacingPlan;
  readonly isForkChild: boolean;
  readonly forkSide: 'none' | 'left' | 'center' | 'right';
  readonly seamWorldX: number;
  readonly seamWorldY: number;
  readonly seamWorldZ: number;
  readonly seamYawRad: number;
  readonly initialSafeX?: number;
  readonly allowIslandDivider?: boolean;
  readonly hasUpstreamParent?: boolean;
  readonly parentId?: number | null;
  readonly startDistanceM?: number;
  readonly progressiveDifficulty?: boolean;
  readonly difficultyTuning?: ProgressiveDifficultyTuning;
  readonly avoidSpines?: readonly TrailSpine[];
  readonly treeDepth?: number;
  readonly isGoalStage?: boolean;
  readonly isFinaleGoalStage?: boolean;
  readonly isLevelEntry?: boolean;
  readonly goalBranchChoice?: GoalGateChoice | null;
  readonly branchCampaignTree?: CampaignTreeConfig | null;
  readonly branchProgressiveDifficulty?: boolean;
  readonly difficultyOverrides?: LevelDifficultyModifiers | null;
  readonly stageTerrainFeature?: StageRolledTerrainFeature | null;
  readonly customPolyline?: CustomSpinePolyline;
  readonly isSideSpur?: boolean;
  readonly sideSpurSideSign?: -1 | 1;
  readonly spurTheme?: SideSpurTheme | null;
  readonly parentSegmentId?: number | null;
  readonly parentStartS?: number;
  readonly parentEndS?: number;
  readonly featureStartInsideSpur?: boolean;
  /** Optional pre-computed horizon spine adopted directly with zero geometry recomputation. */
  readonly existingSpine?: TrailSpine;
}

/**
 * Trail segment parameterized by 3D arc length `s`, composing a `TrailSpine` for
 * geometric frames/piste evaluation while owning gameplay safeX splines, surface patches,
 * crest brow clearances, and chunk landmark metadata.
 */
export class TrailSegment implements TerrainSegmentView, SpineView {
  readonly id: number;
  slot: TrailSlotRole;
  readonly spine: TrailSpine;
  readonly stageId: string;
  readonly stage: StageDef;
  readonly landscape: LandscapeProfile;
  readonly seed: number;
  readonly length: number;
  readonly startDistanceM: number;
  readonly treeDepth: number;
  readonly isGoalStage: boolean;
  readonly isFinaleGoalStage: boolean;
  readonly goalThemeId: GoalStageThemeId;
  readonly goalVillageLayout: GoalVillageLayout | null;
  readonly isLevelEntry: boolean;
  readonly isSideSpur: boolean;
  readonly parentSegmentId: number | null;
  readonly parentStartS: number;
  readonly parentEndS: number;
  readonly spurTheme: SideSpurTheme | null;
  readonly sideSpurs: TrailSegment[] = [];
  readonly goalBranchChoice: GoalGateChoice | null;
  readonly branchCampaignTree: CampaignTreeConfig | null;
  readonly branchProgressiveDifficulty: boolean;
  readonly pacingPlan: SegmentPacingPlan;
  readonly forkContract: ForkContractInfo | null;
  readonly forkDifficultyRole: ForkDifficultyRole;
  readonly tier1CooldownHistory: readonly MacroFeatureKind[];
  readonly skirtWidth: number;
  readonly chunkLength = DEFAULT_CHUNK_LENGTH_M;
  readonly chunkCount: number;
  prevSegmentId: number | null;
  nextLeftId: number | null = null;
  nextCenterId: number | null = null;
  nextRightId: number | null = null;

  private readonly _fork: {
    hasFork: boolean;
    obstacleFreeStartS: number;
    leftStageId: string | null;
    rightStageId: string | null;
    leftContract?: ForkContractInfo | null;
    rightContract?: ForkContractInfo | null;
    leftDifficultyRole?: ForkDifficultyRole;
    rightDifficultyRole?: ForkDifficultyRole;
    isForkChild: boolean;
    forkSide: 'none' | 'left' | 'center' | 'right';
    innerWallRampLength: number;
    seamNoseRadius: number;
    seamWorldX: number;
    seamWorldY: number;
    seamWorldZ: number;
    seamYawRad: number;
  };

  readonly landmarks: SegmentLandmarkRequirement[] = [];
  readonly patches: readonly SurfacePatch[];
  readonly crestBrows: readonly number[];
  readonly crestPocketLengthM: number;
  readonly crestPocketLengths: readonly number[];
  maxDoublePresentPoints = 0;
  /** Upfront target available score (`maxDoublePresentPoints`) computed at fork/segment creation, or `0` if unset. */
  targetMaxPresentPoints = 0;
  /** Route-independent max score benchmark (max of fork siblings when this segment is a fork child). */
  forkBenchmarkMaxPoints = 0;
  /** Delivery gap inherited from `prevSegmentId` when `LayoutEngine` planned delivery zones. */
  prevEndDeliveryGapM = 35;
  /** Trailing delivery gap from the last placed Delivery Zone to `this.length`, or `null` if unplanned. */
  endDeliveryGapM: number | null = null;
  rhythmPlan: SegmentRhythmPlan | null = null;
  appliedSetpieces: readonly PlannedMicroSetpiece[] = [];

  // Safe path spline LUT
  private readonly safeStep = SAFE_PATH_STEP_M;
  private readonly safeCount: number;
  private readonly safeXs: Float32Array;

  private readonly scratchFrameA: SpineFrameOut = createSpineFrameOut();
  private readonly scratchPisteA: PisteHeightOut = createPisteHeightOut();

  constructor(config: TrailSegmentConfig) {
    this.spine = config.existingSpine ?? new TrailSpine(config);
    this.id = this.spine.id;
    this.slot = config.slot;
    this.stage = this.spine.stage;
    this.stageId = this.spine.stageId;
    this.landscape = this.spine.landscape;
    this.seed = this.spine.seed;
    this.length = this.spine.length;
    this.startDistanceM = this.spine.startDistanceM;
    this.treeDepth = this.spine.treeDepth;
    this.isGoalStage = this.spine.isGoalStage;
    this.isFinaleGoalStage = this.spine.isFinaleGoalStage;
    this.branchCampaignTree = this.spine.branchCampaignTree;
    this.goalThemeId = this.isGoalStage
      ? resolveGoalStageTheme(this.branchCampaignTree?.levelNumber)
      : 'none';
    this.goalVillageLayout =
      this.isGoalStage && this.goalThemeId === 'alpine_village'
        ? generateGoalVillageLayout(this.branchCampaignTree?.levelNumber ?? 1, this.seed)
        : null;
    this.isLevelEntry = this.spine.isLevelEntry;
    this.isSideSpur = this.spine.isSideSpur;
    this.parentSegmentId =
      config.parentSegmentId ?? (this.spine.isSideSpur ? this.spine.parentId : null);
    this.parentStartS = this.spine.parentStartS;
    this.parentEndS = this.spine.parentEndS;
    this.spurTheme = this.spine.spurTheme;
    this.goalBranchChoice = this.spine.goalBranchChoice;
    this.branchProgressiveDifficulty = this.spine.branchProgressiveDifficulty;
    this.pacingPlan = this.spine.pacingPlan;
    this.crestPocketLengthM = computeCrestPocketLengthM(
      this.pacingPlan.courierEnvelope.minSkier.stats.maxSpeed,
    );
    this.forkContract = this.spine.forkContract;
    this.forkDifficultyRole = this.spine.forkDifficultyRole;
    this.tier1CooldownHistory = this.spine.tier1CooldownHistory;
    this.skirtWidth = this.spine.skirtWidth;
    this.chunkCount = Math.ceil(this.length / this.chunkLength);
    this.prevSegmentId = config.prevSegmentId;

    const spineFork = this.spine.fork;
    const obstacleFreeStartS = spineFork.hasFork
      ? Math.max(0, this.length - FORK_RUNWAY_OBSTACLE_FREE_M)
      : this.length;

    this._fork = {
      hasFork: spineFork.hasFork,
      obstacleFreeStartS,
      leftStageId: spineFork.leftStageId,
      rightStageId: spineFork.rightStageId,
      ...(spineFork.leftContract ? { leftContract: spineFork.leftContract } : {}),
      ...(spineFork.rightContract ? { rightContract: spineFork.rightContract } : {}),
      ...(spineFork.leftDifficultyRole !== undefined
        ? { leftDifficultyRole: spineFork.leftDifficultyRole }
        : {}),
      ...(spineFork.rightDifficultyRole !== undefined
        ? { rightDifficultyRole: spineFork.rightDifficultyRole }
        : {}),
      isForkChild: spineFork.isForkChild,
      forkSide: spineFork.forkSide,
      innerWallRampLength: spineFork.innerWallRampLength,
      seamNoseRadius: spineFork.seamNoseRadius,
      seamWorldX: spineFork.seamWorldX,
      seamWorldY: spineFork.seamWorldY,
      seamWorldZ: spineFork.seamWorldZ,
      seamYawRad: spineFork.seamYawRad,
    };

    // Derive gameplay RNG strictly from '.fork("gameplay")' independent of spine generation
    const rng = new SeededRng(this.seed).fork('gameplay');

    // Detect convex crest brow drop-offs for post-brow sightline protection
    const brows: number[] = [];
    const browDrops: number[] = [];
    this.spine.collectCrestBrows(brows, browDrops);
    this.crestBrows = brows;
    this.crestPocketLengths = browDrops.map((d) =>
      computeBrowPocketLengthM(d, this.crestPocketLengthM),
    );

    // Generate elliptical surface patches (ice / powder) avoiding immediate seam edges
    const patches: SurfacePatch[] = [];
    if (
      !this.isGoalStage &&
      !this.isLevelEntry &&
      !this.isSideSpur &&
      this.spine.pisteFeatureKind !== 'crevasse'
    ) {
      const patchCandidateCount = Math.floor(this.length / 28);
      for (let i = 1; i < patchCandidateCount; i++) {
        const sCenter = i * 28 + rng.nextRange(-6, 6);
        if (sCenter < 14 || sCenter > this.length - 16) continue;
        const roll = rng.next();
        let surfaceType: PisteSurfaceType | null = null;
        if (roll < this.stage.terrain.icePatchChance) {
          surfaceType = 'ice';
        } else if (
          roll <
          this.stage.terrain.icePatchChance + this.stage.terrain.powderPatchChance
        ) {
          surfaceType = 'powder';
        }
        if (surfaceType) {
          this.spine.sampleSpineFrame(sCenter, this.scratchFrameA);
          const hw = this.scratchFrameA.halfWidth;
          const x = rng.nextRange(-hw * 0.65, hw * 0.65);
          const radiusS = rng.nextRange(7.5, 13.5);
          const radiusX = rng.nextRange(3.2, Math.min(7.5, hw * 0.55));
          // Zero ice anywhere on half-pipe segments, and keep sculpted halfpipe trough/walls free of random patches
          if (
            this.spine.pisteFeatureKind === 'halfpipe' &&
            (surfaceType === 'ice' ||
              (sCenter + radiusS >= this.spine.featureStartS &&
                sCenter - radiusS <= this.spine.featureEndS))
          ) {
            continue;
          }
          patches.push({ s: sCenter, x, radiusS, radiusX, surfaceType });
        }
      }
    }
    this.patches = patches;

    // Pass 1: Carve smooth reachable safeX(s) spline respecting carve rate & IslandDivider
    this.safeCount = Math.ceil(this.length / this.safeStep) + 1;
    this.safeXs = new Float32Array(this.safeCount);
    if (!this.isGoalStage) {
      let sx = config.initialSafeX ?? 0;
      let svx = 0;
      const laneSign = rng.nextBool(0.5) ? 1 : -1;
      const spurWeavePath = this.isSideSpur
        ? computeSideSpurWeavePath(this.spine, createSideSpurWeavePathOut())
        : null;
      const halfpipeWeavePath =
        !this.isSideSpur && this.spine.pisteFeatureKind === 'halfpipe'
          ? computeHalfpipeWeavePath(this.spine, createHalfpipeWeavePathOut())
          : null;
      const targetNodes = [
        rng.nextRange(-0.45, 0.45),
        rng.nextRange(-0.55, 0.55),
        rng.nextRange(-0.55, 0.55),
        spineFork.hasFork
          ? laneSign * rng.nextRange(0.28, 0.55)
          : rng.nextRange(-0.45, 0.45),
      ];

      for (let i = 0; i < this.safeCount; i++) {
        const s = Math.min(this.length, i * this.safeStep);
        this.spine.sampleSpineFrame(s, this.scratchFrameA);
        const hw = this.scratchFrameA.halfWidth;
        const divHw = this.scratchFrameA.dividerHalfWidth;
        const margin = Math.min(3.5, hw * 0.25);
        const maxX = Math.max(1.0, hw - margin);

        const uSeg = (s / this.length) * (targetNodes.length - 1);
        const idx0 = Math.min(targetNodes.length - 2, Math.floor(uSeg));
        const frac = smoothstep(0, 1, uSeg - idx0);
        let desiredX = lerp(targetNodes[idx0]!, targetNodes[idx0 + 1]!, frac) * maxX;

        if (spineFork.isForkChild && s < 24) {
          desiredX *= smoothstep(4, 24, s);
        }
        if (spineFork.hasFork && s > this.length - 60) {
          const forkApproach = smoothstep(this.length - 60, this.length - 12, s);
          desiredX = lerp(desiredX, laneSign * clamp(hw * 0.5, 5.5, maxX), forkApproach);
        }

        if (this.isSideSpur) {
          const isHalfpipeSpur = this.spine.pisteFeatureKind === 'halfpipe';
          const weaveEnv = isHalfpipeSpur
            ? this.spine.sampleFeatureEnvelope(s, this.spine.getHalfpipeEnvelopeRampM())
            : this.spine.sampleSpurReliefRamp(s);
          if (
            spurWeavePath !== null &&
            weaveEnv > 0.05 &&
            s >= spurWeavePath.startS - 18 &&
            s <= spurWeavePath.endS + 2
          ) {
            const rawWeaveX =
              evaluateSideSpurWeaveX(spurWeavePath, s + 10, hw, isHalfpipeSpur) * 1.18;
            desiredX = clamp(rawWeaveX, -maxX, maxX) * weaveEnv;
          } else {
            desiredX = 0;
          }
        } else if (divHw > 0.1) {
          const minLaneX = divHw + 2.8;
          const laneCenter = laneSign * clamp((minLaneX + maxX) * 0.5, minLaneX, maxX);
          desiredX = laneCenter;
        } else if (this.spine.pisteFeatureKind === 'halfpipe') {
          const pipeEnv = this.spine.sampleFeatureEnvelope(
            s,
            this.spine.getHalfpipeEnvelopeRampM(),
          );
          if (
            halfpipeWeavePath !== null &&
            pipeEnv > 0.05 &&
            s >= halfpipeWeavePath.startS - 18 &&
            s <= halfpipeWeavePath.endS + 2
          ) {
            const rawWeaveX = evaluateHalfpipeWeaveX(halfpipeWeavePath, s + 10, hw) * 1.18;
            desiredX = lerp(desiredX, clamp(rawWeaveX, -maxX, maxX), pipeEnv);
          }
        } else if (
          this.spine.pisteFeatureKind === 'crevasse' &&
          s >= this.spine.featureStartS - 64 &&
          s <= this.spine.featureEndS + 22
        ) {
          const s0 = this.spine.featureStartS;
          const s1 = this.spine.featureEndS;
          const centerEnv =
            smootherstep(s0 - 64, s0 - 24, s) * (1 - smootherstep(s1 + 8, s1 + 22, s));
          desiredX = lerp(desiredX, this.spine.featureOffsetX, centerEnv);
        }

        if (hw < 8.0) {
          desiredX *= smoothstep(4.5, 8.0, hw);
        }

        desiredX = clamp(desiredX, -maxX, maxX);
        const accel = (desiredX - sx) * 0.045 - svx * 0.38;
        svx = clamp(svx + accel * this.safeStep, -0.32, 0.32);
        sx = clamp(sx + svx * this.safeStep, -maxX, maxX);

        if (divHw > 0.1 && Math.abs(sx) < divHw + 2.6) {
          sx = laneSign * Math.min(maxX, divHw + 2.8);
        } else if (
          !this.isSideSpur &&
          this.spine.pisteFeatureKind === 'crevasse' &&
          s >= this.spine.featureStartS - 28 &&
          s <= this.spine.featureEndS + 10
        ) {
          const s0 = this.spine.featureStartS;
          const s1 = this.spine.featureEndS;
          const bridgeClampEnv =
            smootherstep(s0 - 28, s0 - 10, s) * (1 - smootherstep(s1 + 2, s1 + 10, s));
          sx = lerp(sx, clamp(this.spine.featureOffsetX, -maxX, maxX), bridgeClampEnv);
        }
        this.safeXs[i] = sx;
      }
    }

    // Emit Finish Arch on Goal Stage, chapter gate on level entries, or twin 'forkArch' entrance gates on forks
    if (this.isGoalStage) {
      this.spine.sampleSpineFrame(GOAL_FINISH_ARCH_S, this.scratchFrameA);
      this.landmarks.push({
        id: `goal_finish_${this.id}`,
        kind: 'forkArch',
        segmentId: this.id,
        s: GOAL_FINISH_ARCH_S,
        x: 0,
        worldX: this.scratchFrameA.posX,
        worldY: this.scratchFrameA.posY,
        worldZ: this.scratchFrameA.posZ,
        yawRad: this.scratchFrameA.yawRad,
        clearanceRadius: 5.0,
        visual: {
          kind: 'procedural',
          preset: 'arch',
          palette: ['#78350f', '#fbbf24', '#fef3c7'],
          scale: 1.0,
          variant: 'fork_arch',
          outline: true,
        },
        badgeStageId: GOAL_FINISH_SIGN_ID,
        gateHalfWidth: clamp(this.scratchFrameA.halfWidth, 9.0, 16.0),
      });
    } else if (this.isLevelEntry) {
      const chapterGate = createLevelEntryChapterGateLandmark(
        this.spine,
        this.scratchFrameA,
        this.scratchPisteA,
      );
      if (chapterGate !== null) {
        this.landmarks.push(chapterGate);
      }
    } else if (spineFork.hasFork && spineFork.leftStageId && spineFork.rightStageId) {
      this.spine.sampleSpineFrame(this.length, this.scratchFrameA);
      const branchHalfWidth = 0.5 * this.spine.getEndPose().halfWidth;
      const branchDefs: ReadonlyArray<{
        side: 'left' | 'right';
        sign: -1 | 1;
        stageId: string;
        contract?: ForkContractInfo;
        difficultyRole?: ForkDifficultyRole;
      }> = [
        {
          side: 'left',
          sign: -1,
          stageId: spineFork.leftStageId,
          ...(spineFork.leftContract ? { contract: spineFork.leftContract } : {}),
          ...(spineFork.leftDifficultyRole !== undefined
            ? { difficultyRole: spineFork.leftDifficultyRole }
            : {}),
        },
        {
          side: 'right',
          sign: 1,
          stageId: spineFork.rightStageId,
          ...(spineFork.rightContract ? { contract: spineFork.rightContract } : {}),
          ...(spineFork.rightDifficultyRole !== undefined
            ? { difficultyRole: spineFork.rightDifficultyRole }
            : {}),
        },
      ];
      for (let i = 0; i < branchDefs.length; i++) {
        const branch = branchDefs[i]!;
        const lateralX = branch.sign * branchHalfWidth;
        this.landmarks.push({
          id: `fork_arch_${this.id}_${branch.side}`,
          kind: 'forkArch',
          segmentId: this.id,
          s: this.length,
          x: lateralX,
          worldX: this.scratchFrameA.posX + lateralX * this.scratchFrameA.rightX,
          worldY: this.scratchFrameA.posY + lateralX * this.scratchFrameA.rightY,
          worldZ: this.scratchFrameA.posZ + lateralX * this.scratchFrameA.rightZ,
          yawRad: this.scratchFrameA.yawRad,
          clearanceRadius: 4.5,
          visual: {
            kind: 'procedural',
            preset: 'arch',
            palette: ['#78350f', '#fbbf24', '#fef3c7'],
            scale: 1.0,
            variant: 'fork_arch',
            outline: true,
          },
          badgeStageId: branch.stageId,
          forkSide: branch.side,
          gateHalfWidth: branchHalfWidth,
          ...(branch.contract ? { forkContract: branch.contract } : {}),
          ...(branch.difficultyRole !== undefined
            ? { forkDifficultyRole: branch.difficultyRole }
            : {}),
        });
      }
    }
  }

  get fork(): SegmentForkMeta {
    return this._fork;
  }

  get divider(): IslandDividerConfig | null {
    return this.spine.divider;
  }

  get polyCount(): number {
    return this.spine.polyCount;
  }

  get polyStep(): number {
    return this.spine.polyStep;
  }

  get polyS(): Float32Array {
    return this.spine.polyS;
  }

  get polyX(): Float64Array {
    return this.spine.polyX;
  }

  get polyY(): Float64Array {
    return this.spine.polyY;
  }

  get polyZ(): Float64Array {
    return this.spine.polyZ;
  }

  get macroNodes(): SpineMacroNodesView {
    return this.spine.macroNodes;
  }

  get corridorLeft(): SpineCorridorSideView {
    return this.spine.corridorLeft;
  }

  get corridorRight(): SpineCorridorSideView {
    return this.spine.corridorRight;
  }

  get crevasseCutout(): SpineCrevasseCutoutView | undefined {
    return this.spine.crevasseCutout;
  }

  get boundsMinX(): number {
    return this.spine.boundsMinX;
  }

  get boundsMaxX(): number {
    return this.spine.boundsMaxX;
  }

  get boundsMinZ(): number {
    return this.spine.boundsMinZ;
  }

  get boundsMaxZ(): number {
    return this.spine.boundsMaxZ;
  }

  getEndPose(): {
    posX: number;
    posY: number;
    posZ: number;
    yawRad: number;
    pitchRad: number;
    halfWidth: number;
  } {
    return this.spine.getEndPose();
  }

  get narrowPinches(): readonly NarrowPinchSpan[] {
    return this.spine.narrowPinches;
  }

  addLandmarkRequirement(req: SegmentLandmarkRequirement): void {
    this.landmarks.push(req);
  }

  isNearCrestPocket(s: number): boolean {
    for (let i = 0; i < this.crestBrows.length; i++) {
      const brow = this.crestBrows[i]!;
      if (s >= brow && s <= brow + BASE_CREST_POCKET_LENGTH_M) {
        return true;
      }
    }
    return false;
  }

  /**
   * Checks the speed- and brow-severity-graded blind-pocket window reserved for lethal hazards.
   */
  isNearLethalCrestPocket(s: number): boolean {
    for (let i = 0; i < this.crestBrows.length; i++) {
      const brow = this.crestBrows[i]!;
      const pocketLen = this.crestPocketLengths[i] ?? this.crestPocketLengthM;
      if (s >= brow && s <= brow + pocketLen) {
        return true;
      }
    }
    return false;
  }

  /**
   * Shifts the composed TrailSpine, fork seam anchor, and landmarks by subtracting (deltaX, deltaY, deltaZ).
   */
  rebaseOrigin(deltaX: number, deltaY: number, deltaZ: number): void {
    this.spine.rebaseOrigin(deltaX, deltaY, deltaZ);
    this._fork.seamWorldX = this.spine.fork.seamWorldX;
    this._fork.seamWorldY = this.spine.fork.seamWorldY;
    this._fork.seamWorldZ = this.spine.fork.seamWorldZ;

    for (let i = 0; i < this.landmarks.length; i++) {
      const lm = this.landmarks[i] as {
        worldX: number;
        worldY: number;
        worldZ: number;
      };
      lm.worldX -= deltaX;
      lm.worldY -= deltaY;
      lm.worldZ -= deltaZ;
    }

    for (let i = 0; i < this.sideSpurs.length; i++) {
      this.sideSpurs[i]!.rebaseOrigin(deltaX, deltaY, deltaZ);
    }
  }

  getChunkBounds(chunkIndex: number, out: ChunkRangeOut): void {
    const startS = clamp(chunkIndex * this.chunkLength, 0, this.length);
    const endS = clamp((chunkIndex + 1) * this.chunkLength, startS, this.length);
    out.startS = startS;
    out.endS = endS;
  }

  sampleSpineFrame(s: number, out: SpineFrameOut): void {
    this.spine.sampleSpineFrame(s, out);
  }

  projectXZ(wx: number, wz: number, out: SpineProjectionOut): void {
    this.spine.projectXZ(wx, wz, out);
  }

  projectXZHinted(wx: number, wz: number, hintS: number, out: SpineProjectionOut): void {
    this.spine.projectXZHinted(wx, wz, hintS, out);
  }

  projectEdgeRangeXZ(
    wx: number,
    wz: number,
    startEdge: number,
    endEdge: number,
    out: { s: number; x: number; distSq: number },
  ): void {
    this.spine.projectEdgeRangeXZ(wx, wz, startEdge, endEdge, out);
  }

  evaluatePisteHeight(s: number, x: number, out: PisteHeightOut): void {
    this.spine.evaluatePisteHeight(s, x, out);
  }

  private readonly halfWidthsScratch = { halfWidth: 0, dividerHalfWidth: 0 };

  evaluatePisteSurface(s: number, x: number): PisteSurfaceType {
    if (this.patches.length === 0) {
      return this.spine.evaluatePisteSurface(s, x);
    }
    const clampedS = clamp(s, 0, this.length);
    this.spine.sampleHalfWidths(clampedS, this.halfWidthsScratch);
    return this.evaluatePisteSurfaceWithWidths(
      clampedS,
      x,
      this.halfWidthsScratch.halfWidth,
      this.halfWidthsScratch.dividerHalfWidth,
    );
  }

  evaluatePisteSurfaceWithWidths(
    s: number,
    x: number,
    hw: number,
    divHw: number,
  ): PisteSurfaceType {
    const clampedS = clamp(s, 0, this.length);
    const base = this.spine.evaluatePisteSurfaceWithFrame(clampedS, x, hw, divHw);
    if (this.patches.length === 0) {
      return base;
    }
    const div = this.spine.divider;
    if (
      base !== 'packed' ||
      (divHw > 0.1 && div !== null && clampedS >= div.startS && clampedS <= div.endS)
    ) {
      return base;
    }
    for (let i = 0; i < this.patches.length; i++) {
      const p = this.patches[i]!;
      const ds = (clampedS - p.s) / p.radiusS;
      const dx = (x - p.x) / p.radiusX;
      if (ds * ds + dx * dx <= 1.0) {
        return p.surfaceType;
      }
    }
    return 'packed';
  }

  evaluatePistePowderWeight(
    s: number,
    x: number,
    hw: number,
    divHw: number,
  ): number {
    const clampedS = clamp(s, 0, this.length);
    let pw = this.spine.evaluatePistePowderWeight(clampedS, x, hw, divHw);
    if (this.patches.length === 0 || pw >= 1) {
      return pw;
    }
    const div = this.spine.divider;
    if (divHw > 0.1 && div !== null && clampedS >= div.startS && clampedS <= div.endS) {
      return pw;
    }
    for (let i = 0; i < this.patches.length; i++) {
      const p = this.patches[i]!;
      if (p.surfaceType !== 'powder') continue;
      const ds = (clampedS - p.s) / p.radiusS;
      const dx = (x - p.x) / p.radiusX;
      const rSq = ds * ds + dx * dx;
      if (rSq < 1.0) {
        const patchW = 1 - smoothstep(0.55, 1.0, Math.sqrt(rSq));
        if (patchW > pw) pw = patchW;
      }
    }
    return pw;
  }

  sampleSafeX(s: number): number {
    const clampedS = clamp(s, 0, this.length);
    const fIdx = clampedS / this.safeStep;
    const i0 = Math.min(this.safeCount - 2, Math.floor(fIdx));
    const i1 = i0 + 1;
    const s0 = i0 * this.safeStep;
    const s1 = i1 === this.safeCount - 1 ? this.length : i1 * this.safeStep;
    const t = clamp((clampedS - s0) / Math.max(1e-6, s1 - s0), 0, 1);
    return lerp(this.safeXs[i0]!, this.safeXs[i1]!, t);
  }

  evaluateRibbonPoint(s: number, u: number, out: RibbonPointOut): void {
    this.spine.evaluateRibbonPoint(s, u, out);
    if (this.patches.length > 0) {
      out.surfaceType = this.evaluatePisteSurface(s, out.lateralX);
    }
  }

  evaluateSurfaceAtX(s: number, x: number, out: RibbonPointOut): void {
    this.spine.evaluateSurfaceAtX(s, x, out);
    if (this.patches.length > 0) {
      out.surfaceType = this.evaluatePisteSurface(s, out.lateralX);
    }
  }
}
