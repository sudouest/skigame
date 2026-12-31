import type JoltNS from 'jolt-physics/wasm';
import { getHazardDef } from '../../content/hazards';
import { clamp, degToRad } from '../../core/math';
import {
  DECK_MIN_GUARDRAIL_HEIGHT_M,
  DECK_MIN_SLAB_THICKNESS_M,
  getDeckCamberM,
  MACRO_SPINE_QUERY_PAD_M,
  SNOW_BRIDGE_APRON_DROP_M,
  SNOW_BRIDGE_APRON_FLARE_M,
  type SpineView,
  type TerrainFieldView,
} from '../contracts';
import {
  MAX_CREATURES,
  MAX_DECKS,
  MAX_HAZARDS,
  MAX_RAMPS,
  MAX_STRUCTURES,
  type EntityPools,
} from '../entityPools';
import { DisposableScope, type JoltModule, type JoltRuntime, type JoltWorldSlot } from './joltRuntime';
import {
  COS_MAX_CLIMBABLE_SLOPE,
  MAX_CLIMBABLE_SLOPE_DEG,
  MAX_CLIMBABLE_SLOPE_RAD,
  MAX_CONTACT_EVENTS_PER_STEP,
  type ContactBodyKind,
  type HeightPatchNormalOut,
  type PoolPruneKind,
  type WorldContactSolver,
  type WorldMoveRequest,
  type WorldMoveResult,
} from './worldContactSolver';

export { COS_MAX_CLIMBABLE_SLOPE, MAX_CLIMBABLE_SLOPE_DEG, MAX_CLIMBABLE_SLOPE_RAD };

export const HF_SAMPLES = 64;
export const HF_STEP_M = 0.5;
export const HF_HALF_SPAN_M = ((HF_SAMPLES - 1) * HF_STEP_M) * 0.5; // 15.75 m
// Recenter when skier drifts > 5.5m from patch center (with +2.0m travel lead -> ~7.5m stride, >= 2.25m inside [16..48],
// keeping the active [16..48] (-7.75m..+8.25m) window predominantly on-piste & uploading only 36x36 via SetHeights!)
export const HF_RECENTER_DIST_M = 5.5;
const HF_FORWARD_LEAD_M = 2.0;
const HF_MIN_HEIGHT = -128;
const HF_MAX_HEIGHT = 128;

// Lattice alignment step (2.0m = 4 fine cells) so Jolt's mBlockSize = 2 blocks stay bit-aligned across shifts
const PATCH_SNAP_M = 2.0;
const INNER_PATCH_MIN = 16; // -7.75m (multiple of 4 & mBlockSize=2 so sub-rect SetHeights aligns cleanly!)
const INNER_PATCH_MAX = 48; // +8.25m (33x33 uniform exact 0.5m active interior, stays predominantly on-piste!)
const SUBRECT_START = INNER_PATCH_MIN - 2; // 14 (even -> matches mBlockSize = 2; includes clamped inner apron [14,15])
const SUBRECT_COUNT = INNER_PATCH_MAX - INNER_PATCH_MIN + 4; // 36 (covers [14..49], even, 1296 floats vs 4096 = 3.16x faster!)
// 2D gradient magnitude threshold on fine 0.5m grid for steep-slope listener activation (> 40 deg at ANY angle)
const STEEP_GRAD_SQ_05M = 0.176; // (0.5 * tan(40 deg))^2
const HEIGHT_CACHE_DIM = 64;
const HEIGHT_CACHE_MASK = HEIGHT_CACHE_DIM - 1;
const HEIGHT_CACHE_SIZE = HEIGHT_CACHE_DIM * HEIGHT_CACHE_DIM;
const PREFETCH_START_DIST_M = 2.0;
const PREFETCH_BUDGET_CELLS = 96;
const MIN_WALL_IMPACT_SPEED_MPS = 0.25;
const MIN_DYNAMIC_SLOPE_RAD = degToRad(30);
const MAX_DYNAMIC_SLOPE_RAD = degToRad(74);

const BUBBLE_ENTER_RADIUS_M = 50.0;
const BUBBLE_ENTER_RADIUS_SQ = BUBBLE_ENTER_RADIUS_M * BUBBLE_ENTER_RADIUS_M;
const BUBBLE_EXIT_RADIUS_M = 60.0;
const BUBBLE_EXIT_RADIUS_SQ = BUBBLE_EXIT_RADIUS_M * BUBBLE_EXIT_RADIUS_M;
const BUBBLE_RESYNC_DIST_M = 4.0;
const BUBBLE_RESYNC_DIST_SQ = BUBBLE_RESYNC_DIST_M * BUBBLE_RESYNC_DIST_M;
const LISTENER_PROXIMITY_M = 8.0;

const KIND_NONE = 0;
const KIND_TERRAIN = 1;
const KIND_RAMP = 2;
const KIND_HAZARD = 3;
const KIND_CREATURE = 4;
const KIND_STRUCTURE = 5;
const KIND_DECK = 6;

const KIND_TABLE: readonly ContactBodyKind[] = [
  'none',
  'terrain',
  'ramp',
  'hazard',
  'creature',
  'structure',
  'deck',
];

const RAMP_SKIRT_DEPTH_M = 0.45;
const MAX_BUBBLE_BODIES = 192;
const MAX_SHAPE_CACHE_ENTRIES = 128;
const BODY_ID_INDEX_MASK = 0x7fffff;

interface BubbleBodySlot {
  active: boolean;
  kindCode: number;
  poolIndex: number;
  bodyId: JoltNS.BodyID | null;
  bodyIndex: number;
  posX: number;
  posY: number;
  posZ: number;
  halfHeightY: number;
  boundingRadius: number;
}

export interface JoltContactSolverOptions {
  readonly skierRadius?: number;
  readonly skierHeight?: number;
}

/**
 * Quarantined Layer B Jolt Physics WASM adapter.
 * ALL raw Jolt calls, RefTarget lifecycles, `_webidl_malloc` buffers, and C++ ownership
 * traps live strictly inside `src/sim/physics/`.
 */
export class JoltContactSolver implements WorldContactSolver {
  readonly capsuleRadius: number;
  readonly capsulePadding: number;

  private readonly runtime: JoltRuntime;
  private readonly jolt: JoltModule;
  private readonly bi: JoltNS.BodyInterface;
  private readonly worldSlot: JoltWorldSlot;
  private readonly scope: DisposableScope;

  // Rolling 64x64 @ 0.5m HeightFieldShape + persistent WebIDL float buffer
  private readonly hfShape: JoltNS.HeightFieldShape;
  private readonly hfBodyId: JoltNS.BodyID;
  private readonly heightsPtr: number;
  private readonly heightsMemRef: JoltNS.FloatMemRef;
  private patchHeights = new Float32Array(HF_SAMPLES * HF_SAMPLES);
  private patchHeightsScratch = new Float32Array(HF_SAMPLES * HF_SAMPLES);
  private readonly heightCacheAbsY = new Float64Array(HEIGHT_CACHE_SIZE);
  private readonly heightCacheKeyX = new Int32Array(HEIGHT_CACHE_SIZE).fill(0x7fffffff);
  private readonly heightCacheKeyZ = new Int32Array(HEIGHT_CACHE_SIZE).fill(0x7fffffff);
  private readonly heightCacheRev = new Int32Array(HEIGHT_CACHE_SIZE).fill(-1);
  private heightCacheEpoch = 1;
  private readonly spinesScratch: SpineView[] = [];
  private patchInitialized = false;
  private patchCenterAbsX = 0;
  private patchCenterAbsZ = 0;
  private patchCenterX = 0;
  private patchCenterY = 0;
  private patchCenterZ = 0;
  private lastFieldRevision = -1;
  private hfRefreshCount = 0;
  private prevSyncSkierX = NaN;
  private prevSyncSkierZ = NaN;
  private moveDirX = 0;
  private moveDirZ = -1;

  // Skier CharacterVirtual + filters + listener
  private readonly character: JoltNS.CharacterVirtual;
  private readonly contactListener: JoltNS.CharacterContactListenerJS;
  private listenerAttached = false;
  private readonly bpFilter: JoltNS.DefaultBroadPhaseLayerFilter;
  private readonly objFilter: JoltNS.DefaultObjectLayerFilter;
  private readonly bodyFilter: JoltNS.BodyFilter;
  private readonly shapeFilter: JoltNS.ShapeFilter;

  // Reusable math scratch (zero hot-loop WASM allocations)
  private readonly zeroVec3: JoltNS.Vec3;
  private readonly scratchVec3: JoltNS.Vec3;
  private readonly scratchVec3B: JoltNS.Vec3;
  private readonly scratchRVec3: JoltNS.RVec3;
  private readonly scratchQuat: JoltNS.Quat;
  private readonly identityQuat: JoltNS.Quat;

  // Active local 50-60m body bubble + O(1) bodyIndex metadata tables
  private readonly bodyKindByIndex: Uint8Array;
  private readonly bodyPoolIdxByIndex: Int32Array;
  private readonly shapeCache = new Map<string, JoltNS.Shape>();
  private readonly bubbleSlots: BubbleBodySlot[] = [];
  private readonly freeBubbleSlotIndices: number[] = [];
  private readonly activeBubbleIndices: number[] = [];
  private readonly hazardSlotToBubble = new Int32Array(MAX_HAZARDS).fill(-1);
  private readonly rampSlotToBubble = new Int32Array(MAX_RAMPS).fill(-1);
  private readonly creatureSlotToBubble = new Int32Array(MAX_CREATURES).fill(-1);
  private readonly structureSlotToBubble = new Int32Array(MAX_STRUCTURES).fill(-1);
  private readonly deckSlotToBubble = new Int32Array(MAX_DECKS).fill(-1);
  private lastBubbleSyncX = NaN;
  private lastBubbleSyncZ = NaN;
  private lastHazardCount = -1;
  private lastRampCount = -1;
  private lastCreatureCount = -1;
  private lastStructureCount = -1;
  private lastDeckCount = -1;
  private prunedBodiesRemoved = 0;
  private hasNearbyObstacle = false;
  private patchHasSteepSlope = false;

  // Per-step callback context (mutated in place, zero closures/wrappers allocated per step)
  private currentPools: EntityPools | null = null;
  private currentResult: WorldMoveResult | null = null;
  private activeCollideHazards = true;
  private activeCollideCreatures = true;
  private activeIsWipeoutTumble = false;
  private activeMaxSlopeAngleRad = MAX_CLIMBABLE_SLOPE_RAD;
  private activeCosMaxSlope = COS_MAX_CLIMBABLE_SLOPE;
  private preStepVelX = 0;
  private preStepVelY = 0;
  private preStepVelZ = 0;
  private disposed = false;

