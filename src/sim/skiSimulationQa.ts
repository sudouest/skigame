import type { EventBus } from '../core/eventBus';
import { clamp } from '../core/math';
import { LEVEL_TRANSITION_TUNING } from '../content/campaignLevels';
import type { GameplayTuning } from '../content/gameplayTuning';
import { getAllPresents, PRESENT_COMMON } from '../content/presents';
import type { SkierDef, WeatherProfile } from '../content/types';
import type { AirliftController } from './airliftController';
import type { CameraRig } from './cameraRig';
import type { CampaignController } from './campaignController';
import type { CollisionSystem } from './collisionSystem';
import {
  createSpineFrameOut,
  createSpineProjectionOut,
  SPEED_PATCH_KIND_HALFPIPE_FLOOR,
  SPEED_PATCH_KIND_OPEN_TRAIL,
  type SimEventMap,
  type SpineFrameOut,
  type SpineProjectionOut,
  type SurfaceSample,
} from './contracts';
import type { DaylightClockController, DaylightClockState } from './daylightClockController';
import type { DebugDrawBuffer } from './debugDrawBuffer';
import type { EntityPools } from './entityPools';
import type { LevelTransitionController } from './levelTransitionController';
import type { MountainField } from './mountainField';
import type { WorldContactSolver } from './physics/worldContactSolver';
import { copySkierPose, type MutableSkierPose, type SkiPhysics } from './skiPhysics';
import { resolveRunModePolicy } from './runModePolicy';
import type { MountainSurfaceSampler } from './surfaceSampler';
import type { TrailSegment } from './trailSegment';
import { createSpurPeelOffRangeOut, findSpurPeelOffRange } from './trailSpine';
import { DEFAULT_FORK_PRUNE_DISTANCE_M, type TrailWindow } from './trailWindow';
import {
  evaluateAngelCameraWeight,
  evaluateWhiteoutClosingIntensity,
  evaluateWhiteoutOpeningFrame,
  type WhiteoutOpeningSample,
} from './transitionCurves';

export type QASeekFeature =
  | 'ramp'
  | 'fork'
  | 'divider'
  | 'delivery'
  | 'slalom'
  | 'bear'
  | 'ice'
  | 'powder'
  | 'chapter-gate'
  | 'terrain-feature'
  | 'sideSpur'
  | 'speed-patch'
  | 'present';

export type QAWhiteoutPhase = 'closing' | 'hold' | 'opening-dawn' | 'opening-late';

export interface QASeekFeatureOptions {
  readonly stationary?: boolean;
  readonly initialSpeedMps?: number;
  readonly maxHops?: number;
}

export interface SkiSimulationQaState extends DaylightClockState {
  maxCarryCapacity: number;
  goldenGlowRemainingSec: number;
  activeGoldenGlowMultiplier: number;
  speedBoostRemainingSec: number;
  speedBoostIntensity: number;
  carriedCount: number;
  readonly carriedPresentDefIds: string[];
  readonly carriedPresentPoints: Int32Array;
  readonly carriedPresentTimeSec: Int16Array;
  readonly carriedPresentGlowing: Uint8Array;
  readonly prevSkier: MutableSkierPose;
  readonly currSkier: MutableSkierPose;
  readonly surfaceSample: SurfaceSample;
  skierState: 'skiing' | 'wipeout' | 'recovering' | 'airlift';
  wipeoutTimerSec: number;
  invulnerableTimerSec: number;
  wipeoutInvulnerable: boolean;
  score: number;
  activeStageId: string;
  deliveredTotal: number;
  goldenPickupsTotal: number;
}

export interface SkiSimulationQaHost {
  readonly state: SkiSimulationQaState;
  readonly trailWindow: TrailWindow;
  readonly pools: EntityPools;
  readonly mountainField: MountainField;
  readonly surfaceSampler: MountainSurfaceSampler;
  readonly cameraRig: CameraRig;
  readonly collisionSystem: CollisionSystem;
  readonly airliftController: AirliftController;
  readonly campaignController: CampaignController;
  readonly levelTransition: LevelTransitionController;
  readonly daylightClock: DaylightClockController;
  readonly physics: SkiPhysics;
  readonly contactSolver: WorldContactSolver;
  readonly debugDrawBuffer: DebugDrawBuffer;
  readonly eventBus: EventBus<SimEventMap>;
  readonly gameplayTuning: GameplayTuning;
  readonly maxCarryCapacity: number;
  readonly rebaseThresholdM: number;
  readonly frameScratch: SpineFrameOut;
  readonly projScratch: SpineProjectionOut;
  readonly openingScratch: WhiteoutOpeningSample;
  readonly evGoldenGlow: {
    source: 'slalom_gate';
    durationSec: number;
    pointMultiplier: number;
    worldX: number;
    worldY: number;
    worldZ: number;
  };
  isDisposed(): boolean;
  getSkierDef(): SkierDef;
  setAwaitingStartPushOff(value: boolean): void;
  setQaLockedSunsetProgress(ratio: number | null): void;
  clearPendingGateAndGoalFlags(): void;
  setPhysicsInGoalStage(inGoal: boolean): void;
  pruneAndSyncPools(prunedIds: readonly number[]): void;
  syncWeatherImmediate(target: WeatherProfile): void;
  performOriginRebase(dx: number, dy: number, dz: number): void;
  syncPushOffState(): void;
  onExecutePendingWorldSwap(): void;
  emitGoalReached(): void;
}

