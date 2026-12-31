import { describe, expect, it } from 'vitest';
import { getSkierDef } from '../../content/characters';
import { FIXED_DT } from '../../core/fixedLoop';
import { degToRad } from '../../core/math';
import {
  createMountainSampleOut,
  createMutablePlayerIntent,
  createSurfaceSample,
  type MountainColumnOut,
  type MountainSampleOut,
  type SpineView,
  type SurfaceQueryView,
  type SurfaceSample,
  type TerrainDirtyRect,
  type TerrainFieldView,
  type TerrainGridSampleOut,
} from '../contracts';
import { EntityPools } from '../entityPools';
import { JoltContactSolver } from '../physics/joltContactSolver';
import { resolveDefaultPhysicsRuntime } from '../physics/joltRuntime';
import { createWorldMoveRequest, createWorldMoveResult } from '../physics/worldContactSolver';
import {
  AIR_DRAG_LINEAR,
  AIR_DRAG_QUADRATIC,
  createMutableSkierPose,
  createPhysicsStepOutcome,
  SKI_GRAVITY,
  SkiPhysics,
  type PhysicsStepContext,
} from '../skiPhysics';

interface AnalyticSpec {
  readonly heightAt: (x: number, z: number) => number;
  readonly surfaceTypeAt?: (x: number, z: number, normalY: number) => 'packed' | 'powder' | 'ice' | 'rock';
  readonly onPisteAt?: (x: number, z: number) => boolean;
}

function createHarness(
  spec: AnalyticSpec,
  onEvaluateHeight?: (wx: number, wz: number) => void,
): { terrain: TerrainFieldView; surfaceQuery: SurfaceQueryView } {
  const eps = 0.25;
  const dirtyRects: TerrainDirtyRect[] = [];
  const evalNormal = (x: number, z: number): [number, number, number] => {
    const dhdx = (spec.heightAt(x + eps, z) - spec.heightAt(x - eps, z)) / (2 * eps);
    const dhdz = (spec.heightAt(x, z + eps) - spec.heightAt(x, z - eps)) / (2 * eps);
    const inv = 1 / Math.hypot(dhdx, 1, dhdz);
    return [-dhdx * inv, inv, -dhdz * inv];
  };
  const evalSample = (wx: number, wz: number, out: MountainSampleOut): MountainSampleOut => {
    const h = spec.heightAt(wx, wz);
    const [nx, ny, nz] = evalNormal(wx, wz);
    const onPiste = spec.onPisteAt ? spec.onPisteAt(wx, wz) : true;
    const sType = spec.surfaceTypeAt ? spec.surfaceTypeAt(wx, wz, ny) : 'packed';
    out.heightY = h;
    out.macroY = h;
    out.pisteWeight = onPiste ? 1 : 0;
    out.onPiste = onPiste;
    out.pisteSurfaceType = sType === 'rock' ? 'packed' : sType;
    out.inDivider = false;
    out.dividerMask = 0;
    out.inChasmZone = false;
    out.chasmWipeoutDepth = 0;
    out.chasmRelief = 0;
    out.chasmDepthBelowSpine = 0;
    out.nearestSpineY = h;
    out.nearestSegmentId = 1;
    out.nearestStageId = 'sunny-blue';
    out.secondaryStageId = null;
    out.secondaryStageWeight = 0;
    out.nearestS = Math.max(0, -wz);
    out.nearestSignedX = wx;
    out.nearestHalfWidth = 14;
    out.downhillX = 0;
    out.downhillY = 0;
    out.downhillZ = -1;
    out.normalX = nx;
    out.normalY = ny;
    out.normalZ = nz;
    out.surfaceType = sType;
    return out;
  };
  const terrain: TerrainFieldView = {
    worldSeed: 1,
    originOffsetX: 0,
    originOffsetY: 0,
    originOffsetZ: 0,
    fieldRevision: 1,
    dirtyRects,
    stageIdTable: ['sunny-blue'],
    ackDirtyRects() {},
    collectSpinesInBounds(_a, _b, _c, _d, _e, outSpines: SpineView[]) {
      outSpines.length = 0;
    },
    evaluateHeight(wx, wz) {
      return spec.heightAt(wx, wz);
    },
    evaluateColumn(wx, wz, out: MountainColumnOut) {
      Object.assign(out, evalSample(wx, wz, createMountainSampleOut()));
      return out;
    },
    evaluate: evalSample,
    evaluateSample: evalSample,
    sampleColumnGrid(ox, oz, cols, rows, stepM, blockY, out: TerrainGridSampleOut) {
      for (let r = 0; r < rows; r++) {
        const wz = oz + r * stepM;
        const rowOff = r * cols;
        for (let c = 0; c < cols; c++) {
          const wx = ox + c * stepM;
          const idx = rowOff + c;
          const h = spec.heightAt(wx, wz);
          const [nx, ny, nz] = evalNormal(wx, wz);
          out.heights[idx] = h - blockY;
          out.macroY[idx] = h - blockY;
          out.normals[idx * 3] = nx;
          out.normals[idx * 3 + 1] = ny;
          out.normals[idx * 3 + 2] = nz;
          out.pisteWeight[idx] = 1;
        }
      }
    },
  };
  const scratch = createMountainSampleOut();
  const surfaceQuery: SurfaceQueryView = {
    evaluateHeight(wx, wz) {
      onEvaluateHeight?.(wx, wz);
      return spec.heightAt(wx, wz);
    },
    sampleSurface(posX, posZ, _hSeg, _hS, out: SurfaceSample) {
      const m = evalSample(posX, posZ, scratch);
      out.segmentId = 1;
      out.s = Math.max(0, -posZ);
      out.x = posX;
      out.groundY = m.heightY;
      out.macroY = m.macroY;
      out.normalX = m.normalX;
      out.normalY = m.normalY;
      out.normalZ = m.normalZ;
      out.tangentX = 0;
      out.tangentY = 0;
      out.tangentZ = -1;
      const fx = m.normalX * m.normalY;
      const fy = -(1 - m.normalY * m.normalY);
      const fz = m.normalZ * m.normalY;
      const fLen = Math.hypot(fx, fy, fz);
      if (fLen > 1e-4) {
        out.fallLineX = fx / fLen;
        out.fallLineY = fy / fLen;
        out.fallLineZ = fz / fLen;
      } else {
        out.fallLineX = 0;
        out.fallLineY = 0;
        out.fallLineZ = -1;
      }
      out.halfWidth = 14;
      out.surfaceType = m.surfaceType;
      out.onPiste = m.onPiste;
      out.pisteWeight = m.pisteWeight;
      out.inDivider = false;
      out.inChasmZone = false;
      out.chasmWipeoutDepth = 0;
      out.chasmRelief = 0;
      out.nearestSpineY = m.heightY;
      out.valid = true;
      return out;
    },
  };
  return { terrain, surfaceQuery };
}

