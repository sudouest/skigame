import { clamp } from '../core/math';
import { SeededRng } from '../core/rng';
import {
  CAMPAIGN_LEVEL_COUNT,
  getCampaignLevelDef,
  GOAL_STAGE_HALF_WIDTH_M,
  GOAL_STAGE_LENGTH_M,
  LEVEL_ENTRY_LENGTH_M,
  resolveBandCourierEnvelope,
  type GoalGateChoice,
} from '../content/campaignLevels';
import type { ProgressiveDifficultyTuning } from '../content/gameplayTuning';
import { classifyForkPair, type ForkDifficultyRole } from '../content/stageDifficulty';
import {
  DEFAULT_ENTRY_STAGE_ID,
  getAllStages,
  sanitizeNonNegativeWeight,
  sanitizeUnitProbability,
} from '../content/stages';
import type {
  CrevasseBridgeStyle,
  CrevasseCrossingKind,
  ForkContractInfo,
  MacroFeatureKind,
  SideSpurTheme,
  StageDef,
  TerrainExperimentSpec,
} from '../content/types';
import { buildCampaignTreeConfig } from './campaignController';
import type {
  CampaignTreeConfig,
  SpineFrameOut,
  TrailForkMode,
  TrailSlotRole,
} from './contracts';
import {
  collectBranchEligibleForkTargets,
  resolveBranchExtraHalfWidthM,
  resolveBranchPitchScale,
  shouldHighlightClimaxCrevasseBranch,
} from './runModePolicy';
import {
  applyTier1CooldownWeights,
  assignForkContracts,
  canSkierClearCrevassePitch,
  resolveChapterPhase,
  type SegmentPacingPlan,
} from './segmentPacing';
import type { TrailSegmentConfig } from './trailSegment';
import {
  SIDE_SPUR_MIN_SPAN_M,
  type StageRolledTerrainFeature,
  type TrailSpine,
  type TrailSpineConfig,
} from './trailSpine';

export const SIDE_SPUR_THEMES: readonly SideSpurTheme[] = ['treeHalfpipe', 'powderGully'];

export interface GoalBranchConfig {
  readonly choice: GoalGateChoice;
  readonly campaignTree: CampaignTreeConfig | null;
  readonly startStageId: string;
  readonly progressiveDifficulty: boolean;
}

export interface SpineBuildParams {
  readonly stage: StageDef;
  readonly parentSeed: number | null;
  readonly parentId?: number | null;
  readonly startDistanceM?: number;
  readonly startPosX: number;
  readonly startPosY: number;
  readonly startPosZ: number;
  readonly startYawRad: number;
  readonly startPitchRad: number;
  readonly startHalfWidth: number;
  readonly hasFork: boolean;
  readonly isForkChild: boolean;
  readonly forkSide: 'none' | 'left' | 'center' | 'right';
  readonly seamWorldX: number;
  readonly seamWorldY: number;
  readonly seamWorldZ: number;
  readonly seamYawRad: number;
  readonly allowIslandDivider?: boolean;
  readonly hasUpstreamParent?: boolean;
  readonly maxBranchYawRad?: number;
  readonly targetBranchYawRad?: number;
  readonly bisectorYawRad?: number;
  readonly avoidSpines?: readonly TrailSpine[];
  readonly treeDepth?: number;
  readonly isGoalStage?: boolean;
  readonly isFinaleGoalStage?: boolean;
  readonly isLevelEntry?: boolean;
  readonly goalBranchChoice?: GoalGateChoice | null;
  readonly branchCampaignTree?: CampaignTreeConfig | null;
  readonly branchProgressiveDifficulty?: boolean;
  readonly branchInitialStageId?: string;
  readonly forkContract?: ForkContractInfo | null;
  readonly forkDifficultyRole?: ForkDifficultyRole;
  readonly parentTier1History?: readonly MacroFeatureKind[];
}

