import { clamp, lerp } from '../core/math';
import { SeededRng } from '../core/rng';
import {
  getCampaignLevelDef,
  resolveChapterEstimatedMaxAchievableRatio,
} from './campaignLevels';
import { FOLK_AFRAME_COLLIDER, FOLK_LOG_COLLIDER } from './deliveryZones';
import type { LandmarkColliderSpec, LandmarkYawPolicy, VisualSpec } from './types';

export type GoalStageThemeId = 'none' | 'alpine_village';
export type GoalVillageSide = -1 | 1;

export const GOAL_VILLAGE_FULL_SCORE_BY_LEVEL: Readonly<Record<number, number>> = {
  1: 3000,
  2: 4500,
  3: 5000,
};

export const GOAL_VILLAGE_CHEER_PROPORTIONALITY_K = 1.0;
export const GOAL_VILLAGE_CHEER_ENTRY_DELAY_SEC = 0.35;
/** Must match `CHILD_HOP_CONFIG.cycleDurationSec` in `src/render/three/spriteAnimation.ts`. */
export const GOAL_VILLAGE_CHEER_HOP_CYCLE_SEC = 0.68;
export const GOAL_VILLAGE_CHEER_MIN_HOPS = 2;
export const GOAL_VILLAGE_CHEER_MIN_BURST_SEC =
  GOAL_VILLAGE_CHEER_HOP_CYCLE_SEC * GOAL_VILLAGE_CHEER_MIN_HOPS;
export const GOAL_VILLAGE_CHEER_CYCLE_RING_LEN = 16;
export const GOAL_VILLAGE_CHEER_WELCOME_MAX_OFFSET_SEC = 0.40;

/**
 * Resolves the chapter score benchmark that represents full village cheering energy (`ratio = 1`).
 * Used only as a fallback when exact chapter `levelMaxScore` is unavailable (`<= 0`).
 */
export function resolveGoalVillageFullScore(levelNumber?: number | null): number {
  if (levelNumber !== null && levelNumber !== undefined && Number.isFinite(levelNumber)) {
    const rounded = Math.round(levelNumber);
    const explicit = GOAL_VILLAGE_FULL_SCORE_BY_LEVEL[rounded];
    if (explicit !== undefined) return explicit;
    const def = getCampaignLevelDef(rounded);
    if (def) return Math.max(2500, 1500 * def.treeDepth);
  }
  return 4500;
}

/**
 * Resolves a chapter's estimated maximum actually achievable score from its theoretical
 * double-value max (`levelMaxScore`) using the band/level achievable ratio.
 * Falls back directly to `resolveGoalVillageFullScore` (unscaled) when `levelMaxScore <= 0`.
 */
export function resolveGoalVillageEstimatedMaxScore(
  levelMaxScore: number,
  levelNumber?: number | null,
): number {
  if (Number.isFinite(levelMaxScore) && levelMaxScore > 0) {
    return levelMaxScore * resolveChapterEstimatedMaxAchievableRatio(levelNumber);
  }
  return resolveGoalVillageFullScore(levelNumber);
}

/**
 * Maps a chapter's actual score (`levelScore`) against its estimated maximum achievable score
 * (`estimatedMaxAchievableScore = levelMaxScore * bandAchievableRatio`) using proportionality
 * constant `k` (`GOAL_VILLAGE_CHEER_PROPORTIONALITY_K`):
 * `M / N = clamp(k * (levelScore / estimatedMaxAchievableScore), 0, 1)`.
 */
export function computeGoalVillageCheerRatio(
  levelScore: number,
  levelMaxScore: number,
  levelNumber?: number | null,
  k: number = GOAL_VILLAGE_CHEER_PROPORTIONALITY_K,
): number {
  if (!Number.isFinite(levelScore) || levelScore <= 0) {
    return 0;
  }
  const safeK = Number.isFinite(k) && k > 0 ? k : 0;
  if (safeK <= 0) {
    return 0;
  }
  const sMax = resolveGoalVillageEstimatedMaxScore(levelMaxScore, levelNumber);
  return clamp((safeK * levelScore) / sMax, 0, 1);
}

/**
 * Maps chapter score (`levelScore`) against estimated maximum achievable score
 * (`estimatedMaxAchievableScore = levelMaxScore * bandAchievableRatio`) to the per-side
 * duty-cycle ratio `0.5 * (M / N) = clamp(0.5 * k * (levelScore / estimatedMaxAchievableScore), 0, 1)`.
 * Evaluating `0.5 * k` before clamping lets raising `k` above `1` (or scoring above
 * `estimatedMaxAchievableScore`) scale per-side duty up to `1.0`.
 */
export function computeGoalVillageSideCheerRatio(
  levelScore: number,
  levelMaxScore: number,
  levelNumber?: number | null,
  k: number = GOAL_VILLAGE_CHEER_PROPORTIONALITY_K,
): number {
  if (!Number.isFinite(levelScore) || levelScore <= 0) {
    return 0;
  }
  const safeK = Number.isFinite(k) && k > 0 ? k : 0;
  if (safeK <= 0) {
    return 0;
  }
  const sMax = resolveGoalVillageEstimatedMaxScore(levelMaxScore, levelNumber);
  return clamp((0.5 * safeK * levelScore) / sMax, 0, 1);
}

export const GOAL_VILLAGE_CHEER_WINDOW_MIN_SEC = 6.0;
export const GOAL_VILLAGE_CHEER_WINDOW_MAX_SEC = 10.0;

export interface GoalVillageDutyWindowOut {
  activeSec: number;
  windowSec: number;
}

export function createGoalVillageDutyWindowOut(): GoalVillageDutyWindowOut {
  return { activeSec: 0, windowSec: 0 };
}

/**
 * Computes an `(M, N)` active/window duration pair such that `M / N === cheerRatio`
 * with `N` chosen in `[6.0, 10.0]` seconds (stretching `N = minBurstSec / cheerRatio`
 * at very small scores to preserve exact `M / N` without clipped micro-bursts).
 */
export function computeGoalVillageDutyWindow(
  cheerRatio: number,
  unitRandom01: number,
  minBurstSec: number,
  out: GoalVillageDutyWindowOut,
): GoalVillageDutyWindowOut {
  const r = Number.isFinite(cheerRatio) ? clamp(cheerRatio, 0, 1) : 0;
  if (r <= 0) {
    out.activeSec = 0;
    out.windowSec = 0;
    return out;
  }
  const u = Number.isFinite(unitRandom01) ? clamp(unitRandom01, 0, 1) : 0.5;
  const baseN = lerp(GOAL_VILLAGE_CHEER_WINDOW_MIN_SEC, GOAL_VILLAGE_CHEER_WINDOW_MAX_SEC, u);
  const rawM = r * baseN;
  const safeMin = Number.isFinite(minBurstSec) && minBurstSec > 0 ? minBurstSec : 0;
  if (safeMin > 0 && rawM < safeMin) {
    out.activeSec = safeMin;
    out.windowSec = safeMin / r;
  } else {
    out.activeSec = rawM;
    out.windowSec = baseN;
  }
  return out;
}

export interface GoalVillageCheerTimelineSample {
  active: boolean;
  continuous: boolean;
  cycleIndex: number;
  cycleElapsedSec: number;
  burstStartSec: number;
  burstElapsedSec: number;
  timelineElapsedSec: number;
  activeSec: number;
  windowSec: number;
  remainingActiveSec: number;
}

