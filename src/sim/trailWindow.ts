import { clamp, degToRad } from '../core/math';
import { SeededRng } from '../core/rng';
import {
  computeProgressiveExtraHalfWidthM,
  computeProgressivePitchScale,
  getProgressiveStageUnlockDistanceM,
  PROGRESSIVE_DIFFICULTY_TUNING,
  type ProgressiveDifficultyTuning,
} from '../content/gameplayTuning';
import {
  classifyForkPair,
  type ForkDifficultyRole,
} from '../content/stageDifficulty';
import {
  CAMPAIGN_LEVEL_COUNT,
  getCampaignLevelDef,
  GOAL_LANE_BOUNDARY_X,
  GOAL_STAGE_HALF_WIDTH_M,
  GOAL_STAGE_LENGTH_M,
  LEVEL_ENTRY_LENGTH_M,
  resolveBandCourierEnvelope,
  resolveLevelEntryHalfWidthM,
  type GoalGateChoice,
} from '../content/campaignLevels';
import {
  DEFAULT_ENTRY_STAGE_ID,
  DEFAULT_STAGE_ID,
  getAllStages,
  getStageDef,
  GOAL_STAGE_ID,
  sanitizeNonNegativeWeight,
  sanitizeUnitProbability,
  STAGE_ORDER,
} from '../content/stages';
import {
  DEFAULT_PACING_EXPERIMENT_MODE,
  type ChapterBeatSpec,
  type CrevasseBridgeStyle,
  type CrevasseCrossingKind,
  type ForkContractInfo,
  type MacroFeatureKind,
  type PacingExperimentMode,
  type SideSpurTheme,
  type StageDef,
  type TerrainExperimentSpec,
} from '../content/types';
import {
  createPisteHeightOut,
  createSpineFrameOut,
  createSpineProjectionOut,
  type ActiveTrackProjectionOut,
  type ActiveTrackProjector,
  type CampaignTreeConfig,
  type MountainSpineSource,
  type PisteHeightOut,
  type SegmentLandmarkRequirement,
  type SpineForkMeta,
  type SpineFrameOut,
  type SpineProjectionOut,
  type SpineView,
  type TopologyChangeListener,
  type TrailBranchSlot,
  type TrailForkMode,
  type TrailSlotRole,
  type TrailWindowView,
  type WorldDirtyRect,
} from './contracts';
import { buildCampaignTreeConfig } from './campaignController';
import {
  createEmptyBranchSlots,
  TrailLookaheadTree,
  type LookaheadBranchSlots,
  type LookaheadSlot,
} from './lookaheadTree';
import {
  applyTier1CooldownWeights,
  assignForkContracts,
  canSkierClearCrevassePitch,
  resolveChapterBeatForDepth,
  resolvePacingFlags,
  type PacingExperimentFlags,
} from './pacingExperiments';
import { expandSpineBounds } from './terrainFieldMath';
import {
  createLevelEntryChapterGateLandmark,
  TrailSegment,
  type TrailSegmentConfig,
} from './trailSegment';
import {
  createConvergentSideSpurPolyline,
  SIDE_SPUR_DEFAULT_PEAK_OFFSET_M,
  SIDE_SPUR_MAX_SPAN_M,
  SIDE_SPUR_MIN_ISLAND_GAP_M,
  SIDE_SPUR_MIN_SPAN_M,
  TrailSpine,
  type StageRolledTerrainFeature,
  type TrailSpineConfig,
} from './trailSpine';

export const DEFAULT_FORK_PRUNE_DISTANCE_M = 40;
export const MAX_GHOST_SPINES = 44;
export const GHOST_SPINE_PRUNE_DISTANCE_M = 960;
export const SIDE_SPUR_ID_BASE = 100_000;
const SIDE_SPUR_HYSTERESIS_SQ = 0.5;
const SIDE_SPUR_HANDBACK_M = 8.0;
const SIDE_SPUR_THEMES: readonly SideSpurTheme[] = ['treeHalfpipe', 'powderGully'];
const GOAL_EXIT_GHOST_PRUNE_DISTANCE_M = 520;
const TOPOLOGY_DIRTY_PAD_M = 300;

export interface SideSpurAttachOptions {
  readonly spurTheme?: SideSpurTheme;
  readonly sideSign?: -1 | 1;
  readonly peakOffsetM?: number;
  readonly startInsideSpur?: boolean;
}

export type { TrailForkMode };

export interface TrailWindowResetOptions {
  readonly progressiveDifficulty?: boolean;
  readonly forkMode?: TrailForkMode;
  readonly campaignTree?: CampaignTreeConfig | null;
  readonly startWithLevelEntry?: boolean;
  readonly terrainExperiment?: TerrainExperimentSpec | null;
  readonly pacingMode?: PacingExperimentMode;
  readonly deferSegmentCreation?: boolean;
}

export interface SegmentInitData {
  readonly segment: TrailSegment;
  readonly isInitial: boolean;
}

export interface AdvanceWindowResult {
  readonly prunedIds: readonly number[];
  readonly spawnedSegments: readonly TrailSegment[];
  readonly forkEntered: {
    readonly chosenSide: 'left' | 'center' | 'right';
    readonly newSegment: TrailSegment;
    readonly previousStageId: string;
  } | null;
}

interface PolyQueryOut {
  s: number;
  x: number;
  distSq: number;
  hitInteriorBound: boolean;
}

interface GoalBranchConfig {
  readonly choice: GoalGateChoice;
  readonly campaignTree: CampaignTreeConfig | null;
  readonly startStageId: string;
  readonly progressiveDifficulty: boolean;
}

interface SpineBranchParent {
  readonly id: number;
  readonly seed: number;
  readonly stage: StageDef;
  readonly stageId: string;
  readonly startDistanceM: number;
  readonly length: number;
  readonly treeDepth: number;
  readonly isGoalStage: boolean;
  readonly isLevelEntry?: boolean;
  readonly fork: SpineForkMeta;
  readonly tier1CooldownHistory?: readonly MacroFeatureKind[];
  getEndPose(): ReturnType<TrailSpine['getEndPose']>;
}

/**
 * Sliding segment window [prev, curr, nextLeft, nextCenter, nextRight] paired with
 * a strongly-typed N-ary `TrailLookaheadTree` and bounded ghost-spine elevation history,
 * providing O(1) warm-started active-track projection, seamless 2-way forks, and
 * seamless 3-way Goal Stage exits into Replay / Next Level (or Endless) / Restart Lv 1.
 */
export class TrailWindow implements TrailWindowView, MountainSpineSource, ActiveTrackProjector {
  prev: TrailSegment | null = null;
  curr!: TrailSegment;
  nextLeft: TrailSegment | null = null;
  nextCenter: TrailSegment | null = null;
  nextRight: TrailSegment | null = null;

  private readonly lookahead = new TrailLookaheadTree();
  private readonly _lookaheadLandmarks: SegmentLandmarkRequirement[] = [];
  private readonly _ghostSpines: TrailSpine[] = [];
  private readonly _elevationSpines: SpineView[] = [];
  private readonly topologyListeners: TopologyChangeListener[] = [];
  private readonly dirtyRectScratch: WorldDirtyRect[] = [];
  private readonly avoidSpinesScratch: TrailSpine[] = [];
  private readonly builtH2Scratch: TrailSpine[] = [];
  private readonly promotedScratch: LookaheadBranchSlots = createEmptyBranchSlots();
  private readonly promotedSpursScratch: LookaheadBranchSlots = createEmptyBranchSlots();
  private readonly activeNextIdsScratch: number[] = [];
  private readonly activeNextSegsScratch: TrailSegment[] = [];
  private readonly unchosenSegsScratch: TrailSegment[] = [];
  private readonly unchosenHorizonsScratch: TrailSpine[] = [];
  private readonly unchosenHorizonSpursScratch: TrailSpine[] = [];
  private readonly justCreatedTier1IdsScratch = new Set<number>();
  private readonly prunedParentIdsScratch = new Set<number>();
  private readonly goalExitGhostIds = new Set<number>();

  private nextSegmentId = 1;
  private nextSideSpurId = SIDE_SPUR_ID_BASE;
  private rng: SeededRng;
  private initialStageId: string;
  private readonly onSegmentCreated: ((segment: TrailSegment) => void) | undefined;
  private readonly stageResolver: ((id: string) => StageDef | undefined) | undefined;
  private progressiveDifficulty: boolean;
  private forkMode: TrailForkMode = 'normal';
  private campaignTree: CampaignTreeConfig | null = null;
  private pacingMode: PacingExperimentMode = DEFAULT_PACING_EXPERIMENT_MODE;
  private pacingFlags: PacingExperimentFlags = resolvePacingFlags(DEFAULT_PACING_EXPERIMENT_MODE);
  private _recentTier1: readonly MacroFeatureKind[] = [];
  private readonly difficultyTuning: ProgressiveDifficultyTuning;

  // Pre-allocated query scratch structs (zero hot-loop heap allocations)
  private readonly queryScratchA: PolyQueryOut = { s: 0, x: 0, distSq: Infinity, hitInteriorBound: false };
  private readonly queryScratchB: PolyQueryOut = { s: 0, x: 0, distSq: Infinity, hitInteriorBound: false };
  private readonly spineBoundsScratch = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
  private readonly seamPoseScratch = { x: 0, z: 0, yawRad: 0 };
  private readonly bestChildScratch: {
    seg: TrailSegment | null;
    side: 'left' | 'center' | 'right';
    s: number;
    distSq: number;
  } = { seg: null, side: 'left', s: 0, distSq: Infinity };
  private readonly frameScratch: SpineFrameOut = createSpineFrameOut();
  private readonly pisteScratch: PisteHeightOut = createPisteHeightOut();
  private readonly spineProjScratch: SpineProjectionOut = createSpineProjectionOut();
  private readonly validForkTargetsScratch: string[] = [];
  private readonly breatherTargetsScratch: string[] = [];
  private readonly intenseTargetsScratch: string[] = [];
  private readonly forkPairScratch: { left: string; right: string } = { left: '', right: '' };
  private readonly prunedIdScratch: number[] = [];
  private readonly spawnedSegScratch: TrailSegment[] = [];
  private readonly advanceResultScratch: {
    prunedIds: number[];
    spawnedSegments: TrailSegment[];
    forkEntered: {
      chosenSide: 'left' | 'center' | 'right';
      newSegment: TrailSegment;
      previousStageId: string;
    } | null;
  } = {
    prunedIds: this.prunedIdScratch,
    spawnedSegments: this.spawnedSegScratch,
    forkEntered: null,
  };

  private forkAnnouncedOnCurr = false;
  private readonly committedBranchSteps: TrailBranchSlot[] = [];
  private terrainExperiment: TerrainExperimentSpec | null = null;
  private readonly prebuiltSideSpurs = new Map<number, TrailSpine>();

  constructor(
    seed: number | string = 1,
    initialStageId: string = DEFAULT_STAGE_ID,
    onSegmentCreated?: (segment: TrailSegment) => void,
    stageResolver?: (id: string) => StageDef | undefined,
    progressiveDifficulty = false,
    difficultyTuning: ProgressiveDifficultyTuning = PROGRESSIVE_DIFFICULTY_TUNING,
    forkMode: TrailForkMode = 'normal',
    campaignTree: CampaignTreeConfig | null = null,
    pacingMode: PacingExperimentMode = DEFAULT_PACING_EXPERIMENT_MODE,
    skipInitialReset = false,
  ) {
    this.rng = new SeededRng(seed);
    this.initialStageId = initialStageId;
    this.onSegmentCreated = onSegmentCreated;
    this.stageResolver = stageResolver;
    this.progressiveDifficulty = progressiveDifficulty;
    this.difficultyTuning = difficultyTuning;
    this.forkMode = forkMode;
    this.campaignTree = campaignTree;
    this.pacingMode = pacingMode;
    this.pacingFlags = resolvePacingFlags(pacingMode);
    if (!skipInitialReset) {
      this.reset(seed, initialStageId);
    }
  }

  get elevationSpines(): readonly SpineView[] {
    return this._elevationSpines;
  }

  get horizonSpines(): readonly TrailSpine[] {
    return this.lookahead.tier1Spines;
  }

  get horizon2Spines(): readonly TrailSpine[] {
    return this.lookahead.tier2Spines;
  }

  get lookaheadLandmarks(): readonly SegmentLandmarkRequirement[] {
    return this._lookaheadLandmarks;
  }

  get ghostSpines(): readonly TrailSpine[] {
    return this._ghostSpines;
  }

  get currentForkMode(): TrailForkMode {
    return this.forkMode;
  }

  get isProgressiveDifficulty(): boolean {
    return this.progressiveDifficulty;
  }

  get currentPacingMode(): PacingExperimentMode {
    return this.pacingMode;
  }

  setPacingMode(mode: PacingExperimentMode): void {
    this.pacingMode = mode;
    this.pacingFlags = resolvePacingFlags(mode);
  }

  get recentTier1(): readonly MacroFeatureKind[] {
    return this._recentTier1;
  }

  addTopologyListener(listener: TopologyChangeListener): void {
    if (!this.topologyListeners.includes(listener)) {
      this.topologyListeners.push(listener);
    }
  }

  reset(
    seed: number | string,
    startStageId = this.initialStageId,
    options?: TrailWindowResetOptions,
  ): void {
    this.initialStageId = startStageId;
    if (options?.progressiveDifficulty !== undefined) {
      this.progressiveDifficulty = options.progressiveDifficulty;
    }
    if (options?.forkMode !== undefined) {
      this.forkMode = options.forkMode;
    }
    if (options?.campaignTree !== undefined) {
      this.campaignTree = options.campaignTree;
    }
    if (options?.pacingMode !== undefined) {
      this.pacingMode = options.pacingMode;
      this.pacingFlags = resolvePacingFlags(options.pacingMode);
    }
    // Always reset unconditionally so capture/QA scenarios never leak across resets.
    this.terrainExperiment = options?.terrainExperiment ?? null;
    this.rng = new SeededRng(seed);
    this.nextSegmentId = 1;
    this.nextSideSpurId = SIDE_SPUR_ID_BASE;
    this._recentTier1 = [];
    this.prev = null;
    this.nextLeft = null;
    this.nextCenter = null;
    this.nextRight = null;
    this.lookahead.clear();
    this._lookaheadLandmarks.length = 0;
    this._ghostSpines.length = 0;
    this._elevationSpines.length = 0;
    this.dirtyRectScratch.length = 0;
    this.goalExitGhostIds.clear();
    this.prebuiltSideSpurs.clear();
    this.forkAnnouncedOnCurr = false;
    this.committedBranchSteps.length = 0;
    this.clearTransientScratches();
    this.spawnedSegScratch.length = 0;
    this.advanceResultScratch.forkEntered = null;

    const stage = this.requireStage(startStageId);
    const useLevelEntry = options?.startWithLevelEntry ?? this.campaignTree !== null;
    const defaultStartHalfWidth =
      0.5 * (stage.terrain.halfWidth[0] + stage.terrain.halfWidth[1]) +
      this.computeExtraHalfWidth(0);
    const startHalfWidth = useLevelEntry
      ? resolveLevelEntryHalfWidthM(this.campaignTree?.entryHalfWidthM, defaultStartHalfWidth)
      : defaultStartHalfWidth;
    const pitchScale = this.campaignTree ? this.campaignTree.modifiers.pitchScale : 1.0;
    const basePitchDeg =
      0.5 * (stage.terrain.pitchDeg[0] + stage.terrain.pitchDeg[1]) * pitchScale;
    const startPitch = useLevelEntry
      ? -degToRad(clamp(basePitchDeg * 0.65, 7.5, 10.5))
      : -degToRad(basePitchDeg);
    const rootDepth = useLevelEntry ? 0 : this.campaignTree ? 1 : 0;

    const curr = this.createSegment({
      slot: 'curr',
      stage,
      parentSeed: null,
      startDistanceM: 0,
      startPosX: 0,
      startPosY: 0,
      startPosZ: 0,
      startYawRad: 0,
      startPitchRad: startPitch,
      startHalfWidth,
      prevSegmentId: null,
      hasFork: useLevelEntry
        ? false
        : this.campaignTree
          ? this.shouldSegmentFork(rootDepth, false)
          : this.shouldSegmentFork(rootDepth, false, null, this.progressiveDifficulty),
      isForkChild: false,
      forkSide: 'none',
      seamWorldX: 0,
      seamWorldY: 0,
      seamWorldZ: 0,
      seamYawRad: 0,
      allowIslandDivider: !useLevelEntry,
      hasUpstreamParent: false,
      treeDepth: rootDepth,
      isGoalStage: false,
      isFinaleGoalStage: false,
      isLevelEntry: useLevelEntry,
      parentTier1History: this.pacingFlags.bag2zone ? [] : undefined,
    });
    this.curr = curr;
    this._recentTier1 =
      this.pacingFlags.bag2zone && !curr.isLevelEntry && !curr.isGoalStage
        ? curr.tier1CooldownHistory
        : [];
    this.maybeAttachSideSpur(curr, true);
    // S6 ordering fix: build lookahead & rebuild elevationSpines + notify MountainField BEFORE firing onSegmentCreated
    this.promotedScratch.left = null;
    this.promotedScratch.center = null;
    this.promotedScratch.right = null;
    this.promotedSpursScratch.left = null;
    this.promotedSpursScratch.center = null;
    this.promotedSpursScratch.right = null;
    this.ensureLookaheadBranches(this.promotedScratch, this.promotedSpursScratch);
    if (options?.deferSegmentCreation) {
      return;
    }
    this.rebuildElevationSpines();
    this.notifyTopologyChanged(true);

    this.notifySegmentAndSpursCreated(curr);
    if (this.nextLeft) this.notifySegmentAndSpursCreated(this.nextLeft);
    if (this.nextCenter) this.notifySegmentAndSpursCreated(this.nextCenter);
    if (this.nextRight) this.notifySegmentAndSpursCreated(this.nextRight);
    this.syncForkBenchmarkMaxPoints();
  }

  getCommittedBranchSteps(): readonly TrailBranchSlot[] {
    return this.committedBranchSteps;
  }

  /**
   * Advances spine topology along a recorded branch sequence without invoking `onSegmentCreated`
   * or notifying `MountainField`. Pair with `reset(..., { deferSegmentCreation: true })` and
   * `finalizeDeferredReset()` for fast deterministic replay.
   */
  replayBranchSteps(
    steps: readonly TrailBranchSlot[],
    pruneDistanceM = DEFAULT_FORK_PRUNE_DISTANCE_M,
  ): boolean {
    let ok = true;
    for (let i = 0; i < steps.length; i++) {
      const slot = steps[i]!;
      const chosen =
        slot === 'left'
          ? this.nextLeft
          : slot === 'center'
            ? this.nextCenter
            : this.nextRight;
      if (chosen === null) {
        ok = false;
        break;
      }
      const pruneThreshold = Math.min(pruneDistanceM, chosen.length * 0.35);
      this.promoteBranch(chosen, slot, pruneThreshold, false, false);
    }
    this.prunedIdScratch.length = 0;
    this.spawnedSegScratch.length = 0;
    this.dirtyRectScratch.length = 0;
    return ok;
  }

  /**
   * Completes a deferred reset/replay by rebuilding `elevationSpines`, notifying `MountainField`
   * once at the final coordinates, and firing `onSegmentCreated` for the active window.
   */
  finalizeDeferredReset(): void {
    this.dirtyRectScratch.length = 0;
    this.rebuildElevationSpines();
    this.notifyTopologyChanged(true);
    if (this.prev) this.notifySegmentAndSpursCreated(this.prev);
    this.notifySegmentAndSpursCreated(this.curr);
    if (this.nextLeft) this.notifySegmentAndSpursCreated(this.nextLeft);
    if (this.nextCenter) this.notifySegmentAndSpursCreated(this.nextCenter);
    if (this.nextRight) this.notifySegmentAndSpursCreated(this.nextRight);
    this.syncForkBenchmarkMaxPoints();
  }

