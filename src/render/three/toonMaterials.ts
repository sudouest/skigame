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
  readonly sharedUniforms: SharedLightingUniforms;
  readonly clipmapUniforms: ClipmapShaderUniforms;
  readonly terrainMaterial: THREE.MeshToonMaterial;
  readonly propToonMaterial: THREE.MeshToonMaterial;
  readonly beaconGlowMaterial: THREE.MeshBasicMaterial;
  readonly cabinSmokeTexture: THREE.Texture;
  readonly cabinSmokeMaterial: THREE.MeshBasicMaterial;
}

/**
 * Patches a `MeshToonMaterial` with shared `uBiomeTint` and `uBlizzardDim` uniforms.
 */
export function patchToonTint(
  mat: THREE.MeshToonMaterial,
  sharedUniforms: SharedLightingUniforms,
  cacheKey = 'toon-biome-blizzard-v1',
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
  patchToonTint(mat, sharedUniforms, 'toon-textured-biome-blizzard-v1');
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
 * `terrainMaterial` (`terrain-cdlod-snow-toon-v7`) combines:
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
 *   micro-texture, sparse diamond-star crystal sparkle, glacier ice depth parallax, and
 *   rebase-invariant triplanar stratified alpine granite cliffs (`triRockGrad`).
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
    patchToonTint(mat, sharedUniforms, 'toon-biome-blizzard-v1');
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
uniform vec3 uBiomeTint;
uniform float uBlizzardDim;
uniform vec3 uShadowSnowTint;
uniform vec3 uSkyTopColor;
uniform vec3 uCliffColor;
uniform float uNightProgress;
uniform vec2 uNoiseOriginModXZ;
uniform float uNoiseOriginModY;
uniform highp sampler2DArray uNormalMaskTex;
uniform highp sampler2DArray uAlbedoTex;
uniform highp sampler2DArray uFlowElevTex;
uniform vec2 uLayerOriginModXZ[5];
uniform float uLayerInvSpan[5];
varying vec3 vTerrainWorldPos;
varying vec3 vTerrainWorldNormal;
varying float vMorph;
varying float vLodLayer;

vec2 cdlodFragLayerUv(vec2 localXZ, int layerIdx) {
  return (localXZ + uLayerOriginModXZ[layerIdx]) * uLayerInvSpan[layerIdx] + vec2(0.5 / 256.0);
}

float terrainHash21(vec2 cell) {
  vec2 p = mod(cell, 64.0);
  p = fract(p * vec2(0.1031, 0.1030));
  p += dot(p, p.yx + 33.33);
  return fract((p.x + p.y) * p.x);
}

vec3 terrainHash23(vec2 cell) {
  vec2 p = mod(cell, 64.0);
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yzz) * p3.zyx);
}

// Period-256 lattice hash for diamond-dust crystal sparkle (2, 4, 8 cycles/m divide 1024m * freq cleanly into 256).
vec3 terrainHash23Wide(vec2 cell) {
  vec2 p = mod(cell, 256.0);
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yzz) * p3.zyx);
}

// Period-64 smooth value noise returning vec3(value [0..1], dVal/du, dVal/dv).
vec3 terrainNoiseGrad(vec2 uv) {
  vec2 i = floor(uv);
  vec2 f = fract(uv);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 du = 6.0 * f * (1.0 - f);

  float a = terrainHash21(i);
  float b = terrainHash21(i + vec2(1.0, 0.0));
  float c = terrainHash21(i + vec2(0.0, 1.0));
  float d = terrainHash21(i + vec2(1.0, 1.0));

  float k0 = a;
  float k1 = b - a;
  float k2 = c - a;
  float k3 = a - b - c + d;

  float val = k0 + k1 * u.x + k2 * u.y + k3 * u.x * u.y;
  vec2 grad = du * vec2(k1 + k3 * u.y, k2 + k3 * u.x);
  return vec3(val, grad);
}`,
        )
        .replace(
          '#include <lights_toon_pars_fragment>',
          `varying vec3 vViewPosition;
struct ToonMaterial {
  vec3 diffuseColor;
  float cliffRock;
  float iceWeight;
  float pisteWeight;
  float powderWeight;
  float snowRelief;
  float snowSpec;
  float snowRoughness;
  float terrainAO;
  float viewDist;
  vec2 pWorld;
  vec3 worldNormal;
  vec3 macroWorldNormal;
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
  float ndl = dot(geometryNormal, directLight.direction);

  // Soft-knee 3-band storybook folk-tale cel snow shading:
  // cerulean shadow -> crisp pastel ice-blue midtone -> radiant warm-ivory sunlit plane
  float snowLitMask = smoothstep(-0.08, 0.18, ndl);
  float snowMidBand = smoothstep(0.32, 0.58, ndl);
  float snowSunlit = 0.84 + 0.16 * saturate(ndl);
  vec3 snowSunTint = mix(vec3(1.06, 1.01, 0.96), vec3(1.00, 1.01, 1.02), uNightProgress);
  float reliefLift = 1.0 + material.snowRelief * 0.045 * snowLitMask;
  vec3 snowShadow = mix(uSkyTopColor * 0.54 + vec3(0.08, 0.15, 0.26), uShadowSnowTint * 0.88, 0.66);
  vec3 snowMidTint = mix(mix(uShadowSnowTint, vec3(0.84, 0.93, 1.0), 0.48), vec3(0.76, 0.88, 0.98), uNightProgress * 0.55);
  vec3 snowLitColor = mix(snowMidTint * 0.86, vec3(snowSunlit) * snowSunTint * reliefLift, snowMidBand);
  vec3 snowIrradiance = mix(snowShadow * 0.44, snowLitColor, snowLitMask);

