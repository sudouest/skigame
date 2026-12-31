import { clamp } from '../../core/math';
import type { SeededRng } from '../../core/rng';
import type { LevelDifficultyModifiers } from '../../content/campaignLevels';
import { getCreatureDefByRole } from '../../content/creatures';
import {
  getHazardDefByRole,
  getRampDefByTier,
  SNOW_BRIDGE_ARCH_DEF_ID,
  SNOW_BRIDGE_ARCH_DROP_M,
  SNOW_BRIDGE_SUSPENSION_DEF_ID,
  SNOW_BRIDGE_WIDTH_M,
} from '../../content/hazards';
import {
  getPresentIdByTier,
  isPresentTier,
  promotePresentDefId,
} from '../../content/presents';
import {
  DECK_SURFACE_PACKED,
  evaluateDeckSurfaceAt,
  getDeckCamberM,
  SNOW_BRIDGE_APRON_LENGTH_M,
  SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
} from '../contracts';
import { CREVASSE_JUMP_LEAD_INSET_M } from '../crevasseFissure';
import { validateJumpReachability } from '../segmentPacing';
import {
  computeHalfpipeFraming,
  computeHalfpipeWeavePath,
  evaluateHalfpipeWeaveX,
  getHalfpipeWeaveStationLane,
} from '../trailSpine';
import type { BlockedWindow } from './clearanceLedger';
import {
  computePitchedRampHalfLengthM,
  CREVASSE_BRIDGE_GIFT_TIERS,
  CREVASSE_JUMP_GIFT_TIERS,
  type LayoutBakeContext,
} from './layoutContext';
import { placeRampAerialPresents } from './rampAndAerialTrack';
import { placeHalfpipeFloorSpeedPatches } from './speedPatchTrack';

export interface CrevasseBakeResult {
  readonly crevasseRange: BlockedWindow | null;
  readonly rampCount: number;
  readonly presentCount: number;
}

