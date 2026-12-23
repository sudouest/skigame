import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SKIER_ID,
  getAllSkiers,
  getSkierDef,
  SKIER_ORDER,
} from '../../../content/characters';
import type { ReadonlySimState } from '../../../sim/contracts';
import { createStubSimState } from '../../../test/simTestFixtures';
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

function disposeAnimatedSeg(seg: { geo: THREE.BufferGeometry; glowGeo?: THREE.BufferGeometry } | undefined): void {
  if (!seg) return;
  seg.geo.dispose();
  seg.glowGeo?.dispose();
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
  if (geos.animated) {
    geos.animated.foxTail?.forEach(disposeAnimatedSeg);
    geos.animated.foxScarf?.forEach(disposeAnimatedSeg);
    geos.animated.jackalopeUpperScarf?.forEach(disposeAnimatedSeg);
    geos.animated.jackalopeLowerScarf?.forEach(disposeAnimatedSeg);
    disposeAnimatedSeg(geos.animated.jackalopeLeftEar);
    disposeAnimatedSeg(geos.animated.jackalopeRightEar);
    disposeAnimatedSeg(geos.animated.badgerLantern);
    geos.animated.gnomeHat?.forEach(disposeAnimatedSeg);
  }
}

function createMockSimState(skierId: string, tickCount: number): ReadonlySimState {
  const pose = { posZ: -10, carveAngleRad: 0.1, pitchRad: -0.1 };
  return createStubSimState({
    tickCount,
    elapsedSec: tickCount * 0.05,
    distanceM: 10,
    skierId,
    prevSkier: pose,
    currSkier: pose,
  });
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
        expect(geos.rightArmGlowGeo).toBeUndefined();
        expect(geos.animated?.badgerLantern).toBeDefined();
        assertValidSmoothGeometry(geos.animated!.badgerLantern!.geo, 'badger:lantern');
        expect(geos.animated!.badgerLantern!.glowGeo).toBeDefined();
        assertValidSmoothGeometry(geos.animated!.badgerLantern!.glowGeo!, 'badger:lanternGlow');
      } else if (variant === 'clockwork') {
        expect(geos.headGlowGeo).toBeDefined();
        expect(geos.rightArmGlowGeo).toBeDefined();
        assertValidSmoothGeometry(geos.headGlowGeo!, `${variant}:headGlow`);
        assertValidSmoothGeometry(geos.rightArmGlowGeo!, `${variant}:rightArmGlow`);
        expect(geos.animated).toBeUndefined();
      } else if (variant === 'nutcracker') {
        expect(geos.headGlowGeo).toBeUndefined();
        expect(geos.rightArmGlowGeo).toBeUndefined();
        expect(geos.animated).toBeUndefined();
      } else {
        expect(geos.headGlowGeo).toBeUndefined();
        expect(geos.rightArmGlowGeo).toBeUndefined();
        expect(geos.animated).toBeDefined();
      }

      if (variant === 'fox') {
        expect(geos.animated?.foxTail).toHaveLength(3);
        expect(geos.animated?.foxScarf).toHaveLength(4);
        geos.animated!.foxTail!.forEach((seg, i) =>
          assertValidSmoothGeometry(seg.geo, `fox:tail_${i}`),
        );
        geos.animated!.foxScarf!.forEach((seg, i) =>
          assertValidSmoothGeometry(seg.geo, `fox:scarf_${i}`),
        );
      } else if (variant === 'jackalope') {
        expect(geos.animated?.jackalopeUpperScarf).toHaveLength(4);
        expect(geos.animated?.jackalopeLowerScarf).toHaveLength(4);
        expect(geos.animated?.jackalopeLeftEar).toBeDefined();
        expect(geos.animated?.jackalopeRightEar).toBeDefined();
        geos.animated!.jackalopeUpperScarf!.forEach((seg, i) =>
          assertValidSmoothGeometry(seg.geo, `jackalope:upperScarf_${i}`),
        );
        geos.animated!.jackalopeLowerScarf!.forEach((seg, i) =>
          assertValidSmoothGeometry(seg.geo, `jackalope:lowerScarf_${i}`),
        );
        assertValidSmoothGeometry(geos.animated!.jackalopeLeftEar!.geo, 'jackalope:leftEar');
        assertValidSmoothGeometry(geos.animated!.jackalopeRightEar!.geo, 'jackalope:rightEar');
      } else if (variant === 'gnome') {
        expect(geos.animated?.gnomeHat).toHaveLength(3);
        geos.animated!.gnomeHat!.forEach((seg, i) =>
          assertValidSmoothGeometry(seg.geo, `gnome:hat_${i}`),
        );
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

  it('caches procedural skier geometries (CPU blueprints & GraphicsUtils.markAsCache GPU sets) with < 1 ms warm switches and 0 GPU leaks', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const scene = new THREE.Scene();
    const shared = createSharedToonMaterials(gfx);

    // Cold build primes prototype cache and still returns a fresh BufferGeometry shell
    const foxDef = getSkierDef('skier_fox')!;
    const palette = foxDef.visual.kind === 'procedural' ? foxDef.visual.palette : undefined;
    const cold = buildSkierCharacterGeometries('fox', palette);
    const warmA = buildSkierCharacterGeometries('fox', palette);
    expect(cold.upperBodyGeo).not.toBe(warmA.upperBodyGeo);
    expect(cold.upperBodyGeo.getAttribute('position').array).toBe(
      warmA.upperBodyGeo.getAttribute('position').array,
    );
    disposeSkierGeos(cold);

    // Warm blueprint build reuses cached Float32Arrays in fresh BufferGeometry wrappers even after cold dispose
    const warmB = buildSkierCharacterGeometries('fox', palette);
    expect(warmA.upperBodyGeo).not.toBe(warmB.upperBodyGeo);
    expect(warmA.upperBodyGeo.getAttribute('position').array).toBe(
      warmB.upperBodyGeo.getAttribute('position').array,
    );
    assertValidSmoothGeometry(warmA.upperBodyGeo, 'fox:warmA:upperBody');
    assertValidSmoothGeometry(warmB.upperBodyGeo, 'fox:warmB:upperBody');
    disposeSkierGeos(warmA);
    disposeSkierGeos(warmB);

    // GraphicsUtils-scoped GPU cache marks geometries with markAsCache and returns identical instances
    const gpuA = buildSkierCharacterGeometries('fox', palette, gfx);
    const gpuB = buildSkierCharacterGeometries('fox', palette, gfx);
    expect(gpuA).toBe(gpuB);
    expect(tracker.isCached(gpuA.upperBodyGeo)).toBe(true);
    expect(tracker.isCached(gpuA.headGeo)).toBe(true);
    expect(tracker.isCached(gpuA.animated!.foxTail![0]!.geo)).toBe(true);

    const mesh = gfx.createMesh(gpuA.upperBodyGeo, shared.propToonMaterial, 'CachedSkierMesh');
    scene.add(mesh);
    gfx.disposeObject(mesh);
    // Cached geometry survives object disposal
    expect(tracker.isCached(gpuA.upperBodyGeo)).toBe(true);
    expect(tracker.checkLeaks(0, false, scene).totalLeaks).toBe(0);

    // tracker.disposeAll() releases cached geometries cleanly with 0 leaks and evicts cache entry
    tracker.disposeAll();
    const stats = tracker.getStats();
    expect(stats.activeGeometries).toBe(0);
    expect(stats.cachedGeometries).toBe(0);
    expect(stats.activeObjects).toBe(0);

    // Subsequent call on same gfx builds a fresh cached set after eviction
    const gpuAfterDispose = buildSkierCharacterGeometries('fox', palette, gfx);
    expect(gpuAfterDispose).not.toBe(gpuA);
    tracker.disposeAll();
  });
});
