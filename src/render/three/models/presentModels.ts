import * as THREE from 'three';
import {
  evaluatePresentBobY,
  PRESENT_TIERS,
} from '../../../content/presents';
import type { PresentDef, PresentTier } from '../../../content/types';
import { clamp, lerp } from '../../../core/math';
import type { GraphicsUtils } from '../graphicsUtils';
import {
  type SharedLightingUniforms,
  type SharedToonMaterials,
} from '../toonMaterials';
import {
  type AtlasTileRect,
  buildMergedTexturedGeometry,
  clamp01,
  createProceduralCanvasTexture,
  makeAtlasTile,
  paintAtlasTile,
  pushOutwardQuadUv as pushOutwardQuad,
  pushOutwardTriUv as pushOutwardTri,
  type TexturedGeometryPart,
  type TileMappingSpec,
  type Vec2Tuple,
  type Vec3Tuple,
} from './proceduralModelUtils';

export const PRESENT_ATLAS_SIZE = 1024;
export const PRESENT_GLOW_TEX_SIZE = 64;
export const DELUXE_HALOS_PER_PRESENT = 2;
export const DELUXE_SPARKLES_PER_PRESENT = 8;
export const GOLDEN_GLOW_RINGS_PER_PRESENT = 2;
export const PRESENT_GOLDEN_GLOW_SPIN_RAD_PER_SEC = 5.0;

export interface PresentVisualMetrics {
  readonly shadowRadiusM: number;
  readonly backpackScale: number;
  readonly backpackStackStepM: number;
  readonly tossedScale: number;
  readonly centerY: number;
  readonly slopeSinkM: number;
}

export const PRESENT_VISUAL_METRICS: Readonly<Record<PresentTier, PresentVisualMetrics>> = {
  common: {
    shadowRadiusM: 0.56,
    backpackScale: 0.46,
    backpackStackStepM: 0.29,
    tossedScale: 1.0,
    centerY: 0.34,
    slopeSinkM: 0.035,
  },
  uncommon: {
    shadowRadiusM: 0.72,
    backpackScale: 0.40,
    backpackStackStepM: 0.19,
    tossedScale: 0.96,
    centerY: 0.24,
    slopeSinkM: 0,
  },
  classic: {
    shadowRadiusM: 0.70,
    backpackScale: 0.38,
    backpackStackStepM: 0.35,
    tossedScale: 0.94,
    centerY: 0.55,
    slopeSinkM: 0,
  },
  rare: {
    shadowRadiusM: 0.68,
    backpackScale: 0.34,
    backpackStackStepM: 0.40,
    tossedScale: 0.90,
    centerY: 0.68,
    slopeSinkM: 0,
  },
  deluxe: {
    shadowRadiusM: 0.90,
    backpackScale: 0.25,
    backpackStackStepM: 0.43,
    tossedScale: 0.78,
    centerY: 0.92,
    slopeSinkM: 0,
  },
};

export type PresentTileName =
  | 'kraftPaper'
  | 'redTwine'
  | 'greenPaper'
  | 'creamRibbon'
  | 'crimsonPaper'
  | 'goldRibbon'
  | 'royalBlueWrap'
  | 'rareWinterRibbon'
  | 'rareBowRibbon'
  | 'plumGoldPanel'
  | 'deluxeGoldTrim'
  | 'deluxeStarGold';

export type PresentAtlasTile = AtlasTileRect;

export const PRESENT_ATLAS_TILES: Readonly<Record<PresentTileName, PresentAtlasTile>> = {
  // Row 0 (y: 0..256)
  kraftPaper: makeAtlasTile(0, 0, 256, 256, PRESENT_ATLAS_SIZE, 4),
  redTwine: makeAtlasTile(256, 0, 256, 256, PRESENT_ATLAS_SIZE, 4),
  greenPaper: makeAtlasTile(512, 0, 256, 256, PRESENT_ATLAS_SIZE, 4),
  creamRibbon: makeAtlasTile(768, 0, 256, 256, PRESENT_ATLAS_SIZE, 4),
  // Row 1 (y: 256..512)
  crimsonPaper: makeAtlasTile(0, 256, 256, 256, PRESENT_ATLAS_SIZE, 4),
  goldRibbon: makeAtlasTile(256, 256, 256, 256, PRESENT_ATLAS_SIZE, 4),
  royalBlueWrap: makeAtlasTile(512, 256, 256, 256, PRESENT_ATLAS_SIZE, 4),
  rareWinterRibbon: makeAtlasTile(768, 256, 256, 256, PRESENT_ATLAS_SIZE, 4),
  // Row 2 (y: 512..768)
  rareBowRibbon: makeAtlasTile(0, 512, 256, 256, PRESENT_ATLAS_SIZE, 4),
  plumGoldPanel: makeAtlasTile(256, 512, 256, 256, PRESENT_ATLAS_SIZE, 4),
  deluxeGoldTrim: makeAtlasTile(512, 512, 256, 256, PRESENT_ATLAS_SIZE, 4),
  deluxeStarGold: makeAtlasTile(768, 512, 256, 256, PRESENT_ATLAS_SIZE, 4),
};

function paintRibbonSheenTile(
  ctx: CanvasRenderingContext2D,
  t: AtlasTileRect,
  leftColor: string,
  midColor: string,
  highlightColor: string,
  rightColor: string,
  stitchColor: string,
): void {
  paintAtlasTile(ctx, t, (tile) => {
    const grad = ctx.createLinearGradient(tile.px, tile.py, tile.px + tile.pw, tile.py);
    grad.addColorStop(0, leftColor);
    grad.addColorStop(0.24, midColor);
    grad.addColorStop(0.5, highlightColor);
    grad.addColorStop(0.76, midColor);
    grad.addColorStop(1, rightColor);
    ctx.fillStyle = grad;
    ctx.fillRect(tile.px, tile.py, tile.pw, tile.ph);

    // Subtle woven edge piping
    ctx.strokeStyle = stitchColor;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(tile.px + 14, tile.py + 4);
    ctx.lineTo(tile.px + 14, tile.py + tile.ph - 4);
    ctx.moveTo(tile.px + tile.pw - 14, tile.py + 4);
    ctx.lineTo(tile.px + tile.pw - 14, tile.py + tile.ph - 4);
    ctx.stroke();
  });
}

/**
 * Paints the complete 1024x1024 procedural atlas covering all 5 collectible present tiers:
 * folded kraft paper + red twine (T1), sage paper + cream ribbon (T2), crimson + gold satin (T3),
 * royal cobalt + silver-piped Nordic ribbon (T4), and plum-gold panels + radiant star gold (T5).
 */
