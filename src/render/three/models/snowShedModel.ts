import * as THREE from 'three';
import type { GraphicsUtils } from '../graphicsUtils';
import { createTexturedToonMaterial, type SharedToonMaterials } from '../toonMaterials';
import {
  drawLogBarkTile,
  drawLogEndTile,
  drawSnowBankTile,
  drawVerticalPlanksTile,
} from './folkBuildingPrimitives';
import { buildLoftedSnowProfileGeometry } from './gateModelPrimitives';
import {
  addPartWithOptionalOutline,
  type AtlasTileRect,
  buildMergedColoredGeometry,
  buildMergedTexturedGeometry,
  buildTaperedPostGeometry,
  type ColoredGeometryPart,
  createProceduralCanvasTexture,
  makeAtlasTile,
  paintAtlasTile,
  type TexturedGeometryPart,
  type TileMappingSpec,
  type Vec3Tuple,
} from './proceduralModelUtils';
import { buildHexahedronPrismGeometry, drawFrostedGraniteMasonryTile } from './snowBridgeModel';

export type OverhangDefId = 'timber_snow_shed' | 'glacial_ice_arch';

export const TIMBER_SNOW_SHED_DEF_ID: OverhangDefId = 'timber_snow_shed';
export const GLACIAL_ICE_ARCH_DEF_ID: OverhangDefId = 'glacial_ice_arch';

/** Lateral open-side bitmask constants shared between visual models and WS3B Jolt colliders. */
export const OVERHANG_OPEN_SIDE_NONE = 0;
export const OVERHANG_OPEN_SIDE_NEG_X = 1;
export const OVERHANG_OPEN_SIDE_POS_X = 2;
export const OVERHANG_OPEN_SIDE_BOTH = 3;

/** Minimum solid roof thickness (m) required by Jolt `BoxShape` ceiling colliders (`EBackFaceMode_IgnoreBackFaces`). */
export const SNOW_SHED_MIN_ROOF_THICKNESS_M = 0.85;
/** Minimum soffit overhead clearance (m) for `'timber_snow_shed'` on steep `-28°` runs. */
export const TIMBER_SNOW_SHED_MIN_CLEARANCE_HEIGHT_M = 5.8;
/** Minimum apex overhead clearance (m) for `'glacial_ice_arch'` on steep `-28°` runs. */
export const GLACIAL_ICE_ARCH_MIN_CLEARANCE_HEIGHT_M = 6.5;

export interface OverhangModelDimensions {
  readonly defId: OverhangDefId;
  /** Half-width (m) from trail centerline to retaining-wall / colonnade / pier centerline. */
  readonly halfWidth: number;
  /** Half-length (m) along the trail axis (`+Z` entry portal to `-Z` exit portal). */
  readonly halfLength: number;
  /** Minimum overhead clearance height (m) at the ceiling soffit (`>= 5.8` shed, `>= 6.5` arch apex). */
  readonly clearanceHeight: number;
  /** Solid structural roof slab thickness (m) (`>= 0.85`). */
  readonly roofThickness: number;
  /** Structural wall / colonnade / pier thickness (m) matching Jolt lateral colliders. */
  readonly pillarThickness: number;
  /** Center-to-center spacing (m) along Z for valley-side colonnade posts (`0` for arched bays). */
  readonly postSpacing: number;
  /** Bitmask of open lateral sides: `1` = `-X` open, `2` = `+X` open, `3` = both sides open. */
  readonly openSideMask: number;
  /** Foundation burial depth (m, extending to `-foundationDepth`) below `y = 0`. */
  readonly foundationDepth: number;
  /** Clear interior corridor half-width (m) between opposing inner wall/pier faces. */
  readonly clearHalfWidth: number;
}

/** Roof upward rise (m) from the valley-side eave (`+X`) to the uphill stone wall (`-X`). */
export const TIMBER_SNOW_SHED_ROOF_RISE_M = 1.65;

/** Canonical dimensions for `'timber_snow_shed'` (30 m long, 15 m span, 6 m colonnade bays). */
export const TIMBER_SNOW_SHED_DIMS: OverhangModelDimensions = {
  defId: TIMBER_SNOW_SHED_DEF_ID,
  halfWidth: 7.5,
  halfLength: 15.0,
  clearanceHeight: 6.0,
  roofThickness: 1.05,
  pillarThickness: 1.1,
  postSpacing: 6.0,
  openSideMask: OVERHANG_OPEN_SIDE_POS_X,
  foundationDepth: 2.2,
  clearHalfWidth: 6.95,
};

/** Springline height (m) where the faceted glacier vault curves inward above the granite piers. */
export const GLACIAL_ICE_ARCH_SPRING_HEIGHT_M = 3.2;
/** Half-length (m) of the open arched side bay on both `-X` and `+X` flanks (`openSideMask = 3`). */
export const GLACIAL_ICE_ARCH_SIDE_BAY_HALF_LENGTH_M = 5.0;
/** Exponent shaping the high-shouldered glacier vault curve (`sin(t)^p`) for wide corridor headroom. */
export const GLACIAL_ICE_ARCH_VAULT_POWER = 0.72;

/** Canonical dimensions for `'glacial_ice_arch'` (17 m span, 18 m length, 6.8 m apex, open both sides). */
export const GLACIAL_ICE_ARCH_DIMS: OverhangModelDimensions = {
  defId: GLACIAL_ICE_ARCH_DEF_ID,
  halfWidth: 8.5,
  halfLength: 9.0,
  clearanceHeight: 6.8,
  roofThickness: 1.45,
  pillarThickness: 2.2,
  postSpacing: 0,
  openSideMask: OVERHANG_OPEN_SIDE_BOTH,
  foundationDepth: 2.2,
  clearHalfWidth: 7.4,
};

export const OVERHANG_MODEL_DIMS: Readonly<Record<OverhangDefId, OverhangModelDimensions>> = {
  timber_snow_shed: TIMBER_SNOW_SHED_DIMS,
  glacial_ice_arch: GLACIAL_ICE_ARCH_DIMS,
};

/**
 * Computes symmetric Z offsets along `[-halfLength, +halfLength]` spaced at `postSpacing`
 * so visual colonnade posts and WS3B Jolt post colliders share exact coordinates.
 */
