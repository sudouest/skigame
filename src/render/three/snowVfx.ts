/// <reference types="vite/client" />
import * as THREE from 'three';
import { getStageDef, STAGE_SUNNY_BLUE } from '../../content/stages';
import type { WeatherPrecipitationStyle } from '../../content/types';
import { clamp, lerp, smootherstep } from '../../core/math';
import { SeededRng } from '../../core/rng';
import type { ReadonlySimState } from '../../sim/contracts';
import snowSpritesUrl from './assets/snowSprites.png';
import type { GraphicsUtils } from './graphicsUtils';
import { dilateAtlasEdges } from './spriteAtlas';
import type { SharedLightingUniforms } from './toonMaterials';

export const MAX_SNOW_PARTICLES = 720;
export const MAX_SPINDRIFT_PARTICLES = 72;

export const SNOW_ATLAS_WIDTH = 512;
export const SNOW_ATLAS_HEIGHT = 512;
export const SNOW_ATLAS_COLS = 2;
export const SNOW_ATLAS_ROWS = 2;
export const SNOW_ATLAS_CELL_PAD_PX = 4;

const HEADLESS_FALLBACK_ATLAS_SIZE = 64;

const BOX_W = 36;
const BOX_H = 18;
const BOX_D = 36;
const FORWARD_CENTER_BIAS_M = 11;
const MIN_FOG_DISTANCE_M = 65;

const SPINDRIFT_BOX_W = 44;
const SPINDRIFT_BOX_D = 46;
const SPINDRIFT_FORWARD_BIAS_M = 12;
const SPINDRIFT_MIN_HOVER_M = 0.25;
const SPINDRIFT_MAX_HOVER_M = 1.4;

const MAX_CAM_VELOCITY_MPS = 55;
const TELEPORT_JUMP_M = 40;

export type SnowSpriteCell = 'snowflake' | 'starGlint' | 'snowPuff' | 'spindriftCurl';
export type SnowStyleId = WeatherPrecipitationStyle;

export interface SnowSpriteUvRect {
  readonly uOffset: number;
  readonly vOffset: number;
  readonly uScale: number;
  readonly vScale: number;
}

const SNOW_PAD_UV = SNOW_ATLAS_CELL_PAD_PX / SNOW_ATLAS_WIDTH;
const SNOW_CELL_UV = 0.5 - SNOW_PAD_UV * 2;

/**
 * Disjoint 2×2 sprite UV sub-rects for `snowSprites.png` (`flipY = false`, vertically flipped
 * DataTexture rows so PNG row 0 sits at `v in [0.5, 1]` and row 1 sits at `v in [0, 0.5]`),
 * inset by 4 texels per cell to eliminate cross-cell mip/bilinear bleed.
 */
export const SNOW_SPRITE_UV_RECTS: Readonly<Record<SnowSpriteCell, SnowSpriteUvRect>> = {
  // (0, 0) Top-left: crisp Nordic paper-cut 6-point snowflake
  snowflake: {
    uOffset: SNOW_PAD_UV,
    vOffset: 0.5 + SNOW_PAD_UV,
    uScale: SNOW_CELL_UV,
    vScale: SNOW_CELL_UV,
  },
  // (1, 0) Top-right: 4-point warm folk diamond-dust star glint
  starGlint: {
    uOffset: 0.5 + SNOW_PAD_UV,
    vOffset: 0.5 + SNOW_PAD_UV,
    uScale: SNOW_CELL_UV,
    vScale: SNOW_CELL_UV,
  },
  // (0, 1) Bottom-left: simple soft gouache snow pellet with subtle slate-blue edge (#6c86a3)
  snowPuff: {
    uOffset: SNOW_PAD_UV,
    vOffset: SNOW_PAD_UV,
    uScale: SNOW_CELL_UV,
    vScale: SNOW_CELL_UV,
  },
  // (1, 1) Bottom-right: sweeping calligraphic spindrift / snow-gust curl
  spindriftCurl: {
    uOffset: 0.5 + SNOW_PAD_UV,
    vOffset: SNOW_PAD_UV,
    uScale: SNOW_CELL_UV,
    vScale: SNOW_CELL_UV,
  },
};

const _mat4 = new THREE.Matrix4();
const _camForward = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _camUp = new THREE.Vector3();
const _color = new THREE.Color();
const _stageFog = new THREE.Color();
const _stageSky = new THREE.Color();
const _stageSkyTop = new THREE.Color();
const _stageShadowSnow = new THREE.Color();
const _stageCliff = new THREE.Color();
const _stageSun = new THREE.Color();
const _stageAmbient = new THREE.Color();
const _stormFogTint = new THREE.Color('#9db4c8');
const _stormSkyTint = new THREE.Color('#647b94');
const _stormSkyTopTint = new THREE.Color('#354861');
const _stormShadowSnowTint = new THREE.Color('#7a95b3');
const _whiteoutFog = new THREE.Color('#e6f2fa');
const _whiteoutSky = new THREE.Color('#eef6fc');
const _whiteoutSkyTop = new THREE.Color('#cce2f3');
const _whiteoutShadowSnow = new THREE.Color('#b6d0e6');
const _whiteoutSun = new THREE.Color('#f9fcff');
const _whiteoutAmbient = new THREE.Color('#d6e9f7');
const _whiteoutNightFog = new THREE.Color('#1c3a60');
const _whiteoutNightSky = new THREE.Color('#20416a');
const _whiteoutNightSkyTop = new THREE.Color('#0e2444');
const _whiteoutNightShadowSnow = new THREE.Color('#2d4c75');
const _whiteoutNightSun = new THREE.Color('#9ac0e8');
const _whiteoutNightAmbient = new THREE.Color('#2b4a73');
const _whiteoutMixFog = new THREE.Color();
const _whiteoutMixSky = new THREE.Color();
const _whiteoutMixSkyTop = new THREE.Color();
const _whiteoutMixShadow = new THREE.Color();
const _whiteoutMixSun = new THREE.Color();
const _whiteoutMixAmbient = new THREE.Color();
const _snowDayColor = new THREE.Color('#ffffff');
const _snowNightColor = new THREE.Color('#86add6');
const _biomeTarget = new THREE.Color();

interface NightSkyWaypoint {
  readonly progress: number;
  readonly fog: THREE.Color;
  readonly skyBottom: THREE.Color;
  readonly skyTop: THREE.Color;
  readonly shadowSnow: THREE.Color;
  readonly sun: THREE.Color;
  readonly ambient: THREE.Color;
}

// 5-panel storybook folk-tale day -> violet twilight -> starry midnight progression (Concept Art Image 2)
const NIGHT_SKY_WAYPOINTS: readonly NightSkyWaypoint[] = [
  {
    progress: 0.22,
    fog: new THREE.Color('#bcc0dc'),
    skyBottom: new THREE.Color('#a99ac7'),
    skyTop: new THREE.Color('#5a84aa'),
    shadowSnow: new THREE.Color('#98a4cc'),
    sun: new THREE.Color('#f4e5e8'),
    ambient: new THREE.Color('#8ea1c9'),
  },
  {
    progress: 0.44,
    fog: new THREE.Color('#8e8db9'),
    skyBottom: new THREE.Color('#9286bf'),
    skyTop: new THREE.Color('#384c80'),
    shadowSnow: new THREE.Color('#7c82b4'),
    sun: new THREE.Color('#d6cff0'),
    ambient: new THREE.Color('#737db0'),
  },
  {
    progress: 0.68,
    fog: new THREE.Color('#3a628e'),
    skyBottom: new THREE.Color('#4474a6'),
    skyTop: new THREE.Color('#193c70'),
    shadowSnow: new THREE.Color('#5477a6'),
    sun: new THREE.Color('#b7d4f2'),
    ambient: new THREE.Color('#52729e'),
  },
  {
    progress: 0.85,
    fog: new THREE.Color('#1d3f66'),
    skyBottom: new THREE.Color('#204a76'),
    skyTop: new THREE.Color('#0d274a'),
    shadowSnow: new THREE.Color('#446590'),
    sun: new THREE.Color('#a8caee'),
    ambient: new THREE.Color('#44638c'),
  },
  {
    progress: 1.0,
    fog: new THREE.Color('#183559'),
    skyBottom: new THREE.Color('#16365e'),
    skyTop: new THREE.Color('#081936'),
    shadowSnow: new THREE.Color('#3b5982'),
    sun: new THREE.Color('#9fc4eb'),
    ambient: new THREE.Color('#3c5a82'),
  },
];

