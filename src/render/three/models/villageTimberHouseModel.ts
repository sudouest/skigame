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

export const VILLAGE_TIMBER_HOUSE_ATLAS_SIZE = 512;

const CHIMNEY_BASE = { x: -0.45, y: 4.55, z: -1.45 } as const;
const CHIMNEY_HEIGHT = 1.5;

export const VILLAGE_TIMBER_HOUSE_SMOKE_ANCHOR: ChimneyEmitterAnchor = {
  x: CHIMNEY_BASE.x,
  y: CHIMNEY_BASE.y + CHIMNEY_HEIGHT + 0.08,
  z: CHIMNEY_BASE.z,
  tiltX: 0,
  tiltZ: 0,
  puffScale: 0.92,
};

export type VillageTimberHouseTileName =
  | 'creamStoneWall'
  | 'halfTimberPlaster'
  | 'cobblePlinth'
  | 'darkTimber'
  | 'roofSnow'
  | 'doorPlanks'
  | 'logEnd'
  | 'chimneyStone';

export const VILLAGE_TIMBER_HOUSE_ATLAS_TILES: Readonly<
  Record<VillageTimberHouseTileName, AtlasTileRect>
> = {
  creamStoneWall: makeAtlasTile(0, 0, 256, 256, VILLAGE_TIMBER_HOUSE_ATLAS_SIZE, 2),
  halfTimberPlaster: makeAtlasTile(256, 0, 256, 128, VILLAGE_TIMBER_HOUSE_ATLAS_SIZE, 2),
  cobblePlinth: makeAtlasTile(256, 128, 128, 128, VILLAGE_TIMBER_HOUSE_ATLAS_SIZE, 2),
  darkTimber: makeAtlasTile(384, 128, 128, 128, VILLAGE_TIMBER_HOUSE_ATLAS_SIZE, 2),
  roofSnow: makeAtlasTile(0, 256, 256, 256, VILLAGE_TIMBER_HOUSE_ATLAS_SIZE, 2),
  doorPlanks: makeAtlasTile(256, 256, 128, 128, VILLAGE_TIMBER_HOUSE_ATLAS_SIZE, 2),
  logEnd: makeAtlasTile(384, 256, 128, 128, VILLAGE_TIMBER_HOUSE_ATLAS_SIZE, 2),
  chimneyStone: makeAtlasTile(256, 384, 256, 128, VILLAGE_TIMBER_HOUSE_ATLAS_SIZE, 2),
};

