import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  CAMPAIGN_LEVEL_COUNT,
  GOAL_SIGN_DEFS,
  getChapterSignId,
} from '../../../content/campaignLevels';
import { CampaignController } from '../../../sim/campaignController';
import {
  createSpineFrameOut,
  type SegmentLandmarkRequirement,
  type TrailWindowView,
} from '../../../sim/contracts';
import { TrailWindow } from '../../../sim/trailWindow';
import { createStubSegmentView, createStubTrailWindow } from '../../../test/simTestFixtures';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { LandmarkStreamer } from '../landmarkStreamer';
import { createProceduralMeshAssets } from '../meshFactory';
import {
  buildChapterGateGeometries,
  CHAPTER_GATE_ANIMALS,
  CHAPTER_GATE_ATLAS_PAD_PX,
  CHAPTER_GATE_ATLAS_SIZE,
  CHAPTER_GATE_ATLAS_TILES,
  CHAPTER_GATE_BEAM_HALF_D,
  CHAPTER_GATE_BEAM_Y,
  CHAPTER_GATE_BRACE_INWARD_REACH,
  CHAPTER_GATE_HEADERS,
  CHAPTER_GATE_HORN_CANOPY_Y,
  CHAPTER_GATE_HORN_SIGN_ARCH_DROP,
  CHAPTER_GATE_HORN_SIGN_H,
  CHAPTER_GATE_HORN_SIGN_W,
  CHAPTER_GATE_HORN_SIGN_Y_TOP,
  CHAPTER_GATE_MIN_HALF_SPAN,
  CHAPTER_GATE_MAX_HALF_SPAN,
  CHAPTER_GATE_PEDIMENT_SIGN_H,
  CHAPTER_GATE_PEDIMENT_SIGN_W,
  CHAPTER_GATE_PEDIMENT_SIGN_Y_BOTTOM,
  CHAPTER_GATE_PEDIMENT_Y,
  CHAPTER_GATE_SIGN_BASE_W,
  CHAPTER_GATE_SIGN_DEPTH,
  CHAPTER_GATE_SIGN_TEX_H,
  CHAPTER_GATE_SIGN_TEX_W,
  CHAPTER_GATE_SIGN_TILES,
  CHAPTER_GATE_SIGN_TOTAL_H,
  CHAPTER_GATE_SIGN_Y_BOTTOM,
  CHAPTER_GATE_SIGN_Z_CENTER,
  computeChapterCanopyScale,
  createChapterGateAssets,
  createChapterGateObject,
  drawChapterGateAtlas,
  drawChapterGateSignSheet,
  resolveChapterGateAnimals,
  resolveChapterGateHeader,
  resolveChapterGateSignSpec,
  type ChapterGateSignTileName,
  type ChapterGateTileName,
} from '../models/chapterGateModel';
import { mirrorNonIndexedGeometryX } from '../models/proceduralModelUtils';
import { createTrailGateAssets } from '../models/trailGateModel';
import { createSmoothOutlineMaterial } from '../outlineShader';
import { createSharedToonMaterials } from '../toonMaterials';

function createRecordingCanvas2DContext(drawnTexts?: string[]): CanvasRenderingContext2D {
  const noopGradient = { addColorStop: () => undefined };
  const target: Record<string, unknown> = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineJoin: 'round',
    lineCap: 'round',
    font: '800 64px Outfit',
    textAlign: 'left',
    textBaseline: 'middle',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetY: 0,
    globalAlpha: 1,
    measureText: (text: string) => {
      const match = /(\d+(?:\.\d+)?)px/.exec(String(target.font));
      const px = match ? Number(match[1]) : 48;
      return { width: text.length * px * 0.62 };
    },
    fillText: (text: string, x: number, y: number) => {
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
      drawnTexts?.push(text);
    },
    createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => {
      for (const n of [x0, y0, x1, y1]) expect(Number.isFinite(n)).toBe(true);
      return noopGradient;
    },
    createRadialGradient: (
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) => {
      for (const n of [x0, y0, r0, x1, y1, r1]) expect(Number.isFinite(n)).toBe(true);
      return noopGradient;
    },
  };
  return new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return obj[prop as string];
      return (...args: unknown[]) => {
        for (const arg of args) {
          if (typeof arg === 'number') expect(Number.isFinite(arg)).toBe(true);
        }
        return undefined;
      };
    },
  }) as unknown as CanvasRenderingContext2D;
}

function assertFiniteTexturedGeo(geo: THREE.BufferGeometry): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  const smooth = geo.getAttribute('aSmoothNormal') as THREE.BufferAttribute;
  expect(pos).toBeDefined();
  expect(norm).toBeDefined();
  expect(uv).toBeDefined();
  expect(smooth).toBeDefined();
  expect(geo.index).toBeNull();
  expect(pos.count).toBeGreaterThan(0);
  expect(pos.count % 3).toBe(0);

  for (let i = 0; i < pos.count; i++) {
    expect(Number.isFinite(pos.getX(i))).toBe(true);
    expect(Number.isFinite(pos.getY(i))).toBe(true);
    expect(Number.isFinite(pos.getZ(i))).toBe(true);
    expect(Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i))).toBeCloseTo(1, 3);
    expect(Math.hypot(smooth.getX(i), smooth.getY(i), smooth.getZ(i))).toBeCloseTo(1, 2);
    expect(uv.getX(i)).toBeGreaterThanOrEqual(0);
    expect(uv.getX(i)).toBeLessThanOrEqual(1);
    expect(uv.getY(i)).toBeGreaterThanOrEqual(0);
    expect(uv.getY(i)).toBeLessThanOrEqual(1);
  }
}

