import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { generateGoalVillageLayout } from '../../../content/goalVillage';
import {
  createStubSegmentView,
  createStubSimState,
  createStubTrailWindow,
} from '../../../test/simTestFixtures';
import {
  evaluateGoalSpectatorTimer,
  GoalSpectatorPlacementCache,
} from '../goalSpectatorsCache';
import { GoalVillageRailings } from '../goalVillageRailings';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { type AtlasTileRect } from '../models/proceduralModelUtils';
import {
  buildVillageChurchGeometries,
  createVillageChurchLandmarkDef,
  drawVillageChurchAtlas,
  VILLAGE_CHURCH_ATLAS_TILES,
  VILLAGE_CHURCH_SMOKE_ANCHOR,
} from '../models/villageChurchModel';
import {
  buildVillageCottageGeometries,
  createVillageCottageLandmarkDef,
  drawVillageCottageAtlas,
  VILLAGE_COTTAGE_ATLAS_TILES,
} from '../models/villageCottageModel';
import {
  buildSingleBayFenceGeometry,
  buildVillageFenceGeometry,
  createVillageFenceLandmarkDef,
  drawVillageFenceAtlas,
  VILLAGE_FENCE_ATLAS_TILES,
} from '../models/villageFenceModel';
import {
  buildVillageGrandChaletGeometries,
  createVillageGrandChaletLandmarkDef,
  drawVillageGrandChaletAtlas,
  VILLAGE_GRAND_CHALET_ATLAS_TILES,
  VILLAGE_GRAND_CHALET_SMOKE_ANCHOR,
} from '../models/villageGrandChaletModel';
import {
  buildFestivePineGeometries,
  buildFirewoodPileGeometry,
  buildVillageMailboxGeometry,
  createVillagePropsLandmarkDefs,
  drawVillagePropsAtlas,
  VILLAGE_PROPS_ATLAS_TILES,
} from '../models/villagePropsModel';
import {
  buildVillageTimberHouseGeometries,
  createVillageTimberHouseLandmarkDef,
  drawVillageTimberHouseAtlas,
  VILLAGE_TIMBER_HOUSE_ATLAS_TILES,
  VILLAGE_TIMBER_HOUSE_SMOKE_ANCHOR,
} from '../models/villageTimberHouseModel';
import { createSmoothOutlineMaterial } from '../outlineShader';
import { CHILD_CELEBRATION_DURATION_SEC } from '../spriteAnimation';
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

function assertNonOverlappingAtlasTiles(
  label: string,
  tiles: Readonly<Record<string, AtlasTileRect>>,
): void {
  const entries = Object.entries(tiles);
  expect(entries.length).toBeGreaterThan(0);
  for (const [name, tile] of entries) {
    expect(tile.u0, `${label}.${name} u0`).toBeGreaterThanOrEqual(0);
    expect(tile.v0, `${label}.${name} v0`).toBeGreaterThanOrEqual(0);
    expect(tile.u1, `${label}.${name} u1`).toBeLessThanOrEqual(1);
    expect(tile.v1, `${label}.${name} v1`).toBeLessThanOrEqual(1);
    expect(tile.u1, `${label}.${name} u1>u0`).toBeGreaterThan(tile.u0);
    expect(tile.v1, `${label}.${name} v1>v0`).toBeGreaterThan(tile.v0);
  }
  for (let i = 0; i < entries.length; i++) {
    const [aName, a] = entries[i]!;
    for (let j = i + 1; j < entries.length; j++) {
      const [bName, b] = entries[j]!;
      const overlapU = a.u0 < b.u1 && b.u0 < a.u1;
      const overlapV = a.v0 < b.v1 && b.v0 < a.v1;
      expect(overlapU && overlapV, `${label} overlap ${aName} vs ${bName}`).toBe(false);
    }
  }
}

