import { clamp, degToRad } from '../core/math';
import { SeededRng } from '../core/rng';
import { GOAL_LANE_BOUNDARY_X } from '../content/campaignLevels';
import { getStageDef, GOAL_STAGE_ID } from '../content/stages';
import type { ForkDifficultyRole } from '../content/stageDifficulty';
import type { MacroFeatureKind, SideSpurTheme, StageDef } from '../content/types';
import type {
  CampaignTreeConfig,
  PisteHeightOut,
  SegmentLandmarkRequirement,
  SpineForkMeta,
  TrailSlotRole,
} from './contracts';
import type {
  LookaheadBranchSlots,
  LookaheadSlot,
  TrailLookaheadTree,
} from './lookaheadTree';
import {
  isBranchChildGoalStage,
  resolveBranchPitchScale,
  shouldBranchSegmentFork,
} from './runModePolicy';
import {
  createLevelEntryChapterGateLandmark,
  TrailSegment,
  type TrailSegmentConfig,
} from './trailSegment';
import {
  buildGoalBranchConfigs,
  buildSpineConfig,
  rollStageTerrainFeature,
  segmentConfigFromSpine,
  SIDE_SPUR_THEMES,
  type GoalBranchConfig,
  type SegmentPlannerContext,
  type SpineBuildParams,
} from './trailSegmentPlanner';
import {
  createConvergentSideSpurPolyline,
  SIDE_SPUR_DEFAULT_PEAK_OFFSET_M,
  SIDE_SPUR_MAX_SPAN_M,
  SIDE_SPUR_MIN_ISLAND_GAP_M,
  SIDE_SPUR_MIN_SPAN_M,
  TrailSpine,
  type TrailSpineConfig,
} from './trailSpine';

export interface SideSpurAttachOptions {
  readonly spurTheme?: SideSpurTheme;
  readonly sideSign?: -1 | 1;
  readonly peakOffsetM?: number;
  readonly startInsideSpur?: boolean;
}

export interface SpineBranchParent {
  readonly id: number;
  readonly seed: number;
  readonly stage: StageDef;
  readonly stageId: string;
  readonly startDistanceM: number;
  readonly length: number;
  readonly treeDepth: number;
  readonly isGoalStage: boolean;
  readonly isLevelEntry?: boolean;
  readonly fork: SpineForkMeta;
  readonly tier1CooldownHistory?: readonly MacroFeatureKind[];
  getEndPose(): ReturnType<TrailSpine['getEndPose']>;
}

export type CreateSegmentParams = Omit<SpineBuildParams, 'parentId'> & {
  readonly slot: TrailSlotRole;
  readonly prevSegmentId: number | null;
  readonly initialSafeX?: number;
};

export interface LookaheadBuilderContext extends SegmentPlannerContext {
  curr: TrailSegment;
  nextLeft: TrailSegment | null;
  nextCenter: TrailSegment | null;
  nextRight: TrailSegment | null;
  readonly lookahead: TrailLookaheadTree;
  readonly lookaheadLandmarks: SegmentLandmarkRequirement[];
  readonly ghostSpines: readonly TrailSpine[];
  readonly prebuiltSideSpurs: Map<number, TrailSpine>;
  readonly avoidSpinesScratch: TrailSpine[];
  readonly builtH2Scratch: TrailSpine[];
  readonly justCreatedTier1IdsScratch: Set<number>;
  readonly pisteScratch: PisteHeightOut;
  allocateSideSpurId(): number;
  appendGhostSpinesToAvoid(): void;
  recordSpineDirtyRect(sp: TrailSpine): void;
  recordDownstreamExtDirtyRect(sp: TrailSpine): void;
  rebuildTier1ListFromActiveNexts(): void;
  createSideSpurSpine?(parent: TrailSpine, options?: SideSpurAttachOptions): TrailSpine | null;
}

export function createSideSpurSpine(
  ctx: LookaheadBuilderContext,
  parent: TrailSpine,
  options?: SideSpurAttachOptions,
): TrailSpine | null {
  if (
    parent.isGoalStage ||
    parent.isLevelEntry ||
    parent.isSideSpur ||
    parent.divider !== null
  ) {
    return null;
  }
  const minStartS = 35;
  const baseMaxEndS = parent.length - 65;
  const extendedMaxEndS = parent.fork.hasFork ? parent.length - 54 : parent.length - 40;
  const baseAvailSpan = baseMaxEndS - minStartS;
  const extendedAvailSpan = extendedMaxEndS - minStartS;
  if (extendedAvailSpan < SIDE_SPUR_MIN_SPAN_M) {
    return null;
  }

  const leftNonChasm = parent.landscape.left.archetype !== 'chasm';
  const rightNonChasm = parent.landscape.right.archetype !== 'chasm';
  const allowLeft =
    leftNonChasm &&
    (!parent.fork.isForkChild || parent.fork.forkSide === 'left');
  const allowRight =
    rightNonChasm &&
    (!parent.fork.isForkChild || parent.fork.forkSide === 'right');
  if (!allowLeft && !allowRight) {
    return null;
  }

  // Isolate spur RNG strictly from parent.seed (never touching TrailWindow.rng!)
  const spurRng = new SeededRng(parent.seed).fork('side_spur');
  const theme: SideSpurTheme =
    options?.spurTheme ?? SIDE_SPUR_THEMES[spurRng.nextInt(0, SIDE_SPUR_THEMES.length)]!;

  const spurHalfWidth = theme === 'treeHalfpipe' ? 11.4 : 8.0;
  const spurSkirtWidth = theme === 'treeHalfpipe' ? 4.2 : 6.0;

  const preferredSide: -1 | 1 =
    options?.sideSign !== undefined
      ? options.sideSign
      : spurRng.nextBool(0.5)
        ? 1
        : -1;
  const sideCandidates: (-1 | 1)[] = [];
  if (preferredSide === -1 && allowLeft) sideCandidates.push(-1);
  else if (preferredSide === 1 && allowRight) sideCandidates.push(1);
  if (options?.sideSign === undefined) {
    if (preferredSide === -1 && allowRight) sideCandidates.push(1);
    else if (preferredSide === 1 && allowLeft) sideCandidates.push(-1);
  }
  if (sideCandidates.length === 0) {
    return null;
  }

  const maxSpan = Math.min(Math.max(baseAvailSpan, SIDE_SPUR_MIN_SPAN_M), SIDE_SPUR_MAX_SPAN_M);
  const probeMidS = Math.min(parent.length - 80, minStartS + 0.5 * maxSpan);
  parent.sampleSpineFrame(probeMidS, ctx.frameScratch);
  const probeMinIslandD = ctx.frameScratch.halfWidth + spurHalfWidth + SIDE_SPUR_MIN_ISLAND_GAP_M;
  const probePeakD =
    options?.peakOffsetM !== undefined
      ? options.peakOffsetM
      : clamp(Math.max(SIDE_SPUR_DEFAULT_PEAK_OFFSET_M, probeMinIslandD + 14.0), 42.0, 52.0);

  // Choose L_p inside [240, 360] m scaled smoothly to peak offset so curvature stays well within 0.385
  const minSpanForD = clamp(
    Math.round(SIDE_SPUR_MIN_SPAN_M + Math.max(0, probePeakD - 42.0) * 4.5),
    SIDE_SPUR_MIN_SPAN_M,
    maxSpan,
  );
  const desiredSpan = Math.round(
    maxSpan > minSpanForD ? spurRng.nextRange(minSpanForD, maxSpan) : maxSpan,
  );
  const meanderSign: -1 | 1 = spurRng.nextBool(0.5) ? 1 : -1;
  const meanderAmpM = meanderSign * spurRng.nextRange(6.0, 9.0);
  const maxStartForDesired = baseMaxEndS - desiredSpan;
  const prefStartMin = Math.min(55, Math.max(minStartS, maxStartForDesired));
  const primaryStartS =
    maxStartForDesired > prefStartMin
      ? Math.round(spurRng.nextRange(prefStartMin, Math.min(maxStartForDesired, prefStartMin + 45)))
      : Math.max(minStartS, maxStartForDesired);

  // Try primary anchors first (spanning e.g. [55..400] on 500-620 m segments),
  // then post-separation fallback anchors that clear fork-child entry curvature (s in [0, 85]).
  const spanStarts: [number, number][] = [];
  const pushAnchor = (s0: number, span: number): void => {
    const start = Math.round(s0);
    const len = Math.round(span);
    if (
      start < minStartS ||
      len < SIDE_SPUR_MIN_SPAN_M ||
      start + len > extendedMaxEndS
    ) {
      return;
    }
    for (let i = 0; i < spanStarts.length; i++) {
      if (spanStarts[i]![0] === start && spanStarts[i]![1] === len) return;
    }
    spanStarts.push([start, len]);
  };

  if (baseAvailSpan >= SIDE_SPUR_MIN_SPAN_M) {
    pushAnchor(primaryStartS, desiredSpan);
    pushAnchor(55, Math.min(maxSpan, baseMaxEndS - 55));
    pushAnchor(minStartS, maxSpan);
    pushAnchor(Math.max(minStartS, Math.floor(baseMaxEndS - maxSpan)), maxSpan);
  }

  const longSpan = Math.min(extendedAvailSpan, SIDE_SPUR_MAX_SPAN_M);
  pushAnchor(Math.max(minStartS, extendedMaxEndS - longSpan), longSpan);
  pushAnchor(85, Math.min(340, extendedMaxEndS - 85));
  pushAnchor(105, Math.min(310, extendedMaxEndS - 105));
  pushAnchor(125, Math.min(280, extendedMaxEndS - 125));
  pushAnchor(145, Math.min(250, extendedMaxEndS - 145));
  pushAnchor(Math.max(minStartS, extendedMaxEndS - SIDE_SPUR_MIN_SPAN_M), SIDE_SPUR_MIN_SPAN_M);

  let poly = null;
  for (let c = 0; c < spanStarts.length && poly === null; c++) {
    const sStart = spanStarts[c]![0];
    const span = spanStarts[c]![1];
    const sEnd = sStart + span;
    parent.sampleSpineFrame(sStart + 0.5 * span, ctx.frameScratch);
    const minIslandD = ctx.frameScratch.halfWidth + spurHalfWidth + SIDE_SPUR_MIN_ISLAND_GAP_M;
    const initialPeakOffsetM =
      options?.peakOffsetM !== undefined
        ? options.peakOffsetM
        : clamp(Math.max(SIDE_SPUR_DEFAULT_PEAK_OFFSET_M, minIslandD + 14.0), 42.0, 52.0);
    for (let i = 0; i < sideCandidates.length; i++) {
      poly = createConvergentSideSpurPolyline({
        parent,
        parentStartS: sStart,
        parentEndS: sEnd,
        sideSign: sideCandidates[i]!,
        spurHalfWidth,
        spurSkirtWidth,
        initialPeakOffsetM,
        meanderAmpM,
        spurTheme: theme,
      });
      if (poly !== null) break;
    }
  }
  if (poly === null) {
    return null;
  }

  const chosenStartS = poly.parentStartS;
  const chosenEndS = poly.parentEndS;
  parent.setAttachedSpurBermDamp(chosenStartS, chosenEndS, poly.sideSign);
  parent.sampleSpineFrame(chosenStartS, ctx.frameScratch);
  const id = ctx.allocateSideSpurId();
  return new TrailSpine({
    id,
    stage: parent.stage,
    seed: spurRng.getState(),
    length: poly.length,
    startPosX: ctx.frameScratch.posX,
    startPosY: ctx.frameScratch.posY,
    startPosZ: ctx.frameScratch.posZ,
    startYawRad: ctx.frameScratch.yawRad,
    startPitchRad: ctx.frameScratch.pitchRad,
    startHalfWidth: poly.lutHalfWidth[0]!,
    endHalfWidth: poly.endHalfWidth,
    hasFork: false,
    leftStageId: null,
    rightStageId: null,
    isForkChild: false,
    forkSide: 'none',
    seamWorldX: ctx.frameScratch.posX,
    seamWorldY: ctx.frameScratch.posY,
    seamWorldZ: ctx.frameScratch.posZ,
    seamYawRad: ctx.frameScratch.yawRad,
    allowIslandDivider: false,
    hasUpstreamParent: true,
    parentId: parent.id,
    startDistanceM: parent.startDistanceM + chosenStartS,
    progressiveDifficulty: parent.progressiveDifficulty,
    difficultyTuning: ctx.difficultyTuning,
    treeDepth: parent.treeDepth,
    isGoalStage: false,
    isFinaleGoalStage: false,
    isLevelEntry: false,
    goalBranchChoice: null,
    branchCampaignTree: parent.branchCampaignTree,
    branchProgressiveDifficulty: parent.branchProgressiveDifficulty,
    difficultyOverrides: parent.difficultyOverrides,
    customPolyline: poly,
    isSideSpur: true,
    sideSpurSideSign: poly.sideSign,
    spurTheme: theme,
    parentStartS: chosenStartS,
    parentEndS: chosenEndS,
    featureStartInsideSpur: options?.startInsideSpur,
    pacingPlan: {
      forkContract: null,
      forkDifficultyRole: parent.forkDifficultyRole,
      chapterPhase: parent.pacingPlan.chapterPhase,
      courierEnvelope: parent.pacingPlan.courierEnvelope,
      tier1CooldownHistory: [],
    },
  });
}

