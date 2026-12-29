import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  BRIDGE_PORTAL_CLEARANCE_SPECS,
  CAMERA_CANOPY_CLEARANCE_SPECS,
  CAMERA_STRUCTURE_CLEARANCE_SPECS,
  computeGateCameraClearHeightM,
  computeGateHalfSpanM,
  computeMaxSceneryCanopyHeightM,
  GATE_CLEARANCE_SPECS,
  GATE_UPRIGHT_COLLIDER_SPECS,
  resolveHazardCameraEnvelope,
  SCENERY_SPAWN_SPECS,
} from '../../../content/cameraClearance';
import {
  FOLK_AFRAME_COLLIDER,
  FOLK_LOG_COLLIDER,
  LANTERN_POST_COLLIDER,
} from '../../../content/deliveryZones';
import {
  VILLAGE_CHURCH_COLLIDER,
  VILLAGE_COTTAGE_COLLIDER,
  VILLAGE_GRAND_CHALET_COLLIDER,
  VILLAGE_TIMBER_HOUSE_COLLIDER,
} from '../../../content/goalVillage';
import { HAZARD_BOULDER_LARGE, HAZARD_PINE_TREE } from '../../../content/hazards';
import { DEFAULT_SCENERY_TIER_RULES } from '../../../content/sceneryRules';
import { getAllRegisteredStages } from '../../../content/stages';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import {
  CHAPTER_GATE_HEADERS,
  createChapterGateAssets,
  createChapterGateObject,
} from '../models/chapterGateModel';
import { buildFolkAFrameGeometries } from '../models/folkAFrameModel';
import { buildFolkCabinGeometries } from '../models/folkCabinModel';
import { buildLanternPostGeometries } from '../models/lanternPostModel';
import { buildVillageChurchGeometries } from '../models/villageChurchModel';
import { buildVillageCottageGeometries } from '../models/villageCottageModel';
import { buildVillageGrandChaletGeometries } from '../models/villageGrandChaletModel';
import { buildVillageTimberHouseGeometries } from '../models/villageTimberHouseModel';
import {
  buildRockGeometry,
  computeHazardRockScale,
  LARGE_BOULDER_ARCHETYPES,
  LARGE_SPIKY_ARCHETYPES,
} from '../models/rockModels';
import {
  buildSuspensionBridgeGeometry,
  buildTimberArchBridgeGeometry,
  SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
} from '../models/snowBridgeModel';
import { createTrailGateAssets, createTrailGateObject } from '../models/trailGateModel';
import { createSmoothOutlineMaterial } from '../outlineShader';
import { TREE_FRAME_PROPORTIONS } from '../spriteAtlas';
import { createSharedToonMaterials } from '../toonMaterials';

function expandBoxByVisibleMeshes(box: THREE.Box3, root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (!obj.visible) return;
    if (obj instanceof THREE.Mesh) {
      box.expandByObject(obj);
    }
  });
}

