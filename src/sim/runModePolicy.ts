import {
  computeProgressiveExtraHalfWidthM,
  computeProgressivePitchScale,
  computeSunsetClockDrainRate,
  getProgressiveStageUnlockDistanceM,
  type ProgressiveDifficultyTuning,
  type SunsetClockTuning,
} from '../content/gameplayTuning';
import { STAGE_ORDER } from '../content/stages';
import type { StageDef } from '../content/types';
import type { CampaignTreeConfig, GameMode, RunCheckpointKind } from './contracts';
import { getChapterPhaseProfile, resolveChapterPhase } from './segmentPacing';

export type ClockDrainBehavior = 'none' | 'constant_campaign' | 'accelerating_sunset';
export type ClockExpiryConsequence = 'none' | 'campaign_timeout' | 'sunset_game_over';
export type CrevasseWipeoutConsequence = 'airlift' | 'chapter_replay';

/**
 * Stateless, zero-alloc behavioral policy for Campaign, Endless, and Sunset run modes.
 * Centralizes clock rules, day–night cycle, wipeout consequences, Goal Stage support,
 * and checkpoint semantics without duplicating inline `gameMode === ...` checks.
 */
export interface RunModePolicy {
  readonly mode: GameMode;
  readonly hasFiniteChapters: boolean;
  readonly defaultProgressiveDifficulty: boolean;
  readonly clockEnabled: boolean;
  readonly clockDrainBehavior: ClockDrainBehavior;
  readonly clockExpiryConsequence: ClockExpiryConsequence;
  readonly usesEndlessDayNightCycle: boolean;
  readonly crevasseWipeoutConsequence: CrevasseWipeoutConsequence;
  readonly tracksCampaignProgress: boolean;
  readonly supportsGoalStage: boolean;
  readonly supportsLevelEntry: boolean;
  readonly initialCheckpointKind: RunCheckpointKind;
  resolveClockDrainRate(elapsedSec: number, tuning: SunsetClockTuning): number;
  resolveInitialClockDrainRate(
    autoTimerEnabled: boolean,
    startStationary: boolean,
    tuning: SunsetClockTuning,
  ): number;
}

export const CAMPAIGN_RUN_MODE_POLICY: RunModePolicy = {
  mode: 'campaign',
  hasFiniteChapters: true,
  defaultProgressiveDifficulty: false,
  clockEnabled: true,
  clockDrainBehavior: 'constant_campaign',
  clockExpiryConsequence: 'campaign_timeout',
  usesEndlessDayNightCycle: false,
  crevasseWipeoutConsequence: 'chapter_replay',
  tracksCampaignProgress: true,
  supportsGoalStage: true,
  supportsLevelEntry: true,
  initialCheckpointKind: 'chapter_start',
  resolveClockDrainRate: () => 1.0,
  resolveInitialClockDrainRate: (autoTimerEnabled, startStationary) =>
    !autoTimerEnabled || startStationary ? 0 : 1.0,
};

export const ENDLESS_RUN_MODE_POLICY: RunModePolicy = {
  mode: 'endless',
  hasFiniteChapters: false,
  defaultProgressiveDifficulty: false,
  clockEnabled: false,
  clockDrainBehavior: 'none',
  clockExpiryConsequence: 'none',
  usesEndlessDayNightCycle: true,
  crevasseWipeoutConsequence: 'airlift',
  tracksCampaignProgress: false,
  supportsGoalStage: false,
  supportsLevelEntry: false,
  initialCheckpointKind: 'endless_start',
  resolveClockDrainRate: () => 1,
  resolveInitialClockDrainRate: () => 1,
};

export const SUNSET_RUN_MODE_POLICY: RunModePolicy = {
  mode: 'sunset',
  hasFiniteChapters: false,
  defaultProgressiveDifficulty: true,
  clockEnabled: true,
  clockDrainBehavior: 'accelerating_sunset',
  clockExpiryConsequence: 'sunset_game_over',
  usesEndlessDayNightCycle: false,
  crevasseWipeoutConsequence: 'airlift',
  tracksCampaignProgress: false,
  supportsGoalStage: false,
  supportsLevelEntry: false,
  initialCheckpointKind: 'endless_start',
  resolveClockDrainRate: (elapsedSec, tuning) => computeSunsetClockDrainRate(elapsedSec, tuning),
  resolveInitialClockDrainRate: (autoTimerEnabled, startStationary, tuning) =>
    !autoTimerEnabled || startStationary ? 0 : tuning.baseDrainRate,
};

export function resolveRunModePolicy(mode: GameMode): RunModePolicy {
  switch (mode) {
    case 'campaign':
      return CAMPAIGN_RUN_MODE_POLICY;
    case 'sunset':
      return SUNSET_RUN_MODE_POLICY;
    case 'endless':
    default:
      return ENDLESS_RUN_MODE_POLICY;
  }
}

