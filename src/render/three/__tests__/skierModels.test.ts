import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SKIER_ID,
  getAllSkiers,
  getSkierDef,
  SKIER_ORDER,
} from '../../../content/characters';
import {
  createInactiveAirliftState,
  createInactiveCampaignState,
  createMountainSampleOut,
  createSurfaceSample,
  type MountainSampleOut,
  type ReadonlySimState,
  type TerrainFieldView,
  type TerrainSegmentView,
} from '../../../sim/contracts';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import {
  buildSkierCharacterGeometries,
  SKIER_VARIANTS,
  type SkierCharacterGeometries,
  type SkierVariant,
} from '../models/skierModels';
import { createSmoothOutlineMaterial } from '../outlineShader';
import { SkierRig } from '../skierRig';
import { createSharedToonMaterials } from '../toonMaterials';

function assertValidSmoothGeometry(geo: THREE.BufferGeometry, label: string): void {
  const pos = geo.getAttribute('position');
  const norm = geo.getAttribute('normal');
  const smooth = geo.getAttribute('aSmoothNormal');
  const color = geo.getAttribute('color');

  expect(pos, `${label} missing position`).toBeDefined();
  expect(norm, `${label} missing normal`).toBeDefined();
  expect(smooth, `${label} missing aSmoothNormal`).toBeDefined();
  expect(color, `${label} missing color`).toBeDefined();

  expect(pos.count, `${label} empty geometry`).toBeGreaterThan(0);
  expect(norm.count, `${label} normal count mismatch`).toBe(pos.count);
  expect(smooth.count, `${label} aSmoothNormal count mismatch`).toBe(pos.count);
  expect(color.count, `${label} color count mismatch`).toBe(pos.count);

  const index = geo.getIndex();
  if (index) {
    expect(index.count % 3, `${label} indexed triangle count`).toBe(0);
    for (let i = 0; i < index.count; i++) {
      const idx = index.getX(i);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThan(pos.count);
    }
  } else {
    expect(pos.count % 3, `${label} non-indexed triangle count`).toBe(0);
  }

  let nonFinitePos = 0;
  let badNormalLen = 0;
  let badSmoothLen = 0;
  let badColor = 0;

  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
      nonFinitePos++;
    }

    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    const nLen = Math.hypot(nx, ny, nz);
    if (!Number.isFinite(nLen) || Math.abs(nLen - 1) >= 1e-3) {
      badNormalLen++;
    }

    const sx = smooth.getX(i);
    const sy = smooth.getY(i);
    const sz = smooth.getZ(i);
    const sLen = Math.hypot(sx, sy, sz);
    if (!Number.isFinite(sLen) || Math.abs(sLen - 1) >= 1e-3) {
      badSmoothLen++;
    }

    const cr = color.getX(i);
    const cg = color.getY(i);
    const cb = color.getZ(i);
    if (
      !Number.isFinite(cr) ||
      !Number.isFinite(cg) ||
      !Number.isFinite(cb) ||
      cr < 0 ||
      cr > 1 ||
      cg < 0 ||
      cg > 1 ||
      cb < 0 ||
      cb > 1
    ) {
      badColor++;
    }
  }

  expect(nonFinitePos, `${label} non-finite positions`).toBe(0);
  expect(badNormalLen, `${label} non-unit normals`).toBe(0);
  expect(badSmoothLen, `${label} non-unit aSmoothNormal`).toBe(0);
  expect(badColor, `${label} invalid vertex colors`).toBe(0);
}

function disposeSkierGeos(geos: SkierCharacterGeometries): void {
  geos.leftSkiGeo.dispose();
  geos.rightSkiGeo.dispose();
  geos.leftLegGeo.dispose();
  geos.rightLegGeo.dispose();
  geos.upperBodyGeo.dispose();
  geos.headGeo.dispose();
  geos.leftArmGeo.dispose();
  geos.rightArmGeo.dispose();
  geos.headGlowGeo?.dispose();
  geos.rightArmGlowGeo?.dispose();
}

