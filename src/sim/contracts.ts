import type {
  CampaignBand,
  GoalGateChoice,
  LevelDifficultyModifiers,
} from '../content/campaignLevels';
import {
  SNOW_BRIDGE_ARCH_CAMBER_M,
  SNOW_BRIDGE_ARCH_DEF_ID,
  SNOW_BRIDGE_SUSPENSION_CAMBER_M,
  SNOW_BRIDGE_SUSPENSION_DEF_ID,
} from '../content/hazards';
import type {
  ChapterBeatSpec,
  ForkContractKind,
  MacroFeatureKind,
  MicroSetpieceKind,
  PacingExperimentMode,
  PisteSurfaceType,
  SurfaceType,
} from '../content/types';
import {
  DEFAULT_PACING_EXPERIMENT_MODE,
  isPacingExperimentMode,
  PACING_EXPERIMENT_MODES,
  resolvePacingExperimentMode,
} from '../content/types';
import { clamp } from '../core/math';
import {
  DEFAULT_SCENERY_STREAM_BUDGET_MS,
  packSceneryCellKey,
  SCENERY_CELL_SIZE_M,
  SceneryCellStore,
  type HeadlessSceneryItem,
  type SceneryCellStoreOptions,
  type SceneryFieldView,
} from './sceneryCellStore';
import type {
  GameMode,
  TerrainFieldView,
  TrailWindowView,
} from './terrainContracts';

export * from './terrainContracts';
export {
  RUN_CHECKPOINT_SCHEMA_VERSION,
  validateRunCheckpoint,
  type RunCheckpoint,
  type RunCheckpointCampaignState,
  type RunCheckpointCarriedPresent,
  type RunCheckpointKind,
  type RunCheckpointWorldRecipe,
} from './runCheckpoint';
export {
  DEFAULT_PACING_EXPERIMENT_MODE,
  isPacingExperimentMode,
  PACING_EXPERIMENT_MODES,
  resolvePacingExperimentMode,
  type ChapterBeatSpec,
  type ForkContractKind,
  type MacroFeatureKind,
  type MicroSetpieceKind,
  type PacingExperimentMode,
};
export {
  DEFAULT_SCENERY_STREAM_BUDGET_MS,
  packSceneryCellKey,
  SCENERY_CELL_SIZE_M,
  SceneryCellStore,
  type HeadlessSceneryItem,
  type SceneryCellStoreOptions,
  type SceneryFieldView,
};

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
  /** 0 = untouched, 1 = bumped/deflected while bag was full. */
  readonly deflected?: ReadonlyNumericBuffer;
  readonly prevPosX?: ReadonlyNumericBuffer;
  readonly prevPosY?: ReadonlyNumericBuffer;
  readonly prevPosZ?: ReadonlyNumericBuffer;
  readonly prevDeflectSpinRad?: ReadonlyNumericBuffer;
  readonly deflectSpinRad?: ReadonlyNumericBuffer;
  /** 0 = untouched, (0, 1) = hopping aside, 1 = landed on snow. */
  readonly deflectProgress?: ReadonlyNumericBuffer;
  readonly deflectAxisX?: ReadonlyNumericBuffer;
  readonly deflectAxisZ?: ReadonlyNumericBuffer;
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

export type PoolPruneKind =
  | 'hazard'
  | 'ramp'
  | 'creature'
  | 'structure'
  | 'deck'
  | 'speedPatch';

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
/** Longitudinal length (m) of the flared entry and exit snow aprons on crevasse bridges. */
export const SNOW_BRIDGE_APRON_LENGTH_M = 1.4;
/** Vertical drop (m) from deck top (`y = 0`) to the outer tip of each flared entry/exit apron. */
export const SNOW_BRIDGE_APRON_DROP_M = 0.22;
/** Additional outer lateral flare (m) at the far tip of each snow bridge apron. */
export const SNOW_BRIDGE_APRON_FLARE_M = 0.65;

export function getDeckCamberM(defId: string): number {
  if (defId === SNOW_BRIDGE_SUSPENSION_DEF_ID) return SNOW_BRIDGE_SUSPENSION_CAMBER_M;
  if (defId === SNOW_BRIDGE_ARCH_DEF_ID) return SNOW_BRIDGE_ARCH_CAMBER_M;
  return 0;
}

