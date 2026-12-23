import { EventBus } from '../core/eventBus';
import { clamp, damp, lerp, smootherstep, smoothstep, wrapAngle } from '../core/math';
import { normalizeSeedUint } from '../core/rng';
import {
  CAMPAIGN_LEVEL_COUNT,
  CHAPTER_START_GATE_S,
  LEVEL_TRANSITION_TUNING,
  PUSH_OFF_TUNING,
  type GoalGateChoice,
} from '../content/campaignLevels';
import { DEFAULT_SKIER_ID, getSkierDef } from '../content/characters';
import {
  GOLDEN_GLOW_TUNING,
  resolveGameplayTuning,
  type GameplayTuning,
  type PartialGameplayTuning,
} from '../content/gameplayTuning';
import { getAllPresents, PRESENT_COMMON } from '../content/presents';
import {
  DEFAULT_ENTRY_STAGE_ID,
  DEFAULT_STAGE_ID,
  WEATHER_BLIZZARD,
} from '../content/stages';
import type { SkierDef, WeatherProfile } from '../content/types';
import type { CameraFramingTuning } from '../content/visibilityTuning';
import { AirliftController, type MutableAirliftState } from './airliftController';
import { CameraRig } from './cameraRig';
import { CampaignController, type LevelStartSnapshot } from './campaignController';
import { CollisionSystem } from './collisionSystem';
import {
  createInactiveAirliftState,
  createMutablePlayerIntent,
  createSpineFrameOut,
  createSpineProjectionOut,
  createSurfaceSample,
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
  type SimEventMap,
  type SpineForkMeta,
  type SpineFrameOut,
  type SpineProjectionOut,
  type SurfaceSample,
  type TerrainFieldView,
  type TrailWindowView,
} from './contracts';
import { CreatureSystem } from './creatureSystem';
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
import { MountainSurfaceSampler } from './surfaceSampler';
import type { TrailSegment } from './trailSegment';
import { DEFAULT_FORK_PRUNE_DISTANCE_M, TrailWindow, type TrailForkMode } from './trailWindow';

export type { TrailForkMode } from './trailWindow';

export const WORLD_REBASE_THRESHOLD_M = 128;
const MAX_CARRY_CAPACITY = 16;
export const GOLDEN_GLOW_DURATION_SEC = GOLDEN_GLOW_TUNING.durationSec;

export type QASeekFeature =
  | 'ramp'
  | 'fork'
  | 'divider'
  | 'delivery'
  | 'slalom'
  | 'bear'
  | 'ice'
  | 'powder'
  | 'chapter-gate';

export type QAWhiteoutPhase = 'closing' | 'hold' | 'opening-dawn' | 'opening-late';

export interface QASeekFeatureOptions {
  readonly stationary?: boolean;
  readonly initialSpeedMps?: number;
  readonly maxHops?: number;
}

export interface SkiSimulationResetOptions {
  readonly startStageId?: string;
  readonly forkMode?: TrailForkMode;
  readonly progressiveDifficulty?: boolean;
  readonly gameMode?: GameMode;
  readonly campaignLevel?: number;
  readonly startStationary?: boolean;
}

