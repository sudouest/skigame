import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { ReadonlySimState } from '../../../sim/contracts';
import { createStubSimState } from '../../../test/simTestFixtures';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { RescueHelicopter } from '../rescueHelicopter';
import { SkyDome } from '../skyDome';
import { SnowVfx } from '../snowVfx';
import { createSmoothOutlineMaterial } from '../outlineShader';
import { createSharedToonMaterials } from '../toonMaterials';

function makeSimState(sunsetProgress: number, airliftActive: boolean): ReadonlySimState {
  const skierPose = {
    posY: 12,
    posZ: -40,
    velZ: -10,
    speed: 10,
    groundY: 5,
    grounded: !airliftActive,
  };
  const cameraPose = {
    posY: 18,
    posZ: -25,
    lookAtY: 12,
    lookAtZ: -40,
    minHorizontalFovDeg: 72,
  };

  return createStubSimState({
    tickCount: 200,
    elapsedSec: 4.5,
    distanceM: 500,
    gameMode: 'sunset',
    clockEnabled: true,
    timeRemainingSec: 20,
    sunsetProgress,
    skierState: airliftActive ? 'airlift' : 'skiing',
    prevSkier: skierPose,
    currSkier: skierPose,
    surfaceSample: { groundY: 5, valid: true },
    ...(airliftActive
      ? {
          airlift: {
            active: true,
            phase: 'transit',
            progress: 0.5,
            phaseProgress: 0.5,
            startX: 20,
            startY: 2,
            startZ: -35,
            targetX: 0,
            targetY: 5,
            targetZ: -45,
            heliX: 10,
            heliY: 20,
            heliZ: -40,
            heliYawRad: 0.5,
            heliPitchRad: -0.18,
            heliBankRad: 0.12,
            cableLengthM: 6.8,
            flareActive: true,
          },
        }
      : {}),
    prevCamera: cameraPose,
    currCamera: cameraPose,
    activeStageId: 'powder-bowl',
    activeWeather: {
      snowParticleCount: 24,
      windLateral: 1,
      fogDistanceM: 145,
    },
  });
}