export function computeColonnadePostZOffsets(halfLength: number, postSpacing: number): number[] {
  const safeHalfLen = Math.max(0, halfLength);
  const safeStep = Math.max(1, postSpacing);
  const bayCount = Math.max(1, Math.round((safeHalfLen * 2) / safeStep));
  const actualStep = (safeHalfLen * 2) / bayCount;
  const offsets: number[] = [];
  for (let i = 0; i <= bayCount; i++) {
    const z = -safeHalfLen + i * actualStep;
    offsets.push(Math.abs(z) < 1e-6 ? 0 : z);
  }
  return offsets;
}

/** Exact Z offsets (`[-15, -9, -3, 3, 9, 15]`) of the 6 canonical valley-side colonnade posts. */
export const TIMBER_SNOW_SHED_POST_Z_OFFSETS: readonly number[] = computeColonnadePostZOffsets(
  TIMBER_SNOW_SHED_DIMS.halfLength,
  TIMBER_SNOW_SHED_DIMS.postSpacing,
);

/**
 * Evaluates the exact ceiling soffit height (m) of `'timber_snow_shed'` at `localX`.
 * Lowest at the valley-side colonnade (`+halfWidth` -> clamped `clearanceHeight >= 5.8 m`),
 * rising toward `-halfWidth`.
 */
export function evaluateTimberSnowShedCeilingY(
  localX: number,
  dims: OverhangModelDimensions = TIMBER_SNOW_SHED_DIMS,
): number {
  const hw = Math.max(1e-4, dims.halfWidth);
  const clearH = Math.max(TIMBER_SNOW_SHED_MIN_CLEARANCE_HEIGHT_M, dims.clearanceHeight);
  const uFromValley = (hw - localX) / (2 * hw);
  return clearH + TIMBER_SNOW_SHED_ROOF_RISE_M * uFromValley;
}

/**
 * Evaluates the exact vaulted soffit height (m) of `'glacial_ice_arch'` at `localX`.
 * Reaches clamped `clearanceHeight >= 6.5 m` (`6.8 m` canonical) at `localX = 0` and curves
 * smoothly down to the springline.
 */
export function evaluateGlacialIceArchCeilingY(
  localX: number,
  dims: OverhangModelDimensions = GLACIAL_ICE_ARCH_DIMS,
): number {
  const clearHW = Math.max(1e-4, dims.clearHalfWidth);
  const clearH = Math.max(GLACIAL_ICE_ARCH_MIN_CLEARANCE_HEIGHT_M, dims.clearanceHeight);
  const ratio = Math.min(1, Math.abs(localX) / clearHW);
  const sinT = Math.sqrt(Math.max(0, 1 - ratio * ratio));
  const springY = Math.min(GLACIAL_ICE_ARCH_SPRING_HEIGHT_M, clearH * 0.55);
  return springY + (clearH - springY) * Math.pow(sinT, GLACIAL_ICE_ARCH_VAULT_POWER);
}

export const SNOW_SHED_ATLAS_SIZE = 1024;

export type SnowShedTileName =
  | 'cedarBeam'
  | 'cedarPost'
  | 'cedarEnd'
  | 'snowRoof'
  | 'graniteWall'
  | 'wroughtIron'
  | 'soffitWood'
  | 'glacialIce'
  | 'icicleCrystal'
  | 'glacialIceDeep'
  | 'graniteCrag';

export const SNOW_SHED_ATLAS_TILES: Readonly<Record<SnowShedTileName, AtlasTileRect>> = {
  // Row 0 (y: 0..256)
  cedarBeam: makeAtlasTile(0, 0, 512, 256, SNOW_SHED_ATLAS_SIZE, 4),
  cedarPost: makeAtlasTile(512, 0, 256, 256, SNOW_SHED_ATLAS_SIZE, 4),
  cedarEnd: makeAtlasTile(768, 0, 256, 256, SNOW_SHED_ATLAS_SIZE, 4),
  // Row 1 (y: 256..512)
  snowRoof: makeAtlasTile(0, 256, 256, 256, SNOW_SHED_ATLAS_SIZE, 4),
  graniteWall: makeAtlasTile(256, 256, 512, 256, SNOW_SHED_ATLAS_SIZE, 4),
  wroughtIron: makeAtlasTile(768, 256, 256, 256, SNOW_SHED_ATLAS_SIZE, 4),
  // Row 2 (y: 512..768)
  soffitWood: makeAtlasTile(0, 512, 256, 256, SNOW_SHED_ATLAS_SIZE, 4),
  glacialIce: makeAtlasTile(256, 512, 512, 256, SNOW_SHED_ATLAS_SIZE, 4),
  icicleCrystal: makeAtlasTile(768, 512, 256, 256, SNOW_SHED_ATLAS_SIZE, 4),
  // Row 3 (y: 768..1024)
  glacialIceDeep: makeAtlasTile(0, 768, 512, 256, SNOW_SHED_ATLAS_SIZE, 4),
  graniteCrag: makeAtlasTile(512, 768, 512, 256, SNOW_SHED_ATLAS_SIZE, 4),
};

function drawFacetedStoneOrIceTile(
  ctx: CanvasRenderingContext2D,
  t: AtlasTileRect,
  stops: readonly [string, string, string],
  facetColors: readonly string[],
  crackColor: string,
  highlightColor: string,
): void {
  const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
  grad.addColorStop(0, stops[0]);
  grad.addColorStop(0.55, stops[1]);
  grad.addColorStop(1, stops[2]);
  ctx.fillStyle = grad;
  ctx.fillRect(t.px, t.py, t.pw, t.ph);

  const cols = 6;
  const rows = 3;
  const cellW = t.pw / cols;
  const cellH = t.ph / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x0 = t.px + c * cellW;
      const y0 = t.py + r * cellH;
      const skew = ((r + c) % 2 === 0 ? 1 : -1) * 14;
      ctx.fillStyle = facetColors[(r * 5 + c * 3) % facetColors.length]!;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0 + cellW + skew, y0 + 6);
      ctx.lineTo(x0 + cellW - skew * 0.6, y0 + cellH);
      ctx.lineTo(x0 - skew * 0.4, y0 + cellH - 8);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = crackColor;
      ctx.lineWidth = 2.6;
      ctx.stroke();

      ctx.strokeStyle = highlightColor;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(x0 + 4, y0 + 5);
      ctx.lineTo(x0 + cellW * 0.72, y0 + 10);
      ctx.stroke();
    }
  }
}

