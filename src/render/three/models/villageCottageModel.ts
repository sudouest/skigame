import * as THREE from 'three';
import type { GraphicsUtils } from '../graphicsUtils';
import type { ChimneyEmitterAnchor, LandmarkModelDef } from '../landmarkTypes';
import type { SharedToonMaterials } from '../toonMaterials';
import {
  createFolkBuildingLandmarkDef,
  drawLogEndTile,
  drawSnowBankTile,
  drawVerticalPlanksTile,
} from './folkBuildingPrimitives';
import {
  type AtlasTileRect,
  buildMergedColoredGeometry,
  buildMergedTexturedGeometry,
  buildTriangularPedimentPrismGeometry,
  type ColoredGeometryPart,
  makeAtlasTile,
  paintAtlasTile,
  type TexturedGeometryPart,
  type TileMappingSpec,
} from './proceduralModelUtils';

export const VILLAGE_COTTAGE_ATLAS_SIZE = 512;

const STOVEPIPE_BASE = { x: -1.18, y: 4.05, z: -0.68 } as const;
const STOVEPIPE_HEIGHT = 1.48;

export const VILLAGE_COTTAGE_SMOKE_ANCHOR: ChimneyEmitterAnchor = {
  x: STOVEPIPE_BASE.x,
  y: STOVEPIPE_BASE.y + STOVEPIPE_HEIGHT + 0.08,
  z: STOVEPIPE_BASE.z,
  tiltX: 0,
  tiltZ: 0,
  puffScale: 0.9,
};

export type VillageCottageTileName =
  | 'wallPlanks'
  | 'darkTrim'
  | 'roofSnow'
  | 'doorPlanks'
  | 'wreath'
  | 'logEnd'
  | 'stovepipe'
  | 'snowShadow';

export const VILLAGE_COTTAGE_ATLAS_TILES: Readonly<Record<VillageCottageTileName, AtlasTileRect>> = {
  wallPlanks: makeAtlasTile(0, 0, 256, 256, VILLAGE_COTTAGE_ATLAS_SIZE, 2),
  darkTrim: makeAtlasTile(256, 0, 256, 128, VILLAGE_COTTAGE_ATLAS_SIZE, 2),
  doorPlanks: makeAtlasTile(256, 128, 128, 128, VILLAGE_COTTAGE_ATLAS_SIZE, 2),
  wreath: makeAtlasTile(384, 128, 128, 128, VILLAGE_COTTAGE_ATLAS_SIZE, 2),
  roofSnow: makeAtlasTile(0, 256, 256, 256, VILLAGE_COTTAGE_ATLAS_SIZE, 2),
  logEnd: makeAtlasTile(256, 256, 128, 128, VILLAGE_COTTAGE_ATLAS_SIZE, 2),
  stovepipe: makeAtlasTile(384, 256, 128, 128, VILLAGE_COTTAGE_ATLAS_SIZE, 2),
  snowShadow: makeAtlasTile(256, 384, 256, 128, VILLAGE_COTTAGE_ATLAS_SIZE, 2),
};

