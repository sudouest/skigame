import { CAMPAIGN_LEVEL_COUNT } from '../content/campaignLevels';
import { getSkierDef } from '../content/characters';
import { GOLDEN_GLOW_TUNING } from '../content/gameplayTuning';
import { getPresentDef } from '../content/presents';
import { getStageDef } from '../content/stages';
import { isPacingExperimentMode, type PacingExperimentMode } from '../content/types';
import type { GameMode, TrailBranchSlot, TrailForkMode } from './terrainContracts';

export const RUN_CHECKPOINT_SCHEMA_VERSION = 1;
const MAX_CHECKPOINT_CARRIED_PRESENTS = 16;
const MAX_CHECKPOINT_BRANCH_STEPS = 2048;
const MAX_CHECKPOINT_COUNTED_SEGMENTS = 256;

export type RunCheckpointKind = 'chapter_start' | 'endless_start' | 'fork' | 'goal_stage';

export interface RunCheckpointCarriedPresent {
  readonly defId: string;
  readonly points: number;
  readonly timeSec: number;
  readonly glowing: boolean;
}

export interface RunCheckpointWorldRecipe {
  readonly baseSeed: number | string;
  readonly runSeed: number | string;
  readonly rootStartStageId: string;
  readonly rootGameMode: GameMode;
  readonly rootCampaignLevel: number;
  readonly rootAttemptNumber: number;
  readonly rootStartWithLevelEntry: boolean;
  readonly rootProgressiveDifficulty: boolean;
  readonly forkMode: TrailForkMode;
  readonly pacingMode: PacingExperimentMode;
  readonly branchSteps: readonly TrailBranchSlot[];
  readonly prevParentEndDeliveryGapM: number | null;
}

export interface RunCheckpointCampaignState {
  readonly active: boolean;
  readonly levelNumber: number;
  readonly attemptNumber: number;
  readonly inGoalStage: boolean;
  readonly campaignCompleted: boolean;
  readonly endlessUnlockedFromFinale: boolean;
  readonly snapshotScore: number;
  readonly snapshotDeliveredTotal: number;
  readonly snapshotGoldenPickupsTotal: number;
  readonly levelMaxScore: number;
  readonly countedMaxScoreSegmentIds: readonly number[];
  readonly levelDistanceM: number;
  readonly levelElapsedSec: number;
  readonly goalStageElapsedSec: number;
  readonly goalStageSeed: number;
  readonly goalTimeRemainingSec: number;
}

export interface RunCheckpoint {
  readonly schemaVersion: number;
  readonly kind: RunCheckpointKind;
  readonly sequence: number;
  readonly world: RunCheckpointWorldRecipe;
  readonly gameMode: GameMode;
  readonly skierId: string;
  readonly blizzardEnabled: boolean;
  readonly tickCount: number;
  readonly elapsedSec: number;
  readonly distanceM: number;
  readonly score: number;
  readonly deliveredTotal: number;
  readonly goldenPickupsTotal: number;
  readonly goldenGlowRemainingSec: number;
  readonly activeGoldenGlowMultiplier?: number;
  readonly carriedPresents: readonly RunCheckpointCarriedPresent[];
  readonly clockEnabled: boolean;
  readonly timeRemainingSec: number;
  readonly maxTimeSec: number;
  readonly sunsetProgress: number;
  readonly endlessDayCycleSec: number;
  readonly campaign: RunCheckpointCampaignState;
}

export interface MutableRunCheckpointCarriedPresent {
  defId: string;
  points: number;
  timeSec: number;
  glowing: boolean;
}

export interface MutableRunCheckpointWorldRecipe {
  baseSeed: number | string;
  runSeed: number | string;
  rootStartStageId: string;
  rootGameMode: GameMode;
  rootCampaignLevel: number;
  rootAttemptNumber: number;
  rootStartWithLevelEntry: boolean;
  rootProgressiveDifficulty: boolean;
  forkMode: TrailForkMode;
  pacingMode: PacingExperimentMode;
  readonly branchSteps: TrailBranchSlot[];
  prevParentEndDeliveryGapM: number | null;
}

