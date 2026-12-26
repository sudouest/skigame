import type {
  CampaignBand,
  GoalGateChoice,
  LevelDifficultyModifiers,
} from '../content/campaignLevels';
import { DEFAULT_STAGE_ID } from '../content/stages';
import type {
  LandmarkYawPolicy,
  LandscapeProfile,
  PisteSurfaceType,
  SideSpurTheme,
  SurfaceType,
  VisualSpec,
} from '../content/types';

export type { PisteSurfaceType, SideSpurTheme, SurfaceType };

/**
 * Coordinate & Angle Conventions (Right-handed +Y up):
 * - World Space: (X, Y, Z) with +Y up.
 * - Yaw / Heading (`yawRad`, `headingRad`): 0 rad faces -Z; positive +yaw rotates
 *   counter-clockwise around +Y (matching THREE.Object3D.rotation.y):
 *     forwardXZ = (-sin(yaw), 0, -cos(yaw))
 *     rightXZ   = ( cos(yaw), 0, -sin(yaw))
 * - Pitch (`pitchRad`): signed rotation around local +X right axis (Euler 'YXZ'):
 *   negative pitchRad < 0 points forward nose downhill (forwardY = sin(pitchRad) < 0).
 * - Bank (`bankRad`): lateral terrain lean around local forward tangent T(s).
 */

/**
 * Compile-time immutable numeric buffer view backed by TypedArrays (Float32Array, Uint8Array, etc.).
 * Prevents renderers/UI from mutating simulation-owned pooled buffers with zero runtime wrapping.
 */
export interface ReadonlyNumericBuffer {
  readonly length: number;
  readonly [index: number]: number;
}

export interface PlayerIntent {
  /** Continuous steering axis in [-1, 1] (-1 = left, +1 = right). */
  readonly steer: number;
  /** Relative horizontal pointer/touch drag delta accumulated for this step (normalized). */
  readonly pointerSteerDelta: number;
  /** Continuous snowplow brake held state. */
  readonly brake: boolean;
  /** Optional proportional brake intensity in [0, 1] (0 = parallel, 1 = full wedge). */
  readonly brakeAmount?: number;
  /** Edge-triggered explicit Push Off launch request (from stationary ready state). */
  readonly pushOff?: boolean;
  /** Clamped launch cone direction in [-1, 1] (-1 = max left, 0 = straight, +1 = max right). */
  readonly pushOffDir?: number;
  /** Clamped launch speed power in [0, 1] (0 = min speed, 1 = max speed). */
  readonly pushOffPower?: number;
}

export interface MutablePlayerIntent {
  steer: number;
  pointerSteerDelta: number;
  brake: boolean;
  brakeAmount?: number;
  pushOff?: boolean;
  pushOffDir?: number;
  pushOffPower?: number;
}

export function createMutablePlayerIntent(): MutablePlayerIntent {
  return {
    steer: 0,
    pointerSteerDelta: 0,
    brake: false,
    pushOff: false,
    pushOffDir: 0,
    pushOffPower: 0.5,
  };
}

export interface SurfaceSample {
  segmentId: number;
  s: number;
  x: number;
  groundY: number;
  macroY: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  tangentX: number;
  tangentY: number;
  tangentZ: number;
  /** True local steepest-descent unit vector (-grad H projected onto terrain tangent plane). */
  fallLineX: number;
  fallLineY: number;
  fallLineZ: number;
  halfWidth: number;
  surfaceType: SurfaceType;
  onPiste: boolean;
  pisteWeight: number;
  inDivider: boolean;
  inChasmZone: boolean;
  chasmWipeoutDepth: number;
  /** Signed chasm relief offset relative to macroY (<= 0 inside chasms, 0 outside). */
  chasmRelief: number;
  nearestSpineY: number;
  valid: boolean;
}

export type ReadonlySurfaceSample = Readonly<SurfaceSample>;

export function createSurfaceSample(): SurfaceSample {
  return {
    segmentId: -1,
    s: 0,
    x: 0,
    groundY: 0,
    macroY: 0,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    tangentX: 0,
    tangentY: 0,
    tangentZ: -1,
    fallLineX: 0,
    fallLineY: 0,
    fallLineZ: -1,
    halfWidth: 14,
    surfaceType: 'packed',
    onPiste: true,
    pisteWeight: 1,
    inDivider: false,
    inChasmZone: false,
    chasmWipeoutDepth: 0,
    chasmRelief: 0,
    nearestSpineY: 0,
    valid: false,
  };
}

export interface ActiveTrackProjectionOut {
  segmentId: number;
  s: number;
  x: number;
  halfWidth: number;
  tangentX: number;
  tangentY: number;
  tangentZ: number;
  distSq: number;
  valid: boolean;
}

export function createActiveTrackProjectionOut(): ActiveTrackProjectionOut {
  return {
    segmentId: -1,
    s: 0,
    x: 0,
    halfWidth: 14,
    tangentX: 0,
    tangentY: 0,
    tangentZ: -1,
    distSq: Infinity,
    valid: false,
  };
}

export interface ActiveTrackProjector {
  projectActiveWindow(
    posX: number,
    posZ: number,
    hintSegmentId: number,
    hintS: number,
    out: ActiveTrackProjectionOut,
  ): ActiveTrackProjectionOut;
}

export interface SurfaceQueryView {
  sampleSurface(
    posX: number,
    posZ: number,
    hintSegmentId: number,
    hintS: number,
    out: SurfaceSample,
  ): SurfaceSample;
  evaluateHeight(wx: number, wz: number): number;
}

export interface CameraPose {
  readonly posX: number;
  readonly posY: number;
  readonly posZ: number;
  readonly lookAtX: number;
  readonly lookAtY: number;
  readonly lookAtZ: number;
  readonly rollRad: number;
  readonly minHorizontalFovDeg: number;
  readonly speedFovBoostDeg: number;
}

export interface RebaseInfo {
  readonly rebaseCount: number;
  /** Cumulative worldOriginOffset (Ox, Oy, Oz) subtracted from live simulation coordinates. */
  readonly offsetX: number;
  readonly offsetY: number;
  readonly offsetZ: number;
  /** Delta subtracted during the most recent rebase event. */
  readonly lastDeltaX: number;
  readonly lastDeltaY: number;
  readonly lastDeltaZ: number;
}

export type TrailSlotRole = 'prev' | 'curr' | 'nextLeft' | 'nextCenter' | 'nextRight';
export type TrailForkMode = 'normal' | 'lock' | 'tour';

export interface ChunkRangeOut {
  startS: number;
  endS: number;
}

export function createChunkRangeOut(): ChunkRangeOut {
  return { startS: 0, endS: 0 };
}

export interface SpineFrameOut {
  posX: number;
  posY: number;
  posZ: number;
  forwardX: number;
  forwardY: number;
  forwardZ: number;
  rightX: number;
  rightY: number;
  rightZ: number;
  /** Heading around +Y where 0 rad faces -Z (forwardXZ = (-sin(yaw), 0, -cos(yaw))). */
  yawRad: number;
  /** Signed downhill slope pitch around local +X (< 0 pitches nose downward). */
  pitchRad: number;
  bankRad: number;
  curvature: number;
  halfWidth: number;
  skirtWidth: number;
  dividerHalfWidth: number;
}

export function createSpineFrameOut(): SpineFrameOut {
  return {
    posX: 0,
    posY: 0,
    posZ: 0,
    forwardX: 0,
    forwardY: 0,
    forwardZ: -1,
    rightX: 1,
    rightY: 0,
    rightZ: 0,
    yawRad: 0,
    pitchRad: 0,
    bankRad: 0,
    curvature: 0,
    halfWidth: 14,
    skirtWidth: 12,
    dividerHalfWidth: 0,
  };
}

export interface RibbonPointOut {
  posX: number;
  posY: number;
  posZ: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  lateralX: number;
  halfWidth: number;
  skirtWidth: number;
  slopeDeg: number;
  localHeight: number;
  surfaceType: SurfaceType;
  inPlayableCorridor: boolean;
  inDivider: boolean;
  isInnerForkSlope: boolean;
}

export function createRibbonPointOut(): RibbonPointOut {
  return {
    posX: 0,
    posY: 0,
    posZ: 0,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    lateralX: 0,
    halfWidth: 14,
    skirtWidth: 12,
    slopeDeg: 12,
    localHeight: 0,
    surfaceType: 'packed',
    inPlayableCorridor: true,
    inDivider: false,
    isInnerForkSlope: false,
  };
}

export interface SpineProjectionOut {
  s: number;
  signedX: number;
  longExt: number;
  distSq: number;
  spineX: number;
  spineY: number;
  spineZ: number;
  forwardX: number;
  forwardY: number;
  forwardZ: number;
  rightX: number;
  rightZ: number;
  pitchRad: number;
  halfWidth: number;
  dividerHalfWidth: number;
}