export function createGoalVillageCheerTimelineSample(): GoalVillageCheerTimelineSample {
  return {
    active: false,
    continuous: false,
    cycleIndex: -1,
    cycleElapsedSec: 0,
    burstStartSec: 0,
    burstElapsedSec: 0,
    timelineElapsedSec: 0,
    activeSec: 0,
    windowSec: 0,
    remainingActiveSec: 0,
  };
}

function hashGoalCheerCycleUnit(seed: number, slot: number): number {
  let h = ((seed | 0) ^ Math.imul((slot | 0) + 1, 0x9e3779b1)) >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function evaluateGoalCheerCycleSlot(
  sideSeed: number,
  slot: number,
  sideCheerRatio: number,
  outDuty: GoalVillageDutyWindowOut,
): void {
  const uN = hashGoalCheerCycleUnit(sideSeed, slot * 2);
  computeGoalVillageDutyWindow(sideCheerRatio, uN, GOAL_VILLAGE_CHEER_MIN_BURST_SEC, outDuty);
  const wholeHops = Math.max(
    GOAL_VILLAGE_CHEER_MIN_HOPS,
    Math.round(outDuty.activeSec / GOAL_VILLAGE_CHEER_HOP_CYCLE_SEC),
  );
  outDuty.activeSec = wholeHops * GOAL_VILLAGE_CHEER_HOP_CYCLE_SEC;
  outDuty.windowSec = sideCheerRatio >= 1 - 1e-6 ? outDuty.activeSec : outDuty.activeSec / sideCheerRatio;
}

const _timelineDutyScratch = createGoalVillageDutyWindowOut();

/**
 * Pure, deterministic, zero-alloc per-side `M / N` timeline driving Goal Stage
 * village children jumping and stereo-panned group cheering audio in strict lockstep.
 * Left (`side = -1`) and Right (`side = 1`) run independent randomized schedules with
 * random burst start offsets in `[0, N - activeSec]` and a prompt cycle-0 welcome on one side.
 */
export function sampleGoalVillageCheerTimeline(
  goalElapsedSec: number,
  seed: number,
  sideCheerRatio: number,
  out: GoalVillageCheerTimelineSample,
  side: GoalVillageSide = -1,
): GoalVillageCheerTimelineSample {
  const r = Number.isFinite(sideCheerRatio) ? clamp(sideCheerRatio, 0, 1) : 0;
  const t = (Number.isFinite(goalElapsedSec) ? goalElapsedSec : 0) - GOAL_VILLAGE_CHEER_ENTRY_DELAY_SEC;
  if (r <= 0 || t < 0) {
    out.active = false;
    out.continuous = false;
    out.cycleIndex = -1;
    out.cycleElapsedSec = 0;
    out.burstStartSec = 0;
    out.burstElapsedSec = 0;
    out.timelineElapsedSec = 0;
    out.activeSec = 0;
    out.windowSec = 0;
    out.remainingActiveSec = 0;
    return out;
  }

  const sideSeed = ((seed | 0) ^ (side < 0 ? 0x27d4eb2d : 0x165667b1)) | 0;
  const welcomeSide: GoalVillageSide = hashGoalCheerCycleUnit(seed, 0x7f4a) < 0.5 ? -1 : 1;

  let ringPeriodSec = 0;
  for (let i = 0; i < GOAL_VILLAGE_CHEER_CYCLE_RING_LEN; i++) {
    evaluateGoalCheerCycleSlot(sideSeed, i, r, _timelineDutyScratch);
    ringPeriodSec += _timelineDutyScratch.windowSec;
  }
  if (ringPeriodSec <= 0) {
    out.active = false;
    out.continuous = false;
    out.cycleIndex = -1;
    out.cycleElapsedSec = 0;
    out.burstStartSec = 0;
    out.burstElapsedSec = 0;
    out.timelineElapsedSec = 0;
    out.activeSec = 0;
    out.windowSec = 0;
    out.remainingActiveSec = 0;
    return out;
  }

  const ringIndex = Math.floor(t / ringPeriodSec);
  let rem = t - ringIndex * ringPeriodSec;
  const continuous = r >= 1 - 1e-6;

  for (let i = 0; i < GOAL_VILLAGE_CHEER_CYCLE_RING_LEN; i++) {
    evaluateGoalCheerCycleSlot(sideSeed, i, r, _timelineDutyScratch);
    const activeSec = _timelineDutyScratch.activeSec;
    const windowSec = _timelineDutyScratch.windowSec;
    if (rem < windowSec || i === GOAL_VILLAGE_CHEER_CYCLE_RING_LEN - 1) {
      const clampedRem = Math.min(Math.max(0, rem), Math.max(0, windowSec - 1e-6));
      const slack = Math.max(0, windowSec - activeSec);
      const uOffset = hashGoalCheerCycleUnit(sideSeed, i * 2 + 1);
      const isPromptWelcome = ringIndex === 0 && i === 0 && side === welcomeSide;
      const burstStartSec = continuous
        ? 0
        : isPromptWelcome
          ? uOffset * Math.min(GOAL_VILLAGE_CHEER_WELCOME_MAX_OFFSET_SEC, slack)
          : uOffset * slack;
      const active =
        continuous || (clampedRem >= burstStartSec && clampedRem < burstStartSec + activeSec);
      const burstElapsedSec = active ? (continuous ? clampedRem : clampedRem - burstStartSec) : 0;

      out.active = active;
      out.continuous = continuous;
      out.cycleIndex = ringIndex * GOAL_VILLAGE_CHEER_CYCLE_RING_LEN + i;
      out.cycleElapsedSec = clampedRem;
      out.burstStartSec = burstStartSec;
      out.burstElapsedSec = burstElapsedSec;
      out.timelineElapsedSec = t;
      out.activeSec = activeSec;
      out.windowSec = windowSec;
      out.remainingActiveSec = active ? Math.max(0, activeSec - burstElapsedSec) : 0;
      return out;
    }
    rem -= windowSec;
  }

  return out;
}

/**
 * Resolves the decorative Goal Stage theme for a campaign chapter number.
 * All campaign chapters 1-12 feature the procedurally growing Alpine Village finish basin.
 */
export function resolveGoalStageTheme(levelNumber?: number | null): GoalStageThemeId {
  if (levelNumber === null || levelNumber === undefined || !Number.isFinite(levelNumber)) {
    return 'none';
  }
  const rounded = Math.round(levelNumber);
  if (rounded >= 1 && rounded <= 12) {
    return 'alpine_village';
  }
  return 'none';
}

export const VILLAGE_COTTAGE_COLLIDER: LandmarkColliderSpec = {
  id: 'building_village_cottage',
  shape: 'box',
  halfWidth: 3.35,
  halfDepth: 2.7,
  height: 5.35,
  skirtDepth: 2.0,
  offsetX: 0.85,
  offsetZ: 0.0,
  recoveryMode: 'safeX',
  cameraLiftOver: true,
  impact: {
    effect: 'wipeout',
    presentsDropped: 'all',
    speedRetention: 0,
  },
};

export const VILLAGE_CHURCH_COLLIDER: LandmarkColliderSpec = {
  id: 'building_village_church',
  shape: 'box',
  halfWidth: 2.55,
  halfDepth: 3.75,
  height: 10.7,
  skirtDepth: 2.0,
  offsetX: 0.0,
  offsetZ: 0.4,
  recoveryMode: 'safeX',
  cameraLiftOver: true,
  impact: {
    effect: 'wipeout',
    presentsDropped: 'all',
    speedRetention: 0,
  },
};

export const VILLAGE_TIMBER_HOUSE_COLLIDER: LandmarkColliderSpec = {
  id: 'building_village_timber_house',
  shape: 'box',
  halfWidth: 3.15,
  halfDepth: 2.85,
  height: 6.15,
  skirtDepth: 2.0,
  offsetX: -0.45,
  offsetZ: 0.0,
  recoveryMode: 'safeX',
  cameraLiftOver: true,
  impact: {
    effect: 'wipeout',
    presentsDropped: 'all',
    speedRetention: 0,
  },
};

export const VILLAGE_GRAND_CHALET_COLLIDER: LandmarkColliderSpec = {
  id: 'building_village_grand_chalet',
  shape: 'box',
  halfWidth: 3.65,
  halfDepth: 3.15,
  height: 7.95,
  skirtDepth: 2.0,
  offsetX: -0.25,
  offsetZ: 0.0,
  recoveryMode: 'safeX',
  cameraLiftOver: true,
  impact: {
    effect: 'wipeout',
    presentsDropped: 'all',
    speedRetention: 0,
  },
};

export const VILLAGE_FENCE_BASE_LENGTH_M = 11.1;

export interface GoalVillageRailPolyline {
  readonly side: -1 | 1;
  /** Strictly increasing Goal Stage arc-length coordinates `s`. */
  readonly s: readonly number[];
  /** Corresponding trail-local lateral coordinates `x` (`< 0` left, `> 0` right). */
  readonly x: readonly number[];
}

export interface GoalVillageRailSampleOut {
  x: number;
  slopeDxDs: number;
  active: boolean;
}

export function createGoalVillageRailSampleOut(): GoalVillageRailSampleOut {
  return { x: 0, slopeDxDs: 0, active: false };
}

/**
 * Zero-alloc piecewise-linear lookup along a strictly `s`-monotonic organic railing polyline.
 */
export function sampleGoalVillageRailSide(
  rail: GoalVillageRailPolyline,
  s: number,
  out: GoalVillageRailSampleOut,
): GoalVillageRailSampleOut {
  const n = rail.s.length;
  if (n < 2 || !Number.isFinite(s)) {
    out.active = false;
    out.x = 0;
    out.slopeDxDs = 0;
    return out;
  }
  const sMin = rail.s[0]!;
  const sMax = rail.s[n - 1]!;
  if (s < sMin || s > sMax) {
    out.active = false;
    out.x = s < sMin ? rail.x[0]! : rail.x[n - 1]!;
    out.slopeDxDs = 0;
    return out;
  }

  let lo = 0;
  let hi = n - 2;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const sm = rail.s[mid]!;
    const sm1 = rail.s[mid + 1]!;
    if (s < sm) {
      hi = mid - 1;
    } else if (s > sm1) {
      lo = mid + 1;
    } else {
      const ds = Math.max(1e-4, sm1 - sm);
      const t = (s - sm) / ds;
      const x0 = rail.x[mid]!;
      const x1 = rail.x[mid + 1]!;
      out.x = x0 + (x1 - x0) * t;
      out.slopeDxDs = (x1 - x0) / ds;
      out.active = true;
      return out;
    }
  }

  out.active = false;
  out.x = rail.x[n - 1]!;
  out.slopeDxDs = 0;
  return out;
}

