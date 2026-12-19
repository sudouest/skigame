import { clamp, degToRad, lerp, smoothstep } from '../core/math';
import { SeededRng } from '../core/rng';
import {
  computeProgressiveExtraHalfWidthM,
  getProgressiveStageUnlockDistanceM,
  PROGRESSIVE_DIFFICULTY_TUNING,
  type ProgressiveDifficultyTuning,
} from '../content/gameplayTuning';
import {
  CAMPAIGN_LEVEL_COUNT,
  getCampaignLevelDef,
  GOAL_CHOICE_GATES,
  GOAL_LANE_BOUNDARY_X,
  GOAL_STAGE_HALF_WIDTH_M,
  GOAL_STAGE_LENGTH_M,
  LEVEL_ENTRY_LENGTH_M,
  type GoalGateChoice,
} from '../content/campaignLevels';
import { getAllStages, getStageDef, GOAL_STAGE_ID } from '../content/stages';
import type { StageDef } from '../content/types';
import {
  createSpineFrameOut,
  createSpineProjectionOut,
  type ActiveTrackProjectionOut,
  type ActiveTrackProjector,
  type CampaignTreeConfig,
  type MountainSpineSource,
  type SpineFrameOut,
  type SpineProjectionOut,
  type SpineView,
  type TopologyChangeListener,
  type TrailForkMode,
  type TrailSlotRole,
  type TrailWindowView,
  type WorldDirtyRect,
} from './contracts';
import { TrailSegment, type TrailSegmentConfig } from './trailSegment';
import { TrailSpine, type TrailSpineConfig } from './trailSpine';

export const DEFAULT_FORK_PRUNE_DISTANCE_M = 40;
export const MAX_GHOST_SPINES = 44;
export const GHOST_SPINE_PRUNE_DISTANCE_M = 960;
const GOAL_EXIT_GHOST_PRUNE_DISTANCE_M = 520;
const TOPOLOGY_DIRTY_PAD_M = 300;

export type { TrailForkMode };

export interface TrailWindowResetOptions {
  readonly progressiveDifficulty?: boolean;
  readonly forkMode?: TrailForkMode;
  readonly campaignTree?: CampaignTreeConfig | null;
  readonly startWithLevelEntry?: boolean;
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

/**
 * Sliding segment window [prev, curr, nextLeft, nextCenter, nextRight] paired with
 * Tier-1 / Tier-2 horizon spines and bounded ghost-spine elevation history,
 * providing O(1) warm-started active-track projection, seamless 2-way forks, and
 * seamless 3-way Goal Stage exits into Replay / Next Level (or Endless) / Restart Lv 1.
 */
export class TrailWindow implements TrailWindowView, MountainSpineSource, ActiveTrackProjector {
  prev: TrailSegment | null = null;
  curr!: TrailSegment;
  nextLeft: TrailSegment | null = null;
  nextCenter: TrailSegment | null = null;
  nextRight: TrailSegment | null = null;

  private horizonLL: TrailSpine | null = null;
  private horizonLR: TrailSpine | null = null;
  private horizonC: TrailSpine | null = null;
  private horizonRL: TrailSpine | null = null;
  private horizonRR: TrailSpine | null = null;

  // Lightweight math-only 2nd lookahead tier (~600-950m ahead) so new spawns stay beyond R_macro + fog
  private horizon2LLL: TrailSpine | null = null;
  private horizon2LLR: TrailSpine | null = null;
  private horizon2LRL: TrailSpine | null = null;
  private horizon2LRR: TrailSpine | null = null;
  private horizon2RLL: TrailSpine | null = null;
  private horizon2RLR: TrailSpine | null = null;
  private horizon2RRL: TrailSpine | null = null;
  private horizon2RRR: TrailSpine | null = null;

  private readonly _horizonSpines: TrailSpine[] = [];
  private readonly _horizon2Spines: TrailSpine[] = [];
  private readonly _ghostSpines: TrailSpine[] = [];
  private readonly _elevationSpines: SpineView[] = [];
  private readonly topologyListeners: TopologyChangeListener[] = [];
  private readonly dirtyRectScratch: WorldDirtyRect[] = [];
  private readonly avoidSpinesScratch: TrailSpine[] = [];
  private readonly builtH2Scratch: TrailSpine[] = [];
  private readonly prunedParentIdsScratch = new Set<number>();
  private readonly goalExitGhostIds = new Set<number>();

  private nextSegmentId = 1;
  private rng: SeededRng;
  private initialStageId: string;
  private readonly onSegmentCreated: ((segment: TrailSegment) => void) | undefined;
  private readonly stageResolver: ((id: string) => StageDef | undefined) | undefined;
  private progressiveDifficulty: boolean;
  private forkMode: TrailForkMode = 'normal';
  private campaignTree: CampaignTreeConfig | null = null;
  private readonly difficultyTuning: ProgressiveDifficultyTuning;

  // Pre-allocated query scratch structs (zero hot-loop heap allocations)
  private readonly queryScratchA: PolyQueryOut = { s: 0, x: 0, distSq: Infinity, hitInteriorBound: false };
  private readonly queryScratchB: PolyQueryOut = { s: 0, x: 0, distSq: Infinity, hitInteriorBound: false };
  private readonly queryScratchC: PolyQueryOut = { s: 0, x: 0, distSq: Infinity, hitInteriorBound: false };
  private readonly queryScratchD: PolyQueryOut = { s: 0, x: 0, distSq: Infinity, hitInteriorBound: false };
  private readonly frameScratch: SpineFrameOut = createSpineFrameOut();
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

  constructor(
    seed: number | string = 1,
    initialStageId = 'sunny-blue',
    onSegmentCreated?: (segment: TrailSegment) => void,
    stageResolver?: (id: string) => StageDef | undefined,
    progressiveDifficulty = false,
    difficultyTuning: ProgressiveDifficultyTuning = PROGRESSIVE_DIFFICULTY_TUNING,
    forkMode: TrailForkMode = 'normal',
    campaignTree: CampaignTreeConfig | null = null,
  ) {
    this.rng = new SeededRng(seed);
    this.initialStageId = initialStageId;
    this.onSegmentCreated = onSegmentCreated;
    this.stageResolver = stageResolver;
    this.progressiveDifficulty = progressiveDifficulty;
    this.difficultyTuning = difficultyTuning;
    this.forkMode = forkMode;
    this.campaignTree = campaignTree;
    this.reset(seed, initialStageId);
  }

  get elevationSpines(): readonly SpineView[] {
    return this._elevationSpines;
  }

  get horizonSpines(): readonly TrailSpine[] {
    return this._horizonSpines;
  }

  get horizon2Spines(): readonly TrailSpine[] {
    return this._horizon2Spines;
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
    this.rng = new SeededRng(seed);
    this.nextSegmentId = 1;
    this.prev = null;
    this.nextLeft = null;
    this.nextCenter = null;
    this.nextRight = null;
    this.horizonLL = null;
    this.horizonLR = null;
    this.horizonC = null;
    this.horizonRL = null;
    this.horizonRR = null;
    this.horizon2LLL = null;
    this.horizon2LLR = null;
    this.horizon2LRL = null;
    this.horizon2LRR = null;
    this.horizon2RLL = null;
    this.horizon2RLR = null;
    this.horizon2RRL = null;
    this.horizon2RRR = null;
    this._horizonSpines.length = 0;
    this._horizon2Spines.length = 0;
    this._ghostSpines.length = 0;
    this._elevationSpines.length = 0;
    this.dirtyRectScratch.length = 0;
    this.goalExitGhostIds.clear();
    this.forkAnnouncedOnCurr = false;

    const stage = this.requireStage(startStageId);
    const useLevelEntry = options?.startWithLevelEntry ?? this.campaignTree !== null;
    const startHalfWidth =
      0.5 * (stage.terrain.halfWidth[0] + stage.terrain.halfWidth[1]) +
      this.computeExtraHalfWidth(0);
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
          : !this.progressiveDifficulty,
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
    });
    this.curr = curr;
    // S6 ordering fix: build lookahead & rebuild elevationSpines + notify MountainField BEFORE firing onSegmentCreated
    this.ensureLookaheadBranches(null, null);
    this.rebuildElevationSpines();
    this.notifyTopologyChanged(true);