export function createQaScratches(): Pick<
  SkiSimulationQaHost,
  'frameScratch' | 'projScratch' | 'openingScratch' | 'evGoldenGlow'
> {
  return {
    frameScratch: createSpineFrameOut(),
    projScratch: createSpineProjectionOut(),
    openingScratch: { whiteout: 0, daylight: 0, dropAltitudeM: 0 },
    evGoldenGlow: {
      source: 'slalom_gate',
      durationSec: 0,
      pointMultiplier: 2,
      worldX: 0,
      worldY: 0,
      worldZ: 0,
    },
  };
}

export function setClockElapsedRatioForQA(host: SkiSimulationQaHost, elapsedRatio01: number): void {
  if (host.isDisposed()) return;
  const ratio = clamp(Number.isFinite(elapsedRatio01) ? elapsedRatio01 : 0, 0, 1);
  if (host.state.clockEnabled) {
    host.daylightClock.setClockElapsedRatio(ratio, host.state, host.campaignController);
  }
  host.state.sunsetProgress = ratio;
  host.setQaLockedSunsetProgress(ratio);
}

export function setCarriedPresentsCountForQA(host: SkiSimulationQaHost, count: number): void {
  if (host.isDisposed()) return;
  const s = host.state;
  const target = clamp(Math.floor(Number.isFinite(count) ? count : 0), 0, s.maxCarryCapacity);
  const catalog = getAllPresents();
  const isGlowing = s.goldenGlowRemainingSec > 0;
  const mult = isGlowing ? s.activeGoldenGlowMultiplier : 1;

  for (let i = 0; i < target; i++) {
    const def = catalog[i % catalog.length] ?? PRESENT_COMMON;
    s.carriedPresentDefIds[i] = def.id;
    s.carriedPresentPoints[i] = Math.round(def.basePoints * mult);
    s.carriedPresentTimeSec[i] = def.timeBonusSec;
    s.carriedPresentGlowing[i] = isGlowing ? 1 : 0;
  }
  for (let i = target; i < host.maxCarryCapacity; i++) {
    s.carriedPresentDefIds[i] = '';
    s.carriedPresentPoints[i] = 0;
    s.carriedPresentTimeSec[i] = 0;
    s.carriedPresentGlowing[i] = 0;
  }
  s.carriedCount = target;
  host.collisionSystem.recomputePendingTotals();
}

export function setLevelScoreForQA(
  host: SkiSimulationQaHost,
  levelScore: number,
  deliveredCount?: number,
): void {
  if (host.isDisposed() || !host.campaignController.state.active) return;
  const clamped = Math.max(0, Math.round(Number.isFinite(levelScore) ? levelScore : 0));
  const s = host.state;
  const snapshot = host.campaignController.getSnapshot();
  s.score = snapshot.score + clamped;
  if (deliveredCount !== undefined && Number.isFinite(deliveredCount)) {
    s.deliveredTotal = snapshot.deliveredTotal + Math.max(0, Math.round(deliveredCount));
  } else if (clamped > 0 && s.deliveredTotal === snapshot.deliveredTotal) {
    s.deliveredTotal = snapshot.deliveredTotal + Math.max(1, Math.round(clamped / 250));
  }
  host.campaignController.syncTotals(s.score, s.deliveredTotal, s.goldenPickupsTotal);
}

export function setGoldenGlowForQA(
  host: SkiSimulationQaHost,
  durationSec: number,
  pointMultiplier?: number,
): void {
  if (host.isDisposed()) return;
  const sec = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
  const resolvedMult =
    pointMultiplier !== undefined && Number.isFinite(pointMultiplier) && pointMultiplier >= 1
      ? pointMultiplier
      : host.gameplayTuning.goldenGlow.pointMultiplier;
  host.state.goldenGlowRemainingSec = sec;
  host.state.activeGoldenGlowMultiplier = sec > 0 ? resolvedMult : 1;
  if (sec > 0) {
    const curr = host.state.currSkier;
    const ev = host.evGoldenGlow;
    ev.source = 'slalom_gate';
    ev.durationSec = sec;
    ev.pointMultiplier = host.state.activeGoldenGlowMultiplier;
    ev.worldX = curr.posX;
    ev.worldY = curr.posY;
    ev.worldZ = curr.posZ;
    host.eventBus.emit('GOLDEN_GLOW_ACTIVATED', ev);
  }
}