export interface SegmentPlannerContext {
  readonly rng: SeededRng;
  readonly forkMode: TrailForkMode;
  readonly campaignTree: CampaignTreeConfig | null;
  readonly progressiveDifficulty: boolean;
  readonly initialStageId: string;
  readonly difficultyTuning: ProgressiveDifficultyTuning;
  readonly terrainExperiment: TerrainExperimentSpec | null;
  allocateSegmentId(): number;
  lookupStage(id: string): StageDef | undefined;
  requireStage(id: string): StageDef;
  readonly validForkTargetsScratch: string[];
  readonly breatherTargetsScratch: string[];
  readonly intenseTargetsScratch: string[];
  readonly forkPairScratch: { left: string; right: string };
  readonly frameScratch: SpineFrameOut;
}

export function buildGoalBranchConfigs(fromLevel: number): {
  readonly replay: GoalBranchConfig;
  readonly next: GoalBranchConfig;
  readonly restart: GoalBranchConfig;
} {
  const curDef = getCampaignLevelDef(clamp(Math.round(fromLevel || 1), 1, CAMPAIGN_LEVEL_COUNT))!;
  const lv1Def = getCampaignLevelDef(1)!;
  const isFinale = curDef.levelNumber >= CAMPAIGN_LEVEL_COUNT;
  const nextDef = isFinale ? null : getCampaignLevelDef(curDef.levelNumber + 1)!;

  return {
    replay: {
      choice: 'replay',
      campaignTree: buildCampaignTreeConfig(curDef),
      startStageId: curDef.startStageId,
      progressiveDifficulty: false,
    },
    next:
      nextDef !== null
        ? {
            choice: 'next',
            campaignTree: buildCampaignTreeConfig(nextDef),
            startStageId: nextDef.startStageId,
            progressiveDifficulty: false,
          }
        : {
            choice: 'next',
            campaignTree: null,
            startStageId: DEFAULT_ENTRY_STAGE_ID,
            progressiveDifficulty: true,
          },
    restart: {
      choice: 'restart',
      campaignTree: buildCampaignTreeConfig(lv1Def),
      startStageId: lv1Def.startStageId,
      progressiveDifficulty: false,
    },
  };
}

