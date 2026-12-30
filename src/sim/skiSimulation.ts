import { EventBus } from '../core/eventBus';
import { clamp, damp, lerp, wrapAngle } from '../core/math';
import { normalizeSeedUint } from '../core/rng';
import {
  CAMPAIGN_LEVEL_COUNT,
  CHAPTER_START_GATE_S,
  getCampaignLevelDef,
  GOAL_STOP_TARGET_S,
  LEVEL_TRANSITION_TUNING,
  PUSH_OFF_TUNING,
  resolveCampaignClockLimitSec,
  type GoalGateChoice,
} from '../content/campaignLevels';
import { DEFAULT_SKIER_ID, getSkierDef } from '../content/characters';
import {
  GOLDEN_GLOW_TUNING,
  resolveGameplayTuning,
  type GameplayTuning,
  type PartialGameplayTuning,
} from '../content/gameplayTuning';
import type { GoalStageThemeId, GoalVillageLayout } from '../content/goalVillage';
import {
  DEFAULT_ENTRY_STAGE_ID,
  DEFAULT_STAGE_ID,
  getStageDef,
  WEATHER_BLIZZARD,
} from '../content/stages';
import {
  DEFAULT_PACING_EXPERIMENT_MODE,
  type PacingExperimentMode,
  type SkierDef,
  type TerrainExperimentSpec,
  type WeatherProfile,
} from '../content/types';
import type { CameraFramingTuning } from '../content/visibilityTuning';
import { AirliftController, type MutableAirliftState } from './airliftController';
import { CameraRig } from './cameraRig';
import {
  buildCampaignTreeConfig,
  CampaignController,
  deriveCampaignLevelSeed,
  type LevelStartSnapshot,
} from './campaignController';
import { CollisionSystem, resolveWipeoutDurationSec } from './collisionSystem';
import {
  createInactiveAirliftState,
  createMutablePlayerIntent,
  createSpineFrameOut,
  createSurfaceSample,
  SceneryCellStore,
  validateRunCheckpoint,
  type CampaignTreeConfig,
  type CameraPose,
  type DebugDrawView,
  type EntityPoolViews,
  type GameMode,
  type LevelStartReason,
  type PlayerIntent,
  type PushOffContext,
  type PushOffState,
  type ReadonlySimState,
  type RunCheckpoint,
  type RunCheckpointKind,
  type SceneryFieldView,
  type SimEventMap,
  type SurfaceSample,
  type TerrainFieldView,
  type TrailBranchSlot,
  type TrailWindowView,
} from './contracts';
import {
  cloneRunCheckpoint,
  copyRunCheckpointToMutable,
  createMutableRunCheckpoint,
} from './runCheckpoint';
import { CreatureSystem } from './creatureSystem';
import { isPointAtCrevasseCutout } from './crevasseFissure';
import { DaylightClockController } from './daylightClockController';
import { DebugDrawBuffer } from './debugDrawBuffer';
import { EntityPools, type PoolPruneKind } from './entityPools';
import { LayoutEngine, PacingDirector } from './layoutEngine';
import { LevelTransitionController } from './levelTransitionController';
import { MountainField } from './mountainField';
import { JoltContactSolver } from './physics/joltContactSolver';
import { resolveDefaultPhysicsRuntime, type JoltRuntime } from './physics/joltRuntime';
import type { WorldContactSolver } from './physics/worldContactSolver';
import {
  copySkierPose,
  createMutableSkierPose,
  createPhysicsStepOutcome,
  SkiPhysics,
  type MutableSkierPose,
  type PhysicsStepOutcome,
} from './skiPhysics';
import {
  createQaScratches,
  jumpToGoalStageForQA as runJumpToGoalStageForQA,
  seekFeatureForQA as runSeekFeatureForQA,
  setCarriedPresentsCountForQA as runSetCarriedPresentsCountForQA,
  setClockElapsedRatioForQA as runSetClockElapsedRatioForQA,
  setGoldenGlowForQA as runSetGoldenGlowForQA,
  setLevelScoreForQA as runSetLevelScoreForQA,
  setWhiteoutPhaseForQA as runSetWhiteoutPhaseForQA,
  triggerImpactForQA,
  type QASeekFeature,
  type QASeekFeatureOptions,
  type QAWhiteoutPhase,
  type SkiSimulationQaHost,
} from './skiSimulationQa';
import { MountainSurfaceSampler } from './surfaceSampler';
import type { TrailSegment } from './trailSegment';
import { DEFAULT_FORK_PRUNE_DISTANCE_M, TrailWindow, type TrailForkMode } from './trailWindow';

export type { TrailForkMode } from './trailWindow';
export type { QASeekFeature, QASeekFeatureOptions, QAWhiteoutPhase } from './skiSimulationQa';

export const WORLD_REBASE_THRESHOLD_M = 128;
const MAX_CARRY_CAPACITY = 16;
export const GOLDEN_GLOW_DURATION_SEC = GOLDEN_GLOW_TUNING.durationSec;

export interface SkiSimulationResetOptions {
  readonly startStageId?: string;
  readonly forkMode?: TrailForkMode;
  readonly progressiveDifficulty?: boolean;
  readonly gameMode?: GameMode;
  readonly campaignLevel?: number;
  readonly startWithLevelEntry?: boolean;
  readonly startStationary?: boolean;
  readonly terrainExperiment?: TerrainExperimentSpec | null;
  readonly pacingMode?: PacingExperimentMode;
}

export interface SkiSimulationOptions {
  readonly seed?: number | string;
  readonly skierId?: string;
  readonly startStageId?: string;
  readonly gameMode?: GameMode;
  readonly campaignLevel?: number;
  readonly progressiveDifficulty?: boolean;
  readonly forkMode?: TrailForkMode;
  readonly pacingMode?: PacingExperimentMode;
  readonly autoTimerEnabled?: boolean;
  readonly initialClockSec?: number;
  readonly maxClockSec?: number;
  readonly eventBus?: EventBus<SimEventMap>;
  readonly debugDrawEnabled?: boolean;
  readonly blizzardEnabled?: boolean;
  /** Dependency-injected Jolt physics runtime (zero singletons). */
  readonly physicsRuntime?: JoltRuntime;
  /** Optional custom Layer B WorldContactSolver override. */
  readonly contactSolver?: WorldContactSolver;
  /** Optional chase camera framing tuning override. */
  readonly cameraFraming?: CameraFramingTuning;
  /** Optional gameplay balance & clock progression tuning overrides. */
  readonly gameplayTuning?: PartialGameplayTuning;
}

interface MutableSimState {
  tickCount: number;
  worldGeneration: number;
  elapsedSec: number;
  distanceM: number;
  paused: boolean;
  gameMode: GameMode;
  pacingMode: PacingExperimentMode;
  gameOver: boolean;
  clockEnabled: boolean;
  timeRemainingSec: number;
  maxTimeSec: number;
  clockDrainRate: number;
  sunsetProgress: number;

  skierId: string;
  skierState: 'skiing' | 'wipeout' | 'recovering' | 'airlift';
  readonly prevSkier: MutableSkierPose;
  readonly currSkier: MutableSkierPose;
  readonly surfaceSample: SurfaceSample;
  wipeoutTimerSec: number;
  wipeoutDurationSec: number;
  invulnerableTimerSec: number;
  invulnerableDurationSec: number;
  readonly airlift: MutableAirliftState;

  readonly prevCamera: CameraPose;
  readonly currCamera: CameraPose;

  score: number;
  goldenGlowRemainingSec: number;
  goldenGlowDurationSec: number;
  activeGoldenGlowMultiplier: number;
  speedBoostRemainingSec: number;
  speedBoostIntensity: number;
  carriedCount: number;
  maxCarryCapacity: number;
  readonly carriedPresentDefIds: string[];
  readonly carriedPresentPoints: Int32Array;
  readonly carriedPresentTimeSec: Int16Array;
  readonly carriedPresentGlowing: Uint8Array;
  pendingDeliveryPoints: number;
  pendingDeliveryTimeSec: number;
  deliveredTotal: number;
  goldenPickupsTotal: number;

  activeStageId: string;
  readonly activeWeather: {
    profileId: string;
    blizzardEnabled: boolean;
    blizzardIntensity: number;
    snowParticleCount: number;
    windLateral: number;
    fogDistanceM: number;
    blizzardDim: number;
  };

  readonly trailWindow: TrailWindowView;
  readonly mountainField: TerrainFieldView;
  readonly scenery: SceneryFieldView;
  readonly rebase: {
    rebaseCount: number;
    offsetX: number;
    offsetY: number;
    offsetZ: number;
    lastDeltaX: number;
    lastDeltaY: number;
    lastDeltaZ: number;
  };
  readonly entities: EntityPoolViews;
  readonly debugDraw: DebugDrawView;
  readonly campaign: CampaignController['state'];
  readonly pushOff: PushOffState;
}

/**
 * Top-level headless skiing simulation facade.
 * Orchestrates TrailWindow, LayoutEngine, MountainField, SkiPhysics, EntityPools,
 * World Floating Origin (128m rebase), CameraRig, DebugDrawBuffer, and focused
 * controllers for daylight clock, level transitions, collisions, and airlift rescue.
 * Zero Three.js imports, zero DOM globals, zero singletons, zero hot-loop heap allocations.
 */
export class SkiSimulation {
  readonly eventBus: EventBus<SimEventMap>;

  private readonly pacingDirector: PacingDirector;
  private readonly layoutEngine: LayoutEngine;
  private readonly trailWindow: TrailWindow;
  private readonly mountainField: MountainField;
  private readonly surfaceSampler: MountainSurfaceSampler;
  private readonly pools: EntityPools;
  private readonly sceneryStore: SceneryCellStore;
  private readonly physics: SkiPhysics;
  private readonly contactSolver: WorldContactSolver;
  private readonly ownsContactSolver: boolean;
  private readonly creatureSystem: CreatureSystem;
  private readonly cameraRig: CameraRig;
  private readonly debugDrawBuffer: DebugDrawBuffer;
  private readonly campaignController = new CampaignController();
  private readonly daylightClock: DaylightClockController;
  private readonly levelTransition = new LevelTransitionController();
  private readonly collisionSystem: CollisionSystem;
  private readonly airliftController: AirliftController;

  private disposed = false;
  private readonly stepOutcomeScratch: PhysicsStepOutcome = createPhysicsStepOutcome();
  private readonly physicsStepCtx: {
    skierDef: SkierDef;
    readonly surfaceQuery: MountainSurfaceSampler;
    readonly terrain: MountainField;
    readonly pools: EntityPools;
    readonly contactSolver: WorldContactSolver;
    readonly surface: SurfaceSample;
    readonly ramps: EntityPools['ramps'];
    readonly skiTracks: EntityPools['skiTracks'];
    invulnerable: boolean;
    inGoalStage: boolean;
    goalThemeId: GoalStageThemeId;
    goalVillageLayout: GoalVillageLayout | null;
  };

  private readonly state: MutableSimState;
  private skierDef: SkierDef;
  private baseSeed: number | string;
  private seed: number | string;
  private startStageId: string;
  private readonly gameplayTuning: GameplayTuning;
  private progressiveDifficulty: boolean;
  private forkMode: TrailForkMode;
  private pacingMode: PacingExperimentMode;
  private awaitingStartPushOff = false;
  private chapterStartGatePending = false;
  private chapterStartGateSegId = -1;
  private chapterStartGateBannerKind: 'next' | 'replay' | 'restart' = 'next';
  private goalPushedOff = false;
  private readonly rootWorldRecipe: {
    runSeed: number | string;
    rootStartStageId: string;
    rootGameMode: GameMode;
    rootCampaignLevel: number;
    rootAttemptNumber: number;
    rootStartWithLevelEntry: boolean;
    rootProgressiveDifficulty: boolean;
  } = {
    runSeed: 1337,
    rootStartStageId: DEFAULT_STAGE_ID,
    rootGameMode: 'endless',
    rootCampaignLevel: 0,
    rootAttemptNumber: 0,
    rootStartWithLevelEntry: false,
    rootProgressiveDifficulty: false,
  };
  private readonly latestCheckpoint = createMutableRunCheckpoint(MAX_CARRY_CAPACITY);
  private hasCheckpoint = false;
  private checkpointSequence = 0;
  private goalStageCheckpointLatched = false;
  private readonly checkpointFrameScratch = createSpineFrameOut();
  private readonly mutablePushOffState: {
    ready: boolean;
    context: PushOffContext;
    goalPushedOff: boolean;
  } = {
    ready: false,
    context: 'none',
    goalPushedOff: false,
  };
  private readonly neutralLaunchIntentScratch = createMutablePlayerIntent();
  private qaLockedSunsetProgress: number | null = null;
  private readonly qaHost: SkiSimulationQaHost;
  private readonly onExecutePendingWorldSwap = (): void => {
    this.executePendingWorldSwap();
  };

