import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  getAllPresents,
  getPresentDef,
  PRESENT_COMMON,
  PRESENT_TIERS,
} from '../../../content/presents';
import type { PresentTier } from '../../../content/types';
import { EventBus } from '../../../core/eventBus';
import { SkiSimulation } from '../../../sim/skiSimulation';
import type {
  MountainColumnOut,
  MountainSampleOut,
  ReadonlySimState,
  SimEvents,
  SpineView,
  TerrainFieldView,
  TerrainGridSampleOut,
} from '../../../sim/contracts';
import {
  createInactiveAirliftState,
  createInactiveCampaignState,
  createMountainColumnOut,
  createMountainSampleOut,
  createSurfaceSample,
  TERRAIN_FLAG_ON_PISTE,
} from '../../../sim/contracts';
import { BackpackStack } from '../backpackStack';
import { createBillboardQuadGeometry, createCylindricalBillboardMaterial } from '../billboardMaterial';
import { ContactShadows } from '../contactShadows';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { InstancePools, PRESENT_POOL_CAPACITIES } from '../instancePools';
import { createProceduralMeshAssets } from '../meshFactory';
import {
  buildBeveledBoxGeometry,
  buildBeveledCylinderGeometry,
  buildCurvedCylinderRibbonGeometry,
  buildFivePointStarGeometry,
  buildPresentGlowRingGeometry,
  buildPresentTierGeometry,
  buildRibbonLoopGeometry,
  computePresentGlowDistanceFade,
  createPresentGlowRingTexture,
  createPresentHaloTexture,
  createPresentModelAssets,
  createPresentSparkleTexture,
  DELUXE_HALOS_PER_PRESENT,
  DELUXE_SPARKLES_PER_PRESENT,
  drawPresentAtlas,
  evaluatePresentWorldPose,
  GOLDEN_GLOW_RINGS_PER_PRESENT,
  PRESENT_ATLAS_SIZE,
  PRESENT_ATLAS_TILES,
  PRESENT_GLOW_TEX_SIZE,
  PRESENT_GOLDEN_GLOW_SPIN_RAD_PER_SEC,
  PRESENT_VISUAL_METRICS,
} from '../models/presentModels';
import { createSmoothOutlineMaterial } from '../outlineShader';
import { ThreeRenderer } from '../renderer';
import type { SceneryProvider } from '../sceneryCellStreamer';
import { createCartoonSpriteAtlasTexture } from '../spriteAtlas';
import { createSharedToonMaterials } from '../toonMaterials';
import { TossedPresents } from '../tossedPresents';

interface RecordingCanvasState {
  readonly clipRects: Array<[number, number, number, number]>;
  saveDepth: number;
  unclippedPaintOps: number;
}

function createRecordingCanvas2DContext(): {
  ctx: CanvasRenderingContext2D;
  state: RecordingCanvasState;
} {
  const noopGradient = { addColorStop: () => undefined };
  const state: RecordingCanvasState = {
    clipRects: [],
    saveDepth: 0,
    unclippedPaintOps: 0,
  };
  let lastRect: [number, number, number, number] | null = null;
  const clipStack: Array<[number, number, number, number] | null> = [];
  let activeClip: [number, number, number, number] | null = null;

  const checkNums = (args: unknown[]): void => {
    for (const arg of args) {
      if (typeof arg === 'number') {
        expect(Number.isFinite(arg)).toBe(true);
      }
    }
  };

  const target: Record<string, unknown> = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineJoin: 'round',
    lineCap: 'round',
    createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => {
      checkNums([x0, y0, x1, y1]);
      return noopGradient;
    },
    save: () => {
      state.saveDepth++;
      clipStack.push(activeClip);
    },
    restore: () => {
      state.saveDepth--;
      expect(state.saveDepth).toBeGreaterThanOrEqual(0);
      activeClip = clipStack.pop() ?? null;
    },
    beginPath: () => {
      lastRect = null;
    },
    rect: (x: number, y: number, w: number, h: number) => {
      checkNums([x, y, w, h]);
      lastRect = [x, y, w, h];
    },
    clip: () => {
      if (lastRect) {
        activeClip = lastRect;
        state.clipRects.push(lastRect);
      }
    },
  };
  const ctx = new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return obj[prop as string];
      return (...args: unknown[]) => {
        checkNums(args);
        if (
          prop === 'fillRect' ||
          prop === 'strokeRect' ||
          prop === 'fill' ||
          prop === 'stroke'
        ) {
          if (!activeClip) {
            state.unclippedPaintOps++;
          }
        }
        return undefined;
      };
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, state };
}

function expandThreeShaderIncludes(source: string): string {
  const chunks = THREE.ShaderChunk as unknown as Record<string, string>;
  let result = source;
  for (let depth = 0; depth < 8; depth++) {
    const next = result.replace(/#include\s+<([\w_]+)>/g, (_m, name: string) => {
      return chunks[name] ?? `#include <${name}>`;
    });
    if (next === result) break;
    result = next;
  }
  return result;
}

function countBraceBalance(glsl: string): number {
  let depth = 0;
  for (let i = 0; i < glsl.length; i++) {
    if (glsl[i] === '{') depth++;
    else if (glsl[i] === '}') depth--;
    expect(depth).toBeGreaterThanOrEqual(0);
  }
  return depth;
}

function assertClosedOutwardGeometry(geo: THREE.BufferGeometry, expectMinYZero = false): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  const smooth = geo.getAttribute('aSmoothNormal') as THREE.BufferAttribute | undefined;

  expect(pos).toBeDefined();
  expect(norm).toBeDefined();
  expect(uv).toBeDefined();
  expect(geo.getIndex()).toBeNull();
  expect(pos.count).toBeGreaterThan(0);
  expect(pos.count % 3).toBe(0);
  expect(norm.count).toBe(pos.count);
  expect(uv.count).toBe(pos.count);

  let minY = Infinity;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    expect(Number.isFinite(x)).toBe(true);
    expect(Number.isFinite(y)).toBe(true);
    expect(Number.isFinite(z)).toBe(true);
    if (y < minY) minY = y;

    const nLen = Math.hypot(norm.getX(i), norm.getY(i), norm.getZ(i));
    expect(nLen).toBeCloseTo(1, 3);
    expect(uv.getX(i)).toBeGreaterThanOrEqual(-1e-6);
    expect(uv.getX(i)).toBeLessThanOrEqual(1 + 1e-6);
    expect(uv.getY(i)).toBeGreaterThanOrEqual(-1e-6);
    expect(uv.getY(i)).toBeLessThanOrEqual(1 + 1e-6);

    if (smooth) {
      const sLen = Math.hypot(smooth.getX(i), smooth.getY(i), smooth.getZ(i));
      expect(sLen).toBeCloseTo(1, 2);
    }
  }

  if (expectMinYZero) {
    expect(minY).toBeGreaterThanOrEqual(-0.02);
    expect(minY).toBeLessThanOrEqual(0.02);
  }

  let signedVolume6 = 0;
  for (let i = 0; i < pos.count; i += 3) {
    const ax = pos.getX(i);
    const ay = pos.getY(i);
    const az = pos.getZ(i);
    const bx = pos.getX(i + 1);
    const by = pos.getY(i + 1);
    const bz = pos.getZ(i + 1);
    const cx = pos.getX(i + 2);
    const cy = pos.getY(i + 2);
    const cz = pos.getZ(i + 2);

    const e1x = bx - ax;
    const e1y = by - ay;
    const e1z = bz - az;
    const e2x = cx - ax;
    const e2y = cy - ay;
    const e2z = cz - az;
    const crx = e1y * e2z - e1z * e2y;
    const cry = e1z * e2x - e1x * e2z;
    const crz = e1x * e2y - e1y * e2x;
    const area2 = Math.hypot(crx, cry, crz);
    expect(area2).toBeGreaterThan(1e-7);

    const nDot = (crx * norm.getX(i) + cry * norm.getY(i) + crz * norm.getZ(i)) / area2;
    expect(nDot).toBeGreaterThan(0.95);

    signedVolume6 +=
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx);
  }
  expect(signedVolume6).toBeGreaterThan(0);
}

