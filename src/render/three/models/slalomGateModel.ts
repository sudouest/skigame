import * as THREE from 'three';
import { clamp } from '../../../core/math';
import type { GraphicsUtils } from '../graphicsUtils';
import {
  buildSmoothOutlineVertexShader,
  SMOOTH_OUTLINE_FRAGMENT_SHADER,
} from '../outlineShader';
import type { SharedToonMaterials } from '../toonMaterials';
import {
  buildMergedTexturedGeometry,
  createProceduralCanvasTexture,
  makeAtlasTile,
  paintAtlasTile as paintTile,
  type AtlasTileRect,
  type TexturedGeometryPart,
} from './proceduralModelUtils';

export const SLALOM_GATE_ATLAS_SIZE = 1024;
export const SLALOM_POLE_BASE_Y = -1.1;
export const SLALOM_POLE_HINGE_Y = 0.06;
export const SLALOM_POLE_MAX_BEND_RAD = 1.70;
export const SLALOM_POLE_TOP_Y = 2.95;
export const SLALOM_POLE_OUTWARD_LEAN_RAD = 0.068;
export const SLALOM_PENNANT_LENGTH_M = 1.62;
export const SLALOM_PENNANT_BOX_HEIGHT_M = 1.08;

export const COPING_MARKER_BASE_Y = -0.85;
export const COPING_MARKER_TOP_Y = 1.56;
export const COPING_MARKER_OUTWARD_LEAN_RAD = 0.045;
export const COPING_MARKER_PENNANT_LENGTH_M = 1.06;
export const COPING_MARKER_PENNANT_BOX_HEIGHT_M = 0.56;

export type SlalomGateTileName =
  | 'woodPost'
  | 'woodTrim'
  | 'woodFinial'
  | 'snowCap'
  | 'sunBanner'
  | 'bannerEdge';
export type SlalomGateAtlasTile = AtlasTileRect;

export const SLALOM_GATE_ATLAS_TILES: Readonly<Record<SlalomGateTileName, SlalomGateAtlasTile>> = {
  woodPost: makeAtlasTile(0, 0, 512, 512, SLALOM_GATE_ATLAS_SIZE, 4),
  woodTrim: makeAtlasTile(512, 0, 256, 256, SLALOM_GATE_ATLAS_SIZE, 4),
  woodFinial: makeAtlasTile(768, 0, 256, 256, SLALOM_GATE_ATLAS_SIZE, 4),
  snowCap: makeAtlasTile(512, 256, 512, 256, SLALOM_GATE_ATLAS_SIZE, 4),
  sunBanner: makeAtlasTile(0, 512, 768, 512, SLALOM_GATE_ATLAS_SIZE, 4),
  bannerEdge: makeAtlasTile(768, 512, 256, 512, SLALOM_GATE_ATLAS_SIZE, 4),
};

/**
 * Evaluates the normalized vertical bounds `[botTy, topTy]` in `[0, 1]` along the
 * wavy tapered smiling-sun pennant silhouette for `u` in `[0, 1]`.
 */
export function evalSlalomPennantBounds(
  u: number,
): { readonly topTy: number; readonly botTy: number } {
  const t = u < 0 ? 0 : u > 1 ? 1 : u;
  const taper = 1 - t * t * (1.8 - 0.8 * t);
  const halfH = 0.016 + 0.424 * taper;
  const midTy = 0.5 + 0.028 * Math.sin(t * Math.PI * 1.6 - 0.35) * t;
  return {
    topTy: midTy + halfH,
    botTy: midTy - halfH,
  };
}

/**
 * Maps signed lateral weather wind speed (m/s) into a normalized `[0, 1]` flutter boost
 * (`0` in sunny 1.5 m/s, `~0.27` in crisp mountain 4.5 m/s, `1` in blizzard 12.5 m/s).
 */
export function computeSlalomWindStrength(windLateral: number): number {
  if (!Number.isFinite(windLateral)) return 0;
  return clamp((Math.abs(windLateral) - 1.5) / 11.0, 0, 1);
}

/**
 * Evaluates the lively travelling wind-flutter offset `(dx, dy, dz)` and longitudinal
 * slope `dZdx` for a pennant vertex `(u, ty)`. Strictly pinned (`0`) for `u <= 0.05`.
 */
export function evaluateSlalomFlagOffset(
  u: number,
  ty: number,
  phase: number,
  windPhase: number,
  windStrength: number,
  speedScale = 1,
): { readonly dx: number; readonly dy: number; readonly dz: number; readonly dZdx: number } {
  const fw = clamp((u - 0.05) / 0.95, 0, 1);
  const fMask = fw * (0.35 + 0.65 * fw);
  if (fMask <= 1e-4) {
    return { dx: 0, dy: 0, dz: 0, dZdx: 0 };
  }
  const safeSpeed = Number.isFinite(speedScale) && speedScale > 0 ? speedScale : 1;
  const localWindPhase = windPhase * safeSpeed;
  const ampScale = 1 + 0.55 * clamp(windStrength, 0, 1);
  const p1 = localWindPhase + phase - fw * 5.8;
  const p2 = localWindPhase * 1.75 + phase * 1.37 - fw * 10.2 + (ty - 0.5) * 1.6;
  const p3 = localWindPhase + phase * 0.85 - fw * 4.6 + 0.7;
  const s1 = Math.sin(p1);
  const s2 = Math.sin(p2);
  const dz = (0.19 * s1 + 0.065 * s2) * fMask * ampScale;
  const dy = (0.155 * Math.sin(p3) + 0.048 * s2) * fMask * ampScale;
  const dx = (-0.075 * (0.5 + 0.5 * s1) + 0.024 * Math.cos(p2)) * fMask * ampScale;
  const dZdx =
    ((-5.8 * 0.19 * Math.cos(p1) - 10.2 * 0.065 * Math.cos(p2)) * fMask * ampScale) / 1.54;
  return { dx, dy, dz, dZdx };
}

/**
 * Evaluates pole-local spring-back bend rotation about `SLALOM_POLE_HINGE_Y` in the vertical
 * plane containing horizontal bend vector `(bendX, bendZ)` (radians). Grounded vertices
 * (`flex <= 0.5`) and tiny angles remain unchanged.
 */
export function evaluateSlalomPoleBend(
  px: number,
  py: number,
  pz: number,
  flex: number,
  bendX: number,
  bendZ: number,
): { readonly x: number; readonly y: number; readonly z: number } {
  if (flex <= 0.5) return { x: px, y: py, z: pz };
  const rawAngle = Math.hypot(bendX, bendZ);
  if (rawAngle <= 1e-4) return { x: px, y: py, z: pz };
  const theta = clamp(rawAngle, 0, SLALOM_POLE_MAX_BEND_RAD);
  const dx = bendX / rawAngle;
  const dz = bendZ / rawAngle;
  const c = Math.cos(theta);
  const s = Math.sin(theta);

  const rx = px;
  const ry = py - SLALOM_POLE_HINGE_Y;
  const rz = pz;
  const along = rx * dx + rz * dz;
  const perpX = rx - dx * along;
  const perpZ = rz - dz * along;
  const rAlong = along * c + ry * s;
  const rY = -along * s + ry * c;
  return {
    x: perpX + dx * rAlong,
    y: rY + SLALOM_POLE_HINGE_Y,
    z: perpZ + dz * rAlong,
  };
}

export const SLALOM_FLAG_FLUTTER_PARS_GLSL = /* glsl */ `
attribute vec2 aFlagWave;
attribute float aPoleFlex;
#ifdef USE_INSTANCING
  attribute vec2 aFlagPhase;
  attribute vec2 aPoleBend;
#endif
uniform float uFlagWindPhase;
uniform float uFlagWindStrength;

void applySlalomPoleBend(inout vec3 p, inout vec3 n, float flex, vec2 bend) {
  if (flex <= 0.5) return;
  float rawAngle = length(bend);
  if (rawAngle <= 1e-4) return;
  float theta = clamp(rawAngle, 0.0, ${SLALOM_POLE_MAX_BEND_RAD.toFixed(4)});
  vec2 dir = bend / rawAngle;
  float c = cos(theta);
  float s = sin(theta);

  vec3 rel = vec3(p.x, p.y - ${SLALOM_POLE_HINGE_Y.toFixed(4)}, p.z);
  float along = rel.x * dir.x + rel.z * dir.y;
  vec2 perp = rel.xz - dir * along;
  float rAlong = along * c + rel.y * s;
  float rY = -along * s + rel.y * c;
  p = vec3(perp.x + dir.x * rAlong, rY + ${SLALOM_POLE_HINGE_Y.toFixed(4)}, perp.y + dir.y * rAlong);

  float nAlong = n.x * dir.x + n.z * dir.y;
  vec2 nPerp = n.xz - dir * nAlong;
  float rnAlong = nAlong * c + n.y * s;
  float rnY = -nAlong * s + n.y * c;
  n = normalize(vec3(nPerp.x + dir.x * rnAlong, rnY, nPerp.y + dir.y * rnAlong));
}

void applySlalomPoleBendPosOnly(inout vec3 p, float flex, vec2 bend) {
  if (flex <= 0.5) return;
  float rawAngle = length(bend);
  if (rawAngle <= 1e-4) return;
  float theta = clamp(rawAngle, 0.0, ${SLALOM_POLE_MAX_BEND_RAD.toFixed(4)});
  vec2 dir = bend / rawAngle;
  float c = cos(theta);
  float s = sin(theta);

  vec3 rel = vec3(p.x, p.y - ${SLALOM_POLE_HINGE_Y.toFixed(4)}, p.z);
  float along = rel.x * dir.x + rel.z * dir.y;
  vec2 perp = rel.xz - dir * along;
  float rAlong = along * c + rel.y * s;
  float rY = -along * s + rel.y * c;
  p = vec3(perp.x + dir.x * rAlong, rY + ${SLALOM_POLE_HINGE_Y.toFixed(4)}, perp.y + dir.y * rAlong);
}

vec3 computeSlalomFlagOffset(vec2 flagWave, vec2 flagAnim, out float dZdx) {
  float fw = clamp((flagWave.x - 0.05) / 0.95, 0.0, 1.0);
  float fMask = fw * (0.35 + 0.65 * fw);
  if (fMask <= 1e-4) {
    dZdx = 0.0;
    return vec3(0.0);
  }
  float localWindPhase = uFlagWindPhase * flagAnim.y;
  float ampScale = 1.0 + 0.55 * clamp(uFlagWindStrength, 0.0, 1.0);
  float p1 = localWindPhase + flagAnim.x - fw * 5.8;
  float p2 = localWindPhase * 1.75 + flagAnim.x * 1.37 - fw * 10.2 + (flagWave.y - 0.5) * 1.6;
  float p3 = localWindPhase + flagAnim.x * 0.85 - fw * 4.6 + 0.7;
  float s1 = sin(p1);
  float s2 = sin(p2);
  float dz = (0.19 * s1 + 0.065 * s2) * fMask * ampScale;
  float dy = (0.155 * sin(p3) + 0.048 * s2) * fMask * ampScale;
  float dx = (-0.075 * (0.5 + 0.5 * s1) + 0.024 * cos(p2)) * fMask * ampScale;
  dZdx = ((-5.8 * 0.19 * cos(p1) - 10.2 * 0.065 * cos(p2)) * fMask * ampScale) / 1.54;
  return vec3(dx, dy, dz);
}
`;

