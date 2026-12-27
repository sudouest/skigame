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

export const VILLAGE_GRAND_CHALET_ATLAS_SIZE = 512;

const CHIMNEY_BASE = { x: -1.18, y: 6.1, z: -1.15 } as const;
const CHIMNEY_HEIGHT = 1.55;

export const VILLAGE_GRAND_CHALET_SMOKE_ANCHOR: ChimneyEmitterAnchor = {
  x: CHIMNEY_BASE.x,
  y: CHIMNEY_BASE.y + CHIMNEY_HEIGHT + 0.08,
  z: CHIMNEY_BASE.z,
  tiltX: 0,
  tiltZ: 0,
  puffScale: 1.05,
};

export type VillageGrandChaletTileName =
  | 'stoneGroundWall'
  | 'cedarPlanks'
  | 'darkTimber'
  | 'redShutter'
  | 'garlandBow'
  | 'roofSnow'
  | 'doorPlanks'
  | 'logEnd';

export const VILLAGE_GRAND_CHALET_ATLAS_TILES: Readonly<
  Record<VillageGrandChaletTileName, AtlasTileRect>
> = {
  stoneGroundWall: makeAtlasTile(0, 0, 256, 256, VILLAGE_GRAND_CHALET_ATLAS_SIZE, 2),
  cedarPlanks: makeAtlasTile(256, 0, 256, 128, VILLAGE_GRAND_CHALET_ATLAS_SIZE, 2),
  darkTimber: makeAtlasTile(256, 128, 128, 128, VILLAGE_GRAND_CHALET_ATLAS_SIZE, 2),
  redShutter: makeAtlasTile(384, 128, 128, 128, VILLAGE_GRAND_CHALET_ATLAS_SIZE, 2),
  garlandBow: makeAtlasTile(256, 256, 256, 128, VILLAGE_GRAND_CHALET_ATLAS_SIZE, 2),
  roofSnow: makeAtlasTile(0, 256, 256, 256, VILLAGE_GRAND_CHALET_ATLAS_SIZE, 2),
  doorPlanks: makeAtlasTile(256, 384, 128, 128, VILLAGE_GRAND_CHALET_ATLAS_SIZE, 2),
  logEnd: makeAtlasTile(384, 384, 128, 128, VILLAGE_GRAND_CHALET_ATLAS_SIZE, 2),
};