  /**
   * Attaches a convergent `SideSpur` pocket loop to an active parent segment, updating
   * `elevationSpines` and topology listeners before firing `onSegmentCreated(spur)`.
   */
  attachSideSpur(
    parent: TrailSegment,
    options?: SideSpurAttachOptions,
  ): TrailSegment | null {
    this.dirtyRectScratch.length = 0;
    const spur = this.tryCreateAndPushSideSpur(parent, options);
    if (!spur) return null;
    this.rebuildElevationSpines();
    this.notifyTopologyChanged(false);
    this.onSegmentCreated?.(spur);
    return spur;
  }

  private syncForkBenchmarkMaxPoints(): void {
    if (this.curr.forkBenchmarkMaxPoints <= 0) {
      this.curr.forkBenchmarkMaxPoints = this.curr.maxDoublePresentPoints;
    }
    if (!this.curr.isGoalStage && this.nextLeft !== null && this.nextRight !== null) {
      const pairMax = Math.max(
        this.nextLeft.maxDoublePresentPoints,
        this.nextRight.maxDoublePresentPoints,
      );
      this.nextLeft.forkBenchmarkMaxPoints = pairMax;
      this.nextRight.forkBenchmarkMaxPoints = pairMax;
      return;
    }
    if (this.nextLeft !== null) {
      this.nextLeft.forkBenchmarkMaxPoints = this.nextLeft.maxDoublePresentPoints;
    }
    if (this.nextCenter !== null) {
      this.nextCenter.forkBenchmarkMaxPoints = this.nextCenter.maxDoublePresentPoints;
    }
    if (this.nextRight !== null) {
      this.nextRight.forkBenchmarkMaxPoints = this.nextRight.maxDoublePresentPoints;
    }
  }

  getActiveSegmentById(segmentId: number): TrailSegment | null {
    return (
      this.findSegmentOrSpurById(this.curr, segmentId) ??
      this.findSegmentOrSpurById(this.prev, segmentId) ??
      this.findSegmentOrSpurById(this.nextLeft, segmentId) ??
      this.findSegmentOrSpurById(this.nextCenter, segmentId) ??
      this.findSegmentOrSpurById(this.nextRight, segmentId)
    );
  }

  private findSegmentOrSpurById(seg: TrailSegment | null, segmentId: number): TrailSegment | null {
    if (seg === null) return null;
    if (seg.id === segmentId) return seg;
    const spurs = seg.sideSpurs;
    for (let i = 0; i < spurs.length; i++) {
      const sp = spurs[i]!;
      if (sp.id === segmentId) return sp;
    }
    return null;
  }

  private isSideSpurOf(segmentId: number, parent: TrailSegment): boolean {
    const spurs = parent.sideSpurs;
    for (let i = 0; i < spurs.length; i++) {
      if (spurs[i]!.id === segmentId) return true;
    }
    return false;
  }

  private notifySegmentAndSpursCreated(seg: TrailSegment): void {
    this.onSegmentCreated?.(seg);
    const spurs = seg.sideSpurs;
    for (let i = 0; i < spurs.length; i++) {
      this.onSegmentCreated?.(spurs[i]!);
    }
  }

  collectSpinesInBounds(
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    padM: number,
    outSpines: SpineView[],
  ): void {
    outSpines.length = 0;
    const qMinX = minX - padM;
    const qMaxX = maxX + padM;
    const qMinZ = minZ - padM;
    const qMaxZ = maxZ + padM;

    const b = this.spineBoundsScratch;
    for (let i = 0; i < this._elevationSpines.length; i++) {
      const sp = this._elevationSpines[i]!;
      expandSpineBounds(sp, b, true);
      if (b.maxX >= qMinX && b.minX <= qMaxX && b.maxZ >= qMinZ && b.minZ <= qMaxZ) {
        outSpines.push(sp);
      }
    }
  }

  /**
   * Shifts all active segment polylines, spine LUTs, landmarks, fork seam anchors,
   * horizon spines, and ghost spines once each when floating-origin rebasing subtracts (deltaX, deltaY, deltaZ).
   */
  rebaseOrigin(deltaX: number, deltaY: number, deltaZ: number): void {
    this.curr.rebaseOrigin(deltaX, deltaY, deltaZ);
    this.prev?.rebaseOrigin(deltaX, deltaY, deltaZ);
    this.nextLeft?.rebaseOrigin(deltaX, deltaY, deltaZ);
    this.nextCenter?.rebaseOrigin(deltaX, deltaY, deltaZ);
    this.nextRight?.rebaseOrigin(deltaX, deltaY, deltaZ);

    const tier1 = this.lookahead.tier1Spines;
    for (let i = 0; i < tier1.length; i++) {
      tier1[i]!.rebaseOrigin(deltaX, deltaY, deltaZ);
    }
    const tier1Spurs = this.lookahead.tier1SideSpurs;
    for (let i = 0; i < tier1Spurs.length; i++) {
      tier1Spurs[i]!.rebaseOrigin(deltaX, deltaY, deltaZ);
    }
    const tier2 = this.lookahead.tier2Spines;
    for (let i = 0; i < tier2.length; i++) {
      tier2[i]!.rebaseOrigin(deltaX, deltaY, deltaZ);
    }
    for (let i = 0; i < this._ghostSpines.length; i++) {
      this._ghostSpines[i]!.rebaseOrigin(deltaX, deltaY, deltaZ);
    }
    for (let i = 0; i < this._lookaheadLandmarks.length; i++) {
      const lm = this._lookaheadLandmarks[i] as {
        worldX: number;
        worldY: number;
        worldZ: number;
      };
      lm.worldX -= deltaX;
      lm.worldY -= deltaY;
      lm.worldZ -= deltaZ;
    }
  }

  /**
   * Warm-started O(1) zero-allocation active-window projection mapping world (posX, posZ)
   * onto [prev, curr, nextLeft, nextRight] across on-piste, off-piste, and Model A fork seams.
   */
  projectActiveWindow(
    posX: number,
    posZ: number,
    hintSegmentId: number,
    hintS: number,
    out: ActiveTrackProjectionOut,
  ): ActiveTrackProjectionOut {
    const hintSeg = hintSegmentId >= 0 ? this.getActiveSegmentById(hintSegmentId) : null;
    if (hintSeg === null) {
      this.findBestAcrossWindow(posX, posZ, out);
      return out;
    }

    const overflowed = this.projectLocalWindow(hintSeg, posX, posZ, hintS, 3, this.queryScratchA);
    let bestSeg: TrailSegment = hintSeg;
    let bestS = this.queryScratchA.s;
    let bestDistSq = this.queryScratchA.distSq;
    let handedBackFromSpurId = -1;

    if (hintSeg.isSideSpur && hintSeg.parentSegmentId !== null) {
      const ownerParent = this.getActiveSegmentById(hintSeg.parentSegmentId);
      if (ownerParent !== null) {
        if (bestS <= SIDE_SPUR_HANDBACK_M || bestS >= hintSeg.length - SIDE_SPUR_HANDBACK_M) {
          this.projectFullSegment(ownerParent, posX, posZ, this.queryScratchB);
          bestSeg = ownerParent;
          bestS = this.queryScratchB.s;
          bestDistSq = this.queryScratchB.distSq;
          handedBackFromSpurId = hintSeg.id;
        } else {
          this.projectFullSegment(ownerParent, posX, posZ, this.queryScratchB);
          if (this.queryScratchB.distSq + SIDE_SPUR_HYSTERESIS_SQ < bestDistSq) {
            bestSeg = ownerParent;
            bestS = this.queryScratchB.s;
            bestDistSq = this.queryScratchB.distSq;
            handedBackFromSpurId = hintSeg.id;
          }
        }
      }
    }

    if (this.prev && bestSeg.id === this.prev.id) {
      const alongPrevSeam = this.computeAlongSeam(this.prev, posX, posZ);
      if (alongPrevSeam > 0 || bestS >= this.prev.length - 15) {
        this.projectFullSegment(this.curr, posX, posZ, this.queryScratchB);
        if (alongPrevSeam > 0 || this.queryScratchB.distSq < bestDistSq) {
          bestSeg = this.curr;
          bestS = this.queryScratchB.s;
          bestDistSq = this.queryScratchB.distSq;
        }
      }
    }

    if (
      bestSeg.id === this.curr.id &&
      (this.nextLeft !== null || this.nextCenter !== null || this.nextRight !== null)
    ) {
      const alongSeam = this.computeAlongSeam(this.curr, posX, posZ);
      if (this.curr.isGoalStage || this.curr.fork.hasFork) {
        if (alongSeam > 0) {
          const bestExit = this.projectBestNextChild(posX, posZ);
          if (bestExit !== null) {
            bestSeg = bestExit;
            bestS = this.bestChildScratch.s;
            bestDistSq = this.bestChildScratch.distSq;
          }
        } else if (this.prev && bestS <= 12) {
          this.projectFullSegment(this.prev, posX, posZ, this.queryScratchB);
          if (this.queryScratchB.distSq < bestDistSq) {
            bestSeg = this.prev;
            bestS = this.queryScratchB.s;
            bestDistSq = this.queryScratchB.distSq;
          }
        }
      } else if (this.nextLeft !== null) {
        if (alongSeam > 0 || bestS >= this.curr.length - 15) {
          this.projectFullSegment(this.nextLeft, posX, posZ, this.queryScratchB);
          if (alongSeam > 0 || this.queryScratchB.distSq < bestDistSq) {
            bestSeg = this.nextLeft;
            bestS = this.queryScratchB.s;
            bestDistSq = this.queryScratchB.distSq;
          }
        } else if (this.prev && bestS <= 12) {
          this.projectFullSegment(this.prev, posX, posZ, this.queryScratchB);
          if (this.queryScratchB.distSq < bestDistSq) {
            bestSeg = this.prev;
            bestS = this.queryScratchB.s;
            bestDistSq = this.queryScratchB.distSq;
          }
        }
      }
    } else if (
      bestSeg.id === this.nextLeft?.id ||
      bestSeg.id === this.nextCenter?.id ||
      bestSeg.id === this.nextRight?.id
    ) {
      const alongSeam = this.computeAlongSeam(this.curr, posX, posZ);
      const lockedGoalExit =
        bestSeg.goalBranchChoice !== null && (alongSeam > 0.2 || bestS >= 0.5);
      if (!lockedGoalExit && alongSeam <= 0 && !bestSeg.isGoalStage) {
        this.projectFullSegment(this.curr, posX, posZ, this.queryScratchB);
        bestSeg = this.curr;
        bestS = this.queryScratchB.s;
        bestDistSq = this.queryScratchB.distSq;
      } else if (
        bestSeg.goalBranchChoice === null &&
        this.nextLeft &&
        this.nextRight &&
        bestS < DEFAULT_FORK_PRUNE_DISTANCE_M
      ) {
        const sibling = bestSeg.id === this.nextLeft.id ? this.nextRight : this.nextLeft;
        this.projectFullSegment(sibling, posX, posZ, this.queryScratchB);
        if (this.queryScratchB.distSq < bestDistSq) {
          bestSeg = sibling;
          bestS = this.queryScratchB.s;
          bestDistSq = this.queryScratchB.distSq;
        }
      }
    }

    if (
      (bestSeg === this.curr || bestSeg === this.prev) &&
      bestSeg.sideSpurs.length > 0
    ) {
      const spurs = bestSeg.sideSpurs;
      for (let i = 0; i < spurs.length; i++) {
        const spur = spurs[i]!;
        if (spur.id === handedBackFromSpurId) continue;
        if (bestS < spur.parentStartS - 4 || bestS > spur.parentEndS + 4) continue;
        this.projectFullSegment(spur, posX, posZ, this.queryScratchB);
        if (
          this.queryScratchB.s > SIDE_SPUR_HANDBACK_M &&
          this.queryScratchB.s < spur.length - SIDE_SPUR_HANDBACK_M &&
          this.queryScratchB.distSq + SIDE_SPUR_HYSTERESIS_SQ < bestDistSq
        ) {
          bestSeg = spur;
          bestS = this.queryScratchB.s;
          bestDistSq = this.queryScratchB.distSq;
        }
      }
    }

    if (overflowed && (bestS <= 1e-4 || bestS >= bestSeg.length - 1e-4)) {
      this.findBestAcrossWindow(posX, posZ, out);
      return out;
    }

    this.populateTrackProjection(bestSeg, bestS, bestDistSq, posX, posZ, out);
    return out;
  }

  /**
   * Advances the sliding window when the skier passes `pruneDistanceM` (~40m) onto a chosen branch
   * (either on-piste or off-piste past the fork seam plane), promoting horizon spines and pruning old segments.
   */
  updateProgression(
    activeSegmentId: number,
    activeS: number,
    pruneDistanceM = DEFAULT_FORK_PRUNE_DISTANCE_M,
    skierPosX?: number,
    skierPosZ?: number,
  ): AdvanceWindowResult {
    this.prunedIdScratch.length = 0;
    this.spawnedSegScratch.length = 0;
    this.advanceResultScratch.forkEntered = null;

    if (
      this.isSideSpurOf(activeSegmentId, this.curr) ||
      (this.prev !== null && this.isSideSpurOf(activeSegmentId, this.prev))
    ) {
      return this.advanceResultScratch;
    }

    const onLeft = this.nextLeft !== null && activeSegmentId === this.nextLeft.id;
    const onCenter = this.nextCenter !== null && activeSegmentId === this.nextCenter.id;
    const onRight = this.nextRight !== null && activeSegmentId === this.nextRight.id;

    let chosen: TrailSegment | null = onLeft
      ? this.nextLeft
      : onCenter
        ? this.nextCenter
        : onRight
          ? this.nextRight
          : null;
    let chosenSide: 'left' | 'center' | 'right' = onLeft
      ? 'left'
      : onCenter
        ? 'center'
        : 'right';
    let effectiveS = activeS;

    if (!chosen) {
      if (
        skierPosX === undefined ||
        skierPosZ === undefined ||
        (this.nextLeft === null && this.nextCenter === null && this.nextRight === null)
      ) {
        return this.advanceResultScratch;
      }
      const alongSeam = this.computeAlongSeam(this.curr, skierPosX, skierPosZ);
      if (alongSeam <= 0.2) {
        return this.advanceResultScratch;
      }

      chosen = this.projectBestNextChild(skierPosX, skierPosZ);
      if (!chosen) {
        return this.advanceResultScratch;
      }
      chosenSide = this.bestChildScratch.side;
      effectiveS = Math.max(this.bestChildScratch.s, alongSeam);
    }

    if (!this.forkAnnouncedOnCurr && effectiveS > 0.2) {
      this.forkAnnouncedOnCurr = true;
      if (this.curr.fork.hasFork) {
        this.advanceResultScratch.forkEntered = {
          chosenSide,
          newSegment: chosen,
          previousStageId: this.curr.stageId,
        };
      }
    }

    const pruneThreshold = Math.min(pruneDistanceM, chosen.length * 0.35);
    if (effectiveS < pruneThreshold) {
      return this.advanceResultScratch;
    }

    this.promoteBranch(chosen, chosenSide, pruneThreshold, true, true);
    return this.advanceResultScratch;
  }

  private promoteBranch(
    chosen: TrailSegment,
    chosenSide: TrailBranchSlot,
    pruneThreshold: number,
    emitCreated: boolean,
    notifyTopology: boolean,
  ): void {
    this.committedBranchSteps.push(chosenSide);

    if (chosen.goalBranchChoice !== null) {
      // Seamless Goal Stage exit branch -> switch active campaign/endless mode
      this.campaignTree = chosen.branchCampaignTree;
      this.progressiveDifficulty = chosen.branchProgressiveDifficulty;
      this.initialStageId = chosen.stageId;
    }

    // Extract promoted Tier-1 children & pre-built SideSpur spines before clearing the lookahead tree
    const promoted = this.lookahead.copyChildrenOf(chosen.id, this.promotedScratch);
    this.promotedSpursScratch.left = promoted.left ? this.lookahead.getSideSpur(promoted.left.id) : null;
    this.promotedSpursScratch.center = promoted.center
      ? this.lookahead.getSideSpur(promoted.center.id)
      : null;
    this.promotedSpursScratch.right = promoted.right
      ? this.lookahead.getSideSpur(promoted.right.id)
      : null;

    // Collect all unchosen active next segments and their Tier-1 lookahead subtrees (including spurs)
    this.unchosenSegsScratch.length = 0;
    this.unchosenHorizonsScratch.length = 0;
    this.unchosenHorizonSpursScratch.length = 0;
    const activeNexts = this.collectActiveNextSegments(this.activeNextSegsScratch);
    for (let i = 0; i < activeNexts.length; i++) {
      const seg = activeNexts[i]!;
      if (seg === chosen) continue;
      this.unchosenSegsScratch.push(seg);
      this.lookahead.collectChildrenOf(seg.id, this.unchosenHorizonsScratch);
    }
    for (let i = 0; i < this.unchosenHorizonsScratch.length; i++) {
      const hSpur = this.lookahead.getSideSpur(this.unchosenHorizonsScratch[i]!.id);
      if (hSpur !== null) {
        this.unchosenHorizonSpursScratch.push(hSpur);
      }
    }

    this.dirtyRectScratch.length = 0;
    const oldTier2 = this.lookahead.tier2Spines;
    for (let i = 0; i < oldTier2.length; i++) {
      this.recordSpineDirtyRect(oldTier2[i]!);
    }
    this.lookahead.clear();

    if (this.prev) {
      this.prunedIdScratch.push(this.prev.id);
      if (this.prev.isGoalStage && this.prev.spine.macroNodes.useDownstreamExt) {
        this.recordDownstreamExtDirtyRect(this.prev.spine);
        this.prev.spine.setHasDownstreamChildren(true);
      }
      this._ghostSpines.push(this.prev.spine);
      for (let i = 0; i < this.prev.sideSpurs.length; i++) {
        const spur = this.prev.sideSpurs[i]!;
        this.prunedIdScratch.push(spur.id);
        this._ghostSpines.push(spur.spine);
      }
    }
    const isGoalBranchExit = chosen.goalBranchChoice !== null;
    const archiveUnchosenSeg = (seg: TrailSegment): void => {
      this.prunedIdScratch.push(seg.id);
      if (isGoalBranchExit || seg.isGoalStage || seg.isLevelEntry) {
        if (seg.spine.macroNodes.useDownstreamExt) {
          this.recordDownstreamExtDirtyRect(seg.spine);
          seg.spine.setHasDownstreamChildren(true);
        }
        this.goalExitGhostIds.add(seg.id);
      }
      this._ghostSpines.push(seg.spine);
      for (let i = 0; i < seg.sideSpurs.length; i++) {
        const spur = seg.sideSpurs[i]!;
        this.prunedIdScratch.push(spur.id);
        if (isGoalBranchExit) {
          this.goalExitGhostIds.add(spur.id);
        }
        this._ghostSpines.push(spur.spine);
      }
    };
    const archiveUnchosenHorizon = (sp: TrailSpine, allowDownExt: boolean): void => {
      if (allowDownExt && !sp.isGoalStage) {
        if (!sp.macroNodes.useDownstreamExt) {
          sp.setHasDownstreamChildren(false);
          this.recordDownstreamExtDirtyRect(sp);
        }
      } else {
        if (sp.macroNodes.useDownstreamExt) {
          this.recordDownstreamExtDirtyRect(sp);
          sp.setHasDownstreamChildren(true);
        }
        this.goalExitGhostIds.add(sp.id);
      }
      this._ghostSpines.push(sp);
    };
    for (let i = 0; i < this.unchosenSegsScratch.length; i++) {
      archiveUnchosenSeg(this.unchosenSegsScratch[i]!);
    }
    for (let i = 0; i < this.unchosenHorizonsScratch.length; i++) {
      archiveUnchosenHorizon(this.unchosenHorizonsScratch[i]!, !isGoalBranchExit);
    }
    for (let i = 0; i < this.unchosenHorizonSpursScratch.length; i++) {
      const hSpur = this.unchosenHorizonSpursScratch[i]!;
      if (isGoalBranchExit) {
        this.goalExitGhostIds.add(hSpur.id);
      }
      this._ghostSpines.push(hSpur);
    }

    this.curr.slot = 'prev';
    for (let i = 0; i < this.curr.sideSpurs.length; i++) {
      this.curr.sideSpurs[i]!.slot = 'prev';
    }
    this.prev = this.curr;
    chosen.slot = 'curr';
    for (let i = 0; i < chosen.sideSpurs.length; i++) {
      chosen.sideSpurs[i]!.slot = 'curr';
    }
    this.curr = chosen;
    this._recentTier1 =
      this.pacingFlags.bag2zone && !chosen.isLevelEntry && !chosen.isGoalStage
        ? chosen.tier1CooldownHistory
        : [];
    this.nextLeft = null;
    this.nextCenter = null;
    this.nextRight = null;
    this.forkAnnouncedOnCurr = false;

    this.ensureLookaheadBranches(promoted, this.promotedSpursScratch);
    if (emitCreated) {
      if (this.nextLeft) this.spawnedSegScratch.push(this.nextLeft);
      if (this.nextCenter) this.spawnedSegScratch.push(this.nextCenter);
      if (this.nextRight) this.spawnedSegScratch.push(this.nextRight);
    }

    // Prune deterministically from the spine at `pruneThreshold` so ghostSpines and downstream
    // `avoidSpines` repulsion are pure functions of (root recipe, branchChoices[]).
    chosen.sampleSpineFrame(pruneThreshold, this.frameScratch);
    this.pruneGhostSpines(this.frameScratch.posX, this.frameScratch.posZ);
    if (notifyTopology) {
      // S6 ordering fix: rebuild elevationSpines & notify MountainField BEFORE firing onSegmentCreated
      this.rebuildElevationSpines();
      this.notifyTopologyChanged(false);
    }

    if (emitCreated) {
      for (let i = 0; i < this.spawnedSegScratch.length; i++) {
        this.notifySegmentAndSpursCreated(this.spawnedSegScratch[i]!);
      }
      this.syncForkBenchmarkMaxPoints();
    }

    this.clearTransientScratches();
  }

