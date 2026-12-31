import { clamp, degToRad, lerp } from '../core/math';
import { SeededRng } from '../core/rng';
import {
  GOAL_STAGE_HALF_WIDTH_M,
  resolveBandCourierEnvelope,
  resolveLevelEntryHalfWidthM,
  type GoalGateChoice,
  type LevelDifficultyModifiers,
} from '../content/campaignLevels';
import {
  computeProgressiveExtraHalfWidthM,
  computeProgressivePitchScale,
  PROGRESSIVE_DIFFICULTY_TUNING,
  type ProgressiveDifficultyTuning,
} from '../content/gameplayTuning';
import type { ForkDifficultyRole } from '../content/stageDifficulty';
import { sanitizeUnitProbability } from '../content/stages';
import type {
  CrevasseBridgeStyle,
  CrevasseCrossingKind,
  ForkContractInfo,
  LandscapeProfile,
  MacroFeatureKind,
  PisteSurfaceType,
  SideSpurTheme,
  StageDef,
  TerrainExperimentSpec,
  TightTurnMotifKind,
} from '../content/types';
import {
  createSpineFrameOut,
  createSpineProjectionOut,
  type CampaignTreeConfig,
  type PisteHeightOut,
  type RibbonPointOut,
  type SpineCorridorSideView,
  type SpineCrevasseCutoutView,
  type SpineForkMeta,
  type SpineFrameOut,
  type SpineMacroNodesView,
  type SpineProjectionOut,
  type SpineView,
} from './contracts';
import {
  buildCrevasseCutout,
  rebaseCrevasseCutout,
  type MutableCrevasseCutout,
} from './crevasseFissure';
import {
  composeSegmentBudget,
  NEUTRAL_SEGMENT_PACING_PLAN,
  pushTier1Cooldown,
  type SegmentPacingPlan,
} from './segmentPacing';
import {
  buildCorridorSide,
  buildEmptyCorridorSide,
  buildEmptyMacroNodes,
  buildMacroNodes,
  rebaseCorridorSide,
} from './spine/corridorAndMacroBuilder';
import { createHalfpipeFramingOut } from './spine/halfpipeGeometry';
import {
  computeInnerForkSkirtWidth,
  computeLocalHeight,
  computePisteCoreHeight,
  evaluatePistePowderWeight as evalPistePowderWeight,
  evaluatePisteSurfaceWithFrame as evalPisteSurfaceWithFrame,
  getHalfpipeEnvelopeRampM as evalHalfpipeEnvelopeRampM,
  hasActiveBermAt as evalHasActiveBermAt,
  mapRibbonUtoX,
  sampleFeatureEnvelope as evalSampleFeatureEnvelope,
  sampleSpurReliefRamp as evalSampleSpurReliefRamp,
  type PisteSurfaceEvalState,
} from './spine/pisteSurfaceEvaluator';
import {
  evalHermitePosY,
  INNER_WALL_RAMP_LENGTH_M,
  POLYLINE_SPACING_M,
  SAFE_CURVATURE_RATIO,
  SEAM_NOSE_RADIUS_M,
  SIDE_SPUR_RELIEF_MIN_START_M,
  SIDE_SPUR_RELIEF_RAMP_M,
  SPINE_LUT_STEP_M,
  wrapAngleFast,
  type CustomSpinePolyline,
  type IslandDividerConfig,
  type MutableCorridorSide,
  type MutableMacroNodes,
  type NarrowPinchSpan,
  type OverlapParentWaveParams,
  type StageRolledTerrainFeature,
} from './spine/spineConstants';
import {
  BUILD_AVOID_PROJ_SCRATCH,
  integrateSpineLut,
  SPINE_BUILD_CTX,
} from './spine/spineIntegrator';
import { fillTightTurnTables } from './spine/tightTurns';

export {
  CORRIDOR_MAX_AMP_TO_RADIUS,
  CORRIDOR_NODE_STEP_M,
  HALFPIPE_ENVELOPE_RAMP_M,
  HALFPIPE_FLOOR_HALF_W_M,
  HALFPIPE_MAX_OUTER_X_M,
  HALFPIPE_REF_WALL_HEIGHT_M,
  HALFPIPE_REF_WALL_RUN_M,
  HALFPIPE_WALL_EXPONENT,
  HALFPIPE_WEAVE_HALF_PERIOD_M,
  INNER_WALL_RAMP_LENGTH_M,
  MACRO_LEAF_EXTENSION_M,
  MACRO_NODE_STEP_M,
  MAX_CURVATURE_RIBBON_RATIO,
  POLYLINE_SPACING_M,
  SEAM_NOSE_RADIUS_M,
  SIDE_SPUR_DEFAULT_PEAK_OFFSET_M,
  SIDE_SPUR_MAX_CURVATURE_RATIO,
  SIDE_SPUR_MAX_PITCH_RAD,
  SIDE_SPUR_MAX_RETRIES,
  SIDE_SPUR_MAX_SPAN_M,
  SIDE_SPUR_MAX_YAW_RAD,
  SIDE_SPUR_MIN_ISLAND_GAP_M,
  SIDE_SPUR_MIN_PITCH_RAD,
  SIDE_SPUR_MIN_SPAN_M,
  SIDE_SPUR_OVERLAP_CORE_PAD_M,
  SIDE_SPUR_RELIEF_MIN_START_M,
  SIDE_SPUR_RELIEF_RAMP_M,
  SIDE_SPUR_RETRY_SCALE,
  SPINE_LUT_STEP_M,
  type CustomSpinePolyline,
  type IslandDividerConfig,
  type NarrowPinchSpan,
  type OverlapParentWaveParams,
  type StageRolledMacroFeature,
  type StageRolledTerrainFeature,
} from './spine/spineConstants';

export {
  computeHalfpipeCadence,
  computeHalfpipeFraming,
  computeHalfpipeWeavePath,
  createHalfpipeCadenceOut,
  createHalfpipeFramingOut,
  createHalfpipeWeavePathOut,
  evaluateHalfpipeWeaveX,
  getHalfpipeWeaveStationLane,
  type HalfpipeCadenceOut,
  type HalfpipeFramingOut,
  type HalfpipeWeavePathOut,
} from './spine/halfpipeGeometry';

export {
  computeSideSpurWeavePath,
  createConvergentSideSpurPolyline,
  createSideSpurWeavePathOut,
  createSpurPeelOffRangeOut,
  createSpurSeparatedRangeOut,
  evaluateSideSpurWeaveX,
  findSpurPeelOffRange,
  findSpurSeparatedRange,
  getSideSpurWeaveStationLane,
  type ConvergentSideSpurParams,
  type SideSpurWeavePathOut,
  type SpurPeelOffRangeOut,
  type SpurSeparatedRangeOut,
} from './spine/sideSpurGeometry';

export { mapRibbonUtoX } from './spine/pisteSurfaceEvaluator';

const COARSE_STRIDE = 8;
const EDGE_RANGE_PROJ_SCRATCH: SpineProjectionOut = createSpineProjectionOut();

export interface TrailSpineConfig {
  readonly id: number;
  readonly stage: StageDef;
  readonly seed: number;
  readonly length: number;
  readonly startPosX: number;
  readonly startPosY: number;
  readonly startPosZ: number;
  readonly startYawRad: number;
  readonly startPitchRad: number;
  readonly startHalfWidth: number;
  readonly endHalfWidth?: number;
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
  readonly allowIslandDivider?: boolean;
  /** True when this spine attaches seamlessly to an upstream parent spine (disables upstream leaf extension). */
  readonly hasUpstreamParent?: boolean;
  /** Optional parent spine ID for tracking downstream child lifecycle on ghost pruning. */
  readonly parentId?: number | null;
  /** Cumulative trail distance (m) at `s = 0` for progressive summit-to-valley ramping. */
  readonly startDistanceM?: number;
  /** Enables gradual summit-to-valley width & pitch progression over ~10-14 km. */
  readonly progressiveDifficulty?: boolean;
  /** Optional progressive difficulty curve overrides. */
  readonly difficultyTuning?: ProgressiveDifficultyTuning;
  /** Optional nested-shell max yaw envelope (rad) so inner tree shells never outrun outer shells (G2). */
  readonly maxBranchYawRad?: number;
  /** Optional umbrella-fan mid-segment target yaw (rad) for non-crossing planar tree layout (G2). */
  readonly targetBranchYawRad?: number;
  /** Optional bisector yaw (rad) between this fork child and its twin for the signed divergence floor (G2). */
  readonly bisectorYawRad?: number;
  /** Optional deterministic list of already-integrated sibling/cousin spines to repel laterally during LUT integration (G2). */
  readonly avoidSpines?: readonly TrailSpine[];
  /** Depth inside a campaign stage tree (1-indexed for playable segments; treeDepth+1 for Goal Stage). */
  readonly treeDepth?: number;
  readonly isGoalStage?: boolean;
  readonly isFinaleGoalStage?: boolean;
  readonly isLevelEntry?: boolean;
  readonly goalBranchChoice?: GoalGateChoice | null;
  readonly branchCampaignTree?: CampaignTreeConfig | null;
  readonly branchProgressiveDifficulty?: boolean;
  readonly difficultyOverrides?: LevelDifficultyModifiers | null;
  readonly terrainExperiment?: TerrainExperimentSpec | null;
  readonly stageTerrainFeature?: StageRolledTerrainFeature | null;
  readonly customPolyline?: CustomSpinePolyline;
  readonly isSideSpur?: boolean;
  readonly sideSpurSideSign?: -1 | 1;
  readonly spurTheme?: SideSpurTheme | null;
  readonly parentStartS?: number;
  readonly parentEndS?: number;
  readonly featureStartInsideSpur?: boolean;
}

/**
 * Pure geometric spine & piste height/surface evaluator implementing `SpineView`.
 * Up-locked Yaw-Pitch-Bank frame (never Frenet-Serret), enforcing both the ribbon
 * curvature clamp |k(s)| * (halfWidth + skirtWidth) <= 0.4 and broad downhill
 * fall-line cone |yawRad| <= 60 deg.
 */
export class TrailSpine implements SpineView {
  readonly id: number;
  readonly parentId: number | null;
  readonly stageId: string;
  readonly stage: StageDef;
  readonly landscape: LandscapeProfile;
  readonly seed: number;
  readonly length: number;
  readonly startDistanceM: number;
  readonly progressiveDifficulty: boolean;
  readonly treeDepth: number;
  readonly isGoalStage: boolean;
  readonly isFinaleGoalStage: boolean;
  readonly isLevelEntry: boolean;
  readonly isSideSpur: boolean;
  readonly sideSpurSideSign: -1 | 0 | 1;
  readonly spurTheme: SideSpurTheme | null;
  readonly parentStartS: number;
  readonly parentEndS: number;
  readonly spurReliefStartS: number;
  readonly spurReliefEndS: number;
  readonly spurReliefRampM: number;
  readonly featureStartInsideSpur: boolean;
  readonly goalBranchChoice: GoalGateChoice | null;
  readonly branchCampaignTree: CampaignTreeConfig | null;
  readonly branchProgressiveDifficulty: boolean;
  readonly difficultyOverrides: LevelDifficultyModifiers | null;
  readonly pacingPlan: SegmentPacingPlan;
  readonly forkContract: ForkContractInfo | null;
  readonly forkDifficultyRole: ForkDifficultyRole;
  readonly tier1CooldownHistory: readonly MacroFeatureKind[];
  readonly maxHalfWidth: number;
  readonly maxHalfWidthSlope: number;
  readonly skirtWidth: number;
  readonly divider: IslandDividerConfig | null;
  readonly narrowPinches: readonly NarrowPinchSpan[];
  readonly tightTurnMotif: TightTurnMotifKind | 'none';

