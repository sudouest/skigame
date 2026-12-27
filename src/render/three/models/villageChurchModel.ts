import * as THREE from 'three';
import type { GraphicsUtils } from '../graphicsUtils';
import type { ChimneyEmitterAnchor, LandmarkModelDef } from '../landmarkTypes';
import type { SharedToonMaterials } from '../toonMaterials';
import {
  createFolkBuildingLandmarkDef,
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
} from './proceduralModelUtils';

export const VILLAGE_CHURCH_ATLAS_SIZE = 512;

const CHIMNEY_BASE = { x: -1.15, y: 4.55, z: -2.05 } as const;
const CHIMNEY_HEIGHT = 1.55;

export const VILLAGE_CHURCH_SMOKE_ANCHOR: ChimneyEmitterAnchor = {
  x: CHIMNEY_BASE.x,
  y: CHIMNEY_BASE.y + CHIMNEY_HEIGHT + 0.08,
  z: CHIMNEY_BASE.z,
  tiltX: 0,
  tiltZ: 0,
  puffScale: 0.85,
};

export type VillageChurchTileName =
  | 'stoneAshlar'
  | 'cobblePlinth'
  | 'darkTimber'
  | 'shingleRoof'
  | 'roofSnow'
  | 'doorPlanks'
  | 'ironMetal'
  | 'brassBell';

export const VILLAGE_CHURCH_ATLAS_TILES: Readonly<Record<VillageChurchTileName, AtlasTileRect>> = {
  stoneAshlar: makeAtlasTile(0, 0, 256, 256, VILLAGE_CHURCH_ATLAS_SIZE, 2),
  cobblePlinth: makeAtlasTile(256, 0, 256, 128, VILLAGE_CHURCH_ATLAS_SIZE, 2),
  darkTimber: makeAtlasTile(256, 128, 128, 128, VILLAGE_CHURCH_ATLAS_SIZE, 2),
  shingleRoof: makeAtlasTile(384, 128, 128, 128, VILLAGE_CHURCH_ATLAS_SIZE, 2),
  roofSnow: makeAtlasTile(0, 256, 256, 256, VILLAGE_CHURCH_ATLAS_SIZE, 2),
  doorPlanks: makeAtlasTile(256, 256, 128, 128, VILLAGE_CHURCH_ATLAS_SIZE, 2),
  ironMetal: makeAtlasTile(384, 256, 128, 128, VILLAGE_CHURCH_ATLAS_SIZE, 2),
  brassBell: makeAtlasTile(256, 384, 256, 128, VILLAGE_CHURCH_ATLAS_SIZE, 2),
};

