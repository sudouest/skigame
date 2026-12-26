import * as THREE from 'three';
import {
  SNOW_BRIDGE_ARCH_DROP_M,
  SNOW_BRIDGE_LENGTH_M,
  SNOW_BRIDGE_WIDTH_M,
} from '../../../content/hazards';
import {
  SNOW_BRIDGE_APRON_DROP_M,
  SNOW_BRIDGE_APRON_FLARE_M,
  SNOW_BRIDGE_APRON_LENGTH_M,
  SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
} from '../../../sim/contracts';
import type { GraphicsUtils } from '../graphicsUtils';
import { createTexturedToonMaterial, type SharedToonMaterials } from '../toonMaterials';
import { buildLoftedSnowProfileGeometry } from './gateModelPrimitives';
import {
  type AtlasTileRect,
  buildMergedTexturedGeometry,
  createProceduralCanvasTexture,
  makeAtlasTile,
  paintAtlasTile,
  pushOutwardQuadUv,
  type TexturedGeometryPart,
  type Vec3Tuple,
} from './proceduralModelUtils';

export const SNOW_BRIDGE_ATLAS_SIZE = 512;

export const SNOW_BRIDGE_BASE_DIMS = {
  width: SNOW_BRIDGE_WIDTH_M,
  height: SNOW_BRIDGE_ARCH_DROP_M,
  length: SNOW_BRIDGE_LENGTH_M,
} as const;

/** Lateral half-extent (m) of the frosted-granite gorge-wall abutment wing skirts. */
export const SNOW_BRIDGE_WING_SKIRT_HALF_WIDTH_M = 4.8;
/** Vertical downward drop (m) of the frosted-granite gorge-wall wing skirts from the abutment lip. */
export const SNOW_BRIDGE_WING_SKIRT_DROP_M = 5.5;
/** Longitudinal length (m) of each sculpted snow-drift abutment transition mound. */
export const SNOW_BRIDGE_ABUTMENT_MOUND_LENGTH_M = 3.5;
export {
  SNOW_BRIDGE_APRON_DROP_M,
  SNOW_BRIDGE_APRON_FLARE_M,
  SNOW_BRIDGE_APRON_LENGTH_M,
  SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
};

export type SnowBridgeTileName = 'snowDeck' | 'timber' | 'stone' | 'underside';

export const SNOW_BRIDGE_ATLAS_TILES: Readonly<Record<SnowBridgeTileName, AtlasTileRect>> = {
  snowDeck: makeAtlasTile(0, 0, 256, 256, SNOW_BRIDGE_ATLAS_SIZE, 4),
  timber: makeAtlasTile(256, 0, 256, 256, SNOW_BRIDGE_ATLAS_SIZE, 4),
  stone: makeAtlasTile(0, 256, 256, 256, SNOW_BRIDGE_ATLAS_SIZE, 4),
  underside: makeAtlasTile(256, 256, 256, 256, SNOW_BRIDGE_ATLAS_SIZE, 4),
};

export interface SnowBridgeAssets {
  readonly atlasTexture: THREE.Texture;
  readonly toonMaterial: THREE.MeshToonMaterial;
  readonly bodyGeo: THREE.BufferGeometry;
}

/**
 * Paints coursed frosted-granite masonry blocks dusted with snow along mortar ledges,
 * clipped strictly to `tile`. Shared by `snowBridgeModel` and `snowShedModel`.
 */
