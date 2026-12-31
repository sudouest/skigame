import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CAMPAIGN_LEVEL_COUNT, getChapterSignId } from '../../../content/campaignLevels';
import { getAllStages } from '../../../content/stages';
import { EventBus } from '../../../core/eventBus';
import type {
  SegmentLandmarkRequirement,
  SimEvents,
  TerrainSegmentView,
  TrailWindowView,
} from '../../../sim/contracts';
import { createStubSegmentView, createStubTrailWindow } from '../../../test/simTestFixtures';
import { createMutablePlayerIntent } from '../../../sim/contracts';
import { SkiSimulation } from '../../../sim/skiSimulation';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { LandmarkStreamer } from '../landmarkStreamer';
import { createProceduralMeshAssets } from '../meshFactory';
import {
  buildTrailGateGeometries,
  computeHangingSignScale,
  computeMountedSignScale,
  createTrailGateAssets,
  createTrailGateObject,
  drawTrailGateAtlas,
  drawTrailGateSignSheet,
  resolveForkGateSignStyle,
  resolveTrailGateSignSpec,
  TRAIL_GATE_ATLAS_SIZE,
  TRAIL_GATE_ATLAS_TILES,
  TRAIL_GATE_BEAM_Y,
  TRAIL_GATE_DEFAULT_HALF_SPAN,
  TRAIL_GATE_HANGING_ANCHOR_X,
  TRAIL_GATE_HANGING_PIVOT_Y,
  TRAIL_GATE_LOG_RADIUS,
  TRAIL_GATE_MAX_HALF_SPAN,
  TRAIL_GATE_MIN_HALF_SPAN,
  TRAIL_GATE_MOUNTED_Z,
  TRAIL_GATE_SIGN_TEX_SIZE,
  TRAIL_GATE_SIGN_TILES,
  type TrailGateSignTileName,
  type TrailGateTileName,
} from '../models/trailGateModel';
import { createSmoothOutlineMaterial } from '../outlineShader';
import { ThreeRenderer } from '../renderer';
import { createSharedToonMaterials } from '../toonMaterials';

interface RecordedCanvasOp {
  readonly op: string;
  readonly y: number | null;
}

function createRecordingCanvas2DContext(
  drawnTexts?: string[],
  recordedOps?: RecordedCanvasOp[],
): CanvasRenderingContext2D {
  const noopGradient = { addColorStop: () => undefined };
  let translateY = 0;
  const savedTranslateY: number[] = [];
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
    save: () => {
      savedTranslateY.push(translateY);
    },
    restore: () => {
      translateY = savedTranslateY.pop() ?? 0;
    },
    translate: (x: number, y: number) => {
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
      translateY += y;
    },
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
    strokeText: (text: string, x: number, y: number) => {
      expect(Number.isFinite(x)).toBe(true);
      expect(Number.isFinite(y)).toBe(true);
      drawnTexts?.push(text);
    },
    createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => {
      for (const n of [x0, y0, x1, y1]) {
        expect(Number.isFinite(n)).toBe(true);
      }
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
      for (const n of [x0, y0, r0, x1, y1, r1]) {
        expect(Number.isFinite(n)).toBe(true);
      }
      return noopGradient;
    },
  };
  const yIndexByOp: Record<string, number> = {
    moveTo: 1,
    lineTo: 1,
    arc: 1,
    ellipse: 1,
    quadraticCurveTo: 3,
    bezierCurveTo: 5,
  };
  return new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return obj[prop as string];
      const opName = String(prop);
      return (...args: unknown[]) => {
        for (const arg of args) {
          if (typeof arg === 'number') {
            expect(Number.isFinite(arg)).toBe(true);
          }
        }
        if (recordedOps) {
          const yIdx = yIndexByOp[opName];
          const rawY = yIdx !== undefined && typeof args[yIdx] === 'number' ? (args[yIdx] as number) : null;
          recordedOps.push({ op: opName, y: rawY !== null ? rawY + translateY : null });
        }
        return undefined;
      };
    },
  }) as unknown as CanvasRenderingContext2D;
}

function createMockGateSegment(
  id: number,
  seed: number,
  landmarks: readonly SegmentLandmarkRequirement[],
): TerrainSegmentView {
  return createStubSegmentView({
    id,
    seed,
    length: 140,
    chunkLength: 35,
    fork: {
      hasFork: true,
      leftStageId: 'powder-bowl',
      rightStageId: 'icy-black',
      obstacleFreeStartS: 90,
      seamWorldY: -35,
      seamWorldZ: -140,
    },
    landmarks,
  });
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
  expect(pos.count).toBeGreaterThan(0);

  for (let i = 0; i < pos.count; i++) {
    expect(Number.isFinite(pos.getX(i))).toBe(true);
    expect(Number.isFinite(pos.getY(i))).toBe(true);
    expect(Number.isFinite(pos.getZ(i))).toBe(true);
    const nLen = Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i));
    expect(nLen).toBeCloseTo(1, 3);
    const sLen = Math.hypot(smooth.getX(i), smooth.getY(i), smooth.getZ(i));
    expect(sLen).toBeCloseTo(1, 2);
    expect(uv.getX(i)).toBeGreaterThanOrEqual(0);
    expect(uv.getX(i)).toBeLessThanOrEqual(1);
    expect(uv.getY(i)).toBeGreaterThanOrEqual(0);
    expect(uv.getY(i)).toBeLessThanOrEqual(1);
  }
}