  private clearTransientScratches(): void {
    this.avoidSpinesScratch.length = 0;
    this.builtH2Scratch.length = 0;
    this.promotedScratch.left = null;
    this.promotedScratch.center = null;
    this.promotedScratch.right = null;
    this.promotedSpursScratch.left = null;
    this.promotedSpursScratch.center = null;
    this.promotedSpursScratch.right = null;
    this.activeNextSegsScratch.length = 0;
    this.unchosenSegsScratch.length = 0;
    this.unchosenHorizonsScratch.length = 0;
    this.unchosenHorizonSpursScratch.length = 0;
    this.bestChildScratch.seg = null;
  }

  private buildGoalBranchConfigs(fromLevel: number): {
    readonly replay: GoalBranchConfig;
    readonly next: GoalBranchConfig;
    readonly restart: GoalBranchConfig;
  } {
    const curDef = getCampaignLevelDef(clamp(Math.round(fromLevel || 1), 1, CAMPAIGN_LEVEL_COUNT))!;
    const lv1Def = getCampaignLevelDef(1)!;
    const isFinale = curDef.levelNumber >= CAMPAIGN_LEVEL_COUNT;
    const nextDef = isFinale ? null : getCampaignLevelDef(curDef.levelNumber + 1)!;

    return {
      replay: {
        choice: 'replay',
        campaignTree: buildCampaignTreeConfig(curDef),
        startStageId: curDef.startStageId,
        progressiveDifficulty: false,
      },
      next:
        nextDef !== null
          ? {
              choice: 'next',
              campaignTree: buildCampaignTreeConfig(nextDef),
              startStageId: nextDef.startStageId,
              progressiveDifficulty: false,
            }
          : {
              choice: 'next',
              campaignTree: null,
              startStageId: DEFAULT_ENTRY_STAGE_ID,
              progressiveDifficulty: true,
            },
      restart: {
        choice: 'restart',
        campaignTree: buildCampaignTreeConfig(lv1Def),
        startStageId: lv1Def.startStageId,
        progressiveDifficulty: false,
      },
    };
  }

  private spawnGoalExitSpines(
    goalParent: TrailSpine | TrailSegment,
  ): { left: TrailSpine; center: TrailSpine; right: TrailSpine } {
    const endPose = goalParent.getEndPose();
    const r0X = Math.cos(endPose.yawRad);
    const r0Z = -Math.sin(endPose.yawRad);
    const fromLevel = this.campaignTree?.levelNumber ?? 1;
    const branchCfgs = this.buildGoalBranchConfigs(fromLevel);
    const laneCenterOffsetM = 18.5;
    const centerYaw = clamp(endPose.yawRad * 0.55, -degToRad(12), degToRad(12));
    const leftYaw = clamp(
      Math.max(centerYaw + degToRad(28), endPose.yawRad + degToRad(10)),
      centerYaw + degToRad(22),
      degToRad(46),
    );
    const rightYaw = clamp(
      Math.min(centerYaw - degToRad(28), endPose.yawRad - degToRad(10)),
      -degToRad(46),
      centerYaw - degToRad(22),
    );

    const buildBranch = (
      branch: GoalBranchConfig,
      side: 'left' | 'center' | 'right',
      lateralOffsetM: number,
      targetYaw: number,
      extraAvoid: readonly TrailSpine[],
    ): TrailSpine => {
      this.avoidSpinesScratch.length = 0;
      for (let i = 0; i < extraAvoid.length; i++) {
        this.avoidSpinesScratch.push(extraAvoid[i]!);
      }
      this.appendGhostSpinesToAvoid();
      const stage = this.requireStage(branch.startStageId);
      const sp = this.createHorizonSpine({
        stage,
        parentSeed: goalParent.seed,
        parentId: goalParent.id,
        startDistanceM: branch.campaignTree === null ? 0 : goalParent.startDistanceM + goalParent.length,
        startPosX: endPose.posX + lateralOffsetM * r0X,
        startPosY: endPose.posY,
        startPosZ: endPose.posZ + lateralOffsetM * r0Z,
        startYawRad: endPose.yawRad,
        startPitchRad: endPose.pitchRad,
        startHalfWidth: GOAL_LANE_BOUNDARY_X,
        hasFork: false,
        isForkChild: true,
        forkSide: side,
        seamWorldX: endPose.posX,
        seamWorldY: endPose.posY,
        seamWorldZ: endPose.posZ,
        seamYawRad: endPose.yawRad,
        allowIslandDivider: false,
        hasUpstreamParent: true,
        maxBranchYawRad: side === 'center' ? degToRad(24) : degToRad(46),
        targetBranchYawRad: targetYaw,
        bisectorYawRad: centerYaw,
        avoidSpines: this.avoidSpinesScratch,
        treeDepth: 0,
        isGoalStage: false,
        isFinaleGoalStage: false,
        isLevelEntry: true,
        goalBranchChoice: branch.choice,
        branchCampaignTree: branch.campaignTree,
        branchProgressiveDifficulty: branch.progressiveDifficulty,
      });
      this.recordSpineDirtyRect(sp);
      return sp;
    };

    // Build center -> left -> right so outer wings repel cleanly from already-integrated inner exits
    const center = buildBranch(branchCfgs.next, 'center', 0, centerYaw, []);
    const left = buildBranch(branchCfgs.replay, 'left', -laneCenterOffsetM, leftYaw, [center]);
    const right = buildBranch(branchCfgs.restart, 'right', laneCenterOffsetM, rightYaw, [
      center,
      left,
    ]);
    return { left, center, right };
  }

  private collectActiveNextSegments(out: TrailSegment[]): readonly TrailSegment[] {
    out.length = 0;
    if (this.nextLeft) out.push(this.nextLeft);
    if (this.nextCenter) out.push(this.nextCenter);
    if (this.nextRight) out.push(this.nextRight);
    return out;
  }

  private rebuildTier1ListFromActiveNexts(): void {
    this.activeNextIdsScratch.length = 0;
    if (this.nextLeft) this.activeNextIdsScratch.push(this.nextLeft.id);
    if (this.nextCenter) this.activeNextIdsScratch.push(this.nextCenter.id);
    if (this.nextRight) this.activeNextIdsScratch.push(this.nextRight.id);
    this.lookahead.rebuildTier1List(this.activeNextIdsScratch);
  }

  private spawnForkChildSpine(
    parent: SpineBranchParent,
    side: 'left' | 'right',
    avoid: readonly TrailSpine[],
    maxBranchYawRad: number,
    targetBranchYawRad: number,
    bisectorYawRad: number,
    prebuildSpur = false,
  ): TrailSpine {
    const pEnd = parent.getEndPose();
    const bhw = 0.5 * pEnd.halfWidth;
    const r0X = Math.cos(pEnd.yawRad);
    const r0Z = -Math.sin(pEnd.yawRad);
    const sign = side === 'left' ? -1 : 1;
    const stageId =
      side === 'left'
        ? (parent.fork.leftStageId ?? parent.stageId)
        : (parent.fork.rightStageId ?? parent.stageId);
    const forkContract =
      side === 'left'
        ? (parent.fork.leftContract ?? null)
        : (parent.fork.rightContract ?? null);
    const forkDifficultyRole: ForkDifficultyRole =
      side === 'left'
        ? (parent.fork.leftDifficultyRole ?? 'neutral')
        : (parent.fork.rightDifficultyRole ?? 'neutral');
    const stage = this.requireStage(stageId);
    const childDepth = this.campaignTree ? parent.treeDepth + 1 : 0;
    const parentHistory = this.pacingFlags.bag2zone
      ? parent.isLevelEntry || parent.isGoalStage
        ? []
        : (parent.tier1CooldownHistory ?? [])
      : undefined;
    const child = this.createHorizonSpine({
      stage,
      parentSeed: parent.seed,
      parentId: parent.id,
      startDistanceM: parent.startDistanceM + parent.length,
      startPosX: pEnd.posX + sign * bhw * r0X,
      startPosY: pEnd.posY,
      startPosZ: pEnd.posZ + sign * bhw * r0Z,
      startYawRad: pEnd.yawRad,
      startPitchRad: pEnd.pitchRad,
      startHalfWidth: bhw,
      hasFork: this.shouldSegmentFork(childDepth, false),
      isForkChild: true,
      forkSide: side,
      seamWorldX: pEnd.posX,
      seamWorldY: pEnd.posY,
      seamWorldZ: pEnd.posZ,
      seamYawRad: pEnd.yawRad,
      hasUpstreamParent: true,
      maxBranchYawRad,
      targetBranchYawRad,
      bisectorYawRad,
      avoidSpines: avoid,
      treeDepth: childDepth,
      isGoalStage: false,
      isFinaleGoalStage: false,
      forkContract,
      forkDifficultyRole,
      parentTier1History: parentHistory,
    }, prebuildSpur);
    this.recordSpineDirtyRect(child);
    return child;
  }

  private spawnStraightContinuationSpine(
    parent: SpineBranchParent,
    avoid: readonly TrailSpine[],
    maxBranchYawRad: number,
    targetBranchYawRad: number,
    bisectorYawRad: number,
    prebuildSpur = false,
  ): TrailSpine {
    const pEnd = parent.getEndPose();
    const childIsGoal = this.isNextChildGoalStage(parent.treeDepth, parent.isGoalStage);
    const childDepth = this.campaignTree ? parent.treeDepth + 1 : 0;
    const beatStage =
      !childIsGoal && this.pacingFlags.chapterArc && this.campaignTree?.beats
        ? this.resolveBeatPreferredStage(this.campaignTree, childDepth)
        : undefined;
    const stage = childIsGoal
      ? (this.lookupStage(GOAL_STAGE_ID) ?? getStageDef(GOAL_STAGE_ID) ?? parent.stage)
      : (beatStage ?? parent.stage);
    const parentHistory = this.pacingFlags.bag2zone
      ? parent.isLevelEntry || parent.isGoalStage
        ? []
        : (parent.tier1CooldownHistory ?? [])
      : undefined;
    const child = this.createHorizonSpine({
      stage,
      parentSeed: parent.seed,
      parentId: parent.id,
      startDistanceM: parent.startDistanceM + parent.length,
      startPosX: pEnd.posX,
      startPosY: pEnd.posY,
      startPosZ: pEnd.posZ,
      startYawRad: pEnd.yawRad,
      startPitchRad: pEnd.pitchRad,
      startHalfWidth: pEnd.halfWidth,
      hasFork: childIsGoal
        ? false
        : this.campaignTree
          ? this.shouldSegmentFork(childDepth, false)
          : true,
      isForkChild: false,
      forkSide: 'none',
      seamWorldX: pEnd.posX,
      seamWorldY: pEnd.posY,
      seamWorldZ: pEnd.posZ,
      seamYawRad: pEnd.yawRad,
      hasUpstreamParent: true,
      maxBranchYawRad,
      targetBranchYawRad,
      bisectorYawRad,
      avoidSpines: avoid,
      treeDepth: childDepth,
      isGoalStage: childIsGoal,
      isFinaleGoalStage: childIsGoal && (this.campaignTree?.isFinaleLevel ?? false),
      parentTier1History: parentHistory,
    }, prebuildSpur);
    this.recordSpineDirtyRect(child);
    return child;
  }

  private ensureLookaheadBranches(
    promoted: Readonly<LookaheadBranchSlots>,
    promotedSpurs: Readonly<LookaheadBranchSlots>,
  ): void {
    this.lookahead.clear();
    this._lookaheadLandmarks.length = 0;

    if (this.curr.isGoalStage) {
      this.populateGoalStageLookahead(promoted);
      return;
    }

    this.ensureActiveNextSegments(promoted, promotedSpurs);
    if (this.populateTier1Lookahead()) {
      return;
    }
    this.populateTier2Lookahead();
  }

  private populateGoalStageLookahead(promoted: Readonly<LookaheadBranchSlots>): void {
    const exits =
      promoted.left && promoted.center && promoted.right
        ? { left: promoted.left, center: promoted.center, right: promoted.right }
        : this.spawnGoalExitSpines(this.curr);

    const segL = new TrailSegment(
      this.segmentConfigFromSpine(exits.left, 'nextLeft', this.curr.id, 0),
    );
    const segC = new TrailSegment(
      this.segmentConfigFromSpine(exits.center, 'nextCenter', this.curr.id, 0),
    );
    const segR = new TrailSegment(
      this.segmentConfigFromSpine(exits.right, 'nextRight', this.curr.id, 0),
    );
    this.nextLeft = segL;
    this.nextCenter = segC;
    this.nextRight = segR;
    this.curr.nextLeftId = segL.id;
    this.curr.nextCenterId = segC.id;
    this.curr.nextRightId = segR.id;
    this.curr.spine.setHasDownstreamChildren(true);

    const spawnExitContinuation = (
      seg: TrailSegment,
      targetYaw: number,
      avoidA: TrailSpine,
      avoidB: TrailSpine,
      extraAvoid: TrailSpine | null,
      extraAvoid2: TrailSpine | null = null,
    ): TrailSpine => {
      this.avoidSpinesScratch.length = 0;
      this.avoidSpinesScratch.push(avoidA, avoidB);
      if (extraAvoid) this.avoidSpinesScratch.push(extraAvoid);
      if (extraAvoid2) this.avoidSpinesScratch.push(extraAvoid2);
      this.appendGhostSpinesToAvoid();
      const sEnd = seg.getEndPose();
      const branchTree = seg.branchCampaignTree;
      const branchProg = seg.branchProgressiveDifficulty;
      const childDepth = branchTree ? 1 : 0;
      const childIsGoal = this.isNextChildGoalStage(0, false, branchTree);
      const stage = childIsGoal
        ? (this.lookupStage(GOAL_STAGE_ID) ?? getStageDef(GOAL_STAGE_ID) ?? seg.stage)
        : seg.stage;
      const sp = this.createHorizonSpine({
        stage,
        parentSeed: seg.seed,
        parentId: seg.id,
        startDistanceM: seg.startDistanceM + seg.length,
        startPosX: sEnd.posX,
        startPosY: sEnd.posY,
        startPosZ: sEnd.posZ,
        startYawRad: sEnd.yawRad,
        startPitchRad: sEnd.pitchRad,
        startHalfWidth: sEnd.halfWidth,
        hasFork: childIsGoal
          ? false
          : this.shouldSegmentFork(childDepth, false, branchTree, branchProg),
        isForkChild: false,
        forkSide: 'none',
        seamWorldX: sEnd.posX,
        seamWorldY: sEnd.posY,
        seamWorldZ: sEnd.posZ,
        seamYawRad: sEnd.yawRad,
        hasUpstreamParent: true,
        maxBranchYawRad: degToRad(46),
        targetBranchYawRad: targetYaw,
        bisectorYawRad: clamp(segC.getEndPose().yawRad, -degToRad(10), degToRad(10)),
        avoidSpines: this.avoidSpinesScratch,
        treeDepth: childDepth,
        isGoalStage: childIsGoal,
        isFinaleGoalStage: childIsGoal && (branchTree?.isFinaleLevel ?? false),
        branchCampaignTree: branchTree,
        branchProgressiveDifficulty: branchProg,
        branchInitialStageId: seg.stageId,
        parentTier1History: this.pacingFlags.bag2zone ? [] : undefined,
      }, true);
      sp.setHasDownstreamChildren(false);
      this.recordSpineDirtyRect(sp);
      return sp;
    };

    const cEndYaw = clamp(segC.getEndPose().yawRad, -degToRad(10), degToRad(10));
    const lEndYaw = clamp(
      Math.max(segL.getEndPose().yawRad, cEndYaw + degToRad(32)),
      cEndYaw + degToRad(28),
      degToRad(44),
    );
    const rEndYaw = clamp(
      Math.min(segR.getEndPose().yawRad, cEndYaw - degToRad(32)),
      -degToRad(44),
      cEndYaw - degToRad(28),
    );
    const hC = spawnExitContinuation(segC, cEndYaw, segL.spine, segR.spine, null);
    const hLL = spawnExitContinuation(segL, lEndYaw, segC.spine, segR.spine, hC);
    const hRL = spawnExitContinuation(segR, rEndYaw, segC.spine, segL.spine, hC, hLL);
    this.lookahead.setChild(segL.id, 'left', hLL);
    this.lookahead.setChild(segC.id, 'left', hC);
    this.lookahead.setChild(segR.id, 'left', hRL);
    this.attachTier1LookaheadSideSpur(hLL);
    this.attachTier1LookaheadSideSpur(hC);
    this.attachTier1LookaheadSideSpur(hRL);

    if (segL.spine.macroNodes.useDownstreamExt) this.recordDownstreamExtDirtyRect(segL.spine);
    if (segC.spine.macroNodes.useDownstreamExt) this.recordDownstreamExtDirtyRect(segC.spine);
    if (segR.spine.macroNodes.useDownstreamExt) this.recordDownstreamExtDirtyRect(segR.spine);
    segL.spine.setHasDownstreamChildren(true);
    segC.spine.setHasDownstreamChildren(true);
    segR.spine.setHasDownstreamChildren(true);
    this.rebuildTier1ListFromActiveNexts();

    const builtGoalH2 = this.builtH2Scratch;
    builtGoalH2.length = 0;
    const populateGoalH2Avoid = (avoidA: TrailSpine, avoidB: TrailSpine): void => {
      this.avoidSpinesScratch.length = 0;
      this.avoidSpinesScratch.push(avoidA, avoidB);
      for (let i = 0; i < builtGoalH2.length; i++) {
        this.avoidSpinesScratch.push(builtGoalH2[i]!);
      }
      this.appendGhostSpinesToAvoid();
    };

    const hCBisector = clamp(hC.getEndPose().yawRad, -degToRad(10), degToRad(10));
    if (!hC.isGoalStage && hC.fork.hasFork) {
      const cEnd = hC.getEndPose();
      const bhw = 0.5 * cEnd.halfWidth;
      const r0X = Math.cos(cEnd.yawRad);
      const r0Z = -Math.sin(cEnd.yawRad);
      const leftStage = this.requireStage(hC.fork.leftStageId ?? hC.stageId);
      const rightStage = this.requireStage(hC.fork.rightStageId ?? hC.stageId);

      populateGoalH2Avoid(hLL, hRL);
      const h2CR = this.spawnGoalHorizon2Apron(
        hC,
        rightStage,
        clamp(hCBisector - degToRad(10), -degToRad(26), degToRad(26)),
        hCBisector,
        this.avoidSpinesScratch,
        hC.branchCampaignTree,
        hC.branchProgressiveDifficulty,
        segC.stageId,
        'right',
        bhw,
        bhw * r0X,
        bhw * r0Z,
        true,
      );
      builtGoalH2.push(h2CR);
      this.lookahead.setChild(hC.id, 'right', h2CR);

      populateGoalH2Avoid(hLL, hRL);
      const h2CL = this.spawnGoalHorizon2Apron(
        hC,
        leftStage,
        clamp(hCBisector + degToRad(10), -degToRad(26), degToRad(26)),
        hCBisector,
        this.avoidSpinesScratch,
        hC.branchCampaignTree,
        hC.branchProgressiveDifficulty,
        segC.stageId,
        'left',
        bhw,
        -bhw * r0X,
        -bhw * r0Z,
        true,
      );
      builtGoalH2.push(h2CL);
      this.lookahead.setChild(hC.id, 'left', h2CL);
    } else {
      populateGoalH2Avoid(hLL, hRL);
      const h2C = this.spawnGoalHorizon2Apron(
        hC,
        hC.isGoalStage ? this.requireStage(segC.stageId) : hC.stage,
        hCBisector,
        hCBisector,
        this.avoidSpinesScratch,
        hC.branchCampaignTree,
        hC.branchProgressiveDifficulty,
        segC.stageId,
      );
      builtGoalH2.push(h2C);
      this.lookahead.setChild(hC.id, 'left', h2C);
    }

    populateGoalH2Avoid(hC, hRL);
    const h2L = this.spawnGoalHorizon2Apron(
      hLL,
      hLL.isGoalStage ? this.requireStage(segL.stageId) : hLL.stage,
      clamp(
        Math.max(hLL.getEndPose().yawRad, hCBisector + degToRad(34)),
        hCBisector + degToRad(28),
        degToRad(48),
      ),
      hCBisector,
      this.avoidSpinesScratch,
      hLL.branchCampaignTree,
      hLL.branchProgressiveDifficulty,
      segL.stageId,
    );
    builtGoalH2.push(h2L);
    this.lookahead.setChild(hLL.id, 'left', h2L);

    populateGoalH2Avoid(hC, hLL);
    const h2R = this.spawnGoalHorizon2Apron(
      hRL,
      hRL.isGoalStage ? this.requireStage(segR.stageId) : hRL.stage,
      clamp(
        Math.min(hRL.getEndPose().yawRad, hCBisector - degToRad(34)),
        -degToRad(48),
        hCBisector - degToRad(28),
      ),
      hCBisector,
      this.avoidSpinesScratch,
      hRL.branchCampaignTree,
      hRL.branchProgressiveDifficulty,
      segR.stageId,
    );
    builtGoalH2.push(h2R);
    this.lookahead.setChild(hRL.id, 'left', h2R);

    if (hLL.macroNodes.useDownstreamExt) this.recordDownstreamExtDirtyRect(hLL);
    if (hC.macroNodes.useDownstreamExt) this.recordDownstreamExtDirtyRect(hC);
    if (hRL.macroNodes.useDownstreamExt) this.recordDownstreamExtDirtyRect(hRL);
    hLL.setHasDownstreamChildren(true);
    hC.setHasDownstreamChildren(true);
    hRL.setHasDownstreamChildren(true);
    this.lookahead.rebuildTier2List();
    this.avoidSpinesScratch.length = 0;
    this.builtH2Scratch.length = 0;
  }