  // Pre-allocated synchronous EventBus payloads (zero hot-loop heap allocations)
  private readonly evForkEntered: {
    chosenSide: 'left' | 'center' | 'right';
    newSegmentId: number;
    newStageId: string;
    previousStageId: string;
  } = {
    chosenSide: 'left',
    newSegmentId: 0,
    newStageId: '',
    previousStageId: '',
  };
  private readonly evRebased = {
    rebaseCount: 0,
    deltaX: 0,
    deltaY: 0,
    deltaZ: 0,
    totalOffsetX: 0,
    totalOffsetY: 0,
    totalOffsetZ: 0,
  };
  private readonly evLevelStarted: {
    levelNumber: number;
    levelName: string;
    attemptNumber: number;
    reason: LevelStartReason;
  } = {
    levelNumber: 1,
    levelName: '',
    attemptNumber: 1,
    reason: 'start',
  };
  private readonly evGoalReached = {
    levelNumber: 1,
    levelName: '',
    isCampaignFinale: false,
    levelScore: 0,
    totalScore: 0,
    levelDelivered: 0,
    timeRemainingSec: 0,
  };
  private readonly evSpeedPatchEntered: {
    patchIndex: number;
    kind: 0 | 1;
    strength: number;
    worldX: number;
    worldY: number;
    worldZ: number;
  } = {
    patchIndex: -1,
    kind: 0,
    strength: 0,
    worldX: 0,
    worldY: 0,
    worldZ: 0,
  };

  constructor(options: SkiSimulationOptions = {}) {
    this.seed = options.seed ?? 1337;
    this.baseSeed = this.seed;
    this.startStageId = options.startStageId ?? DEFAULT_STAGE_ID;
    const gameMode: GameMode = options.gameMode ?? 'endless';
    this.gameplayTuning = resolveGameplayTuning(options.gameplayTuning);
    this.progressiveDifficulty = options.progressiveDifficulty ?? (gameMode === 'sunset');
    this.forkMode = options.forkMode ?? 'normal';
    this.pacingMode = options.pacingMode ?? DEFAULT_PACING_EXPERIMENT_MODE;
    const maxClockSec = Math.max(20, options.maxClockSec ?? this.gameplayTuning.sunsetClock.maxClockSec);
    const initialClockSec = clamp(
      options.initialClockSec ?? this.gameplayTuning.sunsetClock.initialClockSec,
      5,
      maxClockSec,
    );
    const autoTimerEnabled = options.autoTimerEnabled ?? true;
    this.daylightClock = new DaylightClockController({
      autoTimerEnabled,
      initialClockSec,
      maxClockSec,
      sunsetClockTuning: this.gameplayTuning.sunsetClock,
    });
    this.eventBus = options.eventBus ?? new EventBus<SimEventMap>();

    this.skierDef = getSkierDef(options.skierId ?? DEFAULT_SKIER_ID) ?? this.requireDefaultSkier();
    this.pacingDirector = new PacingDirector(this.seed);
    this.layoutEngine = new LayoutEngine(
      this.seed,
      this.pacingDirector,
      this.gameplayTuning.progressiveDifficulty,
      this.gameplayTuning.skiFeel.gravityMps2,
      this.gameplayTuning.goldenGlow.pointMultiplier,
      this.pacingMode,
      this.gameplayTuning.speedPatch,
      this.gameplayTuning.forkReward,
    );
    this.pools = new EntityPools();
    this.sceneryStore = new SceneryCellStore({ managedBySimulation: true });
    this.physics = new SkiPhysics(
      this.gameplayTuning.skiFeel,
      this.gameplayTuning.speedPatch,
    );
    if (options.contactSolver) {
      this.contactSolver = options.contactSolver;
      this.ownsContactSolver = false;
    } else {
      const runtime = options.physicsRuntime ?? resolveDefaultPhysicsRuntime();
      if (!runtime) {
        throw new Error(
          'SkiSimulation requires options.physicsRuntime (JoltRuntime) or setDefaultPhysicsRuntime(runtime)',
        );
      }
      this.contactSolver = new JoltContactSolver(runtime, {
        skierRadius: this.skierDef.stats.collisionRadius,
        skierHeight: this.skierDef.stats.skierHeight,
      });
      this.ownsContactSolver = true;
    }
    this.creatureSystem = new CreatureSystem();
    this.cameraRig = new CameraRig(options.cameraFraming);
    this.debugDrawBuffer = new DebugDrawBuffer();
    this.debugDrawBuffer.enabled = Boolean(options.debugDrawEnabled);

    const prevSkier = createMutableSkierPose();
    const currSkier = createMutableSkierPose();
    const surfaceSample = createSurfaceSample();

    this.trailWindow = new TrailWindow(
      this.seed,
      this.startStageId,
      (segment) => {
        this.onSegmentCreated(segment);
      },
      undefined,
      this.progressiveDifficulty,
      this.gameplayTuning.progressiveDifficulty,
      this.forkMode,
      null,
      this.pacingMode,
      false,
    );
    this.mountainField = new MountainField(this.trailWindow);
    this.surfaceSampler = new MountainSurfaceSampler(this.trailWindow, this.mountainField);
    this.physicsStepCtx = {
      skierDef: this.skierDef,
      surfaceQuery: this.surfaceSampler,
      terrain: this.mountainField,
      pools: this.pools,
      contactSolver: this.contactSolver,
      surface: surfaceSample,
      ramps: this.pools.ramps,
      skiTracks: this.pools.skiTracks,
      invulnerable: false,
      inGoalStage: false,
      goalThemeId: 'none',
      goalVillageLayout: null,
    };

    const clockEnabled = gameMode === 'campaign' || gameMode === 'sunset';
    this.state = {
      tickCount: 0,
      worldGeneration: 0,
      elapsedSec: 0,
      distanceM: 0,
      paused: false,
      gameMode,
      pacingMode: this.pacingMode,
      gameOver: false,
      clockEnabled,
      timeRemainingSec: clockEnabled ? initialClockSec : 0,
      maxTimeSec: maxClockSec,
      clockDrainRate:
        clockEnabled && autoTimerEnabled
          ? this.gameplayTuning.sunsetClock.baseDrainRate
          : clockEnabled
            ? 0
            : 1,
      sunsetProgress: 0,

      skierId: this.skierDef.id,
      skierState: 'skiing',
      prevSkier,
      currSkier,
      surfaceSample,
      wipeoutTimerSec: 0,
      wipeoutDurationSec: this.skierDef.stats.wipeoutRecoverySec,
      invulnerableTimerSec: 0,
      invulnerableDurationSec: this.skierDef.stats.invulnerableSec,
      airlift: { ...createInactiveAirliftState() },

      prevCamera: this.cameraRig.getReadonlyPrev(),
      currCamera: this.cameraRig.getReadonlyCurr(),

      score: 0,
      goldenGlowRemainingSec: 0,
      goldenGlowDurationSec: this.gameplayTuning.goldenGlow.durationSec,
      activeGoldenGlowMultiplier: 1,
      speedBoostRemainingSec: 0,
      speedBoostIntensity: 0,
      carriedCount: 0,
      maxCarryCapacity: Math.min(MAX_CARRY_CAPACITY, this.skierDef.stats.presentCapacity),
      carriedPresentDefIds: new Array<string>(MAX_CARRY_CAPACITY).fill(''),
      carriedPresentPoints: new Int32Array(MAX_CARRY_CAPACITY),
      carriedPresentTimeSec: new Int16Array(MAX_CARRY_CAPACITY),
      carriedPresentGlowing: new Uint8Array(MAX_CARRY_CAPACITY),
      pendingDeliveryPoints: 0,
      pendingDeliveryTimeSec: 0,
      deliveredTotal: 0,
      goldenPickupsTotal: 0,

      activeStageId: this.startStageId,
      activeWeather: {
        profileId: 'weather_sunny',
        blizzardEnabled: Boolean(options.blizzardEnabled),
        blizzardIntensity: options.blizzardEnabled ? 1 : 0,
        snowParticleCount: 24,
        windLateral: 1.5,
        fogDistanceM: 145,
        blizzardDim: 0,
      },

      trailWindow: this.trailWindow,
      mountainField: this.mountainField,
      scenery: this.sceneryStore,
      rebase: {
        rebaseCount: 0,
        offsetX: 0,
        offsetY: 0,
        offsetZ: 0,
        lastDeltaX: 0,
        lastDeltaY: 0,
        lastDeltaZ: 0,
      },
      entities: this.pools,
      debugDraw: this.debugDrawBuffer,
      campaign: this.campaignController.state,
      pushOff: this.mutablePushOffState,
    };

    this.collisionSystem = new CollisionSystem({
      state: this.state,
      pools: this.pools,
      sceneryStore: this.sceneryStore,
      trailWindow: this.trailWindow,
      mountainField: this.mountainField,
      contactSolver: this.contactSolver,
      eventBus: this.eventBus,
      gameplayTuning: this.gameplayTuning,
      initialSeed: this.seed,
      initialSkierDef: this.skierDef,
      applyDeliveryTimeBonus: (baseTimeSumSec, deliverCount, clockBonusPerGift) =>
        this.daylightClock.applyDeliveryTimeBonus(
          this.state,
          baseTimeSumSec,
          deliverCount,
          clockBonusPerGift,
        ),
      onWipeoutStarted: (recoveryMode, tumbleDurationOverrideSec) => {
        this.physics.resetSpeedBoost();
        this.state.speedBoostRemainingSec = 0;
        this.state.speedBoostIntensity = 0;
        this.airliftController.onWipeoutStarted(recoveryMode, tumbleDurationOverrideSec);
      },
    });

    this.airliftController = new AirliftController({
      state: this.state,
      trailWindow: this.trailWindow,
      mountainField: this.mountainField,
      surfaceSampler: this.surfaceSampler,
      pools: this.pools,
      physics: this.physics,
      contactSolver: this.contactSolver,
      cameraRig: this.cameraRig,
      eventBus: this.eventBus,
      gameplayTuning: this.gameplayTuning,
      initialSkierDef: this.skierDef,
      findOverlappingStructure: (wx, wy, wz, extraRadius, recoveryModeFilter) =>
        this.collisionSystem.findOverlappingStructure(wx, wy, wz, extraRadius, recoveryModeFilter),
      nudgeClearOfNearbyHazards: (curr) => {
        this.collisionSystem.nudgeClearOfNearbyHazards(curr);
      },
      triggerRescueWipeout: (hazardId, speedRetention, tumbleDurationOverrideSec) => {
        this.collisionSystem.triggerImpact(
          hazardId,
          'wipeout',
          'all',
          speedRetention,
          'safeX',
          tumbleDurationOverrideSec,
        );
      },
      isAtCrevasseChapterReplay: (wx, wz) => this.isCrevasseChapterReplayEligible(wx, wz),
      triggerCrevasseChapterReplay: () => {
        if (!this.levelTransition.isClosing() && !this.levelTransition.isHolding()) {
          this.levelTransition.beginCrevasseReplay(this.campaignController, this.eventBus);
        }
      },
    });

    this.qaHost = {
      state: this.state,
      trailWindow: this.trailWindow,
      pools: this.pools,
      mountainField: this.mountainField,
      surfaceSampler: this.surfaceSampler,
      cameraRig: this.cameraRig,
      collisionSystem: this.collisionSystem,
      airliftController: this.airliftController,
      campaignController: this.campaignController,
      levelTransition: this.levelTransition,
      daylightClock: this.daylightClock,
      physics: this.physics,
      contactSolver: this.contactSolver,
      debugDrawBuffer: this.debugDrawBuffer,
      eventBus: this.eventBus,
      gameplayTuning: this.gameplayTuning,
      maxCarryCapacity: MAX_CARRY_CAPACITY,
      rebaseThresholdM: WORLD_REBASE_THRESHOLD_M,
      ...createQaScratches(),
      isDisposed: () => this.disposed,
      getSkierDef: () => this.skierDef,
      setAwaitingStartPushOff: (v) => {
        this.awaitingStartPushOff = v;
      },
      setQaLockedSunsetProgress: (ratio) => {
        this.qaLockedSunsetProgress = ratio;
      },
      clearPendingGateAndGoalFlags: () => {
        this.chapterStartGatePending = false;
        this.chapterStartGateSegId = -1;
        this.goalPushedOff = false;
      },
      setPhysicsInGoalStage: (inGoal) => {
        this.physicsStepCtx.inGoalStage = inGoal;
      },
      pruneAndSyncPools: (prunedIds) => this.pruneAndSyncPools(prunedIds),
      syncWeatherImmediate: (target) => this.syncWeatherImmediate(target),
      performOriginRebase: (dx, dy, dz) => this.performOriginRebase(dx, dy, dz),
      syncPushOffState: () => this.syncPushOffState(),
      onExecutePendingWorldSwap: this.onExecutePendingWorldSwap,
      emitGoalReached: () => this.emitGoalReached(),
    };

    this.reset(this.baseSeed, this.skierDef.id, {
      gameMode,
      campaignLevel: options.campaignLevel,
    });
  }

