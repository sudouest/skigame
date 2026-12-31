import { clamp } from '../../core/math';
import type { SeededRng } from '../../core/rng';
import {
  getRampDef,
  getRampDefByTier,
  rampTriggersPeakFadeCushion,
  resolveRampAerialDeluxeApexChance,
  resolveRampAerialSpeedMult,
  resolveRampTier,
} from '../../content/hazards';
import { getPresentDef, getPresentIdByTier, promotePresentDefId } from '../../content/presents';
import type { PresentTier, RampDef } from '../../content/types';
import { MACRO_SPINE_QUERY_PAD_M, type SpineView } from '../contracts';
import { validateJumpReachability } from '../segmentPacing';
import {
  AIR_DRAG_LINEAR,
  AIR_DRAG_QUADRATIC,
  computeRampLaunchPitchRad,
} from '../skiPhysics';
import type { PlacedRampRecord } from './clearanceLedger';
import {
  AERIAL_ARC_GENTLE,
  AERIAL_ARC_GENTLE_HIGH,
  AERIAL_ARC_STANDARD,
  AERIAL_ARC_STEEP,
  AERIAL_PRESENT_MIN_CLEARANCE_M,
  computePitchedRampHalfLengthM,
  MAX_ARC_STEPS,
  type LayoutBakeContext,
} from './layoutContext';

