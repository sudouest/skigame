import { clamp, degToRad, lerp, smoothstep, smootherstep, wrapAngle } from '../core/math';
import { SeededRng } from '../core/rng';
import {
  GOAL_STAGE_HALF_WIDTH_M,
  GOAL_WIDEN_RAMP_M,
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
import { sanitizeNonNegativeWeight, sanitizeUnitProbability } from '../content/stages';
import type {
  ChapterBeatSpec,
  CrevasseBridgeStyle,
  CrevasseCrossingKind,
  ForkContractInfo,
  LandscapeProfile,
  MacroFeatureKind,
  PisteSurfaceType,
  SideLandscapeSpec,
  SideSpurTheme,
  StageDef,
  StageTightTurnsSpec,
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
import { composeSegmentBudget, pushTier1Cooldown } from './pacingExperiments';

export const POLYLINE_SPACING_M = 3.0;
export const SPINE_LUT_STEP_M = 1.0;
export const MACRO_NODE_STEP_M = 16;
export const MACRO_LEAF_EXTENSION_M = 224;
export const CORRIDOR_NODE_STEP_M = 12;
export const CORRIDOR_MAX_AMP_TO_RADIUS = 0.70;
export const INNER_WALL_RAMP_LENGTH_M = 25;
export const SEAM_NOSE_RADIUS_M = 1.5;
export const MAX_CURVATURE_RIBBON_RATIO = 0.4;
export const HALFPIPE_ENVELOPE_RAMP_M = 24;

export interface NarrowPinchSpan {
  readonly startS: number;
  readonly endS: number;
  readonly rampM: number;
  readonly targetHalfWidth: number;
}
export const HALFPIPE_FLOOR_HALF_W_M = 2.8;
export const HALFPIPE_MAX_OUTER_X_M = 10.8;
export const HALFPIPE_WALL_EXPONENT = 1.5;
export const HALFPIPE_REF_WALL_HEIGHT_M = 4.15;
export const HALFPIPE_REF_WALL_RUN_M = 8.0;
export const HALFPIPE_WEAVE_HALF_PERIOD_M = 56;
export const SIDE_SPUR_DEFAULT_PEAK_OFFSET_M = 46.0;
export const SIDE_SPUR_MIN_SPAN_M = 240;
export const SIDE_SPUR_MAX_SPAN_M = 360;
export const SIDE_SPUR_MIN_ISLAND_GAP_M = 6.0;
export const SIDE_SPUR_OVERLAP_CORE_PAD_M = 2.0;
export const SIDE_SPUR_RELIEF_MIN_START_M = 28.0;
export const SIDE_SPUR_RELIEF_RAMP_M = 20.0;
export const SIDE_SPUR_MAX_CURVATURE_RATIO = 0.385;
export const SIDE_SPUR_MAX_YAW_RAD = degToRad(58);
export const SIDE_SPUR_MIN_PITCH_RAD = -degToRad(38);
export const SIDE_SPUR_MAX_PITCH_RAD = -degToRad(5);
export const SIDE_SPUR_MAX_RETRIES = 4;
export const SIDE_SPUR_RETRY_SCALE = 0.9;
const SIDE_SPUR_SAMPLE_COUNT = 320;
const SIDE_SPUR_POWDER_GULLY_DEPTH_M = 2.5;

export interface HalfpipeFramingOut {
  floorHalfW: number;
  pipeOuterX: number;
  wallRun: number;
  hWall: number;
  copingInnerX: number;
  copingOuterX: number;
}

export function createHalfpipeFramingOut(): HalfpipeFramingOut {
  return {
    floorHalfW: HALFPIPE_FLOOR_HALF_W_M,
    pipeOuterX: HALFPIPE_MAX_OUTER_X_M,
    wallRun: HALFPIPE_REF_WALL_RUN_M,
    hWall: HALFPIPE_REF_WALL_HEIGHT_M,
    copingInnerX: HALFPIPE_MAX_OUTER_X_M - 0.85,
    copingOuterX: HALFPIPE_MAX_OUTER_X_M + 1.35,
  };
}

/**
 * Computes unified 21.6 m U-bowl superpipe lateral framing for a trail half-width `hw`,
 * gracefully adapting narrower corridors while keeping wall transitions smooth.
 * Pass a preallocated `out` scratch in hot paths for zero heap allocations.
 */
export function computeHalfpipeFraming(
  hw: number,
  out: HalfpipeFramingOut = createHalfpipeFramingOut(),
): HalfpipeFramingOut {
  const pipeOuterX = Math.min(hw - 0.6, HALFPIPE_MAX_OUTER_X_M);
  const floorHalfW = Math.min(HALFPIPE_FLOOR_HALF_W_M, Math.max(1.6, pipeOuterX - 5.2));
  const wallRun = clamp(pipeOuterX - floorHalfW, 5.2, HALFPIPE_REF_WALL_RUN_M);
  const hWall = HALFPIPE_REF_WALL_HEIGHT_M * (wallRun / HALFPIPE_REF_WALL_RUN_M);
  out.floorHalfW = floorHalfW;
  out.pipeOuterX = pipeOuterX;
  out.wallRun = wallRun;
  out.hWall = hWall;
  out.copingInnerX = pipeOuterX - 0.85;
  out.copingOuterX = Math.min(hw - 0.15, pipeOuterX + 1.35);
  return out;
}

export interface HalfpipeCadenceOut {
  stationCount: number;
  firstStationS: number;
  stationStepS: number;
}

export function createHalfpipeCadenceOut(): HalfpipeCadenceOut {
  return {
    stationCount: 0,
    firstStationS: 0,
    stationStepS: HALFPIPE_WEAVE_HALF_PERIOD_M,
  };
}

/**
 * Computes the unified alternating wall-arc station cadence (`arcCenterS = firstStationS + i * stationStepS`,
 * `wallSign = (i & 1) === 0 ? 1 : -1`) shared by `TrailSegment.generateSafeXs` and
 * `LayoutEngine.populateHalfpipeFeatures` so gifts, tilted wall gates, boulders, bears, and `safeX`
 * stay strictly phase-locked with clean crossover midpoints.
 */
export function computeHalfpipeCadence(
  featureStartS: number,
  featureEndS: number,
  rampM: number,
  isSideSpur: boolean,
  out: HalfpipeCadenceOut = createHalfpipeCadenceOut(),
): HalfpipeCadenceOut {
  const fullStartS = featureStartS + rampM;
  const fullEndS = featureEndS - rampM;
  const fullSpan = fullEndS - fullStartS;
  if (fullSpan <= 12) {
    out.stationCount = 0;
    out.firstStationS = fullStartS;
    out.stationStepS = HALFPIPE_WEAVE_HALF_PERIOD_M;
    return out;
  }

  const pad = isSideSpur ? 6 : 14;
  const minS = fullStartS + pad;
  const maxS = fullEndS - pad;
  const usableSpan = maxS - minS;

  if (usableSpan < 40) {
    out.stationCount = 1;
    out.firstStationS = 0.5 * (fullStartS + fullEndS);
    out.stationStepS = HALFPIPE_WEAVE_HALF_PERIOD_M;
    return out;
  }

  const targetStep = HALFPIPE_WEAVE_HALF_PERIOD_M;
  const minStep = 53.5;
  const count = Math.max(2, Math.floor(usableSpan / minStep) + 1);
  const step = (count - 1) * targetStep <= usableSpan ? targetStep : usableSpan / (count - 1);
  const totalArcSpan = (count - 1) * step;
  out.stationCount = count;
  out.firstStationS = 0.5 * (minS + maxS) - 0.5 * totalArcSpan;
  out.stationStepS = step;
  return out;
}

export interface SpurPeelOffRangeOut {
  entryPeelS: number;
  entryPeelParentS: number;
  entryPeelParentHw: number;
  exitRejoinS: number;
  exitRejoinParentS: number;
  exitRejoinParentHw: number;
}

export function createSpurPeelOffRangeOut(): SpurPeelOffRangeOut {
  return {
    entryPeelS: 0,
    entryPeelParentS: 0,
    entryPeelParentHw: 14.0,
    exitRejoinS: 0,
    exitRejoinParentS: 0,
    exitRejoinParentHw: 14.0,
  };
}

const SPUR_PEEL_OVERLAP_SCRATCH = {
  parentS: 0.5,
  parentD: 0.5,
  parentHw: 14.0,
  spurHw: 8.0,
};

/**
 * Finds the entry peel-off (`entryPeelS`) and exit rejoin (`exitRejoinS`) arc-lengths along a
 * convergent `SideSpur` where its centerline clears the inner main-trail core
 * (`|parentD| >= max(4.0, parentHw - 3.5)`), together with the corresponding parent arc-lengths
 * and half-widths. Pass a preallocated `out` scratch in hot paths for zero heap allocations.
 */
export function findSpurPeelOffRange(
  spur: TrailSpine,
  out: SpurPeelOffRangeOut = createSpurPeelOffRangeOut(),
): SpurPeelOffRangeOut {
  const overlap = SPUR_PEEL_OVERLAP_SCRATCH;
  const len = spur.length;
  const entryMaxS = len * 0.45;
  let entryFound = false;
  let entryPeelS = Math.min(14, len * 0.15);
  let entryPeelParentS = spur.parentStartS;
  let entryPeelParentHw = 14.0;

  for (let s = 0; s <= entryMaxS; s += 1.0) {
    if (!spur.sampleOverlapInfo(s, overlap)) {
      break;
    }
    if (Math.abs(overlap.parentD) >= Math.max(4.0, overlap.parentHw - 3.5)) {
      entryPeelS = s;
      entryPeelParentS = overlap.parentS;
      entryPeelParentHw = overlap.parentHw;
      entryFound = true;
      break;
    }
  }
  if (!entryFound && spur.sampleOverlapInfo(entryPeelS, overlap)) {
    entryPeelParentS = overlap.parentS;
    entryPeelParentHw = overlap.parentHw;
  }

  const exitMinS = len * 0.55;
  let exitFound = false;
  let exitRejoinS = Math.max(entryPeelS + 20, len - 16);
  let exitRejoinParentS = spur.parentEndS;
  let exitRejoinParentHw = 14.0;

  for (let s = len; s >= exitMinS; s -= 1.0) {
    if (!spur.sampleOverlapInfo(s, overlap)) {
      break;
    }
    if (Math.abs(overlap.parentD) >= Math.max(4.0, overlap.parentHw - 3.5)) {
      exitRejoinS = s;
      exitRejoinParentS = overlap.parentS;
      exitRejoinParentHw = overlap.parentHw;
      exitFound = true;
      break;
    }
  }
  if (!exitFound && spur.sampleOverlapInfo(exitRejoinS, overlap)) {
    exitRejoinParentS = overlap.parentS;
    exitRejoinParentHw = overlap.parentHw;
  }

  out.entryPeelS = entryPeelS;
  out.entryPeelParentS = entryPeelParentS;
  out.entryPeelParentHw = entryPeelParentHw;
  out.exitRejoinS = exitRejoinS;
  out.exitRejoinParentS = exitRejoinParentS;
  out.exitRejoinParentHw = exitRejoinParentHw;
  return out;
}

export interface SpurSeparatedRangeOut {
  startS: number;
  endS: number;
  valid: boolean;
}

export function createSpurSeparatedRangeOut(): SpurSeparatedRangeOut {
  return {
    startS: 0,
    endS: 0,
    valid: false,
  };
}

const SPUR_SEP_OVERLAP_SCRATCH = {
  parentS: 0.5,
  parentD: 0.5,
  parentHw: 14.0,
  spurHw: 8.0,
};

/**
 * Finds the contiguous arc-length range `[startS, endS]` along a convergent `SideSpur`
 * where its playable corridor is separated from the parent corridor by at least `minGapM`.
 * Pass a preallocated `out` scratch in hot paths for zero heap allocations.
 */
export function findSpurSeparatedRange(
  spur: TrailSpine,
  minGapM = 1.5,
  out: SpurSeparatedRangeOut = createSpurSeparatedRangeOut(),
): SpurSeparatedRangeOut {
  const scratch = SPUR_SEP_OVERLAP_SCRATCH;
  const len = spur.length;
  let found = false;
  let startS = 0;
  let endS = 0;

  for (let s = 0; s <= len; s += 1.0) {
    if (!spur.sampleOverlapInfo(s, scratch)) {
      if (s === 0) {
        const fbStart = spur.spurReliefStartS + 10;
        const fbEnd = spur.spurReliefEndS - 10;
        out.startS = fbStart;
        out.endS = fbEnd;
        out.valid = fbEnd > fbStart;
        return out;
      }
      break;
    }
    const gap = Math.abs(scratch.parentD) - scratch.parentHw - scratch.spurHw;
    if (gap >= minGapM) {
      if (!found) {
        found = true;
        startS = s;
      }
      endS = s;
    }
  }

  out.startS = startS;
  out.endS = endS;
  out.valid = found && endS > startS;
  return out;
}

export interface SideSpurWeavePathOut {
  startS: number;
  endS: number;
  halfPeriodM: number;
  phaseOriginS: number;
  startSign: -1 | 1;
  amplitudeFrac: number;
}

export function createSideSpurWeavePathOut(): SideSpurWeavePathOut {
  return {
    startS: 0,
    endS: 0,
    halfPeriodM: 46,
    phaseOriginS: 0,
    startSign: 1,
    amplitudeFrac: 0.7,
  };
}

const SPUR_WEAVE_PEEL_SCRATCH: SpurPeelOffRangeOut = createSpurPeelOffRangeOut();
const SPUR_WEAVE_SEP_SCRATCH: SpurSeparatedRangeOut = createSpurSeparatedRangeOut();

/**
 * Computes the deterministic, isolated weaving path shared between `TrailSegment`'s `safeX`
 * spline and `LayoutEngine.bakeSideSpur`'s left/right present placements.
 * Pass a preallocated `out` scratch in hot paths for zero heap allocations.
 */
export function computeSideSpurWeavePath(
  spur: TrailSpine,
  out: SideSpurWeavePathOut = createSideSpurWeavePathOut(),
): SideSpurWeavePathOut {
  const rng = new SeededRng(spur.seed).fork('spur_weave');
  const peel = findSpurPeelOffRange(spur, SPUR_WEAVE_PEEL_SCRATCH);
  const sep = findSpurSeparatedRange(spur, 1.5, SPUR_WEAVE_SEP_SCRATCH);

  const startS = Math.max(14, Math.min(spur.length - 36, peel.entryPeelS + 4));
  const endS = Math.max(startS + 20, Math.min(spur.length - 16, peel.exitRejoinS - 6));
  const sepSpan = sep.valid ? sep.endS - sep.startS : Math.max(40, endS - startS);

  const maxHalfPeriod = Math.min(54, Math.max(34, sepSpan * 0.48));
  const minHalfPeriod = Math.max(30, Math.min(maxHalfPeriod, 44));
  const halfPeriodM =
    maxHalfPeriod > minHalfPeriod ? rng.nextRange(minHalfPeriod, maxHalfPeriod) : maxHalfPeriod;

  out.startS = startS;
  out.endS = endS;
  out.halfPeriodM = halfPeriodM;
  out.startSign = rng.nextBool(0.5) ? 1 : -1;
  out.phaseOriginS = startS - rng.nextRange(0, halfPeriodM * 0.65);
  out.amplitudeFrac = rng.nextRange(0.64, 0.72);
  return out;
}

/**
 * Evaluates the lateral weaving centerline offset (meters) at arc-length `s` and spur half-width `hw`.
 */
export function evaluateSideSpurWeaveX(
  path: Readonly<SideSpurWeavePathOut>,
  s: number,
  hw: number,
  isHalfpipe = false,
): number {
  const phase = ((s - path.phaseOriginS) / path.halfPeriodM) * Math.PI;
  if (isHalfpipe) {
    const framing = computeHalfpipeFraming(hw, HALFPIPE_WEAVE_FRAMING_SCRATCH);
    const rawX = path.startSign * Math.sin(phase) * (path.amplitudeFrac * framing.pipeOuterX);
    const edgeLimit = Math.max(framing.floorHalfW + 1.0, framing.pipeOuterX - 1.35);
    return clamp(rawX, -edgeLimit, edgeLimit);
  }
  const rawX = path.startSign * Math.sin(phase) * (path.amplitudeFrac * hw);
  const edgeLimit = Math.max(hw / 3 + 0.5, hw - 1.35);
  return clamp(rawX, -edgeLimit, edgeLimit);
}

/**
 * Returns the lateral third lane (`-1` left, `0` center, `+1` right) at quarter-period station `stationIdx`
 * (`s = path.phaseOriginS + stationIdx * (path.halfPeriodM * 0.5)`).
 */
export function getSideSpurWeaveStationLane(
  path: Readonly<SideSpurWeavePathOut>,
  stationIdx: number,
): -1 | 0 | 1 {
  const mod = ((stationIdx % 4) + 4) % 4;
  if (mod === 0 || mod === 2) return 0;
  if (mod === 1) return path.startSign;
  return path.startSign === 1 ? -1 : 1;
}

export interface HalfpipeWeavePathOut {
  startS: number;
  endS: number;
  fullStartS: number;
  fullEndS: number;
  halfPeriodM: number;
  quarterPeriodM: number;
  firstStationS: number;
  phaseOriginS: number;
  startSign: -1 | 1;
  startsOnWall: boolean;
  amplitudeFrac: number;
}

export function createHalfpipeWeavePathOut(): HalfpipeWeavePathOut {
  return {
    startS: 0,
    endS: 0,
    fullStartS: 0,
    fullEndS: 0,
    halfPeriodM: 48,
    quarterPeriodM: 24,
    firstStationS: 0,
    phaseOriginS: 0,
    startSign: 1,
    startsOnWall: false,
    amplitudeFrac: 0.68,
  };
}

const HALFPIPE_WEAVE_FRAMING_SCRATCH: HalfpipeFramingOut = createHalfpipeFramingOut();

/**
 * Computes the deterministic, isolated weaving path shared between `TrailSegment`'s `safeX`
 * spline and `LayoutEngine.populateHalfpipeFeatures` for ordinary (non-spur) halfpipes.
 * Pass a preallocated `out` scratch in hot paths for zero heap allocations.
 */
export function computeHalfpipeWeavePath(
  spine: TrailSpine,
  out: HalfpipeWeavePathOut = createHalfpipeWeavePathOut(),
): HalfpipeWeavePathOut {
  const rng = new SeededRng(spine.seed).fork('halfpipe_weave');
  const rampM = spine.getHalfpipeEnvelopeRampM();
  const fullStartS = spine.featureStartS + rampM;
  const fullEndS = spine.featureEndS - rampM;
  const startS = Math.min(fullEndS, spine.featureStartS + 10);
  const endS = Math.max(startS, spine.featureEndS - 10);
  const fullSpan = Math.max(24, fullEndS - fullStartS);
  const maxHalfPeriod = Math.min(52, Math.max(32, fullSpan / 1.65));
  const minHalfPeriod = Math.min(maxHalfPeriod, 44);
  const halfPeriodM =
    maxHalfPeriod > minHalfPeriod ? rng.nextRange(minHalfPeriod, maxHalfPeriod) : maxHalfPeriod;
  const quarterPeriodM = halfPeriodM * 0.5;
  const midS = 0.5 * (fullStartS + fullEndS);
  const startSign: -1 | 1 = rng.nextBool(0.5) ? 1 : -1;
  const startsOnWall = rng.nextBool(0.5);
  const maxJitter = Math.max(0, Math.min(2.5, (fullSpan - 3 * quarterPeriodM) * 0.4));
  const firstStationS =
    midS - 1.5 * quarterPeriodM + (maxJitter > 0 ? rng.nextRange(-maxJitter, maxJitter) : 0);
  const phaseOriginS = startsOnWall ? firstStationS - quarterPeriodM : firstStationS;
  const amplitudeFrac = rng.nextRange(0.64, 0.72);

  out.startS = startS;
  out.endS = endS;
  out.fullStartS = fullStartS;
  out.fullEndS = fullEndS;
  out.halfPeriodM = halfPeriodM;
  out.quarterPeriodM = quarterPeriodM;
  out.firstStationS = firstStationS;
  out.phaseOriginS = phaseOriginS;
  out.startSign = startSign;
  out.startsOnWall = startsOnWall;
  out.amplitudeFrac = amplitudeFrac;
  return out;
}

/**
 * Evaluates the lateral weaving offset (meters) across an ordinary halfpipe bowl at arc-length `s`.
 */
export function evaluateHalfpipeWeaveX(
  path: Readonly<HalfpipeWeavePathOut>,
  s: number,
  hw: number,
): number {
  const framing = computeHalfpipeFraming(hw, HALFPIPE_WEAVE_FRAMING_SCRATCH);
  const phase = ((s - path.phaseOriginS) / path.halfPeriodM) * Math.PI;
  const rawX = path.startSign * Math.sin(phase) * (path.amplitudeFrac * framing.pipeOuterX);
  const edgeLimit = Math.max(framing.floorHalfW + 1.0, framing.pipeOuterX - 1.35);
  return clamp(rawX, -edgeLimit, edgeLimit);
}

/**
 * Returns the lateral third lane (`-1` left, `0` center, `+1` right) at quarter-period station `stationIdx`.
 */
export function getHalfpipeWeaveStationLane(
  path: Readonly<HalfpipeWeavePathOut>,
  stationIdx: number,
): -1 | 0 | 1 {
  const quarterIdx = (path.startsOnWall ? 1 : 0) + stationIdx;
  const mod = ((quarterIdx % 4) + 4) % 4;
  if (mod === 0 || mod === 2) return 0;
  if (mod === 1) return path.startSign;
  return (path.startSign === 1 ? -1 : 1);
}
const SAFE_CURVATURE_RATIO = 0.395;
const COARSE_STRIDE = 8;
const AVOID_EVAL_STEP_M = 6;
const SIBLING_TARGET_CLEARANCE_M = 58;
const COUSIN_TARGET_CLEARANCE_M = 58;
const AVOID_LOOKAHEAD_M = 48;
const RIEMANN_KERNEL_NORM = 35 / 32;

// Broad downhill fall-line cone constraints (|yaw| <= 60 deg mid-segment, fork seams <= 45 deg < 48 deg limit)
const SOFT_OUTWARD_YAW_RAD = degToRad(48);
const HARD_OUTWARD_YAW_RAD = degToRad(57);
const RESTORE_START_YAW_RAD = degToRad(50);
const RESTORE_FULL_YAW_RAD = degToRad(58.5);
const FORK_PULL_WINDOW_M = 85;
const FORK_OUTWARD_START_RAD = degToRad(38);
const FORK_OUTWARD_ZERO_RAD = degToRad(46);
const FORK_RESTORE_START_RAD = degToRad(40);
const FORK_RESTORE_FULL_RAD = degToRad(47.5);
const TIGHT_TURN_YAW_LIMIT_RAD = degToRad(51);
const TIGHT_TURN_MIN_RAMP_M = 20.0;
const TIGHT_TURN_MIN_PULSE_LEN_M = 42.0;
const TIGHT_TURN_SIDE_SPUR_MAX_K = 0.0075;
const TIGHT_TURN_MAX_INWARD_DRIFT_M = 28.0;
const TIGHT_TURN_MOTIF_ORDER: readonly TightTurnMotifKind[] = [
  'sCurveChain',
  'sharpCorner',
  'compoundSwitchback',
  'sweeping',
];
const TIGHT_PEAK_YAWS = new Float64Array(6);
const TIGHT_PULSE_LENS = new Float64Array(7);
const DEG_TO_RAD = Math.PI / 180;
const TWO_PI = Math.PI * 2;
const THREE_PI = Math.PI * 3;

function wrapAngleFast(rad: number): number {
  if (rad >= -Math.PI && rad < Math.PI) return rad;
  if (rad >= Math.PI && rad < THREE_PI) return rad - TWO_PI;
  if (rad >= -THREE_PI && rad < -Math.PI) return rad + TWO_PI;
  return wrapAngle(rad);
}

interface AvoidRepelOut {
  pushK: number;
  dampPos: number;
  dampNeg: number;
  urgentSign: number;
  urgentStrength: number;
  pitchBiasRad: number;
}

// Module-private zero-alloc build context hoisted out of TrailSpine constructor so V8 TurboFan
// compiles & inlines the RK2 LUT integration helpers once instead of creating closures per spine.
// Float fields start non-integer (0.5/1.5) so V8 allocates a stable Double-field Map on first use.
const SPINE_BUILD_CTX = {
  isGoalStage: false,
  isLevelEntry: false,
  isForkChild: false,
  hasFork: false,
  length: 0.5,
  skirtWidth: 0.5,
  startHalfWidth: 0.5,
  baseHalfWidth: 0.5,
  endHalfWidthValue: 0.5,
  hasDivider: false,
  dividerStartS: 0.5,
  dividerEndS: 0.5,
  dividerMaxHalfWidth: 0.5,
  pinchCount: 0,
  pinchStartS: new Float64Array(2),
  pinchEndS: new Float64Array(2),
  pinchRampM: new Float64Array(2),
  pinchTargetHw: new Float64Array(2),
  sepSign: 0,
  midBranchYawRad: 0.5,
  exitBranchYawRad: 0.5,
  leadsToGoalStage: false,
  seamWorldX: 0.5,
  seamWorldZ: 0.5,
  seamYawRad: 0.5,
  clampedBisectorRad: 0.5,
  clampedBisectorRightX: 1.5,
  clampedBisectorRightZ: 0.5,
  divEndS: 0.5,
  lobeCount: 0,
  lobeCenterS: new Float64Array(4),
  lobeInvSigma: new Float64Array(4),
  lobeAmp: new Float64Array(4),
  lobeKByHalfStep: new Float64Array(2048),
  hasTightTurns: false,
  pinchCurvatureDamp: 0.65,
  tightYawByHalfStep: new Float64Array(2048),
  tightKByHalfStep: new Float64Array(2048),
  tightEnvByHalfStep: new Float64Array(2048),
  forceCurveOverride: false,
  startPitchRad: 0.5,
  endPitchTargetRad: 0.5,
  basePitchDeg: 0.5,
  basePitchRad: 0.5,
  entryCruisePitchRad: 0.5,
  pitchSwingDeg: 0.5,
  rollerFreqTwoPi: 0.5,
  pitchPhaseA: 0.5,
  pitchPhaseB: 0.5,
  pitchPhaseC: 0.5,
  startPosX: 0.5,
  startPosY: 0.5,
  startPosZ: 0.5,
  startYawRad: 0.5,
  bankFactor20: 0.5,
  maxTwinPushAbsRad: 0.5,
  maxCousinPushLeftRad: 0.5,
  maxCousinPushRightRad: 0.5,
  avoidSpines: [] as TrailSpine[],
  avoidCount: 0,
  avoidInitSideSign: new Int8Array(64),
  avoidIsTwin: new Uint8Array(64),
  outMinX: 0.5,
  outMaxX: 0.5,
  outMinZ: 0.5,
  outMaxZ: 0.5,
  outMaxHalfWidth: 0.5,
  hasStraightFeatureSpan: false,
  straightSpanStartS: 0.5,
  straightSpanEndS: 0.5,
};
type SpineBuildContext = typeof SPINE_BUILD_CTX;

const BUILD_AVOID_PROJ_SCRATCH: SpineProjectionOut = createSpineProjectionOut();
const BUILD_AVOID_LOOK_PROJ_SCRATCH: SpineProjectionOut = createSpineProjectionOut();
const EDGE_RANGE_PROJ_SCRATCH: SpineProjectionOut = createSpineProjectionOut();
const BUILD_AVOID_REPEL_SCRATCH: AvoidRepelOut = {
  pushK: 0.5,
  dampPos: 0.5,
  dampNeg: 0.5,
  urgentSign: 0,
  urgentStrength: 0.5,
  pitchBiasRad: 0.5,
};

function evalSpineDividerHalfWidth(ctx: SpineBuildContext, s: number): number {
  if (!ctx.hasDivider || s <= ctx.dividerStartS || s >= ctx.dividerEndS) return 0;
  const rampLen = 22;
  const rampIn = smoothstep(ctx.dividerStartS, ctx.dividerStartS + rampLen, s);
  const rampOut = 1 - smoothstep(ctx.dividerEndS - rampLen, ctx.dividerEndS, s);
  return ctx.dividerMaxHalfWidth * rampIn * rampOut;
}

function evalSpineNarrowPinch(ctx: SpineBuildContext, s: number, hw: number): number {
  const count = ctx.pinchCount;
  if (count === 0) return hw;
  for (let i = 0; i < count; i++) {
    const startS = ctx.pinchStartS[i]!;
    const endS = ctx.pinchEndS[i]!;
    if (s <= startS || s >= endS) continue;
    const ramp = Math.min(ctx.pinchRampM[i]!, 0.45 * (endS - startS));
    const env =
      smootherstep(startS, startS + ramp, s) * (1 - smootherstep(endS - ramp, endS, s));
    const target = ctx.pinchTargetHw[i]!;
    if (target < hw) {
      hw = lerp(hw, target, env);
    }
  }
  return hw;
}

function evalSpineNarrowPinchEnv(ctx: SpineBuildContext, s: number): number {
  const count = ctx.pinchCount;
  if (count === 0) return 0;
  let maxEnv = 0;
  for (let i = 0; i < count; i++) {
    const startS = ctx.pinchStartS[i]!;
    const endS = ctx.pinchEndS[i]!;
    if (s <= startS || s >= endS) continue;
    const ramp = Math.min(ctx.pinchRampM[i]!, 0.45 * (endS - startS));
    const env =
      smootherstep(startS, startS + ramp, s) * (1 - smootherstep(endS - ramp, endS, s));
    if (env > maxEnv) maxEnv = env;
  }
  return maxEnv;
}

function evalSpineHalfWidth(ctx: SpineBuildContext, s: number): number {
  if (ctx.isGoalStage) {
    return lerp(
      ctx.startHalfWidth,
      GOAL_STAGE_HALF_WIDTH_M,
      smootherstep(0, GOAL_WIDEN_RAMP_M, s),
    );
  }
  let hw = ctx.baseHalfWidth;
  if (ctx.isLevelEntry) {
    hw = lerp(ctx.startHalfWidth, ctx.baseHalfWidth, smootherstep(55, 145, s));
  } else if (ctx.isForkChild) {
    hw = lerp(ctx.startHalfWidth, ctx.baseHalfWidth, smoothstep(0, 38, s));
  } else if (s < 28) {
    hw = lerp(ctx.startHalfWidth, ctx.baseHalfWidth, smoothstep(0, 28, s));
  }
  hw += evalSpineDividerHalfWidth(ctx, s);
  hw = evalSpineNarrowPinch(ctx, s, hw);
  if (ctx.hasFork) {
    if (s > ctx.length - 75) {
      const widen = smoothstep(ctx.length - 75, ctx.length - 8, s);
      hw = lerp(hw, ctx.endHalfWidthValue, widen);
    }
  } else if (s > ctx.length - 48) {
    const endBlend = smoothstep(ctx.length - 48, ctx.length - 4, s);
    hw = lerp(hw, ctx.endHalfWidthValue, endBlend);
  }
  return hw;
}

function evalSpinePitchFromWave(
  ctx: SpineBuildContext,
  s: number,
  wave: number,
  pitchBiasRad: number,
): number {
  let effectiveWave = wave;
  let effectivePitchBias = pitchBiasRad;
  if (ctx.hasStraightFeatureSpan) {
    const flatNotch =
      smootherstep(ctx.straightSpanStartS - 16, ctx.straightSpanStartS - 4, s) *
      (1 - smootherstep(ctx.straightSpanEndS + 4, ctx.straightSpanEndS + 16, s));
    effectiveWave *= 1 - flatNotch;
    effectivePitchBias *= 1 - flatNotch;
  }
  const rawPitchRad = -clamp(ctx.basePitchDeg + ctx.pitchSwingDeg * effectiveWave, 4, 41) * DEG_TO_RAD;
  // G1: Delayed fork pitch divergence over smootherstep(18, 56, s) for smooth V-wedge slope
  const startBlend = ctx.isForkChild ? smootherstep(18, 56, s) : smoothstep(0, 22, s);
  const endBlend = smoothstep(ctx.length - 26, ctx.length - 2, s);
  let p = lerp(ctx.startPitchRad, rawPitchRad, startBlend);
  p = lerp(p, ctx.endPitchTargetRad, endBlend);
  // Apply smooth mountain-coherent neighbor elevation bias strictly after G1 lock (s > 18m)
  p += effectivePitchBias * startBlend;
  return clamp(p, -degToRad(40), -degToRad(4.5));
}

const PITCH_WAVE_FREQ_B = 1.65;
const PITCH_WAVE_FREQ_C = 2.15;
const PITCH_WAVE_WEIGHT_A = 0.62;
const PITCH_WAVE_WEIGHT_B = 0.28;
const PITCH_WAVE_WEIGHT_C = 0.10;

function evalSpinePitch(ctx: SpineBuildContext, s: number, pitchBiasRad: number): number {
  if (ctx.isGoalStage) {
    const blend = smootherstep(0, GOAL_WIDEN_RAMP_M, s);
    return clamp(lerp(ctx.startPitchRad, -degToRad(1.0), blend), -degToRad(40), -degToRad(0.8));
  }
  if (ctx.isLevelEntry) {
    const startBlend = smootherstep(0, 28, s);
    const endBlend = smootherstep(ctx.length - 38, ctx.length - 2, s);
    let entryPitch = lerp(ctx.startPitchRad, ctx.entryCruisePitchRad, startBlend);
    entryPitch = lerp(entryPitch, ctx.endPitchTargetRad, endBlend);
    entryPitch += pitchBiasRad * smootherstep(18, 56, s);
    return clamp(entryPitch, -degToRad(40), -degToRad(0.8));
  }
  const phase = s * ctx.rollerFreqTwoPi;
  const wave =
    Math.sin(phase + ctx.pitchPhaseA) * PITCH_WAVE_WEIGHT_A +
    Math.sin(phase * PITCH_WAVE_FREQ_B + ctx.pitchPhaseB) * PITCH_WAVE_WEIGHT_B +
    Math.sin(phase * PITCH_WAVE_FREQ_C + ctx.pitchPhaseC) * PITCH_WAVE_WEIGHT_C;
  return evalSpinePitchFromWave(ctx, s, wave, pitchBiasRad);
}

function evalSpineRawLobeKFallback(ctx: SpineBuildContext, s: number): number {
  let rawLobeK = 0;
  for (let li = 0; li < ctx.lobeCount; li++) {
    const d = (s - ctx.lobeCenterS[li]!) * ctx.lobeInvSigma[li]!;
    if (d > -4.5 && d < 4.5) rawLobeK += ctx.lobeAmp[li]! * Math.exp(-0.5 * d * d);
  }
  return rawLobeK;
}

function fillSpineLobeTable(ctx: SpineBuildContext, halfSteps: number, stepHalfM: number): void {
  const out = ctx.lobeKByHalfStep;
  for (let k = 0; k < halfSteps; k++) {
    out[k] = 0;
  }
  const lc = ctx.lobeCount;
  const lCenter = ctx.lobeCenterS;
  const lInvSig = ctx.lobeInvSigma;
  const lAmp = ctx.lobeAmp;
  const invStep = 1 / stepHalfM;
  for (let i = 0; i < lc; i++) {
    const centerS = lCenter[i]!;
    const invSig = lInvSig[i]!;
    const amp = lAmp[i]!;
    const spanS = 4.5 / invSig;
    let k0 = Math.ceil((centerS - spanS) * invStep);
    let k1 = Math.floor((centerS + spanS) * invStep);
    if (k0 < 0) k0 = 0;
    if (k1 >= halfSteps) k1 = halfSteps - 1;
    if (k0 > k1) continue;
    const h = stepHalfM * invSig;
    const d0 = (k0 * stepHalfM - centerS) * invSig;
    let e = Math.exp(-0.5 * d0 * d0);
    let r = Math.exp(-d0 * h - 0.5 * h * h);
    const rr = Math.exp(-h * h);
    for (let k = k0; k <= k1; k++) {
      out[k] = out[k]! + amp * e;
      e *= r;
      r *= rr;
    }
  }
}

function computeSmoothPulseLen(absDeltaYawRad: number, kPeak: number): number {
  const lEff = absDeltaYawRad / Math.max(1e-5, kPeak);
  return Math.max(TIGHT_TURN_MIN_PULSE_LEN_M, lEff / 0.75, lEff + TIGHT_TURN_MIN_RAMP_M);
}

function computeSmoothPulseRampFrac(len: number, absDeltaYawRad: number, kPeak: number): number {
  const lEff = absDeltaYawRad / Math.max(1e-5, kPeak);
  return clamp(Math.max(0.25, TIGHT_TURN_MIN_RAMP_M / len, (len - lEff) / len), 0.25, 0.48);
}

/**
 * Adds a C2 smootherstep-ramped flat-top curvature pulse over [s0, s1] into ctx's
 * half-step tight-turn tables with exact analytical yaw integral `deltaYawRad`.
 */
function appendSmoothTurnPulse(
  ctx: SpineBuildContext,
  halfSteps: number,
  stepHalfM: number,
  s0: number,
  s1: number,
  rampFrac: number,
  deltaYawRad: number,
): void {
  const len = s1 - s0;
  const absDelta = Math.abs(deltaYawRad);
  if (len <= 1e-4 || absDelta <= 1e-6) return;
  const r = clamp(rampFrac, 0.25, 0.48);
  const invOneMinusR = 1 / (1 - r);
  const kPeak = deltaYawRad * invOneMinusR / len;
  const yawArr = ctx.tightYawByHalfStep;
  const kArr = ctx.tightKByHalfStep;
  const invStep = 1 / stepHalfM;
  let m0 = Math.floor(s0 * invStep);
  if (m0 < 0) m0 = 0;
  let m1 = Math.ceil(s1 * invStep);
  if (m1 >= halfSteps) m1 = halfSteps - 1;
  for (let m = m0; m <= m1; m++) {
    const s = m * stepHalfM;
    if (s <= s0) continue;
    if (s >= s1) {
      yawArr[m] = yawArr[m]! + deltaYawRad;
      continue;
    }
    const u = (s - s0) / len;
    let p: number;
    let integral: number;
    if (u < r) {
      const t = u / r;
      p = smootherstep(0, 1, t);
      const t2 = t * t;
      integral = r * (t2 * t2 * (t2 - 3 * t + 2.5));
    } else if (u <= 1 - r) {
      p = 1;
      integral = u - 0.5 * r;
    } else {
      const t = (u - (1 - r)) / r;
      p = 1 - smootherstep(0, 1, t);
      const t2 = t * t;
      integral = (1 - 1.5 * r) + r * (t - t2 * t2 * (t2 - 3 * t + 2.5));
    }
    kArr[m] = kArr[m]! + kPeak * p;
    yawArr[m] = yawArr[m]! + deltaYawRad * (integral * invOneMinusR);
  }
  for (let m = m1 + 1; m < halfSteps; m++) {
    yawArr[m] = yawArr[m]! + deltaYawRad;
  }
}

function emitSCurveTrain(
  ctx: SpineBuildContext,
  halfSteps: number,
  stepHalfM: number,
  winStart: number,
  winEnd: number,
  peakCountRaw: number,
  firstSign: number,
  posMaxRad: number,
  negMaxRad: number,
  kPeak: number,
  rng: SeededRng,
): void {
  const avail = winEnd - winStart;
  const minPeakCount = peakCountRaw >= 3 && avail >= 240 ? 3 : 2;
  let peakCount = clamp(peakCountRaw, minPeakCount, 5);
  while (peakCount > minPeakCount && (peakCount + 1) * TIGHT_TURN_MIN_PULSE_LEN_M > avail) {
    peakCount--;
  }
  if ((peakCount + 1) * TIGHT_TURN_MIN_PULSE_LEN_M > avail) return;

  const fillPeaks = (count: number): void => {
    const isOdd = count % 2 === 1;
    for (let i = 0; i < count; i++) {
      const sign = i % 2 === 0 ? firstSign : -firstSign;
      const isOuter = isOdd && (i === 0 || i === count - 1);
      const edgeWeight = isOuter ? 0.84 : 1.0;
      const jitter = rng.nextRange(0.90, 1.0);
      const cap = sign > 0 ? posMaxRad : negMaxRad;
      TIGHT_PEAK_YAWS[i] = sign * cap * edgeWeight * jitter;
    }
  };

  const evalTotalLen = (count: number, sc: number): number => {
    let sum = 0;
    let prev = 0;
    for (let i = 0; i <= count; i++) {
      const next = i < count ? TIGHT_PEAK_YAWS[i]! * sc : 0;
      const len = computeSmoothPulseLen(Math.abs(next - prev), kPeak);
      TIGHT_PULSE_LENS[i] = len;
      sum += len;
      prev = next;
    }
    return sum;
  };

  let scale = 1.0;
  let totalLen = 0;
  for (;;) {
    fillPeaks(peakCount);
    const fullLen = evalTotalLen(peakCount, 1.0);
    if (fullLen <= avail) {
      scale = 1.0;
      totalLen = fullLen;
      break;
    }
    if (peakCount > minPeakCount && evalTotalLen(peakCount, 0.82) > avail) {
      peakCount--;
      continue;
    }
    let lo = 0;
    let hi = 1;
    for (let iter = 0; iter < 14; iter++) {
      const mid = 0.5 * (lo + hi);
      if (evalTotalLen(peakCount, mid) <= avail) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    scale = lo;
    totalLen = evalTotalLen(peakCount, scale);
    break;
  }
  if (totalLen > avail) return;

  const slack = avail - totalLen;
  const maxJitter = Math.min(12, slack * 0.35);
  let cursor = winStart + 0.5 * slack + (maxJitter > 0 ? rng.nextRange(-maxJitter, maxJitter) : 0);
  let prev = 0;
  for (let i = 0; i <= peakCount; i++) {
    const next = i < peakCount ? TIGHT_PEAK_YAWS[i]! * scale : 0;
    const delta = next - prev;
    const len = TIGHT_PULSE_LENS[i]!;
    const rampFrac = computeSmoothPulseRampFrac(len, Math.abs(delta), kPeak);
    appendSmoothTurnPulse(ctx, halfSteps, stepHalfM, cursor, cursor + len, rampFrac, delta);
    cursor += len;
    prev = next;
  }
}

function emitSharpCorner(
  ctx: SpineBuildContext,
  halfSteps: number,
  stepHalfM: number,
  winStart: number,
  winEnd: number,
  desiredSweepRad: number,
  setupSign: number,
  setupRoomRad: number,
  apexRoomRad: number,
  kPeak: number,
  rng: SeededRng,
): void {
  const avail = winEnd - winStart;
  if (avail < TIGHT_TURN_MIN_PULSE_LEN_M * 2 + 2) return;

  if (setupRoomRad >= degToRad(14) && avail >= TIGHT_TURN_MIN_PULSE_LEN_M * 3 + 2) {
    const k1 = kPeak * 0.85;
    const k2 = kPeak;
    const k3 = kPeak * 0.90;
    const setupShare = rng.nextRange(0.36, 0.48);
    let aSetup = clamp(desiredSweepRad * setupShare, degToRad(14), setupRoomRad);
    let aApex = clamp(desiredSweepRad - aSetup, degToRad(24), apexRoomRad);
    let l1 = computeSmoothPulseLen(aSetup, k1);
    let l2 = computeSmoothPulseLen(aSetup + aApex, k2);
    let l3 = computeSmoothPulseLen(aApex, k3);
    for (let iter = 0; iter < 3 && l1 + l2 + l3 > avail; iter++) {
      const ratio = clamp((avail - 2) / (l1 + l2 + l3), 0.3, 0.98);
      aSetup *= ratio;
      aApex *= ratio;
      l1 = computeSmoothPulseLen(aSetup, k1);
      l2 = computeSmoothPulseLen(aSetup + aApex, k2);
      l3 = computeSmoothPulseLen(aApex, k3);
    }
    const totalLen = l1 + l2 + l3;
    if (totalLen <= avail) {
      const slack = avail - totalLen;
      const holdM = clamp(slack * 0.35, 0, 22);
      const startSlack = slack - holdM;
      const startJitter = Math.min(10, startSlack * 0.3);
      let cursor =
        winStart + 0.5 * startSlack + (startJitter > 0 ? rng.nextRange(-startJitter, startJitter) : 0);
      const r1 = computeSmoothPulseRampFrac(l1, aSetup, k1);
      appendSmoothTurnPulse(ctx, halfSteps, stepHalfM, cursor, cursor + l1, r1, setupSign * aSetup);
      cursor += l1 + holdM;
      const cornerDelta = -setupSign * (aSetup + aApex);
      const r2 = computeSmoothPulseRampFrac(l2, aSetup + aApex, k2);
      appendSmoothTurnPulse(ctx, halfSteps, stepHalfM, cursor, cursor + l2, r2, cornerDelta);
      cursor += l2;
      const r3 = computeSmoothPulseRampFrac(l3, aApex, k3);
      appendSmoothTurnPulse(ctx, halfSteps, stepHalfM, cursor, cursor + l3, r3, setupSign * aApex);
      return;
    }
  }

  // Case B: extreme outer wing (or compact span) — sharp inward-and-back switchback
  let aApex = clamp(desiredSweepRad * 0.78, degToRad(28), Math.min(apexRoomRad, degToRad(58)));
  let l1 = computeSmoothPulseLen(aApex, kPeak);
  let l2 = computeSmoothPulseLen(aApex, kPeak);
  for (let iter = 0; iter < 3 && l1 + l2 > avail; iter++) {
    const ratio = clamp((avail - 2) / (l1 + l2), 0.3, 0.98);
    aApex *= ratio;
    l1 = computeSmoothPulseLen(aApex, kPeak);
    l2 = computeSmoothPulseLen(aApex, kPeak);
  }
  if (l1 + l2 > avail) return;
  const slack = avail - (l1 + l2);
  const startJitter = Math.min(10, slack * 0.3);
  let cursor =
    winStart + 0.5 * slack + (startJitter > 0 ? rng.nextRange(-startJitter, startJitter) : 0);
  const r1 = computeSmoothPulseRampFrac(l1, aApex, kPeak);
  appendSmoothTurnPulse(ctx, halfSteps, stepHalfM, cursor, cursor + l1, r1, -setupSign * aApex);
  cursor += l1;
  const r2 = computeSmoothPulseRampFrac(l2, aApex, kPeak);
  appendSmoothTurnPulse(ctx, halfSteps, stepHalfM, cursor, cursor + l2, r2, setupSign * aApex);
}

function pickTightTurnMotif(spec: StageTightTurnsSpec, rng: SeededRng): TightTurnMotifKind {
  let total = 0;
  for (let i = 0; i < TIGHT_TURN_MOTIF_ORDER.length; i++) {
    total += sanitizeNonNegativeWeight(spec.motifWeights[TIGHT_TURN_MOTIF_ORDER[i]!]);
  }
  if (total <= 0) return 'sCurveChain';
  let roll = rng.nextRange(0, total);
  for (let i = 0; i < TIGHT_TURN_MOTIF_ORDER.length; i++) {
    const motif = TIGHT_TURN_MOTIF_ORDER[i]!;
    const w = sanitizeNonNegativeWeight(spec.motifWeights[motif]);
    if (w <= 0) continue;
    roll -= w;
    if (roll <= 0) return motif;
  }
  return 'sCurveChain';
}

function fillTightTurnTables(
  ctx: SpineBuildContext,
  spec: StageTightTurnsSpec,
  halfSteps: number,
  stepHalfM: number,
  wStart: number,
  wEnd: number,
  baseHalfWidth: number,
  skirtWidth: number,
  hasSideSpur: boolean,
  curveStrengthMult: number,
  isForkChild: boolean,
  sepSign: number,
  midBranchYawRad: number,
  isInnerOrMidRib: boolean,
  rng: SeededRng,
): TightTurnMotifKind | 'none' {
  const avail = wEnd - wStart;
  if (avail < 150) return 'none';

  const safeK = SAFE_CURVATURE_RATIO / Math.max(1, baseHalfWidth + skirtWidth);
  const peakFrac = rng.nextRange(spec.peakClampFrac[0], spec.peakClampFrac[1]);
  let kPeak = clamp(safeK * peakFrac, 0.006, safeK * 0.96);
  if (hasSideSpur) {
    kPeak = Math.min(kPeak, TIGHT_TURN_SIDE_SPUR_MAX_K);
  }
  if (curveStrengthMult !== 1.0) {
    kPeak = clamp(kPeak * clamp(curveStrengthMult, 0.85, 1.05), 0.006, safeK * 0.96);
    if (hasSideSpur) {
      kPeak = Math.min(kPeak, TIGHT_TURN_SIDE_SPUR_MAX_K);
    }
  }

  let motif = pickTightTurnMotif(spec, rng);
  if (motif === 'compoundSwitchback' && avail < 305) {
    motif = rng.nextBool(0.55) ? 'sharpCorner' : 'sCurveChain';
  }

  const posRoom = Math.max(degToRad(10), TIGHT_TURN_YAW_LIMIT_RAD - midBranchYawRad);
  const negRoom = Math.max(degToRad(10), TIGHT_TURN_YAW_LIMIT_RAD + midBranchYawRad);
  const maxInwardOffset =
    isForkChild && sepSign !== 0
      ? isInnerOrMidRib
        ? degToRad(36)
        : degToRad(44)
      : degToRad(48);

  const yawArr = ctx.tightYawByHalfStep;
  const kArr = ctx.tightKByHalfStep;
  const envArr = ctx.tightEnvByHalfStep;
  for (let m = 0; m < halfSteps; m++) {
    yawArr[m] = 0;
    kArr[m] = 0;
    envArr[m] = 0;
  }

  if (motif === 'sCurveChain') {
    const minCount = clamp(Math.floor(spec.sCurveCountRange[0]), 2, 5);
    const maxCount = clamp(Math.floor(spec.sCurveCountRange[1]), minCount, 5);
    const peakCount = rng.nextInt(minCount, maxCount + 1);
    const targetSwing = degToRad(rng.nextRange(spec.sCurveSwingDeg[0], spec.sCurveSwingDeg[1]));
    const posMax = Math.min(
      targetSwing,
      posRoom,
      isForkChild && sepSign === -1 ? maxInwardOffset : targetSwing,
    );
    const negMax = Math.min(
      targetSwing,
      negRoom,
      isForkChild && sepSign === 1 ? maxInwardOffset : targetSwing,
    );
    const outSign = isForkChild && sepSign !== 0 ? sepSign : rng.nextBool(0.5) ? 1 : -1;
    const outRoom = outSign > 0 ? posRoom : negRoom;
    const firstSign = outRoom >= degToRad(16) ? outSign : -outSign;
    emitSCurveTrain(
      ctx,
      halfSteps,
      stepHalfM,
      wStart,
      wEnd,
      peakCount,
      firstSign,
      posMax,
      negMax,
      kPeak,
      rng,
    );
  } else if (motif === 'sharpCorner') {
    const desiredSweep = degToRad(rng.nextRange(spec.sharpTurnDeg[0], spec.sharpTurnDeg[1]));
    const setupSign = isForkChild && sepSign !== 0 ? sepSign : rng.nextBool(0.5) ? 1 : -1;
    const setupRoom = setupSign > 0 ? posRoom : negRoom;
    const apexRoomRaw = setupSign > 0 ? negRoom : posRoom;
    const apexRoom =
      isForkChild && sepSign !== 0 ? Math.min(apexRoomRaw, maxInwardOffset) : apexRoomRaw;
    emitSharpCorner(
      ctx,
      halfSteps,
      stepHalfM,
      wStart,
      wEnd,
      desiredSweep,
      setupSign,
      setupRoom,
      apexRoom,
      kPeak,
      rng,
    );
  } else if (motif === 'compoundSwitchback') {
    const gapM = rng.nextRange(16, 22);
    const chicaneSpan = Math.max(122, Math.floor((avail - gapM) * 0.42));
    const chicaneFirst = rng.nextBool(0.5);
    const cStart = chicaneFirst ? wStart : wEnd - chicaneSpan;
    const cEnd = cStart + chicaneSpan;
    const sStart = chicaneFirst ? cEnd + gapM : wStart;
    const sEnd = chicaneFirst ? wEnd : cStart - gapM;

    const chicaneSwing = degToRad(rng.nextRange(20, 30));
    const posMax = Math.min(
      chicaneSwing,
      posRoom,
      isForkChild && sepSign === -1 ? maxInwardOffset : chicaneSwing,
    );
    const negMax = Math.min(
      chicaneSwing,
      negRoom,
      isForkChild && sepSign === 1 ? maxInwardOffset : chicaneSwing,
    );
    const outSign = isForkChild && sepSign !== 0 ? sepSign : rng.nextBool(0.5) ? 1 : -1;
    const outRoom = outSign > 0 ? posRoom : negRoom;
    const firstSign = outRoom >= degToRad(16) ? outSign : -outSign;
    emitSCurveTrain(
      ctx,
      halfSteps,
      stepHalfM,
      cStart,
      cEnd,
      2,
      firstSign,
      posMax,
      negMax,
      kPeak,
      rng,
    );

    const desiredSweep = degToRad(rng.nextRange(spec.sharpTurnDeg[0], spec.sharpTurnDeg[1]));
    const setupSign = -firstSign;
    const setupRoom = setupSign > 0 ? posRoom : negRoom;
    const apexRoomRaw = setupSign > 0 ? negRoom : posRoom;
    const apexRoom =
      isForkChild && sepSign !== 0 ? Math.min(apexRoomRaw, maxInwardOffset) : apexRoomRaw;
    emitSharpCorner(
      ctx,
      halfSteps,
      stepHalfM,
      sStart,
      sEnd,
      desiredSweep,
      setupSign,
      setupRoom,
      apexRoom,
      kPeak,
      rng,
    );
  } else {
    // 'sweeping'
    const kSweep = kPeak * rng.nextRange(0.50, 0.64);
    const peakCount = rng.nextInt(2, 4);
    const sweepSwing = degToRad(rng.nextRange(18, 28));
    const posMax = Math.min(
      sweepSwing,
      posRoom,
      isForkChild && sepSign === -1 ? maxInwardOffset : sweepSwing,
    );
    const negMax = Math.min(
      sweepSwing,
      negRoom,
      isForkChild && sepSign === 1 ? maxInwardOffset : sweepSwing,
    );
    const outSign = isForkChild && sepSign !== 0 ? sepSign : rng.nextBool(0.5) ? 1 : -1;
    const outRoom = outSign > 0 ? posRoom : negRoom;
    const firstSign = outRoom >= degToRad(16) ? outSign : -outSign;
    emitSCurveTrain(
      ctx,
      halfSteps,
      stepHalfM,
      wStart,
      wEnd,
      peakCount,
      firstSign,
      posMax,
      negMax,
      kSweep,
      rng,
    );
  }

  // Fork-child G2 lateral excursion guard: scale both yaw and k uniformly to preserve exact dYaw/ds
  if (isForkChild && sepSign !== 0) {
    let m0 = Math.floor(wStart / stepHalfM);
    if (m0 < 0) m0 = 0;
    let m1 = Math.ceil(wEnd / stepHalfM);
    if (m1 >= halfSteps) m1 = halfSteps - 1;
    let lat = 0;
    let maxInward = 0;
    for (let m = m0; m <= m1; m++) {
      lat += -Math.sin(yawArr[m]!) * stepHalfM;
      const inward = sepSign > 0 ? lat : -lat;
      if (inward > maxInward) maxInward = inward;
    }
    if (maxInward > TIGHT_TURN_MAX_INWARD_DRIFT_M) {
      const scale = TIGHT_TURN_MAX_INWARD_DRIFT_M / maxInward;
      for (let m = 0; m < halfSteps; m++) {
        yawArr[m] = yawArr[m]! * scale;
        kArr[m] = kArr[m]! * scale;
      }
    }
  }

  for (let m = 0; m < halfSteps; m++) {
    const s = m * stepHalfM;
    envArr[m] = smootherstep(wStart - 22, wStart, s) * (1 - smootherstep(wEnd, wEnd + 22, s));
  }

  ctx.hasTightTurns = true;
  ctx.pinchCurvatureDamp = 1 - clamp(spec.pinchCurvatureRetention ?? 0.72, 0, 1);
  return motif;
}

function evalSpineCurvature(
  ctx: SpineBuildContext,
  s: number,
  hw: number,
  curYaw: number,
  px: number,
  pz: number,
  rawLobeK: number,
  repelPushK: number,
  repelDampPos: number,
  repelDampNeg: number,
  repelUrgentSign: number,
  repelUrgentStrength: number,
  tightYawOffset: number,
  tightFeedK: number,
  tightEnv: number,
): number {
  if (ctx.isGoalStage) {
    return 0;
  }
  const len = ctx.length;
  const sepSign = ctx.sepSign;
  if (ctx.isLevelEntry) {
    const yawErr = wrapAngleFast(ctx.midBranchYawRad - curYaw);
    let entryK = 0;
    if (sepSign !== 0) {
      const sepGap = yawErr * sepSign;
      const sepEnv =
        smoothstep(4, 14, s) * (1 - smoothstep(42, 72, s)) * smoothstep(0, degToRad(10), sepGap);
      entryK += sepSign * 0.011 * sepEnv;
      const guideEnv = smootherstep(10, 32, s);
      entryK += clamp(yawErr * 0.024, -0.015, 0.015) * guideEnv;
    } else {
      const guideEnv = smootherstep(18, 46, s);
      entryK += clamp(yawErr * 0.02, -0.011, 0.011) * guideEnv;
    }
    if (entryK > 0 && repelDampPos > 0) {
      entryK *= 1 - repelDampPos;
    } else if (entryK < 0 && repelDampNeg > 0) {
      entryK *= 1 - repelDampNeg;
    }
    entryK += repelPushK;
    const absYaw = Math.abs(curYaw);
    const yawSign = curYaw >= 0 ? 1 : -1;
    if (absYaw > degToRad(44) && entryK * yawSign > 0) {
      entryK *= 1 - smoothstep(degToRad(44), degToRad(48), absYaw);
    }
    entryK *= smoothstep(0, 10, s) * (1 - smoothstep(len - 36, len - 8, s));
    const maxEntryK = SAFE_CURVATURE_RATIO / Math.max(1, hw + ctx.skirtWidth);
    return clamp(entryK, -maxEntryK, maxEntryK);
  }

  const startEnv = smoothstep(0, 10, s);
  const endEnv = 1 - smoothstep(len - 58, len - 16, s);
  let k = 0;

  if (ctx.isForkChild && s < 72) {
    const sepEnv = smoothstep(0, 5, s) * (1 - smoothstep(40, 72, s));
    const sepAmp = lerp(0.019, 0.022, smootherstep(14, 30, s));
    k += sepSign * sepAmp * sepEnv;
  }

  let lobeK = ctx.forceCurveOverride ? rawLobeK : rawLobeK * (ctx.isForkChild ? 0.48 : 0.72);
  if (ctx.hasTightTurns && tightEnv > 0) {
    lobeK *= 1 - tightEnv;
  }
  if (ctx.isForkChild && sepSign !== 0 && s < 95 && lobeK * sepSign < 0) {
    lobeK *= smootherstep(45, 95, s);
  }
  k += lobeK;

  if (!ctx.forceCurveOverride) {
    const exitBlend = ctx.hasFork
      ? smootherstep(len - 115, len - 25, s)
      : ctx.leadsToGoalStage
        ? smootherstep(len - 130, len - 25, s)
        : 0;
    const baseTargetYaw = lerp(ctx.midBranchYawRad, ctx.exitBranchYawRad, exitBlend);
    const curTargetYaw =
      ctx.hasTightTurns && tightYawOffset !== 0
        ? clamp(
            baseTargetYaw + tightYawOffset,
            -TIGHT_TURN_YAW_LIMIT_RAD,
            TIGHT_TURN_YAW_LIMIT_RAD,
          )
        : baseTargetYaw;
    const yawErr = wrapAngleFast(curTargetYaw - curYaw);
    const isInwardGuide = ctx.isForkChild && sepSign !== 0 && yawErr * sepSign < 0;
    const guideEnv = isInwardGuide ? smootherstep(52, 88, s) : smootherstep(14, 38, s);
    if (guideEnv > 0) {
      const guideGain = ctx.hasTightTurns ? lerp(0.03, 0.036, tightEnv) : 0.03;
      k += clamp(yawErr * guideGain, -0.018, 0.018) * guideEnv;
    }
    if (ctx.hasTightTurns && tightFeedK !== 0) {
      k += tightFeedK;
    }
  }

  const divEndS = ctx.divEndS;
  if (ctx.isForkChild && sepSign !== 0 && s >= 25 && s <= divEndS) {
    const divWin = smootherstep(25, 36, s) * (1 - smootherstep(divEndS - 30, divEndS, s));
    let refRightX: number;
    let refRightZ: number;
    if (s >= 120) {
      refRightX = ctx.clampedBisectorRightX;
      refRightZ = ctx.clampedBisectorRightZ;
    } else {
      const refYaw = lerp(ctx.seamYawRad, ctx.clampedBisectorRad, smootherstep(25, 120, s));
      refRightX = Math.cos(refYaw);
      refRightZ = -Math.sin(refYaw);
    }
    const latFromSeam = (px - ctx.seamWorldX) * refRightX + (pz - ctx.seamWorldZ) * refRightZ;
    const signedOutward = sepSign > 0 ? -latFromSeam : latFromSeam;
    const minOutward = hw + 36 * smootherstep(25, 115, s);
    if (signedOutward < minOutward + 14) {
      const deficit = smootherstep(minOutward + 14, minOutward - 10, signedOutward);
      if (k * sepSign < 0) {
        k *= 1 - deficit * divWin;
      }
      k += sepSign * 0.013 * deficit * divWin;
    }
  }

  if (k > 0 && repelDampPos > 0) {
    k *= 1 - repelDampPos;
  } else if (k < 0 && repelDampNeg > 0) {
    k *= 1 - repelDampNeg;
  }
  k += repelPushK;

  const absYaw = Math.abs(curYaw);
  const yawSign = curYaw >= 0 ? 1 : -1;
  const forkConeRelax =
    ctx.isForkChild && s < 65 && yawSign === sepSign ? 1 - smootherstep(35, 65, s) : 0;
  const avoidConeRelax =
    repelUrgentStrength > 0.05 && yawSign === repelUrgentSign
      ? clamp(repelUrgentStrength, 0, 1) * (1 - smoothstep(len - 85, len - 45, s))
      : 0;
  const coneRelax = Math.max(forkConeRelax, avoidConeRelax);
  const softOutYaw = lerp(SOFT_OUTWARD_YAW_RAD, degToRad(48), coneRelax);
  const hardOutYaw = lerp(HARD_OUTWARD_YAW_RAD, degToRad(57), coneRelax);
  const restoreStartYaw = lerp(RESTORE_START_YAW_RAD, degToRad(50), coneRelax);
  if (absYaw > softOutYaw && k * yawSign > 0) {
    k *= 1 - smoothstep(softOutYaw, hardOutYaw, absYaw);
  }
  if (absYaw > restoreStartYaw) {
    const restoreT = smoothstep(restoreStartYaw, RESTORE_FULL_YAW_RAD, absYaw);
    k -= yawSign * 0.022 * restoreT;
  }

  if ((ctx.hasFork || ctx.leadsToGoalStage) && s > len - FORK_PULL_WINDOW_M) {
    const forkBlend = smoothstep(len - FORK_PULL_WINDOW_M, len - FORK_PULL_WINDOW_M + 15, s);
    if (absYaw > FORK_OUTWARD_START_RAD && k * yawSign > 0) {
      k *= 1 - forkBlend * smoothstep(FORK_OUTWARD_START_RAD, FORK_OUTWARD_ZERO_RAD, absYaw);
    }
    if (absYaw > FORK_RESTORE_START_RAD) {
      const forkRestoreT = smoothstep(FORK_RESTORE_START_RAD, FORK_RESTORE_FULL_RAD, absYaw);
      k -= yawSign * 0.02 * forkBlend * forkRestoreT;
    } else if (ctx.leadsToGoalStage && absYaw > degToRad(26)) {
      const goalRestoreT = smoothstep(degToRad(26), FORK_RESTORE_START_RAD, absYaw);
      k -= yawSign * 0.014 * forkBlend * goalRestoreT;
    }
  }

  const pinchEnv = evalSpineNarrowPinchEnv(ctx, s);
  if (pinchEnv > 0) {
    k *= 1 - ctx.pinchCurvatureDamp * pinchEnv;
  }

  k *= startEnv * endEnv;

  if (ctx.hasStraightFeatureSpan) {
    const straightNotch =
      smootherstep(ctx.straightSpanStartS - 20, ctx.straightSpanStartS - 4, s) *
      (1 - smootherstep(ctx.straightSpanEndS + 4, ctx.straightSpanEndS + 20, s));
    k *= 1 - straightNotch;
  }

  // Enforce non-self-intersection ribbon curvature clamp: |k(s)| * (halfWidth(s) + skirt) <= 0.4
  const maxAllowedK = SAFE_CURVATURE_RATIO / Math.max(1, hw + ctx.skirtWidth);
  return clamp(k, -maxAllowedK, maxAllowedK);
}

function evalSpineAvoidRepulsion(
  ctx: SpineBuildContext,
  s: number,
  hw: number,
  px: number,
  py: number,
  pz: number,
  curYaw: number,
  out: AvoidRepelOut,
): void {
  out.pushK = 0;
  out.dampPos = 0;
  out.dampNeg = 0;
  out.urgentSign = 0;
  out.urgentStrength = 0;
  out.pitchBiasRad = 0;
  const avoidCount = ctx.avoidCount;
  if (avoidCount === 0) return;

  const avoidSpines = ctx.avoidSpines;
  const avoidInitSideSign = ctx.avoidInitSideSign;
  const avoidProjScratch = BUILD_AVOID_PROJ_SCRATCH;
  const avoidLookProjScratch = BUILD_AVOID_LOOK_PROJ_SCRATCH;

  const cosY = Math.cos(curYaw);
  const sinY = Math.sin(curYaw);
  const r0X = cosY;
  const r0Z = -sinY;
  const fwdX = -sinY;
  const fwdZ = -cosY;
  const lookX = px + fwdX * AVOID_LOOKAHEAD_M;
  const lookZ = pz + fwdZ * AVOID_LOOKAHEAD_M;
  const sepSign = ctx.sepSign;
  const tanBasePitch = Math.tan(ctx.basePitchRad);

  let posPushMax = 0;
  let negPushMax = 0;
  let twinPushSign = 0;
  let twinPushAmp = 0;
  let twinImminent = false;
  let neighborYWeightSum = 0;
  let neighborYWeightedDiff = 0;

  for (let a = 0; a < avoidCount; a++) {
    const other = avoidSpines[a]!;
    if (
      (px < other.boundsMinX - 480 && lookX < other.boundsMinX - 480) ||
      (px > other.boundsMaxX + 480 && lookX > other.boundsMaxX + 480) ||
      (pz < other.boundsMinZ - 480 && lookZ < other.boundsMinZ - 480) ||
      (pz > other.boundsMaxZ + 480 && lookZ > other.boundsMaxZ + 480)
    ) {
      continue;
    }
    other.projectXZ(px, pz, avoidProjScratch);
    // Exact triangle-inequality early-out outside both vertical coupling and lateral avoidance buffers.
    if (avoidProjScratch.distSq >= 520 * 520) {
      continue;
    }
    other.projectXZ(lookX, lookZ, avoidLookProjScratch);

    const isTwin = ctx.avoidIsTwin[a]! !== 0;

    const maxLongExt = isTwin ? 55 : 320;
    const maxVertDownExt = isTwin ? 55 : MACRO_LEAF_EXTENSION_M;
    const curLatValid = Math.abs(avoidProjScratch.longExt) <= maxLongExt;
    const lookLatValid = Math.abs(avoidLookProjScratch.longExt) <= maxLongExt;
    const curVertValid =
      curLatValid || (avoidProjScratch.longExt > 0 && avoidProjScratch.longExt <= maxVertDownExt);
    const lookVertValid =
      lookLatValid ||
      (avoidLookProjScratch.longExt > 0 && avoidLookProjScratch.longExt <= maxVertDownExt);
    if (!curVertValid && !lookVertValid) continue;

    const useLookVert = !curVertValid;
    const vertProj = useLookVert ? avoidLookProjScratch : avoidProjScratch;
    const vertDist = Math.sqrt(vertProj.distSq);
    const vertEdgeDist = Math.max(8, vertDist - hw - vertProj.halfWidth);
    const vertMaxDist = isTwin ? 200 : 480;
    if (vertEdgeDist < vertMaxDist) {
      const prox = 1 - smootherstep(isTwin ? 45 : 140, vertMaxDist, vertEdgeDist);
      const safeDy = isTwin
        ? Math.min(52, vertEdgeDist * 0.3)
        : Math.min(100, vertEdgeDist * 0.34);
      const otherY =
        vertProj.spineY + vertProj.longExt * Math.tan(clamp(vertProj.pitchRad, -1.0, 1.0));
      const refY = useLookVert ? py - AVOID_LOOKAHEAD_M * tanBasePitch : py;
      const yDiff = otherY - refY;
      const excessY =
        Math.abs(yDiff) > safeDy ? Math.sign(yDiff) * (Math.abs(yDiff) - safeDy) : 0;
      const tightT = 1 - smootherstep(10, 28, vertEdgeDist);
      const pitchDiff = vertProj.pitchRad - -ctx.basePitchRad;
      const desiredBias =
        clamp(excessY * 0.016, -degToRad(18), degToRad(18)) +
        tightT * clamp(yDiff * 0.005 + pitchDiff * 0.55, -degToRad(12), degToRad(12));
      const yw = prox / (vertEdgeDist * vertEdgeDist + 225);
      neighborYWeightSum += yw;
      neighborYWeightedDiff += yw * desiredBias * prox;
    }

    if (!curLatValid && !lookLatValid) continue;

    let activeProj = avoidProjScratch;
    let qx = px;
    let qz = pz;
    let bestDSq = curLatValid ? avoidProjScratch.distSq : Infinity;
    if (lookLatValid && avoidLookProjScratch.distSq < bestDSq) {
      activeProj = avoidLookProjScratch;
      qx = lookX;
      qz = lookZ;
      bestDSq = avoidLookProjScratch.distSq;
    }

    const dist = Math.sqrt(bestDSq);
    const dx = qx - activeProj.spineX;
    const dz = qz - activeProj.spineZ;
    const dotRight = dx * r0X + dz * r0Z;
    const initSign = avoidInitSideSign[a]!;
    const repelSign = isTwin
      ? sepSign !== 0
        ? sepSign
        : -1
      : initSign !== 0
        ? initSign
        : Math.abs(dotRight) > 1e-3
          ? dotRight >= 0
            ? -1
            : 1
          : sepSign !== 0
            ? sepSign
            : -1;

    const dyAbs = Math.abs(py - activeProj.spineY);
    const verticalClear = isTwin ? Math.min(140, dyAbs * 0.75) : Math.min(380, dyAbs * 1.05);
    const targetBase = isTwin
      ? Math.max(SIBLING_TARGET_CLEARANCE_M, verticalClear)
      : Math.max(COUSIN_TARGET_CLEARANCE_M, verticalClear);
    const widenLook = smootherstep(70, 145, s);
    const effHw = lerp(hw, Math.max(hw, Math.min(24, ctx.endHalfWidthValue * 0.86)), widenLook);
    const otherEffHw = lerp(activeProj.halfWidth, Math.max(activeProj.halfWidth, 22), widenLook);
    const fullClear = effHw + otherEffHw + targetBase;
    const targetClear = isTwin
      ? lerp(hw + activeProj.halfWidth + 8, fullClear, smootherstep(6, 56, s))
      : fullClear;

    const softBuf = isTwin ? 34 : 52;
    if (dist >= targetClear + softBuf) continue;

    const dampPen = smootherstep(targetClear + softBuf, targetClear + 12, dist);
    const pen = smootherstep(targetClear + softBuf * 0.72, Math.max(0, targetClear - 18), dist);
    const isInwardCousin = !isTwin && ctx.isForkChild && sepSign !== 0 && repelSign === -sepSign;
    const imminentCousin = !isTwin && dist < hw + activeProj.halfWidth + 20;

    const dampEnv = isInwardCousin
      ? imminentCousin
        ? smootherstep(10, 24, s)
        : smootherstep(18, 40, s)
      : 1.0;
    const effDamp = dampPen * dampEnv;
    if (effDamp > 1e-4) {
      if (repelSign > 0) {
        if (effDamp > out.dampNeg) out.dampNeg = effDamp;
      } else {
        if (effDamp > out.dampPos) out.dampPos = effDamp;
      }
    }

    let pushAmp: number;
    if (isTwin) {
      pushAmp = 0.036 * pen;
    } else if (isInwardCousin) {
      const pushEnv = imminentCousin ? smootherstep(10, 24, s) : smootherstep(20, 44, s);
      const maxCousinPush = imminentCousin ? 0.025 : 0.019;
      pushAmp = maxCousinPush * pen * pushEnv;
    } else {
      pushAmp = 0.025 * pen;
    }

    if (pushAmp > 1e-5) {
      const headroom = isTwin
        ? repelSign < 0
          ? smootherstep(-ctx.maxTwinPushAbsRad, -(ctx.maxTwinPushAbsRad - degToRad(8)), curYaw)
          : smootherstep(ctx.maxTwinPushAbsRad, ctx.maxTwinPushAbsRad - degToRad(8), curYaw)
        : repelSign < 0
          ? smootherstep(ctx.maxCousinPushRightRad, ctx.maxCousinPushRightRad + degToRad(8), curYaw)
          : smootherstep(ctx.maxCousinPushLeftRad, ctx.maxCousinPushLeftRad - degToRad(8), curYaw);
      pushAmp *= headroom;
    }

    if (pushAmp > 1e-5) {
      const otherYaw = Math.atan2(-activeProj.forwardX, -activeProj.forwardZ);
      const divAngle = wrapAngleFast(curYaw - otherYaw) * repelSign;
      const targetDivAngle = lerp(degToRad(8), isTwin ? degToRad(28) : degToRad(20), pen);
      const rateScale = smootherstep(
        targetDivAngle + degToRad(6),
        targetDivAngle - degToRad(14),
        divAngle,
      );
      pushAmp *= rateScale;
      if (isTwin && pushAmp > twinPushAmp) {
        twinPushAmp = pushAmp;
        twinPushSign = repelSign;
        if (dist < hw + activeProj.halfWidth + 28) {
          twinImminent = true;
        }
      }
    }

    if (pushAmp > 1e-5) {
      if (repelSign > 0) {
        if (pushAmp > posPushMax) posPushMax = pushAmp;
      } else {
        if (pushAmp > negPushMax) negPushMax = pushAmp;
      }
      if (pen > out.urgentStrength) {
        out.urgentStrength = pen;
        out.urgentSign = repelSign;
      }
    }
  }

  if (twinImminent && twinPushAmp > 0) {
    if (twinPushSign > 0) {
      if (negPushMax > twinPushAmp * 0.25) negPushMax = twinPushAmp * 0.25;
      out.dampPos *= 0.2;
    } else if (twinPushSign < 0) {
      if (posPushMax > twinPushAmp * 0.25) posPushMax = twinPushAmp * 0.25;
      out.dampNeg *= 0.2;
    }
  }
  out.pushK = posPushMax - negPushMax;
  if (neighborYWeightSum > 1e-6) {
    out.pitchBiasRad = clamp(neighborYWeightedDiff / neighborYWeightSum, -degToRad(11), degToRad(11));
  }
}

/**
 * Standalone RK2 LUT integrator hoisted out of the TrailSpine constructor so V8 OSR / TurboFan
 * compiles the hot 300-step integration loop on the very first spine built at boot.
 */
function integrateSpineLut(
  ctx: SpineBuildContext,
  lutCount: number,
  lutStep: number,
  lutPosX: Float64Array,
  lutPosY: Float64Array,
  lutPosZ: Float64Array,
  lutYaw: Float32Array,
  lutPitch: Float32Array,
  lutBank: Float32Array,
  lutCurvature: Float32Array,
  lutHalfWidth: Float32Array,
  lutDividerHalfWidth: Float32Array,
): void {
  const avoidRepelScratch = BUILD_AVOID_REPEL_SCRATCH;
  avoidRepelScratch.pushK = 0;
  avoidRepelScratch.dampPos = 0;
  avoidRepelScratch.dampNeg = 0;
  avoidRepelScratch.urgentSign = 0;
  avoidRepelScratch.urgentStrength = 0;
  avoidRepelScratch.pitchBiasRad = 0;

  const length = ctx.length;
  const avoidCount = ctx.avoidCount;
  const lobeCount = ctx.lobeCount;
  const isGoalStage = ctx.isGoalStage;
  const isLevelEntry = ctx.isLevelEntry;
  const bankFactor20 = ctx.bankFactor20;
  const divEndS = ctx.divEndS;
  const needMidPosForFork = ctx.isForkChild && ctx.sepSign !== 0;

  let smoothPitchBiasRad = 0;
  let curX = ctx.startPosX;
  let curY = ctx.startPosY;
  let curZ = ctx.startPosZ;
  let curYaw = wrapAngleFast(ctx.startYawRad);

  let minX = curX;
  let maxX = curX;
  let minZ = curZ;
  let maxZ = curZ;
  let maxHalfWidth = 0;

  let smoothPushK = 0;
  let smoothDampPos = 0;
  let smoothDampNeg = 0;
  let smoothUrgentStrength = 0;
  let smoothBank = 0;

  // Precompute Gaussian curvature lobes at 0.5m half-steps (exact Float64 recurrence, zero per-step Math.exp)
  const halfStepM = 0.5 * lutStep;
  const halfStepCount = lutCount * 2;
  const useHalfStepTable = !isGoalStage && !isLevelEntry && halfStepCount <= ctx.lobeKByHalfStep.length;
  const useTightHalfStepTable =
    ctx.hasTightTurns && !isGoalStage && !isLevelEntry && halfStepCount <= ctx.tightKByHalfStep.length;
  if (useHalfStepTable && lobeCount > 0) {
    fillSpineLobeTable(ctx, halfStepCount, halfStepM);
  }

  // Exact Float64 angle-addition recurrence for the 3 pitch roller harmonics at 0.5m half-steps
  const usePitchWaveRecurrence = !isGoalStage && !isLevelEntry;
  const dPhaseA = halfStepM * ctx.rollerFreqTwoPi;
  const dPhaseB = dPhaseA * PITCH_WAVE_FREQ_B;
  const dPhaseC = dPhaseA * PITCH_WAVE_FREQ_C;
  const cosDA = usePitchWaveRecurrence ? Math.cos(dPhaseA) : 1;
  const sinDA = usePitchWaveRecurrence ? Math.sin(dPhaseA) : 0;
  const cosDB = usePitchWaveRecurrence ? Math.cos(dPhaseB) : 1;
  const sinDB = usePitchWaveRecurrence ? Math.sin(dPhaseB) : 0;
  const cosDC = usePitchWaveRecurrence ? Math.cos(dPhaseC) : 1;
  const sinDC = usePitchWaveRecurrence ? Math.sin(dPhaseC) : 0;
  let sA = usePitchWaveRecurrence ? Math.sin(ctx.pitchPhaseA) : 0;
  let cA = usePitchWaveRecurrence ? Math.cos(ctx.pitchPhaseA) : 1;
  let sB = usePitchWaveRecurrence ? Math.sin(ctx.pitchPhaseB) : 0;
  let cB = usePitchWaveRecurrence ? Math.cos(ctx.pitchPhaseB) : 1;
  let sC = usePitchWaveRecurrence ? Math.sin(ctx.pitchPhaseC) : 0;
  let cC = usePitchWaveRecurrence ? Math.cos(ctx.pitchPhaseC) : 1;

  for (let i = 0; i < lutCount; i++) {
    const rawS = i * lutStep;
    const isRegularS = rawS <= length;
    const s = isRegularS ? rawS : length;
    const hw = evalSpineHalfWidth(ctx, s);
    const divHw = evalSpineDividerHalfWidth(ctx, s);
    if (avoidCount > 0 && i % AVOID_EVAL_STEP_M === 0) {
      evalSpineAvoidRepulsion(ctx, s, hw, curX, curY, curZ, curYaw, avoidRepelScratch);
    }
    smoothPushK += (avoidRepelScratch.pushK - smoothPushK) * 0.25;
    smoothDampPos += (avoidRepelScratch.dampPos - smoothDampPos) * 0.25;
    smoothDampNeg += (avoidRepelScratch.dampNeg - smoothDampNeg) * 0.25;
    smoothUrgentStrength += (avoidRepelScratch.urgentStrength - smoothUrgentStrength) * 0.25;
    smoothPitchBiasRad += (avoidRepelScratch.pitchBiasRad - smoothPitchBiasRad) * 0.07;

    const rawLobeK =
      lobeCount === 0
        ? 0
        : useHalfStepTable && isRegularS
          ? ctx.lobeKByHalfStep[i * 2]!
          : evalSpineRawLobeKFallback(ctx, s);
    const tightYaw = useTightHalfStepTable && isRegularS ? ctx.tightYawByHalfStep[i * 2]! : 0;
    const tightK = useTightHalfStepTable && isRegularS ? ctx.tightKByHalfStep[i * 2]! : 0;
    const tightEnv = useTightHalfStepTable && isRegularS ? ctx.tightEnvByHalfStep[i * 2]! : 0;
    const k = evalSpineCurvature(
      ctx,
      s,
      hw,
      curYaw,
      curX,
      curZ,
      rawLobeK,
      smoothPushK,
      smoothDampPos,
      smoothDampNeg,
      avoidRepelScratch.urgentSign,
      smoothUrgentStrength,
      tightYaw,
      tightK,
      tightEnv,
    );
    const pitch =
      usePitchWaveRecurrence && isRegularS
        ? evalSpinePitchFromWave(
            ctx,
            s,
            sA * PITCH_WAVE_WEIGHT_A + sB * PITCH_WAVE_WEIGHT_B + sC * PITCH_WAVE_WEIGHT_C,
            smoothPitchBiasRad,
          )
        : evalSpinePitch(ctx, s, smoothPitchBiasRad);
    const targetBank = isGoalStage ? 0 : clamp(bankFactor20 * k, -0.34, 0.34);
    smoothBank = i === 0 ? targetBank : smoothBank + (targetBank - smoothBank) * 0.12;
    let bankSeamEnv = smoothstep(0, 10, s) * (1 - smoothstep(length - 18, length - 2, s));
    if (ctx.hasStraightFeatureSpan) {
      const straightNotch =
        smootherstep(ctx.straightSpanStartS - 20, ctx.straightSpanStartS - 4, s) *
        (1 - smootherstep(ctx.straightSpanEndS + 4, ctx.straightSpanEndS + 20, s));
      bankSeamEnv *= 1 - straightNotch;
    }
    const bank = smoothBank * bankSeamEnv;

    lutPosX[i] = curX;
    lutPosY[i] = curY;
    lutPosZ[i] = curZ;
    lutYaw[i] = curYaw;
    lutPitch[i] = pitch;
    lutBank[i] = bank;
    lutCurvature[i] = k;
    lutHalfWidth[i] = hw;
    lutDividerHalfWidth[i] = divHw;

    if (curX < minX) minX = curX;
    if (curX > maxX) maxX = curX;
    if (curZ < minZ) minZ = curZ;
    if (curZ > maxZ) maxZ = curZ;
    if (hw > maxHalfWidth) maxHalfWidth = hw;

    if (i < lutCount - 1) {
      if (usePitchWaveRecurrence) {
        const nsA = sA * cosDA + cA * sinDA;
        const ncA = cA * cosDA - sA * sinDA;
        sA = nsA;
        cA = ncA;
        const nsB = sB * cosDB + cB * sinDB;
        const ncB = cB * cosDB - sB * sinDB;
        sB = nsB;
        cB = ncB;
        const nsC = sC * cosDC + cC * sinDC;
        const ncC = cC * cosDC - sC * sinDC;
        sC = nsC;
        cC = ncC;
      }
      const nextRawS = (i + 1) * lutStep;
      const isRegularStep = isRegularS && nextRawS <= length;
      const nextS = isRegularStep ? nextRawS : length;
      const stepDs = nextS - s;
      const midS = s + 0.5 * stepDs;
      const midHw = evalSpineHalfWidth(ctx, midS);
      const midYawEst = wrapAngleFast(curYaw + 0.5 * k * stepDs);
      let midXEst = curX;
      let midZEst = curZ;
      if (needMidPosForFork && midS >= 25 && midS <= divEndS) {
        const cosP0 = Math.cos(pitch);
        midXEst = curX - cosP0 * Math.sin(midYawEst) * (0.5 * stepDs);
        midZEst = curZ - cosP0 * Math.cos(midYawEst) * (0.5 * stepDs);
      }
      const midRawLobeK =
        lobeCount === 0
          ? 0
          : useHalfStepTable && isRegularStep
            ? ctx.lobeKByHalfStep[i * 2 + 1]!
            : evalSpineRawLobeKFallback(ctx, midS);
      const midTightYaw =
        useTightHalfStepTable && isRegularStep ? ctx.tightYawByHalfStep[i * 2 + 1]! : 0;
      const midTightK =
        useTightHalfStepTable && isRegularStep ? ctx.tightKByHalfStep[i * 2 + 1]! : 0;
      const midTightEnv =
        useTightHalfStepTable && isRegularStep ? ctx.tightEnvByHalfStep[i * 2 + 1]! : 0;
      const midK = evalSpineCurvature(
        ctx,
        midS,
        midHw,
        midYawEst,
        midXEst,
        midZEst,
        midRawLobeK,
        smoothPushK,
        smoothDampPos,
        smoothDampNeg,
        avoidRepelScratch.urgentSign,
        smoothUrgentStrength,
        midTightYaw,
        midTightK,
        midTightEnv,
      );
      const midYaw = wrapAngleFast(curYaw + 0.5 * midK * stepDs);
      const midPitch =
        usePitchWaveRecurrence && isRegularStep
          ? evalSpinePitchFromWave(
              ctx,
              midS,
              sA * PITCH_WAVE_WEIGHT_A + sB * PITCH_WAVE_WEIGHT_B + sC * PITCH_WAVE_WEIGHT_C,
              smoothPitchBiasRad,
            )
          : evalSpinePitch(ctx, midS, smoothPitchBiasRad);

      if (usePitchWaveRecurrence) {
        const nsA = sA * cosDA + cA * sinDA;
        const ncA = cA * cosDA - sA * sinDA;
        sA = nsA;
        cA = ncA;
        const nsB = sB * cosDB + cB * sinDB;
        const ncB = cB * cosDB - sB * sinDB;
        sB = nsB;
        cB = ncB;
        const nsC = sC * cosDC + cC * sinDC;
        const ncC = cC * cosDC - sC * sinDC;
        sC = nsC;
        cC = ncC;
      }

      const cosP = Math.cos(midPitch);
      const tx = -cosP * Math.sin(midYaw);
      const ty = Math.sin(midPitch);
      const tz = -cosP * Math.cos(midYaw);

      curX += tx * stepDs;
      curY += ty * stepDs;
      curZ += tz * stepDs;
      curYaw = wrapAngleFast(curYaw + midK * stepDs);
    }
  }

  ctx.outMinX = minX;
  ctx.outMaxX = maxX;
  ctx.outMinZ = minZ;
  ctx.outMaxZ = maxZ;
  ctx.outMaxHalfWidth = maxHalfWidth;
}

export interface IslandDividerConfig {
  readonly startS: number;
  readonly endS: number;
  readonly maxHalfWidth: number;
  readonly maxHeight: number;
  readonly leftLaneSurface: PisteSurfaceType;
  readonly rightLaneSurface: PisteSurfaceType;
}

export interface OverlapParentWaveParams {
  readonly parentLength: number;
  readonly mogulPhaseA: number;
  readonly mogulPhaseB: number;
  readonly mogulAmplitude: number;
  readonly pisteWavePhaseA: number;
  readonly pisteWavePhaseB: number;
  readonly pisteWaveAmplitude: number;
}

export interface CustomSpinePolyline {
  readonly length: number;
  readonly lutStep: number;
  readonly lutCount: number;
  readonly lutPosX: Float64Array;
  readonly lutPosY: Float64Array;
  readonly lutPosZ: Float64Array;
  readonly lutYaw: Float32Array;
  readonly lutPitch: Float32Array;
  readonly lutBank: Float32Array;
  readonly lutCurvature: Float32Array;
  readonly lutHalfWidth: Float32Array;
  readonly lutDividerHalfWidth: Float32Array;
  readonly skirtWidth: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly maxHalfWidth: number;
  readonly endHalfWidth: number;
  readonly peakOffsetM: number;
  readonly sideSign: -1 | 1;
  readonly parentStartS: number;
  readonly parentEndS: number;
  readonly reliefStartS: number;
  readonly reliefEndS: number;
  readonly reliefRampM: number;
  readonly lutParentS?: Float32Array;
  readonly lutParentD?: Float32Array;
  readonly lutParentYaw?: Float32Array;
  readonly lutParentPitch?: Float32Array;
  readonly lutParentHw?: Float32Array;
  readonly overlapParentWaves?: OverlapParentWaveParams;
}

export interface ConvergentSideSpurParams {
  readonly parent: TrailSpine;
  readonly parentStartS: number;
  readonly parentEndS: number;
  readonly sideSign: -1 | 1;
  readonly spurHalfWidth?: number;
  readonly spurSkirtWidth?: number;
  readonly initialPeakOffsetM?: number;
  /** Signed gentle S-curve meander amplitude (`meanderAmpM * sin^2(pi u) * sin(2 pi u)`). */
  readonly meanderAmpM?: number;
  readonly peakDeltaYM?: number;
  readonly bankingFactor?: number;
  readonly spurTheme?: SideSpurTheme | null;
}

// Module-private scratch arrays for zero-churn convergent SideSpur polyline generation.
const SPUR_RAW_N = SIDE_SPUR_SAMPLE_COUNT + 1;
const SPUR_P_POS_X = new Float64Array(SPUR_RAW_N);
const SPUR_P_POS_Y = new Float64Array(SPUR_RAW_N);
const SPUR_P_POS_Z = new Float64Array(SPUR_RAW_N);
const SPUR_P_YAW = new Float32Array(SPUR_RAW_N);
const SPUR_P_PITCH = new Float32Array(SPUR_RAW_N);
const SPUR_P_BANK = new Float32Array(SPUR_RAW_N);
const SPUR_P_RIGHT_Y = new Float32Array(SPUR_RAW_N);
const SPUR_P_HW = new Float32Array(SPUR_RAW_N);
const SPUR_P_R0_X = new Float64Array(SPUR_RAW_N);
const SPUR_P_R0_Z = new Float64Array(SPUR_RAW_N);
const SPUR_RAW_X = new Float64Array(SPUR_RAW_N);
const SPUR_RAW_Y = new Float64Array(SPUR_RAW_N);
const SPUR_RAW_Z = new Float64Array(SPUR_RAW_N);
const SPUR_RAW_D = new Float32Array(SPUR_RAW_N);
const SPUR_PRELIM_S = new Float64Array(SPUR_RAW_N);
const SPUR_RAW_S = new Float64Array(SPUR_RAW_N);
const SPUR_RAW_YAW = new Float32Array(SPUR_RAW_N);
const SPUR_RAW_PITCH = new Float32Array(SPUR_RAW_N);
const SPUR_RAW_K = new Float32Array(SPUR_RAW_N);
const SPUR_FRAME_SCRATCH: SpineFrameOut = createSpineFrameOut();
const SPUR_START_FRAME_SCRATCH: SpineFrameOut = createSpineFrameOut();
const SPUR_MID_FRAME_SCRATCH: SpineFrameOut = createSpineFrameOut();
const SPUR_END_FRAME_SCRATCH: SpineFrameOut = createSpineFrameOut();

function evalCatmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/**
 * Pure helper generating a C^1/C^2-convergent side-spur polyline splitting from `parent`
 * at `parentStartS` and rejoining at `parentEndS` using an exact `b(u) = sin^2(pi u)` bell
 * with coplanar banked-parent overlap elevation and an iterative `0.9x` peak-offset
 * validation loop (up to 4 retries) enforcing curvature, yaw, pitch, and pine-island bounds.
 */
export function createConvergentSideSpurPolyline(
  params: ConvergentSideSpurParams,
): CustomSpinePolyline | null {
  const { parent, parentStartS, parentEndS, sideSign } = params;
  const spanLp = parentEndS - parentStartS;
  if (
    !Number.isFinite(parentStartS) ||
    !Number.isFinite(parentEndS) ||
    parentStartS < 0 ||
    parentEndS > parent.length ||
    spanLp < 60
  ) {
    return null;
  }

  const spurHalfWidth = params.spurHalfWidth ?? 8.0;
  const spurSkirtWidth = params.spurSkirtWidth ?? 7.0;
  const initialPeakOffsetM = params.initialPeakOffsetM ?? SIDE_SPUR_DEFAULT_PEAK_OFFSET_M;
  const peakDeltaYM = params.peakDeltaYM ?? 0;
  const bankingFactor = params.bankingFactor ?? parent.stage.terrain.bankingFactor;
  const flattenSpurBank = params.spurTheme === 'treeHalfpipe';

  parent.sampleSpineFrame(parentStartS, SPUR_START_FRAME_SCRATCH);
  parent.sampleSpineFrame(parentStartS + 0.5 * spanLp, SPUR_MID_FRAME_SCRATCH);
  parent.sampleSpineFrame(parentEndS, SPUR_END_FRAME_SCRATCH);

  const startHw = Math.min(spurHalfWidth, SPUR_START_FRAME_SCRATCH.halfWidth);
  const endHw = Math.min(spurHalfWidth, SPUR_END_FRAME_SCRATCH.halfWidth);
  const minIslandPeakOffset =
    SPUR_MID_FRAME_SCRATCH.halfWidth + spurHalfWidth + SIDE_SPUR_MIN_ISLAND_GAP_M;

  // Pre-sample parent frames once across the 256 intervals
  for (let j = 0; j < SPUR_RAW_N; j++) {
    const u = j / SIDE_SPUR_SAMPLE_COUNT;
    const sp = parentStartS + u * spanLp;
    parent.sampleSpineFrame(sp, SPUR_FRAME_SCRATCH);
    SPUR_P_POS_X[j] = SPUR_FRAME_SCRATCH.posX;
    SPUR_P_POS_Y[j] = SPUR_FRAME_SCRATCH.posY;
    SPUR_P_POS_Z[j] = SPUR_FRAME_SCRATCH.posZ;
    SPUR_P_YAW[j] = SPUR_FRAME_SCRATCH.yawRad;
    SPUR_P_PITCH[j] = SPUR_FRAME_SCRATCH.pitchRad;
    SPUR_P_BANK[j] = SPUR_FRAME_SCRATCH.bankRad;
    SPUR_P_RIGHT_Y[j] = SPUR_FRAME_SCRATCH.rightY;
    SPUR_P_HW[j] = SPUR_FRAME_SCRATCH.halfWidth;
    SPUR_P_R0_X[j] = Math.cos(SPUR_FRAME_SCRATCH.yawRad);
    SPUR_P_R0_Z[j] = -Math.sin(SPUR_FRAME_SCRATCH.yawRad);
  }

  const defaultMeanderScale = clamp((spanLp - 140) / 100, 0, 1);
  const defaultMeanderSign = (((parent.seed >>> 3) ^ Math.round(parentStartS)) & 1) === 0 ? 1 : -1;
  const requestedMeanderM =
    params.meanderAmpM !== undefined && Number.isFinite(params.meanderAmpM)
      ? params.meanderAmpM
      : defaultMeanderSign * 7.5 * defaultMeanderScale;

  let peakOffsetM = initialPeakOffsetM;
  let meanderAmpM = requestedMeanderM;
  for (let attempt = 0; attempt <= SIDE_SPUR_MAX_RETRIES; attempt++) {
    if (attempt > 0) {
      const scaled = peakOffsetM * SIDE_SPUR_RETRY_SCALE;
      meanderAmpM *= SIDE_SPUR_RETRY_SCALE;
      if (scaled < minIslandPeakOffset) {
        if (peakOffsetM > minIslandPeakOffset + 1e-3) {
          peakOffsetM = minIslandPeakOffset;
        } else if (Math.abs(meanderAmpM) > 0.25) {
          meanderAmpM = 0;
        } else {
          return null;
        }
      } else {
        peakOffsetM = scaled;
      }
    }
    if (peakOffsetM < minIslandPeakOffset - 1e-6) {
      return null;
    }

    // Ensure the S-curve meander never dips back into the parent corridor mid-loop
    const maxSafeMeander = Math.max(
      0,
      (0.75 * peakOffsetM - (SPUR_MID_FRAME_SCRATCH.halfWidth + SIDE_SPUR_OVERLAP_CORE_PAD_M + 2.0)) /
        0.65,
    );
    const effMeanderM = clamp(meanderAmpM, -maxSafeMeander, maxSafeMeander);

    // Pass 1: Preliminary XZ + coplanar banked-parent elevation to locate overlap cores
    let firstClearIdx = -1;
    let lastClearIdx = -1;
    SPUR_PRELIM_S[0] = 0;
    for (let j = 0; j < SPUR_RAW_N; j++) {
      const u = j / SIDE_SPUR_SAMPLE_COUNT;
      const sinPiU = Math.sin(Math.PI * u);
      const b = sinPiU * sinPiU;
      const d = sideSign * peakOffsetM * b + effMeanderM * b * Math.sin(TWO_PI * u);
      SPUR_RAW_D[j] = d;
      const wx = SPUR_P_POS_X[j]! + d * SPUR_P_R0_X[j]!;
      const wz = SPUR_P_POS_Z[j]! + d * SPUR_P_R0_Z[j]!;
      const wy0 = SPUR_P_POS_Y[j]! + d * SPUR_P_RIGHT_Y[j]!;
      SPUR_RAW_X[j] = wx;
      SPUR_RAW_Y[j] = wy0;
      SPUR_RAW_Z[j] = wz;
      if (j > 0) {
        SPUR_PRELIM_S[j] =
          SPUR_PRELIM_S[j - 1]! +
          Math.hypot(
            wx - SPUR_RAW_X[j - 1]!,
            wy0 - SPUR_RAW_Y[j - 1]!,
            wz - SPUR_RAW_Z[j - 1]!,
          );
      }
      if (Math.abs(d) > SPUR_P_HW[j]! + SIDE_SPUR_OVERLAP_CORE_PAD_M) {
        if (firstClearIdx < 0) firstClearIdx = j;
        lastClearIdx = j;
      }
    }

    if (firstClearIdx < 0 || lastClearIdx <= firstClearIdx) {
      return null;
    }

    const prelimTotalLen = SPUR_PRELIM_S[SPUR_RAW_N - 1]!;
    const prelimReliefStart = Math.max(SIDE_SPUR_RELIEF_MIN_START_M, SPUR_PRELIM_S[firstClearIdx]!);
    const prelimReliefEnd = Math.min(
      prelimTotalLen - SIDE_SPUR_RELIEF_MIN_START_M,
      SPUR_PRELIM_S[lastClearIdx]!,
    );
    const prelimAvailSpan = prelimReliefEnd - prelimReliefStart;
    const prelimRampM =
      prelimAvailSpan > 2 ? Math.min(SIDE_SPUR_RELIEF_RAMP_M, prelimAvailSpan * 0.48) : 0;

    // Pass 2: Final coplanar banked-parent overlap elevation + true 3D arc length
    SPUR_RAW_S[0] = 0;
    for (let j = 0; j < SPUR_RAW_N; j++) {
      const sPre = SPUR_PRELIM_S[j]!;
      const reliefRamp =
        prelimRampM > 0
          ? smootherstep(prelimReliefStart, prelimReliefStart + prelimRampM, sPre) *
            (1 - smootherstep(prelimReliefEnd - prelimRampM, prelimReliefEnd, sPre))
          : 0;
      const d = SPUR_RAW_D[j]!;
      const wy =
        SPUR_P_POS_Y[j]! +
        d * SPUR_P_RIGHT_Y[j]! * (1 - reliefRamp) +
        peakDeltaYM * reliefRamp;
      SPUR_RAW_Y[j] = wy;
      if (j > 0) {
        SPUR_RAW_S[j] =
          SPUR_RAW_S[j - 1]! +
          Math.hypot(
            SPUR_RAW_X[j]! - SPUR_RAW_X[j - 1]!,
            wy - SPUR_RAW_Y[j - 1]!,
            SPUR_RAW_Z[j]! - SPUR_RAW_Z[j - 1]!,
          );
      }
    }

    const totalLen = SPUR_RAW_S[SPUR_RAW_N - 1]!;
    if (totalLen < 60) continue;

    // Pass 3: Compute C^1-exact tangents & curvature on the uniform 256-interval raw curve BEFORE
    // allocating LUT arrays (avoids endpoint 1/h stub spikes and zero-allocates on rejected retries).
    const lastRaw = SPUR_RAW_N - 1;
    SPUR_RAW_YAW[0] = SPUR_START_FRAME_SCRATCH.yawRad;
    SPUR_RAW_PITCH[0] = SPUR_START_FRAME_SCRATCH.pitchRad;
    SPUR_RAW_YAW[lastRaw] = SPUR_END_FRAME_SCRATCH.yawRad;
    SPUR_RAW_PITCH[lastRaw] = SPUR_END_FRAME_SCRATCH.pitchRad;

    for (let j = 1; j < lastRaw; j++) {
      const h0 = Math.max(1e-4, SPUR_RAW_S[j]! - SPUR_RAW_S[j - 1]!);
      const h1 = Math.max(1e-4, SPUR_RAW_S[j + 1]! - SPUR_RAW_S[j]!);
      const wPrev = -h1 / (h0 * (h0 + h1));
      const wCurr = (h1 - h0) / (h0 * h1);
      const wNext = h0 / (h1 * (h0 + h1));
      const tx = wPrev * SPUR_RAW_X[j - 1]! + wCurr * SPUR_RAW_X[j]! + wNext * SPUR_RAW_X[j + 1]!;
      const ty = wPrev * SPUR_RAW_Y[j - 1]! + wCurr * SPUR_RAW_Y[j]! + wNext * SPUR_RAW_Y[j + 1]!;
      const tz = wPrev * SPUR_RAW_Z[j - 1]! + wCurr * SPUR_RAW_Z[j]! + wNext * SPUR_RAW_Z[j + 1]!;
      const horizLen = Math.hypot(tx, tz);
      SPUR_RAW_YAW[j] = wrapAngleFast(Math.atan2(-tx, -tz));
      SPUR_RAW_PITCH[j] = Math.atan2(ty, Math.max(1e-6, horizLen));
    }

    let valid = true;
    const maxAllowedKRatio = SIDE_SPUR_MAX_CURVATURE_RATIO;
    const hwCheckDenom = spurHalfWidth + spurSkirtWidth;
    for (let j = 0; j < SPUR_RAW_N; j++) {
      let k: number;
      if (j === 0) {
        const h0 = Math.max(1e-4, SPUR_RAW_S[1]! - SPUR_RAW_S[0]!);
        const h1 = Math.max(1e-4, SPUR_RAW_S[2]! - SPUR_RAW_S[1]!);
        const dy1 = wrapAngleFast(SPUR_RAW_YAW[1]! - SPUR_RAW_YAW[0]!);
        const dy2 = wrapAngleFast(SPUR_RAW_YAW[2]! - SPUR_RAW_YAW[0]!);
        k = (dy1 * (h0 + h1)) / (h0 * h1) - (dy2 * h0) / ((h0 + h1) * h1);
      } else if (j === lastRaw) {
        const h1 = Math.max(1e-4, SPUR_RAW_S[lastRaw]! - SPUR_RAW_S[lastRaw - 1]!);
        const h0 = Math.max(1e-4, SPUR_RAW_S[lastRaw - 1]! - SPUR_RAW_S[lastRaw - 2]!);
        const dy1 = wrapAngleFast(SPUR_RAW_YAW[lastRaw]! - SPUR_RAW_YAW[lastRaw - 1]!);
        const dy2 = wrapAngleFast(SPUR_RAW_YAW[lastRaw]! - SPUR_RAW_YAW[lastRaw - 2]!);
        k = (dy1 * (h0 + h1)) / (h0 * h1) - (dy2 * h1) / ((h0 + h1) * h0);
      } else {
        const h0 = Math.max(1e-4, SPUR_RAW_S[j]! - SPUR_RAW_S[j - 1]!);
        const h1 = Math.max(1e-4, SPUR_RAW_S[j + 1]! - SPUR_RAW_S[j]!);
        const dy0 = wrapAngleFast(SPUR_RAW_YAW[j]! - SPUR_RAW_YAW[j - 1]!);
        const dy1 = wrapAngleFast(SPUR_RAW_YAW[j + 1]! - SPUR_RAW_YAW[j]!);
        k = ((dy0 * h1) / h0 + (dy1 * h0) / h1) / (h0 + h1);
      }
      SPUR_RAW_K[j] = k;

      const yaw = SPUR_RAW_YAW[j]!;
      const pitch = SPUR_RAW_PITCH[j]!;
      if (
        Math.abs(k) * hwCheckDenom > maxAllowedKRatio ||
        Math.abs(yaw) > SIDE_SPUR_MAX_YAW_RAD ||
        pitch < SIDE_SPUR_MIN_PITCH_RAD ||
        pitch > SIDE_SPUR_MAX_PITCH_RAD
      ) {
        valid = false;
        break;
      }
    }

    if (!valid) {
      continue;
    }

    const reliefStartS = Math.max(SIDE_SPUR_RELIEF_MIN_START_M, SPUR_RAW_S[firstClearIdx]!);
    const reliefEndS = Math.min(
      totalLen - SIDE_SPUR_RELIEF_MIN_START_M,
      SPUR_RAW_S[lastClearIdx]!,
    );
    const availReliefSpan = reliefEndS - reliefStartS;
    const reliefRampM =
      availReliefSpan > 2 ? Math.min(SIDE_SPUR_RELIEF_RAMP_M, availReliefSpan * 0.48) : 0;

    // Pass 4: Resample validated polyline by true 3D arc length onto 1.0 m LUT
    const lutStep = SPINE_LUT_STEP_M;
    const lutCount = Math.ceil(totalLen / lutStep) + 1;
    const lastIdx = lutCount - 1;
    const lutPosX = new Float64Array(lutCount);
    const lutPosY = new Float64Array(lutCount);
    const lutPosZ = new Float64Array(lutCount);
    const lutYaw = new Float32Array(lutCount);
    const lutPitch = new Float32Array(lutCount);
    const lutBank = new Float32Array(lutCount);
    const lutCurvature = new Float32Array(lutCount);
    const lutHalfWidth = new Float32Array(lutCount);
    const lutDividerHalfWidth = new Float32Array(lutCount);
    const lutParentS = new Float32Array(lutCount);
    const lutParentD = new Float32Array(lutCount);
    const lutParentYaw = new Float32Array(lutCount);
    const lutParentPitch = new Float32Array(lutCount);
    const lutParentHw = new Float32Array(lutCount);
    const lutParentRightY = new Float32Array(lutCount);

    let j = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let maxHalfWidth = 0;

    for (let i = 0; i < lutCount; i++) {
      const s = i === lastIdx ? totalLen : i * lutStep;
      while (j < SIDE_SPUR_SAMPLE_COUNT - 1 && SPUR_RAW_S[j + 1]! < s) {
        j++;
      }
      const s0 = SPUR_RAW_S[j]!;
      const s1 = SPUR_RAW_S[j + 1]!;
      const t = s1 > s0 + 1e-9 ? clamp((s - s0) / (s1 - s0), 0, 1) : 0;

      if (i === 0) {
        lutPosX[0] = SPUR_START_FRAME_SCRATCH.posX;
        lutPosY[0] = SPUR_START_FRAME_SCRATCH.posY;
        lutPosZ[0] = SPUR_START_FRAME_SCRATCH.posZ;
        lutYaw[0] = SPUR_START_FRAME_SCRATCH.yawRad;
        lutPitch[0] = SPUR_START_FRAME_SCRATCH.pitchRad;
        lutCurvature[0] = SPUR_RAW_K[0]!;
      } else if (i === lastIdx) {
        lutPosX[lastIdx] = SPUR_END_FRAME_SCRATCH.posX;
        lutPosY[lastIdx] = SPUR_END_FRAME_SCRATCH.posY;
        lutPosZ[lastIdx] = SPUR_END_FRAME_SCRATCH.posZ;
        lutYaw[lastIdx] = SPUR_END_FRAME_SCRATCH.yawRad;
        lutPitch[lastIdx] = SPUR_END_FRAME_SCRATCH.pitchRad;
        lutCurvature[lastIdx] = SPUR_RAW_K[lastRaw]!;
      } else {
        const j0 = j > 0 ? j - 1 : 0;
        const j1 = j;
        const j2 = j + 1;
        const j3 = j + 2 < SPUR_RAW_N ? j + 2 : SPUR_RAW_N - 1;
        lutPosX[i] = evalCatmullRom(
          SPUR_RAW_X[j0]!,
          SPUR_RAW_X[j1]!,
          SPUR_RAW_X[j2]!,
          SPUR_RAW_X[j3]!,
          t,
        );
        lutPosY[i] = evalCatmullRom(
          SPUR_RAW_Y[j0]!,
          SPUR_RAW_Y[j1]!,
          SPUR_RAW_Y[j2]!,
          SPUR_RAW_Y[j3]!,
          t,
        );
        lutPosZ[i] = evalCatmullRom(
          SPUR_RAW_Z[j0]!,
          SPUR_RAW_Z[j1]!,
          SPUR_RAW_Z[j2]!,
          SPUR_RAW_Z[j3]!,
          t,
        );
        const rawYaw0 = SPUR_RAW_YAW[j]!;
        lutYaw[i] = wrapAngleFast(rawYaw0 + wrapAngleFast(SPUR_RAW_YAW[j + 1]! - rawYaw0) * t);
        lutPitch[i] = lerp(SPUR_RAW_PITCH[j]!, SPUR_RAW_PITCH[j + 1]!, t);
        lutCurvature[i] = lerp(SPUR_RAW_K[j]!, SPUR_RAW_K[j + 1]!, t);
      }

      const px = lutPosX[i]!;
      const pz = lutPosZ[i]!;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (pz < minZ) minZ = pz;
      if (pz > maxZ) maxZ = pz;

      const uInterp = (j + t) / SIDE_SPUR_SAMPLE_COUNT;
      lutParentS[i] = parentStartS + uInterp * spanLp;
      lutParentD[i] = lerp(SPUR_RAW_D[j]!, SPUR_RAW_D[j + 1]!, t);
      const pYaw0 = SPUR_P_YAW[j]!;
      lutParentYaw[i] = wrapAngleFast(pYaw0 + wrapAngleFast(SPUR_P_YAW[j + 1]! - pYaw0) * t);
      lutParentPitch[i] = lerp(SPUR_P_PITCH[j]!, SPUR_P_PITCH[j + 1]!, t);
      lutParentHw[i] = lerp(SPUR_P_HW[j]!, SPUR_P_HW[j + 1]!, t);
      lutParentRightY[i] = lerp(SPUR_P_RIGHT_Y[j]!, SPUR_P_RIGHT_Y[j + 1]!, t);

      let hw = spurHalfWidth;
      if (s < 16 && startHw < spurHalfWidth) {
        hw = lerp(startHw, spurHalfWidth, smoothstep(0, 16, s));
      } else if (s > totalLen - 16 && endHw < spurHalfWidth) {
        hw = lerp(spurHalfWidth, endHw, smoothstep(totalLen - 16, totalLen, s));
      }
      lutHalfWidth[i] = hw;
      lutDividerHalfWidth[i] = 0;
      if (hw > maxHalfWidth) maxHalfWidth = hw;
    }

    // Compute coplanar banked-parent overlap bank transitioning cleanly into spur bank
    lutBank[0] = SPUR_START_FRAME_SCRATCH.bankRad;
    lutBank[lastIdx] = SPUR_END_FRAME_SCRATCH.bankRad;
    for (let i = 1; i < lastIdx; i++) {
      const s = i * lutStep;
      const reliefRamp =
        reliefRampM > 0
          ? smootherstep(reliefStartS, reliefStartS + reliefRampM, s) *
            (1 - smootherstep(reliefEndS - reliefRampM, reliefEndS, s))
          : 0;
      const deltaYaw = wrapAngleFast(lutYaw[i]! - lutParentYaw[i]!);
      const overlapRightY =
        Math.cos(deltaYaw) * lutParentRightY[i]! +
        Math.sin(deltaYaw) * Math.tan(clamp(lutParentPitch[i]!, -1.0, 1.0));
      const overlapBank = Math.asin(
        clamp(overlapRightY / Math.max(0.25, Math.cos(lutPitch[i]!)), -0.45, 0.45),
      );
      const spurOwnBank = flattenSpurBank
        ? 0
        : clamp(bankingFactor * 20.0 * lutCurvature[i]!, -0.26, 0.26);
      lutBank[i] = lerp(overlapBank, spurOwnBank, reliefRamp);
    }

    return {
      length: totalLen,
      lutStep,
      lutCount,
      lutPosX,
      lutPosY,
      lutPosZ,
      lutYaw,
      lutPitch,
      lutBank,
      lutCurvature,
      lutHalfWidth,
      lutDividerHalfWidth,
      skirtWidth: spurSkirtWidth,
      minX,
      maxX,
      minZ,
      maxZ,
      maxHalfWidth,
      endHalfWidth: endHw,
      peakOffsetM,
      sideSign,
      parentStartS,
      parentEndS,
      reliefStartS,
      reliefEndS,
      reliefRampM,
      lutParentS,
      lutParentD,
      lutParentYaw,
      lutParentPitch,
      lutParentHw,
      overlapParentWaves: parent.getOverlapWaveParams(),
    };
  }

  return null;
}

export type StageRolledMacroFeature =
  | { readonly kind: 'none' }
  | { readonly kind: 'islandDivider' }
  | { readonly kind: 'halfpipe' }
  | {
      readonly kind: 'crevasse';
      readonly crossing: CrevasseCrossingKind;
      readonly bridgeStyle: CrevasseBridgeStyle;
      readonly startS: number;
      readonly endS: number;
      readonly offsetFrac: number;
    }
  | { readonly kind: 'sideSpur'; readonly spurTheme: SideSpurTheme };

export interface StageRolledTerrainFeature {
  readonly macro: StageRolledMacroFeature;
  readonly bankedBerm: boolean;
}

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
  readonly forkContract?: ForkContractInfo | null;
  readonly forkDifficultyRole?: ForkDifficultyRole;
  readonly chapterBeat?: ChapterBeatSpec | null;
  readonly parentTier1History?: readonly MacroFeatureKind[];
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

interface MutableMacroNodes extends SpineMacroNodesView {
  useUpstreamExt: boolean;
  useDownstreamExt: boolean;
  upBoundsMinX: number;
  upBoundsMaxX: number;
  upBoundsMinZ: number;
  upBoundsMaxZ: number;
  downBoundsMinX: number;
  downBoundsMaxX: number;
  downBoundsMinZ: number;
  downBoundsMaxZ: number;
}

interface MutableCorridorSide extends SpineCorridorSideView {
  boundsMinX: number;
  boundsMaxX: number;
  boundsMinZ: number;
  boundsMaxZ: number;
}

/**
 * Computes lateral position x(u) in [-totalSideWidth, +totalSideWidth] using non-linear
 * cubic spacing concentrating triangles across the playable corridor and bank edges.
 */
export function mapRibbonUtoX(u: number, sideTotalWidth: number): number {
  const clampedU = clamp(u, -1, 1);
  return 0.5 * sideTotalWidth * clampedU * (1 + clampedU * clampedU);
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
  readonly forkContract: ForkContractInfo | null;
  readonly forkDifficultyRole: ForkDifficultyRole;
  readonly chapterBeat: ChapterBeatSpec | null;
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
  private spurBermDampStartS = 0;
  private spurBermDampEndS = 0;
  private spurBermDampSideSign: -1 | 0 | 1 = 0;
  readonly featureStartS: number;
  readonly featureEndS: number;
  readonly featureOffsetX: number;
  readonly featureCrevasseCrossing: CrevasseCrossingKind;
  readonly featureBridgeStyle: CrevasseBridgeStyle;
  private readonly endYawRad: number;
  private readonly endPitchRad: number;
  private readonly endHalfWidthValue: number;

  // Instance-private scratch buffers (zero hot-loop heap allocations)
  private readonly scratchFrameA: SpineFrameOut = createSpineFrameOut();
  private readonly scratchFrameB: SpineFrameOut = createSpineFrameOut();
  private readonly scratchFrameC: SpineFrameOut = createSpineFrameOut();
  private readonly halfWidthsScratch = { halfWidth: 0, dividerHalfWidth: 0 };
  private readonly halfpipeFramingScratch: HalfpipeFramingOut = createHalfpipeFramingOut();
  private readonly localHeightScratch = {
    h: 0,
    inCorridor: true,
    inDivider: false,
    dividerMask: 0,
    isInnerFork: false,
    surfacePisteMask: 1,
    inCutoutChasm: false,
    cutoutChasmDepth: 0,
  };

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
    this.forkContract = config.forkContract ?? null;
    this.forkDifficultyRole = config.forkDifficultyRole ?? 'neutral';
    this.chapterBeat = config.chapterBeat ?? null;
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

    if (
      config.parentTier1History !== undefined &&
      !this.isGoalStage &&
      !this.isLevelEntry &&
      !this.isSideSpur
    ) {
      this.tier1CooldownHistory = pushTier1Cooldown(
        config.parentTier1History,
        this.getRealizedMacroFeatureKind(),
      );
    } else {
      this.tier1CooldownHistory = [];
    }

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
      const stageBasePitchDeg =
        0.5 * (config.stage.terrain.pitchDeg[0] + config.stage.terrain.pitchDeg[1]);
      const pacingBudget =
        this.forkContract !== null || this.chapterBeat !== null
          ? composeSegmentBudget(this.forkContract, this.chapterBeat, stageBasePitchDeg)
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
        const curveMult = pacingBudget !== null ? pacingBudget.curveStrengthMult : 1.0;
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

      // Generate pitch roller/crest harmonics (wiring stage rollerAmplitude + gentle summit ramp)
      const basePitchScale = this.isGoalStage
        ? 1.0
        : this.difficultyOverrides !== null
          ? clamp(this.difficultyOverrides.pitchScale, 0.5, 1.35)
          : computeProgressivePitchScale(
              this.startDistanceM,
              this.progressiveDifficulty,
              difficultyTuning,
            );
      const pitchScale =
        !this.isGoalStage && pacingBudget !== null && pacingBudget.pitchScaleMult !== 1.0
          ? clamp(basePitchScale * pacingBudget.pitchScaleMult, 0.5, 1.35)
          : basePitchScale;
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
        if (rawAvoidSpines && rawAvoidSpines.length > 0) {
          const reachMinX = config.startPosX - this.length - 260;
          const reachMaxX = config.startPosX + this.length + 260;
          const reachMinZ = config.startPosZ - this.length - 260;
          const reachMaxZ = config.startPosZ + 260;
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
            ctx.avoidSpines.push(other);
            avoidCount++;
          }
        }
        ctx.avoidCount = avoidCount;
        if (avoidCount > ctx.avoidInitSideSign.length) {
          const cap = Math.max(64, avoidCount * 2);
          ctx.avoidInitSideSign = new Int8Array(cap);
          ctx.avoidIsTwin = new Uint8Array(cap);
        }
        let hasTwinInAvoid = false;
        if (avoidCount > 0) {
          const sR0X = Math.cos(config.startYawRad);
          const sR0Z = -Math.sin(config.startYawRad);
          for (let a = 0; a < avoidCount; a++) {
            const other = ctx.avoidSpines[a]!;
            other.projectXZ(config.startPosX, config.startPosZ, BUILD_AVOID_PROJ_SCRATCH);
            const dot =
              (config.startPosX - BUILD_AVOID_PROJ_SCRATCH.spineX) * sR0X +
              (config.startPosZ - BUILD_AVOID_PROJ_SCRATCH.spineZ) * sR0Z;
            ctx.avoidInitSideSign[a] = Math.abs(dot) > 1.0 ? (dot >= 0 ? -1 : 1) : 0;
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
            ctx.avoidIsTwin[a] = isTwin ? 1 : 0;
            if (
              isTwin &&
              config.parentId != null &&
              other.parentId != null &&
              config.parentId === other.parentId
            ) {
              hasTwinInAvoid = true;
            }
          }
        }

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
        ctx.basePitchRad = basePitchDeg * DEG_TO_RAD;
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
      ? this.buildEmptyMacroNodes()
      : this.buildMacroNodes(useUpstreamExt);

    // Build Model 3 curvature-clamped 2D side corridor kernel chains (zero caustics, |A|/R <= 0.82)
    if (this.isSideSpur) {
      const innerSideSign: -1 | 1 = this.sideSpurSideSign > 0 ? -1 : 1;
      this._corridorLeft =
        innerSideSign === -1
          ? this.buildEmptyCorridorSide(-1)
          : this.buildCorridorSide(-1, this.landscape.left, false);
      this._corridorRight =
        innerSideSign === 1
          ? this.buildEmptyCorridorSide(1)
          : this.buildCorridorSide(1, this.landscape.right, false);
    } else {
      this._corridorLeft = this.buildCorridorSide(-1, this.landscape.left, useUpstreamExt);
      this._corridorRight = this.buildCorridorSide(1, this.landscape.right, useUpstreamExt);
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
    if (!this.isSideSpur) return HALFPIPE_ENVELOPE_RAMP_M;
    const span = Math.max(0, this.featureEndS - this.featureStartS);
    return Math.min(HALFPIPE_ENVELOPE_RAMP_M, Math.max(10, span * 0.35));
  }

  sampleSpurReliefRamp(s: number): number {
    if (!this.isSideSpur) return 1;
    if (this.spurReliefRampM <= 0 || this.spurReliefEndS <= this.spurReliefStartS + 1) return 0;
    return (
      smootherstep(this.spurReliefStartS, this.spurReliefStartS + this.spurReliefRampM, s) *
      (1 - smootherstep(this.spurReliefEndS - this.spurReliefRampM, this.spurReliefEndS, s))
    );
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

  private buildEmptyMacroNodes(): MutableMacroNodes {
    return {
      count: 0,
      posX: new Float64Array(0),
      posY: new Float64Array(0),
      posZ: new Float64Array(0),
      fwdX: new Float32Array(0),
      fwdY: new Float32Array(0),
      fwdZ: new Float32Array(0),
      halfWidth: new Float32Array(0),
      useUpstreamExt: false,
      useDownstreamExt: false,
      upExtCount: 0,
      upExtX: new Float64Array(0),
      upExtY: new Float64Array(0),
      upExtZ: new Float64Array(0),
      upExtFwdX: 0,
      upExtFwdY: 0,
      upExtFwdZ: -1,
      upExtHalfWidth: 0,
      upBoundsMinX: Infinity,
      upBoundsMaxX: -Infinity,
      upBoundsMinZ: Infinity,
      upBoundsMaxZ: -Infinity,
      downExtCount: 0,
      downExtX: new Float64Array(0),
      downExtY: new Float64Array(0),
      downExtZ: new Float64Array(0),
      downExtFwdX: 0,
      downExtFwdY: 0,
      downExtFwdZ: -1,
      downExtHalfWidth: 0,
      downBoundsMinX: Infinity,
      downBoundsMaxX: -Infinity,
      downBoundsMinZ: Infinity,
      downBoundsMaxZ: -Infinity,
    };
  }

  private buildEmptyCorridorSide(sideSign: -1 | 1): MutableCorridorSide {
    return {
      sideSign,
      count: 0,
      posX: new Float64Array(0),
      posZ: new Float64Array(0),
      radius: new Float32Array(0),
      invRadiusSq: new Float32Array(0),
      kernelWeight: new Float32Array(0),
      ampMag: new Float32Array(0),
      boundsMinX: Infinity,
      boundsMaxX: -Infinity,
      boundsMinZ: Infinity,
      boundsMaxZ: -Infinity,
    };
  }

  private buildMacroNodes(useUpstreamExt: boolean): MutableMacroNodes {
    const count = Math.max(4, Math.round(this.length / MACRO_NODE_STEP_M));
    const step = this.length / count;
    const posX = new Float64Array(count);
    const posY = new Float64Array(count);
    const posZ = new Float64Array(count);
    const fwdX = new Float32Array(count);
    const fwdY = new Float32Array(count);
    const fwdZ = new Float32Array(count);
    const halfWidth = new Float32Array(count);

    const lastIdx = this.lutCount - 1;
    const invLutStep = 1 / this.lutStep;
    for (let i = 0; i < count; i++) {
      const s = (i + 0.5) * step;
      const fIdx = s * invLutStep;
      const i0 = Math.min(lastIdx - 1, Math.floor(fIdx));
      const i1 = i0 + 1;
      const s0 = i0 * this.lutStep;
      const s1 = i1 === lastIdx ? this.length : i1 * this.lutStep;
      const t = clamp((s - s0) / Math.max(1e-6, s1 - s0), 0, 1);

      const yaw0 = this.lutYaw[i0]!;
      const yawRad = wrapAngleFast(yaw0 + wrapAngleFast(this.lutYaw[i1]! - yaw0) * t);
      const pitchRad = lerp(this.lutPitch[i0]!, this.lutPitch[i1]!, t);
      const cosP = Math.cos(pitchRad);

      posX[i] = lerp(this.lutPosX[i0]!, this.lutPosX[i1]!, t);
      posY[i] = lerp(this.lutPosY[i0]!, this.lutPosY[i1]!, t);
      posZ[i] = lerp(this.lutPosZ[i0]!, this.lutPosZ[i1]!, t);
      fwdX[i] = -cosP * Math.sin(yawRad);
      fwdY[i] = Math.sin(pitchRad);
      fwdZ[i] = -cosP * Math.cos(yawRad);
      halfWidth[i] = lerp(this.lutHalfWidth[i0]!, this.lutHalfWidth[i1]!, t);
    }

    const extCount = Math.floor(MACRO_LEAF_EXTENSION_M / MACRO_NODE_STEP_M);
    const upExtX = new Float64Array(extCount);
    const upExtY = new Float64Array(extCount);
    const upExtZ = new Float64Array(extCount);
    const upYaw = this.lutYaw[0]!;
    const upPitch = this.lutPitch[0]!;
    const upCosP = Math.cos(upPitch);
    const upFwdX = -upCosP * Math.sin(upYaw);
    const upFwdY = Math.sin(upPitch);
    const upFwdZ = -upCosP * Math.cos(upYaw);
    const upHw = this.lutHalfWidth[0]!;
    const upBaseX = this.lutPosX[0]!;
    const upBaseY = this.lutPosY[0]!;
    const upBaseZ = this.lutPosZ[0]!;
    let upMinX = Infinity;
    let upMaxX = -Infinity;
    let upMinZ = Infinity;
    let upMaxZ = -Infinity;
    for (let i = 0; i < extCount; i++) {
      const ds = -((i + 0.5) * MACRO_NODE_STEP_M);
      const px = upBaseX + upFwdX * ds;
      const py = upBaseY + upFwdY * ds;
      const pz = upBaseZ + upFwdZ * ds;
      upExtX[i] = px;
      upExtY[i] = py;
      upExtZ[i] = pz;
      if (px < upMinX) upMinX = px;
      if (px > upMaxX) upMaxX = px;
      if (pz < upMinZ) upMinZ = pz;
      if (pz > upMaxZ) upMaxZ = pz;
    }

    const downExtX = new Float64Array(extCount);
    const downExtY = new Float64Array(extCount);
    const downExtZ = new Float64Array(extCount);
    const dnYaw = this.lutYaw[lastIdx]!;
    const dnPitch = this.lutPitch[lastIdx]!;
    const dnCosP = Math.cos(dnPitch);
    const dnFwdX = -dnCosP * Math.sin(dnYaw);
    const dnFwdY = Math.sin(dnPitch);
    const dnFwdZ = -dnCosP * Math.cos(dnYaw);
    const dnHw = this.lutHalfWidth[lastIdx]!;
    const dnBaseX = this.lutPosX[lastIdx]!;
    const dnBaseY = this.lutPosY[lastIdx]!;
    const dnBaseZ = this.lutPosZ[lastIdx]!;
    let dnMinX = Infinity;
    let dnMaxX = -Infinity;
    let dnMinZ = Infinity;
    let dnMaxZ = -Infinity;
    for (let i = 0; i < extCount; i++) {
      const ds = (i + 0.5) * MACRO_NODE_STEP_M;
      const px = dnBaseX + dnFwdX * ds;
      const py = dnBaseY + dnFwdY * ds;
      const pz = dnBaseZ + dnFwdZ * ds;
      downExtX[i] = px;
      downExtY[i] = py;
      downExtZ[i] = pz;
      if (px < dnMinX) dnMinX = px;
      if (px > dnMaxX) dnMaxX = px;
      if (pz < dnMinZ) dnMinZ = pz;
      if (pz > dnMaxZ) dnMaxZ = pz;
    }

    return {
      count,
      posX,
      posY,
      posZ,
      fwdX,
      fwdY,
      fwdZ,
      halfWidth,
      useUpstreamExt,
      useDownstreamExt: true,
      upExtCount: extCount,
      upExtX,
      upExtY,
      upExtZ,
      upExtFwdX: upFwdX,
      upExtFwdY: upFwdY,
      upExtFwdZ: upFwdZ,
      upExtHalfWidth: upHw,
      upBoundsMinX: upMinX,
      upBoundsMaxX: upMaxX,
      upBoundsMinZ: upMinZ,
      upBoundsMaxZ: upMaxZ,
      downExtCount: extCount,
      downExtX,
      downExtY,
      downExtZ,
      downExtFwdX: dnFwdX,
      downExtFwdY: dnFwdY,
      downExtFwdZ: dnFwdZ,
      downExtHalfWidth: dnHw,
      downBoundsMinX: dnMinX,
      downBoundsMaxX: dnMaxX,
      downBoundsMinZ: dnMinZ,
      downBoundsMaxZ: dnMaxZ,
    };
  }

  private buildCorridorSide(
    sideSign: -1 | 1,
    spec: SideLandscapeSpec,
    includeUpstreamExt: boolean,
  ): MutableCorridorSide {
    const baseR = this.computeBaseCorridorRadius(spec);
    const spineNodeCount = Math.max(4, Math.round(this.length / CORRIDOR_NODE_STEP_M));
    const stepS = this.length / spineNodeCount;
    const upExtCount = includeUpstreamExt ? 8 : 0;
    const hasFarRim = spec.archetype === 'chasm' && spec.farWallOffsetM !== undefined;
    const farRimCount = hasFarRim ? spineNodeCount : 0;
    const baseCount = upExtCount + spineNodeCount;
    const totalCount = baseCount + farRimCount;

    const posX = new Float64Array(totalCount);
    const posZ = new Float64Array(totalCount);
    const radius = new Float32Array(totalCount);
    const invRadiusSq = new Float32Array(totalCount);
    const kernelWeight = new Float32Array(totalCount);
    const ampMag = new Float32Array(totalCount);
    const forkEnvArr = new Float32Array(totalCount);

    const isInnerForkSide =
      this._fork.isForkChild &&
      (this._fork.forkSide === 'center' ||
        (this._fork.forkSide === 'left' && sideSign === 1) ||
        (this._fork.forkSide === 'right' && sideSign === -1));

    const lastIdx = this.lutCount - 1;
    const invLutStep = 1 / this.lutStep;

    let writeIdx = 0;
    if (upExtCount > 0) {
      const upYaw = this.lutYaw[0]!;
      const upPitch = this.lutPitch[0]!;
      const cosY0 = Math.cos(upYaw);
      const sinY0 = Math.sin(upYaw);
      const cosP0 = Math.cos(upPitch);
      const fwdX0 = -cosP0 * sinY0;
      const fwdZ0 = -cosP0 * cosY0;
      const baseX0 = this.lutPosX[0]!;
      const baseZ0 = this.lutPosZ[0]!;
      const dEff = this.lutHalfWidth[0]! + baseR;
      const amp = Math.min(spec.reliefScale, CORRIDOR_MAX_AMP_TO_RADIUS * baseR);
      const invBaseRSq = 1 / (baseR * baseR);
      for (let i = upExtCount - 1; i >= 0; i--) {
        const ds = -((i + 0.5) * CORRIDOR_NODE_STEP_M);
        posX[writeIdx] = baseX0 + fwdX0 * ds + sideSign * dEff * cosY0;
        posZ[writeIdx] = baseZ0 + fwdZ0 * ds - sideSign * dEff * sinY0;
        radius[writeIdx] = baseR;
        invRadiusSq[writeIdx] = invBaseRSq;
        ampMag[writeIdx] = amp;
        forkEnvArr[writeIdx] = 1.0;
        writeIdx++;
      }
    }

    const farR = 36;
    const invFarRSq = 1 / (farR * farR);
    const farAmp = 18; // |A|/R = 0.50 (gentle <= 42 deg rim)
    const farOffsetBeyondHw =
      (spec.archetype === 'chasm' ? (spec.farWallOffsetM ?? 75) : 75) + 28;

    for (let i = 0; i < spineNodeCount; i++) {
      const s = (i + 0.5) * stepS;
      const fIdx = s * invLutStep;
      const i0 = Math.min(lastIdx - 1, Math.floor(fIdx));
      const i1 = i0 + 1;
      const s0 = i0 * this.lutStep;
      const s1 = i1 === lastIdx ? this.length : i1 * this.lutStep;
      const t = clamp((s - s0) / Math.max(1e-6, s1 - s0), 0, 1);

      const spX = lerp(this.lutPosX[i0]!, this.lutPosX[i1]!, t);
      const spZ = lerp(this.lutPosZ[i0]!, this.lutPosZ[i1]!, t);
      const yaw0 = this.lutYaw[i0]!;
      const yaw = wrapAngleFast(yaw0 + wrapAngleFast(this.lutYaw[i1]! - yaw0) * t);
      const pitch = lerp(this.lutPitch[i0]!, this.lutPitch[i1]!, t);
      const k = lerp(this.lutCurvature[i0]!, this.lutCurvature[i1]!, t);
      const hw = lerp(this.lutHalfWidth[i0]!, this.lutHalfWidth[i1]!, t);
      const dNom = hw + baseR;

      // Medial-safe inner-turn clamp: strictly inside 0.70 * cos(pitch) / |k(s)|
      let dEff = dNom;
      let innerCurvFrac = 0;
      let rXz = Infinity;
      const absK = Math.abs(k);
      if (k * sideSign < 0 && absK > 1e-5) {
        rXz = Math.cos(pitch) / absK;
        const maxInnerOffset = 0.7 * rXz;
        if (maxInnerOffset < dEff) {
          dEff = maxInnerOffset;
        }
        innerCurvFrac = clamp(dEff / Math.max(1, rXz), 0, 0.7);
      }

      // Keep ball inner edge tangential to own piste edge (dEff - rEff >= hw)
      const availR = Math.max(6, dEff - hw);
      const rEff = Math.min(baseR, availR);
      // Enforce strict slope budget |A| / R <= 0.82 (<= 0.85), smoothly attenuated on tight concave inner turns so normalY >= 0.42
      const tightInnerT = smootherstep(0.3, 0.7, innerCurvFrac);
      const slopeBudget = CORRIDOR_MAX_AMP_TO_RADIUS * lerp(1.0, 0.72, tightInnerT);
      const amp = Math.min(spec.reliefScale, slopeBudget * rEff);
      const r0X = Math.cos(yaw);
      const r0Z = -Math.sin(yaw);

      posX[writeIdx] = spX + sideSign * dEff * r0X;
      posZ[writeIdx] = spZ + sideSign * dEff * r0Z;
      radius[writeIdx] = rEff;
      invRadiusSq[writeIdx] = 1 / (rEff * rEff);
      ampMag[writeIdx] = amp;
      forkEnvArr[writeIdx] = this.isSideSpur
        ? smootherstep(18, 52, s) * (1 - smootherstep(this.length - 52, this.length - 18, s))
        : isInnerForkSide
          ? smootherstep(24, 84, s)
          : 1.0;
      writeIdx++;

      // Bounded chasm far rim over [farWallOffsetM, farWallOffsetM + 35]m (negative ampMag encodes positive far-rim lift!)
      // Strictly omitted/faded inside tight inner turns so it never crosses the center of curvature.
      if (hasFarRim) {
        const farIdx = baseCount + i;
        const dFar = hw + farOffsetBeyondHw;
        const innerFade =
          rXz < Infinity ? 1 - smootherstep(0.45, 0.7, dFar / Math.max(1, rXz)) : 1.0;
        posX[farIdx] = spX + sideSign * dFar * r0X;
        posZ[farIdx] = spZ + sideSign * dFar * r0Z;
        radius[farIdx] = farR;
        invRadiusSq[farIdx] = invFarRSq;
        ampMag[farIdx] = -farAmp;
        forkEnvArr[farIdx] = (isInnerForkSide ? smootherstep(40, 100, s) : 1.0) * innerFade;
      }
    }

    // Compute Riemann arc-length weights separately for primary chain [0..baseCount) and optional far rim [baseCount..totalCount)
    let bMinX = Infinity;
    let bMaxX = -Infinity;
    let bMinZ = Infinity;
    let bMaxZ = -Infinity;
    const finalizeRange = (start: number, end: number): void => {
      const len = end - start;
      for (let i = start; i < end; i++) {
        const px = posX[i]!;
        const pz = posZ[i]!;
        const rEff = radius[i]!;
        let segLen = stepS;
        if (len > 1) {
          if (i === start) {
            segLen = Math.hypot(posX[i + 1]! - px, posZ[i + 1]! - pz);
          } else if (i === end - 1) {
            segLen = Math.hypot(px - posX[i - 1]!, pz - posZ[i - 1]!);
          } else {
            const dPrev = Math.hypot(px - posX[i - 1]!, pz - posZ[i - 1]!);
            const dNext = Math.hypot(posX[i + 1]! - px, posZ[i + 1]! - pz);
            segLen = 0.5 * (dPrev + dNext);
          }
          segLen = clamp(segLen, 0.25 * stepS, 1.85 * stepS);
        }
        const kw = RIEMANN_KERNEL_NORM * (segLen / rEff) * forkEnvArr[i]!;
        kernelWeight[i] = kw;
        if (kw > 1e-5) {
          if (px - rEff < bMinX) bMinX = px - rEff;
          if (px + rEff > bMaxX) bMaxX = px + rEff;
          if (pz - rEff < bMinZ) bMinZ = pz - rEff;
          if (pz + rEff > bMaxZ) bMaxZ = pz + rEff;
        }
      }
    };
    finalizeRange(0, baseCount);
    if (farRimCount > 0) {
      finalizeRange(baseCount, totalCount);
    }

    return {
      sideSign,
      count: totalCount,
      posX,
      posZ,
      radius,
      invRadiusSq,
      kernelWeight,
      ampMag,
      boundsMinX: bMinX,
      boundsMaxX: bMaxX,
      boundsMinZ: bMinZ,
      boundsMaxZ: bMaxZ,
    };
  }

  private computeBaseCorridorRadius(spec: SideLandscapeSpec): number {
    switch (spec.archetype) {
      case 'chasm': {
        const minSlopeR = spec.reliefScale / 0.84;
        let baseR = Math.max(minSlopeR, spec.transitionWidth * 2.1, 38);
        if (spec.farWallOffsetM !== undefined) {
          const maxFarR = Math.max(minSlopeR, spec.farWallOffsetM * 0.58);
          baseR = clamp(baseR, minSlopeR, maxFarR);
        }
        return baseR;
      }
      case 'canyonWalls':
        return Math.max(spec.reliefScale / 0.8, spec.transitionWidth * 1.5, 28);
      case 'terracedCliffs':
        return Math.max(spec.reliefScale / 0.72, spec.transitionWidth * 1.5, 36);
      case 'alpineBowl':
        return Math.max(spec.reliefScale / 0.6, spec.transitionWidth * 1.45, 34);
      case 'rollingHills':
      default:
        return Math.max(spec.reliefScale / 0.45, spec.transitionWidth * 1.35, 32);
    }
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
  collectCrestBrows(outBrows: number[]): void {
    outBrows.length = 0;
    for (let i = 10; i < this.lutCount - 14; i += 4) {
      const pBefore = this.lutPitch[i - 6]!;
      const pAfter = this.lutPitch[i + 6]!;
      const dropSlope = (pAfter - pBefore) / (12 * this.lutStep);
      if (dropSlope < -0.0075) {
        const browS = i * this.lutStep;
        if (outBrows.length === 0 || browS - outBrows[outBrows.length - 1]! > 22) {
          outBrows.push(browS);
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

    this.rebaseCorridorSide(this._corridorLeft, deltaX, deltaZ);
    this.rebaseCorridorSide(this._corridorRight, deltaX, deltaZ);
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

  private rebaseCorridorSide(side: MutableCorridorSide, deltaX: number, deltaZ: number): void {
    for (let i = 0; i < side.count; i++) {
      side.posX[i] = side.posX[i]! - deltaX;
      side.posZ[i] = side.posZ[i]! - deltaZ;
    }
    side.boundsMinX -= deltaX;
    side.boundsMaxX -= deltaX;
    side.boundsMinZ -= deltaZ;
    side.boundsMaxZ -= deltaZ;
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
    const posY = lerp(this.lutPosY[i0]!, this.lutPosY[i1]!, t);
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
    out.spineY = this.lutPosY[i0]! + (this.lutPosY[i1]! - this.lutPosY[i0]!) * t;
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

    const posY = this.lutPosY[i0]! + (this.lutPosY[i1]! - this.lutPosY[i0]!) * t;
    const pitchRad = this.lutPitch[i0]! + (this.lutPitch[i1]! - this.lutPitch[i0]!) * t;
    const bankRad = this.lutBank[i0]! + (this.lutBank[i1]! - this.lutBank[i0]!) * t;
    const k = this.lutCurvature[i0]! + (this.lutCurvature[i1]! - this.lutCurvature[i0]!) * t;
    const hw = this.lutHalfWidth[i0]! + (this.lutHalfWidth[i1]! - this.lutHalfWidth[i0]!) * t;
    const divHw =
      this.lutDividerHalfWidth[i0]! +
      (this.lutDividerHalfWidth[i1]! - this.lutDividerHalfWidth[i0]!) * t;
    const rightY = Math.sin(bankRad) * Math.cos(pitchRad);
    const coreH = this.computePisteCoreHeight(clampedS, x, hw, divHw, k, rightY);

    out.heightY = posY + x * rightY + coreH;
    out.dividerHalfWidth = divHw;
    out.inDivider = this.localHeightScratch.inDivider;
    out.dividerMask = this.localHeightScratch.dividerMask;
    out.surfacePisteMask = this.localHeightScratch.surfacePisteMask;
    out.inCutoutChasm = this.localHeightScratch.inCutoutChasm;
    out.cutoutChasmDepth = this.localHeightScratch.cutoutChasmDepth;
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
    return this.evaluatePisteSurfaceWithFrame(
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
    return this.evaluatePisteSurfaceWithFrame(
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
    const absX = Math.abs(x);
    if (absX > hw || (divHw > 0.05 && absX < divHw)) {
      return 'powder';
    }
    if (divHw > 0.1 && this.divider && s >= this.divider.startS && s <= this.divider.endS) {
      return x < 0 ? this.divider.leftLaneSurface : this.divider.rightLaneSurface;
    }
    if (this.pisteFeatureKind === 'halfpipe') {
      const env = this.sampleFeatureEnvelope(s, this.getHalfpipeEnvelopeRampM());
      if (env > 0.25) {
        const framing = computeHalfpipeFraming(hw, this.halfpipeFramingScratch);
        if (absX >= framing.copingInnerX && absX <= framing.copingOuterX) {
          return 'powder';
        }
      }
    } else if (this.pisteFeatureKind === 'powderGully') {
      const env = this.sampleSpurReliefRamp(s);
      if (env > 0.2 && absX <= hw) {
        return 'powder';
      }
    }
    if (this.hasBankedBerms) {
      const k = this.sampleCurvatureAtS(s);
      const seamEnv = smoothstep(2, 12, s) * (1 - smoothstep(this.length - 12, this.length - 2, s));
      const kT = this.sampleBermKT(s, k, seamEnv);
      const xOut = x * (k >= 0 ? 1 : -1);
      if (kT > 0.25 && xOut > hw * 0.82) {
        return 'powder';
      }
    }
    return 'packed';
  }

  /**
   * Continuous [0, 1] piste-interior powder weight for smooth clipmap/grid blending
   * across feature envelopes (powderGully, halfpipe coping, bankedBerm crest, divider lanes)
   * without discrete 0->1 cutoffs at `absX = hw` or `sampleSpurReliefRamp(s) = 0.2`.
   */
  evaluatePistePowderWeight(s: number, x: number, hw: number, divHw: number): number {
    const clampedS = clamp(s, 0, this.length);
    const absX = Math.abs(x);
    let pw = 0;

    if (
      divHw > 0.05 &&
      this.divider &&
      clampedS >= this.divider.startS &&
      clampedS <= this.divider.endS
    ) {
      const divEnv = clamp(divHw / Math.max(0.01, this.divider.maxHalfWidth), 0, 1);
      if (absX < divHw) {
        const tDiv = 1 - absX / divHw;
        const moundW = clamp(divEnv * tDiv * tDiv * (3 - 2 * tDiv), 0, 1);
        if (moundW > pw) pw = moundW;
      }
      const laneSurf = x < 0 ? this.divider.leftLaneSurface : this.divider.rightLaneSurface;
      if (laneSurf === 'powder') {
        const laneFade = absX <= hw ? 1 : 1 - smoothstep(hw, hw + 4.0, absX);
        const laneW = divEnv * laneFade;
        if (laneW > pw) pw = laneW;
      }
    }

    if (this.pisteFeatureKind === 'halfpipe') {
      const env = this.sampleFeatureEnvelope(clampedS, this.getHalfpipeEnvelopeRampM());
      if (env > 1e-4) {
        const framing = computeHalfpipeFraming(hw, this.halfpipeFramingScratch);
        const copingW =
          smoothstep(0.1, 0.45, env) *
          smoothstep(framing.copingInnerX - 0.8, framing.copingInnerX + 0.4, absX) *
          (1 - smoothstep(framing.copingOuterX, framing.copingOuterX + 2.0, absX));
        if (copingW > pw) pw = copingW;
      }
    } else if (this.pisteFeatureKind === 'powderGully') {
      const env = this.sampleSpurReliefRamp(clampedS);
      if (env > pw) pw = env;
    }

    if (this.hasBankedBerms) {
      const k = this.sampleCurvatureAtS(clampedS);
      const seamEnv =
        smoothstep(2, 12, clampedS) *
        (1 - smoothstep(this.length - 12, this.length - 2, clampedS));
      const kT = this.sampleBermKT(clampedS, k, seamEnv);
      const xOut = x * (k >= 0 ? 1 : -1);
      if (kT > 0.1 && xOut > hw * 0.72) {
        const bermPowder =
          smoothstep(0.15, 0.45, kT) *
          smoothstep(hw * 0.76, hw * 0.94, xOut) *
          (1 - smoothstep(hw + 1.0, hw + 6.0, xOut));
        if (bermPowder > pw) pw = bermPowder;
      }
    }

    return clamp(pw, 0, 1);
  }

  setAttachedSpurBermDamp(startS: number, endS: number, sideSign: -1 | 1): void {
    this.spurBermDampStartS = startS;
    this.spurBermDampEndS = endS;
    this.spurBermDampSideSign = sideSign;
  }

  private sampleBermKT(s: number, k: number, seamEnv: number): number {
    if (!this.hasBankedBerms || seamEnv <= 1e-6) return 0;
    let kT = smoothstep(0.0025, 0.0105, Math.abs(k)) * seamEnv;
    if (kT <= 1e-6) return 0;
    if (this.divider !== null) {
      const divEnv =
        smootherstep(this.divider.startS - 18, this.divider.startS, s) *
        (1 - smootherstep(this.divider.endS, this.divider.endS + 18, s));
      kT *= 1 - divEnv;
    }
    if (this.pisteFeatureKind === 'crevasse') {
      const s0 = this.featureStartS;
      const s1 = this.featureEndS;
      const approachFlat =
        smootherstep(s0 - 32, s0 - 10, s) * (1 - smootherstep(s1 + 4, s1 + 14, s));
      kT *= 1 - approachFlat;
    }
    if (this.spurBermDampSideSign !== 0 && (k >= 0 ? 1 : -1) === this.spurBermDampSideSign) {
      const spurEnv =
        smootherstep(this.spurBermDampStartS - 24, this.spurBermDampStartS, s) *
        (1 - smootherstep(this.spurBermDampEndS, this.spurBermDampEndS + 24, s));
      kT *= 1 - spurEnv;
    }
    for (let i = 0; i < this.narrowPinches.length; i++) {
      const p = this.narrowPinches[i]!;
      if (s <= p.startS - 12 || s >= p.endS + 12) continue;
      const pEnv =
        smootherstep(p.startS - 12, p.startS + p.rampM * 0.5, s) *
        (1 - smootherstep(p.endS - p.rampM * 0.5, p.endS + 12, s));
      kT *= 1 - pEnv;
    }
    return kT;
  }

  hasActiveBermAt(s: number, x: number, k: number, hw: number): boolean {
    if (!this.hasBankedBerms || Math.abs(k) <= 0.004 || x * (k >= 0 ? 1 : -1) <= hw * 0.45) {
      return false;
    }
    const seamEnv = smoothstep(2, 12, s) * (1 - smoothstep(this.length - 12, this.length - 2, s));
    return this.sampleBermKT(s, k, seamEnv) > 0.18;
  }

  sampleFeatureEnvelope(s: number, rampM: number): number {
    if (this.featureEndS <= this.featureStartS + 1) return 0;
    return (
      smootherstep(this.featureStartS, this.featureStartS + rampM, s) *
      (1 - smootherstep(this.featureEndS - rampM, this.featureEndS, s))
    );
  }

  private sampleCurvatureAtS(s: number): number {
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
    return this.lutCurvature[i0]! + (this.lutCurvature[i1]! - this.lutCurvature[i0]!) * t;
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
    const effSkirt = isInnerFork ? this.computeInnerForkSkirtWidth(clampedS) : this.skirtWidth;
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
    const effSkirt = isInnerFork ? this.computeInnerForkSkirtWidth(clampedS) : this.skirtWidth;
    this.evaluateSurfaceAtXInternal(clampedS, x, effSkirt, out);
  }

  private computeInnerForkSkirtWidth(s: number): number {
    // Expands smoothly inside the V-wedge divergence gap between nextLeft and nextRight
    const d = Math.max(0, s - 2);
    return Math.min(this.skirtWidth, 0.005 * d * d);
  }

  private computePisteCoreHeight(
    s: number,
    x: number,
    hw: number,
    divHw: number,
    k: number,
    rightY: number,
  ): number {
    const absX = Math.abs(x);
    // Taper mogul bumps to 0 near seams for C0/C1-flush attachment across epsS derivative window
    const seamEnv = smoothstep(2, 12, s) * (1 - smoothstep(this.length - 12, this.length - 2, s));
    const corridorFade = 1 - smoothstep(hw * 0.72, hw, absX);

    let h = 0;
    let inDivider = false;
    let dividerMask = 0;
    let bumpDamp = 1;
    if (divHw > 0.001 && this.divider) {
      const divEnv = clamp(divHw / Math.max(0.01, this.divider.maxHalfWidth), 0, 1);
      bumpDamp *= 1 - 0.9 * divEnv;
      if (absX < divHw) {
        inDivider = true;
        const tDiv = 1 - absX / divHw;
        const hermite = tDiv * tDiv * (3 - 2 * tDiv);
        dividerMask = clamp(divEnv * hermite, 0, 1);
        h += this.divider.maxHeight * dividerMask;
      }
    }

    let surfacePisteMask = 1;
    let inCutoutChasm = false;
    let cutoutChasmDepth = 0;
    const spurReliefRamp = this.isSideSpur ? this.sampleSpurReliefRamp(s) : 1;
    if (this.pisteFeatureKind === 'halfpipe') {
      const env = this.sampleFeatureEnvelope(s, this.getHalfpipeEnvelopeRampM());
      if (env > 1e-6) {
        const framing = computeHalfpipeFraming(hw, this.halfpipeFramingScratch);
        const w = clamp((absX - framing.floorHalfW) / framing.wallRun, 0, 1);
        const wp = Math.pow(w, HALFPIPE_WALL_EXPONENT);
        const phiPipe = wp * wp * (3 - 2 * wp);
        const outerFade = absX <= hw ? 1 : 1 - smoothstep(hw, hw + 10.0, absX);
        h += env * framing.hWall * (phiPipe - 0.37) * outerFade;
        bumpDamp *= 1 - 0.92 * env;
      }
    } else if (this.pisteFeatureKind === 'powderGully') {
      const env = spurReliefRamp;
      if (env > 1e-6) {
        const uBowl = clamp(absX / Math.max(1, hw), 0, 1);
        const oneMinusU2 = 1 - uBowl * uBowl;
        const bowlProfile = oneMinusU2 * oneMinusU2;
        const pillowWave =
          0.42 *
          Math.sin(s * 0.165 + this.pisteWavePhaseA) *
          Math.cos(x * 0.28 + this.pisteWavePhaseB) *
          bowlProfile;
        h += (-SIDE_SPUR_POWDER_GULLY_DEPTH_M * bowlProfile + pillowWave) * env;
        bumpDamp *= 1 - 0.85 * env;
      }
    } else if (this.pisteFeatureKind === 'crevasse') {
      const s0 = this.featureStartS;
      const s1 = this.featureEndS;
      const approachFlat =
        smootherstep(s0 - 32, s0 - 10, s) * (1 - smootherstep(s1 + 4, s1 + 14, s));
      bumpDamp *= 1 - approachFlat;
    }

    if (this.hasBankedBerms && seamEnv > 1e-6) {
      const kT = this.sampleBermKT(s, k, seamEnv);
      if (kT > 1e-6) {
        const signK = k >= 0 ? 1 : -1;
        const xOut = x * signK;
        if (xOut > 0) {
          const v = clamp(xOut / Math.max(1, hw), 0, 1);
          // C2 quintic profile (zero slope at both v=0 and v=1, exact peak derivative 1.875)
          // meets outerFade'(hw)=0 smoothly with zero outer knife-edge ridge.
          const phiBerm = smootherstep(0, 1, v);
          const sameBankSlope = Math.max(0, rightY * signK);
          const hBermMax = Math.min(3.2, Math.max(0, ((0.78 - sameBankSlope) * hw) / 1.875));
          const outerFade = xOut <= hw ? 1 : 1 - smoothstep(hw, hw + 12.0, xOut);
          h += kT * hBermMax * phiBerm * outerFade;
        }
      }
    }

    const waveEnv = this.isSideSpur ? spurReliefRamp : seamEnv;
    if (this.mogulAmplitude > 0.001 && corridorFade > 0 && waveEnv > 0) {
      const m =
        Math.sin(s * 0.31 + this.mogulPhaseA) * Math.cos(x * 0.42 + this.mogulPhaseB);
      h += this.mogulAmplitude * m * corridorFade * waveEnv * bumpDamp;
    }
    if (this.pisteWaveAmplitude > 0.001 && corridorFade > 0 && waveEnv > 0) {
      const rollWave =
        Math.sin(s * 0.11 + this.pisteWavePhaseA + x * 0.07) * 0.55 +
        Math.cos(s * 0.075 + this.pisteWavePhaseB) * Math.sin(x * 0.095 + this.pisteWavePhaseA) * 0.45;
      h += this.pisteWaveAmplitude * rollWave * corridorFade * waveEnv * bumpDamp;
    }

    // Across banked/undulated parent overlap cores (spurReliefRamp < 1), mirror the parent's
    // moguls & slope waves so MountainField's fullHSum/fullCount blend has zero crease.
    if (
      this.isSideSpur &&
      spurReliefRamp < 1 - 1e-6 &&
      this.overlapParentWaves !== null &&
      this.lutParentS !== null &&
      this.lutParentD !== null &&
      this.lutParentYaw !== null &&
      this.lutParentPitch !== null &&
      this.lutParentHw !== null
    ) {
      const pw = this.overlapParentWaves;
      let i0 = Math.floor(s / this.lutStep);
      const maxI0 = this.lutCount - 2;
      if (i0 > maxI0) i0 = maxI0;
      else if (i0 < 0) i0 = 0;
      const i1 = i0 + 1;
      const s0 = i0 * this.lutStep;
      const s1 = i1 === this.lutCount - 1 ? this.length : i1 * this.lutStep;
      const span = s1 - s0;
      const t = span > 1e-6 ? clamp((s - s0) / span, 0, 1) : 0;

      const pS = lerp(this.lutParentS[i0]!, this.lutParentS[i1]!, t);
      const pD = lerp(this.lutParentD[i0]!, this.lutParentD[i1]!, t);
      const pYaw0 = this.lutParentYaw[i0]!;
      const pYaw = wrapAngleFast(pYaw0 + wrapAngleFast(this.lutParentYaw[i1]! - pYaw0) * t);
      const pPitch = lerp(this.lutParentPitch[i0]!, this.lutParentPitch[i1]!, t);
      const pHw = lerp(this.lutParentHw[i0]!, this.lutParentHw[i1]!, t);
      const sYaw0 = this.lutYaw[i0]!;
      const sYaw = wrapAngleFast(sYaw0 + wrapAngleFast(this.lutYaw[i1]! - sYaw0) * t);
      const deltaYaw = wrapAngleFast(sYaw - pYaw);
      const cosP = Math.max(0.25, Math.cos(pPitch));
      const spLocal = clamp(pS + (x * Math.sin(deltaYaw)) / cosP, 0, pw.parentLength);
      const xpLocal = pD + x * Math.cos(deltaYaw);
      const pSeamEnv =
        smoothstep(2, 12, spLocal) *
        (1 - smoothstep(pw.parentLength - 12, pw.parentLength - 2, spLocal));
      const pCorridorFade = 1 - smoothstep(pHw * 0.72, pHw, Math.abs(xpLocal));
      if (pCorridorFade > 0 && pSeamEnv > 0) {
        let pH = 0;
        if (pw.mogulAmplitude > 0.001) {
          pH +=
            pw.mogulAmplitude *
            Math.sin(spLocal * 0.31 + pw.mogulPhaseA) *
            Math.cos(xpLocal * 0.42 + pw.mogulPhaseB) *
            pCorridorFade *
            pSeamEnv;
        }
        if (pw.pisteWaveAmplitude > 0.001) {
          const pRoll =
            Math.sin(spLocal * 0.11 + pw.pisteWavePhaseA + xpLocal * 0.07) * 0.55 +
            Math.cos(spLocal * 0.075 + pw.pisteWavePhaseB) *
              Math.sin(xpLocal * 0.095 + pw.pisteWavePhaseA) *
              0.45;
          pH += pw.pisteWaveAmplitude * pRoll * pCorridorFade * pSeamEnv;
        }
        h += pH * (1 - spurReliefRamp);
      }
    }

    this.localHeightScratch.h = h;
    this.localHeightScratch.inCorridor = absX <= hw && !inDivider;
    this.localHeightScratch.inDivider = inDivider;
    this.localHeightScratch.dividerMask = dividerMask;
    this.localHeightScratch.surfacePisteMask = surfacePisteMask;
    this.localHeightScratch.inCutoutChasm = inCutoutChasm;
    this.localHeightScratch.cutoutChasmDepth = cutoutChasmDepth;
    return h;
  }

  private computeLocalHeight(
    s: number,
    x: number,
    hw: number,
    divHw: number,
    effectiveSkirt: number,
    k: number,
    rightY: number,
  ): number {
    const absX = Math.abs(x);
    const isInnerFork =
      (this._fork.forkSide === 'center' ||
        (this._fork.forkSide === 'left' && x > hw) ||
        (this._fork.forkSide === 'right' && x < -hw)) &&
      this._fork.isForkChild;

    let h = this.computePisteCoreHeight(s, x, hw, divHw, k, rightY);
    if (absX > hw) {
      const excess = absX - hw;
      const denom = isInnerFork ? Math.max(1.5, effectiveSkirt) : Math.max(0.5, this.skirtWidth);
      const tBank = clamp(excess / denom, 0, 1);
      let bankH = 3.6 * tBank * tBank * (3 - 2 * tBank);
      if (isInnerFork) {
        bankH *= smootherstep(0, this._fork.innerWallRampLength, s);
      }
      h += bankH;
    }

    this.localHeightScratch.h = h;
    this.localHeightScratch.isInnerFork = isInnerFork;
    return h;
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
    const centerH = this.computeLocalHeight(
      s,
      x,
      hw,
      divHw,
      effectiveSkirt,
      this.scratchFrameA.curvature,
      this.scratchFrameA.rightY,
    );
    const centerInCorridor = this.localHeightScratch.inCorridor;
    const centerInDivider = this.localHeightScratch.inDivider;
    const centerIsInnerFork = this.localHeightScratch.isInnerFork;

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
    const hSm = this.computeLocalHeight(
      sMinus,
      x,
      this.scratchFrameB.halfWidth,
      this.scratchFrameB.dividerHalfWidth,
      effectiveSkirt,
      this.scratchFrameB.curvature,
      this.scratchFrameB.rightY,
    );
    const hSp = this.computeLocalHeight(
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

    const hXm = this.computeLocalHeight(
      s,
      x - epsX,
      hw,
      divHw,
      effectiveSkirt,
      this.scratchFrameA.curvature,
      this.scratchFrameA.rightY,
    );
    const hXp = this.computeLocalHeight(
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
    out.surfaceType = this.evaluatePisteSurfaceWithFrame(s, x, hw, divHw);
    out.inPlayableCorridor = centerInCorridor;
    out.inDivider = centerInDivider;
    out.isInnerForkSlope = centerIsInnerFork;
  }
}