describe('RescueHelicopter & Sunset Lighting Renderers', () => {
  it('renders helicopter fuselage/rotors/winch cable, shifts particles on rebase, and disposes with 0 GPU leaks', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const materials = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const heli = new RescueHelicopter(gfx, materials, outlineMat);

    const scene = new THREE.Scene();
    scene.add(heli.rootGroup, heli.fxMesh);
    const camera = new THREE.PerspectiveCamera(60, 1.6, 0.2, 500);
    camera.position.set(10, 22, -22);
    camera.lookAt(10, 18, -40);

    heli.sync(makeSimState(0, false), 1.0, 1 / 60, camera);
    expect(heli.rootGroup.visible).toBe(false);

    for (let i = 0; i < 12; i++) {
      heli.sync(makeSimState(0.3, true), 1.0, 0.05, camera);
    }
    expect(heli.rootGroup.visible).toBe(true);
    expect(heli.rootGroup.position.x).toBe(10);
    expect(heli.rootGroup.position.y).toBe(20);
    expect(heli.fxMesh.count).toBeGreaterThan(0);

    const cable = heli.rootGroup.getObjectByName('RescueHeliWinchCable')!;
    expect(cable.visible).toBe(true);
    expect(cable.scale.y).toBeCloseTo(6.8, 3);

    const mainRotor = heli.rootGroup.getObjectByName('RescueHeliMainRotor')!;
    expect(mainRotor.rotation.y).toBeGreaterThan(0);

    const sampleMatBefore = new THREE.Matrix4();
    heli.fxMesh.getMatrixAt(0, sampleMatBefore);
    heli.handleWorldRebased(0, 0, -128);
    heli.sync(makeSimState(0.3, true), 1.0, 0.016, camera);
    const sampleMatAfter = new THREE.Matrix4();
    heli.fxMesh.getMatrixAt(0, sampleMatAfter);
    expect(sampleMatAfter.elements[14]!).toBeGreaterThan(sampleMatBefore.elements[14]! + 100);

    expect(tracker.checkLeaks(0, true, scene).totalLeaks).toBe(0);

    heli.dispose();
    tracker.disposeAll();
    const stats = tracker.getStats();
    expect(stats.activeObjects).toBe(0);
    expect(stats.activeGeometries + stats.cachedGeometries).toBe(0);
    expect(stats.activeMaterials + stats.cachedMaterials).toBe(0);
    expect(stats.activeTextures + stats.cachedTextures).toBe(0);
  });

  it('offsets orange rescue flare smoke laterally/downhill (~0.9–1.2 m) with softer opacity and per-instance alpha fade', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const materials = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const heli = new RescueHelicopter(gfx, materials, outlineMat);

    const camera = new THREE.PerspectiveCamera(60, 1.6, 0.2, 500);
    camera.position.set(20, 10, -20);
    camera.lookAt(20, 2, -35);

    const baseState = makeSimState(0.2, true);
    // Helicopter far above ground so ONLY flare smoke emits (zero downwash snow puffs)
    const flareOnlyState: ReadonlySimState = {
      ...baseState,
      surfaceSample: { ...baseState.surfaceSample, groundY: 2, x: 12 },
      airlift: { ...baseState.airlift, heliY: 40, flareActive: true },
    };

    heli.sync(flareOnlyState, 1.0, 0.05, camera);
    expect(heli.fxMesh.count).toBeGreaterThan(0);

    const fxMat = heli.fxMesh.material as THREE.MeshBasicMaterial;
    expect(fxMat.opacity).toBeGreaterThan(0.45);
    expect(fxMat.opacity).toBeLessThan(0.68);

    const alphaAttr = heli.fxMesh.geometry.getAttribute(
      'aParticleAlpha',
    ) as THREE.InstancedBufferAttribute;
    expect(alphaAttr).toBeDefined();

    const mat = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    for (let i = 0; i < heli.fxMesh.count; i++) {
      heli.fxMesh.getMatrixAt(i, mat);
      pos.setFromMatrixPosition(mat);
      const horizDist = Math.hypot(
        pos.x - flareOnlyState.airlift.startX,
        pos.z - flareOnlyState.airlift.startZ,
      );
      expect(horizDist).toBeGreaterThan(0.75);
      expect(horizDist).toBeLessThan(1.55);
      expect(pos.z).toBeLessThan(flareOnlyState.airlift.startZ);
      expect(alphaAttr.getX(i)).toBeGreaterThan(0.25);
      expect(alphaAttr.getX(i)).toBeLessThan(0.8);
    }

    heli.dispose();
    tracker.disposeAll();
  });

  it('transitions fog/sky/sun from cerulean day to deep night and syncs SkyDome night & clock uniforms across sunsetProgress 0 -> 1', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const scene = new THREE.Scene();
    const dirLight = new THREE.DirectionalLight('#fff6d6', 1.15);
    const hemiLight = new THREE.HemisphereLight('#b0e1f8', '#72a3d4', 0.85);
    const snowVfx = new SnowVfx(gfx, scene, dirLight, hemiLight, shared.sharedUniforms);
    const skyDome = new SkyDome(gfx, scene);
    const camera = new THREE.PerspectiveCamera(60, 1.6, 0.2, 500);

    const dayState = makeSimState(0, false);
    for (let i = 0; i < 35; i++) {
      snowVfx.sync(dayState, camera, 1 / 30);
    }
    const daySkyLum =
      snowVfx.skyBottomColor.r + snowVfx.skyBottomColor.g + snowVfx.skyBottomColor.b;
    const daySkyB = snowVfx.skyBottomColor.b;

    const nightState = makeSimState(1, false);
    for (let i = 0; i < 45; i++) {
      snowVfx.sync(nightState, camera, 1 / 30);
    }
    const nightSkyLum =
      snowVfx.skyBottomColor.r + snowVfx.skyBottomColor.g + snowVfx.skyBottomColor.b;
    expect(nightSkyLum).toBeLessThan(daySkyLum * 0.25);
    expect(snowVfx.skyBottomColor.b).toBeLessThan(daySkyB - 0.3);
    expect(snowVfx.skyTopColor.b).toBeGreaterThan(snowVfx.skyTopColor.r);

    skyDome.sync(
      camera,
      snowVfx.fog.color,
      snowVfx.skyBottomColor,
      snowVfx.skyTopColor,
      dirLight.color,
      0.22,
      0.08,
      -0.97,
      0,
      0.88,
      12.5,
    );
    const uniforms = (skyDome.mesh.material as THREE.ShaderMaterial).uniforms;
    const sunDir = uniforms.uSunDir!.value as THREE.Vector3;
    expect(sunDir.y).toBeCloseTo(0.08, 1);
    expect(uniforms.uNightProgress!.value).toBeCloseTo(0.88, 3);
    expect(uniforms.uSkyTime!.value).toBeCloseTo(12.5, 3);

    skyDome.dispose();
    tracker.disposeAll();
  });
});
