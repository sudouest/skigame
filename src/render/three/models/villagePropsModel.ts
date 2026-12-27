import * as THREE from 'three';
import type { GraphicsUtils } from '../graphicsUtils';
import type { LandmarkModelDef } from '../landmarkTypes';
import { createTexturedToonMaterial, type SharedToonMaterials } from '../toonMaterials';
import { drawLogEndTile, drawSnowBankTile } from './folkBuildingPrimitives';
import {
  addPartWithOptionalOutline,
  type AtlasTileRect,
  buildMergedColoredGeometry,
  buildMergedTexturedGeometry,
  type ColoredGeometryPart,
  createProceduralCanvasTexture,
  makeAtlasTile,
  paintAtlasTile,
  type TexturedGeometryPart,
} from './proceduralModelUtils';

export const VILLAGE_PROPS_ATLAS_SIZE = 512;

export type VillagePropsTileName =
  | 'pineGreen'
  | 'barkWood'
  | 'mailboxRed'
  | 'garlandGold'
  | 'snowCap'
  | 'logEnd';

export const VILLAGE_PROPS_ATLAS_TILES: Readonly<Record<VillagePropsTileName, AtlasTileRect>> = {
  pineGreen: makeAtlasTile(0, 0, 256, 256, VILLAGE_PROPS_ATLAS_SIZE, 2),
  barkWood: makeAtlasTile(256, 0, 128, 256, VILLAGE_PROPS_ATLAS_SIZE, 2),
  mailboxRed: makeAtlasTile(384, 0, 128, 256, VILLAGE_PROPS_ATLAS_SIZE, 2),
  garlandGold: makeAtlasTile(0, 256, 128, 256, VILLAGE_PROPS_ATLAS_SIZE, 2),
  logEnd: makeAtlasTile(128, 256, 128, 256, VILLAGE_PROPS_ATLAS_SIZE, 2),
  snowCap: makeAtlasTile(256, 256, 256, 256, VILLAGE_PROPS_ATLAS_SIZE, 2),
};

export function drawVillagePropsAtlas(ctx: CanvasRenderingContext2D): void {
  const ink = '#24140b';
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  paintAtlasTile(ctx, VILLAGE_PROPS_ATLAS_TILES.pineGreen, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
    grad.addColorStop(0, '#2e7152');
    grad.addColorStop(0.55, '#21543d');
    grad.addColorStop(1, '#163a2a');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#3b8c64';
    ctx.lineWidth = 4;
    for (let y = 32; y < t.ph; y += 44) {
      for (let x = 22; x < t.pw; x += 48) {
        ctx.beginPath();
        ctx.moveTo(t.px + x, t.py + y);
        ctx.lineTo(t.px + x - 10, t.py + y + 18);
        ctx.moveTo(t.px + x, t.py + y);
        ctx.lineTo(t.px + x + 10, t.py + y + 18);
        ctx.stroke();
      }
    }
  });

  paintAtlasTile(ctx, VILLAGE_PROPS_ATLAS_TILES.barkWood, (t) => {
    ctx.fillStyle = '#6c4020';
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#42240e';
    ctx.lineWidth = 3.5;
    for (const xOff of [26, 62, 98]) {
      ctx.beginPath();
      ctx.moveTo(t.px + xOff, t.py);
      ctx.lineTo(t.px + xOff + 3, t.py + t.ph);
      ctx.stroke();
    }
  });

  paintAtlasTile(ctx, VILLAGE_PROPS_ATLAS_TILES.mailboxRed, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py);
    grad.addColorStop(0, '#96241d');
    grad.addColorStop(0.45, '#c9382b');
    grad.addColorStop(1, '#851e18');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
    ctx.strokeStyle = '#4a120e';
    ctx.lineWidth = 4;
    ctx.strokeRect(t.px + 2, t.py + 2, t.pw - 4, t.ph - 4);
  });

  paintAtlasTile(ctx, VILLAGE_PROPS_ATLAS_TILES.garlandGold, (t) => {
    const grad = ctx.createLinearGradient(t.px, t.py, t.px + t.pw, t.py + t.ph);
    grad.addColorStop(0, '#e8a82e');
    grad.addColorStop(0.5, '#f9d86c');
    grad.addColorStop(1, '#c48118');
    ctx.fillStyle = grad;
    ctx.fillRect(t.px, t.py, t.pw, t.ph);
  });

  drawLogEndTile(ctx, VILLAGE_PROPS_ATLAS_TILES.logEnd, {
    ink,
    withOuterBarkRing: true,
    spiralTurns: 2.6,
    spiralSteps: 48,
  });

  drawSnowBankTile(
    ctx,
    VILLAGE_PROPS_ATLAS_TILES.snowCap,
    ['#fbfdff', '#eef5fc', '#cee0ef'],
    '#b2c8dc',
    24,
    118,
    92,
    232,
    126,
  );

  ctx.restore();
}

