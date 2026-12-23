import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { decodeRgbaPng } from '../../../../scripts/importSpriteStrip';
import { LEVEL_TRANSITION_TUNING } from '../../../content/campaignLevels';
import { getAllSkiers } from '../../../content/characters';
import { FIXED_DT } from '../../../core/fixedLoop';
import { createMutablePlayerIntent, type ReadonlySimState } from '../../../sim/contracts';
import { SkiSimulation } from '../../../sim/skiSimulation';
import { createStubSimState } from '../../../test/simTestFixtures';
import { computeVerticalFovDeg } from '../cameraSync';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { createSmoothOutlineMaterial } from '../outlineShader';
import { ThreeRenderer } from '../renderer';
import { SkierRig } from '../skierRig';
import { SnowVfx } from '../snowVfx';
import { createSharedToonMaterials } from '../toonMaterials';
import {
  ANGEL_ATLAS_HEIGHT,
  ANGEL_ATLAS_WIDTH,
  ANGEL_SPRITE_COLS,
  ANGEL_SPRITE_FRAME_COUNT,
  ANGEL_SPRITE_ROWS,
  computeAngelFrameUvRect,
  TransitionAngels,
} from '../transitionAngels';
import { WhiteoutStormVfx } from '../whiteoutStormVfx';

function makeTransitionSimState(overrides: {
  whiteoutIntensity: number;
  whiteoutDaylight?: number;
  angelPhase: 'none' | 'descending' | 'departing';
  angelProgress: number;
  skierY?: number;
  anchorX?: number;
  anchorY?: number;
  anchorZ?: number;
  paused?: boolean;
  elapsedSec?: number;
  skierId?: string;
}): ReadonlySimState {
  const sy = overrides.skierY ?? 12;
  const pose = {
    posX: 0,
    posY: sy,
    posZ: -20,
    velX: 0,
    velY: 0,
    velZ: 0,
    speed: 0,
    groundY: 5,
    grounded: overrides.angelPhase !== 'descending',
  };
  return createStubSimState({
    tickCount: 120,
    elapsedSec: overrides.elapsedSec ?? 2.5,
    paused: overrides.paused ?? false,
    skierId: overrides.skierId,
    gameMode: 'campaign',
    clockEnabled: true,
    timeRemainingSec: 45,
    sunsetProgress: 0.9,
    prevSkier: pose,
    currSkier: pose,
    surfaceSample: { groundY: 5, valid: true },
    activeStageId: 'powder-bowl',
    activeWeather: {
      snowParticleCount: 24,
      windLateral: 1,
      fogDistanceM: 140,
    },
    campaign: {
      active: true,
      levelNumber: 2,
      transition: {
        active: overrides.whiteoutIntensity > 0 || overrides.angelPhase === 'descending',
        phase:
          overrides.angelPhase === 'descending'
            ? overrides.whiteoutIntensity >= 0.99
              ? 'hold'
              : 'opening'
            : overrides.whiteoutIntensity > 0
              ? 'closing'
              : 'none',
        kind: 'timeout',
        theme: 'whiteout_angels',
        stage: overrides.angelPhase === 'descending' ? 'angels' : 'whiteout',
        phaseProgress: overrides.angelProgress,
        whiteoutIntensity: overrides.whiteoutIntensity,
        whiteoutDaylight: overrides.whiteoutDaylight ?? 1,
        angelPhase: overrides.angelPhase,
        angelProgress: overrides.angelProgress,
        dropAltitudeM: Math.max(0, sy - 5),
        angelAnchorX: overrides.anchorX ?? 0,
        angelAnchorY: overrides.anchorY ?? 5,
        angelAnchorZ: overrides.anchorZ ?? -20,
        levelNumber: 2,
        levelName: 'Pine Run',
        band: 'badger',
        attemptNumber: 2,
        snapshotScore: 100,
      },
    },
  });
}

