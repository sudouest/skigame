import { clamp } from '../../core/math';
import type { SeededRng } from '../../core/rng';
import { computeOpenTrailSlopeWeight } from '../../content/gameplayTuning';
import { sanitizeUnitProbability } from '../../content/stages';
import {
  SPEED_PATCH_KIND_HALFPIPE_FLOOR,
  SPEED_PATCH_KIND_OPEN_TRAIL,
  SPEED_PATCH_SAMPLE_COUNT,
} from '../contracts';
import { isPointAtCrevasseCutout } from '../crevasseFissure';
import { computeHalfpipeFraming } from '../trailSpine';
import type { LayoutBakeContext } from './layoutContext';

export function bakeSpeedPatchRibbon(
  ctx: LayoutBakeContext,
  halfWidth: number,
  strength: number,
  kind: 0 | 1,
): boolean {
  const S = SPEED_PATCH_SAMPLE_COUNT;
  const segment = ctx.segment;
  const cutout = segment.crevasseCutout;

  for (let r = 0; r < S; r++) {
    const rPrev = r > 0 ? r - 1 : 0;
    const rNext = r < S - 1 ? r + 1 : S - 1;
    let tx = ctx.spCenterX[rNext]! - ctx.spCenterX[rPrev]!;
    let tz = ctx.spCenterZ[rNext]! - ctx.spCenterZ[rPrev]!;
    const tLen = Math.hypot(tx, tz);
    if (tLen > 1e-5) {
      tx /= tLen;
      tz /= tLen;
    } else {
      segment.sampleSpineFrame(ctx.spS[r]!, ctx.scratchFrame);
      const fLen = Math.hypot(ctx.scratchFrame.forwardX, ctx.scratchFrame.forwardZ) || 1;
      tx = ctx.scratchFrame.forwardX / fLen;
      tz = ctx.scratchFrame.forwardZ / fLen;
    }

    // Right-handed XZ perpendicular to downhill forward (forward x +Y = (-tz, 0, tx))
    const rx = -tz;
    const rz = tx;
    const cx = ctx.spCenterX[r]!;
    const cz = ctx.spCenterZ[r]!;
    const lx = cx - rx * halfWidth;
    const lz = cz - rz * halfWidth;
    const rxp = cx + rx * halfWidth;
    const rzp = cz + rz * halfWidth;

    if (
      cutout !== undefined &&
      (isPointAtCrevasseCutout(cutout, cx, cz, 1.5) ||
        isPointAtCrevasseCutout(cutout, lx, lz, 1.5) ||
        isPointAtCrevasseCutout(cutout, rxp, rzp, 1.5))
    ) {
      return false;
    }

    ctx.spLeftX[r] = lx;
    ctx.spLeftZ[r] = lz;
    ctx.spRightX[r] = rxp;
    ctx.spRightZ[r] = rzp;

    if (ctx.mountainField !== undefined) {
      const mc = ctx.mountainField.evaluate(cx, cz, ctx.scratchMountain, ctx.segSpines);
      ctx.spCenterY[r] = mc.heightY;
      const cNx = mc.normalX;
      const cNy = mc.normalY;
      const cNz = mc.normalZ;

      const ml = ctx.mountainField.evaluate(lx, lz, ctx.scratchMountain, ctx.segSpines);
      ctx.spLeftY[r] = ml.heightY;
      const lNx = ml.normalX;
      const lNy = ml.normalY;
      const lNz = ml.normalZ;

      const mr = ctx.mountainField.evaluate(rxp, rzp, ctx.scratchMountain, ctx.segSpines);
      ctx.spRightY[r] = mr.heightY;
      const rNx = mr.normalX;
      const rNy = mr.normalY;
      const rNz = mr.normalZ;

      const avgNx = cNx * 0.5 + (lNx + rNx) * 0.25;
      const avgNy = cNy * 0.5 + (lNy + rNy) * 0.25;
      const avgNz = cNz * 0.5 + (lNz + rNz) * 0.25;
      const nLen = Math.hypot(avgNx, avgNy, avgNz);
      if (nLen > 1e-5) {
        ctx.spNormalX[r] = avgNx / nLen;
        ctx.spNormalY[r] = avgNy / nLen;
        ctx.spNormalZ[r] = avgNz / nLen;
      } else {
        ctx.spNormalX[r] = 0;
        ctx.spNormalY[r] = 1;
        ctx.spNormalZ[r] = 0;
      }
    } else {
      const rowS = ctx.spS[r]!;
      const rowLat = ctx.spLat[r]!;
      segment.sampleSpineFrame(rowS, ctx.scratchFrame);
      ctx.samplePlacementSurface(rowS, rowLat, true);
      ctx.spCenterY[r] = ctx.scratchPlacement.posY;
      ctx.spNormalX[r] = ctx.scratchPlacement.normalX;
      ctx.spNormalY[r] = ctx.scratchPlacement.normalY;
      ctx.spNormalZ[r] = ctx.scratchPlacement.normalZ;

      segment.evaluatePisteHeight(rowS, rowLat - halfWidth, ctx.scratchPiste);
      ctx.spLeftY[r] = ctx.scratchPiste.heightY;
      segment.evaluatePisteHeight(rowS, rowLat + halfWidth, ctx.scratchPiste);
      ctx.spRightY[r] = ctx.scratchPiste.heightY;
    }
  }

  let arcLength = 0;
  for (let r = 0; r < S - 1; r++) {
    arcLength += Math.hypot(
      ctx.spCenterX[r + 1]! - ctx.spCenterX[r]!,
      ctx.spCenterZ[r + 1]! - ctx.spCenterZ[r]!,
    );
  }

  const idx = ctx.pools.speedPatches.add(
    segment.id,
    arcLength,
    halfWidth,
    strength,
    kind,
    ctx.spCenterX,
    ctx.spCenterY,
    ctx.spCenterZ,
    ctx.spLeftX,
    ctx.spLeftY,
    ctx.spLeftZ,
    ctx.spRightX,
    ctx.spRightY,
    ctx.spRightZ,
    ctx.spNormalX,
    ctx.spNormalY,
    ctx.spNormalZ,
  );
  return idx >= 0;
}

