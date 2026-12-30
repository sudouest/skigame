import {
  computeGoalVillageSideCheerRatio,
  createGoalVillageCheerTimelineSample,
  sampleGoalVillageCheerTimeline,
  type GoalSpectatorSpec,
  type GoalVillageCheerTimelineSample,
  type GoalVillageSide,
} from '../../content/goalVillage';
import { clamp, lerp } from '../../core/math';
import {
  createMountainSampleOut,
  createSpineFrameOut,
  type ReadonlySimState,
  type TerrainFieldView,
  type TerrainSegmentView,
  type TrailWindowView,
} from '../../sim/contracts';
import {
  CHILD_CELEBRATION_DURATION_SEC,
  CHILD_HOP_CONFIG,
} from './spriteAnimation';

const MAX_GOAL_SPECTATORS = 64;
const SPECTATOR_PAIR_HOP_SEC = CHILD_HOP_CONFIG.cycleDurationSec * 2;
const SPECTATOR_MICRO_STAGGER_STEP_SEC = 0.03;

export const GOAL_SPECTATOR_ROAM_MAX_S_M = 0.52;
export const GOAL_SPECTATOR_ROAM_MAX_X_M = 0.24;

export interface GoalSpectatorIdleMotionOut {
  offsetS: number;
  offsetX: number;
  stepBobY: number;
  walkSpeed01: number;
  tiltRad: number;
  squashY: number;
  flipX: boolean;
}

export function createGoalSpectatorIdleMotionOut(): GoalSpectatorIdleMotionOut {
  return {
    offsetS: 0,
    offsetX: 0,
    stepBobY: 0,
    walkSpeed01: 0,
    tiltRad: 0,
    squashY: 1,
    flipX: false,
  };
}

