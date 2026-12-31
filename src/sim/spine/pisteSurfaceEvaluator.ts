import { clamp, lerp, smoothstep, smootherstep } from '../../core/math';
import type { PisteSurfaceType } from '../../content/types';
import { computeHalfpipeFraming, type HalfpipeFramingOut } from './halfpipeGeometry';
import {
  HALFPIPE_ENVELOPE_RAMP_M,
  HALFPIPE_WALL_EXPONENT,
  SIDE_SPUR_POWDER_GULLY_DEPTH_M,
  wrapAngleFast,
  type IslandDividerConfig,
  type NarrowPinchSpan,
  type OverlapParentWaveParams,
} from './spineConstants';

export interface PisteLocalHeightScratch {
  h: number;
  inCorridor: boolean;
  inDivider: boolean;
  dividerMask: number;
  isInnerFork: boolean;
  surfacePisteMask: number;
  inCutoutChasm: boolean;
  cutoutChasmDepth: number;
}

export interface PisteSurfaceEvalState {
  readonly length: number;
  readonly skirtWidth: number;
  readonly isSideSpur: boolean;
  readonly spurReliefStartS: number;
  readonly spurReliefEndS: number;
  readonly spurReliefRampM: number;
  readonly divider: IslandDividerConfig | null;
  readonly narrowPinches: readonly NarrowPinchSpan[];
  readonly pisteFeatureKind: 'none' | 'halfpipe' | 'crevasse' | 'powderGully';
  readonly hasBankedBerms: boolean;
  readonly featureStartS: number;
  readonly featureEndS: number;
  readonly mogulPhaseA: number;
  readonly mogulPhaseB: number;
  readonly mogulAmplitude: number;
  readonly pisteWavePhaseA: number;
  readonly pisteWavePhaseB: number;
  readonly pisteWaveAmplitude: number;
  readonly forkIsForkChild: boolean;
  readonly forkSide: 'none' | 'left' | 'center' | 'right';
  readonly forkInnerWallRampLength: number;
  readonly lutStep: number;
  readonly lutCount: number;
  readonly lutYaw: Float32Array;
  readonly lutCurvature: Float32Array;
  readonly lutParentS: Float32Array | null;
  readonly lutParentD: Float32Array | null;
  readonly lutParentYaw: Float32Array | null;
  readonly lutParentPitch: Float32Array | null;
  readonly lutParentHw: Float32Array | null;
  readonly overlapParentWaves: OverlapParentWaveParams | null;
  spurBermDampStartS: number;
  spurBermDampEndS: number;
  spurBermDampSideSign: -1 | 0 | 1;
  readonly halfpipeFramingScratch: HalfpipeFramingOut;
  readonly localHeightScratch: PisteLocalHeightScratch;
}

/**
 * Computes lateral position x(u) in [-totalSideWidth, +totalSideWidth] using non-linear
 * cubic spacing concentrating triangles across the playable corridor and bank edges.
 */
export function mapRibbonUtoX(u: number, sideTotalWidth: number): number {
  const clampedU = clamp(u, -1, 1);
  return 0.5 * sideTotalWidth * clampedU * (1 + clampedU * clampedU);
}

export function getHalfpipeEnvelopeRampM(state: PisteSurfaceEvalState): number {
  if (!state.isSideSpur) return HALFPIPE_ENVELOPE_RAMP_M;
  const span = Math.max(0, state.featureEndS - state.featureStartS);
  return Math.min(HALFPIPE_ENVELOPE_RAMP_M, Math.max(10, span * 0.35));
}

export function sampleSpurReliefRamp(state: PisteSurfaceEvalState, s: number): number {
  if (!state.isSideSpur) return 1;
  if (state.spurReliefRampM <= 0 || state.spurReliefEndS <= state.spurReliefStartS + 1) return 0;
  return (
    smootherstep(state.spurReliefStartS, state.spurReliefStartS + state.spurReliefRampM, s) *
    (1 - smootherstep(state.spurReliefEndS - state.spurReliefRampM, state.spurReliefEndS, s))
  );
}

export function sampleFeatureEnvelope(
  state: PisteSurfaceEvalState,
  s: number,
  rampM: number,
): number {
  if (state.featureEndS <= state.featureStartS + 1) return 0;
  return (
    smootherstep(state.featureStartS, state.featureStartS + rampM, s) *
    (1 - smootherstep(state.featureEndS - rampM, state.featureEndS, s))
  );
}

