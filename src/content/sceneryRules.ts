/**
 * Pure declarative off-piste scenery tier rules, shared variant proportions,
 * placement scoring math, and off-piste collision specs.
 * Zero Three.js, DOM, or simulation-state dependencies.
 */
import { clamp, smoothstep } from '../core/math';
import type {
  ScenerySpeciesKind,
  SceneryTierRule,
  StageRockStyle,
  StageSceneryConfig,
} from './types';

export type RockArchetype =
  | 'spiky_shard'
  | 'shard_cluster'
  | 'low_shards'
  | 'large_boulder'
  | 'rounded_stones'
  | 'conical_cluster'
  | 'flat_ledge';

export const ROCK_ARCHETYPES: readonly RockArchetype[] = [
  'spiky_shard',
  'shard_cluster',
  'low_shards',
  'large_boulder',
  'rounded_stones',
  'conical_cluster',
  'flat_ledge',
];

export interface RockArchetypeMetrics {
  readonly canonicalRadius: number;
  readonly canonicalHeight: number;
  readonly baseDepth: number;
  readonly slopeTiltFactor: number;
}

export const ROCK_ARCHETYPE_METRICS: Readonly<Record<RockArchetype, RockArchetypeMetrics>> = {
  spiky_shard: {
    canonicalRadius: 1.0,
    canonicalHeight: 2.85,
    baseDepth: 0.34,
    slopeTiltFactor: 0.22,
  },
  shard_cluster: {
    canonicalRadius: 1.0,
    canonicalHeight: 2.0,
    baseDepth: 0.32,
    slopeTiltFactor: 0.25,
  },
  low_shards: {
    canonicalRadius: 1.0,
    canonicalHeight: 0.72,
    baseDepth: 0.28,
    slopeTiltFactor: 0.45,
  },
  large_boulder: {
    canonicalRadius: 1.0,
    canonicalHeight: 1.48,
    baseDepth: 0.28,
    slopeTiltFactor: 0.42,
  },
  rounded_stones: {
    canonicalRadius: 1.0,
    canonicalHeight: 0.86,
    baseDepth: 0.24,
    slopeTiltFactor: 0.55,
  },
  conical_cluster: {
    canonicalRadius: 1.0,
    canonicalHeight: 1.85,
    baseDepth: 0.3,
    slopeTiltFactor: 0.32,
  },
  flat_ledge: {
    canonicalRadius: 1.0,
    canonicalHeight: 0.56,
    baseDepth: 0.24,
    slopeTiltFactor: 0.6,
  },
};

export const ALPINE_BOULDER_ARCHETYPES: readonly RockArchetype[] = [
  'large_boulder',
  'rounded_stones',
  'flat_ledge',
  'conical_cluster',
];

export const CRAG_BOULDER_ARCHETYPES: readonly RockArchetype[] = [
  'conical_cluster',
  'large_boulder',
];

export const ALPINE_SPIKY_ARCHETYPES: readonly RockArchetype[] = [
  'shard_cluster',
  'low_shards',
  'spiky_shard',
];

export const CRAG_SPIKY_ARCHETYPES: readonly RockArchetype[] = [
  'spiky_shard',
  'shard_cluster',
];

/**
 * Selects an off-piste rock archetype deterministically from scenery species, `[0, 1)` roll,
 * and stage rock style (`boulder` vs `spiky`).
 */
export function pickOffPisteRockArchetype(
  species: 'alpine_rock' | 'rock_crag',
  roll01: number,
  rockStyle: StageRockStyle = 'boulder',
): RockArchetype {
  const isCrag = species === 'rock_crag';
  const pool =
    rockStyle === 'spiky'
      ? isCrag
        ? CRAG_SPIKY_ARCHETYPES
        : ALPINE_SPIKY_ARCHETYPES
      : isCrag
        ? CRAG_BOULDER_ARCHETYPES
        : ALPINE_BOULDER_ARCHETYPES;
  const safeRoll = Number.isFinite(roll01) ? clamp(roll01, 0, 0.999999) : 0;
  const idx = Math.floor(safeRoll * pool.length);
  return pool[idx]!;
}