  private ensureActiveNextSegments(
    promoted: Readonly<LookaheadBranchSlots>,
    promotedSpurs: Readonly<LookaheadBranchSlots>,
  ): void {
    const endPose = this.curr.getEndPose();
    const currChildDepth = this.campaignTree ? this.curr.treeDepth + 1 : 0;
    if (this.curr.fork.hasFork) {
      const leftId = this.curr.fork.leftStageId ?? this.curr.stageId;
      const rightId = this.curr.fork.rightStageId ?? this.curr.stageId;
      const leftStage = this.requireStage(leftId);
      const rightStage = this.requireStage(rightId);
      const childForks = this.shouldSegmentFork(currChildDepth, false);

      const branchHalfWidth = 0.5 * endPose.halfWidth;
      const r0X = Math.cos(endPose.yawRad);
      const r0Z = -Math.sin(endPose.yawRad);

      if (!this.nextLeft) {
        const segL = promoted.left
          ? new TrailSegment(
              this.segmentConfigFromSpine(promoted.left, 'nextLeft', this.curr.id),
            )
          : this.createSegment({
              slot: 'nextLeft',
              stage: leftStage,
              parentSeed: this.curr.seed,
              startDistanceM: this.curr.startDistanceM + this.curr.length,
              startPosX: endPose.posX - branchHalfWidth * r0X,
              startPosY: endPose.posY,
              startPosZ: endPose.posZ - branchHalfWidth * r0Z,
              startYawRad: endPose.yawRad,
              startPitchRad: endPose.pitchRad,
              startHalfWidth: branchHalfWidth,
              prevSegmentId: this.curr.id,
              hasFork: childForks,
              isForkChild: true,
              forkSide: 'left',
              seamWorldX: endPose.posX,
              seamWorldY: endPose.posY,
              seamWorldZ: endPose.posZ,
              seamYawRad: endPose.yawRad,
              hasUpstreamParent: true,
              targetBranchYawRad: clamp(
                endPose.yawRad * 0.5 + degToRad(22),
                -degToRad(44),
                degToRad(44),
              ),
              bisectorYawRad: endPose.yawRad * 0.5,
              treeDepth: currChildDepth,
              isGoalStage: false,
              isFinaleGoalStage: false,
              forkContract: this.curr.fork.leftContract ?? null,
              forkDifficultyRole: this.curr.fork.leftDifficultyRole ?? 'neutral',
              parentTier1History: this.pacingFlags.bag2zone
                ? this.curr.isLevelEntry || this.curr.isGoalStage
                  ? []
                  : this.curr.tier1CooldownHistory
                : undefined,
            });
        this.nextLeft = segL;
        this.curr.nextLeftId = segL.id;
        if (!promoted.left) {
          this.recordSpineDirtyRect(segL.spine);
          this.maybeAttachSideSpur(segL, false);
        } else if (promotedSpurs.left !== null) {
          this.wrapPromotedSideSpur(segL, promotedSpurs.left);
        }
      }

      if (!this.nextRight) {
        this.avoidSpinesScratch.length = 0;
        if (this.nextLeft) this.avoidSpinesScratch.push(this.nextLeft.spine);
        const segR = promoted.right
          ? new TrailSegment(
              this.segmentConfigFromSpine(promoted.right, 'nextRight', this.curr.id),
            )
          : this.createSegment({
              slot: 'nextRight',
              stage: rightStage,
              parentSeed: this.curr.seed,
              startDistanceM: this.curr.startDistanceM + this.curr.length,
              startPosX: endPose.posX + branchHalfWidth * r0X,
              startPosY: endPose.posY,
              startPosZ: endPose.posZ + branchHalfWidth * r0Z,
              startYawRad: endPose.yawRad,
              startPitchRad: endPose.pitchRad,
              startHalfWidth: branchHalfWidth,
              prevSegmentId: this.curr.id,
              hasFork: childForks,
              isForkChild: true,
              forkSide: 'right',
              seamWorldX: endPose.posX,
              seamWorldY: endPose.posY,
              seamWorldZ: endPose.posZ,
              seamYawRad: endPose.yawRad,
              hasUpstreamParent: true,
              targetBranchYawRad: clamp(
                endPose.yawRad * 0.5 - degToRad(22),
                -degToRad(44),
                degToRad(44),
              ),
              bisectorYawRad: endPose.yawRad * 0.5,
              avoidSpines: this.avoidSpinesScratch,
              treeDepth: currChildDepth,
              isGoalStage: false,
              isFinaleGoalStage: false,
              forkContract: this.curr.fork.rightContract ?? null,
              forkDifficultyRole: this.curr.fork.rightDifficultyRole ?? 'neutral',
              parentTier1History: this.pacingFlags.bag2zone
                ? this.curr.isLevelEntry || this.curr.isGoalStage
                  ? []
                  : this.curr.tier1CooldownHistory
                : undefined,
            });
        this.nextRight = segR;
        this.curr.nextRightId = segR.id;
        if (!promoted.right) {
          this.recordSpineDirtyRect(segR.spine);
          this.maybeAttachSideSpur(segR, false);
        } else if (promotedSpurs.right !== null) {
          this.wrapPromotedSideSpur(segR, promotedSpurs.right);
        }
      }
      this.curr.spine.setHasDownstreamChildren(true);
    } else if (!this.nextLeft) {
      const childIsGoal = this.isNextChildGoalStage(this.curr.treeDepth, this.curr.isGoalStage);
      const beatStage =
        !childIsGoal && this.pacingFlags.chapterArc && this.campaignTree?.beats
          ? this.resolveBeatPreferredStage(this.campaignTree, currChildDepth)
          : undefined;
      const segNext = promoted.left
        ? new TrailSegment(
            this.segmentConfigFromSpine(
              promoted.left,
              'nextLeft',
              this.curr.id,
              this.curr.sampleSafeX(this.curr.length),
            ),
          )
        : this.createSegment({
            slot: 'nextLeft',
            stage: childIsGoal
              ? (this.lookupStage(GOAL_STAGE_ID) ?? getStageDef(GOAL_STAGE_ID) ?? this.curr.stage)
              : (beatStage ?? this.curr.stage),
            parentSeed: this.curr.seed,
            startDistanceM: this.curr.startDistanceM + this.curr.length,
            startPosX: endPose.posX,
            startPosY: endPose.posY,
            startPosZ: endPose.posZ,
            startYawRad: endPose.yawRad,
            startPitchRad: endPose.pitchRad,
            startHalfWidth: endPose.halfWidth,
            prevSegmentId: this.curr.id,
            hasFork: childIsGoal
              ? false
              : this.campaignTree
                ? this.shouldSegmentFork(currChildDepth, false)
                : true,
            isForkChild: false,
            forkSide: 'none',
            seamWorldX: endPose.posX,
            seamWorldY: endPose.posY,
            seamWorldZ: endPose.posZ,
            seamYawRad: endPose.yawRad,
            initialSafeX: childIsGoal ? 0 : this.curr.sampleSafeX(this.curr.length),
            hasUpstreamParent: true,
            treeDepth: currChildDepth,
            isGoalStage: childIsGoal,
            isFinaleGoalStage: childIsGoal && (this.campaignTree?.isFinaleLevel ?? false),
            parentTier1History: this.pacingFlags.bag2zone
              ? this.curr.isLevelEntry || this.curr.isGoalStage
                ? []
                : this.curr.tier1CooldownHistory
              : undefined,
          });
      this.nextLeft = segNext;
      this.curr.nextLeftId = segNext.id;
      if (!promoted.left) {
        this.recordSpineDirtyRect(segNext.spine);
        this.maybeAttachSideSpur(segNext, false);
      } else if (promotedSpurs.left !== null) {
        this.wrapPromotedSideSpur(segNext, promotedSpurs.left);
      }
      this.curr.spine.setHasDownstreamChildren(true);
    }
  }

  /**
   * Builds Tier-1 horizon spines in symmetric center-outward order (LR -> RL -> LL -> RR),
   * storing them in canonical left-to-right order in `this.lookahead`.
   * Returns `true` when approaching a Goal Stage (where Tier-2 exit aprons are also built).
   */
  private populateTier1Lookahead(): boolean {
    this.justCreatedTier1IdsScratch.clear();

    if (this.nextLeft?.isGoalStage) {
      const exits = this.spawnGoalExitSpines(this.nextLeft);
      const pushExitGate = (spine: TrailSpine): void => {
        const lm = createLevelEntryChapterGateLandmark(
          spine,
          this.frameScratch,
          this.pisteScratch,
        );
        if (lm !== null) {
          this._lookaheadLandmarks.push(lm);
        }
      };
      pushExitGate(exits.left);
      pushExitGate(exits.center);
      pushExitGate(exits.right);
      this.lookahead.setChild(this.nextLeft.id, 'left', exits.left);
      this.lookahead.setChild(this.nextLeft.id, 'center', exits.center);
      this.lookahead.setChild(this.nextLeft.id, 'right', exits.right);
      if (this.nextLeft.spine.macroNodes.useDownstreamExt) {
        this.recordDownstreamExtDirtyRect(this.nextLeft.spine);
      }
      this.nextLeft.spine.setHasDownstreamChildren(true);
      this.rebuildTier1ListFromActiveNexts();

      const cEndYaw = clamp(exits.center.getEndPose().yawRad, -degToRad(10), degToRad(10));
      const lEndYaw = clamp(
        Math.max(exits.left.getEndPose().yawRad, cEndYaw + degToRad(32)),
        cEndYaw + degToRad(28),
        degToRad(44),
      );
      const rEndYaw = clamp(
        Math.min(exits.right.getEndPose().yawRad, cEndYaw - degToRad(32)),
        -degToRad(44),
        cEndYaw - degToRad(28),
      );

      this.avoidSpinesScratch.length = 0;
      this.avoidSpinesScratch.push(exits.left, exits.right);
      this.appendGhostSpinesToAvoid();
      const apronC = this.spawnGoalHorizon2Apron(
        exits.center,
        exits.center.stage,
        cEndYaw,
        cEndYaw,
        this.avoidSpinesScratch,
        exits.center.branchCampaignTree,
        exits.center.branchProgressiveDifficulty,
        exits.center.stageId,
      );

      this.avoidSpinesScratch.length = 0;
      this.avoidSpinesScratch.push(exits.center, exits.right, apronC);
      this.appendGhostSpinesToAvoid();
      const apronL = this.spawnGoalHorizon2Apron(
        exits.left,
        exits.left.stage,
        lEndYaw,
        cEndYaw,
        this.avoidSpinesScratch,
        exits.left.branchCampaignTree,
        exits.left.branchProgressiveDifficulty,
        exits.left.stageId,
      );

      this.avoidSpinesScratch.length = 0;
      this.avoidSpinesScratch.push(exits.center, exits.left, apronC, apronL);
      this.appendGhostSpinesToAvoid();
      const apronR = this.spawnGoalHorizon2Apron(
        exits.right,
        exits.right.stage,
        rEndYaw,
        cEndYaw,
        this.avoidSpinesScratch,
        exits.right.branchCampaignTree,
        exits.right.branchProgressiveDifficulty,
        exits.right.stageId,
      );

      if (exits.left.macroNodes.useDownstreamExt) this.recordDownstreamExtDirtyRect(exits.left);
      if (exits.center.macroNodes.useDownstreamExt) this.recordDownstreamExtDirtyRect(exits.center);
      if (exits.right.macroNodes.useDownstreamExt) this.recordDownstreamExtDirtyRect(exits.right);
      exits.left.setHasDownstreamChildren(true);
      exits.center.setHasDownstreamChildren(true);
      exits.right.setHasDownstreamChildren(true);

      this.lookahead.setChild(exits.left.id, 'left', apronL);
      this.lookahead.setChild(exits.center.id, 'left', apronC);
      this.lookahead.setChild(exits.right.id, 'left', apronR);
      this.lookahead.rebuildTier2List();
      return true;
    }

    const nextL = this.nextLeft;
    const nextR = this.nextRight;
    const hasNextLFork = nextL !== null && !nextL.isGoalStage && nextL.fork.hasFork;
    const hasNextRFork = nextR !== null && !nextR.isGoalStage && nextR.fork.hasFork;
    const t1CenterYaw = clamp(
      0.25 *
        ((nextL ? nextL.getEndPose().yawRad : 0) + (nextR ? nextR.getEndPose().yawRad : 0)),
      -degToRad(5),
      degToRad(5),
    );

    let createdLL: TrailSpine | null = null;
    let createdLR: TrailSpine | null = null;
    let createdRL: TrailSpine | null = null;

    if (nextL && hasNextLFork && !this.lookahead.getChild(nextL.id, 'right')) {
      this.avoidSpinesScratch.length = 0;
      if (nextR) this.avoidSpinesScratch.push(nextR.spine);
      this.appendGhostSpinesToAvoid();
      const lrMaxYaw = nextR ? degToRad(38) : degToRad(44);
      const lrTargetYaw = nextR ? t1CenterYaw + degToRad(14) : t1CenterYaw - degToRad(22);
      const lrBisector = nextR ? t1CenterYaw + degToRad(26) : t1CenterYaw;
      createdLR = this.spawnForkChildSpine(
        nextL,
        'right',
        this.avoidSpinesScratch,
        lrMaxYaw,
        lrTargetYaw,
        lrBisector,
        true,
      );
      this.lookahead.setChild(nextL.id, 'right', createdLR);
      this.attachTier1LookaheadSideSpur(createdLR);
      this.justCreatedTier1IdsScratch.add(createdLR.id);
    }
    if (nextR && hasNextRFork && !this.lookahead.getChild(nextR.id, 'left')) {
      this.avoidSpinesScratch.length = 0;
      if (createdLR) this.avoidSpinesScratch.push(createdLR);
      if (nextL) this.avoidSpinesScratch.push(nextL.spine);
      this.appendGhostSpinesToAvoid();
      createdRL = this.spawnForkChildSpine(
        nextR,
        'left',
        this.avoidSpinesScratch,
        degToRad(38),
        t1CenterYaw - degToRad(14),
        t1CenterYaw - degToRad(26),
        true,
      );
      this.lookahead.setChild(nextR.id, 'left', createdRL);
      this.attachTier1LookaheadSideSpur(createdRL);
      this.justCreatedTier1IdsScratch.add(createdRL.id);
    }
    if (nextL && hasNextLFork && !this.lookahead.getChild(nextL.id, 'left')) {
      this.avoidSpinesScratch.length = 0;
      if (createdLR) this.avoidSpinesScratch.push(createdLR);
      if (createdRL) this.avoidSpinesScratch.push(createdRL);
      if (nextR) this.avoidSpinesScratch.push(nextR.spine);
      this.appendGhostSpinesToAvoid();
      const llMaxYaw = nextR ? degToRad(55) : degToRad(44);
      const llTargetYaw = nextR ? t1CenterYaw + degToRad(38) : t1CenterYaw + degToRad(22);
      const llBisector = nextR ? t1CenterYaw + degToRad(26) : t1CenterYaw;
      createdLL = this.spawnForkChildSpine(
        nextL,
        'left',
        this.avoidSpinesScratch,
        llMaxYaw,
        llTargetYaw,
        llBisector,
        true,
      );
      this.lookahead.setChild(nextL.id, 'left', createdLL);
      this.attachTier1LookaheadSideSpur(createdLL);
      this.justCreatedTier1IdsScratch.add(createdLL.id);
    }
    if (nextR && hasNextRFork && !this.lookahead.getChild(nextR.id, 'right')) {
      this.avoidSpinesScratch.length = 0;
      if (createdRL) this.avoidSpinesScratch.push(createdRL);
      if (createdLR) this.avoidSpinesScratch.push(createdLR);
      if (createdLL) this.avoidSpinesScratch.push(createdLL);
      if (nextL) this.avoidSpinesScratch.push(nextL.spine);
      this.appendGhostSpinesToAvoid();
      const createdRR = this.spawnForkChildSpine(
        nextR,
        'right',
        this.avoidSpinesScratch,
        degToRad(55),
        t1CenterYaw - degToRad(38),
        t1CenterYaw - degToRad(26),
        true,
      );
      this.lookahead.setChild(nextR.id, 'right', createdRR);
      this.attachTier1LookaheadSideSpur(createdRR);
      this.justCreatedTier1IdsScratch.add(createdRR.id);
    }

    if (nextL && !nextL.isGoalStage && !hasNextLFork && !this.lookahead.getChild(nextL.id, 'left')) {
      this.avoidSpinesScratch.length = 0;
      if (createdRL) this.avoidSpinesScratch.push(createdRL);
      if (nextR) this.avoidSpinesScratch.push(nextR.spine);
      this.appendGhostSpinesToAvoid();
      createdLL = this.spawnStraightContinuationSpine(
        nextL,
        this.avoidSpinesScratch,
        degToRad(44),
        nextR ? t1CenterYaw + degToRad(24) : t1CenterYaw,
        t1CenterYaw,
        true,
      );
      this.lookahead.setChild(nextL.id, 'left', createdLL);
      this.lookahead.setChild(nextL.id, 'right', null);
      this.attachTier1LookaheadSideSpur(createdLL);
      this.justCreatedTier1IdsScratch.add(createdLL.id);
    }
    if (nextR && !nextR.isGoalStage && !hasNextRFork && !this.lookahead.getChild(nextR.id, 'left')) {
      this.avoidSpinesScratch.length = 0;
      if (createdLL) this.avoidSpinesScratch.push(createdLL);
      if (nextL) this.avoidSpinesScratch.push(nextL.spine);
      this.appendGhostSpinesToAvoid();
      createdRL = this.spawnStraightContinuationSpine(
        nextR,
        this.avoidSpinesScratch,
        degToRad(44),
        t1CenterYaw - degToRad(24),
        t1CenterYaw,
        true,
      );
      this.lookahead.setChild(nextR.id, 'left', createdRL);
      this.lookahead.setChild(nextR.id, 'right', null);
      this.attachTier1LookaheadSideSpur(createdRL);
      this.justCreatedTier1IdsScratch.add(createdRL.id);
    }

    if (nextL?.isGoalStage) {
      nextL.spine.setHasDownstreamChildren(false);
    } else if (nextL && this.lookahead.hasChildren(nextL.id)) {
      if (nextL.spine.macroNodes.useDownstreamExt) {
        this.recordDownstreamExtDirtyRect(nextL.spine);
      }
      nextL.spine.setHasDownstreamChildren(true);
    }
    if (nextR?.isGoalStage) {
      nextR.spine.setHasDownstreamChildren(false);
    } else if (nextR && this.lookahead.hasChildren(nextR.id)) {
      if (nextR.spine.macroNodes.useDownstreamExt) {
        this.recordDownstreamExtDirtyRect(nextR.spine);
      }
      nextR.spine.setHasDownstreamChildren(true);
    }

    this.rebuildTier1ListFromActiveNexts();
    this.avoidSpinesScratch.length = 0;
    return false;
  }

