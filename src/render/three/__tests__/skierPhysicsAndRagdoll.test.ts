import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FIXED_DT } from '../../../core/fixedLoop';
import { EventBus } from '../../../core/eventBus';
import {
  createInactiveAirliftState,
  createInactiveCampaignState,
  createMountainColumnOut,
  createMountainSampleOut,
  createMutablePlayerIntent,
  createSurfaceSample,
  TERRAIN_FLAG_ON_PISTE,
  type AirliftState,
  type MountainColumnOut,
  type MountainSampleOut,
  type ReadonlySimState,
  type SimEventMap,
  type SpineView,
  type TerrainFieldView,
  type TerrainGridSampleOut,
} from '../../../sim';
import { SkiSimulation } from '../../../sim/skiSimulation';
import { createBillboardQuadGeometry } from '../billboardMaterial';
import { ContactShadows } from '../contactShadows';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { InstancePools } from '../instancePools';
import { createProceduralMeshAssets } from '../meshFactory';
import {
  BOULDER_ROCK_ARCHETYPES,
  ROCK_ARCHETYPES,
  SPIKY_ROCK_ARCHETYPES,
} from '../models/rockModels';
import { createSmoothOutlineMaterial } from '../outlineShader';
import type { SceneryProvider } from '../sceneryCellStreamer';
import {
  evaluateSkierSurface,
  evaluateSkierSurfaceY,
  RAGDOLL_PARTICLE_COUNT,
  RP_CHEST,
  RP_PELVIS,
  createSkierSurfaceEvalOut,
} from '../skierRagdoll';
import { SkierRig } from '../skierRig';
import { createSharedToonMaterials } from '../toonMaterials';

