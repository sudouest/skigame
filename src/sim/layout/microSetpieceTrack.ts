import { clamp } from '../../core/math';
import type { SeededRng } from '../../core/rng';
import {
  getHazardDefByRole,
  getRampDef,
  getRampDefByTier,
  rampTriggersPeakFadeCushion,
} from '../../content/hazards';
import {
  demotePresentDefIdOneTier,
  getPresentDef,
  getPresentIdByTier,
  promotePresentDefId,
} from '../../content/presents';
import type { PresentTier } from '../../content/types';
import { isPointAtCrevasseCutout } from '../crevasseFissure';
import {
  planSegmentMicroSetpieces,
  type PlannedMicroSetpiece,
} from '../segmentPacing';
import {
  STANDARD_SLALOM_GATE_HALF_WIDTH_M,
  type LayoutBakeContext,
} from './layoutContext';

export interface MicroSetpieceCounts {
  readonly hazardCount: number;
  readonly presentCount: number;
  readonly rampCount: number;
  readonly slalomGateCount: number;
}

export function bakeMicroSetpieces(
  ctx: LayoutBakeContext,
  setpieceRng: SeededRng,
  gateTierRng: SeededRng,
): MicroSetpieceCounts {
  const segment = ctx.segment;
  const ledger = ctx.ledger;
  const fr = ctx.config.forkRewardTuning;
  const plannedSetpieces = planSegmentMicroSetpieces(
    segment,
    ledger.deliveryPositions,
    ledger.deliveryBlockedWindows,
    ctx.composedBudget.preferredSetpiece,
    setpieceRng,
    ctx.courierEnvelope,
  );
  segment.appliedSetpieces = plannedSetpieces;

  const selectiveTierShift = ctx.isHarderBranch ? fr.hardBranchSelectiveTierShift : 0;
  const setpieceGateChance = ctx.isHarderBranch
    ? fr.hardBranchSetpieceGateChance
    : ctx.isEasierBranch
      ? fr.easyBranchSetpieceGateChance
      : fr.neutralBranchSetpieceGateChance;

  let hazardCount = 0;
  let presentCount = 0;
  let rampCount = 0;
  let slalomGateCount = 0;

  for (let i = 0; i < plannedSetpieces.length; i++) {
    const sp = plannedSetpieces[i]!;
    const spCounts = placeMicroSetpiece(
      ctx,
      sp,
      setpieceRng,
      selectiveTierShift,
      setpieceGateChance,
      gateTierRng,
    );
    hazardCount += spCounts.hazardCount;
    presentCount += spCounts.presentCount;
    rampCount += spCounts.rampCount;
    slalomGateCount += spCounts.slalomGateCount;
    if (
      sp.kind !== 'crevasse_vista_sprint' ||
      segment.spine.pisteFeatureKind !== 'crevasse'
    ) {
      ledger.addSetpieceWindow(sp.startS, sp.endS);
    }
  }

  return { hazardCount, presentCount, rampCount, slalomGateCount };
}