export function drawVillageGrandChaletAtlas(ctx: CanvasRenderingContext2D): void {
  const ink = '#361f10';
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Rustic cut grey-tan ground story masonry
  paintAtlasTile(ctx, VILLAGE_GRAND_CHALET_ATLAS_TILES.stoneGroundWall, (t) => {
    ctx.fillStyle = '#a99e90';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    const tones = ['#b8ada0', '#9f9486', '#b1a698', '#968b7d'];
    for (let r = 0; r < 8; r++) {
      const y = t.py + r * 32;
      const off = (r % 2) * 28;
      for (let x = -28; x < t.pw; x += 56) {
        ctx.fillStyle = tones[Math.abs(r * 5 + Math.floor(x / 56)) % tones.length]!;
        ctx.beginPath();
        ctx.roundRect(t.px + x + off + 2, y + 2, 52, 28, 5);
        ctx.fill();
        ctx.strokeStyle = '#5a5045';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
    }
  });

  drawVerticalPlanksTile(ctx, VILLAGE_GRAND_CHALET_ATLAS_TILES.cedarPlanks, {
    baseColor: '#b5763c',
    evenColor: '#be7f44',
    oddColor: '#a66a32',
    plankCount: 6,
    ink,
    seamWidth: 3,
    grainColor: '#7b491f',
  });

  paintAtlasTile(ctx, VILLAGE_GRAND_CHALET_ATLAS_TILES.darkTimber, (t) => {
    ctx.fillStyle = '#522e15';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#2d1608';
    ctx.lineWidth = 3;
    for (const yOff of [30, 64, 98]) {
      ctx.beginPath();
      ctx.moveTo(t.px, t.py + yOff);
      ctx.lineTo(t.px + t.pw, t.py + yOff);
      ctx.stroke();
    }
  });

  // Crimson painted alpine shutters with tiny heart cutout motif
  paintAtlasTile(ctx, VILLAGE_GRAND_CHALET_ATLAS_TILES.redShutter, (t) => {
    ctx.fillStyle = '#b9362b';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#6f1b15';
    ctx.lineWidth = 6;
    ctx.strokeRect(t.px + 6, t.py + 6, t.pw - 12, t.ph - 12);
    ctx.fillStyle = '#f2c1b6';
    const cx = t.px + t.pw * 0.5;
    const cy = t.py + t.ph * 0.36;
    ctx.beginPath();
    ctx.arc(cx - 10, cy, 10, 0, Math.PI * 2);
    ctx.arc(cx + 10, cy, 10, 0, Math.PI * 2);
    ctx.lineTo(cx, cy + 22);
    ctx.closePath();
    ctx.fill();
  });

  // Lush evergreen pine garland swags with crimson bows & gold berries
  paintAtlasTile(ctx, VILLAGE_GRAND_CHALET_ATLAS_TILES.garlandBow, (t) => {
    ctx.fillStyle = '#26593b';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = i % 2 === 0 ? '#32714b' : '#214d33';
      ctx.beginPath();
      ctx.arc(t.px + 24 + i * 42, t.py + 64, 34, 0, Math.PI * 2);
      ctx.fill();
    }
    for (const bx of [64, 192]) {
      ctx.fillStyle = '#cf3226';
      ctx.beginPath();
      ctx.ellipse(t.px + bx - 16, t.py + 60, 18, 12, -0.35, 0, Math.PI * 2);
      ctx.ellipse(t.px + bx + 16, t.py + 60, 18, 12, 0.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f6d25a';
      ctx.beginPath();
      ctx.arc(t.px + bx, t.py + 60, 8, 0, Math.PI * 2);
      ctx.fill();
    }
  });

  drawSnowBankTile(
    ctx,
    VILLAGE_GRAND_CHALET_ATLAS_TILES.roofSnow,
    ['#fbfdff', '#eef5fc', '#d1e1f0'],
    '#b5cbe0',
    24,
    118,
    92,
    232,
    126,
  );

  drawVerticalPlanksTile(ctx, VILLAGE_GRAND_CHALET_ATLAS_TILES.doorPlanks, {
    baseColor: '#895024',
    evenColor: '#965a2b',
    oddColor: '#7d471f',
    plankCount: 4,
    ink,
    borderWidth: 5,
  });

  drawLogEndTile(ctx, VILLAGE_GRAND_CHALET_ATLAS_TILES.logEnd, {
    ink,
    withOuterBarkRing: true,
    spiralTurns: 2.6,
    spiralSteps: 56,
  });

  ctx.restore();
}

const FIREWOOD_GROUPS: Readonly<
  Record<number, VillageGrandChaletTileName | TileMappingSpec<VillageGrandChaletTileName>>
> = {
  0: 'darkTimber',
  1: 'logEnd',
  2: 'logEnd',
};

export interface VillageGrandChaletGeometries {
  readonly chaletGeo: THREE.BufferGeometry;
  readonly chaletGlowGeo: THREE.BufferGeometry;
}

/**
 * Builds House #3 from the reference sheet: a grand 2-story alpine chalet lodge with
 * stone ground story, honey-cedar upper floor, wrap-around carved balcony draped with
 * pine garlands & crimson bows, red window shutters, attached `-X` woodshed, front bench,
 * snow-laden wide alpine roof, chimney, and wrought-iron weathervane (peak `~7.92 m`).
 */
export function buildVillageGrandChaletGeometries(): VillageGrandChaletGeometries {
  const parts: TexturedGeometryPart<VillageGrandChaletTileName>[] = [];
  const glowParts: ColoredGeometryPart[] = [];

  // 1. Snow skirt (y down to -1.2 m) + stone ground story + front door + wooden bench
  parts.push(
    { geometry: new THREE.BoxGeometry(5.2, 1.24, 5.4), tile: 'roofSnow', ty: -0.58 },
    { geometry: new THREE.BoxGeometry(4.92, 2.58, 5.12), tile: 'stoneGroundWall', ty: 1.28 },
    // Front door & stepping stones
    { geometry: new THREE.BoxGeometry(1.36, 2.02, 0.2), tile: 'darkTimber', tx: 1.05, ty: 1.02, tz: 2.56 },
    { geometry: new THREE.BoxGeometry(1.06, 1.88, 0.14), tile: 'doorPlanks', tx: 1.05, ty: 0.94, tz: 2.64 },
    { geometry: new THREE.BoxGeometry(1.3, 0.14, 0.42), tile: 'stoneGroundWall', tx: 1.05, ty: 0.06, tz: 2.86 },
    // Front wooden bench under left window
    { geometry: new THREE.BoxGeometry(1.5, 0.1, 0.46), tile: 'cedarPlanks', tx: -0.95, ty: 0.52, tz: 2.88 },
    { geometry: new THREE.BoxGeometry(0.14, 0.52, 0.38), tile: 'darkTimber', tx: -1.52, ty: 0.26, tz: 2.88 },
    { geometry: new THREE.BoxGeometry(0.14, 0.52, 0.38), tile: 'darkTimber', tx: -0.38, ty: 0.26, tz: 2.88 },
    // Ground floor left window + red shutters
    { geometry: new THREE.BoxGeometry(1.1, 1.02, 0.16), tile: 'darkTimber', tx: -0.95, ty: 1.48, tz: 2.56 },
    { geometry: new THREE.BoxGeometry(0.32, 1.02, 0.08), tile: 'redShutter', tx: -1.64, ty: 1.48, tz: 2.64 },
    { geometry: new THREE.BoxGeometry(0.32, 1.02, 0.08), tile: 'redShutter', tx: -0.26, ty: 1.48, tz: 2.64 },
  );
  glowParts.push(
    { geometry: new THREE.BoxGeometry(0.88, 0.82, 0.05), color: '#ffe066', tx: -0.95, ty: 1.48, tz: 2.66 },
    { geometry: new THREE.BoxGeometry(0.9, 0.055, 0.072), color: '#3b1d0c', tx: -0.95, ty: 1.48, tz: 2.67 },
    { geometry: new THREE.BoxGeometry(0.055, 0.84, 0.06), color: '#3b1d0c', tx: -0.95, ty: 1.48, tz: 2.67 },
  );

  // 2. Wrap-around 2nd-floor timber balcony (5.7 x 5.8) + railings + garlands & crimson bows
  parts.push(
    { geometry: new THREE.BoxGeometry(5.68, 0.22, 5.76), tile: 'darkTimber', ty: 2.56 },
    // Balcony corner & mid posts
    ...([-2.72, -0.9, 0.9, 2.72] as const).flatMap((px): TexturedGeometryPart<VillageGrandChaletTileName>[] => [
      { geometry: new THREE.BoxGeometry(0.16, 0.98, 0.16), tile: 'darkTimber', tx: px, ty: 3.12, tz: 2.76 },
      { geometry: new THREE.BoxGeometry(0.16, 0.98, 0.16), tile: 'darkTimber', tx: px, ty: 3.12, tz: -2.76 },
    ]),
    // Balcony handrails
    { geometry: new THREE.BoxGeometry(5.64, 0.14, 0.18), tile: 'darkTimber', ty: 3.56, tz: 2.76 },
    { geometry: new THREE.BoxGeometry(5.64, 0.14, 0.18), tile: 'darkTimber', ty: 3.56, tz: -2.76 },
    { geometry: new THREE.BoxGeometry(0.18, 0.14, 5.68), tile: 'darkTimber', tx: -2.72, ty: 3.56 },
    { geometry: new THREE.BoxGeometry(0.18, 0.14, 5.68), tile: 'darkTimber', tx: 2.72, ty: 3.56 },
    // Festive pine garland swags along front & sides
    { geometry: new THREE.BoxGeometry(5.48, 0.42, 0.28), tile: 'garlandBow', ty: 3.18, tz: 2.8 },
    { geometry: new THREE.BoxGeometry(0.28, 0.42, 5.48), tile: 'garlandBow', tx: -2.76, ty: 3.18 },
    { geometry: new THREE.BoxGeometry(0.28, 0.42, 5.48), tile: 'garlandBow', tx: 2.76, ty: 3.18 },
  );

  // 3. Honey-cedar 2nd story + gable pediment
  parts.push(
    { geometry: new THREE.BoxGeometry(4.74, 2.38, 4.92), tile: 'cedarPlanks', ty: 3.84 },
    {
      geometry: buildTriangularPedimentPrismGeometry(2.38, 5.02, 4.94, 1.98),
      tile: 'cedarPlanks',
      groupTiles: { 0: 'cedarPlanks', 1: 'darkTimber' },
    },
    // Second floor front central balcony door
    { geometry: new THREE.BoxGeometry(1.06, 1.72, 0.14), tile: 'darkTimber', ty: 3.56, tz: 2.48 },
    // Second floor left & right windows + red shutters
    ...([-1.38, 1.38] as const).flatMap((wx): TexturedGeometryPart<VillageGrandChaletTileName>[] => [
      { geometry: new THREE.BoxGeometry(0.96, 1.0, 0.16), tile: 'darkTimber', tx: wx, ty: 3.92, tz: 2.48 },
      { geometry: new THREE.BoxGeometry(0.3, 1.0, 0.08), tile: 'redShutter', tx: wx - 0.62, ty: 3.92, tz: 2.54 },
      { geometry: new THREE.BoxGeometry(0.3, 1.0, 0.08), tile: 'redShutter', tx: wx + 0.62, ty: 3.92, tz: 2.54 },
    ]),
    // Upper gable attic window
    { geometry: new THREE.BoxGeometry(0.84, 0.84, 0.16), tile: 'darkTimber', ty: 5.72, tz: 2.48 },
    // Second pine garland under front gable eave
    { geometry: new THREE.BoxGeometry(3.4, 0.28, 0.22), tile: 'garlandBow', ty: 5.06, tz: 2.58 },
  );
  // Central balcony door glow + upper windows + attic glow
  glowParts.push(
    { geometry: new THREE.BoxGeometry(0.68, 1.18, 0.05), color: '#ffe066', ty: 3.74, tz: 2.57 },
    { geometry: new THREE.BoxGeometry(0.7, 0.055, 0.072), color: '#3b1d0c', ty: 3.74, tz: 2.58 },
    { geometry: new THREE.BoxGeometry(0.055, 1.2, 0.06), color: '#3b1d0c', ty: 3.74, tz: 2.58 },
    { geometry: new THREE.BoxGeometry(0.68, 0.68, 0.05), color: '#ffe066', ty: 5.72, tz: 2.58 },
    { geometry: new THREE.BoxGeometry(0.7, 0.05, 0.072), color: '#3b1d0c', ty: 5.72, tz: 2.59 },
    { geometry: new THREE.BoxGeometry(0.05, 0.7, 0.06), color: '#3b1d0c', ty: 5.72, tz: 2.59 },
  );
  for (const wx of [-1.38, 1.38]) {
    glowParts.push(
      { geometry: new THREE.BoxGeometry(0.76, 0.8, 0.05), color: '#ffe066', tx: wx, ty: 3.92, tz: 2.58 },
      { geometry: new THREE.BoxGeometry(0.78, 0.055, 0.072), color: '#3b1d0c', tx: wx, ty: 3.92, tz: 2.59 },
      { geometry: new THREE.BoxGeometry(0.055, 0.82, 0.06), color: '#3b1d0c', tx: wx, ty: 3.92, tz: 2.59 },
    );
  }
  // Glowing side windows on both -X and +X upper floor
  for (const side of [-1, 1] as const) {
    for (const wz of [-1.05, 1.05]) {
      parts.push({ geometry: new THREE.BoxGeometry(0.16, 0.96, 0.96), tile: 'darkTimber', tx: side * 2.38, ty: 3.92, tz: wz });
      glowParts.push(
        { geometry: new THREE.BoxGeometry(0.05, 0.78, 0.78), color: '#ffe066', tx: side * 2.47, ty: 3.92, tz: wz },
        { geometry: new THREE.BoxGeometry(0.072, 0.055, 0.8), color: '#3b1d0c', tx: side * 2.48, ty: 3.92, tz: wz },
        { geometry: new THREE.BoxGeometry(0.06, 0.8, 0.055), color: '#3b1d0c', tx: side * 2.48, ty: 3.92, tz: wz },
      );
    }
  }

  // 4. Wide snow-draped alpine gable roof + stone chimney + wrought-iron weathervane
  parts.push(
    { geometry: new THREE.BoxGeometry(3.86, 0.24, 6.08), tile: 'darkTimber', tx: -1.62, ty: 5.95, rz: 0.56 },
    { geometry: new THREE.BoxGeometry(3.86, 0.24, 6.08), tile: 'darkTimber', tx: 1.62, ty: 5.95, rz: -0.56 },
    { geometry: new THREE.BoxGeometry(3.98, 0.36, 6.16), tile: 'roofSnow', tx: -1.64, ty: 6.16, rz: 0.56 },
    { geometry: new THREE.BoxGeometry(3.98, 0.36, 6.16), tile: 'roofSnow', tx: 1.64, ty: 6.16, rz: -0.56 },
    { geometry: new THREE.CylinderGeometry(0.28, 0.28, 6.18, 8), tile: 'roofSnow', ty: 7.06, rx: Math.PI * 0.5 },
    // Chimney
    { geometry: new THREE.BoxGeometry(0.76, CHIMNEY_HEIGHT, 0.76), tile: 'stoneGroundWall', tx: CHIMNEY_BASE.x, ty: CHIMNEY_BASE.y + CHIMNEY_HEIGHT * 0.5, tz: CHIMNEY_BASE.z },
    { geometry: new THREE.BoxGeometry(0.94, 0.14, 0.94), tile: 'darkTimber', tx: CHIMNEY_BASE.x, ty: CHIMNEY_BASE.y + CHIMNEY_HEIGHT, tz: CHIMNEY_BASE.z },
    // Weathervane at front roof peak (y up to 7.92 m)
    { geometry: new THREE.BoxGeometry(0.08, 0.78, 0.08), tile: 'darkTimber', ty: 7.53, tz: 2.55 },
    { geometry: new THREE.BoxGeometry(0.62, 0.07, 0.08), tile: 'darkTimber', ty: 7.72, tz: 2.55 },
    { geometry: new THREE.BoxGeometry(0.08, 0.07, 0.62), tile: 'darkTimber', ty: 7.62, tz: 2.55 },
  );

  // 5. Attached -X snow-roofed side woodshed (x in [-3.82, -2.45])
  parts.push(
    { geometry: new THREE.BoxGeometry(1.42, 0.8, 2.52), tile: 'roofSnow', tx: -3.1, ty: -0.35, tz: 0.15 },
    { geometry: new THREE.BoxGeometry(0.16, 1.9, 0.16), tile: 'darkTimber', tx: -3.68, ty: 0.95, tz: 1.3 },
    { geometry: new THREE.BoxGeometry(0.16, 1.9, 0.16), tile: 'darkTimber', tx: -3.68, ty: 0.95, tz: -1.0 },
    { geometry: new THREE.BoxGeometry(1.62, 0.14, 2.68), tile: 'darkTimber', tx: -3.1, ty: 2.05, tz: 0.15, rz: 0.34 },
    { geometry: new THREE.BoxGeometry(1.68, 0.24, 2.74), tile: 'roofSnow', tx: -3.12, ty: 2.22, tz: 0.15, rz: 0.34 },
  );
  for (let row = 0; row < 4; row++) {
    const count = row === 3 ? 2 : 3;
    const ly = 0.2 + row * 0.32;
    for (let c = 0; c < count; c++) {
      parts.push({
        geometry: new THREE.CylinderGeometry(0.15, 0.15, 2.0, 8),
        tile: 'darkTimber',
        groupTiles: FIREWOOD_GROUPS,
        tx: -2.72 - c * 0.33 - (row % 2 === 1 ? 0.1 : 0),
        ty: ly,
        tz: 0.15,
        rx: Math.PI * 0.5,
      });
    }
  }

  const chaletGeo = buildMergedTexturedGeometry(
    parts,
    VILLAGE_GRAND_CHALET_ATLAS_TILES,
    'VillageGrandChaletGeo',
    true,
  );
  const chaletGlowGeo = buildMergedColoredGeometry(glowParts, 'VillageGrandChaletGlowGeo', false);
  return { chaletGeo, chaletGlowGeo };
}

export function createVillageGrandChaletLandmarkDef(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  outlineMaterial?: THREE.Material,
): LandmarkModelDef {
  const { chaletGeo, chaletGlowGeo } = buildVillageGrandChaletGeometries();
  return createFolkBuildingLandmarkDef(gfx, materials, outlineMaterial, {
    id: 'proc:cabin:village_grand_chalet',
    poolCapacity: 20,
    smokeAnchors: [VILLAGE_GRAND_CHALET_SMOKE_ANCHOR],
    buildingGeo: chaletGeo,
    glowGeo: chaletGlowGeo,
    atlasSize: VILLAGE_GRAND_CHALET_ATLAS_SIZE,
    drawAtlas: drawVillageGrandChaletAtlas,
    atlasLabel: 'VillageGrandChaletAtlasTex',
    atlasFallbackRgba: [190, 127, 68, 255],
    materialLabel: 'VillageGrandChaletToonMaterial',
    instancePrefix: 'VillageGrandChalet',
  });
}