  /**
   * Builds Tier-2 horizon spines in symmetric center-outward order with ghost-boundary
   * anti-collision shifting: 2-rib straight (State 1), 4-rib umbrella (State 2), or
   * 8-rib umbrella LRR -> RLL -> LRL -> RLR -> LLR -> RRL -> LLL -> RRR (State 3).
   */
  private populateTier2Lookahead(): void {
    const hLL: TrailSpine | null = this.nextLeft
      ? this.lookahead.getChild(this.nextLeft.id, 'left')
      : null;
    const hLR: TrailSpine | null = this.nextLeft
      ? this.lookahead.getChild(this.nextLeft.id, 'right')
      : null;
    const hRL: TrailSpine | null = this.nextRight
      ? this.lookahead.getChild(this.nextRight.id, 'left')
      : null;
    const hRR: TrailSpine | null = this.nextRight
      ? this.lookahead.getChild(this.nextRight.id, 'right')
      : null;

    const builtH2 = this.builtH2Scratch;
    builtH2.length = 0;
    const tier1 = this.lookahead.tier1Spines;

    const populateTier2AvoidSpines = (parent: TrailSpine, twin: TrailSpine | null): void => {
      this.avoidSpinesScratch.length = 0;
      if (twin) {
        this.avoidSpinesScratch.push(twin);
      }
      for (let i = 0; i < builtH2.length; i++) {
        const sp = builtH2[i]!;
        if (sp !== twin) this.avoidSpinesScratch.push(sp);
      }
      for (let i = 0; i < tier1.length; i++) {
        const sp = tier1[i]!;
        if (sp !== parent) this.avoidSpinesScratch.push(sp);
      }
      for (let i = 0; i < this._ghostSpines.length; i++) {
        const sp = this._ghostSpines[i]!;
        if (!sp.isSideSpur) this.avoidSpinesScratch.push(sp);
      }
    };

    const spawnTier2Fork = (
      parent: TrailSpine,
      side: 'left' | 'right',
      twin: TrailSpine | null,
      maxBranchYawRad: number,
      targetBranchYawRad: number,
      bisectorYawRad: number,
    ): TrailSpine | null => {
      if (parent.isGoalStage || !parent.fork.hasFork) return null;
      const existing = this.lookahead.getChild(parent.id, side);
      if (existing) {
        builtH2.push(existing);
        return existing;
      }
      populateTier2AvoidSpines(parent, twin);
      const child = this.spawnForkChildSpine(
        parent,
        side,
        this.avoidSpinesScratch,
        maxBranchYawRad,
        targetBranchYawRad,
        bisectorYawRad,
      );
      this.lookahead.setChild(parent.id, side, child);
      builtH2.push(child);
      return child;
    };

    const spawnTier2Straight = (
      parent: TrailSpine,
      slot: LookaheadSlot,
      maxBranchYawRad: number,
      targetBranchYawRad: number,
      bisectorYawRad: number,
    ): TrailSpine | null => {
      if (parent.isGoalStage || parent.fork.hasFork) return null;
      const existing = this.lookahead.getChild(parent.id, slot);
      if (existing) {
        builtH2.push(existing);
        return existing;
      }
      populateTier2AvoidSpines(parent, null);
      const child = this.spawnStraightContinuationSpine(
        parent,
        this.avoidSpinesScratch,
        maxBranchYawRad,
        targetBranchYawRad,
        bisectorYawRad,
      );
      this.lookahead.setChild(parent.id, slot, child);
      builtH2.push(child);
      return child;
    };

    let parentYawSum = 0;
    for (let i = 0; i < tier1.length; i++) {
      parentYawSum += tier1[i]!.getEndPose().yawRad;
    }
    const t2Shift =
      tier1.length > 0 ? clamp((parentYawSum / tier1.length) * 0.22, -degToRad(4), degToRad(4)) : 0;

    if (
      hRL === null &&
      hRR === null &&
      hLL &&
      hLR &&
      !hLL.isGoalStage &&
      !hLR.isGoalStage &&
      !hLL.fork.hasFork &&
      !hLR.fork.hasFork
    ) {
      // State 1 (2 straight continuations after an imminent fork): keep wide non-crossing continuation ribs
      spawnTier2Straight(
        hLL,
        'left',
        degToRad(46),
        clamp(t2Shift + degToRad(24), -degToRad(42), degToRad(42)),
        t2Shift,
      );
      spawnTier2Straight(
        hLR,
        'left',
        degToRad(46),
        clamp(t2Shift - degToRad(24), -degToRad(42), degToRad(42)),
        t2Shift,
      );
    } else if (
      hLR === null &&
      hRR === null &&
      hLL &&
      hRL &&
      !hLL.isGoalStage &&
      !hRL.isGoalStage &&
      hLL.fork.hasFork &&
      hRL.fork.hasFork
    ) {
      // State 2 (2 half-2 parents ready to fork): symmetric 4-rib center-outward umbrella fan
      const llrT = clamp(t2Shift + degToRad(16), -degToRad(22), degToRad(22));
      const rllT = clamp(t2Shift - degToRad(16), -degToRad(22), degToRad(22));
      const lllT = clamp(t2Shift + degToRad(40), -degToRad(46), degToRad(46));
      const rlrT = clamp(t2Shift - degToRad(40), -degToRad(46), degToRad(46));
      const h2LLR = spawnTier2Fork(hLL, 'right', null, degToRad(36), llrT, t2Shift + degToRad(28));
      const h2RLL = spawnTier2Fork(hRL, 'left', null, degToRad(36), rllT, t2Shift - degToRad(28));
      spawnTier2Fork(hLL, 'left', h2LLR, degToRad(50), lllT, t2Shift + degToRad(28));
      spawnTier2Fork(hRL, 'right', h2RLL, degToRad(50), rlrT, t2Shift - degToRad(28));
    } else {
      // 8-rib umbrella targets: strictly ordered left-to-right (+47 > +34 > +17 > +5 > -5 > -17 > -34 > -47 deg)
      // Wide 17 deg cousin gaps (LLR-LRL, RLR-RRL) + 10 deg center gap (LRR-RLL) + 12-13 deg twin splits.
      const lllT = clamp(t2Shift + degToRad(47), -degToRad(49), degToRad(49));
      const llrT = clamp(t2Shift + degToRad(34), -degToRad(38), degToRad(38));
      const lrlT = clamp(t2Shift + degToRad(17), -degToRad(22), degToRad(22));
      const lrrT = clamp(t2Shift + degToRad(5), -degToRad(16), degToRad(16));
      const rllT = clamp(t2Shift - degToRad(5), -degToRad(16), degToRad(16));
      const rlrT = clamp(t2Shift - degToRad(17), -degToRad(22), degToRad(22));
      const rrlT = clamp(t2Shift - degToRad(34), -degToRad(38), degToRad(38));
      const rrrT = clamp(t2Shift - degToRad(47), -degToRad(49), degToRad(49));

      // Strictly center-outward build order: LRR -> RLL -> LRL -> RLR -> LLR -> RRL -> LLL -> RRR.
      let h2LRR: TrailSpine | null = null;
      let h2RLL: TrailSpine | null = null;
      if (hLR && !hLR.isGoalStage && hLR.fork.hasFork) {
        h2LRR = spawnTier2Fork(hLR, 'right', null, degToRad(36), lrrT, 0.5 * (lrlT + lrrT));
      }
      if (hRL && !hRL.isGoalStage && hRL.fork.hasFork) {
        h2RLL = spawnTier2Fork(hRL, 'left', null, degToRad(36), rllT, 0.5 * (rllT + rlrT));
      }
      if (hLR && !hLR.isGoalStage) {
        if (hLR.fork.hasFork) {
          spawnTier2Fork(hLR, 'left', h2LRR, degToRad(42), lrlT, 0.5 * (lrlT + lrrT));
        } else {
          spawnTier2Straight(hLR, 'left', degToRad(42), lrlT, 0.5 * (lrlT + lrrT));
        }
      }
      if (hRL && !hRL.isGoalStage && hRL.fork.hasFork) {
        spawnTier2Fork(hRL, 'right', h2RLL, degToRad(42), rlrT, 0.5 * (rllT + rlrT));
      }
      let h2LLR: TrailSpine | null = null;
      if (hLL && !hLL.isGoalStage) {
        if (hLL.fork.hasFork) {
          h2LLR = spawnTier2Fork(hLL, 'right', null, degToRad(46), llrT, 0.5 * (lllT + llrT));
        } else {
          spawnTier2Straight(hLL, 'left', degToRad(50), 0.5 * (lllT + llrT), 0.5 * (lllT + llrT));
        }
      }
      let h2RRL: TrailSpine | null = null;
      if (hRR && !hRR.isGoalStage) {
        if (hRR.fork.hasFork) {
          h2RRL = spawnTier2Fork(hRR, 'left', null, degToRad(46), rrlT, 0.5 * (rrlT + rrrT));
        } else {
          spawnTier2Straight(hRR, 'right', degToRad(50), 0.5 * (rrlT + rrrT), 0.5 * (rrlT + rrrT));
        }
      }
      if (hLL && !hLL.isGoalStage && hLL.fork.hasFork) {
        spawnTier2Fork(hLL, 'left', h2LLR, degToRad(55), lllT, 0.5 * (lllT + llrT));
      }
      if (hRR && !hRR.isGoalStage && hRR.fork.hasFork) {
        spawnTier2Fork(hRR, 'right', h2RRL, degToRad(55), rrrT, 0.5 * (rrlT + rrrT));
      }

      if (hLL?.isGoalStage || hRL?.isGoalStage) {
        const nextCfg = this.buildGoalBranchConfigs(this.campaignTree?.levelNumber ?? 1).next;
        const nextStage = this.requireStage(nextCfg.startStageId);
        if (hLL?.isGoalStage && !this.lookahead.getChild(hLL.id, 'left')) {
          populateTier2AvoidSpines(hLL, null);
          const lGoalYaw = clamp(hLL.getEndPose().yawRad, -degToRad(44), degToRad(44));
          const apron = this.spawnGoalHorizon2Apron(
            hLL,
            nextStage,
            lGoalYaw,
            t2Shift,
            this.avoidSpinesScratch,
            nextCfg.campaignTree,
            nextCfg.progressiveDifficulty,
            nextCfg.startStageId,
          );
          builtH2.push(apron);
          this.lookahead.setChild(hLL.id, 'left', apron);
        }
        if (hRL?.isGoalStage && !this.lookahead.getChild(hRL.id, 'right')) {
          populateTier2AvoidSpines(hRL, null);
          const rGoalYaw = clamp(hRL.getEndPose().yawRad, -degToRad(44), degToRad(44));
          const apron = this.spawnGoalHorizon2Apron(
            hRL,
            nextStage,
            rGoalYaw,
            t2Shift,
            this.avoidSpinesScratch,
            nextCfg.campaignTree,
            nextCfg.progressiveDifficulty,
            nextCfg.startStageId,
          );
          builtH2.push(apron);
          this.lookahead.setChild(hRL.id, 'right', apron);
        }
      }
    }

    for (let i = 0; i < tier1.length; i++) {
      const parent = tier1[i]!;
      if (this.lookahead.hasChildren(parent.id)) {
        if (parent.macroNodes.useDownstreamExt && !this.justCreatedTier1IdsScratch.has(parent.id)) {
          this.recordDownstreamExtDirtyRect(parent);
        }
        parent.setHasDownstreamChildren(true);
      }
    }

    this.lookahead.rebuildTier2List();
    this.avoidSpinesScratch.length = 0;
    this.builtH2Scratch.length = 0;
  }

  private spawnGoalHorizon2Apron(
    parent: TrailSpine,
    stage: StageDef,
    targetYaw: number,
    bisectorYaw: number,
    avoidSpines: readonly TrailSpine[],
    branchTree: CampaignTreeConfig | null,
    branchProg: boolean,
    branchInitialStageId: string,
    forkSide: 'none' | 'left' | 'right' = 'none',
    startHalfWidthOverride?: number,
    offsetX = 0,
    offsetZ = 0,
    isForkChild = false,
  ): TrailSpine {
    const pEnd = parent.getEndPose();
    const sp = this.createHorizonSpine({
      stage,
      parentSeed: parent.seed,
      parentId: parent.id,
      startDistanceM: parent.startDistanceM + parent.length,
      startPosX: pEnd.posX + offsetX,
      startPosY: pEnd.posY,
      startPosZ: pEnd.posZ + offsetZ,
      startYawRad: pEnd.yawRad,
      startPitchRad: pEnd.pitchRad,
      startHalfWidth: startHalfWidthOverride ?? pEnd.halfWidth,
      hasFork: false,
      isForkChild,
      forkSide,
      seamWorldX: pEnd.posX,
      seamWorldY: pEnd.posY,
      seamWorldZ: pEnd.posZ,
      seamYawRad: pEnd.yawRad,
      hasUpstreamParent: true,
      maxBranchYawRad: degToRad(46),
      targetBranchYawRad: targetYaw,
      bisectorYawRad: bisectorYaw,
      avoidSpines,
      treeDepth: branchTree ? parent.treeDepth + 1 : 0,
      isGoalStage: false,
      isFinaleGoalStage: false,
      isLevelEntry: false,
      branchCampaignTree: branchTree,
      branchProgressiveDifficulty: branchProg,
      branchInitialStageId,
    });
    sp.setHasDownstreamChildren(false);
    this.recordSpineDirtyRect(sp);
    return sp;
  }

  private segmentConfigFromSpine(
    spine: TrailSpine,
    slot: TrailSlotRole,
    prevSegmentId: number | null,
    initialSafeX?: number,
  ): TrailSegmentConfig {
    spine.sampleSpineFrame(0, this.frameScratch);
    const endPose = spine.getEndPose();
    return {
      id: spine.id,
      slot,
      stage: spine.stage,
      seed: spine.seed,
      length: spine.length,
      startDistanceM: spine.startDistanceM,
      progressiveDifficulty: spine.progressiveDifficulty,
      startPosX: this.frameScratch.posX,
      startPosY: this.frameScratch.posY,
      startPosZ: this.frameScratch.posZ,
      startYawRad: this.frameScratch.yawRad,
      startPitchRad: this.frameScratch.pitchRad,
      startHalfWidth: this.frameScratch.halfWidth,
      endHalfWidth: endPose.halfWidth,
      prevSegmentId,
      hasFork: spine.fork.hasFork,
      leftStageId: spine.fork.leftStageId,
      rightStageId: spine.fork.rightStageId,
      leftContract: spine.fork.leftContract ?? null,
      rightContract: spine.fork.rightContract ?? null,
      leftDifficultyRole: spine.fork.leftDifficultyRole,
      rightDifficultyRole: spine.fork.rightDifficultyRole,
      forkContract: spine.forkContract,
      forkDifficultyRole: spine.forkDifficultyRole,
      chapterBeat: spine.chapterBeat,
      isForkChild: spine.fork.isForkChild,
      forkSide: spine.fork.forkSide,
      seamWorldX: spine.fork.seamWorldX,
      seamWorldY: spine.fork.seamWorldY,
      seamWorldZ: spine.fork.seamWorldZ,
      seamYawRad: spine.fork.seamYawRad,
      treeDepth: spine.treeDepth,
      isGoalStage: spine.isGoalStage,
      isFinaleGoalStage: spine.isFinaleGoalStage,
      isLevelEntry: spine.isLevelEntry,
      goalBranchChoice: spine.goalBranchChoice,
      branchCampaignTree: spine.branchCampaignTree,
      branchProgressiveDifficulty: spine.branchProgressiveDifficulty,
      difficultyOverrides: spine.difficultyOverrides,
      initialSafeX,
      existingSpine: spine,
    };
  }

  private shouldSegmentFork(
    treeDepth: number,
    isGoalStage: boolean,
    branchCampaignTree: CampaignTreeConfig | null | undefined = undefined,
    branchProgressive: boolean | undefined = undefined,
  ): boolean {
    if (isGoalStage) return false;
    const tree = branchCampaignTree !== undefined ? branchCampaignTree : this.campaignTree;
    if (tree !== null) {
      return treeDepth < tree.treeDepth;
    }
    if (this.pacingFlags.forks) {
      return true;
    }
    const prog = branchProgressive !== undefined ? branchProgressive : this.progressiveDifficulty;
    return !prog;
  }