export function drawVillageChurchAtlas(ctx: CanvasRenderingContext2D): void {
  const ink = '#3b2b1d';
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // Warm alpine limestone ashlar blocks with subtle warm/cool block variation
  paintAtlasTile(ctx, VILLAGE_CHURCH_ATLAS_TILES.stoneAshlar, (t) => {
    ctx.fillStyle = '#c5b49b';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    const hues = ['#d0c0a8', '#beac92', '#c8b8a0', '#b5a288', '#d7c8b2'];
    const rowH = 32;
    const rows = Math.ceil(t.ph / rowH);
    for (let r = 0; r < rows; r++) {
      const y = t.py + r * rowH;
      const offset = (r % 2) * 28;
      for (let x = -32; x < t.pw; x += 64) {
        const idx = Math.abs(r * 5 + Math.floor(x / 64) * 3) % hues.length;
        ctx.fillStyle = hues[idx]!;
        ctx.fillRect(t.px + x + offset + 2, y + 2, 60, rowH - 4);
        ctx.strokeStyle = '#6f5d49';
        ctx.lineWidth = 3;
        ctx.strokeRect(t.px + x + offset + 2, y + 2, 60, rowH - 4);
      }
    }
  });

  // Grey cobblestone base plinth
  paintAtlasTile(ctx, VILLAGE_CHURCH_ATLAS_TILES.cobblePlinth, (t) => {
    ctx.fillStyle = '#7e7d7b';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    const tones = ['#92908c', '#858380', '#777572', '#9b9893'];
    for (let r = 0; r < 4; r++) {
      const y = t.py + r * 32;
      const off = (r % 2) * 22;
      for (let x = -22; x < t.pw; x += 44) {
        ctx.fillStyle = tones[Math.abs(r * 3 + Math.floor(x / 44)) % tones.length]!;
        ctx.beginPath();
        ctx.roundRect(t.px + x + off + 3, y + 3, 38, 26, 7);
        ctx.fill();
        ctx.strokeStyle = '#474543';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
    }
  });

  paintAtlasTile(ctx, VILLAGE_CHURCH_ATLAS_TILES.darkTimber, (t) => {
    ctx.fillStyle = '#5a361d';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#361c0b';
    ctx.lineWidth = 3;
    for (const yOff of [28, 62, 96]) {
      ctx.beginPath();
      ctx.moveTo(t.px, t.py + yOff);
      ctx.lineTo(t.px + t.pw, t.py + yOff);
      ctx.stroke();
    }
  });

  // Warm brown scalloped wood shingles for the spire
  paintAtlasTile(ctx, VILLAGE_CHURCH_ATLAS_TILES.shingleRoof, (t) => {
    ctx.fillStyle = '#6f4224';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    for (let r = 0; r < 6; r++) {
      const y = t.py + r * 22;
      const off = (r % 2) * 16;
      for (let x = -16; x < t.pw + 16; x += 32) {
        ctx.fillStyle = (r + Math.floor(x / 32)) % 2 === 0 ? '#7d4d2c' : '#653a1e';
        ctx.fillRect(t.px + x + off + 1, y + 1, 30, 20);
        ctx.strokeStyle = '#3a1f0e';
        ctx.lineWidth = 2.5;
        ctx.strokeRect(t.px + x + off + 1, y + 1, 30, 20);
      }
    }
  });

  drawSnowBankTile(
    ctx,
    VILLAGE_CHURCH_ATLAS_TILES.roofSnow,
    ['#fbfdff', '#eef5fc', '#d1e1f0'],
    '#b5cbe0',
    24,
    118,
    92,
    232,
    126,
  );

  drawVerticalPlanksTile(ctx, VILLAGE_CHURCH_ATLAS_TILES.doorPlanks, {
    baseColor: '#8d5326',
    evenColor: '#985c2d',
    oddColor: '#814a20',
    plankCount: 4,
    ink,
    borderWidth: 5,
  });

  paintAtlasTile(ctx, VILLAGE_CHURCH_ATLAS_TILES.ironMetal, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py + t.ph);
    grad.addColorStop(0, '#3a3f4a');
    grad.addColorStop(0.5, '#525866');
    grad.addColorStop(1, '#262a33');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#1b1d24';
    ctx.lineWidth = 3;
    ctx.strokeRect(t.px + 2, t.py + 2, t.pw - 4, t.ph - 4);
  });

  paintAtlasTile(ctx, VILLAGE_CHURCH_ATLAS_TILES.brassBell, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py);
    grad.addColorStop(0, '#c8922d');
    grad.addColorStop(0.45, '#f8d264');
    grad.addColorStop(1, '#9c6c1b');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#6f4a10';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(t.px, t.py + 30);
    ctx.lineTo(t.px + t.pw, t.py + 30);
    ctx.moveTo(t.px, t.py + 96);
    ctx.lineTo(t.px + t.pw, t.py + 96);
    ctx.stroke();
  });

  ctx.restore();
}

export interface VillageChurchGeometries {
  readonly churchGeo: THREE.BufferGeometry;
  readonly churchGlowGeo: THREE.BufferGeometry;
}

/**
 * Builds the Alpine Stone Church (`~5.3 m` wide, `~7.2 m` deep including front entry steps,
 * steeple cross peak `~10.65 m`), featuring stained-glass lancet windows, open timber belfry
 * with a brass bell, snow-blanketed shingle spire, front vestibule porch, and rear chimney.
 */
