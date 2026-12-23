/// <reference types="vite/client" />
/// <reference path="../../../vite-env.d.ts" />
import * as THREE from 'three';
import { clamp } from '../../../core/math';
import cloudSpritesUrl from '../assets/cloudSprites.png?pad=0&format=webp';
import type { GraphicsUtils } from '../graphicsUtils';
import { makeHeadlessFallbackTexture } from './proceduralModelUtils';

export const FOLK_SKY_TEX_WIDTH = 4096;
export const FOLK_SKY_TEX_HEIGHT = 1024;
export const CLOUD_SPRITE_SHEET_WIDTH = 1024;
export const CLOUD_SPRITE_SHEET_HEIGHT = 256;
const DESIGN_WIDTH = 2048;
const PHI_CONJUGATE = 0.6180339887498949;
const CLOUD_BAND_MIN_Y = 150;
const CLOUD_BAND_MAX_Y = 420;
const CLOUD_MIN_TOP_Y = 95;

export type CloudType = 'wispyCurl' | 'puffyCumulus' | 'layeredWave';

export interface CloudSpriteRect {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly aspect: number;
}

export const CLOUD_SPRITE_RECTS: Readonly<Record<CloudType, CloudSpriteRect>> = {
  wispyCurl: { sx: 16, sy: 71, sw: 308, sh: 113, aspect: 308 / 113 },
  puffyCumulus: { sx: 358, sy: 30, sw: 264, sh: 196, aspect: 264 / 196 },
  layeredWave: { sx: 664, sy: 48, sw: 335, sh: 159, aspect: 335 / 159 },
};

export interface CloudTypeProportions {
  readonly wispyCurl: number;
  readonly puffyCumulus: number;
  readonly layeredWave: number;
}

export const CLOUD_TOTAL_DENSITY = 1.0;

export const CLOUD_TYPE_PROPORTIONS: CloudTypeProportions = {
  wispyCurl: 1 / 3,
  puffyCumulus: 1 / 3,
  layeredWave: 1 / 3,
};

export interface CloudClusterSpec {
  readonly cloudType: CloudType;
  readonly cx: number;
  readonly baseY: number;
  readonly halfWidth: number;
  readonly height: number;
  readonly variant?: 'front' | 'back';
  readonly flipX?: boolean;
  readonly alpha?: number;
}

function makeCloudSpec(
  cloudType: CloudType,
  cx: number,
  baseY: number,
  halfWidth: number,
  opts?: {
    readonly variant?: 'front' | 'back';
    readonly flipX?: boolean;
    readonly alpha?: number;
  },
): CloudClusterSpec {
  const height = (halfWidth * 2) / CLOUD_SPRITE_RECTS[cloudType].aspect;
  return {
    cloudType,
    cx,
    baseY,
    halfWidth,
    height,
    variant: opts?.variant,
    flipX: opts?.flipX,
    alpha: opts?.alpha,
  };
}

const CLOUD_CLUSTERS: readonly CloudClusterSpec[] = [
  // Back layer clouds painted first for subtle alpine depth
  makeCloudSpec('layeredWave', 260, 365, 104, { variant: 'back', flipX: true, alpha: 0.84 }),
  makeCloudSpec('wispyCurl', 520, 200, 96, { variant: 'back', alpha: 0.86 }),
  // Front layer clouds across the full 360-degree panorama (initial downhill view ~600..1450)
  makeCloudSpec('puffyCumulus', 360, 384, 86, { flipX: true }),
  makeCloudSpec('wispyCurl', 720, 308, 112),
  makeCloudSpec('puffyCumulus', 1030, 368, 100),
  makeCloudSpec('layeredWave', 1365, 358, 118),
  makeCloudSpec('puffyCumulus', 1585, 218, 74),
  makeCloudSpec('wispyCurl', 1715, 376, 108),
  makeCloudSpec('layeredWave', 1985, 326, 98),
];