  private resolveBeatPreferredStage(
    tree: CampaignTreeConfig | null | undefined,
    depth: number,
  ): StageDef | undefined {
    const beat = resolveChapterBeatForDepth(tree?.beats, depth, tree?.treeDepth);
    if (!beat?.preferredStageId) return undefined;
    if (tree && !tree.allowedStageIds.includes(beat.preferredStageId)) return undefined;
    return this.lookupStage(beat.preferredStageId);
  }

  private isNextChildGoalStage(
    parentDepth: number,
    parentIsGoal: boolean,
    branchCampaignTree: CampaignTreeConfig | null | undefined = undefined,
  ): boolean {
    const tree = branchCampaignTree !== undefined ? branchCampaignTree : this.campaignTree;
    return tree !== null && !parentIsGoal && parentDepth >= tree.treeDepth;
  }

  private buildSpineConfig(params: {
    stage: StageDef;
    parentSeed: number | null;
    parentId?: number | null;
    startDistanceM?: number;
    startPosX: number;
    startPosY: number;
    startPosZ: number;
    startYawRad: number;
    startPitchRad: number;
    startHalfWidth: number;
    hasFork: boolean;
    isForkChild: boolean;
    forkSide: 'none' | 'left' | 'center' | 'right';
    seamWorldX: number;
    seamWorldY: number;
    seamWorldZ: number;
    seamYawRad: number;
    allowIslandDivider?: boolean;
    hasUpstreamParent?: boolean;
    maxBranchYawRad?: number;
    targetBranchYawRad?: number;
    bisectorYawRad?: number;
    avoidSpines?: readonly TrailSpine[];
    treeDepth?: number;
    isGoalStage?: boolean;
    isFinaleGoalStage?: boolean;
    isLevelEntry?: boolean;
    goalBranchChoice?: GoalGateChoice | null;
    branchCampaignTree?: CampaignTreeConfig | null;
    branchProgressiveDifficulty?: boolean;
    branchInitialStageId?: string;
    forkContract?: ForkContractInfo | null;
    forkDifficultyRole?: ForkDifficultyRole;
    parentTier1History?: readonly MacroFeatureKind[];
  }): TrailSpineConfig & { readonly endHalfWidth: number } {
    const id = this.nextSegmentId++;
    const branchTree =
      params.branchCampaignTree !== undefined ? params.branchCampaignTree : this.campaignTree;
    const branchProg =
      params.branchProgressiveDifficulty !== undefined
        ? params.branchProgressiveDifficulty
        : this.progressiveDifficulty;
    const branchInitStage = params.branchInitialStageId ?? params.stage.id;

    let segRng: SeededRng;
    if (params.isLevelEntry && params.goalBranchChoice && params.parentSeed !== null) {
      const choiceSalt =
        params.goalBranchChoice === 'replay'
          ? 'goal_replay'
          : params.goalBranchChoice === 'next'
            ? 'goal_next'
            : 'goal_restart';
      segRng = new SeededRng(params.parentSeed).fork(choiceSalt).fork(id);
    } else if (params.parentSeed !== null) {
      const salt =
        params.forkSide === 'left'
          ? 'fork_left'
          : params.forkSide === 'right'
            ? 'fork_right'
            : params.forkSide === 'center'
              ? 'fork_center'
              : 'fork_next';
      segRng = new SeededRng(params.parentSeed).fork(salt);
    } else {
      segRng = this.rng.fork(id);
    }

    const startDistanceM = Math.max(0, params.startDistanceM ?? 0);
    const isGoalStage = params.isGoalStage ?? false;
    const isFinaleGoalStage = params.isFinaleGoalStage ?? false;
    const isLevelEntry = params.isLevelEntry ?? false;
    const goalBranchChoice = params.goalBranchChoice ?? null;
    const treeDepth = params.treeDepth ?? 0;

    let length: number;
    let leftStageId: string | null = null;
    let rightStageId: string | null = null;
    let leftContract: ForkContractInfo | null = null;
    let rightContract: ForkContractInfo | null = null;
    let leftDifficultyRole: ForkDifficultyRole | undefined;
    let rightDifficultyRole: ForkDifficultyRole | undefined;
    let endHalfWidth: number;
    const chapterBeat =
      this.pacingFlags.chapterArc && !isGoalStage && !isLevelEntry && branchTree?.beats
        ? resolveChapterBeatForDepth(branchTree.beats, treeDepth, branchTree.treeDepth)
        : null;

    if (isGoalStage) {
      length = GOAL_STAGE_LENGTH_M;
      endHalfWidth = GOAL_STAGE_HALF_WIDTH_M;
    } else if (isLevelEntry) {
      length = LEVEL_ENTRY_LENGTH_M;
      const nextDistM = startDistanceM + length;
      const nextExtraHw = this.computeExtraHalfWidth(nextDistM, branchTree, branchProg);
      endHalfWidth =
        0.5 * (params.stage.terrain.halfWidth[0] + params.stage.terrain.halfWidth[1]) +
        nextExtraHw;
    } else {
      // Each trail segment spans 500-620m (or campaign override range)
      const range = branchTree?.segmentLengthRangeM;
      const minLen = range ? range[0] : Math.max(500, params.stage.layout.forkIntervalM[0]);
      const maxLen = range ? range[1] : Math.min(620, params.stage.layout.forkIntervalM[1]);
      length = Math.round(segRng.nextRange(minLen, Math.max(minLen + 10, maxLen)));
      const nextDistM = startDistanceM + length;
      const nextExtraHw = this.computeExtraHalfWidth(nextDistM, branchTree, branchProg);

      endHalfWidth =
        0.5 * (params.stage.terrain.halfWidth[0] + params.stage.terrain.halfWidth[1]) +
        nextExtraHw;

      if (params.hasFork) {
        this.pickForkTargets(
          params.stage,
          segRng,
          this.forkPairScratch,
          nextDistM,
          branchTree,
          branchProg,
          branchInitStage,
          treeDepth,
        );
        leftStageId = this.forkPairScratch.left;
        rightStageId = this.forkPairScratch.right;
        const leftStage = this.requireStage(leftStageId);
        const rightStage = this.requireStage(rightStageId);
        const wL = 0.5 * (leftStage.terrain.halfWidth[0] + leftStage.terrain.halfWidth[1]) + nextExtraHw;
        const wR = 0.5 * (rightStage.terrain.halfWidth[0] + rightStage.terrain.halfWidth[1]) + nextExtraHw;
        endHalfWidth = wL + wR;
        const pairDiff = classifyForkPair(leftStage, rightStage);
        leftDifficultyRole = pairDiff.left;
        rightDifficultyRole = pairDiff.right;
        if (this.pacingFlags.forks) {
          const contracts = assignForkContracts(
            leftStage,
            rightStage,
            segRng.fork('fork_contract'),
          );
          leftContract = contracts.left;
          rightContract = contracts.right;
        }
      }
    }

    const segSeed = segRng.getState();
    const resolvedHasFork = isGoalStage || isLevelEntry ? false : params.hasFork;
    const resolvedAllowDivider = isLevelEntry ? false : (params.allowIslandDivider ?? true);
    const parentHistory = this.pacingFlags.bag2zone
      ? (params.parentTier1History ?? [])
      : undefined;
    const effectivePitchScale =
      !isGoalStage && branchTree
        ? branchTree.modifiers.pitchScale
        : computeProgressivePitchScale(startDistanceM, branchProg, this.difficultyTuning);
    const stageTerrainFeature = this.rollStageTerrainFeature(
      params.stage,
      segSeed,
      length,
      isGoalStage,
      isLevelEntry,
      params.isForkChild,
      params.forkSide,
      resolvedHasFork,
      resolvedAllowDivider,
      false,
      parentHistory,
      chapterBeat,
      effectivePitchScale,
      branchTree?.recommendedSkierId,
    );

    return {
      id,
      stage: params.stage,
      seed: segSeed,
      length,
      startDistanceM,
      progressiveDifficulty: branchProg,
      difficultyTuning: this.difficultyTuning,
      startPosX: params.startPosX,
      startPosY: params.startPosY,
      startPosZ: params.startPosZ,
      startYawRad: params.startYawRad,
      startPitchRad: params.startPitchRad,
      startHalfWidth: params.startHalfWidth,
      endHalfWidth,
      hasFork: isGoalStage || isLevelEntry ? false : params.hasFork,
      leftStageId,
      rightStageId,
      ...(leftContract ? { leftContract } : {}),
      ...(rightContract ? { rightContract } : {}),
      ...(leftDifficultyRole !== undefined ? { leftDifficultyRole } : {}),
      ...(rightDifficultyRole !== undefined ? { rightDifficultyRole } : {}),
      ...(params.forkContract ? { forkContract: params.forkContract } : {}),
      ...(params.forkDifficultyRole !== undefined
        ? { forkDifficultyRole: params.forkDifficultyRole }
        : {}),
      ...(chapterBeat ? { chapterBeat } : {}),
      ...(parentHistory !== undefined ? { parentTier1History: parentHistory } : {}),
      isForkChild: params.isForkChild,
      forkSide: params.forkSide,
      seamWorldX: params.seamWorldX,
      seamWorldY: params.seamWorldY,
      seamWorldZ: params.seamWorldZ,
      seamYawRad: params.seamYawRad,
      allowIslandDivider: isLevelEntry ? false : params.allowIslandDivider,
      hasUpstreamParent: params.hasUpstreamParent,
      parentId: params.parentId ?? null,
      maxBranchYawRad: params.maxBranchYawRad,
      targetBranchYawRad: params.targetBranchYawRad,
      bisectorYawRad: params.bisectorYawRad,
      avoidSpines: params.avoidSpines,
      treeDepth,
      isGoalStage,
      isFinaleGoalStage,
      isLevelEntry,
      goalBranchChoice,
      branchCampaignTree: branchTree,
      branchProgressiveDifficulty: branchProg,
      difficultyOverrides: !isGoalStage && branchTree ? branchTree.modifiers : null,
      terrainExperiment: this.terrainExperiment,
      stageTerrainFeature,
    };
  }

  private rollStageTerrainFeature(
    stage: StageDef,
    seed: number,
    length: number,
    isGoalStage: boolean,
    isLevelEntry: boolean,
    isForkChild: boolean,
    forkSide: 'none' | 'left' | 'center' | 'right',
    hasFork: boolean,
    allowIslandDivider: boolean,
    excludeSideSpur = false,
    parentTier1History?: readonly MacroFeatureKind[],
    chapterBeat?: ChapterBeatSpec | null,
    effectivePitchScale = 1.0,
    recommendedSkierId?: string | null,
  ): StageRolledTerrainFeature | null {
    if (this.terrainExperiment !== null || isGoalStage || isLevelEntry) {
      return null;
    }
    const spec = stage.terrainFeatures;
    if (!spec) {
      return null;
    }
    // Bridge crevasses whenever the chapter band's minimum courier (or Badger in Endless)
    // cannot clear a 28 m fissure at the segment's effective average slope pitch.
    const effectiveAvgPitchDeg =
      0.5 * (stage.terrain.pitchDeg[0] + stage.terrain.pitchDeg[1]) * effectivePitchScale;
    const targetMinSkier = resolveBandCourierEnvelope(recommendedSkierId).minSkier;
    const allowCrevasseJump = canSkierClearCrevassePitch(effectiveAvgPitchDeg, targetMinSkier);

    // Tier 3 (additive, orthogonal): banked outer-edge curve berms on isolated sub-RNG
    const bermChance = sanitizeUnitProbability(spec.bankedBermChance);
    let bankedBerm =
      bermChance > 0 && length >= 200
        ? new SeededRng(seed).fork('banked_berm').nextBool(bermChance)
        : false;
    if (this.pacingFlags.chapterArc && chapterBeat?.forceBankedBerm && length >= 200) {
      bankedBerm = true;
    }

    // Tier 1 (mutually exclusive): pre-filter geometrically ineligible candidates BEFORE normalizing
    const mw = spec.macroFeatureWeights;
    let wNone = sanitizeNonNegativeWeight(mw?.none);
    let wDivider =
      allowIslandDivider && length >= 220 ? sanitizeNonNegativeWeight(mw?.islandDivider) : 0;
    let wCrevasse = length >= 220 ? sanitizeNonNegativeWeight(mw?.crevasse) : 0;
    let wHalfpipe = length >= 220 ? sanitizeNonNegativeWeight(mw?.halfpipe) : 0;
    const leftNonChasm = stage.landscape.left.archetype !== 'chasm';
    const rightNonChasm = stage.landscape.right.archetype !== 'chasm';
    const allowLeft = leftNonChasm && (!isForkChild || forkSide === 'left');
    const allowRight = rightNonChasm && (!isForkChild || forkSide === 'right');
    const maxSpurEndS = hasFork ? length - 54 : length - 40;
    const sideSpurEligible =
      !excludeSideSpur &&
      length >= 200 &&
      (allowLeft || allowRight) &&
      maxSpurEndS - 35 >= SIDE_SPUR_MIN_SPAN_M;
    let wSideSpur = sideSpurEligible ? sanitizeNonNegativeWeight(mw?.sideSpur) : 0;
    const eligibleMacroCount =
      (wNone > 0 ? 1 : 0) +
      (wDivider > 0 ? 1 : 0) +
      (wCrevasse > 0 ? 1 : 0) +
      (wHalfpipe > 0 ? 1 : 0) +
      (wSideSpur > 0 ? 1 : 0);

    // B5 Chapter-Arc beat override (honoring stage weights, geometric eligibility, B1 cooldown when
    // > 1 feature is eligible, & sideSpur fallback)
    if (
      this.pacingFlags.chapterArc &&
      chapterBeat?.preferredMacroFeature !== undefined &&
      !(excludeSideSpur && chapterBeat.preferredMacroFeature === 'sideSpur') &&
      !(
        this.pacingFlags.bag2zone &&
        eligibleMacroCount > 1 &&
        parentTier1History !== undefined &&
        parentTier1History.includes(chapterBeat.preferredMacroFeature)
      )
    ) {
      const pref = chapterBeat.preferredMacroFeature;
      const featureRng = new SeededRng(seed).fork('terrain_feature');
      if (pref === 'none' && wNone > 0) {
        return { macro: { kind: 'none' }, bankedBerm };
      }
      if (pref === 'islandDivider' && wDivider > 0) {
        return { macro: { kind: 'islandDivider' }, bankedBerm };
      }
      if (pref === 'crevasse' && wCrevasse > 0) {
        const minStart = isForkChild ? 116 : 96;
        const maxStart = Math.max(minStart, Math.min(165, length - 108));
        const startS = Math.round(featureRng.nextRange(minStart, maxStart));
        const endS = startS + 28;
        const rolledCrossing: CrevasseCrossingKind =
          chapterBeat.preferredCrevasseCrossing ?? (featureRng.nextBool(0.5) ? 'bridge' : 'jump');
        const crossing: CrevasseCrossingKind = allowCrevasseJump ? rolledCrossing : 'bridge';
        const rolledBridgeStyle: CrevasseBridgeStyle = featureRng.nextBool(0.5)
          ? 'suspension'
          : 'arch';
        const bridgeStyle: CrevasseBridgeStyle = allowCrevasseJump ? rolledBridgeStyle : 'arch';
        const offsetFrac =
          stage.landscape.left.archetype === 'chasm'
            ? featureRng.nextRange(0.15, 0.85)
            : stage.landscape.right.archetype === 'chasm'
              ? featureRng.nextRange(-0.85, -0.15)
              : featureRng.nextRange(-0.85, 0.85);
        return {
          macro: { kind: 'crevasse', crossing, bridgeStyle, startS, endS, offsetFrac },
          bankedBerm,
        };
      }
      if (pref === 'sideSpur' && wSideSpur > 0) {
        const spurTheme: SideSpurTheme =
          chapterBeat.preferredSpurTheme ??
          SIDE_SPUR_THEMES[featureRng.nextInt(0, SIDE_SPUR_THEMES.length)]!;
        return { macro: { kind: 'sideSpur', spurTheme }, bankedBerm };
      }
    }

    // B1 Shuffle-bag cooldown filter (length-2 ring with step-down fallback)
    if (this.pacingFlags.bag2zone && parentTier1History && parentTier1History.length > 0) {
      const filtered = applyTier1CooldownWeights(
        {
          none: wNone,
          islandDivider: wDivider,
          crevasse: wCrevasse,
          halfpipe: wHalfpipe,
          sideSpur: wSideSpur,
        },
        parentTier1History,
      );
      wNone = filtered.none;
      wDivider = filtered.islandDivider;
      wCrevasse = filtered.crevasse;
      wHalfpipe = filtered.halfpipe;
      wSideSpur = filtered.sideSpur;
    }

    const totalMacro = wNone + wDivider + wCrevasse + wHalfpipe + wSideSpur;

    let macro: StageRolledTerrainFeature['macro'] = { kind: 'none' };
    if (totalMacro > 0) {
      const featureRng = new SeededRng(seed).fork('terrain_feature');
      // On sideSpur fallback re-roll, advance past the initial correlated draw (which selected
      // sideSpur) so the fallback pick over remaining eligible Tier-1 features is unbiased.
      if (excludeSideSpur) {
        featureRng.next();
      }
      let pick = featureRng.next() * totalMacro;
      if (pick < wNone) {
        macro = { kind: 'none' };
      } else if ((pick -= wNone) < wDivider) {
        macro = { kind: 'islandDivider' };
      } else if ((pick -= wDivider) < wHalfpipe) {
        macro = { kind: 'halfpipe' };
      } else if ((pick -= wHalfpipe) < wCrevasse) {
        const minStart = isForkChild ? 116 : 92;
        const maxStart = this.pacingFlags.bag2zone
          ? Math.max(minStart, Math.min(165, length - 108))
          : Math.max(minStart, Math.min(Math.round(length * 0.52), length - 108));
        const startS = Math.round(featureRng.nextRange(minStart, maxStart));
        const endS = startS + 28;
        const rolledCrossing: CrevasseCrossingKind = featureRng.nextBool(0.5) ? 'bridge' : 'jump';
        const crossing: CrevasseCrossingKind = allowCrevasseJump ? rolledCrossing : 'bridge';
        const rolledBridgeStyle: CrevasseBridgeStyle = featureRng.nextBool(0.5)
          ? 'suspension'
          : 'arch';
        const bridgeStyle: CrevasseBridgeStyle = allowCrevasseJump ? rolledBridgeStyle : 'arch';
        const offsetFrac =
          stage.landscape.left.archetype === 'chasm'
            ? featureRng.nextRange(0.15, 0.95)
            : stage.landscape.right.archetype === 'chasm'
              ? featureRng.nextRange(-0.95, -0.15)
              : featureRng.nextRange(-0.95, 0.95);
        macro = { kind: 'crevasse', crossing, bridgeStyle, startS, endS, offsetFrac };
      } else {
        const tw = spec.sideSpurThemeWeights;
        const wPipe = sanitizeNonNegativeWeight(tw?.treeHalfpipe);
        const wGully = sanitizeNonNegativeWeight(tw?.powderGully);
        const totalTheme = wPipe + wGully;
        const spurTheme: SideSpurTheme =
          totalTheme > 0
            ? featureRng.next() * totalTheme < wPipe
              ? 'treeHalfpipe'
              : 'powderGully'
            : SIDE_SPUR_THEMES[featureRng.nextInt(0, SIDE_SPUR_THEMES.length)]!;
        macro = { kind: 'sideSpur', spurTheme };
      }
    }

    return { macro, bankedBerm };
  }