function hashSpectatorUnit01(childHash: number, salt: number): number {
  let h = ((childHash | 0) ^ Math.imul((salt | 0) + 1, 0x9e3779b1)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Evaluates playful stop-and-go strolling, snow-boot step bobs, waddle sway, and occasional
 * glance turns strictly inside `[-GOAL_SPECTATOR_ROAM_MAX_S_M, +GOAL_SPECTATOR_ROAM_MAX_S_M]`
 * by `[-GOAL_SPECTATOR_ROAM_MAX_X_M, +GOAL_SPECTATOR_ROAM_MAX_X_M]`.
 */
export function evaluateGoalSpectatorIdleMotion(
  roamTimeSec: number,
  phaseOffset: number,
  baseFlipX: boolean,
  out: GoalSpectatorIdleMotionOut,
): GoalSpectatorIdleMotionOut {
  const safeOffset = Number.isFinite(phaseOffset) ? phaseOffset : 0;
  const childHash = Math.imul(Math.round(safeOffset * 10000), 2654435761) >>> 0;
  const cycleDur = lerp(3.4, 5.6, hashSpectatorUnit01(childHash, 1));
  const phaseShift = hashSpectatorUnit01(childHash, 2) * cycleDur;
  const tShifted = Math.max(0, Number.isFinite(roamTimeSec) ? roamTimeSec : 0) + phaseShift;
  const cycleIdx = Math.floor(tShifted / cycleDur);
  const u = (tShifted - cycleIdx * cycleDur) / cycleDur;

  const pickS = (idx: number): number => {
    const uS = hashSpectatorUnit01(childHash, idx * 7 + 11);
    return (idx & 1) === 0
      ? lerp(-GOAL_SPECTATOR_ROAM_MAX_S_M, -0.08, uS)
      : lerp(0.08, GOAL_SPECTATOR_ROAM_MAX_S_M, uS);
  };
  const pickX = (idx: number): number => {
    const uX = hashSpectatorUnit01(childHash, idx * 7 + 13);
    return lerp(-GOAL_SPECTATOR_ROAM_MAX_X_M, GOAL_SPECTATOR_ROAM_MAX_X_M, uX);
  };

  const fromS = pickS(cycleIdx);
  const fromX = pickX(cycleIdx);
  const toS = pickS(cycleIdx + 1);
  const toX = pickX(cycleIdx + 1);
  const walkFrac = lerp(0.42, 0.56, hashSpectatorUnit01(childHash, cycleIdx * 3 + 7));
  const dx = toX - fromX;

  if (u < walkFrac) {
    const w = u / walkFrac;
    const ease = w * w * (3 - 2 * w);
    const distM = Math.hypot(toS - fromS, dx);
    const walkSpeed01 = Math.sin(w * Math.PI) * clamp(distM / 0.45, 0.35, 1.0);
    const stepCount = Math.max(3, Math.round(distM / 0.24));
    const stepPhase = w * stepCount * Math.PI;

    out.offsetS = lerp(fromS, toS, ease);
    out.offsetX = lerp(fromX, toX, ease);
    out.walkSpeed01 = walkSpeed01;
    out.stepBobY = Math.abs(Math.sin(stepPhase)) * 0.085 * walkSpeed01;
    out.tiltRad = Math.sin(stepPhase) * 0.095 * walkSpeed01;
    out.squashY = 1 + Math.sin(stepPhase * 2) * 0.045 * walkSpeed01;
    out.flipX =
      Math.abs(dx) > 0.06
        ? dx < 0
        : hashSpectatorUnit01(childHash, cycleIdx * 5 + 1) < 0.5
          ? !baseFlipX
          : baseFlipX;
  } else {
    const p = (u - walkFrac) / (1 - walkFrac);
    const walkFacing = Math.abs(dx) > 0.06 ? dx < 0 : baseFlipX;
    const glanceFlip = hashSpectatorUnit01(childHash, cycleIdx * 5 + 3) < 0.5 && p > 0.48;

    out.offsetS = toS;
    out.offsetX = toX;
    out.walkSpeed01 = 0;
    out.stepBobY = 0;
    out.tiltRad = Math.sin(tShifted * 2.4 + safeOffset * 2.1) * 0.042;
    out.squashY = 1 + Math.sin(tShifted * 3.1 + safeOffset * 1.7) * 0.028;
    out.flipX = glanceFlip ? !walkFacing : walkFacing;
  }

  return out;
}

const _frameScratch = createSpineFrameOut();
const _mountainScratch = createMountainSampleOut();
const _timelineScratch = createGoalVillageCheerTimelineSample();

function findAlpineVillageGoalSegment(trailWindow: TrailWindowView): TerrainSegmentView | null {
  if (trailWindow.curr.isGoalStage && trailWindow.curr.goalThemeId === 'alpine_village') {
    return trailWindow.curr;
  }
  if (trailWindow.nextLeft?.isGoalStage && trailWindow.nextLeft.goalThemeId === 'alpine_village') {
    return trailWindow.nextLeft;
  }
  if (trailWindow.prev?.isGoalStage && trailWindow.prev.goalThemeId === 'alpine_village') {
    return trailWindow.prev;
  }
  return null;
}

/**
 * Evaluates a spectator's celebration timer from a pre-sampled per-side `M / N` timeline.
 * Returns `0` whenever `!sample.active` so no child ever jumps in silence.
 */
export function evaluateGoalSpectatorTimerFromSample(
  sample: Readonly<GoalVillageCheerTimelineSample>,
  phaseOffset: number,
): number {
  if (!sample.active || sample.activeSec <= 0) {
    return 0;
  }
  const safeOffset = Number.isFinite(phaseOffset) ? phaseOffset : 0;
  const bucket = Math.abs(Math.floor(safeOffset * 100)) % 4;
  if (sample.continuous) {
    const tCont =
      (((sample.timelineElapsedSec + bucket * 0.14) % SPECTATOR_PAIR_HOP_SEC) +
        SPECTATOR_PAIR_HOP_SEC) %
      SPECTATOR_PAIR_HOP_SEC;
    return CHILD_CELEBRATION_DURATION_SEC - tCont;
  }

  const leadIn = bucket * SPECTATOR_MICRO_STAGGER_STEP_SEC;
  const leadOut = (3 - bucket) * SPECTATOR_MICRO_STAGGER_STEP_SEC;
  const activeSpan = sample.activeSec - 3 * SPECTATOR_MICRO_STAGGER_STEP_SEC;
  if (
    activeSpan <= 0.1 ||
    sample.burstElapsedSec < leadIn ||
    sample.burstElapsedSec >= sample.activeSec - leadOut
  ) {
    return 0;
  }
  const localT = ((sample.burstElapsedSec - leadIn) / activeSpan) * sample.activeSec;
  return CHILD_CELEBRATION_DURATION_SEC - (localT % SPECTATOR_PAIR_HOP_SEC);
}

/**
 * Computes a smooth, repeating celebratory cheer timer compatible with `evaluateChildAnimPose`
 * driven by the shared deterministic per-side `M / N` timeline so jumping and cheering audio stay locked.
 */
export function evaluateGoalSpectatorTimer(
  goalStageElapsedSec: number,
  goalStageSeed: number,
  phaseOffset: number,
  inGoalStage: boolean,
  sideCheerRatio = 1,
  side: GoalVillageSide = -1,
): number {
  if (!inGoalStage) return 0;
  sampleGoalVillageCheerTimeline(
    goalStageElapsedSec,
    goalStageSeed,
    sideCheerRatio,
    _timelineScratch,
    side,
  );
  return evaluateGoalSpectatorTimerFromSample(_timelineScratch, phaseOffset);
}

/**
 * Zero-alloc shared cache of Alpine Village Goal Stage cheering child world placements `(x, y, z)`,
 * surface normals `(nx, ny, nz)`, and live idle strolling / cheering states. Shared between
 * `ContactShadows` and `InstancePools` so steady-state frames execute **0** terrain evaluations,
 * **0** duplicate motion updates, and **0** extra draw calls.
 */
export class GoalSpectatorPlacementCache {
  readonly posX = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly posY = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly posZ = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly normX = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly normY = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly normZ = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly cheerTimer = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly idleBobY = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly idleTiltRad = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly idleSquashY = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly idleWalkSpeed01 = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly facingFlipX = new Uint8Array(MAX_GOAL_SPECTATORS);
  readonly specs: GoalSpectatorSpec[] = new Array<GoalSpectatorSpec>(MAX_GOAL_SPECTATORS);
  count = 0;

  private readonly anchorX = new Float32Array(MAX_GOAL_SPECTATORS);
  private readonly anchorY = new Float32Array(MAX_GOAL_SPECTATORS);
  private readonly anchorZ = new Float32Array(MAX_GOAL_SPECTATORS);
  private readonly fwdX = new Float32Array(MAX_GOAL_SPECTATORS);
  private readonly fwdY = new Float32Array(MAX_GOAL_SPECTATORS);
  private readonly fwdZ = new Float32Array(MAX_GOAL_SPECTATORS);
  private readonly rightX = new Float32Array(MAX_GOAL_SPECTATORS);
  private readonly rightY = new Float32Array(MAX_GOAL_SPECTATORS);
  private readonly rightZ = new Float32Array(MAX_GOAL_SPECTATORS);
  private readonly roamClockSec = new Float32Array(MAX_GOAL_SPECTATORS);

  private readonly leftTimelineScratch = createGoalVillageCheerTimelineSample();
  private readonly rightTimelineScratch = createGoalVillageCheerTimelineSample();
  private readonly idleMotionScratch = createGoalSpectatorIdleMotionOut();

  private lastWorldGen = -1;
  private lastRebaseCount = -1;
  private lastFieldRev = -1;
  private lastFieldRef: TerrainFieldView | undefined = undefined;
  private lastGoalSegId = -1;
  private lastGoalSegSeed = -1;

  private lastMotionElapsedSec = -1;
  private lastMotionGoalElapsedSec = -1;
  private lastMotionLevelScore = -1;
  private lastMotionLevelMaxScore = -1;
  private lastMotionLevelNumber = -1;
  private lastMotionInGoal = false;
  private lastMotionRebaseCount = -1;

  reset(): void {
    this.specs.fill(undefined as unknown as GoalSpectatorSpec);
    this.count = 0;
    this.roamClockSec.fill(0);
    this.lastWorldGen = -1;
    this.lastRebaseCount = -1;
    this.lastFieldRev = -1;
    this.lastFieldRef = undefined;
    this.lastGoalSegId = -1;
    this.lastGoalSegSeed = -1;
    this.lastMotionElapsedSec = -1;
    this.lastMotionGoalElapsedSec = -1;
    this.lastMotionLevelScore = -1;
    this.lastMotionLevelMaxScore = -1;
    this.lastMotionLevelNumber = -1;
    this.lastMotionInGoal = false;
    this.lastMotionRebaseCount = -1;
  }

  sync(simState: ReadonlySimState): void {
    const goalSeg = findAlpineVillageGoalSegment(simState.trailWindow);
    const goalSegId = goalSeg ? goalSeg.id : -1;
    const goalSegSeed = goalSeg ? goalSeg.seed : -1;
    const field = simState.mountainField;
    const fieldRev = field ? field.fieldRevision : -1;

    let forceMotionRefresh = false;
    if (
      simState.worldGeneration !== this.lastWorldGen ||
      simState.rebase.rebaseCount !== this.lastRebaseCount ||
      fieldRev !== this.lastFieldRev ||
      field !== this.lastFieldRef ||
      goalSegId !== this.lastGoalSegId ||
      goalSegSeed !== this.lastGoalSegSeed
    ) {
      const isNewVillage =
        simState.worldGeneration !== this.lastWorldGen ||
        goalSegId !== this.lastGoalSegId ||
        goalSegSeed !== this.lastGoalSegSeed;
      this.lastWorldGen = simState.worldGeneration;
      this.lastRebaseCount = simState.rebase.rebaseCount;
      this.lastFieldRev = fieldRev;
      this.lastFieldRef = field;
      this.lastGoalSegId = goalSegId;
      this.lastGoalSegSeed = goalSegSeed;
      if (isNewVillage) {
        this.roamClockSec.fill(0);
        this.lastMotionElapsedSec = simState.elapsedSec;
      }

      const spectators = goalSeg?.goalVillageLayout?.spectators;
      if (!goalSeg || !spectators || spectators.length === 0) {
        this.count = 0;
        return;
      }

      const total = Math.min(spectators.length, MAX_GOAL_SPECTATORS);
      let out = 0;
      for (let i = 0; i < total; i++) {
        const spec = spectators[i]!;
        goalSeg.sampleSpineFrame(spec.s, _frameScratch);
        const wx = _frameScratch.posX + spec.x * _frameScratch.rightX;
        const wz = _frameScratch.posZ + spec.x * _frameScratch.rightZ;
        let wy = _frameScratch.posY;
        let nx = 0;
        let ny = 1;
        let nz = 0;
        if (field) {
          field.evaluate(wx, wz, _mountainScratch);
          wy = _mountainScratch.heightY;
          nx = _mountainScratch.normalX;
          ny = _mountainScratch.normalY;
          nz = _mountainScratch.normalZ;
        }
        const safeNy = Math.max(0.25, Math.abs(ny));
        const fLen = Math.hypot(_frameScratch.forwardX, _frameScratch.forwardZ) || 1;
        const rLen = Math.hypot(_frameScratch.rightX, _frameScratch.rightZ) || 1;
        const fx = _frameScratch.forwardX / fLen;
        const fz = _frameScratch.forwardZ / fLen;
        const rx = _frameScratch.rightX / rLen;
        const rz = _frameScratch.rightZ / rLen;

        this.anchorX[out] = wx;
        this.anchorY[out] = wy;
        this.anchorZ[out] = wz;
        this.fwdX[out] = fx;
        this.fwdY[out] = -(nx * fx + nz * fz) / safeNy;
        this.fwdZ[out] = fz;
        this.rightX[out] = rx;
        this.rightY[out] = -(nx * rx + nz * rz) / safeNy;
        this.rightZ[out] = rz;
        this.normX[out] = nx;
        this.normY[out] = ny;
        this.normZ[out] = nz;
        this.specs[out] = spec;
        out++;
      }
      this.count = out;
      forceMotionRefresh = true;
    }

    if (this.count === 0) return;

    const inGoalStage = Boolean(simState.campaign.active && simState.campaign.inGoalStage);
    const goalElapsedSec = simState.campaign.goalStageElapsedSec;
    const levelScore = simState.campaign.levelScore;
    const levelMaxScore = simState.campaign.levelMaxScore;
    const levelNumber = simState.campaign.levelNumber;
    const elapsedSec = simState.elapsedSec;
    const rebaseCount = simState.rebase.rebaseCount;

    if (
      !forceMotionRefresh &&
      elapsedSec === this.lastMotionElapsedSec &&
      goalElapsedSec === this.lastMotionGoalElapsedSec &&
      levelScore === this.lastMotionLevelScore &&
      levelMaxScore === this.lastMotionLevelMaxScore &&
      levelNumber === this.lastMotionLevelNumber &&
      inGoalStage === this.lastMotionInGoal &&
      rebaseCount === this.lastMotionRebaseCount
    ) {
      return;
    }

    const rawDt =
      this.lastMotionElapsedSec >= 0 ? Math.max(0, elapsedSec - this.lastMotionElapsedSec) : 0;
    const dt = simState.paused ? 0 : rawDt;
    this.lastMotionElapsedSec = elapsedSec;
    this.lastMotionGoalElapsedSec = goalElapsedSec;
    this.lastMotionLevelScore = levelScore;
    this.lastMotionLevelMaxScore = levelMaxScore;
    this.lastMotionLevelNumber = levelNumber;
    this.lastMotionInGoal = inGoalStage;
    this.lastMotionRebaseCount = rebaseCount;

    if (inGoalStage) {
      const sideCheerRatio = computeGoalVillageSideCheerRatio(
        levelScore,
        levelMaxScore,
        levelNumber,
      );
      sampleGoalVillageCheerTimeline(
        goalElapsedSec,
        simState.campaign.goalStageSeed,
        sideCheerRatio,
        this.leftTimelineScratch,
        -1,
      );
      sampleGoalVillageCheerTimeline(
        goalElapsedSec,
        simState.campaign.goalStageSeed,
        sideCheerRatio,
        this.rightTimelineScratch,
        1,
      );
    }

    for (let k = 0; k < this.count; k++) {
      const spec = this.specs[k]!;
      const sideSample = spec.x < 0 ? this.leftTimelineScratch : this.rightTimelineScratch;
      const isSideCheering = inGoalStage && sideSample.active;
      const timer = inGoalStage
        ? evaluateGoalSpectatorTimerFromSample(sideSample, spec.phaseOffset)
        : 0;
      this.cheerTimer[k] = timer;

      if (!isSideCheering) {
        this.roamClockSec[k] = this.roamClockSec[k]! + dt;
      }

      evaluateGoalSpectatorIdleMotion(
        this.roamClockSec[k]!,
        spec.phaseOffset,
        spec.flipX,
        this.idleMotionScratch,
      );

      const oS = this.idleMotionScratch.offsetS;
      const oX = this.idleMotionScratch.offsetX;
      this.posX[k] = this.anchorX[k]! + oS * this.fwdX[k]! + oX * this.rightX[k]!;
      this.posY[k] = this.anchorY[k]! + oS * this.fwdY[k]! + oX * this.rightY[k]!;
      this.posZ[k] = this.anchorZ[k]! + oS * this.fwdZ[k]! + oX * this.rightZ[k]!;
      this.idleBobY[k] = isSideCheering ? 0 : this.idleMotionScratch.stepBobY;
      this.idleTiltRad[k] = isSideCheering ? 0 : this.idleMotionScratch.tiltRad;
      this.idleSquashY[k] = isSideCheering ? 1 : this.idleMotionScratch.squashY;
      this.idleWalkSpeed01[k] = isSideCheering ? 0 : this.idleMotionScratch.walkSpeed01;
      this.facingFlipX[k] = this.idleMotionScratch.flipX ? 1 : 0;
    }
  }
}