export function resolveSpineWithSideSpurFallback(
  ctx: LookaheadBuilderContext,
  cfg: TrailSpineConfig,
  prebuildSpur: boolean,
): TrailSpine {
  const spine = new TrailSpine(cfg);
  if (
    !prebuildSpur ||
    ctx.terrainExperiment !== null ||
    cfg.stageTerrainFeature?.macro.kind !== 'sideSpur' ||
    spine.rolledSideSpurTheme === null
  ) {
    return spine;
  }

  const spurSpine = ctx.createSideSpurSpine
    ? ctx.createSideSpurSpine(spine, { spurTheme: spine.rolledSideSpurTheme })
    : createSideSpurSpine(ctx, spine, { spurTheme: spine.rolledSideSpurTheme });
  if (spurSpine !== null) {
    ctx.prebuiltSideSpurs.set(spine.id, spurSpine);
    return spine;
  }

  const fallbackPitchScale = resolveBranchPitchScale(
    cfg.startDistanceM ?? 0,
    cfg.isGoalStage ?? false,
    cfg.branchCampaignTree ?? null,
    cfg.branchProgressiveDifficulty ?? cfg.progressiveDifficulty ?? false,
    ctx.difficultyTuning,
  );
  const fallbackFeature = rollStageTerrainFeature(
    ctx.terrainExperiment,
    cfg.stage,
    cfg.seed,
    cfg.length,
    cfg.isGoalStage ?? false,
    cfg.isLevelEntry ?? false,
    cfg.isForkChild,
    cfg.forkSide,
    cfg.hasFork,
    cfg.allowIslandDivider ?? true,
    true,
    cfg.pacingPlan?.tier1CooldownHistory,
    fallbackPitchScale,
    cfg.branchCampaignTree?.recommendedSkierId,
  );
  return new TrailSpine({
    ...cfg,
    stageTerrainFeature: fallbackFeature,
  });
}

export function resolveStageSideSpurOptions(
  ctx: LookaheadBuilderContext,
  parent: TrailSpine,
  isRootSegment: boolean,
): SideSpurAttachOptions | null {
  if (ctx.terrainExperiment !== null) {
    if (ctx.terrainExperiment.kind === 'sideSpur') {
      return {
        spurTheme: ctx.terrainExperiment.spurTheme,
        sideSign: ctx.terrainExperiment.sideSign,
        startInsideSpur: isRootSegment ? ctx.terrainExperiment.startInsideSpur : undefined,
      };
    }
    return null;
  }

  if (
    parent.isGoalStage ||
    parent.isLevelEntry ||
    parent.isSideSpur ||
    parent.rolledSideSpurTheme === null
  ) {
    return null;
  }

  return { spurTheme: parent.rolledSideSpurTheme };
}

export function wrapPromotedSideSpur(
  ctx: LookaheadBuilderContext,
  parent: TrailSegment,
  spurSpine: TrailSpine,
): TrailSegment {
  const cfg = segmentConfigFromSpine(spurSpine, parent.slot, parent.id, ctx.frameScratch);
  const spur = new TrailSegment({
    ...cfg,
    parentId: parent.id,
    parentSegmentId: parent.id,
    isSideSpur: true,
    sideSpurSideSign: spurSpine.sideSpurSideSign === -1 ? -1 : 1,
    spurTheme: spurSpine.spurTheme,
    parentStartS: spurSpine.parentStartS,
    parentEndS: spurSpine.parentEndS,
    featureStartInsideSpur: spurSpine.featureStartInsideSpur,
  });
  parent.sideSpurs.push(spur);
  return spur;
}

export function tryCreateAndPushSideSpur(
  ctx: LookaheadBuilderContext,
  parent: TrailSegment,
  options?: SideSpurAttachOptions,
): TrailSegment | null {
  const spurSpine = ctx.createSideSpurSpine
    ? ctx.createSideSpurSpine(parent.spine, options)
    : createSideSpurSpine(ctx, parent.spine, options);
  if (spurSpine === null) return null;
  const spur = wrapPromotedSideSpur(ctx, parent, spurSpine);
  ctx.recordSpineDirtyRect(spur.spine);
  return spur;
}

export function attachTier1LookaheadSideSpur(
  ctx: LookaheadBuilderContext,
  parent: TrailSpine,
): void {
  const prebuilt = ctx.prebuiltSideSpurs.get(parent.id);
  if (prebuilt !== undefined) {
    ctx.prebuiltSideSpurs.delete(parent.id);
    ctx.lookahead.setSideSpur(parent.id, prebuilt);
    ctx.recordSpineDirtyRect(prebuilt);
    return;
  }
  const opts = resolveStageSideSpurOptions(ctx, parent, false);
  if (opts === null) return;
  const spurSpine = ctx.createSideSpurSpine
    ? ctx.createSideSpurSpine(parent, opts)
    : createSideSpurSpine(ctx, parent, opts);
  if (spurSpine !== null) {
    ctx.lookahead.setSideSpur(parent.id, spurSpine);
    ctx.recordSpineDirtyRect(spurSpine);
  }
}