  private resolveSpineWithSideSpurFallback(
    cfg: TrailSpineConfig,
    prebuildSpur: boolean,
  ): TrailSpine {
    const spine = new TrailSpine(cfg);
    if (
      !prebuildSpur ||
      this.terrainExperiment !== null ||
      cfg.stageTerrainFeature?.macro.kind !== 'sideSpur' ||
      spine.rolledSideSpurTheme === null
    ) {
      return spine;
    }

    const spurSpine = this.createSideSpurSpine(spine, {
      spurTheme: spine.rolledSideSpurTheme,
    });
    if (spurSpine !== null) {
      this.prebuiltSideSpurs.set(spine.id, spurSpine);
      return spine;
    }

    const fallbackPitchScale =
      !(cfg.isGoalStage ?? false) && cfg.branchCampaignTree
        ? cfg.branchCampaignTree.modifiers.pitchScale
        : computeProgressivePitchScale(
            cfg.startDistanceM ?? 0,
            cfg.branchProgressiveDifficulty ?? cfg.progressiveDifficulty ?? false,
            this.difficultyTuning,
          );
    const fallbackFeature = this.rollStageTerrainFeature(
      cfg.stage,
      cfg.seed,
      cfg.length,
      cfg.isGoalStage ?? false,
      cfg.isLevelEntry ?? false,
      cfg.isForkChild,
      cfg.forkSide,
      cfg.hasFork,
      cfg.allowIslandDivider ?? true,
      true,
      cfg.parentTier1History,
      cfg.chapterBeat,
      fallbackPitchScale,
      cfg.branchCampaignTree?.recommendedSkierId,
    );
    return new TrailSpine({
      ...cfg,
      stageTerrainFeature: fallbackFeature,
    });
  }

  private resolveStageSideSpurOptions(
    parent: TrailSpine,
    isRootSegment: boolean,
  ): SideSpurAttachOptions | null {
    if (this.terrainExperiment !== null) {
      if (this.terrainExperiment.kind === 'sideSpur') {
        return {
          spurTheme: this.terrainExperiment.spurTheme,
          sideSign: this.terrainExperiment.sideSign,
          startInsideSpur: isRootSegment ? this.terrainExperiment.startInsideSpur : undefined,
        };
      }
      return null;
    }

    if (
      parent.isGoalStage ||
      parent.isLevelEntry ||
      parent.isSideSpur ||
      parent.rolledSideSpurTheme === null
    ) {
      return null;
    }

    return { spurTheme: parent.rolledSideSpurTheme };
  }

  private attachTier1LookaheadSideSpur(parent: TrailSpine): void {
    const prebuilt = this.prebuiltSideSpurs.get(parent.id);
    if (prebuilt !== undefined) {
      this.prebuiltSideSpurs.delete(parent.id);
      this.lookahead.setSideSpur(parent.id, prebuilt);
      this.recordSpineDirtyRect(prebuilt);
      return;
    }
    const opts = this.resolveStageSideSpurOptions(parent, false);
    if (opts === null) return;
    const spurSpine = this.createSideSpurSpine(parent, opts);
    if (spurSpine !== null) {
      this.lookahead.setSideSpur(parent.id, spurSpine);
      this.recordSpineDirtyRect(spurSpine);
    }
  }

  private maybeAttachSideSpur(parent: TrailSegment, isRootSegment: boolean): void {
    const prebuilt = this.prebuiltSideSpurs.get(parent.id);
    if (prebuilt !== undefined) {
      this.prebuiltSideSpurs.delete(parent.id);
      this.wrapPromotedSideSpur(parent, prebuilt);
      this.recordSpineDirtyRect(prebuilt);
      return;
    }
    const opts = this.resolveStageSideSpurOptions(parent.spine, isRootSegment);
    if (opts === null) return;
    this.tryCreateAndPushSideSpur(parent, opts);
  }

  private wrapPromotedSideSpur(parent: TrailSegment, spurSpine: TrailSpine): TrailSegment {
    const cfg = this.segmentConfigFromSpine(spurSpine, parent.slot, parent.id);
    const spur = new TrailSegment({
      ...cfg,
      parentId: parent.id,
      parentSegmentId: parent.id,
      isSideSpur: true,
      sideSpurSideSign: spurSpine.sideSpurSideSign === -1 ? -1 : 1,
      spurTheme: spurSpine.spurTheme,
      parentStartS: spurSpine.parentStartS,
      parentEndS: spurSpine.parentEndS,
      featureStartInsideSpur: spurSpine.featureStartInsideSpur,
    });
    parent.sideSpurs.push(spur);
    return spur;
  }

  private createHorizonSpine(params: {
    stage: StageDef;
    parentSeed: number;
    parentId?: number | null;
    startDistanceM?: number;
    startPosX: number;
    startPosY: number;
    startPosZ: number;
    startYawRad: number;
    startPitchRad: number;
    startHalfWidth: number;
    hasFork: boolean;
    isForkChild: boolean;
    forkSide: 'none' | 'left' | 'center' | 'right';
    seamWorldX: number;
    seamWorldY: number;
    seamWorldZ: number;
    seamYawRad: number;
    allowIslandDivider?: boolean;
    hasUpstreamParent?: boolean;
    maxBranchYawRad?: number;
    targetBranchYawRad?: number;
    bisectorYawRad?: number;
    avoidSpines?: readonly TrailSpine[];
    treeDepth?: number;
    isGoalStage?: boolean;
    isFinaleGoalStage?: boolean;
    isLevelEntry?: boolean;
    goalBranchChoice?: GoalGateChoice | null;
    branchCampaignTree?: CampaignTreeConfig | null;
    branchProgressiveDifficulty?: boolean;
    branchInitialStageId?: string;
    forkContract?: ForkContractInfo | null;
    forkDifficultyRole?: ForkDifficultyRole;
    parentTier1History?: readonly MacroFeatureKind[];
  }, prebuildSpur = false): TrailSpine {
    const cfg = this.buildSpineConfig(params);
    return this.resolveSpineWithSideSpurFallback(cfg, prebuildSpur);
  }

  private createSegment(params: {
    slot: TrailSlotRole;
    stage: StageDef;
    parentSeed: number | null;
    startDistanceM?: number;
    startPosX: number;
    startPosY: number;
    startPosZ: number;
    startYawRad: number;
    startPitchRad: number;
    startHalfWidth: number;
    prevSegmentId: number | null;
    hasFork: boolean;
    isForkChild: boolean;
    forkSide: 'none' | 'left' | 'center' | 'right';
    seamWorldX: number;
    seamWorldY: number;
    seamWorldZ: number;
    seamYawRad: number;
    initialSafeX?: number;
    allowIslandDivider?: boolean;
    hasUpstreamParent?: boolean;
    targetBranchYawRad?: number;
    bisectorYawRad?: number;
    avoidSpines?: readonly TrailSpine[];
    treeDepth?: number;
    isGoalStage?: boolean;
    isFinaleGoalStage?: boolean;
    isLevelEntry?: boolean;
    goalBranchChoice?: GoalGateChoice | null;
    branchCampaignTree?: CampaignTreeConfig | null;
    branchProgressiveDifficulty?: boolean;
    branchInitialStageId?: string;
    forkContract?: ForkContractInfo | null;
    forkDifficultyRole?: ForkDifficultyRole;
    parentTier1History?: readonly MacroFeatureKind[];
  }): TrailSegment {
    const cfg = this.buildSpineConfig({ ...params, parentId: params.prevSegmentId });
    const spine = this.resolveSpineWithSideSpurFallback(cfg, true);
    const segConfig: TrailSegmentConfig = {
      ...cfg,
      existingSpine: spine,
      slot: params.slot,
      prevSegmentId: params.prevSegmentId,
      initialSafeX: params.initialSafeX,
    };
    return new TrailSegment(segConfig);
  }

  private computeExtraHalfWidth(
    distanceM: number,
    branchCampaignTree: CampaignTreeConfig | null | undefined = undefined,
    branchProgressive: boolean | undefined = undefined,
  ): number {
    const tree = branchCampaignTree !== undefined ? branchCampaignTree : this.campaignTree;
    if (tree !== null) {
      return tree.modifiers.extraHalfWidthM;
    }
    const prog = branchProgressive !== undefined ? branchProgressive : this.progressiveDifficulty;
    return computeProgressiveExtraHalfWidthM(
      distanceM,
      prog,
      this.difficultyTuning,
    );
  }

  private getStageUnlockDistanceM(stageId: string): number {
    return getProgressiveStageUnlockDistanceM(stageId, this.difficultyTuning);
  }

  private pickForkTargets(
    stage: StageDef,
    rng: SeededRng,
    out: { left: string; right: string },
    nextDistanceM = 0,
    branchCampaignTree: CampaignTreeConfig | null | undefined = undefined,
    branchProgressive: boolean | undefined = undefined,
    branchInitialStageId?: string,
    parentTreeDepth = 0,
  ): void {
    if (this.forkMode === 'lock') {
      out.left = stage.id;
      out.right = stage.id;
      return;
    }

    const valid = this.validForkTargetsScratch;
    valid.length = 0;

    if (this.forkMode === 'tour') {
      const allStages = getAllStages();
      for (let i = 0; i < allStages.length; i++) {
        const id = allStages[i]!.id;
        if (this.lookupStage(id) !== undefined) {
          valid.push(id);
        }
      }
      const idx = valid.indexOf(stage.id);
      const nextId =
        valid.length > 0 ? valid[(idx >= 0 ? idx + 1 : 0) % valid.length]! : stage.id;
      out.left = nextId;
      out.right = nextId;
      return;
    }

    const activeTree =
      branchCampaignTree !== undefined ? branchCampaignTree : this.campaignTree;
    const activeProg =
      branchProgressive !== undefined ? branchProgressive : this.progressiveDifficulty;
    const activeInitStageId = branchInitialStageId ?? this.initialStageId;

    if (activeTree !== null) {
      const allowed = activeTree.allowedStageIds;
      for (let i = 0; i < stage.forkTargets.length; i++) {
        const targetId = stage.forkTargets[i]!;
        if (!allowed.includes(targetId)) continue;
        if (this.lookupStage(targetId) === undefined) continue;
        if (!valid.includes(targetId)) {
          valid.push(targetId);
        }
      }
      if (valid.length < 2) {
        for (let i = 0; i < allowed.length && valid.length < 2; i++) {
          const aid = allowed[i]!;
          if (aid === stage.id) continue;
          if (this.lookupStage(aid) === undefined) continue;
          if (!valid.includes(aid)) {
            valid.push(aid);
          }
        }
        for (let i = 0; i < allowed.length && valid.length < 2; i++) {
          const aid = allowed[i]!;
          if (this.lookupStage(aid) === undefined) continue;
          if (!valid.includes(aid)) {
            valid.push(aid);
          }
        }
      }
    } else {
      const effectiveDistM = activeProg
        ? Math.max(nextDistanceM, this.getStageUnlockDistanceM(activeInitStageId))
        : Infinity;

      for (let i = 0; i < stage.forkTargets.length; i++) {
        const targetId = stage.forkTargets[i]!;
        if (this.lookupStage(targetId) === undefined) continue;
        if (activeProg && this.getStageUnlockDistanceM(targetId) > effectiveDistM) {
          continue;
        }
        let duplicate = false;
        for (let j = 0; j < valid.length; j++) {
          if (valid[j] === targetId) {
            duplicate = true;
            break;
          }
        }
        if (!duplicate) {
          valid.push(targetId);
        }
      }

      if (activeProg && valid.length < 2) {
        for (let i = 0; i < STAGE_ORDER.length && valid.length < 2; i++) {
          const fid = STAGE_ORDER[i]!;
          if (this.lookupStage(fid) === undefined) continue;
          if (this.getStageUnlockDistanceM(fid) > effectiveDistM) continue;
          if (!valid.includes(fid)) {
            valid.push(fid);
          }
        }
      }
    }

    if (valid.length >= 2) {
      if (this.pacingFlags.chapterArc && activeTree?.beats) {
        const nextBeat = resolveChapterBeatForDepth(
          activeTree.beats,
          parentTreeDepth + 1,
          activeTree.treeDepth,
        );
        const prefId = nextBeat?.preferredStageId;
        if (prefId && valid.includes(prefId)) {
          let altId = valid.find(
            (id) =>
              id !== prefId &&
              this.lookupStage(id)?.pacingRole !== this.lookupStage(prefId)?.pacingRole,
          );
          if (!altId) {
            altId = valid.find((id) => id !== prefId) ?? prefId;
          }
          const swapSides = rng.nextBool(0.5);
          out.left = swapSides ? altId : prefId;
          out.right = swapSides ? prefId : altId;
          return;
        }
      }
      if (valid.length === 2) {
        const swapSides = rng.nextBool(0.5);
        out.left = swapSides ? valid[1]! : valid[0]!;
        out.right = swapSides ? valid[0]! : valid[1]!;
      } else {
        const breathers = this.breatherTargetsScratch;
        const intense = this.intenseTargetsScratch;
        breathers.length = 0;
        intense.length = 0;
        for (let i = 0; i < valid.length; i++) {
          const id = valid[i]!;
          const role = this.lookupStage(id)?.pacingRole;
          if (role === 'breather') breathers.push(id);
          else if (role === 'intense') intense.push(id);
        }

        if (breathers.length > 0 && intense.length > 0) {
          const targetA = breathers[rng.nextInt(0, breathers.length)]!;
          const targetB = intense[rng.nextInt(0, intense.length)]!;
          const swapSides = rng.nextBool(0.5);
          out.left = swapSides ? targetB : targetA;
          out.right = swapSides ? targetA : targetB;
        } else {
          const idxA = rng.nextInt(0, valid.length);
          const offset = rng.nextInt(1, valid.length);
          const idxB = (idxA + offset) % valid.length;
          const swapSides = rng.nextBool(0.5);
          out.left = swapSides ? valid[idxB]! : valid[idxA]!;
          out.right = swapSides ? valid[idxA]! : valid[idxB]!;
        }
      }
      return;
    }

    if (valid.length === 1) {
      out.left = valid[0]!;
      out.right = valid[0]!;
      return;
    }

    out.left = stage.id;
    out.right = stage.id;
  }

  private pruneGhostSpines(skierX: number, skierZ: number): void {
    const maxDistSq = GHOST_SPINE_PRUNE_DISTANCE_M * GHOST_SPINE_PRUNE_DISTANCE_M;
    const goalExitMaxDistSq =
      GOAL_EXIT_GHOST_PRUNE_DISTANCE_M * GOAL_EXIT_GHOST_PRUNE_DISTANCE_M;
    this.prunedParentIdsScratch.clear();
    let writeIdx = 0;
    for (let i = 0; i < this._ghostSpines.length; i++) {
      const sp = this._ghostSpines[i]!;
      const limitSq = this.goalExitGhostIds.has(sp.id) ? goalExitMaxDistSq : maxDistSq;
      if (this.computeAabbDistSq(sp, skierX, skierZ) <= limitSq) {
        this._ghostSpines[writeIdx++] = sp;
      } else {
        this.recordSpineDirtyRect(sp);
        this.goalExitGhostIds.delete(sp.id);
        if (sp.parentId !== null && !sp.isSideSpur) this.prunedParentIdsScratch.add(sp.parentId);
      }
    }
    this._ghostSpines.length = writeIdx;

    while (this._ghostSpines.length > MAX_GHOST_SPINES) {
      let maxIdx = 0;
      let maxVal = -1;
      for (let i = 0; i < this._ghostSpines.length; i++) {
        const dSq = this.computeAabbDistSq(this._ghostSpines[i]!, skierX, skierZ);
        if (dSq > maxVal) {
          maxVal = dSq;
          maxIdx = i;
        }
      }
      const removed = this._ghostSpines[maxIdx]!;
      this.recordSpineDirtyRect(removed);
      this.goalExitGhostIds.delete(removed.id);
      if (removed.parentId !== null && !removed.isSideSpur) {
        this.prunedParentIdsScratch.add(removed.parentId);
      }
      const last = this._ghostSpines.pop()!;
      if (maxIdx < this._ghostSpines.length) {
        this._ghostSpines[maxIdx] = last;
      }
    }

    // If any surviving ghost lost all downstream children via pruning, restore its open-leaf extension
    // so no ghost spine ever remains a truncated uphill macro stub.
    if (this.prunedParentIdsScratch.size > 0) {
      for (let i = 0; i < this._ghostSpines.length; i++) {
        const g = this._ghostSpines[i]!;
        if (
          !this.prunedParentIdsScratch.has(g.id) ||
          g.isSideSpur ||
          g.macroNodes.useDownstreamExt ||
          g.isGoalStage ||
          g.isLevelEntry ||
          this.goalExitGhostIds.has(g.id)
        ) {
          continue;
        }
        let hasSurvivingChild =
          (this.prev !== null && this.prev.spine.parentId === g.id) ||
          this.curr.spine.parentId === g.id ||
          (this.nextLeft !== null && this.nextLeft.spine.parentId === g.id) ||
          (this.nextCenter !== null && this.nextCenter.spine.parentId === g.id) ||
          (this.nextRight !== null && this.nextRight.spine.parentId === g.id);
        if (!hasSurvivingChild) {
          for (let j = 0; j < this._ghostSpines.length; j++) {
            const cand = this._ghostSpines[j]!;
            if (!cand.isSideSpur && cand.parentId === g.id) {
              hasSurvivingChild = true;
              break;
            }
          }
        }
        if (!hasSurvivingChild) {
          g.setHasDownstreamChildren(false);
          this.recordDownstreamExtDirtyRect(g);
        }
      }
    }
  }

  private appendGhostSpinesToAvoid(): void {
    for (let i = 0; i < this._ghostSpines.length; i++) {
      const sp = this._ghostSpines[i]!;
      if (!sp.isSideSpur) {
        this.avoidSpinesScratch.push(sp);
      }
    }
  }

  private recordSpineDirtyRect(sp: TrailSpine): void {
    const b = this.spineBoundsScratch;
    expandSpineBounds(sp, b, true);
    this.dirtyRectScratch.push({
      minX: b.minX - TOPOLOGY_DIRTY_PAD_M,
      maxX: b.maxX + TOPOLOGY_DIRTY_PAD_M,
      minZ: b.minZ - TOPOLOGY_DIRTY_PAD_M,
      maxZ: b.maxZ + TOPOLOGY_DIRTY_PAD_M,
    });
  }

  private recordDownstreamExtDirtyRect(sp: TrailSpine): void {
    const mn = sp.macroNodes;
    if (mn.downExtCount <= 0 || mn.downBoundsMinX > mn.downBoundsMaxX || mn.downBoundsMinZ > mn.downBoundsMaxZ) {
      return;
    }
    this.dirtyRectScratch.push({
      minX: mn.downBoundsMinX - TOPOLOGY_DIRTY_PAD_M,
      maxX: mn.downBoundsMaxX + TOPOLOGY_DIRTY_PAD_M,
      minZ: mn.downBoundsMinZ - TOPOLOGY_DIRTY_PAD_M,
      maxZ: mn.downBoundsMaxZ + TOPOLOGY_DIRTY_PAD_M,
    });
  }

  private notifyTopologyChanged(isReset: boolean): void {
    for (let i = 0; i < this.topologyListeners.length; i++) {
      this.topologyListeners[i]!(isReset, this.dirtyRectScratch);
    }
  }

  private computeAabbDistSq(sp: TrailSpine, wx: number, wz: number): number {
    const dx = wx < sp.boundsMinX ? sp.boundsMinX - wx : wx > sp.boundsMaxX ? wx - sp.boundsMaxX : 0;
    const dz = wz < sp.boundsMinZ ? sp.boundsMinZ - wz : wz > sp.boundsMaxZ ? wz - sp.boundsMaxZ : 0;
    return dx * dx + dz * dz;
  }