export interface GoalVillageLandmarkPlacement {
  readonly id: string;
  readonly s: number;
  readonly x: number;
  readonly yawPolicy: LandmarkYawPolicy;
  readonly clearanceRadius: number;
  readonly visual: VisualSpec;
  readonly collider?: LandmarkColliderSpec;
}

export type GoalSpectatorVariantId = 'red' | 'teal' | 'blue' | 'ochre';

export interface GoalSpectatorSpec {
  readonly s: number;
  readonly x: number;
  readonly variant: GoalSpectatorVariantId;
  readonly scale: number;
  readonly flipX: boolean;
  readonly phaseOffset: number;
}

export interface GoalVillageLayout {
  readonly levelNumber: number;
  readonly seed: number;
  readonly buildingCount: number;
  readonly leftRail: GoalVillageRailPolyline;
  readonly rightRail: GoalVillageRailPolyline;
  readonly landmarks: readonly GoalVillageLandmarkPlacement[];
  readonly spectators: readonly GoalSpectatorSpec[];
}

interface PlacedFootprint {
  readonly s: number;
  readonly x: number;
  readonly radius: number;
}

type BuildingArchetype =
  | 'folk_log'
  | 'village_cottage'
  | 'folk_aframe'
  | 'village_timber_house'
  | 'village_grand_chalet'
  | 'village_church';

type HouseArchetype = Exclude<BuildingArchetype, 'village_church'>;

const POOL_CAP_BY_ARCHETYPE: Readonly<Record<BuildingArchetype, number>> = {
  folk_log: 18,
  village_cottage: 14,
  folk_aframe: 12,
  village_timber_house: 20,
  village_grand_chalet: 20,
  village_church: 4,
};

const RESTING_CAMERA_S = 54.5;

const FRONT_BUILDINGS_PER_SIDE: readonly number[] = [
  3, // Ch 1: 6 total (3/side)
  3, // Ch 2: 8 total (3/side + 2 outer)
  4, // Ch 3: 10 total (House 2 debuts)
  4, // Ch 4: 12 total (Church debuts)
  5, // Ch 5: 14 total
  6, // Ch 6: 18 total (House 3 Grand Chalet debuts)
  6, // Ch 7: 20 total
  7, // Ch 8: 22 total
  7, // Ch 9: 24 total
  8, // Ch 10: 26 total
  9, // Ch 11: 30 total
  10, // Ch 12: 34 total (fills nearly entire Goal Stage!)
];

const OUTER_BUILDINGS_TOTAL: readonly number[] = [
  0, // Ch 1
  2, // Ch 2
  2, // Ch 3
  4, // Ch 4
  4, // Ch 5
  6, // Ch 6
  8, // Ch 7
  8, // Ch 8
  10, // Ch 9
  10, // Ch 10
  12, // Ch 11
  14, // Ch 12
];

const SPECTATOR_VARIANTS: readonly GoalSpectatorVariantId[] = ['red', 'teal', 'blue', 'ochre'];

const FOLK_LOG_VISUAL = (scale: number): VisualSpec => ({
  kind: 'procedural',
  preset: 'cabin',
  palette: ['#c48636', '#4d2612', '#356b4e', '#ffe066', '#faf6ee'],
  scale,
  variant: 'folk_log',
  outline: true,
});

const VILLAGE_COTTAGE_VISUAL = (scale: number): VisualSpec => ({
  kind: 'procedural',
  preset: 'cabin',
  palette: ['#c89351', '#4d2813', '#356b4e', '#ffe066', '#f7f9fc'],
  scale,
  variant: 'village_cottage',
  outline: true,
});

const FOLK_AFRAME_VISUAL = (scale: number): VisualSpec => ({
  kind: 'procedural',
  preset: 'cabin',
  palette: ['#b5733b', '#4d2813', '#356b4e', '#ffe066', '#f5f9fd'],
  scale,
  variant: 'folk_aframe',
  outline: true,
});

const VILLAGE_TIMBER_HOUSE_VISUAL = (scale: number): VisualSpec => ({
  kind: 'procedural',
  preset: 'cabin',
  palette: ['#e6d7ba', '#4e2b15', '#858380', '#ffe066', '#f5f9fc'],
  scale,
  variant: 'village_timber_house',
  outline: true,
});

const VILLAGE_GRAND_CHALET_VISUAL = (scale: number): VisualSpec => ({
  kind: 'procedural',
  preset: 'cabin',
  palette: ['#b5763c', '#a99e90', '#b9362b', '#26593b', '#f5f9fc'],
  scale,
  variant: 'village_grand_chalet',
  outline: true,
});

