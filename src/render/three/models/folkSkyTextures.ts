import * as THREE from 'three';
import { clamp } from '../../../core/math';
import type { GraphicsUtils } from '../graphicsUtils';
import { createProceduralCanvasTexture } from './proceduralModelUtils';

export const FOLK_SKY_TEX_WIDTH = 4096;
export const FOLK_SKY_TEX_HEIGHT = 1024;
const DESIGN_WIDTH = 2048;
const PHI_CONJUGATE = 0.6180339887498949;
const CLOUD_BAND_MIN_Y = 150;
const CLOUD_BAND_MAX_Y = 420;
const SWIRL_BAND_MIN_Y = 110;
const SWIRL_BAND_MAX_Y = 440;

export type CloudType = 'backBank' | 'heroBank' | 'smallPuff';

export interface CloudTypeProportions {
  readonly backBank: number;
  readonly heroBank: number;
  readonly smallPuff: number;
}

export const CLOUD_TOTAL_DENSITY = 1.0;

export const CLOUD_TYPE_PROPORTIONS: CloudTypeProportions = {
  backBank: 2 / 9,
  heroBank: 3 / 9,
  smallPuff: 4 / 9,
};

export const WIND_SWIRL_DENSITY = 1.0;

export interface CloudLobeSpec {
  readonly dx: number;
  readonly dy: number;
  readonly rx: number;
  readonly ry: number;
  readonly spiralRadius: number;
  readonly spiralDir: 1 | -1;
  readonly spiralStartAngle: number;
}

export interface CloudClusterSpec {
  readonly cloudType: CloudType;
  readonly cx: number;
  readonly baseY: number;
  readonly halfWidth: number;
  readonly bottomHeight: number;
  readonly variant?: 'front' | 'back';
  readonly lobes: readonly CloudLobeSpec[];
  readonly stippleSeeds: readonly [number, number, number][];
}

interface SwirlRibbonSpec {
  readonly x0: number;
  readonly y0: number;
  readonly c1x: number;
  readonly c1y: number;
  readonly c2x: number;
  readonly c2y: number;
  readonly x1: number;
  readonly y1: number;
  readonly maxHalfWidth: number;
  readonly spiralRadius: number;
  readonly spiralTurns: number;
  readonly spiralDir: 1 | -1;
  readonly alpha: number;
  readonly hasDots?: boolean;
}

