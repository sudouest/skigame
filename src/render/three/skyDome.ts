import * as THREE from 'three';
import { STAGE_SUNNY_BLUE } from '../../content/stages';
import { clamp } from '../../core/math';
import type { GraphicsUtils } from './graphicsUtils';
import { createFolkSkyTextures } from './models/folkSkyTextures';

const SKY_DOME_RADIUS_M = 200;
const DEFAULT_CLOUD_DRIFT_SPEED = 0.012;

export const STAR_TOTAL_DENSITY = 0.5;

export interface StarTypeProportions {
  readonly heroFolk: number;
  readonly sparkleBurst: number;
  readonly pinpointDot: number;
}

export const STAR_TYPE_PROPORTIONS: StarTypeProportions = {
  heroFolk: 0.06,
  sparkleBurst: 0.20,
  pinpointDot: 0.74,
};

// Baseline tier cell counts (~4 * rows^2 for rows = 30, 52, 96) and legacy occupancy rates (1 - 0.32/0.24/0.18)
const STAR_BASELINE_CELLS: readonly [number, number, number] = [3600, 10816, 36864];
const STAR_BASELINE_OCCUPANCY: readonly [number, number, number] = [0.68, 0.76, 0.82];
const BASELINE_TOTAL_STARS =
  STAR_BASELINE_CELLS[0] * STAR_BASELINE_OCCUPANCY[0] +
  STAR_BASELINE_CELLS[1] * STAR_BASELINE_OCCUPANCY[1] +
  STAR_BASELINE_CELLS[2] * STAR_BASELINE_OCCUPANCY[2];

/**
 * Computes per-tier `[0, 1]` star occupancy probabilities for `(heroFolk, sparkleBurst, pinpointDot)`
 * given a total density multiplier (`1.0` = legacy full sky, `0.5` = 50% fewer stars) and relative tier weights.
 */
export function computeStarTierOccupancies(
  totalDensity = STAR_TOTAL_DENSITY,
  proportions: StarTypeProportions = STAR_TYPE_PROPORTIONS,
): [number, number, number] {
  if (!Number.isFinite(totalDensity) || totalDensity <= 0) {
    return [0, 0, 0];
  }

  const w0 = Number.isFinite(proportions.heroFolk) ? Math.max(0, proportions.heroFolk) : 0;
  const w1 = Number.isFinite(proportions.sparkleBurst) ? Math.max(0, proportions.sparkleBurst) : 0;
  const w2 = Number.isFinite(proportions.pinpointDot) ? Math.max(0, proportions.pinpointDot) : 0;
  const weightSum = w0 + w1 + w2;
  if (weightSum <= 0) {
    return [0, 0, 0];
  }

  const p0 = w0 / weightSum;
  const p1 = w1 / weightSum;
  const p2 = w2 / weightSum;
  const targetTotal = BASELINE_TOTAL_STARS * totalDensity;

  return [
    clamp((targetTotal * p0) / STAR_BASELINE_CELLS[0], 0, 1),
    clamp((targetTotal * p1) / STAR_BASELINE_CELLS[1], 0, 1),
    clamp((targetTotal * p2) / STAR_BASELINE_CELLS[2], 0, 1),
  ];
}

const SKY_DOME_VERTEX_SHADER = /* glsl */ `
varying vec3 vLocalDir;

void main() {
  vLocalDir = normalize(position);
  vec4 clipPos = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = vec4(clipPos.xy, clipPos.w, clipPos.w);
}
`;

const SKY_DOME_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uFogColor;
uniform vec3 uSkyBottom;
uniform vec3 uSkyTop;
uniform vec3 uSunColor;
uniform vec3 uSunDir;
uniform float uBlizzardDim;
uniform sampler2D uCloudTex;
uniform float uSkyTime;
uniform float uNightProgress;
uniform float uCloudDriftSpeed;
uniform vec3 uStarTierOccupancy;

varying vec3 vLocalDir;

