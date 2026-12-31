import type { StageDef } from './types';

export type ForkDifficultyRole = 'easier' | 'harder' | 'neutral';

export interface ForkPairDifficulty {
  readonly left: ForkDifficultyRole;
  readonly right: ForkDifficultyRole;
  readonly leftScore: number;
  readonly rightScore: number;
}

/**
 * Computes a deterministic composite difficulty score for a stage used to rank
 * fork sibling pairs consistently across campaign chapters, Endless Slopes,
 * pacing contracts, and playtest personas.
 *
 * Precedence:
 * 1. Guaranteed crevasse crossings (highest hazard commitment & loss penalty)
 * 2. Trail difficulty tier (`green` < `blue` < `black`)
 * 3. Pacing role (`breather` < `intense`)
 * 4. Weather severity (`weather_blizzard` > `weather_crisp_mountain` > `weather_sunny`)
 * 5. Corridor narrowness, pinches, ice chance, abyss flanks, and downhill pitch
 */
export function evaluateStageDifficultyScore(stage: StageDef): number {
  const rawCrevasseWeight = stage.terrainFeatures?.macroFeatureWeights?.crevasse ?? 0;
  const crevasseWeight =
    Number.isFinite(rawCrevasseWeight) && rawCrevasseWeight > 0 ? rawCrevasseWeight : 0;
  const guaranteedCrevasseBonus = crevasseWeight >= 0.99 ? 300 : crevasseWeight * 60;

  const difficultyScore =
    stage.difficulty === 'black' ? 200 : stage.difficulty === 'blue' ? 100 : 0;
  const roleScore = stage.pacingRole === 'intense' ? 40 : 0;
  const weatherScore =
    stage.weather.id === 'weather_blizzard' || stage.weather.blizzardDim >= 0.3
      ? 36
      : stage.weather.id === 'weather_crisp_mountain' || stage.weather.blizzardDim >= 0.1
        ? 8
        : 0;

  const avgPitchDeg = 0.5 * (stage.terrain.pitchDeg[0] + stage.terrain.pitchDeg[1]);
  const avgHalfWidth = 0.5 * (stage.terrain.halfWidth[0] + stage.terrain.halfWidth[1]);
  const narrownessBonus = Math.max(0, 22 - avgHalfWidth) * 1.2;
  const pinchBonus = stage.terrain.narrowPinch ? 6 : 0;
  const tightTurnsBonus = stage.terrain.tightTurns ? 4 : 0;
  const iceBonus = Math.max(0, stage.terrain.icePatchChance) * 10;
  const chasmBonus =
    (stage.landscape.left.archetype === 'chasm' ? 4 : 0) +
    (stage.landscape.right.archetype === 'chasm' ? 4 : 0);

  return (
    guaranteedCrevasseBonus +
    difficultyScore +
    roleScore +
    weatherScore +
    narrownessBonus +
    pinchBonus +
    tightTurnsBonus +
    iceBonus +
    chasmBonus +
    avgPitchDeg * 0.5
  );
}

/**
 * Classifies a 2-way fork pair into `'easier'` / `'harder'`, or `'neutral'` when
 * both branches share the same stage ID or identical difficulty score.
 */
export function classifyForkPair(
  leftStage: StageDef,
  rightStage: StageDef,
): ForkPairDifficulty {
  const leftScore = evaluateStageDifficultyScore(leftStage);
  const rightScore = evaluateStageDifficultyScore(rightStage);
  if (leftStage.id === rightStage.id || Math.abs(leftScore - rightScore) <= 1e-6) {
    return {
      left: 'neutral',
      right: 'neutral',
      leftScore,
      rightScore,
    };
  }
  if (leftScore > rightScore) {
    return {
      left: 'harder',
      right: 'easier',
      leftScore,
      rightScore,
    };
  }
  return {
    left: 'easier',
    right: 'harder',
    leftScore,
    rightScore,
  };
}