export function createSpineProjectionOut(): SpineProjectionOut {
  return {
    s: 0,
    signedX: 0,
    longExt: 0,
    distSq: 0,
    spineX: 0,
    spineY: 0,
    spineZ: 0,
    forwardX: 0,
    forwardY: 0,
    forwardZ: -1,
    rightX: 1,
    rightZ: 0,
    pitchRad: 0,
    halfWidth: 14,
    dividerHalfWidth: 0,
  };
}

export interface PisteHeightOut {
  heightY: number;
  dividerHalfWidth: number;
  inDivider: boolean;
  dividerMask: number;
  /** Material/piste-coverage mask in [0, 1]. Default 1.0; 0.0 on steep rock gorge cutouts. */
  surfacePisteMask: number;
  /** True inside a carved piste-interior chasm (e.g., snowBridge gorge cutout). */
  inCutoutChasm: boolean;
  /** Relative drop depth (m) for cutout chasm wipeout detection (0 when not in cutout chasm). */
  cutoutChasmDepth: number;
}

export function createPisteHeightOut(): PisteHeightOut {
  return {
    heightY: 0,
    dividerHalfWidth: 0,
    inDivider: false,
    dividerMask: 0,
    surfacePisteMask: 1,
    inCutoutChasm: false,
    cutoutChasmDepth: 0,
  };
}

export interface SpineForkMeta {
  /** True when this segment splits at s = length into nextLeft & nextRight. */
  readonly hasFork: boolean;
  readonly leftStageId: string | null;
  readonly rightStageId: string | null;
  /** True when this segment starts immediately downstream of a fork seam (s = 0). */
  readonly isForkChild: boolean;
  readonly forkSide: 'none' | 'left' | 'center' | 'right';
  /** Distance from s = 0 over which the inner snowbank ramps from 0 to full height. */
  readonly innerWallRampLength: number;
  /** Rounded soft-bumper V-wedge nose radius at the split apex (meters). */
  readonly seamNoseRadius: number;
  /** Current shifted world coordinates of the fork seam apex. */
  readonly seamWorldX: number;
  readonly seamWorldY: number;
  readonly seamWorldZ: number;
  readonly seamYawRad: number;
}

export interface SegmentForkMeta extends SpineForkMeta {
  /** Arc length after which static obstacles are forbidden ahead of the fork seam. */
  readonly obstacleFreeStartS: number;
}

export interface SpineMacroNodesView {
  readonly count: number;
  readonly posX: Float64Array;
  readonly posY: Float64Array;
  readonly posZ: Float64Array;
  readonly fwdX: Float32Array;
  readonly fwdY: Float32Array;
  readonly fwdZ: Float32Array;
  readonly halfWidth: Float32Array;
  readonly useUpstreamExt: boolean;
  readonly useDownstreamExt: boolean;
  readonly upExtCount: number;
  readonly upExtX: Float64Array;
  readonly upExtY: Float64Array;
  readonly upExtZ: Float64Array;
  readonly upExtFwdX: number;
  readonly upExtFwdY: number;
  readonly upExtFwdZ: number;
  readonly upExtHalfWidth: number;
  readonly upBoundsMinX: number;
  readonly upBoundsMaxX: number;
  readonly upBoundsMinZ: number;
  readonly upBoundsMaxZ: number;
  readonly downExtCount: number;
  readonly downExtX: Float64Array;
  readonly downExtY: Float64Array;
  readonly downExtZ: Float64Array;
  readonly downExtFwdX: number;
  readonly downExtFwdY: number;
  readonly downExtFwdZ: number;
  readonly downExtHalfWidth: number;
  readonly downBoundsMinX: number;
  readonly downBoundsMaxX: number;
  readonly downBoundsMinZ: number;
  readonly downBoundsMaxZ: number;
}

export interface SpineCorridorSideView {
  readonly sideSign: -1 | 1;
  readonly count: number;
  readonly posX: Float64Array;
  readonly posZ: Float64Array;
  readonly radius: Float32Array;
  readonly invRadiusSq: Float32Array;
  readonly kernelWeight: Float32Array;
  readonly ampMag: Float32Array;
  readonly boundsMinX: number;
  readonly boundsMaxX: number;
  readonly boundsMinZ: number;
  readonly boundsMaxZ: number;
}

export interface SpineView {
  readonly id: number;
  readonly stageId: string;
  readonly seed: number;
  readonly length: number;
  readonly skirtWidth: number;
  readonly maxHalfWidth?: number;
  readonly maxHalfWidthSlope?: number;
  readonly treeDepth?: number;
  readonly isGoalStage?: boolean;
  readonly isFinaleGoalStage?: boolean;
  readonly isSideSpur?: boolean;
  readonly fork: SpineForkMeta;
  readonly landscape?: LandscapeProfile;
  readonly boundsMinX: number;
  readonly boundsMaxX: number;
  readonly boundsMinZ: number;
  readonly boundsMaxZ: number;
  readonly macroNodes?: SpineMacroNodesView;
  readonly corridorLeft?: SpineCorridorSideView;
  readonly corridorRight?: SpineCorridorSideView;

  sampleSpineFrame(s: number, out: SpineFrameOut): void;
  projectXZ(wx: number, wz: number, out: SpineProjectionOut): void;
  evaluatePisteHeight(s: number, x: number, out: PisteHeightOut): void;
  evaluatePisteSurface(s: number, x: number): PisteSurfaceType;
  evaluatePisteSurfaceWithWidths?(
    s: number,
    x: number,
    halfWidth: number,
    dividerHalfWidth: number,
  ): PisteSurfaceType;
}

export interface WorldDirtyRect {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export type TopologyChangeListener = (
  isReset: boolean,
  dirtyWorldRects: readonly WorldDirtyRect[],
) => void;

export interface MountainSpineSource {
  readonly elevationSpines: readonly SpineView[];
  collectSpinesInBounds(
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    padM: number,
    outSpines: SpineView[],
  ): void;
  addTopologyListener?(listener: TopologyChangeListener): void;
}

export interface MountainColumnOut {
  heightY: number;
  macroY: number;
  pisteWeight: number;
  onPiste: boolean;
  pisteSurfaceType: PisteSurfaceType;
  inDivider: boolean;
  dividerMask: number;
  inChasmZone: boolean;
  chasmWipeoutDepth: number;
  /** Signed chasm relief offset relative to macroY (<= 0 inside chasms, 0 outside). */
  chasmRelief: number;
  chasmDepthBelowSpine: number;
  nearestSpineY: number;
  nearestSegmentId: number;
  nearestStageId: string;
  secondaryStageId: string | null;
  secondaryStageWeight: number;
  nearestS: number;
  nearestSignedX: number;
  nearestHalfWidth: number;
  downhillX: number;
  downhillY: number;
  downhillZ: number;
}

export function createMountainColumnOut(): MountainColumnOut {
  return {
    heightY: 0,
    macroY: 0,
    pisteWeight: 0,
    onPiste: false,
    pisteSurfaceType: 'packed',
    inDivider: false,
    dividerMask: 0,
    inChasmZone: false,
    chasmWipeoutDepth: 0,
    chasmRelief: 0,
    chasmDepthBelowSpine: 0,
    nearestSpineY: 0,
    nearestSegmentId: -1,
    nearestStageId: DEFAULT_STAGE_ID,
    secondaryStageId: null,
    secondaryStageWeight: 0,
    nearestS: 0,
    nearestSignedX: 0,
    nearestHalfWidth: 14,
    downhillX: 0,
    downhillY: 0,
    downhillZ: -1,
  };
}

export interface MountainSampleOut extends MountainColumnOut {
  normalX: number;
  normalY: number;
  normalZ: number;
  surfaceType: SurfaceType;
}

export function createMountainSampleOut(): MountainSampleOut {
  return {
    ...createMountainColumnOut(),
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    surfaceType: 'packed',
  };
}

export interface TerrainDirtyRect {
  readonly minAbsX: number;
  readonly maxAbsX: number;
  readonly minAbsZ: number;
  readonly maxAbsZ: number;
}

export const TERRAIN_FLAG_ON_PISTE = 1 << 0;
export const TERRAIN_FLAG_IN_DIVIDER = 1 << 1;
export const TERRAIN_FLAG_IN_CHASM = 1 << 2;

/**
 * Unpacked, LinearFilter-safe continuous arrays for GPU textures, Jolt SetHeights, and CPU scenery.
 * NEVER bit-pack discrete IDs/flags into hardware LinearFilter texture channels!
 */
export interface TerrainGridSampleOut {
  readonly heights: Float32Array;
  readonly macroY: Float32Array;
  readonly normals: Float32Array;
  readonly pisteWeight: Float32Array;
  readonly iceWeight: Float32Array;
  readonly powderWeight: Float32Array;
  readonly dividerMask: Float32Array;
  readonly flowXZ: Float32Array;
  readonly offPisteDist: Float32Array;
  readonly primaryStageIdx: Uint8Array;
  readonly secondaryStageIdx: Uint8Array;
  readonly secondaryStageWeightU8: Uint8Array;
  readonly flags: Uint8Array;
}

export function createTerrainGridSampleOut(cols: number, rows: number): TerrainGridSampleOut {
  const count = Math.max(0, cols * rows);
  return {
    heights: new Float32Array(count),
    macroY: new Float32Array(count),
    normals: new Float32Array(count * 3),
    pisteWeight: new Float32Array(count),
    iceWeight: new Float32Array(count),
    powderWeight: new Float32Array(count),
    dividerMask: new Float32Array(count),
    flowXZ: new Float32Array(count * 2),
    offPisteDist: new Float32Array(count),
    primaryStageIdx: new Uint8Array(count),
    secondaryStageIdx: new Uint8Array(count),
    secondaryStageWeightU8: new Uint8Array(count),
    flags: new Uint8Array(count),
  };
}

export interface MountainFieldView {
  readonly worldSeed: number;
  readonly originOffsetX: number;
  readonly originOffsetZ: number;
  readonly fieldRevision: number;
  collectSpinesInBounds(
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    padM: number,
    outSpines: SpineView[],
  ): void;
  evaluateHeight(wx: number, wz: number, candidateSpines?: readonly SpineView[]): number;
  evaluateColumn(
    wx: number,
    wz: number,
    out: MountainColumnOut,
    candidateSpines?: readonly SpineView[],
  ): MountainColumnOut;
  /**
   * Full column + central-difference normal sample for simulation/scenery.
   * On strictly full interior groomed piste (`pisteWeight >= 1 - 1e-6`), skips off-piste macro/landscape
   * aggregation for speed (`macroY` reports `nearestSpineY`, `secondaryStage*` are omitted); call
   * `evaluateColumn` when full blended `macroY` and multi-stage metadata are needed.
   */
  evaluate(
    wx: number,
    wz: number,
    out: MountainSampleOut,
    candidateSpines?: readonly SpineView[],
  ): MountainSampleOut;
}

export interface TerrainFieldView extends MountainFieldView {
  readonly originOffsetY: number;
  readonly fieldRevision: number;
  readonly dirtyRects: readonly TerrainDirtyRect[];
  readonly stageIdTable: readonly string[];