describe('Simplified Folk Trail Gate Model & Modular Asset Pipeline', () => {
  it('defines 9 non-overlapping frame atlas tiles within 1024x1024 and paints finite Canvas2D folk artwork', () => {
    const keys = Object.keys(TRAIL_GATE_ATLAS_TILES) as TrailGateTileName[];
    expect(keys).toHaveLength(9);

    for (let i = 0; i < keys.length; i++) {
      const a = TRAIL_GATE_ATLAS_TILES[keys[i]!];
      expect(a.px).toBeGreaterThanOrEqual(0);
      expect(a.py).toBeGreaterThanOrEqual(0);
      expect(a.px + a.pw).toBeLessThanOrEqual(TRAIL_GATE_ATLAS_SIZE);
      expect(a.py + a.ph).toBeLessThanOrEqual(TRAIL_GATE_ATLAS_SIZE);
      expect(a.u0).toBeGreaterThanOrEqual(0);
      expect(a.u1).toBeLessThanOrEqual(1);
      expect(a.v0).toBeGreaterThanOrEqual(0);
      expect(a.v1).toBeLessThanOrEqual(1);
      expect(a.u1).toBeGreaterThan(a.u0);
      expect(a.v1).toBeGreaterThan(a.v0);

      for (let j = i + 1; j < keys.length; j++) {
        const b = TRAIL_GATE_ATLAS_TILES[keys[j]!];
        const overlapX = a.px < b.px + b.pw && a.px + a.pw > b.px;
        const overlapY = a.py < b.py + b.ph && a.py + a.ph > b.py;
        expect(overlapX && overlapY, `tiles ${keys[i]} and ${keys[j]} must not overlap`).toBe(false);
      }
    }

    const ctx = createRecordingCanvas2DContext();
    expect(() => drawTrailGateAtlas(ctx)).not.toThrow();
  });

  it('defines non-overlapping signage sheet tiles and paints every trail name onto both mounted and hanging signs', () => {
    const signKeys = Object.keys(TRAIL_GATE_SIGN_TILES) as TrailGateSignTileName[];
    expect(signKeys).toHaveLength(3);

    for (let i = 0; i < signKeys.length; i++) {
      const a = TRAIL_GATE_SIGN_TILES[signKeys[i]!];
      expect(a.px).toBeGreaterThanOrEqual(0);
      expect(a.py).toBeGreaterThanOrEqual(0);
      expect(a.px + a.pw).toBeLessThanOrEqual(TRAIL_GATE_SIGN_TEX_SIZE);
      expect(a.py + a.ph).toBeLessThanOrEqual(TRAIL_GATE_SIGN_TEX_SIZE);
      expect(a.u1).toBeGreaterThan(a.u0);
      expect(a.v1).toBeGreaterThan(a.v0);

      for (let j = i + 1; j < signKeys.length; j++) {
        const b = TRAIL_GATE_SIGN_TILES[signKeys[j]!];
        const overlapX = a.px < b.px + b.pw && a.px + a.pw > b.px;
        const overlapY = a.py < b.py + b.ph && a.py + a.ph > b.py;
        expect(overlapX && overlapY, `sign tiles ${signKeys[i]} and ${signKeys[j]} must not overlap`).toBe(
          false,
        );
      }
    }

    const expectedGateLabels: Record<string, string> = {
      'powder-bowl': 'Powder Bowl',
      'sunny-blue': 'Sunny Blue',
      'granite-gorge': 'Granite Gorge',
      'icy-black': 'Icy Black',
      'blizzard-ridge': 'Blizzard Ridge',
    };

    for (const stage of getAllStages()) {
      const drawnTexts: string[] = [];
      const ctx = createRecordingCanvas2DContext(drawnTexts);
      const spec = resolveTrailGateSignSpec(stage.id);
      expect(spec.trailName).toBe(expectedGateLabels[stage.id]);
      expect(spec.badgeShape).toBe(stage.badge.shape);
      expect(() => drawTrailGateSignSheet(ctx, spec)).not.toThrow();

      // Tracked per-glyph rendering paints drop shadow + fill on both mounted and hanging faces (>= 4 occurrences)
      const compactName = spec.trailName.toUpperCase().replace(/\s+/g, '');
      const occurrences = drawnTexts.join('').split(compactName).length - 1;
      expect(occurrences).toBeGreaterThanOrEqual(4);
      expect(ctx.font).toContain('Outfit');
    }
  });

  it('builds finite smooth-normal gate & signage geometries with grounded posts, clear sightlines, and brace clearances', () => {
    const geos = buildTrailGateGeometries();
    const all = [
      geos.beamCenterGeo,
      geos.leftPostGeo,
      geos.rightPostGeo,
      geos.mountedPlaqueGeo,
      geos.mountedSnowCapGeo,
      geos.hangingPlaqueGeo,
      geos.hangingHardwareGeo,
    ];
    for (const g of all) {
      assertFiniteTexturedGeo(g);
    }

    // Tall gate proportions & grounded post bases (y <= -1.4m)
    expect(TRAIL_GATE_BEAM_Y).toBeGreaterThanOrEqual(10.5);
    expect(TRAIL_GATE_LOG_RADIUS).toBeGreaterThanOrEqual(0.9);
    geos.leftPostGeo.computeBoundingBox();
    geos.rightPostGeo.computeBoundingBox();
    geos.beamCenterGeo.computeBoundingBox();
    geos.mountedPlaqueGeo.computeBoundingBox();
    geos.mountedSnowCapGeo.computeBoundingBox();
    geos.hangingPlaqueGeo.computeBoundingBox();
    geos.hangingHardwareGeo.computeBoundingBox();

    expect(geos.leftPostGeo.boundingBox!.min.y).toBeLessThanOrEqual(-1.4);
    expect(geos.rightPostGeo.boundingBox!.min.y).toBeLessThanOrEqual(-1.4);

    // Zero beam-snow clipping through mounted signboard front face
    const signWorldFrontZ = TRAIL_GATE_MOUNTED_Z + geos.mountedPlaqueGeo.boundingBox!.max.z;
    expect(geos.beamCenterGeo.boundingBox!.max.z).toBeLessThanOrEqual(signWorldFrontZ - 0.25);
    expect(geos.mountedSnowCapGeo.boundingBox!.max.z).toBeLessThanOrEqual(
      geos.mountedPlaqueGeo.boundingBox!.max.z,
    );

    // Mounted snow crest top catches upward sunlight cleanly (upper crown skin above cheeks/core)
    const mountedSnowPos = geos.mountedSnowCapGeo.getAttribute('position') as THREE.BufferAttribute;
    const mountedSnowNorm = geos.mountedSnowCapGeo.getAttribute('normal') as THREE.BufferAttribute;
    let upperMountedSnowCount = 0;
    for (let v = 0; v < mountedSnowPos.count; v++) {
      if (mountedSnowPos.getY(v) > 2.8 && Math.abs(mountedSnowNorm.getX(v)) < 0.9) {
        expect(mountedSnowNorm.getY(v)).toBeGreaterThan(0.25);
        upperMountedSnowCount++;
      }
    }
    expect(upperMountedSnowCount).toBeGreaterThan(40);

    // Hanging plaque clears skier headroom (>= 6.3m at scale=1) & stays strictly beneath beam bottom without touching narrow braces
    const hangWorldMinY = TRAIL_GATE_HANGING_PIVOT_Y + geos.hangingPlaqueGeo.boundingBox!.min.y;
    const hangWorldMaxY = TRAIL_GATE_HANGING_PIVOT_Y + geos.hangingPlaqueGeo.boundingBox!.max.y;
    expect(hangWorldMinY).toBeGreaterThanOrEqual(6.3);
    expect(hangWorldMaxY).toBeLessThan(TRAIL_GATE_BEAM_Y - TRAIL_GATE_LOG_RADIUS - 0.5);
    expect(TRAIL_GATE_HANGING_ANCHOR_X).toBeLessThan(TRAIL_GATE_MIN_HALF_SPAN - 3.25);
    expect(geos.hangingHardwareGeo.boundingBox!.max.y).toBeGreaterThanOrEqual(0);
    expect(geos.hangingHardwareGeo.boundingBox!.min.y).toBeLessThanOrEqual(
      geos.hangingPlaqueGeo.boundingBox!.max.y,
    );

    // Verify hanging sign width never intersects left/right post corner braces even at minimum half-span
    const hangMinX = geos.hangingPlaqueGeo.boundingBox!.min.x;
    const leftPosAttr = geos.leftPostGeo.getAttribute('position') as THREE.BufferAttribute;
    for (let v = 0; v < leftPosAttr.count; v++) {
      const py = leftPosAttr.getY(v);
      if (py >= hangWorldMinY && py <= hangWorldMaxY) {
        const worldXAtMinSpan = -TRAIL_GATE_MIN_HALF_SPAN + leftPosAttr.getX(v);
        expect(worldXAtMinSpan).toBeLessThan(hangMinX);
      }
    }

    // Swept wavy beam snow crest catches upward sunlight brightly (ny > 0.25 along upper ridge skin; skip +/-X end caps)
    const beamPos = geos.beamCenterGeo.getAttribute('position') as THREE.BufferAttribute;
    const beamNorm = geos.beamCenterGeo.getAttribute('normal') as THREE.BufferAttribute;
    let upperSnowCount = 0;
    for (let v = 0; v < beamPos.count; v++) {
      if (beamPos.getY(v) > TRAIL_GATE_BEAM_Y + 1.12 && Math.abs(beamNorm.getX(v)) < 0.95) {
        expect(beamNorm.getY(v)).toBeGreaterThan(0.25);
        upperSnowCount++;
      }
    }
    expect(upperSnowCount).toBeGreaterThan(140);

    // Tapered timber post vertical side faces (first 24 vertices / 8 triangles) must point strictly outward
    // and continuous S-scrollwork corner braces must sweep inward (+X on left, -X on right)
    for (const [idx, postGeo] of [geos.leftPostGeo, geos.rightPostGeo].entries()) {
      const inwardSign = idx === 0 ? 1 : -1;
      const pos = postGeo.getAttribute('position') as THREE.BufferAttribute;
      const norm = postGeo.getAttribute('normal') as THREE.BufferAttribute;
      for (let v = 0; v < 24; v++) {
        const dot = pos.getX(v) * norm.getX(v) + pos.getZ(v) * norm.getZ(v);
        expect(dot).toBeGreaterThan(0);
      }
      // Top cap vertices (24..29) face upward (+Y); bottom cap (30..35) face downward (-Y)
      for (let v = 24; v < 30; v++) expect(norm.getY(v)).toBeGreaterThan(0.95);
      for (let v = 30; v < 36; v++) expect(norm.getY(v)).toBeLessThan(-0.95);

      let inwardBraceCount = 0;
      let maxInwardReach = 0;
      for (let v = 0; v < pos.count; v++) {
        const py = pos.getY(v);
        if (py >= TRAIL_GATE_BEAM_Y - 3.9 && py <= TRAIL_GATE_BEAM_Y - 0.8) {
          const inward = pos.getX(v) * inwardSign;
          if (inward > 1.2) {
            inwardBraceCount++;
            if (inward > maxInwardReach) maxInwardReach = inward;
          }
        }
      }
      expect(inwardBraceCount).toBeGreaterThan(60);
      expect(maxInwardReach).toBeGreaterThan(2.5);
    }

    for (const g of all) {
      g.dispose();
    }
  });

  it('assigns opposite signage styles to left and right branches per fork with balanced deterministic randomness', () => {
    let leftMountedCount = 0;
    let leftHangingCount = 0;

    for (let i = 1; i <= 100; i++) {
      const seed = i * 7919 + 13;
      const left = resolveForkGateSignStyle(i, seed, 'left');
      const right = resolveForkGateSignStyle(i, seed, 'right');

      expect(left).not.toBe(right);
      expect(new Set([left, right])).toEqual(new Set(['mounted', 'hanging']));
      expect(resolveForkGateSignStyle(i, seed, 'left')).toBe(left);
      expect(resolveForkGateSignStyle(i, seed, 'right')).toBe(right);

      if (left === 'mounted') leftMountedCount++;
      else leftHangingCount++;
    }

    expect(leftMountedCount).toBeGreaterThanOrEqual(30);
    expect(leftHangingCount).toBeGreaterThanOrEqual(30);
  });

  it('swaps stage signage materials and mounted/hanging designs cleanly while scaling width distortion-free', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const gateAssets = createTrailGateAssets(gfx, mats, outlineMat);

    const gate = createTrailGateObject(gfx, gateAssets);
    const beamHolder = gate.group.getObjectByName('TrailGateBeamHolder')!;
    const leftPost = gate.group.getObjectByName('TrailGateLeftPost')!;
    const rightPost = gate.group.getObjectByName('TrailGateRightPost')!;
    const mountedHolder = gate.group.getObjectByName('ForkArchMountedSign')!;
    const hangingHolder = gate.group.getObjectByName('ForkArchHangingSign')!;
    const mountedPlaque = gate.group.getObjectByName('TrailGateMountedPlaque') as THREE.Mesh;
    const hangingPlaque = gate.group.getObjectByName('TrailGateHangingPlaque') as THREE.Mesh;

    expect(mountedHolder.position.y).toBeGreaterThanOrEqual(TRAIL_GATE_BEAM_Y);
    expect(mountedHolder.position.z).toBeGreaterThanOrEqual(1.1);

    // Narrow gate: powder-bowl mounted (scale stays 1.0)
    gate.setBadge('powder-bowl', 8.5, 'mounted');
    expect(mountedHolder.visible).toBe(true);
    expect(hangingHolder.visible).toBe(false);
    expect(gate.group.userData.trailName).toBe('Powder Bowl');
    expect(gate.group.userData.badgeShape).toBe('circle');
    expect(gate.group.userData.signStyle).toBe('mounted');
    expect(mountedPlaque.material).toBe(gateAssets.stageSignMaterials.get('powder-bowl'));
    expect(hangingPlaque.material).toBe(gateAssets.stageSignMaterials.get('powder-bowl'));
    expect((mountedPlaque.material as THREE.MeshBasicMaterial).customProgramCacheKey()).toBe(
      'trail-gate-sign-fog-v1',
    );
    expect(leftPost.position.x).toBeCloseTo(-TRAIL_GATE_MIN_HALF_SPAN, 5);
    expect(rightPost.position.x).toBeCloseTo(TRAIL_GATE_MIN_HALF_SPAN, 5);
    expect(beamHolder.scale.x).toBeCloseTo(TRAIL_GATE_MIN_HALF_SPAN / TRAIL_GATE_DEFAULT_HALF_SPAN, 5);
    expect(leftPost.scale.x).toBe(1);
    expect(rightPost.scale.x).toBe(1);
    expect(mountedHolder.scale.x).toBeCloseTo(computeMountedSignScale(TRAIL_GATE_MIN_HALF_SPAN), 5);
    expect(mountedHolder.scale.y).toBeCloseTo(mountedHolder.scale.x, 5);
    expect(mountedHolder.scale.z).toBe(1);
    expect(hangingHolder.scale.x).toBeCloseTo(computeHangingSignScale(TRAIL_GATE_MIN_HALF_SPAN), 5);
    expect(hangingHolder.scale.y).toBeCloseTo(hangingHolder.scale.x, 5);
    expect(hangingHolder.scale.z).toBe(1);

    // Standard gate: sunny-blue hanging (scales uniformly > 1.3 with gate width)
    gate.setBadge('sunny-blue', 12.8, 'hanging');
    expect(mountedHolder.visible).toBe(false);
    expect(hangingHolder.visible).toBe(true);
    expect(gate.group.userData.trailName).toBe('Sunny Blue');
    expect(gate.group.userData.badgeShape).toBe('square');
    expect(gate.group.userData.signStyle).toBe('hanging');
    expect(mountedPlaque.material).toBe(gateAssets.stageSignMaterials.get('sunny-blue'));
    expect(hangingPlaque.material).toBe(gateAssets.stageSignMaterials.get('sunny-blue'));
    expect(leftPost.position.x).toBeCloseTo(-TRAIL_GATE_DEFAULT_HALF_SPAN, 5);
    expect(rightPost.position.x).toBeCloseTo(TRAIL_GATE_DEFAULT_HALF_SPAN, 5);
    expect(beamHolder.scale.x).toBeCloseTo(1, 5);
    expect(mountedHolder.scale.x).toBeGreaterThan(1.3);
    expect(mountedHolder.scale.y).toBeCloseTo(mountedHolder.scale.x, 5);
    expect(hangingHolder.scale.x).toBeGreaterThan(1.3);
    expect(hangingHolder.scale.y).toBeCloseTo(hangingHolder.scale.x, 5);

    // Wide gate: icy-black mounted
    gate.setBadge('icy-black', 17.0, 'mounted');
    expect(mountedHolder.visible).toBe(true);
    expect(hangingHolder.visible).toBe(false);
    expect(gate.group.userData.trailName).toBe('Icy Black');
    expect(gate.group.userData.badgeShape).toBe('diamond');
    expect(gate.group.userData.signStyle).toBe('mounted');
    expect(mountedPlaque.material).toBe(gateAssets.stageSignMaterials.get('icy-black'));
    expect(leftPost.position.x).toBeCloseTo(-TRAIL_GATE_MAX_HALF_SPAN, 5);
    expect(rightPost.position.x).toBeCloseTo(TRAIL_GATE_MAX_HALF_SPAN, 5);
    expect(beamHolder.scale.x).toBeCloseTo(TRAIL_GATE_MAX_HALF_SPAN / TRAIL_GATE_DEFAULT_HALF_SPAN, 5);
    expect(leftPost.scale.x).toBe(1);
    expect(rightPost.scale.x).toBe(1);
    expect(mountedHolder.scale.x).toBeCloseTo(computeMountedSignScale(TRAIL_GATE_MAX_HALF_SPAN), 5);
    expect(mountedHolder.scale.y).toBeCloseTo(mountedHolder.scale.x, 5);
    expect(mountedHolder.scale.z).toBe(1);
    expect(hangingHolder.scale.x).toBeCloseTo(computeHangingSignScale(TRAIL_GATE_MAX_HALF_SPAN), 5);
    expect(hangingHolder.scale.y).toBeCloseTo(hangingHolder.scale.x, 5);
    expect(hangingHolder.scale.z).toBe(1);

    gfx.disposeObject(gate.group);
    tracker.disposeAll();
    const stats = tracker.getStats();
    expect(stats.activeObjects).toBe(0);
    expect(stats.cachedGeometries).toBe(0);
    expect(stats.cachedMaterials).toBe(0);
    expect(stats.cachedTextures).toBe(0);
  });

  it('mounts pooled Trail Gates with opposite fork signage styles, outlines, context restore support, and 0 GPU leaks inside LandmarkStreamer & ThreeRenderer', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const assets = createProceduralMeshAssets(gfx);

    const landmarkStreamer = new LandmarkStreamer(gfx, mats, assets, {
      outlineMaterial: outlineMat,
    });
    scene.add(landmarkStreamer.rootGroup);

    const reqs: SegmentLandmarkRequirement[] = [
      {
        id: 'fork_arch_1_left',
        kind: 'forkArch',
        segmentId: 1,
        s: 140,
        x: -11,
        worldX: -11,
        worldY: -35,
        worldZ: -140,
        yawRad: 0,
        clearanceRadius: 4.5,
        visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'] },
        badgeStageId: 'powder-bowl',
        forkSide: 'left',
        gateHalfWidth: 11,
      },
      {
        id: 'fork_arch_1_right',
        kind: 'forkArch',
        segmentId: 1,
        s: 140,
        x: 11,
        worldX: 11,
        worldY: -35,
        worldZ: -140,
        yawRad: 0,
        clearanceRadius: 4.5,
        visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'] },
        badgeStageId: 'icy-black',
        forkSide: 'right',
        gateHalfWidth: 13.5,
      },
    ];
    const seg = createMockGateSegment(1, 77, reqs);
    const window: TrailWindowView = createStubTrailWindow({ curr: seg });

    landmarkStreamer.sync(window);
    expect(landmarkStreamer.activeCount).toBe(2);

    const gates: THREE.Object3D[] = [];
    landmarkStreamer.rootGroup.traverse((n) => {
      if (n.name === 'ForkArchLandmark') gates.push(n);
    });
    expect(gates).toHaveLength(2);
    expect(gates.some((g) => g.userData.trailName === 'Powder Bowl')).toBe(true);
    expect(gates.some((g) => g.userData.trailName === 'Icy Black')).toBe(true);
    expect(gates.some((g) => g.userData.badgeShape === 'circle')).toBe(true);
    expect(gates.some((g) => g.userData.badgeShape === 'diamond')).toBe(true);
    expect(gates.some((g) => g.getObjectByName('ForkArchMountedSign')?.visible === true)).toBe(true);
    expect(gates.some((g) => g.getObjectByName('ForkArchHangingSign')?.visible === true)).toBe(true);
    expect(gates[0]!.userData.signStyle).not.toBe(gates[1]!.userData.signStyle);

    expect(() => tracker.markAllForContextRestore()).not.toThrow();
    expect(tracker.checkLeaks(0, true, scene).totalLeaks).toBe(0);

    landmarkStreamer.clearAll();
    tracker.disposeAll();
    expect(tracker.getStats().activeObjects).toBe(0);
    expect(tracker.getStats().cachedGeometries).toBe(0);
    expect(tracker.getStats().cachedMaterials).toBe(0);
    expect(tracker.getStats().cachedTextures).toBe(0);

    // Full headless ThreeRenderer lifecycle verification
    const eventBus = new EventBus<SimEvents>();
    const renderer = new ThreeRenderer(null, eventBus, undefined, { headless: true });
    expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);
    renderer.dispose();
    const rStats = renderer.getStats().graphics;
    expect(rStats.activeObjects).toBe(0);
    expect(rStats.cachedGeometries).toBe(0);
    expect(rStats.cachedMaterials).toBe(0);
    expect(rStats.cachedTextures).toBe(0);
  });

  it('resolves, paints, and caches all 5 Goal Stage sign materials with star/choice badges and zero GPU leaks', () => {
    const goalIds = ['goal:finish', 'goal:next', 'goal:endless', 'goal:replay', 'goal:restart'];
    for (const id of goalIds) {
      const spec = resolveTrailGateSignSpec(id);
      expect(spec.stageId).toBe(id);
      const drawn: string[] = [];
      const ctx = createRecordingCanvas2DContext(drawn);
      expect(() => drawTrailGateSignSheet(ctx, spec)).not.toThrow();
      const compactName = spec.trailName.toUpperCase().replace(/\s+/g, '');
      expect(drawn.join('').split(compactName).length - 1).toBeGreaterThanOrEqual(4);
    }
    expect(resolveTrailGateSignSpec('goal:finish').badgeShape).toBe('star');
    expect(resolveTrailGateSignSpec('goal:endless').badgeShape).toBe('star');

    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const assets = createProceduralMeshAssets(gfx);
    const landmarkStreamer = new LandmarkStreamer(gfx, mats, assets, { outlineMaterial: outlineMat });
    scene.add(landmarkStreamer.rootGroup);

    const goalReqs: SegmentLandmarkRequirement[] = [
      {
        id: 'goal_finish',
        kind: 'forkArch',
        segmentId: 9,
        s: 4,
        x: 0,
        worldX: 0,
        worldY: 0,
        worldZ: -4,
        yawRad: 0,
        clearanceRadius: 5,
        visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'] },
        badgeStageId: 'goal:finish',
        gateHalfWidth: 14,
      },
      {
        id: 'goal_next',
        kind: 'forkArch',
        segmentId: 9,
        s: 125,
        x: 0,
        worldX: 0,
        worldY: -2,
        worldZ: -125,
        yawRad: 0,
        clearanceRadius: 4.5,
        visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'] },
        badgeStageId: 'goal:endless',
        gateHalfWidth: 10.6,
      },
    ];
    const seg = createMockGateSegment(9, 123, goalReqs);
    landmarkStreamer.sync(createStubTrailWindow({ curr: seg }));

    const mountedSigns: THREE.Object3D[] = [];
    landmarkStreamer.rootGroup.traverse((n) => {
      if (n.name === 'ForkArchLandmark') mountedSigns.push(n);
    });
    expect(mountedSigns).toHaveLength(2);
    for (const g of mountedSigns) {
      expect(g.userData.signStyle).toBe('mounted');
    }
    expect(tracker.checkLeaks(0, false, scene).totalLeaks).toBe(0);

    landmarkStreamer.clearAll();
    tracker.disposeAll();
    expect(tracker.getStats().activeObjects).toBe(0);
    expect(tracker.getStats().cachedGeometries).toBe(0);
    expect(tracker.getStats().cachedMaterials).toBe(0);
    expect(tracker.getStats().cachedTextures).toBe(0);
  });

  it('snaps SnowVfx and scene sky/fog immediately on worldGeneration increment with 0 GPU leaks', () => {
    const sim = new SkiSimulation({
      seed: 111,
      gameMode: 'campaign',
      campaignLevel: 1,
    });
    const renderer = new ThreeRenderer(null, sim.eventBus, undefined, { headless: true });
    try {
      renderer.sync(sim.getState(), 1, 0.016);
      const morningBg = (renderer.scene.background as THREE.Color).clone();
      const morningFog = (renderer.scene.fog as THREE.FogExp2).color.clone();

      // Scrub near nightfall and damp several frames into dusk
      sim.setClockElapsedRatio(0.95);
      for (let i = 0; i < 30; i++) {
        renderer.sync(sim.getState(), 1, 0.016);
      }
      const duskBg = (renderer.scene.background as THREE.Color).clone();
      expect(duskBg.r).not.toBeCloseTo(morningBg.r, 2);

      // Replay increments worldGeneration -> single sync snaps back immediately to morning sky/fog
      sim.retryCurrentLevel();
      renderer.sync(sim.getState(), 1, 0.016);
      const resetBg = renderer.scene.background as THREE.Color;
      const resetFog = (renderer.scene.fog as THREE.FogExp2).color;
      expect(resetBg.r).toBeCloseTo(morningBg.r, 3);
      expect(resetBg.g).toBeCloseTo(morningBg.g, 3);
      expect(resetBg.b).toBeCloseTo(morningBg.b, 3);
      expect(resetFog.r).toBeCloseTo(morningFog.r, 3);
      expect(resetFog.b).toBeCloseTo(morningFog.b, 3);
      expect(renderer.runLeakCheck(0, false).totalLeaks).toBe(0);
    } finally {
      renderer.dispose();
      sim.dispose();
    }
  });

  it('sweeps ThreeRenderer sky and fog smoothly from twilight back to morning across seamless Center Goal Gate traversal with 0 GPU leaks', () => {
    const sim = new SkiSimulation({
      seed: 222,
      gameMode: 'campaign',
      campaignLevel: 1,
    });
    const renderer = new ThreeRenderer(null, sim.eventBus, undefined, { headless: true });
    try {
      const st = sim.getState();
      expect(sim.jumpToGoalStageForQA()).toBe(true);
      expect(st.trailWindow.nextLeft).not.toBeNull();
      expect(st.trailWindow.nextCenter).not.toBeNull();
      expect(st.trailWindow.nextRight).not.toBeNull();

      // Scrub to twilight on Goal Stage and let SnowVfx sky/fog settle
      sim.setClockElapsedRatio(0.85);
      for (let i = 0; i < 45; i++) {
        renderer.sync(st, 1, 1 / 60);
      }
      const twilightBg = (renderer.scene.background as THREE.Color).clone();
      const genBefore = st.worldGeneration;

      // Ski seamlessly through Center gate -> no worldGeneration cut, twilight starts sweeping to dawn
      for (let i = 0; i < 900 && st.campaign.levelNumber === 1; i++) {
        const pushNow = Boolean(st.pushOff?.ready);
        const steer = pushNow
          ? 0
          : Math.max(-0.35, Math.min(0.35, -st.surfaceSample.x * 0.08));
        sim.savePreviousPoses();
        sim.step(1 / 60, {
          steer,
          pointerSteerDelta: 0,
          brake: false,
          pushOff: pushNow,
          pushOffDir: 0,
          pushOffPower: 0.5,
        });
        renderer.sync(st, 1, 1 / 60);
      }
      expect(st.campaign.levelNumber).toBe(2);
      expect(st.worldGeneration).toBe(genBefore);

      // Step 3s down Level 2 entry track while twilight smoothly fast-forwards back into bright morning
      const neutral = createMutablePlayerIntent();
      for (let i = 0; i < 180; i++) {
        sim.savePreviousPoses();
        sim.step(1 / 60, neutral);
        renderer.sync(st, 1, 1 / 60);
      }

      const morningBg = renderer.scene.background as THREE.Color;
      const morningFog = (renderer.scene.fog as THREE.FogExp2).color;
      expect(st.worldGeneration).toBe(genBefore);
      expect(st.sunsetProgress).toBeLessThan(0.05);
      expect(morningBg.b).toBeGreaterThan(twilightBg.b + 0.12);
      expect(morningFog.g).toBeGreaterThan(0.7);
      expect(renderer.runLeakCheck(0, false).totalLeaks).toBe(0);
    } finally {
      renderer.dispose();
      sim.dispose();
    }
  });

  it('lazily resolves, caches, and mounts Chapter 1..12 signs with zero GPU leaks', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const assets = createProceduralMeshAssets(gfx);
    const gateAssets = createTrailGateAssets(gfx, mats, outlineMat);

    // Chapter materials are created lazily, not eagerly pre-baked at startup
    for (let lvl = 1; lvl <= CAMPAIGN_LEVEL_COUNT; lvl++) {
      const signId = getChapterSignId(lvl);
      expect(gateAssets.stageSignMaterials.has(signId)).toBe(false);
      const spec = resolveTrailGateSignSpec(signId);
      expect(spec.stageId).toBe(signId);
      expect(spec.trailName).toBe(`Chapter ${lvl}`);
      expect(spec.badgeShape).toBe('circle');
      const drawn: string[] = [];
      const ctx = createRecordingCanvas2DContext(drawn);
      expect(() => drawTrailGateSignSheet(ctx, spec)).not.toThrow();
      const compactName = spec.trailName.toUpperCase().replace(/\s+/g, '');
      expect(drawn.join('').split(compactName).length - 1).toBeGreaterThanOrEqual(4);
      const firstMat = gateAssets.getOrCreateSignMaterial(spec);
      const secondMat = gateAssets.getOrCreateSignMaterial(spec);
      expect(secondMat).toBe(firstMat);
      expect(gateAssets.stageSignMaterials.get(signId)).toBe(firstMat);
    }

    const landmarkStreamer = new LandmarkStreamer(gfx, mats, assets, { outlineMaterial: outlineMat });
    scene.add(landmarkStreamer.rootGroup);
    const ch7Seg = createMockGateSegment(15, 707, [
      {
        id: 'chapter_gate_15',
        kind: 'forkArch',
        segmentId: 15,
        s: 28,
        x: 0,
        worldX: 0,
        worldY: -3,
        worldZ: -28,
        yawRad: 0,
        clearanceRadius: 5,
        visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'] },
        badgeStageId: getChapterSignId(7),
        gateHalfWidth: 14,
      },
    ]);
    landmarkStreamer.sync(createStubTrailWindow({ curr: ch7Seg }));
    const mountedGates: THREE.Object3D[] = [];
    landmarkStreamer.rootGroup.traverse((n) => {
      if (n.name === 'ForkArchLandmark') mountedGates.push(n);
    });
    expect(mountedGates).toHaveLength(1);
    expect(mountedGates[0]!.userData.trailName).toBe('Chapter 7');
    expect(mountedGates[0]!.userData.signStyle).toBe('mounted');
    expect(tracker.checkLeaks(0, false, scene).totalLeaks).toBe(0);

    landmarkStreamer.clearAll();
    tracker.disposeAll();
    expect(tracker.getStats().activeObjects).toBe(0);
    expect(tracker.getStats().cachedGeometries).toBe(0);
    expect(tracker.getStats().cachedMaterials).toBe(0);
    expect(tracker.getStats().cachedTextures).toBe(0);
  });

  it('reconciles Goal Stage lookaheadLandmarks seamlessly into promoted exit chapter gates with 0 GPU leaks', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const assets = createProceduralMeshAssets(gfx);
    const landmarkStreamer = new LandmarkStreamer(gfx, mats, assets, { outlineMaterial: outlineMat });
    scene.add(landmarkStreamer.rootGroup);

    const finishLm: SegmentLandmarkRequirement = {
      id: 'goal_finish_20',
      kind: 'forkArch',
      segmentId: 20,
      s: 4,
      x: 0,
      worldX: 0,
      worldY: 0,
      worldZ: -4,
      yawRad: 0,
      clearanceRadius: 5,
      visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'] },
      badgeStageId: 'goal:finish',
      gateHalfWidth: 14,
    };
    const exitLms: SegmentLandmarkRequirement[] = [
      {
        id: 'chapter_gate_21',
        kind: 'forkArch',
        segmentId: 21,
        s: 0,
        x: 0,
        worldX: -18.5,
        worldY: -2,
        worldZ: -125,
        yawRad: 0,
        clearanceRadius: 4.5,
        visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'] },
        badgeStageId: 'goal:replay',
        gateHalfWidth: 9.0,
      },
      {
        id: 'chapter_gate_22',
        kind: 'forkArch',
        segmentId: 22,
        s: 0,
        x: 0,
        worldX: 0,
        worldY: -2,
        worldZ: -125,
        yawRad: 0,
        clearanceRadius: 4.5,
        visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'] },
        badgeStageId: 'goal:next',
        gateHalfWidth: 9.0,
      },
      {
        id: 'chapter_gate_23',
        kind: 'forkArch',
        segmentId: 23,
        s: 0,
        x: 0,
        worldX: 18.5,
        worldY: -2,
        worldZ: -125,
        yawRad: 0,
        clearanceRadius: 4.5,
        visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'] },
        badgeStageId: 'goal:restart',
        gateHalfWidth: 9.0,
      },
    ];

    // Before promotion: Goal Stage is nextLeft, choice gates arrive via lookaheadLandmarks
    const preGoalWin: TrailWindowView = {
      ...createStubTrailWindow({
        curr: createMockGateSegment(19, 10, []),
        nextLeft: createMockGateSegment(20, 20, [finishLm]),
      }),
      lookaheadLandmarks: exitLms,
    };
    landmarkStreamer.sync(preGoalWin);
    const preObjs = new Map<string, THREE.Object3D>();
    landmarkStreamer.rootGroup.traverse((n) => {
      if (n.name === 'ForkArchLandmark') preObjs.set(String(n.userData.stageId), n);
    });
    expect(landmarkStreamer.activeCount).toBe(4);
    expect(preObjs.size).toBe(4);
    for (const obj of preObjs.values()) {
      expect(obj.userData.signStyle).toBe('mounted');
    }

    // After promotion: Goal Stage is curr, exact same choice gate IDs belong to nextLeft/nextCenter/nextRight
    const promotedWin: TrailWindowView = {
      ...createStubTrailWindow({
        curr: createMockGateSegment(20, 20, [finishLm]),
        nextLeft: createMockGateSegment(21, 21, [exitLms[0]!]),
        nextCenter: createMockGateSegment(22, 22, [exitLms[1]!]),
        nextRight: createMockGateSegment(23, 23, [exitLms[2]!]),
      }),
      lookaheadLandmarks: [],
    };
    landmarkStreamer.sync(promotedWin);
    expect(landmarkStreamer.activeCount).toBe(4);
    landmarkStreamer.rootGroup.traverse((n) => {
      if (n.name === 'ForkArchLandmark') {
        expect(preObjs.get(String(n.userData.stageId))).toBe(n);
      }
    });
    expect(tracker.checkLeaks(0, false, scene).totalLeaks).toBe(0);

    landmarkStreamer.clearAll();
    tracker.disposeAll();
    expect(tracker.getStats().activeObjects).toBe(0);
    expect(tracker.getStats().cachedGeometries).toBe(0);
    expect(tracker.getStats().cachedMaterials).toBe(0);
    expect(tracker.getStats().cachedTextures).toBe(0);
  });

  it('coalesces WebFont Outfit gate sign repaints to 1 canvas per animation frame and skips disposed signs', async () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mats = createSharedToonMaterials(gfx);

    let resolveFonts!: () => void;
    const fontPromise = new Promise<void>((res) => {
      resolveFonts = res;
    });
    const rafQueue: Array<() => void> = [];
    const origDoc = (globalThis as { document?: unknown }).document;
    const origRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;

    try {
      (globalThis as { document: unknown }).document = {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => createRecordingCanvas2DContext([]),
        }),
        fonts: {
          check: () => false,
          load: () => fontPromise,
          ready: fontPromise,
        },
      };
      (globalThis as { requestAnimationFrame: unknown }).requestAnimationFrame = (
        cb: () => void,
      ) => {
        rafQueue.push(cb);
        return rafQueue.length;
      };

      const gateAssets = createTrailGateAssets(gfx, mats);
      // Only default sign exists at boot (0 eager stage signs)
      expect(gateAssets.stageSignMaterials.size).toBe(0);

      // Lazily create two stage signs before font resolves
      const matA = gateAssets.getOrCreateSignMaterial(resolveTrailGateSignSpec('powder-bowl'));
      const matB = gateAssets.getOrCreateSignMaterial(resolveTrailGateSignSpec('icy-black'));
      const texDef = gateAssets.defaultSignMaterial.map!;
      const texA = matA.map!;
      const texB = matB.map!;
      const vDef0 = texDef.version;
      const vA0 = texA.version;
      const vB0 = texB.version;

      // Resolve WebFont -> schedules 1-per-rAF repaint (nothing repainted synchronously in microtask!)
      resolveFonts();
      await Promise.resolve();
      await Promise.resolve();
      expect(rafQueue).toHaveLength(1);
      expect(texDef.version).toBe(vDef0);
      expect(texA.version).toBe(vA0);
      expect(texB.version).toBe(vB0);

      // Frame 1 repaints ONLY default sign
      rafQueue.shift()!();
      expect(texDef.version).toBe(vDef0 + 1);
      expect(texA.version).toBe(vA0);
      expect(texB.version).toBe(vB0);
      expect(rafQueue).toHaveLength(1);

      // Dispose texA before frame 2 -> frame 2 skips disposed texA and repaints texB
      texA.dispose();
      rafQueue.shift()!();
      expect(texA.version).toBe(vA0);
      expect(texB.version).toBe(vB0 + 1);
      expect(rafQueue).toHaveLength(0);
    } finally {
      tracker.disposeAll();
      if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = origDoc;
      if (origRaf === undefined) {
        delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
      } else {
        (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = origRaf;
      }
    }
  });

  it('ignores vacuous document.fonts.check() true and repaints 1-per-rAF on late Outfit loadingdone', async () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mats = createSharedToonMaterials(gfx);

    const faces: Array<{ family: string; status: string; weight?: string }> = [];
    const listeners = new Map<string, Set<() => void>>();
    const rafQueue: Array<() => void> = [];
    const origDoc = (globalThis as { document?: unknown }).document;
    const origRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;

    const mockFonts = {
      // W3C Font Loading spec: check() vacuously returns true when no @font-face for Outfit is registered yet!
      check: () => true,
      load: () => Promise.resolve([]),
      ready: Promise.resolve(),
      addEventListener: (event: string, fn: () => void) => {
        let set = listeners.get(event);
        if (!set) {
          set = new Set();
          listeners.set(event, set);
        }
        set.add(fn);
      },
      removeEventListener: (event: string, fn: () => void) => {
        listeners.get(event)?.delete(fn);
      },
      [Symbol.iterator]: function* () {
        yield* faces;
      },
    };

    try {
      (globalThis as { document: unknown }).document = {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => createRecordingCanvas2DContext([]),
        }),
        fonts: mockFonts,
      };
      (globalThis as { requestAnimationFrame: unknown }).requestAnimationFrame = (
        cb: () => void,
      ) => {
        rafQueue.push(cb);
        return rafQueue.length;
      };

      const gateAssets = createTrailGateAssets(gfx, mats);
      const matA = gateAssets.getOrCreateSignMaterial(resolveTrailGateSignSpec('powder-bowl'));
      const texDef = gateAssets.defaultSignMaterial.map!;
      const texA = matA.map!;
      const vDef0 = texDef.version;
      const vA0 = texA.version;

      // Initial load/ready resolves while stylesheet is still unloaded -> must attach loadingdone, NOT repaint yet
      await Promise.resolve();
      await Promise.resolve();
      expect(rafQueue).toHaveLength(0);
      expect(listeners.get('loadingdone')?.size).toBe(1);

      // Unrelated font loadingdone (Fraunces) must keep listener attached and not repaint
      faces.push({ family: 'Fraunces', status: 'loaded', weight: '800' });
      for (const fn of [...(listeners.get('loadingdone') ?? [])]) fn();
      expect(rafQueue).toHaveLength(0);
      expect(listeners.get('loadingdone')?.size).toBe(1);

      // Late stylesheet registers & loads Outfit 500..800 -> detaches self and drains 1 canvas per rAF
      faces.push({ family: '"Outfit"', status: 'loaded', weight: '500 800' });
      for (const fn of [...(listeners.get('loadingdone') ?? [])]) fn();
      expect(listeners.get('loadingdone')?.size).toBe(0);
      expect(rafQueue).toHaveLength(1);

      rafQueue.shift()!();
      expect(texDef.version).toBe(vDef0 + 1);
      expect(texA.version).toBe(vA0);
      expect(rafQueue).toHaveLength(1);

      rafQueue.shift()!();
      expect(texA.version).toBe(vA0 + 1);
      expect(rafQueue).toHaveLength(0);

      // Verify disposing assets before Outfit ever arrives detaches the loadingdone listener cleanly
      faces.length = 0;
      const tracker2 = new GraphicsTracker();
      const gfx2 = new GraphicsUtils(tracker2);
      createTrailGateAssets(gfx2, mats);
      await Promise.resolve();
      await Promise.resolve();
      expect(listeners.get('loadingdone')?.size).toBe(1);
      tracker2.disposeAll();
      expect(listeners.get('loadingdone')?.size).toBe(0);
    } finally {
      tracker.disposeAll();
      if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = origDoc;
      if (origRaf === undefined) {
        delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
      } else {
        (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = origRaf;
      }
    }
  });

  it('paints the high-value present reward badge exclusively on harder fork gates with zero extra text and 0 GPU leaks', () => {
    const vectorPathOps = new Set(['moveTo', 'lineTo', 'arc', 'ellipse', 'quadraticCurveTo', 'bezierCurveTo']);
    const countBandVectorOps = (ops: readonly RecordedCanvasOp[], yMin: number, yMax: number): number =>
      ops.filter((entry) => vectorPathOps.has(entry.op) && entry.y !== null && entry.y >= yMin && entry.y <= yMax).length;

    const mountedTile = TRAIL_GATE_SIGN_TILES.mountedFace;
    const hangingTile = TRAIL_GATE_SIGN_TILES.hangingFace;
    const forbiddenDetailTokens = ['BIG AIR', '2× GIFTS', 'BREATHER', 'EXPRESS', 'SPD', 'CRV', 'AIR'];

    const baselineTexts: string[] = [];
    const baselineOps: RecordedCanvasOp[] = [];
    const baselineSpec = resolveTrailGateSignSpec('icy-black');
    expect(baselineSpec.showPresentRewardBadge).toBeUndefined();
    drawTrailGateSignSheet(createRecordingCanvas2DContext(baselineTexts, baselineOps), baselineSpec);
    const baselineJoined = baselineTexts.join(' ');
    for (const token of forbiddenDetailTokens) {
      expect(baselineJoined).not.toContain(token);
    }
    const baseBeginPathCount = baselineOps.filter((o) => o.op === 'beginPath').length;
    const baseMountedVecOps = countBandVectorOps(
      baselineOps,
      mountedTile.py + mountedTile.ph * 0.62,
      mountedTile.py + mountedTile.ph,
    );
    const baseHangingVecOps = countBandVectorOps(
      baselineOps,
      hangingTile.py + hangingTile.ph * 0.52,
      hangingTile.py + hangingTile.ph,
    );

    // Normal stages accept showPresentRewardBadge; Goal and Chapter signs always suppress it
    expect(resolveTrailGateSignSpec('powder-bowl', true).showPresentRewardBadge).toBe(true);
    expect(resolveTrailGateSignSpec('icy-black', true).showPresentRewardBadge).toBe(true);
    expect(resolveTrailGateSignSpec('goal:finish', true).showPresentRewardBadge).toBeFalsy();
    expect(resolveTrailGateSignSpec('goal:next', true).showPresentRewardBadge).toBeFalsy();
    expect(resolveTrailGateSignSpec(getChapterSignId(1), true).showPresentRewardBadge).toBeFalsy();

    // Reward sheet paints zero extra text and rich present iconography on BOTH mounted and hanging faces
    const rewardTexts: string[] = [];
    const rewardOps: RecordedCanvasOp[] = [];
    const rewardSpec = resolveTrailGateSignSpec('icy-black', true);
    expect(rewardSpec.showPresentRewardBadge).toBe(true);
    expect(() =>
      drawTrailGateSignSheet(createRecordingCanvas2DContext(rewardTexts, rewardOps), rewardSpec),
    ).not.toThrow();

    expect(rewardTexts).toEqual(baselineTexts);
    const rewardJoined = rewardTexts.join(' ');
    for (const token of forbiddenDetailTokens) {
      expect(rewardJoined).not.toContain(token);
    }

    const rewardBeginPathCount = rewardOps.filter((o) => o.op === 'beginPath').length;
    expect(rewardBeginPathCount).toBeGreaterThan(baseBeginPathCount + 20);

    const mountedSubVecOps = countBandVectorOps(
      rewardOps,
      mountedTile.py + mountedTile.ph * 0.62,
      mountedTile.py + mountedTile.ph,
    );
    const hangingSubVecOps = countBandVectorOps(
      rewardOps,
      hangingTile.py + hangingTile.ph * 0.52,
      hangingTile.py + hangingTile.ph,
    );
    expect(mountedSubVecOps).toBeGreaterThan(baseMountedVecOps + 30);
    expect(hangingSubVecOps).toBeGreaterThan(baseHangingVecOps + 30);

    // Verify lazy cache keying, userData flag, LandmarkStreamer gating/reconciliation, and 0 GPU leaks
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mats = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const assets = createProceduralMeshAssets(gfx);
    const gateAssets = createTrailGateAssets(gfx, mats);
    const scene = new THREE.Scene();
    const streamer = new LandmarkStreamer(gfx, mats, assets, { outlineMaterial: outlineMat });
    scene.add(streamer.rootGroup);

    try {
      const matBase = gateAssets.getOrCreateSignMaterial(resolveTrailGateSignSpec('icy-black'));
      const matReward = gateAssets.getOrCreateSignMaterial(resolveTrailGateSignSpec('icy-black', true));
      expect(matReward).not.toBe(matBase);
      expect(gateAssets.getOrCreateSignMaterial(resolveTrailGateSignSpec('icy-black', true))).toBe(
        matReward,
      );
      expect(gateAssets.stageSignMaterials.has('icy-black::present_reward')).toBe(true);

      const gateObj = createTrailGateObject(gfx, gateAssets, 'icy-black', 'mounted');
      gateObj.setBadge('icy-black', 12, 'hanging', true);
      expect(gateObj.group.userData.showPresentRewardBadge).toBe(true);
      expect('forkContractKind' in gateObj.group.userData).toBe(false);
      expect('forkContractLabel' in gateObj.group.userData).toBe(false);
      gateObj.setBadge('icy-black', 12, 'mounted', false);
      expect(gateObj.group.userData.showPresentRewardBadge).toBe(false);
      gfx.disposeObject(gateObj.group);

      const pairedForkSeg = createMockGateSegment(41, 101, [
        {
          id: 'fork_reward_gate_L',
          kind: 'forkArch',
          segmentId: 41,
          s: 128,
          x: -7,
          worldX: -7,
          worldY: -30,
          worldZ: -128,
          yawRad: 0,
          clearanceRadius: 4.5,
          visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'] },
          badgeStageId: 'powder-bowl',
          forkSide: 'left',
          gateHalfWidth: 12,
          forkDifficultyRole: 'easier',
        },
        {
          id: 'fork_reward_gate_R',
          kind: 'forkArch',
          segmentId: 41,
          s: 128,
          x: 7,
          worldX: 7,
          worldY: -30,
          worldZ: -128,
          yawRad: 0,
          clearanceRadius: 4.5,
          visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'] },
          badgeStageId: 'icy-black',
          forkSide: 'right',
          gateHalfWidth: 12,
          forkDifficultyRole: 'harder',
        },
        {
          id: 'fork_reward_gate_neutral',
          kind: 'forkArch',
          segmentId: 41,
          s: 128,
          x: 20,
          worldX: 20,
          worldY: -30,
          worldZ: -128,
          yawRad: 0,
          clearanceRadius: 4.5,
          visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'] },
          badgeStageId: 'sunny-blue',
          forkSide: 'center',
          gateHalfWidth: 12,
          forkDifficultyRole: 'neutral',
        },
        {
          id: 'fork_reward_gate_goal',
          kind: 'forkArch',
          segmentId: 41,
          s: 128,
          x: 34,
          worldX: 34,
          worldY: -30,
          worldZ: -128,
          yawRad: 0,
          clearanceRadius: 4.5,
          visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'] },
          badgeStageId: 'goal:finish',
          gateHalfWidth: 14,
          forkDifficultyRole: 'harder',
        },
      ]);
      streamer.sync(createStubTrailWindow({ curr: pairedForkSeg }));
      expect(streamer.activeCount).toBe(4);

      const getGateFlags = (): Map<string, boolean> => {
        const flags = new Map<string, boolean>();
        streamer.rootGroup.traverse((n) => {
          if (n.name === 'ForkArchLandmark') {
            flags.set(String(n.userData.stageId), Boolean(n.userData.showPresentRewardBadge));
          }
        });
        return flags;
      };
      expect(getGateFlags().get('powder-bowl')).toBe(false);
      expect(getGateFlags().get('icy-black')).toBe(true);
      expect(getGateFlags().get('sunny-blue')).toBe(false);
      expect(getGateFlags().get('goal:finish')).toBe(false);

      // Flipping the same landmark IDs between easier <-> harder updates badges cleanly
      const flippedSeg = createMockGateSegment(41, 101, [
        {
          id: 'fork_reward_gate_L',
          kind: 'forkArch',
          segmentId: 41,
          s: 128,
          x: -7,
          worldX: -7,
          worldY: -30,
          worldZ: -128,
          yawRad: 0,
          clearanceRadius: 4.5,
          visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'] },
          badgeStageId: 'powder-bowl',
          forkSide: 'left',
          gateHalfWidth: 12,
          forkDifficultyRole: 'harder',
        },
        {
          id: 'fork_reward_gate_R',
          kind: 'forkArch',
          segmentId: 41,
          s: 128,
          x: 7,
          worldX: 7,
          worldY: -30,
          worldZ: -128,
          yawRad: 0,
          clearanceRadius: 4.5,
          visual: { kind: 'procedural', preset: 'arch', palette: ['#78350f'] },
          badgeStageId: 'icy-black',
          forkSide: 'right',
          gateHalfWidth: 12,
          forkDifficultyRole: 'easier',
        },
      ]);
      streamer.sync(createStubTrailWindow({ curr: flippedSeg }));
      expect(streamer.activeCount).toBe(2);
      expect(getGateFlags().get('powder-bowl')).toBe(true);
      expect(getGateFlags().get('icy-black')).toBe(false);

      // Flip back to easier/harder again
      streamer.sync(createStubTrailWindow({ curr: pairedForkSeg }));
      expect(getGateFlags().get('powder-bowl')).toBe(false);
      expect(getGateFlags().get('icy-black')).toBe(true);

      expect(tracker.checkLeaks(20, true, scene).totalLeaks).toBe(0);
    } finally {
      streamer.clearAll();
      tracker.disposeAll();
    }
  });

  it('syncs ThreeRenderer headlessly across campaign and endless modes with 0 GPU leaks', () => {
    const cases: ReadonlyArray<{
      readonly gameMode: 'campaign' | 'endless';
      readonly campaignLevel?: number;
      readonly progressiveDifficulty: boolean;
    }> = [
      { gameMode: 'campaign', campaignLevel: 6, progressiveDifficulty: false },
      { gameMode: 'endless', progressiveDifficulty: true },
    ];
    for (const cfg of cases) {
      const sim = new SkiSimulation({
        seed: 2026,
        skierId: 'skier_fox',
        gameMode: cfg.gameMode,
        campaignLevel: cfg.campaignLevel,
        progressiveDifficulty: cfg.progressiveDifficulty,
      });
      const eventBus = new EventBus<SimEvents>();
      const renderer = new ThreeRenderer(null, eventBus, undefined, { headless: true });
      try {
        const intent = createMutablePlayerIntent();
        intent.pushOff = true;
        intent.pushOffPower = 0.85;
        sim.step(1 / 60, intent);
        intent.pushOff = false;
        for (let t = 0; t < 30; t++) {
          sim.savePreviousPoses();
          sim.step(1 / 60, intent);
          if (t % 10 === 0) {
            renderer.sync(sim.getState(), 1.0, 1 / 60);
          }
        }
        expect(renderer.runLeakCheck(20, true).totalLeaks).toBe(0);
      } finally {
        renderer.dispose();
        sim.dispose();
      }
    }
  });
});