  // Crisp stylized 3-band soft-knee toon shading on alpine-tinted granite cliffs
  float rockBand1 = smoothstep(-0.14, 0.02, ndl);
  float rockBand2 = smoothstep(0.30, 0.46, ndl);
  float rockScalar = 0.34 + 0.38 * rockBand1 + 0.28 * rockBand2;
  vec3 rockShadowTint = uSkyTopColor * 0.55 + vec3(0.18, 0.24, 0.32);
  vec3 rockToon = mix(rockShadowTint * 0.48, vec3(rockScalar), rockBand1 * 0.65 + rockBand2 * 0.35);

  vec3 toonIrradiance = mix(snowIrradiance, rockToon, material.cliffRock);
  float multiScatterGain = mix(1.88, 1.05, material.cliffRock);
  float directAo = mix(1.0, material.terrainAO, 0.42);
  reflectedLight.directDiffuse += toonIrradiance * directLight.color * BRDF_Lambert(material.diffuseColor) * (directAo * multiScatterGain);

  // 3D subsurface scattering (SSS) glow on sunlit crests, moguls, and fresh powder banks
  float snowFactor = 1.0 - material.cliffRock;
  if (snowFactor > 0.01) {
    vec3 sssHalfRaw = directLight.direction + geometryNormal * 0.48;
    float sssHalfLen = length(sssHalfRaw);
    vec3 sssHalf = sssHalfLen > 1e-4 ? (sssHalfRaw / sssHalfLen) : geometryNormal;
    float vDotSss = saturate(dot(geometryViewDir, -sssHalf));
    float sssBack = vDotSss * vDotSss * vDotSss;
    float wrapScatter = saturate((ndl + 0.42) / 1.42) * (1.0 - saturate(ndl) * 0.55);
    float crestWeight = smoothstep(0.92, 1.06, material.terrainAO);
    float powderBoost = 0.65 + 0.55 * material.powderWeight + 0.35 * max(0.0, material.snowRelief);
    float sssGlow = (sssBack * 0.58 + wrapScatter * 0.42)
      * (0.28 + 0.72 * crestWeight)
      * powderBoost
      * snowFactor
      * (1.0 - material.iceWeight * 0.72)
      * (1.0 - uBlizzardDim * 0.55);
    vec3 sssTint = mix(vec3(0.95, 0.99, 1.0), vec3(0.68, 0.88, 1.0), uNightProgress * 0.75 + (1.0 - snowLitMask) * 0.35);
    reflectedLight.directDiffuse += directLight.color * sssTint * BRDF_Lambert(material.diffuseColor) * (sssGlow * 0.36);
  }

  // Roughness-mapped cel-ribbon crystalline snow specular (wind-glazed crust + corduroy crests, zero pow(0, y))
  if (snowFactor > 0.01 && ndl > 0.0 && material.snowSpec > 0.01) {
    vec3 sHalfRaw = directLight.direction + geometryViewDir;
    float sHalfLen = length(sHalfRaw);
    vec3 sHalf = sHalfLen > 1e-4 ? (sHalfRaw / sHalfLen) : geometryNormal;
    float sNdh = saturate(dot(geometryNormal, sHalf));
    float sVdh = saturate(dot(geometryViewDir, sHalf));
    float rSnow = clamp(material.snowRoughness, 0.24, 0.86);
    float aSnow = rSnow * rSnow;
    float aSnow2 = aSnow * aSnow;
    float dDenom = sNdh * sNdh * (aSnow2 - 1.0) + 1.0;
    float dGgxSnow = aSnow2 / max(1e-4, dDenom * dDenom);
    float invVdh = 1.0 - sVdh;
    float invVdh2 = invVdh * invVdh;
    float fSnow = 0.18 + 0.82 * (invVdh2 * invVdh2 * invVdh);
    float rawSnowSpec = min(dGgxSnow * fSnow * (0.35 + 0.65 * ndl), 0.45);
    float celSnowSpec = (smoothstep(0.09, 0.25, rawSnowSpec) * 0.20 + rawSnowSpec * 0.24)
      * material.snowSpec
      * snowFactor
      * (1.0 - material.iceWeight * 0.85)
      * (1.0 - uBlizzardDim * 0.65);
    vec3 snowSpecTint = mix(vec3(1.0, 0.99, 0.96), vec3(0.78, 0.92, 1.0), uNightProgress);
    reflectedLight.directSpecular += directLight.color * snowSpecTint * celSnowSpec;
  }

  // Glossy cel-stepped specular glacial ice patches (crisp graphic sheen + pinpoint glacier glint)
  if (material.iceWeight > 0.01 && ndl > 0.0) {
    vec3 halfRaw = directLight.direction + geometryViewDir;
    float halfLen = length(halfRaw);
    vec3 halfVec = halfLen > 1e-4 ? (halfRaw / halfLen) : geometryNormal;
    float ndh = saturate(dot(geometryNormal, halfVec));
    float ndh2 = ndh * ndh;
    float ndh4 = ndh2 * ndh2;
    float ndh8 = ndh4 * ndh4;
    float ndh16 = ndh8 * ndh8;
    float iceBlinn = ndh16 * ndh16; // ndh^32 without pow(0, y)
    float iceSharp = iceBlinn * iceBlinn * iceBlinn; // ndh^96
    float icePinpoint = iceSharp * iceSharp; // ndh^192
    float iceGlint = smoothstep(0.28, 0.48, iceBlinn) * 0.48 + iceBlinn * 0.28 + iceSharp * 0.58 + icePinpoint * 0.68;
    vec3 iceSpecColor = mix(vec3(0.72, 0.96, 1.0), vec3(1.0), 0.45);
    reflectedLight.directSpecular += directLight.color * iceSpecColor * (iceGlint * material.iceWeight * 0.78);
  }