export function hasBridgePortals(defId: string): boolean {
  return defId === SNOW_BRIDGE_SUSPENSION_DEF_ID || defId === SNOW_BRIDGE_ARCH_DEF_ID;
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
    let worldY = _sharedYawPitchScratch.planeY;
    let candNx = _sharedYawPitchScratch.normalX;
    let candNy = _sharedYawPitchScratch.normalY;
    let candNz = _sharedYawPitchScratch.normalZ;
    if (absZ > hl && apronL > 1e-4) {
      const t = (absZ - hl) / apronL;
      localY = -SNOW_BRIDGE_APRON_DROP_M * t;
      allowedHalfW = hw + SNOW_BRIDGE_APRON_FLARE_M * t + 0.08;
      worldY = _sharedYawPitchScratch.planeY + localY * _sharedYawPitchScratch.cosP;
    } else {
      const camberM = getDeckCamberM(decks.defIds[i]!);
      if (Math.abs(camberM) > 1e-4) {
        const u0 = _sharedYawPitchScratch.localZ / hl;
        const y0 = camberM * (1 - u0 * u0);
        const lzRefined = clamp(
          (_sharedYawPitchScratch.zHoriz - y0 * _sharedYawPitchScratch.sinP) /
            _sharedYawPitchScratch.cosP,
          -hl,
          hl,
        );
        const u = lzRefined / hl;
        localY = camberM * (1 - u * u);
        worldY =
          decks.posY[i]! +
          localY * _sharedYawPitchScratch.cosP -
          lzRefined * _sharedYawPitchScratch.sinP;
        const dydz = (-2 * camberM * lzRefined) / (hl * hl);
        const invN = 1 / Math.hypot(1, dydz);
        const lny = invN;
        const lnz = -dydz * invN;
        const py = lny * _sharedYawPitchScratch.cosP - lnz * _sharedYawPitchScratch.sinP;
        const pz = lny * _sharedYawPitchScratch.sinP + lnz * _sharedYawPitchScratch.cosP;
        candNx = pz * _sharedYawPitchScratch.sinY;
        candNy = py;
        candNz = pz * _sharedYawPitchScratch.cosY;
      }
    }
    if (Math.abs(_sharedYawPitchScratch.localX) > allowedHalfW) continue;

    if (hasRefY && (refY < worldY - maxBelowDeckM || refY > worldY + maxAboveDeckM)) {
      continue;
    }

    if (worldY > bestY) {
      bestY = worldY;
      bestIdx = i;
      bestNx = candNx;
      bestNy = candNy;
      bestNz = candNz;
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

export const STRUCTURE_DROPS_ALL = 255;
export const STRUCTURE_RECOVERY_LOCAL = 0;
export const STRUCTURE_RECOVERY_AIRLIFT = 1;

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
  /** 0 = local stand-up recovery, 1 = helicopter airlift rescue. */
  readonly recoveryModes: ReadonlyNumericBuffer;
  /** 0 = lateral camera push-out only, 1 = lift camera vertically over structure. */
  readonly cameraLiftFlags: ReadonlyNumericBuffer;
}

export const MAX_SLALOM_GATES = 192;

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
  /** Parallel inward roll tilt (rad) around gate back axis (+Z); >0 tilts both poles toward gate -X (right wall), <0 toward gate +X (left wall). */
  readonly tiltRad: ReadonlyNumericBuffer;
  /** 0 = folk red, 1 = alpine blue. */
  readonly colorCode: ReadonlyNumericBuffer;
  /** 0 = scoring gate, 1 = decorative coping pennant pair. */
  readonly markerStyle: ReadonlyNumericBuffer;
  /** Golden Glow point multiplier granted when skiing through this scoring gate (e.g. 2 or 3). */
  readonly pointMultiplier: ReadonlyNumericBuffer;
  /** 0 = unpassed, 1 = passed. */
  readonly passed: ReadonlyNumericBuffer;
  /** Gate-local horizontal pole bend radians (+X = gate right, +Z = gate back / -fwd). */
  readonly prevLeftBendX: ReadonlyNumericBuffer;
  readonly prevLeftBendZ: ReadonlyNumericBuffer;
  readonly leftBendX: ReadonlyNumericBuffer;
  readonly leftBendZ: ReadonlyNumericBuffer;
  readonly prevRightBendX: ReadonlyNumericBuffer;
  readonly prevRightBendZ: ReadonlyNumericBuffer;
  readonly rightBendX: ReadonlyNumericBuffer;
  readonly rightBendZ: ReadonlyNumericBuffer;
}