export function maybeAttachSideSpur(
  ctx: LookaheadBuilderContext,
  parent: TrailSegment,
  isRootSegment: boolean,
): void {
  const prebuilt = ctx.prebuiltSideSpurs.get(parent.id);
  if (prebuilt !== undefined) {
    ctx.prebuiltSideSpurs.delete(parent.id);
    wrapPromotedSideSpur(ctx, parent, prebuilt);
    ctx.recordSpineDirtyRect(prebuilt);
    return;
  }
  const opts = resolveStageSideSpurOptions(ctx, parent.spine, isRootSegment);
  if (opts === null) return;
  tryCreateAndPushSideSpur(ctx, parent, opts);
}

export function createHorizonSpine(
  ctx: LookaheadBuilderContext,
  params: SpineBuildParams & { readonly parentSeed: number },
  prebuildSpur = false,
): TrailSpine {
  const cfg = buildSpineConfig(ctx, params);
  return resolveSpineWithSideSpurFallback(ctx, cfg, prebuildSpur);
}

export function createSegment(
  ctx: LookaheadBuilderContext,
  params: CreateSegmentParams,
): TrailSegment {
  const cfg = buildSpineConfig(ctx, { ...params, parentId: params.prevSegmentId });
  const spine = resolveSpineWithSideSpurFallback(ctx, cfg, true);
  const segConfig: TrailSegmentConfig = {
    ...cfg,
    existingSpine: spine,
    slot: params.slot,
    prevSegmentId: params.prevSegmentId,
    initialSafeX: params.initialSafeX,
  };
  return new TrailSegment(segConfig);
}

function spawnGoalExitSpines(
  ctx: LookaheadBuilderContext,
  goalParent: TrailSpine | TrailSegment,
): { left: TrailSpine; center: TrailSpine; right: TrailSpine } {
  const endPose = goalParent.getEndPose();
  const r0X = Math.cos(endPose.yawRad);
  const r0Z = -Math.sin(endPose.yawRad);
  const fromLevel = ctx.campaignTree?.levelNumber ?? 1;
  const branchCfgs = buildGoalBranchConfigs(fromLevel);
  const laneCenterOffsetM = 18.5;
  const centerYaw = clamp(endPose.yawRad * 0.55, -degToRad(12), degToRad(12));
  const leftYaw = clamp(
    Math.max(centerYaw + degToRad(28), endPose.yawRad + degToRad(10)),
    centerYaw + degToRad(22),
    degToRad(46),
  );
  const rightYaw = clamp(
    Math.min(centerYaw - degToRad(28), endPose.yawRad - degToRad(10)),
    -degToRad(46),
    centerYaw - degToRad(22),
  );

  const buildBranch = (
    branch: GoalBranchConfig,
    side: 'left' | 'center' | 'right',
    lateralOffsetM: number,
    targetYaw: number,
    extraAvoid: readonly TrailSpine[],
  ): TrailSpine => {
    ctx.avoidSpinesScratch.length = 0;
    for (let i = 0; i < extraAvoid.length; i++) {
      ctx.avoidSpinesScratch.push(extraAvoid[i]!);
    }
    ctx.appendGhostSpinesToAvoid();
    const stage = ctx.requireStage(branch.startStageId);
    const sp = createHorizonSpine(ctx, {
      stage,
      parentSeed: goalParent.seed,
      parentId: goalParent.id,
      startDistanceM: branch.campaignTree === null ? 0 : goalParent.startDistanceM + goalParent.length,
      startPosX: endPose.posX + lateralOffsetM * r0X,
      startPosY: endPose.posY,
      startPosZ: endPose.posZ + lateralOffsetM * r0Z,
      startYawRad: endPose.yawRad,
      startPitchRad: endPose.pitchRad,
      startHalfWidth: GOAL_LANE_BOUNDARY_X,
      hasFork: false,
      isForkChild: true,
      forkSide: side,
      seamWorldX: endPose.posX,
      seamWorldY: endPose.posY,
      seamWorldZ: endPose.posZ,
      seamYawRad: endPose.yawRad,
      allowIslandDivider: false,
      hasUpstreamParent: true,
      maxBranchYawRad: side === 'center' ? degToRad(24) : degToRad(46),
      targetBranchYawRad: targetYaw,
      bisectorYawRad: centerYaw,
      avoidSpines: ctx.avoidSpinesScratch,
      treeDepth: 0,
      isGoalStage: false,
      isFinaleGoalStage: false,
      isLevelEntry: true,
      goalBranchChoice: branch.choice,
      branchCampaignTree: branch.campaignTree,
      branchProgressiveDifficulty: branch.progressiveDifficulty,
    });
    ctx.recordSpineDirtyRect(sp);
    return sp;
  };

  // Build center -> left -> right so outer wings repel cleanly from already-integrated inner exits
  const center = buildBranch(branchCfgs.next, 'center', 0, centerYaw, []);
  const left = buildBranch(branchCfgs.replay, 'left', -laneCenterOffsetM, leftYaw, [center]);
  const right = buildBranch(branchCfgs.restart, 'right', laneCenterOffsetM, rightYaw, [
    center,
    left,
  ]);
  return { left, center, right };
}

function spawnForkChildSpine(
  ctx: LookaheadBuilderContext,
  parent: SpineBranchParent,
  side: 'left' | 'right',
  avoid: readonly TrailSpine[],
  maxBranchYawRad: number,
  targetBranchYawRad: number,
  bisectorYawRad: number,
  prebuildSpur = false,
): TrailSpine {
  const pEnd = parent.getEndPose();
  const bhw = 0.5 * pEnd.halfWidth;
  const r0X = Math.cos(pEnd.yawRad);
  const r0Z = -Math.sin(pEnd.yawRad);
  const sign = side === 'left' ? -1 : 1;
  const stageId =
    side === 'left'
      ? (parent.fork.leftStageId ?? parent.stageId)
      : (parent.fork.rightStageId ?? parent.stageId);
  const forkContract =
    side === 'left'
      ? (parent.fork.leftContract ?? null)
      : (parent.fork.rightContract ?? null);
  const forkDifficultyRole: ForkDifficultyRole =
    side === 'left'
      ? (parent.fork.leftDifficultyRole ?? 'neutral')
      : (parent.fork.rightDifficultyRole ?? 'neutral');
  const stage = ctx.requireStage(stageId);
  const childDepth = ctx.campaignTree ? parent.treeDepth + 1 : 0;
  const parentHistory =
    parent.isLevelEntry || parent.isGoalStage ? [] : (parent.tier1CooldownHistory ?? []);
  const child = createHorizonSpine(
    ctx,
    {
      stage,
      parentSeed: parent.seed,
      parentId: parent.id,
      startDistanceM: parent.startDistanceM + parent.length,
      startPosX: pEnd.posX + sign * bhw * r0X,
      startPosY: pEnd.posY,
      startPosZ: pEnd.posZ + sign * bhw * r0Z,
      startYawRad: pEnd.yawRad,
      startPitchRad: pEnd.pitchRad,
      startHalfWidth: bhw,
      hasFork: shouldBranchSegmentFork(childDepth, false, ctx.campaignTree),
      isForkChild: true,
      forkSide: side,
      seamWorldX: pEnd.posX,
      seamWorldY: pEnd.posY,
      seamWorldZ: pEnd.posZ,
      seamYawRad: pEnd.yawRad,
      hasUpstreamParent: true,
      maxBranchYawRad,
      targetBranchYawRad,
      bisectorYawRad,
      avoidSpines: avoid,
      treeDepth: childDepth,
      isGoalStage: false,
      isFinaleGoalStage: false,
      forkContract,
      forkDifficultyRole,
      parentTier1History: parentHistory,
    },
    prebuildSpur,
  );
  ctx.recordSpineDirtyRect(child);
  return child;
}

function spawnStraightContinuationSpine(
  ctx: LookaheadBuilderContext,
  parent: SpineBranchParent,
  avoid: readonly TrailSpine[],
  maxBranchYawRad: number,
  targetBranchYawRad: number,
  bisectorYawRad: number,
  prebuildSpur = false,
): TrailSpine {
  const pEnd = parent.getEndPose();
  const childIsGoal = isBranchChildGoalStage(parent.treeDepth, parent.isGoalStage, ctx.campaignTree);
  const childDepth = ctx.campaignTree ? parent.treeDepth + 1 : 0;
  const stage = childIsGoal
    ? (ctx.lookupStage(GOAL_STAGE_ID) ?? getStageDef(GOAL_STAGE_ID) ?? parent.stage)
    : parent.stage;
  const parentHistory =
    parent.isLevelEntry || parent.isGoalStage ? [] : (parent.tier1CooldownHistory ?? []);
  const child = createHorizonSpine(
    ctx,
    {
      stage,
      parentSeed: parent.seed,
      parentId: parent.id,
      startDistanceM: parent.startDistanceM + parent.length,
      startPosX: pEnd.posX,
      startPosY: pEnd.posY,
      startPosZ: pEnd.posZ,
      startYawRad: pEnd.yawRad,
      startPitchRad: pEnd.pitchRad,
      startHalfWidth: pEnd.halfWidth,
      hasFork: childIsGoal
        ? false
        : ctx.campaignTree
          ? shouldBranchSegmentFork(childDepth, false, ctx.campaignTree)
          : true,
      isForkChild: false,
      forkSide: 'none',
      seamWorldX: pEnd.posX,
      seamWorldY: pEnd.posY,
      seamWorldZ: pEnd.posZ,
      seamYawRad: pEnd.yawRad,
      hasUpstreamParent: true,
      maxBranchYawRad,
      targetBranchYawRad,
      bisectorYawRad,
      avoidSpines: avoid,
      treeDepth: childDepth,
      isGoalStage: childIsGoal,
      isFinaleGoalStage: childIsGoal && (ctx.campaignTree?.isFinaleLevel ?? false),
      parentTier1History: parentHistory,
    },
    prebuildSpur,
  );
  ctx.recordSpineDirtyRect(child);
  return child;
}