  // Sparse illustrated 3-layer Voronoi pinpoint diamond-star snow sparkle across downhill slopes
  float sparkleGate = smoothstep(0.10, 0.38, ndl)
    * (1.0 - smoothstep(42.0, 88.0, material.viewDist))
    * (1.0 - smoothstep(0.25, 0.65, uBlizzardDim))
    * (1.0 - material.cliffRock);
  if (sparkleGate > 0.005) {
    vec3 halfViewRaw = directLight.direction + geometryViewDir;
    float halfViewLen = length(halfViewRaw);
    vec3 halfView = halfViewLen > 1e-4 ? (halfViewRaw / halfViewLen) : geometryNormal;
    vec3 halfWorld = normalize(vec3(
      dot(viewMatrix[0].xyz, halfView),
      dot(viewMatrix[1].xyz, halfView),
      dot(viewMatrix[2].xyz, halfView)
    ));
    vec3 viewWorld = normalize(vec3(
      dot(viewMatrix[0].xyz, geometryViewDir),
      dot(viewMatrix[1].xyz, geometryViewDir),
      dot(viewMatrix[2].xyz, geometryViewDir)
    ));
    vec3 glintDir = normalize(mix(halfWorld, viewWorld, 0.18));

    vec2 uv1 = material.pWorld * 8.0;
    vec2 uv2 = material.pWorld * 4.0;
    vec2 uv3 = material.pWorld * 2.0;

    vec3 h1 = terrainHash23Wide(floor(uv1));
    vec3 h2 = terrainHash23Wide(floor(uv2) + vec2(37.0, 71.0));
    vec3 h3 = terrainHash23Wide(floor(uv3) + vec2(113.0, 53.0));

    float fade1 = 1.0 - smoothstep(14.0, 28.0, material.viewDist);
    float fade2 = 1.0 - smoothstep(28.0, 56.0, material.viewDist);
    float fade3 = smoothstep(8.0, 18.0, material.viewDist) * (1.0 - smoothstep(46.0, 88.0, material.viewDist));

    vec2 f1 = fract(uv1);
    vec2 f2 = fract(uv2);
    vec2 f3 = fract(uv3);

    float pin1 = 1.0 - smoothstep(0.04, 0.24, length(f1 - (h1.xy * 0.56 + 0.22)));
    float pin2 = 1.0 - smoothstep(0.04, 0.24, length(f2 - (h2.xy * 0.56 + 0.22)));
    float pin3 = 1.0 - smoothstep(0.04, 0.24, length(f3 - (h3.xy * 0.56 + 0.22)));

    vec3 fn1 = normalize(vec3((h1.x - 0.5) * 2.2, 0.25 + h1.z * 1.1, (h1.y - 0.5) * 2.2));
    vec3 fn2 = normalize(vec3((h2.x - 0.5) * 2.2, 0.25 + h2.z * 1.1, (h2.y - 0.5) * 2.2));
    vec3 fn3 = normalize(vec3((h3.x - 0.5) * 2.2, 0.25 + h3.z * 1.1, (h3.y - 0.5) * 2.2));

    float a1 = smoothstep(0.966, 0.996, dot(fn1, glintDir)) * pin1 * step(0.56, h1.z) * fade1;
    float a2 = smoothstep(0.964, 0.995, dot(fn2, glintDir)) * pin2 * step(0.54, h2.z) * fade2;
    float a3 = smoothstep(0.962, 0.993, dot(fn3, glintDir)) * pin3 * step(0.50, h3.z) * fade3;

    vec3 prism1 = mix(vec3(1.0), mix(vec3(0.76, 0.96, 1.0), vec3(1.0, 0.95, 0.84), smoothstep(0.65, 0.92, h1.z)), smoothstep(0.56, 0.90, h1.z));
    vec3 prism2 = mix(vec3(1.0), mix(vec3(0.76, 0.96, 1.0), vec3(1.0, 0.95, 0.84), smoothstep(0.60, 0.90, h2.z)), smoothstep(0.54, 0.88, h2.z));
    vec3 prism3 = mix(vec3(1.0), vec3(0.78, 0.96, 1.0), smoothstep(0.50, 0.88, h3.z));

    vec3 sparkleColor = prism1 * a1 + prism2 * (a2 * 0.92) + prism3 * (a3 * 0.85);
    vec3 nightSparkle = mix(sparkleColor, sparkleColor * vec3(0.76, 0.90, 1.0) * 0.72, uNightProgress);
    float powderSparkleBoost = mix(1.0, 1.38, material.powderWeight);
    float specBoost = (0.85 + 0.35 * material.snowSpec) * powderSparkleBoost;
    reflectedLight.directSpecular += directLight.color * nightSparkle * (sparkleGate * specBoost * 0.90);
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
  float snowFactor = 1.0 - material.cliffRock;
  // Vibrant alpine-cerulean sky fill & calibrated multi-scatter gain in indirect/cast shadows
  vec3 snowSkyTint = mix(vec3(0.62, 0.80, 1.08), uShadowSnowTint * 1.12, 0.45);
  vec3 ambientTint = mix(vec3(1.0), snowSkyTint, snowFactor * 0.72);
  float indirectGain = mix(1.0, 1.44, snowFactor);
  reflectedLight.indirectDiffuse += irradiance * ambientTint * BRDF_Lambert(material.diffuseColor) * (material.terrainAO * indirectGain);

  // Velvet powdery Fresnel sky-rim sheen on sunlit ridges and fresh powder banks (zero pow(0, y))
  float ndv = saturate(dot(geometryNormal, geometryViewDir));
  float invNdv = 1.0 - ndv;
  float fresnel = invNdv * invNdv * invNdv;
  float crestMask = smoothstep(0.95, 1.06, material.terrainAO);
  float rimStrength = (0.08 + 0.16 * crestMask + 0.10 * material.powderWeight) * snowFactor * (1.0 - uBlizzardDim * 0.60);
  vec3 rimColor = mix(uSkyTopColor, vec3(1.0), 0.52);
  reflectedLight.indirectDiffuse += rimColor * (fresnel * rimStrength * 0.40);

  // Roughness-mapped grazing sky-horizon snow sheen (satin wind-crusts vs matte powder)
  float skySmooth = clamp(1.0 - material.snowRoughness, 0.0, 1.0);
  float skySpecFresnel = fresnel * skySmooth * material.snowSpec * snowFactor * (1.0 - material.iceWeight) * (1.0 - uBlizzardDim * 0.65);
  vec3 skySheenColor = mix(mix(vec3(0.86, 0.95, 1.0), uSkyTopColor, 0.32), vec3(0.58, 0.78, 0.98), uNightProgress);
  reflectedLight.indirectDiffuse += skySheenColor * (skySpecFresnel * 0.22);

  // Grazing sky mirror reflection on glacier ice patches
  if (material.iceWeight > 0.01) {
    vec3 iceSkyRefl = mix(vec3(0.45, 0.88, 1.0), uSkyTopColor, 0.45);
    float iceFresnel = invNdv * invNdv * sqrt(invNdv);
    reflectedLight.indirectDiffuse += iceSkyRefl * (iceFresnel * 0.38 + 0.08) * material.iceWeight * (1.0 - uBlizzardDim * 0.45);
  }
}

#define RE_Direct RE_Direct_Toon
#define RE_IndirectDiffuse RE_IndirectDiffuse_Toon`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
int fragLod = clamp(int(round(vLodLayer)), 0, 4);
vec2 uvL0 = cdlodFragLayerUv(vTerrainWorldPos.xz, fragLod);
vec4 nmSample = texture(uNormalMaskTex, vec3(uvL0, float(fragLod)));
vec4 albSample = texture(uAlbedoTex, vec3(uvL0, float(fragLod)));
vec4 feSample = texture(uFlowElevTex, vec3(uvL0, float(fragLod)));
if (vMorph > 0.001 && fragLod < 4) {
  int nextLod = fragLod + 1;
  vec2 uvL1 = cdlodFragLayerUv(vTerrainWorldPos.xz, nextLod);
  vec4 nmNext = texture(uNormalMaskTex, vec3(uvL1, float(nextLod)));
  vec4 albNext = texture(uAlbedoTex, vec3(uvL1, float(nextLod)));
  vec4 feNext = texture(uFlowElevTex, vec3(uvL1, float(nextLod)));
  nmSample = mix(nmSample, nmNext, vMorph);
  albSample = mix(albSample, albNext, vMorph);
  feSample = mix(feSample, feNext, vMorph);
}

vec2 nmXZ = nmSample.rg * 2.0 - 1.0;
float nmY = sqrt(max(0.01, 1.0 - dot(nmXZ, nmXZ)));
vec3 worldNorm = normalize(vec3(nmXZ.x, nmY, nmXZ.y));
float terrainNy = clamp(worldNorm.y, 0.0, 1.0);

float pisteW = clamp(nmSample.b, 0.0, 1.0);
float iceW = clamp(nmSample.a, 0.0, 1.0);
float powderW = clamp(albSample.a, 0.0, 1.0);
float relElev = feSample.b * 80.0 - 40.0;
float terrainAO = clamp(0.5 + feSample.a * 0.6, 0.55, 1.1);
vec2 flowRaw = feSample.rg * 2.0 - 1.0;
float flowLen = length(flowRaw);
vec2 flowDir = flowLen > 1e-4 ? (flowRaw / flowLen) : vec2(0.0, -1.0);

diffuseColor.rgb = albSample.rgb;

vec2 pWorld = vTerrainWorldPos.xz + uNoiseOriginModXZ;
float absYWorld = vTerrainWorldPos.y + uNoiseOriginModY;
float viewDist = length(vViewPosition);

// Continuous per-pixel cliff rock blending (canonical 0.5m normals eliminate LOD rock-mask creases)
float offPisteRockMask = 1.0 - smoothstep(0.35, 0.65, pisteW);
float rockStartNy = 0.87;
float rockFullNy = 0.78;
vec3 rockBaseNoise = terrainNoiseGrad(pWorld * 0.0625);
vec3 rockDetailNoise = terrainNoiseGrad(pWorld * 0.25);
float strataWave = sin(absYWorld * 0.78539816 + rockBaseNoise.x * 3.2);
float rockLipJitter = (rockDetailNoise.x - 0.5) * 0.035 + strataWave * 0.015;
float lipEdgeGate = smoothstep(rockFullNy - 0.02, rockStartNy, terrainNy);
float fragCliffRock = (1.0 - smoothstep(rockFullNy, rockStartNy, terrainNy + rockLipJitter * lipEdgeGate)) * offPisteRockMask;

vec3 rockAlbedo = mix(uCliffColor, uCliffColor * vec3(0.86, 0.96, 1.12), 0.35);
vec3 triRockGrad = vec3(0.0);
if (fragCliffRock > 0.01) {
  vec3 triW = max(abs(worldNorm) - vec3(0.22), vec3(0.001));
  triW *= triW;
  triW /= (triW.x + triW.y + triW.z);

  // Exact 1/16-multiple frequencies (0.125, 0.25) divide NOISE_ORIGIN_MOD_PERIOD (1024) into
  // integer multiples of terrainHash21's 64-cell wrap -> 0-pixel seams across 128 m rebases.
  vec3 triMacroXZ = terrainNoiseGrad(pWorld * 0.125 + vec2(3.0, 19.0));
  vec3 triMacroXY = terrainNoiseGrad(vec2(pWorld.x * 0.125, absYWorld * 0.25) + vec2(11.0, 5.0));
  vec3 triMacroYZ = terrainNoiseGrad(vec2(pWorld.y * 0.125, absYWorld * 0.25) + vec2(23.0, 17.0));
  vec3 triDetailXY = terrainNoiseGrad(vec2(pWorld.x * 0.25, absYWorld * 0.25) + vec2(31.0, 13.0));
  vec3 triDetailYZ = terrainNoiseGrad(vec2(pWorld.y * 0.25, absYWorld * 0.25) + vec2(43.0, 7.0));

  float triMacroVal = triMacroXZ.x * triW.y + triMacroXY.x * triW.z + triMacroYZ.x * triW.x;
  float triDetailVal = rockDetailNoise.x * triW.y + triDetailXY.x * triW.z + triDetailYZ.x * triW.x;

  vec3 triMacroGrad =
    vec3(triMacroXZ.y * 0.125, 0.0, triMacroXZ.z * 0.125) * triW.y +
    vec3(triMacroXY.y * 0.125, triMacroXY.z * 0.25, 0.0) * triW.z +
    vec3(0.0, triMacroYZ.z * 0.25, triMacroYZ.y * 0.125) * triW.x;
  vec3 triDetailGrad =
    vec3(rockDetailNoise.y * 0.25, 0.0, rockDetailNoise.z * 0.25) * triW.y +
    vec3(triDetailXY.y * 0.25, triDetailXY.z * 0.25, 0.0) * triW.z +
    vec3(0.0, triDetailYZ.z * 0.25, triDetailYZ.y * 0.25) * triW.x;

  float strataPhase1 = absYWorld * 0.78539816 + triMacroVal * 2.8;
  float strataPhase2 = absYWorld * 2.35619449 + triDetailVal * 2.2;
  float triStrataWave = sin(strataPhase1);
  float triStrataFine = sin(strataPhase2);
  float dStrataY = cos(strataPhase1) * (0.78539816 * 0.65)
                 + cos(strataPhase2) * (2.35619449 * 0.25);
  triRockGrad = triMacroGrad * 2.0 + triDetailGrad * 1.35 + vec3(0.0, dStrataY * 0.32, 0.0);

  float chasmRockDark = 1.0 - clamp(max(0.0, -relElev - 4.0) / 36.0, 0.0, 0.35);
  float strataLedge = smoothstep(-0.35, 0.55, triStrataWave) * 0.16 - 0.07;
  float crevice = smoothstep(0.60, 0.94, -triStrataFine) * 0.20;
  float blockShade = (triMacroVal - 0.5) * 0.14 + (triDetailVal - 0.5) * 0.12;
  float graniteShade = clamp(1.0 + strataLedge + blockShade - crevice, 0.66, 1.20) * chasmRockDark;
  rockAlbedo *= graniteShade;
  float ledgeDust = smoothstep(0.48, 0.84, triStrataWave) * smoothstep(0.55, 0.84, terrainNy) * 0.38;
  rockAlbedo = mix(rockAlbedo, vec3(0.92, 0.96, 1.0), ledgeDust * (1.0 - fragCliffRock * 0.35));
}

float snowMask = 1.0 - fragCliffRock;
float snowSlopeFade = smoothstep(0.66, 0.82, terrainNy);
float snowRelief = 0.0;
vec3 snowTroughTint = mix(uShadowSnowTint, vec3(0.74, 0.88, 1.0), 0.35);
vec3 driftWarp = terrainNoiseGrad(pWorld * 0.0625 + vec2(7.0, 13.0));
float worldPixStep = max(length(dFdx(pWorld)), length(dFdy(pWorld)));

// Clean storybook separation: luminous ivory groomed piste vs cool pastel ice-blue off-piste snowbanks
float bankCoolMix = (1.0 - smoothstep(0.22, 0.82, pisteW)) * (1.0 - iceW) * snowMask;
vec3 bankPastelTint = mix(mix(uShadowSnowTint, vec3(0.84, 0.93, 1.0), 0.52), uShadowSnowTint, uNightProgress * 0.45);
diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * bankPastelTint, bankCoolMix * 0.24);

