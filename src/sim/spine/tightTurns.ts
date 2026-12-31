import { clamp, degToRad, smootherstep } from '../../core/math';
import { SeededRng } from '../../core/rng';
import { sanitizeNonNegativeWeight } from '../../content/stages';
import type { StageTightTurnsSpec, TightTurnMotifKind } from '../../content/types';
import { SAFE_CURVATURE_RATIO, type TightTurnBuildContext } from './spineConstants';

export const TIGHT_TURN_YAW_LIMIT_RAD = degToRad(51);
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
  ctx: TightTurnBuildContext,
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
  const kPeak = (deltaYawRad * invOneMinusR) / len;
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
      integral = 1 - 1.5 * r + r * (t - t2 * t2 * (t2 - 3 * t + 2.5));
    }
    kArr[m] = kArr[m]! + kPeak * p;
    yawArr[m] = yawArr[m]! + deltaYawRad * (integral * invOneMinusR);
  }
  for (let m = m1 + 1; m < halfSteps; m++) {
    yawArr[m] = yawArr[m]! + deltaYawRad;
  }
}

function emitSCurveTrain(
  ctx: TightTurnBuildContext,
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
  ctx: TightTurnBuildContext,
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

export function fillTightTurnTables(
  ctx: TightTurnBuildContext,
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
