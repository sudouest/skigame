import type {
  SegmentLandmarkRequirement,
  TerrainSegmentView,
  TrailWindowView,
} from '../../sim/contracts';

/** Zero-alloc traversal over active trail segments (`prev`, `curr`, `nextLeft`, `nextCenter`, `nextRight`). */
export function forEachActiveSegment(
  trailWindow: TrailWindowView,
  visit: (seg: TerrainSegmentView) => void,
): void {
  if (trailWindow.prev) visit(trailWindow.prev);
  visit(trailWindow.curr);
  if (trailWindow.nextLeft) visit(trailWindow.nextLeft);
  if (trailWindow.nextCenter) visit(trailWindow.nextCenter);
  if (trailWindow.nextRight) visit(trailWindow.nextRight);
}

function visitList(
  list: readonly SegmentLandmarkRequirement[],
  segmentSeed: number,
  isLookahead: boolean,
  visit: (lm: SegmentLandmarkRequirement, segmentSeed: number, isLookahead: boolean, index: number) => void,
): void {
  for (let i = 0; i < list.length; i++) visit(list[i]!, segmentSeed, isLookahead, i);
}

/** Zero-alloc traversal over all segment landmarks and lookahead landmarks in a `TrailWindowView`. */
export function forEachWindowLandmark(
  trailWindow: TrailWindowView,
  visit: (lm: SegmentLandmarkRequirement, segmentSeed: number, isLookahead: boolean, index: number) => void,
): void {
  if (trailWindow.prev) visitList(trailWindow.prev.landmarks, trailWindow.prev.seed, false, visit);
  visitList(trailWindow.curr.landmarks, trailWindow.curr.seed, false, visit);
  if (trailWindow.nextLeft) visitList(trailWindow.nextLeft.landmarks, trailWindow.nextLeft.seed, false, visit);
  if (trailWindow.nextCenter) visitList(trailWindow.nextCenter.landmarks, trailWindow.nextCenter.seed, false, visit);
  if (trailWindow.nextRight) visitList(trailWindow.nextRight.landmarks, trailWindow.nextRight.seed, false, visit);
  if (trailWindow.lookaheadLandmarks) visitList(trailWindow.lookaheadLandmarks, 0, true, visit);
}