const VILLAGE_CHURCH_VISUAL = (scale: number): VisualSpec => ({
  kind: 'procedural',
  preset: 'cabin',
  palette: ['#c5b49b', '#7e7d7b', '#6f4224', '#f8d264', '#f5f9fc'],
  scale,
  variant: 'village_church',
  outline: true,
});

const FESTIVE_PINE_VISUAL = (scale: number): VisualSpec => ({
  kind: 'procedural',
  preset: 'pine',
  palette: ['#22543d', '#c93428', '#f6c945', '#f5f9fc'],
  scale,
  variant: 'festive_pine',
  outline: true,
});

function createBuildingSpec(
  archetype: BuildingArchetype,
  scale: number,
): {
  visual: VisualSpec;
  collider: LandmarkColliderSpec;
  clearanceRadius: number;
  footprintPad: number;
} {
  switch (archetype) {
    case 'folk_log':
      return {
        visual: FOLK_LOG_VISUAL(scale),
        collider: FOLK_LOG_COLLIDER,
        clearanceRadius: 4.8 * scale,
        footprintPad: 4.0,
      };
    case 'village_cottage':
      return {
        visual: VILLAGE_COTTAGE_VISUAL(scale),
        collider: VILLAGE_COTTAGE_COLLIDER,
        clearanceRadius: 5.1 * scale,
        footprintPad: 4.0,
      };
    case 'folk_aframe':
      return {
        visual: FOLK_AFRAME_VISUAL(scale),
        collider: FOLK_AFRAME_COLLIDER,
        clearanceRadius: 4.8 * scale,
        footprintPad: 4.0,
      };
    case 'village_timber_house':
      return {
        visual: VILLAGE_TIMBER_HOUSE_VISUAL(scale),
        collider: VILLAGE_TIMBER_HOUSE_COLLIDER,
        clearanceRadius: 5.0 * scale,
        footprintPad: 4.0,
      };
    case 'village_grand_chalet':
      return {
        visual: VILLAGE_GRAND_CHALET_VISUAL(scale),
        collider: VILLAGE_GRAND_CHALET_COLLIDER,
        clearanceRadius: 5.6 * scale,
        footprintPad: 4.35,
      };
    case 'village_church':
      return {
        visual: VILLAGE_CHURCH_VISUAL(scale),
        collider: VILLAGE_CHURCH_COLLIDER,
        clearanceRadius: 5.4 * scale,
        footprintPad: 4.1,
      };
  }
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/**
 * Evaluates the smooth V-funnel railing base lateral distance `|x|` from trail center:
 * closer in at the distant back of the village (`s = 111.5`, `|x| ~= 14.8 m`), flaring
 * smoothly outward toward nearer buildings (`s = 90 -> ~19.0 m`, `s = 15 -> ~24.1 m`)
 * so distant buildings sit inside and remain unoccluded, and easing back into the outer
 * Choice Gate stone plinth at `(s = 124.2, |x| = 24.7)`.
 */
function evalVFunnelRailAbsX(s: number, backInnerX: number): number {
  if (s >= 111.5) {
    const t = clamp((s - 111.5) / (124.2 - 111.5), 0, 1);
    const smooth = t * t * (3 - 2 * t);
    return lerp(backInnerX, 24.7, smooth);
  }
  const d = 111.5 - s;
  return backInnerX + 6.4 * (1 - Math.exp(-d / 26.0)) + 0.032 * d;
}

/**
 * Generates an organic Catmull-Rom V-funnel railing polyline hugging the full village extent
 * with subtle dual-sine S-wave meanders and smooth upstream wrap-out shoulder.
 */
function buildOrganicRailPolyline(
  side: -1 | 1,
  frontS: number,
  backInnerX: number,
  rng: SeededRng,
): GoalVillageRailPolyline {
  const endS = 124.2;
  const endAbsX = 24.7;
  const wrapStartS = Math.max(7.5, frontS - 5.5);
  const frontBaseAbsX = evalVFunnelRailAbsX(frontS, backInnerX);
  const wrapStartAbsX = frontBaseAbsX + 9.5;
  const meanderEndS = 114.5;

  const spanLen = Math.max(10, meanderEndS - frontS);
  const freq1 = rng.nextRange(1.75, 2.35);
  const freq2 = rng.nextRange(3.1, 3.9);
  const phase1 = rng.nextRange(0.25, Math.PI * 1.65);
  const phase2 = rng.nextRange(0, Math.PI * 2);
  const amp1 = rng.nextRange(1.15, 1.65);
  const amp2 = rng.nextRange(0.35, 0.65);

  const ctrlS: number[] = [
    wrapStartS,
    lerp(wrapStartS, frontS, 0.42),
    lerp(wrapStartS, frontS, 0.8),
    frontS,
  ];
  const ctrlAbsX: number[] = [
    wrapStartAbsX,
    lerp(wrapStartAbsX, frontBaseAbsX, 0.36),
    lerp(wrapStartAbsX, frontBaseAbsX, 0.8),
    frontBaseAbsX,
  ];

  const innerStops = clamp(Math.round(spanLen / 9), 4, 11);
  for (let i = 1; i <= innerStops; i++) {
    const u = i / innerStops;
    const s = lerp(frontS, meanderEndS, u);
    const envelope = Math.sin(u * Math.PI);
    const wave =
      (Math.sin(u * Math.PI * freq1 + phase1) * amp1 +
        Math.sin(u * Math.PI * freq2 + phase2) * amp2) *
      envelope;
    const absX = clamp(evalVFunnelRailAbsX(s, backInnerX) + wave, 11.0, 29.0);
    ctrlS.push(s);
    ctrlAbsX.push(absX);
  }

  // Smooth flare into outer Choice Gate stone plinth
  ctrlS.push(118.5, endS);
  ctrlAbsX.push(evalVFunnelRailAbsX(118.5, backInnerX), endAbsX);

  // Dense Catmull-Rom evaluation enforcing strictly increasing `s`
  const denseS: number[] = [];
  const denseX: number[] = [];
  const segCount = ctrlS.length - 1;
  const samplesPerSeg = 6;
  for (let i = 0; i < segCount; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = i;
    const i2 = i + 1;
    const i3 = Math.min(segCount, i + 2);
    for (let k = 0; k < samplesPerSeg; k++) {
      const t = k / samplesPerSeg;
      const rawS = catmullRom(ctrlS[i0]!, ctrlS[i1]!, ctrlS[i2]!, ctrlS[i3]!, t);
      const rawAbsX = catmullRom(ctrlAbsX[i0]!, ctrlAbsX[i1]!, ctrlAbsX[i2]!, ctrlAbsX[i3]!, t);
      const prevS = denseS.length > 0 ? denseS[denseS.length - 1]! : -Infinity;
      const safeS = denseS.length === 0 ? wrapStartS : Math.max(prevS + 0.15, rawS);
      const clampedAbs =
        i === 0 && k === 0
          ? wrapStartAbsX
          : safeS <= frontS
            ? clamp(rawAbsX, 11.0, wrapStartAbsX + 1.5)
            : clamp(rawAbsX, 11.0, 29.0);
      denseS.push(safeS);
      denseX.push(side * clampedAbs);
    }
  }
  denseS.push(Math.max(denseS[denseS.length - 1]! + 0.15, endS));
  denseX.push(side * endAbsX);

  // Resample onto uniform ~3.8 m polyline chords preserving exact endpoints and strict `s` monotonicity
  const targetChordM = 3.8;
  const outS: number[] = [denseS[0]!];
  const outX: number[] = [denseX[0]!];
  let accum = 0;
  for (let i = 1; i < denseS.length - 1; i++) {
    const prevS = denseS[i - 1]!;
    const prevX = denseX[i - 1]!;
    const curS = denseS[i]!;
    const curX = denseX[i]!;
    accum += Math.hypot(curS - prevS, curX - prevX);
    if (accum >= targetChordM && curS > outS[outS.length - 1]! + 0.25) {
      outS.push(curS);
      outX.push(curX);
      accum = 0;
    }
  }
  const lastRawS = denseS[denseS.length - 1]!;
  const lastRawX = denseX[denseX.length - 1]!;
  if (lastRawS - outS[outS.length - 1]! < 1.2 && outS.length > 2) {
    outS.pop();
    outX.pop();
  }
  outS.push(Math.max(outS[outS.length - 1]! + 0.25, lastRawS));
  outX.push(lastRawX);

  return { side, s: outS, x: outX };
}

const OBB_PERIMETER_OFFSETS: readonly (readonly [number, number])[] = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

/**
 * Returns the worst horizontal deficit (meters) by which any perimeter point of a rotated
 * box collider violates `minMarginM` behind the curved organic railing polyline.
 * Matches `LayoutEngine.registerLandmarkCollider` local-to-trail transform (`Δs = -ΔZ`).
 */
function computeBoxRailDeficitM(
  s: number,
  x: number,
  yawRad: number,
  scale: number,
  collider: LandmarkColliderSpec,
  rail: GoalVillageRailPolyline,
  minMarginM: number,
  scratchSample: GoalVillageRailSampleOut,
): number {
  if (rail.s.length < 2) return Infinity;
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);
  const offX = collider.offsetX ?? 0;
  const offZ = collider.offsetZ ?? 0;
  const railStartS = rail.s[0]!;
  const railStartAbsX = Math.abs(rail.x[0]!);
  let maxDeficit = -Infinity;

  for (let i = 0; i < OBB_PERIMETER_OFFSETS.length; i++) {
    const [sx, sz] = OBB_PERIMETER_OFFSETS[i]!;
    const lx = (offX + sx * collider.halfWidth) * scale;
    const lz = (offZ + sz * collider.halfDepth) * scale;
    const cornerX = x + lx * cosY + lz * sinY;
    const cornerS = s + lx * sinY - lz * cosY;

    if (cornerS > 122.0) return Infinity;
    if (cornerS < railStartS) {
      if (rail.side * cornerX < railStartAbsX + minMarginM) return Infinity;
      continue;
    }

    sampleGoalVillageRailSide(rail, cornerS, scratchSample);
    if (!scratchSample.active) return Infinity;
    const deficit = minMarginM - rail.side * (cornerX - scratchSample.x);
    if (deficit > maxDeficit) maxDeficit = deficit;
  }

  return maxDeficit;
}

