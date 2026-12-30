import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  computeGoalVillageSideCheerRatio,
  createGoalVillageCheerTimelineSample,
  generateGoalVillageLayout,
  GOAL_VILLAGE_CHEER_ENTRY_DELAY_SEC,
  sampleGoalVillageCheerTimeline,
} from '../../../content/goalVillage';
import {
  createStubSegmentView,
  createStubSimState,
  createStubTerrainField,
  createStubTrailWindow,
} from '../../../test/simTestFixtures';
import {
  createGoalSpectatorIdleMotionOut,
  evaluateGoalSpectatorIdleMotion,
  evaluateGoalSpectatorTimer,
  evaluateGoalSpectatorTimerFromSample,
  GOAL_SPECTATOR_ROAM_MAX_S_M,
  GOAL_SPECTATOR_ROAM_MAX_X_M,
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

    // Independent Left/Right timers lock strictly to their own side's M/N timeline (zero jumping in silence!)
    const leftScratch = createGoalVillageCheerTimelineSample();
    const rightScratch = createGoalVillageCheerTimelineSample();
    const goalSeed = 4242;
    const offsets = [0.0, 0.37, 0.91, 1.44, 2.03, 2.79];
    expect(evaluateGoalSpectatorTimer(10.0, goalSeed, 0.0, false, 1.0, -1)).toBe(0);
    expect(evaluateGoalSpectatorTimer(0.1, goalSeed, 0.0, true, 1.0, 1)).toBe(0);
    expect(evaluateGoalSpectatorTimer(5.0, goalSeed, 0.0, true, 0, -1)).toBe(0);

    const totalSec = 160;
    const stepSec = 0.05;
    const totalSteps = Math.round(totalSec / stepSec);
    for (const overallR of [0, 0.5, 1.0]) {
      const sideR = 0.5 * overallR;
      let sawLeftOnly = false;
      let sawRightOnly = false;
      let leftActiveSteps = 0;
      let rightActiveSteps = 0;
      let leftSampleActive = 0;
      let rightSampleActive = 0;
      for (let i = 0; i < totalSteps; i++) {
        const t = GOAL_VILLAGE_CHEER_ENTRY_DELAY_SEC + i * stepSec;
        sampleGoalVillageCheerTimeline(t, goalSeed, sideR, leftScratch, -1);
        sampleGoalVillageCheerTimeline(t, goalSeed, sideR, rightScratch, 1);
        if (leftScratch.active) leftSampleActive++;
        if (rightScratch.active) rightSampleActive++;
        if (leftScratch.active && !rightScratch.active) sawLeftOnly = true;
        if (rightScratch.active && !leftScratch.active) sawRightOnly = true;

        let anyLeftJump = false;
        let anyRightJump = false;
        for (const off of offsets) {
          const valL = evaluateGoalSpectatorTimerFromSample(leftScratch, off);
          const valR = evaluateGoalSpectatorTimerFromSample(rightScratch, off);
          expect(valL).toBeGreaterThanOrEqual(0);
          expect(valL).toBeLessThanOrEqual(CHILD_CELEBRATION_DURATION_SEC);
          expect(valR).toBeGreaterThanOrEqual(0);
          expect(valR).toBeLessThanOrEqual(CHILD_CELEBRATION_DURATION_SEC);
          if (!leftScratch.active) {
            expect(valL, `left child jumped silently overallR=${overallR} t=${t}`).toBe(0);
          }
          if (!rightScratch.active) {
            expect(valR, `right child jumped silently overallR=${overallR} t=${t}`).toBe(0);
          }
          if (valL > 0) {
            anyLeftJump = true;
            expect(CHILD_CELEBRATION_DURATION_SEC - valL).toBeLessThan(2.04);
          }
          if (valR > 0) {
            anyRightJump = true;
            expect(CHILD_CELEBRATION_DURATION_SEC - valR).toBeLessThan(2.04);
          }
        }
        if (anyLeftJump) leftActiveSteps++;
        if (anyRightJump) rightActiveSteps++;
      }
      if (overallR === 0) {
        expect(leftActiveSteps).toBe(0);
        expect(rightActiveSteps).toBe(0);
      } else {
        expect(sawLeftOnly).toBe(true);
        expect(sawRightOnly).toBe(true);
        const leftEmp = leftActiveSteps / totalSteps;
        const rightEmp = rightActiveSteps / totalSteps;
        const leftSampleEmp = leftSampleActive / totalSteps;
        const rightSampleEmp = rightSampleActive / totalSteps;
        expect(Math.abs(leftSampleEmp - sideR)).toBeLessThanOrEqual(0.03);
        expect(Math.abs(rightSampleEmp - sideR)).toBeLessThanOrEqual(0.03);
        expect(Math.abs(leftEmp - leftSampleEmp)).toBeLessThanOrEqual(0.01);
        expect(Math.abs(rightEmp - rightSampleEmp)).toBeLessThanOrEqual(0.01);
      }
    }

    cache.reset();
    expect(cache.count).toBe(0);
  });

  it('strolls and fidgets village children within safe bounds on the terrain tangent plane with 0 extra terrain evals and 0 cheering teleport', () => {
    // 1. Pure idle motion bounds, walk/pause variety, and facing turns
    const out = createGoalSpectatorIdleMotionOut();
    for (const phase of [0.0, 0.73, 1.85, 3.12]) {
      let minS = Infinity;
      let maxS = -Infinity;
      let sawWalk = false;
      let sawBob = false;
      let sawPause = false;
      let sawFlipTrue = false;
      let sawFlipFalse = false;
      for (let i = 0; i <= 400; i++) {
        evaluateGoalSpectatorIdleMotion(i * 0.05, phase, phase < 1.5, out);
        expect(Math.abs(out.offsetS)).toBeLessThanOrEqual(GOAL_SPECTATOR_ROAM_MAX_S_M + 1e-6);
        expect(Math.abs(out.offsetX)).toBeLessThanOrEqual(GOAL_SPECTATOR_ROAM_MAX_X_M + 1e-6);
        expect(out.stepBobY).toBeGreaterThanOrEqual(0);
        expect(out.stepBobY).toBeLessThanOrEqual(0.09);
        minS = Math.min(minS, out.offsetS);
        maxS = Math.max(maxS, out.offsetS);
        if (out.walkSpeed01 > 0.3) sawWalk = true;
        if (out.stepBobY > 0.02) sawBob = true;
        if (out.walkSpeed01 === 0 && out.stepBobY === 0) sawPause = true;
        if (out.flipX) sawFlipTrue = true;
        else sawFlipFalse = true;
      }
      expect(maxS - minS).toBeGreaterThan(0.25);
      expect(sawWalk).toBe(true);
      expect(sawBob).toBe(true);
      expect(sawPause).toBe(true);
      expect(sawFlipTrue && sawFlipFalse).toBe(true);
    }

    // 2. Cache motion, sloped tangent-plane parity, duplicate-sync dedup, and zero teleport into cheering
    const ch2Layout = generateGoalVillageLayout(2, 1337);
    const goalSeg = createStubSegmentView({
      id: 30,
      isGoalStage: true,
      goalThemeId: 'alpine_village',
      goalVillageLayout: ch2Layout,
    });
    const nxRaw = 0.15;
    const nyRaw = 0.98;
    const nzRaw = 0.12;
    const nLen = Math.hypot(nxRaw, nyRaw, nzRaw);
    const nx = nxRaw / nLen;
    const ny = nyRaw / nLen;
    const nz = nzRaw / nLen;
    let evalCalls = 0;
    const slopedField = createStubTerrainField({
      evaluate(_wx, _wz, mOut) {
        evalCalls++;
        mOut.heightY = 10;
        mOut.normalX = nx;
        mOut.normalY = ny;
        mOut.normalZ = nz;
        return mOut;
      },
    });

    const cache = new GoalSpectatorPlacementCache();
    const baseState = createStubSimState({
      worldGeneration: 1,
      elapsedSec: 0,
      trailWindow: createStubTrailWindow({ curr: goalSeg }),
      mountainField: slopedField,
      campaign: {
        active: true,
        inGoalStage: true,
        levelNumber: 2,
        levelScore: 0,
        levelMaxScore: 4000,
        goalStageElapsedSec: 0,
        goalStageSeed: 4242,
      },
    });
    cache.sync(baseState);
    expect(cache.count).toBe(ch2Layout.spectators.length);
    const initialEvalCalls = evalCalls;
    const startX = Float32Array.from(cache.posX.subarray(0, cache.count));
    const startY = Float32Array.from(cache.posY.subarray(0, cache.count));
    const startZ = Float32Array.from(cache.posZ.subarray(0, cache.count));

    // Advance idle time with score=0 -> 0 extra terrain evals, visible motion, strictly on tangent plane
    const idleState = createStubSimState({
      worldGeneration: 1,
      elapsedSec: 2.0,
      trailWindow: createStubTrailWindow({ curr: goalSeg }),
      mountainField: slopedField,
      campaign: {
        active: true,
        inGoalStage: true,
        levelNumber: 2,
        levelScore: 0,
        levelMaxScore: 4000,
        goalStageElapsedSec: 2.0,
        goalStageSeed: 4242,
      },
    });
    cache.sync(idleState);
    expect(evalCalls).toBe(initialEvalCalls);
    let anyMoved = false;
    for (let k = 0; k < cache.count; k++) {
      const dx = cache.posX[k]! - startX[k]!;
      const dy = cache.posY[k]! - startY[k]!;
      const dz = cache.posZ[k]! - startZ[k]!;
      if (Math.hypot(dx, dz) > 0.05) anyMoved = true;
      expect(Math.abs(dx * nx + dy * ny + dz * nz)).toBeLessThan(1e-5);
    }
    expect(anyMoved).toBe(true);

    // Calling sync() twice at the same timestamp must not advance positions or timers
    const snapX = cache.posX[0]!;
    const snapY = cache.posY[0]!;
    const snapZ = cache.posZ[0]!;
    cache.sync(idleState);
    expect(cache.posX[0]!).toBe(snapX);
    expect(cache.posY[0]!).toBe(snapY);
    expect(cache.posZ[0]!).toBe(snapZ);

    // Transitioning a side into cheering plants feet right where standing (0 teleport) & clears idle bob
    const timelineScratch = createGoalVillageCheerTimelineSample();
    const expectedSideCheerRatio = computeGoalVillageSideCheerRatio(3200, 4000, 2);
    expect(expectedSideCheerRatio).toBeCloseTo(0.5, 6);
    let cheerT = -1;
    let cheerSide: -1 | 1 = -1;
    for (let i = 0; i < 400 && cheerT < 0; i++) {
      const t = GOAL_VILLAGE_CHEER_ENTRY_DELAY_SEC + i * 0.05;
      for (const s of [-1, 1] as const) {
        sampleGoalVillageCheerTimeline(t, 4242, expectedSideCheerRatio, timelineScratch, s);
        if (timelineScratch.active) {
          cheerT = t;
          cheerSide = s;
          break;
        }
      }
    }
    expect(cheerT).toBeGreaterThan(0);
    const cheerState = createStubSimState({
      worldGeneration: 1,
      elapsedSec: 2.0 + cheerT,
      trailWindow: createStubTrailWindow({ curr: goalSeg }),
      mountainField: slopedField,
      campaign: {
        active: true,
        inGoalStage: true,
        levelNumber: 2,
        levelScore: 3200,
        levelMaxScore: 4000,
        goalStageElapsedSec: cheerT,
        goalStageSeed: 4242,
      },
    });
    const preCheerX = Float32Array.from(cache.posX.subarray(0, cache.count));
    const preCheerZ = Float32Array.from(cache.posZ.subarray(0, cache.count));
    cache.sync(cheerState);
    const cheerIdx = ch2Layout.spectators.findIndex((s) => (s.x < 0 ? -1 : 1) === cheerSide);
    expect(cheerIdx).toBeGreaterThanOrEqual(0);
    expect(cache.idleBobY[cheerIdx]!).toBe(0);
    // Advance one more frame while cheering -> child stays firmly planted (0 drift)
    const afterCheerX = cache.posX[cheerIdx]!;
    const afterCheerY = cache.posY[cheerIdx]!;
    const afterCheerZ = cache.posZ[cheerIdx]!;
    const cheerNextState = createStubSimState({
      worldGeneration: 1,
      elapsedSec: 2.0 + cheerT + 0.05,
      trailWindow: createStubTrailWindow({ curr: goalSeg }),
      mountainField: slopedField,
      campaign: {
        active: true,
        inGoalStage: true,
        levelNumber: 2,
        levelScore: 3200,
        levelMaxScore: 4000,
        goalStageElapsedSec: cheerT + 0.05,
        goalStageSeed: 4242,
      },
    });
    cache.sync(cheerNextState);
    expect(cache.posX[cheerIdx]!).toBe(afterCheerX);
    expect(cache.posY[cheerIdx]!).toBe(afterCheerY);
    expect(cache.posZ[cheerIdx]!).toBe(afterCheerZ);
    expect(Math.hypot(afterCheerX - preCheerX[cheerIdx]!, afterCheerZ - preCheerZ[cheerIdx]!)).toBeLessThanOrEqual(
      Math.hypot(GOAL_SPECTATOR_ROAM_MAX_S_M * 2, GOAL_SPECTATOR_ROAM_MAX_X_M * 2) + 1e-5,
    );
    expect(evalCalls).toBe(initialEvalCalls);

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
