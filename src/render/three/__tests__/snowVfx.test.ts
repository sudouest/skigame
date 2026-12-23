import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { decodeRgbaPng } from '../../../../scripts/importSpriteStrip';
import type { ReadonlySimState } from '../../../sim/contracts';
import {
  createStubSimState,
  createStubTerrainField,
  type StubSimStateOverrides,
} from '../../../test/simTestFixtures';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import {
  MAX_SNOW_PARTICLES,
  MAX_SPINDRIFT_PARTICLES,
  resolveSnowStyleId,
  SNOW_ATLAS_CELL_PAD_PX,
  SNOW_ATLAS_COLS,
  SNOW_ATLAS_HEIGHT,
  SNOW_ATLAS_ROWS,
  SNOW_ATLAS_WIDTH,
  SNOW_SPRITE_UV_RECTS,
  SnowVfx,
} from '../snowVfx';
import { createSharedToonMaterials } from '../toonMaterials';

function createSnowTestHarness(): {
  tracker: GraphicsTracker;
  gfx: GraphicsUtils;
  scene: THREE.Scene;
  dirLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  snowVfx: SnowVfx;
  camera: THREE.PerspectiveCamera;
  cleanup: () => void;
} {
  const tracker = new GraphicsTracker();
  const gfx = new GraphicsUtils(tracker);
  const shared = createSharedToonMaterials(gfx);
  const scene = new THREE.Scene();
  const dirLight = new THREE.DirectionalLight('#fff6d6', 1.15);
  const hemiLight = new THREE.HemisphereLight('#b0e1f8', '#72a3d4', 0.85);
  const snowVfx = new SnowVfx(gfx, scene, dirLight, hemiLight, shared.sharedUniforms);
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.25, 750);
  camera.position.set(0, 6, 0);
  camera.lookAt(0, 4, -20);
  camera.updateMatrixWorld();

  return {
    tracker,
    gfx,
    scene,
    dirLight,
    hemiLight,
    snowVfx,
    camera,
    cleanup: () => {
      snowVfx.dispose();
      tracker.disposeAll();
    },
  };
}

function makeWeatherState(overrides?: StubSimStateOverrides): ReadonlySimState {
  return createStubSimState({
    activeStageId: 'sunny-blue',
    activeWeather: {
      profileId: 'weather_sunny',
      blizzardEnabled: false,
      blizzardIntensity: 0,
      snowParticleCount: 24,
      windLateral: 1.5,
      fogDistanceM: 210,
      blizzardDim: 0,
      ...overrides?.activeWeather,
    },
    ...overrides,
  });
}

function extractColumnLengths(mat: THREE.Matrix4): { sx: number; sy: number; sz: number } {
  const e = mat.elements;
  return {
    sx: Math.hypot(e[0]!, e[1]!, e[2]!),
    sy: Math.hypot(e[4]!, e[5]!, e[6]!),
    sz: Math.hypot(e[8]!, e[9]!, e[10]!),
  };
}

function approxEq(a: number, b: number, eps = 1e-4): boolean {
  return Math.abs(a - b) <= eps;
}