  ackDirtyRects(): void;

  evaluateSample(
    wx: number,
    wz: number,
    out: MountainSampleOut,
    candidateSpines?: readonly SpineView[],
  ): MountainSampleOut;

  sampleColumnGrid(
    originAbsX: number,
    originAbsZ: number,
    cols: number,
    rows: number,
    stepM: number,
    blockOriginY: number,
    out: TerrainGridSampleOut,
    skipNormals?: boolean,
  ): void;
}

/**
 * Static landmark metadata consumed by LandmarkStreamer & scenery exclusion SpatialGrid.
 * Ownership boundaries (prevents double-spawning):
 * - 'forkArch' & 'deliveryLandmark': static scenery landmarks placed by LandmarkStreamer (cabins,
 *   lanterns, twin per-branch entrance gates at a trail split). Waiting/cheering children remain in DeliveryZonePoolView.
 * - Playable ski ramps belong exclusively to EntityPoolViews.ramps (not landmarks).
 */
export interface SegmentLandmarkRequirement {
  readonly id: string;
  readonly kind: 'forkArch' | 'deliveryLandmark';
  readonly segmentId: number;
  readonly s: number;
  readonly x: number;
  readonly worldX: number;
  readonly worldY: number;
  readonly worldZ: number;
  /** Heading around +Y where 0 rad faces -Z (THREE.Object3D.rotation.y). */
  readonly yawRad: number;
  readonly clearanceRadius: number;
  readonly visual: VisualSpec;
  readonly yawPolicy?: LandmarkYawPolicy;
  /** Optional RNG seed of the owning segment/spine so lookahead promotion preserves deterministic styling. */
  readonly segmentSeed?: number;
  /** Stage ID for 'forkArch' iconographic branch gate badge. */
  readonly badgeStageId?: string;
  /** Which fork branch this gate frames ('left', 'center', or 'right'). */
  readonly forkSide?: 'left' | 'center' | 'right';
  /** Half-width in meters of the branch opening framed by this gate. */
  readonly gateHalfWidth?: number;
}

/**
 * Read-only view of a trail segment in the sliding trail window.
 * Used by LandmarkStreamer, SceneryCellStreamer, InstancePools, and DebugDrawBuffer with zero allocation.
 */
export interface TerrainSegmentView {
  readonly id: number;
  readonly slot: TrailSlotRole;
  readonly stageId: string;
  readonly seed: number;
  readonly length: number;
  readonly startDistanceM: number;
  readonly treeDepth: number;
  readonly isGoalStage: boolean;
  readonly isFinaleGoalStage: boolean;
  readonly isLevelEntry: boolean;
  readonly goalBranchChoice: GoalGateChoice | null;
  readonly chunkLength: number;
  readonly chunkCount: number;
  readonly prevSegmentId: number | null;
  readonly nextLeftId: number | null;
  readonly nextCenterId: number | null;
  readonly nextRightId: number | null;
  readonly fork: SegmentForkMeta;
  readonly landmarks: readonly SegmentLandmarkRequirement[];
  readonly sideSpurs?: readonly TerrainSegmentView[];
  readonly isSideSpur?: boolean;
  readonly parentSegmentId?: number | null;
  readonly parentStartS?: number;
  readonly parentEndS?: number;
  readonly spurTheme?: SideSpurTheme | null;