// A. Macro wind-sculpted storybook snowdrifts (0.0625 cycles/m, domain-warped, visible out to 220m)
float macroFade = (1.0 - smoothstep(110.0, 220.0, viewDist))
  * mix(1.0, 0.24, smoothstep(0.25, 0.85, pisteW))
  * (1.0 - iceW * 0.85)
  * snowMask
  * snowSlopeFade;
vec2 macroDriftGradXZ = vec2(0.0);
if (macroFade > 0.005) {
  vec2 warpOffset = vec2(driftWarp.x - 0.5, rockBaseNoise.x - 0.5) * 0.42;
  vec2 wpMacro = vec2(
    pWorld.x * 0.0625 + pWorld.y * 0.0625,
    -pWorld.x * 0.0625 + pWorld.y * 0.125
  ) + warpOffset;
  vec3 macroN = terrainNoiseGrad(wpMacro);
  float macroH = (macroN.x - 0.5) * 2.0;
  macroDriftGradXZ = vec2(
    macroN.y * 0.0625 - macroN.z * 0.0625,
    macroN.y * 0.0625 + macroN.z * 0.125
  ) * macroFade;
  float hollowMix = saturate(-macroH) * 0.16 * macroFade;
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * snowTroughTint, hollowMix);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0), saturate(macroH) * 0.08 * macroFade);
  snowRelief += macroH * 0.45 * macroFade;
}