export function drawPresentAtlas(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // 1. kraftPaper (Tier 1) - warm brown wrapping paper with diagonal folded flap creases
  paintAtlasTile(ctx, PRESENT_ATLAS_TILES.kraftPaper, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py + t.ph);
    grad.addColorStop(0, '#c8a37c');
    grad.addColorStop(0.52, '#b68e67');
    grad.addColorStop(1, '#98704c');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    // Subtle paper fiber speckles
    for (let i = 0; i < 42; i++) {
      const fx = t.px + ((i * 61 + 17) % (t.pw - 16)) + 8;
      const fy = t.py + ((i * 89 + 29) % (t.ph - 16)) + 8;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(110, 74, 44, 0.22)' : 'rgba(232, 206, 174, 0.2)';
      ctx.fillRect(fx, fy, 4 + (i % 5), 2);
    }

    // Diagonal folded kraft paper wrap triangles on lower & side seams
    ctx.fillStyle = 'rgba(138, 96, 62, 0.28)';
    ctx.beginPath();
    ctx.moveTo(t.px + 12, t.py + t.ph - 10);
    ctx.lineTo(t.px + t.pw * 0.5, t.py + t.ph * 0.48);
    ctx.lineTo(t.px + t.pw - 12, t.py + t.ph - 10);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(104, 68, 41, 0.55)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(t.px + 14, t.py + t.ph - 14);
    ctx.lineTo(t.px + t.pw * 0.5, t.py + t.ph * 0.48);
    ctx.lineTo(t.px + t.pw - 14, t.py + t.ph - 14);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(236, 208, 176, 0.38)';
    ctx.lineWidth = 3;
    ctx.strokeRect(t.px + 10, t.py + 10, t.pw - 20, t.ph - 20);
  });

  // 2. redTwine (Tier 1) - rustic twisted reddish-brown parcel twine
  paintAtlasTile(ctx, PRESENT_ATLAS_TILES.redTwine, (t) => {
    ctx.fillStyle = '#9c4333';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    for (let i = -4; i < 16; i++) {
      const yBase = t.py + i * 24;
      ctx.strokeStyle = i % 2 === 0 ? '#74281c' : '#c66855';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(t.px - 8, yBase);
      ctx.lineTo(t.px + t.pw + 8, yBase + 46);
      ctx.stroke();
    }
  });

  // 3. greenPaper (Tier 2) - muted sage/forest green paper with tucked end creases
  paintAtlasTile(ctx, PRESENT_ATLAS_TILES.greenPaper, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
    grad.addColorStop(0, '#628b67');
    grad.addColorStop(0.5, '#4d7353');
    grad.addColorStop(1, '#39573f');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    // End-fold V crease hints
    ctx.strokeStyle = 'rgba(34, 58, 39, 0.42)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(t.px + 16, t.py + 16);
    ctx.lineTo(t.px + t.pw * 0.5, t.py + t.ph * 0.46);
    ctx.lineTo(t.px + t.pw - 16, t.py + 16);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(134, 174, 140, 0.28)';
    ctx.lineWidth = 3;
    ctx.strokeRect(t.px + 8, t.py + 8, t.pw - 16, t.ph - 16);
  });

  // 4. creamRibbon (Tier 2) - flat warm cream linen ribbon
  paintRibbonSheenTile(
    ctx,
    PRESENT_ATLAS_TILES.creamRibbon,
    '#cbb796',
    '#e4d3b6',
    '#f4ead7',
    '#c4af8c',
    'rgba(168, 145, 112, 0.5)',
  );

  // 5. crimsonPaper (Tier 3) - deep rich crimson wrapping & lid shadow gradient
  paintAtlasTile(ctx, PRESENT_ATLAS_TILES.crimsonPaper, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
    grad.addColorStop(0, '#ab2b3d');
    grad.addColorStop(0.35, '#8f1f2f');
    grad.addColorStop(1, '#68121f');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    ctx.strokeStyle = 'rgba(232, 114, 128, 0.22)';
    ctx.lineWidth = 4;
    ctx.strokeRect(t.px + 8, t.py + 8, t.pw - 16, t.ph - 16);
  });

  // 6. goldRibbon (Tier 3) - gleaming metallic satin gold ribbon
  paintRibbonSheenTile(
    ctx,
    PRESENT_ATLAS_TILES.goldRibbon,
    '#b8812a',
    '#e2b554',
    '#fbe297',
    '#ad7420',
    'rgba(142, 92, 24, 0.55)',
  );

  // 7. royalBlueWrap (Tier 4) - deep royal cobalt blue cylindrical box & lid
  paintAtlasTile(ctx, PRESENT_ATLAS_TILES.royalBlueWrap, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py + t.ph);
    grad.addColorStop(0, '#3a5ca8');
    grad.addColorStop(0.45, '#2b4584');
    grad.addColorStop(1, '#1b2e5e');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    ctx.strokeStyle = 'rgba(130, 180, 255, 0.24)';
    ctx.lineWidth = 4;
    ctx.strokeRect(t.px + 10, t.py + 10, t.pw - 20, t.ph - 20);
  });

  // 8. rareWinterRibbon (Tier 4) - royal blue vertical ribbon with bold silver-white double edges & Nordic chevrons
  paintAtlasTile(ctx, PRESENT_ATLAS_TILES.rareWinterRibbon, (t) => {
    ctx.fillStyle = '#314f96';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    // Bold bright silver-white outer & inner edge stripes for crisp mipmap readability
    ctx.fillStyle = '#e8f3ff';
    ctx.fillRect(t.px + 8, t.py, 20, t.ph);
    ctx.fillRect(t.px + t.pw - 28, t.py, 20, t.ph);
    ctx.fillStyle = '#b4d4f8';
    ctx.fillRect(t.px + 38, t.py, 10, t.ph);
    ctx.fillRect(t.px + t.pw - 48, t.py, 10, t.ph);

    // Crisp Nordic chevron & snowflake diamond motifs along centerline
    ctx.strokeStyle = '#eef6ff';
    ctx.lineWidth = 7;
    const cx = t.px + t.pw * 0.5;
    for (let row = 0; row < 4; row++) {
      const cy = t.py + 32 + row * 64;
      // Upward/downward Nordic chevron
      ctx.beginPath();
      ctx.moveTo(cx - 40, cy + 16);
      ctx.lineTo(cx, cy - 12);
      ctx.lineTo(cx + 40, cy + 16);
      ctx.stroke();

      // Central frost star / diamond accent
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(cx, cy + 12);
      ctx.lineTo(cx + 12, cy + 26);
      ctx.lineTo(cx, cy + 40);
      ctx.lineTo(cx - 12, cy + 26);
      ctx.closePath();
      ctx.fill();
    }
  });

  // 9. rareBowRibbon (Tier 4) - royal blue ribbon with bold silver-white piping along edges
  paintAtlasTile(ctx, PRESENT_ATLAS_TILES.rareBowRibbon, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py);
    grad.addColorStop(0, '#eef6ff');
    grad.addColorStop(0.17, '#eef6ff');
    grad.addColorStop(0.19, '#2b478a');
    grad.addColorStop(0.5, '#4168bf');
    grad.addColorStop(0.81, '#2b478a');
    grad.addColorStop(0.83, '#eef6ff');
    grad.addColorStop(1, '#eef6ff');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
  });

  // 10. plumGoldPanel (Tier 5) - deep royal plum framed by broad burnished gold trim border
  paintAtlasTile(ctx, PRESENT_ATLAS_TILES.plumGoldPanel, (t) => {
    const borderGrad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py + t.ph);
    borderGrad.addColorStop(0, '#fae08c');
    borderGrad.addColorStop(0.45, '#d79b3e');
    borderGrad.addColorStop(1, '#9b641d');
    ctx.fillStyle = borderGrad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    // Broad ~11% gold margin around deep royal plum center panel
    const margin = Math.round(t.pw * 0.11);
    const plumGrad = ctx.createLinearGradient(t.px, t.py + margin, t.px, t.py + t.ph - margin);
    plumGrad.addColorStop(0, '#72336c');
    plumGrad.addColorStop(0.42, '#582454');
    plumGrad.addColorStop(1, '#3b1538');
    ctx.fillStyle = plumGrad;
    ctx.fillRect(t.px + margin, t.py + margin, t.pw - margin * 2, t.ph - margin * 2);

    ctx.strokeStyle = 'rgba(255, 224, 138, 0.55)';
    ctx.lineWidth = 4;
    ctx.strokeRect(
      t.px + margin + 4,
      t.py + margin + 4,
      t.pw - margin * 2 - 8,
      t.ph - margin * 2 - 8,
    );
  });

  // 11. deluxeGoldTrim (Tier 5) - burnished radiant gold bands & lid bevel trim
  paintRibbonSheenTile(
    ctx,
    PRESENT_ATLAS_TILES.deluxeGoldTrim,
    '#b27824',
    '#dfa544',
    '#fde697',
    '#a36a1a',
    'rgba(130, 80, 18, 0.55)',
  );

  // 12. deluxeStarGold (Tier 5) - sunlit champagne gold for 5-pointed star finial
  paintAtlasTile(ctx, PRESENT_ATLAS_TILES.deluxeStarGold, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py + t.ph);
    grad.addColorStop(0, '#fff7c4');
    grad.addColorStop(0.48, '#ffd45e');
    grad.addColorStop(1, '#cf881c');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
  });

  ctx.restore();
}

/**
 * Generates a 64x64 analytical radial golden halo DataTexture with strictly zero alpha at borders.
 */
export function createPresentHaloTexture(gfx: GraphicsUtils): THREE.DataTexture {
  const size = PRESENT_GLOW_TEX_SIZE;
  const data = new Uint8Array(size * size * 4);
  const half = (size - 1) * 0.5;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      if (x === 0 || x === size - 1 || y === 0 || y === size - 1) {
        data[idx] = 255;
        data[idx + 1] = 224;
        data[idx + 2] = 128;
        data[idx + 3] = 0;
        continue;
      }
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const r = Math.hypot(dx, dy);
      const radial = clamp01(1 - r);
      const soft = radial * radial * (3 - 2 * radial);
      const ang = Math.atan2(dy, dx);
      const rayMod = 0.88 + 0.12 * Math.cos(ang * 8);
      const coreGlow = Math.exp(-r * r * 5.2);
      const alphaFloat = clamp01((soft * 0.72 + coreGlow * 0.48) * rayMod * smoothBorderFade(r));
      data[idx] = 255;
      data[idx + 1] = Math.round(215 + 40 * coreGlow);
      data[idx + 2] = Math.round(110 + 135 * coreGlow);
      data[idx + 3] = Math.round(alphaFloat * 255);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.name = 'PresentDeluxeHaloTex';
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  gfx.markAsCache(tex, tex.name);
  return tex;
}

/**
 * Generates a 64x64 analytical 4-point star sparkle DataTexture with strictly zero alpha at borders.
 */
export function createPresentSparkleTexture(gfx: GraphicsUtils): THREE.DataTexture {
  const size = PRESENT_GLOW_TEX_SIZE;
  const data = new Uint8Array(size * size * 4);
  const half = (size - 1) * 0.5;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      if (x === 0 || x === size - 1 || y === 0 || y === size - 1) {
        data[idx] = 255;
        data[idx + 1] = 240;
        data[idx + 2] = 170;
        data[idx + 3] = 0;
        continue;
      }
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const ax = Math.abs(dx);
      const ay = Math.abs(dy);
      const r = Math.hypot(dx, dy);

      const hRay = Math.exp(-ay * 18.0) * clamp01(1.0 - ax * 1.05);
      const vRay = Math.exp(-ax * 18.0) * clamp01(1.0 - ay * 1.05);
      const core = Math.exp(-r * r * 14.0);
      const bloom = Math.exp(-r * r * 4.5) * 0.35;
      const alphaFloat = clamp01((core + hRay * 0.85 + vRay * 0.85 + bloom) * smoothBorderFade(r));
      const hot = clamp01(core + (hRay + vRay) * 0.5);
      data[idx] = 255;
      data[idx + 1] = Math.round(220 + 35 * hot);
      data[idx + 2] = Math.round(120 + 135 * hot);
      data[idx + 3] = Math.round(alphaFloat * 255);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.name = 'PresentDeluxeSparkleTex';
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  gfx.markAsCache(tex, tex.name);
  return tex;
}

