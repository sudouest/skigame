import * as THREE from 'three';
import { getDeliveryZoneDef } from '../../content/deliveryZones';
import { clamp, clampFinite, finiteOr, smoothstep } from '../../core/math';
import { hashCoords2DU32 } from '../../core/rng';
import {
  createMountainSampleOut,
  type ReadonlySimState,
  type TerrainFieldView,
} from '../../sim/contracts';
import { hashStringU32, markAttributeUploadRange, type GraphicsUtils } from './graphicsUtils';
import type { SharedLightingUniforms } from './lightingTypes';

export const MAX_DELIVERY_ZONE_GLOWS = 16;
export const NIGHT_SPILL_START = 0.24;
export const NIGHT_SPILL_FULL = 0.68;

const GRID_DIM = 7;
const VERTS_PER_ZONE = GRID_DIM * GRID_DIM;
const QUADS_PER_ZONE = (GRID_DIM - 1) * (GRID_DIM - 1);
const INDICES_PER_ZONE = QUADS_PER_ZONE * 6;

const GROUND_NORMAL_OFFSET_M = 0.06;
const TIME_WRAP_PERIOD_SEC = 1024;
const MIN_VISUAL_RADIUS_M = 3.8;
const MAX_VISUAL_RADIUS_M = 7.2;
const MIN_VISUAL_HALF_LEN_M = 4.2;
const MAX_VISUAL_HALF_LEN_M = 8.0;

const _mountainScratch = createMountainSampleOut();

function buildGridIndices(maxZones: number): Uint16Array {
  const indices = new Uint16Array(maxZones * INDICES_PER_ZONE);
  let cursor = 0;
  for (let z = 0; z < maxZones; z++) {
    const vBase = z * VERTS_PER_ZONE;
    for (let gz = 0; gz < GRID_DIM - 1; gz++) {
      for (let gx = 0; gx < GRID_DIM - 1; gx++) {
        const a = vBase + gz * GRID_DIM + gx;
        const b = a + 1;
        const c = a + GRID_DIM;
        const d = c + 1;
        // Upward (+Y) CCW winding matching localX = right, localLong = forward (-Z at yaw 0)
        indices[cursor++] = a;
        indices[cursor++] = b;
        indices[cursor++] = c;
        indices[cursor++] = b;
        indices[cursor++] = d;
        indices[cursor++] = c;
      }
    }
  }
  return indices;
}

/**
 * Night-only single-draw-call terrain-conforming warm candlelight spill beneath delivery
 * zone lanterns and cabins. Completely hidden in daylight (0 draw calls, 0 terrain evals)
 * and fades in organically across dusk/midnight as a soft porch-light pool with no dashes,
 * ripples, or sparkles.
 */
export class DeliveryZoneGlows {
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.BufferGeometry;
  readonly uTime: { value: number } = { value: 0 };
  readonly uNightSpill: { value: number } = { value: 0 };

  private readonly uNightProgress: { value: number };
  private readonly maxZones: number;
  private readonly positions: Float32Array;
  private readonly normals: Float32Array;
  private readonly uvs: Float32Array;
  private readonly zoneMeta: Float32Array;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly normalAttr: THREE.BufferAttribute;
  private readonly uvAttr: THREE.BufferAttribute;
  private readonly zoneMetaAttr: THREE.BufferAttribute;

  private activeSlotCount = 0;
  private animTimeSec = 0;
  private lastWorldGen = -1;
  private lastRebaseCount = -1;
  private lastFieldRev = -1;
  private lastFieldRef: TerrainFieldView | undefined = undefined;
  private lastZoneCount = -1;
  private lastDefHash = 0;
  private lastChecksum = NaN;

