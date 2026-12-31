import { clamp } from '../../core/math';
import { SeededRng } from '../../core/rng';
import type { SegmentRhythmPlan } from '../segmentPacing';
import type { TrailSegment } from '../trailSegment';
import type { BlockedWindow } from './clearanceLedger';

/**
 * Coordinates delivery cadence across fork boundaries without pack-capacity acceleration
 * so pack limits (10-16 gifts) remain a clear strategic trade-off.
 */
export class PacingDirector {
  private readonly endDeliveryGapBySegment = new Map<number, number>();
  private rng: SeededRng;

  constructor(seed: number | string = 1) {
    this.rng = new SeededRng(seed);
  }

  reset(seed: number | string): void {
    this.rng = new SeededRng(seed);
    this.endDeliveryGapBySegment.clear();
  }

  seedSegmentEndDeliveryGap(segmentId: number, gapM: number): void {
    if (!Number.isFinite(gapM) || gapM < 0) return;
    this.endDeliveryGapBySegment.set(segmentId, gapM);
  }

  pruneSegment(segmentId: number): void {
    this.endDeliveryGapBySegment.delete(segmentId);
  }

  /**
   * Computes local s-positions along `segment` where guaranteed Delivery Zones spawn,
   * preserving steady 150-220m cadence across forks.
   */
  planDeliveryPositions(
    segment: TrailSegment,
    outPositions: number[],
    blockedWindows?: readonly BlockedWindow[],
    rhythmPlan?: SegmentRhythmPlan | null,
    cadenceMult = 1.0,
  ): void {
    outPositions.length = 0;

    const prevGap =
      segment.prevSegmentId !== null
        ? (this.endDeliveryGapBySegment.get(segment.prevSegmentId) ?? 35)
        : 35;
    segment.prevEndDeliveryGapM = prevGap;

    const [baseMin, baseMax] = segment.stage.layout.deliveryCadenceM;
    const rawMinCadence = Math.max(150, baseMin);
    const rawMaxCadence = Math.min(220, baseMax);
    const minCadence =
      cadenceMult === 1.0 ? rawMinCadence : Math.max(135, Math.round(rawMinCadence * cadenceMult));
    const maxCadence =
      cadenceMult === 1.0
        ? rawMaxCadence
        : Math.min(230, Math.max(minCadence + 15, Math.round(rawMaxCadence * cadenceMult)));

    const segRng = this.rng.fork(`deliv_${segment.id}`);
    const minStartS = segment.fork.isForkChild ? 28 : 26;
    const maxEndS = segment.fork.hasFork
      ? Math.max(minStartS + 10, segment.fork.obstacleFreeStartS - 5)
      : segment.length - 20;

    const hasBlocked = blockedWindows !== undefined && blockedWindows.length > 0;
    const findBlockingWindow = (s: number): BlockedWindow | null => {
      if (!hasBlocked) return null;
      for (let i = 0; i < blockedWindows.length; i++) {
        const bw = blockedWindows[i]!;
        const pad = bw.deliveryPadM ?? 2;
        if (s > bw.startS - pad && s < bw.endS + pad) return bw;
      }
      return null;
    };
    const resolveUnblockedS = (s: number, lastS: number): number | null => {
      const bw = findBlockingWindow(s);
      if (bw === null) return s;
      const pad = bw.deliveryPadM ?? 2;
      const beforeS = bw.startS - pad;
      const afterS = bw.endS + pad;
      const beforeGap = beforeS - lastS;
      const afterGap = afterS - lastS;
      const maxAllowedGap = Math.max(240, (s - lastS) + 35);
      const beforeOk =
        beforeS >= minStartS &&
        beforeS <= maxEndS &&
        beforeGap >= 85 &&
        beforeGap <= maxAllowedGap &&
        findBlockingWindow(beforeS) === null;
      const afterOk =
        afterS >= minStartS &&
        afterS <= maxEndS &&
        afterGap >= 85 &&
        afterGap <= maxAllowedGap &&
        findBlockingWindow(afterS) === null;
      if (beforeOk && afterOk) {
        if (afterGap > 235) return beforeS;
        if (beforeGap < 100) return afterS;
        return Math.abs(s - beforeS) <= Math.abs(afterS - s) ? beforeS : afterS;
      }
      if (beforeOk) return beforeS;
      if (afterOk) return afterS;
      return null;
    };

    // 2-Zone Transition Delivery Anchoring: place primary delivery inside [240..310 m] Transition vista
    if (rhythmPlan?.twoZoneEnabled) {
      let lastPlacedS = -prevGap;
      const transS = clamp(rhythmPlan.transitionDeliveryS, minStartS, maxEndS);
      if (transS - lastPlacedS > 225) {
        const earlyTarget = clamp(transS - 175, minStartS + 20, transS - 120);
        const earlyResolved = hasBlocked ? resolveUnblockedS(earlyTarget, lastPlacedS) : earlyTarget;
        if (earlyResolved !== null && earlyResolved < transS - 95) {
          outPositions.push(earlyResolved);
          lastPlacedS = earlyResolved;
        }
      }
      const transResolved = hasBlocked ? resolveUnblockedS(transS, lastPlacedS) : transS;
      if (transResolved !== null && transResolved - lastPlacedS >= 85) {
        outPositions.push(transResolved);
        lastPlacedS = transResolved;
      }
      if (rhythmPlan.tailDeliveryS !== null) {
        const tailTarget = clamp(rhythmPlan.tailDeliveryS, lastPlacedS + 135, maxEndS);
        const tailResolved = hasBlocked ? resolveUnblockedS(tailTarget, lastPlacedS) : tailTarget;
        if (tailResolved !== null && tailResolved - lastPlacedS >= 120) {
          outPositions.push(tailResolved);
          lastPlacedS = tailResolved;
        }
      }
      const endGap = Math.max(0, segment.length - lastPlacedS);
      this.endDeliveryGapBySegment.set(segment.id, endGap);
      segment.endDeliveryGapM = endGap;
      return;
    }

    let lastPlacedS = -prevGap;
    let targetGap = segRng.nextRange(minCadence, maxCadence);
    let candidateS = lastPlacedS + targetGap;

    while (candidateS <= maxEndS) {
      let clampedS = clamp(candidateS, minStartS, maxEndS);
      // If no second zone will fit after clampedS, nudge forward if needed so endGap <= 188m
      if (segment.length - clampedS > 188 && maxEndS - clampedS < minCadence) {
        const desiredTailS = segment.length - 188;
        if (desiredTailS - lastPlacedS <= maxCadence && desiredTailS <= maxEndS) {
          clampedS = Math.max(clampedS, desiredTailS);
        }
      }

      if (hasBlocked) {
        const resolved = resolveUnblockedS(clampedS, lastPlacedS);
        if (resolved !== null) {
          outPositions.push(resolved);
          lastPlacedS = resolved;
        } else {
          const bw = findBlockingWindow(clampedS);
          if (bw !== null) {
            const jumpS = bw.endS + (bw.deliveryPadM ?? 2);
            if (jumpS <= maxEndS && jumpS > candidateS) {
              candidateS = jumpS;
              continue;
            }
          }
          break;
        }
      } else if (clampedS - lastPlacedS >= 145) {
        outPositions.push(clampedS);
        lastPlacedS = clampedS;
      }
      targetGap = segRng.nextRange(minCadence, maxCadence);
      candidateS = lastPlacedS + targetGap;
    }

    // Ensure gap through end of segment stays within cadence on the next segment
    const tailGap = segment.length - lastPlacedS;
    if (tailGap > 188 && maxEndS - lastPlacedS >= (hasBlocked ? 85 : minCadence)) {
      const minStep = hasBlocked
        ? Math.min(minCadence, Math.max(85, maxEndS - lastPlacedS))
        : minCadence;
      const rawSafetyS = clamp(
        lastPlacedS + segRng.nextRange(minStep, Math.min(maxCadence, maxEndS - lastPlacedS)),
        minStartS,
        maxEndS,
      );
      const safetyS = hasBlocked ? resolveUnblockedS(rawSafetyS, lastPlacedS) : rawSafetyS;
      if (safetyS !== null && safetyS - lastPlacedS >= (hasBlocked ? 85 : minCadence)) {
        outPositions.push(safetyS);
        lastPlacedS = safetyS;
      }
    }

    const endGap = Math.max(0, segment.length - lastPlacedS);
    this.endDeliveryGapBySegment.set(segment.id, endGap);
    segment.endDeliveryGapM = endGap;
  }
}