  getState(): ReadonlySimState {
    return this.state;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sceneryStore.clearAll();
    this.pools.clear();
    this.layoutEngine.reset(0);
    this.mountainField.clearTransientRefs();
    if (this.ownsContactSolver) {
      this.contactSolver.dispose();
    }
  }

  setPaused(paused: boolean): void {
    this.state.paused = paused;
  }

  getAutoTimerEnabled(): boolean {
    return this.daylightClock.getAutoTimerEnabled();
  }

  setAutoTimerEnabled(enabled: boolean): void {
    if (enabled) {
      this.qaLockedSunsetProgress = null;
    }
    this.daylightClock.setAutoTimerEnabled(
      enabled,
      this.state,
      this.campaignController.state.inGoalStage,
    );
  }

  getForkMode(): TrailForkMode {
    return this.forkMode;
  }

  getPacingMode(): PacingExperimentMode {
    return this.pacingMode;
  }

  setPacingMode(mode: PacingExperimentMode): void {
    this.pacingMode = mode;
    this.state.pacingMode = mode;
    this.trailWindow.setPacingMode(mode);
    this.layoutEngine.setPacingMode(mode);
  }

  getStartStageId(): string {
    return this.startStageId;
  }

  getCurrentCampaignLevel(): number {
    return this.campaignController.state.active
      ? this.campaignController.state.levelNumber
      : this.campaignController.levelDef.levelNumber;
  }

  getProgressiveDifficulty(): boolean {
    return this.progressiveDifficulty;
  }

  getCheckpointSequence(): number {
    return this.checkpointSequence;
  }

  getLatestCheckpoint(): RunCheckpoint | null {
    return this.hasCheckpoint ? cloneRunCheckpoint(this.latestCheckpoint) : null;
  }

  /**
   * Restores the simulation to a previously latched Chapter Start, Endless Start, Fork,
   * or Goal Stage checkpoint. Validates schema and dry-runs branch replay atomically before
   * mutating live state, leaving the skier stationary awaiting push-off.
   */
  restoreFromCheckpoint(
    input: RunCheckpoint,
    options?: { readonly showContinueBanner?: boolean },
  ): boolean {
    if (this.disposed) return false;
    const cp = validateRunCheckpoint(input);
    if (!cp) return false;

    const rootLevelDef =
      cp.world.rootGameMode === 'campaign'
        ? getCampaignLevelDef(cp.world.rootCampaignLevel)
        : undefined;
    if (cp.world.rootGameMode === 'campaign' && !rootLevelDef) {
      return false;
    }
    const rootCampaignTree = rootLevelDef ? buildCampaignTreeConfig(rootLevelDef) : null;

    // Atomic dry-run replay check before mutating live simulation state
    const probeWin = new TrailWindow(
      cp.world.runSeed,
      cp.world.rootStartStageId,
      undefined,
      undefined,
      cp.world.rootProgressiveDifficulty,
      this.gameplayTuning.progressiveDifficulty,
      cp.world.forkMode,
      rootCampaignTree,
      cp.world.pacingMode,
      true,
    );
    probeWin.reset(cp.world.runSeed, cp.world.rootStartStageId, {
      forkMode: cp.world.forkMode,
      progressiveDifficulty: cp.world.rootProgressiveDifficulty,
      campaignTree: rootCampaignTree,
      startWithLevelEntry: cp.world.rootStartWithLevelEntry,
      terrainExperiment: null,
      pacingMode: cp.world.pacingMode,
      deferSegmentCreation: true,
    });
    if (!probeWin.replayBranchSteps(cp.world.branchSteps)) {
      return false;
    }
    if (cp.kind === 'goal_stage' && !probeWin.curr.isGoalStage) {
      return false;
    }
    if (cp.kind !== 'goal_stage' && probeWin.curr.isGoalStage) {
      return false;
    }
    if (cp.campaign.active !== (probeWin.curr.branchCampaignTree !== null)) {
      return false;
    }
    if (
      cp.campaign.active &&
      probeWin.curr.branchCampaignTree !== null &&
      probeWin.curr.branchCampaignTree.levelNumber !== cp.campaign.levelNumber
    ) {
      return false;
    }
    if (
      cp.kind === 'chapter_start' &&
      cp.world.branchSteps.length > 0 &&
      (!probeWin.curr.isLevelEntry || probeWin.curr.goalBranchChoice === null)
    ) {
      return false;
    }
    if (
      cp.kind === 'endless_start' &&
      probeWin.curr.branchCampaignTree !== null
    ) {
      return false;
    }

    this.levelTransition.cancel(this.campaignController);
    this.qaLockedSunsetProgress = null;
    this.baseSeed = cp.world.baseSeed;
    this.seed = cp.campaign.active
      ? deriveCampaignLevelSeed(cp.world.baseSeed, cp.campaign.levelNumber, cp.campaign.attemptNumber)
      : cp.campaign.endlessUnlockedFromFinale
        ? deriveCampaignLevelSeed(cp.world.baseSeed, CAMPAIGN_LEVEL_COUNT + 1, 1)
        : cp.world.runSeed;
    this.startStageId = cp.world.rootStartStageId;
    this.forkMode = cp.world.forkMode;
    this.setPacingMode(cp.world.pacingMode);
    this.progressiveDifficulty =
      cp.gameMode === 'campaign' ? false : probeWin.isProgressiveDifficulty;
    this.state.gameMode = cp.gameMode;
    this.state.activeWeather.blizzardEnabled = cp.blizzardEnabled;

    this.pools.clear();
    this.sceneryStore.clearAll();
    this.collisionSystem.resetForWorld(this.seed);
    this.physics.reset();
    this.contactSolver.reset();
    this.layoutEngine.reset(cp.world.runSeed, cp.world.pacingMode);
    this.airliftController.resetAll();

    this.state.worldGeneration += 1;
    this.state.tickCount = cp.tickCount;
    this.state.elapsedSec = cp.elapsedSec;
    this.state.distanceM = cp.distanceM;
    this.state.paused = false;
    this.state.gameOver = false;
    this.state.skierState = 'skiing';
    this.state.wipeoutTimerSec = 0;
    this.state.invulnerableTimerSec = 0;
    this.setSkier(cp.skierId);
    this.state.score = cp.score;
    this.state.deliveredTotal = cp.deliveredTotal;
    this.state.goldenPickupsTotal = cp.goldenPickupsTotal;
    this.state.goldenGlowRemainingSec = cp.goldenGlowRemainingSec;
    this.state.goldenGlowDurationSec = this.gameplayTuning.goldenGlow.durationSec;
    this.state.activeGoldenGlowMultiplier = 1;
    this.state.speedBoostRemainingSec = 0;
    this.state.speedBoostIntensity = 0;

    this.state.rebase.rebaseCount = 0;
    this.state.rebase.offsetX = 0;
    this.state.rebase.offsetY = 0;
    this.state.rebase.offsetZ = 0;
    this.state.rebase.lastDeltaX = 0;
    this.state.rebase.lastDeltaY = 0;
    this.state.rebase.lastDeltaZ = 0;
    this.mountainField.setWorldSeed(normalizeSeedUint(cp.world.runSeed));
    this.mountainField.setOriginOffset(0, 0, 0);

    this.trailWindow.reset(cp.world.runSeed, cp.world.rootStartStageId, {
      forkMode: cp.world.forkMode,
      progressiveDifficulty: cp.world.rootProgressiveDifficulty,
      campaignTree: rootCampaignTree,
      startWithLevelEntry: cp.world.rootStartWithLevelEntry,
      terrainExperiment: null,
      pacingMode: cp.world.pacingMode,
      deferSegmentCreation: true,
    });
    this.trailWindow.replayBranchSteps(cp.world.branchSteps);

    const curr = this.trailWindow.curr;
    const isGoalStage = cp.kind === 'goal_stage' && curr.isGoalStage;
    const spawnS = isGoalStage
      ? Math.min(GOAL_STOP_TARGET_S, curr.length - 10)
      : cp.world.branchSteps.length > 0
        ? 6
        : 0;
    const spawnX = isGoalStage ? 0 : spawnS > 0 ? curr.sampleSafeX(spawnS) : 0;

    const f = this.checkpointFrameScratch;
    curr.sampleSpineFrame(spawnS, f);
    const absX = f.posX + spawnX * f.rightX;
    const absY = f.posY + spawnX * f.rightY;
    const absZ = f.posZ + spawnX * f.rightZ;
    if (absX !== 0 || absY !== 0 || absZ !== 0) {
      this.trailWindow.rebaseOrigin(absX, absY, absZ);
      this.state.rebase.offsetX = absX;
      this.state.rebase.offsetY = absY;
      this.state.rebase.offsetZ = absZ;
      // Parameter order on MountainField.setOriginOffset is (ox, oz, oy)
      this.mountainField.setOriginOffset(absX, absZ, absY);
    }

    if (
      this.trailWindow.prev &&
      this.trailWindow.prev.prevSegmentId !== null &&
      cp.world.prevParentEndDeliveryGapM !== null
    ) {
      this.layoutEngine.seedSegmentEndDeliveryGap(
        this.trailWindow.prev.prevSegmentId,
        cp.world.prevParentEndDeliveryGapM,
      );
    }

    this.trailWindow.finalizeDeferredReset();
    this.rebuildSpatialGrids();

    this.campaignController.restoreFromCheckpoint(cp.world.baseSeed, cp.campaign);
    this.campaignController.syncTotals(cp.score, cp.deliveredTotal, cp.goldenPickupsTotal);
    if (
      cp.gameMode === 'campaign' &&
      cp.campaign.active &&
      !isGoalStage &&
      !curr.isGoalStage
    ) {
      this.campaignController.recordTraversedSegmentMaxScore(
        curr.id,
        curr.forkBenchmarkMaxPoints,
      );
    }
    this.state.activeGoldenGlowMultiplier =
      cp.goldenGlowRemainingSec > 0
        ? Math.max(1, cp.activeGoldenGlowMultiplier ?? this.gameplayTuning.goldenGlow.pointMultiplier)
        : 1;
    if (this.campaignController.state.active) {
      this.campaignController.state.currentDepth = isGoalStage
        ? this.campaignController.state.treeDepth + 1
        : Math.max(1, curr.treeDepth);
    }

    const carriedLen = Math.min(cp.carriedPresents.length, this.state.maxCarryCapacity);
    this.state.carriedCount = carriedLen;
    for (let i = 0; i < MAX_CARRY_CAPACITY; i++) {
      if (i < carriedLen) {
        const p = cp.carriedPresents[i]!;
        this.state.carriedPresentDefIds[i] = p.defId;
        this.state.carriedPresentPoints[i] = p.points;
        this.state.carriedPresentTimeSec[i] = p.timeSec;
        this.state.carriedPresentGlowing[i] = p.glowing ? 1 : 0;
      } else {
        this.state.carriedPresentDefIds[i] = '';
        this.state.carriedPresentPoints[i] = 0;
        this.state.carriedPresentTimeSec[i] = 0;
        this.state.carriedPresentGlowing[i] = 0;
      }
    }
    this.collisionSystem.recomputePendingTotals();

    this.daylightClock.restoreFromCheckpoint(this.state, cp, !isGoalStage, isGoalStage);

    this.awaitingStartPushOff = !isGoalStage;
    this.physicsStepCtx.inGoalStage = isGoalStage;
    this.physics.setGoalAtRest(isGoalStage);
    this.goalPushedOff = false;
    this.goalStageCheckpointLatched = isGoalStage;
    this.levelTransition.resetGoalSegmentLatch();

    this.chapterStartGatePending =
      cp.kind === 'chapter_start' &&
      curr.isLevelEntry &&
      curr.goalBranchChoice === null &&
      curr.branchCampaignTree !== null;
    this.chapterStartGateSegId = this.chapterStartGatePending ? curr.id : -1;
    this.chapterStartGateBannerKind = 'next';

    this.placeSkierAtLocalOrigin(true, spawnS);

    if (options?.showContinueBanner && !isGoalStage) {
      this.chapterStartGatePending = false;
      this.chapterStartGateSegId = -1;
      const stageName = getStageDef(this.state.activeStageId)?.name ?? '';
      this.levelTransition.beginContinueBanner(
        this.campaignController,
        stageName,
        this.state.score,
      );
    }

    this.rootWorldRecipe.runSeed = cp.world.runSeed;
    this.rootWorldRecipe.rootStartStageId = cp.world.rootStartStageId;
    this.rootWorldRecipe.rootGameMode = cp.world.rootGameMode;
    this.rootWorldRecipe.rootCampaignLevel = cp.world.rootCampaignLevel;
    this.rootWorldRecipe.rootAttemptNumber = cp.world.rootAttemptNumber;
    this.rootWorldRecipe.rootStartWithLevelEntry = cp.world.rootStartWithLevelEntry;
    this.rootWorldRecipe.rootProgressiveDifficulty = cp.world.rootProgressiveDifficulty;

    copyRunCheckpointToMutable(cp, this.latestCheckpoint);
    this.latestCheckpoint.carriedCount = carriedLen;
    for (let i = carriedLen; i < this.latestCheckpoint.carriedPresents.length; i++) {
      const slot = this.latestCheckpoint.carriedPresents[i]!;
      slot.defId = '';
      slot.points = 0;
      slot.timeSec = 0;
      slot.glowing = false;
    }
    this.hasCheckpoint = true;
    this.checkpointSequence = Math.max(this.checkpointSequence + 1, cp.sequence);
    this.latestCheckpoint.sequence = this.checkpointSequence;
    return true;
  }

