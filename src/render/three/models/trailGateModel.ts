import * as THREE from 'three';
import {
  GOAL_STATIC_SIGN_DEFS,
  getGoalSignDef,
  isGoalSignId,
} from '../../../content/campaignLevels';
import { getAllStages, getStageDef } from '../../../content/stages';
import { clamp } from '../../../core/math';
import { hashCoords2DU32 } from '../../../core/rng';
import type { GraphicsUtils } from '../graphicsUtils';
import type { LandmarkModelDef } from '../landmarkTypes';
import { computeSmoothNormals } from '../smoothNormals';
import { createTexturedToonMaterial, type SharedToonMaterials } from '../toonMaterials';
import {
  type AtlasTileRect,
  buildMergedTexturedGeometry,
  buildTaperedPostGeometry,
  clamp01,
  createProceduralCanvasTexture,
  drawFolkStar,
  drawRoundedRectPath,
  makeAtlasTile,
  makeHeadlessFallbackTexture,
  type TexturedGeometryPart,
  type TileMappingSpec,
} from './proceduralModelUtils';

export const TRAIL_GATE_ATLAS_SIZE = 1024;
export const TRAIL_GATE_DEFAULT_HALF_SPAN = 10.0;
export const TRAIL_GATE_MIN_HALF_SPAN = 6.2;
export const TRAIL_GATE_MAX_HALF_SPAN = 13.2;
export const TRAIL_GATE_BEAM_Y = 10.8;
export const TRAIL_GATE_LOG_RADIUS = 0.96;

export type TrailGateSignStyle = 'mounted' | 'hanging';
export type TrailGateSignTileName = 'mountedFace' | 'hangingFace' | 'woodBack';

export const TRAIL_GATE_SIGN_TEX_SIZE = 1024;

export const TRAIL_GATE_SIGN_TILES: Readonly<Record<TrailGateSignTileName, AtlasTileRect>> = {
  // Mounted arched signboard face (bleed band y: 0..416)
  mountedFace: makeAtlasTile(16, 16, 992, 384, TRAIL_GATE_SIGN_TEX_SIZE, 0),
  // Hanging scalloped signboard face (bleed band y: 432..752)
  hangingFace: makeAtlasTile(16, 448, 992, 288, TRAIL_GATE_SIGN_TEX_SIZE, 0),
  // Dark carved wood back/edge texture (bleed band y: 768..1024)
  woodBack: makeAtlasTile(16, 784, 992, 224, TRAIL_GATE_SIGN_TEX_SIZE, 0),
};

export const TRAIL_GATE_MOUNTED_WIDTH = 10.2;
export const TRAIL_GATE_MOUNTED_SIDE_HEIGHT = 2.95;
export const TRAIL_GATE_MOUNTED_ARCH_RISE = 0.92;
export const TRAIL_GATE_MOUNTED_DEPTH = 0.48;
export const TRAIL_GATE_MOUNTED_Y = TRAIL_GATE_BEAM_Y + 0.14;
export const TRAIL_GATE_MOUNTED_Z = 1.18;

export const TRAIL_GATE_HANGING_PIVOT_Y = TRAIL_GATE_BEAM_Y - TRAIL_GATE_LOG_RADIUS;
export const TRAIL_GATE_HANGING_WIDTH = 9.0;
export const TRAIL_GATE_HANGING_HEIGHT = 2.64;
export const TRAIL_GATE_HANGING_DEPTH = 0.34;
export const TRAIL_GATE_HANGING_CENTER_Y = TRAIL_GATE_HANGING_PIVOT_Y - 2.14;
export const TRAIL_GATE_HANGING_Z = 0.16;
export const TRAIL_GATE_HANGING_ANCHOR_X = 2.46;

export function computeMountedSignScale(halfSpan: number): number {
  return clamp(halfSpan / 7.2, 1.0, 1.42);
}

export function computeHangingSignScale(halfSpan: number): number {
  return clamp(halfSpan / 7.5, 1.0, 1.35);
}

export type TrailGateBadgeShape = 'circle' | 'square' | 'diamond' | 'star' | 'none';

export interface TrailGateSignSpec {
  readonly stageId: string;
  readonly trailName: string;
  readonly badgeShape: TrailGateBadgeShape;
}

export function resolveTrailGateSignSpec(stageId?: string | null): TrailGateSignSpec {
  if (stageId) {
    const goalDef = getGoalSignDef(stageId);
    if (goalDef) {
      return {
        stageId: goalDef.id,
        trailName: goalDef.label,
        badgeShape: goalDef.badgeShape,
      };
    }
    const def = getStageDef(stageId);
    if (def) {
      return {
        stageId: def.id,
        trailName: def.shortName,
        badgeShape: def.badge.shape,
      };
    }
  }
  return {
    stageId: 'default',
    trailName: 'Alpine Trail',
    badgeShape: 'square',
  };
}

/**
 * Deterministically assigns opposite signage styles ('mounted' vs 'hanging') to the left and
 * right branches of each fork so both designs appear together with ~50/50 random alternation.
 */
export function resolveForkGateSignStyle(
  segmentId: number,
  segmentSeed: number,
  forkSide?: 'left' | 'center' | 'right',
): TrailGateSignStyle {
  if (forkSide === 'center') {
    return 'hanging';
  }
  const leftIsHanging = (hashCoords2DU32(segmentId, segmentSeed, 0x51a7e9c3) & 1) === 1;
  if (forkSide === 'right') {
    return leftIsHanging ? 'mounted' : 'hanging';
  }
  return leftIsHanging ? 'hanging' : 'mounted';
}

export type TrailGateTileName =
  | 'logBark'
  | 'postTimber'
  | 'logEnd'
  | 'snowCap'
  | 'snowDrift'
  | 'braceWood'
  | 'pineSprig'
  | 'signEdge'
  | 'wroughtIron';

export type TrailGateAtlasTile = AtlasTileRect;

export const TRAIL_GATE_ATLAS_TILES: Readonly<Record<TrailGateTileName, TrailGateAtlasTile>> = {
  // Row 0 (y: 0..256)
  logBark: makeAtlasTile(0, 0, 512, 256, TRAIL_GATE_ATLAS_SIZE),
  postTimber: makeAtlasTile(512, 0, 256, 256, TRAIL_GATE_ATLAS_SIZE),
  logEnd: makeAtlasTile(768, 0, 256, 256, TRAIL_GATE_ATLAS_SIZE),
  // Row 1 (y: 256..512)
  snowCap: makeAtlasTile(0, 256, 512, 256, TRAIL_GATE_ATLAS_SIZE),
  snowDrift: makeAtlasTile(512, 256, 256, 256, TRAIL_GATE_ATLAS_SIZE),
  braceWood: makeAtlasTile(768, 256, 256, 256, TRAIL_GATE_ATLAS_SIZE),
  // Row 2 (y: 512..768)
  pineSprig: makeAtlasTile(768, 512, 256, 256, TRAIL_GATE_ATLAS_SIZE),
  // Row 3 (y: 768..1024)
  signEdge: makeAtlasTile(0, 768, 256, 256, TRAIL_GATE_ATLAS_SIZE),
  wroughtIron: makeAtlasTile(256, 768, 256, 256, TRAIL_GATE_ATLAS_SIZE),
};

/**
 * Paints the complete 1024x1024 hand-illustrated folk trail gate texture atlas.
 */