function drawWoodKnot(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
): void {
  ctx.save();
  ctx.strokeStyle = '#3c1b09';
  ctx.lineWidth = 3;
  for (const scale of [1.0, 0.65, 0.34]) {
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx * scale, ry * scale, 0.04, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function paintWoodPostTile(ctx: CanvasRenderingContext2D, t: AtlasTileRect): void {
  paintTile(ctx, t, (tile) => {
    // Periodic horizontal gradient so u=0 and u=1 cylinder seams match smoothly
    const grad = ctx.createLinearGradient(tile.px, tile.py, tile.px + tile.pw, tile.py);
    grad.addColorStop(0, '#8d5123');
    grad.addColorStop(0.22, '#b8763e');
    grad.addColorStop(0.5, '#965726');
    grad.addColorStop(0.78, '#b5733b');
    grad.addColorStop(1, '#8d5123');
    ctx.fillStyle = grad;
    ctx.fillRect(tile.px, tile.py, tile.pw, tile.ph);

    // Subtle warm cinnamon highlight streaks
    ctx.strokeStyle = 'rgba(205, 141, 80, 0.42)';
    ctx.lineWidth = 4;
    for (let i = 0; i < 9; i++) {
      const x = tile.px + 28 + i * 54;
      const bow = i % 2 === 0 ? 11 : -11;
      ctx.beginPath();
      ctx.moveTo(x, tile.py);
      ctx.bezierCurveTo(
        x + bow,
        tile.py + tile.ph * 0.33,
        x - bow,
        tile.py + tile.ph * 0.66,
        x,
        tile.py + tile.ph,
      );
      ctx.stroke();
    }

    // Hand-drawn dark walnut woodgrain curves staying away from x=0/pw edges
    ctx.strokeStyle = '#401e0a';
    ctx.lineWidth = 3.2;
    for (let i = 0; i < 11; i++) {
      const x = tile.px + 20 + i * 47;
      const bow = (i % 3 === 0 ? 13 : -9) * (i % 2 === 0 ? 1 : -1);
      ctx.beginPath();
      ctx.moveTo(x, tile.py);
      ctx.bezierCurveTo(
        x + bow,
        tile.py + tile.ph * 0.34,
        x - bow * 0.85,
        tile.py + tile.ph * 0.68,
        x,
        tile.py + tile.ph,
      );
      ctx.stroke();
    }

    // Concentric wood knots placed away from the u=0/1 seam
    drawWoodKnot(ctx, tile.px + tile.pw * 0.16, tile.py + tile.ph * 0.38, 12, 30);
    drawWoodKnot(ctx, tile.px + tile.pw * 0.52, tile.py + tile.ph * 0.64, 13, 34);
    drawWoodKnot(ctx, tile.px + tile.pw * 0.84, tile.py + tile.ph * 0.34, 11, 28);

    // Fine vertical bark check splits
    ctx.strokeStyle = '#2f1506';
    ctx.lineWidth = 2.4;
    for (const [fx, fy0, fy1] of [
      [0.29, 0.14, 0.36],
      [0.68, 0.18, 0.44],
      [0.39, 0.58, 0.84],
    ] as const) {
      const x = tile.px + tile.pw * fx;
      ctx.beginPath();
      ctx.moveTo(x, tile.py + tile.ph * fy0);
      ctx.lineTo(x + 3, tile.py + tile.ph * fy1);
      ctx.stroke();
    }
  });
}

function paintWoodTrimTile(ctx: CanvasRenderingContext2D, t: AtlasTileRect): void {
  paintTile(ctx, t, (tile) => {
    const woodGrad = ctx.createLinearGradient(tile.px, tile.py, tile.px + tile.pw, tile.py);
    woodGrad.addColorStop(0, '#874c20');
    woodGrad.addColorStop(0.25, '#b2703a');
    woodGrad.addColorStop(0.5, '#915424');
    woodGrad.addColorStop(0.75, '#af6e38');
    woodGrad.addColorStop(1, '#874c20');
    ctx.fillStyle = woodGrad;
    ctx.fillRect(tile.px, tile.py, tile.pw, tile.ph);

    // Subtle vertical grain under the decorative bands
    ctx.strokeStyle = 'rgba(62, 30, 10, 0.45)';
    ctx.lineWidth = 2.5;
    for (let i = 0; i < 6; i++) {
      const x = tile.px + 22 + i * 42;
      ctx.beginPath();
      ctx.moveTo(x, tile.py);
      ctx.lineTo(x + (i % 2 === 0 ? 4 : -4), tile.py + tile.ph);
      ctx.stroke();
    }

    // Top and bottom carved ink grooves
    ctx.strokeStyle = '#361909';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(tile.px, tile.py + 12);
    ctx.lineTo(tile.px + tile.pw, tile.py + 12);
    ctx.moveTo(tile.px, tile.py + tile.ph - 12);
    ctx.lineTo(tile.px + tile.pw, tile.py + tile.ph - 12);
    ctx.stroke();

    // Two bold horizontal golden-ochre decorative bands matching concept art
    for (const [yStartFrac, yEndFrac] of [
      [0.24, 0.41],
      [0.59, 0.76],
    ] as const) {
      const by = tile.py + tile.ph * yStartFrac;
      const bh = tile.ph * (yEndFrac - yStartFrac);
      const bandGrad = ctx.createLinearGradient(tile.px, by, tile.px, by + bh);
      bandGrad.addColorStop(0, '#f4c55b');
      bandGrad.addColorStop(0.5, '#dc9b2d');
      bandGrad.addColorStop(1, '#b6741a');
      ctx.fillStyle = bandGrad;
      ctx.fillRect(tile.px, by, tile.pw, bh);

      ctx.strokeStyle = '#3b1c0a';
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.moveTo(tile.px, by);
      ctx.lineTo(tile.px + tile.pw, by);
      ctx.moveTo(tile.px, by + bh);
      ctx.lineTo(tile.px + tile.pw, by + bh);
      ctx.stroke();
    }
  });
}

function paintWoodFinialTile(ctx: CanvasRenderingContext2D, t: AtlasTileRect): void {
  paintTile(ctx, t, (tile) => {
    const cx = tile.px + tile.pw * 0.5;
    const cy = tile.py + tile.ph * 0.44;
    const rad = ctx.createRadialGradient(cx, cy, 12, cx, cy, tile.pw * 0.64);
    rad.addColorStop(0, '#c68446');
    rad.addColorStop(0.55, '#9f602c');
    rad.addColorStop(1, '#663615');
    ctx.fillStyle = rad;
    ctx.fillRect(tile.px, tile.py, tile.pw, tile.ph);

    ctx.strokeStyle = '#47220c';
    ctx.lineWidth = 3;
    for (let i = 0; i < 6; i++) {
      const y = tile.py + 28 + i * 38;
      ctx.beginPath();
      ctx.moveTo(tile.px, y);
      ctx.quadraticCurveTo(cx, y + (i % 2 === 0 ? 14 : -12), tile.px + tile.pw, y);
      ctx.stroke();
    }
  });
}

function paintSnowCapTile(ctx: CanvasRenderingContext2D, t: AtlasTileRect): void {
  paintTile(ctx, t, (tile) => {
    // CanvasTexture flipY = true: top of tile maps to v = 1 (snow dome), bottom to v = 0 (underside)
    const grad = ctx.createLinearGradient(tile.px, tile.py, tile.px, tile.py + tile.ph);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.48, '#ffffff');
    grad.addColorStop(0.72, '#eef6fc');
    grad.addColorStop(0.88, '#cfe3f5');
    grad.addColorStop(1, '#b2cde6');
    ctx.fillStyle = grad;
    ctx.fillRect(tile.px, tile.py, tile.pw, tile.ph);

    ctx.strokeStyle = '#c2daf0';
    ctx.lineWidth = 5;
    for (const [sx, sy, sw] of [
      [0.1, 0.72, 0.34],
      [0.52, 0.76, 0.38],
      [0.24, 0.88, 0.44],
    ] as const) {
      const x0 = tile.px + tile.pw * sx;
      const y0 = tile.py + tile.ph * sy;
      const w = tile.pw * sw;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(x0 + w * 0.5, y0 - 12, x0 + w, y0 + 2);
      ctx.stroke();
    }

    ctx.strokeStyle = '#9ebcd9';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(tile.px, tile.py + tile.ph * 0.9);
    for (let i = 1; i <= 16; i++) {
      const f = i / 16;
      const x = tile.px + f * tile.pw;
      const y = tile.py + tile.ph * 0.9 + Math.sin(f * Math.PI * 6) * 7;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  });
}

interface Pt2D {
  readonly x: number;
  readonly y: number;
}

function segmentIntersect2D(a: Pt2D, b: Pt2D, c: Pt2D, d: Pt2D): Pt2D | null {
  const rX = b.x - a.x;
  const rY = b.y - a.y;
  const sX = d.x - c.x;
  const sY = d.y - c.y;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < 1e-6) return null;
  const qpx = c.x - a.x;
  const qpy = c.y - a.y;
  const t = (qpx * sY - qpy * sX) / denom;
  const u = (qpx * rY - qpy * rX) / denom;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
    return { x: a.x + t * rX, y: a.y + t * rY };
  }
  return null;
}