  /**
   * Immediately sets the Sunset clock elapsed ratio `[0, 1]` and snaps `sunsetProgress`
   * so QA scrubbing previews day-to-night lighting 1:1 without damping lag.
   */
  setClockElapsedRatio(elapsedRatio01: number): void {
    if (this.disposed) return;
    this.daylightClock.setClockElapsedRatio(elapsedRatio01, this.state, this.campaignController);
  }

  setClockElapsedRatioForQA(elapsedRatio01: number): void {
    runSetClockElapsedRatioForQA(this.qaHost, elapsedRatio01);
  }

  syncWeatherImmediateForQA(): void {
    if (this.disposed) return;
    this.syncWeatherImmediate(this.trailWindow.curr.stage.weather);
  }

  setCarriedPresentsCountForQA(count: number): void {
    runSetCarriedPresentsCountForQA(this.qaHost, count);
  }

  setGoldenGlowForQA(durationSec: number, pointMultiplier?: number): void {
    runSetGoldenGlowForQA(this.qaHost, durationSec, pointMultiplier);
  }

  triggerStumbleForQA(): void {
    triggerImpactForQA(this.qaHost, 'stumble');
  }

  triggerWipeoutForQA(): void {
    triggerImpactForQA(this.qaHost, 'wipeout');
  }

  setWhiteoutPhaseForQA(phase: QAWhiteoutPhase): void {
    runSetWhiteoutPhaseForQA(this.qaHost, phase);
  }

  seekFeatureForQA(
    feature: QASeekFeature,
    offsetM?: number,
    options?: QASeekFeatureOptions,
  ): boolean {
    return runSeekFeatureForQA(this.qaHost, feature, offsetM, options);
  }

  setBlizzardEnabled(enabled: boolean): void {
    this.state.activeWeather.blizzardEnabled = enabled;
  }

  setDebugDrawEnabled(enabled: boolean): void {
    this.debugDrawBuffer.enabled = enabled;
    if (!enabled) {
      this.debugDrawBuffer.clear();
    } else {
      this.debugDrawBuffer.update(
        this.trailWindow,
        this.pools,
        this.state.currSkier,
        this.state.surfaceSample,
      );
    }
  }

  setSkier(skierId: string): void {
    const def = getSkierDef(skierId);
    if (!def) return;
    this.skierDef = def;
    this.collisionSystem.setSkierDef(def);
    this.airliftController.setSkierDef(def);
    this.state.skierId = def.id;
    if (this.hasCheckpoint && this.state.tickCount === 0) {
      this.latestCheckpoint.skierId = def.id;
    }
    this.state.maxCarryCapacity = Math.min(MAX_CARRY_CAPACITY, def.stats.presentCapacity);
    const rr = this.gameplayTuning.recoveryAndRescue;
    const isAirliftWipeout =
      this.state.skierState === 'wipeout' &&
      this.state.airlift.active &&
      this.state.airlift.phase === 'approach';
    const activeTumbleOverrideSec =
      this.state.skierState === 'wipeout'
        ? this.airliftController.getActiveTumbleDurationOverrideSec()
        : undefined;
    this.state.wipeoutDurationSec = resolveWipeoutDurationSec(
      def,
      rr,
      isAirliftWipeout,
      activeTumbleOverrideSec,
    );
    this.state.invulnerableDurationSec = def.stats.invulnerableSec;
    if (this.state.wipeoutTimerSec > this.state.wipeoutDurationSec) {
      this.state.wipeoutTimerSec = this.state.wipeoutDurationSec;
    }
    if (this.state.invulnerableTimerSec > this.state.invulnerableDurationSec) {
      this.state.invulnerableTimerSec = this.state.invulnerableDurationSec;
    }
    const prevCarried = this.state.carriedCount;
    if (prevCarried > this.state.maxCarryCapacity) {
      for (let i = this.state.maxCarryCapacity; i < prevCarried; i++) {
        this.state.carriedPresentDefIds[i] = '';
        this.state.carriedPresentPoints[i] = 0;
        this.state.carriedPresentTimeSec[i] = 0;
        this.state.carriedPresentGlowing[i] = 0;
      }
      this.state.carriedCount = this.state.maxCarryCapacity;
      this.collisionSystem.recomputePendingTotals();
    }
  }

  sampleSurface(
    posX: number,
    posZ: number,
    hintSegmentId = this.state.surfaceSample.segmentId,
    hintS = this.state.surfaceSample.s,
    out = createSurfaceSample(),
  ): SurfaceSample {
    return this.surfaceSampler.sampleSurface(posX, posZ, hintSegmentId, hintS, out);
  }

  savePreviousPoses(): void {
    copySkierPose(this.state.currSkier, this.state.prevSkier);
    this.cameraRig.capturePrevious();
    this.pools.capturePreviousPoses();
  }

  startCampaignLevel(
    levelNumber = 1,
    reason: LevelStartReason = 'start',
    carryTotals?: Readonly<LevelStartSnapshot>,
    qaOverrides?: {
      readonly startStageId?: string;
      readonly startWithLevelEntry?: boolean;
    },
  ): void {
    if (this.disposed) return;
    const targetLevel = clamp(Math.round(levelNumber), 1, CAMPAIGN_LEVEL_COUNT);
    const started = this.campaignController.startLevel(
      this.baseSeed,
      targetLevel,
      reason,
      carryTotals,
      1,
    );
    const resolvedStartStageId = qaOverrides?.startStageId ?? started.levelDef.startStageId;
    const startWithLevelEntry = qaOverrides?.startWithLevelEntry ?? true;
    const clockSec = resolveCampaignClockLimitSec(started.levelDef, this.pacingMode);
    this.rebuildWorldInPlace({
      runSeed: started.levelSeed,
      startStageId: resolvedStartStageId,
      gameMode: 'campaign',
      progressiveDifficulty: false,
      campaignTree: this.campaignController.buildTreeConfig(),
      carriedTotals: started.snapshot,
      maxTimeSec: clockSec,
      initialClockSec: clockSec,
      startWithLevelEntry,
      startBannerKind:
        reason === 'replay' ? 'replay' : reason === 'restart' ? 'restart' : 'next',
    });
    this.emitLevelStarted(
      started.levelDef.levelNumber,
      started.levelDef.name,
      this.campaignController.state.attemptNumber,
      reason,
    );
  }

  retryCurrentLevel(): void {
    if (
      this.disposed ||
      this.state.gameMode !== 'campaign' ||
      !this.campaignController.state.active
    ) {
      return;
    }
    const retry = this.campaignController.prepareReplay();
    const clockSec = resolveCampaignClockLimitSec(retry.levelDef, this.pacingMode);
    this.rebuildWorldInPlace({
      runSeed: retry.levelSeed,
      startStageId: retry.levelDef.startStageId,
      gameMode: 'campaign',
      progressiveDifficulty: false,
      campaignTree: this.campaignController.buildTreeConfig(),
      carriedTotals: retry.snapshot,
      maxTimeSec: clockSec,
      initialClockSec: clockSec,
      startWithLevelEntry: true,
      startBannerKind: 'replay',
    });
    this.emitLevelStarted(
      retry.levelDef.levelNumber,
      retry.levelDef.name,
      this.campaignController.state.attemptNumber,
      'replay',
    );
  }

  startEndlessMode(
    seed: number | string = this.baseSeed,
    carryTotals?: Readonly<LevelStartSnapshot>,
    unlockedFromFinale = false,
  ): void {
    if (this.disposed) return;
    this.baseSeed = seed;
    this.campaignController.configureInactive(unlockedFromFinale);
    this.rebuildWorldInPlace({
      runSeed: seed,
      startStageId: DEFAULT_ENTRY_STAGE_ID,
      gameMode: 'endless',
      progressiveDifficulty: true,
      campaignTree: null,
      carriedTotals: carryTotals,
      maxTimeSec: this.daylightClock.getMaxClockSec(),
      initialClockSec: 0,
      startWithLevelEntry: true,
    });
  }

  jumpToGoalStageForQA(): boolean {
    return runJumpToGoalStageForQA(this.qaHost);
  }

  setLevelScoreForQA(levelScore: number, deliveredCount?: number): void {
    runSetLevelScoreForQA(this.qaHost, levelScore, deliveredCount);
  }

  reset(
    seed: number | string = this.baseSeed,
    skierId?: string,
    options?: SkiSimulationResetOptions,
  ): void {
    const prevMode = this.state.gameMode;
    this.baseSeed = seed;
    if (options?.forkMode) {
      this.forkMode = options.forkMode;
    }
    if (options?.pacingMode !== undefined) {
      this.setPacingMode(options.pacingMode);
    }
    if (skierId) {
      this.setSkier(skierId);
    }
    const targetMode = options?.gameMode ?? this.state.gameMode;

    if (targetMode === 'campaign') {
      this.startCampaignLevel(
        options?.campaignLevel ?? 1,
        'start',
        undefined,
        options?.startStageId !== undefined || options?.startWithLevelEntry !== undefined
          ? {
              startStageId: options.startStageId,
              startWithLevelEntry: options.startWithLevelEntry,
            }
          : undefined,
      );
      return;
    }

    const startStageId =
      options?.startStageId ??
      (prevMode === 'campaign' ? DEFAULT_ENTRY_STAGE_ID : this.startStageId);
    const progressiveDifficulty =
      options?.progressiveDifficulty ??
      (prevMode === 'campaign' ? true : this.progressiveDifficulty);
    this.campaignController.configureInactive(false);
    this.rebuildWorldInPlace({
      runSeed: seed,
      startStageId,
      gameMode: targetMode,
      progressiveDifficulty,
      campaignTree: null,
      maxTimeSec: this.daylightClock.getMaxClockSec(),
      initialClockSec: targetMode === 'sunset' ? this.daylightClock.getInitialClockSec() : 0,
      startStationary: options?.startStationary,
      terrainExperiment: options?.terrainExperiment ?? null,
    });
  }