/**
 * Paints the shared 1024x1024 cel-shaded storybook atlas for `'timber_snow_shed'`
 * and `'glacial_ice_arch'`, reusing shared timber and snow painters from `folkBuildingPrimitives`.
 */
export function drawSnowShedAtlas(ctx: CanvasRenderingContext2D): void {
  const ink = '#2b211a';
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  paintAtlasTile(ctx, SNOW_SHED_ATLAS_TILES.cedarBeam, (t) => {
    drawLogBarkTile(ctx, t, {
      stops: [
        [0, '#5a3820'],
        [0.24, '#875835'],
        [0.54, '#9a663e'],
        [0.84, '#73492a'],
        [1, '#4b2d18'],
      ],
      grainColor: '#3f2614',
      grainWidth: 2.8,
      grainOffsets: [28, 66, 108, 150, 194, 228],
      alternateBow: true,
      knots: [
        [152, 92],
        [368, 174],
      ],
    });
  });

  paintAtlasTile(ctx, SNOW_SHED_ATLAS_TILES.cedarPost, (t) => {
    drawVerticalPlanksTile(ctx, t, {
      baseColor: '#764b2c',
      evenColor: '#865734',
      oddColor: '#6f4628',
      plankCount: 4,
      ink,
      seamWidth: 3.5,
      borderWidth: 4,
      grainColor: '#4c2f19',
    });
  });

  paintAtlasTile(ctx, SNOW_SHED_ATLAS_TILES.cedarEnd, (t) => {
    drawLogEndTile(ctx, t, {
      ink,
      withOuterBarkRing: true,
      spiralTurns: 3.5,
      spiralSteps: 42,
    });
  });

  paintAtlasTile(ctx, SNOW_SHED_ATLAS_TILES.snowRoof, (t) => {
    drawSnowBankTile(
      ctx,
      t,
      ['#f9fcff', '#eaf3fb', '#c6dced'],
      '#b4cee2',
      24,
      118,
      96,
      232,
      124,
    );
  });

  drawFrostedGraniteMasonryTile(ctx, SNOW_SHED_ATLAS_TILES.graniteWall, 5, 5);

  paintAtlasTile(ctx, SNOW_SHED_ATLAS_TILES.wroughtIron, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py + t.ph);
    grad.addColorStop(0, '#464d5b');
    grad.addColorStop(0.5, '#2e333d');
    grad.addColorStop(1, '#1e222a');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#60697a';
    ctx.lineWidth = 3;
    for (const yOff of [48, 128, 204]) {
      ctx.beginPath();
      ctx.moveTo(t.px + 20, t.py + yOff);
      ctx.lineTo(t.px + t.pw - 20, t.py + yOff - 6);
      ctx.stroke();
    }
    ctx.strokeStyle = '#14171d';
    ctx.lineWidth = 5;
    ctx.strokeRect(t.px + 3, t.py + 3, t.pw - 6, t.ph - 6);
  });

  paintAtlasTile(ctx, SNOW_SHED_ATLAS_TILES.soffitWood, (t) => {
    drawVerticalPlanksTile(ctx, t, {
      baseColor: '#4c3220',
      evenColor: '#563925',
      oddColor: '#462d1c',
      plankCount: 5,
      ink: '#24160d',
      seamWidth: 3.2,
      borderWidth: 4,
    });
  });

  paintAtlasTile(ctx, SNOW_SHED_ATLAS_TILES.glacialIce, (t) => {
    drawFacetedStoneOrIceTile(
      ctx,
      t,
      ['#98ecfa', '#4cc6e4', '#2694bd'],
      ['rgba(196, 248, 255, 0.36)', 'rgba(84, 212, 238, 0.32)', 'rgba(34, 152, 196, 0.34)'],
      'rgba(18, 92, 132, 0.48)',
      'rgba(235, 253, 255, 0.62)',
    );
  });

  paintAtlasTile(ctx, SNOW_SHED_ATLAS_TILES.icicleCrystal, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
    grad.addColorStop(0, '#eefaff');
    grad.addColorStop(0.55, '#a2e4f8');
    grad.addColorStop(1, '#5bc0e2');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 4;
    for (const xOff of [52, 128, 204]) {
      ctx.beginPath();
      ctx.moveTo(t.px + xOff, t.py + 16);
      ctx.lineTo(t.px + xOff - 8, t.py + t.ph - 20);
      ctx.stroke();
    }
  });

  paintAtlasTile(ctx, SNOW_SHED_ATLAS_TILES.glacialIceDeep, (t) => {
    drawFacetedStoneOrIceTile(
      ctx,
      t,
      ['#3695bd', '#1f6a96', '#14496e'],
      ['rgba(78, 182, 218, 0.28)', 'rgba(28, 114, 156, 0.32)', 'rgba(18, 72, 108, 0.36)'],
      'rgba(10, 40, 68, 0.56)',
      'rgba(148, 228, 248, 0.38)',
    );
  });

  paintAtlasTile(ctx, SNOW_SHED_ATLAS_TILES.graniteCrag, (t) => {
    drawFacetedStoneOrIceTile(
      ctx,
      t,
      ['#788596', '#566272', '#3c4552'],
      ['rgba(142, 154, 170, 0.32)', 'rgba(88, 98, 112, 0.34)', 'rgba(58, 66, 78, 0.38)'],
      'rgba(26, 31, 39, 0.62)',
      'rgba(222, 236, 248, 0.32)',
    );
  });

  ctx.restore();
}

/**
 * Builds a closed 6-face sloped slab spanning `x in [xMin, xMax]` and `z in [zMin, zMax]`
 * (`groups[0]` top, `groups[1]` bottom soffit, `groups[2]` perimeter).
 */
