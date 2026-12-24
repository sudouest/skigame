/// <reference types="vite/client" />
/// <reference path="../../vite-env.d.ts" />
import * as THREE from 'three';
import { getStageDef, STAGE_SUNNY_BLUE } from '../../content/stages';
import type { WeatherPrecipitationStyle } from '../../content/types';
import { clamp, clampFinite, finiteOr, lerp, smootherstep } from '../../core/math';
import { SeededRng } from '../../core/rng';
import type { ReadonlySimState, SpineView } from '../../sim/contracts';
import snowSpritesUrl from './assets/snowSprites.png?w=256&h=256&cols=2&rows=2&dilate=4&format=webp';
import type { ClipmapDataStore } from './clipmapDataStore';
import { markAttributeUploadRange, type GraphicsUtils } from './graphicsUtils';
import {
  decodeImageForAtlasDraw,
  uploadCanvasToFlippedDataTexture,
} from './spriteAtlas';
import type { SharedLightingUniforms } from './toonMaterials';

export const MAX_SNOW_PARTICLES = 720;
export const MAX_SPINDRIFT_PARTICLES = 72;

export const SNOW_ATLAS_WIDTH = 512;
export const SNOW_ATLAS_HEIGHT = 512;
export const SNOW_ATLAS_COLS = 2;
export const SNOW_ATLAS_ROWS = 2;
export const SNOW_ATLAS_CELL_PAD_PX = 4;

const SNOW_RUNTIME_ATLAS_SIZE = 256;
const HEADLESS_FALLBACK_ATLAS_SIZE = 64;

const BOX_W = 36;
const BOX_H = 18;
const BOX_D = 36;
const INV_BOX_W = 1 / BOX_W;
const INV_BOX_H = 1 / BOX_H;
const INV_BOX_D = 1 / BOX_D;
const FORWARD_CENTER_BIAS_M = 11;
const MIN_FOG_DISTANCE_M = 65;

const SPINDRIFT_BOX_W = 44;
const SPINDRIFT_BOX_D = 46;
const INV_SPINDRIFT_BOX_W = 1 / SPINDRIFT_BOX_W;
const INV_SPINDRIFT_BOX_D = 1 / SPINDRIFT_BOX_D;
const SPINDRIFT_FORWARD_BIAS_M = 12;
const SPINDRIFT_MIN_HOVER_M = 0.25;
const SPINDRIFT_MAX_HOVER_M = 1.4;

const MAX_CAM_VELOCITY_MPS = 55;
const TELEPORT_JUMP_M = 40;
const FALL_ACCUM_PERIOD = 128;
const FALL_SPEED_STEP = BOX_H / FALL_ACCUM_PERIOD; // 0.140625 m/s (exact binary fraction)

function wrapPositive(val: number, period: number): number {
  return val - period * Math.floor(val / period);
}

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

function wrapModuloFast(val: number, span: number, half: number, invSpan: number): number {
  return val - span * Math.floor((val + half) * invSpan);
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

  const atlasPixels = new Uint8Array(SNOW_RUNTIME_ATLAS_SIZE * SNOW_RUNTIME_ATLAS_SIZE * 4);
  const tex = new THREE.DataTexture(
    atlasPixels,
    SNOW_RUNTIME_ATLAS_SIZE,
    SNOW_RUNTIME_ATLAS_SIZE,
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
  canvas.width = SNOW_RUNTIME_ATLAS_SIZE;
  canvas.height = SNOW_RUNTIME_ATLAS_SIZE;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.save();
    ctx.scale(
      SNOW_RUNTIME_ATLAS_SIZE / SNOW_ATLAS_WIDTH,
      SNOW_RUNTIME_ATLAS_SIZE / SNOW_ATLAS_HEIGHT,
    );
    drawBrowserFallbackSnowAtlas(ctx);
    ctx.restore();
    uploadCanvasToFlippedDataTexture(
      ctx,
      SNOW_RUNTIME_ATLAS_SIZE,
      SNOW_RUNTIME_ATLAS_SIZE,
      atlasPixels,
      tex,
      2,
    );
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
    if (!ctx) return;
    decodeImageForAtlasDraw(
      img,
      () => disposed,
      (source) => {
        ctx.clearRect(0, 0, SNOW_RUNTIME_ATLAS_SIZE, SNOW_RUNTIME_ATLAS_SIZE);
        ctx.drawImage(source, 0, 0, SNOW_RUNTIME_ATLAS_SIZE, SNOW_RUNTIME_ATLAS_SIZE);
        uploadCanvasToFlippedDataTexture(
          ctx,
          SNOW_RUNTIME_ATLAS_SIZE,
          SNOW_RUNTIME_ATLAS_SIZE,
          atlasPixels,
          tex,
          2,
        );
      },
    );
  };
  img.onerror = () => {
    // Keep immediate procedural fallback atlas silently if image decode fails.
  };
  img.src = snowSpritesUrl;

  gfx.markAsCache(tex, 'SnowSpritesAtlasTex');
  return tex;
}