  step(fixedDt: number, intent: PlayerIntent): void {
    if (this.disposed || this.state.paused || this.state.gameOver) return;
    const dt = clamp(fixedDt, 0, 0.05);
    if (dt <= 0) return;

    this.state.tickCount++;

    if (this.levelTransition.isHolding()) {
      this.state.clockDrainRate = 0;
      copySkierPose(this.state.currSkier, this.state.prevSkier);
      this.levelTransition.stepHold(dt, this.campaignController);
      this.syncPushOffState();
      this.debugDrawBuffer.update(
        this.trailWindow,
        this.pools,
        this.state.currSkier,
        this.state.surfaceSample,
      );
      return;
    }

    const wasBlockingStartPushOff = this.levelTransition.blocksStartPushOff();
    this.levelTransition.stepAngelDepart(dt, this.campaignController);
    const openingClockFrozen = this.levelTransition.stepOpening(dt, this.campaignController);
    this.levelTransition.stepDismissing(dt, this.campaignController);
    const dawnClockGrace = this.daylightClock.advanceDawnSweepTimer(dt);
    const inGoalAtStart =
      this.state.gameMode === 'campaign' && this.campaignController.state.inGoalStage;
    const curr = this.state.currSkier;
    let launchedThisStep = false;

    if (this.awaitingStartPushOff) {
      if (this.stepAwaitingStartPushOff(dt, intent, !wasBlockingStartPushOff) === 'holding') {
        return;
      }
      launchedThisStep = true;
    }

    this.state.elapsedSec += dt;

    const clockResult = this.daylightClock.stepClock(
      dt,
      this.state,
      this.campaignController,
      inGoalAtStart,
      this.levelTransition.getPhase(),
      openingClockFrozen,
      dawnClockGrace,
    );
    if (clockResult === 'campaign_timeout') {
      this.levelTransition.beginTimeout(this.campaignController, this.eventBus);
    } else if (clockResult === 'sunset_game_over') {
      return;
    }
    if (this.qaLockedSunsetProgress !== null && !this.daylightClock.getAutoTimerEnabled()) {
      this.state.sunsetProgress = this.qaLockedSunsetProgress;
    }

    if (this.state.invulnerableTimerSec > 0) {
      this.state.invulnerableTimerSec = Math.max(0, this.state.invulnerableTimerSec - dt);
    }
    if (this.state.goldenGlowRemainingSec > 0) {
      this.state.goldenGlowRemainingSec = Math.max(0, this.state.goldenGlowRemainingSec - dt);
      if (this.state.goldenGlowRemainingSec <= 0) {
        this.state.activeGoldenGlowMultiplier = 1;
      }
    }

    const prevX = curr.posX;
    const prevY = curr.posY;
    const prevZ = curr.posZ;
    this.resetStepOutcome();

    if (inGoalAtStart && this.maybeTriggerGoalPushOff(intent)) {
      launchedThisStep = true;
    }

    const isClosing = this.levelTransition.isClosing();
    const suppressHazards = inGoalAtStart || isClosing;
    const timeoutIntent = this.levelTransition.getTimeoutClosingIntent();
    const activeIntent =
      timeoutIntent ?? (launchedThisStep ? this.neutralLaunchIntentScratch : intent);

    // 1. Skier physics / wipeout / airlift state machine
    this.stepSkierMotionAndRescue(dt, activeIntent, suppressHazards, inGoalAtStart);

    const stepDistXZ =
      this.state.skierState !== 'airlift' ? Math.hypot(curr.posX - prevX, curr.posZ - prevZ) : 0;
    this.state.distanceM += stepDistXZ;

    // 2. Advance creatures, tossed presents, ski tracks, delivery celebration timers
    this.creatureSystem.step(
      dt,
      curr.posX,
      curr.posZ,
      curr.headingRad,
      this.pools.creatures,
      this.surfaceSampler,
      this.eventBus,
    );
    this.pools.tossedPresents.step(dt);
    this.pools.presents.stepDeflections(dt);
    this.pools.skiTracks.stepAges(dt);
    this.pools.deliveryZones.stepTimers(dt);
    this.pools.slalomGates.stepBends(dt);

    // 3. Slalom gates, magnetic pickups, auto-toss delivery zones & obstacle collisions
    if (this.state.skierState === 'skiing' || this.state.skierState === 'recovering') {
      if (!suppressHazards) {
        this.collisionSystem.stepActiveCollisions(prevX, prevY, prevZ, this.stepOutcomeScratch);
      } else if (inGoalAtStart && !isClosing) {
        this.collisionSystem.checkDeliveryZones();
        this.collisionSystem.checkSolidStructureCollisions(this.stepOutcomeScratch.hitStructureIndex);
      }
    }

    // 4. Advance 4-slot TrailWindow, prune unchosen forks / old segments & update campaign state
    const activeSeg = this.stepTrailProgressionAndCampaign(dt, stepDistXZ);
    this.sceneryStore.invalidateForFieldChange(this.mountainField);
    this.sceneryStore.invalidateForLandmarkChange(this.trailWindow, this.mountainField);

    if (this.chapterStartGatePending && !this.awaitingStartPushOff) {
      if (this.levelTransition.getPhase() !== 'none' || inGoalAtStart) {
        this.chapterStartGatePending = false;
        this.chapterStartGateSegId = -1;
      } else if (
        this.trailWindow.curr.id !== this.chapterStartGateSegId ||
        this.state.surfaceSample.segmentId !== this.chapterStartGateSegId ||
        this.state.surfaceSample.s >= CHAPTER_START_GATE_S
      ) {
        this.chapterStartGatePending = false;
        this.chapterStartGateSegId = -1;
        this.levelTransition.beginChapterBanner(
          this.campaignController,
          this.chapterStartGateBannerKind,
        );
      }
    }

    if (
      this.levelTransition.stepClosing(
        dt,
        this.campaignController,
        this.onExecutePendingWorldSwap,
      )
    ) {
      this.debugDrawBuffer.update(
        this.trailWindow,
        this.pools,
        this.state.currSkier,
        this.state.surfaceSample,
      );
      return;
    }

    // 5. Weather transition
    this.updateWeather(dt, activeSeg ?? this.trailWindow.curr);

    // 6. Chase camera with 25m/45m crest elevation look-ahead + helicopter airlift / angel / Goal vista framing
    const goalVistaWeight =
      this.state.gameMode === 'campaign' &&
      this.campaignController.state.inGoalStage &&
      !this.goalPushedOff &&
      (activeSeg?.goalThemeId ?? this.trailWindow.curr.goalThemeId) === 'alpine_village'
        ? 1
        : 0;
    this.cameraRig.update(
      dt,
      curr,
      this.state.surfaceSample,
      this.surfaceSampler,
      this.state.airlift,
      this.levelTransition.getAngelCameraWeight(this.campaignController),
      this.pools.structures,
      this.pools.hazards,
      this.trailWindow,
      goalVistaWeight,
      this.pools.decks,
      this.state.speedBoostIntensity,
    );

    // 7. Translation-only 128m World Floating Origin Rebase
    if (
      Math.abs(curr.posX) >= WORLD_REBASE_THRESHOLD_M ||
      Math.abs(curr.posY) >= WORLD_REBASE_THRESHOLD_M ||
      Math.abs(curr.posZ) >= WORLD_REBASE_THRESHOLD_M
    ) {
      this.performOriginRebase(curr.posX, curr.posY, curr.posZ);
    }

    // 8. Debug draw buffer update
    this.debugDrawBuffer.update(this.trailWindow, this.pools, curr, this.state.surfaceSample);
    this.syncPushOffState();
  }

  private stepAwaitingStartPushOff(
    dt: number,
    intent: PlayerIntent,
    allowLaunch: boolean,
  ): 'holding' | 'launched' {
    const curr = this.state.currSkier;
    this.state.clockDrainRate = 0;
    const canLaunchStart = allowLaunch && !this.levelTransition.blocksStartPushOff();
    if (canLaunchStart && intent.pushOff) {
      this.awaitingStartPushOff = false;
      const surf = this.state.surfaceSample;
      const trailYaw = Math.atan2(-surf.tangentX, -surf.tangentZ);
      const dir = clamp(intent.pushOffDir ?? 0, -1, 1);
      const power = clamp(intent.pushOffPower ?? PUSH_OFF_TUNING.keyboardStartPower, 0, 1);
      const launchHeadingRad = wrapAngle(trailYaw - dir * PUSH_OFF_TUNING.maxLaunchAngleRad);
      const launchSpeed = lerp(
        PUSH_OFF_TUNING.minStartSpeedMps,
        PUSH_OFF_TUNING.maxStartSpeedMps,
        power,
      );
      this.physics.triggerStartPushOff(launchHeadingRad, launchSpeed, surf, curr);
      this.contactSolver.teleportCharacter(
        curr.posX,
        curr.posY,
        curr.posZ,
        curr.velX,
        curr.velY,
        curr.velZ,
      );
      this.physics.syncSolverPose(curr.posX, curr.posY, curr.posZ);
      this.levelTransition.beginDismissIfAwaiting(this.campaignController);
      return 'launched';
    }

    const tr = this.campaignController.state.transition;
    const dropAlt = tr.angelPhase === 'descending' ? tr.dropAltitudeM : 0;
    curr.posY = this.state.surfaceSample.groundY + dropAlt;
    curr.grounded = dropAlt <= 0.01;
    curr.contactWeight = curr.grounded ? 1 : 0;
    curr.velX = 0;
    curr.velY = 0;
    curr.velZ = 0;
    curr.speed = 0;
    curr.carveAngleRad = 0;
    curr.braking = false;
    curr.brakeAmount = 0;
    curr.walking = false;
    this.contactSolver.syncWorld(
      curr.posX,
      curr.posY,
      curr.posZ,
      dt,
      this.mountainField,
      this.pools,
      false,
    );
    this.contactSolver.teleportCharacter(curr.posX, curr.posY, curr.posZ, 0, 0, 0);
    this.physics.syncSolverPose(curr.posX, curr.posY, curr.posZ);
    this.updateWeather(dt, this.trailWindow.curr);
    this.cameraRig.update(
      dt,
      curr,
      this.state.surfaceSample,
      this.surfaceSampler,
      this.state.airlift,
      this.levelTransition.getAngelCameraWeight(this.campaignController),
      this.pools.structures,
      this.pools.hazards,
      this.trailWindow,
      0,
      this.pools.decks,
    );
    this.debugDrawBuffer.update(this.trailWindow, this.pools, curr, this.state.surfaceSample);
    this.syncPushOffState();
    return 'holding';
  }

  private maybeTriggerGoalPushOff(intent: PlayerIntent): boolean {
    if (!this.physics.isGoalAtRest() || !intent.pushOff) return false;
    const curr = this.state.currSkier;
    const surf = this.state.surfaceSample;
    const trailYaw = Math.atan2(-surf.tangentX, -surf.tangentZ);
    const dir = clamp(intent.pushOffDir ?? 0, -1, 1);
    const power = clamp(intent.pushOffPower ?? PUSH_OFF_TUNING.keyboardGoalPower, 0, 1);
    const launchHeadingRad = wrapAngle(trailYaw - dir * PUSH_OFF_TUNING.maxLaunchAngleRad);
    const launchSpeed = lerp(
      PUSH_OFF_TUNING.minGoalSpeedMps,
      PUSH_OFF_TUNING.maxGoalSpeedMps,
      power,
    );
    this.physics.triggerGoalPushOff(launchHeadingRad, launchSpeed, surf, curr);
    this.contactSolver.teleportCharacter(
      curr.posX,
      curr.posY,
      curr.posZ,
      curr.velX,
      curr.velY,
      curr.velZ,
    );
    this.physics.syncSolverPose(curr.posX, curr.posY, curr.posZ);
    this.goalPushedOff = true;
    return true;
  }

