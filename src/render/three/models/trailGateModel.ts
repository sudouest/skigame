import * as THREE from 'three';
import {
  computeGateHalfSpanM,
  computeGateHangingSignScale,
  GATE_CLEARANCE_SPECS,
} from '../../../content/cameraClearance';
import { getGoalSignDef, isGoalSignId } from '../../../content/campaignLevels';
import { getStageDef } from '../../../content/stages';
import type { ForkContractInfo, ForkContractKind } from '../../../sim/contracts';
import { clamp } from '../../../core/math';
import { hashCoords2DU32 } from '../../../core/rng';
import type { GraphicsUtils } from '../graphicsUtils';
import type { LandmarkModelDef } from '../landmarkTypes';
import { createTexturedToonMaterial, type SharedToonMaterials } from '../toonMaterials';
import {
  buildLoftedSnowProfileGeometry,
  contourUVToPixels,
  createGateSignMaterial,
  createGateSignTexture,
  createWebFontSignRepaintQueue,
  drawFourPointSparkle,
  drawSignTitleLayers,
  drawWoodBackBand,
  drawWoodPlaqueBackdrop,
} from './gateModelPrimitives';
import {
  addPartWithOptionalOutline,
  type AtlasTileRect,
  buildExtrudedPlaqueGeometry,
  buildMergedTexturedGeometry,
  buildTaperedPostGeometry,
  clamp01,
  createProceduralCanvasTexture,
  drawFolkStar,
  drawRoundedRectPath,
  makeAtlasTile,
  measureTrackedTitleWidth,
  SIGN_FONT_FAMILY,
  type TexturedGeometryPart,
  type TileMappingSpec,
} from './proceduralModelUtils';

export const TRAIL_GATE_ATLAS_SIZE = 1024;
export const TRAIL_GATE_DEFAULT_HALF_SPAN = GATE_CLEARANCE_SPECS.defaultHalfSpanM;
export const TRAIL_GATE_MIN_HALF_SPAN = GATE_CLEARANCE_SPECS.minHalfSpanM;
export const TRAIL_GATE_MAX_HALF_SPAN = GATE_CLEARANCE_SPECS.maxHalfSpanM;
export const TRAIL_GATE_BEAM_Y = GATE_CLEARANCE_SPECS.beamY;
export const TRAIL_GATE_LOG_RADIUS = GATE_CLEARANCE_SPECS.logRadiusM;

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
export const TRAIL_GATE_HANGING_HEIGHT = GATE_CLEARANCE_SPECS.hangingSignHeightM;
export const TRAIL_GATE_HANGING_DEPTH = 0.34;
export const TRAIL_GATE_HANGING_CENTER_Y =
  TRAIL_GATE_HANGING_PIVOT_Y - GATE_CLEARANCE_SPECS.hangingSignPivotDropM;
export const TRAIL_GATE_HANGING_Z = 0.16;
export const TRAIL_GATE_HANGING_ANCHOR_X = 2.46;

export function computeMountedSignScale(halfSpan: number): number {
  return clamp(halfSpan / 7.2, 1.0, 1.42);
}

export function computeHangingSignScale(halfSpan: number): number {
  return computeGateHangingSignScale(halfSpan);
}

export type TrailGateBadgeShape = 'circle' | 'square' | 'diamond' | 'star' | 'none';

export interface TrailGateSignSpec {
  readonly stageId: string;
  readonly trailName: string;
  readonly badgeShape: TrailGateBadgeShape;
  readonly forkContract?: ForkContractInfo;
}

export function resolveTrailGateSignSpec(
  stageId?: string | null,
  forkContract?: ForkContractInfo | null,
): TrailGateSignSpec {
  const contractSuffix = forkContract ? { forkContract } : {};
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
        ...contractSuffix,
      };
    }
  }
  return {
    stageId: 'default',
    trailName: 'Alpine Trail',
    badgeShape: 'square',
    ...contractSuffix,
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

  const capY = TRAIL_GATE_BEAM_Y + 0.66;
  return buildLoftedSnowProfileGeometry(
    xSlices,
    profileTemplate.length,
    (i, j, outPos, outUv) => {
      const t = i / xSlices;
      const uSpan = t * 2 - 1;
      const centerSwell = 0.22 * Math.exp(-Math.pow(uSpan * 3.6, 2));
      const ridgeWave =
        0.08 * Math.sin(uSpan * Math.PI * 3.0 + 0.3) +
        0.04 * Math.cos(uSpan * Math.PI * 5.0 - 0.4) +
        centerSwell;
      const frontDrip =
        0.13 * Math.sin(uSpan * Math.PI * 4.5 + 0.5) + 0.06 * Math.cos(uSpan * Math.PI * 7.5);
      const backDrip =
        0.11 * Math.cos(uSpan * Math.PI * 4.0 - 0.4) + 0.05 * Math.sin(uSpan * Math.PI * 6.5);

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
      outPos[0] = uSpan * halfLen;
      outPos[1] = y;
      outPos[2] = z;
      outUv[0] = t;
      outUv[1] = baseV;
    },
    { x: -halfLen, y: capY, u: 0 },
    { x: halfLen, y: capY, u: 1 },
  );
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
    ctx.font = `800 ${fontPx}px ${SIGN_FONT_FAMILY}`;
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
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  drawSignTitleLayers(
    ctx,
    displayText,
    textStartX,
    textY,
    fontPx,
    '#160802',
    0.03,
    0.065,
    ['#ffffff', '#fffcf2', '#f4ebd4'],
  );
  ctx.restore();

  if (flankStars && totalW <= maxContentW - 44) {
    const starOffset = totalW * 0.5 + 20;
    drawFourPointSparkle(ctx, centerX - starOffset, centerY, 8, '#ebca80');
    drawFourPointSparkle(ctx, centerX + starOffset, centerY, 8, '#ebca80');
  }
}

interface ContractCrestPalette {
  readonly fillTop: string;
  readonly fillBot: string;
  readonly innerGlow: string;
}

interface CrestInnerRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly r: number;
}

