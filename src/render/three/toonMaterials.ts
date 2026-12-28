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
export const TERRAIN_NOISE_LUT_SIZE = 64;

/**
 * Exact CPU mirror of the legacy period-64 GLSL `terrainHash21(cell)` hash used to
 * pre-bake the 64×64 RGBA8 corner-hash LUT texture once at startup.
 */
export function terrainHash21Cpu(cx: number, cy: number): number {
  const mx = ((cx % TERRAIN_NOISE_LUT_SIZE) + TERRAIN_NOISE_LUT_SIZE) % TERRAIN_NOISE_LUT_SIZE;
  const my = ((cy % TERRAIN_NOISE_LUT_SIZE) + TERRAIN_NOISE_LUT_SIZE) % TERRAIN_NOISE_LUT_SIZE;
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

function createTerrainNoiseLutTexture(gfx: GraphicsUtils): THREE.DataTexture {
  const size = TERRAIN_NOISE_LUT_SIZE;
  const mask = size - 1;
  const base = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      base[y * size + x] = Math.round(terrainHash21Cpu(x, y) * 255);
    }
  }

  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const yNext = (y + 1) & mask;
    for (let x = 0; x < size; x++) {
      const xNext = (x + 1) & mask;
      const outIdx = (y * size + x) * 4;
      data[outIdx] = base[y * size + x]!;
      data[outIdx + 1] = base[y * size + xNext]!;
      data[outIdx + 2] = base[yNext * size + x]!;
      data[outIdx + 3] = base[yNext * size + xNext]!;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.name = 'TerrainNoiseLut64x64';
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  gfx.markAsCache(tex, 'TerrainNoiseLut64x64');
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
  readonly terrainNoiseLutTex: THREE.DataTexture;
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
    materials.terrainNoiseLutTex,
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
 * `terrainMaterial` (`terrain-cdlod-snow-toon-v15`) combines:
 * - Instanced CDLOD vertex displacement via `texelFetch(uHeightTex, ...)` (`R32F`, `NearestFilter`)
 *   with exact Strugar geomorphing (`ivec2(round(aPatchTex.xy))`, `int(round(aPatchTex.z))`, `distXZ`)
 * - Vertex normal reconstruction from `uNormalMaskTex` BEFORE `<defaultnormal_vertex>` so
 *   shadow `shadowNormalBias` uses true terrain normals rather than flat `(0, 1, 0)`
 * - Fragment morph-band seam blending (`vMorph > 0.001 && fragLod < 4`) across `uNormalMaskTex`,
 *   `uAlbedoTex` (`SRGBColorSpace`), and `uFlowElevTex`
 * - High-craft storybook folk-tale cel snow shading: soft-knee 3-band cerulean/pastel-blue/ivory cel
 *   terminators, slope-faded planar snow patterns (`snowSlopeFade`) keeping steep snow walls smooth,
 *   crisp cel-ribbon specular on wind-glazed crusts and corduroy crests, clean graphic ivory piste vs
 *   pastel-blue snowbanks, flowing calligraphic wind contour strokes, flat gouache paper-tooth
 *   micro-texture, sparse diamond-star crystal sparkle, glacier ice depth parallax,
 *   rebase-invariant triplanar stratified alpine granite cliffs (`triRockGrad`), and
 *   vertical-fluted glacial blue-ice crevasse walls (`fragCrevasseIce`) with abyssal light extinction.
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

  const terrainNoiseLutTex = createTerrainNoiseLutTexture(gfx);
  const terrainNoiseLutUniform = { value: terrainNoiseLutTex };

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
      shader.uniforms.uNoiseLutTex = terrainNoiseLutUniform;
      shader.uniforms.uFocusLocalXZ = clipmapUniforms.uFocusLocalXZ;
      shader.uniforms.uLayerOriginModXZ = clipmapUniforms.uLayerOriginModXZ;
      shader.uniforms.uLayerInvSpan = clipmapUniforms.uLayerInvSpan;
      shader.uniforms.uMorphEnds = clipmapUniforms.uMorphEnds;

      shader.vertexShader = shader.vertexShader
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
uniform mediump sampler2D uNoiseLutTex;
uniform vec2 uLayerOriginModXZ[5];
uniform float uLayerInvSpan[5];
varying vec3 vTerrainWorldPos;
varying vec3 vTerrainWorldNormal;
varying float vMorph;
varying float vLodLayer;

vec2 cdlodFragLayerUv(vec2 localXZ, int layerIdx) {
  return (localXZ + uLayerOriginModXZ[layerIdx]) * uLayerInvSpan[layerIdx] + vec2(0.5 / 256.0);
}

// Period-256 lattice hash for diamond-dust crystal sparkle (2, 4, 8 cycles/m divide 1024m * freq cleanly into 256).
mediump vec3 terrainHash23Wide(vec2 cell) {
  vec2 p = mod(cell, 256.0);
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yzz) * p3.zyx);
}

// Period-64 scalar smooth value noise returning [0..1] via pre-baked 64x64 RGBA8 corner-hash LUT.
mediump float terrainNoiseVal(vec2 uv) {
  vec2 i = floor(uv);
  mediump vec2 f = uv - i;
  mediump vec2 u = f * f * (3.0 - 2.0 * f);
  mediump vec4 h = texelFetch(uNoiseLutTex, ivec2(i) & 63, 0);
  mediump float k0 = h.x;
  mediump float k1 = h.y - h.x;
  mediump float k2 = h.z - h.x;
  mediump float k3 = h.x - h.y - h.z + h.w;
  return k0 + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
}

// Period-64 smooth value noise returning vec3(value [0..1], dVal/du, dVal/dv) via 64x64 LUT.
mediump vec3 terrainNoiseGrad(vec2 uv) {
  vec2 i = floor(uv);
  mediump vec2 f = uv - i;
  mediump vec2 u = f * f * (3.0 - 2.0 * f);
  mediump vec2 du = 6.0 * f * (1.0 - f);
  mediump vec4 h = texelFetch(uNoiseLutTex, ivec2(i) & 63, 0);
  mediump float k0 = h.x;
  mediump float k1 = h.y - h.x;
  mediump float k2 = h.z - h.x;
  mediump float k3 = h.x - h.y - h.z + h.w;
  mediump float val = k0 + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
  mediump vec2 grad = du * vec2(k1 + k3 * u.y, k2 + k3 * u.x);
  return vec3(val, grad);
}`,
        )
        .replace('#include <shadowmap_pars_fragment>', FAST_PCF_2X2_SHADOW_PARS_FRAGMENT)
        .replace(
          '#include <lights_toon_pars_fragment>',
          `varying vec3 vViewPosition;
struct ToonMaterial {
  mediump vec3 diffuseColor;
  mediump float cliffRock;
  mediump float iceWeight;
  mediump float crevasseIce;
  mediump float crevasseDepth;
  mediump float pisteWeight;
  mediump float powderWeight;
  mediump float snowRelief;
  mediump float snowSpec;
  mediump float snowRoughness;
  mediump float terrainAO;
  highp float viewDist;
  mediump float fogVis;
  highp vec2 pWorld;
  mediump vec3 worldNormal;
  mediump vec3 macroWorldNormal;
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
  mediump vec3 gView = geometryViewDir;
  mediump vec3 lightDir = directLight.direction;
  mediump vec3 lightCol = directLight.color;
  mediump vec3 lambertDiffuse = material.diffuseColor * RECIPROCAL_PI;
  mediump float ndl = dot(gNorm, lightDir);

  // Soft-knee 3-band storybook folk-tale cel snow shading:
  // cerulean shadow -> crisp pastel ice-blue midtone -> radiant warm-ivory sunlit plane
  mediump float wSnow = max(0.0, 1.0 - material.cliffRock - material.crevasseIce);
  mediump float snowLitMask = 0.0;
  mediump vec3 snowIrradiance = vec3(0.0);
  if (wSnow > 0.01) {
    snowLitMask = smoothstep(-0.08, 0.18, ndl);
    mediump float snowMidBand = smoothstep(0.32, 0.58, ndl);
    mediump float snowSunlit = 0.84 + 0.16 * saturate(ndl);
    mediump vec3 snowSunTint = mix(vec3(1.06, 1.01, 0.96), vec3(1.00, 1.01, 1.02), uNightProgress);
    mediump float reliefLift = 1.0 + material.snowRelief * 0.045 * snowLitMask;
    mediump vec3 snowShadow = mix(uSkyTopColor * 0.54 + vec3(0.08, 0.15, 0.26), uShadowSnowTint * 0.88, 0.66);
    mediump vec3 snowMidTint = mix(mix(uShadowSnowTint, vec3(0.84, 0.93, 1.0), 0.48), vec3(0.76, 0.88, 0.98), uNightProgress * 0.55);
    mediump vec3 snowLitColor = mix(snowMidTint * 0.86, vec3(snowSunlit) * snowSunTint * reliefLift, snowMidBand);
    snowIrradiance = mix(snowShadow * 0.44, snowLitColor, snowLitMask);
  }