  getChunkBounds(chunkIndex: number, out: ChunkRangeOut): void;
  sampleSpineFrame(s: number, out: SpineFrameOut): void;
  /** Evaluates surface at arc-length s and lateral offset x in meters. */
  evaluateSurfaceAtX(s: number, x: number, out: RibbonPointOut): void;
  /** Returns the guaranteed reachable centerline x offset at arc-length s. */
  sampleSafeX(s: number): number;
}

export interface TrailWindowView {
  readonly prev: TerrainSegmentView | null;
  readonly curr: TerrainSegmentView;
  readonly nextLeft: TerrainSegmentView | null;
  readonly nextCenter: TerrainSegmentView | null;
  readonly nextRight: TerrainSegmentView | null;
  readonly lookaheadLandmarks?: readonly SegmentLandmarkRequirement[];
}

export interface HazardPoolView {
  readonly count: number;
  readonly capacity: number;
  readonly defIds: readonly string[];
  readonly segmentIds: ReadonlyNumericBuffer;
  readonly posX: ReadonlyNumericBuffer;
  readonly posY: ReadonlyNumericBuffer;
  readonly posZ: ReadonlyNumericBuffer;
  /** Local terrain surface normal for terrain-aligned contact shadow orientation. */
  readonly normalX: ReadonlyNumericBuffer;
  readonly normalY: ReadonlyNumericBuffer;
  readonly normalZ: ReadonlyNumericBuffer;
  /** Heading around +Y where 0 rad faces -Z (THREE.Object3D.rotation.y). */
  readonly yawRad: ReadonlyNumericBuffer;
  readonly scale: ReadonlyNumericBuffer;
  readonly radius: ReadonlyNumericBuffer;
  readonly height: ReadonlyNumericBuffer;
  /** 0 = intact, 1 = triggered/clipped. */
  readonly triggered: ReadonlyNumericBuffer;
}

export interface PresentPoolView {
  readonly count: number;
  readonly capacity: number;
  readonly defIds: readonly string[];
  readonly segmentIds: ReadonlyNumericBuffer;
  readonly posX: ReadonlyNumericBuffer;
  readonly posY: ReadonlyNumericBuffer;
  readonly posZ: ReadonlyNumericBuffer;
  /** Local terrain surface normal at the present spawn point. */
  readonly normalX: ReadonlyNumericBuffer;
  readonly normalY: ReadonlyNumericBuffer;
  readonly normalZ: ReadonlyNumericBuffer;
  readonly bobPhase: ReadonlyNumericBuffer;
  /** 0 = available in world, 1 = collected. */
  readonly collected: ReadonlyNumericBuffer;
}

export interface TossedPresentPoolView {
  readonly count: number;
  readonly capacity: number;
  readonly defIds: readonly string[];
  readonly prevPosX: ReadonlyNumericBuffer;
  readonly prevPosY: ReadonlyNumericBuffer;
  readonly prevPosZ: ReadonlyNumericBuffer;
  readonly posX: ReadonlyNumericBuffer;
  readonly posY: ReadonlyNumericBuffer;
  readonly posZ: ReadonlyNumericBuffer;
  readonly prevSpinRad: ReadonlyNumericBuffer;
  readonly spinRad: ReadonlyNumericBuffer;
  readonly progress: ReadonlyNumericBuffer;
  /** 0 = delivery toss arc, 1 = wipeout scatter burst. */
  readonly kind: ReadonlyNumericBuffer;
}

export interface DeliveryZonePoolView {
  readonly count: number;
  readonly capacity: number;
  readonly defIds: readonly string[];
  readonly segmentIds: ReadonlyNumericBuffer;
  readonly posX: ReadonlyNumericBuffer;
  readonly posY: ReadonlyNumericBuffer;
  readonly posZ: ReadonlyNumericBuffer;
  readonly yawRad: ReadonlyNumericBuffer;
  readonly radius: ReadonlyNumericBuffer;
  readonly deliveredCount: ReadonlyNumericBuffer;
  /** 1 = active awaiting delivery, 0 = completed/inactive. */
  readonly active: ReadonlyNumericBuffer;
  readonly celebratingTimer: ReadonlyNumericBuffer;
}

export const CREATURE_PHASE_IDLE = 0;
export const CREATURE_PHASE_TELEGRAPH = 1;
export const CREATURE_PHASE_ATTACK = 2;
export const CREATURE_PHASE_RECOVER = 3;

export interface CreaturePoolView {
  readonly count: number;
  readonly capacity: number;
  readonly defIds: readonly string[];
  readonly segmentIds: ReadonlyNumericBuffer;
  readonly prevPosX: ReadonlyNumericBuffer;
  readonly prevPosY: ReadonlyNumericBuffer;
  readonly prevPosZ: ReadonlyNumericBuffer;
  readonly posX: ReadonlyNumericBuffer;
  readonly posY: ReadonlyNumericBuffer;
  readonly posZ: ReadonlyNumericBuffer;
  /** Local terrain surface normal for terrain-aligned contact shadow orientation. */
  readonly normalX: ReadonlyNumericBuffer;
  readonly normalY: ReadonlyNumericBuffer;
  readonly normalZ: ReadonlyNumericBuffer;
  /** Heading around +Y where 0 rad faces -Z (forwardXZ = (-sin(heading), 0, -cos(heading))). */
  readonly prevHeadingRad: ReadonlyNumericBuffer;
  readonly headingRad: ReadonlyNumericBuffer;
  readonly groundY: ReadonlyNumericBuffer;
  /** Phase code: 0=idle, 1=telegraph, 2=attack/patrol, 3=recover. */
  readonly stateCode: ReadonlyNumericBuffer;
  readonly stateTimer: ReadonlyNumericBuffer;
  readonly telegraphProgress: ReadonlyNumericBuffer;
  readonly radius: ReadonlyNumericBuffer;
  /** Optional lateral patrol half-width override in meters (0 = default corridor width). */
  readonly patrolHalfWidth?: ReadonlyNumericBuffer;
}

export interface SkiTrackPoolView {
  readonly count: number;
  readonly capacity: number;
  /** Ring buffer write head index; oldest sample starts at (head - count + capacity) % capacity. */
  readonly head: number;
  readonly posX: ReadonlyNumericBuffer;
  readonly posY: ReadonlyNumericBuffer;
  readonly posZ: ReadonlyNumericBuffer;
  readonly normalX: ReadonlyNumericBuffer;
  readonly normalY: ReadonlyNumericBuffer;
  readonly normalZ: ReadonlyNumericBuffer;
  readonly rightX: ReadonlyNumericBuffer;
  readonly rightY: ReadonlyNumericBuffer;
  readonly rightZ: ReadonlyNumericBuffer;
  readonly ageSec: ReadonlyNumericBuffer;
  /** 1 = grounded contact sample, 0 = airborne break. */
  readonly grounded: ReadonlyNumericBuffer;
}

export const MAX_RAMPS = 64;

export interface RampPoolView {
  readonly count: number;
  readonly capacity: number;
  readonly defIds: readonly string[];
  readonly segmentIds: ReadonlyNumericBuffer;
  readonly posX: ReadonlyNumericBuffer;
  readonly posY: ReadonlyNumericBuffer;
  readonly posZ: ReadonlyNumericBuffer;
  /** Heading around +Y where 0 rad faces -Z (THREE.Object3D.rotation.y). */
  readonly yawRad: ReadonlyNumericBuffer;
  /** Signed downhill slope pitch at the ramp spawn point (Euler 'YXZ' X-rotation, < 0 downhill). */
  readonly pitchRad: ReadonlyNumericBuffer;
  readonly width: ReadonlyNumericBuffer;
  readonly length: ReadonlyNumericBuffer;
  readonly height: ReadonlyNumericBuffer;
}

export const MAX_DECKS = 16;
export const MAX_OVERHANGS = 16;

export type PoolPruneKind =
  | 'hazard'
  | 'ramp'
  | 'creature'
  | 'structure'
  | 'deck'
  | 'overhang';

export const DECK_SURFACE_PACKED = 0;
export const DECK_SURFACE_POWDER = 1;
export const DECK_SURFACE_ICE = 2;

export function decodeDeckSurfaceType(code: number): PisteSurfaceType {
  if (code === DECK_SURFACE_POWDER) return 'powder';
  if (code === DECK_SURFACE_ICE) return 'ice';
  return 'packed';
}

/** Visual & Jolt guardrail curb height (m) above `y = 0` (`>= 0.55 m > capRadius = 0.45 m`). */
export const SNOW_BRIDGE_GUARDRAIL_HEIGHT_M = 0.58;
/** Minimum physical bridge guardrail curb height (m) guaranteeing `ny = 0` against `70 deg` snow-wall riding. */
export const DECK_MIN_GUARDRAIL_HEIGHT_M = 0.55;
/** Minimum solid deck slab thickness (m) required by Jolt `BoxShape` colliders. */
export const DECK_MIN_SLAB_THICKNESS_M = 0.75;
/** Longitudinal length (m) of the flared entry and exit snow aprons on `snowBridge`. */
export const SNOW_BRIDGE_APRON_LENGTH_M = 1.4;
/** Vertical drop (m) from deck top (`y = 0`) to the outer tip of each flared entry/exit apron. */
export const SNOW_BRIDGE_APRON_DROP_M = 0.22;
/** Additional outer lateral flare (m) at the far tip of each snow bridge apron. */
export const SNOW_BRIDGE_APRON_FLARE_M = 0.65;

export type OverhangDefId = 'timber_snow_shed' | 'glacial_ice_arch';

export const TIMBER_SNOW_SHED_DEF_ID: OverhangDefId = 'timber_snow_shed';
export const GLACIAL_ICE_ARCH_DEF_ID: OverhangDefId = 'glacial_ice_arch';

/** Lateral open-side bitmask constants shared between visual models and WS3B Jolt colliders. */
export const OVERHANG_OPEN_SIDE_NONE = 0;
export const OVERHANG_OPEN_SIDE_NEG_X = 1;
export const OVERHANG_OPEN_SIDE_POS_X = 2;
export const OVERHANG_OPEN_SIDE_BOTH = 3;

/** Minimum solid roof thickness (m) required by Jolt `BoxShape` ceiling colliders (`EBackFaceMode_IgnoreBackFaces`). */
export const SNOW_SHED_MIN_ROOF_THICKNESS_M = 0.85;
/** Minimum soffit overhead clearance (m) for `'timber_snow_shed'` on steep `-28°` runs. */
export const TIMBER_SNOW_SHED_MIN_CLEARANCE_HEIGHT_M = 5.8;
/** Minimum apex overhead clearance (m) for `'glacial_ice_arch'` on steep `-28°` runs. */
export const GLACIAL_ICE_ARCH_MIN_CLEARANCE_HEIGHT_M = 6.5;

export interface OverhangModelDimensions {
  readonly defId: OverhangDefId;
  /** Half-width (m) from trail centerline to retaining-wall / colonnade / pier centerline. */
  readonly halfWidth: number;
  /** Half-length (m) along the trail axis (`+Z` entry portal to `-Z` exit portal). */
  readonly halfLength: number;
  /** Minimum overhead clearance height (m) at the ceiling soffit (`>= 5.8` shed, `>= 6.5` arch apex). */
  readonly clearanceHeight: number;
  /** Solid structural roof slab thickness (m) (`>= 0.85`). */
  readonly roofThickness: number;
  /** Structural wall / colonnade / pier thickness (m) matching Jolt lateral colliders. */
  readonly pillarThickness: number;
  /** Center-to-center spacing (m) along Z for valley-side colonnade posts (`0` for arched bays). */
  readonly postSpacing: number;
  /** Bitmask of open lateral sides: `1` = `-X` open, `2` = `+X` open, `3` = both sides open. */
  readonly openSideMask: number;
  /** Foundation burial depth (m, extending to `-foundationDepth`) below `y = 0`. */
  readonly foundationDepth: number;
  /** Clear interior corridor half-width (m) between opposing inner wall/pier faces. */
  readonly clearHalfWidth: number;
}

/** Roof upward rise (m) from the valley-side eave (`+X`) to the uphill stone wall (`-X`). */
export const TIMBER_SNOW_SHED_ROOF_RISE_M = 1.65;

/** Canonical dimensions for `'timber_snow_shed'` (30 m long, 15 m span, 6 m colonnade bays). */
export const TIMBER_SNOW_SHED_DIMS: OverhangModelDimensions = {
  defId: TIMBER_SNOW_SHED_DEF_ID,
  halfWidth: 7.5,
  halfLength: 15.0,
  clearanceHeight: 6.0,
  roofThickness: 1.05,
  pillarThickness: 1.1,
  postSpacing: 6.0,
  openSideMask: OVERHANG_OPEN_SIDE_POS_X,
  foundationDepth: 2.2,
  clearHalfWidth: 6.95,
};

/** Springline height (m) where the faceted glacier vault curves inward above the granite piers. */
export const GLACIAL_ICE_ARCH_SPRING_HEIGHT_M = 3.2;
/** Half-length (m) of the open arched side bay on both `-X` and `+X` flanks (`openSideMask = 3`). */
export const GLACIAL_ICE_ARCH_SIDE_BAY_HALF_LENGTH_M = 5.0;
/** Exponent shaping the high-shouldered glacier vault curve (`sin(t)^p`) for wide corridor headroom. */
export const GLACIAL_ICE_ARCH_VAULT_POWER = 0.72;

/** Canonical dimensions for `'glacial_ice_arch'` (17 m span, 18 m length, 6.8 m apex, open both sides). */
export const GLACIAL_ICE_ARCH_DIMS: OverhangModelDimensions = {
  defId: GLACIAL_ICE_ARCH_DEF_ID,
  halfWidth: 8.5,
  halfLength: 9.0,
  clearanceHeight: 6.8,
  roofThickness: 1.45,
  pillarThickness: 2.2,
  postSpacing: 0,
  openSideMask: OVERHANG_OPEN_SIDE_BOTH,
  foundationDepth: 2.2,
  clearHalfWidth: 7.4,
};

export const OVERHANG_MODEL_DIMS: Readonly<Record<OverhangDefId, OverhangModelDimensions>> = {
  timber_snow_shed: TIMBER_SNOW_SHED_DIMS,
  glacial_ice_arch: GLACIAL_ICE_ARCH_DIMS,
};

/**
 * Computes symmetric Z offsets along `[-halfLength, +halfLength]` spaced at `postSpacing`
 * so visual colonnade posts and WS3B Jolt post colliders share exact coordinates.
 */
export function computeColonnadePostZOffsets(halfLength: number, postSpacing: number): number[] {
  const safeHalfLen = Math.max(0, halfLength);
  const safeStep = Math.max(1, postSpacing);
  const bayCount = Math.max(1, Math.round((safeHalfLen * 2) / safeStep));
  const actualStep = (safeHalfLen * 2) / bayCount;
  const offsets: number[] = [];
  for (let i = 0; i <= bayCount; i++) {
    const z = -safeHalfLen + i * actualStep;
    offsets.push(Math.abs(z) < 1e-6 ? 0 : z);
  }
  return offsets;
}

/** Exact Z offsets (`[-15, -9, -3, 3, 9, 15]`) of the 6 canonical valley-side colonnade posts. */
export const TIMBER_SNOW_SHED_POST_Z_OFFSETS: readonly number[] = computeColonnadePostZOffsets(
  TIMBER_SNOW_SHED_DIMS.halfLength,
  TIMBER_SNOW_SHED_DIMS.postSpacing,
);

/**
 * Evaluates the exact ceiling soffit height (m) of `'timber_snow_shed'` at `localX`.
 * Lowest at the valley-side colonnade (`+halfWidth` -> clamped `clearanceHeight >= 5.8 m`),
 * rising toward `-halfWidth`.
 */
export function evaluateTimberSnowShedCeilingY(
  localX: number,
  dims: OverhangModelDimensions = TIMBER_SNOW_SHED_DIMS,
): number {
  const hw = Math.max(1e-4, dims.halfWidth);
  const clearH = Math.max(TIMBER_SNOW_SHED_MIN_CLEARANCE_HEIGHT_M, dims.clearanceHeight);
  const uFromValley = (hw - localX) / (2 * hw);
  return clearH + TIMBER_SNOW_SHED_ROOF_RISE_M * uFromValley;
}

/**
 * Evaluates the exact vaulted soffit height (m) of `'glacial_ice_arch'` at `localX`.
 * Reaches clamped `clearanceHeight >= 6.5 m` (`6.8 m` canonical) at `localX = 0` and curves
 * smoothly down to the springline.
 */
export function evaluateGlacialIceArchCeilingY(
  localX: number,
  dims: OverhangModelDimensions = GLACIAL_ICE_ARCH_DIMS,
): number {
  const clearHW = Math.max(1e-4, dims.clearHalfWidth);
  const clearH = Math.max(GLACIAL_ICE_ARCH_MIN_CLEARANCE_HEIGHT_M, dims.clearanceHeight);
  const ratio = Math.min(1, Math.abs(localX) / clearHW);
  const sinT = Math.sqrt(Math.max(0, 1 - ratio * ratio));
  const springY = Math.min(GLACIAL_ICE_ARCH_SPRING_HEIGHT_M, clearH * 0.55);
  return springY + (clearH - springY) * Math.pow(sinT, GLACIAL_ICE_ARCH_VAULT_POWER);
}

export interface RideableDeckPoolView {
  readonly count: number;
  readonly capacity: number;
  readonly defIds: readonly string[];
  readonly segmentIds: ReadonlyNumericBuffer;
  readonly posX: ReadonlyNumericBuffer;
  readonly posY: ReadonlyNumericBuffer;
  readonly posZ: ReadonlyNumericBuffer;
  /** Heading around +Y where 0 rad faces -Z (THREE.Object3D.rotation.y). */
  readonly yawRad: ReadonlyNumericBuffer;
  /** Signed downhill slope pitch (Euler 'YXZ' X-rotation, < 0 downhill). */
  readonly pitchRad: ReadonlyNumericBuffer;
  readonly width: ReadonlyNumericBuffer;
  readonly length: ReadonlyNumericBuffer;
  readonly archDrop: ReadonlyNumericBuffer;
  readonly apronLength: ReadonlyNumericBuffer;
  readonly guardrailHeight: ReadonlyNumericBuffer;
  /** 0 = packed, 1 = powder, 2 = ice. */
  readonly surfaceTypeCode: ReadonlyNumericBuffer;
}

export interface OverhangPoolView {
  readonly count: number;
  readonly capacity: number;
  readonly defIds: readonly OverhangDefId[];
  readonly segmentIds: ReadonlyNumericBuffer;
  readonly posX: ReadonlyNumericBuffer;
  readonly posY: ReadonlyNumericBuffer;
  readonly posZ: ReadonlyNumericBuffer;
  /** Heading around +Y where 0 rad faces -Z (THREE.Object3D.rotation.y). */
  readonly yawRad: ReadonlyNumericBuffer;
  /** Signed downhill slope pitch (Euler 'YXZ' X-rotation, < 0 downhill). */
  readonly pitchRad: ReadonlyNumericBuffer;
  readonly halfWidth: ReadonlyNumericBuffer;
  readonly halfLength: ReadonlyNumericBuffer;
  readonly clearanceHeight: ReadonlyNumericBuffer;
  readonly roofThickness: ReadonlyNumericBuffer;
  readonly pillarThickness: ReadonlyNumericBuffer;
  /** Bitmask: 0 = closed both sides, 1 = -X open, 2 = +X open, 3 = both open. */
  readonly openSideMask: ReadonlyNumericBuffer;
}

export interface YawPitchLocalOut {
  localX: number;
  /** Horizontal projection along local +Z (uphill/behind origin) prior to `/ cosP`. */
  zHoriz: number;
  /** Sloped local Z coordinate along the pitched plane (`zHoriz / cosP`). */
  localZ: number;
  /** World Y on the local `y = 0` pitched plane at `(wx, wz)`. */
  planeY: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  cosY: number;
  sinY: number;
  cosP: number;
  sinP: number;
  valid: boolean;
}

export function createYawPitchLocalOut(): YawPitchLocalOut {
  return {
    localX: 0,
    zHoriz: 0,
    localZ: 0,
    planeY: 0,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    cosY: 1,
    sinY: 0,
    cosP: 1,
    sinP: 0,
    valid: false,
  };
}

/**
 * Projects a world `(wx, wz)` column into an oriented `'YXZ'` yaw/pitch frame
 * anchored at `(originX, originY, originZ)`. Zero allocations.
 */
export function projectPointIntoYawPitchFrame(
  wx: number,
  wz: number,
  originX: number,
  originY: number,
  originZ: number,
  yawRad: number,
  pitchRad: number,
  out: YawPitchLocalOut,
): boolean {
  const cosP = Math.cos(pitchRad);
  if (cosP <= 0.15) {
    out.valid = false;
    return false;
  }
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);
  const sinP = Math.sin(pitchRad);
  const dx = wx - originX;
  const dz = wz - originZ;
  const localX = dx * cosY - dz * sinY;
  const zHoriz = dx * sinY + dz * cosY;
  const localZ = zHoriz / cosP;