function spawnGoalHorizon2Apron(
  ctx: LookaheadBuilderContext,
  parent: TrailSpine,
  stage: StageDef,
  targetYaw: number,
  bisectorYaw: number,
  avoidSpines: readonly TrailSpine[],
  branchTree: CampaignTreeConfig | null,
  branchProg: boolean,
  branchInitialStageId: string,
  forkSide: 'none' | 'left' | 'right' = 'none',
  startHalfWidthOverride?: number,
  offsetX = 0,
  offsetZ = 0,
  isForkChild = false,
): TrailSpine {
  const pEnd = parent.getEndPose();
  const sp = createHorizonSpine(ctx, {
    stage,
    parentSeed: parent.seed,
    parentId: parent.id,
    startDistanceM: parent.startDistanceM + parent.length,
    startPosX: pEnd.posX + offsetX,
    startPosY: pEnd.posY,
    startPosZ: pEnd.posZ + offsetZ,
    startYawRad: pEnd.yawRad,
    startPitchRad: pEnd.pitchRad,
    startHalfWidth: startHalfWidthOverride ?? pEnd.halfWidth,
    hasFork: false,
    isForkChild,
    forkSide,
    seamWorldX: pEnd.posX,
    seamWorldY: pEnd.posY,
    seamWorldZ: pEnd.posZ,
    seamYawRad: pEnd.yawRad,
    hasUpstreamParent: true,
    maxBranchYawRad: degToRad(46),
    targetBranchYawRad: targetYaw,
    bisectorYawRad: bisectorYaw,
    avoidSpines,
    treeDepth: branchTree ? parent.treeDepth + 1 : 0,
    isGoalStage: false,
    isFinaleGoalStage: false,
    isLevelEntry: false,
    branchCampaignTree: branchTree,
    branchProgressiveDifficulty: branchProg,
    branchInitialStageId,
  });
  sp.setHasDownstreamChildren(false);
  ctx.recordSpineDirtyRect(sp);
  return sp;
}

export function ensureLookaheadBranches(
  ctx: LookaheadBuilderContext,
  promoted: Readonly<LookaheadBranchSlots>,
  promotedSpurs: Readonly<LookaheadBranchSlots>,
): void {
  ctx.lookahead.clear();
  ctx.lookaheadLandmarks.length = 0;

  if (ctx.curr.isGoalStage) {
    populateGoalStageLookahead(ctx, promoted);
    return;
  }

  ensureActiveNextSegments(ctx, promoted, promotedSpurs);
  if (populateTier1Lookahead(ctx)) {
    return;
  }
  populateTier2Lookahead(ctx);
}

function populateGoalStageLookahead(
  ctx: LookaheadBuilderContext,
  promoted: Readonly<LookaheadBranchSlots>,
): void {
  const exits =
    promoted.left && promoted.center && promoted.right
      ? { left: promoted.left, center: promoted.center, right: promoted.right }
      : spawnGoalExitSpines(ctx, ctx.curr);

  const segL = new TrailSegment(
    segmentConfigFromSpine(exits.left, 'nextLeft', ctx.curr.id, ctx.frameScratch, 0),
  );
  const segC = new TrailSegment(
    segmentConfigFromSpine(exits.center, 'nextCenter', ctx.curr.id, ctx.frameScratch, 0),
  );
  const segR = new TrailSegment(
    segmentConfigFromSpine(exits.right, 'nextRight', ctx.curr.id, ctx.frameScratch, 0),
  );
  ctx.nextLeft = segL;
  ctx.nextCenter = segC;
  ctx.nextRight = segR;
  ctx.curr.nextLeftId = segL.id;
  ctx.curr.nextCenterId = segC.id;
  ctx.curr.nextRightId = segR.id;
  ctx.curr.spine.setHasDownstreamChildren(true);

  const spawnExitContinuation = (
    seg: TrailSegment,
    targetYaw: number,
    avoidA: TrailSpine,
    avoidB: TrailSpine,
    extraAvoid: TrailSpine | null,
    extraAvoid2: TrailSpine | null = null,
  ): TrailSpine => {
    ctx.avoidSpinesScratch.length = 0;
    ctx.avoidSpinesScratch.push(avoidA, avoidB);
    if (extraAvoid) ctx.avoidSpinesScratch.push(extraAvoid);
    if (extraAvoid2) ctx.avoidSpinesScratch.push(extraAvoid2);
    ctx.appendGhostSpinesToAvoid();
    const sEnd = seg.getEndPose();
    const branchTree = seg.branchCampaignTree;
    const branchProg = seg.branchProgressiveDifficulty;
    const childDepth = branchTree ? 1 : 0;
    const childIsGoal = isBranchChildGoalStage(0, false, branchTree);
    const stage = childIsGoal
      ? (ctx.lookupStage(GOAL_STAGE_ID) ?? getStageDef(GOAL_STAGE_ID) ?? seg.stage)
      : seg.stage;
    const sp = createHorizonSpine(
      ctx,
      {
        stage,
        parentSeed: seg.seed,
        parentId: seg.id,
        startDistanceM: seg.startDistanceM + seg.length,
        startPosX: sEnd.posX,
        startPosY: sEnd.posY,
        startPosZ: sEnd.posZ,
        startYawRad: sEnd.yawRad,
        startPitchRad: sEnd.pitchRad,
        startHalfWidth: sEnd.halfWidth,
        hasFork: childIsGoal
          ? false
          : shouldBranchSegmentFork(childDepth, false, branchTree),
        isForkChild: false,
        forkSide: 'none',
        seamWorldX: sEnd.posX,
        seamWorldY: sEnd.posY,
        seamWorldZ: sEnd.posZ,
        seamYawRad: sEnd.yawRad,
        hasUpstreamParent: true,
        maxBranchYawRad: degToRad(46),
        targetBranchYawRad: targetYaw,
        bisectorYawRad: clamp(segC.getEndPose().yawRad, -degToRad(10), degToRad(10)),
        avoidSpines: ctx.avoidSpinesScratch,
        treeDepth: childDepth,
        isGoalStage: childIsGoal,
        isFinaleGoalStage: childIsGoal && (branchTree?.isFinaleLevel ?? false),
        branchCampaignTree: branchTree,
        branchProgressiveDifficulty: branchProg,
        branchInitialStageId: seg.stageId,
        parentTier1History: [],
      },
      true,
    );
    sp.setHasDownstreamChildren(false);
    ctx.recordSpineDirtyRect(sp);
    return sp;
  };

  const cEndYaw = clamp(segC.getEndPose().yawRad, -degToRad(10), degToRad(10));
  const lEndYaw = clamp(
    Math.max(segL.getEndPose().yawRad, cEndYaw + degToRad(32)),
    cEndYaw + degToRad(28),
    degToRad(44),
  );
  const rEndYaw = clamp(
    Math.min(segR.getEndPose().yawRad, cEndYaw - degToRad(32)),
    -degToRad(44),
    cEndYaw - degToRad(28),
  );
  const hC = spawnExitContinuation(segC, cEndYaw, segL.spine, segR.spine, null);
  const hLL = spawnExitContinuation(segL, lEndYaw, segC.spine, segR.spine, hC);
  const hRL = spawnExitContinuation(segR, rEndYaw, segC.spine, segL.spine, hC, hLL);
  ctx.lookahead.setChild(segL.id, 'left', hLL);
  ctx.lookahead.setChild(segC.id, 'left', hC);
  ctx.lookahead.setChild(segR.id, 'left', hRL);
  attachTier1LookaheadSideSpur(ctx, hLL);
  attachTier1LookaheadSideSpur(ctx, hC);
  attachTier1LookaheadSideSpur(ctx, hRL);

  if (segL.spine.macroNodes.useDownstreamExt) ctx.recordDownstreamExtDirtyRect(segL.spine);
  if (segC.spine.macroNodes.useDownstreamExt) ctx.recordDownstreamExtDirtyRect(segC.spine);
  if (segR.spine.macroNodes.useDownstreamExt) ctx.recordDownstreamExtDirtyRect(segR.spine);
  segL.spine.setHasDownstreamChildren(true);
  segC.spine.setHasDownstreamChildren(true);
  segR.spine.setHasDownstreamChildren(true);
  ctx.rebuildTier1ListFromActiveNexts();

  const builtGoalH2 = ctx.builtH2Scratch;
  builtGoalH2.length = 0;
  const populateGoalH2Avoid = (avoidA: TrailSpine, avoidB: TrailSpine): void => {
    ctx.avoidSpinesScratch.length = 0;
    ctx.avoidSpinesScratch.push(avoidA, avoidB);
    for (let i = 0; i < builtGoalH2.length; i++) {
      ctx.avoidSpinesScratch.push(builtGoalH2[i]!);
    }
    ctx.appendGhostSpinesToAvoid();
  };

  const hCBisector = clamp(hC.getEndPose().yawRad, -degToRad(10), degToRad(10));
  if (!hC.isGoalStage && hC.fork.hasFork) {
    const cEnd = hC.getEndPose();
    const bhw = 0.5 * cEnd.halfWidth;
    const r0X = Math.cos(cEnd.yawRad);
    const r0Z = -Math.sin(cEnd.yawRad);
    const leftStage = ctx.requireStage(hC.fork.leftStageId ?? hC.stageId);
    const rightStage = ctx.requireStage(hC.fork.rightStageId ?? hC.stageId);

    populateGoalH2Avoid(hLL, hRL);
    const h2CR = spawnGoalHorizon2Apron(
      ctx,
      hC,
      rightStage,
      clamp(hCBisector - degToRad(10), -degToRad(26), degToRad(26)),
      hCBisector,
      ctx.avoidSpinesScratch,
      hC.branchCampaignTree,
      hC.branchProgressiveDifficulty,
      segC.stageId,
      'right',
      bhw,
      bhw * r0X,
      bhw * r0Z,
      true,
    );
    builtGoalH2.push(h2CR);
    ctx.lookahead.setChild(hC.id, 'right', h2CR);

    populateGoalH2Avoid(hLL, hRL);
    const h2CL = spawnGoalHorizon2Apron(
      ctx,
      hC,
      leftStage,
      clamp(hCBisector + degToRad(10), -degToRad(26), degToRad(26)),
      hCBisector,
      ctx.avoidSpinesScratch,
      hC.branchCampaignTree,
      hC.branchProgressiveDifficulty,
      segC.stageId,
      'left',
      bhw,
      -bhw * r0X,
      -bhw * r0Z,
      true,
    );
    builtGoalH2.push(h2CL);
    ctx.lookahead.setChild(hC.id, 'left', h2CL);
  } else {
    populateGoalH2Avoid(hLL, hRL);
    const h2C = spawnGoalHorizon2Apron(
      ctx,
      hC,
      hC.isGoalStage ? ctx.requireStage(segC.stageId) : hC.stage,
      hCBisector,
      hCBisector,
      ctx.avoidSpinesScratch,
      hC.branchCampaignTree,
      hC.branchProgressiveDifficulty,
      segC.stageId,
    );
    builtGoalH2.push(h2C);
    ctx.lookahead.setChild(hC.id, 'left', h2C);
  }

  populateGoalH2Avoid(hC, hRL);
  const h2L = spawnGoalHorizon2Apron(
    ctx,
    hLL,
    hLL.isGoalStage ? ctx.requireStage(segL.stageId) : hLL.stage,
    clamp(
      Math.max(hLL.getEndPose().yawRad, hCBisector + degToRad(34)),
      hCBisector + degToRad(28),
      degToRad(48),
    ),
    hCBisector,
    ctx.avoidSpinesScratch,
    hLL.branchCampaignTree,
    hLL.branchProgressiveDifficulty,
    segL.stageId,
  );
  builtGoalH2.push(h2L);
  ctx.lookahead.setChild(hLL.id, 'left', h2L);

  populateGoalH2Avoid(hC, hLL);
  const h2R = spawnGoalHorizon2Apron(
    ctx,
    hRL,
    hRL.isGoalStage ? ctx.requireStage(segR.stageId) : hRL.stage,
    clamp(
      Math.min(hRL.getEndPose().yawRad, hCBisector - degToRad(34)),
      -degToRad(48),
      hCBisector - degToRad(28),
    ),
    hCBisector,
    ctx.avoidSpinesScratch,
    hRL.branchCampaignTree,
    hRL.branchProgressiveDifficulty,
    segR.stageId,
  );
  builtGoalH2.push(h2R);
  ctx.lookahead.setChild(hRL.id, 'left', h2R);

  if (hLL.macroNodes.useDownstreamExt) ctx.recordDownstreamExtDirtyRect(hLL);
  if (hC.macroNodes.useDownstreamExt) ctx.recordDownstreamExtDirtyRect(hC);
  if (hRL.macroNodes.useDownstreamExt) ctx.recordDownstreamExtDirtyRect(hRL);
  hLL.setHasDownstreamChildren(true);
  hC.setHasDownstreamChildren(true);
  hRL.setHasDownstreamChildren(true);
  ctx.lookahead.rebuildTier2List();
  ctx.avoidSpinesScratch.length = 0;
  ctx.builtH2Scratch.length = 0;
}

