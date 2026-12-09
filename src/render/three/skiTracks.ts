import * as THREE from 'three';
import { getSkierDef } from '../../content/characters';
import {
  CHARACTER_SCALE_TUNING,
  extractVisualScale,
  resolveSkierVisualScale,
  type CharacterScaleTuning,
} from '../../content/visibilityTuning';
import { clamp } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import type { GraphicsUtils } from './graphicsUtils';
import type { SharedLightingUniforms } from './toonMaterials';

const TRACK_HALF_STANCE = 0.22;
const SKI_TRACK_HALF_WIDTH = 0.095;
const TRACK_NORMAL_OFFSET = 0.025;
const MAX_SAMPLE_GAP_SQ = 36; // > 6m gap breaks track continuity (recovery/rebase safe)
const TRACK_MAX_AGE_SEC = 4.5;
const GOLD_TRACK_FADE_IN_SEC = 0.16;
const GOLD_TRACK_FADE_OUT_SEC = 1.25;
const GOLD_TRACK_TRAIL_DECAY_PER_SEC = 0.42;

/**
 * Pooled twin-ski ribbon mesh reading `SkiTrackPoolView`'s ring buffer (`head`, `count`, `capacity`).
 * Renders recessed carved-groove shading (cool shadowed inner trough, bright sunlit displaced snow
 * lip, carve/brake width & intensity modulation, shimmering Golden Glow tracks with smooth fade-out,
 * and feathered fade) with zero per-frame heap allocations. Emits collapsed zero-area triangles across
 * airborne gaps and teleports.
 */
export class SkiTracks {
  readonly mesh: THREE.Mesh;
  private readonly maxSamples: number;
  private readonly positions: Float32Array;
  private readonly trackData: Float32Array;
  private readonly slotGold: Float32Array;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly trackDataAttr: THREE.BufferAttribute;
  private readonly geometry: THREE.BufferGeometry;
  private readonly scaleTuning: CharacterScaleTuning;
  private readonly uTrackTime = { value: 0 };
  private liveGold = 0;
  private lastHead = -1;
  private lastTickCount = -1;
  private lastElapsedSec = -1;
  private trackTimeSec = 0;

  constructor(
    gfx: GraphicsUtils,
    maxCapacity = 512,
    scaleTuning: CharacterScaleTuning = CHARACTER_SCALE_TUNING,
    sharedUniforms?: SharedLightingUniforms,
  ) {
    this.scaleTuning = scaleTuning;
    this.maxSamples = Math.max(2, maxCapacity);
    // Two tracks (left + right), 2 edge vertices per sample per track = 4 verts/sample
    const vertCount = this.maxSamples * 4;
    // (maxSamples - 1) quads per track * 2 tracks * 6 indices = (maxSamples - 1) * 12
    const indexCount = (this.maxSamples - 1) * 12;

    this.positions = new Float32Array(vertCount * 3);
    this.trackData = new Float32Array(vertCount * 3);
    this.slotGold = new Float32Array(this.maxSamples);
    const uvs = new Float32Array(vertCount * 2);
    const indices = new Uint16Array(indexCount);

    for (let s = 0; s < this.maxSamples; s++) {
      const uvBase = s * 8;
      // Left track across [0, 1], v = 0
      uvs[uvBase] = 0;
      uvs[uvBase + 1] = 0;
      uvs[uvBase + 2] = 1;
      uvs[uvBase + 3] = 0;
      // Right track across [0, 1], v = 1
      uvs[uvBase + 4] = 0;
      uvs[uvBase + 5] = 1;
      uvs[uvBase + 6] = 1;
      uvs[uvBase + 7] = 1;
    }

    let ptr = 0;
    for (let s = 0; s < this.maxSamples - 1; s++) {
      // Left track quad
      const l0 = s * 4;
      const l1 = (s + 1) * 4;
      indices[ptr++] = l0;
      indices[ptr++] = l0 + 1;
      indices[ptr++] = l1 + 1;
      indices[ptr++] = l0;
      indices[ptr++] = l1 + 1;
      indices[ptr++] = l1;

      // Right track quad
      const r0 = l0 + 2;
      const r1 = l1 + 2;
      indices[ptr++] = r0;
      indices[ptr++] = r0 + 1;
      indices[ptr++] = r1 + 1;
      indices[ptr++] = r0;
      indices[ptr++] = r1 + 1;
      indices[ptr++] = r1;
    }

    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.trackDataAttr = new THREE.BufferAttribute(this.trackData, 3);
    this.trackDataAttr.setUsage(THREE.DynamicDrawUsage);

    this.geometry = new THREE.BufferGeometry();
    this.geometry.name = 'SkiTracksGeo';
    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    this.geometry.setAttribute('aTrackData', this.trackDataAttr);
    this.geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    this.geometry.setDrawRange(0, 0);

    const material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
      fog: true,
    });
    material.name = 'SkiTracksMaterial';
    const fallbackShadowTint = sharedUniforms?.uShadowSnowTint ?? { value: new THREE.Color('#b8d4f2') };
    const fallbackNightProgress = sharedUniforms?.uNightProgress ?? { value: 0 };
    const fallbackBlizzardDim = sharedUniforms?.uBlizzardDim ?? { value: 0 };
    const fallbackNoiseOriginModXZ = sharedUniforms?.uNoiseOriginModXZ ?? { value: new THREE.Vector2(0, 0) };
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uShadowSnowTint = fallbackShadowTint;
      shader.uniforms.uNightProgress = fallbackNightProgress;
      shader.uniforms.uBlizzardDim = fallbackBlizzardDim;
      shader.uniforms.uNoiseOriginModXZ = fallbackNoiseOriginModXZ;
      shader.uniforms.uTrackTime = this.uTrackTime;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