export interface MutableRunCheckpointCampaignState {
  active: boolean;
  levelNumber: number;
  attemptNumber: number;
  inGoalStage: boolean;
  campaignCompleted: boolean;
  endlessUnlockedFromFinale: boolean;
  snapshotScore: number;
  snapshotDeliveredTotal: number;
  snapshotGoldenPickupsTotal: number;
  levelMaxScore: number;
  readonly countedMaxScoreSegmentIds: number[];
  levelDistanceM: number;
  levelElapsedSec: number;
  goalStageElapsedSec: number;
  goalStageSeed: number;
  goalTimeRemainingSec: number;
}

/**
 * Pre-allocated mutable checkpoint latch buffer used inside `SkiSimulation`
 * so checkpoint capture at runtime milestones performs zero heap allocations.
 */
export interface MutableRunCheckpoint {
  schemaVersion: number;
  kind: RunCheckpointKind;
  sequence: number;
  readonly world: MutableRunCheckpointWorldRecipe;
  gameMode: GameMode;
  skierId: string;
  blizzardEnabled: boolean;
  tickCount: number;
  elapsedSec: number;
  distanceM: number;
  score: number;
  deliveredTotal: number;
  goldenPickupsTotal: number;
  goldenGlowRemainingSec: number;
  activeGoldenGlowMultiplier: number;
  carriedCount: number;
  readonly carriedPresents: MutableRunCheckpointCarriedPresent[];
  clockEnabled: boolean;
  timeRemainingSec: number;
  maxTimeSec: number;
  sunsetProgress: number;
  endlessDayCycleSec: number;
  readonly campaign: MutableRunCheckpointCampaignState;
}

export function createMutableRunCheckpoint(
  maxCarryCapacity = MAX_CHECKPOINT_CARRIED_PRESENTS,
): MutableRunCheckpoint {
  const cap = Math.max(1, Math.min(MAX_CHECKPOINT_CARRIED_PRESENTS, Math.floor(maxCarryCapacity)));
  const carriedPresents: MutableRunCheckpointCarriedPresent[] = [];
  for (let i = 0; i < cap; i++) {
    carriedPresents.push({ defId: '', points: 0, timeSec: 0, glowing: false });
  }
  return {
    schemaVersion: RUN_CHECKPOINT_SCHEMA_VERSION,
    kind: 'chapter_start',
    sequence: 0,
    world: {
      baseSeed: 1337,
      runSeed: 1337,
      rootStartStageId: 'powder-bowl',
      rootGameMode: 'campaign',
      rootCampaignLevel: 1,
      rootAttemptNumber: 1,
      rootStartWithLevelEntry: true,
      rootProgressiveDifficulty: false,
      forkMode: 'normal',
      pacingMode: 'all',
      branchSteps: [],
      prevParentEndDeliveryGapM: null,
    },
    gameMode: 'campaign',
    skierId: 'skier_fox',
    blizzardEnabled: false,
    tickCount: 0,
    elapsedSec: 0,
    distanceM: 0,
    score: 0,
    deliveredTotal: 0,
    goldenPickupsTotal: 0,
    goldenGlowRemainingSec: 0,
    activeGoldenGlowMultiplier: 1,
    carriedCount: 0,
    carriedPresents,
    clockEnabled: true,
    timeRemainingSec: 0,
    maxTimeSec: 0,
    sunsetProgress: 0,
    endlessDayCycleSec: 0,
    campaign: {
      active: false,
      levelNumber: 0,
      attemptNumber: 0,
      inGoalStage: false,
      campaignCompleted: false,
      endlessUnlockedFromFinale: false,
      snapshotScore: 0,
      snapshotDeliveredTotal: 0,
      snapshotGoldenPickupsTotal: 0,
      levelMaxScore: 0,
      countedMaxScoreSegmentIds: [],
      levelDistanceM: 0,
      levelElapsedSec: 0,
      goalStageElapsedSec: 0,
      goalStageSeed: 0,
      goalTimeRemainingSec: 0,
    },
  };
}

