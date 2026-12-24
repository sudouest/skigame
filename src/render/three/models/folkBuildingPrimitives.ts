import * as THREE from 'three';
import type { GraphicsUtils } from '../graphicsUtils';
import type { ChimneyEmitterAnchor, LandmarkModelDef } from '../landmarkTypes';
import { createTexturedToonMaterial, type SharedToonMaterials } from '../toonMaterials';
import { type AtlasTileRect, createProceduralCanvasTexture } from './proceduralModelUtils';

export interface FolkBuildingLandmarkConfig {
  readonly id: string;
  readonly poolCapacity: number;
  readonly smokeAnchors: readonly ChimneyEmitterAnchor[];
  readonly buildingGeo: THREE.BufferGeometry;
  readonly glowGeo: THREE.BufferGeometry;
  readonly atlasSize: number;
  readonly drawAtlas: (ctx: CanvasRenderingContext2D) => void;
  readonly atlasLabel: string;
  readonly atlasFallbackRgba: readonly [number, number, number, number];
  readonly materialLabel: string;
  readonly instancePrefix: string;
}

/** Registers a pooled Folk Building landmark archetype with cached geometry, atlas toon material, optional outline, and glow mesh. */
export function createFolkBuildingLandmarkDef(
  gfx: GraphicsUtils,
  materials: SharedToonMaterials,
  outlineMaterial: THREE.Material | undefined,
  cfg: FolkBuildingLandmarkConfig,
): LandmarkModelDef {
  const { buildingGeo, glowGeo, instancePrefix } = cfg;
  gfx.markAsCache(buildingGeo, buildingGeo.name);
  gfx.markAsCache(glowGeo, glowGeo.name);

  const atlasTex = createProceduralCanvasTexture(
    gfx,
    cfg.atlasSize,
    cfg.atlasSize,
    cfg.drawAtlas,
    cfg.atlasLabel,
    cfg.atlasFallbackRgba,
  );
  const buildingMat = createTexturedToonMaterial(
    gfx,
    atlasTex,
    materials.gradientMap,
    materials.sharedUniforms,
    cfg.materialLabel,
  );

  return {
    id: cfg.id,
    poolCapacity: cfg.poolCapacity,
    yawPolicy: 'faceTrail',
    smokeAnchors: cfg.smokeAnchors,
    createInstance: (index) => {
      const group = new THREE.Group();
      group.name = `Pooled${instancePrefix}_${index}`;
      const mesh = gfx.createMesh(buildingGeo, buildingMat, `${instancePrefix}_${index}`);
      mesh.castShadow = true;
      if (outlineMaterial) {
        const outlineMesh = gfx.createMesh(buildingGeo, outlineMaterial, `${instancePrefix}Outline_${index}`);
        outlineMesh.castShadow = false;
        group.add(outlineMesh);
      }
      const glowMesh = gfx.createMesh(glowGeo, materials.beaconGlowMaterial, `${instancePrefix}Glow_${index}`);
      glowMesh.castShadow = false;
      group.add(mesh, glowMesh);
      gfx.markAsCache(group, group.name);
      return { group };
    },
  };
}

export interface LogBarkTileOptions {
  readonly stops: ReadonlyArray<readonly [number, string]>;
  readonly grainColor: string;
  readonly grainWidth: number;
  readonly grainOffsets: readonly number[];
  readonly alternateBow?: boolean;
  readonly knots?: ReadonlyArray<readonly [number, number]>;
}