function traceFallbackCloudPath(
  ctx: CanvasRenderingContext2D,
  cluster: CloudClusterSpec,
): void {
  const hw = cluster.halfWidth;
  const h = cluster.height;

  ctx.beginPath();
  if (cluster.cloudType === 'wispyCurl') {
    const rLeft = Math.min(hw * 0.24, h * 0.34);
    const rMain = Math.min(hw * 0.3, h * 0.42);
    ctx.arc(-hw * 0.62, h * 0.56, rLeft, 0, Math.PI * 2, false);
    ctx.moveTo(-hw * 0.34 + rMain, h * 0.46);
    ctx.arc(-hw * 0.34, h * 0.46, rMain, 0, Math.PI * 2, false);
    ctx.moveTo(-hw * 0.56, h * 0.88);
    ctx.bezierCurveTo(-hw * 0.08, h * 0.9, hw * 0.42, h * 0.44, hw * 0.88, h * 0.72);
    ctx.bezierCurveTo(hw * 0.54, h * 0.54, hw * 0.12, h * 0.66, -hw * 0.16, h * 0.44);
    ctx.lineTo(-hw * 0.56, h * 0.88);
    ctx.closePath();
    return;
  }

  if (cluster.cloudType === 'layeredWave') {
    const rMid = Math.min(hw * 0.32, h * 0.46);
    const rLeft = Math.min(hw * 0.22, h * 0.32);
    const rRight = Math.min(hw * 0.24, h * 0.34);
    ctx.moveTo(-hw * 0.94, h * 0.88);
    ctx.quadraticCurveTo(-hw * 0.36, h * 0.54, 0, h * 0.88);
    ctx.quadraticCurveTo(hw * 0.48, h * 0.96, hw * 0.94, h * 0.84);
    ctx.quadraticCurveTo(hw * 0.52, h * 0.5, -hw * 0.94, h * 0.88);
    ctx.closePath();
    ctx.moveTo(rMid, h * 0.48);
    ctx.arc(0, h * 0.48, rMid, 0, Math.PI * 2, false);
    ctx.moveTo(-hw * 0.38 + rLeft, h * 0.64);
    ctx.arc(-hw * 0.38, h * 0.64, rLeft, 0, Math.PI * 2, false);
    ctx.moveTo(hw * 0.4 + rRight, h * 0.62);
    ctx.arc(hw * 0.4, h * 0.62, rRight, 0, Math.PI * 2, false);
    return;
  }

  // 'puffyCumulus'
  const baseR = Math.min(14, h * 0.14);
  ctx.moveTo(-hw * 0.82 + baseR, h - baseR * 2);
  ctx.lineTo(hw * 0.82 - baseR, h - baseR * 2);
  ctx.arc(hw * 0.82 - baseR, h - baseR, baseR, -Math.PI * 0.5, Math.PI * 0.5, false);
  ctx.lineTo(-hw * 0.82 + baseR, h);
  ctx.arc(-hw * 0.82 + baseR, h - baseR, baseR, Math.PI * 0.5, Math.PI * 1.5, false);
  ctx.closePath();

  const domes: readonly [number, number, number][] = [
    [-hw * 0.52, h * 0.68, Math.min(hw * 0.24, h * 0.26)],
    [-hw * 0.24, h * 0.48, Math.min(hw * 0.28, h * 0.3)],
    [hw * 0.04, h * 0.34, Math.min(hw * 0.32, h * 0.34)],
    [hw * 0.42, h * 0.54, Math.min(hw * 0.25, h * 0.27)],
    [hw * 0.64, h * 0.72, Math.min(hw * 0.2, h * 0.22)],
  ];
  for (let i = 0; i < domes.length; i++) {
    const [dx, dy, r] = domes[i]!;
    ctx.moveTo(dx + r, dy);
    ctx.arc(dx, dy, r, 0, Math.PI * 2, false);
  }
}