function ensureActiveNextSegments(
  ctx: LookaheadBuilderContext,
  promoted: Readonly<LookaheadBranchSlots>,
  promotedSpurs: Readonly<LookaheadBranchSlots>,
): void {
  const endPose = ctx.curr.getEndPose();
  const currChildDepth = ctx.campaignTree ? ctx.curr.treeDepth + 1 : 0;
  if (ctx.curr.fork.hasFork) {
    const leftId = ctx.curr.fork.leftStageId ?? ctx.curr.stageId;
    const rightId = ctx.curr.fork.rightStageId ?? ctx.curr.stageId;
    const leftStage = ctx.requireStage(leftId);
    const rightStage = ctx.requireStage(rightId);
    const childForks = shouldBranchSegmentFork(currChildDepth, false, ctx.campaignTree);

    const branchHalfWidth = 0.5 * endPose.halfWidth;
    const r0X = Math.cos(endPose.yawRad);
    const r0Z = -Math.sin(endPose.yawRad);

    if (!ctx.nextLeft) {
      const segL = promoted.left
        ? new TrailSegment(
            segmentConfigFromSpine(promoted.left, 'nextLeft', ctx.curr.id, ctx.frameScratch),
          )
        : createSegment(ctx, {
            slot: 'nextLeft',
            stage: leftStage,
            parentSeed: ctx.curr.seed,
            startDistanceM: ctx.curr.startDistanceM + ctx.curr.length,
            startPosX: endPose.posX - branchHalfWidth * r0X,
            startPosY: endPose.posY,
            startPosZ: endPose.posZ - branchHalfWidth * r0Z,
            startYawRad: endPose.yawRad,
            startPitchRad: endPose.pitchRad,
            startHalfWidth: branchHalfWidth,
            prevSegmentId: ctx.curr.id,
            hasFork: childForks,
            isForkChild: true,
            forkSide: 'left',
            seamWorldX: endPose.posX,
            seamWorldY: endPose.posY,
            seamWorldZ: endPose.posZ,
            seamYawRad: endPose.yawRad,
            hasUpstreamParent: true,
            targetBranchYawRad: clamp(
              endPose.yawRad * 0.5 + degToRad(22),
              -degToRad(44),
              degToRad(44),
            ),
            bisectorYawRad: endPose.yawRad * 0.5,
            treeDepth: currChildDepth,
            isGoalStage: false,
            isFinaleGoalStage: false,
            forkContract: ctx.curr.fork.leftContract ?? null,
            forkDifficultyRole: ctx.curr.fork.leftDifficultyRole ?? 'neutral',
            parentTier1History:
              ctx.curr.isLevelEntry || ctx.curr.isGoalStage
                ? []
                : ctx.curr.tier1CooldownHistory,
          });
      ctx.nextLeft = segL;
      ctx.curr.nextLeftId = segL.id;
      if (!promoted.left) {
        ctx.recordSpineDirtyRect(segL.spine);
        maybeAttachSideSpur(ctx, segL, false);
      } else if (promotedSpurs.left !== null) {
        wrapPromotedSideSpur(ctx, segL, promotedSpurs.left);
      }
    }

    if (!ctx.nextRight) {
      ctx.avoidSpinesScratch.length = 0;
      if (ctx.nextLeft) ctx.avoidSpinesScratch.push(ctx.nextLeft.spine);
      const segR = promoted.right
        ? new TrailSegment(
            segmentConfigFromSpine(promoted.right, 'nextRight', ctx.curr.id, ctx.frameScratch),
          )
        : createSegment(ctx, {
            slot: 'nextRight',
            stage: rightStage,
            parentSeed: ctx.curr.seed,
            startDistanceM: ctx.curr.startDistanceM + ctx.curr.length,
            startPosX: endPose.posX + branchHalfWidth * r0X,
            startPosY: endPose.posY,
            startPosZ: endPose.posZ + branchHalfWidth * r0Z,
            startYawRad: endPose.yawRad,
            startPitchRad: endPose.pitchRad,
            startHalfWidth: branchHalfWidth,
            prevSegmentId: ctx.curr.id,
            hasFork: childForks,
            isForkChild: true,
            forkSide: 'right',
            seamWorldX: endPose.posX,
            seamWorldY: endPose.posY,
            seamWorldZ: endPose.posZ,
            seamYawRad: endPose.yawRad,
            hasUpstreamParent: true,
            targetBranchYawRad: clamp(
              endPose.yawRad * 0.5 - degToRad(22),
              -degToRad(44),
              degToRad(44),
            ),
            bisectorYawRad: endPose.yawRad * 0.5,
            avoidSpines: ctx.avoidSpinesScratch,
            treeDepth: currChildDepth,
            isGoalStage: false,
            isFinaleGoalStage: false,
            forkContract: ctx.curr.fork.rightContract ?? null,
            forkDifficultyRole: ctx.curr.fork.rightDifficultyRole ?? 'neutral',
            parentTier1History:
              ctx.curr.isLevelEntry || ctx.curr.isGoalStage
                ? []
                : ctx.curr.tier1CooldownHistory,
          });
      ctx.nextRight = segR;
      ctx.curr.nextRightId = segR.id;
      if (!promoted.right) {
        ctx.recordSpineDirtyRect(segR.spine);
        maybeAttachSideSpur(ctx, segR, false);
      } else if (promotedSpurs.right !== null) {
        wrapPromotedSideSpur(ctx, segR, promotedSpurs.right);
      }
    }
    ctx.curr.spine.setHasDownstreamChildren(true);
  } else if (!ctx.nextLeft) {
    const childIsGoal = isBranchChildGoalStage(
      ctx.curr.treeDepth,
      ctx.curr.isGoalStage,
      ctx.campaignTree,
    );
    const segNext = promoted.left
      ? new TrailSegment(
          segmentConfigFromSpine(
            promoted.left,
            'nextLeft',
            ctx.curr.id,
            ctx.frameScratch,
            ctx.curr.sampleSafeX(ctx.curr.length),
          ),
        )
      : createSegment(ctx, {
          slot: 'nextLeft',
          stage: childIsGoal
            ? (ctx.lookupStage(GOAL_STAGE_ID) ?? getStageDef(GOAL_STAGE_ID) ?? ctx.curr.stage)
            : ctx.curr.stage,
          parentSeed: ctx.curr.seed,
          startDistanceM: ctx.curr.startDistanceM + ctx.curr.length,
          startPosX: endPose.posX,
          startPosY: endPose.posY,
          startPosZ: endPose.posZ,
          startYawRad: endPose.yawRad,
          startPitchRad: endPose.pitchRad,
          startHalfWidth: endPose.halfWidth,
          prevSegmentId: ctx.curr.id,
          hasFork: childIsGoal
            ? false
            : ctx.campaignTree
              ? shouldBranchSegmentFork(currChildDepth, false, ctx.campaignTree)
              : true,
          isForkChild: false,
          forkSide: 'none',
          seamWorldX: endPose.posX,
          seamWorldY: endPose.posY,
          seamWorldZ: endPose.posZ,
          seamYawRad: endPose.yawRad,
          initialSafeX: childIsGoal ? 0 : ctx.curr.sampleSafeX(ctx.curr.length),
          hasUpstreamParent: true,
          treeDepth: currChildDepth,
          isGoalStage: childIsGoal,
          isFinaleGoalStage: childIsGoal && (ctx.campaignTree?.isFinaleLevel ?? false),
          parentTier1History:
            ctx.curr.isLevelEntry || ctx.curr.isGoalStage
              ? []
              : ctx.curr.tier1CooldownHistory,
        });
    ctx.nextLeft = segNext;
    ctx.curr.nextLeftId = segNext.id;
    if (!promoted.left) {
      ctx.recordSpineDirtyRect(segNext.spine);
      maybeAttachSideSpur(ctx, segNext, false);
    } else if (promotedSpurs.left !== null) {
      wrapPromotedSideSpur(ctx, segNext, promotedSpurs.left);
    }
    ctx.curr.spine.setHasDownstreamChildren(true);
  }
}

