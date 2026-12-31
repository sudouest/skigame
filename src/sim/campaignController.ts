import {
  CAMPAIGN_LEVEL_COUNT,
  getCampaignLevelDef,
  resolveGoalGateChoice,
  type CampaignBand,
  type CampaignLevelDef,
  type GoalGateChoice,
} from '../content/campaignLevels';
import { clamp } from '../core/math';
import { SeededRng } from '../core/rng';
import {
  createInactiveCampaignState,
  createInactiveLevelTransitionState,
  type AngelTransitionPhase,
  type CampaignTreeConfig,
  type LevelStartReason,
  type LevelTransitionKind,
  type LevelTransitionPhase,
  type LevelTransitionStage,
  type LevelTransitionTheme,
  type RunCheckpointCampaignState,
} from './contracts';

export function buildCampaignTreeConfig(def: CampaignLevelDef): CampaignTreeConfig {
  return {
    levelNumber: def.levelNumber,
    treeDepth: def.treeDepth,
    ...(def.entryHalfWidthM !== undefined ? { entryHalfWidthM: def.entryHalfWidthM } : {}),
    recommendedSkierId: def.recommendedSkierId,
    startStageId: def.startStageId,
    allowedStageIds: def.allowedStageIds,
    modifiers: def.modifiers,
    beats: def.beats,
    segmentLengthRangeM: def.segmentLengthRangeM,
    isFinaleLevel: def.levelNumber === CAMPAIGN_LEVEL_COUNT,
  };
}

export interface LevelStartSnapshot {
  score: number;
  deliveredTotal: number;
  goldenPickupsTotal: number;
}

export interface MutableLevelTransitionState {
  active: boolean;
  phase: LevelTransitionPhase;
  kind: LevelTransitionKind;
  theme: LevelTransitionTheme;
  stage: LevelTransitionStage;
  phaseProgress: number;
  whiteoutIntensity: number;
  whiteoutDaylight: number;
  angelPhase: AngelTransitionPhase;
  angelProgress: number;
  dropAltitudeM: number;
  angelAnchorX: number;
  angelAnchorY: number;
  angelAnchorZ: number;
  levelNumber: number;
  levelName: string;
  stageName: string;
  band: CampaignBand;
  attemptNumber: number;
  snapshotScore: number;
}

export interface MutableCampaignState {
  active: boolean;
  levelNumber: number;
  totalLevels: number;
  levelName: string;
  band: CampaignBand;
  currentDepth: number;
  treeDepth: number;
  attemptNumber: number;
  inGoalStage: boolean;
  campaignCompleted: boolean;
  endlessUnlockedFromFinale: boolean;
  levelStartScore: number;
  levelScore: number;
  levelMaxScore: number;
  levelDelivered: number;
  levelGoldenPickups: number;
  levelDistanceM: number;
  levelElapsedSec: number;
  goalStageElapsedSec: number;
  goalStageSeed: number;
  goalTimeRemainingSec: number;
  readonly transition: MutableLevelTransitionState;
}

export interface CampaignStartResult {
  readonly levelDef: CampaignLevelDef;
  readonly levelSeed: number;
  readonly snapshot: Readonly<LevelStartSnapshot>;
  readonly reason: LevelStartReason;
}

export type GoalGateTransition =
  | {
      readonly kind: 'advance';
      readonly choice: 'next';
      readonly fromLevel: number;
      readonly toLevel: number;
      readonly levelDef: CampaignLevelDef;
      readonly levelSeed: number;
      readonly snapshot: Readonly<LevelStartSnapshot>;
    }
  | {
      readonly kind: 'enter_endless';
      readonly choice: 'next';
      readonly fromLevel: number;
      readonly levelSeed: number;
      readonly snapshot: Readonly<LevelStartSnapshot>;
    }
  | {
      readonly kind: 'replay';
      readonly choice: 'replay';
      readonly fromLevel: number;
      readonly toLevel: number;
      readonly attemptNumber: number;
      readonly levelDef: CampaignLevelDef;
      readonly levelSeed: number;
      readonly snapshot: Readonly<LevelStartSnapshot>;
    }
  | {
      readonly kind: 'restart';
      readonly choice: 'restart';
      readonly fromLevel: number;
      readonly toLevel: number;
      readonly levelDef: CampaignLevelDef;
      readonly levelSeed: number;
      readonly snapshot: Readonly<LevelStartSnapshot>;
    };