export function sampleCurvatureAtS(state: PisteSurfaceEvalState, s: number): number {
  const clampedS = clamp(s, 0, state.length);
  let i0 = Math.floor(clampedS / state.lutStep);
  const maxI0 = state.lutCount - 2;
  if (i0 > maxI0) i0 = maxI0;
  else if (i0 < 0) i0 = 0;
  const i1 = i0 + 1;
  const s0 = i0 * state.lutStep;
  const s1 = i1 === state.lutCount - 1 ? state.length : i1 * state.lutStep;
  const span = s1 - s0;
  const t = span > 1e-6 ? clamp((clampedS - s0) / span, 0, 1) : 0;
  return state.lutCurvature[i0]! + (state.lutCurvature[i1]! - state.lutCurvature[i0]!) * t;
}

export function sampleBermKT(
  state: PisteSurfaceEvalState,
  s: number,
  k: number,
  seamEnv: number,
): number {
  if (!state.hasBankedBerms || seamEnv <= 1e-6) return 0;
  let kT = smoothstep(0.0025, 0.0105, Math.abs(k)) * seamEnv;
  if (kT <= 1e-6) return 0;
  if (state.divider !== null) {
    const divEnv =
      smootherstep(state.divider.startS - 18, state.divider.startS, s) *
      (1 - smootherstep(state.divider.endS, state.divider.endS + 18, s));
    kT *= 1 - divEnv;
  }
  if (state.pisteFeatureKind === 'crevasse') {
    const s0 = state.featureStartS;
    const s1 = state.featureEndS;
    const approachFlat =
      smootherstep(s0 - 32, s0 - 10, s) * (1 - smootherstep(s1 + 4, s1 + 14, s));
    kT *= 1 - approachFlat;
  }
  if (state.spurBermDampSideSign !== 0 && (k >= 0 ? 1 : -1) === state.spurBermDampSideSign) {
    const spurEnv =
      smootherstep(state.spurBermDampStartS - 24, state.spurBermDampStartS, s) *
      (1 - smootherstep(state.spurBermDampEndS, state.spurBermDampEndS + 24, s));
    kT *= 1 - spurEnv;
  }
  for (let i = 0; i < state.narrowPinches.length; i++) {
    const p = state.narrowPinches[i]!;
    if (s <= p.startS - 12 || s >= p.endS + 12) continue;
    const pEnv =
      smootherstep(p.startS - 12, p.startS + p.rampM * 0.5, s) *
      (1 - smootherstep(p.endS - p.rampM * 0.5, p.endS + 12, s));
    kT *= 1 - pEnv;
  }
  return kT;
}

export function hasActiveBermAt(
  state: PisteSurfaceEvalState,
  s: number,
  x: number,
  k: number,
  hw: number,
): boolean {
  if (!state.hasBankedBerms || Math.abs(k) <= 0.004 || x * (k >= 0 ? 1 : -1) <= hw * 0.45) {
    return false;
  }
  const seamEnv = smoothstep(2, 12, s) * (1 - smoothstep(state.length - 12, state.length - 2, s));
  return sampleBermKT(state, s, k, seamEnv) > 0.18;
}