function fillTaperedRibbonPath(
  ctx: CanvasRenderingContext2D,
  ptsX: Float32Array,
  ptsY: Float32Array,
  halfWidths: Float32Array,
  count: number,
): void {
  const leftX = new Float32Array(count);
  const leftY = new Float32Array(count);
  const rightX = new Float32Array(count);
  const rightY = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const prevIdx = Math.max(0, i - 1);
    const nextIdx = Math.min(count - 1, i + 1);
    const dx = ptsX[nextIdx]! - ptsX[prevIdx]!;
    const dy = ptsY[nextIdx]! - ptsY[prevIdx]!;
    const len = Math.hypot(dx, dy) || 1;
    const px = -dy / len;
    const py = dx / len;
    const hw = halfWidths[i]!;
    leftX[i] = ptsX[i]! + px * hw;
    leftY[i] = ptsY[i]! + py * hw;
    rightX[i] = ptsX[i]! - px * hw;
    rightY[i] = ptsY[i]! - py * hw;
  }

  ctx.beginPath();
  ctx.moveTo(leftX[0]!, leftY[0]!);
  for (let i = 1; i < count; i++) {
    ctx.lineTo(leftX[i]!, leftY[i]!);
  }
  for (let i = count - 1; i >= 0; i--) {
    ctx.lineTo(rightX[i]!, rightY[i]!);
  }
  ctx.closePath();
  ctx.fill();
}

function drawVoluteSpiral(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  maxRadius: number,
  turns: number,
  dir: 1 | -1,
  startAngle: number,
  baseStrokeWidth: number,
  color: string,
): void {
  const segs = 96;
  const count = segs + 1;
  const ptsX = new Float32Array(count);
  const ptsY = new Float32Array(count);
  const halfWidths = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const t = i / segs;
    const ang = startAngle + dir * t * turns * Math.PI * 2;
    const rad = maxRadius * (1 - t * 0.9);
    ptsX[i] = cx + Math.cos(ang) * rad;
    ptsY[i] = cy + Math.sin(ang) * rad;

    const entryEase = Math.sin(Math.min(1, t / 0.08) * Math.PI * 0.5);
    const baseHalf = Math.max(0.45, baseStrokeWidth * (0.55 - t * 0.34));
    halfWidths[i] = baseHalf * (0.35 + 0.65 * entryEase);
  }

  ctx.fillStyle = color;
  fillTaperedRibbonPath(ctx, ptsX, ptsY, halfWidths, count);
}

function paintFallbackCloudClusterAt(
  ctx: CanvasRenderingContext2D,
  cluster: CloudClusterSpec,
  cx: number,
): void {
  const hw = cluster.halfWidth;
  const h = cluster.height;
  const isBack = cluster.variant === 'back';

  ctx.save();
  ctx.globalAlpha = cluster.alpha ?? 1;
  ctx.translate(cx, cluster.baseY - h);
  if (cluster.flipX) {
    ctx.scale(-1, 1);
  }

  traceFallbackCloudPath(ctx, cluster);
  ctx.clip();

  const bodyGrad = ctx.createLinearGradient(0, 0, 0, h);
  if (isBack) {
    bodyGrad.addColorStop(0, '#e5f3fc');
    bodyGrad.addColorStop(0.6, '#d3ebf9');
    bodyGrad.addColorStop(1, '#badff4');
  } else {
    bodyGrad.addColorStop(0, '#ffffff');
    bodyGrad.addColorStop(0.58, '#f4fafe');
    bodyGrad.addColorStop(0.85, '#e2f2fc');
    bodyGrad.addColorStop(1, '#cde6f6');
  }
  ctx.fillStyle = bodyGrad;
  ctx.fillRect(-hw - 4, -4, (hw + 4) * 2, h + 8);

  const spiralColor = isBack ? '#93cce9' : '#7ebfe3';
  if (cluster.cloudType === 'wispyCurl') {
    drawVoluteSpiral(
      ctx,
      -hw * 0.34,
      h * 0.46,
      Math.max(4, h * 0.2),
      1.85,
      1,
      0.8,
      Math.max(1.5, h * 0.025),
      spiralColor,
    );
  } else if (cluster.cloudType === 'layeredWave') {
    drawVoluteSpiral(
      ctx,
      0,
      h * 0.52,
      Math.max(4, h * 0.18),
      1.75,
      1,
      1.2,
      Math.max(1.5, h * 0.022),
      spiralColor,
    );
  } else {
    drawVoluteSpiral(
      ctx,
      hw * 0.04,
      h * 0.38,
      Math.max(4, h * 0.16),
      1.85,
      -1,
      0.5,
      Math.max(1.5, h * 0.02),
      spiralColor,
    );
  }

  ctx.restore();
}