export function drawLogBarkTile(
  ctx: CanvasRenderingContext2D,
  t: AtlasTileRect,
  opts: LogBarkTileOptions,
): void {
  const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
  for (const [pos, col] of opts.stops) {
    grad.addColorStop(pos, col);
  }
  ctx.fillStyle = grad;
  ctx.fillRect(t.px, t.py, t.pw, t.ph);

  ctx.strokeStyle = opts.grainColor;
  ctx.lineWidth = opts.grainWidth;
  for (let i = 0; i < opts.grainOffsets.length; i++) {
    const y = t.py + opts.grainOffsets[i]!;
    const c1 = opts.alternateBow ? (i % 2 === 0 ? 7 : -6) : 6;
    const c2 = opts.alternateBow ? (i % 2 === 0 ? -6 : 7) : -6;
    ctx.beginPath();
    ctx.moveTo(t.px, y);
    ctx.bezierCurveTo(t.px + (opts.alternateBow ? 140 : 160), y + c1, t.px + 340, y + c2, t.px + t.pw, y);
    ctx.stroke();
  }
  if (opts.knots) {
    ctx.strokeStyle = '#5c3310';
    ctx.lineWidth = 2.5;
    for (const [kx, ky] of opts.knots) {
      ctx.beginPath();
      ctx.ellipse(t.px + kx, t.py + ky, 22, 8, 0.05, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
}

export interface LogEndTileOptions {
  readonly ink: string;
  readonly withOuterBarkRing?: boolean;
  readonly spiralTurns: number;
  readonly spiralSteps: number;
}

export function drawLogEndTile(
  ctx: CanvasRenderingContext2D,
  t: AtlasTileRect,
  opts: LogEndTileOptions,
): void {
  ctx.fillStyle = '#5a3215';
  ctx.fillRect(t.px, t.py, t.pw, t.ph);
  const cx = t.px + t.pw * 0.5;
  const cy = t.py + t.ph * 0.5;
  if (opts.withOuterBarkRing) {
    ctx.fillStyle = '#995e22';
    ctx.beginPath();
    ctx.arc(cx, cy, 122, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = '#dec08e';
  ctx.strokeStyle = opts.ink;
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.arc(cx, cy, 108, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  if (opts.withOuterBarkRing) {
    ctx.strokeStyle = '#c49b60';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(cx, cy, 86, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.strokeStyle = '#573317';
  ctx.lineWidth = 4.2;
  ctx.beginPath();
  for (let i = 0; i <= opts.spiralSteps; i++) {
    const f = i / opts.spiralSteps;
    const ang = f * Math.PI * 2 * opts.spiralTurns;
    const rad = 8 + f * 84;
    const px = cx + Math.cos(ang) * rad;
    const py = cy + Math.sin(ang) * rad;
    if (i === 0) {
      ctx.moveTo(px, py);
    } else {
      ctx.lineTo(px, py);
    }
  }
  ctx.stroke();
}

export interface VerticalPlanksTileOptions {
  readonly baseColor: string;
  readonly evenColor: string;
  readonly oddColor: string;
  readonly plankCount: number;
  readonly ink: string;
  readonly seamWidth?: number;
  readonly borderWidth?: number;
  readonly grainColor?: string;
}

export function drawVerticalPlanksTile(
  ctx: CanvasRenderingContext2D,
  t: AtlasTileRect,
  opts: VerticalPlanksTileOptions,
): void {
  ctx.fillStyle = opts.baseColor;
  ctx.fillRect(t.px, t.py, t.pw, t.ph);
  const plankW = t.pw / opts.plankCount;
  for (let i = 0; i < opts.plankCount; i++) {
    const px = t.px + i * plankW;
    ctx.fillStyle = i % 2 === 0 ? opts.evenColor : opts.oddColor;
    ctx.fillRect(px, t.py, plankW, t.ph);
    ctx.strokeStyle = opts.ink;
    ctx.lineWidth = opts.seamWidth ?? 4;
    ctx.beginPath();
    ctx.moveTo(px, t.py);
    ctx.lineTo(px, t.py + t.ph);
    ctx.stroke();
    if (opts.grainColor) {
      ctx.strokeStyle = opts.grainColor;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(px + 22, t.py + 20);
      ctx.lineTo(px + 20, t.py + t.ph - 20);
      ctx.moveTo(px + 44, t.py + 35);
      ctx.lineTo(px + 46, t.py + t.ph - 18);
      ctx.stroke();
    }
  }
  if (opts.borderWidth && opts.borderWidth > 0) {
    const inset = opts.borderWidth * 0.5;
    ctx.strokeStyle = opts.ink;
    ctx.lineWidth = opts.borderWidth;
    ctx.strokeRect(t.px + inset, t.py + inset, t.pw - opts.borderWidth, t.ph - opts.borderWidth);
  }
}

export function drawRoundFrameBeadsTile(
  ctx: CanvasRenderingContext2D,
  t: AtlasTileRect,
  bgColor: string,
  ink: string,
  beadCount: number,
  evenBeadColor: string,
  beadRadius: number,
): void {
  ctx.fillStyle = bgColor;
  ctx.fillRect(t.px, t.py, t.pw, t.ph);
  const cx = t.px + t.pw * 0.5;
  const cy = t.py + t.ph * 0.5;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.arc(cx, cy, 118, 0, Math.PI * 2);
  ctx.stroke();
  for (let i = 0; i < beadCount; i++) {
    const ang = (i / beadCount) * Math.PI * 2;
    ctx.fillStyle = i % 2 === 0 ? evenBeadColor : '#c93428';
    ctx.beginPath();
    ctx.arc(cx + Math.cos(ang) * 98, cy + Math.sin(ang) * 98, beadRadius, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function drawSnowBankTile(
  ctx: CanvasRenderingContext2D,
  t: AtlasTileRect,
  stops: readonly [string, string, string],
  wispColor: string,
  wispStartX: number,
  wispStartY: number,
  wispCtrlY: number,
  wispEndX: number,
  wispEndY: number,
): void {
  const grad = ctx.createLinearGradient(t.px, t.py, t.px, t.py + t.ph);
  grad.addColorStop(0, stops[0]);
  grad.addColorStop(0.55, stops[1]);
  grad.addColorStop(1, stops[2]);
  ctx.fillStyle = grad;
  ctx.fillRect(t.px, t.py, t.pw, t.ph);
  ctx.strokeStyle = wispColor;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(t.px + wispStartX, t.py + wispStartY);
  ctx.quadraticCurveTo(t.px + 128, t.py + wispCtrlY, t.px + wispEndX, t.py + wispEndY);
  ctx.stroke();
}