export function pickForkTargets(
  ctx: SegmentPlannerContext,
  stage: StageDef,
  rng: SeededRng,
  out: { left: string; right: string },
  nextDistanceM = 0,
  branchCampaignTree: CampaignTreeConfig | null | undefined = undefined,
  branchProgressive: boolean | undefined = undefined,
  branchInitialStageId?: string,
  parentTreeDepth = 0,
): void {
  if (ctx.forkMode === 'lock') {
    out.left = stage.id;
    out.right = stage.id;
    return;
  }

  const valid = ctx.validForkTargetsScratch;
  valid.length = 0;

  if (ctx.forkMode === 'tour') {
    const allStages = getAllStages();
    for (let i = 0; i < allStages.length; i++) {
      const id = allStages[i]!.id;
      if (ctx.lookupStage(id) !== undefined) {
        valid.push(id);
      }
    }
    const idx = valid.indexOf(stage.id);
    const nextId =
      valid.length > 0 ? valid[(idx >= 0 ? idx + 1 : 0) % valid.length]! : stage.id;
    out.left = nextId;
    out.right = nextId;
    return;
  }

  const activeTree =
    branchCampaignTree !== undefined ? branchCampaignTree : ctx.campaignTree;
  const activeProg =
    branchProgressive !== undefined ? branchProgressive : ctx.progressiveDifficulty;
  const activeInitStageId = branchInitialStageId ?? ctx.initialStageId;

  collectBranchEligibleForkTargets(
    stage,
    nextDistanceM,
    activeTree,
    activeProg,
    activeInitStageId,
    ctx.difficultyTuning,
    (id) => ctx.lookupStage(id),
    valid,
  );

  if (valid.length >= 2) {
    if (shouldHighlightClimaxCrevasseBranch(parentTreeDepth, activeTree)) {
      const crevasseId = valid.find(
        (id) =>
          (ctx.lookupStage(id)?.terrainFeatures?.macroFeatureWeights?.crevasse ?? 0) >= 0.99,
      );
      if (crevasseId) {
        const altId =
          valid.find(
            (id) =>
              id !== crevasseId &&
              (ctx.lookupStage(id)?.terrainFeatures?.macroFeatureWeights?.crevasse ?? 0) < 0.99,
          ) ??
          valid.find((id) => id !== crevasseId) ??
          crevasseId;
        const swapSides = rng.nextBool(0.5);
        out.left = swapSides ? altId : crevasseId;
        out.right = swapSides ? crevasseId : altId;
        return;
      }
    }
    if (valid.length === 2) {
      const swapSides = rng.nextBool(0.5);
      out.left = swapSides ? valid[1]! : valid[0]!;
      out.right = swapSides ? valid[0]! : valid[1]!;
    } else {
      const breathers = ctx.breatherTargetsScratch;
      const intense = ctx.intenseTargetsScratch;
      breathers.length = 0;
      intense.length = 0;
      for (let i = 0; i < valid.length; i++) {
        const id = valid[i]!;
        const role = ctx.lookupStage(id)?.pacingRole;
        if (role === 'breather') breathers.push(id);
        else if (role === 'intense') intense.push(id);
      }

      if (breathers.length > 0 && intense.length > 0) {
        const targetA = breathers[rng.nextInt(0, breathers.length)]!;
        const targetB = intense[rng.nextInt(0, intense.length)]!;
        const swapSides = rng.nextBool(0.5);
        out.left = swapSides ? targetB : targetA;
        out.right = swapSides ? targetA : targetB;
      } else {
        const idxA = rng.nextInt(0, valid.length);
        const offset = rng.nextInt(1, valid.length);
        const idxB = (idxA + offset) % valid.length;
        const swapSides = rng.nextBool(0.5);
        out.left = swapSides ? valid[idxB]! : valid[idxA]!;
        out.right = swapSides ? valid[idxA]! : valid[idxB]!;
      }
    }
    return;
  }

  if (valid.length === 1) {
    out.left = valid[0]!;
    out.right = valid[0]!;
    return;
  }

  out.left = stage.id;
  out.right = stage.id;
}

