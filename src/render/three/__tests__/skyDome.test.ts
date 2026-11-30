import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  createInactiveAirliftState,
  createSurfaceSample,
  type ReadonlySimState,
} from '../../../sim/contracts';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import {
  drawFolkSkyClouds,
  drawFolkSkySwirls,
  FOLK_SKY_TEX_HEIGHT,
  FOLK_SKY_TEX_WIDTH,
} from '../models/folkSkyTextures';
import { SkyDome } from '../skyDome';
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

function makeSkySimState(sunsetProgress: number, stageId: 'sunny-blue' | 'powder-bowl' = 'sunny-blue'): ReadonlySimState {
  return {
    tickCount: 120,
    elapsedSec: 3.5,
    distanceM: 400,
    paused: false,
    gameMode: 'sunset',
    livesRemaining: 3,
    gameOver: false,
    clockEnabled: true,
    timeRemainingSec: 40,
    maxTimeSec: 90,
    sunsetProgress,
    skierId: 'skier_alpine',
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
    highCombo: 0,
    comboCount: 0,
    comboMultiplier: 1,
    comboTimerSec: 0,
    comboDurationSec: 8,
    carriedCount: 0,
    maxCarryCapacity: 12,
    carriedPresentDefIds: [],
    deliveredTotal: 0,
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
  it('paints procedural cloud and swirl panoramas with strictly finite coordinates and consistent clockwise union winding', () => {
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

    const swirlCtx = createRecordingCanvas2DContext();
    expect(() => drawFolkSkySwirls(swirlCtx)).not.toThrow();
  });

  it('wires panoramic RepeatWrapping sky textures, downhill cloud/swirl coverage, right-to-left breeze drift, and dense starfield uniforms with 0 leaks', () => {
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

    expect(u.uSwirlTex.value.wrapS).toBe(THREE.RepeatWrapping);
    expect(u.uSwirlTex.value.wrapT).toBe(THREE.ClampToEdgeWrapping);
    expect(u.uSwirlTex.value.generateMipmaps).toBe(false);
    expect(u.uSwirlTex.value.minFilter).toBe(THREE.LinearFilter);

    expect(u.uCloudDriftSpeed.value).toBeGreaterThan(0);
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
});