  constructor(
    gfx: GraphicsUtils,
    sharedUniforms?: Partial<Pick<SharedLightingUniforms, 'uNightProgress' | 'uBlizzardDim'>>,
    maxZones = MAX_DELIVERY_ZONE_GLOWS,
  ) {
    this.maxZones = Math.max(1, Math.min(MAX_DELIVERY_ZONE_GLOWS, Math.floor(maxZones)));
    const totalVerts = this.maxZones * VERTS_PER_ZONE;

    this.positions = new Float32Array(totalVerts * 3);
    this.normals = new Float32Array(totalVerts * 3);
    this.uvs = new Float32Array(totalVerts * 2);
    this.zoneMeta = new Float32Array(totalVerts * 3);

    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.normalAttr = new THREE.BufferAttribute(this.normals, 3);
    this.normalAttr.setUsage(THREE.DynamicDrawUsage);
    this.uvAttr = new THREE.BufferAttribute(this.uvs, 2);
    this.uvAttr.setUsage(THREE.DynamicDrawUsage);
    this.zoneMetaAttr = new THREE.BufferAttribute(this.zoneMeta, 3);
    this.zoneMetaAttr.setUsage(THREE.DynamicDrawUsage);

    this.geometry = new THREE.BufferGeometry();
    this.geometry.name = 'DeliveryZoneGlowsGeo';
    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute('normal', this.normalAttr);
    this.geometry.setAttribute('uv', this.uvAttr);
    this.geometry.setAttribute('aZoneMeta', this.zoneMetaAttr);
    this.geometry.setIndex(new THREE.BufferAttribute(buildGridIndices(this.maxZones), 1));
    this.geometry.setDrawRange(0, 0);
    gfx.markAsCache(this.geometry, 'DeliveryZoneGlowsGeo');

    const material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      side: THREE.DoubleSide,
      fog: true,
    });
    material.name = 'DeliveryZoneGlowsMat';

    this.uNightProgress = sharedUniforms?.uNightProgress ?? { value: 0 };
    const uBlizzardDim = sharedUniforms?.uBlizzardDim ?? { value: 0 };

    material.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.uTime;
      shader.uniforms.uNightSpill = this.uNightSpill;
      shader.uniforms.uBlizzardDim = uBlizzardDim;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