export function placeHalfpipeFloorSpeedPatches(
  ctx: LayoutBakeContext,
  spRng: SeededRng,
  sStart: number,
  sEnd: number,
  fullStartS: number,
  fullEndS: number,
  phaseOriginS: number,
  halfPeriodM: number,
  startSign: -1 | 1,
): number {
  const S = SPEED_PATCH_SAMPLE_COUNT;
  const segment = ctx.segment;
  let placed = 0;

  const tryBuildFloorPatch = (
    centerS: number,
    wallFrom: 1 | -1,
    patchLen: number,
    halfWidth: number,
  ): boolean => {
    const minBoundS = sStart + 8;
    const maxBoundS = sEnd - 8;
    if (maxBoundS - minBoundS < 14) return false;
    const clampedLen = Math.min(patchLen, maxBoundS - minBoundS);
    const startS = clamp(centerS - clampedLen * 0.5, minBoundS, maxBoundS - clampedLen);

    for (let r = 0; r < S; r++) {
      const u = r / (S - 1);
      const s = startS + u * clampedLen;
      segment.sampleSpineFrame(s, ctx.scratchFrame);
      const framing = computeHalfpipeFraming(
        ctx.scratchFrame.halfWidth,
        ctx.halfpipeFramingScratch,
      );
      const weaveAmp = Math.min(1.2, Math.max(0.55, framing.floorHalfW * 0.56));
      const maxLat = Math.max(0.4, framing.floorHalfW + 0.45 - halfWidth * 0.35);
      const latX = clamp(
        wallFrom * weaveAmp * Math.cos(Math.PI * u) + 0.22 * Math.sin(Math.PI * 2 * u),
        -maxLat,
        maxLat,
      );
      const cx = ctx.scratchFrame.posX + latX * ctx.scratchFrame.rightX;
      const cz = ctx.scratchFrame.posZ + latX * ctx.scratchFrame.rightZ;
      if (ctx.hasStaticObstacleOverlapOnSegment(cx, cz, halfWidth + 1.4)) {
        return false;
      }
      ctx.spS[r] = s;
      ctx.spLat[r] = latX;
      ctx.spCenterX[r] = cx;
      ctx.spCenterZ[r] = cz;
    }

    return bakeSpeedPatchRibbon(ctx, halfWidth, 1.0, SPEED_PATCH_KIND_HALFPIPE_FLOOR);
  };

  const safeHalfPeriod = Math.max(16, halfPeriodM);
  const mMin = Math.ceil((fullStartS - 6 - phaseOriginS) / safeHalfPeriod);
  const mMax = Math.floor((fullEndS + 6 - phaseOriginS) / safeHalfPeriod);
  const crossCount = mMax - mMin + 1;

  if (crossCount >= 1) {
    const targetCount = Math.min(3, crossCount);
    for (let slot = 0; slot < targetCount; slot++) {
      const m =
        targetCount === crossCount
          ? mMin + slot
          : mMin + Math.round((slot * (crossCount - 1)) / Math.max(1, targetCount - 1));
      const wallFrom: 1 | -1 = (m & 1) === 0 ? (startSign === 1 ? -1 : 1) : startSign;
      const crossCenterS = phaseOriginS + m * safeHalfPeriod;
      const patchLen = spRng.nextRange(20, 28);
      const halfWidth = spRng.nextRange(1.7, 1.9);
      if (tryBuildFloorPatch(crossCenterS, wallFrom, patchLen, halfWidth)) {
        placed++;
      }
    }
  }

  if (placed === 0) {
    const patchLen = clamp(spRng.nextRange(20, 28), 16, Math.max(16, fullEndS - fullStartS - 2));
    const halfWidth = spRng.nextRange(1.7, 1.9);
    if (tryBuildFloorPatch(0.5 * (fullStartS + fullEndS), startSign, patchLen, halfWidth)) {
      placed++;
    }
  }

  return placed;
}