function paintCloudSpriteAt(
  ctx: CanvasRenderingContext2D,
  cluster: CloudClusterSpec,
  cx: number,
  cloudSpriteSource: CanvasImageSource,
): void {
  const rect = CLOUD_SPRITE_RECTS[cluster.cloudType];
  ctx.save();
  ctx.globalAlpha = cluster.alpha ?? 1;
  ctx.translate(cx, cluster.baseY - cluster.height);
  if (cluster.flipX) {
    ctx.scale(-1, 1);
  }
  ctx.drawImage(
    cloudSpriteSource,
    rect.sx,
    rect.sy,
    rect.sw,
    rect.sh,
    -cluster.halfWidth,
    0,
    cluster.halfWidth * 2,
    cluster.height,
  );
  ctx.restore();
}

function wrapDesignX(x: number): number {
  return ((x % DESIGN_WIDTH) + DESIGN_WIDTH) % DESIGN_WIDTH;
}

function cloneCloudClusterExtra(
  template: CloudClusterSpec,
  extraIndex: number,
  typeIndex: number,
): CloudClusterSpec {
  const shiftStep = extraIndex + 1;
  const cx = wrapDesignX(template.cx + (shiftStep + typeIndex * 0.31) * DESIGN_WIDTH * PHI_CONJUGATE);
  const yWave = Math.sin(shiftStep * 2.39996 + typeIndex * 1.7) * 26;
  const scale = 0.84 + 0.16 * ((extraIndex * PHI_CONJUGATE + typeIndex * 0.27) % 1);
  const halfWidth = Math.max(24, template.halfWidth * scale);
  const height = (halfWidth * 2) / CLOUD_SPRITE_RECTS[template.cloudType].aspect;
  const minBaseY = Math.max(CLOUD_BAND_MIN_Y, Math.ceil(CLOUD_MIN_TOP_Y + height));
  const baseY = clamp(Math.round(template.baseY + yWave), minBaseY, CLOUD_BAND_MAX_Y);

  return {
    cloudType: template.cloudType,
    cx,
    baseY,
    halfWidth,
    height,
    variant: template.variant,
    flipX: template.flipX,
    alpha: template.alpha,
  };
}

/**
 * Selects cloud clusters matching `density` (`1.0` = all 9 curated clusters) and normalized
 * `proportions` via largest-remainder apportionment, deterministically cloning extra wrap-safe
 * clouds when a type count exceeds its curated pool and ensuring `'back'` clouds precede `'front'`.
 */
