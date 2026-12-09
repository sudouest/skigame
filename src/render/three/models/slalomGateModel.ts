import * as THREE from 'three';
import type { GraphicsUtils } from '../graphicsUtils';
import { createTexturedToonMaterial, type SharedToonMaterials } from '../toonMaterials';
import {
  buildMergedTexturedGeometry,
  buildTaperedPostGeometry,
  createProceduralCanvasTexture,
  drawFolkStar,
  makeAtlasTile,
  type AtlasTileRect,
  type TexturedGeometryPart,
} from './proceduralModelUtils';

export const SLALOM_GATE_ATLAS_SIZE = 512;
export const SLALOM_POLE_BASE_Y = -1.1;
export const SLALOM_POLE_TOP_Y = 2.95;

export type SlalomGateTileName = 'woodPost' | 'snowCuff' | 'redFlag' | 'blueFlag';
export type SlalomGateAtlasTile = AtlasTileRect;

export const SLALOM_GATE_ATLAS_TILES: Readonly<Record<SlalomGateTileName, SlalomGateAtlasTile>> = {
  woodPost: makeAtlasTile(0, 0, 256, 256, SLALOM_GATE_ATLAS_SIZE, 4),
  snowCuff: makeAtlasTile(256, 0, 256, 256, SLALOM_GATE_ATLAS_SIZE, 4),
  redFlag: makeAtlasTile(0, 256, 256, 256, SLALOM_GATE_ATLAS_SIZE, 4),
  blueFlag: makeAtlasTile(256, 256, 256, 256, SLALOM_GATE_ATLAS_SIZE, 4),
};

function paintTile(
  ctx: CanvasRenderingContext2D,
  t: AtlasTileRect,
  paint: (tile: AtlasTileRect) => void,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(t.px, t.py, t.pw, t.ph);
  ctx.clip();
  paint(t);
  ctx.restore();
}

function paintFlagTile(
  ctx: CanvasRenderingContext2D,
  t: AtlasTileRect,
  topHex: string,
  midHex: string,
  bottomHex: string,
  trimHex: string,
): void {
  paintTile(ctx, t, (tile) => {
    const grad = ctx.createLinearGradient(tile.px, tile.py, tile.px + tile.pw, tile.py + tile.ph);
    grad.addColorStop(0, topHex);
    grad.addColorStop(0.55, midHex);
    grad.addColorStop(1, bottomHex);
    ctx.fillStyle = grad;
    ctx.fillRect(tile.px, tile.py, tile.pw, tile.ph);

    // Cream & gold folk border trim
    ctx.strokeStyle = trimHex;
    ctx.lineWidth = 10;
    ctx.strokeRect(tile.px + 10, tile.py + 10, tile.pw - 20, tile.ph - 20);

    // Warm cream inner diamond & folk star emblem
    const cx = tile.px + tile.pw * 0.42;
    const cy = tile.py + tile.ph * 0.5;
    drawFolkStar(ctx, cx, cy, 42, 22, '#f7eedb');

    ctx.fillStyle = trimHex;
    ctx.beginPath();
    ctx.arc(tile.px + tile.pw * 0.78, cy, 12, 0, Math.PI * 2);
    ctx.fill();
  });
}

/**
 * Paints the shared 512x512 procedural storybook slalom gate atlas (carved wood,
 * snow cuff, folk crimson pennant, and alpine blue pennant).
 */
export function drawSlalomGateAtlas(ctx: CanvasRenderingContext2D): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  paintTile(ctx, SLALOM_GATE_ATLAS_TILES.woodPost, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py);
    grad.addColorStop(0, '#5e3b22');
    grad.addColorStop(0.35, '#8a5d3b');
    grad.addColorStop(0.65, '#784e2f');
    grad.addColorStop(1, '#52321b');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    ctx.strokeStyle = 'rgba(54, 30, 14, 0.45)';
    ctx.lineWidth = 5;
    for (let i = 0; i < 6; i++) {
      const gx = t.px + 22 + i * 38;
      ctx.beginPath();
      ctx.moveTo(gx, t.py);
      ctx.lineTo(gx + (i % 2 === 0 ? 8 : -8), t.py + t.ph);
      ctx.stroke();
    }

    // Carved gold/cream decorative band near pole top
    ctx.fillStyle = '#e5be6b';
    ctx.fillRect(t.px, t.py + 28, t.pw, 16);
  });

  paintTile(ctx, SLALOM_GATE_ATLAS_TILES.snowCuff, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.65, '#eef6ff');
    grad.addColorStop(1, '#c9ddf2');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
  });

  paintFlagTile(
    ctx,
    SLALOM_GATE_ATLAS_TILES.redFlag,
    '#cf4934',
    '#b53324',
    '#871f17',
    '#e8bd63',
  );

  paintFlagTile(
    ctx,
    SLALOM_GATE_ATLAS_TILES.blueFlag,
    '#3f82a8',
    '#2a6287',
    '#1c4461',
    '#e8bd63',
  );

  ctx.restore();
}

/**
 * Builds a watertight, outward-wound tapered pennant prism extending along +X from 0 to `lengthM`.
 */