export function bakeOpenTrailRamps(ctx: LayoutBakeContext, rampRng: SeededRng): number {
  const segment = ctx.segment;
  const ledger = ctx.ledger;
  const rampRules = segment.stage.layout.ramps;
  const fallbackRampDef = getRampDefByTier('standard');
  const effectiveRampChance = clamp(
    segment.stage.terrain.rampChance * ctx.composedBudget.rampChanceMult,
    0,
    0.95,
  );
  if (
    (!rampRules || rampRules.length === 0) &&
    !fallbackRampDef
  ) {
    return 0;
  }
  if (ctx.maxHazardS <= ctx.minContentS + 40) return 0;

  let preferredBigAirRampDef: RampDef | undefined =
    !rampRules || rampRules.length === 0 ? getRampDefByTier('steep') : undefined;
  if (rampRules && rampRules.length > 0) {
    let hasSteep = false;
    let hasStandard = false;
    for (let i = 0; i < rampRules.length; i++) {
      const rule = rampRules[i]!;
      if (!(rule.weight > 0)) continue;
      const def = getRampDef(rule.rampId);
      if (!def) continue;
      if (def.tier === 'steep') {
        hasSteep = true;
        break;
      }
      if (def.tier === 'standard') {
        hasStandard = true;
      }
    }
    if (hasSteep) {
      preferredBigAirRampDef = getRampDefByTier('steep');
    } else if (hasStandard) {
      preferredBigAirRampDef = getRampDefByTier('standard');
    }
  }

  let rampCount = 0;
  const rampSlotSpan = ctx.composedBudget.rampChanceMult > 1.3 ? 58 : 75;
  for (let slotS = ctx.minContentS + 24; slotS < ctx.maxHazardS - 32; slotS += rampSlotSpan) {
    if (!rampRng.nextBool(effectiveRampChance)) continue;
    const rampVariantRng = rampRng.fork(`ramp_var_${segment.id}_${Math.round(slotS)}`);
    const rampRule =
      rampRules && rampRules.length > 0
        ? ctx.pickWeightedRampRule(rampRules, rampVariantRng)
        : undefined;
    let rampDef = (rampRule ? getRampDef(rampRule.rampId) : undefined) ?? fallbackRampDef;
    if (
      ctx.composedBudget.preferSteepRamps &&
      rampVariantRng.nextBool(0.65) &&
      preferredBigAirRampDef
    ) {
      rampDef = preferredBigAirRampDef;
    }
    if (!rampDef) continue;

    const s = clamp(slotS + rampRng.nextRange(-10, 10), ctx.minContentS + 10, ctx.maxHazardS - 30);
    const reach = validateJumpReachability(segment, s, 0, rampDef.id, ctx.courierEnvelope);
    if (!reach.reachableForTargetBand) continue;
    rampDef = getRampDef(reach.recommendedRampId) ?? rampDef;
    const clearAfterM = Math.max(rampDef.landingClearanceM ?? 28, reach.requiredClearanceM);
    if (ledger.overlapsRampWindow(s - 6, s + clearAfterM + 6)) continue;
    if (ledger.overlapsNarrowPinch(s - 6, s + clearAfterM + 6, 6)) continue;
    if (ledger.overlapsSetpieceWindow(s - 6, s + clearAfterM + 6)) continue;
    segment.sampleSpineFrame(s, ctx.scratchFrame);
    const safeX = segment.sampleSafeX(s);
    const x = clamp(
      safeX + rampRng.nextRange(-3.2, 3.2),
      -(ctx.scratchFrame.halfWidth - 3.5),
      ctx.scratchFrame.halfWidth - 3.5,
    );
    if (Math.abs(x) < ctx.scratchFrame.dividerHalfWidth + 2.5) continue;
    if (
      segment.spine.hasActiveBermAt(
        s,
        x,
        ctx.scratchFrame.curvature,
        ctx.scratchFrame.halfWidth,
      )
    ) {
      continue;
    }
    if (ledger.isInsideSpurMouth(s, x, ctx.scratchFrame.halfWidth)) continue;
    if (segment.isNearCrestPocket(s)) continue;
    if (
      segment.stage.terrain.tightTurns !== undefined &&
      ledger.maxAbsCurvatureInSpan(s, s + Math.min(clearAfterM, 34)) > 0.0115
    ) {
      continue;
    }
    segment.sampleSpineFrame(s, ctx.scratchFrame);
    if (ledger.overlapsDeliveryWindow(s - 10, s + clearAfterM + 10)) continue;

    ctx.samplePlacementSurface(s, x, false);
    if (
      ledger.hasOccupationOverlap(ctx.scratchPlacement.posX, ctx.scratchPlacement.posZ, 10) ||
      ledger.overlapsAttachedSideSpur(
        ctx.scratchPlacement.posX,
        ctx.scratchPlacement.posZ,
        x * x,
        rampDef.width * 0.5 + 2.0,
      )
    ) {
      continue;
    }
    const idx = ctx.pools.ramps.add(
      rampDef.id,
      segment.id,
      ctx.scratchPlacement.posX,
      ctx.scratchPlacement.posY,
      ctx.scratchPlacement.posZ,
      ctx.scratchFrame.yawRad,
      ctx.scratchFrame.pitchRad,
      rampDef.width,
      rampDef.length,
      rampDef.height,
      rampDef.lipPitchBoostDeg,
    );
    if (idx >= 0) {
      ledger.addOccupation(idx, ctx.scratchPlacement.posX, ctx.scratchPlacement.posZ, 8);
      ledger.addRampWindow(s - 4, s + clearAfterM);
      if (rampTriggersPeakFadeCushion(rampDef)) {
        ledger.addSteepRampPeakFadeCushion(s + clearAfterM);
      }
      ledger.recordPlacedRamp(
        ctx.scratchPlacement.posX,
        ctx.scratchPlacement.posY,
        ctx.scratchPlacement.posZ,
        ctx.scratchFrame.yawRad,
        ctx.scratchFrame.pitchRad,
        rampDef,
        s,
      );
      rampCount++;
    }
  }
  return rampCount;
}

export function bakeRampAerialPresentsTrack(
  ctx: LayoutBakeContext,
  aerialRng: SeededRng,
): number {
  const selectiveApexShift = ctx.isHarderBranch
    ? ctx.config.forkRewardTuning.hardBranchSelectiveTierShift
    : 0;
  const capAerialDeluxe = ctx.isHarderBranch;
  let presentCount = 0;
  for (let i = 0; i < ctx.ledger.placedRampCount; i++) {
    const ramp = ctx.ledger.placedRamps[i]!;
    const room = ctx.ledger.remainingPresentRoomAtS(ramp.s + 16);
    if (room <= 0) continue;
    presentCount += placeRampAerialPresents(
      ctx,
      ramp,
      aerialRng,
      0,
      undefined,
      capAerialDeluxe,
      selectiveApexShift,
      ctx.isEasierBranch,
      room,
    );
  }
  return presentCount;
}