  private stepSkierMotionAndRescue(
    dt: number,
    activeIntent: PlayerIntent,
    suppressHazards: boolean,
    inGoal: boolean,
  ): void {
    const curr = this.state.currSkier;
    this.physicsStepCtx.skierDef = this.skierDef;
    this.physicsStepCtx.invulnerable = this.state.invulnerableTimerSec > 0;
    this.physicsStepCtx.inGoalStage = inGoal;
    if (inGoal) {
      const seg = this.trailWindow.getActiveSegmentById(this.state.surfaceSample.segmentId);
      this.physicsStepCtx.goalThemeId = seg?.goalThemeId ?? this.trailWindow.curr.goalThemeId;
      this.physicsStepCtx.goalVillageLayout =
        seg?.goalVillageLayout ?? this.trailWindow.curr.goalVillageLayout ?? null;
    } else {
      this.physicsStepCtx.goalThemeId = 'none';
      this.physicsStepCtx.goalVillageLayout = null;
    }

    if (this.state.skierState === 'skiing' || this.state.skierState === 'recovering') {
      this.physics.stepSkiing(
        dt,
        activeIntent,
        curr,
        this.physicsStepCtx,
        this.stepOutcomeScratch,
      );
      if (this.stepOutcomeScratch.enteredSpeedPatchIndex >= 0) {
        this.evSpeedPatchEntered.patchIndex = this.stepOutcomeScratch.enteredSpeedPatchIndex;
        this.evSpeedPatchEntered.kind = this.stepOutcomeScratch.enteredSpeedPatchKind;
        this.evSpeedPatchEntered.strength = this.stepOutcomeScratch.enteredSpeedPatchStrength;
        this.evSpeedPatchEntered.worldX = curr.posX;
        this.evSpeedPatchEntered.worldY = curr.posY;
        this.evSpeedPatchEntered.worldZ = curr.posZ;
        this.eventBus.emit('SPEED_PATCH_ENTERED', this.evSpeedPatchEntered);
      }
      if (this.state.skierState === 'recovering' && this.state.invulnerableTimerSec <= 1.2) {
        this.state.skierState = 'skiing';
      }

      const triggeredWipeout =
        !suppressHazards && this.state.invulnerableTimerSec <= 0
          ? this.collisionSystem.handlePhysicsOutcomeImpacts(this.stepOutcomeScratch)
          : false;
      this.airliftController.checkChasmAndOffPisteRescue(dt, suppressHazards, triggeredWipeout);
      if (this.state.skierState !== 'skiing' && this.state.skierState !== 'recovering') {
        this.physics.resetSpeedBoost();
      }
    } else if (this.state.skierState === 'wipeout') {
      // Solid 3D wipeout tumble through Jolt (3D tangential gravity + tumble friction + solid deflection)
      this.physics.stepWipeout(dt, curr, this.physicsStepCtx);
      if (!this.levelTransition.isClosing()) {
        this.airliftController.stepWipeoutRecovery(dt);
      }
    } else if (this.state.skierState === 'airlift') {
      this.physics.resetSpeedBoost();
      this.airliftController.stepAirliftCarry(dt);
    }

    this.state.speedBoostRemainingSec = this.physics.getSpeedBoostRemainingSec();
    this.state.speedBoostIntensity = this.physics.getSpeedBoostIntensity();
    this.airliftController.stepDepartIfActive(dt);
  }

  private stepTrailProgressionAndCampaign(dt: number, stepDistXZ: number): TrailSegment | null {
    const curr = this.state.currSkier;
    const windowResult = this.trailWindow.updateProgression(
      this.state.surfaceSample.segmentId,
      this.state.surfaceSample.s,
      DEFAULT_FORK_PRUNE_DISTANCE_M,
      curr.posX,
      curr.posZ,
    );
    if (windowResult.forkEntered) {
      const enteredSeg = windowResult.forkEntered.newSegment;
      if (
        this.state.gameMode === 'campaign' &&
        this.campaignController.state.active &&
        !this.campaignController.state.inGoalStage &&
        !enteredSeg.isGoalStage
      ) {
        this.campaignController.recordTraversedSegmentMaxScore(
          enteredSeg.id,
          enteredSeg.forkBenchmarkMaxPoints,
        );
      }
      this.state.activeStageId = enteredSeg.stageId;
      this.evForkEntered.chosenSide = windowResult.forkEntered.chosenSide;
      this.evForkEntered.newSegmentId = enteredSeg.id;
      this.evForkEntered.newStageId = enteredSeg.stageId;
      this.evForkEntered.previousStageId = windowResult.forkEntered.previousStageId;
      this.latchCheckpoint('fork', enteredSeg);
      this.eventBus.emit('FORK_ENTERED', this.evForkEntered);
    }
    if (windowResult.prunedIds.length > 0) {
      this.pruneAndSyncPools(windowResult.prunedIds);
    }
    if (
      this.state.gameMode === 'campaign' &&
      this.campaignController.state.active &&
      !this.campaignController.state.inGoalStage &&
      !this.trailWindow.curr.isGoalStage
    ) {
      this.campaignController.recordTraversedSegmentMaxScore(
        this.trailWindow.curr.id,
        this.trailWindow.curr.forkBenchmarkMaxPoints,
      );
    }

    // Update activeStageId continuously when on active segment
    const activeSeg = this.trailWindow.getActiveSegmentById(this.state.surfaceSample.segmentId);
    if (activeSeg) {
      this.state.activeStageId = activeSeg.stageId;
    }

    if (!this.levelTransition.isClosing()) {
      if (
        this.state.gameMode === 'campaign' &&
        activeSeg?.isGoalStage &&
        this.state.skierState !== 'airlift' &&
        !(
          this.state.skierState === 'wipeout' &&
          this.state.airlift.active &&
          this.state.airlift.phase === 'approach'
        )
      ) {
        if (activeSeg.prevSegmentId !== null) {
          const prevOfGoal = this.trailWindow.getActiveSegmentById(activeSeg.prevSegmentId);
          if (prevOfGoal && !prevOfGoal.isGoalStage) {
            this.campaignController.recordTraversedSegmentMaxScore(
              prevOfGoal.id,
              prevOfGoal.forkBenchmarkMaxPoints,
            );
          }
        }
        if (
          this.campaignController.latchGoalReached(
            this.state.timeRemainingSec,
            this.state.score,
            this.state.deliveredTotal,
            this.state.goldenPickupsTotal,
            activeSeg.seed,
          )
        ) {
          this.state.skierState = 'skiing';
          this.state.wipeoutTimerSec = 0;
          if (this.state.airlift.phase === 'depart') {
            this.airliftController.resetTrapTimers();
          } else {
            this.airliftController.resetAll();
          }
          this.state.clockDrainRate = 0;
          this.physicsStepCtx.inGoalStage = true;
          this.physics.resetSpeedBoost();
          this.state.speedBoostRemainingSec = 0;
          this.state.speedBoostIntensity = 0;
          this.goalPushedOff = false;
          this.emitGoalReached();
        }
      }

      if (
        this.state.gameMode === 'campaign' &&
        this.campaignController.state.inGoalStage &&
        this.state.skierState !== 'wipeout' &&
        this.state.skierState !== 'airlift' &&
        activeSeg &&
        activeSeg.goalBranchChoice !== null
      ) {
        const goalSegId = this.trailWindow.curr.isGoalStage
          ? this.trailWindow.curr.id
          : this.trailWindow.prev?.isGoalStage
            ? this.trailWindow.prev.id
            : -1;
        if (this.levelTransition.canCommitGoalSegment(goalSegId)) {
          this.commitSeamlessGoalGate(goalSegId, activeSeg.goalBranchChoice, activeSeg);
        }
      }

      this.campaignController.stepActiveMetrics(dt, stepDistXZ, activeSeg?.treeDepth);
      this.campaignController.syncTotals(
        this.state.score,
        this.state.deliveredTotal,
        this.state.goldenPickupsTotal,
      );
      if (
        this.state.gameMode === 'campaign' &&
        this.campaignController.state.active &&
        this.campaignController.state.inGoalStage &&
        !this.goalStageCheckpointLatched &&
        activeSeg?.isGoalStage &&
        this.physics.isGoalAtRest()
      ) {
        this.goalStageCheckpointLatched = true;
        this.latchCheckpoint('goal_stage', activeSeg);
      }
    }

    return activeSeg;
  }

  private rebuildWorldInPlace(params: {
    runSeed: number | string;
    startStageId: string;
    gameMode: GameMode;
    progressiveDifficulty: boolean;
    campaignTree: CampaignTreeConfig | null;
    carriedTotals?: Readonly<LevelStartSnapshot>;
    maxTimeSec: number;
    initialClockSec: number;
    preserveTransition?: boolean;
    startWithLevelEntry?: boolean;
    startStationary?: boolean;
    startBannerKind?: 'next' | 'replay' | 'restart';
    terrainExperiment?: TerrainExperimentSpec | null;
  }): void {
    if (!params.preserveTransition) {
      this.levelTransition.cancel(this.campaignController);
    }
    this.qaLockedSunsetProgress = null;
    this.seed = params.runSeed;
    this.startStageId = params.startStageId;
    this.state.gameMode = params.gameMode;
    this.progressiveDifficulty = params.progressiveDifficulty;

    this.pools.clear();
    this.sceneryStore.clearAll();
    this.collisionSystem.resetForWorld(params.runSeed);
    this.physics.reset();
    this.contactSolver.reset();
    this.layoutEngine.reset(params.runSeed, this.pacingMode);
    this.state.pacingMode = this.pacingMode;

    this.state.worldGeneration += 1;
    this.state.tickCount = 0;
    this.state.elapsedSec = 0;
    this.state.distanceM = 0;
    this.state.paused = false;
    this.state.gameOver = false;
    const startStationary = Boolean(params.startStationary ?? params.startWithLevelEntry);
    this.awaitingStartPushOff = startStationary;
    this.chapterStartGatePending = false;
    this.chapterStartGateSegId = -1;
    this.chapterStartGateBannerKind = 'next';
    this.goalPushedOff = false;
    this.daylightClock.resetForWorld(
      this.state,
      params.gameMode,
      params.maxTimeSec,
      params.initialClockSec,
      startStationary,
    );
    this.state.skierState = 'skiing';
    this.airliftController.resetAll();
    this.physicsStepCtx.inGoalStage = false;
    this.levelTransition.resetGoalSegmentLatch();
    this.state.wipeoutTimerSec = 0;
    this.state.invulnerableTimerSec = 0;
    this.state.score = params.carriedTotals ? params.carriedTotals.score : 0;
    this.state.goldenGlowRemainingSec = 0;
    this.state.goldenGlowDurationSec = this.gameplayTuning.goldenGlow.durationSec;
    this.state.activeGoldenGlowMultiplier = 1;
    this.state.speedBoostRemainingSec = 0;
    this.state.speedBoostIntensity = 0;
    this.state.carriedCount = 0;
    this.state.carriedPresentDefIds.fill('');
    this.state.carriedPresentPoints.fill(0);
    this.state.carriedPresentTimeSec.fill(0);
    this.state.carriedPresentGlowing.fill(0);
    this.state.pendingDeliveryPoints = 0;
    this.state.pendingDeliveryTimeSec = 0;
    this.state.deliveredTotal = params.carriedTotals ? params.carriedTotals.deliveredTotal : 0;
    this.state.goldenPickupsTotal = params.carriedTotals
      ? params.carriedTotals.goldenPickupsTotal
      : 0;

    this.state.rebase.rebaseCount = 0;
    this.state.rebase.offsetX = 0;
    this.state.rebase.offsetY = 0;
    this.state.rebase.offsetZ = 0;
    this.state.rebase.lastDeltaX = 0;
    this.state.rebase.lastDeltaY = 0;
    this.state.rebase.lastDeltaZ = 0;
    this.mountainField.setWorldSeed(normalizeSeedUint(params.runSeed));
    this.mountainField.setOriginOffset(0, 0, 0);

    // Reset trail window after clearing pools so segment creation bakes cleanly into empty pools
    this.trailWindow.reset(params.runSeed, params.startStageId, {
      forkMode: this.forkMode,
      progressiveDifficulty: this.progressiveDifficulty,
      campaignTree: params.campaignTree,
      startWithLevelEntry: params.startWithLevelEntry,
      terrainExperiment: params.terrainExperiment ?? null,
      pacingMode: this.pacingMode,
    });
    if (params.gameMode === 'campaign' && !this.trailWindow.curr.isGoalStage) {
      this.campaignController.recordTraversedSegmentMaxScore(
        this.trailWindow.curr.id,
        this.trailWindow.curr.forkBenchmarkMaxPoints,
      );
    }
    if (
      !params.preserveTransition &&
      params.gameMode === 'campaign' &&
      this.trailWindow.curr.isLevelEntry &&
      this.trailWindow.curr.goalBranchChoice === null &&
      this.trailWindow.curr.branchCampaignTree !== null
    ) {
      this.chapterStartGatePending = true;
      this.chapterStartGateSegId = this.trailWindow.curr.id;
      this.chapterStartGateBannerKind = params.startBannerKind ?? 'next';
    }
    this.rebuildSpatialGrids();

    this.rootWorldRecipe.runSeed = params.runSeed;
    this.rootWorldRecipe.rootStartStageId = params.startStageId;
    this.rootWorldRecipe.rootGameMode = params.gameMode;
    this.rootWorldRecipe.rootCampaignLevel = params.campaignTree?.levelNumber ?? 0;
    this.rootWorldRecipe.rootAttemptNumber = params.campaignTree
      ? this.campaignController.state.attemptNumber
      : 0;
    this.rootWorldRecipe.rootStartWithLevelEntry = Boolean(
      params.startWithLevelEntry ?? params.campaignTree !== null,
    );
    this.rootWorldRecipe.rootProgressiveDifficulty = params.progressiveDifficulty;
    this.goalStageCheckpointLatched = false;

    this.placeSkierAtLocalOrigin(startStationary, 0);

    if (params.terrainExperiment == null) {
      this.latchCheckpoint(
        params.gameMode === 'campaign' ? 'chapter_start' : 'endless_start',
        this.trailWindow.curr,
      );
    } else {
      this.hasCheckpoint = false;
    }
  }