function createPresentSimState(
  defIds: readonly string[],
  elapsedSec = 0,
  fogDistanceM = 180,
): ReadonlySimState {
  const dummySegment = {
    id: 1,
    slot: 'curr' as const,
    stageId: 'sunny-blue',
    seed: 1,
    length: 120,
    chunkLength: 30,
    chunkCount: 4,
    prevSegmentId: null,
    nextLeftId: null,
    nextRightId: null,
    fork: {
      hasFork: false,
      leftStageId: null,
      rightStageId: null,
      obstacleFreeStartS: 120,
      innerWallRampLength: 25,
      seamWorldX: 0,
      seamWorldY: 0,
      seamWorldZ: -120,
      seamYawRad: 0,
      seamNoseRadius: 1.5,
      isForkChild: false,
      forkSide: 'none' as const,
    },
    landmarks: [],
    getChunkBounds() {},
    sampleSpineFrame() {},
    evaluateSurfaceAtX() {},
    sampleSafeX: () => 0,
  };

  const evalSample = (wx: number, _wz: number, out: MountainSampleOut): MountainSampleOut => {
    Object.assign(out, createMountainSampleOut());
    out.onPiste = Math.abs(wx) <= 16;
    out.pisteWeight = out.onPiste ? 1 : 0;
    out.nearestSignedX = wx;
    out.nearestHalfWidth = 16;
    out.nearestStageId = 'sunny-blue';
    return out;
  };

  const mountainField: TerrainFieldView = {
    worldSeed: 1,
    fieldRevision: 1,
    dirtyRects: [],
    originOffsetX: 0,
    originOffsetY: 0,
    originOffsetZ: 0,
    stageIdTable: ['powder-bowl', 'sunny-blue', 'granite-gorge', 'icy-black', 'blizzard-ridge'],
    ackDirtyRects() {},
    collectSpinesInBounds(
      _minX: number,
      _maxX: number,
      _minZ: number,
      _maxZ: number,
      _padM: number,
      outSpines: SpineView[],
    ): void {
      outSpines.length = 0;
    },
    evaluateHeight: () => 0,
    evaluateColumn(_wx: number, _wz: number, out: MountainColumnOut): MountainColumnOut {
      Object.assign(out, createMountainColumnOut());
      out.onPiste = true;
      out.pisteWeight = 1;
      out.nearestStageId = 'sunny-blue';
      return out;
    },
    evaluate: evalSample,
    evaluateSample: evalSample,
    sampleColumnGrid(
      _originAbsX: number,
      _originAbsZ: number,
      cols: number,
      rows: number,
      _stepM: number,
      _blockOriginY: number,
      out: TerrainGridSampleOut,
    ): void {
      out.heights.fill(0);
      out.macroY.fill(0);
      for (let i = 0; i < cols * rows; i++) {
        out.normals[i * 3] = 0;
        out.normals[i * 3 + 1] = 1;
        out.normals[i * 3 + 2] = 0;
      }
      out.pisteWeight.fill(1);
      out.flags.fill(TERRAIN_FLAG_ON_PISTE);
    },
  };

  const n = defIds.length;
  const posX = new Float32Array(n);
  const posY = new Float32Array(n);
  const posZ = new Float32Array(n);
  const normalX = new Float32Array(n);
  const normalY = new Float32Array(n);
  const normalZ = new Float32Array(n);
  const bobPhase = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    posX[i] = (i - 2) * 3;
    posY[i] = 0;
    posZ[i] = -14 - i * 4;
    normalX[i] = i === 0 ? 0.25 : 0;
    normalY[i] = i === 0 ? 0.94 : 1;
    normalZ[i] = i === 0 ? 0.22 : 0;
    bobPhase[i] = 0.65 + i * 0.4;
  }

  return {
    tickCount: 1,
    worldGeneration: 0,
    elapsedSec,
    distanceM: 100,
    paused: false,
    gameMode: 'endless',
    gameOver: false,
    clockEnabled: false,
    timeRemainingSec: 0,
    maxTimeSec: 90,
    clockDrainRate: 1,
    sunsetProgress: 0,
    campaign: createInactiveCampaignState(),
    airlift: createInactiveAirliftState(),
    skierId: 'skier_fox',
    skierState: 'skiing',
    wipeoutTimerSec: 0,
    wipeoutDurationSec: 1.2,
    invulnerableTimerSec: 0,
    invulnerableDurationSec: 1.5,
    prevSkier: {
      posX: 0,
      posY: 0,
      posZ: 0,
      velX: 0,
      velY: 0,
      velZ: -12,
      speed: 12,
      headingRad: 0,
      carveAngleRad: 0.15,
      pitchRad: 0,
      normalX: 0,
      normalY: 1,
      normalZ: 0,
      grounded: true,
      braking: false,
      walking: false,
      groundY: 0,
      walkPhaseRad: 0,
    },
    currSkier: {
      posX: 0,
      posY: 0,
      posZ: 0,
      velX: 0,
      velY: 0,
      velZ: -12,
      speed: 12,
      headingRad: 0,
      carveAngleRad: 0.15,
      pitchRad: 0,
      normalX: 0,
      normalY: 1,
      normalZ: 0,
      grounded: true,
      braking: false,
      walking: false,
      groundY: 0,
      walkPhaseRad: 0,
    },
    surfaceSample: createSurfaceSample(),
    prevCamera: {
      posX: 0,
      posY: 4,
      posZ: 6,
      lookAtX: 0,
      lookAtY: 1,
      lookAtZ: -16,
      rollRad: 0,
      speedFovBoostDeg: 0,
      minHorizontalFovDeg: 66,
    },
    currCamera: {
      posX: 0,
      posY: 4,
      posZ: 6,
      lookAtX: 0,
      lookAtY: 1,
      lookAtZ: -16,
      rollRad: 0,
      speedFovBoostDeg: 0,
      minHorizontalFovDeg: 66,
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
    livesRemaining: 3,
    activeStageId: 'sunny-blue',
    activeWeather: {
      profileId: 'weather_sunny',
      blizzardEnabled: false,
      blizzardIntensity: 0,
      snowParticleCount: 24,
      windLateral: 1,
      fogDistanceM,
      blizzardDim: 0,
    },
    trailWindow: { prev: null, curr: dummySegment, nextLeft: null, nextRight: null },
    mountainField,
    rebase: { rebaseCount: 0, offsetX: 0, offsetY: 0, offsetZ: 0, lastDeltaX: 0, lastDeltaY: 0, lastDeltaZ: 0 },
    entities: {
      hazards: {
        count: 0,
        capacity: 1,
        defIds: [],
        segmentIds: new Int32Array(0),
        posX: new Float32Array(0),
        posY: new Float32Array(0),
        posZ: new Float32Array(0),
        normalX: new Float32Array(0),
        normalY: new Float32Array(0),
        normalZ: new Float32Array(0),
        yawRad: new Float32Array(0),
        scale: new Float32Array(0),
        radius: new Float32Array(0),
        height: new Float32Array(0),
        triggered: new Uint8Array(0),
      },
      presents: {
        count: n,
        capacity: Math.max(16, n),
        defIds: [...defIds],
        segmentIds: new Int32Array(n).fill(1),
        posX,
        posY,
        posZ,
        normalX,
        normalY,
        normalZ,
        bobPhase,
        collected: new Uint8Array(n),
      },
      tossedPresents: {
        count: 0,
        capacity: 8,
        defIds: [],
        prevPosX: new Float32Array(0),
        prevPosY: new Float32Array(0),
        prevPosZ: new Float32Array(0),
        posX: new Float32Array(0),
        posY: new Float32Array(0),
        posZ: new Float32Array(0),
        prevSpinRad: new Float32Array(0),
        spinRad: new Float32Array(0),
        progress: new Float32Array(0),
        kind: new Uint8Array(0),
      },
      deliveryZones: {
        count: 0,
        capacity: 1,
        defIds: [],
        segmentIds: new Int32Array(0),
        posX: new Float32Array(0),
        posY: new Float32Array(0),
        posZ: new Float32Array(0),
        yawRad: new Float32Array(0),
        radius: new Float32Array(0),
        deliveredCount: new Uint8Array(0),
        active: new Uint8Array(0),
        celebratingTimer: new Float32Array(0),
      },
      creatures: {
        count: 0,
        capacity: 1,
        defIds: [],
        segmentIds: new Int32Array(0),
        prevPosX: new Float32Array(0),
        prevPosY: new Float32Array(0),
        prevPosZ: new Float32Array(0),
        posX: new Float32Array(0),
        posY: new Float32Array(0),
        posZ: new Float32Array(0),
        normalX: new Float32Array(0),
        normalY: new Float32Array(0),
        normalZ: new Float32Array(0),
        prevHeadingRad: new Float32Array(0),
        headingRad: new Float32Array(0),
        groundY: new Float32Array(0),
        stateCode: new Uint8Array(0),
        stateTimer: new Float32Array(0),
        telegraphProgress: new Float32Array(0),
        radius: new Float32Array(0),
      },
      skiTracks: {
        count: 0,
        capacity: 1,
        head: 0,
        posX: new Float32Array(0),
        posY: new Float32Array(0),
        posZ: new Float32Array(0),
        normalX: new Float32Array(0),
        normalY: new Float32Array(0),
        normalZ: new Float32Array(0),
        rightX: new Float32Array(0),
        rightY: new Float32Array(0),
        rightZ: new Float32Array(0),
        ageSec: new Float32Array(0),
        grounded: new Uint8Array(0),
      },
      ramps: {
        count: 0,
        capacity: 1,
        defIds: [],
        segmentIds: new Int32Array(0),
        posX: new Float32Array(0),
        posY: new Float32Array(0),
        posZ: new Float32Array(0),
        yawRad: new Float32Array(0),
        pitchRad: new Float32Array(0),
        width: new Float32Array(0),
        length: new Float32Array(0),
        height: new Float32Array(0),
      },
      structures: {
        count: 0,
        capacity: 1,
        defIds: [],
        segmentIds: new Int32Array(0),
        posX: new Float32Array(0),
        posY: new Float32Array(0),
        posZ: new Float32Array(0),
        yawRad: new Float32Array(0),
        halfWidth: new Float32Array(0),
        halfDepth: new Float32Array(0),
        height: new Float32Array(0),
        skirtDepth: new Float32Array(0),
        boundingRadius: new Float32Array(0),
        lethalFlags: new Uint8Array(0),
        presentsDropped: new Uint8Array(0),
        speedRetention: new Float32Array(0),
      },
      slalomGates: {
        count: 0,
        capacity: 1,
        segmentIds: new Int32Array(0),
        posX: new Float32Array(0),
        posY: new Float32Array(0),
        posZ: new Float32Array(0),
        yawRad: new Float32Array(0),
        halfWidth: new Float32Array(0),
        colorCode: new Uint8Array(0),
        passed: new Uint8Array(0),
      },
    },
    debugDraw: {
      enabled: false,
      safePathPointCount: 0,
      safePathPoints: new Float32Array(0),
      safePathSegmentIds: new Int32Array(0),
      colliderCount: 0,
      colliderPositions: new Float32Array(0),
      colliderRadii: new Float32Array(0),
      colliderHeights: new Float32Array(0),
      colliderKinds: new Uint8Array(0),
      deliveryZoneCount: 0,
      deliveryPositions: new Float32Array(0),
      deliveryRadii: new Float32Array(0),
      forkCount: 0,
      forkApexPositions: new Float32Array(0),
      forkLeftTargets: new Float32Array(0),
      forkRightTargets: new Float32Array(0),
      forkNoseRadii: new Float32Array(0),
      chunkBoundaryCount: 0,
      chunkBoundaryLines: new Float32Array(0),
      skierPos: new Float32Array(3),
      skierNormal: new Float32Array([0, 1, 0]),
      skierDownhill: new Float32Array([0, 0, -1]),
      skierVelocity: new Float32Array(3),
    },
  };
}

