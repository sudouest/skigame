import * as THREE from 'three';
import { SCENERY_SPAWN_SPECS } from '../../content/cameraClearance';
import { getCreatureDef } from '../../content/creatures';
import { getDeliveryZoneDef } from '../../content/deliveryZones';
import {
  getHazardDef,
  getRampDef,
  resolveHazardRenderPool,
} from '../../content/hazards';
import { getPresentDef, PRESENT_COMMON, PRESENT_TIERS } from '../../content/presents';
import { getStageDef, resolveStageRockStyle } from '../../content/stages';
import type { PresentTier } from '../../content/types';
import {
  CHARACTER_SCALE_TUNING,
  resolveChildScaleMultiplier,
  resolveChildSlotSpreadMultiplier,
  resolveCreatureScaleMultiplier,
  type CharacterScaleTuning,
  type OutlineVisibilityTuning,
} from '../../content/visibilityTuning';
import { FIXED_DT } from '../../core/fixedLoop';
import { clamp, lerp, lerpAngle } from '../../core/math';
import { hashCoords2DU32 } from '../../core/rng';
import {
  MAX_DECKS,
  MAX_RAMPS,
  MAX_SLALOM_GATES,
  type ReadonlySimState,
  type TerrainSegmentView,
  type TrailWindowView,
} from '../../sim/contracts';
import { attachAlphaToCoverageOpaqueMask } from './billboardMaterial';
import {
  CHARACTER_ATLAS_FRAMES,
  CHILD_SPRITE_BASE_HEIGHT_M,
  CHILD_SPRITE_BASE_WIDTH_M,
} from './characterSpriteAtlas';
import { DeliveryChildPlacementCache } from './contactShadows';
import { GoalSpectatorPlacementCache } from './goalSpectatorsCache';
import {
  createInstancedGeometryWithAttrs,
  hashStringU32,
  markAttributeUploadRange,
  type GraphicsUtils,
} from './graphicsUtils';
import type { ProceduralMeshAssets } from './meshFactory';
import {
  computeGoldenGlowStrength,
  computePresentGlowDistanceFade,
  createPresentModelAssets,
  DELUXE_SPARKLES_PER_PRESENT,
  evaluatePresentWorldPose,
  GOLDEN_GLOW_RINGS_PER_PRESENT,
  PRESENT_GOLDEN_GLOW_SPIN_RAD_PER_SEC,
  PRESENT_VISUAL_METRICS,
  type PresentModelAssets,
} from './models/presentModels';
import {
  computeHazardRockScale,
  computeOffPisteRockScale,
  computeOnPisteRockSnowChance,
  pickHazardRockArchetype,
  ROCK_ARCHETYPE_METRICS,
  ROCK_ARCHETYPES,
  type RockArchetype,
} from './models/rockModels';
import {
  createSkiRampAssets,
  resolveSkiRampVariant,
  SKI_RAMP_VARIANT_DIMS,
  type SkiRampAssets,
  type SkiRampVariant,
} from './models/skiRampModel';
import {
  SNOW_BRIDGE_SUSPENSION_DEF_ID,
} from '../../content/hazards';
import {
  createSnowBridgeAssets,
  SNOW_BRIDGE_BASE_DIMS,
} from './models/snowBridgeModel';
import {
  computeSlalomWindStrength,
  createCopingMarkerModelAsset,
  createSlalomGateAssets,
  createTripleSlalomGateAssets,
  SLALOM_POLE_OUTWARD_LEAN_RAD,
  type CopingMarkerModelAsset,
  type SlalomGateAssets,
} from './models/slalomGateModel';
import {
  applyVolumePreservingSquash,
  CHILD_SLOT_SPREAD_M,
  computeChildBeckonWeight,
  createBillboardAnimPose,
  evaluateChildAnimPose,
  evaluateCreatureAnimEntry,
  resolveChildVariant,
  resolveChildVisualScale,
  type CreatureAnimMetrics,
} from './spriteAnimation';
import {
  ATLAS_FRAMES,
  FROSTED_TREE_FRAMES,
  GREEN_TREE_FRAMES,
  TREE_FRAME_PROPORTIONS,
  type AtlasFrameRect,
} from './spriteAtlas';
import {
  createSmoothOutlineMaterial,
  syncOutlineMaterialForAspect,
} from './outlineShader';
import type { SceneryProvider, TileSceneryItem } from './sceneryCellStreamer';
import type { SharedToonMaterials } from './toonMaterials';

export const MAX_ROCKS_PER_VARIANT = 512;
export const MAX_STATIC_ROCKS_PER_VARIANT = 320;
export const OFF_PISTE_ROCK_OUTLINE_MAX_DIST_M = 110;
export const OFF_PISTE_ROCK_OUTLINE_BEHIND_M = 28;
export const PRESENT_CULL_BEHIND_M = 24;
export const PRESENT_CULL_FOG_MULT = 1.45;
const OFF_PISTE_ROCK_OUTLINE_MAX_DIST_SQ =
  OFF_PISTE_ROCK_OUTLINE_MAX_DIST_M * OFF_PISTE_ROCK_OUTLINE_MAX_DIST_M;
const MAX_DYNAMIC_ROCKS_PER_VARIANT = MAX_ROCKS_PER_VARIANT - MAX_STATIC_ROCKS_PER_VARIANT;
export const PRESENT_POOL_CAPACITIES: Readonly<Record<PresentTier, number>> = {
  common: 512,
  uncommon: 384,
  classic: 256,
  rare: 192,
  deluxe: 128,
};
const MAX_DELUXE_HALOS = 512;
const MAX_DELUXE_SPARKLES = 1280;
const MAX_GLOW_RINGS = 1024;
const GLOW_SPARKLES_STANDARD_COUNT = 3;
const MAX_DYNAMIC_BILLBOARDS = 1024;
export const MAX_CHARACTER_BILLBOARDS = 256;
export const MAX_STATIC_BILLBOARDS = 4096;

const _mat4 = new THREE.Matrix4();
const _lookMat = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _vfxPos = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _camTarget = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _camQuat = new THREE.Quaternion();
const _rollQuat = new THREE.Quaternion();
const _tiltQuat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _yAxis = new THREE.Vector3(0, 1, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);
const _normal = new THREE.Vector3();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const _scale = new THREE.Vector3();
const _presentOutlineBaseColor = new THREE.Color('#182235');
const _presentOutlineFrostColor = new THREE.Color('#8ea4bc');
const _childPoseScratch = createBillboardAnimPose('child_idle_0');
const _creaturePoseScratch = createBillboardAnimPose('bear_walk');
const _creatureMetricsScratch: CreatureAnimMetrics = {
  baseWidthM: 2.55,
  baseHeightM: 2.75,
  flipX: false,
};

interface BillboardMeshWrapper {
  readonly mesh: THREE.InstancedMesh;
  readonly uvRectArray: Float32Array;
  readonly uvRectAttr: THREE.InstancedBufferAttribute;
  readonly tiltArray: Float32Array;
  readonly tiltAttr: THREE.InstancedBufferAttribute;
  readonly capacity: number;
}

function createBillboardPoolMesh(
  gfx: GraphicsUtils,
  quadGeo: THREE.BufferGeometry,
  billboardMat: THREE.Material,
  capacity: number,
  label: string,
): BillboardMeshWrapper {
  const uvRectArray = new Float32Array(capacity * 4);
  const uvRectAttr = new THREE.InstancedBufferAttribute(uvRectArray, 4);
  const tiltArray = new Float32Array(capacity);
  const tiltAttr = new THREE.InstancedBufferAttribute(tiltArray, 1);
  const instGeo = createInstancedGeometryWithAttrs(gfx, quadGeo, `${label}_InstGeo`, [
    ['aUvRect', uvRectAttr],
    ['aTilt', tiltAttr],
  ]);

  const mesh = gfx.createInstancedMesh(instGeo, billboardMat, capacity, label);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  mesh.count = 0;
  attachAlphaToCoverageOpaqueMask(mesh);

  return { mesh, uvRectArray, uvRectAttr, tiltArray, tiltAttr, capacity };
}

function markBillboardPool(pool: BillboardMeshWrapper, count: number): void {
  pool.mesh.count = count;
  if (count > 0) {
    markAttributeUploadRange(pool.mesh.instanceMatrix, 0, count * 16);
    markAttributeUploadRange(pool.uvRectAttr, 0, count * 4);
    markAttributeUploadRange(pool.tiltAttr, 0, count);
  }
}

function writeUvRect(
  uvRectArray: Float32Array,
  index: number,
  rect: AtlasFrameRect,
  flipX: boolean,
): void {
  const base = index * 4;
  if (flipX) {
    uvRectArray[base] = rect.uOffset + rect.uScale;
    uvRectArray[base + 1] = rect.vOffset;
    uvRectArray[base + 2] = -rect.uScale;
    uvRectArray[base + 3] = rect.vScale;
  } else {
    uvRectArray[base] = rect.uOffset;
    uvRectArray[base + 1] = rect.vOffset;
    uvRectArray[base + 2] = rect.uScale;
    uvRectArray[base + 3] = rect.vScale;
  }
}

interface PresentPoolPair {
  readonly body: THREE.InstancedMesh;
  readonly outline: THREE.InstancedMesh;
  readonly glowArray: Float32Array;
  readonly glowAttr: THREE.InstancedBufferAttribute;
  readonly capacity: number;
  count: number;
}

interface GlowBillboardPoolWrapper {
  readonly mesh: THREE.InstancedMesh;
  readonly alphaArray: Float32Array;
  readonly alphaAttr: THREE.InstancedBufferAttribute;
  readonly capacity: number;
  count: number;
}

function createGlowBillboardPoolMesh(
  gfx: GraphicsUtils,
  quadGeo: THREE.BufferGeometry,
  glowMat: THREE.Material,
  capacity: number,
  renderOrder: number,
  label: string,
): GlowBillboardPoolWrapper {
  const alphaArray = new Float32Array(capacity);
  const alphaAttr = new THREE.InstancedBufferAttribute(alphaArray, 1);
  const instGeo = createInstancedGeometryWithAttrs(gfx, quadGeo, `${label}_InstGeo`, [
    ['aGlowAlpha', alphaAttr],
  ]);

  const mesh = gfx.createInstancedMesh(instGeo, glowMat, capacity, label);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = renderOrder;
  mesh.count = 0;

  return { mesh, alphaArray, alphaAttr, capacity, count: 0 };
}

interface SlalomPolePoolPair {
  readonly body: THREE.InstancedMesh;
  readonly outline: THREE.InstancedMesh;
  readonly phaseArray: Float32Array;
  readonly phaseAttr: THREE.InstancedBufferAttribute;
  readonly bendArray: Float32Array;
  readonly bendAttr: THREE.InstancedBufferAttribute;
  readonly capacity: number;
  count: number;
}

