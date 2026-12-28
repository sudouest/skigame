import { describe, expect, it } from 'vitest';
import { BRIDGE_PORTAL_CLEARANCE_SPECS } from '../../content/cameraClearance';
import { getSkierDef } from '../../content/characters';
import {
  SNOW_BRIDGE_ARCH_CAMBER_M,
  SNOW_BRIDGE_ARCH_DEF_ID,
  SNOW_BRIDGE_ARCH_DROP_M,
  SNOW_BRIDGE_DEF_ID,
  SNOW_BRIDGE_LENGTH_M,
  SNOW_BRIDGE_SUSPENSION_CAMBER_M,
  SNOW_BRIDGE_SUSPENSION_DEF_ID,
  SNOW_BRIDGE_WIDTH_M,
} from '../../content/hazards';
import { FIXED_DT } from '../../core/fixedLoop';
import { degToRad, wrapAngle } from '../../core/math';
import { createStubTerrainField } from '../../test/simTestFixtures';
import { AirliftController } from '../airliftController';
import { CameraRig, computeMinFrontFaceY } from '../cameraRig';
import {
  createDeckSurfaceOut,
  createMutablePlayerIntent,
  createSurfaceSample,
  createYawPitchLocalOut,
  DECK_MIN_GUARDRAIL_HEIGHT_M,
  DECK_SURFACE_PACKED,
  evaluateDeckSurfaceAt,
  hasBridgePortals,
  projectPointIntoYawPitchFrame,
  SNOW_BRIDGE_APRON_LENGTH_M,
  SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
  type PoolPruneKind,
  type SurfaceQueryView,
  type TerrainFieldView,
} from '../contracts';
import { EntityPools } from '../entityPools';
import { JoltContactSolver } from '../physics/joltContactSolver';
import { resolveDefaultPhysicsRuntime } from '../physics/joltRuntime';
import {
  createMutableSkierPose,
  createPhysicsStepOutcome,
  SkiPhysics,
} from '../skiPhysics';
import { SkiSimulation } from '../skiSimulation';

function getRuntime() {
  const rt = resolveDefaultPhysicsRuntime();
  if (!rt) throw new Error('Jolt test runtime not initialized');
  return rt;
}

function makeAnalyticHarness(
  heightAt: (wx: number, wz: number) => number,
  options?: {
    onPisteAt?: (wx: number, wz: number) => boolean;
    inChasmAt?: (wx: number, wz: number) => boolean;
    chasmDepthAt?: (wx: number, wz: number) => number;
  },
): {
  terrain: TerrainFieldView;
  surfaceQuery: SurfaceQueryView;
} {
  const eps = 0.25;
  const evalNormal = (wx: number, wz: number): [number, number, number] => {
    const dhdx = (heightAt(wx + eps, wz) - heightAt(wx - eps, wz)) / (2 * eps);
    const dhdz = (heightAt(wx, wz + eps) - heightAt(wx, wz - eps)) / (2 * eps);
    const inv = 1 / Math.hypot(dhdx, 1, dhdz);
    return [-dhdx * inv, inv, -dhdz * inv];
  };

  const terrain = createStubTerrainField({
    evaluateHeight: (wx, wz) => heightAt(wx, wz),
    evaluate: (wx, wz, out) => {
      const h = heightAt(wx, wz);
      const [nx, ny, nz] = evalNormal(wx, wz);
      const onPiste = options?.onPisteAt ? options.onPisteAt(wx, wz) : true;
      const inChasm = options?.inChasmAt ? options.inChasmAt(wx, wz) : false;
      const chasmDepth = options?.chasmDepthAt ? options.chasmDepthAt(wx, wz) : 0;
      out.heightY = h;
      out.macroY = h;
      out.normalX = nx;
      out.normalY = ny;
      out.normalZ = nz;
      out.surfaceType = 'packed';
      out.pisteWeight = onPiste ? 1 : 0;
      out.onPiste = onPiste;
      out.inChasmZone = inChasm;
      out.chasmWipeoutDepth = chasmDepth;
      out.chasmDepthBelowSpine = chasmDepth;
      return out;
    },
    sampleColumnGrid: (originAbsX, originAbsZ, cols, rows, stepM, blockOriginY, out) => {
      for (let r = 0; r < rows; r++) {
        const wz = originAbsZ + r * stepM;
        const rowOff = r * cols;
        for (let c = 0; c < cols; c++) {
          const wx = originAbsX + c * stepM;
          const idx = rowOff + c;
          const h = heightAt(wx, wz);
          const [nx, ny, nz] = evalNormal(wx, wz);
          out.heights[idx] = h - blockOriginY;
          out.macroY[idx] = h - blockOriginY;
          out.normals[idx * 3] = nx;
          out.normals[idx * 3 + 1] = ny;
          out.normals[idx * 3 + 2] = nz;
        }
      }
    },
  });

  const surfaceQuery: SurfaceQueryView = {
    evaluateHeight(wx, wz) {
      return heightAt(wx, wz);
    },
    sampleSurface(wx, wz, _hintSegId, _hintS, out) {
      const h = heightAt(wx, wz);
      const [nx, ny, nz] = evalNormal(wx, wz);
      const onPiste = options?.onPisteAt ? options.onPisteAt(wx, wz) : true;
      const inChasm = options?.inChasmAt ? options.inChasmAt(wx, wz) : false;
      const chasmDepth = options?.chasmDepthAt ? options.chasmDepthAt(wx, wz) : 0;
      const slopeTan = Math.hypot(nx, nz) / Math.max(0.1, ny);
      const tY = -Math.sin(Math.atan(slopeTan));
      const tZ = -Math.cos(Math.atan(slopeTan));
      out.valid = true;
      out.segmentId = 1;
      out.s = Math.max(0, -wz);
      out.x = wx;
      out.halfWidth = 14;
      out.groundY = h;
      out.macroY = h;
      out.normalX = nx;
      out.normalY = ny;
      out.normalZ = nz;
      out.tangentX = 0;
      out.tangentY = tY;
      out.tangentZ = tZ;
      out.fallLineX = 0;
      out.fallLineY = tY;
      out.fallLineZ = tZ;
      out.surfaceType = 'packed';
      out.pisteWeight = onPiste ? 1 : 0;
      out.onPiste = onPiste;
      out.inChasmZone = inChasm;
      out.chasmWipeoutDepth = chasmDepth;
      return out;
    },
  };

  return { terrain, surfaceQuery };
}