export function rollStageTerrainFeature(
  terrainExperiment: TerrainExperimentSpec | null,
  stage: StageDef,
  seed: number,
  length: number,
  isGoalStage: boolean,
  isLevelEntry: boolean,
  isForkChild: boolean,
  forkSide: 'none' | 'left' | 'center' | 'right',
  hasFork: boolean,
  allowIslandDivider: boolean,
  excludeSideSpur = false,
  parentTier1History?: readonly MacroFeatureKind[],
  effectivePitchScale = 1.0,
  recommendedSkierId?: string | null,
): StageRolledTerrainFeature | null {
  if (terrainExperiment !== null || isGoalStage || isLevelEntry) {
    return null;
  }
  const spec = stage.terrainFeatures;
  if (!spec) {
    return null;
  }
  // Bridge crevasses whenever the chapter band's minimum courier (or Badger in Endless)
  // cannot clear a 28 m fissure at the segment's effective average slope pitch.
  const effectiveAvgPitchDeg =
    0.5 * (stage.terrain.pitchDeg[0] + stage.terrain.pitchDeg[1]) * effectivePitchScale;
  const targetMinSkier = resolveBandCourierEnvelope(recommendedSkierId).minSkier;
  const allowCrevasseJump = canSkierClearCrevassePitch(effectiveAvgPitchDeg, targetMinSkier);

  // Tier 3 (additive, orthogonal): banked outer-edge curve berms on isolated sub-RNG
  const bermChance = sanitizeUnitProbability(spec.bankedBermChance);
  const bankedBerm =
    bermChance > 0 && length >= 200
      ? new SeededRng(seed).fork('banked_berm').nextBool(bermChance)
      : false;

  // Tier 1 (mutually exclusive): pre-filter geometrically ineligible candidates BEFORE normalizing
  const mw = spec.macroFeatureWeights;
  let wNone = sanitizeNonNegativeWeight(mw?.none);
  let wDivider =
    allowIslandDivider && length >= 220 ? sanitizeNonNegativeWeight(mw?.islandDivider) : 0;
  let wCrevasse = length >= 220 ? sanitizeNonNegativeWeight(mw?.crevasse) : 0;
  let wHalfpipe = length >= 220 ? sanitizeNonNegativeWeight(mw?.halfpipe) : 0;
  const leftNonChasm = stage.landscape.left.archetype !== 'chasm';
  const rightNonChasm = stage.landscape.right.archetype !== 'chasm';
  const allowLeft = leftNonChasm && (!isForkChild || forkSide === 'left');
  const allowRight = rightNonChasm && (!isForkChild || forkSide === 'right');
  const maxSpurEndS = hasFork ? length - 54 : length - 40;
  const sideSpurEligible =
    !excludeSideSpur &&
    length >= 200 &&
    (allowLeft || allowRight) &&
    maxSpurEndS - 35 >= SIDE_SPUR_MIN_SPAN_M;
  let wSideSpur = sideSpurEligible ? sanitizeNonNegativeWeight(mw?.sideSpur) : 0;

  // Shuffle-bag Tier-1 cooldown filter (length-2 ring with step-down fallback)
  if (parentTier1History && parentTier1History.length > 0) {
    const filtered = applyTier1CooldownWeights(
      {
        none: wNone,
        islandDivider: wDivider,
        crevasse: wCrevasse,
        halfpipe: wHalfpipe,
        sideSpur: wSideSpur,
      },
      parentTier1History,
    );
    wNone = filtered.none;
    wDivider = filtered.islandDivider;
    wCrevasse = filtered.crevasse;
    wHalfpipe = filtered.halfpipe;
    wSideSpur = filtered.sideSpur;
  }

  const totalMacro = wNone + wDivider + wCrevasse + wHalfpipe + wSideSpur;

  let macro: StageRolledTerrainFeature['macro'] = { kind: 'none' };
  if (totalMacro > 0) {
    const featureRng = new SeededRng(seed).fork('terrain_feature');
    // On sideSpur fallback re-roll, advance past the initial correlated draw (which selected
    // sideSpur) so the fallback pick over remaining eligible Tier-1 features is unbiased.
    if (excludeSideSpur) {
      featureRng.next();
    }
    let pick = featureRng.next() * totalMacro;
    if (pick < wNone) {
      macro = { kind: 'none' };
    } else if ((pick -= wNone) < wDivider) {
      macro = { kind: 'islandDivider' };
    } else if ((pick -= wDivider) < wHalfpipe) {
      macro = { kind: 'halfpipe' };
    } else if ((pick -= wHalfpipe) < wCrevasse) {
      const minStart = isForkChild ? 116 : 92;
      const maxStart = Math.max(minStart, Math.min(165, length - 108));
      const startS = Math.round(featureRng.nextRange(minStart, maxStart));
      const endS = startS + 28;
      const rolledCrossing: CrevasseCrossingKind = featureRng.nextBool(0.5) ? 'bridge' : 'jump';
      const allowStageJump = spec.crevasseCrossing !== 'bridgeOnly';
      const crossing: CrevasseCrossingKind =
        allowCrevasseJump && allowStageJump ? rolledCrossing : 'bridge';
      const rolledBridgeStyle: CrevasseBridgeStyle = featureRng.nextBool(0.5)
        ? 'suspension'
        : 'arch';
      const bridgeStyle: CrevasseBridgeStyle = allowCrevasseJump ? rolledBridgeStyle : 'arch';
      const offsetFrac =
        stage.landscape.left.archetype === 'chasm'
          ? featureRng.nextRange(0.15, 0.95)
          : stage.landscape.right.archetype === 'chasm'
            ? featureRng.nextRange(-0.95, -0.15)
            : featureRng.nextRange(-0.95, 0.95);
      macro = { kind: 'crevasse', crossing, bridgeStyle, startS, endS, offsetFrac };
    } else {
      const tw = spec.sideSpurThemeWeights;
      const wPipe = sanitizeNonNegativeWeight(tw?.treeHalfpipe);
      const wGully = sanitizeNonNegativeWeight(tw?.powderGully);
      const totalTheme = wPipe + wGully;
      const spurTheme: SideSpurTheme =
        totalTheme > 0
          ? featureRng.next() * totalTheme < wPipe
            ? 'treeHalfpipe'
            : 'powderGully'
          : SIDE_SPUR_THEMES[featureRng.nextInt(0, SIDE_SPUR_THEMES.length)]!;
      macro = { kind: 'sideSpur', spurTheme };
    }
  }

  return { macro, bankedBerm };
}