export function evaluatePisteSurfaceWithFrame(
  state: PisteSurfaceEvalState,
  s: number,
  x: number,
  hw: number,
  divHw: number,
): PisteSurfaceType {
  const absX = Math.abs(x);
  if (absX > hw || (divHw > 0.05 && absX < divHw)) {
    return 'powder';
  }
  if (divHw > 0.1 && state.divider && s >= state.divider.startS && s <= state.divider.endS) {
    return x < 0 ? state.divider.leftLaneSurface : state.divider.rightLaneSurface;
  }
  if (state.pisteFeatureKind === 'halfpipe') {
    const env = sampleFeatureEnvelope(state, s, getHalfpipeEnvelopeRampM(state));
    if (env > 0.25) {
      const framing = computeHalfpipeFraming(hw, state.halfpipeFramingScratch);
      if (absX >= framing.copingInnerX && absX <= framing.copingOuterX) {
        return 'powder';
      }
    }
  } else if (state.pisteFeatureKind === 'powderGully') {
    const env = sampleSpurReliefRamp(state, s);
    if (env > 0.2 && absX <= hw) {
      return 'powder';
    }
  }
  if (state.hasBankedBerms) {
    const k = sampleCurvatureAtS(state, s);
    const seamEnv = smoothstep(2, 12, s) * (1 - smoothstep(state.length - 12, state.length - 2, s));
    const kT = sampleBermKT(state, s, k, seamEnv);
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
export function evaluatePistePowderWeight(
  state: PisteSurfaceEvalState,
  s: number,
  x: number,
  hw: number,
  divHw: number,
): number {
  const clampedS = clamp(s, 0, state.length);
  const absX = Math.abs(x);
  let pw = 0;

  if (
    divHw > 0.05 &&
    state.divider &&
    clampedS >= state.divider.startS &&
    clampedS <= state.divider.endS
  ) {
    const divEnv = clamp(divHw / Math.max(0.01, state.divider.maxHalfWidth), 0, 1);
    if (absX < divHw) {
      const tDiv = 1 - absX / divHw;
      const moundW = clamp(divEnv * tDiv * tDiv * (3 - 2 * tDiv), 0, 1);
      if (moundW > pw) pw = moundW;
    }
    const laneSurf = x < 0 ? state.divider.leftLaneSurface : state.divider.rightLaneSurface;
    if (laneSurf === 'powder') {
      const laneFade = absX <= hw ? 1 : 1 - smoothstep(hw, hw + 4.0, absX);
      const laneW = divEnv * laneFade;
      if (laneW > pw) pw = laneW;
    }
  }

  if (state.pisteFeatureKind === 'halfpipe') {
    const env = sampleFeatureEnvelope(state, clampedS, getHalfpipeEnvelopeRampM(state));
    if (env > 1e-4) {
      const framing = computeHalfpipeFraming(hw, state.halfpipeFramingScratch);
      const copingW =
        smoothstep(0.1, 0.45, env) *
        smoothstep(framing.copingInnerX - 0.8, framing.copingInnerX + 0.4, absX) *
        (1 - smoothstep(framing.copingOuterX, framing.copingOuterX + 2.0, absX));
      if (copingW > pw) pw = copingW;
    }
  } else if (state.pisteFeatureKind === 'powderGully') {
    const env = sampleSpurReliefRamp(state, clampedS);
    if (env > pw) pw = env;
  }

  if (state.hasBankedBerms) {
    const k = sampleCurvatureAtS(state, clampedS);
    const seamEnv =
      smoothstep(2, 12, clampedS) *
      (1 - smoothstep(state.length - 12, state.length - 2, clampedS));
    const kT = sampleBermKT(state, clampedS, k, seamEnv);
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

export function computeInnerForkSkirtWidth(skirtWidth: number, s: number): number {
  // Expands smoothly inside the V-wedge divergence gap between nextLeft and nextRight
  const d = Math.max(0, s - 2);
  return Math.min(skirtWidth, 0.005 * d * d);
}

export function computePisteCoreHeight(
  state: PisteSurfaceEvalState,
  s: number,
  x: number,
  hw: number,
  divHw: number,
  k: number,
  rightY: number,
): number {
  const absX = Math.abs(x);
  // Taper mogul bumps to 0 near seams for C0/C1-flush attachment across epsS derivative window
  const seamEnv = smoothstep(2, 12, s) * (1 - smoothstep(state.length - 12, state.length - 2, s));
  const corridorFade = 1 - smoothstep(hw * 0.72, hw, absX);

  let h = 0;
  let inDivider = false;
  let dividerMask = 0;
  let bumpDamp = 1;
  if (divHw > 0.001 && state.divider) {
    const divEnv = clamp(divHw / Math.max(0.01, state.divider.maxHalfWidth), 0, 1);
    bumpDamp *= 1 - 0.9 * divEnv;
    if (absX < divHw) {
      inDivider = true;
      const tDiv = 1 - absX / divHw;
      const hermite = tDiv * tDiv * (3 - 2 * tDiv);
      dividerMask = clamp(divEnv * hermite, 0, 1);
      h += state.divider.maxHeight * dividerMask;
    }
  }

  const surfacePisteMask = 1;
  const inCutoutChasm = false;
  const cutoutChasmDepth = 0;
  const spurReliefRamp = state.isSideSpur ? sampleSpurReliefRamp(state, s) : 1;
  if (state.pisteFeatureKind === 'halfpipe') {
    const env = sampleFeatureEnvelope(state, s, getHalfpipeEnvelopeRampM(state));
    if (env > 1e-6) {
      const framing = computeHalfpipeFraming(hw, state.halfpipeFramingScratch);
      const w = clamp((absX - framing.floorHalfW) / framing.wallRun, 0, 1);
      const wp = Math.pow(w, HALFPIPE_WALL_EXPONENT);
      const phiPipe = wp * wp * (3 - 2 * wp);
      const outerFade = absX <= hw ? 1 : 1 - smoothstep(hw, hw + 10.0, absX);
      h += env * framing.hWall * (phiPipe - 0.37) * outerFade;
      bumpDamp *= 1 - 0.92 * env;
    }
  } else if (state.pisteFeatureKind === 'powderGully') {
    const env = spurReliefRamp;
    if (env > 1e-6) {
      const uBowl = clamp(absX / Math.max(1, hw), 0, 1);
      const oneMinusU2 = 1 - uBowl * uBowl;
      const bowlProfile = oneMinusU2 * oneMinusU2;
      const pillowWave =
        0.42 *
        Math.sin(s * 0.165 + state.pisteWavePhaseA) *
        Math.cos(x * 0.28 + state.pisteWavePhaseB) *
        bowlProfile;
      h += (-SIDE_SPUR_POWDER_GULLY_DEPTH_M * bowlProfile + pillowWave) * env;
      bumpDamp *= 1 - 0.85 * env;
    }
  } else if (state.pisteFeatureKind === 'crevasse') {
    const s0 = state.featureStartS;
    const s1 = state.featureEndS;
    const approachFlat =
      smootherstep(s0 - 32, s0 - 10, s) * (1 - smootherstep(s1 + 4, s1 + 14, s));
    bumpDamp *= 1 - approachFlat;
  }

  if (state.hasBankedBerms && seamEnv > 1e-6) {
    const kT = sampleBermKT(state, s, k, seamEnv);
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

  const waveEnv = state.isSideSpur ? spurReliefRamp : seamEnv;
  if (state.mogulAmplitude > 0.001 && corridorFade > 0 && waveEnv > 0) {
    const m =
      Math.sin(s * 0.31 + state.mogulPhaseA) * Math.cos(x * 0.42 + state.mogulPhaseB);
    h += state.mogulAmplitude * m * corridorFade * waveEnv * bumpDamp;
  }
  if (state.pisteWaveAmplitude > 0.001 && corridorFade > 0 && waveEnv > 0) {
    const rollWave =
      Math.sin(s * 0.11 + state.pisteWavePhaseA + x * 0.07) * 0.55 +
      Math.cos(s * 0.075 + state.pisteWavePhaseB) * Math.sin(x * 0.095 + state.pisteWavePhaseA) * 0.45;
    h += state.pisteWaveAmplitude * rollWave * corridorFade * waveEnv * bumpDamp;
  }

  // Across banked/undulated parent overlap cores (spurReliefRamp < 1), mirror the parent's
  // moguls & slope waves so MountainField's fullHSum/fullCount blend has zero crease.
  if (
    state.isSideSpur &&
    spurReliefRamp < 1 - 1e-6 &&
    state.overlapParentWaves !== null &&
    state.lutParentS !== null &&
    state.lutParentD !== null &&
    state.lutParentYaw !== null &&
    state.lutParentPitch !== null &&
    state.lutParentHw !== null
  ) {
    const pw = state.overlapParentWaves;
    let i0 = Math.floor(s / state.lutStep);
    const maxI0 = state.lutCount - 2;
    if (i0 > maxI0) i0 = maxI0;
    else if (i0 < 0) i0 = 0;
    const i1 = i0 + 1;
    const s0 = i0 * state.lutStep;
    const s1 = i1 === state.lutCount - 1 ? state.length : i1 * state.lutStep;
    const span = s1 - s0;
    const t = span > 1e-6 ? clamp((s - s0) / span, 0, 1) : 0;

    const pS = lerp(state.lutParentS[i0]!, state.lutParentS[i1]!, t);
    const pD = lerp(state.lutParentD[i0]!, state.lutParentD[i1]!, t);
    const pYaw0 = state.lutParentYaw[i0]!;
    const pYaw = wrapAngleFast(pYaw0 + wrapAngleFast(state.lutParentYaw[i1]! - pYaw0) * t);
    const pPitch = lerp(state.lutParentPitch[i0]!, state.lutParentPitch[i1]!, t);
    const pHw = lerp(state.lutParentHw[i0]!, state.lutParentHw[i1]!, t);
    const sYaw0 = state.lutYaw[i0]!;
    const sYaw = wrapAngleFast(sYaw0 + wrapAngleFast(state.lutYaw[i1]! - sYaw0) * t);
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

  state.localHeightScratch.h = h;
  state.localHeightScratch.inCorridor = absX <= hw && !inDivider;
  state.localHeightScratch.inDivider = inDivider;
  state.localHeightScratch.dividerMask = dividerMask;
  state.localHeightScratch.surfacePisteMask = surfacePisteMask;
  state.localHeightScratch.inCutoutChasm = inCutoutChasm;
  state.localHeightScratch.cutoutChasmDepth = cutoutChasmDepth;
  return h;
}

export function computeLocalHeight(
  state: PisteSurfaceEvalState,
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
    (state.forkSide === 'center' ||
      (state.forkSide === 'left' && x > hw) ||
      (state.forkSide === 'right' && x < -hw)) &&
    state.forkIsForkChild;

  let h = computePisteCoreHeight(state, s, x, hw, divHw, k, rightY);
  if (absX > hw) {
    const excess = absX - hw;
    const denom = isInnerFork ? Math.max(1.5, effectiveSkirt) : Math.max(0.5, state.skirtWidth);
    const tBank = clamp(excess / denom, 0, 1);
    let bankH = 3.6 * tBank * tBank * (3 - 2 * tBank);
    if (isInnerFork) {
      bankH *= smootherstep(0, state.forkInnerWallRampLength, s);
    }
    h += bankH;
  }

  state.localHeightScratch.h = h;
  state.localHeightScratch.isInnerFork = isInnerFork;
  return h;
}