export function drawFrostedGraniteMasonryTile(
  ctx: CanvasRenderingContext2D,
  tile: AtlasTileRect,
  cols = 3,
  rows = 5,
): void {
  paintAtlasTile(ctx, tile, (t) => {
    ctx.fillStyle = '#626c79';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    const rowH = t.ph / rows;
    const colW = t.pw / cols;
    const stoneTones = ['#7f8998', '#737d8b', '#8c96a5', '#6c7684'];
    for (let r = 0; r < rows; r++) {
      const py = t.py + r * rowH;
      const offset = (r % 2) * (colW * 0.45);
      for (let c = -1; c <= cols; c++) {
        const bx = t.px + c * colW + offset;
        ctx.fillStyle = stoneTones[(r * 3 + c + 16) % stoneTones.length]!;
        ctx.fillRect(bx + 3, py + 3, colW - 6, rowH - 6);
        ctx.fillStyle = 'rgba(240, 248, 255, 0.36)';
        ctx.fillRect(bx + 4, py + 3, colW - 8, 6);
        ctx.strokeStyle = 'rgba(42, 48, 56, 0.68)';
        ctx.lineWidth = 2.5;
        ctx.strokeRect(bx + 3, py + 3, colW - 6, rowH - 6);
      }
    }
  });
}

/**
 * Builds a closed 6-face non-indexed hexahedron from bottom `(b0..b3)` and top `(t0..t3)` rings
 * via `pushOutwardQuadUv` for guaranteed outward CCW winding.
 * Groups: `0` top (6 verts -> `topMatIndex`), `1` bottom (6 verts -> `bottomMatIndex`),
 * `2` 4 side walls (24 verts -> `sideMatIndex`).
 */
export function buildHexahedronPrismGeometry(
  b0: Vec3Tuple,
  b1: Vec3Tuple,
  b2: Vec3Tuple,
  b3: Vec3Tuple,
  t0: Vec3Tuple,
  t1: Vec3Tuple,
  t2: Vec3Tuple,
  t3: Vec3Tuple,
  topMatIndex: number,
  bottomMatIndex: number,
  sideMatIndex: number,
): THREE.BufferGeometry {
  const centroid: Vec3Tuple = [
    (b0[0] + b1[0] + b2[0] + b3[0] + t0[0] + t1[0] + t2[0] + t3[0]) / 8,
    (b0[1] + b1[1] + b2[1] + b3[1] + t0[1] + t1[1] + t2[1] + t3[1]) / 8,
    (b0[2] + b1[2] + b2[2] + b3[2] + t0[2] + t1[2] + t2[2] + t3[2]) / 8,
  ];
  const positions: number[] = [];
  const uvs: number[] = [];

  pushOutwardQuadUv(positions, uvs, t0, [0, 0], t1, [1, 0], t2, [1, 1], t3, [0, 1], centroid);
  pushOutwardQuadUv(positions, uvs, b0, [0, 0], b3, [0, 1], b2, [1, 1], b1, [1, 0], centroid);
  pushOutwardQuadUv(positions, uvs, b0, [0, 0], b1, [1, 0], t1, [1, 1], t0, [0, 1], centroid);
  pushOutwardQuadUv(positions, uvs, b1, [0, 0], b2, [1, 0], t2, [1, 1], t1, [0, 1], centroid);
  pushOutwardQuadUv(positions, uvs, b2, [0, 0], b3, [1, 0], t3, [1, 1], t2, [0, 1], centroid);
  pushOutwardQuadUv(positions, uvs, b3, [0, 0], b0, [1, 0], t0, [1, 1], t3, [0, 1], centroid);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  geo.addGroup(0, 6, topMatIndex);
  geo.addGroup(6, 6, bottomMatIndex);
  geo.addGroup(12, 24, sideMatIndex);
  return geo;
}

/**
 * Paints the 512x512 cel-shaded storybook atlas for the arched snow bridge:
 * packed snow deck, warm weathered cedar timber, frosted granite masonry, and deep soffit shade.
 */