function smoothBorderFade(r: number): number {
  const edge = clamp01((1 - r) / 0.16);
  return edge * edge * (3 - 2 * edge);
}

/**
 * Generates a 64x64 periodic golden spinning-ring DataTexture with comet-arc sweeps,
 * `RepeatWrapping` along the circumference (`u`), and strictly zero alpha along inner/outer edges (`v`).
 */
export function createPresentGlowRingTexture(gfx: GraphicsUtils): THREE.DataTexture {
  const size = PRESENT_GLOW_TEX_SIZE;
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / (size - 1);
    const radialEdgeFade = smoothBorderFade(Math.abs(v * 2 - 1));
    const dv = (v - 0.5) / 0.16;
    const dw = (v - 0.5) / 0.34;
    const coreBand = Math.exp(-(dv * dv));
    const auraBand = Math.exp(-(dw * dw)) * 0.52;

    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      if (y === 0 || y === size - 1) {
        data[idx] = 255;
        data[idx + 1] = 206;
        data[idx + 2] = 58;
        data[idx + 3] = 0;
        continue;
      }

      const u = x / size;
      const phase = (u * 2) % 1;
      const trail = (phase - 0.08 + 1) % 1;
      const dCrest = Math.min(trail, 1 - trail) / 0.05;
      const lead = Math.exp(-(dCrest * dCrest));
      const tail = Math.exp(-trail * 3.2) * clamp01(1 - trail / 0.92);
      const sweep = Math.max(lead, tail);
      const angularMod = 0.30 + 0.70 * sweep;

      const alphaFloat = clamp01((coreBand * 0.78 + auraBand) * angularMod * radialEdgeFade);
      const hot = clamp01(coreBand * (0.45 + 0.55 * sweep));

      data[idx] = Math.round(lerp(238, 255, clamp01(hot * 1.4)));
      data[idx + 1] = Math.round(lerp(152, 248, hot));
      data[idx + 2] = Math.round(lerp(22, 204, hot * hot));
      data[idx + 3] = Math.round(alphaFloat * 255);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.name = 'PresentGlowRingTex';
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  gfx.markAsCache(tex, tex.name);
  return tex;
}

/**
 * Builds an annular slightly dished ring ribbon geometry in the XZ plane for Golden Glow
 * spinning halos around world presents.
 */
