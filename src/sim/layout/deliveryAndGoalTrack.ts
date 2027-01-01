import { clamp } from '../../core/math';
import type { SeededRng } from '../../core/rng';
import { GOAL_FINISH_ARCH_S } from '../../content/campaignLevels';
import { getDeliveryZoneDef, getDeliveryZoneDefByRole } from '../../content/deliveryZones';
import { getPresentDef } from '../../content/presents';
import type {
  DeliveryZoneDef,
  LandmarkColliderSpec,
  LandmarkYawPolicy,
} from '../../content/types';
import {
  BASE_CHILD_SLOT_SPREAD_M,
  CHARACTER_SCALE_TUNING,
  resolveChildSlotSpreadMultiplier,
} from '../../content/visibilityTuning';
import type { SegmentLandmarkRequirement } from '../contracts';
import type { LayoutBakeContext, LayoutBakeResult } from './layoutContext';
import type { PacingDirector } from './pacingDirector';

export function bakeGoalStage(ctx: LayoutBakeContext): LayoutBakeResult {
  const segment = ctx.segment;
  ctx.registerGateUprightStructures(false);
  let deliveryZoneCount = 0;
  const plazaDef = getDeliveryZoneDefByRole('goal_plaza');
  if (plazaDef) {
    const s = Math.min(segment.length - 12, GOAL_FINISH_ARCH_S + 8);
    segment.sampleSpineFrame(s, ctx.scratchFrame);
    const hw = ctx.scratchFrame.halfWidth;
    const zoneX = clamp(6.0, -(hw - 3.5), hw - 3.5);
    ctx.samplePlacementSurface(s, zoneX, false);
    const zoneRadius = Math.max(plazaDef.deliveryRadius, hw + Math.abs(zoneX) + 2.0);
    const zoneLength = Math.max(plazaDef.deliveryLength, 24);
    const idx = ctx.pools.deliveryZones.add(
      plazaDef.id,
      segment.id,
      ctx.scratchPlacement.posX,
      ctx.scratchPlacement.posY,
      ctx.scratchPlacement.posZ,
      ctx.scratchFrame.yawRad,
      zoneRadius,
      zoneLength,
    );
    if (idx >= 0) {
      deliveryZoneCount = 1;
    }
  }
  if (segment.goalThemeId === 'alpine_village' && segment.goalVillageLayout) {
    const villageLandmarks = segment.goalVillageLayout.landmarks;
    for (let i = 0; i < villageLandmarks.length; i++) {
      const lmSpec = villageLandmarks[i]!;
      segment.sampleSpineFrame(lmSpec.s, ctx.scratchFrame);
      ctx.samplePlacementSurface(lmSpec.s, lmSpec.x, false);
      const landmarkReq: SegmentLandmarkRequirement = {
        id: `goal_village_${segment.id}_${lmSpec.id}`,
        kind: 'deliveryLandmark',
        segmentId: segment.id,
        s: lmSpec.s,
        x: lmSpec.x,
        worldX: ctx.scratchPlacement.posX,
        worldY: ctx.scratchPlacement.posY,
        worldZ: ctx.scratchPlacement.posZ,
        yawRad: ctx.scratchFrame.yawRad,
        clearanceRadius: lmSpec.clearanceRadius,
        visual: lmSpec.visual,
        yawPolicy: lmSpec.yawPolicy,
      };
      segment.addLandmarkRequirement(landmarkReq);
      if (lmSpec.collider) {
        const scale =
          lmSpec.visual.kind === 'procedural' || lmSpec.visual.kind === 'mesh'
            ? clamp(lmSpec.visual.scale ?? 1, 0.5, 2)
            : 1;
        ctx.registerLandmarkCollider(
          landmarkReq,
          lmSpec.visual,
          lmSpec.yawPolicy,
          lmSpec.collider,
          scale,
        );
      }
    }
  }
  segment.maxDoublePresentPoints = 0;
  return {
    deliveryZoneCount,
    hazardCount: 0,
    presentCount: 0,
    maxDoublePresentPoints: 0,
    creatureCount: 0,
    rampCount: 0,
    slalomGateCount: 0,
    speedPatchCount: 0,
  };
}

