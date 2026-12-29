import * as THREE from 'three';
import { STAGE_SUNNY_BLUE } from '../../content/stages';
import { createChimneySmokeAssets } from './chimneySmoke';
import type { ClipmapDataStore } from './clipmapDataStore';
import type { GraphicsUtils } from './graphicsUtils';
import type { SharedLightingUniforms } from './lightingTypes';

export type { SharedLightingUniforms };

/**
 * Period (meters) for rebase-invariant world-space procedural noise offset wrapping.
 * Every shader noise frequency is a rational multiple of 1/16 cycles/m and hashes
 * wrap modulo 64 lattice cells, guaranteeing bit-exact continuity across both
 * 128 m floating-origin rebases and 1024 m modulo wraps.
 */
export const NOISE_ORIGIN_MOD_PERIOD = 1024;
export const TERRAIN_DETAIL_TEX_SIZE = 256;

function periodicHash21(ix: number, iy: number, period: number): number {
  const mx = ((ix % period) + period) % period;
  const my = ((iy % period) + period) % period;
  const f1x = mx * 0.1031;
  const f1y = my * 0.1030;
  let px = f1x - Math.floor(f1x);
  let py = f1y - Math.floor(f1y);
  const d = px * (py + 33.33) + py * (px + 33.33);
  px += d;
  py += d;
  const out = (px + py) * px;
  return out - Math.floor(out);
}

function samplePeriodicNoiseGrad(
  u: number,
  v: number,
  period: number,
  seedX: number,
  seedY: number,
): [number, number, number] {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const dsx = 6 * fx * (1 - fx);
  const dsy = 6 * fy * (1 - fy);
  const h00 = periodicHash21(ix + seedX, iy + seedY, period);
  const h10 = periodicHash21(ix + 1 + seedX, iy + seedY, period);
  const h01 = periodicHash21(ix + seedX, iy + 1 + seedY, period);
  const h11 = periodicHash21(ix + 1 + seedX, iy + 1 + seedY, period);
  const k0 = h00;
  const k1 = h10 - h00;
  const k2 = h01 - h00;
  const k3 = h00 - h10 - h01 + h11;
  const val = k0 + k1 * sx + k2 * sy + k3 * sx * sy;
  const gx = dsx * (k1 + k3 * sy);
  const gy = dsy * (k2 + k3 * sx);
  return [val, gx, gy];
}

function createTerrainDetailTexture(gfx: GraphicsUtils): THREE.DataTexture {
  const size = TERRAIN_DETAIL_TEX_SIZE;
  const count = size * size;
  const rawR = new Float32Array(count);
  const rawGx = new Float32Array(count);
  const rawGy = new Float32Array(count);
  const rawA = new Float32Array(count);

  let minR = Infinity;
  let maxR = -Infinity;
  let minA = Infinity;
  let maxA = -Infinity;
  let maxAbsGrad = 0;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const [v4, gx4, gy4] = samplePeriodicNoiseGrad(u, v, 4, 0, 0);
      const [v8, gx8, gy8] = samplePeriodicNoiseGrad(u, v, 8, 3, 5);
      const [v8r] = samplePeriodicNoiseGrad(u, v, 8, 11, 7);
      const [v16r] = samplePeriodicNoiseGrad(u, v, 16, 17, 13);

      const smoothVal = v4 * 0.72 + v8 * 0.28;
      const gx = gx4 * 0.72 + gx8 * 0.56;
      const gy = gy4 * 0.72 + gy8 * 0.56;
      const ridgeVal = (1 - Math.abs(2 * v8r - 1)) * 0.6 + (1 - Math.abs(2 * v16r - 1)) * 0.4;

      const idx = row + x;
      rawR[idx] = smoothVal;
      rawGx[idx] = gx;
      rawGy[idx] = gy;
      rawA[idx] = ridgeVal;

      if (smoothVal < minR) minR = smoothVal;
      if (smoothVal > maxR) maxR = smoothVal;
      if (ridgeVal < minA) minA = ridgeVal;
      if (ridgeVal > maxA) maxA = ridgeVal;
      const absX = Math.abs(gx);
      const absY = Math.abs(gy);
      if (absX > maxAbsGrad) maxAbsGrad = absX;
      if (absY > maxAbsGrad) maxAbsGrad = absY;
    }
  }

  const invRangeR = 1 / Math.max(1e-5, maxR - minR);
  const invRangeA = 1 / Math.max(1e-5, maxA - minA);
  const gradScale = 1 / Math.max(1e-5, maxAbsGrad * 0.72);
  const data = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    const r = Math.max(0, Math.min(1, (rawR[i]! - minR) * invRangeR));
    const gx = Math.max(-1, Math.min(1, rawGx[i]! * gradScale));
    const gy = Math.max(-1, Math.min(1, rawGy[i]! * gradScale));
    const a = Math.max(0, Math.min(1, (rawA[i]! - minA) * invRangeA));
    const outIdx = i * 4;
    data[outIdx] = Math.round(r * 255);
    data[outIdx + 1] = Math.round((gx * 0.5 + 0.5) * 255);
    data[outIdx + 2] = Math.round((gy * 0.5 + 0.5) * 255);
    data[outIdx + 3] = Math.round(a * 255);
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.name = 'TerrainDetailTex256';
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  gfx.markAsCache(tex, 'TerrainDetailTex256');
  return tex;
}

export function positiveMod(value: number, period: number): number {
  return ((value % period) + period) % period;
}

export interface ClipmapShaderUniforms {
  readonly uHeightTex: { value: THREE.DataArrayTexture | null };
  readonly uNormalMaskTex: { value: THREE.DataArrayTexture | null };
  readonly uAlbedoTex: { value: THREE.DataArrayTexture | null };
  readonly uFlowElevTex: { value: THREE.DataArrayTexture | null };
  readonly uFocusLocalXZ: { value: THREE.Vector2 };
  readonly uLayerOriginModXZ: { value: THREE.Vector2[] };
  readonly uLayerInvSpan: { value: number[] };
  readonly uMorphEnds: { value: number[] };
}

export interface SharedToonMaterials {
  readonly gradientMap: THREE.DataTexture;
  readonly terrainDetailTex: THREE.DataTexture;
  readonly sharedUniforms: SharedLightingUniforms;
  readonly clipmapUniforms: ClipmapShaderUniforms;
  readonly terrainMaterial: THREE.MeshToonMaterial;
  readonly propToonMaterial: THREE.MeshToonMaterial;
  readonly beaconGlowMaterial: THREE.MeshBasicMaterial;
  readonly cabinSmokeTexture: THREE.Texture;
  readonly cabinSmokeMaterial: THREE.MeshBasicMaterial;
}

/**
 * Overrides Three.js `0.181.0`'s built-in 16-tap `PCFSoftShadowMap` software filter
 * with a 4-tap `2×2` bilinear PCF filter on `USE_SHADOWMAP` toon materials, cutting
 * directional shadow texture fetches by 75% while keeping smooth shadow edges.
 */
const FAST_PCF_2X2_SHADOW_PARS_FRAGMENT = /* glsl */ `
#define getShadow _threeGetShadow
#include <shadowmap_pars_fragment>
#undef getShadow
#ifdef USE_SHADOWMAP
float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
#if defined( SHADOWMAP_TYPE_PCF_SOFT )
  float shadow = 1.0;
  shadowCoord.xyz /= shadowCoord.w;
  shadowCoord.z += shadowBias;
  bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0 && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;
  bool frustumTest = inFrustum && shadowCoord.z <= 1.0;
  if ( frustumTest ) {
    vec2 texelSize = vec2( 1.0 ) / shadowMapSize;
    vec2 texelPos = shadowCoord.xy * shadowMapSize - 0.5;
    vec2 f = fract( texelPos );
    vec2 uv = ( floor( texelPos ) + 0.5 ) * texelSize;
    float s00 = texture2DCompare( shadowMap, uv, shadowCoord.z );
    float s10 = texture2DCompare( shadowMap, uv + vec2( texelSize.x, 0.0 ), shadowCoord.z );
    float s01 = texture2DCompare( shadowMap, uv + vec2( 0.0, texelSize.y ), shadowCoord.z );
    float s11 = texture2DCompare( shadowMap, uv + texelSize, shadowCoord.z );
    shadow = mix( mix( s00, s10, f.x ), mix( s01, s11, f.x ), f.y );
  }
  return mix( 1.0, shadow, shadowIntensity );
#else
  return _threeGetShadow( shadowMap, shadowMapSize, shadowIntensity, shadowBias, shadowRadius, shadowCoord );
#endif
}
#endif`;

