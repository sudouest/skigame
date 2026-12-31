import { describe, expect, it } from 'vitest';
import { getSkierDef } from '../../content/characters';
import { SPEED_PATCH_TUNING } from '../../content/gameplayTuning';
import { FIXED_DT } from '../../core/fixedLoop';
import { clamp } from '../../core/math';
import {
  SPEED_PATCH_KIND_HALFPIPE_FLOOR,
  SPEED_PATCH_KIND_OPEN_TRAIL,
  SPEED_PATCH_SAMPLE_COUNT,
  createMutablePlayerIntent,
  createSpeedPatchEvalOut,
  createSpineFrameOut,
  createSpineProjectionOut,
  createSurfaceSample,
  evaluateSpeedPatchAt,
  type SurfaceQueryView,
} from '../contracts';
import { CameraRig } from '../cameraRig';
import { SpeedPatchPool, type PoolPruneKind } from '../entityPools';
import { resolveDefaultPhysicsRuntime } from '../physics/joltRuntime';
import { SkiSimulation } from '../skiSimulation';
import type { TrailSegment } from '../trailSegment';
import { createStubSkierPose } from '../../test/simTestFixtures';

function makeStraightPatchArrays(
  startZ: number,
  lengthM: number,
  halfWidth: number,
  centerXOffset = 0,
  groundY = 0,
): {
  centerX: Float32Array;
  centerY: Float32Array;
  centerZ: Float32Array;
  leftX: Float32Array;
  leftY: Float32Array;
  leftZ: Float32Array;
  rightX: Float32Array;
  rightY: Float32Array;
  rightZ: Float32Array;
  normalX: Float32Array;
  normalY: Float32Array;
  normalZ: Float32Array;
} {
  const S = SPEED_PATCH_SAMPLE_COUNT;
  const centerX = new Float32Array(S);
  const centerY = new Float32Array(S);
  const centerZ = new Float32Array(S);
  const leftX = new Float32Array(S);
  const leftY = new Float32Array(S);
  const leftZ = new Float32Array(S);
  const rightX = new Float32Array(S);
  const rightY = new Float32Array(S);
  const rightZ = new Float32Array(S);
  const normalX = new Float32Array(S);
  const normalY = new Float32Array(S).fill(1);
  const normalZ = new Float32Array(S);

  for (let r = 0; r < S; r++) {
    const u = r / (S - 1);
    const z = startZ - u * lengthM;
    centerX[r] = centerXOffset;
    centerY[r] = groundY;
    centerZ[r] = z;
    leftX[r] = centerXOffset - halfWidth;
    leftY[r] = groundY;
    leftZ[r] = z;
    rightX[r] = centerXOffset + halfWidth;
    rightY[r] = groundY;
    rightZ[r] = z;
  }
  return {
    centerX,
    centerY,
    centerZ,
    leftX,
    leftY,
    leftZ,
    rightX,
    rightY,
    rightZ,
    normalX,
    normalY,
    normalZ,
  };
}

function getAllActiveSegments(sim: SkiSimulation): TrailSegment[] {
  const tw = (sim as unknown as { trailWindow: {
    prev: TrailSegment | null;
    curr: TrailSegment;
    nextLeft: TrailSegment | null;
    nextCenter: TrailSegment | null;
    nextRight: TrailSegment | null;
  } }).trailWindow;
  const segs: TrailSegment[] = [];
  const push = (seg: TrailSegment | null): void => {
    if (!seg) return;
    segs.push(seg);
    for (let i = 0; i < seg.sideSpurs.length; i++) {
      segs.push(seg.sideSpurs[i]!);
    }
  };
  push(tw.prev);
  push(tw.curr);
  push(tw.nextLeft);
  push(tw.nextCenter);
  push(tw.nextRight);
  return segs;
}