function drawSmilingSunEmblem(
  ctx: CanvasRenderingContext2D,
  sunCx: number,
  sunCy: number,
): void {
  const ink = '#54200d';
  const baseR = 50;
  const faceR = 54;

  // 16 alternating sinuous flame-shaped rays
  for (let i = 0; i < 16; i++) {
    const angle = (i / 16) * Math.PI * 2 - Math.PI * 0.5;
    const isLong = i % 2 === 0;
    const tipR = isLong ? 112 : 90;
    const baseHalfAng = 0.145;
    const sway = (isLong ? 12 : -9) * (i % 4 < 2 ? 1 : -1);

    const dirX = Math.cos(angle);
    const dirY = Math.sin(angle);
    const perpX = -dirY;
    const perpY = dirX;

    const bLx = sunCx + Math.cos(angle - baseHalfAng) * baseR;
    const bLy = sunCy + Math.sin(angle - baseHalfAng) * baseR;
    const bRx = sunCx + Math.cos(angle + baseHalfAng) * baseR;
    const bRy = sunCy + Math.sin(angle + baseHalfAng) * baseR;
    const tipX = sunCx + dirX * tipR + perpX * (sway * 0.45);
    const tipY = sunCy + dirY * tipR + perpY * (sway * 0.45);

    const raySpan = tipR - baseR;
    const mid1R = baseR + raySpan * 0.38;
    const mid2R = baseR + raySpan * 0.72;

    ctx.beginPath();
    ctx.moveTo(bLx, bLy);
    ctx.bezierCurveTo(
      sunCx + dirX * mid1R - perpX * (7.5 - sway * 0.4),
      sunCy + dirY * mid1R - perpY * (7.5 - sway * 0.4),
      sunCx + dirX * mid2R + perpX * (sway * 0.7 - 2),
      sunCy + dirY * mid2R + perpY * (sway * 0.7 - 2),
      tipX,
      tipY,
    );
    ctx.bezierCurveTo(
      sunCx + dirX * mid2R + perpX * (sway * 0.7 + 2),
      sunCy + dirY * mid2R + perpY * (sway * 0.7 + 2),
      sunCx + dirX * mid1R + perpX * (7.5 + sway * 0.4),
      sunCy + dirY * mid1R + perpY * (7.5 + sway * 0.4),
      bRx,
      bRy,
    );
    ctx.closePath();

    const rayGrad = ctx.createRadialGradient(sunCx, sunCy, baseR * 0.85, sunCx, sunCy, tipR);
    rayGrad.addColorStop(0, '#ea8d17');
    rayGrad.addColorStop(0.55, '#f9be2e');
    rayGrad.addColorStop(1, '#ffd445');
    ctx.fillStyle = rayGrad;
    ctx.fill();

    ctx.strokeStyle = ink;
    ctx.lineWidth = 4.2;
    ctx.stroke();
  }

  // Sun disc face
  const faceGrad = ctx.createRadialGradient(
    sunCx,
    sunCy - faceR * 0.18,
    faceR * 0.14,
    sunCx,
    sunCy,
    faceR,
  );
  faceGrad.addColorStop(0, '#ffef8f');
  faceGrad.addColorStop(0.62, '#ffd347');
  faceGrad.addColorStop(1, '#eda122');

  ctx.fillStyle = faceGrad;
  ctx.beginPath();
  ctx.arc(sunCx, sunCy, faceR, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = ink;
  ctx.lineWidth = 4.8;
  ctx.stroke();

  // Warm symmetric cheek blushes
  ctx.fillStyle = 'rgba(235, 114, 42, 0.28)';
  ctx.beginPath();
  ctx.ellipse(sunCx - 26, sunCy + 9, 9.5, 6, 0, 0, Math.PI * 2);
  ctx.ellipse(sunCx + 26, sunCy + 9, 9.5, 6, 0, 0, Math.PI * 2);
  ctx.fill();

  // Symmetric joyful facial features (mirrors identically on left & right gate poles)
  const featureInk = '#4a1b0a';
  ctx.strokeStyle = featureInk;
  ctx.fillStyle = featureInk;
  ctx.lineCap = 'round';

  // Delicate symmetric arched eyebrows
  ctx.lineWidth = 2.8;
  for (const side of [-1, 1] as const) {
    const ex = sunCx + side * 18;
    ctx.beginPath();
    ctx.moveTo(ex - side * 8, sunCy - 14);
    ctx.quadraticCurveTo(ex, sunCy - 19, ex + side * 8, sunCy - 14);
    ctx.stroke();
  }

  // Happy closed crescent-arch eyes
  ctx.lineWidth = 3.8;
  for (const side of [-1, 1] as const) {
    const ex = sunCx + side * 18;
    ctx.beginPath();
    ctx.arc(ex, sunCy - 1, 9.2, Math.PI * 1.16, Math.PI * 1.84);
    ctx.stroke();
  }

  // Small symmetric nose bridge
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(sunCx, sunCy + 3, 3.6, Math.PI * 0.15, Math.PI * 0.85);
  ctx.stroke();

  // Warm joyful smile with subtle corner dimple ticks
  ctx.lineWidth = 3.8;
  ctx.beginPath();
  ctx.arc(sunCx, sunCy + 7, 15.5, Math.PI * 0.18, Math.PI * 0.82);
  ctx.stroke();

  ctx.lineWidth = 2.6;
  for (const side of [-1, 1] as const) {
    const dx = sunCx + side * 13.5;
    const dy = sunCy + 15.5;
    ctx.beginPath();
    ctx.moveTo(dx - side * 2, dy + 2.5);
    ctx.lineTo(dx + side * 2.5, dy - 1.5);
    ctx.stroke();
  }
}

interface PennantTileFrame {
  readonly toX: (tx: number) => number;
  readonly toY: (ty: number) => number;
  readonly steps: number;
  readonly topOuter: readonly Pt2D[];
  readonly botOuter: readonly Pt2D[];
  readonly topInnerRaw: readonly Pt2D[];
  readonly botInnerRaw: readonly Pt2D[];
  readonly tipCutoffIdx: number;
  readonly tipInnerPt: Pt2D;
  readonly traceInnerPath: (ctx: CanvasRenderingContext2D) => void;
  readonly strokeBorders: (
    ctx: CanvasRenderingContext2D,
    innerColor: string,
    outerColor: string,
  ) => void;
}

function buildPennantTileFrame(tile: AtlasTileRect, insetPx: number): PennantTileFrame {
  const pad = 4;
  const innerX = tile.px + pad;
  const innerW = tile.pw - pad * 2;
  const innerY = tile.py + pad;
  const innerH = tile.ph - pad * 2;
  const toX = (tx: number): number => innerX + tx * innerW;
  const toY = (ty: number): number => innerY + (1 - ty) * innerH;

  const steps = 40;
  const topOuter: Pt2D[] = [];
  const botOuter: Pt2D[] = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const b = evalSlalomPennantBounds(u);
    topOuter.push({ x: toX(u), y: toY(b.topTy) });
    botOuter.push({ x: toX(u), y: toY(b.botTy) });
  }

  // Inward normal-offset inner contour (flush at u=0 pole edge, meeting cleanly at sharp tip)
  const topInnerRaw: Pt2D[] = [];
  const botInnerRaw: Pt2D[] = [];
  for (let i = 0; i <= steps; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(steps, i + 1);

    const tdx = topOuter[i1]!.x - topOuter[i0]!.x;
    const tdy = topOuter[i1]!.y - topOuter[i0]!.y;
    const tLen = Math.hypot(tdx, tdy) || 1;
    const tnx = -tdy / tLen;
    const tny = tdx / tLen;

    const bdx = botOuter[i1]!.x - botOuter[i0]!.x;
    const bdy = botOuter[i1]!.y - botOuter[i0]!.y;
    const bLen = Math.hypot(bdx, bdy) || 1;
    const bnx = bdy / bLen;
    const bny = -bdx / bLen;

    topInnerRaw.push({
      x: i === 0 ? toX(0) : Math.max(toX(0), topOuter[i]!.x + tnx * insetPx),
      y: topOuter[i]!.y + tny * insetPx,
    });
    botInnerRaw.push({
      x: i === 0 ? toX(0) : Math.max(toX(0), botOuter[i]!.x + bnx * insetPx),
      y: botOuter[i]!.y + bny * insetPx,
    });
  }

  let tipCutoffIdx = steps;
  let tipInnerPt: Pt2D = {
    x: topInnerRaw[steps]!.x,
    y: (topInnerRaw[steps]!.y + botInnerRaw[steps]!.y) * 0.5,
  };
  for (let i = 0; i < steps; i++) {
    const hit = segmentIntersect2D(
      topInnerRaw[i]!,
      topInnerRaw[i + 1]!,
      botInnerRaw[i]!,
      botInnerRaw[i + 1]!,
    );
    if (hit) {
      tipCutoffIdx = i;
      tipInnerPt = hit;
      break;
    }
    if (topInnerRaw[i + 1]!.y >= botInnerRaw[i + 1]!.y) {
      tipCutoffIdx = i;
      tipInnerPt = {
        x: (topInnerRaw[i]!.x + topInnerRaw[i + 1]!.x) * 0.5,
        y: (topInnerRaw[i]!.y + botInnerRaw[i]!.y) * 0.5,
      };
      break;
    }
  }

  const traceInnerPath = (ctx: CanvasRenderingContext2D): void => {
    ctx.beginPath();
    ctx.moveTo(topInnerRaw[0]!.x, topInnerRaw[0]!.y);
    for (let i = 1; i <= tipCutoffIdx; i++) {
      ctx.lineTo(topInnerRaw[i]!.x, topInnerRaw[i]!.y);
    }
    ctx.lineTo(tipInnerPt.x, tipInnerPt.y);
    for (let i = tipCutoffIdx; i >= 0; i--) {
      ctx.lineTo(botInnerRaw[i]!.x, botInnerRaw[i]!.y);
    }
    ctx.closePath();
  };

  const strokeBorders = (
    ctx: CanvasRenderingContext2D,
    innerColor: string,
    outerColor: string,
  ): void => {
    // Crisp inner ink line along gold/cloth border (open at u=0 pole edge)
    ctx.strokeStyle = innerColor;
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(topInnerRaw[0]!.x, topInnerRaw[0]!.y);
    for (let i = 1; i <= tipCutoffIdx; i++) {
      ctx.lineTo(topInnerRaw[i]!.x, topInnerRaw[i]!.y);
    }
    ctx.lineTo(tipInnerPt.x, tipInnerPt.y);
    for (let i = tipCutoffIdx; i >= 0; i--) {
      ctx.lineTo(botInnerRaw[i]!.x, botInnerRaw[i]!.y);
    }
    ctx.stroke();

    // Crisp outer ink border along outer top, tip, and bottom edges
    ctx.strokeStyle = outerColor;
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.moveTo(topOuter[0]!.x, topOuter[0]!.y + 2);
    for (let i = 1; i <= steps; i++) {
      ctx.lineTo(topOuter[i]!.x, topOuter[i]!.y + 2);
    }
    for (let i = steps; i >= 0; i--) {
      ctx.lineTo(botOuter[i]!.x, botOuter[i]!.y - 2);
    }
    ctx.stroke();
  };

  return {
    toX,
    toY,
    steps,
    topOuter,
    botOuter,
    topInnerRaw,
    botInnerRaw,
    tipCutoffIdx,
    tipInnerPt,
    traceInnerPath,
    strokeBorders,
  };
}