function commitBannerPolePool(pool: SlalomPolePoolPair): void {
  pool.body.count = pool.count;
  pool.outline.count = pool.count;
  if (pool.count > 0) {
    markAttributeUploadRange(pool.body.instanceMatrix, 0, pool.count * 16);
    markAttributeUploadRange(pool.outline.instanceMatrix, 0, pool.count * 16);
    markAttributeUploadRange(pool.phaseAttr, 0, pool.count * 2);
  }
}

interface RampPoolTriplet {
  readonly body: THREE.InstancedMesh;
  readonly outline: THREE.InstancedMesh;
  readonly glow: THREE.InstancedMesh;
  readonly baseW: number;
  readonly baseH: number;
  readonly baseL: number;
  count: number;
}

interface RockPoolPair {
  readonly body: THREE.InstancedMesh;
  readonly outline: THREE.InstancedMesh;
  readonly capacity: number;
  count: number;
}

interface RockPoolVariants {
  readonly bare: RockPoolPair;
  readonly snowy: RockPoolPair;
}

interface OffPisteRockPoolPair {
  readonly body: THREE.InstancedMesh;
  readonly outline: THREE.InstancedMesh;
  readonly capacity: number;
  count: number;
  outlineCount: number;
}

interface OffPisteRockPoolVariants {
  readonly bare: OffPisteRockPoolPair;
  readonly snowy: OffPisteRockPoolPair;
}

function matchSegmentOrSpurStageId(
  seg: TerrainSegmentView | null | undefined,
  segmentId: number,
): string | null {
  if (!seg) return null;
  if (seg.id === segmentId) return seg.stageId;
  const spurs = seg.sideSpurs;
  if (spurs) {
    for (let i = 0; i < spurs.length; i++) {
      const spur = spurs[i]!;
      if (spur.id === segmentId) return spur.stageId;
    }
  }
  return null;
}

function resolveSegmentStageId(
  trailWindow: TrailWindowView | undefined,
  segmentId: number,
  fallbackStageId: string,
): string {
  if (trailWindow) {
    return (
      matchSegmentOrSpurStageId(trailWindow.curr, segmentId) ??
      matchSegmentOrSpurStageId(trailWindow.nextLeft, segmentId) ??
      matchSegmentOrSpurStageId(trailWindow.nextCenter, segmentId) ??
      matchSegmentOrSpurStageId(trailWindow.nextRight, segmentId) ??
      matchSegmentOrSpurStageId(trailWindow.prev, segmentId) ??
      fallbackStageId
    );
  }
  return fallbackStageId;
}

function composeRockQuaternion(
  nx: number,
  ny: number,
  nz: number,
  slopeTiltFactor: number,
  yawRad: number,
  outQuat: THREE.Quaternion,
): number {
  let unitNy = 1;
  if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
    _normal.set(nx, ny, nz);
    const lenSq = _normal.lengthSq();
    if (Number.isFinite(lenSq) && lenSq > 1e-6) {
      _normal.multiplyScalar(1 / Math.sqrt(lenSq));
      unitNy = _normal.y;
    } else {
      _normal.set(0, 1, 0);
    }
  } else {
    _normal.set(0, 1, 0);
  }

  if (_normal.y < -0.999) {
    _tiltQuat.set(1, 0, 0, 0);
  } else {
    _tiltQuat.setFromUnitVectors(_up, _normal);
  }

  const safeYaw = Number.isFinite(yawRad) ? yawRad : 0;
  outQuat.identity().slerp(_tiltQuat, slopeTiltFactor);
  _yawQuat.setFromAxisAngle(_yAxis, safeYaw);
  outQuat.multiply(_yawQuat);
  return unitNy;
}

/**
 * Contiguously packed GPU InstancedMesh pools (`frustumCulled = false`) for 3D props,
 * selective smooth-normal inverted-hull outlines, and 2.5D cylindrical billboards.
 * Zero per-frame heap allocations inside `sync()`.
 */
export class InstancePools {
  readonly rootGroup: THREE.Group;

  private readonly rockPools: Readonly<Record<RockArchetype, RockPoolVariants>>;
  private readonly rockPoolList: readonly RockPoolPair[];
  private readonly offPisteRockPools: Readonly<Record<RockArchetype, OffPisteRockPoolVariants>>;
  private readonly offPisteRockPoolList: readonly OffPisteRockPoolPair[];
  private sceneryCamX = 0;
  private sceneryCamZ = 0;
  private sceneryFwdX = 0;
  private sceneryFwdZ = -1;
  private readonly presentAssets: PresentModelAssets;
  private readonly presentOutlineMaterial: THREE.ShaderMaterial;
  private presentOutlineBaseWidth = 0.045;
  private presentOutlineBaseMin = 0.0025;
  private presentOutlineBaseMax = 0.016;
  private readonly presentPools: Readonly<Record<PresentTier, PresentPoolPair>>;
  private readonly presentPoolList: readonly PresentPoolPair[];
  private readonly presentDeluxeHalos: GlowBillboardPoolWrapper;
  private readonly presentDeluxeSparkles: GlowBillboardPoolWrapper;
  private readonly presentGlowRings: GlowBillboardPoolWrapper;
  private readonly presentGlowPoolList: readonly GlowBillboardPoolWrapper[];
  private readonly rampPools: Readonly<Record<SkiRampVariant, RampPoolTriplet>>;
  private readonly rampPoolList: readonly RampPoolTriplet[];
  private readonly suspensionBridgePool: {
    readonly body: THREE.InstancedMesh;
    readonly outline: THREE.InstancedMesh;
    readonly capacity: number;
    count: number;
  };
  private readonly archBridgePool: {
    readonly body: THREE.InstancedMesh;
    readonly outline: THREE.InstancedMesh;
    readonly capacity: number;
    count: number;
  };
  private readonly slalomAssets: SlalomGateAssets;
  private readonly slalomPole: SlalomPolePoolPair;
  private readonly slalomAssets3x: SlalomGateAssets;
  private readonly slalomPole3x: SlalomPolePoolPair;
  private readonly copingMarkerAssets: CopingMarkerModelAsset;
  private readonly copingMarkerPole: SlalomPolePoolPair;

  private readonly dynamicBillboards: BillboardMeshWrapper;
  private readonly characterBillboards: BillboardMeshWrapper;
  private readonly staticBillboards: BillboardMeshWrapper;
  private readonly scaleTuning: CharacterScaleTuning;
  private readonly fallbackChildCache = new DeliveryChildPlacementCache();
  private staticPackCount = 0;
  private lastSceneryRevision = -1;
  private lastSceneryProvider: SceneryProvider | null = null;
  private lastPresentElapsedSec = -1;
  private presentSpinTimeSec = 0;
  private glowSpinOffsetRad = 0;
  private glowRingSpinRad = 0;
  private slalomWindPhaseRad = 0;
  private slalomWindStrength = 0;

  // Lightweight dirty-tracking keys for static entity pools (hazards, ramps, slalom poles)
  private lastHazardWorldGen = -1;
  private lastHazardRebase = -1;
  private lastHazardCount = -1;
  private lastHazardStageId = '';
  private lastHazardDefHash = 0;
  private lastHazardChecksum = NaN;
  private lastRampWorldGen = -1;
  private lastRampRebase = -1;
  private lastRampCount = -1;
  private lastRampDefHash = 0;
  private lastRampChecksum = NaN;
  private lastDeckWorldGen = -1;
  private lastDeckRebase = -1;
  private lastDeckCount = -1;
  private lastDeckDefHash = 0;
  private lastDeckChecksum = NaN;
  private lastSlalomWorldGen = -1;
  private lastSlalomRebase = -1;
  private lastSlalomCount = -1;
  private lastSlalomChecksum = NaN;
  private slalomBendDirty = false;
  private slalom3xBendDirty = false;

  private readonly packStaticSceneryVisitor = (
    ox: number,
    oy: number,
    oz: number,
    item: TileSceneryItem,
  ): boolean => {
    if (item.kind === 'rock') {
      const variants = this.offPisteRockPools[item.rockArchetype];
      const pool = item.rockSnowy ? variants.snowy : variants.bare;
      if (pool.count < pool.capacity) {
        const wx = ox + item.localX;
        const wz = oz + item.localZ;
        _pos.set(wx, oy + item.localY, wz);
        composeRockQuaternion(
          item.normalX,
          item.normalY,
          item.normalZ,
          ROCK_ARCHETYPE_METRICS[item.rockArchetype].slopeTiltFactor,
          item.yawRad,
          _quat,
        );
        computeOffPisteRockScale(item.rockArchetype, item.width, item.height, _scale);
        _mat4.compose(_pos, _quat, _scale);
        pool.body.setMatrixAt(pool.count, _mat4);
        pool.count++;
        const dx = wx - this.sceneryCamX;
        const dz = wz - this.sceneryCamZ;
        const distSq = dx * dx + dz * dz;
        const ahead = dx * this.sceneryFwdX + dz * this.sceneryFwdZ;
        if (
          distSq <= OFF_PISTE_ROCK_OUTLINE_MAX_DIST_SQ &&
          ahead >= -OFF_PISTE_ROCK_OUTLINE_BEHIND_M
        ) {
          pool.outline.setMatrixAt(pool.outlineCount, _mat4);
          pool.outlineCount++;
        }
      }
      return true;
    }

    if (this.staticPackCount >= this.staticBillboards.capacity) return true;
    _pos.set(ox + item.localX, oy + item.localY, oz + item.localZ);
    _quat.identity();
    _scale.set(item.width, item.height, 1);
    _mat4.compose(_pos, _quat, _scale);

    this.staticBillboards.mesh.setMatrixAt(this.staticPackCount, _mat4);
    this.staticBillboards.tiltArray[this.staticPackCount] = 0;
    writeUvRect(
      this.staticBillboards.uvRectArray,
      this.staticPackCount,
      ATLAS_FRAMES[item.frame],
      item.flipX,
    );
    this.staticPackCount++;
    return true;
  };

  constructor(
    gfx: GraphicsUtils,
    materials: SharedToonMaterials,
    outlineMat: THREE.Material,
    billboardMat: THREE.Material,
    billboardQuadGeo: THREE.BufferGeometry,
    assets: ProceduralMeshAssets,
    characterBillboardMat?: THREE.Material,
    scaleTuning: CharacterScaleTuning = CHARACTER_SCALE_TUNING,
    rampAssets?: SkiRampAssets,
    presentAssets?: PresentModelAssets,
  ) {
    this.scaleTuning = scaleTuning;
    this.rootGroup = new THREE.Group();
    this.rootGroup.name = 'InstancePoolsRoot';

    const makePoolMesh = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      cap: number,
      name: string,
      castShadow: boolean,
    ): THREE.InstancedMesh => {
      const mesh = gfx.createInstancedMesh(geo, mat, cap, name);
      mesh.frustumCulled = false;
      mesh.castShadow = castShadow;
      mesh.receiveShadow = false;
      mesh.count = 0;
      this.rootGroup.add(mesh);
      return mesh;
    };
    const makeOutlinedPair = (
      geo: THREE.BufferGeometry,
      cap: number,
      name: string,
      bodyMaterial: THREE.Material = materials.propToonMaterial,
      outlineGeo: THREE.BufferGeometry = geo,
      outlineMaterial: THREE.Material = outlineMat,
      castShadow = true,
    ): [THREE.InstancedMesh, THREE.InstancedMesh] => [
      makePoolMesh(geo, bodyMaterial, cap, name, castShadow),
      makePoolMesh(outlineGeo, outlineMaterial, cap, `${name}_Outline`, false),
    ];