export function drawVillageTimberHouseAtlas(ctx: CanvasRenderingContext2D): void {
  const ink = '#362111';
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Warm cream stucco with subtle sandstone quoins & courses (House #2 reference)
  paintAtlasTile(ctx, VILLAGE_TIMBER_HOUSE_ATLAS_TILES.creamStoneWall, (t) => {
    ctx.fillStyle = '#e6d7ba';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    const blockH = 32;
    for (let r = 0; r < 8; r++) {
      const y = t.py + r * blockH;
      const off = (r % 2) * 32;
      for (let x = -32; x < t.pw; x += 64) {
        ctx.fillStyle = (r + Math.floor(x / 64)) % 3 === 0 ? '#ddcca9' : '#ebe0c9';
        ctx.fillRect(t.px + x + off + 2, y + 2, 60, blockH - 4);
        ctx.strokeStyle = '#baa581';
        ctx.lineWidth = 2.5;
        ctx.strokeRect(t.px + x + off + 2, y + 2, 60, blockH - 4);
      }
    }
  });

  // Cream plaster gable framed with crisp dark chocolate half-timber studs & braces
  paintAtlasTile(ctx, VILLAGE_TIMBER_HOUSE_ATLAS_TILES.halfTimberPlaster, (t) => {
    ctx.fillStyle = '#eee3cc';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#4e2b15';
    ctx.lineWidth = 10;
    ctx.strokeRect(t.px + 5, t.py + 5, t.pw - 10, t.ph - 10);
    // Vertical studs
    for (const xFrac of [0.28, 0.5, 0.72]) {
      ctx.beginPath();
      ctx.moveTo(t.px + t.pw * xFrac, t.py);
      ctx.lineTo(t.px + t.pw * xFrac, t.py + t.ph);
      ctx.stroke();
    }
    // Cross-beam & diagonal alpine braces
    ctx.beginPath();
    ctx.moveTo(t.px, t.py + t.ph * 0.55);
    ctx.lineTo(t.px + t.pw, t.py + t.ph * 0.55);
    ctx.moveTo(t.px + 8, t.py + t.ph - 8);
    ctx.lineTo(t.px + t.pw * 0.28, t.py + t.ph * 0.55);
    ctx.moveTo(t.px + t.pw - 8, t.py + t.ph - 8);
    ctx.lineTo(t.px + t.pw * 0.72, t.py + t.ph * 0.55);
    ctx.stroke();
  });

  paintAtlasTile(ctx, VILLAGE_TIMBER_HOUSE_ATLAS_TILES.cobblePlinth, (t) => {
    ctx.fillStyle = '#858380';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    for (let r = 0; r < 4; r++) {
      const y = t.py + r * 32;
      const off = (r % 2) * 18;
      for (let x = -18; x < t.pw; x += 36) {
        ctx.fillStyle = (r + Math.floor(x / 36)) % 2 === 0 ? '#97948f' : '#7b7874';
        ctx.beginPath();
        ctx.roundRect(t.px + x + off + 3, y + 3, 30, 26, 6);
        ctx.fill();
        ctx.strokeStyle = '#4a4744';
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }
    }
  });

  paintAtlasTile(ctx, VILLAGE_TIMBER_HOUSE_ATLAS_TILES.darkTimber, (t) => {
    ctx.fillStyle = '#5c3419';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#361b0a';
    ctx.lineWidth = 3;
    for (const yOff of [30, 64, 98]) {
      ctx.beginPath();
      ctx.moveTo(t.px, t.py + yOff);
      ctx.lineTo(t.px + t.pw, t.py + yOff);
      ctx.stroke();
    }
  });

  drawSnowBankTile(
    ctx,
    VILLAGE_TIMBER_HOUSE_ATLAS_TILES.roofSnow,
    ['#fbfdff', '#eef5fc', '#d1e1f0'],
    '#b5cbe0',
    24,
    118,
    92,
    232,
    126,
  );

  drawVerticalPlanksTile(ctx, VILLAGE_TIMBER_HOUSE_ATLAS_TILES.doorPlanks, {
    baseColor: '#8d5326',
    evenColor: '#985c2d',
    oddColor: '#814a20',
    plankCount: 4,
    ink,
    borderWidth: 5,
  });

  drawLogEndTile(ctx, VILLAGE_TIMBER_HOUSE_ATLAS_TILES.logEnd, {
    ink,
    withOuterBarkRing: true,
    spiralTurns: 2.6,
    spiralSteps: 56,
  });

  paintAtlasTile(ctx, VILLAGE_TIMBER_HOUSE_ATLAS_TILES.chimneyStone, (t) => {
    ctx.fillStyle = '#999289';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    for (let r = 0; r < 4; r++) {
      const y = t.py + r * 32;
      const off = (r % 2) * 24;
      for (let x = -24; x < t.pw; x += 48) {
        ctx.fillStyle = (r + Math.floor(x / 48)) % 2 === 0 ? '#a8a198' : '#8a8279';
        ctx.fillRect(t.px + x + off + 2, y + 2, 44, 28);
        ctx.strokeStyle = '#534c45';
        ctx.lineWidth = 3;
        ctx.strokeRect(t.px + x + off + 2, y + 2, 44, 28);
      }
    }
  });

  ctx.restore();
}

const FIREWOOD_GROUPS: Readonly<
  Record<number, VillageTimberHouseTileName | TileMappingSpec<VillageTimberHouseTileName>>
> = {
  0: 'darkTimber',
  1: 'logEnd',
  2: 'logEnd',
};

export interface VillageTimberHouseGeometries {
  readonly houseGeo: THREE.BufferGeometry;
  readonly houseGlowGeo: THREE.BufferGeometry;
}

/**
 * Builds House #2 from the reference sheet: a cream stucco/stone alpine house with a
 * dark half-timbered gable pediment, snow-topped flowerbox window, stone chimney, and
 * attached `-X` snow-roofed firewood woodshed with stacked logs & wooden bucket.
 */
export function buildVillageTimberHouseGeometries(): VillageTimberHouseGeometries {
  const parts: TexturedGeometryPart<VillageTimberHouseTileName>[] = [];
  const glowParts: ColoredGeometryPart[] = [];

  // 1. Snow foundation skirt (y down to -1.2 m) + cobble plinth + cream stone ground story
  parts.push(
    { geometry: new THREE.BoxGeometry(4.65, 1.24, 5.1), tile: 'roofSnow', ty: -0.58 },
    { geometry: new THREE.BoxGeometry(4.52, 0.44, 4.92), tile: 'cobblePlinth', ty: 0.22 },
    { geometry: new THREE.BoxGeometry(4.36, 2.38, 4.76), tile: 'creamStoneWall', ty: 1.56 },
    // Dark timber horizontal belt beam separating ground floor & half-timbered gable
    { geometry: new THREE.BoxGeometry(4.58, 0.2, 4.96), tile: 'darkTimber', ty: 2.75 },
    // Corner dark timber posts
    { geometry: new THREE.BoxGeometry(0.24, 2.55, 0.24), tile: 'darkTimber', tx: -2.14, ty: 1.5, tz: 2.34 },
    { geometry: new THREE.BoxGeometry(0.24, 2.55, 0.24), tile: 'darkTimber', tx: 2.14, ty: 1.5, tz: 2.34 },
    { geometry: new THREE.BoxGeometry(0.24, 2.55, 0.24), tile: 'darkTimber', tx: -2.14, ty: 1.5, tz: -2.34 },
    { geometry: new THREE.BoxGeometry(0.24, 2.55, 0.24), tile: 'darkTimber', tx: 2.14, ty: 1.5, tz: -2.34 },
  );

  // 2. Half-timbered gable pediment & thick snow-capped pitched roof
  parts.push(
    {
      geometry: buildTriangularPedimentPrismGeometry(2.2, 2.8, 4.82, 2.35),
      tile: 'halfTimberPlaster',
      groupTiles: { 0: 'halfTimberPlaster', 1: 'darkTimber' },
    },
    { geometry: new THREE.BoxGeometry(3.25, 0.22, 5.56), tile: 'darkTimber', tx: -1.32, ty: 3.92, rz: 0.76 },
    { geometry: new THREE.BoxGeometry(3.25, 0.22, 5.56), tile: 'darkTimber', tx: 1.32, ty: 3.92, rz: -0.76 },
    { geometry: new THREE.BoxGeometry(3.38, 0.36, 5.64), tile: 'roofSnow', tx: -1.34, ty: 4.14, rz: 0.76 },
    { geometry: new THREE.BoxGeometry(3.38, 0.36, 5.64), tile: 'roofSnow', tx: 1.34, ty: 4.14, rz: -0.76 },
    { geometry: new THREE.CylinderGeometry(0.24, 0.24, 5.66, 8), tile: 'roofSnow', ty: 5.18, rx: Math.PI * 0.5 },
  );

  // Sturdy stone chimney
  parts.push(
    { geometry: new THREE.BoxGeometry(0.76, CHIMNEY_HEIGHT, 0.76), tile: 'chimneyStone', tx: CHIMNEY_BASE.x, ty: CHIMNEY_BASE.y + CHIMNEY_HEIGHT * 0.5, tz: CHIMNEY_BASE.z },
    { geometry: new THREE.BoxGeometry(0.92, 0.14, 0.92), tile: 'cobblePlinth', tx: CHIMNEY_BASE.x, ty: CHIMNEY_BASE.y + CHIMNEY_HEIGHT, tz: CHIMNEY_BASE.z },
  );

  // 3. Front (+Z) arched plank door with stone arch trim + stepping stones
  parts.push(
    { geometry: new THREE.BoxGeometry(1.34, 1.98, 0.2), tile: 'cobblePlinth', tx: 0.85, ty: 1.04, tz: 2.38 },
    { geometry: new THREE.BoxGeometry(1.02, 1.82, 0.14), tile: 'doorPlanks', tx: 0.85, ty: 0.96, tz: 2.46 },
    { geometry: new THREE.CylinderGeometry(0.51, 0.51, 0.14, 12), tile: 'doorPlanks', tx: 0.85, ty: 1.86, tz: 2.46, rx: Math.PI * 0.5 },
    { geometry: new THREE.BoxGeometry(1.24, 0.14, 0.42), tile: 'cobblePlinth', tx: 0.85, ty: 0.08, tz: 2.66 },
  );

  // Front glowing paned window + snow-topped flowerbox
  parts.push(
    { geometry: new THREE.BoxGeometry(1.08, 1.08, 0.18), tile: 'darkTimber', tx: -0.92, ty: 1.48, tz: 2.38 },
    { geometry: new THREE.BoxGeometry(1.16, 0.26, 0.34), tile: 'darkTimber', tx: -0.92, ty: 0.84, tz: 2.52 },
    { geometry: new THREE.BoxGeometry(1.18, 0.1, 0.36), tile: 'roofSnow', tx: -0.92, ty: 0.98, tz: 2.52 },
  );
  glowParts.push(
    { geometry: new THREE.BoxGeometry(0.88, 0.88, 0.05), color: '#ffe066', tx: -0.92, ty: 1.48, tz: 2.48 },
    { geometry: new THREE.BoxGeometry(0.9, 0.06, 0.074), color: '#3b1d0c', tx: -0.92, ty: 1.48, tz: 2.49 },
    { geometry: new THREE.BoxGeometry(0.06, 0.9, 0.062), color: '#3b1d0c', tx: -0.92, ty: 1.48, tz: 2.49 },
  );

  // Front attic window (+Z & -Z)
  for (const zSign of [-1, 1] as const) {
    const wz = zSign * 2.42;
    parts.push({ geometry: new THREE.BoxGeometry(0.86, 0.86, 0.16), tile: 'darkTimber', ty: 3.65, tz: wz });
    glowParts.push(
      { geometry: new THREE.BoxGeometry(0.68, 0.68, 0.05), color: '#ffe066', ty: 3.65, tz: wz + zSign * 0.09 },
      { geometry: new THREE.BoxGeometry(0.7, 0.055, 0.072), color: '#3b1d0c', ty: 3.65, tz: wz + zSign * 0.1 },
      { geometry: new THREE.BoxGeometry(0.055, 0.7, 0.06), color: '#3b1d0c', ty: 3.65, tz: wz + zSign * 0.1 },
    );
  }

  // Side (+X) glowing windows
  for (const wz of [-0.95, 0.95]) {
    parts.push({ geometry: new THREE.BoxGeometry(0.18, 1.0, 0.96), tile: 'darkTimber', tx: 2.2, ty: 1.48, tz: wz });
    glowParts.push(
      { geometry: new THREE.BoxGeometry(0.05, 0.82, 0.78), color: '#ffe066', tx: 2.3, ty: 1.48, tz: wz },
      { geometry: new THREE.BoxGeometry(0.072, 0.055, 0.8), color: '#3b1d0c', tx: 2.31, ty: 1.48, tz: wz },
      { geometry: new THREE.BoxGeometry(0.06, 0.8, 0.055), color: '#3b1d0c', tx: 2.31, ty: 1.48, tz: wz },
    );
  }

  // 4. Attached lean-to firewood woodshed on -X side (x in [-3.6, -2.18]) + small bucket
  parts.push(
    { geometry: new THREE.BoxGeometry(1.48, 0.8, 2.58), tile: 'roofSnow', tx: -2.86, ty: -0.35, tz: 0 },
    { geometry: new THREE.BoxGeometry(0.16, 1.85, 0.16), tile: 'darkTimber', tx: -3.48, ty: 0.92, tz: 1.15 },
    { geometry: new THREE.BoxGeometry(0.16, 1.85, 0.16), tile: 'darkTimber', tx: -3.48, ty: 0.92, tz: -1.15 },
    { geometry: new THREE.BoxGeometry(1.68, 0.14, 2.74), tile: 'darkTimber', tx: -2.86, ty: 2.02, rz: 0.34 },
    { geometry: new THREE.BoxGeometry(1.74, 0.24, 2.8), tile: 'roofSnow', tx: -2.88, ty: 2.18, rz: 0.34 },
    // Small wooden bucket beside front shed post
    { geometry: new THREE.CylinderGeometry(0.22, 0.18, 0.36, 9), tile: 'doorPlanks', tx: -2.48, ty: 0.18, tz: 1.54 },
  );
  for (let row = 0; row < 4; row++) {
    const count = row === 3 ? 2 : 3;
    const ly = 0.2 + row * 0.32;
    for (let c = 0; c < count; c++) {
      parts.push({
        geometry: new THREE.CylinderGeometry(0.15, 0.15, 2.05, 8),
        tile: 'darkTimber',
        groupTiles: FIREWOOD_GROUPS,
        tx: -2.46 - c * 0.34 - (row % 2 === 1 ? 0.12 : 0),
        ty: ly,
        rx: Math.PI * 0.5,
      });
    }
  }

  const houseGeo = buildMergedTexturedGeometry(
    parts,
    VILLAGE_TIMBER_HOUSE_ATLAS_TILES,
    'VillageTimberHouseGeo',
    true,
  );
  const houseGlowGeo = buildMergedColoredGeometry(glowParts, 'VillageTimberHouseGlowGeo', false);
  return { houseGeo, houseGlowGeo };
}

export function createVillageTimberHouseLandmarkDef(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  outlineMaterial?: THREE.Material,
): LandmarkModelDef {
  const { houseGeo, houseGlowGeo } = buildVillageTimberHouseGeometries();
  return createFolkBuildingLandmarkDef(gfx, materials, outlineMaterial, {
    id: 'proc:cabin:village_timber_house',
    poolCapacity: 20,
    smokeAnchors: [VILLAGE_TIMBER_HOUSE_SMOKE_ANCHOR],
    buildingGeo: houseGeo,
    glowGeo: houseGlowGeo,
    atlasSize: VILLAGE_TIMBER_HOUSE_ATLAS_SIZE,
    drawAtlas: drawVillageTimberHouseAtlas,
    atlasLabel: 'VillageTimberHouseAtlasTex',
    atlasFallbackRgba: [230, 215, 186, 255],
    materialLabel: 'VillageTimberHouseToonMaterial',
    instancePrefix: 'VillageTimberHouse',
  });
}