export const MAX_SPEED_PATCHES = 48;
export const SPEED_PATCH_SAMPLE_COUNT = 16;
export const SPEED_PATCH_KIND_OPEN_TRAIL = 0;
export const SPEED_PATCH_KIND_HALFPIPE_FLOOR = 1;
export const SPEED_PATCH_LATERAL_PAD_M = 0.20;

export interface SpeedPatchPoolView {
  readonly count: number;
  readonly capacity: number;
  readonly sampleCount: number;
  /** Monotonic mutation counter bumped on add, prune, clear, and shiftOrigin. */
  readonly version: number;
  readonly segmentIds: ReadonlyNumericBuffer;
  readonly posX: ReadonlyNumericBuffer;
  readonly posY: ReadonlyNumericBuffer;
  readonly posZ: ReadonlyNumericBuffer;
  readonly boundingRadius: ReadonlyNumericBuffer;
  readonly length: ReadonlyNumericBuffer;
  readonly halfWidth: ReadonlyNumericBuffer;
  readonly strength: ReadonlyNumericBuffer;
  /** 0 = openTrail, 1 = halfpipeFloor. */
  readonly kind: ReadonlyNumericBuffer;
  /** Flat row-major [patchIdx * sampleCount + rowIdx] ground-draped centerline & edges. */
  readonly centerX: ReadonlyNumericBuffer;
  readonly centerY: ReadonlyNumericBuffer;
  readonly centerZ: ReadonlyNumericBuffer;
  readonly leftX: ReadonlyNumericBuffer;
  readonly leftY: ReadonlyNumericBuffer;
  readonly leftZ: ReadonlyNumericBuffer;
  readonly rightX: ReadonlyNumericBuffer;
  readonly rightY: ReadonlyNumericBuffer;
  readonly rightZ: ReadonlyNumericBuffer;
  readonly normalX: ReadonlyNumericBuffer;
  readonly normalY: ReadonlyNumericBuffer;
  readonly normalZ: ReadonlyNumericBuffer;
}

export interface SpeedPatchEvalOut {
  inside: boolean;
  patchIndex: number;
  dirX: number;
  dirZ: number;
  strength: number;
  progress: number;
}

export function createSpeedPatchEvalOut(): SpeedPatchEvalOut {
  return {
    inside: false,
    patchIndex: -1,
    dirX: 0,
    dirZ: -1,
    strength: 0,
    progress: 0,
  };
}

/**
 * Pure zero-alloc speed-patch query in XZ: coarse bounding-radius reject followed by
 * polyline projection against `centerX/Z` within `halfWidth + 0.20 m`.
 */