export function triggerImpactForQA(host: SkiSimulationQaHost, kind: 'stumble' | 'wipeout'): void {
  if (host.isDisposed()) return;
  host.setAwaitingStartPushOff(false);
  host.state.skierState = 'skiing';
  host.state.invulnerableTimerSec = 0;
  host.state.wipeoutInvulnerable = false;
  if (kind === 'stumble') {
    host.collisionSystem.triggerImpact('qa_stumble', 'stumble', 1, 0.72, 'local');
  } else {
    host.collisionSystem.triggerImpact('qa_wipeout', 'wipeout', 'all', 0.25, 'local');
  }
  host.syncPushOffState();
}

export function setWhiteoutPhaseForQA(host: SkiSimulationQaHost, phase: QAWhiteoutPhase): void {
  if (host.isDisposed()) return;
  const { levelTransition, campaignController, daylightClock, state } = host;
  levelTransition.cancel(campaignController);
  daylightClock.cancelDawnSweep();

  const tuning = LEVEL_TRANSITION_TUNING;
  const dt = 1 / 60;
  if (resolveRunModePolicy(state.gameMode).tracksCampaignProgress && campaignController.state.active) {
    levelTransition.beginTimeout(campaignController, host.eventBus);
    if (phase === 'closing') {
      const targetSec = tuning.timeoutClosingSec * 0.55;
      for (let elapsed = 0; elapsed < targetSec && levelTransition.isClosing(); ) {
        const stepDt = Math.min(dt, targetSec - elapsed);
        levelTransition.stepClosing(stepDt, campaignController, host.onExecutePendingWorldSwap);
        elapsed += stepDt;
      }
    } else {
      for (let guard = 0; levelTransition.isClosing() && guard < 400; guard++) {
        if (levelTransition.stepClosing(dt, campaignController, host.onExecutePendingWorldSwap)) {
          break;
        }
      }
      if (phase === 'hold') {
        const targetHold = tuning.timeoutHoldSec * 0.5;
        for (let elapsed = 0; elapsed < targetHold && levelTransition.isHolding(); ) {
          const stepDt = Math.min(dt, targetHold - elapsed);
          levelTransition.stepHold(stepDt, campaignController);
          elapsed += stepDt;
        }
      } else {
        for (let guard = 0; levelTransition.isHolding() && guard < 200; guard++) {
          levelTransition.stepHold(dt, campaignController);
        }
        const targetOpen = tuning.timeoutOpeningSec * (phase === 'opening-dawn' ? 0.25 : 0.72);
        for (let elapsed = 0; elapsed < targetOpen && levelTransition.getPhase() === 'opening'; ) {
          const stepDt = Math.min(dt, targetOpen - elapsed);
          levelTransition.stepOpening(stepDt, campaignController);
          elapsed += stepDt;
        }
      }
    }
  } else {
    const curr = state.currSkier;
    const lvl = campaignController.levelDef;
    campaignController.setTransitionContext(
      'timeout',
      'whiteout_angels',
      phase === 'closing' ? 'whiteout' : 'angels',
      lvl.levelNumber,
      lvl.name,
      lvl.band,
      1,
      state.score,
    );
    campaignController.setTransitionAngelAnchor(curr.posX, state.surfaceSample.groundY, curr.posZ);
    if (phase === 'closing') {
      const closeP = 0.55;
      campaignController.setTransitionFrame('closing', 'whiteout', closeP);
      campaignController.setTransitionWhiteout(evaluateWhiteoutClosingIntensity(closeP));
      campaignController.setTransitionWhiteoutDaylight(0);
      campaignController.setTransitionAngelState('none', 0, 0);
    } else if (phase === 'hold') {
      campaignController.setTransitionFrame('hold', 'angels', 0.5);
      campaignController.setTransitionWhiteout(1);
      campaignController.setTransitionWhiteoutDaylight(0);
      campaignController.setTransitionAngelState('descending', 0, tuning.angelDropHeightM);
    } else {
      const openP = phase === 'opening-dawn' ? 0.25 : 0.72;
      const sample = evaluateWhiteoutOpeningFrame(openP, host.openingScratch);
      campaignController.setTransitionFrame('opening', 'angels', openP);
      campaignController.setTransitionWhiteout(sample.whiteout);
      campaignController.setTransitionWhiteoutDaylight(sample.daylight);
      campaignController.setTransitionAngelState('descending', openP, sample.dropAltitudeM);
    }
  }

  const tr = campaignController.state.transition;
  const curr = state.currSkier;
  const dropAlt = tr.angelPhase === 'descending' ? tr.dropAltitudeM : 0;
  curr.posY = state.surfaceSample.groundY + dropAlt;
  curr.grounded = dropAlt <= 0.01;
  curr.contactWeight = curr.grounded ? 1 : 0;
  if (phase !== 'closing') {
    curr.velX = 0;
    curr.velY = 0;
    curr.velZ = 0;
    curr.speed = 0;
  }
  copySkierPose(curr, state.prevSkier);
  host.contactSolver.teleportCharacter(curr.posX, curr.posY, curr.posZ, curr.velX, curr.velY, curr.velZ);
  host.physics.syncSolverPose(curr.posX, curr.posY, curr.posZ);
  const angelWeight = evaluateAngelCameraWeight(tr.phase, tr.angelPhase, tr.angelProgress);
  host.cameraRig.reset(
    curr,
    state.surfaceSample,
    host.surfaceSampler,
    angelWeight,
    host.pools.structures,
    host.pools.hazards,
    host.trailWindow,
    host.pools.decks,
  );
  host.debugDrawBuffer.update(host.trailWindow, host.pools, curr, state.surfaceSample);
  host.syncPushOffState();
}