attribute vec3 aTrackData;
varying vec2 vTrackUv;
varying vec3 vTrackData;
varying vec2 vTrackPosXZ;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
vTrackUv = uv;
vTrackData = aTrackData;
vTrackPosXZ = position.xz;`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform vec3 uShadowSnowTint;
uniform float uNightProgress;
uniform float uBlizzardDim;
uniform vec2 uNoiseOriginModXZ;
uniform float uTrackTime;
varying vec2 vTrackUv;
varying vec3 vTrackData;
varying vec2 vTrackPosXZ;`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
float across = vTrackUv.x * 2.0 - 1.0;
float absAcross = abs(across);
float freshness = clamp(vTrackData.x, 0.0, 1.0);
float carve = clamp(vTrackData.y, 0.0, 1.0);
float gold = clamp(vTrackData.z, 0.0, 1.0);
float feather = 1.0 - smoothstep(0.68, 1.0, absAcross);
float trough = 1.0 - smoothstep(0.08, 0.62, absAcross);
float lip = smoothstep(0.36, 0.64, absAcross) * (1.0 - smoothstep(0.68, 0.96, absAcross));
float sunBias = 0.86 + 0.28 * across;
vec3 dayTroughCol = mix(uShadowSnowTint * 0.56, vec3(0.20, 0.42, 0.70), 0.45);
vec3 troughCol = mix(dayTroughCol, vec3(0.10, 0.20, 0.38), uNightProgress * 0.72);
vec3 lipCol = mix(vec3(0.98, 0.995, 1.0), vec3(0.56, 0.72, 0.90), uNightProgress) * (1.0 - uBlizzardDim * 0.25);
float lipMix = lip / max(0.001, trough + lip);
vec3 snowCol = mix(troughCol, lipCol * sunBias, clamp(lipMix, 0.0, 1.0));
float ageFade = freshness * freshness * (3.0 - 2.0 * freshness);
float intensity = mix(0.75, 1.18, carve);
float snowAlpha = ageFade * feather * clamp((trough * 0.54 + lip * 0.38) * intensity, 0.0, 0.78);

vec2 shimmerCoord = vTrackPosXZ + uNoiseOriginModXZ;
float shimmerWave = 0.5 + 0.5 * sin(shimmerCoord.y * 2.1 + uTrackTime * 5.2 + shimmerCoord.x * 3.7);
float sparkleWave = 0.5 + 0.5 * sin(shimmerCoord.y * 5.3 - uTrackTime * 7.8 + across * 3.1 + shimmerCoord.x * 6.9);
float glint = smoothstep(0.66, 0.98, shimmerWave * sparkleWave);
float goldCore = 1.0 - smoothstep(0.05, 0.56, absAcross);
float goldAura = 1.0 - smoothstep(0.24, 0.98, absAcross);
vec3 goldOuterCol = vec3(0.84, 0.32, 0.01);
vec3 goldMidCol = vec3(1.0, 0.54, 0.03);
vec3 goldCoreCol = vec3(1.0, 0.88, 0.40);
vec3 goldCol = mix(goldOuterCol, goldMidCol, clamp(goldAura * 0.5 + goldCore * 0.6, 0.0, 1.0));
goldCol = mix(goldCol, goldCoreCol, clamp(goldCore * 0.72 + glint * 0.55, 0.0, 1.0));
goldCol *= (1.0 - uBlizzardDim * 0.18);
float goldAlpha = ageFade * clamp((goldAura * 0.80 + goldCore * 0.34 + glint * 0.16) * mix(0.88, 1.14, carve), 0.0, 0.92);