function paintGoldBannerBase(ctx: CanvasRenderingContext2D, tile: AtlasTileRect): void {
  const goldGrad = ctx.createLinearGradient(tile.px, tile.py, tile.px, tile.py + tile.ph);
  goldGrad.addColorStop(0, '#f6be32');
  goldGrad.addColorStop(0.55, '#eaab25');
  goldGrad.addColorStop(1, '#dd951b');
  ctx.fillStyle = goldGrad;
  ctx.fillRect(tile.px, tile.py, tile.pw, tile.ph);
}

function paintClothFoldRibbons(
  ctx: CanvasRenderingContext2D,
  toX: (tx: number) => number,
  toY: (ty: number) => number,
  shadowColor: string,
  highlightColor: string,
): void {
  ctx.fillStyle = shadowColor;
  for (const [x0, y0, x1, y1, w] of [
    [0.14, 0.92, 0.34, 0.14, 34],
    [0.44, 0.88, 0.66, 0.22, 30],
  ] as const) {
    ctx.beginPath();
    ctx.moveTo(toX(x0), toY(y0));
    ctx.lineTo(toX(x0) + w, toY(y0));
    ctx.lineTo(toX(x1) + w * 0.7, toY(y1));
    ctx.lineTo(toX(x1), toY(y1));
    ctx.closePath();
    ctx.fill();
  }

  ctx.fillStyle = highlightColor;
  for (const [x0, y0, x1, y1, w] of [
    [0.24, 0.9, 0.45, 0.18, 28],
    [0.56, 0.82, 0.78, 0.34, 22],
  ] as const) {
    ctx.beginPath();
    ctx.moveTo(toX(x0), toY(y0));
    ctx.lineTo(toX(x0) + w, toY(y0));
    ctx.lineTo(toX(x1) + w * 0.65, toY(y1));
    ctx.lineTo(toX(x1), toY(y1));
    ctx.closePath();
    ctx.fill();
  }
}

function drawAlpineStarEmblem(
  ctx: CanvasRenderingContext2D,
  starCx: number,
  starCy: number,
): void {
  const ink = '#143d75';
  const outerR = 128;
  const diagR = 90;
  const innerR = 38;

  // Soft radiant halo behind the alpine compass-star
  const haloGrad = ctx.createRadialGradient(starCx, starCy, 24, starCx, starCy, 148);
  haloGrad.addColorStop(0, 'rgba(255, 248, 196, 0.72)');
  haloGrad.addColorStop(0.58, 'rgba(156, 218, 255, 0.34)');
  haloGrad.addColorStop(1, 'rgba(156, 218, 255, 0)');
  ctx.fillStyle = haloGrad;
  ctx.beginPath();
  ctx.arc(starCx, starCy, 148, 0, Math.PI * 2);
  ctx.fill();

  // 8-point compass star polygon (clean high-contrast silhouette at gameplay distance)
  const buildStarPath = (scale: number): void => {
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2 - Math.PI * 0.5;
      const r =
        i % 2 === 1
          ? innerR * scale
          : (i % 4 === 0 ? outerR : diagR) * scale;
      const px = starCx + Math.cos(angle) * r;
      const py = starCy + Math.sin(angle) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  };

  const starGrad = ctx.createRadialGradient(
    starCx,
    starCy - 14,
    10,
    starCx,
    starCy,
    outerR,
  );
  starGrad.addColorStop(0, '#fffde4');
  starGrad.addColorStop(0.52, '#ffe156');
  starGrad.addColorStop(1, '#f0ae28');

  buildStarPath(1.0);
  ctx.fillStyle = starGrad;
  ctx.fill();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 3.0;
  ctx.stroke();

  // Wide bright cream-gold core (no dark inner facet stroke to prevent mip muddling)
  buildStarPath(0.64);
  ctx.fillStyle = '#fffbe0';
  ctx.fill();

  // Clean sky-ice & cream center medallion
  ctx.beginPath();
  ctx.arc(starCx, starCy, 24, 0, Math.PI * 2);
  const jewelGrad = ctx.createRadialGradient(
    starCx - 6,
    starCy - 6,
    3,
    starCx,
    starCy,
    24,
  );
  jewelGrad.addColorStop(0, '#ffffff');
  jewelGrad.addColorStop(0.55, '#a8deff');
  jewelGrad.addColorStop(1, '#2678e8');
  ctx.fillStyle = jewelGrad;
  ctx.fill();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 3.0;
  ctx.stroke();
}

function drawFourPointSparkleGlyph(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  arm: number,
  fill: string,
  ink: string,
): void {
  const inner = arm * 0.28;
  ctx.beginPath();
  ctx.moveTo(cx, cy - arm);
  ctx.lineTo(cx + inner, cy - inner);
  ctx.lineTo(cx + arm, cy);
  ctx.lineTo(cx + inner, cy + inner);
  ctx.lineTo(cx, cy + arm);
  ctx.lineTo(cx - inner, cy + inner);
  ctx.lineTo(cx - arm, cy);
  ctx.lineTo(cx - inner, cy - inner);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 3.2;
  ctx.stroke();
}

function paintBlueStarBannerTile(ctx: CanvasRenderingContext2D, t: AtlasTileRect): void {
  paintTile(ctx, t, (tile) => {
    paintGoldBannerBase(ctx, tile);
    const frame = buildPennantTileFrame(tile, 23);
    const { toX, toY } = frame;

    // Clip to inner vivid alpine sky-azure cloth (brighter & distinct from slate-indigo coping markers)
    ctx.save();
    frame.traceInnerPath(ctx);
    ctx.clip();

    const blueGrad = ctx.createLinearGradient(toX(0), toY(0.95), toX(0.92), toY(0.1));
    blueGrad.addColorStop(0, '#38a6ff');
    blueGrad.addColorStop(0.55, '#2284f0');
    blueGrad.addColorStop(1, '#1866c9');
    ctx.fillStyle = blueGrad;
    ctx.fillRect(tile.px, tile.py, tile.pw, tile.ph);

    paintClothFoldRibbons(
      ctx,
      toX,
      toY,
      'rgba(14, 52, 118, 0.24)',
      'rgba(176, 228, 255, 0.32)',
    );

    // Pole-edge contact shadow (u in [0, 0.08])
    const poleAo = ctx.createLinearGradient(toX(0), 0, toX(0.09), 0);
    poleAo.addColorStop(0, 'rgba(12, 42, 98, 0.38)');
    poleAo.addColorStop(1, 'rgba(12, 42, 98, 0)');
    ctx.fillStyle = poleAo;
    ctx.fillRect(tile.px, tile.py, toX(0.1) - tile.px, tile.ph);

    // Radiant 8-point golden alpine compass-star emblem (zero numerals)
    const starTx = 0.33;
    const starBounds = evalSlalomPennantBounds(starTx);
    const starTy = (starBounds.topTy + starBounds.botTy) * 0.5;
    drawAlpineStarEmblem(ctx, toX(starTx), toY(starTy));
    ctx.restore();

    frame.strokeBorders(ctx, '#1b4b8a', '#143a70');
  });
}

function paintCrimsonSunBannerTile(ctx: CanvasRenderingContext2D, t: AtlasTileRect): void {
  paintTile(ctx, t, (tile) => {
    paintGoldBannerBase(ctx, tile);
    const frame = buildPennantTileFrame(tile, 23);
    const { toX, toY } = frame;

    // Clip to inner crimson cloth and paint rich scarlet-crimson fill & soft cloth folds
    ctx.save();
    frame.traceInnerPath(ctx);
    ctx.clip();

    const redGrad = ctx.createLinearGradient(toX(0), toY(0.95), toX(0.92), toY(0.1));
    redGrad.addColorStop(0, '#ef4438');
    redGrad.addColorStop(0.55, '#d92d24');
    redGrad.addColorStop(1, '#b51c17');
    ctx.fillStyle = redGrad;
    ctx.fillRect(tile.px, tile.py, tile.pw, tile.ph);

    paintClothFoldRibbons(
      ctx,
      toX,
      toY,
      'rgba(125, 18, 16, 0.26)',
      'rgba(255, 108, 78, 0.28)',
    );

    // Pole-edge contact shadow (u in [0, 0.08])
    const poleAo = ctx.createLinearGradient(toX(0), 0, toX(0.09), 0);
    poleAo.addColorStop(0, 'rgba(94, 16, 12, 0.42)');
    poleAo.addColorStop(1, 'rgba(94, 16, 12, 0)');
    ctx.fillStyle = poleAo;
    ctx.fillRect(tile.px, tile.py, toX(0.1) - tile.px, tile.ph);

    // Warm golden glow halo + smiling 16-ray sun emblem centered in left-mid field
    const sunTx = 0.33;
    const sunBounds = evalSlalomPennantBounds(sunTx);
    const sunTy = (sunBounds.topTy + sunBounds.botTy) * 0.5;
    const sunCx = toX(sunTx);
    const sunCy = toY(sunTy);
    const sunHalo = ctx.createRadialGradient(sunCx, sunCy, 36, sunCx, sunCy, 148);
    sunHalo.addColorStop(0, 'rgba(255, 232, 128, 0.58)');
    sunHalo.addColorStop(0.6, 'rgba(255, 184, 56, 0.22)');
    sunHalo.addColorStop(1, 'rgba(255, 184, 56, 0)');
    ctx.fillStyle = sunHalo;
    ctx.beginPath();
    ctx.arc(sunCx, sunCy, 148, 0, Math.PI * 2);
    ctx.fill();
    drawSmilingSunEmblem(ctx, sunCx, sunCy);

    // Grand tail sparkles signaling higher-tier crimson 3x bonus gate (zero numerals)
    drawFourPointSparkleGlyph(ctx, toX(0.64), toY(0.56), 28, '#fff6c2', '#4d1c0c');
    drawFourPointSparkleGlyph(ctx, toX(0.75), toY(0.45), 18, '#ffe066', '#4d1c0c');
    ctx.restore();

    frame.strokeBorders(ctx, '#591910', '#4d1c0c');
  });
}