    const rockPoolsMap = {} as Record<RockArchetype, RockPoolVariants>;
    const rockList: RockPoolPair[] = [];
    const offPisteRockPoolsMap = {} as Record<RockArchetype, OffPisteRockPoolVariants>;
    const offPisteRockList: OffPisteRockPoolPair[] = [];
    for (let i = 0; i < ROCK_ARCHETYPES.length; i++) {
      const archetype = ROCK_ARCHETYPES[i]!;
      const geos = assets.rockModels.variants[archetype];
      const makeRockPool = (snowy: boolean): RockPoolPair => {
        const geo = snowy ? geos.snowy : geos.bare;
        const [body, outline] = makeOutlinedPair(
          geo,
          MAX_DYNAMIC_ROCKS_PER_VARIANT,
          `RockPool_${archetype}_${snowy ? 'snowy' : 'bare'}`,
        );
        const pair: RockPoolPair = {
          body,
          outline,
          capacity: MAX_DYNAMIC_ROCKS_PER_VARIANT,
          count: 0,
        };
        rockList.push(pair);
        return pair;
      };
      const makeOffPisteRockPool = (snowy: boolean): OffPisteRockPoolPair => {
        const geo = snowy ? geos.snowy : geos.bare;
        const [body, outline] = makeOutlinedPair(
          geo,
          MAX_STATIC_ROCKS_PER_VARIANT,
          `OffPisteRockPool_${archetype}_${snowy ? 'snowy' : 'bare'}`,
          materials.propToonMaterial,
          geo,
          outlineMat,
          false,
        );
        const pair: OffPisteRockPoolPair = {
          body,
          outline,
          capacity: MAX_STATIC_ROCKS_PER_VARIANT,
          count: 0,
          outlineCount: 0,
        };
        offPisteRockList.push(pair);
        return pair;
      };
      rockPoolsMap[archetype] = { bare: makeRockPool(false), snowy: makeRockPool(true) };
      offPisteRockPoolsMap[archetype] = {
        bare: makeOffPisteRockPool(false),
        snowy: makeOffPisteRockPool(true),
      };
    }
    this.rockPools = rockPoolsMap;
    this.rockPoolList = rockList;
    this.offPisteRockPools = offPisteRockPoolsMap;
    this.offPisteRockPoolList = offPisteRockList;

    this.presentAssets = presentAssets ?? createPresentModelAssets(gfx, materials);
    this.presentOutlineMaterial = createSmoothOutlineMaterial(gfx);
    this.presentOutlineMaterial.name = 'PresentOutlineMaterial';
    gfx.markAsCache(this.presentOutlineMaterial, 'PresentOutlineMaterial');
    this.syncOutlineAspect(16 / 9);
    const presentPoolsMap = {} as Record<PresentTier, PresentPoolPair>;
    const presentList: PresentPoolPair[] = [];
    for (let i = 0; i < PRESENT_TIERS.length; i++) {
      const tier = PRESENT_TIERS[i]!;
      const cap = PRESENT_POOL_CAPACITIES[tier];
      const baseGeo = this.presentAssets.geometries[tier];
      const glowArray = new Float32Array(cap);
      const glowAttr = new THREE.InstancedBufferAttribute(glowArray, 1);
      const instGeo = createInstancedGeometryWithAttrs(gfx, baseGeo, `PresentPool_${tier}_InstGeo`, [
        ['aGoldenGlow', glowAttr],
      ]);
      const [body, outline] = makeOutlinedPair(
        instGeo, cap, `PresentPool_${tier}`, this.presentAssets.trailMaterials[tier], baseGeo,
        this.presentOutlineMaterial,
      );
      const pair: PresentPoolPair = { body, outline, glowArray, glowAttr, capacity: cap, count: 0 };
      presentPoolsMap[tier] = pair;
      presentList.push(pair);
    }
    this.presentPools = presentPoolsMap;
    this.presentPoolList = presentList;

    this.presentDeluxeHalos = createGlowBillboardPoolMesh(gfx, this.presentAssets.haloQuadGeo, this.presentAssets.haloMaterial, MAX_DELUXE_HALOS, 2, 'PresentDeluxeHaloPool');
    this.presentDeluxeSparkles = createGlowBillboardPoolMesh(gfx, this.presentAssets.sparkleQuadGeo, this.presentAssets.sparkleMaterial, MAX_DELUXE_SPARKLES, 3, 'PresentDeluxeSparklePool');
    this.presentGlowRings = createGlowBillboardPoolMesh(gfx, this.presentAssets.glowRingGeo, this.presentAssets.glowRingMaterial, MAX_GLOW_RINGS, 2, 'PresentGlowRingPool');
    this.presentGlowPoolList = [this.presentDeluxeHalos, this.presentDeluxeSparkles, this.presentGlowRings];
    this.rootGroup.add(this.presentDeluxeHalos.mesh, this.presentDeluxeSparkles.mesh, this.presentGlowRings.mesh);

    const resolvedRampAssets = rampAssets ?? createSkiRampAssets(gfx, materials);
    const makeRampTriplet = (variant: SkiRampVariant, baseName: string): RampPoolTriplet => {
      const geos = resolvedRampAssets.variants[variant];
      const dims = SKI_RAMP_VARIANT_DIMS[variant];
      const [body, outline] = makeOutlinedPair(geos.bodyGeo, MAX_RAMPS, baseName, resolvedRampAssets.toonMaterial);
      const glow = makePoolMesh(geos.glowGeo, resolvedRampAssets.glowMaterial, MAX_RAMPS, `${baseName}_Glow`, false);
      return { body, outline, glow, baseW: dims.width, baseH: dims.height, baseL: dims.length, count: 0 };
    };
    this.rampPools = {
      gentle: makeRampTriplet('gentle', 'RampGentlePool'),
      standard: makeRampTriplet('standard', 'RampPool'),
      steep: makeRampTriplet('steep', 'RampSteepPool'),
    };
    this.rampPoolList = [this.rampPools.gentle, this.rampPools.standard, this.rampPools.steep];

    const bridgeAssets = createSnowBridgeAssets(gfx, materials);
    const [suspBody, suspOutline] = makeOutlinedPair(
      bridgeAssets.suspensionBodyGeo,
      MAX_DECKS,
      'SuspensionBridgePool',
      bridgeAssets.toonMaterial,
    );
    suspBody.castShadow = true;
    suspBody.receiveShadow = true;
    suspOutline.castShadow = false;
    suspOutline.receiveShadow = false;
    this.suspensionBridgePool = {
      body: suspBody,
      outline: suspOutline,
      capacity: MAX_DECKS,
      count: 0,
    };

    const [archBody, archOutline] = makeOutlinedPair(
      bridgeAssets.archBodyGeo,
      MAX_DECKS,
      'ArchBridgePool',
      bridgeAssets.toonMaterial,
    );
    archBody.castShadow = true;
    archBody.receiveShadow = true;
    archOutline.castShadow = false;
    archOutline.receiveShadow = false;
    this.archBridgePool = {
      body: archBody,
      outline: archOutline,
      capacity: MAX_DECKS,
      count: 0,
    };

    this.slalomAssets = createSlalomGateAssets(gfx, materials, outlineMat);
    const maxSlalomPoles = MAX_SLALOM_GATES * 2;
    const phaseArray = new Float32Array(maxSlalomPoles * 2);
    const phaseAttr = new THREE.InstancedBufferAttribute(phaseArray, 2);
    const bendArray = new Float32Array(maxSlalomPoles * 2);
    const bendAttr = new THREE.InstancedBufferAttribute(bendArray, 2);
    bendAttr.setUsage(THREE.DynamicDrawUsage);
    const slalomInstGeo = createInstancedGeometryWithAttrs(
      gfx, this.slalomAssets.poleGeo, 'SlalomPolePool_InstGeo',
      [['aFlagPhase', phaseAttr], ['aPoleBend', bendAttr]],
      ['position', 'normal', 'uv', 'aSmoothNormal', 'aFlagWave', 'aPoleFlex'],
    );
    const [slalomBody, slalomOutline] = makeOutlinedPair(
      slalomInstGeo, maxSlalomPoles, 'SlalomPolePool', this.slalomAssets.toonMaterial,
      slalomInstGeo, this.slalomAssets.outlineMaterial,
    );
    slalomBody.customDepthMaterial = this.slalomAssets.depthMaterial;
    gfx.syncCustomMaterials(slalomBody);

    this.slalomPole = {
      body: slalomBody,
      outline: slalomOutline,
      phaseArray,
      phaseAttr,
      bendArray,
      bendAttr,
      capacity: maxSlalomPoles,
      count: 0,
    };

    this.slalomAssets3x = createTripleSlalomGateAssets(gfx, materials, outlineMat);
    const phase3xArray = new Float32Array(maxSlalomPoles * 2);
    const phase3xAttr = new THREE.InstancedBufferAttribute(phase3xArray, 2);
    const bend3xArray = new Float32Array(maxSlalomPoles * 2);
    const bend3xAttr = new THREE.InstancedBufferAttribute(bend3xArray, 2);
    bend3xAttr.setUsage(THREE.DynamicDrawUsage);
    const slalom3xInstGeo = createInstancedGeometryWithAttrs(
      gfx, this.slalomAssets3x.poleGeo, 'SlalomPole3xPool_InstGeo',
      [['aFlagPhase', phase3xAttr], ['aPoleBend', bend3xAttr]],
      ['position', 'normal', 'uv', 'aSmoothNormal', 'aFlagWave', 'aPoleFlex'],
    );
    const [slalom3xBody, slalom3xOutline] = makeOutlinedPair(
      slalom3xInstGeo, maxSlalomPoles, 'SlalomPole3xPool', this.slalomAssets3x.toonMaterial,
      slalom3xInstGeo, this.slalomAssets3x.outlineMaterial,
    );
    slalom3xBody.customDepthMaterial = this.slalomAssets3x.depthMaterial;
    gfx.syncCustomMaterials(slalom3xBody);

    this.slalomPole3x = {
      body: slalom3xBody,
      outline: slalom3xOutline,
      phaseArray: phase3xArray,
      phaseAttr: phase3xAttr,
      bendArray: bend3xArray,
      bendAttr: bend3xAttr,
      capacity: maxSlalomPoles,
      count: 0,
    };