export function buildPresentGlowRingGeometry(
  innerRadius = 0.68,
  outerRadius = 1.18,
  segments = 32,
  dishHeight = 0.09,
): THREE.BufferGeometry {
  const segCount = Math.max(8, Math.floor(segments));
  const ringVerts = segCount + 1;
  const positions = new Float32Array(ringVerts * 2 * 3);
  const uvs = new Float32Array(ringVerts * 2 * 2);
  const indices: number[] = [];

  const innerY = -dishHeight * 0.5;
  const outerY = dishHeight * 0.5;

  for (let s = 0; s <= segCount; s++) {
    const u = s / segCount;
    const theta = u * Math.PI * 2;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);

    const vBase = s * 2;
    const pBase = vBase * 3;
    positions[pBase] = cos * innerRadius;
    positions[pBase + 1] = innerY;
    positions[pBase + 2] = sin * innerRadius;

    positions[pBase + 3] = cos * outerRadius;
    positions[pBase + 4] = outerY;
    positions[pBase + 5] = sin * outerRadius;

    const uvBase = vBase * 2;
    uvs[uvBase] = u;
    uvs[uvBase + 1] = 0;
    uvs[uvBase + 2] = u;
    uvs[uvBase + 3] = 1;

    if (s < segCount) {
      const i0 = vBase;
      const o0 = vBase + 1;
      const i1 = vBase + 2;
      const o1 = vBase + 3;
      indices.push(i0, o1, o0, i0, i1, o1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds a closed beveled box centered at (0, 0, 0) with outward CCW winding:
 * `group 0` = 6 flat main faces (`[0, 1]` face UVs), `group 1` = 12 edge bevels + 8 corner bevels.
 */
export function buildBeveledBoxGeometry(
  width: number,
  height: number,
  depth: number,
  bevel: number,
): THREE.BufferGeometry {
  const hx = width * 0.5;
  const hy = height * 0.5;
  const hz = depth * 0.5;
  const b = Math.max(0.004, Math.min(bevel, hx * 0.35, hy * 0.35, hz * 0.35));
  const ix = hx - b;
  const iy = hy - b;
  const iz = hz - b;

  // 3 split vertices per octant corner (0=xFace, 1=yFace, 2=zFace)
  const vx = (sx: number, sy: number, sz: number): Vec3Tuple => [sx * hx, sy * iy, sz * iz];
  const vy = (sx: number, sy: number, sz: number): Vec3Tuple => [sx * ix, sy * hy, sz * iz];
  const vz = (sx: number, sy: number, sz: number): Vec3Tuple => [sx * ix, sy * iy, sz * hz];

  const positions: number[] = [];
  const uvs: number[] = [];
  const origin: Vec3Tuple = [0, 0, 0];

  // Group 0: 6 main flat faces (36 verts) with clean [0, 1] UVs
  // +Z front
  pushOutwardQuad(
    positions, uvs,
    vz(-1, -1, 1), [0, 0], vz(1, -1, 1), [1, 0], vz(1, 1, 1), [1, 1], vz(-1, 1, 1), [0, 1],
    origin,
  );
  // -Z back
  pushOutwardQuad(
    positions, uvs,
    vz(1, -1, -1), [0, 0], vz(-1, -1, -1), [1, 0], vz(-1, 1, -1), [1, 1], vz(1, 1, -1), [0, 1],
    origin,
  );
  // +X right
  pushOutwardQuad(
    positions, uvs,
    vx(1, -1, 1), [0, 0], vx(1, -1, -1), [1, 0], vx(1, 1, -1), [1, 1], vx(1, 1, 1), [0, 1],
    origin,
  );
  // -X left
  pushOutwardQuad(
    positions, uvs,
    vx(-1, -1, -1), [0, 0], vx(-1, -1, 1), [1, 0], vx(-1, 1, 1), [1, 1], vx(-1, 1, -1), [0, 1],
    origin,
  );
  // +Y top
  pushOutwardQuad(
    positions, uvs,
    vy(-1, 1, 1), [0, 0], vy(1, 1, 1), [1, 0], vy(1, 1, -1), [1, 1], vy(-1, 1, -1), [0, 1],
    origin,
  );
  // -Y bottom
  pushOutwardQuad(
    positions, uvs,
    vy(-1, -1, -1), [0, 0], vy(1, -1, -1), [1, 0], vy(1, -1, 1), [1, 1], vy(-1, -1, 1), [0, 1],
    origin,
  );

  const bevelStart = positions.length / 3;

  // Group 1: 12 edge bevel strips
  for (const sx of [-1, 1] as const) {
    for (const sz of [-1, 1] as const) {
      // 4 vertical edges between X and Z faces
      pushOutwardQuad(
        positions, uvs,
        vx(sx, -1, sz), [0, 0], vx(sx, 1, sz), [0, 1], vz(sx, 1, sz), [1, 1], vz(sx, -1, sz), [1, 0],
        origin,
      );
    }
    for (const sy of [-1, 1] as const) {
      // 4 horizontal edges along Z between X and Y faces
      pushOutwardQuad(
        positions, uvs,
        vx(sx, sy, -1), [0, 0], vx(sx, sy, 1), [1, 0], vy(sx, sy, 1), [1, 1], vy(sx, sy, -1), [0, 1],
        origin,
      );
    }
  }
  for (const sy of [-1, 1] as const) {
    for (const sz of [-1, 1] as const) {
      // 4 horizontal edges along X between Y and Z faces
      pushOutwardQuad(
        positions, uvs,
        vy(-1, sy, sz), [0, 0], vy(1, sy, sz), [1, 0], vz(1, sy, sz), [1, 1], vz(-1, sy, sz), [0, 1],
        origin,
      );
    }
  }

  // 8 triangular corner bevels
  for (const sx of [-1, 1] as const) {
    for (const sy of [-1, 1] as const) {
      for (const sz of [-1, 1] as const) {
        pushOutwardTri(
          positions, uvs,
          vx(sx, sy, sz), [0.1, 0.1],
          vy(sx, sy, sz), [0.9, 0.1],
          vz(sx, sy, sz), [0.5, 0.9],
          origin,
        );
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  geo.addGroup(0, bevelStart, 0);
  geo.addGroup(bevelStart, positions.length / 3 - bevelStart, 1);
  return geo;
}

/**
 * Builds a closed beveled upright cylinder centered at (0, 0, 0) with outward CCW winding:
 * `group 0` = main cylindrical wall, `group 1` = top/bottom bevel rings + end caps.
 */
export function buildBeveledCylinderGeometry(
  radius: number,
  height: number,
  bevel: number,
  radialSegments = 20,
): THREE.BufferGeometry {
  const hy = height * 0.5;
  const b = Math.max(0.004, Math.min(bevel, radius * 0.25, hy * 0.35));
  const innerR = radius - b;
  const innerY = hy - b;

  const positions: number[] = [];
  const uvs: number[] = [];
  const origin: Vec3Tuple = [0, 0, 0];

  const ringPt = (k: number, r: number, y: number): Vec3Tuple => {
    const a = (k / radialSegments) * Math.PI * 2;
    return [Math.cos(a) * r, y, Math.sin(a) * r];
  };

  // Group 0: Main cylindrical wall (y: -innerY .. +innerY)
  for (let k = 0; k < radialSegments; k++) {
    const u0 = k / radialSegments;
    const u1 = (k + 1) / radialSegments;
    const b0 = ringPt(k, radius, -innerY);
    const b1 = ringPt(k + 1, radius, -innerY);
    const t1 = ringPt(k + 1, radius, innerY);
    const t0 = ringPt(k, radius, innerY);
    pushOutwardQuad(positions, uvs, b0, [u0, 0], b1, [u1, 0], t1, [u1, 1], t0, [u0, 1], origin);
  }

  const capStart = positions.length / 3;
  const topCenter: Vec3Tuple = [0, hy, 0];
  const botCenter: Vec3Tuple = [0, -hy, 0];

  // Group 1: Top/bottom bevel rings and flat circular caps
  for (let k = 0; k < radialSegments; k++) {
    const u0 = k / radialSegments;
    const u1 = (k + 1) / radialSegments;
    const tr0 = ringPt(k, radius, innerY);
    const tr1 = ringPt(k + 1, radius, innerY);
    const tc1 = ringPt(k + 1, innerR, hy);
    const tc0 = ringPt(k, innerR, hy);
    pushOutwardQuad(positions, uvs, tr0, [u0, 0], tr1, [u1, 0], tc1, [u1, 1], tc0, [u0, 1], origin);
    pushOutwardTri(positions, uvs, topCenter, [0.5, 0.5], tc0, [0.1, 0.1], tc1, [0.9, 0.1], origin);

    const br0 = ringPt(k, radius, -innerY);
    const br1 = ringPt(k + 1, radius, -innerY);
    const bc1 = ringPt(k + 1, innerR, -hy);
    const bc0 = ringPt(k, innerR, -hy);
    pushOutwardQuad(positions, uvs, bc0, [u0, 0], bc1, [u1, 0], br1, [u1, 1], br0, [u0, 1], origin);
    pushOutwardTri(positions, uvs, botCenter, [0.5, 0.5], bc1, [0.9, 0.1], bc0, [0.1, 0.1], origin);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  geo.addGroup(0, capStart, 0);
  geo.addGroup(capStart, positions.length / 3 - capStart, 1);
  return geo;
}

/**
 * Builds a closed curved cylindrical-arc ribbon band centered around `+Z` (`angle = 0`)
 * hugging a cylinder of `innerRadius` cleanly without chordal clipping.
 */
export function buildCurvedCylinderRibbonGeometry(
  innerRadius: number,
  height: number,
  arcWidthRad: number,
  thickness: number,
  arcSegments = 4,
): THREE.BufferGeometry {
  const outerRadius = innerRadius + thickness;
  const hy = height * 0.5;
  const midR = (innerRadius + outerRadius) * 0.5;
  const halfAng = arcWidthRad * 0.5;

  const positions: number[] = [];
  const uvs: number[] = [];

  const pt = (frac: number, r: number, y: number): Vec3Tuple => {
    const a = -halfAng + frac * arcWidthRad;
    return [Math.sin(a) * r, y, Math.cos(a) * r];
  };

  for (let i = 0; i < arcSegments; i++) {
    const u0 = i / arcSegments;
    const u1 = (i + 1) / arcSegments;
    const am = -halfAng + ((i + 0.5) / arcSegments) * arcWidthRad;
    const segCentroid: Vec3Tuple = [Math.sin(am) * midR, 0, Math.cos(am) * midR];
    const ob0 = pt(u0, outerRadius, -hy);
    const ob1 = pt(u1, outerRadius, -hy);
    const ot1 = pt(u1, outerRadius, hy);
    const ot0 = pt(u0, outerRadius, hy);

    const ib0 = pt(u0, innerRadius, -hy);
    const ib1 = pt(u1, innerRadius, -hy);
    const it1 = pt(u1, innerRadius, hy);
    const it0 = pt(u0, innerRadius, hy);

    // Outer & inner faces
    pushOutwardQuad(positions, uvs, ob0, [u0, 0], ob1, [u1, 0], ot1, [u1, 1], ot0, [u0, 1], segCentroid);
    pushOutwardQuad(positions, uvs, ib1, [u1, 0], ib0, [u0, 0], it0, [u0, 1], it1, [u1, 1], segCentroid);
    // Top & bottom caps
    pushOutwardQuad(positions, uvs, ot0, [u0, 0], ot1, [u1, 0], it1, [u1, 1], it0, [u0, 1], segCentroid);
    pushOutwardQuad(positions, uvs, ib0, [u0, 0], ib1, [u1, 0], ob1, [u1, 1], ob0, [u0, 1], segCentroid);
  }

  // Side walls at u = 0 and u = 1
  const am0 = -halfAng + (0.5 / arcSegments) * arcWidthRad;
  const seg0Centroid: Vec3Tuple = [Math.sin(am0) * midR, 0, Math.cos(am0) * midR];
  const amLast = -halfAng + ((arcSegments - 0.5) / arcSegments) * arcWidthRad;
  const segLastCentroid: Vec3Tuple = [Math.sin(amLast) * midR, 0, Math.cos(amLast) * midR];

  pushOutwardQuad(
    positions, uvs,
    pt(0, innerRadius, -hy), [0, 0],
    pt(0, outerRadius, -hy), [0.1, 0],
    pt(0, outerRadius, hy), [0.1, 1],
    pt(0, innerRadius, hy), [0, 1],
    seg0Centroid,
  );
  pushOutwardQuad(
    positions, uvs,
    pt(1, outerRadius, -hy), [0.9, 0],
    pt(1, innerRadius, -hy), [1, 0],
    pt(1, innerRadius, hy), [1, 1],
    pt(1, outerRadius, hy), [0.9, 1],
    segLastCentroid,
  );

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a closed swept 3D teardrop bow loop extending along `+X` and arching in `+Y`
 * with width flared from knot to apex and clean edge UVs along `u in [0, 1]`.
 */
export function buildRibbonLoopGeometry(
  loopLength: number,
  loopHeight: number,
  ribbonWidth: number,
  thickness: number,
  segments = 10,
): THREE.BufferGeometry {
  const halfT = thickness * 0.5;
  const positions: number[] = [];
  const uvs: number[] = [];

  const evalCubic = (
    p0: number,
    p1: number,
    p2: number,
    p3: number,
    t: number,
  ): number => {
    const it = 1 - t;
    return (
      it * it * it * p0 +
      3 * it * it * t * p1 +
      3 * it * t * t * p2 +
      t * t * t * p3
    );
  };

  const evalCurve = (s: number): { x: number; y: number } => {
    if (s <= 0.5) {
      const t = s * 2;
      return {
        x: evalCubic(0.02, 0.28 * loopLength, 1.02 * loopLength, loopLength, t),
        y: evalCubic(0.035, 1.05 * loopHeight, 0.98 * loopHeight, 0.48 * loopHeight, t),
      };
    }
    const t = (s - 0.5) * 2;
    return {
      x: evalCubic(loopLength, 0.98 * loopLength, 0.38 * loopLength, 0.02, t),
      y: evalCubic(0.48 * loopHeight, 0.04 * loopHeight, 0.01 * loopHeight, 0, t),
    };
  };

  const rings: Array<{
    oL: Vec3Tuple;
    oR: Vec3Tuple;
    iR: Vec3Tuple;
    iL: Vec3Tuple;
    cx: number;
    cy: number;
  }> = [];

  for (let i = 0; i <= segments; i++) {
    const s = i / segments;
    const p = evalCurve(s);
    const sPrev = Math.max(0, s - 0.004);
    const sNext = Math.min(1, s + 0.004);
    const p0 = evalCurve(sPrev);
    const p1 = evalCurve(sNext);
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.max(1e-5, Math.hypot(dx, dy));
    // Clockwise loop in XY => outward normal is (-dy, dx)
    const nx = -dy / len;
    const ny = dx / len;
    const halfW = ribbonWidth * (0.36 + 0.64 * Math.sin(Math.PI * s)) * 0.5;

    rings.push({
      oL: [p.x + nx * halfT, p.y + ny * halfT, -halfW],
      oR: [p.x + nx * halfT, p.y + ny * halfT, halfW],
      iR: [p.x - nx * halfT, p.y - ny * halfT, halfW],
      iL: [p.x - nx * halfT, p.y - ny * halfT, -halfW],
      cx: p.x,
      cy: p.y,
    });
  }

  for (let i = 0; i < segments; i++) {
    const r0 = rings[i]!;
    const r1 = rings[i + 1]!;
    const v0 = i / segments;
    const v1 = (i + 1) / segments;
    const segCenter: Vec3Tuple = [(r0.cx + r1.cx) * 0.5, (r0.cy + r1.cy) * 0.5, 0];

    // Top/outer face (u across ribbon width 0..1)
    pushOutwardQuad(positions, uvs, r0.oL, [0, v0], r0.oR, [1, v0], r1.oR, [1, v1], r1.oL, [0, v1], segCenter);
    // Bottom/inner face
    pushOutwardQuad(positions, uvs, r0.iR, [1, v0], r0.iL, [0, v0], r1.iL, [0, v1], r1.iR, [1, v1], segCenter);
    // +Z edge
    pushOutwardQuad(positions, uvs, r0.oR, [1, v0], r0.iR, [0.9, v0], r1.iR, [0.9, v1], r1.oR, [1, v1], segCenter);
    // -Z edge
    pushOutwardQuad(positions, uvs, r0.iL, [0.1, v0], r0.oL, [0, v0], r1.oL, [0, v1], r1.iL, [0.1, v1], segCenter);
  }

  // End caps at knot junctions
  const rStart = rings[0]!;
  pushOutwardQuad(
    positions, uvs,
    rStart.oL, [0, 0], rStart.iL, [0, 0.1], rStart.iR, [1, 0.1], rStart.oR, [1, 0],
    [rStart.cx + 0.03, rStart.cy + 0.04, 0],
  );
  const rEnd = rings[segments]!;
  pushOutwardQuad(
    positions, uvs,
    rEnd.oR, [1, 1], rEnd.iR, [1, 0.9], rEnd.iL, [0, 0.9], rEnd.oL, [0, 1],
    [rEnd.cx + 0.04, rEnd.cy + 0.01, 0],
  );

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a closed 20-triangle faceted 3D 5-pointed star upright in XY (top point along +Y).
 */
export function buildFivePointStarGeometry(
  outerR: number,
  innerR: number,
  halfDepth: number,
): THREE.BufferGeometry {
  const pts: Vec3Tuple[] = [];
  for (let k = 0; k < 10; k++) {
    const a = Math.PI * 0.5 + k * (Math.PI / 5);
    const r = k % 2 === 0 ? outerR : innerR;
    pts.push([Math.cos(a) * r, Math.sin(a) * r, 0]);
  }

  const frontApex: Vec3Tuple = [0, 0, halfDepth];
  const backApex: Vec3Tuple = [0, 0, -halfDepth];
  const positions: number[] = [];
  const uvs: number[] = [];

  const uvOf = (p: Vec3Tuple): Vec2Tuple => [
    clamp01(0.5 + p[0] / (outerR * 2.1)),
    clamp01(0.5 + p[1] / (outerR * 2.1)),
  ];

  const pushTri = (a: Vec3Tuple, ua: Vec2Tuple, b: Vec3Tuple, ub: Vec2Tuple, c: Vec3Tuple, uc: Vec2Tuple): void => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    uvs.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
  };

  for (let k = 0; k < 10; k++) {
    const p0 = pts[k]!;
    const p1 = pts[(k + 1) % 10]!;
    // Front (+Z) CCW
    pushTri(frontApex, [0.5, 0.5], p0, uvOf(p0), p1, uvOf(p1));
    // Back (-Z) CCW when viewed from -Z
    pushTri(backApex, [0.5, 0.5], p1, uvOf(p1), p0, uvOf(p0));
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

function appendSculptedBowParts(
  parts: TexturedGeometryPart<PresentTileName>[],
  tile: PresentTileName,
  topY: number,
  loopLen: number,
  loopHeight: number,
  ribbonW: number,
  loopCount: 2 | 4,
  knotR: number,
  tailLen: number,
): void {
  // Center bow knot
  parts.push({
    geometry: new THREE.DodecahedronGeometry(knotR, 0),
    tile,
    tx: 0,
    ty: topY + knotR * 0.72,
    tz: 0,
    sy: 0.78,
  });

  if (loopCount === 2) {
    for (const side of [-1, 1] as const) {
      parts.push({
        geometry: buildRibbonLoopGeometry(loopLen, loopHeight, ribbonW, 0.024, 10),
        tile,
        tx: 0,
        ty: topY + knotR * 0.3,
        tz: 0,
        ry: side > 0 ? 0 : Math.PI,
      });
    }
  } else {
    const angles = [0.42, Math.PI - 0.42, Math.PI + 0.42, -0.42];
    for (let i = 0; i < angles.length; i++) {
      parts.push({
        geometry: buildRibbonLoopGeometry(loopLen, loopHeight, ribbonW, 0.028, 10),
        tile,
        tx: 0,
        ty: topY + knotR * 0.35,
        tz: 0,
        ry: angles[i]!,
      });
    }
  }

  // Two angled ribbon tails resting cleanly above top face (stepped slightly in y to avoid z-fighting)
  for (let i = 0; i < 2; i++) {
    const side = i === 0 ? -1 : 1;
    const yaw = side * 0.52 + 0.14;
    parts.push({
      geometry: new THREE.BoxGeometry(tailLen, 0.018, ribbonW * 0.76),
      tile,
      tx: Math.cos(yaw) * (tailLen * 0.52),
      ty: topY + 0.02 + i * 0.004,
      tz: side * 0.06 + Math.sin(yaw) * (tailLen * 0.28),
      ry: yaw,
      rz: -0.08,
    });
  }
}

const PLUM_GOLD_BOX_TILES: Readonly<Record<number, PresentTileName | TileMappingSpec<PresentTileName>>> = {
  0: 'plumGoldPanel',
  1: 'deluxeGoldTrim',
};

/**
 * Builds the canonical procedural geometry for one of the 5 gift box tiers seated flush at y = 0.
 */
export function buildPresentTierGeometry(
  tier: PresentTier,
  label = `Present_${tier}_Geo`,
): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<PresentTileName>[] = [];

  switch (tier) {
    case 'common': {
      // Tier 1: Small kraft-brown paper parcel with thin rustic red twine
      const w = 0.72;
      const h = 0.62;
      const d = 0.72;
      parts.push({
        geometry: buildBeveledBoxGeometry(w, h, d, 0.032),
        tile: 'kraftPaper',
        ty: h * 0.5,
      });
      // Slender twine cross-bands (staggered 4mm in height to prevent Z-fighting)
      parts.push(
        {
          geometry: new THREE.BoxGeometry(w + 0.022, h + 0.022, 0.03),
          tile: 'redTwine',
          ty: h * 0.5 + 0.005,
        },
        {
          geometry: new THREE.BoxGeometry(0.03, h + 0.028, d + 0.022),
          tile: 'redTwine',
          ty: h * 0.5 + 0.008,
        },
      );
      appendSculptedBowParts(parts, 'redTwine', h + 0.015, 0.15, 0.1, 0.036, 2, 0.046, 0.16);
      break;
    }

    case 'uncommon': {
      // Tier 2: Flat wide sage-green box with flat cream linen ribbon & compact 2-loop bow
      const w = 1.12;
      const h = 0.38;
      const d = 0.84;
      parts.push({
        geometry: buildBeveledBoxGeometry(w, h, d, 0.028),
        tile: 'greenPaper',
        ty: h * 0.5,
      });
      parts.push(
        {
          geometry: new THREE.BoxGeometry(w + 0.024, h + 0.022, 0.12),
          tile: 'creamRibbon',
          ty: h * 0.5 + 0.006,
        },
        {
          geometry: new THREE.BoxGeometry(0.12, h + 0.028, d + 0.024),
          tile: 'creamRibbon',
          ty: h * 0.5 + 0.01,
        },
      );
      appendSculptedBowParts(parts, 'creamRibbon', h + 0.018, 0.2, 0.11, 0.11, 2, 0.068, 0.24);
      break;
    }

    case 'classic': {
      // Tier 3: Medium crimson gift box with overhanging lid, gold bands, and plush 4-loop gold bow
      const bodyW = 0.9;
      const bodyH = 0.68;
      const lidW = 1.0;
      const lidH = 0.22;
      const lidCenterY = 0.77; // lid spans [0.66 .. 0.88]
      const topY = 0.88;

      parts.push(
        {
          geometry: buildBeveledBoxGeometry(bodyW, bodyH, bodyW, 0.03),
          tile: 'crimsonPaper',
          ty: bodyH * 0.5,
        },
        {
          geometry: buildBeveledBoxGeometry(lidW, lidH, lidW, 0.026),
          tile: 'crimsonPaper',
          ty: lidCenterY,
        },
        // Gold ribbons around body (staggered height to avoid coplanar underside overlap)
        {
          geometry: new THREE.BoxGeometry(bodyW + 0.022, bodyH + 0.01, 0.145),
          tile: 'goldRibbon',
          ty: bodyH * 0.5,
        },
        {
          geometry: new THREE.BoxGeometry(0.145, bodyH + 0.014, bodyW + 0.022),
          tile: 'goldRibbon',
          ty: bodyH * 0.5,
        },
        // Gold ribbons stepped cleanly over overhanging lid
        {
          geometry: new THREE.BoxGeometry(lidW + 0.024, lidH + 0.02, 0.145),
          tile: 'goldRibbon',
          ty: lidCenterY + 0.004,
        },
        {
          geometry: new THREE.BoxGeometry(0.145, lidH + 0.026, lidW + 0.024),
          tile: 'goldRibbon',
          ty: lidCenterY + 0.008,
        },
      );
      appendSculptedBowParts(parts, 'goldRibbon', topY + 0.012, 0.23, 0.19, 0.135, 4, 0.095, 0.24);
      break;
    }

    case 'rare': {
      // Tier 4: Tall cobalt cylindrical hatbox with curved Nordic winter ribbons & blue/silver bow
      const bodyR = 0.45;
      const bodyH = 0.94;
      const lidR = 0.495;
      const lidH = 0.23;
      const lidCenterY = 1.015; // lid spans [0.90 .. 1.13]
      const topY = 1.13;

      parts.push(
        {
          geometry: buildBeveledCylinderGeometry(bodyR, bodyH, 0.032, 20),
          tile: 'royalBlueWrap',
          ty: bodyH * 0.5,
        },
        {
          geometry: buildBeveledCylinderGeometry(lidR, lidH, 0.028, 20),
          tile: 'royalBlueWrap',
          ty: lidCenterY,
        },
      );

      // 4 curved vertical winter-patterned ribbon strips around cylinder body & lid skirt
      for (let i = 0; i < 4; i++) {
        const yaw = i * (Math.PI * 0.5);
        parts.push(
          {
            geometry: buildCurvedCylinderRibbonGeometry(bodyR - 0.002, bodyH - 0.06, 0.34, 0.013, 4),
            tile: 'rareWinterRibbon',
            ty: bodyH * 0.5,
            ry: yaw,
          },
          {
            geometry: buildCurvedCylinderRibbonGeometry(lidR - 0.002, lidH - 0.05, 0.32, 0.013, 4),
            tile: 'rareWinterRibbon',
            ty: lidCenterY,
            ry: yaw,
          },
        );
      }

      // Cross-ribbons across circular lid top (rotated Z-bar keeps silver stripes continuous along both spans, corners inset inside bevel)
      parts.push(
        {
          geometry: new THREE.BoxGeometry(0.145, 0.024, lidR * 1.8),
          tile: 'rareWinterRibbon',
          ty: topY + 0.006,
          ry: Math.PI * 0.5,
        },
        {
          geometry: new THREE.BoxGeometry(0.145, 0.028, lidR * 1.8),
          tile: 'rareWinterRibbon',
          ty: topY + 0.01,
        },
      );
      appendSculptedBowParts(parts, 'rareBowRibbon', topY + 0.016, 0.24, 0.2, 0.14, 4, 0.095, 0.22);
      break;
    }

    case 'deluxe': {
      // Tier 5: Two-tier stacked plum-and-gold tower topped with a pedestal & upright 3D 5-point star
      const botW = 1.12;
      const botH = 0.7;
      const botLidW = 1.22;
      const botLidH = 0.22;
      const botLidCenterY = 0.79; // [0.68 .. 0.90]

      const topW = 0.66;
      const topH = 0.44;
      const topBaseCenterY = 1.12; // [0.90 .. 1.34]
      const topLidW = 0.74;
      const topLidH = 0.16;
      const topLidCenterY = 1.4; // [1.32 .. 1.48]

      parts.push(
        // Bottom tier plum box + gold bevels
        {
          geometry: buildBeveledBoxGeometry(botW, botH, botW, 0.036),
          tile: 'plumGoldPanel',
          groupTiles: PLUM_GOLD_BOX_TILES,
          ty: botH * 0.5,
        },
        {
          geometry: buildBeveledBoxGeometry(botLidW, botLidH, botLidW, 0.032),
          tile: 'plumGoldPanel',
          groupTiles: PLUM_GOLD_BOX_TILES,
          ty: botLidCenterY,
        },
        // Bottom gold cross-bands (staggered height to avoid coplanar underside overlap)
        {
          geometry: new THREE.BoxGeometry(botW + 0.024, botH + 0.01, 0.18),
          tile: 'deluxeGoldTrim',
          ty: botH * 0.5,
        },
        {
          geometry: new THREE.BoxGeometry(0.18, botH + 0.014, botW + 0.024),
          tile: 'deluxeGoldTrim',
          ty: botH * 0.5,
        },
        {
          geometry: new THREE.BoxGeometry(botLidW + 0.026, botLidH + 0.02, 0.18),
          tile: 'deluxeGoldTrim',
          ty: botLidCenterY + 0.004,
        },
        {
          geometry: new THREE.BoxGeometry(0.18, botLidH + 0.026, botLidW + 0.026),
          tile: 'deluxeGoldTrim',
          ty: botLidCenterY + 0.008,
        },
        // Top tier plum box + gold bevels
        {
          geometry: buildBeveledBoxGeometry(topW, topH, topW, 0.028),
          tile: 'plumGoldPanel',
          groupTiles: PLUM_GOLD_BOX_TILES,
          ty: topBaseCenterY,
        },
        {
          geometry: buildBeveledBoxGeometry(topLidW, topLidH, topLidW, 0.024),
          tile: 'plumGoldPanel',
          groupTiles: PLUM_GOLD_BOX_TILES,
          ty: topLidCenterY,
        },
        // Top tier gold cross-bands (staggered height to avoid coplanar overlap)
        {
          geometry: new THREE.BoxGeometry(topW + 0.022, topH + 0.01, 0.12),
          tile: 'deluxeGoldTrim',
          ty: topBaseCenterY,
        },
        {
          geometry: new THREE.BoxGeometry(0.12, topH + 0.014, topW + 0.022),
          tile: 'deluxeGoldTrim',
          ty: topBaseCenterY,
        },
        {
          geometry: new THREE.BoxGeometry(topLidW + 0.024, topLidH + 0.02, 0.12),
          tile: 'deluxeGoldTrim',
          ty: topLidCenterY + 0.004,
        },
        {
          geometry: new THREE.BoxGeometry(0.12, topLidH + 0.024, topLidW + 0.024),
          tile: 'deluxeGoldTrim',
          ty: topLidCenterY + 0.008,
        },
        // Gold pedestal base + upright faceted 3D 5-pointed star finial (top tip ~2.03m)
        {
          geometry: buildBeveledCylinderGeometry(0.11, 0.08, 0.02, 12),
          tile: 'deluxeGoldTrim',
          ty: 1.515,
        },
        {
          geometry: buildFivePointStarGeometry(0.29, 0.125, 0.1),
          tile: 'deluxeStarGold',
          ty: 1.74,
        },
      );
      break;
    }
  }

  return buildMergedTexturedGeometry(parts, PRESENT_ATLAS_TILES, label, true);
}

export interface PresentToonMaterialOptions {
  readonly map: THREE.Texture;
  readonly gradientMap: THREE.DataTexture;
  readonly sharedUniforms: SharedLightingUniforms;
  readonly rimColorHex: string;
  readonly rimIntensity: number;
  readonly uPresentTime: { value: number };
  readonly uGoldenGlow: { value: number };
  readonly uBagFull?: { value: number };
  readonly label: string;
  readonly enablePerInstanceGlow?: boolean;
  readonly enableBagFullMute?: boolean;
}

const PRESENT_RIM_VARIANT_SPECS = [
  { key: 'base', suffix: 'BaseToonMaterial', rimColorHex: '#ffd45c', rimIntensity: 0.0 },
  { key: 'rare', suffix: 'RareRimToonMaterial', rimColorHex: '#7cc4ff', rimIntensity: 0.62 },
  { key: 'deluxe', suffix: 'DeluxeRimToonMaterial', rimColorHex: '#ffd45c', rimIntensity: 0.45 },
] as const;

export function createPresentToonMaterial(
  gfx: GraphicsUtils,
  opts: PresentToonMaterialOptions,
): THREE.MeshToonMaterial {
  const {
    map,
    gradientMap,
    sharedUniforms,
    rimColorHex,
    rimIntensity,
    uPresentTime,
    uGoldenGlow,
    uBagFull,
    label,
    enablePerInstanceGlow = false,
    enableBagFullMute = false,
  } = opts;
  // Allocate persistent uniform wrappers outside onBeforeCompile so context-restore preserves live bindings.
  const uRimColor = { value: new THREE.Color(rimColorHex) };
  const uRimIntensity = { value: rimIntensity };
  const resolvedBagFull = enableBagFullMute ? (uBagFull ?? { value: 0 }) : null;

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
    shader.uniforms.uRimColor = uRimColor;
    shader.uniforms.uRimIntensity = uRimIntensity;
    shader.uniforms.uPresentTime = uPresentTime;
    shader.uniforms.uGoldenGlow = uGoldenGlow;
    if (resolvedBagFull) {
      shader.uniforms.uBagFull = resolvedBagFull;
    }

    if (enablePerInstanceGlow) {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
attribute float aGoldenGlow;
varying float vGoldenGlow;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
vGoldenGlow = aGoldenGlow;`,
        );
    }

    const bagFullUniformGlsl = resolvedBagFull ? '\nuniform float uBagFull;' : '';
    const goldenGlowCommon = `uniform vec3 uBiomeTint;
uniform float uBlizzardDim;
uniform vec3 uRimColor;
uniform float uRimIntensity;
uniform float uPresentTime;
uniform float uGoldenGlow;${bagFullUniformGlsl}${enablePerInstanceGlow ? '\nvarying float vGoldenGlow;' : ''}`;

    const bagFullInitGlsl = resolvedBagFull
      ? `float bagFull = clamp(uBagFull, 0.0, 1.0);
float activeLoot = 1.0 - bagFull;`
      : `float activeLoot = 1.0;`;

    const goldenGlowEval = enablePerInstanceGlow
      ? `float goldenGlow = uGoldenGlow * clamp(vGoldenGlow, 0.0, 1.0) * activeLoot;`
      : `float goldenGlow = uGoldenGlow * activeLoot;`;

    const bagFullMuteGlsl = resolvedBagFull
      ? `
if (bagFull > 0.001) {
  float luma = dot(outgoingLight, vec3(0.2126, 0.7152, 0.0722));
  vec3 desat = mix(outgoingLight, vec3(luma), 0.48 * bagFull);
  // Luminance-scaled cool frost wash keeps 3-band cel shading intact and avoids glowing at midnight.
  vec3 frostMul = mix(vec3(1.0), vec3(0.84, 0.94, 1.12), 0.65 * bagFull);
  vec3 frostWash = vec3(luma) * vec3(0.76, 0.88, 1.08);
  outgoingLight = mix(desat * frostMul, frostWash, 0.20 * bagFull);
}`
      : '';

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${goldenGlowCommon}`,
      )
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight *= mix(vec3(1.0), uBiomeTint, 0.25) * (1.0 - uBlizzardDim * 0.35);
${bagFullInitGlsl}
float rimViewLen = length(vViewPosition);
vec3 rimViewDir = rimViewLen > 1e-4 ? (vViewPosition / rimViewLen) : vec3(0.0, 0.0, 1.0);
float rimInvNdv = clamp(1.0 - clamp(dot(normalize(normal), rimViewDir), 0.0, 1.0), 0.0, 1.0);
float rimFresnel = rimInvNdv * rimInvNdv * rimInvNdv;
float rimPulse = 0.88 + 0.12 * sin(uPresentTime * 2.8);
outgoingLight += uRimColor * (rimFresnel * uRimIntensity * rimPulse * activeLoot);
${goldenGlowEval}
if (goldenGlow > 0.001) {
  float goldenPulse = 0.84 + 0.16 * sin(uPresentTime * 6.5);
  outgoingLight += vec3(1.0, 0.84, 0.28) * ((rimFresnel * 1.15 + 0.18) * goldenGlow * goldenPulse);
}${bagFullMuteGlsl}
#include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () =>
    enablePerInstanceGlow
      ? enableBagFullMute
        ? 'present-rim-toon-instanced-glow-v3'
        : 'present-rim-toon-instanced-glow-v2'
      : enableBagFullMute
        ? 'present-rim-toon-muted-v1'
        : 'present-rim-toon-v2';
  gfx.markAsCache(mat, label);
  return mat;
}

function createPresentGlowMaterial(
  gfx: GraphicsUtils,
  map: THREE.Texture,
  label: string,
  blending: THREE.Blending = THREE.AdditiveBlending,
): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    map,
    transparent: true,
    depthWrite: false,
    blending,
    side: THREE.DoubleSide,
    fog: false,
  });
  mat.name = label;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float aGlowAlpha;
varying float vGlowAlpha;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vGlowAlpha = aGlowAlpha;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vGlowAlpha;`,
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
diffuseColor.a *= vGlowAlpha;`,
      );
  };
  mat.customProgramCacheKey = () => 'present-glow-alpha-v1';
  gfx.markAsCache(mat, label);
  return mat;
}

export interface PresentModelAssets {
  readonly atlasTexture: THREE.Texture;
  readonly haloTexture: THREE.DataTexture;
  readonly sparkleTexture: THREE.DataTexture;
  readonly glowRingTexture: THREE.DataTexture;
  readonly uPresentTime: { value: number };
  readonly uGoldenGlow: { value: number };
  readonly uBagFull: { value: number };
  readonly baseToonMaterial: THREE.MeshToonMaterial;
  readonly rareToonMaterial: THREE.MeshToonMaterial;
  readonly deluxeToonMaterial: THREE.MeshToonMaterial;
  readonly haloMaterial: THREE.MeshBasicMaterial;
  readonly sparkleMaterial: THREE.MeshBasicMaterial;
  readonly glowRingMaterial: THREE.MeshBasicMaterial;
  readonly haloQuadGeo: THREE.BufferGeometry;
  readonly sparkleQuadGeo: THREE.BufferGeometry;
  readonly glowRingGeo: THREE.BufferGeometry;
  readonly geometries: Readonly<Record<PresentTier, THREE.BufferGeometry>>;
  readonly materials: Readonly<Record<PresentTier, THREE.MeshToonMaterial>>;
  /** Per-instance Golden Glow materials for uncollected trail presents (`aGoldenGlow` attr). */
  readonly trailMaterials: Readonly<Record<PresentTier, THREE.MeshToonMaterial>>;
  /** Non-glowing materials reserved for backpack stack and tossed/scattered presents. */
  readonly carriedMaterials: Readonly<Record<PresentTier, THREE.MeshToonMaterial>>;
}

export function computeGoldenGlowStrength(goldenGlowRemainingSec: number): number {
  return goldenGlowRemainingSec > 0 ? clamp(goldenGlowRemainingSec / 0.6, 0, 1) : 0;
}

/**
 * Evaluates live vertical hover clearance above snow for both world present poses and contact
 * shadows, including Golden Glow uplift so shadow size/opacity stays synced.
 */
export function evaluatePresentHoverClearance(
  def: PresentDef,
  bobPhase: number,
  elapsedSec: number,
  goldenGlowStrength = 0,
  bagFullBlend = 0,
): number {
  const safeBagFull = Number.isFinite(bagFullBlend) ? clamp(bagFullBlend, 0, 1) : 0;
  const activeFactor = 1 - safeBagFull;
  if (activeFactor <= 0) return 0;
  const safeGlow =
    (Number.isFinite(goldenGlowStrength) ? clamp(goldenGlowStrength, 0, 1) : 0) * activeFactor;
  const safeTime = Number.isFinite(elapsedSec) ? elapsedSec : 0;
  const safePhase = Number.isFinite(bobPhase) ? bobPhase : 0;
  const baseBobY = def.motion.alignToSlope
    ? 0
    : evaluatePresentBobY(def, safePhase, safeTime) * activeFactor;
  const glowBobY =
    safeGlow > 0.001
      ? safeGlow *
        ((def.motion.alignToSlope ? 0.2 : 0.1) + 0.05 * Math.sin(safeTime * 5.2 + safePhase))
      : 0;
  return baseBobY + glowBobY;
}

/**
 * Builds and caches the shared 1024x1024 present texture atlas, 5 canonical tier geometries,
 * shared toon & Fresnel rim-glow materials, and additive Golden Glow / Deluxe halo/sparkle VFX assets.
 */
export function createPresentModelAssets(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
): PresentModelAssets {
  const atlasTexture = createProceduralCanvasTexture(
    gfx,
    PRESENT_ATLAS_SIZE,
    PRESENT_ATLAS_SIZE,
    drawPresentAtlas,
    'PresentAtlasTex',
    [184, 146, 110, 255],
  );
  const haloTexture = createPresentHaloTexture(gfx);
  const sparkleTexture = createPresentSparkleTexture(gfx);
  const glowRingTexture = createPresentGlowRingTexture(gfx);
  const uPresentTime = { value: 0 };
  const uGoldenGlow = { value: 0 };
  const uBagFull = { value: 0 };

  const uNoGlow = { value: 0 };
  const makeTierGroup = (
    prefix: string,
    glowUniform: { value: number },
    enablePerInstanceGlow: boolean,
    bagFullUniform?: { value: number },
    enableBagFullMute = false,
  ): {
    base: THREE.MeshToonMaterial;
    rare: THREE.MeshToonMaterial;
    deluxe: THREE.MeshToonMaterial;
    map: Record<PresentTier, THREE.MeshToonMaterial>;
  } => {
    const built = {} as Record<(typeof PRESENT_RIM_VARIANT_SPECS)[number]['key'], THREE.MeshToonMaterial>;
    for (const spec of PRESENT_RIM_VARIANT_SPECS) {
      built[spec.key] = createPresentToonMaterial(gfx, {
        map: atlasTexture,
        gradientMap: materials.gradientMap,
        sharedUniforms: materials.sharedUniforms,
        rimColorHex: spec.rimColorHex,
        rimIntensity: spec.rimIntensity,
        uPresentTime,
        uGoldenGlow: glowUniform,
        uBagFull: bagFullUniform,
        label: `Present${prefix}${spec.suffix}`,
        enablePerInstanceGlow,
        enableBagFullMute,
      });
    }
    return {
      ...built,
      map: {
        common: built.base,
        uncommon: built.base,
        classic: built.base,
        rare: built.rare,
        deluxe: built.deluxe,
      },
    };
  };

  const sharedMats = makeTierGroup('', uGoldenGlow, false);
  const trailMats = makeTierGroup('Trail', uGoldenGlow, true, uBagFull, true);
  const carriedMats = makeTierGroup('Carried', uNoGlow, false);
  const baseToonMaterial = sharedMats.base;
  const rareToonMaterial = sharedMats.rare;
  const deluxeToonMaterial = sharedMats.deluxe;

  const haloMaterial = createPresentGlowMaterial(gfx, haloTexture, 'PresentDeluxeHaloMaterial');
  const sparkleMaterial = createPresentGlowMaterial(
    gfx,
    sparkleTexture,
    'PresentDeluxeSparkleMaterial',
  );
  const glowRingMaterial = createPresentGlowMaterial(
    gfx,
    glowRingTexture,
    'PresentGlowRingMaterial',
    THREE.NormalBlending,
  );

  const haloQuadGeo = new THREE.PlaneGeometry(1, 1);
  haloQuadGeo.name = 'PresentDeluxeHaloQuadGeo';
  gfx.markAsCache(haloQuadGeo, haloQuadGeo.name);

  const sparkleQuadGeo = new THREE.PlaneGeometry(1, 1);
  sparkleQuadGeo.name = 'PresentDeluxeSparkleQuadGeo';
  gfx.markAsCache(sparkleQuadGeo, sparkleQuadGeo.name);

  const glowRingGeo = buildPresentGlowRingGeometry();
  glowRingGeo.name = 'PresentGlowRingGeo';
  gfx.markAsCache(glowRingGeo, glowRingGeo.name);

  const geoMap = {} as Record<PresentTier, THREE.BufferGeometry>;
  for (let i = 0; i < PRESENT_TIERS.length; i++) {
    const tier = PRESENT_TIERS[i]!;
    const geo = buildPresentTierGeometry(tier, `Present_${tier}_Geo`);
    gfx.markAsCache(geo, geo.name);
    geoMap[tier] = geo;
  }

  return {
    atlasTexture,
    haloTexture,
    sparkleTexture,
    glowRingTexture,
    uPresentTime,
    uGoldenGlow,
    uBagFull,
    baseToonMaterial,
    rareToonMaterial,
    deluxeToonMaterial,
    haloMaterial,
    sparkleMaterial,
    glowRingMaterial,
    haloQuadGeo,
    sparkleQuadGeo,
    glowRingGeo,
    geometries: geoMap,
    materials: sharedMats.map,
    trailMaterials: trailMats.map,
    carriedMaterials: carriedMats.map,
  };
}

/**
 * Matches SnowVfx's FogExp2 curve (`density = 1.6 / max(65, fogDist)`) so additive glow quads
 * attenuate smoothly in lockstep with scene fog instead of popping or floating in blizzards.
 */
export function computePresentGlowDistanceFade(camDistM: number, fogDistanceM: number): number {
  const clampedFogDist = Math.max(65, Number.isFinite(fogDistanceM) ? fogDistanceM : 145);
  const density = 1.6 / clampedFogDist;
  const dist = Math.max(0, Number.isFinite(camDistM) ? camDistM : 0);
  const dd = density * dist;
  return Math.exp(-(dd * dd));
}

const _poseUp = new THREE.Vector3(0, 1, 0);
const _poseYAxis = new THREE.Vector3(0, 1, 0);
const _poseNormal = new THREE.Vector3();
const _poseTiltQuat = new THREE.Quaternion();
const _poseYawQuat = new THREE.Quaternion();
const _poseRestQuat = new THREE.Quaternion();
const _poseGlowQuat = new THREE.Quaternion();
const _poseEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _poseTumbleAxis = new THREE.Vector3();
const _poseTumbleQuat = new THREE.Quaternion();
const _poseBaseQuat = new THREE.Quaternion();
const _posePivotBase = new THREE.Vector3();
const _posePivotRot = new THREE.Vector3();

function computeSlopeNormalInto(nx: number, ny: number, nz: number, out: THREE.Vector3): void {
  if (Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)) {
    out.set(nx, ny, nz);
    const lenSq = out.lengthSq();
    if (Number.isFinite(lenSq) && lenSq > 1e-6) {
      out.multiplyScalar(1 / Math.sqrt(lenSq));
      return;
    }
  }
  out.set(0, 1, 0);
}

/**
 * Computes world transform `(outPos, outQuat, outScale)` for a world present and returns its
 * live hover clearance above the snow surface (0 for stationary Tier 1 parcels or dormant full-bag state).
 * Zero allocations.
 */
export function evaluatePresentWorldPose(
  def: PresentDef,
  px: number,
  py: number,
  pz: number,
  nx: number,
  ny: number,
  nz: number,
  bobPhase: number,
  elapsedSec: number,
  outPos: THREE.Vector3,
  outQuat: THREE.Quaternion,
  outScale: THREE.Vector3,
  goldenGlowStrength = 0,
  glowSpinOffsetRad = 0,
  bagFullBlend = 0,
  deflectProgress = 0,
  deflectSpinRad = 0,
  deflectAxisX = 0,
  deflectAxisZ = 1,
): number {
  const scale = def.visual.kind === 'procedural' && def.visual.scale ? def.visual.scale : 1.0;
  const safeGlow = Number.isFinite(goldenGlowStrength) ? clamp(goldenGlowStrength, 0, 1) : 0;
  const safeSpinOffset = Number.isFinite(glowSpinOffsetRad) ? glowSpinOffsetRad : 0;
  const safeTime = Number.isFinite(elapsedSec) ? elapsedSec : 0;
  const safePhase = Number.isFinite(bobPhase) ? bobPhase : 0;
  const safeBagFull = Number.isFinite(bagFullBlend) ? clamp(bagFullBlend, 0, 1) : 0;
  const activeFactor = 1 - safeBagFull;
  const effectiveGlow = safeGlow * activeFactor;
  const safeDeflectP = Number.isFinite(deflectProgress) ? clamp(deflectProgress, 0, 1) : 0;
  const isHopping = safeDeflectP > 0 && safeDeflectP < 1;
  const safeDeflectSpin = Number.isFinite(deflectSpinRad) ? deflectSpinRad : 0;

  const dormantScale = lerp(1.0, 0.86, safeBagFull);
  const pulseFactor =
    effectiveGlow > 0.001 ? 1 + 0.055 * effectiveGlow * Math.sin(safeTime * 6.0 + safePhase) : 1.0;
  const finalScale = scale * pulseFactor * dormantScale;
  outScale.setScalar(finalScale);

  const needSlopeNormal = def.motion.alignToSlope || safeBagFull > 0.001 || safeDeflectP > 0;
  if (needSlopeNormal) {
    computeSlopeNormalInto(nx, ny, nz, _poseNormal);
    if (_poseNormal.y < -0.999) {
      _poseTiltQuat.set(1, 0, 0, 0);
    } else {
      _poseTiltQuat.setFromUnitVectors(_poseUp, _poseNormal);
    }
  }

  let bobY = 0;
  if (def.motion.alignToSlope) {
    _poseYawQuat.setFromAxisAngle(_poseYAxis, safePhase + safeDeflectSpin);
    _poseRestQuat.copy(_poseTiltQuat).multiply(_poseYawQuat);
    const sink = isHopping
      ? 0
      : PRESENT_VISUAL_METRICS[def.tier].slopeSinkM * scale * (1 - effectiveGlow);

    if (effectiveGlow <= 0.001 || isHopping) {
      outQuat.copy(_poseRestQuat);
      outPos.set(
        px - _poseNormal.x * sink,
        py - _poseNormal.y * sink,
        pz - _poseNormal.z * sink,
      );
      bobY = 0;
    } else {
      bobY = evaluatePresentHoverClearance(def, safePhase, safeTime, safeGlow, safeBagFull);
      _poseEuler.set(0, safePhase + safeSpinOffset + safeDeflectSpin, 0, 'YXZ');
      _poseGlowQuat.setFromEuler(_poseEuler);
      outQuat.slerpQuaternions(_poseRestQuat, _poseGlowQuat, effectiveGlow);
      outPos.set(
        px - _poseNormal.x * sink,
        py - _poseNormal.y * sink + bobY,
        pz - _poseNormal.z * sink,
      );
    }
  } else {
    bobY = isHopping
      ? 0
      : evaluatePresentHoverClearance(def, safePhase, safeTime, safeGlow, safeBagFull);
    const baseYaw =
      def.motion.spinSpeedRad === 0
        ? safePhase
        : safeTime * def.motion.spinSpeedRad + safePhase;
    const yaw = baseYaw + safeSpinOffset + safeDeflectSpin;

    _poseEuler.set(0, yaw, 0, 'YXZ');
    _poseGlowQuat.setFromEuler(_poseEuler);
    if (safeBagFull > 0.001) {
      _poseYawQuat.setFromAxisAngle(_poseYAxis, yaw);
      _poseRestQuat.copy(_poseTiltQuat).multiply(_poseYawQuat);
      outQuat.slerpQuaternions(_poseGlowQuat, _poseRestQuat, safeBagFull);
      const sink = isHopping ? 0 : 0.03 * scale * safeBagFull;
      outPos.set(
        px - _poseNormal.x * sink,
        py - _poseNormal.y * sink + bobY,
        pz - _poseNormal.z * sink,
      );
    } else {
      outQuat.copy(_poseGlowQuat);
      outPos.set(px, py + bobY, pz);
    }
  }

  if (isHopping) {
    _poseTumbleAxis.set(
      Number.isFinite(deflectAxisX) ? deflectAxisX : 0,
      0,
      Number.isFinite(deflectAxisZ) ? deflectAxisZ : 1,
    );
    const axisLenSq = _poseTumbleAxis.lengthSq();
    if (axisLenSq > 1e-6) {
      _poseTumbleAxis.multiplyScalar(1 / Math.sqrt(axisLenSq));
    } else {
      _poseTumbleAxis.set(0, 0, 1);
    }
    const tumbleAngle = Math.sin(safeDeflectP * Math.PI) * 0.72;
    _poseBaseQuat.copy(outQuat);
    _poseTumbleQuat.setFromAxisAngle(_poseTumbleAxis, tumbleAngle);
    outQuat.copy(_poseTumbleQuat).multiply(_poseBaseQuat);

    const comY = PRESENT_VISUAL_METRICS[def.tier].centerY * finalScale;
    _posePivotBase.set(0, comY, 0).applyQuaternion(_poseBaseQuat);
    _posePivotRot.set(0, comY, 0).applyQuaternion(outQuat);
    outPos.x += _posePivotBase.x - _posePivotRot.x;
    outPos.y += _posePivotBase.y - _posePivotRot.y;
    outPos.z += _posePivotBase.z - _posePivotRot.z;
  }

  return bobY;
}