describe('Mountain Tailwind Ribbon speed patches', () => {
  it('evaluates XZ membership accurately, supports shiftOrigin, and prunes cleanly by segment', () => {
    const pool = new SpeedPatchPool();
    const out = createSpeedPatchEvalOut();
    expect(pool.version).toBe(0);

    const a = makeStraightPatchArrays(-10, 26, 2.0, 0, 5);
    const b = makeStraightPatchArrays(-60, 24, 1.8, 3.5, -2);
    const idxA = pool.add(
      10,
      26,
      2.0,
      1.0,
      SPEED_PATCH_KIND_OPEN_TRAIL,
      a.centerX,
      a.centerY,
      a.centerZ,
      a.leftX,
      a.leftY,
      a.leftZ,
      a.rightX,
      a.rightY,
      a.rightZ,
      a.normalX,
      a.normalY,
      a.normalZ,
    );
    const idxB = pool.add(
      20,
      24,
      1.8,
      0.92,
      SPEED_PATCH_KIND_HALFPIPE_FLOOR,
      b.centerX,
      b.centerY,
      b.centerZ,
      b.leftX,
      b.leftY,
      b.leftZ,
      b.rightX,
      b.rightY,
      b.rightZ,
      b.normalX,
      b.normalY,
      b.normalZ,
    );
    expect(idxA).toBe(0);
    expect(idxB).toBe(1);
    expect(pool.count).toBe(2);
    expect(pool.version).toBe(2);

    // Midpoint inside patch A
    expect(evaluateSpeedPatchAt(0.5, -23, pool, out)).toBe(true);
    expect(out.inside).toBe(true);
    expect(out.patchIndex).toBe(0);
    expect(out.dirX).toBeCloseTo(0, 5);
    expect(out.dirZ).toBeCloseTo(-1, 5);
    expect(out.strength).toBeCloseTo(1.0, 5);
    expect(out.progress).toBeCloseTo(0.5, 2);

    // Within halfWidth + 0.20 m lateral pad (2.0 + 0.20 = 2.20)
    expect(evaluateSpeedPatchAt(2.15, -23, pool, out)).toBe(true);
    // Outside lateral pad
    expect(evaluateSpeedPatchAt(2.35, -23, pool, out)).toBe(false);
    // Upstream well before start
    expect(evaluateSpeedPatchAt(0, -6, pool, out)).toBe(false);

    // Regression: 24 m, halfWidth = 2.1 ribbon must reject 0.35 m & 1.0 m upstream/downstream
    // of entry/exit while accepting exact entry (-10) and exit (-34) boundaries
    const endCapPool = new SpeedPatchPool();
    const capArr = makeStraightPatchArrays(-10, 24, 2.1, 0, 0);
    endCapPool.add(
      1,
      24,
      2.1,
      1.0,
      SPEED_PATCH_KIND_OPEN_TRAIL,
      capArr.centerX,
      capArr.centerY,
      capArr.centerZ,
      capArr.leftX,
      capArr.leftY,
      capArr.leftZ,
      capArr.rightX,
      capArr.rightY,
      capArr.rightZ,
      capArr.normalX,
      capArr.normalY,
      capArr.normalZ,
    );
    expect(evaluateSpeedPatchAt(0, -9.0, endCapPool, out)).toBe(false); // 1.0 m upstream of -10
    expect(evaluateSpeedPatchAt(0, -35.0, endCapPool, out)).toBe(false); // 1.0 m downstream of -34
    expect(evaluateSpeedPatchAt(0, -9.65, endCapPool, out)).toBe(false); // 0.35 m upstream of -10
    expect(evaluateSpeedPatchAt(0, -34.35, endCapPool, out)).toBe(false); // 0.35 m downstream of -34
    expect(evaluateSpeedPatchAt(0, -10.0, endCapPool, out)).toBe(true); // exactly at entry
    expect(evaluateSpeedPatchAt(0, -34.0, endCapPool, out)).toBe(true); // exactly at exit

    // 128 m floating-origin shift invariance
    const dx = 128;
    const dy = -42;
    const dz = -128;
    const verBeforeShift = pool.version;
    pool.shiftOrigin(dx, dy, dz);
    expect(pool.version).toBe(verBeforeShift + 1);
    expect(evaluateSpeedPatchAt(0.5 - dx, -23 - dz, pool, out)).toBe(true);
    expect(out.patchIndex).toBe(0);
    expect(pool.centerY[0]).toBeCloseTo(5 - dy, 5);
    expect(pool.leftY[0]).toBeCloseTo(5 - dy, 5);
    expect(pool.rightY[0]).toBeCloseTo(5 - dy, 5);
    expect(pool.normalY[0]).toBeCloseTo(1, 5);

    // Prune segment 10 -> patch B swaps into index 0 with all 16 rows intact
    const swapEvents: Array<{ kind: PoolPruneKind; rem: number; moved: number }> = [];
    const verBeforePrune = pool.version;
    pool.pruneBySegment(10, (kind, rem, moved) => {
      swapEvents.push({ kind, rem, moved });
    });
    expect(pool.count).toBe(1);
    expect(pool.version).toBe(verBeforePrune + 1);
    expect(swapEvents).toEqual([{ kind: 'speedPatch', rem: 0, moved: 1 }]);
    expect(pool.segmentIds[0]).toBe(20);
    expect(pool.kind[0]).toBe(SPEED_PATCH_KIND_HALFPIPE_FLOOR);
    expect(evaluateSpeedPatchAt(3.5 - dx, -72 - dz, pool, out)).toBe(true);
    expect(out.patchIndex).toBe(0);
    expect(out.strength).toBeCloseTo(0.92, 5);

    pool.clear();
    expect(pool.count).toBe(0);
  });

  it('biases open-trail ribbons heavily toward gentle Campaign L1 vs steep L12 and enforces the <= 21.5 deg cutoff', () => {
    const sim = new SkiSimulation({ seed: 1001, gameMode: 'campaign', campaignLevel: 1 });
    const projScratch = createSpineProjectionOut();
    const frameScratch = createSpineFrameOut();

    let l1OpenCount = 0;
    let l12OpenCount = 0;

    try {
      const seeds = [1001, 1337, 2048, 3091, 4242, 5555];
      for (const seed of seeds) {
        sim.reset(seed, 'skier_badger', { gameMode: 'campaign', campaignLevel: 1 });
        const stL1 = sim.getState();
        const patchesL1 = stL1.entities.speedPatches;
        const segsL1 = getAllActiveSegments(sim);

        for (let i = 0; i < patchesL1.count; i++) {
          if (patchesL1.kind[i] !== SPEED_PATCH_KIND_OPEN_TRAIL) continue;
          l1OpenCount++;
          const seg = segsL1.find((s) => s.id === patchesL1.segmentIds[i]);
          expect(seg).toBeDefined();
          const base = i * patchesL1.sampleCount;
          for (let r = 0; r < patchesL1.sampleCount; r++) {
            seg!.projectXZ(patchesL1.centerX[base + r]!, patchesL1.centerZ[base + r]!, projScratch);
            seg!.sampleSpineFrame(projScratch.s, frameScratch);
            const pitchDeg = (-frameScratch.pitchRad * 180) / Math.PI;
            expect(pitchDeg).toBeLessThanOrEqual(SPEED_PATCH_TUNING.openTrailMaxPitchDeg + 0.05);
            if (!seg!.isSideSpur) {
              const minAllowedS = seg!.fork.isForkChild ? 20 : 22;
              expect(projScratch.s).toBeGreaterThanOrEqual(minAllowedS - 0.5);
              if (seg!.fork.hasFork) {
                expect(projScratch.s).toBeLessThanOrEqual(seg!.fork.obstacleFreeStartS - 20 + 0.5);
              }
            }
          }
        }

        sim.reset(seed, 'skier_jackalope', { gameMode: 'campaign', campaignLevel: 12 });
        const stL12 = sim.getState();
        const patchesL12 = stL12.entities.speedPatches;
        const segsL12 = getAllActiveSegments(sim);

        for (let i = 0; i < patchesL12.count; i++) {
          if (patchesL12.kind[i] !== SPEED_PATCH_KIND_OPEN_TRAIL) continue;
          l12OpenCount++;
          const seg = segsL12.find((s) => s.id === patchesL12.segmentIds[i]);
          expect(seg).toBeDefined();
          const base = i * patchesL12.sampleCount;
          for (let r = 0; r < patchesL12.sampleCount; r++) {
            seg!.projectXZ(
              patchesL12.centerX[base + r]!,
              patchesL12.centerZ[base + r]!,
              projScratch,
            );
            seg!.sampleSpineFrame(projScratch.s, frameScratch);
            const pitchDeg = (-frameScratch.pitchRad * 180) / Math.PI;
            expect(pitchDeg).toBeLessThanOrEqual(SPEED_PATCH_TUNING.openTrailMaxPitchDeg + 0.05);
          }
        }
      }

      // L1 gentle Powder Bowl must produce far more open-trail ribbons than steep L12
      expect(l1OpenCount).toBeGreaterThanOrEqual(seeds.length * 2);
      expect(l1OpenCount).toBeGreaterThan(l12OpenCount * 3);
    } finally {
      sim.dispose();
    }
  });

  it('always places 1-3 trough-floor tailwind ribbons in standalone halfpipes and treeHalfpipe spurs regardless of steepness', () => {
    const sim = new SkiSimulation({ seed: 1042, gameMode: 'endless', startStageId: 'granite-gorge' });
    try {
      // Steep standalone halfpipe on icy-black (open-trail cutoff would reject, but halfpipe floor always spawns!)
      for (const stageId of ['granite-gorge', 'icy-black'] as const) {
        sim.reset(1042, 'skier_fox', {
          gameMode: 'endless',
          startStageId: stageId,
          forkMode: 'lock',
          progressiveDifficulty: false,
          terrainExperiment: { kind: 'halfpipe' },
        });
        const st = sim.getState();
        const currId = st.trailWindow.curr.id;
        let floorCount = 0;
        for (let i = 0; i < st.entities.speedPatches.count; i++) {
          if (
            st.entities.speedPatches.segmentIds[i] === currId &&
            st.entities.speedPatches.kind[i] === SPEED_PATCH_KIND_HALFPIPE_FLOOR
          ) {
            floorCount++;
          }
        }
        expect(floorCount, `${stageId} standalone halfpipe`).toBeGreaterThanOrEqual(1);
        expect(floorCount, `${stageId} standalone halfpipe`).toBeLessThanOrEqual(3);
      }

      // treeHalfpipe side spur on sunny-blue
      sim.reset(2048, 'skier_fox', {
        gameMode: 'endless',
        startStageId: 'sunny-blue',
        forkMode: 'lock',
        progressiveDifficulty: false,
        terrainExperiment: { kind: 'sideSpur', spurTheme: 'treeHalfpipe', sideSign: 1 },
      });
      const stSpur = sim.getState();
      const segs = getAllActiveSegments(sim);
      const treeSpur = segs.find((s) => s.isSideSpur && s.spurTheme === 'treeHalfpipe');
      expect(treeSpur).toBeDefined();
      let spurFloorCount = 0;
      for (let i = 0; i < stSpur.entities.speedPatches.count; i++) {
        if (
          stSpur.entities.speedPatches.segmentIds[i] === treeSpur!.id &&
          stSpur.entities.speedPatches.kind[i] === SPEED_PATCH_KIND_HALFPIPE_FLOOR
        ) {
          spurFloorCount++;
        }
      }
      expect(spurFloorCount).toBeGreaterThanOrEqual(1);
      expect(spurFloorCount).toBeLessThanOrEqual(3);
    } finally {
      sim.dispose();
    }
  });

  it('guarantees zero static hazard, ramp, or structure overlap along every sample row of every ribbon', () => {
    const sim = new SkiSimulation({ seed: 1337, gameMode: 'campaign', campaignLevel: 1 });
    try {
      const configs = [
        { seed: 1337, gameMode: 'campaign' as const, campaignLevel: 1, startStageId: 'powder-bowl' },
        { seed: 2048, gameMode: 'endless' as const, startStageId: 'powder-bowl' },
        { seed: 3091, gameMode: 'endless' as const, startStageId: 'sunny-blue' },
        {
          seed: 1042,
          gameMode: 'endless' as const,
          startStageId: 'granite-gorge',
          terrainExperiment: { kind: 'halfpipe' as const },
        },
        {
          seed: 2048,
          gameMode: 'endless' as const,
          startStageId: 'sunny-blue',
          terrainExperiment: { kind: 'sideSpur' as const, spurTheme: 'treeHalfpipe' as const },
        },
      ];

      let checkedPatches = 0;
      for (const cfg of configs) {
        sim.reset(cfg.seed, 'skier_fox', {
          gameMode: cfg.gameMode,
          campaignLevel: cfg.campaignLevel,
          startStageId: cfg.startStageId,
          forkMode: 'lock',
          progressiveDifficulty: false,
          terrainExperiment: cfg.terrainExperiment ?? null,
        });
        const st = sim.getState();
        const patches = st.entities.speedPatches;
        const hazards = st.entities.hazards;
        const ramps = st.entities.ramps;
        const structs = st.entities.structures;

        for (let p = 0; p < patches.count; p++) {
          checkedPatches++;
          const segId = patches.segmentIds[p]!;
          const hw = patches.halfWidth[p]!;
          const base = p * patches.sampleCount;

          for (let r = 0; r < patches.sampleCount; r++) {
            const cx = patches.centerX[base + r]!;
            const cz = patches.centerZ[base + r]!;

            for (let h = 0; h < hazards.count; h++) {
              if (hazards.segmentIds[h] !== segId) continue;
              const dist = Math.hypot(cx - hazards.posX[h]!, cz - hazards.posZ[h]!);
              expect(dist, `patch ${p} row ${r} vs hazard ${hazards.defIds[h]}`).toBeGreaterThan(
                hw + hazards.radius[h]!,
              );
            }
            for (let rm = 0; rm < ramps.count; rm++) {
              if (ramps.segmentIds[rm] !== segId) continue;
              const dist = Math.hypot(cx - ramps.posX[rm]!, cz - ramps.posZ[rm]!);
              expect(dist, `patch ${p} row ${r} vs ramp`).toBeGreaterThan(hw);
            }
            for (let s = 0; s < structs.count; s++) {
              if (structs.segmentIds[s] !== segId) continue;
              const dist = Math.hypot(cx - structs.posX[s]!, cz - structs.posZ[s]!);
              expect(dist, `patch ${p} row ${r} vs structure ${structs.defIds[s]}`).toBeGreaterThan(
                hw + structs.boundingRadius[s]!,
              );
            }
          }
        }
      }

      expect(checkedPatches).toBeGreaterThanOrEqual(8);
    } finally {
      sim.dispose();
    }
  });

  it('accelerates Badger and Jackalope on tailwind ribbons, emits once per patch, lingers, and suppresses on brake/rock/wipeout/goal', () => {
    const sim = new SkiSimulation({
      seed: 1337,
      gameMode: 'campaign',
      campaignLevel: 1,
      skierId: 'skier_badger',
    });
    const intent = createMutablePlayerIntent();
    const enteredEvents: Array<{ patchIndex: number; kind: 0 | 1; strength: number }> = [];
    const unsub = sim.eventBus.on('SPEED_PATCH_ENTERED', (ev) => {
      enteredEvents.push({
        patchIndex: ev.patchIndex,
        kind: ev.kind,
        strength: ev.strength,
      });
    });

    try {
      for (const skierId of ['skier_badger', 'skier_jackalope'] as const) {
        enteredEvents.length = 0;
        sim.reset(1337, skierId, { gameMode: 'campaign', campaignLevel: 1 });
        expect(
          sim.seekFeatureForQA('speed-patch', -4, { stationary: false, initialSpeedMps: 14 }),
          `seek speed-patch for ${skierId}`,
        ).toBe(true);

        const initialSpeed = sim.getState().currSkier.speed;
        let peakBoostIntensity = 0;
        let peakSpeed = initialSpeed;
        let sawBoostLingerAfterExit = false;
        let enteredTick = -1;

        for (let t = 0; t < 180; t++) {
          const st = sim.getState();
          // Follow patch centerline / safe trail downhill
          const patches = st.entities.speedPatches;
          const pIdx = enteredEvents[0]?.patchIndex ?? 0;
          if (patches.count > 0 && pIdx < patches.count) {
            const base = pIdx * patches.sampleCount;
            const targetRow = clamp(Math.floor((t / 90) * (patches.sampleCount - 1)), 0, patches.sampleCount - 1);
            const tx = patches.centerX[base + targetRow]!;
            const tz = patches.centerZ[base + targetRow]!;
            const dx = tx - st.currSkier.posX;
            const dz = tz - st.currSkier.posZ;
            if (Math.hypot(dx, dz) > 2.0) {
              const targetYaw = Math.atan2(-dx, -dz);
              let err = targetYaw - st.currSkier.headingRad;
              while (err > Math.PI) err -= Math.PI * 2;
              while (err < -Math.PI) err += Math.PI * 2;
              intent.steer = clamp(-err * 2.0, -0.5, 0.5);
            } else {
              intent.steer = 0;
            }
          } else {
            intent.steer = 0;
          }
          intent.brake = false;
          intent.brakeAmount = 0;
          intent.pushOff = false;

          sim.savePreviousPoses();
          sim.step(FIXED_DT, intent);

          const post = sim.getState();
          if (post.speedBoostIntensity > peakBoostIntensity) {
            peakBoostIntensity = post.speedBoostIntensity;
          }
          if (post.currSkier.speed > peakSpeed) {
            peakSpeed = post.currSkier.speed;
          }
          if (enteredTick < 0 && enteredEvents.length > 0) {
            enteredTick = t;
          }
          if (
            enteredTick >= 0 &&
            t > enteredTick + 10 &&
            post.speedBoostRemainingSec > 0 &&
            post.speedBoostRemainingSec < SPEED_PATCH_TUNING.lingerDurationSec - 0.05
          ) {
            sawBoostLingerAfterExit = true;
          }
        }

        const skierDef = getSkierDef(skierId)!;
        expect(enteredEvents.length, `${skierId} emitted SPEED_PATCH_ENTERED`).toBeGreaterThanOrEqual(1);
        expect(peakBoostIntensity, `${skierId} peak intensity`).toBeGreaterThan(0.75);
        expect(peakSpeed, `${skierId} accelerated cleanly`).toBeGreaterThan(initialSpeed + 4.5);
        expect(
          peakSpeed,
          `${skierId} respects maxSpeed + bonus ceiling`,
        ).toBeLessThanOrEqual(
          skierDef.stats.maxSpeed + skierDef.handling.tuckBoost + SPEED_PATCH_TUNING.maxSpeedBonusMps + 2.5,
        );
        expect(sawBoostLingerAfterExit, `${skierId} lingered smoothly after leaving ribbon`).toBe(true);
      }

      // Brake suppression (> 0.25) clears boost immediately
      sim.reset(1337, 'skier_badger', { gameMode: 'campaign', campaignLevel: 1 });
      expect(sim.seekFeatureForQA('speed-patch', -2, { stationary: false, initialSpeedMps: 15 })).toBe(true);
      intent.steer = 0;
      intent.brake = false;
      intent.brakeAmount = 0;
      for (let t = 0; t < 25; t++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
        if (sim.getState().speedBoostRemainingSec > 0) break;
      }
      expect(sim.getState().speedBoostRemainingSec).toBeGreaterThan(0);

      intent.brake = true;
      intent.brakeAmount = 0.6;
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      expect(sim.getState().speedBoostRemainingSec).toBe(0);
      expect(sim.getState().speedBoostIntensity).toBe(0);

      // Wipeout suppression clears boost immediately
      sim.reset(1337, 'skier_badger', { gameMode: 'campaign', campaignLevel: 1 });
      expect(sim.seekFeatureForQA('speed-patch', -2, { stationary: false, initialSpeedMps: 15 })).toBe(true);
      intent.brake = false;
      intent.brakeAmount = 0;
      for (let t = 0; t < 25; t++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
        if (sim.getState().speedBoostRemainingSec > 0) break;
      }
      expect(sim.getState().speedBoostRemainingSec).toBeGreaterThan(0);
      sim.triggerWipeoutForQA();
      expect(sim.getState().speedBoostRemainingSec).toBe(0);
      expect(sim.getState().speedBoostIntensity).toBe(0);

      // Rock surface suppresses boost immediately
      sim.reset(1337, 'skier_badger', { gameMode: 'campaign', campaignLevel: 1 });
      expect(sim.seekFeatureForQA('speed-patch', -2, { stationary: false, initialSpeedMps: 15 })).toBe(true);
      for (let t = 0; t < 25; t++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
        if (sim.getState().speedBoostRemainingSec > 0) break;
      }
      expect(sim.getState().speedBoostRemainingSec).toBeGreaterThan(0);
      const mutableSurf = sim.getState().surfaceSample as { surfaceType: string };
      mutableSurf.surfaceType = 'rock';
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      expect(sim.getState().speedBoostRemainingSec).toBe(0);
      expect(sim.getState().speedBoostIntensity).toBe(0);

      // Goal Stage suppresses boost immediately
      sim.reset(1337, 'skier_badger', { gameMode: 'campaign', campaignLevel: 1 });
      expect(sim.seekFeatureForQA('speed-patch', -2, { stationary: false, initialSpeedMps: 15 })).toBe(true);
      for (let t = 0; t < 25; t++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
        if (sim.getState().speedBoostRemainingSec > 0) break;
      }
      expect(sim.getState().speedBoostRemainingSec).toBeGreaterThan(0);
      expect(sim.jumpToGoalStageForQA()).toBe(true);
      expect(sim.getState().speedBoostRemainingSec).toBe(0);
      expect(sim.getState().speedBoostIntensity).toBe(0);
    } finally {
      unsub();
      sim.dispose();
    }
  });

  it('maintains 128 m WORLD_REBASED invariance and 0 B Jolt WASM memory delta across speed-patch cycles', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    expect(runtime).not.toBeNull();
    const sim = new SkiSimulation({
      seed: 1337,
      skierId: 'skier_fox',
      gameMode: 'endless',
      startStageId: 'powder-bowl',
      physicsRuntime: runtime,
    });
    const intent = createMutablePlayerIntent();

    try {
      // Verify 128 m WORLD_REBASED shifts speed patch pool identically
      expect(sim.seekFeatureForQA('speed-patch', -10, { stationary: false, initialSpeedMps: 18 })).toBe(true);
      const initialRebaseCount = sim.getState().rebase.rebaseCount;
      let rebasedSeen = false;
      for (let t = 0; t < 600; t++) {
        const st = sim.getState();
        const seg = st.trailWindow.curr;
        const lookS = clamp(st.surfaceSample.s + 12, 0, seg.length);
        const latErr = seg.sampleSafeX(lookS) - st.surfaceSample.x;
        const trailYaw = Math.atan2(-st.surfaceSample.tangentX, -st.surfaceSample.tangentZ);
        let err = trailYaw - clamp(latErr * 0.06, -0.45, 0.45) - st.currSkier.headingRad;
        while (err > Math.PI) err -= Math.PI * 2;
        while (err < -Math.PI) err += Math.PI * 2;
        intent.steer = clamp(-err * 2.0, -1, 1);

        const prevCount = st.entities.speedPatches.count;
        const prevPos0X = prevCount > 0 ? st.entities.speedPatches.posX[0]! : 0;
        const prevCenter0X = prevCount > 0 ? st.entities.speedPatches.centerX[0]! : 0;
        const prevVer = st.entities.speedPatches.version;

        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);

        const post = sim.getState();
        if (post.rebase.rebaseCount > initialRebaseCount) {
          rebasedSeen = true;
          if (prevCount > 0 && post.entities.speedPatches.count === prevCount) {
            expect(post.entities.speedPatches.version).toBeGreaterThan(prevVer);
            expect(post.entities.speedPatches.posX[0]).toBeCloseTo(
              prevPos0X - post.rebase.lastDeltaX,
              3,
            );
            expect(post.entities.speedPatches.centerX[0]).toBeCloseTo(
              prevCenter0X - post.rebase.lastDeltaX,
              3,
            );
          }
          break;
        }
      }
      expect(rebasedSeen).toBe(true);

      // Verify 0 B Jolt WASM leak across speed-patch resets + seeks
      const runCycle = (seed: number): void => {
        sim.reset(seed, 'skier_badger', { gameMode: 'campaign', campaignLevel: 1 });
        expect(sim.seekFeatureForQA('speed-patch', -16, { stationary: false })).toBe(true);
        for (let t = 0; t < 30; t++) {
          intent.steer = 0;
          sim.savePreviousPoses();
          sim.step(FIXED_DT, intent);
        }
        sim.reset(seed + 1, 'skier_fox', {
          gameMode: 'endless',
          startStageId: 'granite-gorge',
          forkMode: 'lock',
          terrainExperiment: { kind: 'halfpipe' },
        });
        expect(sim.seekFeatureForQA('speed-patch', -14, { stationary: false })).toBe(true);
        for (let t = 0; t < 30; t++) {
          sim.savePreviousPoses();
          sim.step(FIXED_DT, intent);
        }
        sim.reset(seed + 2, 'skier_fox', {
          gameMode: 'endless',
          startStageId: 'sunny-blue',
          forkMode: 'lock',
          terrainExperiment: { kind: 'sideSpur', spurTheme: 'treeHalfpipe', sideSign: 1 },
        });
        expect(sim.seekFeatureForQA('speed-patch', -14, { stationary: false })).toBe(true);
        for (let t = 0; t < 30; t++) {
          sim.savePreviousPoses();
          sim.step(FIXED_DT, intent);
        }
        // Reset to identical canonical state so active bubble body count matches between measurements
        sim.reset(5000, 'skier_fox', {
          gameMode: 'endless',
          startStageId: 'sunny-blue',
        });
      };

      runCycle(2000);
      runCycle(2010);
      runCycle(2020);
      runCycle(2030);
      runCycle(2040);
      runCycle(2050);
      const freeBefore = runtime.getFreeMemory();
      runCycle(2020);
      runCycle(2030);
      runCycle(2040);
      runCycle(2050);
      const freeAfter = runtime.getFreeMemory();
      expect(freeBefore - freeAfter).toBe(0);
    } finally {
      sim.dispose();
    }
    expect(runtime.getActiveWorldSlotCount()).toBe(0);
  });

  it('adds smooth CameraRig FOV boost proportional to speedBoostIntensity without perturbing baseline', () => {
    const baseRig = new CameraRig();
    const boostRig = new CameraRig();
    const skier = createStubSkierPose({ speed: 18, grounded: true, posY: 0 });
    const surface = createSurfaceSample();
    surface.groundY = 0;
    surface.normalY = 1;
    surface.valid = true;
    const query: SurfaceQueryView = {
      evaluateHeight: () => 0,
      sampleSurface: (_x, _z, _segId, _s, out) => {
        out.groundY = 0;
        out.normalX = 0;
        out.normalY = 1;
        out.normalZ = 0;
        out.pisteWeight = 1;
        out.valid = true;
        return out;
      },
    };

    baseRig.reset(skier, surface, query);
    boostRig.reset(skier, surface, query);

    for (let i = 0; i < 120; i++) {
      baseRig.update(FIXED_DT, skier, surface, query, undefined, 0, undefined, undefined, undefined, 0, undefined, 0);
      boostRig.update(FIXED_DT, skier, surface, query, undefined, 0, undefined, undefined, undefined, 0, undefined, 1);
    }

    expect(boostRig.currCamera.speedFovBoostDeg - baseRig.currCamera.speedFovBoostDeg).toBeCloseTo(
      3.8,
      1,
    );
  });
});