/**
 * Computes the clamped rendered world-space height (m) of an off-piste rock instance,
 * matching `computeOffPisteRockScale` in `rockModels.ts` 1:1.
 */
export function computeOffPisteRockRenderedHeight(
  archetype: RockArchetype,
  width: number,
  height: number,
): number {
  const metrics = ROCK_ARCHETYPE_METRICS[archetype];
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 2.0;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : metrics.canonicalHeight;
  const scaleXZ = (safeWidth * 0.5) / metrics.canonicalRadius;
  const idealScaleY = safeHeight / metrics.canonicalHeight;
  const scaleY = clamp(idealScaleY, scaleXZ * 0.85, scaleXZ * 1.18);
  return scaleY * metrics.canonicalHeight;
}

export type TerrainLodTier = 0 | 1;
export type SceneryCollisionEffect = 'none' | 'stumble' | 'wipeout';

export interface SceneryEnvSignal {
  minNormalY: number;
  distFromTrail: number;
  relElevation: number;
  worldNoise01: number;
  lod: TerrainLodTier;
  scenery: StageSceneryConfig;
}

export interface SceneryVariantProportion {
  readonly aspect: number;
  readonly heightScale: number;
}

/**
 * Exact frame proportions aligned with `GREEN_TREE_FRAMES`, `FROSTED_TREE_FRAMES`,
 * and `SHRUB_FRAMES` in `src/render/three/spriteAtlas.ts`.
 * `null` entries use the tier rule's raw `(baseWidth, baseHeight)`.
 */
export const GREEN_TREE_VARIANT_PROPORTIONS: readonly (SceneryVariantProportion | null)[] = [
  null,
  { aspect: 200 / 496, heightScale: 1.08 },
  { aspect: 240 / 382, heightScale: 0.9 },
  { aspect: 210 / 496, heightScale: 1.08 },
  { aspect: 240 / 355, heightScale: 0.9 },
];

export const FROSTED_TREE_VARIANT_PROPORTIONS: readonly (SceneryVariantProportion | null)[] = [
  null,
  { aspect: 240 / 359, heightScale: 0.93 },
  { aspect: 192 / 496, heightScale: 1.05 },
  { aspect: 240 / 359, heightScale: 0.93 },
  { aspect: 207 / 496, heightScale: 1.03 },
];

export const SHRUB_VARIANT_PROPORTIONS: readonly (SceneryVariantProportion | null)[] = [
  { aspect: 240 / 158, heightScale: 0.94 },
  { aspect: 240 / 164, heightScale: 0.96 },
  { aspect: 195 / 240, heightScale: 1.15 },
  { aspect: 240 / 208, heightScale: 1.08 },
  { aspect: 240 / 124, heightScale: 0.8 },
];

