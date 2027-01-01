import * as THREE from 'three';
import { getDeliveryZoneDef } from '../../content/deliveryZones';
import { clamp, clampFinite, damp, finiteOr, smoothstep } from '../../core/math';
import { hashCoords2DU32 } from '../../core/rng';
import {
  createMountainSampleOut,
  type ReadonlySimState,
  type TerrainFieldView,
} from '../../sim/contracts';
import { hashStringU32, markAttributeUploadRange, type GraphicsUtils } from './graphicsUtils';
import type { SharedLightingUniforms } from './lightingTypes';

export const MAX_DELIVERY_ZONE_GLOWS = 16;
const GRID_DIM = 7;
const VERTS_PER_ZONE = GRID_DIM * GRID_DIM;
const QUADS_PER_ZONE = (GRID_DIM - 1) * (GRID_DIM - 1);
const INDICES_PER_ZONE = QUADS_PER_ZONE * 6;

const GROUND_NORMAL_OFFSET_M = 0.06;
const TIME_WRAP_PERIOD_SEC = 1024;
const MIN_VISUAL_RADIUS_M = 4.0;
const MAX_VISUAL_RADIUS_M = 10.5;
const MIN_VISUAL_HALF_LEN_M = 4.5;
const MAX_VISUAL_HALF_LEN_M = 11.5;
const CELEBRATION_DURATION_SEC = 2.5;
const CELEBRATION_PULSE_SEC = 0.55;
const CELEBRATION_FADE_START_SEC = 0.45;
const CELEBRATION_FADE_END_SEC = 1.15;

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
 * Single-draw-call terrain-conforming warm golden snow-glow renderer for active Delivery Zones.
 * Uses pure procedural GLSL (zero Canvas/DOM calls, Node/headless safe) and caches terrain-sampled
 * patch geometry across steady-state frames so updates perform zero terrain evaluations.
 */
export class DeliveryZoneGlows {
  readonly mesh: THREE.Mesh;
  readonly geometry: THREE.BufferGeometry;
  readonly uTime: { value: number } = { value: 0 };
  readonly uCarryBlend: { value: number } = { value: 0 };
  readonly uZoneAlpha: { value: Float32Array } = {
    value: new Float32Array(MAX_DELIVERY_ZONE_GLOWS),
  };
  readonly uZonePulse: { value: Float32Array } = {
    value: new Float32Array(MAX_DELIVERY_ZONE_GLOWS),
  };

  private readonly maxZones: number;
  private readonly positions: Float32Array;
  private readonly normals: Float32Array;
  private readonly uvs: Float32Array;
  private readonly zoneMeta: Float32Array;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly normalAttr: THREE.BufferAttribute;
  private readonly uvAttr: THREE.BufferAttribute;
  private readonly zoneMetaAttr: THREE.BufferAttribute;
  private readonly slotZoneIndices = new Int16Array(MAX_DELIVERY_ZONE_GLOWS);

  private activeSlotCount = 0;
  private animTimeSec = 0;
  private carryBlend = 0;
  private lastWorldGen = -1;
  private lastRebaseCount = -1;
  private lastFieldRev = -1;
  private lastFieldRef: TerrainFieldView | undefined = undefined;
  private lastZoneCount = -1;
  private lastDefHash = 0;
  private lastChecksum = NaN;
  private justRebuilt = false;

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
    this.slotZoneIndices.fill(-1);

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

    const uNightProgress = sharedUniforms?.uNightProgress ?? { value: 0 };
    const uBlizzardDim = sharedUniforms?.uBlizzardDim ?? { value: 0 };

