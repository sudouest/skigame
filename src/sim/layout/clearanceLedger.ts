import { clamp } from '../../core/math';
import { SpatialGrid } from '../../core/spatialGrid';
import type { PresentIntervalBudgetTuning } from '../../content/gameplayTuning';
import type { RampDef } from '../../content/types';
import {
  createSpineFrameOut,
  createSpineProjectionOut,
  type SpineFrameOut,
  type SpineProjectionOut,
} from '../contracts';
import {
  addPeakFadeCushion,
  isLethalHazardForbiddenByRhythm,
  type SegmentRhythmPlan,
} from '../segmentPacing';
import type { TrailSegment } from '../trailSegment';
import {
  createSpurPeelOffRangeOut,
  findSpurPeelOffRange,
  type SpurPeelOffRangeOut,
} from '../trailSpine';

export interface BlockedWindow {
  readonly startS: number;
  readonly endS: number;
  readonly deliveryPadM?: number;
}

export interface PlacedRampRecord {
  s: number;
  posX: number;
  posY: number;
  posZ: number;
  yawRad: number;
  pitchRad: number;
  rampDef: RampDef | null;
}

export const MAX_PLACED_RAMPS_PER_SEG = 24;
export const MAX_PLACED_SLALOM_PER_SEG = 24;
export const MAX_DELIVERY_INTERVALS = 8;
export const MIN_SLALOM_GATE_GAP_M = 55.5;
export const CREVASSE_RUN_IN_LEAD_M = 44;
export const CREVASSE_RUN_IN_LATERAL_PAD_M = 3.2;

/**
 * Single reusable per-segment clearance ledger consolidating spatial occupation,
 * arc-length exclusion windows, narrow pinches, crevasse run-in lanes, slalom spacing,
 * side-spur mouths, berm checks, and PeakFade lethal-hazard cushions.
 */
export class SegmentClearanceLedger {
  private readonly occupationGrid = new SpatialGrid<number>(12);
  readonly rampWindows: BlockedWindow[] = [];
  readonly deliveryBlockedWindows: BlockedWindow[] = [];
  readonly setpieceWindows: BlockedWindow[] = [];
  readonly deliveryPositions: number[] = [];
  readonly placedRamps: PlacedRampRecord[] = Array.from(
    { length: MAX_PLACED_RAMPS_PER_SEG },
    () => ({
      s: 0,
      posX: 0,
      posY: 0,
      posZ: 0,
      yawRad: 0,
      pitchRad: 0,
      rampDef: null,
    }),
  );
  placedRampCount = 0;

  presentIntervalCount = 0;
  readonly presentIntervalStartS = new Float32Array(MAX_DELIVERY_INTERVALS);
  readonly presentIntervalEndS = new Float32Array(MAX_DELIVERY_INTERVALS);
  readonly presentIntervalUsableStartS = new Float32Array(MAX_DELIVERY_INTERVALS);
  readonly presentIntervalUsableEndS = new Float32Array(MAX_DELIVERY_INTERVALS);
  readonly presentIntervalMin = new Uint8Array(MAX_DELIVERY_INTERVALS);
  readonly presentIntervalMax = new Uint8Array(MAX_DELIVERY_INTERVALS);
  readonly presentIntervalPlaced = new Uint8Array(MAX_DELIVERY_INTERVALS);

  slalomClearanceCount = 0;
  private readonly slalomClearX = new Float32Array(MAX_PLACED_SLALOM_PER_SEG);
  private readonly slalomClearZ = new Float32Array(MAX_PLACED_SLALOM_PER_SEG);
  private readonly slalomClearR = new Float32Array(MAX_PLACED_SLALOM_PER_SEG);

  placedSlalomCount = 0;
  private readonly placedSlalomS = new Float32Array(MAX_PLACED_SLALOM_PER_SEG);

  hasPlacedTripleGate = false;
  placedBasePoints = 0;