export const DEFAULT_SCENERY_TIER_RULES: readonly SceneryTierRule[] = [
  {
    species: 'pine_green',
    layer: 'canopy',
    minNormalY: 0.78,
    preferredNormalY: 0.94,
    normalYSpread: 0.18,
    minDistFromTrailM: 1.5,
    idealDistFromTrailM: 12,
    elevationBias: -0.15,
    baseWeight: 1.0,
    widthRange: [3.9, 6.4],
    heightRange: [5.8, 9.5],
  },
  {
    species: 'pine_frosted',
    layer: 'canopy',
    minNormalY: 0.78,
    preferredNormalY: 0.92,
    normalYSpread: 0.18,
    minDistFromTrailM: 1.5,
    idealDistFromTrailM: 14,
    elevationBias: 0.35,
    baseWeight: 1.0,
    widthRange: [3.9, 6.4],
    heightRange: [5.8, 9.5],
  },
  {
    species: 'snow_shrub',
    layer: 'ground',
    minNormalY: 0.80,
    preferredNormalY: 0.96,
    normalYSpread: 0.16,
    minDistFromTrailM: 0.5,
    idealDistFromTrailM: 6,
    elevationBias: -0.2,
    baseWeight: 0.95,
    widthRange: [1.7, 2.7],
    heightRange: [1.35, 2.15],
  },
  {
    species: 'alpine_rock',
    layer: 'ground',
    minNormalY: 0.72,
    preferredNormalY: 0.82,
    normalYSpread: 0.16,
    minDistFromTrailM: 0.5,
    idealDistFromTrailM: 8,
    elevationBias: 0.1,
    baseWeight: 1.1,
    widthRange: [1.8, 2.5],
    heightRange: [1.3, 1.9],
  },
  {
    species: 'rock_crag',
    layer: 'ground',
    minNormalY: 0.72,
    preferredNormalY: 0.75,
    normalYSpread: 0.12,
    minDistFromTrailM: 3.0,
    idealDistFromTrailM: 18,
    elevationBias: 0.45,
    baseWeight: 1.25,
    widthRange: [2.0, 2.6],
    heightRange: [2.3, 3.4],
  },
];

const OUTER_LOD_SLOPE_MARGIN = 0.07;

export const OFF_PISTE_COLLISION_PISTE_WEIGHT_MAX = 0.65;
export const OFF_PISTE_MAX_COLLIDER_RADIUS_M = 1.4;

export interface OffPisteImpactSpec {
  readonly hazardId: string;
  readonly effect: 'stumble' | 'wipeout';
  readonly presentsDropped: number | 'all';
  readonly speedRetention: number;
  readonly recoveryMode: 'local' | 'safeX';
}

export const OFF_PISTE_PINE_IMPACT: OffPisteImpactSpec = {
  hazardId: 'off_piste_pine',
  effect: 'wipeout',
  presentsDropped: 'all',
  speedRetention: 0,
  recoveryMode: 'safeX',
};

export const OFF_PISTE_CRAG_IMPACT: OffPisteImpactSpec = {
  hazardId: 'off_piste_crag',
  effect: 'wipeout',
  presentsDropped: 'all',
  speedRetention: 0,
  recoveryMode: 'safeX',
};

export const OFF_PISTE_ROCK_IMPACT: OffPisteImpactSpec = {
  hazardId: 'off_piste_rock',
  effect: 'stumble',
  presentsDropped: 1,
  speedRetention: 0.58,
  recoveryMode: 'local',
};

export function resolveOffPisteImpactSpec(
  species: ScenerySpeciesKind,
): OffPisteImpactSpec | null {
  switch (species) {
    case 'pine_green':
    case 'pine_frosted':
      return OFF_PISTE_PINE_IMPACT;
    case 'rock_crag':
      return OFF_PISTE_CRAG_IMPACT;
    case 'alpine_rock':
      return OFF_PISTE_ROCK_IMPACT;
    case 'snow_shrub':
      return null;
    default: {
      const _exhaustive: never = species;
      throw new Error(`Unhandled scenery species: ${String(_exhaustive)}`);
    }
  }
}

export function computeStageSceneryDensity(scenery: StageSceneryConfig): number {
  return clamp(
    scenery.offPisteTreeDensity + scenery.rockDensity * 0.45 + scenery.shrubDensity * 0.35,
    0,
    1.35,
  );
}

function getStageSpeciesFactor(
  species: ScenerySpeciesKind,
  scenery: StageSceneryConfig,
): number {
  switch (species) {
    case 'pine_green':
      return Math.max(0, scenery.offPisteTreeDensity) * (1 - clamp(scenery.frostedPineChance, 0, 1));
    case 'pine_frosted':
      return Math.max(0, scenery.offPisteTreeDensity) * clamp(scenery.frostedPineChance, 0, 1);
    case 'snow_shrub':
      return Math.max(0, scenery.shrubDensity);
    case 'alpine_rock':
      return Math.max(0, scenery.rockDensity) * 0.75;
    case 'rock_crag':
      return Math.max(0, scenery.rockDensity) * 0.65;
    default: {
      const _exhaustive: never = species;
      return _exhaustive;
    }
  }
}

