import { clamp, lerp, smoothstep, smootherstep } from '../../core/math';
import { SeededRng } from '../../core/rng';
import type { SideSpurTheme } from '../../content/types';
import { createSpineFrameOut, type SpineFrameOut } from '../contracts';
import {
  computeHalfpipeFraming,
  createHalfpipeFramingOut,
  type HalfpipeFramingOut,
} from './halfpipeGeometry';
import {
  SIDE_SPUR_DEFAULT_PEAK_OFFSET_M,
  SIDE_SPUR_MAX_CURVATURE_RATIO,
  SIDE_SPUR_MAX_PITCH_RAD,
  SIDE_SPUR_MAX_RETRIES,
  SIDE_SPUR_MAX_YAW_RAD,
  SIDE_SPUR_MIN_ISLAND_GAP_M,
  SIDE_SPUR_MIN_PITCH_RAD,
  SIDE_SPUR_OVERLAP_CORE_PAD_M,
  SIDE_SPUR_RELIEF_MIN_START_M,
  SIDE_SPUR_RELIEF_RAMP_M,
  SIDE_SPUR_RETRY_SCALE,
  SIDE_SPUR_SAMPLE_COUNT,
  SPINE_LUT_STEP_M,
  TWO_PI,
  wrapAngleFast,
  type ConvergentSideSpurParent,
  type CustomSpinePolyline,
  type SideSpurOverlapSource,
  type SideSpurWeaveSource,
} from './spineConstants';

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
  spur: SideSpurOverlapSource,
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
  spur: SideSpurOverlapSource,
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
const SPUR_HALFPIPE_FRAMING_SCRATCH: HalfpipeFramingOut = createHalfpipeFramingOut();

/**
 * Computes the deterministic, isolated weaving path shared between `TrailSegment`'s `safeX`
 * spline and `LayoutEngine.bakeSideSpur`'s left/right present placements.
 * Pass a preallocated `out` scratch in hot paths for zero heap allocations.
 */
export function computeSideSpurWeavePath(
  spur: SideSpurWeaveSource,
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
    const framing = computeHalfpipeFraming(hw, SPUR_HALFPIPE_FRAMING_SCRATCH);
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

export interface ConvergentSideSpurParams {
  readonly parent: ConvergentSideSpurParent;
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