// B. Sculpted piste-edge snow berm framing where groomed trail meets deep powder
float bermBand = smoothstep(0.08, 0.40, pisteW) * (1.0 - smoothstep(0.58, 0.92, pisteW)) * (1.0 - iceW) * snowMask;
if (bermBand > 0.005) {
  float bermFade = 1.0 - smoothstep(45.0, 135.0, viewDist);
  float bermPillow = (driftWarp.x - 0.35) * bermBand * bermFade;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.99, 0.995, 1.0), saturate(bermPillow) * 0.18);
  snowRelief += bermPillow * 0.35;
}

// C. Stylized dual-harmonic flow-aligned groomed corduroy on piste (C^1 32m tiled phase, fwidth AA)
float corduroyFade = (1.0 - smoothstep(24.0, 72.0, viewDist))
  * smoothstep(0.2, 0.65, pisteW)
  * (1.0 - iceW)
  * (1.0 - smoothstep(0.55, 0.85, powderW))
  * snowMask
  * snowSlopeFade;
float corduroySlope = 0.0;
float corduroyCrest = 0.0;
if (corduroyFade > 0.005) {
  vec2 flowRight = vec2(-flowDir.y, flowDir.x);
  vec2 cellU = fract(pWorld * 0.03125); // 1/32 exact divisor of 128m rebase & 1024m wrap
  vec2 cellS = cellU * cellU * (3.0 - 2.0 * cellU);
  float cordK = 11.78097245; // 60 * 2pi / 32 (~0.53m groove spacing)
  float w00 = (1.0 - cellS.x) * (1.0 - cellS.y);
  float w10 = cellS.x * (1.0 - cellS.y);
  float w01 = (1.0 - cellS.x) * cellS.y;
  float w11 = cellS.x * cellS.y;
  float ph00 = dot(cellU * 32.0, flowRight) * cordK;
  float ph10 = dot((cellU - vec2(1.0, 0.0)) * 32.0, flowRight) * cordK;
  float ph01 = dot((cellU - vec2(0.0, 1.0)) * 32.0, flowRight) * cordK;
  float ph11 = dot((cellU - vec2(1.0, 1.0)) * 32.0, flowRight) * cordK;
  float invRms = inversesqrt(max(1e-4, w00 * w00 + w10 * w10 + w01 * w01 + w11 * w11));
  float cordPixStep = worldPixStep * cordK;
  float cordAA = clamp(1.0 - cordPixStep * 0.35, 0.0, 1.0);
  float cordAA2 = clamp(1.0 - cordPixStep * 0.70, 0.0, 1.0);
  float cordSin1 = (w00 * sin(ph00) + w10 * sin(ph10) + w01 * sin(ph01) + w11 * sin(ph11)) * invRms;
  float cordSin2 = (w00 * sin(2.0 * ph00 - 0.55) + w10 * sin(2.0 * ph10 - 0.55) + w01 * sin(2.0 * ph01 - 0.55) + w11 * sin(2.0 * ph11 - 0.55)) * invRms;
  float cordVal = cordSin1 + 0.24 * cordSin2 * cordAA2;
  float cordCos1 = (w00 * cos(ph00) + w10 * cos(ph10) + w01 * cos(ph01) + w11 * cos(ph11)) * invRms;
  float cordCos2 = (w00 * cos(2.0 * ph00 - 0.55) + w10 * cos(2.0 * ph10 - 0.55) + w01 * cos(2.0 * ph01 - 0.55) + w11 * cos(2.0 * ph11 - 0.55)) * invRms;
  float cordCos = cordCos1 + 0.48 * cordCos2 * cordAA2;
  float cordMod = 0.72 + 0.28 * rockDetailNoise.x;
  float cordAmt = corduroyFade * cordAA * cordMod;
  corduroySlope = cordCos * cordAmt;
  corduroyCrest = cordVal * cordAmt;
  float troughMask = saturate(-cordVal) * 0.052 * cordAmt;
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * snowTroughTint, troughMask);
  diffuseColor.rgb *= (1.0 + saturate(cordVal) * 0.018 * cordAmt);
  snowRelief += cordVal * 0.20 * cordAmt;
}