export function bakeCrevasseCrossing(
  ctx: LayoutBakeContext,
  crevasseRng: SeededRng,
): CrevasseBakeResult {
  const segment = ctx.segment;
  if (segment.spine.pisteFeatureKind !== 'crevasse') {
    return { crevasseRange: null, rampCount: 0, presentCount: 0 };
  }

  const s0 = segment.spine.featureStartS;
  const s1 = segment.spine.featureEndS;
  const crevasseRange: BlockedWindow = { startS: s0, endS: s1 };
  const offsetX = segment.spine.featureOffsetX;
  const fr = ctx.config.forkRewardTuning;
  let rampCount = 0;
  let presentCount = 0;

  if (segment.spine.featureCrevasseCrossing === 'bridge') {
    segment.sampleSpineFrame(s0, ctx.scratchFrame);
    const p0x = ctx.scratchFrame.posX + offsetX * ctx.scratchFrame.rightX;
    const p0y = ctx.scratchFrame.posY + offsetX * ctx.scratchFrame.rightY;
    const p0z = ctx.scratchFrame.posZ + offsetX * ctx.scratchFrame.rightZ;
    segment.sampleSpineFrame(s1, ctx.scratchFrame);
    const p1x = ctx.scratchFrame.posX + offsetX * ctx.scratchFrame.rightX;
    const p1y = ctx.scratchFrame.posY + offsetX * ctx.scratchFrame.rightY;
    const p1z = ctx.scratchFrame.posZ + offsetX * ctx.scratchFrame.rightZ;

    const dx = p1x - p0x;
    const dy = p1y - p0y;
    const dz = p1z - p0z;
    const horizLen = Math.hypot(dx, dz);
    const chordLen = Math.hypot(horizLen, dy);
    const bridgeYaw = Math.atan2(-dx, -dz);
    const bridgePitch = Math.atan2(dy, horizLen);
    const bridgeLen = chordLen + 4.0;
    const midX = 0.5 * (p0x + p1x);
    const midY = 0.5 * (p0y + p1y);
    const midZ = 0.5 * (p0z + p1z);

    const deckDefId =
      segment.spine.featureBridgeStyle === 'suspension'
        ? SNOW_BRIDGE_SUSPENSION_DEF_ID
        : SNOW_BRIDGE_ARCH_DEF_ID;
    const bridgeIdx = ctx.pools.decks.add(
      deckDefId,
      segment.id,
      midX,
      midY,
      midZ,
      bridgeYaw,
      bridgePitch,
      SNOW_BRIDGE_WIDTH_M,
      bridgeLen,
      SNOW_BRIDGE_ARCH_DROP_M,
      SNOW_BRIDGE_APRON_LENGTH_M,
      SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
      DECK_SURFACE_PACKED,
    );
    if (bridgeIdx >= 0) {
      ctx.ledger.addRampWindow(s0 - 18, s1 + 18, 34);
      if (ctx.isHarderBranch && fr.crevasseTreasureEnabled) {
        const crevGiftRng = crevasseRng.fork('crevasse_treasure');
        const camberM = getDeckCamberM(deckDefId);
        for (let g = 0; g < CREVASSE_BRIDGE_GIFT_TIERS.length; g++) {
          const u = CREVASSE_BRIDGE_GIFT_TIERS.length === 1 ? 0.5 : 0.35 + g * 0.3;
          const gx = p0x + dx * u;
          const chordY = p0y + dy * u;
          const gz = p0z + dz * u;
          const deckHit = evaluateDeckSurfaceAt(
            gx,
            gz,
            chordY,
            ctx.pools.decks,
            ctx.crevasseDeckScratch,
            1.5,
            4.0,
          );
          const uCamber = 2 * u - 1;
          const gy = deckHit
            ? ctx.crevasseDeckScratch.heightY
            : chordY + camberM * (1 - uCamber * uCamber);
          const nx = deckHit ? ctx.crevasseDeckScratch.normalX : 0;
          const ny = deckHit ? ctx.crevasseDeckScratch.normalY : 1;
          const nz = deckHit ? ctx.crevasseDeckScratch.normalZ : 0;
          let giftId: string = getPresentIdByTier(CREVASSE_BRIDGE_GIFT_TIERS[g]!);
          if (fr.hardBranchSelectiveTierShift > 0) {
            giftId =
              g === 0 && crevGiftRng.nextBool(0.2)
                ? getPresentIdByTier('deluxe')
                : promotePresentDefId(giftId, fr.hardBranchSelectiveTierShift, 'rare');
          }
          const addedIdx = ctx.pools.presents.add(
            giftId,
            segment.id,
            gx,
            gy,
            gz,
            crevGiftRng.nextRange(0, Math.PI * 2),
            nx,
            ny,
            nz,
          );
          if (addedIdx >= 0) {
            presentCount++;
          }
        }
      }
    }
    return { crevasseRange, rampCount, presentCount };
  }

  const steepDef = getRampDefByTier('steep');
  const reach = validateJumpReachability(
    segment,
    Math.max(12, s0 - 6),
    Math.max(12, s1 - s0 - 4),
    steepDef.id,
    ctx.courierEnvelope,
  );
  const jumpLandingEndS = Math.max(s1 + 22, s0 + reach.requiredClearanceM);
  ctx.ledger.addRampWindow(s0 - 18, jumpLandingEndS, 34);
  if (steepDef) {
    const midS = 0.5 * (s0 + s1);
    const halfSpanS = 0.5 * (s1 - s0);
    const minJumpLeadDs = -halfSpanS + CREVASSE_JUMP_LEAD_INSET_M;
    segment.sampleSpineFrame(s0 - 2.0, ctx.scratchFrame);
    const approxCosP = Math.max(0.5, Math.cos(ctx.scratchFrame.pitchRad));
    const approxPitchedHalfL = computePitchedRampHalfLengthM(
      steepDef.length,
      steepDef.height,
      ctx.scratchFrame.pitchRad,
    );
    const maxCenterDs = minJumpLeadDs - 0.15 - approxPitchedHalfL;
    let rampS = clamp(midS + maxCenterDs / approxCosP, Math.max(12, s0 - 12.0), s0 - 2.0);
    segment.sampleSpineFrame(rampS, ctx.scratchFrame);
    const cc = segment.spine.crevasseCutout;
    if (cc !== undefined) {
      const cosP = Math.max(0.5, Math.cos(ctx.scratchFrame.pitchRad));
      const pitchedHalfL = computePitchedRampHalfLengthM(
        steepDef.length,
        steepDef.height,
        ctx.scratchFrame.pitchRad,
      );
      const fwdX = -Math.sin(ctx.scratchFrame.yawRad);
      const fwdZ = -Math.cos(ctx.scratchFrame.yawRad);
      const lipX =
        ctx.scratchFrame.posX + offsetX * ctx.scratchFrame.rightX + fwdX * pitchedHalfL;
      const lipZ =
        ctx.scratchFrame.posZ + offsetX * ctx.scratchFrame.rightZ + fwdZ * pitchedHalfL;
      const lipDs = (lipX - cc.originX) * cc.fwdX + (lipZ - cc.originZ) * cc.fwdZ;
      const overhang = lipDs - (minJumpLeadDs - 0.15);
      if (overhang > 0) {
        rampS = Math.max(12, rampS - overhang / cosP - 0.05);
        segment.sampleSpineFrame(rampS, ctx.scratchFrame);
      }
    }
    const rampYaw = ctx.scratchFrame.yawRad;
    const rampPitch = ctx.scratchFrame.pitchRad;
    ctx.samplePlacementSurface(rampS, offsetX, false);
    const rIdx = ctx.pools.ramps.add(
      steepDef.id,
      segment.id,
      ctx.scratchPlacement.posX,
      ctx.scratchPlacement.posY,
      ctx.scratchPlacement.posZ,
      rampYaw,
      rampPitch,
      steepDef.width,
      steepDef.length,
      steepDef.height,
      steepDef.lipPitchBoostDeg,
    );
    if (rIdx >= 0) {
      rampCount++;
      if (ctx.isHarderBranch && fr.crevasseTreasureEnabled) {
        const crevGiftRng = crevasseRng.fork('crevasse_treasure');
        const rampRec = ctx.crevasseRampScratch;
        rampRec.posX = ctx.scratchPlacement.posX;
        rampRec.posY = ctx.scratchPlacement.posY;
        rampRec.posZ = ctx.scratchPlacement.posZ;
        rampRec.yawRad = rampYaw;
        rampRec.pitchRad = rampPitch;
        rampRec.rampDef = steepDef;
        presentCount += placeRampAerialPresents(
          ctx,
          rampRec,
          crevGiftRng,
          0,
          CREVASSE_JUMP_GIFT_TIERS,
          true,
          fr.hardBranchSelectiveTierShift,
        );
      }
    }
  }

  return { crevasseRange, rampCount, presentCount };
}