export function drawVillageCottageAtlas(ctx: CanvasRenderingContext2D): void {
  const ink = '#2b160a';
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  drawVerticalPlanksTile(ctx, VILLAGE_COTTAGE_ATLAS_TILES.wallPlanks, {
    baseColor: '#b97e3f',
    evenColor: '#c28848',
    oddColor: '#aa7034',
    plankCount: 6,
    ink,
    seamWidth: 3.5,
    grainColor: '#7a4b1f',
  });

  paintAtlasTile(ctx, VILLAGE_COTTAGE_ATLAS_TILES.darkTrim, (t) => {
    ctx.fillStyle = '#4e2712';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#331708';
    ctx.lineWidth = 3;
    for (const yOff of [30, 64, 98]) {
      ctx.beginPath();
      ctx.moveTo(t.px, t.py + yOff);
      ctx.lineTo(t.px + t.pw, t.py + yOff);
      ctx.stroke();
    }
  });

  drawVerticalPlanksTile(ctx, VILLAGE_COTTAGE_ATLAS_TILES.doorPlanks, {
    baseColor: '#8d5326',
    evenColor: '#985c2d',
    oddColor: '#814a20',
    plankCount: 4,
    ink,
    borderWidth: 6,
  });

  // Festive evergreen door wreath with crimson bow
  paintAtlasTile(ctx, VILLAGE_COTTAGE_ATLAS_TILES.wreath, (t) => {
    ctx.fillStyle = '#2a5a3d';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    const cx = t.px + t.pw * 0.5;
    const cy = t.py + t.ph * 0.5;
    ctx.strokeStyle = '#3f8358';
    ctx.lineWidth = 18;
    ctx.beginPath();
    ctx.arc(cx, cy, 36, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#c93428';
    ctx.beginPath();
    ctx.arc(cx, cy + 34, 11, 0, Math.PI * 2);
    ctx.arc(cx - 28, cy - 18, 6, 0, Math.PI * 2);
    ctx.arc(cx + 28, cy - 18, 6, 0, Math.PI * 2);
    ctx.fill();
  });

  drawSnowBankTile(
    ctx,
    VILLAGE_COTTAGE_ATLAS_TILES.roofSnow,
    ['#fbfdff', '#eef5fc', '#d1e1f0'],
    '#b5cbe0',
    24,
    118,
    92,
    232,
    126,
  );

  drawLogEndTile(ctx, VILLAGE_COTTAGE_ATLAS_TILES.logEnd, {
    ink,
    withOuterBarkRing: true,
    spiralTurns: 2.8,
    spiralSteps: 64,
  });

  paintAtlasTile(ctx, VILLAGE_COTTAGE_ATLAS_TILES.stovepipe, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py);
    grad.addColorStop(0, '#292e36');
    grad.addColorStop(0.5, '#474f5e');
    grad.addColorStop(1, '#20242b');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#181a20';
    ctx.lineWidth = 4;
    ctx.strokeRect(t.px + 2, t.py + 2, t.pw - 4, t.ph - 4);
  });

  drawSnowBankTile(
    ctx,
    VILLAGE_COTTAGE_ATLAS_TILES.snowShadow,
    ['#eef5fb', '#d5e4f0', '#bdd2e4'],
    '#aac1d6',
    22,
    60,
    46,
    234,
    66,
  );

  ctx.restore();
}

const FIREWOOD_GROUPS: Readonly<Record<number, VillageCottageTileName | TileMappingSpec<VillageCottageTileName>>> = {
  0: 'darkTrim',
  1: 'logEnd',
  2: 'logEnd',
};

export interface VillageCottageGeometries {
  readonly cottageGeo: THREE.BufferGeometry;
  readonly cottageGlowGeo: THREE.BufferGeometry;
}

/**
 * Builds the right-side Alpine Village timber cottage (`~6.6 m` wide including attached `+X`
 * firewood lean-to woodshed, peak `~5.2 m` / stovepipe `~5.6 m`).
 * Under `'faceTrail'` on the right side (`x > 0`), local `+Z` door faces the runway and
 * local `+X` woodshed faces the camera — matching the reference artwork.
 */