function applyDayToNightProgression(sunsetP: number): void {
  const p = clamp(sunsetP, 0, 1);
  if (p <= NIGHT_SKY_WAYPOINTS[0]!.progress) {
    const first = NIGHT_SKY_WAYPOINTS[0]!;
    const u = p / first.progress;
    _stageFog.lerp(first.fog, u);
    _stageSky.lerp(first.skyBottom, u);
    _stageSkyTop.lerp(first.skyTop, u);
    _stageShadowSnow.lerp(first.shadowSnow, u);
    _stageSun.lerp(first.sun, u);
    _stageAmbient.lerp(first.ambient, u);
    return;
  }

  for (let i = 1; i < NIGHT_SKY_WAYPOINTS.length; i++) {
    const prev = NIGHT_SKY_WAYPOINTS[i - 1]!;
    const next = NIGHT_SKY_WAYPOINTS[i]!;
    if (p <= next.progress || i === NIGHT_SKY_WAYPOINTS.length - 1) {
      const span = Math.max(1e-4, next.progress - prev.progress);
      const u = clamp((p - prev.progress) / span, 0, 1);
      _stageFog.copy(prev.fog).lerp(next.fog, u);
      _stageSky.copy(prev.skyBottom).lerp(next.skyBottom, u);
      _stageSkyTop.copy(prev.skyTop).lerp(next.skyTop, u);
      _stageShadowSnow.copy(prev.shadowSnow).lerp(next.shadowSnow, u);
      _stageSun.copy(prev.sun).lerp(next.sun, u);
      _stageAmbient.copy(prev.ambient).lerp(next.ambient, u);
      return;
    }
  }
}

function wrapModulo(val: number, span: number): number {
  const half = span * 0.5;
  return ((((val + half) % span) + span) % span) - half;
}

/**
 * Resolves the storybook snowfall style (`'sunny' | 'crisp' | 'blizzard'`) from active weather,
 * stage definition, and whiteout transition intensity.
 */
export function resolveSnowStyleId(simState: ReadonlySimState, whiteout = 0): SnowStyleId {
  const weather = simState.activeWeather;
  if (
    whiteout > 0.12 ||
    weather.blizzardEnabled ||
    weather.blizzardIntensity > 0.35 ||
    weather.profileId === 'weather_blizzard' ||
    weather.blizzardDim >= 0.28
  ) {
    return 'blizzard';
  }
  if (weather.profileId === 'weather_crisp_mountain') {
    return 'crisp';
  }

  const stageDef = getStageDef(simState.activeStageId) ?? STAGE_SUNNY_BLUE;
  const stageStyle = stageDef.weather.precipitationStyle;
  if (stageStyle === 'blizzard' || stageDef.weather.id === 'weather_blizzard') {
    return 'blizzard';
  }
  if (stageStyle === 'crisp' || stageDef.weather.id === 'weather_crisp_mountain') {
    return 'crisp';
  }
  return 'sunny';
}

function setPixel(
  data: Uint8Array,
  width: number,
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a: number,
): void {
  if (x < 0 || x >= width || y < 0 || y >= width) return;
  const idx = (y * width + x) * 4;
  if (a > data[idx + 3]!) {
    data[idx] = r;
    data[idx + 1] = g;
    data[idx + 2] = b;
    data[idx + 3] = a;
  }
}

/**
 * Synthesizes a compact Node/headless-safe 2×2 RGBA8 procedural weather atlas (`flipY = false`)
 * containing a 6-point snowflake, 4-point warm diamond-dust glint, slate-rimmed snow puff,
 * and horizontal spindrift curl with a clean transparent outer border.
 */
function createHeadlessSnowAtlasData(size = HEADLESS_FALLBACK_ATLAS_SIZE): Uint8Array {
  const data = new Uint8Array(size * size * 4);
  const half = size >> 1;
  const margin = Math.max(2, Math.round(size / 32));
  const rad = half * 0.5 - margin;

  // Helper mapping PNG cell (col, row) with local coords [-1, 1] into flipped GL DataTexture coords
  const paintCell = (
    col: number,
    row: number,
    evalFn: (u: number, v: number) => [number, number, number, number] | null,
  ): void => {
    const ox = col * half;
    const pngOy = row * half;
    for (let ly = margin; ly < half - margin; ly++) {
      for (let lx = margin; lx < half - margin; lx++) {
        const u = (lx - half * 0.5) / rad;
        const v = (ly - half * 0.5) / rad;
        const rgba = evalFn(u, v);
        if (!rgba || rgba[3] <= 0) continue;
        const pngY = pngOy + ly;
        const glY = size - 1 - pngY;
        setPixel(data, size, ox + lx, glY, rgba[0], rgba[1], rgba[2], rgba[3]);
      }
    }
  };

  // (0, 0) 6-point Nordic snowflake
  paintCell(0, 0, (u, v) => {
    const r = Math.hypot(u, v);
    if (r > 0.96) return null;
    const ang = Math.atan2(v, u);
    const sector = ((ang % (Math.PI / 3)) + Math.PI / 3) % (Math.PI / 3);
    const dAxis = Math.abs(sector - Math.PI / 6);
    const armDist = r * Math.sin(dAxis);
    const branch = Math.abs((r - 0.52) * 0.7 - Math.abs(dAxis - 0.25) * 0.6);
    if (armDist < 0.14 || (r > 0.28 && r < 0.85 && branch < 0.08)) {
      const edge = armDist > 0.09 ? 1 : 0;
      return edge ? [124, 152, 182, 235] : [248, 252, 255, 255];
    }
    return null;
  });

  // (1, 0) 4-point warm diamond-dust star glint
  paintCell(1, 0, (u, v) => {
    const ax = Math.abs(u);
    const ay = Math.abs(v);
    const star = Math.pow(ax, 0.55) + Math.pow(ay, 0.55);
    if (star > 1.0) return null;
    const core = clamp(1 - star, 0, 1);
    const r = 255;
    const g = Math.round(lerp(226, 253, core));
    const b = Math.round(lerp(154, 242, core));
    const a = Math.round(clamp(core * 1.4, 0, 1) * 255);
    return [r, g, b, a];
  });

  // (0, 1) Simple soft radial snow pellet / fleck (no cloud lobes or swirls)
  paintCell(0, 1, (u, v) => {
    const r = Math.hypot(u, v);
    if (r > 0.88) return null;
    const t = clamp(r / 0.88, 0, 1);
    const soft = 1 - t * t * (3 - 2 * t);
    const a = Math.round(clamp(soft * 1.15, 0, 1) * 242);
    const rim = clamp((t - 0.55) / 0.45, 0, 1);
    return [
      Math.round(lerp(253, 148, rim)),
      Math.round(lerp(254, 174, rim)),
      Math.round(lerp(255, 202, rim)),
      a,
    ];
  });

  // (1, 1) Sweeping horizontal spindrift curl
  paintCell(1, 1, (u, v) => {
    const curveY = Math.sin(u * 2.4) * 0.24;
    const d = Math.abs(v - curveY);
    const thick = (1 - Math.abs(u) * 0.55) * 0.26;
    if (d > thick || Math.abs(u) > 0.95) return null;
    const edge = d / Math.max(0.01, thick);
    const a = Math.round(clamp((1 - edge * edge) * 1.15, 0, 1) * 235);
    return edge > 0.65 ? [108, 134, 163, a] : [244, 250, 255, a];
  });

  return data;
}