  out.localX = localX;
  out.zHoriz = zHoriz;
  out.localZ = localZ;
  out.planeY = originY - localZ * sinP;
  out.normalX = sinY * sinP;
  out.normalY = cosP;
  out.normalZ = cosY * sinP;
  out.cosY = cosY;
  out.sinY = sinY;
  out.cosP = cosP;
  out.sinP = sinP;
  out.valid = true;
  return true;
}

/** Inverse XZ rotation from local `(localX, zHoriz)` back to world `(x, z)`. Zero allocations. */
export function localYawXZToWorldXZ(
  originX: number,
  originZ: number,
  yawRad: number,
  localX: number,
  zHoriz: number,
  out: { x: number; z: number },
): void {
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);
  out.x = originX + localX * cosY + zHoriz * sinY;
  out.z = originZ - localX * sinY + zHoriz * cosY;
}

export interface DeckSurfaceOut {
  hit: boolean;
  deckIndex: number;
  heightY: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  surfaceType: PisteSurfaceType;
}

export function createDeckSurfaceOut(): DeckSurfaceOut {
  return {
    hit: false,
    deckIndex: -1,
    heightY: 0,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    surfaceType: 'packed',
  };
}

const _sharedYawPitchScratch: YawPitchLocalOut = createYawPitchLocalOut();