export interface FestivePineGeometries {
  readonly bodyGeo: THREE.BufferGeometry;
  readonly glowGeo: THREE.BufferGeometry;
}

export function buildFestivePineGeometries(): FestivePineGeometries {
  const parts: TexturedGeometryPart<VillagePropsTileName>[] = [];
  const glowParts: ColoredGeometryPart[] = [];

  // Buried trunk skirt (down to y = -0.6 m) + ground snow cushion
  parts.push(
    {
      geometry: new THREE.CylinderGeometry(0.28, 0.36, 2.2, 8),
      tile: 'barkWood',
      ty: 0.5,
    },
    {
      geometry: new THREE.SphereGeometry(0.95, 8, 5),
      tile: 'snowCap',
      ty: -0.02,
      sx: 1.0,
      sy: 0.32,
      sz: 1.0,
    },
  );

  const tiers = [
    { y: 2.0, r: 1.95, h: 2.4, snowY: 2.72, snowR: 1.15 },
    { y: 3.45, r: 1.48, h: 2.15, snowY: 4.1, snowR: 0.86 },
    { y: 4.8, r: 1.02, h: 1.85, snowY: 5.36, snowR: 0.58 },
  ];
  for (let i = 0; i < tiers.length; i++) {
    const tier = tiers[i]!;
    parts.push(
      {
        geometry: new THREE.ConeGeometry(tier.r, tier.h, 9),
        tile: 'pineGreen',
        ty: tier.y,
        ry: i * 0.35,
      },
      {
        geometry: new THREE.ConeGeometry(tier.snowR, tier.h * 0.42, 9),
        tile: 'snowCap',
        ty: tier.snowY,
        ry: i * 0.35,
      },
      // Refined draped festive garland ring (alternating red & gold ribbons)
      {
        geometry: new THREE.TorusGeometry(tier.r * 0.69, 0.048, 6, 18),
        tile: i % 2 === 0 ? 'mailboxRed' : 'garlandGold',
        ty: tier.y - tier.h * 0.2,
        rx: Math.PI * 0.5 + (i % 2 === 0 ? 0.16 : -0.16),
      },
    );

    // Seat baubles and glowing fairy lights flush on the exact cone surface at each height `y`
    const coneRadiusAt = (y: number): number =>
      Math.max(0.12, tier.r * (0.5 - (y - tier.y) / tier.h));
    const baubleCount = 6 - i;
    for (let b = 0; b < baubleCount; b++) {
      const ang = (b / baubleCount) * Math.PI * 2 + i * 0.7;
      const by = tier.y - tier.h * 0.26 + (b % 2) * 0.28;
      const bRad = coneRadiusAt(by) + 0.04;
      const bx = Math.cos(ang) * bRad;
      const bz = Math.sin(ang) * bRad;
      parts.push({
        geometry: new THREE.SphereGeometry(0.11, 7, 5),
        tile: b % 2 === 0 ? 'mailboxRed' : 'garlandGold',
        tx: bx,
        ty: by,
        tz: bz,
      });

      const lAng = ang + Math.PI / baubleCount;
      const ly = by + 0.18;
      const lRad = coneRadiusAt(ly) + 0.03;
      glowParts.push({
        geometry: new THREE.SphereGeometry(0.095, 6, 5),
        color: b % 2 === 0 ? '#ffe580' : '#ffcf5c',
        tx: Math.cos(lAng) * lRad,
        ty: ly,
        tz: Math.sin(lAng) * lRad,
      });
    }
  }

  // Glowing golden topper star (peak ~6.15 m)
  glowParts.push({
    geometry: new THREE.OctahedronGeometry(0.24, 0),
    color: '#ffe87c',
    ty: 5.9,
  });

  const bodyGeo = buildMergedTexturedGeometry(
    parts,
    VILLAGE_PROPS_ATLAS_TILES,
    'FestivePineBodyGeo',
    true,
  );
  const glowGeo = buildMergedColoredGeometry(glowParts, 'FestivePineGlowGeo', false);
  return { bodyGeo, glowGeo };
}