function placeMicroSetpiece(
  ctx: LayoutBakeContext,
  setpiece: PlannedMicroSetpiece,
  rng: SeededRng,
  selectiveTierShift: number,
  setpieceGateChance: number,
  gateTierRng: SeededRng,
): MicroSetpieceCounts {
  const segment = ctx.segment;
  const ledger = ctx.ledger;
  let hazardCount = 0;
  let presentCount = 0;
  let rampCount = 0;
  let slalomGateCount = 0;
  const gateHalfWidth = STANDARD_SLALOM_GATE_HALF_WIDTH_M;

  const tryAddGift = (s: number, x: number, baseTier: PresentTier): boolean => {
    if (s <= 18 || s >= segment.length - 16) return false;
    if (ledger.remainingPresentRoomAtS(s) <= 0) return false;
    if (ledger.overlapsRampWindow(s - 3, s + 3)) return false;
    segment.sampleSpineFrame(s, ctx.scratchFrame);
    const hw = ctx.scratchFrame.halfWidth;
    const divHw = ctx.scratchFrame.dividerHalfWidth;
    const clampedX = clamp(x, -(hw - 2.0), hw - 2.0);
    if (divHw > 0.1 && Math.abs(clampedX) < divHw + 1.5) return false;
    if (segment.spine.hasActiveBermAt(s, clampedX, ctx.scratchFrame.curvature, hw)) return false;
    const wx = ctx.scratchFrame.posX + clampedX * ctx.scratchFrame.rightX;
    const wz = ctx.scratchFrame.posZ + clampedX * ctx.scratchFrame.rightZ;
    if (
      segment.crevasseCutout !== undefined &&
      isPointAtCrevasseCutout(segment.crevasseCutout, wx, wz)
    ) {
      return false;
    }
    if (ledger.hasOccupationOverlap(wx, wz, 3.0)) return false;
    ctx.samplePlacementSurface(s, clampedX, true);
    let defId = getPresentIdByTier(baseTier);
    if (ctx.isEasierBranch && baseTier !== 'common') {
      defId = demotePresentDefIdOneTier(defId);
    } else if (selectiveTierShift > 0 && baseTier !== 'common') {
      defId = promotePresentDefId(defId, selectiveTierShift, 'rare');
    }
    const idx = ctx.pools.presents.add(
      defId,
      segment.id,
      ctx.scratchPlacement.posX,
      ctx.scratchPlacement.posY,
      ctx.scratchPlacement.posZ,
      rng.nextRange(0, Math.PI * 2),
      ctx.scratchPlacement.normalX,
      ctx.scratchPlacement.normalY,
      ctx.scratchPlacement.normalZ,
    );
    if (idx >= 0) {
      ledger.recordPlacedPresentAtS(s, getPresentDef(defId)?.basePoints ?? 50);
      presentCount++;
      return true;
    }
    return false;
  };

  const tryAddGate = (s: number, x: number, colorCode: number): boolean => {
    if (setpieceGateChance <= 0) return false;
    if (setpieceGateChance < 1 && !gateTierRng.nextBool(setpieceGateChance)) return false;
    if (s <= 24 || s >= segment.length - 28) return false;
    if (ledger.hasNearbySlalomGateS(s)) return false;
    if (ledger.isInsideNarrowPinch(s, 4)) return false;
    if (ledger.isInSpurMouthSpan(s)) return false;
    segment.sampleSpineFrame(s, ctx.scratchFrame);
    const hw = ctx.scratchFrame.halfWidth;
    const divHw = ctx.scratchFrame.dividerHalfWidth;
    const maxCx = hw - gateHalfWidth - 1.5;
    if (maxCx <= 0.5) return false;
    const clampedX = clamp(x, -maxCx, maxCx);
    if (divHw > 0.1 && Math.abs(clampedX) < divHw + gateHalfWidth + 1.0) return false;
    if (ledger.slalomGateHitsBerm(s, clampedX, gateHalfWidth, ctx.scratchFrame.curvature, hw)) {
      return false;
    }
    ctx.samplePlacementSurface(s, clampedX, false);
    const gx = ctx.scratchPlacement.posX;
    const gy = ctx.scratchPlacement.posY;
    const gz = ctx.scratchPlacement.posZ;
    if (ledger.hasOccupationOverlap(gx, gz, gateHalfWidth + 1.4)) return false;
    const gatePointMult = ctx.resolveSlalomGateMultiplier(ctx.isHarderBranch, gateTierRng);
    const idx = ctx.addSlalomGateWithPoleHeights(
      s,
      clampedX,
      gx,
      gy,
      gz,
      ctx.scratchFrame.yawRad,
      gateHalfWidth,
      colorCode,
      0,
      gatePointMult,
    );
    if (idx >= 0) {
      const rx = ctx.scratchFrame.rightX;
      const rz = ctx.scratchFrame.rightZ;
      ledger.addOccupation(idx, gx - rx * gateHalfWidth, gz - rz * gateHalfWidth, 1.6);
      ledger.addOccupation(idx, gx + rx * gateHalfWidth, gz + rz * gateHalfWidth, 1.6);
      ledger.recordSlalomGate(s, gx, gz, gateHalfWidth + 2.5);
      slalomGateCount++;
      return true;
    }
    return false;
  };

  const tryAddFramingPine = (s: number, sideSign: 1 | -1): boolean => {
    const pineDef = getHazardDefByRole('framing_tree');
    if (
      segment.isNearLethalCrestPocket(s) ||
      segment.isNearCrestPocket(Math.max(0, s - 14)) ||
      ledger.overlapsRampWindow(s - 3, s + 3) ||
      ledger.isInsideNarrowPinchCore(s) ||
      ledger.isLethalHazardForbidden(s)
    ) {
      return false;
    }
    segment.sampleSpineFrame(s, ctx.scratchFrame);
    const hw = ctx.scratchFrame.halfWidth;
    const divHw = ctx.scratchFrame.dividerHalfWidth;
    const safeX = segment.sampleSafeX(s);
    const minClear = Math.max(4.4, 2.6 + pineDef.collider.radius + 1.1);
    const x = safeX + sideSign * minClear;
    if (Math.abs(x) > hw - 1.2) return false;
    if (divHw > 0.1 && Math.abs(x) < divHw + 1.5) return false;
    if (segment.spine.hasActiveBermAt(s, x, ctx.scratchFrame.curvature, hw)) return false;
    if (ledger.isInsideSpurMouth(s, x, hw)) return false;
    if (ledger.isInsideCrevasseRunIn(s, x, pineDef.collider.radius)) return false;
    const wx = ctx.scratchFrame.posX + x * ctx.scratchFrame.rightX;
    const wz = ctx.scratchFrame.posZ + x * ctx.scratchFrame.rightZ;
    if (
      ledger.hasOccupationOverlap(wx, wz, pineDef.collider.radius + 2.6) ||
      ledger.isInsideSlalomClearance(wx, wz, pineDef.collider.radius + 1.8) ||
      ledger.overlapsAttachedSideSpur(wx, wz, x * x, pineDef.collider.radius + 2.4)
    ) {
      return false;
    }
    ctx.samplePlacementSurface(s, x, true);
    const scale =
      pineDef.visual.kind === 'procedural' && pineDef.visual.scale !== undefined
        ? pineDef.visual.scale
        : 1.0;
    const idx = ctx.pools.hazards.add(
      pineDef.id,
      segment.id,
      ctx.scratchPlacement.posX,
      ctx.scratchPlacement.posY,
      ctx.scratchPlacement.posZ,
      ctx.scratchPlacement.normalX,
      ctx.scratchPlacement.normalY,
      ctx.scratchPlacement.normalZ,
      rng.nextRange(0, Math.PI * 2),
      scale * rng.nextRange(0.94, 1.06),
      pineDef.collider.radius,
      pineDef.collider.height,
      pineDef.lethal,
    );
    if (idx >= 0) {
      ledger.addOccupation(idx, wx, wz, pineDef.collider.radius + 1.8);
      hazardCount++;
      return true;
    }
    return false;
  };

  if (setpiece.kind === 'berm_apex_ribbon') {
    const apexS = setpiece.anchorS;
    tryAddGate(apexS - 26, segment.sampleSafeX(apexS - 26), 0);
    for (let i = 0; i < 3; i++) {
      const gs = apexS - 14 + i * 14;
      const arcPush = Math.sin((i / 2) * Math.PI) * 1.8 * setpiece.directionSign;
      let giftTier: PresentTier = 'common';
      if (i === 1) {
        const centerRoll = rng.next();
        giftTier =
          centerRoll < 0.05
            ? 'deluxe'
            : centerRoll < 0.2
              ? 'rare'
              : centerRoll < 0.68
                ? 'classic'
                : 'uncommon';
      }
      tryAddGift(gs, segment.sampleSafeX(gs) + arcPush, giftTier);
    }
    tryAddFramingPine(apexS - 8, -setpiece.directionSign as 1 | -1);
    tryAddFramingPine(apexS + 20, -setpiece.directionSign as 1 | -1);
  } else if (setpiece.kind === 'slalom_kicker_combo') {
    const kickerS = setpiece.anchorS;
    tryAddGate(kickerS - 36, segment.sampleSafeX(kickerS - 36) - 0.6 * setpiece.directionSign, 0);
    const rampDef = getRampDef(setpiece.recommendedRampId) ?? getRampDefByTier('standard');
    const clearAfter = rampDef
      ? Math.max(rampDef.landingClearanceM ?? 28, setpiece.requiredLandingClearanceM)
      : setpiece.requiredLandingClearanceM;
    if (
      rampDef &&
      !ledger.overlapsRampWindow(kickerS - 4, kickerS + clearAfter) &&
      !ledger.overlapsNarrowPinch(kickerS - 4, kickerS + clearAfter, 6) &&
      !ledger.overlapsDeliveryWindow(kickerS - 10, kickerS + clearAfter + 10)
    ) {
      segment.sampleSpineFrame(kickerS, ctx.scratchFrame);
      const safeX = segment.sampleSafeX(kickerS);
      const hw = ctx.scratchFrame.halfWidth;
      const rx = clamp(safeX, -(hw - 3.5), hw - 3.5);
      if (
        Math.abs(rx) >= ctx.scratchFrame.dividerHalfWidth + 2.5 &&
        !segment.spine.hasActiveBermAt(kickerS, rx, ctx.scratchFrame.curvature, hw) &&
        !ledger.isInsideSpurMouth(kickerS, rx, hw) &&
        !segment.isNearCrestPocket(kickerS) &&
        !segment.isNearCrestPocket(kickerS - 1.5) &&
        !segment.isNearCrestPocket(kickerS + 1.5)
      ) {
        ctx.samplePlacementSurface(kickerS, rx, false);
        if (
          !ledger.hasOccupationOverlap(ctx.scratchPlacement.posX, ctx.scratchPlacement.posZ, 9) &&
          !ledger.overlapsAttachedSideSpur(
            ctx.scratchPlacement.posX,
            ctx.scratchPlacement.posZ,
            rx * rx,
            rampDef.width * 0.5 + 2.0,
          )
        ) {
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
            ledger.addRampWindow(kickerS - 4, kickerS + clearAfter);
            if (rampTriggersPeakFadeCushion(rampDef)) {
              ledger.addSteepRampPeakFadeCushion(kickerS + clearAfter);
            }
            ledger.recordPlacedRamp(
              ctx.scratchPlacement.posX,
              ctx.scratchPlacement.posY,
              ctx.scratchPlacement.posZ,
              ctx.scratchFrame.yawRad,
              ctx.scratchFrame.pitchRad,
              rampDef,
              kickerS,
            );
            rampCount++;
          }
        }
      }
    }
  } else if (setpiece.kind === 'crevasse_vista_sprint') {
    const finalSprintGift: PresentTier = rng.nextBool(0.25) ? 'rare' : 'classic';
    if (segment.spine.pisteFeatureKind === 'crevasse') {
      const s0 = segment.spine.featureStartS;
      const alignX = segment.spine.featureOffsetX;
      tryAddGate(s0 - 46, alignX, 0);
      tryAddGift(s0 - 36, alignX, 'common');
      tryAddGift(s0 - 29, alignX, 'uncommon');
      tryAddGift(s0 - 22, alignX, finalSprintGift);
    } else {
      const midS = setpiece.anchorS;
      tryAddGate(midS - 30, segment.sampleSafeX(midS - 30), 0);
      for (let i = 0; i < 3; i++) {
        const gs = midS - 14 + i * 14;
        const sprintGift: PresentTier =
          i === 0 ? 'common' : i === 1 ? 'uncommon' : finalSprintGift;
        tryAddGift(gs, segment.sampleSafeX(gs), sprintGift);
      }
    }
  } else if (setpiece.kind === 'twin_lane_cabin') {
    const delivS = setpiece.anchorS;
    const bonusDir = setpiece.directionSign;
    tryAddGate(delivS - 46, segment.sampleSafeX(delivS - 46) + bonusDir * 2.4, 0);
    for (let i = 0; i < 2; i++) {
      const gs = delivS - 48 + i * 18;
      const safeX = segment.sampleSafeX(gs);
      tryAddGift(gs, safeX, 'common');
      let bonusGift: PresentTier = 'uncommon';
      if (i === 1) {
        const bonusRoll = rng.next();
        bonusGift =
          bonusRoll < 0.05
            ? 'deluxe'
            : bonusRoll < 0.25
              ? 'rare'
              : 'classic';
      }
      tryAddGift(gs, safeX + bonusDir * 3.8, bonusGift);
    }
  } else {
    const baseS = setpiece.startS + 14;
    for (let i = 0; i < 2; i++) {
      const gs = baseS + i * 62;
      const side: 1 | -1 =
        i === 0 ? setpiece.directionSign : (-setpiece.directionSign as 1 | -1);
      const safeX = segment.sampleSafeX(gs);
      tryAddGate(gs, safeX + side * 1.1, i);
      const giftS = baseS + 20 + i * 22;
      const weaveGift: PresentTier =
        i === 0 ? 'common' : rng.nextBool(0.45) ? 'classic' : 'uncommon';
      tryAddGift(giftS, segment.sampleSafeX(giftS) - side * 1.2, weaveGift);
      const pineS = baseS + 10 + i * 36;
      tryAddFramingPine(pineS, side);
      tryAddFramingPine(pineS, -side as 1 | -1);
    }
  }

  return { hazardCount, presentCount, rampCount, slalomGateCount };
}