export function bakeLevelEntry(
  ctx: LayoutBakeContext,
  pacing: PacingDirector,
  entryRng: SeededRng,
  startPresentIdx: number,
): LayoutBakeResult {
  const segment = ctx.segment;
  const isChapterOneEntry = segment.branchCampaignTree?.levelNumber === 1;
  let presentCount = 0;
  let deliveryZoneCount = 0;
  const presentRules = segment.stage.layout.presents;
  if (presentRules.length > 0) {
    const entryRule = ctx.pickWeightedSpawnRule(presentRules, entryRng);
    const presentDef = entryRule ? getPresentDef(entryRule.targetId) : undefined;
    if (presentDef) {
      const startS = isChapterOneEntry ? 56 : 68;
      const stepS = isChapterOneEntry ? 28 : 34;
      for (let i = 0; i < 3; i++) {
        const s = startS + i * stepS;
        if (s >= segment.length - 18) break;
        segment.sampleSpineFrame(s, ctx.scratchFrame);
        const hw = ctx.scratchFrame.halfWidth;
        const safeX = segment.sampleSafeX(s);
        const x = clamp(safeX + (i - 1) * 1.6, -(hw - 2.2), hw - 2.2);
        ctx.samplePlacementSurface(s, x, true);
        const idx = ctx.pools.presents.add(
          presentDef.id,
          segment.id,
          ctx.scratchPlacement.posX,
          ctx.scratchPlacement.posY,
          ctx.scratchPlacement.posZ,
          entryRng.nextRange(0, Math.PI * 2),
          ctx.scratchPlacement.normalX,
          ctx.scratchPlacement.normalY,
          ctx.scratchPlacement.normalZ,
        );
        if (idx >= 0) {
          presentCount++;
        }
      }
    }
  }

  const trailsideDef = getDeliveryZoneDefByRole('trailside');
  if (isChapterOneEntry && trailsideDef && segment.length >= 165) {
    const deliveryS = Math.min(segment.length - 22, 148);
    segment.sampleSpineFrame(deliveryS, ctx.scratchFrame);
    const hw = ctx.scratchFrame.halfWidth;
    const safeX = segment.sampleSafeX(deliveryS);
    const side: 1 | -1 = safeX >= 0 ? -1 : 1;

    const chosenVisual = trailsideDef.landmarkVisual;
    const chosenYawPolicy: LandmarkYawPolicy = trailsideDef.landmarkYawPolicy ?? 'none';
    const chosenCollider: LandmarkColliderSpec | undefined = trailsideDef.landmarkCollider;
    const scale =
      chosenVisual.kind === 'procedural' || chosenVisual.kind === 'mesh'
        ? clamp(chosenVisual.scale ?? 1, 0.5, 2)
        : 1;

    const childCount = Math.max(1, trailsideDef.childVisuals.length);
    const effectiveChildSpreadM =
      BASE_CHILD_SLOT_SPREAD_M * resolveChildSlotSpreadMultiplier(CHARACTER_SCALE_TUNING);
    const outerChildHalfSpanM = (childCount - 1) * 0.5 * effectiveChildSpreadM * Math.cos(0.45);

    let structExtentR = 0;
    let requiredZoneClearance = 3.0;
    if (chosenCollider) {
      const offX = chosenCollider.offsetX ?? 0;
      const offZ = chosenCollider.offsetZ ?? 0;
      structExtentR =
        (Math.hypot(chosenCollider.halfWidth, chosenCollider.halfDepth) + Math.hypot(offX, offZ)) *
        scale;
      requiredZoneClearance = Math.max(3.0, structExtentR + outerChildHalfSpanM + 0.65);
    }

    let zoneX = clamp(safeX + side * 4.5, -(hw - 3.5), hw - 3.5);
    let landmarkX = clamp(zoneX + side * requiredZoneClearance, -(hw + 2.0), hw + 2.0);
    let clearanceRadius = 4.5;
    if (chosenCollider) {
      if (Math.abs(landmarkX - safeX) < structExtentR + 2.6) {
        landmarkX = clamp(safeX + side * (structExtentR + 2.6), -(hw + 2.0), hw + 2.0);
      }
      if ((landmarkX - zoneX) * side < requiredZoneClearance) {
        zoneX = clamp(landmarkX - side * requiredZoneClearance, -(hw - 3.5), hw - 3.5);
      }
      clearanceRadius = Math.max(clearanceRadius, structExtentR + 0.5);
    }

    const entryRadius = Math.max(trailsideDef.deliveryRadius, 9.5);
    const entryLength = Math.max(trailsideDef.deliveryLength, 20);
    const zoneYaw = ctx.scratchFrame.yawRad;

    ctx.samplePlacementSurface(deliveryS, zoneX, false);
    const idx = ctx.pools.deliveryZones.add(
      trailsideDef.id,
      segment.id,
      ctx.scratchPlacement.posX,
      ctx.scratchPlacement.posY,
      ctx.scratchPlacement.posZ,
      zoneYaw,
      entryRadius,
      entryLength,
    );
    if (idx >= 0) {
      deliveryZoneCount = 1;
      ctx.samplePlacementSurface(deliveryS, landmarkX, false);
      const landmarkReq: SegmentLandmarkRequirement = {
        id: `deliv_lm_entry_${segment.id}_${Math.round(deliveryS)}`,
        kind: 'deliveryLandmark',
        segmentId: segment.id,
        s: deliveryS,
        x: landmarkX,
        worldX: ctx.scratchPlacement.posX,
        worldY: ctx.scratchPlacement.posY,
        worldZ: ctx.scratchPlacement.posZ,
        yawRad: ctx.scratchFrame.yawRad + side * 0.35,
        clearanceRadius,
        visual: chosenVisual,
        ...(chosenYawPolicy !== 'none' ? { yawPolicy: chosenYawPolicy } : {}),
      };
      segment.addLandmarkRequirement(landmarkReq);
      if (chosenCollider) {
        ctx.registerLandmarkCollider(
          landmarkReq,
          chosenVisual,
          chosenYawPolicy,
          chosenCollider,
          scale,
        );
      }
      const endGap = Math.max(0, segment.length - deliveryS);
      pacing.seedSegmentEndDeliveryGap(segment.id, endGap);
      segment.endDeliveryGapM = endGap;
    }
  }

  const maxDoublePresentPoints = ctx.computeBakedDoublePresentPoints(startPresentIdx);
  segment.maxDoublePresentPoints = maxDoublePresentPoints;
  if (segment.forkBenchmarkMaxPoints <= 0) {
    segment.forkBenchmarkMaxPoints = maxDoublePresentPoints;
  }
  return {
    deliveryZoneCount,
    hazardCount: 0,
    presentCount,
    maxDoublePresentPoints,
    creatureCount: 0,
    rampCount: 0,
    slalomGateCount: 0,
    speedPatchCount: 0,
  };
}