function drawBrowserFallbackSnowAtlas(ctx: CanvasRenderingContext2D): void {
  const half = SNOW_ATLAS_WIDTH * 0.5;
  ctx.save();
  ctx.clearRect(0, 0, SNOW_ATLAS_WIDTH, SNOW_ATLAS_HEIGHT);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // (0, 0) 6-point Nordic paper-cut snowflake
  {
    const cx = half * 0.5;
    const cy = half * 0.5;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.strokeStyle = '#6c86a3';
    ctx.lineWidth = 14;
    for (let i = 0; i < 6; i++) {
      ctx.rotate(Math.PI / 3);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -96);
      ctx.moveTo(0, -48);
      ctx.lineTo(-26, -72);
      ctx.moveTo(0, -48);
      ctx.lineTo(26, -72);
      ctx.stroke();
    }
    ctx.strokeStyle = '#f8fcff';
    ctx.lineWidth = 8;
    for (let i = 0; i < 6; i++) {
      ctx.rotate(Math.PI / 3);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -94);
      ctx.moveTo(0, -48);
      ctx.lineTo(-24, -70);
      ctx.moveTo(0, -48);
      ctx.lineTo(24, -70);
      ctx.stroke();
    }
    ctx.restore();
  }

  // (1, 0) 4-point warm folk diamond-dust star glint
  {
    const cx = half + half * 0.5;
    const cy = half * 0.5;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = '#ffe39a';
    ctx.beginPath();
    ctx.moveTo(0, -104);
    ctx.quadraticCurveTo(10, -16, 104, 0);
    ctx.quadraticCurveTo(10, 16, 0, 104);
    ctx.quadraticCurveTo(-10, 16, -104, 0);
    ctx.quadraticCurveTo(-10, -16, 0, -104);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#fffdf4';
    ctx.beginPath();
    ctx.moveTo(0, -64);
    ctx.quadraticCurveTo(6, -10, 64, 0);
    ctx.quadraticCurveTo(6, 10, 0, 64);
    ctx.quadraticCurveTo(-6, 10, -64, 0);
    ctx.quadraticCurveTo(-6, -10, 0, -64);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // (0, 1) Simple soft radial snow pellet / fleck (no cloud lobes or swirls)
  {
    const cx = half * 0.5;
    const cy = half + half * 0.5;
    const grad = ctx.createRadialGradient(cx - 8, cy - 8, 8, cx, cy, 88);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
    grad.addColorStop(0.52, 'rgba(232, 244, 253, 0.92)');
    grad.addColorStop(0.78, 'rgba(148, 174, 202, 0.56)');
    grad.addColorStop(1, 'rgba(108, 134, 163, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, 88, 0, Math.PI * 2);
    ctx.fill();
  }

  // (1, 1) Sweeping calligraphic spindrift curl
  {
    const ox = half;
    const oy = half;
    const cx = ox + half * 0.5;
    const cy = oy + half * 0.5;
    ctx.strokeStyle = '#6c86a3';
    ctx.lineWidth = 22;
    ctx.beginPath();
    ctx.moveTo(cx - 102, cy + 12);
    ctx.bezierCurveTo(cx - 42, cy + 44, cx + 18, cy - 52, cx + 82, cy - 12);
    ctx.bezierCurveTo(cx + 104, cy + 4, cx + 96, cy + 38, cx + 64, cy + 32);
    ctx.stroke();

    ctx.strokeStyle = '#f6fbff';
    ctx.lineWidth = 13;
    ctx.stroke();
  }

  ctx.restore();
}

function uploadSnowCanvasToFlippedDataTexture(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dstPixels: Uint8Array,
  tex: THREE.DataTexture,
): void {
  const imgData = ctx.getImageData(0, 0, width, height);
  dilateAtlasEdges(imgData.data, width, height, 6);
  const rowBytes = width * 4;
  for (let sy = 0; sy < height; sy++) {
    const glY = height - 1 - sy;
    const srcStart = sy * rowBytes;
    const dstStart = glY * rowBytes;
    dstPixels.set(imgData.data.subarray(srcStart, srcStart + rowBytes), dstStart);
  }
  tex.needsUpdate = true;
}

function createSnowSpriteTexture(gfx: GraphicsUtils): THREE.DataTexture {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    const data = createHeadlessSnowAtlasData(HEADLESS_FALLBACK_ATLAS_SIZE);
    const fallback = new THREE.DataTexture(
      data,
      HEADLESS_FALLBACK_ATLAS_SIZE,
      HEADLESS_FALLBACK_ATLAS_SIZE,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    fallback.name = 'SnowSpritesFallbackTex';
    fallback.colorSpace = THREE.SRGBColorSpace;
    fallback.minFilter = THREE.LinearFilter;
    fallback.magFilter = THREE.LinearFilter;
    fallback.generateMipmaps = false;
    fallback.wrapS = THREE.ClampToEdgeWrapping;
    fallback.wrapT = THREE.ClampToEdgeWrapping;
    fallback.flipY = false;
    fallback.needsUpdate = true;
    gfx.markAsCache(fallback, 'SnowSpritesFallbackTex');
    return fallback;
  }

  const atlasPixels = new Uint8Array(SNOW_ATLAS_WIDTH * SNOW_ATLAS_HEIGHT * 4);
  const tex = new THREE.DataTexture(
    atlasPixels,
    SNOW_ATLAS_WIDTH,
    SNOW_ATLAS_HEIGHT,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  tex.name = 'SnowSpritesAtlasTex';
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.flipY = false;

  const canvas = document.createElement('canvas');
  canvas.width = SNOW_ATLAS_WIDTH;
  canvas.height = SNOW_ATLAS_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    drawBrowserFallbackSnowAtlas(ctx);
    uploadSnowCanvasToFlippedDataTexture(ctx, SNOW_ATLAS_WIDTH, SNOW_ATLAS_HEIGHT, atlasPixels, tex);
  } else {
    tex.needsUpdate = true;
  }

  let disposed = false;
  tex.addEventListener('dispose', () => {
    disposed = true;
  });

  const img = new Image();
  img.decoding = 'async';
  img.onload = () => {
    if (disposed || !ctx) return;
    ctx.clearRect(0, 0, SNOW_ATLAS_WIDTH, SNOW_ATLAS_HEIGHT);
    ctx.drawImage(img, 0, 0, SNOW_ATLAS_WIDTH, SNOW_ATLAS_HEIGHT);
    uploadSnowCanvasToFlippedDataTexture(ctx, SNOW_ATLAS_WIDTH, SNOW_ATLAS_HEIGHT, atlasPixels, tex);
  };
  img.onerror = () => {
    // Keep immediate procedural fallback atlas silently if image decode fails.
  };
  img.src = snowSpritesUrl;

  gfx.markAsCache(tex, 'SnowSpritesAtlasTex');
  return tex;
}

function patchSnowSpriteMaterial(mat: THREE.MeshBasicMaterial, cacheKey: string): void {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <uv_pars_vertex>',
        `#include <uv_pars_vertex>
attribute vec4 aUvRect;
attribute float aParticleAlpha;
varying float vParticleAlpha;`,
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
#ifdef USE_MAP
  vMapUv = uv * aUvRect.zw + aUvRect.xy;
#endif
vParticleAlpha = aParticleAlpha;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vParticleAlpha;`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
diffuseColor.a *= vParticleAlpha;`,
      );
  };
  mat.customProgramCacheKey = () => cacheKey;
}

/**
 * World-space toroidal storybook snow volume (`SnowVfxStreaks`, up to 720 camera-facing
 * apparent-velocity-aligned quads) + ground-skimming spindrift wisps (`SnowVfxSpindrift`,
 * up to 72 terrain-hugging calligraphic curls), backed by the 2×2 `snowSprites.png` atlas,
 * `FogExp2` (clamped >= 65m), and shared lighting/atmospheric uniforms.
 * Zero per-frame heap allocations inside `sync()` and seamless `WORLD_REBASED` continuity.
 */
export class SnowVfx {
  readonly instancedMesh: THREE.InstancedMesh;
  readonly spindriftMesh: THREE.InstancedMesh;
  readonly snowTexture: THREE.DataTexture;
  readonly fog: THREE.FogExp2;
  readonly skyBottomColor: THREE.Color;
  readonly skyTopColor: THREE.Color;

  // World-space snow particle pool
  private readonly px = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly py = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly pz = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly initLx = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly initLy = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly initLz = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly fallSpeed = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly sizeScale = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly phase = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly flutterFreq = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly spinSpeed = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly kindRand = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly snowUvRects = new Float32Array(MAX_SNOW_PARTICLES * 4);
  private readonly snowAlphas = new Float32Array(MAX_SNOW_PARTICLES);
  private readonly snowUvAttr: THREE.InstancedBufferAttribute;
  private readonly snowAlphaAttr: THREE.InstancedBufferAttribute;

  // World-space ground-skimming spindrift curl pool
  private readonly sdPx = new Float32Array(MAX_SPINDRIFT_PARTICLES);
  private readonly sdPy = new Float32Array(MAX_SPINDRIFT_PARTICLES);
  private readonly sdPz = new Float32Array(MAX_SPINDRIFT_PARTICLES);
  private readonly sdInitLx = new Float32Array(MAX_SPINDRIFT_PARTICLES);
  private readonly sdInitLz = new Float32Array(MAX_SPINDRIFT_PARTICLES);
  private readonly sdHoverM = new Float32Array(MAX_SPINDRIFT_PARTICLES);
  private readonly sdWidth = new Float32Array(MAX_SPINDRIFT_PARTICLES);
  private readonly sdHeight = new Float32Array(MAX_SPINDRIFT_PARTICLES);
  private readonly sdPhase = new Float32Array(MAX_SPINDRIFT_PARTICLES);
  private readonly sdFreq = new Float32Array(MAX_SPINDRIFT_PARTICLES);
  private readonly sdSpeedScale = new Float32Array(MAX_SPINDRIFT_PARTICLES);
  private readonly sdUvRects = new Float32Array(MAX_SPINDRIFT_PARTICLES * 4);
  private readonly sdAlphas = new Float32Array(MAX_SPINDRIFT_PARTICLES);
  private readonly sdUvAttr: THREE.InstancedBufferAttribute;
  private readonly sdAlphaAttr: THREE.InstancedBufferAttribute;

  private snapNextSync = true;
  private needsWorldSeed = true;
  private hasPrevCam = false;
  private prevCamX = 0;
  private prevCamY = 0;
  private prevCamZ = 0;
  private simTimeSec = 0;
  private currentStyle: SnowStyleId = 'sunny';