export function buildVillageCottageGeometries(): VillageCottageGeometries {
  const parts: TexturedGeometryPart<VillageCottageTileName>[] = [];
  const glowParts: ColoredGeometryPart[] = [];

  // 1. Snow foundation skirt (y down to -1.16 m) + main plank body + dark corner posts
  parts.push(
    {
      geometry: new THREE.BoxGeometry(4.55, 1.24, 4.9),
      tile: 'snowShadow',
      ty: -0.54,
    },
    {
      geometry: new THREE.BoxGeometry(4.3, 2.55, 4.6),
      tile: 'wallPlanks',
      ty: 1.275,
    },
  );
  for (const cx of [-2.14, 2.14]) {
    for (const cz of [-2.28, 2.28]) {
      parts.push({
        geometry: new THREE.BoxGeometry(0.24, 2.66, 0.24),
        tile: 'darkTrim',
        tx: cx,
        ty: 1.33,
        tz: cz,
      });
    }
  }

  // 2. Gable pediment & thick snow-capped pitched roof
  parts.push(
    {
      geometry: buildTriangularPedimentPrismGeometry(2.15, 2.55, 4.62, 2.3),
      tile: 'wallPlanks',
      groupTiles: { 0: 'wallPlanks', 1: 'darkTrim' },
    },
    // Left (-X) and Right (+X) roof slopes + snow caps
    {
      geometry: new THREE.BoxGeometry(3.25, 0.22, 5.42),
      tile: 'darkTrim',
      tx: -1.32,
      ty: 3.55,
      tz: 0,
      rz: 0.72,
    },
    {
      geometry: new THREE.BoxGeometry(3.25, 0.22, 5.42),
      tile: 'darkTrim',
      tx: 1.32,
      ty: 3.55,
      tz: 0,
      rz: -0.72,
    },
    {
      geometry: new THREE.BoxGeometry(3.38, 0.34, 5.5),
      tile: 'roofSnow',
      tx: -1.34,
      ty: 3.76,
      tz: 0,
      rz: 0.72,
    },
    {
      geometry: new THREE.BoxGeometry(3.38, 0.34, 5.5),
      tile: 'roofSnow',
      tx: 1.34,
      ty: 3.76,
      tz: 0,
      rz: -0.72,
    },
    // Ridge snow cap
    {
      geometry: new THREE.CylinderGeometry(0.24, 0.24, 5.52, 8),
      tile: 'roofSnow',
      tx: 0,
      ty: 4.86,
      tz: 0,
      rx: Math.PI * 0.5,
    },
  );

  // 3. Front door (+Z) with snow lintel, festive wreath, and glowing wall lantern
  parts.push(
    {
      geometry: new THREE.BoxGeometry(1.36, 2.02, 0.22),
      tile: 'darkTrim',
      tx: -0.35,
      ty: 1.01,
      tz: 2.32,
    },
    {
      geometry: new THREE.BoxGeometry(1.06, 1.88, 0.14),
      tile: 'doorPlanks',
      tx: -0.35,
      ty: 0.94,
      tz: 2.39,
    },
    {
      geometry: new THREE.BoxGeometry(1.48, 0.12, 0.34),
      tile: 'roofSnow',
      tx: -0.35,
      ty: 2.08,
      tz: 2.4,
    },
    // Festive wreath
    {
      geometry: new THREE.TorusGeometry(0.24, 0.075, 7, 14),
      tile: 'wreath',
      tx: -0.35,
      ty: 1.42,
      tz: 2.5,
    },
    // Warm bracket lantern beside door (housing y in [1.48, 1.84], glow core strictly inset)
    {
      geometry: new THREE.BoxGeometry(0.26, 0.36, 0.26),
      tile: 'stovepipe',
      tx: 0.58,
      ty: 1.66,
      tz: 2.48,
    },
  );
  glowParts.push({
    geometry: new THREE.BoxGeometry(0.22, 0.26, 0.22),
    color: '#ffe066',
    tx: 0.58,
    ty: 1.66,
    tz: 2.52,
  });

  // 4. Warm golden 4-pane windows on front (+Z) and both side walls (-X, +X upper gable)
  // Stagger horizontal vs vertical mullion depth (0.074 vs 0.062) to avoid coplanar Z-fighting.
  // Front right window
  parts.push({
    geometry: new THREE.BoxGeometry(1.02, 1.02, 0.2),
    tile: 'darkTrim',
    tx: 1.18,
    ty: 1.28,
    tz: 2.32,
  });
  glowParts.push(
    { geometry: new THREE.BoxGeometry(0.84, 0.84, 0.05), color: '#ffe066', tx: 1.18, ty: 1.28, tz: 2.42 },
    { geometry: new THREE.BoxGeometry(0.86, 0.06, 0.074), color: '#3b1d0c', tx: 1.18, ty: 1.28, tz: 2.43 },
    { geometry: new THREE.BoxGeometry(0.06, 0.86, 0.062), color: '#3b1d0c', tx: 1.18, ty: 1.28, tz: 2.43 },
  );

  // Front attic window
  parts.push({
    geometry: new THREE.CylinderGeometry(0.46, 0.46, 0.18, 12),
    tile: 'darkTrim',
    tx: 0,
    ty: 3.42,
    tz: 2.32,
    rx: Math.PI * 0.5,
  });
  glowParts.push(
    { geometry: new THREE.CylinderGeometry(0.36, 0.36, 0.05, 12), color: '#ffe066', tx: 0, ty: 3.42, tz: 2.42, rx: Math.PI * 0.5 },
    { geometry: new THREE.BoxGeometry(0.72, 0.05, 0.074), color: '#3b1d0c', tx: 0, ty: 3.42, tz: 2.43 },
    { geometry: new THREE.BoxGeometry(0.05, 0.72, 0.062), color: '#3b1d0c', tx: 0, ty: 3.42, tz: 2.43 },
  );

  // Side windows (-X wall)
  for (const wz of [-0.9, 0.9]) {
    parts.push({
      geometry: new THREE.BoxGeometry(0.2, 0.98, 0.98),
      tile: 'darkTrim',
      tx: -2.16,
      ty: 1.32,
      tz: wz,
    });
    glowParts.push(
      { geometry: new THREE.BoxGeometry(0.05, 0.8, 0.8), color: '#ffe066', tx: -2.26, ty: 1.32, tz: wz },
      { geometry: new THREE.BoxGeometry(0.074, 0.06, 0.82), color: '#3b1d0c', tx: -2.27, ty: 1.32, tz: wz },
      { geometry: new THREE.BoxGeometry(0.062, 0.82, 0.06), color: '#3b1d0c', tx: -2.27, ty: 1.32, tz: wz },
    );
  }

  // 5. Dark iron stovepipe chimney on -X roof slope with rain cap
  parts.push(
    {
      geometry: new THREE.CylinderGeometry(0.18, 0.22, STOVEPIPE_HEIGHT, 10),
      tile: 'stovepipe',
      tx: STOVEPIPE_BASE.x,
      ty: STOVEPIPE_BASE.y + STOVEPIPE_HEIGHT * 0.5,
      tz: STOVEPIPE_BASE.z,
    },
    {
      geometry: new THREE.ConeGeometry(0.32, 0.2, 10),
      tile: 'stovepipe',
      tx: STOVEPIPE_BASE.x,
      ty: STOVEPIPE_BASE.y + STOVEPIPE_HEIGHT + 0.14,
      tz: STOVEPIPE_BASE.z,
    },
  );

  // 6. Attached lean-to firewood woodshed on local +X wall (faces camera under 'faceTrail' on right!)
  parts.push(
    {
      geometry: new THREE.BoxGeometry(1.88, 1.0, 2.95),
      tile: 'snowShadow',
      tx: 3.04,
      ty: -0.45,
      tz: 0,
    },
    // Outer support posts
    { geometry: new THREE.BoxGeometry(0.18, 1.85, 0.18), tile: 'darkTrim', tx: 3.85, ty: 0.92, tz: 1.32 },
    { geometry: new THREE.BoxGeometry(0.18, 1.85, 0.18), tile: 'darkTrim', tx: 3.85, ty: 0.92, tz: -1.32 },
    // Lean-to sloped roof & snow blanket
    {
      geometry: new THREE.BoxGeometry(2.15, 0.14, 3.15),
      tile: 'darkTrim',
      tx: 3.05,
      ty: 2.08,
      tz: 0,
      rz: -0.34,
    },
    {
      geometry: new THREE.BoxGeometry(2.2, 0.24, 3.2),
      tile: 'roofSnow',
      tx: 3.06,
      ty: 2.24,
      tz: 0,
      rz: -0.34,
    },
  );

  // Stacked split firewood logs showing circular end-grain facing +Z (and -Z)
  for (let row = 0; row < 4; row++) {
    const count = row === 3 ? 3 : 4;
    const ly = 0.22 + row * 0.34;
    for (let c = 0; c < count; c++) {
      const lx = 2.46 + c * 0.38 + (row % 2 === 1 ? 0.12 : 0);
      parts.push({
        geometry: new THREE.CylinderGeometry(0.165, 0.165, 2.4, 8),
        tile: 'darkTrim',
        groupTiles: FIREWOOD_GROUPS,
        tx: lx,
        ty: ly,
        tz: 0,
        rx: Math.PI * 0.5,
      });
    }
  }

  const cottageGeo = buildMergedTexturedGeometry(
    parts,
    VILLAGE_COTTAGE_ATLAS_TILES,
    'VillageCottageGeo',
    true,
  );
  const cottageGlowGeo = buildMergedColoredGeometry(glowParts, 'VillageCottageGlowGeo', false);
  return { cottageGeo, cottageGlowGeo };
}

export function createVillageCottageLandmarkDef(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  outlineMaterial?: THREE.Material,
): LandmarkModelDef {
  const { cottageGeo, cottageGlowGeo } = buildVillageCottageGeometries();
  return createFolkBuildingLandmarkDef(gfx, materials, outlineMaterial, {
    id: 'proc:cabin:village_cottage',
    poolCapacity: 14,
    smokeAnchors: [VILLAGE_COTTAGE_SMOKE_ANCHOR],
    buildingGeo: cottageGeo,
    glowGeo: cottageGlowGeo,
    atlasSize: VILLAGE_COTTAGE_ATLAS_SIZE,
    drawAtlas: drawVillageCottageAtlas,
    atlasLabel: 'VillageCottageAtlasTex',
    atlasFallbackRgba: [194, 136, 72, 255],
    materialLabel: 'VillageCottageToonMaterial',
    instancePrefix: 'VillageCottage',
  });
}
