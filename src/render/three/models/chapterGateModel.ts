import * as THREE from 'three';
import { getGoalSignDef } from '../../../content/campaignLevels';
import { clamp } from '../../../core/math';
import { hashCoords2DU32 } from '../../../core/rng';
import type { GraphicsUtils } from '../graphicsUtils';
import type { LandmarkModelDef } from '../landmarkTypes';
import { computeSmoothNormals } from '../smoothNormals';
import { createTexturedToonMaterial, type SharedToonMaterials } from '../toonMaterials';
import {
  type AtlasTileRect,
  buildExtrudedPlaqueGeometry,
  buildMergedTexturedGeometry,
  buildTaperedPostGeometry,
  clamp01,
  createProceduralCanvasTexture,
  drawFolkStar,
  drawRoundedRectPath,
  drawTrackedTitleText,
  makeAtlasTile,
  makeHeadlessFallbackTexture,
  measureTrackedTitleWidth,
  mirrorNonIndexedGeometryX,
  SIGN_FONT_FAMILY,
  type TexturedGeometryPart,
  type TileMappingSpec,
} from './proceduralModelUtils';

export const CHAPTER_GATE_ATLAS_SIZE = 1024;
export const CHAPTER_GATE_ATLAS_PAD_PX = 12;
export const CHAPTER_GATE_SIGN_TEX_W = 1024;
export const CHAPTER_GATE_SIGN_TEX_H = 512;

export const CHAPTER_GATE_DEFAULT_HALF_SPAN = 10.0;
export const CHAPTER_GATE_MIN_HALF_SPAN = 6.2;
export const CHAPTER_GATE_MAX_HALF_SPAN = 13.2;
export const CHAPTER_GATE_BEAM_Y = 10.8;
export const CHAPTER_GATE_BEAM_HALF_H = 0.725;
export const CHAPTER_GATE_BEAM_HALF_D = 0.58;
export const CHAPTER_GATE_SIGN_BASE_W = 9.6;
export const CHAPTER_GATE_SIGN_TOTAL_H = 3.9;
export const CHAPTER_GATE_SIGN_Y_BOTTOM = -1.95;
export const CHAPTER_GATE_SIGN_DEPTH = 0.48;
export const CHAPTER_GATE_SIGN_Z_CENTER = 0.7;
export const CHAPTER_GATE_ROOF_BASE_W = 11.2;
export const CHAPTER_GATE_BRACE_INWARD_REACH = 2.25;
export const CHAPTER_GATE_ANIMAL_SLOT_Z = 0.18;
export const CHAPTER_GATE_ANIMAL_YAW_RAD = 0.24;

export const CHAPTER_GATE_ANIMALS = ['bear', 'owl', 'badger', 'fox'] as const;
export type ChapterGateAnimalId = (typeof CHAPTER_GATE_ANIMALS)[number];

export const CHAPTER_GATE_HEADERS = ['trussGable', 'mountainPediment', 'alpineHorn'] as const;
export type ChapterGateHeaderId = (typeof CHAPTER_GATE_HEADERS)[number];

export const CHAPTER_GATE_PEDIMENT_Y = 12.0;
export const CHAPTER_GATE_HORN_BEAM_Y = 10.8;
export const CHAPTER_GATE_HORN_ARCH_RISE = 2.0;
export const CHAPTER_GATE_HORN_CANOPY_Y = CHAPTER_GATE_HORN_BEAM_Y + CHAPTER_GATE_HORN_ARCH_RISE;
export const CHAPTER_GATE_PEDIMENT_SIGN_W = 9.4;
export const CHAPTER_GATE_PEDIMENT_SIGN_H = 2.82;
export const CHAPTER_GATE_PEDIMENT_SIGN_Y_BOTTOM = -3.36;
export const CHAPTER_GATE_HORN_SIGN_W = 8.9;
export const CHAPTER_GATE_HORN_SIGN_H = 2.68;
export const CHAPTER_GATE_HORN_SIGN_Y_TOP = -0.82;
export const CHAPTER_GATE_HORN_SIGN_ARCH_DROP = 0.44;

export interface ChapterGateAnimalPair {
  readonly left: ChapterGateAnimalId;
  readonly right: ChapterGateAnimalId;
}

export interface ChapterGateSignSpec {
  readonly signId: string;
  readonly label: string;
}

export function computeChapterCanopyScale(halfSpan: number): number {
  return clamp(halfSpan / 9.5, 0.8, 1.32);
}

/**
 * Resolves the uppercase signboard label for a chapter or goal choice gate ID.
 */
export function resolveChapterGateSignSpec(signId?: string | null): ChapterGateSignSpec {
  if (signId) {
    const def = getGoalSignDef(signId);
    if (def) {
      return {
        signId: def.id,
        label: def.label,
      };
    }
  }
  return {
    signId: 'default',
    label: 'Chapter',
  };
}

/**
 * Deterministically picks two distinct carved woodland animal supports (`left !== right`)
 * uniformly across all 12 ordered pairs (`4 × 3`) for a given gate segment.
 */
export function resolveChapterGateAnimals(
  segmentId: number,
  segmentSeed: number,
): ChapterGateAnimalPair {
  const h = hashCoords2DU32(segmentId, segmentSeed, 0x6c8e9cf5);
  const leftIdx = h % CHAPTER_GATE_ANIMALS.length;
  const offset = 1 + ((h >>> 2) % (CHAPTER_GATE_ANIMALS.length - 1));
  const rightIdx = (leftIdx + offset) % CHAPTER_GATE_ANIMALS.length;
  return {
    left: CHAPTER_GATE_ANIMALS[leftIdx]!,
    right: CHAPTER_GATE_ANIMALS[rightIdx]!,
  };
}

/**
 * Deterministically picks one of the 3 interchangeable horizontal bar/header designs
 * (`trussGable`, `mountainPediment`, `alpineHorn`) using an independent hash salt.
 */
export function resolveChapterGateHeader(
  segmentId: number,
  segmentSeed: number,
): ChapterGateHeaderId {
  const h = hashCoords2DU32(segmentId, segmentSeed, 0x3b9aca07);
  return CHAPTER_GATE_HEADERS[h % CHAPTER_GATE_HEADERS.length]!;
}

export type ChapterGateTileName =
  | 'beamWood'
  | 'stonePlinth'
  | 'logEnd'
  | 'carvedFascia'
  | 'trussWood'
  | 'pineBough'
  | 'snowCap'
  | 'snowDrift'
  | 'owlFeatherWood'
  | 'carvedWoodWarm'
  | 'carvedWoodLight'
  | 'carvedWoodDark'
  | 'ironMetal'
  | 'hornGold'
  | 'hollyBerry'
  | 'pinecone';

export const CHAPTER_GATE_ATLAS_TILES: Readonly<Record<ChapterGateTileName, AtlasTileRect>> = {
  // Row 0 (y: 0..256)
  beamWood: makeAtlasTile(0, 0, 512, 256, CHAPTER_GATE_ATLAS_SIZE, CHAPTER_GATE_ATLAS_PAD_PX),
  stonePlinth: makeAtlasTile(512, 0, 256, 256, CHAPTER_GATE_ATLAS_SIZE, CHAPTER_GATE_ATLAS_PAD_PX),
  logEnd: makeAtlasTile(768, 0, 256, 256, CHAPTER_GATE_ATLAS_SIZE, CHAPTER_GATE_ATLAS_PAD_PX),
  // Row 1 (y: 256..512)
  carvedFascia: makeAtlasTile(0, 256, 512, 256, CHAPTER_GATE_ATLAS_SIZE, CHAPTER_GATE_ATLAS_PAD_PX),
  trussWood: makeAtlasTile(512, 256, 256, 256, CHAPTER_GATE_ATLAS_SIZE, CHAPTER_GATE_ATLAS_PAD_PX),
  pineBough: makeAtlasTile(768, 256, 256, 256, CHAPTER_GATE_ATLAS_SIZE, CHAPTER_GATE_ATLAS_PAD_PX),
  // Row 2 (y: 512..768)
  snowCap: makeAtlasTile(0, 512, 512, 256, CHAPTER_GATE_ATLAS_SIZE, CHAPTER_GATE_ATLAS_PAD_PX),
  snowDrift: makeAtlasTile(512, 512, 256, 256, CHAPTER_GATE_ATLAS_SIZE, CHAPTER_GATE_ATLAS_PAD_PX),
  owlFeatherWood: makeAtlasTile(
    768,
    512,
    256,
    256,
    CHAPTER_GATE_ATLAS_SIZE,
    CHAPTER_GATE_ATLAS_PAD_PX,
  ),
  // Row 3 (y: 768..1024)
  carvedWoodWarm: makeAtlasTile(
    0,
    768,
    256,
    256,
    CHAPTER_GATE_ATLAS_SIZE,
    CHAPTER_GATE_ATLAS_PAD_PX,
  ),
  carvedWoodLight: makeAtlasTile(
    256,
    768,
    256,
    256,
    CHAPTER_GATE_ATLAS_SIZE,
    CHAPTER_GATE_ATLAS_PAD_PX,
  ),
  carvedWoodDark: makeAtlasTile(
    512,
    768,
    128,
    128,
    CHAPTER_GATE_ATLAS_SIZE,
    CHAPTER_GATE_ATLAS_PAD_PX,
  ),
  ironMetal: makeAtlasTile(640, 768, 128, 128, CHAPTER_GATE_ATLAS_SIZE, CHAPTER_GATE_ATLAS_PAD_PX),
  hornGold: makeAtlasTile(512, 896, 128, 128, CHAPTER_GATE_ATLAS_SIZE, CHAPTER_GATE_ATLAS_PAD_PX),
  hollyBerry: makeAtlasTile(640, 896, 128, 128, CHAPTER_GATE_ATLAS_SIZE, CHAPTER_GATE_ATLAS_PAD_PX),
  pinecone: makeAtlasTile(768, 768, 256, 256, CHAPTER_GATE_ATLAS_SIZE, CHAPTER_GATE_ATLAS_PAD_PX),
};

export type ChapterGateSignTileName = 'signFace' | 'woodBack';

function makeRectTile(
  px: number,
  py: number,
  pw: number,
  ph: number,
  texW: number,
  texH: number,
): AtlasTileRect {
  return {
    px,
    py,
    pw,
    ph,
    u0: px / texW,
    v0: 1 - (py + ph) / texH,
    u1: (px + pw) / texW,
    v1: 1 - py / texH,
  };
}

export const CHAPTER_GATE_SIGN_TILES: Readonly<Record<ChapterGateSignTileName, AtlasTileRect>> = {
  signFace: makeRectTile(16, 12, 992, 356, CHAPTER_GATE_SIGN_TEX_W, CHAPTER_GATE_SIGN_TEX_H),
  woodBack: makeRectTile(16, 400, 992, 96, CHAPTER_GATE_SIGN_TEX_W, CHAPTER_GATE_SIGN_TEX_H),
};

/**
 * Paints the complete 13-tile 1024x1024 hand-illustrated alpine chapter gate atlas.
 */