function buildSlopedSlabGeometry(
  xMin: number,
  xMax: number,
  zMin: number,
  zMax: number,
  yBotLeft: number,
  yTopLeft: number,
  yBotRight: number,
  yTopRight: number,
): THREE.BufferGeometry {
  return buildHexahedronPrismGeometry(
    [xMin, yBotLeft, zMax],
    [xMax, yBotRight, zMax],
    [xMax, yBotRight, zMin],
    [xMin, yBotLeft, zMin],
    [xMin, yTopLeft, zMax],
    [xMax, yTopRight, zMax],
    [xMax, yTopRight, zMin],
    [xMin, yTopLeft, zMin],
    0,
    1,
    2,
  );
}

/**
 * Builds a closed oriented structural strut/brace between `A` and `B`
 * (`groups[0]` 4 side faces along beam axis, `groups[1]` 2 end caps).
 */
function buildOrientedTimberStrutGeometry(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  width: number,
  depth: number,
): THREE.BufferGeometry {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const len = Math.max(1e-4, Math.hypot(dx, dy, dz));
  const fx = dx / len;
  const fy = dy / len;
  const fz = dz / len;

  const refY = Math.abs(fy) < 0.95 ? 1 : 0;
  const refZ = Math.abs(fy) < 0.95 ? 0 : 1;
  let ux = refY * fz - refZ * fy;
  let uy = refZ * fx;
  let uz = -refY * fx;
  const uLen = Math.max(1e-4, Math.hypot(ux, uy, uz));
  ux /= uLen;
  uy /= uLen;
  uz /= uLen;

  const vx = fy * uz - fz * uy;
  const vy = fz * ux - fx * uz;
  const vz = fx * uy - fy * ux;

  const hu = width * 0.5;
  const hv = depth * 0.5;
  const pt = (ox: number, oy: number, oz: number, su: number, sv: number): Vec3Tuple => [
    ox + su * hu * ux + sv * hv * vx,
    oy + su * hu * uy + sv * hv * vy,
    oz + su * hu * uz + sv * hv * vz,
  ];

  // Caps (A & B) -> materialIndex 1; 4 longitudinal side walls -> materialIndex 0
  return buildHexahedronPrismGeometry(
    pt(ax, ay, az, -1, -1),
    pt(ax, ay, az, 1, -1),
    pt(ax, ay, az, 1, 1),
    pt(ax, ay, az, -1, 1),
    pt(bx, by, bz, -1, -1),
    pt(bx, by, bz, 1, -1),
    pt(bx, by, bz, 1, 1),
    pt(bx, by, bz, -1, 1),
    1,
    1,
    0,
  );
}

/**
 * Builds a pillowy sculpted snow cornice bolster along local `X` via `buildLoftedSnowProfileGeometry`.
 */
function buildSnowCorniceBolsterGeometry(
  lengthM: number,
  radiusY: number,
  radiusZ: number,
  slices = 12,
): THREE.BufferGeometry {
  const halfLen = lengthM * 0.5;
  const ringCount = 8;
  return buildLoftedSnowProfileGeometry(
    slices,
    ringCount,
    (i, j, outPos, outUv) => {
      const u = i / slices;
      const x = -halfLen + u * lengthM;
      const taper = 0.68 + 0.32 * Math.sin(Math.PI * u);
      const wave = 1 + 0.1 * Math.sin(u * Math.PI * 5);
      const theta = (j / ringCount) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      outPos[0] = x;
      outPos[1] = radiusY * taper * wave * sinT;
      outPos[2] = radiusZ * taper * cosT;
      outUv[0] = u;
      outUv[1] = 0.5 + 0.5 * sinT;
    },
    { x: -halfLen, y: 0, u: 0 },
    { x: halfLen, y: 0, u: 1 },
  );
}

const POST_GROUP_TILES: Readonly<Record<number, SnowShedTileName | TileMappingSpec<SnowShedTileName>>> = {
  0: 'cedarPost',
  1: 'cedarEnd',
};

const BEAM_GROUP_TILES: Readonly<Record<number, SnowShedTileName | TileMappingSpec<SnowShedTileName>>> = {
  0: 'cedarBeam',
  1: 'cedarEnd',
};

const ROOF_TIMBER_GROUP_TILES: Readonly<Record<number, SnowShedTileName>> = {
  0: 'cedarBeam',
  1: 'soffitWood',
  2: 'cedarBeam',
};

const VAULT_GROUP_TILES: Readonly<Record<number, SnowShedTileName>> = {
  0: 'glacialIceDeep',
  1: 'glacialIce',
  2: 'snowRoof',
};

export interface OverhangModelGeometries {
  readonly bodyGeo: THREE.BufferGeometry;
  readonly glowGeo: THREE.BufferGeometry;
}