function createFlatTestTerrain(): TerrainFieldView {
  return {
    worldSeed: 1,
    fieldRevision: 1,
    dirtyRects: [],
    originOffsetX: 0,
    originOffsetY: 0,
    originOffsetZ: 0,
    stageIdTable: ['sunny-blue'],
    ackDirtyRects() {},
    collectSpinesInBounds(_a, _b, _c, _d, _e, out) {
      out.length = 0;
    },
    evaluateHeight: () => 0,
    evaluateColumn: (_wx, _wz, out) => out,
    evaluate: (_wx: number, _wz: number, out: MountainSampleOut) => {
      Object.assign(out, createMountainSampleOut());
      return out;
    },
    evaluateSample: (_wx: number, _wz: number, out: MountainSampleOut) => {
      Object.assign(out, createMountainSampleOut());
      return out;
    },
    sampleColumnGrid() {},
  };
}

function createMockSimState(skierId: string, tickCount: number): ReadonlySimState {
  const terrain = createFlatTestTerrain();
  const dummySegment: TerrainSegmentView = {
    id: 1,
    slot: 'curr',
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
      forkSide: 'none',
    },
    landmarks: [],
    getChunkBounds() {},
    sampleSpineFrame() {},
    evaluateSurfaceAtX() {},
    sampleSafeX: () => 0,
  };
  const pose = {
    posX: 0,
    posY: 0,
    posZ: -10,
    velX: 0,
    velY: 0,
    velZ: -12,
    headingRad: 0,
    carveAngleRad: 0.1,
    pitchRad: -0.1,
    speed: 12,
    groundY: 0,
    normalX: 0,
    normalY: 1,
    normalZ: 0,
    grounded: true,
    braking: false,
    walking: false,
    walkPhaseRad: 0,
  };

  return {
    tickCount,
    worldGeneration: 0,
    elapsedSec: tickCount * 0.05,
    distanceM: 10,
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
    airlift: createInactiveAirliftState(),
    skierId,
    skierState: 'skiing',
    prevSkier: { ...pose },
    currSkier: { ...pose },
    surfaceSample: { ...createSurfaceSample(), valid: true },
    wipeoutTimerSec: 0,
    wipeoutDurationSec: 1.2,
    invulnerableTimerSec: 0,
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
    mountainField: terrain,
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
        height: new Float32Array(0),
        length: new Float32Array(0),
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

describe('Bespoke 3D folk-tale skier character models & SkierRig hot-swap', () => {
  it('builds valid smooth-normal vertex-colored geometries for all 6 variants with distinct silhouettes, ski flat contact, and backpack clearance', () => {
    expect(SKIER_VARIANTS).toEqual([
      'fox',
      'badger',
      'jackalope',
      'gnome',
      'nutcracker',
      'clockwork',
    ]);

    const allSkiers = getAllSkiers();
    expect(allSkiers).toHaveLength(6);

    const variantSignatures = new Set<string>();

    for (const skierDef of allSkiers) {
      expect(skierDef.visual.kind).toBe('procedural');
      if (skierDef.visual.kind !== 'procedural') continue;

      const variant = skierDef.visual.variant as SkierVariant;
      const geos = buildSkierCharacterGeometries(variant, skierDef.visual.palette);

      assertValidSmoothGeometry(geos.leftSkiGeo, `${variant}:leftSki`);
      assertValidSmoothGeometry(geos.rightSkiGeo, `${variant}:rightSki`);
      assertValidSmoothGeometry(geos.leftLegGeo, `${variant}:leftLeg`);
      assertValidSmoothGeometry(geos.rightLegGeo, `${variant}:rightLeg`);
      assertValidSmoothGeometry(geos.upperBodyGeo, `${variant}:upperBody`);
      assertValidSmoothGeometry(geos.headGeo, `${variant}:head`);
      assertValidSmoothGeometry(geos.leftArmGeo, `${variant}:leftArm`);
      assertValidSmoothGeometry(geos.rightArmGeo, `${variant}:rightArm`);

      if (variant === 'badger') {
        expect(geos.headGlowGeo).toBeUndefined();
        expect(geos.rightArmGlowGeo).toBeDefined();
        assertValidSmoothGeometry(geos.rightArmGlowGeo!, `${variant}:rightArmGlow`);
      } else if (variant === 'clockwork') {
        expect(geos.headGlowGeo).toBeDefined();
        expect(geos.rightArmGlowGeo).toBeDefined();
        assertValidSmoothGeometry(geos.headGlowGeo!, `${variant}:headGlow`);
        assertValidSmoothGeometry(geos.rightArmGlowGeo!, `${variant}:rightArmGlow`);
      } else {
        expect(geos.headGlowGeo).toBeUndefined();
        expect(geos.rightArmGlowGeo).toBeUndefined();
      }

      // Ski sole flat contact across z in [-0.775, 0.775] and upturned tip at -Z
      for (const skiGeo of [geos.leftSkiGeo, geos.rightSkiGeo]) {
        skiGeo.computeBoundingBox();
        const box = skiGeo.boundingBox!;
        expect(box.min.y).toBeGreaterThanOrEqual(-0.005);
        expect(box.max.y).toBeGreaterThanOrEqual(0.08);
        expect(box.max.y).toBeLessThanOrEqual(0.30);
        expect(box.min.z).toBeLessThanOrEqual(-0.88);
        expect(box.max.z).toBeGreaterThanOrEqual(0.75);

        const pos = skiGeo.getAttribute('position');
        let minSoleZ = Infinity;
        let maxSoleZ = -Infinity;
        let minSoleX = Infinity;
        let maxSoleX = -Infinity;
        for (let i = 0; i < pos.count; i++) {
          const x = pos.getX(i);
          const y = pos.getY(i);
          const z = pos.getZ(i);
          if (y <= 0.005) {
            minSoleZ = Math.min(minSoleZ, z);
            maxSoleZ = Math.max(maxSoleZ, z);
            minSoleX = Math.min(minSoleX, x);
            maxSoleX = Math.max(maxSoleX, x);
          }
          if (z <= -0.85) {
            expect(y).toBeGreaterThan(0.008);
          }
        }
        expect(minSoleZ).toBeLessThanOrEqual(-0.75);
        expect(maxSoleZ).toBeGreaterThanOrEqual(0.75);
        expect(minSoleX).toBeLessThanOrEqual(-0.065);
        expect(maxSoleX).toBeGreaterThanOrEqual(0.065);
      }

      // Backpack clearance behind upperBody & head so gifts on backpackAnchor @ (0, 0.56, 0.34) never clip
      const upperPos = geos.upperBodyGeo.getAttribute('position');
      for (let i = 0; i < upperPos.count; i++) {
        const x = upperPos.getX(i);
        const y = upperPos.getY(i);
        const z = upperPos.getZ(i);
        if (y >= 0.35 && y <= 0.76 && Math.abs(x) <= 0.32) {
          expect(z, `${variant} upperBody vertex clips backpack`).toBeLessThanOrEqual(0.245);
        }
      }

      const headPos = geos.headGeo.getAttribute('position');
      for (let i = 0; i < headPos.count; i++) {
        const x = headPos.getX(i);
        const y = headPos.getY(i);
        const z = headPos.getZ(i);
        if (y >= 0.28 && Math.abs(x) <= 0.28) {
          expect(z, `${variant} head vertex clips backpack`).toBeLessThanOrEqual(0.245);
        }
      }

      // Distinct geometry signature across variants
      const signature = [
        geos.upperBodyGeo.getAttribute('position').count,
        geos.headGeo.getAttribute('position').count,
        geos.leftArmGeo.getAttribute('position').count,
        geos.rightArmGeo.getAttribute('position').count,
        geos.leftSkiGeo.getAttribute('position').count,
        geos.leftLegGeo.getAttribute('position').count,
      ].join(':');
      variantSignatures.add(signature);

      disposeSkierGeos(geos);
    }

    expect(variantSignatures.size).toBe(6);
  });

  it('preserves SkierRig group hierarchy and swaps cleanly through all 6 characters with 0 GPU leaks', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const shared = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);

    expect(DEFAULT_SKIER_ID).toBe('skier_fox');
    const rig = new SkierRig(gfx, shared, outlineMat);
    scene.add(rig.rootGroup);

    // Verify exact SkierRig hierarchy & group names
    expect(rig.rootGroup.name).toBe('SkierRoot');
    const leftSki = rig.rootGroup.getObjectByName('SkierLeftSkiGroup') as THREE.Group;
    const rightSki = rig.rootGroup.getObjectByName('SkierRightSkiGroup') as THREE.Group;
    const leanGroup = rig.rootGroup.getObjectByName('SkierLeanGroup') as THREE.Group;
    const bodyGroup = rig.rootGroup.getObjectByName('SkierBodyGroup') as THREE.Group;
    const leftLeg = rig.rootGroup.getObjectByName('SkierLeftLegGroup') as THREE.Group;
    const rightLeg = rig.rootGroup.getObjectByName('SkierRightLegGroup') as THREE.Group;
    const upperBody = rig.rootGroup.getObjectByName('SkierUpperBodyGroup') as THREE.Group;
    const headGroup = rig.rootGroup.getObjectByName('SkierHeadGroup') as THREE.Group;
    const leftArm = rig.rootGroup.getObjectByName('SkierLeftArmGroup') as THREE.Group;
    const rightArm = rig.rootGroup.getObjectByName('SkierRightArmGroup') as THREE.Group;
    const backpack = rig.rootGroup.getObjectByName('SkierBackpackAnchor') as THREE.Group;

    expect(leftSki.parent).toBe(rig.rootGroup);
    expect(rightSki.parent).toBe(rig.rootGroup);
    expect(leanGroup.parent).toBe(rig.rootGroup);
    expect(bodyGroup.parent).toBe(leanGroup);
    expect(leftLeg.parent).toBe(bodyGroup);
    expect(rightLeg.parent).toBe(bodyGroup);
    expect(upperBody.parent).toBe(bodyGroup);
    expect(headGroup.parent).toBe(upperBody);
    expect(leftArm.parent).toBe(upperBody);
    expect(rightArm.parent).toBe(upperBody);
    expect(backpack.parent).toBe(upperBody);
    expect(backpack).toBe(rig.backpackAnchor);

    // Hot-swap through all 6 characters and back to fox
    const swapSequence = [...SKIER_ORDER, 'skier_fox'];
    for (let i = 0; i < swapSequence.length; i++) {
      const id = swapSequence[i]!;
      expect(getSkierDef(id)).toBeDefined();
      rig.sync(createMockSimState(id, i + 1), 1.0, 1 / 60);

      const headGlow = headGroup.getObjectByName('SkierHeadGlow') as THREE.Mesh | undefined;
      const rightArmGlow = rightArm.getObjectByName('SkierRightArmGlow') as THREE.Mesh | undefined;

      if (id === 'skier_badger') {
        expect(headGlow).toBeUndefined();
        expect(rightArmGlow).toBeDefined();
        expect(rightArmGlow!.material).toBe(shared.beaconGlowMaterial);
        expect(rightArmGlow!.children).toHaveLength(0);
      } else if (id === 'skier_clockwork') {
        expect(headGlow).toBeDefined();
        expect(headGlow!.material).toBe(shared.beaconGlowMaterial);
        expect(headGlow!.children).toHaveLength(0);
        expect(rightArmGlow).toBeDefined();
        expect(rightArmGlow!.material).toBe(shared.beaconGlowMaterial);
        expect(rightArmGlow!.children).toHaveLength(0);
      } else {
        expect(headGlow).toBeUndefined();
        expect(rightArmGlow).toBeUndefined();
      }

      // Both arm meshes carry smooth outlines and every resource is tracked cleanly
      const leftArmMesh = leftArm.getObjectByName('SkierArm_L') as THREE.Mesh;
      const rightArmMesh = rightArm.getObjectByName('SkierArm_R') as THREE.Mesh;
      expect(leftArmMesh.getObjectByName('SkierArm_LOutline')).toBeDefined();
      expect(rightArmMesh.getObjectByName('SkierArm_ROutline')).toBeDefined();
      expect(tracker.checkLeaks(0, true, scene).totalLeaks).toBe(0);
    }

    rig.dispose();
    tracker.disposeAll();
    const stats = tracker.getStats();
    expect(stats.activeGeometries).toBe(0);
    expect(stats.cachedGeometries).toBe(0);
    expect(stats.activeMaterials).toBe(0);
    expect(stats.cachedMaterials).toBe(0);
    expect(stats.activeTextures).toBe(0);
    expect(stats.cachedTextures).toBe(0);
    expect(stats.activeObjects).toBe(0);
    expect(stats.cachedObjects).toBe(0);
  });
});