export function drawTrailGateAtlas(ctx: CanvasRenderingContext2D): void {
  const ink = '#2f180b';
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // 1. logBark (0, 0, 512, 256) - bright golden honey-amber round log grain along U
  {
    const t = TRAIL_GATE_ATLAS_TILES.logBark;
    const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
    grad.addColorStop(0, '#9f5a14');
    grad.addColorStop(0.24, '#dd9630');
    grad.addColorStop(0.55, '#eda93e');
    grad.addColorStop(0.84, '#c37a20');
    grad.addColorStop(1, '#86470f');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    ctx.strokeStyle = '#623510';
    ctx.lineWidth = 3;
    for (const [yOff, bow] of [
      [34, 8],
      [76, -6],
      [118, 7],
      [162, -7],
      [204, 6],
      [234, -5],
    ] as const) {
      const y = t.py + yOff;
      ctx.beginPath();
      ctx.moveTo(t.px, y);
      ctx.bezierCurveTo(t.px + 150, y + bow, t.px + 340, y - bow, t.px + t.pw, y);
      ctx.stroke();
    }

    // Timber check cracks & oval grain knots
    ctx.strokeStyle = '#4c260a';
    ctx.lineWidth = 2.6;
    for (const [kx, ky] of [
      [132, 92],
      [376, 172],
    ] as const) {
      ctx.beginPath();
      ctx.ellipse(t.px + kx, t.py + ky, 24, 9, 0.06, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(t.px + 28, t.py + 136);
    ctx.lineTo(t.px + 124, t.py + 141);
    ctx.moveTo(t.px + 412, t.py + 64);
    ctx.lineTo(t.px + 492, t.py + 60);
    ctx.stroke();
  }

  // 2. postTimber (512, 0, 256, 256) - bright golden-amber hand-hewn vertical post wood
  {
    const t = TRAIL_GATE_ATLAS_TILES.postTimber;
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py);
    grad.addColorStop(0, '#9a5614');
    grad.addColorStop(0.22, '#dd9530');
    grad.addColorStop(0.54, '#eba63c');
    grad.addColorStop(0.84, '#c57c22');
    grad.addColorStop(1, '#844610');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    ctx.strokeStyle = '#5e320d';
    ctx.lineWidth = 2.8;
    for (const [xOff, bow] of [
      [36, 7],
      [82, -5],
      [128, 6],
      [176, -6],
      [218, 5],
    ] as const) {
      const x = t.px + xOff;
      ctx.beginPath();
      ctx.moveTo(x, t.py);
      ctx.bezierCurveTo(x + bow, t.py + 86, x - bow, t.py + 170, x, t.py + t.ph);
      ctx.stroke();
    }

    ctx.strokeStyle = '#472308';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.ellipse(t.px + 98, t.py + 144, 9, 20, -0.05, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 3. logEnd (768, 0, 256, 256) - spiral concentric log end-grain with radial check cracks
  {
    const t = TRAIL_GATE_ATLAS_TILES.logEnd;
    ctx.fillStyle = '#5f3414';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    const cx = t.px + t.pw * 0.5;
    const cy = t.py + t.ph * 0.5;

    ctx.fillStyle = '#ab6822';
    ctx.beginPath();
    ctx.arc(cx, cy, 122, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#eccf94';
    ctx.strokeStyle = ink;
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(cx, cy, 108, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = '#ce9f5e';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(cx, cy, 84, 0, Math.PI * 2);
    ctx.stroke();

    // Hand-drawn spiral growth rings
    ctx.strokeStyle = '#5e3415';
    ctx.lineWidth = 4.2;
    ctx.beginPath();
    const turns = 3.2;
    const steps = 96;
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const ang = f * Math.PI * 2 * turns;
      const rad = 8 + f * 84;
      const px = cx + Math.cos(ang) * rad;
      const py = cy + Math.sin(ang) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // Radial season splits
    ctx.strokeStyle = ink;
    ctx.lineWidth = 4.5;
    for (const [ang, r0, r1] of [
      [-0.45, 58, 107],
      [2.1, 66, 107],
    ] as const) {
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
      ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
      ctx.stroke();
    }
  }

  // 4. snowCap (0, 256, 512, 256) - crisp cream roof snow with wavy blue-grey lower drip edge
  {
    const t = TRAIL_GATE_ATLAS_TILES.snowCap;
    const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
    grad.addColorStop(0, '#fdfaf3');
    grad.addColorStop(0.74, '#f8f4ea');
    grad.addColorStop(0.9, '#d8e5ee');
    grad.addColorStop(1, '#bed0dd');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    // Wavy lower shadow scallop tucked cleanly along bottom drip eave
    ctx.fillStyle = '#cfdde7';
    ctx.beginPath();
    ctx.moveTo(t.px, t.py + t.ph);
    for (let i = 0; i <= 40; i++) {
      const f = i / 40;
      const x = t.px + f * t.pw;
      const y = t.py + t.ph - 26 + Math.sin(f * Math.PI * 8) * 9;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(t.px + t.pw, t.py + t.ph);
    ctx.closePath();
    ctx.fill();

    // Subtle soft upper crest highlight lines
    ctx.strokeStyle = '#d8e5ee';
    ctx.lineWidth = 4.5;
    for (const [sx, sy, sw] of [
      [64, 68, 86],
      [268, 54, 112],
      [158, 134, 94],
    ] as const) {
      ctx.beginPath();
      ctx.moveTo(t.px + sx, t.py + sy);
      ctx.quadraticCurveTo(t.px + sx + sw * 0.5, t.py + sy - 10, t.px + sx + sw, t.py + sy + 2);
      ctx.stroke();
    }
  }

  // 5. snowDrift (512, 256, 256, 256) - creamy base snowbank fading into cool alpine edge shadow
  {
    const t = TRAIL_GATE_ATLAS_TILES.snowDrift;
    const cx = t.px + t.pw * 0.5;
    const cy = t.py + t.ph * 0.45;
    const rad = ctx.createRadialGradient(cx, cy, 18, cx, cy, 140);
    rad.addColorStop(0, '#fcf9f2');
    rad.addColorStop(0.68, '#f1ece0');
    rad.addColorStop(1, '#c3d3de');
    ctx.fillStyle = rad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    ctx.strokeStyle = '#b9cbd8';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(t.px + 38, t.py + 96);
    ctx.quadraticCurveTo(t.px + 124, t.py + 80, t.px + 214, t.py + 98);
    ctx.moveTo(t.px + 54, t.py + 188);
    ctx.quadraticCurveTo(t.px + 132, t.py + 172, t.px + 206, t.py + 190);
    ctx.stroke();
  }

  // 6. braceWood (768, 256, 256, 256) - dark chestnut brace wood with hand-carved scroll linework
  {
    const t = TRAIL_GATE_ATLAS_TILES.braceWood;
    const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
    grad.addColorStop(0, '#542a11');
    grad.addColorStop(0.5, '#7e4621');
    grad.addColorStop(1, '#4c250e');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    ctx.strokeStyle = '#995c30';
    ctx.lineWidth = 5;
    for (let y = 32; y < t.ph; y += 48) {
      ctx.beginPath();
      ctx.moveTo(t.px, t.py + y);
      ctx.bezierCurveTo(t.px + 82, t.py + y - 8, t.px + 172, t.py + y + 8, t.px + t.pw, t.py + y);
      ctx.stroke();
    }
    ctx.strokeStyle = '#331708';
    ctx.lineWidth = 3.5;
    ctx.strokeRect(t.px + 5, t.py + 5, t.pw - 10, t.ph - 10);
  }

  // 7. pineSprig (768, 512, 256, 256) - evergreen spruce needles poking from base snowdrift
  {
    const t = TRAIL_GATE_ATLAS_TILES.pineSprig;
    ctx.fillStyle = '#254f2d';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    ctx.strokeStyle = '#172e1b';
    ctx.lineWidth = 4;
    for (let i = 1; i <= 6; i++) {
      const y = t.py + i * 36;
      ctx.beginPath();
      ctx.moveTo(t.px + t.pw * 0.5, t.py + t.ph);
      ctx.lineTo(t.px + 20, y);
      ctx.moveTo(t.px + t.pw * 0.5, t.py + t.ph);
      ctx.lineTo(t.px + t.pw - 20, y);
      ctx.stroke();
    }

    ctx.strokeStyle = '#47824d';
    ctx.lineWidth = 3.2;
    for (let i = 1; i <= 5; i++) {
      const y = t.py + i * 42;
      ctx.beginPath();
      ctx.moveTo(t.px + t.pw * 0.5, y + 18);
      ctx.lineTo(t.px + 44, y - 8);
      ctx.moveTo(t.px + t.pw * 0.5, y + 18);
      ctx.lineTo(t.px + t.pw - 44, y - 8);
      ctx.stroke();
    }
  }

  // 8. signEdge (0, 768, 256, 256) - dark wooden signboard thickness trim
  {
    const t = TRAIL_GATE_ATLAS_TILES.signEdge;
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py);
    grad.addColorStop(0, '#3a1f0e');
    grad.addColorStop(0.5, '#66381b');
    grad.addColorStop(1, '#361c0c');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
  }

  // 9. wroughtIron (256, 768, 256, 256) - forged charcoal-slate hanging clamps & chain links
  {
    const t = TRAIL_GATE_ATLAS_TILES.wroughtIron;
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py + t.ph);
    grad.addColorStop(0, '#454b58');
    grad.addColorStop(0.46, '#2f343e');
    grad.addColorStop(1, '#20232a');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    ctx.strokeStyle = '#5e6677';
    ctx.lineWidth = 3.2;
    for (const [x0, y0, x1, y1] of [
      [32, 54, 134, 48],
      [88, 138, 214, 132],
      [42, 204, 152, 198],
    ] as const) {
      ctx.beginPath();
      ctx.moveTo(t.px + x0, t.py + y0);
      ctx.lineTo(t.px + x1, t.py + y1);
      ctx.stroke();
    }
  }

  ctx.restore();
}

/**
 * Builds a continuous 3D concave S-scrollwork corner knee-brace curving from an inward
 * lower volute curl on the post face up into a scrolled upper volute beneath the beam.
 */
function buildCornerBraceParts(sideSign: -1 | 1): TexturedGeometryPart<TrailGateTileName>[] {
  const y0 = TRAIL_GATE_BEAM_Y;
  const u = -sideSign;
  const scrollPoints = [
    new THREE.Vector3(u * 0.94, y0 - 3.16, 0),
    new THREE.Vector3(u * 1.16, y0 - 3.44, 0),
    new THREE.Vector3(u * 0.9, y0 - 3.76, 0),
    new THREE.Vector3(u * 0.58, y0 - 3.38, 0),
    new THREE.Vector3(u * 0.9, y0 - 2.45, 0),
    new THREE.Vector3(u * 1.68, y0 - 1.54, 0),
    new THREE.Vector3(u * 2.58, y0 - 0.92, 0),
    new THREE.Vector3(u * 3.18, y0 - 1.04, 0),
    new THREE.Vector3(u * 3.22, y0 - 1.44, 0),
    new THREE.Vector3(u * 2.86, y0 - 1.4, 0),
  ];
  const scrollCurve = new THREE.CatmullRomCurve3(scrollPoints, false, 'centripetal');
  const ribCurve = new THREE.CatmullRomCurve3(
    [scrollPoints[3]!, scrollPoints[4]!, scrollPoints[5]!, scrollPoints[6]!],
    false,
    'centripetal',
  );
  const scrollRadius = 0.145;
  const ribRadius = 0.175;
  const braceDepthScale = 1.45;
  const capPoints: ReadonlyArray<readonly [THREE.Vector3, number, number]> = [
    [scrollPoints[0]!, scrollRadius, braceDepthScale],
    [scrollPoints[scrollPoints.length - 1]!, scrollRadius, braceDepthScale],
    [scrollPoints[3]!, ribRadius, braceDepthScale * 0.96],
    [scrollPoints[6]!, ribRadius, braceDepthScale * 0.96],
  ];

  const parts: TexturedGeometryPart<TrailGateTileName>[] = [
    {
      geometry: new THREE.TubeGeometry(scrollCurve, 40, scrollRadius, 8, false),
      tile: 'braceWood',
      sz: braceDepthScale,
    },
    {
      geometry: new THREE.TubeGeometry(ribCurve, 18, ribRadius, 8, false),
      tile: 'braceWood',
      sz: braceDepthScale * 0.96,
    },
  ];
  for (const [pt, radius, sz] of capPoints) {
    parts.push({
      geometry: new THREE.SphereGeometry(radius, 8, 6),
      tile: 'braceWood',
      tx: pt.x,
      ty: pt.y,
      tz: pt.z,
      sz,
    });
  }
  return parts;
}

/**
 * Builds a closed swept wavy snow blanket over the horizontal beam log with strict outward CCW winding
 * and cream top highlighting / blue-grey scalloped lower drip edges.
 */
function buildWavySnowBlanketGeometry(halfLen: number): THREE.BufferGeometry {
  const xSlices = 48;
  const profileTemplate: ReadonlyArray<readonly [z: number, yOff: number, v: number]> = [
    [1.01, 0.28, 0.04], // 0: front lower scallop drip lip
    [1.03, 0.58, 0.34], // 1: front round cheek (strictly <= 1.05 < signboard front face 1.39)
    [0.82, 0.98, 0.62], // 2: front upper shoulder
    [0.42, 1.24, 0.84], // 3: front top slope
    [0.0, 1.34, 0.96], // 4: crest spine peak
    [-0.42, 1.24, 0.84], // 5: back top slope
    [-0.82, 0.98, 0.62], // 6: back upper shoulder
    [-1.03, 0.58, 0.34], // 7: back round cheek
    [-1.01, 0.28, 0.04], // 8: back lower scallop drip lip
    [-0.56, 0.22, 0.02], // 9: inner bottom-back core (buried inside beam log)
    [0.56, 0.22, 0.02], // 10: inner bottom-front core (buried inside beam log)
  ];
  const ringCount = profileTemplate.length;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= xSlices; i++) {
    const t = i / xSlices;
    const uSpan = t * 2 - 1;
    const x = uSpan * halfLen;
    const centerSwell = 0.22 * Math.exp(-Math.pow(uSpan * 3.6, 2));
    const ridgeWave =
      0.08 * Math.sin(uSpan * Math.PI * 3.0 + 0.3) +
      0.04 * Math.cos(uSpan * Math.PI * 5.0 - 0.4) +
      centerSwell;
    const frontDrip =
      0.13 * Math.sin(uSpan * Math.PI * 4.5 + 0.5) + 0.06 * Math.cos(uSpan * Math.PI * 7.5);
    const backDrip =
      0.11 * Math.cos(uSpan * Math.PI * 4.0 - 0.4) + 0.05 * Math.sin(uSpan * Math.PI * 6.5);

    for (let j = 0; j < ringCount; j++) {
      const [baseZ, baseYOff, baseV] = profileTemplate[j]!;
      let y = TRAIL_GATE_BEAM_Y + baseYOff;
      let z = baseZ;
      if (j === 0) {
        y -= frontDrip;
      } else if (j === 1) {
        y -= frontDrip * 0.45;
        z += frontDrip * 0.1;
      } else if (j >= 2 && j <= 6) {
        const crestWeight = j === 4 ? 1.0 : j === 3 || j === 5 ? 0.82 : 0.52;
        y += ridgeWave * crestWeight;
      } else if (j === 7) {
        y -= backDrip * 0.45;
        z -= backDrip * 0.1;
      } else if (j === 8) {
        y -= backDrip;
      }
      positions.push(x, y, z);
      uvs.push(t, baseV);
    }
  }

  for (let i = 0; i < xSlices; i++) {
    const row0 = i * ringCount;
    const row1 = (i + 1) * ringCount;
    for (let j = 0; j < ringCount; j++) {
      const nextJ = (j + 1) % ringCount;
      const v00 = row0 + j;
      const v10 = row1 + j;
      const v01 = row0 + nextJ;
      const v11 = row1 + nextJ;
      indices.push(v00, v10, v01);
      indices.push(v10, v11, v01);
    }
  }

  // Dedicated flat end caps at -halfLen (-X) and +halfLen (+X) to keep cap normals clean
  const capY = TRAIL_GATE_BEAM_Y + 0.66;
  const pushCap = (rowStart: number, capX: number, uCoord: number, flipWinding: boolean): void => {
    const centerIdx = positions.length / 3;
    positions.push(capX, capY, 0);
    uvs.push(uCoord, 0.45);
    const ringStart = positions.length / 3;
    for (let j = 0; j < ringCount; j++) {
      const pIdx = (rowStart + j) * 3;
      positions.push(positions[pIdx]!, positions[pIdx + 1]!, positions[pIdx + 2]!);
      uvs.push(uvs[(rowStart + j) * 2]!, uvs[(rowStart + j) * 2 + 1]!);
    }
    for (let j = 0; j < ringCount; j++) {
      const nextJ = (j + 1) % ringCount;
      if (flipWinding) {
        indices.push(centerIdx, ringStart + nextJ, ringStart + j);
      } else {
        indices.push(centerIdx, ringStart + j, ringStart + nextJ);
      }
    }
  };
  pushCap(0, -halfLen, 0, false);
  pushCap(xSlices * ringCount, halfLen, 1, true);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildPostAssemblyGeometry(
  sideSign: -1 | 1,
  label: string,
): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<TrailGateTileName>[] = [];
  const logCapGroupTiles: Readonly<Record<number, TrailGateTileName | TileMappingSpec<TrailGateTileName>>> = {
    0: { tile: 'logBark', swapUV: true },
    1: 'logEnd',
    2: 'logEnd',
  };

  // 1. Tall tapered vertical timber post grounded to y = -1.8m so steep slopes never gap
  parts.push({
    geometry: buildTaperedPostGeometry(1.62, 1.44, 1.28, 1.14, -1.8, TRAIL_GATE_BEAM_Y - 0.16),
    tile: 'postTimber',
    groupTiles: {
      0: 'postTimber',
      1: 'braceWood',
    },
  });

  // 2. Bold outer horizontal log overhang cap with flared spiral end-grain
  parts.push({
    geometry: new THREE.CylinderGeometry(1.03, TRAIL_GATE_LOG_RADIUS, 2.35, 16, 1, false),
    tile: 'logBark',
    groupTiles: logCapGroupTiles,
    tx: sideSign * 0.52,
    ty: TRAIL_GATE_BEAM_Y,
    tz: 0,
    rz: sideSign < 0 ? Math.PI * 0.5 : -Math.PI * 0.5,
  });

  // 3. Plump outer snow bolster capping the overhanging log end cleanly to beam crest height
  parts.push(
    {
      geometry: new THREE.SphereGeometry(0.92, 12, 8),
      tile: 'snowCap',
      tx: sideSign * 0.62,
      ty: TRAIL_GATE_BEAM_Y + 0.86,
      tz: 0,
      sx: 1.38,
      sy: 0.54,
      sz: 1.08,
    },
    {
      geometry: new THREE.SphereGeometry(0.46, 10, 7),
      tile: 'snowCap',
      tx: sideSign * 1.48,
      ty: TRAIL_GATE_BEAM_Y + 0.58,
      tz: 0.28,
      sx: 0.92,
      sy: 0.72,
      sz: 0.94,
    },
  );

  // 4. Continuous 3D concave S-scrollwork corner knee-brace with lower & upper volutes
  parts.push(...buildCornerBraceParts(sideSign));

  // 5. Compact sculpted base snowdrift mounds hugging the post foot without touching twin fork neighbors
  parts.push(
    {
      geometry: new THREE.BoxGeometry(2.35, 1.7, 2.1),
      tile: 'snowDrift',
      tx: sideSign * 0.12,
      ty: -0.92,
      tz: 0,
    },
    {
      geometry: new THREE.SphereGeometry(1, 10, 7),
      tile: 'snowDrift',
      tx: sideSign * 0.76,
      ty: 0.24,
      tz: 0.16,
      sx: 1.24,
      sy: 0.88,
      sz: 1.16,
    },
    {
      geometry: new THREE.SphereGeometry(1, 10, 7),
      tile: 'snowDrift',
      tx: sideSign * -0.44,
      ty: 0.14,
      tz: 0.28,
      sx: 0.92,
      sy: 0.64,
      sz: 0.98,
    },
    {
      geometry: new THREE.SphereGeometry(1, 10, 7),
      tile: 'snowDrift',
      tx: sideSign * 0.14,
      ty: 0.1,
      tz: -0.64,
      sx: 1.22,
      sy: 0.62,
      sz: 1.02,
    },
    {
      geometry: new THREE.SphereGeometry(1, 9, 6),
      tile: 'snowDrift',
      tx: sideSign * 1.28,
      ty: 0.0,
      tz: -0.1,
      sx: 0.84,
      sy: 0.44,
      sz: 0.88,
    },
    {
      geometry: new THREE.SphereGeometry(1, 9, 6),
      tile: 'snowDrift',
      tx: sideSign * 0.18,
      ty: 0.08,
      tz: 0.76,
      sx: 1.06,
      sy: 0.48,
      sz: 0.82,
    },
  );

  // 6. Evergreen pine sprigs on the left post's outer snow shoulder (matching concept art)
  if (sideSign < 0) {
    const sprigSpecs: ReadonlyArray<{
      readonly x: number;
      readonly y: number;
      readonly z: number;
      readonly h: number;
      readonly rBottom: number;
      readonly rz: number;
      readonly rx: number;
    }> = [
      { x: -0.98, y: 1.32, z: 0.22, h: 1.18, rBottom: 0.2, rz: 0.24, rx: 0.08 },
      { x: -1.16, y: 1.1, z: -0.04, h: 0.92, rBottom: 0.18, rz: 0.58, rx: -0.06 },
      { x: -0.9, y: 1.02, z: -0.22, h: 0.78, rBottom: 0.16, rz: 0.14, rx: -0.14 },
    ];
    for (const sp of sprigSpecs) {
      parts.push({
        geometry: new THREE.CylinderGeometry(0.025, sp.rBottom, sp.h, 5),
        tile: 'pineSprig',
        tx: sp.x,
        ty: sp.y,
        tz: sp.z,
        rx: sp.rx,
        rz: sp.rz,
        sz: 0.55,
      });
    }
  }

  return buildMergedTexturedGeometry(parts, TRAIL_GATE_ATLAS_TILES, label, true);
}

function evalMountedArchTopV(u: number): number {
  const sideV =
    TRAIL_GATE_MOUNTED_SIDE_HEIGHT /
    (TRAIL_GATE_MOUNTED_SIDE_HEIGHT + TRAIL_GATE_MOUNTED_ARCH_RISE);
  const s = Math.abs(u - 0.5) * 2;
  const archFactor = s < 0.78 ? Math.pow(0.5 + 0.5 * Math.cos((Math.PI * s) / 0.78), 1.25) : 0;
  return sideV + (1 - sideV) * archFactor;
}

function sampleMountedPlaqueContourUV(): readonly (readonly [number, number])[] {
  const sideV =
    TRAIL_GATE_MOUNTED_SIDE_HEIGHT /
    (TRAIL_GATE_MOUNTED_SIDE_HEIGHT + TRAIL_GATE_MOUNTED_ARCH_RISE);
  const rU = 0.025;
  const rV = 0.072;
  const cornerSteps = 4;
  const archSteps = 32;
  const pts: [number, number][] = [];

  // Bottom-left corner (left edge -> bottom edge)
  for (let i = 0; i <= cornerSteps; i++) {
    const ang = Math.PI + (i / cornerSteps) * (Math.PI * 0.5);
    pts.push([rU + Math.cos(ang) * rU, rV + Math.sin(ang) * rV]);
  }
  // Bottom-right corner (bottom edge -> right edge)
  for (let i = 0; i <= cornerSteps; i++) {
    const ang = Math.PI * 1.5 + (i / cornerSteps) * (Math.PI * 0.5);
    pts.push([1 - rU + Math.cos(ang) * rU, rV + Math.sin(ang) * rV]);
  }
  // Top-right shoulder corner (right edge -> top shoulder)
  for (let i = 0; i <= cornerSteps; i++) {
    const ang = (i / cornerSteps) * (Math.PI * 0.5);
    pts.push([1 - rU + Math.cos(ang) * rU, sideV - rV + Math.sin(ang) * rV]);
  }
  // Arched ogee top edge sampled right-to-left (strictly between shoulder corners)
  for (let k = 1; k < archSteps; k++) {
    const u = 1 - rU + (rU - (1 - rU)) * (k / archSteps);
    pts.push([u, evalMountedArchTopV(u)]);
  }
  // Top-left shoulder corner (top shoulder -> left edge)
  for (let i = 0; i <= cornerSteps; i++) {
    const ang = Math.PI * 0.5 + (i / cornerSteps) * (Math.PI * 0.5);
    pts.push([rU + Math.cos(ang) * rU, sideV - rV + Math.sin(ang) * rV]);
  }

  return pts;
}

function evalHangingRightEarU(a: number): number {
  const cosTerm = Math.max(0, Math.cos(a * Math.PI * 0.5));
  return 0.89 + 0.025 * (1 - a * a) + 0.085 * Math.pow(cosTerm, 1.5);
}

function sampleHangingPlaqueContourUV(): readonly (readonly [number, number])[] {
  const earSteps = 16;
  const pts: [number, number][] = [];

  // Right scalloped ear lobe (bottom -> peak -> top)
  for (let k = 0; k <= earSteps; k++) {
    const a = -1 + (2 * k) / earSteps;
    pts.push([evalHangingRightEarU(a), 0.5 + 0.5 * a]);
  }
  // Left scalloped ear lobe (top -> peak -> bottom)
  for (let k = 0; k <= earSteps; k++) {
    const a = 1 - (2 * k) / earSteps;
    pts.push([1 - evalHangingRightEarU(a), 0.5 + 0.5 * a]);
  }

  return pts;
}

interface ExtrudedPlaqueSpec {
  readonly contourUV: readonly (readonly [number, number])[];
  readonly width: number;
  readonly height: number;
  readonly yBottom: number;
  readonly depth: number;
  readonly zCenter: number;
  readonly frontTile: AtlasTileRect;
  readonly edgeTile: AtlasTileRect;
  readonly centerU: number;
  readonly centerV: number;
  readonly label: string;
}

function mapTileU(tile: AtlasTileRect, u: number): number {
  return tile.u0 + clamp01(u) * (tile.u1 - tile.u0);
}

function mapTileV(tile: AtlasTileRect, v: number): number {
  return tile.v0 + clamp01(v) * (tile.v1 - tile.v0);
}

function buildExtrudedPlaqueGeometry(spec: ExtrudedPlaqueSpec): THREE.BufferGeometry {
  const {
    contourUV,
    width,
    height,
    yBottom,
    depth,
    zCenter,
    frontTile,
    edgeTile,
    centerU,
    centerV,
    label,
  } = spec;
  const n = contourUV.length;
  const zFront = zCenter + depth * 0.5;
  const zBack = zCenter - depth * 0.5;
  const cx = (centerU - 0.5) * width;
  const cy = yBottom + centerV * height;

  const perimeterCum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const [u0, v0] = contourUV[i]!;
    const [u1, v1] = contourUV[(i + 1) % n]!;
    const dx = (u1 - u0) * width;
    const dy = (v1 - v0) * height;
    perimeterCum[i + 1] = perimeterCum[i]! + Math.hypot(dx, dy);
  }
  const totalPerimeter = Math.max(1e-6, perimeterCum[n]!);

  const positions: number[] = [];
  const uvs: number[] = [];

  const pushTri = (
    ax: number,
    ay: number,
    az: number,
    au: number,
    av: number,
    bx: number,
    by: number,
    bz: number,
    bu: number,
    bv: number,
    cxp: number,
    cyp: number,
    czp: number,
    cu: number,
    cv: number,
  ): void => {
    positions.push(ax, ay, az, bx, by, bz, cxp, cyp, czp);
    uvs.push(au, av, bu, bv, cu, cv);
  };

  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const [u0, v0] = contourUV[i]!;
    const [u1, v1] = contourUV[next]!;
    const x0 = (u0 - 0.5) * width;
    const y0 = yBottom + v0 * height;
    const x1 = (u1 - 0.5) * width;
    const y1 = yBottom + v1 * height;
    if (Math.hypot(x1 - x0, y1 - y0) <= 1e-7) continue;

    // Front face (+Z normal, CCW fan)
    pushTri(
      cx,
      cy,
      zFront,
      mapTileU(frontTile, centerU),
      mapTileV(frontTile, centerV),
      x0,
      y0,
      zFront,
      mapTileU(frontTile, u0),
      mapTileV(frontTile, v0),
      x1,
      y1,
      zFront,
      mapTileU(frontTile, u1),
      mapTileV(frontTile, v1),
    );

    // Back face (-Z normal, reversed fan)
    pushTri(
      cx,
      cy,
      zBack,
      mapTileU(edgeTile, centerU),
      mapTileV(edgeTile, centerV),
      x1,
      y1,
      zBack,
      mapTileU(edgeTile, u1),
      mapTileV(edgeTile, v1),
      x0,
      y0,
      zBack,
      mapTileU(edgeTile, u0),
      mapTileV(edgeTile, v0),
    );

    // Perimeter thickness edge (outward normal)
    const s0 = perimeterCum[i]! / totalPerimeter;
    const s1 = perimeterCum[i + 1]! / totalPerimeter;
    const edgeU0 = mapTileU(edgeTile, s0);
    const edgeU1 = mapTileU(edgeTile, s1);
    const edgeVFront = mapTileV(edgeTile, 0.85);
    const edgeVBack = mapTileV(edgeTile, 0.15);

    pushTri(
      x0,
      y0,
      zFront,
      edgeU0,
      edgeVFront,
      x0,
      y0,
      zBack,
      edgeU0,
      edgeVBack,
      x1,
      y1,
      zBack,
      edgeU1,
      edgeVBack,
    );
    pushTri(
      x0,
      y0,
      zFront,
      edgeU0,
      edgeVFront,
      x1,
      y1,
      zBack,
      edgeU1,
      edgeVBack,
      x1,
      y1,
      zFront,
      edgeU1,
      edgeVFront,
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.name = label;
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  computeSmoothNormals(geo);
  return geo;
}

/**
 * Builds a closed wavy snow blanket crowning the arched crest of the mounted signboard without
 * overlapping the front lettering or sun ornament.
 */
function buildMountedSnowCapGeometry(): THREE.BufferGeometry {
  const xSlices = 36;
  const totalH = TRAIL_GATE_MOUNTED_SIDE_HEIGHT + TRAIL_GATE_MOUNTED_ARCH_RISE;
  const yBottom = -TRAIL_GATE_MOUNTED_SIDE_HEIGHT * 0.5;
  const profileTemplate: ReadonlyArray<readonly [z: number, yOff: number, v: number]> = [
    [0.225, -0.015, 0.04], // 0: front lower drip lip (strictly <= 0.232 < plaque front 0.24)
    [0.23, 0.13, 0.34], // 1: front round cheek
    [0.17, 0.32, 0.62], // 2: front upper shoulder
    [0.08, 0.44, 0.84], // 3: front top slope
    [0.0, 0.49, 0.96], // 4: crest spine peak
    [-0.1, 0.43, 0.84], // 5: back top slope
    [-0.21, 0.3, 0.62], // 6: back upper shoulder
    [-0.27, 0.12, 0.34], // 7: back round cheek
    [-0.25, -0.05, 0.04], // 8: back lower drip lip
    [-0.13, -0.09, 0.02], // 9: inner back core (buried inside plaque top)
    [0.13, -0.06, 0.02], // 10: inner front core (buried inside plaque top)
  ];
  const ringCount = profileTemplate.length;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= xSlices; i++) {
    const t = i / xSlices;
    const u = -0.01 + t * 1.02;
    const uClamped = clamp01(u);
    const x = (u - 0.5) * TRAIL_GATE_MOUNTED_WIDTH;
    const archY = yBottom + evalMountedArchTopV(uClamped) * totalH;

    const edgeDist = Math.min(uClamped, 1 - uClamped);
    const edgeSmooth = clamp01(edgeDist / 0.08);
    const endTaper = 0.58 + 0.42 * (edgeSmooth * edgeSmooth * (3 - 2 * edgeSmooth));
    const centerCrown = 0.07 * Math.exp(-Math.pow((uClamped - 0.5) * 3.5, 2));
    const wave =
      0.045 * Math.sin(uClamped * Math.PI * 5.0 + 0.3) +
      0.025 * Math.cos(uClamped * Math.PI * 3.0) +
      centerCrown;
    const frontDrip = 0.024 * Math.sin(uClamped * Math.PI * 6.0 + 0.4);
    const backDrip = 0.024 * Math.cos(uClamped * Math.PI * 5.5 - 0.3);

    for (let j = 0; j < ringCount; j++) {
      const [baseZ, baseYOff, baseV] = profileTemplate[j]!;
      let y = archY + baseYOff * (baseYOff > 0 ? endTaper : 1);
      let z = baseZ;
      if (j === 0) {
        y -= frontDrip;
      } else if (j === 1) {
        y -= frontDrip * 0.45;
      } else if (j >= 2 && j <= 6) {
        const crestWeight = j === 4 ? 1.0 : j === 3 || j === 5 ? 0.82 : 0.52;
        y += wave * crestWeight * endTaper;
      } else if (j === 7) {
        y -= backDrip * 0.45;
      } else if (j === 8) {
        y -= backDrip;
      }
      positions.push(x, y, z);
      uvs.push(t, baseV);
    }
  }

  for (let i = 0; i < xSlices; i++) {
    const row0 = i * ringCount;
    const row1 = (i + 1) * ringCount;
    for (let j = 0; j < ringCount; j++) {
      const nextJ = (j + 1) % ringCount;
      const v00 = row0 + j;
      const v10 = row1 + j;
      const v01 = row0 + nextJ;
      const v11 = row1 + nextJ;
      indices.push(v00, v10, v01);
      indices.push(v10, v11, v01);
    }
  }

  const endArchY = yBottom + evalMountedArchTopV(0) * totalH;
  const pushCap = (rowStart: number, capX: number, uCoord: number, flipWinding: boolean): void => {
    const centerIdx = positions.length / 3;
    positions.push(capX, endArchY + 0.14, 0);
    uvs.push(uCoord, 0.45);
    const ringStart = positions.length / 3;
    for (let j = 0; j < ringCount; j++) {
      const pIdx = (rowStart + j) * 3;
      positions.push(positions[pIdx]!, positions[pIdx + 1]!, positions[pIdx + 2]!);
      uvs.push(uvs[(rowStart + j) * 2]!, uvs[(rowStart + j) * 2 + 1]!);
    }
    for (let j = 0; j < ringCount; j++) {
      const nextJ = (j + 1) % ringCount;
      if (flipWinding) {
        indices.push(centerIdx, ringStart + nextJ, ringStart + j);
      } else {
        indices.push(centerIdx, ringStart + j, ringStart + nextJ);
      }
    }
  };
  pushCap(0, -0.51 * TRAIL_GATE_MOUNTED_WIDTH, 0, false);
  pushCap(xSlices * ringCount, 0.51 * TRAIL_GATE_MOUNTED_WIDTH, 1, true);

  const rawGeo = new THREE.BufferGeometry();
  rawGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  rawGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  rawGeo.setIndex(indices);
  rawGeo.computeVertexNormals();

  return buildMergedTexturedGeometry<TrailGateTileName>(
    [{ geometry: rawGeo, tile: 'snowCap' }],
    TRAIL_GATE_ATLAS_TILES,
    'TrailGateMountedSnowCapGeo',
    true,
  );
}

/**
 * Builds the twin wrought-iron beam clamp straps, interlocking hanging chain links, and top
 * clasp brackets in pivot-local coordinates relative to `TRAIL_GATE_HANGING_PIVOT_Y`.
 */
function buildHangingHardwareGeometry(): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<TrailGateTileName>[] = [];
  const z = TRAIL_GATE_HANGING_Z;

  for (const sideSign of [-1, 1] as const) {
    const x = sideSign * TRAIL_GATE_HANGING_ANCHOR_X;
    parts.push(
      // Beam underside clevis clamp & through-bolt (spans -0.11..+0.31 relative to beam bottom)
      {
        geometry: new THREE.BoxGeometry(0.46, 0.42, 0.46),
        tile: 'wroughtIron',
        tx: x,
        ty: 0.1,
        tz: z,
      },
      {
        geometry: new THREE.CylinderGeometry(0.065, 0.065, 0.56, 10),
        tile: 'wroughtIron',
        tx: x,
        ty: -0.04,
        tz: z,
        rx: Math.PI * 0.5,
      },
      // Interlocking chain links
      {
        geometry: new THREE.TorusGeometry(0.15, 0.038, 8, 16),
        tile: 'wroughtIron',
        tx: x,
        ty: -0.18,
        tz: z,
      },
      {
        geometry: new THREE.TorusGeometry(0.14, 0.036, 8, 16),
        tile: 'wroughtIron',
        tx: x,
        ty: -0.4,
        tz: z,
        ry: Math.PI * 0.5,
      },
      {
        geometry: new THREE.TorusGeometry(0.14, 0.036, 8, 16),
        tile: 'wroughtIron',
        tx: x,
        ty: -0.62,
        tz: z,
      },
      // Forged clasp saddle & rivet clamping onto hanging plaque top rim (localY = -0.82)
      {
        geometry: new THREE.BoxGeometry(0.46, 0.28, TRAIL_GATE_HANGING_DEPTH + 0.1),
        tile: 'wroughtIron',
        tx: x,
        ty: -0.8,
        tz: z,
      },
      {
        geometry: new THREE.CylinderGeometry(0.055, 0.055, TRAIL_GATE_HANGING_DEPTH + 0.16, 10),
        tile: 'wroughtIron',
        tx: x,
        ty: -0.86,
        tz: z,
        rx: Math.PI * 0.5,
      },
    );
  }

  return buildMergedTexturedGeometry(
    parts,
    TRAIL_GATE_ATLAS_TILES,
    'TrailGateHangingHardwareGeo',
    true,
  );
}

const MOUNTED_CONTOUR_UV = sampleMountedPlaqueContourUV();
const HANGING_CONTOUR_UV = sampleHangingPlaqueContourUV();

type PixelPoint = readonly [number, number];

function contourUVToPixels(
  contourUV: readonly (readonly [number, number])[],
  tile: AtlasTileRect,
): PixelPoint[] {
  const out: PixelPoint[] = [];
  for (let i = 0; i < contourUV.length; i++) {
    const [u, v] = contourUV[i]!;
    out.push([tile.px + u * tile.pw, tile.py + (1 - v) * tile.ph]);
  }
  return out;
}

function insetContourPixels(pts: readonly PixelPoint[], insetPx: number): PixelPoint[] {
  const n = pts.length;
  const out: PixelPoint[] = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n]!;
    const curr = pts[i]!;
    const next = pts[(i + 1) % n]!;

    const e1x = curr[0] - prev[0];
    const e1y = curr[1] - prev[1];
    const len1 = Math.max(1e-6, Math.hypot(e1x, e1y));
    const n1x = e1y / len1;
    const n1y = -e1x / len1;

    const e2x = next[0] - curr[0];
    const e2y = next[1] - curr[1];
    const len2 = Math.max(1e-6, Math.hypot(e2x, e2y));
    const n2x = e2y / len2;
    const n2y = -e2x / len2;

    const sx = n1x + n2x;
    const sy = n1y + n2y;
    const sLen = Math.hypot(sx, sy);
    const ax = sLen > 1e-6 ? sx / sLen : n1x;
    const ay = sLen > 1e-6 ? sy / sLen : n1y;
    const miterDot = Math.max(0.55, ax * n1x + ay * n1y);
    const dist = insetPx / miterDot;
    out.push([curr[0] + ax * dist, curr[1] + ay * dist]);
  }
  return out;
}