function assertValidGeometry(
  geo: THREE.BufferGeometry,
  requireSmoothNormal: boolean,
  requireSkirtBelowGround: boolean,
): void {
  const pos = geo.getAttribute('position');
  const norm = geo.getAttribute('normal');
  expect(pos, `${geo.name} position`).toBeDefined();
  expect(norm, `${geo.name} normal`).toBeDefined();
  expect(pos.count).toBeGreaterThan(0);

  const attrsToCheck: THREE.BufferAttribute[] = [
    pos as THREE.BufferAttribute,
    norm as THREE.BufferAttribute,
  ];
  if (requireSmoothNormal) {
    const uv = geo.getAttribute('uv');
    expect(uv, `${geo.name} uv`).toBeDefined();
    attrsToCheck.push(uv as THREE.BufferAttribute);
  } else {
    const color = geo.getAttribute('color');
    expect(color, `${geo.name} color`).toBeDefined();
    attrsToCheck.push(color as THREE.BufferAttribute);
  }

  for (const attr of attrsToCheck) {
    const arr = attr.array as ArrayLike<number>;
    for (let i = 0; i < arr.length; i++) {
      expect(Number.isFinite(arr[i]!), `${geo.name} ${attr.name}[${i}]`).toBe(true);
    }
  }
  const nArr = norm.array as ArrayLike<number>;
  for (let i = 0; i < nArr.length; i += 3) {
    const len = Math.hypot(nArr[i]!, nArr[i + 1]!, nArr[i + 2]!);
    expect(Math.abs(len - 1), `${geo.name} normal len at ${i / 3}`).toBeLessThan(0.02);
  }
  if (requireSmoothNormal) {
    const uvAttr = geo.getAttribute('uv');
    const uArr = uvAttr.array as ArrayLike<number>;
    for (let i = 0; i < uArr.length; i++) {
      expect(uArr[i]!, `${geo.name} uv[${i}] >= 0`).toBeGreaterThanOrEqual(-1e-4);
      expect(uArr[i]!, `${geo.name} uv[${i}] <= 1`).toBeLessThanOrEqual(1 + 1e-4);
    }
    const smooth = geo.getAttribute('aSmoothNormal');
    expect(smooth, `${geo.name} aSmoothNormal`).toBeDefined();
    const sArr = smooth.array as ArrayLike<number>;
    for (let i = 0; i < sArr.length; i++) {
      expect(Number.isFinite(sArr[i]!), `${geo.name} aSmoothNormal[${i}]`).toBe(true);
    }
  }

  if (requireSkirtBelowGround) {
    geo.computeBoundingBox();
    expect(geo.boundingBox!.min.y, `${geo.name} skirt min.y`).toBeLessThan(0);
  }
}