export function evaluateSpeedPatchAt(
  wx: number,
  wz: number,
  patches: SpeedPatchPoolView | undefined,
  out: SpeedPatchEvalOut,
): boolean {
  out.inside = false;
  out.patchIndex = -1;
  out.dirX = 0;
  out.dirZ = -1;
  out.strength = 0;
  out.progress = 0;

  if (!patches || patches.count <= 0 || patches.sampleCount < 2) {
    return false;
  }

  const S = patches.sampleCount;
  const invSegSpan = 1 / (S - 1);
  let bestPatchIdx = -1;
  let bestGlobalDistSq = Number.POSITIVE_INFINITY;
  let bestDirX = 0;
  let bestDirZ = -1;
  let bestStrength = 0;
  let bestProgress = 0;

  for (let i = 0; i < patches.count; i++) {
    const padHw = patches.halfWidth[i]! + SPEED_PATCH_LATERAL_PAD_M;
    const maxR = patches.boundingRadius[i]! + padHw;
    const cdx = wx - patches.posX[i]!;
    const cdz = wz - patches.posZ[i]!;
    if (cdx * cdx + cdz * cdz > maxR * maxR) continue;

    const base = i * S;
    const padHwSq = padHw * padHw;
    let patchBestDistSq = Number.POSITIVE_INFINITY;
    let patchBestR = -1;
    let patchBestTRaw = 0;
    let patchDirX = 0;
    let patchDirZ = -1;
    let patchProgress = 0;

    for (let r = 0; r < S - 1; r++) {
      const idx0 = base + r;
      const idx1 = idx0 + 1;
      const ax = patches.centerX[idx0]!;
      const az = patches.centerZ[idx0]!;
      const sx = patches.centerX[idx1]! - ax;
      const sz = patches.centerZ[idx1]! - az;
      const segLenSq = sx * sx + sz * sz;
      if (segLenSq < 1e-8) continue;

      const tRaw = ((wx - ax) * sx + (wz - az) * sz) / segLenSq;
      const t = clamp(tRaw, 0, 1);
      const px = ax + sx * t;
      const pz = az + sz * t;
      const dSq = (wx - px) * (wx - px) + (wz - pz) * (wz - pz);
      if (dSq < patchBestDistSq) {
        patchBestDistSq = dSq;
        patchBestR = r;
        patchBestTRaw = tRaw;
        const invLen = 1 / Math.sqrt(segLenSq);
        patchDirX = sx * invLen;
        patchDirZ = sz * invLen;
        patchProgress = clamp((r + t) * invSegSpan, 0, 1);
      }
    }

    const insideEndCaps =
      patchBestR >= 0 &&
      !(patchBestR === 0 && patchBestTRaw < -0.06) &&
      !(patchBestR === S - 2 && patchBestTRaw > 1.06);

    if (insideEndCaps && patchBestDistSq <= padHwSq && patchBestDistSq < bestGlobalDistSq) {
      bestGlobalDistSq = patchBestDistSq;
      bestPatchIdx = i;
      bestDirX = patchDirX;
      bestDirZ = patchDirZ;
      bestStrength = patches.strength[i]!;
      bestProgress = patchProgress;
    }
  }

  if (bestPatchIdx < 0) return false;
  out.inside = true;
  out.patchIndex = bestPatchIdx;
  out.dirX = bestDirX;
  out.dirZ = bestDirZ;
  out.strength = bestStrength;
  out.progress = bestProgress;
  return true;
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
  readonly speedPatches: SpeedPatchPoolView;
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
  /** Continuous snow-bite contact weight in [0, 1] (1 when physically grounded, 0 in true air/ramp launch/rock/chasm). */
  readonly contactWeight: number;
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

export type LevelStartReason = 'start' | 'next' | 'replay' | 'restart' | 'timeout' | 'crevasse' | 'qa';

export interface CampaignTreeConfig {
  readonly levelNumber: number;
  readonly treeDepth: number;
  readonly entryHalfWidthM?: number;
  readonly recommendedSkierId?: string;
  readonly startStageId: string;
  readonly allowedStageIds: readonly string[];
  readonly modifiers: LevelDifficultyModifiers;
  readonly beats?: readonly ChapterBeatSpec[];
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
  | 'continue'
  | 'next'
  | 'replay'
  | 'restart'
  | 'endless'
  | 'timeout'
  | 'crevasse';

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
  readonly stageName: string;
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
    stageName: '',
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
  readonly levelMaxScore: number;
  readonly levelDelivered: number;
  readonly levelGoldenPickups: number;
  readonly levelDistanceM: number;
  readonly levelElapsedSec: number;
  readonly goalStageElapsedSec: number;
  readonly goalStageSeed: number;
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
    levelMaxScore: 0,
    levelDelivered: 0,
    levelGoldenPickups: 0,
    levelDistanceM: 0,
    levelElapsedSec: 0,
    goalStageElapsedSec: 0,
    goalStageSeed: 0,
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
  readonly pacingMode: PacingExperimentMode;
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
  /** Point multiplier locked from the most recent active Golden Glow slalom gate (1 when inactive). */
  readonly activeGoldenGlowMultiplier: number;
  readonly speedBoostRemainingSec: number;
  readonly speedBoostIntensity: number;
  readonly carriedCount: number;
  readonly maxCarryCapacity: number;
  /** Fixed-capacity array; valid entries occupy [0, carriedCount). */
  readonly carriedPresentDefIds: readonly string[];
  /** Locked point value per carried slot ([0, carriedCount)); multiplied by active gate bonus (2x/3x) on pickup. */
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
  readonly scenery: SceneryFieldView;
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
  PRESENT_PICKUP_BLOCKED: {
    readonly presentDefId: string;
    readonly worldX: number;
    readonly worldY: number;
    readonly worldZ: number;
    readonly skierX: number;
    readonly skierY: number;
    readonly skierZ: number;
    readonly deflectDirX: number;
    readonly deflectDirZ: number;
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
    readonly pointMultiplier?: number;
    readonly worldX: number;
    readonly worldY: number;
    readonly worldZ: number;
  };
  SPEED_PATCH_ENTERED: {
    readonly patchIndex: number;
    readonly kind: 0 | 1;
    readonly strength: number;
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
  LEVEL_CREVASSE_FALL: {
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
