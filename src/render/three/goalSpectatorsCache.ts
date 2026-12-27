import {
  type GoalSpectatorSpec,
} from '../../content/goalVillage';
import {
  createMountainSampleOut,
  createSpineFrameOut,
  type ReadonlySimState,
  type TerrainFieldView,
  type TerrainSegmentView,
  type TrailWindowView,
} from '../../sim/contracts';
import {
  CHILD_CELEBRATION_DURATION_SEC,
  CHILD_HOP_CONFIG,
} from './spriteAnimation';

const MAX_GOAL_SPECTATORS = 64;
const SPECTATOR_CHEER_PERIOD_SEC = 4.2;
const SPECTATOR_TWO_HOP_DURATION_SEC = CHILD_HOP_CONFIG.cycleDurationSec * 2;

const _frameScratch = createSpineFrameOut();
const _mountainScratch = createMountainSampleOut();

function findAlpineVillageGoalSegment(trailWindow: TrailWindowView): TerrainSegmentView | null {
  if (trailWindow.curr.isGoalStage && trailWindow.curr.goalThemeId === 'alpine_village') {
    return trailWindow.curr;
  }
  if (trailWindow.nextLeft?.isGoalStage && trailWindow.nextLeft.goalThemeId === 'alpine_village') {
    return trailWindow.nextLeft;
  }
  if (trailWindow.prev?.isGoalStage && trailWindow.prev.goalThemeId === 'alpine_village') {
    return trailWindow.prev;
  }
  return null;
}

/**
 * Computes a smooth, repeating celebratory cheer timer compatible with `evaluateChildAnimPose`
 * (using `childIndex = 0` so per-spectator `phaseOffset` provides organic staggering without
 * double-staggering or freezing mid-hop after 2.04 s).
 */
export function evaluateGoalSpectatorTimer(
  elapsedSec: number,
  phaseOffset: number,
  inGoalStage: boolean,
): number {
  if (!inGoalStage) return 0;
  const safeElapsed = Number.isFinite(elapsedSec) ? elapsedSec : 0;
  const safeOffset = Number.isFinite(phaseOffset) ? phaseOffset : 0;
  const wrapped =
    (((safeElapsed + safeOffset) % SPECTATOR_CHEER_PERIOD_SEC) + SPECTATOR_CHEER_PERIOD_SEC) %
    SPECTATOR_CHEER_PERIOD_SEC;
  if (wrapped < SPECTATOR_TWO_HOP_DURATION_SEC) {
    return CHILD_CELEBRATION_DURATION_SEC - wrapped;
  }
  return 0;
}

/**
 * Zero-alloc shared cache of Alpine Village Goal Stage cheering child world placements `(x, y, z)`
 * and surface normals `(nx, ny, nz)`. Shared between `ContactShadows` and `InstancePools` so
 * steady-state frames execute **0** terrain evaluations and **0** extra draw calls.
 */
export class GoalSpectatorPlacementCache {
  readonly posX = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly posY = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly posZ = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly normX = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly normY = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly normZ = new Float32Array(MAX_GOAL_SPECTATORS);
  readonly specs: GoalSpectatorSpec[] = new Array<GoalSpectatorSpec>(MAX_GOAL_SPECTATORS);
  count = 0;

  private lastWorldGen = -1;
  private lastRebaseCount = -1;
  private lastFieldRev = -1;
  private lastFieldRef: TerrainFieldView | undefined = undefined;
  private lastGoalSegId = -1;
  private lastGoalSegSeed = -1;

  reset(): void {
    this.count = 0;
    this.lastWorldGen = -1;
    this.lastRebaseCount = -1;
    this.lastFieldRev = -1;
    this.lastFieldRef = undefined;
    this.lastGoalSegId = -1;
    this.lastGoalSegSeed = -1;
  }

  sync(simState: ReadonlySimState): void {
    const goalSeg = findAlpineVillageGoalSegment(simState.trailWindow);
    const goalSegId = goalSeg ? goalSeg.id : -1;
    const goalSegSeed = goalSeg ? goalSeg.seed : -1;
    const field = simState.mountainField;
    const fieldRev = field ? field.fieldRevision : -1;

    if (
      simState.worldGeneration === this.lastWorldGen &&
      simState.rebase.rebaseCount === this.lastRebaseCount &&
      fieldRev === this.lastFieldRev &&
      field === this.lastFieldRef &&
      goalSegId === this.lastGoalSegId &&
      goalSegSeed === this.lastGoalSegSeed
    ) {
      return;
    }

    this.lastWorldGen = simState.worldGeneration;
    this.lastRebaseCount = simState.rebase.rebaseCount;
    this.lastFieldRev = fieldRev;
    this.lastFieldRef = field;
    this.lastGoalSegId = goalSegId;
    this.lastGoalSegSeed = goalSegSeed;

    const spectators = goalSeg?.goalVillageLayout?.spectators;
    if (!goalSeg || !spectators || spectators.length === 0) {
      this.count = 0;
      return;
    }

    const total = Math.min(spectators.length, MAX_GOAL_SPECTATORS);
    let out = 0;
    for (let i = 0; i < total; i++) {
      const spec = spectators[i]!;
      goalSeg.sampleSpineFrame(spec.s, _frameScratch);
      const wx = _frameScratch.posX + spec.x * _frameScratch.rightX;
      const wz = _frameScratch.posZ + spec.x * _frameScratch.rightZ;
      let wy = _frameScratch.posY;
      let nx = 0;
      let ny = 1;
      let nz = 0;
      if (field) {
        field.evaluate(wx, wz, _mountainScratch);
        wy = _mountainScratch.heightY;
        nx = _mountainScratch.normalX;
        ny = _mountainScratch.normalY;
        nz = _mountainScratch.normalZ;
      }
      this.posX[out] = wx;
      this.posY[out] = wy;
      this.posZ[out] = wz;
      this.normX[out] = nx;
      this.normY[out] = ny;
      this.normZ[out] = nz;
      this.specs[out] = spec;
      out++;
    }
    this.count = out;
  }
}