/**
 * Paints a crisp cobalt-blue & warm-gold alpine boundary chevron pennant (zero red cloth,
 * zero sun emblem) so snow-park halfpipe coping markers read cleanly apart from scoring gates.
 */
function paintCopingBannerTile(ctx: CanvasRenderingContext2D, t: AtlasTileRect): void {
  paintTile(ctx, t, (tile) => {
    paintGoldBannerBase(ctx, tile);
    const frame = buildPennantTileFrame(tile, 22);
    const { toX, toY } = frame;

    ctx.save();
    frame.traceInnerPath(ctx);
    ctx.clip();

    // Muted cool slate-indigo cloth gradient so saturated sky-azure belongs uniquely to 2x scoring gates
    const blueGrad = ctx.createLinearGradient(toX(0), toY(0.95), toX(0.92), toY(0.1));
    blueGrad.addColorStop(0, '#5b7396');
    blueGrad.addColorStop(0.55, '#43597a');
    blueGrad.addColorStop(1, '#30425d');
    ctx.fillStyle = blueGrad;
    ctx.fillRect(tile.px, tile.py, tile.pw, tile.ph);

    // Twin crisp alpine boundary chevrons (warm gold primary + ice-white accent stripe)
    const traceChevron = (uBase: number, uApex: number, bandW: number): void => {
      ctx.beginPath();
      ctx.moveTo(toX(uBase), toY(0.96));
      ctx.lineTo(toX(uBase + bandW), toY(0.96));
      ctx.lineTo(toX(uApex + bandW), toY(0.5));
      ctx.lineTo(toX(uBase + bandW), toY(0.04));
      ctx.lineTo(toX(uBase), toY(0.04));
      ctx.lineTo(toX(uApex), toY(0.5));
      ctx.closePath();
    };

    const goldStripe = ctx.createLinearGradient(toX(0.18), toY(0.92), toX(0.56), toY(0.08));
    goldStripe.addColorStop(0, '#ffd764');
    goldStripe.addColorStop(0.55, '#f2b732');
    goldStripe.addColorStop(1, '#d9931a');
    traceChevron(0.2, 0.42, 0.125);
    ctx.fillStyle = goldStripe;
    ctx.fill();
    ctx.strokeStyle = '#12274d';
    ctx.lineWidth = 4.5;
    ctx.stroke();

    // Subtle companion ice-white park boundary chevron ahead of the gold band
    traceChevron(0.39, 0.59, 0.055);
    ctx.fillStyle = '#e8f4ff';
    ctx.fill();
    ctx.strokeStyle = '#173466';
    ctx.lineWidth = 3.2;
    ctx.stroke();

    // Bold alpine diamond-pip accent near pole hoist
    const pipCx = toX(0.145);
    const pipCy = toY(0.5);
    ctx.beginPath();
    ctx.moveTo(pipCx, pipCy - 24);
    ctx.lineTo(pipCx + 20, pipCy);
    ctx.lineTo(pipCx, pipCy + 24);
    ctx.lineTo(pipCx - 20, pipCy);
    ctx.closePath();
    ctx.fillStyle = '#f8ca4d';
    ctx.fill();
    ctx.strokeStyle = '#12274d';
    ctx.lineWidth = 4;
    ctx.stroke();

    paintClothFoldRibbons(
      ctx,
      toX,
      toY,
      'rgba(10, 26, 66, 0.32)',
      'rgba(116, 184, 255, 0.22)',
    );

    // Pole-edge contact shadow
    const poleAo = ctx.createLinearGradient(toX(0), 0, toX(0.09), 0);
    poleAo.addColorStop(0, 'rgba(10, 22, 54, 0.54)');
    poleAo.addColorStop(1, 'rgba(10, 22, 54, 0)');
    ctx.fillStyle = poleAo;
    ctx.fillRect(tile.px, tile.py, toX(0.1) - tile.px, tile.ph);
    ctx.restore();

    frame.strokeBorders(ctx, '#223147', '#1b2738');
  });
}

function paintBannerEdgeTile(ctx: CanvasRenderingContext2D, t: AtlasTileRect): void {
  paintTile(ctx, t, (tile) => {
    const grad = ctx.createLinearGradient(tile.px, tile.py, tile.px, tile.py + tile.ph);
    grad.addColorStop(0, '#f6be32');
    grad.addColorStop(0.5, '#eaab25');
    grad.addColorStop(1, '#df951b');
    ctx.fillStyle = grad;
    ctx.fillRect(tile.px, tile.py, tile.pw, tile.ph);

    ctx.strokeStyle = '#4d1c0c';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(tile.px, tile.py + 5);
    ctx.lineTo(tile.px + tile.pw, tile.py + 5);
    ctx.moveTo(tile.px, tile.py + tile.ph - 5);
    ctx.lineTo(tile.px + tile.pw, tile.py + tile.ph - 5);
    ctx.stroke();
  });
}

function drawPoleAtlasWithBanner(
  ctx: CanvasRenderingContext2D,
  paintBanner: (ctx: CanvasRenderingContext2D, tile: AtlasTileRect) => void,
): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  paintWoodPostTile(ctx, SLALOM_GATE_ATLAS_TILES.woodPost);
  paintWoodTrimTile(ctx, SLALOM_GATE_ATLAS_TILES.woodTrim);
  paintWoodFinialTile(ctx, SLALOM_GATE_ATLAS_TILES.woodFinial);
  paintSnowCapTile(ctx, SLALOM_GATE_ATLAS_TILES.snowCap);
  paintBanner(ctx, SLALOM_GATE_ATLAS_TILES.sunBanner);
  paintBannerEdgeTile(ctx, SLALOM_GATE_ATLAS_TILES.bannerEdge);

  ctx.restore();
}

/**
 * Paints the shared 1024x1024 procedural storybook 2x slalom gate atlas (carved wood shaft,
 * double gold trim bands, wood finial, snow cap/drift, and sapphire-blue & gold compass-star pennant).
 */
export function drawSlalomGateAtlas(ctx: CanvasRenderingContext2D): void {
  drawPoleAtlasWithBanner(ctx, paintBlueStarBannerTile);
}

/**
 * Paints the shared 1024x1024 procedural storybook 3x slalom gate atlas (carved wood shaft,
 * double gold trim bands, wood finial, snow cap/drift, and scarlet-crimson smiling-sun pennant).
 */
export function drawTripleSlalomGateAtlas(ctx: CanvasRenderingContext2D): void {
  drawPoleAtlasWithBanner(ctx, paintCrimsonSunBannerTile);
}

/**
 * Paints the 1024x1024 snow-park coping marker atlas reusing the carved wood, gold trim,
 * wood finial, snow cap, and banner edge tiles with a cobalt-blue & warm-gold alpine boundary pennant.
 */
export function drawCopingMarkerAtlas(ctx: CanvasRenderingContext2D): void {
  drawPoleAtlasWithBanner(ctx, paintCopingBannerTile);
}

/**
 * Builds a watertight, outward-wound wavy triangular pennant mesh extending along `+X`
 * with group `0` (`sunBanner`) on front/back faces and group `1` (`bannerEdge`) on rim edges.
 */