function tracePixelContour(ctx: CanvasRenderingContext2D, pts: readonly PixelPoint[]): void {
  if (pts.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i]![0], pts[i]![1]);
  }
  ctx.closePath();
}

function drawWoodPlaqueBackdrop(
  ctx: CanvasRenderingContext2D,
  tile: AtlasTileRect,
  outerPts: readonly PixelPoint[],
  innerTrimInsetPx: number,
): void {
  ctx.save();
  tracePixelContour(ctx, outerPts);
  ctx.clip();

  // Deep roasted dark walnut face for ~10:1 contrast behind crisp white lettering
  const woodGrad = ctx.createLinearGradient(tile.px, tile.py, tile.px, tile.py + tile.ph);
  woodGrad.addColorStop(0, '#3e1d0b');
  woodGrad.addColorStop(0.28, '#562b12');
  woodGrad.addColorStop(0.7, '#47220d');
  woodGrad.addColorStop(1, '#301507');
  ctx.fillStyle = woodGrad;
  ctx.fillRect(tile.px, tile.py, tile.pw, tile.ph);

  // Subtle low-contrast walnut wood grain curves
  ctx.strokeStyle = 'rgba(22, 9, 3, 0.28)';
  ctx.lineWidth = 3;
  const grainRows = 7;
  for (let r = 1; r <= grainRows; r++) {
    const gy = tile.py + (r / (grainRows + 1)) * tile.ph;
    const bow = (r % 2 === 0 ? 1 : -1) * 6;
    ctx.beginPath();
    ctx.moveTo(tile.px, gy);
    ctx.bezierCurveTo(
      tile.px + tile.pw * 0.32,
      gy + bow,
      tile.px + tile.pw * 0.68,
      gy - bow,
      tile.px + tile.pw,
      gy,
    );
    ctx.stroke();
  }

  // Carved dark walnut outer plank border & warm-oak inner rim highlight
  ctx.strokeStyle = '#261005';
  ctx.lineWidth = 18;
  tracePixelContour(ctx, outerPts);
  ctx.stroke();

  const bevelPts = insetContourPixels(outerPts, 9);
  ctx.strokeStyle = '#b97838';
  ctx.lineWidth = 3.5;
  tracePixelContour(ctx, bevelPts);
  ctx.stroke();

  // Recessed thin warm-gold inner frame trim
  const trimPts = insetContourPixels(outerPts, innerTrimInsetPx);
  ctx.strokeStyle = '#291206';
  ctx.lineWidth = 5.5;
  tracePixelContour(ctx, trimPts);
  ctx.stroke();

  ctx.strokeStyle = '#e6be72';
  ctx.lineWidth = 2.8;
  tracePixelContour(ctx, trimPts);
  ctx.stroke();

  ctx.restore();

  // Crisp outer ink outline framing silhouette
  ctx.strokeStyle = '#1e0b03';
  ctx.lineWidth = 5;
  tracePixelContour(ctx, outerPts);
  ctx.stroke();
}

