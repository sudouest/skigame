import * as THREE from 'three';
import { VILLAGE_FENCE_BASE_LENGTH_M } from '../../../content/goalVillage';
import type { GraphicsUtils } from '../graphicsUtils';
import type { LandmarkModelDef } from '../landmarkTypes';
import { createTexturedToonMaterial, type SharedToonMaterials } from '../toonMaterials';
import { drawSnowBankTile } from './folkBuildingPrimitives';
import {
  addPartWithOptionalOutline,
  type AtlasTileRect,
  buildMergedTexturedGeometry,
  createProceduralCanvasTexture,
  makeAtlasTile,
  paintAtlasTile,
  type TexturedGeometryPart,
} from './proceduralModelUtils';

export const VILLAGE_FENCE_ATLAS_SIZE = 512;

export type VillageFenceTileName = 'railWood' | 'postWood' | 'snowCap';

export const VILLAGE_FENCE_ATLAS_TILES: Readonly<Record<VillageFenceTileName, AtlasTileRect>> = {
  railWood: makeAtlasTile(0, 0, 256, 256, VILLAGE_FENCE_ATLAS_SIZE, 2),
  postWood: makeAtlasTile(256, 0, 256, 256, VILLAGE_FENCE_ATLAS_SIZE, 2),
  snowCap: makeAtlasTile(0, 256, 512, 256, VILLAGE_FENCE_ATLAS_SIZE, 2),
};

export function drawVillageFenceAtlas(ctx: CanvasRenderingContext2D): void {
  const ink = '#331c0d';
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  paintAtlasTile(ctx, VILLAGE_FENCE_ATLAS_TILES.railWood, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
    grad.addColorStop(0, '#ab7440');
    grad.addColorStop(0.55, '#8f5d2f');
    grad.addColorStop(1, '#68401e');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#533015';
    ctx.lineWidth = 3;
    for (const yOff of [44, 96, 152, 206]) {
      ctx.beginPath();
      ctx.moveTo(t.px, t.py + yOff);
      ctx.bezierCurveTo(t.px + 86, t.py + yOff + 4, t.px + 170, t.py + yOff - 4, t.px + t.pw, t.py + yOff);
      ctx.stroke();
    }
    ctx.strokeStyle = ink;
    ctx.lineWidth = 3;
    ctx.strokeRect(t.px + 2, t.py + 2, t.pw - 4, t.ph - 4);
  });

  paintAtlasTile(ctx, VILLAGE_FENCE_ATLAS_TILES.postWood, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py);
    grad.addColorStop(0, '#784a22');
    grad.addColorStop(0.5, '#a06a38');
    grad.addColorStop(1, '#5e3818');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#47280f';
    ctx.lineWidth = 3;
    for (const xOff of [48, 102, 162, 212]) {
      ctx.beginPath();
      ctx.moveTo(t.px + xOff, t.py);
      ctx.lineTo(t.px + xOff + 4, t.py + t.ph);
      ctx.stroke();
    }
  });

  drawSnowBankTile(
    ctx,
    VILLAGE_FENCE_ATLAS_TILES.snowCap,
    ['#fbfdff', '#eef5fc', '#cde0ef'],
    '#b1c8dc',
    40,
    120,
    88,
    472,
    126,
  );

  ctx.restore();
}

/**
 * Builds an `11.1 m` 3-bay rustic split-rail fence spanning local `z in [-5.55, +5.55]`
 * with buried `-0.6 m` post skirts and soft snow cushions along post tops and upper rails.
 */
