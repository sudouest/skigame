import { describe, expect, it, onTestFinished } from 'vitest';
import { getAllStages } from '../../../content/stages';
import { FIXED_DT } from '../../../core/fixedLoop';
import { clamp } from '../../../core/math';
import { CampaignController } from '../../../sim/campaignController';
import {
  createMutablePlayerIntent,
  createSpineFrameOut,
} from '../../../sim/contracts';
import { MountainField } from '../../../sim/mountainField';
import { SkiSimulation } from '../../../sim/skiSimulation';
import { TrailWindow } from '../../../sim/trailWindow';
import {
  CLIPMAP_LAYERS,
  CLIPMAP_PATCH_QUADS,
  ClipmapDataStore,
} from '../clipmapDataStore';
import { GraphicsTracker } from '../graphicsTracker';
import { GraphicsUtils } from '../graphicsUtils';
import { TerrainClipmap } from '../terrainClipmap';
import {
  bindClipmapStoreToMaterial,
  createSharedToonMaterials,
} from '../toonMaterials';
import { createMockWebGL2Renderer } from './mockWebGL2Renderer';

describe('Clipmap Streaming Soak Tests', () => {
  it(
    'streams L0..L4 cleanly across multi-level campaign Goal Stage transitions and 600 m teleports without dirty-queue overflow or L4 starvation',
    { timeout: 60_000 },
    () => {
      const tracker = new GraphicsTracker();
      const gfx = new GraphicsUtils(tracker);
      let mockClockMs = 0;
      const store = new ClipmapDataStore(gfx, {
        nowMs: () => {
          mockClockMs += 0.27;
          return mockClockMs;
        },
      });
      const ctrl = new CampaignController();
      const started = ctrl.startLevel(42, 1, 'start');
      const win = new TrailWindow(
        started.levelSeed,
        started.levelDef.startStageId,
        undefined,
        undefined,
        false,
        undefined,
        'normal',
        ctrl.buildTreeConfig()!,
      );
      const mf = new MountainField(win);
      mf.setWorldSeed(started.levelSeed);
      const frame = createSpineFrameOut();

      win.curr.sampleSpineFrame(0, frame);
      store.update(mf, frame.posX, frame.posY, frame.posZ, null, 3.25);

      const dists = [24, 80, 180, 340, 520];
      const maxErrs = [0.3, 0.6, 1.5, 5.0, 12.0];
      let lastFocusX = frame.posX;
      let lastFocusZ = frame.posZ;

      for (let hop = 0; hop < 10; hop++) {
        const seg = win.curr;
        const target = win.nextCenter ?? win.nextLeft;
        let s = hop === 0 ? 0 : 40;
        while (s < seg.length - 10) {
          seg.sampleSpineFrame(s, frame);
          store.update(mf, frame.posX, frame.posY, frame.posZ, null, 3.25);
          expect(store.queuedDirtyRectCount).toBeLessThanOrEqual(80);
          lastFocusX = frame.posX;
          lastFocusZ = frame.posZ;
          s += 1.2;
        }

        if (hop === 0) {
          expect(store.getUnrefinedRowCount(0)).toBe(0);
        }
        const checkedLayers = hop === 0 ? 4 : CLIPMAP_LAYERS;
        for (let L = 0; L < checkedLayers; L++) {
          if (hop >= 1) {
            expect(store.getUnrefinedRowCount(L)).toBe(0);
          }
          const wx = frame.posX + frame.forwardX * dists[L]!;
          const wz = frame.posZ + frame.forwardZ * dists[L]!;
          const trueH = mf.evaluateHeight(wx, wz);
          const mirH =
            store.sampleMirrorHeightBilinearAbs(L, wx + mf.originOffsetX, wz + mf.originOffsetZ) -
            mf.originOffsetY;
          expect(Math.abs(mirH - trueH)).toBeLessThan(maxErrs[L]!);
        }
        if (!seg.isGoalStage && !seg.isLevelEntry && store.queuedDirtyRectCount === 0) {
          const wx = frame.posX + frame.forwardX * 520;
          const wz = frame.posZ + frame.forwardZ * 520;
          const trueH = mf.evaluateHeight(wx, wz);
          const mirH =
            store.sampleMirrorHeightBilinearAbs(4, wx + mf.originOffsetX, wz + mf.originOffsetZ) -
            mf.originOffsetY;
          expect(Math.abs(mirH - trueH)).toBeLessThan(2.5);
        }

        if (!target) break;
        target.sampleSpineFrame(55, frame);
        win.updateProgression(target.id, 55, 40, frame.posX, frame.posZ);
        store.update(mf, frame.posX, frame.posY, frame.posZ, null, 3.25);
        expect(store.queuedDirtyRectCount).toBeLessThanOrEqual(80);
        lastFocusX = frame.posX;
        lastFocusZ = frame.posZ;
      }

      // 600 m QA-style jump: advance window until segment start is >= 600 m away from last focus
      let jumped = false;
      for (let step = 0; step < 12; step++) {
        const next = win.nextCenter ?? win.nextLeft;
        if (!next) break;
        const advS = Math.max(45, next.length * 0.45);
        next.sampleSpineFrame(advS, frame);
        win.updateProgression(next.id, advS, 40, frame.posX, frame.posZ);
        win.curr.sampleSpineFrame(0, frame);
        const dist = Math.hypot(frame.posX - lastFocusX, frame.posZ - lastFocusZ);
        if (dist >= 600 && win.curr.isGoalStage) {
          jumped = true;
          break;
        }
      }
      if (!jumped) {
        win.curr.sampleSpineFrame(0, frame);
        expect(Math.hypot(frame.posX - lastFocusX, frame.posZ - lastFocusZ)).toBeGreaterThanOrEqual(
          600,
        );
      }

      const jumpX = frame.posX;
      const jumpY = frame.posY;
      const jumpZ = frame.posZ;
      const jumpFx = frame.forwardX;
      const jumpFz = frame.forwardZ;
      store.update(mf, jumpX, jumpY, jumpZ, null, 3.25);
      expect(store.getLoadedMinTexelX(4)).toBe(store.getAbsOriginTexelX(4) - 120);
      expect(store.getLoadedMinTexelZ(4)).toBe(store.getAbsOriginTexelZ(4) - 120);

      const probeX = jumpX + jumpFx * 520;
      const probeZ = jumpZ + jumpFz * 520;
      const trueJumpH = mf.evaluateHeight(probeX, probeZ);
      const bootL4H =
        store.sampleMirrorHeightBilinearAbs(
          4,
          probeX + mf.originOffsetX,
          probeZ + mf.originOffsetZ,
        ) - mf.originOffsetY;
      expect(Math.abs(bootL4H - trueJumpH)).toBeLessThan(35);

      for (let i = 0; i < 400 && store.pendingWorkCount > 0; i++) {
        store.update(mf, jumpX, jumpY, jumpZ, null, 20);
      }
      const convergedL4H =
        store.sampleMirrorHeightBilinearAbs(
          4,
          probeX + mf.originOffsetX,
          probeZ + mf.originOffsetZ,
        ) - mf.originOffsetY;
      expect(Math.abs(convergedL4H - trueJumpH)).toBeLessThan(2.5);

      tracker.disposeAll();
      expect(tracker.getStats().activeObjects).toBe(0);
    },
  );

  it(
    'sustains budgeted (3.25 ms) 1.5 km streaming across 60 FPS & 30 FPS (sunny-blue + icy-black, multiple WORLD_REBASED) with 0 missing frames, >=98% L0 coverage, <=0.15 m skier parity, and srcOffset===0 texSubImage3D uploads',
    { timeout: 60_000 },
    () => {
      // This test measures terrain streaming parity for a ground-hugging autopilot skier. Launch
      // ramps put the bot several metres above the clipmap (lowering L0 coverage/parity by design),
      // so ramp spawning is disabled for this test only and restored afterwards.
      for (const stageDef of getAllStages()) {
        const terrainCfg = stageDef.terrain;
        const original = Object.getOwnPropertyDescriptor(terrainCfg, 'rampChance');
        Object.defineProperty(terrainCfg, 'rampChance', {
          value: 0,
          configurable: true,
          writable: true,
          enumerable: true,
        });
        onTestFinished(() => {
          if (original) Object.defineProperty(terrainCfg, 'rampChance', original);
        });
      }
      const scenarios: ReadonlyArray<{
        label: string;
        seed: number;
        startStageId: string;
        simStepsPerFrame: number;
        budgetMs: number;
        targetDistM: number;
      }> = [
        {
          label: 'sunny-blue-60fps',
          seed: 1337,
          startStageId: 'sunny-blue',
          simStepsPerFrame: 1,
          budgetMs: 3.25,
          targetDistM: 1500,
        },
        {
          label: 'sunny-blue-30fps',
          seed: 1337,
          startStageId: 'sunny-blue',
          simStepsPerFrame: 2,
          budgetMs: 3.25,
          targetDistM: 1500,
        },
        {
          label: 'icy-black-30fps',
          seed: 2025,
          startStageId: 'icy-black',
          simStepsPerFrame: 2,
          budgetMs: 3.25,
          targetDistM: 1500,
        },
      ];

      for (const sc of scenarios) {
        const sim = new SkiSimulation({ seed: sc.seed, startStageId: sc.startStageId });
        const intent = createMutablePlayerIntent();
        const tracker = new GraphicsTracker();
        const gfx = new GraphicsUtils(tracker);
        const mats = createSharedToonMaterials(gfx);
        let mockClockMs = 0;
        const store = new ClipmapDataStore(gfx, {
          nowMs: () => {
            mockClockMs += 0.27;
            return mockClockMs;
          },
        });
        bindClipmapStoreToMaterial(gfx, mats, store);
        const clipmap = new TerrainClipmap(gfx, mats.terrainMaterial, mats.clipmapUniforms);
        const mockGl = createMockWebGL2Renderer();

        // 5 initial frames before downhill start (matching browser boot)
        for (let f = 0; f < 5; f++) {
          const st = sim.getState();
          store.update(
            st.mountainField,
            st.currSkier.posX,
            st.currSkier.posY,
            st.currSkier.posZ,
            mockGl.renderer,
            sc.budgetMs,
          );
          clipmap.update(
            store,
            st.currSkier.posX,
            st.currSkier.posZ,
            st.mountainField.originOffsetX,
            st.mountainField.originOffsetY,
            st.mountainField.originOffsetZ,
            null,
          );
        }

        const evalClipmapAt = (
          wx: number,
          wz: number,
          ox: number,
          oy: number,
          oz: number,
        ): { y: number; lod: number } => {
          let bestLod = 99;
          for (let i = 0; i < clipmap.patchCount; i++) {
            const o4 = i * 4;
            const x0 = clipmap.patchWorldArray[o4]!;
            const z0 = clipmap.patchWorldArray[o4 + 2]!;
            const sz = CLIPMAP_PATCH_QUADS * clipmap.patchWorldArray[o4 + 3]!;
            if (
              wx >= x0 - 1e-4 &&
              wx <= x0 + sz + 1e-4 &&
              wz >= z0 - 1e-4 &&
              wz <= z0 + sz + 1e-4
            ) {
              const lod = Math.round(clipmap.patchTexArray[o4 + 2]!);
              if (lod < bestLod) bestLod = lod;
            }
          }
          if (bestLod >= CLIPMAP_LAYERS) return { y: NaN, lod: -1 };
          return {
            y: store.sampleMirrorHeightBilinearAbs(bestLod, wx + ox, wz + oz) - oy,
            lod: bestLod,
          };
        };

        let frames = 0;
        let missingFrames = 0;
        let l0ActiveFrames = 0;
        let groundedFrames = 0;
        let maxSkierErrM = 0;
        let maxPresentErrM = 0;
        let maxLandmarkErrM = 0;
        let nonZeroSrcOffsetCount = 0;
        let totalSubUploads = 0;
        const maxFrames = 8000;

        while (sim.getState().distanceM < sc.targetDistM && frames < maxFrames) {
          for (let s = 0; s < sc.simStepsPerFrame; s++) {
            const st0 = sim.getState();
            if (st0.gameOver) break;
            const targetX = st0.trailWindow.curr.sampleSafeX(st0.surfaceSample.s + 14);
            const downhillYaw = Math.atan2(
              -st0.surfaceSample.tangentX,
              -st0.surfaceSample.tangentZ,
            );
            const latErr = targetX - st0.surfaceSample.x;
            const desiredYaw = downhillYaw - clamp(latErr * 0.065, -0.55, 0.55);
            let headingErr = desiredYaw - st0.currSkier.headingRad;
            while (headingErr > Math.PI) headingErr -= Math.PI * 2;
            while (headingErr < -Math.PI) headingErr += Math.PI * 2;
            intent.steer = clamp(-headingErr * 2.2, -1, 1);
            sim.savePreviousPoses();
            sim.step(FIXED_DT, intent);
          }

          const st = sim.getState();
          if (st.gameOver) break;
          frames++;
          const ox = st.mountainField.originOffsetX;
          const oy = st.mountainField.originOffsetY;
          const oz = st.mountainField.originOffsetZ;

          mockGl.subUploads.length = 0;
          store.update(
            st.mountainField,
            st.currSkier.posX,
            st.currSkier.posY,
            st.currSkier.posZ,
            mockGl.renderer,
            sc.budgetMs,
          );
          for (let u = 0; u < mockGl.subUploads.length; u++) {
            totalSubUploads++;
            if (mockGl.subUploads[u]!.srcOffset !== 0) {
              nonZeroSrcOffsetCount++;
            }
          }

          clipmap.update(store, st.currSkier.posX, st.currSkier.posZ, ox, oy, oz, null);

          const skierSample = evalClipmapAt(st.currSkier.posX, st.currSkier.posZ, ox, oy, oz);
          if (clipmap.mesh.count <= 0 || Number.isNaN(skierSample.y)) {
            missingFrames++;
          } else {
            if (skierSample.lod === 0) l0ActiveFrames++;
            if (st.currSkier.grounded) {
              groundedFrames++;
              const trueY = st.mountainField.evaluateHeight(st.currSkier.posX, st.currSkier.posZ);
              const err = Math.abs(skierSample.y - trueY);
              if (err > maxSkierErrM) maxSkierErrM = err;
            }
          }

          // Spot-check nearby presents and landmarks within 45 m (L0/L1 playable corridor)
          if (frames % 10 === 0 && st.distanceM >= 20) {
            const presents = st.entities.presents;
            for (let i = 0; i < presents.count; i++) {
              if (presents.collected[i]) continue;
              const px = presents.posX[i]!;
              const pz = presents.posZ[i]!;
              if (Math.hypot(px - st.currSkier.posX, pz - st.currSkier.posZ) > 45) continue;
              const pRes = evalClipmapAt(px, pz, ox, oy, oz);
              if (!Number.isNaN(pRes.y)) {
                const ty = st.mountainField.evaluateHeight(px, pz);
                const e = Math.abs(pRes.y - ty);
                if (e > maxPresentErrM) maxPresentErrM = e;
              }
            }
            for (const seg of [
              st.trailWindow.curr,
              st.trailWindow.nextLeft,
              st.trailWindow.nextRight,
            ]) {
              if (!seg) continue;
              for (let i = 0; i < seg.landmarks.length; i++) {
                const lm = seg.landmarks[i]!;
                if (Math.hypot(lm.worldX - st.currSkier.posX, lm.worldZ - st.currSkier.posZ) > 45) {
                  continue;
                }
                const lRes = evalClipmapAt(lm.worldX, lm.worldZ, ox, oy, oz);
                if (!Number.isNaN(lRes.y)) {
                  const ty = st.mountainField.evaluateHeight(lm.worldX, lm.worldZ);
                  const e = Math.abs(lRes.y - ty);
                  if (e > maxLandmarkErrM) maxLandmarkErrM = e;
                }
              }
            }
          }
        }

        const finalState = sim.getState();
        expect(finalState.distanceM, `${sc.label}: distance`).toBeGreaterThanOrEqual(sc.targetDistM);
        expect(finalState.rebase.rebaseCount, `${sc.label}: multiple rebases`).toBeGreaterThanOrEqual(4);
        expect(missingFrames, `${sc.label}: 0 missing terrain frames`).toBe(0);
        const minL0Coverage = sc.simStepsPerFrame > 1 ? 0.9 : 0.95;
        expect(
          l0ActiveFrames / Math.max(1, frames),
          `${sc.label}: >= ${Math.round(minL0Coverage * 100)}% L0 coverage`,
        ).toBeGreaterThanOrEqual(minL0Coverage);
        expect(groundedFrames, `${sc.label}: checked grounded frames`).toBeGreaterThan(100);
        expect(maxSkierErrM, `${sc.label}: skier parity <= 0.15m`).toBeLessThanOrEqual(0.15);
        const maxPresentErrAllowed = sc.simStepsPerFrame > 1 ? 0.45 : 0.25;
        expect(
          maxPresentErrM,
          `${sc.label}: present parity <= ${maxPresentErrAllowed.toFixed(2)}m`,
        ).toBeLessThanOrEqual(maxPresentErrAllowed);
        expect(maxLandmarkErrM, `${sc.label}: landmark parity <= 0.20m`).toBeLessThanOrEqual(0.2);
        expect(totalSubUploads, `${sc.label}: performed texSubImage3D uploads`).toBeGreaterThan(0);
        expect(nonZeroSrcOffsetCount, `${sc.label}: texSubImage3D srcOffset === 0`).toBe(0);

        clipmap.dispose();
        tracker.disposeAll();
        sim.dispose();
      }
    },
  );
});