function buildTimberSnowShedGeometries(
  dims: OverhangModelDimensions = TIMBER_SNOW_SHED_DIMS,
): OverhangModelGeometries {
  const hw = dims.halfWidth;
  const hl = dims.halfLength;
  const clearH = Math.max(TIMBER_SNOW_SHED_MIN_CLEARANCE_HEIGHT_M, dims.clearanceHeight);
  const roofThick = Math.max(SNOW_SHED_MIN_ROOF_THICKNESS_M, dims.roofThickness);
  const wallT = dims.pillarThickness;
  const foundY = -dims.foundationDepth;
  const postZs = computeColonnadePostZOffsets(hl, dims.postSpacing);

  const bodyParts: TexturedGeometryPart<SnowShedTileName>[] = [];
  const glowParts: ColoredGeometryPart[] = [];

  // 1. Rustic frosted-granite uphill retaining wall (-X side, flush inner face at -clearHalfWidth)
  const uphillCeilingY = evaluateTimberSnowShedCeilingY(-hw, dims);
  const wallHeight = uphillCeilingY + 0.45 - foundY;
  bodyParts.push({
    geometry: new THREE.BoxGeometry(wallT, wallHeight, hl * 2 + 0.8),
    tx: -hw,
    ty: foundY + wallHeight * 0.5,
    tile: 'graniteWall',
    groupTiles: { 2: 'snowRoof' },
  });

  // Outer masonry buttress pilasters along the uphill wall aligned with structural bays
  for (let i = 0; i < postZs.length; i++) {
    const pz = postZs[i]!;
    const buttressH = wallHeight - 0.3;
    bodyParts.push({
      geometry: new THREE.BoxGeometry(0.68, buttressH, 1.25),
      tx: -hw - wallT * 0.5 - 0.24,
      ty: foundY + buttressH * 0.5,
      tz: pz,
      tile: 'graniteWall',
      groupTiles: { 2: 'snowRoof' },
    });
  }

  // 2. Open valley-side post colonnade (+X side, spaced 6 m apart) with stone plinths, knee braces & lanterns
  const headerBotY = clearH;
  const headerH = 0.46;
  const plinthTopY = 0.86;
  const plinthH = plinthTopY - foundY;

  // Continuous longitudinal heavy cedar header beam atop the colonnade
  bodyParts.push({
    geometry: new THREE.BoxGeometry(0.76, headerH, hl * 2 + 1.6),
    tx: hw,
    ty: headerBotY + headerH * 0.5,
    tile: 'cedarBeam',
    groupTiles: { 4: 'cedarEnd', 5: 'cedarEnd' },
  });

  for (let i = 0; i < postZs.length; i++) {
    const pz = postZs[i]!;

    // Grounded granite plinth footing
    bodyParts.push({
      geometry: new THREE.BoxGeometry(wallT, plinthH, wallT),
      tx: hw,
      ty: foundY + plinthH * 0.5,
      tz: pz,
      tile: 'graniteWall',
      groupTiles: { 2: 'snowRoof' },
    });

    // Stout tapered cedar colonnade post
    bodyParts.push({
      geometry: buildTaperedPostGeometry(0.76, 0.76, 0.64, 0.64, plinthTopY - 0.04, headerBotY + 0.08),
      tx: hw,
      tz: pz,
      tile: 'cedarPost',
      groupTiles: POST_GROUP_TILES,
    });

    // Forged wrought-iron post collar straps near base and capital
    for (const strapY of [plinthTopY + 0.22, headerBotY - 0.26]) {
      bodyParts.push({
        geometry: new THREE.BoxGeometry(0.8, 0.14, 0.8),
        tx: hw,
        ty: strapY,
        tz: pz,
        tile: 'wroughtIron',
      });
    }

    // Longitudinal diagonal cedar knee braces framing each 6 m bay
    if (i > 0) {
      bodyParts.push({
        geometry: buildOrientedTimberStrutGeometry(
          hw,
          headerBotY - 1.38,
          pz - 0.26,
          hw,
          headerBotY + 0.08,
          pz - 1.65,
          0.32,
          0.32,
        ),
        tile: 'cedarBeam',
        groupTiles: BEAM_GROUP_TILES,
      });
    }
    if (i < postZs.length - 1) {
      bodyParts.push({
        geometry: buildOrientedTimberStrutGeometry(
          hw,
          headerBotY - 1.38,
          pz + 0.26,
          hw,
          headerBotY + 0.08,
          pz + 1.65,
          0.32,
          0.32,
        ),
        tile: 'cedarBeam',
        groupTiles: BEAM_GROUP_TILES,
      });
    }

    // Small upper transverse knee brace tying post cleanly into the roof rafter
    bodyParts.push({
      geometry: buildOrientedTimberStrutGeometry(
        hw - 0.24,
        headerBotY - 0.92,
        pz,
        hw - 1.15,
        evaluateTimberSnowShedCeilingY(hw - 1.15, dims) + 0.18,
        pz,
        0.28,
        0.28,
      ),
      tile: 'cedarBeam',
      groupTiles: BEAM_GROUP_TILES,
    });

    // Warm emissive toon lantern sconce mounted on the interior face of each colonnade post (0 PointLights!)
    const lanternY = 4.15;
    const lanternX = hw - 0.72;
    bodyParts.push(
      // Wall mounting backplate & horizontal iron bracket arm
      {
        geometry: new THREE.BoxGeometry(0.1, 0.52, 0.22),
        tx: hw - 0.36,
        ty: lanternY + 0.14,
        tz: pz,
        tile: 'wroughtIron',
      },
      {
        geometry: new THREE.BoxGeometry(0.46, 0.09, 0.1),
        tx: hw - 0.56,
        ty: lanternY + 0.34,
        tz: pz,
        tile: 'wroughtIron',
      },
      {
        geometry: buildOrientedTimberStrutGeometry(
          hw - 0.36,
          lanternY - 0.02,
          pz,
          lanternX + 0.06,
          lanternY + 0.32,
          pz,
          0.07,
          0.07,
        ),
        tile: 'wroughtIron',
      },
      // Sloped wrought-iron lantern hood & lower base cap
      {
        geometry: new THREE.ConeGeometry(0.28, 0.22, 4),
        tx: lanternX,
        ty: lanternY + 0.28,
        tz: pz,
        ry: Math.PI * 0.25,
        tile: 'wroughtIron',
      },
      {
        geometry: new THREE.BoxGeometry(0.32, 0.08, 0.32),
        tx: lanternX,
        ty: lanternY - 0.22,
        tz: pz,
        tile: 'wroughtIron',
      },
    );

    // Unlit warm golden lantern glass + bright candle core in glowGeo
    glowParts.push(
      {
        geometry: new THREE.BoxGeometry(0.26, 0.36, 0.26),
        tx: lanternX,
        ty: lanternY,
        tz: pz,
        color: '#ffc654',
      },
      {
        geometry: new THREE.OctahedronGeometry(0.11, 0),
        tx: lanternX,
        ty: lanternY + 0.02,
        tz: pz,
        color: '#fff5c8',
      },
    );
  }

  // 3. Heavy sloped cedar rafters, longitudinal purlins, timber roof deck & thick snow blanket (>= 0.85 m)
  const eaveLeftX = -hw - 1.15;
  const eaveRightX = hw + 1.15;
  const roofZMin = -hl - 0.95;
  const roofZMax = hl + 0.95;

  const ySoffitLeft = evaluateTimberSnowShedCeilingY(eaveLeftX, dims);
  const ySoffitRight = evaluateTimberSnowShedCeilingY(eaveRightX, dims);
  const timberSlabH = Math.max(0.42, roofThick * 0.42);
  const snowSlabHValley = Math.max(0.64, roofThick - timberSlabH);
  const snowSlabHUphill = snowSlabHValley + 0.22;

  // Heavy transverse sloped cedar rafters every 3 m
  const rafterStep = dims.postSpacing * 0.5;
  const rafterZs = computeColonnadePostZOffsets(hl, rafterStep);
  for (let i = 0; i < rafterZs.length; i++) {
    const rz = rafterZs[i]!;
    bodyParts.push({
      geometry: buildOrientedTimberStrutGeometry(
        eaveLeftX - 0.15,
        ySoffitLeft + 0.18,
        rz,
        eaveRightX + 0.2,
        ySoffitRight + 0.18,
        rz,
        0.38,
        0.34,
      ),
      tile: 'cedarBeam',
      groupTiles: BEAM_GROUP_TILES,
    });
  }

  // Continuous sloped heavy cedar roof decking slab
  bodyParts.push({
    geometry: buildSlopedSlabGeometry(
      eaveLeftX,
      eaveRightX,
      roofZMin,
      roofZMax,
      ySoffitLeft + 0.12,
      ySoffitLeft + timberSlabH,
      ySoffitRight + 0.12,
      ySoffitRight + timberSlabH,
    ),
    tile: 'cedarBeam',
    groupTiles: ROOF_TIMBER_GROUP_TILES,
  });

  // 3 heavy longitudinal purlin beams tucked neatly under the decking
  for (const px of [-hw * 0.56, 0, hw * 0.56]) {
    const py = evaluateTimberSnowShedCeilingY(px, dims) + 0.16;
    bodyParts.push({
      geometry: new THREE.BoxGeometry(0.36, 0.3, hl * 2 + 1.8),
      tx: px,
      ty: py,
      tile: 'cedarBeam',
      groupTiles: { 4: 'cedarEnd', 5: 'cedarEnd' },
    });
  }

  // Thick snow-laden roof slab (total slab thickness timber + snow >= roofThick >= 0.85 m)
  bodyParts.push({
    geometry: buildSlopedSlabGeometry(
      eaveLeftX - 0.14,
      eaveRightX + 0.14,
      roofZMin - 0.12,
      roofZMax + 0.12,
      ySoffitLeft + timberSlabH - 0.04,
      ySoffitLeft + timberSlabH + snowSlabHUphill,
      ySoffitRight + timberSlabH - 0.04,
      ySoffitRight + timberSlabH + snowSlabHValley,
    ),
    tile: 'snowRoof',
  });

  // Pillowy sculpted overhanging snow cornice bolsters along valley & uphill eaves
  bodyParts.push(
    {
      geometry: buildSnowCorniceBolsterGeometry(hl * 2 + 2.1, 0.36, 0.44, 14),
      tx: eaveRightX + 0.16,
      ty: ySoffitRight + timberSlabH + snowSlabHValley * 0.55,
      ry: Math.PI * 0.5,
      tile: 'snowRoof',
    },
    {
      geometry: buildSnowCorniceBolsterGeometry(hl * 2 + 2.1, 0.42, 0.46, 14),
      tx: eaveLeftX - 0.14,
      ty: ySoffitLeft + timberSlabH + snowSlabHUphill * 0.55,
      ry: Math.PI * 0.5,
      tile: 'snowRoof',
    },
  );

  // Portal snow cornice brows framing +Z entry and -Z exit
  const midRoofY =
    0.5 * (ySoffitLeft + ySoffitRight) +
    timberSlabH +
    0.5 * (snowSlabHUphill + snowSlabHValley) * 0.65;
  const roofSlopeRz = -Math.atan2(ySoffitLeft - ySoffitRight, eaveRightX - eaveLeftX);
  for (const dir of [-1, 1] as const) {
    bodyParts.push({
      geometry: buildSnowCorniceBolsterGeometry(eaveRightX - eaveLeftX + 0.4, 0.32, 0.38, 10),
      ty: midRoofY,
      tz: dir * (hl + 1.05),
      rz: roofSlopeRz,
      tile: 'snowRoof',
    });
  }

  // 4. Hanging sculpted icicles along the outer valley eave (strictly outside colonnade posts!)
  const icicleCount = 15;
  for (let i = 0; i < icicleCount; i++) {
    const u = i / (icicleCount - 1);
    const iz = -hl - 0.4 + u * (hl * 2 + 0.8);
    const icicleLen = 0.52 + ((i * 37) % 5) * 0.12;
    const icicleRad = 0.08 + ((i * 19) % 3) * 0.025;
    bodyParts.push({
      geometry: new THREE.ConeGeometry(icicleRad, icicleLen, 5),
      tx: eaveRightX + 0.06,
      ty: ySoffitRight + timberSlabH - icicleLen * 0.5,
      tz: iz,
      rx: Math.PI,
      tile: 'icicleCrystal',
    });
  }

  const bodyGeo = buildMergedTexturedGeometry(
    bodyParts,
    SNOW_SHED_ATLAS_TILES,
    'TimberSnowShedBodyGeo',
    true,
  );
  const glowGeo = buildMergedColoredGeometry(glowParts, 'TimberSnowShedGlowGeo', false);
  return { bodyGeo, glowGeo };
}