function advanceTrailWindowToSegment(host: SkiSimulationQaHost, seg: TrailSegment, advS: number): void {
  seg.sampleSpineFrame(advS, host.frameScratch);
  const res = host.trailWindow.updateProgression(
    seg.id,
    advS,
    DEFAULT_FORK_PRUNE_DISTANCE_M,
    host.frameScratch.posX,
    host.frameScratch.posZ,
  );
  if (res.prunedIds.length > 0) {
    host.pruneAndSyncPools(res.prunedIds);
  }
  if (
    resolveRunModePolicy(host.state.gameMode).tracksCampaignProgress &&
    host.campaignController.state.active &&
    !host.campaignController.state.inGoalStage &&
    !host.trailWindow.curr.isGoalStage
  ) {
    host.campaignController.recordTraversedSegmentMaxScore(
      host.trailWindow.curr.id,
      host.trailWindow.curr.forkBenchmarkMaxPoints,
    );
  }
}

function applySkierPlacementAndReset(
  host: SkiSimulationQaHost,
  seg: TrailSegment,
  speedMps: number,
  stationary: boolean,
  syncWeather: boolean,
): void {
  const { state } = host;
  const curr = state.currSkier;
  const surf = state.surfaceSample;
  curr.headingRad = Math.atan2(-surf.tangentX, -surf.tangentZ);
  const actualSpeed = stationary ? 0 : Math.max(0, speedMps);
  curr.velX = surf.tangentX * actualSpeed;
  curr.velY = surf.tangentY * actualSpeed;
  curr.velZ = surf.tangentZ * actualSpeed;
  curr.carveAngleRad = 0;
  curr.pitchRad = Math.asin(clamp(surf.tangentY, -0.9, 0.9));
  curr.speed = actualSpeed;
  curr.groundY = surf.groundY;
  curr.normalX = surf.normalX;
  curr.normalY = surf.normalY;
  curr.normalZ = surf.normalZ;
  curr.grounded = true;
  curr.contactWeight = 1;
  curr.braking = false;
  curr.brakeAmount = 0;
  curr.tuckAmount = 0;
  curr.walking = false;
  curr.walkPhaseRad = 0;

  state.skierState = 'skiing';
  state.wipeoutTimerSec = 0;
  state.invulnerableTimerSec = 0;
  state.wipeoutInvulnerable = false;
  state.speedBoostRemainingSec = 0;
  state.speedBoostIntensity = 0;
  host.airliftController.resetAll();
  host.physics.reset();
  host.contactSolver.syncWorld(
    curr.posX,
    curr.posY,
    curr.posZ,
    1 / 60,
    host.mountainField,
    host.pools,
    true,
  );
  host.contactSolver.teleportCharacter(curr.posX, curr.posY, curr.posZ, curr.velX, curr.velY, curr.velZ);
  host.physics.syncSolverPose(curr.posX, curr.posY, curr.posZ);
  copySkierPose(curr, state.prevSkier);
  state.activeStageId = seg.stageId;
  if (syncWeather) {
    host.syncWeatherImmediate(seg.stage.weather);
  }
  host.cameraRig.reset(
    curr,
    surf,
    host.surfaceSampler,
    0,
    host.pools.structures,
    host.pools.hazards,
    host.trailWindow,
    host.pools.decks,
  );

  const thresh = host.rebaseThresholdM;
  if (Math.abs(curr.posX) >= thresh || Math.abs(curr.posY) >= thresh || Math.abs(curr.posZ) >= thresh) {
    host.performOriginRebase(curr.posX, curr.posY, curr.posZ);
  }
}