function makeCtx(
  harness: { terrain: TerrainFieldView; surfaceQuery: SurfaceQueryView },
  pools: EntityPools,
  solver: JoltContactSolver,
  skierId = 'skier_fox',
): PhysicsStepContext {
  return {
    skierDef: getSkierDef(skierId)!,
    surfaceQuery: harness.surfaceQuery,
    terrain: harness.terrain,
    pools,
    contactSolver: solver,
    surface: createSurfaceSample(),
    ramps: pools.ramps,
    skiTracks: pools.skiTracks,
    invulnerable: false,
  };
}

describe('Leg Suspension & Snow-Bite Contact Spectrum (Stage A)', () => {
  it('detects steep crests at 42 m/s near the patch edge via lazy surfaceQuery.evaluateHeight fallback', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    let oobHeightCalls = 0;
    const dropTan = Math.tan(degToRad(48));
    const harness = createHarness(
      {
        heightAt: (_x, z) => (z >= -7.0 ? 0 : (z + 7.0) * dropTan),
        surfaceTypeAt: () => 'packed',
      },
      () => {
        oobHeightCalls++;
      },
    );
    const pools = new EntityPools();
    const solver = new JoltContactSolver(runtime);
    const physics = new SkiPhysics();
    const pose = createMutableSkierPose();
    const outcome = createPhysicsStepOutcome();
    const intent = createMutablePlayerIntent();
    const ctx = makeCtx(harness, pools, solver, 'skier_jackalope');

    try {
      // Seed patch centered near z=0, then advance skier to z=-5.1 (within 5.5m recenter limit)
      // so 42 m/s * 0.08 s = 3.36 m reaches z=-8.46, past the -7.75 m valid interior bound!
      solver.syncWorld(0, 0, 0, FIXED_DT, harness.terrain, pools, true);
      pose.posX = 0;
      pose.posY = 0;
      pose.posZ = -5.1;
      pose.velX = 0;
      pose.velY = 0;
      pose.velZ = -42;
      pose.headingRad = 0;
      pose.grounded = true;
      pose.contactWeight = 1;

      physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
      expect(oobHeightCalls).toBeGreaterThanOrEqual(1);

      let maxClearance = 0;
      let sawAirborne = false;
      for (let i = 0; i < 15; i++) {
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        const clr = pose.posY - pose.groundY;
        if (clr > maxClearance) maxClearance = clr;
        if (!pose.grounded && clr > 0.2) sawAirborne = true;
      }
      expect(sawAirborne).toBe(true);
      expect(maxClearance).toBeGreaterThan(0.35);
    } finally {
      solver.dispose();
    }
  });

  it('ignores localized 1 m 4.0 deg adaptive facet chord steps on ice at 42 m/s and moguls at 30 m/s', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const tan4 = Math.tan(degToRad(4.0));
    const facetHarness = createHarness({
      // Localized 1 m outer adaptive facet chord step (returns to flat curve after 1 m, max drop = 0.07 m)
      heightAt: (_x, z) => (z >= -5.0 ? 0 : z >= -6.0 ? (z + 5.0) * tan4 : -tan4),
      surfaceTypeAt: () => 'ice',
    });
    const pools = new EntityPools();
    const solver = new JoltContactSolver(runtime);
    const physics = new SkiPhysics();
    const pose = createMutableSkierPose();
    const outcome = createPhysicsStepOutcome();
    const intent = createMutablePlayerIntent();
    const ctx = makeCtx(facetHarness, pools, solver, 'skier_jackalope');

    try {
      pose.posX = 0;
      pose.posY = 0;
      pose.posZ = -2.0;
      pose.velX = 0;
      pose.velY = 0;
      pose.velZ = -42;
      pose.headingRad = 0;
      pose.grounded = true;
      pose.contactWeight = 1;

      for (let i = 0; i < 12; i++) {
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        expect(pose.grounded).toBe(true);
        expect(pose.contactWeight).toBe(1);
      }
    } finally {
      solver.dispose();
    }

    // Realistic piste mogul wave (A = 0.18 m, k = 0.31) on 12 deg packed slope at 30 m/s
    const baseTan = Math.tan(degToRad(12));
    const mogulHarness = createHarness({
      heightAt: (_x, z) => z * baseTan + 0.18 * Math.sin(-z * 0.31),
      surfaceTypeAt: () => 'packed',
    });
    const mPools = new EntityPools();
    const mSolver = new JoltContactSolver(runtime);
    const mPhysics = new SkiPhysics();
    const mPose = createMutableSkierPose();
    const mCtx = makeCtx(mogulHarness, mPools, mSolver, 'skier_fox');
    try {
      mPose.posX = 0;
      mPose.posZ = 0;
      mPose.posY = mogulHarness.terrain.evaluateHeight(0, 0);
      mPose.velX = 0;
      mPose.velY = -30 * Math.sin(degToRad(12));
      mPose.velZ = -30 * Math.cos(degToRad(12));
      mPose.headingRad = 0;
      mPose.grounded = true;
      mPose.contactWeight = 1;

      for (let i = 0; i < 45; i++) {
        mPhysics.stepSkiing(FIXED_DT, intent, mPose, mCtx, outcome);
        expect(mPose.grounded).toBe(true);
        expect(mPose.contactWeight).toBe(1);
      }
    } finally {
      mSolver.dispose();
    }
  });

  it('gates seatBiasMps off on steep patches and leaks zero tangential bias velocity on walls', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const wallTan = Math.tan(degToRad(62));
    const harness = createHarness({
      heightAt: (_x, z) => (z >= -4 ? 0 : -(z + 4) * wallTan),
      surfaceTypeAt: () => 'rock',
    });
    const pools = new EntityPools();
    const solver = new JoltContactSolver(runtime);
    try {
      solver.syncWorld(0, 0, -2, FIXED_DT, harness.terrain, pools, true);
      const req = createWorldMoveRequest();
      const resA = createWorldMoveResult();
      const resB = createWorldMoveResult();

      req.dt = FIXED_DT;
      req.posX = 0;
      req.posY = 0;
      req.posZ = -3.8;
      req.velX = 5;
      req.velY = 0;
      req.velZ = -12;
      req.stickToFloorStepDownM = 0.35;
      req.seatNormalX = 0;
      req.seatNormalY = 1;
      req.seatNormalZ = 0;
      req.syncPositionFirst = true;

      req.seatBiasMps = 0;
      solver.stepCharacter(req, resA);

      req.seatBiasMps = 0.65;
      solver.stepCharacter(req, resB);

      expect(resB.velX).toBeCloseTo(resA.velX, 5);
      expect(resB.velY).toBeCloseTo(resA.velY, 5);
      expect(resB.velZ).toBeCloseTo(resA.velZ, 5);
    } finally {
      solver.dispose();
    }
  });

  it('produces strict per-surface contactWeight ordering (powder > packed > ice > rock = 0)', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const sampleWeightAt = (
      surfaceType: 'powder' | 'packed' | 'ice' | 'rock',
      clearanceM: number,
    ): number => {
      const slopeTan = Math.tan(degToRad(10));
      const harness = createHarness({
        heightAt: (_x, z) => z * slopeTan,
        surfaceTypeAt: () => surfaceType,
      });
      const pools = new EntityPools();
      const solver = new JoltContactSolver(runtime);
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const outcome = createPhysicsStepOutcome();
      const intent = createMutablePlayerIntent();
      const ctx = makeCtx(harness, pools, solver);
      try {
        pose.posX = 0;
        pose.posZ = 0;
        pose.posY = clearanceM;
        pose.velX = 0;
        pose.velY = -20 * Math.sin(degToRad(10));
        pose.velZ = -20 * Math.cos(degToRad(10));
        pose.grounded = false;
        pose.contactWeight = 0;
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        return pose.contactWeight;
      } finally {
        solver.dispose();
      }
    };

    const cwPow10 = sampleWeightAt('powder', 0.10);
    const cwPac10 = sampleWeightAt('packed', 0.10);
    const cwIce10 = sampleWeightAt('ice', 0.10);
    const cwRoc10 = sampleWeightAt('rock', 0.10);
    expect(cwPow10).toBeGreaterThan(cwPac10);
    expect(cwPac10).toBeGreaterThan(cwIce10);
    expect(cwIce10).toBeGreaterThan(0);
    expect(cwRoc10).toBe(0);

    const cwPow20 = sampleWeightAt('powder', 0.38);
    const cwPac20 = sampleWeightAt('packed', 0.38);
    const cwIce20 = sampleWeightAt('ice', 0.38);
    expect(cwPow20).toBeGreaterThan(cwPac20);
    expect(cwPac20).toBeGreaterThan(0);
    expect(cwIce20).toBe(0);
  });

  it('keeps partial-contact dynamics strictly XZ ballistic, energy-safe, non-pumping uphill, and brake-responsive', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const runOne = (
      surfaceType: 'powder' | 'rock',
      uphill: boolean,
      brake: number,
      seedWeight: number,
    ) => {
      const slopeTan = Math.tan(degToRad(12));
      const harness = createHarness({
        heightAt: (_x, z) => (uphill ? -z * slopeTan : z * slopeTan),
        surfaceTypeAt: () => surfaceType,
      });
      const pools = new EntityPools();
      const solver = new JoltContactSolver(runtime);
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const outcome = createPhysicsStepOutcome();
      const intent = createMutablePlayerIntent();
      intent.brake = brake > 0.5;
      intent.brakeAmount = brake;
      const ctx = makeCtx(harness, pools, solver);
      try {
        // Step 1 establishes contactWeight along the slope (vSep <= 0); step 2 executes partial-contact branch.
        pose.posX = 0;
        pose.posZ = 0;
        pose.posY = 0.18;
        pose.velX = 5.0;
        pose.velY = uphill ? 0 : -20.0 * Math.sin(degToRad(12));
        pose.velZ = -20.0 * Math.cos(degToRad(12));
        pose.headingRad = 0;
        pose.grounded = false;
        pose.contactWeight = seedWeight;
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        const w1 = pose.contactWeight;
        const preVx = pose.velX;
        const preVy = pose.velY;
        const preVz = pose.velZ;
        const preH = Math.hypot(preVx, preVz);
        const preSpd = Math.hypot(preVx, preVy, preVz);
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        return {
          w1,
          grounded: pose.grounded,
          preH,
          preSpd,
          postVx: pose.velX,
          postVy: pose.velY,
          postVz: pose.velZ,
          postH: Math.hypot(pose.velX, pose.velZ),
          postSpd: Math.hypot(pose.velX, pose.velY, pose.velZ),
          brakeAmount: pose.brakeAmount,
        };
      } finally {
        solver.dispose();
      }
    };

    const rockBallistic = runOne('rock', false, 0, 0);
    const powderCoast = runOne('powder', false, 0, 0);
    const powderBrake = runOne('powder', false, 1, 0);
    const powderUphill = runOne('powder', true, 0, 0);

    expect(powderCoast.grounded).toBe(false);
    expect(powderCoast.w1).toBeGreaterThan(0.2);
    // Pure ballistic velY matches rock/air run identically (zero velY fabrication)
    expect(powderCoast.postVy).toBeCloseTo(rockBallistic.postVy, 5);
    // Strictly dissipative in XZ (zero energy pumping)
    expect(powderCoast.postH).toBeLessThanOrEqual(powderCoast.preH + 1e-5);
    // Uphill slope never accelerates forward
    expect(-powderUphill.postVz).toBeLessThanOrEqual(20.0 + 1e-5);
    expect(powderUphill.postH).toBeLessThanOrEqual(powderUphill.preH + 1e-5);
    // Partial-contact braking is live (not dead code) and scales pose brakeAmount linearly by effPrevW
    expect(powderBrake.postH).toBeLessThan(powderCoast.postH - 0.1);
    expect(powderBrake.brakeAmount).toBeCloseTo(powderBrake.w1, 4);
  });

  it('latches contactWeight === 0 across the entire ramp launch aerial arc', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const slopeTan = Math.tan(degToRad(14));
    const harness = createHarness({
      heightAt: (_x, z) => z * slopeTan,
      surfaceTypeAt: () => 'packed',
    });
    const pools = new EntityPools();
    pools.ramps.add(
      'ski_ramp_standard',
      1,
      0,
      -8 * slopeTan,
      -8,
      0,
      -degToRad(14),
      4.5,
      6.5,
      1.35,
      16,
    );
    const solver = new JoltContactSolver(runtime);
    const physics = new SkiPhysics();
    const pose = createMutableSkierPose();
    const outcome = createPhysicsStepOutcome();
    const intent = createMutablePlayerIntent();
    const ctx = makeCtx(harness, pools, solver);

    try {
      pose.posX = 0;
      pose.posZ = 0;
      pose.posY = 0;
      pose.velX = 0;
      pose.velY = -22 * Math.sin(degToRad(14));
      pose.velZ = -22 * Math.cos(degToRad(14));
      pose.grounded = true;
      pose.contactWeight = 1;

      let launched = false;
      let checkedAirTicks = 0;
      for (let i = 0; i < 60; i++) {
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        if (outcome.rampLaunched) {
          launched = true;
          expect(pose.contactWeight).toBe(0);
          continue;
        }
        if (launched) {
          if (pose.grounded) break;
          expect(pose.contactWeight).toBe(0);
          checkedAirTicks++;
        }
      }
      expect(launched).toBe(true);
      expect(checkedAirTicks).toBeGreaterThanOrEqual(5);
    } finally {
      solver.dispose();
    }
  });

  it('re-aligns neutral-steer landing slip via carveCatchupTimerSec without fighting counter-steer', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const runLanding = (steerAfterLand: number) => {
      const slopeTan = Math.tan(degToRad(12));
      const harness = createHarness({
        heightAt: (_x, z) => z * slopeTan,
        surfaceTypeAt: () => 'packed',
      });
      const pools = new EntityPools();
      const solver = new JoltContactSolver(runtime);
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const outcome = createPhysicsStepOutcome();
      const intent = createMutablePlayerIntent();
      const ctx = makeCtx(harness, pools, solver);

      try {
        // Start slightly airborne descending onto the 12 deg slope so landing arms carveCatchupTimerSec
        pose.posX = 0;
        pose.posZ = 0;
        pose.posY = 0.08;
        pose.velX = 4.0;
        pose.velY = -18.0 * Math.tan(degToRad(12)) - 2.0;
        pose.velZ = -18.0;
        pose.headingRad = 0;
        pose.grounded = false;
        pose.contactWeight = 0;

        let landed = false;
        let preLandVx = 0;
        let postLandVx = 0;
        let postLandSpd = 0;
        let preLandSpd = 0;
        let ticksAfterLand = 0;
        for (let i = 0; i < 20; i++) {
          intent.steer = landed ? steerAfterLand : 0;
          physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
          if (!landed && pose.grounded) {
            landed = true;
            preLandVx = pose.velX;
            preLandSpd = pose.speed;
          } else if (landed) {
            ticksAfterLand++;
            postLandVx = pose.velX;
            postLandSpd = pose.speed;
            if (ticksAfterLand >= 3) break;
          }
        }
        return { landed, preLandVx, postLandVx, preLandSpd, postLandSpd, heading: pose.headingRad };
      } finally {
        solver.dispose();
      }
    };

    const neutral = runLanding(0);
    const counterSteer = runLanding(1);

    expect(neutral.landed).toBe(true);
    expect(Math.abs(neutral.postLandVx)).toBeLessThan(Math.abs(neutral.preLandVx) - 0.15);
    expect(neutral.postLandSpd).toBeLessThanOrEqual(neutral.preLandSpd + 0.15);
    // Active counter-steer rotates heading right (negative heading) cleanly without being locked
    expect(counterSteer.heading).toBeLessThan(-0.02);
  });

  it('keeps airborne-over-deck groundY and partial-contact skiTracks on the deck, and preserves grounded rock tracks', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const gorgeHarness = createHarness({
      heightAt: () => 0,
      surfaceTypeAt: () => 'packed',
    });
    const deckPools = new EntityPools();
    deckPools.decks.add('snow_bridge_arch', 1, 0, 10, -15, 0, 0, 8, 20, 0, 0, 0.6, 0);
    const solver = new JoltContactSolver(runtime);
    const physics = new SkiPhysics();
    const pose = createMutableSkierPose();
    const outcome = createPhysicsStepOutcome();
    const intent = createMutablePlayerIntent();
    const ctx = makeCtx(gorgeHarness, deckPools, solver);

    try {
      pose.posX = 0;
      pose.posY = 10.16;
      pose.posZ = -10;
      pose.velX = 0;
      pose.velY = -0.2;
      pose.velZ = -16;
      pose.grounded = false;
      pose.contactWeight = 0.6;
      for (let i = 0; i < 5; i++) {
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
      }

      expect(pose.groundY).toBeGreaterThan(9.5);
      expect(deckPools.skiTracks.count).toBeGreaterThanOrEqual(1);
      const lastIdx = (deckPools.skiTracks.head - 1 + deckPools.skiTracks.capacity) % deckPools.skiTracks.capacity;
      expect(deckPools.skiTracks.posY[lastIdx]!).toBeGreaterThan(9.5);
    } finally {
      solver.dispose();
    }

    // Grounded rock still stamps tracks
    const slopeTan = Math.tan(degToRad(10));
    const rockHarness = createHarness({
      heightAt: (_x, z) => z * slopeTan,
      surfaceTypeAt: () => 'rock',
    });
    const rockPools = new EntityPools();
    const rockSolver = new JoltContactSolver(runtime);
    const rockPhysics = new SkiPhysics();
    const rockPose = createMutableSkierPose();
    try {
      rockPose.posX = 0;
      rockPose.posY = 0;
      rockPose.posZ = 0;
      rockPose.velX = 0;
      rockPose.velY = -14 * Math.sin(degToRad(10));
      rockPose.velZ = -14 * Math.cos(degToRad(10));
      rockPose.grounded = true;
      rockPose.contactWeight = 1;
      for (let i = 0; i < 6; i++) {
        rockPhysics.stepSkiing(FIXED_DT, intent, rockPose, makeCtx(rockHarness, rockPools, rockSolver), outcome);
      }
      expect(rockPools.skiTracks.count).toBeGreaterThanOrEqual(1);
    } finally {
      rockSolver.dispose();
    }
  });

  it('decays tuckAmount smoothly across a micro-hop and hard-zeroes on rawBrake >= 0.05', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const runTuck = (brakeDuringHop: number) => {
      // Natural convex lip (0 deg -> 25 deg drop at z = -12) induces a real un-teleported detachment!
      const dropTan = Math.tan(degToRad(25));
      const harness = createHarness({
        heightAt: (_x, z) => (z >= -12 ? z * Math.tan(degToRad(14)) : -12 * Math.tan(degToRad(14)) + (z + 12) * dropTan),
        surfaceTypeAt: () => 'packed',
      });
      const pools = new EntityPools();
      const solver = new JoltContactSolver(runtime);
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const outcome = createPhysicsStepOutcome();
      const intent = createMutablePlayerIntent();
      const ctx = makeCtx(harness, pools, solver);
      try {
        pose.posX = 0;
        pose.posY = 0;
        pose.posZ = 0;
        pose.velX = 0;
        pose.velY = -20 * Math.sin(degToRad(14));
        pose.velZ = -20 * Math.cos(degToRad(14));
        pose.grounded = true;
        pose.contactWeight = 1;

        let tuckAtDetach = 0;
        let tuckNext = -1;
        for (let i = 0; i < 120; i++) {
          physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
          if (!pose.grounded) {
            tuckAtDetach = pose.tuckAmount;
            intent.brake = brakeDuringHop > 0.05;
            intent.brakeAmount = brakeDuringHop;
            // Step one more tick so the ungrounded branch executes with the chosen brake input
            physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
            tuckNext = pose.tuckAmount;
            break;
          }
        }
        return { tuckBefore: tuckAtDetach, tuckAfter: tuckNext };
      } finally {
        solver.dispose();
      }
    };

    const smooth = runTuck(0);
    expect(smooth.tuckBefore).toBeGreaterThan(0.1);
    // Across a full-air 14 -> 25 deg drop (cw = 0, displayGrounded = false), tuck decays smoothly at dt / 0.14 (never snaps to 0)
    expect(smooth.tuckAfter).toBeCloseTo(Math.max(0, smooth.tuckBefore - FIXED_DT / 0.14), 5);
    expect(smooth.tuckAfter).toBeGreaterThan(0);
    expect(smooth.tuckAfter).toBeLessThan(smooth.tuckBefore);

    const braked = runTuck(0.1);
    expect(braked.tuckAfter).toBe(0);
  });

  it('keeps airborneTimeSec decoupled from contactWeight so hard landings still fire severity', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const harness = createHarness({
      heightAt: () => 0,
      surfaceTypeAt: () => 'packed',
      onPisteAt: () => false,
    });
    const pools = new EntityPools();
    const solver = new JoltContactSolver(runtime);
    const physics = new SkiPhysics();
    const pose = createMutableSkierPose();
    const outcome = createPhysicsStepOutcome();
    const intent = createMutablePlayerIntent();
    const ctx = makeCtx(harness, pools, solver);

    try {
      // Drop from 10 m onto off-piste packed snow (landingHardStumbleMps = 16 m/s)
      pose.posX = 0;
      pose.posY = 10.0;
      pose.posZ = 0;
      pose.velX = 0;
      pose.velY = 0;
      pose.velZ = -6;
      pose.grounded = false;
      pose.contactWeight = 0;

      let sawHardLanding = false;
      for (let i = 0; i < 90; i++) {
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        if (outcome.landingImpactKind !== 'none') {
          sawHardLanding = true;
          break;
        }
      }
      expect(sawHardLanding).toBe(true);
    } finally {
      solver.dispose();
    }
  });

  it('absorbs black-diamond moguls at 38 m/s on packed/ice and rewards active edge-set over borderline crests', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const baseTan = Math.tan(degToRad(32));
    for (const surfaceType of ['packed', 'ice'] as const) {
      const mogulHarness = createHarness({
        heightAt: (_x, z) => z * baseTan + 0.24 * Math.sin(-z * 0.31),
        surfaceTypeAt: () => surfaceType,
      });
      const pools = new EntityPools();
      const solver = new JoltContactSolver(runtime);
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const outcome = createPhysicsStepOutcome();
      const intent = createMutablePlayerIntent();
      const ctx = makeCtx(mogulHarness, pools, solver, 'skier_jackalope');
      try {
        pose.posX = 0;
        pose.posZ = 0;
        pose.posY = mogulHarness.terrain.evaluateHeight(0, 0);
        pose.velX = 0;
        pose.velY = -38 * Math.sin(degToRad(32));
        pose.velZ = -38 * Math.cos(degToRad(32));
        pose.headingRad = 0;
        pose.grounded = true;
        pose.contactWeight = 1;

        for (let i = 0; i < 45; i++) {
          physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
          expect(pose.grounded).toBe(true);
          expect(pose.contactWeight).toBe(1);
        }
      } finally {
        solver.dispose();
      }
    }

    // Borderline convex lip at 38 m/s: detaches with neutral glide, holds when actively carving/braking.
    const leadTan = Math.tan(degToRad(14));
    const dropTan = Math.tan(degToRad(26));
    const lipHarness = createHarness({
      heightAt: (_x, z) =>
        z >= -6 ? z * leadTan : -6 * leadTan + (z + 6) * dropTan,
      surfaceTypeAt: () => 'packed',
    });
    const runLip = (steer: number, brake: number) => {
      const pools = new EntityPools();
      const solver = new JoltContactSolver(runtime);
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const outcome = createPhysicsStepOutcome();
      const intent = createMutablePlayerIntent();
      intent.steer = steer;
      intent.brake = brake > 0.5;
      intent.brakeAmount = brake;
      const ctx = makeCtx(lipHarness, pools, solver, 'skier_jackalope');
      try {
        pose.posX = 0;
        pose.posZ = -3.0;
        pose.posY = lipHarness.terrain.evaluateHeight(0, -3.0);
        pose.velX = 0;
        pose.velY = -38 * Math.sin(degToRad(14));
        pose.velZ = -38 * Math.cos(degToRad(14));
        pose.headingRad = 0;
        pose.grounded = true;
        pose.contactWeight = 1;
        let detached = false;
        for (let i = 0; i < 12; i++) {
          physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
          if (!pose.grounded) detached = true;
        }
        return detached;
      } finally {
        solver.dispose();
      }
    };

    expect(runLip(0, 0)).toBe(true);
    expect(runLip(0.85, 0.9)).toBe(false);
  });

  it('applies non-ramp airborne downforce above 21 m/s on snow while leaving ramp launches, rock, and 20 m/s ballistic', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const measureAirAccel = (
      surfaceType: 'packed' | 'rock',
      speedMps: number,
      steer = 0,
      brake = 0,
    ) => {
      const slopeTan = Math.tan(degToRad(12));
      const harness = createHarness({
        heightAt: (_x, z) => z * slopeTan,
        surfaceTypeAt: () => surfaceType,
      });
      const pools = new EntityPools();
      const solver = new JoltContactSolver(runtime);
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const outcome = createPhysicsStepOutcome();
      const intent = createMutablePlayerIntent();
      intent.steer = steer;
      intent.brake = brake > 0.5;
      intent.brakeAmount = brake;
      const ctx = makeCtx(harness, pools, solver, 'skier_jackalope');
      try {
        pose.posX = 0;
        pose.posZ = 0;
        pose.posY = 0.5;
        pose.velX = 0;
        pose.velY = 0;
        pose.velZ = -speedMps;
        pose.headingRad = 0;
        pose.grounded = false;
        pose.contactWeight = 0;
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        return -pose.velY / FIXED_DT;
      } finally {
        solver.dispose();
      }
    };

    const snow38Neutral = measureAirAccel('packed', 38, 0, 0);
    const snow38Edge = measureAirAccel('packed', 38, 0.9, 1);
    const rock38 = measureAirAccel('rock', 38, 0, 0);
    const snow20 = measureAirAccel('packed', 20, 0, 0);
    const rock20 = measureAirAccel('rock', 20, 0, 0);

    const rockDrag = Math.exp(
      -(AIR_DRAG_LINEAR + AIR_DRAG_QUADRATIC * Math.hypot(38, SKI_GRAVITY * FIXED_DT)) *
        getSkierDef('skier_jackalope')!.handling.dragScale *
        FIXED_DT,
    );
    expect(snow38Neutral).toBeGreaterThan(rock38 * 1.5);
    expect(snow38Edge).toBeGreaterThan(snow38Neutral + 3.0);
    expect(snow20).toBeCloseTo(rock20, 5);
    expect(rock38).toBeCloseTo(SKI_GRAVITY * rockDrag, 2);

    // Ramp launch at 38 m/s stays strictly at base SKI_GRAVITY with contactWeight === 0.
    const slopeTan = Math.tan(degToRad(14));
    const rampHarness = createHarness({
      heightAt: (_x, z) => z * slopeTan,
      surfaceTypeAt: () => 'packed',
    });
    const rampPools = new EntityPools();
    rampPools.ramps.add(
      'ski_ramp_standard',
      1,
      0,
      -8 * slopeTan,
      -8,
      0,
      -degToRad(14),
      4.5,
      6.5,
      1.35,
      16,
    );
    const rampSolver = new JoltContactSolver(runtime);
    const rampPhysics = new SkiPhysics();
    const rampPose = createMutableSkierPose();
    const rampOutcome = createPhysicsStepOutcome();
    const rampIntent = createMutablePlayerIntent();
    const rampCtx = makeCtx(rampHarness, rampPools, rampSolver, 'skier_jackalope');
    try {
      rampPose.posX = 0;
      rampPose.posZ = 0;
      rampPose.posY = 0;
      rampPose.velX = 0;
      rampPose.velY = -38 * Math.sin(degToRad(14));
      rampPose.velZ = -38 * Math.cos(degToRad(14));
      rampPose.grounded = true;
      rampPose.contactWeight = 1;

      let launched = false;
      let checkedTicks = 0;
      let prevVelY = 0;
      const dragScale = rampCtx.skierDef.handling.dragScale;
      for (let i = 0; i < 60; i++) {
        const preVx = rampPose.velX;
        const preVy = rampPose.velY;
        const preVz = rampPose.velZ;
        rampPhysics.stepSkiing(FIXED_DT, rampIntent, rampPose, rampCtx, rampOutcome);
        if (rampOutcome.rampLaunched) {
          launched = true;
          prevVelY = rampPose.velY;
          expect(rampPose.contactWeight).toBe(0);
          continue;
        }
        if (launched) {
          if (rampPose.grounded) break;
          const postVyNoDrag = preVy - SKI_GRAVITY * FIXED_DT;
          const airSpd = Math.hypot(preVx, postVyNoDrag, preVz);
          const dragFactor = Math.exp(
            -(AIR_DRAG_LINEAR + AIR_DRAG_QUADRATIC * airSpd) * dragScale * FIXED_DT,
          );
          const expectedVy = postVyNoDrag * dragFactor;
          expect(rampPose.velY).toBeCloseTo(expectedVy, 2);
          expect(rampPose.contactWeight).toBe(0);
          prevVelY = rampPose.velY;
          checkedTicks++;
          if (checkedTicks >= 8) break;
        }
      }
      expect(launched).toBe(true);
      expect(checkedTicks).toBeGreaterThanOrEqual(5);
      expect(Number.isFinite(prevVelY)).toBe(true);
    } finally {
      rampSolver.dispose();
    }
  });

  it('breaks ski tracks above TRACK_MAX_CLEARANCE_M (0.22 m) even while widened contactWeight stays active', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const slopeTan = Math.tan(degToRad(12));
    const harness = createHarness({
      heightAt: (_x, z) => z * slopeTan,
      surfaceTypeAt: () => 'packed',
    });
    const pools = new EntityPools();
    const solver = new JoltContactSolver(runtime);
    const physics = new SkiPhysics();
    const pose = createMutableSkierPose();
    const outcome = createPhysicsStepOutcome();
    const intent = createMutablePlayerIntent();
    intent.brake = true;
    intent.brakeAmount = 1;
    const ctx = makeCtx(harness, pools, solver);
    try {
      pose.posX = 0;
      pose.posZ = 0;
      pose.posY = 0.30;
      pose.velX = 0;
      pose.velY = -20 * Math.sin(degToRad(12));
      pose.velZ = -20 * Math.cos(degToRad(12));
      pose.headingRad = 0;
      pose.grounded = false;
      pose.contactWeight = 0.5;
      // Tick 1 establishes live contactWeight after teleport reset; tick 2 applies partial-contact braking.
      physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
      physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);

      expect(pose.grounded).toBe(false);
      expect(pose.contactWeight).toBeGreaterThanOrEqual(0.30);
      expect(pose.posY - pose.groundY).toBeGreaterThan(0.22);
      expect(pose.brakeAmount).toBeGreaterThan(0);
      // Fresh SkiPhysics starts with wasTrackGrounded = true, so tick 1 may emit a single break sentinel (grounded === 0).
      let groundedSamples = 0;
      for (let i = 0; i < pools.skiTracks.count; i++) {
        const slot =
          (pools.skiTracks.head - pools.skiTracks.count + i + pools.skiTracks.capacity) %
          pools.skiTracks.capacity;
        if (pools.skiTracks.grounded[slot] === 1) groundedSamples++;
      }
      expect(groundedSamples).toBe(0);
    } finally {
      solver.dispose();
    }
  });

  it('compensates R = 0.55 m capsule slope hover so flat 45 deg ice and 60 deg groomed snow walls keep StickToFloor active and grounded', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const checkFlatSteepSlope = (
      slopeDeg: number,
      surfaceType: 'ice' | 'packed',
      speedMps: number,
    ) => {
      const slopeTan = Math.tan(degToRad(slopeDeg));
      const harness = createHarness({
        heightAt: (_x, z) => z * slopeTan,
        surfaceTypeAt: () => surfaceType,
        onPisteAt: () => true,
      });
      const pools = new EntityPools();
      const solver = new JoltContactSolver(runtime, {
        skierRadius: 0.55,
        skierHeight: 1.7,
      });
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const outcome = createPhysicsStepOutcome();
      const intent = createMutablePlayerIntent();
      const ctx = makeCtx(harness, pools, solver, 'skier_fox');

      const seenStickSteps: number[] = [];
      const origStep = solver.stepCharacter.bind(solver);
      solver.stepCharacter = (req, out) => {
        seenStickSteps.push(req.stickToFloorStepDownM);
        origStep(req, out);
      };

      const sinS = Math.sin(degToRad(slopeDeg));
      const cosS = Math.cos(degToRad(slopeDeg));
      const hoverM =
        solver.capsuleRadius * (1 / cosS - 1) + solver.capsulePadding / cosS;
      try {
        pose.posX = 0;
        pose.posZ = 0;
        pose.posY = hoverM;
        pose.velX = 0;
        pose.velY = -speedMps * sinS;
        pose.velZ = -speedMps * cosS;
        pose.headingRad = 0;
        pose.grounded = true;
        pose.contactWeight = 1;

        for (let i = 0; i < 12; i++) {
          physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
          expect(pose.grounded).toBe(true);
          expect(pose.contactWeight).toBe(1);
        }
        // StickToFloor must remain enabled across every tick (never falsely shut off by hover!)
        expect(seenStickSteps.length).toBe(12);
        for (const s of seenStickSteps) {
          expect(s).toBeGreaterThan(0);
        }
      } finally {
        solver.dispose();
      }
    };

    checkFlatSteepSlope(45, 'ice', 20);
    checkFlatSteepSlope(60, 'packed', 20);
  });
});