function buildGlacialIceArchGeometries(
  dims: OverhangModelDimensions = GLACIAL_ICE_ARCH_DIMS,
): OverhangModelGeometries {
  const hw = dims.halfWidth;
  const hl = dims.halfLength;
  const clearHW = dims.clearHalfWidth;
  const clearH = Math.max(GLACIAL_ICE_ARCH_MIN_CLEARANCE_HEIGHT_M, dims.clearanceHeight);
  const roofThick = Math.max(SNOW_SHED_MIN_ROOF_THICKNESS_M, dims.roofThickness);
  const pillarT = dims.pillarThickness;
  const foundY = -dims.foundationDepth;
  const springY = Math.min(GLACIAL_ICE_ARCH_SPRING_HEIGHT_M, clearH * 0.55);
  const bayHalfL = Math.min(GLACIAL_ICE_ARCH_SIDE_BAY_HALF_LENGTH_M, hl * 0.62);

  const bodyParts: TexturedGeometryPart<SnowShedTileName>[] = [];
  const glowParts: ColoredGeometryPart[] = [];

  // 1. Four faceted granite & glacial-ice corner buttress piers (leaving open arched side bays -> openSideMask = 3)
  const pierLenZ = Math.max(2.6, hl - bayHalfL);
  const pierCenterZ = bayHalfL + pierLenZ * 0.5;
  const graniteTopY = springY * 0.66;
  const icePierH = springY + 0.65 - (graniteTopY - 0.35);

  for (const side of [-1, 1] as const) {
    for (const end of [-1, 1] as const) {
      // Rugged granite crag foundation pier
      bodyParts.push({
        geometry: buildTaperedPostGeometry(
          pillarT + 0.48,
          pierLenZ + 0.45,
          pillarT,
          pierLenZ,
          foundY,
          graniteTopY,
        ),
        tx: side * hw,
        tz: end * pierCenterZ,
        tile: 'graniteCrag',
      });

      // Outer angled granite buttress shoulder rooting the arch into the mountain
      bodyParts.push({
        geometry: buildTaperedPostGeometry(
          1.5,
          pierLenZ * 0.82,
          0.85,
          pierLenZ * 0.56,
          foundY + 0.14,
          graniteTopY * 0.85,
        ),
        tx: side * (hw + pillarT * 0.52),
        tz: end * pierCenterZ,
        rz: -side * 0.14,
        tile: 'graniteCrag',
      });

      // Upper sculpted turquoise ice pier block rising into the arch springline
      bodyParts.push({
        geometry: buildTaperedPostGeometry(
          pillarT + 0.12,
          pierLenZ + 0.12,
          pillarT * 0.92,
          pierLenZ * 0.94,
          graniteTopY - 0.35,
          graniteTopY - 0.35 + icePierH,
        ),
        tx: side * hw,
        tz: end * pierCenterZ,
        tile: 'glacialIce',
      });

      // Compact snow drift cushion tucked on the outer shoulder of each granite pier
      bodyParts.push({
        geometry: buildSnowCorniceBolsterGeometry(pierLenZ + 0.4, 0.34, 0.54, 8),
        tx: side * (hw + pillarT * 0.6),
        ty: graniteTopY * 0.82,
        tz: end * pierCenterZ,
        ry: Math.PI * 0.5,
        tile: 'snowRoof',
      });
    }

    // Sculpted side-arch lintel haunch framing the open side window bay (z in [-bayHalfL, +bayHalfL])
    bodyParts.push({
      geometry: buildOrientedTimberStrutGeometry(
        side * hw,
        springY + 0.25,
        -bayHalfL - 0.35,
        side * hw,
        springY + 1.05,
        0,
        pillarT * 0.86,
        0.95,
      ),
      tile: 'glacialIce',
    });
    bodyParts.push({
      geometry: buildOrientedTimberStrutGeometry(
        side * hw,
        springY + 1.05,
        0,
        side * hw,
        springY + 0.25,
        bayHalfL + 0.35,
        pillarT * 0.86,
        0.95,
      ),
      tile: 'glacialIce',
    });
  }

  // 2. Sculpted faceted vaulted glacial-ice arch ribs across 10 arch segments x 6 longitudinal bays
  const archSegs = 10;
  const zSegs = 6;
  const dz = (hl * 2) / zSegs;

  const evalInnerPoint = (sIdx: number, z: number): Vec3Tuple => {
    const t = (sIdx / archSegs) * Math.PI;
    const x = clearHW * Math.cos(t);
    const y = evaluateGlacialIceArchCeilingY(x, dims);
    return [x, y, z];
  };

  const evalOuterPoint = (sIdx: number, zIdx: number, z: number): Vec3Tuple => {
    const t = (sIdx / archSegs) * Math.PI;
    const cosT = Math.cos(t);
    const sinT = Math.sin(t);
    const zNorm = Math.abs(z) / Math.max(1e-4, hl);
    // Subtle faceted glacial crest modulation (always keeping outer >= inner + roofThick!)
    const crestBoost = (1 - zNorm * zNorm) * 0.36;
    const facetRipple = ((sIdx * 3 + zIdx * 5) % 3) * 0.14;
    const radialPad = pillarT * (0.65 + 0.38 * (1 - sinT));
    const vertThick = roofThick + crestBoost + facetRipple * sinT;

    const xIn = clearHW * cosT;
    const yIn = evaluateGlacialIceArchCeilingY(xIn, dims);
    const xOut = xIn + cosT * radialPad;
    const yOut = yIn + Math.max(roofThick * 0.72, vertThick * (0.45 + 0.55 * sinT));
    return [xOut, yOut, z];
  };

  for (let zi = 0; zi < zSegs; zi++) {
    const z0 = -hl + zi * dz;
    const z1 = z0 + dz;
    for (let si = 0; si < archSegs; si++) {
      const pIn00 = evalInnerPoint(si, z0);
      const pIn10 = evalInnerPoint(si + 1, z0);
      const pIn11 = evalInnerPoint(si + 1, z1);
      const pIn01 = evalInnerPoint(si, z1);

      const pOut00 = evalOuterPoint(si, zi, z0);
      const pOut10 = evalOuterPoint(si + 1, zi, z0);
      const pOut11 = evalOuterPoint(si + 1, zi + 1, z1);
      const pOut01 = evalOuterPoint(si, zi + 1, z1);

      const isCrownCap = si >= 3 && si <= 6;
      bodyParts.push({
        geometry: buildHexahedronPrismGeometry(
          pIn00,
          pIn10,
          pIn11,
          pIn01,
          pOut00,
          pOut10,
          pOut11,
          pOut01,
          isCrownCap ? 2 : 1,
          0,
          1,
        ),
        tile: 'glacialIce',
        groupTiles: VAULT_GROUP_TILES,
      });
    }
  }

  // 3. Sculpted snow-drift crown blanket resting atop the glacier arch ridge
  bodyParts.push({
    geometry: buildSnowCorniceBolsterGeometry(hl * 2 + 0.6, 0.52, 2.8, 12),
    ty: clearH + roofThick + 0.42,
    ry: Math.PI * 0.5,
    tile: 'snowRoof',
  });

  // Angular turquoise glacier crystal spires sprouting along the outer portal ridges
  for (const dir of [-1, 1] as const) {
    for (const side of [-1, 1] as const) {
      for (const [xFrac, len, rad, tilt] of [
        [0.42, 1.35, 0.34, 0.24],
        [0.72, 1.65, 0.42, 0.46],
      ] as const) {
        const cx = side * clearHW * xFrac;
        const cy = evaluateGlacialIceArchCeilingY(cx, dims) + roofThick + 0.28;
        bodyParts.push({
          geometry: new THREE.ConeGeometry(rad, len, 5),
          tx: cx,
          ty: cy,
          tz: dir * (hl - 0.35),
          rx: dir * 0.14,
          rz: -side * tilt,
          tile: 'icicleCrystal',
        });
      }

      // Outer-haunch hanging portal icicle teeth (strictly at |x| >= 5.2 m so apex clearance >= 6.5 m is untouched)
      for (const [xVal, len, rad] of [
        [5.4, 0.68, 0.11],
        [6.35, 0.86, 0.14],
      ] as const) {
        const ix = side * xVal;
        const iy = evaluateGlacialIceArchCeilingY(ix, dims);
        bodyParts.push({
          geometry: new THREE.ConeGeometry(rad, len, 5),
          tx: ix,
          ty: iy - len * 0.42,
          tz: dir * (hl - 0.12),
          rx: Math.PI,
          tile: 'icicleCrystal',
        });
      }
    }

    // Subtle luminous cyan crystal vein ribs along inner portal soffits (0 PointLights)
    for (const xVal of [-4.2, -1.8, 1.8, 4.2]) {
      const vx = xVal;
      const vy = evaluateGlacialIceArchCeilingY(vx, dims) + 0.06;
      glowParts.push({
        geometry: new THREE.OctahedronGeometry(0.24, 0),
        tx: vx,
        ty: vy,
        tz: dir * (hl - 0.45),
        sx: 0.7,
        sy: 0.45,
        sz: 2.2,
        color: '#8cf4ff',
      });
    }
  }

  const bodyGeo = buildMergedTexturedGeometry(
    bodyParts,
    SNOW_SHED_ATLAS_TILES,
    'GlacialIceArchBodyGeo',
    true,
  );
  const glowGeo = buildMergedColoredGeometry(glowParts, 'GlacialIceArchGlowGeo', false);
  return { bodyGeo, glowGeo };
}