export function seekFeatureForQA(
  host: SkiSimulationQaHost,
  feature: QASeekFeature,
  offsetM?: number,
  options?: QASeekFeatureOptions,
): boolean {
  if (host.isDisposed()) return false;
  const maxHops = Math.max(0, Math.floor(options?.maxHops ?? 14));
  const resolvedOffsetM =
    offsetM !== undefined && Number.isFinite(offsetM) ? offsetM : getDefaultFeatureOffsetM(feature);
  const stationary = Boolean(options?.stationary);
  const targetSpeed = stationary
    ? 0
    : options?.initialSpeedMps !== undefined && Number.isFinite(options.initialSpeedMps)
      ? Math.max(0, options.initialSpeedMps)
      : feature === 'ramp'
        ? Math.min(host.getSkierDef().stats.maxSpeed, 36)
        : 18;

  let match: { seg: TrailSegment; s: number; x: number } | null = null;
  for (let hop = 0; hop <= maxHops; hop++) {
    match = findFeatureInActiveWindow(host, feature, feature === 'delivery' && hop < 6);
    if (match || feature === 'chapter-gate') break;

    const nextSeg =
      host.trailWindow.nextCenter ?? host.trailWindow.nextLeft ?? host.trailWindow.nextRight;
    if (!nextSeg || nextSeg.isGoalStage) break;
    advanceTrailWindowToSegment(
      host,
      nextSeg,
      Math.max(DEFAULT_FORK_PRUNE_DISTANCE_M + 5, nextSeg.length * 0.45),
    );
  }

  if (!match) return false;

  let targetSeg = match.seg;
  let rawTargetS = match.s + resolvedOffsetM;

  const isSpurOfCurr =
    targetSeg.isSideSpur && targetSeg.parentSegmentId === host.trailWindow.curr.id;
  if (targetSeg.id !== host.trailWindow.curr.id && !isSpurOfCurr) {
    if (targetSeg.isSideSpur && targetSeg.parentSegmentId !== null) {
      const parentSeg = host.trailWindow.getActiveSegmentById(targetSeg.parentSegmentId);
      if (parentSeg && parentSeg.id !== host.trailWindow.curr.id) {
        const promoteS = clamp(
          Math.max(DEFAULT_FORK_PRUNE_DISTANCE_M + 5, targetSeg.parentStartS),
          Math.min(DEFAULT_FORK_PRUNE_DISTANCE_M + 1, parentSeg.length),
          parentSeg.length,
        );
        advanceTrailWindowToSegment(host, parentSeg, promoteS);
      }
    } else if (rawTargetS < 2 && targetSeg.prevSegmentId === host.trailWindow.curr.id) {
      targetSeg = host.trailWindow.curr;
      rawTargetS = targetSeg.length + rawTargetS;
    } else {
      const promoteS = clamp(
        Math.max(DEFAULT_FORK_PRUNE_DISTANCE_M + 5, rawTargetS),
        Math.min(DEFAULT_FORK_PRUNE_DISTANCE_M + 1, targetSeg.length),
        targetSeg.length,
      );
      advanceTrailWindowToSegment(host, targetSeg, promoteS);
      targetSeg = host.trailWindow.curr;
    }
  }

  const minS = feature === 'chapter-gate' ? 1.0 : 4.0;
  const maxS = Math.max(minS, targetSeg.length - (feature === 'fork' ? 4.0 : 2.0));
  const targetS = clamp(rawTargetS, minS, maxS);
  targetSeg.sampleSpineFrame(targetS, host.frameScratch);
  const hw = host.frameScratch.halfWidth;
  const divHw = host.frameScratch.dividerHalfWidth;

  const preserveExactAlignment =
    feature === 'ramp' ||
    feature === 'slalom' ||
    feature === 'ice' ||
    feature === 'powder' ||
    feature === 'chapter-gate' ||
    feature === 'terrain-feature' ||
    feature === 'sideSpur' ||
    feature === 'speed-patch' ||
    feature === 'present';

  let lateralX = 0;
  if (preserveExactAlignment) {
    lateralX = clamp(match.x, -Math.max(1, hw - 1.5), Math.max(1, hw - 1.5));
  } else if (feature === 'divider') {
    lateralX = divHw > 0.1 ? targetSeg.sampleSafeX(targetS) : 0;
  } else if (feature === 'delivery') {
    const margin = Math.max(1.5, hw - 3.5);
    lateralX = clamp(match.x * 0.45, -margin, margin);
  } else if (feature === 'bear') {
    const margin = Math.max(1.5, hw - 3.0);
    lateralX = clamp(match.x * 0.5, -margin, margin);
  }

  placeSkierAtSegmentForQA(host, targetSeg, targetS, lateralX, targetSpeed, stationary, !preserveExactAlignment);
  return true;
}