function drawFourPointSparkle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: string,
): void {
  const inner = radius * 0.28;
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(cx, cy - radius);
  ctx.lineTo(cx + inner, cy - inner);
  ctx.lineTo(cx + radius, cy);
  ctx.lineTo(cx + inner, cy + inner);
  ctx.lineTo(cx, cy + radius);
  ctx.lineTo(cx - inner, cy + inner);
  ctx.lineTo(cx - radius, cy);
  ctx.lineTo(cx - inner, cy - inner);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawMountedArchScrollwork(ctx: CanvasRenderingContext2D, tile: AtlasTileRect): void {
  const cx = tile.px + tile.pw * 0.5;
  const sunY = tile.py + tile.ph * 0.155;
  const gold = '#ebca80';
  const darkGold = '#2a1206';

  ctx.save();
  // Compact curling arch vine scrolls tucked cleanly into top crest above lettering
  for (const dir of [-1, 1] as const) {
    ctx.strokeStyle = darkGold;
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(cx + dir * 22, sunY + 3);
    ctx.bezierCurveTo(
      cx + dir * 56,
      sunY - 5,
      cx + dir * 86,
      sunY + 20,
      cx + dir * 116,
      sunY + 18,
    );
    ctx.stroke();

    ctx.strokeStyle = gold;
    ctx.lineWidth = 2.4;
    ctx.stroke();

    ctx.strokeStyle = gold;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(cx + dir * 66, sunY + 14, 5.5, 0, Math.PI * 1.45, dir < 0);
    ctx.stroke();

    ctx.fillStyle = gold;
    ctx.beginPath();
    ctx.arc(cx + dir * 121, sunY + 19, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Folk sun crest at center of arch
  drawFolkStar(ctx, cx, sunY, 14, 9, gold);
  ctx.fillStyle = darkGold;
  ctx.beginPath();
  ctx.arc(cx, sunY, 8.8, 0, Math.PI * 2);
  ctx.fill();

  const sunGrad = ctx.createRadialGradient(cx - 2, sunY - 2, 1, cx, sunY, 8.5);
  sunGrad.addColorStop(0, '#ffeba3');
  sunGrad.addColorStop(1, '#d89836');
  ctx.fillStyle = sunGrad;
  ctx.beginPath();
  ctx.arc(cx, sunY, 7.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawHangingEarFlourishes(ctx: CanvasRenderingContext2D, tile: AtlasTileRect): void {
  const cy = tile.py + tile.ph * 0.5;
  const gold = '#e8c37a';
  const darkInk = '#291206';

  ctx.save();
  for (const dir of [-1, 1] as const) {
    const tipX = tile.px + tile.pw * (dir < 0 ? 0.055 : 0.945);
    const innerX = tipX - dir * 24;

    ctx.strokeStyle = gold;
    ctx.lineWidth = 2.4;
    for (const yDir of [-1, 1] as const) {
      ctx.beginPath();
      ctx.moveTo(tipX, cy);
      ctx.quadraticCurveTo(tipX - dir * 12, cy + yDir * 22, innerX, cy + yDir * 14);
      ctx.stroke();

      ctx.fillStyle = gold;
      ctx.beginPath();
      ctx.arc(innerX, cy + yDir * 14, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
    drawFourPointSparkle(ctx, tipX - dir * 7, cy, 5.5, gold);
  }

  // Subtle brass/iron upper bracket rivet accents aligned with chain anchors
  for (const u of [0.227, 0.773] as const) {
    const rx = tile.px + tile.pw * u;
    const ry = tile.py + 10;
    ctx.fillStyle = darkInk;
    ctx.beginPath();
    ctx.arc(rx, ry, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#c89a56';
    ctx.beginPath();
    ctx.arc(rx, ry, 3.4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

function drawTrailBadgeIcon(
  ctx: CanvasRenderingContext2D,
  shape: TrailGateBadgeShape,
  cx: number,
  cy: number,
  size: number,
): void {
  if (shape === 'none') return;
  const crispWhite = '#ffffff';
  const darkEdge = '#1a0a03';
  ctx.save();

  if (shape === 'circle') {
    const r = size * 0.46;
    ctx.fillStyle = darkEdge;
    ctx.beginPath();
    ctx.arc(cx, cy + 2.5, r + 6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = crispWhite;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 4.8, 0, Math.PI * 2);
    ctx.fill();

    const grad = ctx.createLinearGradient(cx, cy - r, cx, cy + r);
    grad.addColorStop(0, '#36dc60');
    grad.addColorStop(1, '#148836');
    ctx.fillStyle = grad;
    ctx.strokeStyle = '#0d5722';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 0.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.4)';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.68, -Math.PI * 0.78, -Math.PI * 0.22);
    ctx.stroke();
  } else if (shape === 'square') {
    const half = size * 0.43;
    const rad = Math.max(5, size * 0.14);

    ctx.fillStyle = darkEdge;
    drawRoundedRectPath(
      ctx,
      cx - half - 5.5,
      cy - half - 3,
      (half + 5.5) * 2,
      (half + 5.5) * 2,
      rad + 4,
    );
    ctx.fill();

    ctx.fillStyle = crispWhite;
    drawRoundedRectPath(
      ctx,
      cx - half - 4.5,
      cy - half - 4.5,
      (half + 4.5) * 2,
      (half + 4.5) * 2,
      rad + 3,
    );
    ctx.fill();

    const grad = ctx.createLinearGradient(cx, cy - half, cx, cy + half);
    grad.addColorStop(0, '#468df9');
    grad.addColorStop(1, '#174fb8');
    ctx.fillStyle = grad;
    ctx.strokeStyle = '#10357a';
    ctx.lineWidth = 2.5;
    drawRoundedRectPath(ctx, cx - half + 0.5, cy - half + 0.5, (half - 0.5) * 2, (half - 0.5) * 2, rad);
    ctx.fill();
    ctx.stroke();
  } else if (shape === 'star') {
    const outerR = size * 0.48;
    const innerR = outerR * 0.45;
    const traceStar = (rScale: number, dy = 0): void => {
      ctx.beginPath();
      for (let i = 0; i < 10; i++) {
        const angle = -Math.PI * 0.5 + (i * Math.PI) / 5;
        const r = (i % 2 === 0 ? outerR : innerR) * rScale;
        const sx = cx + Math.cos(angle) * r;
        const sy = cy + dy + Math.sin(angle) * r;
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.closePath();
    };

    ctx.fillStyle = darkEdge;
    traceStar(1.22, 2.5);
    ctx.fill();

    ctx.fillStyle = crispWhite;
    traceStar(1.16, 0);
    ctx.fill();

    const grad = ctx.createLinearGradient(cx, cy - outerR, cx, cy + outerR);
    grad.addColorStop(0, '#fef08a');
    grad.addColorStop(1, '#d97706');
    ctx.fillStyle = grad;
    ctx.strokeStyle = '#92400e';
    ctx.lineWidth = 2.4;
    traceStar(1.0, 0);
    ctx.fill();
    ctx.stroke();
  } else {
    const rx = size * 0.44;
    const ry = size * 0.52;
    const traceDiamond = (expand: number, dy = 0): void => {
      ctx.beginPath();
      ctx.moveTo(cx, cy + dy - (ry + expand));
      ctx.lineTo(cx + (rx + expand), cy + dy);
      ctx.lineTo(cx, cy + dy + (ry + expand));
      ctx.lineTo(cx - (rx + expand), cy + dy);
      ctx.closePath();
    };

    ctx.fillStyle = darkEdge;
    traceDiamond(7, 2.5);
    ctx.fill();

    ctx.fillStyle = crispWhite;
    traceDiamond(5.2, 0);
    ctx.fill();

    const grad = ctx.createLinearGradient(cx, cy - ry, cx, cy + ry);
    grad.addColorStop(0, '#2a303c');
    grad.addColorStop(1, '#090a0e');
    ctx.fillStyle = grad;
    traceDiamond(0, 0);
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(cx - rx * 0.72, cy);
    ctx.lineTo(cx, cy - ry * 0.72);
    ctx.lineTo(cx + rx * 0.72, cy);
    ctx.stroke();
  }

  ctx.restore();
}

function measureSingleWidth(ctx: CanvasRenderingContext2D, text: string, fontPx: number): number {
  const fn = (ctx as unknown as { measureText?: (s: string) => { width?: number } }).measureText;
  if (typeof fn === 'function') {
    const metrics = fn.call(ctx, text);
    if (
      metrics &&
      typeof metrics.width === 'number' &&
      Number.isFinite(metrics.width) &&
      metrics.width > 0
    ) {
      return metrics.width;
    }
  }
  return text.length * fontPx * 0.62;
}

const TRAIL_GATE_SIGN_FONT_FAMILY =
  'Outfit, system-ui, -apple-system, BlinkMacSystemFont, sans-serif';

function measureTrackedTitleWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  fontPx: number,
): number {
  if (text.length === 0) return 0;
  const letterTrack = fontPx * 0.055;
  const spaceAdv = Math.max(fontPx * 0.4, measureSingleWidth(ctx, ' ', fontPx) * 1.45);
  let total = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === ' ') {
      total += spaceAdv;
    } else {
      total += measureSingleWidth(ctx, ch, fontPx);
      if (i + 1 < text.length && text[i + 1] !== ' ') {
        total += letterTrack;
      }
    }
  }
  return total;
}

function drawTrackedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  startX: number,
  y: number,
  fontPx: number,
  mode: 'fill' | 'stroke',
): void {
  const letterTrack = fontPx * 0.055;
  const spaceAdv = Math.max(fontPx * 0.4, measureSingleWidth(ctx, ' ', fontPx) * 1.45);
  let cursorX = startX;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === ' ') {
      cursorX += spaceAdv;
      continue;
    }
    const chW = measureSingleWidth(ctx, ch, fontPx);
    if (mode === 'stroke') {
      ctx.strokeText(ch, cursorX, y);
    } else {
      ctx.fillText(ch, cursorX, y);
    }
    cursorX += chW;
    if (i + 1 < text.length && text[i + 1] !== ' ') {
      cursorX += letterTrack;
    }
  }
}

function drawBadgeAndTrailTitle(
  ctx: CanvasRenderingContext2D,
  spec: TrailGateSignSpec,
  centerX: number,
  centerY: number,
  maxContentW: number,
  initialFontPx: number,
  minFontPx: number,
  maxBadgeD: number,
  flankStars: boolean,
): void {
  const displayText = spec.trailName.toUpperCase();
  const hasBadge = spec.badgeShape !== 'none';
  let fontPx = initialFontPx;
  let badgeD = hasBadge ? Math.min(maxBadgeD, Math.round(fontPx * 0.96)) : 0;
  let gap = hasBadge ? Math.round(fontPx * 0.32) : 0;
  let textW = 0;

  while (fontPx >= minFontPx) {
    ctx.font = `800 ${fontPx}px ${TRAIL_GATE_SIGN_FONT_FAMILY}`;
    textW = measureTrackedTitleWidth(ctx, displayText, fontPx);
    badgeD = hasBadge ? Math.min(maxBadgeD, Math.round(fontPx * 0.96)) : 0;
    gap = hasBadge ? Math.round(fontPx * 0.32) : 0;
    if (badgeD + gap + textW <= maxContentW || fontPx <= minFontPx) {
      break;
    }
    fontPx = Math.max(minFontPx, fontPx - 2);
  }

  const totalW = badgeD + gap + textW;
  const x0 = centerX - totalW * 0.5;
  const badgeCx = x0 + badgeD * 0.5;
  const textStartX = x0 + badgeD + gap;
  const textY = centerY + fontPx * 0.03;

  if (hasBadge) {
    drawTrailBadgeIcon(ctx, spec.badgeShape, badgeCx, centerY, badgeD);
  }

  ctx.save();
  ctx.font = `800 ${fontPx}px ${TRAIL_GATE_SIGN_FONT_FAMILY}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Crisp dark drop shadow for instant legibility without choking thin serifs
  ctx.fillStyle = '#160802';
  drawTrackedText(
    ctx,
    displayText,
    textStartX + fontPx * 0.03,
    textY + fontPx * 0.065,
    fontPx,
    'fill',
  );

  // Subtle dark hairline edge separating bright lettering from walnut backdrop
  ctx.strokeStyle = '#240e04';
  ctx.lineWidth = Math.max(2, Math.round(fontPx * 0.045));
  drawTrackedText(ctx, displayText, textStartX, textY, fontPx, 'stroke');

  // High-contrast bright white-ivory fill gradient
  const textGrad = ctx.createLinearGradient(0, textY - fontPx * 0.45, 0, textY + fontPx * 0.45);
  textGrad.addColorStop(0, '#ffffff');
  textGrad.addColorStop(0.68, '#fffcf2');
  textGrad.addColorStop(1, '#f4ebd4');
  ctx.fillStyle = textGrad;
  drawTrackedText(ctx, displayText, textStartX, textY, fontPx, 'fill');
  ctx.restore();

  if (flankStars && totalW <= maxContentW - 44) {
    const starOffset = totalW * 0.5 + 20;
    drawFourPointSparkle(ctx, centerX - starOffset, centerY, 8, '#ebca80');
    drawFourPointSparkle(ctx, centerX + starOffset, centerY, 8, '#ebca80');
  }
}

/**
 * Paints both the mounted arched signboard face and the suspended scalloped hanging signboard
 * face (plus matching walnut back/edge texture) onto a shared 1024x1024 Canvas2D sheet for a trail.
 */
export function drawTrailGateSignSheet(
  ctx: CanvasRenderingContext2D,
  spec: TrailGateSignSpec,
): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Bleed-safe dark carved walnut background across full 1024x1024 sheet
  ctx.fillStyle = '#261005';
  ctx.fillRect(0, 0, TRAIL_GATE_SIGN_TEX_SIZE, TRAIL_GATE_SIGN_TEX_SIZE);

  // 1. Back / side thickness wood grain band (y: 768..1024)
  {
    const t = TRAIL_GATE_SIGN_TILES.woodBack;
    const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
    grad.addColorStop(0, '#44220c');
    grad.addColorStop(0.5, '#582c12');
    grad.addColorStop(1, '#321707');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 768, TRAIL_GATE_SIGN_TEX_SIZE, 256);

    ctx.strokeStyle = '#240f04';
    ctx.lineWidth = 3.2;
    for (let r = 1; r <= 4; r++) {
      const gy = t.py + (r / 5) * t.ph;
      ctx.beginPath();
      ctx.moveTo(t.px, gy);
      ctx.bezierCurveTo(
        t.px + t.pw * 0.3,
        gy + (r % 2 === 0 ? 6 : -6),
        t.px + t.pw * 0.7,
        gy - (r % 2 === 0 ? 6 : -6),
        t.px + t.pw,
        gy,
      );
      ctx.stroke();
    }
  }

  // 2. Mounted arched-crest signboard face
  {
    const t = TRAIL_GATE_SIGN_TILES.mountedFace;
    const outerPts = contourUVToPixels(MOUNTED_CONTOUR_UV, t);
    drawWoodPlaqueBackdrop(ctx, t, outerPts, 17);
    drawMountedArchScrollwork(ctx, t);
    drawBadgeAndTrailTitle(
      ctx,
      spec,
      t.px + t.pw * 0.5,
      t.py + t.ph * 0.625,
      890,
      112,
      44,
      112,
      true,
    );
  }

  // 3. Hanging scalloped signboard face
  {
    const t = TRAIL_GATE_SIGN_TILES.hangingFace;
    const outerPts = contourUVToPixels(HANGING_CONTOUR_UV, t);
    drawWoodPlaqueBackdrop(ctx, t, outerPts, 15);
    drawHangingEarFlourishes(ctx, t);
    drawBadgeAndTrailTitle(
      ctx,
      spec,
      t.px + t.pw * 0.5,
      t.py + t.ph * 0.51,
      830,
      104,
      42,
      104,
      false,
    );
  }

  ctx.restore();
}

export interface TrailGateGeometries {
  readonly beamCenterGeo: THREE.BufferGeometry;
  readonly leftPostGeo: THREE.BufferGeometry;
  readonly rightPostGeo: THREE.BufferGeometry;
  readonly mountedPlaqueGeo: THREE.BufferGeometry;
  readonly mountedSnowCapGeo: THREE.BufferGeometry;
  readonly hangingPlaqueGeo: THREE.BufferGeometry;
  readonly hangingHardwareGeo: THREE.BufferGeometry;
}

/**
 * Builds the modular textured & smooth-normal geometries for the folk trail gate.
 */
export function buildTrailGateGeometries(): TrailGateGeometries {
  const beamSpan = TRAIL_GATE_DEFAULT_HALF_SPAN * 2 + 0.5;
  const snowHalfLen = TRAIL_GATE_DEFAULT_HALF_SPAN + 0.2;
  const beamParts: TexturedGeometryPart<TrailGateTileName>[] = [
    {
      geometry: new THREE.CylinderGeometry(
        TRAIL_GATE_LOG_RADIUS,
        TRAIL_GATE_LOG_RADIUS,
        beamSpan,
        16,
        1,
        true,
      ),
      tile: 'logBark',
      swapUV: true,
      ty: TRAIL_GATE_BEAM_Y,
      rz: Math.PI * 0.5,
    },
    {
      geometry: buildWavySnowBlanketGeometry(snowHalfLen),
      tile: 'snowCap',
    },
  ];

  const beamCenterGeo = buildMergedTexturedGeometry(
    beamParts,
    TRAIL_GATE_ATLAS_TILES,
    'TrailGateBeamGeo',
    true,
  );
  const leftPostGeo = buildPostAssemblyGeometry(-1, 'TrailGateLeftPostGeo');
  const rightPostGeo = buildPostAssemblyGeometry(1, 'TrailGateRightPostGeo');

  const mountedPlaqueGeo = buildExtrudedPlaqueGeometry({
    contourUV: MOUNTED_CONTOUR_UV,
    width: TRAIL_GATE_MOUNTED_WIDTH,
    height: TRAIL_GATE_MOUNTED_SIDE_HEIGHT + TRAIL_GATE_MOUNTED_ARCH_RISE,
    yBottom: -TRAIL_GATE_MOUNTED_SIDE_HEIGHT * 0.5,
    depth: TRAIL_GATE_MOUNTED_DEPTH,
    zCenter: 0,
    frontTile: TRAIL_GATE_SIGN_TILES.mountedFace,
    edgeTile: TRAIL_GATE_SIGN_TILES.woodBack,
    centerU: 0.5,
    centerV: 0.4,
    label: 'TrailGateMountedPlaqueGeo',
  });
  const mountedSnowCapGeo = buildMountedSnowCapGeometry();

  const hangingPlaqueGeo = buildExtrudedPlaqueGeometry({
    contourUV: HANGING_CONTOUR_UV,
    width: TRAIL_GATE_HANGING_WIDTH,
    height: TRAIL_GATE_HANGING_HEIGHT,
    yBottom: -0.82 - TRAIL_GATE_HANGING_HEIGHT,
    depth: TRAIL_GATE_HANGING_DEPTH,
    zCenter: TRAIL_GATE_HANGING_Z,
    frontTile: TRAIL_GATE_SIGN_TILES.hangingFace,
    edgeTile: TRAIL_GATE_SIGN_TILES.woodBack,
    centerU: 0.5,
    centerV: 0.5,
    label: 'TrailGateHangingPlaqueGeo',
  });
  const hangingHardwareGeo = buildHangingHardwareGeometry();

  return {
    beamCenterGeo,
    leftPostGeo,
    rightPostGeo,
    mountedPlaqueGeo,
    mountedSnowCapGeo,
    hangingPlaqueGeo,
    hangingHardwareGeo,
  };
}

export interface TrailGateAssets {
  readonly beamCenterGeo: THREE.BufferGeometry;
  readonly leftPostGeo: THREE.BufferGeometry;
  readonly rightPostGeo: THREE.BufferGeometry;
  readonly mountedPlaqueGeo: THREE.BufferGeometry;
  readonly mountedSnowCapGeo: THREE.BufferGeometry;
  readonly hangingPlaqueGeo: THREE.BufferGeometry;
  readonly hangingHardwareGeo: THREE.BufferGeometry;
  readonly atlasTexture: THREE.Texture;
  readonly frameMaterial: THREE.MeshToonMaterial;
  readonly stageSignMaterials: ReadonlyMap<string, THREE.MeshBasicMaterial>;
  readonly defaultSignMaterial: THREE.MeshBasicMaterial;
  readonly getOrCreateSignMaterial: (spec: TrailGateSignSpec) => THREE.MeshBasicMaterial;
  readonly outlineMaterial: THREE.Material | undefined;
}

/**
 * Builds, paints, and registers all cached GPU assets for folk trail gates under `GraphicsUtils`.
 */
export function createTrailGateAssets(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  outlineMaterial?: THREE.Material,
): TrailGateAssets {
  const geos = buildTrailGateGeometries();
  const allGeos = [
    geos.beamCenterGeo,
    geos.leftPostGeo,
    geos.rightPostGeo,
    geos.mountedPlaqueGeo,
    geos.mountedSnowCapGeo,
    geos.hangingPlaqueGeo,
    geos.hangingHardwareGeo,
  ];
  for (const g of allGeos) {
    gfx.markAsCache(g, g.name);
  }

  const atlasTexture = createProceduralCanvasTexture(
    gfx,
    TRAIL_GATE_ATLAS_SIZE,
    TRAIL_GATE_ATLAS_SIZE,
    drawTrailGateAtlas,
    'TrailGateAtlasTex',
    [205, 142, 62, 255],
  );
  const frameMaterial = createTexturedToonMaterial(
    gfx,
    atlasTexture,
    materials.gradientMap,
    materials.sharedUniforms,
    'TrailGateToonMaterial',
  );

  let fontsReady = false;
  const liveCanvases: Array<{
    readonly canvas: HTMLCanvasElement;
    readonly ctx: CanvasRenderingContext2D;
    readonly tex: THREE.Texture;
    readonly spec: TrailGateSignSpec;
    disposed: boolean;
  }> = [];

  const createSignMaterial = (spec: TrailGateSignSpec): THREE.MeshBasicMaterial => {
    const texLabel = `TrailGateSignTex_${spec.stageId}`;
    let tex: THREE.Texture;

    if (typeof document === 'undefined') {
      tex = makeHeadlessFallbackTexture(gfx, `${texLabel}Fallback`, 148, 86, 36, 255);
    } else {
      const canvas = document.createElement('canvas');
      canvas.width = TRAIL_GATE_SIGN_TEX_SIZE;
      canvas.height = TRAIL_GATE_SIGN_TEX_SIZE;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error(`Failed to create 2D context for ${texLabel}`);
      }
      drawTrailGateSignSheet(ctx, spec);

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
          canvas,
          ctx,
          tex: canvasTex,
          spec,
          disposed: false,
        };
        canvasTex.addEventListener('dispose', () => {
          entry.disposed = true;
        });
        liveCanvases.push(entry);
      }
      tex = canvasTex;
    }

    const matLabel = `TrailGateSignMaterial_${spec.stageId}`;
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: tex,
      fog: true,
    });
    // Attenuate fog per-material (sign plaques only) so trail names stay punchy in the 40-90m decision zone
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

  const stageSignMaterials = new Map<string, THREE.MeshBasicMaterial>();
  for (const stage of getAllStages()) {
    const spec = resolveTrailGateSignSpec(stage.id);
    stageSignMaterials.set(stage.id, createSignMaterial(spec));
  }
  for (const goalDef of GOAL_STATIC_SIGN_DEFS) {
    const spec = resolveTrailGateSignSpec(goalDef.id);
    stageSignMaterials.set(spec.stageId, createSignMaterial(spec));
  }
  const defaultSignMaterial = createSignMaterial(resolveTrailGateSignSpec(null));

  const getOrCreateSignMaterial = (spec: TrailGateSignSpec): THREE.MeshBasicMaterial => {
    const cached = stageSignMaterials.get(spec.stageId);
    if (cached) {
      return cached;
    }
    if (spec.stageId === 'default') {
      return defaultSignMaterial;
    }
    if (getGoalSignDef(spec.stageId) || getStageDef(spec.stageId)) {
      const mat = createSignMaterial(spec);
      stageSignMaterials.set(spec.stageId, mat);
      return mat;
    }
    return defaultSignMaterial;
  };

  // Repaint cached Canvas2D trail names once Google WebFont 'Outfit' finishes loading
  const fontSet = typeof document !== 'undefined' ? document.fonts : undefined;
  if (fontSet && liveCanvases.length > 0 && typeof fontSet.load === 'function') {
    const refreshSigns = (): void => {
      fontsReady = true;
      for (let i = 0; i < liveCanvases.length; i++) {
        const entry = liveCanvases[i]!;
        if (entry.disposed) continue;
        drawTrailGateSignSheet(entry.ctx, entry.spec);
        entry.tex.needsUpdate = true;
      }
      liveCanvases.length = 0;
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
    stageSignMaterials,
    defaultSignMaterial,
    getOrCreateSignMaterial,
    outlineMaterial,
  };
}

/**
 * Instantiates a pooled folk trail gate whose posts slide distortion-free with `gateHalfWidth`
 * and whose trail-name signboard switches between beam-mounted ('mounted') and suspended
 * ('hanging') signage designs over the identical wooden arch structure.
 */
export function createTrailGateObject(
  gfx: GraphicsUtils,
  assets: TrailGateAssets,
  stageId?: string | null,
  signStyle: TrailGateSignStyle = 'mounted',
): {
  readonly group: THREE.Group;
  setBadge: (
    stageId?: string | null,
    gateHalfWidth?: number,
    signStyle?: TrailGateSignStyle,
  ) => void;
} {
  const group = new THREE.Group();
  group.name = 'ForkArchLandmark';

  const outlineMat = assets.outlineMaterial;

  // 1. Horizontal center log beam + snow blanket (scaled along X with branch width)
  const beamHolder = new THREE.Group();
  beamHolder.name = 'TrailGateBeamHolder';
  const beamMesh = gfx.createMesh(assets.beamCenterGeo, assets.frameMaterial, 'TrailGateBeam');
  beamMesh.castShadow = true;
  beamHolder.add(beamMesh);
  if (outlineMat) {
    const beamOutline = gfx.createMesh(assets.beamCenterGeo, outlineMat, 'TrailGateBeamOutline');
    beamOutline.castShadow = false;
    beamHolder.add(beamOutline);
  }
  group.add(beamHolder);

  // 2. Left & right tapered posts, braces, log caps, snowdrifts & pine sprigs (never scaled)
  const leftPostHolder = new THREE.Group();
  leftPostHolder.name = 'TrailGateLeftPost';
  leftPostHolder.position.set(-TRAIL_GATE_DEFAULT_HALF_SPAN, 0, 0);
  const leftPostMesh = gfx.createMesh(
    assets.leftPostGeo,
    assets.frameMaterial,
    'TrailGateLeftPostMesh',
  );
  leftPostMesh.castShadow = true;
  leftPostHolder.add(leftPostMesh);
  if (outlineMat) {
    const leftOutline = gfx.createMesh(
      assets.leftPostGeo,
      outlineMat,
      'TrailGateLeftPostOutline',
    );
    leftOutline.castShadow = false;
    leftPostHolder.add(leftOutline);
  }
  group.add(leftPostHolder);

  const rightPostHolder = new THREE.Group();
  rightPostHolder.name = 'TrailGateRightPost';
  rightPostHolder.position.set(TRAIL_GATE_DEFAULT_HALF_SPAN, 0, 0);
  const rightPostMesh = gfx.createMesh(
    assets.rightPostGeo,
    assets.frameMaterial,
    'TrailGateRightPostMesh',
  );
  rightPostMesh.castShadow = true;
  rightPostHolder.add(rightPostMesh);
  if (outlineMat) {
    const rightOutline = gfx.createMesh(
      assets.rightPostGeo,
      outlineMat,
      'TrailGateRightPostOutline',
    );
    rightOutline.castShadow = false;
    rightPostHolder.add(rightOutline);
  }
  group.add(rightPostHolder);

  const initialSpec = resolveTrailGateSignSpec(stageId);
  const initialSignMat = assets.getOrCreateSignMaterial(initialSpec);

  // 3a. Design 1: Beam-mounted arched signboard with sculpted top snow cap
  const mountedSignHolder = new THREE.Group();
  mountedSignHolder.name = 'ForkArchMountedSign';
  mountedSignHolder.position.set(0, TRAIL_GATE_MOUNTED_Y, TRAIL_GATE_MOUNTED_Z);

  const mountedPlaque = gfx.createMesh(
    assets.mountedPlaqueGeo,
    initialSignMat,
    'TrailGateMountedPlaque',
  );
  mountedPlaque.castShadow = true;
  mountedSignHolder.add(mountedPlaque);
  if (outlineMat) {
    const mountedPlaqueOutline = gfx.createMesh(
      assets.mountedPlaqueGeo,
      outlineMat,
      'TrailGateMountedPlaqueOutline',
    );
    mountedPlaqueOutline.castShadow = false;
    mountedSignHolder.add(mountedPlaqueOutline);
  }

  const mountedSnowCap = gfx.createMesh(
    assets.mountedSnowCapGeo,
    assets.frameMaterial,
    'TrailGateMountedSnowCap',
  );
  mountedSnowCap.castShadow = true;
  mountedSignHolder.add(mountedSnowCap);
  if (outlineMat) {
    const mountedSnowOutline = gfx.createMesh(
      assets.mountedSnowCapGeo,
      outlineMat,
      'TrailGateMountedSnowCapOutline',
    );
    mountedSnowOutline.castShadow = false;
    mountedSignHolder.add(mountedSnowOutline);
  }
  group.add(mountedSignHolder);

  // 3b. Design 2: Suspended scalloped signboard with twin wrought-iron clamps & chains
  const hangingSignHolder = new THREE.Group();
  hangingSignHolder.name = 'ForkArchHangingSign';
  hangingSignHolder.position.set(0, TRAIL_GATE_HANGING_PIVOT_Y, 0);

  const hangingPlaque = gfx.createMesh(
    assets.hangingPlaqueGeo,
    initialSignMat,
    'TrailGateHangingPlaque',
  );
  hangingPlaque.castShadow = true;
  hangingSignHolder.add(hangingPlaque);
  if (outlineMat) {
    const hangingPlaqueOutline = gfx.createMesh(
      assets.hangingPlaqueGeo,
      outlineMat,
      'TrailGateHangingPlaqueOutline',
    );
    hangingPlaqueOutline.castShadow = false;
    hangingSignHolder.add(hangingPlaqueOutline);
  }

  const hangingHardware = gfx.createMesh(
    assets.hangingHardwareGeo,
    assets.frameMaterial,
    'TrailGateHangingHardware',
  );
  hangingHardware.castShadow = true;
  hangingSignHolder.add(hangingHardware);
  if (outlineMat) {
    const hangingHardwareOutline = gfx.createMesh(
      assets.hangingHardwareGeo,
      outlineMat,
      'TrailGateHangingHardwareOutline',
    );
    hangingHardwareOutline.castShadow = false;
    hangingSignHolder.add(hangingHardwareOutline);
  }
  group.add(hangingSignHolder);

  let currentStyle: TrailGateSignStyle = signStyle;

  const setBadge = (
    nextStageId?: string | null,
    gateHalfWidth?: number,
    nextSignStyle?: TrailGateSignStyle,
  ): void => {
    const spec = resolveTrailGateSignSpec(nextStageId);
    const signMat = assets.getOrCreateSignMaterial(spec);
    if (mountedPlaque.material !== signMat) {
      gfx.assignMaterial(mountedPlaque, signMat);
    }
    if (hangingPlaque.material !== signMat) {
      gfx.assignMaterial(hangingPlaque, signMat);
    }

    if (nextSignStyle !== undefined) {
      currentStyle = nextSignStyle;
    }
    mountedSignHolder.visible = currentStyle === 'mounted';
    hangingSignHolder.visible = currentStyle === 'hanging';

    group.userData.stageId = spec.stageId;
    group.userData.trailName = spec.trailName;
    group.userData.badgeShape = spec.badgeShape;
    group.userData.signStyle = currentStyle;

    const halfSpan =
      gateHalfWidth !== undefined
        ? clamp(gateHalfWidth - 2.8, TRAIL_GATE_MIN_HALF_SPAN, TRAIL_GATE_MAX_HALF_SPAN)
        : TRAIL_GATE_DEFAULT_HALF_SPAN;
    beamHolder.scale.set(halfSpan / TRAIL_GATE_DEFAULT_HALF_SPAN, 1, 1);
    leftPostHolder.position.x = -halfSpan;
    rightPostHolder.position.x = halfSpan;

    const mountedScale = computeMountedSignScale(halfSpan);
    mountedSignHolder.scale.set(mountedScale, mountedScale, 1);
    const hangingScale = computeHangingSignScale(halfSpan);
    hangingSignHolder.scale.set(hangingScale, hangingScale, 1);
  };

  setBadge(stageId, undefined, signStyle);
  return { group, setBadge };
}

/**
 * Registers the folk Trail Gate landmark archetype (`forkArch`) with pooled geometry,
 * shared folk atlas materials, smooth outlines, and per-branch trail signage configuration.
 */
export function createTrailGateLandmarkDef(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  outlineMaterial?: THREE.Material,
): LandmarkModelDef {
  const assets = createTrailGateAssets(gfx, materials, outlineMaterial);
  return {
    id: 'forkArch',
    poolCapacity: 12,
    yawPolicy: 'none',
    createInstance: (index) => {
      const gate = createTrailGateObject(gfx, assets);
      gfx.markAsCache(gate.group, `PooledForkArch_${index}`);
      return {
        group: gate.group,
        configure: (lm, segmentSeed) =>
          gate.setBadge(
            lm.badgeStageId,
            lm.gateHalfWidth,
            isGoalSignId(lm.badgeStageId)
              ? 'mounted'
              : resolveForkGateSignStyle(lm.segmentId, segmentSeed, lm.forkSide),
          ),
      };
    },
  };
}