export function buildSlalomPennantGeometry(
  lengthM = 1.05,
  rootHeightM = 0.66,
  tipHeightM = 0.2,
  thicknessM = 0.055,
): THREE.BufferGeometry {
  const halfT = thicknessM * 0.5;
  const rY = rootHeightM * 0.5;
  const tY = tipHeightM * 0.5;

  const blF: readonly [number, number, number] = [0, -rY, halfT];
  const brF: readonly [number, number, number] = [lengthM, -tY, halfT];
  const trF: readonly [number, number, number] = [lengthM, tY, halfT];
  const tlF: readonly [number, number, number] = [0, rY, halfT];

  const blB: readonly [number, number, number] = [0, -rY, -halfT];
  const brB: readonly [number, number, number] = [lengthM, -tY, -halfT];
  const trB: readonly [number, number, number] = [lengthM, tY, -halfT];
  const tlB: readonly [number, number, number] = [0, rY, -halfT];

  const positions: number[] = [];
  const uvs: number[] = [];

  const pushTri = (
    a: readonly [number, number, number],
    ua: readonly [number, number],
    b: readonly [number, number, number],
    ub: readonly [number, number],
    c: readonly [number, number, number],
    uc: readonly [number, number],
  ): void => {
    positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    uvs.push(ua[0], ua[1], ub[0], ub[1], uc[0], uc[1]);
  };

  const pushQuad = (
    a: readonly [number, number, number],
    ua: readonly [number, number],
    b: readonly [number, number, number],
    ub: readonly [number, number],
    c: readonly [number, number, number],
    uc: readonly [number, number],
    d: readonly [number, number, number],
    ud: readonly [number, number],
  ): void => {
    pushTri(a, ua, b, ub, c, uc);
    pushTri(a, ua, c, uc, d, ud);
  };

  // Front (+Z) & Back (-Z) faces map cleanly onto full [0, 1] flag tile
  pushQuad(blF, [0, 0], brF, [1, 0], trF, [1, 1], tlF, [0, 1]);
  pushQuad(brB, [1, 0], blB, [0, 0], tlB, [0, 1], trB, [1, 1]);
  // Edges
  pushQuad(tlF, [0, 1], trF, [1, 1], trB, [1, 0.9], tlB, [0, 0.9]);
  pushQuad(blB, [0, 0.1], brB, [1, 0.1], brF, [1, 0], blF, [0, 0]);
  pushQuad(blB, [0, 0], blF, [0.1, 0], tlF, [0.1, 1], tlB, [0, 1]);
  pushQuad(brF, [0.9, 0], brB, [1, 0], trB, [1, 1], trF, [0.9, 1]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

export function buildSlalomPoleGeometry(
  flagTile: 'redFlag' | 'blueFlag',
  label: string,
): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<SlalomGateTileName>[] = [
    // Carved vertical timber pole extending into the snow
    {
      geometry: buildTaperedPostGeometry(0.18, 0.18, 0.14, 0.14, SLALOM_POLE_BASE_Y, SLALOM_POLE_TOP_Y),
      tile: 'woodPost',
    },
    // Rounded timber cap finial
    {
      geometry: new THREE.CylinderGeometry(0.095, 0.11, 0.16, 8),
      tile: 'woodPost',
      ty: SLALOM_POLE_TOP_Y + 0.07,
    },
    // Snow mound collar at y = 0
    {
      geometry: new THREE.CylinderGeometry(0.14, 0.28, 0.24, 8),
      tile: 'snowCuff',
      ty: 0.08,
    },
    // Horizontal carved crossbar arm holding the pennant
    {
      geometry: new THREE.BoxGeometry(1.12, 0.065, 0.075),
      tile: 'woodPost',
      tx: 0.56,
      ty: 2.74,
    },
    // Tapered folk pennant hanging inward (+X toward gate center)
    {
      geometry: buildSlalomPennantGeometry(1.06, 0.68, 0.22, 0.055),
      tile: flagTile,
      tx: 0.07,
      ty: 2.36,
    },
  ];
  return buildMergedTexturedGeometry(parts, SLALOM_GATE_ATLAS_TILES, label, true);
}

export interface SlalomGateAssets {
  readonly atlasTexture: THREE.Texture;
  readonly toonMaterial: THREE.MeshToonMaterial;
  readonly redPoleGeo: THREE.BufferGeometry;
  readonly bluePoleGeo: THREE.BufferGeometry;
}

/**
 * Builds and caches shared storybook slalom gate pole geometries, canvas atlas, and toon material.
 */
export function createSlalomGateAssets(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
): SlalomGateAssets {
  const atlasTexture = createProceduralCanvasTexture(
    gfx,
    SLALOM_GATE_ATLAS_SIZE,
    SLALOM_GATE_ATLAS_SIZE,
    drawSlalomGateAtlas,
    'SlalomGateAtlasTex',
    [138, 93, 59, 255],
  );
  const toonMaterial = createTexturedToonMaterial(
    gfx,
    atlasTexture,
    materials.gradientMap,
    materials.sharedUniforms,
    'SlalomGateToonMaterial',
  );
  const redPoleGeo = buildSlalomPoleGeometry('redFlag', 'SlalomPole_red_Geo');
  const bluePoleGeo = buildSlalomPoleGeometry('blueFlag', 'SlalomPole_blue_Geo');
  gfx.markAsCache(redPoleGeo, redPoleGeo.name);
  gfx.markAsCache(bluePoleGeo, bluePoleGeo.name);

  return {
    atlasTexture,
    toonMaterial,
    redPoleGeo,
    bluePoleGeo,
  };
}