export function jumpToGoalStageForQA(host: SkiSimulationQaHost): boolean {
  if (
    host.isDisposed() ||
    !resolveRunModePolicy(host.state.gameMode).supportsGoalStage ||
    !host.campaignController.state.active
  ) {
    return false;
  }
  host.levelTransition.cancel(host.campaignController);
  host.daylightClock.cancelDawnSweep();
  host.setAwaitingStartPushOff(false);
  host.clearPendingGateAndGoalFlags();

  if (host.trailWindow.curr.isGoalStage && !host.campaignController.state.inGoalStage) {
    const activeExit = host.trailWindow.getActiveSegmentById(host.state.surfaceSample.segmentId);
    if (activeExit && activeExit.goalBranchChoice !== null) {
      advanceTrailWindowToSegment(host, activeExit, Math.max(45, activeExit.length * 0.45));
    }
  }

  if (!host.trailWindow.curr.isGoalStage) {
    host.campaignController.recordTraversedSegmentMaxScore(
      host.trailWindow.curr.id,
      host.trailWindow.curr.forkBenchmarkMaxPoints,
    );
  }

  for (let hop = 0; hop < 32 && !host.trailWindow.curr.isGoalStage; hop++) {
    const target = host.trailWindow.nextCenter ?? host.trailWindow.nextLeft;
    if (!target) break;
    advanceTrailWindowToSegment(host, target, Math.max(45, target.length * 0.45));
  }

  if (!host.trailWindow.curr.isGoalStage) return false;

  const goalSeg = host.trailWindow.curr;
  if (goalSeg.prevSegmentId !== null) {
    const prevOfGoal = host.trailWindow.getActiveSegmentById(goalSeg.prevSegmentId);
    if (prevOfGoal && !prevOfGoal.isGoalStage) {
      host.campaignController.recordTraversedSegmentMaxScore(
        prevOfGoal.id,
        prevOfGoal.forkBenchmarkMaxPoints,
      );
    }
  }
  const targetS = 6.0;
  goalSeg.sampleSpineFrame(targetS, host.frameScratch);
  const curr = host.state.currSkier;
  curr.posX = host.frameScratch.posX;
  curr.posZ = host.frameScratch.posZ;
  host.surfaceSampler.sampleSurface(curr.posX, curr.posZ, goalSeg.id, targetS, host.state.surfaceSample);
  curr.posY = host.state.surfaceSample.groundY;
  applySkierPlacementAndReset(host, goalSeg, 18.0, false, false);

  const s = host.state;
  if (
    host.campaignController.latchGoalReached(
      s.timeRemainingSec,
      s.score,
      s.deliveredTotal,
      s.goldenPickupsTotal,
      goalSeg.seed,
    )
  ) {
    s.clockDrainRate = 0;
    host.setPhysicsInGoalStage(true);
    host.emitGoalReached();
  } else {
    host.campaignController.syncTotals(s.score, s.deliveredTotal, s.goldenPickupsTotal);
    s.clockDrainRate = 0;
    host.setPhysicsInGoalStage(true);
  }

  host.debugDrawBuffer.update(host.trailWindow, host.pools, curr, s.surfaceSample);
  host.syncPushOffState();
  return true;
}

function getDefaultFeatureOffsetM(feature: QASeekFeature): number {
  switch (feature) {
    case 'ramp':
    case 'slalom':
    case 'bear':
      return -18;
    case 'present':
      return -12;
    case 'fork':
      return -32;
    case 'divider':
    case 'chapter-gate':
    case 'speed-patch':
      return -16;
    case 'delivery':
      return -20;
    case 'ice':
    case 'powder':
    case 'terrain-feature':
    case 'sideSpur':
      return 0;
  }
}

const QA_SPUR_PEEL_SCRATCH = createSpurPeelOffRangeOut();

function collectActiveSegmentsForQA(trailWindow: TrailWindow): TrailSegment[] {
  const segs: TrailSegment[] = [trailWindow.curr];
  if (trailWindow.nextLeft) segs.push(trailWindow.nextLeft);
  if (trailWindow.nextCenter) segs.push(trailWindow.nextCenter);
  if (trailWindow.nextRight) segs.push(trailWindow.nextRight);
  return segs;
}

function findFeatureInPool(
  segs: readonly TrailSegment[],
  pool: { count: number; segmentIds: Int32Array; posX: Float32Array; posZ: Float32Array },
  projScratch: SpineProjectionOut,
  predicate?: (idx: number) => boolean,
): { seg: TrailSegment; s: number; x: number } | null {
  for (let sIdx = 0; sIdx < segs.length; sIdx++) {
    const seg = segs[sIdx]!;
    for (let i = 0; i < pool.count; i++) {
      if (pool.segmentIds[i] !== seg.id || (predicate && !predicate(i))) continue;
      seg.projectXZ(pool.posX[i]!, pool.posZ[i]!, projScratch);
      return { seg, s: projScratch.s, x: projScratch.signedX };
    }
  }
  return null;
}

