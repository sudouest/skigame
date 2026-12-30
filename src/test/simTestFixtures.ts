import {
  DEFAULT_PACING_EXPERIMENT_MODE,
  SPEED_PATCH_SAMPLE_COUNT,
  TERRAIN_FLAG_ON_PISTE,
  SceneryCellStore,
  createInactiveAirliftState,
  createInactiveCampaignState,
  createInactivePushOffState,
  createMountainColumnOut,
  createMountainSampleOut,
  createSurfaceSample,
  type ActiveWeatherState,
  type AirliftState,
  type CameraPose,
  type CampaignState,
  type ChunkRangeOut,
  type CreaturePoolView,
  type DebugDrawView,
  type DeliveryZonePoolView,
  type EntityPoolViews,
  type HazardPoolView,
  type MountainColumnOut,
  type MountainSampleOut,
  type PresentPoolView,
  type PushOffState,
  type RampPoolView,
  type ReadonlySimState,
  type RebaseInfo,
  type RibbonPointOut,
  type RideableDeckPoolView,
  type SceneryFieldView,
  type SegmentForkMeta,
  type SkiTrackPoolView,
  type SkierPose,
  type SlalomGatePoolView,
  type SpeedPatchPoolView,
  type SpineFrameOut,
  type SpineView,
  type StructurePoolView,
  type SurfaceSample,
  type TerrainFieldView,
  type TerrainGridSampleOut,
  type TerrainSegmentView,
  type TossedPresentPoolView,
  type TrailWindowView,
} from '../sim/contracts';

export function createStubSkierPose(overrides?: Partial<SkierPose>): SkierPose {
  const braking = overrides?.braking ?? false;
  const grounded = overrides?.grounded ?? true;
  return {
    posX: 0,
    posY: 0,
    posZ: 0,
    velX: 0,
    velY: 0,
    velZ: -12,
    headingRad: 0,
    carveAngleRad: 0,
    pitchRad: 0,
    speed: 12,
    groundY: 0,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    grounded,
    tuckAmount: 0,
    walking: false,
    walkPhaseRad: 0,
    ...overrides,
    contactWeight: overrides?.contactWeight ?? (grounded ? 1 : 0),
    braking,
    brakeAmount: overrides?.brakeAmount ?? (braking ? 1 : 0),
  };
}

export function createStubCameraPose(overrides?: Partial<CameraPose>): CameraPose {
  return {
    posX: 0,
    posY: 4,
    posZ: 6,
    lookAtX: 0,
    lookAtY: 1,
    lookAtZ: -16,
    rollRad: 0,
    minHorizontalFovDeg: 66,
    speedFovBoostDeg: 0,
    ...overrides,
  };
}

export function createStubForkMeta(overrides?: Partial<SegmentForkMeta>): SegmentForkMeta {
  return {
    hasFork: false,
    obstacleFreeStartS: 120,
    leftStageId: null,
    rightStageId: null,
    isForkChild: false,
    forkSide: 'none',
    innerWallRampLength: 25,
    seamNoseRadius: 1.5,
    seamWorldX: 0,
    seamWorldY: 0,
    seamWorldZ: -120,
    seamYawRad: 0,
    ...overrides,
  };
}

export type StubSegmentViewOverrides = Partial<Omit<TerrainSegmentView, 'fork'>> & {
  fork?: Partial<SegmentForkMeta>;
};

