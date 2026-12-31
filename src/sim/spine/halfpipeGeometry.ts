import { clamp } from '../../core/math';
import { SeededRng } from '../../core/rng';
import {
  HALFPIPE_FLOOR_HALF_W_M,
  HALFPIPE_MAX_OUTER_X_M,
  HALFPIPE_REF_WALL_HEIGHT_M,
  HALFPIPE_REF_WALL_RUN_M,
  HALFPIPE_WEAVE_HALF_PERIOD_M,
  type HalfpipeWeaveSpineInput,
} from './spineConstants';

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
  spine: HalfpipeWeaveSpineInput,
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
  return path.startSign === 1 ? -1 : 1;
}