export interface SkiSimulationOptions {
  readonly seed?: number | string;
  readonly skierId?: string;
  readonly startStageId?: string;
  readonly gameMode?: GameMode;
  readonly campaignLevel?: number;
  readonly progressiveDifficulty?: boolean;
  readonly forkMode?: TrailForkMode;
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
    forkBumper: SpineForkMeta | null;
    readonly surface: SurfaceSample;
    readonly ramps: EntityPools['ramps'];
    readonly skiTracks: EntityPools['skiTracks'];
    invulnerable: boolean;
    inGoalStage: boolean;
  };

  private readonly state: MutableSimState;
  private skierDef: SkierDef;
  private baseSeed: number | string;
  private seed: number | string;
  private startStageId: string;
  private readonly gameplayTuning: GameplayTuning;
  private progressiveDifficulty: boolean;
  private forkMode: TrailForkMode;
  private awaitingStartPushOff = false;
  private chapterStartGatePending = false;
  private chapterStartGateSegId = -1;
  private chapterStartGateBannerKind: 'next' | 'replay' | 'restart' = 'next';
  private goalPushedOff = false;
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
  private readonly qaFrameScratch: SpineFrameOut = createSpineFrameOut();
  private readonly qaProjScratch: SpineProjectionOut = createSpineProjectionOut();
  private qaLockedSunsetProgress: number | null = null;
  private readonly qaEvGoldenGlow: {
    source: 'slalom_gate';
    durationSec: number;
    worldX: number;
    worldY: number;
    worldZ: number;
  } = {
    source: 'slalom_gate',
    durationSec: 0,
    worldX: 0,
    worldY: 0,
    worldZ: 0,
  };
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

  constructor(options: SkiSimulationOptions = {}) {
    this.seed = options.seed ?? 1337;
    this.baseSeed = this.seed;
    this.startStageId = options.startStageId ?? DEFAULT_STAGE_ID;
    const gameMode: GameMode = options.gameMode ?? 'endless';
    this.gameplayTuning = resolveGameplayTuning(options.gameplayTuning);
    this.progressiveDifficulty = options.progressiveDifficulty ?? (gameMode === 'sunset');
    this.forkMode = options.forkMode ?? 'normal';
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
    );
    this.pools = new EntityPools();
    this.physics = new SkiPhysics(this.gameplayTuning.skiFeel);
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
    );
    this.mountainField = new MountainField(this.trailWindow);
    this.surfaceSampler = new MountainSurfaceSampler(this.trailWindow, this.mountainField);
    this.physicsStepCtx = {
      skierDef: this.skierDef,
      surfaceQuery: this.surfaceSampler,
      terrain: this.mountainField,
      pools: this.pools,
      contactSolver: this.contactSolver,
      forkBumper: null,
      surface: surfaceSample,
      ramps: this.pools.ramps,
      skiTracks: this.pools.skiTracks,
      invulnerable: false,
      inGoalStage: false,
    };

    const clockEnabled = gameMode === 'campaign' || gameMode === 'sunset';
    this.state = {
      tickCount: 0,
      worldGeneration: 0,
      elapsedSec: 0,
      distanceM: 0,
      paused: false,
      gameMode,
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
      trailWindow: this.trailWindow,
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
      onWipeoutStarted: (recoveryMode) => {
        this.airliftController.onWipeoutStarted(recoveryMode);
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
      selectNearestForkBumper: (wx, wz) => this.collisionSystem.selectNearestForkBumper(wx, wz),
      findOverlappingStructure: (wx, wy, wz, extraRadius) =>
        this.collisionSystem.findOverlappingStructure(wx, wy, wz, extraRadius),
      nudgeClearOfNearbyHazards: (curr) => {
        this.collisionSystem.nudgeClearOfNearbyHazards(curr);
      },
      triggerRescueWipeout: (hazardId, speedRetention) => {
        this.collisionSystem.triggerImpact(hazardId, 'wipeout', 'all', speedRetention, 'safeX');
      },
    });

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

  /**
   * Immediately sets the Sunset clock elapsed ratio `[0, 1]` and snaps `sunsetProgress`
   * so QA scrubbing previews day-to-night lighting 1:1 without damping lag.
   */
  setClockElapsedRatio(elapsedRatio01: number): void {
    if (this.disposed) return;
    this.daylightClock.setClockElapsedRatio(elapsedRatio01, this.state, this.campaignController);
  }

  /**
   * QA/capture helper: locks normalized day-to-night progress `[0, 1]` across all game modes
   * (including `endless`, where the HUD sunset clock is inactive) while `autoTimerEnabled` is off.
   */
  setClockElapsedRatioForQA(elapsedRatio01: number): void {
    if (this.disposed) return;
    const ratio = clamp(Number.isFinite(elapsedRatio01) ? elapsedRatio01 : 0, 0, 1);
    if (this.state.clockEnabled) {
      this.daylightClock.setClockElapsedRatio(ratio, this.state, this.campaignController);
    }
    this.state.sunsetProgress = ratio;
    this.qaLockedSunsetProgress = ratio;
  }

  /**
   * QA/capture helper: snaps active weather parameters immediately to the current stage/blizzard
   * target without exponential damping lag.
   */
  syncWeatherImmediateForQA(): void {
    if (this.disposed) return;
    this.syncWeatherImmediate(this.trailWindow.curr.stage.weather);
  }

  /**
   * QA/capture helper: populates the skier's carried gift stack with `count` deterministic
   * gifts across all rarity tiers so backpack stacks and HUD readouts can be inspected cleanly.
   */
  setCarriedPresentsCountForQA(count: number): void {
    if (this.disposed) return;
    const target = clamp(
      Math.floor(Number.isFinite(count) ? count : 0),
      0,
      this.state.maxCarryCapacity,
    );
    const catalog = getAllPresents();
    const isGlowing = this.state.goldenGlowRemainingSec > 0;
    const mult = isGlowing ? this.gameplayTuning.goldenGlow.pointMultiplier : 1;

    for (let i = 0; i < target; i++) {
      const def = catalog[i % catalog.length] ?? PRESENT_COMMON;
      this.state.carriedPresentDefIds[i] = def.id;
      this.state.carriedPresentPoints[i] = Math.round(def.basePoints * mult);
      this.state.carriedPresentTimeSec[i] = def.timeBonusSec;
      this.state.carriedPresentGlowing[i] = isGlowing ? 1 : 0;
    }
    for (let i = target; i < MAX_CARRY_CAPACITY; i++) {
      this.state.carriedPresentDefIds[i] = '';
      this.state.carriedPresentPoints[i] = 0;
      this.state.carriedPresentTimeSec[i] = 0;
      this.state.carriedPresentGlowing[i] = 0;
    }
    this.state.carriedCount = target;
    this.collisionSystem.recomputePendingTotals();
  }

  /**
   * QA/capture helper: sets Golden Glow remaining duration and emits `GOLDEN_GLOW_ACTIVATED`
   * when positive so renderer shockwave & trail aura VFX trigger deterministically.
   */
  setGoldenGlowForQA(durationSec: number): void {
    if (this.disposed) return;
    const sec = Math.max(0, Number.isFinite(durationSec) ? durationSec : 0);
    this.state.goldenGlowRemainingSec = sec;
    if (sec > 0) {
      const curr = this.state.currSkier;
      this.qaEvGoldenGlow.source = 'slalom_gate';
      this.qaEvGoldenGlow.durationSec = sec;
      this.qaEvGoldenGlow.worldX = curr.posX;
      this.qaEvGoldenGlow.worldY = curr.posY;
      this.qaEvGoldenGlow.worldZ = curr.posZ;
      this.eventBus.emit('GOLDEN_GLOW_ACTIVATED', this.qaEvGoldenGlow);
    }
  }

  /**
   * QA/capture helper: triggers a deterministic stumble impact (wobble + snow burst VFX).
   */
  triggerStumbleForQA(): void {
    if (this.disposed) return;
    this.awaitingStartPushOff = false;
    this.state.skierState = 'skiing';
    this.state.invulnerableTimerSec = 0;
    this.collisionSystem.triggerImpact('qa_stumble', 'stumble', 1, 0.72, 'local');
    this.syncPushOffState();
  }

  /**
   * QA/capture helper: triggers a deterministic local wipeout tumble (ragdoll + gift scatter).
   */
  triggerWipeoutForQA(): void {
    if (this.disposed) return;
    this.awaitingStartPushOff = false;
    this.state.skierState = 'skiing';
    this.state.invulnerableTimerSec = 0;
    this.collisionSystem.triggerImpact('qa_wipeout', 'wipeout', 'all', 0.25, 'local');
    this.syncPushOffState();
  }

  /**
   * QA/capture helper: positions the whiteout & angels transition state machine deterministically
   * at a named visual phase (`closing`, `hold`, `opening-dawn`, or `opening-late`).
   */
  setWhiteoutPhaseForQA(phase: QAWhiteoutPhase): void {
    if (this.disposed) return;
    this.levelTransition.cancel(this.campaignController);
    this.daylightClock.cancelDawnSweep();

    const tuning = LEVEL_TRANSITION_TUNING;
    const dt = 1 / 60;
    if (this.state.gameMode === 'campaign' && this.campaignController.state.active) {
      this.levelTransition.beginTimeout(this.campaignController, this.eventBus);
      if (phase === 'closing') {
        const targetSec = tuning.timeoutClosingSec * 0.55;
        let elapsed = 0;
        while (elapsed < targetSec && this.levelTransition.isClosing()) {
          const stepDt = Math.min(dt, targetSec - elapsed);
          this.levelTransition.stepClosing(
            stepDt,
            this.campaignController,
            this.onExecutePendingWorldSwap,
          );
          elapsed += stepDt;
        }
      } else {
        let guard = 0;
        while (this.levelTransition.isClosing() && guard++ < 400) {
          if (
            this.levelTransition.stepClosing(
              dt,
              this.campaignController,
              this.onExecutePendingWorldSwap,
            )
          ) {
            break;
          }
        }
        if (phase === 'hold') {
          const targetHold = tuning.timeoutHoldSec * 0.5;
          let elapsed = 0;
          while (elapsed < targetHold && this.levelTransition.isHolding()) {
            const stepDt = Math.min(dt, targetHold - elapsed);
            this.levelTransition.stepHold(stepDt, this.campaignController);
            elapsed += stepDt;
          }
        } else {
          let holdGuard = 0;
          while (this.levelTransition.isHolding() && holdGuard++ < 200) {
            this.levelTransition.stepHold(dt, this.campaignController);
          }
          const openRatio = phase === 'opening-dawn' ? 0.25 : 0.72;
          const targetOpen = tuning.timeoutOpeningSec * openRatio;
          let elapsed = 0;
          while (elapsed < targetOpen && this.levelTransition.getPhase() === 'opening') {
            const stepDt = Math.min(dt, targetOpen - elapsed);
            this.levelTransition.stepOpening(stepDt, this.campaignController);
            elapsed += stepDt;
          }
        }
      }
    } else {
      const curr = this.state.currSkier;
      const lvl = this.campaignController.levelDef;
      this.campaignController.setTransitionContext(
        'timeout',
        'whiteout_angels',
        phase === 'closing' ? 'whiteout' : 'angels',
        lvl.levelNumber,
        lvl.name,
        lvl.band,
        1,
        this.state.score,
      );
      this.campaignController.setTransitionAngelAnchor(
        curr.posX,
        this.state.surfaceSample.groundY,
        curr.posZ,
      );
      if (phase === 'closing') {
        const closeP = 0.55;
        this.campaignController.setTransitionFrame('closing', 'whiteout', closeP);
        this.campaignController.setTransitionWhiteout(smootherstep(0, 1, closeP));
        this.campaignController.setTransitionWhiteoutDaylight(0);
        this.campaignController.setTransitionAngelState('none', 0, 0);
      } else if (phase === 'hold') {
        this.campaignController.setTransitionFrame('hold', 'angels', 0.5);
        this.campaignController.setTransitionWhiteout(1);
        this.campaignController.setTransitionWhiteoutDaylight(0);
        this.campaignController.setTransitionAngelState('descending', 0, tuning.angelDropHeightM);
      } else {
        const openP = phase === 'opening-dawn' ? 0.25 : 0.72;
        const openS = smoothstep(0.05, 1.0, openP);
        const clearT = 1 - Math.pow(1 - openS, 1.4);
        const whiteout = lerp(1, tuning.whiteoutTouchdownResidual, clearT);
        const daylight = smootherstep(0.04, 0.40, openP);
        const normDesc = clamp(openP / 0.96, 0, 1);
        const dropAlt = tuning.angelDropHeightM * Math.pow(1 - normDesc, 2.35);
        this.campaignController.setTransitionFrame('opening', 'angels', openP);
        this.campaignController.setTransitionWhiteout(whiteout);
        this.campaignController.setTransitionWhiteoutDaylight(daylight);
        this.campaignController.setTransitionAngelState('descending', openP, dropAlt);
      }
    }

    const tr = this.campaignController.state.transition;
    const curr = this.state.currSkier;
    const dropAlt = tr.angelPhase === 'descending' ? tr.dropAltitudeM : 0;
    curr.posY = this.state.surfaceSample.groundY + dropAlt;
    curr.grounded = dropAlt <= 0.01;
    if (phase !== 'closing') {
      curr.velX = 0;
      curr.velY = 0;
      curr.velZ = 0;
      curr.speed = 0;
    }
    copySkierPose(curr, this.state.prevSkier);
    this.contactSolver.teleportCharacter(
      curr.posX,
      curr.posY,
      curr.posZ,
      curr.velX,
      curr.velY,
      curr.velZ,
    );
    this.physics.syncSolverPose(curr.posX, curr.posY, curr.posZ);
    const angelWeight =
      tr.angelPhase === 'descending'
        ? tr.phase === 'hold' || tr.angelProgress < 0.70
          ? 1
          : 1 - smootherstep(0.70, 1.0, tr.angelProgress)
        : 0;
    this.cameraRig.reset(curr, this.state.surfaceSample, this.surfaceSampler, angelWeight);
    this.debugDrawBuffer.update(this.trailWindow, this.pools, curr, this.state.surfaceSample);
    this.syncPushOffState();
  }

  /**
   * QA/capture helper: scans active `TrailWindow` segments and `EntityPools` (advancing downstream
   * along the trail up to `maxHops` segments if needed) to locate the requested feature and place
   * the skier cleanly at `featureS + offsetM` with aligned heading, physics solver, and camera.
   */
  seekFeatureForQA(
    feature: QASeekFeature,
    offsetM?: number,
    options?: QASeekFeatureOptions,
  ): boolean {
    if (this.disposed) return false;
    const maxHops = Math.max(0, Math.floor(options?.maxHops ?? 14));
    const defaultOffsetM = this.getDefaultFeatureOffsetM(feature);
    const resolvedOffsetM =
      offsetM !== undefined && Number.isFinite(offsetM) ? offsetM : defaultOffsetM;
    const stationary = Boolean(options?.stationary);
    const targetSpeed = stationary
      ? 0
      : options?.initialSpeedMps !== undefined && Number.isFinite(options.initialSpeedMps)
        ? Math.max(0, options.initialSpeedMps)
        : feature === 'ramp'
          ? Math.min(this.skierDef.stats.maxSpeed, 36)
          : 18;

    let match: { seg: TrailSegment; s: number; x: number } | null = null;
    for (let hop = 0; hop <= maxHops; hop++) {
      const preferVillagePlaza = feature === 'delivery' && hop < 6;
      match = this.findFeatureInActiveWindow(feature, preferVillagePlaza);
      if (match) break;
      if (feature === 'chapter-gate') break;

      const nextSeg = this.trailWindow.nextCenter ?? this.trailWindow.nextLeft ?? this.trailWindow.nextRight;
      if (!nextSeg || nextSeg.isGoalStage) break;
      const advS = Math.max(DEFAULT_FORK_PRUNE_DISTANCE_M + 5, nextSeg.length * 0.45);
      nextSeg.sampleSpineFrame(advS, this.qaFrameScratch);
      const res = this.trailWindow.updateProgression(
        nextSeg.id,
        advS,
        DEFAULT_FORK_PRUNE_DISTANCE_M,
        this.qaFrameScratch.posX,
        this.qaFrameScratch.posZ,
      );
      if (res.prunedIds.length > 0) {
        this.pruneAndSyncPools(res.prunedIds);
      }
    }

    if (!match) {
      return false;
    }

    let targetSeg = match.seg;
    let rawTargetS = match.s + resolvedOffsetM;

    if (targetSeg.id !== this.trailWindow.curr.id) {
      if (rawTargetS < 2 && targetSeg.prevSegmentId === this.trailWindow.curr.id) {
        targetSeg = this.trailWindow.curr;
        rawTargetS = targetSeg.length + rawTargetS;
      } else {
        const promoteS = clamp(
          Math.max(DEFAULT_FORK_PRUNE_DISTANCE_M + 5, rawTargetS),
          Math.min(DEFAULT_FORK_PRUNE_DISTANCE_M + 1, targetSeg.length),
          targetSeg.length,
        );
        targetSeg.sampleSpineFrame(promoteS, this.qaFrameScratch);
        const res = this.trailWindow.updateProgression(
          targetSeg.id,
          promoteS,
          DEFAULT_FORK_PRUNE_DISTANCE_M,
          this.qaFrameScratch.posX,
          this.qaFrameScratch.posZ,
        );
        if (res.prunedIds.length > 0) {
          this.pruneAndSyncPools(res.prunedIds);
        }
        targetSeg = this.trailWindow.curr;
      }
    }

    const minS = feature === 'chapter-gate' ? 1.0 : 4.0;
    const maxS = Math.max(minS, targetSeg.length - (feature === 'fork' ? 4.0 : 2.0));
    const targetS = clamp(rawTargetS, minS, maxS);
    targetSeg.sampleSpineFrame(targetS, this.qaFrameScratch);
    const hw = this.qaFrameScratch.halfWidth;
    const divHw = this.qaFrameScratch.dividerHalfWidth;

    let lateralX = 0;
    if (
      feature === 'ramp' ||
      feature === 'slalom' ||
      feature === 'ice' ||
      feature === 'powder' ||
      feature === 'chapter-gate'
    ) {
      lateralX = clamp(match.x, -Math.max(1, hw - 1.5), Math.max(1, hw - 1.5));
    } else if (feature === 'fork') {
      lateralX = 0;
    } else if (feature === 'divider') {
      lateralX = divHw > 0.1 ? targetSeg.sampleSafeX(targetS) : 0;
    } else if (feature === 'delivery') {
      const margin = Math.max(1.5, hw - 3.5);
      lateralX = clamp(match.x * 0.45, -margin, margin);
    } else if (feature === 'bear') {
      const margin = Math.max(1.5, hw - 3.0);
      lateralX = clamp(match.x * 0.5, -margin, margin);
    }

    const preserveExactAlignment =
      feature === 'ramp' ||
      feature === 'slalom' ||
      feature === 'ice' ||
      feature === 'powder' ||
      feature === 'chapter-gate';
    this.placeSkierAtSegmentForQA(
      targetSeg,
      targetS,
      lateralX,
      targetSpeed,
      stationary,
      !preserveExactAlignment,
    );
    return true;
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
    this.state.maxCarryCapacity = Math.min(MAX_CARRY_CAPACITY, def.stats.presentCapacity);
    const rr = this.gameplayTuning.recoveryAndRescue;
    const isAirliftWipeout =
      this.state.skierState === 'wipeout' &&
      this.state.airlift.active &&
      this.state.airlift.phase === 'approach';
    const baseWipeoutDurationSec = isAirliftWipeout
      ? rr.airliftTumbleSec
      : def.stats.wipeoutRecoverySec;
    const hasStumbleGuard = def.perk?.type === 'stumbleGuard';
    this.state.wipeoutDurationSec = hasStumbleGuard
      ? baseWipeoutDurationSec * rr.stumbleGuardWipeoutRecoveryScale
      : baseWipeoutDurationSec;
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
    this.rebuildWorldInPlace({
      runSeed: started.levelSeed,
      startStageId: started.levelDef.startStageId,
      gameMode: 'campaign',
      progressiveDifficulty: false,
      campaignTree: this.campaignController.buildTreeConfig(),
      carriedTotals: started.snapshot,
      maxTimeSec: started.levelDef.clockLimitSec,
      initialClockSec: started.levelDef.clockLimitSec,
      startWithLevelEntry: true,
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
    this.rebuildWorldInPlace({
      runSeed: retry.levelSeed,
      startStageId: retry.levelDef.startStageId,
      gameMode: 'campaign',
      progressiveDifficulty: false,
      campaignTree: this.campaignController.buildTreeConfig(),
      carriedTotals: retry.snapshot,
      maxTimeSec: retry.levelDef.clockLimitSec,
      initialClockSec: retry.levelDef.clockLimitSec,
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
    if (
      this.disposed ||
      this.state.gameMode !== 'campaign' ||
      !this.campaignController.state.active
    ) {
      return false;
    }
    this.levelTransition.cancel(this.campaignController);
    this.daylightClock.cancelDawnSweep();
    this.awaitingStartPushOff = false;
    this.chapterStartGatePending = false;
    this.chapterStartGateSegId = -1;
    this.goalPushedOff = false;

    // If the skier just crossed a Goal gate onto one of the 3 exit segments before pruneDistanceM,
    // promote that exit segment cleanly so we hop along the newly committed level's tree.
    if (this.trailWindow.curr.isGoalStage && !this.campaignController.state.inGoalStage) {
      const activeExit = this.trailWindow.getActiveSegmentById(this.state.surfaceSample.segmentId);
      if (activeExit && activeExit.goalBranchChoice !== null) {
        const advS = Math.max(45, activeExit.length * 0.45);
        activeExit.sampleSpineFrame(advS, this.qaFrameScratch);
        const res = this.trailWindow.updateProgression(
          activeExit.id,
          advS,
          DEFAULT_FORK_PRUNE_DISTANCE_M,
          this.qaFrameScratch.posX,
          this.qaFrameScratch.posZ,
        );
        if (res.prunedIds.length > 0) {
          this.pruneAndSyncPools(res.prunedIds);
        }
      }
    }

    for (let hop = 0; hop < 16 && !this.trailWindow.curr.isGoalStage; hop++) {
      const target = this.trailWindow.nextCenter ?? this.trailWindow.nextLeft;
      if (!target) break;
      const advS = Math.max(45, target.length * 0.45);
      target.sampleSpineFrame(advS, this.qaFrameScratch);
      const res = this.trailWindow.updateProgression(
        target.id,
        advS,
        DEFAULT_FORK_PRUNE_DISTANCE_M,
        this.qaFrameScratch.posX,
        this.qaFrameScratch.posZ,
      );
      if (res.prunedIds.length > 0) {
        this.pruneAndSyncPools(res.prunedIds);
      }
    }

    if (!this.trailWindow.curr.isGoalStage) {
      return false;
    }

    const goalSeg = this.trailWindow.curr;
    const targetS = 6.0;
    goalSeg.sampleSpineFrame(targetS, this.qaFrameScratch);
    const curr = this.state.currSkier;
    curr.posX = this.qaFrameScratch.posX;
    curr.posZ = this.qaFrameScratch.posZ;
    this.surfaceSampler.sampleSurface(
      curr.posX,
      curr.posZ,
      goalSeg.id,
      targetS,
      this.state.surfaceSample,
    );
    curr.posY = this.state.surfaceSample.groundY;
    curr.headingRad = Math.atan2(
      -this.state.surfaceSample.tangentX,
      -this.state.surfaceSample.tangentZ,
    );
    const enterSpeed = 18.0;
    curr.velX = this.state.surfaceSample.tangentX * enterSpeed;
    curr.velY = this.state.surfaceSample.tangentY * enterSpeed;
    curr.velZ = this.state.surfaceSample.tangentZ * enterSpeed;
    curr.carveAngleRad = 0;
    curr.pitchRad = Math.asin(clamp(this.state.surfaceSample.tangentY, -0.9, 0.9));
    curr.speed = enterSpeed;
    curr.groundY = this.state.surfaceSample.groundY;
    curr.normalX = this.state.surfaceSample.normalX;
    curr.normalY = this.state.surfaceSample.normalY;
    curr.normalZ = this.state.surfaceSample.normalZ;
    curr.grounded = true;
    curr.braking = false;
    curr.brakeAmount = 0;
    curr.tuckAmount = 0;
    curr.walking = false;
    curr.walkPhaseRad = 0;

    this.state.skierState = 'skiing';
    this.state.wipeoutTimerSec = 0;
    this.state.invulnerableTimerSec = 0;
    this.airliftController.resetAll();
    this.physics.reset();
    this.contactSolver.syncWorld(
      curr.posX,
      curr.posY,
      curr.posZ,
      1 / 60,
      this.mountainField,
      this.pools,
      null,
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
    copySkierPose(curr, this.state.prevSkier);
    this.state.activeStageId = goalSeg.stageId;
    this.cameraRig.reset(curr, this.state.surfaceSample, this.surfaceSampler);

    if (
      Math.abs(curr.posX) >= WORLD_REBASE_THRESHOLD_M ||
      Math.abs(curr.posY) >= WORLD_REBASE_THRESHOLD_M ||
      Math.abs(curr.posZ) >= WORLD_REBASE_THRESHOLD_M
    ) {
      this.performOriginRebase(curr.posX, curr.posY, curr.posZ);
    }

    if (
      this.campaignController.latchGoalReached(
        this.state.timeRemainingSec,
        this.state.score,
        this.state.deliveredTotal,
        this.state.goldenPickupsTotal,
      )
    ) {
      this.state.clockDrainRate = 0;
      this.physicsStepCtx.inGoalStage = true;
      this.emitGoalReached();
    } else {
      this.campaignController.syncTotals(
        this.state.score,
        this.state.deliveredTotal,
        this.state.goldenPickupsTotal,
      );
      this.state.clockDrainRate = 0;
      this.physicsStepCtx.inGoalStage = true;
    }

    this.debugDrawBuffer.update(this.trailWindow, this.pools, curr, this.state.surfaceSample);
    this.syncPushOffState();
    return true;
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
    if (skierId) {
      this.setSkier(skierId);
    }
    const targetMode = options?.gameMode ?? this.state.gameMode;

    if (targetMode === 'campaign') {
      this.startCampaignLevel(options?.campaignLevel ?? 1, 'start');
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
    this.pools.skiTracks.stepAges(dt);
    this.pools.deliveryZones.stepTimers(dt);

    // 3. Slalom gates, magnetic pickups, auto-toss delivery zones & obstacle collisions
    if (this.state.skierState === 'skiing' || this.state.skierState === 'recovering') {
      if (!suppressHazards) {
        this.collisionSystem.stepActiveCollisions(prevX, prevY, prevZ, this.stepOutcomeScratch);
      } else if (inGoalAtStart && !isClosing) {
        this.collisionSystem.checkDeliveryZones();
      }
    }

    // 4. Advance 4-slot TrailWindow, prune unchosen forks / old segments & update campaign state
    const activeSeg = this.stepTrailProgressionAndCampaign(dt, stepDistXZ);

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

    // 6. Chase camera with 25m/45m crest elevation look-ahead + helicopter airlift / angel framing
    this.cameraRig.update(
      dt,
      curr,
      this.state.surfaceSample,
      this.surfaceSampler,
      this.state.airlift,
      this.levelTransition.getAngelCameraWeight(this.campaignController),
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
      this.collisionSystem.selectNearestForkBumper(curr.posX, curr.posZ),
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
    this.physicsStepCtx.forkBumper = this.collisionSystem.selectNearestForkBumper(
      curr.posX,
      curr.posZ,
    );
    this.physicsStepCtx.invulnerable = this.state.invulnerableTimerSec > 0;
    this.physicsStepCtx.inGoalStage = inGoal;

    if (this.state.skierState === 'skiing' || this.state.skierState === 'recovering') {
      this.physics.stepSkiing(
        dt,
        activeIntent,
        curr,
        this.physicsStepCtx,
        this.stepOutcomeScratch,
      );
      if (this.state.skierState === 'recovering' && this.state.invulnerableTimerSec <= 1.2) {
        this.state.skierState = 'skiing';
      }

      const triggeredWipeout =
        !suppressHazards && this.state.invulnerableTimerSec <= 0
          ? this.collisionSystem.handlePhysicsOutcomeImpacts(this.stepOutcomeScratch)
          : false;
      this.airliftController.checkChasmAndOffPisteRescue(dt, suppressHazards, triggeredWipeout);
    } else if (this.state.skierState === 'wipeout') {
      // Solid 3D wipeout tumble through Jolt (3D tangential gravity + tumble friction + solid deflection)
      this.physics.stepWipeout(dt, curr, this.physicsStepCtx);
      this.airliftController.stepWipeoutRecovery(dt);
    } else if (this.state.skierState === 'airlift') {
      this.airliftController.stepAirliftCarry(dt);
    }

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
      this.state.activeStageId = windowResult.forkEntered.newSegment.stageId;
      this.evForkEntered.chosenSide = windowResult.forkEntered.chosenSide;
      this.evForkEntered.newSegmentId = windowResult.forkEntered.newSegment.id;
      this.evForkEntered.newStageId = windowResult.forkEntered.newSegment.stageId;
      this.evForkEntered.previousStageId = windowResult.forkEntered.previousStageId;
      this.eventBus.emit('FORK_ENTERED', this.evForkEntered);
    }
    if (windowResult.prunedIds.length > 0) {
      this.pruneAndSyncPools(windowResult.prunedIds);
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
        if (
          this.campaignController.latchGoalReached(
            this.state.timeRemainingSec,
            this.state.score,
            this.state.deliveredTotal,
            this.state.goldenPickupsTotal,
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
          this.goalPushedOff = false;
          this.emitGoalReached();
        }
      }

      if (
        this.state.gameMode === 'campaign' &&
        this.campaignController.state.inGoalStage &&
        activeSeg &&
        activeSeg.goalBranchChoice !== null
      ) {
        const goalSegId = this.trailWindow.curr.isGoalStage
          ? this.trailWindow.curr.id
          : this.trailWindow.prev?.isGoalStage
            ? this.trailWindow.prev.id
            : -1;
        if (this.levelTransition.canCommitGoalSegment(goalSegId)) {
          this.commitSeamlessGoalGate(goalSegId, activeSeg.goalBranchChoice);
        }
      }

      this.campaignController.stepActiveMetrics(dt, stepDistXZ, activeSeg?.treeDepth);
      this.campaignController.syncTotals(
        this.state.score,
        this.state.deliveredTotal,
        this.state.goldenPickupsTotal,
      );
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
    this.collisionSystem.resetForWorld(params.runSeed);
    this.physics.reset();
    this.contactSolver.reset();
    this.layoutEngine.reset(params.runSeed);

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
    });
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

    // Place skier cleanly on start of segment 1
    this.surfaceSampler.sampleSurface(0, 0, this.trailWindow.curr.id, 0, this.state.surfaceSample);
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
      this.collisionSystem.selectNearestForkBumper(curr.posX, curr.posZ),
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
    this.cameraRig.reset(curr, this.state.surfaceSample, this.surfaceSampler);
    this.debugDrawBuffer.update(this.trailWindow, this.pools, curr, this.state.surfaceSample);
    this.syncPushOffState();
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

  private commitSeamlessGoalGate(goalSegmentId: number, choice: GoalGateChoice): void {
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

    this.state.carriedCount = 0;
    this.state.carriedPresentDefIds.fill('');
    this.state.carriedPresentPoints.fill(0);
    this.state.carriedPresentTimeSec.fill(0);
    this.state.carriedPresentGlowing.fill(0);
    this.state.pendingDeliveryPoints = 0;
    this.state.pendingDeliveryTimeSec = 0;
    this.state.goldenGlowRemainingSec = 0;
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
      this.state.maxTimeSec = transition.levelDef.clockLimitSec;
      this.state.timeRemainingSec = transition.levelDef.clockLimitSec;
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
  }

  private executePendingWorldSwap(): void {
    const retry = this.campaignController.prepareTimeoutRetry(true);
    this.rebuildWorldInPlace({
      runSeed: retry.levelSeed,
      startStageId: retry.levelDef.startStageId,
      gameMode: 'campaign',
      progressiveDifficulty: false,
      campaignTree: this.campaignController.buildTreeConfig(),
      carriedTotals: retry.snapshot,
      maxTimeSec: retry.levelDef.clockLimitSec,
      initialClockSec: retry.levelDef.clockLimitSec,
      preserveTransition: true,
      startWithLevelEntry: true,
    });
    const dropH = LEVEL_TRANSITION_TUNING.angelDropHeightM;
    const curr = this.state.currSkier;
    curr.posY = this.state.surfaceSample.groundY + dropH;
    curr.grounded = false;
    curr.speed = 0;
    curr.velX = 0;
    curr.velY = 0;
    curr.velZ = 0;
    copySkierPose(curr, this.state.prevSkier);
    this.contactSolver.teleportCharacter(curr.posX, curr.posY, curr.posZ, 0, 0, 0);
    this.physics.syncSolverPose(curr.posX, curr.posY, curr.posZ);
    this.cameraRig.reset(curr, this.state.surfaceSample, this.surfaceSampler, 1.0);

    this.campaignController.setTransitionContext(
      'timeout',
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
      'timeout',
    );
  }

  private readonly onPoolSlotRemoved = (
    kind: PoolPruneKind,
    removedIdx: number,
    movedFromIdx: number,
  ): void => {
    this.contactSolver.onPoolSlotRemoved?.(kind, removedIdx, movedFromIdx);
  };

  private pruneAndSyncPools(prunedIds: readonly number[]): void {
    const swapCb = this.contactSolver.onPoolSlotRemoved ? this.onPoolSlotRemoved : undefined;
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
    this.stepOutcomeScratch.hitForkBumper = false;
    this.stepOutcomeScratch.rampLaunched = false;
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

  private getDefaultFeatureOffsetM(feature: QASeekFeature): number {
    switch (feature) {
      case 'ramp':
        return -18;
      case 'fork':
        return -32;
      case 'divider':
        return -16;
      case 'delivery':
        return -20;
      case 'slalom':
        return -18;
      case 'bear':
        return -18;
      case 'ice':
      case 'powder':
        return 0;
      case 'chapter-gate':
        return -16;
    }
  }

  private collectActiveSegmentsForQA(): TrailSegment[] {
    const segs: TrailSegment[] = [this.trailWindow.curr];
    if (this.trailWindow.nextLeft) segs.push(this.trailWindow.nextLeft);
    if (this.trailWindow.nextCenter) segs.push(this.trailWindow.nextCenter);
    if (this.trailWindow.nextRight) segs.push(this.trailWindow.nextRight);
    return segs;
  }

  private findFeatureInActiveWindow(
    feature: QASeekFeature,
    preferVillagePlaza: boolean,
  ): { seg: TrailSegment; s: number; x: number } | null {
    const segs = this.collectActiveSegmentsForQA();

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
        if (seg.divider !== null) {
          return { seg, s: seg.divider.startS, x: 0 };
        }
      }
      return null;
    }

    if (feature === 'ice' || feature === 'powder') {
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i]!;
        for (let k = 0; k < seg.patches.length; k++) {
          const p = seg.patches[k]!;
          if (p.surfaceType === feature) {
            return { seg, s: p.s, x: p.x };
          }
        }
        const div = seg.divider;
        if (div) {
          const midS = 0.5 * (div.startS + div.endS);
          seg.sampleSpineFrame(midS, this.qaFrameScratch);
          const laneX = Math.min(
            this.qaFrameScratch.halfWidth - 2.0,
            this.qaFrameScratch.dividerHalfWidth + 3.0,
          );
          if (div.leftLaneSurface === feature) {
            return { seg, s: midS, x: -laneX };
          }
          if (div.rightLaneSurface === feature) {
            return { seg, s: midS, x: laneX };
          }
        }
      }
      return null;
    }

    if (feature === 'ramp') {
      const ramps = this.pools.ramps;
      for (let sIdx = 0; sIdx < segs.length; sIdx++) {
        const seg = segs[sIdx]!;
        for (let i = 0; i < ramps.count; i++) {
          if (ramps.segmentIds[i] !== seg.id) continue;
          seg.projectXZ(ramps.posX[i]!, ramps.posZ[i]!, this.qaProjScratch);
          return { seg, s: this.qaProjScratch.s, x: this.qaProjScratch.signedX };
        }
      }
      return null;
    }

    if (feature === 'slalom') {
      const gates = this.pools.slalomGates;
      for (let sIdx = 0; sIdx < segs.length; sIdx++) {
        const seg = segs[sIdx]!;
        for (let i = 0; i < gates.count; i++) {
          if (gates.passed[i] !== 0 || gates.segmentIds[i] !== seg.id) continue;
          seg.projectXZ(gates.posX[i]!, gates.posZ[i]!, this.qaProjScratch);
          return { seg, s: this.qaProjScratch.s, x: this.qaProjScratch.signedX };
        }
      }
      return null;
    }

    if (feature === 'delivery') {
      const zones = this.pools.deliveryZones;
      for (let pass = 0; pass < (preferVillagePlaza ? 1 : 2); pass++) {
        const requireVillage = pass === 0;
        for (let sIdx = 0; sIdx < segs.length; sIdx++) {
          const seg = segs[sIdx]!;
          for (let i = 0; i < zones.count; i++) {
            if (zones.active[i] === 0 || zones.segmentIds[i] !== seg.id) continue;
            if (requireVillage && zones.defIds[i] !== 'village_plaza') continue;
            seg.projectXZ(zones.posX[i]!, zones.posZ[i]!, this.qaProjScratch);
            return { seg, s: this.qaProjScratch.s, x: this.qaProjScratch.signedX };
          }
        }
      }
      return null;
    }

    if (feature === 'bear') {
      const creatures = this.pools.creatures;
      for (let sIdx = 0; sIdx < segs.length; sIdx++) {
        const seg = segs[sIdx]!;
        for (let i = 0; i < creatures.count; i++) {
          if (creatures.segmentIds[i] !== seg.id) continue;
          seg.projectXZ(creatures.posX[i]!, creatures.posZ[i]!, this.qaProjScratch);
          return { seg, s: this.qaProjScratch.s, x: this.qaProjScratch.signedX };
        }
      }
      return null;
    }

    return null;
  }

  private placeSkierAtSegmentForQA(
    seg: TrailSegment,
    s: number,
    lateralX: number,
    speedMps: number,
    stationary: boolean,
    nudgeClearHazards: boolean,
  ): void {
    this.levelTransition.cancel(this.campaignController);
    this.daylightClock.cancelDawnSweep();
    this.awaitingStartPushOff = stationary;
    this.chapterStartGatePending = false;
    this.chapterStartGateSegId = -1;
    this.goalPushedOff = false;

    const clampedS = clamp(s, 0, seg.length);
    seg.sampleSpineFrame(clampedS, this.qaFrameScratch);
    const curr = this.state.currSkier;
    let wx = this.qaFrameScratch.posX + lateralX * this.qaFrameScratch.rightX;
    let wz = this.qaFrameScratch.posZ + lateralX * this.qaFrameScratch.rightZ;

    this.surfaceSampler.sampleSurface(wx, wz, seg.id, clampedS, this.state.surfaceSample);
    let wy = this.state.surfaceSample.groundY;

    // Avoid spawning overlapping a solid landmark building (e.g. village_plaza cabin)
    if (
      this.collisionSystem.findOverlappingStructure(
        wx,
        wy,
        wz,
        this.skierDef.stats.collisionRadius + 0.6,
      ) >= 0
    ) {
      const safeX = seg.sampleSafeX(clampedS);
      wx = this.qaFrameScratch.posX + safeX * this.qaFrameScratch.rightX;
      wz = this.qaFrameScratch.posZ + safeX * this.qaFrameScratch.rightZ;
      this.surfaceSampler.sampleSurface(wx, wz, seg.id, clampedS, this.state.surfaceSample);
      wy = this.state.surfaceSample.groundY;
    }

    curr.posX = wx;
    curr.posZ = wz;
    curr.posY = wy;

    if (nudgeClearHazards) {
      this.collisionSystem.nudgeClearOfNearbyHazards(curr);
      this.surfaceSampler.sampleSurface(
        curr.posX,
        curr.posZ,
        seg.id,
        clampedS,
        this.state.surfaceSample,
      );
      curr.posY = this.state.surfaceSample.groundY;
    }

    curr.headingRad = Math.atan2(
      -this.state.surfaceSample.tangentX,
      -this.state.surfaceSample.tangentZ,
    );
    const actualSpeed = stationary ? 0 : Math.max(0, speedMps);
    curr.velX = this.state.surfaceSample.tangentX * actualSpeed;
    curr.velY = this.state.surfaceSample.tangentY * actualSpeed;
    curr.velZ = this.state.surfaceSample.tangentZ * actualSpeed;
    curr.carveAngleRad = 0;
    curr.pitchRad = Math.asin(clamp(this.state.surfaceSample.tangentY, -0.9, 0.9));
    curr.speed = actualSpeed;
    curr.groundY = this.state.surfaceSample.groundY;
    curr.normalX = this.state.surfaceSample.normalX;
    curr.normalY = this.state.surfaceSample.normalY;
    curr.normalZ = this.state.surfaceSample.normalZ;
    curr.grounded = true;
    curr.braking = false;
    curr.brakeAmount = 0;
    curr.tuckAmount = 0;
    curr.walking = false;
    curr.walkPhaseRad = 0;

    this.state.skierState = 'skiing';
    this.state.wipeoutTimerSec = 0;
    this.state.invulnerableTimerSec = 0;
    this.airliftController.resetAll();
    this.physics.reset();
    this.contactSolver.syncWorld(
      curr.posX,
      curr.posY,
      curr.posZ,
      1 / 60,
      this.mountainField,
      this.pools,
      this.collisionSystem.selectNearestForkBumper(curr.posX, curr.posZ),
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
    copySkierPose(curr, this.state.prevSkier);
    this.state.activeStageId = seg.stageId;
    this.syncWeatherImmediate(seg.stage.weather);
    this.cameraRig.reset(curr, this.state.surfaceSample, this.surfaceSampler);

    if (
      Math.abs(curr.posX) >= WORLD_REBASE_THRESHOLD_M ||
      Math.abs(curr.posY) >= WORLD_REBASE_THRESHOLD_M ||
      Math.abs(curr.posZ) >= WORLD_REBASE_THRESHOLD_M
    ) {
      this.performOriginRebase(curr.posX, curr.posY, curr.posZ);
    }

    this.debugDrawBuffer.update(this.trailWindow, this.pools, curr, this.state.surfaceSample);
    this.syncPushOffState();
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