const CONTRACT_CREST_PALETTES: Readonly<Record<ForkContractKind, ContractCrestPalette>> = {
  big_air: { fillTop: '#f59e0b', fillBot: '#b45309', innerGlow: 'rgba(254, 240, 138, 0.34)' },
  gift_rush: { fillTop: '#dc2626', fillBot: '#991b1b', innerGlow: 'rgba(254, 243, 199, 0.28)' },
  safe_breather: { fillTop: '#16a34a', fillBot: '#14532d', innerGlow: 'rgba(187, 247, 208, 0.26)' },
  express_cut: { fillTop: '#0ea5e9', fillBot: '#0369a1', innerGlow: 'rgba(224, 242, 254, 0.30)' },
};

const CONTRACT_INK = '#1a0a03';
const CONTRACT_CREAM = '#fffbeb';
const CONTRACT_WARM_CREAM = '#fef3c7';
const CONTRACT_GOLD_BRIGHT = '#fde68a';
const CONTRACT_GOLD = '#ebca80';
const CONTRACT_GOLD_DEEP = '#c78c32';

function strokeInkedPath(
  ctx: CanvasRenderingContext2D,
  trace: () => void,
  inkWidth: number,
  coreWidth: number,
  coreStyle: string | CanvasGradient,
  highlightWidth = 0,
): void {
  ctx.strokeStyle = CONTRACT_INK;
  ctx.lineWidth = inkWidth;
  trace();
  ctx.stroke();
  ctx.strokeStyle = coreStyle;
  ctx.lineWidth = coreWidth;
  trace();
  ctx.stroke();
  if (highlightWidth > 0) {
    ctx.strokeStyle = CONTRACT_CREAM;
    ctx.lineWidth = highlightWidth;
    trace();
    ctx.stroke();
  }
}

function fillInkedPath(
  ctx: CanvasRenderingContext2D,
  trace: () => void,
  fillStyle: string | CanvasGradient,
  inkWidth: number,
): void {
  ctx.strokeStyle = CONTRACT_INK;
  ctx.lineWidth = inkWidth;
  trace();
  ctx.stroke();
  ctx.fillStyle = fillStyle;
  trace();
  ctx.fill();
}

function drawInkedSparkle(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  color: string,
  inkExpand: number,
): void {
  drawFourPointSparkle(ctx, cx, cy, radius + inkExpand, CONTRACT_INK);
  drawFourPointSparkle(ctx, cx, cy, radius, color);
}

function traceFivePointStarPath(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  rotRad: number,
): void {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const angle = -Math.PI * 0.5 + rotRad + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? outerR : innerR;
    const sx = cx + Math.cos(angle) * r;
    const sy = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(sx, sy);
    else ctx.lineTo(sx, sy);
  }
  ctx.closePath();
}

/**
 * Draws the shared carved-gold beveled enamel cartouche medallion for a fork contract crest.
 * Returns the inner enamel cavity rectangle so per-kind artwork can clip cleanly inside it.
 */
