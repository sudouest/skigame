import { EventBus } from '../core/eventBus';
import {
  clamp,
  damp,
  lerp,
  lerpAngle,
  smoothstep,
  smootherstep,
  wrapAngle,
} from '../core/math';
import { normalizeSeedUint, SeededRng } from '../core/rng';
import { SpatialGrid } from '../core/spatialGrid';
import {
  CAMPAIGN_LEVEL_COUNT,
  ENDLESS_DAY_NIGHT_CYCLE_SEC,
  ENDLESS_MODE_NAME,
  GOAL_LANE_BOUNDARY_X,
  LEVEL_TRANSITION_TUNING,
  PUSH_OFF_TUNING,
  computeEndlessDayNightProgress,
  type CampaignBand,
  type GoalGateChoice,
} from '../content/campaignLevels';
import { DEFAULT_SKIER_ID, getSkierDef } from '../content/characters';
import { getCreatureDef } from '../content/creatures';
import { getDeliveryZoneDef } from '../content/deliveryZones';
import {
  computeSunsetClockDrainRate,
  GOLDEN_GLOW_TUNING,
  resolveGameplayTuning,
  type GameplayTuning,
  type PartialGameplayTuning,
} from '../content/gameplayTuning';
import { getHazardDef } from '../content/hazards';
import { DEFAULT_PRESENT_ID, getPresentDef, PRESENT_COMMON } from '../content/presents';
import { WEATHER_BLIZZARD } from '../content/stages';
import type { SkierDef, WeatherProfile } from '../content/types';
import type { CameraFramingTuning } from '../content/visibilityTuning';
import { CameraRig } from './cameraRig';
import { CampaignController, type LevelStartSnapshot } from './campaignController';
import {
  createInactiveAirliftState,
  createMutablePlayerIntent,
  createSpineFrameOut,
  createSurfaceSample,
  STRUCTURE_DROPS_ALL,
  type ActiveWeatherState,
  type AirliftPhase,
  type AirliftState,
  type CampaignTreeConfig,
  type CameraPose,
  type DebugDrawView,
  type EntityPoolViews,
  type GameMode,
  type LevelStartReason,
  type LevelTransitionKind,
  type PushOffContext,
  type PushOffState,
  type LevelTransitionPhase,
  type LevelTransitionStage,
  type LevelTransitionTheme,
  type PlayerIntent,
  type ReadonlySimState,
  type RebaseInfo,
  type SimEventMap,
  type SkierPose,
  type SpineForkMeta,
  type SpineFrameOut,
  type SurfaceSample,
  type TerrainFieldView,
  type TrailWindowView,
} from './contracts';
import { CreatureSystem } from './creatureSystem';
import { DebugDrawBuffer } from './debugDrawBuffer';
import { EntityPools } from './entityPools';
import { LayoutEngine, PacingDirector } from './layoutEngine';
import { MountainField } from './mountainField';
import { JoltContactSolver } from './physics/joltContactSolver';
import { resolveDefaultPhysicsRuntime, type JoltRuntime } from './physics/joltRuntime';
import type { WorldContactSolver } from './physics/worldContactSolver';
import {
  CHASM_TRAP_DEPTH_FRACTION,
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

const AIRLIFT_DEPART_SEC = 1.25;
const AIRLIFT_HELI_OFFSET_Y_M = 6.8;
const AIRLIFT_CRUISE_CLEARANCE_M = 9.0;

function computeClockUrgencySunsetProgress(timeRemainingSec: number): number {
  return 1 - clamp((timeRemainingSec - 4) / 62, 0, 1);
}

export interface SkiSimulationResetOptions {
  readonly startStageId?: string;
  readonly forkMode?: TrailForkMode;
  readonly progressiveDifficulty?: boolean;
  readonly gameMode?: GameMode;
  readonly campaignLevel?: number;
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

interface MutableAirliftState {
  active: boolean;
  phase: AirliftPhase;
  progress: number;
  phaseProgress: number;
  startX: number;
  startY: number;
  startZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  heliX: number;
  heliY: number;
  heliZ: number;
  heliYawRad: number;
  heliPitchRad: number;
  heliBankRad: number;
  cableLengthM: number;
  flareActive: boolean;
}

interface MutableSimState {
  tickCount: number;
  worldGeneration: number;
  elapsedSec: number;
  distanceM: number;
  paused: boolean;
  gameMode: GameMode;
  livesRemaining: number;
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
 * Owns authoritative World Space (X, Y, Z) state, 4-slot TrailWindow, LayoutEngine,
 * PacingDirector, EntityPools, World Floating Origin (128m rebase), CameraRig, and DebugDrawBuffer.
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

  private readonly hazardGrid = new SpatialGrid<number>(16);
  private readonly presentGrid = new SpatialGrid<number>(16);
  private readonly deliveryGrid = new SpatialGrid<number>(24);

  private readonly state: MutableSimState;
  private skierDef: SkierDef;
  private baseSeed: number | string;
  private seed: number | string;
  private startStageId: string;
  private scatterRng: SeededRng;
  private wipeoutRecoveryMode: 'local' | 'safeX' = 'local';
  private chasmTrapTimerSec = 0;
  private offPisteTrapTimerSec = 0;
  private readonly gameplayTuning: GameplayTuning;
  private progressiveDifficulty: boolean;
  private forkMode: TrailForkMode;
  private autoTimerEnabled: boolean;
  private readonly initialClockSec: number;
  private readonly maxClockSec: number;
  private airliftPhaseTimerSec = 0;
  private airliftTargetSegmentId = -1;
  private airliftTargetS = 0;
  private airliftApproachStartX = 0;
  private airliftApproachStartY = 0;
  private airliftApproachStartZ = 0;
  private airliftDepartOriginX = 0;
  private airliftDepartOriginY = 0;
  private airliftDepartOriginZ = 0;
  private transitionPhase: LevelTransitionPhase = 'none';
  private transitionKind: LevelTransitionKind = 'none';
  private transitionTheme: LevelTransitionTheme = 'dusk_dawn';
  private transitionElapsedSec = 0;
  private transitionClosingSec = 0;
  private transitionHoldSec = 0;
  private transitionOpeningSec = 0;
  private lastCommittedGoalSegmentId = -1;
  private dawnSweepActive = false;
  private dawnSweepStartSunset = 0;
  private dawnSweepElapsedSec = 0;
  private dawnSweepDurationSec = 0;
  private dawnClockGraceSec = 0;
  private endlessDayCycleSec = 0;
  private awaitingStartPushOff = false;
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
  private readonly goalBumperScratch: {
    hasFork: boolean;
    leftStageId: string | null;
    rightStageId: string | null;
    isForkChild: boolean;
    forkSide: 'none' | 'left' | 'center' | 'right';
    innerWallRampLength: number;
    seamNoseRadius: number;
    seamWorldX: number;
    seamWorldY: number;
    seamWorldZ: number;
    seamYawRad: number;
  } = {
    hasFork: true,
    leftStageId: null,
    rightStageId: null,
    isForkChild: false,
    forkSide: 'none',
    innerWallRampLength: 30,
    seamNoseRadius: 1.4,
    seamWorldX: 0,
    seamWorldY: 0,
    seamWorldZ: 0,
    seamYawRad: 0,
  };
  private readonly transitionIntentScratch = createMutablePlayerIntent();
  private readonly recoverFrameScratch: SpineFrameOut = createSpineFrameOut();
  private readonly structurePushScratch: { x: number; z: number } = { x: 0, z: 0 };

  // Pre-allocated synchronous EventBus payloads (zero hot-loop heap allocations)
  private readonly evPickup = {
    presentDefId: '',
    worldX: 0,
    worldY: 0,
    worldZ: 0,
    lockedPoints: 0,
    timeBonusSec: 0,
    isGlowing: false,
    carriedCount: 0,
    maxCapacity: 0,
  };
  private readonly evDelivered = {
    deliveryZoneId: '',
    countDelivered: 0,
    pointsAwarded: 0,
    totalScore: 0,
    timeBonusSec: 0,
    worldX: 0,
    worldY: 0,
    worldZ: 0,
  };
  private readonly evGoldenGlow: {
    source: 'slalom_gate';
    durationSec: number;
    worldX: number;
    worldY: number;
    worldZ: number;
  } = {
    source: 'slalom_gate',
    durationSec: GOLDEN_GLOW_DURATION_SEC,
    worldX: 0,
    worldY: 0,
    worldZ: 0,
  };
  private readonly evWipeout: {
    hazardId: string;
    effect: 'wipeout' | 'stumble';
    presentsDropped: number;
    worldX: number;
    worldY: number;
    worldZ: number;
    recoverySec: number;
  } = {
    hazardId: '',
    effect: 'wipeout',
    presentsDropped: 0,
    worldX: 0,
    worldY: 0,
    worldZ: 0,
    recoverySec: 0,
  };
  private readonly evRecovered = {
    worldX: 0,
    worldY: 0,
    worldZ: 0,
    invulnerableSec: 0,
  };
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
  private readonly evGoalGateEntered: {
    choice: 'next' | 'replay' | 'restart';
    fromLevel: number;
    toLevel: number | null;
    enteredEndless: boolean;
  } = {
    choice: 'next',
    fromLevel: 1,
    toLevel: 2,
    enteredEndless: false,
  };
  private readonly evLevelTimedOut = {
    levelNumber: 1,
    attemptNumber: 1,
    revertedScore: 0,
  };

  // Pre-bound collision visitor closures (zero hot-loop closure allocation)
  private hitHazardIndex = -1;
  private readonly visitHazardCollision = (idx: number, _distSq: number): boolean | void => {
    if (this.hitHazardIndex >= 0) return false;
    if (this.pools.hazards.triggered[idx] !== 0) return;

    const hx = this.pools.hazards.posX[idx]!;
    const hy = this.pools.hazards.posY[idx]!;
    const hz = this.pools.hazards.posZ[idx]!;
    const hr = this.pools.hazards.radius[idx]!;
    const hh = this.pools.hazards.height[idx]!;
    const dx = this.state.currSkier.posX - hx;
    const dz = this.state.currSkier.posZ - hz;
    const combinedR = this.skierDef.stats.collisionRadius + hr;

    if (dx * dx + dz * dz <= combinedR * combinedR) {
      const clearance = this.state.currSkier.posY - Math.max(hy, this.state.surfaceSample.groundY);
      if (clearance <= hh) {
        this.hitHazardIndex = idx;
        return false;
      }
    }
  };

  private readonly visitHazardRecoveryPush = (idx: number, _distSq: number): void => {
    const curr = this.state.currSkier;
    const hx = this.pools.hazards.posX[idx]!;
    const hy = this.pools.hazards.posY[idx]!;
    const hz = this.pools.hazards.posZ[idx]!;
    const hr = this.pools.hazards.radius[idx]!;
    const hh = this.pools.hazards.height[idx]!;
    const clearance = curr.posY - Math.max(hy, this.state.surfaceSample.groundY);
    if (clearance > hh + 0.5) return;

    const dx = curr.posX - hx;
    const dz = curr.posZ - hz;
    const minClear = hr + this.skierDef.stats.collisionRadius + 0.65;
    const distSq = dx * dx + dz * dz;
    if (distSq >= minClear * minClear) return;

    // Push cross-slope laterally beside the hazard so standing up clears its downhill path
    const rawTx = this.state.surfaceSample.tangentX;
    const rawTz = this.state.surfaceSample.tangentZ;
    const tLen = Math.hypot(rawTx, rawTz);
    const tx = tLen > 1e-4 ? rawTx / tLen : 0;
    const tz = tLen > 1e-4 ? rawTz / tLen : -1;
    const rx = -tz;
    const rz = tx;

    const along = dx * tx + dz * tz;
    const lat = dx * rx + dz * rz;
    const side = Math.abs(lat) > 0.15 ? (lat >= 0 ? 1 : -1) : this.state.surfaceSample.x >= 0 ? -1 : 1;
    const targetClear = hr + this.skierDef.stats.collisionRadius + 0.85;
    const neededLat = Math.sqrt(Math.max(0, targetClear * targetClear - Math.min(along * along, targetClear * targetClear * 0.5)));
    const finalLat = Math.max(Math.abs(lat), neededLat) * side;

    curr.posX = hx + along * tx + finalLat * rx;
    curr.posZ = hz + along * tz + finalLat * rz;
  };

  private readonly visitPresentPickup = (idx: number, _distSq: number): void => {
    if (this.pools.presents.collected[idx] !== 0) return;
    if (this.state.carriedCount >= this.state.maxCarryCapacity) return;
    const defId = this.pools.presents.defIds[idx];
    if (!defId) return;
    const def = getPresentDef(defId);
    if (!def) return;

    const px = this.pools.presents.posX[idx]!;
    const py = this.pools.presents.posY[idx]!;
    const pz = this.pools.presents.posZ[idx]!;
    const dx = this.state.currSkier.posX - px;
    const dz = this.state.currSkier.posZ - pz;
    const r = def.pickupRadius * this.computeEffectivePickupRadiusScale();

    const skierCenterY = this.state.currSkier.posY + 0.85;
    const presentCenterY = py + 0.35;
    if (dx * dx + dz * dz <= r * r && Math.abs(skierCenterY - presentCenterY) <= 1.45) {
      this.pools.presents.collected[idx] = 1;
      const isGlowing = this.state.goldenGlowRemainingSec > 0;
      const lockedPoints = isGlowing
        ? Math.round(def.basePoints * this.gameplayTuning.goldenGlow.pointMultiplier)
        : def.basePoints;
      const timeBonusSec = def.timeBonusSec;
      const slot = this.state.carriedCount++;
      this.state.carriedPresentDefIds[slot] = def.id;
      this.state.carriedPresentPoints[slot] = lockedPoints;
      this.state.carriedPresentTimeSec[slot] = timeBonusSec;
      this.state.carriedPresentGlowing[slot] = isGlowing ? 1 : 0;
      this.state.pendingDeliveryPoints += lockedPoints;
      this.state.pendingDeliveryTimeSec += timeBonusSec;
      if (isGlowing) {
        this.state.goldenPickupsTotal++;
      }

      this.evPickup.presentDefId = def.id;
      this.evPickup.worldX = px;
      this.evPickup.worldY = py;
      this.evPickup.worldZ = pz;
      this.evPickup.lockedPoints = lockedPoints;
      this.evPickup.timeBonusSec = timeBonusSec;
      this.evPickup.isGlowing = isGlowing;
      this.evPickup.carriedCount = this.state.carriedCount;
      this.evPickup.maxCapacity = this.state.maxCarryCapacity;
      this.eventBus.emit('PRESENT_PICKED_UP', this.evPickup);
    }
  };

  constructor(options: SkiSimulationOptions = {}) {
    this.seed = options.seed ?? 1337;
    this.baseSeed = this.seed;
    this.startStageId = options.startStageId ?? 'sunny-blue';
    const gameMode: GameMode = options.gameMode ?? 'endless';
    this.gameplayTuning = resolveGameplayTuning(options.gameplayTuning);
    this.progressiveDifficulty = options.progressiveDifficulty ?? (gameMode === 'sunset');
    this.forkMode = options.forkMode ?? 'normal';
    this.autoTimerEnabled = options.autoTimerEnabled ?? true;
    this.maxClockSec = Math.max(20, options.maxClockSec ?? this.gameplayTuning.sunsetClock.maxClockSec);
    this.initialClockSec = clamp(
      options.initialClockSec ?? this.gameplayTuning.sunsetClock.initialClockSec,
      5,
      this.maxClockSec,
    );
    this.eventBus = options.eventBus ?? new EventBus<SimEventMap>();
    this.scatterRng = new SeededRng(this.seed);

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
      livesRemaining: 3,
      gameOver: false,
      clockEnabled,
      timeRemainingSec: clockEnabled ? this.initialClockSec : 0,
      maxTimeSec: this.maxClockSec,
      clockDrainRate:
        clockEnabled && this.autoTimerEnabled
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
    return this.autoTimerEnabled;
  }

  setAutoTimerEnabled(enabled: boolean): void {
    this.autoTimerEnabled = enabled;
    if (!this.state.clockEnabled) return;
    if (!enabled || (this.state.gameMode === 'campaign' && this.campaignController.state.inGoalStage)) {
      this.state.clockDrainRate = 0;
    } else if (this.state.gameMode === 'campaign') {
      this.state.clockDrainRate = 1.0;
    } else {
      this.state.clockDrainRate = computeSunsetClockDrainRate(
        this.state.elapsedSec,
        this.gameplayTuning.sunsetClock,
      );
    }
  }

  getForkMode(): TrailForkMode {
    return this.forkMode;
  }

  getStartStageId(): string {
    return this.startStageId;
  }

  getProgressiveDifficulty(): boolean {
    return this.progressiveDifficulty;
  }

  /**
   * Immediately sets the Sunset clock elapsed ratio `[0, 1]` and snaps `sunsetProgress`
   * so QA scrubbing previews day-to-night lighting 1:1 without damping lag.
   */
  setClockElapsedRatio(elapsedRatio01: number): void {
    if (this.disposed || !this.state.clockEnabled) return;
    this.dawnSweepActive = false;
    const ratio = clamp(Number.isFinite(elapsedRatio01) ? elapsedRatio01 : 0, 0, 1);
    this.state.timeRemainingSec = (1 - ratio) * this.state.maxTimeSec;
    this.state.sunsetProgress =
      this.state.gameMode === 'campaign'
        ? this.campaignController.computeCampaignSunsetProgress(
            this.state.timeRemainingSec,
            this.state.maxTimeSec,
          )
        : computeClockUrgencySunsetProgress(this.state.timeRemainingSec);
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
    this.state.skierId = def.id;
    this.state.maxCarryCapacity = Math.min(MAX_CARRY_CAPACITY, def.stats.presentCapacity);
    this.state.wipeoutDurationSec = def.stats.wipeoutRecoverySec;
    this.state.invulnerableDurationSec = def.stats.invulnerableSec;
    const prevCarried = this.state.carriedCount;
    if (prevCarried > this.state.maxCarryCapacity) {
      for (let i = this.state.maxCarryCapacity; i < prevCarried; i++) {
        this.state.carriedPresentDefIds[i] = '';
        this.state.carriedPresentPoints[i] = 0;
        this.state.carriedPresentTimeSec[i] = 0;
        this.state.carriedPresentGlowing[i] = 0;
      }
      this.state.carriedCount = this.state.maxCarryCapacity;
      this.recomputePendingTotals();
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
    });
    this.emitLevelStarted(
      started.levelDef.levelNumber,
      started.levelDef.name,
      this.campaignController.state.attemptNumber,
      reason,
    );
  }

  retryCurrentLevel(): void {
    if (this.disposed || this.state.gameMode !== 'campaign' || !this.campaignController.state.active) {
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
      startStageId: 'powder-bowl',
      gameMode: 'endless',
      progressiveDifficulty: true,
      campaignTree: null,
      carriedTotals: carryTotals,
      maxTimeSec: this.maxClockSec,
      initialClockSec: 0,
      startWithLevelEntry: true,
    });
  }

  jumpToGoalStageForQA(): boolean {
    if (this.disposed || this.state.gameMode !== 'campaign' || !this.campaignController.state.active) {
      return false;
    }
    this.cancelTransition();
    this.dawnSweepActive = false;
    this.awaitingStartPushOff = false;
    this.goalPushedOff = false;

    // If the skier just crossed a Goal gate onto one of the 3 exit segments before pruneDistanceM,
    // promote that exit segment cleanly so we hop along the newly committed level's tree.
    if (this.trailWindow.curr.isGoalStage && !this.campaignController.state.inGoalStage) {
      const activeExit = this.trailWindow.getActiveSegmentById(this.state.surfaceSample.segmentId);
      if (activeExit && activeExit.goalBranchChoice !== null) {
        const advS = Math.max(45, activeExit.length * 0.45);
        activeExit.sampleSpineFrame(advS, this.recoverFrameScratch);
        const res = this.trailWindow.updateProgression(
          activeExit.id,
          advS,
          DEFAULT_FORK_PRUNE_DISTANCE_M,
          this.recoverFrameScratch.posX,
          this.recoverFrameScratch.posZ,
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
      target.sampleSpineFrame(advS, this.recoverFrameScratch);
      const res = this.trailWindow.updateProgression(
        target.id,
        advS,
        DEFAULT_FORK_PRUNE_DISTANCE_M,
        this.recoverFrameScratch.posX,
        this.recoverFrameScratch.posZ,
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
    goalSeg.sampleSpineFrame(targetS, this.recoverFrameScratch);
    const curr = this.state.currSkier;
    curr.posX = this.recoverFrameScratch.posX;
    curr.posZ = this.recoverFrameScratch.posZ;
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
    this.chasmTrapTimerSec = 0;
    this.offPisteTrapTimerSec = 0;
    this.resetAirliftState();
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
      options?.startStageId ?? (prevMode === 'campaign' ? 'powder-bowl' : this.startStageId);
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
      maxTimeSec: this.maxClockSec,
      initialClockSec: targetMode === 'sunset' ? this.initialClockSec : 0,
    });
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
  }): void {
    if (!params.preserveTransition) {
      this.cancelTransition();
    }
    this.seed = params.runSeed;
    this.startStageId = params.startStageId;
    this.state.gameMode = params.gameMode;
    this.progressiveDifficulty = params.progressiveDifficulty;
    this.scatterRng = new SeededRng(params.runSeed);

    this.pools.clear();
    this.hazardGrid.clear();
    this.presentGrid.clear();
    this.deliveryGrid.clear();
    this.physics.reset();
    this.contactSolver.reset();
    this.layoutEngine.reset(params.runSeed);

    this.state.worldGeneration += 1;
    this.state.tickCount = 0;
    this.state.elapsedSec = 0;
    this.state.distanceM = 0;
    this.state.paused = false;
    this.state.livesRemaining = 3;
    this.state.gameOver = false;
    const clockEnabled = params.gameMode === 'campaign' || params.gameMode === 'sunset';
    this.state.clockEnabled = clockEnabled;
    this.state.maxTimeSec = params.maxTimeSec;
    this.state.timeRemainingSec = clockEnabled ? params.initialClockSec : 0;
    const startStationary = Boolean(params.startWithLevelEntry);
    this.awaitingStartPushOff = startStationary;
    this.goalPushedOff = false;
    this.state.clockDrainRate = !clockEnabled
      ? 1
      : !this.autoTimerEnabled || startStationary
        ? 0
        : params.gameMode === 'campaign'
          ? 1.0
          : this.gameplayTuning.sunsetClock.baseDrainRate;
    this.state.sunsetProgress = 0;
    this.endlessDayCycleSec = 0;
    this.state.skierState = 'skiing';
    this.wipeoutRecoveryMode = 'local';
    this.chasmTrapTimerSec = 0;
    this.offPisteTrapTimerSec = 0;
    this.airliftPhaseTimerSec = 0;
    this.airliftTargetSegmentId = -1;
    this.airliftTargetS = 0;
    this.resetAirliftState();
    this.physicsStepCtx.inGoalStage = false;
    this.lastCommittedGoalSegmentId = -1;
    this.dawnSweepActive = false;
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
      this.selectNearestForkBumper(curr.posX, curr.posZ),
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
    if (this.awaitingStartPushOff) {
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

  private cancelTransition(): void {
    this.transitionPhase = 'none';
    this.transitionKind = 'none';
    this.transitionTheme = 'dusk_dawn';
    this.transitionElapsedSec = 0;
    this.transitionClosingSec = 0;
    this.transitionHoldSec = 0;
    this.transitionOpeningSec = 0;
    this.campaignController.clearTransition();
  }

  private getTransitionStage(phase: 'closing' | 'hold' | 'opening'): LevelTransitionStage {
    if (this.transitionTheme === 'dawn_banner') return 'banner';
    return phase === 'closing' ? 'dusk' : 'dawn';
  }

  private formatBandSubtitle(band: CampaignBand): string {
    switch (band) {
      case 'badger':
        return 'Badger Band';
      case 'gnome':
        return 'Gnome Band';
      case 'fox':
        return 'Fox Band';
      case 'jackalope':
        return 'Jackalope Band';
    }
  }

  private beginTimeoutTransition(): void {
    const c = this.campaignController.state;
    const snap = this.campaignController.getSnapshot();
    const scoreStr = Math.max(0, Math.round(snap.score)).toLocaleString('en-US');

    this.evLevelTimedOut.levelNumber = c.levelNumber;
    this.evLevelTimedOut.attemptNumber = c.attemptNumber;
    this.evLevelTimedOut.revertedScore = snap.score;
    this.eventBus.emit('LEVEL_TIMED_OUT', this.evLevelTimedOut);

    this.transitionPhase = 'closing';
    this.transitionKind = 'timeout';
    this.transitionTheme = 'dusk_dawn';
    this.transitionElapsedSec = 0;
    this.transitionClosingSec = LEVEL_TRANSITION_TUNING.timeoutClosingSec;
    this.transitionHoldSec = LEVEL_TRANSITION_TUNING.timeoutHoldSec;
    this.transitionOpeningSec = LEVEL_TRANSITION_TUNING.timeoutOpeningSec;
    this.transitionIntentScratch.steer = 0;
    this.transitionIntentScratch.pointerSteerDelta = 0;
    this.transitionIntentScratch.brake = true;
    this.transitionIntentScratch.brakeAmount = 0.55;

    this.campaignController.populateTransitionCopy(
      'timeout',
      'dusk_dawn',
      'dusk',
      'NIGHT FELL',
      `Nightfall · Level ${c.levelNumber}`,
      `${c.levelName} · Rewinding to Dawn · Score ${scoreStr}`,
    );
    this.campaignController.setTransitionFrame('closing', 'dusk', 0, 0, 0);
  }

  private commitSeamlessGoalGate(goalSegmentId: number, choice: GoalGateChoice): void {
    const fromLevel = this.campaignController.state.levelNumber || 1;
    const transition = this.campaignController.resolveGateChoice(
      choice,
      this.state.score,
      this.state.deliveredTotal,
      this.state.goldenPickupsTotal,
      true,
    );

    this.lastCommittedGoalSegmentId = goalSegmentId;
    this.evGoalGateEntered.choice = choice;
    this.evGoalGateEntered.fromLevel = fromLevel;
    this.evGoalGateEntered.toLevel =
      transition.kind === 'enter_endless' ? null : transition.levelDef.levelNumber;
    this.evGoalGateEntered.enteredEndless = transition.kind === 'enter_endless';
    this.eventBus.emit('GOAL_GATE_ENTERED', this.evGoalGateEntered);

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
    this.chasmTrapTimerSec = 0;
    this.offPisteTrapTimerSec = 0;
    this.seed = transition.levelSeed;

    if (transition.kind === 'enter_endless') {
      this.state.gameMode = 'endless';
      this.progressiveDifficulty = true;
      this.state.clockEnabled = false;
      this.state.maxTimeSec = this.maxClockSec;
      this.state.timeRemainingSec = 0;
      this.state.clockDrainRate = 1;
      this.endlessDayCycleSec = 0;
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

    this.dawnSweepStartSunset = this.state.sunsetProgress;
    this.dawnSweepElapsedSec = 0;
    this.dawnSweepDurationSec = LEVEL_TRANSITION_TUNING.dawnSweepDurationSec;
    this.dawnClockGraceSec = LEVEL_TRANSITION_TUNING.dawnSweepClockGraceSec;
    this.dawnSweepActive = true;

    this.transitionPhase = 'opening';
    this.transitionKind = transition.kind === 'enter_endless' ? 'endless' : choice;
    this.transitionTheme = 'dawn_banner';
    this.transitionElapsedSec = 0;
    this.transitionClosingSec = 0;
    this.transitionHoldSec = 0;
    this.transitionOpeningSec = LEVEL_TRANSITION_TUNING.arrivalBannerDurationSec;

    if (transition.kind === 'enter_endless') {
      this.campaignController.populateTransitionCopy(
        'endless',
        'dawn_banner',
        'banner',
        'CAMPAIGN COMPLETE',
        ENDLESS_MODE_NAME,
        'Free Ski · No Timer',
      );
    } else if (choice === 'next') {
      this.campaignController.populateTransitionCopy(
        'next',
        'dawn_banner',
        'banner',
        `LEVEL ${transition.levelDef.levelNumber} OF ${CAMPAIGN_LEVEL_COUNT}`,
        transition.levelDef.name,
        this.formatBandSubtitle(transition.levelDef.band),
      );
    } else if (choice === 'replay') {
      const scoreStr = Math.max(0, Math.round(transition.snapshot.score)).toLocaleString('en-US');
      this.campaignController.populateTransitionCopy(
        'replay',
        'dawn_banner',
        'banner',
        `REPLAYING LEVEL ${fromLevel}`,
        transition.levelDef.name,
        `Attempt ${this.campaignController.state.attemptNumber} · Score ${scoreStr}`,
      );
    } else {
      this.campaignController.populateTransitionCopy(
        'restart',
        'dawn_banner',
        'banner',
        'FRESH JOURNEY · LEVEL 1',
        transition.levelDef.name,
        'Starting from Level 1',
      );
    }
    this.campaignController.setTransitionFrame('opening', 'banner', 0, 0, 0);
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
    const scoreStr = Math.max(0, Math.round(retry.snapshot.score)).toLocaleString('en-US');
    this.campaignController.populateTransitionCopy(
      'timeout',
      'dusk_dawn',
      'dawn',
      'DAWN RETRY',
      `Level ${retry.levelDef.levelNumber} · ${retry.levelDef.name}`,
      `Attempt ${this.campaignController.state.attemptNumber} · Score ${scoreStr}`,
    );
    this.state.clockDrainRate = 0;
    this.emitLevelStarted(
      retry.levelDef.levelNumber,
      retry.levelDef.name,
      this.campaignController.state.attemptNumber,
      'timeout',
    );
  }

  private pruneAndSyncPools(prunedIds: readonly number[]): void {
    for (let i = 0; i < prunedIds.length; i++) {
      const prunedId = prunedIds[i]!;
      this.pools.pruneBySegment(prunedId);
      this.layoutEngine.pruneSegment(prunedId);
    }
    this.rebuildSpatialGrids();
    this.contactSolver.onPoolsPruned();
    this.surfaceSampler.sampleSurface(
      this.state.currSkier.posX,
      this.state.currSkier.posZ,
      this.trailWindow.curr.id,
      0,
      this.state.surfaceSample,
    );
    this.physics.invalidateSurfaceCache();
  }

  step(fixedDt: number, intent: PlayerIntent): void {
    if (this.disposed || this.state.paused || this.state.gameOver) return;
    const dt = clamp(fixedDt, 0, 0.05);
    if (dt <= 0) return;

    this.state.tickCount++;
    this.state.elapsedSec += dt;

    if (this.transitionPhase === 'hold') {
      this.state.clockDrainRate = 0;
      copySkierPose(this.state.currSkier, this.state.prevSkier);
      this.transitionElapsedSec += dt;
      const holdStage = this.getTransitionStage('hold');
      if (this.transitionElapsedSec >= this.transitionHoldSec) {
        this.transitionPhase = 'opening';
        this.transitionElapsedSec = 0;
        this.campaignController.setTransitionFrame('opening', holdStage, 0, 1, 1);
      } else {
        const holdP = clamp(
          this.transitionElapsedSec / Math.max(1e-4, this.transitionHoldSec),
          0,
          1,
        );
        this.campaignController.setTransitionFrame('hold', holdStage, holdP, 1, 1);
      }
      this.debugDrawBuffer.update(
        this.trailWindow,
        this.pools,
        this.state.currSkier,
        this.state.surfaceSample,
      );
      return;
    }

    let openingClockFrozen = false;
    if (this.transitionPhase === 'opening') {
      this.transitionElapsedSec += dt;
      const openP = clamp(
        this.transitionElapsedSec / Math.max(1e-4, this.transitionOpeningSec),
        0,
        1,
      );
      const openStage = this.getTransitionStage('opening');
      if (this.transitionElapsedSec >= this.transitionOpeningSec) {
        this.cancelTransition();
      } else if (this.transitionTheme === 'dawn_banner') {
        const cardOpacity =
          smootherstep(0.0, 0.16, openP) * (1 - smootherstep(0.68, 1.0, openP));
        this.campaignController.setTransitionFrame('opening', 'banner', openP, 0, cardOpacity);
      } else {
        openingClockFrozen = openP < LEVEL_TRANSITION_TUNING.openingClockGraceRatio;
        const veilOpacity = 1 - smootherstep(0.0, 1.0, openP);
        const cardOpacity = 1 - smootherstep(0.0, 0.45, openP);
        this.campaignController.setTransitionFrame(
          'opening',
          openStage,
          openP,
          veilOpacity,
          cardOpacity,
        );
      }
    }

    let dawnClockGrace = false;
    if (this.dawnSweepActive) {
      this.dawnSweepElapsedSec += dt;
      dawnClockGrace = this.dawnSweepElapsedSec < this.dawnClockGraceSec;
    }

    const inGoalAtStart =
      this.state.gameMode === 'campaign' && this.campaignController.state.inGoalStage;
    const curr = this.state.currSkier;
    let launchedThisStep = false;

    if (this.awaitingStartPushOff) {
      this.state.clockDrainRate = 0;
      const canLaunchStart = this.transitionPhase !== 'closing';
      if (canLaunchStart && intent.pushOff) {
        this.awaitingStartPushOff = false;
        launchedThisStep = true;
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
      } else {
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
          this.selectNearestForkBumper(curr.posX, curr.posZ),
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
        );
        this.debugDrawBuffer.update(
          this.trailWindow,
          this.pools,
          curr,
          this.state.surfaceSample,
        );
        this.syncPushOffState();
        return;
      }
    }

    if (this.state.clockEnabled) {
      if (
        (this.state.gameMode === 'campaign' &&
          (inGoalAtStart ||
            this.transitionPhase === 'closing' ||
            openingClockFrozen ||
            dawnClockGrace)) ||
        !this.autoTimerEnabled
      ) {
        this.state.clockDrainRate = 0;
        if (this.state.gameMode === 'campaign' && this.dawnSweepActive) {
          const dawnP = clamp(
            this.dawnSweepElapsedSec / Math.max(1e-4, this.dawnSweepDurationSec),
            0,
            1,
          );
          const sweepEnd = this.campaignController.computeCampaignSunsetProgress(
            this.state.timeRemainingSec,
            this.state.maxTimeSec,
          );
          this.state.sunsetProgress = lerp(
            this.dawnSweepStartSunset,
            sweepEnd,
            smootherstep(0, 1, dawnP),
          );
          if (dawnP >= 1) {
            this.dawnSweepActive = false;
          }
        }
      } else if (this.state.gameMode === 'campaign') {
        this.state.clockDrainRate = 1.0;
        this.state.timeRemainingSec = Math.max(0, this.state.timeRemainingSec - dt);
        const targetSunset = this.campaignController.computeCampaignSunsetProgress(
          this.state.timeRemainingSec,
          this.state.maxTimeSec,
        );
        if (this.dawnSweepActive) {
          const dawnP = clamp(
            this.dawnSweepElapsedSec / Math.max(1e-4, this.dawnSweepDurationSec),
            0,
            1,
          );
          this.state.sunsetProgress = lerp(
            this.dawnSweepStartSunset,
            targetSunset,
            smootherstep(0, 1, dawnP),
          );
          if (dawnP >= 1) {
            this.dawnSweepActive = false;
          }
        } else {
          this.state.sunsetProgress = damp(this.state.sunsetProgress, targetSunset, 3.5, dt);
        }
        if (this.state.timeRemainingSec <= 0 && this.transitionPhase === 'none') {
          this.beginTimeoutTransition();
        }
      } else {
        const clockDrainRate = computeSunsetClockDrainRate(
          this.state.elapsedSec,
          this.gameplayTuning.sunsetClock,
        );
        this.state.clockDrainRate = clockDrainRate;
        this.state.timeRemainingSec = Math.max(0, this.state.timeRemainingSec - dt * clockDrainRate);
        const clockUrgency = computeClockUrgencySunsetProgress(this.state.timeRemainingSec);
        const journeyWarmth = clamp(this.state.distanceM / 14000, 0, 0.52);
        const targetSunset = clamp(Math.max(clockUrgency, journeyWarmth), 0, 1);
        this.state.sunsetProgress = damp(this.state.sunsetProgress, targetSunset, 1.8, dt);
        if (this.state.timeRemainingSec <= 0) {
          this.state.gameOver = true;
          return;
        }
      }
    } else {
      this.state.clockDrainRate = 1;
      if (this.dawnSweepActive) {
        const dawnP = clamp(
          this.dawnSweepElapsedSec / Math.max(1e-4, this.dawnSweepDurationSec),
          0,
          1,
        );
        this.state.sunsetProgress = lerp(
          this.dawnSweepStartSunset,
          0,
          smootherstep(0, 1, dawnP),
        );
        if (dawnP >= 1) {
          this.dawnSweepActive = false;
          this.endlessDayCycleSec = 0;
        }
      } else if (this.state.gameMode === 'endless') {
        if (this.autoTimerEnabled) {
          this.endlessDayCycleSec =
            (this.endlessDayCycleSec + dt) % ENDLESS_DAY_NIGHT_CYCLE_SEC;
        }
        this.state.sunsetProgress = computeEndlessDayNightProgress(this.endlessDayCycleSec);
      } else if (this.state.sunsetProgress > 0.0001) {
        this.state.sunsetProgress = damp(this.state.sunsetProgress, 0, 3.5, dt);
      }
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

    const inGoal = inGoalAtStart;
    if (inGoal && this.physics.isGoalAtRest() && intent.pushOff) {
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
      launchedThisStep = true;
    }

    const isClosing = this.transitionPhase === 'closing';
    const suppressHazards = inGoal || isClosing;
    const activeIntent =
      isClosing && this.transitionKind === 'timeout'
        ? this.transitionIntentScratch
        : launchedThisStep
          ? this.neutralLaunchIntentScratch
          : intent;
    this.physicsStepCtx.skierDef = this.skierDef;
    this.physicsStepCtx.forkBumper = this.selectNearestForkBumper(curr.posX, curr.posZ);
    this.physicsStepCtx.invulnerable = this.state.invulnerableTimerSec > 0;
    this.physicsStepCtx.inGoalStage = inGoal;

    // 1. Skier physics / wipeout state machine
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

      const outcome = this.stepOutcomeScratch;
      let triggeredWipeout = false;
      if (!suppressHazards && this.state.invulnerableTimerSec <= 0) {
        if (outcome.wallImpactKind === 'wall_crash') {
          this.wipeoutRecoveryMode = 'safeX';
          this.triggerImpact('wall_crash', 'wipeout', 'all', 0.15);
          triggeredWipeout = true;
        } else if (outcome.wallImpactKind === 'wall_scrape' && outcome.hitStructureIndex < 0) {
          this.triggerImpact('wall_scrape', 'stumble', 1, 0.6);
        } else if (outcome.landingImpactKind === 'hard_landing_wipeout') {
          this.wipeoutRecoveryMode = 'local';
          this.triggerImpact('hard_landing', 'wipeout', 'all', 0.15);
          triggeredWipeout = true;
        } else if (
          outcome.landingImpactKind === 'hard_landing_stumble' &&
          outcome.hitStructureIndex < 0
        ) {
          this.triggerImpact('hard_landing', 'stumble', 1, 0.58);
        }
      }

      // Relative-relief chasm fall hazard bypasses invulnerability and triggers safeX recovery.
      // Also guard against stalling deep inside a macro-blended chasm bowl (prevents soft-locks!).
      const surf = this.state.surfaceSample;
      const chasmDrop = surf.macroY - curr.posY;
      if (
        !suppressHazards &&
        !triggeredWipeout &&
        surf.inChasmZone &&
        surf.chasmWipeoutDepth > 0 &&
        chasmDrop >= surf.chasmWipeoutDepth * CHASM_TRAP_DEPTH_FRACTION &&
        (curr.speed < 2.5 || curr.walking)
      ) {
        this.chasmTrapTimerSec += dt;
      } else {
        this.chasmTrapTimerSec = 0;
      }

      if (
        !suppressHazards &&
        !triggeredWipeout &&
        surf.inChasmZone &&
        surf.chasmWipeoutDepth > 0 &&
        (chasmDrop >= surf.chasmWipeoutDepth || this.chasmTrapTimerSec >= 1.0)
      ) {
        this.chasmTrapTimerSec = 0;
        this.wipeoutRecoveryMode = 'safeX';
        this.triggerImpact('chasm_fall', 'wipeout', 'all', 0.0);
        triggeredWipeout = true;
      }

      // Off-piste boundary rescue check: triggers helicopter airlift if far off-trail or bogged down off-piste
      if (!suppressHazards && this.state.invulnerableTimerSec <= 0) {
        const rr = this.gameplayTuning.recoveryAndRescue;
        const edgeOvershoot = surf.valid ? Math.abs(surf.x) - surf.halfWidth : 0;
        if (
          !triggeredWipeout &&
          edgeOvershoot > rr.offPisteSoftRescueM &&
          (curr.speed < 4.5 || curr.walking)
        ) {
          this.offPisteTrapTimerSec += dt;
        } else {
          this.offPisteTrapTimerSec = 0;
        }
        if (
          !triggeredWipeout &&
          (edgeOvershoot > rr.offPisteHardRescueM || this.offPisteTrapTimerSec >= rr.offPisteStallDelaySec)
        ) {
          this.offPisteTrapTimerSec = 0;
          this.wipeoutRecoveryMode = 'safeX';
          this.triggerImpact('off_piste', 'wipeout', 'all', 0.08);
          triggeredWipeout = true;
        }
      } else {
        this.offPisteTrapTimerSec = 0;
      }
    } else if (this.state.skierState === 'wipeout') {
      // Solid 3D wipeout tumble through Jolt (3D tangential gravity + tumble friction + solid deflection)
      this.physics.stepWipeout(dt, curr, this.physicsStepCtx);
      if (this.state.airlift.active && this.state.airlift.phase === 'approach') {
        this.stepAirliftApproach(dt, curr);
      }

      this.state.wipeoutTimerSec = Math.max(0, this.state.wipeoutTimerSec - dt);
      if (this.state.wipeoutTimerSec <= 0) {
        this.recoverFromWipeout();
      }
    } else if (this.state.skierState === 'airlift') {
      this.stepAirliftCarry(dt);
    }

    if (
      this.state.skierState !== 'airlift' &&
      this.state.airlift.active &&
      this.state.airlift.phase === 'depart'
    ) {
      this.stepAirliftDepart(dt);
    }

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
    if (!suppressHazards && (this.state.skierState === 'skiing' || this.state.skierState === 'recovering')) {
      this.processSlalomGates(prevX, prevY, prevZ);
      this.checkPresentPickups();
      this.checkDeliveryZones();
      const hitStructure = this.checkSolidStructureCollisions();
      if (!hitStructure && this.state.invulnerableTimerSec <= 0) {
        this.checkObstacleAndCreatureCollisions();
      }
    }

    // 4. Advance 4-slot TrailWindow & prune unchosen forks / old segments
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

    if (this.transitionPhase !== 'closing') {
      if (this.state.gameMode === 'campaign' && activeSeg?.isGoalStage) {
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
          this.chasmTrapTimerSec = 0;
          this.offPisteTrapTimerSec = 0;
          this.resetAirliftState();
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
        if (goalSegId >= 0 && this.lastCommittedGoalSegmentId !== goalSegId) {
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

    if (this.transitionPhase === 'closing') {
      this.transitionElapsedSec += dt;
      const closeP = clamp(
        this.transitionElapsedSec / Math.max(1e-4, this.transitionClosingSec),
        0,
        1,
      );
      if (this.transitionElapsedSec >= this.transitionClosingSec) {
        this.executePendingWorldSwap();
        this.transitionPhase = 'hold';
        this.transitionElapsedSec = 0;
        this.campaignController.setTransitionFrame('hold', 'dawn', 0, 1, 1);
        return;
      }
      const veilOpacity = smootherstep(0.0, 1.0, closeP);
      const cardOpacity = smootherstep(0.6, 1.0, closeP);
      this.campaignController.setTransitionFrame(
        'closing',
        'dusk',
        closeP,
        veilOpacity,
        cardOpacity,
      );
    }

    // 5. Weather transition
    this.updateWeather(dt, activeSeg ?? this.trailWindow.curr);

    // 6. Chase camera with 25m/45m crest elevation look-ahead + helicopter airlift framing
    this.cameraRig.update(
      dt,
      curr,
      this.state.surfaceSample,
      this.surfaceSampler,
      this.state.airlift,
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
    this.debugDrawBuffer.update(
      this.trailWindow,
      this.pools,
      curr,
      this.state.surfaceSample,
    );
    this.syncPushOffState();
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
    if (!this.state) return;
    const startHazard = this.pools.hazards.count;
    const startPresent = this.pools.presents.count;
    const startDelivery = this.pools.deliveryZones.count;

    this.layoutEngine.bakeSegment(segment, this.pools, this.mountainField);

    for (let i = startHazard; i < this.pools.hazards.count; i++) {
      this.hazardGrid.insert(
        i,
        this.pools.hazards.posX[i]!,
        this.pools.hazards.posZ[i]!,
        this.pools.hazards.radius[i]!,
      );
    }
    for (let i = startPresent; i < this.pools.presents.count; i++) {
      this.presentGrid.insert(
        i,
        this.pools.presents.posX[i]!,
        this.pools.presents.posZ[i]!,
        2.8,
      );
    }
    for (let i = startDelivery; i < this.pools.deliveryZones.count; i++) {
      this.deliveryGrid.insert(
        i,
        this.pools.deliveryZones.posX[i]!,
        this.pools.deliveryZones.posZ[i]!,
        Math.max(
          this.pools.deliveryZones.radius[i]!,
          this.pools.deliveryZones.lengthM[i]! * 0.5,
        ),
      );
    }
  }

  private rebuildSpatialGrids(): void {
    this.hazardGrid.clear();
    for (let i = 0; i < this.pools.hazards.count; i++) {
      this.hazardGrid.insert(
        i,
        this.pools.hazards.posX[i]!,
        this.pools.hazards.posZ[i]!,
        this.pools.hazards.radius[i]!,
      );
    }
    this.presentGrid.clear();
    for (let i = 0; i < this.pools.presents.count; i++) {
      if (this.pools.presents.collected[i] !== 0) continue;
      this.presentGrid.insert(
        i,
        this.pools.presents.posX[i]!,
        this.pools.presents.posZ[i]!,
        2.8,
      );
    }
    this.deliveryGrid.clear();
    for (let i = 0; i < this.pools.deliveryZones.count; i++) {
      if (this.pools.deliveryZones.active[i] === 0) continue;
      this.deliveryGrid.insert(
        i,
        this.pools.deliveryZones.posX[i]!,
        this.pools.deliveryZones.posZ[i]!,
        Math.max(
          this.pools.deliveryZones.radius[i]!,
          this.pools.deliveryZones.lengthM[i]! * 0.5,
        ),
      );
    }
  }

  private computeHighSpeedRadiusFactor(): number {
    const h = this.skierDef.handling;
    const highScale = h.highSpeedRadiusScale ?? 1.0;
    if (Math.abs(highScale - 1.0) < 1e-4) return 1.0;
    const startSpd = h.highSpeedRadiusStartMps ?? 28;
    const fullSpd = h.highSpeedRadiusFullMps ?? 44;
    return lerp(1.0, highScale, smoothstep(startSpd, fullSpd, this.state.currSkier.speed));
  }

  private computeEffectivePickupRadiusScale(): number {
    const perkScale =
      this.skierDef.perk?.type === 'pickupMagnet' ? this.skierDef.perk.value : 1.0;
    return (
      this.skierDef.handling.pickupRadiusScale *
      perkScale *
      this.computeHighSpeedRadiusFactor()
    );
  }

  private computeEffectiveDeliveryRadiusScale(): number {
    return this.skierDef.handling.deliveryRadiusScale * this.computeHighSpeedRadiusFactor();
  }

  private checkPresentPickups(): void {
    const queryR = 3.2 * Math.max(1.0, this.computeEffectivePickupRadiusScale());
    this.presentGrid.forEachInRadius(
      this.state.currSkier.posX,
      this.state.currSkier.posZ,
      queryR,
      this.visitPresentPickup,
    );
  }

  private checkDeliveryZones(): void {
    if (this.state.carriedCount <= 0) return;

    const sx = this.state.currSkier.posX;
    const sy = this.state.currSkier.posY;
    const sz = this.state.currSkier.posZ;
    const zones = this.pools.deliveryZones;
    const delScale = this.computeEffectiveDeliveryRadiusScale();

    for (let i = 0; i < zones.count; i++) {
      if (zones.active[i] === 0) continue;
      const zx = zones.posX[i]!;
      const zy = zones.posY[i]!;
      const zz = zones.posZ[i]!;
      const dx = sx - zx;
      const dz = sz - zz;
      const rad = zones.radius[i]! * delScale;
      const halfLen = Math.max(rad, zones.lengthM[i]! * 0.5 * delScale);
      if (dx * dx + dz * dz > (rad + halfLen) * (rad + halfLen)) continue;

      const yaw = zones.yawRad[i]!;
      const fwdX = -Math.sin(yaw);
      const fwdZ = -Math.cos(yaw);
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);
      const localLong = Math.abs(dx * fwdX + dz * fwdZ);
      const localLat = Math.abs(dx * rightX + dz * rightZ);

      if (localLat <= rad && localLong <= halfLen) {
        const defId = zones.defIds[i];
        const def = defId ? getDeliveryZoneDef(defId) : undefined;
        if (!def) continue;

        const maxAccept =
          def.maxAcceptCount === 'all' ? this.state.carriedCount : def.maxAcceptCount;
        const deliverCount = Math.min(this.state.carriedCount, maxAccept);
        if (deliverCount <= 0) continue;

        // Sum exact locked gift points & base whole-second daylight bonuses
        let lockedPointsSum = 0;
        let baseTimeSumSec = 0;
        for (let k = 0; k < deliverCount; k++) {
          const giftIdx = this.state.carriedCount - 1 - k;
          const giftId = this.state.carriedPresentDefIds[giftIdx] || DEFAULT_PRESENT_ID;
          const giftDef = getPresentDef(giftId) ?? PRESENT_COMMON;
          const lockedPts = this.state.carriedPresentPoints[giftIdx] ?? 0;
          const lockedTime = this.state.carriedPresentTimeSec[giftIdx] ?? 0;
          lockedPointsSum += lockedPts > 0 ? lockedPts : giftDef.basePoints;
          baseTimeSumSec += lockedTime > 0 ? lockedTime : giftDef.timeBonusSec;

          this.state.carriedPresentDefIds[giftIdx] = '';
          this.state.carriedPresentPoints[giftIdx] = 0;
          this.state.carriedPresentTimeSec[giftIdx] = 0;
          this.state.carriedPresentGlowing[giftIdx] = 0;

          this.pools.tossedPresents.spawnArc(
            giftId,
            0,
            sx,
            sy + 1.15,
            sz,
            zx + (k - deliverCount * 0.5) * 0.35,
            zy + 0.9,
            zz,
            2.6 + k * 0.15,
            0.46,
            k * 0.045,
          );
        }

        this.state.carriedCount -= deliverCount;
        this.state.deliveredTotal += deliverCount;
        this.recomputePendingTotals();

        const pointsAwarded = lockedPointsSum;
        this.state.score += pointsAwarded;

        const clockBonusPerGift =
          this.skierDef.perk?.type === 'daylightClock'
            ? Math.round(this.skierDef.perk.value)
            : 0;
        let appliedTimeBonus = 0;
        if (this.state.clockEnabled && this.autoTimerEnabled && !this.state.gameOver) {
          appliedTimeBonus = baseTimeSumSec + deliverCount * clockBonusPerGift;
          this.state.timeRemainingSec = Math.min(
            this.state.maxTimeSec,
            this.state.timeRemainingSec + appliedTimeBonus,
          );
        }

        zones.deliveredCount[i] = deliverCount;
        zones.active[i] = 0;
        zones.celebratingTimer[i] = 2.5;

        this.evDelivered.deliveryZoneId = def.id;
        this.evDelivered.countDelivered = deliverCount;
        this.evDelivered.pointsAwarded = pointsAwarded;
        this.evDelivered.totalScore = this.state.score;
        this.evDelivered.timeBonusSec = appliedTimeBonus;
        this.evDelivered.worldX = zx;
        this.evDelivered.worldY = zy;
        this.evDelivered.worldZ = zz;
        this.eventBus.emit('PRESENT_DELIVERED', this.evDelivered);
        return;
      }
    }
  }

  private findOverlappingStructure(
    wx: number,
    wy: number,
    wz: number,
    extraRadius: number,
  ): number {
    const structures = this.pools.structures;
    const skierHeight = this.skierDef.stats.skierHeight;
    for (let i = 0; i < structures.count; i++) {
      const sx = structures.posX[i]!;
      const sy = structures.posY[i]!;
      const sz = structures.posZ[i]!;
      const maxR = structures.boundingRadius[i]! + extraRadius;
      const dx = wx - sx;
      const dz = wz - sz;
      if (dx * dx + dz * dz > maxR * maxR) continue;

      const height = structures.height[i]!;
      const skirt = structures.skirtDepth[i]!;
      if (wy > sy + height + 0.1 || wy + skierHeight < sy - skirt) continue;

      const yaw = structures.yawRad[i]!;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const localX = dx * cosY - dz * sinY;
      const localZ = dx * sinY + dz * cosY;
      const hw = structures.halfWidth[i]!;
      const hd = structures.halfDepth[i]!;
      const cx = clamp(localX, -hw, hw);
      const cz = clamp(localZ, -hd, hd);
      const rx = localX - cx;
      const rz = localZ - cz;
      if (rx * rx + rz * rz <= extraRadius * extraRadius) {
        return i;
      }
    }
    return -1;
  }

  private checkSolidStructureCollisions(): boolean {
    const curr = this.state.currSkier;
    // Solid Landmark Structures (buildings: swept Jolt contact + OBB overlap fallback; never disabled)
    const structures = this.pools.structures;
    let hitStructIdx = this.stepOutcomeScratch.hitStructureIndex;
    if (hitStructIdx < 0 || hitStructIdx >= structures.count) {
      hitStructIdx = this.findOverlappingStructure(
        curr.posX,
        curr.posY,
        curr.posZ,
        this.skierDef.stats.collisionRadius,
      );
    }
    if (hitStructIdx >= 0) {
      const defId = structures.defIds[hitStructIdx] || 'building';
      const effect = structures.lethalFlags[hitStructIdx] !== 0 ? 'wipeout' : 'stumble';
      const rawDropped = structures.presentsDropped[hitStructIdx];
      const dropped: number | 'all' =
        rawDropped === undefined || rawDropped === STRUCTURE_DROPS_ALL ? 'all' : rawDropped;
      const retain = structures.speedRetention[hitStructIdx] ?? 0;
      this.wipeoutRecoveryMode = 'safeX';
      this.triggerImpact(defId, effect, dropped, retain);
      return true;
    }
    return false;
  }

  private checkObstacleAndCreatureCollisions(): void {
    const curr = this.state.currSkier;

    // 1. Prefer swept Jolt CharacterVirtual hazard contact (anti-tunneling at 36 m/s),
    // falling back to SpatialGrid overlap for direct test teleports
    this.hitHazardIndex = -1;
    const sweptHazIdx = this.stepOutcomeScratch.hitHazardIndex;
    if (
      sweptHazIdx >= 0 &&
      sweptHazIdx < this.pools.hazards.count &&
      this.pools.hazards.triggered[sweptHazIdx] === 0
    ) {
      this.hitHazardIndex = sweptHazIdx;
    } else {
      this.hazardGrid.forEachInRadius(
        curr.posX,
        curr.posZ,
        this.skierDef.stats.collisionRadius + 2.5,
        this.visitHazardCollision,
      );
    }

    if (this.hitHazardIndex >= 0) {
      const idx = this.hitHazardIndex;
      const defId = this.pools.hazards.defIds[idx];
      const def = defId ? getHazardDef(defId) : undefined;
      this.pools.hazards.triggered[idx] = 1;
      if (def) {
        this.wipeoutRecoveryMode = 'local';
        this.triggerImpact(
          def.id,
          def.impact.effect === 'stumble' ? 'stumble' : 'wipeout',
          def.impact.presentsDropped,
          def.impact.speedRetention,
        );
        return;
      }
    }

    // 2. World-space Patrolling Creatures (swept Jolt contact + overlap fallback)
    const creatures = this.pools.creatures;
    const sweptCrIdx = this.stepOutcomeScratch.hitCreatureIndex;
    if (sweptCrIdx >= 0 && sweptCrIdx < creatures.count) {
      const defId = creatures.defIds[sweptCrIdx];
      const def = defId ? getCreatureDef(defId) : undefined;
      if (def) {
        this.wipeoutRecoveryMode = 'local';
        this.triggerImpact(
          def.id,
          def.impact.effect === 'stumble' ? 'stumble' : 'wipeout',
          def.impact.presentsDropped,
          def.impact.speedRetention,
        );
        return;
      }
    }
    for (let i = 0; i < creatures.count; i++) {
      const cx = creatures.posX[i]!;
      const cz = creatures.posZ[i]!;
      const cr = creatures.radius[i]!;
      const ch = creatures.height[i]!;
      const dx = curr.posX - cx;
      const dz = curr.posZ - cz;
      const combinedR = this.skierDef.stats.collisionRadius + cr;

      if (dx * dx + dz * dz <= combinedR * combinedR) {
        const clearance = curr.posY - Math.max(creatures.groundY[i]!, this.state.surfaceSample.groundY);
        if (clearance <= ch) {
          const defId = creatures.defIds[i];
          const def = defId ? getCreatureDef(defId) : undefined;
          if (def) {
            this.wipeoutRecoveryMode = 'local';
            this.triggerImpact(
              def.id,
              def.impact.effect === 'stumble' ? 'stumble' : 'wipeout',
              def.impact.presentsDropped,
              def.impact.speedRetention,
            );
            return;
          }
        }
      }
    }
  }

  private triggerImpact(
    hazardId: string,
    effect: 'wipeout' | 'stumble',
    presentsDropped: number | 'all',
    speedRetention: number,
  ): void {
    const curr = this.state.currSkier;
    const hasStumbleGuard = this.skierDef.perk?.type === 'stumbleGuard';
    const guardVal = hasStumbleGuard ? Math.round(this.skierDef.perk!.value) : 0;
    const dropCount =
      effect === 'wipeout' || presentsDropped === 'all'
        ? this.state.carriedCount
        : Math.min(
            this.state.carriedCount,
            hasStumbleGuard ? Math.max(0, presentsDropped - guardVal) : presentsDropped,
          );
    const effectiveRetention =
      hasStumbleGuard && effect === 'stumble'
        ? speedRetention + (0.94 - speedRetention) * 0.45
        : speedRetention;

    for (let k = 0; k < dropCount; k++) {
      const giftIdx = --this.state.carriedCount;
      const giftId = this.state.carriedPresentDefIds[giftIdx] || DEFAULT_PRESENT_ID;
      this.state.carriedPresentDefIds[giftIdx] = '';
      this.state.carriedPresentPoints[giftIdx] = 0;
      this.state.carriedPresentTimeSec[giftIdx] = 0;
      this.state.carriedPresentGlowing[giftIdx] = 0;
      const angle = this.scatterRng.nextRange(0, Math.PI * 2);
      const dist = this.scatterRng.nextRange(2.8, 6.2);
      this.pools.tossedPresents.spawnArc(
        giftId,
        1,
        curr.posX,
        curr.posY + 1.05,
        curr.posZ,
        curr.posX + Math.cos(angle) * dist,
        curr.groundY + 0.35,
        curr.posZ + Math.sin(angle) * dist,
        2.45,
        0.92,
        0,
      );
    }
    if (dropCount > 0) {
      this.recomputePendingTotals();
    }

    // Scale ALL THREE 3D velocity components together (#23 M2: prevents unscaled velY slams after stumble)
    curr.velX *= effectiveRetention;
    curr.velY *= effectiveRetention;
    curr.velZ *= effectiveRetention;
    curr.speed = Math.hypot(curr.velX, curr.velY, curr.velZ);
    this.contactSolver.teleportCharacter(
      curr.posX,
      curr.posY,
      curr.posZ,
      curr.velX,
      curr.velY,
      curr.velZ,
    );

    if (effect === 'stumble') {
      this.state.invulnerableTimerSec = this.gameplayTuning.recoveryAndRescue.stumbleInvulnerableSec;
      this.evWipeout.hazardId = hazardId;
      this.evWipeout.effect = 'stumble';
      this.evWipeout.presentsDropped = dropCount;
      this.evWipeout.worldX = curr.posX;
      this.evWipeout.worldY = curr.posY;
      this.evWipeout.worldZ = curr.posZ;
      this.evWipeout.recoverySec = 0;
      this.eventBus.emit('PLAYER_WIPEOUT', this.evWipeout);
      return;
    }

    // Full cartoon wipeout (local tumble or off-trail helicopter rescue tumble)
    curr.tuckAmount = 0;
    this.state.skierState = 'wipeout';
    const rr = this.gameplayTuning.recoveryAndRescue;
    const isAirliftRescue = this.wipeoutRecoveryMode === 'safeX';
    const baseWipeoutDurationSec = isAirliftRescue
      ? rr.airliftTumbleSec
      : this.skierDef.stats.wipeoutRecoverySec;
    this.state.wipeoutDurationSec = hasStumbleGuard
      ? baseWipeoutDurationSec * rr.stumbleGuardWipeoutRecoveryScale
      : baseWipeoutDurationSec;
    this.state.wipeoutTimerSec = this.state.wipeoutDurationSec;

    if (isAirliftRescue) {
      this.beginAirliftApproach(curr);
    }

    if (this.state.gameMode === 'scoreAttack') {
      this.state.livesRemaining = Math.max(0, this.state.livesRemaining - 1);
      if (this.state.livesRemaining === 0) {
        this.state.gameOver = true;
      }
    }

    this.evWipeout.hazardId = hazardId;
    this.evWipeout.effect = 'wipeout';
    this.evWipeout.presentsDropped = dropCount;
    this.evWipeout.worldX = curr.posX;
    this.evWipeout.worldY = curr.posY;
    this.evWipeout.worldZ = curr.posZ;
    this.evWipeout.recoverySec = this.state.wipeoutDurationSec;
    this.eventBus.emit('PLAYER_WIPEOUT', this.evWipeout);
  }

  private selectNearestForkBumper(wx: number, wz: number): SpineForkMeta | null {
    const currSeg = this.trailWindow.curr;
    const prevSeg = this.trailWindow.prev;
    const currFork = currSeg.fork;
    const prevFork = prevSeg?.fork ?? null;
    let best: SpineForkMeta | null = currFork.hasFork ? currFork : null;
    let bestDistSq = best
      ? (wx - best.seamWorldX) * (wx - best.seamWorldX) +
        (wz - best.seamWorldZ) * (wz - best.seamWorldZ)
      : Infinity;

    if (prevFork && prevFork.hasFork) {
      const dSq =
        (wx - prevFork.seamWorldX) * (wx - prevFork.seamWorldX) +
        (wz - prevFork.seamWorldZ) * (wz - prevFork.seamWorldZ);
      if (dSq < bestDistSq) {
        best = prevFork;
        bestDistSq = dSq;
      }
    }

    const checkGoalSegment = (
      seg: {
        readonly isGoalStage: boolean;
        readonly length: number;
        sampleSpineFrame(s: number, out: SpineFrameOut): void;
      } | null,
    ): void => {
      if (!seg || !seg.isGoalStage) return;
      seg.sampleSpineFrame(seg.length, this.recoverFrameScratch);
      const endPose = this.recoverFrameScratch;
      for (let sign = -1; sign <= 1; sign += 2) {
        const bx = endPose.posX + sign * GOAL_LANE_BOUNDARY_X * endPose.rightX;
        const by = endPose.posY + sign * GOAL_LANE_BOUNDARY_X * endPose.rightY;
        const bz = endPose.posZ + sign * GOAL_LANE_BOUNDARY_X * endPose.rightZ;
        const dSq = (wx - bx) * (wx - bx) + (wz - bz) * (wz - bz);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          this.goalBumperScratch.seamWorldX = bx;
          this.goalBumperScratch.seamWorldY = by;
          this.goalBumperScratch.seamWorldZ = bz;
          this.goalBumperScratch.seamYawRad = endPose.yawRad;
          best = this.goalBumperScratch;
        }
      }
    };

    checkGoalSegment(currSeg);
    checkGoalSegment(prevSeg);
    return best;
  }

  private nudgeClearOfNearbyHazards(curr: { posX: number; posZ: number }): void {
    for (let pass = 0; pass < 2; pass++) {
      this.hazardGrid.forEachInRadius(
        curr.posX,
        curr.posZ,
        3.8,
        this.visitHazardRecoveryPush,
      );
    }
  }

  private activateGoldenGlow(
    source: 'slalom_gate',
    worldX: number,
    worldY: number,
    worldZ: number,
  ): void {
    const durationSec = this.gameplayTuning.goldenGlow.durationSec;
    this.state.goldenGlowRemainingSec = durationSec;
    this.evGoldenGlow.source = source;
    this.evGoldenGlow.durationSec = durationSec;
    this.evGoldenGlow.worldX = worldX;
    this.evGoldenGlow.worldY = worldY;
    this.evGoldenGlow.worldZ = worldZ;
    this.eventBus.emit('GOLDEN_GLOW_ACTIVATED', this.evGoldenGlow);
  }

  private processSlalomGates(prevX: number, _prevY: number, prevZ: number): void {
    const gates = this.pools.slalomGates;
    const curr = this.state.currSkier;
    const sx = curr.posX;
    const sy = curr.posY;
    const sz = curr.posZ;
    for (let i = 0; i < gates.count; i++) {
      if (gates.passed[i] !== 0) continue;
      const gx = gates.posX[i]!;
      const gy = gates.posY[i]!;
      const gz = gates.posZ[i]!;
      const halfW = gates.halfWidth[i]!;
      const maxR = halfW + 6.0;
      const cdx = sx - gx;
      const cdz = sz - gz;
      if (cdx * cdx + cdz * cdz > maxR * maxR) continue;
      if (Math.abs(sy - gy) > 7.5) continue;

      const yaw = gates.yawRad[i]!;
      const fwdX = -Math.sin(yaw);
      const fwdZ = -Math.cos(yaw);
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);

      const prevLong = (prevX - gx) * fwdX + (prevZ - gz) * fwdZ;
      const currLong = cdx * fwdX + cdz * fwdZ;
      if (prevLong <= 0.25 && currLong >= 0 && currLong > prevLong) {
        const t = clamp(-prevLong / Math.max(1e-4, currLong - prevLong), 0, 1);
        const prevLat = (prevX - gx) * rightX + (prevZ - gz) * rightZ;
        const currLat = cdx * rightX + cdz * rightZ;
        const crossLat = lerp(prevLat, currLat, t);
        if (Math.abs(crossLat) <= halfW + 0.55) {
          gates.passed[i] = 1;
          this.activateGoldenGlow('slalom_gate', gx, gy, gz);
        }
      }
    }
  }

  private recomputePendingTotals(): void {
    let pts = 0;
    let timeSec = 0;
    for (let i = 0; i < this.state.carriedCount; i++) {
      const p = this.state.carriedPresentPoints[i] ?? 0;
      const t = this.state.carriedPresentTimeSec[i] ?? 0;
      if (p > 0 || t > 0) {
        pts += p;
        timeSec += t;
      } else {
        const def = getPresentDef(this.state.carriedPresentDefIds[i] || DEFAULT_PRESENT_ID) ?? PRESENT_COMMON;
        pts += def.basePoints;
        timeSec += def.timeBonusSec;
      }
    }
    this.state.pendingDeliveryPoints = pts;
    this.state.pendingDeliveryTimeSec = timeSec;
  }

  private resetAirliftState(): void {
    const a = this.state.airlift;
    a.active = false;
    a.phase = 'none';
    a.progress = 0;
    a.phaseProgress = 0;
    a.startX = 0;
    a.startY = 0;
    a.startZ = 0;
    a.targetX = 0;
    a.targetY = 0;
    a.targetZ = 0;
    a.heliX = 0;
    a.heliY = 0;
    a.heliZ = 0;
    a.heliYawRad = 0;
    a.heliPitchRad = 0;
    a.heliBankRad = 0;
    a.cableLengthM = 0;
    a.flareActive = false;
  }

  private beginAirliftApproach(curr: MutableSkierPose): void {
    const surf = this.state.surfaceSample;
    const rightX = Math.cos(curr.headingRad);
    const rightZ = -Math.sin(curr.headingRad);
    const fwdX = surf.valid ? surf.tangentX : -Math.sin(curr.headingRad);
    const fwdZ = surf.valid ? surf.tangentZ : -Math.cos(curr.headingRad);
    const side = surf.x >= 0 ? 1 : -1;

    this.airliftApproachStartX = curr.posX + rightX * side * 18 - fwdX * 14;
    this.airliftApproachStartY = curr.posY + 24;
    this.airliftApproachStartZ = curr.posZ + rightZ * side * 18 - fwdZ * 14;

    const a = this.state.airlift;
    a.active = true;
    a.phase = 'approach';
    a.progress = 0;
    a.phaseProgress = 0;
    a.startX = curr.posX;
    a.startY = curr.posY;
    a.startZ = curr.posZ;
    a.targetX = curr.posX;
    a.targetY = curr.posY;
    a.targetZ = curr.posZ;
    a.heliX = this.airliftApproachStartX;
    a.heliY = this.airliftApproachStartY;
    a.heliZ = this.airliftApproachStartZ;
    a.heliYawRad = Math.atan2(-(curr.posX - a.heliX), -(curr.posZ - a.heliZ));
    a.heliPitchRad = -0.22;
    a.heliBankRad = 0.16 * -side;
    a.cableLengthM = 0;
    a.flareActive = true;
  }

  private stepAirliftApproach(dt: number, curr: MutableSkierPose): void {
    const a = this.state.airlift;
    const dur = Math.max(0.1, this.state.wipeoutDurationSec);
    const u = clamp(1 - this.state.wipeoutTimerSec / dur, 0, 1);
    const s = smootherstep(0, 1, u);

    a.startX = curr.posX;
    a.startY = curr.posY;
    a.startZ = curr.posZ;
    a.phase = 'approach';
    a.progress = 0;
    a.phaseProgress = u;
    a.heliX = lerp(this.airliftApproachStartX, curr.posX, s);
    a.heliY = lerp(this.airliftApproachStartY, curr.posY + AIRLIFT_HELI_OFFSET_Y_M + 2.5, s);
    a.heliZ = lerp(this.airliftApproachStartZ, curr.posZ, s);

    const dirX = curr.posX - a.heliX;
    const dirZ = curr.posZ - a.heliZ;
    if (dirX * dirX + dirZ * dirZ > 0.25) {
      const targetYaw = Math.atan2(-dirX, -dirZ);
      a.heliYawRad = lerpAngle(a.heliYawRad, targetYaw, clamp(dt * 6, 0, 1));
    }
    a.heliPitchRad = lerp(-0.24, 0.04, s);
    a.heliBankRad = lerp(a.heliBankRad, 0, clamp(dt * 5, 0, 1));
    a.cableLengthM = lerp(0, AIRLIFT_HELI_OFFSET_Y_M * 0.75, smoothstep(0.55, 1, u));
    a.flareActive = true;
  }

  private pushOutOfNearbyStructures(
    x: number,
    z: number,
    clearanceM: number,
    out: { x: number; z: number },
  ): void {
    let curX = x;
    let curZ = z;
    const structures = this.pools.structures;
    for (let i = 0; i < structures.count; i++) {
      const sx = structures.posX[i]!;
      const sz = structures.posZ[i]!;
      const maxR = structures.boundingRadius[i]! + clearanceM + 1.0;
      const dx = curX - sx;
      const dz = curZ - sz;
      if (dx * dx + dz * dz > maxR * maxR) continue;

      const yaw = structures.yawRad[i]!;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const lx = dx * cosY - dz * sinY;
      const lz = dx * sinY + dz * cosY;
      const limX = structures.halfWidth[i]! + clearanceM;
      const limZ = structures.halfDepth[i]! + clearanceM;
      if (Math.abs(lx) < limX && Math.abs(lz) < limZ) {
        const penX = limX - Math.abs(lx);
        const penZ = limZ - Math.abs(lz);
        let nextLX = lx;
        let nextLZ = lz;
        if (penX <= penZ) {
          nextLX = lx >= 0 ? limX : -limX;
        } else {
          nextLZ = lz >= 0 ? limZ : -limZ;
        }
        curX = sx + nextLX * cosY + nextLZ * sinY;
        curZ = sz - nextLX * sinY + nextLZ * cosY;
      }
    }
    out.x = curX;
    out.z = curZ;
  }

  private startAirliftCarry(
    targetX: number,
    targetY: number,
    targetZ: number,
    targetSegmentId: number,
    targetS: number,
  ): void {
    const curr = this.state.currSkier;
    const a = this.state.airlift;
    this.state.skierState = 'airlift';
    this.state.wipeoutTimerSec = 0;
    this.airliftPhaseTimerSec = 0;
    this.airliftTargetSegmentId = targetSegmentId;
    this.airliftTargetS = targetS;

    a.active = true;
    a.phase = 'hoist';
    a.progress = 0;
    a.phaseProgress = 0;
    a.startX = curr.posX;
    a.startY = curr.posY;
    a.startZ = curr.posZ;
    a.targetX = targetX;
    a.targetY = targetY;
    a.targetZ = targetZ;
    if (a.heliY < curr.posY + 2.0) {
      a.heliX = curr.posX;
      a.heliY = curr.posY + AIRLIFT_HELI_OFFSET_Y_M + 1.5;
      a.heliZ = curr.posZ;
    }
    a.cableLengthM = Math.max(1.5, a.heliY - (curr.posY + 1.1));
    a.flareActive = true;

    curr.grounded = false;
    curr.walking = false;
    curr.braking = false;
    curr.brakeAmount = 0;
    curr.tuckAmount = 0;
    curr.velX = 0;
    curr.velY = 0;
    curr.velZ = 0;
    curr.speed = 0;
    this.physics.reset();
  }

  private stepAirliftCarry(dt: number): void {
    const curr = this.state.currSkier;
    const a = this.state.airlift;
    const rr = this.gameplayTuning.recoveryAndRescue;
    const hoistSec = rr.airliftHoistSec;
    const transitSec = rr.airliftTransitSec;
    const dropoffSec = rr.airliftDropoffSec;
    const carryTotalSec = hoistSec + transitSec + dropoffSec;

    this.airliftPhaseTimerSec += dt;
    const t = this.airliftPhaseTimerSec;
    const cruiseY = Math.max(a.startY, a.targetY) + AIRLIFT_CRUISE_CLEARANCE_M;
    const hoistEnd = hoistSec;
    const transitEnd = hoistEnd + transitSec;

    let nx = a.startX;
    let ny = a.startY;
    let nz = a.startZ;
    let targetHeliPitch = 0;
    let targetHeliBank = 0;
    let cableM = AIRLIFT_HELI_OFFSET_Y_M;

    if (t < hoistEnd) {
      const u = clamp(t / hoistSec, 0, 1);
      const s = smootherstep(0, 1, u);
      a.phase = 'hoist';
      a.phaseProgress = u;
      nx = a.startX;
      ny = lerp(a.startY, cruiseY, s);
      nz = a.startZ;
      targetHeliPitch = -0.04;
      targetHeliBank = 0;
      cableM = lerp(AIRLIFT_HELI_OFFSET_Y_M + 1.0, AIRLIFT_HELI_OFFSET_Y_M, s);
      a.flareActive = true;
    } else if (t < transitEnd) {
      const u = clamp((t - hoistEnd) / transitSec, 0, 1);
      const s = smootherstep(0, 1, u);
      a.phase = 'transit';
      a.phaseProgress = u;
      const rawX = lerp(a.startX, a.targetX, s);
      const rawZ = lerp(a.startZ, a.targetZ, s);
      this.pushOutOfNearbyStructures(
        rawX,
        rawZ,
        this.skierDef.stats.collisionRadius + 0.5,
        this.structurePushScratch,
      );
      nx = this.structurePushScratch.x;
      nz = this.structurePushScratch.z;
      ny = cruiseY + Math.sin(u * Math.PI) * 1.4;
      targetHeliPitch = -0.22 * Math.sin(u * Math.PI);
      const dirX = a.targetX - a.startX;
      const dirZ = a.targetZ - a.startZ;
      if (dirX * dirX + dirZ * dirZ > 1.0) {
        const flyYaw = Math.atan2(-dirX, -dirZ);
        a.heliYawRad = lerpAngle(a.heliYawRad, flyYaw, clamp(dt * 8, 0, 1));
      }
      targetHeliBank = clamp((a.startX - a.targetX) * 0.015, -0.28, 0.28) * Math.sin(u * Math.PI);
      cableM = AIRLIFT_HELI_OFFSET_Y_M;
      a.flareActive = false;
    } else {
      const u = clamp((t - transitEnd) / dropoffSec, 0, 1);
      const s = smootherstep(0, 1, u);
      a.phase = 'dropoff';
      a.phaseProgress = u;
      nx = a.targetX;
      nz = a.targetZ;
      ny = lerp(cruiseY, a.targetY, s);
      targetHeliPitch = 0.06;
      targetHeliBank = 0;
      cableM = lerp(AIRLIFT_HELI_OFFSET_Y_M, AIRLIFT_HELI_OFFSET_Y_M + 1.2, s);
      a.flareActive = false;
    }

    a.progress = clamp(t / carryTotalSec, 0, 1);
    a.heliX = nx;
    a.heliZ = nz;
    a.heliY = ny + cableM + 0.9;
    a.heliPitchRad = lerp(a.heliPitchRad, targetHeliPitch, clamp(dt * 8, 0, 1));
    a.heliBankRad = lerp(a.heliBankRad, targetHeliBank, clamp(dt * 8, 0, 1));
    a.cableLengthM = cableM;

    curr.posX = nx;
    curr.posY = ny;
    curr.posZ = nz;
    curr.velX = 0;
    curr.velY = 0;
    curr.velZ = 0;
    curr.speed = 0;
    curr.grounded = false;
    curr.walking = false;
    curr.braking = false;
    curr.brakeAmount = 0;
    curr.tuckAmount = 0;

    this.surfaceSampler.sampleSurface(
      curr.posX,
      curr.posZ,
      this.airliftTargetSegmentId >= 0 ? this.airliftTargetSegmentId : this.trailWindow.curr.id,
      this.airliftTargetS,
      this.state.surfaceSample,
    );
    curr.groundY = this.state.surfaceSample.groundY;
    curr.normalX = this.state.surfaceSample.normalX;
    curr.normalY = this.state.surfaceSample.normalY;
    curr.normalZ = this.state.surfaceSample.normalZ;

    const downhillYaw = Math.atan2(
      -this.state.surfaceSample.tangentX,
      -this.state.surfaceSample.tangentZ,
    );
    curr.headingRad = lerpAngle(curr.headingRad, downhillYaw, clamp(dt * 6, 0, 1));
    curr.carveAngleRad = 0;
    curr.pitchRad = 0;

    this.contactSolver.teleportCharacter(curr.posX, curr.posY, curr.posZ, 0, 0, 0);

    if (this.airliftPhaseTimerSec >= carryTotalSec) {
      this.finishAirlift();
    }
  }

  private finishAirlift(): void {
    const curr = this.state.currSkier;
    const a = this.state.airlift;

    this.surfaceSampler.sampleSurface(
      a.targetX,
      a.targetZ,
      this.airliftTargetSegmentId >= 0 ? this.airliftTargetSegmentId : this.trailWindow.curr.id,
      this.airliftTargetS,
      this.state.surfaceSample,
    );

    curr.posX = a.targetX;
    curr.posZ = a.targetZ;
    curr.posY = this.state.surfaceSample.groundY;
    curr.groundY = this.state.surfaceSample.groundY;
    curr.normalX = this.state.surfaceSample.normalX;
    curr.normalY = this.state.surfaceSample.normalY;
    curr.normalZ = this.state.surfaceSample.normalZ;
    curr.headingRad = Math.atan2(
      -this.state.surfaceSample.tangentX,
      -this.state.surfaceSample.tangentZ,
    );
    const recoverSpeed = this.gameplayTuning.recoveryAndRescue.airliftRecoverSpeedMps;
    curr.velX = this.state.surfaceSample.tangentX * recoverSpeed;
    curr.velY = this.state.surfaceSample.tangentY * recoverSpeed;
    curr.velZ = this.state.surfaceSample.tangentZ * recoverSpeed;
    curr.speed = recoverSpeed;
    curr.carveAngleRad = 0;
    curr.pitchRad = Math.asin(clamp(this.state.surfaceSample.tangentY, -0.9, 0.9));
    curr.grounded = true;
    curr.braking = false;
    curr.brakeAmount = 0;
    curr.tuckAmount = 0;
    curr.walking = false;
    curr.walkPhaseRad = 0;

    this.physics.reset();
    this.contactSolver.syncWorld(
      curr.posX,
      curr.posY,
      curr.posZ,
      1 / 60,
      this.mountainField,
      this.pools,
      this.selectNearestForkBumper(curr.posX, curr.posZ),
      false,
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
    this.wipeoutRecoveryMode = 'local';

    this.state.skierState = 'skiing';
    this.state.wipeoutTimerSec = 0;
    this.state.invulnerableDurationSec = this.skierDef.stats.invulnerableSec;
    this.state.invulnerableTimerSec = this.state.invulnerableDurationSec;

    // Transition helicopter into graceful banked climb-out while player is free to ski
    this.airliftPhaseTimerSec = 0;
    this.airliftDepartOriginX = a.heliX;
    this.airliftDepartOriginY = a.heliY;
    this.airliftDepartOriginZ = a.heliZ;
    a.active = true;
    a.phase = 'depart';
    a.progress = 1;
    a.phaseProgress = 0;
    a.cableLengthM = 0;
    a.flareActive = false;

    this.evRecovered.worldX = curr.posX;
    this.evRecovered.worldY = curr.posY;
    this.evRecovered.worldZ = curr.posZ;
    this.evRecovered.invulnerableSec = this.state.invulnerableTimerSec;
    this.eventBus.emit('PLAYER_RECOVERED', this.evRecovered);
  }

  private stepAirliftDepart(dt: number): void {
    const a = this.state.airlift;
    this.airliftPhaseTimerSec += dt;
    const u = clamp(this.airliftPhaseTimerSec / AIRLIFT_DEPART_SEC, 0, 1);
    const s = smootherstep(0, 1, u);

    const side = this.state.surfaceSample.x >= 0 ? -1 : 1;
    const fwdX = -Math.sin(this.state.currSkier.headingRad);
    const fwdZ = -Math.cos(this.state.currSkier.headingRad);
    const rightX = Math.cos(this.state.currSkier.headingRad);
    const rightZ = -Math.sin(this.state.currSkier.headingRad);

    a.phaseProgress = u;
    a.heliX = this.airliftDepartOriginX + (fwdX * 36 + rightX * side * 32) * s;
    a.heliY = this.airliftDepartOriginY + 26 * s;
    a.heliZ = this.airliftDepartOriginZ + (fwdZ * 36 + rightZ * side * 32) * s;
    a.heliPitchRad = -0.26 * s;
    a.heliBankRad = side * 0.34 * s;
    const targetYaw = Math.atan2(-(fwdX + rightX * side), -(fwdZ + rightZ * side));
    a.heliYawRad = lerpAngle(a.heliYawRad, targetYaw, clamp(dt * 6, 0, 1));
    a.cableLengthM = 0;
    a.flareActive = false;

    if (this.airliftPhaseTimerSec >= AIRLIFT_DEPART_SEC) {
      this.resetAirliftState();
    }
  }

  private recoverFromWipeout(): void {
    this.chasmTrapTimerSec = 0;
    this.offPisteTrapTimerSec = 0;
    const curr = this.state.currSkier;
    const oldX = curr.posX;
    const oldY = curr.posY;
    const oldZ = curr.posZ;
    const surface = this.state.surfaceSample;

    const nearStructure =
      this.findOverlappingStructure(
        curr.posX,
        curr.posY,
        curr.posZ,
        this.skierDef.stats.collisionRadius + 1.2,
      ) >= 0;

    const forceSafeX =
      this.wipeoutRecoveryMode === 'safeX' ||
      surface.inChasmZone ||
      surface.normalY < 0.72 ||
      nearStructure;

    if (!forceSafeX) {
      this.nudgeClearOfNearbyHazards(curr);
      this.surfaceSampler.sampleSurface(
        curr.posX,
        curr.posZ,
        surface.segmentId,
        surface.s,
        this.state.surfaceSample,
      );
      curr.posY = this.state.surfaceSample.groundY;
    }

    const postLocalNearStructure =
      !forceSafeX &&
      this.findOverlappingStructure(
        curr.posX,
        curr.posY,
        curr.posZ,
        this.skierDef.stats.collisionRadius + 1.0,
      ) >= 0;

    const farOffPiste =
      this.state.surfaceSample.valid &&
      Math.abs(this.state.surfaceSample.x) >
        this.state.surfaceSample.halfWidth + this.gameplayTuning.recoveryAndRescue.wipeoutOffPisteRescueM;

    if (
      forceSafeX ||
      this.state.surfaceSample.inChasmZone ||
      this.state.surfaceSample.normalY < 0.72 ||
      postLocalNearStructure ||
      farOffPiste
    ) {
      let seg = this.trailWindow.getActiveSegmentById(surface.segmentId);
      if (!seg || seg.id === this.trailWindow.prev?.id) {
        seg = this.trailWindow.curr;
      }
      const targetS =
        seg.id === surface.segmentId ? clamp(surface.s + 6, 0, Math.max(0, seg.length - 8)) : 8;
      const safeX = seg.sampleSafeX(targetS);
      seg.sampleSpineFrame(targetS, this.recoverFrameScratch);
      const wx = this.recoverFrameScratch.posX + safeX * this.recoverFrameScratch.rightX;
      const wz = this.recoverFrameScratch.posZ + safeX * this.recoverFrameScratch.rightZ;

      this.surfaceSampler.sampleSurface(wx, wz, seg.id, targetS, this.state.surfaceSample);
      const wy = this.state.surfaceSample.groundY;
      this.startAirliftCarry(wx, wy, wz, seg.id, targetS);
      return;
    }

    curr.groundY = this.state.surfaceSample.groundY;
    curr.normalX = this.state.surfaceSample.normalX;
    curr.normalY = this.state.surfaceSample.normalY;
    curr.normalZ = this.state.surfaceSample.normalZ;
    curr.headingRad = Math.atan2(
      -this.state.surfaceSample.tangentX,
      -this.state.surfaceSample.tangentZ,
    );
    const recoverSpeed = this.gameplayTuning.recoveryAndRescue.localRecoverSpeedMps;
    curr.velX = this.state.surfaceSample.tangentX * recoverSpeed;
    curr.velY = this.state.surfaceSample.tangentY * recoverSpeed;
    curr.velZ = this.state.surfaceSample.tangentZ * recoverSpeed;
    curr.speed = recoverSpeed;
    curr.carveAngleRad = 0;
    curr.pitchRad = Math.asin(clamp(this.state.surfaceSample.tangentY, -0.9, 0.9));
    curr.grounded = true;
    curr.braking = false;
    curr.brakeAmount = 0;
    curr.tuckAmount = 0;
    curr.walking = false;
    curr.walkPhaseRad = 0;
    this.physics.reset();
    this.contactSolver.syncWorld(
      curr.posX,
      curr.posY,
      curr.posZ,
      1 / 60,
      this.mountainField,
      this.pools,
      this.selectNearestForkBumper(curr.posX, curr.posZ),
      false,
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
    this.wipeoutRecoveryMode = 'local';

    this.state.skierState = 'skiing';
    this.state.wipeoutTimerSec = 0;
    this.state.invulnerableDurationSec = this.skierDef.stats.invulnerableSec;
    this.state.invulnerableTimerSec = this.state.invulnerableDurationSec;

    const jumpDist = Math.hypot(curr.posX - oldX, curr.posY - oldY, curr.posZ - oldZ);
    if (jumpDist > 18) {
      copySkierPose(curr, this.state.prevSkier);
      this.cameraRig.reset(curr, this.state.surfaceSample, this.surfaceSampler);
    }

    this.evRecovered.worldX = curr.posX;
    this.evRecovered.worldY = curr.posY;
    this.evRecovered.worldZ = curr.posZ;
    this.evRecovered.invulnerableSec = this.state.invulnerableTimerSec;
    this.eventBus.emit('PLAYER_RECOVERED', this.evRecovered);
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

    if (this.state.airlift.active) {
      const a = this.state.airlift;
      a.startX -= dx;
      a.startY -= dy;
      a.startZ -= dz;
      a.targetX -= dx;
      a.targetY -= dy;
      a.targetZ -= dz;
      a.heliX -= dx;
      a.heliY -= dy;
      a.heliZ -= dz;
      this.airliftApproachStartX -= dx;
      this.airliftApproachStartY -= dy;
      this.airliftApproachStartZ -= dz;
      this.airliftDepartOriginX -= dx;
      this.airliftDepartOriginY -= dy;
      this.airliftDepartOriginZ -= dz;
    }

    this.trailWindow.rebaseOrigin(dx, dy, dz);
    this.pools.shiftOrigin(dx, dy, dz);
    this.hazardGrid.shiftOrigin(dx, dz);
    this.presentGrid.shiftOrigin(dx, dz);
    this.deliveryGrid.shiftOrigin(dx, dz);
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
    this.mountainField.setOriginOffset(
      this.state.rebase.offsetX,
      this.state.rebase.offsetZ,
      this.state.rebase.offsetY,
    );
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