  private readonly _fork: {
    hasFork: boolean;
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

  private _boundsMinX: number;
  private _boundsMaxX: number;
  private _boundsMinZ: number;
  private _boundsMaxZ: number;

  // Pre-integrated spine lookup table at SPINE_LUT_STEP_M spacing
  private readonly lutCount: number;
  private readonly lutStep: number;
  private readonly lutPosX: Float64Array;
  private readonly lutPosY: Float64Array;
  private readonly lutPosZ: Float64Array;
  private readonly lutYaw: Float32Array;
  private readonly lutPitch: Float32Array;
  private readonly lutSinPitch: Float32Array;
  private readonly lutBank: Float32Array;
  private readonly lutCurvature: Float32Array;
  private readonly lutHalfWidth: Float32Array;
  private readonly lutDividerHalfWidth: Float32Array;
  private readonly lutParentS: Float32Array | null;
  private readonly lutParentD: Float32Array | null;
  private readonly lutParentYaw: Float32Array | null;
  private readonly lutParentPitch: Float32Array | null;
  private readonly lutParentHw: Float32Array | null;
  private readonly overlapParentWaves: OverlapParentWaveParams | null;

  // Lightweight ~3m spacing centerline polyline for O(1) XZ projections
  readonly polyCount: number;
  readonly polyStep: number;
  readonly polyS: Float32Array;
  readonly polyX: Float64Array;
  readonly polyY: Float64Array;
  readonly polyZ: Float64Array;

  // Precomputed Model 3 coarse 16m macro nodes & open-leaf tangent extensions
  private readonly _macroNodes: MutableMacroNodes;
  // Precomputed Model 3 curvature-clamped 2D side corridor kernel chains
  private readonly _corridorLeft: MutableCorridorSide;
  private readonly _corridorRight: MutableCorridorSide;
  private readonly _crevasseCutout: MutableCrevasseCutout | null;

  readonly mogulPhaseA: number;
  private readonly mogulPhaseB: number;
  private readonly mogulAmplitude: number;
  private readonly pisteWavePhaseA: number;
  private readonly pisteWavePhaseB: number;
  private readonly pisteWaveAmplitude: number;
  readonly pisteFeatureKind:
    | 'none'
    | 'halfpipe'
    | 'crevasse'
    | 'powderGully';
  readonly hasBankedBerms: boolean;
  readonly rolledSideSpurTheme: SideSpurTheme | null;
  readonly featureStartS: number;
  readonly featureEndS: number;
  readonly featureOffsetX: number;
  readonly featureCrevasseCrossing: CrevasseCrossingKind;
  readonly featureBridgeStyle: CrevasseBridgeStyle;
  private readonly endYawRad: number;
  private readonly endPitchRad: number;
  private readonly endHalfWidthValue: number;

  // Instance-private evaluation state & scratch buffers (zero hot-loop heap allocations)
  private readonly surfaceState: PisteSurfaceEvalState;
  private readonly scratchFrameA: SpineFrameOut = createSpineFrameOut();
  private readonly scratchFrameB: SpineFrameOut = createSpineFrameOut();
  private readonly scratchFrameC: SpineFrameOut = createSpineFrameOut();
  private readonly halfWidthsScratch = { halfWidth: 0, dividerHalfWidth: 0 };

  constructor(config: TrailSpineConfig) {
    this.id = config.id;
    this.parentId = config.parentId ?? null;
    this.stage = config.stage;
    this.stageId = config.stage.id;
    const terrainExperiment = config.terrainExperiment ?? null;
    if (terrainExperiment?.kind === 'terracedCliffs') {
      const baseLand = config.stage.landscape;
      this.landscape = {
        left:
          baseLand.left.archetype === 'chasm'
            ? baseLand.left
            : {
                ...baseLand.left,
                archetype: 'terracedCliffs',
                reliefScale: 34,
                transitionWidth: 12,
                noiseFrequency: 0.014,
              },
        right:
          baseLand.right.archetype === 'chasm'
            ? baseLand.right
            : {
                ...baseLand.right,
                archetype: 'terracedCliffs',
                reliefScale: 34,
                transitionWidth: 12,
                noiseFrequency: 0.014,
              },
      };
    } else if (
      terrainExperiment?.kind === 'crevasse' &&
      !config.isForkChild &&
      !(config.isGoalStage ?? false) &&
      !(config.isLevelEntry ?? false) &&
      (config.startDistanceM ?? 0) === 0
    ) {
      const baseLand = config.stage.landscape;
      this.landscape = {
        left: {
          ...baseLand.left,
          archetype: 'canyonWalls',
          reliefScale: 24,
          transitionWidth: 16,
          noiseFrequency: 0.015,
        },
        right: {
          ...baseLand.right,
          archetype: 'canyonWalls',
          reliefScale: 24,
          transitionWidth: 16,
          noiseFrequency: 0.015,
        },
      };
    } else {
      this.landscape = config.stage.landscape;
    }
    this.seed = config.seed;
    const customPoly = config.customPolyline;
    this.isSideSpur = Boolean(config.isSideSpur);
    this.sideSpurSideSign = config.sideSpurSideSign ?? customPoly?.sideSign ?? 0;
    this.spurTheme = config.spurTheme ?? null;
    this.parentStartS = config.parentStartS ?? customPoly?.parentStartS ?? 0;
    this.parentEndS = config.parentEndS ?? customPoly?.parentEndS ?? 0;
    this.spurReliefStartS = customPoly?.reliefStartS ?? SIDE_SPUR_RELIEF_MIN_START_M;
    this.spurReliefEndS = customPoly?.reliefEndS ?? Math.max(60, config.length) - SIDE_SPUR_RELIEF_MIN_START_M;
    this.spurReliefRampM = customPoly?.reliefRampM ?? SIDE_SPUR_RELIEF_RAMP_M;
    this.featureStartInsideSpur = Boolean(config.featureStartInsideSpur);
    this.length = customPoly ? customPoly.length : Math.max(60, config.length);
    this.startDistanceM = Math.max(0, config.startDistanceM ?? 0);
    this.progressiveDifficulty = Boolean(config.progressiveDifficulty);
    this.treeDepth = config.treeDepth ?? 0;
    this.isGoalStage = Boolean(config.isGoalStage);
    this.isFinaleGoalStage = Boolean(config.isFinaleGoalStage);
    this.isLevelEntry = Boolean(config.isLevelEntry);
    this.goalBranchChoice = config.goalBranchChoice ?? null;
    this.branchCampaignTree = config.branchCampaignTree ?? null;
    this.branchProgressiveDifficulty = Boolean(config.branchProgressiveDifficulty);
    this.difficultyOverrides = config.difficultyOverrides ?? null;
    const inputPlan = config.pacingPlan ?? NEUTRAL_SEGMENT_PACING_PLAN;
    this.forkContract = inputPlan.forkContract;
    this.forkDifficultyRole = inputPlan.forkDifficultyRole;
    const difficultyTuning = config.difficultyTuning ?? PROGRESSIVE_DIFFICULTY_TUNING;
    this.skirtWidth = customPoly ? customPoly.skirtWidth : config.stage.terrain.skirtWidth;
    const extraHalfWidthM = this.isGoalStage
      ? 0
      : this.difficultyOverrides !== null
        ? Math.max(0, this.difficultyOverrides.extraHalfWidthM)
        : computeProgressiveExtraHalfWidthM(
            this.startDistanceM,
            this.progressiveDifficulty,
            difficultyTuning,
          );
    const defaultHalfWidth = this.isGoalStage
      ? GOAL_STAGE_HALF_WIDTH_M
      : 0.5 * (config.stage.terrain.halfWidth[0] + config.stage.terrain.halfWidth[1]) +
        extraHalfWidthM;
    this.endHalfWidthValue = customPoly
      ? customPoly.endHalfWidth
      : (config.endHalfWidth ?? defaultHalfWidth);

    this._fork = {
      hasFork: config.hasFork,
      leftStageId: config.leftStageId,
      rightStageId: config.rightStageId,
      ...(config.leftContract ? { leftContract: config.leftContract } : {}),
      ...(config.rightContract ? { rightContract: config.rightContract } : {}),
      ...(config.leftDifficultyRole !== undefined
        ? { leftDifficultyRole: config.leftDifficultyRole }
        : {}),
      ...(config.rightDifficultyRole !== undefined
        ? { rightDifficultyRole: config.rightDifficultyRole }
        : {}),
      isForkChild: config.isForkChild,
      forkSide: config.forkSide,
      innerWallRampLength: config.isLevelEntry ? 30 : INNER_WALL_RAMP_LENGTH_M,
      seamNoseRadius: SEAM_NOSE_RADIUS_M,
      seamWorldX: config.seamWorldX,
      seamWorldY: config.seamWorldY,
      seamWorldZ: config.seamWorldZ,
      seamYawRad: config.seamYawRad,
    };

    // Derive spine RNG strictly from '.fork("spine")' so gameplay promotion RNG is independent
    const rng = new SeededRng(config.seed).fork('spine');
    const waveRng = rng.fork('slope_waves');
    this.mogulPhaseA = rng.nextRange(0, Math.PI * 2);
    this.mogulPhaseB = rng.nextRange(0, Math.PI * 2);
    this.mogulAmplitude =
      this.isGoalStage || this.isLevelEntry ? 0 : config.stage.terrain.mogulDensity * 0.52;
    this.pisteWavePhaseA = waveRng.nextRange(0, Math.PI * 2);
    this.pisteWavePhaseB = waveRng.nextRange(0, Math.PI * 2);
    this.pisteWaveAmplitude = this.isGoalStage
      ? 0
      : this.isLevelEntry
        ? 0.2
        : clamp(config.stage.terrain.rollerAmplitude * 0.25, 0.35, 0.9);

    const rolledHalfWidth =
      rng.nextRange(config.stage.terrain.halfWidth[0], config.stage.terrain.halfWidth[1]) +
      extraHalfWidthM;
    const baseHalfWidth = this.isGoalStage
      ? GOAL_STAGE_HALF_WIDTH_M
      : this.isLevelEntry
        ? resolveLevelEntryHalfWidthM(config.branchCampaignTree?.entryHalfWidthM, rolledHalfWidth)
        : rolledHalfWidth;

    // Optional Model B inline IslandDivider (placed safely away from start & fork runway)
    const sf = config.stageTerrainFeature ?? null;
    let wantsDivider = false;
    if (!this.isGoalStage && !this.isLevelEntry && !this.isSideSpur && this.length >= 220) {
      const dividerFallbackChance =
        config.stage.layout.islandDividerChance ??
        sanitizeUnitProbability(config.stage.terrainFeatures?.macroFeatureWeights?.islandDivider);
      if (terrainExperiment !== null) {
        wantsDivider =
          terrainExperiment.kind === 'terracedCliffs' &&
          (config.allowIslandDivider ?? true) &&
          rng.nextBool(dividerFallbackChance);
      } else if (sf !== null) {
        wantsDivider = sf.macro.kind === 'islandDivider' && (config.allowIslandDivider ?? true);
      } else {
        wantsDivider =
          (config.allowIslandDivider ?? true) &&
          rng.nextBool(dividerFallbackChance);
      }
    }

    let divider: IslandDividerConfig | null = null;
    if (wantsDivider) {
      const divStart = rng.nextRange(55, 85);
      const divLen = rng.nextRange(75, Math.min(115, this.length - divStart - 75));
      if (divLen >= 65) {
        const iceLeft = rng.nextBool(0.5);
        const hasIceLane = config.stage.terrain.icePatchChance >= 0.2;
        const primarySurface: PisteSurfaceType = hasIceLane ? 'ice' : 'packed';
        const secondarySurface: PisteSurfaceType = hasIceLane ? 'packed' : 'powder';
        divider = {
          startS: divStart,
          endS: divStart + divLen,
          // G3: Flattened IslandDivider (maxHeight 1.25m, maxHalfWidth [3.0, 3.8]m -> <= 42 deg slope)
          maxHalfWidth: rng.nextRange(3.0, 3.8),
          maxHeight: 1.25,
          leftLaneSurface: iceLeft ? primarySurface : secondarySurface,
          rightLaneSurface: iceLeft ? secondarySurface : primarySurface,
        };
      }
    }
    this.divider = divider;

    if (this.isSideSpur) {
      this.hasBankedBerms = false;
      this.rolledSideSpurTheme = null;
      this.featureOffsetX = 0;
      this.featureCrevasseCrossing = 'bridge';
      this.featureBridgeStyle = 'arch';
      if (this.spurTheme === 'treeHalfpipe') {
        this.pisteFeatureKind = 'halfpipe';
        this.featureStartS = this.spurReliefStartS;
        this.featureEndS = this.spurReliefEndS;
      } else if (this.spurTheme === 'powderGully') {
        this.pisteFeatureKind = 'powderGully';
        this.featureStartS = this.spurReliefStartS;
        this.featureEndS = this.spurReliefEndS;
      } else {
        this.pisteFeatureKind = 'none';
        this.featureStartS = 0;
        this.featureEndS = 0;
      }
    } else if (terrainExperiment !== null) {
      this.rolledSideSpurTheme = null;
      if (terrainExperiment.kind === 'bankedBerm') {
        this.pisteFeatureKind = 'none';
        this.hasBankedBerms = !this.isGoalStage && !this.isLevelEntry;
        this.featureStartS = 0;
        this.featureEndS = 0;
        this.featureOffsetX = 0;
        this.featureCrevasseCrossing = 'bridge';
        this.featureBridgeStyle = 'arch';
      } else {
        this.hasBankedBerms = false;
        const isRootOnlyFeature = terrainExperiment.kind === 'crevasse';
        const canApplyPisteFeature =
          !this.isGoalStage &&
          !this.isLevelEntry &&
          terrainExperiment.kind !== 'terracedCliffs' &&
          terrainExperiment.kind !== 'sideSpur' &&
          (!isRootOnlyFeature || (!config.isForkChild && this.startDistanceM === 0));
        this.pisteFeatureKind = canApplyPisteFeature ? terrainExperiment.kind : 'none';
        if (this.pisteFeatureKind === 'halfpipe') {
          this.featureStartS = 32;
          this.featureEndS = Math.min(this.length - 76, 172);
        } else if (this.pisteFeatureKind === 'crevasse') {
          this.featureStartS = 72;
          this.featureEndS = 100;
        } else {
          this.featureStartS = 0;
          this.featureEndS = 0;
        }
        if (this.pisteFeatureKind === 'crevasse' && terrainExperiment.kind === 'crevasse') {
          this.featureCrevasseCrossing = terrainExperiment.crossing ?? 'bridge';
          this.featureBridgeStyle =
            terrainExperiment.bridgeStyle ??
            (new SeededRng(config.seed).fork('crevasse_bridge_style').nextBool(0.5)
              ? 'suspension'
              : 'arch');
          const maxOff = Math.max(0, baseHalfWidth - 5.0);
          const defaultOff = this.featureCrevasseCrossing === 'bridge' ? -4.8 : 4.2;
          this.featureOffsetX = clamp(terrainExperiment.offsetX ?? defaultOff, -maxOff, maxOff);
        } else {
          this.featureOffsetX = 0;
          this.featureCrevasseCrossing = 'bridge';
          this.featureBridgeStyle = 'arch';
        }
      }
    } else if (sf !== null) {
      const eligibleBase = !this.isGoalStage && !this.isLevelEntry;
      this.hasBankedBerms = eligibleBase && sf.bankedBerm && this.length >= 200;
      const macro = sf.macro;
      this.rolledSideSpurTheme =
        eligibleBase && macro.kind === 'sideSpur' ? macro.spurTheme : null;
      let appliedKind: TrailSpine['pisteFeatureKind'] = 'none';
      let fStart = 0;
      let fEnd = 0;
      let fOffsetX = 0;
      let fCrossing: CrevasseCrossingKind = 'bridge';
      let fBridgeStyle: CrevasseBridgeStyle = 'arch';

      if (eligibleBase) {
        if (macro.kind === 'halfpipe' && this.length >= 220) {
          appliedKind = 'halfpipe';
          fStart = 58;
          fEnd = Math.min(this.length - 76, 192);
        } else if (
          macro.kind === 'crevasse' &&
          this.length >= 220 &&
          macro.startS >= 72 &&
          macro.endS <= this.length - 80 &&
          macro.endS - macro.startS >= 24
        ) {
          appliedKind = 'crevasse';
          fStart = macro.startS;
          fEnd = macro.endS;
          fCrossing = macro.crossing;
          fBridgeStyle = macro.bridgeStyle;
          const maxOff = Math.min(5.2, Math.max(0, baseHalfWidth - 5.2));
          fOffsetX = clamp(macro.offsetFrac * maxOff, -maxOff, maxOff);
        }
      }

      this.pisteFeatureKind = appliedKind;
      this.featureStartS = fStart;
      this.featureEndS = fEnd;
      this.featureOffsetX = fOffsetX;
      this.featureCrevasseCrossing = fCrossing;
      this.featureBridgeStyle = fBridgeStyle;
    } else {
      this.pisteFeatureKind = 'none';
      this.hasBankedBerms = false;
      this.rolledSideSpurTheme = null;
      this.featureStartS = 0;
      this.featureEndS = 0;
      this.featureOffsetX = 0;
      this.featureCrevasseCrossing = 'bridge';
      this.featureBridgeStyle = 'arch';
    }

    if (!this.isGoalStage && !this.isLevelEntry && !this.isSideSpur) {
      this.tier1CooldownHistory = pushTier1Cooldown(
        inputPlan.tier1CooldownHistory,
        this.getRealizedMacroFeatureKind(),
      );
    } else {
      this.tier1CooldownHistory = [];
    }
    this.pacingPlan = {
      forkContract: inputPlan.forkContract,
      forkDifficultyRole: inputPlan.forkDifficultyRole,
      chapterPhase: inputPlan.chapterPhase,
      courierEnvelope:
        inputPlan.courierEnvelope ??
        resolveBandCourierEnvelope(this.branchCampaignTree?.recommendedSkierId),
      tier1CooldownHistory: this.tier1CooldownHistory,
    };

    const pinchSpec = config.stage.terrain.narrowPinch;
    const narrowPinches: NarrowPinchSpan[] = [];
    if (
      customPoly === undefined &&
      pinchSpec !== undefined &&
      !this.isGoalStage &&
      !this.isLevelEntry &&
      !this.isSideSpur &&
      terrainExperiment === null &&
      this.pisteFeatureKind !== 'crevasse' &&
      this.pisteFeatureKind !== 'halfpipe' &&
      this.length >= 260
    ) {
      const pinchRng = new SeededRng(config.seed).fork('narrow_pinch');
      let winMinS = config.isForkChild ? 85 : 70;
      let winMaxS = config.hasFork ? this.length - 105 : this.length - 75;
      if (divider !== null) {
        winMinS = Math.max(winMinS, divider.endS + 26);
      }
      const hasSideSpur = this.rolledSideSpurTheme !== null;
      if (hasSideSpur) {
        // Keep side-spur peel-off mouth [55..145] and rejoin mouth [300..460] at full width.
        winMinS = Math.max(winMinS, 165);
        winMaxS = Math.min(winMaxS, 295);
      }
      const availLen = winMaxS - winMinS;
      const minSpan = Math.min(pinchSpec.spanM[0], pinchSpec.spanM[1]);
      const maxTargetCap = baseHalfWidth - 1.5;
      if (availLen >= minSpan && maxTargetCap >= 2.8 && maxTargetCap < baseHalfWidth - 0.8) {
        const minCount = clamp(Math.floor(pinchSpec.countRange[0]), 1, 2);
        const maxCount = clamp(Math.floor(pinchSpec.countRange[1]), minCount, 2);
        const desiredCount = hasSideSpur ? 1 : pinchRng.nextInt(minCount, maxCount + 1);
        const gapM = 60;
        const actualCount = desiredCount >= 2 && availLen >= 2 * minSpan + gapM ? 2 : 1;
        if (actualCount === 1) {
          const spanCap = Math.min(pinchSpec.spanM[1], availLen);
          const span = pinchRng.nextRange(minSpan, Math.max(minSpan, spanCap));
          const startS = pinchRng.nextRange(winMinS, Math.max(winMinS, winMaxS - span));
          const rawTarget = pinchRng.nextRange(
            pinchSpec.minHalfWidth[0],
            pinchSpec.minHalfWidth[1],
          );
          const targetHw = clamp(rawTarget, 2.8, maxTargetCap);
          if (targetHw < baseHalfWidth - 0.8) {
            narrowPinches.push({
              startS,
              endS: startS + span,
              rampM: Math.min(pinchSpec.rampM, span * 0.45),
              targetHalfWidth: targetHw,
            });
          }
        } else {
          const slotLen = (availLen - gapM) * 0.5;
          for (let p = 0; p < 2; p++) {
            const slotMin = winMinS + p * (slotLen + gapM);
            const slotMax = slotMin + slotLen;
            const spanCap = Math.min(pinchSpec.spanM[1], slotLen);
            const span = pinchRng.nextRange(minSpan, Math.max(minSpan, spanCap));
            const startS = pinchRng.nextRange(slotMin, Math.max(slotMin, slotMax - span));
            const rawTarget = pinchRng.nextRange(
              pinchSpec.minHalfWidth[0],
              pinchSpec.minHalfWidth[1],
            );
            const targetHw = clamp(rawTarget, 2.8, maxTargetCap);
            if (targetHw < baseHalfWidth - 0.8) {
              narrowPinches.push({
                startS,
                endS: startS + span,
                rampM: Math.min(pinchSpec.rampM, span * 0.45),
                targetHalfWidth: targetHw,
              });
            }
          }
        }
      }
    }
    this.narrowPinches = narrowPinches;

    let minX = config.startPosX;
    let maxX = config.startPosX;
    let minZ = config.startPosZ;
    let maxZ = config.startPosZ;
    let maxHalfWidth = 0;

    if (customPoly !== undefined) {
      this.tightTurnMotif = 'none';
      this.lutStep = customPoly.lutStep;
      this.lutCount = customPoly.lutCount;
      this.lutPosX = customPoly.lutPosX;
      this.lutPosY = customPoly.lutPosY;
      this.lutPosZ = customPoly.lutPosZ;
      this.lutYaw = customPoly.lutYaw;
      this.lutPitch = customPoly.lutPitch;
      this.lutBank = customPoly.lutBank;
      this.lutCurvature = customPoly.lutCurvature;
      this.lutHalfWidth = customPoly.lutHalfWidth;
      this.lutDividerHalfWidth = customPoly.lutDividerHalfWidth;
      this.lutParentS = customPoly.lutParentS ?? null;
      this.lutParentD = customPoly.lutParentD ?? null;
      this.lutParentYaw = customPoly.lutParentYaw ?? null;
      this.lutParentPitch = customPoly.lutParentPitch ?? null;
      this.lutParentHw = customPoly.lutParentHw ?? null;
      this.overlapParentWaves = customPoly.overlapParentWaves ?? null;
      minX = customPoly.minX;
      maxX = customPoly.maxX;
      minZ = customPoly.minZ;
      maxZ = customPoly.maxZ;
      maxHalfWidth = customPoly.maxHalfWidth;
    } else {
      this.lutParentS = null;
      this.lutParentD = null;
      this.lutParentYaw = null;
      this.lutParentPitch = null;
      this.lutParentHw = null;
      this.overlapParentWaves = null;

      // Generate smooth S-curve curvature lobes directly into shared build context
      const ctx = SPINE_BUILD_CTX;
      const isStraightFeatureKind = this.pisteFeatureKind === 'crevasse';
      const isStraightFeatureRoot = terrainExperiment !== null && isStraightFeatureKind;
      const useLocalStraightNotch = !isStraightFeatureRoot && isStraightFeatureKind;
      const isForcedBermRoot =
        terrainExperiment?.kind === 'bankedBerm' &&
        terrainExperiment.forceCurveK !== undefined &&
        !config.isForkChild &&
        !this.isGoalStage &&
        !this.isLevelEntry &&
        this.startDistanceM === 0;
      ctx.forceCurveOverride = isForcedBermRoot || isStraightFeatureRoot;
      ctx.hasStraightFeatureSpan = useLocalStraightNotch;
      ctx.straightSpanStartS = useLocalStraightNotch
        ? this.featureCrevasseCrossing === 'jump'
          ? Math.max(60, this.featureStartS - 38)
          : Math.max(76, this.featureStartS - 20)
        : 0;
      ctx.straightSpanEndS = useLocalStraightNotch ? this.featureEndS : 0;
      if (useLocalStraightNotch && this.featureCrevasseCrossing === 'bridge') {
        // Reach full pitch flattening ~52 m upstream of bridge crevasse lips via a smooth ~36 m
        // quintic ramp clamped after s = 18 m so the G1 fork-seam lock stays undisturbed.
        const pitchFlatFullS = Math.max(24, this.featureStartS - 52);
        ctx.pitchFlatFullS = pitchFlatFullS;
        ctx.pitchFlatRampStartS = Math.min(pitchFlatFullS - 6, Math.max(18, pitchFlatFullS - 36));
        ctx.pitchFlatEndS = this.featureEndS + 4;
        ctx.pitchFlatRampOutEndS = this.featureEndS + 28;
      } else if (useLocalStraightNotch) {
        // Preserve exact prior pitch notch on jump crevasses (already starts at featureStartS - 38).
        ctx.pitchFlatRampStartS = ctx.straightSpanStartS - 16;
        ctx.pitchFlatFullS = ctx.straightSpanStartS - 4;
        ctx.pitchFlatEndS = ctx.straightSpanEndS + 4;
        ctx.pitchFlatRampOutEndS = ctx.straightSpanEndS + 16;
      } else {
        ctx.pitchFlatRampStartS = 0;
        ctx.pitchFlatFullS = 0;
        ctx.pitchFlatEndS = 0;
        ctx.pitchFlatRampOutEndS = 0;
      }
      const pacingBudget =
        this.pacingPlan.forkContract !== null || this.pacingPlan.chapterPhase !== null
          ? composeSegmentBudget(this.pacingPlan.forkContract, this.pacingPlan.chapterPhase)
          : null;
      if (isStraightFeatureRoot) {
        ctx.lobeCount = 0;
      } else if (isForcedBermRoot && terrainExperiment.kind === 'bankedBerm') {
        const safeMaxK = SAFE_CURVATURE_RATIO / Math.max(1, baseHalfWidth + this.skirtWidth);
        ctx.lobeCount = 1;
        ctx.lobeCenterS[0] = 85;
        ctx.lobeInvSigma[0] = 1 / 28;
        ctx.lobeAmp[0] = clamp(terrainExperiment.forceCurveK!, -safeMaxK, safeMaxK);
      } else {
        const lobeCount = this.isGoalStage || this.isLevelEntry ? 0 : 3;
        const curveMult =
          pacingBudget !== null && config.stage.terrain.tightTurns === undefined
            ? pacingBudget.curveStrengthMult
            : 1.0;
        const minK =
          curveMult !== 1.0
            ? config.stage.terrain.curveStrength[0] * curveMult
            : config.stage.terrain.curveStrength[0];
        const maxK =
          curveMult !== 1.0
            ? config.stage.terrain.curveStrength[1] * curveMult
            : config.stage.terrain.curveStrength[1];
        const startSign =
          config.forkSide === 'left' ? 1 : config.forkSide === 'right' ? -1 : rng.nextBool(0.5) ? 1 : -1;
        ctx.lobeCount = lobeCount;
        for (let i = 0; i < lobeCount; i++) {
          const tCenter = (i + 0.5) / lobeCount;
          ctx.lobeCenterS[i] = lerp(45, this.length - 70, tCenter) + rng.nextRange(-12, 12);
          ctx.lobeInvSigma[i] = 1 / rng.nextRange(24, 38);
          const sign = i % 2 === 0 ? startSign : -startSign;
          ctx.lobeAmp[i] = sign * rng.nextRange(minK, maxK);
        }
      }

      // Generate pitch roller/crest harmonics (owned strictly by StageDef + chapter/progressive scale)
      const pitchScale = this.isGoalStage
        ? 1.0
        : this.difficultyOverrides !== null
          ? clamp(this.difficultyOverrides.pitchScale, 0.5, 1.35)
          : computeProgressivePitchScale(
              this.startDistanceM,
              this.progressiveDifficulty,
              difficultyTuning,
            );
      const pitchMinDeg = config.stage.terrain.pitchDeg[0] * pitchScale;
      const pitchMaxDeg = config.stage.terrain.pitchDeg[1] * pitchScale;
      const basePitchDeg = lerp(pitchMinDeg, pitchMaxDeg, 0.5);
      const rollerBoostDeg = clamp(config.stage.terrain.rollerAmplitude * 1.15, 1.2, 4.2);
      const pitchSwingDeg = Math.max(2.5, (pitchMaxDeg - pitchMinDeg) * 0.5 + rollerBoostDeg);
      const endPitchDeg = lerp(pitchMinDeg, pitchMaxDeg, 0.45);
      const endPitchTargetRad = -degToRad(endPitchDeg);
      const rollerFreq = config.stage.terrain.rollerFrequency;
      const pitchPhaseA = rng.nextRange(0, Math.PI * 2);
      const pitchPhaseB = rng.nextRange(0, Math.PI * 2);
      const pitchPhaseC = waveRng.nextRange(0, Math.PI * 2);

      // Pre-integrate spine LUT
      this.lutStep = SPINE_LUT_STEP_M;
      this.lutCount = Math.ceil(this.length / this.lutStep) + 1;
      this.lutPosX = new Float64Array(this.lutCount);
      this.lutPosY = new Float64Array(this.lutCount);
      this.lutPosZ = new Float64Array(this.lutCount);
      this.lutYaw = new Float32Array(this.lutCount);
      this.lutPitch = new Float32Array(this.lutCount);
      this.lutBank = new Float32Array(this.lutCount);
      this.lutCurvature = new Float32Array(this.lutCount);
      this.lutHalfWidth = new Float32Array(this.lutCount);
      this.lutDividerHalfWidth = new Float32Array(this.lutCount);

      // Pre-filter avoidSpines once against this spine's generous reachable AABB so the LUT loop
      // only tests ~3-6 nearby spines instead of all ~44 ghosts (cuts soak50km spine build time by ~5x).
      const rawAvoidSpines = config.avoidSpines;
      ctx.avoidSpines.length = 0;
      try {
        let avoidCount = 0;
        let hasTwinInAvoid = false;
        if (rawAvoidSpines && rawAvoidSpines.length > 0) {
          if (rawAvoidSpines.length > ctx.avoidInitSideSign.length) {
            const cap = Math.max(64, rawAvoidSpines.length * 2);
            ctx.avoidInitSideSign = new Int8Array(cap);
            ctx.avoidIsTwin = new Uint8Array(cap);
          }
          const reachMinX = config.startPosX - this.length - 260;
          const reachMaxX = config.startPosX + this.length + 260;
          const reachMinZ = config.startPosZ - this.length - 260;
          const reachMaxZ = config.startPosZ + 260;
          const sR0X = Math.cos(config.startYawRad);
          const sR0Z = -Math.sin(config.startYawRad);
          for (let a = 0; a < rawAvoidSpines.length; a++) {
            const other = rawAvoidSpines[a]!;
            if (
              other.boundsMaxX < reachMinX ||
              other.boundsMinX > reachMaxX ||
              other.boundsMaxZ < reachMinZ ||
              other.boundsMinZ > reachMaxZ
            ) {
              continue;
            }
            other.projectXZ(config.startPosX, config.startPosZ, BUILD_AVOID_PROJ_SCRATCH);
            const dot =
              (config.startPosX - BUILD_AVOID_PROJ_SCRATCH.spineX) * sR0X +
              (config.startPosZ - BUILD_AVOID_PROJ_SCRATCH.spineZ) * sR0Z;
            ctx.avoidInitSideSign[avoidCount] = Math.abs(dot) > 1.0 ? (dot >= 0 ? -1 : 1) : 0;
            const isTwin =
              config.isForkChild &&
              other.fork.isForkChild &&
              (config.parentId != null && other.parentId != null
                ? config.parentId === other.parentId
                : Math.hypot(
                    config.startPosX - other.lutPosX[0]!,
                    config.startPosZ - other.lutPosZ[0]!,
                  ) <
                  Math.max(config.startHalfWidth, other.lutHalfWidth[0]!) * 4 + 4);
            ctx.avoidIsTwin[avoidCount] = isTwin ? 1 : 0;
            if (
              isTwin &&
              config.parentId != null &&
              other.parentId != null &&
              config.parentId === other.parentId
            ) {
              hasTwinInAvoid = true;
            }
            ctx.avoidSpines.push(other);
            avoidCount++;
          }
        }
        ctx.avoidCount = avoidCount;

        const sepSign = config.forkSide === 'left' ? 1 : config.forkSide === 'right' ? -1 : 0;
        const shellPushCapRad = clamp(
          config.maxBranchYawRad ?? degToRad(52),
          degToRad(24),
          degToRad(56),
        );
        const isOuterWing = shellPushCapRad >= degToRad(52);
        const isMidRib = !isOuterWing && shellPushCapRad >= degToRad(40) && shellPushCapRad < degToRad(45);
        const isOuterInnerRib = !isOuterWing && shellPushCapRad >= degToRad(45);
        const midBranchYawRad =
          config.targetBranchYawRad !== undefined
            ? clamp(config.targetBranchYawRad, -degToRad(49), degToRad(49))
            : config.isForkChild && sepSign !== 0
              ? clamp(config.seamYawRad * 0.75 + sepSign * degToRad(18), -degToRad(48), degToRad(48))
              : clamp(config.startYawRad * 0.65, -degToRad(24), degToRad(24));
        const leadsToGoalStage =
          !this.isGoalStage &&
          !this.isLevelEntry &&
          !config.hasFork &&
          this.branchCampaignTree !== null &&
          this.treeDepth >= this.branchCampaignTree.treeDepth;
        const exitBranchYawRad = leadsToGoalStage
          ? clamp(midBranchYawRad, -degToRad(16), degToRad(16))
          : clamp(midBranchYawRad, -degToRad(35), degToRad(35));
        const bisectorYawRad = config.bisectorYawRad ?? config.seamYawRad * 0.75;
        const cousinDodgeRad = isMidRib ? degToRad(8) : isOuterInnerRib ? degToRad(9) : degToRad(23);
        const maxPushAbsRad = isOuterWing
          ? degToRad(55)
          : isOuterInnerRib
            ? degToRad(42)
            : isMidRib
              ? degToRad(25)
              : degToRad(28);
        const maxCousinPushLeftRad = isOuterWing
          ? degToRad(55)
          : Math.min(maxPushAbsRad, midBranchYawRad + cousinDodgeRad);
        const maxCousinPushRightRad = isOuterWing
          ? -degToRad(55)
          : Math.max(-maxPushAbsRad, midBranchYawRad - cousinDodgeRad);
        const maxTwinPushAbsRad = isMidRib ? degToRad(36) : degToRad(55);

        ctx.isGoalStage = this.isGoalStage;
        ctx.isLevelEntry = this.isLevelEntry;
        ctx.isForkChild = config.isForkChild;
        ctx.hasFork = config.hasFork;
        ctx.length = this.length;
        ctx.skirtWidth = this.skirtWidth;
        ctx.startHalfWidth = config.startHalfWidth;
        ctx.baseHalfWidth = baseHalfWidth;
        ctx.endHalfWidthValue = this.endHalfWidthValue;
        ctx.hasDivider = divider !== null;
        ctx.dividerStartS = divider !== null ? divider.startS : 0;
        ctx.dividerEndS = divider !== null ? divider.endS : 0;
        ctx.dividerMaxHalfWidth = divider !== null ? divider.maxHalfWidth : 0;
        const pCount = Math.min(2, this.narrowPinches.length);
        ctx.pinchCount = pCount;
        for (let pi = 0; pi < pCount; pi++) {
          const p = this.narrowPinches[pi]!;
          ctx.pinchStartS[pi] = p.startS;
          ctx.pinchEndS[pi] = p.endS;
          ctx.pinchRampM[pi] = p.rampM;
          ctx.pinchTargetHw[pi] = p.targetHalfWidth;
        }
        ctx.sepSign = sepSign;
        ctx.midBranchYawRad = midBranchYawRad;
        ctx.exitBranchYawRad = exitBranchYawRad;
        ctx.leadsToGoalStage = leadsToGoalStage;
        ctx.seamWorldX = config.seamWorldX;
        ctx.seamWorldZ = config.seamWorldZ;
        ctx.seamYawRad = config.seamYawRad;
        const clampedBisectorRad = clamp(
          bisectorYawRad,
          config.seamYawRad - degToRad(14),
          config.seamYawRad + degToRad(14),
        );
        ctx.clampedBisectorRad = clampedBisectorRad;
        ctx.clampedBisectorRightX = Math.cos(clampedBisectorRad);
        ctx.clampedBisectorRightZ = -Math.sin(clampedBisectorRad);
        ctx.divEndS = hasTwinInAvoid
          ? Math.min(115, this.length - 45)
          : Math.min(165, this.length - 45);
        ctx.startPitchRad = config.startPitchRad;
        ctx.endPitchTargetRad = endPitchTargetRad;
        ctx.basePitchDeg = basePitchDeg;
        ctx.basePitchRad = basePitchDeg * (Math.PI / 180);
        ctx.entryCruisePitchRad = -degToRad(clamp(basePitchDeg * 0.65, 7.5, 10.5));
        ctx.pitchSwingDeg = pitchSwingDeg;
        ctx.rollerFreqTwoPi = rollerFreq * Math.PI * 2;
        ctx.pitchPhaseA = pitchPhaseA;
        ctx.pitchPhaseB = pitchPhaseB;
        ctx.pitchPhaseC = pitchPhaseC;
        ctx.startPosX = config.startPosX;
        ctx.startPosY = config.startPosY;
        ctx.startPosZ = config.startPosZ;
        ctx.startYawRad = config.startYawRad;
        ctx.bankFactor20 = config.stage.terrain.bankingFactor * 20.0;
        ctx.maxTwinPushAbsRad = maxTwinPushAbsRad;
        ctx.maxCousinPushLeftRad = maxCousinPushLeftRad;
        ctx.maxCousinPushRightRad = maxCousinPushRightRad;

        let rolledTightTurnMotif: TightTurnMotifKind | 'none' = 'none';
        const tightSpec = config.stage.terrain.tightTurns;
        const halfStepCount = this.lutCount * 2;
        if (
          tightSpec !== undefined &&
          !this.isGoalStage &&
          !this.isLevelEntry &&
          !this.isSideSpur &&
          terrainExperiment === null &&
          !ctx.forceCurveOverride &&
          halfStepCount <= ctx.tightKByHalfStep.length
        ) {
          const baseWinStart = config.isForkChild ? 100 : 65;
          const baseWinEnd = this.length - (config.hasFork || leadsToGoalStage ? 108 : 80);
          let wStart = baseWinStart;
          let wEnd = baseWinEnd;
          if (ctx.hasStraightFeatureSpan) {
            const upStart = baseWinStart;
            const upEnd = ctx.straightSpanStartS - 45;
            const downMargin = this.featureCrevasseCrossing === 'jump' ? 48 : 32;
            const downStart = Math.max(baseWinStart, ctx.straightSpanEndS + downMargin);
            const downEnd = baseWinEnd;
            if (downEnd - downStart >= upEnd - upStart) {
              wStart = downStart;
              wEnd = downEnd;
            } else {
              wStart = upStart;
              wEnd = upEnd;
            }
          } else {
            if (this.pisteFeatureKind === 'halfpipe') {
              wStart = Math.max(wStart, this.featureEndS + 24);
            }
            if (divider !== null) {
              wStart = Math.max(wStart, divider.endS + 20);
            }
          }
          const tightRng = new SeededRng(config.seed).fork('tight_turns');
          rolledTightTurnMotif = fillTightTurnTables(
            ctx,
            tightSpec,
            halfStepCount,
            0.5 * this.lutStep,
            wStart,
            wEnd,
            baseHalfWidth,
            this.skirtWidth,
            this.rolledSideSpurTheme !== null,
            pacingBudget !== null ? pacingBudget.curveStrengthMult : 1.0,
            config.isForkChild,
            sepSign,
            midBranchYawRad,
            isMidRib || isOuterInnerRib,
            tightRng,
          );
        } else {
          ctx.hasTightTurns = false;
          ctx.pinchCurvatureDamp = 0.65;
        }
        this.tightTurnMotif = rolledTightTurnMotif;

        integrateSpineLut(
          ctx,
          this.lutCount,
          this.lutStep,
          this.lutPosX,
          this.lutPosY,
          this.lutPosZ,
          this.lutYaw,
          this.lutPitch,
          this.lutBank,
          this.lutCurvature,
          this.lutHalfWidth,
          this.lutDividerHalfWidth,
        );
        minX = ctx.outMinX;
        maxX = ctx.outMaxX;
        minZ = ctx.outMinZ;
        maxZ = ctx.outMaxZ;
        maxHalfWidth = ctx.outMaxHalfWidth;
      } finally {
        // Release spine references held in shared scratch array even if construction throws
        ctx.avoidSpines.length = 0;
        ctx.pinchCount = 0;
        ctx.hasTightTurns = false;
        ctx.pinchCurvatureDamp = 0.65;
      }
    }

    this.lutSinPitch = new Float32Array(this.lutCount);
    for (let i = 0; i < this.lutCount; i++) {
      this.lutSinPitch[i] = Math.sin(this.lutPitch[i]!);
    }

    this.surfaceState = {
      length: this.length,
      skirtWidth: this.skirtWidth,
      isSideSpur: this.isSideSpur,
      spurReliefStartS: this.spurReliefStartS,
      spurReliefEndS: this.spurReliefEndS,
      spurReliefRampM: this.spurReliefRampM,
      divider: this.divider,
      narrowPinches: this.narrowPinches,
      pisteFeatureKind: this.pisteFeatureKind,
      hasBankedBerms: this.hasBankedBerms,
      featureStartS: this.featureStartS,
      featureEndS: this.featureEndS,
      mogulPhaseA: this.mogulPhaseA,
      mogulPhaseB: this.mogulPhaseB,
      mogulAmplitude: this.mogulAmplitude,
      pisteWavePhaseA: this.pisteWavePhaseA,
      pisteWavePhaseB: this.pisteWavePhaseB,
      pisteWaveAmplitude: this.pisteWaveAmplitude,
      forkIsForkChild: this._fork.isForkChild,
      forkSide: this._fork.forkSide,
      forkInnerWallRampLength: this._fork.innerWallRampLength,
      lutStep: this.lutStep,
      lutCount: this.lutCount,
      lutYaw: this.lutYaw,
      lutCurvature: this.lutCurvature,
      lutParentS: this.lutParentS,
      lutParentD: this.lutParentD,
      lutParentYaw: this.lutParentYaw,
      lutParentPitch: this.lutParentPitch,
      lutParentHw: this.lutParentHw,
      overlapParentWaves: this.overlapParentWaves,
      spurBermDampStartS: 0,
      spurBermDampEndS: 0,
      spurBermDampSideSign: 0,
      halfpipeFramingScratch: createHalfpipeFramingOut(),
      localHeightScratch: {
        h: 0,
        inCorridor: true,
        inDivider: false,
        dividerMask: 0,
        isInnerFork: false,
        surfacePisteMask: 1,
        inCutoutChasm: false,
        cutoutChasmDepth: 0,
      },
    };

    let maxHalfWidthSlope = 0;
    for (let i = 1; i < this.lutCount; i++) {
      const prevS = (i - 1) * this.lutStep;
      const curS = i === this.lutCount - 1 ? this.length : i * this.lutStep;
      const ds = Math.max(1e-4, curS - prevS);
      const hwSlope = Math.abs(this.lutHalfWidth[i]! - this.lutHalfWidth[i - 1]!) / ds;
      if (hwSlope > maxHalfWidthSlope) maxHalfWidthSlope = hwSlope;
    }
    this.maxHalfWidth = maxHalfWidth;
    this.maxHalfWidthSlope = maxHalfWidthSlope;

    const boundsPad = maxHalfWidth + Math.max(this.skirtWidth, customPoly ? 14 : 0) + 2;
    this._boundsMinX = minX - boundsPad;
    this._boundsMaxX = maxX + boundsPad;
    this._boundsMinZ = minZ - boundsPad;
    this._boundsMaxZ = maxZ + boundsPad;

    const lastIdx = this.lutCount - 1;
    this.endYawRad = this.lutYaw[lastIdx]!;
    this.endPitchRad = this.lutPitch[lastIdx]!;

    // Ensure fork seam world anchor matches the actual exit seam at s = length
    if (this._fork.hasFork) {
      this._fork.seamWorldX = this.lutPosX[lastIdx]!;
      this._fork.seamWorldY = this.lutPosY[lastIdx]!;
      this._fork.seamWorldZ = this.lutPosZ[lastIdx]!;
      this._fork.seamYawRad = this.endYawRad;
    }

    // Build ~3m centerline polyline directly from pre-integrated 1m LUT (zero trig)
    this.polyStep = POLYLINE_SPACING_M;
    this.polyCount = Math.ceil(this.length / this.polyStep) + 1;
    this.polyS = new Float32Array(this.polyCount);
    this.polyX = new Float64Array(this.polyCount);
    this.polyY = new Float64Array(this.polyCount);
    this.polyZ = new Float64Array(this.polyCount);
    const polyStride = Math.round(this.polyStep / this.lutStep);
    for (let i = 0; i < this.polyCount; i++) {
      const isLast = i === this.polyCount - 1;
      const idx = isLast ? lastIdx : Math.min(lastIdx, i * polyStride);
      this.polyS[i] = isLast ? this.length : i * this.polyStep;
      this.polyX[i] = this.lutPosX[idx]!;
      this.polyY[i] = this.lutPosY[idx]!;
      this.polyZ[i] = this.lutPosZ[idx]!;
    }

    // Build Model 3 coarse ~16m midpoint-spaced macro nodes + open-leaf tangent extensions.
    // SideSpurs use a valid empty macroNodes struct (never undefined, preserving TerrainMacroCache)
    // and an empty inner corridor facing the parent spine.
    const useUpstreamExt = !(config.hasUpstreamParent ?? false);
    this._macroNodes = this.isSideSpur
      ? buildEmptyMacroNodes()
      : buildMacroNodes(
          this.length,
          this.lutCount,
          this.lutStep,
          this.lutPosX,
          this.lutPosY,
          this.lutPosZ,
          this.lutYaw,
          this.lutPitch,
          this.lutSinPitch,
          this.lutHalfWidth,
          useUpstreamExt,
        );

    // Build Model 3 curvature-clamped 2D side corridor kernel chains (zero caustics, |A|/R <= 0.82)
    if (this.isSideSpur) {
      const innerSideSign: -1 | 1 = this.sideSpurSideSign > 0 ? -1 : 1;
      this._corridorLeft =
        innerSideSign === -1
          ? buildEmptyCorridorSide(-1)
          : buildCorridorSide(
              -1,
              this.landscape.left,
              false,
              this.length,
              this.lutCount,
              this.lutStep,
              this.lutPosX,
              this.lutPosZ,
              this.lutYaw,
              this.lutPitch,
              this.lutCurvature,
              this.lutHalfWidth,
              this.isSideSpur,
              this._fork.isForkChild,
              this._fork.forkSide,
            );
      this._corridorRight =
        innerSideSign === 1
          ? buildEmptyCorridorSide(1)
          : buildCorridorSide(
              1,
              this.landscape.right,
              false,
              this.length,
              this.lutCount,
              this.lutStep,
              this.lutPosX,
              this.lutPosZ,
              this.lutYaw,
              this.lutPitch,
              this.lutCurvature,
              this.lutHalfWidth,
              this.isSideSpur,
              this._fork.isForkChild,
              this._fork.forkSide,
            );
    } else {
      this._corridorLeft = buildCorridorSide(
        -1,
        this.landscape.left,
        useUpstreamExt,
        this.length,
        this.lutCount,
        this.lutStep,
        this.lutPosX,
        this.lutPosZ,
        this.lutYaw,
        this.lutPitch,
        this.lutCurvature,
        this.lutHalfWidth,
        this.isSideSpur,
        this._fork.isForkChild,
        this._fork.forkSide,
      );
      this._corridorRight = buildCorridorSide(
        1,
        this.landscape.right,
        useUpstreamExt,
        this.length,
        this.lutCount,
        this.lutStep,
        this.lutPosX,
        this.lutPosZ,
        this.lutYaw,
        this.lutPitch,
        this.lutCurvature,
        this.lutHalfWidth,
        this.isSideSpur,
        this._fork.isForkChild,
        this._fork.forkSide,
      );
    }

    if (this.pisteFeatureKind === 'crevasse') {
      const midS = 0.5 * (this.featureStartS + this.featureEndS);
      const halfSpanS = 0.5 * (this.featureEndS - this.featureStartS);
      this.sampleSpineFrame(midS, this.scratchFrameA);
      const bridgeOff =
        this.featureCrevasseCrossing === 'bridge' ? this.featureOffsetX : Number.NaN;
      const jumpOff =
        this.featureCrevasseCrossing === 'jump' ? this.featureOffsetX : Number.NaN;
      this._crevasseCutout = buildCrevasseCutout(
        this.scratchFrameA.posX,
        this.scratchFrameA.posY,
        this.scratchFrameA.posZ,
        this.scratchFrameA.yawRad,
        this.scratchFrameA.pitchRad,
        halfSpanS,
        this.scratchFrameA.halfWidth,
        bridgeOff,
        jumpOff,
        this.mogulPhaseA,
        this.mogulPhaseB,
        this.pisteWavePhaseA,
        this.pisteWavePhaseB,
      );
    } else {
      this._crevasseCutout = null;
    }
  }

  getOverlapWaveParams(): OverlapParentWaveParams {
    return {
      parentLength: this.length,
      mogulPhaseA: this.mogulPhaseA,
      mogulPhaseB: this.mogulPhaseB,
      mogulAmplitude: this.mogulAmplitude,
      pisteWavePhaseA: this.pisteWavePhaseA,
      pisteWavePhaseB: this.pisteWavePhaseB,
      pisteWaveAmplitude: this.pisteWaveAmplitude,
    };
  }

  /**
   * Samples spur-to-parent lateral separation and half-widths at arc-length `s` (zero allocations).
   */
  sampleOverlapInfo(
    s: number,
    out: { parentS: number; parentD: number; parentHw: number; spurHw: number },
  ): boolean {
    if (!this.lutParentS || !this.lutParentD || !this.lutParentHw) {
      return false;
    }
    const clampedS = clamp(s, 0, this.length);
    let i0 = Math.floor(clampedS / this.lutStep);
    const maxI0 = this.lutCount - 2;
    if (i0 > maxI0) i0 = maxI0;
    else if (i0 < 0) i0 = 0;
    const i1 = i0 + 1;
    const s0 = i0 * this.lutStep;
    const s1 = i1 === this.lutCount - 1 ? this.length : i1 * this.lutStep;
    const span = s1 - s0;
    const t = span > 1e-6 ? clamp((clampedS - s0) / span, 0, 1) : 0;
    out.parentS = lerp(this.lutParentS[i0]!, this.lutParentS[i1]!, t);
    out.parentD = lerp(this.lutParentD[i0]!, this.lutParentD[i1]!, t);
    out.parentHw = lerp(this.lutParentHw[i0]!, this.lutParentHw[i1]!, t);
    out.spurHw = lerp(this.lutHalfWidth[i0]!, this.lutHalfWidth[i1]!, t);
    return true;
  }

  getHalfpipeEnvelopeRampM(): number {
    return evalHalfpipeEnvelopeRampM(this.surfaceState);
  }

  sampleSpurReliefRamp(s: number): number {
    return evalSampleSpurReliefRamp(this.surfaceState, s);
  }

  get fork(): SpineForkMeta {
    return this._fork;
  }

  getRealizedMacroFeatureKind(): MacroFeatureKind {
    if (this.divider !== null) return 'islandDivider';
    if (this.rolledSideSpurTheme !== null) return 'sideSpur';
    if (this.pisteFeatureKind === 'crevasse') return 'crevasse';
    if (this.pisteFeatureKind === 'halfpipe') return 'halfpipe';
    return 'none';
  }

  get macroNodes(): SpineMacroNodesView {
    return this._macroNodes;
  }

  get corridorLeft(): SpineCorridorSideView {
    return this._corridorLeft;
  }

  get corridorRight(): SpineCorridorSideView {
    return this._corridorRight;
  }

  get crevasseCutout(): SpineCrevasseCutoutView | undefined {
    return this._crevasseCutout ?? undefined;
  }

  /**
   * Marks whether this spine currently has downstream child spines attached in TrailWindow.
   * Open-leaf spines keep straight-tangent downstream macro nodes so far horizons never flatten.
   */
  setHasDownstreamChildren(hasChildren: boolean): void {
    if (this.isSideSpur) return;
    this._macroNodes.useDownstreamExt = !hasChildren;
  }

  get boundsMinX(): number {
    return this._boundsMinX;
  }

  get boundsMaxX(): number {
    return this._boundsMaxX;
  }

  get boundsMinZ(): number {
    return this._boundsMinZ;
  }

  get boundsMaxZ(): number {
    return this._boundsMaxZ;
  }

  getEndPose(): {
    posX: number;
    posY: number;
    posZ: number;
    yawRad: number;
    pitchRad: number;
    halfWidth: number;
  } {
    const lastIdx = this.lutCount - 1;
    return {
      posX: this.lutPosX[lastIdx]!,
      posY: this.lutPosY[lastIdx]!,
      posZ: this.lutPosZ[lastIdx]!,
      yawRad: this.endYawRad,
      pitchRad: this.endPitchRad,
      halfWidth: this.endHalfWidthValue,
    };
  }

  /**
   * Detects convex crest brow drop-offs along the pre-integrated LUT for post-brow obstacle clearance.
   */
  collectCrestBrows(outBrows: number[], outDropSlopes?: number[]): void {
    outBrows.length = 0;
    if (outDropSlopes) outDropSlopes.length = 0;
    for (let i = 10; i < this.lutCount - 14; i += 4) {
      const pBefore = this.lutPitch[i - 6]!;
      const pAfter = this.lutPitch[i + 6]!;
      const dropSlope = (pAfter - pBefore) / (12 * this.lutStep);
      if (dropSlope < -0.0075) {
        const browS = i * this.lutStep;
        if (outBrows.length === 0 || browS - outBrows[outBrows.length - 1]! > 22) {
          outBrows.push(browS);
          if (outDropSlopes) outDropSlopes.push(dropSlope);
        } else if (outDropSlopes) {
          const lastIdx = outDropSlopes.length - 1;
          if (dropSlope < outDropSlopes[lastIdx]!) {
            outDropSlopes[lastIdx] = dropSlope;
          }
        }
      }
    }
  }

  /**
   * Shifts all stored world-space polyline points, LUT anchors, fork seam coordinates,
   * and AABB bounds by subtracting (deltaX, deltaY, deltaZ) during floating-origin rebasing.
   */
  rebaseOrigin(deltaX: number, deltaY: number, deltaZ: number): void {
    for (let i = 0; i < this.lutCount; i++) {
      this.lutPosX[i] = this.lutPosX[i]! - deltaX;
      this.lutPosY[i] = this.lutPosY[i]! - deltaY;
      this.lutPosZ[i] = this.lutPosZ[i]! - deltaZ;
    }
    for (let i = 0; i < this.polyCount; i++) {
      this.polyX[i] = this.polyX[i]! - deltaX;
      this.polyY[i] = this.polyY[i]! - deltaY;
      this.polyZ[i] = this.polyZ[i]! - deltaZ;
    }
    const mn = this._macroNodes;
    for (let i = 0; i < mn.count; i++) {
      mn.posX[i] = mn.posX[i]! - deltaX;
      mn.posY[i] = mn.posY[i]! - deltaY;
      mn.posZ[i] = mn.posZ[i]! - deltaZ;
    }
    for (let i = 0; i < mn.upExtCount; i++) {
      mn.upExtX[i] = mn.upExtX[i]! - deltaX;
      mn.upExtY[i] = mn.upExtY[i]! - deltaY;
      mn.upExtZ[i] = mn.upExtZ[i]! - deltaZ;
    }
    for (let i = 0; i < mn.downExtCount; i++) {
      mn.downExtX[i] = mn.downExtX[i]! - deltaX;
      mn.downExtY[i] = mn.downExtY[i]! - deltaY;
      mn.downExtZ[i] = mn.downExtZ[i]! - deltaZ;
    }
    mn.upBoundsMinX -= deltaX;
    mn.upBoundsMaxX -= deltaX;
    mn.upBoundsMinZ -= deltaZ;
    mn.upBoundsMaxZ -= deltaZ;
    mn.downBoundsMinX -= deltaX;
    mn.downBoundsMaxX -= deltaX;
    mn.downBoundsMinZ -= deltaZ;
    mn.downBoundsMaxZ -= deltaZ;

    rebaseCorridorSide(this._corridorLeft, deltaX, deltaZ);
    rebaseCorridorSide(this._corridorRight, deltaX, deltaZ);
    if (this._crevasseCutout !== null) {
      rebaseCrevasseCutout(this._crevasseCutout, deltaX, deltaY, deltaZ);
    }

    this._fork.seamWorldX -= deltaX;
    this._fork.seamWorldY -= deltaY;
    this._fork.seamWorldZ -= deltaZ;

    this._boundsMinX -= deltaX;
    this._boundsMaxX -= deltaX;
    this._boundsMinZ -= deltaZ;
    this._boundsMaxZ -= deltaZ;
  }

  sampleSpineFrame(s: number, out: SpineFrameOut): void {
    const clampedS = clamp(s, 0, this.length);
    const fIdx = clampedS / this.lutStep;
    const i0 = Math.min(this.lutCount - 2, Math.floor(fIdx));
    const i1 = i0 + 1;
    const s0 = i0 * this.lutStep;
    const s1 = i1 === this.lutCount - 1 ? this.length : i1 * this.lutStep;
    const span = Math.max(1e-6, s1 - s0);
    const t = clamp((clampedS - s0) / span, 0, 1);

    const posX = lerp(this.lutPosX[i0]!, this.lutPosX[i1]!, t);
    const posY = evalHermitePosY(this.lutPosY, this.lutSinPitch, i0, i1, span, t);
    const posZ = lerp(this.lutPosZ[i0]!, this.lutPosZ[i1]!, t);

    const yaw0 = this.lutYaw[i0]!;
    const yaw1 = this.lutYaw[i1]!;
    const yawDelta = wrapAngleFast(yaw1 - yaw0);
    const yawRad = wrapAngleFast(yaw0 + yawDelta * t);
    const pitchRad = lerp(this.lutPitch[i0]!, this.lutPitch[i1]!, t);
    const bankRad = lerp(this.lutBank[i0]!, this.lutBank[i1]!, t);
    const curvature = lerp(this.lutCurvature[i0]!, this.lutCurvature[i1]!, t);
    const halfWidth = lerp(this.lutHalfWidth[i0]!, this.lutHalfWidth[i1]!, t);
    const dividerHalfWidth = lerp(
      this.lutDividerHalfWidth[i0]!,
      this.lutDividerHalfWidth[i1]!,
      t,
    );

    const sinY = Math.sin(yawRad);
    const cosY = Math.cos(yawRad);
    const sinP = Math.sin(pitchRad);
    const cosP = Math.cos(pitchRad);

    // Right-handed +Y up, 0 yaw faces -Z: forward = (-cosP*sinY, sinP, -cosP*cosY)
    const fwdX = -cosP * sinY;
    const fwdY = sinP;
    const fwdZ = -cosP * cosY;

    // Horizontal unbanked right R0 = normalize(T x (0,1,0)) = (cosY, 0, -sinY)
    const r0X = cosY;
    const r0Z = -sinY;

    // Up-locked orthogonal U0 = R0 x T = (sinP*sinY, cosP, sinP*cosY)
    const u0X = sinP * sinY;
    const u0Y = cosP;
    const u0Z = sinP * cosY;

    // Banked right R = cos(bank)*R0 + sin(bank)*U0 (tilts right edge up on left turns)
    const cosB = Math.cos(bankRad);
    const sinB = Math.sin(bankRad);

    out.posX = posX;
    out.posY = posY;
    out.posZ = posZ;
    out.forwardX = fwdX;
    out.forwardY = fwdY;
    out.forwardZ = fwdZ;
    out.rightX = cosB * r0X + sinB * u0X;
    out.rightY = sinB * u0Y;
    out.rightZ = cosB * r0Z + sinB * u0Z;
    out.yawRad = yawRad;
    out.pitchRad = pitchRad;
    out.bankRad = bankRad;
    out.curvature = curvature;
    out.halfWidth = halfWidth;
    out.skirtWidth = this.skirtWidth;
    out.dividerHalfWidth = dividerHalfWidth;
  }

  /**
   * Projects world XZ coordinates onto the clamped [0, length] spine centerline,
   * refining s against the continuous spine frame and computing exact Euclidean distSq,
   * horizontal signedX, and signed longitudinal extension longExt past seam endpoints.
   */
  projectXZ(wx: number, wz: number, out: SpineProjectionOut): void {
    // Coarse pass: chords spanning COARSE_STRIDE polyline edges locate the neighbourhood,
    // then only the fine edges inside that window are tested (~8x fewer edge tests).
    const polyX = this.polyX;
    const polyZ = this.polyZ;
    const lastEdge = this.polyCount - 1;
    let fineStart = 0;
    let fineEnd = lastEdge;
    if (lastEdge > COARSE_STRIDE * 2) {
      let bestChordDistSq = Infinity;
      let bestChordStart = 0;
      for (let k = 0; k < lastEdge; k += COARSE_STRIDE) {
        const k2 = k + COARSE_STRIDE < lastEdge ? k + COARSE_STRIDE : lastEdge;
        const cax = polyX[k]!;
        const caz = polyZ[k]!;
        const cdx = polyX[k2]! - cax;
        const cdz = polyZ[k2]! - caz;
        const cLenSq = cdx * cdx + cdz * cdz;
        let ct = cLenSq > 1e-8 ? ((wx - cax) * cdx + (wz - caz) * cdz) / cLenSq : 0;
        if (ct < 0) ct = 0;
        else if (ct > 1) ct = 1;
        const cex = wx - (cax + ct * cdx);
        const cez = wz - (caz + ct * cdz);
        const cd = cex * cex + cez * cez;
        if (cd < bestChordDistSq) {
          bestChordDistSq = cd;
          bestChordStart = k;
        }
      }
      fineStart = bestChordStart > COARSE_STRIDE ? bestChordStart - COARSE_STRIDE : 0;
      const fe = bestChordStart + COARSE_STRIDE * 2;
      fineEnd = fe < lastEdge ? fe : lastEdge;
    }

    const bestS = this.projectPolylineEdges(wx, wz, fineStart, fineEnd);
    this.refineProjectedS(wx, wz, bestS, out, false);
  }

  /**
   * Coherent hinted XZ projection scanning only the local 3-edge polyline window
   * `[hintEdge - 1 .. hintEdge + 1]` and feeding the exact same `refineProjectedS`
   * for bit-for-bit parity with cold `projectXZ()`. Falls back to full scan whenever
   * the best point hits an interior window boundary or fails the injectivity guard.
   */
  projectXZHinted(wx: number, wz: number, hintS: number, out: SpineProjectionOut): void {
    const lastEdge = this.polyCount - 1;
    if (!Number.isFinite(hintS) || hintS < 0 || hintS > this.length || lastEdge <= 3) {
      this.projectXZ(wx, wz, out);
      return;
    }

    let hintEdge = Math.floor(hintS / this.polyStep);
    if (hintEdge >= lastEdge) hintEdge = lastEdge - 1;
    else if (hintEdge < 0) hintEdge = 0;

    const fineStart = hintEdge > 0 ? hintEdge - 1 : 0;
    const fineEnd = hintEdge + 2 < lastEdge ? hintEdge + 2 : lastEdge;

    const polyX = this.polyX;
    const polyZ = this.polyZ;
    const polyS = this.polyS;
    let bestPolyDistSq = Infinity;
    let bestS = polyS[fineStart]!;

    for (let i = fineStart; i < fineEnd; i++) {
      const ax = polyX[i]!;
      const az = polyZ[i]!;
      const dx = polyX[i + 1]! - ax;
      const dz = polyZ[i + 1]! - az;
      const lenSq = dx * dx + dz * dz;
      let t = lenSq > 1e-8 ? ((wx - ax) * dx + (wz - az) * dz) / lenSq : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const ex = wx - (ax + t * dx);
      const ez = wz - (az + t * dz);
      const dSq = ex * ex + ez * ez;
      if (dSq < bestPolyDistSq) {
        bestPolyDistSq = dSq;
        const sA = polyS[i]!;
        bestS = sA + t * (polyS[i + 1]! - sA);
      }
    }

    if (
      (fineStart > 0 && bestS <= polyS[fineStart]! + 1e-6) ||
      (fineEnd < lastEdge && bestS >= polyS[fineEnd]! - 1e-6)
    ) {
      this.projectXZ(wx, wz, out);
      return;
    }

    let lutIdx = Math.round(bestS / this.lutStep);
    if (lutIdx >= this.lutCount) lutIdx = this.lutCount - 1;
    else if (lutIdx < 0) lutIdx = 0;
    const hw = this.lutHalfWidth[lutIdx]!;
    const k = this.lutCurvature[lutIdx]!;
    const maxR = (hw > 14 ? hw : 14) + 18;
    if (bestPolyDistSq > maxR * maxR || k * k * bestPolyDistSq > 0.20) {
      this.projectXZ(wx, wz, out);
      return;
    }

    this.refineProjectedS(wx, wz, bestS, out, false);
  }

  /**
   * Projects world XZ coordinates onto an inclusive polyline edge window `[startEdge, endEdge]`,
   * applying the same single-trig LUT tangent refinement as `projectXZ` and dividing lateral `x`
   * by `max(0.5, cos(bankRad))` to match ribbon surface coordinates.
   */
  projectEdgeRangeXZ(
    wx: number,
    wz: number,
    startEdge: number,
    endEdge: number,
    out: { s: number; x: number; distSq: number },
  ): void {
    const bestS = this.projectPolylineEdges(wx, wz, startEdge, endEdge + 1);
    const bankedX = this.refineProjectedS(wx, wz, bestS, EDGE_RANGE_PROJ_SCRATCH, true);
    out.s = EDGE_RANGE_PROJ_SCRATCH.s;
    out.x = bankedX;
    out.distSq = EDGE_RANGE_PROJ_SCRATCH.distSq;
  }

  private projectPolylineEdges(
    wx: number,
    wz: number,
    startEdge: number,
    endEdgeExclusive: number,
  ): number {
    const polyX = this.polyX;
    const polyZ = this.polyZ;
    const polyS = this.polyS;
    let bestPolyDistSq = Infinity;
    let bestS = 0;

    for (let i = startEdge; i < endEdgeExclusive; i++) {
      const ax = polyX[i]!;
      const az = polyZ[i]!;
      const dx = polyX[i + 1]! - ax;
      const dz = polyZ[i + 1]! - az;
      const lenSq = dx * dx + dz * dz;
      let t = lenSq > 1e-8 ? ((wx - ax) * dx + (wz - az) * dz) / lenSq : 0;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
      const ex = wx - (ax + t * dx);
      const ez = wz - (az + t * dz);
      const dSq = ex * ex + ez * ez;
      if (dSq < bestPolyDistSq) {
        bestPolyDistSq = dSq;
        const sA = polyS[i]!;
        bestS = sA + t * (polyS[i + 1]! - sA);
      }
    }
    return bestS;
  }

  private refineProjectedS(
    wx: number,
    wz: number,
    initialS: number,
    out: SpineProjectionOut,
    computeBankedX: boolean,
  ): number {
    // Refine s against continuous spine tangent (1 damped step) via direct LUT reads
    // (skips unused banking trig & full SpineFrameOut writes unless computeBankedX is true).
    const lutStep = this.lutStep;
    const maxI0 = this.lutCount - 2;
    const lastLutIdx = this.lutCount - 1;
    const lutPosX = this.lutPosX;
    const lutPosZ = this.lutPosZ;
    const lutYaw = this.lutYaw;
    const lutPitch = this.lutPitch;

    let finalS = initialS;
    let i0 = Math.floor(finalS / lutStep);
    if (i0 > maxI0) i0 = maxI0;
    else if (i0 < 0) i0 = 0;
    let i1 = i0 + 1;
    let s0 = i0 * lutStep;
    let s1 = i1 === lastLutIdx ? this.length : i1 * lutStep;
    let span = s1 - s0;
    let t = span > 1e-6 ? clamp((finalS - s0) / span, 0, 1) : 0;

    let accPosX = lutPosX[i0]! + (lutPosX[i1]! - lutPosX[i0]!) * t;
    let accPosZ = lutPosZ[i0]! + (lutPosZ[i1]! - lutPosZ[i0]!) * t;
    let curDx = wx - accPosX;
    let curDz = wz - accPosZ;
    let curDistSq = curDx * curDx + curDz * curDz;

    let yaw0 = lutYaw[i0]!;
    let accYaw = wrapAngleFast(yaw0 + wrapAngleFast(lutYaw[i1]! - yaw0) * t);
    let accPitch = lutPitch[i0]! + (lutPitch[i1]! - lutPitch[i0]!) * t;
    let sinY = Math.sin(accYaw);
    let cosY = Math.cos(accYaw);
    let cosP = Math.cos(accPitch);
    const remFwd0 = curDx * -sinY + curDz * -cosY;
    const deltaS = clamp(remFwd0 / (cosP > 0.3 ? cosP : 0.3), -this.polyStep, this.polyStep);
    const candS = clamp(finalS + deltaS, 0, this.length);
    if (candS !== finalS) {
      let ci0 = Math.floor(candS / lutStep);
      if (ci0 > maxI0) ci0 = maxI0;
      else if (ci0 < 0) ci0 = 0;
      const ci1 = ci0 + 1;
      const cs0 = ci0 * lutStep;
      const cs1 = ci1 === lastLutIdx ? this.length : ci1 * lutStep;
      const cSpan = cs1 - cs0;
      const ct = cSpan > 1e-6 ? clamp((candS - cs0) / cSpan, 0, 1) : 0;
      const cPosX = lutPosX[ci0]! + (lutPosX[ci1]! - lutPosX[ci0]!) * ct;
      const cPosZ = lutPosZ[ci0]! + (lutPosZ[ci1]! - lutPosZ[ci0]!) * ct;
      const dx1 = wx - cPosX;
      const dz1 = wz - cPosZ;
      const distSq1 = dx1 * dx1 + dz1 * dz1;
      if (distSq1 <= curDistSq) {
        finalS = candS;
        i0 = ci0;
        i1 = ci1;
        span = cSpan;
        t = ct;
        accPosX = cPosX;
        accPosZ = cPosZ;
        curDx = dx1;
        curDz = dz1;
        curDistSq = distSq1;
        yaw0 = lutYaw[i0]!;
        accYaw = wrapAngleFast(yaw0 + wrapAngleFast(lutYaw[i1]! - yaw0) * t);
        accPitch = lutPitch[i0]! + (lutPitch[i1]! - lutPitch[i0]!) * t;
        sinY = Math.sin(accYaw);
        cosY = Math.cos(accYaw);
        cosP = Math.cos(accPitch);
      }
    }

    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;

    const alongFwd = curDx * fwdX + curDz * fwdZ;
    const signedX = curDx * rightX + curDz * rightZ;

    if (computeBankedX) {
      out.s = finalS;
      out.distSq = curDistSq;
      const bankRad = this.lutBank[i0]! + (this.lutBank[i1]! - this.lutBank[i0]!) * t;
      return signedX / Math.max(0.5, Math.cos(bankRad));
    }

    const sinP = Math.sin(accPitch);
    let longExt = 0;
    if (finalS === 0 && alongFwd < 0) {
      longExt = alongFwd;
    } else if (finalS === this.length && alongFwd > 0) {
      longExt = alongFwd;
    }

    out.s = finalS;
    out.signedX = signedX;
    out.longExt = longExt;
    out.distSq = curDistSq;
    out.spineX = accPosX;
    out.spineY = evalHermitePosY(this.lutPosY, this.lutSinPitch, i0, i1, span, t);
    out.spineZ = accPosZ;
    out.forwardX = -cosP * sinY;
    out.forwardY = sinP;
    out.forwardZ = -cosP * cosY;
    out.rightX = rightX;
    out.rightZ = rightZ;
    out.pitchRad = accPitch;
    out.halfWidth = this.lutHalfWidth[i0]! + (this.lutHalfWidth[i1]! - this.lutHalfWidth[i0]!) * t;
    out.dividerHalfWidth =
      this.lutDividerHalfWidth[i0]! +
      (this.lutDividerHalfWidth[i1]! - this.lutDividerHalfWidth[i0]!) * t;
    return signedX;
  }

  /**
   * Evaluates groomed piste elevation (spineY + x * rightY + moguls + divider) for MountainField,
   * intentionally omitting the legacy 3.6m outer ribbon snowbank wall.
   */
  evaluatePisteHeight(s: number, x: number, out: PisteHeightOut): void {
    const clampedS = clamp(s, 0, this.length);
    let i0 = Math.floor(clampedS / this.lutStep);
    const maxI0 = this.lutCount - 2;
    if (i0 > maxI0) i0 = maxI0;
    else if (i0 < 0) i0 = 0;
    const i1 = i0 + 1;
    const s0 = i0 * this.lutStep;
    const s1 = i1 === this.lutCount - 1 ? this.length : i1 * this.lutStep;
    const span = s1 - s0;
    const t = span > 1e-6 ? clamp((clampedS - s0) / span, 0, 1) : 0;

    const posY = evalHermitePosY(this.lutPosY, this.lutSinPitch, i0, i1, span, t);
    const pitchRad = this.lutPitch[i0]! + (this.lutPitch[i1]! - this.lutPitch[i0]!) * t;
    const bankRad = this.lutBank[i0]! + (this.lutBank[i1]! - this.lutBank[i0]!) * t;
    const k = this.lutCurvature[i0]! + (this.lutCurvature[i1]! - this.lutCurvature[i0]!) * t;
    const hw = this.lutHalfWidth[i0]! + (this.lutHalfWidth[i1]! - this.lutHalfWidth[i0]!) * t;
    const divHw =
      this.lutDividerHalfWidth[i0]! +
      (this.lutDividerHalfWidth[i1]! - this.lutDividerHalfWidth[i0]!) * t;
    const rightY = Math.sin(bankRad) * Math.cos(pitchRad);
    const coreH = computePisteCoreHeight(this.surfaceState, clampedS, x, hw, divHw, k, rightY);

    out.heightY = posY + x * rightY + coreH;
    out.dividerHalfWidth = divHw;
    out.inDivider = this.surfaceState.localHeightScratch.inDivider;
    out.dividerMask = this.surfaceState.localHeightScratch.dividerMask;
    out.surfacePisteMask = this.surfaceState.localHeightScratch.surfacePisteMask;
    out.inCutoutChasm = this.surfaceState.localHeightScratch.inCutoutChasm;
    out.cutoutChasmDepth = this.surfaceState.localHeightScratch.cutoutChasmDepth;
  }

  sampleHalfWidths(
    s: number,
    out: { halfWidth: number; dividerHalfWidth: number },
  ): void {
    const clampedS = clamp(s, 0, this.length);
    let i0 = Math.floor(clampedS / this.lutStep);
    const maxI0 = this.lutCount - 2;
    if (i0 > maxI0) i0 = maxI0;
    else if (i0 < 0) i0 = 0;
    const i1 = i0 + 1;
    const s0 = i0 * this.lutStep;
    const s1 = i1 === this.lutCount - 1 ? this.length : i1 * this.lutStep;
    const span = s1 - s0;
    const t = span > 1e-6 ? clamp((clampedS - s0) / span, 0, 1) : 0;
    out.halfWidth = this.lutHalfWidth[i0]! + (this.lutHalfWidth[i1]! - this.lutHalfWidth[i0]!) * t;
    out.dividerHalfWidth =
      this.lutDividerHalfWidth[i0]! +
      (this.lutDividerHalfWidth[i1]! - this.lutDividerHalfWidth[i0]!) * t;
  }

  evaluatePisteSurface(s: number, x: number): PisteSurfaceType {
    const clampedS = clamp(s, 0, this.length);
    this.sampleHalfWidths(clampedS, this.halfWidthsScratch);
    return evalPisteSurfaceWithFrame(
      this.surfaceState,
      clampedS,
      x,
      this.halfWidthsScratch.halfWidth,
      this.halfWidthsScratch.dividerHalfWidth,
    );
  }

  evaluatePisteSurfaceWithWidths(
    s: number,
    x: number,
    halfWidth: number,
    dividerHalfWidth: number,
  ): PisteSurfaceType {
    return evalPisteSurfaceWithFrame(
      this.surfaceState,
      clamp(s, 0, this.length),
      x,
      halfWidth,
      dividerHalfWidth,
    );
  }

  evaluatePisteSurfaceWithFrame(
    s: number,
    x: number,
    hw: number,
    divHw: number,
  ): PisteSurfaceType {
    return evalPisteSurfaceWithFrame(this.surfaceState, s, x, hw, divHw);
  }

  /**
   * Continuous [0, 1] piste-interior powder weight for smooth clipmap/grid blending
   * across feature envelopes (powderGully, halfpipe coping, bankedBerm crest, divider lanes)
   * without discrete 0->1 cutoffs at `absX = hw` or `sampleSpurReliefRamp(s) = 0.2`.
   */
  evaluatePistePowderWeight(s: number, x: number, hw: number, divHw: number): number {
    return evalPistePowderWeight(this.surfaceState, s, x, hw, divHw);
  }

  setAttachedSpurBermDamp(startS: number, endS: number, sideSign: -1 | 1): void {
    this.surfaceState.spurBermDampStartS = startS;
    this.surfaceState.spurBermDampEndS = endS;
    this.surfaceState.spurBermDampSideSign = sideSign;
  }

  hasActiveBermAt(s: number, x: number, k: number, hw: number): boolean {
    return evalHasActiveBermAt(this.surfaceState, s, x, k, hw);
  }

  sampleFeatureEnvelope(s: number, rampM: number): number {
    return evalSampleFeatureEnvelope(this.surfaceState, s, rampM);
  }

  evaluateRibbonPoint(s: number, u: number, out: RibbonPointOut): void {
    const clampedS = clamp(s, 0, this.length);
    const clampedU = clamp(u, -1, 1);
    this.sampleSpineFrame(clampedS, this.scratchFrameA);
    const hw = this.scratchFrameA.halfWidth;
    const isInnerFork =
      this._fork.isForkChild &&
      (this._fork.forkSide === 'center' ||
        (this._fork.forkSide === 'left' && clampedU > 0) ||
        (this._fork.forkSide === 'right' && clampedU < 0));
    const effSkirt = isInnerFork
      ? computeInnerForkSkirtWidth(this.skirtWidth, clampedS)
      : this.skirtWidth;
    const x = mapRibbonUtoX(clampedU, hw + effSkirt);
    this.evaluateSurfaceAtXInternal(clampedS, x, effSkirt, out);
  }

  evaluateSurfaceAtX(s: number, x: number, out: RibbonPointOut): void {
    const clampedS = clamp(s, 0, this.length);
    const isInnerFork =
      this._fork.isForkChild &&
      (this._fork.forkSide === 'center' ||
        (this._fork.forkSide === 'left' && x > 0) ||
        (this._fork.forkSide === 'right' && x < 0));
    const effSkirt = isInnerFork
      ? computeInnerForkSkirtWidth(this.skirtWidth, clampedS)
      : this.skirtWidth;
    this.evaluateSurfaceAtXInternal(clampedS, x, effSkirt, out);
  }

  private evaluateSurfaceAtXInternal(
    s: number,
    x: number,
    effectiveSkirt: number,
    out: RibbonPointOut,
  ): void {
    this.sampleSpineFrame(s, this.scratchFrameA);
    const hw = this.scratchFrameA.halfWidth;
    const divHw = this.scratchFrameA.dividerHalfWidth;
    const centerH = computeLocalHeight(
      this.surfaceState,
      s,
      x,
      hw,
      divHw,
      effectiveSkirt,
      this.scratchFrameA.curvature,
      this.scratchFrameA.rightY,
    );
    const centerInCorridor = this.surfaceState.localHeightScratch.inCorridor;
    const centerInDivider = this.surfaceState.localHeightScratch.inDivider;
    const centerIsInnerFork = this.surfaceState.localHeightScratch.isInnerFork;

    const posX = this.scratchFrameA.posX + x * this.scratchFrameA.rightX;
    const posY = this.scratchFrameA.posY + x * this.scratchFrameA.rightY + centerH;
    const posZ = this.scratchFrameA.posZ + x * this.scratchFrameA.rightZ;

    // Central difference normal calculation using pre-allocated scratch frames
    const epsS = 0.25;
    const epsX = 0.25;
    const sMinus = Math.max(0, s - epsS);
    const sPlus = Math.min(this.length, s + epsS);
    const spanS = Math.max(1e-4, sPlus - sMinus);

    this.sampleSpineFrame(sMinus, this.scratchFrameB);
    this.sampleSpineFrame(sPlus, this.scratchFrameC);
    const hSm = computeLocalHeight(
      this.surfaceState,
      sMinus,
      x,
      this.scratchFrameB.halfWidth,
      this.scratchFrameB.dividerHalfWidth,
      effectiveSkirt,
      this.scratchFrameB.curvature,
      this.scratchFrameB.rightY,
    );
    const hSp = computeLocalHeight(
      this.surfaceState,
      sPlus,
      x,
      this.scratchFrameC.halfWidth,
      this.scratchFrameC.dividerHalfWidth,
      effectiveSkirt,
      this.scratchFrameC.curvature,
      this.scratchFrameC.rightY,
    );

    const dSx =
      (this.scratchFrameC.posX +
        x * this.scratchFrameC.rightX -
        (this.scratchFrameB.posX + x * this.scratchFrameB.rightX)) /
      spanS;
    const dSy =
      (this.scratchFrameC.posY +
        x * this.scratchFrameC.rightY +
        hSp -
        (this.scratchFrameB.posY + x * this.scratchFrameB.rightY + hSm)) /
      spanS;
    const dSz =
      (this.scratchFrameC.posZ +
        x * this.scratchFrameC.rightZ -
        (this.scratchFrameB.posZ + x * this.scratchFrameB.rightZ)) /
      spanS;

    const hXm = computeLocalHeight(
      this.surfaceState,
      s,
      x - epsX,
      hw,
      divHw,
      effectiveSkirt,
      this.scratchFrameA.curvature,
      this.scratchFrameA.rightY,
    );
    const hXp = computeLocalHeight(
      this.surfaceState,
      s,
      x + epsX,
      hw,
      divHw,
      effectiveSkirt,
      this.scratchFrameA.curvature,
      this.scratchFrameA.rightY,
    );
    const dXx = this.scratchFrameA.rightX;
    const dXy = this.scratchFrameA.rightY + (hXp - hXm) / (2 * epsX);
    const dXz = this.scratchFrameA.rightZ;

    // Cross product dX x dS points upward (+Y)
    let nx = dXy * dSz - dXz * dSy;
    let ny = dXz * dSx - dXx * dSz;
    let nz = dXx * dSy - dXy * dSx;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-6) {
      const inv = 1 / nLen;
      nx *= inv;
      ny *= inv;
      nz *= inv;
    } else {
      nx = 0;
      ny = 1;
      nz = 0;
    }

    out.posX = posX;
    out.posY = posY;
    out.posZ = posZ;
    out.normalX = nx;
    out.normalY = ny;
    out.normalZ = nz;
    out.lateralX = x;
    out.halfWidth = hw;
    out.skirtWidth = this.skirtWidth;
    out.slopeDeg = Math.acos(clamp(ny, -1, 1)) * (180 / Math.PI);
    out.localHeight = centerH;
    out.surfaceType = evalPisteSurfaceWithFrame(this.surfaceState, s, x, hw, divHw);
    out.inPlayableCorridor = centerInCorridor;
    out.inDivider = centerInDivider;
    out.isInnerForkSlope = centerIsInnerFork;
  }
}
