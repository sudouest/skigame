import { clamp, degToRad, lerp, smoothstep, smootherstep } from '../../core/math';
import { GOAL_STAGE_HALF_WIDTH_M, GOAL_WIDEN_RAMP_M } from '../../content/campaignLevels';
import { createSpineProjectionOut, type SpineProjectionOut, type SpineView } from '../contracts';
import {
  DEG_TO_RAD,
  MACRO_LEAF_EXTENSION_M,
  SAFE_CURVATURE_RATIO,
  wrapAngleFast,
} from './spineConstants';
import { TIGHT_TURN_YAW_LIMIT_RAD } from './tightTurns';

const AVOID_EVAL_STEP_M = 6;
const SIBLING_TARGET_CLEARANCE_M = 58;
const COUSIN_TARGET_CLEARANCE_M = 58;
const AVOID_LOOKAHEAD_M = 48;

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

const PITCH_WAVE_FREQ_B = 1.65;
const PITCH_WAVE_FREQ_C = 2.15;
const PITCH_WAVE_WEIGHT_A = 0.62;
const PITCH_WAVE_WEIGHT_B = 0.28;
const PITCH_WAVE_WEIGHT_C = 0.10;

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
export const SPINE_BUILD_CTX = {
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
  avoidSpines: [] as SpineView[],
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
  pitchFlatRampStartS: 0.5,
  pitchFlatFullS: 0.5,
  pitchFlatEndS: 0.5,
  pitchFlatRampOutEndS: 0.5,
};
export type SpineBuildContext = typeof SPINE_BUILD_CTX;

export const BUILD_AVOID_PROJ_SCRATCH: SpineProjectionOut = createSpineProjectionOut();
const BUILD_AVOID_LOOK_PROJ_SCRATCH: SpineProjectionOut = createSpineProjectionOut();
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
      smootherstep(ctx.pitchFlatRampStartS, ctx.pitchFlatFullS, s) *
      (1 - smootherstep(ctx.pitchFlatEndS, ctx.pitchFlatRampOutEndS, s));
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
export function integrateSpineLut(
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