export function evaluateSceneryRuleFitness(
  rule: SceneryTierRule,
  signal: SceneryEnvSignal,
): number {
  const lodMargin = signal.lod === 1 ? OUTER_LOD_SLOPE_MARGIN : 0;
  if (signal.minNormalY < rule.minNormalY + lodMargin) {
    return 0;
  }
  if (signal.distFromTrail < rule.minDistFromTrailM) {
    return 0;
  }

  const stageFactor = getStageSpeciesFactor(rule.species, signal.scenery);
  if (stageFactor <= 1e-4) {
    return 0;
  }

  const spread = Math.max(0.05, rule.normalYSpread);
  const slopeDelta = (signal.minNormalY - rule.preferredNormalY) / spread;
  const slopeScore = Math.exp(-0.5 * slopeDelta * slopeDelta);

  const idealDist = Math.max(rule.minDistFromTrailM + 1, rule.idealDistFromTrailM);
  const distScore = 0.35 + 0.65 * smoothstep(rule.minDistFromTrailM, idealDist, signal.distFromTrail);

  const elevNorm = clamp(signal.relElevation / 20, -1, 1);
  const elevScore = clamp(1 + rule.elevationBias * elevNorm * 0.55, 0.35, 1.65);

  const noise01 = clamp(signal.worldNoise01, 0, 1);
  let noiseMod: number;
  switch (rule.species) {
    case 'alpine_rock':
    case 'rock_crag':
      noiseMod = 0.65 + 0.7 * (1 - noise01);
      break;
    case 'pine_frosted':
      noiseMod = 0.7 + 0.6 * noise01;
      break;
    case 'pine_green':
    case 'snow_shrub':
      noiseMod = 0.75 + 0.5 * noise01;
      break;
    default: {
      const _exhaustive: never = rule.species;
      noiseMod = _exhaustive;
      break;
    }
  }

  return rule.baseWeight * stageFactor * slopeScore * distScore * elevScore * noiseMod;
}

/**
 * Selects a single winning scenery rule without heap allocations, skipping canopy trees
 * when `canopyBlocked` is true so ground cover naturally tucks beneath pine crowns.
 */
export function selectWinningSceneryRule(
  rules: readonly SceneryTierRule[],
  signal: SceneryEnvSignal,
  canopyBlocked: boolean,
  rngRoll01: number,
): SceneryTierRule | null {
  let totalWeight = 0;
  let lastEligible: SceneryTierRule | null = null;

  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]!;
    if (canopyBlocked && rule.layer === 'canopy') continue;
    const f = evaluateSceneryRuleFitness(rule, signal);
    if (f <= 0) continue;
    totalWeight += f * f;
    lastEligible = rule;
  }

  if (totalWeight <= 0 || lastEligible === null) {
    return null;
  }

  const target = clamp(rngRoll01, 0, 0.999999) * totalWeight;
  let acc = 0;
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]!;
    if (canopyBlocked && rule.layer === 'canopy') continue;
    const f = evaluateSceneryRuleFitness(rule, signal);
    if (f <= 0) continue;
    acc += f * f;
    if (acc >= target) {
      return rule;
    }
  }

  return lastEligible;
}

function getVariantProportionTable(
  species: ScenerySpeciesKind,
): readonly (SceneryVariantProportion | null)[] | null {
  switch (species) {
    case 'pine_green':
      return GREEN_TREE_VARIANT_PROPORTIONS;
    case 'pine_frosted':
      return FROSTED_TREE_VARIANT_PROPORTIONS;
    case 'snow_shrub':
      return SHRUB_VARIANT_PROPORTIONS;
    case 'alpine_rock':
    case 'rock_crag':
      return null;
    default: {
      const _exhaustive: never = species;
      return _exhaustive;
    }
  }
}