  private readonly spurPeelScratch: SpurPeelOffRangeOut = createSpurPeelOffRangeOut();
  private readonly projScratch: SpineProjectionOut = createSpineProjectionOut();
  private readonly frameScratch: SpineFrameOut = createSpineFrameOut();

  private segment: TrailSegment | null = null;
  private rhythmPlan: SegmentRhythmPlan | null = null;

  reset(segment: TrailSegment, rhythmPlan: SegmentRhythmPlan | null = null): void {
    this.clear();
    this.segment = segment;
    this.rhythmPlan = rhythmPlan;
  }

  setRhythmPlan(rhythmPlan: SegmentRhythmPlan | null): void {
    this.rhythmPlan = rhythmPlan;
  }

  clear(): void {
    this.occupationGrid.clear();
    this.rampWindows.length = 0;
    this.deliveryBlockedWindows.length = 0;
    this.setpieceWindows.length = 0;
    this.deliveryPositions.length = 0;
    this.placedRampCount = 0;
    this.presentIntervalCount = 0;
    this.slalomClearanceCount = 0;
    this.placedSlalomCount = 0;
    this.hasPlacedTripleGate = false;
    this.placedBasePoints = 0;
    this.segment = null;
    this.rhythmPlan = null;
  }

  // --- Recording ---

  addOccupation(id: number, wx: number, wz: number, radius: number): void {
    this.occupationGrid.insert(id, wx, wz, radius);
  }

  addRampWindow(startS: number, endS: number, deliveryPadM?: number): void {
    if (deliveryPadM !== undefined) {
      this.rampWindows.push({ startS, endS, deliveryPadM });
    } else {
      this.rampWindows.push({ startS, endS });
    }
  }

  addSetpieceWindow(startS: number, endS: number): void {
    this.setpieceWindows.push({ startS, endS });
  }

  recordPlacedRamp(
    posX: number,
    posY: number,
    posZ: number,
    yawRad: number,
    pitchRad: number,
    rampDef: RampDef,
    s = 0,
  ): void {
    if (this.placedRampCount >= this.placedRamps.length) return;
    const rec = this.placedRamps[this.placedRampCount++]!;
    rec.s = s;
    rec.posX = posX;
    rec.posY = posY;
    rec.posZ = posZ;
    rec.yawRad = yawRad;
    rec.pitchRad = pitchRad;
    rec.rampDef = rampDef;
  }

  buildPresentIntervals(
    tuning: PresentIntervalBudgetTuning,
    minPresentS: number,
    maxPresentS: number,
  ): void {
    this.presentIntervalCount = 0;
    const seg = this.segment;
    if (seg === null) return;

    const cutCount = Math.min(this.deliveryPositions.length, MAX_DELIVERY_INTERVALS - 1);
    const intervalCount = cutCount + 1;
    const ref = Math.max(100, tuning.referenceIntervalM);
    const roleRange = tuning.mainByRole[seg.forkDifficultyRole];
    const minFull = roleRange.min;
    const maxFull = roleRange.max;

    for (let j = 0; j < intervalCount; j++) {
      const startS = j === 0 ? 0 : this.deliveryPositions[j - 1]!;
      const endS = j === cutCount ? seg.length : this.deliveryPositions[j]!;
      const usableStartS = Math.max(minPresentS, j === 0 ? minPresentS : startS + 14);
      const usableEndS = Math.min(maxPresentS, j === cutCount ? maxPresentS : endS - 14);
      const usableLen = Math.max(0, usableEndS - usableStartS);
      const spanLen = Math.max(0, endS - startS);
      const isInternal = j > 0 && j < cutCount;

      let minP = 0;
      let maxP = 0;
      if (usableLen >= 16) {
        if (isInternal) {
          minP = minFull;
          maxP = maxFull;
        } else {
          const frac = clamp(spanLen / ref, 0, 1);
          minP =
            usableLen < tuning.minPartialSpanM
              ? 0
              : spanLen >= ref * 0.72
                ? minFull
                : Math.min(minFull, 1);
          maxP =
            usableLen < tuning.minPartialSpanM
              ? 1
              : clamp(Math.floor(maxFull * frac), Math.max(minP, 1), maxFull);
        }
      }

      this.presentIntervalStartS[j] = startS;
      this.presentIntervalEndS[j] = endS;
      this.presentIntervalUsableStartS[j] = usableStartS;
      this.presentIntervalUsableEndS[j] = usableEndS;
      this.presentIntervalMin[j] = minP;
      this.presentIntervalMax[j] = maxP;
      this.presentIntervalPlaced[j] = 0;
    }
    this.presentIntervalCount = intervalCount;
  }