    this.copingMarkerAssets = createCopingMarkerModelAsset(gfx, materials, outlineMat);
    const copingPhaseArray = new Float32Array(maxSlalomPoles * 2);
    const copingPhaseAttr = new THREE.InstancedBufferAttribute(copingPhaseArray, 2);
    const copingBendArray = new Float32Array(maxSlalomPoles * 2);
    const copingBendAttr = new THREE.InstancedBufferAttribute(copingBendArray, 2);
    const copingInstGeo = createInstancedGeometryWithAttrs(
      gfx, this.copingMarkerAssets.poleGeo, 'CopingMarkerPool_InstGeo',
      [['aFlagPhase', copingPhaseAttr], ['aPoleBend', copingBendAttr]],
      ['position', 'normal', 'uv', 'aSmoothNormal', 'aFlagWave', 'aPoleFlex'],
    );
    const [copingBody, copingOutline] = makeOutlinedPair(
      copingInstGeo, maxSlalomPoles, 'CopingMarkerPool', this.copingMarkerAssets.toonMaterial,
      copingInstGeo, this.copingMarkerAssets.outlineMaterial,
    );
    copingBody.customDepthMaterial = this.copingMarkerAssets.depthMaterial;
    gfx.syncCustomMaterials(copingBody);

    this.copingMarkerPole = {
      body: copingBody,
      outline: copingOutline,
      phaseArray: copingPhaseArray,
      phaseAttr: copingPhaseAttr,
      bendArray: copingBendArray,
      bendAttr: copingBendAttr,
      capacity: maxSlalomPoles,
      count: 0,
    };

