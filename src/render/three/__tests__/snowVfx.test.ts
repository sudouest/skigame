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
import { MountainField } from '../../../sim/mountainField';
import { TrailWindow } from '../../../sim/trailWindow';
import { ClipmapDataStore } from '../clipmapDataStore';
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
  SNOW_GPU_STREAK_CACHE_KEY,
  SNOW_SPRITE_UV_RECTS,
  SnowVfx,
} from '../snowVfx';
import { createSharedToonMaterials } from '../toonMaterials';
import { evaluateSnowVfxStreakRef } from './snowVfxParityHelper';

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

      // Capture interior particles well away from the toroidal wrap seam (via GPU shader reference mirror)
      const before = new Map<number, { x: number; y: number; z: number }>();
      for (let i = 0; i < count; i++) {
        const p = evaluateSnowVfxStreakRef(h.snowVfx, i);
        if (Math.abs(p.worldX) < 10 && Math.abs(p.worldY - 5.5) < 4 && p.worldZ > -20 && p.worldZ < -4) {
          before.set(i, { x: p.worldX, y: p.worldY, z: p.worldZ });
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
        const p = evaluateSnowVfxStreakRef(h.snowVfx, idx);
        const dz = Math.abs(p.worldZ - prev.z);
        const dx = Math.abs(p.worldX - prev.x);
        // Tiny flutter/drift over 4ms is < 0.05m; camera-relative movement would have jumped 3.5m!
        expect(dz).toBeLessThan(0.25);
        expect(dx).toBeLessThan(0.25);
        worldAnchoredMatches++;
      }
      expect(worldAnchoredMatches).toBe(before.size);

      // Verify GPU fade behavior across distance/box bounds
      let sawFullMidAlpha = false;
      let sawFadedEdgeOrDist = false;
      const camPos = h.camera.position;
      const camFwd = new THREE.Vector3();
      h.camera.getWorldDirection(camFwd);
      const center = camPos.clone().addScaledVector(camFwd, 11);

      for (let i = 0; i < count; i++) {
        const p = evaluateSnowVfxStreakRef(h.snowVfx, i);
        const dist = Math.hypot(p.worldX - camPos.x, p.worldY - camPos.y, p.worldZ - camPos.z);
        const edgeNorm = Math.max(
          Math.abs(p.worldX - center.x) / 18,
          Math.abs(p.worldY - center.y) / 9,
          Math.abs(p.worldZ - center.z) / 18,
        );
        const a = p.alpha;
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
            approxEq(p.uOffset, SNOW_SPRITE_UV_RECTS.starGlint.uOffset) &&
            approxEq(p.vOffset, SNOW_SPRITE_UV_RECTS.starGlint.vOffset);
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
        const p = evaluateSnowVfxStreakRef(h.snowVfx, i);
        const dist = Math.hypot(p.worldX - camPos.x, p.worldY - camPos.y, p.worldZ - camPos.z);
        if (dist > 14 && dist < 24) {
          clearFarAlphaSum += p.alpha;
          farSamples++;
        }
      }
      expect(farSamples).toBeGreaterThan(10);

      h.snowVfx.reset();
      h.snowVfx.sync(denseFog, h.camera, 1 / 60);
      let denseFarAlphaSum = 0;
      for (let i = 0; i < h.snowVfx.instancedMesh.count; i++) {
        const p = evaluateSnowVfxStreakRef(h.snowVfx, i);
        const dist = Math.hypot(p.worldX - camPos.x, p.worldY - camPos.y, p.worldZ - camPos.z);
        if (dist > 14 && dist < 24) {
          denseFarAlphaSum += p.alpha;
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

      const count = h.snowVfx.instancedMesh.count;
      let stationaryStretchSum = 0;
      for (let i = 0; i < count; i++) {
        const p = evaluateSnowVfxStreakRef(h.snowVfx, i);
        stationaryStretchSum += p.sy / Math.max(1e-5, p.sx);
      }
      const meanStationaryStretch = stationaryStretchSum / count;

      // Rapid skiing motion along -Z (~32 m/s) increases apparent velocity & streak elongation
      h.camera.position.set(0, 6, -32 / 60);
      h.camera.lookAt(0, 4, -20 - 32 / 60);
      h.camera.updateMatrixWorld();
      h.snowVfx.sync(crisp, h.camera, 1 / 60);

      let fastStretchSum = 0;
      for (let i = 0; i < count; i++) {
        const p = evaluateSnowVfxStreakRef(h.snowVfx, i);
        fastStretchSum += p.sy / Math.max(1e-5, p.sx);
      }
      const meanFastStretch = fastStretchSum / count;
      expect(meanFastStretch).toBeGreaterThan(meanStationaryStretch + 0.35);

      // Curved +X heading: volume re-centers along +X and EVERY quad faces the camera (+Z == toCam)
      h.camera.position.set(10, 8, -40);
      h.camera.lookAt(40, 6, -40);
      h.camera.updateMatrixWorld();
      h.snowVfx.sync(crisp, h.camera, 1 / 60);
      expect(h.snowVfx.snowGpuUniforms.uCenterPos.value.x).toBeGreaterThan(20);

      let meanX = 0;
      const colX = new THREE.Vector3();
      const colY = new THREE.Vector3();
      const colZ = new THREE.Vector3();
      const toCam = new THREE.Vector3();
      const crossXY = new THREE.Vector3();

      for (let i = 0; i < count; i++) {
        const p = evaluateSnowVfxStreakRef(h.snowVfx, i);
        meanX += p.worldX;

        colX.set(p.axX[0], p.axX[1], p.axX[2]);
        colY.set(p.axY[0], p.axY[1], p.axY[2]);
        colZ.set(p.axZ[0], p.axZ[1], p.axZ[2]);

        expect(colZ.length()).toBeCloseTo(1, 4);
        expect(Math.abs(colX.dot(colY))).toBeLessThan(1e-3);
        expect(Math.abs(colX.dot(colZ))).toBeLessThan(1e-3);
        expect(Math.abs(colY.dot(colZ))).toBeLessThan(1e-3);

        // Right-handed basis
        crossXY.crossVectors(colX, colY);
        expect(crossXY.dot(colZ)).toBeGreaterThan(0.999);

        // Quad normal faces directly toward the curved +X camera
        toCam.set(h.camera.position.x - p.worldX, h.camera.position.y - p.worldY, h.camera.position.z - p.worldZ);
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

      // 1. Sunny: gentle lifted diamond dust (starGlint + tiny snow pellets), warm champagne-gold tint, ~1.0 stretch at rest
      h.snowVfx.sync(sunnyState, h.camera, 1 / 60);
      const sunnyCount = h.snowVfx.instancedMesh.count;
      expect(h.snowVfx.activeStyle).toBe('sunny');
      expect(h.snowVfx.snowGpuUniforms.uStyle.value).toBe(0);
      expect(sunnyCount).toBeGreaterThan(60);
      expect(sunnyCount).toBeLessThan(110);
      let sunnyGlints = 0;
      let sunnyFlakes = 0;
      let sunnyStretchSum = 0;
      for (let i = 0; i < sunnyCount; i++) {
        const p = evaluateSnowVfxStreakRef(h.snowVfx, i);
        if (
          approxEq(p.uOffset, SNOW_SPRITE_UV_RECTS.starGlint.uOffset) &&
          approxEq(p.vOffset, SNOW_SPRITE_UV_RECTS.starGlint.vOffset)
        ) {
          sunnyGlints++;
          expect(p.tintR).toBeGreaterThan(p.tintB); // warm champagne-gold/ivory tint
        } else if (
          approxEq(p.uOffset, SNOW_SPRITE_UV_RECTS.snowflake.uOffset) &&
          approxEq(p.vOffset, SNOW_SPRITE_UV_RECTS.snowflake.vOffset)
        ) {
          sunnyFlakes++;
        }
        sunnyStretchSum += p.sy / p.sx;
      }
      expect(sunnyGlints).toBeGreaterThan(sunnyCount * 0.65);
      expect(sunnyFlakes).toBe(0);
      expect(sunnyStretchSum / sunnyCount).toBeLessThan(1.1);

      // 2. Crisp mountain: restrained ambient 6-point folk snowflakes + soft pellets
      h.snowVfx.sync(crispState, h.camera, 1 / 60);
      const crispCount = h.snowVfx.instancedMesh.count;
      expect(h.snowVfx.activeStyle).toBe('crisp');
      expect(h.snowVfx.snowGpuUniforms.uStyle.value).toBe(1);
      expect(crispCount).toBeGreaterThan(sunnyCount);
      let crispFlakes = 0;
      let crispMaxWidth = 0;
      for (let i = 0; i < crispCount; i++) {
        const p = evaluateSnowVfxStreakRef(h.snowVfx, i);
        if (
          approxEq(p.uOffset, SNOW_SPRITE_UV_RECTS.snowflake.uOffset) &&
          approxEq(p.vOffset, SNOW_SPRITE_UV_RECTS.snowflake.vOffset)
        ) {
          crispFlakes++;
        }
        if (p.sx > crispMaxWidth) crispMaxWidth = p.sx;
      }
      expect(crispFlakes).toBeGreaterThan(crispCount * 0.38);
      expect(crispMaxWidth).toBeLessThan(0.30);

      // 3. Blizzard: dense simple soft snow pellets + wind-elongated streaks with compact non-blobby widths
      h.snowVfx.sync(blizzardState, h.camera, 1 / 60);
      const blizzardCount = h.snowVfx.instancedMesh.count;
      expect(h.snowVfx.activeStyle).toBe('blizzard');
      expect(h.snowVfx.snowGpuUniforms.uStyle.value).toBe(2);
      expect(blizzardCount).toBeGreaterThan(crispCount);
      expect(blizzardCount).toBeLessThanOrEqual(MAX_SNOW_PARTICLES);
      let blizzardPellets = 0;
      let blizzardStretchSum = 0;
      let blizzardMaxWidth = 0;
      for (let i = 0; i < blizzardCount; i++) {
        const p = evaluateSnowVfxStreakRef(h.snowVfx, i);
        if (
          approxEq(p.uOffset, SNOW_SPRITE_UV_RECTS.snowPuff.uOffset) &&
          approxEq(p.vOffset, SNOW_SPRITE_UV_RECTS.snowPuff.vOffset)
        ) {
          blizzardPellets++;
        }
        if (p.sx > blizzardMaxWidth) blizzardMaxWidth = p.sx;
        blizzardStretchSum += p.sy / p.sx;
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
      // Desktop 16:9 baseline
      h.camera.aspect = 16 / 9;
      h.camera.updateProjectionMatrix();
      h.snowVfx.reset();
      h.snowVfx.sync(blizzardState, h.camera, 1 / 60);
      const count = h.snowVfx.instancedMesh.count;
      let desktopWidthSum = 0;
      for (let i = 0; i < count; i++) {
        desktopWidthSum += evaluateSnowVfxStreakRef(h.snowVfx, i).sx;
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
        const w = evaluateSnowVfxStreakRef(h.snowVfx, i).sx;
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

      // GPU toroidal drift uniforms must be invariant across WORLD_REBASED
      expect(b.snowVfx.snowGpuUniforms.uRelDrift.value.x).toBeCloseTo(
        a.snowVfx.snowGpuUniforms.uRelDrift.value.x,
        5,
      );
      expect(b.snowVfx.snowGpuUniforms.uRelDrift.value.y).toBeCloseTo(
        a.snowVfx.snowGpuUniforms.uRelDrift.value.y,
        5,
      );
      expect(b.snowVfx.snowGpuUniforms.uRelDrift.value.z).toBeCloseTo(
        a.snowVfx.snowGpuUniforms.uRelDrift.value.z,
        5,
      );

      for (let i = 0; i < a.snowVfx.instancedMesh.count; i++) {
        const pA = evaluateSnowVfxStreakRef(a.snowVfx, i);
        const pB = evaluateSnowVfxStreakRef(b.snowVfx, i);
        expect(pB.worldX + dx).toBeCloseTo(pA.worldX, 3);
        expect(pB.worldY + dy).toBeCloseTo(pA.worldY, 3);
        expect(pB.worldZ + dz).toBeCloseTo(pA.worldZ, 3);
        expect(pB.sx).toBeCloseTo(pA.sx, 4);
        expect(pB.sy).toBeCloseTo(pA.sy, 4);
        expect(pB.alpha).toBeCloseTo(pA.alpha, 4);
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

      // Verify MeshBasicMaterial preservation & distinct shader patch hooks
      const snowMat = h.snowVfx.instancedMesh.material as THREE.MeshBasicMaterial;
      const spindriftMat = h.snowVfx.spindriftMesh.material as THREE.MeshBasicMaterial;
      expect(snowMat).toBeInstanceOf(THREE.MeshBasicMaterial);
      expect(spindriftMat).toBeInstanceOf(THREE.MeshBasicMaterial);
      expect(h.snowVfx.instancedMesh.instanceColor).toBeNull();
      expect(h.snowVfx.instancedMesh.geometry.getAttribute('aParticleSeed0')).toBeDefined();
      expect(h.snowVfx.instancedMesh.geometry.getAttribute('aParticleSeed1')).toBeDefined();
      expect(h.snowVfx.instancedMesh.geometry.getAttribute('aParticleKind')).toBeDefined();

      expect(snowMat.map).toBe(h.snowVfx.snowTexture);
      expect(snowMat.transparent).toBe(true);
      expect(snowMat.depthWrite).toBe(false);
      expect(snowMat.customProgramCacheKey()).toBe(SNOW_GPU_STREAK_CACHE_KEY);
      {
        const mockShader = {
          uniforms: {} as Record<string, unknown>,
          vertexShader: THREE.ShaderLib.basic.vertexShader,
          fragmentShader: THREE.ShaderLib.basic.fragmentShader,
        } as unknown as THREE.WebGLProgramParametersWithUniforms;
        snowMat.onBeforeCompile(mockShader, {} as THREE.WebGLRenderer);

        expect(mockShader.vertexShader).toContain('attribute vec4 aParticleSeed0;');
        expect(mockShader.vertexShader).toContain('attribute vec4 aParticleSeed1;');
        expect(mockShader.vertexShader).toContain('attribute float aParticleKind;');
        expect(mockShader.vertexShader).toContain('uniform vec3 uRelDrift;');
        expect(mockShader.vertexShader).toContain('vMapUv = uv * sUvRect.zw + sUvRect.xy;');
        expect(mockShader.fragmentShader).toContain('varying vec3 vParticleTint;');
        expect(mockShader.fragmentShader).toContain('diffuseColor.rgb *= vParticleTint;');
        expect(mockShader.fragmentShader).toContain('diffuseColor.a *= vParticleAlpha;');
        expect(mockShader.uniforms.uRelDrift).toBe(h.snowVfx.snowGpuUniforms.uRelDrift);
      }

      expect(spindriftMat.map).toBe(h.snowVfx.snowTexture);
      expect(spindriftMat.transparent).toBe(true);
      expect(spindriftMat.depthWrite).toBe(false);
      expect(spindriftMat.customProgramCacheKey()).toBe('snow-vfx-sprite-v1');
      {
        const mockShader = {
          uniforms: {},
          vertexShader: THREE.ShaderLib.basic.vertexShader,
          fragmentShader: THREE.ShaderLib.basic.fragmentShader,
        } as unknown as THREE.WebGLProgramParametersWithUniforms;
        spindriftMat.onBeforeCompile(mockShader, {} as THREE.WebGLRenderer);

        expect(mockShader.vertexShader).toContain('attribute vec4 aUvRect;');
        expect(mockShader.vertexShader).toContain('attribute float aParticleAlpha;');
        expect(mockShader.vertexShader).toContain('vMapUv = uv * aUvRect.zw + aUvRect.xy;');
        expect(mockShader.vertexShader).toContain('vParticleAlpha = aParticleAlpha;');
        expect(mockShader.fragmentShader).toContain('varying float vParticleAlpha;');
        expect(mockShader.fragmentShader).toContain('diffuseColor.a *= vParticleAlpha;');
      }

      // Pause freeze (dt <= 0 when !snap) freezes both GPU snow uniforms and spindrift matrices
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
      const timeBefore = h.snowVfx.snowGpuUniforms.uTime.value;
      const driftBefore = h.snowVfx.snowGpuUniforms.uRelDrift.value.clone();
      const sdMatBefore = new THREE.Matrix4();
      h.snowVfx.spindriftMesh.getMatrixAt(0, sdMatBefore);

      h.snowVfx.sync(storm, h.camera, 0);
      const sdMatAfter = new THREE.Matrix4();
      h.snowVfx.spindriftMesh.getMatrixAt(0, sdMatAfter);
      expect(h.snowVfx.snowGpuUniforms.uTime.value).toBe(timeBefore);
      expect(h.snowVfx.snowGpuUniforms.uRelDrift.value.equals(driftBefore)).toBe(true);
      expect(sdMatAfter.elements).toEqual(sdMatBefore.elements);

      // BUG-ENT-04: NaN/non-finite frameDtSec and camera.aspect must never poison fog, uniforms, or spindrift
      const prevFogDensity = h.snowVfx.fog.density;
      h.camera.aspect = Number.NaN;
      h.snowVfx.sync(storm, h.camera, Number.NaN);
      expect(Number.isFinite(h.snowVfx.fog.density)).toBe(true);
      expect(h.snowVfx.fog.density).toBe(prevFogDensity);
      expect(Number.isFinite(h.snowVfx.snowGpuUniforms.uPortraitScale.value)).toBe(true);
      h.snowVfx.sync(storm, h.camera, 1 / 60);
      expect(Number.isFinite(h.snowVfx.snowGpuUniforms.uPortraitScale.value)).toBe(true);
      expect(h.snowVfx.snowGpuUniforms.uPortraitScale.value).toBeCloseTo(1, 5);
      h.snowVfx.spindriftMesh.getMatrixAt(0, sdMatAfter);
      for (let i = 0; i < 16; i++) {
        expect(Number.isFinite(sdMatAfter.elements[i]!)).toBe(true);
      }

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

  it('uses ClipmapDataStore L0 mirror for spindrift ground height (0 evaluateHeight calls once refined & deferred after clipmapStore.update()) and falls back cleanly on cold boot', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const scene = new THREE.Scene();
    const dirLight = new THREE.DirectionalLight('#fff6d6', 1.15);
    const hemiLight = new THREE.HemisphereLight('#b0e1f8', '#72a3d4', 0.85);
    const clipStore = new ClipmapDataStore(gfx);
    const snowVfx = new SnowVfx(gfx, scene, dirLight, hemiLight, shared.sharedUniforms, clipStore);
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.25, 750);
    const win = new TrailWindow(3091, 'blizzard-ridge');
    const mf = new MountainField(win);
    mf.setWorldSeed(3091);

    try {
      const groundY = mf.evaluateHeight(0, 0);
      camera.position.set(0, groundY + 6, 8);
      camera.lookAt(0, groundY + 2, -20);
      camera.updateMatrixWorld();

      let evalCalls = 0;
      const origEval = mf.evaluateHeight.bind(mf);
      mf.evaluateHeight = (wx: number, wz: number, spines?: readonly unknown[]) => {
        evalCalls++;
        return origEval(wx, wz, spines as never);
      };

      const storm = makeWeatherState({
        activeStageId: 'blizzard-ridge',
        mountainField: mf,
        currSkier: { posX: 0, posY: groundY, posZ: 0, groundY },
        activeWeather: {
          profileId: 'weather_blizzard',
          blizzardEnabled: true,
          blizzardIntensity: 1,
          snowParticleCount: 240,
          windLateral: 12,
          blizzardDim: 0.35,
        },
      });

      // Cold boot (L0 uninitialized): falls back to evaluateHeight cleanly
      snowVfx.sync(storm, camera, 1 / 60);
      expect(evalCalls).toBe(snowVfx.spindriftMesh.count);
      expect(snowVfx.spindriftMesh.count).toBe(MAX_SPINDRIFT_PARTICLES);

      // Fully warm & refine L0 around (0, 0)
      for (let step = 0; step < 120 && clipStore.getUnrefinedRowCount(0) > 0; step++) {
        clipStore.update(mf, 0, groundY, 0, null, 50);
      }
      expect(clipStore.getUnrefinedRowCount(0)).toBe(0);

      // Sync with refined L0 mirror via deferred spindrift after clipmapStore.update(): 0 evaluateHeight calls!
      evalCalls = 0;
      snowVfx.sync(storm, camera, 1 / 60, true);
      clipStore.update(mf, 0, groundY, 0, null, 5);
      snowVfx.flushDeferredSpindrift(storm);
      expect(evalCalls).toBe(0);

      const mat = new THREE.Matrix4();
      for (let i = 0; i < snowVfx.spindriftMesh.count; i++) {
        snowVfx.spindriftMesh.getMatrixAt(i, mat);
        const hover = mat.elements[13]! - origEval(mat.elements[12]!, mat.elements[14]!);
        expect(hover).toBeGreaterThanOrEqual(0.24);
        expect(hover).toBeLessThanOrEqual(1.41);
      }
    } finally {
      snowVfx.dispose();
      clipStore.reset();
      tracker.disposeAll();
    }
  });
});