export function deriveCampaignLevelSeed(
  baseSeed: number | string,
  levelNumber: number,
  attemptNumber: number,
): number {
  return new SeededRng(baseSeed)
    .fork(`campaign_l${levelNumber}_a${attemptNumber}`)
    .getState();
}

/**
 * Pure headless campaign progression & snapshot manager owned by `SkiSimulation`.
 * Handles 12-level band progression, score/stat rollback on timeout or replay,
 * monotonic Goal Stage latching, and Goal Choice Gate routing without Three.js/DOM/WASM coupling.
 */
export class CampaignController {
  readonly state: MutableCampaignState = {
    ...createInactiveCampaignState(),
    transition: {
      ...createInactiveLevelTransitionState(),
    },
  };

  private baseSeed: number | string = 1337;
  private activeLevelDef: CampaignLevelDef = getCampaignLevelDef(1)!;
  private readonly snapshot: LevelStartSnapshot = {
    score: 0,
    deliveredTotal: 0,
    goldenPickupsTotal: 0,
  };
  private treeConfigCache: CampaignTreeConfig | null = null;
  private readonly countedMaxScoreSegmentIds = new Set<number>();
  private lastCountedMaxScoreSegmentId = -1;

  get levelDef(): CampaignLevelDef {
    return this.activeLevelDef;
  }

  getSnapshot(): Readonly<LevelStartSnapshot> {
    return this.snapshot;
  }

  copyCountedMaxScoreSegmentIdsTo(out: number[]): void {
    out.length = 0;
    for (const id of this.countedMaxScoreSegmentIds) {
      out.push(id);
    }
  }

  restoreFromCheckpoint(
    baseSeed: number | string,
    cp: RunCheckpointCampaignState,
  ): void {
    this.baseSeed = baseSeed;
    if (!cp.active) {
      this.configureInactive(cp.endlessUnlockedFromFinale, false);
      this.state.campaignCompleted = cp.campaignCompleted;
      return;
    }
    const def = getCampaignLevelDef(cp.levelNumber) ?? getCampaignLevelDef(1)!;
    this.activeLevelDef = def;
    this.treeConfigCache = buildCampaignTreeConfig(def);
    this.snapshot.score = cp.snapshotScore;
    this.snapshot.deliveredTotal = cp.snapshotDeliveredTotal;
    this.snapshot.goldenPickupsTotal = cp.snapshotGoldenPickupsTotal;

    this.state.active = true;
    this.state.levelNumber = def.levelNumber;
    this.state.totalLevels = CAMPAIGN_LEVEL_COUNT;
    this.state.levelName = def.name;
    this.state.band = def.band;
    this.state.treeDepth = def.treeDepth;
    this.state.currentDepth = cp.inGoalStage ? def.treeDepth + 1 : 1;
    this.state.attemptNumber = Math.max(1, cp.attemptNumber);
    this.state.inGoalStage = cp.inGoalStage;
    this.state.campaignCompleted = cp.campaignCompleted;
    this.state.endlessUnlockedFromFinale = cp.endlessUnlockedFromFinale;
    this.state.levelStartScore = this.snapshot.score;
    this.state.levelScore = 0;
    this.state.levelMaxScore = cp.levelMaxScore;
    this.state.levelDelivered = 0;
    this.state.levelGoldenPickups = 0;
    this.state.levelDistanceM = cp.levelDistanceM;
    this.state.levelElapsedSec = cp.levelElapsedSec;
    this.state.goalStageElapsedSec = cp.goalStageElapsedSec;
    this.state.goalStageSeed = cp.goalStageSeed >>> 0;
    this.state.goalTimeRemainingSec = cp.goalTimeRemainingSec;

    this.countedMaxScoreSegmentIds.clear();
    for (let i = 0; i < cp.countedMaxScoreSegmentIds.length; i++) {
      this.countedMaxScoreSegmentIds.add(cp.countedMaxScoreSegmentIds[i]!);
    }
    this.lastCountedMaxScoreSegmentId = -1;
    this.clearTransition();
  }

  clearTransition(): void {
    const t = this.state.transition;
    t.active = false;
    t.phase = 'none';
    t.kind = 'none';
    t.theme = 'whiteout_angels';
    t.stage = 'whiteout';
    t.phaseProgress = 0;
    t.whiteoutIntensity = 0;
    t.whiteoutDaylight = 0;
    t.angelPhase = 'none';
    t.angelProgress = 0;
    t.dropAltitudeM = 0;
    t.angelAnchorX = 0;
    t.angelAnchorY = 0;
    t.angelAnchorZ = 0;
    t.levelNumber = 0;
    t.levelName = '';
    t.stageName = '';
    t.band = 'badger';
    t.attemptNumber = 0;
    t.snapshotScore = 0;
  }