  findPresentIntervalIndex(s: number): number {
    const n = this.presentIntervalCount;
    if (n <= 0) return -1;
    for (let j = 0; j < n; j++) {
      if (s <= this.presentIntervalEndS[j]! || j === n - 1) {
        return j;
      }
    }
    return n - 1;
  }

  remainingPresentRoomAtS(s: number): number {
    if (this.presentIntervalCount <= 0) return 99;
    const j = this.findPresentIntervalIndex(s);
    if (j < 0) return 99;
    return Math.max(0, this.presentIntervalMax[j]! - this.presentIntervalPlaced[j]!);
  }

  estimateRemainingPresentSlots(): number {
    let total = 0;
    for (let j = 0; j < this.presentIntervalCount; j++) {
      const rem = this.presentIntervalMin[j]! - this.presentIntervalPlaced[j]!;
      if (rem > 0) total += rem;
    }
    return total;
  }

  recordPlacedPresentAtS(s: number, basePoints = 0): void {
    this.placedBasePoints += basePoints;
    if (this.presentIntervalCount <= 0) return;
    const j = this.findPresentIntervalIndex(s);
    if (j >= 0 && this.presentIntervalPlaced[j]! < 255) {
      this.presentIntervalPlaced[j] = this.presentIntervalPlaced[j]! + 1;
    }
  }

  recordSlalomGate(s: number, gx: number, gz: number, clearanceR: number): void {
    if (this.slalomClearanceCount < MAX_PLACED_SLALOM_PER_SEG) {
      const c = this.slalomClearanceCount++;
      this.slalomClearX[c] = gx;
      this.slalomClearZ[c] = gz;
      this.slalomClearR[c] = clearanceR;
    }
    this.recordPlacedSlalomS(s);
  }

  recordPlacedSlalomS(s: number): void {
    if (this.placedSlalomCount < MAX_PLACED_SLALOM_PER_SEG) {
      this.placedSlalomS[this.placedSlalomCount++] = s;
    }
  }

  buildDeliveryBlockedWindows(): readonly BlockedWindow[] {
    this.deliveryBlockedWindows.length = 0;
    for (let i = 0; i < this.rampWindows.length; i++) {
      this.deliveryBlockedWindows.push(this.rampWindows[i]!);
    }
    const seg = this.segment;
    if (seg !== null) {
      const narrowPinches = seg.narrowPinches;
      for (let i = 0; i < narrowPinches.length; i++) {
        const p = narrowPinches[i]!;
        this.deliveryBlockedWindows.push({
          startS: p.startS - 6,
          endS: p.endS + 6,
          deliveryPadM: 10,
        });
      }
    }
    return this.deliveryBlockedWindows;
  }

  addSteepRampPeakFadeCushion(landingStartS: number): void {
    if (this.rhythmPlan !== null) {
      addPeakFadeCushion(this.rhythmPlan, landingStartS, 'steep_ramp');
    }
  }

  // --- Queries ---

  hasOccupationOverlap(wx: number, wz: number, radius: number): boolean {
    return this.occupationGrid.hasOverlap(wx, wz, radius);
  }

  overlapsRampWindow(startS: number, endS: number): boolean {
    for (let i = 0; i < this.rampWindows.length; i++) {
      const rw = this.rampWindows[i]!;
      if (rw.startS <= endS && rw.endS >= startS) return true;
    }
    return false;
  }