export function cloneRunCheckpoint(src: Readonly<MutableRunCheckpoint>): RunCheckpoint {
  const carried: RunCheckpointCarriedPresent[] = [];
  const count = Math.max(0, Math.min(src.carriedCount, src.carriedPresents.length));
  for (let i = 0; i < count; i++) {
    const p = src.carriedPresents[i]!;
    carried.push({
      defId: p.defId,
      points: p.points,
      timeSec: p.timeSec,
      glowing: p.glowing,
    });
  }
  return {
    schemaVersion: src.schemaVersion,
    kind: src.kind,
    sequence: src.sequence,
    world: {
      baseSeed: src.world.baseSeed,
      runSeed: src.world.runSeed,
      rootStartStageId: src.world.rootStartStageId,
      rootGameMode: src.world.rootGameMode,
      rootCampaignLevel: src.world.rootCampaignLevel,
      rootAttemptNumber: src.world.rootAttemptNumber,
      rootStartWithLevelEntry: src.world.rootStartWithLevelEntry,
      rootProgressiveDifficulty: src.world.rootProgressiveDifficulty,
      forkMode: src.world.forkMode,
      pacingMode: src.world.pacingMode,
      branchSteps: src.world.branchSteps.slice(),
      prevParentEndDeliveryGapM: src.world.prevParentEndDeliveryGapM,
    },
    gameMode: src.gameMode,
    skierId: src.skierId,
    blizzardEnabled: src.blizzardEnabled,
    tickCount: src.tickCount,
    elapsedSec: src.elapsedSec,
    distanceM: src.distanceM,
    score: src.score,
    deliveredTotal: src.deliveredTotal,
    goldenPickupsTotal: src.goldenPickupsTotal,
    goldenGlowRemainingSec: src.goldenGlowRemainingSec,
    activeGoldenGlowMultiplier: src.activeGoldenGlowMultiplier,
    carriedPresents: carried,
    clockEnabled: src.clockEnabled,
    timeRemainingSec: src.timeRemainingSec,
    maxTimeSec: src.maxTimeSec,
    sunsetProgress: src.sunsetProgress,
    endlessDayCycleSec: src.endlessDayCycleSec,
    campaign: {
      active: src.campaign.active,
      levelNumber: src.campaign.levelNumber,
      attemptNumber: src.campaign.attemptNumber,
      inGoalStage: src.campaign.inGoalStage,
      campaignCompleted: src.campaign.campaignCompleted,
      endlessUnlockedFromFinale: src.campaign.endlessUnlockedFromFinale,
      snapshotScore: src.campaign.snapshotScore,
      snapshotDeliveredTotal: src.campaign.snapshotDeliveredTotal,
      snapshotGoldenPickupsTotal: src.campaign.snapshotGoldenPickupsTotal,
      levelMaxScore: src.campaign.levelMaxScore,
      countedMaxScoreSegmentIds: src.campaign.countedMaxScoreSegmentIds.slice(),
      levelDistanceM: src.campaign.levelDistanceM,
      levelElapsedSec: src.campaign.levelElapsedSec,
      goalStageElapsedSec: src.campaign.goalStageElapsedSec,
      goalStageSeed: src.campaign.goalStageSeed,
      goalTimeRemainingSec: src.campaign.goalTimeRemainingSec,
    },
  };
}