export function drawChapterGateAtlas(ctx: CanvasRenderingContext2D): void {
  const ink = '#241108';
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const drawClippedTile = (tile: AtlasTileRect, fn: () => void): void => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(tile.px, tile.py, tile.pw, tile.ph);
    ctx.clip();
    fn();
    ctx.restore();
  };

  // 1. beamWood (0, 0, 512, 256) - deep roasted walnut beam grain along U
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.beamWood, () => {
    const t = CHAPTER_GATE_ATLAS_TILES.beamWood;
    const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
    grad.addColorStop(0, '#4f2a13');
    grad.addColorStop(0.28, '#6e3d1c');
    grad.addColorStop(0.62, '#5a3116');
    grad.addColorStop(1, '#391d0c');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 256);

    ctx.strokeStyle = '#2d1508';
    ctx.lineWidth = 3;
    for (const [yOff, bow] of [
      [34, 6],
      [78, -5],
      [124, 7],
      [172, -6],
      [216, 5],
    ] as const) {
      const y = t.py + yOff;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.bezierCurveTo(160, y + bow, 352, y - bow, 512, y);
      ctx.stroke();
    }
    ctx.strokeStyle = '#865028';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.ellipse(210, 96, 26, 8, 0.04, 0, Math.PI * 2);
    ctx.ellipse(396, 184, 22, 7, -0.05, 0, Math.PI * 2);
    ctx.stroke();
  });

  // 2. stonePlinth (512, 0, 256, 256) - alpine cobblestone plinth masonry
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.stonePlinth, () => {
    const bx0 = 512;
    const by0 = 0;
    ctx.fillStyle = '#4e5259';
    ctx.fillRect(bx0, by0, 256, 256);

    const stones: ReadonlyArray<readonly [number, number, number, number, string]> = [
      [8, 8, 76, 54, '#8d9299'],
      [92, 8, 86, 52, '#757a82'],
      [186, 8, 62, 56, '#9a9ca0'],
      [8, 70, 62, 58, '#7c8087'],
      [78, 68, 92, 60, '#96989c'],
      [178, 72, 70, 56, '#6e737b'],
      [8, 136, 84, 54, '#92959a'],
      [100, 136, 70, 56, '#71767e'],
      [178, 136, 70, 54, '#8b8e94'],
      [8, 198, 66, 50, '#747980'],
      [82, 198, 88, 50, '#989a9e'],
      [178, 198, 70, 50, '#7e8288'],
    ];
    for (const [sx, sy, sw, sh, fill] of stones) {
      drawRoundedRectPath(ctx, bx0 + sx, by0 + sy, sw, sh, 12);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = '#33363c';
      ctx.lineWidth = 4;
      ctx.stroke();

      ctx.strokeStyle = 'rgba(235, 240, 245, 0.32)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(bx0 + sx + 12, by0 + sy + 10);
      ctx.lineTo(bx0 + sx + sw - 14, by0 + sy + 10);
      ctx.stroke();
    }
  });

  // 3. logEnd (768, 0, 256, 256) - spiral walnut end-grain
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.logEnd, () => {
    const bx0 = 768;
    const cx = bx0 + 128;
    const cy = 128;
    ctx.fillStyle = '#472510';
    ctx.fillRect(bx0, 0, 256, 256);

    ctx.fillStyle = '#8b5122';
    ctx.beginPath();
    ctx.arc(cx, cy, 114, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#ddb980';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(cx, cy, 98, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = '#5c3314';
    ctx.lineWidth = 4;
    ctx.beginPath();
    for (let i = 0; i <= 88; i++) {
      const f = i / 88;
      const a = f * Math.PI * 2 * 3.0;
      const r = 8 + f * 76;
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  });

  // 4. carvedFascia (0, 256, 512, 256) - single centered snowflake medallion (2:1 tile matches fascia segment)
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.carvedFascia, () => {
    const by0 = 256;
    const grad = ctx.createLinearGradient(0, by0, 0, by0 + 256);
    grad.addColorStop(0, '#5a3015');
    grad.addColorStop(0.5, '#76411e');
    grad.addColorStop(1, '#3f200d');
    ctx.fillStyle = grad;
    ctx.fillRect(0, by0, 512, 256);

    ctx.strokeStyle = '#291206';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(0, by0 + 22);
    ctx.lineTo(512, by0 + 22);
    ctx.moveTo(0, by0 + 234);
    ctx.lineTo(512, by0 + 234);
    ctx.stroke();

    ctx.strokeStyle = '#c8924d';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, by0 + 34);
    ctx.lineTo(512, by0 + 34);
    ctx.moveTo(0, by0 + 222);
    ctx.lineTo(512, by0 + 222);
    ctx.stroke();

    const cx = 256;
    const cy = by0 + 128;
    drawFolkStar(ctx, cx, cy, 78, 42, '#e5bc73');
    ctx.fillStyle = '#5a3015';
    ctx.beginPath();
    ctx.arc(cx, cy, 16, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f2d38e';
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#d9a655';
    ctx.beginPath();
    for (const sx of [76, 436] as const) {
      ctx.moveTo(sx + 8, cy - 42);
      ctx.arc(sx, cy - 42, 8, 0, Math.PI * 2);
      ctx.moveTo(sx + 8, cy + 42);
      ctx.arc(sx, cy + 42, 8, 0, Math.PI * 2);
    }
    ctx.fill();
  });

  // 5. trussWood (512, 256, 256, 256) - warm-dark walnut timber for trusses, spine & pedestals
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.trussWood, () => {
    const bx0 = 512;
    const by0 = 256;
    const grad = ctx.createLinearGradient(bx0, by0, bx0 + 256, by0);
    grad.addColorStop(0, '#5a3116');
    grad.addColorStop(0.32, '#7d4620');
    grad.addColorStop(0.7, '#643718');
    grad.addColorStop(1, '#3f200c');
    ctx.fillStyle = grad;
    ctx.fillRect(bx0, by0, 256, 256);

    ctx.strokeStyle = '#331808';
    ctx.lineWidth = 3;
    for (let x = 28; x < 240; x += 42) {
      ctx.beginPath();
      ctx.moveTo(bx0 + x, by0);
      ctx.bezierCurveTo(
        bx0 + x + 6,
        by0 + 88,
        bx0 + x - 6,
        by0 + 170,
        bx0 + x,
        by0 + 256,
      );
      ctx.stroke();
    }
  });

  // 6. pineBough (768, 256, 256, 256) - frosted evergreen spruce boughs
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.pineBough, () => {
    const bx0 = 768;
    const by0 = 256;
    const grad = ctx.createLinearGradient(bx0, by0, bx0, by0 + 256);
    grad.addColorStop(0, '#3e6e4b');
    grad.addColorStop(0.6, '#274f32');
    grad.addColorStop(1, '#18331f');
    ctx.fillStyle = grad;
    ctx.fillRect(bx0, by0, 256, 256);

    ctx.strokeStyle = '#132818';
    ctx.lineWidth = 4;
    for (let i = 1; i <= 7; i++) {
      const y = by0 + i * 32;
      ctx.beginPath();
      ctx.moveTo(bx0 + 128, by0 + 256);
      ctx.lineTo(bx0 + 18, y);
      ctx.moveTo(bx0 + 128, by0 + 256);
      ctx.lineTo(bx0 + 238, y);
      ctx.stroke();
    }

    ctx.strokeStyle = '#c5dbd6';
    ctx.lineWidth = 3.5;
    for (let i = 1; i <= 5; i++) {
      const y = by0 + i * 36;
      ctx.beginPath();
      ctx.moveTo(bx0 + 128, y + 26);
      ctx.lineTo(bx0 + 44, y - 6);
      ctx.moveTo(bx0 + 128, y + 26);
      ctx.lineTo(bx0 + 212, y - 6);
      ctx.stroke();
    }
  });

  // 7. snowCap (0, 512, 512, 256) - crisp cream roof snow with wavy cool drip edge
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.snowCap, () => {
    const by0 = 512;
    const grad = ctx.createLinearGradient(0, by0, 0, by0 + 256);
    grad.addColorStop(0, '#fdfaf3');
    grad.addColorStop(0.74, '#f6f2e8');
    grad.addColorStop(0.9, '#d5e3ed');
    grad.addColorStop(1, '#b8cad8');
    ctx.fillStyle = grad;
    ctx.fillRect(0, by0, 512, 256);

    ctx.fillStyle = '#ccdce8';
    ctx.beginPath();
    ctx.moveTo(0, by0 + 256);
    for (let i = 0; i <= 40; i++) {
      const f = i / 40;
      ctx.lineTo(f * 512, by0 + 228 + Math.sin(f * Math.PI * 8) * 9);
    }
    ctx.lineTo(512, by0 + 256);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = '#d7e4ee';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(72, by0 + 70);
    ctx.quadraticCurveTo(132, by0 + 58, 196, by0 + 74);
    ctx.moveTo(276, by0 + 54);
    ctx.quadraticCurveTo(348, by0 + 42, 412, by0 + 62);
    ctx.stroke();
  });

  // 8. snowDrift (512, 512, 256, 256) - cool alpine base snowbank shading
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.snowDrift, () => {
    const bx0 = 512;
    const by0 = 512;
    const rad = ctx.createRadialGradient(bx0 + 128, by0 + 112, 16, bx0 + 128, by0 + 128, 144);
    rad.addColorStop(0, '#fcf9f2');
    rad.addColorStop(0.66, '#eff2f5');
    rad.addColorStop(1, '#c0d2df');
    ctx.fillStyle = rad;
    ctx.fillRect(bx0, by0, 256, 256);
  });

  // 9. owlFeatherWood (768, 512, 256, 256) - scalloped carved wood plumage
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.owlFeatherWood, () => {
    const bx0 = 768;
    const by0 = 512;
    const grad = ctx.createLinearGradient(bx0, by0, bx0, by0 + 256);
    grad.addColorStop(0, '#c98846');
    grad.addColorStop(0.55, '#b06d2e');
    grad.addColorStop(1, '#8c511d');
    ctx.fillStyle = grad;
    ctx.fillRect(bx0, by0, 256, 256);

    ctx.strokeStyle = '#5a3010';
    ctx.lineWidth = 3.6;
    for (let r = 0; r < 6; r++) {
      const y = by0 + r * 44;
      const offset = r % 2 === 0 ? 0 : 28;
      for (let c = -1; c < 6; c++) {
        ctx.beginPath();
        ctx.arc(bx0 + c * 56 + offset, y, 28, 0.1 * Math.PI, 0.9 * Math.PI);
        ctx.stroke();
      }
    }
    ctx.strokeStyle = '#dfa868';
    ctx.lineWidth = 2.4;
    for (let r = 0; r < 6; r++) {
      const y = by0 + r * 44 - 5;
      const offset = r % 2 === 0 ? 0 : 28;
      for (let c = -1; c < 6; c++) {
        ctx.beginPath();
        ctx.arc(bx0 + c * 56 + offset, y, 20, 0.2 * Math.PI, 0.8 * Math.PI);
        ctx.stroke();
      }
    }
  });

  // 10. carvedWoodWarm (0, 768, 256, 256) - warm honey-cedar carved animal body wood
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.carvedWoodWarm, () => {
    const bx0 = 0;
    const by0 = 768;
    const grad = ctx.createLinearGradient(bx0, by0, bx0 + 256, by0);
    grad.addColorStop(0, '#9a581f');
    grad.addColorStop(0.32, '#d28a40');
    grad.addColorStop(0.64, '#c47c35');
    grad.addColorStop(1, '#8a4c19');
    ctx.fillStyle = grad;
    ctx.fillRect(bx0, by0, 256, 256);

    ctx.strokeStyle = '#6c3911';
    ctx.lineWidth = 2.8;
    for (let x = 24; x < 248; x += 38) {
      ctx.beginPath();
      ctx.moveTo(bx0 + x, by0);
      ctx.bezierCurveTo(
        bx0 + x + 7,
        by0 + 84,
        bx0 + x - 7,
        by0 + 172,
        bx0 + x,
        by0 + 256,
      );
      ctx.stroke();
    }
  });

  // 11. carvedWoodLight (256, 768, 256, 256) - pale birch carved muzzle / belly / tail tip wood
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.carvedWoodLight, () => {
    const bx0 = 256;
    const by0 = 768;
    const grad = ctx.createLinearGradient(bx0, by0, bx0 + 256, by0);
    grad.addColorStop(0, '#b9884c');
    grad.addColorStop(0.35, '#ecd0a0');
    grad.addColorStop(0.68, '#dfbe86');
    grad.addColorStop(1, '#b17f44');
    ctx.fillStyle = grad;
    ctx.fillRect(bx0, by0, 256, 256);

    ctx.strokeStyle = '#996a35';
    ctx.lineWidth = 2.2;
    for (let x = 32; x < 244; x += 48) {
      ctx.beginPath();
      ctx.moveTo(bx0 + x, by0);
      ctx.quadraticCurveTo(bx0 + x + 6, by0 + 128, bx0 + x - 2, by0 + 256);
      ctx.stroke();
    }
  });

  // 12. carvedWoodDark (512, 768, 128, 128) - deep roasted carved walnut accents
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.carvedWoodDark, () => {
    const bx0 = 512;
    const by0 = 768;
    const grad = ctx.createLinearGradient(bx0, by0, bx0 + 128, by0 + 128);
    grad.addColorStop(0, '#4f2a15');
    grad.addColorStop(0.5, '#34190a');
    grad.addColorStop(1, '#230f05');
    ctx.fillStyle = grad;
    ctx.fillRect(bx0, by0, 128, 128);
  });

  // 13. ironMetal (640, 768, 128, 128) - forged dark charcoal-blue iron straps & chains
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.ironMetal, () => {
    const bx0 = 640;
    const by0 = 768;
    const grad = ctx.createLinearGradient(bx0, by0, bx0 + 128, by0 + 128);
    grad.addColorStop(0, '#5a626c');
    grad.addColorStop(0.45, '#3c434b');
    grad.addColorStop(1, '#23282e');
    ctx.fillStyle = grad;
    ctx.fillRect(bx0, by0, 128, 128);

    ctx.strokeStyle = 'rgba(205, 218, 232, 0.34)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(bx0 + 14, by0 + 26);
    ctx.lineTo(bx0 + 114, by0 + 22);
    ctx.moveTo(bx0 + 16, by0 + 98);
    ctx.lineTo(bx0 + 112, by0 + 102);
    ctx.stroke();

    for (const ry of [38, 90] as const) {
      ctx.fillStyle = '#252a30';
      ctx.beginPath();
      ctx.arc(bx0 + 64, by0 + ry, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#8b95a1';
      ctx.beginPath();
      ctx.arc(bx0 + 62, by0 + ry - 2, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  });

  // 14. hornGold (512, 896, 128, 128) - warm burnished honey-gold brass/wood alpine horn & apex star
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.hornGold, () => {
    const bx0 = 512;
    const by0 = 896;
    const grad = ctx.createLinearGradient(bx0, by0, bx0 + 128, by0);
    grad.addColorStop(0, '#9e6722');
    grad.addColorStop(0.32, '#e8b95a');
    grad.addColorStop(0.58, '#f4d37e');
    grad.addColorStop(1, '#8c5617');
    ctx.fillStyle = grad;
    ctx.fillRect(bx0, by0, 128, 128);

    ctx.strokeStyle = '#6c3e0d';
    ctx.lineWidth = 2.6;
    for (let y = 20; y < 118; y += 22) {
      ctx.beginPath();
      ctx.moveTo(bx0, by0 + y);
      ctx.quadraticCurveTo(bx0 + 64, by0 + y + 5, bx0 + 128, by0 + y);
      ctx.stroke();
    }
  });

  // 15. hollyBerry (640, 896, 128, 128) - crimson alpine holly berry with glossy highlight
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.hollyBerry, () => {
    const bx0 = 640;
    const by0 = 896;
    const rad = ctx.createRadialGradient(bx0 + 50, by0 + 46, 8, bx0 + 64, by0 + 64, 74);
    rad.addColorStop(0, '#e84c45');
    rad.addColorStop(0.45, '#be2622');
    rad.addColorStop(1, '#6b0f0c');
    ctx.fillStyle = rad;
    ctx.fillRect(bx0, by0, 128, 128);

    ctx.fillStyle = 'rgba(255, 224, 212, 0.72)';
    ctx.beginPath();
    ctx.ellipse(bx0 + 48, by0 + 42, 16, 10, -0.5, 0, Math.PI * 2);
    ctx.fill();
  });

  // 16. pinecone (768, 768, 256, 256) - overlapping carved amber-brown pinecone scales
  drawClippedTile(CHAPTER_GATE_ATLAS_TILES.pinecone, () => {
    const bx0 = 768;
    const by0 = 768;
    ctx.fillStyle = '#47220d';
    ctx.fillRect(bx0, by0, 256, 256);

    for (let r = 0; r < 6; r++) {
      const y = by0 + 24 + r * 42;
      const offset = r % 2 === 0 ? 0 : 24;
      for (let c = -1; c < 6; c++) {
        const x = bx0 + c * 48 + offset + 24;
        ctx.fillStyle = '#8b4d1e';
        ctx.strokeStyle = '#291206';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(x - 22, y - 16);
        ctx.quadraticCurveTo(x, y + 26, x + 22, y - 16);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
  });

  ctx.restore();
}

/**
 * Star-convex ornate signboard UV contour matching Concept Images A & B:
 * concave notched corners, arched central crest for the mountain emblem, scalloped bottom belly.
 */
function sampleChapterSignContourUV(): readonly (readonly [number, number])[] {
  const pts: [number, number][] = [];
  const pushArc = (
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    a0: number,
    a1: number,
    steps: number,
  ): void => {
    for (let i = 0; i <= steps; i++) {
      const a = a0 + ((a1 - a0) * i) / steps;
      pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
    }
  };

  // Concave bottom-left corner (arc starts at (0.095, 0.14))
  pushArc(0.0, 0.14, 0.095, 0.06, 0, Math.PI * 0.5, 4);
  // Left edge upward
  pts.push([0.0, 0.25]);
  pts.push([0.0, 0.74]);
  // Concave top-left corner
  pushArc(0.0, 0.85, 0.095, 0.06, Math.PI * 1.5, Math.PI * 2, 4);
  // Left top shoulder -> central arched mountain crest
  pts.push([0.23, 0.85]);
  for (let i = 1; i <= 18; i++) {
    const t = i / 18;
    const u = 0.23 + t * 0.54;
    const arch = Math.pow(Math.sin(t * Math.PI), 1.35);
    pts.push([u, 0.85 + 0.15 * arch]);
  }
  // Right top shoulder -> concave top-right corner
  pushArc(1.0, 0.85, 0.095, 0.06, Math.PI, Math.PI * 1.5, 4);
  // Right edge downward
  pts.push([1.0, 0.74]);
  pts.push([1.0, 0.25]);
  // Concave bottom-right corner
  pushArc(1.0, 0.14, 0.095, 0.06, Math.PI * 0.5, Math.PI, 4);
  // Right bottom shoulder -> central scalloped belly downward
  pts.push([0.77, 0.14]);
  for (let i = 1; i <= 18; i++) {
    const t = i / 18;
    const u = 0.77 - t * 0.54;
    const belly = Math.pow(Math.sin(t * Math.PI), 1.35);
    pts.push([u, 0.14 - 0.14 * belly]);
  }

  // Reverse clockwise trace to CCW around (0.5, 0.5) so extruded front faces point +Z
  pts.reverse();
  return pts;
}

const CHAPTER_SIGN_CONTOUR_UV = sampleChapterSignContourUV();

/**
 * Star-convex CCW signboard UV contour for the carved mountain pediment header:
 * flat top rail (`v = 0.94`), concave notched corners, and scalloped downward belly (`v = 0.0`).
 */
function samplePedimentSignContourUV(): readonly (readonly [number, number])[] {
  const pts: [number, number][] = [];
  const pushArc = (
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    a0: number,
    a1: number,
    steps: number,
  ): void => {
    for (let i = 0; i <= steps; i++) {
      const a = a0 + ((a1 - a0) * i) / steps;
      pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
    }
  };

  pushArc(0.0, 0.16, 0.075, 0.08, 0, Math.PI * 0.5, 4);
  pts.push([0.0, 0.28]);
  pts.push([0.0, 0.80]);
  pushArc(0.0, 0.94, 0.075, 0.08, Math.PI * 1.5, Math.PI * 2, 4);
  pts.push([0.5, 0.94]);
  pushArc(1.0, 0.94, 0.075, 0.08, Math.PI, Math.PI * 1.5, 4);
  pts.push([1.0, 0.80]);
  pts.push([1.0, 0.28]);
  pushArc(1.0, 0.16, 0.075, 0.08, Math.PI * 0.5, Math.PI, 4);
  pts.push([0.76, 0.16]);
  for (let i = 1; i <= 18; i++) {
    const t = i / 18;
    const u = 0.76 - t * 0.52;
    const belly = Math.pow(Math.sin(t * Math.PI), 1.35);
    pts.push([u, 0.16 - 0.16 * belly]);
  }
  pts.reverse();
  return pts;
}

const PEDIMENT_SIGN_CONTOUR_UV = samplePedimentSignContourUV();

function drawSignCornerFlourishes(
  ctx: CanvasRenderingContext2D,
  tile: AtlasTileRect,
): void {
  const gold = '#e5bd72';
  ctx.save();
  ctx.strokeStyle = gold;
  ctx.fillStyle = gold;
  ctx.lineWidth = 3;

  for (const xDir of [-1, 1] as const) {
    for (const yDir of [-1, 1] as const) {
      const cx = tile.px + tile.pw * (xDir < 0 ? 0.085 : 0.915);
      const cy = tile.py + tile.ph * (yDir < 0 ? 0.22 : 0.78);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.quadraticCurveTo(cx - xDir * 24, cy + yDir * 2, cx - xDir * 30, cy - yDir * 16);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx - xDir * 34, cy - yDir * 18, 4.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawAlpineMountainCrest(
  ctx: CanvasRenderingContext2D,
  tile: AtlasTileRect,
): void {
  const cx = tile.px + tile.pw * 0.5;
  const baseY = tile.py + tile.ph * 0.205;
  const gold = '#ebc578';
  const darkGold = '#2a1206';

  ctx.save();
  // Flanking vine scrolls inside the top crest arch
  for (const dir of [-1, 1] as const) {
    ctx.strokeStyle = darkGold;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(cx + dir * 74, baseY - 12);
    ctx.bezierCurveTo(
      cx + dir * 114,
      baseY - 26,
      cx + dir * 144,
      baseY - 2,
      cx + dir * 176,
      baseY - 6,
    );
    ctx.stroke();

    ctx.strokeStyle = gold;
    ctx.lineWidth = 2.6;
    ctx.stroke();

    ctx.fillStyle = gold;
    ctx.beginPath();
    ctx.arc(cx + dir * 182, baseY - 5, 3.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // Carved golden 3-peak mountain emblem
  const drawPeak = (px: number, halfW: number, h: number, highlight: string): void => {
    ctx.fillStyle = highlight;
    ctx.strokeStyle = darkGold;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(px - halfW, baseY);
    ctx.lineTo(px, baseY - h);
    ctx.lineTo(px + halfW, baseY);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Right shadow facet
    ctx.fillStyle = '#a8742b';
    ctx.beginPath();
    ctx.moveTo(px, baseY - h);
    ctx.lineTo(px + halfW, baseY);
    ctx.lineTo(px + halfW * 0.12, baseY);
    ctx.closePath();
    ctx.fill();
  };

  drawPeak(cx - 32, 24, 30, '#d8aa54');
  drawPeak(cx + 32, 24, 30, '#d8aa54');
  drawPeak(cx, 34, 48, '#f5d78d');

  // Bottom horizontal crest underline
  ctx.strokeStyle = gold;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(cx - 64, baseY + 2);
  ctx.lineTo(cx + 64, baseY + 2);
  ctx.stroke();
  ctx.restore();
}

function drawBottomBellyScroll(
  ctx: CanvasRenderingContext2D,
  tile: AtlasTileRect,
): void {
  const cx = tile.px + tile.pw * 0.5;
  const cy = tile.py + tile.ph * 0.875;
  const gold = '#e5be70';
  const darkGold = '#2a1206';

  ctx.save();
  for (const dir of [-1, 1] as const) {
    ctx.strokeStyle = darkGold;
    ctx.lineWidth = 4.6;
    ctx.beginPath();
    ctx.moveTo(cx + dir * 16, cy);
    ctx.bezierCurveTo(
      cx + dir * 58,
      cy + 16,
      cx + dir * 94,
      cy - 12,
      cx + dir * 136,
      cy - 2,
    );
    ctx.stroke();

    ctx.strokeStyle = gold;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.fillStyle = gold;
    ctx.beginPath();
    ctx.arc(cx + dir * 141, cy - 2, 3.0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = gold;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 8);
  ctx.lineTo(cx + 8, cy);
  ctx.lineTo(cx, cy + 8);
  ctx.lineTo(cx - 8, cy);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/**
 * Paints the ornate 1024x512 walnut signboard Canvas2D sheet for any of the 3 header styles
 * (`trussGable`, `mountainPediment`, `alpineHorn`). Centered uppercase Outfit text, no badge icon.
 */
export function drawChapterGateSignSheet(
  ctx: CanvasRenderingContext2D,
  spec: ChapterGateSignSpec,
  headerId: ChapterGateHeaderId = 'trussGable',
): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Full bleed walnut base
  ctx.fillStyle = '#251005';
  ctx.fillRect(0, 0, CHAPTER_GATE_SIGN_TEX_W, CHAPTER_GATE_SIGN_TEX_H);

  // Back / edge strip (y: 384..512)
  {
    const t = CHAPTER_GATE_SIGN_TILES.woodBack;
    const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
    grad.addColorStop(0, '#44220c');
    grad.addColorStop(0.5, '#592d12');
    grad.addColorStop(1, '#311607');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 384, CHAPTER_GATE_SIGN_TEX_W, 128);

    ctx.strokeStyle = '#220e04';
    ctx.lineWidth = 3;
    for (let r = 1; r <= 3; r++) {
      const gy = t.py + (r / 4) * t.ph;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.bezierCurveTo(320, gy + (r % 2 === 0 ? 5 : -5), 700, gy - (r % 2 === 0 ? 5 : -5), 1024, gy);
      ctx.stroke();
    }
  }

  const paintTitle = (
    t: AtlasTileRect,
    maxContentW: number,
    initialFontPx: number,
    yFrac: number,
    gradStops: readonly [string, string, string],
    textScaleX = 1,
  ): void => {
    const cx = t.px + t.pw * 0.5;
    const displayText = spec.label.toUpperCase();
    let fontPx = initialFontPx;
    const minFontPx = 44;
    let textW = 0;
    while (fontPx >= minFontPx) {
      ctx.font = `800 ${fontPx}px ${SIGN_FONT_FAMILY}`;
      textW = measureTrackedTitleWidth(ctx, displayText, fontPx);
      if (textW * textScaleX <= maxContentW || fontPx <= minFontPx) {
        break;
      }
      fontPx = Math.max(minFontPx, fontPx - 2);
    }

    const startX = -textW * 0.5;
    const textY = t.py + t.ph * yFrac;
    ctx.save();
    ctx.translate(cx, textY);
    if (textScaleX !== 1) {
      ctx.scale(textScaleX, 1);
    }
    ctx.font = `800 ${fontPx}px ${SIGN_FONT_FAMILY}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    ctx.fillStyle = '#140602';
    drawTrackedTitleText(
      ctx,
      displayText,
      startX + fontPx * 0.032,
      fontPx * 0.068,
      fontPx,
      'fill',
    );
    ctx.strokeStyle = '#240e04';
    ctx.lineWidth = Math.max(2, Math.round(fontPx * 0.045));
    drawTrackedTitleText(ctx, displayText, startX, 0, fontPx, 'stroke');

    const textGrad = ctx.createLinearGradient(0, -fontPx * 0.45, 0, fontPx * 0.45);
    textGrad.addColorStop(0, gradStops[0]);
    textGrad.addColorStop(0.68, gradStops[1]);
    textGrad.addColorStop(1, gradStops[2]);
    ctx.fillStyle = textGrad;
    drawTrackedTitleText(ctx, displayText, startX, 0, fontPx, 'fill');
    ctx.restore();
  };

  const trace = (pts: readonly [number, number][]): void => {
    if (pts.length === 0) return;
    ctx.beginPath();
    ctx.moveTo(pts[0]![0], pts[0]![1]);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i]![0], pts[i]![1]);
    }
    ctx.closePath();
  };

  const computeInsetContour = (
    outerPts: readonly [number, number][],
    cx: number,
    cy: number,
    insetPx: number,
  ): [number, number][] =>
    outerPts.map(([px, py], i) => {
      const prev = outerPts[(i - 1 + outerPts.length) % outerPts.length]!;
      const next = outerPts[(i + 1) % outerPts.length]!;
      const tx = next[0] - prev[0];
      const ty = next[1] - prev[1];
      const len = Math.hypot(tx, ty) || 1;
      let nx = -ty / len;
      let ny = tx / len;
      if (nx * (cx - px) + ny * (cy - py) < 0) {
        nx = -nx;
        ny = -ny;
      }
      return [px + nx * insetPx, py + ny * insetPx];
    });

  const paintWoodPlankFill = (t: AtlasTileRect): void => {
    const woodGrad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
    woodGrad.addColorStop(0, '#44200c');
    woodGrad.addColorStop(0.32, '#5d2f14');
    woodGrad.addColorStop(0.7, '#4d250f');
    woodGrad.addColorStop(1, '#311507');
    ctx.fillStyle = woodGrad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    ctx.strokeStyle = 'rgba(20, 8, 2, 0.28)';
    ctx.lineWidth = 3;
    for (let r = 1; r <= 7; r++) {
      const gy = t.py + (r / 8) * t.ph;
      const bow = r % 2 === 0 ? 5 : -5;
      ctx.beginPath();
      ctx.moveTo(t.px, gy);
      ctx.bezierCurveTo(t.px + t.pw * 0.34, gy + bow, t.px + t.pw * 0.66, gy - bow, t.px + t.pw, gy);
      ctx.stroke();
    }
  };

  // Front plaque artwork (y: 0..384)
  {
    const t = CHAPTER_GATE_SIGN_TILES.signFace;
    const cx = t.px + t.pw * 0.5;
    const cy = t.py + t.ph * 0.5;

    if (headerId === 'alpineHorn') {
      // Full-bleed curved scroll ribbon banner (3D mesh bends straight text cleanly along arch)
      ctx.save();
      ctx.beginPath();
      ctx.rect(t.px, t.py, t.pw, t.ph);
      ctx.clip();

      paintWoodPlankFill(t);

      // Soft roll shadow near scroll end cylinders (u < 0.08, u > 0.92)
      const leftShade = ctx.createLinearGradient(t.px, 0, t.px + t.pw * 0.1, 0);
      leftShade.addColorStop(0, 'rgba(18, 7, 2, 0.65)');
      leftShade.addColorStop(1, 'rgba(18, 7, 2, 0)');
      ctx.fillStyle = leftShade;
      ctx.fillRect(t.px, t.py, t.pw * 0.1, t.ph);

      const rightShade = ctx.createLinearGradient(t.px + t.pw * 0.9, 0, t.px + t.pw, 0);
      rightShade.addColorStop(0, 'rgba(18, 7, 2, 0)');
      rightShade.addColorStop(1, 'rgba(18, 7, 2, 0.65)');
      ctx.fillStyle = rightShade;
      ctx.fillRect(t.px + t.pw * 0.9, t.py, t.pw * 0.1, t.ph);

      // Top/bottom dark carved bevel rails & double golden horizontal pinstripe border
      ctx.fillStyle = '#240f04';
      ctx.fillRect(t.px, t.py, t.pw, 24);
      ctx.fillRect(t.px, t.py + t.ph - 24, t.pw, 24);

      ctx.strokeStyle = '#e5bd72';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(t.px, t.py + 34);
      ctx.lineTo(t.px + t.pw, t.py + 34);
      ctx.moveTo(t.px, t.py + t.ph - 34);
      ctx.lineTo(t.px + t.pw, t.py + t.ph - 34);
      ctx.stroke();

      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(t.px, t.py + 44);
      ctx.lineTo(t.px + t.pw, t.py + 44);
      ctx.moveTo(t.px, t.py + t.ph - 44);
      ctx.lineTo(t.px + t.pw, t.py + t.ph - 44);
      ctx.stroke();

      // Subtle central swirl filigree tucked close to top & bottom pinstripes
      for (const fy of [t.py + 52, t.py + t.ph - 52] as const) {
        for (const dir of [-1, 1] as const) {
          ctx.strokeStyle = '#e5bd72';
          ctx.lineWidth = 2.6;
          ctx.beginPath();
          ctx.moveTo(cx + dir * 14, fy);
          ctx.bezierCurveTo(cx + dir * 56, fy - 5, cx + dir * 96, fy + 5, cx + dir * 134, fy);
          ctx.stroke();
        }
        ctx.fillStyle = '#f2d38e';
        ctx.beginPath();
        ctx.arc(cx, fy, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }

      const hornScaleX = t.pw / t.ph / (CHAPTER_GATE_HORN_SIGN_W / CHAPTER_GATE_HORN_SIGN_H);
      paintTitle(t, 872, 136, 0.5, ['#fff8e6', '#faecc2', '#f0d79c'], hornScaleX);
      ctx.restore();
    } else if (headerId === 'mountainPediment') {
      const outerPts: [number, number][] = PEDIMENT_SIGN_CONTOUR_UV.map(([u, v]) => [
        t.px + u * t.pw,
        t.py + (1 - v) * t.ph,
      ]);

      ctx.save();
      trace(outerPts);
      ctx.clip();

      paintWoodPlankFill(t);

      ctx.strokeStyle = '#240f04';
      ctx.lineWidth = 22;
      trace(outerPts);
      ctx.stroke();

      ctx.strokeStyle = '#b97838';
      ctx.lineWidth = 4;
      trace(outerPts);
      ctx.stroke();

      const innerPts = computeInsetContour(outerPts, cx, cy, 14);
      ctx.strokeStyle = '#e5bd72';
      ctx.lineWidth = 2.8;
      trace(innerPts);
      ctx.stroke();

      // Delicate repeating golden chevron/triangular folk trim along straight top & bottom rails
      ctx.strokeStyle = '#d9ad60';
      ctx.lineWidth = 2.4;
      const topY = t.py + (1 - 0.94) * t.ph + 26;
      ctx.beginPath();
      for (let x = t.px + 120; x <= t.px + t.pw - 136; x += 28) {
        ctx.moveTo(x, topY + 10);
        ctx.lineTo(x + 14, topY);
        ctx.lineTo(x + 28, topY + 10);
      }
      const botY = t.py + (1 - 0.16) * t.ph - 24;
      for (const [xStart, xEnd] of [
        [t.px + 120, t.px + t.pw * 0.27],
        [t.px + t.pw * 0.73, t.px + t.pw - 136],
      ] as const) {
        for (let x = xStart; x <= xEnd - 28; x += 28) {
          ctx.moveTo(x, botY - 10);
          ctx.lineTo(x + 14, botY);
          ctx.lineTo(x + 28, botY - 10);
        }
      }
      ctx.stroke();

      drawSignCornerFlourishes(ctx, t);
      drawBottomBellyScroll(ctx, t);
      const pedScaleX = t.pw / t.ph / (CHAPTER_GATE_PEDIMENT_SIGN_W / CHAPTER_GATE_PEDIMENT_SIGN_H);
      paintTitle(t, 860, 128, 0.46, ['#fff8e6', '#faecc2', '#f0d79c'], pedScaleX);
      ctx.restore();

      ctx.strokeStyle = '#1b0a02';
      ctx.lineWidth = 5;
      trace(outerPts);
      ctx.stroke();
    } else {
      // Existing 'trussGable' ornate arched-crest + golden mountain emblem plaque
      const outerPts: [number, number][] = CHAPTER_SIGN_CONTOUR_UV.map(([u, v]) => [
        t.px + u * t.pw,
        t.py + (1 - v) * t.ph,
      ]);

      ctx.save();
      trace(outerPts);
      ctx.clip();

      paintWoodPlankFill(t);

      // Carved border + thin gold double frame
      ctx.strokeStyle = '#240f04';
      ctx.lineWidth = 22;
      trace(outerPts);
      ctx.stroke();

      ctx.strokeStyle = '#b97838';
      ctx.lineWidth = 4;
      trace(outerPts);
      ctx.stroke();

      // Uniform normal-based inner inset trim (14 px) matching top crest & bottom belly
      const innerPts = computeInsetContour(outerPts, cx, cy, 14);
      ctx.strokeStyle = '#e5bd72';
      ctx.lineWidth = 2.8;
      trace(innerPts);
      ctx.stroke();

      drawSignCornerFlourishes(ctx, t);
      drawAlpineMountainCrest(ctx, t);
      drawBottomBellyScroll(ctx, t);

      paintTitle(t, 790, 94, 0.54, ['#ffffff', '#fffcf2', '#f4ebd4']);
      ctx.restore();

      ctx.strokeStyle = '#1b0a02';
      ctx.lineWidth = 5;
      trace(outerPts);
      ctx.stroke();
    }
  }

  ctx.restore();
}

/**
 * Builds a chamfered 8-point rectangular cross-section beam swept along X with outward CCW winding.
 */
function buildChamferedBeamGeometry(
  xMin: number,
  xMax: number,
  yCenter: number,
  halfH: number,
  halfD: number,
  chamfer: number,
): THREE.BufferGeometry {
  const c = Math.min(chamfer, halfH * 0.4, halfD * 0.4);
  const ring: ReadonlyArray<readonly [y: number, z: number, v: number]> = [
    [halfH, halfD - c, 0.78],
    [halfH - c, halfD, 0.62],
    [-halfH + c, halfD, 0.38],
    [-halfH, halfD - c, 0.22],
    [-halfH, -halfD + c, 0.22],
    [-halfH + c, -halfD, 0.38],
    [halfH - c, -halfD, 0.62],
    [halfH, -halfD + c, 0.78],
  ];
  const n = ring.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let side = 0; side <= 1; side++) {
    const x = side === 0 ? xMin : xMax;
    const u = side;
    for (let j = 0; j < n; j++) {
      const [ry, rz, rv] = ring[j]!;
      positions.push(x, yCenter + ry, rz);
      uvs.push(u, rv);
    }
  }
  for (let j = 0; j < n; j++) {
    const nj = (j + 1) % n;
    const a = j;
    const b = n + j;
    const d = nj;
    const cc = n + nj;
    indices.push(a, d, b, d, cc, b);
  }
  const pushCap = (rowStart: number, capX: number, flip: boolean): void => {
    const ci = positions.length / 3;
    positions.push(capX, yCenter, 0);
    uvs.push(0.5, 0.5);
    const rs = positions.length / 3;
    for (let j = 0; j < n; j++) {
      const p = (rowStart + j) * 3;
      positions.push(positions[p]!, positions[p + 1]!, positions[p + 2]!);
      uvs.push(uvs[(rowStart + j) * 2]!, uvs[(rowStart + j) * 2 + 1]!);
    }
    for (let j = 0; j < n; j++) {
      const nj = (j + 1) % n;
      if (flip) indices.push(ci, rs + j, rs + nj);
      else indices.push(ci, rs + nj, rs + j);
    }
  };
  pushCap(0, xMin, false);
  pushCap(n, xMax, true);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds one outer wing snow blanket (`uStart..uEnd` in `[-1, -0.62]` or `[0.62, 1]`).
 * Keeps the roof-sheltered center beam 100% free of snow fins and clears Goal Stage eaves
 * (`|u| = 0.723`, rafter bottom `~11.77 m`) cleanly.
 */
function buildBeamSnowWingGeometry(side: -1 | 1, halfLen: number): THREE.BufferGeometry {
  const xSlices = 14;
  const uStart = side < 0 ? -1.0 : 0.62;
  const uEnd = side < 0 ? -0.62 : 1.0;
  const profile: ReadonlyArray<readonly [z: number, yOff: number, v: number]> = [
    [0.62, 0.62, 0.04],
    [0.64, 0.78, 0.34],
    [0.48, 0.96, 0.68],
    [0.0, 1.04, 0.96],
    [-0.48, 0.96, 0.68],
    [-0.64, 0.78, 0.34],
    [-0.62, 0.62, 0.04],
    [-0.36, 0.56, 0.02],
    [0.36, 0.56, 0.02],
  ];
  const ringCount = profile.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= xSlices; i++) {
    const t = i / xSlices;
    const uSpan = uStart + t * (uEnd - uStart);
    const x = uSpan * halfLen;
    const absU = Math.abs(uSpan);
    const outerBlend = clamp01((absU - 0.62) / 0.22);
    const outerEase = outerBlend * outerBlend * (3 - 2 * outerBlend);
    const zScale = 0.72 + 0.28 * outerEase;
    const drip = 0.05 * Math.sin(uSpan * Math.PI * 6.0);

    for (let j = 0; j < ringCount; j++) {
      const [bz, byOff, bv] = profile[j]!;
      const yEase = 0.04 + 0.96 * outerEase;
      let y = CHAPTER_GATE_BEAM_Y + 0.70 + (byOff - 0.70) * yEase;
      if (j === 0 || j === 6) {
        y -= drip * outerEase;
      }
      positions.push(x, y, bz * zScale);
      uvs.push(t, bv);
    }
  }

  for (let i = 0; i < xSlices; i++) {
    const r0 = i * ringCount;
    const r1 = (i + 1) * ringCount;
    for (let j = 0; j < ringCount; j++) {
      const nj = (j + 1) % ringCount;
      indices.push(r0 + j, r1 + j, r0 + nj, r1 + j, r1 + nj, r0 + nj);
    }
  }
  const pushCap = (rowStart: number, capX: number, uCoord: number, flip: boolean): void => {
    const ci = positions.length / 3;
    const capY = rowStart === 0 && side > 0
      ? CHAPTER_GATE_BEAM_Y + 0.70
      : rowStart > 0 && side < 0
        ? CHAPTER_GATE_BEAM_Y + 0.70
        : CHAPTER_GATE_BEAM_Y + 0.82;
    positions.push(capX, capY, 0);
    uvs.push(uCoord, 0.45);
    const rs = positions.length / 3;
    for (let j = 0; j < ringCount; j++) {
      const p = (rowStart + j) * 3;
      positions.push(positions[p]!, positions[p + 1]!, positions[p + 2]!);
      uvs.push(uvs[(rowStart + j) * 2]!, uvs[(rowStart + j) * 2 + 1]!);
    }
    for (let j = 0; j < ringCount; j++) {
      const nj = (j + 1) % ringCount;
      if (flip) indices.push(ci, rs + nj, rs + j);
      else indices.push(ci, rs + j, rs + nj);
    }
  };
  pushCap(0, uStart * halfLen, 0, false);
  pushCap(xSlices * ringCount, uEnd * halfLen, 1, true);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildChapterBeamGeometry(): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<ChapterGateTileName>[] = [
    {
      geometry: buildChamferedBeamGeometry(
        -CHAPTER_GATE_DEFAULT_HALF_SPAN,
        CHAPTER_GATE_DEFAULT_HALF_SPAN,
        CHAPTER_GATE_BEAM_Y,
        CHAPTER_GATE_BEAM_HALF_H,
        CHAPTER_GATE_BEAM_HALF_D,
        0.14,
      ),
      tile: 'beamWood',
    },
    {
      geometry: buildBeamSnowWingGeometry(-1, CHAPTER_GATE_DEFAULT_HALF_SPAN),
      tile: 'snowCap',
    },
    {
      geometry: buildBeamSnowWingGeometry(1, CHAPTER_GATE_DEFAULT_HALF_SPAN),
      tile: 'snowCap',
    },
  ];
  return buildMergedTexturedGeometry(
    parts,
    CHAPTER_GATE_ATLAS_TILES,
    'ChapterGateBeamGeo',
    true,
  );
}

/**
 * Builds the shared structural vertical post support (grounded cobblestone plinth,
 * fluted wood drum pedestal, slim recessed back totem spine, and upper capital collar).
 * Header-specific overhang stubs and knee braces live in each header's `*CapGeo`.
 */
function buildChapterPostBaseGeometry(
  sideSign: -1 | 1,
  label: string,
): THREE.BufferGeometry {
  const inward = -sideSign;
  const parts: TexturedGeometryPart<ChapterGateTileName>[] = [];

  // 1. Grounded tapered cobblestone stone plinth (y = -1.8..2.55)
  parts.push({
    geometry: new THREE.CylinderGeometry(1.12, 1.48, 4.35, 8, 1),
    tile: 'stonePlinth',
    tx: 0,
    ty: 0.375,
    tz: 0,
    ry: Math.PI / 8,
  });

  // Low-poly protruding corner cobblestones (keeps outer reach <= 1.56 m)
  const stoneSpecs: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
    [-0.92, 0.72, 0.78, 0.42, 0.34, 0.38],
    [0.90, 0.88, 0.74, 0.44, 0.36, 0.34],
    [0.08, 1.15, 1.02, 0.50, 0.32, 0.32],
    [-0.88, 1.72, 0.62, 0.40, 0.30, 0.36],
    [0.86, 1.65, 0.66, 0.42, 0.32, 0.34],
    [0.02, 1.98, -0.96, 0.48, 0.34, 0.34],
    [sideSign * 1.12, 1.24, -0.18, 0.34, 0.36, 0.44],
  ];
  for (const [sx, sy, sz, w, h, d] of stoneSpecs) {
    parts.push({
      geometry: new THREE.BoxGeometry(w, h, d),
      tile: 'stonePlinth',
      tx: sx,
      ty: sy,
      tz: sz,
      ry: sx * 0.25,
    });
  }

  // Snow skirt collar hugging plinth foot (outer <= 2.10 m, inner <= 1.60 m)
  parts.push(
    {
      geometry: new THREE.SphereGeometry(1, 10, 6),
      tile: 'snowDrift',
      tx: sideSign * 0.62,
      ty: 0.14,
      tz: 0.12,
      sx: 1.42,
      sy: 0.52,
      sz: 1.22,
    },
    {
      geometry: new THREE.SphereGeometry(1, 9, 6),
      tile: 'snowDrift',
      tx: inward * 0.48,
      ty: 0.08,
      tz: 0.18,
      sx: 1.06,
      sy: 0.46,
      sz: 1.14,
    },
    {
      geometry: new THREE.SphereGeometry(1, 9, 6),
      tile: 'snowDrift',
      tx: 0,
      ty: 0.12,
      tz: -0.68,
      sx: 1.26,
      sy: 0.48,
      sz: 1.02,
    },
    // Thin top stone cap + snow ledge lip under wood pedestal
    {
      geometry: new THREE.CylinderGeometry(1.22, 1.18, 0.28, 10),
      tile: 'snowCap',
      tx: 0,
      ty: 2.52,
      tz: 0,
    },
  );

  // 2. Fluted carved wooden pedestal drum (y = 2.55..3.52)
  parts.push(
    {
      geometry: new THREE.CylinderGeometry(1.04, 1.08, 0.96, 12),
      tile: 'trussWood',
      tx: 0,
      ty: 3.02,
      tz: 0,
    },
    {
      geometry: new THREE.CylinderGeometry(1.13, 1.11, 0.2, 12),
      tile: 'beamWood',
      tx: 0,
      ty: 3.44,
      tz: 0,
    },
  );

  // 3. Slim recessed back totem pillar supporting the beam behind the animal (sky frames silhouette!)
  parts.push({
    geometry: buildTaperedPostGeometry(0.92, 0.56, 0.84, 0.52, 3.45, CHAPTER_GATE_BEAM_Y - 0.65),
    tile: 'trussWood',
    tx: 0,
    ty: 0,
    tz: -0.40,
  });

  // 4. Shared upper capital collar
  parts.push({
    geometry: new THREE.BoxGeometry(1.18, 0.34, 1.24),
    tile: 'beamWood',
    tx: 0,
    ty: CHAPTER_GATE_BEAM_Y - 0.84,
    tz: 0,
  });

  return buildMergedTexturedGeometry(parts, CHAPTER_GATE_ATLAS_TILES, label, true);
}

/**
 * Builds the `trussGable` header post cap: horizontal overhang stub, spiral log end cap,
 * outer snow bolster, and recessed single-curve arched knee brace (`tz = -0.40`).
 */
function buildTrussGableCapGeometry(
  sideSign: -1 | 1,
  label: string,
): THREE.BufferGeometry {
  const inward = -sideSign;
  const stubX0 = sideSign < 0 ? -1.85 : -0.55;
  const stubX1 = sideSign < 0 ? 0.55 : 1.85;
  const logCapGroupTiles: Readonly<
    Record<number, ChapterGateTileName | TileMappingSpec<ChapterGateTileName>>
  > = {
    0: { tile: 'beamWood', swapUV: true },
    1: 'logEnd',
    2: 'logEnd',
  };
  const braceCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(inward * 0.10, 8.88, 0),
    new THREE.Vector3(inward * 0.72, 9.48, 0),
    new THREE.Vector3(inward * 1.48, 10.02, 0),
    new THREE.Vector3(inward * CHAPTER_GATE_BRACE_INWARD_REACH, 10.30, 0),
  ]);
  const parts: TexturedGeometryPart<ChapterGateTileName>[] = [
    {
      geometry: buildChamferedBeamGeometry(
        stubX0,
        stubX1,
        CHAPTER_GATE_BEAM_Y,
        CHAPTER_GATE_BEAM_HALF_H,
        CHAPTER_GATE_BEAM_HALF_D,
        0.14,
      ),
      tile: 'beamWood',
    },
    {
      geometry: new THREE.CylinderGeometry(0.62, 0.62, 0.14, 10),
      tile: 'beamWood',
      groupTiles: logCapGroupTiles,
      tx: sideSign * 1.84,
      ty: CHAPTER_GATE_BEAM_Y,
      tz: 0,
      rz: sideSign < 0 ? Math.PI * 0.5 : -Math.PI * 0.5,
    },
    {
      geometry: new THREE.SphereGeometry(0.76, 10, 7),
      tile: 'snowCap',
      tx: sideSign * 0.92,
      ty: CHAPTER_GATE_BEAM_Y + 0.78,
      tz: 0,
      sx: 1.48,
      sy: 0.42,
      sz: 0.88,
    },
    {
      geometry: new THREE.TubeGeometry(braceCurve, 14, 0.22, 6, false),
      tile: 'trussWood',
      tz: -0.40,
      sz: 0.68,
    },
    {
      geometry: new THREE.SphereGeometry(0.215, 6, 5),
      tile: 'trussWood',
      tx: inward * 0.10,
      ty: 8.88,
      tz: -0.40,
      sz: 0.68,
    },
    {
      geometry: new THREE.SphereGeometry(0.215, 6, 5),
      tile: 'trussWood',
      tx: inward * CHAPTER_GATE_BRACE_INWARD_REACH,
      ty: 10.30,
      tz: -0.40,
      sz: 0.68,
    },
    {
      geometry: new THREE.BoxGeometry(0.48, 0.46, 0.34),
      tile: 'trussWood',
      tx: inward * 0.24,
      ty: 8.92,
      tz: -0.40,
    },
  ];
  return buildMergedTexturedGeometry(parts, CHAPTER_GATE_ATLAS_TILES, label, true);
}

function spherePart(
  r: number,
  wSeg: number,
  hSeg: number,
  tile: ChapterGateTileName,
  tx: number,
  ty: number,
  tz: number,
  sx = 1,
  sy = 1,
  sz = 1,
  rx = 0,
  ry = 0,
  rz = 0,
): TexturedGeometryPart<ChapterGateTileName> {
  return {
    geometry: new THREE.SphereGeometry(r, wSeg, hSeg),
    tile,
    tx,
    ty,
    tz,
    sx,
    sy,
    sz,
    rx,
    ry,
    rz,
  };
}

function cylPart(
  rTop: number,
  rBot: number,
  h: number,
  radSeg: number,
  tile: ChapterGateTileName,
  tx: number,
  ty: number,
  tz: number,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sz = 1,
): TexturedGeometryPart<ChapterGateTileName> {
  return {
    geometry: new THREE.CylinderGeometry(
      Math.max(0.025, rTop),
      Math.max(0.025, rBot),
      h,
      radSeg,
    ),
    tile,
    tx,
    ty,
    tz,
    rx,
    ry,
    rz,
    sx,
    sz,
  };
}

/**
 * Carved standing woodland Bear vertical support (y = 3.45..8.85 m, facing +Z).
 */
export function buildCarvedBearGeometry(): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<ChapterGateTileName>[] = [
    // Hind legs & planted paws
    cylPart(0.42, 0.36, 1.35, 8, 'carvedWoodWarm', -0.44, 4.18, 0.04),
    cylPart(0.42, 0.36, 1.35, 8, 'carvedWoodWarm', 0.44, 4.18, 0.04),
    spherePart(0.36, 8, 6, 'carvedWoodWarm', -0.44, 3.66, 0.28, 1.0, 0.56, 1.25),
    spherePart(0.36, 8, 6, 'carvedWoodWarm', 0.44, 3.66, 0.28, 1.0, 0.56, 1.25),
    spherePart(0.20, 6, 5, 'carvedWoodDark', -0.44, 3.58, 0.62, 1.25, 0.45, 0.65),
    spherePart(0.20, 6, 5, 'carvedWoodDark', 0.44, 3.58, 0.62, 1.25, 0.45, 0.65),
    // Plump barrel torso & pale belly patch
    spherePart(0.95, 10, 8, 'carvedWoodWarm', 0, 5.72, 0.0, 1.06, 1.48, 0.92),
    spherePart(0.68, 9, 7, 'carvedWoodLight', 0, 5.66, 0.48, 0.96, 1.42, 0.58),
    // Broad shoulders & folded arms/paws on chest
    spherePart(0.52, 8, 6, 'carvedWoodWarm', -0.82, 6.72, 0.08, 0.84, 0.96, 0.84),
    spherePart(0.52, 8, 6, 'carvedWoodWarm', 0.82, 6.72, 0.08, 0.84, 0.96, 0.84),
    cylPart(0.34, 0.28, 1.38, 8, 'carvedWoodWarm', -0.68, 6.20, 0.46, -0.48, 0, 0.38),
    cylPart(0.34, 0.28, 1.38, 8, 'carvedWoodWarm', 0.68, 6.20, 0.46, -0.48, 0, -0.38),
    spherePart(0.28, 7, 5, 'carvedWoodWarm', -0.38, 5.76, 0.84, 0.96, 0.72, 0.82),
    spherePart(0.28, 7, 5, 'carvedWoodWarm', 0.38, 5.76, 0.84, 0.96, 0.72, 0.82),
    spherePart(0.14, 6, 4, 'carvedWoodDark', -0.32, 5.66, 1.04, 1.2, 0.55, 0.6),
    spherePart(0.14, 6, 4, 'carvedWoodDark', 0.32, 5.66, 1.04, 1.2, 0.55, 0.6),
    // Thick neck & broad rounded head
    cylPart(0.56, 0.72, 0.75, 8, 'carvedWoodWarm', 0, 7.18, 0.06),
    spherePart(0.76, 10, 8, 'carvedWoodWarm', 0, 7.92, 0.14, 1.08, 0.96, 0.98),
    // Light snout muzzle, dark button nose, eyes & rounded cup ears
    spherePart(0.38, 8, 6, 'carvedWoodLight', 0, 7.72, 0.78, 1.08, 0.76, 0.96),
    spherePart(0.16, 6, 5, 'carvedWoodDark', 0, 7.86, 1.12, 1.18, 0.82, 0.8),
    spherePart(0.09, 6, 5, 'carvedWoodDark', -0.32, 8.12, 0.78),
    spherePart(0.09, 6, 5, 'carvedWoodDark', 0.32, 8.12, 0.78),
    spherePart(0.25, 7, 5, 'carvedWoodWarm', -0.58, 8.58, 0.08, 0.92, 0.95, 0.58, 0, 0, 0.25),
    spherePart(0.25, 7, 5, 'carvedWoodWarm', 0.58, 8.58, 0.08, 0.92, 0.95, 0.58, 0, 0, -0.25),
    spherePart(0.15, 6, 4, 'carvedWoodLight', -0.58, 8.56, 0.20, 0.85, 0.85, 0.45, 0, 0, 0.25),
    spherePart(0.15, 6, 4, 'carvedWoodLight', 0.58, 8.56, 0.20, 0.85, 0.85, 0.45, 0, 0, -0.25),
  ];
  return buildMergedTexturedGeometry(
    parts,
    CHAPTER_GATE_ATLAS_TILES,
    'ChapterGateAnimal_bear',
    true,
  );
}

/**
 * Carved perched great horned Owl vertical support (y = 3.45..9.0 m, facing +Z).
 */
export function buildCarvedOwlGeometry(): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<ChapterGateTileName>[] = [
    // Gripping dark talons on pedestal rim
    spherePart(0.24, 6, 5, 'carvedWoodDark', -0.34, 3.60, 0.42, 1.15, 0.55, 1.25),
    spherePart(0.24, 6, 5, 'carvedWoodDark', 0.34, 3.60, 0.42, 1.15, 0.55, 1.25),
    // Scalloped tail feather fan tucked behind pedestal
    cylPart(0.56, 0.38, 1.65, 8, 'owlFeatherWood', 0, 4.35, -0.32, 0.22, 0, 0, 1.25, 0.52),
    // Ovoid feathered body & pale breast
    spherePart(0.92, 10, 8, 'owlFeatherWood', 0, 5.65, 0.08, 1.08, 1.85, 0.92),
    spherePart(0.68, 9, 7, 'carvedWoodLight', 0, 5.58, 0.56, 0.94, 1.56, 0.52),
    // Layered folded wings wrapping sides
    spherePart(0.54, 8, 7, 'owlFeatherWood', -0.82, 5.68, 0.02, 0.56, 2.38, 1.26, 0, 0.14, 0.14),
    spherePart(0.54, 8, 7, 'owlFeatherWood', 0.82, 5.68, 0.02, 0.56, 2.38, 1.26, 0, -0.14, -0.14),
    // Broad rounded owl head
    spherePart(0.84, 10, 8, 'owlFeatherWood', 0, 7.68, 0.14, 1.10, 0.94, 0.94),
    // Twin light circular facial discs
    spherePart(0.38, 8, 6, 'carvedWoodLight', -0.36, 7.72, 0.72, 1.02, 0.98, 0.42),
    spherePart(0.38, 8, 6, 'carvedWoodLight', 0.36, 7.72, 0.72, 1.02, 0.98, 0.42),
    // Large dark eyes & hooked downward beak
    spherePart(0.16, 7, 5, 'carvedWoodDark', -0.36, 7.76, 0.88),
    spherePart(0.16, 7, 5, 'carvedWoodDark', 0.36, 7.76, 0.88),
    cylPart(0.15, 0.03, 0.46, 6, 'carvedWoodDark', 0, 7.44, 0.98, -1.25),
    // Prominent swept feathered ear tufts ("horns")
    cylPart(0.05, 0.24, 0.86, 6, 'owlFeatherWood', -0.66, 8.48, 0.16, -0.10, 0, 0.46),
    cylPart(0.05, 0.24, 0.86, 6, 'owlFeatherWood', 0.66, 8.48, 0.16, -0.10, 0, -0.46),
    cylPart(0.04, 0.14, 0.44, 6, 'carvedWoodDark', -0.82, 8.80, 0.12, -0.10, 0, 0.56),
    cylPart(0.04, 0.14, 0.44, 6, 'carvedWoodDark', 0.82, 8.80, 0.12, -0.10, 0, -0.56),
  ];
  return buildMergedTexturedGeometry(
    parts,
    CHAPTER_GATE_ATLAS_TILES,
    'ChapterGateAnimal_owl',
    true,
  );
}

/**
 * Carved stout woodland Badger vertical support (y = 3.45..8.75 m, facing +Z).
 */
export function buildCarvedBadgerGeometry(): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<ChapterGateTileName>[] = [
    // Sturdy dark-clawed feet & haunches
    cylPart(0.42, 0.34, 1.25, 8, 'trussWood', -0.44, 4.14, 0.04),
    cylPart(0.42, 0.34, 1.25, 8, 'trussWood', 0.44, 4.14, 0.04),
    spherePart(0.32, 7, 5, 'carvedWoodDark', -0.44, 3.64, 0.32, 1.05, 0.56, 1.3),
    spherePart(0.32, 7, 5, 'carvedWoodDark', 0.44, 3.64, 0.32, 1.05, 0.56, 1.3),
    // Stout barrel torso + bright light belly + warm flanks
    spherePart(0.92, 10, 8, 'carvedWoodWarm', 0, 5.66, 0.0, 1.08, 1.44, 0.94),
    spherePart(0.68, 9, 7, 'carvedWoodLight', 0, 5.62, 0.48, 0.92, 1.42, 0.56),
    // Thick forelegs tucked over chest/belly
    spherePart(0.48, 8, 6, 'trussWood', -0.82, 6.56, 0.12, 0.84, 0.92, 0.82),
    spherePart(0.48, 8, 6, 'trussWood', 0.82, 6.56, 0.12, 0.84, 0.92, 0.82),
    cylPart(0.32, 0.24, 1.32, 8, 'carvedWoodWarm', -0.66, 6.08, 0.46, -0.48, 0, 0.34),
    cylPart(0.32, 0.24, 1.32, 8, 'carvedWoodWarm', 0.66, 6.08, 0.46, -0.48, 0, -0.34),
    spherePart(0.24, 6, 5, 'carvedWoodDark', -0.36, 5.62, 0.86, 1.05, 0.68, 0.84),
    spherePart(0.24, 6, 5, 'carvedWoodDark', 0.36, 5.62, 0.86, 1.05, 0.68, 0.84),
    // Wide flatter head + pale cheeks & central forehead blaze
    cylPart(0.56, 0.70, 0.72, 8, 'carvedWoodWarm', 0, 7.08, 0.06),
    spherePart(0.76, 10, 8, 'carvedWoodLight', 0, 7.78, 0.16, 1.12, 0.88, 0.98),
    // Twin unmistakable dark badger eye-mask stripes flanking bright white central blaze
    spherePart(0.24, 7, 5, 'carvedWoodDark', -0.44, 7.98, 0.66, 0.82, 1.56, 0.56, 0.18, 0, 0.18),
    spherePart(0.24, 7, 5, 'carvedWoodDark', 0.44, 7.98, 0.66, 0.82, 1.56, 0.56, 0.18, 0, -0.18),
    spherePart(0.20, 7, 5, 'carvedWoodLight', 0, 8.06, 0.74, 0.78, 1.25, 0.48),
    // Tapered light snout + dark nose tip & carved eyes
    cylPart(0.18, 0.36, 0.72, 8, 'carvedWoodLight', 0, 7.56, 0.86, Math.PI * 0.46),
    spherePart(0.15, 6, 5, 'carvedWoodDark', 0, 7.60, 1.22, 1.08, 0.85, 0.82),
    spherePart(0.11, 6, 5, 'carvedWoodLight', -0.42, 7.94, 0.86, 1.0, 1.0, 0.65),
    spherePart(0.11, 6, 5, 'carvedWoodLight', 0.42, 7.94, 0.86, 1.0, 1.0, 0.65),
    spherePart(0.075, 6, 4, 'carvedWoodDark', -0.42, 7.94, 0.91),
    spherePart(0.075, 6, 4, 'carvedWoodDark', 0.42, 7.94, 0.91),
    spherePart(0.028, 5, 4, 'carvedWoodLight', -0.40, 7.97, 0.975),
    spherePart(0.028, 5, 4, 'carvedWoodLight', 0.44, 7.97, 0.975),
    // Low wide-set rounded badger ears
    spherePart(0.22, 7, 5, 'carvedWoodDark', -0.74, 8.34, 0.08, 0.88, 0.92, 0.56, 0, 0, 0.36),
    spherePart(0.22, 7, 5, 'carvedWoodDark', 0.74, 8.34, 0.08, 0.88, 0.92, 0.56, 0, 0, -0.36),
    spherePart(0.12, 6, 4, 'carvedWoodLight', -0.74, 8.32, 0.19, 0.78, 0.78, 0.42, 0, 0, 0.36),
    spherePart(0.12, 6, 4, 'carvedWoodLight', 0.74, 8.32, 0.19, 0.78, 0.78, 0.42, 0, 0, -0.36),
  ];
  return buildMergedTexturedGeometry(
    parts,
    CHAPTER_GATE_ATLAS_TILES,
    'ChapterGateAnimal_badger',
    true,
  );
}

/**
 * Carved upright alpine Fox vertical support (`foxRight`, tail curls outward to `+X`).
 * Use `mirrorNonIndexedGeometryX` to derive `foxLeft` with exact outward CCW winding.
 */
export function buildCarvedFoxGeometry(): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<ChapterGateTileName>[] = [
    // Seated haunches & slender paws
    spherePart(0.56, 8, 6, 'carvedWoodWarm', -0.28, 4.18, 0.08, 0.94, 1.18, 0.96),
    spherePart(0.56, 8, 6, 'carvedWoodWarm', 0.28, 4.18, 0.08, 0.94, 1.18, 0.96),
    spherePart(0.24, 6, 5, 'carvedWoodDark', -0.32, 3.60, 0.46, 0.92, 0.54, 1.28),
    spherePart(0.24, 6, 5, 'carvedWoodDark', 0.32, 3.60, 0.46, 0.92, 0.54, 1.28),
    // Sweeping bushy curled fox tail wrapping OUTWARD (+X) hugging lower pedestal
    spherePart(0.46, 8, 6, 'carvedWoodWarm', 0.72, 4.02, -0.24, 1.15, 0.92, 0.95, 0, 0.25, 0.42),
    spherePart(0.52, 8, 6, 'carvedWoodWarm', 1.16, 4.42, 0.16, 1.12, 1.06, 0.92, 0, 0.4, 0.24),
    spherePart(0.46, 8, 6, 'carvedWoodWarm', 1.12, 5.06, 0.52, 0.88, 1.16, 0.88, -0.2, 0.2, -0.36),
    spherePart(0.38, 7, 6, 'carvedWoodLight', 0.82, 5.56, 0.68, 0.76, 1.08, 0.76, -0.3, 0.1, -0.68),
    // Slim arched torso + fluffy light chest bib
    spherePart(0.72, 9, 8, 'carvedWoodWarm', 0, 5.75, 0.04, 0.92, 1.65, 0.88),
    spherePart(0.54, 8, 7, 'carvedWoodLight', 0, 6.08, 0.44, 0.88, 1.32, 0.52),
    // Raised slender forelegs held cleanly against chest
    cylPart(0.24, 0.18, 1.18, 7, 'carvedWoodWarm', -0.44, 6.14, 0.48, -0.54, 0, 0.24),
    cylPart(0.24, 0.18, 1.18, 7, 'carvedWoodWarm', 0.44, 6.14, 0.48, -0.54, 0, -0.24),
    spherePart(0.18, 6, 4, 'carvedWoodDark', -0.28, 5.82, 0.84, 0.9, 0.68, 0.85),
    spherePart(0.18, 6, 4, 'carvedWoodDark', 0.28, 5.82, 0.84, 0.9, 0.68, 0.85),
    // Sleek neck & wedge-shaped fox head + light cheek ruffs
    cylPart(0.42, 0.56, 0.72, 8, 'carvedWoodWarm', 0, 7.12, 0.08),
    spherePart(0.64, 9, 7, 'carvedWoodWarm', 0, 7.82, 0.16, 1.06, 0.88, 0.96),
    spherePart(0.40, 7, 5, 'carvedWoodLight', -0.46, 7.58, 0.36, 0.86, 0.66, 0.72, 0, 0.25, 0.2),
    spherePart(0.40, 7, 5, 'carvedWoodLight', 0.46, 7.58, 0.36, 0.86, 0.66, 0.72, 0, -0.25, -0.2),
    // Pointed narrow snout, dark nose tip & alert eyes
    cylPart(0.12, 0.34, 0.86, 7, 'carvedWoodLight', 0, 7.64, 0.86, Math.PI * 0.48),
    spherePart(0.12, 6, 5, 'carvedWoodDark', 0, 7.66, 1.28),
    spherePart(0.08, 6, 4, 'carvedWoodDark', -0.28, 7.98, 0.78),
    spherePart(0.08, 6, 4, 'carvedWoodDark', 0.28, 7.98, 0.78),
    // Tall prominent pointed triangular fox ears (warm base, light inner, dark tips)
    cylPart(0.05, 0.26, 0.96, 6, 'carvedWoodWarm', -0.44, 8.58, 0.10, -0.08, 0, 0.22),
    cylPart(0.05, 0.26, 0.96, 6, 'carvedWoodWarm', 0.44, 8.58, 0.10, -0.08, 0, -0.22),
    cylPart(0.03, 0.14, 0.66, 6, 'carvedWoodLight', -0.42, 8.54, 0.22, -0.08, 0, 0.22),
    cylPart(0.03, 0.14, 0.66, 6, 'carvedWoodLight', 0.42, 8.54, 0.22, -0.08, 0, -0.22),
    cylPart(0.03, 0.10, 0.34, 6, 'carvedWoodDark', -0.52, 8.96, 0.08, -0.08, 0, 0.22),
    cylPart(0.03, 0.10, 0.34, 6, 'carvedWoodDark', 0.52, 8.96, 0.08, -0.08, 0, -0.22),
  ];
  return buildMergedTexturedGeometry(
    parts,
    CHAPTER_GATE_ATLAS_TILES,
    'ChapterGateAnimal_foxRight',
    true,
  );
}

/**
 * Builds the pitched alpine gable truss roof (6 sky-through windows above local y = +1.35 m),
 * snowflake-carved front fascia boards, overhanging wavy snow roof cap, and corner frosted
 * pine boughs with carved pinecones framing the ornate signboard.
 */
function buildChapterCanopyGeometry(): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<ChapterGateTileName>[] = [];
  const halfRoofW = CHAPTER_GATE_ROOF_BASE_W * 0.5;
  const eaveY = 1.48;
  const apexY = 4.46;
  const slopeAngle = Math.atan2(apexY - eaveY, halfRoofW);
  const slopeLen = Math.hypot(halfRoofW, apexY - eaveY);

  // 1. Curved lower arched tie-beam embedded into angled rafters at (±4.45, 1.88, 0.05)
  const tieCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-4.45, 1.88, 0.05),
    new THREE.Vector3(-2.3, 1.98, 0.05),
    new THREE.Vector3(0, 2.06, 0.05),
    new THREE.Vector3(2.3, 1.98, 0.05),
    new THREE.Vector3(4.45, 1.88, 0.05),
  ]);
  parts.push(
    {
      geometry: new THREE.TubeGeometry(tieCurve, 18, 0.20, 6, false),
      tile: 'trussWood',
      sz: 1.8,
    },
    {
      geometry: new THREE.SphereGeometry(0.195, 6, 5),
      tile: 'trussWood',
      tx: -4.45,
      ty: 1.88,
      tz: 0.05,
      sz: 1.8,
    },
    {
      geometry: new THREE.SphereGeometry(0.195, 6, 5),
      tile: 'trussWood',
      tx: 4.45,
      ty: 1.88,
      tz: 0.05,
      sz: 1.8,
    },
  );

  // 2. Central king post + 2 struts per slope -> 6 crisp sky-through truss bays
  parts.push({
    geometry: new THREE.BoxGeometry(0.36, apexY - 1.98, 0.44),
    tile: 'trussWood',
    tx: 0,
    ty: 1.98 + (apexY - 1.98) * 0.5,
    tz: 0.05,
  });
  const fasciaGroupTiles: Readonly<Record<number, ChapterGateTileName>> = {
    0: 'trussWood',
    1: 'trussWood',
    2: 'trussWood',
    3: 'trussWood',
    4: 'carvedFascia',
    5: 'carvedFascia',
  };
  const fasciaSegments = 6;
  const totalFasciaLen = slopeLen + 0.55;
  const fasciaSegW = totalFasciaLen / fasciaSegments;

  for (const side of [-1, 1] as const) {
    for (const [sx, sBotY, sTopY] of [
      [1.45, 1.88, 3.60],
      [2.85, 1.80, 2.94],
    ] as const) {
      const h = sTopY - sBotY;
      parts.push({
        geometry: new THREE.BoxGeometry(0.28, h, 0.36),
        tile: 'trussWood',
        tx: side * sx,
        ty: sBotY + h * 0.5,
        tz: 0.05,
        rz: side * -0.14,
      });
    }

    // Angled main structural rafter beam (z in [-0.58, +0.54])
    const midX = side * halfRoofW * 0.5;
    const midY = (eaveY + apexY) * 0.5 - 0.06;
    const rz = side * -slopeAngle;
    parts.push({
      geometry: new THREE.BoxGeometry(slopeLen + 0.35, 0.42, 1.12),
      tile: 'trussWood',
      tx: midX,
      ty: midY,
      tz: -0.02,
      rz,
    });

    // 6-segment snowflake-carved front fascia (each segment ~2.05:1 matching 2:1 tile, tz overlaps rafter)
    const cosR = Math.cos(rz);
    const sinR = Math.sin(rz);
    for (let segIdx = 0; segIdx < fasciaSegments; segIdx++) {
      const u = (segIdx - (fasciaSegments - 1) * 0.5) * fasciaSegW;
      parts.push({
        geometry: new THREE.BoxGeometry(fasciaSegW + 0.004, 0.56, 0.34),
        tile: 'carvedFascia',
        groupTiles: fasciaGroupTiles,
        tx: midX + side * 0.06 + u * cosR,
        ty: midY + 0.04 + u * sinR,
        tz: 0.68,
        rz,
      });
    }

    // Thick overhanging snow roof slab
    parts.push({
      geometry: new THREE.BoxGeometry(slopeLen + 0.78, 0.52, 1.98),
      tile: 'snowCap',
      tx: midX + side * 0.10,
      ty: midY + 0.42,
      tz: 0.18,
      rz: side * -slopeAngle,
    });

    // Rounded snow eave bolster lip
    parts.push({
      geometry: new THREE.SphereGeometry(0.42, 8, 6),
      tile: 'snowCap',
      tx: side * (halfRoofW + 0.22),
      ty: eaveY + 0.28,
      tz: 0.18,
      sx: 1.15,
      sy: 0.72,
      sz: 2.32,
    });
  }

  // Rounded snow crest ridge bolster crowning the gable apex
  parts.push({
    geometry: new THREE.CylinderGeometry(0.44, 0.44, 2.04, 10),
    tile: 'snowCap',
    tx: 0,
    ty: apexY + 0.36,
    tz: 0.18,
    rx: Math.PI * 0.5,
  });

  // 3. Frosted evergreen pine boughs & carved pinecones tucked at both upper signboard corners
  // Strictly clear of centered text band (|x| >= 3.25) and seated firmly into plaque front (z = 0.94)
  for (const side of [-1, 1] as const) {
    // Hanging carved pinecones at eave-signboard junction
    parts.push(
      spherePart(0.24, 7, 6, 'pinecone', side * 4.42, 1.24, 1.00, 0.85, 1.38, 0.85, 0, 0, side * 0.28),
      spherePart(0.18, 6, 5, 'pinecone', side * 4.08, 1.02, 1.02, 0.82, 1.26, 0.82, 0, 0, side * -0.18),
    );
    // Fanned frosted spruce sprigs (ry = Math.PI exposes u=0.5 central spine to +Z;
    // with YXZ Euler and ry = Math.PI, rx = +0.06 leans tips toward plaque -Z and rz = -side*tilt points inward)
    const sprigs: ReadonlyArray<readonly [number, number, number, number, number]> = [
      [3.92, 1.32, 0.96, 1.12, 1.18],
      [4.12, 1.48, 0.975, 0.96, 0.86],
      [3.68, 1.12, 0.965, 0.84, 1.38],
      [4.32, 1.28, 0.96, 0.78, 0.52],
    ];
    for (const [sx, sy, sz, len, tilt] of sprigs) {
      parts.push(
        cylPart(
          0.03,
          0.18,
          len,
          5,
          'pineBough',
          side * sx,
          sy,
          sz,
          0.06,
          Math.PI,
          side * -tilt,
          1.1,
          0.48,
        ),
      );
    }
  }

  return buildMergedTexturedGeometry(
    parts,
    CHAPTER_GATE_ATLAS_TILES,
    'ChapterGateCanopyGeo',
    true,
  );
}

/**
 * Builds a closed triangular pediment backing prism with strictly outward CCW winding.
 */
function buildTriangularPedimentPrism(
  halfW: number,
  yBase: number,
  yApex: number,
  zBack: number,
  zFront: number,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const pushTri = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    c: readonly [number, number, number],
    ua: readonly [number, number],
    ub: readonly [number, number],
    uc: readonly [number, number],
  ): void => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    uvs.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
  };
  const pushQuad = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    c: readonly [number, number, number],
    d: readonly [number, number, number],
  ): void => {
    pushTri(a, b, c, [0, 0], [1, 0], [1, 1]);
    pushTri(a, c, d, [0, 0], [1, 1], [0, 1]);
  };

  const L: [number, number, number] = [-halfW, yBase, zFront];
  const R: [number, number, number] = [halfW, yBase, zFront];
  const T: [number, number, number] = [0, yApex, zFront];
  const Lb: [number, number, number] = [-halfW, yBase, zBack];
  const Rb: [number, number, number] = [halfW, yBase, zBack];
  const Tb: [number, number, number] = [0, yApex, zBack];

  // Front (+Z) & Back (-Z)
  pushTri(L, R, T, [0, 0], [1, 0], [0.5, 1]);
  pushTri(Lb, Tb, Rb, [0, 0], [0.5, 1], [1, 0]);
  // Bottom (-Y), Right slope (+X,+Y), Left slope (-X,+Y)
  pushQuad(Lb, Rb, R, L);
  pushQuad(R, Rb, Tb, T);
  pushQuad(T, Tb, Lb, L);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds the `mountainPediment` structural beam, backing gable triangle, and continuous pitched
 * snow roof spanning the full gate width (local origin y = 0 corresponds to world y = 12.00 m).
 */
function buildMountainPedimentBeamGeometry(): THREE.BufferGeometry {
  const halfRoofW = 11.6;
  const eaveY = -0.40;
  const apexY = 3.60;
  const slopeAngle = Math.atan2(apexY - eaveY, halfRoofW);
  const slopeLen = Math.hypot(halfRoofW, apexY - eaveY);

  const parts: TexturedGeometryPart<ChapterGateTileName>[] = [
    {
      geometry: buildChamferedBeamGeometry(-10.2, 10.2, 0, 0.38, 0.54, 0.10),
      tile: 'beamWood',
    },
    {
      geometry: buildTriangularPedimentPrism(9.6, 0.30, 3.38, -0.36, 0.08),
      tile: 'carvedWoodDark',
    },
    // Apex miter cap & snow ridge bolster
    {
      geometry: new THREE.BoxGeometry(0.92, 0.64, 1.28),
      tile: 'beamWood',
      tx: 0,
      ty: 3.54,
      tz: 0.04,
    },
    {
      geometry: new THREE.CylinderGeometry(0.42, 0.42, 1.82, 10),
      tile: 'snowCap',
      tx: 0,
      ty: 3.96,
      tz: 0.14,
      rx: Math.PI * 0.5,
    },
  ];

  for (const side of [-1, 1] as const) {
    const midX = side * halfRoofW * 0.5;
    const midY = (eaveY + apexY) * 0.5;
    const rz = side * -slopeAngle;
    parts.push(
      {
        geometry: new THREE.BoxGeometry(slopeLen + 0.20, 0.56, 1.24),
        tile: 'beamWood',
        tx: midX,
        ty: midY,
        tz: 0.04,
        rz,
      },
      {
        geometry: new THREE.BoxGeometry(slopeLen + 0.30, 0.26, 0.28),
        tile: 'trussWood',
        tx: midX,
        ty: midY - 0.02,
        tz: 0.68,
        rz,
      },
      {
        geometry: new THREE.BoxGeometry(slopeLen + 0.58, 0.46, 1.76),
        tile: 'snowCap',
        tx: midX + side * 0.08,
        ty: midY + 0.44,
        tz: 0.14,
        rz,
      },
      {
        geometry: new THREE.SphereGeometry(0.42, 8, 6),
        tile: 'snowCap',
        tx: side * 11.72,
        ty: -0.05,
        tz: 0.14,
        sx: 1.15,
        sy: 0.68,
        sz: 2.05,
      },
    );
  }

  return buildMergedTexturedGeometry(
    parts,
    CHAPTER_GATE_ATLAS_TILES,
    'ChapterGatePedimentBeamGeo',
    true,
  );
}

/**
 * Builds the `mountainPediment` relief sculpture (carved alpine mountain peaks, flanking pines,
 * golden sunburst star, frosted corner boughs/pinecones, and forged iron hanging rings).
 */
function buildMountainPedimentCanopyGeometry(): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<ChapterGateTileName>[] = [];

  // Carved 3D mountain peaks sitting proud of dark gable backing (z = 0.08..0.42)
  const addPeak = (
    cx: number,
    baseY: number,
    baseR: number,
    height: number,
    zCenter: number,
    sx: number,
    sz: number,
    snowHFrac: number,
  ): void => {
    parts.push({
      geometry: new THREE.CylinderGeometry(0.04, baseR, height, 4),
      tile: 'carvedWoodWarm',
      tx: cx,
      ty: baseY + height * 0.5,
      tz: zCenter,
      ry: Math.PI * 0.25,
      sx,
      sz,
    });
    if (snowHFrac > 0) {
      const sh = height * snowHFrac;
      parts.push({
        geometry: new THREE.CylinderGeometry(0.03, baseR * snowHFrac * 1.04, sh, 4),
        tile: 'snowCap',
        tx: cx,
        ty: baseY + height - sh * 0.5 + 0.02,
        tz: zCenter + 0.05,
        ry: Math.PI * 0.25,
        sx,
        sz,
      });
    }
  };

  // Outer foothills -> secondary peaks -> hero central alpine peak
  addPeak(-3.05, 0.32, 0.96, 0.88, 0.16, 1.35, 0.26, 0);
  addPeak(3.05, 0.32, 0.96, 0.88, 0.16, 1.35, 0.26, 0);
  addPeak(-1.72, 0.32, 1.18, 1.42, 0.22, 1.26, 0.28, 0.36);
  addPeak(1.72, 0.32, 1.18, 1.42, 0.22, 1.26, 0.28, 0.36);
  addPeak(0, 0.32, 1.56, 1.90, 0.28, 1.28, 0.32, 0.38);

  // Flanking carved miniature pine trees inside pediment relief
  for (const side of [-1, 1] as const) {
    for (const [px, scale, tile] of [
      [3.35, 0.90, 'carvedWoodWarm'],
      [3.95, 0.78, 'carvedWoodLight'],
      [4.45, 0.66, 'carvedWoodWarm'],
    ] as const) {
      parts.push(
        cylPart(0.03, 0.32 * scale, 0.56 * scale, 4, tile, side * px, 0.32 + 0.28 * scale, 0.26, 0, Math.PI * 0.25, 0, 1.0, 0.42),
        cylPart(0.02, 0.24 * scale, 0.48 * scale, 4, tile, side * px, 0.32 + 0.62 * scale, 0.28, 0, Math.PI * 0.25, 0, 1.0, 0.42),
      );
    }

    // Soft snow drift pillows hugging tie-beam shelf
    parts.push(
      spherePart(0.46, 8, 5, 'snowCap', side * 1.4, 0.40, 0.38, 2.1, 0.36, 0.72),
      spherePart(0.42, 8, 5, 'snowCap', side * 3.5, 0.38, 0.36, 1.9, 0.32, 0.68),
    );
  }

  // Carved 8-pointed golden sunburst star tucked cleanly below roof apex (max y <= 3.24 < rafter underside 3.32)
  const starY = 2.86;
  parts.push(
    {
      geometry: new THREE.CylinderGeometry(0.18, 0.20, 0.14, 10),
      tile: 'hornGold',
      tx: 0,
      ty: starY,
      tz: 0.16,
      rx: Math.PI * 0.5,
    },
    spherePart(0.14, 7, 5, 'carvedWoodLight', 0, starY, 0.22, 1.0, 1.0, 0.60),
  );
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const len = i % 2 === 0 ? 0.28 : 0.21;
    const rMid = 0.10 + len * 0.5;
    parts.push({
      geometry: new THREE.CylinderGeometry(0.015, 0.075, len, 4),
      tile: 'hornGold',
      tx: Math.cos(a) * rMid,
      ty: starY + Math.sin(a) * rMid,
      tz: 0.17,
      rz: a - Math.PI * 0.5,
      sz: 0.58,
    });
  }

  // Corner frosted pine boughs & carved pinecones embedded cleanly into tie-beam front (z = 0.54)
  for (const side of [-1, 1] as const) {
    parts.push(
      spherePart(0.24, 7, 6, 'pinecone', side * 5.25, -0.02, 0.62, 0.85, 1.38, 0.85, 0, 0, side * 0.24),
      spherePart(0.19, 6, 5, 'pinecone', side * 4.88, -0.14, 0.64, 0.82, 1.24, 0.82, 0, 0, side * -0.18),
    );
    const sprigs: ReadonlyArray<readonly [number, number, number, number, number]> = [
      [5.05, 0.24, 0.58, 1.12, 1.16],
      [5.35, 0.36, 0.59, 0.94, 0.88],
      [4.75, 0.08, 0.58, 0.88, 1.38],
      [5.58, 0.16, 0.57, 0.82, 0.56],
    ];
    for (const [sx, sy, sz, len, tilt] of sprigs) {
      parts.push(
        cylPart(0.03, 0.18, len, 5, 'pineBough', side * sx, sy, sz, 0.06, Math.PI, side * -tilt, 1.1, 0.48),
      );
    }

    // Forged-iron hanging ring assemblies bridging tie-beam (-0.38) to plaque top (-0.54)
    parts.push(
      {
        geometry: new THREE.BoxGeometry(0.32, 0.16, 0.44),
        tile: 'ironMetal',
        tx: side * 3.15,
        ty: -0.36,
        tz: 0.16,
      },
      {
        geometry: new THREE.TorusGeometry(0.11, 0.04, 6, 10),
        tile: 'ironMetal',
        tx: side * 3.15,
        ty: -0.46,
        tz: 0.16,
      },
      {
        geometry: new THREE.BoxGeometry(0.24, 0.16, 0.30),
        tile: 'ironMetal',
        tx: side * 3.15,
        ty: -0.56,
        tz: 0.16,
      },
    );
  }

  return buildMergedTexturedGeometry(
    parts,
    CHAPTER_GATE_ATLAS_TILES,
    'ChapterGatePedimentCanopyGeo',
    true,
  );
}

/**
 * Builds the `mountainPediment` post capital riser and recessed spine knee brace (`tz = -0.40`).
 */
function buildMountainPedimentCapGeometry(
  sideSign: -1 | 1,
  label: string,
): THREE.BufferGeometry {
  const inward = -sideSign;
  const braceCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(inward * 0.10, 8.88, 0),
    new THREE.Vector3(inward * 0.72, 9.95, 0),
    new THREE.Vector3(inward * 1.48, 10.95, 0),
    new THREE.Vector3(inward * CHAPTER_GATE_BRACE_INWARD_REACH, 11.72, 0),
  ]);
  const parts: TexturedGeometryPart<ChapterGateTileName>[] = [
    {
      geometry: new THREE.BoxGeometry(1.06, 2.04, 1.06),
      tile: 'beamWood',
      tx: 0,
      ty: 11.00,
      tz: 0,
    },
    {
      geometry: new THREE.TubeGeometry(braceCurve, 14, 0.22, 6, false),
      tile: 'trussWood',
      tz: -0.40,
      sz: 0.68,
    },
    {
      geometry: new THREE.SphereGeometry(0.215, 6, 5),
      tile: 'trussWood',
      tx: inward * 0.10,
      ty: 8.88,
      tz: -0.40,
      sz: 0.68,
    },
    {
      geometry: new THREE.SphereGeometry(0.215, 6, 5),
      tile: 'trussWood',
      tx: inward * CHAPTER_GATE_BRACE_INWARD_REACH,
      ty: 11.72,
      tz: -0.40,
      sz: 0.68,
    },
    {
      geometry: new THREE.BoxGeometry(0.48, 0.46, 0.34),
      tile: 'trussWood',
      tx: inward * 0.24,
      ty: 8.92,
      tz: -0.40,
    },
  ];
  return buildMergedTexturedGeometry(parts, CHAPTER_GATE_ATLAS_TILES, label, true);
}

/**
 * Sweeps a closed organic 10-sided arched timber log along `y(u) = archRise * (1 - u * u)`
 * with strictly outward CCW winding and closed end caps.
 */
function buildArchedLogGeometry(
  halfLen: number,
  archRise: number,
  radius: number,
): THREE.BufferGeometry {
  const segs = 20;
  const radSegs = 8;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const u = t * 2 - 1;
    const cx = u * halfLen;
    const cy = archRise * (1 - u * u);
    const tx = halfLen;
    const ty = -2 * archRise * u;
    const tLen = Math.hypot(tx, ty) || 1;
    const nx = -ty / tLen;
    const ny = tx / tLen;

    for (let j = 0; j < radSegs; j++) {
      const th = (j / radSegs) * Math.PI * 2;
      const ripple = 1 + 0.03 * Math.sin(u * Math.PI * 5 + th * 2);
      const r = radius * ripple;
      const cosT = Math.cos(th);
      const sinT = Math.sin(th);
      positions.push(cx + r * cosT * nx, cy + r * cosT * ny, r * sinT);
      uvs.push(t, j / radSegs);
    }
  }

  for (let i = 0; i < segs; i++) {
    const r0 = i * radSegs;
    const r1 = (i + 1) * radSegs;
    for (let j = 0; j < radSegs; j++) {
      const nj = (j + 1) % radSegs;
      indices.push(r0 + j, r0 + nj, r1 + j, r0 + nj, r1 + nj, r1 + j);
    }
  }

  const pushCap = (rowStart: number, capX: number, capY: number, flip: boolean): void => {
    const ci = positions.length / 3;
    positions.push(capX, capY, 0);
    uvs.push(0.5, 0.5);
    const rs = positions.length / 3;
    for (let j = 0; j < radSegs; j++) {
      const p = (rowStart + j) * 3;
      positions.push(positions[p]!, positions[p + 1]!, positions[p + 2]!);
      uvs.push(uvs[(rowStart + j) * 2]!, uvs[(rowStart + j) * 2 + 1]!);
    }
    for (let j = 0; j < radSegs; j++) {
      const nj = (j + 1) % radSegs;
      if (flip) indices.push(ci, rs + j, rs + nj);
      else indices.push(ci, rs + nj, rs + j);
    }
  };
  pushCap(0, -halfLen, 0, false);
  pushCap(segs * radSegs, halfLen, 0, true);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds one closed snow drift pillow hugging the arched log shoulder (`|u| in [0.22, 0.96]`).
 */
function buildArchedLogSnowGeometry(
  side: -1 | 1,
  halfLen: number,
  archRise: number,
  logRadius: number,
): THREE.BufferGeometry {
  const segs = 10;
  const uStart = side < 0 ? -0.96 : 0.22;
  const uEnd = side < 0 ? -0.22 : 0.96;
  const profile: ReadonlyArray<readonly [z: number, nOff: number, v: number]> = [
    [0.54, logRadius - 0.08, 0.06],
    [0.56, logRadius + 0.14, 0.36],
    [0.36, logRadius + 0.34, 0.72],
    [0.0, logRadius + 0.40, 0.96],
    [-0.36, logRadius + 0.34, 0.72],
    [-0.56, logRadius + 0.14, 0.36],
    [-0.54, logRadius - 0.08, 0.06],
    [-0.32, logRadius - 0.12, 0.02],
    [0.32, logRadius - 0.12, 0.02],
  ];
  const ringCount = profile.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const u = uStart + t * (uEnd - uStart);
    const cx = u * halfLen;
    const cy = archRise * (1 - u * u);
    const tx = halfLen;
    const ty = -2 * archRise * u;
    const tLen = Math.hypot(tx, ty) || 1;
    const nx = -ty / tLen;
    const ny = tx / tLen;

    const endTaper = Math.pow(Math.sin(t * Math.PI), 0.65);
    const thEase = 0.08 + 0.92 * endTaper;
    const zEase = 0.62 + 0.38 * endTaper;

    for (let j = 0; j < ringCount; j++) {
      const [bz, nBase, bv] = profile[j]!;
      const nOff = logRadius - 0.02 + (nBase - (logRadius - 0.02)) * thEase;
      positions.push(cx + nOff * nx, cy + nOff * ny, bz * zEase);
      uvs.push(t, bv);
    }
  }

  for (let i = 0; i < segs; i++) {
    const r0 = i * ringCount;
    const r1 = (i + 1) * ringCount;
    for (let j = 0; j < ringCount; j++) {
      const nj = (j + 1) % ringCount;
      indices.push(r0 + j, r1 + j, r0 + nj, r1 + j, r1 + nj, r0 + nj);
    }
  }

  const pushCap = (rowStart: number, uCap: number, flip: boolean): void => {
    const cx = uCap * halfLen;
    const cy = archRise * (1 - uCap * uCap);
    const tx = halfLen;
    const ty = -2 * archRise * uCap;
    const tLen = Math.hypot(tx, ty) || 1;
    const nx = -ty / tLen;
    const ny = tx / tLen;
    const ci = positions.length / 3;
    positions.push(cx + logRadius * nx, cy + logRadius * ny, 0);
    uvs.push(0.5, 0.5);
    const rs = positions.length / 3;
    for (let j = 0; j < ringCount; j++) {
      const p = (rowStart + j) * 3;
      positions.push(positions[p]!, positions[p + 1]!, positions[p + 2]!);
      uvs.push(uvs[(rowStart + j) * 2]!, uvs[(rowStart + j) * 2 + 1]!);
    }
    for (let j = 0; j < ringCount; j++) {
      const nj = (j + 1) % ringCount;
      if (flip) indices.push(ci, rs + nj, rs + j);
      else indices.push(ci, rs + j, rs + nj);
    }
  };
  pushCap(0, uStart, false);
  pushCap(segs * ringCount, uEnd, true);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildAlpineHornBeamGeometry(): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<ChapterGateTileName>[] = [
    {
      geometry: buildArchedLogGeometry(
        CHAPTER_GATE_DEFAULT_HALF_SPAN,
        CHAPTER_GATE_HORN_ARCH_RISE,
        0.54,
      ),
      tile: 'beamWood',
    },
    {
      geometry: buildArchedLogSnowGeometry(
        -1,
        CHAPTER_GATE_DEFAULT_HALF_SPAN,
        CHAPTER_GATE_HORN_ARCH_RISE,
        0.54,
      ),
      tile: 'snowCap',
    },
    {
      geometry: buildArchedLogSnowGeometry(
        1,
        CHAPTER_GATE_DEFAULT_HALF_SPAN,
        CHAPTER_GATE_HORN_ARCH_RISE,
        0.54,
      ),
      tile: 'snowCap',
    },
  ];
  return buildMergedTexturedGeometry(
    parts,
    CHAPTER_GATE_ATLAS_TILES,
    'ChapterGateHornBeamGeo',
    true,
  );
}

/**
 * Builds the `alpineHorn` centerpiece: coiled golden alpine horn with snow tuft, central hanging
 * pinecone, flanking frosted pine boughs with crimson holly berries, and riveted iron barrel straps.
 */
function buildAlpineHornCanopyGeometry(): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<ChapterGateTileName>[] = [
    // Main coiled alpine horn body, flared bell (up-right), mouthpiece pipe & cup (up-left)
    {
      geometry: new THREE.TorusGeometry(0.54, 0.14, 6, 14),
      tile: 'hornGold',
      tx: 0,
      ty: 0.62,
      tz: 0.24,
    },
    cylPart(0.14, 0.46, 0.96, 10, 'hornGold', 0.86, 0.78, 0.26, 0, 0, 2.18),
    cylPart(0.38, 0.38, 0.08, 10, 'carvedWoodDark', 1.24, 1.04, 0.26, -0.18, 0, 2.18),
    cylPart(0.11, 0.06, 1.04, 7, 'hornGold', -0.84, 0.82, 0.26, 0, 0, -2.02),
    cylPart(0.11, 0.06, 0.16, 7, 'hornGold', -1.32, 1.06, 0.26, 0, 0, 1.12),
    // Dark leather binding bands at bottom of coil + soft snow tuft on top
    {
      geometry: new THREE.BoxGeometry(0.12, 0.36, 0.36),
      tile: 'carvedWoodDark',
      tx: -0.14,
      ty: 0.10,
      tz: 0.26,
    },
    {
      geometry: new THREE.BoxGeometry(0.12, 0.36, 0.36),
      tile: 'carvedWoodDark',
      tx: 0.14,
      ty: 0.10,
      tz: 0.26,
    },
    spherePart(0.34, 8, 5, 'snowCap', 0, 1.16, 0.24, 1.48, 0.46, 0.78),
    // Central hanging carved pinecone tucked beneath the horn coil
    spherePart(0.28, 7, 6, 'pinecone', 0, -0.34, 0.54, 0.84, 1.42, 0.84),
  ];

  for (const side of [-1, 1] as const) {
    // Flanking frosted pine boughs sweeping outward along steeper arched log shoulders
    const sprigs: ReadonlyArray<readonly [number, number, number, number, number]> = [
      [1.22, 0.22, 0.52, 1.28, -1.16],
      [2.05, 0.06, 0.51, 1.18, -1.32],
      [2.95, -0.10, 0.50, 1.12, -1.46],
      [3.52, -0.20, 0.49, 0.92, -1.62],
    ];
    for (const [sx, sy, sz, len, tilt] of sprigs) {
      parts.push(
        cylPart(0.03, 0.18, len, 5, 'pineBough', side * sx, sy, sz, 0.06, Math.PI, side * -tilt, 1.1, 0.48),
      );
    }

    // 3 bright crimson holly berry clusters per side
    for (const [bx, by] of [
      [1.35, 0.14],
      [2.45, 0.00],
      [3.45, -0.16],
    ] as const) {
      parts.push(
        spherePart(0.085, 5, 3, 'hollyBerry', side * bx, by, 0.60),
        spherePart(0.075, 5, 3, 'hollyBerry', side * (bx + 0.12), by - 0.08, 0.61),
        spherePart(0.075, 5, 3, 'hollyBerry', side * (bx - 0.10), by - 0.10, 0.59),
      );
    }

    // Forged-iron barrel strap wrapping arched log + front riveted plate + 2-link chain
    parts.push(
      {
        geometry: new THREE.TorusGeometry(0.64, 0.09, 5, 10),
        tile: 'ironMetal',
        tx: side * 3.05,
        ty: -0.24,
        tz: 0,
        ry: Math.PI * 0.5,
        sy: 1.12,
      },
      {
        geometry: new THREE.BoxGeometry(0.32, 0.96, 0.14),
        tile: 'ironMetal',
        tx: side * 3.05,
        ty: -0.24,
        tz: 0.54,
      },
      {
        geometry: new THREE.TorusGeometry(0.12, 0.04, 5, 8),
        tile: 'ironMetal',
        tx: side * 3.05,
        ty: -0.78,
        tz: 0.14,
      },
      {
        geometry: new THREE.TorusGeometry(0.12, 0.04, 5, 8),
        tile: 'ironMetal',
        tx: side * 3.05,
        ty: -0.94,
        tz: 0.14,
        ry: Math.PI * 0.5,
      },
      {
        geometry: new THREE.BoxGeometry(0.24, 0.22, 0.30),
        tile: 'ironMetal',
        tx: side * 3.05,
        ty: -1.08,
        tz: 0.14,
      },
    );
  }

  return buildMergedTexturedGeometry(
    parts,
    CHAPTER_GATE_ATLAS_TILES,
    'ChapterGateHornCanopyGeo',
    true,
  );
}

/**
 * Builds the curved 24-segment extruded wooden scroll ribbon banner for the `alpineHorn` header
 * with strictly outward CCW winding and rolled wooden scroll end cylinders.
 */
function buildArchedScrollPlaqueGeometry(): THREE.BufferGeometry {
  const segs = 24;
  const width = CHAPTER_GATE_HORN_SIGN_W;
  const height = CHAPTER_GATE_HORN_SIGN_H;
  const yTop = CHAPTER_GATE_HORN_SIGN_Y_TOP;
  const archDrop = CHAPTER_GATE_HORN_SIGN_ARCH_DROP;
  const halfW = width * 0.5;
  const zBack = 0.0;
  const zFront = 0.28;
  const faceTile = CHAPTER_GATE_SIGN_TILES.signFace;
  const edgeTile = CHAPTER_GATE_SIGN_TILES.woodBack;

  const mapTileU = (t: AtlasTileRect, u: number): number => t.u0 + u * (t.u1 - t.u0);
  const mapTileV = (t: AtlasTileRect, v: number): number => t.v0 + v * (t.v1 - t.v0);

  const positions: number[] = [];
  const uvs: number[] = [];
  const pushTri = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    c: readonly [number, number, number],
    ua: readonly [number, number],
    ub: readonly [number, number],
    uc: readonly [number, number],
  ): void => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    uvs.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
  };
  const pushQuad = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    c: readonly [number, number, number],
    d: readonly [number, number, number],
    ua: readonly [number, number],
    ub: readonly [number, number],
    uc: readonly [number, number],
    ud: readonly [number, number],
  ): void => {
    pushTri(a, b, c, ua, ub, uc);
    pushTri(a, c, d, ua, uc, ud);
  };

  const sampleY = (u: number, v: number): number => {
    const s = u * 2 - 1;
    return yTop - height + v * height - archDrop * s * s;
  };

  for (let i = 0; i < segs; i++) {
    const u0 = i / segs;
    const u1 = (i + 1) / segs;
    const x0 = -halfW + u0 * width;
    const x1 = -halfW + u1 * width;

    const blF: [number, number, number] = [x0, sampleY(u0, 0), zFront];
    const brF: [number, number, number] = [x1, sampleY(u1, 0), zFront];
    const trF: [number, number, number] = [x1, sampleY(u1, 1), zFront];
    const tlF: [number, number, number] = [x0, sampleY(u0, 1), zFront];

    const blB: [number, number, number] = [x0, sampleY(u0, 0), zBack];
    const brB: [number, number, number] = [x1, sampleY(u1, 0), zBack];
    const trB: [number, number, number] = [x1, sampleY(u1, 1), zBack];
    const tlB: [number, number, number] = [x0, sampleY(u0, 1), zBack];

    const fu0 = mapTileU(faceTile, u0);
    const fu1 = mapTileU(faceTile, u1);
    const fv0 = mapTileV(faceTile, 0);
    const fv1 = mapTileV(faceTile, 1);
    const eu0 = mapTileU(edgeTile, u0);
    const eu1 = mapTileU(edgeTile, u1);
    const ev0 = mapTileV(edgeTile, 0.1);
    const ev1 = mapTileV(edgeTile, 0.9);

    // Front (+Z), Back (-Z), Top (+Y), Bottom (-Y)
    pushQuad(blF, brF, trF, tlF, [fu0, fv0], [fu1, fv0], [fu1, fv1], [fu0, fv1]);
    pushQuad(brB, blB, tlB, trB, [eu1, ev0], [eu0, ev0], [eu0, ev1], [eu1, ev1]);
    pushQuad(tlF, trF, trB, tlB, [eu0, ev0], [eu1, ev0], [eu1, ev1], [eu0, ev1]);
    pushQuad(blB, brB, brF, blF, [eu0, ev0], [eu1, ev0], [eu1, ev1], [eu0, ev1]);

    if (i === 0) {
      pushQuad(blB, blF, tlF, tlB, [eu0, ev0], [eu1, ev0], [eu1, ev1], [eu0, ev1]);
    }
    if (i === segs - 1) {
      pushQuad(brF, brB, trB, trF, [eu0, ev0], [eu1, ev0], [eu1, ev1], [eu0, ev1]);
    }
  }

  const ribbonGeo = new THREE.BufferGeometry();
  ribbonGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  ribbonGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  ribbonGeo.computeVertexNormals();

  // Ribbon UVs are already mapped into signFace/woodBack; merge directly without double-remapping!
  const outPos: number[] = [];
  const outNorm: number[] = [];
  const outUv: number[] = [];
  const appendRaw = (g: THREE.BufferGeometry, tile?: AtlasTileRect): void => {
    const nonIdx = g.index ? g.toNonIndexed() : g;
    const p = nonIdx.getAttribute('position');
    const n = nonIdx.getAttribute('normal');
    const u = nonIdx.getAttribute('uv');
    for (let v = 0; v < p.count; v++) {
      outPos.push(p.getX(v), p.getY(v), p.getZ(v));
      outNorm.push(n.getX(v), n.getY(v), n.getZ(v));
      const uu = u.getX(v);
      const vv = u.getY(v);
      if (tile) {
        outUv.push(mapTileU(tile, uu), mapTileV(tile, vv));
      } else {
        outUv.push(uu, vv);
      }
    }
    if (nonIdx !== g) nonIdx.dispose();
    g.dispose();
  };

  appendRaw(ribbonGeo);
  const scrollEndY = yTop - height * 0.5 - archDrop;
  for (const side of [-1, 1] as const) {
    const cyl = new THREE.CylinderGeometry(0.24, 0.24, height + 0.16, 10);
    cyl.translate(side * (halfW + 0.04), scrollEndY, 0.12);
    cyl.computeVertexNormals();
    appendRaw(cyl, edgeTile);
  }

  const merged = new THREE.BufferGeometry();
  merged.name = 'ChapterGateHornSignPlaqueGeo';
  merged.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(outNorm, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(outUv, 2));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  computeSmoothNormals(merged);
  return merged;
}

/**
 * Builds the `alpineHorn` post cap: rough-hewn log overhang with spiral end grain, snow pillow,
 * ornate scrolled wooden bracket (`tz = -0.38`), and tucked carved pinecone behind animal head.
 */
function buildAlpineHornCapGeometry(
  sideSign: -1 | 1,
  label: string,
): THREE.BufferGeometry {
  const inward = -sideSign;
  const logCapGroupTiles: Readonly<
    Record<number, ChapterGateTileName | TileMappingSpec<ChapterGateTileName>>
  > = {
    0: { tile: 'beamWood', swapUV: true },
    1: 'logEnd',
    2: 'logEnd',
  };
  const braceCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(inward * 0.10, 8.88, 0),
    new THREE.Vector3(inward * 0.72, 9.62, 0),
    new THREE.Vector3(inward * 1.48, 10.22, 0),
    new THREE.Vector3(inward * CHAPTER_GATE_BRACE_INWARD_REACH, 10.58, 0),
  ]);
  const parts: TexturedGeometryPart<ChapterGateTileName>[] = [
    {
      geometry: new THREE.CylinderGeometry(0.54, 0.54, 2.40, 8),
      tile: 'beamWood',
      groupTiles: logCapGroupTiles,
      tx: sideSign * 0.68,
      ty: CHAPTER_GATE_HORN_BEAM_Y,
      tz: 0,
      rz: sideSign < 0 ? Math.PI * 0.5 : -Math.PI * 0.5,
    },
    {
      geometry: new THREE.CylinderGeometry(0.55, 0.55, 0.14, 8),
      tile: 'beamWood',
      groupTiles: logCapGroupTiles,
      tx: sideSign * 1.88,
      ty: CHAPTER_GATE_HORN_BEAM_Y,
      tz: 0,
      rz: sideSign < 0 ? Math.PI * 0.5 : -Math.PI * 0.5,
    },
    {
      geometry: new THREE.SphereGeometry(0.72, 10, 7),
      tile: 'snowCap',
      tx: sideSign * 0.92,
      ty: CHAPTER_GATE_HORN_BEAM_Y + 0.62,
      tz: 0,
      sx: 1.48,
      sy: 0.38,
      sz: 0.84,
    },
    {
      geometry: new THREE.TubeGeometry(braceCurve, 10, 0.20, 6, false),
      tile: 'trussWood',
      tz: -0.38,
      sz: 0.72,
    },
    {
      geometry: new THREE.SphereGeometry(0.195, 6, 5),
      tile: 'trussWood',
      tx: inward * 0.10,
      ty: 8.88,
      tz: -0.38,
      sz: 0.72,
    },
    {
      geometry: new THREE.SphereGeometry(0.195, 6, 5),
      tile: 'trussWood',
      tx: inward * CHAPTER_GATE_BRACE_INWARD_REACH,
      ty: 10.58,
      tz: -0.38,
      sz: 0.72,
    },
    {
      geometry: new THREE.TorusGeometry(0.28, 0.09, 5, 10),
      tile: 'trussWood',
      tx: inward * 1.05,
      ty: 9.52,
      tz: -0.34,
    },
    spherePart(0.22, 7, 6, 'pinecone', inward * 0.72, 9.65, -0.22, 0.85, 1.32, 0.72),
    {
      geometry: new THREE.BoxGeometry(0.46, 0.44, 0.34),
      tile: 'trussWood',
      tx: inward * 0.24,
      ty: 8.92,
      tz: -0.38,
    },
  ];
  return buildMergedTexturedGeometry(parts, CHAPTER_GATE_ATLAS_TILES, label, true);
}

export interface ChapterGateHeaderGeometries {
  readonly beamGeo: THREE.BufferGeometry;
  readonly canopyGeo: THREE.BufferGeometry;
  readonly signPlaqueGeo: THREE.BufferGeometry;
  readonly leftCapGeo: THREE.BufferGeometry;
  readonly rightCapGeo: THREE.BufferGeometry;
}

export interface ChapterGateGeometries {
  readonly beamGeo: THREE.BufferGeometry;
  readonly canopyGeo: THREE.BufferGeometry;
  readonly signPlaqueGeo: THREE.BufferGeometry;
  readonly leftPostBaseGeo: THREE.BufferGeometry;
  readonly rightPostBaseGeo: THREE.BufferGeometry;
  readonly headers: Readonly<Record<ChapterGateHeaderId, ChapterGateHeaderGeometries>>;
  readonly animalGeos: Readonly<{
    bear: THREE.BufferGeometry;
    owl: THREE.BufferGeometry;
    badger: THREE.BufferGeometry;
    foxLeft: THREE.BufferGeometry;
    foxRight: THREE.BufferGeometry;
  }>;
}

export function buildChapterGateGeometries(): ChapterGateGeometries {
  const foxRight = buildCarvedFoxGeometry();
  const foxLeft = mirrorNonIndexedGeometryX(foxRight, 'ChapterGateAnimal_foxLeft');
  const headers: Record<ChapterGateHeaderId, ChapterGateHeaderGeometries> = {
    trussGable: {
      beamGeo: buildChapterBeamGeometry(),
      canopyGeo: buildChapterCanopyGeometry(),
      signPlaqueGeo: buildExtrudedPlaqueGeometry({
        contourUV: CHAPTER_SIGN_CONTOUR_UV,
        width: CHAPTER_GATE_SIGN_BASE_W,
        height: CHAPTER_GATE_SIGN_TOTAL_H,
        yBottom: CHAPTER_GATE_SIGN_Y_BOTTOM,
        depth: CHAPTER_GATE_SIGN_DEPTH,
        zCenter: CHAPTER_GATE_SIGN_Z_CENTER,
        frontTile: CHAPTER_GATE_SIGN_TILES.signFace,
        edgeTile: CHAPTER_GATE_SIGN_TILES.woodBack,
        centerU: 0.5,
        centerV: 0.5,
        label: 'ChapterGateSignPlaqueGeo',
      }),
      leftCapGeo: buildTrussGableCapGeometry(-1, 'ChapterGateTrussLeftCapGeo'),
      rightCapGeo: buildTrussGableCapGeometry(1, 'ChapterGateTrussRightCapGeo'),
    },
    mountainPediment: {
      beamGeo: buildMountainPedimentBeamGeometry(),
      canopyGeo: buildMountainPedimentCanopyGeometry(),
      signPlaqueGeo: buildExtrudedPlaqueGeometry({
        contourUV: PEDIMENT_SIGN_CONTOUR_UV,
        width: CHAPTER_GATE_PEDIMENT_SIGN_W,
        height: CHAPTER_GATE_PEDIMENT_SIGN_H,
        yBottom: CHAPTER_GATE_PEDIMENT_SIGN_Y_BOTTOM,
        depth: 0.36,
        zCenter: 0.16,
        frontTile: CHAPTER_GATE_SIGN_TILES.signFace,
        edgeTile: CHAPTER_GATE_SIGN_TILES.woodBack,
        centerU: 0.5,
        centerV: 0.5,
        label: 'ChapterGatePedimentSignPlaqueGeo',
      }),
      leftCapGeo: buildMountainPedimentCapGeometry(-1, 'ChapterGatePedimentLeftCapGeo'),
      rightCapGeo: buildMountainPedimentCapGeometry(1, 'ChapterGatePedimentRightCapGeo'),
    },
    alpineHorn: {
      beamGeo: buildAlpineHornBeamGeometry(),
      canopyGeo: buildAlpineHornCanopyGeometry(),
      signPlaqueGeo: buildArchedScrollPlaqueGeometry(),
      leftCapGeo: buildAlpineHornCapGeometry(-1, 'ChapterGateHornLeftCapGeo'),
      rightCapGeo: buildAlpineHornCapGeometry(1, 'ChapterGateHornRightCapGeo'),
    },
  };
  return {
    beamGeo: headers.trussGable.beamGeo,
    canopyGeo: headers.trussGable.canopyGeo,
    signPlaqueGeo: headers.trussGable.signPlaqueGeo,
    leftPostBaseGeo: buildChapterPostBaseGeometry(-1, 'ChapterGateLeftPostBaseGeo'),
    rightPostBaseGeo: buildChapterPostBaseGeometry(1, 'ChapterGateRightPostBaseGeo'),
    headers,
    animalGeos: {
      bear: buildCarvedBearGeometry(),
      owl: buildCarvedOwlGeometry(),
      badger: buildCarvedBadgerGeometry(),
      foxLeft,
      foxRight,
    },
  };
}

export interface ChapterGateAssets extends ChapterGateGeometries {
  readonly atlasTexture: THREE.Texture;
  readonly frameMaterial: THREE.MeshToonMaterial;
  readonly signMaterials: ReadonlyMap<string, THREE.MeshBasicMaterial>;
  readonly defaultSignMaterial: THREE.MeshBasicMaterial;
  readonly getOrCreateSignMaterial: (
    spec: ChapterGateSignSpec,
    headerId?: ChapterGateHeaderId,
  ) => THREE.MeshBasicMaterial;
  readonly getOrCreatePostGeometry: (
    side: 'left' | 'right',
    headerId: ChapterGateHeaderId,
    animal: ChapterGateAnimalId,
  ) => THREE.BufferGeometry;
  readonly outlineMaterial: THREE.Material | undefined;
}

/**
 * Merges a post's base, header cap, and yawed/offset carved animal geometry into a single
 * static non-indexed BufferGeometry (preserving precomputed `aSmoothNormal` and `uv` attributes)
 * so each Chapter Gate post renders in 1 toon draw call + 1 outline instead of 3 + 3.
 */
function mergeChapterPostGeometry(
  postBaseGeo: THREE.BufferGeometry,
  capGeo: THREE.BufferGeometry,
  animalGeo: THREE.BufferGeometry,
  animalYawRad: number,
  label: string,
): THREE.BufferGeometry {
  const basePos = postBaseGeo.getAttribute('position') as THREE.BufferAttribute;
  const capPos = capGeo.getAttribute('position') as THREE.BufferAttribute;
  const animPos = animalGeo.getAttribute('position') as THREE.BufferAttribute;
  const totalVerts = basePos.count + capPos.count + animPos.count;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const smoothNormals = new Float32Array(totalVerts * 3);

  const copyStaticGeo = (geo: THREE.BufferGeometry, vertOffset: number): number => {
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
    const smooth = (geo.getAttribute('aSmoothNormal') ?? norm) as THREE.BufferAttribute;
    const count = pos.count;
    positions.set(pos.array as Float32Array, vertOffset * 3);
    normals.set(norm.array as Float32Array, vertOffset * 3);
    uvs.set(uv.array as Float32Array, vertOffset * 2);
    smoothNormals.set(smooth.array as Float32Array, vertOffset * 3);
    return vertOffset + count;
  };

  let offset = copyStaticGeo(postBaseGeo, 0);
  offset = copyStaticGeo(capGeo, offset);

  const animNorm = animalGeo.getAttribute('normal') as THREE.BufferAttribute;
  const animUv = animalGeo.getAttribute('uv') as THREE.BufferAttribute;
  const animSmooth = (animalGeo.getAttribute('aSmoothNormal') ?? animNorm) as THREE.BufferAttribute;
  const cosY = Math.cos(animalYawRad);
  const sinY = Math.sin(animalYawRad);
  const animCount = animPos.count;
  uvs.set(animUv.array as Float32Array, offset * 2);

  for (let i = 0; i < animCount; i++) {
    const dst3 = (offset + i) * 3;
    const px = animPos.getX(i);
    const py = animPos.getY(i);
    const pz = animPos.getZ(i);
    positions[dst3] = px * cosY + pz * sinY;
    positions[dst3 + 1] = py;
    positions[dst3 + 2] = -px * sinY + pz * cosY + CHAPTER_GATE_ANIMAL_SLOT_Z;

    const nx = animNorm.getX(i);
    const ny = animNorm.getY(i);
    const nz = animNorm.getZ(i);
    normals[dst3] = nx * cosY + nz * sinY;
    normals[dst3 + 1] = ny;
    normals[dst3 + 2] = -nx * sinY + nz * cosY;

    const sx = animSmooth.getX(i);
    const sy = animSmooth.getY(i);
    const sz = animSmooth.getZ(i);
    smoothNormals[dst3] = sx * cosY + sz * sinY;
    smoothNormals[dst3 + 1] = sy;
    smoothNormals[dst3 + 2] = -sx * sinY + sz * cosY;
  }

  const merged = new THREE.BufferGeometry();
  merged.name = label;
  merged.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  merged.setAttribute('aSmoothNormal', new THREE.Float32BufferAttribute(smoothNormals, 3));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Builds, paints, and registers all cached GPU assets for modular chapter gates
 * (3 interchangeable horizontal headers × 4 modular carved woodland animal supports = 36 gates).
 * Explicitly marks ALL cached geometries so `assignGeometry()` swaps never dispose them.
 */
export function createChapterGateAssets(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  outlineMaterial?: THREE.Material,
): ChapterGateAssets {
  const geos = buildChapterGateGeometries();
  const cachedGeos: THREE.BufferGeometry[] = [
    geos.leftPostBaseGeo,
    geos.rightPostBaseGeo,
    geos.animalGeos.bear,
    geos.animalGeos.owl,
    geos.animalGeos.badger,
    geos.animalGeos.foxLeft,
    geos.animalGeos.foxRight,
  ];
  for (const headerId of CHAPTER_GATE_HEADERS) {
    const h = geos.headers[headerId];
    cachedGeos.push(h.beamGeo, h.canopyGeo, h.signPlaqueGeo, h.leftCapGeo, h.rightCapGeo);
  }
  for (const g of cachedGeos) {
    gfx.markAsCache(g, g.name);
  }

  const mergedPostGeos = new Map<string, THREE.BufferGeometry>();
  const getOrCreatePostGeometry = (
    side: 'left' | 'right',
    headerId: ChapterGateHeaderId,
    animal: ChapterGateAnimalId,
  ): THREE.BufferGeometry => {
    const key = `${side}:${headerId}:${animal}`;
    const existing = mergedPostGeos.get(key);
    if (existing) {
      return existing;
    }
    const headerGeos = geos.headers[headerId];
    const postBaseGeo = side === 'left' ? geos.leftPostBaseGeo : geos.rightPostBaseGeo;
    const capGeo = side === 'left' ? headerGeos.leftCapGeo : headerGeos.rightCapGeo;
    const animalGeo =
      animal === 'fox'
        ? side === 'left'
          ? geos.animalGeos.foxLeft
          : geos.animalGeos.foxRight
        : geos.animalGeos[animal];
    const animalYaw = side === 'left' ? CHAPTER_GATE_ANIMAL_YAW_RAD : -CHAPTER_GATE_ANIMAL_YAW_RAD;
    const merged = mergeChapterPostGeometry(
      postBaseGeo,
      capGeo,
      animalGeo,
      animalYaw,
      `ChapterGateMergedPost_${key}`,
    );
    gfx.markAsCache(merged, merged.name);
    mergedPostGeos.set(key, merged);
    return merged;
  };

  const atlasTexture = createProceduralCanvasTexture(
    gfx,
    CHAPTER_GATE_ATLAS_SIZE,
    CHAPTER_GATE_ATLAS_SIZE,
    drawChapterGateAtlas,
    'ChapterGateAtlasTex',
    [110, 62, 30, 255],
  );
  const frameMaterial = createTexturedToonMaterial(
    gfx,
    atlasTexture,
    materials.gradientMap,
    materials.sharedUniforms,
    'ChapterGateToonMaterial',
  );

  const fontSet = typeof document !== 'undefined' ? document.fonts : undefined;
  let fontsReady = Boolean(
    fontSet && typeof fontSet.check === 'function' && fontSet.check('800 96px Outfit'),
  );
  const liveCanvases: Array<{
    readonly ctx: CanvasRenderingContext2D;
    readonly tex: THREE.Texture;
    readonly spec: ChapterGateSignSpec;
    readonly headerId: ChapterGateHeaderId;
    disposed: boolean;
  }> = [];

  const createSignMaterial = (
    spec: ChapterGateSignSpec,
    headerId: ChapterGateHeaderId,
  ): THREE.MeshBasicMaterial => {
    const key = `${headerId}:${spec.signId}`;
    const texLabel = `ChapterGateSignTex_${key}`;
    let tex: THREE.Texture;

    if (typeof document === 'undefined') {
      tex = makeHeadlessFallbackTexture(gfx, `${texLabel}Fallback`, 92, 48, 22, 255);
    } else {
      const canvas = document.createElement('canvas');
      canvas.width = CHAPTER_GATE_SIGN_TEX_W;
      canvas.height = CHAPTER_GATE_SIGN_TEX_H;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error(`Failed to create 2D context for ${texLabel}`);
      }
      drawChapterGateSignSheet(ctx, spec, headerId);

      const canvasTex = new THREE.CanvasTexture(canvas);
      canvasTex.name = texLabel;
      canvasTex.colorSpace = THREE.SRGBColorSpace;
      canvasTex.minFilter = THREE.LinearMipmapLinearFilter;
      canvasTex.magFilter = THREE.LinearFilter;
      canvasTex.generateMipmaps = true;
      canvasTex.anisotropy = 8;
      canvasTex.needsUpdate = true;
      gfx.markAsCache(canvasTex, texLabel);

      if (!fontsReady) {
        const entry = {
          ctx,
          tex: canvasTex,
          spec,
          headerId,
          disposed: false,
        };
        canvasTex.addEventListener('dispose', () => {
          entry.disposed = true;
        });
        liveCanvases.push(entry);
      }
      tex = canvasTex;
    }

    const matLabel = `ChapterGateSignMaterial_${key}`;
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: tex,
      fog: true,
    });
    // Reuse identical shader cache key with trailGateModel sign fog attenuation
    mat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <fog_fragment>',
        `#ifdef USE_FOG
          #ifdef FOG_EXP2
            float signFogDepth = vFogDepth * 0.55;
            float fogFactor = 1.0 - exp( - fogDensity * fogDensity * signFogDepth * signFogDepth );
          #else
            float fogFactor = smoothstep( fogNear, fogFar, vFogDepth * 0.55 );
          #endif
          gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
        #endif`,
      );
    };
    mat.customProgramCacheKey = () => 'trail-gate-sign-fog-v1';
    mat.name = matLabel;
    gfx.markAsCache(mat, matLabel);
    return mat;
  };

  // Lazily bake chapter/goal signs on first demand instead of eagerly painting 6x 1024x512 canvases at boot (PERF-ENT-06).
  const signMaterials = new Map<string, THREE.MeshBasicMaterial>();
  const defaultSpec = resolveChapterGateSignSpec(null);
  const defaultSignMaterial = createSignMaterial(defaultSpec, 'trussGable');
  signMaterials.set('trussGable:default', defaultSignMaterial);

  const getOrCreateSignMaterial = (
    spec: ChapterGateSignSpec,
    headerId: ChapterGateHeaderId = 'trussGable',
  ): THREE.MeshBasicMaterial => {
    const key = `${headerId}:${spec.signId}`;
    const cached = signMaterials.get(key);
    if (cached) {
      return cached;
    }
    if (spec.signId === 'default') {
      const mat = createSignMaterial(defaultSpec, headerId);
      signMaterials.set(key, mat);
      return mat;
    }
    if (getGoalSignDef(spec.signId)) {
      const mat = createSignMaterial(spec, headerId);
      signMaterials.set(key, mat);
      return mat;
    }
    const fallbackKey = `${headerId}:default`;
    const fallback = signMaterials.get(fallbackKey);
    if (fallback) {
      return fallback;
    }
    const mat = createSignMaterial(defaultSpec, headerId);
    signMaterials.set(fallbackKey, mat);
    return mat;
  };

  // Coalesce WebFont 'Outfit' repaints to at most 1 sign canvas per animation frame (PERF-ENT-06).
  if (!fontsReady && fontSet && typeof fontSet.load === 'function') {
    const drainOnePerFrame = (): void => {
      while (liveCanvases.length > 0) {
        const entry = liveCanvases.shift()!;
        if (entry.disposed) continue;
        drawChapterGateSignSheet(entry.ctx, entry.spec, entry.headerId);
        entry.tex.needsUpdate = true;
        break;
      }
      if (liveCanvases.length > 0) {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(drainOnePerFrame);
        } else {
          drainOnePerFrame();
        }
      }
    };
    const refreshSigns = (): void => {
      fontsReady = true;
      if (liveCanvases.length === 0) return;
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(drainOnePerFrame);
      } else {
        drainOnePerFrame();
      }
    };
    void Promise.all([fontSet.load('800 96px Outfit'), fontSet.ready]).then(
      refreshSigns,
      () => {
        fontsReady = true;
        liveCanvases.length = 0;
      },
    );
  }

  return {
    ...geos,
    atlasTexture,
    frameMaterial,
    signMaterials,
    defaultSignMaterial,
    getOrCreateSignMaterial,
    getOrCreatePostGeometry,
    outlineMaterial,
  };
}

function addPartWithOptionalOutline(
  gfx: GraphicsUtils,
  parent: THREE.Group,
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  outlineMat: THREE.Material | undefined,
  label: string,
): { mesh: THREE.Mesh; outline: THREE.Mesh | null } {
  const mesh = gfx.createMesh(geo, mat, label);
  mesh.castShadow = true;
  mesh.receiveShadow = false;
  parent.add(mesh);

  let outline: THREE.Mesh | null = null;
  if (outlineMat) {
    outline = gfx.createMesh(geo, outlineMat, `${label}Outline`);
    outline.castShadow = false;
    outline.receiveShadow = false;
    parent.add(outline);
  }
  return { mesh, outline };
}

/**
 * Instantiates a pooled modular Chapter Gate whose left/right carved animal vertical supports
 * and horizontal header bar swap independently via `gfx.assignGeometry()` with zero hidden
 * meshes or negative scaling.
 */
export function createChapterGateObject(
  gfx: GraphicsUtils,
  assets: ChapterGateAssets,
  signId?: string | null,
  leftAnimal: ChapterGateAnimalId = 'bear',
  rightAnimal: ChapterGateAnimalId = 'owl',
  headerId: ChapterGateHeaderId = 'trussGable',
): {
  readonly group: THREE.Group;
  setConfig: (
    signId?: string | null,
    gateHalfWidth?: number,
    leftAnimal?: ChapterGateAnimalId,
    rightAnimal?: ChapterGateAnimalId,
    headerId?: ChapterGateHeaderId,
  ) => void;
} {
  const group = new THREE.Group();
  group.name = 'ChapterGateLandmark';
  const outlineMat = assets.outlineMaterial;
  const initHeaderGeos = assets.headers[headerId];

  // 1. Horizontal crossbeam holder (scales X with halfSpan; Y/position depend on headerId)
  const beamHolder = new THREE.Group();
  beamHolder.name = 'ChapterGateBeamHolder';
  const beamNodes = addPartWithOptionalOutline(
    gfx,
    beamHolder,
    initHeaderGeos.beamGeo,
    assets.frameMaterial,
    outlineMat,
    'ChapterGateBeam',
  );
  group.add(beamHolder);

  // 2. Left & right merged post + header cap + carved animal vertical supports (1 toon + 1 outline per post)
  const leftPostHolder = new THREE.Group();
  leftPostHolder.name = 'ChapterGateLeftPost';
  leftPostHolder.position.set(-CHAPTER_GATE_DEFAULT_HALF_SPAN, 0, 0);
  const leftPostNodes = addPartWithOptionalOutline(
    gfx,
    leftPostHolder,
    assets.getOrCreatePostGeometry('left', headerId, leftAnimal),
    assets.frameMaterial,
    outlineMat,
    'ChapterGateLeftPostMesh',
  );
  group.add(leftPostHolder);

  const rightPostHolder = new THREE.Group();
  rightPostHolder.name = 'ChapterGateRightPost';
  rightPostHolder.position.set(CHAPTER_GATE_DEFAULT_HALF_SPAN, 0, 0);
  const rightPostNodes = addPartWithOptionalOutline(
    gfx,
    rightPostHolder,
    assets.getOrCreatePostGeometry('right', headerId, rightAnimal),
    assets.frameMaterial,
    outlineMat,
    'ChapterGateRightPostMesh',
  );
  group.add(rightPostHolder);

  // 3. Center canopy & ornate signboard holder (scales (s, s, 1), never Z!)
  const canopyHolder = new THREE.Group();
  canopyHolder.name = 'ChapterGateCanopyHolder';
  canopyHolder.position.set(0, CHAPTER_GATE_BEAM_Y, 0);
  const canopyNodes = addPartWithOptionalOutline(
    gfx,
    canopyHolder,
    initHeaderGeos.canopyGeo,
    assets.frameMaterial,
    outlineMat,
    'ChapterGateCanopy',
  );
  const initialSpec = resolveChapterGateSignSpec(signId);
  const initialSignMat = assets.getOrCreateSignMaterial(initialSpec, headerId);
  const plaqueNodes = addPartWithOptionalOutline(
    gfx,
    canopyHolder,
    initHeaderGeos.signPlaqueGeo,
    initialSignMat,
    outlineMat,
    'ChapterGateSignPlaque',
  );
  group.add(canopyHolder);

  let curLeftAnimal: ChapterGateAnimalId = leftAnimal;
  let curRightAnimal: ChapterGateAnimalId = rightAnimal;
  let curHeader: ChapterGateHeaderId = headerId;

  const swapGeometry = (
    nodes: { mesh: THREE.Mesh; outline: THREE.Mesh | null },
    geo: THREE.BufferGeometry,
  ): void => {
    if (nodes.mesh.geometry !== geo) {
      gfx.assignGeometry(nodes.mesh, geo);
    }
    if (nodes.outline && nodes.outline.geometry !== geo) {
      gfx.assignGeometry(nodes.outline, geo);
    }
  };

  const setConfig = (
    nextSignId?: string | null,
    gateHalfWidth?: number,
    nextLeftAnimal?: ChapterGateAnimalId,
    nextRightAnimal?: ChapterGateAnimalId,
    nextHeaderId?: ChapterGateHeaderId,
  ): void => {
    if (nextHeaderId !== undefined) {
      curHeader = nextHeaderId;
    }
    if (nextLeftAnimal !== undefined) {
      curLeftAnimal = nextLeftAnimal;
    }
    if (nextRightAnimal !== undefined) {
      curRightAnimal = nextRightAnimal;
    }

    const headerGeos = assets.headers[curHeader];
    swapGeometry(beamNodes, headerGeos.beamGeo);
    swapGeometry(canopyNodes, headerGeos.canopyGeo);
    swapGeometry(plaqueNodes, headerGeos.signPlaqueGeo);
    swapGeometry(
      leftPostNodes,
      assets.getOrCreatePostGeometry('left', curHeader, curLeftAnimal),
    );
    swapGeometry(
      rightPostNodes,
      assets.getOrCreatePostGeometry('right', curHeader, curRightAnimal),
    );

    const spec = resolveChapterGateSignSpec(nextSignId);
    const signMat = assets.getOrCreateSignMaterial(spec, curHeader);
    if (plaqueNodes.mesh.material !== signMat) {
      gfx.assignMaterial(plaqueNodes.mesh, signMat);
    }

    const halfSpan =
      gateHalfWidth !== undefined
        ? clamp(
            gateHalfWidth - 2.8,
            CHAPTER_GATE_MIN_HALF_SPAN,
            CHAPTER_GATE_MAX_HALF_SPAN,
          )
        : CHAPTER_GATE_DEFAULT_HALF_SPAN;
    leftPostHolder.position.x = -halfSpan;
    rightPostHolder.position.x = halfSpan;

    const canopyScale = computeChapterCanopyScale(halfSpan);
    const spanScaleX = halfSpan / CHAPTER_GATE_DEFAULT_HALF_SPAN;
    if (curHeader === 'mountainPediment') {
      beamHolder.position.y = CHAPTER_GATE_PEDIMENT_Y;
      beamHolder.scale.set(spanScaleX, canopyScale, 1);
      canopyHolder.position.y = CHAPTER_GATE_PEDIMENT_Y;
      canopyHolder.scale.set(canopyScale, canopyScale, 1);
    } else if (curHeader === 'alpineHorn') {
      beamHolder.position.y = CHAPTER_GATE_HORN_BEAM_Y;
      beamHolder.scale.set(spanScaleX, 1, 1);
      canopyHolder.position.y = CHAPTER_GATE_HORN_CANOPY_Y;
      canopyHolder.scale.set(canopyScale, canopyScale, 1);
    } else {
      beamHolder.position.y = 0;
      beamHolder.scale.set(spanScaleX, 1, 1);
      canopyHolder.position.y = CHAPTER_GATE_BEAM_Y;
      canopyHolder.scale.set(canopyScale, canopyScale, 1);
    }

    group.userData.stageId = spec.signId;
    group.userData.trailName = spec.label;
    group.userData.leftAnimal = curLeftAnimal;
    group.userData.rightAnimal = curRightAnimal;
    group.userData.headerId = curHeader;
  };

  setConfig(signId, undefined, leftAnimal, rightAnimal, headerId);
  return { group, setConfig };
}

/**
 * Registers the modular carved-animal Chapter Gate landmark archetype (`chapterGate`).
 * Pool capacity of 6 covers single-frame transitions between 3 old and 3 new Goal choice gates.
 */
export function createChapterGateLandmarkDef(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  outlineMaterial?: THREE.Material,
): LandmarkModelDef {
  const assets = createChapterGateAssets(gfx, materials, outlineMaterial);
  return {
    id: 'chapterGate',
    poolCapacity: 6,
    yawPolicy: 'none',
    createInstance: (index) => {
      const gate = createChapterGateObject(gfx, assets);
      gfx.markAsCache(gate.group, `PooledChapterGate_${index}`);
      return {
        group: gate.group,
        configure: (lm, segmentSeed) => {
          const animals = resolveChapterGateAnimals(lm.segmentId, segmentSeed);
          const header = resolveChapterGateHeader(lm.segmentId, segmentSeed);
          gate.setConfig(lm.badgeStageId, lm.gateHalfWidth, animals.left, animals.right, header);
        },
      };
    },
  };
}
