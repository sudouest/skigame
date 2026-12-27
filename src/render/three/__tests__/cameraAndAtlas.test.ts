import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  OUTLINE_VISIBILITY_TUNING,
  PORTRAIT_FOV_TUNING,
} from '../../../content/visibilityTuning';
import { FIXED_DT } from '../../../core/fixedLoop';
import { degToRad, radToDeg } from '../../../core/math';
import { CameraRig } from '../../../sim/cameraRig';
import {
  createMutablePlayerIntent,
  createSurfaceSample,
  type CameraPose,
  type SurfaceQueryView,
  type SurfaceSample,
} from '../../../sim/contracts';
import { createMutableSkierPose } from '../../../sim/skiPhysics';
import { SkiSimulation } from '../../../sim/skiSimulation';
import { computeVerticalFovDeg, syncPerspectiveCamera } from '../cameraSync';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { createSmoothOutlineMaterial, syncOutlineMaterialForAspect } from '../outlineShader';
import {
  applyTreeBillboardProportions,
  speciesToBillboardFrame,
} from '../scenerySelector';
import {
  ALL_TREE_FRAMES,
  ATLAS_COLS,
  ATLAS_FRAMES,
  ATLAS_HEIGHT,
  ATLAS_ROWS,
  ATLAS_WIDTH,
  createCartoonSpriteAtlasTexture,
  dilateAtlasEdges,
  FROSTED_TREE_FRAMES,
  GREEN_TREE_FRAMES,
  isShrubBillboardFrame,
  SHRUB_FRAME_PROPORTIONS,
  SHRUB_FRAMES,
  TREE_FRAME_PROPORTIONS,
  type BillboardFrameName,
} from '../spriteAtlas';
import { createSharedToonMaterials } from '../toonMaterials';