export function copyRunCheckpointToMutable(
  src: RunCheckpoint,
  dst: MutableRunCheckpoint,
): void {
  dst.schemaVersion = src.schemaVersion;
  dst.kind = src.kind;
  dst.sequence = src.sequence;

  dst.world.baseSeed = src.world.baseSeed;
  dst.world.runSeed = src.world.runSeed;
  dst.world.rootStartStageId = src.world.rootStartStageId;
  dst.world.rootGameMode = src.world.rootGameMode;
  dst.world.rootCampaignLevel = src.world.rootCampaignLevel;
  dst.world.rootAttemptNumber = src.world.rootAttemptNumber;
  dst.world.rootStartWithLevelEntry = src.world.rootStartWithLevelEntry;
  dst.world.rootProgressiveDifficulty = src.world.rootProgressiveDifficulty;
  dst.world.forkMode = src.world.forkMode;
  dst.world.pacingMode = src.world.pacingMode;
  dst.world.branchSteps.length = 0;
  for (let i = 0; i < src.world.branchSteps.length; i++) {
    dst.world.branchSteps.push(src.world.branchSteps[i]!);
  }
  dst.world.prevParentEndDeliveryGapM = src.world.prevParentEndDeliveryGapM;

  dst.gameMode = src.gameMode;
  dst.skierId = src.skierId;
  dst.blizzardEnabled = src.blizzardEnabled;
  dst.tickCount = src.tickCount;
  dst.elapsedSec = src.elapsedSec;
  dst.distanceM = src.distanceM;
  dst.score = src.score;
  dst.deliveredTotal = src.deliveredTotal;
  dst.goldenPickupsTotal = src.goldenPickupsTotal;
  dst.goldenGlowRemainingSec = src.goldenGlowRemainingSec;
  dst.activeGoldenGlowMultiplier =
    src.goldenGlowRemainingSec <= 0
      ? 1
      : src.activeGoldenGlowMultiplier !== undefined
        ? src.activeGoldenGlowMultiplier
        : GOLDEN_GLOW_TUNING.pointMultiplier;

  const carriedLen = Math.min(src.carriedPresents.length, dst.carriedPresents.length);
  dst.carriedCount = carriedLen;
  for (let i = 0; i < dst.carriedPresents.length; i++) {
    const slot = dst.carriedPresents[i]!;
    if (i < carriedLen) {
      const p = src.carriedPresents[i]!;
      slot.defId = p.defId;
      slot.points = p.points;
      slot.timeSec = p.timeSec;
      slot.glowing = p.glowing;
    } else {
      slot.defId = '';
      slot.points = 0;
      slot.timeSec = 0;
      slot.glowing = false;
    }
  }

  dst.clockEnabled = src.clockEnabled;
  dst.timeRemainingSec = src.timeRemainingSec;
  dst.maxTimeSec = src.maxTimeSec;
  dst.sunsetProgress = src.sunsetProgress;
  dst.endlessDayCycleSec = src.endlessDayCycleSec;

  dst.campaign.active = src.campaign.active;
  dst.campaign.levelNumber = src.campaign.levelNumber;
  dst.campaign.attemptNumber = src.campaign.attemptNumber;
  dst.campaign.inGoalStage = src.campaign.inGoalStage;
  dst.campaign.campaignCompleted = src.campaign.campaignCompleted;
  dst.campaign.endlessUnlockedFromFinale = src.campaign.endlessUnlockedFromFinale;
  dst.campaign.snapshotScore = src.campaign.snapshotScore;
  dst.campaign.snapshotDeliveredTotal = src.campaign.snapshotDeliveredTotal;
  dst.campaign.snapshotGoldenPickupsTotal = src.campaign.snapshotGoldenPickupsTotal;
  dst.campaign.levelMaxScore = src.campaign.levelMaxScore;
  dst.campaign.countedMaxScoreSegmentIds.length = 0;
  for (let i = 0; i < src.campaign.countedMaxScoreSegmentIds.length; i++) {
    dst.campaign.countedMaxScoreSegmentIds.push(src.campaign.countedMaxScoreSegmentIds[i]!);
  }
  dst.campaign.levelDistanceM = src.campaign.levelDistanceM;
  dst.campaign.levelElapsedSec = src.campaign.levelElapsedSec;
  dst.campaign.goalStageElapsedSec = src.campaign.goalStageElapsedSec;
  dst.campaign.goalStageSeed = src.campaign.goalStageSeed;
  dst.campaign.goalTimeRemainingSec = src.campaign.goalTimeRemainingSec;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isSeedValue(value: unknown): value is number | string {
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'string' && value.trim().length > 0;
}

function isGameMode(value: unknown): value is GameMode {
  return value === 'campaign' || value === 'endless' || value === 'sunset';
}

function isTrailForkMode(value: unknown): value is TrailForkMode {
  return value === 'normal' || value === 'lock' || value === 'tour';
}

function isTrailBranchSlot(value: unknown): value is TrailBranchSlot {
  return value === 'left' || value === 'center' || value === 'right';
}

function isCheckpointKind(value: unknown): value is RunCheckpointKind {
  return (
    value === 'chapter_start' ||
    value === 'endless_start' ||
    value === 'fork' ||
    value === 'goal_stage'
  );
}

function isValidCampaignLevel(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= CAMPAIGN_LEVEL_COUNT
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * Strictly validates and normalizes an untrusted checkpoint object (e.g. parsed JSON).
 * Returns `null` without throwing if schema version, references, or numeric bounds are invalid.
 */
export function validateRunCheckpoint(raw: unknown): RunCheckpoint | null {
  try {
    if (!isRecord(raw)) return null;
    if (raw.schemaVersion !== RUN_CHECKPOINT_SCHEMA_VERSION) return null;
    if (!isCheckpointKind(raw.kind)) return null;
    if (!isNonNegativeInteger(raw.sequence)) return null;
    if (!isGameMode(raw.gameMode)) return null;
    if (typeof raw.skierId !== 'string' || !getSkierDef(raw.skierId)) return null;
    if (typeof raw.blizzardEnabled !== 'boolean') return null;

    if (
      !isNonNegativeInteger(raw.tickCount) ||
      !isNonNegativeFinite(raw.elapsedSec) ||
      !isNonNegativeFinite(raw.distanceM) ||
      !isNonNegativeFinite(raw.score) ||
      !isNonNegativeInteger(raw.deliveredTotal) ||
      !isNonNegativeInteger(raw.goldenPickupsTotal) ||
      !isNonNegativeFinite(raw.goldenGlowRemainingSec) ||
      (raw.activeGoldenGlowMultiplier !== undefined &&
        (typeof raw.activeGoldenGlowMultiplier !== 'number' ||
          !Number.isFinite(raw.activeGoldenGlowMultiplier) ||
          raw.activeGoldenGlowMultiplier < 1 ||
          raw.activeGoldenGlowMultiplier > 5)) ||
      typeof raw.clockEnabled !== 'boolean' ||
      !isNonNegativeFinite(raw.timeRemainingSec) ||
      !isNonNegativeFinite(raw.maxTimeSec) ||
      !isNonNegativeFinite(raw.sunsetProgress) ||
      raw.sunsetProgress > 1.0001 ||
      !isNonNegativeFinite(raw.endlessDayCycleSec)
    ) {
      return null;
    }

    const worldRaw = raw.world;
    if (!isRecord(worldRaw)) return null;
    if (
      !isSeedValue(worldRaw.baseSeed) ||
      !isSeedValue(worldRaw.runSeed) ||
      typeof worldRaw.rootStartStageId !== 'string' ||
      !getStageDef(worldRaw.rootStartStageId) ||
      !isGameMode(worldRaw.rootGameMode) ||
      !isNonNegativeInteger(worldRaw.rootCampaignLevel) ||
      !isNonNegativeInteger(worldRaw.rootAttemptNumber) ||
      typeof worldRaw.rootStartWithLevelEntry !== 'boolean' ||
      typeof worldRaw.rootProgressiveDifficulty !== 'boolean' ||
      !isTrailForkMode(worldRaw.forkMode) ||
      !isPacingExperimentMode(worldRaw.pacingMode)
    ) {
      return null;
    }
    if (
      worldRaw.rootGameMode === 'campaign' &&
      (!isValidCampaignLevel(worldRaw.rootCampaignLevel) || worldRaw.rootAttemptNumber < 1)
    ) {
      return null;
    }
    if (worldRaw.rootGameMode !== 'campaign' && raw.gameMode !== worldRaw.rootGameMode) {
      return null;
    }
    if (
      raw.clockEnabled &&
      (raw.maxTimeSec <= 0 || raw.timeRemainingSec > raw.maxTimeSec)
    ) {
      return null;
    }

    if (
      worldRaw.prevParentEndDeliveryGapM !== null &&
      !isNonNegativeFinite(worldRaw.prevParentEndDeliveryGapM)
    ) {
      return null;
    }

    if (
      !Array.isArray(worldRaw.branchSteps) ||
      worldRaw.branchSteps.length > MAX_CHECKPOINT_BRANCH_STEPS
    ) {
      return null;
    }
    const branchSteps: TrailBranchSlot[] = [];
    for (let i = 0; i < worldRaw.branchSteps.length; i++) {
      const step = worldRaw.branchSteps[i];
      if (!isTrailBranchSlot(step)) return null;
      branchSteps.push(step);
    }

    if (
      !Array.isArray(raw.carriedPresents) ||
      raw.carriedPresents.length > MAX_CHECKPOINT_CARRIED_PRESENTS
    ) {
      return null;
    }
    const carriedPresents: RunCheckpointCarriedPresent[] = [];
    for (let i = 0; i < raw.carriedPresents.length; i++) {
      const item = raw.carriedPresents[i];
      if (!isRecord(item)) return null;
      if (
        typeof item.defId !== 'string' ||
        !getPresentDef(item.defId) ||
        !isNonNegativeInteger(item.points) ||
        !isNonNegativeInteger(item.timeSec) ||
        typeof item.glowing !== 'boolean'
      ) {
        return null;
      }
      carriedPresents.push({
        defId: item.defId,
        points: item.points,
        timeSec: item.timeSec,
        glowing: item.glowing,
      });
    }

    const campRaw = raw.campaign;
    if (!isRecord(campRaw)) return null;
    if (
      typeof campRaw.active !== 'boolean' ||
      !isNonNegativeInteger(campRaw.levelNumber) ||
      !isNonNegativeInteger(campRaw.attemptNumber) ||
      typeof campRaw.inGoalStage !== 'boolean' ||
      typeof campRaw.campaignCompleted !== 'boolean' ||
      typeof campRaw.endlessUnlockedFromFinale !== 'boolean' ||
      !isNonNegativeFinite(campRaw.snapshotScore) ||
      !isNonNegativeInteger(campRaw.snapshotDeliveredTotal) ||
      !isNonNegativeInteger(campRaw.snapshotGoldenPickupsTotal) ||
      !isNonNegativeFinite(campRaw.levelMaxScore) ||
      !isNonNegativeFinite(campRaw.levelDistanceM) ||
      !isNonNegativeFinite(campRaw.levelElapsedSec) ||
      !isNonNegativeFinite(campRaw.goalStageElapsedSec) ||
      !isNonNegativeInteger(campRaw.goalStageSeed) ||
      !isNonNegativeFinite(campRaw.goalTimeRemainingSec)
    ) {
      return null;
    }
    if (campRaw.goalStageSeed > 0xffffffff) {
      return null;
    }
    if (campRaw.active && !isValidCampaignLevel(campRaw.levelNumber)) {
      return null;
    }
    if (
      !Array.isArray(campRaw.countedMaxScoreSegmentIds) ||
      campRaw.countedMaxScoreSegmentIds.length > MAX_CHECKPOINT_COUNTED_SEGMENTS
    ) {
      return null;
    }
    const countedMaxScoreSegmentIds: number[] = [];
    for (let i = 0; i < campRaw.countedMaxScoreSegmentIds.length; i++) {
      const id = campRaw.countedMaxScoreSegmentIds[i];
      if (!isNonNegativeInteger(id)) return null;
      countedMaxScoreSegmentIds.push(id);
    }

    if (raw.kind === 'goal_stage' && (raw.gameMode !== 'campaign' || !campRaw.active || !campRaw.inGoalStage)) {
      return null;
    }
    if (raw.kind !== 'goal_stage' && campRaw.inGoalStage) {
      return null;
    }
    if (raw.gameMode === 'campaign') {
      if (!campRaw.active) return null;
      if (
        raw.score < campRaw.snapshotScore ||
        raw.deliveredTotal < campRaw.snapshotDeliveredTotal ||
        raw.goldenPickupsTotal < campRaw.snapshotGoldenPickupsTotal
      ) {
        return null;
      }
    } else if (campRaw.active || campRaw.inGoalStage) {
      return null;
    }
    if (raw.kind === 'chapter_start' && raw.gameMode !== 'campaign') {
      return null;
    }
    if (raw.kind === 'endless_start' && raw.gameMode === 'campaign') {
      return null;
    }

    return {
      schemaVersion: RUN_CHECKPOINT_SCHEMA_VERSION,
      kind: raw.kind,
      sequence: raw.sequence,
      world: {
        baseSeed: worldRaw.baseSeed,
        runSeed: worldRaw.runSeed,
        rootStartStageId: worldRaw.rootStartStageId,
        rootGameMode: worldRaw.rootGameMode,
        rootCampaignLevel: worldRaw.rootCampaignLevel,
        rootAttemptNumber: worldRaw.rootAttemptNumber,
        rootStartWithLevelEntry: worldRaw.rootStartWithLevelEntry,
        rootProgressiveDifficulty: worldRaw.rootProgressiveDifficulty,
        forkMode: worldRaw.forkMode,
        pacingMode: worldRaw.pacingMode,
        branchSteps,
        prevParentEndDeliveryGapM: worldRaw.prevParentEndDeliveryGapM,
      },
      gameMode: raw.gameMode,
      skierId: raw.skierId,
      blizzardEnabled: raw.blizzardEnabled,
      tickCount: raw.tickCount,
      elapsedSec: raw.elapsedSec,
      distanceM: raw.distanceM,
      score: Math.round(raw.score),
      deliveredTotal: raw.deliveredTotal,
      goldenPickupsTotal: raw.goldenPickupsTotal,
      goldenGlowRemainingSec: raw.goldenGlowRemainingSec,
      activeGoldenGlowMultiplier:
        raw.goldenGlowRemainingSec <= 0
          ? 1
          : raw.activeGoldenGlowMultiplier !== undefined
            ? raw.activeGoldenGlowMultiplier
            : GOLDEN_GLOW_TUNING.pointMultiplier,
      carriedPresents,
      clockEnabled: raw.clockEnabled,
      timeRemainingSec: raw.timeRemainingSec,
      maxTimeSec: raw.maxTimeSec,
      sunsetProgress: Math.min(1, raw.sunsetProgress),
      endlessDayCycleSec: raw.endlessDayCycleSec,
      campaign: {
        active: campRaw.active,
        levelNumber: campRaw.levelNumber,
        attemptNumber: campRaw.attemptNumber,
        inGoalStage: campRaw.inGoalStage,
        campaignCompleted: campRaw.campaignCompleted,
        endlessUnlockedFromFinale: campRaw.endlessUnlockedFromFinale,
        snapshotScore: Math.round(campRaw.snapshotScore),
        snapshotDeliveredTotal: campRaw.snapshotDeliveredTotal,
        snapshotGoldenPickupsTotal: campRaw.snapshotGoldenPickupsTotal,
        levelMaxScore: campRaw.levelMaxScore,
        countedMaxScoreSegmentIds,
        levelDistanceM: campRaw.levelDistanceM,
        levelElapsedSec: campRaw.levelElapsedSec,
        goalStageElapsedSec: campRaw.goalStageElapsedSec,
        goalStageSeed: campRaw.goalStageSeed,
        goalTimeRemainingSec: campRaw.goalTimeRemainingSec,
      },
    };
  } catch {
    return null;
  }
}