export function buildVillageMailboxGeometry(): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<VillagePropsTileName>[] = [
    // Grounded wooden post (skirt to y = -0.5 m)
    { geometry: new THREE.BoxGeometry(0.16, 1.62, 0.16), tile: 'barkWood', ty: 0.31 },
    { geometry: new THREE.SphereGeometry(0.28, 7, 5), tile: 'snowCap', ty: -0.02, sx: 1.0, sy: 0.45, sz: 1.0 },
    // Cross-arm bracket
    { geometry: new THREE.BoxGeometry(0.14, 0.1, 0.56), tile: 'barkWood', ty: 1.12, tz: 0.12 },
    // Classic rounded-top red mailbox body
    { geometry: new THREE.BoxGeometry(0.36, 0.28, 0.62), tile: 'mailboxRed', ty: 1.3, tz: 0.14 },
    {
      geometry: new THREE.CylinderGeometry(0.18, 0.18, 0.62, 10),
      tile: 'mailboxRed',
      ty: 1.44,
      tz: 0.14,
      rx: Math.PI * 0.5,
    },
    // Little gold flag
    { geometry: new THREE.BoxGeometry(0.03, 0.26, 0.14), tile: 'garlandGold', tx: 0.2, ty: 1.46, tz: 0.08 },
    // Snow cushion crowning top
    {
      geometry: new THREE.SphereGeometry(0.2, 8, 5),
      tile: 'snowCap',
      ty: 1.6,
      tz: 0.14,
      sx: 0.9,
      sy: 0.35,
      sz: 1.55,
    },
  ];
  return buildMergedTexturedGeometry(parts, VILLAGE_PROPS_ATLAS_TILES, 'VillageMailboxGeo', true);
}

export function buildFirewoodPileGeometry(): THREE.BufferGeometry {
  const parts: TexturedGeometryPart<VillagePropsTileName>[] = [
    // Snow grounding base (skirt to y = -0.4 m)
    { geometry: new THREE.BoxGeometry(1.78, 0.42, 0.88), tile: 'snowCap', ty: -0.19 },
  ];

  const logGroups: Readonly<Record<number, VillagePropsTileName>> = {
    0: 'barkWood',
    1: 'logEnd',
    2: 'logEnd',
  };

  for (let row = 0; row < 3; row++) {
    const cols = 4 - row;
    const ly = 0.16 + row * 0.27;
    for (let c = 0; c < cols; c++) {
      const lx = (c - (cols - 1) * 0.5) * 0.38;
      parts.push({
        geometry: new THREE.CylinderGeometry(0.155, 0.16, 0.78, 8),
        tile: 'barkWood',
        groupTiles: logGroups,
        tx: lx,
        ty: ly,
        tz: 0,
        rx: Math.PI * 0.5,
      });
    }
  }

  parts.push({
    geometry: new THREE.SphereGeometry(0.45, 8, 5),
    tile: 'snowCap',
    tx: 0,
    ty: 0.86,
    tz: 0,
    sx: 1.65,
    sy: 0.28,
    sz: 0.88,
  });

  return buildMergedTexturedGeometry(parts, VILLAGE_PROPS_ATLAS_TILES, 'FirewoodPileGeo', true);
}