describe('Responsive Camera Sync, Toon Materials, and 2.5D Atlas Dilation', () => {
  it('caps portrait VFOV smoothly by default while preserving Hor+ framing on landscape and legacy mode when disabled', () => {
    const minHFov = 72;
    const speedBoost = 10;
    const portraitAspect = 9 / 16;
    const tallPhoneAspect = 9 / 19.5;

    // 1. Default aspect-aware portrait mode caps wide-angle miniaturization & responds to speed boost
    const vfovIdle = computeVerticalFovDeg(minHFov, 0, portraitAspect);
    const vfovFast = computeVerticalFovDeg(minHFov, speedBoost, portraitAspect);
    const vfovTallPhone = computeVerticalFovDeg(minHFov, 0, tallPhoneAspect);
    expect(vfovIdle).toBeCloseTo(PORTRAIT_FOV_TUNING.maxBaseVerticalFovDeg, 2);
    expect(vfovFast).toBeGreaterThan(vfovIdle);
    expect(vfovFast).toBeLessThanOrEqual(PORTRAIT_FOV_TUNING.hardMaxVerticalFovDeg);
    expect(vfovTallPhone).toBeCloseTo(PORTRAIT_FOV_TUNING.maxBaseVerticalFovDeg, 2);

    // 2. Landscape 16:9 stays Hor+ and obeys base minimum vertical FOV
    const landscapeAspect = 16 / 9;
    const landscapeVfov = computeVerticalFovDeg(minHFov, speedBoost, landscapeAspect);
    const landscapeHFov = radToDeg(
      2 * Math.atan(Math.tan(degToRad(landscapeVfov) * 0.5) * landscapeAspect),
    );
    expect(landscapeHFov).toBeGreaterThanOrEqual(minHFov + speedBoost);
    expect(landscapeVfov).toBeGreaterThanOrEqual(PORTRAIT_FOV_TUNING.baseMinVerticalFovDeg);

    // 3. Disabling portrait FOV cap restores exact legacy Hor+ math
    const legacyTuning = { ...PORTRAIT_FOV_TUNING, enabled: false };
    const legacyVfov = computeVerticalFovDeg(66, 8, portraitAspect, legacyTuning);
    const legacyEffectiveHFov = radToDeg(
      2 * Math.atan(Math.tan(degToRad(legacyVfov) * 0.5) * portraitAspect),
    );
    expect(legacyEffectiveHFov).toBeCloseTo(66 + 8, 2);
    expect(legacyVfov).toBeGreaterThan(95);

    // 4. Edge-case sanitization: NaN / <= 0 aspect, negative speedBoost, out-of-range clamp bounds
    expect(computeVerticalFovDeg(72, -10, portraitAspect)).toBeCloseTo(
      computeVerticalFovDeg(72, 0, portraitAspect),
      5,
    );
    expect(computeVerticalFovDeg(72, -10, 16 / 9)).toBeGreaterThanOrEqual(
      PORTRAIT_FOV_TUNING.baseMinVerticalFovDeg,
    );
    expect(Number.isFinite(computeVerticalFovDeg(72, 0, 0))).toBe(true);
    expect(Number.isFinite(computeVerticalFovDeg(72, 0, Number.NaN))).toBe(true);
    const extremeBounds = computeVerticalFovDeg(72, 20, portraitAspect, {
      ...PORTRAIT_FOV_TUNING,
      minVerticalFovDeg: -10,
      hardMaxVerticalFovDeg: 220,
    });
    expect(extremeBounds).toBeGreaterThanOrEqual(1);
    expect(extremeBounds).toBeLessThanOrEqual(175);

    const safeCam = new THREE.PerspectiveCamera(60, 16 / 9, 0.25, 400);
    const poseZero: CameraPose = {
      posX: 0,
      posY: 4,
      posZ: 10,
      lookAtX: 0,
      lookAtY: 1,
      lookAtZ: -10,
      rollRad: 0,
      minHorizontalFovDeg: 72,
      speedFovBoostDeg: 0,
    };
    syncPerspectiveCamera(safeCam, poseZero, poseZero, 1, Number.NaN);
    expect(Number.isFinite(safeCam.aspect) && safeCam.aspect > 0).toBe(true);
    expect(Number.isFinite(safeCam.fov)).toBe(true);
    syncPerspectiveCamera(safeCam, poseZero, poseZero, 1, 0);
    expect(safeCam.aspect).toBeCloseTo(16 / 9, 5);
  });

  it('scales smooth-normal outline uniforms idempotently for portrait aspects and resets cleanly when disabled', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    const mat = createSmoothOutlineMaterial(gfx, {
      outlineWidth: 0.045,
      minClipOffset: 0.0025,
      maxClipOffset: 0.016,
    });

    const landscapeScale = syncOutlineMaterialForAspect(mat, 16 / 9);
    expect(landscapeScale).toBeCloseTo(1.0, 5);
    expect(mat.uniforms.uOutlineWidth!.value).toBeCloseTo(0.045, 6);
    expect(mat.uniforms.uMinClipOffset!.value).toBeCloseTo(0.0025, 6);
    expect(mat.uniforms.uMaxClipOffset!.value).toBeCloseTo(0.016, 6);

    const portraitScale = syncOutlineMaterialForAspect(mat, 9 / 19.5);
    expect(portraitScale).toBeGreaterThan(1.3);
    const widthAfterFirst = mat.uniforms.uOutlineWidth!.value as number;
    expect(widthAfterFirst).toBeCloseTo(0.045 * portraitScale, 6);
    expect(mat.uniforms.uMaxClipOffset!.value).toBeLessThanOrEqual(
      OUTLINE_VISIBILITY_TUNING.maxClipOffsetCeiling,
    );

    // Repeated resize calls must remain strictly idempotent (never compound)
    syncOutlineMaterialForAspect(mat, 9 / 19.5);
    expect(mat.uniforms.uOutlineWidth!.value).toBeCloseTo(widthAfterFirst, 6);

    // Invalid aspect values stay finite at 1.0x base outline scale
    expect(syncOutlineMaterialForAspect(mat, Number.NaN)).toBe(1.0);
    expect(syncOutlineMaterialForAspect(mat, -1)).toBe(1.0);

    // Disabling outline portrait scaling restores base uniform values cleanly
    const disabledScale = syncOutlineMaterialForAspect(mat, 9 / 19.5, {
      ...OUTLINE_VISIBILITY_TUNING,
      enabled: false,
    });
    expect(disabledScale).toBe(1.0);
    expect(mat.uniforms.uOutlineWidth!.value).toBeCloseTo(0.045, 6);
    expect(mat.uniforms.uMinClipOffset!.value).toBeCloseTo(0.0025, 6);
    expect(mat.uniforms.uMaxClipOffset!.value).toBeCloseTo(0.016, 6);

    tracker.disposeAll();
  });

  it('interpolates prevCamera -> currCamera with alpha', () => {
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.25, 400);
    const prev: CameraPose = {
      posX: 0,
      posY: 4,
      posZ: 10,
      lookAtX: 0,
      lookAtY: 1,
      lookAtZ: -10,
      rollRad: 0,
      minHorizontalFovDeg: 64,
      speedFovBoostDeg: 0,
    };
    const curr: CameraPose = {
      posX: 4,
      posY: 6,
      posZ: 6,
      lookAtX: 2,
      lookAtY: 1,
      lookAtZ: -14,
      rollRad: 0.2,
      minHorizontalFovDeg: 64,
      speedFovBoostDeg: 10,
    };

    syncPerspectiveCamera(camera, prev, curr, 0.5, 9 / 16);
    expect(camera.position.x).toBeCloseTo(2, 5);
    expect(camera.position.y).toBeCloseTo(5, 5);
    expect(camera.position.z).toBeCloseTo(8, 5);
    expect(camera.fov).toBeCloseTo(computeVerticalFovDeg(64, 5, 9 / 16), 3);
  });

  it('dilates RGB border colors into transparent pixels while keeping alpha === 0', () => {
    const w = 5;
    const h = 5;
    const rgba = new Uint8ClampedArray(w * h * 4);
    // Single opaque bright red-orange pixel at center (2, 2)
    const center = (2 * w + 2) * 4;
    rgba[center] = 240;
    rgba[center + 1] = 80;
    rgba[center + 2] = 40;
    rgba[center + 3] = 255;

    dilateAtlasEdges(rgba, w, h, 2);

    // Adjacent transparent neighbor (1, 2) must inherit RGB without gaining alpha
    const neighbor = (2 * w + 1) * 4;
    expect(rgba[neighbor]).toBe(240);
    expect(rgba[neighbor + 1]).toBe(80);
    expect(rgba[neighbor + 2]).toBe(40);
    expect(rgba[neighbor + 3]).toBe(0);

    // Two-hop neighbor (0, 2) also receives dilated RGB after 2 passes with alpha = 0
    const hop2 = (2 * w + 0) * 4;
    expect(rgba[hop2]).toBe(240);
    expect(rgba[hop2 + 3]).toBe(0);
  });

  it('builds single 3x1 NearestFilter NoColorSpace toon gradientMap and headless atlas safely', () => {
    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);

    const shared = createSharedToonMaterials(gfx);
    expect(shared.gradientMap.image.width).toBe(3);
    expect(shared.gradientMap.image.height).toBe(1);
    expect(shared.gradientMap.minFilter).toBe(THREE.NearestFilter);
    expect(shared.gradientMap.magFilter).toBe(THREE.NearestFilter);
    expect(shared.gradientMap.generateMipmaps).toBe(false);
    expect(shared.gradientMap.colorSpace).toBe(THREE.NoColorSpace);

    const atlas = createCartoonSpriteAtlasTexture(gfx);
    expect(atlas.isTexture).toBe(true);
    expect(atlas.colorSpace).toBe(THREE.SRGBColorSpace);

    expect(ATLAS_WIDTH).toBe(2048);
    expect(ATLAS_HEIGHT).toBe(1024);
    expect(ATLAS_COLS).toBe(8);
    expect(ATLAS_ROWS).toBe(4);
    const frames = Object.entries(ATLAS_FRAMES) as [BillboardFrameName, (typeof ATLAS_FRAMES)['pine_green']][];
    expect(frames.length).toBe(22);
    const seenCells = new Set<string>();
    for (const [name, rect] of frames) {
      expect(rect.uOffset).toBeGreaterThanOrEqual(0);
      expect(rect.vOffset).toBeGreaterThanOrEqual(0);
      expect(rect.uScale).toBeGreaterThan(0);
      expect(rect.vScale).toBeGreaterThan(0);
      expect(rect.uOffset + rect.uScale).toBeLessThanOrEqual(1);
      expect(rect.vOffset + rect.vScale).toBeLessThanOrEqual(1);
      const cellKey = `${rect.col},${rect.row}`;
      expect(seenCells.has(cellKey), `duplicate atlas cell on ${name}`).toBe(false);
      seenCells.add(cellKey);
    }
    for (let i = 0; i < frames.length; i++) {
      const [nameA, a] = frames[i]!;
      for (let j = i + 1; j < frames.length; j++) {
        const [nameB, b] = frames[j]!;
        const overlapU = a.uOffset < b.uOffset + b.uScale && b.uOffset < a.uOffset + a.uScale;
        const overlapV = a.vOffset < b.vOffset + b.vScale && b.vOffset < a.vOffset + a.vScale;
        expect(overlapU && overlapV, `UV overlap between ${nameA} and ${nameB}`).toBe(false);
      }
    }
    expect(ATLAS_FRAMES.alpine_rock.row).toBe(0);
    expect(ATLAS_FRAMES.rock_crag.row).toBe(0);

    expect(GREEN_TREE_FRAMES).toHaveLength(5);
    expect(FROSTED_TREE_FRAMES).toHaveLength(5);
    expect(ALL_TREE_FRAMES).toHaveLength(10);
    expect(new Set(ALL_TREE_FRAMES).size).toBe(10);

    for (const frame of ALL_TREE_FRAMES) {
      if (frame === 'pine_green' || frame === 'pine_frosted') continue;
      const prop = TREE_FRAME_PROPORTIONS[frame];
      expect(prop, `missing proportions for ${frame}`).toBeDefined();
      const rect = ATLAS_FRAMES[frame];
      const pixelAspect = (rect.uScale * ATLAS_WIDTH) / (rect.vScale * ATLAS_HEIGHT);
      expect(prop!.aspect).toBeCloseTo(pixelAspect, 5);
    }

    const pngPath = path.resolve(__dirname, '..', 'assets', 'treeSprites.png');
    expect(fs.existsSync(pngPath)).toBe(true);
    const pngBytes = fs.readFileSync(pngPath);
    expect(pngBytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(pngBytes.subarray(12, 16).toString('ascii')).toBe('IHDR');
    expect(pngBytes.readUInt32BE(16)).toBe(2048);
    expect(pngBytes.readUInt32BE(20)).toBe(512);
    expect(pngBytes[24]).toBe(8);
    expect(pngBytes[25]).toBe(6);

    // Shrub billboard frames, proportions, deterministic species selection, and bushSprites.png validation
    expect(SHRUB_FRAMES).toHaveLength(5);
    expect(new Set(SHRUB_FRAMES).size).toBe(5);
    expect(isShrubBillboardFrame('pine_green')).toBe(false);
    expect(isShrubBillboardFrame('alpine_rock')).toBe(false);
    expect(isShrubBillboardFrame('not_a_frame')).toBe(false);

    const outBox = { width: 0, height: 0 };
    for (const frame of SHRUB_FRAMES) {
      expect(isShrubBillboardFrame(frame)).toBe(true);
      const rect = ATLAS_FRAMES[frame];
      expect(rect.row).toBe(1);
      expect(rect.col).toBeGreaterThanOrEqual(3);
      expect(rect.col).toBeLessThanOrEqual(7);
      const prop = SHRUB_FRAME_PROPORTIONS[frame];
      expect(prop, `missing proportions for ${frame}`).toBeDefined();
      const pixelAspect = (rect.uScale * ATLAS_WIDTH) / (rect.vScale * ATLAS_HEIGHT);
      expect(prop!.aspect).toBeCloseTo(pixelAspect, 5);

      applyTreeBillboardProportions(frame, 2.2, 1.8, outBox);
      expect(outBox.height).toBeCloseTo(1.8 * prop!.heightScale, 5);
      expect(outBox.width / outBox.height).toBeCloseTo(prop!.aspect, 5);
    }

    expect(speciesToBillboardFrame('snow_shrub')).toBe('snow_shrub');
    const observedShrubs = new Set<BillboardFrameName>();
    for (const roll of [0, 0.2, 0.4, 0.6, 0.8, 0.999999]) {
      const picked = speciesToBillboardFrame('snow_shrub', roll);
      expect(isShrubBillboardFrame(picked)).toBe(true);
      observedShrubs.add(picked);
    }
    expect(observedShrubs.size).toBe(5);
    for (const expectedShrub of SHRUB_FRAMES) {
      expect(observedShrubs.has(expectedShrub)).toBe(true);
    }
    expect(isShrubBillboardFrame(speciesToBillboardFrame('snow_shrub', -0.2))).toBe(true);
    expect(isShrubBillboardFrame(speciesToBillboardFrame('snow_shrub', 1.2))).toBe(true);
    expect(speciesToBillboardFrame('snow_shrub', Number.NaN)).toBe('snow_shrub');

    const bushPngPath = path.resolve(__dirname, '..', 'assets', 'bushSprites.png');
    expect(fs.existsSync(bushPngPath)).toBe(true);
    const bushPngBytes = fs.readFileSync(bushPngPath);
    expect(bushPngBytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(bushPngBytes.subarray(12, 16).toString('ascii')).toBe('IHDR');
    expect(bushPngBytes.readUInt32BE(16)).toBe(1280);
    expect(bushPngBytes.readUInt32BE(20)).toBe(256);
    expect(bushPngBytes[24]).toBe(8);
    expect(bushPngBytes[25]).toBe(6);

    tracker.disposeAll();
  });

  it('upgrades tree and bush atlas sub-rects asynchronously without overlapping regions', () => {
    const clearCalls: Array<[number, number, number, number]> = [];
    const drawCalls: Array<[number, number, number, number]> = [];
    const getDataCalls: Array<[number, number, number, number]> = [];
    const putDataCalls: Array<[number, number, number, number]> = [];

    const mockCtx = new Proxy(
      {
        clearRect(x: number, y: number, w: number, h: number) {
          clearCalls.push([x, y, w, h]);
        },
        drawImage(_img: unknown, x: number, y: number, w: number, h: number) {
          drawCalls.push([x, y, w, h]);
        },
        getImageData(x: number, y: number, w: number, h: number) {
          getDataCalls.push([x, y, w, h]);
          return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h };
        },
        putImageData(imgData: { width: number; height: number }, x: number, y: number) {
          putDataCalls.push([x, y, imgData.width, imgData.height]);
        },
      } as Record<string, unknown>,
      {
        get(target, prop: string) {
          if (prop in target) return target[prop];
          return () => undefined;
        },
      },
    );

    const mockCanvas = {
      width: 0,
      height: 0,
      getContext: (kind: string) => (kind === '2d' ? mockCtx : null),
    };

    interface MockImageInstance {
      decoding: string;
      src: string;
      onload: (() => void) | null;
      onerror: (() => void) | null;
    }
    const createdImages: MockImageInstance[] = [];
    class MockImage implements MockImageInstance {
      decoding = '';
      src = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        createdImages.push(this);
      }
    }

    const hadDocument = 'document' in globalThis;
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const hadImage = 'Image' in globalThis;
    const prevImage = (globalThis as Record<string, unknown>).Image;

    (globalThis as Record<string, unknown>).document = {
      createElement: (tag: string) => (tag === 'canvas' ? mockCanvas : {}),
    };
    (globalThis as Record<string, unknown>).Image = MockImage;

    const tracker = new GraphicsTracker();
    const gfx = new GraphicsUtils(tracker);
    try {
      const atlas = createCartoonSpriteAtlasTexture(gfx);
      expect(atlas.name).toBe('CartoonBillboardAtlas');
      expect(mockCanvas.width).toBe(ATLAS_WIDTH);
      expect(mockCanvas.height).toBe(ATLAS_HEIGHT);
      expect(createdImages).toHaveLength(2);

      // Clear initial synchronous atlas setup calls so we inspect only async onload sub-rects.
      clearCalls.length = 0;
      drawCalls.length = 0;
      getDataCalls.length = 0;
      putDataCalls.length = 0;

      const bushImg = createdImages.find((img) => img.src.includes('bushSprites'));
      const treeImg = createdImages.find((img) => img.src.includes('treeSprites'));
      expect(bushImg).toBeDefined();
      expect(treeImg).toBeDefined();

      const versionBeforeBush = atlas.version;
      bushImg!.onload?.();
      expect(clearCalls).toEqual([[768, 256, 1280, 256]]);
      expect(drawCalls).toEqual([[768, 256, 1280, 256]]);
      expect(getDataCalls).toEqual([[768, 256, 1280, 256]]);
      expect(putDataCalls).toEqual([[768, 256, 1280, 256]]);
      expect(atlas.version).toBeGreaterThan(versionBeforeBush);

      clearCalls.length = 0;
      drawCalls.length = 0;
      getDataCalls.length = 0;
      putDataCalls.length = 0;

      const versionBeforeTree = atlas.version;
      treeImg!.onload?.();
      expect(clearCalls).toEqual([[0, 512, 2048, 512]]);
      expect(drawCalls).toEqual([[0, 512, 2048, 512]]);
      expect(getDataCalls).toEqual([[0, 512, 2048, 512]]);
      expect(putDataCalls).toEqual([[0, 512, 2048, 512]]);
      expect(atlas.version).toBeGreaterThan(versionBeforeTree);

      // Disposed texture ignores late onload callbacks.
      tracker.disposeAll();
      clearCalls.length = 0;
      bushImg!.onload?.();
      treeImg!.onload?.();
      expect(clearCalls).toEqual([]);
    } finally {
      tracker.disposeAll();
      if (hadDocument) {
        (globalThis as Record<string, unknown>).document = prevDocument;
      } else {
        Reflect.deleteProperty(globalThis, 'document');
      }
      if (hadImage) {
        (globalThis as Record<string, unknown>).Image = prevImage;
      } else {
        Reflect.deleteProperty(globalThis, 'Image');
      }
    }
  });

  it('keeps skier framed inside vertical frustum on steep uphill off-piste slopes and concave alpine bowls across viewports', () => {
    const viewports = [
      { label: 'desktop-16:9', aspect: 16 / 9 },
      { label: 'ipad-4:3', aspect: 4 / 3 },
      { label: 'portrait-9:16', aspect: 9 / 16 },
    ] as const;
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.2, 500);
    const feetVec = new THREE.Vector3();
    const headVec = new THREE.Vector3();

    const checkProjectedBounds = (
      label: string,
      pose: CameraPose,
      skierX: number,
      skierY: number,
      skierZ: number,
      minFeetNdc: number,
      maxHeadNdc: number,
    ): void => {
      for (const vp of viewports) {
        syncPerspectiveCamera(camera, pose, pose, 1.0, vp.aspect);
        camera.updateMatrixWorld();
        feetVec.set(skierX, skierY, skierZ).project(camera);
        headVec.set(skierX, skierY + 1.85, skierZ).project(camera);
        expect(feetVec.z, `${label}/${vp.label} feet in front`).toBeLessThan(1);
        expect(feetVec.z, `${label}/${vp.label} feet past near`).toBeGreaterThan(-1);
        expect(feetVec.y, `${label}/${vp.label} feet ndcY`).toBeGreaterThanOrEqual(minFeetNdc);
        expect(headVec.y, `${label}/${vp.label} head ndcY`).toBeLessThanOrEqual(maxHeadNdc);
      }
    };

    // 1. Synthetic +25 deg uphill off-piste slope with canopy lift active (both skiing and walking)
    const slopeRad = degToRad(25);
    const tanSlope = Math.tan(slopeRad);
    const nx = 0;
    const ny = Math.cos(slopeRad);
    const nz = Math.sin(slopeRad);
    const makeUphillSurf = (z: number, walking = false): SurfaceSample => {
      const s = createSurfaceSample();
      s.valid = true;
      s.groundY = -z * tanSlope;
      s.normalX = nx;
      s.normalY = ny;
      s.normalZ = nz;
      s.tangentX = 0;
      s.tangentY = -0.24;
      s.tangentZ = -0.97;
      s.pisteWeight = 0;
      s.onPiste = false;
      if (walking) s.x = 24;
      return s;
    };
    const uphillQuery: SurfaceQueryView = {
      evaluateHeight: (_wx, wz) => -wz * tanSlope,
      sampleSurface: (_wx, wz, _segId, _s, out) => {
        Object.assign(out, makeUphillSurf(wz));
        return out;
      },
    };
    const skierUphill = createMutableSkierPose();
    skierUphill.posX = 0;
    skierUphill.posY = 0;
    skierUphill.posZ = 0;
    skierUphill.headingRad = 0;
    skierUphill.speed = 14;
    skierUphill.grounded = true;

    const rig = new CameraRig();
    rig.reset(skierUphill, makeUphillSurf(0), uphillQuery);
    checkProjectedBounds('uphill-reset', rig.currCamera, 0, 0, 0, -0.74, 0.7);
    for (let i = 0; i < 120; i++) {
      const walking = i >= 60;
      const z = -i * 0.12;
      skierUphill.posZ = z;
      skierUphill.posY = -z * tanSlope;
      skierUphill.speed = walking ? 2.5 : 14;
      skierUphill.walking = walking;
      rig.capturePrevious();
      rig.update(FIXED_DT, skierUphill, makeUphillSurf(z, walking), uphillQuery);
      checkProjectedBounds(
        `uphill-tick-${i}`,
        rig.currCamera,
        skierUphill.posX,
        skierUphill.posY,
        skierUphill.posZ,
        -0.74,
        0.7,
      );
    }

    // 2. Concave rising alpine bowl: y(z) = 0.025 * z^2 (slopes sharply upward ahead of skier)
    const bowlQuery: SurfaceQueryView = {
      evaluateHeight: (_wx, wz) => 0.025 * wz * wz,
      sampleSurface: (_wx, wz, _segId, _s, out) => {
        const dyDz = 0.05 * wz;
        const invLen = 1 / Math.hypot(1, dyDz);
        out.groundY = 0.025 * wz * wz;
        out.normalX = 0;
        out.normalY = invLen;
        out.normalZ = -dyDz * invLen;
        out.tangentX = 0;
        out.tangentY = -0.22;
        out.tangentZ = -0.975;
        out.pisteWeight = 0;
        out.onPiste = false;
        out.valid = true;
        return out;
      },
    };
    const bowlSkier = createMutableSkierPose();
    bowlSkier.posX = 0;
    bowlSkier.posZ = -4;
    bowlSkier.posY = bowlQuery.evaluateHeight(0, -4);
    bowlSkier.headingRad = 0;
    bowlSkier.speed = 12;
    bowlSkier.grounded = true;
    const bowlSurf = createSurfaceSample();
    bowlQuery.sampleSurface(0, -4, 1, 0, bowlSurf);
    const bowlRig = new CameraRig();
    bowlRig.reset(bowlSkier, bowlSurf, bowlQuery);
    checkProjectedBounds('bowl-reset', bowlRig.currCamera, bowlSkier.posX, bowlSkier.posY, bowlSkier.posZ, -0.74, 0.7);
    for (let i = 0; i < 120; i++) {
      const z = -4 - i * 0.1;
      bowlSkier.posZ = z;
      bowlSkier.posY = bowlQuery.evaluateHeight(0, z);
      bowlQuery.sampleSurface(0, z, 1, 0, bowlSurf);
      bowlRig.capturePrevious();
      bowlRig.update(FIXED_DT, bowlSkier, bowlSurf, bowlQuery);
      checkProjectedBounds(
        `bowl-tick-${i}`,
        bowlRig.currCamera,
        bowlSkier.posX,
        bowlSkier.posY,
        bowlSkier.posZ,
        -0.74,
        0.7,
      );
    }

    // 3. Live SkiSimulation carving off-piste uphill keeps projected skier inside [-0.80, +0.75]
    const sim = new SkiSimulation({ seed: 55, startStageId: 'sunny-blue' });
    try {
      const intent = createMutablePlayerIntent();
      intent.steer = -1; // carve off-piste left up hillside
      const stMut = sim.getState() as unknown as { invulnerableTimerSec: number };
      let offPisteSamples = 0;
      for (let i = 0; i < 200; i++) {
        stMut.invulnerableTimerSec = 1.0;
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
        const st = sim.getState();
        if (st.surfaceSample.pisteWeight < 0.35) {
          offPisteSamples++;
          checkProjectedBounds(
            `live-tick-${i}`,
            st.currCamera,
            st.currSkier.posX,
            st.currSkier.posY,
            st.currSkier.posZ,
            -0.8,
            0.75,
          );
        }
      }
      expect(offPisteSamples).toBeGreaterThan(20);
    } finally {
      sim.dispose();
    }
  });
});