describe('Camera clearance cross-layer parity', () => {
  it('keeps trail gate and chapter gate overhead undersides safely above CameraRig ceiling across widths and styles', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const materials = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const trailAssets = createTrailGateAssets(gfx, materials, outlineMat);
    const chapterAssets = createChapterGateAssets(gfx, materials, outlineMat);
    const trailGate = createTrailGateObject(gfx, trailAssets, 'powder-bowl', 'hanging');
    const chapterGate = createChapterGateObject(gfx, chapterAssets, 'chapter_1');

    try {
      const box = new THREE.Box3();
      for (const gateHalfWidth of [8, 10, 12, 14, 16]) {
        const halfSpan = computeGateHalfSpanM(gateHalfWidth);
        const clearY = computeGateCameraClearHeightM(halfSpan);
        for (const signStyle of ['hanging', 'mounted'] as const) {
          trailGate.setBadge('powder-bowl', gateHalfWidth, signStyle);
          trailGate.group.updateMatrixWorld(true);
          box.makeEmpty();
          const beam = trailGate.group.getObjectByName('TrailGateBeamHolder');
          if (beam) expandBoxByVisibleMeshes(box, beam);
          const signName = signStyle === 'hanging' ? 'ForkArchHangingSign' : 'ForkArchMountedSign';
          const sign = trailGate.group.getObjectByName(signName);
          if (sign && sign.visible) expandBoxByVisibleMeshes(box, sign);
          expect(box.isEmpty()).toBe(false);
          expect(
            box.min.y,
            `trailGate(${signStyle}, hw=${gateHalfWidth}) underside=${box.min.y.toFixed(3)} clearY=${clearY.toFixed(3)}`,
          ).toBeGreaterThanOrEqual(clearY + 0.85);
        }
      }

      for (const header of CHAPTER_GATE_HEADERS) {
        for (const gateHalfWidth of [9, 12, 16]) {
          const halfSpan = computeGateHalfSpanM(gateHalfWidth);
          const clearY = computeGateCameraClearHeightM(halfSpan);
          chapterGate.setConfig('chapter_1', gateHalfWidth, 'bear', 'owl', header);
          chapterGate.group.updateMatrixWorld(true);
          box.makeEmpty();
          const beam = chapterGate.group.getObjectByName('ChapterGateBeamHolder');
          if (beam) expandBoxByVisibleMeshes(box, beam);
          const canopy = chapterGate.group.getObjectByName('ChapterGateCanopyHolder');
          if (canopy) expandBoxByVisibleMeshes(box, canopy);
          expect(box.isEmpty()).toBe(false);
          expect(
            box.min.y,
            `chapterGate(${header}, hw=${gateHalfWidth}) underside=${box.min.y.toFixed(3)} clearY=${clearY.toFixed(3)}`,
          ).toBeGreaterThanOrEqual(clearY + 0.85);
        }
      }

      expect(GATE_CLEARANCE_SPECS.minHalfSpanM).toBeLessThan(GATE_CLEARANCE_SPECS.maxHalfSpanM);
    } finally {
      gfx.disposeObject(trailGate.group);
      gfx.disposeObject(chapterGate.group);
      tracker.disposeAll();
    }

    expect(tracker.checkLeaks(20, true).totalLeaks).toBe(0);
  });

  it('keeps folk cabin and A-frame meshes within collider + CameraRig lift envelope', () => {
    const cabin = buildFolkCabinGeometries();
    const aframe = buildFolkAFrameGeometries();
    const villageCottage = buildVillageCottageGeometries();
    const villageChurch = buildVillageChurchGeometries();
    const villageTimber = buildVillageTimberHouseGeometries();
    const villageChalet = buildVillageGrandChaletGeometries();
    try {
      const checks = [
        { name: 'folk_log', geo: cabin.cabinGeo, collider: FOLK_LOG_COLLIDER },
        { name: 'folk_aframe', geo: aframe.chaletGeo, collider: FOLK_AFRAME_COLLIDER },
        { name: 'village_cottage', geo: villageCottage.cottageGeo, collider: VILLAGE_COTTAGE_COLLIDER },
        { name: 'village_church', geo: villageChurch.churchGeo, collider: VILLAGE_CHURCH_COLLIDER },
        { name: 'village_timber_house', geo: villageTimber.houseGeo, collider: VILLAGE_TIMBER_HOUSE_COLLIDER },
        { name: 'village_grand_chalet', geo: villageChalet.chaletGeo, collider: VILLAGE_GRAND_CHALET_COLLIDER },
      ];
      for (const { name, geo, collider } of checks) {
        geo.computeBoundingBox();
        const box = geo.boundingBox!;
        if (collider.cameraLiftOver !== false) {
          expect(
            box.max.y,
            `${name} peak ${box.max.y.toFixed(3)} exceeds lift envelope`,
          ).toBeLessThanOrEqual(collider.height + CAMERA_STRUCTURE_CLEARANCE_SPECS.liftTopMarginM);
        }

        const offX = collider.offsetX ?? 0;
        const offZ = collider.offsetZ ?? 0;
        const maxCornerR = Math.max(
          Math.hypot(box.min.x - offX, box.min.z - offZ),
          Math.hypot(box.min.x - offX, box.max.z - offZ),
          Math.hypot(box.max.x - offX, box.min.z - offZ),
          Math.hypot(box.max.x - offX, box.max.z - offZ),
        );
        const expectedR =
          Math.hypot(collider.halfWidth, collider.halfDepth) +
          CAMERA_STRUCTURE_CLEARANCE_SPECS.sightlineRadiusPadM;
        expect(
          maxCornerR,
          `${name} corner radius ${maxCornerR.toFixed(3)} exceeds sightline radius ${expectedR.toFixed(3)}`,
        ).toBeLessThanOrEqual(expectedR);
      }
    } finally {
      cabin.cabinGeo.dispose();
      cabin.cabinGlowGeo.dispose();
      cabin.cabinSmokeGeo.dispose();
      aframe.chaletGeo.dispose();
      aframe.chaletGlowGeo.dispose();
      villageCottage.cottageGeo.dispose();
      villageCottage.cottageGlowGeo.dispose();
      villageChurch.churchGeo.dispose();
      villageChurch.churchGlowGeo.dispose();
      villageTimber.houseGeo.dispose();
      villageTimber.houseGlowGeo.dispose();
      villageChalet.chaletGeo.dispose();
      villageChalet.chaletGlowGeo.dispose();
    }
  });

  it('keeps tall hazard visuals (pine trees and large boulders/spires) inside resolveHazardCameraEnvelope', () => {
    const env = { radius: 0, height: 0, topMarginM: 0 };
    resolveHazardCameraEnvelope(
      HAZARD_PINE_TREE,
      HAZARD_PINE_TREE.collider.radius,
      HAZARD_PINE_TREE.collider.height,
      1.0,
      env,
    );
    for (const [frameName, prop] of Object.entries(TREE_FRAME_PROPORTIONS)) {
      if (!prop) continue;
      const visH = SCENERY_SPAWN_SPECS.onPisteTreeBaseHeightM * prop.heightScale;
      const visHalfW = 0.5 * visH * prop.aspect;
      expect(
        visH,
        `pine frame ${frameName} height ${visH.toFixed(3)}`,
      ).toBeLessThanOrEqual(env.height + env.topMarginM);
      expect(
        visHalfW,
        `pine frame ${frameName} halfWidth ${visHalfW.toFixed(3)}`,
      ).toBeLessThanOrEqual(env.radius + 0.5);
    }

    resolveHazardCameraEnvelope(
      HAZARD_BOULDER_LARGE,
      HAZARD_BOULDER_LARGE.collider.radius,
      HAZARD_BOULDER_LARGE.collider.height,
      1.0,
      env,
    );
    const scale = new THREE.Vector3();
    for (const archetype of [...LARGE_BOULDER_ARCHETYPES, ...LARGE_SPIKY_ARCHETYPES]) {
      computeHazardRockScale(
        archetype,
        HAZARD_BOULDER_LARGE.collider.radius,
        HAZARD_BOULDER_LARGE.collider.height,
        1.0,
        scale,
      );
      for (const snowy of [false, true]) {
        const geo = buildRockGeometry(archetype, snowy);
        try {
          geo.computeBoundingBox();
          const maxY = geo.boundingBox!.max.y * scale.y;
          expect(
            maxY,
            `boulder_large(${archetype}, snowy=${snowy}) maxY=${maxY.toFixed(3)}`,
          ).toBeLessThanOrEqual(env.height + env.topMarginM);
        } finally {
          geo.dispose();
        }
      }
    }
  });

  it('keeps off-piste canopy clearance aligned with scenery rules across all stages', () => {
    const defaultMaxCanopy = computeMaxSceneryCanopyHeightM(DEFAULT_SCENERY_TIER_RULES);
    expect(CAMERA_CANOPY_CLEARANCE_SPECS.canopyTopOffsetM).toBeGreaterThanOrEqual(defaultMaxCanopy);
    for (const stage of getAllRegisteredStages()) {
      const rules = stage.layout.scenery.tierRules ?? DEFAULT_SCENERY_TIER_RULES;
      const maxH = computeMaxSceneryCanopyHeightM(rules);
      expect(
        CAMERA_CANOPY_CLEARANCE_SPECS.canopyTopOffsetM,
        `stage ${stage.id} canopy height ${maxH.toFixed(2)}`,
      ).toBeGreaterThanOrEqual(maxH);
    }
    expect(CAMERA_CANOPY_CLEARANCE_SPECS.offPisteRampStartWeight).toBeGreaterThan(
      SCENERY_SPAWN_SPECS.pisteWeightMax,
    );
    expect(CAMERA_CANOPY_CLEARANCE_SPECS.offPisteMinNormalY).toBeLessThanOrEqual(
      SCENERY_SPAWN_SPECS.minNormalY,
    );
  });

  it('keeps lantern post and gate upright colliders aligned with procedural post geometry', () => {
    const lanternSingle = buildLanternPostGeometries('single');
    const lanternDouble = buildLanternPostGeometries('double');
    try {
      for (const geo of [lanternSingle.bodyGeo, lanternDouble.bodyGeo]) {
        geo.computeBoundingBox();
        const box = geo.boundingBox!;
        expect(LANTERN_POST_COLLIDER.height).toBeGreaterThanOrEqual(box.max.y - 0.5);
        expect(LANTERN_POST_COLLIDER.skirtDepth ?? 0).toBeGreaterThanOrEqual(-box.min.y - 0.1);
        expect(LANTERN_POST_COLLIDER.halfWidth).toBeGreaterThanOrEqual(0.21);
        expect(LANTERN_POST_COLLIDER.halfDepth).toBeGreaterThanOrEqual(0.21);
      }
    } finally {
      lanternSingle.bodyGeo.dispose();
      lanternSingle.glowGeo.dispose();
      lanternSingle.glassGeo.dispose();
      lanternDouble.bodyGeo.dispose();
      lanternDouble.glowGeo.dispose();
      lanternDouble.glassGeo.dispose();
    }

    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const materials = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const trailAssets = createTrailGateAssets(gfx, materials, outlineMat);
    const chapterAssets = createChapterGateAssets(gfx, materials, outlineMat);
    const trailGate = createTrailGateObject(gfx, trailAssets, 'powder-bowl', 'hanging');
    const chapterGate = createChapterGateObject(gfx, chapterAssets, 'chapter_1');
    try {
      const halfSpan = computeGateHalfSpanM(12);
      trailGate.setBadge('powder-bowl', 12, 'hanging');
      trailGate.group.updateMatrixWorld(true);
      const tLeft = trailGate.group.getObjectByName('TrailGateLeftPost')!;
      const tRight = trailGate.group.getObjectByName('TrailGateRightPost')!;
      expect(tLeft.position.x).toBeCloseTo(-halfSpan, 4);
      expect(tRight.position.x).toBeCloseTo(halfSpan, 4);
      const tPostMesh = trailGate.group.getObjectByName('TrailGateLeftPostMesh') as THREE.Mesh;
      tPostMesh.geometry.computeBoundingBox();
      expect(GATE_UPRIGHT_COLLIDER_SPECS.trailGate.halfWidth).toBeGreaterThanOrEqual(0.75);
      expect(GATE_UPRIGHT_COLLIDER_SPECS.trailGate.halfDepth).toBeGreaterThanOrEqual(0.65);
      expect(GATE_UPRIGHT_COLLIDER_SPECS.trailGate.height).toBeGreaterThanOrEqual(10.5);
      expect(GATE_UPRIGHT_COLLIDER_SPECS.trailGate.height).toBeLessThanOrEqual(
        tPostMesh.geometry.boundingBox!.max.y,
      );

      chapterGate.setConfig('chapter_1', 12, 'bear', 'owl', 'trussGable');
      chapterGate.group.updateMatrixWorld(true);
      const cLeft = chapterGate.group.getObjectByName('ChapterGateLeftPost')!;
      const cRight = chapterGate.group.getObjectByName('ChapterGateRightPost')!;
      expect(cLeft.position.x).toBeCloseTo(-halfSpan, 4);
      expect(cRight.position.x).toBeCloseTo(halfSpan, 4);
      expect(GATE_UPRIGHT_COLLIDER_SPECS.chapterGate.halfWidth).toBeGreaterThanOrEqual(1.0);
      expect(GATE_UPRIGHT_COLLIDER_SPECS.chapterGate.halfDepth).toBeGreaterThanOrEqual(1.0);
      expect(GATE_UPRIGHT_COLLIDER_SPECS.chapterGate.height).toBeGreaterThanOrEqual(10.5);
    } finally {
      gfx.disposeObject(trailGate.group);
      gfx.disposeObject(chapterGate.group);
      tracker.disposeAll();
    }
    expect(tracker.checkLeaks(20, true).totalLeaks).toBe(0);
  });

  it('keeps both crevasse bridge portals clear overhead across the inner riding corridor', () => {
    const suspensionGeo = buildSuspensionBridgeGeometry();
    const archGeo = buildTimberArchBridgeGeometry();
    const innerHalfW = BRIDGE_PORTAL_CLEARANCE_SPECS.clearInnerHalfWidthM - 0.1;
    const minCheckY = SNOW_BRIDGE_GUARDRAIL_HEIGHT_M + 0.8;
    const minAllowedOverheadY = BRIDGE_PORTAL_CLEARANCE_SPECS.lintelUndersideY - 0.05;
    try {
      for (const [label, geo] of [
        ['suspension', suspensionGeo],
        ['arch', archGeo],
      ] as const) {
        const pos = geo.getAttribute('position');
        expect(pos, label).toBeDefined();
        let sawOverhead = false;
        let lowestOverhead = Infinity;
        for (let i = 0; i < pos!.count; i++) {
          const x = pos!.getX(i);
          const y = pos!.getY(i);
          if (Math.abs(x) <= innerHalfW && y > minCheckY) {
            sawOverhead = true;
            if (y < lowestOverhead) lowestOverhead = y;
          }
        }
        expect(sawOverhead, `${label} should have overhead portal vertices`).toBe(true);
        expect(lowestOverhead, `${label} lowestOverhead=${lowestOverhead.toFixed(3)}`).toBeGreaterThanOrEqual(
          minAllowedOverheadY,
        );
      }
    } finally {
      suspensionGeo.dispose();
      archGeo.dispose();
    }
  });
});
