import { clamp } from '../../core/math';
import type { SeededRng } from '../../core/rng';
import { getCreatureDef } from '../../content/creatures';
import { computeProgressiveObstacleSpacingScale } from '../../content/gameplayTuning';
import { getHazardDef, resolveHazardYawMode } from '../../content/hazards';
import { getPresentDef, promotePresentDefId } from '../../content/presents';
import type { HazardDef, StageSpawnRule } from '../../content/types';
import { isPointAtCrevasseCutout } from '../crevasseFissure';
import { getRhythmObstacleSpacingMult } from '../segmentPacing';
import {
  STANDARD_SLALOM_GATE_HALF_WIDTH_M,
  type LayoutBakeContext,
} from './layoutContext';

export function bakeSlalomGates(
  ctx: LayoutBakeContext,
  slalomRng: SeededRng,
  gateTierRng: SeededRng,
): number {
  if (ctx.maxHazardS <= ctx.minContentS + 32) return 0;

  const segment = ctx.segment;
  const ledger = ctx.ledger;
  const fr = ctx.config.forkRewardTuning;
  const baseSlalomMult = ctx.composedBudget.slalomGateChanceMult;
  const roleSlalomMult = ctx.isHarderBranch
    ? fr.hardBranchSlalomGateChanceMult
    : ctx.isEasierBranch
      ? fr.easyBranchSlalomGateChanceMult
      : fr.neutralBranchSlalomGateChanceMult;
  const effectiveSlalomChance = clamp(
    segment.stage.terrain.slalomGateChance * baseSlalomMult * roleSlalomMult,
    0,
    0.95,
  );
  const gateSlotSpan = 136;
  const gateHalfWidth = STANDARD_SLALOM_GATE_HALF_WIDTH_M;
  let slalomGateCount = 0;

  const tryPlaceSlalomAtS = (s: number): boolean => {
    if (ledger.hasNearbySlalomGateS(s)) return false;
    if (ledger.overlapsRampWindow(s - 6, s + 6)) return false;
    if (ledger.isInsideNarrowPinch(s, 4)) return false;
    if (ledger.overlapsSetpieceWindow(s - 4, s + 4)) return false;
    if (ledger.isInSpurMouthSpan(s)) return false;
    if (ledger.overlapsDeliveryWindow(s - 12, s + 12)) return false;

    segment.sampleSpineFrame(s, ctx.scratchFrame);
    const hw = ctx.scratchFrame.halfWidth;
    const divHw = ctx.scratchFrame.dividerHalfWidth;
    if (divHw > 0.1 && hw - divHw < gateHalfWidth * 2 + 2.5) return false;

    const maxCenterX = hw - gateHalfWidth - 1.5;
    if (maxCenterX <= 0.5) return false;

    const safeX = segment.sampleSafeX(s);
    const sideSign = (slalomGateCount & 1) === 0 ? -1 : 1;
    let x = clamp(safeX + sideSign * slalomRng.nextRange(0.4, 2.2), -maxCenterX, maxCenterX);
    if (divHw > 0.1 && Math.abs(x) < divHw + gateHalfWidth + 1.0) {
      x = clamp(sideSign * (divHw + gateHalfWidth + 1.2), -maxCenterX, maxCenterX);
      if (Math.abs(x) < divHw + gateHalfWidth + 0.8) return false;
    }
    const gateK = ctx.scratchFrame.curvature;
    if (ledger.slalomGateHitsBerm(s, x, gateHalfWidth, gateK, hw)) {
      const bermSign = gateK >= 0 ? 1 : -1;
      const maxSafeBermX = hw * 0.45 - gateHalfWidth - 0.1;
      const nudgedX = clamp(
        bermSign > 0 ? Math.min(x, maxSafeBermX) : Math.max(x, -maxSafeBermX),
        -maxCenterX,
        maxCenterX,
      );
      if (
        ledger.slalomGateHitsBerm(s, nudgedX, gateHalfWidth, gateK, hw) ||
        (divHw > 0.1 && Math.abs(nudgedX) < divHw + gateHalfWidth + 0.8)
      ) {
        return false;
      }
      x = nudgedX;
    }

    ctx.samplePlacementSurface(s, x, false);
    const gx = ctx.scratchPlacement.posX;
    const gy = ctx.scratchPlacement.posY;
    const gz = ctx.scratchPlacement.posZ;
    if (ledger.hasOccupationOverlap(gx, gz, gateHalfWidth + 1.5)) {
      return false;
    }

    const colorCode = slalomGateCount & 1;
    const gatePointMult = ctx.resolveSlalomGateMultiplier(ctx.isHarderBranch, gateTierRng);
    const idx = ctx.addSlalomGateWithPoleHeights(
      s,
      x,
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

  for (let slotS = ctx.minContentS + 18; slotS < ctx.maxHazardS - 18; slotS += gateSlotSpan) {
    const forceOpening = segment.startDistanceM === 0 && slalomGateCount === 0 && slotS >= 36;
    if (!slalomRng.nextBool(effectiveSlalomChance) && !forceOpening) {
      continue;
    }
    const s = clamp(
      slotS + slalomRng.nextRange(-6, 6),
      ctx.minContentS + 8,
      ctx.maxHazardS - 14,
    );
    tryPlaceSlalomAtS(s);
  }

  // Guarantee at least one visible gate opportunity (crimson 3x when enabled) on harder branches
  if (ctx.isHarderBranch && ledger.placedSlalomCount === 0 && effectiveSlalomChance > 0) {
    const fallbackStartS = Math.max(
      ctx.minContentS + 55,
      segment.spine.pisteFeatureKind === 'crevasse'
        ? segment.spine.featureEndS + 35
        : ctx.minContentS + 55,
    );
    let placedFallback = false;
    for (let s = fallbackStartS; s <= ctx.maxHazardS - 20; s += 20) {
      if (tryPlaceSlalomAtS(s)) {
        placedFallback = true;
        break;
      }
    }
    if (!placedFallback) {
      for (let s = ctx.minContentS + 24; s < fallbackStartS; s += 20) {
        if (tryPlaceSlalomAtS(s)) break;
      }
    }
  }

  return slalomGateCount;
}

export function bakeStaticHazards(ctx: LayoutBakeContext, hazardRng: SeededRng): number {
  const segment = ctx.segment;
  const overrides = segment.spine.difficultyOverrides;
  const isProg = segment.spine.progressiveDifficulty;
  const baseObstacleSpacingScale =
    overrides !== null
      ? overrides.obstacleSpacingScale
      : computeProgressiveObstacleSpacingScale(
          segment.startDistanceM,
          isProg,
          ctx.config.difficultyTuning,
        );
  const obstacleSpacingScale =
    baseObstacleSpacingScale * ctx.composedBudget.obstacleSpacingMult;

  const obstacleRules = segment.stage.layout.obstacles;
  if (obstacleRules.length === 0 || ctx.maxHazardS <= ctx.minContentS + 20) return 0;

  let hazardCount = 0;
  let cursorS = ctx.minContentS + (isProg && segment.startDistanceM === 0 ? 28 : 8);
  while (cursorS < ctx.maxHazardS - 6) {
    const rule = ctx.pickWeightedSpawnRule(obstacleRules, hazardRng);
    if (!rule) break;
    const hazardDef = getHazardDef(rule.targetId);
    if (!hazardDef) {
      cursorS += 24;
      continue;
    }
    const count = hazardRng.nextInt(rule.countRange[0], rule.countRange[1] + 1);
    const localMult = getRhythmObstacleSpacingMult(ctx.rhythmPlan, cursorS);
    const baseSpacing =
      hazardRng.nextRange(rule.spacingM[0], rule.spacingM[1]) * obstacleSpacingScale * localMult;
    hazardCount += placeHazardPattern(
      ctx,
      rule,
      hazardDef,
      cursorS,
      ctx.maxHazardS,
      count,
      baseSpacing,
      hazardRng,
    );
    cursorS += Math.max(24, baseSpacing * Math.max(1, count * 0.65));
  }
  return hazardCount;
}

function placeHazardPattern(
  ctx: LayoutBakeContext,
  rule: StageSpawnRule,
  hazardDef: HazardDef,
  startS: number,
  maxS: number,
  count: number,
  spacing: number,
  rng: SeededRng,
): number {
  const segment = ctx.segment;
  const ledger = ctx.ledger;
  let placed = 0;
  const baseSide = rng.nextBool(0.5) ? 1 : -1;

  for (let i = 0; i < count; i++) {
    const s = startS + i * (rule.pattern === 'gate' ? spacing * 0.4 : spacing * 0.65);
    if (s >= maxS) break;
    if (
      ledger.isInsideRampWindow(s) ||
      ledger.isInsideNarrowPinchCore(s) ||
      ledger.isInsideSetpieceWindow(s) ||
      (hazardDef.lethal && (segment.isNearLethalCrestPocket(s) || ledger.isLethalHazardForbidden(s)))
    ) {
      continue;
    }

    segment.sampleSpineFrame(s, ctx.scratchFrame);
    const hw = ctx.scratchFrame.halfWidth;
    const divHw = ctx.scratchFrame.dividerHalfWidth;
    const safeX = segment.sampleSafeX(s);

    let x = 0;
    if (rule.pattern === 'gate') {
      const gateSide = i % 2 === 0 ? -1 : 1;
      const minClear = Math.max(3.2, rule.minSafeClearanceM + hazardDef.collider.radius);
      x = safeX + gateSide * (minClear + rng.nextRange(0.4, 2.8));
    } else if (rule.pattern === 'staggered') {
      const stagSide = i % 2 === 0 ? baseSide : -baseSide;
      x = ctx.sampleBandX(s, hw, divHw, rule.band, stagSide, rng);
    } else if (rule.pattern === 'cluster') {
      x = ctx.sampleBandX(s, hw, divHw, rule.band, baseSide, rng) + rng.nextRange(-2, 2);
    } else {
      x = ctx.sampleBandX(s, hw, divHw, rule.band, baseSide, rng);
    }

    const minX =
      segment.fork.isForkChild &&
      (segment.fork.forkSide === 'right' || segment.fork.forkSide === 'center') &&
      s < 45
        ? -(hw - 1.0)
        : -(hw + 1.0);
    const maxX =
      segment.fork.isForkChild &&
      (segment.fork.forkSide === 'left' || segment.fork.forkSide === 'center') &&
      s < 45
        ? hw - 1.0
        : hw + 1.0;
    x = clamp(x, minX, maxX);
    if (divHw > 0.1 && Math.abs(x) < divHw + 1.2) {
      continue;
    }
    if (segment.spine.hasActiveBermAt(s, x, ctx.scratchFrame.curvature, hw)) {
      continue;
    }
    if (ledger.isInsideSpurMouth(s, x, hw)) {
      continue;
    }
    if (ledger.isInsideCrevasseRunIn(s, x, hazardDef.collider.radius)) {
      continue;
    }

    const distFromSafe = Math.abs(x - safeX);
    if (hazardDef.lethal) {
      const requiredClearance = Math.max(2.5, rule.minSafeClearanceM) + hazardDef.collider.radius;
      if (distFromSafe < requiredClearance) {
        const pushSign = x >= safeX ? 1 : -1;
        const nudgedX = safeX + pushSign * (requiredClearance + 0.5);
        const nudgedOk =
          nudgedX >= minX &&
          nudgedX <= maxX &&
          Math.abs(nudgedX) <= hw + 0.5 &&
          !(divHw > 0.1 && Math.abs(nudgedX) < divHw + 1.2);
        if (nudgedOk) {
          x = nudgedX;
        } else {
          const altX = safeX - pushSign * (requiredClearance + 0.5);
          const altOk =
            altX >= minX &&
            altX <= maxX &&
            Math.abs(altX) <= hw + 0.5 &&
            !(divHw > 0.1 && Math.abs(altX) < divHw + 1.2);
          if (altOk) {
            x = altX;
          } else {
            continue;
          }
        }
      }
      // Re-check crevasse run-in lane after safeX nudging so no lethal hazard can land inside it
      if (ledger.isInsideCrevasseRunIn(s, x, hazardDef.collider.radius)) {
        continue;
      }
    } else if (rule.band !== 'onPath' && distFromSafe < rule.minSafeClearanceM) {
      continue;
    }

    const minGap = hazardDef.collider.radius + 2.4;
    const candX = ctx.scratchFrame.posX + x * ctx.scratchFrame.rightX;
    const candZ = ctx.scratchFrame.posZ + x * ctx.scratchFrame.rightZ;
    if (
      ledger.hasOccupationOverlap(candX, candZ, minGap) ||
      ledger.isInsideSlalomClearance(candX, candZ, hazardDef.collider.radius + 1.5) ||
      ledger.overlapsAttachedSideSpur(candX, candZ, x * x, hazardDef.collider.radius + 2.2)
    ) {
      continue;
    }
    ctx.samplePlacementSurface(s, x, true);

    const scale =
      hazardDef.visual.kind === 'procedural' && hazardDef.visual.scale !== undefined
        ? hazardDef.visual.scale
        : 1.0;
    const yaw =
      resolveHazardYawMode(hazardDef) === 'free'
        ? rng.nextRange(0, Math.PI * 2)
        : ctx.scratchFrame.yawRad + rng.nextRange(-0.8, 0.8);

    const idx = ctx.pools.hazards.add(
      hazardDef.id,
      segment.id,
      ctx.scratchPlacement.posX,
      ctx.scratchPlacement.posY,
      ctx.scratchPlacement.posZ,
      ctx.scratchPlacement.normalX,
      ctx.scratchPlacement.normalY,
      ctx.scratchPlacement.normalZ,
      yaw,
      scale * rng.nextRange(0.92, 1.08),
      hazardDef.collider.radius,
      hazardDef.collider.height,
      hazardDef.lethal,
    );

    if (idx >= 0) {
      ledger.addOccupation(
        idx,
        ctx.scratchPlacement.posX,
        ctx.scratchPlacement.posZ,
        hazardDef.collider.radius + 1.5,
      );
      placed++;
    }
  }
  return placed;
}

const GROUND_PRESENT_OFFSETS_M = [0, 10, -10, 20, -20] as const;

export function bakeGroundPresents(ctx: LayoutBakeContext, presentRng: SeededRng): number {
  const segment = ctx.segment;
  const ledger = ctx.ledger;
  const presentRules = segment.stage.layout.presents;
  if (presentRules.length === 0) return 0;

  let presentCount = 0;
  const selectiveTierShift = ctx.isHarderBranch
    ? ctx.config.forkRewardTuning.hardBranchSelectiveTierShift
    : 0;
  const resolveValidLateralX = (
    s: number,
    desiredX: number,
    hw: number,
    inPinch: boolean,
  ): number | null => {
    let x = desiredX;
    if (inPinch) {
      const pinchMaxX = Math.max(0.4, hw - 1.6);
      x = clamp(x, -pinchMaxX, pinchMaxX);
    }
    if (!segment.spine.hasActiveBermAt(s, x, ctx.scratchFrame.curvature, hw)) {
      return x;
    }
    const flippedX = -x;
    const flippedIsChasm =
      (flippedX < 0 && segment.stage.landscape.left.archetype === 'chasm') ||
      (flippedX > 0 && segment.stage.landscape.right.archetype === 'chasm');
    const safeInboardMag = Math.max(ctx.scratchFrame.dividerHalfWidth + 1.8, hw * 0.42);
    const inboardX = (x >= 0 ? 1 : -1) * safeInboardMag;
    if (
      !flippedIsChasm &&
      Math.abs(flippedX) > ctx.scratchFrame.dividerHalfWidth + 1.4 &&
      !segment.spine.hasActiveBermAt(s, flippedX, ctx.scratchFrame.curvature, hw)
    ) {
      return flippedX;
    }
    if (
      safeInboardMag < hw - 1.5 &&
      !segment.spine.hasActiveBermAt(s, inboardX, ctx.scratchFrame.curvature, hw)
    ) {
      return inboardX;
    }
    return null;
  };

  const tryPlaceGroundPresent = (
    s: number,
    rule: StageSpawnRule,
    useSafeXFallback: boolean,
    laneDir: 1 | -1,
    occRadius: number,
    relaxSetpieceHalo: boolean,
  ): boolean => {
    if (ledger.isInsideRampWindow(s)) return false;
    if (!relaxSetpieceHalo && ledger.overlapsSetpieceWindow(s - 12, s + 12)) return false;
    const inPinch = ledger.isInsideNarrowPinch(s, 0);
    segment.sampleSpineFrame(s, ctx.scratchFrame);
    const hw = ctx.scratchFrame.halfWidth;
    const desiredX = useSafeXFallback
      ? segment.sampleSafeX(s)
      : ctx.sampleBandX(
          s,
          hw,
          ctx.scratchFrame.dividerHalfWidth,
          rule.band,
          laneDir,
          presentRng,
        );
    const x = resolveValidLateralX(s, desiredX, hw, inPinch);
    if (x === null) return false;
    const candX = ctx.scratchFrame.posX + x * ctx.scratchFrame.rightX;
    const candZ = ctx.scratchFrame.posZ + x * ctx.scratchFrame.rightZ;
    if (
      segment.crevasseCutout !== undefined &&
      isPointAtCrevasseCutout(segment.crevasseCutout, candX, candZ)
    ) {
      return false;
    }
    if (ledger.hasOccupationOverlap(candX, candZ, occRadius)) {
      return false;
    }
    ctx.samplePlacementSurface(s, x, true);
    let slotPresentId = rule.targetId;
    if (
      selectiveTierShift > 0 &&
      (rule.band === 'slalom' || rule.band === 'nearEdge' || rule.band === 'offPiste')
    ) {
      slotPresentId = promotePresentDefId(slotPresentId, selectiveTierShift, 'rare');
    }
    const idx = ctx.pools.presents.add(
      slotPresentId,
      segment.id,
      ctx.scratchPlacement.posX,
      ctx.scratchPlacement.posY,
      ctx.scratchPlacement.posZ,
      presentRng.nextRange(0, Math.PI * 2),
      ctx.scratchPlacement.normalX,
      ctx.scratchPlacement.normalY,
      ctx.scratchPlacement.normalZ,
    );
    if (idx < 0) return false;
    ledger.recordPlacedPresentAtS(s, getPresentDef(slotPresentId)?.basePoints ?? 50);
    presentCount++;
    return true;
  };

  const extraChance = ctx.isHarderBranch ? 0.32 : ctx.isEasierBranch ? 0.14 : 0.25;
  const partialExtraChance = ctx.isHarderBranch ? 0.22 : ctx.isEasierBranch ? 0.08 : 0.14;

  for (let j = 0; j < ledger.presentIntervalCount; j++) {
    const existing = ledger.presentIntervalPlaced[j]!;
    const minP = ledger.presentIntervalMin[j]!;
    const maxP = ledger.presentIntervalMax[j]!;
    const uStart = ledger.presentIntervalUsableStartS[j]!;
    const uEnd = ledger.presentIntervalUsableEndS[j]!;
    if (maxP <= existing || uEnd <= uStart) continue;

    const desired =
      minP >= 2
        ? presentRng.nextBool(extraChance)
          ? Math.min(maxP, minP + 1)
          : minP
        : maxP >= 2 && presentRng.nextBool(partialExtraChance)
          ? 2
          : minP;
    const targetCount = Math.max(existing, Math.min(maxP, desired));

    // Pass 1: organic band-varied slots inside [uStart, uEnd]
    const needed = targetCount - existing;
    if (needed > 0) {
      const slotSpan = (uEnd - uStart) / needed;
      for (let k = 0; k < needed; k++) {
        if (ledger.presentIntervalPlaced[j]! >= maxP) break;
        const remainingSlots = Math.max(
          needed - k,
          ledger.estimateRemainingPresentSlots(),
        );
        const rule = ctx.pickBudgetGuidedPresentRule(
          presentRules,
          segment.forkDifficultyRole,
          presentRng,
          remainingSlots,
        );
        if (!rule || !getPresentDef(rule.targetId)) continue;
        const laneDir: 1 | -1 = presentRng.nextBool(0.5) ? 1 : -1;
        const baseS =
          uStart + (k + 0.5) * slotSpan + presentRng.nextRange(-slotSpan * 0.22, slotSpan * 0.22);
        for (let o = 0; o < GROUND_PRESENT_OFFSETS_M.length; o++) {
          const s = clamp(baseS + GROUND_PRESENT_OFFSETS_M[o]!, uStart, uEnd);
          if (tryPlaceGroundPresent(s, rule, false, laneDir, 2.6, false)) {
            break;
          }
        }
      }
    }

    // Pass 2: guaranteed safeX floor fill if interval is still below minP
    if (ledger.presentIntervalPlaced[j]! < minP) {
      for (let s = uStart + 6; s <= uEnd && ledger.presentIntervalPlaced[j]! < minP; s += 12) {
        const remainingSlots = Math.max(1, ledger.estimateRemainingPresentSlots());
        const rule = ctx.pickBudgetGuidedPresentRule(
          presentRules,
          segment.forkDifficultyRole,
          presentRng,
          remainingSlots,
        );
        if (!rule || !getPresentDef(rule.targetId)) continue;
        tryPlaceGroundPresent(s, rule, true, 1, 2.0, true);
      }
    }
  }

  return presentCount;
}

export function bakeCreatures(ctx: LayoutBakeContext, creatureRng: SeededRng): number {
  const segment = ctx.segment;
  const ledger = ctx.ledger;
  const overrides = segment.spine.difficultyOverrides;
  const creatureRules = segment.stage.layout.creatures;
  if (
    (overrides !== null && !overrides.creaturesEnabled) ||
    creatureRules.length === 0 ||
    ctx.maxHazardS <= ctx.minContentS + 45
  ) {
    return 0;
  }

  const isProg = segment.spine.progressiveDifficulty;
  const diffProg = isProg
    ? clamp(
        segment.startDistanceM / ctx.config.difficultyTuning.obstacleRampDistanceM,
        0,
        1,
      )
    : 1.0;

  const rule = ctx.pickWeightedCreatureRule(creatureRules, creatureRng);
  const creatureDef = rule ? getCreatureDef(rule.creatureId) : undefined;
  if (!rule || !creatureDef) return 0;

  const maxSegCreatures =
    segment.length > 420 && (!isProg || diffProg > 0.45)
      ? Math.min(3, rule.maxPerSegment + 1)
      : rule.maxPerSegment;
  let placedForSeg = 0;
  let cursorS = ctx.minContentS + 45;
  while (cursorS < ctx.maxHazardS - 18 && placedForSeg < maxSegCreatures) {
    const s = clamp(cursorS, ctx.minContentS + 30, ctx.maxHazardS - 14);
    const absDist = segment.startDistanceM + s;
    if (
      (!isProg || overrides !== null || absDist >= 650) &&
      !ledger.isInsideRampWindow(s) &&
      !ledger.isInCrevasseRunInSpan(s) &&
      !ledger.isInsideNarrowPinch(s, 10) &&
      !ledger.isInsideSetpieceWindow(s) &&
      !ledger.isLethalHazardForbidden(s)
    ) {
      segment.sampleSpineFrame(s, ctx.scratchFrame);
      const hw = ctx.scratchFrame.halfWidth;
      const side = creatureRng.nextBool(0.5) ? 1 : -1;
      const x = clamp(side * hw * 0.55, -(hw - 2.5), hw - 2.5);
      const candX = ctx.scratchFrame.posX + x * ctx.scratchFrame.rightX;
      const candZ = ctx.scratchFrame.posZ + x * ctx.scratchFrame.rightZ;
      if (
        !ledger.hasOccupationOverlap(candX, candZ, 6.0) &&
        !ledger.isInsideSlalomClearance(candX, candZ, 2.5)
      ) {
        ctx.samplePlacementSurface(s, x, true);
        const heading =
          ctx.scratchFrame.yawRad + (side > 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
        const idx = ctx.pools.creatures.add(
          creatureDef.id,
          segment.id,
          ctx.scratchPlacement.posX,
          ctx.scratchPlacement.posY,
          ctx.scratchPlacement.posZ,
          ctx.scratchPlacement.normalX,
          ctx.scratchPlacement.normalY,
          ctx.scratchPlacement.normalZ,
          heading,
          creatureDef.collider.radius,
          creatureDef.collider.height,
          s,
          side > 0 ? -1 : 1,
        );
        if (idx >= 0) {
          placedForSeg++;
        }
      }
    }
    cursorS += creatureRng.nextRange(rule.spacingM[0], rule.spacingM[1]);
  }
  return placedForSeg;
}