export function createStubSegmentView(overrides?: StubSegmentViewOverrides): TerrainSegmentView {
  const length = overrides?.length ?? 120;
  const chunkLength = overrides?.chunkLength ?? 30;
  return {
    id: 1,
    slot: 'curr',
    stageId: 'sunny-blue',
    seed: 1,
    startDistanceM: 0,
    treeDepth: 0,
    isGoalStage: false,
    isFinaleGoalStage: false,
    goalThemeId: 'none',
    goalVillageLayout: null,
    isLevelEntry: false,
    goalBranchChoice: null,
    prevSegmentId: null,
    nextLeftId: null,
    nextCenterId: null,
    nextRightId: null,
    landmarks: [],
    getChunkBounds(chunkIndex: number, out: ChunkRangeOut): void {
      out.startS = chunkIndex * chunkLength;
      out.endS = Math.min(length, (chunkIndex + 1) * chunkLength);
    },
    sampleSpineFrame(s: number, out: SpineFrameOut): void {
      out.posX = 0;
      out.posY = 0;
      out.posZ = -s;
      out.forwardX = 0;
      out.forwardY = 0;
      out.forwardZ = -1;
      out.rightX = 1;
      out.rightY = 0;
      out.rightZ = 0;
      out.yawRad = 0;
      out.pitchRad = 0;
      out.bankRad = 0;
      out.curvature = 0;
      out.halfWidth = 14;
      out.skirtWidth = 12;
      out.dividerHalfWidth = 0;
    },
    evaluateSurfaceAtX(s: number, x: number, out: RibbonPointOut): void {
      out.posX = x;
      out.posY = 0;
      out.posZ = -s;
      out.normalX = 0;
      out.normalY = 1;
      out.normalZ = 0;
      out.lateralX = x;
      out.halfWidth = 14;
      out.skirtWidth = 12;
      out.slopeDeg = 0;
      out.localHeight = 0;
      out.surfaceType = 'packed';
      out.inPlayableCorridor = Math.abs(x) <= 14;
      out.inDivider = false;
      out.isInnerForkSlope = false;
    },
    sampleSafeX(): number {
      return 0;
    },
    ...overrides,
    length,
    chunkLength,
    chunkCount: overrides?.chunkCount ?? Math.ceil(length / chunkLength),
    fork: createStubForkMeta({
      obstacleFreeStartS: length,
      seamWorldZ: -length,
      ...overrides?.fork,
    }),
  };
}

export function createStubTrailWindow(overrides?: Partial<TrailWindowView>): TrailWindowView {
  return {
    prev: overrides?.prev ?? null,
    curr: overrides?.curr ?? createStubSegmentView(),
    nextLeft: overrides?.nextLeft ?? null,
    nextCenter: overrides?.nextCenter ?? null,
    nextRight: overrides?.nextRight ?? null,
  };
}

export function createStubTerrainField(overrides?: Partial<TerrainFieldView>): TerrainFieldView {
  const defaultEvaluate = (
    wx: number,
    _wz: number,
    out: MountainSampleOut,
  ): MountainSampleOut => {
    Object.assign(out, createMountainSampleOut());
    out.onPiste = Math.abs(wx) <= 16;
    out.pisteWeight = out.onPiste ? 1 : 0;
    out.nearestSignedX = wx;
    out.nearestHalfWidth = 16;
    out.nearestStageId = 'sunny-blue';
    out.normalX = 0;
    out.normalY = 1;
    out.normalZ = 0;
    return out;
  };

  return {
    worldSeed: 1,
    originOffsetX: 0,
    originOffsetY: 0,
    originOffsetZ: 0,
    fieldRevision: 1,
    dirtyRects: [],
    stageIdTable: ['powder-bowl', 'sunny-blue', 'granite-gorge', 'icy-black', 'blizzard-ridge'],
    ackDirtyRects(): void {},
    collectSpinesInBounds(
      _minX: number,
      _maxX: number,
      _minZ: number,
      _maxZ: number,
      _padM: number,
      outSpines: SpineView[],
    ): void {
      outSpines.length = 0;
    },
    evaluateHeight(): number {
      return 0;
    },
    evaluateColumn(wx: number, _wz: number, out: MountainColumnOut): MountainColumnOut {
      Object.assign(out, createMountainColumnOut());
      out.onPiste = Math.abs(wx) <= 16;
      out.pisteWeight = out.onPiste ? 1 : 0;
      out.nearestSignedX = wx;
      out.nearestHalfWidth = 16;
      out.nearestStageId = 'sunny-blue';
      return out;
    },
    sampleColumnGrid(
      originAbsX: number,
      _originAbsZ: number,
      cols: number,
      rows: number,
      stepM: number,
      _blockOriginY: number,
      out: TerrainGridSampleOut,
    ): void {
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const absX = originAbsX + c * stepM;
          const idx = r * cols + c;
          out.heights[idx] = 0;
          out.macroY[idx] = 0;
          out.normals[idx * 3] = 0;
          out.normals[idx * 3 + 1] = 1;
          out.normals[idx * 3 + 2] = 0;
          const onPiste = Math.abs(absX) <= 16;
          out.pisteWeight[idx] = onPiste ? 1 : 0;
          out.iceWeight[idx] = 0;
          out.powderWeight[idx] = onPiste ? 0 : 1;
          out.dividerMask[idx] = 0;
          out.flowXZ[idx * 2] = 0;
          out.flowXZ[idx * 2 + 1] = -1;
          out.offPisteDist[idx] = Math.max(0, Math.abs(absX) - 16);
          out.primaryStageIdx[idx] = 1;
          out.secondaryStageIdx[idx] = 1;
          out.secondaryStageWeightU8[idx] = 0;
          out.flags[idx] = onPiste ? TERRAIN_FLAG_ON_PISTE : 0;
        }
      }
    },
    ...overrides,
    evaluate: overrides?.evaluate ?? defaultEvaluate,
    evaluateSample: overrides?.evaluateSample ?? overrides?.evaluate ?? defaultEvaluate,
  };
}