export function buildVillageFenceGeometry(): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<VillageFenceTileName>[] = [];
  const halfLen = VILLAGE_FENCE_BASE_LENGTH_M * 0.5;
  const bayCount = 3;
  const bayLen = VILLAGE_FENCE_BASE_LENGTH_M / bayCount;

  // 4 square timber posts (skirt down to y = -0.60 m for slope grounding).
  // Slightly inset the +halfLen end post so chained fence segments avoid coplanar Z-fighting.
  for (let i = 0; i <= bayCount; i++) {
    const pz = -halfLen + i * bayLen;
    const isFarEnd = i === bayCount;
    const postW = isFarEnd ? 0.226 : 0.24;
    const postH = isFarEnd ? 2.0 : 2.02;
    const capR = isFarEnd ? 0.154 : 0.16;
    parts.push(
      {
        geometry: new THREE.BoxGeometry(postW, postH, postW),
        tile: 'postWood',
        tx: 0,
        ty: isFarEnd ? 0.4 : 0.41,
        tz: pz,
      },
      // Rounded snow cap atop each post
      {
        geometry: new THREE.SphereGeometry(capR, 8, 6),
        tile: 'snowCap',
        tx: 0,
        ty: isFarEnd ? 1.425 : 1.44,
        tz: pz,
        sx: 1.05,
        sy: 0.55,
        sz: 1.05,
      },
      // Base snow mound tucking post cleanly into trail snow
      {
        geometry: new THREE.SphereGeometry(isFarEnd ? 0.265 : 0.28, 7, 5),
        tile: 'snowCap',
        tx: 0,
        ty: -0.02,
        tz: pz,
        sx: 1.15,
        sy: 0.42,
        sz: 1.25,
      },
    );
  }

  // 2 horizontal split rails per bay + soft snow ridge crowning the upper rail
  for (let b = 0; b < bayCount; b++) {
    const zMid = -halfLen + (b + 0.5) * bayLen;
    parts.push(
      {
        geometry: new THREE.BoxGeometry(0.11, 0.14, bayLen + 0.08),
        tile: 'railWood',
        tx: 0,
        ty: 0.56,
        tz: zMid,
        rx: b === 1 ? 0.012 : -0.01,
      },
      {
        geometry: new THREE.BoxGeometry(0.11, 0.14, bayLen + 0.08),
        tile: 'railWood',
        tx: 0,
        ty: 1.06,
        tz: zMid,
        rx: b === 1 ? -0.012 : 0.01,
      },
      {
        geometry: new THREE.BoxGeometry(0.15, 0.09, bayLen - 0.18),
        tile: 'snowCap',
        tx: 0,
        ty: 1.16,
        tz: zMid,
        rx: b === 1 ? -0.012 : 0.01,
      },
    );
  }

  return buildMergedTexturedGeometry(parts, VILLAGE_FENCE_ATLAS_TILES, 'VillageFenceGeo', true);
}

export const VILLAGE_FENCE_SINGLE_BAY_LENGTH_M = 3.8;

/**
 * Builds a single `3.8 m` waist-high rustic split-rail bay spanning local `z in [-1.9, +1.9]`
 * (`postTop = 1.12 m`, `upperRail = 0.86 m`, `lowerRail = 0.42 m`) so the empty sleigh's slats
 * and curled runners remain legible behind the curved railing. Includes an inset `+halfBay` joint
 * post to eliminate coplanar Z-fighting across chained instanced segments.
 */