  constructor(runtime: JoltRuntime, options: JoltContactSolverOptions = {}) {
    this.runtime = runtime;
    this.jolt = runtime.jolt;
    this.bi = runtime.bodyInterface;
    this.worldSlot = runtime.acquireWorldSlot();
    this.scope = new DisposableScope(this.jolt);

    const J = this.jolt;
    const maxBodies = runtime.maxBodies;

    // Idempotent slot release safety net so even an early constructor throw never leaks worldSlot
    this.scope.onDispose(() => {
      this.runtime.releaseWorldSlot(this.worldSlot);
    });

    this.bodyKindByIndex = new Uint8Array(maxBodies);
    this.bodyPoolIdxByIndex = new Int32Array(maxBodies).fill(-1);

    for (let i = 0; i < MAX_BUBBLE_BODIES; i++) {
      this.bubbleSlots.push({
        active: false,
        kindCode: KIND_NONE,
        poolIndex: -1,
        bodyId: null,
        bodyIndex: -1,
        posX: 0,
        posY: 0,
        posZ: 0,
        halfHeightY: 0,
        boundingRadius: 0,
      });
      this.freeBubbleSlotIndices.push(MAX_BUBBLE_BODIES - 1 - i);
    }

    // Reusable WASM math scratch vectors/quaternions
    this.zeroVec3 = this.scope.track(new J.Vec3(0, 0, 0));
    this.scratchVec3 = this.scope.track(new J.Vec3(0, 0, 0));
    this.scratchVec3B = this.scope.track(new J.Vec3(0, 0, 0));
    this.scratchRVec3 = this.scope.track(new J.RVec3(0, 0, 0));
    this.scratchQuat = this.scope.track(new J.Quat(0, 0, 0, 1));
    this.identityQuat = this.scope.track(new J.Quat(0, 0, 0, 1));

    // Release cached shapes in strict LIFO order during teardown so no stale refs linger.
    this.scope.onDispose(() => {
      this.releaseShapeCache();
    });

    // 1. Build persistent rolling 64x64 @ 0.5m HeightFieldShape
    this.heightsPtr = this.scope.trackAlloc(J._webidl_malloc(HF_SAMPLES * HF_SAMPLES * 4));
    this.heightsMemRef = J.wrapPointer(this.heightsPtr, J.FloatMemRef);

    const hfSettings = new J.HeightFieldShapeSettings();
    hfSettings.mOffset.Set(-HF_HALF_SPAN_M, 0, -HF_HALF_SPAN_M);
    hfSettings.mScale.Set(HF_STEP_M, 1.0, HF_STEP_M);
    hfSettings.mSampleCount = HF_SAMPLES;
    hfSettings.mBlockSize = 2;
    hfSettings.mBitsPerSample = 8;
    hfSettings.mMinHeightValue = HF_MIN_HEIGHT;
    hfSettings.mMaxHeightValue = HF_MAX_HEIGHT;
    hfSettings.mHeightSamples.resize(HF_SAMPLES * HF_SAMPLES);
    const initPtr = J.getPointer(hfSettings.mHeightSamples.data());
    J.HEAPF32.fill(0, initPtr >> 2, (initPtr >> 2) + HF_SAMPLES * HF_SAMPLES);

    const hfResult = hfSettings.Create();
    if (!hfResult.IsValid()) {
      const err = hfResult.GetError().c_str();
      hfResult.Clear();
      J.destroy(hfSettings);
      this.scope.dispose();
      throw new Error(`Failed to create Jolt HeightFieldShape: ${err}`);
    }
    this.hfShape = J.castObject(hfResult.Get(), J.HeightFieldShape);
    this.hfShape.AddRef();
    hfResult.Clear();
    J.destroy(hfSettings);
    this.scope.trackRef(this.hfShape);

    // Attach our HeightFieldShape to the slot's persistent terrainBodyId (0 B leak across lifecycles!)
    this.hfBodyId = this.worldSlot.terrainBodyId;
    this.bi.SetShape(this.hfBodyId, this.hfShape, false, J.EActivation_DontActivate);
    this.bi.SetPosition(this.hfBodyId, this.scratchRVec3, J.EActivation_DontActivate);
    const hfIdx = this.hfBodyId.GetIndex();
    this.bodyKindByIndex[hfIdx] = KIND_TERRAIN;
    this.bodyPoolIdxByIndex[hfIdx] = -1;

    this.scope.onDispose(() => {
      this.clearBubbleBodies();
      const idx = this.hfBodyId.GetIndex();
      this.bodyKindByIndex[idx] = KIND_NONE;
      this.bodyPoolIdxByIndex[idx] = -1;
      // Swap terrainBodyId back to emptyTerrainShape BEFORE hfShape.Release() runs in LIFO order
      this.runtime.releaseWorldSlot(this.worldSlot);
    });

    // 2. Build CharacterVirtual (capsule foot-anchored at character.GetPosition())
    const capRadius = clamp(options.skierRadius ?? 0.45, 0.3, 0.55);
    const capPadding = 0.02;
    this.capsuleRadius = capRadius;
    this.capsulePadding = capPadding;
    const skierHeight = Math.max(capRadius * 2 + 0.1, options.skierHeight ?? 1.7);
    const capHalfHeight = Math.max(0.05, skierHeight * 0.5 - capRadius);
    const capShape = new J.CapsuleShape(capHalfHeight, capRadius);
    capShape.AddRef();
    this.scope.trackRef(capShape);

    const cvSettings = new J.CharacterVirtualSettings();
    cvSettings.mShape = capShape;
    cvSettings.mMaxSlopeAngle = MAX_CLIMBABLE_SLOPE_RAD;
    cvSettings.mShapeOffset.Set(0, capHalfHeight + capRadius, 0);
    cvSettings.mCharacterPadding = capPadding;
    cvSettings.mCollisionTolerance = 0.005;
    cvSettings.mPredictiveContactDistance = 0.1;
    cvSettings.mMaxCollisionIterations = 3;
    cvSettings.mMaxConstraintIterations = 8;
    cvSettings.mPenetrationRecoverySpeed = 1.0;
    cvSettings.mBackFaceMode = J.EBackFaceMode_IgnoreBackFaces;

    this.character = this.scope.track(
      new J.CharacterVirtual(
        cvSettings,
        this.scratchRVec3,
        this.identityQuat,
        runtime.physicsSystem,
      ),
    );
    J.destroy(cvSettings);

    // 3. Filters (no stair-stepping so skis never hop onto boulders/walls)
    this.bpFilter = this.scope.track(
      new J.DefaultBroadPhaseLayerFilter(
        runtime.joltInterface.GetObjectVsBroadPhaseLayerFilter(),
        this.worldSlot.movingLayer,
      ),
    );
    this.objFilter = this.scope.track(
      new J.DefaultObjectLayerFilter(
        runtime.joltInterface.GetObjectLayerPairFilter(),
        this.worldSlot.movingLayer,
      ),
    );
    this.bodyFilter = this.scope.track(new J.BodyFilter());
    this.shapeFilter = this.scope.track(new J.ShapeFilter());

    // 4. CharacterContactListenerJS reading WASM HEAPU32/HEAPF32 directly (zero wrapPointer overhead!)
    const heapU32 = J.HEAPU32;
    const heapF32 = J.HEAPF32;
    const bodyKinds = this.bodyKindByIndex;
    const bodyPoolIdxs = this.bodyPoolIdxByIndex;

    this.contactListener = this.scope.track(new J.CharacterContactListenerJS());
    this.contactListener.OnAdjustBodyVelocity = () => {};
    this.contactListener.OnCharacterContactValidate = () => false;
    this.contactListener.OnContactRemoved = () => {};
    this.contactListener.OnCharacterContactAdded = () => {};
    this.contactListener.OnCharacterContactPersisted = () => {};
    this.contactListener.OnCharacterContactRemoved = () => {};
    this.contactListener.OnCharacterContactSolve = () => {};

    this.contactListener.OnContactValidate = (_charPtr, bodyIdPtr) => {
      const bIdx = heapU32[bodyIdPtr >> 2]! & BODY_ID_INDEX_MASK;
      if (bIdx >= maxBodies) return false;
      const kindCode = bodyKinds[bIdx]!;
      if (
        kindCode === KIND_TERRAIN ||
        kindCode === KIND_RAMP ||
        kindCode === KIND_STRUCTURE ||
        kindCode === KIND_DECK
      ) {
        return true;
      }
      if (kindCode === KIND_HAZARD) {
        if (!this.activeCollideHazards) return false;
        if (!this.activeIsWipeoutTumble) {
          const poolIdx = bodyPoolIdxs[bIdx]!;
          if (this.currentPools && poolIdx >= 0 && this.currentPools.hazards.triggered[poolIdx] !== 0) {
            return false;
          }
        }
        return true;
      }
      if (kindCode === KIND_CREATURE) {
        return this.activeCollideCreatures;
      }
      return false;
    };

    const pushContact = (
      out: WorldMoveResult,
      kindCode: number,
      poolIdx: number,
      posPtr: number,
      nx: number,
      ny: number,
      nz: number,
      impactSpeed: number,
    ): void => {
      if (kindCode === KIND_TERRAIN) {
        if (ny >= this.activeCosMaxSlope) return;
        if (!out.wallHit || impactSpeed >= out.wallImpactSpeed) {
          out.wallHit = true;
          out.wallNormalX = nx;
          out.wallNormalY = ny;
          out.wallNormalZ = nz;
          out.wallImpactSpeed = Math.max(out.wallImpactSpeed, impactSpeed);
        }
      }
      // Note: KIND_DECK is explicitly excluded from out.wallHit so >= 0.55m bridge curbs guide smoothly!

      const kind = KIND_TABLE[kindCode]!;
      const pBase = posPtr >> 2;
      const px = heapF32[pBase]!;
      const py = heapF32[pBase + 1]!;
      const pz = heapF32[pBase + 2]!;

      for (let i = 0; i < out.contactCount; i++) {
        const c = out.contacts[i]!;
        if (c.kind === kind && c.poolIndex === poolIdx) {
          if (impactSpeed >= c.impactSpeed) {
            c.posX = px;
            c.posY = py;
            c.posZ = pz;
            c.normalX = nx;
            c.normalY = ny;
            c.normalZ = nz;
            c.impactSpeed = impactSpeed;
          }
          return;
        }
      }
      if (out.contactCount < MAX_CONTACT_EVENTS_PER_STEP) {
        const c = out.contacts[out.contactCount++]!;
        c.kind = kind;
        c.poolIndex = poolIdx;
        c.posX = px;
        c.posY = py;
        c.posZ = pz;
        c.normalX = nx;
        c.normalY = ny;
        c.normalZ = nz;
        c.impactSpeed = impactSpeed;
      }
    };

    // NOTE: JoltJS.h:690 negates inContactNormal in OnContactAdded / OnContactPersisted!
    // Skip KIND_TERRAIN here (0 m/s predictive trailing-edge touches are not wall impacts);
    // OnContactSolve reports every real steep terrain constraint with its exact closing speed.
    const onAddedOrPersisted = (_c: number, bodyIdPtr: number, _sub: number, posPtr: number, normPtr: number): void => {
      const out = this.currentResult;
      if (!out) return;
      const bIdx = heapU32[bodyIdPtr >> 2]! & BODY_ID_INDEX_MASK;
      if (bIdx >= maxBodies) return;
      const kindCode = bodyKinds[bIdx]!;
      if (kindCode === KIND_NONE || kindCode === KIND_TERRAIN) return;
      const nBase = normPtr >> 2;
      pushContact(
        out,
        kindCode,
        bodyPoolIdxs[bIdx]!,
        posPtr,
        -heapF32[nBase]!,
        -heapF32[nBase + 1]!,
        -heapF32[nBase + 2]!,
        0,
      );
    };

    this.contactListener.OnContactAdded = onAddedOrPersisted;
    this.contactListener.OnContactPersisted = onAddedOrPersisted;

    // Verified: OnContactSolve receives positive outward surface normal + contact/character velocities
    this.contactListener.OnContactSolve = (
      _c,
      bodyIdPtr,
      _sub,
      posPtr,
      normPtr,
      contactVelPtr,
      _matPtr,
      charVelPtr,
    ) => {
      const out = this.currentResult;
      if (!out) return;
      const bIdx = heapU32[bodyIdPtr >> 2]! & BODY_ID_INDEX_MASK;
      if (bIdx >= maxBodies) return;
      const kindCode = bodyKinds[bIdx]!;
      if (kindCode === KIND_NONE) return;

      const nBase = normPtr >> 2;
      const ny = heapF32[nBase + 1]!;
      if (kindCode === KIND_TERRAIN && ny >= this.activeCosMaxSlope) return;

      const nx = heapF32[nBase]!;
      const nz = heapF32[nBase + 2]!;
      const cvBase = contactVelPtr >> 2;
      const cvx = heapF32[cvBase]!;
      const cvy = heapF32[cvBase + 1]!;
      const cvz = heapF32[cvBase + 2]!;
      const vBase = charVelPtr >> 2;
      const rvx = heapF32[vBase]! - cvx;
      const rvy = heapF32[vBase + 1]! - cvy;
      const rvz = heapF32[vBase + 2]! - cvz;
      const relDotNInst = rvx * nx + rvy * ny + rvz * nz;
      const relDotNPre =
        (this.preStepVelX - cvx) * nx +
        (this.preStepVelY - cvy) * ny +
        (this.preStepVelZ - cvz) * nz;
      const impactSpeed = Math.max(0, -relDotNInst, -relDotNPre);
      if (kindCode === KIND_TERRAIN && impactSpeed <= MIN_WALL_IMPACT_SPEED_MPS) return;

      pushContact(out, kindCode, bodyPoolIdxs[bIdx]!, posPtr, nx, ny, nz, impactSpeed);
    };

    this.character.SetListener(this.contactListener);
    this.listenerAttached = true;
    this.scope.onDispose(() => {
      this.character.SetListener(null as unknown as JoltNS.CharacterContactListener);
      this.listenerAttached = false;
    });
  }