const DELIVERY_FALLBACK_OFFSETS_M = [0, 12, -12, 24, -24, 36, -36] as const;
const plannedPositionsScratch: number[] = [];

export function bakeDeliveryZones(
  ctx: LayoutBakeContext,
  pacing: PacingDirector,
  deliveryRng: SeededRng,
): number {
  const segment = ctx.segment;
  const ledger = ctx.ledger;
  const blocked = ledger.buildDeliveryBlockedWindows();
  pacing.planDeliveryPositions(
    segment,
    ledger.deliveryPositions,
    blocked,
    ctx.rhythmPlan,
    ctx.composedBudget.deliveryCadenceMult,
  );
  plannedPositionsScratch.length = 0;
  for (let i = 0; i < ledger.deliveryPositions.length; i++) {
    plannedPositionsScratch.push(ledger.deliveryPositions[i]!);
  }
  ledger.deliveryPositions.length = 0;

  const minStartS = segment.fork.isForkChild ? 28 : 26;
  const maxEndS = segment.fork.hasFork
    ? Math.max(minStartS + 10, segment.fork.obstacleFreeStartS - 5)
    : segment.length - 20;

  let deliveryZoneCount = 0;
  for (let i = 0; i < plannedPositionsScratch.length; i++) {
    const baseS = plannedPositionsScratch[i]!;
    const rule = ctx.pickWeightedDeliveryRule(segment.stage.layout.deliveryZones, deliveryRng);
    const def = rule ? getDeliveryZoneDef(rule.deliveryZoneId) : getDeliveryZoneDefByRole('trailside');
    if (!def) continue;

    for (let o = 0; o < DELIVERY_FALLBACK_OFFSETS_M.length; o++) {
      const candS = baseS + DELIVERY_FALLBACK_OFFSETS_M[o]!;
      if (candS < minStartS || candS > maxEndS) continue;
      if (ledger.isInsideRampWindow(candS) || ledger.isInsideNarrowPinch(candS, 6)) continue;
      let inBlockedWindow = false;
      for (let b = 0; b < blocked.length; b++) {
        const bw = blocked[b]!;
        const pad = bw.deliveryPadM ?? 2;
        if (candS > bw.startS - pad && candS < bw.endS + pad) {
          inBlockedWindow = true;
          break;
        }
      }
      if (inBlockedWindow) continue;

      let tooClose = false;
      for (let p = 0; p < ledger.deliveryPositions.length; p++) {
        if (Math.abs(candS - ledger.deliveryPositions[p]!) < 80) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      if (placeDeliveryZone(ctx, def, candS, deliveryRng)) {
        ledger.deliveryPositions.push(candS);
        deliveryZoneCount++;
        break;
      }
    }
  }

  ledger.deliveryPositions.sort((a, b) => a - b);
  const endGap =
    deliveryZoneCount > 0
      ? Math.max(0, segment.length - ledger.deliveryPositions[deliveryZoneCount - 1]!)
      : segment.prevEndDeliveryGapM + segment.length;
  pacing.seedSegmentEndDeliveryGap(segment.id, endGap);
  segment.endDeliveryGapM = endGap;
  return deliveryZoneCount;
}

function placeDeliveryZone(
  ctx: LayoutBakeContext,
  def: DeliveryZoneDef,
  s: number,
  rng: SeededRng,
): boolean {
  const segment = ctx.segment;
  const ledger = ctx.ledger;
  segment.sampleSpineFrame(s, ctx.scratchFrame);
  const hw = ctx.scratchFrame.halfWidth;
  const k = ctx.scratchFrame.curvature;
  const safeX = segment.sampleSafeX(s);
  const primarySide: 1 | -1 = safeX >= 0 ? -1 : 1;

  let chosenVisual = def.landmarkVisual;
  let chosenYawPolicy: LandmarkYawPolicy = def.landmarkYawPolicy ?? 'none';
  let chosenCollider: LandmarkColliderSpec | undefined = def.landmarkCollider;
  let baseClearanceRadius = 4.5;
  let lateralOffsetM = 3.0;
  if (def.landmarkVisualPool && def.landmarkVisualPool.length > 0) {
    const variantRng = rng.fork(`deliv_var_${segment.id}_${Math.round(s)}`);
    const picked = variantRng.pickWeighted(def.landmarkVisualPool, (o) => o.weight);
    if (picked) {
      chosenVisual = picked.visual;
      chosenYawPolicy = picked.yawPolicy ?? chosenYawPolicy;
      chosenCollider = picked.collider ?? chosenCollider;
      baseClearanceRadius = picked.clearanceRadius ?? baseClearanceRadius;
      lateralOffsetM = picked.lateralOffsetM ?? lateralOffsetM;
    }
  }

  const scale =
    chosenVisual.kind === 'procedural' || chosenVisual.kind === 'mesh'
      ? clamp(chosenVisual.scale ?? 1, 0.5, 2)
      : 1;

  const childCount = Math.max(1, def.childVisuals.length);
  const effectiveChildSpreadM =
    BASE_CHILD_SLOT_SPREAD_M * resolveChildSlotSpreadMultiplier(CHARACTER_SCALE_TUNING);
  const outerChildHalfSpanM = (childCount - 1) * 0.5 * effectiveChildSpreadM * Math.cos(0.45);

  let structExtentR = 0;
  let requiredZoneClearance = lateralOffsetM;
  if (chosenCollider) {
    const offX = chosenCollider.offsetX ?? 0;
    const offZ = chosenCollider.offsetZ ?? 0;
    structExtentR =
      (Math.hypot(chosenCollider.halfWidth, chosenCollider.halfDepth) + Math.hypot(offX, offZ)) *
      scale;
    requiredZoneClearance = Math.max(lateralOffsetM, structExtentR + outerChildHalfSpanM + 0.65);
  }

  const trySide = (side: 1 | -1): boolean => {
    if (ledger.isSideBlockedBySpur(s, side)) return false;
    if (segment.spine.hasActiveBermAt(s, side * (hw * 0.85), k, hw)) return false;

    let zoneX = clamp(safeX + side * 4.2, -(hw - 2.4), hw - 2.4);
    let landmarkX = clamp(zoneX + side * requiredZoneClearance, -(hw + 2.0), hw + 2.0);
    let clearanceRadius = baseClearanceRadius;
    if (chosenCollider) {
      if (Math.abs(landmarkX - safeX) < structExtentR + 2.5) {
        landmarkX = clamp(safeX + side * (structExtentR + 2.6), -(hw + 2.0), hw + 2.0);
      }
      if ((landmarkX - zoneX) * side < requiredZoneClearance) {
        zoneX = clamp(landmarkX - side * requiredZoneClearance, -(hw - 2.4), hw - 2.4);
      }
      clearanceRadius = Math.max(clearanceRadius, structExtentR + 0.5);
    }

    if (
      segment.spine.hasActiveBermAt(s, zoneX, k, hw) ||
      segment.spine.hasActiveBermAt(s, landmarkX, k, hw)
    ) {
      return false;
    }

    const zoneYaw = ctx.scratchFrame.yawRad + side * 0.45;
    ctx.samplePlacementSurface(s, zoneX, false);

    const idx = ctx.pools.deliveryZones.add(
      def.id,
      segment.id,
      ctx.scratchPlacement.posX,
      ctx.scratchPlacement.posY,
      ctx.scratchPlacement.posZ,
      zoneYaw,
      def.deliveryRadius,
      def.deliveryLength,
    );
    if (idx < 0) return false;

    ledger.addOccupation(
      idx,
      ctx.scratchPlacement.posX,
      ctx.scratchPlacement.posZ,
      def.deliveryRadius + 2.5,
    );

    ctx.samplePlacementSurface(s, landmarkX, false);
    const landmarkReq: SegmentLandmarkRequirement = {
      id: `deliv_lm_${segment.id}_${Math.round(s)}_${rng.nextInt(100, 999)}`,
      kind: 'deliveryLandmark',
      segmentId: segment.id,
      s,
      x: landmarkX,
      worldX: ctx.scratchPlacement.posX,
      worldY: ctx.scratchPlacement.posY,
      worldZ: ctx.scratchPlacement.posZ,
      yawRad: ctx.scratchFrame.yawRad + side * 0.35,
      clearanceRadius,
      visual: chosenVisual,
      ...(chosenYawPolicy !== 'none' ? { yawPolicy: chosenYawPolicy } : {}),
    };
    segment.addLandmarkRequirement(landmarkReq);
    ledger.addOccupation(
      idx,
      ctx.scratchPlacement.posX,
      ctx.scratchPlacement.posZ,
      clearanceRadius,
    );

    if (chosenCollider) {
      ctx.registerLandmarkCollider(
        landmarkReq,
        chosenVisual,
        chosenYawPolicy,
        chosenCollider,
        scale,
      );
    }

    return true;
  };

  if (trySide(primarySide)) return true;
  return trySide((primarySide === 1 ? -1 : 1) as 1 | -1);
}