function drawContractCrestFrame(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  crestW: number,
  emblemH: number,
  palette: ContractCrestPalette,
  s: number,
): CrestInnerRect {
  const outerPad = 5.5 * s;
  const frameW = crestW - outerPad * 2;
  const frameH = emblemH - outerPad * 2;
  const frameX = cx - frameW * 0.5;
  const frameY = cy - frameH * 0.5;
  const frameR = frameH * 0.34;

  // Recessed walnut shadow + dark-walnut ink outline
  ctx.fillStyle = 'rgba(14, 5, 1, 0.72)';
  drawRoundedRectPath(ctx, frameX - outerPad, frameY - outerPad + 3.5 * s, crestW, emblemH, frameR + outerPad);
  ctx.fill();

  ctx.fillStyle = CONTRACT_INK;
  drawRoundedRectPath(ctx, frameX - outerPad, frameY - outerPad, crestW, emblemH, frameR + outerPad);
  ctx.fill();

  // Burnished gold beveled outer rim
  const bezelGrad = ctx.createLinearGradient(cx, frameY, cx, frameY + frameH);
  bezelGrad.addColorStop(0, CONTRACT_CREAM);
  bezelGrad.addColorStop(0.28, CONTRACT_GOLD);
  bezelGrad.addColorStop(0.75, CONTRACT_GOLD_DEEP);
  bezelGrad.addColorStop(1, '#8c5514');
  ctx.fillStyle = bezelGrad;
  drawRoundedRectPath(ctx, frameX, frameY, frameW, frameH, frameR);
  ctx.fill();

  // Inner enamel cavity framed by crisp dark seam
  const bezelT = 6.5 * s;
  const innerX = frameX + bezelT;
  const innerY = frameY + bezelT;
  const innerW = frameW - bezelT * 2;
  const innerH = frameH - bezelT * 2;
  const innerR = Math.max(8 * s, frameR - bezelT);

  ctx.strokeStyle = CONTRACT_INK;
  ctx.lineWidth = 3.5 * s;
  drawRoundedRectPath(ctx, innerX, innerY, innerW, innerH, innerR);
  ctx.stroke();

  ctx.save();
  drawRoundedRectPath(ctx, innerX, innerY, innerW, innerH, innerR);
  ctx.clip();

  const enamelGrad = ctx.createLinearGradient(cx, innerY, cx, innerY + innerH);
  enamelGrad.addColorStop(0, palette.fillTop);
  enamelGrad.addColorStop(1, palette.fillBot);
  ctx.fillStyle = enamelGrad;
  ctx.fillRect(innerX, innerY, innerW, innerH);

  const glow = ctx.createRadialGradient(cx, cy - 4 * s, 8 * s, cx, cy, innerW * 0.56);
  glow.addColorStop(0, palette.innerGlow);
  glow.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(innerX, innerY, innerW, innerH);

  // Subtle curved upper gloss highlight & lower depth shade
  ctx.fillStyle = 'rgba(255, 251, 235, 0.18)';
  ctx.beginPath();
  ctx.ellipse(cx, innerY + innerH * 0.1, innerW * 0.54, innerH * 0.34, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(18, 6, 2, 0.22)';
  ctx.fillRect(innerX, innerY + innerH * 0.8, innerW, innerH * 0.22);
  ctx.restore();

  // Luminous inner highlight hairline
  ctx.strokeStyle = 'rgba(255, 251, 235, 0.72)';
  ctx.lineWidth = 2.2 * s;
  drawRoundedRectPath(
    ctx,
    innerX + 2.2 * s,
    innerY + 2.2 * s,
    innerW - 4.4 * s,
    innerH - 4.4 * s,
    Math.max(6 * s, innerR - 2.2 * s),
  );
  ctx.stroke();

  // Carved brass bezel rivets bridging into left/right scrollwork
  for (const dir of [-1, 1] as const) {
    const rx = cx + dir * (frameW * 0.5 + 1 * s);
    ctx.fillStyle = CONTRACT_INK;
    ctx.beginPath();
    ctx.arc(rx, cy, 9.5 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = CONTRACT_GOLD;
    ctx.beginPath();
    ctx.arc(rx, cy, 5.5 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = CONTRACT_CREAM;
    ctx.beginPath();
    ctx.arc(rx - 1.4 * s, cy - 1.4 * s, 2.1 * s, 0, Math.PI * 2);
    ctx.fill();
  }

  return { x: innerX, y: innerY, w: innerW, h: innerH, r: innerR };
}

/**
 * Draws the `big_air` storybook crest: curved snow-jump kicker wedge sweeping up-right +
 * soaring bright cream/gold 5-point folk starburst & curved jump arc leaping off the lip,
 * flanked by symmetrical carved gold wing-scrolls tipped with four-point sparkles.
 */
function drawBigAirCrest(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  flankInnerX: number,
  flankOuterX: number,
  s: number,
): void {
  const span = flankOuterX - flankInnerX;

  // 1. Symmetrical carved gold wing-scroll flanks
  for (const dir of [-1, 1] as const) {
    const x0 = cx + dir * flankInnerX;
    const xTip = cx + dir * flankOuterX;

    strokeInkedPath(
      ctx,
      () => {
        ctx.beginPath();
        ctx.moveTo(x0, cy - 6 * s);
        ctx.bezierCurveTo(x0 + dir * span * 0.34, cy - 40 * s, x0 + dir * span * 0.72, cy - 38 * s, xTip - dir * 18 * s, cy - 15 * s);
        ctx.quadraticCurveTo(xTip - dir * 32 * s, cy - 2 * s, xTip - dir * 48 * s, cy - 10 * s);
      },
      14.5 * s,
      7.2 * s,
      CONTRACT_GOLD,
      2.4 * s,
    );
    strokeInkedPath(
      ctx,
      () => {
        ctx.beginPath();
        ctx.moveTo(x0 + dir * 4 * s, cy + 8 * s);
        ctx.bezierCurveTo(x0 + dir * span * 0.36, cy + 2 * s, x0 + dir * span * 0.66, cy + 16 * s, xTip - dir * 36 * s, cy + 9 * s);
      },
      12.5 * s,
      5.8 * s,
      CONTRACT_GOLD_BRIGHT,
    );
    strokeInkedPath(
      ctx,
      () => {
        ctx.beginPath();
        ctx.moveTo(x0 + dir * 2 * s, cy + 22 * s);
        ctx.quadraticCurveTo(x0 + dir * span * 0.28, cy + 38 * s, x0 + dir * span * 0.52, cy + 25 * s);
      },
      10.5 * s,
      4.8 * s,
      CONTRACT_GOLD,
    );

    drawInkedSparkle(ctx, xTip - dir * 8 * s, cy - 22 * s, 16.5 * s, CONTRACT_CREAM, 5 * s);
    drawInkedSparkle(ctx, x0 + dir * span * 0.52, cy - 32 * s, 10.5 * s, CONTRACT_GOLD_BRIGHT, 3.8 * s);
  }

  // 2. Curved snow-jump kicker wedge sweeping up-right (high-contrast crisp alpine snow)
  const traceRamp = (): void => {
    ctx.beginPath();
    ctx.moveTo(cx - 104 * s, cy + 36 * s);
    ctx.lineTo(cx - 104 * s, cy + 25 * s);
    ctx.bezierCurveTo(cx - 54 * s, cy + 24 * s, cx - 16 * s, cy + 6 * s, cx + 16 * s, cy - 22 * s);
    ctx.lineTo(cx + 18 * s, cy + 36 * s);
    ctx.closePath();
  };

  const rampGrad = ctx.createLinearGradient(cx - 40 * s, cy - 22 * s, cx - 20 * s, cy + 36 * s);
  rampGrad.addColorStop(0, '#ffffff');
  rampGrad.addColorStop(0.6, '#f8fafc');
  rampGrad.addColorStop(1, '#cbd5e1');
  traceRamp();
  ctx.fillStyle = rampGrad;
  ctx.fill();

  // Crisp alpine-slate kicker underside shadow for strong silhouette pop over amber enamel
  ctx.fillStyle = 'rgba(71, 85, 105, 0.36)';
  ctx.beginPath();
  ctx.moveTo(cx - 32 * s, cy + 35 * s);
  ctx.quadraticCurveTo(cx - 6 * s, cy + 16 * s, cx + 16 * s, cy - 8 * s);
  ctx.lineTo(cx + 17 * s, cy + 35 * s);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 4.8 * s;
  ctx.beginPath();
  ctx.moveTo(cx - 98 * s, cy + 24 * s);
  ctx.bezierCurveTo(cx - 52 * s, cy + 23 * s, cx - 15 * s, cy + 5 * s, cx + 14 * s, cy - 19 * s);
  ctx.stroke();

  ctx.strokeStyle = CONTRACT_INK;
  ctx.lineWidth = 6 * s;
  traceRamp();
  ctx.stroke();

  // 3. Curved jump arcs leaping off the ramp lip
  strokeInkedPath(
    ctx,
    () => {
      ctx.beginPath();
      ctx.moveTo(cx + 16 * s, cy - 21 * s);
      ctx.quadraticCurveTo(cx + 46 * s, cy - 45 * s, cx + 70 * s, cy - 16 * s);
    },
    13 * s,
    6.5 * s,
    '#ffffff',
  );
  strokeInkedPath(
    ctx,
    () => {
      ctx.beginPath();
      ctx.moveTo(cx + 26 * s, cy + 8 * s);
      ctx.quadraticCurveTo(cx + 52 * s, cy - 10 * s, cx + 80 * s, cy + 12 * s);
    },
    10.5 * s,
    4.8 * s,
    CONTRACT_WARM_CREAM,
  );

  // 4. Soaring bright cream/gold 5-point folk starburst leaping off the lip
  const starX = cx + 68 * s;
  const starY = cy - 9 * s;
  const starGrad = ctx.createRadialGradient(starX - 4 * s, starY - 5 * s, 3 * s, starX, starY, 38 * s);
  starGrad.addColorStop(0, '#ffffff');
  starGrad.addColorStop(0.55, CONTRACT_CREAM);
  starGrad.addColorStop(1, '#fef08a');
  fillInkedPath(ctx, () => traceFivePointStarPath(ctx, starX, starY, 38 * s, 16.5 * s, -0.2), starGrad, 11.5 * s);

  drawFolkStar(ctx, starX, starY, 13 * s, 7.2 * s, '#b45309');
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(starX, starY, 4.4 * s, 0, Math.PI * 2);
  ctx.fill();

  drawInkedSparkle(ctx, cx - 58 * s, cy - 16 * s, 14 * s, '#ffffff', 4.5 * s);
}

/**
 * Draws a chunky ink-outlined wrapped gift silhouette (reused for hero crest & flank accents).
 */
function drawWrappedGiftBox(
  ctx: CanvasRenderingContext2D,
  gx: number,
  gy: number,
  boxW: number,
  boxH: number,
  inkW: number,
  bodyTopColor: string,
  bodyBotColor: string,
): void {
  const halfW = boxW * 0.5;
  const halfH = boxH * 0.5;
  const lidH = boxH * 0.34;
  const lidOverhang = boxW * 0.08;
  const ribW = boxW * 0.24;
  const ribH = boxH * 0.28;
  const topY = gy - halfH;
  const bodyY = topY + lidH * 0.62;
  const bodyH = boxH - lidH * 0.62;
  const cornerR = Math.max(3.5, boxW * 0.075);

  // Plump twin bow loops on top of lid
  const bowY = topY - lidH * 0.1;
  const bowSpread = boxW * 0.41;
  const bowH = boxH * 0.44;
  const ribbonGrad = ctx.createLinearGradient(gx, bowY - bowH, gx, gy + halfH);
  ribbonGrad.addColorStop(0, CONTRACT_CREAM);
  ribbonGrad.addColorStop(0.32, '#fef08a');
  ribbonGrad.addColorStop(1, '#f59e0b');

  for (const dir of [-1, 1] as const) {
    const traceLoop = (): void => {
      ctx.beginPath();
      ctx.moveTo(gx, bowY + 3);
      ctx.bezierCurveTo(
        gx + dir * bowSpread * 0.48,
        bowY - bowH * 1.15,
        gx + dir * bowSpread * 1.22,
        bowY - bowH * 0.6,
        gx + dir * bowSpread * 0.92,
        bowY + 3,
      );
      ctx.closePath();
    };
    fillInkedPath(ctx, traceLoop, ribbonGrad, inkW * 1.85);

    ctx.fillStyle = '#92400e';
    ctx.beginPath();
    ctx.ellipse(gx + dir * bowSpread * 0.55, bowY - bowH * 0.26, bowSpread * 0.22, bowH * 0.16, dir * -0.25, 0, Math.PI * 2);
    ctx.fill();
  }

  // Main wrapped box body + horizontal cross-ribbon
  const bodyGrad = ctx.createLinearGradient(gx, bodyY, gx, bodyY + bodyH);
  bodyGrad.addColorStop(0, bodyTopColor);
  bodyGrad.addColorStop(1, bodyBotColor);
  drawRoundedRectPath(ctx, gx - halfW, bodyY, boxW, bodyH, cornerR);
  ctx.fillStyle = bodyGrad;
  ctx.fill();

  const hRibY = bodyY + (bodyH - ribH) * 0.52;
  ctx.fillStyle = ribbonGrad;
  ctx.fillRect(gx - halfW + 1, hRibY, boxW - 2, ribH);
  ctx.strokeStyle = CONTRACT_INK;
  ctx.lineWidth = inkW * 0.72;
  ctx.beginPath();
  ctx.moveTo(gx - halfW, hRibY);
  ctx.lineTo(gx + halfW, hRibY);
  ctx.moveTo(gx - halfW, hRibY + ribH);
  ctx.lineTo(gx + halfW, hRibY + ribH);
  ctx.stroke();

  ctx.strokeStyle = CONTRACT_INK;
  ctx.lineWidth = inkW;
  drawRoundedRectPath(ctx, gx - halfW, bodyY, boxW, bodyH, cornerR);
  ctx.stroke();

  // Overhanging gift lid + vertical gold ribbon
  const lidW = boxW + lidOverhang * 2;
  drawRoundedRectPath(ctx, gx - lidW * 0.5, topY, lidW, lidH, cornerR * 0.9);
  ctx.fillStyle = bodyTopColor;
  ctx.fill();
  ctx.strokeStyle = CONTRACT_INK;
  ctx.lineWidth = inkW;
  ctx.stroke();

  ctx.fillStyle = ribbonGrad;
  ctx.fillRect(gx - ribW * 0.5, topY, ribW, boxH);
  ctx.strokeStyle = CONTRACT_INK;
  ctx.lineWidth = inkW * 0.76;
  ctx.strokeRect(gx - ribW * 0.5, topY, ribW, boxH);

  // Center bow knot + specular glint
  const knotR = Math.max(4.5, ribW * 0.48);
  ctx.fillStyle = CONTRACT_INK;
  ctx.beginPath();
  ctx.arc(gx, bowY + 2, knotR + inkW * 0.55, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fef08a';
  ctx.beginPath();
  ctx.arc(gx, bowY + 2, knotR, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(gx - knotR * 0.28, bowY + 2 - knotR * 0.28, knotR * 0.34, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Draws the `gift_rush` storybook crest: chunky cream-and-crimson wrapped present box with
 * bold gold cross-ribbon + plump twin bow loops, flanked by symmetrical ribboned gift-sparkle
 * medallions so it immediately reads "bonus presents" without text.
 */
function drawGiftRushCrest(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  flankInnerX: number,
  flankOuterX: number,
  s: number,
): void {
  const span = flankOuterX - flankInnerX;

  for (const dir of [-1, 1] as const) {
    const x0 = cx + dir * flankInnerX;
    const xMid = cx + dir * (flankInnerX + span * 0.44);
    const xTip = cx + dir * flankOuterX;

    strokeInkedPath(
      ctx,
      () => {
        ctx.beginPath();
        ctx.moveTo(x0, cy);
        ctx.bezierCurveTo(x0 + dir * span * 0.22, cy - 24 * s, x0 + dir * span * 0.66, cy + 24 * s, xTip - dir * 16 * s, cy - 6 * s);
      },
      12.5 * s,
      5.8 * s,
      CONTRACT_GOLD,
      2 * s,
    );
    strokeInkedPath(
      ctx,
      () => {
        ctx.beginPath();
        ctx.moveTo(x0 + dir * 4 * s, cy + 14 * s);
        ctx.quadraticCurveTo(x0 + dir * span * 0.24, cy + 34 * s, xMid - dir * 12 * s, cy + 24 * s);
      },
      10 * s,
      4.5 * s,
      CONTRACT_GOLD_BRIGHT,
    );

    drawWrappedGiftBox(ctx, xMid, cy + 6 * s, 50 * s, 40 * s, 4.4 * s, '#fee2e2', '#ef4444');
    drawInkedSparkle(ctx, xTip - dir * 10 * s, cy - 16 * s, 15.5 * s, CONTRACT_CREAM, 4.6 * s);
    drawInkedSparkle(ctx, xMid + dir * 38 * s, cy + 20 * s, 10.5 * s, CONTRACT_GOLD_BRIGHT, 3.6 * s);
  }

  // Hero chunky cream-and-crimson wrapped present inside the central crimson crest
  drawWrappedGiftBox(ctx, cx, cy + 12 * s, 94 * s, 56 * s, 5.5 * s, '#ffffff', CONTRACT_WARM_CREAM);

  for (const dir of [-1, 1] as const) {
    drawInkedSparkle(ctx, cx + dir * 82 * s, cy - 12 * s, 16 * s, '#ffffff', 4.6 * s);
    drawInkedSparkle(ctx, cx + dir * 86 * s, cy + 20 * s, 10 * s, CONTRACT_GOLD_BRIGHT, 3.5 * s);
  }
}

/**
 * Draws the `safe_breather` storybook crest: layered snow-capped pine tree beside a warm
 * glowing golden alpine lantern-cottage on a gentle cream snow hill, flanked by curved gold
 * pine-bough / laurel flourishes.
 */
function drawSafeBreatherCrest(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  innerRect: CrestInnerRect,
  flankInnerX: number,
  flankOuterX: number,
  s: number,
): void {
  const span = flankOuterX - flankInnerX;

  // 1. Symmetrical curved gold pine-bough / laurel flourishes
  for (const dir of [-1, 1] as const) {
    const x0 = cx + dir * flankInnerX;
    const xTip = cx + dir * flankOuterX;

    strokeInkedPath(
      ctx,
      () => {
        ctx.beginPath();
        ctx.moveTo(x0, cy + 8 * s);
        ctx.bezierCurveTo(x0 + dir * span * 0.34, cy + 20 * s, x0 + dir * span * 0.68, cy - 18 * s, xTip - dir * 14 * s, cy - 14 * s);
      },
      12 * s,
      5.2 * s,
      CONTRACT_GOLD,
    );

    const leafNodes: ReadonlyArray<readonly [number, number, number]> = [
      [0.24, 11 * s, -0.42],
      [0.48, 4 * s, -0.52],
      [0.72, -8 * s, -0.58],
    ];
    for (const [frac, yOff, tilt] of leafNodes) {
      const lx = x0 + dir * span * frac;
      const ly = cy + yOff;
      for (const sideY of [-1, 1] as const) {
        ctx.save();
        ctx.translate(lx + dir * 10 * s, ly + sideY * 14 * s);
        ctx.rotate(dir * (tilt + sideY * 0.58));
        fillInkedPath(
          ctx,
          () => {
            ctx.beginPath();
            ctx.ellipse(0, 0, 17.5 * s, 7.8 * s, 0, 0, Math.PI * 2);
          },
          sideY < 0 ? CONTRACT_GOLD_BRIGHT : CONTRACT_GOLD,
          8.5 * s,
        );
        ctx.restore();
      }
    }

    for (const [bx, by, br] of [
      [xTip - dir * 10 * s, cy - 16 * s, 7.2 * s],
      [xTip - dir * 22 * s, cy - 24 * s, 5.2 * s],
      [xTip - dir * 18 * s, cy - 4 * s, 5.2 * s],
    ] as const) {
      ctx.fillStyle = CONTRACT_INK;
      ctx.beginPath();
      ctx.arc(bx, by, br + 3.4 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = CONTRACT_WARM_CREAM;
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 2. Gentle cream snow hill & warm cottage lantern halo clipped inside enamel cavity
  const houseX = cx + 46 * s;
  ctx.save();
  drawRoundedRectPath(ctx, innerRect.x, innerRect.y, innerRect.w, innerRect.h, innerRect.r);
  ctx.clip();

  const hillGrad = ctx.createLinearGradient(cx, cy + 12 * s, cx, cy + 48 * s);
  hillGrad.addColorStop(0, CONTRACT_CREAM);
  hillGrad.addColorStop(0.65, '#f1f5f9');
  hillGrad.addColorStop(1, '#cbd5e1');
  ctx.fillStyle = hillGrad;
  ctx.beginPath();
  ctx.moveTo(innerRect.x - 6 * s, innerRect.y + innerRect.h + 4 * s);
  ctx.lineTo(innerRect.x - 6 * s, cy + 28 * s);
  ctx.bezierCurveTo(cx - 56 * s, cy + 14 * s, cx + 42 * s, cy + 14 * s, innerRect.x + innerRect.w + 6 * s, cy + 26 * s);
  ctx.lineTo(innerRect.x + innerRect.w + 6 * s, innerRect.y + innerRect.h + 4 * s);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = CONTRACT_INK;
  ctx.lineWidth = 4.5 * s;
  ctx.beginPath();
  ctx.moveTo(innerRect.x - 4 * s, cy + 28 * s);
  ctx.bezierCurveTo(cx - 56 * s, cy + 14 * s, cx + 42 * s, cy + 14 * s, innerRect.x + innerRect.w + 4 * s, cy + 26 * s);
  ctx.stroke();

  const lanternGlow = ctx.createRadialGradient(houseX, cy + 2 * s, 4 * s, houseX, cy + 2 * s, 58 * s);
  lanternGlow.addColorStop(0, 'rgba(254, 240, 138, 0.72)');
  lanternGlow.addColorStop(0.6, 'rgba(251, 191, 36, 0.24)');
  lanternGlow.addColorStop(1, 'rgba(251, 191, 36, 0)');
  ctx.fillStyle = lanternGlow;
  ctx.fillRect(innerRect.x, innerRect.y, innerRect.w, innerRect.h);
  ctx.restore();

  // 3. Layered snow-capped pine tree (deep dark spruce for crisp separation over green enamel)
  const treeX = cx - 46 * s;
  ctx.fillStyle = '#78350f';
  ctx.strokeStyle = CONTRACT_INK;
  ctx.lineWidth = 4.5 * s;
  ctx.fillRect(treeX - 8 * s, cy + 12 * s, 16 * s, 16 * s);
  ctx.strokeRect(treeX - 8 * s, cy + 12 * s, 16 * s, 16 * s);

  const tiers: ReadonlyArray<{ readonly topY: number; readonly botY: number; readonly halfW: number }> = [
    { topY: cy - 8 * s, botY: cy + 18 * s, halfW: 38 * s },
    { topY: cy - 23 * s, botY: cy + 2 * s, halfW: 31 * s },
    { topY: cy - 38 * s, botY: cy - 13 * s, halfW: 22 * s },
  ];
  for (const tier of tiers) {
    fillInkedPath(
      ctx,
      () => {
        ctx.beginPath();
        ctx.moveTo(treeX, tier.topY);
        ctx.lineTo(treeX + tier.halfW, tier.botY);
        ctx.lineTo(treeX - tier.halfW, tier.botY);
        ctx.closePath();
      },
      '#064e3b',
      9.5 * s,
    );

    const snowY = tier.topY + (tier.botY - tier.topY) * 0.56;
    const snowHW = tier.halfW * 0.6;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(treeX, tier.topY + 1 * s);
    ctx.lineTo(treeX + snowHW, snowY);
    ctx.quadraticCurveTo(treeX + snowHW * 0.35, snowY + 5 * s, treeX, snowY - 1 * s);
    ctx.quadraticCurveTo(treeX - snowHW * 0.35, snowY + 5 * s, treeX - snowHW, snowY);
    ctx.closePath();
    ctx.fill();
  }

  // 4. Warm glowing golden alpine lantern-cottage (right of center)
  const wallW = 56 * s;
  const wallH = 34 * s;
  const wallX = houseX - wallW * 0.5;
  const wallY = cy - 8 * s;

  const wallGrad = ctx.createLinearGradient(houseX, wallY, houseX, wallY + wallH);
  wallGrad.addColorStop(0, '#c27128');
  wallGrad.addColorStop(1, '#78350f');
  drawRoundedRectPath(ctx, wallX, wallY, wallW, wallH, 4 * s);
  ctx.fillStyle = wallGrad;
  ctx.fill();
  ctx.strokeStyle = CONTRACT_INK;
  ctx.lineWidth = 5 * s;
  ctx.stroke();

  fillInkedPath(
    ctx,
    () => {
      ctx.beginPath();
      ctx.moveTo(houseX, cy - 37 * s);
      ctx.lineTo(houseX + 37 * s, cy - 6 * s);
      ctx.lineTo(houseX + 29 * s, cy - 1 * s);
      ctx.lineTo(houseX, cy - 23 * s);
      ctx.lineTo(houseX - 29 * s, cy - 1 * s);
      ctx.lineTo(houseX - 37 * s, cy - 6 * s);
      ctx.closePath();
    },
    '#ffffff',
    9.5 * s,
  );

  // Warm glowing golden lantern hearth window
  const winW = 26 * s;
  const winH = 23 * s;
  const winX = houseX - winW * 0.5;
  const winY = wallY + 5.5 * s;
  const winGrad = ctx.createRadialGradient(houseX, winY + winH * 0.5, 2 * s, houseX, winY + winH * 0.5, 19 * s);
  winGrad.addColorStop(0, '#ffffff');
  winGrad.addColorStop(0.55, '#fef08a');
  winGrad.addColorStop(1, '#f59e0b');
  drawRoundedRectPath(ctx, winX, winY, winW, winH, 5 * s);
  ctx.fillStyle = winGrad;
  ctx.fill();
  ctx.strokeStyle = CONTRACT_INK;
  ctx.lineWidth = 4 * s;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(houseX, winY);
  ctx.lineTo(houseX, winY + winH);
  ctx.moveTo(winX, winY + winH * 0.5);
  ctx.lineTo(winX + winW, winY + winH * 0.5);
  ctx.stroke();
}

/**
 * Draws the `express_cut` storybook crest: bold double downhill-swept alpine wind-chevrons /
 * lightning swoosh in cream & gold with a curved wind tail, flanked by sleek gold speed-swept
 * chevrons.
 */
function drawExpressCutCrest(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  flankInnerX: number,
  flankOuterX: number,
  s: number,
): void {
  const span = flankOuterX - flankInnerX;

  // 1. Symmetrical sleek gold speed-swept chevrons & wind-streak bars on flanks
  for (const dir of [-1, 1] as const) {
    const x0 = cx + dir * flankInnerX;
    const xTip = cx + dir * flankOuterX;

    strokeInkedPath(
      ctx,
      () => {
        ctx.beginPath();
        ctx.moveTo(x0, cy - 17 * s);
        ctx.lineTo(xTip - dir * 56 * s, cy - 17 * s);
        ctx.moveTo(x0, cy + 17 * s);
        ctx.lineTo(xTip - dir * 74 * s, cy + 17 * s);
      },
      10 * s,
      4.4 * s,
      CONTRACT_GOLD,
    );

    for (const [frac, halfH, thick, fill] of [
      [0.44, 28 * s, 16 * s, CONTRACT_GOLD_BRIGHT],
      [0.78, 22 * s, 13 * s, CONTRACT_GOLD],
    ] as const) {
      const tipX = x0 + dir * span * frac;
      const tailX = tipX - dir * 32 * s;
      fillInkedPath(
        ctx,
        () => {
          ctx.beginPath();
          ctx.moveTo(tailX, cy - halfH);
          ctx.lineTo(tailX + dir * thick, cy - halfH);
          ctx.lineTo(tipX, cy);
          ctx.lineTo(tailX + dir * thick, cy + halfH);
          ctx.lineTo(tailX, cy + halfH);
          ctx.lineTo(tipX - dir * thick, cy);
          ctx.closePath();
        },
        fill,
        9 * s,
      );
    }

    strokeInkedPath(
      ctx,
      () => {
        ctx.beginPath();
        ctx.moveTo(xTip - dir * 34 * s, cy);
        ctx.lineTo(xTip - dir * 6 * s, cy);
      },
      10 * s,
      4.5 * s,
      CONTRACT_CREAM,
    );
  }

  // 2. Curved alpine wind tail sweeping into the chevrons from the left
  strokeInkedPath(
    ctx,
    () => {
      ctx.beginPath();
      ctx.moveTo(cx - 92 * s, cy - 26 * s);
      ctx.bezierCurveTo(cx - 108 * s, cy - 12 * s, cx - 88 * s, cy - 4 * s, cx - 28 * s, cy - 10 * s);
    },
    11 * s,
    5 * s,
    CONTRACT_CREAM,
  );
  strokeInkedPath(
    ctx,
    () => {
      ctx.beginPath();
      ctx.moveTo(cx - 80 * s, cy + 26 * s);
      ctx.bezierCurveTo(cx - 98 * s, cy + 14 * s, cx - 78 * s, cy + 8 * s, cx - 34 * s, cy + 12 * s);
    },
    10 * s,
    4.5 * s,
    '#bae6fd',
  );

  // 3. Bold double downhill-swept alpine wind-chevrons / lightning swoosh
  const chevrons: ReadonlyArray<{
    readonly leadX: number;
    readonly backX: number;
    readonly thick: number;
    readonly halfH: number;
    readonly topColor: string;
    readonly botColor: string;
  }> = [
    { leadX: cx + 28 * s, backX: cx - 34 * s, thick: 28 * s, halfH: 34 * s, topColor: '#ffffff', botColor: '#bae6fd' },
    { leadX: cx + 96 * s, backX: cx + 26 * s, thick: 31 * s, halfH: 36 * s, topColor: CONTRACT_CREAM, botColor: '#fbbf24' },
  ];

  for (const ch of chevrons) {
    const grad = ctx.createLinearGradient(ch.backX, cy - ch.halfH, ch.leadX, cy + ch.halfH);
    grad.addColorStop(0, ch.topColor);
    grad.addColorStop(0.58, CONTRACT_WARM_CREAM);
    grad.addColorStop(1, ch.botColor);
    fillInkedPath(
      ctx,
      () => {
        ctx.beginPath();
        ctx.moveTo(ch.backX + 4 * s, cy - ch.halfH);
        ctx.lineTo(ch.backX + ch.thick + 4 * s, cy - ch.halfH);
        ctx.lineTo(ch.leadX, cy - 2 * s);
        ctx.lineTo(ch.backX + ch.thick - 6 * s, cy + ch.halfH);
        ctx.lineTo(ch.backX - 6 * s, cy + ch.halfH);
        ctx.lineTo(ch.leadX - ch.thick, cy - 2 * s);
        ctx.closePath();
      },
      grad,
      11 * s,
    );

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3 * s;
    ctx.beginPath();
    ctx.moveTo(ch.backX + ch.thick, cy - ch.halfH + 4 * s);
    ctx.lineTo(ch.leadX - 6 * s, cy - 2 * s);
    ctx.stroke();
  }
}

/**
 * Paints pure hand-illustrated storybook iconography for a fork contract (zero text)
 * sized to stay unmistakably legible at 4:1 downscale on mobile portrait viewports.
 */
function drawForkContractSubBadge(
  ctx: CanvasRenderingContext2D,
  contract: ForkContractInfo,
  centerX: number,
  centerY: number,
  stripW: number,
  emblemH: number,
): void {
  const s = emblemH / 112;
  const crestW = Math.round(emblemH * 2.48);
  const flankInnerX = crestW * 0.5 + 8 * s;
  const flankOuterX = stripW * 0.49;
  const palette = CONTRACT_CREST_PALETTES[contract.kind];

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const innerRect = drawContractCrestFrame(ctx, centerX, centerY, crestW, emblemH, palette, s);

  switch (contract.kind) {
    case 'big_air':
      drawBigAirCrest(ctx, centerX, centerY, flankInnerX, flankOuterX, s);
      break;
    case 'gift_rush':
      drawGiftRushCrest(ctx, centerX, centerY, flankInnerX, flankOuterX, s);
      break;
    case 'safe_breather':
      drawSafeBreatherCrest(ctx, centerX, centerY, innerRect, flankInnerX, flankOuterX, s);
      break;
    case 'express_cut':
      drawExpressCutCrest(ctx, centerX, centerY, flankInnerX, flankOuterX, s);
      break;
  }

  ctx.restore();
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
  drawWoodBackBand(ctx, TRAIL_GATE_SIGN_TILES.woodBack, 768, TRAIL_GATE_SIGN_TEX_SIZE, 256, 4, 6, '#240f04');

  const contract = spec.forkContract;

  // 2. Mounted arched-crest signboard face
  {
    const t = TRAIL_GATE_SIGN_TILES.mountedFace;
    const outerPts = contourUVToPixels(MOUNTED_CONTOUR_UV, t);
    drawWoodPlaqueBackdrop(ctx, t, outerPts, 17);
    drawMountedArchScrollwork(ctx, t);
    if (contract) {
      drawBadgeAndTrailTitle(
        ctx,
        spec,
        t.px + t.pw * 0.5,
        t.py + t.ph * 0.44,
        870,
        88,
        40,
        88,
        true,
      );
      drawForkContractSubBadge(
        ctx,
        contract,
        t.px + t.pw * 0.5,
        t.py + t.ph * 0.78,
        760,
        112,
      );
    } else {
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
  }

  // 3. Hanging scalloped signboard face
  {
    const t = TRAIL_GATE_SIGN_TILES.hangingFace;
    const outerPts = contourUVToPixels(HANGING_CONTOUR_UV, t);
    drawWoodPlaqueBackdrop(ctx, t, outerPts, 15);
    drawHangingEarFlourishes(ctx, t);
    if (contract) {
      drawBadgeAndTrailTitle(
        ctx,
        spec,
        t.px + t.pw * 0.5,
        t.py + t.ph * 0.30,
        810,
        78,
        36,
        78,
        false,
      );
      drawForkContractSubBadge(
        ctx,
        contract,
        t.px + t.pw * 0.5,
        t.py + t.ph * 0.71,
        720,
        104,
      );
    } else {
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

  const signRepaintQueue = createWebFontSignRepaintQueue(atlasTexture);

  const createSignMaterial = (spec: TrailGateSignSpec, cacheKey: string): THREE.MeshBasicMaterial => {
    const tex = createGateSignTexture(
      gfx,
      TRAIL_GATE_SIGN_TEX_SIZE,
      TRAIL_GATE_SIGN_TEX_SIZE,
      `TrailGateSignTex_${cacheKey}`,
      [148, 86, 36, 255],
      (ctx) => drawTrailGateSignSheet(ctx, spec),
      signRepaintQueue,
    );
    return createGateSignMaterial(gfx, tex, `TrailGateSignMaterial_${cacheKey}`);
  };

  // Lazily bake stage & goal sign canvases on first demand instead of eagerly painting 6x 1024x1024 (24 MiB) at boot (PERF-ENT-06).
  const stageSignMaterials = new Map<string, THREE.MeshBasicMaterial>();
  const defaultSignMaterial = createSignMaterial(resolveTrailGateSignSpec(null), 'default');

  const getOrCreateSignMaterial = (spec: TrailGateSignSpec): THREE.MeshBasicMaterial => {
    const cacheKey = spec.forkContract ? `${spec.stageId}::${spec.forkContract.kind}` : spec.stageId;
    const cached = stageSignMaterials.get(cacheKey);
    if (cached) {
      return cached;
    }
    if (spec.stageId === 'default' && !spec.forkContract) {
      return defaultSignMaterial;
    }
    if (getGoalSignDef(spec.stageId) || getStageDef(spec.stageId) || spec.forkContract) {
      const mat = createSignMaterial(spec, cacheKey);
      stageSignMaterials.set(cacheKey, mat);
      return mat;
    }
    return defaultSignMaterial;
  };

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
    forkContract?: ForkContractInfo | null,
  ) => void;
} {
  const group = new THREE.Group();
  group.name = 'ForkArchLandmark';

  const outlineMat = assets.outlineMaterial;

  // 1. Horizontal center log beam + snow blanket (scaled along X with branch width)
  const beamHolder = new THREE.Group();
  beamHolder.name = 'TrailGateBeamHolder';
  addPartWithOptionalOutline(gfx, beamHolder, assets.beamCenterGeo, assets.frameMaterial, outlineMat, 'TrailGateBeam');
  group.add(beamHolder);

  // 2. Left & right tapered posts, braces, log caps, snowdrifts & pine sprigs (never scaled)
  const leftPostHolder = new THREE.Group();
  leftPostHolder.name = 'TrailGateLeftPost';
  leftPostHolder.position.set(-TRAIL_GATE_DEFAULT_HALF_SPAN, 0, 0);
  addPartWithOptionalOutline(
    gfx,
    leftPostHolder,
    assets.leftPostGeo,
    assets.frameMaterial,
    outlineMat,
    'TrailGateLeftPostMesh',
    'TrailGateLeftPostOutline',
  );
  group.add(leftPostHolder);

  const rightPostHolder = new THREE.Group();
  rightPostHolder.name = 'TrailGateRightPost';
  rightPostHolder.position.set(TRAIL_GATE_DEFAULT_HALF_SPAN, 0, 0);
  addPartWithOptionalOutline(
    gfx,
    rightPostHolder,
    assets.rightPostGeo,
    assets.frameMaterial,
    outlineMat,
    'TrailGateRightPostMesh',
    'TrailGateRightPostOutline',
  );
  group.add(rightPostHolder);

  const initialSpec = resolveTrailGateSignSpec(stageId);
  const initialSignMat = assets.getOrCreateSignMaterial(initialSpec);

  // 3a. Design 1: Beam-mounted arched signboard with sculpted top snow cap
  const mountedSignHolder = new THREE.Group();
  mountedSignHolder.name = 'ForkArchMountedSign';
  mountedSignHolder.position.set(0, TRAIL_GATE_MOUNTED_Y, TRAIL_GATE_MOUNTED_Z);
  const mountedPlaque = addPartWithOptionalOutline(
    gfx,
    mountedSignHolder,
    assets.mountedPlaqueGeo,
    initialSignMat,
    outlineMat,
    'TrailGateMountedPlaque',
  ).mesh;
  addPartWithOptionalOutline(
    gfx,
    mountedSignHolder,
    assets.mountedSnowCapGeo,
    assets.frameMaterial,
    outlineMat,
    'TrailGateMountedSnowCap',
  );
  group.add(mountedSignHolder);

  // 3b. Design 2: Suspended scalloped signboard with twin wrought-iron clamps & chains
  const hangingSignHolder = new THREE.Group();
  hangingSignHolder.name = 'ForkArchHangingSign';
  hangingSignHolder.position.set(0, TRAIL_GATE_HANGING_PIVOT_Y, 0);
  const hangingPlaque = addPartWithOptionalOutline(
    gfx,
    hangingSignHolder,
    assets.hangingPlaqueGeo,
    initialSignMat,
    outlineMat,
    'TrailGateHangingPlaque',
  ).mesh;
  addPartWithOptionalOutline(
    gfx,
    hangingSignHolder,
    assets.hangingHardwareGeo,
    assets.frameMaterial,
    outlineMat,
    'TrailGateHangingHardware',
  );
  group.add(hangingSignHolder);

  let currentStyle: TrailGateSignStyle = signStyle;

  const setBadge = (
    nextStageId?: string | null,
    gateHalfWidth?: number,
    nextSignStyle?: TrailGateSignStyle,
    forkContract?: ForkContractInfo | null,
  ): void => {
    const spec = resolveTrailGateSignSpec(nextStageId, forkContract);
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
    group.userData.forkContractKind = spec.forkContract?.kind ?? null;
    group.userData.forkContractLabel = spec.forkContract?.label ?? null;

    const halfSpan = computeGateHalfSpanM(gateHalfWidth);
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
            lm.forkContract,
          ),
      };
    },
  };
}