// D. Soft hand-sculpted wind sastrugi drifts (rational wind frame for exact 1024m wrap)
float sastrugiFade = (1.0 - smoothstep(38.0, 120.0, viewDist)) * max(max(1.0 - smoothstep(0.2, 0.8, pisteW), powderW * 0.65), bermBand * 0.85) * (1.0 - iceW) * snowMask * snowSlopeFade;
vec2 sastrugiGradXZ = vec2(0.0);
if (sastrugiFade > 0.005) {
  vec2 wp1 = vec2(
    pWorld.x * 0.125 + pWorld.y * 0.0625,
    -pWorld.x * 0.1875 + pWorld.y * 0.375
  ) + vec2((driftWarp.x - 0.5) * 0.28, (rockBaseNoise.x - 0.5) * 0.28);
  vec3 s1 = terrainNoiseGrad(wp1);
  vec3 s2 = terrainNoiseGrad(wp1 * 2.0 + vec2(17.0, 29.0));
  float ridgeS1 = 1.0 - abs(2.0 * s1.x - 1.0);
  float sSigned = s1.x * 2.0 - 1.0;
  float ridgeDir = sSigned >= 0.0 ? -1.0 : 1.0;
  vec2 ridgeGrad1 = s1.yz * (ridgeDir * 2.0);
  float sVal = (ridgeS1 * 0.48 + s2.x * 0.52) - 0.52;
  vec2 gW = ridgeGrad1 * 0.48 + s2.yz * 1.04;
  sastrugiGradXZ = vec2(
    gW.x * 0.125 - gW.y * 0.1875,
    gW.x * 0.0625 + gW.y * 0.375
  ) * sastrugiFade;
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * snowTroughTint, saturate(-sVal) * 0.12 * sastrugiFade);
  diffuseColor.rgb *= (1.0 + max(0.0, sVal) * 0.042 * sastrugiFade);
  snowRelief += sVal * 0.36 * sastrugiFade;
}