  private placeSkierAtLocalOrigin(startStationary: boolean, hintS = 0): void {
    // Place skier cleanly on start of segment 1
    this.surfaceSampler.sampleSurface(
      0,
      0,
      this.trailWindow.curr.id,
      hintS,
      this.state.surfaceSample,
    );
    const curr = this.state.currSkier;
    curr.posX = 0;
    curr.posY = this.state.surfaceSample.groundY;
    curr.posZ = 0;
    curr.headingRad = Math.atan2(
      -this.state.surfaceSample.tangentX,
      -this.state.surfaceSample.tangentZ,
    );
    const initSpeed = startStationary ? 0 : this.gameplayTuning.recoveryAndRescue.initialRunSpeedMps;
    curr.velX = this.state.surfaceSample.tangentX * initSpeed;
    curr.velY = this.state.surfaceSample.tangentY * initSpeed;
    curr.velZ = this.state.surfaceSample.tangentZ * initSpeed;
    curr.carveAngleRad = 0;
    curr.pitchRad = Math.asin(clamp(this.state.surfaceSample.tangentY, -0.9, 0.9));
    curr.speed = initSpeed;
    curr.groundY = this.state.surfaceSample.groundY;
    curr.normalX = this.state.surfaceSample.normalX;
    curr.normalY = this.state.surfaceSample.normalY;
    curr.normalZ = this.state.surfaceSample.normalZ;
    curr.grounded = true;
    curr.contactWeight = 1;
    curr.braking = false;
    curr.brakeAmount = 0;
    curr.tuckAmount = 0;
    curr.walking = false;
    curr.walkPhaseRad = 0;
    copySkierPose(curr, this.state.prevSkier);

    this.contactSolver.syncWorld(
      curr.posX,
      curr.posY,
      curr.posZ,
      1 / 60,
      this.mountainField,
      this.pools,
      true,
    );
    this.contactSolver.teleportCharacter(
      curr.posX,
      curr.posY,
      curr.posZ,
      curr.velX,
      curr.velY,
      curr.velZ,
    );
    this.physics.syncSolverPose(curr.posX, curr.posY, curr.posZ);

    this.state.activeStageId = this.trailWindow.curr.stageId;
    this.syncWeatherImmediate(this.trailWindow.curr.stage.weather);
    this.cameraRig.reset(
      curr,
      this.state.surfaceSample,
      this.surfaceSampler,
      0,
      this.pools.structures,
      this.pools.hazards,
      this.trailWindow,
      this.pools.decks,
    );
    this.debugDrawBuffer.update(this.trailWindow, this.pools, curr, this.state.surfaceSample);
    this.syncPushOffState();
  }

  /**
   * Captures durable checkpoint state into the pre-allocated `latestCheckpoint` latch buffer
   * with zero heap allocations so `step()` stays allocation-free.
   */
  private latchCheckpoint(kind: RunCheckpointKind, anchorSeg: TrailSegment): void {
    const tw = this.trailWindow;
    let pendingStep: TrailBranchSlot | null = null;
    if (anchorSeg.id === tw.curr.id) {
      pendingStep = null;
    } else if (tw.nextLeft !== null && anchorSeg.id === tw.nextLeft.id) {
      pendingStep = 'left';
    } else if (tw.nextCenter !== null && anchorSeg.id === tw.nextCenter.id) {
      pendingStep = 'center';
    } else if (tw.nextRight !== null && anchorSeg.id === tw.nextRight.id) {
      pendingStep = 'right';
    } else {
      return;
    }

    const cp = this.latestCheckpoint;
    cp.kind = kind;
    this.checkpointSequence += 1;
    cp.sequence = this.checkpointSequence;

    cp.world.baseSeed = this.baseSeed;
    cp.world.runSeed = this.rootWorldRecipe.runSeed;
    cp.world.rootStartStageId = this.rootWorldRecipe.rootStartStageId;
    cp.world.rootGameMode = this.rootWorldRecipe.rootGameMode;
    cp.world.rootCampaignLevel = this.rootWorldRecipe.rootCampaignLevel;
    cp.world.rootAttemptNumber = this.rootWorldRecipe.rootAttemptNumber;
    cp.world.rootStartWithLevelEntry = this.rootWorldRecipe.rootStartWithLevelEntry;
    cp.world.rootProgressiveDifficulty = this.rootWorldRecipe.rootProgressiveDifficulty;
    cp.world.forkMode = this.forkMode;
    cp.world.pacingMode = this.pacingMode;

    const committed = tw.getCommittedBranchSteps();
    cp.world.branchSteps.length = 0;
    for (let i = 0; i < committed.length; i++) {
      cp.world.branchSteps.push(committed[i]!);
    }
    if (pendingStep !== null) {
      cp.world.branchSteps.push(pendingStep);
    }

    const futurePrev = pendingStep === null ? tw.prev : tw.curr;
    cp.world.prevParentEndDeliveryGapM =
      futurePrev !== null && futurePrev.endDeliveryGapM !== null
        ? futurePrev.prevEndDeliveryGapM
        : null;

    cp.gameMode = this.state.gameMode;
    cp.skierId = this.state.skierId;
    cp.blizzardEnabled = this.state.activeWeather.blizzardEnabled;
    cp.tickCount = this.state.tickCount;
    cp.elapsedSec = this.state.elapsedSec;
    cp.distanceM = this.state.distanceM;
    cp.score = this.state.score;
    cp.deliveredTotal = this.state.deliveredTotal;
    cp.goldenPickupsTotal = this.state.goldenPickupsTotal;
    cp.goldenGlowRemainingSec = this.state.goldenGlowRemainingSec;
    cp.activeGoldenGlowMultiplier =
      this.state.goldenGlowRemainingSec > 0
        ? Math.max(1, this.state.activeGoldenGlowMultiplier)
        : 1;

    const carriedLen = Math.min(this.state.carriedCount, cp.carriedPresents.length);
    cp.carriedCount = carriedLen;
    for (let i = 0; i < cp.carriedPresents.length; i++) {
      const slot = cp.carriedPresents[i]!;
      if (i < carriedLen) {
        slot.defId = this.state.carriedPresentDefIds[i]!;
        slot.points = this.state.carriedPresentPoints[i]!;
        slot.timeSec = this.state.carriedPresentTimeSec[i]!;
        slot.glowing = this.state.carriedPresentGlowing[i] !== 0;
      } else {
        slot.defId = '';
        slot.points = 0;
        slot.timeSec = 0;
        slot.glowing = false;
      }
    }

    cp.clockEnabled = this.state.clockEnabled;
    cp.timeRemainingSec = this.state.timeRemainingSec;
    cp.maxTimeSec = this.state.maxTimeSec;
    cp.sunsetProgress = this.state.sunsetProgress;
    cp.endlessDayCycleSec = this.daylightClock.getEndlessDayCycleSec();

    const cState = this.campaignController.state;
    const cSnap = this.campaignController.getSnapshot();
    cp.campaign.active = cState.active;
    cp.campaign.levelNumber = cState.levelNumber;
    cp.campaign.attemptNumber = cState.attemptNumber;
    cp.campaign.inGoalStage = cState.inGoalStage;
    cp.campaign.campaignCompleted = cState.campaignCompleted;
    cp.campaign.endlessUnlockedFromFinale = cState.endlessUnlockedFromFinale;
    cp.campaign.snapshotScore = cSnap.score;
    cp.campaign.snapshotDeliveredTotal = cSnap.deliveredTotal;
    cp.campaign.snapshotGoldenPickupsTotal = cSnap.goldenPickupsTotal;
    cp.campaign.levelMaxScore = cState.levelMaxScore;
    this.campaignController.copyCountedMaxScoreSegmentIdsTo(cp.campaign.countedMaxScoreSegmentIds);
    cp.campaign.levelDistanceM = cState.levelDistanceM;
    cp.campaign.levelElapsedSec = cState.levelElapsedSec;
    cp.campaign.goalStageElapsedSec = cState.goalStageElapsedSec;
    cp.campaign.goalStageSeed = cState.goalStageSeed;
    cp.campaign.goalTimeRemainingSec = cState.goalTimeRemainingSec;

    this.hasCheckpoint = true;
  }

  private syncPushOffState(): void {
    if (this.awaitingStartPushOff && !this.levelTransition.blocksStartPushOff()) {
      this.mutablePushOffState.ready = true;
      this.mutablePushOffState.context = 'start';
      this.mutablePushOffState.goalPushedOff = false;
    } else if (
      this.state.gameMode === 'campaign' &&
      this.campaignController.state.inGoalStage &&
      this.physics.isGoalAtRest()
    ) {
      this.mutablePushOffState.ready = true;
      this.mutablePushOffState.context = 'goal';
      this.mutablePushOffState.goalPushedOff = this.goalPushedOff;
    } else {
      this.mutablePushOffState.ready = false;
      this.mutablePushOffState.context = 'none';
      this.mutablePushOffState.goalPushedOff = this.goalPushedOff;
    }
  }

  private emitLevelStarted(
    levelNumber: number,
    levelName: string,
    attemptNumber: number,
    reason: LevelStartReason,
  ): void {
    this.evLevelStarted.levelNumber = levelNumber;
    this.evLevelStarted.levelName = levelName;
    this.evLevelStarted.attemptNumber = attemptNumber;
    this.evLevelStarted.reason = reason;
    this.eventBus.emit('LEVEL_STARTED', this.evLevelStarted);
  }

  private emitGoalReached(): void {
    const c = this.campaignController.state;
    this.evGoalReached.levelNumber = c.levelNumber;
    this.evGoalReached.levelName = c.levelName;
    this.evGoalReached.isCampaignFinale = c.levelNumber >= CAMPAIGN_LEVEL_COUNT;
    this.evGoalReached.levelScore = c.levelScore;
    this.evGoalReached.totalScore = this.state.score;
    this.evGoalReached.levelDelivered = c.levelDelivered;
    this.evGoalReached.timeRemainingSec = c.goalTimeRemainingSec;
    this.eventBus.emit('GOAL_REACHED', this.evGoalReached);
  }