  clearTransitionUiPhase(): void {
    const t = this.state.transition;
    t.active = false;
    t.phase = 'none';
    t.kind = 'none';
    t.phaseProgress = 0;
  }

  setTransitionWhiteout(intensity: number): void {
    this.state.transition.whiteoutIntensity = clamp(intensity, 0, 1);
  }

  setTransitionWhiteoutDaylight(daylight: number): void {
    this.state.transition.whiteoutDaylight = clamp(daylight, 0, 1);
  }

  setTransitionAngelState(
    phase: AngelTransitionPhase,
    progress: number,
    dropAltitudeM: number,
  ): void {
    const t = this.state.transition;
    t.angelPhase = phase;
    t.angelProgress = clamp(progress, 0, 1);
    t.dropAltitudeM = Math.max(0, dropAltitudeM);
  }

  setTransitionAngelAnchor(x: number, y: number, z: number): void {
    const t = this.state.transition;
    t.angelAnchorX = x;
    t.angelAnchorY = y;
    t.angelAnchorZ = z;
  }

  shiftTransitionAnchor(dx: number, dy: number, dz: number): void {
    const t = this.state.transition;
    if (t.angelPhase === 'none') return;
    t.angelAnchorX -= dx;
    t.angelAnchorY -= dy;
    t.angelAnchorZ -= dz;
  }

  setTransitionContext(
    kind: LevelTransitionKind,
    theme: LevelTransitionTheme,
    stage: LevelTransitionStage,
    levelNumber: number,
    levelName: string,
    band: CampaignBand,
    attemptNumber: number,
    snapshotScore: number,
    stageName = '',
  ): void {
    const t = this.state.transition;
    t.kind = kind;
    t.theme = theme;
    t.stage = stage;
    t.levelNumber = levelNumber;
    t.levelName = levelName;
    t.stageName = stageName;
    t.band = band;
    t.attemptNumber = attemptNumber;
    t.snapshotScore = snapshotScore;
  }

  setTransitionFrame(
    phase: LevelTransitionPhase,
    stage: LevelTransitionStage,
    phaseProgress: number,
  ): void {
    const t = this.state.transition;
    t.active = phase !== 'none';
    t.phase = phase;
    t.stage = stage;
    t.phaseProgress = clamp(phaseProgress, 0, 1);
  }

  configureInactive(endlessUnlockedFromFinale = false, preserveTransition = false): void {
    this.snapshot.score = 0;
    this.snapshot.deliveredTotal = 0;
    this.snapshot.goldenPickupsTotal = 0;
    this.state.active = false;
    this.state.levelNumber = 0;
    this.state.totalLevels = CAMPAIGN_LEVEL_COUNT;
    this.state.levelName = '';
    this.state.band = 'badger';
    this.state.currentDepth = 0;
    this.state.treeDepth = 0;
    this.state.attemptNumber = 0;
    this.state.inGoalStage = false;
    this.state.campaignCompleted = endlessUnlockedFromFinale;
    this.state.endlessUnlockedFromFinale = endlessUnlockedFromFinale;
    this.state.levelStartScore = 0;
    this.state.levelScore = 0;
    this.state.levelMaxScore = 0;
    this.state.levelDelivered = 0;
    this.state.levelGoldenPickups = 0;
    this.state.levelDistanceM = 0;
    this.state.levelElapsedSec = 0;
    this.state.goalStageElapsedSec = 0;
    this.state.goalStageSeed = 0;
    this.state.goalTimeRemainingSec = 0;
    this.treeConfigCache = null;
    this.countedMaxScoreSegmentIds.clear();
    this.lastCountedMaxScoreSegmentId = -1;
    if (!preserveTransition) {
      this.clearTransition();
    }
  }