  // Crisp stylized 3-band soft-knee toon shading on alpine-tinted granite cliffs
  mediump vec3 rockToon = vec3(0.0);
  if (material.cliffRock > 0.01) {
    mediump float rockBand1 = smoothstep(-0.14, 0.02, ndl);
    mediump float rockBand2 = smoothstep(0.30, 0.46, ndl);
    mediump float rockScalar = 0.34 + 0.38 * rockBand1 + 0.28 * rockBand2;
    mediump vec3 rockShadowTint = uSkyTopColor * 0.55 + vec3(0.18, 0.24, 0.32);
    rockToon = mix(rockShadowTint * 0.48, vec3(rockScalar), rockBand1 * 0.65 + rockBand2 * 0.35);
  }

  mediump vec3 toonIrradiance = snowIrradiance * wSnow + rockToon * material.cliffRock;
  mediump float multiScatterGain = 1.88 * wSnow + 1.05 * material.cliffRock;
  mediump float throatSunVis = 1.0 - smoothstep(0.18, 0.78, material.crevasseDepth);
  if (material.crevasseIce > 0.01) {
    mediump float iceBand1 = smoothstep(-0.12, 0.06, ndl);
    mediump float iceBand2 = smoothstep(0.28, 0.50, ndl);
    mediump vec3 iceShadow = vec3(0.12, 0.26, 0.56);
    mediump vec3 iceMid = vec3(0.50, 0.78, 1.0);
    mediump vec3 iceSun = vec3(0.95, 0.99, 1.04);
    mediump vec3 iceLit = mix(iceMid, iceSun, iceBand2);
    mediump vec3 crevasseIceToon = mix(iceShadow, iceLit, iceBand1) * throatSunVis;
    toonIrradiance += crevasseIceToon * material.crevasseIce;
    multiScatterGain += 1.38 * material.crevasseIce;
  }
  mediump float directAo = mix(1.0, material.terrainAO, 0.42);
  reflectedLight.directDiffuse += toonIrradiance * lightCol * lambertDiffuse * (directAo * multiScatterGain);

  // 3D subsurface scattering (SSS) glow on sunlit crests, moguls, and fresh powder banks
  mediump float snowFactor = wSnow;
  if (snowFactor > 0.01 && material.fogVis > 0.02) {
    mediump vec3 sssHalfRaw = lightDir + gNorm * 0.48;
    mediump float sssHalfLen = length(sssHalfRaw);
    mediump vec3 sssHalf = sssHalfLen > 1e-4 ? (sssHalfRaw / sssHalfLen) : gNorm;
    mediump float vDotSss = saturate(dot(gView, -sssHalf));
    mediump float sssBack = vDotSss * vDotSss * vDotSss;
    mediump float wrapScatter = saturate((ndl + 0.42) / 1.42) * (1.0 - saturate(ndl) * 0.55);
    mediump float crestWeight = smoothstep(0.92, 1.06, material.terrainAO);
    mediump float powderBoost = 0.65 + 0.55 * material.powderWeight + 0.35 * max(0.0, material.snowRelief);
    mediump float sssGlow = (sssBack * 0.58 + wrapScatter * 0.42)
      * (0.28 + 0.72 * crestWeight)
      * powderBoost
      * snowFactor
      * (1.0 - material.iceWeight * 0.72)
      * (1.0 - uBlizzardDim * 0.55);
    mediump vec3 sssTint = mix(vec3(0.95, 0.99, 1.0), vec3(0.68, 0.88, 1.0), uNightProgress * 0.75 + (1.0 - snowLitMask) * 0.35);
    reflectedLight.directDiffuse += lightCol * sssTint * lambertDiffuse * (sssGlow * 0.36);
  }

  // Shared half-vector & N·H reused across snow, ice, crevasse, and sparkle lobes
  mediump vec3 halfVec = gNorm;
  mediump float ndh = 0.0;
  if (ndl > 0.0 && material.fogVis > 0.02) {
    mediump vec3 halfRaw = lightDir + gView;
    mediump float halfLen = length(halfRaw);
    halfVec = halfLen > 1e-4 ? (halfRaw / halfLen) : gNorm;
    ndh = saturate(dot(gNorm, halfVec));
  }

  // Roughness-mapped cel-ribbon crystalline snow specular (wind-glazed crust + corduroy crests, zero pow(0, y))
  if (snowFactor > 0.01 && ndl > 0.0 && material.snowSpec > 0.01 && material.fogVis > 0.02) {
    mediump float sVdh = saturate(dot(gView, halfVec));
    mediump float rSnow = clamp(material.snowRoughness, 0.24, 0.86);
    mediump float aSnow = rSnow * rSnow;
    mediump float aSnow2 = aSnow * aSnow;
    mediump float dDenom = ndh * ndh * (aSnow2 - 1.0) + 1.0;
    mediump float dGgxSnow = aSnow2 / max(1e-4, dDenom * dDenom);
    mediump float invVdh = 1.0 - sVdh;
    mediump float invVdh2 = invVdh * invVdh;
    mediump float fSnow = 0.18 + 0.82 * (invVdh2 * invVdh2 * invVdh);
    mediump float rawSnowSpec = min(dGgxSnow * fSnow * (0.35 + 0.65 * ndl), 0.45);
    mediump float celSnowSpec = (smoothstep(0.09, 0.25, rawSnowSpec) * 0.20 + rawSnowSpec * 0.24)
      * material.snowSpec
      * snowFactor
      * (1.0 - material.iceWeight * 0.85)
      * (1.0 - uBlizzardDim * 0.65);
    mediump vec3 snowSpecTint = mix(vec3(1.0, 0.99, 0.96), vec3(0.78, 0.92, 1.0), uNightProgress);
    reflectedLight.directSpecular += lightCol * snowSpecTint * celSnowSpec;
  }

  // Glossy cel-stepped specular glacial ice patches (crisp graphic sheen + pinpoint glacier glint)
  if (material.iceWeight > 0.01 && ndl > 0.0 && material.fogVis > 0.02) {
    mediump float ndh2 = ndh * ndh;
    mediump float ndh4 = ndh2 * ndh2;
    mediump float ndh8 = ndh4 * ndh4;
    mediump float ndh16 = ndh8 * ndh8;
    mediump float iceBlinn = ndh16 * ndh16; // ndh^32 without pow(0, y)
    mediump float iceSharp = iceBlinn * iceBlinn * iceBlinn; // ndh^96
    mediump float icePinpoint = iceSharp * iceSharp; // ndh^192
    mediump float iceGlint = smoothstep(0.28, 0.48, iceBlinn) * 0.48 + iceBlinn * 0.28 + iceSharp * 0.58 + icePinpoint * 0.68;
    mediump vec3 iceSpecColor = mix(vec3(0.72, 0.96, 1.0), vec3(1.0), 0.45);
    reflectedLight.directSpecular += lightCol * iceSpecColor * (iceGlint * material.iceWeight * 0.78);
  }

  // Crisp cel-stepped glacial facet specular glint on sunlit upper/mid crevasse ice walls
  if (material.crevasseIce > 0.01 && ndl > 0.0 && throatSunVis > 0.02 && material.fogVis > 0.02) {
    mediump float cNdh2 = ndh * ndh;
    mediump float cNdh4 = cNdh2 * cNdh2;
    mediump float cNdh8 = cNdh4 * cNdh4;
    mediump float cNdh16 = cNdh8 * cNdh8;
    mediump float cSpec = smoothstep(0.24, 0.42, cNdh16) * 0.42 + cNdh16 * cNdh16 * 0.65;
    mediump vec3 cSpecCol = mix(vec3(0.58, 0.90, 1.0), vec3(1.0), 0.35);
    reflectedLight.directSpecular += lightCol * cSpecCol * (cSpec * material.crevasseIce * throatSunVis * 0.62);
  }