describe('SnowVfx world-space storybook weather spike', () => {
  it('validates snowSprites.png (512x512 RGBA8, 4 non-empty folk cells, 4px cell padding, transparent 1px border, paper-cut snowflake holes)', async () => {
    const pngPath = path.resolve(__dirname, '..', 'assets', 'snowSprites.png');
    const decoded = await decodeRgbaPng(fs.readFileSync(pngPath));
    expect(decoded.width).toBe(SNOW_ATLAS_WIDTH);
    expect(decoded.height).toBe(SNOW_ATLAS_HEIGHT);

    // Outer 1px border of the entire atlas must be completely transparent
    for (let x = 0; x < decoded.width; x++) {
      expect(decoded.rgba[x * 4 + 3]).toBe(0);
      expect(decoded.rgba[((decoded.height - 1) * decoded.width + x) * 4 + 3]).toBe(0);
    }
    for (let y = 0; y < decoded.height; y++) {
      expect(decoded.rgba[y * decoded.width * 4 + 3]).toBe(0);
      expect(decoded.rgba[(y * decoded.width + decoded.width - 1) * 4 + 3]).toBe(0);
    }

    const cellW = SNOW_ATLAS_WIDTH / SNOW_ATLAS_COLS;
    const cellH = SNOW_ATLAS_HEIGHT / SNOW_ATLAS_ROWS;
    const pad = SNOW_ATLAS_CELL_PAD_PX;

    for (let r = 0; r < SNOW_ATLAS_ROWS; r++) {
      for (let c = 0; c < SNOW_ATLAS_COLS; c++) {
        let fgCount = 0;
        let translucentCount = 0;
        for (let y = 0; y < cellH; y++) {
          for (let x = 0; x < cellW; x++) {
            const a = decoded.rgba[((r * cellH + y) * decoded.width + (c * cellW + x)) * 4 + 3]!;
            if (x < pad || x >= cellW - pad || y < pad || y >= cellH - pad) {
              expect(a).toBe(0);
            }
            if (a >= 16) fgCount++;
            if (a >= 16 && a < 240) translucentCount++;
          }
        }
        expect(fgCount).toBeGreaterThan(5000);
        expect(translucentCount).toBeGreaterThan(300);
      }
    }

    // Verify snowflake cell (0, 0) has clean transparent enclosed paper-cut gaps near its core
    let innerTransparent = 0;
    for (let y = 80; y < 176; y++) {
      for (let x = 80; x < 176; x++) {
        if (decoded.rgba[(y * decoded.width + x) * 4 + 3] === 0) {
          innerTransparent++;
        }
      }
    }
    expect(innerTransparent).toBeGreaterThan(1500);

    // Verify all 4 UV sub-rects are strictly in-bounds and pairwise disjoint
    const rects = Object.values(SNOW_SPRITE_UV_RECTS);
    expect(rects).toHaveLength(4);
    for (let i = 0; i < rects.length; i++) {
      const a = rects[i]!;
      expect(a.uOffset).toBeGreaterThan(0);
      expect(a.vOffset).toBeGreaterThan(0);
      expect(a.uOffset + a.uScale).toBeLessThan(1);
      expect(a.vOffset + a.vScale).toBeLessThan(1);
      for (let j = i + 1; j < rects.length; j++) {
        const b = rects[j]!;
        const disjoint =
          a.uOffset + a.uScale <= b.uOffset ||
          b.uOffset + b.uScale <= a.uOffset ||
          a.vOffset + a.vScale <= b.vOffset ||
          b.vOffset + b.vScale <= a.vOffset;
        expect(disjoint).toBe(true);
      }
    }
  });

  it('persists world-space particle coordinates when the camera moves and fades alpha at box edges, lens near plane, and far distance', () => {
    const h = createSnowTestHarness();
    try {
      const calmZeroWind = makeWeatherState({
        activeStageId: 'granite-gorge',
        activeWeather: {
          profileId: 'weather_crisp_mountain',
          snowParticleCount: 120,
          windLateral: 0,
          fogDistanceM: 140,
          blizzardDim: 0.12,
        },
      });

      h.snowVfx.sync(calmZeroWind, h.camera, 1 / 60);
      const count = h.snowVfx.instancedMesh.count;
      expect(count).toBeGreaterThan(100);

      // Capture interior particles well away from the toroidal wrap seam
      const mat = new THREE.Matrix4();
      const before = new Map<number, { x: number; y: number; z: number }>();
      for (let i = 0; i < count; i++) {
        h.snowVfx.instancedMesh.getMatrixAt(i, mat);
        const x = mat.elements[12]!;
        const y = mat.elements[13]!;
        const z = mat.elements[14]!;
        if (Math.abs(x) < 10 && Math.abs(y - 5.5) < 4 && z > -20 && z < -4) {
          before.set(i, { x, y, z });
        }
      }
      expect(before.size).toBeGreaterThan(10);

      // Move camera 3.5 m forward along -Z with tiny dt: world-space particles must stay anchored in world space (NOT shift by -3.5m!)
      h.camera.position.set(0, 6, -3.5);
      h.camera.lookAt(0, 4, -23.5);
      h.camera.updateMatrixWorld();
      h.snowVfx.sync(calmZeroWind, h.camera, 0.004);

      let worldAnchoredMatches = 0;
      for (const [idx, prev] of before) {
        h.snowVfx.instancedMesh.getMatrixAt(idx, mat);
        const dz = Math.abs(mat.elements[14]! - prev.z);
        const dx = Math.abs(mat.elements[12]! - prev.x);
        // Tiny flutter/drift over 4ms is < 0.05m; camera-relative movement would have jumped 3.5m!
        expect(dz).toBeLessThan(0.25);
        expect(dx).toBeLessThan(0.25);
        worldAnchoredMatches++;
      }
      expect(worldAnchoredMatches).toBe(before.size);

      // Verify aParticleAlpha fade behavior across distance/box bounds
      const alphaAttr = h.snowVfx.instancedMesh.geometry.getAttribute(
        'aParticleAlpha',
      ) as THREE.InstancedBufferAttribute;
      expect(alphaAttr).toBeDefined();

      const uvAttr = h.snowVfx.instancedMesh.geometry.getAttribute(
        'aUvRect',
      ) as THREE.InstancedBufferAttribute;
      let sawFullMidAlpha = false;
      let sawFadedEdgeOrDist = false;
      const camPos = h.camera.position;
      const camFwd = new THREE.Vector3();
      h.camera.getWorldDirection(camFwd);
      const center = camPos.clone().addScaledVector(camFwd, 11);

      for (let i = 0; i < count; i++) {
        h.snowVfx.instancedMesh.getMatrixAt(i, mat);
        const px = mat.elements[12]!;
        const py = mat.elements[13]!;
        const pz = mat.elements[14]!;
        const dist = Math.hypot(px - camPos.x, py - camPos.y, pz - camPos.z);
        const edgeNorm = Math.max(
          Math.abs(px - center.x) / 18,
          Math.abs(py - center.y) / 9,
          Math.abs(pz - center.z) / 18,
        );
        const a = alphaAttr.getX(i);
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThanOrEqual(1);

        if (dist <= 2.0 || dist >= 32.0) {
          expect(a).toBeCloseTo(0, 5);
          sawFadedEdgeOrDist = true;
        } else if (edgeNorm > 0.92) {
          expect(a).toBeLessThan(0.35);
          sawFadedEdgeOrDist = true;
        } else if (dist > 6 && dist < 17 && edgeNorm < 0.6) {
          const isGlint =
            approxEq(uvAttr.getX(i), SNOW_SPRITE_UV_RECTS.starGlint.uOffset) &&
            approxEq(uvAttr.getY(i), SNOW_SPRITE_UV_RECTS.starGlint.vOffset);
          expect(a).toBeGreaterThan(isGlint ? 0.3 : 0.52);
          expect(a).toBeLessThanOrEqual(0.86);
          if (!isGlint) {
            sawFullMidAlpha = true;
          }
        }
      }
      expect(sawFullMidAlpha).toBe(true);
      expect(sawFadedEdgeOrDist).toBe(true);

      // Verify atmospheric fog density blend attenuates distant flakes monotonically
      const clearFog = makeWeatherState({
        activeStageId: 'granite-gorge',
        activeWeather: {
          profileId: 'weather_crisp_mountain',
          snowParticleCount: 120,
          windLateral: 0,
          fogDistanceM: 260,
          blizzardDim: 0.12,
        },
      });
      const denseFog = makeWeatherState({
        activeStageId: 'granite-gorge',
        activeWeather: {
          profileId: 'weather_crisp_mountain',
          snowParticleCount: 120,
          windLateral: 0,
          fogDistanceM: 65,
          blizzardDim: 0.12,
        },
      });
      h.snowVfx.reset();
      h.snowVfx.sync(clearFog, h.camera, 1 / 60);
      let clearFarAlphaSum = 0;
      let farSamples = 0;
      for (let i = 0; i < h.snowVfx.instancedMesh.count; i++) {
        h.snowVfx.instancedMesh.getMatrixAt(i, mat);
        const dist = Math.hypot(
          mat.elements[12]! - camPos.x,
          mat.elements[13]! - camPos.y,
          mat.elements[14]! - camPos.z,
        );
        if (dist > 14 && dist < 24) {
          clearFarAlphaSum += alphaAttr.getX(i);
          farSamples++;
        }
      }
      expect(farSamples).toBeGreaterThan(10);

      h.snowVfx.reset();
      h.snowVfx.sync(denseFog, h.camera, 1 / 60);
      let denseFarAlphaSum = 0;
      for (let i = 0; i < h.snowVfx.instancedMesh.count; i++) {
        h.snowVfx.instancedMesh.getMatrixAt(i, mat);
        const dist = Math.hypot(
          mat.elements[12]! - camPos.x,
          mat.elements[13]! - camPos.y,
          mat.elements[14]! - camPos.z,
        );
        if (dist > 14 && dist < 24) {
          denseFarAlphaSum += alphaAttr.getX(i);
        }
      }
      expect(denseFarAlphaSum / farSamples).toBeLessThan((clearFarAlphaSum / farSamples) * 0.94);
    } finally {
      h.cleanup();
    }
  });

  it('stretches billboards proportionally to apparent velocity (V_particle - V_camera) and keeps quads camera-facing on curved +X headings', () => {
    const h = createSnowTestHarness();
    try {
      const crisp = makeWeatherState({
        activeStageId: 'granite-gorge',
        activeWeather: {
          profileId: 'weather_crisp_mountain',
          snowParticleCount: 95,
          windLateral: 4.5,
          fogDistanceM: 120,
          blizzardDim: 0.12,
        },
      });

      // Stationary camera baseline
      h.snowVfx.sync(crisp, h.camera, 1 / 60);
      h.snowVfx.sync(crisp, h.camera, 1 / 60);

      const mat = new THREE.Matrix4();
      const count = h.snowVfx.instancedMesh.count;
      let stationaryStretchSum = 0;
      for (let i = 0; i < count; i++) {
        h.snowVfx.instancedMesh.getMatrixAt(i, mat);
        const { sx, sy } = extractColumnLengths(mat);
        stationaryStretchSum += sy / Math.max(1e-5, sx);
      }
      const meanStationaryStretch = stationaryStretchSum / count;

      // Rapid skiing motion along -Z (~32 m/s) increases apparent velocity & streak elongation
      h.camera.position.set(0, 6, -32 / 60);
      h.camera.lookAt(0, 4, -20 - 32 / 60);
      h.camera.updateMatrixWorld();
      h.snowVfx.sync(crisp, h.camera, 1 / 60);

      let fastStretchSum = 0;
      for (let i = 0; i < count; i++) {
        h.snowVfx.instancedMesh.getMatrixAt(i, mat);
        const { sx, sy } = extractColumnLengths(mat);
        fastStretchSum += sy / Math.max(1e-5, sx);
      }
      const meanFastStretch = fastStretchSum / count;
      expect(meanFastStretch).toBeGreaterThan(meanStationaryStretch + 0.35);

      // Curved +X heading: volume re-centers along +X and EVERY quad faces the camera (+Z == toCam)
      h.camera.position.set(10, 8, -40);
      h.camera.lookAt(40, 6, -40);
      h.camera.updateMatrixWorld();
      h.snowVfx.sync(crisp, h.camera, 1 / 60);

      let meanX = 0;
      const colX = new THREE.Vector3();
      const colY = new THREE.Vector3();
      const colZ = new THREE.Vector3();
      const toCam = new THREE.Vector3();
      const crossXY = new THREE.Vector3();

      for (let i = 0; i < count; i++) {
        h.snowVfx.instancedMesh.getMatrixAt(i, mat);
        const e = mat.elements;
        const px = e[12]!;
        const py = e[13]!;
        const pz = e[14]!;
        meanX += px;

        colX.set(e[0]!, e[1]!, e[2]!).normalize();
        colY.set(e[4]!, e[5]!, e[6]!).normalize();
        colZ.set(e[8]!, e[9]!, e[10]!);

        expect(colZ.length()).toBeCloseTo(1, 4);
        expect(Math.abs(colX.dot(colY))).toBeLessThan(1e-3);
        expect(Math.abs(colX.dot(colZ))).toBeLessThan(1e-3);
        expect(Math.abs(colY.dot(colZ))).toBeLessThan(1e-3);

        // Right-handed basis
        crossXY.crossVectors(colX, colY);
        expect(crossXY.dot(colZ)).toBeGreaterThan(0.999);

        // Quad normal faces directly toward the curved +X camera
        toCam.set(h.camera.position.x - px, h.camera.position.y - py, h.camera.position.z - pz);
        if (toCam.length() > 0.01) {
          toCam.normalize();
          expect(colZ.dot(toCam)).toBeGreaterThan(0.999);
        }
      }
      meanX /= count;
      expect(meanX).toBeGreaterThan(15); // centered ~21m (camera x=10 + forward*11)
    } finally {
      h.cleanup();
    }
  });

  it('differentiates sunny diamond dust, crisp mountain snowflakes, and blizzard driving snow styles', () => {
    const h = createSnowTestHarness();
    try {
      const sunnyState = makeWeatherState({
        activeStageId: 'powder-bowl',
        activeWeather: {
          profileId: 'weather_sunny',
          snowParticleCount: 24,
          windLateral: 1.5,
          fogDistanceM: 210,
          blizzardDim: 0,
        },
      });
      const crispState = makeWeatherState({
        activeStageId: 'granite-gorge',
        activeWeather: {
          profileId: 'weather_crisp_mountain',
          snowParticleCount: 85,
          windLateral: 4.5,
          fogDistanceM: 110,
          blizzardDim: 0.12,
        },
      });
      const blizzardState = makeWeatherState({
        activeStageId: 'blizzard-ridge',
        activeWeather: {
          profileId: 'weather_blizzard',
          blizzardEnabled: true,
          blizzardIntensity: 1,
          snowParticleCount: 240,
          windLateral: 12.5,
          fogDistanceM: 68,
          blizzardDim: 0.35,
        },
      });

      expect(resolveSnowStyleId(sunnyState, 0)).toBe('sunny');
      expect(resolveSnowStyleId(crispState, 0)).toBe('crisp');
      expect(resolveSnowStyleId(blizzardState, 0)).toBe('blizzard');
      expect(resolveSnowStyleId(sunnyState, 0.5)).toBe('blizzard');

      const uvAttr = h.snowVfx.instancedMesh.geometry.getAttribute(
        'aUvRect',
      ) as THREE.InstancedBufferAttribute;
      const mat = new THREE.Matrix4();
      const color = new THREE.Color();

      // 1. Sunny: gentle lifted diamond dust (starGlint + tiny snow pellets), warm champagne-gold tint, ~1.0 stretch at rest
      h.snowVfx.sync(sunnyState, h.camera, 1 / 60);
      const sunnyCount = h.snowVfx.instancedMesh.count;
      expect(h.snowVfx.activeStyle).toBe('sunny');
      expect(sunnyCount).toBeGreaterThan(60);
      expect(sunnyCount).toBeLessThan(110);
      let sunnyGlints = 0;
      let sunnyFlakes = 0;
      let sunnyStretchSum = 0;
      for (let i = 0; i < sunnyCount; i++) {
        const u = uvAttr.getX(i);
        const v = uvAttr.getY(i);
        if (approxEq(u, SNOW_SPRITE_UV_RECTS.starGlint.uOffset) && approxEq(v, SNOW_SPRITE_UV_RECTS.starGlint.vOffset)) {
          sunnyGlints++;
          h.snowVfx.instancedMesh.getColorAt(i, color);
          expect(color.r).toBeGreaterThan(color.b); // warm champagne-gold/ivory tint
        } else if (approxEq(u, SNOW_SPRITE_UV_RECTS.snowflake.uOffset) && approxEq(v, SNOW_SPRITE_UV_RECTS.snowflake.vOffset)) {
          sunnyFlakes++;
        }
        h.snowVfx.instancedMesh.getMatrixAt(i, mat);
        const { sx, sy } = extractColumnLengths(mat);
        sunnyStretchSum += sy / sx;
      }
      expect(sunnyGlints).toBeGreaterThan(sunnyCount * 0.65);
      expect(sunnyFlakes).toBe(0);
      expect(sunnyStretchSum / sunnyCount).toBeLessThan(1.1);

      // 2. Crisp mountain: restrained ambient 6-point folk snowflakes + soft pellets
      h.snowVfx.sync(crispState, h.camera, 1 / 60);
      const crispCount = h.snowVfx.instancedMesh.count;
      expect(h.snowVfx.activeStyle).toBe('crisp');
      expect(crispCount).toBeGreaterThan(sunnyCount);
      let crispFlakes = 0;
      let crispMaxWidth = 0;
      for (let i = 0; i < crispCount; i++) {
        const u = uvAttr.getX(i);
        const v = uvAttr.getY(i);
        if (approxEq(u, SNOW_SPRITE_UV_RECTS.snowflake.uOffset) && approxEq(v, SNOW_SPRITE_UV_RECTS.snowflake.vOffset)) {
          crispFlakes++;
        }
        h.snowVfx.instancedMesh.getMatrixAt(i, mat);
        const { sx } = extractColumnLengths(mat);
        if (sx > crispMaxWidth) crispMaxWidth = sx;
      }
      expect(crispFlakes).toBeGreaterThan(crispCount * 0.38);
      expect(crispMaxWidth).toBeLessThan(0.30);

      // 3. Blizzard: dense simple soft snow pellets + wind-elongated streaks with compact non-blobby widths
      h.snowVfx.sync(blizzardState, h.camera, 1 / 60);
      const blizzardCount = h.snowVfx.instancedMesh.count;
      expect(h.snowVfx.activeStyle).toBe('blizzard');
      expect(blizzardCount).toBeGreaterThan(crispCount);
      expect(blizzardCount).toBeLessThanOrEqual(MAX_SNOW_PARTICLES);
      let blizzardPellets = 0;
      let blizzardStretchSum = 0;
      let blizzardMaxWidth = 0;
      for (let i = 0; i < blizzardCount; i++) {
        const u = uvAttr.getX(i);
        const v = uvAttr.getY(i);
        if (approxEq(u, SNOW_SPRITE_UV_RECTS.snowPuff.uOffset) && approxEq(v, SNOW_SPRITE_UV_RECTS.snowPuff.vOffset)) {
          blizzardPellets++;
        }
        h.snowVfx.instancedMesh.getMatrixAt(i, mat);
        const { sx, sy } = extractColumnLengths(mat);
        if (sx > blizzardMaxWidth) blizzardMaxWidth = sx;
        blizzardStretchSum += sy / sx;
      }
      expect(blizzardPellets).toBeGreaterThan(blizzardCount * 0.5);
      expect(blizzardMaxWidth).toBeLessThan(0.26);
      expect(blizzardStretchSum / blizzardCount).toBeGreaterThan(1.8);
    } finally {
      h.cleanup();
    }
  });

  it('scales snow quad widths upward on mobile portrait aspect ratios while staying bounded', () => {
    const h = createSnowTestHarness();
    try {
      const blizzardState = makeWeatherState({
        activeStageId: 'blizzard-ridge',
        activeWeather: {
          profileId: 'weather_blizzard',
          blizzardEnabled: true,
          blizzardIntensity: 1,
          snowParticleCount: 240,
          windLateral: 12.5,
          fogDistanceM: 68,
          blizzardDim: 0.35,
        },
      });
      const mat = new THREE.Matrix4();

      // Desktop 16:9 baseline
      h.camera.aspect = 16 / 9;
      h.camera.updateProjectionMatrix();
      h.snowVfx.reset();
      h.snowVfx.sync(blizzardState, h.camera, 1 / 60);
      const count = h.snowVfx.instancedMesh.count;
      let desktopWidthSum = 0;
      for (let i = 0; i < count; i++) {
        h.snowVfx.instancedMesh.getMatrixAt(i, mat);
        desktopWidthSum += extractColumnLengths(mat).sx;
      }
      const desktopMeanWidth = desktopWidthSum / count;

      // Mobile portrait 390x844
      h.camera.aspect = 390 / 844;
      h.camera.updateProjectionMatrix();
      h.snowVfx.reset();
      h.snowVfx.sync(blizzardState, h.camera, 1 / 60);
      let portraitWidthSum = 0;
      let portraitMaxWidth = 0;
      for (let i = 0; i < count; i++) {
        h.snowVfx.instancedMesh.getMatrixAt(i, mat);
        const w = extractColumnLengths(mat).sx;
        portraitWidthSum += w;
        if (w > portraitMaxWidth) portraitMaxWidth = w;
      }
      const portraitMeanWidth = portraitWidthSum / count;
      const ratio = portraitMeanWidth / desktopMeanWidth;
      expect(ratio).toBeGreaterThan(1.25);
      expect(ratio).toBeLessThan(1.45);
      expect(portraitMaxWidth).toBeLessThan(0.36);
    } finally {
      h.cleanup();
    }
  });

  it('skims spindrift wisps 0.25-1.4m above undulating terrain, scales with storm intensity, drifts with wind, and flips curl UVs with wind direction', () => {
    const h = createSnowTestHarness();
    try {
      const evalSlopeHeight = (wx: number, wz: number): number =>
        14 - wz * 0.28 + Math.sin(wx * 0.17) * 2.8 + Math.cos(wz * 0.11) * 1.4;
      const slopedField = createStubTerrainField({
        evaluateHeight: evalSlopeHeight,
      });

      const spindriftMesh = h.scene.getObjectByName('SnowVfxSpindrift') as THREE.InstancedMesh;
      expect(spindriftMesh).toBe(h.snowVfx.spindriftMesh);
      expect(spindriftMesh.frustumCulled).toBe(false);
      expect(spindriftMesh.castShadow).toBe(false);
      expect(spindriftMesh.receiveShadow).toBe(false);

      // Calm sunny -> spindrift off
      const calmSunny = makeWeatherState({
        activeStageId: 'powder-bowl',
        mountainField: slopedField,
        activeWeather: {
          profileId: 'weather_sunny',
          snowParticleCount: 24,
          windLateral: 1.5,
        },
      });
      h.snowVfx.sync(calmSunny, h.camera, 1 / 60);
      expect(spindriftMesh.count).toBe(0);

      // Crisp mountain -> moderate spindrift hugging terrain strictly in [0.25, 1.4]m
      const crisp = makeWeatherState({
        activeStageId: 'granite-gorge',
        mountainField: slopedField,
        currSkier: { posX: 2, posY: evalSlopeHeight(2, -12), posZ: -12 },
        activeWeather: {
          profileId: 'weather_crisp_mountain',
          snowParticleCount: 85,
          windLateral: 5.5,
          blizzardDim: 0.12,
        },
      });
      h.snowVfx.sync(crisp, h.camera, 1 / 60);
      const crispSdCount = spindriftMesh.count;
      expect(crispSdCount).toBeGreaterThan(15);
      expect(crispSdCount).toBeLessThanOrEqual(MAX_SPINDRIFT_PARTICLES);

      const mat = new THREE.Matrix4();
      const firstXBefore: number[] = [];
      for (let i = 0; i < crispSdCount; i++) {
        spindriftMesh.getMatrixAt(i, mat);
        const wx = mat.elements[12]!;
        const wy = mat.elements[13]!;
        const wz = mat.elements[14]!;
        const hover = wy - evalSlopeHeight(wx, wz);
        expect(hover).toBeGreaterThanOrEqual(0.25 - 1e-4);
        expect(hover).toBeLessThanOrEqual(1.4 + 1e-4);
        firstXBefore.push(wx);
      }

      // Advance time: wisps drift along +X wind while staying terrain-hugged
      h.snowVfx.sync(crisp, h.camera, 0.08);
      let driftedPositiveX = 0;
      for (let i = 0; i < crispSdCount; i++) {
        spindriftMesh.getMatrixAt(i, mat);
        const wx = mat.elements[12]!;
        const wy = mat.elements[13]!;
        const wz = mat.elements[14]!;
        const hover = wy - evalSlopeHeight(wx, wz);
        expect(hover).toBeGreaterThanOrEqual(0.25 - 1e-4);
        expect(hover).toBeLessThanOrEqual(1.4 + 1e-4);
        if (wx > firstXBefore[i]! + 0.05 && wx - firstXBefore[i]! < 5) {
          driftedPositiveX++;
        }
      }
      expect(driftedPositiveX).toBeGreaterThan(crispSdCount * 0.6);

      const sdUvAttr = spindriftMesh.geometry.getAttribute(
        'aUvRect',
      ) as THREE.InstancedBufferAttribute;
      expect(sdUvAttr.getZ(0)).toBeGreaterThan(0); // +X wind -> unflipped curl

      // Blizzard with negative wind -> higher wisp count and horizontally mirrored curl UVs
      const blizzardNegWind = makeWeatherState({
        activeStageId: 'blizzard-ridge',
        mountainField: slopedField,
        currSkier: { posX: 2, posY: evalSlopeHeight(2, -12), posZ: -12 },
        activeWeather: {
          profileId: 'weather_blizzard',
          blizzardEnabled: true,
          blizzardIntensity: 1,
          snowParticleCount: 240,
          windLateral: -12.5,
          blizzardDim: 0.35,
        },
      });
      h.snowVfx.sync(blizzardNegWind, h.camera, 1 / 60);
      expect(spindriftMesh.count).toBeGreaterThan(crispSdCount);
      expect(spindriftMesh.count).toBeLessThanOrEqual(MAX_SPINDRIFT_PARTICLES);
      expect(sdUvAttr.getZ(0)).toBeLessThan(0); // -X wind -> mirrored curl
      expect(sdUvAttr.getY(0)).toBeCloseTo(SNOW_SPRITE_UV_RECTS.spindriftCurl.vOffset, 5);
    } finally {
      h.cleanup();
    }
  });

  it('maintains exact world-space and apparent-velocity invariance across handleWorldRebased(dx, dy, dz)', () => {
    const a = createSnowTestHarness();
    const b = createSnowTestHarness();
    try {
      const makeFieldWithOrigin = (ox: number, oy: number, oz: number) =>
        createStubTerrainField({
          originOffsetX: ox,
          originOffsetY: oy,
          originOffsetZ: oz,
          evaluateHeight: (wx: number, wz: number) => {
            const absX = wx + ox;
            const absZ = wz + oz;
            return absZ * 0.2 + Math.sin(absX * 0.12) * 2.1 - oy;
          },
        });

      const fieldA = makeFieldWithOrigin(0, 0, 0);
      let fieldB = makeFieldWithOrigin(0, 0, 0);

      const stepBoth = (
        camX: number,
        camY: number,
        camZ: number,
        skierX: number,
        skierZ: number,
        rebaseOff: readonly [number, number, number],
        dt: number,
      ): void => {
        a.camera.position.set(camX, camY, camZ);
        a.camera.lookAt(camX, camY - 2, camZ - 20);
        a.camera.updateMatrixWorld();

        b.camera.position.set(camX - rebaseOff[0], camY - rebaseOff[1], camZ - rebaseOff[2]);
        b.camera.lookAt(camX - rebaseOff[0], camY - rebaseOff[1] - 2, camZ - rebaseOff[2] - 20);
        b.camera.updateMatrixWorld();

        const commonWeather = {
          profileId: 'weather_blizzard',
          blizzardEnabled: true,
          blizzardIntensity: 0.9,
          snowParticleCount: 160,
          windLateral: 10,
          fogDistanceM: 75,
          blizzardDim: 0.35,
        };

        a.snowVfx.sync(
          makeWeatherState({
            activeStageId: 'blizzard-ridge',
            mountainField: fieldA,
            currSkier: { posX: skierX, posY: fieldA.evaluateHeight(skierX, skierZ), posZ: skierZ },
            activeWeather: commonWeather,
          }),
          a.camera,
          dt,
        );
        b.snowVfx.sync(
          makeWeatherState({
            activeStageId: 'blizzard-ridge',
            mountainField: fieldB,
            currSkier: {
              posX: skierX - rebaseOff[0],
              posY: fieldB.evaluateHeight(skierX - rebaseOff[0], skierZ - rebaseOff[2]),
              posZ: skierZ - rebaseOff[2],
            },
            activeWeather: commonWeather,
          }),
          b.camera,
          dt,
        );
      };

      // Warm up 3 moving frames identically
      stepBoth(0, 6, 0, 0, -10, [0, 0, 0], 1 / 60);
      stepBoth(0.2, 5.8, -0.5, 0.2, -10.5, [0, 0, 0], 1 / 60);
      stepBoth(0.4, 5.6, -1.0, 0.4, -11.0, [0, 0, 0], 1 / 60);

      // Rebase B by (128, -32, -128) right before frame 4
      const dx = 128;
      const dy = -32;
      const dz = -128;
      b.snowVfx.handleWorldRebased(dx, dy, dz);
      fieldB = makeFieldWithOrigin(dx, dy, dz);

      stepBoth(0.6, 5.4, -1.5, 0.6, -11.5, [dx, dy, dz], 1 / 60);

      expect(b.snowVfx.instancedMesh.count).toBe(a.snowVfx.instancedMesh.count);
      expect(b.snowVfx.spindriftMesh.count).toBe(a.snowVfx.spindriftMesh.count);
      expect(b.snowVfx.spindriftMesh.count).toBeGreaterThan(30);

      const matA = new THREE.Matrix4();
      const matB = new THREE.Matrix4();
      const alphaA = a.snowVfx.instancedMesh.geometry.getAttribute(
        'aParticleAlpha',
      ) as THREE.InstancedBufferAttribute;
      const alphaB = b.snowVfx.instancedMesh.geometry.getAttribute(
        'aParticleAlpha',
      ) as THREE.InstancedBufferAttribute;

      for (let i = 0; i < a.snowVfx.instancedMesh.count; i++) {
        a.snowVfx.instancedMesh.getMatrixAt(i, matA);
        b.snowVfx.instancedMesh.getMatrixAt(i, matB);
        expect(matB.elements[12]! + dx).toBeCloseTo(matA.elements[12]!, 3);
        expect(matB.elements[13]! + dy).toBeCloseTo(matA.elements[13]!, 3);
        expect(matB.elements[14]! + dz).toBeCloseTo(matA.elements[14]!, 3);
        const lenA = extractColumnLengths(matA);
        const lenB = extractColumnLengths(matB);
        expect(lenB.sx).toBeCloseTo(lenA.sx, 4);
        expect(lenB.sy).toBeCloseTo(lenA.sy, 4);
        expect(alphaB.getX(i)).toBeCloseTo(alphaA.getX(i), 4);
      }

      for (let i = 0; i < a.snowVfx.spindriftMesh.count; i++) {
        a.snowVfx.spindriftMesh.getMatrixAt(i, matA);
        b.snowVfx.spindriftMesh.getMatrixAt(i, matB);
        expect(matB.elements[12]! + dx).toBeCloseTo(matA.elements[12]!, 3);
        expect(matB.elements[13]! + dy).toBeCloseTo(matA.elements[13]!, 3);
        expect(matB.elements[14]! + dz).toBeCloseTo(matA.elements[14]!, 3);
      }
    } finally {
      a.cleanup();
      b.cleanup();
    }
  });

  it('patches MeshBasicMaterial shaders with aUvRect and aParticleAlpha, freezes on dt<=0, provides headless DataTexture fallback, and leaks 0 GPU resources', () => {
    const h = createSnowTestHarness();
    try {
      expect(h.snowVfx.instancedMesh.name).toBe('SnowVfxStreaks');
      expect(h.snowVfx.spindriftMesh.name).toBe('SnowVfxSpindrift');
      expect(h.snowVfx.instancedMesh.frustumCulled).toBe(false);
      expect(h.snowVfx.instancedMesh.castShadow).toBe(false);
      expect(h.snowVfx.instancedMesh.receiveShadow).toBe(false);

      // Node/headless procedural DataTexture fallback must be populated and non-empty
      expect(h.snowVfx.snowTexture).toBeInstanceOf(THREE.DataTexture);
      const texData = h.snowVfx.snowTexture.image.data as Uint8Array;
      let nonZeroAlpha = 0;
      for (let i = 3; i < texData.length; i += 4) {
        if (texData[i]! > 0) nonZeroAlpha++;
      }
      expect(nonZeroAlpha).toBeGreaterThan(200);

      // Verify MeshBasicMaterial preservation & shader patch hooks on both materials
      const snowMat = h.snowVfx.instancedMesh.material;
      const spindriftMat = h.snowVfx.spindriftMesh.material;
      expect(snowMat).toBeInstanceOf(THREE.MeshBasicMaterial);
      expect(spindriftMat).toBeInstanceOf(THREE.MeshBasicMaterial);

      for (const mat of [snowMat, spindriftMat] as THREE.MeshBasicMaterial[]) {
        expect(mat.map).toBe(h.snowVfx.snowTexture);
        expect(mat.transparent).toBe(true);
        expect(mat.depthWrite).toBe(false);
        expect(mat.customProgramCacheKey()).toBe('snow-vfx-sprite-v1');

        const mockShader = {
          uniforms: {},
          vertexShader: THREE.ShaderLib.basic.vertexShader,
          fragmentShader: THREE.ShaderLib.basic.fragmentShader,
        } as unknown as THREE.WebGLProgramParametersWithUniforms;
        mat.onBeforeCompile(mockShader, {} as THREE.WebGLRenderer);

        expect(mockShader.vertexShader).toContain('attribute vec4 aUvRect;');
        expect(mockShader.vertexShader).toContain('attribute float aParticleAlpha;');
        expect(mockShader.vertexShader).toContain('vMapUv = uv * aUvRect.zw + aUvRect.xy;');
        expect(mockShader.vertexShader).toContain('vParticleAlpha = aParticleAlpha;');
        expect(mockShader.fragmentShader).toContain('varying float vParticleAlpha;');
        expect(mockShader.fragmentShader).toContain('diffuseColor.a *= vParticleAlpha;');
      }

      // Pause freeze (dt <= 0 when !snap) freezes both snow and spindrift matrices
      const storm = makeWeatherState({
        activeStageId: 'blizzard-ridge',
        activeWeather: {
          profileId: 'weather_blizzard',
          blizzardEnabled: true,
          blizzardIntensity: 1,
          snowParticleCount: 180,
          windLateral: 12,
          blizzardDim: 0.35,
        },
      });
      h.snowVfx.sync(storm, h.camera, 1 / 60);
      const snowMatBefore = new THREE.Matrix4();
      const sdMatBefore = new THREE.Matrix4();
      h.snowVfx.instancedMesh.getMatrixAt(0, snowMatBefore);
      h.snowVfx.spindriftMesh.getMatrixAt(0, sdMatBefore);

      h.snowVfx.sync(storm, h.camera, 0);
      const snowMatAfter = new THREE.Matrix4();
      const sdMatAfter = new THREE.Matrix4();
      h.snowVfx.instancedMesh.getMatrixAt(0, snowMatAfter);
      h.snowVfx.spindriftMesh.getMatrixAt(0, sdMatAfter);
      expect(snowMatAfter.elements).toEqual(snowMatBefore.elements);
      expect(sdMatAfter.elements).toEqual(sdMatBefore.elements);

      // Zero GPU leaks while live and after disposal
      expect(h.tracker.checkLeaks(0, true, h.scene).totalLeaks).toBe(0);
      h.snowVfx.dispose();
      h.tracker.disposeAll();
      const stats = h.tracker.getStats();
      expect(stats.activeObjects).toBe(0);
      expect(stats.activeGeometries + stats.cachedGeometries).toBe(0);
      expect(stats.activeMaterials + stats.cachedMaterials).toBe(0);
      expect(stats.activeTextures + stats.cachedTextures).toBe(0);
    } finally {
      h.cleanup();
    }
  });
});
