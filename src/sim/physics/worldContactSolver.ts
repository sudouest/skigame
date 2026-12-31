import { degToRad } from '../../core/math';
import type { TerrainFieldView } from '../contracts';
import type { EntityPools, PoolPruneKind } from '../entityPools';

export type { PoolPruneKind };

export const MAX_CLIMBABLE_SLOPE_DEG = 52;
export const MAX_CLIMBABLE_SLOPE_RAD = degToRad(MAX_CLIMBABLE_SLOPE_DEG);
export const COS_MAX_CLIMBABLE_SLOPE = Math.cos(MAX_CLIMBABLE_SLOPE_RAD);

export type ContactBodyKind =
  | 'none'
  | 'terrain'
  | 'ramp'
  | 'hazard'
  | 'creature'
  | 'structure'
  | 'deck';

export const MAX_CONTACT_EVENTS_PER_STEP = 16;

export interface ContactEvent {
  kind: ContactBodyKind;
  poolIndex: number;
  posX: number;
  posY: number;
  posZ: number;
  /** Outward surface normal pointing toward the skier. */
  normalX: number;
  normalY: number;
  normalZ: number;
  /** Relative closing speed into the surface along -normal (m/s, >= 0). */
  impactSpeed: number;
}

export interface WorldMoveRequest {
  dt: number;
  posX: number;
  posY: number;
  posZ: number;
  velX: number;
  velY: number;
  velZ: number;
  gravityY: number;
  /** Downward step distance for floor adhesion; set 0 when detaching over crests or launching off ramps. */
  stickToFloorStepDownM: number;
  /** Optional tiny inward normal seating speed (m/s) when adhering to gentle convex snow slopes. */
  seatBiasMps: number;
  seatNormalX: number;
  seatNormalY: number;
  seatNormalZ: number;
  collideHazards: boolean;
  collideCreatures: boolean;
  isWipeoutTumble: boolean;
  syncPositionFirst: boolean;
  /** Per-step dynamic max climbable slope angle (rad) applied to Jolt CharacterVirtual. */
  maxSlopeAngleRad: number;
}

export interface WorldMoveResult {
  posX: number;
  posY: number;
  posZ: number;
  velX: number;
  velY: number;
  velZ: number;
  isSupported: boolean;
  onSteepGround: boolean;
  groundNormalX: number;
  groundNormalY: number;
  groundNormalZ: number;
  groundKind: ContactBodyKind;
  groundPoolIndex: number;
  wallHit: boolean;
  wallNormalX: number;
  wallNormalY: number;
  wallNormalZ: number;
  wallImpactSpeed: number;
  contactCount: number;
  readonly contacts: readonly ContactEvent[];
}

export interface HeightPatchNormalOut {
  valid: boolean;
  normalX: number;
  normalY: number;
  normalZ: number;
  heightY: number;
  nearSteepCrease?: boolean;
}

export function createWorldMoveRequest(): WorldMoveRequest {
  return {
    dt: 1 / 60,
    posX: 0,
    posY: 0,
    posZ: 0,
    velX: 0,
    velY: 0,
    velZ: 0,
    gravityY: -22,
    stickToFloorStepDownM: 0.35,
    seatBiasMps: 0,
    seatNormalX: 0,
    seatNormalY: 1,
    seatNormalZ: 0,
    collideHazards: true,
    collideCreatures: true,
    isWipeoutTumble: false,
    syncPositionFirst: false,
    maxSlopeAngleRad: MAX_CLIMBABLE_SLOPE_RAD,
  };
}

export function createWorldMoveResult(): WorldMoveResult {
  const contacts: ContactEvent[] = [];
  for (let i = 0; i < MAX_CONTACT_EVENTS_PER_STEP; i++) {
    contacts.push({
      kind: 'none',
      poolIndex: -1,
      posX: 0,
      posY: 0,
      posZ: 0,
      normalX: 0,
      normalY: 1,
      normalZ: 0,
      impactSpeed: 0,
    });
  }
  return {
    posX: 0,
    posY: 0,
    posZ: 0,
    velX: 0,
    velY: 0,
    velZ: 0,
    isSupported: false,
    onSteepGround: false,
    groundNormalX: 0,
    groundNormalY: 1,
    groundNormalZ: 0,
    groundKind: 'none',
    groundPoolIndex: -1,
    wallHit: false,
    wallNormalX: 0,
    wallNormalY: 1,
    wallNormalZ: 0,
    wallImpactSpeed: 0,
    contactCount: 0,
    contacts,
  };
}

export function createHeightPatchNormalOut(): HeightPatchNormalOut {
  return {
    valid: false,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    heightY: 0,
    nearSteepCrease: false,
  };
}

/**
 * Clean Layer B contact/collision interface isolating Layer A (`SkiPhysics` / `SkiDynamics`)
 * from the underlying 3D physics engine (Jolt Physics WASM).
 * Strictly headless, zero Three.js/DOM, zero hot-loop heap allocations.
 */
export interface WorldContactSolver {
  readonly capsuleRadius: number;
  readonly capsulePadding: number;

  syncWorld(
    skierX: number,
    skierY: number,
    skierZ: number,
    dt: number,
    terrain: TerrainFieldView,
    pools: EntityPools,
    forceTerrainRefresh?: boolean,
  ): void;

  /**
   * Fast O(1) normal/height lookup inside the cached rolling terrain height patch
   * used by Layer A for dt-invariant convex crest detachment without extra terrain queries.
   */
  samplePatchNormal(wx: number, wz: number, out: HeightPatchNormalOut): HeightPatchNormalOut;

  /**
   * Optional ray-clamped normal/height lookup clipped strictly inside the valid interior patch bounds
   * along segment `(fromX, fromZ) -> (toX, toZ)` for high-speed OOB crest checks.
   */
  samplePatchNormalClamped?(
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number,
    out: HeightPatchNormalOut,
  ): HeightPatchNormalOut;

  /**
   * Optional C0-continuous bilinear vertex-normal lookup over the rolling height patch.
   * Sets `out.nearSteepCrease = true` (and `out.valid = false`) whenever any cell in the
   * surrounding 3x3 neighborhood contains a triangle steeper than `minClimbableNormalY`.
   */
  samplePatchSmoothNormal?(
    wx: number,
    wz: number,
    minClimbableNormalY: number,
    out: HeightPatchNormalOut,
  ): HeightPatchNormalOut;

  stepCharacter(req: WorldMoveRequest, out: WorldMoveResult): void;

  teleportCharacter(
    posX: number,
    posY: number,
    posZ: number,
    velX: number,
    velY: number,
    velZ: number,
  ): void;

  shiftOrigin(dx: number, dy: number, dz: number): void;

  onPoolSlotRemoved?(kind: PoolPruneKind, removedIdx: number, movedFromIdx: number): void;

  finalizePoolsPruned?(pools: EntityPools): void;

  onPoolsPruned(): void;

  reset(): void;

  dispose(): void;
}