/**
 * Builds canonical procedural geometries for `'timber_snow_shed'` or `'glacial_ice_arch'`.
 */
export function buildSnowShedGeometries(
  defId: OverhangDefId,
  dims: OverhangModelDimensions = OVERHANG_MODEL_DIMS[defId],
): OverhangModelGeometries {
  if (defId === GLACIAL_ICE_ARCH_DEF_ID) {
    return buildGlacialIceArchGeometries(dims);
  }
  return buildTimberSnowShedGeometries(dims);
}

export interface SnowShedAssets {
  readonly atlasTexture: THREE.Texture;
  readonly toonMaterial: THREE.MeshToonMaterial;
  readonly glowMaterial: THREE.MeshBasicMaterial;
  readonly outlineMaterial: THREE.Material | undefined;
  readonly variants: Readonly<Record<OverhangDefId, OverhangModelGeometries>>;
}

/**
 * Builds, paints, and caches the shared CanvasTexture atlas, toon/glow materials, and
 * procedural geometries for both `'timber_snow_shed'` and `'glacial_ice_arch'` under `GraphicsUtils`.
 */
export function createSnowShedAssets(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  outlineMaterial?: THREE.Material,
): SnowShedAssets {
  const timber = buildTimberSnowShedGeometries(TIMBER_SNOW_SHED_DIMS);
  const glacial = buildGlacialIceArchGeometries(GLACIAL_ICE_ARCH_DIMS);

  for (const geos of [timber, glacial]) {
    gfx.markAsCache(geos.bodyGeo, geos.bodyGeo.name);
    gfx.markAsCache(geos.glowGeo, geos.glowGeo.name);
  }

  const atlasTexture = createProceduralCanvasTexture(
    gfx,
    SNOW_SHED_ATLAS_SIZE,
    SNOW_SHED_ATLAS_SIZE,
    drawSnowShedAtlas,
    'SnowShedAtlasTex',
    [136, 154, 168, 255],
  );
  const toonMaterial = createTexturedToonMaterial(
    gfx,
    atlasTexture,
    materials.gradientMap,
    materials.sharedUniforms,
    'SnowShedToonMaterial',
  );

  return {
    atlasTexture,
    toonMaterial,
    glowMaterial: materials.beaconGlowMaterial,
    outlineMaterial,
    variants: {
      timber_snow_shed: timber,
      glacial_ice_arch: glacial,
    },
  };
}

