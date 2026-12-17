import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { decodeRgbaPng } from '../../../../scripts/importSpriteStrip';
import {
  createInactiveAirliftState,
  createInactiveCampaignState,
  createSurfaceSample,
  type ReadonlySimState,
} from '../../../sim/contracts';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import {
  CLOUD_SPRITE_RECTS,
  CLOUD_SPRITE_SHEET_HEIGHT,
  CLOUD_SPRITE_SHEET_WIDTH,
  CLOUD_TOTAL_DENSITY,
  CLOUD_TYPE_PROPORTIONS,
  createFolkSkyTextures,
  drawFolkSkyClouds,
  FOLK_SKY_TEX_HEIGHT,
  FOLK_SKY_TEX_WIDTH,
  selectCloudClustersForSky,
} from '../models/folkSkyTextures';
import {
  computeStarTierOccupancies,
  SkyDome,
  STAR_TOTAL_DENSITY,
  STAR_TYPE_PROPORTIONS,
} from '../skyDome';
import { SnowVfx } from '../snowVfx';
import { createSharedToonMaterials } from '../toonMaterials';

function createRecordingCanvas2DContext(): CanvasRenderingContext2D {
  const noopGradient = { addColorStop: () => undefined };
  const target: Record<string, unknown> = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineJoin: 'round',
    lineCap: 'round',
    createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => {
      for (const n of [x0, y0, x1, y1]) {
        expect(Number.isFinite(n)).toBe(true);
      }
      return noopGradient;
    },
  };
  return new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return obj[prop as string];
      return (...args: unknown[]) => {
        for (const arg of args) {
          if (typeof arg === 'number') {
            expect(Number.isFinite(arg)).toBe(true);
          }
        }
        return undefined;
      };
    },
  }) as unknown as CanvasRenderingContext2D;
}