function findFeatureInActiveWindow(
  host: SkiSimulationQaHost,
  feature: QASeekFeature,
  preferVillagePlaza: boolean,
): { seg: TrailSegment; s: number; x: number } | null {
  const segs = collectActiveSegmentsForQA(host.trailWindow);

  if (feature === 'sideSpur') {
    for (let i = 0; i < segs.length; i++) {
      const parent = segs[i]!;
      if (parent.sideSpurs.length > 0) {
        const spur = parent.sideSpurs[0]!;
        const sTarget = Math.min(
          spur.length - 28,
          Math.max(20, spur.spine.spurReliefStartS + 14),
        );
        return { seg: spur, s: sTarget, x: 0 };
      }
    }
    return null;
  }

  if (feature === 'terrain-feature') {
    const seg = host.trailWindow.curr;
    const sp = seg.spine;
    if (seg.sideSpurs.length > 0 && sp.pisteFeatureKind === 'none') {
      const spur = seg.sideSpurs[0]!;
      if (spur.spine.featureStartInsideSpur) {
        const insideS = Math.min(
          spur.length - 30,
          Math.max(24, spur.spine.featureStartS + 14),
        );
        return { seg: spur, s: insideS, x: 0 };
      }
      const peel = findSpurPeelOffRange(spur.spine, QA_SPUR_PEEL_SCRATCH);
      return {
        seg,
        s: Math.max(12, peel.entryPeelParentS - 22),
        x: spur.spine.sideSpurSideSign * Math.min(5.0, peel.entryPeelParentHw * 0.4),
      };
    }
    if (sp.pisteFeatureKind === 'halfpipe') {
      return { seg, s: Math.min(sp.featureEndS - 24, sp.featureStartS + 32), x: 0 };
    }
    if (sp.hasBankedBerms && sp.pisteFeatureKind === 'none') {
      return { seg, s: 64, x: 0 };
    }
    if (sp.pisteFeatureKind === 'crevasse') {
      const leadS = sp.featureCrevasseCrossing === 'jump' ? 40 : 18;
      return { seg, s: Math.max(12, sp.featureStartS - leadS), x: sp.featureOffsetX };
    }
    return { seg, s: 56, x: 0 };
  }

  if (feature === 'chapter-gate') {
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i]!;
      for (let k = 0; k < seg.landmarks.length; k++) {
        const lm = seg.landmarks[k]!;
        if (
          lm.kind === 'forkArch' &&
          (lm.id.startsWith('chapter_gate_') ||
            lm.id.startsWith('goal_finish_') ||
            Boolean(lm.badgeStageId?.startsWith('goal:chapter_')))
        ) {
          return { seg, s: lm.s, x: lm.x };
        }
      }
    }
    return null;
  }

  if (feature === 'fork') {
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i]!;
      if (seg.fork.hasFork && seg.landmarks.some((lm) => lm.id.startsWith('fork_arch_'))) {
        return { seg, s: seg.length, x: 0 };
      }
    }
    return null;
  }

  if (feature === 'divider') {
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i]!;
      if (seg.divider !== null) return { seg, s: seg.divider.startS, x: 0 };
    }
    return null;
  }

  if (feature === 'ice' || feature === 'powder') {
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i]!;
      for (let k = 0; k < seg.patches.length; k++) {
        const p = seg.patches[k]!;
        if (p.surfaceType === feature) return { seg, s: p.s, x: p.x };
      }
      const div = seg.divider;
      if (div) {
        const midS = 0.5 * (div.startS + div.endS);
        seg.sampleSpineFrame(midS, host.frameScratch);
        const laneX = Math.min(
          host.frameScratch.halfWidth - 2.0,
          host.frameScratch.dividerHalfWidth + 3.0,
        );
        if (div.leftLaneSurface === feature) return { seg, s: midS, x: -laneX };
        if (div.rightLaneSurface === feature) return { seg, s: midS, x: laneX };
      }
    }
    return null;
  }

  if (feature === 'ramp') {
    return findFeatureInPool(segs, host.pools.ramps, host.projScratch);
  }
  if (feature === 'slalom') {
    const gates = host.pools.slalomGates;
    return findFeatureInPool(
      segs,
      gates,
      host.projScratch,
      (i) => gates.markerStyle[i] === 0 && gates.passed[i] === 0,
    );
  }
  if (feature === 'delivery') {
    const zones = host.pools.deliveryZones;
    for (let pass = 0; pass < (preferVillagePlaza ? 1 : 2); pass++) {
      const requireVillage = pass === 0;
      const found = findFeatureInPool(
        segs,
        zones,
        host.projScratch,
        (i) => zones.active[i] !== 0 && (!requireVillage || zones.defIds[i] === 'village_plaza'),
      );
      if (found) return found;
    }
    return null;
  }
  if (feature === 'bear') {
    return findFeatureInPool(segs, host.pools.creatures, host.projScratch);
  }
  if (feature === 'speed-patch') {
    const patches = host.pools.speedPatches;
    const S = patches.sampleCount;
    if (patches.count > 0 && S >= 2) {
      const findPatchStart = (
        list: readonly TrailSegment[],
        requiredKind: number | null,
      ): { seg: TrailSegment; s: number; x: number } | null => {
        for (let sIdx = 0; sIdx < list.length; sIdx++) {
          const seg = list[sIdx]!;
          for (let i = 0; i < patches.count; i++) {
            if (patches.segmentIds[i] !== seg.id) continue;
            if (requiredKind !== null && patches.kind[i] !== requiredKind) continue;
            const base = i * S;
            seg.projectXZ(patches.centerX[base]!, patches.centerZ[base]!, host.projScratch);
            return { seg, s: host.projScratch.s, x: host.projScratch.signedX };
          }
        }
        return null;
      };

      const curr = host.trailWindow.curr;
      const currSpurs = curr.sideSpurs;
      const currHasTreePipeSpur = currSpurs.some((sp) => sp.spurTheme === 'treeHalfpipe');
      if (currHasTreePipeSpur) {
        const spurPipeHit = findPatchStart(currSpurs, SPEED_PATCH_KIND_HALFPIPE_FLOOR);
        if (spurPipeHit) return spurPipeHit;
      }
      if (curr.spine.pisteFeatureKind === 'halfpipe') {
        const pipeHit = findPatchStart([curr], SPEED_PATCH_KIND_HALFPIPE_FLOOR);
        if (pipeHit) return pipeHit;
      }

      const openHit = findPatchStart(segs, SPEED_PATCH_KIND_OPEN_TRAIL);
      if (openHit) return openHit;
      const anySegHit = findPatchStart(segs, null);
      if (anySegHit) return anySegHit;

      for (let i = 0; i < segs.length; i++) {
        const spurHit = findPatchStart(segs[i]!.sideSpurs, null);
        if (spurHit) return spurHit;
      }
    }
    return null;
  }
  if (feature === 'present') {
    const presents = host.pools.presents;
    const isHoveringTier = (defId: string): boolean =>
      defId === 'gift_deluxe' ||
      defId === 'gift_rare' ||
      defId === 'gift_classic' ||
      defId === 'gift_uncommon';
    for (let pass = 0; pass < 3; pass++) {
      for (let sIdx = 0; sIdx < segs.length; sIdx++) {
        const seg = segs[sIdx]!;
        for (let i = 0; i < presents.count; i++) {
          if (presents.segmentIds[i] !== seg.id || presents.collected[i] !== 0) continue;
          const defId = presents.defIds[i] ?? '';
          if (pass === 0 && !isHoveringTier(defId)) continue;
          seg.projectXZ(presents.posX[i]!, presents.posZ[i]!, host.projScratch);
          if (pass < 2 && host.projScratch.s < 18) continue;
          return { seg, s: host.projScratch.s, x: host.projScratch.signedX };
        }
      }
    }
    return null;
  }
  return null;
}