function isClearOfFootprints(
  s: number,
  x: number,
  minPad: number,
  footprints: readonly PlacedFootprint[],
): boolean {
  for (let i = 0; i < footprints.length; i++) {
    const fp = footprints[i]!;
    const dist = Math.hypot(s - fp.s, x - fp.x);
    if (dist < fp.radius + minPad) return false;
  }
  return true;
}

function pickHouseArchetype(
  rng: SeededRng,
  lvl: number,
  disallowAFrame: boolean,
  recentSide: readonly BuildingArchetype[],
  usedCounts: Record<BuildingArchetype, number>,
): HouseArchetype {
  const last = recentSide[recentSide.length - 1];
  const tAll = clamp((lvl - 1) / 11, 0, 1);
  const t3 = clamp((lvl - 3) / 9, 0, 1);
  const t6 = clamp((lvl - 6) / 6, 0, 1);

  const weights: Array<{ type: HouseArchetype; w: number }> = [
    { type: 'folk_log', w: lerp(2.4, 0.55, tAll) },
    { type: 'village_cottage', w: lerp(1.3, 0.3, tAll) },
    { type: 'folk_aframe', w: disallowAFrame || last === 'folk_aframe' ? 0 : lerp(0.75, 0.15, tAll) },
    { type: 'village_timber_house', w: lvl >= 3 ? lerp(1.55, 2.7, t3) : 0 },
    { type: 'village_grand_chalet', w: lvl >= 6 ? lerp(1.35, 3.8, t6) : 0 },
  ];

  for (const item of weights) {
    if (usedCounts[item.type] >= POOL_CAP_BY_ARCHETYPE[item.type]) {
      item.w = 0;
    } else if (item.type === last) {
      item.w *= 0.25;
    }
  }

  const total = weights.reduce((sum, item) => sum + item.w, 0);
  if (total <= 0) {
    if (usedCounts.folk_log < POOL_CAP_BY_ARCHETYPE.folk_log) return 'folk_log';
    if (usedCounts.village_timber_house < POOL_CAP_BY_ARCHETYPE.village_timber_house && lvl >= 3) {
      return 'village_timber_house';
    }
    return 'village_cottage';
  }
  let r = rng.next() * total;
  for (const item of weights) {
    r -= item.w;
    if (r <= 0) return item.type;
  }
  return 'folk_log';
}

/**
 * Generates a deterministic, chapter-scaling Alpine Village hamlet working strictly back-to-front
 * with a non-occluding V-funnel layout (distant buildings closer in, nearer buildings further
 * apart). Zero pole lanterns and zero sleigh/cargo-shed landmarks. Introduces House #2
 * (`village_timber_house`) at Ch 3, the Alpine Stone Church (`village_church`, <= 1/side) at
 * Ch 4, and the Grand 2-Story Chalet (`village_grand_chalet`) at Ch 6, scaling rapidly to fill
 * almost the entire Goal Stage by Ch 12.
 */