export function applySceneryVariantProportions(
  species: ScenerySpeciesKind,
  variantRoll01: number,
  baseWidth: number,
  baseHeight: number,
  out: { width: number; height: number },
): void {
  const table = getVariantProportionTable(species);
  if (table !== null && Number.isFinite(variantRoll01)) {
    const idx = Math.min(
      table.length - 1,
      Math.floor(clamp(variantRoll01, 0, 0.999999) * table.length),
    );
    const prop = table[idx];
    if (prop) {
      const h = baseHeight * prop.heightScale;
      out.height = h;
      out.width = h * prop.aspect;
      return;
    }
  }
  out.width = baseWidth;
  out.height = baseHeight;
}

export function computeScenerySlopeSinkY(
  species: ScenerySpeciesKind,
  minNormalY: number,
  width: number,
): number {
  if (species === 'alpine_rock' || species === 'rock_crag') {
    return Math.max(0, 1 - minNormalY) * width * 0.45;
  }
  if (species === 'pine_green' || species === 'pine_frosted') {
    return Math.max(0, 1 - minNormalY) * width * 0.25;
  }
  return 0;
}

/**
 * Computes snow-cap probability for off-piste scenery rocks from stage frostiness and local slope flatness.
 */
export function computeOffPisteRockSnowChance(frostedPineChance: number, normalY: number): number {
  const safeFrosted = Number.isFinite(frostedPineChance) ? clamp(frostedPineChance, 0, 1) : 0.2;
  const safeNormalY = Number.isFinite(normalY) ? clamp(normalY, 0, 1) : 0.85;
  return clamp(0.4 + safeFrosted * 0.42 + (safeNormalY - 0.82) * 0.6, 0.3, 0.88);
}

/**
 * Resolves compact, zero-alloc cylinder collider dimensions and impact category for an off-piste scenery item.
 * Pines use a tight trunk radius (ignoring wide foliage); shrubs pass through with `none`.
 */
export function resolveOffPisteSceneryCollider(
  species: ScenerySpeciesKind,
  baseWidth: number,
  visualWidth: number,
  visualHeight: number,
  out: {
    collisionRadius: number;
    collisionHeight: number;
    collisionEffect: SceneryCollisionEffect;
  },
  rockArchetype?: RockArchetype,
): void {
  switch (species) {
    case 'pine_green':
    case 'pine_frosted':
      out.collisionRadius = clamp(baseWidth * 0.125, 0.5, 0.78);
      out.collisionHeight = visualHeight * 0.85;
      out.collisionEffect = 'wipeout';
      break;
    case 'rock_crag': {
      const renderedH = rockArchetype
        ? computeOffPisteRockRenderedHeight(rockArchetype, visualWidth, visualHeight)
        : visualHeight;
      out.collisionRadius = clamp(visualWidth * 0.44, 0.4, OFF_PISTE_MAX_COLLIDER_RADIUS_M);
      out.collisionHeight = renderedH * 0.88;
      out.collisionEffect = 'wipeout';
      break;
    }
    case 'alpine_rock': {
      const renderedH = rockArchetype
        ? computeOffPisteRockRenderedHeight(rockArchetype, visualWidth, visualHeight)
        : visualHeight;
      out.collisionRadius = clamp(visualWidth * 0.42, 0.4, OFF_PISTE_MAX_COLLIDER_RADIUS_M);
      out.collisionHeight = renderedH * 0.85;
      out.collisionEffect = 'stumble';
      break;
    }
    case 'snow_shrub':
      out.collisionRadius = 0;
      out.collisionHeight = 0;
      out.collisionEffect = 'none';
      break;
    default: {
      const _exhaustive: never = species;
      throw new Error(`Unhandled scenery species: ${String(_exhaustive)}`);
    }
  }
}
