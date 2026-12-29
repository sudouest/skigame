import * as THREE from 'three';
import { getSkierDef } from '../../content/characters';
import {
  CHARACTER_SCALE_TUNING,
  extractVisualScale,
  resolveSkierVisualScale,
  type CharacterScaleTuning,
} from '../../content/visibilityTuning';
import { clamp, clampFinite, finiteOr } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import { markAttributeUploadRange, type GraphicsUtils } from './graphicsUtils';
import type { SharedLightingUniforms } from './toonMaterials';

const TRACK_HALF_STANCE = 0.22;
const SKI_TRACK_HALF_WIDTH = 0.095;
const TRACK_NORMAL_OFFSET = 0.025;
const MAX_SAMPLE_GAP_SQ = 36; // > 6m gap breaks track continuity (recovery/rebase safe)
const TRACK_MAX_AGE_SEC = 4.5;
const GOLD_TRACK_FADE_IN_SEC = 0.16;
const BOOST_TRACK_FADE_IN_SEC = 0.08;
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
  private readonly maxRows: number;
  private readonly positions: Float32Array;
  private readonly trackData: Float32Array;
  private slotGold: Float32Array;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly trackDataAttr: THREE.BufferAttribute;
  private readonly geometry: THREE.BufferGeometry;
  private readonly scaleTuning: CharacterScaleTuning;
  private readonly uTrackTime = { value: 0 };
  private liveGold = 0;
  private lastHead = -1;
  private lastCount = 0;
  private lastCapacity = 0;
  private lastTickCount = -1;
  private lastElapsedSec = -1;
  private lastWorldGeneration = -1;
  private lastRebaseCount = -1;
  private lastSkierId = '';
  private lastLiveCarve = -1;
  private lastSpeedBoost = -1;
  private hasSyncedGeometry = false;
  private trackTimeSec = 0;

  constructor(
    gfx: GraphicsUtils,
    maxCapacity = 512,
    scaleTuning: CharacterScaleTuning = CHARACTER_SCALE_TUNING,
    sharedUniforms?: SharedLightingUniforms,
  ) {
    this.scaleTuning = scaleTuning;
    this.maxSamples = Math.max(2, maxCapacity);
    // Up to 2x rows to accommodate degenerate zero-area break quads between disconnected runs (BUG-ENT-02)
    this.maxRows = Math.max(2, this.maxSamples * 2);
    // Two tracks (left + right), 2 edge vertices per row per track = 4 verts/row
    const vertCount = this.maxRows * 4;
    // (maxRows - 1) quads per track * 2 tracks * 6 indices = (maxRows - 1) * 12
    const indexCount = (this.maxRows - 1) * 12;

    this.positions = new Float32Array(vertCount * 3);
    this.trackData = new Float32Array(vertCount * 3);
    this.slotGold = new Float32Array(this.maxSamples);
    const uvs = new Float32Array(vertCount * 2);
    const indices = vertCount <= 65535 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);

    for (let s = 0; s < this.maxRows; s++) {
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
    for (let s = 0; s < this.maxRows - 1; s++) {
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
    this.mesh.renderOrder = 2;
    gfx.markAsCache(this.mesh, 'SkiTracksMesh');
  }

  get liveGoldIntensity(): number {
    return this.liveGold;
  }

  reset(): void {
    this.slotGold.fill(0);
    this.liveGold = 0;
    this.lastHead = -1;
    this.lastCount = 0;
    this.lastCapacity = 0;
    this.lastTickCount = -1;
    this.lastElapsedSec = -1;
    this.lastWorldGeneration = -1;
    this.lastRebaseCount = -1;
    this.lastSkierId = '';
    this.lastLiveCarve = -1;
    this.lastSpeedBoost = -1;
    this.hasSyncedGeometry = false;
    this.trackTimeSec = 0;
    this.uTrackTime.value = 0;
    this.geometry.setDrawRange(0, 0);
  }

  private ensureSlotGoldCapacity(cap: number): void {
    if (cap <= this.slotGold.length) return;
    const next = new Float32Array(cap);
    next.set(this.slotGold);
    this.slotGold = next;
  }

  private writeCollapsedBreakRow(
    rowIdx: number,
    lx: number,
    ly: number,
    lz: number,
    rx: number,
    ry: number,
    rz: number,
  ): void {
    const vBase = rowIdx * 12;
    this.positions[vBase] = lx;
    this.positions[vBase + 1] = ly;
    this.positions[vBase + 2] = lz;
    this.positions[vBase + 3] = lx;
    this.positions[vBase + 4] = ly;
    this.positions[vBase + 5] = lz;
    this.positions[vBase + 6] = rx;
    this.positions[vBase + 7] = ry;
    this.positions[vBase + 8] = rz;
    this.positions[vBase + 9] = rx;
    this.positions[vBase + 10] = ry;
    this.positions[vBase + 11] = rz;

    for (let c = 0; c < 12; c++) {
      this.trackData[vBase + c] = 0;
    }
  }

  sync(simState: ReadonlySimState, dtSec?: number): void {
    const elapsedSec = finiteOr(simState.elapsedSec, 0);
    if (
      (this.lastWorldGeneration >= 0 && simState.worldGeneration !== this.lastWorldGeneration) ||
      simState.tickCount < this.lastTickCount ||
      (this.lastElapsedSec >= 0 && elapsedSec < this.lastElapsedSec)
    ) {
      this.reset();
    }

    let dt = 0;
    if (simState.paused) {
      dt = 0;
    } else if (dtSec !== undefined) {
      dt = clampFinite(dtSec, 0, 0.25, 0);
    } else if (this.lastElapsedSec >= 0) {
      dt = clampFinite(elapsedSec - this.lastElapsedSec, 0, 0.25, 0);
    }

    const brakeAmt = clampFinite(simState.currSkier.brakeAmount, 0, 1, 0);
    const liveCarve = clampFinite(
      Math.abs(finiteOr(simState.currSkier.carveAngleRad, 0)) * 1.4 + brakeAmt * 0.6,
      0,
      1,
      0,
    );

    const tracks = simState.entities.skiTracks;
    const cap = tracks.capacity;
    const count = Math.min(tracks.count, this.maxSamples, cap);
    const isGlowActive = finiteOr(simState.goldenGlowRemainingSec, 0) > 0;
    const speedBoost = clampFinite(simState.speedBoostIntensity, 0, 1, 0);
    const targetGold = isGlowActive ? 1 : speedBoost * 0.85;
    const isGoldActive = targetGold > 0;

    // PERF-ENT-07: Skip geometry rebuild & GPU upload completely (0 B) when paused/unchanged
    if (
      this.hasSyncedGeometry &&
      dt === 0 &&
      (simState.paused || dtSec === 0) &&
      simState.worldGeneration === this.lastWorldGeneration &&
      simState.rebase.rebaseCount === this.lastRebaseCount &&
      simState.tickCount === this.lastTickCount &&
      tracks.head === this.lastHead &&
      tracks.count === this.lastCount &&
      cap === this.lastCapacity &&
      simState.skierId === this.lastSkierId &&
      Math.abs(liveCarve - this.lastLiveCarve) < 1e-6 &&
      Math.abs(speedBoost - this.lastSpeedBoost) < 1e-6
    ) {
      return;
    }

    if (dt > 0) {
      this.trackTimeSec += dt;
      this.uTrackTime.value = this.trackTimeSec;
    }

    const prevLiveGold = this.liveGold;
    if (this.lastHead < 0) {
      this.liveGold = targetGold;
    } else if (dt > 0) {
      if (targetGold > this.liveGold) {
        const fadeInSec = isGlowActive ? GOLD_TRACK_FADE_IN_SEC : BOOST_TRACK_FADE_IN_SEC;
        this.liveGold = Math.min(targetGold, this.liveGold + dt / fadeInSec);
      } else if (targetGold < this.liveGold) {
        this.liveGold = Math.max(targetGold, this.liveGold - dt / GOLD_TRACK_FADE_OUT_SEC);
      }
    } else if (!isGlowActive && Math.abs(speedBoost - this.lastSpeedBoost) >= 1e-6) {
      this.liveGold = targetGold;
    }

    // BUG-ENT-05: Grow slotGold to match pool capacity so high slots never lose gold metadata
    if (cap > 0) {
      this.ensureSlotGoldCapacity(cap);
    }

    if (count < 2 || cap <= 0) {
      const resetSingle =
        tracks.count === 0 || tracks.count < this.lastCount || cap !== this.lastCapacity;
      if (resetSingle) {
        this.slotGold.fill(0);
      }
      if (tracks.count === 1 && cap > 0) {
        const slot = (((tracks.head - 1) % cap) + cap) % cap;
        if (resetSingle || this.lastHead < 0 || tracks.head !== this.lastHead || tracks.count !== this.lastCount) {
          this.slotGold[slot] = this.liveGold;
        } else if (!isGoldActive && dt > 0 && this.slotGold[slot]! > 0) {
          this.slotGold[slot] = Math.max(0, this.slotGold[slot]! - dt * GOLD_TRACK_TRAIL_DECAY_PER_SEC);
        }
      }
      this.lastHead = tracks.head;
      this.lastCount = tracks.count;
      this.lastCapacity = cap;
      this.lastTickCount = simState.tickCount;
      this.lastElapsedSec = elapsedSec;
      this.lastWorldGeneration = simState.worldGeneration;
      this.lastRebaseCount = simState.rebase.rebaseCount;
      this.lastSkierId = simState.skierId;
      this.lastLiveCarve = liveCarve;
      this.lastSpeedBoost = speedBoost;
      this.hasSyncedGeometry = true;
      this.geometry.setDrawRange(0, 0);
      return;
    }

    const oldest = (((tracks.head - count) % cap) + cap) % cap;
    const rawDelta = this.lastHead >= 0 ? (((tracks.head - this.lastHead) % cap) + cap) % cap : 0;
    // Detect non-tick pool reset + refill race (e.g. count dropped or head jumped inconsistently)
    const poolResetDetected =
      this.lastHead < 0 ||
      cap !== this.lastCapacity ||
      tracks.count < this.lastCount ||
      tracks.count !== Math.min(cap, this.lastCount + rawDelta);

    if (poolResetDetected) {
      this.slotGold.fill(0);
      for (let k = 0; k < count; k++) {
        const idx = (oldest + k) % cap;
        this.slotGold[idx] = this.liveGold;
      }
    } else {
      if (rawDelta > 0) {
        for (let j = 0; j < rawDelta; j++) {
          const slot = (this.lastHead + j) % cap;
          const frac = (j + 1) / rawDelta;
          this.slotGold[slot] = prevLiveGold + (this.liveGold - prevLiveGold) * frac;
        }
      }
      if (!isGoldActive && dt > 0) {
        const trailDecay = dt * GOLD_TRACK_TRAIL_DECAY_PER_SEC;
        for (let k = 0; k < count; k++) {
          const idx = (oldest + k) % cap;
          if (this.slotGold[idx]! > 0) {
            this.slotGold[idx] = Math.max(0, this.slotGold[idx]! - trailDecay);
          }
        }
      }
    }
    this.lastHead = tracks.head;
    this.lastCount = tracks.count;
    this.lastCapacity = cap;
    this.lastTickCount = simState.tickCount;
    this.lastElapsedSec = elapsedSec;
    this.lastWorldGeneration = simState.worldGeneration;
    this.lastRebaseCount = simState.rebase.rebaseCount;
    this.lastSkierId = simState.skierId;
    this.lastLiveCarve = liveCarve;
    this.lastSpeedBoost = speedBoost;

    const skierScale = resolveSkierVisualScale(
      extractVisualScale(getSkierDef(simState.skierId)?.visual),
      this.scaleTuning,
    );
    const halfStance = TRACK_HALF_STANCE * skierScale;
    const baseHalfWidth = SKI_TRACK_HALF_WIDTH * skierScale;

    let rowCount = 0;
    let prevRowLOuterX = 0;
    let prevRowLOuterY = 0;
    let prevRowLOuterZ = 0;
    let prevRowROuterX = 0;
    let prevRowROuterY = 0;
    let prevRowROuterZ = 0;

    for (let k = 0; k < count; k++) {
      const idx = (oldest + k) % cap;
      const grounded = tracks.grounded[idx]!;
      if (grounded === 0) continue;

      const px = tracks.posX[idx]!;
      const py = tracks.posY[idx]!;
      const pz = tracks.posZ[idx]!;

      let continuesPrev = false;
      let prevRx = tracks.rightX[idx]!;
      let prevRz = tracks.rightZ[idx]!;
      if (k > 0) {
        const prevIdx = (oldest + k - 1) % cap;
        if (tracks.grounded[prevIdx]! !== 0) {
          const dx = px - tracks.posX[prevIdx]!;
          const dy = py - tracks.posY[prevIdx]!;
          const dz = pz - tracks.posZ[prevIdx]!;
          if (dx * dx + dy * dy + dz * dz <= MAX_SAMPLE_GAP_SQ) {
            continuesPrev = true;
            prevRx = tracks.rightX[prevIdx]!;
            prevRz = tracks.rightZ[prevIdx]!;
          }
        }
      }

      let continuesNext = false;
      if (k + 1 < count) {
        const nextIdx = (oldest + k + 1) % cap;
        if (tracks.grounded[nextIdx]! !== 0) {
          const dx = tracks.posX[nextIdx]! - px;
          const dy = tracks.posY[nextIdx]! - py;
          const dz = tracks.posZ[nextIdx]! - pz;
          if (dx * dx + dy * dy + dz * dz <= MAX_SAMPLE_GAP_SQ) {
            continuesNext = true;
          }
        }
      }

      // Isolated single grounded sample (gaps on both sides): emit zero spike triangles (BUG-ENT-02)
      if (!continuesPrev && !continuesNext) continue;

      const nx = tracks.normalX[idx]!;
      const ny = tracks.normalY[idx]!;
      const nz = tracks.normalZ[idx]!;
      const rx = tracks.rightX[idx]!;
      const ry = tracks.rightY[idx]!;
      const rz = tracks.rightZ[idx]!;
      const age = tracks.ageSec[idx]!;

      let turnIntensity = continuesPrev
        ? clamp(Math.hypot(rx - prevRx, rz - prevRz) * 5.0, 0, 1)
        : 0;
      if (k >= count - 2) {
        turnIntensity = Math.max(turnIntensity, liveCarve);
      }

      const rawGold = this.slotGold[idx]!;
      const goldVal = rawGold * rawGold * (3 - 2 * rawGold);
      const halfW = baseHalfWidth * (1 + turnIntensity * 0.55 + goldVal * 0.22);
      const ox = px + nx * TRACK_NORMAL_OFFSET;
      const oy = py + ny * TRACK_NORMAL_OFFSET;
      const oz = pz + nz * TRACK_NORMAL_OFFSET;
      const freshness = 1 - clamp(age / TRACK_MAX_AGE_SEC, 0, 1);

      const lCenterX = ox - rx * halfStance;
      const lCenterY = oy - ry * halfStance;
      const lCenterZ = oz - rz * halfStance;

      const rCenterX = ox + rx * halfStance;
      const rCenterY = oy + ry * halfStance;
      const rCenterZ = oz + rz * halfStance;

      const lInnerX = lCenterX - rx * halfW;
      const lInnerY = lCenterY - ry * halfW;
      const lInnerZ = lCenterZ - rz * halfW;
      const lOuterX = lCenterX + rx * halfW;
      const lOuterY = lCenterY + ry * halfW;
      const lOuterZ = lCenterZ + rz * halfW;

      const rInnerX = rCenterX - rx * halfW;
      const rInnerY = rCenterY - ry * halfW;
      const rInnerZ = rCenterZ - rz * halfW;
      const rOuterX = rCenterX + rx * halfW;
      const rOuterY = rCenterY + ry * halfW;
      const rOuterZ = rCenterZ + rz * halfW;

      // BUG-ENT-02: Across a gap break between two runs, emit 2 collapsed degenerate rows
      // so every bridging triangle has 2 identical vertices (exact 0 area, zero stretched spikes)
      const needsBreak = !continuesPrev && rowCount > 0;
      const neededRows = needsBreak ? 3 : 1;
      if (rowCount + neededRows > this.maxRows) break;

      if (needsBreak) {
        this.writeCollapsedBreakRow(
          rowCount++,
          prevRowLOuterX,
          prevRowLOuterY,
          prevRowLOuterZ,
          prevRowROuterX,
          prevRowROuterY,
          prevRowROuterZ,
        );
        this.writeCollapsedBreakRow(
          rowCount++,
          lInnerX,
          lInnerY,
          lInnerZ,
          rInnerX,
          rInnerY,
          rInnerZ,
        );
      }

      const vBase = rowCount * 12; // 4 verts * 3 floats
      // Left ski inner/outer edges
      this.positions[vBase] = lInnerX;
      this.positions[vBase + 1] = lInnerY;
      this.positions[vBase + 2] = lInnerZ;

      this.positions[vBase + 3] = lOuterX;
      this.positions[vBase + 4] = lOuterY;
      this.positions[vBase + 5] = lOuterZ;

      // Right ski inner/outer edges
      this.positions[vBase + 6] = rInnerX;
      this.positions[vBase + 7] = rInnerY;
      this.positions[vBase + 8] = rInnerZ;

      this.positions[vBase + 9] = rOuterX;
      this.positions[vBase + 10] = rOuterY;
      this.positions[vBase + 11] = rOuterZ;

      for (let c = 0; c < 4; c++) {
        this.trackData[vBase + c * 3] = freshness;
        this.trackData[vBase + c * 3 + 1] = turnIntensity;
        this.trackData[vBase + c * 3 + 2] = goldVal;
      }

      prevRowLOuterX = lOuterX;
      prevRowLOuterY = lOuterY;
      prevRowLOuterZ = lOuterZ;
      prevRowROuterX = rOuterX;
      prevRowROuterY = rOuterY;
      prevRowROuterZ = rOuterZ;
      rowCount++;
    }

    this.hasSyncedGeometry = true;
    if (rowCount < 2) {
      this.geometry.setDrawRange(0, 0);
      return;
    }

    markAttributeUploadRange(this.posAttr, 0, rowCount * 12);
    markAttributeUploadRange(this.trackDataAttr, 0, rowCount * 12);
    this.geometry.setDrawRange(0, (rowCount - 1) * 12);
  }
}