export function placeOpenTrailSpeedPatches(
  ctx: LayoutBakeContext,
  spRng: SeededRng,
  minStartS: number,
  maxEndS: number,
  isPowderGully: boolean,
  chanceMult = 1.0,
): number {
  const segment = ctx.segment;
  if (segment.isGoalStage || segment.isLevelEntry) return 0;
  const baseStageChance = sanitizeUnitProbability(segment.stage.terrain.speedPatchChance);
  const stageChance = baseStageChance > 0 ? clamp(baseStageChance * chanceMult, 0, 0.95) : 0;
  if (stageChance <= 0) return 0;
  const availSpanM = maxEndS - minStartS;
  if (availSpanM < 24) return 0;

  const S = SPEED_PATCH_SAMPLE_COUNT;
  const maxPitchDegLimit = ctx.config.speedPatchTuning.openTrailMaxPitchDeg;
  const slotStep = isPowderGully ? 52 : 56;
  const cutout = segment.crevasseCutout;
  const ledger = ctx.ledger;
  let placed = 0;

  for (let slotS = minStartS; slotS <= maxEndS - 24; slotS += slotStep) {
    const rawPatchLen = spRng.nextRange(24, 34);
    const halfWidth = spRng.nextRange(1.8, 2.1);
    const jitterS = spRng.nextRange(-4, 6);
    const weaveAmp = spRng.nextRange(0.7, 1.35);
    const weavePhase = spRng.nextRange(0, Math.PI * 2);
    const weaveCycles = spRng.nextRange(0.65, 1.0);
    const baseLatOffset = spRng.nextRange(-1.2, 1.2);
    const roll = spRng.next();

    const patchLen = Math.min(rawPatchLen, availSpanM);
    if (patchLen < 24 || maxEndS - patchLen < minStartS) continue;
    const startS = clamp(slotS + jitterS, minStartS, maxEndS - patchLen);
    const endS = startS + patchLen;
    if (endS > maxEndS) continue;

    if (
      !isPowderGully &&
      (ledger.overlapsRampWindow(startS - 6, endS + 6) ||
        ledger.overlapsDeliveryWindow(startS - 12, endS + 12))
    ) {
      continue;
    }

    let maxPitchDeg = 0;
    let windowValid = true;
    for (let r = 0; r < S; r++) {
      const u = r / (S - 1);
      const s = startS + u * patchLen;
      segment.sampleSpineFrame(s, ctx.scratchFrame);
      if (ctx.scratchFrame.dividerHalfWidth > 0.1) {
        windowValid = false;
        break;
      }
      const pitchDeg = (-ctx.scratchFrame.pitchRad * 180) / Math.PI;
      if (pitchDeg > maxPitchDeg) {
        maxPitchDeg = pitchDeg;
      }
    }
    if (!windowValid) continue;

    const slopeWeight = computeOpenTrailSlopeWeight(maxPitchDeg, maxPitchDegLimit);
    if (slopeWeight <= 0) continue;
    if (roll >= stageChance * slopeWeight) continue;

    const altOffset = baseLatOffset >= 0 ? -2.2 : 2.2;
    let baked = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const candOffset = attempt === 0 ? baseLatOffset : attempt === 1 ? 0 : altOffset;
      let laneClear = true;

      for (let r = 0; r < S; r++) {
        const u = r / (S - 1);
        const s = startS + u * patchLen;
        segment.sampleSpineFrame(s, ctx.scratchFrame);
        const hw = ctx.scratchFrame.halfWidth;
        const k = ctx.scratchFrame.curvature;
        const maxLat = hw - halfWidth - 1.5;
        if (maxLat < 0.5) {
          laneClear = false;
          break;
        }

        const safeX = segment.sampleSafeX(s);
        const centerLat = clamp(
          safeX + candOffset + Math.sin(u * Math.PI * 2 * weaveCycles + weavePhase) * weaveAmp,
          -maxLat,
          maxLat,
        );
        if (
          segment.spine.hasActiveBermAt(s, centerLat, k, hw) ||
          segment.spine.hasActiveBermAt(s, centerLat - halfWidth, k, hw) ||
          segment.spine.hasActiveBermAt(s, centerLat + halfWidth, k, hw)
        ) {
          laneClear = false;
          break;
        }
        if (!isPowderGully && ledger.isInsideSpurMouth(s, centerLat, hw)) {
          laneClear = false;
          break;
        }

        const cx = ctx.scratchFrame.posX + centerLat * ctx.scratchFrame.rightX;
        const cz = ctx.scratchFrame.posZ + centerLat * ctx.scratchFrame.rightZ;
        if (cutout !== undefined && isPointAtCrevasseCutout(cutout, cx, cz, halfWidth + 1.5)) {
          laneClear = false;
          break;
        }
        if (
          ledger.hasOccupationOverlap(cx, cz, halfWidth + 1.4) ||
          ctx.hasStaticObstacleOverlapOnSegment(cx, cz, halfWidth + 1.4) ||
          (!isPowderGully &&
            ledger.overlapsAttachedSideSpur(
              cx,
              cz,
              centerLat * centerLat,
              halfWidth + 1.5,
            ))
        ) {
          laneClear = false;
          break;
        }

        ctx.spS[r] = s;
        ctx.spLat[r] = centerLat;
        ctx.spCenterX[r] = cx;
        ctx.spCenterZ[r] = cz;
      }

      if (!laneClear) continue;

      const strength = clamp(0.85 + 0.15 * slopeWeight, 0.85, 1.0);
      if (bakeSpeedPatchRibbon(ctx, halfWidth, strength, SPEED_PATCH_KIND_OPEN_TRAIL)) {
        baked = true;
        placed++;
        break;
      }
    }

    if (baked) {
      slotS = Math.max(slotS, endS + 14 - slotStep);
    }
  }

  return placed;
}