/**
 * Builds Tier-1 horizon spines in symmetric center-outward order (LR -> RL -> LL -> RR),
 * storing them in canonical left-to-right order in `ctx.lookahead`.
 * Returns `true` when approaching a Goal Stage (where Tier-2 exit aprons are also built).
 */
function populateTier1Lookahead(ctx: LookaheadBuilderContext): boolean {
  ctx.justCreatedTier1IdsScratch.clear();

  if (ctx.nextLeft?.isGoalStage) {
    const exits = spawnGoalExitSpines(ctx, ctx.nextLeft);
    const pushExitGate = (spine: TrailSpine): void => {
      const lm = createLevelEntryChapterGateLandmark(
        spine,
        ctx.frameScratch,
        ctx.pisteScratch,
      );
      if (lm !== null) {
        ctx.lookaheadLandmarks.push(lm);
      }
    };
    pushExitGate(exits.left);
    pushExitGate(exits.center);
    pushExitGate(exits.right);
    ctx.lookahead.setChild(ctx.nextLeft.id, 'left', exits.left);
    ctx.lookahead.setChild(ctx.nextLeft.id, 'center', exits.center);
    ctx.lookahead.setChild(ctx.nextLeft.id, 'right', exits.right);
    if (ctx.nextLeft.spine.macroNodes.useDownstreamExt) {
      ctx.recordDownstreamExtDirtyRect(ctx.nextLeft.spine);
    }
    ctx.nextLeft.spine.setHasDownstreamChildren(true);
    ctx.rebuildTier1ListFromActiveNexts();

    const cEndYaw = clamp(exits.center.getEndPose().yawRad, -degToRad(10), degToRad(10));
    const lEndYaw = clamp(
      Math.max(exits.left.getEndPose().yawRad, cEndYaw + degToRad(32)),
      cEndYaw + degToRad(28),
      degToRad(44),
    );
    const rEndYaw = clamp(
      Math.min(exits.right.getEndPose().yawRad, cEndYaw - degToRad(32)),
      -degToRad(44),
      cEndYaw - degToRad(28),
    );

    ctx.avoidSpinesScratch.length = 0;
    ctx.avoidSpinesScratch.push(exits.left, exits.right);
    ctx.appendGhostSpinesToAvoid();
    const apronC = spawnGoalHorizon2Apron(
      ctx,
      exits.center,
      exits.center.stage,
      cEndYaw,
      cEndYaw,
      ctx.avoidSpinesScratch,
      exits.center.branchCampaignTree,
      exits.center.branchProgressiveDifficulty,
      exits.center.stageId,
    );

    ctx.avoidSpinesScratch.length = 0;
    ctx.avoidSpinesScratch.push(exits.center, exits.right, apronC);
    ctx.appendGhostSpinesToAvoid();
    const apronL = spawnGoalHorizon2Apron(
      ctx,
      exits.left,
      exits.left.stage,
      lEndYaw,
      cEndYaw,
      ctx.avoidSpinesScratch,
      exits.left.branchCampaignTree,
      exits.left.branchProgressiveDifficulty,
      exits.left.stageId,
    );

    ctx.avoidSpinesScratch.length = 0;
    ctx.avoidSpinesScratch.push(exits.center, exits.left, apronC, apronL);
    ctx.appendGhostSpinesToAvoid();
    const apronR = spawnGoalHorizon2Apron(
      ctx,
      exits.right,
      exits.right.stage,
      rEndYaw,
      cEndYaw,
      ctx.avoidSpinesScratch,
      exits.right.branchCampaignTree,
      exits.right.branchProgressiveDifficulty,
      exits.right.stageId,
    );

    if (exits.left.macroNodes.useDownstreamExt) ctx.recordDownstreamExtDirtyRect(exits.left);
    if (exits.center.macroNodes.useDownstreamExt) ctx.recordDownstreamExtDirtyRect(exits.center);
    if (exits.right.macroNodes.useDownstreamExt) ctx.recordDownstreamExtDirtyRect(exits.right);
    exits.left.setHasDownstreamChildren(true);
    exits.center.setHasDownstreamChildren(true);
    exits.right.setHasDownstreamChildren(true);

    ctx.lookahead.setChild(exits.left.id, 'left', apronL);
    ctx.lookahead.setChild(exits.center.id, 'left', apronC);
    ctx.lookahead.setChild(exits.right.id, 'left', apronR);
    ctx.lookahead.rebuildTier2List();
    return true;
  }

  const nextL = ctx.nextLeft;
  const nextR = ctx.nextRight;
  const hasNextLFork = nextL !== null && !nextL.isGoalStage && nextL.fork.hasFork;
  const hasNextRFork = nextR !== null && !nextR.isGoalStage && nextR.fork.hasFork;
  const t1CenterYaw = clamp(
    0.25 *
      ((nextL ? nextL.getEndPose().yawRad : 0) + (nextR ? nextR.getEndPose().yawRad : 0)),
    -degToRad(5),
    degToRad(5),
  );

  let createdLL: TrailSpine | null = null;
  let createdLR: TrailSpine | null = null;
  let createdRL: TrailSpine | null = null;

  if (nextL && hasNextLFork && !ctx.lookahead.getChild(nextL.id, 'right')) {
    ctx.avoidSpinesScratch.length = 0;
    if (nextR) ctx.avoidSpinesScratch.push(nextR.spine);
    ctx.appendGhostSpinesToAvoid();
    const lrMaxYaw = nextR ? degToRad(38) : degToRad(44);
    const lrTargetYaw = nextR ? t1CenterYaw + degToRad(14) : t1CenterYaw - degToRad(22);
    const lrBisector = nextR ? t1CenterYaw + degToRad(26) : t1CenterYaw;
    createdLR = spawnForkChildSpine(
      ctx,
      nextL,
      'right',
      ctx.avoidSpinesScratch,
      lrMaxYaw,
      lrTargetYaw,
      lrBisector,
      true,
    );
    ctx.lookahead.setChild(nextL.id, 'right', createdLR);
    attachTier1LookaheadSideSpur(ctx, createdLR);
    ctx.justCreatedTier1IdsScratch.add(createdLR.id);
  }
  if (nextR && hasNextRFork && !ctx.lookahead.getChild(nextR.id, 'left')) {
    ctx.avoidSpinesScratch.length = 0;
    if (createdLR) ctx.avoidSpinesScratch.push(createdLR);
    if (nextL) ctx.avoidSpinesScratch.push(nextL.spine);
    ctx.appendGhostSpinesToAvoid();
    createdRL = spawnForkChildSpine(
      ctx,
      nextR,
      'left',
      ctx.avoidSpinesScratch,
      degToRad(38),
      t1CenterYaw - degToRad(14),
      t1CenterYaw - degToRad(26),
      true,
    );
    ctx.lookahead.setChild(nextR.id, 'left', createdRL);
    attachTier1LookaheadSideSpur(ctx, createdRL);
    ctx.justCreatedTier1IdsScratch.add(createdRL.id);
  }
  if (nextL && hasNextLFork && !ctx.lookahead.getChild(nextL.id, 'left')) {
    ctx.avoidSpinesScratch.length = 0;
    if (createdLR) ctx.avoidSpinesScratch.push(createdLR);
    if (createdRL) ctx.avoidSpinesScratch.push(createdRL);
    if (nextR) ctx.avoidSpinesScratch.push(nextR.spine);
    ctx.appendGhostSpinesToAvoid();
    const llMaxYaw = nextR ? degToRad(55) : degToRad(44);
    const llTargetYaw = nextR ? t1CenterYaw + degToRad(38) : t1CenterYaw + degToRad(22);
    const llBisector = nextR ? t1CenterYaw + degToRad(26) : t1CenterYaw;
    createdLL = spawnForkChildSpine(
      ctx,
      nextL,
      'left',
      ctx.avoidSpinesScratch,
      llMaxYaw,
      llTargetYaw,
      llBisector,
      true,
    );
    ctx.lookahead.setChild(nextL.id, 'left', createdLL);
    attachTier1LookaheadSideSpur(ctx, createdLL);
    ctx.justCreatedTier1IdsScratch.add(createdLL.id);
  }
  if (nextR && hasNextRFork && !ctx.lookahead.getChild(nextR.id, 'right')) {
    ctx.avoidSpinesScratch.length = 0;
    if (createdRL) ctx.avoidSpinesScratch.push(createdRL);
    if (createdLR) ctx.avoidSpinesScratch.push(createdLR);
    if (createdLL) ctx.avoidSpinesScratch.push(createdLL);
    if (nextL) ctx.avoidSpinesScratch.push(nextL.spine);
    ctx.appendGhostSpinesToAvoid();
    const createdRR = spawnForkChildSpine(
      ctx,
      nextR,
      'right',
      ctx.avoidSpinesScratch,
      degToRad(55),
      t1CenterYaw - degToRad(38),
      t1CenterYaw - degToRad(26),
      true,
    );
    ctx.lookahead.setChild(nextR.id, 'right', createdRR);
    attachTier1LookaheadSideSpur(ctx, createdRR);
    ctx.justCreatedTier1IdsScratch.add(createdRR.id);
  }

  if (nextL && !nextL.isGoalStage && !hasNextLFork && !ctx.lookahead.getChild(nextL.id, 'left')) {
    ctx.avoidSpinesScratch.length = 0;
    if (createdRL) ctx.avoidSpinesScratch.push(createdRL);
    if (nextR) ctx.avoidSpinesScratch.push(nextR.spine);
    ctx.appendGhostSpinesToAvoid();
    createdLL = spawnStraightContinuationSpine(
      ctx,
      nextL,
      ctx.avoidSpinesScratch,
      degToRad(44),
      nextR ? t1CenterYaw + degToRad(24) : t1CenterYaw,
      t1CenterYaw,
      true,
    );
    ctx.lookahead.setChild(nextL.id, 'left', createdLL);
    ctx.lookahead.setChild(nextL.id, 'right', null);
    attachTier1LookaheadSideSpur(ctx, createdLL);
    ctx.justCreatedTier1IdsScratch.add(createdLL.id);
  }
  if (nextR && !nextR.isGoalStage && !hasNextRFork && !ctx.lookahead.getChild(nextR.id, 'left')) {
    ctx.avoidSpinesScratch.length = 0;
    if (createdLL) ctx.avoidSpinesScratch.push(createdLL);
    if (nextL) ctx.avoidSpinesScratch.push(nextL.spine);
    ctx.appendGhostSpinesToAvoid();
    createdRL = spawnStraightContinuationSpine(
      ctx,
      nextR,
      ctx.avoidSpinesScratch,
      degToRad(44),
      t1CenterYaw - degToRad(24),
      t1CenterYaw,
      true,
    );
    ctx.lookahead.setChild(nextR.id, 'left', createdRL);
    ctx.lookahead.setChild(nextR.id, 'right', null);
    attachTier1LookaheadSideSpur(ctx, createdRL);
    ctx.justCreatedTier1IdsScratch.add(createdRL.id);
  }

  if (nextL?.isGoalStage) {
    nextL.spine.setHasDownstreamChildren(false);
  } else if (nextL && ctx.lookahead.hasChildren(nextL.id)) {
    if (nextL.spine.macroNodes.useDownstreamExt) {
      ctx.recordDownstreamExtDirtyRect(nextL.spine);
    }
    nextL.spine.setHasDownstreamChildren(true);
  }
  if (nextR?.isGoalStage) {
    nextR.spine.setHasDownstreamChildren(false);
  } else if (nextR && ctx.lookahead.hasChildren(nextR.id)) {
    if (nextR.spine.macroNodes.useDownstreamExt) {
      ctx.recordDownstreamExtDirtyRect(nextR.spine);
    }
    nextR.spine.setHasDownstreamChildren(true);
  }

  ctx.rebuildTier1ListFromActiveNexts();
  ctx.avoidSpinesScratch.length = 0;
  return false;
}

