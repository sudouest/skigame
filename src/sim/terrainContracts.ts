import type { GoalGateChoice } from '../content/campaignLevels';
import type { GoalStageThemeId, GoalVillageLayout } from '../content/goalVillage';
import type { ForkDifficultyRole } from '../content/stageDifficulty';
import { DEFAULT_STAGE_ID } from '../content/stages';
import type {
  ForkContractInfo,
  LandmarkYawPolicy,
  LandscapeProfile,
  PisteSurfaceType,
  SideSpurTheme,
  SurfaceType,
  VisualSpec,
} from '../content/types';

export type { ForkContractInfo, ForkDifficultyRole, PisteSurfaceType, SideSpurTheme, SurfaceType };

/** Minimum XZ spine query pad (`>= MACRO_WIN_OUT_M + 10`) for exact `MountainField` evaluation parity. */
export const MACRO_SPINE_QUERY_PAD_M = 410;

export type TrailSlotRole = 'prev' | 'curr' | 'nextLeft' | 'nextCenter' | 'nextRight';

export type GameMode = 'campaign' | 'endless' | 'sunset';
export type TrailForkMode = 'normal' | 'lock' | 'tour';
export type TrailBranchSlot = 'left' | 'center' | 'right';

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
  /** True inside a carved piste-interior chasm (e.g., crevasse gorge cutout). */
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
  /** Optional left/right ForkContractInfo attached when Track B 'forks' pacing is active. */
  readonly leftContract?: ForkContractInfo | null;
  readonly rightContract?: ForkContractInfo | null;
  /** Canonical fork difficulty classification for left/right branches. */
  readonly leftDifficultyRole?: ForkDifficultyRole;
  readonly rightDifficultyRole?: ForkDifficultyRole;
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

export interface SpineCrevasseCutoutView {
  readonly originX: number;
  readonly originY: number;
  readonly originZ: number;
  readonly fwdX: number;
  readonly fwdZ: number;
  readonly rightX: number;
  readonly rightZ: number;
  readonly pitchSlope: number;
  readonly halfSpanS: number;
  readonly pisteHalfWidth: number;
  readonly bridgeOffsetX: number;
  readonly jumpX: number;
  readonly lateralExtentM: number;
  readonly phaseA: number;
  readonly phaseB: number;
  readonly phaseC: number;
  readonly phaseD: number;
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
  readonly crevasseCutout?: SpineCrevasseCutoutView;

  sampleSpineFrame(s: number, out: SpineFrameOut): void;
  projectXZ(wx: number, wz: number, out: SpineProjectionOut): void;
  projectXZHinted?(wx: number, wz: number, hintS: number, out: SpineProjectionOut): void;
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
  /** Propagated fork contract pacing metadata (no longer rendered as a gate sub-badge). */
  readonly forkContract?: ForkContractInfo;
  /** Canonical fork difficulty classification; `'harder'` renders the high-value present badge on fork gates. */
  readonly forkDifficultyRole?: ForkDifficultyRole;
  /** Optional overhead underside clearance above worldY (m) so CameraRig ducks under non-gate arches/bridges. */
  readonly overheadClearanceY?: number;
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
  readonly goalThemeId?: GoalStageThemeId;
  readonly goalVillageLayout?: GoalVillageLayout | null;
  readonly isLevelEntry: boolean;
  readonly goalBranchChoice: GoalGateChoice | null;
  readonly chunkLength: number;
  readonly chunkCount: number;
  readonly prevSegmentId: number | null;
  readonly nextLeftId: number | null;
  readonly nextCenterId: number | null;
  readonly nextRightId: number | null;
  readonly fork: SegmentForkMeta;
  /** Optional active fork contract assigned to this segment when entered via a contracted fork. */
  readonly forkContract?: ForkContractInfo | null;
  readonly crevasseCutout?: SpineCrevasseCutoutView;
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