attribute vec3 aZoneMeta;
varying vec2 vGlowUv;
varying vec3 vZoneMeta;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
vGlowUv = uv;
vZoneMeta = aZoneMeta;`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uTime;
uniform float uNightSpill;
uniform float uBlizzardDim;
varying vec2 vGlowUv;
varying vec3 vZoneMeta;`,
        )
        .replace(
          '#include <map_fragment>',
          `float spill = clamp(uNightSpill, 0.0, 1.0);
if (spill <= 0.002) discard;

vec2 p = vGlowUv * 2.0 - 1.0;
float r = length(p);
if (r >= 1.0) discard;

float phase = vZoneMeta.y;
float flicker = 0.94 + 0.06 * sin(uTime * 3.2 + phase) * cos(uTime * 1.9 + phase * 1.7);

float core = exp(-r * r * 3.8);
float outer = exp(-r * r * 1.55) * smoothstep(1.0, 0.28, r);

// Soft warm candlelight pool (linear RGB; MeshBasicMaterial encodes to sRGB)
vec3 colAmber = vec3(0.92, 0.54, 0.12);
vec3 colGold = vec3(1.0, 0.80, 0.34);
vec3 colCream = vec3(1.0, 0.92, 0.62);

vec3 outCol = mix(colAmber, colGold, clamp(outer * 1.15, 0.0, 1.0));
outCol = mix(outCol, colCream, clamp(core * 0.72, 0.0, 1.0));

float blizzardScale = 1.0 - clamp(uBlizzardDim, 0.0, 1.0) * 0.18;
float finalAlpha = clamp((outer * 0.28 + core * 0.24) * flicker * spill * blizzardScale, 0.0, 0.46);

diffuseColor.rgb = outCol;
diffuseColor.a = finalAlpha;`,
        );
    };
    material.customProgramCacheKey = () => 'delivery-zone-lantern-spill-v2';
    gfx.markAsCache(material, 'DeliveryZoneGlowsMat');

    this.mesh = gfx.createMesh(this.geometry, material, 'DeliveryZoneGlowsMesh');
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.renderOrder = 1;
    this.mesh.visible = false;
    gfx.markAsCache(this.mesh, 'DeliveryZoneGlowsMesh');
  }

  get activeZoneCount(): number {
    return this.activeSlotCount;
  }

  get currentNightSpill(): number {
    return this.uNightSpill.value;
  }

  reset(): void {
    this.activeSlotCount = 0;
    this.animTimeSec = 0;
    this.uTime.value = 0;
    this.uNightSpill.value = 0;
    this.lastWorldGen = -1;
    this.lastRebaseCount = -1;
    this.lastFieldRev = -1;
    this.lastFieldRef = undefined;
    this.lastZoneCount = -1;
    this.lastDefHash = 0;
    this.lastChecksum = NaN;
    this.geometry.setDrawRange(0, 0);
    this.mesh.visible = false;
  }

  sync(simState: ReadonlySimState, frameDtSec: number): void {
    const nightProgress = clamp(finiteOr(this.uNightProgress.value, 0), 0, 1);
    const nightSpill = smoothstep(NIGHT_SPILL_START, NIGHT_SPILL_FULL, nightProgress);
    this.uNightSpill.value = nightSpill;

    if (nightSpill <= 0.002) {
      this.mesh.visible = false;
      return;
    }

    const dt = simState.paused ? 0 : clampFinite(frameDtSec, 0, 0.25, 0);
    if (dt > 0) {
      this.animTimeSec = (this.animTimeSec + dt) % TIME_WRAP_PERIOD_SEC;
      this.uTime.value = this.animTimeSec;
    }

    const zones = simState.entities.deliveryZones;
    const field = simState.mountainField;
    const fieldRev = field ? field.fieldRevision : -1;
    const count = Math.min(zones.count, this.maxZones);

    if (count <= 0) {
      if (this.activeSlotCount !== 0) {
        this.activeSlotCount = 0;
        this.lastZoneCount = 0;
        this.geometry.setDrawRange(0, 0);
      }
      this.mesh.visible = false;
      return;
    }

    let checksum = simState.rebase.offsetX * 1.13 + simState.rebase.offsetZ * 2.17;
    let defHash = 0;
    for (let i = 0; i < count; i++) {
      const k = i + 1;
      defHash = (Math.imul(defHash, 31) ^ hashStringU32(zones.defIds[i]!)) >>> 0;
      const len = zones.lengthM?.[i] ?? 0;
      checksum +=
        zones.posX[i]! * (0.71 * k) +
        zones.posY[i]! * (1.37 * k) +
        zones.posZ[i]! * (0.53 * k) +
        zones.yawRad[i]! * (2.11 * k) +
        zones.radius[i]! * (1.93 * k) +
        len * (2.41 * k) +
        (zones.segmentIds[i] ?? 0) * (3.13 * k);
    }

    const needsRebuild =
      simState.worldGeneration !== this.lastWorldGen ||
      simState.rebase.rebaseCount !== this.lastRebaseCount ||
      fieldRev !== this.lastFieldRev ||
      field !== this.lastFieldRef ||
      count !== this.lastZoneCount ||
      defHash !== this.lastDefHash ||
      checksum !== this.lastChecksum;

    if (needsRebuild) {
      this.lastWorldGen = simState.worldGeneration;
      this.lastRebaseCount = simState.rebase.rebaseCount;
      this.lastFieldRev = fieldRev;
      this.lastFieldRef = field;
      this.lastZoneCount = count;
      this.lastDefHash = defHash;
      this.lastChecksum = checksum;
      this.rebuildGeometry(simState, count);
    }

    this.mesh.visible = this.activeSlotCount > 0;
  }

  private rebuildGeometry(simState: ReadonlySimState, zoneCount: number): void {
    const zones = simState.entities.deliveryZones;
    const field = simState.mountainField;
    this.activeSlotCount = zoneCount;

    if (zoneCount <= 0) {
      this.geometry.setDrawRange(0, 0);
      return;
    }

    const pos = this.positions;
    const norm = this.normals;
    const uv = this.uvs;
    const meta = this.zoneMeta;
    const invGrid = 1 / (GRID_DIM - 1);

    for (let slot = 0; slot < zoneCount; slot++) {
      const def = getDeliveryZoneDef(zones.defIds[slot]!);
      const zx = finiteOr(zones.posX[slot]!, 0);
      const zy = finiteOr(zones.posY[slot]!, 0);
      const zz = finiteOr(zones.posZ[slot]!, 0);
      const yaw = finiteOr(zones.yawRad[slot]!, 0);
      const rawRad = finiteOr(zones.radius[slot]!, def?.deliveryRadius ?? 7.5);
      const rawLen = zones.lengthM?.[slot];
      const rawHalfLen =
        rawLen !== undefined && Number.isFinite(rawLen) && rawLen > 0
          ? rawLen * 0.5
          : def
            ? def.deliveryLength * 0.5
            : rawRad;
      const visRad = clamp(rawRad, MIN_VISUAL_RADIUS_M, MAX_VISUAL_RADIUS_M);
      const visHalfLen = clamp(rawHalfLen, MIN_VISUAL_HALF_LEN_M, MAX_VISUAL_HALF_LEN_M);
      const aspect = visRad / Math.max(0.1, visHalfLen);

      const absQx = Math.round((zx + simState.rebase.offsetX) * 4);
      const absQz = Math.round((zz + simState.rebase.offsetZ) * 4);
      const h = hashCoords2DU32(absQx, absQz, ((zones.segmentIds[slot] ?? 0) ^ 0x2f6e2b1) >>> 0);
      const phaseSeed = (h / 0xffffffff) * Math.PI * 2;

      const fwdX = -Math.sin(yaw);
      const fwdZ = -Math.cos(yaw);
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);

      const vBase = slot * VERTS_PER_ZONE;
      for (let gz = 0; gz < GRID_DIM; gz++) {
        const v = gz * invGrid;
        const localLong = (v * 2 - 1) * visHalfLen;
        for (let gx = 0; gx < GRID_DIM; gx++) {
          const u = gx * invGrid;
          const localX = (u * 2 - 1) * visRad;
          const wx = zx + rightX * localX + fwdX * localLong;
          const wz = zz + rightZ * localX + fwdZ * localLong;

          let wy = zy;
          let nx = 0;
          let ny = 1;
          let nz = 0;
          if (field) {
            field.evaluate(wx, wz, _mountainScratch);
            wy = _mountainScratch.heightY;
            nx = _mountainScratch.normalX;
            ny = _mountainScratch.normalY;
            nz = _mountainScratch.normalZ;
          }

          const vi = vBase + gz * GRID_DIM + gx;
          const p3 = vi * 3;
          pos[p3] = wx + nx * GROUND_NORMAL_OFFSET_M;
          pos[p3 + 1] = wy + ny * GROUND_NORMAL_OFFSET_M;
          pos[p3 + 2] = wz + nz * GROUND_NORMAL_OFFSET_M;

          norm[p3] = nx;
          norm[p3 + 1] = ny;
          norm[p3 + 2] = nz;

          const u2 = vi * 2;
          uv[u2] = u;
          uv[u2 + 1] = v;

          meta[p3] = slot;
          meta[p3 + 1] = phaseSeed;
          meta[p3 + 2] = aspect;
        }
      }
    }

    const totalVerts = zoneCount * VERTS_PER_ZONE;
    markAttributeUploadRange(this.posAttr, 0, totalVerts * 3);
    markAttributeUploadRange(this.normalAttr, 0, totalVerts * 3);
    markAttributeUploadRange(this.uvAttr, 0, totalVerts * 2);
    markAttributeUploadRange(this.zoneMetaAttr, 0, totalVerts * 3);
    this.geometry.setDrawRange(0, zoneCount * INDICES_PER_ZONE);
  }
}