    this.dynamicBillboards = createBillboardPoolMesh(
      gfx,
      billboardQuadGeo,
      billboardMat,
      MAX_DYNAMIC_BILLBOARDS,
      'DynamicBillboardPool',
    );
    this.dynamicBillboards.mesh.castShadow = false;
    this.characterBillboards = createBillboardPoolMesh(
      gfx,
      billboardQuadGeo,
      characterBillboardMat ?? billboardMat,
      MAX_CHARACTER_BILLBOARDS,
      'CharacterBillboardPool',
    );
    this.characterBillboards.mesh.castShadow = false;
    this.staticBillboards = createBillboardPoolMesh(
      gfx,
      billboardQuadGeo,
      billboardMat,
      MAX_STATIC_BILLBOARDS,
      'StaticSceneryBillboardPool',
    );
    this.staticBillboards.mesh.castShadow = false;
    this.rootGroup.add(
      this.dynamicBillboards.mesh,
      this.characterBillboards.mesh,
      this.staticBillboards.mesh,
    );
  }

  syncOutlineAspect(aspect: number, outlineTuning?: OutlineVisibilityTuning): void {
    syncOutlineMaterialForAspect(this.presentOutlineMaterial, aspect, outlineTuning);
    const uW = this.presentOutlineMaterial.uniforms.uOutlineWidth?.value;
    const uMin = this.presentOutlineMaterial.uniforms.uMinClipOffset?.value;
    const uMax = this.presentOutlineMaterial.uniforms.uMaxClipOffset?.value;
    this.presentOutlineBaseWidth = typeof uW === 'number' && Number.isFinite(uW) ? uW : 0.045;
    this.presentOutlineBaseMin = typeof uMin === 'number' && Number.isFinite(uMin) ? uMin : 0.0025;
    this.presentOutlineBaseMax = typeof uMax === 'number' && Number.isFinite(uMax) ? uMax : 0.016;
  }

  sync(
    simState: ReadonlySimState,
    alpha: number,
    sceneryProvider: SceneryProvider,
    camera?: THREE.Camera,
    frameDtSec?: number,
    deliveryChildCache?: DeliveryChildPlacementCache,
    goalSpectatorCache?: GoalSpectatorPlacementCache,
    bagFullBlend?: number,
  ): void {
    const t = clamp(alpha, 0, 1);
    const elapsed = simState.elapsedSec;
    this.presentAssets.uPresentTime.value = elapsed;
    const activeFrostedChance =
      getStageDef(simState.activeStageId)?.layout.scenery.frostedPineChance ?? 0.2;

    const camPosX = lerp(simState.prevCamera.posX, simState.currCamera.posX, t);
    const camPosY = lerp(simState.prevCamera.posY, simState.currCamera.posY, t);
    const camPosZ = lerp(simState.prevCamera.posZ, simState.currCamera.posZ, t);
    const camLookX = lerp(simState.prevCamera.lookAtX, simState.currCamera.lookAtX, t);
    const camLookY = lerp(simState.prevCamera.lookAtY, simState.currCamera.lookAtY, t);
    const camLookZ = lerp(simState.prevCamera.lookAtZ, simState.currCamera.lookAtZ, t);
    let refFwdX: number;
    let refFwdZ: number;
    if (camera) {
      _camPos.copy(camera.position);
      _camQuat.copy(camera.quaternion);
      _camFwd.set(0, 0, -1).applyQuaternion(_camQuat);
      refFwdX = _camFwd.x;
      refFwdZ = _camFwd.z;
    } else {
      _camPos.set(camPosX, camPosY, camPosZ);
      _camTarget.set(camLookX, camLookY, camLookZ);
      if (_camPos.distanceToSquared(_camTarget) > 1e-6) {
        _lookMat.lookAt(_camPos, _camTarget, _up);
        _camQuat.setFromRotationMatrix(_lookMat);
      } else {
        _camQuat.identity();
      }
      refFwdX = camLookX - camPosX;
      refFwdZ = camLookZ - camPosZ;
    }
    const refFwdLen = Math.hypot(refFwdX, refFwdZ);
    const camFwdX = refFwdLen > 1e-4 ? refFwdX / refFwdLen : 0;
    const camFwdZ = refFwdLen > 1e-4 ? refFwdZ / refFwdLen : -1;
    const camRightX = -camFwdZ;
    const camRightZ = camFwdX;

    // 1. Static Off-Trail Scenery (dedicated non-shadow-casting rock pools with distance-culled outlines)
    const sceneryDirty =
      sceneryProvider !== this.lastSceneryProvider ||
      sceneryProvider.sceneryRevision !== this.lastSceneryRevision;
    if (sceneryDirty) {
      this.lastSceneryProvider = sceneryProvider;
      this.lastSceneryRevision = sceneryProvider.sceneryRevision;
      this.staticPackCount = 0;
      for (let p = 0; p < this.offPisteRockPoolList.length; p++) {
        const pool = this.offPisteRockPoolList[p]!;
        pool.count = 0;
        pool.outlineCount = 0;
      }
      this.sceneryCamX = _camPos.x;
      this.sceneryCamZ = _camPos.z;
      this.sceneryFwdX = camFwdX;
      this.sceneryFwdZ = camFwdZ;
      sceneryProvider.forEachActiveScenery(this.packStaticSceneryVisitor);

      for (let p = 0; p < this.offPisteRockPoolList.length; p++) {
        const pool = this.offPisteRockPoolList[p]!;
        pool.body.count = pool.count;
        pool.outline.count = pool.outlineCount;
        if (pool.count > 0) {
          markAttributeUploadRange(pool.body.instanceMatrix, 0, pool.count * 16);
        }
        if (pool.outlineCount > 0) {
          markAttributeUploadRange(pool.outline.instanceMatrix, 0, pool.outlineCount * 16);
        }
      }
      markBillboardPool(this.staticBillboards, this.staticPackCount);
    }

    // 2. Hazards (dirty-tracked; on-piste 3D rock variants cast shadows & keep outlines, pine_tree billboards)
    const hazards = simState.entities.hazards;
    const tw = simState.trailWindow;
    let hazardChecksum =
      simState.rebase.offsetX * 0.73 +
      simState.rebase.offsetZ * 1.19 +
      (tw.prev?.id ?? -1) * 3.1 +
      tw.curr.id * 5.3 +
      (tw.nextLeft?.id ?? -1) * 7.7 +
      (tw.nextCenter?.id ?? -1) * 11.1 +
      (tw.nextRight?.id ?? -1) * 13.3;
    let hazardDefHash = 0;
    for (let i = 0; i < hazards.count; i++) {
      const k = i + 1;
      hazardDefHash = (Math.imul(hazardDefHash, 31) ^ hashStringU32(hazards.defIds[i]!)) >>> 0;
      hazardChecksum +=
        hazards.posX[i]! * (0.41 * k) + hazards.posY[i]! * (0.83 * k) + hazards.posZ[i]! * (0.59 * k) +
        hazards.yawRad[i]! * (1.27 * k) + hazards.scale[i]! * (2.33 * k) +
        hazards.radius[i]! * (2.71 * k) + hazards.height[i]! * (3.07 * k) +
        hazards.normalX[i]! * (3.53 * k) + hazards.normalY[i]! * (4.19 * k) + hazards.normalZ[i]! * (4.63 * k) +
        (hazards.segmentIds[i] ?? 0) * (1.71 * k);
    }
    const hazardsChanged =
      simState.worldGeneration !== this.lastHazardWorldGen ||
      simState.rebase.rebaseCount !== this.lastHazardRebase ||
      hazards.count !== this.lastHazardCount ||
      simState.activeStageId !== this.lastHazardStageId ||
      hazardDefHash !== this.lastHazardDefHash ||
      hazardChecksum !== this.lastHazardChecksum;

    if (hazardsChanged) {
      this.lastHazardWorldGen = simState.worldGeneration;
      this.lastHazardRebase = simState.rebase.rebaseCount;
      this.lastHazardCount = hazards.count;
      this.lastHazardStageId = simState.activeStageId;
      this.lastHazardDefHash = hazardDefHash;
      this.lastHazardChecksum = hazardChecksum;

      for (let p = 0; p < this.rockPoolList.length; p++) {
        this.rockPoolList[p]!.count = 0;
      }
      let dynBbCount = 0;

      for (let i = 0; i < hazards.count; i++) {
        const defId = hazards.defIds[i]!;
        const def = getHazardDef(defId);
        const px = hazards.posX[i]!;
        const py = hazards.posY[i]!;
        const pz = hazards.posZ[i]!;
        const yaw = hazards.yawRad[i]!;
        const segId = hazards.segmentIds[i] ?? 0;
        const hazardStageId = resolveSegmentStageId(tw, segId, simState.activeStageId);
        const hazardStage = getStageDef(hazardStageId);
        const hazardFrostedChance =
          hazardStage?.layout.scenery.frostedPineChance ?? activeFrostedChance;

        if (resolveHazardRenderPool(def) === 'tree_billboard') {
          if (dynBbCount >= this.dynamicBillboards.capacity) continue;
          const hScale = hazards.scale[i] || 1;
          const absQx = Math.round((px + simState.rebase.offsetX) * 4);
          const absQz = Math.round((pz + simState.rebase.offsetZ) * 4);
          const hHash = hashCoords2DU32(absQx, absQz, (segId ^ 0x7f4a7c15) >>> 0);
          const useFrosted = (hHash & 0xffff) / 65536 < hazardFrostedChance;
          const pool = useFrosted ? FROSTED_TREE_FRAMES : GREEN_TREE_FRAMES;
          const frame = pool[(hHash >>> 16) % pool.length]!;
          const flipX = ((hHash >>> 24) & 1) === 1;
          const prop = TREE_FRAME_PROPORTIONS[frame];
          let w: number;
          let h: number;
          if (prop) {
            const baseH = SCENERY_SPAWN_SPECS.onPisteTreeBaseHeightM * hScale * prop.heightScale;
            w = baseH * prop.aspect;
            h = baseH;
          } else {
            w = 4.6 * hScale;
            h = SCENERY_SPAWN_SPECS.onPisteTreeBaseHeightM * hScale;
          }
          _pos.set(px, py, pz);
          _quat.identity();
          _scale.set(w, h, 1);
          _mat4.compose(_pos, _quat, _scale);
          this.dynamicBillboards.mesh.setMatrixAt(dynBbCount, _mat4);
          this.dynamicBillboards.tiltArray[dynBbCount] = 0;
          writeUvRect(
            this.dynamicBillboards.uvRectArray,
            dynBbCount,
            ATLAS_FRAMES[frame],
            flipX,
          );
          dynBbCount++;
          continue;
        }

        const absQx = Math.round((px + simState.rebase.offsetX) * 4);
        const absQz = Math.round((pz + simState.rebase.offsetZ) * 4);
        const hHash = hashCoords2DU32(absQx, absQz, (segId ^ 0x5f3759df) >>> 0);
        const rockStyle = resolveStageRockStyle(hazardStage);
        const archetype = pickHazardRockArchetype(def ?? defId, hHash, rockStyle);
        const snowy =
          ((hHash >>> 16) & 0xffff) / 65536 < computeOnPisteRockSnowChance(hazardFrostedChance);
        const variants = this.rockPools[archetype];
        const pool = snowy ? variants.snowy : variants.bare;

        const r = hazards.radius[i]! > 0 ? hazards.radius[i]! : (def?.collider.radius ?? 1);
        const h = hazards.height[i]! > 0 ? hazards.height[i]! : (def?.collider.height ?? 1);
        computeHazardRockScale(archetype, r, h, 1.0, _scale);

        const unitNy = composeRockQuaternion(
          hazards.normalX[i]!,
          hazards.normalY[i]!,
          hazards.normalZ[i]!,
          ROCK_ARCHETYPE_METRICS[archetype].slopeTiltFactor,
          yaw,
          _quat,
        );
        // Match off-piste computeScenerySlopeSinkY diameter factor (2 * radius * 0.45) so steep bases seat flush.
        const sinkY = Math.max(0, 1 - unitNy) * _scale.x * 0.9;
        _pos.set(px, py - sinkY, pz);
        _mat4.compose(_pos, _quat, _scale);

        const dst = pool.count;
        if (dst < pool.capacity) {
          pool.body.setMatrixAt(dst, _mat4);
          pool.outline.setMatrixAt(dst, _mat4);
          pool.count++;
        }
      }

      for (let p = 0; p < this.rockPoolList.length; p++) {
        const pool = this.rockPoolList[p]!;
        pool.body.count = pool.count;
        pool.outline.count = pool.count;
        if (pool.count > 0) {
          markAttributeUploadRange(pool.body.instanceMatrix, 0, pool.count * 16);
          markAttributeUploadRange(pool.outline.instanceMatrix, 0, pool.count * 16);
        }
      }

      markBillboardPool(this.dynamicBillboards, dynBbCount);
    }

    // 3. Presents (5 tiered collectible boxes + Golden Glow / Deluxe additive halo & rising sparkles)
    for (let p = 0; p < this.presentPoolList.length; p++) {
      this.presentPoolList[p]!.count = 0;
    }
    this.presentDeluxeHalos.count = 0;
    this.presentDeluxeSparkles.count = 0;
    this.presentGlowRings.count = 0;

    const isInitialOrReset =
      this.lastPresentElapsedSec < 0 || elapsed < this.lastPresentElapsedSec;
    if (elapsed < this.lastPresentElapsedSec) {
      this.glowSpinOffsetRad = 0;
      this.glowRingSpinRad = 0;
      this.slalomWindPhaseRad = 0;
      this.slalomWindStrength = 0;
    }
    const glowDt = !isInitialOrReset
      ? clamp(elapsed - this.lastPresentElapsedSec, 0, 2.0)
      : 0;
    this.lastPresentElapsedSec = elapsed;

    const resolvedBagFull =
      bagFullBlend !== undefined && Number.isFinite(bagFullBlend)
        ? clamp(bagFullBlend, 0, 1)
        : simState.maxCarryCapacity > 0 && simState.carriedCount >= simState.maxCarryCapacity
          ? 1
          : 0;
    const activeLoot = 1 - resolvedBagFull;
    this.presentAssets.uBagFull.value = resolvedBagFull;

    const uOutW = this.presentOutlineMaterial.uniforms.uOutlineWidth;
    const uOutMin = this.presentOutlineMaterial.uniforms.uMinClipOffset;
    const uOutMax = this.presentOutlineMaterial.uniforms.uMaxClipOffset;
    const uOutCol = this.presentOutlineMaterial.uniforms.uOutlineColor;
    if (uOutW) uOutW.value = this.presentOutlineBaseWidth * activeLoot;
    if (uOutMin) uOutMin.value = this.presentOutlineBaseMin * activeLoot;
    if (uOutMax) uOutMax.value = this.presentOutlineBaseMax * activeLoot;
    if (uOutCol?.value instanceof THREE.Color) {
      uOutCol.value.copy(_presentOutlineBaseColor).lerp(_presentOutlineFrostColor, resolvedBagFull);
    }

    if (isInitialOrReset) {
      this.presentSpinTimeSec = elapsed;
    } else if (!simState.paused && glowDt > 0) {
      this.presentSpinTimeSec += glowDt * activeLoot;
    }

    const targetWind = computeSlalomWindStrength(simState.activeWeather.windLateral);
    const rawDt =
      frameDtSec !== undefined && Number.isFinite(frameDtSec) && frameDtSec > 0
        ? clamp(frameDtSec, 0, 0.1)
        : isInitialOrReset
          ? clamp(elapsed, 0, 2.0)
          : glowDt;
    if (isInitialOrReset) {
      this.slalomWindStrength = targetWind;
    } else if (rawDt > 0) {
      this.slalomWindStrength = lerp(
        this.slalomWindStrength,
        targetWind,
        clamp(rawDt * 2.5, 0, 1),
      );
    }
    if ((!simState.paused || simState.tickCount === 0) && rawDt > 0) {
      const omega = 10.8 + this.slalomWindStrength * 8.4;
      this.slalomWindPhaseRad = (this.slalomWindPhaseRad + rawDt * omega) % (Math.PI * 400);
    }
    this.slalomAssets.uFlagWindPhase.value = this.slalomWindPhaseRad;
    this.slalomAssets.uFlagWindStrength.value = this.slalomWindStrength;
    this.slalomAssets3x.uFlagWindPhase.value = this.slalomWindPhaseRad;
    this.slalomAssets3x.uFlagWindStrength.value = this.slalomWindStrength;
    this.copingMarkerAssets.uFlagWindPhase.value = this.slalomWindPhaseRad;
    this.copingMarkerAssets.uFlagWindStrength.value = this.slalomWindStrength;

    const glowStrength = computeGoldenGlowStrength(simState.goldenGlowRemainingSec);
    this.presentAssets.uGoldenGlow.value = glowStrength;
    if (glowStrength > 0 && activeLoot > 0.001 && !simState.paused) {
      const spinDt = isInitialOrReset ? clamp(elapsed, 0, 2.0) : glowDt;
      if (spinDt > 0) {
        this.glowSpinOffsetRad =
          (this.glowSpinOffsetRad + spinDt * PRESENT_GOLDEN_GLOW_SPIN_RAD_PER_SEC * activeLoot) %
          (Math.PI * 2);
        this.glowRingSpinRad = (this.glowRingSpinRad + spinDt * 6.4 * activeLoot) % (Math.PI * 2);
      }
    }

    const trailFwdX = camFwdX;
    const trailFwdZ = camFwdZ;
    const skierPosX = lerp(simState.prevSkier.posX, simState.currSkier.posX, t);
    const skierPosZ = lerp(simState.prevSkier.posZ, simState.currSkier.posZ, t);

    const fogDistM = simState.activeWeather.fogDistanceM;
    const maxPresentDistM = Math.max(fogDistM, 65) * PRESENT_CULL_FOG_MULT;
    const maxPresentDistSq = maxPresentDistM * maxPresentDistM;
    const presents = simState.entities.presents;
    const pDeflected = presents.deflected;
    const pPrevX = presents.prevPosX;
    const pPrevY = presents.prevPosY;
    const pPrevZ = presents.prevPosZ;
    const pPrevSpin = presents.prevDeflectSpinRad;
    const pSpin = presents.deflectSpinRad;
    const pDeflectP = presents.deflectProgress;
    const pAxisX = presents.deflectAxisX;
    const pAxisZ = presents.deflectAxisZ;
    for (let i = 0; i < presents.count; i++) {
      if (presents.collected[i]! !== 0) continue;
      const def = getPresentDef(presents.defIds[i]!) ?? PRESENT_COMMON;
      const pool = this.presentPools[def.tier];
      const bobPhase = presents.bobPhase[i]!;
      const isDeflected = pDeflected !== undefined && pDeflected[i] === 1;
      const px =
        isDeflected && pPrevX !== undefined
          ? lerp(pPrevX[i]!, presents.posX[i]!, t)
          : presents.posX[i]!;
      const py =
        isDeflected && pPrevY !== undefined
          ? lerp(pPrevY[i]!, presents.posY[i]!, t)
          : presents.posY[i]!;
      const pz =
        isDeflected && pPrevZ !== undefined
          ? lerp(pPrevZ[i]!, presents.posZ[i]!, t)
          : presents.posZ[i]!;
      const deflectP = isDeflected && pDeflectP !== undefined ? pDeflectP[i]! : 0;
      const deflectSpin =
        isDeflected && pPrevSpin !== undefined && pSpin !== undefined
          ? lerp(pPrevSpin[i]!, pSpin[i]!, t)
          : 0;
      const axisX = isDeflected && pAxisX !== undefined ? pAxisX[i]! : 0;
      const axisZ = isDeflected && pAxisZ !== undefined ? pAxisZ[i]! : 1;

      const dxCam = px - _camPos.x;
      const dzCam = pz - _camPos.z;
      const camAhead = dxCam * camFwdX + dzCam * camFwdZ;
      if (camAhead < -PRESENT_CULL_BEHIND_M || dxCam * dxCam + dzCam * dzCam > maxPresentDistSq) {
        continue;
      }

      const aheadDist = (px - skierPosX) * trailFwdX + (pz - skierPosZ) * trailFwdZ;
      const presentGlowStrength =
        activeLoot > 0.02 && glowStrength > 0 && aheadDist >= -8.0 ? glowStrength * activeLoot : 0;

      evaluatePresentWorldPose(
        def,
        px,
        py,
        pz,
        presents.normalX[i] ?? 0,
        presents.normalY[i] ?? 1,
        presents.normalZ[i] ?? 0,
        bobPhase,
        this.presentSpinTimeSec,
        _pos,
        _quat,
        _scale,
        presentGlowStrength,
        this.glowSpinOffsetRad,
        resolvedBagFull,
        deflectP,
        deflectSpin,
        axisX,
        axisZ,
      );

      if (pool.count < pool.capacity) {
        _mat4.compose(_pos, _quat, _scale);
        const dst = pool.count++;
        pool.body.setMatrixAt(dst, _mat4);
        pool.outline.setMatrixAt(dst, _mat4);
        pool.glowArray[dst] = presentGlowStrength;
      }

      const showGoldenAura = presentGlowStrength > 0.01;
      const showDeluxeHalo = def.effects.hasGoldenHalo && activeLoot > 0.02;
      const showDeluxeSparkles = def.effects.hasRisingSparkles && activeLoot > 0.02;
      if (showDeluxeHalo || showDeluxeSparkles || showGoldenAura) {
        const metrics = PRESENT_VISUAL_METRICS[def.tier];
        const toCamX = _camPos.x - _pos.x;
        const toCamY = _camPos.y - (_pos.y + metrics.centerY);
        const toCamZ = _camPos.z - _pos.z;
        const camDist = Math.hypot(toCamX, toCamY, toCamZ);
        const fogVis = computePresentGlowDistanceFade(camDist, fogDistM);
        if (fogVis <= 0.01) continue;

        const invDist = camDist > 1e-4 ? 1 / camDist : 0;
        const dirX = camDist > 1e-4 ? toCamX * invDist : 0;
        const dirY = camDist > 1e-4 ? toCamY * invDist : 0;
        const dirZ = camDist > 1e-4 ? toCamZ * invDist : 1;

        if (showDeluxeHalo) {
          const boost = showGoldenAura ? 1 + 0.28 * presentGlowStrength : 1.0;
          if (this.presentDeluxeHalos.count < this.presentDeluxeHalos.capacity) {
            const hIdx = this.presentDeluxeHalos.count++;
            _vfxPos.set(
              _pos.x - dirX * 0.68,
              _pos.y + 0.88 - dirY * 0.68,
              _pos.z - dirZ * 0.68,
            );
            const hScale = 2.25 * boost * (0.94 + 0.06 * Math.sin(elapsed * 2.4 + bobPhase));
            _scale.setScalar(hScale);
            _mat4.compose(_vfxPos, _camQuat, _scale);
            this.presentDeluxeHalos.mesh.setMatrixAt(hIdx, _mat4);
            this.presentDeluxeHalos.alphaArray[hIdx] =
              Math.min(1, 0.38 * boost) * activeLoot * fogVis;
          }
          if (this.presentDeluxeHalos.count < this.presentDeluxeHalos.capacity) {
            const hIdx = this.presentDeluxeHalos.count++;
            _vfxPos.set(
              _pos.x + dirX * 0.08,
              _pos.y + 1.72 + dirY * 0.08,
              _pos.z + dirZ * 0.08,
            );
            const cScale = 1.45 * boost * (0.92 + 0.08 * Math.sin(elapsed * 3.6 + bobPhase + 1.1));
            _scale.setScalar(cScale);
            _mat4.compose(_vfxPos, _camQuat, _scale);
            this.presentDeluxeHalos.mesh.setMatrixAt(hIdx, _mat4);
            this.presentDeluxeHalos.alphaArray[hIdx] =
              Math.min(1, 0.62 * boost) * activeLoot * fogVis;
          }
        } else if (showGoldenAura) {
          if (this.presentDeluxeHalos.count < this.presentDeluxeHalos.capacity) {
            const hIdx = this.presentDeluxeHalos.count++;
            _vfxPos.set(
              _pos.x - dirX * 0.48,
              _pos.y + metrics.centerY - dirY * 0.48,
              _pos.z - dirZ * 0.48,
            );
            const baseScale = 1.35 + metrics.centerY * 0.9;
            const pulse = 0.88 + 0.14 * Math.sin(elapsed * 5.2 + bobPhase);
            _scale.setScalar(baseScale * pulse);
            _mat4.compose(_vfxPos, _camQuat, _scale);
            this.presentDeluxeHalos.mesh.setMatrixAt(hIdx, _mat4);
            this.presentDeluxeHalos.alphaArray[hIdx] = 0.62 * presentGlowStrength * fogVis;
          }
        }

        if (showGoldenAura) {
          const baseRingR = (metrics.shadowRadiusM * 1.42 + 0.14) * (0.74 + 0.26 * presentGlowStrength);
          for (let r = 0; r < GOLDEN_GLOW_RINGS_PER_PRESENT; r++) {
            if (this.presentGlowRings.count >= this.presentGlowRings.capacity) break;
            const rIdx = this.presentGlowRings.count++;
            const isPrimary = r === 0;
            const pitch = isPrimary
              ? 0.24 + 0.06 * Math.sin(elapsed * 4.2 + bobPhase)
              : -0.34;
            const yaw = isPrimary
              ? this.glowRingSpinRad + bobPhase
              : -this.glowRingSpinRad + bobPhase * 1.7 + 1.4;
            const roll = isPrimary ? 0.08 * Math.cos(elapsed * 3.8 + bobPhase) : 0.22;
            const ringScale = isPrimary ? baseRingR : baseRingR * 1.12;
            const ringAlpha = (isPrimary ? 0.92 : 0.68) * presentGlowStrength * fogVis;

            _vfxPos.set(_pos.x, _pos.y + metrics.centerY + (isPrimary ? 0 : 0.08), _pos.z);
            _euler.set(pitch, yaw, roll, 'YXZ');
            _quat.setFromEuler(_euler);
            _scale.set(ringScale, ringScale, ringScale);
            _mat4.compose(_vfxPos, _quat, _scale);
            this.presentGlowRings.mesh.setMatrixAt(rIdx, _mat4);
            this.presentGlowRings.alphaArray[rIdx] = ringAlpha;
          }
        }

        const sparkleCount = showDeluxeSparkles
          ? DELUXE_SPARKLES_PER_PRESENT
          : showGoldenAura
            ? GLOW_SPARKLES_STANDARD_COUNT
            : 0;
        if (sparkleCount > 0) {
          const riseHeight = showDeluxeSparkles ? 2.15 : 0.75 + metrics.centerY;
          const baseRadius = showDeluxeSparkles ? 0.44 : 0.42;
          const alphaMul = showDeluxeSparkles
            ? 0.92 * activeLoot
            : 0.78 * presentGlowStrength;
          for (let k = 0; k < sparkleCount; k++) {
            if (this.presentDeluxeSparkles.count >= this.presentDeluxeSparkles.capacity) break;
            const sIdx = this.presentDeluxeSparkles.count++;
            const rawPhase = elapsed * (0.58 + (k & 3) * 0.07) + bobPhase * 0.159 + k / sparkleCount;
            const u = ((rawPhase % 1) + 1) % 1;
            const theta = u * Math.PI * 2.2 + k * ((Math.PI * 2) / sparkleCount) + bobPhase;
            const radius = baseRadius + 0.22 * Math.sin(k * 1.9 + u * Math.PI);
            const sy = _pos.y + 0.18 + u * riseHeight;
            const sx = _pos.x + Math.cos(theta) * radius;
            const sz = _pos.z + Math.sin(theta) * radius;
            const fade = Math.sin(u * Math.PI);
            const twinkle = 0.68 + 0.32 * Math.sin(elapsed * 9.0 + k * 2.1 + bobPhase);
            const spSize = (0.16 + 0.14 * twinkle) * (0.45 + 0.55 * fade);

            _vfxPos.set(sx, sy, sz);
            _rollQuat.setFromAxisAngle(_zAxis, elapsed * 1.4 + k * 0.9);
            _quat.copy(_camQuat).multiply(_rollQuat);
            _scale.setScalar(spSize);
            _mat4.compose(_vfxPos, _quat, _scale);

            this.presentDeluxeSparkles.mesh.setMatrixAt(sIdx, _mat4);
            this.presentDeluxeSparkles.alphaArray[sIdx] = fade * twinkle * alphaMul * fogVis;
          }
        }
      }
    }

    const hidePresentOutlines = resolvedBagFull >= 0.96;
    for (let p = 0; p < this.presentPoolList.length; p++) {
      const pool = this.presentPoolList[p]!;
      pool.body.count = pool.count;
      pool.outline.count = hidePresentOutlines ? 0 : pool.count;
      if (pool.count > 0) {
        markAttributeUploadRange(pool.body.instanceMatrix, 0, pool.count * 16);
        if (pool.outline.count > 0) {
          markAttributeUploadRange(pool.outline.instanceMatrix, 0, pool.outline.count * 16);
        }
        markAttributeUploadRange(pool.glowAttr, 0, pool.count);
      }
    }

    for (let p = 0; p < this.presentGlowPoolList.length; p++) {
      const gp = this.presentGlowPoolList[p]!;
      gp.mesh.count = gp.count;
      if (gp.count > 0) {
        markAttributeUploadRange(gp.mesh.instanceMatrix, 0, gp.count * 16);
        markAttributeUploadRange(gp.alphaAttr, 0, gp.count);
      }
    }

    // 3. Ski Ramps (dirty-tracked; routed by preset variant with 1:1 canonical geometry)
    const ramps = simState.entities.ramps;
    const rampLimit = Math.min(ramps.count, MAX_RAMPS);
    let rampChecksum = 0;
    let rampDefHash = 0;
    for (let i = 0; i < rampLimit; i++) {
      const k = i + 1;
      rampDefHash = (Math.imul(rampDefHash, 31) ^ hashStringU32(ramps.defIds[i]!)) >>> 0;
      rampChecksum +=
        ramps.posX[i]! * (0.43 * k) + ramps.posY[i]! * (0.89 * k) + ramps.posZ[i]! * (0.61 * k) +
        ramps.pitchRad[i]! * (1.31 * k) + ramps.yawRad[i]! * (1.97 * k) +
        ramps.width[i]! * (0.29 * k) + ramps.height[i]! * (0.53 * k) + ramps.length[i]! * (0.79 * k);
    }
    if (
      simState.worldGeneration !== this.lastRampWorldGen ||
      simState.rebase.rebaseCount !== this.lastRampRebase ||
      rampLimit !== this.lastRampCount ||
      rampDefHash !== this.lastRampDefHash ||
      rampChecksum !== this.lastRampChecksum
    ) {
      this.lastRampWorldGen = simState.worldGeneration;
      this.lastRampRebase = simState.rebase.rebaseCount;
      this.lastRampCount = rampLimit;
      this.lastRampDefHash = rampDefHash;
      this.lastRampChecksum = rampChecksum;

      const gentlePool = this.rampPools.gentle;
      const standardPool = this.rampPools.standard;
      const steepPool = this.rampPools.steep;
      gentlePool.count = 0;
      standardPool.count = 0;
      steepPool.count = 0;

      for (let i = 0; i < rampLimit; i++) {
        const defId = ramps.defIds[i]!;
        const def = getRampDef(defId);
        const variant = resolveSkiRampVariant(defId);
        const pool =
          variant === 'gentle'
            ? gentlePool
            : variant === 'steep'
              ? steepPool
              : standardPool;

        const w = ramps.width[i]! > 0 ? ramps.width[i]! : (def?.width ?? pool.baseW);
        const h = ramps.height[i]! > 0 ? ramps.height[i]! : (def?.height ?? pool.baseH);
        const l = ramps.length[i]! > 0 ? ramps.length[i]! : (def?.length ?? pool.baseL);

        _pos.set(ramps.posX[i]!, ramps.posY[i]!, ramps.posZ[i]!);
        _euler.set(ramps.pitchRad[i]!, ramps.yawRad[i]!, 0, 'YXZ');
        _quat.setFromEuler(_euler);
        _scale.set(w / pool.baseW, h / pool.baseH, l / pool.baseL);
        _mat4.compose(_pos, _quat, _scale);

        const dst = pool.count++;
        pool.body.setMatrixAt(dst, _mat4);
        pool.outline.setMatrixAt(dst, _mat4);
        pool.glow.setMatrixAt(dst, _mat4);
      }

      for (let p = 0; p < this.rampPoolList.length; p++) {
        const pool = this.rampPoolList[p]!;
        pool.body.count = pool.count;
        pool.outline.count = pool.count;
        pool.glow.count = pool.count;
        if (pool.count > 0) {
          markAttributeUploadRange(pool.body.instanceMatrix, 0, pool.count * 16);
          markAttributeUploadRange(pool.outline.instanceMatrix, 0, pool.count * 16);
          markAttributeUploadRange(pool.glow.instanceMatrix, 0, pool.count * 16);
        }
      }
    }

    // 3a. Rideable Decks (dirty-tracked; suspension & timber arch crevasse bridges)
    const decks = simState.entities.decks;
    const deckLimit = Math.min(decks.count, MAX_DECKS);
    let deckChecksum = 0;
    let deckDefHash = 0;
    for (let i = 0; i < deckLimit; i++) {
      const k = i + 1;
      deckDefHash = (Math.imul(deckDefHash, 31) ^ hashStringU32(decks.defIds[i]!)) >>> 0;
      deckChecksum +=
        decks.posX[i]! * (0.43 * k) +
        decks.posY[i]! * (0.89 * k) +
        decks.posZ[i]! * (0.61 * k) +
        decks.pitchRad[i]! * (1.31 * k) +
        decks.yawRad[i]! * (1.97 * k) +
        decks.width[i]! * (0.29 * k) +
        decks.archDrop[i]! * (0.53 * k) +
        decks.length[i]! * (0.79 * k);
    }
    if (
      simState.worldGeneration !== this.lastDeckWorldGen ||
      simState.rebase.rebaseCount !== this.lastDeckRebase ||
      deckLimit !== this.lastDeckCount ||
      deckDefHash !== this.lastDeckDefHash ||
      deckChecksum !== this.lastDeckChecksum
    ) {
      this.lastDeckWorldGen = simState.worldGeneration;
      this.lastDeckRebase = simState.rebase.rebaseCount;
      this.lastDeckCount = deckLimit;
      this.lastDeckDefHash = deckDefHash;
      this.lastDeckChecksum = deckChecksum;

      this.suspensionBridgePool.count = 0;
      this.archBridgePool.count = 0;
      for (let i = 0; i < deckLimit; i++) {
        const pool =
          decks.defIds[i] === SNOW_BRIDGE_SUSPENSION_DEF_ID
            ? this.suspensionBridgePool
            : this.archBridgePool;
        if (pool.count >= pool.capacity) continue;
        const w = decks.width[i]! > 0 ? decks.width[i]! : SNOW_BRIDGE_BASE_DIMS.width;
        const l = decks.length[i]! > 0 ? decks.length[i]! : SNOW_BRIDGE_BASE_DIMS.length;
        _pos.set(decks.posX[i]!, decks.posY[i]!, decks.posZ[i]!);
        _euler.set(decks.pitchRad[i]!, decks.yawRad[i]!, 0, 'YXZ');
        _quat.setFromEuler(_euler);
        // Keep Y scale strictly 1.0 so deck camber, apron drop (-SNOW_BRIDGE_APRON_DROP_M),
        // guardrail curb height, and portal overhead clearance stay 1:1 with Jolt physics bounds.
        _scale.set(
          w / SNOW_BRIDGE_BASE_DIMS.width,
          1,
          l / SNOW_BRIDGE_BASE_DIMS.length,
        );
        _mat4.compose(_pos, _quat, _scale);
        const dst = pool.count++;
        pool.body.setMatrixAt(dst, _mat4);
        pool.outline.setMatrixAt(dst, _mat4);
      }
      this.suspensionBridgePool.body.count = this.suspensionBridgePool.count;
      this.suspensionBridgePool.outline.count = this.suspensionBridgePool.count;
      if (this.suspensionBridgePool.count > 0) {
        markAttributeUploadRange(
          this.suspensionBridgePool.body.instanceMatrix,
          0,
          this.suspensionBridgePool.count * 16,
        );
        markAttributeUploadRange(
          this.suspensionBridgePool.outline.instanceMatrix,
          0,
          this.suspensionBridgePool.count * 16,
        );
      }
      this.archBridgePool.body.count = this.archBridgePool.count;
      this.archBridgePool.outline.count = this.archBridgePool.count;
      if (this.archBridgePool.count > 0) {
        markAttributeUploadRange(
          this.archBridgePool.body.instanceMatrix,
          0,
          this.archBridgePool.count * 16,
        );
        markAttributeUploadRange(
          this.archBridgePool.outline.instanceMatrix,
          0,
          this.archBridgePool.count * 16,
        );
      }
    }

    // 3b. Slalom Gate Poles (dirty-tracked; wind flutter runs on GPU via uniforms)
    const slalomGates = simState.entities.slalomGates;
    const gateLimit = Math.min(slalomGates.count, MAX_SLALOM_GATES);
    let slalomChecksum = simState.rebase.offsetX * 0.67 + simState.rebase.offsetZ * 1.13;
    for (let i = 0; i < gateLimit; i++) {
      const k = i + 1;
      slalomChecksum +=
        slalomGates.posX[i]! * (0.47 * k) +
        slalomGates.posY[i]! * (0.83 * k) +
        slalomGates.posZ[i]! * (0.61 * k) +
        slalomGates.leftPosY[i]! * (0.89 * k) +
        slalomGates.rightPosY[i]! * (0.97 * k) +
        slalomGates.yawRad[i]! * (1.37 * k) +
        slalomGates.halfWidth[i]! * (1.91 * k) +
        (slalomGates.tiltRad[i] ?? 0) * (3.17 * k) +
        slalomGates.markerStyle[i]! * (11.3 * k) +
        (slalomGates.pointMultiplier[i] ?? 2) * (13.7 * k) +
        slalomGates.passed[i]! * (17.3 * k) +
        (slalomGates.segmentIds[i] ?? 0) * (2.51 * k);
    }
    const slalomRepacked =
      simState.worldGeneration !== this.lastSlalomWorldGen ||
      simState.rebase.rebaseCount !== this.lastSlalomRebase ||
      gateLimit !== this.lastSlalomCount ||
      slalomChecksum !== this.lastSlalomChecksum;
    if (slalomRepacked) {
      this.lastSlalomWorldGen = simState.worldGeneration;
      this.lastSlalomRebase = simState.rebase.rebaseCount;
      this.lastSlalomCount = gateLimit;
      this.lastSlalomChecksum = slalomChecksum;

      const slalomPool = this.slalomPole;
      const slalomPool3x = this.slalomPole3x;
      const copingPool = this.copingMarkerPole;
      slalomPool.count = 0;
      slalomPool3x.count = 0;
      copingPool.count = 0;
      for (let i = 0; i < gateLimit; i++) {
        const gx = slalomGates.posX[i]!;
        const gz = slalomGates.posZ[i]!;
        const leftY = slalomGates.leftPosY[i]!;
        const rightY = slalomGates.rightPosY[i]!;
        const yaw = slalomGates.yawRad[i]!;
        const halfW = slalomGates.halfWidth[i]!;
        const tiltRad = slalomGates.tiltRad[i] ?? 0;
        const hasTilt = Math.abs(tiltRad) > 1e-4;
        const leftRoll = hasTilt ? tiltRad - SLALOM_POLE_OUTWARD_LEAN_RAD : 0;
        const rightRoll = hasTilt ? -tiltRad - SLALOM_POLE_OUTWARD_LEAN_RAD : 0;
        const isCopingMarker = slalomGates.markerStyle[i] === 1;
        const isTripleGate = !isCopingMarker && (slalomGates.pointMultiplier[i] ?? 2) >= 2.5;
        const pool = isCopingMarker ? copingPool : isTripleGate ? slalomPool3x : slalomPool;
        const rightX = Math.cos(yaw);
        const rightZ = -Math.sin(yaw);

        const absQx = Math.round((gx + simState.rebase.offsetX) * 2);
        const absQz = Math.round((gz + simState.rebase.offsetZ) * 2);
        const segId = slalomGates.segmentIds[i] ?? 0;
        const leftHash = hashCoords2DU32(absQx, absQz, (segId ^ 0x3c6ef372) >>> 0);
        const rightHash = hashCoords2DU32(absQx + 17, absQz - 31, (segId ^ 0x9e3779b1) >>> 0);

        const leftPhase = ((leftHash & 0xffff) / 65536) * Math.PI * 2;
        const leftSpeedStep = (leftHash >>> 16) % 11;
        const leftSpeed = 0.8 + leftSpeedStep * 0.04;

        const rightPhaseOffset = 2.1 + ((rightHash & 0xffff) / 65536) * 2.1;
        const rightPhase = (leftPhase + rightPhaseOffset) % (Math.PI * 2);
        const rightSpeedDelta = 2 + ((rightHash >>> 16) % 4);
        const rightSpeedStep = (leftSpeedStep + rightSpeedDelta) % 11;
        const rightSpeed = 0.8 + rightSpeedStep * 0.04;

        // Left post (+X pennant points inward toward gate center)
        if (pool.count < pool.capacity) {
          _pos.set(gx - rightX * halfW, leftY, gz - rightZ * halfW);
          _euler.set(0, yaw, leftRoll, 'YXZ');
          _quat.setFromEuler(_euler);
          _scale.setScalar(1);
          _mat4.compose(_pos, _quat, _scale);
          const dst = pool.count++;
          pool.body.setMatrixAt(dst, _mat4);
          pool.outline.setMatrixAt(dst, _mat4);
          pool.phaseArray[dst * 2] = leftPhase;
          pool.phaseArray[dst * 2 + 1] = leftSpeed;
        }
        // Right post (rotated PI so +X pennant mirrors inward toward gate center)
        if (pool.count < pool.capacity) {
          _pos.set(gx + rightX * halfW, rightY, gz + rightZ * halfW);
          _euler.set(0, yaw + Math.PI, rightRoll, 'YXZ');
          _quat.setFromEuler(_euler);
          _scale.setScalar(1);
          _mat4.compose(_pos, _quat, _scale);
          const dst = pool.count++;
          pool.body.setMatrixAt(dst, _mat4);
          pool.outline.setMatrixAt(dst, _mat4);
          pool.phaseArray[dst * 2] = rightPhase;
          pool.phaseArray[dst * 2 + 1] = rightSpeed;
        }
      }
      commitBannerPolePool(slalomPool);
      commitBannerPolePool(slalomPool3x);
      commitBannerPolePool(copingPool);
    }

    // Update per-instance slalom pole spring-back bend attribute for 2x and 3x pools (left: +b, right: -b due to PI yaw)
    {
      const pool2x = this.slalomPole;
      const pool3x = this.slalomPole3x;
      const bends2x = pool2x.bendArray;
      const bends3x = pool3x.bendArray;
      let anyBending2x = false;
      let anyBending3x = false;
      let dst2x = 0;
      let dst3x = 0;
      for (let i = 0; i < gateLimit; i++) {
        if (slalomGates.markerStyle[i] === 1) continue;
        const isTriple = (slalomGates.pointMultiplier[i] ?? 2) >= 2.5;
        const lbx = lerp(slalomGates.prevLeftBendX[i]!, slalomGates.leftBendX[i]!, t);
        const lbz = lerp(slalomGates.prevLeftBendZ[i]!, slalomGates.leftBendZ[i]!, t);
        const rbx = lerp(slalomGates.prevRightBendX[i]!, slalomGates.rightBendX[i]!, t);
        const rbz = lerp(slalomGates.prevRightBendZ[i]!, slalomGates.rightBendZ[i]!, t);
        if (isTriple) {
          if (dst3x < pool3x.capacity) {
            bends3x[dst3x * 2] = lbx;
            bends3x[dst3x * 2 + 1] = lbz;
          }
          if (dst3x + 1 < pool3x.capacity) {
            bends3x[(dst3x + 1) * 2] = -rbx;
            bends3x[(dst3x + 1) * 2 + 1] = -rbz;
          }
          dst3x += 2;
          if (lbx !== 0 || lbz !== 0 || rbx !== 0 || rbz !== 0) {
            anyBending3x = true;
          }
        } else {
          if (dst2x < pool2x.capacity) {
            bends2x[dst2x * 2] = lbx;
            bends2x[dst2x * 2 + 1] = lbz;
          }
          if (dst2x + 1 < pool2x.capacity) {
            bends2x[(dst2x + 1) * 2] = -rbx;
            bends2x[(dst2x + 1) * 2 + 1] = -rbz;
          }
          dst2x += 2;
          if (lbx !== 0 || lbz !== 0 || rbx !== 0 || rbz !== 0) {
            anyBending2x = true;
          }
        }
      }
      if ((anyBending2x || this.slalomBendDirty || slalomRepacked) && pool2x.count > 0) {
        markAttributeUploadRange(pool2x.bendAttr, 0, pool2x.count * 2);
      }
      if ((anyBending3x || this.slalom3xBendDirty || slalomRepacked) && pool3x.count > 0) {
        markAttributeUploadRange(pool3x.bendAttr, 0, pool3x.count * 2);
      }
      this.slalomBendDirty = anyBending2x;
      this.slalom3xBendDirty = anyBending3x;
    }

    // 4. Waiting / Cheering Children at DeliveryZones (shared DeliveryChildPlacementCache)
    const childScaleMult = resolveChildScaleMultiplier(this.scaleTuning);
    const childSpreadM = CHILD_SLOT_SPREAD_M * resolveChildSlotSpreadMultiplier(this.scaleTuning);
    const creatureScaleMult = resolveCreatureScaleMultiplier(this.scaleTuning);
    const childCache = deliveryChildCache ?? this.fallbackChildCache;
    childCache.sync(simState, childSpreadM);

    let charBbCount = 0;
    const zones = simState.entities.deliveryZones;
    for (let k = 0; k < childCache.count; k++) {
      if (charBbCount >= this.characterBillboards.capacity) break;
      const zIdx = childCache.zoneIndex[k]!;
      const c = childCache.childIndex[k]!;
      const zoneDef = getDeliveryZoneDef(zones.defIds[zIdx]!);
      const celebTimer = zones.celebratingTimer[zIdx]!;
      const beckonWeight = computeChildBeckonWeight(
        simState.carriedCount,
        zones.active[zIdx]! !== 0,
        simState.currSkier.posX,
        simState.currSkier.posZ,
        zones.posX[zIdx]!,
        zones.posZ[zIdx]!,
      );
      const childScale = resolveChildVisualScale(zoneDef, c);
      const variant = resolveChildVariant(zoneDef, c, childCache.zoneHash[k]!);
      const flipX = c % 2 === 1;
      evaluateChildAnimPose(
        elapsed,
        celebTimer,
        c,
        _childPoseScratch,
        flipX,
        variant,
        beckonWeight,
      );

      const finalChildScale = childScale * childScaleMult;

      _pos.set(
        childCache.posX[k]!,
        childCache.posY[k]! + _childPoseScratch.offsetY * childScaleMult,
        childCache.posZ[k]!,
      );
      _quat.identity();
      _scale.set(
        CHILD_SPRITE_BASE_WIDTH_M * finalChildScale * _childPoseScratch.scaleX,
        CHILD_SPRITE_BASE_HEIGHT_M * finalChildScale * _childPoseScratch.scaleY,
        1,
      );
      _mat4.compose(_pos, _quat, _scale);

      this.characterBillboards.mesh.setMatrixAt(charBbCount, _mat4);
      this.characterBillboards.tiltArray[charBbCount] = _childPoseScratch.tiltRad;
      writeUvRect(
        this.characterBillboards.uvRectArray,
        charBbCount,
        CHARACTER_ATLAS_FRAMES[_childPoseScratch.frame],
        flipX,
      );
      charBbCount++;
    }

    // 4b. Goal Stage Village cheering & idling spectators (0 extra draw calls — shares characterBillboards pool!)
    if (goalSpectatorCache) {
      goalSpectatorCache.sync(simState);
      for (let k = 0; k < goalSpectatorCache.count; k++) {
        if (charBbCount >= this.characterBillboards.capacity) break;
        const spec = goalSpectatorCache.specs[k]!;
        const timer = goalSpectatorCache.cheerTimer[k]!;
        const flipX = goalSpectatorCache.facingFlipX[k]! !== 0;
        const walkSpeed = goalSpectatorCache.idleWalkSpeed01[k]!;
        const animClock = elapsed * (1 + walkSpeed * 0.75) + spec.phaseOffset;
        evaluateChildAnimPose(
          animClock,
          timer,
          0,
          _childPoseScratch,
          flipX,
          spec.variant,
        );
        if (timer <= 0) {
          _childPoseScratch.offsetY = goalSpectatorCache.idleBobY[k]!;
          applyVolumePreservingSquash(goalSpectatorCache.idleSquashY[k]!, _childPoseScratch);
          _childPoseScratch.tiltRad = goalSpectatorCache.idleTiltRad[k]!;
        }
        const finalChildScale = spec.scale * childScaleMult;
        _pos.set(
          goalSpectatorCache.posX[k]!,
          goalSpectatorCache.posY[k]! + _childPoseScratch.offsetY * childScaleMult,
          goalSpectatorCache.posZ[k]!,
        );
        _quat.identity();
        _scale.set(
          CHILD_SPRITE_BASE_WIDTH_M * finalChildScale * _childPoseScratch.scaleX,
          CHILD_SPRITE_BASE_HEIGHT_M * finalChildScale * _childPoseScratch.scaleY,
          1,
        );
        _mat4.compose(_pos, _quat, _scale);
        this.characterBillboards.mesh.setMatrixAt(charBbCount, _mat4);
        this.characterBillboards.tiltArray[charBbCount] = _childPoseScratch.tiltRad;
        writeUvRect(
          this.characterBillboards.uvRectArray,
          charBbCount,
          CHARACTER_ATLAS_FRAMES[_childPoseScratch.frame],
          flipX,
        );
        charBbCount++;
      }
    }

    // 5. World-Space Creatures (interpolated prev -> curr with alpha, dispatched by CreatureDef)
    const creatures = simState.entities.creatures;
    for (let i = 0; i < creatures.count; i++) {
      if (charBbCount >= this.characterBillboards.capacity) break;
      const defId = creatures.defIds[i]!;
      const def = getCreatureDef(defId);
      const cx = lerp(creatures.prevPosX[i]!, creatures.posX[i]!, t);
      const cy = lerp(creatures.prevPosY[i]!, creatures.posY[i]!, t);
      const cz = lerp(creatures.prevPosZ[i]!, creatures.posZ[i]!, t);
      const clearanceM = Math.max(0, cy - creatures.groundY[i]!);
      const velY = (creatures.posY[i]! - creatures.prevPosY[i]!) / FIXED_DT;
      const heading = lerpAngle(creatures.prevHeadingRad[i]!, creatures.headingRad[i]!, t);

      if (
        !evaluateCreatureAnimEntry(
          defId,
          def?.visual,
          elapsed,
          creatures.stateCode[i]!,
          creatures.telegraphProgress[i]!,
          clearanceM,
          velY,
          heading,
          camRightX,
          camRightZ,
          i,
          _creaturePoseScratch,
          _creatureMetricsScratch,
        )
      ) {
        continue;
      }

      _pos.set(cx, cy + _creaturePoseScratch.offsetY * creatureScaleMult, cz);
      _quat.identity();
      _scale.set(
        _creatureMetricsScratch.baseWidthM * creatureScaleMult * _creaturePoseScratch.scaleX,
        _creatureMetricsScratch.baseHeightM * creatureScaleMult * _creaturePoseScratch.scaleY,
        1,
      );
      _mat4.compose(_pos, _quat, _scale);

      this.characterBillboards.mesh.setMatrixAt(charBbCount, _mat4);
      this.characterBillboards.tiltArray[charBbCount] = _creaturePoseScratch.tiltRad;
      writeUvRect(
        this.characterBillboards.uvRectArray,
        charBbCount,
        CHARACTER_ATLAS_FRAMES[_creaturePoseScratch.frame],
        _creatureMetricsScratch.flipX,
      );
      charBbCount++;
    }

    markBillboardPool(this.characterBillboards, charBbCount);
  }

  resetTransientRefs(): void {
    this.fallbackChildCache.reset();
    this.lastSceneryProvider = null;
    this.lastSceneryRevision = -1;
    this.lastHazardWorldGen = -1;
    this.lastRampWorldGen = -1;
    this.lastDeckWorldGen = -1;
    this.lastSlalomWorldGen = -1;
  }
}