function placeSkierAtSegmentForQA(
  host: SkiSimulationQaHost,
  seg: TrailSegment,
  s: number,
  lateralX: number,
  speedMps: number,
  stationary: boolean,
  nudgeClearHazards: boolean,
): void {
  host.levelTransition.cancel(host.campaignController);
  host.daylightClock.cancelDawnSweep();
  host.setAwaitingStartPushOff(stationary);
  host.clearPendingGateAndGoalFlags();

  const clampedS = clamp(s, 0, seg.length);
  seg.sampleSpineFrame(clampedS, host.frameScratch);
  const curr = host.state.currSkier;
  const surf = host.state.surfaceSample;
  let wx = host.frameScratch.posX + lateralX * host.frameScratch.rightX;
  let wz = host.frameScratch.posZ + lateralX * host.frameScratch.rightZ;

  host.surfaceSampler.sampleSurface(wx, wz, seg.id, clampedS, surf);
  let wy = surf.groundY;

  if (
    host.collisionSystem.findOverlappingStructure(
      wx,
      wy,
      wz,
      host.getSkierDef().stats.collisionRadius + 0.6,
    ) >= 0
  ) {
    const safeX = seg.sampleSafeX(clampedS);
    wx = host.frameScratch.posX + safeX * host.frameScratch.rightX;
    wz = host.frameScratch.posZ + safeX * host.frameScratch.rightZ;
    host.surfaceSampler.sampleSurface(wx, wz, seg.id, clampedS, surf);
    wy = surf.groundY;
  }

  curr.posX = wx;
  curr.posZ = wz;
  curr.posY = wy;

  if (nudgeClearHazards) {
    host.collisionSystem.nudgeClearOfNearbyHazards(curr);
    host.surfaceSampler.sampleSurface(curr.posX, curr.posZ, seg.id, clampedS, surf);
    curr.posY = surf.groundY;
  }

  applySkierPlacementAndReset(
    host,
    seg,
    speedMps,
    stationary,
    true,
  );
  host.debugDrawBuffer.update(host.trailWindow, host.pools, curr, surf);
  host.syncPushOffState();
}