describe('WhiteoutStormVfx & Sprite TransitionAngels', () => {
  it('validates angelSprites.png asset (1024x768 RGBA8, 12 non-empty cells, clean transparent border, soft translucent alpha)', async () => {
    const pngPath = path.resolve(__dirname, '..', 'assets', 'angelSprites.png');
    const decoded = await decodeRgbaPng(fs.readFileSync(pngPath));
    expect(decoded.width).toBe(ANGEL_ATLAS_WIDTH);
    expect(decoded.height).toBe(ANGEL_ATLAS_HEIGHT);

    const cellW = ANGEL_ATLAS_WIDTH / ANGEL_SPRITE_COLS;
    const cellH = ANGEL_ATLAS_HEIGHT / ANGEL_SPRITE_ROWS;
    let translucentCount = 0;

    for (let i = 3; i < decoded.rgba.length; i += 4) {
      const a = decoded.rgba[i]!;
      if (a >= 16 && a < 240) translucentCount++;
    }
    expect(translucentCount).toBeGreaterThan(50000);

    // Outer 1px border must be completely transparent
    for (let x = 0; x < decoded.width; x++) {
      expect(decoded.rgba[x * 4 + 3]).toBe(0);
      expect(decoded.rgba[((decoded.height - 1) * decoded.width + x) * 4 + 3]).toBe(0);
    }

    for (let r = 0; r < ANGEL_SPRITE_ROWS; r++) {
      for (let c = 0; c < ANGEL_SPRITE_COLS; c++) {
        let fg = 0;
        for (let y = 0; y < cellH; y++) {
          for (let x = 0; x < cellW; x++) {
            const idx = ((r * cellH + y) * decoded.width + (c * cellW + x)) * 4 + 3;
            if (decoded.rgba[idx]! >= 16) fg++;
          }
        }
        expect(fg).toBeGreaterThan(5000);
      }
    }
  });

  it('computes disjoint in-bounds UV rects for all 12 angel frames with horizontal mirroring', () => {
    const uv = new THREE.Vector4();
    const uvFlipped = new THREE.Vector4();
    const rects: Array<{ u0: number; u1: number; v0: number; v1: number }> = [];

    for (let f = 0; f < ANGEL_SPRITE_FRAME_COUNT; f++) {
      computeAngelFrameUvRect(f, false, uv);
      computeAngelFrameUvRect(f, true, uvFlipped);
      expect(uv.z).toBeGreaterThan(0);
      expect(uv.w).toBeGreaterThan(0);
      expect(uvFlipped.z).toBeCloseTo(-uv.z, 6);
      expect(uvFlipped.w).toBeCloseTo(uv.w, 6);
      expect(uvFlipped.x).toBeCloseTo(uv.x + uv.z, 6);
      expect(uvFlipped.y).toBeCloseTo(uv.y, 6);

      const u0 = uv.x;
      const u1 = uv.x + uv.z;
      const v0 = uv.y;
      const v1 = uv.y + uv.w;
      expect(u0).toBeGreaterThan(0);
      expect(u1).toBeLessThan(1);
      expect(v0).toBeGreaterThan(0);
      expect(v1).toBeLessThan(1);

      for (const prev of rects) {
        const disjoint = u1 <= prev.u0 || u0 >= prev.u1 || v1 <= prev.v0 || v0 >= prev.v1;
        expect(disjoint).toBe(true);
      }
      rects.push({ u0, u1, v0, v1 });
    }
  });

  it('keeps WhiteoutStormVfx animation clock monotonic across world swaps and disposes cleanly', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const storm = new WhiteoutStormVfx(gfx);
    const scene = new THREE.Scene();
    scene.add(storm.overlayMesh);

    const inactive = makeTransitionSimState({
      whiteoutIntensity: 0,
      angelPhase: 'none',
      angelProgress: 0,
    });
    storm.sync(inactive, 0.05, 16 / 9);
    expect(storm.overlayMesh.visible).toBe(false);

    const activeClosing = makeTransitionSimState({
      whiteoutIntensity: 0.9,
      whiteoutDaylight: 0,
      angelPhase: 'none',
      angelProgress: 0.9,
    });
    storm.sync(activeClosing, 0.05, 1.5);
    expect(storm.overlayMesh.visible).toBe(true);
    expect(storm.uniforms.uDaylight.value).toBe(0);
    expect(storm.uniforms.uOpening.value).toBe(0);
    const timeBeforeSwap = storm.uniforms.uTime.value;
    expect(timeBeforeSwap).toBeGreaterThan(0);

    // Calling resetIfInactive while whiteout is active must NOT reset the clock or hide the mesh
    const activeHold = makeTransitionSimState({
      whiteoutIntensity: 1.0,
      whiteoutDaylight: 0,
      angelPhase: 'descending',
      angelProgress: 0,
    });
    storm.resetIfInactive(activeHold);
    expect(storm.overlayMesh.visible).toBe(true);
    expect(storm.uniforms.uTime.value).toBe(timeBeforeSwap);

    storm.sync(activeHold, 0.05, 1.5);
    expect(storm.uniforms.uTime.value).toBeGreaterThan(timeBeforeSwap);
    expect(storm.uniforms.uDaylight.value).toBe(0);
    expect(storm.uniforms.uOpening.value).toBe(0);

    const activeDay = makeTransitionSimState({
      whiteoutIntensity: 0.7,
      whiteoutDaylight: 1,
      angelPhase: 'descending',
      angelProgress: 0.5,
    });
    storm.sync(activeDay, 0.05, 1.5);
    expect(storm.uniforms.uDaylight.value).toBe(1);
    expect(storm.uniforms.uOpening.value).toBe(1);

    // Inactive reset hides overlay immediately
    storm.resetIfInactive(inactive);
    expect(storm.overlayMesh.visible).toBe(false);

    expect(tracker.checkLeaks(0, true, scene).totalLeaks).toBe(0);
    storm.dispose();
    tracker.disposeAll();
  });

  it('renders mirrored animated angel billboards, glowing light ring, touchdown burst anchored on depart, and handles rebases with 0 leaks', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const materials = createSharedToonMaterials(gfx);
    const angels = new TransitionAngels(gfx, materials.sharedUniforms);

    const scene = new THREE.Scene();
    scene.add(angels.rootGroup, angels.fxMesh);
    const camera = new THREE.PerspectiveCamera(60, 1.6, 0.25, 500);
    camera.position.set(0, 14, -8);
    camera.lookAt(0, 10, -20);

    angels.sync(
      makeTransitionSimState({ whiteoutIntensity: 0, angelPhase: 'none', angelProgress: 0 }),
      1,
      1 / 60,
      camera,
      1,
    );
    expect(angels.rootGroup.visible).toBe(false);

    for (let i = 0; i < 10; i++) {
      angels.sync(
        makeTransitionSimState({
          whiteoutIntensity: 0.2,
          angelPhase: 'descending',
          angelProgress: i / 10,
          skierY: 12 - i * 0.5,
        }),
        1,
        0.05,
        camera,
        1.1,
      );
    }
    expect(angels.rootGroup.visible).toBe(true);
    expect(angels.ringGroup.visible).toBe(true);
    expect(angels.leftAngelGroup.position.x).toBeLessThan(0);
    expect(angels.rightAngelGroup.position.x).toBeGreaterThan(0);
    expect(angels.currentFrameIndex).toBeGreaterThan(0);
    expect(angels.leftUvRect.z).toBeGreaterThan(0);
    expect(angels.rightUvRect.z).toBeLessThan(0);
    expect(angels.fxMesh.count).toBeGreaterThan(0);
    expect(angels.fxMesh.renderOrder).toBe(9);

    // Pause must freeze animation frame, clock, and particle FX even if non-zero dt is passed
    const pausedFrame = angels.currentFrameIndex;
    const pausedMat = new THREE.Matrix4();
    angels.fxMesh.getMatrixAt(0, pausedMat);
    angels.sync(
      makeTransitionSimState({
        whiteoutIntensity: 0.2,
        angelPhase: 'descending',
        angelProgress: 0.5,
        skierY: 8,
        paused: true,
      }),
      1,
      0.05,
      camera,
      1.1,
    );
    const afterPausedMat = new THREE.Matrix4();
    angels.fxMesh.getMatrixAt(0, afterPausedMat);
    expect(angels.currentFrameIndex).toBe(pausedFrame);
    expect(afterPausedMat.elements[13]).toBe(pausedMat.elements[13]);

    // Transition to departing: touchdown burst fires and angels anchor to touchdown coords
    angels.sync(
      makeTransitionSimState({
        whiteoutIntensity: 0,
        angelPhase: 'departing',
        angelProgress: 0.4,
        anchorX: 3,
        anchorY: 5,
        anchorZ: -20,
      }),
      1,
      0.05,
      camera,
      1.1,
    );
    const departY = angels.leftAngelGroup.position.y;
    expect(departY).toBeGreaterThan(8);
    expect(angels.leftAngelGroup.position.x).toBeLessThan(3);
    expect(angels.rightAngelGroup.position.x).toBeGreaterThan(3);

    const matBefore = new THREE.Matrix4();
    angels.fxMesh.getMatrixAt(0, matBefore);
    angels.handleWorldRebased(0, 0, -128);
    angels.sync(
      makeTransitionSimState({
        whiteoutIntensity: 0,
        angelPhase: 'departing',
        angelProgress: 0.5,
        anchorX: 3,
        anchorY: 5,
        anchorZ: 108,
      }),
      1,
      0.016,
      camera,
      1.1,
    );
    const matAfter = new THREE.Matrix4();
    angels.fxMesh.getMatrixAt(0, matAfter);
    expect(matAfter.elements[14]!).toBeGreaterThan(matBefore.elements[14]! + 100);

    // Angels climb steeply above the viewport before fading out
    angels.sync(
      makeTransitionSimState({
        whiteoutIntensity: 0,
        angelPhase: 'departing',
        angelProgress: 0.85,
        anchorX: 3,
        anchorY: 5,
        anchorZ: 108,
      }),
      1,
      0.016,
      camera,
      1.1,
    );
    expect(angels.leftAngelGroup.position.y).toBeGreaterThan(18);

    expect(tracker.checkLeaks(0, true, scene).totalLeaks).toBe(0);
    angels.dispose();
    tracker.disposeAll();
  });

  it('tightens SnowVfx fog below 65m and shifts from midnight whiteout to bright icy daytime whiteout, then restores cleanly', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const shared = createSharedToonMaterials(gfx);
    const scene = new THREE.Scene();
    const dirLight = new THREE.DirectionalLight('#fff', 1);
    const hemiLight = new THREE.HemisphereLight('#fff', '#88a', 0.8);
    const snowVfx = new SnowVfx(gfx, scene, dirLight, hemiLight, shared.sharedUniforms);
    const camera = new THREE.PerspectiveCamera(60, 1.6, 0.25, 500);

    const calm = makeTransitionSimState({
      whiteoutIntensity: 0,
      angelPhase: 'none',
      angelProgress: 0,
    });
    snowVfx.sync(calm, camera, 0.016);
    const calmDensity = snowVfx.fog.density;
    expect(calmDensity).toBeLessThan(1.6 / 60);

    const nightStorm = makeTransitionSimState({
      whiteoutIntensity: 1.0,
      whiteoutDaylight: 0,
      angelPhase: 'descending',
      angelProgress: 0,
    });
    for (let i = 0; i < 30; i++) {
      snowVfx.sync(nightStorm, camera, 0.05);
    }
    expect(snowVfx.fog.density).toBeGreaterThan(1.6 / 15);
    expect(snowVfx.fog.color.r).toBeLessThan(0.25);
    expect(snowVfx.fog.color.b).toBeGreaterThan(snowVfx.fog.color.r);

    // Mid-closing at midnight must NOT briefly brighten snow streaks toward daytime white
    const midNightStorm = makeTransitionSimState({
      whiteoutIntensity: 0.5,
      whiteoutDaylight: 0,
      angelPhase: 'none',
      angelProgress: 0.5,
    });
    snowVfx.sync(midNightStorm, camera, 0.05);
    const streakMat = snowVfx.instancedMesh.material as THREE.MeshBasicMaterial;
    expect(streakMat.color.r).toBeLessThan(0.35);

    // Passing dt = 0 freezes fog density & snow streak positions cleanly
    const frozenDensity = snowVfx.fog.density;
    const frozenSnowMat = new THREE.Matrix4();
    snowVfx.instancedMesh.getMatrixAt(0, frozenSnowMat);
    snowVfx.sync(calm, camera, 0);
    const afterFrozenSnowMat = new THREE.Matrix4();
    snowVfx.instancedMesh.getMatrixAt(0, afterFrozenSnowMat);
    expect(snowVfx.fog.density).toBe(frozenDensity);
    expect(afterFrozenSnowMat.elements[13]).toBe(frozenSnowMat.elements[13]);

    const storm = makeTransitionSimState({
      whiteoutIntensity: 1.0,
      whiteoutDaylight: 1,
      angelPhase: 'descending',
      angelProgress: 0,
    });
    for (let i = 0; i < 30; i++) {
      snowVfx.sync(storm, camera, 0.05);
    }
    expect(snowVfx.fog.density).toBeGreaterThan(1.6 / 15);
    // Three.js stores Color in linear space (#e6f2fa -> linear r ~ 0.791)
    expect(snowVfx.fog.color.r).toBeGreaterThan(0.75);
    expect(snowVfx.fog.color.b).toBeGreaterThan(0.9);
    expect(snowVfx.instancedMesh.count).toBeGreaterThan(250);

    snowVfx.reset();
    snowVfx.sync(calm, camera, 0.016);
    expect(snowVfx.fog.density).toBeCloseTo(calmDensity, 3);

    snowVfx.dispose();
    tracker.disposeAll();
  });

  it('articulates SkierRig calm suspended pose across all 6 skiers without NaNs', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const materials = createSharedToonMaterials(gfx);
    const outlineMat = createSmoothOutlineMaterial(gfx);
    const rig = new SkierRig(gfx, materials, outlineMat);

    for (const skier of getAllSkiers()) {
      rig.sync(
        makeTransitionSimState({
          skierId: skier.id,
          whiteoutIntensity: 0.2,
          angelPhase: 'descending',
          angelProgress: 0.4,
          skierY: 10,
        }),
        1,
        1 / 60,
      );
      expect(Number.isFinite(rig.rootGroup.position.y)).toBe(true);
      expect(Number.isFinite(rig.rootGroup.rotation.y)).toBe(true);

      // Settle smoothly on touchdown (must start near 0%, no 28% snap)
      rig.sync(
        makeTransitionSimState({
          skierId: skier.id,
          whiteoutIntensity: 0,
          angelPhase: 'departing',
          angelProgress: 0.1,
          skierY: 5,
        }),
        1,
        1 / 60,
      );
      expect(rig.isStandingUp).toBe(true);
    }

    rig.dispose();
    tracker.disposeAll();
  });

  it('starts skier cleanly above top viewport edge at openP=0 on both 16:9 desktop and portrait mobile', () => {
    const sim = new SkiSimulation({ seed: 707, gameMode: 'campaign', campaignLevel: 2 });
    try {
      const intent = createMutablePlayerIntent();
      sim.savePreviousPoses();
      sim.step(FIXED_DT, { ...intent, pushOff: true });
      sim.setClockElapsedRatio(0.999);
      const st = sim.getState();
      for (let i = 0; i < 240 && st.campaign.transition.phase !== 'hold'; i++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }
      expect(st.campaign.transition.phase).toBe('hold');
      expect(st.currSkier.posY - st.surfaceSample.groundY).toBeCloseTo(
        LEVEL_TRANSITION_TUNING.angelDropHeightM,
        2,
      );

      for (const aspect of [16 / 9, 0.45]) {
        const vfov = computeVerticalFovDeg(st.currCamera.minHorizontalFovDeg, 0, aspect);
        const cam = new THREE.PerspectiveCamera(vfov, aspect, 0.25, 750);
        cam.position.set(st.currCamera.posX, st.currCamera.posY, st.currCamera.posZ);
        cam.lookAt(st.currCamera.lookAtX, st.currCamera.lookAtY, st.currCamera.lookAtZ);
        cam.updateMatrixWorld();
        cam.updateProjectionMatrix();
        const skierFeet = new THREE.Vector3(
          st.currSkier.posX,
          st.currSkier.posY,
          st.currSkier.posZ,
        ).project(cam);
        expect(skierFeet.y).toBeGreaterThan(1.0);
      }
    } finally {
      sim.dispose();
    }
  });

  it('runs full headless ThreeRenderer timeout -> world swap -> angel drop -> push-off with 0 GPU leaks', () => {
    const sim = new SkiSimulation({
      seed: 314,
      gameMode: 'campaign',
      campaignLevel: 1,
    });
    const renderer = new ThreeRenderer(null, sim.eventBus, undefined, { headless: true });
    try {
      const intent = createMutablePlayerIntent();
      sim.savePreviousPoses();
      sim.step(FIXED_DT, { ...intent, pushOff: true });
      sim.setClockElapsedRatio(0.999);
      renderer.sync(sim.getState(), 1, FIXED_DT);

      let sawWhiteoutPeak = false;
      let sawAngelsDescending = false;
      let sawAngelsDeparting = false;
      let pushedOffAfterDrop = false;

      for (let i = 0; i < 420; i++) {
        const st = sim.getState();
        const shouldPush = st.campaign.transition.phase === 'awaiting_push_off' && !pushedOffAfterDrop;
        if (shouldPush) pushedOffAfterDrop = true;

        sim.savePreviousPoses();
        sim.step(FIXED_DT, shouldPush ? { ...intent, pushOff: true } : intent);
        renderer.sync(sim.getState(), 1, FIXED_DT);

        if (sim.getState().campaign.transition.whiteoutIntensity >= 0.99) {
          sawWhiteoutPeak = true;
          expect(renderer.whiteoutStormVfx.overlayMesh.visible).toBe(true);
        }
        if (sim.getState().campaign.transition.angelPhase === 'descending') {
          sawAngelsDescending = true;
          expect(renderer.transitionAngels.rootGroup.visible).toBe(true);
        }
        if (sim.getState().campaign.transition.angelPhase === 'departing') {
          sawAngelsDeparting = true;
        }
        if (pushedOffAfterDrop && sim.getState().campaign.transition.angelPhase === 'none') {
          break;
        }
      }

      expect(sawWhiteoutPeak).toBe(true);
      expect(sawAngelsDescending).toBe(true);
      expect(sawAngelsDeparting).toBe(true);
      expect(pushedOffAfterDrop).toBe(true);
      expect(renderer.runLeakCheck(0, false).totalLeaks).toBe(0);
    } finally {
      renderer.dispose();
      sim.dispose();
    }
  });

  it('BUG-ENT-10 regression: TransitionAngels paints immediate procedural fallback before img.onload and upgrades cleanly with 0 GPU leaks', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mats = createSharedToonMaterials(gfx);

    const origDoc = (globalThis as { document?: unknown }).document;
    const origImg = (globalThis as { Image?: unknown }).Image;
    let drewFallback = false;
    let drewSpriteImage = false;
    let mockImg: { onload: (() => void) | null; onerror: (() => void) | null; src: string } | null = null;
    try {
      (globalThis as { document: unknown }).document = {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => ({
            save: () => {},
            restore: () => {},
            clearRect: () => {},
            drawImage: () => {
              drewSpriteImage = true;
            },
            beginPath: () => {},
            moveTo: () => {},
            lineTo: () => {},
            closePath: () => {},
            arc: () => {},
            ellipse: () => {},
            fill: () => {
              drewFallback = true;
            },
            stroke: () => {
              drewFallback = true;
            },
            getImageData: (_x: number, _y: number, w: number, h: number) => {
              const data = new Uint8ClampedArray(w * h * 4);
              if (drewFallback || drewSpriteImage) {
                // Mark a center pixel opaque to simulate rendered canvas output
                const idx = (Math.floor(h / 2) * w + Math.floor(w / 2)) * 4;
                data[idx] = 252;
                data[idx + 1] = 245;
                data[idx + 2] = 224;
                data[idx + 3] = 224;
              }
              return { data };
            },
          }),
        }),
      };
      (globalThis as { Image: unknown }).Image = class MockImage {
        decoding = '';
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        src = '';
        constructor() {
          mockImg = this;
        }
      };

      const angels = new TransitionAngels(gfx, mats.sharedUniforms);
      const tex = (angels as unknown as { leftAngelMat: THREE.MeshBasicMaterial })
        .leftAngelMat.map as THREE.DataTexture;
      const data = tex.image.data as Uint8Array;
      let nonZeroAlpha = 0;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i]! > 0) nonZeroAlpha++;
      }
      expect(drewFallback).toBe(true);
      expect(drewSpriteImage).toBe(false);
      expect(nonZeroAlpha).toBeGreaterThan(0);

      // Async PNG load upgrades the atlas cleanly
      const verBeforeLoad = tex.version;
      expect(mockImg).not.toBeNull();
      mockImg!.onload?.();
      expect(drewSpriteImage).toBe(true);
      expect(tex.version).toBeGreaterThan(verBeforeLoad);

      angels.dispose();
      tracker.disposeAll();
      const stats = tracker.getStats();
      expect(stats.activeTextures).toBe(0);
      expect(stats.cachedTextures).toBe(0);
    } finally {
      if (origDoc === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = origDoc;
      if (origImg === undefined) delete (globalThis as { Image?: unknown }).Image;
      else (globalThis as { Image?: unknown }).Image = origImg;
      tracker.disposeAll();
    }
  });
});
