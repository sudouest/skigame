import { describe, expect, it } from 'vitest';
import { getSkierDef } from '../../content/characters';
import { SKI_FEEL_TUNING } from '../../content/gameplayTuning';
import {
  SNOW_BRIDGE_ARCH_DROP_M,
  SNOW_BRIDGE_DEF_ID,
  SNOW_BRIDGE_LENGTH_M,
  SNOW_BRIDGE_WIDTH_M,
} from '../../content/hazards';
import { FIXED_DT } from '../../core/fixedLoop';
import { degToRad } from '../../core/math';
import { createStubTerrainField } from '../../test/simTestFixtures';
import { AirliftController } from '../airliftController';
import { CameraRig } from '../cameraRig';
import {
  createDeckSurfaceOut,
  createMutablePlayerIntent,
  createOverhangObbSampleOut,
  createSurfaceSample,
  DECK_MIN_GUARDRAIL_HEIGHT_M,
  DECK_SURFACE_PACKED,
  evaluateDeckSurfaceAt,
  findOverhangContainingPoint,
  GLACIAL_ICE_ARCH_DEF_ID,
  GLACIAL_ICE_ARCH_DIMS,
  OVERHANG_OPEN_SIDE_BOTH,
  OVERHANG_OPEN_SIDE_NONE,
  OVERHANG_OPEN_SIDE_POS_X,
  SNOW_BRIDGE_APRON_LENGTH_M,
  SNOW_BRIDGE_GUARDRAIL_HEIGHT_M,
  TIMBER_SNOW_SHED_DEF_ID,
  TIMBER_SNOW_SHED_DIMS,
  type PoolPruneKind,
  type SurfaceQueryView,
  type TerrainFieldView,
} from '../contracts';
import { EntityPools } from '../entityPools';
import { JoltContactSolver } from '../physics/joltContactSolver';
import { resolveDefaultPhysicsRuntime } from '../physics/joltRuntime';
import { createWorldMoveRequest, createWorldMoveResult } from '../physics/worldContactSolver';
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