function createEmptyHazardsPool(): HazardPoolView {
  return {
    count: 0,
    capacity: 1,
    defIds: [],
    segmentIds: new Int32Array(0),
    posX: new Float32Array(0),
    posY: new Float32Array(0),
    posZ: new Float32Array(0),
    normalX: new Float32Array(0),
    normalY: new Float32Array(0),
    normalZ: new Float32Array(0),
    yawRad: new Float32Array(0),
    scale: new Float32Array(0),
    radius: new Float32Array(0),
    height: new Float32Array(0),
    triggered: new Uint8Array(0),
  };
}

function createEmptyPresentsPool(): PresentPoolView {
  return {
    count: 0,
    capacity: 1,
    defIds: [],
    segmentIds: new Int32Array(0),
    posX: new Float32Array(0),
    posY: new Float32Array(0),
    posZ: new Float32Array(0),
    normalX: new Float32Array(0),
    normalY: new Float32Array(0),
    normalZ: new Float32Array(0),
    bobPhase: new Float32Array(0),
    collected: new Uint8Array(0),
    deflected: new Uint8Array(0),
    prevPosX: new Float32Array(0),
    prevPosY: new Float32Array(0),
    prevPosZ: new Float32Array(0),
    prevDeflectSpinRad: new Float32Array(0),
    deflectSpinRad: new Float32Array(0),
    deflectProgress: new Float32Array(0),
    deflectAxisX: new Float32Array(0),
    deflectAxisZ: new Float32Array(0),
  };
}

function createEmptyTossedPresentsPool(): TossedPresentPoolView {
  return {
    count: 0,
    capacity: 1,
    defIds: [],
    prevPosX: new Float32Array(0),
    prevPosY: new Float32Array(0),
    prevPosZ: new Float32Array(0),
    posX: new Float32Array(0),
    posY: new Float32Array(0),
    posZ: new Float32Array(0),
    prevSpinRad: new Float32Array(0),
    spinRad: new Float32Array(0),
    progress: new Float32Array(0),
    kind: new Uint8Array(0),
  };
}

function createEmptyDeliveryZonesPool(): DeliveryZonePoolView {
  return {
    count: 0,
    capacity: 1,
    defIds: [],
    segmentIds: new Int32Array(0),
    posX: new Float32Array(0),
    posY: new Float32Array(0),
    posZ: new Float32Array(0),
    yawRad: new Float32Array(0),
    radius: new Float32Array(0),
    deliveredCount: new Uint8Array(0),
    active: new Uint8Array(0),
    celebratingTimer: new Float32Array(0),
  };
}