export function buildSpineConfig(
  ctx: SegmentPlannerContext,
  params: SpineBuildParams,
): TrailSpineConfig & { readonly endHalfWidth: number } {
  const id = ctx.allocateSegmentId();
  const branchTree =
    params.branchCampaignTree !== undefined ? params.branchCampaignTree : ctx.campaignTree;
  const branchProg =
    params.branchProgressiveDifficulty !== undefined
      ? params.branchProgressiveDifficulty
      : ctx.progressiveDifficulty;
  const branchInitStage = params.branchInitialStageId ?? params.stage.id;

  let segRng: SeededRng;
  if (params.isLevelEntry && params.goalBranchChoice && params.parentSeed !== null) {
    const choiceSalt =
      params.goalBranchChoice === 'replay'
        ? 'goal_replay'
        : params.goalBranchChoice === 'next'
          ? 'goal_next'
          : 'goal_restart';
    segRng = new SeededRng(params.parentSeed).fork(choiceSalt).fork(id);
  } else if (params.parentSeed !== null) {
    const salt =
      params.forkSide === 'left'
        ? 'fork_left'
        : params.forkSide === 'right'
          ? 'fork_right'
          : params.forkSide === 'center'
            ? 'fork_center'
            : 'fork_next';
    segRng = new SeededRng(params.parentSeed).fork(salt);
  } else {
    segRng = ctx.rng.fork(id);
  }

  const startDistanceM = Math.max(0, params.startDistanceM ?? 0);
  const isGoalStage = params.isGoalStage ?? false;
  const isFinaleGoalStage = params.isFinaleGoalStage ?? false;
  const isLevelEntry = params.isLevelEntry ?? false;
  const goalBranchChoice = params.goalBranchChoice ?? null;
  const treeDepth = params.treeDepth ?? 0;

  let length: number;
  let leftStageId: string | null = null;
  let rightStageId: string | null = null;
  let leftContract: ForkContractInfo | null = null;
  let rightContract: ForkContractInfo | null = null;
  let leftDifficultyRole: ForkDifficultyRole | undefined;
  let rightDifficultyRole: ForkDifficultyRole | undefined;
  let endHalfWidth: number;
  const chapterPhase =
    !isGoalStage && !isLevelEntry && branchTree
      ? resolveChapterPhase(treeDepth, branchTree.treeDepth)
      : null;

  if (isGoalStage) {
    length = GOAL_STAGE_LENGTH_M;
    endHalfWidth = GOAL_STAGE_HALF_WIDTH_M;
  } else if (isLevelEntry) {
    length = LEVEL_ENTRY_LENGTH_M;
    const nextDistM = startDistanceM + length;
    const nextExtraHw = resolveBranchExtraHalfWidthM(
      nextDistM,
      branchTree,
      branchProg,
      ctx.difficultyTuning,
    );
    endHalfWidth =
      0.5 * (params.stage.terrain.halfWidth[0] + params.stage.terrain.halfWidth[1]) +
      nextExtraHw;
  } else {
    // Each trail segment spans 500-620m (or campaign override range)
    const range = branchTree?.segmentLengthRangeM;
    const minLen = range ? range[0] : Math.max(500, params.stage.layout.forkIntervalM[0]);
    const maxLen = range ? range[1] : Math.min(620, params.stage.layout.forkIntervalM[1]);
    length = Math.round(segRng.nextRange(minLen, Math.max(minLen + 10, maxLen)));
    const nextDistM = startDistanceM + length;
    const nextExtraHw = resolveBranchExtraHalfWidthM(
      nextDistM,
      branchTree,
      branchProg,
      ctx.difficultyTuning,
    );

    endHalfWidth =
      0.5 * (params.stage.terrain.halfWidth[0] + params.stage.terrain.halfWidth[1]) +
      nextExtraHw;

    if (params.hasFork) {
      pickForkTargets(
        ctx,
        params.stage,
        segRng,
        ctx.forkPairScratch,
        nextDistM,
        branchTree,
        branchProg,
        branchInitStage,
        treeDepth,
      );
      leftStageId = ctx.forkPairScratch.left;
      rightStageId = ctx.forkPairScratch.right;
      const leftStage = ctx.requireStage(leftStageId);
      const rightStage = ctx.requireStage(rightStageId);
      const wL = 0.5 * (leftStage.terrain.halfWidth[0] + leftStage.terrain.halfWidth[1]) + nextExtraHw;
      const wR = 0.5 * (rightStage.terrain.halfWidth[0] + rightStage.terrain.halfWidth[1]) + nextExtraHw;
      endHalfWidth = wL + wR;
      const pairDiff = classifyForkPair(leftStage, rightStage);
      leftDifficultyRole = pairDiff.left;
      rightDifficultyRole = pairDiff.right;
      const contracts = assignForkContracts(
        leftStage,
        rightStage,
        segRng.fork('fork_contract'),
        pairDiff,
      );
      leftContract = contracts.left;
      rightContract = contracts.right;
    }
  }

  const segSeed = segRng.getState();
  const resolvedHasFork = isGoalStage || isLevelEntry ? false : params.hasFork;
  const resolvedAllowDivider = isLevelEntry ? false : (params.allowIslandDivider ?? true);
  const parentHistory = params.parentTier1History ?? [];
  const effectivePitchScale = resolveBranchPitchScale(
    startDistanceM,
    isGoalStage,
    branchTree,
    branchProg,
    ctx.difficultyTuning,
  );
  const courierEnvelope = resolveBandCourierEnvelope(branchTree?.recommendedSkierId);
  const stageTerrainFeature = rollStageTerrainFeature(
    ctx.terrainExperiment,
    params.stage,
    segSeed,
    length,
    isGoalStage,
    isLevelEntry,
    params.isForkChild,
    params.forkSide,
    resolvedHasFork,
    resolvedAllowDivider,
    false,
    parentHistory,
    effectivePitchScale,
    branchTree?.recommendedSkierId,
  );
  const pacingPlan: SegmentPacingPlan = {
    forkContract: params.forkContract ?? null,
    forkDifficultyRole: params.forkDifficultyRole ?? 'neutral',
    chapterPhase,
    courierEnvelope,
    tier1CooldownHistory: parentHistory,
  };

  return {
    id,
    stage: params.stage,
    seed: segSeed,
    length,
    startDistanceM,
    progressiveDifficulty: branchProg,
    difficultyTuning: ctx.difficultyTuning,
    startPosX: params.startPosX,
    startPosY: params.startPosY,
    startPosZ: params.startPosZ,
    startYawRad: params.startYawRad,
    startPitchRad: params.startPitchRad,
    startHalfWidth: params.startHalfWidth,
    endHalfWidth,
    hasFork: isGoalStage || isLevelEntry ? false : params.hasFork,
    leftStageId,
    rightStageId,
    ...(leftContract ? { leftContract } : {}),
    ...(rightContract ? { rightContract } : {}),
    ...(leftDifficultyRole !== undefined ? { leftDifficultyRole } : {}),
    ...(rightDifficultyRole !== undefined ? { rightDifficultyRole } : {}),
    pacingPlan,
    isForkChild: params.isForkChild,
    forkSide: params.forkSide,
    seamWorldX: params.seamWorldX,
    seamWorldY: params.seamWorldY,
    seamWorldZ: params.seamWorldZ,
    seamYawRad: params.seamYawRad,
    allowIslandDivider: isLevelEntry ? false : params.allowIslandDivider,
    hasUpstreamParent: params.hasUpstreamParent,
    parentId: params.parentId ?? null,
    maxBranchYawRad: params.maxBranchYawRad,
    targetBranchYawRad: params.targetBranchYawRad,
    bisectorYawRad: params.bisectorYawRad,
    avoidSpines: params.avoidSpines,
    treeDepth,
    isGoalStage,
    isFinaleGoalStage,
    isLevelEntry,
    goalBranchChoice,
    branchCampaignTree: branchTree,
    branchProgressiveDifficulty: branchProg,
    difficultyOverrides: !isGoalStage && branchTree ? branchTree.modifiers : null,
    terrainExperiment: ctx.terrainExperiment,
    stageTerrainFeature,
  };
}