export const SNOW_GPU_STREAK_CACHE_KEY = 'snow-vfx-gpu-streak-v1';

export interface SnowGpuStreakUniforms {
  readonly uTime: { value: number };
  readonly uFallAccumY: { value: number };
  readonly uRelDrift: { value: THREE.Vector3 };
  readonly uCenterPos: { value: THREE.Vector3 };
  readonly uCamPos: { value: THREE.Vector3 };
  readonly uCamVel: { value: THREE.Vector3 };
  readonly uCamRight: { value: THREE.Vector3 };
  readonly uCamUp: { value: THREE.Vector3 };
  readonly uCamFwd: { value: THREE.Vector3 };
  readonly uBaseWind: { value: THREE.Vector3 };
  readonly uStyle: { value: number };
  readonly uFallMult: { value: number };
  readonly uFlutterAmp: { value: number };
  readonly uStyleAlpha: { value: number };
  readonly uFogDensity: { value: number };
  readonly uBlizzardDim: { value: number };
  readonly uWhiteout: { value: number };
  readonly uPortraitScale: { value: number };
}

function createSnowGpuStreakUniforms(): SnowGpuStreakUniforms {
  return {
    uTime: { value: 0 },
    uFallAccumY: { value: 0 },
    uRelDrift: { value: new THREE.Vector3() },
    uCenterPos: { value: new THREE.Vector3() },
    uCamPos: { value: new THREE.Vector3() },
    uCamVel: { value: new THREE.Vector3() },
    uCamRight: { value: new THREE.Vector3(1, 0, 0) },
    uCamUp: { value: new THREE.Vector3(0, 1, 0) },
    uCamFwd: { value: new THREE.Vector3(0, 0, -1) },
    uBaseWind: { value: new THREE.Vector3() },
    uStyle: { value: 0 },
    uFallMult: { value: 0.34 },
    uFlutterAmp: { value: 0.95 },
    uStyleAlpha: { value: 0.92 },
    uFogDensity: { value: 0.006 },
    uBlizzardDim: { value: 0 },
    uWhiteout: { value: 0 },
    uPortraitScale: { value: 1 },
  };
}