diffuseColor.rgb = mix(snowCol, goldCol, gold);
diffuseColor.a = mix(snowAlpha, goldAlpha, gold);`,
        );
    };
    material.customProgramCacheKey = () => 'ski-tracks-carved-groove-v3';
    gfx.markAsCache(material, 'SkiTracksMaterial');

    this.mesh = gfx.createMesh(this.geometry, material, 'SkiTracksMesh');
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    gfx.markAsCache(this.mesh, 'SkiTracksMesh');
  }

  get liveGoldIntensity(): number {
    return this.liveGold;
  }

  reset(): void {
    this.slotGold.fill(0);
    this.liveGold = 0;
    this.lastHead = -1;
    this.lastTickCount = -1;
    this.lastElapsedSec = -1;
    this.trackTimeSec = 0;
    this.uTrackTime.value = 0;
    this.geometry.setDrawRange(0, 0);
  }

  sync(simState: ReadonlySimState, dtSec?: number): void {
    if (
      simState.tickCount < this.lastTickCount ||
      (this.lastElapsedSec >= 0 && simState.elapsedSec < this.lastElapsedSec)
    ) {
      this.reset();
    }

    let dt = 0;
    if (dtSec !== undefined) {
      dt = Number.isFinite(dtSec) && dtSec > 0 ? clamp(dtSec, 0, 0.25) : 0;
    } else if (this.lastElapsedSec >= 0 && !simState.paused) {
      dt = clamp(simState.elapsedSec - this.lastElapsedSec, 0, 0.25);
    }

    if (dt > 0) {
      this.trackTimeSec += dt;
      this.uTrackTime.value = this.trackTimeSec;
    }

    const prevLiveGold = this.liveGold;
    const isGlowActive = simState.goldenGlowRemainingSec > 0;
    if (isGlowActive) {
      if (this.lastHead < 0) {
        this.liveGold = 1;
      } else if (dt > 0) {
        this.liveGold = Math.min(1, this.liveGold + dt / GOLD_TRACK_FADE_IN_SEC);
      }
    } else if (dt > 0) {
      this.liveGold = Math.max(0, this.liveGold - dt / GOLD_TRACK_FADE_OUT_SEC);
    }

    const tracks = simState.entities.skiTracks;
    const count = Math.min(tracks.count, this.maxSamples, tracks.capacity);
    if (count < 2) {
      this.lastHead = tracks.head;
      this.lastTickCount = simState.tickCount;
      this.lastElapsedSec = simState.elapsedSec;
      this.geometry.setDrawRange(0, 0);
      return;
    }

    const cap = tracks.capacity;
    const oldest = (((tracks.head - count) % cap) + cap) % cap;
    if (this.lastHead < 0) {
      for (let k = 0; k < count; k++) {
        const idx = (oldest + k) % cap;
        if (idx < this.slotGold.length) {
          this.slotGold[idx] = this.liveGold;
        }
      }
    } else {
      const delta = (((tracks.head - this.lastHead) % cap) + cap) % cap;
      if (delta > 0) {
        for (let j = 0; j < delta; j++) {
          const slot = (this.lastHead + j) % cap;
          if (slot < this.slotGold.length) {
            const frac = (j + 1) / delta;
            this.slotGold[slot] = prevLiveGold + (this.liveGold - prevLiveGold) * frac;
          }
        }
      }
      if (!isGlowActive && dt > 0) {
        const trailDecay = dt * GOLD_TRACK_TRAIL_DECAY_PER_SEC;
        for (let k = 0; k < count; k++) {
          const idx = (oldest + k) % cap;
          if (idx < this.slotGold.length && this.slotGold[idx]! > 0) {
            this.slotGold[idx] = Math.max(0, this.slotGold[idx]! - trailDecay);
          }
        }
      }
    }
    this.lastHead = tracks.head;
    this.lastTickCount = simState.tickCount;
    this.lastElapsedSec = simState.elapsedSec;

    const skierScale = resolveSkierVisualScale(
      extractVisualScale(getSkierDef(simState.skierId)?.visual),
      this.scaleTuning,
    );
    const halfStance = TRACK_HALF_STANCE * skierScale;
    const baseHalfWidth = SKI_TRACK_HALF_WIDTH * skierScale;
    const brakeAmt = simState.currSkier.brakeAmount ?? (simState.currSkier.braking ? 1 : 0);
    const liveCarve = clamp(
      Math.abs(simState.currSkier.carveAngleRad) * 1.4 + brakeAmt * 0.6,
      0,
      1,
    );

    let prevX = 0;
    let prevY = 0;
    let prevZ = 0;
    let prevRx = 1;
    let prevRz = 0;
    let prevGrounded = 0;

    for (let k = 0; k < count; k++) {
      const idx = (oldest + k) % cap;
      const px = tracks.posX[idx]!;
      const py = tracks.posY[idx]!;
      const pz = tracks.posZ[idx]!;
      const nx = tracks.normalX[idx]!;
      const ny = tracks.normalY[idx]!;
      const nz = tracks.normalZ[idx]!;
      const rx = tracks.rightX[idx]!;
      const ry = tracks.rightY[idx]!;
      const rz = tracks.rightZ[idx]!;
      const grounded = tracks.grounded[idx]!;
      const age = tracks.ageSec[idx]!;

      let validEdge = grounded !== 0;
      let turnIntensity = 0;
      if (k > 0 && validEdge) {
        const dx = px - prevX;
        const dy = py - prevY;
        const dz = pz - prevZ;
        if (prevGrounded === 0 || dx * dx + dy * dy + dz * dz > MAX_SAMPLE_GAP_SQ) {
          validEdge = false;
        } else {
          turnIntensity = clamp(Math.hypot(rx - prevRx, rz - prevRz) * 5.0, 0, 1);
        }
      }
      if (k >= count - 2) {
        turnIntensity = Math.max(turnIntensity, liveCarve);
      }

      const rawGold = idx < this.slotGold.length ? this.slotGold[idx]! : this.liveGold;
      const goldVal = validEdge ? rawGold * rawGold * (3 - 2 * rawGold) : 0;

      const halfW = validEdge
        ? baseHalfWidth * (1 + turnIntensity * 0.55 + goldVal * 0.22)
        : 0;
      const ox = px + nx * TRACK_NORMAL_OFFSET;
      const oy = py + ny * TRACK_NORMAL_OFFSET;
      const oz = pz + nz * TRACK_NORMAL_OFFSET;

      const freshness = validEdge ? 1 - clamp(age / TRACK_MAX_AGE_SEC, 0, 1) : 0;

      const lCenterX = ox - rx * halfStance;
      const lCenterY = oy - ry * halfStance;
      const lCenterZ = oz - rz * halfStance;

      const rCenterX = ox + rx * halfStance;
      const rCenterY = oy + ry * halfStance;
      const rCenterZ = oz + rz * halfStance;

      const vBase = k * 12; // 4 verts * 3 floats

      // Left ski inner/outer edges
      this.positions[vBase] = lCenterX - rx * halfW;
      this.positions[vBase + 1] = lCenterY - ry * halfW;
      this.positions[vBase + 2] = lCenterZ - rz * halfW;

      this.positions[vBase + 3] = lCenterX + rx * halfW;
      this.positions[vBase + 4] = lCenterY + ry * halfW;
      this.positions[vBase + 5] = lCenterZ + rz * halfW;

      // Right ski inner/outer edges
      this.positions[vBase + 6] = rCenterX - rx * halfW;
      this.positions[vBase + 7] = rCenterY - ry * halfW;
      this.positions[vBase + 8] = rCenterZ - rz * halfW;

      this.positions[vBase + 9] = rCenterX + rx * halfW;
      this.positions[vBase + 10] = rCenterY + ry * halfW;
      this.positions[vBase + 11] = rCenterZ + rz * halfW;

      const dBase = k * 12; // 4 verts * 3 floats
      for (let c = 0; c < 4; c++) {
        this.trackData[dBase + c * 3] = freshness;
        this.trackData[dBase + c * 3 + 1] = turnIntensity;
        this.trackData[dBase + c * 3 + 2] = goldVal;
      }

      prevX = px;
      prevY = py;
      prevZ = pz;
      prevRx = rx;
      prevRz = rz;
      prevGrounded = grounded;
    }

    this.posAttr.needsUpdate = true;
    this.trackDataAttr.needsUpdate = true;
    this.geometry.setDrawRange(0, (count - 1) * 12);
  }
}