export function selectCloudClustersForSky(
  density = CLOUD_TOTAL_DENSITY,
  proportions: CloudTypeProportions = CLOUD_TYPE_PROPORTIONS,
): CloudClusterSpec[] {
  if (!Number.isFinite(density) || density <= 0) {
    return [];
  }

  const targetTotal = Math.round(CLOUD_CLUSTERS.length * density);
  if (targetTotal <= 0) {
    return [];
  }

  const rawWeights: readonly [number, number, number] = [
    Number.isFinite(proportions.wispyCurl) ? Math.max(0, proportions.wispyCurl) : 0,
    Number.isFinite(proportions.puffyCumulus) ? Math.max(0, proportions.puffyCumulus) : 0,
    Number.isFinite(proportions.layeredWave) ? Math.max(0, proportions.layeredWave) : 0,
  ];
  const weightSum = rawWeights[0] + rawWeights[1] + rawWeights[2];
  if (weightSum <= 0) {
    return [];
  }

  const types: readonly CloudType[] = ['wispyCurl', 'puffyCumulus', 'layeredWave'];
  const counts: [number, number, number] = [0, 0, 0];
  const remainders: { idx: number; rem: number }[] = [];
  let allocated = 0;

  for (let i = 0; i < types.length; i++) {
    const w = rawWeights[i]!;
    if (w <= 0) {
      continue;
    }
    const quota = (targetTotal * w) / weightSum;
    const floored = Math.floor(quota);
    counts[i] = floored;
    allocated += floored;
    remainders.push({ idx: i, rem: quota - floored });
  }

  remainders.sort((a, b) => b.rem - a.rem || a.idx - b.idx);
  let remaining = targetTotal - allocated;
  for (let i = 0; i < remainders.length && remaining > 0; i++) {
    counts[remainders[i]!.idx]! += 1;
    remaining -= 1;
  }

  const countByType: Record<CloudType, number> = {
    wispyCurl: counts[0],
    puffyCumulus: counts[1],
    layeredWave: counts[2],
  };

  // Slice curated pools in original CLOUD_CLUSTERS order so default (1.0) preserves curated layout exactly
  const pickedByType: Record<CloudType, number> = {
    wispyCurl: 0,
    puffyCumulus: 0,
    layeredWave: 0,
  };
  const poolsByType: Record<CloudType, CloudClusterSpec[]> = {
    wispyCurl: [],
    puffyCumulus: [],
    layeredWave: [],
  };
  const backSelected: CloudClusterSpec[] = [];
  const frontSelected: CloudClusterSpec[] = [];

  for (let i = 0; i < CLOUD_CLUSTERS.length; i++) {
    const cluster = CLOUD_CLUSTERS[i]!;
    poolsByType[cluster.cloudType].push(cluster);
    if (pickedByType[cluster.cloudType] < countByType[cluster.cloudType]) {
      pickedByType[cluster.cloudType] += 1;
      if (cluster.variant === 'back') {
        backSelected.push(cluster);
      } else {
        frontSelected.push(cluster);
      }
    }
  }

  for (let typeIdx = 0; typeIdx < types.length; typeIdx++) {
    const cloudType = types[typeIdx]!;
    const desired = countByType[cloudType];
    const pool = poolsByType[cloudType];
    for (let idx = pool.length; idx < desired; idx++) {
      const template = pool[idx % pool.length]!;
      const extra = cloneCloudClusterExtra(template, idx - pool.length, typeIdx);
      if (extra.variant === 'back') {
        backSelected.push(extra);
      } else {
        frontSelected.push(extra);
      }
    }
  }

  return [...backSelected, ...frontSelected];
}

/**
 * Paints the seamless 4096x1024 panoramic stylized folk-art cloud layer using extracted
 * artwork sprites (or immediate procedural silhouettes until `cloudSprites.png` finishes loading).
 * Clusters near the horizontal edges are drawn wrapped modulo 2048px logical space for zero azimuth seams.
 */