// E. Flat gouache paper-tooth micro-texture (1.0 & 2.0 cycles/m, zero bumpy 3D normals)
float microFade = (1.0 - smoothstep(14.0, 34.0, viewDist)) * (1.0 - iceW * 0.75) * snowMask * snowSlopeFade;
if (microFade > 0.005) {
  float microAA1 = clamp(1.0 - worldPixStep * 2.2, 0.0, 1.0);
  float microAA2 = clamp(1.0 - worldPixStep * 4.4, 0.0, 1.0);
  vec3 m1 = terrainNoiseGrad(pWorld * 1.0 + vec2(13.0, 29.0));
  vec3 m2 = terrainNoiseGrad(pWorld * 2.0 + vec2(41.0, 19.0));
  float grainVal = ((m1.x - 0.5) * 0.65 * microAA1 + (m2.x - 0.5) * 0.35 * microAA2);
  diffuseColor.rgb *= (1.0 + grainVal * 0.028 * microFade);
}

// G. Subtle storybook flowing pastel-blue wind contour strokes (Concept Art Images 1 & 2, exact 1024m wrap invariant)
float windContourDist = smoothstep(5.0, 14.0, viewDist) * (1.0 - smoothstep(55.0, 115.0, viewDist));
float windContourZone = mix(1.0, 0.14, smoothstep(0.18, 0.78, pisteW)) * (1.0 - iceW) * snowMask * snowSlopeFade;
float windContourMask = 0.0;
if (windContourDist * windContourZone > 0.01) {
  vec2 wpContour = vec2(
    pWorld.x * 0.0625 + pWorld.y * 0.0625,
    -pWorld.x * 0.0625 + pWorld.y * 0.125
  ) + vec2((driftWarp.x - 0.5) * 0.85, (rockBaseNoise.x - 0.5) * 0.85);
  vec3 contourField = terrainNoiseGrad(wpContour);
  // Linear base terms shift by exact integers across 1024m wraps (64*0.5=32, 64*0.25=16)
  float psi = contourField.x * 2.6 + wpContour.y * 0.5 - wpContour.x * 0.25;
  vec2 dPsiDwp = vec2(contourField.y * 2.6 - 0.25, contourField.z * 2.6 + 0.5);
  float fwPsi = max(length(dPsiDwp) * worldPixStep * 0.15, 1e-4);
  float strokeEnv = smoothstep(0.36, 0.76, driftWarp.x * 0.62 + rockBaseNoise.x * 0.38);
  float halfW1 = 0.012 + 0.032 * strokeEnv;
  float aaW1 = max(halfW1, fwPsi * 1.15);
  float dLine1 = abs(fract(psi) - 0.5);
  float ribbon1 = 1.0 - smoothstep(aaW1 - fwPsi * 0.85, aaW1 + fwPsi * 0.85, dLine1);

  float halfW2 = 0.007 + 0.018 * strokeEnv;
  float aaW2 = max(halfW2, fwPsi * 1.10);
  float dLine2 = abs(fract(psi + 0.11) - 0.5);
  float ribbon2 = (1.0 - smoothstep(aaW2 - fwPsi * 0.85, aaW2 + fwPsi * 0.85, dLine2)) * 0.58;

  float contourAA = clamp(1.0 - fwPsi * 2.4, 0.0, 1.0);
  windContourMask = clamp(ribbon1 + ribbon2, 0.0, 1.0)
    * smoothstep(0.06, 0.38, strokeEnv)
    * contourAA
    * windContourDist
    * windContourZone;
  vec3 windContourColor = mix(
    mix(uShadowSnowTint, uSkyTopColor, 0.38),
    mix(uShadowSnowTint * 0.75, uSkyTopColor, 0.45),
    uNightProgress
  );
  diffuseColor.rgb = mix(diffuseColor.rgb, windContourColor, windContourMask * 0.30);
}

// Procedural snow specular & roughness map (satin wind-glazed crust, corduroy ridge sheen, matte deep powder)
vec3 glazeNoise = terrainNoiseGrad(
  vec2(pWorld.x * 0.125 + pWorld.y * 0.0625, -pWorld.x * 0.0625 + pWorld.y * 0.125)
    + vec2((driftWarp.x - 0.5) * 0.35, (rockBaseNoise.x - 0.5) * 0.35)
);
float windGlaze = smoothstep(0.34, 0.78, glazeNoise.x * 0.70 + rockDetailNoise.x * 0.30);
float crestExpose = smoothstep(0.95, 1.05, terrainAO);
float specDistFade = 1.0 - smoothstep(115.0, 210.0, viewDist);

float pisteSpec = 0.36 + 0.24 * windGlaze + 0.26 * saturate(corduroyCrest) - 0.16 * saturate(-corduroyCrest);
float offPisteSpec = mix(0.14, 0.44, windGlaze) + 0.16 * crestExpose;
float snowSpecVal = mix(offPisteSpec, pisteSpec, smoothstep(0.25, 0.75, pisteW));
snowSpecVal = mix(snowSpecVal, 0.14 + 0.10 * windGlaze, smoothstep(0.30, 0.80, powderW));
snowSpecVal += bermBand * 0.12 * saturate(snowRelief + 0.3);
snowSpecVal = clamp(snowSpecVal, 0.06, 0.85) * specDistFade * snowMask;

float pisteRough = 0.42 - 0.10 * windGlaze - 0.10 * saturate(corduroyCrest) + 0.12 * saturate(-corduroyCrest);
float offPisteRough = mix(0.70, 0.36, windGlaze) - 0.08 * crestExpose;
float snowRoughVal = mix(offPisteRough, pisteRough, smoothstep(0.25, 0.75, pisteW));
snowRoughVal = mix(snowRoughVal, 0.74, smoothstep(0.30, 0.80, powderW));
snowRoughVal = mix(snowRoughVal, 0.16, iceW);
snowRoughVal = clamp(snowRoughVal, 0.14, 0.86);