  isInsideRampWindow(s: number): boolean {
    for (let i = 0; i < this.rampWindows.length; i++) {
      const rw = this.rampWindows[i]!;
      if (s >= rw.startS && s <= rw.endS) return true;
    }
    return false;
  }

  overlapsSetpieceWindow(startS: number, endS: number): boolean {
    for (let i = 0; i < this.setpieceWindows.length; i++) {
      const sw = this.setpieceWindows[i]!;
      if (sw.startS <= endS && sw.endS >= startS) return true;
    }
    return false;
  }

  isInsideSetpieceWindow(s: number): boolean {
    for (let i = 0; i < this.setpieceWindows.length; i++) {
      const sw = this.setpieceWindows[i]!;
      if (s >= sw.startS && s <= sw.endS) return true;
    }
    return false;
  }

  overlapsDeliveryWindow(startS: number, endS: number): boolean {
    for (let i = 0; i < this.deliveryPositions.length; i++) {
      const ds = this.deliveryPositions[i]!;
      if (ds >= startS && ds <= endS) return true;
    }
    return false;
  }

  isInsideNarrowPinch(s: number, padM: number): boolean {
    const seg = this.segment;
    if (seg === null) return false;
    const pinches = seg.narrowPinches;
    for (let i = 0; i < pinches.length; i++) {
      const p = pinches[i]!;
      if (s >= p.startS - padM && s <= p.endS + padM) return true;
    }
    return false;
  }

  isInsideNarrowPinchCore(s: number): boolean {
    const seg = this.segment;
    if (seg === null) return false;
    const pinches = seg.narrowPinches;
    for (let i = 0; i < pinches.length; i++) {
      const p = pinches[i]!;
      const inset = p.rampM * 0.3;
      if (s >= p.startS + inset && s <= p.endS - inset) return true;
    }
    return false;
  }

  overlapsNarrowPinch(startS: number, endS: number, padM: number): boolean {
    const seg = this.segment;
    if (seg === null) return false;
    const pinches = seg.narrowPinches;
    for (let i = 0; i < pinches.length; i++) {
      const p = pinches[i]!;
      if (p.startS - padM <= endS && p.endS + padM >= startS) return true;
    }
    return false;
  }

  isInsideSlalomClearance(wx: number, wz: number, extraRadius: number): boolean {
    for (let i = 0; i < this.slalomClearanceCount; i++) {
      const dx = wx - this.slalomClearX[i]!;
      const dz = wz - this.slalomClearZ[i]!;
      const r = this.slalomClearR[i]! + extraRadius;
      if (dx * dx + dz * dz <= r * r) return true;
    }
    return false;
  }

  hasNearbySlalomGateS(s: number, minGapM = MIN_SLALOM_GATE_GAP_M): boolean {
    for (let i = 0; i < this.placedSlalomCount; i++) {
      if (Math.abs(s - this.placedSlalomS[i]!) < minGapM) return true;
    }
    return false;
  }

  isSpurMouthS(spur: TrailSegment, s: number): boolean {
    const peel = findSpurPeelOffRange(spur.spine, this.spurPeelScratch);
    return (
      (s >= peel.entryPeelParentS - 18 && s <= peel.entryPeelParentS + 26) ||
      (s >= peel.exitRejoinParentS - 26 && s <= peel.exitRejoinParentS + 18)
    );
  }

  isInSpurMouthSpan(s: number): boolean {
    const seg = this.segment;
    if (seg === null) return false;
    const spurs = seg.sideSpurs;
    if (spurs.length === 0) return false;
    for (let i = 0; i < spurs.length; i++) {
      if (this.isSpurMouthS(spurs[i]!, s)) return true;
    }
    return false;
  }