export function drawFolkSkyClouds(
  ctx: CanvasRenderingContext2D,
  density = CLOUD_TOTAL_DENSITY,
  proportions: CloudTypeProportions = CLOUD_TYPE_PROPORTIONS,
  cloudSpriteSource?: CanvasImageSource | null,
): void {
  const clusters = selectCloudClustersForSky(density, proportions);

  ctx.save();
  ctx.clearRect(0, 0, FOLK_SKY_TEX_WIDTH, FOLK_SKY_TEX_HEIGHT);
  ctx.scale(2, 2);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  for (let i = 0; i < clusters.length; i++) {
    const cluster = clusters[i]!;
    for (const shift of [0, -DESIGN_WIDTH, DESIGN_WIDTH]) {
      const cx = cluster.cx + shift;
      if (cx + cluster.halfWidth + 24 < 0 || cx - cluster.halfWidth - 24 > DESIGN_WIDTH) {
        continue;
      }
      if (cloudSpriteSource) {
        paintCloudSpriteAt(ctx, cluster, cx, cloudSpriteSource);
      } else {
        paintFallbackCloudClusterAt(ctx, cluster, cx);
      }
    }
  }

  ctx.restore();
}

export interface FolkSkyTextures {
  readonly cloudTex: THREE.Texture;
}

function configurePanoramicSkyTexture(tex: THREE.Texture, premultiply = false): void {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  if (premultiply) {
    tex.premultiplyAlpha = true;
    tex.colorSpace = THREE.NoColorSpace;
  }
  tex.needsUpdate = true;
}

/**
 * Creates and caches the seamless panoramic stylized cloud texture
 * for the folk-tale `SkyDome`. Zero per-frame allocations and zero GPU leaks.
 */
export function createFolkSkyTextures(gfx: GraphicsUtils): FolkSkyTextures {
  let cloudTex: THREE.Texture;

  if (typeof document === 'undefined') {
    cloudTex = makeHeadlessFallbackTexture(
      gfx,
      'FolkSkyCloudsTexFallback',
      245,
      251,
      255,
      0,
    );
    configurePanoramicSkyTexture(cloudTex, true);
  } else {
    const canvas = document.createElement('canvas');
    const hasAsyncImage = typeof Image !== 'undefined';
    // Keep full 4096x1024 dimensions so WebGL2 texStorage2D allocates matching immutable storage once,
    // while setting source.dataReady = false to skip the boot-time 16 MiB texSubImage2D transfer and
    // redundant procedural paint until cloudSprites finishes decoding (or errors) (PERF-ENT-04).
    canvas.width = FOLK_SKY_TEX_WIDTH;
    canvas.height = FOLK_SKY_TEX_HEIGHT;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Failed to create 2D context for FolkSkyCloudsTex');
    }

    if (!hasAsyncImage) {
      drawFolkSkyClouds(ctx);
    }

    cloudTex = new THREE.CanvasTexture(canvas);
    cloudTex.name = 'FolkSkyCloudsTex';
    if (hasAsyncImage) {
      cloudTex.source.dataReady = false;
    }
    configurePanoramicSkyTexture(cloudTex, true);
    gfx.markAsCache(cloudTex, 'FolkSkyCloudsTex');

    let disposed = false;
    cloudTex.addEventListener('dispose', () => {
      disposed = true;
    });

    if (hasAsyncImage) {
      const commitProceduralFallback = (): void => {
        if (disposed) return;
        drawFolkSkyClouds(ctx);
        cloudTex.source.dataReady = true;
        cloudTex.needsUpdate = true;
      };
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        if (disposed) return;
        const srcW = img.naturalWidth || img.width;
        const srcH = img.naturalHeight || img.height;
        if (srcW !== CLOUD_SPRITE_SHEET_WIDTH || srcH !== CLOUD_SPRITE_SHEET_HEIGHT) {
          commitProceduralFallback();
          return;
        }
        drawFolkSkyClouds(ctx, CLOUD_TOTAL_DENSITY, CLOUD_TYPE_PROPORTIONS, img);
        cloudTex.source.dataReady = true;
        cloudTex.needsUpdate = true;
      };
      img.onerror = commitProceduralFallback;
      img.src = cloudSpritesUrl;
    }
  }

  return { cloudTex };
}