/**
 * Patches a `MeshToonMaterial` with shared `uBiomeTint` and `uBlizzardDim` uniforms
 * and the 4-tap `2×2` bilinear PCF shadow filter override.
 */
export function patchToonTint(
  mat: THREE.MeshToonMaterial,
  sharedUniforms: SharedLightingUniforms,
  cacheKey = 'toon-biome-blizzard-v2',
): void {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uBiomeTint = sharedUniforms.uBiomeTint;
    shader.uniforms.uBlizzardDim = sharedUniforms.uBlizzardDim;

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uBiomeTint;
uniform float uBlizzardDim;`,
      )
      .replace('#include <shadowmap_pars_fragment>', FAST_PCF_2X2_SHADOW_PARS_FRAGMENT)
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight *= mix(vec3(1.0), uBiomeTint, 0.25) * (1.0 - uBlizzardDim * 0.35);
#include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => cacheKey;
}

/**
 * Creates and caches a textured `MeshToonMaterial` sharing the global 3x1 `gradientMap`
 * and `uBiomeTint` / `uBlizzardDim` lighting uniforms.
 */
export function createTexturedToonMaterial(
  gfx: GraphicsUtils,
  map: THREE.Texture,
  gradientMap: THREE.DataTexture,
  sharedUniforms: SharedLightingUniforms,
  label: string,
): THREE.MeshToonMaterial {
  const mat = new THREE.MeshToonMaterial({
    color: 0xffffff,
    map,
    vertexColors: false,
    gradientMap,
  });
  mat.name = label;
  patchToonTint(mat, sharedUniforms, 'toon-textured-biome-blizzard-v2');
  gfx.markAsCache(mat, label);
  return mat;
}

/**
 * Creates and caches a textured `MeshToonMaterial` for the crevasse snow bridges that lifts
 * luminance strictly on the `snowDeck` (`u in [0, 0.25], v in [0.5, 1]`) and `snowCap`
 * (`u in [0.75, 1], v in [0.5, 1]`) atlas quadrants so bridge snow harmonizes with the terrain
 * snow shader while keeping timber, rope, stone, and iron rich and grounded.
 */
export function createSnowBridgeToonMaterial(
  gfx: GraphicsUtils,
  map: THREE.Texture,
  gradientMap: THREE.DataTexture,
  sharedUniforms: SharedLightingUniforms,
  label: string,
): THREE.MeshToonMaterial {
  const mat = new THREE.MeshToonMaterial({
    color: 0xffffff,
    map,
    vertexColors: false,
    gradientMap,
  });
  mat.name = label;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uBiomeTint = sharedUniforms.uBiomeTint;
    shader.uniforms.uBlizzardDim = sharedUniforms.uBlizzardDim;
    shader.uniforms.uNightProgress = sharedUniforms.uNightProgress;

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uBiomeTint;
uniform float uBlizzardDim;
uniform float uNightProgress;`,
      )
      .replace('#include <shadowmap_pars_fragment>', FAST_PCF_2X2_SHADOW_PARS_FRAGMENT)
      .replace(
        '#include <opaque_fragment>',
        `#ifdef USE_MAP
  float snowTileMask = step(0.5, vMapUv.y) * max(1.0 - step(0.25, vMapUv.x), step(0.75, vMapUv.x));
  float snowGain = mix(1.46, 1.24, uNightProgress);
  outgoingLight *= mix(1.0, snowGain, snowTileMask);
#endif
outgoingLight *= mix(vec3(1.0), uBiomeTint, 0.25) * (1.0 - uBlizzardDim * 0.35);
#include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => 'toon-snow-bridge-v1';
  gfx.markAsCache(mat, label);
  return mat;
}

/**
 * Binds `ClipmapDataStore`'s 4 `DataArrayTexture`s to `materials.clipmapUniforms` and registers
 * them on `materials.terrainMaterial.userData.trackedTextures` so `GraphicsTracker` ref-counts
 * and disposes all 4 GPU array textures with zero leaks.
 * Call BEFORE creating the `TerrainClipmap` `InstancedMesh`.
 */
export function bindClipmapStoreToMaterial(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  store: ClipmapDataStore,
): void {
  materials.clipmapUniforms.uHeightTex.value = store.heightTex;
  materials.clipmapUniforms.uNormalMaskTex.value = store.normalMaskTex;
  materials.clipmapUniforms.uAlbedoTex.value = store.albedoTex;
  materials.clipmapUniforms.uFlowElevTex.value = store.flowElevTex;

  materials.terrainMaterial.userData.trackedTextures = [
    materials.terrainDetailTex,
    store.heightTex,
    store.normalMaskTex,
    store.albedoTex,
    store.flowElevTex,
  ];
  gfx.markAsCache(materials.terrainMaterial, 'SharedTerrainClipmapToonMaterial');
}

/**
 * Creates the single cached 3x1 toon gradient DataTexture ([95, 185, 255])
 * and shared toon materials so CDLOD terrain, props, and beacons share compiled programs.
 *
 * `terrainMaterial` (`terrain-cdlod-snow-toon-v16`) combines:
 * - Instanced CDLOD vertex displacement via `texelFetch(uHeightTex, ...)` (`R32F`, `NearestFilter`)
 *   with exact Strugar geomorphing (`ivec2(round(aPatchTex.xy))`, `int(round(aPatchTex.z))`, `distXZ`)
 * - Vertex normal reconstruction from `uNormalMaskTex` BEFORE `<defaultnormal_vertex>` so
 *   shadow `shadowNormalBias` uses true terrain normals rather than flat `(0, 1, 0)`
 * - Single-LOD clipmap sampling (`uNormalMaskTex`, `uAlbedoTex`, `uFlowElevTex`) paired with a
 *   pre-baked mipmapped `256×256` RGBA8 `TerrainDetailTex256` (`smoothVal, gx, gy, ridgeVal`)
 * - Lean storybook folk-tale cel snow shading: compact 8-half-float `ToonMaterial`, 4-tap `2×2`
 *   bilinear PCF shadows, soft-knee 3-band cel terminators, 32 m dual-harmonic flow-aligned groomed
 *   corduroy, off-piste drifts/sastrugi/wind contours, glacial ice patches, sparse diamond-dust
 *   sparkle, biplanar stratified alpine granite cliffs, and vertical-fluted glacial crevasse walls.
 */
export function createSharedToonMaterials(gfx: GraphicsUtils): SharedToonMaterials {
  const gradientData = new Uint8Array([
    95, 95, 95, 255,
    185, 185, 185, 255,
    255, 255, 255, 255,
  ]);
  const gradientMap = new THREE.DataTexture(
    gradientData,
    3,
    1,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  gradientMap.name = 'ToonGradientMap3x1';
  gradientMap.minFilter = THREE.NearestFilter;
  gradientMap.magFilter = THREE.NearestFilter;
  gradientMap.generateMipmaps = false;
  gradientMap.colorSpace = THREE.NoColorSpace;
  gradientMap.unpackAlignment = 1;
  gradientMap.needsUpdate = true;
  gfx.markAsCache(gradientMap, 'ToonGradientMap');

  const terrainDetailTex = createTerrainDetailTexture(gfx);
  const terrainDetailTexUniform = { value: terrainDetailTex };

  const sharedUniforms: SharedLightingUniforms = {
    uBiomeTint: { value: new THREE.Color(1, 1, 1) },
    uBlizzardDim: { value: 0 },
    uShadowSnowTint: { value: new THREE.Color(STAGE_SUNNY_BLUE.palette.shadowSnowTint) },
    uSkyTopColor: { value: new THREE.Color(STAGE_SUNNY_BLUE.palette.skyTop) },
    uCliffColor: { value: new THREE.Color(STAGE_SUNNY_BLUE.palette.cliffColor) },
    uNightProgress: { value: 0 },
    uNoiseOriginModXZ: { value: new THREE.Vector2(0, 0) },
    uNoiseOriginModY: { value: 0 },
  };

  const clipmapUniforms: ClipmapShaderUniforms = {
    uHeightTex: { value: null },
    uNormalMaskTex: { value: null },
    uAlbedoTex: { value: null },
    uFlowElevTex: { value: null },
    uFocusLocalXZ: { value: new THREE.Vector2(0, 0) },
    uLayerOriginModXZ: {
      value: [
        new THREE.Vector2(0, 0),
        new THREE.Vector2(0, 0),
        new THREE.Vector2(0, 0),
        new THREE.Vector2(0, 0),
        new THREE.Vector2(0, 0),
      ],
    },
    uLayerInvSpan: { value: [1 / 128, 1 / 256, 1 / 512, 1 / 1024, 1 / 2048] },
    uMorphEnds: { value: [24, 56, 116, 240, 640] },
  };

  const applyToonTint = (mat: THREE.MeshToonMaterial): void => {
    patchToonTint(mat, sharedUniforms, 'toon-biome-blizzard-v2');
  };

  const patchTerrainCdlodVertexShader = (vertexShader: string): string =>
    vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec4 aPatchWorld;
attribute vec4 aPatchTex;
uniform highp sampler2DArray uHeightTex;
uniform highp sampler2DArray uNormalMaskTex;
uniform vec2 uFocusLocalXZ;
uniform vec2 uLayerOriginModXZ[5];
uniform float uLayerInvSpan[5];
uniform float uMorphEnds[5];
varying vec3 vTerrainWorldPos;
varying vec3 vTerrainWorldNormal;
varying float vMorph;
varying float vLodLayer;

vec2 cdlodLayerUv(vec2 localXZ, int layerIdx) {
  return (localXZ + uLayerOriginModXZ[layerIdx]) * uLayerInvSpan[layerIdx] + vec2(0.5 / 256.0);
}

vec3 cdlodSampleWorldNormal(vec2 localXZ, int layerIdx) {
  vec2 nm = texture(uNormalMaskTex, vec3(cdlodLayerUv(localXZ, layerIdx), float(layerIdx))).rg;
  vec2 nxz = nm * 2.0 - 1.0;
  float ny = sqrt(max(0.01, 1.0 - dot(nxz, nxz)));
  return normalize(vec3(nxz.x, ny, nxz.y));
}`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        `ivec2 cdlodGrid = ivec2(round(position.xz));
ivec2 cdlodOdd = cdlodGrid & 1;
ivec2 cdlodCoarseGrid = cdlodGrid - cdlodOdd;
ivec2 cdlodOriginMod = ivec2(round(aPatchTex.xy));
int cdlodLayer = clamp(int(round(aPatchTex.z)), 0, 4);
int cdlodNextLayer = min(cdlodLayer + 1, 4);
float cdlodSpacing = aPatchWorld.w;

vec2 cdlodFineXZ = aPatchWorld.xz + vec2(cdlodGrid) * cdlodSpacing;
vec2 cdlodCoarseXZ = aPatchWorld.xz + vec2(cdlodCoarseGrid) * cdlodSpacing;
float cdlodDistXZ = length(cdlodFineXZ - uFocusLocalXZ);
float cdlodMorphStart = aPatchTex.w;
float cdlodMorphEnd = uMorphEnds[cdlodLayer];
float cdlodMorph = (cdlodLayer < 4)
  ? clamp((cdlodDistXZ - cdlodMorphStart) / max(1e-4, cdlodMorphEnd - cdlodMorphStart), 0.0, 1.0)
  : 0.0;

vec2 cdlodMorphedXZ = mix(cdlodFineXZ, cdlodCoarseXZ, cdlodMorph);

ivec2 cdlodTexFine = (cdlodOriginMod + cdlodGrid) & 255;
float cdlodH0 = texelFetch(uHeightTex, ivec3(cdlodTexFine, cdlodLayer), 0).r;
float cdlodH1 = cdlodH0;
if (cdlodLayer < 4 && cdlodMorph > 0.0001) {
  ivec2 cdlodTexCoarse = ivec2(round((cdlodCoarseXZ + uLayerOriginModXZ[cdlodNextLayer]) * (0.5 / cdlodSpacing))) & 255;
  cdlodH1 = texelFetch(uHeightTex, ivec3(cdlodTexCoarse, cdlodNextLayer), 0).r;
}
float cdlodHeight = mix(cdlodH0, cdlodH1, cdlodMorph);
vec3 cdlodLocalPos = vec3(cdlodMorphedXZ.x, aPatchWorld.y + cdlodHeight, cdlodMorphedXZ.y);

vec3 cdlodWorldNorm = cdlodSampleWorldNormal(cdlodMorphedXZ, cdlodLayer);
if (cdlodLayer < 4 && cdlodMorph > 0.001) {
  vec3 cdlodWorldNormNext = cdlodSampleWorldNormal(cdlodMorphedXZ, cdlodNextLayer);
  cdlodWorldNorm = normalize(mix(cdlodWorldNorm, cdlodWorldNormNext, cdlodMorph));
}

vec3 objectNormal = cdlodWorldNorm;
#ifdef USE_TANGENT
  vec3 objectTangent = vec3( tangent.xyz );
#endif
vTerrainWorldNormal = cdlodWorldNorm;
vMorph = cdlodMorph;
vLodLayer = float(cdlodLayer);`,
      )
      .replace(
        '#include <begin_vertex>',
        `vec3 transformed = cdlodLocalPos;`,
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );

  const patchTerrainCdlodToon = (mat: THREE.MeshToonMaterial): void => {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uBiomeTint = sharedUniforms.uBiomeTint;
      shader.uniforms.uBlizzardDim = sharedUniforms.uBlizzardDim;
      shader.uniforms.uShadowSnowTint = sharedUniforms.uShadowSnowTint;
      shader.uniforms.uSkyTopColor = sharedUniforms.uSkyTopColor;
      shader.uniforms.uCliffColor = sharedUniforms.uCliffColor;
      shader.uniforms.uNightProgress = sharedUniforms.uNightProgress;
      shader.uniforms.uNoiseOriginModXZ = sharedUniforms.uNoiseOriginModXZ;
      shader.uniforms.uNoiseOriginModY = sharedUniforms.uNoiseOriginModY;

      shader.uniforms.uHeightTex = clipmapUniforms.uHeightTex;
      shader.uniforms.uNormalMaskTex = clipmapUniforms.uNormalMaskTex;
      shader.uniforms.uAlbedoTex = clipmapUniforms.uAlbedoTex;
      shader.uniforms.uFlowElevTex = clipmapUniforms.uFlowElevTex;
      shader.uniforms.uDetailTex = terrainDetailTexUniform;
      shader.uniforms.uFocusLocalXZ = clipmapUniforms.uFocusLocalXZ;
      shader.uniforms.uLayerOriginModXZ = clipmapUniforms.uLayerOriginModXZ;
      shader.uniforms.uLayerInvSpan = clipmapUniforms.uLayerInvSpan;
      shader.uniforms.uMorphEnds = clipmapUniforms.uMorphEnds;

      shader.vertexShader = patchTerrainCdlodVertexShader(shader.vertexShader);

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform mediump vec3 uBiomeTint;
uniform mediump float uBlizzardDim;
uniform mediump vec3 uShadowSnowTint;
uniform mediump vec3 uSkyTopColor;
uniform mediump vec3 uCliffColor;
uniform mediump float uNightProgress;
uniform vec2 uNoiseOriginModXZ;
uniform float uNoiseOriginModY;
uniform highp sampler2DArray uNormalMaskTex;
uniform highp sampler2DArray uAlbedoTex;
uniform highp sampler2DArray uFlowElevTex;
uniform mediump sampler2D uDetailTex;
uniform vec2 uLayerOriginModXZ[5];
uniform float uLayerInvSpan[5];
varying vec3 vTerrainWorldPos;
varying vec3 vTerrainWorldNormal;
varying float vMorph;
varying float vLodLayer;

vec2 cdlodFragLayerUv(vec2 localXZ, int layerIdx) {
  return (localXZ + uLayerOriginModXZ[layerIdx]) * uLayerInvSpan[layerIdx] + vec2(0.5 / 256.0);
}

mediump float snowSparkleLayer(vec2 uv, vec2 cellOff, mediump vec3 glintDir, mediump float thresh) {
  vec2 cell = floor(uv);
  vec2 p = cell + cellOff;
  p -= floor(p * 0.00390625) * 256.0;
  mediump vec3 h = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  h += dot(h, h.yzx + 33.33);
  h = fract((h.xxy + h.yzz) * h.zyx);
  mediump vec2 d = (uv - cell) - (h.xy * 0.56 + 0.22);
  mediump float pin = 1.0 - smoothstep(0.0016, 0.052, dot(d, d));
  pin *= (0.70 + 0.30 * pin);
  mediump vec3 fn = normalize(vec3((h.x - 0.5) * 2.2, 0.25 + h.z * 1.1, (h.y - 0.5) * 2.2));
  return smoothstep(0.962, 0.994, dot(fn, glintDir)) * pin * step(thresh, h.z);
}`,
        )
        .replace('#include <shadowmap_pars_fragment>', FAST_PCF_2X2_SHADOW_PARS_FRAGMENT)
        .replace(
          '#include <lights_toon_pars_fragment>',
          `varying vec3 vViewPosition;
struct ToonMaterial {
  mediump vec3 diffuseColor;
  mediump vec4 matParams; // x=cliffRock, y=crevasseIce, z=iceSpecMask, w=terrainAO
  mediump float sparkle;
};

void RE_Direct_Toon(
  const in IncidentLight directLight,
  const in vec3 geometryPosition,
  const in vec3 geometryNormal,
  const in vec3 geometryViewDir,
  const in vec3 geometryClearcoatNormal,
  const in ToonMaterial material,
  inout ReflectedLight reflectedLight
) {
  mediump vec3 gNorm = geometryNormal;
  mediump vec3 lightDir = directLight.direction;
  mediump vec3 lightCol = directLight.color;
  mediump vec3 lambertDiffuse = material.diffuseColor * RECIPROCAL_PI;
  mediump float ndl = dot(gNorm, lightDir);
  mediump float cliffW = material.matParams.x;
  mediump float crevW = material.matParams.y;
  mediump float iceSpecW = material.matParams.z;
  mediump float ao = material.matParams.w;
  mediump float wSnow = max(0.0, 1.0 - cliffW - crevW);

  mediump vec3 toonIrradiance = vec3(0.0);
  mediump float snowLitMask = 0.0;
  if (wSnow > 0.01) {
    snowLitMask = smoothstep(-0.08, 0.18, ndl);
    mediump float snowMidBand = smoothstep(0.32, 0.58, ndl);
    mediump float snowSunlit = 0.84 + 0.16 * saturate(ndl);
    mediump vec3 snowSunTint = mix(vec3(1.06, 1.01, 0.96), vec3(1.00, 1.01, 1.02), uNightProgress);
    mediump vec3 snowShadow = mix(uSkyTopColor * 0.54 + vec3(0.08, 0.15, 0.26), uShadowSnowTint * 0.88, 0.66);
    mediump vec3 snowMidTint = mix(mix(uShadowSnowTint, vec3(0.84, 0.93, 1.0), 0.48), vec3(0.76, 0.88, 0.98), uNightProgress * 0.55);
    mediump vec3 snowLitColor = mix(snowMidTint * 0.86, vec3(snowSunlit) * snowSunTint, snowMidBand);
    toonIrradiance += mix(snowShadow * 0.44, snowLitColor, snowLitMask) * wSnow;
  }
  if (cliffW > 0.01) {
    mediump float rockBand1 = smoothstep(-0.14, 0.02, ndl);
    mediump float rockBand2 = smoothstep(0.30, 0.46, ndl);
    mediump float rockScalar = 0.34 + 0.38 * rockBand1 + 0.28 * rockBand2;
    mediump vec3 rockShadowTint = uSkyTopColor * 0.55 + vec3(0.18, 0.24, 0.32);
    toonIrradiance += mix(rockShadowTint * 0.48, vec3(rockScalar), rockBand1 * 0.65 + rockBand2 * 0.35) * cliffW;
  }
  if (crevW > 0.01) {
    mediump float iceBand1 = smoothstep(-0.12, 0.06, ndl);
    mediump float iceBand2 = smoothstep(0.28, 0.50, ndl);
    mediump vec3 iceLit = mix(vec3(0.50, 0.78, 1.0), vec3(0.95, 0.99, 1.04), iceBand2);
    toonIrradiance += mix(vec3(0.12, 0.26, 0.56), iceLit, iceBand1) * (crevW * smoothstep(0.10, 0.85, ao));
  }
  mediump float multiScatterGain = 1.88 * wSnow + 1.05 * cliffW + 1.38 * crevW;
  mediump float directAo = mix(1.0, ao, 0.42);
  reflectedLight.directDiffuse += toonIrradiance * lightCol * lambertDiffuse * (directAo * multiScatterGain);

  if (wSnow > 0.01) {
    mediump float vDotBack = saturate(dot(geometryViewDir, -(lightDir + gNorm * 0.48)));
    mediump float sssBack = vDotBack * vDotBack * vDotBack;
    mediump float wrapScatter = saturate((ndl + 0.42) * 0.704) * (1.0 - saturate(ndl) * 0.55);
    mediump float crestW = smoothstep(0.92, 1.06, ao);
    mediump float sssGlow = (sssBack * 0.68 + wrapScatter * 0.42)
      * (0.28 + 0.72 * crestW)
      * (1.0 - iceSpecW * 0.72)
      * (1.0 - uBlizzardDim * 0.55);
    mediump vec3 sssTint = mix(vec3(0.95, 0.99, 1.0), vec3(0.68, 0.88, 1.0), uNightProgress * 0.75 + (1.0 - snowLitMask) * 0.35);
    reflectedLight.directDiffuse += lightCol * sssTint * lambertDiffuse * (sssGlow * 0.38 * wSnow);
  }

  if (ndl > 0.0 && (wSnow > 0.01 || iceSpecW > 0.01)) {
    mediump vec3 halfRaw = lightDir + geometryViewDir;
    mediump float halfLen = length(halfRaw);
    mediump vec3 halfVec = halfLen > 1e-4 ? (halfRaw / halfLen) : gNorm;
    mediump float ndh = saturate(dot(gNorm, halfVec));
    mediump float ndh2 = ndh * ndh;
    mediump float ndh4 = ndh2 * ndh2;
    mediump float ndh8 = ndh4 * ndh4;
    mediump float ndh16 = ndh8 * ndh8;
    if (wSnow > 0.01) {
      mediump float rawSpec = min(ndh16 * (0.35 + 0.65 * ndl) * 1.15, 0.45);
      mediump float celSnowSpec = (smoothstep(0.09, 0.25, rawSpec) * 0.20 + rawSpec * 0.24)
        * 0.44 * wSnow * (1.0 - iceSpecW * 0.85) * (1.0 - uBlizzardDim * 0.65);
      mediump vec3 snowSpecTint = mix(vec3(1.0, 0.99, 0.96), vec3(0.78, 0.92, 1.0), uNightProgress);
      reflectedLight.directSpecular += lightCol * snowSpecTint * celSnowSpec;
    }
    if (iceSpecW > 0.01) {
      mediump float ndh32 = ndh16 * ndh16;
      mediump float iceGlint = smoothstep(0.28, 0.48, ndh32) * 0.48 + ndh32 * 0.56;
      reflectedLight.directSpecular += lightCol * vec3(0.84, 0.97, 1.0) * (iceGlint * iceSpecW * 0.76);
    }
  }

  if (material.sparkle > 0.005) {
    mediump vec3 spCol = mix(vec3(1.0, 0.99, 0.96), vec3(0.76, 0.90, 1.0) * 0.72, uNightProgress);
    reflectedLight.directSpecular += lightCol * spCol * (material.sparkle * smoothstep(0.10, 0.38, ndl));
  }
}

void RE_IndirectDiffuse_Toon(
  const in vec3 irradiance,
  const in vec3 geometryPosition,
  const in vec3 geometryNormal,
  const in vec3 geometryViewDir,
  const in vec3 geometryClearcoatNormal,
  const in ToonMaterial material,
  inout ReflectedLight reflectedLight
) {
  mediump vec3 lambertDiffuse = material.diffuseColor * RECIPROCAL_PI;
  mediump float cliffW = material.matParams.x;
  mediump float crevW = material.matParams.y;
  mediump float ao = material.matParams.w;
  mediump float snowFactor = max(0.0, 1.0 - cliffW - crevW);

  mediump vec3 snowSkyTint = mix(vec3(0.62, 0.80, 1.08), uShadowSnowTint * 1.12, 0.45);
  mediump vec3 ambientTint = mix(vec3(1.0), snowSkyTint, 0.72) * snowFactor
    + vec3(1.0) * cliffW
    + vec3(0.32, 0.62, 1.02) * crevW;
  mediump float indirectGain = 1.44 * snowFactor + 1.0 * cliffW + 1.15 * crevW;
  reflectedLight.indirectDiffuse += irradiance * ambientTint * lambertDiffuse * (ao * indirectGain);

  // Lightweight velvet sky-rim sheen on snow & grazing sky mirror on icy patches
  mediump float invNdv = 1.0 - saturate(dot(geometryNormal, geometryViewDir));
  mediump float fresnel = invNdv * invNdv * invNdv;
  mediump float crestMask = smoothstep(0.95, 1.06, ao);
  mediump float rimStrength = (0.13 + 0.16 * crestMask) * snowFactor * (1.0 - uBlizzardDim * 0.60);
  mediump vec3 rimColor = mix(uSkyTopColor, vec3(1.0), 0.52);
  reflectedLight.indirectDiffuse += rimColor * (fresnel * rimStrength * 0.48);
  if (material.matParams.z > 0.01) {
    mediump float pisteIceM = material.matParams.z * (1.0 - crevW);
    mediump float iceFresnel = invNdv * invNdv;
    mediump vec3 iceSkyRefl = mix(vec3(0.45, 0.88, 1.0), uSkyTopColor, 0.45);
    reflectedLight.indirectDiffuse += iceSkyRefl
      * ((iceFresnel * 0.36 + 0.08) * pisteIceM + iceFresnel * 0.24 * material.matParams.z * crevW)
      * (1.0 - uBlizzardDim * 0.45);
  }
}

#define RE_Direct RE_Direct_Toon
#define RE_IndirectDiffuse RE_IndirectDiffuse_Toon`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
#if defined( USE_FOG ) && defined( FOG_EXP2 )
  float terrainFogVis = exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
#else
  float terrainFogVis = 1.0;
#endif
bool detailActive = terrainFogVis > 0.012;

int fragLod = clamp(int(round(vLodLayer)), 0, 4);
vec2 uvL0 = cdlodFragLayerUv(vTerrainWorldPos.xz, fragLod);
mediump vec4 nmSample = texture(uNormalMaskTex, vec3(uvL0, float(fragLod)));
mediump vec4 albSample = texture(uAlbedoTex, vec3(uvL0, float(fragLod)));
mediump vec4 feSample = texture(uFlowElevTex, vec3(uvL0, float(fragLod)));

mediump vec2 nmXZ = nmSample.rg * 2.0 - 1.0;
mediump float nmY = sqrt(max(0.01, 1.0 - dot(nmXZ, nmXZ)));
mediump vec3 worldNorm = normalize(vec3(nmXZ.x, nmY, nmXZ.y));
mediump float terrainNy = clamp(worldNorm.y, 0.0, 1.0);

mediump float pisteW = clamp(nmSample.b, 0.0, 1.0);
mediump float iceW = clamp(nmSample.a, 0.0, 1.0);
mediump float powderW = clamp(albSample.a, 0.0, 1.0);
mediump float relElev = feSample.b * 80.0 - 40.0;
mediump float terrainAO = clamp(0.5 + feSample.a * 0.6, 0.55, 1.1);

mediump vec3 snowCol = albSample.rgb;
mediump vec3 worldPerturb = vec3(0.0);

highp vec2 pWorld = vTerrainWorldPos.xz + uNoiseOriginModXZ;
highp float absYWorld = vTerrainWorldPos.y + uNoiseOriginModY;
highp float viewDist = length(vViewPosition);
mediump vec3 viewDirW = (cameraPosition - vTerrainWorldPos) / max(viewDist, 1e-4);

// 1. Cliff rock & crevasse masks (zero texture reads on groomed piste)
// Aligned with sim ROCK_SLOPE_NORMAL_Y_THRESHOLD (0.74) & SCENERY_SPAWN_SPECS.minNormalY (0.78).
mediump float offPisteRockMask = 1.0 - smoothstep(0.35, 0.65, pisteW);
mediump float rockStartNy = 0.78;
mediump float rockFullNy = 0.70;
mediump float baseCliffRock = 0.0;
if (offPisteRockMask > 0.005) {
  mediump float strataLip = sin(absYWorld * 0.78539816) * 0.015;
  baseCliffRock = (1.0 - smoothstep(rockFullNy, rockStartNy, terrainNy + strataLip)) * offPisteRockMask;
}

mediump float highSnowShift = smoothstep(-0.1, 1.4, relElev) * 0.60;
mediump float crevasseFlankCap = 1.0 - smoothstep(1.2, 4.2, relElev);
mediump float chasmZone = max(1.0 - smoothstep(0.35, 0.78, pisteW), smoothstep(-0.6, -2.4, relElev)) * crevasseFlankCap;
mediump float crevasseRaw = smoothstep(0.02, 0.36, iceW) * chasmZone;
mediump float snowLipBase = smoothstep(0.06 + highSnowShift, 0.38 + highSnowShift, iceW) * chasmZone;
mediump float rockToIceBlend = smoothstep(-0.5, 2.2, relElev) * baseCliffRock;
mediump float fragCrevasseIce = 0.0;
mediump float crevasseDepth = clamp(max(0.0, -relElev) * 0.0416667, 0.0, 1.0);
mediump vec3 crevasseIceAlbedo = vec3(0.0);
mediump float snowCollar = 0.0;

// 2. Vertical fluted glacial crevasse ice walls (biplanar 2-tap uDetailTex, strictly gated)
if (crevasseRaw > 0.005) {
  if (detailActive) {
    mediump float wallW = abs(worldNorm.x) / max(0.001, abs(worldNorm.x) + abs(worldNorm.z));
    mediump vec4 iceXY = texture(uDetailTex, vec2(pWorld.x * 0.09375, absYWorld * 0.015625));
    mediump vec4 iceYZ = texture(uDetailTex, vec2(pWorld.y * 0.09375, absYWorld * 0.015625));
    mediump vec4 iceTex = mix(iceXY, iceYZ, wallW);

    mediump float rimNoise = (iceTex.r - 0.5) * 0.24 + (iceTex.a - 0.5) * 0.10;
    mediump float edgeBand = smoothstep(0.04, 0.24, snowLipBase) * (1.0 - smoothstep(0.68, 0.94, snowLipBase));
    mediump float rimSignal = snowLipBase + rimNoise * edgeBand;
    // Fractured snow-to-ice lip recessed cleanly below flanking snowbank crests
    mediump float highSnowCapKeep = 1.0 - smoothstep(-0.2, 1.4, relElev + (iceTex.r - 0.5) * 0.9);
    mediump float snowLipIce = smoothstep(0.20, 0.48, rimSignal) * highSnowCapKeep;
    mediump float corniceUndercut = snowLipIce * (1.0 - smoothstep(0.42, 0.74, rimSignal));

    mediump float rockInterfingerIce = snowLipIce;
    mediump float highFlankFactor = 0.0;
    if (rockToIceBlend > 0.01) {
      mediump float vertRidge = 1.0 - abs(2.0 * iceTex.r - 1.0);
      mediump float strataLock = sin(absYWorld * 0.78539816 + iceTex.r * 3.0) * 0.5 + 0.5;
      highFlankFactor = smoothstep(-0.2, 2.2, relElev + (vertRidge - 0.5) * 1.1 + (strataLock - 0.5) * 0.8) * rockToIceBlend;
      mediump float fingerField = (vertRidge - 0.5) * 0.14 + (iceTex.a - 0.5) * 0.07 + (strataLock - 0.5) * 0.08;
      mediump float fingerEnv = smoothstep(0.06, 0.24, iceW) * (1.0 - smoothstep(0.76, 0.94, iceW));
      mediump float rockEdgeSignal = iceW + fingerField * fingerEnv - highFlankFactor * 0.95;
      rockInterfingerIce = smoothstep(0.34, 0.60, rockEdgeSignal);
      mediump float collarBand = smoothstep(0.30, 0.44, rockEdgeSignal) * (1.0 - smoothstep(0.48, 0.64, rockEdgeSignal));
      snowCollar = smoothstep(0.44, 0.72, collarBand * smoothstep(0.18, 0.54, terrainNy) * (0.35 + 0.85 * iceTex.r) * rockToIceBlend) * 0.45;
    }

    fragCrevasseIce = mix(snowLipIce, rockInterfingerIce, rockToIceBlend);
    corniceUndercut *= (1.0 - rockToIceBlend);

    if (fragCrevasseIce > 0.01) {
      mediump float fluteRidge = 1.0 - abs(2.0 * iceTex.r - 1.0);
      mediump float fluteHighlight = smoothstep(0.42, 0.88, fluteRidge * 0.62 + iceTex.a * 0.38);
      mediump float creviceMask = smoothstep(0.55, 0.92, 1.0 - fluteRidge);
      mediump float facetStep = smoothstep(0.32, 0.68, iceTex.a);

      mediump vec3 iceRimCol = vec3(0.32, 0.68, 0.93);
      mediump vec3 iceMidCol = vec3(0.055, 0.28, 0.68);
      mediump vec3 iceDeepCol = vec3(0.009, 0.055, 0.26);
      mediump vec3 iceAbyssCol = vec3(0.003, 0.012, 0.055);
      mediump vec3 depthCol = mix(iceRimCol, iceMidCol, smoothstep(0.0, 0.28, crevasseDepth));
      depthCol = mix(depthCol, iceDeepCol, smoothstep(0.28, 0.62, crevasseDepth));
      depthCol = mix(depthCol, iceAbyssCol, smoothstep(0.62, 1.0, crevasseDepth));

      depthCol *= (0.72 + 0.42 * facetStep);
      depthCol = mix(depthCol, vec3(0.55, 0.86, 1.0), fluteHighlight * 0.58 * (1.0 - crevasseDepth * 0.82));
      depthCol = mix(depthCol, iceDeepCol * 0.45, creviceMask * 0.75);
      depthCol = mix(depthCol, vec3(0.012, 0.065, 0.22), corniceUndercut * 0.62);
      mediump float upperLedgeSnow = smoothstep(0.46, 0.76, terrainNy)
        * (1.0 - smoothstep(0.15, 0.50, crevasseDepth))
        * (1.0 - corniceUndercut)
        * smoothstep(0.32, 0.72, iceTex.a);
      crevasseIceAlbedo = mix(depthCol, vec3(0.84, 0.94, 1.0), upperLedgeSnow * 0.55);
      crevasseIceAlbedo = mix(crevasseIceAlbedo, crevasseIceAlbedo * vec3(0.56, 0.70, 0.88), highFlankFactor * 0.58);
      mediump float thinIceEdge = (1.0 - smoothstep(0.44, 0.78, iceW)) * rockToIceBlend;
      crevasseIceAlbedo = mix(crevasseIceAlbedo, crevasseIceAlbedo * vec3(0.46, 0.64, 0.86), thinIceEdge * 0.45);
      mediump float highIceCrust = smoothstep(0.48, 0.80, iceTex.a) * smoothstep(0.28, 0.66, terrainNy) * highFlankFactor;
      crevasseIceAlbedo = mix(crevasseIceAlbedo, vec3(0.84, 0.94, 1.0), highIceCrust * 0.55);

      mediump vec2 iGrad = (iceTex.gb * 2.0 - 1.0);
      mediump vec3 iceWallGrad = vec3((1.0 - wallW) * iGrad.x, iGrad.y * 0.35, wallW * iGrad.x);
      iceWallGrad -= worldNorm * dot(iceWallGrad, worldNorm);
      mediump float iceDistFade = 1.0 - smoothstep(90.0, 260.0, viewDist);
      worldPerturb -= iceWallGrad * (fragCrevasseIce * 0.62 * iceDistFade);
    }
  } else {
    fragCrevasseIce = snowLipBase;
    crevasseIceAlbedo = mix(vec3(0.20, 0.54, 0.86), vec3(0.01, 0.06, 0.24), crevasseDepth);
  }
}

mediump float snowLipRockSuppress = 1.0 - smoothstep(0.02, 0.20, max(fragCrevasseIce, snowLipBase));
mediump float fragCliffRock = baseCliffRock * mix(snowLipRockSuppress, 1.0 - fragCrevasseIce, rockToIceBlend);
if (snowCollar > 0.005) {
  mediump float collarKeep = 1.0 - snowCollar;
  fragCliffRock *= collarKeep;
  fragCrevasseIce *= collarKeep;
}

// 3. Stratified alpine granite cliffs (biplanar 2-tap uDetailTex, strictly gated)
mediump vec3 rockAlbedo = mix(uCliffColor, uCliffColor * vec3(0.86, 0.96, 1.12), 0.35);
if (fragCliffRock > 0.01 && detailActive) {
  mediump float wallW = abs(worldNorm.x) / max(0.001, abs(worldNorm.x) + abs(worldNorm.z));
  mediump vec4 rockXY = texture(uDetailTex, vec2(pWorld.x * 0.03125, absYWorld * 0.0625));
  mediump vec4 rockYZ = texture(uDetailTex, vec2(pWorld.y * 0.03125, absYWorld * 0.0625));
  mediump vec4 rockTex = mix(rockXY, rockYZ, wallW);

  highp float strataPhase = absYWorld * 0.78539816 + rockTex.r * 2.8;
  mediump float strataWave = sin(strataPhase);
  mediump float chasmRockDark = 1.0 - clamp(max(0.0, -relElev - 4.0) * 0.0277778, 0.0, 0.35);
  mediump float strataLedge = smoothstep(-0.35, 0.55, strataWave) * 0.19 - 0.08;
  mediump float crevice = smoothstep(0.62, 0.94, rockTex.a) * 0.18;
  mediump float blockShade = (rockTex.r - 0.5) * 0.24;
  rockAlbedo *= clamp(1.0 + strataLedge + blockShade - crevice, 0.66, 1.20) * chasmRockDark;
  mediump float ledgeDust = smoothstep(0.48, 0.84, strataWave) * smoothstep(0.55, 0.84, terrainNy) * 0.38;
  rockAlbedo = mix(rockAlbedo, vec3(0.92, 0.96, 1.0), ledgeDust * (1.0 - fragCliffRock * 0.35));
  if (crevasseRaw > 0.01) {
    mediump float frostAmt = smoothstep(0.04, 0.46, iceW) * rockToIceBlend * 0.70;
    rockAlbedo = mix(rockAlbedo, rockAlbedo * vec3(0.74, 0.87, 1.08), frostAmt);
  }

  mediump vec2 rGrad = (rockTex.gb * 2.0 - 1.0);
  mediump vec3 rockWallGrad = vec3((1.0 - wallW) * rGrad.x, rGrad.y + cos(strataPhase) * 0.28, wallW * rGrad.x);
  rockWallGrad -= worldNorm * dot(rockWallGrad, worldNorm);
  mediump float rockDistFade = 1.0 - smoothstep(80.0, 240.0, viewDist);
  worldPerturb -= rockWallGrad * (fragCliffRock * 0.44 * rockDistFade);
}

// 4. Storybook snow surface (piste vs off-piste separation, corduroy, off-piste drifts/contours, glacial ice, sparkle)
mediump float snowMask = max(0.0, 1.0 - fragCliffRock - fragCrevasseIce);
mediump float pisteIceW = iceW * (1.0 - fragCrevasseIce) * (1.0 - smoothstep(0.02, 0.20, crevasseRaw));
mediump float snowSlopeFade = smoothstep(0.66, 0.82, terrainNy);
mediump vec3 snowTroughTint = mix(uShadowSnowTint, vec3(0.74, 0.88, 1.0), 0.35);

// Luminous ivory groomed piste vs cool pastel ice-blue off-piste snowbanks
mediump float bankCoolMix = (1.0 - smoothstep(0.22, 0.82, pisteW)) * (1.0 - pisteIceW) * snowMask;
mediump vec3 bankPastelTint = mix(mix(uShadowSnowTint, vec3(0.84, 0.93, 1.0), 0.52), uShadowSnowTint, uNightProgress * 0.45);
snowCol = mix(snowCol, snowCol * bankPastelTint, bankCoolMix * 0.24);
if (snowCollar > 0.005) {
  snowCol = mix(snowCol, mix(snowCol, vec3(0.95, 0.98, 1.0), 0.35), snowCollar);
}

mediump float snowSpecMod = 1.0;

// 4A. Lean dual-harmonic 32m flow-aligned groomed corduroy on piste (0 uDetailTex reads, 0 dFdx/dFdy)
mediump float corduroyFade = (1.0 - smoothstep(24.0, 72.0, viewDist))
  * smoothstep(0.2, 0.65, pisteW)
  * (1.0 - pisteIceW)
  * (1.0 - smoothstep(0.55, 0.85, powderW))
  * snowMask
  * snowSlopeFade;
if (detailActive && corduroyFade > 0.005) {
  mediump vec2 flowRaw = feSample.rg * 2.0 - 1.0;
  mediump float flowLen = length(flowRaw);
  mediump vec2 flowDir = flowLen > 1e-4 ? (flowRaw / flowLen) : vec2(0.0, -1.0);
  mediump vec2 flowRight = vec2(-flowDir.y, flowDir.x);
  vec2 cellU = fract(pWorld * 0.03125); // 32m cell divides 128m rebase & 1024m wrap cleanly
  mediump vec2 cs = cellU * cellU * (3.0 - 2.0 * cellU);
  mediump float w00 = (1.0 - cs.x) * (1.0 - cs.y);
  mediump float w10 = cs.x * (1.0 - cs.y);
  mediump float w01 = (1.0 - cs.x) * cs.y;
  mediump float w11 = cs.x * cs.y;
  highp float ph00 = dot(cellU * 32.0, flowRight) * 11.78097245; // 60*2pi/32 (~0.53m grooves)
  highp float dPhX = -376.9911184 * flowRight.x;
  highp float dPhY = -376.9911184 * flowRight.y;
  mediump float s00 = sin(ph00);
  mediump float c00 = cos(ph00);
  mediump float sDX = sin(dPhX);
  mediump float cDX = cos(dPhX);
  mediump float sDY = sin(dPhY);
  mediump float cDY = cos(dPhY);
  mediump float s10 = s00 * cDX + c00 * sDX;
  mediump float c10 = c00 * cDX - s00 * sDX;
  mediump float s01 = s00 * cDY + c00 * sDY;
  mediump float c01 = c00 * cDY - s00 * sDY;
  mediump float s11 = s10 * cDY + c10 * sDY;
  mediump float c11 = c10 * cDY - s10 * sDY;
  mediump float invRms = inversesqrt(max(1e-4, w00 * w00 + w10 * w10 + w01 * w01 + w11 * w11));
  mediump float rawS = w00 * s00 + w10 * s10 + w01 * s01 + w11 * s11;
  mediump float rawC = w00 * c00 + w10 * c10 + w01 * c01 + w11 * c11;
  mediump float cordVal = rawS * invRms;
  mediump float cordCos = rawC * invRms;
  mediump float approxPixStep = viewDist * 0.0022;
  mediump float cordAA = clamp(1.0 - approxPixStep * 4.12, 0.0, 1.0);
  mediump float cordAA2 = clamp(1.0 - approxPixStep * 8.25, 0.0, 1.0);
  if (cordAA2 > 0.005) {
    mediump float s2 = 2.0 * rawS * rawC;
    mediump float c2 = rawC * rawC - rawS * rawS;
    mediump float cordSin2 = (s2 * 0.85252452 - c2 * 0.52268723) * invRms;
    mediump float cordCos2 = (c2 * 0.85252452 + s2 * 0.52268723) * invRms;
    cordVal += 0.24 * cordSin2 * cordAA2;
    cordCos += 0.48 * cordCos2 * cordAA2;
  }
  mediump float cordAmt = corduroyFade * cordAA * 0.88;
  snowCol = mix(snowCol, snowCol * snowTroughTint, saturate(-cordVal) * 0.060 * cordAmt);
  snowCol *= (1.0 + saturate(cordVal) * 0.018 * cordAmt);
  worldPerturb += vec3(flowRight.x, 0.0, flowRight.y) * (cordCos * 0.094 * cordAmt);
  snowSpecMod = clamp(1.0 + 0.26 * saturate(cordVal) * cordAmt - 0.34 * saturate(-cordVal) * cordAmt, 0.56, 1.30);
}

// 4B. Off-piste wind-sculpted drifts, berm, sastrugi (incl. powder runs!) & flowing wind contours
mediump float snowRelief = 0.0;
mediump float bermBand = smoothstep(0.08, 0.40, pisteW) * (1.0 - smoothstep(0.58, 0.92, pisteW));
mediump float offPisteSnow = (1.0 - smoothstep(0.22, 0.84, pisteW)) * (1.0 - pisteIceW) * snowMask * snowSlopeFade;
mediump float sastrugiZone = max(max(offPisteSnow, powderW * 0.72 * (1.0 - pisteIceW) * snowMask * snowSlopeFade), bermBand * 0.85 * (1.0 - pisteIceW) * snowMask * snowSlopeFade);
mediump float driftVal = 0.5;
if (detailActive && (offPisteSnow > 0.01 || bermBand > 0.01) && viewDist < 220.0) {
  mediump vec4 drift = texture(uDetailTex, pWorld * 0.015625);
  driftVal = drift.r;
  if (offPisteSnow > 0.01) {
    mediump float dH = (drift.r - 0.5) * 2.0;
    mediump float mFade = (1.0 - smoothstep(110.0, 220.0, viewDist)) * offPisteSnow;
    snowCol = mix(snowCol, snowCol * snowTroughTint, saturate(-dH) * 0.18 * mFade);
    snowCol = mix(snowCol, vec3(1.0), saturate(dH) * 0.09 * mFade);
    worldPerturb.xz -= (drift.gb * 2.0 - 1.0) * (0.24 * mFade);
    snowRelief += dH * 0.45 * mFade;

    mediump float wcDist = smoothstep(5.0, 14.0, viewDist) * (1.0 - smoothstep(55.0, 115.0, viewDist));
    if (wcDist > 0.01) {
      highp float psi = drift.r * 2.6 + pWorld.y * 0.0625 - pWorld.x * 0.03125;
      mediump float aaW = 0.028 + viewDist * 0.0012;
      mediump float dLine1 = abs(fract(psi) - 0.5);
      mediump float dLine2 = abs(fract(psi + 0.11) - 0.5);
      mediump float rib1 = 1.0 - smoothstep(aaW * 0.35, aaW * 1.35, dLine1);
      mediump float rib2 = (1.0 - smoothstep(aaW * 0.25, aaW * 1.10, dLine2)) * 0.58;
      mediump float ribbon = clamp(rib1 + rib2, 0.0, 1.0) * smoothstep(0.32, 0.72, drift.r);
      mediump vec3 wcCol = mix(
        mix(uShadowSnowTint, uSkyTopColor, 0.38),
        mix(uShadowSnowTint * 0.75, uSkyTopColor, 0.45),
        uNightProgress
      );
      snowCol = mix(snowCol, wcCol, ribbon * wcDist * offPisteSnow * 0.30);
    }
  }
  if (bermBand > 0.01) {
    mediump float bermFade = (1.0 - smoothstep(45.0, 135.0, viewDist)) * (1.0 - pisteIceW) * snowMask;
    mediump float bermPillow = (driftVal - 0.35) * bermBand * bermFade;
    snowCol = mix(snowCol, vec3(0.99, 0.995, 1.0), saturate(bermPillow) * 0.18);
    snowRelief += bermPillow * 0.35;
  }
}
if (detailActive && sastrugiZone > 0.01 && viewDist < 120.0) {
  mediump vec4 sast = texture(uDetailTex, vec2(
    pWorld.x * 0.03125 + pWorld.y * 0.015625,
    -pWorld.x * 0.046875 + pWorld.y * 0.09375
  ));
  mediump float sFade = (1.0 - smoothstep(38.0, 120.0, viewDist)) * sastrugiZone;
  mediump float sVal = (sast.a * 0.52 + sast.r * 0.48) - 0.50;
  snowCol = mix(snowCol, snowCol * snowTroughTint, saturate(-sVal) * 0.12 * sFade);
  snowCol *= (1.0 + max(0.0, sVal) * 0.042 * sFade);
  mediump vec2 sg = sast.gb * 2.0 - 1.0;
  // Transform gradient through skewed wind-frame Jacobian so sastrugi ridges catch directional light like v15
  mediump vec2 sgWorld = vec2(sg.x * 0.55 - sg.y * 0.75, sg.x * 0.28 + sg.y * 1.15);
  worldPerturb.xz -= sgWorld * (0.26 * sFade);
  snowRelief += sVal * 0.40 * sFade;
}
if (snowRelief != 0.0) {
  snowCol *= (1.0 + clamp(snowRelief, -0.5, 1.0) * 0.045);
  snowSpecMod = clamp(snowSpecMod + clamp(snowRelief, -1.0, 1.0) * 0.32, 0.35, 1.58);
}

// 4C. Glossy glacial ice patches on piste (1-tap uDetailTex, strictly gated)
if (detailActive && pisteIceW > 0.01 && snowMask > 0.01) {
  mediump vec4 icePatch = texture(uDetailTex, pWorld * 0.0625);
  mediump float iceVeins = smoothstep(0.45, 0.78, icePatch.a);
  snowCol = mix(snowCol, mix(snowCol, vec3(0.42, 0.86, 0.96), 0.26), pisteIceW * snowMask);
  snowCol = mix(snowCol, vec3(0.24, 0.68, 0.88), (1.0 - iceVeins) * 0.09 * pisteIceW * snowMask);
  snowCol *= (0.94 + 0.12 * iceVeins * pisteIceW * snowMask);
  mediump float iceNFade = 1.0 - smoothstep(35.0, 90.0, viewDist);
  worldPerturb.xz -= (icePatch.gb * 2.0 - 1.0) * (0.18 * pisteIceW * snowMask * iceNFade);
}

// 4D. 3-band distance-gated diamond-dust snow sparkle (matches v15 foreground pinpoints & 88m reach)
mediump float sparkleAmt = 0.0;
if (detailActive && snowMask > 0.01 && viewDist < 88.0 && uBlizzardDim < 0.65) {
  mediump vec3 sunHalfW = normalize(viewDirW + vec3(0.699, 0.590, -0.393));
  mediump vec3 glintDir = normalize(mix(sunHalfW, viewDirW, 0.18));
  mediump float spEnv = (1.0 - smoothstep(42.0, 88.0, viewDist))
    * (1.0 - smoothstep(0.25, 0.65, uBlizzardDim))
    * snowMask
    * mix(1.0, 1.38, powderW);

  mediump float spSum = 0.0;
  mediump float fade1 = 1.0 - smoothstep(12.0, 22.0, viewDist);
  if (fade1 > 0.005) {
    spSum += snowSparkleLayer(pWorld * 8.0, vec2(0.0), glintDir, 0.48) * fade1;
  }
  mediump float fade2 = smoothstep(5.0, 12.0, viewDist) * (1.0 - smoothstep(28.0, 56.0, viewDist));
  if (fade2 > 0.005) {
    spSum += snowSparkleLayer(pWorld * 4.0, vec2(37.0, 71.0), glintDir, 0.52) * (fade2 * 0.92);
  }
  mediump float fade3 = smoothstep(22.0, 32.0, viewDist) * (1.0 - smoothstep(46.0, 88.0, viewDist));
  if (fade3 > 0.005) {
    spSum += snowSparkleLayer(pWorld * 2.0, vec2(113.0, 53.0), glintDir, 0.50) * (fade3 * 0.85);
  }
  sparkleAmt = spSum * spEnv * 1.00;
}

// Final albedo & packed surface params
mediump float nonSnowW = fragCliffRock + fragCrevasseIce;
if (nonSnowW > 1.0) {
  mediump float invNonSnow = 1.0 / nonSnowW;
  fragCliffRock *= invNonSnow;
  fragCrevasseIce *= invNonSnow;
  nonSnowW = 1.0;
}
mediump float wSnowFinal = 1.0 - nonSnowW;
diffuseColor.rgb = snowCol * wSnowFinal + rockAlbedo * fragCliffRock + crevasseIceAlbedo * fragCrevasseIce;
mediump float throatVis = 1.0 - smoothstep(0.14, 0.84, crevasseDepth);
mediump float finalAO = mix(terrainAO, terrainAO * mix(0.06, 1.0, throatVis), fragCrevasseIce);
mediump float iceSpecMask = max(pisteIceW * wSnowFinal, fragCrevasseIce * throatVis * 0.80) * (1.0 - uBlizzardDim * 0.5);
mediump vec3 finalWorldNorm = detailActive ? normalize(worldNorm + worldPerturb) : worldNorm;`,
        )
        .replace(
          '#include <normal_fragment_begin>',
          `#include <normal_fragment_begin>
normal = normalize((viewMatrix * vec4(finalWorldNorm, 0.0)).xyz) * faceDirection;`,
        )
        .replace(
          '#include <lights_toon_fragment>',
          `ToonMaterial material;
material.diffuseColor = diffuseColor.rgb;
material.matParams = vec4(fragCliffRock, fragCrevasseIce, iceSpecMask, finalAO);
material.sparkle = sparkleAmt;`,
        )
        .replace(
          '#include <opaque_fragment>',
          `mediump vec3 snowEx = max(outgoingLight - vec3(0.82), vec3(0.0));
outgoingLight = min(outgoingLight, vec3(0.82)) + (0.18 * snowEx) / (snowEx + vec3(0.18));
reflectedLight.directSpecular *= mix(1.0, snowSpecMod, wSnowFinal * (1.0 - pisteIceW));
outgoingLight += reflectedLight.directSpecular;
outgoingLight *= mix(vec3(1.0), uBiomeTint, 0.25) * (1.0 - uBlizzardDim * 0.35);
#include <opaque_fragment>`,
        );
    };
    mat.customProgramCacheKey = () => 'terrain-cdlod-snow-toon-v16';
  };

  const terrainMaterial = new THREE.MeshToonMaterial({
    color: 0xffffff,
    vertexColors: false,
    gradientMap,
  });
  terrainMaterial.name = 'SharedTerrainClipmapToonMaterial';
  terrainMaterial.userData.trackedTextures = [terrainDetailTex];
  patchTerrainCdlodToon(terrainMaterial);
  gfx.markAsCache(terrainMaterial, 'SharedTerrainClipmapToonMaterial');

  const propToonMaterial = new THREE.MeshToonMaterial({
    color: 0xffffff,
    vertexColors: true,
    gradientMap,
  });
  propToonMaterial.name = 'SharedPropToonMaterial';
  applyToonTint(propToonMaterial);
  gfx.markAsCache(propToonMaterial, 'SharedPropToonMaterial');

  // Unlit warm glow material for Delivery Zone beacons & golden accents that pierce blizzard fog.
  const beaconGlowMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    vertexColors: true,
    fog: false,
  });
  beaconGlowMaterial.name = 'SharedBeaconGlowMaterial';
  gfx.markAsCache(beaconGlowMaterial, 'SharedBeaconGlowMaterial');

  const chimneySmoke = createChimneySmokeAssets(gfx, sharedUniforms);

  return {
    gradientMap,
    terrainDetailTex,
    sharedUniforms,
    clipmapUniforms,
    terrainMaterial,
    propToonMaterial,
    beaconGlowMaterial,
    cabinSmokeTexture: chimneySmoke.smokeTexture,
    cabinSmokeMaterial: chimneySmoke.smokeMaterial,
  };
}