const CLOUD_CLUSTERS: readonly CloudClusterSpec[] = [
  // Shaded pale-cerulean back silhouettes painted first for Concept Art Image 1 layered cloud depth
  {
    cloudType: 'backBank',
    cx: 268,
    baseY: 360,
    halfWidth: 88,
    bottomHeight: 18,
    variant: 'back',
    lobes: [
      { dx: -42, dy: -22, rx: 32, ry: 30, spiralRadius: 15, spiralDir: -1, spiralStartAngle: 0.7 },
      { dx: 10, dy: -40, rx: 40, ry: 38, spiralRadius: 19, spiralDir: 1, spiralStartAngle: 2.0 },
      { dx: 54, dy: -20, rx: 28, ry: 26, spiralRadius: 13, spiralDir: -1, spiralStartAngle: 1.1 },
    ],
    stippleSeeds: [[-36, -10, 1.5], [10, -11, 1.6], [42, -8, 1.4]],
  },
  {
    cloudType: 'backBank',
    cx: 992,
    baseY: 348,
    halfWidth: 96,
    bottomHeight: 20,
    variant: 'back',
    lobes: [
      { dx: -48, dy: -24, rx: 34, ry: 32, spiralRadius: 16, spiralDir: 1, spiralStartAngle: 1.4 },
      { dx: 6, dy: -46, rx: 44, ry: 42, spiralRadius: 21, spiralDir: -1, spiralStartAngle: 0.3 },
      { dx: 58, dy: -22, rx: 30, ry: 28, spiralRadius: 14, spiralDir: 1, spiralStartAngle: 2.5 },
    ],
    stippleSeeds: [[-40, -10, 1.5], [4, -12, 1.7], [46, -9, 1.4]],
  },
  // Foreground snow-white plump scalloped folk-art clouds (1:1 circular proportions, ~65% open blue sky)
  {
    cloudType: 'heroBank',
    cx: 308,
    baseY: 374,
    halfWidth: 106,
    bottomHeight: 20,
    lobes: [
      { dx: -72, dy: -14, rx: 26, ry: 25, spiralRadius: 13, spiralDir: 1, spiralStartAngle: 0.5 },
      { dx: -32, dy: -34, rx: 38, ry: 36, spiralRadius: 19, spiralDir: -1, spiralStartAngle: 2.2 },
      { dx: 20, dy: -42, rx: 44, ry: 42, spiralRadius: 22, spiralDir: 1, spiralStartAngle: 0.9 },
      { dx: 74, dy: -16, rx: 28, ry: 26, spiralRadius: 14, spiralDir: -1, spiralStartAngle: 1.7 },
    ],
    stippleSeeds: [
      [-64, -7, 1.6], [-28, -10, 1.8], [16, -9, 1.9], [54, -7, 1.6],
    ],
  },
  {
    // Cute compact floating 3-lobe puff
    cloudType: 'smallPuff',
    cx: 645,
    baseY: 408,
    halfWidth: 54,
    bottomHeight: 14,
    lobes: [
      { dx: -28, dy: -10, rx: 19, ry: 18, spiralRadius: 10, spiralDir: -1, spiralStartAngle: 0.8 },
      { dx: 0, dy: -24, rx: 28, ry: 27, spiralRadius: 15, spiralDir: 1, spiralStartAngle: 2.0 },
      { dx: 30, dy: -10, rx: 18, ry: 17, spiralRadius: 9, spiralDir: -1, spiralStartAngle: 2.6 },
    ],
    stippleSeeds: [
      [-24, -5, 1.4], [0, -6, 1.6], [24, -5, 1.4],
    ],
  },
  {
    // Hero double-bank alpine cumulus dead ahead of skier (u ~ 0.51)
    cloudType: 'heroBank',
    cx: 1048,
    baseY: 364,
    halfWidth: 126,
    bottomHeight: 24,
    lobes: [
      { dx: -92, dy: -14, rx: 28, ry: 26, spiralRadius: 14, spiralDir: -1, spiralStartAngle: 1.0 },
      { dx: -48, dy: -38, rx: 40, ry: 38, spiralRadius: 21, spiralDir: 1, spiralStartAngle: 2.7 },
      { dx: 6, dy: -52, rx: 48, ry: 46, spiralRadius: 25, spiralDir: -1, spiralStartAngle: 0.6 },
      { dx: 62, dy: -34, rx: 38, ry: 36, spiralRadius: 20, spiralDir: 1, spiralStartAngle: 1.8 },
      { dx: 100, dy: -14, rx: 24, ry: 22, spiralRadius: 12, spiralDir: -1, spiralStartAngle: 2.4 },
    ],
    stippleSeeds: [
      [-82, -7, 1.6], [-44, -10, 1.9], [-2, -11, 2.0], [42, -9, 1.8], [82, -7, 1.5],
    ],
  },
  {
    // Mid-upper floating cloudlet on right side of desktop horizon
    cloudType: 'smallPuff',
    cx: 1425,
    baseY: 282,
    halfWidth: 66,
    bottomHeight: 16,
    lobes: [
      { dx: -36, dy: -11, rx: 22, ry: 21, spiralRadius: 11, spiralDir: 1, spiralStartAngle: 1.3 },
      { dx: 0, dy: -28, rx: 32, ry: 31, spiralRadius: 17, spiralDir: -1, spiralStartAngle: 0.4 },
      { dx: 38, dy: -11, rx: 22, ry: 20, spiralRadius: 11, spiralDir: 1, spiralStartAngle: 2.3 },
    ],
    stippleSeeds: [
      [-28, -6, 1.5], [2, -7, 1.7], [30, -5, 1.4],
    ],
  },
  {
    // Asymmetric 4-lobe ridge cloud bank
    cloudType: 'heroBank',
    cx: 1745,
    baseY: 386,
    halfWidth: 98,
    bottomHeight: 20,
    lobes: [
      { dx: -66, dy: -13, rx: 25, ry: 24, spiralRadius: 13, spiralDir: -1, spiralStartAngle: 2.0 },
      { dx: -22, dy: -34, rx: 36, ry: 35, spiralRadius: 19, spiralDir: 1, spiralStartAngle: 0.7 },
      { dx: 28, dy: -30, rx: 34, ry: 32, spiralRadius: 17, spiralDir: -1, spiralStartAngle: 1.8 },
      { dx: 70, dy: -12, rx: 24, ry: 22, spiralRadius: 12, spiralDir: 1, spiralStartAngle: 2.9 },
    ],
    stippleSeeds: [
      [-56, -7, 1.5], [-18, -9, 1.8], [26, -8, 1.7], [60, -6, 1.5],
    ],
  },
  // Two airy upper-sky portrait cloudlets (visible in portrait mobile view)
  {
    cloudType: 'smallPuff',
    cx: 500,
    baseY: 172,
    halfWidth: 60,
    bottomHeight: 14,
    lobes: [
      { dx: -32, dy: -10, rx: 20, ry: 19, spiralRadius: 10, spiralDir: -1, spiralStartAngle: 0.9 },
      { dx: 2, dy: -26, rx: 30, ry: 29, spiralRadius: 15, spiralDir: 1, spiralStartAngle: 2.3 },
      { dx: 36, dy: -10, rx: 20, ry: 18, spiralRadius: 10, spiralDir: -1, spiralStartAngle: 1.2 },
    ],
    stippleSeeds: [
      [-26, -5, 1.4], [0, -6, 1.6], [26, -5, 1.4],
    ],
  },
  {
    cloudType: 'smallPuff',
    cx: 1860,
    baseY: 180,
    halfWidth: 58,
    bottomHeight: 14,
    lobes: [
      { dx: -30, dy: -10, rx: 19, ry: 18, spiralRadius: 10, spiralDir: 1, spiralStartAngle: 1.5 },
      { dx: 2, dy: -25, rx: 29, ry: 28, spiralRadius: 15, spiralDir: -1, spiralStartAngle: 0.3 },
      { dx: 34, dy: -9, rx: 19, ry: 18, spiralRadius: 9, spiralDir: 1, spiralStartAngle: 2.5 },
    ],
    stippleSeeds: [
      [-24, -5, 1.4], [2, -6, 1.5], [24, -5, 1.4],
    ],
  },
];

