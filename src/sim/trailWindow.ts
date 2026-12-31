import { clamp, degToRad } from '../core/math';
import { SeededRng } from '../core/rng';
import {
  PRESENT_INTERVAL_BUDGET_TUNING,
  PROGRESSIVE_DIFFICULTY_TUNING,
  type ProgressiveDifficultyTuning,
} from '../content/gameplayTuning';
import { resolveLevelEntryHalfWidthM } from '../content/campaignLevels';
import { DEFAULT_STAGE_ID, getAllStages, getStageDef } from '../content/stages';
import type {
  MacroFeatureKind,
  StageDef,
  TerrainExperimentSpec,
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
  type SpineFrameOut,
  type SpineProjectionOut,
  type SpineView,
  type TopologyChangeListener,
  type TrailBranchSlot,
  type TrailForkMode,
  type TrailWindowView,
  type WorldDirtyRect,
} from './contracts';
import {
  createEmptyBranchSlots,
  TrailLookaheadTree,
  type LookaheadBranchSlots,
} from './lookaheadTree';
import { resolveBranchExtraHalfWidthM, shouldBranchSegmentFork } from './runModePolicy';
import { expandSpineBounds } from './terrainFieldMath';
import {
  createSegment,
  createSideSpurSpine,
  ensureLookaheadBranches,
  maybeAttachSideSpur,
  tryCreateAndPushSideSpur,
  type LookaheadBuilderContext,
  type SideSpurAttachOptions,
} from './trailLookaheadBuilder';
import { TrailSegment } from './trailSegment';
import { TrailSpine } from './trailSpine';

export const DEFAULT_FORK_PRUNE_DISTANCE_M = 40;
export const MAX_GHOST_SPINES = 44;
export const GHOST_SPINE_PRUNE_DISTANCE_M = 960;
export const SIDE_SPUR_ID_BASE = 100_000;
const SIDE_SPUR_HYSTERESIS_SQ = 0.5;
const SIDE_SPUR_HANDBACK_M = 8.0;
const GOAL_EXIT_GHOST_PRUNE_DISTANCE_M = 520;
const TOPOLOGY_DIRTY_PAD_M = 300;

export type { SideSpurAttachOptions, TrailForkMode };

export interface TrailWindowResetOptions {
  readonly progressiveDifficulty?: boolean;
  readonly forkMode?: TrailForkMode;
  readonly campaignTree?: CampaignTreeConfig | null;
  readonly startWithLevelEntry?: boolean;
  readonly terrainExperiment?: TerrainExperimentSpec | null;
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
  private readonly lookaheadCtx: LookaheadBuilderContext;

  constructor(
    seed: number | string = 1,
    initialStageId: string = DEFAULT_STAGE_ID,
    onSegmentCreated?: (segment: TrailSegment) => void,
    stageResolver?: (id: string) => StageDef | undefined,
    progressiveDifficulty = false,
    difficultyTuning: ProgressiveDifficultyTuning = PROGRESSIVE_DIFFICULTY_TUNING,
    forkMode: TrailForkMode = 'normal',
    campaignTree: CampaignTreeConfig | null = null,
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

    const self = this;
    this.lookaheadCtx = {
      get rng(): SeededRng {
        return self.rng;
      },
      get forkMode(): TrailForkMode {
        return self.forkMode;
      },
      get campaignTree(): CampaignTreeConfig | null {
        return self.campaignTree;
      },
      get progressiveDifficulty(): boolean {
        return self.progressiveDifficulty;
      },
      get initialStageId(): string {
        return self.initialStageId;
      },
      difficultyTuning: this.difficultyTuning,
      get terrainExperiment(): TerrainExperimentSpec | null {
        return self.terrainExperiment;
      },
      allocateSegmentId: (): number => self.nextSegmentId++,
      allocateSideSpurId: (): number => self.nextSideSpurId++,
      lookupStage: (id: string): StageDef | undefined => self.lookupStage(id),
      requireStage: (id: string): StageDef => self.requireStage(id),
      validForkTargetsScratch: this.validForkTargetsScratch,
      breatherTargetsScratch: this.breatherTargetsScratch,
      intenseTargetsScratch: this.intenseTargetsScratch,
      forkPairScratch: this.forkPairScratch,
      frameScratch: this.frameScratch,
      get curr(): TrailSegment {
        return self.curr;
      },
      set curr(seg: TrailSegment) {
        self.curr = seg;
      },
      get nextLeft(): TrailSegment | null {
        return self.nextLeft;
      },
      set nextLeft(seg: TrailSegment | null) {
        self.nextLeft = seg;
      },
      get nextCenter(): TrailSegment | null {
        return self.nextCenter;
      },
      set nextCenter(seg: TrailSegment | null) {
        self.nextCenter = seg;
      },
      get nextRight(): TrailSegment | null {
        return self.nextRight;
      },
      set nextRight(seg: TrailSegment | null) {
        self.nextRight = seg;
      },
      lookahead: this.lookahead,
      lookaheadLandmarks: this._lookaheadLandmarks,
      ghostSpines: this._ghostSpines,
      prebuiltSideSpurs: this.prebuiltSideSpurs,
      avoidSpinesScratch: this.avoidSpinesScratch,
      builtH2Scratch: this.builtH2Scratch,
      justCreatedTier1IdsScratch: this.justCreatedTier1IdsScratch,
      pisteScratch: this.pisteScratch,
      appendGhostSpinesToAvoid: (): void => self.appendGhostSpinesToAvoid(),
      recordSpineDirtyRect: (sp: TrailSpine): void => self.recordSpineDirtyRect(sp),
      recordDownstreamExtDirtyRect: (sp: TrailSpine): void => self.recordDownstreamExtDirtyRect(sp),
      rebuildTier1ListFromActiveNexts: (): void => self.rebuildTier1ListFromActiveNexts(),
      createSideSpurSpine: (parent: TrailSpine, options?: SideSpurAttachOptions): TrailSpine | null =>
        self.createSideSpurSpine(parent, options),
    };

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
      resolveBranchExtraHalfWidthM(
        0,
        this.campaignTree,
        this.progressiveDifficulty,
        this.difficultyTuning,
      );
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

    const curr = createSegment(this.lookaheadCtx, {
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
          ? shouldBranchSegmentFork(rootDepth, false, this.campaignTree)
          : true,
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
      parentTier1History: [],
    });
    this.curr = curr;
    this._recentTier1 =
      !curr.isLevelEntry && !curr.isGoalStage ? curr.tier1CooldownHistory : [];
    maybeAttachSideSpur(this.lookaheadCtx, curr, true);
    // S6 ordering fix: build lookahead & rebuild elevationSpines + notify MountainField BEFORE firing onSegmentCreated
    this.promotedScratch.left = null;
    this.promotedScratch.center = null;
    this.promotedScratch.right = null;
    this.promotedSpursScratch.left = null;
    this.promotedSpursScratch.center = null;
    this.promotedSpursScratch.right = null;
    ensureLookaheadBranches(this.lookaheadCtx, this.promotedScratch, this.promotedSpursScratch);
    this.assignUpfrontPointBudgets(null, null, curr, null);
    this.assignUpfrontPointBudgets(curr, this.nextLeft, this.nextCenter, this.nextRight);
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
    const spur = tryCreateAndPushSideSpur(this.lookaheadCtx, parent, options);
    if (!spur) return null;
    this.rebuildElevationSpines();
    this.notifyTopologyChanged(false);
    this.onSegmentCreated?.(spur);
    return spur;
  }