  private commitSeamlessGoalGate(
    goalSegmentId: number,
    choice: GoalGateChoice,
    entrySeg?: TrailSegment,
  ): void {
    const transition = this.levelTransition.resolveSeamlessGoalGate(
      goalSegmentId,
      choice,
      this.campaignController,
      this.eventBus,
      {
        score: this.state.score,
        deliveredTotal: this.state.deliveredTotal,
        goldenPickupsTotal: this.state.goldenPickupsTotal,
      },
    );
    if (transition.kind !== 'enter_endless' && entrySeg && !entrySeg.isGoalStage) {
      this.campaignController.recordTraversedSegmentMaxScore(
        entrySeg.id,
        entrySeg.forkBenchmarkMaxPoints,
      );
    }

    this.state.carriedCount = 0;
    this.state.carriedPresentDefIds.fill('');
    this.state.carriedPresentPoints.fill(0);
    this.state.carriedPresentTimeSec.fill(0);
    this.state.carriedPresentGlowing.fill(0);
    this.state.pendingDeliveryPoints = 0;
    this.state.pendingDeliveryTimeSec = 0;
    this.state.goldenGlowRemainingSec = 0;
    this.state.activeGoldenGlowMultiplier = 1;
    this.physics.resetSpeedBoost();
    this.state.speedBoostRemainingSec = 0;
    this.state.speedBoostIntensity = 0;
    this.state.score = transition.snapshot.score;
    this.state.deliveredTotal = transition.snapshot.deliveredTotal;
    this.state.goldenPickupsTotal = transition.snapshot.goldenPickupsTotal;

    this.physicsStepCtx.inGoalStage = false;
    this.awaitingStartPushOff = false;
    this.goalPushedOff = false;
    this.airliftController.resetTrapTimers();
    this.seed = transition.levelSeed;

    if (transition.kind === 'enter_endless') {
      this.state.gameMode = 'endless';
      this.progressiveDifficulty = true;
      this.state.clockEnabled = false;
      this.state.maxTimeSec = this.daylightClock.getMaxClockSec();
      this.state.timeRemainingSec = 0;
      this.state.clockDrainRate = 1;
      this.daylightClock.resetEndlessDayCycle();
    } else {
      this.state.gameMode = 'campaign';
      this.progressiveDifficulty = false;
      this.state.clockEnabled = true;
      const nextClockSec = resolveCampaignClockLimitSec(transition.levelDef, this.pacingMode);
      this.state.maxTimeSec = nextClockSec;
      this.state.timeRemainingSec = nextClockSec;
      this.state.clockDrainRate = 0;
      this.emitLevelStarted(
        transition.levelDef.levelNumber,
        transition.levelDef.name,
        this.campaignController.state.attemptNumber,
        transition.kind === 'advance' ? 'next' : transition.kind,
      );
    }

    this.daylightClock.beginDawnSweep(this.state.sunsetProgress);
    this.levelTransition.beginArrivalBanner(choice, transition, this.campaignController);
    this.goalStageCheckpointLatched = false;
    this.latchCheckpoint(
      transition.kind === 'enter_endless' ? 'endless_start' : 'chapter_start',
      entrySeg ?? this.trailWindow.curr,
    );
    // Seamless Goal Stage exits begin a fresh dawn sweep; restore directly into morning daylight.
    this.latestCheckpoint.sunsetProgress = 0;
  }

  private isCrevasseChapterReplayEligible(wx: number, wz: number): boolean {
    if (
      this.state.gameMode !== 'campaign' ||
      !this.campaignController.state.active ||
      this.campaignController.state.inGoalStage
    ) {
      return false;
    }
    return this.isPointAtActiveCrevasse(wx, wz);
  }

  private isPointAtActiveCrevasse(wx: number, wz: number): boolean {
    const tw = this.trailWindow;
    const lipPadM = 3.0;
    if (tw.curr.crevasseCutout && isPointAtCrevasseCutout(tw.curr.crevasseCutout, wx, wz, lipPadM)) {
      return true;
    }
    if (tw.prev?.crevasseCutout && isPointAtCrevasseCutout(tw.prev.crevasseCutout, wx, wz, lipPadM)) {
      return true;
    }
    if (tw.nextLeft?.crevasseCutout && isPointAtCrevasseCutout(tw.nextLeft.crevasseCutout, wx, wz, lipPadM)) {
      return true;
    }
    if (tw.nextCenter?.crevasseCutout && isPointAtCrevasseCutout(tw.nextCenter.crevasseCutout, wx, wz, lipPadM)) {
      return true;
    }
    if (tw.nextRight?.crevasseCutout && isPointAtCrevasseCutout(tw.nextRight.crevasseCutout, wx, wz, lipPadM)) {
      return true;
    }
    return false;
  }

  private executePendingWorldSwap(): void {
    const replayKind: 'timeout' | 'crevasse' =
      this.levelTransition.getKind() === 'crevasse' ? 'crevasse' : 'timeout';
    const retry = this.campaignController.prepareRestart(replayKind, true);
    const retryClockSec = resolveCampaignClockLimitSec(retry.levelDef, this.pacingMode);
    this.rebuildWorldInPlace({
      runSeed: retry.levelSeed,
      startStageId: retry.levelDef.startStageId,
      gameMode: 'campaign',
      progressiveDifficulty: false,
      campaignTree: this.campaignController.buildTreeConfig(),
      carriedTotals: retry.snapshot,
      maxTimeSec: retryClockSec,
      initialClockSec: retryClockSec,
      preserveTransition: true,
      startWithLevelEntry: true,
    });
    const dropH = LEVEL_TRANSITION_TUNING.angelDropHeightM;
    const curr = this.state.currSkier;
    curr.posY = this.state.surfaceSample.groundY + dropH;
    curr.grounded = false;
    curr.contactWeight = 0;
    curr.speed = 0;
    curr.velX = 0;
    curr.velY = 0;
    curr.velZ = 0;
    copySkierPose(curr, this.state.prevSkier);
    this.contactSolver.teleportCharacter(curr.posX, curr.posY, curr.posZ, 0, 0, 0);
    this.physics.syncSolverPose(curr.posX, curr.posY, curr.posZ);
    this.cameraRig.reset(
      curr,
      this.state.surfaceSample,
      this.surfaceSampler,
      1.0,
      this.pools.structures,
      this.pools.hazards,
      this.trailWindow,
      this.pools.decks,
    );

    this.campaignController.setTransitionContext(
      replayKind,
      'whiteout_angels',
      'angels',
      retry.levelDef.levelNumber,
      retry.levelDef.name,
      retry.levelDef.band,
      this.campaignController.state.attemptNumber,
      retry.snapshot.score,
    );
    this.campaignController.setTransitionAngelAnchor(
      curr.posX,
      this.state.surfaceSample.groundY,
      curr.posZ,
    );
    this.campaignController.setTransitionWhiteout(1);
    this.campaignController.setTransitionWhiteoutDaylight(0);
    this.campaignController.setTransitionAngelState('descending', 0, dropH);
    this.state.clockDrainRate = 0;
    this.emitLevelStarted(
      retry.levelDef.levelNumber,
      retry.levelDef.name,
      this.campaignController.state.attemptNumber,
      replayKind,
    );
  }

  private readonly onPoolSlotRemoved = (
    kind: PoolPruneKind,
    removedIdx: number,
    movedFromIdx: number,
  ): void => {
    if (kind === 'speedPatch') {
      this.physics.onSpeedPatchSlotRemoved(removedIdx, movedFromIdx);
      return;
    }
    this.contactSolver.onPoolSlotRemoved?.(kind, removedIdx, movedFromIdx);
  };

  private pruneAndSyncPools(prunedIds: readonly number[]): void {
    const swapCb = this.onPoolSlotRemoved;
    for (let i = 0; i < prunedIds.length; i++) {
      const prunedId = prunedIds[i]!;
      this.pools.pruneBySegment(prunedId, swapCb);
      this.layoutEngine.pruneSegment(prunedId);
    }
    this.rebuildSpatialGrids();
    if (this.contactSolver.finalizePoolsPruned) {
      this.contactSolver.finalizePoolsPruned(this.pools);
    } else {
      this.contactSolver.onPoolsPruned();
    }
    this.surfaceSampler.sampleSurface(
      this.state.currSkier.posX,
      this.state.currSkier.posZ,
      this.trailWindow.curr.id,
      0,
      this.state.surfaceSample,
    );
    this.physics.invalidateSurfaceCache();
  }

  private resetStepOutcome(): void {
    this.stepOutcomeScratch.wallImpactKind = 'none';
    this.stepOutcomeScratch.wallImpactSpeed = 0;
    this.stepOutcomeScratch.landingImpactKind = 'none';
    this.stepOutcomeScratch.landingImpactSpeed = 0;
    this.stepOutcomeScratch.hitHazardIndex = -1;
    this.stepOutcomeScratch.hitCreatureIndex = -1;
    this.stepOutcomeScratch.hitStructureIndex = -1;
    this.stepOutcomeScratch.rampLaunched = false;
    this.stepOutcomeScratch.enteredSpeedPatchIndex = -1;
    this.stepOutcomeScratch.enteredSpeedPatchKind = 0;
    this.stepOutcomeScratch.enteredSpeedPatchStrength = 0;
  }

  private onSegmentCreated(segment: TrailSegment): void {
    if (!this.state || !this.collisionSystem) return;
    const startHazard = this.pools.hazards.count;
    const startPresent = this.pools.presents.count;

    this.layoutEngine.bakeSegment(segment, this.pools, this.mountainField);
    this.collisionSystem.indexSegmentRange(startHazard, startPresent);
  }

  // Retained as a private method on SkiSimulation for existing test-hook compatibility.
  private rebuildSpatialGrids(): void {
    this.collisionSystem.rebuildSpatialGrids();
  }

  private performOriginRebase(dx: number, dy: number, dz: number): void {
    const curr = this.state.currSkier;
    const prev = this.state.prevSkier;

    curr.posX -= dx;
    curr.posY -= dy;
    curr.posZ -= dz;
    curr.groundY -= dy;

    prev.posX -= dx;
    prev.posY -= dy;
    prev.posZ -= dz;
    prev.groundY -= dy;

    this.airliftController.shiftOrigin(dx, dy, dz);
    this.campaignController.shiftTransitionAnchor(dx, dy, dz);
    this.trailWindow.rebaseOrigin(dx, dy, dz);
    this.pools.shiftOrigin(dx, dy, dz);
    this.collisionSystem.shiftOrigin(dx, dz);
    this.cameraRig.shiftOrigin(dx, dy, dz);

    // Refresh surfaceSample elevation references so they match the shifted coordinate frame
    this.state.surfaceSample.groundY -= dy;
    this.state.surfaceSample.macroY -= dy;
    this.state.surfaceSample.nearestSpineY -= dy;
    this.contactSolver.shiftOrigin(dx, dy, dz);
    this.physics.shiftOrigin(dx, dy, dz);
    this.physics.invalidateSurfaceCache();

    this.state.rebase.rebaseCount += 1;
    this.state.rebase.offsetX += dx;
    this.state.rebase.offsetY += dy;
    this.state.rebase.offsetZ += dz;
    this.mountainField.shiftOrigin(dx, dy, dz);
    this.sceneryStore.handleWorldRebased(dx, dy, dz);
    this.state.rebase.lastDeltaX = dx;
    this.state.rebase.lastDeltaY = dy;
    this.state.rebase.lastDeltaZ = dz;

    this.evRebased.rebaseCount = this.state.rebase.rebaseCount;
    this.evRebased.deltaX = dx;
    this.evRebased.deltaY = dy;
    this.evRebased.deltaZ = dz;
    this.evRebased.totalOffsetX = this.state.rebase.offsetX;
    this.evRebased.totalOffsetY = this.state.rebase.offsetY;
    this.evRebased.totalOffsetZ = this.state.rebase.offsetZ;
    this.eventBus.emit('WORLD_REBASED', this.evRebased);
  }

  private syncWeatherImmediate(stageWeather: WeatherProfile): void {
    const w = this.state.activeWeather;
    const target = w.blizzardEnabled ? WEATHER_BLIZZARD : stageWeather;
    w.profileId = target.id;
    w.blizzardIntensity = w.blizzardEnabled ? 1 : 0;
    w.snowParticleCount = target.snowParticleCount;
    w.windLateral = target.windLateral;
    w.fogDistanceM = Math.max(65, target.fogMinDist);
    w.blizzardDim = target.blizzardDim;
  }

  private updateWeather(dt: number, seg: TrailSegment): void {
    const w = this.state.activeWeather;
    const target = w.blizzardEnabled ? WEATHER_BLIZZARD : seg.stage.weather;
    w.profileId = target.id;
    w.blizzardIntensity = damp(w.blizzardIntensity, w.blizzardEnabled ? 1 : 0, 2.5, dt);
    w.snowParticleCount = Math.round(
      lerp(w.snowParticleCount, target.snowParticleCount, 1 - Math.exp(-3.0 * dt)),
    );
    w.windLateral = damp(w.windLateral, target.windLateral, 2.5, dt);
    w.fogDistanceM = Math.max(65, damp(w.fogDistanceM, Math.max(65, target.fogMinDist), 2.5, dt));
    w.blizzardDim = damp(w.blizzardDim, target.blizzardDim, 2.5, dt);
  }

  private requireDefaultSkier(): SkierDef {
    const skier = getSkierDef(DEFAULT_SKIER_ID);
    if (!skier) {
      throw new Error(`Missing default skier definition '${DEFAULT_SKIER_ID}'`);
    }
    return skier;
  }
}

export function createSkiSimulation(options: SkiSimulationOptions = {}): SkiSimulation {
  return new SkiSimulation(options);
}
