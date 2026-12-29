import * as THREE from 'three';
import { BRIDGE_PORTAL_CLEARANCE_SPECS } from '../../../content/cameraClearance';
import {
  SNOW_BRIDGE_ARCH_CAMBER_M,
  SNOW_BRIDGE_ARCH_DROP_M,
  SNOW_BRIDGE_LENGTH_M,
  SNOW_BRIDGE_SUSPENSION_CAMBER_M,
  SNOW_BRIDGE_WIDTH_M,
} from '../../../content/hazards';
import {
  SNOW_BRIDGE_APRON_DROP_M,
  SNOW_BRIDGE_APRON_FLARE_M,
  SNOW_BRIDGE_APRON_LENGTH_M,
  SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
} from '../../../sim/contracts';
import type { GraphicsUtils } from '../graphicsUtils';
import {
  createSnowBridgeToonMaterial,
  type SharedToonMaterials,
} from '../toonMaterials';
import {
  type AtlasTileRect,
  buildMergedTexturedGeometry,
  clamp01,
  createProceduralCanvasTexture,
  paintAtlasTile,
  pushOutwardQuadUv,
  type TexturedGeometryPart,
  type Vec3Tuple,
} from './proceduralModelUtils';

export const SNOW_BRIDGE_ATLAS_WIDTH = 1024;
export const SNOW_BRIDGE_ATLAS_HEIGHT = 512;

export const SNOW_BRIDGE_BASE_DIMS = {
  width: SNOW_BRIDGE_WIDTH_M,
  height: SNOW_BRIDGE_ARCH_DROP_M,
  length: SNOW_BRIDGE_LENGTH_M,
} as const;

export {
  SNOW_BRIDGE_APRON_DROP_M,
  SNOW_BRIDGE_APRON_FLARE_M,
  SNOW_BRIDGE_APRON_LENGTH_M,
  SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
};

export type SnowBridgeTileName =
  | 'snowDeck'
  | 'suspensionDeck'
  | 'timber'
  | 'snowCap'
  | 'rope'
  | 'stone'
  | 'iron'
  | 'darkTimber';

function makeRectAtlasTile(
  px: number,
  py: number,
  pw: number,
  ph: number,
  atlasW: number,
  atlasH: number,
  padPx = 4,
): AtlasTileRect {
  return {
    px,
    py,
    pw,
    ph,
    u0: (px + padPx) / atlasW,
    // CanvasTexture uses flipY = true: canvas y grows downward while UV v grows upward.
    v0: 1 - (py + ph - padPx) / atlasH,
    u1: (px + pw - padPx) / atlasW,
    v1: 1 - (py + padPx) / atlasH,
  };
}

export const SNOW_BRIDGE_ATLAS_TILES: Readonly<Record<SnowBridgeTileName, AtlasTileRect>> = {
  snowDeck: makeRectAtlasTile(0, 0, 256, 256, SNOW_BRIDGE_ATLAS_WIDTH, SNOW_BRIDGE_ATLAS_HEIGHT, 4),
  suspensionDeck: makeRectAtlasTile(
    256,
    0,
    256,
    256,
    SNOW_BRIDGE_ATLAS_WIDTH,
    SNOW_BRIDGE_ATLAS_HEIGHT,
    4,
  ),
  timber: makeRectAtlasTile(512, 0, 256, 256, SNOW_BRIDGE_ATLAS_WIDTH, SNOW_BRIDGE_ATLAS_HEIGHT, 4),
  snowCap: makeRectAtlasTile(
    768,
    0,
    256,
    256,
    SNOW_BRIDGE_ATLAS_WIDTH,
    SNOW_BRIDGE_ATLAS_HEIGHT,
    4,
  ),
  rope: makeRectAtlasTile(0, 256, 256, 256, SNOW_BRIDGE_ATLAS_WIDTH, SNOW_BRIDGE_ATLAS_HEIGHT, 4),
  stone: makeRectAtlasTile(256, 256, 256, 256, SNOW_BRIDGE_ATLAS_WIDTH, SNOW_BRIDGE_ATLAS_HEIGHT, 4),
  iron: makeRectAtlasTile(512, 256, 256, 256, SNOW_BRIDGE_ATLAS_WIDTH, SNOW_BRIDGE_ATLAS_HEIGHT, 4),
  darkTimber: makeRectAtlasTile(
    768,
    256,
    256,
    256,
    SNOW_BRIDGE_ATLAS_WIDTH,
    SNOW_BRIDGE_ATLAS_HEIGHT,
    4,
  ),
};

export interface SnowBridgeAssets {
  readonly atlasTexture: THREE.Texture;
  readonly toonMaterial: THREE.MeshToonMaterial;
  readonly suspensionBodyGeo: THREE.BufferGeometry;
  readonly archBodyGeo: THREE.BufferGeometry;
  readonly bodyGeo: THREE.BufferGeometry;
}

const _cylUp = new THREE.Vector3(0, 1, 0);
const _cylDir = new THREE.Vector3();
const _cylMid = new THREE.Vector3();
const _cylQuat = new THREE.Quaternion();
const _cylMat = new THREE.Matrix4();
const _cylScale = new THREE.Vector3(1, 1, 1);

function buildCylindricalSegment(
  p0: Vec3Tuple,
  p1: Vec3Tuple,
  radius: number,
  radialSegments = 6,
): THREE.BufferGeometry {
  _cylDir.set(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  const len = Math.max(0.01, _cylDir.length());
  _cylDir.multiplyScalar(1 / len);
  _cylMid.set(0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1]), 0.5 * (p0[2] + p1[2]));
  _cylQuat.setFromUnitVectors(_cylUp, _cylDir);
  _cylMat.compose(_cylMid, _cylQuat, _cylScale);

  const geo = new THREE.CylinderGeometry(radius, radius, len, radialSegments, 1, false);
  geo.applyMatrix4(_cylMat);
  return geo;
}

function buildBoxBetween(
  p0: Vec3Tuple,
  p1: Vec3Tuple,
  width: number,
  depth: number,
): THREE.BufferGeometry {
  _cylDir.set(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
  const len = Math.max(0.01, _cylDir.length());
  _cylDir.multiplyScalar(1 / len);
  _cylMid.set(0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1]), 0.5 * (p0[2] + p1[2]));
  _cylQuat.setFromUnitVectors(_cylUp, _cylDir);
  _cylMat.compose(_cylMid, _cylQuat, _cylScale);

  const geo = new THREE.BoxGeometry(width, len, depth);
  geo.applyMatrix4(_cylMat);
  return geo;
}

/**
 * Paints coursed frosted-granite masonry blocks dusted with snow along mortar ledges,
 * clipped strictly to `tile`.
 */
export function drawFrostedGraniteMasonryTile(
  ctx: CanvasRenderingContext2D,
  tile: AtlasTileRect,
  cols = 3,
  rows = 5,
): void {
  paintAtlasTile(ctx, tile, (t) => {
    ctx.fillStyle = '#5e6875';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    const rowH = t.ph / rows;
    const colW = t.pw / cols;
    const stoneTones = ['#7f8998', '#737d8b', '#8d98a8', '#6b7584'];
    for (let r = 0; r < rows; r++) {
      const py = t.py + r * rowH;
      const offset = (r % 2) * (colW * 0.45);
      for (let c = -1; c <= cols; c++) {
        const bx = t.px + c * colW + offset;
        ctx.fillStyle = stoneTones[(r * 3 + c + 16) % stoneTones.length]!;
        ctx.fillRect(bx + 3, py + 3, colW - 6, rowH - 6);
        ctx.fillStyle = 'rgba(242, 249, 255, 0.42)';
        ctx.fillRect(bx + 4, py + 3, colW - 8, 6);
        ctx.strokeStyle = 'rgba(40, 46, 54, 0.68)';
        ctx.lineWidth = 2.5;
        ctx.strokeRect(bx + 3, py + 3, colW - 6, rowH - 6);
      }
    }
  });
}