/**
 * Shared pure zero-alloc rideable-deck top-surface evaluator (main deck + flared entry/exit aprons).
 * When `refY` is finite, requires `refY in [deckY - maxBelowDeckM, deckY + maxAboveDeckM]` so a
 * skier fallen beneath a bridge into the gorge is never treated as standing on the deck.
 * Pass `Number.NaN` for pure XZ column queries (e.g., look-ahead crest probes).
 */
export function evaluateDeckSurfaceAt(
  wx: number,
  wz: number,
  refY: number,
  decks: RideableDeckPoolView | undefined,
  out: DeckSurfaceOut,
  maxBelowDeckM = 1.6,
  maxAboveDeckM = Infinity,
): boolean {
  out.hit = false;
  out.deckIndex = -1;
  if (!decks || decks.count <= 0) return false;

  const hasRefY = Number.isFinite(refY);
  let bestY = Number.NEGATIVE_INFINITY;
  let bestIdx = -1;
  let bestNx = 0;
  let bestNy = 1;
  let bestNz = 0;

  for (let i = 0; i < decks.count; i++) {
    const w = decks.width[i]!;
    const l = decks.length[i]!;
    const apronL = Math.max(0, decks.apronLength[i]!);
    const hw = w * 0.5;
    const hl = l * 0.5;
    const maxSpan = hw + SNOW_BRIDGE_APRON_FLARE_M + hl + apronL + 1.0;
    const ox = decks.posX[i]!;
    const oz = decks.posZ[i]!;
    const dx = wx - ox;
    const dz = wz - oz;
    if (dx * dx + dz * dz > maxSpan * maxSpan) continue;

    if (
      !projectPointIntoYawPitchFrame(
        wx,
        wz,
        ox,
        decks.posY[i]!,
        oz,
        decks.yawRad[i]!,
        decks.pitchRad[i]!,
        _sharedYawPitchScratch,
      )
    ) {
      continue;
    }

    const absZ = Math.abs(_sharedYawPitchScratch.localZ);
    if (absZ > hl + apronL) continue;

    let localY = 0;
    let allowedHalfW = hw + 0.08;
    if (absZ > hl && apronL > 1e-4) {
      const t = (absZ - hl) / apronL;
      localY = -SNOW_BRIDGE_APRON_DROP_M * t;
      allowedHalfW = hw + SNOW_BRIDGE_APRON_FLARE_M * t + 0.08;
    }
    if (Math.abs(_sharedYawPitchScratch.localX) > allowedHalfW) continue;

    const worldY = _sharedYawPitchScratch.planeY + localY * _sharedYawPitchScratch.cosP;
    if (hasRefY && (refY < worldY - maxBelowDeckM || refY > worldY + maxAboveDeckM)) {
      continue;
    }

    if (worldY > bestY) {
      bestY = worldY;
      bestIdx = i;
      bestNx = _sharedYawPitchScratch.normalX;
      bestNy = _sharedYawPitchScratch.normalY;
      bestNz = _sharedYawPitchScratch.normalZ;
    }
  }

  if (bestIdx < 0) return false;
  out.hit = true;
  out.deckIndex = bestIdx;
  out.heightY = bestY;
  out.normalX = bestNx;
  out.normalY = bestNy;
  out.normalZ = bestNz;
  out.surfaceType = decodeDeckSurfaceType(decks.surfaceTypeCode[bestIdx]!);
  return true;
}

export interface OverhangObbSampleOut {
  inside: boolean;
  overhangIndex: number;
  localX: number;
  localZ: number;
  zHoriz: number;
  floorY: number;
  /** Pitched roof plane height at `(wx, wz)`: `posY + clearanceHeight - localZ * sin(pitchRad)`. */
  ceilingY: number;
  openSideMask: number;
}

export function createOverhangObbSampleOut(): OverhangObbSampleOut {
  return {
    inside: false,
    overhangIndex: -1,
    localX: 0,
    localZ: 0,
    zHoriz: 0,
    floorY: 0,
    ceilingY: 0,
    openSideMask: 0,
  };
}

/**
 * Evaluates world `(wx, wz)` in overhang `index`'s rotated yaw/pitch OBB frame. Zero allocations.
 * `padZNeg` extends the downhill (`-Z`) exit side; `padZPos` extends the uphill (`+Z`) entry side.
 */
export function evaluateOverhangLocalAt(
  overhangs: OverhangPoolView,
  index: number,
  wx: number,
  wz: number,
  out: OverhangObbSampleOut,
  padX = 0,
  padZNeg = 0,
  padZPos = 0,
): boolean {
  const hw = overhangs.halfWidth[index]!;
  const hl = overhangs.halfLength[index]!;
  const ox = overhangs.posX[index]!;
  const oy = overhangs.posY[index]!;
  const oz = overhangs.posZ[index]!;
  const maxR = hw + hl + Math.max(padX, padZNeg, padZPos) + 2.0;
  const dx = wx - ox;
  const dz = wz - oz;
  if (dx * dx + dz * dz > maxR * maxR) {
    out.inside = false;
    out.overhangIndex = -1;
    return false;
  }

  if (
    !projectPointIntoYawPitchFrame(
      wx,
      wz,
      ox,
      oy,
      oz,
      overhangs.yawRad[index]!,
      overhangs.pitchRad[index]!,
      _sharedYawPitchScratch,
    )
  ) {
    out.inside = false;
    out.overhangIndex = -1;
    return false;
  }

  const lx = _sharedYawPitchScratch.localX;
  const lz = _sharedYawPitchScratch.localZ;
  const inside =
    Math.abs(lx) <= hw + padX && lz >= -hl - padZNeg && lz <= hl + padZPos;

  out.inside = inside;
  out.overhangIndex = inside ? index : -1;
  out.localX = lx;
  out.localZ = lz;
  out.zHoriz = _sharedYawPitchScratch.zHoriz;
  out.floorY = _sharedYawPitchScratch.planeY;
  out.ceilingY = oy + overhangs.clearanceHeight[index]! - lz * _sharedYawPitchScratch.sinP;
  out.openSideMask = overhangs.openSideMask[index]!;
  return inside;
}

/**
 * Finds the first overhang whose expanded OBB contains `(wx, wz)` and populates `out`.
 * Zero allocations.
 */
export function findOverhangContainingPoint(
  wx: number,
  wz: number,
  overhangs: OverhangPoolView | undefined,
  out: OverhangObbSampleOut,
  padX = 0,
  padZNeg = 0,
  padZPos = 0,
): boolean {
  out.inside = false;
  out.overhangIndex = -1;
  if (!overhangs || overhangs.count <= 0) return false;

  for (let i = 0; i < overhangs.count; i++) {
    if (evaluateOverhangLocalAt(overhangs, i, wx, wz, out, padX, padZNeg, padZPos)) {
      return true;
    }
  }
  return false;
}

export const STRUCTURE_DROPS_ALL = 255;