function createEmptyCreaturesPool(): CreaturePoolView {
  return {
    count: 0,
    capacity: 1,
    defIds: [],
    segmentIds: new Int32Array(0),
    prevPosX: new Float32Array(0),
    prevPosY: new Float32Array(0),
    prevPosZ: new Float32Array(0),
    posX: new Float32Array(0),
    posY: new Float32Array(0),
    posZ: new Float32Array(0),
    normalX: new Float32Array(0),
    normalY: new Float32Array(0),
    normalZ: new Float32Array(0),
    prevHeadingRad: new Float32Array(0),
    headingRad: new Float32Array(0),
    groundY: new Float32Array(0),
    stateCode: new Uint8Array(0),
    stateTimer: new Float32Array(0),
    telegraphProgress: new Float32Array(0),
    radius: new Float32Array(0),
    patrolHalfWidth: new Float32Array(0),
  };
}

function createEmptySkiTracksPool(): SkiTrackPoolView {
  return {
    count: 0,
    capacity: 1,
    head: 0,
    posX: new Float32Array(0),
    posY: new Float32Array(0),
    posZ: new Float32Array(0),
    normalX: new Float32Array(0),
    normalY: new Float32Array(0),
    normalZ: new Float32Array(0),
    rightX: new Float32Array(0),
    rightY: new Float32Array(0),
    rightZ: new Float32Array(0),
    ageSec: new Float32Array(0),
    grounded: new Uint8Array(0),
  };
}

function createEmptyRampsPool(): RampPoolView {
  return {
    count: 0,
    capacity: 1,
    defIds: [],
    segmentIds: new Int32Array(0),
    posX: new Float32Array(0),
    posY: new Float32Array(0),
    posZ: new Float32Array(0),
    yawRad: new Float32Array(0),
    pitchRad: new Float32Array(0),
    width: new Float32Array(0),
    length: new Float32Array(0),
    height: new Float32Array(0),
  };
}

function createEmptyStructuresPool(): StructurePoolView {
  return {
    count: 0,
    capacity: 1,
    defIds: [],
    segmentIds: new Int32Array(0),
    posX: new Float32Array(0),
    posY: new Float32Array(0),
    posZ: new Float32Array(0),
    yawRad: new Float32Array(0),
    halfWidth: new Float32Array(0),
    halfDepth: new Float32Array(0),
    height: new Float32Array(0),
    skirtDepth: new Float32Array(0),
    boundingRadius: new Float32Array(0),
    lethalFlags: new Uint8Array(0),
    presentsDropped: new Uint8Array(0),
    speedRetention: new Float32Array(0),
    recoveryModes: new Uint8Array(0),
    cameraLiftFlags: new Uint8Array(0),
  };
}

function createEmptySlalomGatesPool(): SlalomGatePoolView {
  return {
    count: 0,
    capacity: 1,
    segmentIds: new Int32Array(0),
    posX: new Float32Array(0),
    posY: new Float32Array(0),
    posZ: new Float32Array(0),
    leftPosY: new Float32Array(0),
    rightPosY: new Float32Array(0),
    yawRad: new Float32Array(0),
    halfWidth: new Float32Array(0),
    tiltRad: new Float32Array(0),
    colorCode: new Uint8Array(0),
    markerStyle: new Uint8Array(0),
    pointMultiplier: new Float32Array(0),
    passed: new Uint8Array(0),
    prevLeftBendX: new Float32Array(0),
    prevLeftBendZ: new Float32Array(0),
    leftBendX: new Float32Array(0),
    leftBendZ: new Float32Array(0),
    prevRightBendX: new Float32Array(0),
    prevRightBendZ: new Float32Array(0),
    rightBendX: new Float32Array(0),
    rightBendZ: new Float32Array(0),
  };
}

function createEmptyDecksPool(): RideableDeckPoolView {
  return {
    count: 0,
    capacity: 1,
    defIds: [],
    segmentIds: new Int32Array(0),
    posX: new Float32Array(0),
    posY: new Float32Array(0),
    posZ: new Float32Array(0),
    yawRad: new Float32Array(0),
    pitchRad: new Float32Array(0),
    width: new Float32Array(0),
    length: new Float32Array(0),
    archDrop: new Float32Array(0),
    apronLength: new Float32Array(0),
    guardrailHeight: new Float32Array(0),
    surfaceTypeCode: new Uint8Array(0),
  };
}