  isInsideSpurMouth(s: number, x: number, hw: number): boolean {
    const seg = this.segment;
    if (seg === null) return false;
    const spurs = seg.sideSpurs;
    if (spurs.length === 0) return false;
    for (let i = 0; i < spurs.length; i++) {
      const spur = spurs[i]!;
      const side = spur.spine.sideSpurSideSign;
      if (side === 0 || x * side < hw * 0.25) continue;
      if (this.isSpurMouthS(spur, s)) {
        return true;
      }
    }
    return false;
  }

  isSideBlockedBySpur(s: number, candSide: 1 | -1): boolean {
    const seg = this.segment;
    if (seg === null) return false;
    for (let i = 0; i < seg.sideSpurs.length; i++) {
      const spur = seg.sideSpurs[i]!;
      if (
        spur.spine.sideSpurSideSign === candSide &&
        s >= spur.parentStartS - 28 &&
        s <= spur.parentEndS + 28
      ) {
        return true;
      }
    }
    return false;
  }

  overlapsAttachedSideSpur(
    wx: number,
    wz: number,
    parentDistSq: number,
    extraMarginM: number,
  ): boolean {
    const seg = this.segment;
    if (seg === null) return false;
    const spurs = seg.sideSpurs;
    for (let i = 0; i < spurs.length; i++) {
      const spur = spurs[i]!;
      spur.projectXZ(wx, wz, this.projScratch);
      if (this.projScratch.s <= 2 || this.projScratch.s >= spur.length - 2) {
        continue;
      }
      if (
        Math.abs(this.projScratch.signedX) <= this.projScratch.halfWidth + extraMarginM ||
        this.projScratch.distSq <= parentDistSq + 1.0
      ) {
        return true;
      }
    }
    return false;
  }

  isInCrevasseRunInSpan(s: number, leadM = CREVASSE_RUN_IN_LEAD_M): boolean {
    const seg = this.segment;
    if (seg === null || seg.spine.pisteFeatureKind !== 'crevasse') return false;
    return s >= seg.spine.featureStartS - leadM && s <= seg.spine.featureStartS;
  }

  isInsideCrevasseRunIn(
    s: number,
    x: number,
    radius: number,
    lateralPadM = CREVASSE_RUN_IN_LATERAL_PAD_M,
    leadM = CREVASSE_RUN_IN_LEAD_M,
  ): boolean {
    const seg = this.segment;
    if (seg === null || seg.spine.pisteFeatureKind !== 'crevasse') return false;
    return (
      s >= seg.spine.featureStartS - leadM &&
      s < seg.spine.featureStartS &&
      Math.abs(x - seg.spine.featureOffsetX) < radius + lateralPadM
    );
  }

  isLethalHazardForbidden(s: number): boolean {
    return isLethalHazardForbiddenByRhythm(this.rhythmPlan, s);
  }

  slalomGateHitsBerm(
    s: number,
    candX: number,
    gateHalfWidth: number,
    k: number,
    hw: number,
  ): boolean {
    const seg = this.segment;
    if (seg === null) return false;
    return (
      seg.spine.hasActiveBermAt(s, candX, k, hw) ||
      seg.spine.hasActiveBermAt(s, candX - gateHalfWidth, k, hw) ||
      seg.spine.hasActiveBermAt(s, candX + gateHalfWidth, k, hw)
    );
  }

  maxAbsCurvatureInSpan(startS: number, endS: number): number {
    const seg = this.segment;
    if (seg === null) return 0;
    const s0 = clamp(startS, 0, seg.length);
    const s2 = clamp(endS, s0, Math.max(s0, seg.length - 4));
    const s1 = 0.5 * (s0 + s2);
    seg.sampleSpineFrame(s0, this.frameScratch);
    let maxK = Math.abs(this.frameScratch.curvature);
    seg.sampleSpineFrame(s1, this.frameScratch);
    const k1 = Math.abs(this.frameScratch.curvature);
    if (k1 > maxK) maxK = k1;
    seg.sampleSpineFrame(s2, this.frameScratch);
    const k2 = Math.abs(this.frameScratch.curvature);
    return k2 > maxK ? k2 : maxK;
  }
}
