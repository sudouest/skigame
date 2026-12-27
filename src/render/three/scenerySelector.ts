import {
  computeScenerySlopeSinkY,
  computeStageSceneryDensity,
  evaluateSceneryRuleFitness,
  selectWinningSceneryRule,
  type SceneryEnvSignal,
  type TerrainLodTier,
} from '../../content/sceneryRules';
import type { ScenerySpeciesKind } from '../../content/types';
import { clamp } from '../../core/math';
import {
  FROSTED_TREE_FRAMES,
  GREEN_TREE_FRAMES,
  SHRUB_FRAME_PROPORTIONS,
  SHRUB_FRAMES,
  TREE_FRAME_PROPORTIONS,
  type BillboardFrameName,
} from './spriteAtlas';

export {
  computeScenerySlopeSinkY,
  computeStageSceneryDensity,
  evaluateSceneryRuleFitness,
  selectWinningSceneryRule,
  type SceneryEnvSignal,
  type TerrainLodTier,
};

function pickFrameVariant(
  frames: readonly BillboardFrameName[],
  defaultFrame: BillboardFrameName,
  variantRoll01?: number,
): BillboardFrameName {
  if (variantRoll01 === undefined || !Number.isFinite(variantRoll01)) return defaultFrame;
  const idx = Math.min(
    frames.length - 1,
    Math.floor(clamp(variantRoll01, 0, 0.999999) * frames.length),
  );
  return frames[idx]!;
}

export function speciesToBillboardFrame(
  species: ScenerySpeciesKind,
  variantRoll01?: number,
): BillboardFrameName {
  switch (species) {
    case 'pine_green':
      return pickFrameVariant(GREEN_TREE_FRAMES, 'pine_green', variantRoll01);
    case 'pine_frosted':
      return pickFrameVariant(FROSTED_TREE_FRAMES, 'pine_frosted', variantRoll01);
    case 'snow_shrub':
      return pickFrameVariant(SHRUB_FRAMES, 'snow_shrub', variantRoll01);
    case 'alpine_rock':
      return 'alpine_rock';
    case 'rock_crag':
      return 'rock_crag';
    default: {
      const _exhaustive: never = species;
      throw new Error(`Unhandled scenery species: ${String(_exhaustive)}`);
    }
  }
}

export function applyTreeBillboardProportions(
  frame: BillboardFrameName,
  baseWidth: number,
  baseHeight: number,
  out: { width: number; height: number },
): void {
  const prop = TREE_FRAME_PROPORTIONS[frame] ?? SHRUB_FRAME_PROPORTIONS[frame];
  if (prop) {
    const h = baseHeight * prop.heightScale;
    out.height = h;
    out.width = h * prop.aspect;
  } else {
    out.width = baseWidth;
    out.height = baseHeight;
  }
}