export function buildSlalomPennantGeometry(
  lengthM = SLALOM_PENNANT_LENGTH_M,
  boxHeightM = SLALOM_PENNANT_BOX_HEIGHT_M,
  thicknessM = 0.064,
  rootLeanRad = 0,
): THREE.BufferGeometry {
  const uSegs = 8;
  const vSegs = 2;
  const stride = vSegs + 1;
  const vertCount = (uSegs + 1) * stride;

  const frontPos = new Float32Array(vertCount * 3);
  const backPos = new Float32Array(vertCount * 3);
  const uvCoords = new Float32Array(vertCount * 2);

  const tanLean = Math.tan(rootLeanRad);
  for (let i = 0; i <= uSegs; i++) {
    const u = i / uSegs;
    const { topTy, botTy } = evalSlalomPennantBounds(u);
    const zCenter = 0.032 * Math.sin(u * Math.PI * 1.35) * (0.35 + 0.65 * u);
    const halfT = thicknessM * 0.5 * (1 - 0.44 * u);

    for (let j = 0; j <= vSegs; j++) {
      const s = j / vSegs;
      const ty = botTy + s * (topTy - botTy);
      const y = (ty - 0.5) * boxHeightM;
      const xRoot = -y * tanLean;
      const x = xRoot * (1 - u) + lengthM * u;

      const idx = i * stride + j;
      const i3 = idx * 3;
      const i2 = idx * 2;

      frontPos[i3] = x;
      frontPos[i3 + 1] = y;
      frontPos[i3 + 2] = zCenter + halfT;

      backPos[i3] = x;
      backPos[i3 + 1] = y;
      backPos[i3 + 2] = zCenter - halfT;

      uvCoords[i2] = u;
      uvCoords[i2 + 1] = ty;
    }
  }

  const positions: number[] = [];
  const uvs: number[] = [];
  const flagWaves: number[] = [];

  const pushTri = (
    pArrA: Float32Array,
    idxA: number,
    uvA: readonly [number, number],
    pArrB: Float32Array,
    idxB: number,
    uvB: readonly [number, number],
    pArrC: Float32Array,
    idxC: number,
    uvC: readonly [number, number],
  ): void => {
    const a3 = idxA * 3;
    const b3 = idxB * 3;
    const c3 = idxC * 3;
    positions.push(
      pArrA[a3]!,
      pArrA[a3 + 1]!,
      pArrA[a3 + 2]!,
      pArrB[b3]!,
      pArrB[b3 + 1]!,
      pArrB[b3 + 2]!,
      pArrC[c3]!,
      pArrC[c3 + 1]!,
      pArrC[c3 + 2]!,
    );
    uvs.push(uvA[0], uvA[1], uvB[0], uvB[1], uvC[0], uvC[1]);
    // Record true grid [u, ty] for both Group 0 faces and Group 1 perimeter edges so rims stay locked during flutter
    flagWaves.push(
      uvCoords[idxA * 2]!,
      uvCoords[idxA * 2 + 1]!,
      uvCoords[idxB * 2]!,
      uvCoords[idxB * 2 + 1]!,
      uvCoords[idxC * 2]!,
      uvCoords[idxC * 2 + 1]!,
    );
  };

  const getUv = (idx: number): readonly [number, number] => [
    uvCoords[idx * 2]!,
    uvCoords[idx * 2 + 1]!,
  ];

  // Group 0: Front (+Z) & Back (-Z) banner faces mapped onto full [u, ty] coordinates
  for (let i = 0; i < uSegs; i++) {
    for (let j = 0; j < vSegs; j++) {
      const i00 = i * stride + j;
      const i10 = (i + 1) * stride + j;
      const i11 = (i + 1) * stride + (j + 1);
      const i01 = i * stride + (j + 1);

      const uv00 = getUv(i00);
      const uv10 = getUv(i10);
      const uv11 = getUv(i11);
      const uv01 = getUv(i01);

      // Front (+Z)
      pushTri(frontPos, i00, uv00, frontPos, i10, uv10, frontPos, i11, uv11);
      pushTri(frontPos, i00, uv00, frontPos, i11, uv11, frontPos, i01, uv01);

      // Back (-Z)
      pushTri(backPos, i10, uv10, backPos, i00, uv00, backPos, i01, uv01);
      pushTri(backPos, i10, uv10, backPos, i01, uv01, backPos, i11, uv11);
    }
  }
  const faceVertexCount = positions.length / 3;

  // Group 1: Watertight outward-wound edge rims (top, bottom, root, tip)
  // Top edge (j = vSegs, outward +Y)
  for (let i = 0; i < uSegs; i++) {
    const i0 = i * stride + vSegs;
    const i1 = (i + 1) * stride + vSegs;
    const u0 = i / uSegs;
    const u1 = (i + 1) / uSegs;
    pushTri(frontPos, i0, [u0, 0.95], frontPos, i1, [u1, 0.95], backPos, i1, [u1, 0.05]);
    pushTri(frontPos, i0, [u0, 0.95], backPos, i1, [u1, 0.05], backPos, i0, [u0, 0.05]);
  }

  // Bottom edge (j = 0, outward -Y)
  for (let i = 0; i < uSegs; i++) {
    const i0 = i * stride;
    const i1 = (i + 1) * stride;
    const u0 = i / uSegs;
    const u1 = (i + 1) / uSegs;
    pushTri(backPos, i0, [u0, 0.05], backPos, i1, [u1, 0.05], frontPos, i1, [u1, 0.95]);
    pushTri(backPos, i0, [u0, 0.05], frontPos, i1, [u1, 0.95], frontPos, i0, [u0, 0.95]);
  }

  // Root edge (i = 0, outward -X)
  for (let j = 0; j < vSegs; j++) {
    const j0 = j;
    const j1 = j + 1;
    const v0 = j / vSegs;
    const v1 = (j + 1) / vSegs;
    pushTri(backPos, j0, [0.1, v0], frontPos, j0, [0.9, v0], frontPos, j1, [0.9, v1]);
    pushTri(backPos, j0, [0.1, v0], frontPos, j1, [0.9, v1], backPos, j1, [0.1, v1]);
  }

  // Tip edge (i = uSegs, outward +X)
  for (let j = 0; j < vSegs; j++) {
    const j0 = uSegs * stride + j;
    const j1 = uSegs * stride + j + 1;
    const v0 = j / vSegs;
    const v1 = (j + 1) / vSegs;
    pushTri(frontPos, j0, [0.9, v0], backPos, j0, [0.1, v0], backPos, j1, [0.1, v1]);
    pushTri(frontPos, j0, [0.9, v0], backPos, j1, [0.1, v1], frontPos, j1, [0.9, v1]);
  }

  const edgeVertexCount = positions.length / 3 - faceVertexCount;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aFlagWave', new THREE.Float32BufferAttribute(flagWaves, 2));
  geo.computeVertexNormals();
  geo.addGroup(0, faceVertexCount, 0);
  geo.addGroup(faceVertexCount, edgeVertexCount, 1);
  return geo;
}

function poleAxisPos(
  s: number,
  localX = 0,
  localZ = 0,
  lean = SLALOM_POLE_OUTWARD_LEAN_RAD,
): { readonly tx: number; readonly ty: number; readonly tz: number } {
  const cos = Math.cos(lean);
  const sin = Math.sin(lean);
  return {
    tx: localX * cos - s * sin,
    ty: localX * sin + s * cos,
    tz: localZ,
  };
}

function attachPennantFlagWave(
  merged: THREE.BufferGeometry,
  pennantWaveCopy: Float32Array,
  rigidPartVerts?: number,
): THREE.BufferGeometry {
  const totalVerts = (merged.getAttribute('position') as THREE.BufferAttribute).count;
  const pennantVerts = pennantWaveCopy.length / 2;
  const rigidVerts = Math.max(0, totalVerts - pennantVerts);
  const mergedWave = new Float32Array(totalVerts * 2);
  for (let i = 0; i < rigidVerts; i++) {
    mergedWave[i * 2] = 0;
    mergedWave[i * 2 + 1] = 0.5;
  }
  mergedWave.set(pennantWaveCopy, rigidVerts * 2);
  merged.setAttribute('aFlagWave', new THREE.Float32BufferAttribute(mergedWave, 2));

  const poleFlex = new Float32Array(totalVerts);
  if (rigidPartVerts !== undefined) {
    poleFlex.fill(1, Math.min(rigidPartVerts, totalVerts));
  }
  merged.setAttribute('aPoleFlex', new THREE.Float32BufferAttribute(poleFlex, 1));
  return merged;
}

function makePoleRingGeometry(radius: number, tube: number): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(radius + tube, radius + tube, tube * 2, 8, 1, false);
}

/**
 * Builds the carved timber slalom pole assembly with decorative double gold trim bands,
 * turned ball finial with snow cap, organic base snowdrift, and inward smiling-sun pennant.
 */
export function buildSlalomPoleGeometry(label = 'SlalomPole_Geo'): THREE.BufferGeometry {
  const lean = SLALOM_POLE_OUTWARD_LEAN_RAD;
  const rBot = 0.156;
  const rTop = 0.126;
  const sBot = (SLALOM_POLE_BASE_Y + rBot * Math.sin(lean)) / Math.cos(lean);
  const sTop = SLALOM_POLE_TOP_Y;
  const sStubTop = 0.08;
  const sFlexBot = 0.05;
  const radiusAtS = (s: number): number => rBot + ((rTop - rBot) * (s - sBot)) / (sTop - sBot);
  const stubLen = sStubTop - sBot;
  const stubCenter = poleAxisPos((sBot + sStubTop) * 0.5);
  const flexShaftLen = sTop - sFlexBot;
  const flexShaftCenter = poleAxisPos((sFlexBot + sTop) * 0.5);

  const lowerTrimPos = poleAxisPos(0.44);
  const midTrimPos = poleAxisPos(1.6);
  const midCollarPos = poleAxisPos(1.75);
  const upperCollarLowPos = poleAxisPos(2.86);
  const upperTrimPos = poleAxisPos(2.92);
  const upperCollarHighPos = poleAxisPos(2.98);
  const finialNeckPos = poleAxisPos(3.04);
  const finialBallPos = poleAxisPos(3.19);

  const snowCrownPos = poleAxisPos(3.31, -0.015, 0);
  const snowOuterLipPos = poleAxisPos(3.25, -0.108, 0);

  const pennantGeo = buildSlalomPennantGeometry(
    SLALOM_PENNANT_LENGTH_M,
    SLALOM_PENNANT_BOX_HEIGHT_M,
    0.064,
    lean,
  );
  const pennantWaveCopy = new Float32Array(
    (pennantGeo.getAttribute('aFlagWave') as THREE.BufferAttribute).array as Float32Array,
  );

  const rigidParts: TexturedGeometryPart<SlalomGateTileName>[] = [
    // Fixed buried pole stub grounded below snowline (stays planted when upper pole bends)
    {
      geometry: new THREE.CylinderGeometry(radiusAtS(sStubTop), rBot, stubLen, 8, 1, false),
      tile: 'woodPost',
      groupTiles: { 0: 'woodPost', 1: 'woodFinial', 2: 'woodFinial' },
      ...stubCenter,
      rz: lean,
    },
    // Sculpted organic base snowdrift mound (level on ground at y = 0, symmetric in Z)
    {
      geometry: new THREE.CylinderGeometry(0.38, 0.44, 0.34, 8, 1, true),
      tile: 'snowCap',
      tx: 0,
      ty: -0.15,
      tz: 0,
    },
    {
      geometry: new THREE.SphereGeometry(0.31, 7, 4),
      tile: 'snowCap',
      tx: 0.0,
      ty: 0.06,
      tz: 0,
      sx: 1.32,
      sy: 0.68,
      sz: 1.24,
    },
    {
      geometry: new THREE.SphereGeometry(0.24, 6, 4),
      tile: 'snowCap',
      tx: -0.28,
      ty: 0.03,
      tz: 0,
      sx: 1.25,
      sy: 0.56,
      sz: 1.05,
    },
    {
      geometry: new THREE.SphereGeometry(0.23, 6, 4),
      tile: 'snowCap',
      tx: 0.26,
      ty: 0.02,
      tz: 0,
      sx: 1.2,
      sy: 0.54,
      sz: 1.0,
    },
  ];
  let rigidPartVerts = 0;
  for (let i = 0; i < rigidParts.length; i++) {
    const g = rigidParts[i]!.geometry;
    rigidPartVerts += g.index ? g.index.count : (g.getAttribute('position') as THREE.BufferAttribute).count;
  }

  const flexParts: TexturedGeometryPart<SlalomGateTileName>[] = [
    // 1. Flexible upper tapered round wooden pole shaft above hinge
    {
      geometry: new THREE.CylinderGeometry(rTop, radiusAtS(sFlexBot), flexShaftLen, 8, 1, false),
      tile: 'woodPost',
      groupTiles: { 0: 'woodPost', 1: 'woodFinial', 2: 'woodFinial' },
      ...flexShaftCenter,
      rz: lean,
    },
    // 2. Lower decorative double gold-band sleeve
    {
      geometry: new THREE.CylinderGeometry(0.15, 0.152, 0.2, 8, 1, true),
      tile: 'woodTrim',
      groupTiles: { 0: 'woodTrim' },
      ...lowerTrimPos,
      rz: lean,
    },
    // 3. Mid decorative double gold-band sleeve
    {
      geometry: new THREE.CylinderGeometry(0.141, 0.143, 0.22, 8, 1, true),
      tile: 'woodTrim',
      groupTiles: { 0: 'woodTrim' },
      ...midTrimPos,
      rz: lean,
    },
    // 4. Mid protruding carved wooden collar ring
    {
      geometry: makePoleRingGeometry(0.142, 0.026),
      tile: 'woodFinial',
      ...midCollarPos,
      rz: lean,
    },
    // 5. Upper double carved collar rings & sleeve above pennant
    {
      geometry: makePoleRingGeometry(0.132, 0.024),
      tile: 'woodFinial',
      ...upperCollarLowPos,
      rz: lean,
    },
    {
      geometry: new THREE.CylinderGeometry(0.133, 0.134, 0.1, 8, 1, true),
      tile: 'woodTrim',
      groupTiles: { 0: 'woodTrim' },
      ...upperTrimPos,
      rz: lean,
    },
    {
      geometry: makePoleRingGeometry(0.13, 0.023),
      tile: 'woodFinial',
      ...upperCollarHighPos,
      rz: lean,
    },
    // 6. Turned finial neck & plump ball finial
    {
      geometry: new THREE.CylinderGeometry(0.088, 0.104, 0.1, 8, 1, true),
      tile: 'woodFinial',
      ...finialNeckPos,
      rz: lean,
    },
    {
      geometry: new THREE.SphereGeometry(0.156, 8, 5),
      tile: 'woodFinial',
      ...finialBallPos,
      rz: lean,
      sy: 0.96,
    },
    // 7. Sculpted puffy snow cap draped on finial ball (symmetric in Z)
    {
      geometry: new THREE.SphereGeometry(0.148, 7, 4),
      tile: 'snowCap',
      ...snowCrownPos,
      rz: lean,
      sx: 1.18,
      sy: 0.66,
      sz: 1.1,
    },
    {
      geometry: new THREE.SphereGeometry(0.095, 6, 4),
      tile: 'snowCap',
      ...snowOuterLipPos,
      rz: lean,
      sx: 1.0,
      sy: 0.72,
      sz: 0.96,
    },
    // 9. Wavy triangular scoring pennant LAST so its vertices occupy the exact tail for aFlagWave
    {
      geometry: pennantGeo,
      tile: 'sunBanner',
      groupTiles: { 0: 'sunBanner', 1: 'bannerEdge' },
      tx: -0.102,
      ty: 2.31,
      tz: 0,
    },
  ];
  const merged = buildMergedTexturedGeometry(
    [...rigidParts, ...flexParts],
    SLALOM_GATE_ATLAS_TILES,
    label,
    true,
  );
  return attachPennantFlagWave(merged, pennantWaveCopy, rigidPartVerts);
}