  private pushSegmentAndSpursToElevation(seg: TrailSegment): void {
    this._elevationSpines.push(seg);
    const spurs = seg.sideSpurs;
    for (let i = 0; i < spurs.length; i++) {
      this._elevationSpines.push(spurs[i]!);
    }
  }

  private rebuildElevationSpines(): void {
    this._elevationSpines.length = 0;
    for (let i = 0; i < this._ghostSpines.length; i++) {
      this._elevationSpines.push(this._ghostSpines[i]!);
    }
    if (this.prev) this.pushSegmentAndSpursToElevation(this.prev);
    this.pushSegmentAndSpursToElevation(this.curr);
    if (this.nextLeft) this.pushSegmentAndSpursToElevation(this.nextLeft);
    if (this.nextCenter) this.pushSegmentAndSpursToElevation(this.nextCenter);
    if (this.nextRight) this.pushSegmentAndSpursToElevation(this.nextRight);
    const tier1 = this.lookahead.tier1Spines;
    for (let i = 0; i < tier1.length; i++) {
      this._elevationSpines.push(tier1[i]!);
    }
    const tier1Spurs = this.lookahead.tier1SideSpurs;
    for (let i = 0; i < tier1Spurs.length; i++) {
      this._elevationSpines.push(tier1Spurs[i]!);
    }
    const tier2 = this.lookahead.tier2Spines;
    for (let i = 0; i < tier2.length; i++) {
      this._elevationSpines.push(tier2[i]!);
    }
  }

  private createSideSpurSpine(
    parent: TrailSpine,
    options?: SideSpurAttachOptions,
  ): TrailSpine | null {
    if (
      parent.isGoalStage ||
      parent.isLevelEntry ||
      parent.isSideSpur ||
      parent.divider !== null
    ) {
      return null;
    }
    const minStartS = 35;
    const baseMaxEndS = parent.length - 65;
    const extendedMaxEndS = parent.fork.hasFork ? parent.length - 54 : parent.length - 40;
    const baseAvailSpan = baseMaxEndS - minStartS;
    const extendedAvailSpan = extendedMaxEndS - minStartS;
    if (extendedAvailSpan < SIDE_SPUR_MIN_SPAN_M) {
      return null;
    }

    const leftNonChasm = parent.landscape.left.archetype !== 'chasm';
    const rightNonChasm = parent.landscape.right.archetype !== 'chasm';
    const allowLeft =
      leftNonChasm &&
      (!parent.fork.isForkChild || parent.fork.forkSide === 'left');
    const allowRight =
      rightNonChasm &&
      (!parent.fork.isForkChild || parent.fork.forkSide === 'right');
    if (!allowLeft && !allowRight) {
      return null;
    }

    // Isolate spur RNG strictly from parent.seed (never touching TrailWindow.rng!)
    const spurRng = new SeededRng(parent.seed).fork('side_spur');
    const theme: SideSpurTheme =
      options?.spurTheme ?? SIDE_SPUR_THEMES[spurRng.nextInt(0, SIDE_SPUR_THEMES.length)]!;

    const spurHalfWidth = theme === 'treeHalfpipe' ? 11.4 : 8.0;
    const spurSkirtWidth = theme === 'treeHalfpipe' ? 4.2 : 6.0;

    const preferredSide: -1 | 1 =
      options?.sideSign !== undefined
        ? options.sideSign
        : spurRng.nextBool(0.5)
          ? 1
          : -1;
    const sideCandidates: (-1 | 1)[] = [];
    if (preferredSide === -1 && allowLeft) sideCandidates.push(-1);
    else if (preferredSide === 1 && allowRight) sideCandidates.push(1);
    if (options?.sideSign === undefined) {
      if (preferredSide === -1 && allowRight) sideCandidates.push(1);
      else if (preferredSide === 1 && allowLeft) sideCandidates.push(-1);
    }
    if (sideCandidates.length === 0) {
      return null;
    }

    const maxSpan = Math.min(Math.max(baseAvailSpan, SIDE_SPUR_MIN_SPAN_M), SIDE_SPUR_MAX_SPAN_M);
    const probeMidS = Math.min(parent.length - 80, minStartS + 0.5 * maxSpan);
    parent.sampleSpineFrame(probeMidS, this.frameScratch);
    const probeMinIslandD = this.frameScratch.halfWidth + spurHalfWidth + SIDE_SPUR_MIN_ISLAND_GAP_M;
    const probePeakD =
      options?.peakOffsetM !== undefined
        ? options.peakOffsetM
        : clamp(Math.max(SIDE_SPUR_DEFAULT_PEAK_OFFSET_M, probeMinIslandD + 14.0), 42.0, 52.0);

    // Choose L_p inside [240, 360] m scaled smoothly to peak offset so curvature stays well within 0.385
    const minSpanForD = clamp(
      Math.round(SIDE_SPUR_MIN_SPAN_M + Math.max(0, probePeakD - 42.0) * 4.5),
      SIDE_SPUR_MIN_SPAN_M,
      maxSpan,
    );
    const desiredSpan = Math.round(
      maxSpan > minSpanForD ? spurRng.nextRange(minSpanForD, maxSpan) : maxSpan,
    );
    const meanderSign: -1 | 1 = spurRng.nextBool(0.5) ? 1 : -1;
    const meanderAmpM = meanderSign * spurRng.nextRange(6.0, 9.0);
    const maxStartForDesired = baseMaxEndS - desiredSpan;
    const prefStartMin = Math.min(55, Math.max(minStartS, maxStartForDesired));
    const primaryStartS =
      maxStartForDesired > prefStartMin
        ? Math.round(spurRng.nextRange(prefStartMin, Math.min(maxStartForDesired, prefStartMin + 45)))
        : Math.max(minStartS, maxStartForDesired);

    // Try primary anchors first (spanning e.g. [55..400] on 500-620 m segments),
    // then post-separation fallback anchors that clear fork-child entry curvature (s in [0, 85]).
    const spanStarts: [number, number][] = [];
    const pushAnchor = (s0: number, span: number): void => {
      const start = Math.round(s0);
      const len = Math.round(span);
      if (
        start < minStartS ||
        len < SIDE_SPUR_MIN_SPAN_M ||
        start + len > extendedMaxEndS
      ) {
        return;
      }
      for (let i = 0; i < spanStarts.length; i++) {
        if (spanStarts[i]![0] === start && spanStarts[i]![1] === len) return;
      }
      spanStarts.push([start, len]);
    };

    if (baseAvailSpan >= SIDE_SPUR_MIN_SPAN_M) {
      pushAnchor(primaryStartS, desiredSpan);
      pushAnchor(55, Math.min(maxSpan, baseMaxEndS - 55));
      pushAnchor(minStartS, maxSpan);
      pushAnchor(Math.max(minStartS, Math.floor(baseMaxEndS - maxSpan)), maxSpan);
    }

    const longSpan = Math.min(extendedAvailSpan, SIDE_SPUR_MAX_SPAN_M);
    pushAnchor(Math.max(minStartS, extendedMaxEndS - longSpan), longSpan);
    pushAnchor(85, Math.min(340, extendedMaxEndS - 85));
    pushAnchor(105, Math.min(310, extendedMaxEndS - 105));
    pushAnchor(125, Math.min(280, extendedMaxEndS - 125));
    pushAnchor(145, Math.min(250, extendedMaxEndS - 145));
    pushAnchor(Math.max(minStartS, extendedMaxEndS - SIDE_SPUR_MIN_SPAN_M), SIDE_SPUR_MIN_SPAN_M);

    let poly = null;
    for (let c = 0; c < spanStarts.length && poly === null; c++) {
      const sStart = spanStarts[c]![0];
      const span = spanStarts[c]![1];
      const sEnd = sStart + span;
      parent.sampleSpineFrame(sStart + 0.5 * span, this.frameScratch);
      const minIslandD = this.frameScratch.halfWidth + spurHalfWidth + SIDE_SPUR_MIN_ISLAND_GAP_M;
      const initialPeakOffsetM =
        options?.peakOffsetM !== undefined
          ? options.peakOffsetM
          : clamp(Math.max(SIDE_SPUR_DEFAULT_PEAK_OFFSET_M, minIslandD + 14.0), 42.0, 52.0);
      for (let i = 0; i < sideCandidates.length; i++) {
        poly = createConvergentSideSpurPolyline({
          parent,
          parentStartS: sStart,
          parentEndS: sEnd,
          sideSign: sideCandidates[i]!,
          spurHalfWidth,
          spurSkirtWidth,
          initialPeakOffsetM,
          meanderAmpM,
          spurTheme: theme,
        });
        if (poly !== null) break;
      }
    }
    if (poly === null) {
      return null;
    }

    const chosenStartS = poly.parentStartS;
    const chosenEndS = poly.parentEndS;
    parent.setAttachedSpurBermDamp(chosenStartS, chosenEndS, poly.sideSign);
    parent.sampleSpineFrame(chosenStartS, this.frameScratch);
    const id = this.nextSideSpurId++;
    return new TrailSpine({
      id,
      stage: parent.stage,
      seed: spurRng.getState(),
      length: poly.length,
      startPosX: this.frameScratch.posX,
      startPosY: this.frameScratch.posY,
      startPosZ: this.frameScratch.posZ,
      startYawRad: this.frameScratch.yawRad,
      startPitchRad: this.frameScratch.pitchRad,
      startHalfWidth: poly.lutHalfWidth[0]!,
      endHalfWidth: poly.endHalfWidth,
      hasFork: false,
      leftStageId: null,
      rightStageId: null,
      isForkChild: false,
      forkSide: 'none',
      seamWorldX: this.frameScratch.posX,
      seamWorldY: this.frameScratch.posY,
      seamWorldZ: this.frameScratch.posZ,
      seamYawRad: this.frameScratch.yawRad,
      allowIslandDivider: false,
      hasUpstreamParent: true,
      parentId: parent.id,
      startDistanceM: parent.startDistanceM + chosenStartS,
      progressiveDifficulty: parent.progressiveDifficulty,
      difficultyTuning: this.difficultyTuning,
      treeDepth: parent.treeDepth,
      isGoalStage: false,
      isFinaleGoalStage: false,
      isLevelEntry: false,
      goalBranchChoice: null,
      branchCampaignTree: parent.branchCampaignTree,
      branchProgressiveDifficulty: parent.branchProgressiveDifficulty,
      difficultyOverrides: parent.difficultyOverrides,
      customPolyline: poly,
      isSideSpur: true,
      sideSpurSideSign: poly.sideSign,
      spurTheme: theme,
      parentStartS: chosenStartS,
      parentEndS: chosenEndS,
      featureStartInsideSpur: options?.startInsideSpur,
      forkDifficultyRole: parent.forkDifficultyRole,
    });
  }

  private tryCreateAndPushSideSpur(
    parent: TrailSegment,
    options?: SideSpurAttachOptions,
  ): TrailSegment | null {
    const spurSpine = this.createSideSpurSpine(parent.spine, options);
    if (spurSpine === null) return null;
    const spur = this.wrapPromotedSideSpur(parent, spurSpine);
    this.recordSpineDirtyRect(spur.spine);
    return spur;
  }

  private projectLocalWindow(
    seg: TrailSegment,
    posX: number,
    posZ: number,
    hintS: number,
    edgeRadius: number,
    out: PolyQueryOut,
  ): boolean {
    const maxEdge = seg.polyCount - 2;
    const centerEdge = clamp(Math.floor(hintS / seg.polyStep), 0, maxEdge);
    const startEdge = Math.max(0, centerEdge - edgeRadius);
    const endEdge = Math.min(maxEdge, centerEdge + edgeRadius);
    this.projectEdgeRange(seg, posX, posZ, startEdge, endEdge, out);

    const hitInteriorLeft = startEdge > 0 && out.s <= seg.polyS[startEdge]! + 1e-4;
    const hitInteriorRight = endEdge < maxEdge && out.s >= seg.polyS[endEdge + 1]! - 1e-4;
    if (hitInteriorLeft || hitInteriorRight) {
      this.projectFullSegment(seg, posX, posZ, out);
      return true;
    }
    return false;
  }

  private projectFullSegment(
    seg: TrailSegment,
    posX: number,
    posZ: number,
    out: PolyQueryOut,
  ): void {
    seg.projectXZ(posX, posZ, this.spineProjScratch);
    out.s = this.spineProjScratch.s;
    out.distSq = this.spineProjScratch.distSq;
    out.hitInteriorBound = false;

    seg.sampleSpineFrame(out.s, this.frameScratch);
    const dx = posX - this.frameScratch.posX;
    const dz = posZ - this.frameScratch.posZ;
    const r0X = Math.cos(this.frameScratch.yawRad);
    const r0Z = -Math.sin(this.frameScratch.yawRad);
    out.x = (dx * r0X + dz * r0Z) / Math.max(0.5, Math.cos(this.frameScratch.bankRad));
  }

  private projectEdgeRange(
    seg: TrailSegment,
    posX: number,
    posZ: number,
    startEdge: number,
    endEdge: number,
    out: PolyQueryOut,
  ): void {
    seg.projectEdgeRangeXZ(posX, posZ, startEdge, endEdge, out);
    out.hitInteriorBound = false;
  }

  private resolveSeamPose(
    seg: TrailSegment,
    out: { x: number; z: number; yawRad: number },
  ): void {
    const fork = seg.fork;
    if (fork.hasFork && !seg.isGoalStage) {
      out.x = fork.seamWorldX;
      out.z = fork.seamWorldZ;
      out.yawRad = fork.seamYawRad;
    } else {
      seg.sampleSpineFrame(seg.length, this.frameScratch);
      out.x = this.frameScratch.posX;
      out.z = this.frameScratch.posZ;
      out.yawRad = this.frameScratch.yawRad;
    }
  }

  private computeAlongSeam(seg: TrailSegment, posX: number, posZ: number): number {
    this.resolveSeamPose(seg, this.seamPoseScratch);
    const seamFwdX = -Math.sin(this.seamPoseScratch.yawRad);
    const seamFwdZ = -Math.cos(this.seamPoseScratch.yawRad);
    return (
      (posX - this.seamPoseScratch.x) * seamFwdX + (posZ - this.seamPoseScratch.z) * seamFwdZ
    );
  }

  private projectBestNextChild(posX: number, posZ: number): TrailSegment | null {
    const best = this.bestChildScratch;
    best.seg = null;
    best.side = 'left';
    best.s = 0;
    best.distSq = Infinity;

    const nL = this.nextLeft;
    if (nL !== null) {
      this.projectFullSegment(nL, posX, posZ, this.queryScratchB);
      if (this.queryScratchB.distSq < best.distSq) {
        best.seg = nL;
        best.side = 'left';
        best.s = this.queryScratchB.s;
        best.distSq = this.queryScratchB.distSq;
      }
    }
    const nC = this.nextCenter;
    if (nC !== null) {
      this.projectFullSegment(nC, posX, posZ, this.queryScratchB);
      if (this.queryScratchB.distSq < best.distSq) {
        best.seg = nC;
        best.side = 'center';
        best.s = this.queryScratchB.s;
        best.distSq = this.queryScratchB.distSq;
      }
    }
    const nR = this.nextRight;
    if (nR !== null) {
      this.projectFullSegment(nR, posX, posZ, this.queryScratchB);
      if (this.queryScratchB.distSq < best.distSq) {
        best.seg = nR;
        best.side = 'right';
        best.s = this.queryScratchB.s;
        best.distSq = this.queryScratchB.distSq;
      }
    }
    return best.seg;
  }

  private findBestAcrossWindow(posX: number, posZ: number, out: ActiveTrackProjectionOut): void {
    const fork = this.curr.fork;
    const alongSeam = this.computeAlongSeam(this.curr, posX, posZ);

    if (
      (fork.hasFork || this.curr.isGoalStage) &&
      alongSeam > 0 &&
      (this.nextLeft || this.nextCenter || this.nextRight)
    ) {
      const bestExit = this.projectBestNextChild(posX, posZ);
      if (bestExit) {
        this.populateTrackProjection(
          bestExit,
          this.bestChildScratch.s,
          this.bestChildScratch.distSq,
          posX,
          posZ,
          out,
        );
        return;
      }
    }

    let bestSeg = this.curr;
    this.projectFullSegment(this.curr, posX, posZ, this.queryScratchA);
    let bestS = this.queryScratchA.s;
    let bestDistSq = this.queryScratchA.distSq;

    if (this.prev) {
      this.projectFullSegment(this.prev, posX, posZ, this.queryScratchB);
      if (this.queryScratchB.distSq < bestDistSq) {
        bestSeg = this.prev;
        bestS = this.queryScratchB.s;
        bestDistSq = this.queryScratchB.distSq;
      }
    }
    if (this.nextLeft && alongSeam > 0) {
      this.projectFullSegment(this.nextLeft, posX, posZ, this.queryScratchB);
      if (this.queryScratchB.distSq < bestDistSq) {
        bestSeg = this.nextLeft;
        bestS = this.queryScratchB.s;
        bestDistSq = this.queryScratchB.distSq;
      }
    }

    const currSpurs = this.curr.sideSpurs;
    for (let i = 0; i < currSpurs.length; i++) {
      const spur = currSpurs[i]!;
      this.projectFullSegment(spur, posX, posZ, this.queryScratchB);
      if (
        this.queryScratchB.s > SIDE_SPUR_HANDBACK_M &&
        this.queryScratchB.s < spur.length - SIDE_SPUR_HANDBACK_M &&
        this.queryScratchB.distSq + SIDE_SPUR_HYSTERESIS_SQ < bestDistSq
      ) {
        bestSeg = spur;
        bestS = this.queryScratchB.s;
        bestDistSq = this.queryScratchB.distSq;
      }
    }
    if (this.prev) {
      const prevSpurs = this.prev.sideSpurs;
      for (let i = 0; i < prevSpurs.length; i++) {
        const spur = prevSpurs[i]!;
        this.projectFullSegment(spur, posX, posZ, this.queryScratchB);
        if (
          this.queryScratchB.s > SIDE_SPUR_HANDBACK_M &&
          this.queryScratchB.s < spur.length - SIDE_SPUR_HANDBACK_M &&
          this.queryScratchB.distSq + SIDE_SPUR_HYSTERESIS_SQ < bestDistSq
        ) {
          bestSeg = spur;
          bestS = this.queryScratchB.s;
          bestDistSq = this.queryScratchB.distSq;
        }
      }
    }

    this.populateTrackProjection(bestSeg, bestS, bestDistSq, posX, posZ, out);
  }

  private populateTrackProjection(
    seg: TrailSegment,
    s: number,
    distSq: number,
    posX: number,
    posZ: number,
    out: ActiveTrackProjectionOut,
  ): void {
    seg.sampleSpineFrame(s, this.frameScratch);
    const dx = posX - this.frameScratch.posX;
    const dz = posZ - this.frameScratch.posZ;
    const r0X = Math.cos(this.frameScratch.yawRad);
    const r0Z = -Math.sin(this.frameScratch.yawRad);
    const x = (dx * r0X + dz * r0Z) / Math.max(0.5, Math.cos(this.frameScratch.bankRad));

    out.segmentId = seg.id;
    out.s = s;
    out.x = x;
    out.halfWidth = this.frameScratch.halfWidth;
    out.tangentX = this.frameScratch.forwardX;
    out.tangentY = this.frameScratch.forwardY;
    out.tangentZ = this.frameScratch.forwardZ;
    out.distSq = distSq;
    out.valid = true;
  }

  private lookupStage(id: string): StageDef | undefined {
    return this.stageResolver ? this.stageResolver(id) : getStageDef(id);
  }

  private requireStage(id: string): StageDef {
    const stage =
      this.lookupStage(id) ?? this.lookupStage(this.initialStageId) ?? getAllStages()[0];
    if (!stage) {
      throw new Error(`Missing stage definition for '${id}'`);
    }
    return stage;
  }
}