function createCloudArcRecordingContext(): {
  ctx: CanvasRenderingContext2D;
  arcCcwCalls: boolean[];
  getFillCount: () => number;
} {
  const arcCcwCalls: boolean[] = [];
  let fillCount = 0;
  const baseCtx = createRecordingCanvas2DContext();
  const ctx = new Proxy(baseCtx, {
    get(target, prop, receiver) {
      if (prop === 'arc') {
        return (x: number, y: number, r: number, a0: number, a1: number, ccw?: boolean) => {
          expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(r)).toBe(true);
          expect(Number.isFinite(a0) && Number.isFinite(a1)).toBe(true);
          arcCcwCalls.push(Boolean(ccw));
        };
      }
      if (prop === 'fill') {
        return () => {
          fillCount += 1;
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as CanvasRenderingContext2D;
  return { ctx, arcCcwCalls, getFillCount: () => fillCount };
}

function makeSkySimState(sunsetProgress: number, stageId: 'sunny-blue' | 'powder-bowl' = 'sunny-blue'): ReadonlySimState {
  return {
    tickCount: 120,
    worldGeneration: 0,
    elapsedSec: 3.5,
    distanceM: 400,
    paused: false,
    gameMode: 'sunset',
    livesRemaining: 3,
    gameOver: false,
    clockEnabled: true,
    timeRemainingSec: 40,
    maxTimeSec: 90,
    clockDrainRate: 1,
    sunsetProgress,
    campaign: createInactiveCampaignState(),
    skierId: 'skier_fox',
    skierState: 'skiing',
    prevSkier: {
      posX: 0,
      posY: 10,
      posZ: -30,
      velX: 0,
      velY: 0,
      velZ: -12,
      headingRad: 0,
      carveAngleRad: 0,
      pitchRad: 0,
      speed: 12,
      groundY: 10,
      normalX: 0,
      normalY: 1,
      normalZ: 0,
      grounded: true,
      braking: false,
      walking: false,
      walkPhaseRad: 0,
    },
    currSkier: {
      posX: 0,
      posY: 10,
      posZ: -30,
      velX: 0,
      velY: 0,
      velZ: -12,
      headingRad: 0,
      carveAngleRad: 0,
      pitchRad: 0,
      speed: 12,
      groundY: 10,
      normalX: 0,
      normalY: 1,
      normalZ: 0,
      grounded: true,
      braking: false,
      walking: false,
      walkPhaseRad: 0,
    },
    surfaceSample: { ...createSurfaceSample(), groundY: 10, valid: true },
    wipeoutTimerSec: 0,
    wipeoutDurationSec: 1.2,
    invulnerableTimerSec: 0,
    invulnerableDurationSec: 1.5,
    airlift: createInactiveAirliftState(),
    prevCamera: {
      posX: 0,
      posY: 16,
      posZ: -16,
      lookAtX: 0,
      lookAtY: 10,
      lookAtZ: -38,
      rollRad: 0,
      minHorizontalFovDeg: 72,
      speedFovBoostDeg: 0,
    },
    currCamera: {
      posX: 0,
      posY: 16,
      posZ: -16,
      lookAtX: 0,
      lookAtY: 10,
      lookAtZ: -38,
      rollRad: 0,
      minHorizontalFovDeg: 72,
      speedFovBoostDeg: 0,
    },
    score: 0,
    goldenGlowRemainingSec: 0,
    goldenGlowDurationSec: 6,
    carriedCount: 0,
    maxCarryCapacity: 12,
    carriedPresentDefIds: [],
    carriedPresentPoints: new Int32Array(0),
    carriedPresentTimeSec: new Int16Array(0),
    carriedPresentGlowing: new Uint8Array(0),
    pendingDeliveryPoints: 0,
    pendingDeliveryTimeSec: 0,
    deliveredTotal: 0,
    goldenPickupsTotal: 0,
    activeStageId: stageId,
    activeWeather: {
      profileId: 'weather_sunny',
      blizzardEnabled: false,
      blizzardIntensity: 0,
      snowParticleCount: 24,
      windLateral: 1,
      fogDistanceM: 145,
      blizzardDim: 0,
    },
    trailWindow: {} as ReadonlySimState['trailWindow'],
    mountainField: {} as ReadonlySimState['mountainField'],
    rebase: { rebaseCount: 0, offsetX: 0, offsetY: 0, offsetZ: 0, lastDeltaX: 0, lastDeltaY: 0, lastDeltaZ: 0 },
    entities: {} as ReadonlySimState['entities'],
    debugDraw: {} as ReadonlySimState['debugDraw'],
  };
}

describe('Folk-Art SkyDome & Day-to-Night Progression', () => {
  it('paints procedural cloud panoramas with strictly finite coordinates and consistent clockwise union winding', () => {
    expect(FOLK_SKY_TEX_WIDTH).toBe(4096);
    expect(FOLK_SKY_TEX_HEIGHT).toBe(1024);

    const cloudArcCcwCalls: boolean[] = [];
    const baseCloudCtx = createRecordingCanvas2DContext();
    const recordingCloudCtx = new Proxy(baseCloudCtx, {
      get(target, prop, receiver) {
        if (prop === 'arc') {
          return (x: number, y: number, r: number, a0: number, a1: number, ccw?: boolean) => {
            expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(r)).toBe(true);
            expect(Number.isFinite(a0) && Number.isFinite(a1)).toBe(true);
            cloudArcCcwCalls.push(Boolean(ccw));
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as CanvasRenderingContext2D;

    expect(() => drawFolkSkyClouds(recordingCloudCtx)).not.toThrow();
    expect(cloudArcCcwCalls.length).toBeGreaterThan(0);
    expect(cloudArcCcwCalls.every((ccw) => ccw === false)).toBe(true);
  });

  it('wires panoramic RepeatWrapping sky cloud texture, right-to-left drift, and dense starfield uniforms with 0 leaks (no separate wind-swirl ribbons)', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();

    const skyDome = new SkyDome(gfx, scene);
    const u = skyDome.uniforms;

    expect(u.uCloudTex.value.wrapS).toBe(THREE.RepeatWrapping);
    expect(u.uCloudTex.value.wrapT).toBe(THREE.ClampToEdgeWrapping);
    expect(u.uCloudTex.value.generateMipmaps).toBe(false);
    expect(u.uCloudTex.value.minFilter).toBe(THREE.LinearFilter);
    expect(u.uCloudTex.value.premultiplyAlpha).toBe(true);
    expect(u.uCloudTex.value.colorSpace).toBe(THREE.NoColorSpace);
    expect('uSwirlTex' in u).toBe(false);

    expect(u.uCloudDriftSpeed.value).toBeGreaterThan(0);
    const [expectedOcc0, expectedOcc1, expectedOcc2] = computeStarTierOccupancies();
    expect(u.uStarTierOccupancy.value.x).toBeCloseTo(expectedOcc0, 6);
    expect(u.uStarTierOccupancy.value.y).toBeCloseTo(expectedOcc1, 6);
    expect(u.uStarTierOccupancy.value.z).toBeCloseTo(expectedOcc2, 6);
    expect(skyDome.material.fragmentShader).not.toContain('uSwirlTex');
    expect(skyDome.material.fragmentShader).toContain('uniform vec3 uStarTierOccupancy;');
    expect(skyDome.material.fragmentShader).toContain('occRoll');
    expect(skyDome.material.fragmentShader).toContain(
      'fract(baseU * 2.0 + 0.5 + uSkyTime * uCloudDriftSpeed)',
    );
    expect(skyDome.material.fragmentShader).toContain('cloudSample.rgb / cloudSample.a');
    expect(skyDome.material.fragmentShader).toContain('smoothstep(-0.16, 0.07, elev)');
    expect(skyDome.material.fragmentShader).toContain('(lat + 0.2443461) / 0.78539816');
    expect(skyDome.material.fragmentShader).toContain('evalStarTier(baseU, lat, 30.0');
    expect(skyDome.material.fragmentShader).toContain('evalStarTier(baseU, lat, 52.0');
    expect(skyDome.material.fragmentShader).toContain('evalStarTier(baseU, lat, 96.0');

    const cam = new THREE.PerspectiveCamera(60, 1.6, 0.25, 500);
    cam.position.set(12, 24, -40);
    skyDome.sync(
      cam,
      new THREE.Color('#d1eefc'),
      new THREE.Color('#b0e1f8'),
      new THREE.Color('#3e9fe0'),
      new THREE.Color('#fff6d6'),
      0.3,
      0.5,
      -0.8,
      0,
      0.72,
      14.5,
    );

    expect(u.uNightProgress.value).toBeCloseTo(0.72, 5);
    expect(u.uSkyTime.value).toBeCloseTo(14.5, 5);
    expect(tracker.checkLeaks(0, true, scene).totalLeaks).toBe(0);

    skyDome.dispose();
    tracker.disposeAll();
    const stats = tracker.getStats();
    expect(stats.activeObjects).toBe(0);
    expect(stats.activeTextures + stats.cachedTextures).toBe(0);
    expect(stats.activeMaterials + stats.cachedMaterials).toBe(0);
    expect(stats.activeGeometries + stats.cachedGeometries).toBe(0);
  });

  it('transitions daytime cerulean -> violet twilight -> starry midnight sky colors smoothly', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const scene = new THREE.Scene();
    const dirLight = new THREE.DirectionalLight('#fff6d6', 1.15);
    const hemiLight = new THREE.HemisphereLight('#b0e1f8', '#90c2f9', 0.85);
    const snowVfx = new SnowVfx(gfx, scene, dirLight, hemiLight, shared.sharedUniforms);
    const camera = new THREE.PerspectiveCamera(60, 1.6, 0.2, 500);

    // 1. Sunny daytime cerulean with paler horizon
    const dayState = makeSkySimState(0);
    for (let i = 0; i < 45; i++) {
      snowVfx.sync(dayState, camera, 1 / 30);
    }
    const dayTopLum = snowVfx.skyTopColor.r + snowVfx.skyTopColor.g + snowVfx.skyTopColor.b;
    const dayBotLum = snowVfx.skyBottomColor.r + snowVfx.skyBottomColor.g + snowVfx.skyBottomColor.b;
    expect(dayBotLum).toBeGreaterThan(dayTopLum);
    expect(snowVfx.skyTopColor.b).toBeGreaterThan(snowVfx.skyTopColor.r);

    // 2. Violet twilight mid-run
    const twilightState = makeSkySimState(0.44);
    for (let i = 0; i < 45; i++) {
      snowVfx.sync(twilightState, camera, 1 / 30);
    }
    const twiTopLum = snowVfx.skyTopColor.r + snowVfx.skyTopColor.g + snowVfx.skyTopColor.b;
    expect(twiTopLum).toBeLessThan(dayTopLum);
    expect(snowVfx.skyBottomColor.b).toBeGreaterThan(snowVfx.skyBottomColor.g);

    // 3. Deep starry midnight sky
    const nightState = makeSkySimState(1.0);
    for (let i = 0; i < 50; i++) {
      snowVfx.sync(nightState, camera, 1 / 30);
    }
    const nightTopLum = snowVfx.skyTopColor.r + snowVfx.skyTopColor.g + snowVfx.skyTopColor.b;
    const nightBotLum = snowVfx.skyBottomColor.r + snowVfx.skyBottomColor.g + snowVfx.skyBottomColor.b;
    expect(nightTopLum).toBeLessThan(twiTopLum * 0.45);
    expect(nightBotLum).toBeLessThan(dayBotLum * 0.2);
    expect(snowVfx.skyTopColor.b).toBeGreaterThan(snowVfx.skyTopColor.r);

    tracker.disposeAll();
  });

  it('reduces default star density by 50% and scales per-tier star occupancies cleanly from tuning constants', () => {
    expect(STAR_TOTAL_DENSITY).toBe(0.5);

    const tierCells = [3600, 10816, 36864] as const;
    const estimateTotalStars = (occ: readonly [number, number, number]): number =>
      occ[0] * tierCells[0] + occ[1] * tierCells[1] + occ[2] * tierCells[2];

    const fullOcc = computeStarTierOccupancies(1.0);
    const halfOcc = computeStarTierOccupancies(0.5);
    const defaultOcc = computeStarTierOccupancies();

    expect(defaultOcc).toEqual(halfOcc);
    expect(estimateTotalStars(halfOcc)).toBeCloseTo(estimateTotalStars(fullOcc) * 0.5, 4);

    const noHero = computeStarTierOccupancies(STAR_TOTAL_DENSITY, {
      ...STAR_TYPE_PROPORTIONS,
      heroFolk: 0,
    });
    expect(noHero[0]).toBe(0);
    expect(noHero[1]).toBeGreaterThan(0);
    expect(noHero[2]).toBeGreaterThan(0);

    const noSparkle = computeStarTierOccupancies(STAR_TOTAL_DENSITY, {
      ...STAR_TYPE_PROPORTIONS,
      sparkleBurst: 0,
    });
    expect(noSparkle[0]).toBeGreaterThan(0);
    expect(noSparkle[1]).toBe(0);
    expect(noSparkle[2]).toBeGreaterThan(0);

    const noPinpoint = computeStarTierOccupancies(STAR_TOTAL_DENSITY, {
      ...STAR_TYPE_PROPORTIONS,
      pinpointDot: 0,
    });
    expect(noPinpoint[0]).toBeGreaterThan(0);
    expect(noPinpoint[1]).toBeGreaterThan(0);
    expect(noPinpoint[2]).toBe(0);

    expect(computeStarTierOccupancies(0)).toEqual([0, 0, 0]);
    expect(
      computeStarTierOccupancies(1.0, { heroFolk: 0, sparkleBurst: 0, pinpointDot: 0 }),
    ).toEqual([0, 0, 0]);
  });

  it('apportions extracted cloud types from density and proportion constants while preserving clockwise winding and painter order', () => {
    expect(CLOUD_TOTAL_DENSITY).toBe(1.0);

    const defaultClouds = selectCloudClustersForSky();
    expect(defaultClouds).toHaveLength(9);
    expect(defaultClouds.filter((c) => c.cloudType === 'wispyCurl')).toHaveLength(3);
    expect(defaultClouds.filter((c) => c.cloudType === 'puffyCumulus')).toHaveLength(3);
    expect(defaultClouds.filter((c) => c.cloudType === 'layeredWave')).toHaveLength(3);

    const verifyPainterOrder = (clusters: ReturnType<typeof selectCloudClustersForSky>): void => {
      let seenFront = false;
      for (const c of clusters) {
        if (c.variant === 'back') {
          expect(seenFront).toBe(false);
        } else {
          seenFront = true;
        }
      }
    };
    const verifyClusterBounds = (clusters: ReturnType<typeof selectCloudClustersForSky>): void => {
      for (const cluster of clusters) {
        expect(Number.isFinite(cluster.cx) && cluster.cx >= 0 && cluster.cx < 2048).toBe(true);
        expect(Number.isFinite(cluster.baseY) && cluster.baseY >= 150 && cluster.baseY <= 420).toBe(
          true,
        );
        expect(Number.isFinite(cluster.halfWidth) && cluster.halfWidth > 0).toBe(true);
        expect(Number.isFinite(cluster.height) && cluster.height > 0).toBe(true);
        expect(cluster.baseY - cluster.height).toBeGreaterThanOrEqual(80);
        const expectedAspect = CLOUD_SPRITE_RECTS[cluster.cloudType].aspect;
        expect((cluster.halfWidth * 2) / cluster.height).toBeCloseTo(expectedAspect, 5);
      }
    };

    verifyPainterOrder(defaultClouds);
    verifyClusterBounds(defaultClouds);

    const sparseClouds = selectCloudClustersForSky(0.5);
    expect(sparseClouds.length).toBeLessThan(defaultClouds.length);
    expect(sparseClouds).toHaveLength(5);
    verifyPainterOrder(sparseClouds);
    verifyClusterBounds(sparseClouds);

    const denseClouds = selectCloudClustersForSky(1.6);
    expect(denseClouds.length).toBeGreaterThan(defaultClouds.length);
    expect(denseClouds).toHaveLength(14);
    verifyPainterOrder(denseClouds);
    verifyClusterBounds(denseClouds);

    expect(
      selectCloudClustersForSky(1.0, { ...CLOUD_TYPE_PROPORTIONS, wispyCurl: 0 }).filter(
        (c) => c.cloudType === 'wispyCurl',
      ),
    ).toHaveLength(0);
    expect(
      selectCloudClustersForSky(1.0, { ...CLOUD_TYPE_PROPORTIONS, puffyCumulus: 0 }).filter(
        (c) => c.cloudType === 'puffyCumulus',
      ),
    ).toHaveLength(0);
    expect(
      selectCloudClustersForSky(1.0, { ...CLOUD_TYPE_PROPORTIONS, layeredWave: 0 }).filter(
        (c) => c.cloudType === 'layeredWave',
      ),
    ).toHaveLength(0);
    expect(selectCloudClustersForSky(0)).toEqual([]);
    expect(
      selectCloudClustersForSky(1.0, { wispyCurl: 0, puffyCumulus: 0, layeredWave: 0 }),
    ).toEqual([]);

    // Procedural fallback mode across densities
    const cloudCounts: number[] = [];
    for (const density of [0, 0.5, 1.0, 1.6]) {
      const rec = createCloudArcRecordingContext();
      expect(() => drawFolkSkyClouds(rec.ctx, density)).not.toThrow();
      expect(rec.arcCcwCalls.every((ccw) => ccw === false)).toBe(true);
      cloudCounts.push(rec.getFillCount());
    }
    expect(cloudCounts[0]).toBe(0);
    expect(cloudCounts[1]!).toBeLessThan(cloudCounts[2]!);
    expect(cloudCounts[2]!).toBeLessThan(cloudCounts[3]!);

    const customCloudRec = createCloudArcRecordingContext();
    expect(() =>
      drawFolkSkyClouds(customCloudRec.ctx, 0.75, { ...CLOUD_TYPE_PROPORTIONS, wispyCurl: 0 }),
    ).not.toThrow();
    expect(customCloudRec.arcCcwCalls.length).toBeGreaterThan(0);
    expect(customCloudRec.arcCcwCalls.every((ccw) => ccw === false)).toBe(true);

    // Sprite mode across densities (including horizontal wrap-seam duplication)
    const fakeSprite = {} as CanvasImageSource;
    const validRectKeys = new Set(
      Object.values(CLOUD_SPRITE_RECTS).map((r) => `${r.sx},${r.sy},${r.sw},${r.sh}`),
    );
    const spriteDrawCounts: number[] = [];
    for (const density of [0, 0.5, 1.0, 1.6]) {
      const drawImageCalls: Array<[number, number, number, number, number, number, number, number]> = [];
      const baseCtx = createRecordingCanvas2DContext();
      const spriteCtx = new Proxy(baseCtx, {
        get(target, prop, receiver) {
          if (prop === 'drawImage') {
            return (
              _img: unknown,
              sx: number,
              sy: number,
              sw: number,
              sh: number,
              dx: number,
              dy: number,
              dw: number,
              dh: number,
            ) => {
              drawImageCalls.push([sx, sy, sw, sh, dx, dy, dw, dh]);
              expect(validRectKeys.has(`${sx},${sy},${sw},${sh}`)).toBe(true);
              expect(dw).toBeGreaterThan(0);
              expect(dh).toBeGreaterThan(0);
              expect(Math.abs(dw / dh - sw / sh)).toBeLessThan(1e-5);
            };
          }
          return Reflect.get(target, prop, receiver);
        },
      }) as CanvasRenderingContext2D;

      expect(() =>
        drawFolkSkyClouds(spriteCtx, density, CLOUD_TYPE_PROPORTIONS, fakeSprite),
      ).not.toThrow();
      spriteDrawCounts.push(drawImageCalls.length);
      if (density === 1.0) {
        // 9 clouds + wrap-edge duplicate for cx=1985 across x=0/2048 seam
        expect(drawImageCalls.length).toBeGreaterThanOrEqual(10);
      }
    }
    expect(spriteDrawCounts[0]).toBe(0);
    expect(spriteDrawCounts[1]!).toBeLessThan(spriteDrawCounts[2]!);
    expect(spriteDrawCounts[2]!).toBeLessThan(spriteDrawCounts[3]!);
  });

  it('validates cloudSprites.png dimensions, disjoint CLOUD_SPRITE_RECTS, clean transparent margins, and transparent gutters', () => {
    const pngPath = path.resolve(__dirname, '..', 'assets', 'cloudSprites.png');
    expect(fs.existsSync(pngPath)).toBe(true);
    const pngBytes = fs.readFileSync(pngPath);
    expect(pngBytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(pngBytes.subarray(12, 16).toString('ascii')).toBe('IHDR');
    expect(pngBytes.readUInt32BE(16)).toBe(CLOUD_SPRITE_SHEET_WIDTH);
    expect(pngBytes.readUInt32BE(20)).toBe(CLOUD_SPRITE_SHEET_HEIGHT);
    expect(pngBytes[24]).toBe(8);
    expect(pngBytes[25]).toBe(6);

    const rectList = Object.entries(CLOUD_SPRITE_RECTS);
    expect(rectList).toHaveLength(3);
    for (const [name, rect] of rectList) {
      expect(rect.sx, `${name} sx`).toBeGreaterThanOrEqual(0);
      expect(rect.sy, `${name} sy`).toBeGreaterThanOrEqual(0);
      expect(rect.sw, `${name} sw`).toBeGreaterThan(0);
      expect(rect.sh, `${name} sh`).toBeGreaterThan(0);
      expect(rect.sx + rect.sw, `${name} right bound`).toBeLessThanOrEqual(CLOUD_SPRITE_SHEET_WIDTH);
      expect(rect.sy + rect.sh, `${name} bottom bound`).toBeLessThanOrEqual(CLOUD_SPRITE_SHEET_HEIGHT);
      expect(rect.aspect).toBe(rect.sw / rect.sh);
    }

    for (let i = 0; i < rectList.length; i++) {
      const [nameA, a] = rectList[i]!;
      for (let j = i + 1; j < rectList.length; j++) {
        const [nameB, b] = rectList[j]!;
        const xGap = Math.max(b.sx - (a.sx + a.sw), a.sx - (b.sx + b.sw));
        expect(xGap, `horizontal gutter between ${nameA} and ${nameB}`).toBeGreaterThanOrEqual(20);
      }
    }

    const decoded = decodeRgbaPng(pngBytes);
    expect(decoded.width).toBe(CLOUD_SPRITE_SHEET_WIDTH);
    expect(decoded.height).toBe(CLOUD_SPRITE_SHEET_HEIGHT);

    for (const [name, rect] of rectList) {
      let opaqueCount = 0;
      for (let y = rect.sy; y < rect.sy + rect.sh; y++) {
        for (let x = rect.sx; x < rect.sx + rect.sw; x++) {
          const alpha = decoded.rgba[(y * decoded.width + x) * 4 + 3]!;
          if (alpha >= 240) {
            opaqueCount++;
          }
          const inOuterMargin =
            x < rect.sx + 2 ||
            x >= rect.sx + rect.sw - 2 ||
            y < rect.sy + 2 ||
            y >= rect.sy + rect.sh - 2;
          if (inOuterMargin) {
            expect(alpha, `${name} outer 2px margin pixel (${x},${y}) must be transparent`).toBe(0);
          }
        }
      }
      expect(opaqueCount, `${name} opaque pixel count`).toBeGreaterThan(5000);
    }

    const insideAnyRect = (x: number, y: number): boolean => {
      for (const [, r] of rectList) {
        if (x >= r.sx && x < r.sx + r.sw && y >= r.sy && y < r.sy + r.sh) {
          return true;
        }
      }
      return false;
    };

    let nonZeroGutterPixels = 0;
    for (let y = 0; y < decoded.height; y++) {
      for (let x = 0; x < decoded.width; x++) {
        if (insideAnyRect(x, y)) continue;
        const alpha = decoded.rgba[(y * decoded.width + x) * 4 + 3]!;
        if (alpha !== 0) {
          nonZeroGutterPixels++;
        }
      }
    }
    expect(nonZeroGutterPixels).toBe(0);
  });

  it('draws procedural fallback sky textures synchronously and upgrades cloudTex asynchronously once cloudSprites.png decodes', () => {
    const drawImageCalls: Array<[number, number, number, number, number, number, number, number]> = [];
    const createdCanvases: Array<{ width: number; height: number; getContext: (kind: string) => unknown }> = [];

    const baseCtx = createRecordingCanvas2DContext();
    const mockCtx = new Proxy(baseCtx, {
      get(target, prop, receiver) {
        if (prop === 'drawImage') {
          return (
            _img: unknown,
            sx: number,
            sy: number,
            sw: number,
            sh: number,
            dx: number,
            dy: number,
            dw: number,
            dh: number,
          ) => {
            drawImageCalls.push([sx, sy, sw, sh, dx, dy, dw, dh]);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    interface MockImageInstance {
      decoding: string;
      src: string;
      naturalWidth: number;
      naturalHeight: number;
      width: number;
      height: number;
      onload: (() => void) | null;
      onerror: (() => void) | null;
    }
    const createdImages: MockImageInstance[] = [];
    class MockImage implements MockImageInstance {
      decoding = '';
      src = '';
      naturalWidth = 0;
      naturalHeight = 0;
      width = 0;
      height = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        createdImages.push(this);
      }
    }

    const hadDocument = 'document' in globalThis;
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const hadImage = 'Image' in globalThis;
    const prevImage = (globalThis as Record<string, unknown>).Image;

    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => {
        if (tag !== 'canvas') return {};
        const c = {
          width: 0,
          height: 0,
          getContext: (kind: string) => (kind === '2d' ? mockCtx : null),
        };
        createdCanvases.push(c);
        return c;
      },
    };
    (globalThis as Record<string, unknown>).Image = MockImage;

    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    try {
      const { cloudTex } = createFolkSkyTextures(gfx);
      expect(cloudTex.name).toBe('FolkSkyCloudsTex');
      expect(cloudTex.wrapS).toBe(THREE.RepeatWrapping);
      expect(cloudTex.wrapT).toBe(THREE.ClampToEdgeWrapping);
      expect(cloudTex.premultiplyAlpha).toBe(true);
      expect(cloudTex.colorSpace).toBe(THREE.NoColorSpace);
      expect(cloudTex.generateMipmaps).toBe(false);
      expect(createdCanvases).toHaveLength(1);
      expect(createdCanvases[0]!.width).toBe(FOLK_SKY_TEX_WIDTH);
      expect(createdCanvases[0]!.height).toBe(FOLK_SKY_TEX_HEIGHT);

      expect(createdImages).toHaveLength(1);
      const cloudImg = createdImages[0]!;
      expect(cloudImg.src).toContain('cloudSprites');
      expect(drawImageCalls).toHaveLength(0);

      // Mismatched dimensions must be ignored cleanly
      const versionBeforeMismatch = cloudTex.version;
      cloudImg.naturalWidth = 512;
      cloudImg.naturalHeight = 128;
      cloudImg.onload?.();
      expect(drawImageCalls).toHaveLength(0);
      expect(cloudTex.version).toBe(versionBeforeMismatch);

      // Valid 1024x256 sheet triggers sprite redraw and bumps cloudTex.version
      cloudImg.naturalWidth = CLOUD_SPRITE_SHEET_WIDTH;
      cloudImg.naturalHeight = CLOUD_SPRITE_SHEET_HEIGHT;
      cloudImg.onload?.();
      expect(drawImageCalls.length).toBeGreaterThanOrEqual(10);
      expect(cloudTex.version).toBeGreaterThan(versionBeforeMismatch);

      // Disposed texture ignores late onload callbacks
      tracker.disposeAll();
      drawImageCalls.length = 0;
      cloudImg.onload?.();
      expect(drawImageCalls).toHaveLength(0);
    } finally {
      tracker.disposeAll();
      if (hadDocument) {
        (globalThis as Record<string, unknown>).document = prevDocument;
      } else {
        Reflect.deleteProperty(globalThis, 'document');
      }
      if (hadImage) {
        (globalThis as Record<string, unknown>).Image = prevImage;
      } else {
        Reflect.deleteProperty(globalThis, 'Image');
      }
    }
  });
});