function patchGpuSnowStreakMaterial(
  mat: THREE.MeshBasicMaterial,
  uniforms: SnowGpuStreakUniforms,
  cacheKey: string,
): void {
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <uv_pars_vertex>',
        `#include <uv_pars_vertex>
attribute vec4 aParticleSeed0;
attribute vec4 aParticleSeed1;
attribute float aParticleKind;
uniform float uTime;
uniform float uFallAccumY;
uniform vec3 uRelDrift;
uniform vec3 uCenterPos;
uniform vec3 uCamPos;
uniform vec3 uCamVel;
uniform vec3 uCamRight;
uniform vec3 uCamUp;
uniform vec3 uCamFwd;
uniform vec3 uBaseWind;
uniform float uStyle;
uniform float uFallMult;
uniform float uFlutterAmp;
uniform float uStyleAlpha;
uniform float uFogDensity;
uniform float uBlizzardDim;
uniform float uWhiteout;
uniform float uPortraitScale;
varying float vParticleAlpha;
varying vec3 vParticleTint;

float snowSmootherstep(float e0, float e1, float x) {
  float t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}

vec3 snowWrapBox(vec3 p, vec3 boxSize) {
  vec3 h = boxSize * 0.5;
  return mod(p + h, boxSize) - h;
}`,
      )
      .replace(
        '#include <begin_vertex>',
        `float sFreq = aParticleSeed1.z;
float sPh = uTime * sFreq + aParticleSeed1.y;
vec3 sFlutterVel = vec3(
  cos(sPh) * uFlutterAmp,
  sin(sPh * 1.17 + 0.5) * uFlutterAmp * 0.25,
  sin(sPh * 0.83 + 1.3) * uFlutterAmp
);
vec3 sFlutterDisp = vec3(
  sin(sPh) * (uFlutterAmp / sFreq),
  -cos(sPh * 1.17 + 0.5) * (uFlutterAmp * 0.25 / (sFreq * 1.17)),
  -cos(sPh * 0.83 + 1.3) * (uFlutterAmp / (sFreq * 0.83))
);

vec3 sBoxSize = vec3(36.0, 18.0, 36.0);
vec3 sRelPos = snowWrapBox(
  aParticleSeed0.xyz + uRelDrift + vec3(0.0, -aParticleSeed0.w * uFallAccumY, 0.0) + sFlutterDisp,
  sBoxSize
);
vec3 sWorldCenter = uCenterPos + sRelPos;

vec3 sToCam = uCamPos - sWorldCenter;
float sDist = length(sToCam);
vec3 sAxZ = sDist > 1e-4 ? (sToCam / sDist) : -uCamFwd;

vec3 sEdgeRatio = abs(sRelPos) / (sBoxSize * 0.5);
float sEdgeNorm = max(sEdgeRatio.x, max(sEdgeRatio.y, sEdgeRatio.z));
float sBoxFade = 1.0 - snowSmootherstep(0.74, 1.0, sEdgeNorm);
float sNearFade = snowSmootherstep(2.0, 4.4, sDist);
float sFarFade = 1.0 - snowSmootherstep(22.0, 32.0, sDist);
float sFogArg = uFogDensity * sDist * 0.72;
float sFogFade = exp(-(sFogArg * sFogArg));

vec3 sPVel = vec3(
  uBaseWind.x + sFlutterVel.x,
  uBaseWind.y - aParticleSeed0.w * uFallMult + sFlutterVel.y,
  uBaseWind.z + sFlutterVel.z
);
vec3 sRelVel = sPVel - uCamVel;
vec3 sProjVel = sRelVel - sAxZ * dot(sRelVel, sAxZ);
float sScreenSpeed = length(sProjVel);

const float S_PAD_UV = 0.0078125;
const float S_CELL_UV = 0.484375;
const vec4 S_RECT_FLAKE = vec4(S_PAD_UV, 0.5 + S_PAD_UV, S_CELL_UV, S_CELL_UV);
const vec4 S_RECT_GLINT = vec4(0.5 + S_PAD_UV, 0.5 + S_PAD_UV, S_CELL_UV, S_CELL_UV);
const vec4 S_RECT_PUFF = vec4(S_PAD_UV, S_PAD_UV, S_CELL_UV, S_CELL_UV);

float sK = aParticleKind;
float sScaleRand = aParticleSeed1.x;
vec4 sUvRect = S_RECT_FLAKE;
float sBaseW = 0.17;
float sStretch = 1.0;
vec3 sTint = vec3(1.0);
float sTwinkle = 1.0;
float sParticleAlphaScale = 1.0;

if (uStyle < 0.5) {
  if (sK < 0.80) {
    sUvRect = S_RECT_GLINT;
    sBaseW = 0.28 * sScaleRand * uPortraitScale;
    sStretch = 1.0 + clamp((sScreenSpeed - 14.0) * 0.035, 0.0, 1.15);
    sTint = vec3(1.0, 0.94, 0.72);
    sTwinkle = 0.775 + 0.225 * sin(uTime * (sFreq * 1.8) + aParticleSeed1.y);
  } else {
    sUvRect = S_RECT_PUFF;
    sBaseW = 0.135 * sScaleRand * uPortraitScale;
    sStretch = 1.0 + clamp((sScreenSpeed - 14.0) * 0.03, 0.0, 1.1);
    sTint = vec3(0.99, 0.99, 1.0);
    sParticleAlphaScale = 0.80;
  }
} else if (uStyle < 1.5) {
  if (sK < 0.48) {
    sUvRect = S_RECT_FLAKE;
    sBaseW = 0.205 * sScaleRand * uPortraitScale;
    sStretch = 1.0 + clamp((sScreenSpeed - 7.0) * 0.045, 0.0, 1.5);
    sTint = vec3(0.95, 0.98, 1.0);
  } else if (sK < 0.88) {
    sUvRect = S_RECT_PUFF;
    sBaseW = 0.17 * sScaleRand * uPortraitScale;
    sStretch = 1.0 + clamp((sScreenSpeed - 5.5) * 0.06, 0.0, 1.75);
    sTint = vec3(0.93, 0.97, 1.0);
  } else {
    sUvRect = S_RECT_GLINT;
    sBaseW = 0.145 * sScaleRand * uPortraitScale;
    sStretch = 1.08 + clamp((sScreenSpeed - 4.0) * 0.08, 0.0, 2.2);
    sTint = vec3(0.90, 0.96, 1.0);
    sTwinkle = 0.725 + 0.275 * sin(uTime * 3.1 + aParticleSeed1.y);
  }
} else {
  if (sK < 0.62) {
    sUvRect = S_RECT_PUFF;
    sBaseW = 0.17 * sScaleRand * uPortraitScale;
    sStretch = 1.15 + clamp(sScreenSpeed * 0.095 + uBlizzardDim * 0.65 + uWhiteout * 1.0, 0.0, 2.9);
    sTint = vec3(0.94, 0.97, 1.0);
  } else if (sK < 0.86) {
    sUvRect = S_RECT_FLAKE;
    sBaseW = 0.175 * sScaleRand * uPortraitScale;
    sStretch = 1.15 + clamp(sScreenSpeed * 0.09 + uBlizzardDim * 0.6 + uWhiteout * 0.9, 0.0, 2.5);
    sTint = vec3(0.96, 0.99, 1.0);
    sParticleAlphaScale = 0.94;
  } else {
    sUvRect = S_RECT_GLINT;
    sBaseW = 0.125 * sScaleRand * uPortraitScale;
    sStretch = 1.4 + clamp(sScreenSpeed * 0.145 + uBlizzardDim * 0.9 + uWhiteout * 1.3, 0.0, 3.8);
    sTint = vec3(0.92, 0.97, 1.0);
    sParticleAlphaScale = 0.96;
  }
}

vec3 sBaseUp = uCamUp - sAxZ * dot(uCamUp, sAxZ);
float sBaseUpLen = length(sBaseUp);
if (sBaseUpLen < 1e-4) {
  sBaseUp = uCamRight - sAxZ * dot(uCamRight, sAxZ);
  sBaseUpLen = max(length(sBaseUp), 1e-4);
}
sBaseUp /= sBaseUpLen;
vec3 sPlaneR = cross(sBaseUp, sAxZ);

float sSpin = aParticleSeed1.y + uTime * aParticleSeed1.w;
vec3 sSpinUp = sBaseUp * cos(sSpin) + sPlaneR * sin(sSpin);
vec3 sAxY = sSpinUp;
if (sScreenSpeed > 0.15) {
  vec3 sVelUp = sProjVel / sScreenSpeed;
  float sAlignBlend = uStyle > 1.5 ? 0.92 : snowSmootherstep(1.06, 1.48, sStretch);
  if (sAlignBlend >= 0.999) {
    sAxY = sVelUp;
  } else if (sAlignBlend > 0.001) {
    float sSgn = dot(sSpinUp, sVelUp) < 0.0 ? -1.0 : 1.0;
    vec3 sMixed = mix(sSpinUp * sSgn, sVelUp, sAlignBlend);
    sAxY = sMixed / max(length(sMixed), 1e-4);
  }
}

vec3 sAxX = cross(sAxY, sAxZ);
float sLenX = length(sAxX);
sAxX = sLenX > 1e-5 ? (sAxX / sLenX) : sPlaneR;
sAxY = cross(sAxZ, sAxX);

float sStreakSoften = 1.0 - clamp((sStretch - 2.2) * 0.08, 0.0, 0.22);
float sAlpha = clamp(
  uStyleAlpha * sParticleAlphaScale * sBoxFade * sNearFade * sFarFade * sFogFade * sTwinkle * sStreakSoften,
  0.0,
  1.0
);

#ifdef USE_MAP
  vMapUv = uv * sUvRect.zw + sUvRect.xy;
#endif
vParticleTint = sTint;
vParticleAlpha = sAlpha;

vec3 transformed = sWorldCenter + sAxX * (position.x * sBaseW) + sAxY * (position.y * (sBaseW * sStretch));`,
      )
      .replace(
        '#include <project_vertex>',
        `vec4 mvPosition = modelViewMatrix * vec4( transformed, 1.0 );
gl_Position = sAlpha > 0.001 ? ( projectionMatrix * mvPosition ) : vec4( 2.0, 2.0, 2.0, 1.0 );`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vParticleAlpha;
varying vec3 vParticleTint;`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
diffuseColor.rgb *= vParticleTint;
diffuseColor.a *= vParticleAlpha;`,
      );
  };
  mat.customProgramCacheKey = () => cacheKey;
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
  readonly snowGpuUniforms: SnowGpuStreakUniforms;

  // Static per-instance snow seeds uploaded once to GPU (0 B/frame dynamic upload)
  private readonly snowSeed0 = new Float32Array(MAX_SNOW_PARTICLES * 4);
  private readonly snowSeed1 = new Float32Array(MAX_SNOW_PARTICLES * 4);
  private readonly snowKind = new Float32Array(MAX_SNOW_PARTICLES);

  // Float64 toroidal drift accumulators (rebase-invariant before float32 uniform wrap)
  private windAccumX = 0;
  private windAccumY = 0;
  private windAccumZ = 0;
  private fallAccumY = 0;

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
  private readonly clipmapStore: ClipmapDataStore | null;
  private readonly sdSpinesScratch: SpineView[] = [];
  private lastSdFlipCurlU: boolean | null = null;
  private lastSdUvFilledCount = 0;

  // Zero-alloc deferred spindrift snapshot (populated when sync(..., deferSpindrift = true))
  private hasPendingSpindrift = false;
  private pendingSdStyle: SnowStyleId = 'sunny';
  private pendingSdDt = 0;
  private pendingSdWhiteout = 0;
  private pendingSdPortraitScale = 1;
  private pendingSdCamPosX = 0;
  private pendingSdCamPosY = 0;
  private pendingSdCamPosZ = 0;
  private pendingSdCenterX = 0;
  private pendingSdCenterZ = 0;
  private pendingSdWindX = 0;
  private pendingSdWindZ = 0;
  private pendingSdCamRightX = 1;
  private pendingSdCamRightY = 0;
  private pendingSdCamRightZ = 0;
  private pendingSdCamFwdX = 0;
  private pendingSdCamFwdY = 0;
  private pendingSdCamFwdZ = -1;

  constructor(
    gfx: GraphicsUtils,
    scene: THREE.Scene,
    dirLight: THREE.DirectionalLight,
    hemiLight: THREE.HemisphereLight,
    sharedUniforms: SharedLightingUniforms,
    clipmapStore: ClipmapDataStore | null = null,
  ) {
    this.gfx = gfx;
    this.scene = scene;
    this.dirLight = dirLight;
    this.hemiLight = hemiLight;
    this.sharedUniforms = sharedUniforms;
    this.clipmapStore = clipmapStore;

    this.backgroundColor = new THREE.Color(STAGE_SUNNY_BLUE.palette.skyBottom);
    this.skyBottomColor = this.backgroundColor;
    this.skyTopColor = this.sharedUniforms.uSkyTopColor.value;
    this.scene.background = this.backgroundColor;

    this.fog = new THREE.FogExp2(STAGE_SUNNY_BLUE.palette.fogColor, 0.006);
    this.scene.fog = this.fog;

    this.snowTexture = createSnowSpriteTexture(gfx);
    this.snowGpuUniforms = createSnowGpuStreakUniforms();

    // Deterministic seeded pool attributes (exact same RNG draw sequence as baseline)
    const rng = new SeededRng(42019);
    for (let i = 0; i < MAX_SNOW_PARTICLES; i++) {
      const lx = rng.nextRange(-BOX_W * 0.5, BOX_W * 0.5);
      const ly = rng.nextRange(-BOX_H * 0.5, BOX_H * 0.5);
      const lz = rng.nextRange(-BOX_D * 0.5, BOX_D * 0.5);
      const rawFall = rng.nextRange(4.8, 9.4);
      const fallSpeed = Math.round(rawFall / FALL_SPEED_STEP) * FALL_SPEED_STEP;
      const sizeScale = rng.nextRange(0.72, 1.32);
      const phase = rng.nextRange(0, Math.PI * 2);
      const flutterFreq = rng.nextRange(1.1, 2.7);
      const spinSpeed = rng.nextRange(-1.8, 1.8);
      const kindRand = rng.next();

      const o4 = i * 4;
      this.snowSeed0[o4] = lx;
      this.snowSeed0[o4 + 1] = ly;
      this.snowSeed0[o4 + 2] = lz;
      this.snowSeed0[o4 + 3] = fallSpeed;
      this.snowSeed1[o4] = sizeScale;
      this.snowSeed1[o4 + 1] = phase;
      this.snowSeed1[o4 + 2] = flutterFreq;
      this.snowSeed1[o4 + 3] = spinSpeed;
      this.snowKind[i] = kindRand;
    }

    // 1. GPU-driven toroidal world-space snow InstancedMesh ('SnowVfxStreaks')
    const quadGeo = new THREE.PlaneGeometry(1, 1);
    quadGeo.name = 'SnowStreakQuadGeo';
    const seed0Attr = new THREE.InstancedBufferAttribute(this.snowSeed0, 4);
    seed0Attr.setUsage(THREE.StaticDrawUsage);
    const seed1Attr = new THREE.InstancedBufferAttribute(this.snowSeed1, 4);
    seed1Attr.setUsage(THREE.StaticDrawUsage);
    const kindAttr = new THREE.InstancedBufferAttribute(this.snowKind, 1);
    kindAttr.setUsage(THREE.StaticDrawUsage);
    quadGeo.setAttribute('aParticleSeed0', seed0Attr);
    quadGeo.setAttribute('aParticleSeed1', seed1Attr);
    quadGeo.setAttribute('aParticleKind', kindAttr);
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
    patchGpuSnowStreakMaterial(this.snowMat, this.snowGpuUniforms, SNOW_GPU_STREAK_CACHE_KEY);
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

    _color.setRGB(0.95, 0.98, 1.0);
    for (let i = 0; i < MAX_SPINDRIFT_PARTICLES; i++) {
      this.spindriftMesh.setColorAt(i, _color);
    }
    if (this.spindriftMesh.instanceColor) {
      this.spindriftMesh.instanceColor.setUsage(THREE.StaticDrawUsage);
      this.spindriftMesh.instanceColor.needsUpdate = true;
    }
    this.scene.add(this.spindriftMesh);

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
    this.windAccumX = 0;
    this.windAccumY = 0;
    this.windAccumZ = 0;
    this.fallAccumY = 0;
    this.lastSdFlipCurlU = null;
    this.lastSdUvFilledCount = 0;
    this.hasPendingSpindrift = false;
  }

  /**
   * Keeps GPU toroidal drift accumulators, spindrift curls, and tracked camera velocity
   * continuous across 128 m floating-origin rebases.
   */
  handleWorldRebased(deltaX: number, deltaY: number, deltaZ: number): void {
    this.windAccumX -= deltaX;
    this.windAccumY -= deltaY;
    this.windAccumZ -= deltaZ;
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
    deferSpindrift = false,
  ): void {
    const dt = clampFinite(frameDtSec, 0, 0.1, 0);
    const snap = this.snapNextSync;
    if (!snap && dt <= 0) {
      this.hasPendingSpindrift = false;
      return;
    }
    this.snapNextSync = false;
    if (dt > 0) {
      this.simTimeSec += dt;
    }

    const weather = simState.activeWeather;
    const stageDef = getStageDef(simState.activeStageId) ?? STAGE_SUNNY_BLUE;
    const palette = stageDef.palette;
    const blizzardDim = clampFinite(weather.blizzardDim, 0, 1, 0);
    const lerpAlpha = snap ? 1 : 1 - Math.exp(-9.5 * dt);

    // 1. Update shared biome + blizzard dimming uniforms & FogExp2 (clamped >= 65m)
    _biomeTarget.set(palette.biomeTint);
    this.sharedUniforms.uBiomeTint.value.lerp(_biomeTarget, lerpAlpha);
    this.sharedUniforms.uBlizzardDim.value = blizzardDim;

    const clampedFogDist = Math.max(MIN_FOG_DISTANCE_M, finiteOr(weather.fogDistanceM, 180));
    const tr = simState.campaign.transition;
    const whiteout =
      tr.theme === 'whiteout_angels' ? clampFinite(tr.whiteoutIntensity, 0, 1, 0) : 0;
    const whiteoutDaylight =
      tr.theme === 'whiteout_angels' ? clampFinite(tr.whiteoutDaylight, 0, 1, 1) : 1;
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

    const sunsetP = clampFinite(simState.sunsetProgress, 0, 1, 0);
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
      this.windAccumX = centerX;
      this.windAccumY = centerY;
      this.windAccumZ = centerZ;
      this.fallAccumY = 0;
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

    const isPersp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    const aspect = isPersp
      ? clampFinite((camera as THREE.PerspectiveCamera).aspect, 0.4, 2.5, 16 / 9)
      : 16 / 9;
    const portraitScale = 1 + clamp((1.0 - aspect) / 0.55, 0, 1) * 0.38;

    const windLateral = finiteOr(weather.windLateral, 0);
    const baseWindX = windLateral - _camRight.x * 16.5 * whiteout;
    const baseWindY = -_camRight.y * 16.5 * whiteout;
    const baseWindZ = -_camRight.z * 16.5 * whiteout;

    // 4. Update GPU toroidal snow volume uniforms (O(1) CPU, 0 B/frame GPU bufferSubData)
    if (targetCount > 0) {
      const fallMult =
        style === 'sunny'
          ? 0.34
          : style === 'crisp'
            ? 0.72
            : 1.15 + whiteout * 0.55;
      const flutterAmp = style === 'sunny' ? 0.95 : style === 'crisp' ? 2.05 : 3.25;
      const styleAlpha = style === 'sunny' ? 0.92 : style === 'crisp' ? 0.82 : 0.86;

      this.windAccumX += baseWindX * dt;
      this.windAccumY += baseWindY * dt;
      this.windAccumZ += baseWindZ * dt;
      this.fallAccumY = wrapPositive(this.fallAccumY + fallMult * dt, FALL_ACCUM_PERIOD);

      const u = this.snowGpuUniforms;
      u.uTime.value = this.simTimeSec;
      u.uFallAccumY.value = this.fallAccumY;
      u.uRelDrift.value.set(
        wrapModuloFast(this.windAccumX - centerX, BOX_W, BOX_W * 0.5, INV_BOX_W),
        wrapModuloFast(this.windAccumY - centerY, BOX_H, BOX_H * 0.5, INV_BOX_H),
        wrapModuloFast(this.windAccumZ - centerZ, BOX_D, BOX_D * 0.5, INV_BOX_D),
      );
      u.uCenterPos.value.set(centerX, centerY, centerZ);
      u.uCamPos.value.set(camPosX, camPosY, camPosZ);
      u.uCamVel.value.set(camVx, camVy, camVz);
      u.uCamRight.value.copy(_camRight);
      u.uCamUp.value.copy(_camUp);
      u.uCamFwd.value.copy(_camForward);
      u.uBaseWind.value.set(baseWindX, baseWindY, baseWindZ);
      u.uStyle.value = style === 'sunny' ? 0 : style === 'crisp' ? 1 : 2;
      u.uFallMult.value = fallMult;
      u.uFlutterAmp.value = flutterAmp;
      u.uStyleAlpha.value = styleAlpha;
      u.uFogDensity.value = this.fog.density;
      u.uBlizzardDim.value = blizzardDim;
      u.uWhiteout.value = whiteout;
      u.uPortraitScale.value = portraitScale;
      this.instancedMesh.count = targetCount;
    } else {
      this.instancedMesh.count = 0;
    }

    // 5. Update ground-skimming spindrift wisps (or defer until after ClipmapDataStore.update())
    if (deferSpindrift) {
      this.hasPendingSpindrift = true;
      this.pendingSdStyle = style;
      this.pendingSdDt = dt;
      this.pendingSdWhiteout = whiteout;
      this.pendingSdPortraitScale = portraitScale;
      this.pendingSdCamPosX = camPosX;
      this.pendingSdCamPosY = camPosY;
      this.pendingSdCamPosZ = camPosZ;
      this.pendingSdCenterX = sdCenterX;
      this.pendingSdCenterZ = sdCenterZ;
      this.pendingSdWindX = baseWindX;
      this.pendingSdWindZ = baseWindZ;
      this.pendingSdCamRightX = _camRight.x;
      this.pendingSdCamRightY = _camRight.y;
      this.pendingSdCamRightZ = _camRight.z;
      this.pendingSdCamFwdX = _camForward.x;
      this.pendingSdCamFwdY = _camForward.y;
      this.pendingSdCamFwdZ = _camForward.z;
    } else {
      this.hasPendingSpindrift = false;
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
        _camRight.x,
        _camRight.y,
        _camRight.z,
        _camForward.x,
        _camForward.y,
        _camForward.z,
      );
    }
  }

  /**
   * Executes a spindrift wisp pass deferred by `sync(..., deferSpindrift = true)`.
   * Calling this right after `ClipmapDataStore.update()` guarantees the L0 CPU height
   * mirror is already synced to the current `fieldRevision`, eliminating 1-frame fallback lag.
   */
  flushDeferredSpindrift(simState: ReadonlySimState): void {
    if (!this.hasPendingSpindrift) return;
    this.hasPendingSpindrift = false;
    this.updateSpindriftWisps(
      simState,
      this.pendingSdStyle,
      this.pendingSdDt,
      this.pendingSdWhiteout,
      this.pendingSdPortraitScale,
      this.pendingSdCamPosX,
      this.pendingSdCamPosY,
      this.pendingSdCamPosZ,
      this.pendingSdCenterX,
      this.pendingSdCenterZ,
      this.pendingSdWindX,
      this.pendingSdWindZ,
      this.pendingSdCamRightX,
      this.pendingSdCamRightY,
      this.pendingSdCamRightZ,
      this.pendingSdCamFwdX,
      this.pendingSdCamFwdY,
      this.pendingSdCamFwdZ,
    );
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
    camRightX: number,
    camRightY: number,
    camRightZ: number,
    camFwdX: number,
    camFwdY: number,
    camFwdZ: number,
  ): void {
    const weather = simState.activeWeather;
    const windSpeed = Math.sqrt(baseWindX * baseWindX + baseWindZ * baseWindZ);
    const blizzardIntensity = clampFinite(weather.blizzardIntensity, 0, 1, 0);

    let targetCount = 0;
    let strength = 0;
    if (style === 'blizzard') {
      const stormBoost = Math.max(blizzardIntensity, whiteout);
      targetCount = Math.min(MAX_SPINDRIFT_PARTICLES, Math.round(56 + 16 * stormBoost));
      strength = clamp(0.72 + 0.22 * stormBoost, 0, 0.94);
    } else if (style === 'crisp') {
      targetCount = Math.min(MAX_SPINDRIFT_PARTICLES, 36);
      strength = 0.54;
    } else if (weather.snowParticleCount > 0 && windSpeed > 3.2) {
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
    const invHalfW = 1 / halfW;
    const invHalfD = 1 / halfD;
    const simT = this.simTimeSec;
    const field = simState.mountainField;
    const fallbackGroundY = finiteOr(simState.currSkier.groundY, 0);

    // Check ClipmapDataStore L0 mirror readiness once per frame; otherwise pre-collect candidate spines once
    const clipStore = this.clipmapStore;
    const canUseClipmapL0 =
      field !== undefined &&
      clipStore !== null &&
      clipStore.isL0MirrorSynced(field.worldSeed, field.fieldRevision);
    const fieldOffX = field ? field.originOffsetX : 0;
    const fieldOffY = field ? field.originOffsetY : 0;
    const fieldOffZ = field ? field.originOffsetZ : 0;

    let candidateSpines: SpineView[] | undefined;
    if (field && !canUseClipmapL0 && typeof field.collectSpinesInBounds === 'function') {
      this.sdSpinesScratch.length = 0;
      field.collectSpinesInBounds(
        sdCenterX - halfW,
        sdCenterX + halfW,
        sdCenterZ - halfD,
        sdCenterZ + halfD,
        16,
        this.sdSpinesScratch,
      );
      if (this.sdSpinesScratch.length > 0) {
        candidateSpines = this.sdSpinesScratch;
      }
    }

    const driftScale = style === 'blizzard' ? 0.78 : 0.62;
    const sdWindX = baseWindX * driftScale + (Math.abs(baseWindX) < 0.8 ? 1.8 : 0);
    const sdWindZ = baseWindZ * driftScale;

    // Flip calligraphic curl horizontally when wind blows right-to-left across camera screen
    const windScreenRight = sdWindX * camRightX + sdWindZ * camRightZ;
    const flipCurlU = windScreenRight < 0;
    if (this.lastSdFlipCurlU !== flipCurlU || targetCount > this.lastSdUvFilledCount) {
      const curlRect = SNOW_SPRITE_UV_RECTS.spindriftCurl;
      const uvOffX = flipCurlU ? curlRect.uOffset + curlRect.uScale : curlRect.uOffset;
      const uvScaleX = flipCurlU ? -curlRect.uScale : curlRect.uScale;
      for (let i = 0; i < targetCount; i++) {
        const uvIdx = i * 4;
        this.sdUvRects[uvIdx] = uvOffX;
        this.sdUvRects[uvIdx + 1] = curlRect.vOffset;
        this.sdUvRects[uvIdx + 2] = uvScaleX;
        this.sdUvRects[uvIdx + 3] = curlRect.vScale;
      }
      this.lastSdFlipCurlU = flipCurlU;
      this.lastSdUvFilledCount = targetCount;
      markAttributeUploadRange(this.sdUvAttr, 0, targetCount * 4);
    }

    const sdPortraitScale = 1 + (portraitScale - 1) * 0.5;
    const sizeMult = (style === 'blizzard' ? 1.18 + whiteout * 0.22 : 0.94) * sdPortraitScale;
    const matArr = this.spindriftMesh.instanceMatrix.array as Float32Array;
    const sdAlphaArr = this.sdAlphas;

    for (let i = 0; i < targetCount; i++) {
      const ph = simT * this.sdFreq[i]! + this.sdPhase[i]!;
      const spdScale = this.sdSpeedScale[i]!;
      const swirlX = Math.cos(ph) * 0.85;
      const swirlZ = Math.sin(ph * 0.78 + 1.1) * 0.65;

      const dx = wrapModuloFast(
        this.sdPx[i]! + (sdWindX * spdScale + swirlX) * dt - sdCenterX,
        SPINDRIFT_BOX_W,
        halfW,
        INV_SPINDRIFT_BOX_W,
      );
      const dz = wrapModuloFast(
        this.sdPz[i]! + (sdWindZ * spdScale + swirlZ) * dt - sdCenterZ,
        SPINDRIFT_BOX_D,
        halfD,
        INV_SPINDRIFT_BOX_D,
      );
      const wx = sdCenterX + dx;
      const wz = sdCenterZ + dz;

      let groundY = fallbackGroundY;
      if (field) {
        if (canUseClipmapL0 && clipStore) {
          const mirrorAbsY = clipStore.trySampleRefinedL0HeightAbs(
            wx + fieldOffX,
            wz + fieldOffZ,
          );
          groundY = Number.isFinite(mirrorAbsY)
            ? mirrorAbsY - fieldOffY
            : field.evaluateHeight(wx, wz, candidateSpines);
        } else {
          groundY = field.evaluateHeight(wx, wz, candidateSpines);
        }
      }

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
      const dist = Math.sqrt(toCamXRaw * toCamXRaw + toCamYRaw * toCamYRaw + toCamZRaw * toCamZRaw);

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

      let axY_x = -axZ_x * axZ_y;
      let axY_y = 1 - axZ_y * axZ_y;
      let axY_z = -axZ_z * axZ_y;
      const lenY = Math.sqrt(axY_x * axY_x + axY_y * axY_y + axY_z * axY_z);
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
      const lenX = Math.sqrt(axX_x * axX_x + axX_y * axX_y + axX_z * axX_z);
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

      const mo = i * 16;
      matArr[mo] = rAxX_x * sx;
      matArr[mo + 1] = rAxX_y * sx;
      matArr[mo + 2] = rAxX_z * sx;
      matArr[mo + 3] = 0;
      matArr[mo + 4] = rAxY_x * sy;
      matArr[mo + 5] = rAxY_y * sy;
      matArr[mo + 6] = rAxY_z * sy;
      matArr[mo + 7] = 0;
      matArr[mo + 8] = axZ_x;
      matArr[mo + 9] = axZ_y;
      matArr[mo + 10] = axZ_z;
      matArr[mo + 11] = 0;
      matArr[mo + 12] = wx;
      matArr[mo + 13] = wy;
      matArr[mo + 14] = wz;
      matArr[mo + 15] = 1;

      const edgeNorm = Math.max(Math.abs(dx) * invHalfW, Math.abs(dz) * invHalfD);
      const boxFade = 1 - smootherstep(0.68, 1.0, edgeNorm);
      const nearFade = smootherstep(2.4, 5.5, dist);
      const farFade = 1 - smootherstep(24.0, 38.0, dist);
      const gustPulse = 0.68 + 0.32 * Math.sin(ph);

      sdAlphaArr[i] = clamp(
        strength * 0.74 * boxFade * nearFade * farFade * gustPulse,
        0,
        1,
      );
    }

    this.spindriftMesh.count = targetCount;
    markAttributeUploadRange(this.spindriftMesh.instanceMatrix, 0, targetCount * 16);
    markAttributeUploadRange(this.sdAlphaAttr, 0, targetCount);
  }

  dispose(): void {
    this.gfx.disposeObject(this.instancedMesh);
    this.gfx.disposeObject(this.spindriftMesh);
  }
}