// F. Glossy glacial ice patches (single-step subsurface depth parallax + crystal fracture veins)
vec2 iceGradXZ = vec2(0.0);
if (iceW > 0.01 && snowMask > 0.01) {
  float vViewLen = length(vViewPosition);
  vec3 viewDirView = vViewLen > 1e-4 ? (vViewPosition / vViewLen) : vec3(0.0, 0.0, 1.0);
  vec3 viewDirWorld = normalize(vec3(
    dot(viewMatrix[0].xyz, viewDirView),
    dot(viewMatrix[1].xyz, viewDirView),
    dot(viewMatrix[2].xyz, viewDirView)
  ));
  vec2 iceParallaxXZ = pWorld - clamp(viewDirWorld.xz / max(0.35, abs(viewDirWorld.y)), vec2(-0.55), vec2(0.55)) * 0.24;
  vec3 iceN1 = terrainNoiseGrad(pWorld * 0.25);
  vec3 iceN2 = terrainNoiseGrad(pWorld * 0.5 + vec2(11.0, 23.0));
  vec3 iceDeep = terrainNoiseGrad(iceParallaxXZ * 0.5 + vec2(31.0, 17.0));
  float iceVeins = smoothstep(0.42, 0.58, abs(iceN1.x - iceN2.x) * 2.4);
  float deepFractures = smoothstep(0.38, 0.64, abs(iceN1.x - iceDeep.x) * 2.2);
  vec3 glacialTint = vec3(0.42, 0.86, 0.96);
  vec3 deepGlacierTint = vec3(0.24, 0.68, 0.88);
  diffuseColor.rgb = mix(diffuseColor.rgb, mix(diffuseColor.rgb, glacialTint, 0.26), iceW * snowMask);
  diffuseColor.rgb = mix(diffuseColor.rgb, deepGlacierTint, deepFractures * 0.16 * iceW * snowMask);
  diffuseColor.rgb *= (0.94 + 0.11 * iceVeins * iceW * snowMask);
  iceGradXZ = (iceN1.yz * 0.25 + iceN2.yz * 0.25 + iceDeep.yz * 0.12) * iceW * snowMask * (1.0 - smoothstep(35.0, 90.0, viewDist));
}

diffuseColor.rgb = mix(diffuseColor.rgb, rockAlbedo, fragCliffRock);`,
        )
        .replace(
          '#include <normal_fragment_begin>',
          `#include <normal_fragment_begin>
vec3 worldPerturb = vec3(0.0);
if (abs(corduroySlope) > 1e-4) {
  vec2 flowRightN = vec2(-flowDir.y, flowDir.x);
  worldPerturb += vec3(flowRightN.x, 0.0, flowRightN.y) * (corduroySlope * 0.09);
}
worldPerturb -= vec3(macroDriftGradXZ.x, 0.0, macroDriftGradXZ.y) * 0.18;
worldPerturb -= vec3(sastrugiGradXZ.x, 0.0, sastrugiGradXZ.y) * 0.26;
worldPerturb -= vec3(iceGradXZ.x, 0.0, iceGradXZ.y) * 0.16;

// World-space triplanar stratified granite cliff normals (zero vertical stretching or triangle faceting)
if (fragCliffRock > 0.01) {
  float rockDistFade = 1.0 - smoothstep(80.0, 240.0, viewDist);
  vec3 granitePerturb = -triRockGrad;
  granitePerturb -= worldNorm * dot(granitePerturb, worldNorm);
  worldPerturb += granitePerturb * (fragCliffRock * 0.58 * rockDistFade);
}

vec3 perturbedWorldNormal = normalize(worldNorm + worldPerturb);
normal = normalize((viewMatrix * vec4(perturbedWorldNormal, 0.0)).xyz) * faceDirection;`,
        )
        .replace(
          '#include <lights_toon_fragment>',
          `ToonMaterial material;
material.diffuseColor = diffuseColor.rgb;
material.cliffRock = fragCliffRock;
material.iceWeight = iceW * snowMask;
material.pisteWeight = pisteW;
material.powderWeight = powderW;
material.snowRelief = clamp(snowRelief, -1.0, 1.0);
material.snowSpec = snowSpecVal;
material.snowRoughness = snowRoughVal;
material.terrainAO = terrainAO;
material.viewDist = viewDist;
material.pWorld = pWorld;
material.worldNormal = perturbedWorldNormal;
material.macroWorldNormal = worldNorm;`,
        )
        .replace(
          '#include <opaque_fragment>',
          `vec3 snowEx = max(outgoingLight - vec3(0.82), vec3(0.0));
outgoingLight = min(outgoingLight, vec3(0.82)) + (0.18 * snowEx) / (snowEx + vec3(0.18));
outgoingLight += reflectedLight.directSpecular;
outgoingLight *= mix(vec3(1.0), uBiomeTint, 0.25) * (1.0 - uBlizzardDim * 0.35);
#include <opaque_fragment>`,
        );
    };
    mat.customProgramCacheKey = () => 'terrain-cdlod-snow-toon-v7';
  };

  const terrainMaterial = new THREE.MeshToonMaterial({
    color: 0xffffff,
    vertexColors: false,
    gradientMap,
  });
  terrainMaterial.name = 'SharedTerrainClipmapToonMaterial';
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
    sharedUniforms,
    clipmapUniforms,
    terrainMaterial,
    propToonMaterial,
    beaconGlowMaterial,
    cabinSmokeTexture: chimneySmoke.smokeTexture,
    cabinSmokeMaterial: chimneySmoke.smokeMaterial,
  };
}