export function buildVillageChurchGeometries(): VillageChurchGeometries {
  const parts: TexturedGeometryPart<VillageChurchTileName>[] = [];
  const glowParts: ColoredGeometryPart[] = [];

  // 1. Snow foundation skirt (y down to -1.2 m) + cobble plinth + stone nave body
  parts.push(
    { geometry: new THREE.BoxGeometry(4.75, 1.25, 6.2), tile: 'roofSnow', ty: -0.575, tz: -0.1 },
    { geometry: new THREE.BoxGeometry(4.58, 0.5, 6.02), tile: 'cobblePlinth', ty: 0.24, tz: -0.1 },
    { geometry: new THREE.BoxGeometry(4.36, 2.8, 5.8), tile: 'stoneAshlar', ty: 1.85, tz: -0.1 },
    // Gable pediment prism rising from y = 3.25 to y = 5.5
    {
      geometry: buildTriangularPedimentPrismGeometry(2.18, 3.25, 5.82, 2.25),
      tile: 'stoneAshlar',
      tz: -0.1,
      groupTiles: { 0: 'stoneAshlar', 1: 'darkTimber' },
    },
  );

  // Corner stone buttress pilasters
  for (const cx of [-2.18, 2.18]) {
    for (const cz of [-2.95, 2.75]) {
      parts.push({
        geometry: new THREE.BoxGeometry(0.36, 3.35, 0.36),
        tile: 'cobblePlinth',
        tx: cx,
        ty: 1.65,
        tz: cz,
      });
    }
  }

  // 2. Nave gable roof + thick snow drifts + ridge cap
  parts.push(
    { geometry: new THREE.BoxGeometry(3.22, 0.22, 6.18), tile: 'shingleRoof', tx: -1.32, ty: 4.35, tz: -0.1, rz: 0.78 },
    { geometry: new THREE.BoxGeometry(3.22, 0.22, 6.18), tile: 'shingleRoof', tx: 1.32, ty: 4.35, tz: -0.1, rz: -0.78 },
    { geometry: new THREE.BoxGeometry(3.32, 0.34, 6.26), tile: 'roofSnow', tx: -1.34, ty: 4.56, tz: -0.1, rz: 0.78 },
    { geometry: new THREE.BoxGeometry(3.32, 0.34, 6.26), tile: 'roofSnow', tx: 1.34, ty: 4.56, tz: -0.1, rz: -0.78 },
    { geometry: new THREE.CylinderGeometry(0.24, 0.24, 6.28, 8), tile: 'roofSnow', ty: 5.56, tz: -0.1, rx: Math.PI * 0.5 },
  );

  // Side snow-capped roof dormers with glowing arched window
  for (const side of [-1, 1] as const) {
    parts.push(
      { geometry: new THREE.BoxGeometry(0.95, 0.92, 1.05), tile: 'stoneAshlar', tx: side * 1.48, ty: 4.18, tz: -0.65 },
      { geometry: new THREE.ConeGeometry(0.76, 0.65, 4), tile: 'roofSnow', tx: side * 1.48, ty: 4.92, tz: -0.65, ry: Math.PI * 0.25 },
    );
    glowParts.push({
      geometry: new THREE.BoxGeometry(0.06, 0.48, 0.42),
      color: '#ffe27c',
      tx: side * 1.98,
      ty: 4.22,
      tz: -0.65,
    });
  }

  // Rear stone chimney with snow lip
  parts.push(
    { geometry: new THREE.BoxGeometry(0.68, CHIMNEY_HEIGHT, 0.68), tile: 'cobblePlinth', tx: CHIMNEY_BASE.x, ty: CHIMNEY_BASE.y + CHIMNEY_HEIGHT * 0.5, tz: CHIMNEY_BASE.z },
    { geometry: new THREE.BoxGeometry(0.84, 0.14, 0.84), tile: 'stoneAshlar', tx: CHIMNEY_BASE.x, ty: CHIMNEY_BASE.y + CHIMNEY_HEIGHT, tz: CHIMNEY_BASE.z },
  );

  // 3. Stained-glass pointed-arch nave windows on BOTH -X and +X side walls
  const stainedHues = ['#ffcb66', '#f2a6b3', '#ffe484'];
  for (const side of [-1, 1] as const) {
    const zs = [-1.75, -0.35, 1.05];
    for (let i = 0; i < zs.length; i++) {
      const wz = zs[i]!;
      parts.push(
        { geometry: new THREE.BoxGeometry(0.18, 1.48, 0.78), tile: 'cobblePlinth', tx: side * 2.2, ty: 1.72, tz: wz },
        { geometry: new THREE.BoxGeometry(0.24, 0.12, 0.9), tile: 'roofSnow', tx: side * 2.24, ty: 0.96, tz: wz },
      );
      glowParts.push(
        { geometry: new THREE.BoxGeometry(0.05, 1.08, 0.54), color: stainedHues[i]!, tx: side * 2.3, ty: 1.62, tz: wz },
        { geometry: new THREE.CylinderGeometry(0.27, 0.27, 0.05, 10), color: '#ffd978', tx: side * 2.3, ty: 2.15, tz: wz, rz: Math.PI * 0.5 },
        { geometry: new THREE.BoxGeometry(0.072, 1.28, 0.055), color: '#4d3b2b', tx: side * 2.31, ty: 1.76, tz: wz },
        { geometry: new THREE.BoxGeometry(0.062, 0.055, 0.54), color: '#4d3b2b', tx: side * 2.31, ty: 1.68, tz: wz },
      );
    }
  }

  // 4. Projecting front vestibule porch (+Z) with snow gable roof, steps & arched door
  parts.push(
    { geometry: new THREE.BoxGeometry(2.42, 2.35, 1.05), tile: 'stoneAshlar', ty: 1.18, tz: 3.18 },
    {
      geometry: buildTriangularPedimentPrismGeometry(1.22, 2.35, 1.06, 1.05),
      tile: 'stoneAshlar',
      tz: 3.18,
      groupTiles: { 0: 'stoneAshlar', 1: 'darkTimber' },
    },
    { geometry: new THREE.BoxGeometry(1.62, 0.18, 1.32), tile: 'shingleRoof', tx: -0.68, ty: 2.86, tz: 3.22, rz: 0.72 },
    { geometry: new THREE.BoxGeometry(1.62, 0.18, 1.32), tile: 'shingleRoof', tx: 0.68, ty: 2.86, tz: 3.22, rz: -0.72 },
    { geometry: new THREE.BoxGeometry(1.68, 0.26, 1.38), tile: 'roofSnow', tx: -0.7, ty: 3.04, tz: 3.22, rz: 0.72 },
    { geometry: new THREE.BoxGeometry(1.68, 0.26, 1.38), tile: 'roofSnow', tx: 0.7, ty: 3.04, tz: 3.22, rz: -0.72 },
    // Arched plank door & iron ring knocker
    { geometry: new THREE.BoxGeometry(1.28, 1.9, 0.2), tile: 'cobblePlinth', ty: 1.02, tz: 3.66 },
    { geometry: new THREE.BoxGeometry(0.96, 1.72, 0.14), tile: 'doorPlanks', ty: 0.94, tz: 3.74 },
    { geometry: new THREE.CylinderGeometry(0.48, 0.48, 0.14, 12), tile: 'doorPlanks', ty: 1.76, tz: 3.74, rx: Math.PI * 0.5 },
    { geometry: new THREE.TorusGeometry(0.085, 0.024, 6, 10), tile: 'ironMetal', tx: 0.2, ty: 1.06, tz: 3.84 },
    // Stone entry steps
    { geometry: new THREE.BoxGeometry(1.85, 0.26, 0.5), tile: 'cobblePlinth', ty: 0.1, tz: 3.78 },
    { geometry: new THREE.BoxGeometry(2.15, 0.18, 0.34), tile: 'cobblePlinth', ty: 0.01, tz: 4.0 },
  );
  glowParts.push({
    geometry: new THREE.BoxGeometry(0.38, 0.5, 0.05),
    color: '#ffe27c',
    ty: 2.74,
    tz: 3.74,
  });

  // 5. Front-center stone Bell Tower shaft (y = 3.0..6.25), open belfry, brass bell, spire & cross
  parts.push(
    { geometry: new THREE.BoxGeometry(2.18, 3.25, 2.18), tile: 'stoneAshlar', ty: 4.62, tz: 1.88 },
    { geometry: new THREE.BoxGeometry(2.44, 0.24, 2.44), tile: 'cobblePlinth', ty: 6.26, tz: 1.88 },
    { geometry: new THREE.BoxGeometry(2.48, 0.12, 2.48), tile: 'roofSnow', ty: 6.42, tz: 1.88 },
    // Tower front arched window frame
    { geometry: new THREE.BoxGeometry(0.7, 0.96, 0.16), tile: 'cobblePlinth', ty: 4.78, tz: 2.94 },
    // Rear glowing nave gable window? Keep clean stone; side tower slit glows below
  );
  glowParts.push(
    { geometry: new THREE.BoxGeometry(0.46, 0.62, 0.05), color: '#ffdf75', ty: 4.68, tz: 3.03 },
    { geometry: new THREE.CylinderGeometry(0.23, 0.23, 0.05, 10), color: '#ffdf75', ty: 4.98, tz: 3.03, rx: Math.PI * 0.5 },
  );

  // Open timber belfry posts + cross-beams + swinging brass bell
  for (const px of [-0.88, 0.88]) {
    for (const pz of [1.0, 2.76]) {
      parts.push({
        geometry: new THREE.BoxGeometry(0.22, 1.32, 0.22),
        tile: 'darkTimber',
        tx: px,
        ty: 7.02,
        tz: pz,
      });
    }
  }
  parts.push(
    { geometry: new THREE.BoxGeometry(2.02, 0.18, 2.02), tile: 'darkTimber', ty: 7.64, tz: 1.88 },
    // Timber bell yoke beam
    { geometry: new THREE.BoxGeometry(1.75, 0.16, 0.2), tile: 'darkTimber', ty: 7.28, tz: 1.88 },
    // Golden brass bell + crown + clapper
    { geometry: new THREE.CylinderGeometry(0.2, 0.48, 0.66, 12), tile: 'brassBell', ty: 6.86, tz: 1.88 },
    { geometry: new THREE.SphereGeometry(0.11, 8, 6), tile: 'ironMetal', ty: 6.46, tz: 1.88 },
  );

  // Steep pyramidal brown shingle spire + thick white snow drift cap + snow eaves rim + iron cross
  parts.push(
    { geometry: new THREE.BoxGeometry(2.58, 0.2, 2.58), tile: 'roofSnow', ty: 7.76, tz: 1.88 },
    { geometry: new THREE.ConeGeometry(1.68, 2.5, 4), tile: 'shingleRoof', ty: 8.95, tz: 1.88, ry: Math.PI * 0.25 },
    { geometry: new THREE.ConeGeometry(1.18, 1.62, 4), tile: 'roofSnow', ty: 9.48, tz: 1.88, ry: Math.PI * 0.25 },
    // Wrought-iron cross finial crowning spire peak (y up to 10.65 m)
    { geometry: new THREE.BoxGeometry(0.09, 0.72, 0.09), tile: 'ironMetal', ty: 10.29, tz: 1.88 },
    { geometry: new THREE.BoxGeometry(0.42, 0.08, 0.09), tile: 'ironMetal', ty: 10.42, tz: 1.88 },
  );

  const churchGeo = buildMergedTexturedGeometry(
    parts,
    VILLAGE_CHURCH_ATLAS_TILES,
    'VillageChurchGeo',
    true,
  );
  const churchGlowGeo = buildMergedColoredGeometry(glowParts, 'VillageChurchGlowGeo', false);
  return { churchGeo, churchGlowGeo };
}

export function createVillageChurchLandmarkDef(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  outlineMaterial?: THREE.Material,
): LandmarkModelDef {
  const { churchGeo, churchGlowGeo } = buildVillageChurchGeometries();
  return createFolkBuildingLandmarkDef(gfx, materials, outlineMaterial, {
    id: 'proc:cabin:village_church',
    poolCapacity: 4,
    smokeAnchors: [VILLAGE_CHURCH_SMOKE_ANCHOR],
    buildingGeo: churchGeo,
    glowGeo: churchGlowGeo,
    atlasSize: VILLAGE_CHURCH_ATLAS_SIZE,
    drawAtlas: drawVillageChurchAtlas,
    atlasLabel: 'VillageChurchAtlasTex',
    atlasFallbackRgba: [197, 180, 155, 255],
    materialLabel: 'VillageChurchToonMaterial',
    instancePrefix: 'VillageChurch',
  });
}