    this.onSegmentCreated?.(curr);
    if (this.nextLeft) this.onSegmentCreated?.(this.nextLeft);
    if (this.nextCenter) this.onSegmentCreated?.(this.nextCenter);
    if (this.nextRight) this.onSegmentCreated?.(this.nextRight);
  }

  getActiveSegmentById(segmentId: number): TrailSegment | null {
    if (this.curr.id === segmentId) return this.curr;
    if (this.prev && this.prev.id === segmentId) return this.prev;
    if (this.nextLeft && this.nextLeft.id === segmentId) return this.nextLeft;
    if (this.nextCenter && this.nextCenter.id === segmentId) return this.nextCenter;
    if (this.nextRight && this.nextRight.id === segmentId) return this.nextRight;
    return null;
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

    for (let i = 0; i < this._elevationSpines.length; i++) {
      const sp = this._elevationSpines[i]!;
      let sMinX = sp.boundsMinX;
      let sMaxX = sp.boundsMaxX;
      let sMinZ = sp.boundsMinZ;
      let sMaxZ = sp.boundsMaxZ;
      const mn = sp.macroNodes;
      if (mn !== undefined) {
        if (mn.useUpstreamExt && mn.upBoundsMinX <= mn.upBoundsMaxX) {
          if (mn.upBoundsMinX < sMinX) sMinX = mn.upBoundsMinX;
          if (mn.upBoundsMaxX > sMaxX) sMaxX = mn.upBoundsMaxX;
          if (mn.upBoundsMinZ < sMinZ) sMinZ = mn.upBoundsMinZ;
          if (mn.upBoundsMaxZ > sMaxZ) sMaxZ = mn.upBoundsMaxZ;
        }
        if (mn.useDownstreamExt && mn.downBoundsMinX <= mn.downBoundsMaxX) {
          if (mn.downBoundsMinX < sMinX) sMinX = mn.downBoundsMinX;
          if (mn.downBoundsMaxX > sMaxX) sMaxX = mn.downBoundsMaxX;
          if (mn.downBoundsMinZ < sMinZ) sMinZ = mn.downBoundsMinZ;
          if (mn.downBoundsMaxZ > sMaxZ) sMaxZ = mn.downBoundsMaxZ;
        }
      }
      const cl = sp.corridorLeft;
      if (cl !== undefined && cl.boundsMinX <= cl.boundsMaxX) {
        if (cl.boundsMinX < sMinX) sMinX = cl.boundsMinX;
        if (cl.boundsMaxX > sMaxX) sMaxX = cl.boundsMaxX;
        if (cl.boundsMinZ < sMinZ) sMinZ = cl.boundsMinZ;
        if (cl.boundsMaxZ > sMaxZ) sMaxZ = cl.boundsMaxZ;
      }
      const cr = sp.corridorRight;
      if (cr !== undefined && cr.boundsMinX <= cr.boundsMaxX) {
        if (cr.boundsMinX < sMinX) sMinX = cr.boundsMinX;
        if (cr.boundsMaxX > sMaxX) sMaxX = cr.boundsMaxX;
        if (cr.boundsMinZ < sMinZ) sMinZ = cr.boundsMinZ;
        if (cr.boundsMaxZ > sMaxZ) sMaxZ = cr.boundsMaxZ;
      }
      if (sMaxX >= qMinX && sMinX <= qMaxX && sMaxZ >= qMinZ && sMinZ <= qMaxZ) {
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

    for (let i = 0; i < this._horizonSpines.length; i++) {
      this._horizonSpines[i]!.rebaseOrigin(deltaX, deltaY, deltaZ);
    }
    for (let i = 0; i < this._horizon2Spines.length; i++) {
      this._horizon2Spines[i]!.rebaseOrigin(deltaX, deltaY, deltaZ);
    }
    for (let i = 0; i < this._ghostSpines.length; i++) {
      this._ghostSpines[i]!.rebaseOrigin(deltaX, deltaY, deltaZ);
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

    if (this.prev && bestSeg.id === this.prev.id) {
      const pf = this.prev.fork;
      let seamX = pf.seamWorldX;
      let seamZ = pf.seamWorldZ;
      let seamYaw = pf.seamYawRad;
      if (!pf.hasFork) {
        const pEnd = this.prev.getEndPose();
        seamX = pEnd.posX;
        seamZ = pEnd.posZ;
        seamYaw = pEnd.yawRad;
      }
      const pfFwdX = -Math.sin(seamYaw);
      const pfFwdZ = -Math.cos(seamYaw);
      const alongPrevSeam = (posX - seamX) * pfFwdX + (posZ - seamZ) * pfFwdZ;
      if (alongPrevSeam > 0 || bestS >= this.prev.length - 15) {
        this.projectFullSegment(this.curr, posX, posZ, this.queryScratchB);
        if (alongPrevSeam > 0 || this.queryScratchB.distSq < bestDistSq) {
          bestSeg = this.curr;
          bestS = this.queryScratchB.s;
          bestDistSq = this.queryScratchB.distSq;
        }
      }
    }

    if (bestSeg.id === this.curr.id && (this.nextLeft !== null || this.nextCenter !== null || this.nextRight !== null)) {
      if (this.curr.isGoalStage) {
        const endPose = this.curr.getEndPose();
        const seamFwdX = -Math.sin(endPose.yawRad);
        const seamFwdZ = -Math.cos(endPose.yawRad);
        const alongSeam = (posX - endPose.posX) * seamFwdX + (posZ - endPose.posZ) * seamFwdZ;
        if (alongSeam > 0) {
          let chosenDistSq = Infinity;
          if (this.nextLeft !== null) {
            this.projectFullSegment(this.nextLeft, posX, posZ, this.queryScratchB);
            if (this.queryScratchB.distSq < chosenDistSq) {
              chosenDistSq = this.queryScratchB.distSq;
              bestSeg = this.nextLeft;
              bestS = this.queryScratchB.s;
              bestDistSq = chosenDistSq;
            }
          }
          if (this.nextCenter !== null) {
            this.projectFullSegment(this.nextCenter, posX, posZ, this.queryScratchC);
            if (this.queryScratchC.distSq < chosenDistSq) {
              chosenDistSq = this.queryScratchC.distSq;
              bestSeg = this.nextCenter;
              bestS = this.queryScratchC.s;
              bestDistSq = chosenDistSq;
            }
          }
          if (this.nextRight !== null) {
            this.projectFullSegment(this.nextRight, posX, posZ, this.queryScratchD);
            if (this.queryScratchD.distSq < chosenDistSq) {
              chosenDistSq = this.queryScratchD.distSq;
              bestSeg = this.nextRight;
              bestS = this.queryScratchD.s;
              bestDistSq = chosenDistSq;
            }
          }
        } else if (this.prev && bestS <= 12) {
          this.projectFullSegment(this.prev, posX, posZ, this.queryScratchB);
          if (this.queryScratchB.distSq < bestDistSq) {
            bestSeg = this.prev;
            bestS = this.queryScratchB.s;
            bestDistSq = this.queryScratchB.distSq;
          }
        }
      } else if (this.curr.fork.hasFork) {
        const fork = this.curr.fork;
        const seamFwdX = -Math.sin(fork.seamYawRad);
        const seamFwdZ = -Math.cos(fork.seamYawRad);
        const alongSeam =
          (posX - fork.seamWorldX) * seamFwdX + (posZ - fork.seamWorldZ) * seamFwdZ;

        if (alongSeam > 0) {
          if (this.nextLeft !== null && this.nextRight !== null) {
            this.projectFullSegment(this.nextLeft, posX, posZ, this.queryScratchB);
            this.projectFullSegment(this.nextRight, posX, posZ, this.queryScratchC);
            if (this.queryScratchB.distSq <= this.queryScratchC.distSq) {
              bestSeg = this.nextLeft;
              bestS = this.queryScratchB.s;
              bestDistSq = this.queryScratchB.distSq;
            } else {
              bestSeg = this.nextRight;
              bestS = this.queryScratchC.s;
              bestDistSq = this.queryScratchC.distSq;
            }
          } else if (this.nextLeft !== null) {
            this.projectFullSegment(this.nextLeft, posX, posZ, this.queryScratchB);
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
      } else if (this.nextLeft !== null) {
        const endPose = this.curr.getEndPose();
        const seamFwdX = -Math.sin(endPose.yawRad);
        const seamFwdZ = -Math.cos(endPose.yawRad);
        const alongSeam = (posX - endPose.posX) * seamFwdX + (posZ - endPose.posZ) * seamFwdZ;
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
      const fork = this.curr.fork;
      let seamX = fork.seamWorldX;
      let seamZ = fork.seamWorldZ;
      let seamYaw = fork.seamYawRad;
      if (!fork.hasFork) {
        const endPose = this.curr.getEndPose();
        seamX = endPose.posX;
        seamZ = endPose.posZ;
        seamYaw = endPose.yawRad;
      }
      const seamFwdX = -Math.sin(seamYaw);
      const seamFwdZ = -Math.cos(seamYaw);
      const alongSeam = (posX - seamX) * seamFwdX + (posZ - seamZ) * seamFwdZ;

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
      if (skierPosX === undefined || skierPosZ === undefined || (this.nextLeft === null && this.nextCenter === null && this.nextRight === null)) {
        return this.advanceResultScratch;
      }
      const fork = this.curr.fork;
      let seamX = fork.seamWorldX;
      let seamZ = fork.seamWorldZ;
      let seamYaw = fork.seamYawRad;
      if (!fork.hasFork) {
        const endPose = this.curr.getEndPose();
        seamX = endPose.posX;
        seamZ = endPose.posZ;
        seamYaw = endPose.yawRad;
      }
      const seamFwdX = -Math.sin(seamYaw);
      const seamFwdZ = -Math.cos(seamYaw);
      const alongSeam = (skierPosX - seamX) * seamFwdX + (skierPosZ - seamZ) * seamFwdZ;
      if (alongSeam <= 0.2) {
        return this.advanceResultScratch;
      }

      let bestDistSq = Infinity;
      if (this.nextLeft !== null) {
        this.projectFullSegment(this.nextLeft, skierPosX, skierPosZ, this.queryScratchB);
        if (this.queryScratchB.distSq < bestDistSq) {
          bestDistSq = this.queryScratchB.distSq;
          chosen = this.nextLeft;
          chosenSide = 'left';
          effectiveS = Math.max(this.queryScratchB.s, alongSeam);
        }
      }
      if (this.nextCenter !== null) {
        this.projectFullSegment(this.nextCenter, skierPosX, skierPosZ, this.queryScratchC);
        if (this.queryScratchC.distSq < bestDistSq) {
          bestDistSq = this.queryScratchC.distSq;
          chosen = this.nextCenter;
          chosenSide = 'center';
          effectiveS = Math.max(this.queryScratchC.s, alongSeam);
        }
      }
      if (this.nextRight !== null) {
        this.projectFullSegment(this.nextRight, skierPosX, skierPosZ, this.queryScratchD);
        if (this.queryScratchD.distSq < bestDistSq) {
          bestDistSq = this.queryScratchD.distSq;
          chosen = this.nextRight;
          chosenSide = 'right';
          effectiveS = Math.max(this.queryScratchD.s, alongSeam);
        }
      }
      if (!chosen) {
        return this.advanceResultScratch;
      }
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

    // Determine which downstream active segments & Tier-1 horizon spines survive vs move to ghostSpines.
    let promotedLeft: TrailSpine | null = null;
    let promotedCenter: TrailSpine | null = null;
    let promotedRight: TrailSpine | null = null;
    let unchosenSegA: TrailSegment | null = null;
    let unchosenSegB: TrailSegment | null = null;
    let unchosenHorizonA: TrailSpine | null = null;
    let unchosenHorizonB: TrailSpine | null = null;

    if (chosen.isGoalStage) {
      // Case A: Approaching Goal Stage (always spawned on nextLeft) -> promote all 3 pre-built exit spines
      promotedLeft = this.horizonLL;
      promotedCenter = this.horizonC;
      promotedRight = this.horizonRL;
      unchosenSegA = this.nextRight;
      unchosenHorizonA = this.horizonRR;
    } else if (chosen.goalBranchChoice !== null) {
      // Case B: Chosen one of the 3 seamless Goal Stage exit branches -> switch active campaign/endless mode & prune the 2 unchosen branches
      this.campaignTree = chosen.branchCampaignTree;
      this.progressiveDifficulty = chosen.branchProgressiveDifficulty;
      this.initialStageId = chosen.stageId;

      if (chosenSide === 'left') {
        promotedLeft = this.horizonLL;
        unchosenSegA = this.nextCenter;
        unchosenSegB = this.nextRight;
        unchosenHorizonA = this.horizonC;
        unchosenHorizonB = this.horizonRL;
      } else if (chosenSide === 'center') {
        promotedLeft = this.horizonC;
        unchosenSegA = this.nextLeft;
        unchosenSegB = this.nextRight;
        unchosenHorizonA = this.horizonLL;
        unchosenHorizonB = this.horizonRL;
      } else {
        promotedLeft = this.horizonRL;
        unchosenSegA = this.nextLeft;
        unchosenSegB = this.nextCenter;
        unchosenHorizonA = this.horizonLL;
        unchosenHorizonB = this.horizonC;
      }
    } else {
      const choseLeft = chosenSide === 'left';
      promotedLeft = choseLeft ? this.horizonLL : this.horizonRL;
      promotedRight = choseLeft ? this.horizonLR : this.horizonRR;
      unchosenSegA = choseLeft ? this.nextRight : this.nextLeft;
      unchosenHorizonA = choseLeft ? this.horizonRL : this.horizonLL;
      unchosenHorizonB = choseLeft ? this.horizonRR : this.horizonLR;
    }

    this.dirtyRectScratch.length = 0;
    for (let i = 0; i < this._horizon2Spines.length; i++) {
      this.recordSpineDirtyRect(this._horizon2Spines[i]!);
    }

    this.horizonLL = null;
    this.horizonLR = null;
    this.horizonC = null;
    this.horizonRL = null;
    this.horizonRR = null;
    this.horizon2LLL = null;
    this.horizon2LLR = null;
    this.horizon2LRL = null;
    this.horizon2LRR = null;
    this.horizon2RLL = null;
    this.horizon2RLR = null;
    this.horizon2RRL = null;
    this.horizon2RRR = null;
    this._horizonSpines.length = 0;
    this._horizon2Spines.length = 0;

    if (this.prev) {
      this.prunedIdScratch.push(this.prev.id);
      if (this.prev.isGoalStage && this.prev.spine.macroNodes.useDownstreamExt) {
        this.recordDownstreamExtDirtyRect(this.prev.spine);
        this.prev.spine.setHasDownstreamChildren(true);
      }
      this._ghostSpines.push(this.prev.spine);
    }
    const isGoalBranchExit = chosen.goalBranchChoice !== null;
    const archiveUnchosenSeg = (seg: TrailSegment | null): void => {
      if (!seg) return;
      this.prunedIdScratch.push(seg.id);
      if (isGoalBranchExit || seg.isGoalStage || seg.isLevelEntry) {
        if (seg.spine.macroNodes.useDownstreamExt) {
          this.recordDownstreamExtDirtyRect(seg.spine);
          seg.spine.setHasDownstreamChildren(true);
        }
        this.goalExitGhostIds.add(seg.id);
      }
      this._ghostSpines.push(seg.spine);
    };
    const archiveUnchosenHorizon = (sp: TrailSpine | null, allowDownExt: boolean): void => {
      if (!sp) return;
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
    archiveUnchosenSeg(unchosenSegA);
    archiveUnchosenSeg(unchosenSegB);
    archiveUnchosenHorizon(unchosenHorizonA, !isGoalBranchExit);
    archiveUnchosenHorizon(unchosenHorizonB, !isGoalBranchExit);

    this.curr.slot = 'prev';
    this.prev = this.curr;
    chosen.slot = 'curr';
    this.curr = chosen;
    this.nextLeft = null;
    this.nextCenter = null;
    this.nextRight = null;
    this.forkAnnouncedOnCurr = false;

    this.ensureLookaheadBranches(promotedLeft, promotedRight, promotedCenter);
    if (this.nextLeft) this.spawnedSegScratch.push(this.nextLeft);
    if (this.nextCenter) this.spawnedSegScratch.push(this.nextCenter);
    if (this.nextRight) this.spawnedSegScratch.push(this.nextRight);

    let refX = skierPosX;
    let refZ = skierPosZ;
    if (refX === undefined || refZ === undefined) {
      chosen.sampleSpineFrame(activeS, this.frameScratch);
      refX = this.frameScratch.posX;
      refZ = this.frameScratch.posZ;
    }
    this.pruneGhostSpines(refX, refZ);
    // S6 ordering fix: rebuild elevationSpines & notify MountainField BEFORE firing onSegmentCreated
    this.rebuildElevationSpines();
    this.notifyTopologyChanged(false);

    for (let i = 0; i < this.spawnedSegScratch.length; i++) {
      this.onSegmentCreated?.(this.spawnedSegScratch[i]!);
    }

    return this.advanceResultScratch;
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

    const toTreeConfig = (def: NonNullable<ReturnType<typeof getCampaignLevelDef>>): CampaignTreeConfig => ({
      levelNumber: def.levelNumber,
      treeDepth: def.treeDepth,
      startStageId: def.startStageId,
      allowedStageIds: def.allowedStageIds,
      modifiers: def.modifiers,
      segmentLengthRangeM: def.segmentLengthRangeM,
      isFinaleLevel: def.levelNumber === CAMPAIGN_LEVEL_COUNT,
    });

    return {
      replay: {
        choice: 'replay',
        campaignTree: toTreeConfig(curDef),
        startStageId: curDef.startStageId,
        progressiveDifficulty: false,
      },
      next:
        nextDef !== null
          ? {
              choice: 'next',
              campaignTree: toTreeConfig(nextDef),
              startStageId: nextDef.startStageId,
              progressiveDifficulty: false,
            }
          : {
              choice: 'next',
              campaignTree: null,
              startStageId: 'powder-bowl',
              progressiveDifficulty: true,
            },
      restart: {
        choice: 'restart',
        campaignTree: toTreeConfig(lv1Def),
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

  private ensureLookaheadBranches(
    promotedLeft: TrailSpine | null,
    promotedRight: TrailSpine | null,
    promotedCenter: TrailSpine | null = null,
  ): void {
    this._horizonSpines.length = 0;
    this._horizon2Spines.length = 0;

    if (this.curr.isGoalStage) {
      const exits =
        promotedLeft && promotedCenter && promotedRight
          ? { left: promotedLeft, center: promotedCenter, right: promotedRight }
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
          hasFork: childIsGoal ? false : this.shouldSegmentFork(childDepth, false, branchTree, branchProg),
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
        });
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
      this.horizonC = spawnExitContinuation(segC, cEndYaw, segL.spine, segR.spine, null);
      this.horizonLL = spawnExitContinuation(segL, lEndYaw, segC.spine, segR.spine, this.horizonC);
      this.horizonRL = spawnExitContinuation(
        segR,
        rEndYaw,
        segC.spine,
        segL.spine,
        this.horizonC,
        this.horizonLL,
      );

      if (segL.spine.macroNodes.useDownstreamExt) this.recordDownstreamExtDirtyRect(segL.spine);
      if (segC.spine.macroNodes.useDownstreamExt) this.recordDownstreamExtDirtyRect(segC.spine);
      if (segR.spine.macroNodes.useDownstreamExt) this.recordDownstreamExtDirtyRect(segR.spine);
      segL.spine.setHasDownstreamChildren(true);
      segC.spine.setHasDownstreamChildren(true);
      segR.spine.setHasDownstreamChildren(true);
      this._horizonSpines.push(this.horizonLL, this.horizonC, this.horizonRL);

      const builtGoalH2 = this.builtH2Scratch;
      builtGoalH2.length = 0;
      const populateGoalH2Avoid = (
        avoidA: TrailSpine,
        avoidB: TrailSpine,
      ): void => {
        this.avoidSpinesScratch.length = 0;
        this.avoidSpinesScratch.push(avoidA, avoidB);
        for (let i = 0; i < builtGoalH2.length; i++) {
          this.avoidSpinesScratch.push(builtGoalH2[i]!);
        }
        this.appendGhostSpinesToAvoid();
      };

      const hCBisector = clamp(this.horizonC.getEndPose().yawRad, -degToRad(10), degToRad(10));
      if (!this.horizonC.isGoalStage && this.horizonC.fork.hasFork) {
        const cEnd = this.horizonC.getEndPose();
        const bhw = 0.5 * cEnd.halfWidth;
        const r0X = Math.cos(cEnd.yawRad);
        const r0Z = -Math.sin(cEnd.yawRad);
        const leftStage = this.requireStage(this.horizonC.fork.leftStageId ?? this.horizonC.stageId);
        const rightStage = this.requireStage(this.horizonC.fork.rightStageId ?? this.horizonC.stageId);

        populateGoalH2Avoid(this.horizonLL, this.horizonRL);
        const h2CR = this.spawnGoalHorizon2Apron(
          this.horizonC,
          rightStage,
          clamp(hCBisector - degToRad(10), -degToRad(26), degToRad(26)),
          hCBisector,
          this.avoidSpinesScratch,
          this.horizonC.branchCampaignTree,
          this.horizonC.branchProgressiveDifficulty,
          segC.stageId,
          'right',
          bhw,
          bhw * r0X,
          bhw * r0Z,
          true,
        );
        builtGoalH2.push(h2CR);
        this.horizon2RLL = h2CR;

        populateGoalH2Avoid(this.horizonLL, this.horizonRL);
        const h2CL = this.spawnGoalHorizon2Apron(
          this.horizonC,
          leftStage,
          clamp(hCBisector + degToRad(10), -degToRad(26), degToRad(26)),
          hCBisector,
          this.avoidSpinesScratch,
          this.horizonC.branchCampaignTree,
          this.horizonC.branchProgressiveDifficulty,
          segC.stageId,
          'left',
          bhw,
          -bhw * r0X,
          -bhw * r0Z,
          true,
        );
        builtGoalH2.push(h2CL);
        this.horizon2LRR = h2CL;
      } else {
        populateGoalH2Avoid(this.horizonLL, this.horizonRL);
        const h2C = this.spawnGoalHorizon2Apron(
          this.horizonC,
          this.horizonC.isGoalStage ? this.requireStage(segC.stageId) : this.horizonC.stage,
          hCBisector,
          hCBisector,
          this.avoidSpinesScratch,
          this.horizonC.branchCampaignTree,
          this.horizonC.branchProgressiveDifficulty,
          segC.stageId,
        );
        builtGoalH2.push(h2C);
        this.horizon2LRL = h2C;
      }

      populateGoalH2Avoid(this.horizonC, this.horizonRL);
      const h2L = this.spawnGoalHorizon2Apron(
        this.horizonLL,
        this.horizonLL.isGoalStage ? this.requireStage(segL.stageId) : this.horizonLL.stage,
        clamp(Math.max(this.horizonLL.getEndPose().yawRad, hCBisector + degToRad(34)), hCBisector + degToRad(28), degToRad(48)),
        hCBisector,
        this.avoidSpinesScratch,
        this.horizonLL.branchCampaignTree,
        this.horizonLL.branchProgressiveDifficulty,
        segL.stageId,
      );
      builtGoalH2.push(h2L);
      this.horizon2LLL = h2L;

      populateGoalH2Avoid(this.horizonC, this.horizonLL);
      const h2R = this.spawnGoalHorizon2Apron(
        this.horizonRL,
        this.horizonRL.isGoalStage ? this.requireStage(segR.stageId) : this.horizonRL.stage,
        clamp(Math.min(this.horizonRL.getEndPose().yawRad, hCBisector - degToRad(34)), -degToRad(48), hCBisector - degToRad(28)),
        hCBisector,
        this.avoidSpinesScratch,
        this.horizonRL.branchCampaignTree,
        this.horizonRL.branchProgressiveDifficulty,
        segR.stageId,
      );
      builtGoalH2.push(h2R);
      this.horizon2RRR = h2R;

      if (this.horizonLL.macroNodes.useDownstreamExt) this.recordDownstreamExtDirtyRect(this.horizonLL);
      if (this.horizonC.macroNodes.useDownstreamExt) this.recordDownstreamExtDirtyRect(this.horizonC);
      if (this.horizonRL.macroNodes.useDownstreamExt) this.recordDownstreamExtDirtyRect(this.horizonRL);
      this.horizonLL.setHasDownstreamChildren(true);
      this.horizonC.setHasDownstreamChildren(true);
      this.horizonRL.setHasDownstreamChildren(true);
      for (let i = 0; i < builtGoalH2.length; i++) {
        this._horizon2Spines.push(builtGoalH2[i]!);
      }
      return;
    }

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
        const segL = promotedLeft
          ? new TrailSegment(
              this.segmentConfigFromSpine(promotedLeft, 'nextLeft', this.curr.id),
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
              targetBranchYawRad: clamp(endPose.yawRad * 0.5 + degToRad(22), -degToRad(44), degToRad(44)),
              bisectorYawRad: endPose.yawRad * 0.5,
              treeDepth: currChildDepth,
              isGoalStage: false,
              isFinaleGoalStage: false,
            });
        this.nextLeft = segL;
        this.curr.nextLeftId = segL.id;
        if (!promotedLeft) this.recordSpineDirtyRect(segL.spine);
      }

      if (!this.nextRight) {
        this.avoidSpinesScratch.length = 0;
        if (this.nextLeft) this.avoidSpinesScratch.push(this.nextLeft.spine);
        const segR = promotedRight
          ? new TrailSegment(
              this.segmentConfigFromSpine(promotedRight, 'nextRight', this.curr.id),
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
              targetBranchYawRad: clamp(endPose.yawRad * 0.5 - degToRad(22), -degToRad(44), degToRad(44)),
              bisectorYawRad: endPose.yawRad * 0.5,
              avoidSpines: this.avoidSpinesScratch,
              treeDepth: currChildDepth,
              isGoalStage: false,
              isFinaleGoalStage: false,
            });
        this.nextRight = segR;
        this.curr.nextRightId = segR.id;
        if (!promotedRight) this.recordSpineDirtyRect(segR.spine);
      }
      this.curr.spine.setHasDownstreamChildren(true);
    } else if (!this.nextLeft) {
      const childIsGoal = this.isNextChildGoalStage(this.curr.treeDepth, this.curr.isGoalStage);
      const segNext = promotedLeft
        ? new TrailSegment(
            this.segmentConfigFromSpine(
              promotedLeft,
              'nextLeft',
              this.curr.id,
              this.curr.sampleSafeX(this.curr.length),
            ),
          )
        : this.createSegment({
            slot: 'nextLeft',
            stage: childIsGoal
              ? (this.lookupStage(GOAL_STAGE_ID) ?? getStageDef(GOAL_STAGE_ID) ?? this.curr.stage)
              : this.curr.stage,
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
          });
      this.nextLeft = segNext;
      this.curr.nextLeftId = segNext.id;
      if (!promotedLeft) this.recordSpineDirtyRect(segNext.spine);
      this.curr.spine.setHasDownstreamChildren(true);
    }

    // Tier 1: Build 1-level deeper horizon TrailSpines fresh in symmetric CENTER-OUTWARD order
    // (LR -> RL -> LL -> RR) so left wings fan left and right wings fan right with wide twin divergence!
    // Stored in _horizonSpines in canonical [LL, LR, RL, RR] order.
    const spawnTier1Child = (
      parent: TrailSegment,
      side: 'left' | 'right',
      avoid: readonly TrailSpine[],
      maxBranchYawRad: number,
      targetBranchYawRad: number,
      bisectorYawRad: number,
    ): TrailSpine => {
      const nEnd = parent.getEndPose();
      const bhw = 0.5 * nEnd.halfWidth;
      const r0X = Math.cos(nEnd.yawRad);
      const r0Z = -Math.sin(nEnd.yawRad);
      const sign = side === 'left' ? -1 : 1;
      const stageId =
        side === 'left'
          ? (parent.fork.leftStageId ?? parent.stageId)
          : (parent.fork.rightStageId ?? parent.stageId);
      const stage = this.requireStage(stageId);
      const childDepth = this.campaignTree ? parent.treeDepth + 1 : 0;
      const sp = this.createHorizonSpine({
        stage,
        parentSeed: parent.seed,
        parentId: parent.id,
        startDistanceM: parent.startDistanceM + parent.length,
        startPosX: nEnd.posX + sign * bhw * r0X,
        startPosY: nEnd.posY,
        startPosZ: nEnd.posZ + sign * bhw * r0Z,
        startYawRad: nEnd.yawRad,
        startPitchRad: nEnd.pitchRad,
        startHalfWidth: bhw,
        hasFork: this.shouldSegmentFork(childDepth, false),
        isForkChild: true,
        forkSide: side,
        seamWorldX: nEnd.posX,
        seamWorldY: nEnd.posY,
        seamWorldZ: nEnd.posZ,
        seamYawRad: nEnd.yawRad,
        hasUpstreamParent: true,
        maxBranchYawRad,
        targetBranchYawRad,
        bisectorYawRad,
        avoidSpines: avoid,
        treeDepth: childDepth,
        isGoalStage: false,
        isFinaleGoalStage: false,
      });
      this.recordSpineDirtyRect(sp);
      return sp;
    };

    const spawnTier1Straight = (
      parent: TrailSegment,
      avoid: readonly TrailSpine[],
      maxBranchYawRad: number,
      targetBranchYawRad: number,
      bisectorYawRad: number,
    ): TrailSpine => {
      const nEnd = parent.getEndPose();
      const childIsGoal = this.isNextChildGoalStage(parent.treeDepth, parent.isGoalStage);
      const childDepth = this.campaignTree ? parent.treeDepth + 1 : 0;
      const stage = childIsGoal
        ? (this.lookupStage(GOAL_STAGE_ID) ?? getStageDef(GOAL_STAGE_ID) ?? parent.stage)
        : parent.stage;
      const sp = this.createHorizonSpine({
        stage,
        parentSeed: parent.seed,
        parentId: parent.id,
        startDistanceM: parent.startDistanceM + parent.length,
        startPosX: nEnd.posX,
        startPosY: nEnd.posY,
        startPosZ: nEnd.posZ,
        startYawRad: nEnd.yawRad,
        startPitchRad: nEnd.pitchRad,
        startHalfWidth: nEnd.halfWidth,
        hasFork: childIsGoal
          ? false
          : this.campaignTree
            ? this.shouldSegmentFork(childDepth, false)
            : true,
        isForkChild: false,
        forkSide: 'none',
        seamWorldX: nEnd.posX,
        seamWorldY: nEnd.posY,
        seamWorldZ: nEnd.posZ,
        seamYawRad: nEnd.yawRad,
        hasUpstreamParent: true,
        maxBranchYawRad,
        targetBranchYawRad,
        bisectorYawRad,
        avoidSpines: avoid,
        treeDepth: childDepth,
        isGoalStage: childIsGoal,
        isFinaleGoalStage: childIsGoal && (this.campaignTree?.isFinaleLevel ?? false),
      });
      this.recordSpineDirtyRect(sp);
      return sp;
    };

    const hasNextLFork =
      this.nextLeft !== null && !this.nextLeft.isGoalStage && this.nextLeft.fork.hasFork;
    const hasNextRFork =
      this.nextRight !== null && !this.nextRight.isGoalStage && this.nextRight.fork.hasFork;
    const t1CenterYaw = clamp(
      0.25 *
        ((this.nextLeft ? this.nextLeft.getEndPose().yawRad : 0) +
          (this.nextRight ? this.nextRight.getEndPose().yawRad : 0)),
      -degToRad(5),
      degToRad(5),
    );

    let createdLL: TrailSpine | null = null;
    let createdLR: TrailSpine | null = null;
    let createdRL: TrailSpine | null = null;
    let createdRR: TrailSpine | null = null;

    if (this.nextLeft?.isGoalStage) {
      const exits = this.spawnGoalExitSpines(this.nextLeft);
      this.horizonLL = exits.left;
      this.horizonC = exits.center;
      this.horizonRL = exits.right;
      if (this.nextLeft.spine.macroNodes.useDownstreamExt) {
        this.recordDownstreamExtDirtyRect(this.nextLeft.spine);
      }
      this.nextLeft.spine.setHasDownstreamChildren(true);
      this._horizonSpines.push(exits.left, exits.center, exits.right);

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

      this.horizon2LRL = apronC;
      this.horizon2LLL = apronL;
      this.horizon2RRR = apronR;
      this._horizon2Spines.push(apronC, apronL, apronR);
      return;
    }

    if (hasNextLFork && !this.horizonLR) {
      this.avoidSpinesScratch.length = 0;
      if (this.nextRight) this.avoidSpinesScratch.push(this.nextRight.spine);
      this.appendGhostSpinesToAvoid();
      const lrMaxYaw = this.nextRight ? degToRad(38) : degToRad(44);
      const lrTargetYaw = this.nextRight ? t1CenterYaw + degToRad(14) : t1CenterYaw - degToRad(22);
      const lrBisector = this.nextRight ? t1CenterYaw + degToRad(26) : t1CenterYaw;
      createdLR = spawnTier1Child(
        this.nextLeft!,
        'right',
        this.avoidSpinesScratch,
        lrMaxYaw,
        lrTargetYaw,
        lrBisector,
      );
      this.horizonLR = createdLR;
    }
    if (hasNextRFork && !this.horizonRL) {
      this.avoidSpinesScratch.length = 0;
      if (this.horizonLR) this.avoidSpinesScratch.push(this.horizonLR);
      if (this.nextLeft) this.avoidSpinesScratch.push(this.nextLeft.spine);
      this.appendGhostSpinesToAvoid();
      createdRL = spawnTier1Child(
        this.nextRight!,
        'left',
        this.avoidSpinesScratch,
        degToRad(38),
        t1CenterYaw - degToRad(14),
        t1CenterYaw - degToRad(26),
      );
      this.horizonRL = createdRL;
    }
    if (hasNextLFork && !this.horizonLL) {
      this.avoidSpinesScratch.length = 0;
      if (this.horizonLR) this.avoidSpinesScratch.push(this.horizonLR);
      if (this.horizonRL) this.avoidSpinesScratch.push(this.horizonRL);
      if (this.nextRight) this.avoidSpinesScratch.push(this.nextRight.spine);
      this.appendGhostSpinesToAvoid();
      const llMaxYaw = this.nextRight ? degToRad(55) : degToRad(44);
      const llTargetYaw = this.nextRight ? t1CenterYaw + degToRad(38) : t1CenterYaw + degToRad(22);
      const llBisector = this.nextRight ? t1CenterYaw + degToRad(26) : t1CenterYaw;
      createdLL = spawnTier1Child(
        this.nextLeft!,
        'left',
        this.avoidSpinesScratch,
        llMaxYaw,
        llTargetYaw,
        llBisector,
      );
      this.horizonLL = createdLL;
    }
    if (hasNextRFork && !this.horizonRR) {
      this.avoidSpinesScratch.length = 0;
      if (this.horizonRL) this.avoidSpinesScratch.push(this.horizonRL);
      if (this.horizonLR) this.avoidSpinesScratch.push(this.horizonLR);
      if (this.horizonLL) this.avoidSpinesScratch.push(this.horizonLL);
      if (this.nextLeft) this.avoidSpinesScratch.push(this.nextLeft.spine);
      this.appendGhostSpinesToAvoid();
      createdRR = spawnTier1Child(
        this.nextRight!,
        'right',
        this.avoidSpinesScratch,
        degToRad(55),
        t1CenterYaw - degToRad(38),
        t1CenterYaw - degToRad(26),
      );
      this.horizonRR = createdRR;
    }

    if (this.nextLeft !== null && !this.nextLeft.isGoalStage && !hasNextLFork && !this.horizonLL) {
      this.avoidSpinesScratch.length = 0;
      if (this.horizonRL) this.avoidSpinesScratch.push(this.horizonRL);
      if (this.nextRight) this.avoidSpinesScratch.push(this.nextRight.spine);
      this.appendGhostSpinesToAvoid();
      createdLL = spawnTier1Straight(
        this.nextLeft,
        this.avoidSpinesScratch,
        degToRad(44),
        this.nextRight ? t1CenterYaw + degToRad(24) : t1CenterYaw,
        t1CenterYaw,
      );
      this.horizonLL = createdLL;
      this.horizonLR = null;
    }
    if (this.nextRight !== null && !this.nextRight.isGoalStage && !hasNextRFork && !this.horizonRL) {
      this.avoidSpinesScratch.length = 0;
      if (this.horizonLL) this.avoidSpinesScratch.push(this.horizonLL);
      if (this.nextLeft) this.avoidSpinesScratch.push(this.nextLeft.spine);
      this.appendGhostSpinesToAvoid();
      createdRL = spawnTier1Straight(
        this.nextRight,
        this.avoidSpinesScratch,
        degToRad(44),
        t1CenterYaw - degToRad(24),
        t1CenterYaw,
      );
      this.horizonRL = createdRL;
      this.horizonRR = null;
    }

    if (this.nextLeft?.isGoalStage) {
      this.nextLeft.spine.setHasDownstreamChildren(false);
    } else if (hasNextLFork && this.horizonLL && this.horizonLR) {
      if (this.nextLeft!.spine.macroNodes.useDownstreamExt) {
        this.recordDownstreamExtDirtyRect(this.nextLeft!.spine);
      }
      this.nextLeft!.spine.setHasDownstreamChildren(true);
      this._horizonSpines.push(this.horizonLL, this.horizonLR);
    } else if (this.nextLeft && !hasNextLFork && this.horizonLL) {
      if (this.nextLeft.spine.macroNodes.useDownstreamExt) {
        this.recordDownstreamExtDirtyRect(this.nextLeft.spine);
      }
      this.nextLeft.spine.setHasDownstreamChildren(true);
      this._horizonSpines.push(this.horizonLL);
    }
    if (this.nextRight?.isGoalStage) {
      this.nextRight.spine.setHasDownstreamChildren(false);
    } else if (hasNextRFork && this.horizonRL && this.horizonRR) {
      if (this.nextRight!.spine.macroNodes.useDownstreamExt) {
        this.recordDownstreamExtDirtyRect(this.nextRight!.spine);
      }
      this.nextRight!.spine.setHasDownstreamChildren(true);
      this._horizonSpines.push(this.horizonRL, this.horizonRR);
    } else if (this.nextRight && !hasNextRFork && this.horizonRL) {
      if (this.nextRight.spine.macroNodes.useDownstreamExt) {
        this.recordDownstreamExtDirtyRect(this.nextRight.spine);
      }
      this.nextRight.spine.setHasDownstreamChildren(true);
      this._horizonSpines.push(this.horizonRL);
    }

    // Tier 2: Symmetric center-outward 8-rib umbrella fan with ghost-boundary anti-collision shift.
    // Targets decrease left-to-right (+47 > +34 > +17 > +5 > -5 > -17 > -34 > -47 deg),
    // with 17 deg cousin gaps, 10 deg center gap (LRR-RLL), and 12-13 deg twin splits.
    this._horizon2Spines.length = 0;
    const builtH2 = this.builtH2Scratch;
    builtH2.length = 0;
    const populateTier2AvoidSpines = (parent: TrailSpine, twin: TrailSpine | null): void => {
      this.avoidSpinesScratch.length = 0;
      if (twin) {
        this.avoidSpinesScratch.push(twin);
      }
      for (let i = 0; i < builtH2.length; i++) {
        const sp = builtH2[i]!;
        if (sp !== twin) this.avoidSpinesScratch.push(sp);
      }
      for (let i = 0; i < this._horizonSpines.length; i++) {
        const sp = this._horizonSpines[i]!;
        if (sp !== parent) this.avoidSpinesScratch.push(sp);
      }
      for (let i = 0; i < this._ghostSpines.length; i++) {
        this.avoidSpinesScratch.push(this._ghostSpines[i]!);
      }
    };
    const spawnTier2Child = (
      parent: TrailSpine | null,
      side: 'left' | 'right',
      existing: TrailSpine | null,
      twin: TrailSpine | null,
      maxBranchYawRad: number,
      targetBranchYawRad: number,
      bisectorYawRad: number,
    ): TrailSpine | null => {
      if (!parent || parent.isGoalStage || !parent.fork.hasFork) return null;
      if (existing) {
        builtH2.push(existing);
        return existing;
      }
      populateTier2AvoidSpines(parent, twin);

      const pEnd = parent.getEndPose();
      const bhw = 0.5 * pEnd.halfWidth;
      const r0X = Math.cos(pEnd.yawRad);
      const r0Z = -Math.sin(pEnd.yawRad);
      const sign = side === 'left' ? -1 : 1;
      const stageId =
        side === 'left'
          ? (parent.fork.leftStageId ?? parent.stageId)
          : (parent.fork.rightStageId ?? parent.stageId);
      const stage = this.requireStage(stageId);
      const childDepth = this.campaignTree ? parent.treeDepth + 1 : 0;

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
        avoidSpines: this.avoidSpinesScratch,
        treeDepth: childDepth,
        isGoalStage: false,
        isFinaleGoalStage: false,
      });
      this.recordSpineDirtyRect(child);
      builtH2.push(child);
      return child;
    };

    const spawnTier2Straight = (
      parent: TrailSpine | null,
      existing: TrailSpine | null,
      maxBranchYawRad: number,
      targetBranchYawRad: number,
      bisectorYawRad: number,
    ): TrailSpine | null => {
      if (!parent || parent.isGoalStage || parent.fork.hasFork) return null;
      if (existing) {
        builtH2.push(existing);
        return existing;
      }
      populateTier2AvoidSpines(parent, null);

      const pEnd = parent.getEndPose();
      const childIsGoal = this.isNextChildGoalStage(parent.treeDepth, parent.isGoalStage);
      const childDepth = this.campaignTree ? parent.treeDepth + 1 : 0;
      const stage = childIsGoal
        ? (this.lookupStage(GOAL_STAGE_ID) ?? getStageDef(GOAL_STAGE_ID) ?? parent.stage)
        : parent.stage;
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
        avoidSpines: this.avoidSpinesScratch,
        treeDepth: childDepth,
        isGoalStage: childIsGoal,
        isFinaleGoalStage: childIsGoal && (this.campaignTree?.isFinaleLevel ?? false),
      });
      this.recordSpineDirtyRect(child);
      builtH2.push(child);
      return child;
    };

    let parentYawSum = 0;
    let parentYawCount = 0;
    if (this.horizonLL) {
      parentYawSum += this.horizonLL.getEndPose().yawRad;
      parentYawCount++;
    }
    if (this.horizonLR) {
      parentYawSum += this.horizonLR.getEndPose().yawRad;
      parentYawCount++;
    }
    if (this.horizonRL) {
      parentYawSum += this.horizonRL.getEndPose().yawRad;
      parentYawCount++;
    }
    if (this.horizonRR) {
      parentYawSum += this.horizonRR.getEndPose().yawRad;
      parentYawCount++;
    }
    const t2Shift =
      parentYawCount > 0 ? clamp((parentYawSum / parentYawCount) * 0.22, -degToRad(4), degToRad(4)) : 0;

    if (
      this.horizonRL === null &&
      this.horizonRR === null &&
      this.horizonLL &&
      this.horizonLR &&
      !this.horizonLL.isGoalStage &&
      !this.horizonLR.isGoalStage &&
      !this.horizonLL.fork.hasFork &&
      !this.horizonLR.fork.hasFork
    ) {
      // State 1 (2 straight continuations after an imminent fork): keep wide non-crossing continuation ribs
      this.horizon2LLL = spawnTier2Straight(
        this.horizonLL,
        this.horizon2LLL,
        degToRad(46),
        clamp(t2Shift + degToRad(24), -degToRad(42), degToRad(42)),
        t2Shift,
      );
      this.horizon2LRL = spawnTier2Straight(
        this.horizonLR,
        this.horizon2LRL,
        degToRad(46),
        clamp(t2Shift - degToRad(24), -degToRad(42), degToRad(42)),
        t2Shift,
      );
    } else if (
      this.horizonLR === null &&
      this.horizonRR === null &&
      this.horizonLL &&
      this.horizonRL &&
      !this.horizonLL.isGoalStage &&
      !this.horizonRL.isGoalStage &&
      this.horizonLL.fork.hasFork &&
      this.horizonRL.fork.hasFork
    ) {
      // State 2 (2 half-2 parents ready to fork): symmetric 4-rib center-outward umbrella fan
      const llrT = clamp(t2Shift + degToRad(16), -degToRad(22), degToRad(22));
      const rllT = clamp(t2Shift - degToRad(16), -degToRad(22), degToRad(22));
      const lllT = clamp(t2Shift + degToRad(40), -degToRad(46), degToRad(46));
      const rlrT = clamp(t2Shift - degToRad(40), -degToRad(46), degToRad(46));
      this.horizon2LLR = spawnTier2Child(
        this.horizonLL,
        'right',
        this.horizon2LLR,
        null,
        degToRad(36),
        llrT,
        t2Shift + degToRad(28),
      );
      this.horizon2RLL = spawnTier2Child(
        this.horizonRL,
        'left',
        this.horizon2RLL,
        null,
        degToRad(36),
        rllT,
        t2Shift - degToRad(28),
      );
      this.horizon2LLL = spawnTier2Child(
        this.horizonLL,
        'left',
        this.horizon2LLL,
        this.horizon2LLR,
        degToRad(50),
        lllT,
        t2Shift + degToRad(28),
      );
      this.horizon2RLR = spawnTier2Child(
        this.horizonRL,
        'right',
        this.horizon2RLR,
        this.horizon2RLL,
        degToRad(50),
        rlrT,
        t2Shift - degToRad(28),
      );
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
      const spawnNormalTier2OrGoalApron = (
        parent: TrailSpine | null,
        side: 'left' | 'right',
        existing: TrailSpine | null,
        twin: TrailSpine | null,
        maxBranchYawRad: number,
        targetBranchYawRad: number,
        bisectorYawRad: number,
      ): TrailSpine | null => {
        if (!parent || parent.isGoalStage) return null;
        if (parent.fork.hasFork) {
          return spawnTier2Child(
            parent,
            side,
            existing,
            twin,
            maxBranchYawRad,
            targetBranchYawRad,
            bisectorYawRad,
          );
        }
        if (side === 'right' && (parent === this.horizonLR || parent === this.horizonRL)) {
          return null;
        }
        if (side === 'left' && (parent === this.horizonLL || parent === this.horizonRR)) {
          return null;
        }
        return spawnTier2Straight(parent, existing, maxBranchYawRad, targetBranchYawRad, bisectorYawRad);
      };

      if (this.horizonLR && !this.horizonLR.isGoalStage && this.horizonLR.fork.hasFork) {
        this.horizon2LRR = spawnTier2Child(this.horizonLR, 'right', this.horizon2LRR, null, degToRad(36), lrrT, 0.5 * (lrlT + lrrT));
      }
      if (this.horizonRL && !this.horizonRL.isGoalStage && this.horizonRL.fork.hasFork) {
        this.horizon2RLL = spawnTier2Child(this.horizonRL, 'left', this.horizon2RLL, null, degToRad(36), rllT, 0.5 * (rllT + rlrT));
      }
      this.horizon2LRL = spawnNormalTier2OrGoalApron(this.horizonLR, 'left', this.horizon2LRL, this.horizon2LRR, degToRad(42), lrlT, 0.5 * (lrlT + lrrT));
      this.horizon2RLR = spawnNormalTier2OrGoalApron(this.horizonRL, 'right', this.horizon2RLR, this.horizon2RLL, degToRad(42), rlrT, 0.5 * (rllT + rlrT));
      if (this.horizonLL && !this.horizonLL.isGoalStage) {
        if (this.horizonLL.fork.hasFork) {
          this.horizon2LLR = spawnTier2Child(this.horizonLL, 'right', this.horizon2LLR, null, degToRad(46), llrT, 0.5 * (lllT + llrT));
        } else {
          this.horizon2LLL = spawnTier2Straight(this.horizonLL, this.horizon2LLL, degToRad(50), 0.5 * (lllT + llrT), 0.5 * (lllT + llrT));
        }
      }
      if (this.horizonRR && !this.horizonRR.isGoalStage) {
        if (this.horizonRR.fork.hasFork) {
          this.horizon2RRL = spawnTier2Child(this.horizonRR, 'left', this.horizon2RRL, null, degToRad(46), rrlT, 0.5 * (rrlT + rrrT));
        } else {
          this.horizon2RRR = spawnTier2Straight(this.horizonRR, this.horizon2RRR, degToRad(50), 0.5 * (rrlT + rrrT), 0.5 * (rrlT + rrrT));
        }
      }
      if (this.horizonLL && !this.horizonLL.isGoalStage && this.horizonLL.fork.hasFork) {
        this.horizon2LLL = spawnTier2Child(this.horizonLL, 'left', this.horizon2LLL, this.horizon2LLR, degToRad(55), lllT, 0.5 * (lllT + llrT));
      }
      if (this.horizonRR && !this.horizonRR.isGoalStage && this.horizonRR.fork.hasFork) {
        this.horizon2RRR = spawnTier2Child(this.horizonRR, 'right', this.horizon2RRR, this.horizon2RRL, degToRad(55), rrrT, 0.5 * (rrlT + rrrT));
      }

      if (this.horizonLL?.isGoalStage || this.horizonRL?.isGoalStage) {
        const nextCfg = this.buildGoalBranchConfigs(this.campaignTree?.levelNumber ?? 1).next;
        const nextStage = this.requireStage(nextCfg.startStageId);
        if (this.horizonLL?.isGoalStage && !this.horizon2LLL) {
          populateTier2AvoidSpines(this.horizonLL, null);
          const lGoalYaw = clamp(this.horizonLL.getEndPose().yawRad, -degToRad(44), degToRad(44));
          const apron = this.spawnGoalHorizon2Apron(
            this.horizonLL,
            nextStage,
            lGoalYaw,
            t2Shift,
            this.avoidSpinesScratch,
            nextCfg.campaignTree,
            nextCfg.progressiveDifficulty,
            nextCfg.startStageId,
          );
          builtH2.push(apron);
          this.horizon2LLL = apron;
        }
        if (this.horizonRL?.isGoalStage && !this.horizon2RRR) {
          populateTier2AvoidSpines(this.horizonRL, null);
          const rGoalYaw = clamp(this.horizonRL.getEndPose().yawRad, -degToRad(44), degToRad(44));
          const apron = this.spawnGoalHorizon2Apron(
            this.horizonRL,
            nextStage,
            rGoalYaw,
            t2Shift,
            this.avoidSpinesScratch,
            nextCfg.campaignTree,
            nextCfg.progressiveDifficulty,
            nextCfg.startStageId,
          );
          builtH2.push(apron);
          this.horizon2RRR = apron;
        }
      }
    }

    for (let i = 0; i < this._horizonSpines.length; i++) {
      const parent = this._horizonSpines[i]!;
      let hasChild = false;
      for (let j = 0; j < builtH2.length; j++) {
        if (builtH2[j]!.parentId === parent.id) {
          hasChild = true;
          break;
        }
      }
      if (hasChild) {
        const justRecorded =
          parent === createdLL ||
          parent === createdLR ||
          parent === createdRL ||
          parent === createdRR;
        if (parent.macroNodes.useDownstreamExt && !justRecorded) {
          this.recordDownstreamExtDirtyRect(parent);
        }
        parent.setHasDownstreamChildren(true);
      }
    }

    if (this.horizon2LLL) this._horizon2Spines.push(this.horizon2LLL);
    if (this.horizon2LLR) this._horizon2Spines.push(this.horizon2LLR);
    if (this.horizon2LRL) this._horizon2Spines.push(this.horizon2LRL);
    if (this.horizon2LRR) this._horizon2Spines.push(this.horizon2LRR);
    if (this.horizon2RLL) this._horizon2Spines.push(this.horizon2RLL);
    if (this.horizon2RLR) this._horizon2Spines.push(this.horizon2RLR);
    if (this.horizon2RRL) this._horizon2Spines.push(this.horizon2RRL);
    if (this.horizon2RRR) this._horizon2Spines.push(this.horizon2RRR);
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
    const prog = branchProgressive !== undefined ? branchProgressive : this.progressiveDifficulty;
    return !prog;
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
    let endHalfWidth: number;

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
      // Each trail segment matches proven 250-320m geometry (or campaign override range)
      const range = branchTree?.segmentLengthRangeM;
      const minLen = range ? range[0] : Math.max(250, params.stage.layout.forkIntervalM[0]);
      const maxLen = range ? range[1] : Math.min(320, params.stage.layout.forkIntervalM[1]);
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
        );
        leftStageId = this.forkPairScratch.left;
        rightStageId = this.forkPairScratch.right;
        const leftStage = this.requireStage(leftStageId);
        const rightStage = this.requireStage(rightStageId);
        const wL = 0.5 * (leftStage.terrain.halfWidth[0] + leftStage.terrain.halfWidth[1]) + nextExtraHw;
        const wR = 0.5 * (rightStage.terrain.halfWidth[0] + rightStage.terrain.halfWidth[1]) + nextExtraHw;
        endHalfWidth = wL + wR;
      }
    }

    return {
      id,
      stage: params.stage,
      seed: segRng.getState(),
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
    };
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
  }): TrailSpine {
    const cfg = this.buildSpineConfig(params);
    return new TrailSpine(cfg);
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
  }): TrailSegment {
    const cfg = this.buildSpineConfig({ ...params, parentId: params.prevSegmentId });
    const segConfig: TrailSegmentConfig = {
      ...cfg,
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
        const fallbacks = ['powder-bowl', 'sunny-blue', 'granite-gorge', 'icy-black', 'blizzard-ridge'];
        for (let i = 0; i < fallbacks.length && valid.length < 2; i++) {
          const fid = fallbacks[i]!;
          if (this.lookupStage(fid) === undefined) continue;
          if (this.getStageUnlockDistanceM(fid) > effectiveDistM) continue;
          if (!valid.includes(fid)) {
            valid.push(fid);
          }
        }
      }
    }

    if (valid.length >= 2) {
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
        if (sp.parentId !== null) this.prunedParentIdsScratch.add(sp.parentId);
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
      if (removed.parentId !== null) this.prunedParentIdsScratch.add(removed.parentId);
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
            if (this._ghostSpines[j]!.parentId === g.id) {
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
      this.avoidSpinesScratch.push(this._ghostSpines[i]!);
    }
  }

  private recordSpineDirtyRect(sp: TrailSpine): void {
    const mn = sp.macroNodes;
    let minX = sp.boundsMinX;
    let maxX = sp.boundsMaxX;
    let minZ = sp.boundsMinZ;
    let maxZ = sp.boundsMaxZ;
    if (mn.useUpstreamExt && mn.upBoundsMinX <= mn.upBoundsMaxX) {
      if (mn.upBoundsMinX < minX) minX = mn.upBoundsMinX;
      if (mn.upBoundsMaxX > maxX) maxX = mn.upBoundsMaxX;
      if (mn.upBoundsMinZ < minZ) minZ = mn.upBoundsMinZ;
      if (mn.upBoundsMaxZ > maxZ) maxZ = mn.upBoundsMaxZ;
    }
    if (mn.useDownstreamExt && mn.downBoundsMinX <= mn.downBoundsMaxX) {
      if (mn.downBoundsMinX < minX) minX = mn.downBoundsMinX;
      if (mn.downBoundsMaxX > maxX) maxX = mn.downBoundsMaxX;
      if (mn.downBoundsMinZ < minZ) minZ = mn.downBoundsMinZ;
      if (mn.downBoundsMaxZ > maxZ) maxZ = mn.downBoundsMaxZ;
    }
    const cl = sp.corridorLeft;
    if (cl.boundsMinX <= cl.boundsMaxX) {
      if (cl.boundsMinX < minX) minX = cl.boundsMinX;
      if (cl.boundsMaxX > maxX) maxX = cl.boundsMaxX;
      if (cl.boundsMinZ < minZ) minZ = cl.boundsMinZ;
      if (cl.boundsMaxZ > maxZ) maxZ = cl.boundsMaxZ;
    }
    const cr = sp.corridorRight;
    if (cr.boundsMinX <= cr.boundsMaxX) {
      if (cr.boundsMinX < minX) minX = cr.boundsMinX;
      if (cr.boundsMaxX > maxX) maxX = cr.boundsMaxX;
      if (cr.boundsMinZ < minZ) minZ = cr.boundsMinZ;
      if (cr.boundsMaxZ > maxZ) maxZ = cr.boundsMaxZ;
    }
    this.dirtyRectScratch.push({
      minX: minX - TOPOLOGY_DIRTY_PAD_M,
      maxX: maxX + TOPOLOGY_DIRTY_PAD_M,
      minZ: minZ - TOPOLOGY_DIRTY_PAD_M,
      maxZ: maxZ + TOPOLOGY_DIRTY_PAD_M,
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

  private rebuildElevationSpines(): void {
    this._elevationSpines.length = 0;
    for (let i = 0; i < this._ghostSpines.length; i++) {
      this._elevationSpines.push(this._ghostSpines[i]!);
    }
    if (this.prev) this._elevationSpines.push(this.prev);
    this._elevationSpines.push(this.curr);
    if (this.nextLeft) this._elevationSpines.push(this.nextLeft);
    if (this.nextCenter) this._elevationSpines.push(this.nextCenter);
    if (this.nextRight) this._elevationSpines.push(this.nextRight);
    for (let i = 0; i < this._horizonSpines.length; i++) {
      this._elevationSpines.push(this._horizonSpines[i]!);
    }
    for (let i = 0; i < this._horizon2Spines.length; i++) {
      this._elevationSpines.push(this._horizon2Spines[i]!);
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
    let bestDistSq = Infinity;
    let bestS = 0;

    for (let i = startEdge; i <= endEdge; i++) {
      const ax = seg.polyX[i]!;
      const az = seg.polyZ[i]!;
      const bx = seg.polyX[i + 1]!;
      const bz = seg.polyZ[i + 1]!;
      const dx = bx - ax;
      const dz = bz - az;
      const lenSq = dx * dx + dz * dz;
      const t = lenSq > 1e-8 ? clamp(((posX - ax) * dx + (posZ - az) * dz) / lenSq, 0, 1) : 0;
      const px = ax + t * dx;
      const pz = az + t * dz;
      const ex = posX - px;
      const ez = posZ - pz;
      const dSq = ex * ex + ez * ez;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        const sA = seg.polyS[i]!;
        const sB = seg.polyS[i + 1]!;
        bestS = sA + t * (sB - sA);
      }
    }

    // Refine `s` once against continuous spine tangent while keeping distSq non-increasing
    seg.sampleSpineFrame(bestS, this.frameScratch);
    const curDx = posX - this.frameScratch.posX;
    const curDz = posZ - this.frameScratch.posZ;
    const curDistSq = curDx * curDx + curDz * curDz;

    const fwdX0 = -Math.sin(this.frameScratch.yawRad);
    const fwdZ0 = -Math.cos(this.frameScratch.yawRad);
    const cosP0 = Math.max(0.3, Math.cos(this.frameScratch.pitchRad));
    const remFwd0 = curDx * fwdX0 + curDz * fwdZ0;
    const deltaS = clamp(remFwd0 / cosP0, -seg.polyStep, seg.polyStep);
    const candS = clamp(bestS + deltaS, 0, seg.length);

    if (candS !== bestS) {
      seg.sampleSpineFrame(candS, this.frameScratch);
      const candDx = posX - this.frameScratch.posX;
      const candDz = posZ - this.frameScratch.posZ;
      const candDistSq = candDx * candDx + candDz * candDz;
      if (candDistSq <= curDistSq) {
        bestS = candS;
        bestDistSq = candDistSq;
      } else {
        seg.sampleSpineFrame(bestS, this.frameScratch);
        bestDistSq = curDistSq;
      }
    } else {
      bestDistSq = curDistSq;
    }

    const rx = posX - this.frameScratch.posX;
    const rz = posZ - this.frameScratch.posZ;
    const r0Xf = Math.cos(this.frameScratch.yawRad);
    const r0Zf = -Math.sin(this.frameScratch.yawRad);
    const refinedX = (rx * r0Xf + rz * r0Zf) / Math.max(0.5, Math.cos(this.frameScratch.bankRad));

    out.s = bestS;
    out.x = refinedX;
    out.distSq = bestDistSq;
    out.hitInteriorBound = false;
  }

  private findBestAcrossWindow(posX: number, posZ: number, out: ActiveTrackProjectionOut): void {
    const fork = this.curr.fork;
    let seamX = fork.seamWorldX;
    let seamZ = fork.seamWorldZ;
    let seamYaw = fork.seamYawRad;
    if (!fork.hasFork) {
      const endPose = this.curr.getEndPose();
      seamX = endPose.posX;
      seamZ = endPose.posZ;
      seamYaw = endPose.yawRad;
    }
    const seamFwdX = -Math.sin(seamYaw);
    const seamFwdZ = -Math.cos(seamYaw);
    const alongSeam = (posX - seamX) * seamFwdX + (posZ - seamZ) * seamFwdZ;

    if ((fork.hasFork || this.curr.isGoalStage) && alongSeam > 0 && (this.nextLeft || this.nextCenter || this.nextRight)) {
      let bestExit: TrailSegment | null = null;
      let bestExitS = 0;
      let bestExitDistSq = Infinity;
      if (this.nextLeft) {
        this.projectFullSegment(this.nextLeft, posX, posZ, this.queryScratchB);
        if (this.queryScratchB.distSq < bestExitDistSq) {
          bestExitDistSq = this.queryScratchB.distSq;
          bestExit = this.nextLeft;
          bestExitS = this.queryScratchB.s;
        }
      }
      if (this.nextCenter) {
        this.projectFullSegment(this.nextCenter, posX, posZ, this.queryScratchC);
        if (this.queryScratchC.distSq < bestExitDistSq) {
          bestExitDistSq = this.queryScratchC.distSq;
          bestExit = this.nextCenter;
          bestExitS = this.queryScratchC.s;
        }
      }
      if (this.nextRight) {
        this.projectFullSegment(this.nextRight, posX, posZ, this.queryScratchD);
        if (this.queryScratchD.distSq < bestExitDistSq) {
          bestExitDistSq = this.queryScratchD.distSq;
          bestExit = this.nextRight;
          bestExitS = this.queryScratchD.s;
        }
      }
      if (bestExit) {
        this.populateTrackProjection(bestExit, bestExitS, bestExitDistSq, posX, posZ, out);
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