describe('Alpine Village Goal Stage procedural models, railings & spectators', () => {
  it('defines non-overlapping atlas UVs, finite Canvas2D draws, valid skirts, smoke anchors, and proper castShadow flags across all village modules', () => {
    assertNonOverlappingAtlasTiles('cottage', VILLAGE_COTTAGE_ATLAS_TILES);
    assertNonOverlappingAtlasTiles('church', VILLAGE_CHURCH_ATLAS_TILES);
    assertNonOverlappingAtlasTiles('timber', VILLAGE_TIMBER_HOUSE_ATLAS_TILES);
    assertNonOverlappingAtlasTiles('chalet', VILLAGE_GRAND_CHALET_ATLAS_TILES);
    assertNonOverlappingAtlasTiles('fence', VILLAGE_FENCE_ATLAS_TILES);
    assertNonOverlappingAtlasTiles('props', VILLAGE_PROPS_ATLAS_TILES);

    const ctx = createRecordingCanvas2DContext();
    drawVillageCottageAtlas(ctx);
    drawVillageChurchAtlas(ctx);
    drawVillageTimberHouseAtlas(ctx);
    drawVillageGrandChaletAtlas(ctx);
    drawVillageFenceAtlas(ctx);
    drawVillagePropsAtlas(ctx);

    const cottageGeos = buildVillageCottageGeometries();
    const churchGeos = buildVillageChurchGeometries();
    const timberGeos = buildVillageTimberHouseGeometries();
    const chaletGeos = buildVillageGrandChaletGeometries();
    const fenceGeo = buildVillageFenceGeometry();
    const singleBayFenceGeo = buildSingleBayFenceGeometry();
    const pineGeos = buildFestivePineGeometries();
    const mailboxGeo = buildVillageMailboxGeometry();
    const firewoodGeo = buildFirewoodPileGeometry();

    try {
      assertValidGeometry(cottageGeos.cottageGeo, true, true);
      assertValidGeometry(cottageGeos.cottageGlowGeo, false, false);
      assertValidGeometry(churchGeos.churchGeo, true, true);
      assertValidGeometry(churchGeos.churchGlowGeo, false, false);
      assertValidGeometry(timberGeos.houseGeo, true, true);
      assertValidGeometry(timberGeos.houseGlowGeo, false, false);
      assertValidGeometry(chaletGeos.chaletGeo, true, true);
      assertValidGeometry(chaletGeos.chaletGlowGeo, false, false);
      assertValidGeometry(fenceGeo, true, true);
      assertValidGeometry(singleBayFenceGeo, true, true);
      assertValidGeometry(pineGeos.bodyGeo, true, true);
      assertValidGeometry(pineGeos.glowGeo, false, false);
      assertValidGeometry(mailboxGeo, true, true);
      assertValidGeometry(firewoodGeo, true, true);

      // Smoke anchors sit strictly above their respective chimney mouths
      expect(VILLAGE_CHURCH_SMOKE_ANCHOR.y).toBeGreaterThan(5.9);
      expect(VILLAGE_TIMBER_HOUSE_SMOKE_ANCHOR.y).toBeGreaterThan(5.9);
      expect(VILLAGE_GRAND_CHALET_SMOKE_ANCHOR.y).toBeGreaterThan(7.4);
    } finally {
      cottageGeos.cottageGeo.dispose();
      cottageGeos.cottageGlowGeo.dispose();
      churchGeos.churchGeo.dispose();
      churchGeos.churchGlowGeo.dispose();
      timberGeos.houseGeo.dispose();
      timberGeos.houseGlowGeo.dispose();
      chaletGeos.chaletGeo.dispose();
      chaletGeos.chaletGlowGeo.dispose();
      fenceGeo.dispose();
      singleBayFenceGeo.dispose();
      pineGeos.bodyGeo.dispose();
      pineGeos.glowGeo.dispose();
      mailboxGeo.dispose();
      firewoodGeo.dispose();
    }

    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const materials = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    try {
      const cottageDef = createVillageCottageLandmarkDef(gfx, materials, outlineMat);
      const churchDef = createVillageChurchLandmarkDef(gfx, materials, outlineMat);
      const timberDef = createVillageTimberHouseLandmarkDef(gfx, materials, outlineMat);
      const chaletDef = createVillageGrandChaletLandmarkDef(gfx, materials, outlineMat);
      const fenceDef = createVillageFenceLandmarkDef(gfx, materials, outlineMat);
      const propsDefs = createVillagePropsLandmarkDefs(gfx, materials, outlineMat);

      expect(churchDef.poolCapacity).toBe(4);
      expect(timberDef.poolCapacity).toBe(20);
      expect(chaletDef.poolCapacity).toBe(20);

      const defs = [
        cottageDef,
        churchDef,
        timberDef,
        chaletDef,
        fenceDef,
        propsDefs.festivePine,
        propsDefs.mailbox,
        propsDefs.firewoodPile,
      ];
      for (const def of defs) {
        const inst = def.createInstance(0);
        inst.group.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            if (
              def.id === 'proc:prop:village_mailbox' ||
              def.id === 'proc:prop:firewood_pile' ||
              obj.name.includes('Outline') ||
              obj.name.includes('Glow')
            ) {
              expect(obj.castShadow, `${def.id}/${obj.name} castShadow`).toBe(false);
            }
          }
        });
        gfx.disposeObject(inst.group);
      }
    } finally {
      tracker.disposeAll();
    }
    expect(tracker.checkLeaks(20, true).totalLeaks).toBe(0);
  });

  it('caches village-proportional cheering spectators from goalVillageLayout (up to 52 on Ch 12), loops timers smoothly, and invalidates on rebase', () => {
    const cache = new GoalSpectatorPlacementCache();

    // Non-village Goal Stage -> 0 spectators
    const noneGoal = createStubSegmentView({ id: 20, isGoalStage: true, goalThemeId: 'none', goalVillageLayout: null });
    cache.sync(createStubSimState({ trailWindow: createStubTrailWindow({ curr: noneGoal }) }));
    expect(cache.count).toBe(0);

    // Ch 1 vs Ch 12 proportional spectator scaling
    const ch1Layout = generateGoalVillageLayout(1, 42);
    const ch12Layout = generateGoalVillageLayout(12, 42);
    const ch1Goal = createStubSegmentView({
      id: 21,
      isGoalStage: true,
      goalThemeId: 'alpine_village',
      goalVillageLayout: ch1Layout,
    });
    cache.sync(createStubSimState({ trailWindow: createStubTrailWindow({ curr: ch1Goal }) }));
    expect(cache.count).toBe(ch1Layout.spectators.length);

    const ch12Goal = createStubSegmentView({
      id: 22,
      isGoalStage: true,
      goalThemeId: 'alpine_village',
      goalVillageLayout: ch12Layout,
    });
    cache.sync(createStubSimState({ trailWindow: createStubTrailWindow({ curr: ch12Goal }) }));
    expect(cache.count).toBe(ch12Layout.spectators.length);
    expect(ch12Layout.spectators.length).toBeGreaterThan(ch1Layout.spectators.length);
    expect(ch12Layout.spectators.length).toBeLessThanOrEqual(52);
    const firstZ = cache.posZ[0]!;

    // Rebase invalidation shifts cached positions
    const shiftedVillageGoal = createStubSegmentView({
      id: 22,
      isGoalStage: true,
      goalThemeId: 'alpine_village',
      goalVillageLayout: ch12Layout,
      sampleSpineFrame(s, out) {
        out.posX = 0;
        out.posY = 0;
        out.posZ = -s + 128;
        out.forwardX = 0;
        out.forwardY = 0;
        out.forwardZ = -1;
        out.rightX = 1;
        out.rightY = 0;
        out.rightZ = 0;
        out.yawRad = 0;
        out.pitchRad = 0;
        out.bankRad = 0;
        out.curvature = 0;
        out.halfWidth = 28;
        out.skirtWidth = 14;
        out.dividerHalfWidth = 0;
      },
    });
    cache.sync(
      createStubSimState({
        trailWindow: createStubTrailWindow({ curr: shiftedVillageGoal }),
        rebase: { rebaseCount: 1, offsetX: 0, offsetY: 0, offsetZ: -128, lastDeltaX: 0, lastDeltaY: 0, lastDeltaZ: -128 },
      }),
    );
    expect(cache.posZ[0]!).toBeCloseTo(firstZ + 128, 4);

    // Timer never freezes mid-hop and repeats cleanly
    expect(evaluateGoalSpectatorTimer(10.0, 0.0, false)).toBe(0);
    let sawActive = false;
    let sawRest = false;
    for (let t = 0; t <= 12; t += 0.2) {
      const val = evaluateGoalSpectatorTimer(t, 0.5, true);
      expect(val).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThanOrEqual(CHILD_CELEBRATION_DURATION_SEC);
      if (val > 0) sawActive = true;
      if (val === 0) sawRest = true;
    }
    expect(sawActive).toBe(true);
    expect(sawRest).toBe(true);

    cache.reset();
    expect(cache.count).toBe(0);
  });

  it('renders organic curved GoalVillageRailings in 2 instanced draw calls across full Ch 12 length with rebase parity and 0 leaks', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const materials = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const railings = new GoalVillageRailings(gfx, materials, outlineMat);

    try {
      expect(railings.bodyMesh.frustumCulled).toBe(false);
      expect(railings.outlineMesh.frustumCulled).toBe(false);
      expect(railings.bodyMesh.castShadow).toBe(true);
      expect(railings.outlineMesh.castShadow).toBe(false);

      // Outside Goal Stage -> 0 instances
      railings.sync(createStubSimState());
      expect(railings.activeSegmentCount).toBe(0);

      // Populate full-length Ch 12 organic railings
      const layout = generateGoalVillageLayout(12, 777);
      const expectedSegments =
        layout.leftRail.s.length - 1 + (layout.rightRail.s.length - 1);
      expect(expectedSegments).toBeLessThanOrEqual(128);
      const goalSeg = createStubSegmentView({
        id: 30,
        isGoalStage: true,
        goalThemeId: 'alpine_village',
        goalVillageLayout: layout,
      });
      railings.sync(createStubSimState({ trailWindow: createStubTrailWindow({ curr: goalSeg }) }));
      expect(railings.activeSegmentCount).toBe(expectedSegments);
      expect(railings.bodyMesh.count).toBe(expectedSegments);
      expect(railings.outlineMesh.count).toBe(expectedSegments);

      const m = new THREE.Matrix4();
      const p0 = new THREE.Vector3();
      railings.bodyMesh.getMatrixAt(0, m);
      p0.setFromMatrixPosition(m);

      // Rebase shifts instances cleanly
      const shiftedGoalSeg = createStubSegmentView({
        id: 30,
        isGoalStage: true,
        goalThemeId: 'alpine_village',
        goalVillageLayout: layout,
        sampleSpineFrame(s, out) {
          out.posX = 0;
          out.posY = 0;
          out.posZ = -s + 128;
          out.forwardX = 0;
          out.forwardY = 0;
          out.forwardZ = -1;
          out.rightX = 1;
          out.rightY = 0;
          out.rightZ = 0;
          out.yawRad = 0;
          out.pitchRad = 0;
          out.bankRad = 0;
          out.curvature = 0;
          out.halfWidth = 28;
          out.skirtWidth = 14;
          out.dividerHalfWidth = 0;
        },
      });
      railings.sync(
        createStubSimState({
          trailWindow: createStubTrailWindow({ curr: shiftedGoalSeg }),
          rebase: { rebaseCount: 1, offsetX: 0, offsetY: 0, offsetZ: -128, lastDeltaX: 0, lastDeltaY: 0, lastDeltaZ: -128 },
        }),
      );
      const p1 = new THREE.Vector3();
      railings.bodyMesh.getMatrixAt(0, m);
      p1.setFromMatrixPosition(m);
      expect(p1.z).toBeCloseTo(p0.z + 128, 4);

      // Sloped terrain tilts segment pitch cleanly (dy !== 0)
      const slopedField = {
        ...createStubSimState().mountainField!,
        fieldRevision: 99,
        evaluateHeight: (_wx: number, wz: number) => wz * 0.2,
      };
      railings.sync(
        createStubSimState({
          trailWindow: createStubTrailWindow({ curr: goalSeg }),
          mountainField: slopedField,
        }),
      );
      const q = new THREE.Quaternion();
      const sc = new THREE.Vector3();
      const eul = new THREE.Euler(0, 0, 0, 'YXZ');
      railings.bodyMesh.getMatrixAt(0, m);
      m.decompose(p1, q, sc);
      eul.setFromQuaternion(q, 'YXZ');
      expect(Math.abs(eul.x)).toBeGreaterThan(0.05);

      railings.reset();
      expect(railings.activeSegmentCount).toBe(0);
    } finally {
      gfx.disposeObject(railings.rootGroup);
      tracker.disposeAll();
    }
    expect(tracker.checkLeaks(20, true).totalLeaks).toBe(0);
  });
});