const emptyScenery: SceneryProvider = {
  sceneryRevision: 1,
  forEachActiveScenery: () => {},
};

describe('5-tier collectible present models, shaders, animations, and Deluxe VFX', () => {
  it('paints the 1024x1024 present atlas cleanly and validates glow DataTextures', () => {
    const { ctx, state } = createRecordingCanvas2DContext();
    drawPresentAtlas(ctx);

    const tileList = Object.values(PRESENT_ATLAS_TILES);
    expect(tileList).toHaveLength(12);
    expect(state.saveDepth).toBe(0);
    expect(state.unclippedPaintOps).toBe(0);
    expect(state.clipRects).toHaveLength(tileList.length);
    for (const tile of tileList) {
      expect(state.clipRects).toContainEqual([tile.px, tile.py, tile.pw, tile.ph]);
    }
    for (let i = 0; i < tileList.length; i++) {
      const a = tileList[i]!;
      expect(a.u0).toBeGreaterThanOrEqual(0);
      expect(a.u1).toBeLessThanOrEqual(1);
      expect(a.v0).toBeGreaterThanOrEqual(0);
      expect(a.v1).toBeLessThanOrEqual(1);
      expect(a.u1).toBeGreaterThan(a.u0);
      expect(a.v1).toBeGreaterThan(a.v0);
      for (let j = i + 1; j < tileList.length; j++) {
        const b = tileList[j]!;
        const overlapX = a.px < b.px + b.pw && a.px + a.pw > b.px;
        const overlapY = a.py < b.py + b.ph && a.py + a.ph > b.py;
        expect(overlapX && overlapY).toBe(false);
      }
    }

    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const haloTex = createPresentHaloTexture(gfx);
    const sparkleTex = createPresentSparkleTexture(gfx);

    for (const tex of [haloTex, sparkleTex]) {
      expect(tex.wrapS).toBe(THREE.ClampToEdgeWrapping);
      expect(tex.wrapT).toBe(THREE.ClampToEdgeWrapping);
      expect(tex.generateMipmaps).toBe(false);
      expect(tex.minFilter).toBe(THREE.LinearFilter);
      expect(tex.magFilter).toBe(THREE.LinearFilter);

      const data = tex.image.data as Uint8Array;
      const size = PRESENT_GLOW_TEX_SIZE;
      expect(data.length).toBe(size * size * 4);
      // Border pixels must be strictly alpha === 0
      for (let k = 0; k < size; k++) {
        expect(data[(0 * size + k) * 4 + 3]).toBe(0);
        expect(data[((size - 1) * size + k) * 4 + 3]).toBe(0);
        expect(data[(k * size + 0) * 4 + 3]).toBe(0);
        expect(data[(k * size + (size - 1)) * 4 + 3]).toBe(0);
      }
      // Center pixel must be luminous
      const mid = (size >> 1) * size + (size >> 1);
      expect(data[mid * 4 + 3]!).toBeGreaterThan(200);
    }

    const glowRingTex = createPresentGlowRingTexture(gfx);
    expect(glowRingTex.wrapS).toBe(THREE.RepeatWrapping);
    expect(glowRingTex.wrapT).toBe(THREE.ClampToEdgeWrapping);
    expect(glowRingTex.generateMipmaps).toBe(false);
    const ringData = glowRingTex.image.data as Uint8Array;
    const ringSize = PRESENT_GLOW_TEX_SIZE;
    expect(ringData.length).toBe(ringSize * ringSize * 4);
    for (let x = 0; x < ringSize; x++) {
      expect(ringData[(0 * ringSize + x) * 4 + 3]).toBe(0);
      expect(ringData[((ringSize - 1) * ringSize + x) * 4 + 3]).toBe(0);
    }
    const ringMidRow = ringSize >> 1;
    let ringPeakAlpha = 0;
    for (let x = 0; x < ringSize; x++) {
      ringPeakAlpha = Math.max(ringPeakAlpha, ringData[(ringMidRow * ringSize + x) * 4 + 3]!);
    }
    expect(ringPeakAlpha).toBeGreaterThan(180);

    const ringGeo = buildPresentGlowRingGeometry();
    const ringPos = ringGeo.getAttribute('position') as THREE.BufferAttribute;
    const ringNorm = ringGeo.getAttribute('normal') as THREE.BufferAttribute;
    const ringUv = ringGeo.getAttribute('uv') as THREE.BufferAttribute;
    expect(ringPos.count).toBeGreaterThan(16);
    expect(ringNorm.count).toBe(ringPos.count);
    expect(ringUv.count).toBe(ringPos.count);
    for (let i = 0; i < ringPos.count; i++) {
      expect(Number.isFinite(ringPos.getX(i))).toBe(true);
      expect(Number.isFinite(ringPos.getY(i))).toBe(true);
      expect(Number.isFinite(ringPos.getZ(i))).toBe(true);
    }
    ringGeo.dispose();

    tracker.disposeAll();
  }, 15_000);

  it('builds closed outward-CCW primitive builders and all 5 canonical present tier geometries', () => {
    const box = buildBeveledBoxGeometry(1, 0.8, 1, 0.04);
    assertClosedOutwardGeometry(box);
    box.dispose();

    const cyl = buildBeveledCylinderGeometry(0.45, 0.94, 0.032, 20);
    assertClosedOutwardGeometry(cyl);
    cyl.dispose();

    const rib = buildCurvedCylinderRibbonGeometry(0.45, 0.8, 0.34, 0.014, 4);
    assertClosedOutwardGeometry(rib);
    rib.dispose();

    const wideRib = buildCurvedCylinderRibbonGeometry(0.45, 0.8, 0.9, 0.014, 6);
    assertClosedOutwardGeometry(wideRib);
    wideRib.dispose();

    const loop = buildRibbonLoopGeometry(0.24, 0.19, 0.14, 0.028, 10);
    assertClosedOutwardGeometry(loop);
    loop.dispose();

    const star = buildFivePointStarGeometry(0.29, 0.125, 0.1);
    assertClosedOutwardGeometry(star);
    star.dispose();

    const heights: Record<PresentTier, number> = {
      common: 0,
      uncommon: 0,
      classic: 0,
      rare: 0,
      deluxe: 0,
    };
    const widths: Record<PresentTier, number> = {
      common: 0,
      uncommon: 0,
      classic: 0,
      rare: 0,
      deluxe: 0,
    };

    for (const tier of PRESENT_TIERS) {
      const geo = buildPresentTierGeometry(tier);
      assertClosedOutwardGeometry(geo, true);
      geo.computeBoundingBox();
      const bb = geo.boundingBox!;
      heights[tier] = bb.max.y - bb.min.y;
      widths[tier] = bb.max.x - bb.min.x;
      geo.dispose();
    }

    // Concept-sheet silhouette proportions
    expect(widths.uncommon).toBeGreaterThan(heights.uncommon); // flat wide green gift
    expect(heights.rare).toBeGreaterThan(heights.classic); // tall blue cylinder > classic cube
    expect(heights.deluxe).toBeGreaterThan(heights.rare); // two-tier tower + star tallest
    expect(heights.deluxe).toBeGreaterThan(1.9);
  });

  it('expands rim toon and additive glow shaders cleanly against three@0.181.0 chunks and preserves context restore uniforms', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const presentAssets = createPresentModelAssets(gfx, shared);

    expect(presentAssets.baseToonMaterial.customProgramCacheKey()).toBe('present-rim-toon-v2');
    expect(presentAssets.rareToonMaterial.customProgramCacheKey()).toBe('present-rim-toon-v2');
    expect(presentAssets.deluxeToonMaterial.customProgramCacheKey()).toBe('present-rim-toon-v2');
    for (const tier of PRESENT_TIERS) {
      expect(presentAssets.trailMaterials[tier].customProgramCacheKey()).toBe(
        'present-rim-toon-instanced-glow-v2',
      );
      expect(presentAssets.carriedMaterials[tier].customProgramCacheKey()).toBe(
        'present-rim-toon-v2',
      );
    }
    expect(presentAssets.haloMaterial.customProgramCacheKey()).toBe('present-glow-alpha-v1');
    expect(presentAssets.sparkleMaterial.customProgramCacheKey()).toBe('present-glow-alpha-v1');

    const toonLib = THREE.ShaderLib.toon!;
    const compileRim = (
      mat: THREE.MeshToonMaterial,
      expectInstancedGlow = false,
      expandVertex = expectInstancedGlow,
    ) => {
      const shader = {
        uniforms: THREE.UniformsUtils.clone(toonLib.uniforms),
        vertexShader: toonLib.vertexShader,
        fragmentShader: toonLib.fragmentShader,
      };
      mat.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
      if (expandVertex) {
        const vert = expandThreeShaderIncludes(shader.vertexShader);
        expect(vert).not.toMatch(/#include\s+</);
        expect(countBraceBalance(vert)).toBe(0);
      }
      const frag = expandThreeShaderIncludes(shader.fragmentShader);
      expect(frag).not.toMatch(/#include\s+</);
      expect(frag).not.toMatch(/\bpow\s*\(\s*0/);
      expect(countBraceBalance(frag)).toBe(0);
      if (expectInstancedGlow) {
        expect(shader.vertexShader).toContain('attribute float aGoldenGlow');
        expect(shader.fragmentShader).toContain('varying float vGoldenGlow');
      }
      // Fresnel injection strictly precedes opaque_fragment / colorspace conversion
      const rimPos = shader.fragmentShader.indexOf('outgoingLight += uRimColor');
      const opaquePos = shader.fragmentShader.indexOf('#include <opaque_fragment>');
      expect(rimPos).toBeGreaterThan(0);
      expect(opaquePos).toBeGreaterThan(rimPos);
      return shader;
    };

    const baseShader = compileRim(presentAssets.baseToonMaterial, false, true);
    const rareShader = compileRim(presentAssets.rareToonMaterial);
    const deluxeShader = compileRim(presentAssets.deluxeToonMaterial);
    const trailCommonShader = compileRim(presentAssets.trailMaterials.common, true, true);
    const carriedCommonShader = compileRim(presentAssets.carriedMaterials.common, false, false);

    // Context loss restore keeps persistent uniform object references intact (pre- and post-restore)
    tracker.markAllForContextRestore();
    const baseShaderRestored = compileRim(presentAssets.baseToonMaterial);
    const rareShaderRestored = compileRim(presentAssets.rareToonMaterial);
    const deluxeShaderRestored = compileRim(presentAssets.deluxeToonMaterial);
    presentAssets.uPresentTime.value = 4.25;
    presentAssets.uGoldenGlow.value = 1.0;
    expect(baseShader.uniforms.uGoldenGlow!.value).toBe(1.0);
    expect(trailCommonShader.uniforms.uGoldenGlow!.value).toBe(1.0);
    // Carried presents must never emit Golden Glow rim shader highlight
    expect(carriedCommonShader.uniforms.uGoldenGlow!.value).toBe(0);
    expect(rareShader.uniforms.uPresentTime!.value).toBe(4.25);
    expect(deluxeShader.uniforms.uPresentTime!.value).toBe(4.25);
    expect(baseShaderRestored.uniforms.uGoldenGlow).toBe(presentAssets.uGoldenGlow);
    expect(rareShaderRestored.uniforms.uPresentTime).toBe(presentAssets.uPresentTime);
    expect(deluxeShaderRestored.uniforms.uPresentTime).toBe(presentAssets.uPresentTime);
    expect(rareShaderRestored.uniforms.uPresentTime!.value).toBe(4.25);
    expect(deluxeShaderRestored.uniforms.uPresentTime!.value).toBe(4.25);
    expect(rareShaderRestored.uniforms.uRimColor).toBe(rareShader.uniforms.uRimColor);
    expect(rareShaderRestored.uniforms.uRimIntensity).toBe(rareShader.uniforms.uRimIntensity);
    expect(rareShaderRestored.uniforms.uBiomeTint).toBe(shared.sharedUniforms.uBiomeTint);
    expect(deluxeShaderRestored.uniforms.uBlizzardDim).toBe(shared.sharedUniforms.uBlizzardDim);

    const basicLib = THREE.ShaderLib.basic!;
    expect(presentAssets.glowRingMaterial.blending).toBe(THREE.NormalBlending);
    expect(presentAssets.haloMaterial.blending).toBe(THREE.AdditiveBlending);
    expect(presentAssets.sparkleMaterial.blending).toBe(THREE.AdditiveBlending);
    for (const glowMat of [
      presentAssets.haloMaterial,
      presentAssets.sparkleMaterial,
      presentAssets.glowRingMaterial,
    ]) {
      expect(glowMat.fog).toBe(false);
      expect(glowMat.depthWrite).toBe(false);
      const shader = {
        uniforms: THREE.UniformsUtils.clone(basicLib.uniforms),
        vertexShader: basicLib.vertexShader,
        fragmentShader: basicLib.fragmentShader,
      };
      glowMat.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
      const vert = expandThreeShaderIncludes(shader.vertexShader);
      const frag = expandThreeShaderIncludes(shader.fragmentShader);
      expect(vert).not.toMatch(/#include\s+</);
      expect(frag).not.toMatch(/#include\s+</);
      expect(countBraceBalance(vert)).toBe(0);
      expect(countBraceBalance(frag)).toBe(0);
    }

    tracker.disposeAll();
  }, 15_000);

  it('animates per-tier motion, emits fog-clamped Deluxe halo/sparkles, and survives 3-arg sync & WORLD_REBASED', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const bbMat = new THREE.MeshBasicMaterial();
    gfx.markAsCache(bbMat, 'TestPresentBbMat');
    const bbQuad = createBillboardQuadGeometry(gfx);
    const assets = createProceduralMeshAssets(gfx);
    const presentAssets = createPresentModelAssets(gfx, shared);
    const pools = new InstancePools(
      gfx,
      shared,
      outlineMat,
      bbMat,
      bbQuad,
      assets,
      undefined,
      undefined,
      undefined,
      presentAssets,
    );

    const allIds = getAllPresents().map((p) => p.id);
    const st0 = createPresentSimState(allIds, 0.0, 40); // deliberately < 65m to verify clamp
    const st1 = createPresentSimState(allIds, 1.25, 40);

    // 3-arg call (camera omitted) works cleanly
    pools.sync(st0, 1.0, emptyScenery);

    const m0 = new THREE.Matrix4();
    const p0 = new THREE.Vector3();
    const q0 = new THREE.Quaternion();
    const s0 = new THREE.Vector3();
    const m1 = new THREE.Matrix4();
    const p1 = new THREE.Vector3();
    const q1 = new THREE.Quaternion();
    const s1 = new THREE.Vector3();

    const poolOf = (tier: PresentTier) =>
      pools.rootGroup.getObjectByName(`PresentPool_${tier}`) as THREE.InstancedMesh;
    const haloPool = pools.rootGroup.getObjectByName('PresentDeluxeHaloPool') as THREE.InstancedMesh;
    const sparklePool = pools.rootGroup.getObjectByName('PresentDeluxeSparklePool') as THREE.InstancedMesh;
    const glowRingPool = pools.rootGroup.getObjectByName('PresentGlowRingPool') as THREE.InstancedMesh;

    for (const tier of PRESENT_TIERS) {
      expect(poolOf(tier).count).toBe(1);
    }
    expect(haloPool.count).toBe(DELUXE_HALOS_PER_PRESENT);
    expect(sparklePool.count).toBe(DELUXE_SPARKLES_PER_PRESENT);
    expect(glowRingPool.count).toBe(0);
    expect(glowRingPool.castShadow).toBe(false);
    expect(glowRingPool.frustumCulled).toBe(false);
    expect(haloPool.castShadow).toBe(false);
    expect(sparklePool.castShadow).toBe(false);
    expect(haloPool.frustumCulled).toBe(false);
    expect(sparklePool.frustumCulled).toBe(false);

    // Record t = 0 poses and sparkle positions
    const initialMatrix: Record<PresentTier, THREE.Matrix4> = {} as Record<PresentTier, THREE.Matrix4>;
    const initialPos: Record<PresentTier, THREE.Vector3> = {} as Record<PresentTier, THREE.Vector3>;
    const initialQuat: Record<PresentTier, THREE.Quaternion> = {} as Record<PresentTier, THREE.Quaternion>;
    for (const tier of PRESENT_TIERS) {
      poolOf(tier).getMatrixAt(0, m0);
      initialMatrix[tier] = m0.clone();
      m0.decompose(p0, q0, s0);
      initialPos[tier] = p0.clone();
      initialQuat[tier] = q0.clone().normalize();
    }
    const sp0Pos = new THREE.Vector3();
    sparklePool.getMatrixAt(0, m0);
    m0.decompose(sp0Pos, q0, s0);
    const halo0Pos = new THREE.Vector3();
    haloPool.getMatrixAt(0, m0);
    m0.decompose(halo0Pos, q0, s0);

    // Tier 1 stationary parcel tilts to sloped normal (not identity up)
    const upVec = new THREE.Vector3(0, 1, 0).applyQuaternion(initialQuat.common);
    expect(upVec.x).toBeGreaterThan(0.15);

    const camera = new THREE.PerspectiveCamera(60, 1.5, 0.25, 500);
    camera.position.set(0, 4, 6);
    camera.lookAt(0, 1, -16);
    camera.updateMatrixWorld();

    // Advance elapsedSec to t = 1.25 with explicit camera
    pools.sync(st1, 1.0, emptyScenery, camera);

    const sp1Pos = new THREE.Vector3();
    sparklePool.getMatrixAt(0, m1);
    m1.decompose(sp1Pos, q1, s1);
    expect(sp1Pos.distanceTo(sp0Pos)).toBeGreaterThan(0.05);
    const halo1Pos = new THREE.Vector3();
    haloPool.getMatrixAt(0, m1);
    m1.decompose(halo1Pos, q1, s1);

    const haloAlphaAttr = haloPool.geometry.getAttribute('aGlowAlpha') as THREE.InstancedBufferAttribute;
    const sparkleAlphaAttr = sparklePool.geometry.getAttribute('aGlowAlpha') as THREE.InstancedBufferAttribute;
    const haloAlphaNear = haloAlphaAttr.getX(0);
    const sparkleAlphaNear = sparkleAlphaAttr.getX(0);
    expect(Number.isFinite(haloAlphaNear) && haloAlphaNear > 0).toBe(true);
    expect(Number.isFinite(sparkleAlphaNear) && sparkleAlphaNear > 0).toBe(true);

    // Rebase invariance check: shift world coords & camera by (dx=128, dy=-64, dz=-128) -> relative VFX offset unchanged
    const dx = 128;
    const dy = -64;
    const dz = -128;
    const stRebased = createPresentSimState(allIds, 1.25, 40);
    for (let i = 0; i < stRebased.entities.presents.count; i++) {
      (stRebased.entities.presents.posX as Float32Array)[i]! -= dx;
      (stRebased.entities.presents.posY as Float32Array)[i]! -= dy;
      (stRebased.entities.presents.posZ as Float32Array)[i]! -= dz;
    }
    camera.position.set(0 - dx, 4 - dy, 6 - dz);
    camera.lookAt(0 - dx, 1 - dy, -16 - dz);
    camera.updateMatrixWorld();
    pools.sync(stRebased, 1.0, emptyScenery, camera);

    const spRebasedPos = new THREE.Vector3();
    sparklePool.getMatrixAt(0, m1);
    m1.decompose(spRebasedPos, q1, s1);
    expect(spRebasedPos.x - (sp1Pos.x - dx)).toBeCloseTo(0, 3);
    expect(spRebasedPos.y - (sp1Pos.y - dy)).toBeCloseTo(0, 3);
    expect(spRebasedPos.z - (sp1Pos.z - dz)).toBeCloseTo(0, 3);

    const haloRebasedPos = new THREE.Vector3();
    haloPool.getMatrixAt(0, m1);
    m1.decompose(haloRebasedPos, q1, s1);
    expect(haloRebasedPos.x - (halo1Pos.x - dx)).toBeCloseTo(0, 3);
    expect(haloRebasedPos.y - (halo1Pos.y - dy)).toBeCloseTo(0, 3);
    expect(haloRebasedPos.z - (halo1Pos.z - dz)).toBeCloseTo(0, 3);

    // Distant camera fog attenuation lowers aGlowAlpha strictly, and beyond fogVis <= 0.01 culls VFX
    camera.position.set(0, 4, 30);
    camera.lookAt(0, 1, -16);
    camera.updateMatrixWorld();
    pools.sync(st1, 1.0, emptyScenery, camera);
    expect(haloPool.count).toBe(DELUXE_HALOS_PER_PRESENT);
    const haloAlphaFar = haloAlphaAttr.getX(0);
    expect(haloAlphaFar).toBeGreaterThan(0);
    expect(haloAlphaFar).toBeLessThan(haloAlphaNear);

    camera.position.set(0, 4, 80);
    camera.lookAt(0, 1, -16);
    camera.updateMatrixWorld();
    pools.sync(st1, 1.0, emptyScenery, camera);
    expect(haloPool.count).toBe(0);
    expect(sparklePool.count).toBe(0);

    // Restore un-rebased st1 camera for remaining tier checks
    camera.position.set(0, 4, 6);
    camera.lookAt(0, 1, -16);
    camera.updateMatrixWorld();
    pools.sync(st1, 1.0, emptyScenery, camera);

    // Tier 1 common: completely stationary in position and orientation
    poolOf('common').getMatrixAt(0, m1);
    expect(m1.equals(initialMatrix.common)).toBe(true);
    m1.decompose(p1, q1, s1);
    q1.normalize();
    expect(p1.distanceTo(initialPos.common)).toBeLessThan(1e-6);
    expect(q1.angleTo(initialQuat.common)).toBeLessThan(1e-6);

    // Tier 2 uncommon: bobs vertically, does not spin
    poolOf('uncommon').getMatrixAt(0, m1);
    m1.decompose(p1, q1, s1);
    q1.normalize();
    expect(Math.abs(p1.y - initialPos.uncommon.y)).toBeGreaterThan(0.05);
    expect(q1.angleTo(initialQuat.uncommon)).toBeLessThan(1e-6);

    // Tiers 3, 4, 5: bob AND spin around Y
    for (const tier of ['classic', 'rare', 'deluxe'] as const) {
      poolOf(tier).getMatrixAt(0, m1);
      m1.decompose(p1, q1, s1);
      q1.normalize();
      expect(Math.abs(p1.y - initialPos[tier].y)).toBeGreaterThan(0.05);
      expect(q1.angleTo(initialQuat[tier])).toBeGreaterThan(0.2);
    }

    // Fog clamping check: 40m clamps to 65m so attenuation matches 65m
    expect(computePresentGlowDistanceFade(25, 40)).toBeCloseTo(
      computePresentGlowDistanceFade(25, 65),
      6,
    );

    // Without active Deluxe presents (and Golden Glow inactive), VFX counts drop to 0
    const noDeluxeState = createPresentSimState(['gift_common', 'gift_rare'], 1.25, 180);
    pools.sync(noDeluxeState, 1.0, emptyScenery, camera);
    expect(haloPool.count).toBe(0);
    expect(sparklePool.count).toBe(0);
    expect(glowRingPool.count).toBe(0);

    // When Golden Glow is active, ALL uncollected presents ahead pulse with halos, spinning rings, sparkles, and ~50% faster spin
    expect(PRESENT_GOLDEN_GLOW_SPIN_RAD_PER_SEC).toBeCloseTo(5.0, 4);
    const glowStart: ReadonlySimState = {
      ...noDeluxeState,
      elapsedSec: 0,
      goldenGlowRemainingSec: 6.0,
    };
    const glowQuarterSec: ReadonlySimState = {
      ...noDeluxeState,
      elapsedSec: 0.25,
      goldenGlowRemainingSec: 5.75,
    };
    const glowStep: ReadonlySimState = {
      ...noDeluxeState,
      elapsedSec: 0.8,
      goldenGlowRemainingSec: 5.2,
    };
    pools.sync(glowStart, 1.0, emptyScenery, camera);
    expect(haloPool.count).toBe(2);
    expect(sparklePool.count).toBe(6);
    expect(glowRingPool.count).toBe(2 * GOLDEN_GLOW_RINGS_PER_PRESENT);
    const rMat0 = new THREE.Matrix4();
    const rMat1 = new THREE.Matrix4();
    const rq0 = new THREE.Quaternion();
    const rq1 = new THREE.Quaternion();
    glowRingPool.getMatrixAt(0, rMat0);
    rMat0.decompose(p0, rq0, s0);

    poolOf('common').getMatrixAt(0, m0);
    m0.decompose(p0, q0, s0);

    pools.sync(glowQuarterSec, 1.0, emptyScenery, camera);
    poolOf('common').getMatrixAt(0, m1);
    m1.decompose(p1, q1, s1);
    expect(q1.angleTo(q0)).toBeCloseTo(PRESENT_GOLDEN_GLOW_SPIN_RAD_PER_SEC * 0.25, 2);

    pools.sync(glowStep, 1.0, emptyScenery, camera);
    poolOf('common').getMatrixAt(0, m1);
    m1.decompose(p1, q1, s1);
    expect(q1.angleTo(q0)).toBeGreaterThan(0.5);
    glowRingPool.getMatrixAt(0, rMat1);
    rMat1.decompose(p1, rq1, s1);
    expect(rq1.angleTo(rq0)).toBeGreaterThan(0.5);

    // Check BackpackStack (including >6 two-column stacking), TossedPresents CoM pivot + wipeout scatter, and ContactShadows zero-normal fallback
    const anchor = new THREE.Group();
    const backpack = new BackpackStack(gfx, shared, presentAssets, anchor);
    const eightCarriedIds = [...allIds, 'gift_common', 'gift_uncommon', 'gift_classic'];
    const carryState = {
      ...st1,
      carriedCount: eightCarriedIds.length,
      carriedPresentDefIds: eightCarriedIds,
    };
    backpack.sync(carryState, 1 / 60);
    expect((anchor.getObjectByName('BackpackStack_common') as THREE.InstancedMesh).count).toBe(2);
    expect((anchor.getObjectByName('BackpackStack_deluxe') as THREE.InstancedMesh).count).toBe(1);
    // Verify 2-column horizontal X separation for slot 0 (even -> -0.17 base) vs slot 1 (odd -> +0.17 base)
    const bpCommon = anchor.getObjectByName('BackpackStack_common') as THREE.InstancedMesh;
    const bpUncommon = anchor.getObjectByName('BackpackStack_uncommon') as THREE.InstancedMesh;
    bpCommon.getMatrixAt(0, m0);
    bpUncommon.getMatrixAt(0, m1);
    m0.decompose(p0, q0, s0);
    m1.decompose(p1, q1, s1);
    expect(p0.x).toBeLessThan(0);
    expect(p1.x).toBeGreaterThan(0);

    const tossed = new TossedPresents(gfx, shared, presentAssets);
    const tossState: ReadonlySimState = {
      ...st1,
      entities: {
        ...st1.entities,
        tossedPresents: {
          count: 2,
          capacity: 4,
          defIds: ['gift_deluxe', 'gift_rare'],
          prevPosX: new Float32Array([0, 3]),
          prevPosY: new Float32Array([2, 1.5]),
          prevPosZ: new Float32Array([-5, -7]),
          posX: new Float32Array([0, 3]),
          posY: new Float32Array([2, 1.5]),
          posZ: new Float32Array([-5, -7]),
          prevSpinRad: new Float32Array([Math.PI * 0.5, 1.2]),
          spinRad: new Float32Array([Math.PI * 0.5, 1.2]),
          progress: new Float32Array([0.5, 0.4]),
          kind: new Uint8Array([0, 1]),
        },
      },
    };
    tossed.sync(tossState, 1.0);
    const tossedDeluxe = tossed.rootGroup.getObjectByName('TossedPresents_deluxe') as THREE.InstancedMesh;
    const tossedRare = tossed.rootGroup.getObjectByName('TossedPresents_rare') as THREE.InstancedMesh;
    expect(tossedDeluxe.count).toBe(1);
    expect(tossedRare.count).toBe(1);
    tossedDeluxe.getMatrixAt(0, m1);
    m1.decompose(p1, q1, s1);
    // Transformed center of mass must sit right at target (0, 2, -5)
    const comLocal = new THREE.Vector3(0, PRESENT_VISUAL_METRICS.deluxe.centerY, 0);
    const comWorld = comLocal.applyMatrix4(m1);
    expect(comWorld.distanceTo(new THREE.Vector3(0, 2, -5))).toBeLessThan(1e-4);

    // Wipeout scatter (kind === 1) CoM check on Rare gift
    tossedRare.getMatrixAt(0, m1);
    const rareComWorld = new THREE.Vector3(0, PRESENT_VISUAL_METRICS.rare.centerY, 0).applyMatrix4(m1);
    expect(rareComWorld.distanceTo(new THREE.Vector3(3, 1.5, -7))).toBeLessThan(1e-4);

    // ContactShadows including zero-normal fallback (0, 0, 0) on first present
    const zeroNormalState = createPresentSimState(allIds, 1.25, 40);
    (zeroNormalState.entities.presents.normalX as Float32Array)[0] = 0;
    (zeroNormalState.entities.presents.normalY as Float32Array)[0] = 0;
    (zeroNormalState.entities.presents.normalZ as Float32Array)[0] = 0;
    const shadows = new ContactShadows(gfx);
    shadows.sync(zeroNormalState, 1.0);
    expect(shadows.instancedMesh.count).toBe(1 + allIds.length); // skier + 5 presents
    shadows.instancedMesh.getMatrixAt(1, m1);
    m1.decompose(p1, q1, s1);
    expect(Number.isFinite(p1.x) && Number.isFinite(p1.y) && Number.isFinite(p1.z)).toBe(true);
    expect(Number.isFinite(q1.x) && Number.isFinite(q1.y) && Number.isFinite(q1.z) && Number.isFinite(q1.w)).toBe(true);

    tracker.disposeAll();
  }, 15_000);

  it('shares a single atlas & material set across ThreeRenderer with 0 GPU leaks and clean disposal', () => {
    const sim = new SkiSimulation({ seed: 777, startStageId: 'blizzard-ridge' });
    const eventBus = new EventBus<SimEvents>();
    const renderer = new ThreeRenderer(null, eventBus, undefined, {
      headless: true,
      initialWidth: 640,
      initialHeight: 360,
    });

    const atlasSet = new Set<THREE.Texture>();
    for (const tier of PRESENT_TIERS) {
      const worldPool = renderer.scene.getObjectByName(`PresentPool_${tier}`) as THREE.InstancedMesh;
      const bpPool = renderer.scene.getObjectByName(`BackpackStack_${tier}`) as THREE.InstancedMesh;
      const tossPool = renderer.scene.getObjectByName(`TossedPresents_${tier}`) as THREE.InstancedMesh;
      expect(worldPool).toBeDefined();
      expect(bpPool).toBeDefined();
      expect(tossPool).toBeDefined();

      // World trail presents use per-instance aGoldenGlow material; backpack & tossed share non-glowing carried materials
      expect(worldPool.material).not.toBe(bpPool.material);
      expect(bpPool.material).toBe(tossPool.material);
      expect(bpPool.geometry).toBe(tossPool.geometry);
      expect(worldPool.geometry.getAttribute('position')).toBe(bpPool.geometry.getAttribute('position'));
      expect(worldPool.geometry.getAttribute('aGoldenGlow')).toBeInstanceOf(
        THREE.InstancedBufferAttribute,
      );
      expect(worldPool.instanceMatrix.count).toBe(PRESENT_POOL_CAPACITIES[tier]);

      const mat = worldPool.material as THREE.MeshToonMaterial;
      if (mat.map) atlasSet.add(mat.map);
      const bpMat = bpPool.material as THREE.MeshToonMaterial;
      if (bpMat.map) atlasSet.add(bpMat.map);
    }
    expect(atlasSet.size).toBe(1);

    renderer.sync(sim.getState(), 0.5, 1 / 60, 50);
    expect(renderer.runLeakCheck(0, true).totalLeaks).toBe(0);

    renderer.dispose();
    const afterStats = renderer.getGraphicsTracker().getStats();
    expect(afterStats.activeGeometries + afterStats.cachedGeometries).toBe(0);
    expect(afterStats.activeMaterials + afterStats.cachedMaterials).toBe(0);
    expect(afterStats.activeTextures + afterStats.cachedTextures).toBe(0);
    expect(afterStats.activeObjects + afterStats.cachedObjects).toBe(0);
    sim.dispose();
  });

  it('isolates aGoldenGlow to ahead presents, freezes glow spin while paused, and smoothly settles common pose', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const bbMat = new THREE.MeshBasicMaterial();
    gfx.markAsCache(bbMat, 'TestIsoBbMat');
    const bbQuad = createBillboardQuadGeometry(gfx);
    const assets = createProceduralMeshAssets(gfx);
    const presentAssets = createPresentModelAssets(gfx, shared);
    const pools = new InstancePools(
      gfx,
      shared,
      outlineMat,
      bbMat,
      bbQuad,
      assets,
      undefined,
      undefined,
      undefined,
      presentAssets,
    );

    const state = createPresentSimState(['gift_common', 'gift_common'], 1.0, 120);
    // Present 0 ahead of skier (-Z), Present 1 well behind skier (+Z, aheadDist < -8)
    (state.entities.presents.posX as Float32Array)[0] = 0;
    (state.entities.presents.posZ as Float32Array)[0] = -14;
    (state.entities.presents.posX as Float32Array)[1] = 0;
    (state.entities.presents.posZ as Float32Array)[1] = 20;

    const camera = new THREE.PerspectiveCamera(60, 1.5, 0.25, 500);
    camera.position.set(0, 4, 6);
    camera.lookAt(0, 1, -16);
    camera.updateMatrixWorld();

    const glowingState: ReadonlySimState = {
      ...state,
      goldenGlowRemainingSec: 6.0,
      paused: false,
    };
    pools.sync(glowingState, 1.0, emptyScenery, camera);

    const commonPool = pools.rootGroup.getObjectByName('PresentPool_common') as THREE.InstancedMesh;
    const ringPool = pools.rootGroup.getObjectByName('PresentGlowRingPool') as THREE.InstancedMesh;
    const glowAttr = commonPool.geometry.getAttribute('aGoldenGlow') as THREE.InstancedBufferAttribute;
    expect(commonPool.count).toBe(2);
    expect(glowAttr.getX(0)).toBeCloseTo(1, 5);
    expect(glowAttr.getX(1)).toBe(0);
    // Only the ahead present gets spinning Golden Glow rings; behind present stays unadorned
    expect(ringPool.count).toBe(GOLDEN_GLOW_RINGS_PER_PRESENT);

    const mBeforePause = new THREE.Matrix4();
    const mDuringPause = new THREE.Matrix4();
    const rBeforePause = new THREE.Matrix4();
    const rDuringPause = new THREE.Matrix4();
    commonPool.getMatrixAt(0, mBeforePause);
    ringPool.getMatrixAt(0, rBeforePause);

    // Paused frames keep elapsed constant -> spin offset and ring spin must NOT advance while paused
    const pausedState: ReadonlySimState = {
      ...glowingState,
      paused: true,
    };
    for (let f = 0; f < 5; f++) {
      pools.sync(pausedState, 1.0, emptyScenery, camera);
    }
    commonPool.getMatrixAt(0, mDuringPause);
    ringPool.getMatrixAt(0, rDuringPause);
    expect(mDuringPause.equals(mBeforePause)).toBe(true);
    expect(rDuringPause.equals(rBeforePause)).toBe(true);

    // Smooth slope settle on PRESENT_COMMON as goldenGlowStrength ramps 1.0 -> 0.5 -> 0.05 -> 0.0
    const p1 = new THREE.Vector3();
    const pMid = new THREE.Vector3();
    const pLow = new THREE.Vector3();
    const pRest = new THREE.Vector3();
    const q1 = new THREE.Quaternion();
    const qMid = new THREE.Quaternion();
    const qLow = new THREE.Quaternion();
    const qRest = new THREE.Quaternion();
    const sc = new THREE.Vector3();

    evaluatePresentWorldPose(PRESENT_COMMON, 0, 1.0, -10, 0.3, 0.92, 0.24, 0.7, 2.0, p1, q1, sc, 1.0, 1.2);
    evaluatePresentWorldPose(PRESENT_COMMON, 0, 1.0, -10, 0.3, 0.92, 0.24, 0.7, 2.0, pMid, qMid, sc, 0.5, 1.2);
    evaluatePresentWorldPose(PRESENT_COMMON, 0, 1.0, -10, 0.3, 0.92, 0.24, 0.7, 2.0, pLow, qLow, sc, 0.05, 1.2);
    evaluatePresentWorldPose(PRESENT_COMMON, 0, 1.0, -10, 0.3, 0.92, 0.24, 0.7, 2.0, pRest, qRest, sc, 0.0, 1.2);

    expect(p1.y).toBeGreaterThan(pMid.y);
    expect(pMid.y).toBeGreaterThan(pLow.y);
    expect(pLow.y).toBeGreaterThan(pRest.y);
    expect(pLow.distanceTo(pRest)).toBeLessThan(0.03);
    expect(qLow.angleTo(qRest)).toBeLessThan(0.15);

    tracker.disposeAll();
  }, 15_000);
});