  syncWorld(
    skierX: number,
    skierY: number,
    skierZ: number,
    dt: number,
    terrain: TerrainFieldView,
    pools: EntityPools,
    forceTerrainRefresh = false,
  ): void {
    if (this.disposed) return;
    this.currentPools = pools;

    // Track horizontal travel direction to lead patch center forward (cuts refreshes while keeping >= 6.25m margin)
    if (!Number.isNaN(this.prevSyncSkierX)) {
      const mdx = skierX - this.prevSyncSkierX;
      const mdz = skierZ - this.prevSyncSkierZ;
      const mLen = Math.hypot(mdx, mdz);
      if (mLen > 0.05 && mLen < 12.0) {
        this.moveDirX = mdx / mLen;
        this.moveDirZ = mdz / mLen;
      }
    }
    this.prevSyncSkierX = skierX;
    this.prevSyncSkierZ = skierZ;

    // Scan all dirtyRects from 0 whenever fieldRevision changes (rects is small & ackDirtyRects() clears it)
    let dirtyOverlapsPatch = false;
    let dirtyOverlapsCache = false;
    if (this.patchInitialized && terrain.fieldRevision !== this.lastFieldRevision) {
      const rects = terrain.dirtyRects;
      if (rects.length === 0) {
        dirtyOverlapsPatch = true;
        dirtyOverlapsCache = true;
      } else {
        const minX = this.patchCenterAbsX - HF_HALF_SPAN_M - PATCH_SNAP_M;
        const maxX = this.patchCenterAbsX + HF_HALF_SPAN_M + PATCH_SNAP_M;
        const minZ = this.patchCenterAbsZ - HF_HALF_SPAN_M - PATCH_SNAP_M;
        const maxZ = this.patchCenterAbsZ + HF_HALF_SPAN_M + PATCH_SNAP_M;
        const cachePad = HF_HALF_SPAN_M + PATCH_SNAP_M + 16;
        const cMinX = this.patchCenterAbsX - cachePad;
        const cMaxX = this.patchCenterAbsX + cachePad;
        const cMinZ = this.patchCenterAbsZ - cachePad;
        const cMaxZ = this.patchCenterAbsZ + cachePad;
        for (let i = 0; i < rects.length; i++) {
          const r = rects[i]!;
          if (r.maxAbsX >= cMinX && r.minAbsX <= cMaxX && r.maxAbsZ >= cMinZ && r.minAbsZ <= cMaxZ) {
            dirtyOverlapsCache = true;
            if (r.maxAbsX >= minX && r.minAbsX <= maxX && r.maxAbsZ >= minZ && r.minAbsZ <= maxZ) {
              dirtyOverlapsPatch = true;
              break;
            }
          }
        }
      }
      if (dirtyOverlapsCache) {
        this.invalidateHeightCache();
      }
      if (!dirtyOverlapsPatch) {
        this.lastFieldRevision = terrain.fieldRevision;
      }
    }

    // 1. Update rolling 64x64 @ 0.5m HeightFieldShape when skier moves > HF_RECENTER_DIST_M
    const needHeightRefresh =
      forceTerrainRefresh ||
      !this.patchInitialized ||
      dirtyOverlapsPatch ||
      Math.abs(skierX - this.patchCenterX) > HF_RECENTER_DIST_M ||
      Math.abs(skierZ - this.patchCenterZ) > HF_RECENTER_DIST_M ||
      Math.abs(skierY - this.patchCenterY) > 64.0;

    if (needHeightRefresh) {
      try {
        this.updateHeightFieldPatch(
          skierX,
          skierY,
          skierZ,
          terrain,
          forceTerrainRefresh || dirtyOverlapsPatch,
        );
      } finally {
        this.spinesScratch.length = 0;
      }
    } else if (
      this.patchInitialized &&
      (Math.abs(skierX - this.patchCenterX) > PREFETCH_START_DIST_M ||
        Math.abs(skierZ - this.patchCenterZ) > PREFETCH_START_DIST_M)
    ) {
      try {
        this.prefetchHeightCache(skierX, skierZ, terrain);
      } finally {
        this.spinesScratch.length = 0;
      }
    }

    // 2. Sync active 50-60m static body bubble (hazards, ramps, structures, decks)
    const poolCountChanged =
      pools.hazards.count !== this.lastHazardCount ||
      pools.ramps.count !== this.lastRampCount ||
      pools.structures.count !== this.lastStructureCount ||
      pools.decks.count !== this.lastDeckCount;
    const dxB = skierX - this.lastBubbleSyncX;
    const dzB = skierZ - this.lastBubbleSyncZ;
    if (
      poolCountChanged ||
      Number.isNaN(this.lastBubbleSyncX) ||
      dxB * dxB + dzB * dzB >= BUBBLE_RESYNC_DIST_SQ
    ) {
      this.syncStaticBubble(skierX, skierZ, pools);
      this.lastBubbleSyncX = skierX;
      this.lastBubbleSyncZ = skierZ;
      this.lastHazardCount = pools.hazards.count;
      this.lastRampCount = pools.ramps.count;
      this.lastStructureCount = pools.structures.count;
      this.lastDeckCount = pools.decks.count;
    }

    // 3. Always sync patrolling creature bubble (bears can approach a stationary skier)
    //    and update kinematic creature poses & velocities every tick
    if (pools.creatures.count > 0 || this.lastCreatureCount > 0) {
      this.syncCreatureBubble(skierX, skierZ, pools);
      this.lastCreatureCount = pools.creatures.count;
    }
    this.updateActiveCreatures(dt, pools);

    // 4. Fast proximity flag: only attach CharacterContactListenerJS when near obstacles/steep terrain
    let nearObs = false;
    for (let i = 0; i < this.activeBubbleIndices.length; i++) {
      const slot = this.bubbleSlots[this.activeBubbleIndices[i]!]!;
      const dx = slot.posX - skierX;
      const dz = slot.posZ - skierZ;
      const prox = LISTENER_PROXIMITY_M + slot.boundingRadius;
      if (dx * dx + dz * dz <= prox * prox) {
        nearObs = true;
        break;
      }
    }
    this.hasNearbyObstacle = nearObs;
  }

  samplePatchNormal(wx: number, wz: number, out: HeightPatchNormalOut): HeightPatchNormalOut {
    if (!this.patchInitialized) {
      out.valid = false;
      return out;
    }
    const fx = (wx - this.patchCenterX + HF_HALF_SPAN_M) / HF_STEP_M;
    const fz = (wz - this.patchCenterZ + HF_HALF_SPAN_M) / HF_STEP_M;
    if (
      fx < INNER_PATCH_MIN ||
      fx > INNER_PATCH_MAX - 1 ||
      fz < INNER_PATCH_MIN ||
      fz > INNER_PATCH_MAX - 1
    ) {
      out.valid = false;
      return out;
    }
    return this.evalPatchNormalAtFrac(fx, fz, out);
  }

  samplePatchNormalClamped(
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number,
    out: HeightPatchNormalOut,
  ): HeightPatchNormalOut {
    if (!this.patchInitialized) {
      out.valid = false;
      return out;
    }
    const fx0 = (fromX - this.patchCenterX + HF_HALF_SPAN_M) / HF_STEP_M;
    const fz0 = (fromZ - this.patchCenterZ + HF_HALF_SPAN_M) / HF_STEP_M;
    const minB = INNER_PATCH_MIN;
    const maxB = INNER_PATCH_MAX - 1;
    if (fx0 < minB || fx0 > maxB || fz0 < minB || fz0 > maxB) {
      out.valid = false;
      return out;
    }
    const fx1 = (toX - this.patchCenterX + HF_HALF_SPAN_M) / HF_STEP_M;
    const fz1 = (toZ - this.patchCenterZ + HF_HALF_SPAN_M) / HF_STEP_M;
    const dx = fx1 - fx0;
    const dz = fz1 - fz0;
    let tMax = 1.0;
    if (dx > 1e-6) {
      tMax = Math.min(tMax, (maxB - fx0) / dx);
    } else if (dx < -1e-6) {
      tMax = Math.min(tMax, (minB - fx0) / dx);
    }
    if (dz > 1e-6) {
      tMax = Math.min(tMax, (maxB - fz0) / dz);
    } else if (dz < -1e-6) {
      tMax = Math.min(tMax, (minB - fz0) / dz);
    }
    tMax = clamp(tMax, 0, 1);
    const fx = clamp(fx0 + dx * tMax, minB, maxB);
    const fz = clamp(fz0 + dz * tMax, minB, maxB);
    return this.evalPatchNormalAtFrac(fx, fz, out);
  }