function createContinuousTerrainField(
  heightFn: (absX: number, absZ: number) => number,
  initialOffsetX = 0,
  initialOffsetY = 0,
  initialOffsetZ = 0,
): TerrainFieldView & { setOffset(ox: number, oy: number, oz: number): void } {
  const offset = { x: initialOffsetX, y: initialOffsetY, z: initialOffsetZ };

  const evalSample = (wx: number, wz: number, out: MountainSampleOut): MountainSampleOut => {
    Object.assign(out, createMountainSampleOut());
    const ax = wx + offset.x;
    const az = wz + offset.z;
    const h = heightFn(ax, az) - offset.y;
    const eps = 0.25;
    const hx0 = heightFn(ax - eps, az) - offset.y;
    const hx1 = heightFn(ax + eps, az) - offset.y;
    const hz0 = heightFn(ax, az - eps) - offset.y;
    const hz1 = heightFn(ax, az + eps) - offset.y;
    const dhdx = (hx1 - hx0) / (2 * eps);
    const dhdz = (hz1 - hz0) / (2 * eps);
    const invLen = 1 / Math.hypot(-dhdx, 1, -dhdz);

    out.heightY = h;
    out.macroY = h;
    out.normalX = -dhdx * invLen;
    out.normalY = invLen;
    out.normalZ = -dhdz * invLen;
    out.onPiste = Math.abs(ax) <= 14;
    out.pisteWeight = out.onPiste ? 1 : 0;
    out.nearestSignedX = ax;
    out.nearestHalfWidth = 14;
    out.nearestStageId = 'sunny-blue';
    return out;
  };

  return {
    get worldSeed(): number {
      return 1;
    },
    get fieldRevision(): number {
      return 1;
    },
    get dirtyRects() {
      return [];
    },
    get originOffsetX(): number {
      return offset.x;
    },
    get originOffsetY(): number {
      return offset.y;
    },
    get originOffsetZ(): number {
      return offset.z;
    },
    stageIdTable: ['powder-bowl', 'sunny-blue', 'granite-gorge', 'icy-black', 'blizzard-ridge'],
    setOffset(ox: number, oy: number, oz: number): void {
      offset.x = ox;
      offset.y = oy;
      offset.z = oz;
    },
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
    evaluateHeight(wx: number, wz: number): number {
      return heightFn(wx + offset.x, wz + offset.z) - offset.y;
    },
    evaluateColumn(wx: number, wz: number, out: MountainColumnOut): MountainColumnOut {
      Object.assign(out, createMountainColumnOut());
      out.heightY = heightFn(wx + offset.x, wz + offset.z) - offset.y;
      out.onPiste = Math.abs(wx + offset.x) <= 14;
      out.pisteWeight = out.onPiste ? 1 : 0;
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
}

function createSimStateForRig(
  mountainField: TerrainFieldView,
  overrides: {
    tickCount?: number;
    elapsedSec?: number;
    skierState?: 'skiing' | 'wipeout' | 'recovering' | 'airlift';
    airlift?: AirliftState;
    wipeoutTimerSec?: number;
    wipeoutDurationSec?: number;
    invulnerableTimerSec?: number;
    posX?: number;
    posY?: number;
    posZ?: number;
    velX?: number;
    velY?: number;
    velZ?: number;
    headingRad?: number;
    carveAngleRad?: number;
    pitchRad?: number;
    grounded?: boolean;
    braking?: boolean;
    brakeAmount?: number;
    walking?: boolean;
    walkPhaseRad?: number;
    rampCount?: number;
  } = {},
): ReadonlySimState {
  const posX = overrides.posX ?? 0;
  const posZ = overrides.posZ ?? -10;
  const evalOut = createMountainSampleOut();
  mountainField.evaluate(posX, posZ, evalOut);
  const posY = overrides.posY ?? evalOut.heightY;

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

  const velX = overrides.velX ?? 0;
  const velY = overrides.velY ?? -2;
  const velZ = overrides.velZ ?? -14;
  const speed = Math.hypot(velX, velY, velZ);

  const pose = {
    posX,
    posY,
    posZ,
    velX,
    velY,
    velZ,
    headingRad: overrides.headingRad ?? 0,
    carveAngleRad: overrides.carveAngleRad ?? 0,
    pitchRad: overrides.pitchRad ?? -0.22,
    speed,
    groundY: evalOut.heightY,
    normalX: evalOut.normalX,
    normalY: evalOut.normalY,
    normalZ: evalOut.normalZ,
    grounded: overrides.grounded ?? true,
    braking: overrides.braking ?? false,
    brakeAmount: overrides.brakeAmount,
    walking: overrides.walking ?? false,
    walkPhaseRad: overrides.walkPhaseRad ?? 0,
  };

  const rampCount = overrides.rampCount ?? 0;
  const rampPosY = mountainField.evaluateHeight(0, -52);

  return {
    tickCount: overrides.tickCount ?? 20,
    worldGeneration: 0,
    elapsedSec: overrides.elapsedSec ?? 1.5,
    distanceM: 40,
    paused: false,
    gameMode: 'endless',
    livesRemaining: 3,
    gameOver: false,
    clockEnabled: false,
    timeRemainingSec: 0,
    maxTimeSec: 90,
    clockDrainRate: 1,
    sunsetProgress: 0,
    campaign: createInactiveCampaignState(),
    airlift: overrides.airlift ?? createInactiveAirliftState(),
    skierId: 'skier_fox',
    skierState: overrides.skierState ?? 'skiing',
    prevSkier: { ...pose },
    currSkier: { ...pose },
    surfaceSample: {
      ...createSurfaceSample(),
      segmentId: 1,
      s: 20,
      x: posX,
      groundY: evalOut.heightY,
      normalX: evalOut.normalX,
      normalY: evalOut.normalY,
      normalZ: evalOut.normalZ,
      valid: true,
    },
    wipeoutTimerSec: overrides.wipeoutTimerSec ?? 0,
    wipeoutDurationSec: overrides.wipeoutDurationSec ?? 1.2,
    invulnerableTimerSec: overrides.invulnerableTimerSec ?? 0,
    invulnerableDurationSec: 1.5,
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
    activeStageId: 'sunny-blue',
    activeWeather: {
      profileId: 'weather_sunny',
      blizzardEnabled: false,
      blizzardIntensity: 0,
      snowParticleCount: 0,
      windLateral: 0,
      fogDistanceM: 180,
      blizzardDim: 0,
    },
    trailWindow: { prev: null, curr: dummySegment, nextLeft: null, nextRight: null },
    mountainField,
    rebase: {
      rebaseCount: 0,
      offsetX: 0,
      offsetY: 0,
      offsetZ: 0,
      lastDeltaX: 0,
      lastDeltaY: 0,
      lastDeltaZ: 0,
    },
    entities: {
      hazards: {
        count: 0,
        capacity: 4,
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
        bobPhase: new Float32Array(0),
        collected: new Uint8Array(0),
      },
      tossedPresents: {
        count: 0,
        capacity: 1,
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
        deliveredCount: new Uint16Array(0),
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
        count: rampCount,
        capacity: Math.max(1, rampCount),
        defIds: rampCount > 0 ? ['ski_ramp_standard'] : [],
        segmentIds: new Int32Array(rampCount).fill(1),
        posX: new Float32Array(rampCount).fill(0),
        posY: new Float32Array(rampCount).fill(rampPosY),
        posZ: new Float32Array(rampCount).fill(-52),
        yawRad: new Float32Array(rampCount).fill(0),
        pitchRad: new Float32Array(rampCount).fill(-0.18),
        width: new Float32Array(rampCount).fill(4.2),
        height: new Float32Array(rampCount).fill(1.35),
        length: new Float32Array(rampCount).fill(6.5),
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

const SOLE_CORNERS: ReadonlyArray<[number, number, number]> = [
  [0, 0, 0],
  [-0.07, 0, -0.775],
  [0.07, 0, -0.775],
  [-0.07, 0, 0.775],
  [0.07, 0, 0.775],
];

function assertSkisAboveSurface(
  rig: SkierRig,
  simState: ReadonlySimState,
  refY: number,
  tolerance = 0.015,
): void {
  rig.rootGroup.updateMatrixWorld(true);
  const leftSki = rig.rootGroup.getObjectByName('SkierLeftSkiGroup') as THREE.Group;
  const rightSki = rig.rootGroup.getObjectByName('SkierRightSkiGroup') as THREE.Group;
  const tmp = new THREE.Vector3();

  for (const ski of [leftSki, rightSki]) {
    for (const [lx, ly, lz] of SOLE_CORNERS) {
      tmp.set(lx, ly, lz).applyMatrix4(ski.matrixWorld);
      const surfY = evaluateSkierSurfaceY(tmp.x, tmp.z, refY, simState);
      expect(tmp.y).toBeGreaterThanOrEqual(surfY - tolerance);
    }
  }
}

describe('Ski conforming, articulated ragdoll + stand-up, and non-shrinking hazards', () => {
  it('keeps both skis flush on concave dips, convex crests, steep cross-slopes, heavy carves, snowplow, and ramps without clipping', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const rig = new SkierRig(gfx, shared, outlineMat, 'skier_fox');

    // Terrain featuring concave trough, sharp convex crest, and steep cross-slope tilt
    const terrain = createContinuousTerrainField((ax, az) => {
      const slope = az * 0.25;
      const crestDip = Math.sin(az * 0.45) * 0.55;
      const crossBank = -ax * 0.36 + 0.04 * ax * ax;
      return slope + crestDip + crossBank;
    });

    const cases = [
      { posX: 0, posZ: -12, headingRad: 0, carveAngleRad: 0, braking: false, rampCount: 0 },
      { posX: 2.5, posZ: -18, headingRad: 0.45, carveAngleRad: 0.55, braking: false, rampCount: 0 },
      { posX: -3.2, posZ: -26, headingRad: -0.55, carveAngleRad: -0.55, braking: false, rampCount: 0 },
      { posX: 1.0, posZ: -34, headingRad: 0.2, carveAngleRad: 0.25, braking: true, rampCount: 0 },
    ];

    for (const c of cases) {
      const st = createSimStateForRig(terrain, { ...c, tickCount: 0 });
      rig.sync(st, 1.0, 1 / 60);
      assertSkisAboveSurface(rig, st, st.currSkier.posY);
    }

    // Skis also stay cleanly on top of a pitched ski ramp deck
    const rampBaseState = createSimStateForRig(terrain, {
      posX: 0,
      posZ: -52,
      rampCount: 1,
      tickCount: 0,
    });
    const rampEval = evaluateSkierSurface(0, -52, terrain.evaluateHeight(0, -52), rampBaseState, createSkierSurfaceEvalOut());
    const onRampState = createSimStateForRig(terrain, {
      posX: 0,
      posZ: -52,
      posY: rampEval.y,
      rampCount: 1,
      tickCount: 10,
      pitchRad: 0.12,
      carveAngleRad: 0.35,
    });
    rig.sync(onRampState, 1.0, 1 / 60);
    assertSkisAboveSurface(rig, onRampState, rampEval.y);

    // Skis are mounted directly under SkierRoot (outside leanGroup) so leaning does not roll skis underground
    const leftSki = rig.rootGroup.getObjectByName('SkierLeftSkiGroup') as THREE.Group;
    const rightSki = rig.rootGroup.getObjectByName('SkierRightSkiGroup') as THREE.Group;
    expect(leftSki.parent).toBe(rig.rootGroup);
    expect(rightSki.parent).toBe(rig.rootGroup);

    rig.dispose();
    tracker.disposeAll();
  });

  it('drives an articulated snow-colliding Verlet ragdoll on wipeout and smoothly stands back up on recovery', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const shared = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const rig = new SkierRig(gfx, shared, outlineMat, 'skier_fox');
    scene.add(rig.rootGroup);

    const terrain = createContinuousTerrainField((ax, az) => az * 0.22 - ax * 0.12);

    const upperBody = rig.rootGroup.getObjectByName('SkierUpperBodyGroup') as THREE.Group;
    const headGroup = rig.rootGroup.getObjectByName('SkierHeadGroup') as THREE.Group;
    const leftLeg = rig.rootGroup.getObjectByName('SkierLeftLegGroup') as THREE.Group;
    const rightLeg = rig.rootGroup.getObjectByName('SkierRightLegGroup') as THREE.Group;
    const leftArm = rig.rootGroup.getObjectByName('SkierLeftArmGroup') as THREE.Group;
    const rightArm = rig.rootGroup.getObjectByName('SkierRightArmGroup') as THREE.Group;

    // 1. Ski normally first so pre-crash velocity is captured
    const skiState = createSimStateForRig(terrain, {
      tickCount: 0,
      elapsedSec: 0,
      posX: 1,
      posZ: -10,
      velX: 2,
      velY: -3,
      velZ: -16,
      skierState: 'skiing',
    });
    rig.sync(skiState, 1.0, 1 / 60);

    // 2. Enter wipeout ragdoll and step through tumble + gather/push-up
    const particlePos = new THREE.Vector3();
    let sawIndependentLimbs = false;

    for (let step = 0; step < 36; step++) {
      const elapsed = 0.1 + step * (1.2 / 36);
      const timer = Math.max(0, 1.2 - step * (1.2 / 36));
      const wz = -10 - step * 0.16;
      const wx = 1 + step * 0.03;
      const wState = createSimStateForRig(terrain, {
        tickCount: step + 1,
        elapsedSec: elapsed,
        skierState: 'wipeout',
        wipeoutTimerSec: timer,
        wipeoutDurationSec: 1.2,
        posX: wx,
        posZ: wz,
        velX: 0,
        velY: 0,
        velZ: -4,
      });

      rig.sync(wState, 1.0, 1 / 30);
      expect(rig.isRagdollActive).toBe(true);

      // Every ragdoll particle stays above terrain surface
      for (let p = 0; p < RAGDOLL_PARTICLE_COUNT; p++) {
        rig.getRagdollParticleWorldPosition(p, particlePos);
        const surfY = terrain.evaluateHeight(particlePos.x, particlePos.z);
        expect(particlePos.y).toBeGreaterThanOrEqual(surfY - 0.02);
      }

      // Attached skis stay above terrain surface during tumble
      assertSkisAboveSurface(rig, wState, wState.currSkier.posY, 0.025);

      // Check articulated independent joint transforms mid-tumble
      if (step >= 4 && step <= 18) {
        const limbAngleDiff =
          leftArm.quaternion.angleTo(rightArm.quaternion) +
          leftLeg.quaternion.angleTo(rightLeg.quaternion);
        if (limbAngleDiff > 0.1) {
          sawIndependentLimbs = true;
        }
      }

      // Test WORLD_REBASED invariance mid-tumble
      if (step === 10) {
        const beforePelvis = rig.getRagdollParticleWorldPosition(RP_PELVIS, new THREE.Vector3());
        const dx = 128;
        const dy = -32;
        const dz = -128;
        terrain.setOffset(dx, dy, dz);
        rig.handleWorldRebased(dx, dy, dz);
        const rebasedState = createSimStateForRig(terrain, {
          tickCount: step + 1,
          elapsedSec: elapsed,
          skierState: 'wipeout',
          wipeoutTimerSec: timer,
          wipeoutDurationSec: 1.2,
          posX: wx - dx,
          posY: wState.currSkier.posY - dy,
          posZ: wz - dz,
        });
        rig.sync(rebasedState, 1.0, 0);
        const afterPelvis = rig.getRagdollParticleWorldPosition(RP_PELVIS, new THREE.Vector3());
        expect(afterPelvis.x - (beforePelvis.x - dx)).toBeCloseTo(0, 3);
        expect(afterPelvis.y - (beforePelvis.y - dy)).toBeCloseTo(0, 3);
        expect(afterPelvis.z - (beforePelvis.z - dz)).toBeCloseTo(0, 3);
        // Restore origin
        terrain.setOffset(0, 0, 0);
        rig.handleWorldRebased(-dx, -dy, -dz);
      }
    }

    expect(sawIndependentLimbs).toBe(true);

    // Late wipeout gather/push-up raises torso upright toward skiing stance
    const endPelvis = rig.getRagdollParticleWorldPosition(RP_PELVIS, new THREE.Vector3());
    const endChest = rig.getRagdollParticleWorldPosition(RP_CHEST, new THREE.Vector3());
    expect(endChest.y - endPelvis.y).toBeGreaterThan(0.45);
    expect(Number.isFinite(headGroup.quaternion.x)).toBe(true);

    // 3. Recover locally -> triggers stand-up transition while keeping invuln blink briefly paused
    const recStartState = createSimStateForRig(terrain, {
      tickCount: 38,
      elapsedSec: 1.32,
      skierState: 'skiing',
      invulnerableTimerSec: 1.48,
      posX: 2.08,
      posZ: -15.6,
      velZ: -10,
    });
    rig.sync(recStartState, 1.0, 0.03);
    expect(rig.isRagdollActive).toBe(false);
    expect(rig.isStandingUp).toBe(true);
    expect(rig.rootGroup.visible).toBe(true);
    assertSkisAboveSurface(rig, recStartState, recStartState.currSkier.posY);

    // Advance past 0.45s stand-up -> reaches steady upright skiing stance while NEVER blinking at 22Hz
    for (let i = 0; i < 20; i++) {
      rig.sync(
        createSimStateForRig(terrain, {
          tickCount: 39 + i,
          elapsedSec: 1.35 + i * 0.023,
          skierState: 'skiing',
          invulnerableTimerSec: Math.max(0.1, 1.45 - i * 0.023),
          posX: 2.08,
          posZ: -15.6 - i * 0.35,
          velZ: -12,
        }),
        1.0,
        0.023,
      );
      expect(rig.rootGroup.visible).toBe(true);
    }
    expect(rig.isStandingUp).toBe(false);
    expect(upperBody.position.y).toBeGreaterThan(0.32);

    // 3B. Airlift dangling harness pose keeps skier visible, arms gripping overhead, finite transforms
    rig.sync(
      createSimStateForRig(terrain, {
        tickCount: 59,
        elapsedSec: 2.0,
        skierState: 'airlift',
        posX: 4,
        posY: 12,
        posZ: -20,
      }),
      1.0,
      0.03,
    );
    expect(rig.rootGroup.visible).toBe(true);
    expect(leftArm.rotation.x).toBeLessThan(-1.5);
    expect(Number.isFinite(rig.rootGroup.position.y)).toBe(true);

    // 4. Far safeX rescue teleport also triggers canonical crouch-to-stand recovery
    rig.sync(
      createSimStateForRig(terrain, {
        tickCount: 60,
        elapsedSec: 2.5,
        skierState: 'wipeout',
        wipeoutTimerSec: 0.5,
        posX: 8,
        posZ: -25,
      }),
      1.0,
      1 / 30,
    );
    expect(rig.isRagdollActive).toBe(true);
    rig.sync(
      createSimStateForRig(terrain, {
        tickCount: 61,
        elapsedSec: 3.1,
        skierState: 'skiing',
        invulnerableTimerSec: 1.4,
        posX: 0,
        posZ: -25,
      }),
      1.0,
      0.03,
    );
    expect(rig.isStandingUp).toBe(true);
    const startStandY = upperBody.position.y;
    for (let i = 0; i < 16; i++) {
      rig.sync(
        createSimStateForRig(terrain, {
          tickCount: 62 + i,
          elapsedSec: 3.15 + i * 0.035,
          skierState: 'skiing',
          posX: 0,
          posZ: -25 - i * 0.3,
        }),
        1.0,
        0.035,
      );
    }
    expect(rig.isStandingUp).toBe(false);
    expect(upperBody.position.y).toBeGreaterThan(startStandY);

    // 5. Skin swap & dispose leak check
    rig.sync(
      { ...createSimStateForRig(terrain, { tickCount: 80 }), skierId: 'skier_nutcracker' },
      1.0,
      1 / 30,
    );
    expect(tracker.checkLeaks(0, true, scene).totalLeaks).toBe(0);
    rig.dispose();
    tracker.disposeAll();
    const stats = tracker.getStats();
    expect(stats.activeGeometries + stats.cachedGeometries).toBe(0);
    expect(stats.activeMaterials + stats.cachedMaterials).toBe(0);
  });

  it('keeps obstacles full-sized without shrinking or tipping on collision, and recovers locally clear of boulders', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const bbMat = new THREE.MeshBasicMaterial();
    gfx.markAsCache(bbMat, 'TestHazardsBbMat');
    const bbQuad = createBillboardQuadGeometry(gfx);
    const meshAssets = createProceduralMeshAssets(gfx);

    const pools = new InstancePools(gfx, shared, outlineMat, bbMat, bbQuad, meshAssets);
    const terrain = createContinuousTerrainField((_ax, az) => az * 0.25);
    const emptyScenery: SceneryProvider = { sceneryRevision: 1, forEachActiveScenery: () => {} };

    const makeHazardState = (triggeredVal: 0 | 1): ReadonlySimState => {
      const base = createSimStateForRig(terrain);
      return {
        ...base,
        entities: {
          ...base.entities,
          hazards: {
            count: 3,
            capacity: 4,
            defIds: ['pine_tree', 'boulder_small', 'boulder_large'],
            segmentIds: new Int32Array([1, 1, 1]),
            posX: new Float32Array([-3, 2, 5]),
            posY: new Float32Array([-2, -3, -4]),
            posZ: new Float32Array([-12, -16, -20]),
            normalX: new Float32Array([0, 0.1, -0.1]),
            normalY: new Float32Array([0.97, 0.96, 0.96]),
            normalZ: new Float32Array([0.24, 0.24, 0.24]),
            yawRad: new Float32Array([0, 0.6, 1.4]),
            scale: new Float32Array([1.1, 0.85, 1.85]),
            radius: new Float32Array([0.8, 0.95, 1.85]),
            height: new Float32Array([6.5, 0.72, 2.35]),
            triggered: new Uint8Array([triggeredVal, triggeredVal, triggeredVal]),
          },
        },
      };
    };

    const readDynamicMatrices = (): { pine: THREE.Matrix4; rocks: THREE.Matrix4[] } => {
      const bbPool = pools.rootGroup.getObjectByName('DynamicBillboardPool') as THREE.InstancedMesh;
      const pine = new THREE.Matrix4();
      expect(bbPool.count).toBe(1);
      bbPool.getMatrixAt(0, pine);

      const rocks: THREE.Matrix4[] = [];
      for (const archetype of [...BOULDER_ROCK_ARCHETYPES, ...SPIKY_ROCK_ARCHETYPES] as typeof ROCK_ARCHETYPES) {
        for (const variant of ['bare', 'snowy'] as const) {
          const rPool = pools.rootGroup.getObjectByName(`RockPool_${archetype}_${variant}`) as THREE.InstancedMesh;
          for (let k = 0; k < rPool.count; k++) {
            const m = new THREE.Matrix4();
            rPool.getMatrixAt(k, m);
            rocks.push(m);
          }
        }
      }
      expect(rocks).toHaveLength(2);
      return { pine, rocks };
    };

    pools.sync(makeHazardState(0), 1.0, emptyScenery);
    const intact = readDynamicMatrices();

    pools.sync(makeHazardState(1), 1.0, emptyScenery);
    const collided = readDynamicMatrices();

    for (let e = 0; e < 16; e++) {
      expect(collided.pine.elements[e]).toBeCloseTo(intact.pine.elements[e]!, 5);
    }
    for (let r = 0; r < intact.rocks.length; r++) {
      for (let e = 0; e < 16; e++) {
        expect(collided.rocks[r]!.elements[e]).toBeCloseTo(intact.rocks[r]!.elements[e]!, 5);
      }
    }

    tracker.disposeAll();

    // Real simulation: on-piste boulder wipeout recovers locally (near impact) & nudges outside boulder radius
    const sim = new SkiSimulation({ seed: 12 });
    const state = sim.getState();
    const internal = state as unknown as {
      currSkier: { posX: number; posY: number; posZ: number; velX: number; velY: number; velZ: number };
      surfaceSample: ReturnType<typeof createSurfaceSample>;
    };
    const hazards = state.entities.hazards;
    let boulderIdx = -1;
    for (let i = 0; i < hazards.count; i++) {
      if (hazards.defIds[i] === 'boulder_large') {
        boulderIdx = i;
        break;
      }
    }
    expect(boulderIdx).toBeGreaterThanOrEqual(0);
    let hx = hazards.posX[boulderIdx]!;
    const hy = hazards.posY[boulderIdx]!;
    let hz = hazards.posZ[boulderIdx]!;
    const hr = hazards.radius[boulderIdx]!;
    const sHaz = sim.sampleSurface(hx, hz);

    internal.currSkier.posX = hx;
    internal.currSkier.posY = hy;
    internal.currSkier.posZ = hz;
    internal.surfaceSample.segmentId = sHaz.segmentId;
    internal.surfaceSample.s = sHaz.s;

    const intent = createMutablePlayerIntent();
    let recovered = false;
    sim.eventBus.on('PLAYER_RECOVERED', () => {
      recovered = true;
    });
    sim.eventBus.on('WORLD_REBASED', (ev) => {
      hx -= ev.deltaX;
      hz -= ev.deltaZ;
    });

    for (let i = 0; i < 95 && !recovered; i++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
    }
    expect(recovered).toBe(true);
    expect(state.skierState).toBe('skiing');
    // Still near the crash site (not warped far across piste to safeX) and cleared outside boulder radius
    const distFromHazard = Math.hypot(state.currSkier.posX - hx, state.currSkier.posZ - hz);
    expect(distFromHazard).toBeGreaterThanOrEqual(hr + 0.5);
    expect(distFromHazard).toBeLessThan(8.0);

    sim.dispose();
  });

  it('projects floating aerial present contact shadows onto snow groundY rather than mid-air', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shadows = new ContactShadows(gfx);
    const scene = new THREE.Scene();
    scene.add(shadows.instancedMesh);

    const groundY = -12.4;
    const terrain = createContinuousTerrainField(() => groundY);
    const presentElevation = groundY + 4.2;

    const baseState = createSimStateForRig(terrain, { posX: 0, posZ: 0 });
    const simState: ReadonlySimState = {
      ...baseState,
      entities: {
        ...baseState.entities,
        presents: {
          count: 1,
          capacity: 4,
          segmentIds: new Int32Array([1]),
          defIds: ['gift_deluxe'],
          posX: new Float32Array([2]),
          posY: new Float32Array([presentElevation]),
          posZ: new Float32Array([-18]),
          normalX: new Float32Array([0]),
          normalY: new Float32Array([1]),
          normalZ: new Float32Array([0]),
          bobPhase: new Float32Array([0]),
          collected: new Uint8Array([0]),
        },
      },
    };

    shadows.sync(simState, 1.0);
    expect(shadows.instancedMesh.count).toBe(2); // skier shadow + aerial present shadow

    const m = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    shadows.instancedMesh.getMatrixAt(1, m);
    m.decompose(pos, quat, scl);

    expect(pos.x).toBeCloseTo(2, 4);
    expect(pos.z).toBeCloseTo(-18, 4);
    expect(Math.abs(pos.y - groundY)).toBeLessThan(0.15);
    expect(pos.y).toBeLessThan(presentElevation - 3.0);

    expect(tracker.checkLeaks(0, true, scene).totalLeaks).toBe(0);
    gfx.disposeObject(shadows.instancedMesh);
    tracker.disposeAll();
    const stats = tracker.getStats();
    expect(stats.activeGeometries + stats.cachedGeometries).toBe(0);
    expect(stats.activeMaterials + stats.cachedMaterials).toBe(0);
  });

  it('angles skis proportionally from parallel (0) to wedge (1) via brakeAmount and kicks pose cleanly on stumble', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const rig = new SkierRig(gfx, shared, outlineMat, 'skier_fox');
    const terrain = createContinuousTerrainField((_x, z) => z * 0.2);

    const leftSki = rig.rootGroup.getObjectByName('SkierLeftSkiGroup') as THREE.Group;
    const rightSki = rig.rootGroup.getObjectByName('SkierRightSkiGroup') as THREE.Group;

    rig.sync(createSimStateForRig(terrain, { posZ: -10, braking: false, brakeAmount: 0 }), 1.0, 1 / 60);
    expect(leftSki.rotation.y).toBeCloseTo(0, 5);
    expect(rightSki.rotation.y).toBeCloseTo(0, 5);

    rig.sync(createSimStateForRig(terrain, { posZ: -12, braking: true, brakeAmount: 0.5 }), 1.0, 1 / 60);
    expect(leftSki.rotation.y).toBeCloseTo(-0.18, 4);
    expect(rightSki.rotation.y).toBeCloseTo(0.18, 4);

    const fullState = createSimStateForRig(terrain, { posZ: -14, braking: true, brakeAmount: 1.0 });
    rig.sync(fullState, 1.0, 1 / 60);
    expect(leftSki.rotation.y).toBeCloseTo(-0.36, 4);
    expect(rightSki.rotation.y).toBeCloseTo(0.36, 4);

    // Triggering stumble kicks pose upward cleanly without sinking skis below terrain
    rig.triggerStumble();
    rig.sync(fullState, 1.0, 1 / 60);
    assertSkisAboveSurface(rig, fullState, fullState.currSkier.posY);

    rig.dispose();
    tracker.disposeAll();
  });
});