export interface StructurePoolView {
  readonly count: number;
  readonly capacity: number;
  readonly defIds: readonly string[];
  readonly segmentIds: ReadonlyNumericBuffer;
  readonly posX: ReadonlyNumericBuffer;
  readonly posY: ReadonlyNumericBuffer;
  readonly posZ: ReadonlyNumericBuffer;
  readonly yawRad: ReadonlyNumericBuffer;
  readonly halfWidth: ReadonlyNumericBuffer;
  readonly halfDepth: ReadonlyNumericBuffer;
  readonly height: ReadonlyNumericBuffer;
  readonly skirtDepth: ReadonlyNumericBuffer;
  readonly boundingRadius: ReadonlyNumericBuffer;
  /** 0 = stumble, 1 = wipeout. */
  readonly lethalFlags: ReadonlyNumericBuffer;
  /** Present drop count on impact (`STRUCTURE_DROPS_ALL` = 255 means drop all carried presents). */
  readonly presentsDropped: ReadonlyNumericBuffer;
  readonly speedRetention: ReadonlyNumericBuffer;
}

export const MAX_SLALOM_GATES = 128;

export interface SlalomGatePoolView {
  readonly count: number;
  readonly capacity: number;
  readonly segmentIds: ReadonlyNumericBuffer;
  readonly posX: ReadonlyNumericBuffer;
  readonly posY: ReadonlyNumericBuffer;
  readonly posZ: ReadonlyNumericBuffer;
  readonly leftPosY: ReadonlyNumericBuffer;
  readonly rightPosY: ReadonlyNumericBuffer;
  readonly yawRad: ReadonlyNumericBuffer;
  readonly halfWidth: ReadonlyNumericBuffer;
  /** 0 = folk red, 1 = alpine blue. */
  readonly colorCode: ReadonlyNumericBuffer;
  /** 0 = scoring gate, 1 = decorative coping pennant pair. */
  readonly markerStyle: ReadonlyNumericBuffer;
  /** 0 = unpassed, 1 = passed. */
  readonly passed: ReadonlyNumericBuffer;
}

export interface EntityPoolViews {
  readonly hazards: HazardPoolView;
  readonly presents: PresentPoolView;
  readonly tossedPresents: TossedPresentPoolView;
  readonly deliveryZones: DeliveryZonePoolView;
  readonly creatures: CreaturePoolView;
  readonly skiTracks: SkiTrackPoolView;
  readonly ramps: RampPoolView;
  readonly structures: StructurePoolView;
  readonly slalomGates: SlalomGatePoolView;
  readonly decks: RideableDeckPoolView;
  readonly overhangs: OverhangPoolView;
}

export interface DebugDrawView {
  readonly enabled: boolean;
  /** Number of safeX(s) world-space polyline points. */
  readonly safePathPointCount: number;
  /** Flat packed [x, y, z, ...] (length >= safePathPointCount * 3). */
  readonly safePathPoints: ReadonlyNumericBuffer;
  /** Segment ID per point so the renderer breaks strips across fork branches. */
  readonly safePathSegmentIds: ReadonlyNumericBuffer;

  /** Number of collider cylinders (hazards & creatures). */
  readonly colliderCount: number;
  /** Flat packed [x, groundY, z, ...] (length >= colliderCount * 3). */
  readonly colliderPositions: ReadonlyNumericBuffer;
  readonly colliderRadii: ReadonlyNumericBuffer;
  readonly colliderHeights: ReadonlyNumericBuffer;
  /** 0 = stumble/non-lethal, 1 = wipeout/lethal, 2 = creature. */
  readonly colliderKinds: ReadonlyNumericBuffer;

  /** Number of active delivery zone circles. */
  readonly deliveryZoneCount: number;
  /** Flat packed [x, y, z, ...] (length >= deliveryZoneCount * 3). */
  readonly deliveryPositions: ReadonlyNumericBuffer;
  readonly deliveryRadii: ReadonlyNumericBuffer;

  /** Number of visible fork V-wedge geometries. */
  readonly forkCount: number;
  /** Flat packed [x, y, z, ...] apex points. */
  readonly forkApexPositions: ReadonlyNumericBuffer;
  /** Flat packed [x, y, z, ...] left V-wedge endpoints. */
  readonly forkLeftTargets: ReadonlyNumericBuffer;
  /** Flat packed [x, y, z, ...] right V-wedge endpoints. */
  readonly forkRightTargets: ReadonlyNumericBuffer;
  readonly forkNoseRadii: ReadonlyNumericBuffer;

  /** Number of chunk boundary cross-lines. */
  readonly chunkBoundaryCount: number;
  /** Flat packed [x0, y0, z0, x1, y1, z1, ...] (length >= chunkBoundaryCount * 6). */
  readonly chunkBoundaryLines: ReadonlyNumericBuffer;

  /** Skier world position [x, y, z]. */
  readonly skierPos: ReadonlyNumericBuffer;
  /** Skier surface normal [nx, ny, nz]. */
  readonly skierNormal: ReadonlyNumericBuffer;
  /** Local downhill tangent [tx, ty, tz]. */
  readonly skierDownhill: ReadonlyNumericBuffer;
  /** Skier velocity [vx, vy, vz]. */
  readonly skierVelocity: ReadonlyNumericBuffer;
}

export interface SkierPose {
  readonly posX: number;
  readonly posY: number;
  readonly posZ: number;
  readonly velX: number;
  readonly velY: number;
  readonly velZ: number;
  /** Heading around +Y where 0 rad faces -Z (forwardXZ = (-sin(heading), 0, -cos(heading))). */
  readonly headingRad: number;
  readonly carveAngleRad: number;
  /** Signed downhill pitch around local +X (Euler 'YXZ' X-rotation, < 0 downhill). */
  readonly pitchRad: number;
  readonly speed: number;
  readonly groundY: number;
  readonly normalX: number;
  readonly normalY: number;
  readonly normalZ: number;
  readonly grounded: boolean;
  readonly braking: boolean;
  readonly brakeAmount: number;
  readonly tuckAmount: number;
  readonly walking: boolean;
  readonly walkPhaseRad: number;
}

export interface ActiveWeatherState {
  readonly profileId: string;
  readonly blizzardEnabled: boolean;
  readonly blizzardIntensity: number;
  readonly snowParticleCount: number;
  readonly windLateral: number;
  readonly fogDistanceM: number;
  readonly blizzardDim: number;
}

export type AirliftPhase = 'none' | 'approach' | 'hoist' | 'transit' | 'dropoff' | 'depart';

export interface AirliftState {
  readonly active: boolean;
  readonly phase: AirliftPhase;
  /** Normalized progress in [0, 1] across the skier-carry flight (hoist -> transit -> dropoff). */
  readonly progress: number;
  readonly phaseProgress: number;
  readonly startX: number;
  readonly startY: number;
  readonly startZ: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly targetZ: number;
  readonly heliX: number;
  readonly heliY: number;
  readonly heliZ: number;
  readonly heliYawRad: number;
  readonly heliPitchRad: number;
  readonly heliBankRad: number;
  readonly cableLengthM: number;
  readonly flareActive: boolean;
}

export function createInactiveAirliftState(): AirliftState {
  return {
    active: false,
    phase: 'none',
    progress: 0,
    phaseProgress: 0,
    startX: 0,
    startY: 0,
    startZ: 0,
    targetX: 0,
    targetY: 0,
    targetZ: 0,
    heliX: 0,
    heliY: 0,
    heliZ: 0,
    heliYawRad: 0,
    heliPitchRad: 0,
    heliBankRad: 0,
    cableLengthM: 0,
    flareActive: false,
  };
}

export type GameMode = 'campaign' | 'endless' | 'sunset';
export type LevelStartReason = 'start' | 'next' | 'replay' | 'restart' | 'timeout' | 'qa';

export interface CampaignTreeConfig {
  readonly levelNumber: number;
  readonly treeDepth: number;
  readonly startStageId: string;
  readonly allowedStageIds: readonly string[];
  readonly modifiers: LevelDifficultyModifiers;
  readonly segmentLengthRangeM?: readonly [min: number, max: number];
  readonly isFinaleLevel: boolean;
}

export type LevelTransitionPhase =
  | 'none'
  | 'closing'
  | 'hold'
  | 'opening'
  | 'awaiting_push_off'
  | 'dismissing';
export type LevelTransitionTheme = 'dawn_banner' | 'whiteout_angels';
export type LevelTransitionStage = 'banner' | 'whiteout' | 'angels';
export type AngelTransitionPhase = 'none' | 'descending' | 'departing';
export type LevelTransitionKind =
  | 'none'
  | 'next'
  | 'replay'
  | 'restart'
  | 'endless'
  | 'timeout';