/**
 * Builds a sleek, shorter snow-park coping boundary marker pole (`~1.78 m` tall above snow,
 * grounded to `-0.85 m`) with slim turned timber shaft, gold trim sleeves, compact snow collar,
 * snow-dusted finial, and a cobalt-blue & warm-gold alpine boundary pennant with pinned `aFlagWave`.
 */
export function buildCopingMarkerPoleGeometry(
  label = 'CopingMarkerPole_Geo',
): THREE.BufferGeometry {
  const lean = COPING_MARKER_OUTWARD_LEAN_RAD;
  const rBot = 0.088;
  const rTop = 0.068;
  const sBot = (COPING_MARKER_BASE_Y + rBot * Math.sin(lean)) / Math.cos(lean);
  const sTop = COPING_MARKER_TOP_Y;
  const shaftLen = sTop - sBot;
  const shaftMidS = (sBot + sTop) * 0.5;
  const axis = (s: number, lx = 0, lz = 0) => poleAxisPos(s, lx, lz, lean);

  const pennantGeo = buildSlalomPennantGeometry(
    COPING_MARKER_PENNANT_LENGTH_M,
    COPING_MARKER_PENNANT_BOX_HEIGHT_M,
    0.046,
    lean,
  );
  const pennantWaveCopy = new Float32Array(
    (pennantGeo.getAttribute('aFlagWave') as THREE.BufferAttribute).array as Float32Array,
  );

  const parts: TexturedGeometryPart<SlalomGateTileName>[] = [
    // 1. Sleek tapered timber shaft grounded cleanly below coping snowline
    {
      geometry: new THREE.CylinderGeometry(rTop, rBot, shaftLen, 8, 1, false),
      tile: 'woodPost',
      groupTiles: { 0: 'woodPost', 1: 'woodFinial', 2: 'woodFinial' },
      ...axis(shaftMidS),
      rz: lean,
    },
    // 2. Lower & mid gold trim sleeves + crisp carved collar ring
    {
      geometry: new THREE.CylinderGeometry(0.083, 0.085, 0.13, 8, 1, true),
      tile: 'woodTrim',
      groupTiles: { 0: 'woodTrim' },
      ...axis(0.32),
      rz: lean,
    },
    {
      geometry: new THREE.CylinderGeometry(0.077, 0.079, 0.14, 8, 1, true),
      tile: 'woodTrim',
      groupTiles: { 0: 'woodTrim' },
      ...axis(0.84),
      rz: lean,
    },
    {
      geometry: makePoleRingGeometry(0.079, 0.017),
      tile: 'woodFinial',
      ...axis(0.93),
      rz: lean,
    },
    // 3. Upper collar & sleek turned finial + snow puff (top ~1.79 m)
    {
      geometry: makePoleRingGeometry(0.073, 0.016),
      tile: 'woodFinial',
      ...axis(1.5),
      rz: lean,
    },
    {
      geometry: new THREE.CylinderGeometry(0.074, 0.075, 0.07, 8, 1, true),
      tile: 'woodTrim',
      groupTiles: { 0: 'woodTrim' },
      ...axis(1.54),
      rz: lean,
    },
    {
      geometry: new THREE.CylinderGeometry(0.052, 0.062, 0.07, 8, 1, true),
      tile: 'woodFinial',
      ...axis(1.6),
      rz: lean,
    },
    {
      geometry: new THREE.SphereGeometry(0.088, 8, 5),
      tile: 'woodFinial',
      ...axis(1.69),
      rz: lean,
      sy: 0.96,
    },
    {
      geometry: new THREE.SphereGeometry(0.084, 7, 4),
      tile: 'snowCap',
      ...axis(1.755, -0.008, 0),
      rz: lean,
      sx: 1.15,
      sy: 0.62,
      sz: 1.06,
    },
    // 4. Compact organic base snow collar seated cleanly on the halfpipe coping lip
    {
      geometry: new THREE.CylinderGeometry(0.22, 0.27, 0.24, 8, 1, true),
      tile: 'snowCap',
      tx: 0,
      ty: -0.1,
      tz: 0,
    },
    {
      geometry: new THREE.SphereGeometry(0.18, 7, 4),
      tile: 'snowCap',
      tx: 0.01,
      ty: 0.05,
      tz: 0,
      sx: 1.24,
      sy: 0.62,
      sz: 1.14,
    },
    {
      geometry: new THREE.SphereGeometry(0.135, 6, 4),
      tile: 'snowCap',
      tx: -0.15,
      ty: 0.025,
      tz: 0,
      sx: 1.12,
      sy: 0.52,
      sz: 0.96,
    },
    {
      geometry: new THREE.SphereGeometry(0.13, 6, 4),
      tile: 'snowCap',
      tx: 0.14,
      ty: 0.02,
      tz: 0,
      sx: 1.1,
      sy: 0.5,
      sz: 0.94,
    },
    // 5. Cobalt-blue & warm-gold alpine boundary pennant LAST for exact tail aFlagWave alignment
    {
      geometry: pennantGeo,
      tile: 'sunBanner',
      groupTiles: { 0: 'sunBanner', 1: 'bannerEdge' },
      tx: -0.048,
      ty: 1.21,
      tz: 0,
    },
  ];
  const merged = buildMergedTexturedGeometry(parts, SLALOM_GATE_ATLAS_TILES, label, true);
  return attachPennantFlagWave(merged, pennantWaveCopy);
}

function createSlalomGateToonMaterial(
  gfx: GraphicsUtils,
  atlasTexture: THREE.Texture,
  materials: SharedToonMaterials,
  uFlagWindPhase: { value: number },
  uFlagWindStrength: { value: number },
  materialName = 'SlalomGateToonMaterial',
): THREE.MeshToonMaterial {
  const mat = new THREE.MeshToonMaterial({
    color: 0xffffff,
    map: atlasTexture,
    vertexColors: false,
    gradientMap: materials.gradientMap,
  });
  mat.name = materialName;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uBiomeTint = materials.sharedUniforms.uBiomeTint;
    shader.uniforms.uBlizzardDim = materials.sharedUniforms.uBlizzardDim;
    shader.uniforms.uFlagWindPhase = uFlagWindPhase;
    shader.uniforms.uFlagWindStrength = uFlagWindStrength;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vFlagFoldShade;
${SLALOM_FLAG_FLUTTER_PARS_GLSL}`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
#ifdef USE_INSTANCING
  vec2 slalomFlagAnim = aFlagPhase;
  vec2 slalomPoleBend = aPoleBend;
#else
  vec2 slalomFlagAnim = vec2(0.0, 1.0);
  vec2 slalomPoleBend = vec2(0.0);
#endif
float slalomFlagDzDx = 0.0;
vec3 slalomFlagDisp = computeSlalomFlagOffset(aFlagWave, slalomFlagAnim, slalomFlagDzDx);
vFlagFoldShade = 0.0;
if (abs(slalomFlagDzDx) > 1e-4 && abs(objectNormal.z) > 0.5) {
  float faceSign = sign(objectNormal.z);
  objectNormal.x -= slalomFlagDzDx * faceSign * 0.95;
  objectNormal = normalize(objectNormal);
  vFlagFoldShade = clamp(slalomFlagDzDx * faceSign * 0.30, -0.22, 0.22);
}
vec3 slalomBendDummyPos = vec3(0.0);
applySlalomPoleBend(slalomBendDummyPos, objectNormal, aPoleFlex, slalomPoleBend);`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
transformed += slalomFlagDisp;
applySlalomPoleBendPosOnly(transformed, aPoleFlex, slalomPoleBend);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uBiomeTint;
uniform float uBlizzardDim;
varying float vFlagFoldShade;`,
      )
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight *= (1.0 + vFlagFoldShade) * mix(vec3(1.0), uBiomeTint, 0.25) * (1.0 - uBlizzardDim * 0.15);
#include <opaque_fragment>`,
      );
  };
  mat.customProgramCacheKey = () => 'slalom-gate-toon-flutter-v6';
  gfx.markAsCache(mat, mat.name);
  return mat;
}