  startLevel(
    baseSeed: number | string,
    levelNumber: number,
    reason: LevelStartReason,
    carryTotals?: Readonly<LevelStartSnapshot>,
    attemptNumber = 1,
    preserveTransition = false,
  ): CampaignStartResult {
    this.baseSeed = baseSeed;
    const clampedLevel = clamp(Math.round(levelNumber), 1, CAMPAIGN_LEVEL_COUNT);
    const def = getCampaignLevelDef(clampedLevel) ?? getCampaignLevelDef(1)!;
    this.activeLevelDef = def;

    this.snapshot.score = carryTotals ? Math.max(0, Math.round(carryTotals.score)) : 0;
    this.snapshot.deliveredTotal = carryTotals ? Math.max(0, Math.round(carryTotals.deliveredTotal)) : 0;
    this.snapshot.goldenPickupsTotal = carryTotals
      ? Math.max(0, Math.round(carryTotals.goldenPickupsTotal))
      : 0;

    const safeAttempt = Math.max(1, Math.round(attemptNumber));
    const levelSeed = deriveCampaignLevelSeed(this.baseSeed, def.levelNumber, safeAttempt);
    this.state.active = true;
    this.state.levelNumber = def.levelNumber;
    this.state.totalLevels = CAMPAIGN_LEVEL_COUNT;
    this.state.levelName = def.name;
    this.state.band = def.band;
    this.state.currentDepth = 1;
    this.state.treeDepth = def.treeDepth;
    this.state.attemptNumber = safeAttempt;
    this.state.inGoalStage = false;
    this.state.campaignCompleted = false;
    this.state.endlessUnlockedFromFinale = false;
    this.state.levelStartScore = this.snapshot.score;
    this.state.levelScore = 0;
    this.state.levelMaxScore = 0;
    this.state.levelDelivered = 0;
    this.state.levelGoldenPickups = 0;
    this.state.levelDistanceM = 0;
    this.state.levelElapsedSec = 0;
    this.state.goalStageElapsedSec = 0;
    this.state.goalStageSeed = levelSeed >>> 0;
    this.state.goalTimeRemainingSec = 0;
    this.countedMaxScoreSegmentIds.clear();
    this.lastCountedMaxScoreSegmentId = -1;
    if (!preserveTransition) {
      this.clearTransition();
    }

    this.treeConfigCache = buildCampaignTreeConfig(def);

    return {
      levelDef: def,
      levelSeed,
      snapshot: this.snapshot,
      reason,
    };
  }

  buildTreeConfig(): CampaignTreeConfig | null {
    return this.state.active ? this.treeConfigCache : null;
  }

  computeCampaignSunsetProgress(timeRemainingSec: number, maxTimeSec: number): number {
    if (!Number.isFinite(timeRemainingSec) || !Number.isFinite(maxTimeSec) || maxTimeSec <= 0) {
      return 0;
    }
    return clamp(1 - timeRemainingSec / maxTimeSec, 0, 1);
  }

  syncTotals(totalScore: number, deliveredTotal: number, goldenPickupsTotal: number): void {
    if (!this.state.active) return;
    this.state.levelScore = Math.max(0, totalScore - this.snapshot.score);
    this.state.levelDelivered = Math.max(0, deliveredTotal - this.snapshot.deliveredTotal);
    this.state.levelGoldenPickups = Math.max(0, goldenPickupsTotal - this.snapshot.goldenPickupsTotal);
  }

  recordTraversedSegmentMaxScore(segmentId: number, maxDoublePresentPoints: number): void {
    if (!this.state.active || this.state.inGoalStage || segmentId === this.lastCountedMaxScoreSegmentId) {
      return;
    }
    this.lastCountedMaxScoreSegmentId = segmentId;
    if (
      !Number.isFinite(maxDoublePresentPoints) ||
      maxDoublePresentPoints <= 0 ||
      this.countedMaxScoreSegmentIds.has(segmentId)
    ) {
      return;
    }
    this.countedMaxScoreSegmentIds.add(segmentId);
    this.state.levelMaxScore += maxDoublePresentPoints;
  }

  stepActiveMetrics(dt: number, deltaDistM: number, activeDepth?: number): void {
    if (!this.state.active) return;
    if (activeDepth !== undefined && activeDepth > 0) {
      this.state.currentDepth = Math.min(this.state.treeDepth + 1, activeDepth);
    }
    if (!this.state.inGoalStage) {
      this.state.levelElapsedSec += dt;
      this.state.levelDistanceM += deltaDistM;
    } else {
      this.state.goalStageElapsedSec += dt;
    }
  }