  private evalPatchNormalAtFrac(
    fx: number,
    fz: number,
    out: HeightPatchNormalOut,
  ): HeightPatchNormalOut {
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const h = this.patchHeights;

    const r0 = iz * HF_SAMPLES + ix;
    const r1 = r0 + HF_SAMPLES;
    const h00 = h[r0]!;
    const h10 = h[r0 + 1]!;
    const h01 = h[r1]!;
    const h11 = h[r1 + 1]!;
    const relY =
      (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;

    // Local cell gradient (0.5m exact span — never smears sharp cliff creases across 1.0m!)
    const dhdx = ((h10 - h00) * (1 - tz) + (h11 - h01) * tz) / HF_STEP_M;
    const dhdz = ((h01 - h00) * (1 - tx) + (h11 - h10) * tx) / HF_STEP_M;
    const invLen = 1 / Math.hypot(dhdx, 1, dhdz);

    out.valid = true;
    out.heightY = this.patchCenterY + relY;
    out.normalX = -dhdx * invLen;
    out.normalY = invLen;
    out.normalZ = -dhdz * invLen;
    return out;
  }

  samplePatchSmoothNormal(
    wx: number,
    wz: number,
    minClimbableNormalY: number,
    out: HeightPatchNormalOut,
  ): HeightPatchNormalOut {
    out.nearSteepCrease = false;
    if (!this.patchInitialized) {
      out.valid = false;
      return out;
    }
    const fx = (wx - this.patchCenterX + HF_HALF_SPAN_M) / HF_STEP_M;
    const fz = (wz - this.patchCenterZ + HF_HALF_SPAN_M) / HF_STEP_M;
    if (
      fx < INNER_PATCH_MIN ||
      fx > INNER_PATCH_MAX - 1 ||
      fz < INNER_PATCH_MIN ||
      fz > INNER_PATCH_MAX - 1
    ) {
      out.valid = false;
      return out;
    }

    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const h = this.patchHeights;

    const safeMinNy = clamp(minClimbableNormalY, 0.1, 0.9999);
    const maxGradSq =
      HF_STEP_M * HF_STEP_M * ((1 - safeMinNy * safeMinNy) / (safeMinNy * safeMinNy));

    // Bail out across the +/-2 cell gradient stencil footprint near steep creases
    // (checking both Jolt v00 -> v11 triangles per cell so half-cell cliffs never smear).
    const rScan0 = Math.max(INNER_PATCH_MIN, iz - 2);
    const rScan1 = Math.min(INNER_PATCH_MAX - 1, iz + 2);
    const cScan0 = Math.max(INNER_PATCH_MIN, ix - 2);
    const cScan1 = Math.min(INNER_PATCH_MAX - 1, ix + 2);
    for (let r = rScan0; r <= rScan1; r++) {
      const row0 = r * HF_SAMPLES;
      const row1 = row0 + HF_SAMPLES;
      for (let c = cScan0; c <= cScan1; c++) {
        const h00 = h[row0 + c]!;
        const h10 = h[row0 + c + 1]!;
        const h01 = h[row1 + c]!;
        const h11 = h[row1 + c + 1]!;
        const dhx0 = h10 - h00;
        const dhz0 = h01 - h00;
        const dhx1 = h11 - h01;
        const dhz1 = h11 - h10;
        if (dhx1 * dhx1 + dhz0 * dhz0 > maxGradSq || dhx0 * dhx0 + dhz1 * dhz1 > maxGradSq) {
          out.valid = false;
          out.nearSteepCrease = true;
          return out;
        }
      }
    }

    // Clamp neighbor indices to [INNER_PATCH_MIN, INNER_PATCH_MAX] so flat-clamped aprons never bias gradients.
    const invStep = 1 / HF_STEP_M;
    const c0L = ix > INNER_PATCH_MIN ? ix - 1 : INNER_PATCH_MIN;
    const c0R = ix + 1;
    const invX0 = invStep / (c0R - c0L);
    const c1L = ix;
    const c1R = ix + 1 < INNER_PATCH_MAX ? ix + 2 : INNER_PATCH_MAX;
    const invX1 = invStep / (c1R - c1L);

    const r0D = iz > INNER_PATCH_MIN ? iz - 1 : INNER_PATCH_MIN;
    const r0U = iz + 1;
    const invZ0 = invStep / (r0U - r0D);
    const r1D = iz;
    const r1U = iz + 1 < INNER_PATCH_MAX ? iz + 2 : INNER_PATCH_MAX;
    const invZ1 = invStep / (r1U - r1D);

    const row0 = iz * HF_SAMPLES;
    const row1 = row0 + HF_SAMPLES;
    const row0D = r0D * HF_SAMPLES;
    const row0U = r0U * HF_SAMPLES;
    const row1D = r1D * HF_SAMPLES;
    const row1U = r1U * HF_SAMPLES;

    const gx00 = (h[row0 + c0R]! - h[row0 + c0L]!) * invX0;
    const gz00 = (h[row0U + ix]! - h[row0D + ix]!) * invZ0;
    const gx10 = (h[row0 + c1R]! - h[row0 + c1L]!) * invX1;
    const gz10 = (h[row0U + ix + 1]! - h[row0D + ix + 1]!) * invZ0;
    const gx01 = (h[row1 + c0R]! - h[row1 + c0L]!) * invX0;
    const gz01 = (h[row1U + ix]! - h[row1D + ix]!) * invZ1;
    const gx11 = (h[row1 + c1R]! - h[row1 + c1L]!) * invX1;
    const gz11 = (h[row1U + ix + 1]! - h[row1D + ix + 1]!) * invZ1;

    const omtx = 1 - tx;
    const omtz = 1 - tz;
    const dhdx = (gx00 * omtx + gx10 * tx) * omtz + (gx01 * omtx + gx11 * tx) * tz;
    const dhdz = (gz00 * omtx + gz10 * tx) * omtz + (gz01 * omtx + gz11 * tx) * tz;

    const h00 = h[row0 + ix]!;
    const h10 = h[row0 + ix + 1]!;
    const h01 = h[row1 + ix]!;
    const h11 = h[row1 + ix + 1]!;
    const relY = (h00 * omtx + h10 * tx) * omtz + (h01 * omtx + h11 * tx) * tz;

    const invLen = 1 / Math.hypot(dhdx, 1, dhdz);
    out.valid = true;
    out.heightY = this.patchCenterY + relY;
    out.normalX = -dhdx * invLen;
    out.normalY = invLen;
    out.normalZ = -dhdz * invLen;
    return out;
  }

  stepCharacter(req: WorldMoveRequest, out: WorldMoveResult): void {
    if (this.disposed) return;

    const rawReqMax = Number.isFinite(req.maxSlopeAngleRad)
      ? req.maxSlopeAngleRad
      : MAX_CLIMBABLE_SLOPE_RAD;
    const reqMax = clamp(rawReqMax, MIN_DYNAMIC_SLOPE_RAD, MAX_DYNAMIC_SLOPE_RAD);
    if (Math.abs(reqMax - this.activeMaxSlopeAngleRad) > 1e-5) {
      this.character.SetMaxSlopeAngle(reqMax);
      this.activeMaxSlopeAngleRad = reqMax;
      this.activeCosMaxSlope = Math.cos(reqMax);
    }

    if (req.syncPositionFirst) {
      this.scratchRVec3.Set(req.posX, req.posY, req.posZ);
      this.character.SetPosition(this.scratchRVec3);
    }

    // Apply tiny inward normal seating bias when adhering to gentle convex snow so Update()
    // contacts the floor on pass 1 without invoking expensive StickToFloor() sweeps (~1.1s faster on 50km!)
    // Gate off whenever steep terrain is inside the patch to avoid biasing cliff/wall contacts.
    const useSeatBias =
      req.stickToFloorStepDownM > 0 && req.seatBiasMps > 0 && !this.patchHasSteepSlope;
    const seatVx = useSeatBias ? req.seatNormalX * req.seatBiasMps : 0;
    const seatVy = useSeatBias ? req.seatNormalY * req.seatBiasMps : 0;
    const seatVz = useSeatBias ? req.seatNormalZ * req.seatBiasMps : 0;

    this.scratchVec3.Set(req.velX - seatVx, req.velY - seatVy, req.velZ - seatVz);
    this.character.SetLinearVelocity(this.scratchVec3);

    out.wallHit = false;
    out.wallNormalX = 0;
    out.wallNormalY = 1;
    out.wallNormalZ = 0;
    out.wallImpactSpeed = 0;
    out.contactCount = 0;

    const needListener = this.hasNearbyObstacle || this.patchHasSteepSlope || req.isWipeoutTumble;
    if (needListener !== this.listenerAttached) {
      this.character.SetListener(
        needListener
          ? this.contactListener
          : (null as unknown as JoltNS.CharacterContactListener),
      );
      this.listenerAttached = needListener;
    }

    this.currentResult = out;
    this.activeCollideHazards = req.collideHazards;
    this.activeCollideCreatures = req.collideCreatures;
    this.activeIsWipeoutTumble = req.isWipeoutTumble;
    this.preStepVelX = req.velX;
    this.preStepVelY = req.velY;
    this.preStepVelZ = req.velZ;

    this.scratchVec3B.Set(0, req.gravityY, 0);
    this.character.Update(
      req.dt,
      this.scratchVec3B,
      this.bpFilter,
      this.objFilter,
      this.bodyFilter,
      this.shapeFilter,
      this.runtime.tempAllocator,
    );
    if (
      req.stickToFloorStepDownM > 0 &&
      this.character.GetGroundState() !== this.jolt.EGroundState_OnGround
    ) {
      this.scratchVec3.Set(0, -req.stickToFloorStepDownM, 0);
      this.character.StickToFloor(
        this.scratchVec3,
        this.bpFilter,
        this.objFilter,
        this.bodyFilter,
        this.shapeFilter,
        this.runtime.tempAllocator,
      );
    }

    this.currentResult = null;

    const newPos = this.character.GetPosition();
    const newVel = this.character.GetLinearVelocity();
    out.posX = newPos.GetX();
    out.posY = newPos.GetY();
    out.posZ = newPos.GetZ();
    out.velX = newVel.GetX();
    out.velY = newVel.GetY();
    out.velZ = newVel.GetZ();

    const gState = this.character.GetGroundState();
    out.isSupported = gState === this.jolt.EGroundState_OnGround;
    out.onSteepGround = gState === this.jolt.EGroundState_OnSteepGround;

    // Fallback check when listener was detached (patchHasSteepSlope === false across [-7.75,+8.25]m):
    // only inspect active contacts if unsupported or on steep ground (avoids ~3M redundant WASM calls on gentle snow!)
    if (!this.listenerAttached && (!out.isSupported || out.onSteepGround)) {
      const activeContacts = this.character.GetActiveContacts();
      const count = activeContacts.size();
      for (let i = 0; i < count; i++) {
        const c = activeContacts.at(i);
        const bIdx = c.mBodyB.GetIndex();
        if (bIdx < 0 || bIdx >= this.runtime.maxBodies) continue;
        if (this.bodyKindByIndex[bIdx] !== KIND_TERRAIN) continue;
        const sn = c.mSurfaceNormal;
        const sny = sn.GetY();
        if (sny < this.activeCosMaxSlope) {
          const snx = sn.GetX();
          const snz = sn.GetZ();
          const closing = Math.max(0, -(req.velX * snx + req.velY * sny + req.velZ * snz));
          if (closing > MIN_WALL_IMPACT_SPEED_MPS && (!out.wallHit || closing >= out.wallImpactSpeed)) {
            out.wallHit = true;
            out.wallNormalX = snx;
            out.wallNormalY = sny;
            out.wallNormalZ = snz;
            out.wallImpactSpeed = Math.max(out.wallImpactSpeed, closing);
          }
        }
      }
    }

    if (out.isSupported || out.onSteepGround) {
      const gn = this.character.GetGroundNormal();
      out.groundNormalX = gn.GetX();
      out.groundNormalY = gn.GetY();
      out.groundNormalZ = gn.GetZ();

      const gBodyId = this.character.GetGroundBodyID();
      const gIdx = gBodyId.GetIndex();
      if (gIdx >= 0 && gIdx < this.runtime.maxBodies) {
        out.groundKind = KIND_TABLE[this.bodyKindByIndex[gIdx]!]!;
        out.groundPoolIndex = this.bodyPoolIdxByIndex[gIdx]!;
      } else {
        out.groundKind = 'none';
        out.groundPoolIndex = -1;
      }

      if (out.groundNormalY < this.activeCosMaxSlope) {
        out.isSupported = false;
        out.onSteepGround = true;
      }
    } else {
      out.groundNormalX = 0;
      out.groundNormalY = 1;
      out.groundNormalZ = 0;
      out.groundKind = 'none';
      out.groundPoolIndex = -1;
    }

    // Undo temporary floor-seating bias AFTER groundNormal is populated:
    // - Normal floor/air steps: restore full +seatV so zero bias leaks into skier velocity.
    // - Rare unexpected wallHit / onSteepGround: undo only the tangential component relative to the
    //   active contact normal so we never push back into walls or pop upward while avoiding permanent
    //   tangential speed loss.
    if (useSeatBias) {
      if (!out.wallHit && !out.onSteepGround) {
        out.velX += seatVx;
        out.velY += seatVy;
        out.velZ += seatVz;
      } else {
        const nx = out.wallHit ? out.wallNormalX : out.groundNormalX;
        const ny = out.wallHit ? out.wallNormalY : out.groundNormalY;
        const nz = out.wallHit ? out.wallNormalZ : out.groundNormalZ;
        const seatDotN = seatVx * nx + seatVy * ny + seatVz * nz;
        out.velX += seatVx - seatDotN * nx;
        out.velY += seatVy - seatDotN * ny;
        out.velZ += seatVz - seatDotN * nz;
      }
    }
  }

  teleportCharacter(
    posX: number,
    posY: number,
    posZ: number,
    velX: number,
    velY: number,
    velZ: number,
  ): void {
    if (this.disposed) return;
    this.scratchRVec3.Set(posX, posY, posZ);
    this.character.SetPosition(this.scratchRVec3);
    this.scratchVec3.Set(velX, velY, velZ);
    this.character.SetLinearVelocity(this.scratchVec3);
  }

  shiftOrigin(dx: number, dy: number, dz: number): void {
    if (this.disposed) return;
    const dontActivate = this.jolt.EActivation_DontActivate;

    const curPos = this.character.GetPosition();
    this.scratchRVec3.Set(curPos.GetX() - dx, curPos.GetY() - dy, curPos.GetZ() - dz);
    this.character.SetPosition(this.scratchRVec3);

    if (this.patchInitialized) {
      this.patchCenterX -= dx;
      this.patchCenterY -= dy;
      this.patchCenterZ -= dz;
      this.scratchRVec3.Set(this.patchCenterX, this.patchCenterY, this.patchCenterZ);
      this.bi.SetPosition(this.hfBodyId, this.scratchRVec3, dontActivate);
    }

    for (let i = 0; i < this.activeBubbleIndices.length; i++) {
      const slot = this.bubbleSlots[this.activeBubbleIndices[i]!]!;
      if (!slot.bodyId) continue;
      slot.posX -= dx;
      slot.posY -= dy;
      slot.posZ -= dz;
      this.scratchRVec3.Set(slot.posX, slot.posY + slot.halfHeightY, slot.posZ);
      this.bi.SetPosition(slot.bodyId, this.scratchRVec3, dontActivate);
    }

    if (!Number.isNaN(this.lastBubbleSyncX)) {
      this.lastBubbleSyncX -= dx;
      this.lastBubbleSyncZ -= dz;
    }
    if (!Number.isNaN(this.prevSyncSkierX)) {
      this.prevSyncSkierX -= dx;
      this.prevSyncSkierZ -= dz;
    }
  }

  onPoolSlotRemoved(kind: PoolPruneKind, removedIdx: number, movedFromIdx: number): void {
    if (this.disposed) return;
    let map: Int32Array;
    switch (kind) {
      case 'hazard':
        map = this.hazardSlotToBubble;
        if (this.lastHazardCount > 0) this.lastHazardCount--;
        break;
      case 'ramp':
        map = this.rampSlotToBubble;
        if (this.lastRampCount > 0) this.lastRampCount--;
        break;
      case 'creature':
        map = this.creatureSlotToBubble;
        if (this.lastCreatureCount > 0) this.lastCreatureCount--;
        break;
      case 'structure':
        map = this.structureSlotToBubble;
        if (this.lastStructureCount > 0) this.lastStructureCount--;
        break;
      case 'deck':
        map = this.deckSlotToBubble;
        if (this.lastDeckCount > 0) this.lastDeckCount--;
        break;
      case 'speedPatch':
        return;
    }
    const remSlot = map[removedIdx]!;
    if (remSlot >= 0) {
      this.removeBubbleSlot(remSlot);
      this.prunedBodiesRemoved++;
    }
    if (movedFromIdx !== removedIdx) {
      const movedSlot = map[movedFromIdx]!;
      map[removedIdx] = movedSlot;
      map[movedFromIdx] = -1;
      if (movedSlot >= 0) {
        const slot = this.bubbleSlots[movedSlot]!;
        slot.poolIndex = removedIdx;
        if (slot.bodyIndex >= 0 && slot.bodyIndex < this.runtime.maxBodies) {
          this.bodyPoolIdxByIndex[slot.bodyIndex] = removedIdx;
        }
      }
    } else {
      map[removedIdx] = -1;
    }
  }

  finalizePoolsPruned(pools: EntityPools): void {
    if (this.disposed) return;
    if (this.lastHazardCount > pools.hazards.count) this.lastHazardCount = pools.hazards.count;
    if (this.lastRampCount > pools.ramps.count) this.lastRampCount = pools.ramps.count;
    if (this.lastCreatureCount > pools.creatures.count) {
      this.lastCreatureCount = pools.creatures.count;
    }
    if (this.lastStructureCount > pools.structures.count) {
      this.lastStructureCount = pools.structures.count;
    }
    if (this.lastDeckCount > pools.decks.count) {
      this.lastDeckCount = pools.decks.count;
    }
    if (this.prunedBodiesRemoved > 0) {
      this.prunedBodiesRemoved = 0;
      this.runtime.physicsSystem.OptimizeBroadPhase();
    }
  }

  onPoolsPruned(): void {
    if (this.disposed) return;
    this.clearBubbleBodies();
    this.runtime.physicsSystem.OptimizeBroadPhase();
  }

  reset(): void {
    if (this.disposed) return;
    this.clearBubbleBodies();
    this.releaseShapeCache();
    this.spinesScratch.length = 0;
    this.invalidateHeightCache();
    this.patchInitialized = false;
    this.lastFieldRevision = -1;
    this.prevSyncSkierX = NaN;
    this.prevSyncSkierZ = NaN;
    this.moveDirX = 0;
    this.moveDirZ = -1;
    this.lastBubbleSyncX = NaN;
    this.lastBubbleSyncZ = NaN;
    this.lastHazardCount = -1;
    this.lastRampCount = -1;
    this.lastCreatureCount = -1;
    this.lastStructureCount = -1;
    this.lastDeckCount = -1;
    this.hasNearbyObstacle = false;
    this.patchHasSteepSlope = false;
    if (Math.abs(this.activeMaxSlopeAngleRad - MAX_CLIMBABLE_SLOPE_RAD) > 1e-5) {
      this.character.SetMaxSlopeAngle(MAX_CLIMBABLE_SLOPE_RAD);
    }
    this.activeMaxSlopeAngleRad = MAX_CLIMBABLE_SLOPE_RAD;
    this.activeCosMaxSlope = COS_MAX_CLIMBABLE_SLOPE;
    this.runtime.physicsSystem.OptimizeBroadPhase();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.spinesScratch.length = 0;
    this.currentPools = null;
    this.currentResult = null;
    this.scope.dispose();
  }

  private invalidateHeightCache(): void {
    if (this.heightCacheEpoch >= 0x7fffffff) {
      this.heightCacheRev.fill(-1);
      this.heightCacheEpoch = 1;
    } else {
      this.heightCacheEpoch++;
    }
  }

  private prefetchHeightCache(
    skierX: number,
    skierZ: number,
    terrain: TerrainFieldView,
  ): void {
    const ox = terrain.originOffsetX;
    const oy = terrain.originOffsetY;
    const oz = terrain.originOffsetZ;
    const maxAxisDist = Math.max(
      Math.abs(skierX - this.patchCenterX),
      Math.abs(skierZ - this.patchCenterZ),
    );
    const remDist = Math.max(0, HF_RECENTER_DIST_M - maxAxisDist);
    const predLead = remDist + HF_FORWARD_LEAD_M;
    const predCenterAbsX =
      Math.round((skierX + this.moveDirX * predLead + ox) / PATCH_SNAP_M) * PATCH_SNAP_M;
    const predCenterAbsZ =
      Math.round((skierZ + this.moveDirZ * predLead + oz) / PATCH_SNAP_M) * PATCH_SNAP_M;
    if (predCenterAbsX === this.patchCenterAbsX && predCenterAbsZ === this.patchCenterAbsZ) {
      return;
    }

    const predOriginAbsX = predCenterAbsX - HF_HALF_SPAN_M;
    const predOriginAbsZ = predCenterAbsZ - HF_HALF_SPAN_M;
    const originGx = Math.round((predOriginAbsX - 0.25) * 2);
    const originGz = Math.round((predOriginAbsZ - 0.25) * 2);
    const baseWx = predOriginAbsX - ox;
    const baseWz = predOriginAbsZ - oz;

    const cacheAbsY = this.heightCacheAbsY;
    const cacheKeyX = this.heightCacheKeyX;
    const cacheKeyZ = this.heightCacheKeyZ;
    const cacheRev = this.heightCacheRev;
    const epoch = this.heightCacheEpoch;

    let spines: SpineView[] | undefined;
    let spinesReady = false;
    let evaluated = 0;

    for (let r = INNER_PATCH_MIN; r <= INNER_PATCH_MAX; r++) {
      const gz = originGz + r;
      const zBits = (gz & HEIGHT_CACHE_MASK) << 6;
      const wz = baseWz + r * HF_STEP_M;
      for (let c = INNER_PATCH_MIN; c <= INNER_PATCH_MAX; c++) {
        const gx = originGx + c;
        const slot = zBits | (gx & HEIGHT_CACHE_MASK);
        if (cacheRev[slot] === epoch && cacheKeyX[slot] === gx && cacheKeyZ[slot] === gz) {
          continue;
        }
        if (!spinesReady) {
          const innerMinWx = baseWx + INNER_PATCH_MIN * HF_STEP_M;
          const innerMaxWx = baseWx + INNER_PATCH_MAX * HF_STEP_M;
          const innerMinWz = baseWz + INNER_PATCH_MIN * HF_STEP_M;
          const innerMaxWz = baseWz + INNER_PATCH_MAX * HF_STEP_M;
          this.spinesScratch.length = 0;
          terrain.collectSpinesInBounds(
            innerMinWx - 1,
            innerMaxWx + 1,
            innerMinWz - 1,
            innerMaxWz + 1,
            MACRO_SPINE_QUERY_PAD_M + 30,
            this.spinesScratch,
          );
          spines = this.spinesScratch.length > 0 ? this.spinesScratch : undefined;
          spinesReady = true;
        }
        cacheAbsY[slot] = terrain.evaluateHeight(baseWx + c * HF_STEP_M, wz, spines) + oy;
        cacheKeyX[slot] = gx;
        cacheKeyZ[slot] = gz;
        cacheRev[slot] = epoch;
        if (++evaluated >= PREFETCH_BUDGET_CELLS) {
          return;
        }
      }
    }
  }

  /**
   * Uniform exact 0.5m rolling 64x64 heightfield update:
   * - Evaluates every cell inside the active [16..48] (33x33, [-7.75m, +8.25m]) interior
   *   at exact 0.5m resolution (1:1 parity with L0 CDLOD visual clipmap, zero 2m/1m faceting
   *   or shared-edge sawtooth interpolation kinks).
   * - Uses a rebase-invariant 64x64 toroidal absolute-lattice height cache populated by
   *   trickle prefetching so recenter ticks only evaluate unexpected straggler cells.
   * - C0-clamps unreachable outer borders/aprons and uploads via full or 36x36 sub-rect SetHeights.
   */
  private updateHeightFieldPatch(
    skierX: number,
    skierY: number,
    skierZ: number,
    terrain: TerrainFieldView,
    forceFull: boolean,
  ): void {
    const ox = terrain.originOffsetX;
    const oy = terrain.originOffsetY;
    const oz = terrain.originOffsetZ;

    if (forceFull) {
      this.invalidateHeightCache();
    }

    const useLead = this.patchInitialized && !forceFull;
    const leadX = useLead ? this.moveDirX * HF_FORWARD_LEAD_M : 0;
    const leadZ = useLead ? this.moveDirZ * HF_FORWARD_LEAD_M : 0;
    const newCenterAbsX = Math.round((skierX + leadX + ox) / PATCH_SNAP_M) * PATCH_SNAP_M;
    const newCenterAbsZ = Math.round((skierZ + leadZ + oz) / PATCH_SNAP_M) * PATCH_SNAP_M;
    const newCenterAbsY = skierY + oy;
    const newOriginAbsX = newCenterAbsX - HF_HALF_SPAN_M;
    const newOriginAbsZ = newCenterAbsZ - HF_HALF_SPAN_M;

    // Origin ends in .25 (center is a multiple of 2.0, HF_HALF_SPAN_M = 15.75),
    // so subtract 0.25 before multiplying by 2 to avoid .5 rounding boundaries.
    const originGx = Math.round((newOriginAbsX - 0.25) * 2);
    const originGz = Math.round((newOriginAbsZ - 0.25) * 2);
    const baseWx = newOriginAbsX - ox;
    const baseWz = newOriginAbsZ - oz;

    const dst = this.patchHeightsScratch;
    const cacheAbsY = this.heightCacheAbsY;
    const cacheKeyX = this.heightCacheKeyX;
    const cacheKeyZ = this.heightCacheKeyZ;
    const cacheRev = this.heightCacheRev;
    const epoch = this.heightCacheEpoch;

    let spines: SpineView[] | undefined;
    let spinesReady = false;

    for (let r = INNER_PATCH_MIN; r <= INNER_PATCH_MAX; r++) {
      const dstRow = r * HF_SAMPLES;
      const gz = originGz + r;
      const zBits = (gz & HEIGHT_CACHE_MASK) << 6;
      const wz = baseWz + r * HF_STEP_M;
      for (let c = INNER_PATCH_MIN; c <= INNER_PATCH_MAX; c++) {
        const gx = originGx + c;
        const slot = zBits | (gx & HEIGHT_CACHE_MASK);
        if (
          !forceFull &&
          cacheRev[slot] === epoch &&
          cacheKeyX[slot] === gx &&
          cacheKeyZ[slot] === gz
        ) {
          dst[dstRow + c] = cacheAbsY[slot]! - newCenterAbsY;
          continue;
        }
        if (!spinesReady) {
          const innerMinWx = baseWx + INNER_PATCH_MIN * HF_STEP_M;
          const innerMaxWx = baseWx + INNER_PATCH_MAX * HF_STEP_M;
          const innerMinWz = baseWz + INNER_PATCH_MIN * HF_STEP_M;
          const innerMaxWz = baseWz + INNER_PATCH_MAX * HF_STEP_M;
          this.spinesScratch.length = 0;
          terrain.collectSpinesInBounds(
            innerMinWx - 1,
            innerMaxWx + 1,
            innerMinWz - 1,
            innerMaxWz + 1,
            MACRO_SPINE_QUERY_PAD_M + 30,
            this.spinesScratch,
          );
          spines = this.spinesScratch.length > 0 ? this.spinesScratch : undefined;
          spinesReady = true;
        }
        const absH = terrain.evaluateHeight(baseWx + c * HF_STEP_M, wz, spines) + oy;
        cacheAbsY[slot] = absH;
        cacheKeyX[slot] = gx;
        cacheKeyZ[slot] = gz;
        cacheRev[slot] = epoch;
        dst[dstRow + c] = absH - newCenterAbsY;
      }
    }

    const wasInitialized = this.patchInitialized;
    const uploadFullPatch = !wasInitialized || forceFull;

    if (uploadFullPatch) {
      // Clamp full unreachable outer border C0-continuously on init/forceFull (0 evalH!)
      for (let r = INNER_PATCH_MIN; r <= INNER_PATCH_MAX; r++) {
        const fRow = r * HF_SAMPLES;
        const leftH = dst[fRow + INNER_PATCH_MIN]!;
        const rightH = dst[fRow + INNER_PATCH_MAX]!;
        for (let c = 0; c < INNER_PATCH_MIN; c++) dst[fRow + c] = leftH;
        for (let c = INNER_PATCH_MAX + 1; c < HF_SAMPLES; c++) dst[fRow + c] = rightH;
      }
      const topSrcRow = INNER_PATCH_MIN * HF_SAMPLES;
      const botSrcRow = INNER_PATCH_MAX * HF_SAMPLES;
      for (let r = 0; r < INNER_PATCH_MIN; r++) {
        const dstRow = r * HF_SAMPLES;
        for (let c = 0; c < HF_SAMPLES; c++) dst[dstRow + c] = dst[topSrcRow + c]!;
      }
      for (let r = INNER_PATCH_MAX + 1; r < HF_SAMPLES; r++) {
        const dstRow = r * HF_SAMPLES;
        for (let c = 0; c < HF_SAMPLES; c++) dst[dstRow + c] = dst[botSrcRow + c]!;
      }
    } else {
      // Rolling sub-rect [14..49]: clamp inner apron (rows/cols 14,15 from 16) AND outer pad (49 from 48)
      const padHi = INNER_PATCH_MAX + 1;
      for (let r = INNER_PATCH_MIN; r <= INNER_PATCH_MAX; r++) {
        const fRow = r * HF_SAMPLES;
        const leftH = dst[fRow + INNER_PATCH_MIN]!;
        dst[fRow + INNER_PATCH_MIN - 2] = leftH;
        dst[fRow + INNER_PATCH_MIN - 1] = leftH;
        dst[fRow + padHi] = dst[fRow + INNER_PATCH_MAX]!;
      }
      const srcTopRow = INNER_PATCH_MIN * HF_SAMPLES;
      const srcBotRow = INNER_PATCH_MAX * HF_SAMPLES;
      const padTopRow1 = (INNER_PATCH_MIN - 1) * HF_SAMPLES;
      const padTopRow2 = (INNER_PATCH_MIN - 2) * HF_SAMPLES;
      const padBotRow = padHi * HF_SAMPLES;
      for (let c = SUBRECT_START; c <= padHi; c++) {
        const topH = dst[srcTopRow + c]!;
        dst[padTopRow1 + c] = topH;
        dst[padTopRow2 + c] = topH;
        dst[padBotRow + c] = dst[srcBotRow + c]!;
      }
    }

    // Swap patch buffers
    this.patchHeightsScratch = this.patchHeights;
    this.patchHeights = dst;

    // 3. True 2D gradient magnitude steep-slope scan across both Jolt v00 -> v11 triangles per cell
    let steep = false;
    for (let r = INNER_PATCH_MIN; r < INNER_PATCH_MAX && !steep; r++) {
      const row = r * HF_SAMPLES;
      const nextRow = row + HF_SAMPLES;
      for (let c = INNER_PATCH_MIN; c < INNER_PATCH_MAX; c++) {
        const h00 = dst[row + c]!;
        const h10 = dst[row + c + 1]!;
        const h01 = dst[nextRow + c]!;
        const h11 = dst[nextRow + c + 1]!;
        const dhx0 = h10 - h00;
        const dhz0 = h01 - h00;
        const dhx1 = h11 - h01;
        const dhz1 = h11 - h10;
        if (
          dhx1 * dhx1 + dhz0 * dhz0 > STEEP_GRAD_SQ_05M ||
          dhx0 * dhx0 + dhz1 * dhz1 > STEEP_GRAD_SQ_05M
        ) {
          steep = true;
          break;
        }
      }
    }
    this.patchHasSteepSlope = steep;

    this.patchInitialized = true;
    this.patchCenterAbsX = newCenterAbsX;
    this.patchCenterAbsZ = newCenterAbsZ;
    this.patchCenterX = newCenterAbsX - ox;
    this.patchCenterY = newCenterAbsY - oy;
    this.patchCenterZ = newCenterAbsZ - oz;
    this.lastFieldRevision = terrain.fieldRevision;

    const heap = this.jolt.HEAPF32;
    const baseIdx = this.heightsPtr >> 2;
    const minH = HF_MIN_HEIGHT + 0.01;
    const maxH = HF_MAX_HEIGHT - 0.01;
    if (uploadFullPatch) {
      for (let i = 0; i < HF_SAMPLES * HF_SAMPLES; i++) {
        heap[baseIdx + i] = clamp(dst[i]!, minH, maxH);
      }
      this.hfShape.SetHeights(
        0,
        0,
        HF_SAMPLES,
        HF_SAMPLES,
        this.heightsMemRef,
        HF_SAMPLES,
        this.runtime.tempAllocator,
      );
    } else {
      // Sub-rect SetHeights(14, 14, 36, 36): uploads 1296 samples instead of 4096 (~3.16x faster!)
      let wIdx = baseIdx;
      const rEnd = SUBRECT_START + SUBRECT_COUNT;
      const cEnd = SUBRECT_START + SUBRECT_COUNT;
      for (let r = SUBRECT_START; r < rEnd; r++) {
        const srcRow = r * HF_SAMPLES;
        for (let c = SUBRECT_START; c < cEnd; c++) {
          heap[wIdx++] = clamp(dst[srcRow + c]!, minH, maxH);
        }
      }
      this.hfShape.SetHeights(
        SUBRECT_START,
        SUBRECT_START,
        SUBRECT_COUNT,
        SUBRECT_COUNT,
        this.heightsMemRef,
        SUBRECT_COUNT,
        this.runtime.tempAllocator,
      );
    }
    this.scratchRVec3.Set(this.patchCenterX, this.patchCenterY, this.patchCenterZ);
    this.bi.SetPosition(this.hfBodyId, this.scratchRVec3, this.jolt.EActivation_DontActivate);
    this.bi.NotifyShapeChanged(
      this.hfBodyId,
      this.zeroVec3,
      false,
      this.jolt.EActivation_DontActivate,
    );
    if ((++this.hfRefreshCount & 63) === 0) {
      this.runtime.physicsSystem.OptimizeBroadPhase();
    }
  }

  private shouldSpawnBubbleSlot(
    slotMap: Int32Array,
    idx: number,
    dx: number,
    dz: number,
    enterRadiusSq: number,
    exitRadiusSq: number,
  ): boolean {
    const distSq = dx * dx + dz * dz;
    const existingSlot = slotMap[idx]!;
    if (existingSlot >= 0) {
      if (distSq > exitRadiusSq) {
        this.removeBubbleSlot(existingSlot);
        slotMap[idx] = -1;
      }
      return false;
    }
    return distSq <= enterRadiusSq;
  }

  private syncStaticBubble(skierX: number, skierZ: number, pools: EntityPools): void {
    const hazards = pools.hazards;
    for (let i = 0; i < hazards.count; i++) {
      if (!this.shouldSpawnBubbleSlot(this.hazardSlotToBubble, i, hazards.posX[i]! - skierX, hazards.posZ[i]! - skierZ, BUBBLE_ENTER_RADIUS_SQ, BUBBLE_EXIT_RADIUS_SQ)) {
        continue;
      }
      const def = getHazardDef(hazards.defIds[i]!);
      const r = Math.max(0.1, hazards.radius[i]!);
      const h = Math.max(0.2, hazards.height[i]!);
      const shape = (def?.collider.shape ?? 'cylinder') === 'box' ? this.getOrCreateBoxShape(r, h) : this.getOrCreateCylinderShape(r, h);
      this.setQuatFromYawPitch(hazards.yawRad[i]!, 0, this.scratchQuat);
      this.hazardSlotToBubble[i] = this.addBubbleBody(
        KIND_HAZARD, i, shape, hazards.posX[i]!, hazards.posY[i]!, hazards.posZ[i]!, h * 0.5,
        this.scratchQuat, this.jolt.EMotionType_Static, this.worldSlot.staticLayer, r,
      );
    }

    const ramps = pools.ramps;
    for (let i = 0; i < ramps.count; i++) {
      const w = Math.max(0.5, ramps.width[i]!);
      const h = Math.max(0.2, ramps.height[i]!);
      const l = Math.max(0.5, ramps.length[i]!);
      const boundR = Math.hypot(w * 0.5, l * 0.5);
      if (
        !this.shouldSpawnBubbleSlot(
          this.rampSlotToBubble,
          i,
          ramps.posX[i]! - skierX,
          ramps.posZ[i]! - skierZ,
          BUBBLE_ENTER_RADIUS_SQ,
          BUBBLE_EXIT_RADIUS_SQ,
        )
      ) {
        continue;
      }
      const shape = this.getOrCreateRampWedgeShape(w, h, l);
      this.setQuatFromYawPitch(ramps.yawRad[i]!, ramps.pitchRad[i]!, this.scratchQuat);
      this.rampSlotToBubble[i] = this.addBubbleBody(
        KIND_RAMP, i, shape, ramps.posX[i]!, ramps.posY[i]!, ramps.posZ[i]!, 0,
        this.scratchQuat, this.jolt.EMotionType_Static, this.worldSlot.staticLayer, boundR,
      );
    }

    const structures = pools.structures;
    for (let i = 0; i < structures.count; i++) {
      const boundR = Math.max(0.5, structures.boundingRadius[i]!);
      const enterR = BUBBLE_ENTER_RADIUS_M + boundR;
      const exitR = BUBBLE_EXIT_RADIUS_M + boundR;
      if (!this.shouldSpawnBubbleSlot(this.structureSlotToBubble, i, structures.posX[i]! - skierX, structures.posZ[i]! - skierZ, enterR * enterR, exitR * exitR)) {
        continue;
      }
      const hw = Math.max(0.2, structures.halfWidth[i]!);
      const hd = Math.max(0.2, structures.halfDepth[i]!);
      const h = Math.max(0.5, structures.height[i]!);
      const skirt = Math.max(0, structures.skirtDepth[i]!);
      const shape = this.getOrCreateOrientedBoxShape(hw, (h + skirt) * 0.5, hd);
      this.setQuatFromYawPitch(structures.yawRad[i]!, 0, this.scratchQuat);
      this.structureSlotToBubble[i] = this.addBubbleBody(
        KIND_STRUCTURE, i, shape, structures.posX[i]!, structures.posY[i]!, structures.posZ[i]!, (h - skirt) * 0.5,
        this.scratchQuat, this.jolt.EMotionType_Static, this.worldSlot.staticLayer, boundR,
      );
    }

    this.syncDecks(skierX, skierZ, pools);
  }

  private syncDecks(skierX: number, skierZ: number, pools: EntityPools): void {
    const decks = pools.decks;
    for (let i = 0; i < decks.count; i++) {
      const w = Math.max(0.5, decks.width[i]!);
      const l = Math.max(0.5, decks.length[i]!);
      const apronLen = Math.max(0, decks.apronLength[i]!);
      const guardrailH = Math.max(0, decks.guardrailHeight[i]!);
      const boundR = Math.hypot(w * 0.5 + SNOW_BRIDGE_APRON_FLARE_M, l * 0.5 + apronLen);
      const enterR = BUBBLE_ENTER_RADIUS_M + boundR;
      const exitR = BUBBLE_EXIT_RADIUS_M + boundR;
      if (
        !this.shouldSpawnBubbleSlot(
          this.deckSlotToBubble,
          i,
          decks.posX[i]! - skierX,
          decks.posZ[i]! - skierZ,
          enterR * enterR,
          exitR * exitR,
        )
      ) {
        continue;
      }
      const camberM = getDeckCamberM(decks.defIds[i]!);
      const shape = this.createDeckCompoundShape(w, l, apronLen, guardrailH, camberM);
      try {
        this.setQuatFromYawPitch(decks.yawRad[i]!, decks.pitchRad[i]!, this.scratchQuat);
        this.deckSlotToBubble[i] = this.addBubbleBody(
          KIND_DECK,
          i,
          shape,
          decks.posX[i]!,
          decks.posY[i]!,
          decks.posZ[i]!,
          0,
          this.scratchQuat,
          this.jolt.EMotionType_Static,
          this.worldSlot.staticLayer,
          boundR,
        );
      } finally {
        shape.Release();
      }
    }
  }

  private syncCreatureBubble(skierX: number, skierZ: number, pools: EntityPools): void {
    const creatures = pools.creatures;
    if (this.lastCreatureCount > creatures.count) {
      for (let i = creatures.count; i < this.lastCreatureCount; i++) {
        const staleSlot = this.creatureSlotToBubble[i]!;
        if (staleSlot >= 0) {
          this.removeBubbleSlot(staleSlot);
          this.creatureSlotToBubble[i] = -1;
        }
      }
    }
    for (let i = 0; i < creatures.count; i++) {
      if (!this.shouldSpawnBubbleSlot(this.creatureSlotToBubble, i, creatures.posX[i]! - skierX, creatures.posZ[i]! - skierZ, BUBBLE_ENTER_RADIUS_SQ, BUBBLE_EXIT_RADIUS_SQ)) {
        continue;
      }
      const r = Math.max(0.2, creatures.radius[i]!);
      const h = Math.max(r * 2 + 0.1, creatures.height[i]!);
      const shape = this.getOrCreateCapsuleShape(r, h);
      this.creatureSlotToBubble[i] = this.addBubbleBody(
        KIND_CREATURE, i, shape, creatures.posX[i]!, creatures.posY[i]!, creatures.posZ[i]!, h * 0.5,
        this.identityQuat, this.jolt.EMotionType_Kinematic, this.worldSlot.movingLayer, r,
      );
    }
  }

  private updateActiveCreatures(dt: number, pools: EntityPools): void {
    const creatures = pools.creatures;
    const invDt = dt > 1e-6 ? 1 / dt : 0;
    const dontActivate = this.jolt.EActivation_DontActivate;

    for (let i = 0; i < creatures.count; i++) {
      const slotIdx = this.creatureSlotToBubble[i]!;
      if (slotIdx < 0) continue;
      const slot = this.bubbleSlots[slotIdx]!;
      if (!slot.active || !slot.bodyId) continue;

      const cx = creatures.posX[i]!;
      const cy = creatures.posY[i]!;
      const cz = creatures.posZ[i]!;
      const vx = (cx - slot.posX) * invDt;
      const vy = (cy - slot.posY) * invDt;
      const vz = (cz - slot.posZ) * invDt;

      slot.posX = cx;
      slot.posY = cy;
      slot.posZ = cz;

      this.scratchRVec3.Set(cx, cy + slot.halfHeightY, cz);
      this.bi.SetPosition(slot.bodyId, this.scratchRVec3, dontActivate);
      this.scratchVec3.Set(vx, vy, vz);
      this.bi.SetLinearVelocity(slot.bodyId, this.scratchVec3);
    }
  }

  private addBubbleBody(
    kindCode: number,
    poolIndex: number,
    shape: JoltNS.Shape,
    posX: number,
    posY: number,
    posZ: number,
    halfHeightY: number,
    rot: JoltNS.Quat,
    motionType: JoltNS.EMotionType,
    objectLayer: number,
    boundingRadius = 0,
  ): number {
    const slotIdx = this.freeBubbleSlotIndices.pop();
    if (slotIdx === undefined) return -1;

    const J = this.jolt;
    this.scratchRVec3.Set(posX, posY + halfHeightY, posZ);
    const bcs = new J.BodyCreationSettings(
      shape,
      this.scratchRVec3,
      rot,
      motionType,
      objectLayer,
    );
    const body = this.bi.CreateBody(bcs);
    J.destroy(bcs);
    if (!body || J.getPointer(body) === 0) {
      this.freeBubbleSlotIndices.push(slotIdx);
      return -1;
    }
    const bodyId = new J.BodyID(body.GetID().GetIndexAndSequenceNumber());

    this.bi.AddBody(bodyId, J.EActivation_DontActivate);
    const bodyIndex = bodyId.GetIndex();
    this.bodyKindByIndex[bodyIndex] = kindCode;
    this.bodyPoolIdxByIndex[bodyIndex] = poolIndex;

    const slot = this.bubbleSlots[slotIdx]!;
    slot.active = true;
    slot.kindCode = kindCode;
    slot.poolIndex = poolIndex;
    slot.bodyId = bodyId;
    slot.bodyIndex = bodyIndex;
    slot.posX = posX;
    slot.posY = posY;
    slot.posZ = posZ;
    slot.halfHeightY = halfHeightY;
    slot.boundingRadius = boundingRadius;
    this.activeBubbleIndices.push(slotIdx);
    return slotIdx;
  }

  private removeBubbleSlot(slotIdx: number): void {
    const slot = this.bubbleSlots[slotIdx];
    if (!slot || !slot.active) return;

    if (slot.bodyId) {
      if (slot.bodyIndex >= 0 && slot.bodyIndex < this.runtime.maxBodies) {
        this.bodyKindByIndex[slot.bodyIndex] = KIND_NONE;
        this.bodyPoolIdxByIndex[slot.bodyIndex] = -1;
      }
      if (this.bi.IsAdded(slot.bodyId)) {
        this.bi.RemoveBody(slot.bodyId);
      }
      this.bi.DestroyBody(slot.bodyId);
      this.jolt.destroy(slot.bodyId);
      slot.bodyId = null;
    }

    slot.active = false;
    slot.kindCode = KIND_NONE;
    slot.poolIndex = -1;
    slot.bodyIndex = -1;
    slot.boundingRadius = 0;
    const activePos = this.activeBubbleIndices.indexOf(slotIdx);
    if (activePos >= 0) {
      const last = this.activeBubbleIndices.pop()!;
      if (activePos < this.activeBubbleIndices.length) {
        this.activeBubbleIndices[activePos] = last;
      }
    }
    this.freeBubbleSlotIndices.push(slotIdx);
  }

  private clearBubbleBodies(): void {
    while (this.activeBubbleIndices.length > 0) {
      const slotIdx = this.activeBubbleIndices[this.activeBubbleIndices.length - 1]!;
      this.removeBubbleSlot(slotIdx);
    }
    this.hazardSlotToBubble.fill(-1);
    this.rampSlotToBubble.fill(-1);
    this.creatureSlotToBubble.fill(-1);
    this.structureSlotToBubble.fill(-1);
    this.deckSlotToBubble.fill(-1);
    this.lastBubbleSyncX = NaN;
    this.lastBubbleSyncZ = NaN;
    this.lastHazardCount = -1;
    this.lastRampCount = -1;
    this.lastCreatureCount = -1;
    this.lastStructureCount = -1;
    this.lastDeckCount = -1;
    this.prunedBodiesRemoved = 0;
    this.hasNearbyObstacle = false;
  }

  private releaseShapeCache(): void {
    const shapes = Array.from(this.shapeCache.values());
    for (let i = shapes.length - 1; i >= 0; i--) {
      shapes[i]!.Release();
    }
    this.shapeCache.clear();
  }

  private cacheShape(key: string, shape: JoltNS.Shape): JoltNS.Shape {
    while (this.shapeCache.size >= MAX_SHAPE_CACHE_ENTRIES) {
      const oldest = this.shapeCache.entries().next();
      if (oldest.done) break;
      const [oldKey, oldShape] = oldest.value;
      this.shapeCache.delete(oldKey);
      oldShape.Release();
    }
    shape.AddRef();
    this.shapeCache.set(key, shape);
    return shape;
  }

  private getOrCreateCylinderShape(radius: number, height: number): JoltNS.Shape {
    const key = `cyl:${Math.round(radius * 1000)}:${Math.round(height * 1000)}`;
    const cached = this.shapeCache.get(key);
    if (cached) return cached;

    const halfH = Math.max(0.05, height * 0.5);
    const convexR = Math.min(0.05, halfH * 0.5, radius * 0.5);
    const shape = new this.jolt.CylinderShape(halfH, radius, convexR);
    return this.cacheShape(key, shape);
  }

  private getOrCreateBoxShape(radius: number, height: number): JoltNS.Shape {
    const halfH = Math.max(0.05, height * 0.5);
    const halfD = Math.min(radius, Math.max(0.25, halfH));
    return this.getOrCreateOrientedBoxShape(radius, halfH, halfD);
  }

  private getOrCreateOrientedBoxShape(
    halfWidth: number,
    halfHeight: number,
    halfDepth: number,
  ): JoltNS.Shape {
    const key = `obox:${Math.round(halfWidth * 1000)}:${Math.round(halfHeight * 1000)}:${Math.round(halfDepth * 1000)}`;
    const cached = this.shapeCache.get(key);
    if (cached) return cached;

    const convexR = Math.min(0.05, halfWidth * 0.5, halfHeight * 0.5, halfDepth * 0.5);
    const ext = new this.jolt.Vec3(halfWidth, halfHeight, halfDepth);
    const shape = new this.jolt.BoxShape(ext, convexR);
    this.jolt.destroy(ext);
    return this.cacheShape(key, shape);
  }

  private getOrCreateCapsuleShape(radius: number, height: number): JoltNS.Shape {
    const key = `cap:${Math.round(radius * 1000)}:${Math.round(height * 1000)}`;
    const cached = this.shapeCache.get(key);
    if (cached) return cached;

    const halfCyl = Math.max(0.05, height * 0.5 - radius);
    const shape = new this.jolt.CapsuleShape(halfCyl, radius);
    return this.cacheShape(key, shape);
  }

  private getOrCreateRampWedgeShape(width: number, height: number, length: number): JoltNS.Shape {
    const key = `ramp:${Math.round(width * 1000)}:${Math.round(height * 1000)}:${Math.round(length * 1000)}`;
    const cached = this.shapeCache.get(key);
    if (cached) return cached;

    const J = this.jolt;
    const hw = width * 0.5;
    const hl = length * 0.5;
    const skirtY = -RAMP_SKIRT_DEPTH_M;

    const hullSettings = new J.ConvexHullShapeSettings();
    hullSettings.mMaxConvexRadius = 0.02;
    const tv = new J.Vec3(0, 0, 0);
    const push = (x: number, y: number, z: number): void => {
      tv.Set(x, y, z);
      hullSettings.mPoints.push_back(tv);
    };
    const deckSlope = height / Math.max(1e-4, length);
    const leadZ = hl + 0.65;
    const leadY = -Math.min(0.18, 0.65 * deckSlope);
    push(-hw, leadY, leadZ);
    push(hw, leadY, leadZ);
    push(-hw, 0, hl);
    push(hw, 0, hl);
    push(-hw, height, -hl);
    push(hw, height, -hl);
    push(-hw, skirtY, leadZ);
    push(hw, skirtY, leadZ);
    push(-hw, skirtY, -hl);
    push(hw, skirtY, -hl);
    J.destroy(tv);

    const res = hullSettings.Create();
    if (!res.IsValid()) {
      const err = res.GetError().c_str();
      res.Clear();
      J.destroy(hullSettings);
      throw new Error(`Failed to create Jolt Ramp ConvexHullShape: ${err}`);
    }
    const shape = res.Get();
    shape.AddRef();
    res.Clear();
    J.destroy(hullSettings);

    // shape already holds our +1 ref from above so res.Clear() cannot free it before caching.
    while (this.shapeCache.size >= MAX_SHAPE_CACHE_ENTRIES) {
      const oldest = this.shapeCache.entries().next();
      if (oldest.done) break;
      const [oldKey, oldShape] = oldest.value;
      this.shapeCache.delete(oldKey);
      oldShape.Release();
    }
    this.shapeCache.set(key, shape);
    return shape;
  }

  /**
   * Builds a body-owned solid `StaticCompoundShape` for a rideable deck (e.g. arched snow bridge)
   * without inserting continuous-dimension bridge shapes into `shapeCache`:
   * - Thick `>= 0.75 m` solid `BoxShape` riding slab with top surface flush at `y = 0`.
   * - Tilted solid `>= 0.75 m` entry (`+Z`) and exit (`-Z`) snow aprons matching visual wedges.
   * - Vertical `>= 0.55 m` (`> capRadius = 0.45 m`) guardrail curbs guaranteeing `ny = 0` so
   *   high-speed `70 deg` snow-wall skiers are guided smoothly without ever stepping over.
   * Caller MUST call `shape.Release()` once attached to a body (or on error).
   */
  private createDeckCompoundShape(
    width: number,
    length: number,
    apronLength: number,
    guardrailHeight: number,
    camberM = 0,
  ): JoltNS.Shape {
    const effRailH = guardrailHeight > 0 ? Math.max(DECK_MIN_GUARDRAIL_HEIGHT_M, guardrailHeight) : 0;
    const J = this.jolt;
    const compoundSettings = new J.StaticCompoundShapeSettings();
    const ext = new J.Vec3(0, 0, 0);
    const pos = new J.Vec3(0, 0, 0);
    const rot = new J.Quat(0, 0, 0, 1);
    const subShapes: JoltNS.Shape[] = [];

    try {
      const addBox = (
        hx: number,
        hy: number,
        hz: number,
        px: number,
        py: number,
        pz: number,
        rx = 0,
      ): void => {
        const clampedHx = Math.max(0.05, hx);
        const clampedHy = Math.max(0.05, hy);
        const clampedHz = Math.max(0.05, hz);
        const convexR = Math.min(0.05, clampedHx * 0.5, clampedHy * 0.5, clampedHz * 0.5);
        ext.Set(clampedHx, clampedHy, clampedHz);
        const subShape = new J.BoxShape(ext, convexR);
        subShape.AddRef();
        subShapes.push(subShape);
        pos.Set(px, py, pz);
        if (rx !== 0) {
          const hr = rx * 0.5;
          rot.Set(Math.sin(hr), 0, 0, Math.cos(hr));
        } else {
          rot.Set(0, 0, 0, 1);
        }
        compoundSettings.AddShapeShape(pos, rot, subShape, 0);
      };

      const hw = width * 0.5;
      const hl = length * 0.5;
      const slabThick = Math.max(DECK_MIN_SLAB_THICKNESS_M, 0.9);
      const slabHalfT = slabThick * 0.5;
      const railBelowDeck = 0.2;
      const railHalfH = (effRailH + railBelowDeck) * 0.5;
      const railCenterY = (effRailH - railBelowDeck) * 0.5;
      const railHalfW = 0.13;
      const railCenterX = Math.max(railHalfW, hw - 0.11);

      if (Math.abs(camberM) <= 1e-4) {
        // 1. Primary flat solid snow riding slab (exact top face y = 0, bottom y = -slabThick)
        addBox(hw, slabHalfT, hl, 0, -slabHalfT, 0);

        // 3. Solid vertical guardrail curbs (>= 0.55 m tall above deck -> ny = 0 vertical guide face)
        if (effRailH > 0) {
          const railHalfL = Math.max(0.25, hl - 0.3);
          addBox(railHalfW, railHalfH, railHalfL, -railCenterX, railCenterY, 0);
          addBox(railHalfW, railHalfH, railHalfL, railCenterX, railCenterY, 0);
        }
      } else {
        // Curved parabolic deck (sagging suspension or camelback timber arch) subdivided into 12 smooth segments
        const segCount = 12;
        const dz = length / segCount;
        for (let k = 0; k < segCount; k++) {
          const z0 = -hl + k * dz;
          const z1 = z0 + dz;
          const u0 = z0 / hl;
          const u1 = z1 / hl;
          const y0 = camberM * (1 - u0 * u0);
          const y1 = camberM * (1 - u1 * u1);
          const zm = 0.5 * (z0 + z1);
          const ym = 0.5 * (y0 + y1);
          const segLen = Math.hypot(dz, y1 - y0) + 0.08;
          const rx = Math.atan2(y0 - y1, dz);
          const cosRx = Math.cos(rx);
          const sinRx = Math.sin(rx);
          addBox(
            hw,
            slabHalfT,
            segLen * 0.5,
            0,
            ym - slabHalfT * cosRx,
            zm - slabHalfT * sinRx,
            rx,
          );
          if (effRailH > 0) {
            const ryOff = railCenterY * cosRx;
            const rzOff = railCenterY * sinRx;
            addBox(railHalfW, railHalfH, segLen * 0.5, -railCenterX, ym + ryOff, zm + rzOff, rx);
            addBox(railHalfW, railHalfH, segLen * 0.5, railCenterX, ym + ryOff, zm + rzOff, rx);
          }
        }
      }

      // 2. Solid tilted entry (+Z) and exit (-Z) snow aprons flush at z = ±hl, y = 0
      if (apronLength > 0.05) {
        const drop = SNOW_BRIDGE_APRON_DROP_M;
        const slopeLen = Math.hypot(apronLength, drop);
        const alpha = Math.atan2(drop, apronLength);
        const cosA = Math.cos(alpha);
        const sinA = Math.sin(alpha);
        const apronHalfT = Math.max(DECK_MIN_SLAB_THICKNESS_M, 0.78) * 0.5;
        const apronHalfW = hw + SNOW_BRIDGE_APRON_FLARE_M * 0.45;
        const midY = -0.5 * drop - apronHalfT * cosA;
        const midZ = hl + 0.5 * apronLength - apronHalfT * sinA;

        // +Z entry apron (tilted downward along +Z -> rx = +alpha)
        addBox(apronHalfW, apronHalfT, slopeLen * 0.5, 0, midY, midZ, alpha);
        // -Z exit apron (tilted downward along -Z -> rx = -alpha)
        addBox(apronHalfW, apronHalfT, slopeLen * 0.5, 0, midY, -midZ, -alpha);
      }

      const res = compoundSettings.Create();
      if (!res.IsValid()) {
        const err = res.GetError().c_str();
        res.Clear();
        throw new Error(`Failed to create Jolt Deck StaticCompoundShape: ${err}`);
      }
      const shape = res.Get();
      shape.AddRef();
      res.Clear();
      return shape;
    } finally {
      J.destroy(ext);
      J.destroy(pos);
      J.destroy(rot);
      J.destroy(compoundSettings);
      for (let i = subShapes.length - 1; i >= 0; i--) {
        subShapes[i]!.Release();
      }
    }
  }

  private setQuatFromYawPitch(yawRad: number, pitchRad: number, out: JoltNS.Quat): void {
    const hy = yawRad * 0.5;
    const hp = pitchRad * 0.5;
    const sy = Math.sin(hy);
    const cy = Math.cos(hy);
    const sx = Math.sin(hp);
    const cx = Math.cos(hp);
    out.Set(cy * sx, sy * cx, -sy * sx, cy * cx);
  }
}