export function shouldBranchSegmentFork(
  treeDepth: number,
  isGoalStage: boolean,
  branchTree: CampaignTreeConfig | null,
): boolean {
  if (isGoalStage) return false;
  if (branchTree !== null) {
    return treeDepth < branchTree.treeDepth;
  }
  return true;
}

export function isBranchChildGoalStage(
  parentDepth: number,
  parentIsGoal: boolean,
  branchTree: CampaignTreeConfig | null,
): boolean {
  return branchTree !== null && !parentIsGoal && parentDepth >= branchTree.treeDepth;
}

export function resolveBranchExtraHalfWidthM(
  distanceM: number,
  branchTree: CampaignTreeConfig | null,
  progressiveDifficulty: boolean,
  tuning: ProgressiveDifficultyTuning,
): number {
  if (branchTree !== null) {
    return branchTree.modifiers.extraHalfWidthM;
  }
  return computeProgressiveExtraHalfWidthM(distanceM, progressiveDifficulty, tuning);
}

export function resolveBranchPitchScale(
  startDistanceM: number,
  isGoalStage: boolean,
  branchTree: CampaignTreeConfig | null,
  progressiveDifficulty: boolean,
  tuning: ProgressiveDifficultyTuning,
): number {
  if (!isGoalStage && branchTree !== null) {
    return branchTree.modifiers.pitchScale;
  }
  return computeProgressivePitchScale(startDistanceM, progressiveDifficulty, tuning);
}

/**
 * Collects eligible downstream fork target stage IDs for either a Campaign finite-depth
 * chapter tree (`allowedStageIds`) or Endless/Sunset progressive unlocking (`STAGE_ORDER`).
 * Writes directly into `outValid` for zero allocations.
 */
export function collectBranchEligibleForkTargets(
  stage: StageDef,
  nextDistanceM: number,
  branchTree: CampaignTreeConfig | null,
  progressiveDifficulty: boolean,
  initialStageId: string,
  tuning: ProgressiveDifficultyTuning,
  lookupStage: (id: string) => StageDef | undefined,
  outValid: string[],
): void {
  outValid.length = 0;

  if (branchTree !== null) {
    const allowed = branchTree.allowedStageIds;
    for (let i = 0; i < stage.forkTargets.length; i++) {
      const targetId = stage.forkTargets[i]!;
      if (!allowed.includes(targetId)) continue;
      if (lookupStage(targetId) === undefined) continue;
      if (!outValid.includes(targetId)) {
        outValid.push(targetId);
      }
    }
    if (outValid.length < 2) {
      for (let i = 0; i < allowed.length && outValid.length < 2; i++) {
        const aid = allowed[i]!;
        if (aid === stage.id) continue;
        if (lookupStage(aid) === undefined) continue;
        if (!outValid.includes(aid)) {
          outValid.push(aid);
        }
      }
      for (let i = 0; i < allowed.length && outValid.length < 2; i++) {
        const aid = allowed[i]!;
        if (lookupStage(aid) === undefined) continue;
        if (!outValid.includes(aid)) {
          outValid.push(aid);
        }
      }
    }
    return;
  }

  const effectiveDistM = progressiveDifficulty
    ? Math.max(nextDistanceM, getProgressiveStageUnlockDistanceM(initialStageId, tuning))
    : Infinity;

  for (let i = 0; i < stage.forkTargets.length; i++) {
    const targetId = stage.forkTargets[i]!;
    if (lookupStage(targetId) === undefined) continue;
    if (
      progressiveDifficulty &&
      getProgressiveStageUnlockDistanceM(targetId, tuning) > effectiveDistM
    ) {
      continue;
    }
    let duplicate = false;
    for (let j = 0; j < outValid.length; j++) {
      if (outValid[j] === targetId) {
        duplicate = true;
        break;
      }
    }
    if (!duplicate) {
      outValid.push(targetId);
    }
  }

  if (progressiveDifficulty && outValid.length < 2) {
    for (let i = 0; i < STAGE_ORDER.length && outValid.length < 2; i++) {
      const fid = STAGE_ORDER[i]!;
      if (lookupStage(fid) === undefined) continue;
      if (getProgressiveStageUnlockDistanceM(fid, tuning) > effectiveDistM) continue;
      if (!outValid.includes(fid)) {
        outValid.push(fid);
      }
    }
  }
}

export function shouldHighlightClimaxCrevasseBranch(
  parentTreeDepth: number,
  branchTree: CampaignTreeConfig | null,
): boolean {
  if (branchTree === null) return false;
  const nextPhase = resolveChapterPhase(parentTreeDepth + 1, branchTree.treeDepth);
  return getChapterPhaseProfile(nextPhase).highlightCrevasseBranch;
}
