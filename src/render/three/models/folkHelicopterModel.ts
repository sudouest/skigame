import * as THREE from 'three';
import { clamp } from '../../../core/math';
import type { GraphicsUtils } from '../graphicsUtils';
import {
  createTexturedToonMaterial,
  type SharedToonMaterials,
} from '../toonMaterials';
import {
  type AtlasTileRect,
  buildMergedTexturedGeometry,
  createProceduralCanvasTexture,
  drawRoundedRectPath,
  makeAtlasTile,
  type TexturedGeometryPart,
  type TileMappingSpec,
} from './proceduralModelUtils';

export const FOLK_HELI_ATLAS_SIZE = 1024;
export const FOLK_MAIN_DISC_TEX_SIZE = 512;
export const FOLK_TAIL_DISC_TEX_SIZE = 256;

export type FolkHeliTileName =
  | 'cabinSide'
  | 'cockpitGlass'
  | 'engineCowling'
  | 'tailBoom'
  | 'tailFin'
  | 'doorInterior'
  | 'porthole'
  | 'rotorBlade'
  | 'navyTrim'
  | 'mastRed'
  | 'winchSpool';

export type FolkHeliAtlasTile = AtlasTileRect;

export const FOLK_HELI_ATLAS_TILES: Readonly<Record<FolkHeliTileName, FolkHeliAtlasTile>> = {
  // Row 0 (y: 0..384)
  cabinSide: makeAtlasTile(0, 0, 512, 384, FOLK_HELI_ATLAS_SIZE, 3),
  cockpitGlass: makeAtlasTile(512, 0, 256, 256, FOLK_HELI_ATLAS_SIZE, 3),
  engineCowling: makeAtlasTile(768, 0, 256, 256, FOLK_HELI_ATLAS_SIZE, 3),
  // Row 1 (y: 384..640)
  tailBoom: makeAtlasTile(0, 384, 512, 256, FOLK_HELI_ATLAS_SIZE, 3),
  tailFin: makeAtlasTile(512, 384, 256, 256, FOLK_HELI_ATLAS_SIZE, 3),
  doorInterior: makeAtlasTile(768, 384, 256, 256, FOLK_HELI_ATLAS_SIZE, 3),
  // Row 2 (y: 640..1024)
  porthole: makeAtlasTile(0, 640, 256, 256, FOLK_HELI_ATLAS_SIZE, 3),
  rotorBlade: makeAtlasTile(256, 640, 512, 128, FOLK_HELI_ATLAS_SIZE, 3),
  winchSpool: makeAtlasTile(768, 640, 256, 256, FOLK_HELI_ATLAS_SIZE, 3),
  navyTrim: makeAtlasTile(256, 768, 256, 256, FOLK_HELI_ATLAS_SIZE, 3),
  mastRed: makeAtlasTile(512, 768, 256, 256, FOLK_HELI_ATLAS_SIZE, 3),
};

function paintClippedTile(
  ctx: CanvasRenderingContext2D,
  t: AtlasTileRect,
  draw: (tile: AtlasTileRect) => void,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(t.px, t.py, t.pw, t.ph);
  ctx.clip();
  draw(t);
  ctx.restore();
}