const SWIRL_RIBBONS: readonly SwirlRibbonSpec[] = [
  // Slender calligraphic white breeze wisps & companion S-curls in open blue sky gaps (Concept Art Image 1)
  {
    x0: 540,
    y0: 326,
    c1x: 472,
    c1y: 304,
    c2x: 412,
    c2y: 338,
    x1: 356,
    y1: 318,
    maxHalfWidth: 4.5,
    spiralRadius: 18,
    spiralTurns: 1.85,
    spiralDir: -1,
    alpha: 0.85,
    hasDots: true,
  },
  {
    x0: 528,
    y0: 339,
    c1x: 468,
    c1y: 322,
    c2x: 416,
    c2y: 350,
    x1: 372,
    y1: 336,
    maxHalfWidth: 2.4,
    spiralRadius: 11,
    spiralTurns: 1.55,
    spiralDir: -1,
    alpha: 0.65,
  },
  {
    // Slender right-to-left stream left of centerpiece cloud
    x0: 880,
    y0: 368,
    c1x: 822,
    c1y: 348,
    c2x: 760,
    c2y: 378,
    x1: 710,
    y1: 356,
    maxHalfWidth: 4.2,
    spiralRadius: 17,
    spiralTurns: 1.9,
    spiralDir: 1,
    alpha: 0.82,
  },
  {
    x0: 868,
    y0: 382,
    c1x: 818,
    c1y: 366,
    c2x: 768,
    c2y: 392,
    x1: 730,
    y1: 376,
    maxHalfWidth: 2.2,
    spiralRadius: 11,
    spiralTurns: 1.5,
    spiralDir: 1,
    alpha: 0.62,
  },
  {
    // Airy high-desktop breeze curl drifting right past hero cloud crown
    x0: 1320,
    y0: 376,
    c1x: 1254,
    c1y: 354,
    c2x: 1196,
    c2y: 388,
    x1: 1142,
    y1: 366,
    maxHalfWidth: 4.8,
    spiralRadius: 20,
    spiralTurns: 1.95,
    spiralDir: -1,
    alpha: 0.86,
    hasDots: true,
  },
  {
    x0: 1306,
    y0: 392,
    c1x: 1248,
    c1y: 374,
    c2x: 1200,
    c2y: 402,
    x1: 1160,
    y1: 386,
    maxHalfWidth: 2.5,
    spiralRadius: 12,
    spiralTurns: 1.6,
    spiralDir: -1,
    alpha: 0.64,
  },
  {
    // Horizon breeze ribbon near 1580..1460
    x0: 1610,
    y0: 416,
    c1x: 1554,
    c1y: 398,
    c2x: 1496,
    c2y: 424,
    x1: 1446,
    y1: 404,
    maxHalfWidth: 4.0,
    spiralRadius: 16,
    spiralTurns: 1.8,
    spiralDir: 1,
    alpha: 0.8,
  },
  {
    // Flowing right-flank stream at 1990..1860 (wraps into 0..140!)
    x0: 198,
    y0: 410,
    c1x: 138,
    c1y: 392,
    c2x: 74,
    c2y: 418,
    x1: 22,
    y1: 398,
    maxHalfWidth: 4.4,
    spiralRadius: 17,
    spiralTurns: 1.85,
    spiralDir: -1,
    alpha: 0.82,
    hasDots: true,
  },
  // Portrait upper-sky slender swirls (y ~ 115..205)
  {
    x0: 840,
    y0: 158,
    c1x: 774,
    c1y: 134,
    c2x: 706,
    c2y: 168,
    x1: 648,
    y1: 144,
    maxHalfWidth: 4.6,
    spiralRadius: 19,
    spiralTurns: 1.9,
    spiralDir: -1,
    alpha: 0.84,
    hasDots: true,
  },
  {
    x0: 1295,
    y0: 146,
    c1x: 1228,
    c1y: 124,
    c2x: 1160,
    c2y: 158,
    x1: 1102,
    y1: 136,
    maxHalfWidth: 4.4,
    spiralRadius: 18,
    spiralTurns: 1.85,
    spiralDir: 1,
    alpha: 0.82,
  },
  {
    x0: 1690,
    y0: 160,
    c1x: 1626,
    c1y: 138,
    c2x: 1560,
    c2y: 170,
    x1: 1502,
    y1: 148,
    maxHalfWidth: 4.2,
    spiralRadius: 17,
    spiralTurns: 1.85,
    spiralDir: -1,
    alpha: 0.82,
    hasDots: true,
  },
];