vec4 skyHash24(vec2 p) {
  vec4 p4 = fract(vec4(p.xyxy) * vec4(0.1031, 0.1030, 0.0973, 0.1099));
  p4 += dot(p4, p4.wzxy + 33.33);
  return fract((p4.xxyz + p4.yzzw) * p4.zywx);
}

mediump float evalFolkStarShape(vec2 d, float radiusRad, mediump float diagStrength) {
  mediump vec2 ad = abs(d) / max(1e-5, radiusRad);
  if (max(ad.x, ad.y) > 1.0) {
    return 0.0;
  }
  mediump float core = exp(-dot(ad, ad) * 14.0);
  mediump float axisX = exp(-ad.y * 12.0) * smoothstep(1.0, 0.06, ad.x);
  mediump float axisY = exp(-ad.x * 12.0) * smoothstep(1.0, 0.06, ad.y);
  mediump float diagVal = 0.0;
  if (diagStrength > 0.001) {
    float invRDiag = 1.0 / max(1e-5, radiusRad * 0.62);
    mediump float dRotX = abs(d.x + d.y) * 0.70710678 * invRDiag;
    mediump float dRotY = abs(d.x - d.y) * 0.70710678 * invRDiag;
    mediump float diagA = exp(-dRotY * 11.0) * smoothstep(1.0, 0.08, dRotX);
    mediump float diagB = exp(-dRotX * 11.0) * smoothstep(1.0, 0.08, dRotY);
    diagVal = max(diagA, diagB) * diagStrength;
  }
  return clamp(core + max(axisX, axisY) * 0.92 + diagVal, 0.0, 1.35);
}

mediump vec3 evalStarTier(
  float uAz,
  float lat,
  float rows,
  float tierSeed,
  float minThresh,
  float maxThresh,
  mediump float nightP,
  float elevAdvantage,
  float baseRadiusRad,
  float tierMode,
  float skyTime,
  float occupancy
) {
  float rowHeightRad = 3.14159265 / rows;
  float cellV = (lat + 1.57079633) / rowHeightRad;
  float row = floor(cellV);
  float fV = fract(cellV);

  float rowCenterLat = -1.57079633 + (row + 0.5) * rowHeightRad;
  float cosLat = max(0.18, cos(rowCenterLat));
  float cols = max(8.0, floor(rows * 6.2831853 * cosLat + 0.5));
  float cellWidthRad = (6.2831853 * cosLat) / cols;

  float cellU = uAz * cols;
  float col = mod(floor(cellU), cols);
  float fU = fract(cellU);

  vec4 h = skyHash24(vec2(col + tierSeed * 17.0, row + tierSeed * 31.0));
  vec2 jitter = vec2(0.24 + h.x * 0.52, 0.24 + h.y * 0.52);
  vec2 d = vec2((fU - jitter.x) * cellWidthRad, (fV - jitter.y) * rowHeightRad);

  mediump float threshold = mix(minThresh, maxThresh, h.z);
  mediump float reveal = smoothstep(threshold - 0.10, threshold + 0.08, nightP + elevAdvantage);
  if (reveal <= 0.001 || occupancy <= 0.0) {
    return vec3(0.0);
  }

  // Decorrelate occupancy gate from h.w so changing density never skews size/color/subtype distributions
  float occRoll = fract(h.x * 13.37 + h.y * 7.91 + h.z * 3.13);
  mediump float occGate = step(1.0 - clamp(occupancy, 0.0, 1.0), occRoll);
  if (occGate <= 0.0) {
    return vec3(0.0);
  }

  mediump float intensity = 0.0;
  mediump vec3 starColor = vec3(0.94, 0.97, 1.0);

  if (tierMode < 0.5) {
    // Tier 1: Hero 4-point & 8-point folk-art stars in warm storybook gold & crisp white (linear RGB)
    mediump float diag = h.w > 0.68 ? 0.58 : 0.0;
    float radius = baseRadiusRad * (0.82 + 0.42 * h.w);
    intensity = evalFolkStarShape(d, radius, diag) * occGate * 1.05;
    starColor = mix(vec3(0.89, 0.94, 1.0), vec3(1.0, 0.68, 0.18), step(0.55, fract(h.w * 7.13)));
  } else if (tierMode < 1.5) {
    // Tier 2: Crisp 4-point & 6-point sparkle / snowflake bursts
    mediump float diag = h.w > 0.62 ? 0.44 : 0.0;
    float radius = baseRadiusRad * (0.78 + 0.45 * h.w);
    intensity = evalFolkStarShape(d, radius, diag) * occGate * 0.85;
    starColor = mix(vec3(0.30, 0.58, 0.95), vec3(0.96, 0.78, 0.34), step(0.45, fract(h.w * 11.7)));
  } else {
    // Tier 3: Fine pinpoint star dots forming the deep night sky canopy
    float pinRad = baseRadiusRad * (0.68 + 0.55 * h.w);
    float distSq = dot(d, d);
    if (distSq >= pinRad * pinRad) {
      return vec3(0.0);
    }
    intensity = smoothstep(pinRad, pinRad * 0.22, sqrt(distSq)) * occGate * 0.72;
    starColor = mix(vec3(0.44, 0.68, 0.98), vec3(0.98, 0.84, 0.48), step(0.72, fract(h.w * 5.9)));
  }

  if (intensity <= 0.001) {
    return vec3(0.0);
  }
  mediump float twinkle = 0.78 + 0.22 * sin(skyTime * (1.7 + h.w * 2.4) + h.z * 43.0 + h.x * 19.0);
  return starColor * (intensity * reveal * twinkle);
}