export function generateGoalVillageLayout(
  levelNumber: number,
  seed: number,
): GoalVillageLayout {
  const lvl = clamp(Number.isFinite(levelNumber) ? Math.round(levelNumber) : 1, 1, 12);
  const idx = lvl - 1;
  const rng = new SeededRng((Math.imul(seed | 0, 1) ^ Math.imul(lvl, 0x9e3779b1)) >>> 0);

  const frontPerSide = FRONT_BUILDINGS_PER_SIDE[idx]!;
  const outerTotal = OUTER_BUILDINGS_TOTAL[idx]!;

  const backS = 111.0;
  const slotStepS = 10.4;
  const spanStart = Math.max(15.5, backS - (frontPerSide - 1) * slotStepS);
  const frontS = clamp(spanStart - 3.0 + rng.nextRange(-0.8, 0.8), 12.5, 89.0);
  const leftBackInnerX = 14.8 + rng.nextRange(-0.4, 0.4);
  const rightBackInnerX = 14.8 + rng.nextRange(-0.4, 0.4);

  const leftRail = buildOrganicRailPolyline(-1, frontS, leftBackInnerX, rng);
  const rightRail = buildOrganicRailPolyline(1, frontS, rightBackInnerX, rng);
  const railSample = createGoalVillageRailSampleOut();
  const obbRailScratch = createGoalVillageRailSampleOut();

  const landmarks: GoalVillageLandmarkPlacement[] = [];
  const spectators: GoalSpectatorSpec[] = [];
  const buildingFootprints: PlacedFootprint[] = [];
  const allPropFootprints: PlacedFootprint[] = [];

  // Track archetype counts to guarantee pool headroom and church cap (<= 1 per side!)
  const usedCounts: Record<BuildingArchetype, number> = {
    folk_log: 0,
    village_cottage: 0,
    folk_aframe: 0,
    village_timber_house: 0,
    village_grand_chalet: 0,
    village_church: 0,
  };
  const churchCountBySide: Record<-1 | 1, number> = { [-1]: 0, 1: 0 };

  // 1. Pre-plan front-row archetypes cleanly so churches & unlock debuts are guaranteed
  const plannedFront: Record<-1 | 1, BuildingArchetype[]> = { [-1]: [], 1: [] };
  const primaryChurchSide: -1 | 1 = rng.next() < 0.5 ? -1 : 1;
  const addSecondChurch = lvl >= 8 && rng.next() < (lvl >= 10 ? 0.85 : 0.5);

  for (const side of [-1, 1] as const) {
    const recent: BuildingArchetype[] = [];
    for (let k = 0; k < frontPerSide; k++) {
      const isPrimaryChurchSlot = lvl >= 4 && side === primaryChurchSide && k === 1 && frontPerSide >= 2;
      const isSecondaryChurchSlot =
        addSecondChurch && side === -primaryChurchSide && k === 2 && frontPerSide >= 3;
      if ((isPrimaryChurchSlot || isSecondaryChurchSlot) && churchCountBySide[side] < 1) {
        plannedFront[side].push('village_church');
        recent.push('village_church');
        churchCountBySide[side]++;
        usedCounts.village_church++;
      } else {
        const picked = pickHouseArchetype(rng, lvl, k === frontPerSide - 1 && frontPerSide >= 2, recent, usedCounts);
        plannedFront[side].push(picked);
        recent.push(picked);
        usedCounts[picked]++;
      }
    }
  }

  // Guarantee House #2 (`village_timber_house`) debut visibility on Ch 3+ in front k in [0..2]
  const hasFrontType = (target: BuildingArchetype): boolean => {
    for (const side of [-1, 1] as const) {
      for (let k = 0; k < Math.min(3, plannedFront[side].length); k++) {
        if (plannedFront[side][k] === target) return true;
      }
    }
    return false;
  };
  const forceFrontUnlock = (target: HouseArchetype, protectType?: HouseArchetype): void => {
    for (const side of [-1, 1] as const) {
      for (let k = 0; k < Math.min(3, plannedFront[side].length); k++) {
        const existing = plannedFront[side][k]!;
        if (existing === 'village_church' || existing === protectType) continue;
        usedCounts[existing]--;
        plannedFront[side][k] = target;
        usedCounts[target]++;
        return;
      }
    }
  };
  if (lvl >= 3 && !hasFrontType('village_timber_house')) {
    forceFrontUnlock('village_timber_house');
  }
  if (lvl >= 6 && !hasFrontType('village_grand_chalet')) {
    forceFrontUnlock('village_grand_chalet', 'village_timber_house');
  }

  // 2. Place front-row buildings strictly BACK-TO-FRONT with monotonic V-funnel non-occlusion
  const placedBuildings: Array<{ s: number; x: number; side: -1 | 1; archetype: BuildingArchetype }> = [];
  const recentBySide: Record<-1 | 1, BuildingArchetype[]> = { [-1]: [], 1: [] };

  for (const side of [-1, 1] as const) {
    const rail = side === -1 ? leftRail : rightRail;
    let prevFrontAbsX = -Infinity;
    let prevFrontRay = -Infinity;

    for (let k = 0; k < frontPerSide; k++) {
      const archetype = plannedFront[side][k]!;
      const scale =
        archetype === 'village_church'
          ? clamp(rng.nextRange(0.96, 1.04), 0.94, 1.05)
          : archetype === 'village_grand_chalet'
            ? clamp(rng.nextRange(0.94, 1.05), 0.92, 1.06)
            : clamp(rng.nextRange(0.9, 1.04), 0.88, 1.05);
      const spec = createBuildingSpec(archetype, scale);
      const faceInwardYaw = side >= 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
      const towardCamAngle = side >= 0 ? 0.36 : -0.36;
      const yawPolicy = faceInwardYaw + towardCamAngle + rng.nextRange(-0.1, 0.1);

      const baseSlotS = backS - k * slotStepS;
      const targetLatBias = lerp(4.7, 5.9, clamp(k / 3, 0, 1));
      let chosenS = NaN;
      let chosenX = NaN;

      for (let attempt = 0; attempt < 16; attempt++) {
        const sJitter = attempt === 0 ? rng.nextRange(-0.7, 0.7) : rng.nextRange(-2.0, 1.8);
        const tryS = clamp(baseSlotS + sJitter, Math.max(frontS + 2.0, 13.0), 112.5);
        sampleGoalVillageRailSide(rail, tryS, railSample);
        const railAbs = railSample.active ? Math.abs(railSample.x) : evalVFunnelRailAbsX(tryS, 14.8);
        const minFunnelAbsX =
          Number.isFinite(prevFrontAbsX) ? prevFrontAbsX + 0.5 : railAbs + targetLatBias;
        const minRayAbsX =
          tryS >= 72.0 && Number.isFinite(prevFrontRay)
            ? (prevFrontRay + 0.075) * Math.max(8, tryS - RESTING_CAMERA_S)
            : 0;
        const baseAbsX = Math.max(
          railAbs + targetLatBias + (attempt < 6 ? attempt * 0.75 : (attempt - 4) * 1.4),
          minFunnelAbsX,
          minRayAbsX,
        );
        let tryX = side * clamp(baseAbsX, 17.5, 44.0);

        const deficit = computeBoxRailDeficitM(
          tryS,
          tryX,
          yawPolicy,
          scale,
          spec.collider,
          rail,
          0.75,
          obbRailScratch,
        );
        if (!Number.isFinite(deficit)) continue;
        if (deficit > 0) {
          tryX = side * clamp(Math.abs(tryX) + deficit + 0.05, 17.5, 44.0);
          if (
            computeBoxRailDeficitM(
              tryS,
              tryX,
              yawPolicy,
              scale,
              spec.collider,
              rail,
              0.75,
              obbRailScratch,
            ) > 0.01
          ) {
            continue;
          }
        }

        if (Number.isFinite(prevFrontAbsX) && Math.abs(tryX) < prevFrontAbsX + 0.45) continue;
        if (
          tryS >= 72.0 &&
          Number.isFinite(prevFrontRay) &&
          Math.abs(tryX) / Math.max(8, tryS - RESTING_CAMERA_S) < prevFrontRay + 0.065
        ) {
          continue;
        }
        if (!isClearOfFootprints(tryS, tryX, spec.footprintPad, buildingFootprints)) continue;

        chosenS = tryS;
        chosenX = tryX;
        break;
      }

      if (!Number.isFinite(chosenS)) {
        // Fallback: step gently outward while keeping monotonic V-funnel & OBB clearance
        for (let outerAttempt = 0; outerAttempt < 10; outerAttempt++) {
          const tryS = clamp(baseSlotS - outerAttempt * 0.8, Math.max(frontS + 2.0, 13.0), 112.5);
          sampleGoalVillageRailSide(rail, tryS, railSample);
          const railAbs = railSample.active ? Math.abs(railSample.x) : evalVFunnelRailAbsX(tryS, 14.8);
          const minFunnelAbsX = Number.isFinite(prevFrontAbsX) ? prevFrontAbsX + 0.55 : railAbs + 5.5;
          const minRayAbsX =
            tryS >= 72.0 && Number.isFinite(prevFrontRay)
              ? (prevFrontRay + 0.07) * Math.max(8, tryS - RESTING_CAMERA_S)
              : 0;
          let tryX = side * clamp(Math.max(railAbs + 6.5 + outerAttempt * 1.4, minFunnelAbsX, minRayAbsX), 18.0, 46.5);
          const deficit = computeBoxRailDeficitM(
            tryS,
            tryX,
            yawPolicy,
            scale,
            spec.collider,
            rail,
            0.75,
            obbRailScratch,
          );
          if (!Number.isFinite(deficit)) continue;
          if (deficit > 0) {
            tryX = side * clamp(Math.abs(tryX) + deficit + 0.05, 18.0, 46.5);
            if (
              computeBoxRailDeficitM(
                tryS,
                tryX,
                yawPolicy,
                scale,
                spec.collider,
                rail,
                0.75,
                obbRailScratch,
              ) > 0.01
            ) {
              continue;
            }
          }
          if (!isClearOfFootprints(tryS, tryX, spec.footprintPad - 0.15, buildingFootprints)) continue;
          chosenS = tryS;
          chosenX = tryX;
          break;
        }
      }

      if (!Number.isFinite(chosenS)) {
        usedCounts[archetype]--;
        if (archetype === 'village_church') churchCountBySide[side]--;
        continue;
      }

      prevFrontAbsX = Math.abs(chosenX);
      if (chosenS >= 72.0) {
        prevFrontRay = Math.abs(chosenX) / Math.max(8, chosenS - RESTING_CAMERA_S);
      }

      recentBySide[side].push(archetype);
      landmarks.push({
        id: `building_${side === -1 ? 'L' : 'R'}_${k}`,
        s: chosenS,
        x: chosenX,
        yawPolicy,
        clearanceRadius: spec.clearanceRadius,
        visual: spec.visual,
        collider: spec.collider,
      });
      const fp: PlacedFootprint = { s: chosenS, x: chosenX, radius: 3.9 * scale };
      buildingFootprints.push(fp);
      allPropFootprints.push(fp);
      placedBuildings.push({ s: chosenS, x: chosenX, side, archetype });
    }
  }

  // 3. Outer terraced hillside buildings (Ch 2-12), marching back-to-forward across entire stage
  const outerMinS = Math.max(20.0, spanStart + 2.0);
  const outerRowCount = Math.max(10, Math.ceil((outerTotal + 6) / 2));
  const outerCandidates: Array<{ side: -1 | 1; s: number }> = [];
  for (let row = 0; row < outerRowCount; row++) {
    const u = outerRowCount <= 1 ? 0 : row / (outerRowCount - 1);
    const baseS = lerp(111.5, outerMinS, u);
    outerCandidates.push({ side: row % 2 === 0 ? -1 : 1, s: baseS });
    outerCandidates.push({ side: row % 2 === 0 ? 1 : -1, s: Math.max(outerMinS, baseS - 2.2) });
  }

  const outerSOffsets = [0, -2.0, 2.0, -3.5] as const;
  let outerPlaced = 0;
  for (let i = 0; i < outerCandidates.length && outerPlaced < outerTotal; i++) {
    const cand = outerCandidates[i]!;
    const rail = cand.side === -1 ? leftRail : rightRail;
    const targetS = clamp(cand.s + rng.nextRange(-2.0, 2.0), outerMinS, 112.0);
    sampleGoalVillageRailSide(rail, targetS, railSample);
    const railAbs = railSample.active ? Math.abs(railSample.x) : evalVFunnelRailAbsX(targetS, 14.8);

    const archetype = pickHouseArchetype(rng, lvl, false, recentBySide[cand.side], usedCounts);
    const scale =
      archetype === 'village_grand_chalet'
        ? clamp(rng.nextRange(0.9, 1.02), 0.88, 1.03)
        : clamp(rng.nextRange(0.88, 1.01), 0.86, 1.02);
    const spec = createBuildingSpec(archetype, scale);
    const faceInwardYaw = cand.side >= 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
    const towardCamAngle = cand.side >= 0 ? 0.4 : -0.4;
    const yawPolicy = faceInwardYaw + towardCamAngle + rng.nextRange(-0.14, 0.14);

    for (let attempt = 0; attempt < 12; attempt++) {
      let bx =
        cand.side *
        clamp(railAbs + 11.8 + rng.nextRange(-0.4, 2.6) + attempt * 2.1, 29.5, 50.0);
      const tryS = clamp(targetS + outerSOffsets[attempt % 4]!, outerMinS, 113.0);
      const deficit = computeBoxRailDeficitM(
        tryS,
        bx,
        yawPolicy,
        scale,
        spec.collider,
        rail,
        0.75,
        obbRailScratch,
      );
      if (!Number.isFinite(deficit)) continue;
      if (deficit > 0) {
        bx = cand.side * clamp(Math.abs(bx) + deficit + 0.05, 29.5, 52.0);
        if (
          computeBoxRailDeficitM(
            tryS,
            bx,
            yawPolicy,
            scale,
            spec.collider,
            rail,
            0.75,
            obbRailScratch,
          ) > 0.01
        ) {
          continue;
        }
      }
      if (!isClearOfFootprints(tryS, bx, 3.9, buildingFootprints)) continue;

      recentBySide[cand.side].push(archetype);
      usedCounts[archetype]++;
      landmarks.push({
        id: `building_outer_${outerPlaced}`,
        s: tryS,
        x: bx,
        yawPolicy,
        clearanceRadius: spec.clearanceRadius,
        visual: spec.visual,
        collider: spec.collider,
      });
      const fp: PlacedFootprint = { s: tryS, x: bx, radius: 3.9 * scale };
      buildingFootprints.push(fp);
      allPropFootprints.push(fp);
      placedBuildings.push({ s: tryS, x: bx, side: cand.side, archetype });
      outerPlaced++;
      break;
    }
  }

  const buildingCount = placedBuildings.length;

  // 4. Mailboxes & firewood piles tucked beside front-row buildings (zero pole lanterns!)
  const propPairs = clamp(Math.ceil(buildingCount / 6), 1, 4);
  let mailboxesPlaced = 0;
  let firewoodPlaced = 0;
  for (let i = 0; i < placedBuildings.length && (mailboxesPlaced < propPairs || firewoodPlaced < propPairs); i++) {
    const b = placedBuildings[i]!;
    if (mailboxesPlaced < propPairs && b.side === -1) {
      const ms = clamp(b.s + rng.nextRange(-2.4, 2.4), frontS + 2.0, 118.0);
      sampleGoalVillageRailSide(leftRail, ms, railSample);
      if (railSample.active) {
        const mx = railSample.x - rng.nextRange(1.4, 2.3);
        if (isClearOfFootprints(ms, mx, 1.4, allPropFootprints)) {
          landmarks.push({
            id: `mailbox_${mailboxesPlaced}`,
            s: ms,
            x: mx,
            yawPolicy: 0.35 + rng.nextRange(-0.2, 0.2),
            clearanceRadius: 1.1,
            visual: {
              kind: 'procedural',
              preset: 'prop',
              palette: ['#b83227', '#f5f9fc', '#6b3e1b'],
              scale: 1.0,
              variant: 'village_mailbox',
              outline: true,
            },
          });
          allPropFootprints.push({ s: ms, x: mx, radius: 1.3 });
          mailboxesPlaced++;
        }
      }
    }
    if (firewoodPlaced < propPairs) {
      const fs = clamp(b.s + (rng.next() < 0.5 ? -3.4 : 3.4), frontS + 2.0, 118.0);
      const rail = b.side === -1 ? leftRail : rightRail;
      sampleGoalVillageRailSide(rail, fs, railSample);
      if (railSample.active) {
        const fx = b.x + b.side * rng.nextRange(-1.8, 1.4);
        if (Math.abs(fx) > Math.abs(railSample.x) + 1.8 && isClearOfFootprints(fs, fx, 1.6, allPropFootprints)) {
          landmarks.push({
            id: `firewood_${firewoodPlaced}`,
            s: fs,
            x: fx,
            yawPolicy: rng.nextRange(-0.4, 0.4),
            clearanceRadius: 1.5,
            visual: {
              kind: 'procedural',
              preset: 'prop',
              palette: ['#9a6230', '#e6caa0', '#f5f9fc'],
              scale: 1.0,
              variant: 'firewood_pile',
              outline: true,
            },
          });
          allPropFootprints.push({ s: fs, x: fx, radius: 1.5 });
          firewoodPlaced++;
        }
      }
    }
  }

  // 5. Tall festive decorated pines framing behind & between buildings (capped <= 4/side)
  const targetPinesPerSide = lvl <= 2 ? 2 : lvl <= 6 ? 3 : 4;
  for (const side of [-1, 1] as const) {
    const rail = side === -1 ? leftRail : rightRail;
    const minS = Math.max(rail.s[0]! + 2.0, frontS + 1.5);
    let pinesPlaced = 0;
    for (let attempt = 0; attempt < targetPinesPerSide * 8 && pinesPlaced < targetPinesPerSide; attempt++) {
      const u = targetPinesPerSide <= 1 ? 0.5 : pinesPlaced / (targetPinesPerSide - 1);
      const s = clamp(lerp(116.5, minS, u) + rng.nextRange(-4.0, 4.0), minS, 118.5);
      sampleGoalVillageRailSide(rail, s, railSample);
      if (!railSample.active) continue;
      const railAbs = Math.abs(railSample.x);
      const px = side * clamp(Math.max(railAbs + 3.5, railAbs + 9.4 + rng.nextRange(0.5, 13.5)), 24.0, 48.0);
      if (Math.abs(px) < railAbs + 3.5) continue;
      if (!isClearOfFootprints(s, px, 2.3, allPropFootprints)) continue;
      landmarks.push({
        id: `festive_pine_${side === -1 ? 'L' : 'R'}_${pinesPlaced}`,
        s,
        x: px,
        yawPolicy: rng.nextRange(-Math.PI, Math.PI),
        clearanceRadius: 2.2,
        visual: FESTIVE_PINE_VISUAL(rng.nextRange(1.2, 1.38)),
      });
      allPropFootprints.push({ s, x: px, radius: 2.3 });
      pinesPlaced++;
    }
  }

  // 6. Cheering children proportional to village size (~78% behind railings, ~22% in front)
  const totalChildren = clamp(Math.round(buildingCount * 1.45), 6, 52);
  const frontChildrenTarget = Math.max(1, Math.round(totalChildren * 0.22));
  const behindChildrenTarget = totalChildren - frontChildrenTarget;
  const childFootprints: PlacedFootprint[] = [];
  const plazaMinS = Math.max(frontS + 2.0, 66.0);

  // 6a. Behind-railing spectators (~60% in resting/plaza half, ~40% welcoming along approach avenue)
  let behindPlaced = 0;
  for (let slot = 0; slot < behindChildrenTarget; slot++) {
    const preferredSide: -1 | 1 = (slot & 1) === 0 ? 1 : -1;
    const inPlazaHalf = slot < Math.ceil(behindChildrenTarget * 0.6) || frontS + 2.0 >= 66.0;
    let placed = false;

    for (let attempt = 0; attempt < 20 && !placed; attempt++) {
      const side: -1 | 1 = attempt < 10 ? preferredSide : (preferredSide * -1) as -1 | 1;
      const rail = side === -1 ? leftRail : rightRail;
      const sMin = inPlazaHalf ? plazaMinS : frontS + 2.0;
      const sMax = inPlazaHalf ? 117.5 : Math.max(frontS + 4.0, 68.0);
      const s =
        attempt < 12
          ? rng.nextRange(sMin, Math.max(sMin + 1.0, sMax))
          : rng.nextRange(frontS + 2.0, 117.5);
      sampleGoalVillageRailSide(rail, s, railSample);
      if (!railSample.active) continue;
      const cx = railSample.x + side * rng.nextRange(1.75, 4.0);
      if (!isClearOfFootprints(s, cx, 1.15, buildingFootprints)) continue;
      if (!isClearOfFootprints(s, cx, 0.55, allPropFootprints)) continue;
      if (!isClearOfFootprints(s, cx, 0.0, childFootprints)) continue;
      spectators.push({
        s,
        x: cx,
        variant: SPECTATOR_VARIANTS[(behindPlaced + lvl) % SPECTATOR_VARIANTS.length]!,
        scale: rng.nextRange(0.82, 0.9),
        flipX: rng.next() < 0.5,
        phaseOffset: rng.nextRange(0, 4.2),
      });
      childFootprints.push({ s, x: cx, radius: 1.35 });
      behindPlaced++;
      placed = true;
    }
  }

  // 6b. Front-of-railing cheering clusters (clear of center ski path and railings)
  let frontPlaced = 0;
  for (let attempt = 0; attempt < frontChildrenTarget * 18 && frontPlaced < frontChildrenTarget; attempt++) {
    const side: -1 | 1 = (attempt & 1) === 0 ? 1 : -1;
    const rail = side === -1 ? leftRail : rightRail;
    const s = rng.nextRange(Math.max(frontS + 2.0, 60.0), 112.0);
    sampleGoalVillageRailSide(rail, s, railSample);
    if (!railSample.active) continue;
    const cx = railSample.x - side * rng.nextRange(1.2, 1.85);
    if (Math.abs(cx) < 8.5) continue;
    if (!isClearOfFootprints(s, cx, 0.0, childFootprints)) continue;
    spectators.push({
      s,
      x: cx,
      variant: SPECTATOR_VARIANTS[(frontPlaced + 2) % SPECTATOR_VARIANTS.length]!,
      scale: rng.nextRange(0.9, 0.98),
      flipX: rng.next() < 0.5,
      phaseOffset: rng.nextRange(0, 4.2),
    });
    childFootprints.push({ s, x: cx, radius: 1.35 });
    frontPlaced++;
  }

  return {
    levelNumber: lvl,
    seed,
    buildingCount,
    leftRail,
    rightRail,
    landmarks,
    spectators,
  };
}

/**
 * Default deterministic Chapter 2 layout preserved for legacy static exports and unit tests.
 */
const DEFAULT_CH2_LAYOUT: GoalVillageLayout = generateGoalVillageLayout(2, 1337);

export const ALPINE_VILLAGE_LANDMARKS: readonly GoalVillageLandmarkPlacement[] =
  DEFAULT_CH2_LAYOUT.landmarks;

export const ALPINE_VILLAGE_SPECTATORS: readonly GoalSpectatorSpec[] =
  DEFAULT_CH2_LAYOUT.spectators;

const _legacyRailScratch = createGoalVillageRailSampleOut();

export function computeGoalVillageFenceHalfWidth(s: number): number {
  const left = sampleGoalVillageRailSide(DEFAULT_CH2_LAYOUT.leftRail, s, _legacyRailScratch);
  if (left.active) return Math.abs(left.x);
  if (!Number.isFinite(s) || s <= 60) return 22.5;
  return 24.7;
}

export function computeGoalVillageFenceSlope(s: number): number {
  const left = sampleGoalVillageRailSide(DEFAULT_CH2_LAYOUT.leftRail, s, _legacyRailScratch);
  if (left.active) return -left.slopeDxDs;
  return 0;
}