export interface OverhangModelInstance {
  readonly group: THREE.Group;
  readonly bodyMesh: THREE.Mesh;
  readonly outlineMesh: THREE.Mesh | null;
  readonly glowMesh: THREE.Mesh;
}

/**
 * Instantiates a GraphicsUtils-tracked overhang model group (`castShadow = true` on structural
 * body mesh, `castShadow = false` on inverted-hull outline and unlit glow mesh).
 */
export function createOverhangModelGroup(
  gfx: GraphicsUtils,
  assets: SnowShedAssets,
  defId: OverhangDefId,
  index = 0,
): OverhangModelInstance {
  const tag = defId === GLACIAL_ICE_ARCH_DEF_ID ? 'GlacialIceArch' : 'TimberSnowShed';
  const geos = assets.variants[defId];

  const group = new THREE.Group();
  group.name = `${tag}_${index}`;

  const { mesh: bodyMesh, outline: outlineMesh } = addPartWithOptionalOutline(
    gfx,
    group,
    geos.bodyGeo,
    assets.toonMaterial,
    assets.outlineMaterial,
    `${tag}Body_${index}`,
    `${tag}Outline_${index}`,
  );
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;

  const glowMesh = gfx.createMesh(geos.glowGeo, assets.glowMaterial, `${tag}Glow_${index}`);
  glowMesh.castShadow = false;
  glowMesh.receiveShadow = false;
  group.add(glowMesh);

  return {
    group,
    bodyMesh,
    outlineMesh,
    glowMesh,
  };
}