void main() {
  vec3 dir = normalize(vLocalDir);
  float elev = dir.y;
  mediump float nightP = clamp(uNightProgress, 0.0, 1.0);
  mediump float clearSky = clamp(1.0 - uBlizzardDim * 1.35, 0.0, 1.0);

  // Calibrated vertical sky gradient: pale horizon blending smoothly into vibrant cerulean / twilight / midnight
  mediump float horizonToBottom = smoothstep(-0.28, -0.15, elev);
  mediump float bottomToTop = smoothstep(-0.16, 0.07, elev);
  mediump float zenithDeepen = smoothstep(0.14, 0.62, elev);

  mediump vec3 skyCol = mix(uFogColor, uSkyBottom, horizonToBottom);
  skyCol = mix(skyCol, uSkyTop, bottomToTop);
  skyCol *= mix(1.0, 0.84, zenithDeepen);

  // Subtle daytime sun halo + disc aligned with directional sun light (fades smoothly into night)
  vec3 sunDir = normalize(uSunDir);
  mediump float sunDot = max(dot(dir, sunDir), 0.0);
  mediump float sunFade = clamp(1.0 - nightP * 1.9, 0.0, 1.0);
  mediump float aboveHorizon = smoothstep(-0.16, -0.02, elev);

  if (sunFade > 0.002 && clearSky > 0.002 && aboveHorizon > 0.002) {
    mediump float sd2 = sunDot * sunDot;
    mediump float sd4 = sd2 * sd2;
    mediump float sd8 = sd4 * sd4;
    mediump float sd16 = sd8 * sd8;
    mediump float sd32 = sd16 * sd16;
    mediump float outerHalo = sd8 * sd2 * 0.16;
    mediump float innerHalo = sd32 * sd32 * 0.28;
    mediump float sunDisc = smoothstep(0.9968, 0.9989, sunDot) * 0.58;
    mediump vec3 sunWarm = mix(uSunColor, vec3(1.0, 0.98, 0.90), 0.45);
    skyCol += sunWarm * (outerHalo + innerHalo + sunDisc) * clearSky * sunFade * aboveHorizon;
  }

  bool inCloudElev = elev > -0.24 && elev < 0.52;
  bool needStars = nightP > 0.08 && elev > -0.29;
  mediump float cloudAlpha = 0.0;
  mediump vec3 cloudCol = vec3(0.0);
  mediump vec3 starAccum = vec3(0.0);
  if (inCloudElev || needStars) {
    // Panoramic 1:1 isotropic spherical projection (180 deg across 2048px == 45 deg across 512px -> zero circular squash!)
    float horizLen = length(vec2(dir.x, dir.z));
    float az = horizLen > 1e-4 ? atan(dir.x, -dir.z) : 0.0;
    float baseU = az * 0.159154943 + 0.5;
    float lat = asin(clamp(elev, -1.0, 1.0));

    if (inCloudElev) {
      float vSkyBand = (lat + 0.2443461) / 0.78539816;
      mediump float bandMask = smoothstep(-0.24, -0.15, lat) * (1.0 - smoothstep(0.42, 0.54, lat));
      if (bandMask > 0.002) {
        float uCloud = fract(baseU * 2.0 + 0.5 + uSkyTime * uCloudDriftSpeed);
        mediump vec4 cloudSample = texture2D(uCloudTex, vec2(uCloud, clamp(vSkyBand, 0.0, 1.0)));
        if (cloudSample.a > 0.002) {
          mediump vec3 cloudModDay = vec3(1.0);
          mediump vec3 cloudModDusk = vec3(0.46, 0.46, 0.72);
          mediump vec3 cloudModNight = vec3(0.024, 0.082, 0.205);
          mediump vec3 cloudMod = nightP < 0.46
            ? mix(cloudModDay, cloudModDusk, nightP / 0.46)
            : mix(cloudModDusk, cloudModNight, (nightP - 0.46) / 0.54);
          mediump vec3 cloudSrgb = clamp(cloudSample.rgb / cloudSample.a, 0.0, 1.0);
          mediump vec3 cloudLinear = cloudSrgb * (cloudSrgb * (cloudSrgb * 0.305306011 + 0.682171111) + 0.012522878);
          cloudCol = cloudLinear * cloudMod;
          cloudAlpha = cloudSample.a * bandMask * mix(0.96, 0.48, smoothstep(0.32, 1.0, nightP)) * (1.0 - uBlizzardDim * 0.62);
        }
      }
    }

    if (needStars) {
      float elevAdvantage = clamp((elev + 0.16) * 0.22, 0.0, 0.15);
      starAccum += evalStarTier(baseU, lat, 30.0, 1.0, 0.14, 0.68, nightP, elevAdvantage, 0.0135, 0.0, uSkyTime, uStarTierOccupancy.x);
      starAccum += evalStarTier(baseU, lat, 52.0, 2.0, 0.24, 0.84, nightP, elevAdvantage, 0.0085, 1.0, uSkyTime, uStarTierOccupancy.y);
      starAccum += evalStarTier(baseU, lat, 96.0, 3.0, 0.32, 0.96, nightP, elevAdvantage, 0.0028, 2.0, uSkyTime, uStarTierOccupancy.z);

      mediump float starElevMask = smoothstep(-0.26, -0.12, elev);
      mediump float starOcc = (1.0 - cloudAlpha * 0.88) * (1.0 - uBlizzardDim * 0.88);
      starAccum *= starElevMask * starOcc;
    }
  }

  skyCol = mix(skyCol, cloudCol, cloudAlpha);
  skyCol += starAccum;

  // Softly veil sky toward overcast fog haze during blizzards
  skyCol = mix(skyCol, uFogColor * 0.96, clamp(uBlizzardDim * 0.42, 0.0, 0.45));

  gl_FragColor = vec4(skyCol, 1.0);
  #include <colorspace_fragment>
}
`;

export interface SkyDomeUniforms {
  readonly uFogColor: { value: THREE.Color };
  readonly uSkyBottom: { value: THREE.Color };
  readonly uSkyTop: { value: THREE.Color };
  readonly uSunColor: { value: THREE.Color };
  readonly uSunDir: { value: THREE.Vector3 };
  readonly uBlizzardDim: { value: number };
  readonly uCloudTex: { value: THREE.Texture };
  readonly uSkyTime: { value: number };
  readonly uNightProgress: { value: number };
  readonly uCloudDriftSpeed: { value: number };
  readonly uStarTierOccupancy: { value: THREE.Vector3 };
}

/**
 * Camera-centered storybook gradient sky dome blending `fogColor` -> `StagePalette.skyBottom` ->
 * `StagePalette.skyTop` with seamlessly wrapping stylized clouds drifting gently
 * right-to-left, and a progressive multi-tier folk-art starfield across day -> twilight -> night.
 */
export class SkyDome {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  readonly uniforms: SkyDomeUniforms;

  private readonly gfx: GraphicsUtils;

  constructor(gfx: GraphicsUtils, scene: THREE.Scene) {
    this.gfx = gfx;

    const palette = STAGE_SUNNY_BLUE.palette;
    const { cloudTex } = createFolkSkyTextures(gfx);
    const [o0, o1, o2] = computeStarTierOccupancies(STAR_TOTAL_DENSITY, STAR_TYPE_PROPORTIONS);

    this.uniforms = {
      uFogColor: { value: new THREE.Color(palette.fogColor) },
      uSkyBottom: { value: new THREE.Color(palette.skyBottom) },
      uSkyTop: { value: new THREE.Color(palette.skyTop) },
      uSunColor: { value: new THREE.Color(palette.sunColor) },
      uSunDir: { value: new THREE.Vector3(35, 65, 40).normalize() },
      uBlizzardDim: { value: 0 },
      uCloudTex: { value: cloudTex },
      uSkyTime: { value: 0 },
      uNightProgress: { value: 0 },
      uCloudDriftSpeed: { value: DEFAULT_CLOUD_DRIFT_SPEED },
      uStarTierOccupancy: { value: new THREE.Vector3(o0, o1, o2) },
    };

    const geometry = new THREE.SphereGeometry(SKY_DOME_RADIUS_M, 32, 18);
    geometry.name = 'SkyDomeGeometry';
    gfx.markAsCache(geometry, 'SkyDomeGeometry');

    this.material = new THREE.ShaderMaterial({
      name: 'SkyDomeMaterial',
      uniforms: this.uniforms as unknown as Record<string, THREE.IUniform>,
      vertexShader: SKY_DOME_VERTEX_SHADER,
      fragmentShader: SKY_DOME_FRAGMENT_SHADER,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: true,
      depthFunc: THREE.LessEqualDepth,
      fog: false,
      toneMapped: false,
    });
    gfx.markAsCache(this.material, 'SkyDomeMaterial');

    this.mesh = gfx.createMesh(geometry, this.material, 'SkyDomeMesh');
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1000;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    scene.add(this.mesh);
  }

  /**
   * Centers the sky dome on `camera.position` and copies smoothly transitioned palette
   * colors, sun vector, day->night progress `[0, 1]`, and drift clock with zero heap allocations.
   */
  sync(
    camera: THREE.Camera,
    fogColor: THREE.Color,
    skyBottomColor: THREE.Color,
    skyTopColor: THREE.Color,
    sunColor: THREE.Color,
    sunDirX: number,
    sunDirY: number,
    sunDirZ: number,
    blizzardDim: number,
    nightProgress = 0,
    skyTimeSec = 0,
  ): void {
    this.mesh.position.copy(camera.position);
    this.uniforms.uFogColor.value.copy(fogColor);
    this.uniforms.uSkyBottom.value.copy(skyBottomColor);
    this.uniforms.uSkyTop.value.copy(skyTopColor);
    this.uniforms.uSunColor.value.copy(sunColor);
    this.uniforms.uSunDir.value.set(sunDirX, sunDirY, sunDirZ);
    this.uniforms.uBlizzardDim.value = blizzardDim;
    this.uniforms.uNightProgress.value = clamp(nightProgress, 0, 1);
    this.uniforms.uSkyTime.value = Number.isFinite(skyTimeSec) ? skyTimeSec : 0;
  }

  dispose(): void {
    this.gfx.disposeObject(this.mesh);
  }
}