  private readonly gfx: GraphicsUtils;
  private readonly sharedUniforms: SharedLightingUniforms;
  private readonly scene: THREE.Scene;
  private readonly dirLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly backgroundColor: THREE.Color;
  private readonly snowMat: THREE.MeshBasicMaterial;
  private readonly spindriftMat: THREE.MeshBasicMaterial;

  constructor(
    gfx: GraphicsUtils,
    scene: THREE.Scene,
    dirLight: THREE.DirectionalLight,
    hemiLight: THREE.HemisphereLight,
    sharedUniforms: SharedLightingUniforms,
  ) {
    this.gfx = gfx;
    this.scene = scene;
    this.dirLight = dirLight;
    this.hemiLight = hemiLight;
    this.sharedUniforms = sharedUniforms;

    this.backgroundColor = new THREE.Color(STAGE_SUNNY_BLUE.palette.skyBottom);
    this.skyBottomColor = this.backgroundColor;
    this.skyTopColor = this.sharedUniforms.uSkyTopColor.value;
    this.scene.background = this.backgroundColor;

    this.fog = new THREE.FogExp2(STAGE_SUNNY_BLUE.palette.fogColor, 0.006);
    this.scene.fog = this.fog;

    this.snowTexture = createSnowSpriteTexture(gfx);

    // 1. World-space snow particle InstancedMesh ('SnowVfxStreaks')
    const quadGeo = new THREE.PlaneGeometry(1, 1);
    quadGeo.name = 'SnowStreakQuadGeo';
    this.snowUvAttr = new THREE.InstancedBufferAttribute(this.snowUvRects, 4);
    this.snowUvAttr.setUsage(THREE.DynamicDrawUsage);
    this.snowAlphaAttr = new THREE.InstancedBufferAttribute(this.snowAlphas, 1);
    this.snowAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    quadGeo.setAttribute('aUvRect', this.snowUvAttr);
    quadGeo.setAttribute('aParticleAlpha', this.snowAlphaAttr);
    gfx.markAsCache(quadGeo, 'SnowStreakQuadGeo');

    this.snowMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: this.snowTexture,
      transparent: true,
      opacity: 0.94,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.snowMat.name = 'SnowStreakMaterial';
    patchSnowSpriteMaterial(this.snowMat, 'snow-vfx-sprite-v1');
    gfx.markAsCache(this.snowMat, 'SnowStreakMaterial');

    this.instancedMesh = gfx.createInstancedMesh(
      quadGeo,
      this.snowMat,
      MAX_SNOW_PARTICLES,
      'SnowVfxStreaks',
    );
    this.instancedMesh.frustumCulled = false;
    this.instancedMesh.castShadow = false;
    this.instancedMesh.receiveShadow = false;
    this.instancedMesh.count = 0;

    // Pre-allocate instanceColor in constructor so sync() performs zero heap allocations.
    _color.setRGB(1, 1, 1);
    for (let i = 0; i < MAX_SNOW_PARTICLES; i++) {
      this.instancedMesh.setColorAt(i, _color);
    }
    if (this.instancedMesh.instanceColor) {
      this.instancedMesh.instanceColor.needsUpdate = true;
    }
    this.scene.add(this.instancedMesh);

    // 2. Ground-skimming spindrift curl InstancedMesh ('SnowVfxSpindrift')
    const spindriftGeo = new THREE.PlaneGeometry(1, 1);
    spindriftGeo.name = 'SnowSpindriftQuadGeo';
    this.sdUvAttr = new THREE.InstancedBufferAttribute(this.sdUvRects, 4);
    this.sdUvAttr.setUsage(THREE.DynamicDrawUsage);
    this.sdAlphaAttr = new THREE.InstancedBufferAttribute(this.sdAlphas, 1);
    this.sdAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    spindriftGeo.setAttribute('aUvRect', this.sdUvAttr);
    spindriftGeo.setAttribute('aParticleAlpha', this.sdAlphaAttr);
    gfx.markAsCache(spindriftGeo, 'SnowSpindriftQuadGeo');

    this.spindriftMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: this.snowTexture,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: true,
    });
    this.spindriftMat.name = 'SnowSpindriftMaterial';
    patchSnowSpriteMaterial(this.spindriftMat, 'snow-vfx-sprite-v1');
    gfx.markAsCache(this.spindriftMat, 'SnowSpindriftMaterial');

    this.spindriftMesh = gfx.createInstancedMesh(
      spindriftGeo,
      this.spindriftMat,
      MAX_SPINDRIFT_PARTICLES,
      'SnowVfxSpindrift',
    );
    this.spindriftMesh.frustumCulled = false;
    this.spindriftMesh.castShadow = false;
    this.spindriftMesh.receiveShadow = false;
    this.spindriftMesh.count = 0;

    for (let i = 0; i < MAX_SPINDRIFT_PARTICLES; i++) {
      this.spindriftMesh.setColorAt(i, _color);
    }
    if (this.spindriftMesh.instanceColor) {
      this.spindriftMesh.instanceColor.needsUpdate = true;
    }
    this.scene.add(this.spindriftMesh);

    // Deterministic seeded pool attributes
    const rng = new SeededRng(42019);
    const defaultRect = SNOW_SPRITE_UV_RECTS.snowflake;
    for (let i = 0; i < MAX_SNOW_PARTICLES; i++) {
      const lx = rng.nextRange(-BOX_W * 0.5, BOX_W * 0.5);
      const ly = rng.nextRange(-BOX_H * 0.5, BOX_H * 0.5);
      const lz = rng.nextRange(-BOX_D * 0.5, BOX_D * 0.5);
      this.initLx[i] = lx;
      this.initLy[i] = ly;
      this.initLz[i] = lz;
      this.px[i] = lx;
      this.py[i] = ly;
      this.pz[i] = lz;
      this.fallSpeed[i] = rng.nextRange(4.8, 9.4);
      this.sizeScale[i] = rng.nextRange(0.72, 1.32);
      this.phase[i] = rng.nextRange(0, Math.PI * 2);
      this.flutterFreq[i] = rng.nextRange(1.1, 2.7);
      this.spinSpeed[i] = rng.nextRange(-1.8, 1.8);
      this.kindRand[i] = rng.next();
      const uvIdx = i * 4;
      this.snowUvRects[uvIdx] = defaultRect.uOffset;
      this.snowUvRects[uvIdx + 1] = defaultRect.vOffset;
      this.snowUvRects[uvIdx + 2] = defaultRect.uScale;
      this.snowUvRects[uvIdx + 3] = defaultRect.vScale;
      this.snowAlphas[i] = 1;
    }

    const curlRect = SNOW_SPRITE_UV_RECTS.spindriftCurl;
    for (let i = 0; i < MAX_SPINDRIFT_PARTICLES; i++) {
      const lx = rng.nextRange(-SPINDRIFT_BOX_W * 0.5, SPINDRIFT_BOX_W * 0.5);
      const lz = rng.nextRange(-SPINDRIFT_BOX_D * 0.5, SPINDRIFT_BOX_D * 0.5);
      this.sdInitLx[i] = lx;
      this.sdInitLz[i] = lz;
      this.sdPx[i] = lx;
      this.sdPy[i] = 0.6;
      this.sdPz[i] = lz;
      this.sdHoverM[i] = rng.nextRange(0.38, 1.16);
      this.sdWidth[i] = rng.nextRange(1.9, 3.4);
      this.sdHeight[i] = rng.nextRange(1.1, 1.85);
      this.sdPhase[i] = rng.nextRange(0, Math.PI * 2);
      this.sdFreq[i] = rng.nextRange(0.9, 2.1);
      this.sdSpeedScale[i] = rng.nextRange(0.75, 1.25);
      const uvIdx = i * 4;
      this.sdUvRects[uvIdx] = curlRect.uOffset;
      this.sdUvRects[uvIdx + 1] = curlRect.vOffset;
      this.sdUvRects[uvIdx + 2] = curlRect.uScale;
      this.sdUvRects[uvIdx + 3] = curlRect.vScale;
      this.sdAlphas[i] = 0;
    }
  }

  get activeStyle(): SnowStyleId {
    return this.currentStyle;
  }

  reset(): void {
    this.snapNextSync = true;
    this.needsWorldSeed = true;
    this.hasPrevCam = false;
    this.simTimeSec = 0;
  }

  /**
   * Keeps world-space snow particles, spindrift curls, and tracked camera velocity
   * continuous across 128 m floating-origin rebases.
   */
  handleWorldRebased(deltaX: number, deltaY: number, deltaZ: number): void {
    for (let i = 0; i < MAX_SNOW_PARTICLES; i++) {
      this.px[i] = this.px[i]! - deltaX;
      this.py[i] = this.py[i]! - deltaY;
      this.pz[i] = this.pz[i]! - deltaZ;
    }
    for (let i = 0; i < MAX_SPINDRIFT_PARTICLES; i++) {
      this.sdPx[i] = this.sdPx[i]! - deltaX;
      this.sdPy[i] = this.sdPy[i]! - deltaY;
      this.sdPz[i] = this.sdPz[i]! - deltaZ;
    }
    if (this.hasPrevCam) {
      this.prevCamX -= deltaX;
      this.prevCamY -= deltaY;
      this.prevCamZ -= deltaZ;
    }
  }

  sync(
    simState: ReadonlySimState,
    camera: THREE.Camera,
    frameDtSec: number,
  ): void {
    const dt = Math.min(0.1, Math.max(0, frameDtSec));
    const snap = this.snapNextSync;
    if (!snap && dt <= 0) {
      return;
    }
    this.snapNextSync = false;
    if (dt > 0) {
      this.simTimeSec += dt;
    }

    const weather = simState.activeWeather;
    const stageDef = getStageDef(simState.activeStageId) ?? STAGE_SUNNY_BLUE;
    const palette = stageDef.palette;
    const blizzardDim = clamp(weather.blizzardDim, 0, 1);
    const lerpAlpha = snap ? 1 : 1 - Math.exp(-9.5 * dt);

    // 1. Update shared biome + blizzard dimming uniforms & FogExp2 (clamped >= 65m)
    _biomeTarget.set(palette.biomeTint);
    this.sharedUniforms.uBiomeTint.value.lerp(_biomeTarget, lerpAlpha);
    this.sharedUniforms.uBlizzardDim.value = blizzardDim;

    const clampedFogDist = Math.max(MIN_FOG_DISTANCE_M, weather.fogDistanceM);
    const tr = simState.campaign.transition;
    const whiteout =
      tr.theme === 'whiteout_angels' ? clamp(tr.whiteoutIntensity, 0, 1) : 0;
    const whiteoutDaylight =
      tr.theme === 'whiteout_angels' ? clamp(tr.whiteoutDaylight, 0, 1) : 1;
    const whiteoutCurve = smootherstep(0, 1, whiteout);
    const fogCurve = whiteout > 0.001 ? Math.pow(whiteout, 1.6) : 0;
    const effectiveFogDist =
      whiteout > 0.001 ? lerp(clampedFogDist, 10.0, fogCurve) : clampedFogDist;
    const targetDensity = 1.6 / effectiveFogDist;
    const fogAlpha = snap ? 1 : 1 - Math.exp(-(whiteout > 0.001 ? 14 : 6) * dt);
    this.fog.density += (targetDensity - this.fog.density) * fogAlpha;

    _stageFog.set(palette.fogColor);
    _stageSky.set(palette.skyBottom);
    _stageSkyTop.set(palette.skyTop);
    _stageShadowSnow.set(palette.shadowSnowTint);
    _stageCliff.set(palette.cliffColor);
    _stageSun.set(palette.sunColor);
    _stageAmbient.set(palette.ambientColor);

    const sunsetP = clamp(simState.sunsetProgress ?? 0, 0, 1);
    this.sharedUniforms.uNightProgress.value = sunsetP;
    if (sunsetP > 0.001) {
      applyDayToNightProgression(sunsetP);
    }

    if (blizzardDim > 0.001) {
      const dayWeight = 1 - sunsetP * 0.42;
      _stageFog.lerp(_stormFogTint, blizzardDim * 0.65 * dayWeight);
      _stageSky.lerp(_stormSkyTint, blizzardDim * 0.7 * dayWeight);
      _stageSkyTop.lerp(_stormSkyTopTint, blizzardDim * 0.72 * dayWeight);
      _stageShadowSnow.lerp(_stormShadowSnowTint, blizzardDim * 0.45);
    }

    if (whiteout > 0.001) {
      _whiteoutMixFog.copy(_whiteoutNightFog).lerp(_whiteoutFog, whiteoutDaylight);
      _whiteoutMixSky.copy(_whiteoutNightSky).lerp(_whiteoutSky, whiteoutDaylight);
      _whiteoutMixSkyTop.copy(_whiteoutNightSkyTop).lerp(_whiteoutSkyTop, whiteoutDaylight);
      _whiteoutMixShadow.copy(_whiteoutNightShadowSnow).lerp(_whiteoutShadowSnow, whiteoutDaylight);
      _whiteoutMixSun.copy(_whiteoutNightSun).lerp(_whiteoutSun, whiteoutDaylight);
      _whiteoutMixAmbient.copy(_whiteoutNightAmbient).lerp(_whiteoutAmbient, whiteoutDaylight);

      _stageFog.lerp(_whiteoutMixFog, whiteoutCurve);
      _stageSky.lerp(_whiteoutMixSky, whiteoutCurve);
      _stageSkyTop.lerp(_whiteoutMixSkyTop, whiteoutCurve);
      _stageShadowSnow.lerp(_whiteoutMixShadow, whiteoutCurve);
      _stageSun.lerp(_whiteoutMixSun, whiteoutCurve);
      _stageAmbient.lerp(_whiteoutMixAmbient, whiteoutCurve);
    }

    const colorAlpha = snap ? 1 : whiteout > 0.001 ? 1 - Math.exp(-16 * dt) : lerpAlpha;
    this.fog.color.lerp(_stageFog, colorAlpha);
    this.backgroundColor.lerp(_stageSky, colorAlpha);
    this.sharedUniforms.uSkyTopColor.value.lerp(_stageSkyTop, colorAlpha);
    this.sharedUniforms.uShadowSnowTint.value.lerp(_stageShadowSnow, colorAlpha);
    this.sharedUniforms.uCliffColor.value.lerp(_stageCliff, lerpAlpha);

    const baseDirIntensity = 1.15 * (1 - blizzardDim * 0.32) * (1 - sunsetP * 0.24);
    const baseHemiIntensity = 0.85 * (1 - blizzardDim * 0.25) * (1 - sunsetP * 0.18);
    const whiteoutDirTarget = lerp(0.86, 1.05, whiteoutDaylight);
    const whiteoutHemiTarget = lerp(0.68, 1.12, whiteoutDaylight);
    this.dirLight.color.lerp(_stageSun, colorAlpha);
    this.dirLight.intensity = lerp(baseDirIntensity, whiteoutDirTarget, whiteoutCurve);
    this.hemiLight.color.lerp(_stageSky, colorAlpha);
    this.hemiLight.groundColor.lerp(_stageAmbient, colorAlpha);
    this.hemiLight.intensity = lerp(baseHemiIntensity, whiteoutHemiTarget, whiteoutCurve);

    const nightSnowFactor = clamp(lerp(sunsetP, 1 - whiteoutDaylight, whiteoutCurve), 0, 1);
    this.snowMat.color.copy(_snowDayColor).lerp(_snowNightColor, nightSnowFactor);
    this.spindriftMat.color.copy(this.snowMat.color);

    // 2. Extract camera basis & apparent camera velocity (zero heap allocations)
    camera.updateMatrixWorld();
    camera.getWorldDirection(_camForward);
    const me = camera.matrixWorld.elements;
    _camRight.set(me[0]!, me[1]!, me[2]!).normalize();
    _camUp.set(me[4]!, me[5]!, me[6]!).normalize();

    const camPosX = camera.position.x;
    const camPosY = camera.position.y;
    const camPosZ = camera.position.z;

    let camVx = 0;
    let camVy = 0;
    let camVz = 0;
    if (this.hasPrevCam && dt > 1e-5) {
      const jumpX = camPosX - this.prevCamX;
      const jumpY = camPosY - this.prevCamY;
      const jumpZ = camPosZ - this.prevCamZ;
      const jumpDist = Math.hypot(jumpX, jumpY, jumpZ);
      if (jumpDist <= TELEPORT_JUMP_M) {
        camVx = jumpX / dt;
        camVy = jumpY / dt;
        camVz = jumpZ / dt;
        const speed = Math.hypot(camVx, camVy, camVz);
        if (speed > MAX_CAM_VELOCITY_MPS) {
          const inv = MAX_CAM_VELOCITY_MPS / speed;
          camVx *= inv;
          camVy *= inv;
          camVz *= inv;
        }
      }
    }
    this.prevCamX = camPosX;
    this.prevCamY = camPosY;
    this.prevCamZ = camPosZ;
    this.hasPrevCam = true;

    const centerX = camPosX + _camForward.x * FORWARD_CENTER_BIAS_M;
    const centerY = camPosY + _camForward.y * FORWARD_CENTER_BIAS_M;
    const centerZ = camPosZ + _camForward.z * FORWARD_CENTER_BIAS_M;

    const fwdXzLen = Math.hypot(_camForward.x, _camForward.z);
    const fwdXzX = fwdXzLen > 1e-4 ? _camForward.x / fwdXzLen : 0;
    const fwdXzZ = fwdXzLen > 1e-4 ? _camForward.z / fwdXzLen : -1;
    const sdCenterX = simState.currSkier.posX + fwdXzX * SPINDRIFT_FORWARD_BIAS_M;
    const sdCenterZ = simState.currSkier.posZ + fwdXzZ * SPINDRIFT_FORWARD_BIAS_M;

    if (this.needsWorldSeed) {
      this.needsWorldSeed = false;
      for (let i = 0; i < MAX_SNOW_PARTICLES; i++) {
        this.px[i] = centerX + this.initLx[i]!;
        this.py[i] = centerY + this.initLy[i]!;
        this.pz[i] = centerZ + this.initLz[i]!;
      }
      for (let i = 0; i < MAX_SPINDRIFT_PARTICLES; i++) {
        this.sdPx[i] = sdCenterX + this.sdInitLx[i]!;
        this.sdPz[i] = sdCenterZ + this.sdInitLz[i]!;
      }
    }

    // 3. Resolve stage-distinct snowfall style & counts
    const style = resolveSnowStyleId(simState, whiteout);
    this.currentStyle = style;

    const styleCountScale = style === 'sunny' ? 3.4 : style === 'crisp' ? 2.7 : 2.35;
    const baseSnowCount =
      weather.snowParticleCount > 0 ? Math.round(weather.snowParticleCount * styleCountScale) : 0;
    const targetCount = Math.min(
      MAX_SNOW_PARTICLES,
      Math.max(0, Math.round(baseSnowCount + 300 * whiteout)),
    );

    const aspect = (camera as THREE.PerspectiveCamera).isPerspectiveCamera
      ? clamp((camera as THREE.PerspectiveCamera).aspect, 0.4, 2.5)
      : 16 / 9;
    const portraitScale = 1 + clamp((1.0 - aspect) / 0.55, 0, 1) * 0.38;

    const baseWindX = weather.windLateral - _camRight.x * 16.5 * whiteout;
    const baseWindY = -_camRight.y * 16.5 * whiteout;
    const baseWindZ = -_camRight.z * 16.5 * whiteout;

    // 4. Update world-space toroidal snow volume
    if (targetCount > 0) {
      this.updateSnowParticles(
        targetCount,
        style,
        dt,
        blizzardDim,
        whiteout,
        portraitScale,
        camPosX,
        camPosY,
        camPosZ,
        camVx,
        camVy,
        camVz,
        centerX,
        centerY,
        centerZ,
        baseWindX,
        baseWindY,
        baseWindZ,
      );
    } else {
      this.instancedMesh.count = 0;
    }

    // 5. Update ground-skimming spindrift wisps
    this.updateSpindriftWisps(
      simState,
      style,
      dt,
      whiteout,
      portraitScale,
      camPosX,
      camPosY,
      camPosZ,
      sdCenterX,
      sdCenterZ,
      baseWindX,
      baseWindZ,
    );
  }

  private updateSnowParticles(
    targetCount: number,
    style: SnowStyleId,
    dt: number,
    blizzardDim: number,
    whiteout: number,
    portraitScale: number,
    camPosX: number,
    camPosY: number,
    camPosZ: number,
    camVx: number,
    camVy: number,
    camVz: number,
    centerX: number,
    centerY: number,
    centerZ: number,
    baseWindX: number,
    baseWindY: number,
    baseWindZ: number,
  ): void {
    const halfW = BOX_W * 0.5;
    const halfH = BOX_H * 0.5;
    const halfD = BOX_D * 0.5;

    const fallMult =
      style === 'sunny'
        ? 0.34
        : style === 'crisp'
          ? 0.72
          : 1.15 + whiteout * 0.55;
    const flutterAmp = style === 'sunny' ? 0.95 : style === 'crisp' ? 2.05 : 3.25;
    const styleAlpha = style === 'sunny' ? 0.92 : style === 'crisp' ? 0.82 : 0.86;
    const fogDensity = this.fog.density;

    const rectFlake = SNOW_SPRITE_UV_RECTS.snowflake;
    const rectGlint = SNOW_SPRITE_UV_RECTS.starGlint;
    const rectPuff = SNOW_SPRITE_UV_RECTS.snowPuff;

    const simT = this.simTimeSec;
    const camRightX = _camRight.x;
    const camRightY = _camRight.y;
    const camRightZ = _camRight.z;
    const camUpX = _camUp.x;
    const camUpY = _camUp.y;
    const camUpZ = _camUp.z;
    const camFwdX = _camForward.x;
    const camFwdY = _camForward.y;
    const camFwdZ = _camForward.z;
    const te = _mat4.elements;

    for (let i = 0; i < targetCount; i++) {
      const ph = simT * this.flutterFreq[i]! + this.phase[i]!;
      const flutterVx = Math.cos(ph) * flutterAmp;
      const flutterVy = Math.sin(ph * 1.17 + 0.5) * flutterAmp * 0.25;
      const flutterVz = Math.sin(ph * 0.83 + 1.3) * flutterAmp;

      const pvx = baseWindX + flutterVx;
      const pvy = baseWindY - this.fallSpeed[i]! * fallMult + flutterVy;
      const pvz = baseWindZ + flutterVz;

      // Advance true world-space position & wrap toroidally around forward-biased camera box
      const dx = wrapModulo(this.px[i]! + pvx * dt - centerX, BOX_W);
      const dy = wrapModulo(this.py[i]! + pvy * dt - centerY, BOX_H);
      const dz = wrapModulo(this.pz[i]! + pvz * dt - centerZ, BOX_D);
      const wx = centerX + dx;
      const wy = centerY + dy;
      const wz = centerZ + dz;
      this.px[i] = wx;
      this.py[i] = wy;
      this.pz[i] = wz;

      // Distance & camera-facing vector from particle toward camera lens
      const toCamXRaw = camPosX - wx;
      const toCamYRaw = camPosY - wy;
      const toCamZRaw = camPosZ - wz;
      const dist = Math.hypot(toCamXRaw, toCamYRaw, toCamZRaw);

      let axZ_x: number;
      let axZ_y: number;
      let axZ_z: number;
      if (dist > 1e-4) {
        const invDist = 1 / dist;
        axZ_x = toCamXRaw * invDist;
        axZ_y = toCamYRaw * invDist;
        axZ_z = toCamZRaw * invDist;
      } else {
        axZ_x = -camFwdX;
        axZ_y = -camFwdY;
        axZ_z = -camFwdZ;
      }

      // Smooth ambient alpha fading: box edges (0.74..1.0), near-lens (2.0..4.4m), far (22..32m), and scene fog blend
      const edgeNorm = Math.max(
        Math.abs(dx) / halfW,
        Math.abs(dy) / halfH,
        Math.abs(dz) / halfD,
      );
      const boxFade = 1 - smootherstep(0.74, 1.0, edgeNorm);
      const nearFade = smootherstep(2.0, 4.4, dist);
      const farFade = 1 - smootherstep(22.0, 32.0, dist);
      const fogArg = fogDensity * dist * 0.72;
      const fogFade = Math.exp(-(fogArg * fogArg));

      // Apparent velocity (V_particle - V_camera) projected onto billboard plane perpendicular to axZ
      const relVx = pvx - camVx;
      const relVy = pvy - camVy;
      const relVz = pvz - camVz;
      const relDotZ = relVx * axZ_x + relVy * axZ_y + relVz * axZ_z;
      const projVx = relVx - axZ_x * relDotZ;
      const projVy = relVy - axZ_y * relDotZ;
      const projVz = relVz - axZ_z * relDotZ;
      const screenSpeed = Math.hypot(projVx, projVy, projVz);

      // Pick sprite cell, tint, base size, twinkle, and velocity stretch per stage style
      const k = this.kindRand[i]!;
      const scaleRand = this.sizeScale[i]!;
      let rect: SnowSpriteUvRect;
      let baseW: number;
      let stretch: number;
      let cr: number;
      let cg: number;
      let cb: number;
      let twinkle = 1;
      let particleAlphaScale = 1;

      if (style === 'sunny') {
        if (k < 0.80) {
          // Gentle sunlit champagne-gold & ivory 4-point diamond-dust star glint
          rect = rectGlint;
          baseW = 0.28 * scaleRand * portraitScale;
          stretch = 1 + clamp((screenSpeed - 14.0) * 0.035, 0, 1.15);
          cr = 1.0;
          cg = 0.94;
          cb = 0.72;
          twinkle = 0.775 + 0.225 * Math.sin(simT * (this.flutterFreq[i]! * 1.8) + this.phase[i]!);
        } else {
          // Subtle airborne sunlit snow mote
          rect = rectPuff;
          baseW = 0.135 * scaleRand * portraitScale;
          stretch = 1 + clamp((screenSpeed - 14.0) * 0.03, 0, 1.1);
          cr = 0.99;
          cg = 0.99;
          cb = 1.0;
          particleAlphaScale = 0.80;
        }
      } else if (style === 'crisp') {
        if (k < 0.48) {
          // Restrained Nordic paper-cut 6-point fluttering snowflake
          rect = rectFlake;
          baseW = 0.205 * scaleRand * portraitScale;
          stretch = 1 + clamp((screenSpeed - 7.0) * 0.045, 0, 1.5);
          cr = 0.95;
          cg = 0.98;
          cb = 1.0;
        } else if (k < 0.88) {
          // Simple soft alpine snow pellet
          rect = rectPuff;
          baseW = 0.17 * scaleRand * portraitScale;
          stretch = 1 + clamp((screenSpeed - 5.5) * 0.06, 0, 1.75);
          cr = 0.93;
          cg = 0.97;
          cb = 1.0;
        } else {
          // Subtle crystalline ice glint / light streak
          rect = rectGlint;
          baseW = 0.145 * scaleRand * portraitScale;
          stretch = 1.08 + clamp((screenSpeed - 4.0) * 0.08, 0, 2.2);
          cr = 0.90;
          cg = 0.96;
          cb = 1.0;
          twinkle = 0.725 + 0.275 * Math.sin(simT * 3.1 + this.phase[i]!);
        }
      } else {
        // Blizzard / whiteout: dense simple soft snow pellets + subtle flakes + wind-elongated streaks
        if (k < 0.62) {
          rect = rectPuff;
          baseW = 0.17 * scaleRand * portraitScale;
          stretch = 1.15 + clamp(screenSpeed * 0.095 + blizzardDim * 0.65 + whiteout * 1.0, 0, 2.9);
          cr = 0.94;
          cg = 0.97;
          cb = 1.0;
        } else if (k < 0.86) {
          rect = rectFlake;
          baseW = 0.175 * scaleRand * portraitScale;
          stretch = 1.15 + clamp(screenSpeed * 0.09 + blizzardDim * 0.6 + whiteout * 0.9, 0, 2.5);
          cr = 0.96;
          cg = 0.99;
          cb = 1.0;
          particleAlphaScale = 0.94;
        } else {
          rect = rectGlint;
          baseW = 0.125 * scaleRand * portraitScale;
          stretch = 1.4 + clamp(screenSpeed * 0.145 + blizzardDim * 0.9 + whiteout * 1.3, 0, 3.8);
          cr = 0.92;
          cg = 0.97;
          cb = 1.0;
          particleAlphaScale = 0.96;
        }
      }

      // Compute billboard local +Y (screen-projected apparent velocity blended with gentle flake spin)
      let baseUpX: number;
      let baseUpY: number;
      let baseUpZ: number;
      const upDotZ = camUpX * axZ_x + camUpY * axZ_y + camUpZ * axZ_z;
      baseUpX = camUpX - axZ_x * upDotZ;
      baseUpY = camUpY - axZ_y * upDotZ;
      baseUpZ = camUpZ - axZ_z * upDotZ;
      let baseUpLen = Math.hypot(baseUpX, baseUpY, baseUpZ);
      if (baseUpLen < 1e-4) {
        const rightDotZ = camRightX * axZ_x + camRightY * axZ_y + camRightZ * axZ_z;
        baseUpX = camRightX - axZ_x * rightDotZ;
        baseUpY = camRightY - axZ_y * rightDotZ;
        baseUpZ = camRightZ - axZ_z * rightDotZ;
        baseUpLen = Math.hypot(baseUpX, baseUpY, baseUpZ) || 1;
      }
      baseUpX /= baseUpLen;
      baseUpY /= baseUpLen;
      baseUpZ /= baseUpLen;

      // Orthogonal screen-plane right vector for smooth flake tumble rotation
      const planeRX = baseUpY * axZ_z - baseUpZ * axZ_y;
      const planeRY = baseUpZ * axZ_x - baseUpX * axZ_z;
      const planeRZ = baseUpX * axZ_y - baseUpY * axZ_x;

      const spinAngle = this.phase[i]! + simT * this.spinSpeed[i]!;
      const cosS = Math.cos(spinAngle);
      const sinS = Math.sin(spinAngle);
      const spinUpX = baseUpX * cosS + planeRX * sinS;
      const spinUpY = baseUpY * cosS + planeRY * sinS;
      const spinUpZ = baseUpZ * cosS + planeRZ * sinS;

      let axY_x: number;
      let axY_y: number;
      let axY_z: number;
      if (screenSpeed > 0.15) {
        const invSpd = 1 / screenSpeed;
        const velUpX = projVx * invSpd;
        const velUpY = projVy * invSpd;
        const velUpZ = projVz * invSpd;
        const alignBlend = style === 'blizzard'
          ? 0.92
          : smootherstep(1.06, 1.48, stretch);
        if (alignBlend >= 0.999) {
          axY_x = velUpX;
          axY_y = velUpY;
          axY_z = velUpZ;
        } else if (alignBlend <= 0.001) {
          axY_x = spinUpX;
          axY_y = spinUpY;
          axY_z = spinUpZ;
        } else {
          // Ensure shortest-arc blend by aligning spinUp hemisphere with velUp
          const dotSign =
            spinUpX * velUpX + spinUpY * velUpY + spinUpZ * velUpZ < 0 ? -1 : 1;
          axY_x = lerp(spinUpX * dotSign, velUpX, alignBlend);
          axY_y = lerp(spinUpY * dotSign, velUpY, alignBlend);
          axY_z = lerp(spinUpZ * dotSign, velUpZ, alignBlend);
          const lenY = Math.hypot(axY_x, axY_y, axY_z) || 1;
          axY_x /= lenY;
          axY_y /= lenY;
          axY_z /= lenY;
        }
      } else {
        axY_x = spinUpX;
        axY_y = spinUpY;
        axY_z = spinUpZ;
      }

      // Complete right-handed orthonormal basis: axisX = normalize(cross(axisY, axisZ))
      let axX_x = axY_y * axZ_z - axY_z * axZ_y;
      let axX_y = axY_z * axZ_x - axY_x * axZ_z;
      let axX_z = axY_x * axZ_y - axY_y * axZ_x;
      const lenX = Math.hypot(axX_x, axX_y, axX_z);
      if (lenX > 1e-5) {
        const invX = 1 / lenX;
        axX_x *= invX;
        axX_y *= invX;
        axX_z *= invX;
      } else {
        axX_x = planeRX;
        axX_y = planeRY;
        axX_z = planeRZ;
      }
      // Exact re-orthogonalized axisY = cross(axisZ, axisX)
      axY_x = axZ_y * axX_z - axZ_z * axX_y;
      axY_y = axZ_z * axX_x - axZ_x * axX_z;
      axY_z = axZ_x * axX_y - axZ_y * axX_x;

      const sx = baseW;
      const sy = baseW * stretch;

      // Column-major instance matrix (elements[12..14] hold exact world translation)
      te[0] = axX_x * sx;
      te[1] = axX_y * sx;
      te[2] = axX_z * sx;
      te[3] = 0;
      te[4] = axY_x * sy;
      te[5] = axY_y * sy;
      te[6] = axY_z * sy;
      te[7] = 0;
      te[8] = axZ_x;
      te[9] = axZ_y;
      te[10] = axZ_z;
      te[11] = 0;
      te[12] = wx;
      te[13] = wy;
      te[14] = wz;
      te[15] = 1;
      this.instancedMesh.setMatrixAt(i, _mat4);

      _color.setRGB(cr, cg, cb);
      this.instancedMesh.setColorAt(i, _color);

      const uvIdx = i * 4;
      this.snowUvRects[uvIdx] = rect.uOffset;
      this.snowUvRects[uvIdx + 1] = rect.vOffset;
      this.snowUvRects[uvIdx + 2] = rect.uScale;
      this.snowUvRects[uvIdx + 3] = rect.vScale;

      // Slightly soften alpha on very long streaks so driving storm snow feels silky, not solid bars
      const streakSoften = 1 - clamp((stretch - 2.2) * 0.08, 0, 0.22);
      this.snowAlphas[i] = clamp(
        styleAlpha * particleAlphaScale * boxFade * nearFade * farFade * fogFade * twinkle * streakSoften,
        0,
        1,
      );
    }

    this.instancedMesh.count = targetCount;
    this.instancedMesh.instanceMatrix.needsUpdate = true;
    if (this.instancedMesh.instanceColor) {
      this.instancedMesh.instanceColor.needsUpdate = true;
    }
    this.snowUvAttr.needsUpdate = true;
    this.snowAlphaAttr.needsUpdate = true;
  }

  private updateSpindriftWisps(
    simState: ReadonlySimState,
    style: SnowStyleId,
    dt: number,
    whiteout: number,
    portraitScale: number,
    camPosX: number,
    camPosY: number,
    camPosZ: number,
    sdCenterX: number,
    sdCenterZ: number,
    baseWindX: number,
    baseWindZ: number,
  ): void {
    const weather = simState.activeWeather;
    const windSpeed = Math.hypot(baseWindX, baseWindZ);

    let targetCount = 0;
    let strength = 0;
    if (style === 'blizzard') {
      const stormBoost = Math.max(weather.blizzardIntensity, whiteout);
      targetCount = Math.min(MAX_SPINDRIFT_PARTICLES, Math.round(56 + 16 * stormBoost));
      strength = clamp(0.72 + 0.22 * stormBoost, 0, 0.94);
    } else if (style === 'crisp') {
      targetCount = Math.min(MAX_SPINDRIFT_PARTICLES, 36);
      strength = 0.54;
    } else if (weather.snowParticleCount > 0 && windSpeed > 3.2) {
      // Subtle wisps only if sunny stage experiences a gusty crosswind; off in calm sunny
      targetCount = 10;
      strength = clamp((windSpeed - 3.2) * 0.1, 0.1, 0.24);
    }

    if (
      targetCount <= 0 ||
      (weather.snowParticleCount <= 0 && whiteout <= 0.001 && !weather.blizzardEnabled)
    ) {
      this.spindriftMesh.count = 0;
      return;
    }

    const halfW = SPINDRIFT_BOX_W * 0.5;
    const halfD = SPINDRIFT_BOX_D * 0.5;
    const simT = this.simTimeSec;
    const field = simState.mountainField;
    const fallbackGroundY = simState.currSkier.groundY;

    // Ensure noticeable wind skim even on mild breezes
    const driftScale = style === 'blizzard' ? 0.78 : 0.62;
    const sdWindX = baseWindX * driftScale + (Math.abs(baseWindX) < 0.8 ? 1.8 : 0);
    const sdWindZ = baseWindZ * driftScale;

    // Flip calligraphic curl horizontally when wind blows right-to-left across camera screen
    const windScreenRight = sdWindX * _camRight.x + sdWindZ * _camRight.z;
    const flipCurlU = windScreenRight < 0;
    const curlRect = SNOW_SPRITE_UV_RECTS.spindriftCurl;
    const uvOffX = flipCurlU ? curlRect.uOffset + curlRect.uScale : curlRect.uOffset;
    const uvScaleX = flipCurlU ? -curlRect.uScale : curlRect.uScale;

    const sdPortraitScale = 1 + (portraitScale - 1) * 0.5;
    const sizeMult = (style === 'blizzard' ? 1.18 + whiteout * 0.22 : 0.94) * sdPortraitScale;
    const camRightX = _camRight.x;
    const camRightY = _camRight.y;
    const camRightZ = _camRight.z;
    const camFwdX = _camForward.x;
    const camFwdY = _camForward.y;
    const camFwdZ = _camForward.z;
    const te = _mat4.elements;

    for (let i = 0; i < targetCount; i++) {
      const ph = simT * this.sdFreq[i]! + this.sdPhase[i]!;
      const spdScale = this.sdSpeedScale[i]!;
      const swirlX = Math.cos(ph) * 0.85;
      const swirlZ = Math.sin(ph * 0.78 + 1.1) * 0.65;

      const dx = wrapModulo(this.sdPx[i]! + (sdWindX * spdScale + swirlX) * dt - sdCenterX, SPINDRIFT_BOX_W);
      const dz = wrapModulo(this.sdPz[i]! + (sdWindZ * spdScale + swirlZ) * dt - sdCenterZ, SPINDRIFT_BOX_D);
      const wx = sdCenterX + dx;
      const wz = sdCenterZ + dz;

      const groundY = field ? field.evaluateHeight(wx, wz) : fallbackGroundY;
      const hoverM = clamp(
        this.sdHoverM[i]! + Math.sin(ph * 1.15) * 0.14,
        SPINDRIFT_MIN_HOVER_M,
        SPINDRIFT_MAX_HOVER_M,
      );
      const wy = groundY + hoverM;

      this.sdPx[i] = wx;
      this.sdPy[i] = wy;
      this.sdPz[i] = wz;

      const toCamXRaw = camPosX - wx;
      const toCamYRaw = camPosY - wy;
      const toCamZRaw = camPosZ - wz;
      const dist = Math.hypot(toCamXRaw, toCamYRaw, toCamZRaw);

      let axZ_x: number;
      let axZ_y: number;
      let axZ_z: number;
      if (dist > 1e-4) {
        const invDist = 1 / dist;
        axZ_x = toCamXRaw * invDist;
        axZ_y = toCamYRaw * invDist;
        axZ_z = toCamZRaw * invDist;
      } else {
        axZ_x = -camFwdX;
        axZ_y = -camFwdY;
        axZ_z = -camFwdZ;
      }

      // Keep calligraphic spindrift curl upright relative to world +Y, facing camera
      let axY_x = -axZ_x * axZ_y;
      let axY_y = 1 - axZ_y * axZ_y;
      let axY_z = -axZ_z * axZ_y;
      const lenY = Math.hypot(axY_x, axY_y, axY_z);
      if (lenY > 1e-4) {
        const invY = 1 / lenY;
        axY_x *= invY;
        axY_y *= invY;
        axY_z *= invY;
      } else {
        axY_x = 0;
        axY_y = 1;
        axY_z = 0;
      }

      let axX_x = axY_y * axZ_z - axY_z * axZ_y;
      let axX_y = axY_z * axZ_x - axY_x * axZ_z;
      let axX_z = axY_x * axZ_y - axY_y * axZ_x;
      const lenX = Math.hypot(axX_x, axX_y, axX_z);
      if (lenX > 1e-5) {
        const invX = 1 / lenX;
        axX_x *= invX;
        axX_y *= invX;
        axX_z *= invX;
      } else {
        axX_x = camRightX;
        axX_y = camRightY;
        axX_z = camRightZ;
      }
      axY_x = axZ_y * axX_z - axZ_z * axX_y;
      axY_y = axZ_z * axX_x - axZ_x * axX_z;
      axY_z = axZ_x * axX_y - axZ_y * axX_x;

      // Gentle gust roll so horizontal curls billow naturally across terrain
      const roll = Math.sin(ph * 0.7) * 0.09;
      const cosR = Math.cos(roll);
      const sinR = Math.sin(roll);
      const rAxX_x = axX_x * cosR + axY_x * sinR;
      const rAxX_y = axX_y * cosR + axY_y * sinR;
      const rAxX_z = axX_z * cosR + axY_z * sinR;
      const rAxY_x = -axX_x * sinR + axY_x * cosR;
      const rAxY_y = -axX_y * sinR + axY_y * cosR;
      const rAxY_z = -axX_z * sinR + axY_z * cosR;

      const sx = this.sdWidth[i]! * sizeMult;
      const sy = this.sdHeight[i]! * sizeMult;

      te[0] = rAxX_x * sx;
      te[1] = rAxX_y * sx;
      te[2] = rAxX_z * sx;
      te[3] = 0;
      te[4] = rAxY_x * sy;
      te[5] = rAxY_y * sy;
      te[6] = rAxY_z * sy;
      te[7] = 0;
      te[8] = axZ_x;
      te[9] = axZ_y;
      te[10] = axZ_z;
      te[11] = 0;
      te[12] = wx;
      te[13] = wy;
      te[14] = wz;
      te[15] = 1;
      this.spindriftMesh.setMatrixAt(i, _mat4);

      _color.setRGB(0.95, 0.98, 1.0);
      this.spindriftMesh.setColorAt(i, _color);

      const uvIdx = i * 4;
      this.sdUvRects[uvIdx] = uvOffX;
      this.sdUvRects[uvIdx + 1] = curlRect.vOffset;
      this.sdUvRects[uvIdx + 2] = uvScaleX;
      this.sdUvRects[uvIdx + 3] = curlRect.vScale;

      const edgeNorm = Math.max(Math.abs(dx) / halfW, Math.abs(dz) / halfD);
      const boxFade = 1 - smootherstep(0.68, 1.0, edgeNorm);
      const nearFade = smootherstep(2.4, 5.5, dist);
      const farFade = 1 - smootherstep(24.0, 38.0, dist);
      const gustPulse = 0.68 + 0.32 * Math.sin(ph);

      this.sdAlphas[i] = clamp(
        strength * 0.74 * boxFade * nearFade * farFade * gustPulse,
        0,
        1,
      );
    }

    this.spindriftMesh.count = targetCount;
    this.spindriftMesh.instanceMatrix.needsUpdate = true;
    if (this.spindriftMesh.instanceColor) {
      this.spindriftMesh.instanceColor.needsUpdate = true;
    }
    this.sdUvAttr.needsUpdate = true;
    this.sdAlphaAttr.needsUpdate = true;
  }

  dispose(): void {
    this.gfx.disposeObject(this.instancedMesh);
    this.gfx.disposeObject(this.spindriftMesh);
  }
}