function drawSixPetalFlower(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  petalRadius: number,
  petalColor: string,
  centerColor: string,
  petalCount = 6,
): void {
  const dist = petalRadius * 0.78;
  ctx.fillStyle = petalColor;
  for (let i = 0; i < petalCount; i++) {
    const a = (i / petalCount) * Math.PI * 2;
    ctx.beginPath();
    ctx.ellipse(
      cx + Math.cos(a) * dist,
      cy + Math.sin(a) * dist,
      petalRadius * 0.48,
      petalRadius * 0.32,
      a,
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }
  ctx.fillStyle = centerColor;
  ctx.beginPath();
  ctx.arc(cx, cy, petalRadius * 0.34, 0, Math.PI * 2);
  ctx.fill();
}

function drawLeafyStem(
  ctx: CanvasRenderingContext2D,
  x: number,
  bottomY: number,
  topY: number,
  leafColor: string,
): void {
  ctx.strokeStyle = leafColor;
  ctx.lineWidth = 4.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x, bottomY);
  ctx.lineTo(x, topY);
  ctx.stroke();

  const midY = (bottomY + topY) * 0.54;
  ctx.fillStyle = leafColor;
  for (const side of [-1, 1] as const) {
    ctx.beginPath();
    ctx.ellipse(x + side * 12, midY + 4, 12, 5.5, side * -0.55, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawDottedBand(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  colors: readonly string[],
  count: number,
  radius: number,
): void {
  const cy = y + h * 0.5;
  for (let i = 0; i < count; i++) {
    const px = x + ((i + 0.5) / count) * w;
    ctx.fillStyle = colors[i % colors.length]!;
    ctx.beginPath();
    ctx.arc(px, cy, radius, 0, Math.PI * 2);
    ctx.fill();
  }
}

/**
 * Paints the complete 1024x1024 storybook folk-art helicopter texture atlas (Concept Art Image 3):
 * cream fuselage with painted red/green folk flowers, golden dotted trim bands, folk-red belly
 * with daisies, Prussian-navy cockpit/door frames, aqua windshield, floral tail boom, and decorated blades.
 */
export function drawFolkHelicopterAtlas(ctx: CanvasRenderingContext2D): void {
  const navy = '#1d4566';
  const red = '#c6342c';
  const yellow = '#eab63e';
  const cream = '#f6efe0';
  const teal = '#256c80';
  const skyBlue = '#7dbcd0';
  const green = '#366e4e';

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // 1. cabinSide (0, 0, 512, 384): left = aft root (z = +1.62), right = nose prow (z = -1.92)
  paintClippedTile(ctx, FOLK_HELI_ATLAS_TILES.cabinSide, (t) => {
    const bandTopH = Math.round(t.ph * 0.13);
    const bandMidY = Math.round(t.ph * 0.66);
    const bandWaistH = Math.round(t.ph * 0.11);
    const bellyY = bandMidY + bandWaistH;

    // Warm cream main cabin body
    ctx.fillStyle = cream;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    // Subtle shaded cream depth gradient
    const creamGrad = ctx.createLinearGradient(t.px, t.py + bandTopH, t.px, t.py + bandMidY);
    creamGrad.addColorStop(0, '#f9f4e8');
    creamGrad.addColorStop(0.75, '#f4ebda');
    creamGrad.addColorStop(1, '#e9dcc5');
    ctx.fillStyle = creamGrad;
    ctx.fillRect(t.px, t.py + bandTopH, t.pw, bandMidY - bandTopH);

    // Painted floral stems flanking doorway / porthole region (clean nose margin for u > 0.78)
    for (const [fx, topFy, petalR] of [
      [152, 132, 14],
      [176, 178, 11],
      [346, 128, 15],
      [376, 168, 11],
    ] as const) {
      drawLeafyStem(ctx, t.px + fx, t.py + bandMidY - 8, t.py + topFy + 12, green);
      drawSixPetalFlower(ctx, t.px + fx, t.py + topFy, petalR, red, yellow, 6);
    }

    // Scattered tiny teal & gold folk stars/dots across cabin cream field
    for (const [dx, dy, r, col] of [
      [130, 102, 4.0, teal],
      [196, 126, 3.5, yellow],
      [322, 106, 4.0, yellow],
      [392, 116, 3.6, teal],
      [414, 154, 4.2, red],
    ] as const) {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(t.px + dx, t.py + dy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Aft diagonal teal & red folk collar sweeping cleanly into tail boom on left side (u < 0.22)
    ctx.fillStyle = red;
    ctx.beginPath();
    ctx.moveTo(t.px, t.py + bandTopH);
    ctx.lineTo(t.px + 106, t.py + bandTopH);
    ctx.lineTo(t.px + 72, t.py + bandMidY);
    ctx.lineTo(t.px, t.py + bandMidY);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = teal;
    ctx.beginPath();
    ctx.moveTo(t.px, t.py + bandTopH);
    ctx.lineTo(t.px + 54, t.py + bandTopH);
    ctx.lineTo(t.px + 34, t.py + bandMidY);
    ctx.lineTo(t.px, t.py + bandMidY);
    ctx.closePath();
    ctx.fill();

    drawSixPetalFlower(ctx, t.px + 66, t.py + 158, 13, '#f9f6ee', yellow, 6);

    // Top golden ochre studded border strip
    ctx.fillStyle = yellow;
    ctx.fillRect(t.px, t.py, t.pw, bandTopH);
    drawDottedBand(ctx, t.px, t.py, t.pw, bandTopH, [red, teal, navy, red], 22, 5.2);

    // Waist golden ochre dotted belt
    ctx.fillStyle = yellow;
    ctx.fillRect(t.px, t.py + bandMidY, t.pw, bandWaistH);
    drawDottedBand(ctx, t.px, t.py + bandMidY, t.pw, bandWaistH, [teal, red, navy, teal], 24, 5.0);

    // Rich folk-red curved lower belly adorned with blue, white & gold daisies
    ctx.fillStyle = red;
    ctx.fillRect(t.px, t.py + bellyY, t.pw, t.ph - bellyY);

    for (let i = 0; i < 6; i++) {
      const fx = t.px + 52 + i * 74;
      const fy = t.py + bellyY + (t.ph - bellyY) * (i % 2 === 0 ? 0.38 : 0.48);
      const petalCol = i % 3 === 0 ? skyBlue : i % 3 === 1 ? '#fbf8ef' : yellow;
      const centerCol = i % 3 === 2 ? teal : yellow;
      drawSixPetalFlower(ctx, fx, fy, 11.5, petalCol, centerCol, 6);
    }
    drawDottedBand(
      ctx,
      t.px,
      t.py + bellyY + (t.ph - bellyY) * 0.72,
      t.pw,
      18,
      [cream, yellow, skyBlue],
      28,
      2.6,
    );
  });

  // 2. cockpitGlass (512, 0, 256, 256)
  paintClippedTile(ctx, FOLK_HELI_ATLAS_TILES.cockpitGlass, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py + t.ph);
    grad.addColorStop(0, '#c6ecf2');
    grad.addColorStop(0.45, '#72bacc');
    grad.addColorStop(1, '#3d8da6');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    // Painterly curved white gloss shine + stipple bubbles
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(t.px + 38, t.py + 120);
    ctx.quadraticCurveTo(t.px + 96, t.py + 36, t.px + 196, t.py + 46);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(t.px + 56, t.py + 152);
    ctx.quadraticCurveTo(t.px + 114, t.py + 72, t.px + 188, t.py + 76);
    ctx.stroke();

    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
      ctx.beginPath();
      ctx.arc(t.px + 150 + i * 13, t.py + 95 + i * 18, 3.2 - i * 0.25, 0, Math.PI * 2);
      ctx.fill();
    }

    // Crisp Prussian-navy windshield rim border
    ctx.strokeStyle = navy;
    ctx.lineWidth = 18;
    ctx.strokeRect(t.px + 9, t.py + 9, t.pw - 18, t.ph - 18);
  });

  // 3. engineCowling (768, 0, 256, 256)
  paintClippedTile(ctx, FOLK_HELI_ATLAS_TILES.engineCowling, (t) => {
    ctx.fillStyle = teal;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    // Left (aft) & right (fore) folk-red cowling caps matching Image 3
    ctx.fillStyle = red;
    ctx.fillRect(t.px, t.py, 58, t.ph);
    ctx.fillRect(t.px + t.pw - 42, t.py, 42, t.ph);

    // Center white folk star chevron burst
    const cx = t.px + t.pw * 0.52;
    const cy = t.py + t.ph * 0.5;
    ctx.strokeStyle = cream;
    ctx.lineWidth = 7;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * 10, cy + Math.sin(a) * 10);
      ctx.lineTo(cx + Math.cos(a) * 32, cy + Math.sin(a) * 32);
      ctx.stroke();
    }

    drawSixPetalFlower(ctx, t.px + 84, cy, 22, yellow, red, 8);
    drawSixPetalFlower(ctx, t.px + t.pw - 68, cy, 22, yellow, red, 8);
    drawDottedBand(ctx, t.px + 8, t.py + 12, t.pw - 16, 24, [yellow, cream], 8, 5);
  });

  // 4. tailBoom (0, 384, 512, 256): u = 0 cabin root -> u = 1 tail tip
  paintClippedTile(ctx, FOLK_HELI_ATLAS_TILES.tailBoom, (t) => {
    const bands: readonly { readonly frac: number; readonly bg: string; readonly dots: string }[] = [
      { frac: 0.14, bg: teal, dots: yellow },
      { frac: 0.34, bg: red, dots: cream },
      { frac: 0.48, bg: teal, dots: skyBlue },
      { frac: 0.84, bg: yellow, dots: red },
      { frac: 1.0, bg: red, dots: cream },
    ];
    let prevFrac = 0;
    for (let i = 0; i < bands.length; i++) {
      const b = bands[i]!;
      const bx = t.px + prevFrac * t.pw;
      const bw = (b.frac - prevFrac) * t.pw;
      ctx.fillStyle = b.bg;
      ctx.fillRect(bx, t.py, bw + 1, t.ph);

      // Vertical repeating ring of folk dots & flowers around boom circumference (along Y/V)
      for (let k = 0; k < 5; k++) {
        const py = t.py + ((k + 0.5) / 5) * t.ph;
        if (i === 1) {
          drawSixPetalFlower(ctx, bx + bw * 0.5, py, 12, cream, yellow, 6);
        } else if (i === 3) {
          drawSixPetalFlower(ctx, bx + bw * 0.35, py, 10, red, yellow, 6);
          drawSixPetalFlower(ctx, bx + bw * 0.72, py, 8.5, '#d97b34', cream, 5);
        } else {
          ctx.fillStyle = b.dots;
          ctx.beginPath();
          ctx.arc(bx + bw * 0.5, py, 7, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      prevFrac = b.frac;
    }
  });

  // 5. tailFin (512, 384, 256, 256): top half yellow upper fin, bottom half red ventral fin
  paintClippedTile(ctx, FOLK_HELI_ATLAS_TILES.tailFin, (t) => {
    const halfH = t.ph * 0.5;
    ctx.fillStyle = yellow;
    ctx.fillRect(t.px, t.py, t.pw, halfH);
    ctx.fillStyle = teal;
    ctx.fillRect(t.px, t.py + halfH - 16, t.pw, 16);
    drawSixPetalFlower(ctx, t.px + t.pw * 0.5, t.py + halfH * 0.45, 24, red, yellow, 6);

    ctx.fillStyle = red;
    ctx.fillRect(t.px, t.py + halfH, t.pw, halfH);
    drawSixPetalFlower(ctx, t.px + t.pw * 0.5, t.py + halfH * 1.5, 24, skyBlue, cream, 8);
  });

  // 6. doorInterior (768, 384, 256, 256)
  paintClippedTile(ctx, FOLK_HELI_ATLAS_TILES.doorInterior, (t) => {
    ctx.fillStyle = navy;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    // Crisp cream inner cabin door window
    ctx.fillStyle = '#faf6ec';
    drawRoundedRectPath(ctx, t.px + 56, t.py + 28, t.pw - 112, 84, 20);
    ctx.fill();
    ctx.strokeStyle = '#6098b5';
    ctx.lineWidth = 4;
    ctx.stroke();

    // Folded olive-sage rescue sling pouch along doorway sill
    ctx.fillStyle = '#9aa85a';
    drawRoundedRectPath(ctx, t.px + 42, t.py + t.ph - 56, t.pw - 84, 34, 16);
    ctx.fill();
    ctx.fillStyle = '#73823d';
    ctx.fillRect(t.px + 60, t.py + t.ph - 42, t.pw - 120, 6);
  });

  // 7. porthole (0, 640, 256, 256)
  paintClippedTile(ctx, FOLK_HELI_ATLAS_TILES.porthole, (t) => {
    ctx.fillStyle = navy;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    const cx = t.px + t.pw * 0.5;
    const cy = t.py + t.ph * 0.5;
    ctx.fillStyle = '#eff8fb';
    ctx.beginPath();
    ctx.arc(cx, cy, 98, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#9fd3e6';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(cx, cy, 78, Math.PI * 1.1, Math.PI * 1.65);
    ctx.stroke();
  });

  // 8. rotorBlade (256, 640, 512, 128): u = 0 hub root -> u = 1 red/gold striped blade tip
  paintClippedTile(ctx, FOLK_HELI_ATLAS_TILES.rotorBlade, (t) => {
    ctx.fillStyle = '#1b405f';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    // Soft pale-blue center stripe & folk scroll curves along navy blade
    ctx.strokeStyle = '#7cc2db';
    ctx.lineWidth = 6;
    const cy = t.py + t.ph * 0.5;
    for (let s = 0; s < 4; s++) {
      const sx = t.px + 48 + s * 86;
      ctx.beginPath();
      ctx.arc(sx, cy, 24, 0, Math.PI * 1.45);
      ctx.stroke();
    }

    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = i % 2 === 0 ? yellow : cream;
      ctx.beginPath();
      ctx.arc(t.px + 68 + i * 54, cy + (i % 2 === 0 ? -18 : 18), 4.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Folk-red & golden-ochre tip stripes (u > 0.78)
    const tipX = t.px + t.pw * 0.78;
    ctx.fillStyle = red;
    ctx.fillRect(tipX, t.py, t.pw * 0.22, t.ph);
    ctx.fillStyle = yellow;
    ctx.fillRect(tipX + t.pw * 0.08, t.py, t.pw * 0.055, t.ph);
  });

  // 9. winchSpool (768, 640, 256, 256)
  paintClippedTile(ctx, FOLK_HELI_ATLAS_TILES.winchSpool, (t) => {
    ctx.fillStyle = '#e5882c';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#a84f14';
    ctx.lineWidth = 7;
    for (let i = 1; i < 10; i++) {
      const y = t.py + (i / 10) * t.ph;
      ctx.beginPath();
      ctx.moveTo(t.px, y);
      ctx.lineTo(t.px + t.pw, y);
      ctx.stroke();
    }
    ctx.fillStyle = '#f8c456';
    ctx.fillRect(t.px, t.py, t.pw, 22);
    ctx.fillRect(t.px, t.py + t.ph - 22, t.pw, 22);
  });

  // 10. navyTrim (256, 768, 256, 256)
  paintClippedTile(ctx, FOLK_HELI_ATLAS_TILES.navyTrim, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
    grad.addColorStop(0, '#2a5a80');
    grad.addColorStop(0.5, '#1d4566');
    grad.addColorStop(1, '#14324c');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
  });

  // 11. mastRed (512, 768, 256, 256)
  paintClippedTile(ctx, FOLK_HELI_ATLAS_TILES.mastRed, (t) => {
    ctx.fillStyle = red;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    drawDottedBand(ctx, t.px, t.py + t.ph * 0.56, t.pw, 32, [cream, yellow], 10, 6.5);
  });

  ctx.restore();
}

function drawSpinSpiralArc(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  turns: number,
  startAng: number,
  strokeWidth: number,
  color: string,
): void {
  const segs = 28;
  ctx.strokeStyle = color;
  ctx.lineWidth = strokeWidth;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const a = startAng + t * turns * Math.PI * 2;
    const r = radius * (1 - t * 0.85);
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
}

/**
 * Paints the translucent swirling cerulean-blue main rotor wash disc (Concept Art Image 3).
 */
export function drawFolkMainRotorDisc(ctx: CanvasRenderingContext2D): void {
  const s = FOLK_MAIN_DISC_TEX_SIZE;
  const c = s * 0.5;
  ctx.save();
  ctx.clearRect(0, 0, s, s);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Soft translucent cerulean watercolor circular wash
  const wash = ctx.createRadialGradient(c, c, s * 0.05, c, c, c - 6);
  wash.addColorStop(0, 'rgba(130, 198, 228, 0.24)');
  wash.addColorStop(0.64, 'rgba(92, 174, 214, 0.44)');
  wash.addColorStop(0.88, 'rgba(84, 166, 208, 0.52)');
  wash.addColorStop(0.97, 'rgba(138, 206, 234, 0.30)');
  wash.addColorStop(1, 'rgba(138, 206, 234, 0.0)');
  ctx.fillStyle = wash;
  ctx.beginPath();
  ctx.arc(c, c, c - 4, 0, Math.PI * 2);
  ctx.fill();

  // Concentric painterly white speed motion arcs
  for (let ring = 0; ring < 7; ring++) {
    const r = s * (0.14 + ring * 0.052);
    const segs = 3 + (ring % 2);
    for (let k = 0; k < segs; k++) {
      const a0 = ring * 0.85 + (k / segs) * Math.PI * 2;
      const sweep = Math.PI * (0.36 + (ring % 3) * 0.1);
      ctx.strokeStyle = `rgba(255, 255, 255, ${ring > 4 ? 0.62 : 0.48})`;
      ctx.lineWidth = ring === 6 ? 4.2 : 3.0;
      ctx.beginPath();
      ctx.arc(c, c, r, a0, a0 + sweep);
      ctx.stroke();
    }
  }

  // Signature hand-drawn white curling folk spirals across rotor wash
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + 0.35;
    const dist = s * (i % 2 === 0 ? 0.34 : 0.26);
    drawSpinSpiralArc(
      ctx,
      c + Math.cos(a) * dist,
      c + Math.sin(a) * dist,
      20,
      1.6,
      a,
      3.4,
      'rgba(255, 255, 255, 0.78)',
    );
  }

  // Scattered tiny folk red & gold stars near outer wash ring (Image 3 accent details)
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 + 0.18;
    const dist = s * (0.36 + (i % 3) * 0.032);
    ctx.fillStyle = i % 2 === 0 ? 'rgba(218, 66, 52, 0.75)' : 'rgba(244, 194, 62, 0.85)';
    ctx.beginPath();
    ctx.arc(c + Math.cos(a) * dist, c + Math.sin(a) * dist, 3.6, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

/**
 * Paints the translucent swirling pale-cerulean tail rotor blur disc (Concept Art Image 3).
 */
export function drawFolkTailRotorDisc(ctx: CanvasRenderingContext2D): void {
  const s = FOLK_TAIL_DISC_TEX_SIZE;
  const c = s * 0.5;
  ctx.save();
  ctx.clearRect(0, 0, s, s);
  ctx.lineCap = 'round';

  const wash = ctx.createRadialGradient(c, c, s * 0.08, c, c, c - 4);
  wash.addColorStop(0, 'rgba(155, 214, 236, 0.16)');
  wash.addColorStop(0.75, 'rgba(116, 192, 224, 0.38)');
  wash.addColorStop(0.95, 'rgba(155, 214, 236, 0.26)');
  wash.addColorStop(1, 'rgba(155, 214, 236, 0.0)');
  ctx.fillStyle = wash;
  ctx.beginPath();
  ctx.arc(c, c, c - 4, 0, Math.PI * 2);
  ctx.fill();

  for (let ring = 0; ring < 4; ring++) {
    const r = s * (0.2 + ring * 0.072);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.58)';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.arc(c, c, r, ring * 1.1, ring * 1.1 + Math.PI * 1.2);
    ctx.stroke();
  }

  ctx.restore();
}

export interface FolkHelicopterMaterials {
  readonly heliAtlasTex: THREE.Texture;
  readonly heliToonMaterial: THREE.MeshToonMaterial;
  readonly mainRotorDiscTex: THREE.Texture;
  readonly mainRotorDiscMat: THREE.MeshBasicMaterial;
  readonly tailRotorDiscTex: THREE.Texture;
  readonly tailRotorDiscMat: THREE.MeshBasicMaterial;
}

/**
 * Creates and caches the folk-art helicopter atlas material + swirling translucent rotor disc materials.
 */
export function createFolkHelicopterMaterials(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
): FolkHelicopterMaterials {
  const heliAtlasTex = createProceduralCanvasTexture(
    gfx,
    FOLK_HELI_ATLAS_SIZE,
    FOLK_HELI_ATLAS_SIZE,
    drawFolkHelicopterAtlas,
    'FolkHeliAtlasTex',
    [240, 228, 206, 255],
  );
  const heliToonMaterial = createTexturedToonMaterial(
    gfx,
    heliAtlasTex,
    materials.gradientMap,
    materials.sharedUniforms,
    'SharedFolkHeliToonMaterial',
  );

  const mainRotorDiscTex = createProceduralCanvasTexture(
    gfx,
    FOLK_MAIN_DISC_TEX_SIZE,
    FOLK_MAIN_DISC_TEX_SIZE,
    drawFolkMainRotorDisc,
    'FolkHeliMainDiscTex',
    [130, 198, 228, 0],
    2,
  );
  const mainRotorDiscMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    map: mainRotorDiscTex,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  mainRotorDiscMat.name = 'FolkHeliMainDiscMat';
  gfx.markAsCache(mainRotorDiscMat, 'FolkHeliMainDiscMat');

  const tailRotorDiscTex = createProceduralCanvasTexture(
    gfx,
    FOLK_TAIL_DISC_TEX_SIZE,
    FOLK_TAIL_DISC_TEX_SIZE,
    drawFolkTailRotorDisc,
    'FolkHeliTailDiscTex',
    [140, 204, 230, 0],
    2,
  );
  const tailRotorDiscMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    map: tailRotorDiscTex,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  tailRotorDiscMat.name = 'FolkHeliTailDiscMat';
  gfx.markAsCache(tailRotorDiscMat, 'FolkHeliTailDiscMat');

  return {
    heliAtlasTex,
    heliToonMaterial,
    mainRotorDiscTex,
    mainRotorDiscMat,
    tailRotorDiscTex,
    tailRotorDiscMat,
  };
}

type Vec3 = readonly [number, number, number];
type Vec2 = readonly [number, number];

function pushOutwardTri(
  positions: number[],
  uvs: number[],
  a: Vec3,
  ua: Vec2,
  b: Vec3,
  ub: Vec2,
  c: Vec3,
  uc: Vec2,
  centroid: Vec3,
): void {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;

  const mx = (a[0] + b[0] + c[0]) / 3 - centroid[0];
  const my = (a[1] + b[1] + c[1]) / 3 - centroid[1];
  const mz = (a[2] + b[2] + c[2]) / 3 - centroid[2];

  if (nx * mx + ny * my + nz * mz >= 0) {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    uvs.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
  } else {
    positions.push(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2]);
    uvs.push(ua[0], ua[1], uc[0], uc[1], ub[0], ub[1]);
  }
}

function pushOutwardQuad(
  positions: number[],
  uvs: number[],
  a: Vec3,
  ua: Vec2,
  b: Vec3,
  ub: Vec2,
  c: Vec3,
  uc: Vec2,
  d: Vec3,
  ud: Vec2,
  centroid: Vec3,
): void {
  pushOutwardTri(positions, uvs, a, ua, b, ub, c, uc, centroid);
  pushOutwardTri(positions, uvs, a, ua, c, uc, d, ud, centroid);
}

interface CabinStationSpec {
  readonly z: number;
  readonly rx: number;
  readonly cy: number;
  readonly ry: number;
}

const CABIN_STATIONS: readonly CabinStationSpec[] = [
  { z: -1.92, rx: 0.28, cy: 0.22, ry: 0.26 },
  { z: -1.78, rx: 0.58, cy: 0.28, ry: 0.54 },
  { z: -1.50, rx: 0.78, cy: 0.34, ry: 0.72 },
  { z: -1.05, rx: 0.85, cy: 0.38, ry: 0.79 },
  { z: -0.45, rx: 0.86, cy: 0.38, ry: 0.80 },
  { z: 0.15, rx: 0.85, cy: 0.39, ry: 0.79 },
  { z: 0.65, rx: 0.78, cy: 0.43, ry: 0.74 },
  { z: 1.05, rx: 0.64, cy: 0.50, ry: 0.62 },
  { z: 1.38, rx: 0.48, cy: 0.54, ry: 0.50 },
  { z: 1.62, rx: 0.38, cy: 0.55, ry: 0.42 },
];

function evalRoundedOvalPoint(st: CabinStationSpec, theta: number): Vec3 {
  const ct = Math.cos(theta);
  const stSin = Math.sin(theta);
  // Squircle power 0.78 creates cozy rounded storybook cabin flanks without flat sharp corners
  const signX = ct < 0 ? -1 : 1;
  const signY = stSin < 0 ? -1 : 1;
  const x = signX * Math.pow(Math.abs(ct), 0.78) * st.rx;
  const y = st.cy + signY * Math.pow(Math.abs(stSin), 0.78) * st.ry;
  return [x, y, st.z];
}

function cabinUvForPoint(p: Vec3): Vec2 {
  const u = clamp((1.62 - p[2]) / 3.54, 0, 1);
  const v = clamp((p[1] + 0.42) / 1.6, 0, 1);
  return [u, v];
}

function buildCabinLoftGeometry(): THREE.BufferGeometry {
  const ringSegs = 16;
  const positions: number[] = [];
  const uvs: number[] = [];

  for (let s = 0; s < CABIN_STATIONS.length - 1; s++) {
    const st0 = CABIN_STATIONS[s]!;
    const st1 = CABIN_STATIONS[s + 1]!;
    const centroid: Vec3 = [0, (st0.cy + st1.cy) * 0.5, (st0.z + st1.z) * 0.5];

    for (let k = 0; k < ringSegs; k++) {
      const a0 = (k / ringSegs) * Math.PI * 2;
      const a1 = ((k + 1) / ringSegs) * Math.PI * 2;
      const p00 = evalRoundedOvalPoint(st0, a0);
      const p01 = evalRoundedOvalPoint(st0, a1);
      const p11 = evalRoundedOvalPoint(st1, a1);
      const p10 = evalRoundedOvalPoint(st1, a0);
      pushOutwardQuad(
        positions,
        uvs,
        p00,
        cabinUvForPoint(p00),
        p10,
        cabinUvForPoint(p10),
        p11,
        cabinUvForPoint(p11),
        p01,
        cabinUvForPoint(p01),
        centroid,
      );
    }
  }

  // Front nose & aft root closed caps
  const noseSt = CABIN_STATIONS[0]!;
  const noseCenter: Vec3 = [0, noseSt.cy, noseSt.z - 0.06];
  const noseCentroid: Vec3 = [0, noseSt.cy, noseSt.z + 0.2];
  for (let k = 0; k < ringSegs; k++) {
    const a0 = (k / ringSegs) * Math.PI * 2;
    const a1 = ((k + 1) / ringSegs) * Math.PI * 2;
    const p0 = evalRoundedOvalPoint(noseSt, a0);
    const p1 = evalRoundedOvalPoint(noseSt, a1);
    pushOutwardTri(
      positions,
      uvs,
      noseCenter,
      cabinUvForPoint(noseCenter),
      p0,
      cabinUvForPoint(p0),
      p1,
      cabinUvForPoint(p1),
      noseCentroid,
    );
  }

  const aftSt = CABIN_STATIONS[CABIN_STATIONS.length - 1]!;
  const aftCenter: Vec3 = [0, aftSt.cy, aftSt.z];
  const aftCentroid: Vec3 = [0, aftSt.cy, aftSt.z - 0.3];
  for (let k = 0; k < ringSegs; k++) {
    const a0 = (k / ringSegs) * Math.PI * 2;
    const a1 = ((k + 1) / ringSegs) * Math.PI * 2;
    const p0 = evalRoundedOvalPoint(aftSt, a0);
    const p1 = evalRoundedOvalPoint(aftSt, a1);
    pushOutwardTri(
      positions,
      uvs,
      aftCenter,
      cabinUvForPoint(aftCenter),
      p1,
      cabinUvForPoint(p1),
      p0,
      cabinUvForPoint(p0),
      aftCentroid,
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

const CANOPY_STATIONS: readonly { readonly z: number; readonly rx: number; readonly baseY: number; readonly topY: number }[] = [
  { z: -1.86, rx: 0.44, baseY: 0.25, topY: 0.62 },
  { z: -1.60, rx: 0.72, baseY: 0.25, topY: 0.90 },
  { z: -1.16, rx: 0.80, baseY: 0.26, topY: 1.09 },
  { z: -0.68, rx: 0.80, baseY: 0.27, topY: 1.15 },
  { z: -0.46, rx: 0.76, baseY: 0.28, topY: 1.14 },
];

function buildCockpitCanopyGeometry(): THREE.BufferGeometry {
  const arcSegs = 10;
  const positions: number[] = [];
  const uvs: number[] = [];
  const centroid: Vec3 = [0, 0.35, -1.25];

  const ptAt = (idx: number, f: number): Vec3 => {
    const st = CANOPY_STATIONS[idx]!;
    // f in [0, 1] sweeps from -X sill across top crown to +X sill
    const ang = (1 - f) * Math.PI;
    const x = Math.cos(ang) * st.rx;
    const y = st.baseY + Math.sin(ang) * (st.topY - st.baseY);
    return [x, y, st.z];
  };

  for (let s = 0; s < CANOPY_STATIONS.length - 1; s++) {
    const u0 = s / (CANOPY_STATIONS.length - 1);
    const u1 = (s + 1) / (CANOPY_STATIONS.length - 1);
    for (let k = 0; k < arcSegs; k++) {
      const f0 = k / arcSegs;
      const f1 = (k + 1) / arcSegs;
      const p00 = ptAt(s, f0);
      const p01 = ptAt(s, f1);
      const p11 = ptAt(s + 1, f1);
      const p10 = ptAt(s + 1, f0);
      const v0 = 1 - Math.abs(f0 - 0.5) * 2;
      const v1 = 1 - Math.abs(f1 - 0.5) * 2;
      pushOutwardQuad(positions, uvs, p00, [u0, v0], p10, [u1, v0], p11, [u1, v1], p01, [u0, v1], centroid);
    }
    // Bottom sill closure
    const l0 = ptAt(s, 0);
    const r0 = ptAt(s, 1);
    const l1 = ptAt(s + 1, 0);
    const r1 = ptAt(s + 1, 1);
    pushOutwardQuad(positions, uvs, l0, [u0, 0], r0, [u0, 0], r1, [u1, 0], l1, [u1, 0], centroid);
  }

  // Front & back cap closures
  const fC: Vec3 = [0, 0.35, CANOPY_STATIONS[0]!.z];
  const bC: Vec3 = [0, 0.45, CANOPY_STATIONS[CANOPY_STATIONS.length - 1]!.z];
  for (let k = 0; k < arcSegs; k++) {
    const f0 = k / arcSegs;
    const f1 = (k + 1) / arcSegs;
    pushOutwardTri(positions, uvs, fC, [0.5, 0.5], ptAt(0, f0), [0.1, 0.5], ptAt(0, f1), [0.1, 0.8], centroid);
    pushOutwardTri(
      positions,
      uvs,
      bC,
      [0.5, 0.5],
      ptAt(CANOPY_STATIONS.length - 1, f1),
      [0.9, 0.8],
      ptAt(CANOPY_STATIONS.length - 1, f0),
      [0.9, 0.5],
      centroid,
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

function buildTailBoomGeometry(): THREE.BufferGeometry {
  const segs = 12;
  const rings = 5;
  const positions: number[] = [];
  const uvs: number[] = [];

  const ringPoint = (u: number, k: number): Vec3 => {
    const z = 1.44 + u * (3.92 - 1.44);
    const cy = 0.54 + u * (0.78 - 0.54);
    const rx = 0.42 + u * (0.15 - 0.42);
    const ry = 0.46 + u * (0.20 - 0.46);
    const a = (k / segs) * Math.PI * 2;
    return [Math.cos(a) * rx, cy + Math.sin(a) * ry, z];
  };

  for (let r = 0; r < rings; r++) {
    const u0 = r / rings;
    const u1 = (r + 1) / rings;
    const centroid: Vec3 = [0, 0.54 + ((u0 + u1) * 0.5) * 0.24, 1.44 + ((u0 + u1) * 0.5) * 2.48];
    for (let k = 0; k < segs; k++) {
      const v0 = k / segs;
      const v1 = (k + 1) / segs;
      const p00 = ringPoint(u0, k);
      const p01 = ringPoint(u0, k + 1);
      const p11 = ringPoint(u1, k + 1);
      const p10 = ringPoint(u1, k);
      pushOutwardQuad(positions, uvs, p00, [u0, v0], p10, [u1, v0], p11, [u1, v1], p01, [u0, v1], centroid);
    }
  }

  // Root & tip caps
  const tipC: Vec3 = [0, 0.78, 3.92];
  const tipCentroid: Vec3 = [0, 0.76, 3.6];
  const rootC: Vec3 = [0, 0.54, 1.44];
  const rootCentroid: Vec3 = [0, 0.56, 1.75];
  for (let k = 0; k < segs; k++) {
    pushOutwardTri(positions, uvs, tipC, [0.98, 0.5], ringPoint(1, k), [1, 0.2], ringPoint(1, k + 1), [1, 0.8], tipCentroid);
    pushOutwardTri(positions, uvs, rootC, [0.02, 0.5], ringPoint(0, k + 1), [0, 0.8], ringPoint(0, k), [0, 0.2], rootCentroid);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

function buildSweptFinGeometry(
  profileYZ: readonly Vec2[],
  halfThick: number,
  vMin: number,
  vMax: number,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];

  let sumY = 0;
  let sumZ = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < profileYZ.length; i++) {
    const [y, z] = profileYZ[i]!;
    sumY += y;
    sumZ += z;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const cy = sumY / profileYZ.length;
  const cz = sumZ / profileYZ.length;
  const centroid: Vec3 = [0, cy, cz];
  const spanY = Math.max(0.05, maxY - minY);
  const spanZ = Math.max(0.05, maxZ - minZ);

  const uvOf = (y: number, z: number): Vec2 => [
    clamp((z - minZ) / spanZ, 0.05, 0.95),
    vMin + clamp((y - minY) / spanY, 0.05, 0.95) * (vMax - vMin),
  ];

  // +X and -X side faces + perimeter edge ribbon
  const n = profileYZ.length;
  const cRight: Vec3 = [halfThick, cy, cz];
  const cLeft: Vec3 = [-halfThick, cy, cz];
  const cUv = uvOf(cy, cz);

  for (let i = 0; i < n; i++) {
    const [y0, z0] = profileYZ[i]!;
    const [y1, z1] = profileYZ[(i + 1) % n]!;
    const uv0 = uvOf(y0, z0);
    const uv1 = uvOf(y1, z1);

    const r0: Vec3 = [halfThick, y0, z0];
    const r1: Vec3 = [halfThick, y1, z1];
    const l0: Vec3 = [-halfThick, y0, z0];
    const l1: Vec3 = [-halfThick, y1, z1];

    pushOutwardTri(positions, uvs, cRight, cUv, r0, uv0, r1, uv1, centroid);
    pushOutwardTri(positions, uvs, cLeft, cUv, l1, uv1, l0, uv0, centroid);
    pushOutwardQuad(positions, uvs, l0, uv0, r0, uv0, r1, uv1, l1, uv1, centroid);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

function buildTaperedRotorBladeGeometry(lengthM: number, thicknessM: number): THREE.BufferGeometry {
  const stations = [
    { u: 0.0, r: 0.12, hw: 0.065 },
    { u: 0.35, r: lengthM * 0.38, hw: 0.115 },
    { u: 0.78, r: lengthM * 0.82, hw: 0.155 },
    { u: 0.96, r: lengthM * 0.96, hw: 0.135 },
    { u: 1.0, r: lengthM, hw: 0.055 },
  ] as const;
  const hy = thicknessM * 0.5;
  const positions: number[] = [];
  const uvs: number[] = [];

  for (let i = 0; i < stations.length - 1; i++) {
    const s0 = stations[i]!;
    const s1 = stations[i + 1]!;
    const centroid: Vec3 = [(s0.r + s1.r) * 0.5, 0, 0];

    const t0L: Vec3 = [s0.r, hy, -s0.hw];
    const t0R: Vec3 = [s0.r, hy, s0.hw];
    const t1R: Vec3 = [s1.r, hy, s1.hw];
    const t1L: Vec3 = [s1.r, hy, -s1.hw];

    const b0L: Vec3 = [s0.r, -hy, -s0.hw];
    const b0R: Vec3 = [s0.r, -hy, s0.hw];
    const b1R: Vec3 = [s1.r, -hy, s1.hw];
    const b1L: Vec3 = [s1.r, -hy, -s1.hw];

    // Top & bottom blade surfaces (u0 -> u1 runs along blade radius onto red/gold striped tip)
    pushOutwardQuad(positions, uvs, t0L, [s0.u, 0.08], t1L, [s1.u, 0.08], t1R, [s1.u, 0.92], t0R, [s0.u, 0.92], centroid);
    pushOutwardQuad(positions, uvs, b0R, [s0.u, 0.92], b1R, [s1.u, 0.92], b1L, [s1.u, 0.08], b0L, [s0.u, 0.08], centroid);
    // Leading & trailing edges
    pushOutwardQuad(positions, uvs, b0L, [s0.u, 0.08], b1L, [s1.u, 0.08], t1L, [s1.u, 0.2], t0L, [s0.u, 0.2], centroid);
    pushOutwardQuad(positions, uvs, t0R, [s0.u, 0.8], t1R, [s1.u, 0.8], b1R, [s1.u, 0.92], b0R, [s0.u, 0.92], centroid);
  }

  // Root & tip end caps
  const sRoot = stations[0]!;
  pushOutwardQuad(
    positions,
    uvs,
    [sRoot.r, -hy, sRoot.hw],
    [0, 0.9],
    [sRoot.r, -hy, -sRoot.hw],
    [0, 0.1],
    [sRoot.r, hy, -sRoot.hw],
    [0.05, 0.1],
    [sRoot.r, hy, sRoot.hw],
    [0.05, 0.9],
    [sRoot.r + 0.1, 0, 0],
  );
  const sTip = stations[stations.length - 1]!;
  pushOutwardQuad(
    positions,
    uvs,
    [sTip.r, -hy, -sTip.hw],
    [0.95, 0.1],
    [sTip.r, -hy, sTip.hw],
    [0.95, 0.9],
    [sTip.r, hy, sTip.hw],
    [1, 0.9],
    [sTip.r, hy, -sTip.hw],
    [1, 0.1],
    [sTip.r - 0.1, 0, 0],
  );

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

export interface FolkHelicopterGeometries {
  readonly fuselageGeo: THREE.BufferGeometry;
  readonly mainBladesGeo: THREE.BufferGeometry;
  readonly tailBladesGeo: THREE.BufferGeometry;
}

/**
 * Builds the complete sculpted 3D folk-art rescue helicopter geometry bundle (fuselage,
 * 4-blade decorated main rotor, and 4-blade tail rotor) with smoothed outline normals.
 */
export function buildFolkHelicopterGeometries(): FolkHelicopterGeometries {
  const parts: TexturedGeometryPart<FolkHeliTileName>[] = [];

  // 1. Rounded egg/teardrop painted cabin + panoramic aqua cockpit + dorsal cowling + rotor mast
  parts.push(
    { geometry: buildCabinLoftGeometry(), tile: 'cabinSide' },
    { geometry: buildCockpitCanopyGeometry(), tile: 'cockpitGlass' },
    {
      geometry: new THREE.BoxGeometry(0.1, 0.08, 1.34),
      tile: 'navyTrim',
      ty: 0.25,
      tz: -1.14,
      tx: -0.79,
    },
    {
      geometry: new THREE.BoxGeometry(0.1, 0.08, 1.34),
      tile: 'navyTrim',
      ty: 0.25,
      tz: -1.14,
      tx: 0.79,
    },
    // Dorsal folk-teal & red engine cowling + stepped red rotor mast dome & shaft
    {
      geometry: new THREE.CylinderGeometry(0.42, 0.52, 1.48, 10, 1, false),
      tile: 'engineCowling',
      groupTiles: { 0: { tile: 'engineCowling', swapUV: true }, 1: 'mastRed', 2: 'mastRed' },
      ty: 1.24,
      tz: 0.08,
      rx: Math.PI * 0.5,
      sy: 1,
      sx: 1.15,
      sz: 0.62,
    },
    {
      geometry: new THREE.CylinderGeometry(0.26, 0.34, 0.18, 12),
      tile: 'mastRed',
      ty: 1.56,
      tz: -0.02,
    },
    {
      geometry: new THREE.CylinderGeometry(0.08, 0.09, 0.28, 8),
      tile: 'navyTrim',
      ty: 1.78,
      tz: -0.02,
    },
  );

  // 2. Side rescue doorways, orange-gold winch spools & circular portholes on BOTH -X and +X flanks
  for (const side of [-1, 1] as const) {
    const flipSide = side < 0;
    // Door frame bezel (Prussian-navy) + open navy doorway interior with window & rescue pack
    parts.push(
      {
        geometry: new THREE.BoxGeometry(0.08, 1.0, 0.72),
        tile: 'navyTrim',
        tx: side * 0.84,
        ty: 0.42,
        tz: 0.02,
      },
      {
        geometry: new THREE.BoxGeometry(0.04, 0.9, 0.62),
        tile: 'doorInterior',
        flipU: flipSide,
        tx: side * 0.868,
        ty: 0.42,
        tz: 0.02,
      },
      // Orange coiled rescue cable spool tucked clearly inside doorway
      {
        geometry: new THREE.CylinderGeometry(0.11, 0.11, 0.22, 10),
        tile: 'winchSpool',
        tx: side * 0.86,
        ty: 0.28,
        tz: -0.06,
        rx: Math.PI * 0.5,
      },
      // Circular porthole bezel + crisp sky-white window
      {
        geometry: new THREE.CylinderGeometry(0.24, 0.24, 0.07, 14),
        tile: 'navyTrim',
        tx: side * 0.82,
        ty: 0.58,
        tz: 0.66,
        rz: Math.PI * 0.5,
      },
      {
        geometry: new THREE.CylinderGeometry(0.18, 0.18, 0.085, 14),
        tile: 'porthole',
        tx: side * 0.822,
        ty: 0.58,
        tz: 0.66,
        rz: Math.PI * 0.5,
      },
    );
  }

  // 3. Tapered folk-banded tail boom + swept upper yellow & lower red vertical fins
  parts.push(
    {
      geometry: buildTailBoomGeometry(),
      tile: 'tailBoom',
    },
    {
      geometry: buildSweptFinGeometry(
        [
          [0.72, 3.38],
          [1.48, 4.18],
          [1.36, 4.38],
          [0.72, 3.96],
        ],
        0.075,
        0.55,
        0.95,
      ),
      tile: 'tailFin',
    },
    {
      geometry: buildSweptFinGeometry(
        [
          [0.74, 3.55],
          [0.74, 3.98],
          [0.24, 3.96],
          [0.32, 3.68],
        ],
        0.065,
        0.05,
        0.45,
      ),
      tile: 'tailFin',
    },
  );

  // 4. Curved Prussian-navy landing skids (flat runners + rounded upturned front sleigh tips + struts)
  const skidTipPts: readonly [number, number][] = [
    [-1.28, -0.82],
    [-1.48, -0.80],
    [-1.65, -0.70],
    [-1.78, -0.52],
  ];
  for (const side of [-1, 1] as const) {
    const sx = side * 0.86;
    // Main flat skid tube
    parts.push({
      geometry: new THREE.CylinderGeometry(0.058, 0.058, 2.48, 8),
      tile: 'navyTrim',
      tx: sx,
      ty: -0.82,
      tz: -0.04,
      rx: Math.PI * 0.5,
    });
    // Rounded upturned nose ski tip segments
    for (let k = 0; k < skidTipPts.length - 1; k++) {
      const [z0, y0] = skidTipPts[k]!;
      const [z1, y1] = skidTipPts[k + 1]!;
      const dz = z1 - z0;
      const dy = y1 - y0;
      const segLen = Math.hypot(dz, dy);
      const tilt = Math.atan2(dy, -dz);
      parts.push({
        geometry: new THREE.CylinderGeometry(0.054, 0.056, segLen + 0.04, 8),
        tile: 'navyTrim',
        tx: sx,
        ty: (y0 + y1) * 0.5,
        tz: (z0 + z1) * 0.5,
        rx: Math.PI * 0.5 + tilt,
      });
    }
    // Fore & aft angled landing struts joining runner into cabin belly
    for (const sz of [-0.72, 0.62] as const) {
      parts.push({
        geometry: new THREE.CylinderGeometry(0.048, 0.048, 0.68, 7),
        tile: 'navyTrim',
        tx: side * 0.72,
        ty: -0.54,
        tz: sz,
        rz: side * 0.42,
      });
    }
  }

  const fuselageGeo = buildMergedTexturedGeometry(
    parts,
    FOLK_HELI_ATLAS_TILES,
    'FolkHeliFuselageGeo',
    true,
  );

  // 5. 4-Blade Decorated Main Rotor & Red Center Hub Cap
  const mainBladeSpec: TileMappingSpec<FolkHeliTileName> = { tile: 'rotorBlade' };
  const mainParts: TexturedGeometryPart<FolkHeliTileName>[] = [
    {
      geometry: new THREE.SphereGeometry(0.18, 12, 8),
      tile: 'mastRed',
      sy: 0.72,
      ty: 0.04,
    },
  ];
  for (let b = 0; b < 4; b++) {
    mainParts.push({
      geometry: buildTaperedRotorBladeGeometry(2.8, 0.048),
      tile: mainBladeSpec.tile,
      ry: (b * Math.PI) / 2,
    });
  }
  const mainBladesGeo = buildMergedTexturedGeometry(
    mainParts,
    FOLK_HELI_ATLAS_TILES,
    'FolkHeliMainBladesGeo',
    true,
  );

  // 6. 4-Blade Tail Rotor in YZ plane (+X outward) with golden center cap
  const tailParts: TexturedGeometryPart<FolkHeliTileName>[] = [
    {
      geometry: new THREE.CylinderGeometry(0.085, 0.085, 0.09, 10),
      tile: 'mastRed',
      rz: Math.PI * 0.5,
    },
  ];
  for (let b = 0; b < 4; b++) {
    tailParts.push({
      geometry: buildTaperedRotorBladeGeometry(0.56, 0.032),
      tile: 'rotorBlade',
      rz: Math.PI * 0.5,
      rx: (b * Math.PI) / 2,
    });
  }
  const tailBladesGeo = buildMergedTexturedGeometry(
    tailParts,
    FOLK_HELI_ATLAS_TILES,
    'FolkHeliTailBladesGeo',
    true,
  );

  return { fuselageGeo, mainBladesGeo, tailBladesGeo };
}