export interface LevelTransitionState {
  readonly active: boolean;
  readonly phase: LevelTransitionPhase;
  readonly kind: LevelTransitionKind;
  readonly theme: LevelTransitionTheme;
  readonly stage: LevelTransitionStage;
  readonly phaseProgress: number;
  readonly whiteoutIntensity: number;
  readonly whiteoutDaylight: number;
  readonly angelPhase: AngelTransitionPhase;
  readonly angelProgress: number;
  readonly dropAltitudeM: number;
  readonly angelAnchorX: number;
  readonly angelAnchorY: number;
  readonly angelAnchorZ: number;
  readonly levelNumber: number;
  readonly levelName: string;
  readonly band: CampaignBand;
  readonly attemptNumber: number;
  readonly snapshotScore: number;
}

export function createInactiveLevelTransitionState(): LevelTransitionState {
  return {
    active: false,
    phase: 'none',
    kind: 'none',
    theme: 'whiteout_angels',
    stage: 'whiteout',
    phaseProgress: 0,
    whiteoutIntensity: 0,
    whiteoutDaylight: 0,
    angelPhase: 'none',
    angelProgress: 0,
    dropAltitudeM: 0,
    angelAnchorX: 0,
    angelAnchorY: 0,
    angelAnchorZ: 0,
    levelNumber: 0,
    levelName: '',
    band: 'badger',
    attemptNumber: 0,
    snapshotScore: 0,
  };
}

export interface CampaignState {
  readonly active: boolean;
  readonly levelNumber: number;
  readonly totalLevels: number;
  readonly levelName: string;
  readonly band: CampaignBand;
  readonly currentDepth: number;
  readonly treeDepth: number;
  readonly attemptNumber: number;
  readonly inGoalStage: boolean;
  readonly campaignCompleted: boolean;
  readonly endlessUnlockedFromFinale: boolean;
  readonly levelStartScore: number;
  readonly levelScore: number;
  readonly levelDelivered: number;
  readonly levelGoldenPickups: number;
  readonly levelDistanceM: number;
  readonly levelElapsedSec: number;
  readonly goalTimeRemainingSec: number;
  readonly transition: LevelTransitionState;
}

export function createInactiveCampaignState(): CampaignState {
  return {
    active: false,
    levelNumber: 0,
    totalLevels: 12,
    levelName: '',
    band: 'badger',
    currentDepth: 0,
    treeDepth: 0,
    attemptNumber: 0,
    inGoalStage: false,
    campaignCompleted: false,
    endlessUnlockedFromFinale: false,
    levelStartScore: 0,
    levelScore: 0,
    levelDelivered: 0,
    levelGoldenPickups: 0,
    levelDistanceM: 0,
    levelElapsedSec: 0,
    goalTimeRemainingSec: 0,
    transition: createInactiveLevelTransitionState(),
  };
}

export type PushOffContext = 'none' | 'start' | 'goal';

export interface PushOffState {
  readonly ready: boolean;
  readonly context: PushOffContext;
  readonly goalPushedOff: boolean;
}

export function createInactivePushOffState(): PushOffState {
  return { ready: false, context: 'none', goalPushedOff: false };
}

export interface ReadonlySimState {
  readonly tickCount: number;
  readonly worldGeneration: number;
  readonly elapsedSec: number;
  readonly distanceM: number;
  readonly paused: boolean;
  readonly gameMode: GameMode;
  readonly gameOver: boolean;
  readonly clockEnabled: boolean;
  readonly timeRemainingSec: number;
  readonly maxTimeSec: number;
  /** Active Sunset clock drain multiplier (1.0x at start, 2.0x after 2 minutes of play). */
  readonly clockDrainRate: number;
  readonly sunsetProgress: number;
  readonly campaign: CampaignState;
  readonly pushOff: PushOffState;

  readonly skierId: string;
  readonly skierState: 'skiing' | 'wipeout' | 'recovering' | 'airlift';
  readonly prevSkier: SkierPose;
  readonly currSkier: SkierPose;
  readonly surfaceSample: ReadonlySurfaceSample;
  readonly wipeoutTimerSec: number;
  readonly wipeoutDurationSec: number;
  readonly invulnerableTimerSec: number;
  readonly invulnerableDurationSec: number;
  readonly airlift: AirliftState;

  readonly prevCamera: CameraPose;
  readonly currCamera: CameraPose;

  readonly score: number;
  readonly goldenGlowRemainingSec: number;
  readonly goldenGlowDurationSec: number;
  readonly carriedCount: number;
  readonly maxCarryCapacity: number;
  /** Fixed-capacity array; valid entries occupy [0, carriedCount). */
  readonly carriedPresentDefIds: readonly string[];
  /** Locked point value per carried slot ([0, carriedCount)); 2x when glowing on pickup. */
  readonly carriedPresentPoints: ReadonlyNumericBuffer;
  /** Locked base whole-second daylight bonus per carried slot ([0, carriedCount)). */
  readonly carriedPresentTimeSec: ReadonlyNumericBuffer;
  /** 1 if carried gift was collected during Golden Glow, 0 otherwise ([0, carriedCount)). */
  readonly carriedPresentGlowing: ReadonlyNumericBuffer;
  readonly pendingDeliveryPoints: number;
  readonly pendingDeliveryTimeSec: number;
  readonly deliveredTotal: number;
  readonly goldenPickupsTotal: number;

  readonly activeStageId: string;
  readonly activeWeather: ActiveWeatherState;

  readonly trailWindow: TrailWindowView;
  readonly mountainField: TerrainFieldView;
  readonly rebase: RebaseInfo;
  readonly entities: EntityPoolViews;
  readonly debugDraw: DebugDrawView;
}

export type RescueWipeoutCause = 'chasm_fall' | 'off_piste' | 'steep_rock_fall';

export type WipeoutCause =
  | RescueWipeoutCause
  | 'wall_crash'
  | 'wall_scrape'
  | 'hard_landing';

export interface SimEventMap {
  PRESENT_PICKED_UP: {
    readonly presentDefId: string;
    readonly worldX: number;
    readonly worldY: number;
    readonly worldZ: number;
    readonly lockedPoints: number;
    readonly timeBonusSec: number;
    readonly isGlowing: boolean;
    readonly carriedCount: number;
    readonly maxCapacity: number;
  };
  PRESENT_DELIVERED: {
    readonly deliveryZoneId: string;
    readonly countDelivered: number;
    readonly pointsAwarded: number;
    readonly totalScore: number;
    readonly timeBonusSec: number;
    readonly worldX: number;
    readonly worldY: number;
    readonly worldZ: number;
  };
  GOLDEN_GLOW_ACTIVATED: {
    readonly source: 'slalom_gate';
    readonly durationSec: number;
    readonly worldX: number;
    readonly worldY: number;
    readonly worldZ: number;
  };
  PLAYER_WIPEOUT: {
    readonly hazardId: string;
    readonly effect: 'wipeout' | 'stumble';
    readonly presentsDropped: number;
    readonly worldX: number;
    readonly worldY: number;
    readonly worldZ: number;
    readonly recoverySec: number;
  };
  PLAYER_RECOVERED: {
    readonly worldX: number;
    readonly worldY: number;
    readonly worldZ: number;
    readonly invulnerableSec: number;
  };
  FORK_ENTERED: {
    readonly chosenSide: 'left' | 'center' | 'right';
    readonly newSegmentId: number;
    readonly newStageId: string;
    readonly previousStageId: string;
  };
  WORLD_REBASED: {
    readonly rebaseCount: number;
    readonly deltaX: number;
    readonly deltaY: number;
    readonly deltaZ: number;
    readonly totalOffsetX: number;
    readonly totalOffsetY: number;
    readonly totalOffsetZ: number;
  };
  CREATURE_TELEGRAPH: {
    readonly creatureDefId: string;
    readonly soundId: string;
    readonly worldX: number;
    readonly worldY: number;
    readonly worldZ: number;
    readonly distanceToPlayerM: number;
    readonly showEdgeIndicator: boolean;
    readonly edgeSide: 'left' | 'right' | 'center';
  };
  LEVEL_STARTED: {
    readonly levelNumber: number;
    readonly levelName: string;
    readonly attemptNumber: number;
    readonly reason: LevelStartReason;
  };
  GOAL_REACHED: {
    readonly levelNumber: number;
    readonly levelName: string;
    readonly isCampaignFinale: boolean;
    readonly levelScore: number;
    readonly totalScore: number;
    readonly levelDelivered: number;
    readonly timeRemainingSec: number;
  };
  GOAL_GATE_ENTERED: {
    readonly choice: GoalGateChoice;
    readonly fromLevel: number;
    readonly toLevel: number | null;
    readonly enteredEndless: boolean;
  };
  LEVEL_TIMED_OUT: {
    readonly levelNumber: number;
    readonly attemptNumber: number;
    readonly revertedScore: number;
  };
}

export type SimEvents = SimEventMap;

export {
  evaluateAngelCameraWeight,
  evaluateWhiteoutClosingIntensity,
  evaluateWhiteoutOpeningFrame,
  evaluateWhiteoutTailIntensity,
  type WhiteoutOpeningSample,
} from './transitionCurves';