describe('Phase C: RideableDeckPool & OverhangZone (snow-sheds & ice arches)', () => {
  it('enforces exact 0 B Jolt WASM memory leak for KIND_DECK + KIND_OVERHANG lifecycles and swap-remove pruning', () => {
    const runtime = getRuntime();
    expect(runtime.getActiveWorldSlotCount()).toBe(0);

    const runBatch = (): void => {
      const intent = createMutablePlayerIntent();
      for (const experiment of [
        { kind: 'snowBridge' as const, offsetX: -4.8, withJumpOption: true },
        { kind: 'snowShed' as const },
        { kind: 'iceArch' as const },
      ]) {
        const sim = new SkiSimulation({
          seed: 3100,
          startStageId: experiment.kind === 'iceArch' ? 'icy-black' : 'sunny-blue',
          gameMode: 'endless',
          forkMode: 'lock',
          progressiveDifficulty: false,
          physicsRuntime: runtime,
        });
        sim.reset(3100, 'skier_fox', {
          gameMode: 'endless',
          startStageId: experiment.kind === 'iceArch' ? 'icy-black' : 'sunny-blue',
          forkMode: 'lock',
          progressiveDifficulty: false,
          terrainExperiment: experiment,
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
      }

      // Direct JoltContactSolver deck + overhang add, swap-remove prune, rebase, reset, dispose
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
      pools.overhangs.add(
        TIMBER_SNOW_SHED_DEF_ID,
        1,
        0,
        0,
        -12,
        0,
        -0.18,
        TIMBER_SNOW_SHED_DIMS.halfWidth,
        TIMBER_SNOW_SHED_DIMS.halfLength,
        TIMBER_SNOW_SHED_DIMS.clearanceHeight,
        TIMBER_SNOW_SHED_DIMS.roofThickness,
        TIMBER_SNOW_SHED_DIMS.pillarThickness,
        OVERHANG_OPEN_SIDE_POS_X,
      );
      pools.overhangs.add(
        GLACIAL_ICE_ARCH_DEF_ID,
        2,
        0,
        -4,
        -28,
        0,
        -0.2,
        GLACIAL_ICE_ARCH_DIMS.halfWidth,
        GLACIAL_ICE_ARCH_DIMS.halfLength,
        GLACIAL_ICE_ARCH_DIMS.clearanceHeight,
        GLACIAL_ICE_ARCH_DIMS.roofThickness,
        GLACIAL_ICE_ARCH_DIMS.pillarThickness,
        OVERHANG_OPEN_SIDE_BOTH,
      );

      solver.syncWorld(0, 0, -10, FIXED_DT, terrain, pools, null, true);
      const swapCb = (kind: PoolPruneKind, removedIdx: number, movedFromIdx: number) =>
        solver.onPoolSlotRemoved(kind, removedIdx, movedFromIdx);
      pools.pruneBySegment(1, swapCb);
      solver.finalizePoolsPruned(pools);
      expect(pools.decks.count).toBe(1);
      expect(pools.overhangs.count).toBe(1);

      pools.shiftOrigin(0, 0, -128);
      solver.shiftOrigin(0, 0, -128);
      solver.syncWorld(0, 0, 118, FIXED_DT, terrain, pools, null, false);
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

  it('clips upward jumps against overhang roofs with ceilingHit = true, velY <= 0, wallHit = false, and zero wipeout', () => {
    const runtime = getRuntime();
    const skierDef = getSkierDef('skier_fox')!;

    for (const defId of [TIMBER_SNOW_SHED_DEF_ID, GLACIAL_ICE_ARCH_DEF_ID] as const) {
      const dims = defId === GLACIAL_ICE_ARCH_DEF_ID ? GLACIAL_ICE_ARCH_DIMS : TIMBER_SNOW_SHED_DIMS;
      const solver = new JoltContactSolver(runtime);
      const physics = new SkiPhysics();
      const { terrain, surfaceQuery } = makeAnalyticHarness(() => 0);

      const pools = new EntityPools();
      pools.overhangs.add(
        defId,
        1,
        0,
        0,
        0,
        0,
        0,
        dims.halfWidth,
        dims.halfLength,
        dims.clearanceHeight,
        dims.roofThickness,
        dims.pillarThickness,
        defId === GLACIAL_ICE_ARCH_DEF_ID ? OVERHANG_OPEN_SIDE_BOTH : OVERHANG_OPEN_SIDE_POS_X,
      );

      // 1. Direct JoltContactSolver ceiling probe: jumping vertically into roof soffit
      solver.syncWorld(0, 3.0, 0, FIXED_DT, terrain, pools, null, true);
      const req = createWorldMoveRequest();
      const res = createWorldMoveResult();
      req.dt = FIXED_DT;
      req.posX = 0;
      req.posY = dims.clearanceHeight - 1.9; // capsule height 1.7m -> head 0.2m below soffit
      req.posZ = 0;
      req.velX = 0;
      req.velY = 14.0;
      req.velZ = -8.0;
      req.gravityY = -22.0;
      req.syncPositionFirst = true;

      let sawCeilingHit = false;
      for (let t = 0; t < 6; t++) {
        solver.stepCharacter(req, res);
        expect(res.wallHit).toBe(false);
        if (res.ceilingHit) {
          sawCeilingHit = true;
        }
        req.posX = res.posX;
        req.posY = res.posY;
        req.posZ = res.posZ;
        req.velX = res.velX;
        req.velY = res.velY;
        req.velZ = res.velZ;
        req.syncPositionFirst = false;
      }
      expect(sawCeilingHit).toBe(true);

      // 2. Full SkiPhysics jump into ceiling -> velY clipped <= 0, zero wallImpact / zero wipeout
      const skier = createMutableSkierPose();
      skier.posX = 0;
      skier.posY = dims.clearanceHeight - 2.0;
      skier.posZ = 2;
      skier.velX = 0;
      skier.velY = 14.0;
      skier.velZ = -10.0;
      skier.grounded = false;

      const surface = createSurfaceSample();
      const outcome = createPhysicsStepOutcome();
      const intent = createMutablePlayerIntent();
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

      let clippedAfterCeiling = false;
      for (let t = 0; t < 12; t++) {
        const prevVy = skier.velY;
        physics.stepSkiing(FIXED_DT, intent, skier, ctx, outcome);
        expect(outcome.wallImpactKind).toBe('none');
        expect(skier.posY + 1.65).toBeLessThanOrEqual(dims.clearanceHeight + 0.9);
        if (prevVy > 2.0 && skier.velY <= 0) {
          clippedAfterCeiling = true;
        }
      }
      expect(clippedAfterCeiling).toBe(true);

      // 3. Lateral open colonnade bay pass-through vs solid retaining wall / pier block
      if (defId === TIMBER_SNOW_SHED_DEF_ID) {
        // -X side is solid granite retaining wall -> wallHit = true
        req.posX = -(dims.halfWidth - 1.1);
        req.posY = 0.2;
        req.posZ = 0;
        req.velX = -15.0;
        req.velY = 0;
        req.velZ = 0;
        req.syncPositionFirst = true;
        let sawWallHit = false;
        for (let t = 0; t < 6; t++) {
          solver.stepCharacter(req, res);
          if (res.wallHit) sawWallHit = true;
          req.posX = res.posX;
          req.posY = res.posY;
          req.posZ = res.posZ;
          req.velX = res.velX;
          req.velY = res.velY;
          req.velZ = res.velZ;
          req.syncPositionFirst = false;
        }
        expect(sawWallHit).toBe(true);
        expect(res.posX).toBeGreaterThan(-(dims.halfWidth - 0.1));

        // SkiPhysics at 8 m/s (< snowWallMinSpeedMps = 10 m/s) with wallScrapeSpeedMps = 6.0 into the granite
        // retaining wall on on-piste snow MUST report a real wall impact (never masked as a groomed snow transition!)
        const lowScrapePhysics = new SkiPhysics({
          ...SKI_FEEL_TUNING,
          wallScrapeSpeedMps: 6.0,
        });
        const wallSkier = createMutableSkierPose();
        wallSkier.posX = -(dims.halfWidth - 1.2);
        wallSkier.posY = 0;
        wallSkier.posZ = 0;
        wallSkier.velX = -8.0;
        wallSkier.velY = 0;
        wallSkier.velZ = 0;
        wallSkier.speed = 8.0;
        wallSkier.headingRad = Math.PI * 0.5;
        wallSkier.grounded = true;
        let sawOverhangWallImpact = false;
        for (let t = 0; t < 8; t++) {
          lowScrapePhysics.stepSkiing(FIXED_DT, intent, wallSkier, ctx, outcome);
          if (outcome.wallImpactKind !== 'none') {
            sawOverhangWallImpact = true;
            break;
          }
        }
        expect(sawOverhangWallImpact).toBe(true);

        // +X side at z = 0 sits cleanly in the open 6 m colonnade bay -> passes outside freely!
        req.posX = dims.halfWidth - 1.5;
        req.posY = 0.2;
        req.posZ = 0;
        req.velX = 14.0;
        req.velY = 0;
        req.velZ = 0;
        req.syncPositionFirst = true;
        for (let t = 0; t < 18; t++) {
          solver.stepCharacter(req, res);
          expect(res.wallHit).toBe(false);
          req.posX = res.posX;
          req.posY = res.posY;
          req.posZ = res.posZ;
          req.velX = res.velX;
          req.velY = res.velY;
          req.velZ = res.velZ;
          req.syncPositionFirst = false;
        }
        expect(res.posX).toBeGreaterThan(dims.halfWidth + 1.0);
      }

      solver.dispose();
    }
  });

  it('clamps CameraRig <= ceilingYAtCamXZ - 0.9 m on -28 deg overhang slopes and eliminates phantom gorge crestLiftM on snowBridge', () => {
    const pitchRad = -degToRad(28);
    const tanSlope = Math.tan(-pitchRad);
    const { surfaceQuery } = makeAnalyticHarness((_x, z) => z * tanSlope);

    for (const defId of [TIMBER_SNOW_SHED_DEF_ID, GLACIAL_ICE_ARCH_DEF_ID] as const) {
      const dims = defId === GLACIAL_ICE_ARCH_DEF_ID ? GLACIAL_ICE_ARCH_DIMS : TIMBER_SNOW_SHED_DIMS;
      const pools = new EntityPools();
      pools.overhangs.add(
        defId,
        1,
        0,
        0,
        0,
        0,
        pitchRad,
        dims.halfWidth,
        dims.halfLength,
        dims.clearanceHeight,
        dims.roofThickness,
        dims.pillarThickness,
        defId === GLACIAL_ICE_ARCH_DEF_ID ? OVERHANG_OPEN_SIDE_BOTH : OVERHANG_OPEN_SIDE_POS_X,
      );

      const rig = new CameraRig();
      const skier = createMutableSkierPose();
      const surf = createSurfaceSample();
      const ohSample = createOverhangObbSampleOut();

      skier.posX = 0;
      skier.posZ = dims.halfLength + 24;
      skier.posY = skier.posZ * tanSlope;
      skier.velX = 0;
      skier.velZ = -20;
      skier.velY = -20 * tanSlope;
      skier.speed = Math.hypot(skier.velY, skier.velZ);
      skier.headingRad = 0;
      skier.grounded = true;
      surfaceQuery.sampleSurface(skier.posX, skier.posZ, 1, 0, surf);
      rig.reset(skier, surf, surfaceQuery, 0, pools.decks, pools.overhangs);

      let camSamplesInsideOverhang = 0;
      for (let tick = 0; tick < 180; tick++) {
        skier.posZ += skier.velZ * FIXED_DT;
        skier.posY = skier.posZ * tanSlope;
        surfaceQuery.sampleSurface(skier.posX, skier.posZ, 1, 0, surf);
        rig.update(FIXED_DT, skier, surf, surfaceQuery, undefined, 0, pools.decks, pools.overhangs);

        const cam = rig.currCamera;
        if (findOverhangContainingPoint(cam.posX, cam.posZ, pools.overhangs, ohSample)) {
          camSamplesInsideOverhang++;
          const camLocalZ = (cam.posZ - 0) / Math.cos(pitchRad);
          const expectedCeilingYAtCamXZ =
            0 + dims.clearanceHeight - camLocalZ * Math.sin(pitchRad);
          const actualCamGroundY = cam.posZ * tanSlope;
          expect(cam.posY).toBeLessThanOrEqual(expectedCeilingYAtCamXZ - 0.9 + 1e-3);
          expect(cam.posY).toBeGreaterThanOrEqual(actualCamGroundY + 1.4 - 1e-3);
        }
      }
      expect(camSamplesInsideOverhang).toBeGreaterThan(25);
    }

    // Verify snowBridge eliminates phantom gorge crestLiftM:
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
      rigWithDecks.reset(sk, sSurf, gorgeQuery, 0, deckPools.decks);
      rigNoDecks.reset(sk, sSurf, gorgeQuery);

      let maxWithDecks = 0;
      let maxWithoutDecks = 0;
      for (let tick = 0; tick < 130; tick++) {
        sk.posZ += sk.velZ * FIXED_DT;
        sk.posY = sk.posZ * slopeTan;
        gorgeQuery.sampleSurface(sk.posX, sk.posZ, 1, 0, sSurf);
        rigWithDecks.update(FIXED_DT, sk, sSurf, gorgeQuery, undefined, 0, deckPools.decks);
        rigNoDecks.update(FIXED_DT, sk, sSurf, gorgeQuery);
        maxWithDecks = Math.max(maxWithDecks, rigWithDecks.getCrestLiftM());
        maxWithoutDecks = Math.max(maxWithoutDecks, rigNoDecks.getCrestLiftM());
      }
      expect(maxWithoutDecks).toBeGreaterThan(3.0);
      expect(maxWithDecks).toBeLessThan(0.05);
    }

    // (b) Live SkiSimulation snowBridge run: crestLiftM stays far below the phantom gorge spike (> 3.5 m)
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
      terrainExperiment: { kind: 'snowBridge', offsetX: -4.8, withJumpOption: true },
    });
    expect(sim.seekFeatureForQA('terrain-feature')).toBe(true);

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
    expect(approachTicks).toBeGreaterThanOrEqual(20);
    // Without decks, the recessed -11.5m gorge causes a massive phantom crestLiftM spike (> 3.0m)
    expect(maxNoDecksCrestLift).toBeGreaterThan(3.0);
    // With deck-aware probes, phantom gorge crestLiftM is eliminated (only gentle background hill curvature remains)
    expect(maxApproachCrestLift).toBeLessThan(1.0);
    expect(maxNoDecksCrestLift - maxApproachCrestLift).toBeGreaterThan(2.5);
    sim.dispose();
  });

  it('keeps wipeout tumbles grounded atop snowBridge and makes AirliftController nudge hoists outside overhangs & recover bridge stumbles locally', () => {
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
      terrainExperiment: { kind: 'snowBridge', offsetX: -4.8, withJumpOption: true },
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

    // 3. AirliftController overhang hoist exclusion: open +X side AND fully closed overhang
    const ohSample = createOverhangObbSampleOut();
    for (const openSideMask of [OVERHANG_OPEN_SIDE_POS_X, OVERHANG_OPEN_SIDE_NONE] as const) {
      const ohSim = new SkiSimulation({
        seed: 3180,
        startStageId: 'granite-gorge',
        gameMode: 'endless',
        forkMode: 'lock',
        progressiveDifficulty: false,
      });
      ohSim.reset(3180, 'skier_fox', {
        gameMode: 'endless',
        startStageId: 'granite-gorge',
        forkMode: 'lock',
        progressiveDifficulty: false,
        terrainExperiment: { kind: 'snowShed', openSideMask },
      });

      const ohInt = ohSim as unknown as {
        airliftController: AirliftController;
        pools: EntityPools;
        state: {
          currSkier: ReturnType<typeof createMutableSkierPose>;
          surfaceSample: ReturnType<typeof createSurfaceSample>;
          skierState: 'skiing' | 'wipeout' | 'recovering' | 'airlift';
        };
        surfaceSampler: SurfaceQueryView;
        contactSolver: JoltContactSolver;
        physics: SkiPhysics;
      };
      expect(ohInt.pools.overhangs.count).toBe(1);
      const ohX = ohInt.pools.overhangs.posX[0]!;
      const ohY = ohInt.pools.overhangs.posY[0]!;
      const ohZ = ohInt.pools.overhangs.posZ[0]!;

      // Exit start push-off state before simulating in-run rescue wipeout inside the overhang
      intent.pushOff = true;
      ohSim.step(FIXED_DT, intent);
      intent.pushOff = false;

      // Place skier right inside the overhang interior and initiate helicopter airlift rescue
      const c = ohInt.state.currSkier;
      c.posX = ohX;
      c.posY = ohY;
      c.posZ = ohZ;
      ohInt.surfaceSampler.sampleSurface(c.posX, c.posZ, 0, 76, ohInt.state.surfaceSample);
      ohInt.contactSolver.teleportCharacter(c.posX, c.posY, c.posZ, 0, 0, 0);
      ohInt.physics.syncSolverPose(c.posX, c.posY, c.posZ);

      ohInt.state.skierState = 'wipeout';
      (ohInt.state as unknown as { wipeoutTimerSec: number; wipeoutDurationSec: number }).wipeoutTimerSec = 0.15;
      (ohInt.state as unknown as { wipeoutTimerSec: number; wipeoutDurationSec: number }).wipeoutDurationSec = 0.15;
      ohInt.airliftController.onWipeoutStarted('safeX', 0.15);
      const stAfterApproach = ohSim.getState();
      expect(stAfterApproach.airlift.active).toBe(true);
      expect(stAfterApproach.airlift.phase).toBe('approach');
      expect(
        findOverhangContainingPoint(
          stAfterApproach.airlift.targetX,
          stAfterApproach.airlift.targetZ,
          ohInt.pools.overhangs,
          ohSample,
        ),
      ).toBe(false);

      if (openSideMask === OVERHANG_OPEN_SIDE_POS_X) {
        // Should preferentially exit toward open +X valley side!
        expect(stAfterApproach.airlift.targetX).toBeGreaterThan(
          ohX + TIMBER_SNOW_SHED_DIMS.halfWidth,
        );
      }

      // Step through hoist/transit/dropoff to confirm carry lift & target dropoff stay outside overhang OBB
      let sawCarry = false;
      for (let t = 0; t < 240; t++) {
        ohSim.step(FIXED_DT, intent);
        const st = ohSim.getState();
        if (
          st.airlift.phase === 'hoist' ||
          st.airlift.phase === 'transit' ||
          st.airlift.phase === 'dropoff'
        ) {
          sawCarry = true;
          expect(
            findOverhangContainingPoint(
              st.airlift.targetX,
              st.airlift.targetZ,
              ohInt.pools.overhangs,
              ohSample,
            ),
          ).toBe(false);
          expect(
            findOverhangContainingPoint(
              st.airlift.heliX,
              st.airlift.heliZ,
              ohInt.pools.overhangs,
              ohSample,
            ),
          ).toBe(false);
        }
        if (st.skierState === 'skiing' && sawCarry) break;
      }
      expect(sawCarry).toBe(true);
      const finalSt = ohSim.getState();
      expect(
        findOverhangContainingPoint(
          finalSt.currSkier.posX,
          finalSt.currSkier.posZ,
          ohInt.pools.overhangs,
          ohSample,
        ),
      ).toBe(false);
      ohSim.dispose();
    }
  });

  it('spawns snowShed and iceArch experiments cleanly and navigates capture scenario warmups without wipeout', () => {
    const scenarios = [
      {
        name: 'snowShed-interior',
        stageId: 'granite-gorge',
        seed: 3180,
        experiment: { kind: 'snowShed' as const },
        expectedDefId: TIMBER_SNOW_SHED_DEF_ID,
        interiorTicks: 92,
      },
      {
        name: 'snowShed-blizzard',
        stageId: 'blizzard-ridge',
        seed: 3180,
        experiment: { kind: 'snowShed' as const },
        expectedDefId: TIMBER_SNOW_SHED_DEF_ID,
        interiorTicks: 92,
      },
      {
        name: 'iceArch-chase',
        stageId: 'icy-black',
        seed: 3290,
        experiment: { kind: 'iceArch' as const },
        expectedDefId: GLACIAL_ICE_ARCH_DEF_ID,
        interiorTicks: 75,
      },
    ] as const;

    const ohSample = createOverhangObbSampleOut();
    for (const sc of scenarios) {
      const sim = new SkiSimulation({
        seed: sc.seed,
        startStageId: sc.stageId,
        gameMode: 'endless',
        forkMode: 'lock',
        progressiveDifficulty: false,
      });
      sim.reset(sc.seed, 'skier_fox', {
        gameMode: 'endless',
        startStageId: sc.stageId,
        forkMode: 'lock',
        progressiveDifficulty: false,
        terrainExperiment: sc.experiment,
      });
      expect(sim.getState().entities.overhangs.count).toBe(1);
      expect(sim.getState().entities.overhangs.defIds[0]).toBe(sc.expectedDefId);

      // Verify guiding overhang presents span distinct interior localZ positions (not stacked at sEnd!)
      const initState = sim.getState();
      const interiorGiftLocalZs: number[] = [];
      for (let i = 0; i < initState.entities.presents.count; i++) {
        if (
          findOverhangContainingPoint(
            initState.entities.presents.posX[i]!,
            initState.entities.presents.posZ[i]!,
            initState.entities.overhangs,
            ohSample,
          )
        ) {
          interiorGiftLocalZs.push(ohSample.localZ);
        }
      }
      const expectedGiftCount = sc.experiment.kind === 'iceArch' ? 3 : 4;
      expect(interiorGiftLocalZs.length).toBe(expectedGiftCount);
      interiorGiftLocalZs.sort((a, b) => a - b);
      for (let i = 1; i < interiorGiftLocalZs.length; i++) {
        expect(interiorGiftLocalZs[i]! - interiorGiftLocalZs[i - 1]!).toBeGreaterThan(3.5);
      }

      expect(sim.seekFeatureForQA('terrain-feature')).toBe(true);

      const intent = createMutablePlayerIntent();
      intent.pushOff = true;
      sim.step(FIXED_DT, intent);
      intent.pushOff = false;

      let enteredInterior = false;
      for (let t = 0; t < sc.interiorTicks + 40; t++) {
        sim.step(FIXED_DT, intent);
        const st = sim.getState();
        expect(st.skierState, `${sc.name} tick ${t}`).toBe('skiing');
        if (
          findOverhangContainingPoint(
            st.currSkier.posX,
            st.currSkier.posZ,
            st.entities.overhangs,
            ohSample,
          )
        ) {
          enteredInterior = true;
        }
      }
      expect(enteredInterior, `${sc.name} entered overhang interior`).toBe(true);
      expect(sim.getState().carriedCount).toBeGreaterThanOrEqual(1);
      sim.dispose();
    }
  });
});