  // Sparse illustrated 3-layer Voronoi pinpoint diamond-star snow sparkle across downhill slopes
  mediump float sparkleGate = smoothstep(0.10, 0.38, ndl)
    * (1.0 - smoothstep(42.0, 88.0, material.viewDist))
    * (1.0 - smoothstep(0.25, 0.65, uBlizzardDim))
    * snowFactor;
  if (sparkleGate > 0.005 && material.fogVis > 0.04) {
    mediump vec3 glintView = normalize(mix(halfVec, gView, 0.18));
    mediump vec3 glintDir = vec3(
      dot(viewMatrix[0].xyz, glintView),
      dot(viewMatrix[1].xyz, glintView),
      dot(viewMatrix[2].xyz, glintView)
    );

    mediump float fade1 = 1.0 - smoothstep(14.0, 28.0, material.viewDist);
    mediump float fade2 = 1.0 - smoothstep(28.0, 56.0, material.viewDist);
    mediump float fade3 = smoothstep(8.0, 18.0, material.viewDist) * (1.0 - smoothstep(46.0, 88.0, material.viewDist));

    mediump vec3 sparkleColor = vec3(0.0);
    if (fade1 > 0.005) {
      vec2 uv1 = material.pWorld * 8.0;
      vec2 cell1 = floor(uv1);
      mediump vec3 h1 = terrainHash23Wide(cell1);
      mediump vec2 f1 = uv1 - cell1;
      mediump float pin1 = 1.0 - smoothstep(0.04, 0.24, length(f1 - (h1.xy * 0.56 + 0.22)));
      mediump vec3 fn1 = normalize(vec3((h1.x - 0.5) * 2.2, 0.25 + h1.z * 1.1, (h1.y - 0.5) * 2.2));
      mediump float a1 = smoothstep(0.966, 0.996, dot(fn1, glintDir)) * pin1 * step(0.56, h1.z) * fade1;
      mediump vec3 prism1 = mix(vec3(1.0), mix(vec3(0.76, 0.96, 1.0), vec3(1.0, 0.95, 0.84), smoothstep(0.65, 0.92, h1.z)), smoothstep(0.56, 0.90, h1.z));
      sparkleColor += prism1 * a1;
    }
    if (fade2 > 0.005) {
      vec2 uv2 = material.pWorld * 4.0;
      vec2 cell2 = floor(uv2);
      mediump vec3 h2 = terrainHash23Wide(cell2 + vec2(37.0, 71.0));
      mediump vec2 f2 = uv2 - cell2;
      mediump float pin2 = 1.0 - smoothstep(0.04, 0.24, length(f2 - (h2.xy * 0.56 + 0.22)));
      mediump vec3 fn2 = normalize(vec3((h2.x - 0.5) * 2.2, 0.25 + h2.z * 1.1, (h2.y - 0.5) * 2.2));
      mediump float a2 = smoothstep(0.964, 0.995, dot(fn2, glintDir)) * pin2 * step(0.54, h2.z) * fade2;
      mediump vec3 prism2 = mix(vec3(1.0), mix(vec3(0.76, 0.96, 1.0), vec3(1.0, 0.95, 0.84), smoothstep(0.60, 0.90, h2.z)), smoothstep(0.54, 0.88, h2.z));
      sparkleColor += prism2 * (a2 * 0.92);
    }
    if (fade3 > 0.005) {
      vec2 uv3 = material.pWorld * 2.0;
      vec2 cell3 = floor(uv3);
      mediump vec3 h3 = terrainHash23Wide(cell3 + vec2(113.0, 53.0));
      mediump vec2 f3 = uv3 - cell3;
      mediump float pin3 = 1.0 - smoothstep(0.04, 0.24, length(f3 - (h3.xy * 0.56 + 0.22)));
      mediump vec3 fn3 = normalize(vec3((h3.x - 0.5) * 2.2, 0.25 + h3.z * 1.1, (h3.y - 0.5) * 2.2));
      mediump float a3 = smoothstep(0.962, 0.993, dot(fn3, glintDir)) * pin3 * step(0.50, h3.z) * fade3;
      mediump vec3 prism3 = mix(vec3(1.0), vec3(0.78, 0.96, 1.0), smoothstep(0.50, 0.88, h3.z));
      sparkleColor += prism3 * (a3 * 0.85);
    }

    mediump vec3 nightSparkle = mix(sparkleColor, sparkleColor * vec3(0.76, 0.90, 1.0) * 0.72, uNightProgress);
    mediump float powderSparkleBoost = mix(1.0, 1.38, material.powderWeight);
    mediump float specBoost = (0.85 + 0.35 * material.snowSpec) * powderSparkleBoost;
    reflectedLight.directSpecular += lightCol * nightSparkle * (sparkleGate * specBoost * 0.90);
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
  mediump vec3 irr = irradiance;
  mediump vec3 gNorm = geometryNormal;
  mediump vec3 gView = geometryViewDir;
  mediump vec3 lambertDiffuse = material.diffuseColor * RECIPROCAL_PI;
  mediump float snowFactor = max(0.0, 1.0 - material.cliffRock - material.crevasseIce);
  mediump float throatSkyVis = mix(1.0, 0.12, smoothstep(0.10, 0.90, material.crevasseDepth));
  mediump vec3 crevasseSkyTint = mix(vec3(0.45, 0.76, 1.12), vec3(0.08, 0.24, 0.78), material.crevasseDepth);
  // Vibrant alpine-cerulean sky fill & calibrated multi-scatter gain in indirect/cast shadows
  mediump vec3 snowSkyTint = mix(vec3(0.62, 0.80, 1.08), uShadowSnowTint * 1.12, 0.45);
  mediump vec3 ambientTint = mix(vec3(1.0), snowSkyTint, 0.72) * snowFactor
    + vec3(1.0) * material.cliffRock
    + crevasseSkyTint * material.crevasseIce;
  mediump float indirectGain = 1.44 * snowFactor
    + 1.0 * material.cliffRock
    + (1.15 * throatSkyVis) * material.crevasseIce;
  reflectedLight.indirectDiffuse += irr * ambientTint * lambertDiffuse * (material.terrainAO * indirectGain);

  if (material.fogVis > 0.02) {
    // Velvet powdery Fresnel sky-rim sheen on sunlit ridges and fresh powder banks (zero pow(0, y))
    mediump float ndv = saturate(dot(gNorm, gView));
    mediump float invNdv = 1.0 - ndv;
    mediump float fresnel = invNdv * invNdv * invNdv;
    mediump float crestMask = smoothstep(0.95, 1.06, material.terrainAO);
    mediump float rimStrength = (0.08 + 0.16 * crestMask + 0.10 * material.powderWeight) * snowFactor * (1.0 - uBlizzardDim * 0.60);
    mediump vec3 rimColor = mix(uSkyTopColor, vec3(1.0), 0.52);
    reflectedLight.indirectDiffuse += rimColor * (fresnel * rimStrength * 0.40);

    // Roughness-mapped grazing sky-horizon snow sheen (satin wind-crusts vs matte powder)
    mediump float skySmooth = clamp(1.0 - material.snowRoughness, 0.0, 1.0);
    mediump float skySpecFresnel = fresnel * skySmooth * material.snowSpec * snowFactor * (1.0 - material.iceWeight) * (1.0 - uBlizzardDim * 0.65);
    mediump vec3 skySheenColor = mix(mix(vec3(0.86, 0.95, 1.0), uSkyTopColor, 0.32), vec3(0.58, 0.78, 0.98), uNightProgress);
    reflectedLight.indirectDiffuse += skySheenColor * (skySpecFresnel * 0.22);

    // Grazing sky mirror reflection on glacier ice patches
    if (material.iceWeight > 0.01) {
      mediump vec3 iceSkyRefl = mix(vec3(0.45, 0.88, 1.0), uSkyTopColor, 0.45);
      mediump float iceFresnel = invNdv * invNdv * sqrt(invNdv);
      reflectedLight.indirectDiffuse += iceSkyRefl * (iceFresnel * 0.38 + 0.08) * material.iceWeight * (1.0 - uBlizzardDim * 0.45);
    }

    // Subtle upper-wall icy Fresnel rim highlight inside glacial crevasse walls
    if (material.crevasseIce > 0.01) {
      mediump float cFresnel = invNdv * invNdv * sqrt(invNdv);
      mediump float cRimVis = 1.0 - smoothstep(0.15, 0.75, material.crevasseDepth);
      mediump vec3 cRimCol = mix(vec3(0.32, 0.72, 1.0), vec3(0.75, 0.93, 1.0), 0.35);
      reflectedLight.indirectDiffuse += cRimCol * (cFresnel * cRimVis * material.crevasseIce * 0.32 * (1.0 - uBlizzardDim * 0.45));
    }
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
mediump float morphW = vMorph;
vec2 uvL0 = cdlodFragLayerUv(vTerrainWorldPos.xz, fragLod);
mediump vec4 nmSample = texture(uNormalMaskTex, vec3(uvL0, float(fragLod)));
mediump vec4 albSample = texture(uAlbedoTex, vec3(uvL0, float(fragLod)));
mediump vec4 feSample = texture(uFlowElevTex, vec3(uvL0, float(fragLod)));
if (detailActive && morphW > 0.02 && fragLod < 4) {
  int nextLod = fragLod + 1;
  vec2 uvL1 = cdlodFragLayerUv(vTerrainWorldPos.xz, nextLod);
  mediump vec4 nmNext = texture(uNormalMaskTex, vec3(uvL1, float(nextLod)));
  mediump vec4 albNext = texture(uAlbedoTex, vec3(uvL1, float(nextLod)));
  mediump vec4 feNext = texture(uFlowElevTex, vec3(uvL1, float(nextLod)));
  nmSample = mix(nmSample, nmNext, morphW);
  albSample = mix(albSample, albNext, morphW);
  feSample = mix(feSample, feNext, morphW);
}

mediump vec2 nmXZ = nmSample.rg * 2.0 - 1.0;
mediump float nmY = sqrt(max(0.01, 1.0 - dot(nmXZ, nmXZ)));
mediump vec3 worldNorm = normalize(vec3(nmXZ.x, nmY, nmXZ.y));
mediump float terrainNy = clamp(worldNorm.y, 0.0, 1.0);

mediump float pisteW = clamp(nmSample.b, 0.0, 1.0);
mediump float iceW = clamp(nmSample.a, 0.0, 1.0);
mediump float powderW = clamp(albSample.a, 0.0, 1.0);
mediump float relElev = feSample.b * 80.0 - 40.0;
mediump float terrainAO = clamp(0.5 + feSample.a * 0.6, 0.55, 1.1);
mediump vec2 flowRaw = feSample.rg * 2.0 - 1.0;
mediump float flowLen = length(flowRaw);
mediump vec2 flowDir = flowLen > 1e-4 ? (flowRaw / flowLen) : vec2(0.0, -1.0);

mediump vec3 snowCol = albSample.rgb;

vec2 pWorld = vTerrainWorldPos.xz + uNoiseOriginModXZ;
float absYWorld = vTerrainWorldPos.y + uNoiseOriginModY;
float viewDist = length(vViewPosition);

// Continuous per-pixel cliff rock base mask (canonical 0.5m normals eliminate LOD rock-mask creases)
// Aligned with sim ROCK_SLOPE_NORMAL_Y_THRESHOLD (0.74) & SCENERY_SPAWN_SPECS.minNormalY (0.78).
mediump float offPisteRockMask = 1.0 - smoothstep(0.35, 0.65, pisteW);
mediump float rockStartNy = 0.78;
mediump float rockFullNy = 0.70;
mediump float rockBaseVal = 0.5;
mediump float rockDetailVal = 0.5;
if (detailActive) {
  if (offPisteRockMask > 0.005 || iceW > 0.02 || viewDist < 220.0) {
    rockBaseVal = terrainNoiseVal(pWorld * 0.0625);
  }
  if (offPisteRockMask > 0.005 || viewDist < 215.0) {
    rockDetailVal = terrainNoiseVal(pWorld * 0.25);
  }
}
mediump float baseCliffRock = 0.0;
if (offPisteRockMask > 0.005) {
  mediump float strataWave = sin(absYWorld * 0.78539816 + rockBaseVal * 3.2);
  mediump float rockLipJitter = (rockDetailVal - 0.5) * 0.035 + strataWave * 0.015;
  mediump float lipEdgeGate = smoothstep(rockFullNy - 0.02, rockStartNy, terrainNy);
  baseCliffRock = (1.0 - smoothstep(rockFullNy, rockStartNy, terrainNy + rockLipJitter * lipEdgeGate)) * offPisteRockMask;
}

// Off-piste / sub-rim glacial crevasse ice detection (0 on normal piste ice patches & normal granite cliffs)
mediump float highSnowShift = smoothstep(-0.1, 1.4, relElev) * 0.60;
mediump float crevasseFlankCap = 1.0 - smoothstep(1.2, 4.2, relElev);
mediump float crevasseRaw = smoothstep(0.02, 0.36, iceW)
  * max(1.0 - smoothstep(0.35, 0.78, pisteW), smoothstep(-0.6, -2.4, relElev))
  * crevasseFlankCap;
mediump float snowLipBase = smoothstep(0.06 + highSnowShift, 0.38 + highSnowShift, iceW)
  * max(1.0 - smoothstep(0.35, 0.78, pisteW), smoothstep(-0.6, -2.4, relElev))
  * crevasseFlankCap;
mediump float rockToIceBlend = smoothstep(-0.5, 2.2, relElev) * baseCliffRock;
mediump float fragCrevasseIce = 0.0;
mediump float crevasseDepth = clamp(max(0.0, -relElev) / 24.0, 0.0, 1.0);
mediump float corniceUndercut = 0.0;
mediump float frostZone = 0.0;
mediump float frostVeins = 0.0;
mediump float frostLedge = 0.0;
mediump float rockIceOverlapShadow = 0.0;
mediump float iceSeamLip = 0.0;
mediump float highFlankFactor = 0.0;
mediump float seamStrataLock = 0.0;
mediump float snowCollar = 0.0;
mediump float collarUndercut = 0.0;
mediump vec3 triIceGrad = vec3(0.0);
mediump vec3 crevasseIceAlbedo = vec3(0.0);
if (crevasseRaw > 0.005) {
  if (detailActive) {
    // Exact 1/16-multiple frequencies (0.5, 1.0) -> 0-pixel seams across 128 m rebases
    mediump float rimJag1Val = terrainNoiseVal(pWorld * 0.5 + vec2(17.0, 41.0));
    mediump float rimJag2Val = terrainNoiseVal(pWorld * 1.0 + vec2(53.0, 11.0));
    mediump float rimNoise = (rimJag1Val - 0.5) * 0.24 + (rimJag2Val - 0.5) * 0.10;
    mediump float edgeBand = smoothstep(0.04, 0.24, snowLipBase) * (1.0 - smoothstep(0.68, 0.94, snowLipBase));
    mediump float rimSignal = snowLipBase + rimNoise * edgeBand;
    // Fractured snow-to-ice lip recessed cleanly below flanking snowbank crests
    mediump float highSnowCapKeep = 1.0 - smoothstep(-0.2, 1.4, relElev + (rockBaseVal - 0.5) * 0.9);
    mediump float snowLipIce = smoothstep(0.20, 0.48, rimSignal) * highSnowCapKeep;
    // Crisp deep-cerulean overhanging snow cornice cast-shadow band immediately beneath the fractured rim
    corniceUndercut = snowLipIce * (1.0 - smoothstep(0.42, 0.74, rimSignal));

    mediump float rockInterfingerIce = snowLipIce;
    if (rockToIceBlend > 0.01) {
      mediump vec3 seamTriW = max(abs(worldNorm) - vec3(0.20), vec3(0.001));
      seamTriW *= seamTriW;
      seamTriW /= (seamTriW.x + seamTriW.y + seamTriW.z);

      mediump float colXY = terrainNoiseVal(vec2(pWorld.x * 0.25, absYWorld * 0.0625) + vec2(7.0, 19.0));
      mediump float colYZ = terrainNoiseVal(vec2(pWorld.y * 0.25, absYWorld * 0.0625) + vec2(23.0, 37.0));
      mediump float colXZ = terrainNoiseVal(pWorld * 0.25 + vec2(11.0, 29.0));
      mediump float colVal = colXZ * seamTriW.y + colXY * seamTriW.z + colYZ * seamTriW.x;
      mediump float vertRidge = 1.0 - abs(2.0 * colVal - 1.0);

      mediump float cragXY = terrainNoiseVal(vec2(pWorld.x * 0.5, absYWorld * 0.125) + vec2(41.0, 13.0));
      mediump float cragYZ = terrainNoiseVal(vec2(pWorld.y * 0.5, absYWorld * 0.125) + vec2(59.0, 17.0));
      mediump float cragXZ = terrainNoiseVal(pWorld * 0.5 + vec2(31.0, 7.0));
      mediump float cragVal = cragXZ * seamTriW.y + cragXY * seamTriW.z + cragYZ * seamTriW.x;
      mediump float sharpCrack = 1.0 - abs(2.0 * cragVal - 1.0);

      mediump float strataLock = sin(absYWorld * 0.78539816 + rockBaseVal * 3.2) * 0.5 + 0.5;
      seamStrataLock = strataLock;
      mediump float glacierLineJitter = (vertRidge - 0.5) * 1.1 + (strataLock - 0.5) * 0.8;
      highFlankFactor = smoothstep(-0.2, 2.2, relElev + glacierLineJitter) * rockToIceBlend;

      mediump float fingerField = (vertRidge - 0.5) * 0.14 + (sharpCrack - 0.5) * 0.07 + (strataLock - 0.5) * 0.08;
      mediump float highWallFingerOpen = smoothstep(0.08, 0.35, highFlankFactor) * (1.0 - smoothstep(0.88, 1.0, highFlankFactor));
      mediump float fingerEnv = max(
        smoothstep(0.06, 0.22, iceW) * (1.0 - smoothstep(0.76, 0.94, iceW)),
        highWallFingerOpen * smoothstep(0.18, 0.45, iceW)
      );
      mediump float rockEdgeSignal = iceW + fingerField * fingerEnv - highFlankFactor * 0.95;
      rockInterfingerIce = smoothstep(0.34, 0.60, rockEdgeSignal);

      mediump float upperFrostFade = 1.0 - smoothstep(2.0, 5.5, relElev + glacierLineJitter) * 0.80;
      frostZone = smoothstep(0.04, 0.46, iceW) * rockToIceBlend * upperFrostFade;
      mediump float seamVeinGate = smoothstep(0.18, 0.44, rockEdgeSignal) * (1.0 - smoothstep(0.50, 0.62, rockEdgeSignal));
      frostVeins = smoothstep(0.74, 0.90, sharpCrack) * smoothstep(0.35, 0.78, vertRidge) * seamVeinGate * rockToIceBlend * upperFrostFade;
      frostLedge = smoothstep(0.56, 0.76, strataLock) * smoothstep(0.28, 0.62, terrainNy) * max(frostZone, highFlankFactor * smoothstep(0.12, 0.45, iceW) * 0.55);
      rockIceOverlapShadow = smoothstep(0.34, 0.48, rockEdgeSignal) * (1.0 - rockInterfingerIce) * rockToIceBlend;
      iceSeamLip = smoothstep(0.46, 0.56, rockEdgeSignal) * (1.0 - smoothstep(0.58, 0.70, rockEdgeSignal)) * rockToIceBlend * 0.50;

      mediump float collarBand = smoothstep(0.30, 0.44, rockEdgeSignal) * (1.0 - smoothstep(0.48, 0.64, rockEdgeSignal));
      mediump float collarSlope = smoothstep(0.16, 0.54, terrainNy + (strataLock - 0.5) * 0.22);
      mediump float collarBreakup = 0.48 * colVal + 0.30 * rimJag1Val + 0.22 * strataLock;
      mediump float collarRaw = collarBand * (0.30 + 0.70 * collarSlope) * (0.18 + 1.10 * collarBreakup) * rockToIceBlend;
      snowCollar = smoothstep(0.44, 0.72, collarRaw) * 0.45;
      mediump float collarUnderBand = smoothstep(0.44, 0.52, rockEdgeSignal) * (1.0 - smoothstep(0.56, 0.68, rockEdgeSignal));
      collarUndercut = collarUnderBand * smoothstep(0.28, 0.58, collarBreakup) * (0.35 + 0.65 * collarSlope) * rockToIceBlend * 0.60;
    }

    fragCrevasseIce = mix(snowLipIce, rockInterfingerIce, rockToIceBlend);
    corniceUndercut *= (1.0 - rockToIceBlend);
    corniceUndercut = max(corniceUndercut, collarUndercut * 0.85);
  } else {
    fragCrevasseIce = snowLipBase;
  }
}

mediump float snowLipRockSuppress = 1.0 - smoothstep(0.02, 0.20, max(fragCrevasseIce, snowLipBase));
mediump float rockSeamKeep = 1.0 - fragCrevasseIce;
mediump float fragCliffRock = baseCliffRock * mix(snowLipRockSuppress, rockSeamKeep, rockToIceBlend);
if (snowCollar > 0.005) {
  mediump float collarKeep = 1.0 - snowCollar;
  fragCliffRock *= collarKeep;
  fragCrevasseIce *= collarKeep;
}

mediump vec3 rockAlbedo = mix(uCliffColor, uCliffColor * vec3(0.86, 0.96, 1.12), 0.35);
mediump vec3 triRockGrad = vec3(0.0);
if (fragCliffRock > 0.01) {
  if (detailActive) {
    mediump vec3 triW = max(abs(worldNorm) - vec3(0.22), vec3(0.001));
    triW *= triW;
    triW /= (triW.x + triW.y + triW.z);

    // Exact 1/16-multiple frequencies (0.125, 0.25) divide NOISE_ORIGIN_MOD_PERIOD (1024) into
    // integer multiples of the 64-cell LUT wrap -> 0-pixel seams across 128 m rebases.
    mediump vec3 triMacroXZ = terrainNoiseGrad(pWorld * 0.125 + vec2(3.0, 19.0));
    mediump vec3 triMacroXY = terrainNoiseGrad(vec2(pWorld.x * 0.125, absYWorld * 0.25) + vec2(11.0, 5.0));
    mediump vec3 triMacroYZ = terrainNoiseGrad(vec2(pWorld.y * 0.125, absYWorld * 0.25) + vec2(23.0, 17.0));
    mediump vec3 triDetailXY = terrainNoiseGrad(vec2(pWorld.x * 0.25, absYWorld * 0.25) + vec2(31.0, 13.0));
    mediump vec3 triDetailYZ = terrainNoiseGrad(vec2(pWorld.y * 0.25, absYWorld * 0.25) + vec2(43.0, 7.0));
    mediump vec3 rockDetailNoise = terrainNoiseGrad(pWorld * 0.25);

    mediump float triMacroVal = triMacroXZ.x * triW.y + triMacroXY.x * triW.z + triMacroYZ.x * triW.x;
    mediump float triDetailVal = rockDetailNoise.x * triW.y + triDetailXY.x * triW.z + triDetailYZ.x * triW.x;

    mediump vec3 triMacroGrad =
      vec3(triMacroXZ.y * 0.125, 0.0, triMacroXZ.z * 0.125) * triW.y +
      vec3(triMacroXY.y * 0.125, triMacroXY.z * 0.25, 0.0) * triW.z +
      vec3(0.0, triMacroYZ.z * 0.25, triMacroYZ.y * 0.125) * triW.x;
    mediump vec3 triDetailGrad =
      vec3(rockDetailNoise.y * 0.25, 0.0, rockDetailNoise.z * 0.25) * triW.y +
      vec3(triDetailXY.y * 0.25, triDetailXY.z * 0.25, 0.0) * triW.z +
      vec3(0.0, triDetailYZ.z * 0.25, triDetailYZ.y * 0.25) * triW.x;

    highp float strataPhase1 = absYWorld * 0.78539816 + triMacroVal * 2.8;
    highp float strataPhase2 = absYWorld * 2.35619449 + triDetailVal * 2.2;
    mediump float triStrataWave = sin(strataPhase1);
    mediump float triStrataFine = sin(strataPhase2);
    mediump float dStrataY = cos(strataPhase1) * (0.78539816 * 0.65)
                           + cos(strataPhase2) * (2.35619449 * 0.25);
    triRockGrad = triMacroGrad * 2.0 + triDetailGrad * 1.35 + vec3(0.0, dStrataY * 0.32, 0.0);

    mediump float chasmRockDark = 1.0 - clamp(max(0.0, -relElev - 4.0) / 36.0, 0.0, 0.35);
    mediump float strataLedge = smoothstep(-0.35, 0.55, triStrataWave) * 0.16 - 0.07;
    mediump float crevice = smoothstep(0.60, 0.94, -triStrataFine) * 0.20;
    mediump float blockShade = (triMacroVal - 0.5) * 0.14 + (triDetailVal - 0.5) * 0.12;
    mediump float graniteShade = clamp(1.0 + strataLedge + blockShade - crevice, 0.66, 1.20) * chasmRockDark;
    rockAlbedo *= graniteShade;
    mediump float ledgeDust = smoothstep(0.48, 0.84, triStrataWave) * smoothstep(0.55, 0.84, terrainNy) * 0.38;
    rockAlbedo = mix(rockAlbedo, vec3(0.92, 0.96, 1.0), ledgeDust * (1.0 - fragCliffRock * 0.35));
    if (frostZone > 0.005 || highFlankFactor > 0.005) {
      mediump vec3 glaciatedSlate = rockAlbedo * vec3(0.72, 0.86, 1.08);
      rockAlbedo = mix(rockAlbedo, glaciatedSlate, frostZone * 0.75);
      mediump float cleftDepthShade = smoothstep(0.42, 0.92, iceW) * highFlankFactor * 0.24;
      rockAlbedo *= (1.0 - cleftDepthShade) * (1.0 - rockIceOverlapShadow * 0.34);
      mediump float rimeAmt = clamp(frostVeins * 0.36 + frostLedge * 0.52, 0.0, 0.76);
      mediump vec3 frostCol = mix(vec3(0.56, 0.82, 0.98), vec3(0.84, 0.92, 0.99), highFlankFactor * 0.65);
      rockAlbedo = mix(rockAlbedo, frostCol, rimeAmt);
    }
  }
}

if (fragCrevasseIce > 0.01) {
  if (detailActive) {
    mediump vec3 iceTriW = max(abs(worldNorm) - vec3(0.18), vec3(0.001));
    iceTriW *= iceTriW;
    iceTriW /= (iceTriW.x + iceTriW.y + iceTriW.z);

    // Exact 1/16-multiple frequencies (0.0625, 0.125, 0.25, 0.375, 0.75) -> 0-pixel seams across 128 m rebases
    mediump vec3 iceColXY = terrainNoiseGrad(vec2(pWorld.x * 0.375, absYWorld * 0.0625) + vec2(7.0, 29.0));
    mediump vec3 iceColYZ = terrainNoiseGrad(vec2(pWorld.y * 0.375, absYWorld * 0.0625) + vec2(19.0, 41.0));
    mediump vec3 iceColXZ = terrainNoiseGrad(vec2(pWorld.x * 0.375, pWorld.y * 0.375) + vec2(5.0, 17.0));

    mediump vec3 iceFineXY = terrainNoiseGrad(vec2(pWorld.x * 0.75, absYWorld * 0.125) + vec2(31.0, 13.0));
    mediump vec3 iceFineYZ = terrainNoiseGrad(vec2(pWorld.y * 0.75, absYWorld * 0.125) + vec2(43.0, 23.0));
    mediump vec3 iceFineXZ = terrainNoiseGrad(vec2(pWorld.x * 0.75, pWorld.y * 0.75) + vec2(27.0, 3.0));

    mediump float iceDiag1XY = terrainNoiseVal(vec2(pWorld.x * 0.25 + absYWorld * 0.125, pWorld.x * 0.25 - absYWorld * 0.125) + vec2(11.0, 37.0));
    mediump float iceDiag1YZ = terrainNoiseVal(vec2(pWorld.y * 0.25 + absYWorld * 0.125, pWorld.y * 0.25 - absYWorld * 0.125) + vec2(23.0, 47.0));

    mediump float coarseVal = iceColXZ.x * iceTriW.y + iceColXY.x * iceTriW.z + iceColYZ.x * iceTriW.x;
    mediump float fineVal = iceFineXZ.x * iceTriW.y + iceFineXY.x * iceTriW.z + iceFineYZ.x * iceTriW.x;
    mediump float diagVal = iceDiag1XY * iceTriW.z + iceDiag1YZ * iceTriW.x + coarseVal * iceTriW.y;

    mediump float fluteRidge = 1.0 - abs(2.0 * coarseVal - 1.0);
    mediump float icicleRidge = 1.0 - abs(2.0 * fineVal - 1.0);
    mediump float fluteHighlight = smoothstep(0.45, 0.90, fluteRidge * 0.65 + icicleRidge * 0.35);
    mediump float creviceMask = smoothstep(0.55, 0.92, 1.0 - fluteRidge);
    mediump float facetStep = smoothstep(0.32, 0.68, diagVal);

    mediump float coarseDir = coarseVal >= 0.5 ? -2.0 : 2.0;
    mediump float fineDir = fineVal >= 0.5 ? -2.0 : 2.0;
    mediump vec3 coarseGrad =
      vec3(iceColXZ.y * 0.375, 0.0, iceColXZ.z * 0.375) * iceTriW.y +
      vec3(iceColXY.y * 0.375, iceColXY.z * 0.0625, 0.0) * iceTriW.z +
      vec3(0.0, iceColYZ.z * 0.0625, iceColYZ.y * 0.375) * iceTriW.x;
    mediump vec3 fineGrad =
      vec3(iceFineXZ.y * 0.75, 0.0, iceFineXZ.z * 0.75) * iceTriW.y +
      vec3(iceFineXY.y * 0.75, iceFineXY.z * 0.125, 0.0) * iceTriW.z +
      vec3(0.0, iceFineYZ.z * 0.125, iceFineYZ.y * 0.75) * iceTriW.x;
    triIceGrad = coarseGrad * (coarseDir * 1.45) + fineGrad * (fineDir * 0.75);

    mediump vec3 iceRimCol = vec3(0.32, 0.68, 0.93);
    mediump vec3 iceMidCol = vec3(0.055, 0.28, 0.68);
    mediump vec3 iceDeepCol = vec3(0.009, 0.055, 0.26);
    mediump vec3 iceAbyssCol = vec3(0.003, 0.012, 0.055);
    mediump vec3 depthCol = mix(iceRimCol, iceMidCol, smoothstep(0.0, 0.28, crevasseDepth));
    depthCol = mix(depthCol, iceDeepCol, smoothstep(0.28, 0.62, crevasseDepth));
    depthCol = mix(depthCol, iceAbyssCol, smoothstep(0.62, 1.0, crevasseDepth));

    depthCol *= (0.72 + 0.42 * facetStep);
    depthCol = mix(depthCol, vec3(0.55, 0.86, 1.0), fluteHighlight * 0.58 * (1.0 - crevasseDepth * 0.82));
    depthCol = mix(depthCol, iceDeepCol * 0.45, creviceMask * 0.78);
    depthCol = mix(depthCol, vec3(0.012, 0.065, 0.22), corniceUndercut * 0.62);
    mediump float upperLedgeSnow = smoothstep(0.46, 0.76, terrainNy)
      * (1.0 - smoothstep(0.15, 0.50, crevasseDepth))
      * (1.0 - corniceUndercut)
      * smoothstep(0.32, 0.72, diagVal);
    crevasseIceAlbedo = mix(depthCol, vec3(0.84, 0.94, 1.0), upperLedgeSnow * 0.55);
    mediump float thinIceEdge = (1.0 - smoothstep(0.44, 0.78, iceW)) * rockToIceBlend;
    crevasseIceAlbedo = mix(crevasseIceAlbedo, crevasseIceAlbedo * vec3(0.46, 0.64, 0.86), thinIceEdge * 0.78);
    crevasseIceAlbedo = mix(crevasseIceAlbedo, crevasseIceAlbedo * vec3(0.58, 0.72, 0.88), highFlankFactor * 0.62);
    mediump float highIceSnowCrust = smoothstep(0.55, 0.80, seamStrataLock) * smoothstep(0.32, 0.68, terrainNy) * highFlankFactor;
    crevasseIceAlbedo = mix(crevasseIceAlbedo, vec3(0.84, 0.93, 1.0), highIceSnowCrust * 0.58);
    crevasseIceAlbedo = mix(crevasseIceAlbedo, vec3(0.74, 0.93, 1.0), iceSeamLip * 0.42);
  }
}

mediump float snowMask = 1.0 - fragCliffRock;
mediump float pisteIceW = iceW * (1.0 - fragCrevasseIce) * (1.0 - smoothstep(0.02, 0.20, crevasseRaw));
mediump float snowSlopeFade = smoothstep(0.66, 0.82, terrainNy);
mediump float snowRelief = 0.0;
mediump vec3 snowTroughTint = mix(uShadowSnowTint, vec3(0.74, 0.88, 1.0), 0.35);
mediump float driftWarpVal = (detailActive && snowMask > 0.01 && viewDist < 220.0)
  ? terrainNoiseVal(pWorld * 0.0625 + vec2(7.0, 13.0))
  : 0.5;
vec2 dPdx = dFdx(pWorld);
vec2 dPdy = dFdy(pWorld);
float worldPixStep = (detailActive && viewDist < 115.0)
  ? sqrt(max(dot(dPdx, dPdx), dot(dPdy, dPdy)))
  : 0.0;

// Clean storybook separation: luminous ivory groomed piste vs cool pastel ice-blue off-piste snowbanks
mediump float bankCoolMix = (1.0 - smoothstep(0.22, 0.82, pisteW)) * (1.0 - pisteIceW) * snowMask;
mediump vec3 bankPastelTint = mix(mix(uShadowSnowTint, vec3(0.84, 0.93, 1.0), 0.52), uShadowSnowTint, uNightProgress * 0.45);
snowCol = mix(snowCol, snowCol * bankPastelTint, bankCoolMix * 0.24);
if (snowCollar > 0.005) {
  snowCol = mix(snowCol, mix(snowCol, vec3(0.95, 0.98, 1.0), 0.35), snowCollar);
}

// A. Macro wind-sculpted storybook snowdrifts (0.0625 cycles/m, domain-warped, visible out to 220m)
mediump float macroFade = (1.0 - smoothstep(110.0, 220.0, viewDist))
  * (1.0 - smoothstep(0.25, 0.85, pisteW))
  * (1.0 - pisteIceW * 0.85)
  * (1.0 - fragCrevasseIce)
  * snowMask
  * snowSlopeFade;
mediump vec2 macroDriftGradXZ = vec2(0.0);
if (detailActive && macroFade > 0.005) {
  mediump vec2 warpOffset = vec2(driftWarpVal - 0.5, rockBaseVal - 0.5) * 0.42;
  vec2 wpMacro = vec2(
    pWorld.x * 0.0625 + pWorld.y * 0.0625,
    -pWorld.x * 0.0625 + pWorld.y * 0.125
  ) + warpOffset;
  mediump vec3 macroN = terrainNoiseGrad(wpMacro);
  mediump float macroH = (macroN.x - 0.5) * 2.0;
  macroDriftGradXZ = vec2(
    macroN.y * 0.0625 - macroN.z * 0.0625,
    macroN.y * 0.0625 + macroN.z * 0.125
  ) * macroFade;
  mediump float hollowMix = saturate(-macroH) * 0.16 * macroFade;
  snowCol = mix(snowCol, snowCol * snowTroughTint, hollowMix);
  snowCol = mix(snowCol, vec3(1.0), saturate(macroH) * 0.08 * macroFade);
  snowRelief += macroH * 0.45 * macroFade;
}

// B. Sculpted piste-edge snow berm framing where groomed trail meets deep powder
mediump float bermBand = smoothstep(0.08, 0.40, pisteW) * (1.0 - smoothstep(0.58, 0.92, pisteW)) * (1.0 - pisteIceW) * (1.0 - fragCrevasseIce) * snowMask;
if (detailActive && bermBand > 0.005) {
  mediump float bermFade = 1.0 - smoothstep(45.0, 135.0, viewDist);
  mediump float bermPillow = (driftWarpVal - 0.35) * bermBand * bermFade;
  snowCol = mix(snowCol, vec3(0.99, 0.995, 1.0), saturate(bermPillow) * 0.18);
  snowRelief += bermPillow * 0.35;
}

// C. Stylized dual-harmonic flow-aligned groomed corduroy on piste (C^1 32m tiled phase, fwidth AA)
// Attenuated smoothly on steep curved slopes/berms so banked walls stay sculptural rather than ribbed.
mediump float cordSlopeFade = smoothstep(0.84, 0.94, terrainNy);
mediump float corduroyFade = (1.0 - smoothstep(18.0, 54.0, viewDist))
  * smoothstep(0.2, 0.65, pisteW)
  * (1.0 - pisteIceW)
  * (1.0 - fragCrevasseIce)
  * (1.0 - smoothstep(0.55, 0.85, powderW))
  * snowMask
  * snowSlopeFade
  * cordSlopeFade;
mediump float corduroySlope = 0.0;
mediump float corduroyCrest = 0.0;
if (detailActive && corduroyFade > 0.005) {
  mediump vec2 flowRight = vec2(-flowDir.y, flowDir.x);
  vec2 cellU = fract(pWorld * 0.03125); // 1/32 exact divisor of 128m rebase & 1024m wrap
  mediump vec2 cellS = cellU * cellU * (3.0 - 2.0 * cellU);
  float cordK = 11.78097245; // 60 * 2pi / 32 (~0.53m groove spacing)
  mediump float w00 = (1.0 - cellS.x) * (1.0 - cellS.y);
  mediump float w10 = cellS.x * (1.0 - cellS.y);
  mediump float w01 = (1.0 - cellS.x) * cellS.y;
  mediump float w11 = cellS.x * cellS.y;
  float ph00 = dot(cellU * 32.0, flowRight) * cordK;
  float dPhX = -32.0 * flowRight.x * cordK;
  float dPhY = -32.0 * flowRight.y * cordK;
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
  mediump float cordPixStep = worldPixStep * cordK;
  mediump float cordAA = clamp(1.0 - cordPixStep * 0.35, 0.0, 1.0);
  mediump float cordAA2 = clamp(1.0 - cordPixStep * 0.70, 0.0, 1.0);
  mediump float cordVal = (w00 * s00 + w10 * s10 + w01 * s01 + w11 * s11) * invRms;
  mediump float cordCos = (w00 * c00 + w10 * c10 + w01 * c01 + w11 * c11) * invRms;
  if (cordAA2 > 0.005) {
    mediump float s2_00 = 2.0 * s00 * c00;
    mediump float c2_00 = 2.0 * c00 * c00 - 1.0;
    mediump float s2_10 = 2.0 * s10 * c10;
    mediump float c2_10 = 2.0 * c10 * c10 - 1.0;
    mediump float s2_01 = 2.0 * s01 * c01;
    mediump float c2_01 = 2.0 * c01 * c01 - 1.0;
    mediump float s2_11 = 2.0 * s11 * c11;
    mediump float c2_11 = 2.0 * c11 * c11 - 1.0;
    mediump float sumS2 = w00 * s2_00 + w10 * s2_10 + w01 * s2_01 + w11 * s2_11;
    mediump float sumC2 = w00 * c2_00 + w10 * c2_10 + w01 * c2_01 + w11 * c2_11;
    const mediump float cordOffCos = 0.85252452; // cos(0.55)
    const mediump float cordOffSin = 0.52268723; // sin(0.55)
    mediump float cordSin2 = (sumS2 * cordOffCos - sumC2 * cordOffSin) * invRms;
    mediump float cordCos2 = (sumC2 * cordOffCos + sumS2 * cordOffSin) * invRms;
    cordVal += 0.14 * cordSin2 * cordAA2;
    cordCos += 0.24 * cordCos2 * cordAA2;
  }
  mediump float cordMod = 0.72 + 0.28 * rockDetailVal;
  mediump float cordAmt = corduroyFade * cordAA * cordMod;
  corduroySlope = cordCos * cordAmt;
  corduroyCrest = cordVal * cordAmt;
  mediump float troughMask = saturate(-cordVal) * 0.032 * cordAmt;
  snowCol = mix(snowCol, snowCol * snowTroughTint, troughMask);
  snowCol *= (1.0 + saturate(cordVal) * 0.011 * cordAmt);
  snowRelief += cordVal * 0.11 * cordAmt;
}

// D. Soft hand-sculpted wind sastrugi drifts (rational wind frame for exact 1024m wrap)
mediump float sastrugiFade = (1.0 - smoothstep(38.0, 120.0, viewDist)) * max(max(1.0 - smoothstep(0.2, 0.8, pisteW), powderW * 0.65), bermBand * 0.85) * (1.0 - pisteIceW) * (1.0 - fragCrevasseIce) * snowMask * snowSlopeFade;
mediump vec2 sastrugiGradXZ = vec2(0.0);
if (detailActive && sastrugiFade > 0.005) {
  vec2 wp1 = vec2(
    pWorld.x * 0.125 + pWorld.y * 0.0625,
    -pWorld.x * 0.1875 + pWorld.y * 0.375
  ) + vec2((driftWarpVal - 0.5) * 0.28, (rockBaseVal - 0.5) * 0.28);
  mediump vec3 s1 = terrainNoiseGrad(wp1);
  mediump vec3 s2 = terrainNoiseGrad(wp1 * 2.0 + vec2(17.0, 29.0));
  mediump float ridgeS1 = 1.0 - abs(2.0 * s1.x - 1.0);
  mediump float sSigned = s1.x * 2.0 - 1.0;
  mediump float ridgeDir = sSigned >= 0.0 ? -1.0 : 1.0;
  mediump vec2 ridgeGrad1 = s1.yz * (ridgeDir * 2.0);
  mediump float sVal = (ridgeS1 * 0.48 + s2.x * 0.52) - 0.52;
  mediump vec2 gW = ridgeGrad1 * 0.48 + s2.yz * 1.04;
  sastrugiGradXZ = vec2(
    gW.x * 0.125 - gW.y * 0.1875,
    gW.x * 0.0625 + gW.y * 0.375
  ) * sastrugiFade;
  snowCol = mix(snowCol, snowCol * snowTroughTint, saturate(-sVal) * 0.12 * sastrugiFade);
  snowCol *= (1.0 + max(0.0, sVal) * 0.042 * sastrugiFade);
  snowRelief += sVal * 0.36 * sastrugiFade;
}

// E. Flat gouache paper-tooth micro-texture (1.0 & 2.0 cycles/m, zero bumpy 3D normals)
mediump float microFade = (1.0 - smoothstep(14.0, 34.0, viewDist)) * (1.0 - pisteIceW * 0.75) * (1.0 - fragCrevasseIce) * snowMask * snowSlopeFade;
if (detailActive && microFade > 0.005) {
  mediump float microAA1 = clamp(1.0 - worldPixStep * 2.2, 0.0, 1.0);
  mediump float microAA2 = clamp(1.0 - worldPixStep * 4.4, 0.0, 1.0);
  mediump float m1Val = terrainNoiseVal(pWorld * 1.0 + vec2(13.0, 29.0));
  mediump float m2Val = terrainNoiseVal(pWorld * 2.0 + vec2(41.0, 19.0));
  mediump float grainVal = ((m1Val - 0.5) * 0.65 * microAA1 + (m2Val - 0.5) * 0.35 * microAA2);
  snowCol *= (1.0 + grainVal * 0.028 * microFade);
}

// G. Subtle storybook flowing pastel-blue wind contour strokes (Concept Art Images 1 & 2, exact 1024m wrap invariant)
mediump float windContourDist = smoothstep(5.0, 14.0, viewDist) * (1.0 - smoothstep(55.0, 115.0, viewDist));
mediump float windContourZone = (1.0 - smoothstep(0.18, 0.78, pisteW)) * (1.0 - pisteIceW) * (1.0 - fragCrevasseIce) * snowMask * snowSlopeFade;
mediump float windContourMask = 0.0;
if (detailActive && windContourDist * windContourZone > 0.01) {
  vec2 wpContour = vec2(
    pWorld.x * 0.0625 + pWorld.y * 0.0625,
    -pWorld.x * 0.0625 + pWorld.y * 0.125
  ) + vec2((driftWarpVal - 0.5) * 0.85, (rockBaseVal - 0.5) * 0.85);
  mediump vec3 contourField = terrainNoiseGrad(wpContour);
  // Linear base terms shift by exact integers across 1024m wraps (64*0.5=32, 64*0.25=16)
  float psi = contourField.x * 2.6 + wpContour.y * 0.5 - wpContour.x * 0.25;
  mediump vec2 dPsiDwp = vec2(contourField.y * 2.6 - 0.25, contourField.z * 2.6 + 0.5);
  mediump float fwPsi = max(length(dPsiDwp) * worldPixStep * 0.15, 1e-4);
  mediump float strokeEnv = smoothstep(0.36, 0.76, driftWarpVal * 0.62 + rockBaseVal * 0.38);
  mediump float halfW1 = 0.012 + 0.032 * strokeEnv;
  mediump float aaW1 = max(halfW1, fwPsi * 1.15);
  mediump float dLine1 = abs(fract(psi) - 0.5);
  mediump float ribbon1 = 1.0 - smoothstep(aaW1 - fwPsi * 0.85, aaW1 + fwPsi * 0.85, dLine1);

  mediump float halfW2 = 0.007 + 0.018 * strokeEnv;
  mediump float aaW2 = max(halfW2, fwPsi * 1.10);
  mediump float dLine2 = abs(fract(psi + 0.11) - 0.5);
  mediump float ribbon2 = (1.0 - smoothstep(aaW2 - fwPsi * 0.85, aaW2 + fwPsi * 0.85, dLine2)) * 0.58;

  mediump float contourAA = clamp(1.0 - fwPsi * 2.4, 0.0, 1.0);
  windContourMask = clamp(ribbon1 + ribbon2, 0.0, 1.0)
    * smoothstep(0.06, 0.38, strokeEnv)
    * contourAA
    * windContourDist
    * windContourZone;
  mediump vec3 windContourColor = mix(
    mix(uShadowSnowTint, uSkyTopColor, 0.38),
    mix(uShadowSnowTint * 0.75, uSkyTopColor, 0.45),
    uNightProgress
  );
  snowCol = mix(snowCol, windContourColor, windContourMask * 0.30);
}

// Procedural snow specular & roughness map (satin wind-glazed crust, corduroy ridge sheen, matte deep powder)
mediump float specDistFade = 1.0 - smoothstep(115.0, 210.0, viewDist);
mediump float glazeVal = (detailActive && snowMask > 0.01 && specDistFade > 0.005)
  ? terrainNoiseVal(
      vec2(pWorld.x * 0.125 + pWorld.y * 0.0625, -pWorld.x * 0.0625 + pWorld.y * 0.125)
        + vec2((driftWarpVal - 0.5) * 0.35, (rockBaseVal - 0.5) * 0.35)
    )
  : 0.5;
mediump float windGlaze = smoothstep(0.34, 0.78, glazeVal * 0.70 + rockDetailVal * 0.30);
mediump float crestExpose = smoothstep(0.95, 1.05, terrainAO);

mediump float pisteSpec = 0.36 + 0.24 * windGlaze + 0.14 * saturate(corduroyCrest) - 0.08 * saturate(-corduroyCrest);
mediump float offPisteSpec = mix(0.14, 0.44, windGlaze) + 0.16 * crestExpose;
mediump float snowSpecVal = mix(offPisteSpec, pisteSpec, smoothstep(0.25, 0.75, pisteW));
snowSpecVal = mix(snowSpecVal, 0.14 + 0.10 * windGlaze, smoothstep(0.30, 0.80, powderW));
snowSpecVal += bermBand * 0.12 * saturate(snowRelief + 0.3);
snowSpecVal = clamp(snowSpecVal, 0.06, 0.85) * specDistFade * snowMask;

mediump float pisteRough = 0.42 - 0.10 * windGlaze - 0.10 * saturate(corduroyCrest) + 0.12 * saturate(-corduroyCrest);
mediump float offPisteRough = mix(0.70, 0.36, windGlaze) - 0.08 * crestExpose;
mediump float snowRoughVal = mix(offPisteRough, pisteRough, smoothstep(0.25, 0.75, pisteW));
snowRoughVal = mix(snowRoughVal, 0.74, smoothstep(0.30, 0.80, powderW));
snowRoughVal = mix(snowRoughVal, 0.16, pisteIceW);
snowRoughVal = clamp(snowRoughVal, 0.14, 0.86);

// F. Glossy glacial ice patches (single-step subsurface depth parallax + crystal fracture veins)
mediump vec2 iceGradXZ = vec2(0.0);
if (detailActive && pisteIceW > 0.01 && snowMask > 0.01) {
  mediump vec3 viewDirView = viewDist > 1e-4 ? (vViewPosition / viewDist) : vec3(0.0, 0.0, 1.0);
  mediump vec3 viewDirWorld = normalize(vec3(
    dot(viewMatrix[0].xyz, viewDirView),
    dot(viewMatrix[1].xyz, viewDirView),
    dot(viewMatrix[2].xyz, viewDirView)
  ));
  vec2 iceParallaxXZ = pWorld - clamp(viewDirWorld.xz / max(0.35, abs(viewDirWorld.y)), vec2(-0.55), vec2(0.55)) * 0.24;
  mediump vec3 iceN1 = terrainNoiseGrad(pWorld * 0.25);
  mediump vec3 iceN2 = terrainNoiseGrad(pWorld * 0.5 + vec2(11.0, 23.0));
  mediump vec3 iceDeep = terrainNoiseGrad(iceParallaxXZ * 0.5 + vec2(31.0, 17.0));
  mediump float iceVeins = smoothstep(0.42, 0.58, abs(iceN1.x - iceN2.x) * 2.4);
  mediump float deepFractures = smoothstep(0.38, 0.64, abs(iceN1.x - iceDeep.x) * 2.2);
  mediump vec3 glacialTint = vec3(0.42, 0.86, 0.96);
  mediump vec3 deepGlacierTint = vec3(0.24, 0.68, 0.88);
  snowCol = mix(snowCol, mix(snowCol, glacialTint, 0.26), pisteIceW * snowMask);
  snowCol = mix(snowCol, deepGlacierTint, deepFractures * 0.16 * pisteIceW * snowMask);
  snowCol *= (0.94 + 0.11 * iceVeins * pisteIceW * snowMask);
  iceGradXZ = (iceN1.yz * 0.25 + iceN2.yz * 0.25 + iceDeep.yz * 0.12) * pisteIceW * snowMask * (1.0 - smoothstep(35.0, 90.0, viewDist));
}

mediump float nonSnowW = fragCliffRock + fragCrevasseIce;
if (nonSnowW > 1.0) {
  mediump float invNonSnow = 1.0 / nonSnowW;
  fragCliffRock *= invNonSnow;
  fragCrevasseIce *= invNonSnow;
  nonSnowW = 1.0;
}
mediump float wSnow = 1.0 - nonSnowW;
diffuseColor.rgb = snowCol * wSnow + rockAlbedo * fragCliffRock + crevasseIceAlbedo * fragCrevasseIce;`,
        )
        .replace(
          '#include <normal_fragment_begin>',
          `#include <normal_fragment_begin>
mediump vec3 worldPerturb = vec3(0.0);
if (detailActive) {
  mediump float snowWallFade = 1.0 - fragCrevasseIce;
  if (abs(corduroySlope) > 1e-4) {
    mediump vec2 flowRightN = vec2(-flowDir.y, flowDir.x);
    worldPerturb += vec3(flowRightN.x, 0.0, flowRightN.y) * (corduroySlope * 0.042 * snowWallFade);
  }
  worldPerturb -= vec3(macroDriftGradXZ.x, 0.0, macroDriftGradXZ.y) * (0.18 * snowWallFade);
  worldPerturb -= vec3(sastrugiGradXZ.x, 0.0, sastrugiGradXZ.y) * (0.26 * snowWallFade);
  worldPerturb -= vec3(iceGradXZ.x, 0.0, iceGradXZ.y) * (0.16 * snowWallFade);

  // World-space triplanar stratified granite cliff normals (zero vertical stretching or triangle faceting)
  if (fragCliffRock > 0.01) {
    mediump float rockDistFade = 1.0 - smoothstep(80.0, 240.0, viewDist);
    mediump vec3 granitePerturb = -triRockGrad;
    granitePerturb -= worldNorm * dot(granitePerturb, worldNorm);
    worldPerturb += granitePerturb * (fragCliffRock * 0.58 * rockDistFade);
  }

  // World-space vertical fluted glacial crevasse ice normals (sharp vertical ribs & icicle facets)
  if (fragCrevasseIce > 0.01) {
    mediump float iceDistFade = 1.0 - smoothstep(90.0, 260.0, viewDist);
    mediump vec3 icePerturb = -triIceGrad;
    icePerturb -= worldNorm * dot(icePerturb, worldNorm);
    worldPerturb += icePerturb * (fragCrevasseIce * 0.72 * iceDistFade);
  }
}

mediump vec3 perturbedWorldNormal = detailActive ? normalize(worldNorm + worldPerturb) : worldNorm;
normal = normalize((viewMatrix * vec4(perturbedWorldNormal, 0.0)).xyz) * faceDirection;`,
        )
        .replace(
          '#include <lights_toon_fragment>',
          `ToonMaterial material;
material.diffuseColor = diffuseColor.rgb;
material.cliffRock = fragCliffRock;
material.iceWeight = pisteIceW * snowMask;
material.crevasseIce = fragCrevasseIce;
material.crevasseDepth = crevasseDepth;
material.pisteWeight = pisteW;
material.powderWeight = powderW;
material.snowRelief = clamp(snowRelief, -1.0, 1.0);
material.snowSpec = snowSpecVal * (1.0 - fragCrevasseIce);
material.snowRoughness = snowRoughVal;
material.terrainAO = terrainAO;
material.viewDist = viewDist;
material.fogVis = terrainFogVis;
material.pWorld = pWorld;
material.worldNormal = perturbedWorldNormal;
material.macroWorldNormal = worldNorm;`,
        )
        .replace(
          '#include <opaque_fragment>',
          `mediump vec3 snowEx = max(outgoingLight - vec3(0.82), vec3(0.0));
outgoingLight = min(outgoingLight, vec3(0.82)) + (0.18 * snowEx) / (snowEx + vec3(0.18));
outgoingLight += reflectedLight.directSpecular;
outgoingLight *= mix(vec3(1.0), uBiomeTint, 0.25) * (1.0 - uBlizzardDim * 0.35);
#include <opaque_fragment>`,
        );
    };
    mat.customProgramCacheKey = () => 'terrain-cdlod-snow-toon-v15';
  };

  const terrainMaterial = new THREE.MeshToonMaterial({
    color: 0xffffff,
    vertexColors: false,
    gradientMap,
  });
  terrainMaterial.name = 'SharedTerrainClipmapToonMaterial';
  terrainMaterial.userData.trackedTextures = [terrainNoiseLutTex];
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
    terrainNoiseLutTex,
    sharedUniforms,
    clipmapUniforms,
    terrainMaterial,
    propToonMaterial,
    beaconGlowMaterial,
    cabinSmokeTexture: chimneySmoke.smokeTexture,
    cabinSmokeMaterial: chimneySmoke.smokeMaterial,
  };
}