export function drawSnowBridgeAtlas(ctx: CanvasRenderingContext2D): void {
  const ink = '#2d251e';
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // 1. snowDeck (top-left) — crisp alpine snow with cool edge tint and subtle corduroy sheen
  {
    const t = SNOW_BRIDGE_ATLAS_TILES.snowDeck;
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py);
    grad.addColorStop(0, '#d8ebf8');
    grad.addColorStop(0.14, '#f4f8fc');
    grad.addColorStop(0.5, '#fbfdff');
    grad.addColorStop(0.86, '#f4f8fc');
    grad.addColorStop(1, '#d8ebf8');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);

    ctx.strokeStyle = 'rgba(130, 175, 212, 0.28)';
    ctx.lineWidth = 2;
    for (let x = 22; x < t.pw - 18; x += 14) {
      ctx.beginPath();
      ctx.moveTo(t.px + x, t.py);
      ctx.lineTo(t.px + x, t.py + t.ph);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(104, 152, 196, 0.35)';
    ctx.lineWidth = 4;
    ctx.strokeRect(t.px + 10, t.py + 2, t.pw - 20, t.ph - 4);
  }

  // 2. timber (top-right) — warm weathered alpine cedar planks with subtle iron bolts
  {
    const t = SNOW_BRIDGE_ATLAS_TILES.timber;
    ctx.fillStyle = '#7b5538';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    const plankCount = 4;
    const plankH = t.ph / plankCount;
    const tones = ['#845c3d', '#755034', '#896041', '#6e4a2f'];
    for (let p = 0; p < plankCount; p++) {
      const py = t.py + p * plankH;
      ctx.fillStyle = tones[p % tones.length]!;
      ctx.fillRect(t.px, py, t.pw, plankH);

      ctx.strokeStyle = 'rgba(45, 30, 18, 0.25)';
      ctx.lineWidth = 2;
      for (let g = 1; g <= 3; g++) {
        ctx.beginPath();
        ctx.moveTo(t.px, py + (plankH * g) / 4);
        ctx.bezierCurveTo(
          t.px + t.pw * 0.33,
          py + (plankH * g) / 4 + (g % 2 === 0 ? 4 : -4),
          t.px + t.pw * 0.66,
          py + (plankH * g) / 4 + (g % 2 === 0 ? -3 : 3),
          t.px + t.pw,
          py + (plankH * g) / 4,
        );
        ctx.stroke();
      }
      ctx.strokeStyle = ink;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(t.px, py);
      ctx.lineTo(t.px + t.pw, py);
      ctx.stroke();

      ctx.fillStyle = '#3b3c42';
      ctx.beginPath();
      ctx.arc(t.px + 20, py + plankH * 0.5, 4, 0, Math.PI * 2);
      ctx.arc(t.px + t.pw - 20, py + plankH * 0.5, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // 3. stone (bottom-left) — frosted granite masonry courses with snow dusting
  drawFrostedGraniteMasonryTile(ctx, SNOW_BRIDGE_ATLAS_TILES.stone, 3, 5);

  // 4. underside (bottom-right) — deep shaded arch vault soffit
  {
    const t = SNOW_BRIDGE_ATLAS_TILES.underside;
    ctx.fillStyle = '#493428';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    const ribs = 6;
    const ribH = t.ph / ribs;
    for (let i = 0; i < ribs; i++) {
      const py = t.py + i * ribH;
      ctx.fillStyle = i % 2 === 0 ? '#4e382b' : '#402d22';
      ctx.fillRect(t.px, py, t.pw, ribH);
      ctx.strokeStyle = 'rgba(24, 15, 10, 0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(t.px, py);
      ctx.lineTo(t.px + t.pw, py);
      ctx.stroke();
    }
  }

  ctx.restore();
}

function buildApronWedgeGeometry(
  width: number,
  length: number,
  endDropY: number,
  dirZ: 1 | -1,
): THREE.BufferGeometry {
  const hw = width * 0.5;
  const hwOuter = hw + SNOW_BRIDGE_APRON_FLARE_M;
  const z0 = 0;
  const z1 = dirZ * length;
  const botY = -0.48;

  const p = (x: number, y: number, z: number): [number, number, number] => [x, y, z];
  const f = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    positions: number[],
    uvs: number[],
  ): void => {
    const pushTri = (
      v0: [number, number, number],
      v1: [number, number, number],
      v2: [number, number, number],
      u0: number,
      w0: number,
      u1: number,
      w1: number,
      u2: number,
      w2: number,
    ): void => {
      positions.push(v0[0], v0[1], v0[2], v1[0], v1[1], v1[2], v2[0], v2[1], v2[2]);
      uvs.push(u0, w0, u1, w1, u2, w2);
    };
    pushTri(a, b, c, 0, 0, 1, 0, 1, 1);
    pushTri(a, c, d, 0, 0, 1, 1, 0, 1);
  };

  const positions: number[] = [];
  const uvs: number[] = [];
  const l0t = p(-hw, 0, z0);
  const r0t = p(hw, 0, z0);
  const r1t = p(hwOuter, endDropY, z1);
  const l1t = p(-hwOuter, endDropY, z1);
  const l0b = p(-hw, botY, z0);
  const r0b = p(hw, botY, z0);
  const r1b = p(hwOuter, botY, z1);
  const l1b = p(-hwOuter, botY, z1);

  if (dirZ === 1) {
    f(l0t, l1t, r1t, r0t, positions, uvs);
    f(l0b, r0b, r1b, l1b, positions, uvs);
    f(r0t, r1t, r1b, r0b, positions, uvs);
    f(l1t, l0t, l0b, l1b, positions, uvs);
    f(l1t, l1b, r1b, r1t, positions, uvs);
  } else {
    f(r0t, r1t, l1t, l0t, positions, uvs);
    f(r0b, l0b, l1b, r1b, positions, uvs);
    f(r1t, r0t, r0b, r1b, positions, uvs);
    f(l0t, l1t, l1b, l0b, positions, uvs);
    f(r1t, r1b, l1b, l1t, positions, uvs);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a battered frosted-granite gorge-wall wing skirt anchored inside an abutment pier
 * (`|x| = hw + 0.35`) and tapering out to `±SNOW_BRIDGE_WING_SKIRT_HALF_WIDTH_M` (`±4.8 m`)
 * while dropping `SNOW_BRIDGE_WING_SKIRT_DROP_M` (`-5.5 m`) below the abutment lip.
 * Group `0`: snow-dusted top shoulder; Group `1`: granite masonry faces.
 */
function buildGorgeWingSkirtGeometry(
  hw: number,
  hl: number,
  side: -1 | 1,
  dir: -1 | 1,
): THREE.BufferGeometry {
  const xIn = side * (hw + 0.35);
  const xOutTop = side * (SNOW_BRIDGE_WING_SKIRT_HALF_WIDTH_M - 0.32);
  const xOutBot = side * SNOW_BRIDGE_WING_SKIRT_HALF_WIDTH_M;

  const yTopIn = -0.15;
  const yTopOut = -0.85;
  const yBot = yTopIn - SNOW_BRIDGE_WING_SKIRT_DROP_M;

  const zGorgeIn = dir * (hl - 4.8);
  const zBackIn = dir * (hl - 0.2);
  const zGorgeOut = dir * (hl - 3.4);
  const zBackOut = dir * (hl + 0.6);

  return buildHexahedronPrismGeometry(
    [xIn, yBot, zGorgeIn],
    [xIn, yBot, zBackIn],
    [xOutBot, yBot, zBackOut],
    [xOutBot, yBot, zGorgeOut],
    [xIn, yTopIn, zGorgeIn],
    [xIn, yTopIn, zBackIn],
    [xOutTop, yTopOut, zBackOut],
    [xOutTop, yTopOut, zGorgeOut],
    0,
    1,
    1,
  );
}

/**
 * Builds a smooth sculpted `3.5 m` snow-drift abutment mound lofted along local X
 * (rotated along Z at placement) via the shared `buildLoftedSnowProfileGeometry` primitive.
 */
function buildAbutmentSnowMoundGeometry(lengthM: number): THREE.BufferGeometry {
  const xSlices = 10;
  const ringCount = 8;
  const halfLen = lengthM * 0.5;
  const maxHalfW = 0.62;
  const yBot = -0.52;

  return buildLoftedSnowProfileGeometry(
    xSlices,
    ringCount,
    (i, j, outPos, outUv) => {
      const u = i / xSlices;
      const x = -halfLen + u * lengthM;
      const env = Math.sin(Math.PI * u);
      const shaped = Math.pow(Math.max(0, env), 0.75);
      const halfW = maxHalfW * (0.22 + 0.78 * shaped);
      const yTop = -0.22 + 0.64 * shaped;
      const yMid = 0.5 * (yBot + yTop);
      const ry = 0.5 * (yTop - yBot);

      const theta = (j / ringCount) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      outPos[0] = x;
      outPos[1] = yMid + ry * (sinT < 0 ? sinT * 0.72 : sinT);
      outPos[2] = halfW * cosT;
      outUv[0] = u;
      outUv[1] = 0.5 + 0.5 * sinT;
    },
    { x: -halfLen, y: -0.37, u: 0 },
    { x: halfLen, y: -0.37, u: 1 },
  );
}

/**
 * Builds canonical arched snow bridge geometry (`w=6.2, archDrop=5.5, l=32.0`,
 * top riding surface strictly at `y=0`, proud granite abutments, flared wing aprons,
 * open alpine timber railings, and exposed cross-joist beam ends).
 */
export function buildSnowBridgeGeometry(): THREE.BufferGeometry {
  const w = SNOW_BRIDGE_BASE_DIMS.width;
  const hw = w * 0.5;
  const l = SNOW_BRIDGE_BASE_DIMS.length;
  const hl = l * 0.5;
  const parts: TexturedGeometryPart<SnowBridgeTileName>[] = [];

  // 1. Primary flat snow riding slab (exact top face y = 0)
  parts.push({
    geometry: new THREE.BoxGeometry(w, 0.44, l),
    ty: -0.22,
    tile: 'snowDeck',
    groupTiles: {
      2: 'snowDeck',
      3: 'underside',
      0: 'timber',
      1: 'timber',
      4: 'stone',
      5: 'stone',
    },
  });

  // 2. Flared entry (+Z) and exit (-Z) snow aprons matching Jolt convex hull collider
  parts.push({
    geometry: buildApronWedgeGeometry(w, SNOW_BRIDGE_APRON_LENGTH_M, -SNOW_BRIDGE_APRON_DROP_M, 1),
    tz: hl,
    tile: 'snowDeck',
  });
  parts.push({
    geometry: buildApronWedgeGeometry(w, SNOW_BRIDGE_APRON_LENGTH_M, -SNOW_BRIDGE_APRON_DROP_M, -1),
    tz: -hl,
    tile: 'snowDeck',
  });

  // 3. Exposed dark timber cross-joist beam ends poking cleanly under the snow lip
  for (let z = -hl + 2.0; z <= hl - 2.0; z += 4.0) {
    parts.push({
      geometry: new THREE.BoxGeometry(w + 0.72, 0.24, 0.24),
      ty: -0.36,
      tz: z,
      tile: 'timber',
    });
  }

  // 4. Open handcrafted timber side railings, curbs, stringers & sleek scalloped snow lips
  for (const side of [-1, 1] as const) {
    // Structural longitudinal deck stringer
    parts.push({
      geometry: new THREE.BoxGeometry(0.44, 0.48, l + 0.4),
      tx: side * (hw - 0.22),
      ty: -0.66,
      tile: 'timber',
    });

    // Low rustic timber guard curb
    parts.push({
      geometry: new THREE.BoxGeometry(0.22, 0.2, l - 0.8),
      tx: side * (hw - 0.12),
      ty: 0.1,
      tile: 'timber',
    });

    // Continuous top wooden handrail bar (open air between curb and top rail!)
    const handrailHeight = 0.12;
    const postHeight = SNOW_BRIDGE_GUARDRAIL_HEIGHT_M - 0.02;
    parts.push({
      geometry: new THREE.BoxGeometry(0.14, handrailHeight, l - 1.2),
      tx: side * (hw - 0.12),
      ty: SNOW_BRIDGE_GUARDRAIL_HEIGHT_M - handrailHeight * 0.5,
      tile: 'timber',
    });

    // Spaced timber posts with snow caps
    for (let z = -hl + 2.0; z <= hl - 2.0; z += 4.0) {
      parts.push({
        geometry: new THREE.BoxGeometry(0.24, postHeight, 0.24),
        tx: side * (hw - 0.12),
        ty: postHeight * 0.5,
        tz: z,
        tile: 'timber',
      });
      parts.push({
        geometry: new THREE.BoxGeometry(0.3, 0.08, 0.3),
        tx: side * (hw - 0.12),
        ty: SNOW_BRIDGE_GUARDRAIL_HEIGHT_M + 0.02,
        tz: z,
        tile: 'snowDeck',
      });
    }

    // Sleek scalloped overhanging snow cornice lip tucked below y = 0 (replaces flat white panels)
    for (let i = 0; i < 8; i++) {
      const z = -hl + 2.0 + i * 4.0;
      const sx = 0.28 + (i % 3) * 0.08;
      parts.push({
        geometry: new THREE.BoxGeometry(sx, 0.14, 3.3),
        tx: side * (hw + sx * 0.28),
        ty: -0.07,
        tz: z,
        tile: 'snowDeck',
      });
    }
  }

  // 5. Parabolic arched underside vault & thick stone masonry side arch ribs
  const archSpanHalf = hl - 2.6;
  const crownCenterY = -0.92;
  const archDrop = 5.4;
  const segCount = 12;
  const dz = (archSpanHalf * 2) / segCount;

  const evalArchY = (z: number): number => {
    const u = z / archSpanHalf;
    return crownCenterY - archDrop * u * u;
  };

  for (let i = 0; i < segCount; i++) {
    const z0 = -archSpanHalf + i * dz;
    const z1 = z0 + dz;
    const zm = 0.5 * (z0 + z1);
    const y0 = evalArchY(z0);
    const y1 = evalArchY(z1);
    const ym = 0.5 * (y0 + y1);
    const segLen = Math.hypot(dz, y1 - y0) + 0.14;
    const rx = Math.atan2(y0 - y1, dz);

    parts.push({
      geometry: new THREE.BoxGeometry(w - 0.6, 0.72, segLen),
      ty: ym - 0.32,
      tz: zm,
      rx,
      tile: 'underside',
      groupTiles: { 2: 'stone', 3: 'underside' },
    });

    for (const side of [-1, 1] as const) {
      parts.push({
        geometry: new THREE.BoxGeometry(0.76, 0.96, segLen),
        tx: side * (hw - 0.24),
        ty: ym - 0.24,
        tz: zm,
        rx,
        tile: 'stone',
      });
    }
  }

  // 6. Vertical timber spandrel struts connecting the arch ribs up to deck stringers
  for (const z of [-10.5, -7.5, -4.5, -1.8, 1.8, 4.5, 7.5, 10.5]) {
    const archTopY = evalArchY(z) + 0.12;
    const deckBottomY = -0.44;
    const strutH = Math.max(0.35, deckBottomY - archTopY);
    const strutMidY = 0.5 * (archTopY + deckBottomY);

    for (const side of [-1, 1] as const) {
      parts.push({
        geometry: new THREE.BoxGeometry(0.3, strutH, 0.3),
        tx: side * (hw - 0.28),
        ty: strutMidY,
        tz: z,
        tile: 'timber',
      });
    }
    parts.push({
      geometry: new THREE.BoxGeometry(w - 0.7, 0.26, 0.26),
      ty: -0.62,
      tz: z,
      tile: 'underside',
    });
  }

  // 7. Proud frosted granite abutment piers, stepped pilasters & flared wing-wall curbs
  for (const dir of [-1, 1] as const) {
    // Heavy main masonry pier jutting proud in front of the snow/ice gorge wall
    parts.push({
      geometry: new THREE.BoxGeometry(w + 1.8, 9.9, 4.4),
      ty: -5.05,
      tz: dir * (hl - 2.8),
      tile: 'stone',
      groupTiles: { 2: 'snowDeck', 3: 'underside' },
    });
    // Snow-dusted top coping cap
    parts.push({
      geometry: new THREE.BoxGeometry(w + 2.1, 0.36, 4.7),
      ty: -0.22,
      tz: dir * (hl - 2.8),
      tile: 'snowDeck',
    });

    for (const side of [-1, 1] as const) {
      // Stepped stone side pilasters framing the springing of the arch
      parts.push({
        geometry: new THREE.BoxGeometry(1.1, 8.8, 2.6),
        tx: side * (hw + 0.55),
        ty: -5.6,
        tz: dir * (hl - 3.6),
        tile: 'stone',
      });
      parts.push({
        geometry: new THREE.BoxGeometry(1.24, 0.26, 2.74),
        tx: side * (hw + 0.55),
        ty: -1.05,
        tz: dir * (hl - 3.6),
        tile: 'snowDeck',
      });

      // Flared stone-and-timber wing-wall curbs widening outward at each bridgehead
      parts.push({
        geometry: new THREE.BoxGeometry(0.46, 0.62, 2.6),
        tx: side * (hw + 0.45),
        ty: 0.14,
        tz: dir * (hl + 0.35),
        ry: side * dir * 0.38,
        tile: 'stone',
        groupTiles: { 2: 'snowDeck' },
      });
      parts.push({
        geometry: new THREE.BoxGeometry(0.52, 0.14, 2.7),
        tx: side * (hw + 0.45),
        ty: 0.48,
        tz: dir * (hl + 0.35),
        ry: side * dir * 0.38,
        tile: 'snowDeck',
      });

      // Frosted-granite gorge-wall wing skirt (±4.8 m lateral, -5.5 m drop) merged into stone/snowDeck
      parts.push({
        geometry: buildGorgeWingSkirtGeometry(hw, hl, side, dir),
        tile: 'stone',
        groupTiles: { 0: 'snowDeck', 1: 'stone' },
      });

      // Stepped lower granite buttress shoulder reinforcing the wing skirt against the gorge wall
      parts.push({
        geometry: new THREE.BoxGeometry(0.92, 2.4, 2.5),
        tx: side * (SNOW_BRIDGE_WING_SKIRT_HALF_WIDTH_M - 0.52),
        ty: -2.45,
        tz: dir * (hl - 2.2),
        tile: 'stone',
        groupTiles: { 2: 'snowDeck' },
      });

      // Smooth 3.5 m snow-drift abutment mound flanking the flared curb & wing skirt shoulder
      parts.push({
        geometry: buildAbutmentSnowMoundGeometry(SNOW_BRIDGE_ABUTMENT_MOUND_LENGTH_M),
        tx: side * (SNOW_BRIDGE_WING_SKIRT_HALF_WIDTH_M - 0.62),
        tz: dir * (hl + 0.15),
        ry: Math.PI * 0.5,
        tile: 'snowDeck',
      });
    }
  }

  return buildMergedTexturedGeometry(
    parts,
    SNOW_BRIDGE_ATLAS_TILES,
    'SnowBridgeBodyGeo',
    true,
  );
}

/**
 * Builds, paints, and caches the shared CanvasTexture atlas, toon material, and
 * procedural arched snow bridge geometry under `GraphicsUtils`.
 */
export function createSnowBridgeAssets(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
): SnowBridgeAssets {
  const bodyGeo = buildSnowBridgeGeometry();
  gfx.markAsCache(bodyGeo, bodyGeo.name);

  const atlasTexture = createProceduralCanvasTexture(
    gfx,
    SNOW_BRIDGE_ATLAS_SIZE,
    SNOW_BRIDGE_ATLAS_SIZE,
    drawSnowBridgeAtlas,
    'SnowBridgeAtlasTex',
    [130, 140, 152, 255],
  );
  const toonMaterial = createTexturedToonMaterial(
    gfx,
    atlasTexture,
    materials.gradientMap,
    materials.sharedUniforms,
    'SnowBridgeToonMaterial',
  );

  return {
    atlasTexture,
    toonMaterial,
    bodyGeo,
  };
}