describe('RideableDeckPool (snowBridge)', () => {
  it('enforces exact 0 B Jolt WASM memory leak for KIND_DECK lifecycles and swap-remove pruning', () => {
    const runtime = getRuntime();
    expect(runtime.getActiveWorldSlotCount()).toBe(0);

    const runBatch = (): void => {
      const intent = createMutablePlayerIntent();
      const sim = new SkiSimulation({
        seed: 3100,
        startStageId: 'sunny-blue',
        gameMode: 'endless',
        forkMode: 'lock',
        progressiveDifficulty: false,
        physicsRuntime: runtime,
      });
      sim.reset(3100, 'skier_fox', {
        gameMode: 'endless',
        startStageId: 'sunny-blue',
        forkMode: 'lock',
        progressiveDifficulty: false,
        terrainExperiment: { kind: 'crevasse', crossing: 'bridge', bridgeStyle: 'arch', offsetX: -4.8 },
      });
      sim.seekFeatureForQA('terrain-feature');
      intent.pushOff = true;
      sim.step(FIXED_DT, intent);
      intent.pushOff = false;
      for (let t = 0; t < 45; t++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }
      sim.dispose();

      // Direct JoltContactSolver deck add, swap-remove prune, rebase, reset, dispose
      const solver = new JoltContactSolver(runtime);
      const { terrain } = makeAnalyticHarness(() => 0);
      const pools = new EntityPools();
      pools.decks.add(
        SNOW_BRIDGE_DEF_ID,
        1,
        0,
        0,
        -10,
        0,
        -0.12,
        SNOW_BRIDGE_WIDTH_M,
        SNOW_BRIDGE_LENGTH_M,
        SNOW_BRIDGE_ARCH_DROP_M,
        SNOW_BRIDGE_APRON_LENGTH_M,
        SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
        DECK_SURFACE_PACKED,
      );
      pools.decks.add(
        SNOW_BRIDGE_DEF_ID,
        2,
        0,
        -2,
        -25,
        0.1,
        -0.15,
        SNOW_BRIDGE_WIDTH_M,
        SNOW_BRIDGE_LENGTH_M,
        SNOW_BRIDGE_ARCH_DROP_M,
        SNOW_BRIDGE_APRON_LENGTH_M,
        SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
        DECK_SURFACE_PACKED,
      );

      solver.syncWorld(0, 0, -10, FIXED_DT, terrain, pools, true);
      const swapCb = (kind: PoolPruneKind, removedIdx: number, movedFromIdx: number) =>
        solver.onPoolSlotRemoved(kind, removedIdx, movedFromIdx);
      pools.pruneBySegment(1, swapCb);
      solver.finalizePoolsPruned(pools);
      expect(pools.decks.count).toBe(1);

      pools.shiftOrigin(0, 0, -128);
      solver.shiftOrigin(0, 0, -128);
      solver.syncWorld(0, 0, 118, FIXED_DT, terrain, pools, false);
      solver.reset();
      solver.dispose();
    };

    // Warm up internal Jolt high-water marks once
    runBatch();
    expect(runtime.getActiveWorldSlotCount()).toBe(0);

    const freeBefore = runtime.getFreeMemory();
    runBatch();
    const freeAfter = runtime.getFreeMemory();

    expect(runtime.getActiveWorldSlotCount()).toBe(0);
    expect(freeBefore - freeAfter).toBe(0);
  });

  it('guides 20 m/s skiers along >= 0.55 m bridge guardrail curbs without step-over, without wallHit, and with zero ramp boost', () => {
    const runtime = getRuntime();
    const solver = new JoltContactSolver(runtime);
    const physics = new SkiPhysics();
    const skierDef = getSkierDef('skier_fox')!;

    const deckPitchRad = -degToRad(14);
    const deckSlopeTan = Math.tan(-deckPitchRad);
    // Deep recessed gorge (-10 m) beneath bridge deck from z = -14..+14
    const { terrain, surfaceQuery } = makeAnalyticHarness((_x, z) => {
      const chordY = z * deckSlopeTan;
      return z > -15 && z < 15 ? chordY - 10.0 : chordY;
    });

    const pools = new EntityPools();
    pools.decks.add(
      SNOW_BRIDGE_DEF_ID,
      1,
      0,
      0,
      0,
      0,
      deckPitchRad,
      SNOW_BRIDGE_WIDTH_M,
      SNOW_BRIDGE_LENGTH_M,
      SNOW_BRIDGE_ARCH_DROP_M,
      SNOW_BRIDGE_APRON_LENGTH_M,
      DECK_MIN_GUARDRAIL_HEIGHT_M,
      DECK_SURFACE_PACKED,
    );

    const skier = createMutableSkierPose();
    const startZ = 10;
    const deckScratch = createDeckSurfaceOut();
    expect(evaluateDeckSurfaceAt(1.8, startZ, Number.NaN, pools.decks, deckScratch)).toBe(true);
    skier.posX = 1.8;
    skier.posY = deckScratch.heightY;
    skier.posZ = startZ;
    // Drive hard diagonally right into the +X curb at 20 m/s (activates 70 deg snow-wall slope!)
    skier.velX = 10.0;
    skier.velY = -17.32 * deckSlopeTan;
    skier.velZ = -17.32;
    skier.speed = Math.hypot(skier.velX, skier.velY, skier.velZ);
    skier.headingRad = Math.atan2(-skier.velX, -skier.velZ);
    skier.grounded = true;

    const surface = createSurfaceSample();
    const outcome = createPhysicsStepOutcome();
    const intent = createMutablePlayerIntent();
    intent.steer = 0.65; // Keep pressing against the right curb

    const ctx = {
      skierDef,
      surfaceQuery,
      terrain,
      pools,
      contactSolver: solver,
      forkBumper: null,
      surface,
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
      inGoalStage: false,
    };

    let maxAbsXOnDeck = 0;
    let deckNormalVerified = false;
    const expectedNy = Math.cos(deckPitchRad);
    const expectedNz = Math.sin(deckPitchRad);

    for (let tick = 0; tick < 55; tick++) {
      physics.stepSkiing(FIXED_DT, intent, skier, ctx, outcome);
      expect(outcome.wallImpactKind).toBe('none');
      expect(outcome.rampLaunched).toBe(false);

      if (Math.abs(skier.posZ) <= SNOW_BRIDGE_LENGTH_M * 0.5 - 1.5) {
        maxAbsXOnDeck = Math.max(maxAbsXOnDeck, Math.abs(skier.posX));
        expect(Math.abs(skier.posX)).toBeLessThan(SNOW_BRIDGE_WIDTH_M * 0.5);
        expect(evaluateDeckSurfaceAt(skier.posX, skier.posZ, skier.posY, pools.decks, deckScratch)).toBe(true);
        // Never stepped over curb or dropped into the -10m gorge
        expect(skier.posY).toBeGreaterThanOrEqual(deckScratch.heightY - 0.15);
        expect(skier.grounded).toBe(true);
        if (Math.abs(skier.normalY - expectedNy) < 0.03 && Math.abs(skier.normalZ - expectedNz) < 0.03) {
          deckNormalVerified = true;
        }
      }
    }

    // Skier actually pressed right up against the curb and was cleanly guided without stepping over
    expect(maxAbsXOnDeck).toBeGreaterThan(2.2);
    expect(maxAbsXOnDeck).toBeLessThan(SNOW_BRIDGE_WIDTH_M * 0.5);
    expect(deckNormalVerified).toBe(true);

    // Continue off the -Z exit apron -> zero ramp boost (velY must not spike upward)
    intent.steer = 0;
    for (let tick = 0; tick < 35; tick++) {
      physics.stepSkiing(FIXED_DT, intent, skier, ctx, outcome);
      expect(outcome.rampLaunched).toBe(false);
      expect(skier.velY).toBeLessThanOrEqual(0.5);
    }

    solver.dispose();
  });

  it('eliminates phantom gorge crestLiftM on snowBridge via deck-aware CameraRig probes', () => {
    // (a) Analytic constant-slope (-14 deg) terrain with -11.5 m gorge spanned by snowBridge deck -> crestLiftM ≈ 0
    {
      const slopeRad = -degToRad(14);
      const slopeTan = Math.tan(-slopeRad);
      const { surfaceQuery: gorgeQuery } = makeAnalyticHarness((_x, z) => {
        const chordY = z * slopeTan;
        return z > -14 && z < 14 ? chordY - 11.5 : chordY;
      });
      const deckPools = new EntityPools();
      deckPools.decks.add(
        SNOW_BRIDGE_DEF_ID,
        1,
        0,
        0,
        0,
        0,
        slopeRad,
        SNOW_BRIDGE_WIDTH_M,
        SNOW_BRIDGE_LENGTH_M,
        SNOW_BRIDGE_ARCH_DROP_M,
        SNOW_BRIDGE_APRON_LENGTH_M,
        SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
        DECK_SURFACE_PACKED,
      );
      const rigWithDecks = new CameraRig();
      const rigNoDecks = new CameraRig();
      const sk = createMutableSkierPose();
      const sSurf = createSurfaceSample();
      sk.posX = 0;
      sk.posZ = 34;
      sk.posY = sk.posZ * slopeTan;
      sk.velX = 0;
      sk.velZ = -18;
      sk.velY = -18 * slopeTan;
      sk.speed = Math.hypot(sk.velY, sk.velZ);
      sk.headingRad = 0;
      sk.grounded = true;
      gorgeQuery.sampleSurface(sk.posX, sk.posZ, 1, 0, sSurf);
      rigWithDecks.reset(sk, sSurf, gorgeQuery, 0, undefined, undefined, undefined, deckPools.decks);
      rigNoDecks.reset(sk, sSurf, gorgeQuery);

      let maxWithDecks = 0;
      let maxWithoutDecks = 0;
      for (let tick = 0; tick < 130; tick++) {
        sk.posZ += sk.velZ * FIXED_DT;
        sk.posY = sk.posZ * slopeTan;
        gorgeQuery.sampleSurface(sk.posX, sk.posZ, 1, 0, sSurf);
        rigWithDecks.update(
          FIXED_DT,
          sk,
          sSurf,
          gorgeQuery,
          undefined,
          0,
          undefined,
          undefined,
          undefined,
          0,
          deckPools.decks,
        );
        rigNoDecks.update(FIXED_DT, sk, sSurf, gorgeQuery);
        maxWithDecks = Math.max(maxWithDecks, rigWithDecks.getCrestLiftM());
        maxWithoutDecks = Math.max(maxWithoutDecks, rigNoDecks.getCrestLiftM());
      }
      expect(maxWithoutDecks).toBeGreaterThan(3.0);
      expect(maxWithDecks).toBeLessThan(0.05);
    }

    // (b) Live SkiSimulation snowBridge run: crestLiftM stays far below the phantom gorge spike (> 3.5 m)
    for (const bridgeStyle of ['arch', 'suspension'] as const) {
      const sim = new SkiSimulation({
        seed: 3072,
        startStageId: 'sunny-blue',
        gameMode: 'endless',
        forkMode: 'lock',
        progressiveDifficulty: false,
      });
      sim.reset(3072, 'skier_fox', {
        gameMode: 'endless',
        startStageId: 'sunny-blue',
        forkMode: 'lock',
        progressiveDifficulty: false,
        terrainExperiment: { kind: 'crevasse', crossing: 'bridge', bridgeStyle, offsetX: -4.8 },
      });
      expect(sim.seekFeatureForQA('terrain-feature'), bridgeStyle).toBe(true);

      const internal = sim as unknown as {
        cameraRig: CameraRig;
        surfaceSampler: SurfaceQueryView;
      };
      const rigNoDecksLive = new CameraRig();
      const initSt = sim.getState();
      rigNoDecksLive.reset(initSt.currSkier, initSt.surfaceSample, internal.surfaceSampler);

      const intent = createMutablePlayerIntent();
      intent.pushOff = true;
      sim.step(FIXED_DT, intent);
      intent.pushOff = false;

      let approachTicks = 0;
      let maxApproachCrestLift = 0;
      let maxNoDecksCrestLift = 0;
      for (let tick = 0; tick < 110; tick++) {
        sim.step(FIXED_DT, intent);
        const st = sim.getState();
        rigNoDecksLive.update(FIXED_DT, st.currSkier, st.surfaceSample, internal.surfaceSampler);
        // While approaching the gorge (s = 55..75), +25m probe lands directly on the bridge span (s = 80..100)
        if (st.surfaceSample.s >= 55 && st.surfaceSample.s <= 75) {
          approachTicks++;
          maxApproachCrestLift = Math.max(maxApproachCrestLift, Math.abs(internal.cameraRig.getCrestLiftM()));
          maxNoDecksCrestLift = Math.max(maxNoDecksCrestLift, Math.abs(rigNoDecksLive.getCrestLiftM()));
        }
      }
      expect(approachTicks, bridgeStyle).toBeGreaterThanOrEqual(20);
      // Without decks, the recessed -11.5m gorge causes a massive phantom crestLiftM spike (> 3.0m)
      expect(maxNoDecksCrestLift, bridgeStyle).toBeGreaterThan(3.0);
      // With deck-aware probes, phantom gorge crestLiftM is eliminated (only gentle background hill curvature remains)
      expect(maxApproachCrestLift, bridgeStyle).toBeLessThan(1.0);
      expect(maxNoDecksCrestLift - maxApproachCrestLift, bridgeStyle).toBeGreaterThan(2.5);
      sim.dispose();
    }
  });

  it('keeps wipeout tumbles grounded atop snowBridge and recovers bridge stumbles locally while rescuing deep gorge falls', () => {
    const runtime = getRuntime();
    const { terrain, surfaceQuery } = makeAnalyticHarness(
      (_x, z) => (z > -14 && z < 14 ? -11.0 : 0),
      {
        inChasmAt: (_x, z) => z > -14 && z < 14,
        chasmDepthAt: (_x, z) => (z > -14 && z < 14 ? 9.5 : 0),
      },
    );

    // 1. stepWipeout atop snowBridge stays supported on the deck (never drops into -11 m gorge)
    const solver = new JoltContactSolver(runtime);
    const physics = new SkiPhysics();
    const pools = new EntityPools();
    pools.decks.add(
      SNOW_BRIDGE_DEF_ID,
      1,
      0,
      0,
      0,
      0,
      0,
      SNOW_BRIDGE_WIDTH_M,
      SNOW_BRIDGE_LENGTH_M,
      SNOW_BRIDGE_ARCH_DROP_M,
      SNOW_BRIDGE_APRON_LENGTH_M,
      SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
      DECK_SURFACE_PACKED,
    );

    const skier = createMutableSkierPose();
    skier.posX = 0;
    skier.posY = 0;
    skier.posZ = 4;
    skier.velX = 0;
    skier.velY = 0;
    skier.velZ = -8;
    skier.grounded = true;
    const surf = createSurfaceSample();
    const ctx = {
      skierDef: getSkierDef('skier_fox')!,
      surfaceQuery,
      terrain,
      pools,
      contactSolver: solver,
      forkBumper: null,
      surface: surf,
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
      inGoalStage: false,
    };

    for (let t = 0; t < 30; t++) {
      physics.stepWipeout(FIXED_DT, skier, ctx);
      expect(skier.posY).toBeGreaterThanOrEqual(-0.2);
      expect(skier.groundY).toBeGreaterThanOrEqual(-0.2);
    }
    solver.dispose();

    // 2. AirliftController: on-deck stumble recovers locally at deckY; deep gorge fall triggers chasm rescue
    const sim = new SkiSimulation({
      seed: 3072,
      startStageId: 'sunny-blue',
      gameMode: 'endless',
      forkMode: 'lock',
      progressiveDifficulty: false,
    });
    sim.reset(3072, 'skier_fox', {
      gameMode: 'endless',
      startStageId: 'sunny-blue',
      forkMode: 'lock',
      progressiveDifficulty: false,
      terrainExperiment: { kind: 'crevasse', crossing: 'bridge', bridgeStyle: 'arch', offsetX: -4.8 },
    });
    const simInternal = sim as unknown as {
      airliftController: AirliftController;
      pools: EntityPools;
      state: {
        currSkier: ReturnType<typeof createMutableSkierPose>;
        prevSkier: ReturnType<typeof createMutableSkierPose>;
        surfaceSample: ReturnType<typeof createSurfaceSample>;
        skierState: 'skiing' | 'wipeout' | 'recovering' | 'airlift';
        wipeoutTimerSec: number;
        wipeoutDurationSec: number;
      };
      surfaceSampler: SurfaceQueryView;
      contactSolver: JoltContactSolver;
      physics: SkiPhysics;
    };

    expect(simInternal.pools.decks.count).toBeGreaterThanOrEqual(1);
    const bridgeX = simInternal.pools.decks.posX[0]!;
    const bridgeY = simInternal.pools.decks.posY[0]!;
    const bridgeZ = simInternal.pools.decks.posZ[0]!;
    const curr = simInternal.state.currSkier;
    curr.posX = bridgeX;
    curr.posY = bridgeY;
    curr.posZ = bridgeZ;
    curr.velX = 0;
    curr.velY = 0;
    curr.velZ = 0;
    simInternal.surfaceSampler.sampleSurface(curr.posX, curr.posZ, 0, 84, simInternal.state.surfaceSample);
    expect(simInternal.state.surfaceSample.inChasmZone).toBe(true);

    // Put skier in wipeout right atop the bridge deck with timer expiring -> must recover locally atop deck (NOT airlift!)
    simInternal.state.skierState = 'wipeout';
    simInternal.state.wipeoutDurationSec = 0.5;
    simInternal.state.wipeoutTimerSec = 0.01;
    simInternal.contactSolver.teleportCharacter(curr.posX, curr.posY, curr.posZ, 0, 0, 0);
    simInternal.physics.syncSolverPose(curr.posX, curr.posY, curr.posZ);

    const intent = createMutablePlayerIntent();
    for (let t = 0; t < 15; t++) {
      sim.step(FIXED_DT, intent);
    }
    const postRecoverState = sim.getState();
    const postRecoverDeck = createDeckSurfaceOut();
    expect(postRecoverState.skierState).toBe('skiing');
    expect(postRecoverState.airlift.phase).toBe('none');
    expect(
      evaluateDeckSurfaceAt(
        postRecoverState.currSkier.posX,
        postRecoverState.currSkier.posZ,
        postRecoverState.currSkier.posY,
        simInternal.pools.decks,
        postRecoverDeck,
      ),
    ).toBe(true);
    expect(Math.abs(postRecoverState.currSkier.posY - postRecoverDeck.heightY)).toBeLessThan(0.25);

    // Now drop skier 9 m BELOW the bridge deck into the gorge -> MUST trigger chasm airlift rescue!
    curr.posX = bridgeX;
    curr.posY = bridgeY - 9.5;
    curr.posZ = bridgeZ;
    curr.velX = 0;
    curr.velY = -10;
    curr.velZ = 0;
    simInternal.contactSolver.teleportCharacter(curr.posX, curr.posY, curr.posZ, 0, -10, 0);
    simInternal.physics.syncSolverPose(curr.posX, curr.posY, curr.posZ);
    let triggeredChasmRescue = false;
    for (let t = 0; t < 180; t++) {
      sim.step(FIXED_DT, intent);
      const st = sim.getState();
      if (st.skierState === 'airlift' || st.skierState === 'wipeout') {
        triggeredChasmRescue = true;
        break;
      }
    }
    expect(triggeredChasmRescue).toBe(true);
    sim.dispose();
  });

  it('keeps CameraRig smooth without sky-jumps or yaw flips across snowBridge (straight + steered)', () => {
    const runBridgeCrossing = (
      bridgeStyle: 'suspension' | 'arch',
      steerFn?: (s: number, headingRad: number) => number,
    ): {
      maxDeltaCamY: number;
      maxCamMinusSkierY: number;
      maxDeltaYaw: number;
      onDeckTicks: number;
      spanTicks: number;
      portalPassTicks: number;
    } => {
      const sim = new SkiSimulation({
        seed: 3072,
        startStageId: 'sunny-blue',
        gameMode: 'endless',
        forkMode: 'lock',
        progressiveDifficulty: false,
      });
      sim.reset(3072, 'skier_fox', {
        gameMode: 'endless',
        startStageId: 'sunny-blue',
        forkMode: 'lock',
        progressiveDifficulty: false,
        terrainExperiment: { kind: 'crevasse', crossing: 'bridge', bridgeStyle, offsetX: -4.8 },
      });
      expect(sim.seekFeatureForQA('terrain-feature')).toBe(true);

      const simInternal = sim as unknown as { pools: EntityPools };
      const deckScratch = createDeckSurfaceOut();
      const portalScratch = createYawPitchLocalOut();
      const intent = createMutablePlayerIntent();
      intent.pushOff = true;
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      intent.pushOff = false;

      const initCam = sim.getState().currCamera;
      let prevCamYaw = Math.atan2(
        -(initCam.lookAtX - initCam.posX),
        -(initCam.lookAtZ - initCam.posZ),
      );
      let maxDeltaCamY = 0;
      let maxCamMinusSkierY = Number.NEGATIVE_INFINITY;
      let maxDeltaYaw = 0;
      let onDeckTicks = 0;
      let spanTicks = 0;
      let portalPassTicks = 0;

      for (let tick = 0; tick < 300; tick++) {
        const pre = sim.getState();
        intent.steer = steerFn ? steerFn(pre.surfaceSample.s, pre.currSkier.headingRad) : 0;
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);

        const st = sim.getState();
        const s = st.surfaceSample.s;
        const camYaw = Math.atan2(
          -(st.currCamera.lookAtX - st.currCamera.posX),
          -(st.currCamera.lookAtZ - st.currCamera.posZ),
        );
        const deltaYaw = Math.abs(wrapAngle(camYaw - prevCamYaw));
        prevCamYaw = camYaw;

        if (s >= 50 && s <= 125) {
          spanTicks++;
          const deltaCamY = Math.abs(st.currCamera.posY - st.prevCamera.posY);
          const camMinusSkierY = st.currCamera.posY - st.currSkier.posY;
          if (deltaCamY > maxDeltaCamY) maxDeltaCamY = deltaCamY;
          if (camMinusSkierY > maxCamMinusSkierY) maxCamMinusSkierY = camMinusSkierY;
          if (deltaYaw > maxDeltaYaw) maxDeltaYaw = deltaYaw;
          if (
            evaluateDeckSurfaceAt(
              st.currSkier.posX,
              st.currSkier.posZ,
              st.currSkier.posY,
              simInternal.pools.decks,
              deckScratch,
              1.8,
            )
          ) {
            onDeckTicks++;
          }
          const decks = simInternal.pools.decks;
          const lintelYLocal = BRIDGE_PORTAL_CLEARANCE_SPECS.lintelUndersideY;
          for (let d = 0; d < decks.count; d++) {
            if (!hasBridgePortals(decks.defIds[d]!)) continue;
            if (
              !projectPointIntoYawPitchFrame(
                st.currCamera.posX,
                st.currCamera.posZ,
                decks.posX[d]!,
                decks.posY[d]!,
                decks.posZ[d]!,
                decks.yawRad[d]!,
                decks.pitchRad[d]!,
                portalScratch,
              )
            ) {
              continue;
            }
            const hw = decks.width[d]! * 0.5;
            const hl = decks.length[d]! * 0.5;
            const portalZ = Math.max(0, hl - BRIDGE_PORTAL_CLEARANCE_SPECS.portalZOffsetFromEndM);
            if (Math.abs(portalScratch.localX) > hw + 1.25) continue;
            for (const pz of [portalZ, -portalZ]) {
              const lintelZHoriz = pz * portalScratch.cosP + lintelYLocal * portalScratch.sinP;
              if (Math.abs(lintelZHoriz - portalScratch.zHoriz) <= 1.8) {
                const lintelWorldY =
                  decks.posY[d]! + lintelYLocal * portalScratch.cosP - pz * portalScratch.sinP;
                portalPassTicks++;
                expect(
                  st.currCamera.posY,
                  `${bridgeStyle} tick=${tick} pz=${pz}`,
                ).toBeLessThanOrEqual(lintelWorldY - 0.85);
              }
            }
          }
        }
        if (s > 128) break;
      }

      sim.dispose();
      return {
        maxDeltaCamY,
        maxCamMinusSkierY,
        maxDeltaYaw,
        onDeckTicks,
        spanTicks,
        portalPassTicks,
      };
    };

    // Straight crossing across BOTH bridge styles (suspension & arch) + near/far gorge walls
    for (const style of ['suspension', 'arch'] as const) {
      const straight = runBridgeCrossing(style);
      expect(straight.spanTicks, style).toBeGreaterThan(100);
      expect(straight.onDeckTicks, style).toBeGreaterThan(50);
      expect(straight.portalPassTicks, style).toBeGreaterThanOrEqual(4);
      expect(straight.maxDeltaCamY, style).toBeLessThan(0.75);
      expect(straight.maxCamMinusSkierY, style).toBeLessThan(13.0);
      expect(straight.maxDeltaYaw, style).toBeLessThan(0.08);
    }

    // Slightly steered (~10 deg) approach & crossing over the narrow 6.2 m bridge
    const steered = runBridgeCrossing('arch', (s, headingRad) => {
      const targetHeading = s < 86 ? degToRad(10) : -degToRad(10);
      return Math.max(-0.5, Math.min(0.5, (headingRad - targetHeading) * 2.5));
    });
    expect(steered.spanTicks).toBeGreaterThan(100);
    expect(steered.onDeckTicks).toBeGreaterThan(50);
    expect(steered.maxDeltaCamY).toBeLessThan(0.75);
    expect(steered.maxCamMinusSkierY).toBeLessThan(13.0);
    expect(steered.maxDeltaYaw).toBeLessThan(0.08);

    // Curved camber height & normal parity in evaluateDeckSurfaceAt for both designs
    const curvePools = new EntityPools();
    const curveOut = createDeckSurfaceOut();
    curvePools.decks.add(
      SNOW_BRIDGE_SUSPENSION_DEF_ID,
      1,
      0,
      0,
      0,
      0,
      0,
      SNOW_BRIDGE_WIDTH_M,
      SNOW_BRIDGE_LENGTH_M,
      SNOW_BRIDGE_ARCH_DROP_M,
      SNOW_BRIDGE_APRON_LENGTH_M,
      SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
      DECK_SURFACE_PACKED,
    );
    expect(evaluateDeckSurfaceAt(0, 0, Number.NaN, curvePools.decks, curveOut)).toBe(true);
    expect(curveOut.heightY).toBeCloseTo(SNOW_BRIDGE_SUSPENSION_CAMBER_M, 4);
    expect(curveOut.normalZ).toBeCloseTo(0, 4);
    expect(evaluateDeckSurfaceAt(0, SNOW_BRIDGE_LENGTH_M * 0.5, Number.NaN, curvePools.decks, curveOut)).toBe(true);
    expect(curveOut.heightY).toBeCloseTo(0, 4);
    expect(curveOut.normalZ).toBeLessThan(-0.1);

    curvePools.clear();
    curvePools.decks.add(
      SNOW_BRIDGE_ARCH_DEF_ID,
      1,
      0,
      0,
      0,
      0,
      0,
      SNOW_BRIDGE_WIDTH_M,
      SNOW_BRIDGE_LENGTH_M,
      SNOW_BRIDGE_ARCH_DROP_M,
      SNOW_BRIDGE_APRON_LENGTH_M,
      SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
      DECK_SURFACE_PACKED,
    );
    expect(evaluateDeckSurfaceAt(0, 0, Number.NaN, curvePools.decks, curveOut)).toBe(true);
    expect(curveOut.heightY).toBeCloseTo(SNOW_BRIDGE_ARCH_CAMBER_M, 4);
    expect(curveOut.normalZ).toBeCloseTo(0, 4);
    expect(evaluateDeckSurfaceAt(0, SNOW_BRIDGE_LENGTH_M * 0.5, Number.NaN, curvePools.decks, curveOut)).toBe(true);
    expect(curveOut.heightY).toBeCloseTo(0, 4);
    expect(curveOut.normalZ).toBeGreaterThan(0.1);

    // Analytic far-wall 180 deg reversed tangent + pisteWeight=0 check (on deck & airborne over chasm)
    const slopeRad = -degToRad(14);
    const { surfaceQuery: farWallQuery } = makeAnalyticHarness(
      (_x, z) => (z > -14 && z < 14 ? -11.5 : z * Math.tan(-slopeRad)),
      {
        onPisteAt: (_x, z) => z <= -14 || z >= 14,
        inChasmAt: (_x, z) => z > -14 && z < 14,
      },
    );
    const decks = new EntityPools().decks;
    decks.add(
      SNOW_BRIDGE_DEF_ID,
      1,
      0,
      0,
      0,
      0,
      slopeRad,
      SNOW_BRIDGE_WIDTH_M,
      SNOW_BRIDGE_LENGTH_M,
      SNOW_BRIDGE_ARCH_DROP_M,
      SNOW_BRIDGE_APRON_LENGTH_M,
      SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
      DECK_SURFACE_PACKED,
    );

    const farWallSurf = createSurfaceSample();
    farWallSurf.valid = true;
    farWallSurf.groundY = -11.5;
    farWallSurf.normalX = 0;
    farWallSurf.normalY = 0.28;
    farWallSurf.normalZ = 0.96; // 74 deg far gorge wall facing +Z
    farWallSurf.tangentX = 0;
    farWallSurf.tangentY = -0.95;
    farWallSurf.tangentZ = 0.30; // 180 deg reversed downhill tangent into the gorge
    farWallSurf.pisteWeight = 0;
    farWallSurf.onPiste = false;
    farWallSurf.inChasmZone = true;

    const sk = createMutableSkierPose();
    sk.posX = 0;
    sk.posY = 0;
    sk.posZ = 0;
    sk.velZ = -18;
    sk.speed = 18;
    sk.headingRad = 0;
    sk.grounded = true;

    const deckRig = new CameraRig();
    deckRig.reset(sk, farWallSurf, farWallQuery, 0, undefined, undefined, undefined, decks);
    expect(deckRig.currCamera.posY - sk.posY).toBeLessThan(12.0);
    for (let t = 0; t < 20; t++) {
      deckRig.capturePrevious();
      deckRig.update(FIXED_DT, sk, farWallSurf, farWallQuery, undefined, 0, undefined, undefined, undefined, 0, decks);
      const yaw = Math.atan2(
        -(deckRig.currCamera.lookAtX - deckRig.currCamera.posX),
        -(deckRig.currCamera.lookAtZ - deckRig.currCamera.posZ),
      );
      expect(Math.abs(wrapAngle(yaw))).toBeLessThan(0.08);
      expect(deckRig.currCamera.posY - sk.posY).toBeLessThan(12.0);
    }

    // Airborne over the same reversed-tangent gorge wall (no deck)
    sk.grounded = false;
    sk.posY = 2.5;
    const airRig = new CameraRig();
    airRig.reset(sk, farWallSurf, farWallQuery);
    expect(airRig.currCamera.posY - sk.posY).toBeLessThan(12.0);
    for (let t = 0; t < 20; t++) {
      airRig.capturePrevious();
      airRig.update(FIXED_DT, sk, farWallSurf, farWallQuery);
      const yaw = Math.atan2(
        -(airRig.currCamera.lookAtX - airRig.currCamera.posX),
        -(airRig.currCamera.lookAtZ - airRig.currCamera.posZ),
      );
      expect(Math.abs(wrapAngle(yaw))).toBeLessThan(0.08);
      expect(airRig.currCamera.posY - sk.posY).toBeLessThan(12.0);
    }
  });

  it('keeps CameraRig smooth when launching off the alternate snowBridge steep kicker over the gorge', () => {
    const sim = new SkiSimulation({
      seed: 3072,
      startStageId: 'sunny-blue',
      gameMode: 'endless',
      forkMode: 'lock',
      progressiveDifficulty: false,
    });
    sim.reset(3072, 'skier_fox', {
      gameMode: 'endless',
      startStageId: 'sunny-blue',
      forkMode: 'lock',
      progressiveDifficulty: false,
      terrainExperiment: { kind: 'crevasse', crossing: 'jump', offsetX: 4.2 },
    });
    expect(sim.seekFeatureForQA('terrain-feature')).toBe(true);

    const intent = createMutablePlayerIntent();
    intent.pushOff = true;
    sim.savePreviousPoses();
    sim.step(FIXED_DT, intent);
    intent.pushOff = false;

    let maxDeltaCamY = 0;
    let maxCamMinusSkierY = Number.NEGATIVE_INFINITY;
    let airborneChasmTicks = 0;
    let spanTicks = 0;

    for (let tick = 0; tick < 350; tick++) {
      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
      const st = sim.getState();
      const s = st.surfaceSample.s;
      if (s >= 60 && s <= 115) {
        spanTicks++;
        const deltaCamY = Math.abs(st.currCamera.posY - st.prevCamera.posY);
        const camMinusSkierY = st.currCamera.posY - st.currSkier.posY;
        if (deltaCamY > maxDeltaCamY) maxDeltaCamY = deltaCamY;
        if (camMinusSkierY > maxCamMinusSkierY) maxCamMinusSkierY = camMinusSkierY;
        if (!st.currSkier.grounded && st.surfaceSample.inChasmZone) {
          airborneChasmTicks++;
        }
      }
      if (s > 118) break;
    }

    expect(spanTicks).toBeGreaterThan(80);
    expect(airborneChasmTicks).toBeGreaterThan(30);
    expect(maxDeltaCamY).toBeLessThan(0.85);
    expect(maxCamMinusSkierY).toBeLessThan(14.0);
    sim.dispose();
  });

  it('caps computeMinFrontFaceY on steep cliffs and supports optional deck normal overrides', () => {
    // 1. Backwards-compatible 4-arg call unchanged on normal ski slopes (ny >= 0.48)
    const normalSurf = createSurfaceSample();
    normalSurf.valid = true;
    const slopeRad = degToRad(28);
    normalSurf.normalX = 0;
    normalSurf.normalY = Math.cos(slopeRad);
    normalSurf.normalZ = -Math.sin(slopeRad);

    const skierY = 100;
    const camDx = 0;
    const camDz = 11;
    const k = 0.14;
    const b = -(camDx * normalSurf.normalX + camDz * normalSurf.normalZ);
    const hSq = camDx * camDx + camDz * camDz;
    const a = normalSurf.normalY * normalSurf.normalY - k * k;
    const expectedExact =
      (b * normalSurf.normalY + k * Math.sqrt(b * b + a * hSq)) / a;
    const expectedSafe = Math.max(-6.0, Math.min(26.0, b / normalSurf.normalY)) + 2.2;
    const expectedNormalY = skierY + Math.max(expectedExact, expectedSafe);

    expect(computeMinFrontFaceY(skierY, camDx, camDz, normalSurf)).toBeCloseTo(
      expectedNormalY,
      10,
    );

    // 2. Steep cliff normals (ny = 0.20..0.30) never blow up via 1/(ny^2 - k^2); capped at skierY + 28.2
    const cliffSurf = createSurfaceSample();
    cliffSurf.valid = true;
    for (const ny of [0.20, 0.24, 0.28, 0.30]) {
      cliffSurf.normalX = 0;
      cliffSurf.normalY = ny;
      cliffSurf.normalZ = -Math.sqrt(1 - ny * ny);
      const minY = computeMinFrontFaceY(skierY, camDx, camDz, cliffSurf);
      expect(Number.isFinite(minY)).toBe(true);
      expect(minY).toBeLessThanOrEqual(skierY + 28.2 + 1e-9);
      expect(minY).toBeCloseTo(skierY + 28.2, 6);
    }

    // 3. Optional trailing deck normal override uses smooth deck normal instead of steep underlying cliff
    const deckPitch = -degToRad(14);
    const deckNx = 0;
    const deckNy = Math.cos(deckPitch);
    const deckNz = Math.sin(deckPitch);
    const deckOverriddenY = computeMinFrontFaceY(
      skierY,
      camDx,
      camDz,
      cliffSurf,
      deckNx,
      deckNy,
      deckNz,
    );
    const deckSurf = createSurfaceSample();
    deckSurf.valid = true;
    deckSurf.normalX = deckNx;
    deckSurf.normalY = deckNy;
    deckSurf.normalZ = deckNz;
    const pureDeckY = computeMinFrontFaceY(skierY, camDx, camDz, deckSurf);
    expect(deckOverriddenY).toBeCloseTo(pureDeckY, 10);
    expect(deckOverriddenY).toBeLessThan(skierY + 8.0);
  });

  it('keeps CameraRig bridge portal clearance anchored to unscaled lintelUndersideY regardless of archDrop', () => {
    const runWithArchDrop = (archDrop: number): number => {
      const decks = new EntityPools().decks;
      const deckLen = 32;
      const portalZ = deckLen * 0.5 - BRIDGE_PORTAL_CLEARANCE_SPECS.portalZOffsetFromEndM;
      decks.add(
        SNOW_BRIDGE_ARCH_DEF_ID,
        1,
        0,
        0,
        -portalZ,
        0,
        0,
        SNOW_BRIDGE_WIDTH_M,
        deckLen,
        archDrop,
        SNOW_BRIDGE_APRON_LENGTH_M,
        SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
        DECK_SURFACE_PACKED,
      );

      const rig = new CameraRig();
      const skier = createMutableSkierPose();
      // Place skier just past the entry portal (z = -9.5) so the trailing camera sits directly under z = 0
      skier.posX = 0;
      skier.posY = 0;
      skier.posZ = -9.5;
      skier.groundY = 0;
      skier.headingRad = 0;
      skier.speed = 12;
      skier.grounded = true;

      const surf = createSurfaceSample();
      surf.valid = true;
      surf.onPiste = true;
      surf.pisteWeight = 1;
      surf.groundY = 0;
      surf.macroY = 0;
      surf.normalX = 0;
      surf.normalY = 1;
      surf.normalZ = 0;
      surf.tangentX = 0;
      surf.tangentY = 0;
      surf.tangentZ = -1;

      const { surfaceQuery: flatQuery } = makeAnalyticHarness(() => 0);
      rig.reset(skier, surf, flatQuery, 0, undefined, undefined, undefined, decks);
      for (let t = 0; t < 120; t++) {
        rig.capturePrevious();
        rig.update(
          FIXED_DT,
          skier,
          surf,
          flatQuery,
          undefined,
          0,
          undefined,
          undefined,
          undefined,
          0,
          decks,
        );
      }
      return rig.currCamera.posY;
    };

    const lowCamY = runWithArchDrop(3.6);
    const stdCamY = runWithArchDrop(SNOW_BRIDGE_ARCH_DROP_M);
    const deepCamY = runWithArchDrop(7.5);

    // Matches InstancePools scale.y = 1 lock: portal clearance stays 1:1 with Jolt & BRIDGE_PORTAL_CLEARANCE_SPECS.
    expect(lowCamY).toBeLessThanOrEqual(BRIDGE_PORTAL_CLEARANCE_SPECS.cameraClearY + 0.05);
    expect(stdCamY).toBeCloseTo(lowCamY, 4);
    expect(deepCamY).toBeCloseTo(stdCamY, 4);
  });
});