export function buildSingleBayFenceGeometry(): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<VillageFenceTileName>[] = [];
  const halfLen = VILLAGE_FENCE_SINGLE_BAY_LENGTH_M * 0.5;

  for (let i = 0; i <= 1; i++) {
    const pz = i === 0 ? -halfLen : halfLen;
    const isFarEnd = i === 1;
    const postW = isFarEnd ? 0.2 : 0.22;
    const postH = isFarEnd ? 1.68 : 1.72;
    const capR = isFarEnd ? 0.138 : 0.15;
    parts.push(
      {
        geometry: new THREE.BoxGeometry(postW, postH, postW),
        tile: 'postWood',
        tx: 0,
        ty: isFarEnd ? 0.24 : 0.26,
        tz: pz,
      },
      {
        geometry: new THREE.SphereGeometry(capR, 8, 6),
        tile: 'snowCap',
        tx: 0,
        ty: isFarEnd ? 1.1 : 1.13,
        tz: pz,
        sx: 1.05,
        sy: 0.52,
        sz: 1.05,
      },
      {
        geometry: new THREE.SphereGeometry(isFarEnd ? 0.24 : 0.26, 7, 5),
        tile: 'snowCap',
        tx: 0,
        ty: -0.02,
        tz: pz,
        sx: 1.15,
        sy: 0.42,
        sz: 1.25,
      },
    );
  }

  parts.push(
    {
      geometry: new THREE.BoxGeometry(0.1, 0.12, VILLAGE_FENCE_SINGLE_BAY_LENGTH_M + 0.06),
      tile: 'railWood',
      tx: 0,
      ty: 0.42,
      tz: 0,
      rx: -0.01,
    },
    {
      geometry: new THREE.BoxGeometry(0.1, 0.12, VILLAGE_FENCE_SINGLE_BAY_LENGTH_M + 0.06),
      tile: 'railWood',
      tx: 0,
      ty: 0.86,
      tz: 0,
      rx: 0.01,
    },
    {
      geometry: new THREE.BoxGeometry(0.14, 0.08, VILLAGE_FENCE_SINGLE_BAY_LENGTH_M - 0.16),
      tile: 'snowCap',
      tx: 0,
      ty: 0.95,
      tz: 0,
      rx: 0.01,
    },
  );

  return buildMergedTexturedGeometry(
    parts,
    VILLAGE_FENCE_ATLAS_TILES,
    'VillageFenceSingleBayGeo',
    true,
  );
}

export interface VillageFenceAssets {
  readonly singleBayGeo: THREE.BufferGeometry;
  readonly material: THREE.MeshToonMaterial;
  readonly atlasTex: THREE.Texture;
}

export function createVillageFenceAssets(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
): VillageFenceAssets {
  const singleBayGeo = buildSingleBayFenceGeometry();
  gfx.markAsCache(singleBayGeo, singleBayGeo.name);
  const atlasTex = createProceduralCanvasTexture(
    gfx,
    VILLAGE_FENCE_ATLAS_SIZE,
    VILLAGE_FENCE_ATLAS_SIZE,
    drawVillageFenceAtlas,
    'VillageFenceAtlasTex',
    [143, 93, 47, 255],
  );
  const material = createTexturedToonMaterial(
    gfx,
    atlasTex,
    materials.gradientMap,
    materials.sharedUniforms,
    'VillageFenceToonMaterial',
  );
  return { singleBayGeo, material, atlasTex };
}

export function createVillageFenceLandmarkDef(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  outlineMaterial?: THREE.Material,
): LandmarkModelDef {
  const fenceGeo = buildVillageFenceGeometry();
  gfx.markAsCache(fenceGeo, fenceGeo.name);
  const atlasTex = createProceduralCanvasTexture(
    gfx,
    VILLAGE_FENCE_ATLAS_SIZE,
    VILLAGE_FENCE_ATLAS_SIZE,
    drawVillageFenceAtlas,
    'VillageFenceAtlasTex',
    [143, 93, 47, 255],
  );
  const fenceMat = createTexturedToonMaterial(
    gfx,
    atlasTex,
    materials.gradientMap,
    materials.sharedUniforms,
    'VillageFenceToonMaterial',
  );

  return {
    id: 'proc:fence:village_fence',
    poolCapacity: 12,
    yawPolicy: 'none',
    createInstance: (index) => {
      const group = new THREE.Group();
      group.name = `PooledVillageFence_${index}`;
      addPartWithOptionalOutline(
        gfx,
        group,
        fenceGeo,
        fenceMat,
        outlineMaterial,
        `VillageFence_${index}`,
        `VillageFenceOutline_${index}`,
      );
      gfx.markAsCache(group, group.name);
      return { group };
    },
  };
}