    material.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.uTime;
      shader.uniforms.uCarryBlend = this.uCarryBlend;
      shader.uniforms.uZoneAlpha = this.uZoneAlpha;
      shader.uniforms.uZonePulse = this.uZonePulse;
      shader.uniforms.uNightProgress = uNightProgress;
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
uniform float uCarryBlend;
uniform float uZoneAlpha[${MAX_DELIVERY_ZONE_GLOWS}];
uniform float uZonePulse[${MAX_DELIVERY_ZONE_GLOWS}];
uniform float uNightProgress;
uniform float uBlizzardDim;
varying vec2 vGlowUv;
varying vec3 vZoneMeta;

float dzReadSlot(float arr[${MAX_DELIVERY_ZONE_GLOWS}], int idx) {
  float val = 0.0;
  for (int i = 0; i < ${MAX_DELIVERY_ZONE_GLOWS}; i++) {
    if (i == idx) val = arr[i];
  }
  return val;
}

float dzSparkleHash(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}`,
        )
        .replace(
          '#include <map_fragment>',
          `int slotIdx = int(floor(vZoneMeta.x + 0.5));
float phase = vZoneMeta.y;
float zoneAlpha = clamp(dzReadSlot(uZoneAlpha, slotIdx), 0.0, 1.0);
float zonePulse = clamp(dzReadSlot(uZonePulse, slotIdx), 0.0, 1.0);
if (zoneAlpha <= 0.002) discard;

vec2 p = vGlowUv * 2.0 - 1.0;
float r = length(p);
if (r >= 1.0) discard;

float carry = clamp(uCarryBlend, 0.0, 1.0);
float nightMix = smoothstep(0.06, 0.48, uNightProgress);

// Linear RGB storybook palettes: honey-amber contrast on white day snow -> cozy hearth gold at night
vec3 dayAmber = vec3(0.76, 0.28, 0.015);
vec3 dayGold = vec3(0.96, 0.65, 0.10);
vec3 dayCream = vec3(1.0, 0.95, 0.72);

vec3 duskAmber = vec3(0.95, 0.58, 0.10);
vec3 duskGold = vec3(1.0, 0.82, 0.30);
vec3 duskCream = vec3(1.0, 0.97, 0.84);

vec3 colAmber = mix(dayAmber, duskAmber, nightMix);
vec3 colGold = mix(dayGold, duskGold, nightMix);
vec3 colCream = mix(dayCream, duskCream, nightMix);

// 1. Soft sunlit / lantern radial snow wash (kept translucent so tracks & child shadows read clearly)
float centerPool = exp(-r * r * 2.4) * smoothstep(1.0, 0.65, r);
float discMask = 1.0 - smoothstep(0.76, 0.98, r);
float breath = 0.90 + 0.10 * sin(uTime * 5.34 + phase);
float washStrength = mix(0.09, 0.31 * breath, carry);
float washAlpha = (discMask * 0.65 + centerPool * 0.55) * washStrength;

// 2. Storybook orbiting dashed perimeter ring with warm honey-amber outer halo
float angle = atan(p.y, p.x);
float dashWave = sin(angle * 20.0 - uTime * 2.8 + phase);
float dashMask = smoothstep(-0.18, 0.36, dashWave);
float ringDist = abs(r - 0.84);
float ringCore = exp(-pow(ringDist / 0.036, 2.0));
float ringHalo = exp(-pow(ringDist / 0.088, 2.0));
float ringIntensity = mix(0.24, 0.84 * (0.92 + 0.08 * breath), carry);
float dashMix = mix(0.55, 1.0, dashMask);
float ringCoreAlpha = ringCore * dashMix * ringIntensity;
float ringHaloAlpha = ringHalo * mix(0.45, 0.72, dashMask) * ringIntensity * 0.58;

// 3. Inviting outward breathing ripple when carrying gifts
float ripplePhase = fract(uTime * 0.85 + phase * 0.15915494);
float rippleR = mix(0.22, 0.84, ripplePhase);
float rippleFade = sin(ripplePhase * 3.14159265) * (1.0 - smoothstep(0.72, 0.96, r));
float rippleAlpha = exp(-pow((r - rippleR) / 0.055, 2.0)) * rippleFade * carry * 0.44;

// 4. Celebratory golden burst ring expanding across the snow on delivery
float celebFade = (1.0 - smoothstep(0.62, 1.0, zonePulse)) * step(0.001, zonePulse);
float celebR = mix(0.18, 0.96, zonePulse);
float celebRing = exp(-pow((r - celebR) / 0.068, 2.0)) * celebFade * 0.92;
float celebFlash = (1.0 - r * r) * (1.0 - zonePulse) * step(0.001, zonePulse) * 0.42;

// 5. Subtle 4-point storybook sparkles twinkling inside the zone while carrying or celebrating
vec2 spGrid = p * 3.2 + vec2(0.0, -uTime * 0.18);
vec2 spCell = floor(spGrid);
vec2 spLocal = fract(spGrid) - 0.5;
float sh = dzSparkleHash(spCell + floor(phase * 3.0));
vec2 spOff = (vec2(fract(sh * 13.7), fract(sh * 29.3)) - 0.5) * 0.42;
vec2 sp = (spLocal - spOff) * 3.2;
float starRay = exp(-abs(sp.y) * 9.5) * clamp(1.0 - abs(sp.x), 0.0, 1.0)
              + exp(-abs(sp.x) * 9.5) * clamp(1.0 - abs(sp.y), 0.0, 1.0);
float starCore = exp(-dot(sp, sp) * 14.0);
float twinkle = 0.35 + 0.65 * sin(uTime * 4.8 + sh * 38.0 + phase);
float sparkGate = max(carry * 0.85, celebFade);
float sparkMask = step(0.56, sh) * twinkle * clamp(starCore + starRay * 0.7, 0.0, 1.0)
                * smoothstep(0.86, 0.42, r) * sparkGate;

vec3 outCol = mix(colGold, colAmber, smoothstep(0.35, 0.90, r) * (1.0 - nightMix * 0.55));
outCol = mix(outCol, colAmber, clamp(ringHaloAlpha * 1.15, 0.0, 1.0));
outCol = mix(outCol, colCream, clamp(ringCoreAlpha * 0.52 + rippleAlpha * 0.65, 0.0, 1.0));
outCol = mix(outCol, colCream, clamp(celebRing + celebFlash + sparkMask * 0.95, 0.0, 1.0));

float rawAlpha = max(
  washAlpha + ringHaloAlpha * 0.72 + rippleAlpha + celebFlash,
  max(ringCoreAlpha, celebRing)
) + sparkMask * 0.52;
float blizzardScale = 1.0 - clamp(uBlizzardDim, 0.0, 1.0) * 0.15;
float finalAlpha = clamp(rawAlpha * zoneAlpha * blizzardScale, 0.0, 0.92);

diffuseColor.rgb = outCol;
diffuseColor.a = finalAlpha;`,
        );
    };
    material.customProgramCacheKey = () => 'delivery-zone-snow-glow-v1';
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

  get currentCarryBlend(): number {
    return this.carryBlend;
  }

  reset(): void {
    this.activeSlotCount = 0;
    this.animTimeSec = 0;
    this.carryBlend = 0;
    this.uTime.value = 0;
    this.uCarryBlend.value = 0;
    this.uZoneAlpha.value.fill(0);
    this.uZonePulse.value.fill(0);
    this.slotZoneIndices.fill(-1);
    this.lastWorldGen = -1;
    this.lastRebaseCount = -1;
    this.lastFieldRev = -1;
    this.lastFieldRef = undefined;
    this.lastZoneCount = -1;
    this.lastDefHash = 0;
    this.lastChecksum = NaN;
    this.justRebuilt = false;
    this.geometry.setDrawRange(0, 0);
    this.mesh.visible = false;
  }

  sync(simState: ReadonlySimState, frameDtSec: number): void {
    const dt = simState.paused ? 0 : clampFinite(frameDtSec, 0, 0.25, 0);
    if (dt > 0) {
      this.animTimeSec = (this.animTimeSec + dt) % TIME_WRAP_PERIOD_SEC;
      this.uTime.value = this.animTimeSec;
    }

    const carryTarget = simState.carriedCount > 0 ? 1 : 0;
    if (dt <= 0 || simState.tickCount === 0) {
      this.carryBlend = carryTarget;
    } else {
      this.carryBlend = damp(this.carryBlend, carryTarget, 8.0, dt);
      if (Math.abs(carryTarget - this.carryBlend) < 1e-3) {
        this.carryBlend = carryTarget;
      }
    }
    this.uCarryBlend.value = this.carryBlend;

    const zones = simState.entities.deliveryZones;
    const field = simState.mountainField;
    const fieldRev = field ? field.fieldRevision : -1;
    const count = Math.min(zones.count, this.maxZones);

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
      this.justRebuilt = true;
    }

    const alphas = this.uZoneAlpha.value;
    const pulses = this.uZonePulse.value;
    let anyVisible = false;
    const snap = this.justRebuilt || dt <= 0 || simState.tickCount === 0;

    for (let slot = 0; slot < this.activeSlotCount; slot++) {
      const zIdx = this.slotZoneIndices[slot]!;
      if (zIdx < 0 || zIdx >= zones.count) {
        alphas[slot] = 0;
        pulses[slot] = 0;
        continue;
      }
      if (zones.active[zIdx] !== 0) {
        const nextAlpha = snap ? 1 : damp(alphas[slot]!, 1, 10.0, dt);
        alphas[slot] = nextAlpha > 0.999 ? 1 : nextAlpha;
        pulses[slot] = 0;
      } else {
        const celebTimer = finiteOr(zones.celebratingTimer[zIdx]!, 0);
        if (celebTimer > 0) {
          const celebElapsed = Math.max(0, CELEBRATION_DURATION_SEC - celebTimer);
          pulses[slot] =
            celebElapsed <= CELEBRATION_PULSE_SEC
              ? clamp(celebElapsed / CELEBRATION_PULSE_SEC, 0, 1)
              : 0;
          alphas[slot] = 1 - smoothstep(CELEBRATION_FADE_START_SEC, CELEBRATION_FADE_END_SEC, celebElapsed);
        } else {
          alphas[slot] = 0;
          pulses[slot] = 0;
        }
      }
      if (alphas[slot]! > 0.002) {
        anyVisible = true;
      }
    }
    for (let slot = this.activeSlotCount; slot < this.maxZones; slot++) {
      alphas[slot] = 0;
      pulses[slot] = 0;
    }
    this.justRebuilt = false;
    this.mesh.visible = this.activeSlotCount > 0 && anyVisible;
  }

  private rebuildGeometry(simState: ReadonlySimState, zoneCount: number): void {
    const zones = simState.entities.deliveryZones;
    const field = simState.mountainField;
    this.activeSlotCount = zoneCount;
    this.slotZoneIndices.fill(-1);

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
      this.slotZoneIndices[slot] = slot;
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