export function placeHalfpipeFloorObstacle(
  ctx: LayoutBakeContext,
  obstacleRng: SeededRng,
  overrides: LevelDifficultyModifiers | null,
  primaryS: number,
  primaryWallSign: -1 | 1,
  fallbackOffset1: number,
  fallbackOffset2: number,
  fallbackCount: 1 | 2 | 3,
  fullStartS: number,
  fullEndS: number,
  out: {
    hazardCount: number;
    presentCount: number;
    creatureCount: number;
    slalomGateCount: number;
  },
): void {
  const segment = ctx.segment;
  const ledger = ctx.ledger;
  const bearDef = getCreatureDefByRole('patrol');
  const creaturesAllowed = overrides === null || overrides.creaturesEnabled;

  if (creaturesAllowed) {
    const minCandS = Math.min(primaryS, fullStartS + (segment.isSideSpur ? 10 : 16));
    const maxCandS = Math.max(primaryS, fullEndS - 10);
    for (let c = 0; c < fallbackCount; c++) {
      const offsetS = c === 0 ? 0 : c === 1 ? fallbackOffset1 : fallbackOffset2;
      const candS = clamp(primaryS + offsetS, minCandS, maxCandS);
      segment.sampleSpineFrame(candS, ctx.scratchFrame);
      const midFraming = computeHalfpipeFraming(
        ctx.scratchFrame.halfWidth,
        ctx.halfpipeFramingScratch,
      );
      const patrolHalfW = midFraming.floorHalfW * 0.85;
      const startSide = -primaryWallSign;
      const bearX = startSide * midFraming.floorHalfW * 0.5;
      ctx.samplePlacementSurface(candS, bearX, true);
      const cx = ctx.scratchPlacement.posX;
      const cz = ctx.scratchPlacement.posZ;
      if (!ledger.hasOccupationOverlap(cx, cz, 2.6) && !ledger.isInsideSlalomClearance(cx, cz, 2.0)) {
        const patrolDir: 1 | -1 = startSide > 0 ? -1 : 1;
        const heading =
          ctx.scratchFrame.yawRad + (startSide > 0 ? Math.PI * 0.5 : -Math.PI * 0.5);
        const cIdx = ctx.pools.creatures.add(
          bearDef.id,
          segment.id,
          cx,
          ctx.scratchPlacement.posY,
          cz,
          ctx.scratchPlacement.normalX,
          ctx.scratchPlacement.normalY,
          ctx.scratchPlacement.normalZ,
          heading,
          bearDef.collider.radius,
          bearDef.collider.height,
          candS,
          patrolDir,
          patrolHalfW,
        );
        if (cIdx >= 0) {
          ledger.addOccupation(cIdx, cx, cz, 4.0);
          out.creatureCount++;
          break;
        }
      }
    }
  } else if (!segment.isSideSpur) {
    segment.sampleSpineFrame(primaryS, ctx.scratchFrame);
    const smallBoulderDef = getHazardDefByRole('low_stumble');
    if (smallBoulderDef) {
      const absSafeX = Math.abs(segment.sampleSafeX(primaryS));
      if (absSafeX >= 2.5 + smallBoulderDef.collider.radius) {
        ctx.samplePlacementSurface(primaryS, 0, true);
        const bx = ctx.scratchPlacement.posX;
        const bz = ctx.scratchPlacement.posZ;
        if (
          !ledger.hasOccupationOverlap(bx, bz, smallBoulderDef.collider.radius + 2.4) &&
          !ledger.isInsideSlalomClearance(bx, bz, smallBoulderDef.collider.radius + 1.5)
        ) {
          const scale =
            smallBoulderDef.visual.kind === 'procedural' &&
            smallBoulderDef.visual.scale !== undefined
              ? smallBoulderDef.visual.scale
              : 1.0;
          const hIdx = ctx.pools.hazards.add(
            smallBoulderDef.id,
            segment.id,
            bx,
            ctx.scratchPlacement.posY,
            bz,
            ctx.scratchPlacement.normalX,
            ctx.scratchPlacement.normalY,
            ctx.scratchPlacement.normalZ,
            ctx.scratchFrame.yawRad + obstacleRng.nextRange(-0.8, 0.8),
            scale * obstacleRng.nextRange(0.94, 1.06),
            smallBoulderDef.collider.radius,
            smallBoulderDef.collider.height,
            smallBoulderDef.lethal,
          );
          if (hIdx >= 0) {
            ledger.addOccupation(hIdx, bx, bz, smallBoulderDef.collider.radius + 1.8);
            out.hazardCount++;
          }
        }
      }
    }
  }
}