  /**
   * Monotonically latches Goal Stage arrival for the current level attempt.
   * Returns true only on the first tick entering the Goal Stage.
   */
  latchGoalReached(
    timeRemainingSec: number,
    totalScore: number,
    deliveredTotal: number,
    goldenPickupsTotal: number,
    goalSegmentSeed?: number,
  ): boolean {
    if (!this.state.active || this.state.inGoalStage) {
      return false;
    }
    this.state.inGoalStage = true;
    this.state.currentDepth = this.state.treeDepth + 1;
    this.state.goalStageElapsedSec = 0;
    if (goalSegmentSeed !== undefined && Number.isFinite(goalSegmentSeed)) {
      this.state.goalStageSeed = goalSegmentSeed >>> 0;
    }
    this.state.goalTimeRemainingSec = Math.max(0, timeRemainingSec);
    this.state.campaignCompleted = this.state.levelNumber >= CAMPAIGN_LEVEL_COUNT;
    this.syncTotals(totalScore, deliveredTotal, goldenPickupsTotal);
    return true;
  }

  prepareRestart(
    reason: 'timeout' | 'crevasse' | 'replay',
    preserveTransition = false,
  ): CampaignStartResult {
    const nextAttempt = Math.max(1, this.state.attemptNumber) + 1;
    const carried: LevelStartSnapshot = {
      score: this.snapshot.score,
      deliveredTotal: this.snapshot.deliveredTotal,
      goldenPickupsTotal: this.snapshot.goldenPickupsTotal,
    };
    return this.startLevel(
      this.baseSeed,
      this.state.levelNumber || 1,
      reason,
      carried,
      nextAttempt,
      preserveTransition,
    );
  }

  prepareTimeoutRetry(preserveTransition = false): CampaignStartResult {
    return this.prepareRestart('timeout', preserveTransition);
  }

  prepareReplay(preserveTransition = false): CampaignStartResult {
    return this.prepareRestart('replay', preserveTransition);
  }

  resolveGateChoice(
    choice: GoalGateChoice,
    totalScore: number,
    deliveredTotal: number,
    goldenPickupsTotal: number,
    preserveTransition = false,
  ): GoalGateTransition {
    const fromLevel = this.state.levelNumber || 1;

    if (choice === 'replay') {
      const next = this.prepareReplay(preserveTransition);
      return {
        kind: 'replay',
        choice: 'replay',
        fromLevel,
        toLevel: next.levelDef.levelNumber,
        attemptNumber: next.levelDef.levelNumber === fromLevel ? this.state.attemptNumber : 1,
        levelDef: next.levelDef,
        levelSeed: next.levelSeed,
        snapshot: next.snapshot,
      };
    }

    if (choice === 'restart') {
      const next = this.startLevel(this.baseSeed, 1, 'restart', undefined, 1, preserveTransition);
      return {
        kind: 'restart',
        choice: 'restart',
        fromLevel,
        toLevel: 1,
        levelDef: next.levelDef,
        levelSeed: next.levelSeed,
        snapshot: next.snapshot,
      };
    }

    // 'next'
    const carry: LevelStartSnapshot = {
      score: Math.max(0, Math.round(totalScore)),
      deliveredTotal: Math.max(0, Math.round(deliveredTotal)),
      goldenPickupsTotal: Math.max(0, Math.round(goldenPickupsTotal)),
    };

    if (fromLevel >= CAMPAIGN_LEVEL_COUNT) {
      const endlessSeed = deriveCampaignLevelSeed(this.baseSeed, CAMPAIGN_LEVEL_COUNT + 1, 1);
      this.configureInactive(true, preserveTransition);
      return {
        kind: 'enter_endless',
        choice: 'next',
        fromLevel,
        levelSeed: endlessSeed,
        snapshot: carry,
      };
    }

    const next = this.startLevel(
      this.baseSeed,
      fromLevel + 1,
      'next',
      carry,
      1,
      preserveTransition,
    );
    return {
      kind: 'advance',
      choice: 'next',
      fromLevel,
      toLevel: next.levelDef.levelNumber,
      levelDef: next.levelDef,
      levelSeed: next.levelSeed,
      snapshot: next.snapshot,
    };
  }

  resolveGateTransition(
    lateralX: number,
    totalScore: number,
    deliveredTotal: number,
    goldenPickupsTotal: number,
    preserveTransition = false,
  ): GoalGateTransition {
    return this.resolveGateChoice(
      resolveGoalGateChoice(lateralX),
      totalScore,
      deliveredTotal,
      goldenPickupsTotal,
      preserveTransition,
    );
  }
}