export function placeRampAerialPresents(
  ctx: LayoutBakeContext,
  ramp: PlacedRampRecord,
  rng: SeededRng,
  tierShift = 0,
  customTiers?: readonly PresentTier[],
  capPromotionAtRare = false,
  selectiveApexShift = 0,
  isEasierBranch = false,
  maxPresents?: number,
): number {
  try {
    return placeRampAerialPresentsInner(
      ctx,
      ramp,
      rng,
      tierShift,
      customTiers,
      capPromotionAtRare,
      selectiveApexShift,
      isEasierBranch,
      maxPresents,
    );
  } finally {
    ctx.rampSpinesScratch.length = 0;
  }
}

function placeRampAerialPresentsInner(
  ctx: LayoutBakeContext,
  ramp: PlacedRampRecord,
  rng: SeededRng,
  tierShift = 0,
  customTiers?: readonly PresentTier[],
  capPromotionAtRare = false,
  selectiveApexShift = 0,
  isEasierBranch = false,
  maxPresents?: number,
): number {
  const rampDef = ramp.rampDef;
  if (!rampDef) return 0;

  const segment = ctx.segment;
  const mountainField = ctx.mountainField;
  const cosY = Math.cos(ramp.yawRad);
  const sinY = Math.sin(ramp.yawRad);
  const cosP = Math.cos(ramp.pitchRad);
  const sinP = Math.sin(ramp.pitchRad);
  const fwdX = -sinY;
  const fwdZ = -cosY;
  const halfL = rampDef.length * 0.5;
  const pitchedHalfL = computePitchedRampHalfLengthM(
    rampDef.length,
    rampDef.height,
    ramp.pitchRad,
  );
  const lipX = ramp.posX + fwdX * pitchedHalfL;
  const lipZ = ramp.posZ + fwdZ * pitchedHalfL;
  const lipY = ramp.posY + rampDef.height * cosP + halfL * sinP;

  const avgPitchDeg =
    0.5 * (segment.stage.terrain.pitchDeg[0] + segment.stage.terrain.pitchDeg[1]);
  const stageCruise = clamp(15.5 + avgPitchDeg * 0.65, 20, 35);
  const rampTier = resolveRampTier(rampDef);
  const speedMult = resolveRampAerialSpeedMult(rampDef);
  const vTarget = stageCruise * speedMult;
  const launchPitch = computeRampLaunchPitchRad(
    vTarget,
    ramp.pitchRad,
    rampDef.height,
    rampDef.length,
    rampDef.lipPitchBoostDeg,
  );

  const cosLP = Math.cos(launchPitch);
  let vx = fwdX * vTarget * cosLP;
  let vy = vTarget * Math.sin(launchPitch);
  let vz = fwdZ * vTarget * cosLP;
  let x = lipX;
  let y = lipY;
  let z = lipZ;

  const dt = 1 / 60;
  const maxClearanceM = (rampDef.landingClearanceM ?? 32) + 8;
  let rampSpines: readonly SpineView[] | undefined;
  if (mountainField !== undefined) {
    const boxPad = maxClearanceM + 8;
    ctx.rampSpinesScratch.length = 0;
    mountainField.collectSpinesInBounds(
      lipX - boxPad,
      lipX + boxPad,
      lipZ - boxPad,
      lipZ + boxPad,
      MACRO_SPINE_QUERY_PAD_M + 30,
      ctx.rampSpinesScratch,
    );
    if (ctx.rampSpinesScratch.length > 0) {
      rampSpines = ctx.rampSpinesScratch;
    }
  }

  let sampleCount = 0;
  let landStep = -1;

  for (let k = 0; k < MAX_ARC_STEPS; k++) {
    let gy = y - 1;
    if (mountainField !== undefined) {
      gy = mountainField.evaluateHeight(x, z, rampSpines);
    } else {
      segment.projectXZ(x, z, ctx.arcProjScratch);
      segment.evaluatePisteHeight(
        ctx.arcProjScratch.s,
        ctx.arcProjScratch.signedX,
        ctx.scratchPiste,
      );
      gy =
        ctx.scratchPiste.heightY +
        ctx.arcProjScratch.longExt * Math.tan(clamp(ctx.arcProjScratch.pitchRad, -1.0, 1.0));
    }

    ctx.arcX[k] = x;
    ctx.arcY[k] = y;
    ctx.arcZ[k] = z;
    ctx.arcGroundY[k] = gy;
    sampleCount = k + 1;

    const horizDist = Math.hypot(x - lipX, z - lipZ);
    if (k > 8 && (y <= gy + 0.45 || horizDist >= maxClearanceM)) {
      landStep = k;
      break;
    }

    vy -= ctx.config.gravityMps2 * dt;
    const airSpd = Math.hypot(vx, vy, vz);
    const airDragFactor = Math.exp(-(AIR_DRAG_LINEAR + AIR_DRAG_QUADRATIC * airSpd) * dt);
    vx *= airDragFactor;
    vy *= airDragFactor;
    vz *= airDragFactor;
    x += vx * dt;
    y += vy * dt;
    z += vz * dt;
  }

  const totalSteps = landStep > 0 ? landStep : sampleCount - 1;
  if (totalSteps < 14) return 0;

  const tiers =
    customTiers ??
    (isEasierBranch
      ? rampTier === 'steep'
        ? AERIAL_ARC_STANDARD
        : AERIAL_ARC_GENTLE
      : rampTier === 'steep'
        ? AERIAL_ARC_STEEP
        : rampTier === 'gentle'
          ? avgPitchDeg >= 22
            ? AERIAL_ARC_GENTLE_HIGH
            : AERIAL_ARC_GENTLE
          : AERIAL_ARC_STANDARD);

  const startIdx = Math.max(4, Math.round(totalSteps * 0.22));
  const endIdx = Math.min(totalSteps - 3, Math.round(totalSteps * 0.78));
  if (endIdx <= startIdx) return 0;

  let placed = 0;
  const n = tiers.length;
  const count =
    maxPresents !== undefined ? Math.min(n, Math.max(0, maxPresents)) : n;
  if (count <= 0) return 0;
  const apexOrigIdx = Math.floor(n * 0.5);
  const midOutIdx = Math.floor(count * 0.5);
  for (let i = 0; i < count; i++) {
    const origIdx =
      count === n
        ? i
        : count === 1
          ? apexOrigIdx
          : (count & 1) === 1 && i === midOutIdx
            ? apexOrigIdx
            : Math.round((i * (n - 1)) / (count - 1));
    const t = n > 1 ? origIdx / (n - 1) : 0.5;
    const stepIdx = Math.round(startIdx + (endIdx - startIdx) * t);
    const presentY = ctx.arcY[stepIdx]! + 0.5;
    const groundY = ctx.arcGroundY[stepIdx]!;
    if (presentY < groundY + AERIAL_PRESENT_MIN_CLEARANCE_M) continue;

    const px = ctx.arcX[stepIdx]!;
    const pz = ctx.arcZ[stepIdx]!;
    let nx = 0;
    let ny = 1;
    let nz = 0;
    if (mountainField !== undefined) {
      const m = mountainField.evaluate(px, pz, ctx.scratchMountain, rampSpines);
      nx = m.normalX;
      ny = m.normalY;
      nz = m.normalZ;
    }

    let baseDefId: string = getPresentIdByTier(tiers[origIdx]!);
    const isApex = origIdx === apexOrigIdx;
    if (customTiers) {
      if (isApex && (tierShift > 0 || selectiveApexShift > 0) && rng.nextBool(0.2)) {
        baseDefId = getPresentIdByTier('deluxe');
      }
    } else if (!isEasierBranch && origIdx === 2) {
      const deluxeChance = resolveRampAerialDeluxeApexChance(rampDef);
      if (deluxeChance > 0 && rng.nextBool(deluxeChance)) {
        baseDefId = getPresentIdByTier('deluxe');
      }
    }
    let aerialDefId =
      tierShift > 0
        ? promotePresentDefId(baseDefId, tierShift, capPromotionAtRare ? 'rare' : undefined)
        : baseDefId;
    if (selectiveApexShift > 0 && isApex) {
      aerialDefId = promotePresentDefId(aerialDefId, selectiveApexShift, 'rare');
    }
    const addedIdx = ctx.pools.presents.add(
      aerialDefId,
      segment.id,
      px,
      presentY,
      pz,
      rng.nextRange(0, Math.PI * 2),
      nx,
      ny,
      nz,
    );
    if (addedIdx >= 0) {
      ctx.ledger.recordPlacedPresentAtS(
        ramp.s + 16,
        getPresentDef(aerialDefId)?.basePoints ?? 50,
      );
      placed++;
    }
  }
  return placed;
}