function createEmptySpeedPatchesPool(): SpeedPatchPoolView {
  return {
    count: 0,
    capacity: 1,
    sampleCount: SPEED_PATCH_SAMPLE_COUNT,
    version: 0,
    segmentIds: new Int32Array(0),
    posX: new Float32Array(0),
    posY: new Float32Array(0),
    posZ: new Float32Array(0),
    boundingRadius: new Float32Array(0),
    length: new Float32Array(0),
    halfWidth: new Float32Array(0),
    strength: new Float32Array(0),
    kind: new Uint8Array(0),
    centerX: new Float32Array(0),
    centerY: new Float32Array(0),
    centerZ: new Float32Array(0),
    leftX: new Float32Array(0),
    leftY: new Float32Array(0),
    leftZ: new Float32Array(0),
    rightX: new Float32Array(0),
    rightY: new Float32Array(0),
    rightZ: new Float32Array(0),
    normalX: new Float32Array(0),
    normalY: new Float32Array(0),
    normalZ: new Float32Array(0),
  };
}

export function createStubEntityPools(overrides?: Partial<EntityPoolViews>): EntityPoolViews {
  return {
    hazards: overrides?.hazards ?? createEmptyHazardsPool(),
    presents: overrides?.presents ?? createEmptyPresentsPool(),
    tossedPresents: overrides?.tossedPresents ?? createEmptyTossedPresentsPool(),
    deliveryZones: overrides?.deliveryZones ?? createEmptyDeliveryZonesPool(),
    creatures: overrides?.creatures ?? createEmptyCreaturesPool(),
    skiTracks: overrides?.skiTracks ?? createEmptySkiTracksPool(),
    ramps: overrides?.ramps ?? createEmptyRampsPool(),
    structures: overrides?.structures ?? createEmptyStructuresPool(),
    slalomGates: overrides?.slalomGates ?? createEmptySlalomGatesPool(),
    decks: overrides?.decks ?? createEmptyDecksPool(),
    speedPatches: overrides?.speedPatches ?? createEmptySpeedPatchesPool(),
  };
}

export function createStubDebugDraw(overrides?: Partial<DebugDrawView>): DebugDrawView {
  return {
    enabled: false,
    safePathPointCount: 0,
    safePathPoints: new Float32Array(0),
    safePathSegmentIds: new Int32Array(0),
    colliderCount: 0,
    colliderPositions: new Float32Array(0),
    colliderRadii: new Float32Array(0),
    colliderHeights: new Float32Array(0),
    colliderKinds: new Uint8Array(0),
    deliveryZoneCount: 0,
    deliveryPositions: new Float32Array(0),
    deliveryRadii: new Float32Array(0),
    forkCount: 0,
    forkApexPositions: new Float32Array(0),
    forkLeftTargets: new Float32Array(0),
    forkRightTargets: new Float32Array(0),
    forkNoseRadii: new Float32Array(0),
    chunkBoundaryCount: 0,
    chunkBoundaryLines: new Float32Array(0),
    skierPos: new Float32Array(3),
    skierNormal: new Float32Array([0, 1, 0]),
    skierDownhill: new Float32Array([0, 0, -1]),
    skierVelocity: new Float32Array(3),
    ...overrides,
  };
}

export function createStubWeather(overrides?: Partial<ActiveWeatherState>): ActiveWeatherState {
  return {
    profileId: 'weather_sunny',
    blizzardEnabled: false,
    blizzardIntensity: 0,
    snowParticleCount: 0,
    windLateral: 0,
    fogDistanceM: 180,
    blizzardDim: 0,
    ...overrides,
  };
}