export function createVillagePropsLandmarkDefs(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  outlineMaterial?: THREE.Material,
): {
  readonly festivePine: LandmarkModelDef;
  readonly mailbox: LandmarkModelDef;
  readonly firewoodPile: LandmarkModelDef;
} {
  const atlasTex = createProceduralCanvasTexture(
    gfx,
    VILLAGE_PROPS_ATLAS_SIZE,
    VILLAGE_PROPS_ATLAS_SIZE,
    drawVillagePropsAtlas,
    'VillagePropsAtlasTex',
    [46, 113, 82, 255],
  );
  const propsMat = createTexturedToonMaterial(
    gfx,
    atlasTex,
    materials.gradientMap,
    materials.sharedUniforms,
    'VillagePropsToonMaterial',
  );

  const pineGeos = buildFestivePineGeometries();
  gfx.markAsCache(pineGeos.bodyGeo, pineGeos.bodyGeo.name);
  gfx.markAsCache(pineGeos.glowGeo, pineGeos.glowGeo.name);

  const mailboxGeo = buildVillageMailboxGeometry();
  gfx.markAsCache(mailboxGeo, mailboxGeo.name);

  const firewoodGeo = buildFirewoodPileGeometry();
  gfx.markAsCache(firewoodGeo, firewoodGeo.name);

  const festivePine: LandmarkModelDef = {
    id: 'proc:pine:festive_pine',
    poolCapacity: 16,
    yawPolicy: 'none',
    createInstance: (index) => {
      const group = new THREE.Group();
      group.name = `PooledFestivePine_${index}`;
      addPartWithOptionalOutline(
        gfx,
        group,
        pineGeos.bodyGeo,
        propsMat,
        outlineMaterial,
        `FestivePine_${index}`,
        `FestivePineOutline_${index}`,
      );
      const glowMesh = gfx.createMesh(
        pineGeos.glowGeo,
        materials.beaconGlowMaterial,
        `FestivePineGlow_${index}`,
      );
      glowMesh.castShadow = false;
      group.add(glowMesh);
      gfx.markAsCache(group, group.name);
      return { group };
    },
  };

  const mailbox: LandmarkModelDef = {
    id: 'proc:prop:village_mailbox',
    poolCapacity: 8,
    yawPolicy: 'none',
    createInstance: (index) => {
      const group = new THREE.Group();
      group.name = `PooledVillageMailbox_${index}`;
      const mesh = gfx.createMesh(mailboxGeo, propsMat, `VillageMailbox_${index}`);
      mesh.castShadow = false;
      group.add(mesh);
      if (outlineMaterial) {
        const outline = gfx.createMesh(mailboxGeo, outlineMaterial, `VillageMailboxOutline_${index}`);
        outline.castShadow = false;
        group.add(outline);
      }
      gfx.markAsCache(group, group.name);
      return { group };
    },
  };

  const firewoodPile: LandmarkModelDef = {
    id: 'proc:prop:firewood_pile',
    poolCapacity: 8,
    yawPolicy: 'none',
    createInstance: (index) => {
      const group = new THREE.Group();
      group.name = `PooledFirewoodPile_${index}`;
      const mesh = gfx.createMesh(firewoodGeo, propsMat, `FirewoodPile_${index}`);
      mesh.castShadow = false;
      group.add(mesh);
      if (outlineMaterial) {
        const outline = gfx.createMesh(firewoodGeo, outlineMaterial, `FirewoodPileOutline_${index}`);
        outline.castShadow = false;
        group.add(outline);
      }
      gfx.markAsCache(group, group.name);
      return { group };
    },
  };

  return { festivePine, mailbox, firewoodPile };
}