function drawWoodPlankTile(
  ctx: CanvasRenderingContext2D,
  tile: AtlasTileRect,
  baseFill: string,
  tones: readonly string[],
  plankCount: number,
  grainAlpha: number,
  inkColor: string,
): void {
  paintAtlasTile(ctx, tile, (t) => {
    ctx.fillStyle = baseFill;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    const plankH = t.ph / plankCount;
    for (let p = 0; p < plankCount; p++) {
      const py = t.py + p * plankH;
      ctx.fillStyle = tones[p % tones.length]!;
      ctx.fillRect(t.px, py, t.pw, plankH);

      ctx.strokeStyle = `rgba(42, 24, 12, ${grainAlpha})`;
      ctx.lineWidth = 2;
      for (let g = 1; g <= 3; g++) {
        const gy = py + (plankH * g) / 4;
        ctx.beginPath();
        ctx.moveTo(t.px, gy);
        ctx.bezierCurveTo(
          t.px + t.pw * 0.3,
          gy + (g % 2 === 0 ? 4 : -4),
          t.px + t.pw * 0.68,
          gy + (g % 2 === 0 ? -3 : 3),
          t.px + t.pw,
          gy,
        );
        ctx.stroke();
      }
      ctx.strokeStyle = inkColor;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(t.px, py);
      ctx.lineTo(t.px + t.pw, py);
      ctx.stroke();

      ctx.fillStyle = '#38383f';
      ctx.beginPath();
      ctx.arc(t.px + 20, py + plankH * 0.5, 4, 0, Math.PI * 2);
      ctx.arc(t.px + t.pw - 20, py + plankH * 0.5, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  });
}

/**
 * Paints the shared 1024×512 cel-shaded storybook atlas for both bridge designs
 * (suspension bridge + timber arch bridge).
 */
export function drawSnowBridgeAtlas(ctx: CanvasRenderingContext2D): void {
  const ink = '#2d1e14';
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // 1. snowDeck — bright, vertically-tileable packed alpine snow with soft bank shading & zero plank lines
  paintAtlasTile(ctx, SNOW_BRIDGE_ATLAS_TILES.snowDeck, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py);
    grad.addColorStop(0, '#d2e4f6');
    grad.addColorStop(0.12, '#eef5fc');
    grad.addColorStop(0.5, '#f5f9fe');
    grad.addColorStop(0.88, '#eef5fc');
    grad.addColorStop(1, '#d2e4f6');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    // Gentle vertical groomed-snow contour bands matching at y=0 and y=ph for seamless UV ping-pong
    const bandPositions = [0.22, 0.36, 0.5, 0.64, 0.78];
    for (let i = 0; i < bandPositions.length; i++) {
      const bx = t.px + t.pw * bandPositions[i]!;
      const bw = i === 2 ? 32 : 22;
      const bandGrad = ctx.createLinearGradient(bx - bw, t.py, bx + bw, t.py);
      bandGrad.addColorStop(0, 'rgba(202, 224, 246, 0)');
      bandGrad.addColorStop(0.5, i % 2 === 0 ? 'rgba(255, 255, 255, 0.42)' : 'rgba(198, 220, 242, 0.22)');
      bandGrad.addColorStop(1, 'rgba(202, 224, 246, 0)');
      ctx.fillStyle = bandGrad;
      ctx.fillRect(bx - bw, t.py, bw * 2, t.ph);
    }

    // Soft feathered radial snow-drift sheen (zero hard ellipse edges, symmetric at top/bottom)
    for (const [fx, fy, rx, ry, alpha] of [
      [0.34, 0.28, 0.20, 0.28, 0.34],
      [0.66, 0.72, 0.19, 0.27, 0.32],
      [0.50, 0.0, 0.24, 0.22, 0.30],
      [0.50, 1.0, 0.24, 0.22, 0.30],
      [0.16, 0.55, 0.13, 0.28, 0.22],
      [0.84, 0.45, 0.13, 0.28, 0.22],
    ] as const) {
      ctx.save();
      ctx.translate(t.px + t.pw * fx, t.py + t.ph * fy);
      ctx.scale(t.pw * rx, t.ph * ry);
      const rg = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      rg.addColorStop(0, `rgba(255, 255, 255, ${alpha})`);
      rg.addColorStop(0.55, `rgba(255, 255, 255, ${(alpha * 0.4).toFixed(3)})`);
      rg.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = rg;
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Subtle cool drift creases near bank edges (matching top/bottom edges cleanly)
    ctx.strokeStyle = 'rgba(182, 208, 236, 0.26)';
    ctx.lineWidth = 3;
    for (const side of [-1, 1] as const) {
      const xBase = t.px + t.pw * (side < 0 ? 0.12 : 0.88);
      const sway = side * 6;
      ctx.beginPath();
      ctx.moveTo(xBase, t.py);
      ctx.bezierCurveTo(
        xBase + sway,
        t.py + t.ph * 0.33,
        xBase - sway,
        t.py + t.ph * 0.67,
        xBase,
        t.py + t.ph,
      );
      ctx.stroke();
    }
  });

  // 2. suspensionDeck — warm rustic horizontal cedar planks with subtle edge frost vignette (Image 1)
  paintAtlasTile(ctx, SNOW_BRIDGE_ATLAS_TILES.suspensionDeck, (t) => {
    ctx.fillStyle = '#8b5d38';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    const bands = 4;
    const bh = t.ph / bands;
    const woodTones = ['#9c6940', '#855733', '#a57146', '#7e512e'];
    for (let b = 0; b < bands; b++) {
      const by = t.py + b * bh;
      ctx.fillStyle = woodTones[b % woodTones.length]!;
      ctx.fillRect(t.px, by, t.pw, bh);
      ctx.strokeStyle = 'rgba(46, 26, 12, 0.30)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(t.px, by + bh * 0.32);
      ctx.quadraticCurveTo(t.px + t.pw * 0.5, by + bh * 0.45, t.px + t.pw, by + bh * 0.28);
      ctx.moveTo(t.px, by + bh * 0.72);
      ctx.quadraticCurveTo(t.px + t.pw * 0.5, by + bh * 0.58, t.px + t.pw, by + bh * 0.75);
      ctx.stroke();

      ctx.fillStyle = '#38383f';
      for (const nx of [t.px + 22, t.px + t.pw - 22]) {
        ctx.beginPath();
        ctx.arc(nx, by + bh * 0.28, 3.5, 0, Math.PI * 2);
        ctx.arc(nx, by + bh * 0.72, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.strokeStyle = ink;
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.moveTo(t.px, by);
      ctx.lineTo(t.px + t.pw, by);
      ctx.stroke();
    }

    // Soft frost vignette strictly on outermost 8% edges (real snowdrifts are 3D sculpted pillows)
    const leftGrad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw * 0.1, t.py);
    leftGrad.addColorStop(0, 'rgba(238, 246, 253, 0.55)');
    leftGrad.addColorStop(1, 'rgba(238, 246, 253, 0)');
    ctx.fillStyle = leftGrad;
    ctx.fillRect(t.px, t.py, t.pw * 0.1, t.ph);

    const rightGrad = ctx.createLinearGradient(t.px + t.pw, t.py, t.px + t.pw * 0.9, t.py);
    rightGrad.addColorStop(0, 'rgba(238, 246, 253, 0.55)');
    rightGrad.addColorStop(1, 'rgba(238, 246, 253, 0)');
    ctx.fillStyle = rightGrad;
    ctx.fillRect(t.px + t.pw * 0.9, t.py, t.pw * 0.1, t.ph);
  });

  // 3. timber — rich warm weathered cedar with grain waves and knots
  drawWoodPlankTile(
    ctx,
    SNOW_BRIDGE_ATLAS_TILES.timber,
    '#885b38',
    ['#92633e', '#805533', '#996a44', '#794f2f'],
    4,
    0.28,
    ink,
  );

  // 4. snowCap — crisp sunlit white snowdrift pillow with cool cerulean base shade
  paintAtlasTile(ctx, SNOW_BRIDGE_ATLAS_TILES.snowCap, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.68, '#f4f9ff');
    grad.addColorStop(1, '#cbe0f4');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.beginPath();
    ctx.ellipse(t.px + t.pw * 0.36, t.py + t.ph * 0.28, t.pw * 0.28, t.ph * 0.14, -0.1, 0, Math.PI * 2);
    ctx.ellipse(t.px + t.pw * 0.72, t.py + t.ph * 0.34, t.pw * 0.22, t.ph * 0.12, 0.12, 0, Math.PI * 2);
    ctx.fill();
  });

  // 5. rope — golden-tan diagonal twisted hemp cable weave
  paintAtlasTile(ctx, SNOW_BRIDGE_ATLAS_TILES.rope, (t) => {
    ctx.fillStyle = '#c4a472';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    const step = 28;
    for (let d = -t.ph; d <= t.pw + t.ph; d += step) {
      ctx.fillStyle = '#d8bc8b';
      ctx.beginPath();
      ctx.moveTo(t.px + d, t.py);
      ctx.lineTo(t.px + d + 12, t.py);
      ctx.lineTo(t.px + d + 12 - t.ph * 0.65, t.py + t.ph);
      ctx.lineTo(t.px + d - t.ph * 0.65, t.py + t.ph);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = 'rgba(72, 48, 24, 0.62)';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(t.px + d, t.py);
      ctx.lineTo(t.px + d - t.ph * 0.65, t.py + t.ph);
      ctx.stroke();
    }
  });

  // 6. stone — bevelled alpine grey granite masonry
  drawFrostedGraniteMasonryTile(ctx, SNOW_BRIDGE_ATLAS_TILES.stone, 3, 5);

  // 7. iron — forged charcoal wrought-iron plate with raised X-strap relief & bold rivets
  paintAtlasTile(ctx, SNOW_BRIDGE_ATLAS_TILES.iron, (t) => {
    ctx.fillStyle = '#3d4450';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    // Diagonal raised X-strap relief bands
    const cx = t.px + t.pw * 0.5;
    const cy = t.py + t.ph * 0.5;
    const drawXStrap = (x0: number, y0: number, x1: number, y1: number): void => {
      ctx.strokeStyle = '#20252d';
      ctx.lineWidth = 36;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();

      ctx.strokeStyle = '#5a6475';
      ctx.lineWidth = 22;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    };
    drawXStrap(t.px + 28, t.py + 28, t.px + t.pw - 28, t.py + t.ph - 28);
    drawXStrap(t.px + t.pw - 28, t.py + 28, t.px + 28, t.py + t.ph - 28);

    // Outer bevel frame
    ctx.strokeStyle = '#20252d';
    ctx.lineWidth = 12;
    ctx.strokeRect(t.px + 12, t.py + 12, t.pw - 24, t.ph - 24);
    ctx.strokeStyle = '#6f7b8e';
    ctx.lineWidth = 4;
    ctx.strokeRect(t.px + 22, t.py + 22, t.pw - 44, t.ph - 44);

    // Center boss rivet + 4 bold raised corner rivets
    const rivetOff = 42;
    const rivets: [number, number][] = [
      [t.px + rivetOff, t.py + rivetOff],
      [t.px + t.pw - rivetOff, t.py + rivetOff],
      [t.px + rivetOff, t.py + t.ph - rivetOff],
      [t.px + t.pw - rivetOff, t.py + t.ph - rivetOff],
      [cx, cy],
    ];
    for (const [rx, ry] of rivets) {
      ctx.fillStyle = '#1e232b';
      ctx.beginPath();
      ctx.arc(rx, ry, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#9fabbd';
      ctx.beginPath();
      ctx.arc(rx - 3.5, ry - 3.5, 5.5, 0, Math.PI * 2);
      ctx.fill();
    }
  });

  // 8. darkTimber — deep shaded espresso underside timbers & stringers
  drawWoodPlankTile(
    ctx,
    SNOW_BRIDGE_ATLAS_TILES.darkTimber,
    '#4c3425',
    ['#543a29', '#442f21', '#5a3f2d', '#3e2a1e'],
    5,
    0.42,
    '#20140d',
  );

  ctx.restore();
}

interface BridgeSnowBlanketOptions {
  readonly halfWidth: number;
  readonly halfLength: number;
  readonly apronLength: number;
  readonly snowThick: number;
  readonly outerOverhang: number;
  readonly outerTopRise: number;
  readonly peakInset: number;
  readonly shoulderRise: number;
  readonly flatInnerHalfW: number;
  readonly evalDeckY: (z: number) => number;
}

/**
 * Builds one closed, watertight, non-indexed manifold snow blanket spanning continuously across
 * the exit apron (`-Z`), curved main bridge span (`[-hl, +hl]`), and entry apron (`+Z`).
 * Group `0` (`snowDeck`): top riding surface & pillowed shoulders; Group `1` (`snowCap`): side
 * snow-lip walls, underside, and outer apron end caps.
 */
function buildBridgeSnowBlanketGeometry(
  opts: BridgeSnowBlanketOptions,
): THREE.BufferGeometry {
  const {
    halfWidth: hw,
    halfLength: hl,
    apronLength: apronL,
    snowThick,
    outerOverhang,
    outerTopRise,
    peakInset,
    shoulderRise,
    flatInnerHalfW,
    evalDeckY,
  } = opts;

  // 29 stations / 28 segments: 2 exit apron + 24 main span + 2 entry apron
  const stations: number[] = [];
  for (let i = 0; i < 2; i++) {
    stations.push(-hl - apronL + (apronL * i) / 2);
  }
  const spanSegs = 24;
  for (let i = 0; i <= spanSegs; i++) {
    stations.push(-hl + (hl * 2 * i) / spanSegs);
  }
  for (let i = 1; i <= 2; i++) {
    stations.push(hl + (apronL * i) / 2);
  }

  const rings: Vec3Tuple[][] = [];
  const ringTopUs: number[][] = [];
  const ringVs: number[] = [];

  for (let s = 0; s < stations.length; s++) {
    const z = stations[s]!;
    const absZ = Math.abs(z);
    const apronT = absZ > hl ? clamp01((absZ - hl) / apronL) : 0;
    const oneMinusA = 1 - apronT;
    const deckY = apronT > 0 ? -SNOW_BRIDGE_APRON_DROP_M * apronT : evalDeckY(z);
    const halfSpanW = hw + SNOW_BRIDGE_APRON_FLARE_M * apronT;
    const xOuter = halfSpanW + outerOverhang * oneMinusA;
    const yOuterTop = deckY + outerTopRise * oneMinusA;
    const yShoulder = deckY + shoulderRise * oneMinusA;
    const xPeak = halfSpanW - peakInset;

    const maxInnerX = Math.max(2.05, xPeak - 0.15);
    const waveL = 0.14 * Math.sin(z * 0.36 + 1.1) + 0.06 * Math.cos(z * 0.78 - 0.5);
    const waveR = 0.14 * Math.sin(z * 0.34 - 0.8) + 0.06 * Math.cos(z * 0.74 + 0.9);
    const spanInnerL = Math.max(2.05, Math.min(maxInnerX, flatInnerHalfW + waveL));
    const spanInnerR = Math.max(2.05, Math.min(maxInnerX, flatInnerHalfW + waveR));
    const xInnerL = -(spanInnerL + (maxInnerX - spanInnerL) * apronT);
    const xInnerR = spanInnerR + (maxInnerX - spanInnerR) * apronT;

    const scallopL = (0.015 + 0.025 * (0.5 + 0.5 * Math.sin(z * 0.65 + 0.4))) * oneMinusA;
    const scallopR = (0.015 + 0.025 * (0.5 + 0.5 * Math.sin(z * 0.65 + 1.3))) * oneMinusA;
    const yBotBase = deckY - snowThick - 0.24 * apronT;

    // Clockwise in XY viewed from +Z so quad (a0, b0, b1, a1) with z1 > z0 yields outward CCW normals
    const ring: Vec3Tuple[] = [
      [-xOuter, yOuterTop, z], // P0 top-left outer
      [-xPeak, yShoulder, z], // P1 top-left shoulder
      [xInnerL, deckY, z], // P2 left corridor edge
      [0, deckY, z], // P3 centerline
      [xInnerR, deckY, z], // P4 right corridor edge
      [xPeak, yShoulder, z], // P5 top-right shoulder
      [xOuter, yOuterTop, z], // P6 top-right outer
      [xOuter, yBotBase - scallopR, z], // P7 bottom-right outer
      [-xOuter, yBotBase - scallopL, z], // P8 bottom-left outer
    ];
    rings.push(ring);

    const inv2Outer = 1 / Math.max(1e-4, 2 * xOuter);
    const topUs: number[] = [];
    for (let k = 0; k <= 6; k++) {
      topUs.push(clamp01((ring[k]![0] + xOuter) * inv2Outer));
    }
    ringTopUs.push(topUs);

    // Smoothly ping-ponging longitudinal v every 4 segments (period = 8)
    const phase = s % 8;
    ringVs.push(phase <= 4 ? phase / 4 : (8 - phase) / 4);
  }

  const topPositions: number[] = [];
  const topUvs: number[] = [];
  const sidePositions: number[] = [];
  const sideUvs: number[] = [];

  const pushTri = (
    posArr: number[],
    uvArr: number[],
    a: Vec3Tuple,
    ua: number,
    va: number,
    b: Vec3Tuple,
    ub: number,
    vb: number,
    c: Vec3Tuple,
    uc: number,
    vc: number,
  ): void => {
    posArr.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    uvArr.push(ua, va, ub, vb, uc, vc);
  };

  const pushStripQuad = (
    posArr: number[],
    uvArr: number[],
    a0: Vec3Tuple,
    uA0: number,
    vA0: number,
    a1: Vec3Tuple,
    uA1: number,
    vA1: number,
    b1: Vec3Tuple,
    uB1: number,
    vB1: number,
    b0: Vec3Tuple,
    uB0: number,
    vB0: number,
  ): void => {
    // (a0, b0, b1) + (a0, b1, a1) produces outward CCW winding when z_b > z_a
    pushTri(posArr, uvArr, a0, uA0, vA0, b0, uB0, vB0, b1, uB1, vB1);
    pushTri(posArr, uvArr, a0, uA0, vA0, b1, uB1, vB1, a1, uA1, vA1);
  };

  const segCount = rings.length - 1;
  for (let i = 0; i < segCount; i++) {
    const rA = rings[i]!;
    const rB = rings[i + 1]!;
    const usA = ringTopUs[i]!;
    const usB = ringTopUs[i + 1]!;
    const vA = ringVs[i]!;
    const vB = ringVs[i + 1]!;

    // Group 0: Top riding surface (P0->P1 .. P5->P6) mapped to snowDeck
    for (let k = 0; k < 6; k++) {
      pushStripQuad(
        topPositions,
        topUvs,
        rA[k]!,
        usA[k]!,
        vA,
        rA[k + 1]!,
        usA[k + 1]!,
        vA,
        rB[k + 1]!,
        usB[k + 1]!,
        vB,
        rB[k]!,
        usB[k]!,
        vB,
      );
    }

    // Group 1: Right snow lip wall (P6->P7), bottom (P7->P8), left snow lip wall (P8->P0) -> snowCap
    pushStripQuad(sidePositions, sideUvs, rA[6]!, vA, 0.95, rA[7]!, vA, 0.08, rB[7]!, vB, 0.08, rB[6]!, vB, 0.95);
    pushStripQuad(sidePositions, sideUvs, rA[7]!, 1, 0.05, rA[8]!, 0, 0.05, rB[8]!, 0, 0.05, rB[7]!, 1, 0.05);
    pushStripQuad(sidePositions, sideUvs, rA[8]!, vA, 0.08, rA[0]!, vA, 0.95, rB[0]!, vB, 0.95, rB[8]!, vB, 0.08);
  }

  // Watertight end caps at outer apron tips (-Z and +Z) mapped to snowCap
  const ringCount = 9;
  const firstRing = rings[0]!;
  let minCy = 0;
  for (let k = 0; k < ringCount; k++) minCy += firstRing[k]![1];
  const minCenter: Vec3Tuple = [0, minCy / ringCount, firstRing[0]![2]];
  for (let k = 0; k < ringCount; k++) {
    const p0 = firstRing[k]!;
    const p1 = firstRing[(k + 1) % ringCount]!;
    // Outward normal -Z for clockwise-from-+Z ring
    pushTri(sidePositions, sideUvs, minCenter, 0.5, 0.5, p0, 0.25, 0.5, p1, 0.75, 0.5);
  }

  const lastRing = rings[rings.length - 1]!;
  let maxCy = 0;
  for (let k = 0; k < ringCount; k++) maxCy += lastRing[k]![1];
  const maxCenter: Vec3Tuple = [0, maxCy / ringCount, lastRing[0]![2]];
  for (let k = 0; k < ringCount; k++) {
    const p0 = lastRing[k]!;
    const p1 = lastRing[(k + 1) % ringCount]!;
    // Outward normal +Z for clockwise-from-+Z ring
    pushTri(sidePositions, sideUvs, maxCenter, 0.5, 0.5, p1, 0.75, 0.5, p0, 0.25, 0.5);
  }

  const group0Verts = topPositions.length / 3;
  const group1Verts = sidePositions.length / 3;
  const positions = new Float32Array((group0Verts + group1Verts) * 3);
  const uvs = new Float32Array((group0Verts + group1Verts) * 2);
  positions.set(topPositions, 0);
  positions.set(sidePositions, topPositions.length);
  uvs.set(topUvs, 0);
  uvs.set(sideUvs, topUvs.length);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  geo.addGroup(0, group0Verts, 0);
  geo.addGroup(group0Verts, group1Verts, 1);
  return geo;
}

/**
 * Shared snow-capped timber gable portal helper respecting `BRIDGE_PORTAL_CLEARANCE_SPECS`
 * so the inner portal opening (`|x| <= clearInnerHalfWidthM`) stays strictly `>= lintelUndersideY`.
 */
function pushSnowGablePortalParts(
  parts: TexturedGeometryPart<SnowBridgeTileName>[],
  hw: number,
  portalZ: number,
  style: 'suspension' | 'arch',
  dir: -1 | 1,
): void {
  const lintelBotY = BRIDGE_PORTAL_CLEARANCE_SPECS.lintelUndersideY; // 5.55
  const roofPeakY = BRIDGE_PORTAL_CLEARANCE_SPECS.roofPeakY; // 8.05
  const postX = hw - 0.14; // ±2.96 m
  const postW = style === 'arch' ? 0.54 : 0.48;
  const postDepth = style === 'arch' ? 0.54 : 0.48;
  const footY = -1.35; // buried deeply beneath snow rim so zero floating on steep pitches
  const beamH = 0.46;
  const beamCenterY = lintelBotY + beamH * 0.5;
  const postTopY = lintelBotY + beamH + 0.14;
  const postH = postTopY - footY;

  for (const side of [-1, 1] as const) {
    const px = side * postX;
    // Main vertical cedar post
    parts.push({
      geometry: new THREE.BoxGeometry(postW, postH, postDepth),
      tx: px,
      ty: 0.5 * (footY + postTopY),
      tz: portalZ,
      tile: 'timber',
    });

    // Tight stone plinth shoe hugging post base
    parts.push({
      geometry: new THREE.BoxGeometry(postW + 0.24, 1.45, postDepth + 0.24),
      tx: px,
      ty: -0.50,
      tz: portalZ,
      tile: 'stone',
      groupTiles: { 2: 'snowCap' },
    });
    parts.push({
      geometry: new THREE.BoxGeometry(postW + 0.30, 0.14, postDepth + 0.30),
      tx: px,
      ty: 0.24,
      tz: portalZ,
      tile: 'snowCap',
    });

    // Outward A-frame buttress strut seated solidly on a proud stone base pad
    const buttressBaseX = side * (postX + 1.05);
    const buttressTopX = px;
    parts.push({
      geometry: buildBoxBetween(
        [buttressBaseX, -0.95, portalZ],
        [buttressTopX, 3.45, portalZ],
        0.34,
        0.36,
      ),
      tile: 'timber',
    });
    parts.push({
      geometry: new THREE.BoxGeometry(0.68, 1.35, 0.68),
      tx: buttressBaseX,
      ty: -0.45,
      tz: portalZ,
      tile: 'stone',
      groupTiles: { 2: 'snowCap' },
    });
    parts.push({
      geometry: new THREE.BoxGeometry(0.74, 0.10, 0.74),
      tx: buttressBaseX,
      ty: 0.275,
      tz: portalZ,
      tile: 'snowCap',
    });

    if (style === 'suspension') {
      // Fore-aft leaning kick brace on entry/exit face seated in a visible frosted-granite base pad
      const braceZ = portalZ + dir * 1.15;
      parts.push({
        geometry: buildBoxBetween([px, -0.95, braceZ], [px, 2.85, portalZ], 0.30, 0.30),
        tile: 'timber',
      });
      parts.push({
        geometry: new THREE.BoxGeometry(0.66, 1.30, 0.66),
        tx: px,
        ty: -0.45,
        tz: braceZ,
        tile: 'stone',
        groupTiles: { 2: 'snowCap' },
      });
      parts.push({
        geometry: new THREE.BoxGeometry(0.72, 0.09, 0.72),
        tx: px,
        ty: 0.245,
        tz: braceZ,
        tile: 'snowCap',
      });

      // 45° corner knee brace staying strictly outside clearInnerHalfWidthM
      parts.push({
        geometry: buildBoxBetween(
          [side * (postX - 0.16), 4.82, portalZ],
          [side * 2.42, lintelBotY + 0.16, portalZ],
          0.24,
          0.28,
        ),
        tile: 'timber',
      });

      // Stacked coiled hemp rope wraps around upper tower neck where cables attach (anchorY = 5.45)
      for (const ry of [5.12, 5.30, 5.48, 5.66]) {
        parts.push({
          geometry: new THREE.CylinderGeometry(0.38, 0.38, 0.14, 10),
          tx: px,
          ty: ry,
          tz: portalZ,
          tile: 'rope',
        });
      }
    } else {
      // Decorative lower plinth collar box (Image 2 carved timber column)
      parts.push({
        geometry: new THREE.BoxGeometry(postW + 0.18, 1.35, postDepth + 0.18),
        tx: px,
        ty: 0.92,
        tz: portalZ,
        tile: 'timber',
        groupTiles: { 2: 'snowCap' },
      });
      parts.push({
        geometry: new THREE.BoxGeometry(postW + 0.24, 0.12, postDepth + 0.24),
        tx: px,
        ty: 1.62,
        tz: portalZ,
        tile: 'snowCap',
      });

      // Smooth 3-segment curved timber arch haunch bracket framing the rounded portal opening
      parts.push({
        geometry: buildBoxBetween(
          [side * (postX - 0.16), 3.78, portalZ],
          [side * 2.66, 4.55, portalZ],
          0.28,
          0.34,
        ),
        tile: 'timber',
      });
      parts.push({
        geometry: buildBoxBetween(
          [side * 2.66, 4.55, portalZ],
          [side * 2.46, 5.22, portalZ],
          0.26,
          0.34,
        ),
        tile: 'timber',
      });
      parts.push({
        geometry: buildBoxBetween(
          [side * 2.46, 5.22, portalZ],
          [side * 2.28, 5.74, portalZ],
          0.26,
          0.34,
        ),
        tile: 'timber',
      });
    }
  }

  // Horizontal overhead crossbeam (exact underside at lintelBotY = 5.55 m)
  const beamSpan = (postX + 0.85) * 2;
  parts.push({
    geometry: new THREE.BoxGeometry(beamSpan, beamH, style === 'arch' ? 0.56 : 0.48),
    ty: beamCenterY,
    tz: portalZ,
    tile: 'timber',
  });

  if (style === 'suspension') {
    // Upper collar crossbeam matching Image 1's iconic twin-beam tower head
    parts.push({
      geometry: new THREE.BoxGeometry(beamSpan * 0.78, 0.32, 0.42),
      ty: lintelBotY + beamH + 0.48,
      tz: portalZ,
      tile: 'timber',
    });
  } else {
    // Forged wrought-iron center tie plate with raised X-strap & bold rivets (Image 2)
    parts.push({
      geometry: new THREE.BoxGeometry(0.78, 0.56, 0.72),
      ty: beamCenterY + 0.06,
      tz: portalZ,
      tile: 'iron',
    });
  }

  // Central gable king-post + clean exposed carved finial block beneath snow ridge roll
  const gableBaseY = lintelBotY + beamH;
  const kingH = Math.max(0.5, roofPeakY - 0.52 - gableBaseY);
  parts.push({
    geometry: new THREE.BoxGeometry(0.40, kingH, 0.42),
    ty: gableBaseY + kingH * 0.5,
    tz: portalZ,
    tile: 'timber',
  });
  parts.push({
    geometry: new THREE.BoxGeometry(0.50, 0.46, 0.96),
    ty: roofPeakY - 0.36,
    tz: portalZ,
    tile: 'timber',
  });

  // Diagonal gable truss struts
  const trussSpread = style === 'arch' ? 1.55 : 1.15;
  for (const side of [-1, 1] as const) {
    parts.push({
      geometry: buildBoxBetween(
        [side * 0.14, gableBaseY + 0.05, portalZ],
        [side * trussSpread, gableBaseY + kingH * 0.58, portalZ],
        0.24,
        0.28,
      ),
      tile: 'timber',
    });
    if (style === 'arch') {
      // Outer fan-truss brace matching Image 2 radiating gable
      parts.push({
        geometry: buildBoxBetween(
          [side * 0.24, gableBaseY + 0.12, portalZ],
          [side * 2.45, gableBaseY + 0.68, portalZ],
          0.22,
          0.26,
        ),
        tile: 'timber',
      });
    }
  }

  // Pitched timber roof rafters with proud eaves + thick overhanging snowdrift pillows
  const eaveX = postX + 1.25;
  const eaveY = lintelBotY - 0.08;
  const peakPointY = roofPeakY - 0.20;
  for (const side of [-1, 1] as const) {
    const pPeak: Vec3Tuple = [0, peakPointY, portalZ];
    const pEave: Vec3Tuple = [side * eaveX, eaveY, portalZ];
    parts.push({
      geometry: buildBoxBetween(pPeak, pEave, 0.36, 1.16),
      tile: 'timber',
    });
    // Thicker plump overhanging snow pillow sitting snugly over the rafter
    const pSnowPeak: Vec3Tuple = [0, peakPointY + 0.28, portalZ];
    const pSnowEave: Vec3Tuple = [side * (eaveX + 0.18), eaveY + 0.26, portalZ];
    parts.push({
      geometry: buildBoxBetween(pSnowPeak, pSnowEave, 0.42, 1.32),
      tile: 'snowCap',
    });
  }
  // Smooth cylindrical snow ridge roll across the peak
  parts.push({
    geometry: new THREE.CylinderGeometry(0.30, 0.30, 1.34, 8),
    ty: roofPeakY + 0.02,
    tz: portalZ,
    rx: Math.PI * 0.5,
    tile: 'snowCap',
  });
}

/**
 * Design 1 (Image 1): Alpine Rope Suspension Bridge (`camberM = -1.35 m`).
 * Twin snow-capped timber gable portal towers, four anchor bollards with diagonal
 * guy-ropes, sweeping catenary suspension cables, X-laced diamond rope safety mesh,
 * and 28 sagging transverse snow-rimmed cedar planks.
 */
export function buildSuspensionBridgeGeometry(): THREE.BufferGeometry {
  const w = SNOW_BRIDGE_BASE_DIMS.width;
  const hw = w * 0.5;
  const l = SNOW_BRIDGE_BASE_DIMS.length;
  const hl = l * 0.5;
  const camberM = SNOW_BRIDGE_SUSPENSION_CAMBER_M;
  const portalZ = hl - BRIDGE_PORTAL_CLEARANCE_SPECS.portalZOffsetFromEndM; // ±15.2 m
  const evalDeckY = (z: number): number => {
    const u = Math.max(-1, Math.min(1, z / hl));
    return camberM * (1 - u * u);
  };
  const evalCableY = (z: number): number => {
    const u = Math.max(-1, Math.min(1, z / portalZ));
    const anchorY = 5.45;
    const midY = camberM + 1.30; // dips right to handrail height at mid-span (-0.05 m)
    return midY + (anchorY - midY) * u * u;
  };

  const parts: TexturedGeometryPart<SnowBridgeTileName>[] = [];

  // 1. Continuous watertight 3D snow blanket across exit apron, main span, and entry apron
  const snowThick = 0.15;
  parts.push({
    geometry: buildBridgeSnowBlanketGeometry({
      halfWidth: hw,
      halfLength: hl,
      apronLength: SNOW_BRIDGE_APRON_LENGTH_M,
      snowThick,
      outerOverhang: 0.04,
      outerTopRise: 0.05,
      peakInset: 0.22,
      shoulderRise: 0.11,
      flatInnerHalfW: 2.22,
      evalDeckY,
    }),
    tile: 'snowDeck',
    groupTiles: { 0: 'snowDeck', 1: 'snowCap' },
  });

  // 2. 28 individual transverse sagging wooden planks seated beneath the snow layer + dark stringers
  const plankCount = 28;
  const plankStep = l / plankCount;
  const plankThick = 0.28;
  const plankHalfThick = plankThick * 0.5;
  const plankCenterDrop = snowThick + plankHalfThick;
  for (let i = 0; i < plankCount; i++) {
    const z0 = -hl + i * plankStep;
    const z1 = z0 + plankStep;
    const zm = 0.5 * (z0 + z1);
    const y0 = evalDeckY(z0);
    const y1 = evalDeckY(z1);
    const ym = 0.5 * (y0 + y1);
    const segLen = Math.hypot(plankStep, y1 - y0) * 0.86;
    const rx = Math.atan2(y0 - y1, plankStep);
    parts.push({
      geometry: new THREE.BoxGeometry(w, plankThick, segLen),
      ty: ym - plankCenterDrop * Math.cos(rx),
      tz: zm - plankCenterDrop * Math.sin(rx),
      rx,
      tile: 'timber',
      groupTiles: { 2: 'suspensionDeck', 3: 'darkTimber' },
    });
  }

  const stringerSegs = 14;
  const strDz = l / stringerSegs;
  for (let i = 0; i < stringerSegs; i++) {
    const z0 = -hl + i * strDz;
    const z1 = z0 + strDz;
    const y0 = evalDeckY(z0) - 0.53;
    const y1 = evalDeckY(z1) - 0.53;
    for (const side of [-1, 1] as const) {
      parts.push({
        geometry: buildBoxBetween(
          [side * (hw - 0.42), y0, z0],
          [side * (hw - 0.42), y1, z1],
          0.32,
          0.36,
        ),
        tile: 'darkTimber',
      });
    }
  }

  // 3. Twin snow-capped timber gable portal towers + 4 anchor bollards + taut guy-ropes
  for (const dir of [-1, 1] as const) {
    const pz = dir * portalZ;
    pushSnowGablePortalParts(parts, hw, pz, 'suspension', dir);

    // Clean proud cedar threshold sill beam bridging portal line beneath continuous snow blanket (zero gap)
    parts.push({
      geometry: new THREE.BoxGeometry(w + 0.16, 0.24, 0.84),
      ty: -0.27,
      tz: dir * (hl - 0.46),
      tile: 'timber',
      groupTiles: { 2: 'timber', 3: 'darkTimber' },
    });

    // Concealed stone footing ledge under portal threshold buried beneath lowered planks & sill beam
    parts.push({
      geometry: new THREE.BoxGeometry(w + 1.2, 2.2, 1.9),
      ty: -1.65,
      tz: pz + dir * 0.55,
      tile: 'stone',
      groupTiles: { 2: 'snowCap' },
    });

    for (const side of [-1, 1] as const) {
      const bollardX = side * (hw + 0.78);
      const bollardZ = dir * (hl + 3.4);
      // Stubby anchor bollard buried deeply into the snow apron (-1.80 m)
      parts.push({
        geometry: new THREE.BoxGeometry(0.46, 2.7, 0.46),
        tx: bollardX,
        ty: -0.45,
        tz: bollardZ,
        tile: 'timber',
        groupTiles: { 2: 'snowCap' },
      });
      // Soft 2-tier rounded snow pillow cap
      parts.push({
        geometry: new THREE.BoxGeometry(0.56, 0.16, 0.56),
        tx: bollardX,
        ty: 0.94,
        tz: bollardZ,
        tile: 'snowCap',
      });
      parts.push({
        geometry: new THREE.BoxGeometry(0.42, 0.12, 0.42),
        tx: bollardX,
        ty: 1.06,
        tz: bollardZ,
        tile: 'snowCap',
      });
      // Coiled rope wraps around bollard waist
      for (const ry of [0.36, 0.50, 0.64]) {
        parts.push({
          geometry: new THREE.CylinderGeometry(0.32, 0.32, 0.11, 10),
          tx: bollardX,
          ty: ry,
          tz: bollardZ,
          tile: 'rope',
        });
      }
      // Taut diagonal hemp guy-rope up to the tower neck rope coils (anchorY = 5.45)
      parts.push({
        geometry: buildCylindricalSegment(
          [bollardX, 0.52, bollardZ],
          [side * (hw - 0.14), 5.45, pz],
          0.085,
          6,
        ),
        tile: 'rope',
      });
    }
  }

  // 4. Sweeping catenary main cables, handrails, deck-edge ropes, hangers & X-laced diamond mesh
  const ropeXOff = hw - 0.14;
  const cableSegs = 16;
  const zSpanEnd = portalZ - 0.24;
  const cDz = (zSpanEnd * 2) / cableSegs;
  for (const side of [-1, 1] as const) {
    const rx = side * ropeXOff;
    for (let i = 0; i < cableSegs; i++) {
      const z0 = -zSpanEnd + i * cDz;
      const z1 = z0 + cDz;
      const cy0 = evalCableY(z0);
      const cy1 = evalCableY(z1);
      const dy0 = evalDeckY(z0);
      const dy1 = evalDeckY(z1);

      // Upper catenary main cable
      parts.push({
        geometry: buildCylindricalSegment([rx, cy0, z0], [rx, cy1, z1], 0.09, 6),
        tile: 'rope',
      });
      // Light snow crust perched along the flatter mid-span section of main cable
      if (i >= 3 && i <= cableSegs - 4) {
        parts.push({
          geometry: buildCylindricalSegment([rx, cy0 + 0.08, z0], [rx, cy1 + 0.08, z1], 0.055, 5),
          tile: 'snowCap',
        });
      }
      // Handrail rope following deck sag
      parts.push({
        geometry: buildCylindricalSegment([rx, dy0 + 1.08, z0], [rx, dy1 + 1.08, z1], 0.058, 6),
        tile: 'rope',
      });
      // Deck-edge lower rope (clears the pillowed snowbank shoulder cleanly)
      parts.push({
        geometry: buildCylindricalSegment([rx, dy0 + 0.17, z0], [rx, dy1 + 0.17, z1], 0.048, 5),
        tile: 'rope',
      });
    }

    // Vertical suspender hangers from main cable to handrail & deck
    const hangerCount = 13;
    for (let h = 1; h < hangerCount; h++) {
      const hz = -zSpanEnd + (zSpanEnd * 2 * h) / hangerCount;
      const topY = evalCableY(hz);
      const botY = evalDeckY(hz) + 0.17;
      if (topY > botY + 0.35) {
        parts.push({
          geometry: buildCylindricalSegment([rx, topY, hz], [rx, botY, hz], 0.042, 5),
          tile: 'rope',
        });
      }
    }

    // Continuous X-laced diamond rope safety mesh between deck-edge rope and handrail rope
    const xBays = 18;
    const xDz = (zSpanEnd * 2) / xBays;
    for (let b = 0; b < xBays; b++) {
      const z0 = -zSpanEnd + b * xDz;
      const z1 = z0 + xDz;
      const y0Lo = evalDeckY(z0) + 0.17;
      const y1Lo = evalDeckY(z1) + 0.17;
      const y0Hi = evalDeckY(z0) + 1.08;
      const y1Hi = evalDeckY(z1) + 1.08;
      parts.push({
        geometry: buildCylindricalSegment([rx, y0Lo, z0], [rx, y1Hi, z1], 0.034, 5),
        tile: 'rope',
      });
      parts.push({
        geometry: buildCylindricalSegment([rx, y0Hi, z0], [rx, y1Lo, z1], 0.034, 5),
        tile: 'rope',
      });
    }
  }

  return buildMergedTexturedGeometry(
    parts,
    SNOW_BRIDGE_ATLAS_TILES,
    'SuspensionBridgeBodyGeo',
    true,
  );
}

/**
 * Subdivides a quad into `(uSegs × vSegs)` tiles, each mapping `[0, 1] × [0, 1]` UV
 * into the atlas tile so large masonry pier walls display properly proportioned granite
 * courses without texture stretching or cross-tile atlas bleed.
 */
function pushTiledOutwardQuadUv(
  positions: number[],
  uvs: number[],
  p00: Vec3Tuple,
  p10: Vec3Tuple,
  p11: Vec3Tuple,
  p01: Vec3Tuple,
  uSegs: number,
  vSegs: number,
  centroid: Vec3Tuple,
): void {
  const bilerp = (u: number, v: number): Vec3Tuple => {
    const iu = 1 - u;
    const iv = 1 - v;
    return [
      iu * iv * p00[0] + u * iv * p10[0] + u * v * p11[0] + iu * v * p01[0],
      iu * iv * p00[1] + u * iv * p10[1] + u * v * p11[1] + iu * v * p01[1],
      iu * iv * p00[2] + u * iv * p10[2] + u * v * p11[2] + iu * v * p01[2],
    ];
  };
  for (let iv = 0; iv < vSegs; iv++) {
    const v0 = iv / vSegs;
    const v1 = (iv + 1) / vSegs;
    for (let iu = 0; iu < uSegs; iu++) {
      const u0 = iu / uSegs;
      const u1 = (iu + 1) / uSegs;
      pushOutwardQuadUv(
        positions,
        uvs,
        bilerp(u0, v0),
        [0, 0],
        bilerp(u1, v0),
        [1, 0],
        bilerp(u1, v1),
        [1, 1],
        bilerp(u0, v1),
        [0, 1],
        centroid,
      );
    }
  }
}

/**
 * Builds a battered frosted-granite abutment prism spanning `[-width/2, +width/2]` in X,
 * `[botY, topY]` in Y, and sloping from `[zFrontTop, zBackTop]` at `topY` to
 * `[zFrontBot, zBackBot]` at `botY`.
 * Battering the downhill gorge-facing wall outward tracks pitched terrain slopes (`-14°..-32°`)
 * so the pier base seats deeply into the cliff with zero overhanging stone corners.
 */
function buildBatteredGranitePierGeometry(
  width: number,
  topY: number,
  botY: number,
  zFrontTop: number,
  zFrontBot: number,
  zBackTop: number,
  zBackBot: number,
): THREE.BufferGeometry {
  const hw = width * 0.5;
  const zMin = Math.min(zFrontTop, zFrontBot, zBackTop, zBackBot);
  const zMax = Math.max(zFrontTop, zFrontBot, zBackTop, zBackBot);
  const centroid: Vec3Tuple = [0, 0.5 * (topY + botY), 0.5 * (zMin + zMax)];
  const positions: number[] = [];
  const uvs: number[] = [];

  const lft: Vec3Tuple = [-hw, topY, zFrontTop];
  const rft: Vec3Tuple = [hw, topY, zFrontTop];
  const lbt: Vec3Tuple = [-hw, topY, zBackTop];
  const rbt: Vec3Tuple = [hw, topY, zBackTop];
  const lfb: Vec3Tuple = [-hw, botY, zFrontBot];
  const rfb: Vec3Tuple = [hw, botY, zFrontBot];
  const lbb: Vec3Tuple = [-hw, botY, zBackBot];
  const rbb: Vec3Tuple = [hw, botY, zBackBot];

  const heightM = Math.max(0.5, Math.abs(topY - botY));
  const depthM = Math.max(0.5, 0.5 * (Math.abs(zBackTop - zFrontTop) + Math.abs(zBackBot - zFrontBot)));
  const xTiles = Math.max(1, Math.round(width / 2.6));
  const yTiles = Math.max(1, Math.round(heightM / 2.6));
  const zTiles = Math.max(1, Math.round(depthM / 2.6));

  pushTiledOutwardQuadUv(positions, uvs, lft, rft, rbt, lbt, xTiles, zTiles, centroid);
  pushTiledOutwardQuadUv(positions, uvs, lfb, rfb, rbb, lbb, xTiles, zTiles, centroid);
  pushTiledOutwardQuadUv(positions, uvs, lfb, rfb, rft, lft, xTiles, yTiles, centroid);
  pushTiledOutwardQuadUv(positions, uvs, rbb, lbb, lbt, rbt, xTiles, yTiles, centroid);
  pushTiledOutwardQuadUv(positions, uvs, lbb, lfb, lft, lbt, zTiles, yTiles, centroid);
  pushTiledOutwardQuadUv(positions, uvs, rfb, rbb, rbt, rft, zTiles, yTiles, centroid);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Design 2 (Image 2): Alpine Timber Arch Bridge (`camberM = +1.15 m`).
 * Twin snow-capped timber arch-portal gateways with wrought-iron tie plates,
 * smooth camelback snow-dusted plank deck, deep curved timber arch ribs,
 * diagonal X-braced spandrel trusses, and double-rail curved snow-capped guardrails.
 */
export function buildTimberArchBridgeGeometry(): THREE.BufferGeometry {
  const w = SNOW_BRIDGE_BASE_DIMS.width;
  const hw = w * 0.5;
  const l = SNOW_BRIDGE_BASE_DIMS.length;
  const hl = l * 0.5;
  const camberM = SNOW_BRIDGE_ARCH_CAMBER_M;
  const portalZ = hl - BRIDGE_PORTAL_CLEARANCE_SPECS.portalZOffsetFromEndM; // ±15.2 m

  const evalDeckY = (z: number): number => {
    const u = Math.max(-1, Math.min(1, z / hl));
    return camberM * (1 - u * u);
  };
  const evalLowerArchY = (z: number): number => {
    const u = z / portalZ;
    return 0.52 - 4.10 * u * u;
  };

  const parts: TexturedGeometryPart<SnowBridgeTileName>[] = [];

  // 1. Continuous watertight 3D snow blanket across exit apron, main span, and entry apron
  const snowThick = 0.14;
  parts.push({
    geometry: buildBridgeSnowBlanketGeometry({
      halfWidth: hw,
      halfLength: hl,
      apronLength: SNOW_BRIDGE_APRON_LENGTH_M,
      snowThick,
      outerOverhang: 0.03,
      outerTopRise: 0.025,
      peakInset: 0.26,
      shoulderRise: 0.105,
      flatInnerHalfW: 2.25,
      evalDeckY,
    }),
    tile: 'snowDeck',
    groupTiles: { 0: 'snowDeck', 1: 'snowCap' },
  });

  // 2. Smooth 16-segment curved timber deck slab seated beneath snow layer + side stringers + cross-joists
  const deckSegs = 16;
  const dDz = l / deckSegs;
  const deckThick = 0.34;
  const deckHalfT = deckThick * 0.5;
  const deckCenterDrop = snowThick + deckHalfT;
  for (let i = 0; i < deckSegs; i++) {
    const z0 = -hl + i * dDz;
    const z1 = z0 + dDz;
    const zm = 0.5 * (z0 + z1);
    const y0 = evalDeckY(z0);
    const y1 = evalDeckY(z1);
    const ym = 0.5 * (y0 + y1);
    const segLen = Math.hypot(dDz, y1 - y0) + 0.08;
    const rx = Math.atan2(y0 - y1, dDz);
    const cosRx = Math.cos(rx);
    const sinRx = Math.sin(rx);

    parts.push({
      geometry: new THREE.BoxGeometry(w, deckThick, segLen),
      ty: ym - deckCenterDrop * cosRx,
      tz: zm - deckCenterDrop * sinRx,
      rx,
      tile: 'timber',
      groupTiles: { 2: 'timber', 3: 'darkTimber' },
    });

    for (const side of [-1, 1] as const) {
      parts.push({
        geometry: new THREE.BoxGeometry(0.42, 0.46, segLen),
        tx: side * (hw - 0.21),
        ty: ym - 0.37 * cosRx,
        tz: zm - 0.37 * sinRx,
        rx,
        tile: 'timber',
      });
    }
  }

  // Exposed dark timber cross-joist beam ends beneath deck
  for (let z = -hl + 2.0; z <= hl - 2.0; z += 4.0) {
    parts.push({
      geometry: new THREE.BoxGeometry(w + 0.65, 0.24, 0.26),
      ty: evalDeckY(z) - 0.46,
      tz: z,
      tile: 'darkTimber',
    });
  }

  // 3. Sweeping outer curved timber arch ribs + twin inner dark ribs terminating strictly inside the granite piers
  const archSpanHalf = 15.8;
  const archSegs = 20;
  const aDz = (archSpanHalf * 2) / archSegs;
  for (let i = 0; i < archSegs; i++) {
    const z0 = -archSpanHalf + i * aDz;
    const z1 = z0 + aDz;
    const ay0 = evalLowerArchY(z0);
    const ay1 = evalLowerArchY(z1);

    for (const side of [-1, 1] as const) {
      parts.push({
        geometry: buildBoxBetween(
          [side * (hw - 0.24), ay0, z0],
          [side * (hw - 0.24), ay1, z1],
          0.48,
          0.62,
        ),
        tile: 'timber',
      });
      parts.push({
        geometry: buildBoxBetween(
          [side * 1.15, ay0, z0],
          [side * 1.15, ay1, z1],
          0.34,
          0.46,
        ),
        tile: 'darkTimber',
      });
    }
  }
  for (const bz of [-10.8, -7.2, -3.6, 0, 3.6, 7.2, 10.8]) {
    parts.push({
      geometry: new THREE.BoxGeometry(w - 0.6, 0.26, 0.28),
      ty: evalLowerArchY(bz),
      tz: bz,
      tile: 'darkTimber',
    });
  }

  // 4. Crisp diagonal X-braced timber spandrel trusses cleanly anchored inside ±portalZ
  const trussNodes: number[] = [-14.2, -10.8, -7.4, -3.8, 0, 3.8, 7.4, 10.8, 14.2];
  for (const side of [-1, 1] as const) {
    const tx = side * (hw - 0.26);
    for (let i = 0; i < trussNodes.length; i++) {
      const nz = trussNodes[i]!;
      const topY = evalDeckY(nz) - 0.38;
      const botY = evalLowerArchY(nz) + 0.12;
      if (topY > botY + 0.32) {
        parts.push({
          geometry: buildBoxBetween([tx, botY, nz], [tx, topY, nz], 0.26, 0.28),
          tile: 'timber',
        });
      }
      if (i < trussNodes.length - 1) {
        const nz1 = trussNodes[i + 1]!;
        const topY1 = evalDeckY(nz1) - 0.38;
        const botY1 = evalLowerArchY(nz1) + 0.12;
        if (topY - botY > 0.38 || topY1 - botY1 > 0.38) {
          parts.push({
            geometry: buildBoxBetween([tx, botY, nz], [tx, topY1, nz1], 0.20, 0.22),
            tile: 'timber',
          });
          parts.push({
            geometry: buildBoxBetween([tx, topY, nz], [tx, botY1, nz1], 0.20, 0.22),
            tile: 'timber',
          });
        }
      }
    }
  }

  // 5. Curved open double-rail guardrails terminating flush into portal posts + 3D curb snow fillets
  const railXOff = hw - 0.12;
  const railSpanHalf = portalZ - 0.26;
  const rDz = (railSpanHalf * 2) / deckSegs;
  for (const side of [-1, 1] as const) {
    const rx = side * railXOff;
    for (let i = 0; i < deckSegs; i++) {
      const z0 = -railSpanHalf + i * rDz;
      const z1 = z0 + rDz;
      const y0 = evalDeckY(z0);
      const y1 = evalDeckY(z1);

      // Curb rail (bottom at y0 + 0.04 clears outer snow blanket lip at y0 + 0.025)
      parts.push({
        geometry: buildBoxBetween([rx, y0 + 0.15, z0], [rx, y1 + 0.15, z1], 0.24, 0.22),
        tile: 'timber',
      });
      // Mid horizontal rail
      parts.push({
        geometry: buildBoxBetween([rx, y0 + 0.48, z0], [rx, y1 + 0.48, z1], 0.14, 0.14),
        tile: 'timber',
      });
      // Top handrail + snow crust ribbon
      parts.push({
        geometry: buildBoxBetween([rx, y0 + 0.96, z0], [rx, y1 + 0.96, z1], 0.18, 0.14),
        tile: 'timber',
      });
      parts.push({
        geometry: buildBoxBetween([rx, y0 + 1.07, z0], [rx, y1 + 1.07, z1], 0.20, 0.08),
        tile: 'snowCap',
      });
    }

    // Sturdy balusters every ~2.25 m with white snow caps
    const postCount = 14;
    for (let p = 1; p < postCount; p++) {
      const pz = -hl + (l * p) / postCount;
      if (Math.abs(pz) > railSpanHalf - 0.5) continue;
      const py = evalDeckY(pz);
      parts.push({
        geometry: new THREE.BoxGeometry(0.24, 1.02, 0.24),
        tx: rx,
        ty: py + 0.51,
        tz: pz,
        tile: 'timber',
      });
      parts.push({
        geometry: new THREE.BoxGeometry(0.32, 0.11, 0.32),
        tx: rx,
        ty: py + 1.06,
        tz: pz,
        tile: 'snowCap',
      });
    }
  }

  // 6. Twin carved snow-capped timber arch-portal gateways + substantial battered frosted-granite abutment piers
  //    Seat all 4 curved arch ribs & outer X-truss bays strictly inside the masonry on pitched bridges (-14°..-32°).
  const pierW = w + 1.15;
  for (const dir of [-1, 1] as const) {
    const pz = dir * portalZ;
    pushSnowGablePortalParts(parts, hw, pz, 'arch', dir);

    // Upper abutment wall directly beneath lowered timber deck & portal plinth (|z| in [13.9, 16.3], top flush at -0.48)
    parts.push({
      geometry: buildBatteredGranitePierGeometry(
        pierW,
        -0.48,
        -2.25,
        dir * 13.9,
        dir * 13.9,
        dir * 16.3,
        dir * 16.6,
      ),
      tile: 'stone',
    });

    // Proud springer corbel & battered main masonry pier catching all 4 arch ribs
    // and plunging deeply (-14.5 m) into both gorge walls; downhill (-1) face starts slightly
    // recessed at -12.4 and batters backward to -18.6 to track steep pitched terrain (-14°..-32°).
    const frontTopZ = dir === -1 ? -12.4 : 11.8;
    const frontBotZ = dir === -1 ? -18.6 : 13.0;
    const backBotZ = dir === -1 ? -24.0 : 22.5;
    parts.push({
      geometry: buildBatteredGranitePierGeometry(
        pierW + 0.20,
        -1.78,
        -14.5,
        frontTopZ,
        frontBotZ,
        dir * 21.8,
        backBotZ,
      ),
      tile: 'stone',
    });

    // Crisp stone coping cap ledge crowning the proud springer corbel shelf
    const capFrontZ = Math.abs(frontTopZ) - 0.14;
    const capBackZ = 14.05;
    parts.push({
      geometry: new THREE.BoxGeometry(pierW + 0.34, 0.24, capBackZ - capFrontZ),
      ty: -1.78,
      tz: dir * 0.5 * (capFrontZ + capBackZ),
      tile: 'stone',
      groupTiles: { 2: 'snowCap' },
    });
  }

  return buildMergedTexturedGeometry(
    parts,
    SNOW_BRIDGE_ATLAS_TILES,
    'TimberArchBridgeBodyGeo',
    true,
  );
}

/** Backwards-compatible alias pointing to the Timber Arch Bridge geometry. */
export const buildSnowBridgeGeometry = buildTimberArchBridgeGeometry;

/**
 * Builds, paints, and caches the shared 1024×512 CanvasTexture atlas, toon material,
 * and both procedural crevasse bridge geometries under `GraphicsUtils`.
 */
export function createSnowBridgeAssets(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
): SnowBridgeAssets {
  const suspensionBodyGeo = buildSuspensionBridgeGeometry();
  const archBodyGeo = buildTimberArchBridgeGeometry();
  gfx.markAsCache(suspensionBodyGeo, suspensionBodyGeo.name);
  gfx.markAsCache(archBodyGeo, archBodyGeo.name);

  const atlasTexture = createProceduralCanvasTexture(
    gfx,
    SNOW_BRIDGE_ATLAS_WIDTH,
    SNOW_BRIDGE_ATLAS_HEIGHT,
    drawSnowBridgeAtlas,
    'SnowBridgeAtlasTex',
    [130, 140, 152, 255],
  );
  const toonMaterial = createSnowBridgeToonMaterial(
    gfx,
    atlasTexture,
    materials.gradientMap,
    materials.sharedUniforms,
    'SnowBridgeToonMaterial',
  );

  return {
    atlasTexture,
    toonMaterial,
    suspensionBodyGeo,
    archBodyGeo,
    bodyGeo: archBodyGeo,
  };
}