/**
 * Builds Tier-2 horizon spines in symmetric center-outward order with ghost-boundary
 * anti-collision shifting: 2-rib straight (State 1), 4-rib umbrella (State 2), or
 * 8-rib umbrella LRR -> RLL -> LRL -> RLR -> LLR -> RRL -> LLL -> RRR (State 3).
 */
function populateTier2Lookahead(ctx: LookaheadBuilderContext): void {
  const hLL: TrailSpine | null = ctx.nextLeft
    ? ctx.lookahead.getChild(ctx.nextLeft.id, 'left')
    : null;
  const hLR: TrailSpine | null = ctx.nextLeft
    ? ctx.lookahead.getChild(ctx.nextLeft.id, 'right')
    : null;
  const hRL: TrailSpine | null = ctx.nextRight
    ? ctx.lookahead.getChild(ctx.nextRight.id, 'left')
    : null;
  const hRR: TrailSpine | null = ctx.nextRight
    ? ctx.lookahead.getChild(ctx.nextRight.id, 'right')
    : null;

  const builtH2 = ctx.builtH2Scratch;
  builtH2.length = 0;
  const tier1 = ctx.lookahead.tier1Spines;

  const populateTier2AvoidSpines = (parent: TrailSpine, twin: TrailSpine | null): void => {
    ctx.avoidSpinesScratch.length = 0;
    if (twin) {
      ctx.avoidSpinesScratch.push(twin);
    }
    for (let i = 0; i < builtH2.length; i++) {
      const sp = builtH2[i]!;
      if (sp !== twin) ctx.avoidSpinesScratch.push(sp);
    }
    for (let i = 0; i < tier1.length; i++) {
      const sp = tier1[i]!;
      if (sp !== parent) ctx.avoidSpinesScratch.push(sp);
    }
    for (let i = 0; i < ctx.ghostSpines.length; i++) {
      const sp = ctx.ghostSpines[i]!;
      if (!sp.isSideSpur) ctx.avoidSpinesScratch.push(sp);
    }
  };

  const spawnTier2Fork = (
    parent: TrailSpine,
    side: 'left' | 'right',
    twin: TrailSpine | null,
    maxBranchYawRad: number,
    targetBranchYawRad: number,
    bisectorYawRad: number,
  ): TrailSpine | null => {
    if (parent.isGoalStage || !parent.fork.hasFork) return null;
    const existing = ctx.lookahead.getChild(parent.id, side);
    if (existing) {
      builtH2.push(existing);
      return existing;
    }
    populateTier2AvoidSpines(parent, twin);
    const child = spawnForkChildSpine(
      ctx,
      parent,
      side,
      ctx.avoidSpinesScratch,
      maxBranchYawRad,
      targetBranchYawRad,
      bisectorYawRad,
    );
    ctx.lookahead.setChild(parent.id, side, child);
    builtH2.push(child);
    return child;
  };

  const spawnTier2Straight = (
    parent: TrailSpine,
    slot: LookaheadSlot,
    maxBranchYawRad: number,
    targetBranchYawRad: number,
    bisectorYawRad: number,
  ): TrailSpine | null => {
    if (parent.isGoalStage || parent.fork.hasFork) return null;
    const existing = ctx.lookahead.getChild(parent.id, slot);
    if (existing) {
      builtH2.push(existing);
      return existing;
    }
    populateTier2AvoidSpines(parent, null);
    const child = spawnStraightContinuationSpine(
      ctx,
      parent,
      ctx.avoidSpinesScratch,
      maxBranchYawRad,
      targetBranchYawRad,
      bisectorYawRad,
    );
    ctx.lookahead.setChild(parent.id, slot, child);
    builtH2.push(child);
    return child;
  };

  let parentYawSum = 0;
  for (let i = 0; i < tier1.length; i++) {
    parentYawSum += tier1[i]!.getEndPose().yawRad;
  }
  const t2Shift =
    tier1.length > 0 ? clamp((parentYawSum / tier1.length) * 0.22, -degToRad(4), degToRad(4)) : 0;

  if (
    hRL === null &&
    hRR === null &&
    hLL &&
    hLR &&
    !hLL.isGoalStage &&
    !hLR.isGoalStage &&
    !hLL.fork.hasFork &&
    !hLR.fork.hasFork
  ) {
    // State 1 (2 straight continuations after an imminent fork): keep wide non-crossing continuation ribs
    spawnTier2Straight(
      ctx.lookahead.getChild(ctx.nextLeft!.id, 'left')!,
      'left',
      degToRad(46),
      clamp(t2Shift + degToRad(24), -degToRad(42), degToRad(42)),
      t2Shift,
    );
    spawnTier2Straight(
      ctx.lookahead.getChild(ctx.nextLeft!.id, 'right')!,
      'left',
      degToRad(46),
      clamp(t2Shift - degToRad(24), -degToRad(42), degToRad(42)),
      t2Shift,
    );
  } else if (
    hLR === null &&
    hRR === null &&
    hLL &&
    hRL &&
    !hLL.isGoalStage &&
    !hRL.isGoalStage &&
    hLL.fork.hasFork &&
    hRL.fork.hasFork
  ) {
    // State 2 (2 half-2 parents ready to fork): symmetric 4-rib center-outward umbrella fan
    const llrT = clamp(t2Shift + degToRad(16), -degToRad(22), degToRad(22));
    const rllT = clamp(t2Shift - degToRad(16), -degToRad(22), degToRad(22));
    const lllT = clamp(t2Shift + degToRad(40), -degToRad(46), degToRad(46));
    const rlrT = clamp(t2Shift - degToRad(40), -degToRad(46), degToRad(46));
    const h2LLR = spawnTier2Fork(hLL, 'right', null, degToRad(36), llrT, t2Shift + degToRad(28));
    const h2RLL = spawnTier2Fork(hRL, 'left', null, degToRad(36), rllT, t2Shift - degToRad(28));
    spawnTier2Fork(hLL, 'left', h2LLR, degToRad(50), lllT, t2Shift + degToRad(28));
    spawnTier2Fork(hRL, 'right', h2RLL, degToRad(50), rlrT, t2Shift - degToRad(28));
  } else {
    // 8-rib umbrella targets: strictly ordered left-to-right (+47 > +34 > +17 > +5 > -5 > -17 > -34 > -47 deg)
    // Wide 17 deg cousin gaps (LLR-LRL, RLR-RRL) + 10 deg center gap (LRR-RLL) + 12-13 deg twin splits.
    const lllT = clamp(t2Shift + degToRad(47), -degToRad(49), degToRad(49));
    const llrT = clamp(t2Shift + degToRad(34), -degToRad(38), degToRad(38));
    const lrlT = clamp(t2Shift + degToRad(17), -degToRad(22), degToRad(22));
    const lrrT = clamp(t2Shift + degToRad(5), -degToRad(16), degToRad(16));
    const rllT = clamp(t2Shift - degToRad(5), -degToRad(16), degToRad(16));
    const rlrT = clamp(t2Shift - degToRad(17), -degToRad(22), degToRad(22));
    const rrlT = clamp(t2Shift - degToRad(34), -degToRad(38), degToRad(38));
    const rrrT = clamp(t2Shift - degToRad(47), -degToRad(49), degToRad(49));

    // Strictly center-outward build order: LRR -> RLL -> LRL -> RLR -> LLR -> RRL -> LLL -> RRR.
    let h2LRR: TrailSpine | null = null;
    let h2RLL: TrailSpine | null = null;
    if (hLR && !hLR.isGoalStage && hLR.fork.hasFork) {
      h2LRR = spawnTier2Fork(hLR, 'right', null, degToRad(36), lrrT, 0.5 * (lrlT + lrrT));
    }
    if (hRL && !hRL.isGoalStage && hRL.fork.hasFork) {
      h2RLL = spawnTier2Fork(hRL, 'left', null, degToRad(36), rllT, 0.5 * (rllT + rlrT));
    }
    if (hLR && !hLR.isGoalStage) {
      if (hLR.fork.hasFork) {
        spawnTier2Fork(hLR, 'left', h2LRR, degToRad(42), lrlT, 0.5 * (lrlT + lrrT));
      } else {
        spawnTier2Straight(hLR, 'left', degToRad(42), lrlT, 0.5 * (lrlT + lrrT));
      }
    }
    if (hRL && !hRL.isGoalStage && hRL.fork.hasFork) {
      spawnTier2Fork(hRL, 'right', h2RLL, degToRad(42), rlrT, 0.5 * (rllT + rlrT));
    }
    let h2LLR: TrailSpine | null = null;
    if (hLL && !hLL.isGoalStage) {
      if (hLL.fork.hasFork) {
        h2LLR = spawnTier2Fork(hLL, 'right', null, degToRad(46), llrT, 0.5 * (lllT + llrT));
      } else {
        spawnTier2Straight(hLL, 'left', degToRad(50), 0.5 * (lllT + llrT), 0.5 * (lllT + llrT));
      }
    }
    let h2RRL: TrailSpine | null = null;
    if (hRR && !hRR.isGoalStage) {
      if (hRR.fork.hasFork) {
        h2RRL = spawnTier2Fork(hRR, 'left', null, degToRad(46), rrlT, 0.5 * (rrlT + rrrT));
      } else {
        spawnTier2Straight(hRR, 'right', degToRad(50), 0.5 * (rrlT + rrrT), 0.5 * (rrlT + rrrT));
      }
    }
    if (hLL && !hLL.isGoalStage && hLL.fork.hasFork) {
      spawnTier2Fork(hLL, 'left', h2LLR, degToRad(55), lllT, 0.5 * (lllT + llrT));
    }
    if (hRR && !hRR.isGoalStage && hRR.fork.hasFork) {
      spawnTier2Fork(hRR, 'right', h2RRL, degToRad(55), rrrT, 0.5 * (rrlT + rrrT));
    }

    if (hLL?.isGoalStage || hRL?.isGoalStage) {
      const nextCfg = buildGoalBranchConfigs(ctx.campaignTree?.levelNumber ?? 1).next;
      const nextStage = ctx.requireStage(nextCfg.startStageId);
      if (hLL?.isGoalStage && !ctx.lookahead.getChild(hLL.id, 'left')) {
        populateTier2AvoidSpines(hLL, null);
        const lGoalYaw = clamp(hLL.getEndPose().yawRad, -degToRad(44), degToRad(44));
        const apron = spawnGoalHorizon2Apron(
          ctx,
          hLL,
          nextStage,
          lGoalYaw,
          t2Shift,
          ctx.avoidSpinesScratch,
          nextCfg.campaignTree,
          nextCfg.progressiveDifficulty,
          nextCfg.startStageId,
        );
        builtH2.push(apron);
        ctx.lookahead.setChild(hLL.id, 'left', apron);
      }
      if (hRL?.isGoalStage && !ctx.lookahead.getChild(hRL.id, 'right')) {
        populateTier2AvoidSpines(hRL, null);
        const rGoalYaw = clamp(hRL.getEndPose().yawRad, -degToRad(44), degToRad(44));
        const apron = spawnGoalHorizon2Apron(
          ctx,
          hRL,
          nextStage,
          rGoalYaw,
          t2Shift,
          ctx.avoidSpinesScratch,
          nextCfg.campaignTree,
          nextCfg.progressiveDifficulty,
          nextCfg.startStageId,
        );
        builtH2.push(apron);
        ctx.lookahead.setChild(hRL.id, 'right', apron);
      }
    }
  }

  for (let i = 0; i < tier1.length; i++) {
    const parent = tier1[i]!;
    if (ctx.lookahead.hasChildren(parent.id)) {
      if (parent.macroNodes.useDownstreamExt && !ctx.justCreatedTier1IdsScratch.has(parent.id)) {
        ctx.recordDownstreamExtDirtyRect(parent);
      }
      parent.setHasDownstreamChildren(true);
    }
  }

  ctx.lookahead.rebuildTier2List();
  ctx.avoidSpinesScratch.length = 0;
  ctx.builtH2Scratch.length = 0;
}