  private assignUpfrontPointBudgets(
    parent: TrailSegment | null,
    left: TrailSegment | null,
    center: TrailSegment | null,
    right: TrailSegment | null,
  ): void {
    const budget = PRESENT_INTERVAL_BUDGET_TUNING;
    const round50 = (v: number): number => Math.max(200, Math.round(v / 50) * 50);
    const [rMin, rMax] = budget.hardOverEasyRatioRange;

    if (
      left !== null &&
      right !== null &&
      !left.isGoalStage &&
      !right.isGoalStage &&
      !left.isLevelEntry &&
      !right.isLevelEntry &&
      left.forkDifficultyRole !== right.forkDifficultyRole &&
      left.forkDifficultyRole !== 'neutral' &&
      right.forkDifficultyRole !== 'neutral'
    ) {
      const easy = left.forkDifficultyRole === 'easier' ? left : right;
      const hard = left.forkDifficultyRole === 'harder' ? left : right;
      if (easy.targetMaxPresentPoints <= 0 || hard.targetMaxPresentPoints <= 0) {
        const avgLenKm = (0.5 * (easy.length + hard.length)) / 1000;
        const easyTarget = round50(avgLenKm * budget.easyBaselineMaxPtsPerKm);
        const budgetRng = new SeededRng(parent ? parent.seed : easy.seed).fork('fork_pts_budget');
        const ratio = budgetRng.nextRange(rMin, rMax);
        easy.targetMaxPresentPoints = easyTarget;
        hard.targetMaxPresentPoints = round50(easyTarget * ratio);
      }
    }

    const assignSingle = (seg: TrailSegment | null): void => {
      if (
        !seg ||
        seg.isGoalStage ||
        seg.isLevelEntry ||
        seg.isSideSpur ||
        seg.targetMaxPresentPoints > 0
      ) {
        return;
      }
      const baseEasy = (seg.length / 1000) * budget.easyBaselineMaxPtsPerKm;
      if (seg.forkDifficultyRole === 'easier') {
        seg.targetMaxPresentPoints = round50(baseEasy);
      } else if (seg.forkDifficultyRole === 'harder') {
        seg.targetMaxPresentPoints = round50(baseEasy * 0.5 * (rMin + rMax));
      } else {
        seg.targetMaxPresentPoints = round50(baseEasy * budget.neutralBudgetMultiplier);
      }
    };

    assignSingle(left);
    assignSingle(center);
    assignSingle(right);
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
      !chosen.isLevelEntry && !chosen.isGoalStage ? chosen.tier1CooldownHistory : [];
    this.nextLeft = null;
    this.nextCenter = null;
    this.nextRight = null;
    this.forkAnnouncedOnCurr = false;

    ensureLookaheadBranches(this.lookaheadCtx, promoted, this.promotedSpursScratch);
    this.assignUpfrontPointBudgets(this.curr, this.nextLeft, this.nextCenter, this.nextRight);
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

  private createSideSpurSpine(
    parent: TrailSpine,
    options?: SideSpurAttachOptions,
  ): TrailSpine | null {
    return createSideSpurSpine(this.lookaheadCtx, parent, options);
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