function evalCubicBezier(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

function traceCloudUnionPath(
  ctx: CanvasRenderingContext2D,
  cluster: CloudClusterSpec,
  cx: number,
): void {
  const baseY = cluster.baseY;
  const hw = cluster.halfWidth;
  const r = cluster.bottomHeight * 0.5;

  ctx.beginPath();
  // Flat bottom pill foundation wound CLOCKWISE to match ellipse() winding cleanly under nonzero fill rule
  ctx.moveTo(cx - hw + r, baseY - r * 2);
  ctx.lineTo(cx + hw - r, baseY - r * 2);
  ctx.arc(cx + hw - r, baseY - r, r, -Math.PI * 0.5, Math.PI * 0.5, false);
  ctx.lineTo(cx - hw + r, baseY);
  ctx.arc(cx - hw + r, baseY - r, r, Math.PI * 0.5, Math.PI * 1.5, false);
  ctx.closePath();

  // Overlapping puffy top cloud domes
  for (let i = 0; i < cluster.lobes.length; i++) {
    const lobe = cluster.lobes[i]!;
    const lx = cx + lobe.dx;
    const ly = baseY + lobe.dy;
    ctx.moveTo(lx + lobe.rx, ly);
    ctx.ellipse(lx, ly, lobe.rx, lobe.ry, 0, 0, Math.PI * 2);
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

function paintCloudClusterAt(
  ctx: CanvasRenderingContext2D,
  cluster: CloudClusterSpec,
  cx: number,
): void {
  const baseY = cluster.baseY;
  const isBack = cluster.variant === 'back';
  let minY = baseY - cluster.bottomHeight;
  for (let i = 0; i < cluster.lobes.length; i++) {
    const lobe = cluster.lobes[i]!;
    minY = Math.min(minY, baseY + lobe.dy - lobe.ry);
  }

  // Main cloud body, underside shadow, stipple dots & airy cerulean volute spirals clipped strictly to union silhouette
  ctx.save();
  traceCloudUnionPath(ctx, cluster, cx);
  ctx.clip();

  const bodyGrad = ctx.createLinearGradient(cx, minY, cx, baseY);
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
  ctx.fillRect(
    cx - cluster.halfWidth - 8,
    minY - 8,
    (cluster.halfWidth + 8) * 2,
    baseY - minY + 16,
  );

  // Subtle shadowed underside band & fine dotted folk texture dots along bottom third
  const shadowBandGrad = ctx.createLinearGradient(
    cx,
    baseY - cluster.bottomHeight * 1.4,
    cx,
    baseY,
  );
  shadowBandGrad.addColorStop(0, 'rgba(130, 192, 226, 0.0)');
  shadowBandGrad.addColorStop(0.65, 'rgba(130, 192, 226, 0.16)');
  shadowBandGrad.addColorStop(1, 'rgba(116, 178, 214, 0.30)');
  ctx.fillStyle = shadowBandGrad;
  ctx.fillRect(
    cx - cluster.halfWidth - 4,
    baseY - cluster.bottomHeight * 1.1,
    (cluster.halfWidth + 4) * 2,
    cluster.bottomHeight * 1.2,
  );

  for (let i = 0; i < cluster.stippleSeeds.length; i++) {
    const seed = cluster.stippleSeeds[i]!;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(120, 182, 218, 0.28)' : 'rgba(255, 255, 255, 0.58)';
    ctx.beginPath();
    ctx.arc(cx + seed[0], baseY + seed[1], seed[2], 0, Math.PI * 2);
    ctx.fill();
  }

  // Delicate Concept Art Image 1 airy cerulean volute spirals inside each cloud lobe
  for (let i = 0; i < cluster.lobes.length; i++) {
    const lobe = cluster.lobes[i]!;
    const lx = cx + lobe.dx;
    const ly = baseY + lobe.dy;
    const widthScale = Math.max(1.8, lobe.spiralRadius * 0.085);
    const spiralColor = isBack
      ? '#93cce9'
      : i % 2 === 0
        ? '#7ebfe3'
        : '#93cde9';
    drawVoluteSpiral(
      ctx,
      lx + 1.0,
      ly + 1.2,
      lobe.spiralRadius,
      2.05,
      lobe.spiralDir,
      lobe.spiralStartAngle,
      widthScale + 0.8,
      'rgba(255, 255, 255, 0.72)',
    );
    drawVoluteSpiral(
      ctx,
      lx,
      ly,
      lobe.spiralRadius,
      2.05,
      lobe.spiralDir,
      lobe.spiralStartAngle,
      widthScale,
      spiralColor,
    );
  }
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
  const baseY = clamp(Math.round(template.baseY + yWave), CLOUD_BAND_MIN_Y, CLOUD_BAND_MAX_Y);
  const scale = 0.84 + 0.16 * ((extraIndex * PHI_CONJUGATE + typeIndex * 0.27) % 1);

  return {
    cloudType: template.cloudType,
    cx,
    baseY,
    halfWidth: Math.max(24, template.halfWidth * scale),
    bottomHeight: Math.max(8, template.bottomHeight * scale),
    variant: template.variant,
    lobes: template.lobes.map((lobe) => ({
      dx: lobe.dx * scale,
      dy: lobe.dy * scale,
      rx: Math.max(4, lobe.rx * scale),
      ry: Math.max(4, lobe.ry * scale),
      spiralRadius: Math.max(2, lobe.spiralRadius * scale),
      spiralDir: lobe.spiralDir,
      spiralStartAngle: lobe.spiralStartAngle,
    })),
    stippleSeeds: template.stippleSeeds.map(
      ([sx, sy, sr]) => [sx * scale, sy * scale, Math.max(0.8, sr * scale)] as const,
    ),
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
    Number.isFinite(proportions.backBank) ? Math.max(0, proportions.backBank) : 0,
    Number.isFinite(proportions.heroBank) ? Math.max(0, proportions.heroBank) : 0,
    Number.isFinite(proportions.smallPuff) ? Math.max(0, proportions.smallPuff) : 0,
  ];
  const weightSum = rawWeights[0] + rawWeights[1] + rawWeights[2];
  if (weightSum <= 0) {
    return [];
  }

  const types: readonly CloudType[] = ['backBank', 'heroBank', 'smallPuff'];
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
    backBank: counts[0],
    heroBank: counts[1],
    smallPuff: counts[2],
  };

  // Slice curated pools in original CLOUD_CLUSTERS order so default (1.0) preserves curated layout exactly
  const pickedByType: Record<CloudType, number> = { backBank: 0, heroBank: 0, smallPuff: 0 };
  const poolsByType: Record<CloudType, CloudClusterSpec[]> = {
    backBank: [],
    heroBank: [],
    smallPuff: [],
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
 * Paints the seamless 4096x1024 panoramic stylized folk-art cloud layer (Concept Art Image 1).
 * Clusters near the horizontal edges are drawn wrapped modulo 2048px logical space for zero azimuth seams.
 */
export function drawFolkSkyClouds(
  ctx: CanvasRenderingContext2D,
  density = CLOUD_TOTAL_DENSITY,
  proportions: CloudTypeProportions = CLOUD_TYPE_PROPORTIONS,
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
      paintCloudClusterAt(ctx, cluster, cx);
    }
  }

  ctx.restore();
}

function paintTaperedSwirlRibbonAt(
  ctx: CanvasRenderingContext2D,
  spec: SwirlRibbonSpec,
  shiftX: number,
): void {
  const x0 = spec.x0 + shiftX;
  const y0 = spec.y0;
  const c1x = spec.c1x + shiftX;
  const c1y = spec.c1y;
  const c2x = spec.c2x + shiftX;
  const c2y = spec.c2y;
  const x1 = spec.x1 + shiftX;
  const y1 = spec.y1;

  // Build centerline sample points: Bezier wind sweep -> inward volute spiral
  const bezSamples = 48;
  const spiralSamples = 72;
  const total = bezSamples + spiralSamples;
  const ptsX = new Float32Array(total);
  const ptsY = new Float32Array(total);
  const widths = new Float32Array(total);

  for (let i = 0; i < bezSamples; i++) {
    const t = i / (bezSamples - 1);
    ptsX[i] = evalCubicBezier(x0, c1x, c2x, x1, t);
    ptsY[i] = evalCubicBezier(y0, c1y, c2y, y1, t);
    // Smooth taper in from tail and swell toward curl throat
    widths[i] = spec.maxHalfWidth * Math.sin(t * Math.PI * 0.5);
  }

  // Incoming tangent at (x1, y1) determines circle normal so Bezier flows into spiral seamlessly
  const inDx = ptsX[bezSamples - 1]! - ptsX[bezSamples - 2]!;
  const inDy = ptsY[bezSamples - 1]! - ptsY[bezSamples - 2]!;
  const inLen = Math.hypot(inDx, inDy) || 1;
  const tx = inDx / inLen;
  const ty = inDy / inLen;
  // Normal pointing toward spiral center
  const nx = -ty * spec.spiralDir;
  const ny = tx * spec.spiralDir;
  const centerX = x1 + nx * spec.spiralRadius;
  const centerY = y1 + ny * spec.spiralRadius;
  const startAngle = Math.atan2(y1 - centerY, x1 - centerX);

  for (let j = 0; j < spiralSamples; j++) {
    const s = (j + 1) / spiralSamples;
    const ang = startAngle + spec.spiralDir * s * spec.spiralTurns * Math.PI * 2;
    const rad = spec.spiralRadius * (1 - s * 0.9);
    const idx = bezSamples + j;
    ptsX[idx] = centerX + Math.cos(ang) * rad;
    ptsY[idx] = centerY + Math.sin(ang) * rad;
    widths[idx] = spec.maxHalfWidth * (1 - s * 0.88);
  }

  ctx.save();
  ctx.fillStyle = `rgba(255, 255, 255, ${spec.alpha.toFixed(3)})`;
  fillTaperedRibbonPath(ctx, ptsX, ptsY, widths, total);

  if (spec.hasDots) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    for (let k = 0; k < 5; k++) {
      const idx = 14 + k * 7;
      if (idx < total) {
        const dotOffset = (k % 2 === 0 ? 1 : -1) * (spec.maxHalfWidth + 6.5);
        const dotR = 2.0 + (k % 2) * 0.9;
        ctx.beginPath();
        ctx.arc(ptsX[idx]!, ptsY[idx]! + dotOffset, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  ctx.restore();
}

function selectSwirlRibbonsForSky(density: number): SwirlRibbonSpec[] {
  if (!Number.isFinite(density) || density <= 0) {
    return [];
  }

  const targetCount = Math.round(SWIRL_RIBBONS.length * density);
  if (targetCount <= 0) {
    return [];
  }

  if (targetCount <= SWIRL_RIBBONS.length) {
    return SWIRL_RIBBONS.slice(0, targetCount);
  }

  const selected: SwirlRibbonSpec[] = [...SWIRL_RIBBONS];
  for (let i = SWIRL_RIBBONS.length; i < targetCount; i++) {
    const template = SWIRL_RIBBONS[i % SWIRL_RIBBONS.length]!;
    const extraIdx = i - SWIRL_RIBBONS.length;
    const shiftedX0 = wrapDesignX(template.x0 + (extraIdx + 1) * DESIGN_WIDTH * PHI_CONJUGATE);
    const dx = shiftedX0 - template.x0;
    const minY = Math.min(template.y0, template.c1y, template.c2y, template.y1);
    const maxY = Math.max(template.y0, template.c1y, template.c2y, template.y1);
    const yWave = Math.sin((extraIdx + 1) * 2.39996) * 24;
    const dy = clamp(yWave, SWIRL_BAND_MIN_Y - minY, SWIRL_BAND_MAX_Y - maxY);

    selected.push({
      ...template,
      x0: template.x0 + dx,
      y0: template.y0 + dy,
      c1x: template.c1x + dx,
      c1y: template.c1y + dy,
      c2x: template.c2x + dx,
      c2y: template.c2y + dy,
      x1: template.x1 + dx,
      y1: template.y1 + dy,
    });
  }

  return selected;
}

/**
 * Paints the seamless 4096x1024 panoramic stylized wind-swirl mask (Concept Art Images 1 & 2).
 * Painted in crisp alpha-modulated white so `SkyDome` shaders can tint it smoothly across day -> twilight -> night.
 */
export function drawFolkSkySwirls(
  ctx: CanvasRenderingContext2D,
  density = WIND_SWIRL_DENSITY,
): void {
  const ribbons = selectSwirlRibbonsForSky(density);

  ctx.save();
  ctx.clearRect(0, 0, FOLK_SKY_TEX_WIDTH, FOLK_SKY_TEX_HEIGHT);
  ctx.scale(2, 2);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  for (let i = 0; i < ribbons.length; i++) {
    const spec = ribbons[i]!;
    const minX = Math.min(spec.x0, spec.c1x, spec.c2x, spec.x1) - spec.spiralRadius * 2 - 20;
    const maxX = Math.max(spec.x0, spec.c1x, spec.c2x, spec.x1) + spec.spiralRadius * 2 + 20;
    for (const shift of [0, -DESIGN_WIDTH, DESIGN_WIDTH]) {
      if (maxX + shift < 0 || minX + shift > DESIGN_WIDTH) {
        continue;
      }
      paintTaperedSwirlRibbonAt(ctx, spec, shift);
    }
  }

  ctx.restore();
}

export interface FolkSkyTextures {
  readonly cloudTex: THREE.Texture;
  readonly swirlTex: THREE.Texture;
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
 * Creates and caches the seamless panoramic stylized cloud and wind-swirl textures
 * for the folk-tale `SkyDome`. Zero per-frame allocations and zero GPU leaks.
 */
export function createFolkSkyTextures(gfx: GraphicsUtils): FolkSkyTextures {
  const cloudTex = createProceduralCanvasTexture(
    gfx,
    FOLK_SKY_TEX_WIDTH,
    FOLK_SKY_TEX_HEIGHT,
    drawFolkSkyClouds,
    'FolkSkyCloudsTex',
    [245, 251, 255, 0],
    0,
  );
  configurePanoramicSkyTexture(cloudTex, true);

  const swirlTex = createProceduralCanvasTexture(
    gfx,
    FOLK_SKY_TEX_WIDTH,
    FOLK_SKY_TEX_HEIGHT,
    drawFolkSkySwirls,
    'FolkSkySwirlsTex',
    [255, 255, 255, 0],
    0,
  );
  configurePanoramicSkyTexture(swirlTex);

  return { cloudTex, swirlTex };
}