export function populateHalfpipeFeatures(
  ctx: LayoutBakeContext,
  halfpipeRng: SeededRng,
  overrides: LevelDifficultyModifiers | null,
  out: {
    hazardCount: number;
    presentCount: number;
    creatureCount: number;
    slalomGateCount: number;
    speedPatchCount: number;
  },
): void {
  const segment = ctx.segment;
  if (segment.spine.pisteFeatureKind !== 'halfpipe') return;

  const sStart = segment.spine.featureStartS;
  const sEnd = segment.spine.featureEndS;
  const rampM = segment.spine.getHalfpipeEnvelopeRampM();
  ctx.ledger.addRampWindow(sStart - 6, sEnd + 6);

  const fullStartS = sStart + rampM;
  const fullEndS = sEnd - rampM;
  if (fullEndS <= fullStartS + 12) return;

  const weavePath = computeHalfpipeWeavePath(segment.spine, ctx.halfpipeWeaveScratch);

  // 2. Single 2x Slalom Gate placed strictly within left, center, or right third
  const gateRng = halfpipeRng.fork('gate');
  const fullSpan = fullEndS - fullStartS;
  const targetLane = (gateRng.nextInt(0, 3) - 1) as -1 | 0 | 1;
  let gateS: number;
  if (fullSpan >= 60) {
    let match0 = -1;
    let match1 = -1;
    for (let k = 0; k < 4; k++) {
      if (getHalfpipeWeaveStationLane(weavePath, k) === targetLane) {
        if (match0 < 0) match0 = k;
        else match1 = k;
      }
    }
    const pickedStation =
      match1 >= 0 && gateRng.nextBool(0.5) ? match1 : match0 >= 0 ? match0 : 0;
    gateS = weavePath.firstStationS + pickedStation * weavePath.quarterPeriodM;
  } else {
    gateS = 0.5 * (fullStartS + fullEndS);
  }
  gateS = clamp(gateS, fullStartS + 1, fullEndS - 1);
  segment.sampleSpineFrame(gateS, ctx.scratchFrame);
  const framing = computeHalfpipeFraming(ctx.scratchFrame.halfWidth, ctx.halfpipeFramingScratch);
  const idx = ctx.placeThirdAlignedGate(
    gateS,
    targetLane,
    framing.pipeOuterX,
    out.slalomGateCount & 1,
    null,
  );
  if (idx >= 0) {
    out.slalomGateCount++;
  }

  // 3. Floor-clamped patrolling bear (or fallback small boulder when creatures disabled)
  const midCrestIdx = weavePath.startsOnWall ? 2 : 1;
  const otherCrestIdx = weavePath.startsOnWall ? 0 : 3;
  const midCrestS = clamp(
    weavePath.firstStationS + midCrestIdx * weavePath.quarterPeriodM,
    fullStartS + 4,
    fullEndS - 4,
  );
  const otherCrestS = clamp(
    weavePath.firstStationS + otherCrestIdx * weavePath.quarterPeriodM,
    fullStartS + 4,
    fullEndS - 4,
  );
  const midCrestWallSign: -1 | 1 =
    getHalfpipeWeaveStationLane(weavePath, midCrestIdx) < 0 ? -1 : 1;
  placeHalfpipeFloorObstacle(
    ctx,
    halfpipeRng.fork('floor_obstacle'),
    overrides,
    midCrestS,
    midCrestWallSign,
    otherCrestS - midCrestS,
    0,
    2,
    fullStartS,
    fullEndS,
    out,
  );

  // 4. Presents placed along continuous weaving path across full halfpipe
  const weavePresentRng = halfpipeRng.fork('weave_presents');
  let halfpipeHasDeluxe = false;
  let cursorS = weavePath.startS + weavePresentRng.nextRange(0, 3);
  while (cursorS <= weavePath.endS) {
    segment.sampleSpineFrame(cursorS, ctx.scratchFrame);
    const hw = ctx.scratchFrame.halfWidth;
    const pipeFraming = computeHalfpipeFraming(hw, ctx.halfpipeFramingScratch);
    const xGift = evaluateHalfpipeWeaveX(weavePath, cursorS, hw);
    ctx.samplePlacementSurface(cursorS, xGift, true);
    const wx = ctx.scratchPlacement.posX;
    const wz = ctx.scratchPlacement.posZ;
    if (!ctx.ledger.hasOccupationOverlap(wx, wz, 0.45)) {
      const giftDefId = ctx.pickWeavePresentId(
        weavePresentRng,
        Math.abs(xGift) / Math.max(1, pipeFraming.pipeOuterX),
        !halfpipeHasDeluxe,
        segment.forkDifficultyRole,
      );
      if (isPresentTier(giftDefId, 'deluxe')) halfpipeHasDeluxe = true;
      const pIdx = ctx.pools.presents.add(
        giftDefId,
        segment.id,
        wx,
        ctx.scratchPlacement.posY,
        wz,
        weavePresentRng.nextRange(0, Math.PI * 2),
        ctx.scratchPlacement.normalX,
        ctx.scratchPlacement.normalY,
        ctx.scratchPlacement.normalZ,
      );
      if (pIdx >= 0) out.presentCount++;
    }
    cursorS += weavePresentRng.nextRange(13.0, 17.5);
  }

  // 5. Halfpipe Trough Floor Tailwind Ribbons
  out.speedPatchCount += placeHalfpipeFloorSpeedPatches(
    ctx,
    halfpipeRng.fork('speed_patches'),
    sStart,
    sEnd,
    fullStartS,
    fullEndS,
    weavePath.phaseOriginS,
    weavePath.halfPeriodM,
    weavePath.startSign,
  );
}
