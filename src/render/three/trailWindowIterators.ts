import type {
  SegmentLandmarkRequirement,
  TerrainSegmentView,
  TrailWindowView,
} from '../../sim/contracts';

function visitSegmentAndSpurs(
  seg: TerrainSegmentView | null,
  visit: (seg: TerrainSegmentView) => void,
): void {
  if (!seg) return;
  visit(seg);
  const spurs = seg.sideSpurs;
  if (spurs) {
    for (let i = 0; i < spurs.length; i++) {
      visit(spurs[i]!);
    }
  }
}

/** Zero-alloc traversal over active trail segments and attached `sideSpurs`. */
export function forEachActiveSegment(
  trailWindow: TrailWindowView,
  visit: (seg: TerrainSegmentView) => void,
): void {
  visitSegmentAndSpurs(trailWindow.prev, visit);
  visitSegmentAndSpurs(trailWindow.curr, visit);
  visitSegmentAndSpurs(trailWindow.nextLeft, visit);
  visitSegmentAndSpurs(trailWindow.nextCenter, visit);
  visitSegmentAndSpurs(trailWindow.nextRight, visit);
}

function visitList(
  list: readonly SegmentLandmarkRequirement[],
  segmentSeed: number,
  isLookahead: boolean,
  visit: (lm: SegmentLandmarkRequirement, segmentSeed: number, isLookahead: boolean, index: number) => void,
): void {
  for (let i = 0; i < list.length; i++) visit(list[i]!, segmentSeed, isLookahead, i);
}

function visitSegmentAndSpurLandmarks(
  seg: TerrainSegmentView | null,
  visit: (lm: SegmentLandmarkRequirement, segmentSeed: number, isLookahead: boolean, index: number) => void,
): void {
  if (!seg) return;
  visitList(seg.landmarks, seg.seed, false, visit);
  const spurs = seg.sideSpurs;
  if (spurs) {
    for (let i = 0; i < spurs.length; i++) {
      const spur = spurs[i]!;
      visitList(spur.landmarks, spur.seed, false, visit);
    }
  }
}

/** Zero-alloc traversal over all segment landmarks, spur landmarks, and lookahead landmarks in a `TrailWindowView`. */
export function forEachWindowLandmark(
  trailWindow: TrailWindowView,
  visit: (lm: SegmentLandmarkRequirement, segmentSeed: number, isLookahead: boolean, index: number) => void,
): void {
  visitSegmentAndSpurLandmarks(trailWindow.prev, visit);
  visitSegmentAndSpurLandmarks(trailWindow.curr, visit);
  visitSegmentAndSpurLandmarks(trailWindow.nextLeft, visit);
  visitSegmentAndSpurLandmarks(trailWindow.nextCenter, visit);
  visitSegmentAndSpurLandmarks(trailWindow.nextRight, visit);
  if (trailWindow.lookaheadLandmarks) visitList(trailWindow.lookaheadLandmarks, 0, true, visit);
}