export function segmentConfigFromSpine(
  spine: TrailSpine,
  slot: TrailSlotRole,
  prevSegmentId: number | null,
  frameScratch: SpineFrameOut,
  initialSafeX?: number,
): TrailSegmentConfig {
  spine.sampleSpineFrame(0, frameScratch);
  const endPose = spine.getEndPose();
  return {
    id: spine.id,
    slot,
    stage: spine.stage,
    seed: spine.seed,
    length: spine.length,
    startDistanceM: spine.startDistanceM,
    progressiveDifficulty: spine.progressiveDifficulty,
    startPosX: frameScratch.posX,
    startPosY: frameScratch.posY,
    startPosZ: frameScratch.posZ,
    startYawRad: frameScratch.yawRad,
    startPitchRad: frameScratch.pitchRad,
    startHalfWidth: frameScratch.halfWidth,
    endHalfWidth: endPose.halfWidth,
    prevSegmentId,
    hasFork: spine.fork.hasFork,
    leftStageId: spine.fork.leftStageId,
    rightStageId: spine.fork.rightStageId,
    leftContract: spine.fork.leftContract ?? null,
    rightContract: spine.fork.rightContract ?? null,
    leftDifficultyRole: spine.fork.leftDifficultyRole,
    rightDifficultyRole: spine.fork.rightDifficultyRole,
    pacingPlan: spine.pacingPlan,
    isForkChild: spine.fork.isForkChild,
    forkSide: spine.fork.forkSide,
    seamWorldX: spine.fork.seamWorldX,
    seamWorldY: spine.fork.seamWorldY,
    seamWorldZ: spine.fork.seamWorldZ,
    seamYawRad: spine.fork.seamYawRad,
    treeDepth: spine.treeDepth,
    isGoalStage: spine.isGoalStage,
    isFinaleGoalStage: spine.isFinaleGoalStage,
    isLevelEntry: spine.isLevelEntry,
    goalBranchChoice: spine.goalBranchChoice,
    branchCampaignTree: spine.branchCampaignTree,
    branchProgressiveDifficulty: spine.branchProgressiveDifficulty,
    difficultyOverrides: spine.difficultyOverrides,
    initialSafeX,
    existingSpine: spine,
  };
}