function createSlalomGateOutlineMaterial(
  gfx: GraphicsUtils,
  uFlagWindPhase: { value: number },
  uFlagWindStrength: { value: number },
  baseOutlineMaterial?: THREE.Material,
  materialName = 'SlalomGateOutlineMaterial',
): THREE.ShaderMaterial {
  // Merge fog first, then assign shared uniform objects directly so UniformsUtils.merge never clones them
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
  const baseUniforms =
    baseOutlineMaterial instanceof THREE.ShaderMaterial ? baseOutlineMaterial.uniforms : undefined;
  uniforms.uOutlineColor = baseUniforms?.uOutlineColor ?? { value: new THREE.Color('#182235') };
  uniforms.uOutlineWidth = baseUniforms?.uOutlineWidth ?? { value: 0.045 };
  uniforms.uMinClipOffset = baseUniforms?.uMinClipOffset ?? { value: 0.0025 };
  uniforms.uMaxClipOffset = baseUniforms?.uMaxClipOffset ?? { value: 0.016 };
  uniforms.uFlagWindPhase = uFlagWindPhase;
  uniforms.uFlagWindStrength = uFlagWindStrength;

  const mat = new THREE.ShaderMaterial({
    name: materialName,
    uniforms,
    side: THREE.BackSide,
    depthWrite: true,
    transparent: false,
    fog: true,
    vertexShader: buildSmoothOutlineVertexShader(
      SLALOM_FLAG_FLUTTER_PARS_GLSL,
      /* glsl */ `
  #ifdef USE_INSTANCING
    vec2 slalomFlagAnim = aFlagPhase;
    vec2 slalomPoleBend = aPoleBend;
  #else
    vec2 slalomFlagAnim = vec2(0.0, 1.0);
    vec2 slalomPoleBend = vec2(0.0);
  #endif
  float slalomFlagDzDx = 0.0;
  vec3 slalomFlagDisp = computeSlalomFlagOffset(aFlagWave, slalomFlagAnim, slalomFlagDzDx);
  vec4 localPos = vec4(position + slalomFlagDisp, 1.0);
  applySlalomPoleBend(localPos.xyz, smoothDir, aPoleFlex, slalomPoleBend);`,
    ),
    fragmentShader: SMOOTH_OUTLINE_FRAGMENT_SHADER,
  });
  gfx.markAsCache(mat, mat.name);
  return mat;
}

function createSlalomGateDepthMaterial(
  gfx: GraphicsUtils,
  uFlagWindPhase: { value: number },
  uFlagWindStrength: { value: number },
  materialName = 'SlalomGateDepthMaterial',
): THREE.MeshDepthMaterial {
  const mat = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
  });
  mat.name = materialName;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uFlagWindPhase = uFlagWindPhase;
    shader.uniforms.uFlagWindStrength = uFlagWindStrength;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
${SLALOM_FLAG_FLUTTER_PARS_GLSL}`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec2 slalomFlagAnim = aFlagPhase;
  vec2 slalomPoleBend = aPoleBend;
#else
  vec2 slalomFlagAnim = vec2(0.0, 1.0);
  vec2 slalomPoleBend = vec2(0.0);
#endif
float slalomFlagDzDx = 0.0;
transformed += computeSlalomFlagOffset(aFlagWave, slalomFlagAnim, slalomFlagDzDx);
applySlalomPoleBendPosOnly(transformed, aPoleFlex, slalomPoleBend);`,
      );
  };
  mat.customProgramCacheKey = () => 'slalom-gate-depth-flutter-v4';
  gfx.markAsCache(mat, mat.name);
  return mat;
}

export interface SlalomGateAssets {
  readonly atlasTexture: THREE.Texture;
  readonly toonMaterial: THREE.MeshToonMaterial;
  readonly outlineMaterial: THREE.ShaderMaterial;
  readonly depthMaterial: THREE.MeshDepthMaterial;
  readonly uFlagWindPhase: { value: number };
  readonly uFlagWindStrength: { value: number };
  readonly poleGeo: THREE.BufferGeometry;
}

export type CopingMarkerModelAsset = SlalomGateAssets;

function createBannerPoleAssets(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  spec: {
    readonly atlasLabel: string;
    readonly drawAtlas: (ctx: CanvasRenderingContext2D) => void;
    readonly fallbackRgba: readonly [number, number, number, number];
    readonly toonMatName: string;
    readonly outlineMatName: string;
    readonly depthMatName: string;
    readonly poleGeo: THREE.BufferGeometry;
  },
  baseOutlineMaterial?: THREE.Material,
): SlalomGateAssets {
  const atlasTexture = createProceduralCanvasTexture(
    gfx,
    SLALOM_GATE_ATLAS_SIZE,
    SLALOM_GATE_ATLAS_SIZE,
    spec.drawAtlas,
    spec.atlasLabel,
    spec.fallbackRgba,
  );
  const uFlagWindPhase = { value: 0 };
  const uFlagWindStrength = { value: 0 };
  const toonMaterial = createSlalomGateToonMaterial(
    gfx,
    atlasTexture,
    materials,
    uFlagWindPhase,
    uFlagWindStrength,
    spec.toonMatName,
  );
  const outlineMaterial = createSlalomGateOutlineMaterial(
    gfx,
    uFlagWindPhase,
    uFlagWindStrength,
    baseOutlineMaterial,
    spec.outlineMatName,
  );
  const depthMaterial = createSlalomGateDepthMaterial(
    gfx,
    uFlagWindPhase,
    uFlagWindStrength,
    spec.depthMatName,
  );
  gfx.markAsCache(spec.poleGeo, spec.poleGeo.name);

  return {
    atlasTexture,
    toonMaterial,
    outlineMaterial,
    depthMaterial,
    uFlagWindPhase,
    uFlagWindStrength,
    poleGeo: spec.poleGeo,
  };
}

/**
 * Builds and caches shared storybook 2x slalom gate pole geometry, blue compass-star atlas,
 * and synchronized wind-fluttering toon, outline, and shadow-depth materials.
 */
export function createSlalomGateAssets(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  baseOutlineMaterial?: THREE.Material,
): SlalomGateAssets {
  return createBannerPoleAssets(
    gfx,
    materials,
    {
      atlasLabel: 'SlalomGateAtlasTex',
      drawAtlas: drawSlalomGateAtlas,
      fallbackRgba: [22, 89, 184, 255],
      toonMatName: 'SlalomGateToonMaterial',
      outlineMatName: 'SlalomGateOutlineMaterial',
      depthMatName: 'SlalomGateDepthMaterial',
      poleGeo: buildSlalomPoleGeometry('SlalomPole_Geo'),
    },
    baseOutlineMaterial,
  );
}

/**
 * Builds and caches shared storybook 3x slalom gate pole geometry, crimson smiling-sun atlas,
 * and synchronized wind-fluttering toon, outline, and shadow-depth materials.
 */
export function createTripleSlalomGateAssets(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  baseOutlineMaterial?: THREE.Material,
): SlalomGateAssets {
  return createBannerPoleAssets(
    gfx,
    materials,
    {
      atlasLabel: 'SlalomGate3xAtlasTex',
      drawAtlas: drawTripleSlalomGateAtlas,
      fallbackRgba: [196, 35, 29, 255],
      toonMatName: 'SlalomGate3xToonMaterial',
      outlineMatName: 'SlalomGate3xOutlineMaterial',
      depthMatName: 'SlalomGate3xDepthMaterial',
      poleGeo: buildSlalomPoleGeometry('SlalomPole3x_Geo'),
    },
    baseOutlineMaterial,
  );
}

/**
 * Builds and caches the sleek snow-park coping boundary marker pole asset (`~1.79 m` tall,
 * slate-indigo & warm-gold alpine boundary pennant with synchronized wind-fluttering toon,
 * outline, and shadow-depth materials) visually distinct from blue 2x and crimson 3x scoring gates.
 */
export function createCopingMarkerModelAsset(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  baseOutlineMaterial?: THREE.Material,
): CopingMarkerModelAsset {
  return createBannerPoleAssets(
    gfx,
    materials,
    {
      atlasLabel: 'CopingMarkerAtlasTex',
      drawAtlas: drawCopingMarkerAtlas,
      fallbackRgba: [34, 106, 209, 255],
      toonMatName: 'CopingMarkerToonMaterial',
      outlineMatName: 'CopingMarkerOutlineMaterial',
      depthMatName: 'CopingMarkerDepthMaterial',
      poleGeo: buildCopingMarkerPoleGeometry('CopingMarkerPole_Geo'),
    },
    baseOutlineMaterial,
  );
}

/**
 * Instantiates a single tracked coping marker pole group (`bodyMesh` casts shadows with
 * synchronized flutter depth material; `outlineMesh` strictly enforces `castShadow = false`).
 */
export function createCopingMarkerObject(
  gfx: GraphicsUtils,
  asset: CopingMarkerModelAsset,
  labelPrefix = 'CopingMarker',
): {
  readonly group: THREE.Group;
  readonly bodyMesh: THREE.Mesh;
  readonly outlineMesh: THREE.Mesh;
} {
  const group = new THREE.Group();
  group.name = `${labelPrefix}Group`;

  const bodyMesh = gfx.createMesh(asset.poleGeo, asset.toonMaterial, `${labelPrefix}Body`);
  bodyMesh.castShadow = true;
  bodyMesh.customDepthMaterial = asset.depthMaterial;
  gfx.syncCustomMaterials(bodyMesh);

  const outlineMesh = gfx.createMesh(asset.poleGeo, asset.outlineMaterial, `${labelPrefix}Outline`);
  outlineMesh.castShadow = false;
  outlineMesh.receiveShadow = false;

  group.add(bodyMesh, outlineMesh);
  return { group, bodyMesh, outlineMesh };
}