describe('Modular Carved-Animal Chapter Gate Model', () => {
  it('defines 16 non-overlapping padded frame atlas tiles and 2 sign tiles across all 3 header styles', () => {
    const frameKeys = Object.keys(CHAPTER_GATE_ATLAS_TILES) as ChapterGateTileName[];
    expect(frameKeys).toHaveLength(16);

    for (let i = 0; i < frameKeys.length; i++) {
      const a = CHAPTER_GATE_ATLAS_TILES[frameKeys[i]!];
      expect(a.px).toBeGreaterThanOrEqual(0);
      expect(a.py).toBeGreaterThanOrEqual(0);
      expect(a.px + a.pw).toBeLessThanOrEqual(CHAPTER_GATE_ATLAS_SIZE);
      expect(a.py + a.ph).toBeLessThanOrEqual(CHAPTER_GATE_ATLAS_SIZE);
      expect(a.u1).toBeGreaterThan(a.u0);
      expect(a.v1).toBeGreaterThan(a.v0);
      // Verify CHAPTER_GATE_ATLAS_PAD_PX margin on UV bounds (mipmap bleed guard)
      expect(a.u0).toBeCloseTo((a.px + CHAPTER_GATE_ATLAS_PAD_PX) / CHAPTER_GATE_ATLAS_SIZE, 5);
      expect(a.u1).toBeCloseTo(
        (a.px + a.pw - CHAPTER_GATE_ATLAS_PAD_PX) / CHAPTER_GATE_ATLAS_SIZE,
        5,
      );

      for (let j = i + 1; j < frameKeys.length; j++) {
        const b = CHAPTER_GATE_ATLAS_TILES[frameKeys[j]!];
        const overlapX = a.px < b.px + b.pw && a.px + a.pw > b.px;
        const overlapY = a.py < b.py + b.ph && a.py + a.ph > b.py;
        expect(overlapX && overlapY, `tiles ${frameKeys[i]} and ${frameKeys[j]}`).toBe(false);
      }
    }

    // Verify every tile block in drawChapterGateAtlas clips cleanly to its exact rect
    const clipRects: Array<[number, number, number, number]> = [];
    let pendingRect: [number, number, number, number] | null = null;
    const baseCtx = createRecordingCanvas2DContext();
    const clipSpyCtx = new Proxy(baseCtx as unknown as Record<string, unknown>, {
      get(obj, prop) {
        if (prop === 'rect') {
          return (x: number, y: number, w: number, h: number) => {
            pendingRect = [x, y, w, h];
          };
        }
        if (prop === 'clip') {
          return () => {
            if (pendingRect) clipRects.push(pendingRect);
            pendingRect = null;
          };
        }
        return obj[prop as string];
      },
    }) as unknown as CanvasRenderingContext2D;
    expect(() => drawChapterGateAtlas(clipSpyCtx)).not.toThrow();
    expect(clipRects).toHaveLength(16);
    for (const k of frameKeys) {
      const t = CHAPTER_GATE_ATLAS_TILES[k];
      expect(clipRects).toContainEqual([t.px, t.py, t.pw, t.ph]);
    }

    const signKeys = Object.keys(CHAPTER_GATE_SIGN_TILES) as ChapterGateSignTileName[];
    expect(signKeys).toHaveLength(2);
    const face = CHAPTER_GATE_SIGN_TILES.signFace;
    const back = CHAPTER_GATE_SIGN_TILES.woodBack;
    expect(face.py + face.ph).toBeLessThan(back.py);
    expect(face.px + face.pw).toBeLessThanOrEqual(CHAPTER_GATE_SIGN_TEX_W);
    expect(back.py + back.ph).toBeLessThanOrEqual(CHAPTER_GATE_SIGN_TEX_H);

    // Every chapter & goal sign paints cleanly across all 3 header signboard styles
    const plaqueHeights: Record<(typeof CHAPTER_GATE_HEADERS)[number], number> = {
      trussGable: CHAPTER_GATE_SIGN_TOTAL_H,
      mountainPediment: CHAPTER_GATE_PEDIMENT_SIGN_H,
      alpineHorn: CHAPTER_GATE_HORN_SIGN_H,
    };
    const worldLetterHeights: Record<string, Record<string, number>> = {};
    for (const headerId of CHAPTER_GATE_HEADERS) {
      for (const def of GOAL_SIGN_DEFS) {
        if (def.id === 'goal:finish') continue;
        const drawn: string[] = [];
        const ctx = createRecordingCanvas2DContext(drawn);
        const spec = resolveChapterGateSignSpec(def.id);
        expect(spec.signId).toBe(def.id);
        expect(spec.label).toBe(def.label);
        expect(() => drawChapterGateSignSheet(ctx, spec, headerId)).not.toThrow();
        const compact = spec.label.toUpperCase().replace(/\s+/g, '');
        expect(drawn.join('').split(compact).length - 1).toBeGreaterThanOrEqual(2);
        expect(ctx.font).toContain('Outfit');
        if (def.id === 'goal:replay' || def.id === 'goal:next' || def.id === 'goal:restart') {
          const match = /(\d+(?:\.\d+)?)px/.exec(String(ctx.font));
          const fontPx = match ? Number(match[1]) : 0;
          const worldH = (fontPx / face.ph) * plaqueHeights[headerId];
          worldLetterHeights[def.id] ??= {};
          worldLetterHeights[def.id]![headerId] = worldH;
        }
      }
    }

    // World-space text size parity: pediment & horn match trussGable within ±15%
    for (const id of ['goal:replay', 'goal:next', 'goal:restart'] as const) {
      const refH = worldLetterHeights[id]!.trussGable!;
      const minH = id === 'goal:replay' ? 0.8 : 0.94;
      for (const headerId of ['mountainPediment', 'alpineHorn'] as const) {
        const h = worldLetterHeights[id]![headerId]!;
        expect(h, `${id} ${headerId} min height`).toBeGreaterThanOrEqual(minH);
        expect(h, `${id} ${headerId} parity vs trussGable`).toBeGreaterThanOrEqual(refH * 0.85);
        expect(h, `${id} ${headerId} parity vs trussGable`).toBeLessThanOrEqual(refH * 1.15);
      }
    }
  });

  it('builds finite CCW smooth-normal geometries within triangle budget and enforces Goal/Wide clearances', () => {
    const geos = buildChapterGateGeometries();
    const allGeos: THREE.BufferGeometry[] = [
      geos.leftPostBaseGeo,
      geos.rightPostBaseGeo,
      geos.animalGeos.bear,
      geos.animalGeos.owl,
      geos.animalGeos.badger,
      geos.animalGeos.foxLeft,
      geos.animalGeos.foxRight,
    ];
    for (const headerId of CHAPTER_GATE_HEADERS) {
      const h = geos.headers[headerId];
      allGeos.push(h.beamGeo, h.canopyGeo, h.signPlaqueGeo, h.leftCapGeo, h.rightCapGeo);
    }
    expect(allGeos).toHaveLength(22);
    for (const g of allGeos) {
      assertFiniteTexturedGeo(g);
    }

    const assertOutwardWinding = (
      geo: THREE.BufferGeometry,
      label: string,
      filter?: (i: number) => boolean,
    ): number => {
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
      let checked = 0;
      for (let i = 0; i < pos.count; i += 3) {
        if (filter && !filter(i)) continue;
        const ux = pos.getX(i + 1) - pos.getX(i);
        const uy = pos.getY(i + 1) - pos.getY(i);
        const uz = pos.getZ(i + 1) - pos.getZ(i);
        const vx = pos.getX(i + 2) - pos.getX(i);
        const vy = pos.getY(i + 2) - pos.getY(i);
        const vz = pos.getZ(i + 2) - pos.getZ(i);
        const cx = uy * vz - uz * vy;
        const cy = uz * vx - ux * vz;
        const cz = ux * vy - uy * vx;
        const dot = cx * norm.getX(i) + cy * norm.getY(i) + cz * norm.getZ(i);
        expect(dot, `${label} tri ${i / 3}`).toBeGreaterThanOrEqual(-1e-6);
        checked++;
      }
      return checked;
    };

    const assertFrontPlusZ = (geo: THREE.BufferGeometry, zFront: number, minTris: number): void => {
      const signPos = geo.getAttribute('position') as THREE.BufferAttribute;
      const signNorm = geo.getAttribute('normal') as THREE.BufferAttribute;
      let frontTris = 0;
      for (let i = 0; i < signPos.count; i += 3) {
        if (
          Math.abs(signPos.getZ(i) - zFront) < 1e-4 &&
          Math.abs(signPos.getZ(i + 1) - zFront) < 1e-4 &&
          Math.abs(signPos.getZ(i + 2) - zFront) < 1e-4
        ) {
          const ax = signPos.getX(i + 1) - signPos.getX(i);
          const ay = signPos.getY(i + 1) - signPos.getY(i);
          const bx = signPos.getX(i + 2) - signPos.getX(i);
          const by = signPos.getY(i + 2) - signPos.getY(i);
          expect(ax * by - ay * bx).toBeGreaterThan(0);
          expect(signNorm.getZ(i)).toBeGreaterThan(0.95);
          frontTris++;
        }
      }
      expect(frontTris).toBeGreaterThanOrEqual(minTris);
    };

    // Verify front +Z CCW winding on all 3 header sign plaques
    assertFrontPlusZ(
      geos.headers.trussGable.signPlaqueGeo,
      CHAPTER_GATE_SIGN_Z_CENTER + CHAPTER_GATE_SIGN_DEPTH * 0.5,
      40,
    );
    assertFrontPlusZ(geos.headers.mountainPediment.signPlaqueGeo, 0.16 + 0.18, 30);
    assertFrontPlusZ(geos.headers.alpineHorn.signPlaqueGeo, 0.28, 40);

    // Verify foxLeft is a true outward-wound X-mirror of foxRight (tail curls outward -X vs +X)
    const frPos = geos.animalGeos.foxRight.getAttribute('position') as THREE.BufferAttribute;
    const flPos = geos.animalGeos.foxLeft.getAttribute('position') as THREE.BufferAttribute;
    expect(flPos.count).toBe(frPos.count);
    geos.animalGeos.foxRight.computeBoundingBox();
    geos.animalGeos.foxLeft.computeBoundingBox();
    expect(geos.animalGeos.foxRight.boundingBox!.max.x).toBeGreaterThan(1.2);
    expect(geos.animalGeos.foxLeft.boundingBox!.min.x).toBeCloseTo(
      -geos.animalGeos.foxRight.boundingBox!.max.x,
      4,
    );
    assertOutwardWinding(geos.animalGeos.foxLeft, 'foxLeft');

    const inTile = (
      u: number,
      v: number,
      tile: { u0: number; v0: number; u1: number; v1: number },
    ): boolean => u >= tile.u0 - 1e-4 && u <= tile.u1 + 1e-4 && v >= tile.v0 - 1e-4 && v <= tile.v1 + 1e-4;

    // Verify outward CCW winding on pediment prism and alpine horn arched log + snow shoulders
    const pedBeamUv = geos.headers.mountainPediment.beamGeo.getAttribute('uv') as THREE.BufferAttribute;
    const pedDarkTris = assertOutwardWinding(
      geos.headers.mountainPediment.beamGeo,
      'mountainPediment.prism',
      (i) => inTile(pedBeamUv.getX(i), pedBeamUv.getY(i), CHAPTER_GATE_ATLAS_TILES.carvedWoodDark),
    );
    expect(pedDarkTris).toBe(8);
    expect(assertOutwardWinding(geos.headers.alpineHorn.beamGeo, 'alpineHorn.beamGeo')).toBeGreaterThan(300);

    // Verify chamfered beam front face triangles point strictly +Z and wing snow leaves center clear
    const beamPos = geos.beamGeo.getAttribute('position') as THREE.BufferAttribute;
    const beamNorm = geos.beamGeo.getAttribute('normal') as THREE.BufferAttribute;
    const beamUv = geos.beamGeo.getAttribute('uv') as THREE.BufferAttribute;
    const snowTile = CHAPTER_GATE_ATLAS_TILES.snowCap;
    let beamFrontTris = 0;
    let wingSnowTris = 0;
    let goalEaveSnowMaxY = -Infinity;
    for (let i = 0; i < beamPos.count; i += 3) {
      if (
        Math.abs(beamPos.getZ(i) - CHAPTER_GATE_BEAM_HALF_D) < 1e-3 &&
        Math.abs(beamPos.getZ(i + 1) - CHAPTER_GATE_BEAM_HALF_D) < 1e-3 &&
        Math.abs(beamPos.getZ(i + 2) - CHAPTER_GATE_BEAM_HALF_D) < 1e-3 &&
        Math.abs(beamNorm.getX(i)) < 0.9
      ) {
        expect(beamNorm.getZ(i)).toBeGreaterThan(0.95);
        beamFrontTris++;
      }
      if (inTile(beamUv.getX(i), beamUv.getY(i), snowTile)) {
        wingSnowTris++;
        for (let k = 0; k < 3; k++) {
          const idx = i + k;
          const bx = Math.abs(beamPos.getX(idx));
          const by = beamPos.getY(idx);
          // Zero snow vertices in roof-sheltered center |x| < 6.0 (prevents side fins slicing beam)
          expect(bx).toBeGreaterThanOrEqual(6.0);
          // Goal Stage eave sits at |u| = 0.723 -> |x| = 7.23 on default halfSpan 10.0
          if (bx <= 7.35 && by > goalEaveSnowMaxY) {
            goalEaveSnowMaxY = by;
          }
        }
      }
    }
    expect(beamFrontTris).toBeGreaterThanOrEqual(2);
    expect(wingSnowTris).toBeGreaterThan(100);
    // Goal Stage rafter bottom at |u| = 0.723 is ~11.77 m; snow must stay well below it
    expect(goalEaveSnowMaxY).toBeLessThan(11.72);

    // Grounded post bases & Goal Stage outer protrusion <= 2.25 m across all 3 header caps
    geos.leftPostBaseGeo.computeBoundingBox();
    geos.rightPostBaseGeo.computeBoundingBox();
    expect(geos.leftPostBaseGeo.boundingBox!.min.y).toBeLessThanOrEqual(-1.4);
    expect(geos.rightPostBaseGeo.boundingBox!.min.y).toBeLessThanOrEqual(-1.4);
    expect(Math.abs(geos.leftPostBaseGeo.boundingBox!.min.x)).toBeLessThanOrEqual(2.25);
    expect(geos.rightPostBaseGeo.boundingBox!.max.x).toBeLessThanOrEqual(2.25);

    // Goal Stage (halfSpan = 6.2): knee brace inner tip clears signboard half-width for ALL 3 headers
    const sMin = computeChapterCanopyScale(CHAPTER_GATE_MIN_HALF_SPAN);
    const goalBraceInnerX = CHAPTER_GATE_MIN_HALF_SPAN - CHAPTER_GATE_BRACE_INWARD_REACH;
    expect(CHAPTER_GATE_SIGN_BASE_W * 0.5 * sMin).toBeLessThanOrEqual(goalBraceInnerX);
    expect(CHAPTER_GATE_PEDIMENT_SIGN_W * 0.5 * sMin).toBeLessThanOrEqual(goalBraceInnerX);
    // Include rolled scroll end cylinders (+0.28 half-width) on alpineHorn
    expect((CHAPTER_GATE_HORN_SIGN_W * 0.5 + 0.28) * sMin).toBeLessThanOrEqual(goalBraceInnerX);
    expect(CHAPTER_GATE_BEAM_Y + 1.35 * sMin).toBeGreaterThan(CHAPTER_GATE_BEAM_Y + 0.725 + 0.35);

    // All 3 header caps: outer protrusion <= 2.25 m, braces behind animal heads (z <= -0.02, y >= 8.65)
    const trussTile = CHAPTER_GATE_ATLAS_TILES.trussWood;
    for (const headerId of CHAPTER_GATE_HEADERS) {
      const h = geos.headers[headerId];
      h.leftCapGeo.computeBoundingBox();
      h.rightCapGeo.computeBoundingBox();
      expect(Math.abs(h.leftCapGeo.boundingBox!.min.x), `${headerId} left cap`).toBeLessThanOrEqual(2.25);
      expect(h.rightCapGeo.boundingBox!.max.x, `${headerId} right cap`).toBeLessThanOrEqual(2.25);

      for (const capGeo of [h.leftCapGeo, h.rightCapGeo]) {
        const pPos = capGeo.getAttribute('position') as THREE.BufferAttribute;
        const pUv = capGeo.getAttribute('uv') as THREE.BufferAttribute;
        let braceTris = 0;
        for (let i = 0; i < pPos.count; i += 3) {
          if (!inTile(pUv.getX(i), pUv.getY(i), trussTile)) continue;
          const avgX = Math.abs((pPos.getX(i) + pPos.getX(i + 1) + pPos.getX(i + 2)) / 3);
          const avgY = (pPos.getY(i) + pPos.getY(i + 1) + pPos.getY(i + 2)) / 3;
          if (avgX > 0.55 && avgY >= 7.0 && avgY <= 10.5) {
            braceTris++;
            expect(avgY).toBeGreaterThanOrEqual(8.65);
            for (let k = 0; k < 3; k++) {
              expect(pPos.getZ(i + k)).toBeLessThanOrEqual(-0.02);
            }
          }
        }
        expect(braceTris, `${headerId} brace tris`).toBeGreaterThan(20);
      }
    }

    // carvedFascia maps strictly to front/back faces with circular ~2:1 segment ratio; pine/pinecone attach to plaque z=0.94
    const canopyPos = geos.canopyGeo.getAttribute('position') as THREE.BufferAttribute;
    const canopyNorm = geos.canopyGeo.getAttribute('normal') as THREE.BufferAttribute;
    const canopyUv = geos.canopyGeo.getAttribute('uv') as THREE.BufferAttribute;
    const fasciaTile = CHAPTER_GATE_ATLAS_TILES.carvedFascia;
    const pineTile = CHAPTER_GATE_ATLAS_TILES.pineBough;
    const pineconeTile = CHAPTER_GATE_ATLAS_TILES.pinecone;
    let fasciaTris = 0;
    let pineMinZ = Infinity;
    let pineMaxZ = -Infinity;
    let pineSpineFrontHits = 0;
    let pineconeMinZ = Infinity;
    let pineconeMaxZ = -Infinity;
    const pineMidU = (pineTile.u0 + pineTile.u1) * 0.5;
    for (let i = 0; i < canopyPos.count; i += 3) {
      const u = canopyUv.getX(i);
      const v = canopyUv.getY(i);
      if (inTile(u, v, fasciaTile)) {
        fasciaTris++;
        expect(Math.abs(canopyNorm.getZ(i))).toBeGreaterThan(0.8);
      } else if (inTile(u, v, pineTile)) {
        for (let k = 0; k < 3; k++) {
          const z = canopyPos.getZ(i + k);
          if (z < pineMinZ) pineMinZ = z;
          if (z > pineMaxZ) pineMaxZ = z;
        }
        if (canopyNorm.getZ(i) > 0.3 && Math.abs(canopyUv.getX(i) - pineMidU) < 0.04) {
          pineSpineFrontHits++;
        }
      } else if (inTile(u, v, pineconeTile)) {
        for (let k = 0; k < 3; k++) {
          const z = canopyPos.getZ(i + k);
          if (z < pineconeMinZ) pineconeMinZ = z;
          if (z > pineconeMaxZ) pineconeMaxZ = z;
        }
      }
    }
    // 6 segments/slope * 2 slopes * 2 faces (front/back) * 2 tris = 48
    expect(fasciaTris).toBe(48);
    expect(pineMinZ).toBeLessThanOrEqual(0.94);
    expect(pineMaxZ).toBeGreaterThan(0.98);
    expect(pineSpineFrontHits).toBeGreaterThan(0);
    expect(pineconeMinZ).toBeLessThanOrEqual(0.94);
    expect(pineconeMaxZ).toBeGreaterThan(1.05);

    // Owl beak tip points forward (+Z): narrower spread near z > 1.10 than base at z < 0.85
    const owlPos = geos.animalGeos.owl.getAttribute('position') as THREE.BufferAttribute;
    const owlUv = geos.animalGeos.owl.getAttribute('uv') as THREE.BufferAttribute;
    const darkTile = CHAPTER_GATE_ATLAS_TILES.carvedWoodDark;
    let beakTipMaxZ = -Infinity;
    let beakTipCount = 0;
    let beakTipMaxDx = 0;
    let beakBaseMaxDx = 0;
    for (let i = 0; i < owlPos.count; i++) {
      if (!inTile(owlUv.getX(i), owlUv.getY(i), darkTile)) continue;
      const oy = owlPos.getY(i);
      const oz = owlPos.getZ(i);
      const ox = Math.abs(owlPos.getX(i));
      if (oy >= 7.2 && oy <= 7.65 && ox <= 0.25) {
        if (oz > beakTipMaxZ) beakTipMaxZ = oz;
        if (oz > 1.10) {
          beakTipCount++;
          if (ox > beakTipMaxDx) beakTipMaxDx = ox;
        } else if (oz >= 0.72 && oz <= 0.86) {
          if (ox > beakBaseMaxDx) beakBaseMaxDx = ox;
        }
      }
    }
    expect(beakTipMaxZ).toBeGreaterThan(1.15);
    expect(beakTipCount).toBeGreaterThan(0);
    expect(beakTipMaxDx).toBeLessThan(beakBaseMaxDx);

    // Bear, Badger & Fox forelegs angle downward-forward (shoulder back/high, wrist front/low)
    const warmTile = CHAPTER_GATE_ATLAS_TILES.carvedWoodWarm;
    for (const [name, animalGeo] of [
      ['bear', geos.animalGeos.bear],
      ['badger', geos.animalGeos.badger],
      ['fox', geos.animalGeos.foxRight],
    ] as const) {
      const aPos = animalGeo.getAttribute('position') as THREE.BufferAttribute;
      const aUv = animalGeo.getAttribute('uv') as THREE.BufferAttribute;
      let upperFrontCount = 0;
      let lowerFrontCount = 0;
      for (let i = 0; i < aPos.count; i++) {
        if (!inTile(aUv.getX(i), aUv.getY(i), warmTile)) continue;
        const ax = Math.abs(aPos.getX(i));
        const ay = aPos.getY(i);
        const az = aPos.getZ(i);
        // Upper-outer-front (where backwards arms erroneously protruded)
        if (ay >= 6.45 && ay <= 6.85 && ax >= 0.45 && az >= 0.65) {
          upperFrontCount++;
        }
        // Lower-wrist front (where properly angled arms connect to paws)
        if (ay >= 5.5 && ay <= 6.0 && ax >= 0.25 && az >= 0.65) {
          lowerFrontCount++;
        }
      }
      expect(upperFrontCount, `${name} arm top should not poke forward`).toBe(0);
      expect(lowerFrontCount, `${name} arm wrist should reach forward paw`).toBeGreaterThan(0);
    }

    // Wide Chapter 1 (halfSpan = 13.2): headroom >= 7.5 m for ALL 3 headers & trussGable plaque embedded in beam
    const sMax = computeChapterCanopyScale(CHAPTER_GATE_MAX_HALF_SPAN);
    expect(CHAPTER_GATE_BEAM_Y + CHAPTER_GATE_SIGN_Y_BOTTOM * sMax).toBeGreaterThanOrEqual(7.5);
    expect(
      CHAPTER_GATE_PEDIMENT_Y + CHAPTER_GATE_PEDIMENT_SIGN_Y_BOTTOM * sMax,
    ).toBeGreaterThanOrEqual(7.5);
    const hornLowestLocalY =
      CHAPTER_GATE_HORN_SIGN_Y_TOP - CHAPTER_GATE_HORN_SIGN_H - CHAPTER_GATE_HORN_SIGN_ARCH_DROP;
    expect(CHAPTER_GATE_HORN_CANOPY_Y + hornLowestLocalY * sMax).toBeGreaterThanOrEqual(7.5);
    const signBackZ = CHAPTER_GATE_SIGN_Z_CENTER - CHAPTER_GATE_SIGN_DEPTH * 0.5;
    expect(signBackZ).toBeLessThan(CHAPTER_GATE_BEAM_HALF_D - 0.05);

    // Triangle budget per assembled gate (worst-case animal pair) across ALL 3 headers
    const sharedPostTris =
      (geos.leftPostBaseGeo.getAttribute('position').count +
        geos.rightPostBaseGeo.getAttribute('position').count) /
      3;
    const maxAnimalTris = Math.max(
      ...Object.values(geos.animalGeos).map((g) => g.getAttribute('position').count / 3),
    );
    for (const headerId of CHAPTER_GATE_HEADERS) {
      const h = geos.headers[headerId];
      const headerTris =
        (h.beamGeo.getAttribute('position').count +
          h.canopyGeo.getAttribute('position').count +
          h.signPlaqueGeo.getAttribute('position').count +
          h.leftCapGeo.getAttribute('position').count +
          h.rightCapGeo.getAttribute('position').count) /
        3;
      expect(
        sharedPostTris + headerTris + maxAnimalTris * 2,
        `${headerId} tri budget`,
      ).toBeLessThanOrEqual(8500);
    }

    for (const g of allGeos) g.dispose();
  });

  it('deterministically assigns all 36 combinations (3 headers × 12 distinct ordered animal pairs)', () => {
    const pairs = new Set<string>();
    const headers = new Set<string>();
    const combos = new Set<string>();
    for (let segId = 1; segId <= 60; segId++) {
      for (let seed = 1; seed <= 24; seed++) {
        const pair = resolveChapterGateAnimals(segId, seed * 7919);
        const header = resolveChapterGateHeader(segId, seed * 7919);
        expect(pair.left).not.toBe(pair.right);
        expect(CHAPTER_GATE_ANIMALS).toContain(pair.left);
        expect(CHAPTER_GATE_ANIMALS).toContain(pair.right);
        expect(CHAPTER_GATE_HEADERS).toContain(header);
        expect(resolveChapterGateAnimals(segId, seed * 7919)).toEqual(pair);
        expect(resolveChapterGateHeader(segId, seed * 7919)).toBe(header);
        pairs.add(`${pair.left}:${pair.right}`);
        headers.add(header);
        combos.add(`${header}:${pair.left}:${pair.right}`);
      }
    }
    expect(pairs.size).toBe(12);
    expect(headers.size).toBe(3);
    expect(combos.size).toBe(36);
  });

  it('swaps modular animal verticals and horizontal headers cleanly via assignGeometry with 0 disposed geometries and 0 GPU leaks', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const gateAssets = createChapterGateAssets(gfx, mats, outlineMat);

    // Spy on dispose across ALL 22 cached geometries — assignGeometry must never dispose them
    const cachedGeos: THREE.BufferGeometry[] = [
      gateAssets.leftPostBaseGeo,
      gateAssets.rightPostBaseGeo,
      ...Object.values(gateAssets.animalGeos),
    ];
    for (const h of Object.values(gateAssets.headers)) {
      cachedGeos.push(h.beamGeo, h.canopyGeo, h.signPlaqueGeo, h.leftCapGeo, h.rightCapGeo);
    }
    const disposeSpies = cachedGeos.map((geo) => vi.spyOn(geo, 'dispose'));

    const gate = createChapterGateObject(gfx, gateAssets, 'goal:next', 'bear', 'owl', 'trussGable');
    scene.add(gate.group);
    const beamHolder = gate.group.getObjectByName('ChapterGateBeamHolder')!;
    const canopyHolder = gate.group.getObjectByName('ChapterGateCanopyHolder')!;
    const beamMesh = gate.group.getObjectByName('ChapterGateBeam') as THREE.Mesh;
    const canopyMesh = gate.group.getObjectByName('ChapterGateCanopy') as THREE.Mesh;
    const plaqueMesh = gate.group.getObjectByName('ChapterGateSignPlaque') as THREE.Mesh;
    const leftCapMesh = gate.group.getObjectByName('ChapterGateLeftPostCap') as THREE.Mesh;
    const rightCapMesh = gate.group.getObjectByName('ChapterGateRightPostCap') as THREE.Mesh;
    const leftSlot = gate.group.getObjectByName('ChapterGateLeftAnimalSlot')!;
    const rightSlot = gate.group.getObjectByName('ChapterGateRightAnimalSlot')!;
    const leftMesh = gate.group.getObjectByName('ChapterGateLeftAnimal') as THREE.Mesh;
    const rightMesh = gate.group.getObjectByName('ChapterGateRightAnimal') as THREE.Mesh;

    expect(leftSlot.scale.x).toBeGreaterThan(0);
    expect(rightSlot.scale.x).toBeGreaterThan(0);

    // Verify shadow flags on opaque vs outline meshes
    gate.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        if (obj.name.endsWith('Outline')) {
          expect(obj.castShadow).toBe(false);
        } else {
          expect(obj.castShadow).toBe(true);
          expect(obj.receiveShadow).toBe(false);
        }
      }
    });

    // Cycle every header × animal pair × both width extremes
    for (let hIdx = 0; hIdx < CHAPTER_GATE_HEADERS.length; hIdx++) {
      const header = CHAPTER_GATE_HEADERS[hIdx]!;
      const hGeos = gateAssets.headers[header];
      for (let i = 0; i < CHAPTER_GATE_ANIMALS.length; i++) {
        const left = CHAPTER_GATE_ANIMALS[i]!;
        const right = CHAPTER_GATE_ANIMALS[(i + 1) % CHAPTER_GATE_ANIMALS.length]!;
        const width = i % 2 === 0 ? 9.0 : 16.0;
        gate.setConfig(getChapterSignId(i + 1), width, left, right, header);
        expect(canopyHolder.scale.z).toBe(1);
        expect(beamHolder.scale.z).toBe(1);
        expect(gate.group.userData.headerId).toBe(header);
        expect(gate.group.userData.leftAnimal).toBe(left);
        expect(gate.group.userData.rightAnimal).toBe(right);
        expect(beamMesh.geometry).toBe(hGeos.beamGeo);
        expect(canopyMesh.geometry).toBe(hGeos.canopyGeo);
        expect(plaqueMesh.geometry).toBe(hGeos.signPlaqueGeo);
        expect(leftCapMesh.geometry).toBe(hGeos.leftCapGeo);
        expect(rightCapMesh.geometry).toBe(hGeos.rightCapGeo);
        expect(leftMesh.geometry).toBe(
          left === 'fox' ? gateAssets.animalGeos.foxLeft : gateAssets.animalGeos[left],
        );
        expect(rightMesh.geometry).toBe(
          right === 'fox' ? gateAssets.animalGeos.foxRight : gateAssets.animalGeos[right],
        );
      }
    }

    for (const spy of disposeSpies) {
      expect(spy).not.toHaveBeenCalled();
    }

    expect(() => tracker.markAllForContextRestore()).not.toThrow();
    expect(tracker.checkLeaks(0, false, scene).totalLeaks).toBe(0);

    gfx.disposeObject(gate.group);
    tracker.disposeAll();
    const stats = tracker.getStats();
    expect(stats.activeObjects).toBe(0);
    expect(stats.cachedGeometries).toBe(0);
    expect(stats.cachedMaterials).toBe(0);
    expect(stats.cachedTextures).toBe(0);
  });

  it('reduces trailGateModel pre-baked signs to 6 and promotes Goal Stage chapter gates seamlessly with identical animals', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const meshAssets = createProceduralMeshAssets(gfx);

    const forkGateAssets = createTrailGateAssets(gfx, mats, outlineMat);
    // Only 5 playable stages + goal:finish eagerly baked on trailGateModel
    expect(forkGateAssets.stageSignMaterials.size).toBe(6);
    expect(forkGateAssets.stageSignMaterials.has('goal:finish')).toBe(true);
    expect(forkGateAssets.stageSignMaterials.has('goal:next')).toBe(false);

    const streamer = new LandmarkStreamer(gfx, mats, meshAssets, { outlineMaterial: outlineMat });
    scene.add(streamer.rootGroup);

    // Advance real TrailWindow to Hop G-1 (Goal Stage in nextLeft, 3 choice gates in lookaheadLandmarks)
    const ctrl = new CampaignController();
    const started = ctrl.startLevel(1337, 1, 'start');
    const win = new TrailWindow(
      started.levelSeed,
      started.levelDef.startStageId,
      undefined,
      undefined,
      false,
      undefined,
      'normal',
      ctrl.buildTreeConfig()!,
    );
    const frame = createSpineFrameOut();
    for (let hop = 0; hop < 10 && !win.nextLeft?.isGoalStage; hop++) {
      const next = win.nextLeft!;
      const advS = Math.max(45, next.length * 0.45);
      next.sampleSpineFrame(advS, frame);
      win.updateProgression(next.id, advS, 40, frame.posX, frame.posZ);
    }
    expect(win.nextLeft?.isGoalStage).toBe(true);
    expect(win.lookaheadLandmarks).toHaveLength(3);

    streamer.sync(win);
    const preChapterGates = new Map<
      string,
      { obj: THREE.Object3D; left: string; right: string; header: string }
    >();
    let preFinishCount = 0;
    streamer.rootGroup.traverse((n) => {
      if (n.name === 'ChapterGateLandmark') {
        preChapterGates.set(String(n.userData.stageId), {
          obj: n,
          left: String(n.userData.leftAnimal),
          right: String(n.userData.rightAnimal),
          header: String(n.userData.headerId),
        });
      }
      if (n.name === 'ForkArchLandmark' && n.userData.stageId === 'goal:finish') {
        preFinishCount++;
      }
    });
    expect(preFinishCount).toBe(1);
    expect(preChapterGates.size).toBe(3);

    // Promote Goal Stage -> curr; exact same 3 ChapterGateLandmark Object3Ds, headers & animals persist!
    const goalSeg = win.nextLeft!;
    const advS = Math.max(45, goalSeg.length * 0.45);
    goalSeg.sampleSpineFrame(advS, frame);
    win.updateProgression(goalSeg.id, advS, 40, frame.posX, frame.posZ);
    expect(win.curr.isGoalStage).toBe(true);
    expect(win.lookaheadLandmarks).toHaveLength(0);

    streamer.sync(win);
    let postChapterCount = 0;
    streamer.rootGroup.traverse((n) => {
      if (n.name === 'ChapterGateLandmark') {
        postChapterCount++;
        const prev = preChapterGates.get(String(n.userData.stageId));
        expect(prev).toBeDefined();
        expect(n).toBe(prev!.obj);
        expect(String(n.userData.leftAnimal)).toBe(prev!.left);
        expect(String(n.userData.rightAnimal)).toBe(prev!.right);
        expect(String(n.userData.headerId)).toBe(prev!.header);
      }
    });
    expect(postChapterCount).toBe(3);

    // Verify regular fork arches stay on ForkArchLandmark
    const forkReq: SegmentLandmarkRequirement = {
      id: 'fork_arch_99_left',
      kind: 'forkArch',
      segmentId: 99,
      s: 140,
      x: -10,
      worldX: -10,
      worldY: -10,
      worldZ: -140,
      yawRad: 0,
      clearanceRadius: 4.5,
      visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'], variant: 'fork_arch' },
      badgeStageId: 'powder-bowl',
      forkSide: 'left',
      gateHalfWidth: 10,
    };
    const stubWin: TrailWindowView = createStubTrailWindow({
      curr: createStubSegmentView({ id: 99, seed: 42, landmarks: [forkReq] }),
    });
    streamer.sync(stubWin);
    let sawForkArch = false;
    let sawChapterGate = false;
    streamer.rootGroup.traverse((n) => {
      if (n.name === 'ForkArchLandmark') sawForkArch = true;
      if (n.name === 'ChapterGateLandmark') sawChapterGate = true;
    });
    expect(sawForkArch).toBe(true);
    expect(sawChapterGate).toBe(false);
    expect(tracker.checkLeaks(0, false, scene).totalLeaks).toBe(0);

    streamer.clearAll();
    tracker.disposeAll();
    expect(tracker.getStats().activeObjects).toBe(0);
    expect(tracker.getStats().cachedGeometries).toBe(0);
    expect(tracker.getStats().cachedMaterials).toBe(0);
    expect(tracker.getStats().cachedTextures).toBe(0);
  });

  it('resolves every campaign chapter sign and goal:endless uniquely, handles landmark mutation, and saturates poolCapacity 6', () => {
    expect(GOAL_SIGN_DEFS.filter((d) => d.id.startsWith('goal:chapter_'))).toHaveLength(
      CAMPAIGN_LEVEL_COUNT,
    );
    const seen = new Set<string>();
    for (let n = 1; n <= CAMPAIGN_LEVEL_COUNT; n++) {
      const id = getChapterSignId(n);
      const spec = resolveChapterGateSignSpec(id);
      expect(spec.signId).toBe(id);
      expect(spec.signId).not.toBe('default');
      expect(spec.label).toBe(`Chapter ${n}`);
      expect(seen.has(id)).toBe(false);
      seen.add(id);
    }
    const endlessSpec = resolveChapterGateSignSpec('goal:endless');
    expect(endlessSpec.signId).toBe('goal:endless');
    expect(endlessSpec.label).toBe('Endless Slopes');

    // Verify mirrorNonIndexedGeometryX rejects indexed geometry and preserves color & groups
    const indexedBox = new THREE.BoxGeometry(1, 1, 1);
    expect(() => mirrorNonIndexedGeometryX(indexedBox)).toThrow(/non-indexed/);
    indexedBox.dispose();

    const nonIdx = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
    const nVerts = nonIdx.getAttribute('position').count;
    const colors = new Float32Array(nVerts * 3);
    for (let i = 0; i < nVerts; i++) {
      colors[i * 3] = 0.25;
      colors[i * 3 + 1] = 0.5;
      colors[i * 3 + 2] = 0.75;
    }
    nonIdx.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    nonIdx.clearGroups();
    nonIdx.addGroup(0, 18, 0);
    nonIdx.addGroup(18, nVerts - 18, 1);
    const origNorm = nonIdx.getAttribute('normal') as THREE.BufferAttribute;
    const origNx0 = origNorm.getX(0);
    const origNy0 = origNorm.getY(0);
    const origNz0 = origNorm.getZ(0);
    const mirrored = mirrorNonIndexedGeometryX(nonIdx, 'TestMirror');
    expect(mirrored.getAttribute('color')).toBeDefined();
    expect(mirrored.getAttribute('color').getX(0)).toBeCloseTo(0.25, 5);
    expect(mirrored.getAttribute('normal').getX(0)).toBeCloseTo(-origNx0, 5);
    expect(mirrored.getAttribute('normal').getY(0)).toBeCloseTo(origNy0, 5);
    expect(mirrored.getAttribute('normal').getZ(0)).toBeCloseTo(origNz0, 5);
    expect(mirrored.groups).toHaveLength(2);
    expect(mirrored.groups[1]!.materialIndex).toBe(1);
    nonIdx.dispose();
    mirrored.dispose();

    // Test goal:endless promotion, reconcileLandmark mutation, and poolCapacity 6 saturation
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const meshAssets = createProceduralMeshAssets(gfx);
    const streamer = new LandmarkStreamer(gfx, mats, meshAssets, { outlineMaterial: outlineMat });
    scene.add(streamer.rootGroup);

    const makeChapterReq = (
      id: string,
      segmentId: number,
      segmentSeed: number,
      badgeStageId: string,
      z: number,
    ): SegmentLandmarkRequirement => ({
      id,
      kind: 'forkArch',
      segmentId,
      segmentSeed,
      s: Math.abs(z),
      x: 0,
      worldX: 0,
      worldY: 0,
      worldZ: z,
      yawRad: 0,
      clearanceRadius: 5,
      visual: {
        kind: 'procedural',
        preset: 'arch',
        palette: ['#78350f'],
        variant: 'chapter_gate',
      },
      badgeStageId,
      gateHalfWidth: 12,
    });

    const sixGates = [
      makeChapterReq('cg_0', 1, 101, 'goal:endless', -20),
      makeChapterReq('cg_1', 2, 102, 'goal:chapter_1', -40),
      makeChapterReq('cg_2', 3, 103, 'goal:chapter_2', -60),
      makeChapterReq('cg_3', 4, 104, 'goal:chapter_3', -80),
      makeChapterReq('cg_4', 5, 105, 'goal:chapter_4', -100),
      makeChapterReq('cg_5', 6, 106, 'goal:chapter_5', -120),
    ];
    streamer.sync(
      createStubTrailWindow({
        curr: createStubSegmentView({ id: 1, seed: 101, landmarks: sixGates }),
      }),
    );
    const liveGates: THREE.Object3D[] = [];
    streamer.rootGroup.traverse((n) => {
      if (n.name === 'ChapterGateLandmark') liveGates.push(n);
    });
    expect(liveGates).toHaveLength(6);
    const endlessNode = liveGates.find((n) => n.userData.stageId === 'goal:endless');
    expect(endlessNode).toBeDefined();
    expect(endlessNode!.userData.trailName).toBe('Endless Slopes');

    // Mutate segmentSeed & badgeStageId on existing landmark id -> reconfigures in place
    const origObj = endlessNode!;
    streamer.sync(
      createStubTrailWindow({
        curr: createStubSegmentView({
          id: 1,
          seed: 99999,
          landmarks: [
            makeChapterReq('cg_0', 1, 99999, 'goal:chapter_12', -20),
            ...sixGates.slice(1),
          ],
        }),
      }),
    );
    expect(origObj.userData.stageId).toBe('goal:chapter_12');
    expect(origObj.userData.trailName).toBe('Chapter 12');
    const updatedAnimals = resolveChapterGateAnimals(1, 99999);
    const updatedHeader = resolveChapterGateHeader(1, 99999);
    expect(origObj.userData.leftAnimal).toBe(updatedAnimals.left);
    expect(origObj.userData.rightAnimal).toBe(updatedAnimals.right);
    expect(origObj.userData.headerId).toBe(updatedHeader);

    expect(tracker.checkLeaks(0, false, scene).totalLeaks).toBe(0);
    streamer.clearAll();
    tracker.disposeAll();
    expect(tracker.getStats().activeObjects).toBe(0);
  });
});
