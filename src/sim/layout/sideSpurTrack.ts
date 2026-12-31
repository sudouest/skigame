import { clamp } from '../../core/math';
import { SeededRng } from '../../core/rng';
import { getHazardDefByRole } from '../../content/hazards';
import { isPresentTier } from '../../content/presents';
import type { SpineView } from '../contracts';
import {
  computeHalfpipeFraming,
  computeSideSpurWeavePath,
  evaluateSideSpurWeaveX,
  findSpurPeelOffRange,
  findSpurSeparatedRange,
  getSideSpurWeaveStationLane,
} from '../trailSpine';
import { placeHalfpipeFloorObstacle } from './crevasseAndHalfpipeTrack';
import type { LayoutBakeContext, LayoutBakeResult } from './layoutContext';
import {
  placeHalfpipeFloorSpeedPatches,
  placeOpenTrailSpeedPatches,
} from './speedPatchTrack';

const spurPlacedGiftSScratch = new Float32Array(16);

export function bakeSideSpur(ctx: LayoutBakeContext, startPresentIdx: number): LayoutBakeResult {
  const spur = ctx.segment;
  const ledger = ctx.ledger;
  const spurRng = new SeededRng(spur.seed).fork('spur_layout');
  const treeRng = spurRng.fork('island_trees');
  const spurSlalomSlotRng = spurRng.fork('slalom_slots');
  const spurGateTierRng = spurRng.fork('slalom_tier');
  const floorObstacleRng = spurRng.fork('floor_obstacle');
  const speedPatchRng = spurRng.fork('speed_patches');
  const weavePresentRng = spurRng.fork('weave_presents');

  ledger.reset(spur, null);

  let hazardCount = 0;
  let presentCount = 0;
  let creatureCount = 0;
  let slalomGateCount = 0;
  let speedPatchCount = 0;

  const sideSign: -1 | 1 = spur.spine.sideSpurSideSign < 0 ? -1 : 1;
  let parentSpine: SpineView | null = null;
  if (ctx.segSpines !== undefined && spur.parentSegmentId !== null) {
    for (let i = 0; i < ctx.segSpines.length; i++) {
      if (ctx.segSpines[i]!.id === spur.parentSegmentId) {
        parentSpine = ctx.segSpines[i]!;
        break;
      }
    }
  }
  const peel = findSpurPeelOffRange(spur.spine, ctx.spurPeelScratch);

  // 1. Distinct pine-tree island separating main trail and spur where gap >= 4.2 m
  const pineDef = getHazardDefByRole('framing_tree');
  if (pineDef) {
    const baseScale =
      pineDef.visual.kind === 'procedural' && pineDef.visual.scale !== undefined
        ? pineDef.visual.scale
        : 1.0;
    const vNoseEndS = Math.min(spur.length * 0.34, 96);
    let s = 18;
    let rowIdx = 0;
    while (s <= spur.length - 18) {
      const isVNose = s <= vNoseEndS;
      const stepS = isVNose ? 5.8 : 7.8;
      if (spur.spine.sampleOverlapInfo(s, ctx.overlapInfoScratch)) {
        const absD = Math.abs(ctx.overlapInfoScratch.parentD);
        const parentHw = ctx.overlapInfoScratch.parentHw;
        const spurHw = ctx.overlapInfoScratch.spurHw;
        const gap = absD - parentHw - spurHw;
        if (gap >= 4.2) {
          spur.sampleSpineFrame(s, ctx.scratchFrame);
          const islandMidX = -sideSign * (spurHw + 0.5 * gap);
          const maxHalfSpread = Math.max(0, 0.5 * gap - 2.15);
          const treeSlots = gap >= 18.0 ? 3 : gap >= 9.5 ? 2 : 1;
          const staggerDir = (rowIdx & 1) === 0 ? 1 : -1;
          for (let k = 0; k < treeSlots; k++) {
            let offset: number;
            if (treeSlots === 3) {
              const slotT = k - 1;
              offset =
                slotT * Math.min(maxHalfSpread, Math.max(3.6, maxHalfSpread * 0.78)) +
                treeRng.nextRange(-1.1, 1.1);
            } else if (treeSlots === 2) {
              offset =
                (k === 0 ? -1 : 1) * Math.min(maxHalfSpread, Math.max(2.4, maxHalfSpread * 0.65)) +
                staggerDir * treeRng.nextRange(-0.8, 0.8);
            } else {
              offset = treeRng.nextRange(-maxHalfSpread, maxHalfSpread);
            }
            const treeX = islandMidX + clamp(offset, -maxHalfSpread, maxHalfSpread);
            if (Math.abs(treeX) < spurHw + 2.0) continue;
            const wx = ctx.scratchFrame.posX + treeX * ctx.scratchFrame.rightX;
            const wz = ctx.scratchFrame.posZ + treeX * ctx.scratchFrame.rightZ;
            if (ledger.hasOccupationOverlap(wx, wz, isVNose ? 2.8 : 3.0)) continue;
            spur.projectXZ(wx, wz, ctx.arcProjScratch);
            if (Math.abs(ctx.arcProjScratch.signedX) <= ctx.arcProjScratch.halfWidth + 1.8) {
              continue;
            }
            if (parentSpine !== null) {
              parentSpine.projectXZ(wx, wz, ctx.arcProjScratch);
              if (Math.abs(ctx.arcProjScratch.signedX) <= ctx.arcProjScratch.halfWidth + 1.8) {
                continue;
              }
            }
            if (ctx.mountainField !== undefined) {
              const m = ctx.mountainField.evaluate(wx, wz, ctx.scratchMountain, ctx.segSpines);
              if (
                m.inChasmZone ||
                m.normalY < 0.7 ||
                Math.abs(m.nearestSignedX) <= m.nearestHalfWidth + 1.5
              ) {
                continue;
              }
              ctx.scratchPlacement.posX = wx;
              ctx.scratchPlacement.posY = m.heightY;
              ctx.scratchPlacement.posZ = wz;
              ctx.scratchPlacement.normalX = m.normalX;
              ctx.scratchPlacement.normalY = m.normalY;
              ctx.scratchPlacement.normalZ = m.normalZ;
            } else {
              ctx.samplePlacementSurface(s, treeX, true);
            }
            const hIdx = ctx.pools.hazards.add(
              pineDef.id,
              spur.id,
              ctx.scratchPlacement.posX,
              ctx.scratchPlacement.posY,
              ctx.scratchPlacement.posZ,
              ctx.scratchPlacement.normalX,
              ctx.scratchPlacement.normalY,
              ctx.scratchPlacement.normalZ,
              treeRng.nextRange(0, Math.PI * 2),
              baseScale * treeRng.nextRange(0.92, 1.15),
              pineDef.collider.radius,
              pineDef.collider.height,
              pineDef.lethal,
            );
            if (hIdx >= 0) {
              ledger.addOccupation(hIdx, wx, wz, isVNose ? 2.6 : 2.9);
              hazardCount++;
            }
          }
          rowIdx++;
        }
      }
      s += stepS;
    }
  }

  // 2. Third-aligned 2x slalom gates along weave stations
  const theme = spur.spurTheme ?? 'powderGully';
  const isHalfpipe = theme === 'treeHalfpipe';
  const weavePath = computeSideSpurWeavePath(spur.spine, ctx.spurWeaveScratch);
  const sep = findSpurSeparatedRange(spur.spine, 1.5, ctx.spurSepScratch);
  const gateMinS = sep.valid
    ? Math.max(sep.startS, peel.entryPeelS + 16)
    : Math.max(spur.spine.spurReliefStartS + 10, peel.entryPeelS + 16);
  const gateMaxS = sep.valid
    ? Math.min(sep.endS, peel.exitRejoinS - 12)
    : Math.min(spur.spine.spurReliefEndS - 10, peel.exitRejoinS - 12);

  const sampleSpurEffHalfW = (gs: number): number => {
    spur.sampleSpineFrame(gs, ctx.scratchFrame);
    return isHalfpipe
      ? computeHalfpipeFraming(ctx.scratchFrame.halfWidth, ctx.halfpipeFramingScratch).pipeOuterX
      : ctx.scratchFrame.halfWidth;
  };

  const quarterM = weavePath.halfPeriodM * 0.5;
  const spurIsHarder = spur.forkDifficultyRole === 'harder';
  const spurIsEasier = spur.forkDifficultyRole === 'easier';
  const maxSpurGates = spurIsEasier ? 1 : 2;
  if (gateMaxS > gateMinS + 2 && (!spurIsEasier || spurSlalomSlotRng.nextBool(0.5))) {
    const kMin = Math.ceil((gateMinS - weavePath.phaseOriginS) / quarterM);
    const kMax = Math.floor((gateMaxS - weavePath.phaseOriginS) / quarterM);
    let curK = kMin;
    while (curK <= kMax && slalomGateCount < maxSpurGates) {
      const targetLane = (spurSlalomSlotRng.nextInt(0, 3) - 1) as -1 | 0 | 1;
      let match0 = -1;
      let match1 = -1;
      const limitK = Math.min(kMax, curK + 3);
      for (let k = curK; k <= limitK; k++) {
        if (getSideSpurWeaveStationLane(weavePath, k) === targetLane) {
          if (match0 < 0) match0 = k;
          else if (match1 < 0) match1 = k;
        }
      }
      const pickedK =
        match1 >= 0 && spurSlalomSlotRng.nextBool(0.5) ? match1 : match0 >= 0 ? match0 : curK;
      const gs = weavePath.phaseOriginS + pickedK * quarterM;
      const idx = ctx.placeThirdAlignedGate(
        gs,
        getSideSpurWeaveStationLane(weavePath, pickedK),
        sampleSpurEffHalfW(gs),
        slalomGateCount & 1,
        parentSpine,
        ctx.resolveSlalomGateMultiplier(spurIsHarder, spurGateTierRng),
      );
      if (idx >= 0) {
        slalomGateCount++;
        curK = pickedK + 5;
      } else {
        curK = pickedK + 1;
      }
    }
    if (slalomGateCount === 0) {
      const lane = (spurSlalomSlotRng.nextInt(0, 3) - 1) as -1 | 0 | 1;
      const baseS = 0.5 * (gateMinS + gateMaxS);
      for (let attempt = 0; attempt < 3; attempt++) {
        const offset = attempt === 0 ? 0 : attempt === 1 ? -14 : 14;
        const gs = clamp(baseS + offset, gateMinS, gateMaxS);
        const idx = ctx.placeThirdAlignedGate(
          gs,
          lane,
          sampleSpurEffHalfW(gs),
          slalomGateCount & 1,
          parentSpine,
          ctx.resolveSlalomGateMultiplier(spurIsHarder, spurGateTierRng),
        );
        if (idx >= 0) {
          slalomGateCount++;
          break;
        }
      }
    }
  }

  // 3. Theme-specific floor-clamped bear & tailwind speed patches
  if (isHalfpipe) {
    const rampM = spur.spine.getHalfpipeEnvelopeRampM();
    const fullStartS = spur.spine.featureStartS + rampM;
    const fullEndS = spur.spine.featureEndS - rampM;
    if (fullEndS > fullStartS + 12) {
      const counts = ctx.halfpipeCountsScratch;
      counts.hazardCount = 0;
      counts.presentCount = 0;
      counts.creatureCount = 0;
      counts.slalomGateCount = 0;
      counts.speedPatchCount = 0;
      const kMid = Math.round((0.5 * (fullStartS + fullEndS) - weavePath.phaseOriginS) / quarterM);
      const midCrestK = getSideSpurWeaveStationLane(weavePath, kMid) !== 0 ? kMid : kMid + 1;
      const midCrestS = clamp(
        weavePath.phaseOriginS + midCrestK * quarterM,
        fullStartS + 4,
        fullEndS - 4,
      );
      const midCrestWallSign: -1 | 1 =
        getSideSpurWeaveStationLane(weavePath, midCrestK) < 0 ? -1 : 1;
      placeHalfpipeFloorObstacle(
        ctx,
        floorObstacleRng,
        spur.spine.difficultyOverrides,
        midCrestS,
        midCrestWallSign,
        -weavePath.halfPeriodM,
        weavePath.halfPeriodM,
        3,
        fullStartS,
        fullEndS,
        counts,
      );
      creatureCount += counts.creatureCount;
      speedPatchCount += placeHalfpipeFloorSpeedPatches(
        ctx,
        speedPatchRng,
        spur.spine.featureStartS,
        spur.spine.featureEndS,
        fullStartS,
        fullEndS,
        weavePath.phaseOriginS,
        weavePath.halfPeriodM,
        weavePath.startSign,
      );
    }
  } else {
    speedPatchCount += placeOpenTrailSpeedPatches(
      ctx,
      speedPatchRng,
      Math.max(spur.spine.spurReliefStartS + 14, peel.entryPeelS + 20),
      Math.min(spur.spine.spurReliefEndS - 12, spur.length - 18),
      true,
    );
  }

  // 4. Dynamically paced weaving presents bounded by role-scaled [min, max] (max 1 deluxe)
  const spurRange = ctx.config.presentBudgetTuning.sideSpurByRole[spur.forkDifficultyRole];
  const minSpur = spurRange.min;
  const maxSpur = spurRange.max;
  const weaveSpan = Math.max(0, weavePath.endS - weavePath.startS);
  let spurHasDeluxe = false;
  if (weaveSpan > 0 && maxSpur > 0) {
    const baseTarget = Math.round(
      clamp(minSpur + ((weaveSpan - 140) / 170) * (maxSpur - minSpur), minSpur, maxSpur),
    );
    const targetCount = clamp(baseTarget + weavePresentRng.nextInt(-1, 2), minSpur, maxSpur);
    const slotSpan = weaveSpan / targetCount;
    const offsets = [0, 5, -5, 10, -10] as const;
    let coveredThirds = 0;
    let placedSCount = 0;

    const classifyStrictThirdBit = (s: number): number => {
      spur.sampleSpineFrame(s, ctx.scratchFrame);
      const hw = ctx.scratchFrame.halfWidth;
      const effHalfW = isHalfpipe
        ? computeHalfpipeFraming(hw, ctx.halfpipeFramingScratch).pipeOuterX
        : hw;
      const midThird = effHalfW / 3;
      const projectedSignedX =
        evaluateSideSpurWeaveX(weavePath, s, hw, isHalfpipe) * Math.cos(ctx.scratchFrame.bankRad);
      if (projectedSignedX < -midThird * 1.08) return 1;
      if (Math.abs(projectedSignedX) < midThird * 0.85) return 2;
      if (projectedSignedX > midThird * 1.08) return 4;
      return 0;
    };

    const isFarFromPlacedSpurGifts = (s: number, minSepM: number): boolean => {
      for (let p = 0; p < placedSCount; p++) {
        if (Math.abs(s - spurPlacedGiftSScratch[p]!) < minSepM) return false;
      }
      return true;
    };

    const tryPlaceSpurGift = (s: number): boolean => {
      spur.sampleSpineFrame(s, ctx.scratchFrame);
      const hw = ctx.scratchFrame.halfWidth;
      const effHalfW = isHalfpipe
        ? computeHalfpipeFraming(hw, ctx.halfpipeFramingScratch).pipeOuterX
        : hw;
      const xLat = evaluateSideSpurWeaveX(weavePath, s, hw, isHalfpipe);
      ctx.samplePlacementSurface(s, xLat, true);
      const wx = ctx.scratchPlacement.posX;
      const wz = ctx.scratchPlacement.posZ;
      if (parentSpine !== null) {
        parentSpine.projectXZ(wx, wz, ctx.arcProjScratch);
        if (Math.abs(ctx.arcProjScratch.signedX) <= ctx.arcProjScratch.halfWidth + 1.2) {
          return false;
        }
      } else if (spur.spine.sampleOverlapInfo(s, ctx.overlapInfoScratch)) {
        if (
          Math.abs(ctx.overlapInfoScratch.parentD + xLat) <=
          ctx.overlapInfoScratch.parentHw + 1.2
        ) {
          return false;
        }
      }
      if (ledger.hasOccupationOverlap(wx, wz, 0.45)) return false;
      const giftDefId = ctx.pickWeavePresentId(
        weavePresentRng,
        Math.abs(xLat) / Math.max(1, effHalfW),
        !spurHasDeluxe,
        spur.forkDifficultyRole,
      );
      if (isPresentTier(giftDefId, 'deluxe')) spurHasDeluxe = true;
      const pIdx = ctx.pools.presents.add(
        giftDefId,
        spur.id,
        wx,
        ctx.scratchPlacement.posY,
        wz,
        weavePresentRng.nextRange(0, Math.PI * 2),
        ctx.scratchPlacement.normalX,
        ctx.scratchPlacement.normalY,
        ctx.scratchPlacement.normalZ,
      );
      if (pIdx < 0) return false;
      if (placedSCount < spurPlacedGiftSScratch.length) {
        spurPlacedGiftSScratch[placedSCount++] = s;
      }
      const projectedSignedX = xLat * Math.cos(ctx.scratchFrame.bankRad);
      const midThird = effHalfW / 3;
      if (projectedSignedX < -midThird * 1.08) coveredThirds |= 1;
      else if (Math.abs(projectedSignedX) < midThird * 0.85) coveredThirds |= 2;
      else if (projectedSignedX > midThird * 1.08) coveredThirds |= 4;
      presentCount++;
      return true;
    };

    for (let k = 0; k < targetCount && presentCount < maxSpur; k++) {
      const baseS =
        weavePath.startS +
        (k + 0.5) * slotSpan +
        weavePresentRng.nextRange(-slotSpan * 0.22, slotSpan * 0.22);
      const missingCount =
        ((coveredThirds & 1) === 0 ? 1 : 0) +
        ((coveredThirds & 2) === 0 ? 1 : 0) +
        ((coveredThirds & 4) === 0 ? 1 : 0);
      const remainingSlots = targetCount - k;
      let placed = false;

      if (remainingSlots <= missingCount) {
        const reqBit = (coveredThirds & 1) === 0 ? 1 : (coveredThirds & 2) === 0 ? 2 : 4;
        for (let sepPass = 0; sepPass < 2 && !placed; sepPass++) {
          const minSep = sepPass === 0 ? 7.5 : 4.0;
          for (let dist = 0; dist <= weaveSpan; dist += 2) {
            const s0 = clamp(baseS + dist, weavePath.startS, weavePath.endS);
            if (
              classifyStrictThirdBit(s0) === reqBit &&
              isFarFromPlacedSpurGifts(s0, minSep) &&
              tryPlaceSpurGift(s0)
            ) {
              placed = true;
              break;
            }
            if (dist > 0) {
              const s1 = clamp(baseS - dist, weavePath.startS, weavePath.endS);
              if (
                s1 !== s0 &&
                classifyStrictThirdBit(s1) === reqBit &&
                isFarFromPlacedSpurGifts(s1, minSep) &&
                tryPlaceSpurGift(s1)
              ) {
                placed = true;
                break;
              }
            }
            if (baseS + dist >= weavePath.endS && baseS - dist <= weavePath.startS) break;
          }
        }
      }

      if (!placed) {
        for (let o = 0; o < offsets.length; o++) {
          const s = clamp(baseS + offsets[o]!, weavePath.startS, weavePath.endS);
          if (isFarFromPlacedSpurGifts(s, 5.0) && tryPlaceSpurGift(s)) {
            placed = true;
            break;
          }
        }
      }
    }

    if (coveredThirds !== 7 && presentCount < maxSpur) {
      for (let bitIdx = 0; bitIdx < 3 && presentCount < maxSpur; bitIdx++) {
        const reqBit = 1 << bitIdx;
        if ((coveredThirds & reqBit) !== 0) continue;
        for (let s = weavePath.startS; s <= weavePath.endS; s += 3) {
          if (
            classifyStrictThirdBit(s) === reqBit &&
            isFarFromPlacedSpurGifts(s, 6.0) &&
            tryPlaceSpurGift(s)
          ) {
            break;
          }
        }
      }
    }

    if (presentCount < minSpur) {
      for (
        let s = weavePath.startS;
        s <= weavePath.endS && presentCount < minSpur;
        s += 10
      ) {
        if (isFarFromPlacedSpurGifts(s, 6.0)) {
          tryPlaceSpurGift(s);
        }
      }
    }
  }

  const maxDoublePresentPoints = ctx.computeBakedDoublePresentPoints(startPresentIdx);
  spur.maxDoublePresentPoints = maxDoublePresentPoints;
  if (spur.forkBenchmarkMaxPoints <= 0) {
    spur.forkBenchmarkMaxPoints = maxDoublePresentPoints;
  }
  return {
    deliveryZoneCount: 0,
    hazardCount,
    presentCount,
    maxDoublePresentPoints,
    creatureCount,
    rampCount: 0,
    slalomGateCount,
    speedPatchCount,
  };
}