export function createStubRebaseInfo(overrides?: Partial<RebaseInfo>): RebaseInfo {
  return {
    rebaseCount: 0,
    offsetX: 0,
    offsetY: 0,
    offsetZ: 0,
    lastDeltaX: 0,
    lastDeltaY: 0,
    lastDeltaZ: 0,
    ...overrides,
  };
}

export function createStubSceneryField(): SceneryFieldView {
  return new SceneryCellStore({ managedBySimulation: false });
}

export type StubSimStateOverrides = Partial<
  Omit<
    ReadonlySimState,
    | 'prevSkier'
    | 'currSkier'
    | 'surfaceSample'
    | 'prevCamera'
    | 'currCamera'
    | 'activeWeather'
    | 'trailWindow'
    | 'rebase'
    | 'entities'
    | 'debugDraw'
    | 'campaign'
    | 'airlift'
    | 'pushOff'
  >
> & {
  prevSkier?: Partial<SkierPose>;
  currSkier?: Partial<SkierPose>;
  surfaceSample?: Partial<SurfaceSample>;
  prevCamera?: Partial<CameraPose>;
  currCamera?: Partial<CameraPose>;
  activeWeather?: Partial<ActiveWeatherState>;
  trailWindow?: Partial<TrailWindowView>;
  rebase?: Partial<RebaseInfo>;
  entities?: Partial<EntityPoolViews>;
  debugDraw?: Partial<DebugDrawView>;
  campaign?: Partial<CampaignState>;
  airlift?: Partial<AirliftState>;
  pushOff?: Partial<PushOffState>;
};

export function createStubSimState(overrides?: StubSimStateOverrides): ReadonlySimState {
  return {
    tickCount: 1,
    worldGeneration: 0,
    elapsedSec: 0,
    distanceM: 0,
    paused: false,
    gameMode: 'endless',
    pacingMode: DEFAULT_PACING_EXPERIMENT_MODE,
    gameOver: false,
    clockEnabled: false,
    timeRemainingSec: 0,
    maxTimeSec: 90,
    clockDrainRate: 1,
    sunsetProgress: 0,
    skierId: 'skier_fox',
    skierState: 'skiing',
    wipeoutTimerSec: 0,
    wipeoutDurationSec: 1.2,
    invulnerableTimerSec: 0,
    invulnerableDurationSec: 1.5,
    score: 0,
    goldenGlowRemainingSec: 0,
    goldenGlowDurationSec: 6,
    activeGoldenGlowMultiplier: 1,
    speedBoostRemainingSec: 0,
    speedBoostIntensity: 0,
    carriedCount: 0,
    maxCarryCapacity: 12,
    carriedPresentDefIds: [],
    carriedPresentPoints: new Int32Array(0),
    carriedPresentTimeSec: new Int16Array(0),
    carriedPresentGlowing: new Uint8Array(0),
    pendingDeliveryPoints: 0,
    pendingDeliveryTimeSec: 0,
    deliveredTotal: 0,
    goldenPickupsTotal: 0,
    activeStageId: 'sunny-blue',
    ...overrides,
    campaign: { ...createInactiveCampaignState(), ...overrides?.campaign },
    pushOff: { ...createInactivePushOffState(), ...overrides?.pushOff },
    airlift: { ...createInactiveAirliftState(), ...overrides?.airlift },
    prevSkier: createStubSkierPose(overrides?.prevSkier),
    currSkier: createStubSkierPose(overrides?.currSkier),
    surfaceSample: { ...createSurfaceSample(), valid: true, ...overrides?.surfaceSample },
    prevCamera: createStubCameraPose(overrides?.prevCamera),
    currCamera: createStubCameraPose(overrides?.currCamera),
    activeWeather: createStubWeather(overrides?.activeWeather),
    trailWindow: createStubTrailWindow(overrides?.trailWindow),
    mountainField: overrides?.mountainField ?? createStubTerrainField(),
    scenery: overrides?.scenery ?? createStubSceneryField(),
    rebase: createStubRebaseInfo(overrides?.rebase),
    entities: createStubEntityPools(overrides?.entities),
    debugDraw: createStubDebugDraw(overrides?.debugDraw),
  };
}
