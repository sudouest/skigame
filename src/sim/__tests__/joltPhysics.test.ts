import { describe, expect, it } from 'vitest';
import { getSkierDef } from '../../content/characters';
import {
  DEFAULT_GAMEPLAY_TUNING,
  resolveGameplayTuning,
  SKI_FEEL_TUNING,
} from '../../content/gameplayTuning';
import { FIXED_DT } from '../../core/fixedLoop';
import { degToRad } from '../../core/math';
import {
  createMountainSampleOut,
  createMutablePlayerIntent,
  createSpineFrameOut,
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
import {
  COS_MAX_CLIMBABLE_SLOPE,
  JoltContactSolver,
} from '../physics/joltContactSolver';
import { resolveDefaultPhysicsRuntime } from '../physics/joltRuntime';
import { createHeightPatchNormalOut } from '../physics/worldContactSolver';
import {
  computeDynamicMaxSlopeRad,
  createMutableSkierPose,
  createPhysicsStepOutcome,
  SkiPhysics,
  type PhysicsStepContext,
} from '../skiPhysics';
import { SkiSimulation } from '../skiSimulation';

interface AnalyticTerrainSpec {
  readonly heightAt: (x: number, z: number) => number;
  readonly surfaceTypeAt?: (x: number, z: number, normalY: number) => 'packed' | 'powder' | 'ice' | 'rock';
  readonly onPisteAt?: (x: number, z: number) => boolean;
}

/**
 * Deterministic analytic TerrainFieldView + SurfaceQueryView for exact physics invariant tests
 * (65 deg rock cliffs, 48 deg rock walls, flat-to-48 deg crests, isolated ramp wedges, solid wipeout tumbles).
 */
function createAnalyticHarness(spec: AnalyticTerrainSpec): {
  terrain: TerrainFieldView;
  surfaceQuery: SurfaceQueryView;
} {
  const eps = 0.25;
  const dirtyRects: TerrainDirtyRect[] = [];
  const stageIdTable = ['sunny-blue'];

  const evalNormal = (x: number, z: number): [number, number, number] => {
    const hL = spec.heightAt(x - eps, z);
    const hR = spec.heightAt(x + eps, z);
    const hD = spec.heightAt(x, z - eps);
    const hU = spec.heightAt(x, z + eps);
    const dhdx = (hR - hL) / (2 * eps);
    const dhdz = (hU - hD) / (2 * eps);
    const invLen = 1 / Math.hypot(dhdx, 1, dhdz);
    return [-dhdx * invLen, invLen, -dhdz * invLen];
  };

  const evaluateSample = (wx: number, wz: number, out: MountainSampleOut): MountainSampleOut => {
    const h = spec.heightAt(wx, wz);
    const [nx, ny, nz] = evalNormal(wx, wz);
    const onPiste = spec.onPisteAt ? spec.onPisteAt(wx, wz) : true;
    const sType = spec.surfaceTypeAt
      ? spec.surfaceTypeAt(wx, wz, ny)
      : ny < 0.72
        ? 'rock'
        : 'packed';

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
    stageIdTable,
    ackDirtyRects() {},
    collectSpinesInBounds(_minX: number, _maxX: number, _minZ: number, _maxZ: number, _padM: number, outSpines: SpineView[]) {
      outSpines.length = 0;
    },
    evaluateHeight(wx: number, wz: number): number {
      return spec.heightAt(wx, wz);
    },
    evaluateColumn(wx: number, wz: number, out: MountainColumnOut): MountainColumnOut {
      const s = evaluateSample(wx, wz, createMountainSampleOut());
      Object.assign(out, s);
      return out;
    },
    evaluate(wx: number, wz: number, out: MountainSampleOut): MountainSampleOut {
      return evaluateSample(wx, wz, out);
    },
    evaluateSample(wx: number, wz: number, out: MountainSampleOut): MountainSampleOut {
      return evaluateSample(wx, wz, out);
    },
    sampleColumnGrid(
      originAbsX: number,
      originAbsZ: number,
      cols: number,
      rows: number,
      stepM: number,
      blockOriginY: number,
      out: TerrainGridSampleOut,
    ): void {
      for (let r = 0; r < rows; r++) {
        const wz = originAbsZ + r * stepM;
        const rowOff = r * cols;
        for (let c = 0; c < cols; c++) {
          const wx = originAbsX + c * stepM;
          const idx = rowOff + c;
          const h = spec.heightAt(wx, wz);
          const [nx, ny, nz] = evalNormal(wx, wz);
          out.heights[idx] = h - blockOriginY;
          out.macroY[idx] = h - blockOriginY;
          out.normals[idx * 3] = nx;
          out.normals[idx * 3 + 1] = ny;
          out.normals[idx * 3 + 2] = nz;
          out.pisteWeight[idx] = 1;
        }
      }
    },
  };

  const sampleScratch = createMountainSampleOut();
  const surfaceQuery: SurfaceQueryView = {
    evaluateHeight: (wx: number, wz: number) => spec.heightAt(wx, wz),
    sampleSurface(posX: number, posZ: number, _hSeg: number, _hS: number, out: SurfaceSample): SurfaceSample {
      const m = evaluateSample(posX, posZ, sampleScratch);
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

describe('Jolt Physics WASM (M3) — Zero-Leak, 3D Dynamics, Ramps, Crests & Solid Wipeouts', () => {
  it('enforces exact 0-byte WASM memory leak across multi-cycle create/simulate/reset/dispose', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    expect(runtime).not.toBeNull();
    expect(runtime.getActiveWorldSlotCount()).toBe(0);

    // Warm up one complete simulation pass so Jolt's internal BroadPhase/BodyManager high-water-mark settles
    const intent = createMutablePlayerIntent();
    const runCycleBatch = (): void => {
      for (let cycle = 0; cycle < 6; cycle++) {
        const sim = new SkiSimulation({
          seed: 1000 + cycle,
          startStageId: cycle % 2 === 0 ? 'icy-black' : 'sunny-blue',
          physicsRuntime: runtime,
        });
        for (let t = 0; t < 180; t++) {
          sim.savePreviousPoses();
          sim.step(FIXED_DT, intent);
        }
        sim.reset(2000 + cycle);
        for (let t = 0; t < 120; t++) {
          sim.savePreviousPoses();
          sim.step(FIXED_DT, intent);
        }
        sim.dispose();
      }
    };
    runCycleBatch();
    expect(runtime.getActiveWorldSlotCount()).toBe(0);

    const freeBefore = runtime.getFreeMemory();

    // Run 6 full create -> simulate -> reset -> simulate -> dispose cycles and verify exact 0 B delta!
    runCycleBatch();

    const freeAfter = runtime.getFreeMemory();
    expect(runtime.getActiveWorldSlotCount()).toBe(0);
    expect(freeBefore - freeAfter).toBe(0);
  });

  it('rejects >52 deg cliff wall-climbing at 30 m/s, conserves energy, and gates wall impact tiers', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const skierDef = getSkierDef('skier_fox')!;
    // Flat floor for z >= -6, then a steep 65 deg rock cliff rising toward -Z
    const wallSlope = Math.tan(degToRad(65)); // ~2.1445 -> ny = cos(65 deg) = 0.4226 < 0.6157
    const { terrain, surfaceQuery } = createAnalyticHarness({
      heightAt: (_x, z) => (z < -6 ? (-6 - z) * wallSlope : 0),
      surfaceTypeAt: (_x, _z, ny) => (ny < 0.72 ? 'rock' : 'packed'),
    });

    const pools = new EntityPools();
    const solver = new JoltContactSolver(runtime, {
      skierRadius: skierDef.stats.collisionRadius,
      skierHeight: skierDef.stats.skierHeight,
    });
    const physics = new SkiPhysics();
    const pose = createMutableSkierPose();
    const surface = createSurfaceSample();
    const intent = createMutablePlayerIntent();
    const outcome = createPhysicsStepOutcome();

    const ctx: PhysicsStepContext = {
      skierDef,
      surfaceQuery,
      terrain,
      pools,
      contactSolver: solver,
      surface,
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
    };

    try {
      // 1. Direct 30 m/s hit into 65 deg cliff: NEVER climbs wall, NEVER creates free vertical KE, triggers wall_crash
      pose.posX = 0;
      pose.posY = 0;
      pose.posZ = -2;
      pose.velX = 0;
      pose.velY = 0;
      pose.velZ = -30;
      pose.headingRad = 0;
      pose.grounded = true;
      physics.reset();
      solver.reset();

      let sawWallCrash = false;
      let maxHeightClimbed = 0;
      let maxUpwardVelY = 0;
      for (let t = 0; t < 45; t++) {
        const preSpeed = Math.hypot(pose.velX, pose.velY, pose.velZ);
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        const postSpeed = Math.hypot(pose.velX, pose.velY, pose.velZ);
        if (outcome.wallImpactKind === 'wall_crash') {
          sawWallCrash = true;
        }
        // Hard climbability invariant: never grounded on >52 deg wall
        if (surface.normalY < COS_MAX_CLIMBABLE_SLOPE) {
          expect(pose.grounded).toBe(false);
        }
        // Never creates free kinetic energy on wall collision
        if (pose.posZ < -5.0) {
          expect(postSpeed).toBeLessThanOrEqual(preSpeed + 0.5);
        }
        if (pose.posY > maxHeightClimbed) maxHeightClimbed = pose.posY;
        if (pose.velY > maxUpwardVelY) maxUpwardVelY = pose.velY;
      }

      expect(sawWallCrash).toBe(true);
      expect(maxHeightClimbed).toBeLessThan(1.0);
      expect(maxUpwardVelY).toBeLessThan(1.0);
      expect(pose.posZ).toBeGreaterThan(-7.5); // Blocked at cliff base, did NOT climb up the cliff!

      // 2. Glancing < 13 m/s hit into 65 deg cliff: deflects without triggering wall_scrape or wall_crash
      pose.posX = 0;
      pose.posY = 0;
      pose.posZ = -4.5;
      pose.velX = 12;
      pose.velY = 0;
      pose.velZ = -8; // closing normal speed ~8*sin(65) = 7.25 m/s < 13 m/s
      pose.headingRad = -Math.atan2(12, 8);
      pose.grounded = true;
      physics.reset();
      solver.reset();

      let sawGlancingPenalty = false;
      for (let t = 0; t < 25; t++) {
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        if (outcome.wallImpactKind !== 'none') sawGlancingPenalty = true;
      }
      expect(sawGlancingPenalty).toBe(false);
    } finally {
      solver.dispose();
    }

    // 3. Off-grid 65 deg cliff at z = -5 (off 2m lattice!) at 30 m/s: MUST NOT ramp or climb!
    const offGridHarness = createAnalyticHarness({
      heightAt: (_x, z) => (z < -5 ? (-5 - z) * wallSlope : 0),
      surfaceTypeAt: (_x, _z, ny) => (ny < 0.72 ? 'rock' : 'packed'),
    });
    const solverOffGrid = new JoltContactSolver(runtime, {
      skierRadius: skierDef.stats.collisionRadius,
      skierHeight: skierDef.stats.skierHeight,
    });
    const physicsOffGrid = new SkiPhysics();
    const ctxOffGrid: PhysicsStepContext = {
      skierDef,
      surfaceQuery: offGridHarness.surfaceQuery,
      terrain: offGridHarness.terrain,
      pools,
      contactSolver: solverOffGrid,
      surface: createSurfaceSample(),
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
    };
    try {
      pose.posX = 0;
      pose.posY = 0;
      pose.posZ = -1;
      pose.velX = 0;
      pose.velY = 0;
      pose.velZ = -30;
      pose.headingRad = 0;
      pose.grounded = true;
      let sawOffGridCrash = false;
      let maxOffGridY = 0;
      let maxOffGridVy = 0;
      for (let t = 0; t < 40; t++) {
        physicsOffGrid.stepSkiing(FIXED_DT, intent, pose, ctxOffGrid, outcome);
        if (outcome.wallImpactKind === 'wall_crash') sawOffGridCrash = true;
        if (pose.posY > maxOffGridY) maxOffGridY = pose.posY;
        if (pose.velY > maxOffGridVy) maxOffGridVy = pose.velY;
      }
      expect(sawOffGridCrash).toBe(true);
      expect(maxOffGridY).toBeLessThan(1.0);
      expect(maxOffGridVy).toBeLessThan(2.5);
    } finally {
      solverOffGrid.dispose();
    }

    // 4. 55 deg DIAGONAL cliff ((x + z) / sqrt(2) < -6) at 30 m/s: 2D gradient catches it & ZERO crease launch!
    const diagSlope = Math.tan(degToRad(55));
    const invSqrt2 = Math.SQRT1_2;
    const diagHarness = createAnalyticHarness({
      heightAt: (x, z) => {
        const d = (x + z) * invSqrt2;
        return d < -6 ? (-6 - d) * diagSlope : 0;
      },
      surfaceTypeAt: (_x, _z, ny) => (ny < 0.72 ? 'rock' : 'packed'),
    });
    const solverDiag = new JoltContactSolver(runtime, {
      skierRadius: skierDef.stats.collisionRadius,
      skierHeight: skierDef.stats.skierHeight,
    });
    const physicsDiag = new SkiPhysics();
    const ctxDiag: PhysicsStepContext = {
      skierDef,
      surfaceQuery: diagHarness.surfaceQuery,
      terrain: diagHarness.terrain,
      pools,
      contactSolver: solverDiag,
      surface: createSurfaceSample(),
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
    };
    try {
      pose.posX = -1.5;
      pose.posY = 0;
      pose.posZ = -1.5;
      pose.velX = -30 * invSqrt2;
      pose.velY = 0;
      pose.velZ = -30 * invSqrt2;
      pose.headingRad = Math.PI * 0.25;
      pose.grounded = true;
      let sawDiagCrash = false;
      let maxDiagY = 0;
      let maxDiagVy = 0;
      for (let t = 0; t < 40; t++) {
        physicsDiag.stepSkiing(FIXED_DT, intent, pose, ctxDiag, outcome);
        if (outcome.wallImpactKind === 'wall_crash') sawDiagCrash = true;
        if (pose.posY > maxDiagY) maxDiagY = pose.posY;
        if (pose.velY > maxDiagVy) maxDiagVy = pose.velY;
      }
      expect(sawDiagCrash).toBe(true);
      expect(maxDiagY).toBeLessThan(1.0);
      expect(maxDiagVy).toBeLessThan(2.5);
    } finally {
      solverDiag.dispose();
    }
  });

  it('maintains <= 5 cm Jolt heightfield parity against MountainField across powder-bowl, icy-black, blizzard-ridge, and fork IslandDivider', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const out = { valid: false, normalX: 0, normalY: 1, normalZ: 0, heightY: 0 };
    const intent = createMutablePlayerIntent();
    const frameOut = createSpineFrameOut();

    for (const stageId of ['powder-bowl', 'icy-black', 'blizzard-ridge'] as const) {
      const sim = new SkiSimulation({ seed: 2026, startStageId: stageId, physicsRuntime: runtime });
      // Advance 60 ticks so skier moves onto live slope & rolling heightfield updates
      for (let t = 0; t < 60; t++) {
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
      }
      const st = sim.getState();
      const mf = st.mountainField;
      const internals = sim as unknown as {
        contactSolver: JoltContactSolver;
        pools: EntityPools;
      };
      const solver = internals.contactSolver;
      const sx = st.currSkier.posX;
      const sz = st.currSkier.posZ;

      let maxErrM = 0;
      for (let dz = -5; dz <= 5; dz += 0.5) {
        for (let dx = -5; dx <= 5; dx += 0.5) {
          const wx = sx + dx;
          const wz = sz + dz;
          solver.samplePatchNormal(wx, wz, out);
          if (!out.valid) continue;
          const exactH = mf.evaluateHeight(wx, wz);
          const err = Math.abs(out.heightY - exactH);
          if (err > maxErrM) maxErrM = err;
        }
      }
      expect(maxErrM).toBeLessThanOrEqual(0.05);

      // Also verify <= 5 cm parity right across the fork V-wedge / IslandDivider
      const seg = st.trailWindow.curr;
      seg.sampleSpineFrame(Math.max(0, seg.length - 6), frameOut);
      const divY = mf.evaluateHeight(frameOut.posX, frameOut.posZ);
      solver.syncWorld(frameOut.posX, divY, frameOut.posZ, FIXED_DT, mf, internals.pools, true);
      let maxDivErrM = 0;
      for (let dz = -5; dz <= 5; dz += 0.5) {
        for (let dx = -5; dx <= 5; dx += 0.5) {
          const wx = frameOut.posX + dx;
          const wz = frameOut.posZ + dz;
          solver.samplePatchNormal(wx, wz, out);
          if (!out.valid) continue;
          const exactH = mf.evaluateHeight(wx, wz);
          const err = Math.abs(out.heightY - exactH);
          if (err > maxDivErrM) maxDivErrM = err;
        }
      }
      expect(maxDivErrM).toBeLessThanOrEqual(0.05);
      sim.dispose();
    }
  });

  it('enforces energy-conserving carving, zero uphill poling, and high rock drag on 48 deg rock slopes', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const skierDef = getSkierDef('skier_fox')!;

    // 1. 20 deg uphill snow slope (rising along -Z):
    //    (a) With poleMaxAccelMps2 = 0, carving uphill strictly dissipates energy (zero uphill carve pumping)
    const upSlope = Math.tan(degToRad(20));
    const uphillHarness = createAnalyticHarness({
      heightAt: (_x, z) => -z * upSlope,
      surfaceTypeAt: () => 'packed',
    });
    const pools = new EntityPools();
    const solverUp = new JoltContactSolver(runtime);
    const physicsUpNoPole = new SkiPhysics({ ...SKI_FEEL_TUNING, poleMaxAccelMps2: 0 });
    const poseUp = createMutableSkierPose();
    const surfUp = createSurfaceSample();
    const outcome = createPhysicsStepOutcome();
    const ctxUp: PhysicsStepContext = {
      skierDef,
      surfaceQuery: uphillHarness.surfaceQuery,
      terrain: uphillHarness.terrain,
      pools,
      contactSolver: solverUp,
      surface: surfUp,
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
    };

    try {
      poseUp.posX = 0;
      poseUp.posY = 0;
      poseUp.posZ = 0;
      poseUp.headingRad = 0; // faces -Z (uphill!)
      poseUp.velX = 4.0;
      poseUp.velY = 4.0 * Math.sin(degToRad(20));
      poseUp.velZ = -4.0 * Math.cos(degToRad(20));
      poseUp.grounded = true;

      const carveIntent = createMutablePlayerIntent();
      carveIntent.steer = 0.6;
      const startSpeed = Math.hypot(poseUp.velX, poseUp.velY, poseUp.velZ);
      let prevForwardSpeed = 4.0;
      for (let t = 0; t < 35; t++) {
        physicsUpNoPole.stepSkiing(FIXED_DT, carveIntent, poseUp, ctxUp, outcome);
        const speedNow = Math.hypot(poseUp.velX, poseUp.velY, poseUp.velZ);
        expect(speedNow).toBeLessThanOrEqual(startSpeed + 0.05);
        // Velocity along uphill -Z strictly decreases under gravity + drag (zero uphill carve pumping)
        const upComponent = -poseUp.velZ;
        expect(upComponent).toBeLessThanOrEqual(prevForwardSpeed + 0.05);
        prevForwardSpeed = upComponent;
      }
      expect(-poseUp.velZ).toBeLessThan(1.0);

      // (b) With default poleMaxAccelMps2, straight uphill on 20 deg activates poling,
      //     yet still slows monotonically to a stop and transitions into walking
      const physicsUp = new SkiPhysics();
      poseUp.posX = 0;
      poseUp.posY = 0;
      poseUp.posZ = 0;
      poseUp.headingRad = 0;
      poseUp.velX = 0;
      poseUp.velY = 4.0 * Math.sin(degToRad(20));
      poseUp.velZ = -4.0 * Math.cos(degToRad(20));
      poseUp.grounded = true;
      poseUp.walking = false;
      poseUp.walkPhaseRad = 0;
      poseUp.poling = false;
      poseUp.polingPhaseRad = 0;
      solverUp.reset();

      const neutralIntent = createMutablePlayerIntent();
      let sawPoling = false;
      let enteredWalk = false;
      let prevUpSpeed = 4.0;
      for (let t = 0; t < 180; t++) {
        physicsUp.stepSkiing(FIXED_DT, neutralIntent, poseUp, ctxUp, outcome);
        if (poseUp.poling) sawPoling = true;
        if (!poseUp.walking) {
          const upComponent = -poseUp.velZ;
          expect(upComponent).toBeLessThanOrEqual(prevUpSpeed + 0.05);
          prevUpSpeed = upComponent;
        } else {
          enteredWalk = true;
          expect(poseUp.poling).toBe(false);
          break;
        }
      }
      expect(sawPoling).toBe(true);
      expect(enteredWalk).toBe(true);
    } finally {
      solverUp.dispose();
    }

    // 2. 48 deg rock slope: high rock drag slows uphill climb cleanly
    const rockSlope = Math.tan(degToRad(48)); // ny = cos(48 deg) = 0.669 < 0.72 -> 'rock'
    const rockHarness = createAnalyticHarness({
      heightAt: (_x, z) => -z * rockSlope,
      surfaceTypeAt: () => 'rock',
      onPisteAt: () => false,
    });
    const solverRock = new JoltContactSolver(runtime);
    const physicsRock = new SkiPhysics();
    const poseRock = createMutableSkierPose();
    const surfRock = createSurfaceSample();
    const ctxRock: PhysicsStepContext = {
      skierDef,
      surfaceQuery: rockHarness.surfaceQuery,
      terrain: rockHarness.terrain,
      pools,
      contactSolver: solverRock,
      surface: surfRock,
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
    };

    try {
      poseRock.posX = 0;
      poseRock.posY = 0;
      poseRock.posZ = 0;
      poseRock.headingRad = 0;
      poseRock.velX = 0;
      poseRock.velY = 8 * Math.sin(degToRad(48));
      poseRock.velZ = -8 * Math.cos(degToRad(48));
      poseRock.grounded = true;

      const neutralIntent = createMutablePlayerIntent();
      let maxClearanceOnRock = 0;
      for (let t = 0; t < 20; t++) {
        physicsRock.stepSkiing(FIXED_DT, neutralIntent, poseRock, ctxRock, outcome);
        const clr = poseRock.posY - poseRock.groundY;
        if (clr > maxClearanceOnRock) maxClearanceOnRock = clr;
      }
      // High rock friction + uphill gravity slows climb and stays grounded
      expect(-poseRock.velZ).toBeLessThan(2.0);
      expect(maxClearanceOnRock).toBeLessThan(0.25);
    } finally {
      solverRock.dispose();
    }

    // 3. 9 deg powder-bowl carving stays lively (does not dead-stop!)
    const simPowder = new SkiSimulation({ seed: 42, startStageId: 'powder-bowl', physicsRuntime: runtime });
    const powderPools = (simPowder as unknown as { pools: EntityPools }).pools;
    powderPools.hazards.count = 0;
    powderPools.creatures.count = 0;
    powderPools.structures.count = 0;
    const pIntent = createMutablePlayerIntent();
    for (let t = 0; t < 180; t++) {
      pIntent.steer = Math.sin(t * 0.08) * 0.65;
      simPowder.savePreviousPoses();
      simPowder.step(FIXED_DT, pIntent);
    }
    expect(simPowder.getState().currSkier.speed).toBeGreaterThan(10);
    simPowder.dispose();
  });

  it('simulates 3D ConvexHull ramp wedge: clean launch, airborne mid-ramp landing, side/back deflection, and safe high-speed icy-black lip launch', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const skierDef = getSkierDef('skier_fox')!;
    const slopePitchRad = -degToRad(14);
    const slopeTan = Math.tan(degToRad(14));
    const { terrain, surfaceQuery } = createAnalyticHarness({
      heightAt: (_x, z) => z * slopeTan, // drops downhill along -Z
      surfaceTypeAt: () => 'packed',
    });

    const pools = new EntityPools();
    // Place standard 4.2 x 6.5 x 1.35 m ramp at (0, groundY, -10) facing -Z
    const rampZ = -10;
    const rampY = rampZ * slopeTan;
    pools.ramps.add('ski_ramp_standard', 1, 0, rampY, rampZ, 0, slopePitchRad, 4.2, 6.5, 1.35, 18);

    const solver = new JoltContactSolver(runtime);
    const physics = new SkiPhysics();
    const pose = createMutableSkierPose();
    const surf = createSurfaceSample();
    const outcome = createPhysicsStepOutcome();
    const intent = createMutablePlayerIntent();
    const ctx: PhysicsStepContext = {
      skierDef,
      surfaceQuery,
      terrain,
      pools,
      contactSolver: solver,
      surface: surf,
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
    };

    try {
      // 1. Clean deck ride -> lip launch
      pose.posX = 0;
      pose.posZ = -3.0;
      pose.posY = pose.posZ * slopeTan;
      pose.headingRad = 0;
      pose.velX = 0;
      pose.velY = 22 * Math.sin(slopePitchRad);
      pose.velZ = -22 * Math.cos(slopePitchRad);
      pose.grounded = true;
      physics.reset();
      solver.reset();

      let maxClearance = 0;
      let sawLaunch = false;
      for (let t = 0; t < 75; t++) {
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        if (outcome.rampLaunched) sawLaunch = true;
        const clr = pose.posY - pose.groundY;
        if (clr > maxClearance) maxClearance = clr;
      }
      expect(sawLaunch).toBe(true);
      expect(maxClearance).toBeGreaterThan(2.2);

      // 2. Airborne mid-ramp landing -> lands cleanly onto sloped deck and launches off lip
      pose.posX = 0;
      pose.posZ = -7.8;
      pose.posY = pose.posZ * slopeTan + 1.8;
      pose.headingRad = 0;
      pose.velX = 0;
      pose.velY = -5.0;
      pose.velZ = -18.0;
      pose.grounded = false;
      physics.reset();
      solver.reset();

      let landedOnRampAndLaunched = false;
      for (let t = 0; t < 75; t++) {
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        if (outcome.rampLaunched) landedOnRampAndLaunched = true;
      }
      expect(landedOnRampAndLaunched).toBe(true);

      // 3. Side face deflection: skiing sideways into the vertical x = +2.1m side wall deflects & never ghosts through
      pose.posX = 3.4;
      pose.posZ = -11.5;
      pose.posY = pose.posZ * slopeTan;
      pose.headingRad = Math.PI * 0.5; // faces -X into ramp right side wall
      pose.velX = -10;
      pose.velY = 0;
      pose.velZ = 0;
      pose.grounded = true;
      physics.reset();
      solver.reset();

      let ghostedInside = false;
      let sideLaunched = false;
      for (let t = 0; t < 20; t++) {
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        if (outcome.rampLaunched) sideLaunched = true;
        if (pose.posX < 1.8 && pose.posY < pose.groundY + 0.5) ghostedInside = true;
      }
      expect(ghostedInside).toBe(false);
      expect(sideLaunched).toBe(false);

      // 4. Back face deflection: skiing backward (+Z) into vertical front kicker wall at z = -13.25m deflects cleanly
      pose.posX = 0;
      pose.posZ = -15.0;
      pose.posY = pose.posZ * slopeTan;
      pose.headingRad = Math.PI; // faces +Z
      pose.velX = 0;
      pose.velY = 0;
      pose.velZ = 10;
      pose.grounded = true;
      physics.reset();
      solver.reset();

      let passedBackWall = false;
      for (let t = 0; t < 20; t++) {
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        if (pose.posZ > -13.0 && pose.posY < pose.groundY + 0.6) passedBackWall = true;
      }
      expect(passedBackWall).toBe(false);
    } finally {
      solver.dispose();
    }

    // 5. High-speed icy-black ramp lip launch survives on-piste landing without self-wipeout!
    const steepPitch = -degToRad(28);
    const steepTan = Math.tan(degToRad(28));
    const icyHarness = createAnalyticHarness({
      heightAt: (_x, z) => z * steepTan,
      surfaceTypeAt: () => 'packed',
      onPisteAt: () => true,
    });
    const icyPools = new EntityPools();
    icyPools.ramps.add('ski_ramp_standard', 1, 0, -10 * steepTan, -10, 0, steepPitch, 4.2, 6.5, 1.35, 18);
    const icySolver = new JoltContactSolver(runtime);
    const icyPhysics = new SkiPhysics();
    const icyPose = createMutableSkierPose();
    const icySurf = createSurfaceSample();
    const icyCtx: PhysicsStepContext = {
      skierDef,
      surfaceQuery: icyHarness.surfaceQuery,
      terrain: icyHarness.terrain,
      pools: icyPools,
      contactSolver: icySolver,
      surface: icySurf,
      ramps: icyPools.ramps,
      skiTracks: icyPools.skiTracks,
      invulnerable: false,
    };

    try {
      icyPose.posX = 0;
      icyPose.posZ = -4.0;
      icyPose.posY = icyPose.posZ * steepTan;
      icyPose.headingRad = 0;
      icyPose.velX = 0;
      icyPose.velY = 33 * Math.sin(steepPitch);
      icyPose.velZ = -33 * Math.cos(steepPitch);
      icyPose.grounded = true;

      let peakAir = 0;
      let sawSelfWipeout = false;
      let landedAgain = false;
      for (let t = 0; t < 160; t++) {
        icyPhysics.stepSkiing(FIXED_DT, intent, icyPose, icyCtx, outcome);
        const clr = icyPose.posY - icyPose.groundY;
        if (clr > peakAir) peakAir = clr;
        if (outcome.landingImpactKind === 'hard_landing_wipeout') {
          sawSelfWipeout = true;
        }
        if (peakAir > 2.5 && icyPose.grounded) {
          landedAgain = true;
          break;
        }
      }
      expect(peakAir).toBeGreaterThan(2.5);
      expect(landedAgain).toBe(true);
      expect(sawSelfWipeout).toBe(false);
    } finally {
      icySolver.dispose();
    }

    // 6. Variable ramp angles: Gentle < Standard < Steep peak airtime at 22 m/s,
    //    plus high-speed (33 m/s) icy-black Steep ramp lip launch lands without self-wipeout!
    const runRampPreset = (
      rampDef: { id: string; width: number; length: number; height: number; lipPitchBoostDeg: number },
      speedMps: number,
      slopeDeg: number,
      startX = 0,
      headingOffsetRad = 0,
    ): { maxAir: number; launched: boolean; wipeout: boolean; landed: boolean } => {
      const pRad = -degToRad(slopeDeg);
      const pTan = Math.tan(degToRad(slopeDeg));
      const harness = createAnalyticHarness({
        heightAt: (_x, z) => z * pTan,
        surfaceTypeAt: () => 'packed',
        onPisteAt: () => true,
      });
      const rPools = new EntityPools();
      rPools.ramps.add(
        rampDef.id,
        1,
        0,
        -10 * pTan,
        -10,
        0,
        pRad,
        rampDef.width,
        rampDef.length,
        rampDef.height,
        rampDef.lipPitchBoostDeg,
      );
      const rSolver = new JoltContactSolver(runtime);
      const rPhysics = new SkiPhysics();
      const rPose = createMutableSkierPose();
      const rSurf = createSurfaceSample();
      const rOutcome = createPhysicsStepOutcome();
      const rIntent = createMutablePlayerIntent();
      const rCtx: PhysicsStepContext = {
        skierDef,
        surfaceQuery: harness.surfaceQuery,
        terrain: harness.terrain,
        pools: rPools,
        contactSolver: rSolver,
        surface: rSurf,
        ramps: rPools.ramps,
        skiTracks: rPools.skiTracks,
        invulnerable: false,
      };
      try {
        rPose.posX = startX;
        rPose.posZ = startX !== 0 ? -6.2 : -3.0;
        rPose.posY = rPose.posZ * pTan;
        rPose.headingRad = headingOffsetRad;
        const sinH = Math.sin(headingOffsetRad);
        const cosH = Math.cos(headingOffsetRad);
        rPose.velX = -speedMps * sinH * Math.cos(pRad);
        rPose.velY = speedMps * Math.sin(pRad);
        rPose.velZ = -speedMps * cosH * Math.cos(pRad);
        rPose.grounded = true;

        let maxAir = 0;
        let launched = false;
        let wipeout = false;
        let landed = false;
        let postLaunchAirTicks = 0;
        for (let t = 0; t < 240; t++) {
          rPhysics.stepSkiing(FIXED_DT, rIntent, rPose, rCtx, rOutcome);
          if (rOutcome.rampLaunched) launched = true;
          if (rOutcome.landingImpactKind === 'hard_landing_wipeout') wipeout = true;
          const clr = rPose.posY - rPose.groundY;
          if (clr > maxAir) maxAir = clr;
          if (launched && !rPose.grounded) {
            postLaunchAirTicks++;
          } else if (postLaunchAirTicks >= 3 && rPose.grounded) {
            landed = true;
            break;
          }
        }
        return { maxAir, launched, wipeout, landed };
      } finally {
        rSolver.dispose();
      }
    };

    const gentleRun = runRampPreset(
      { id: 'ski_ramp_gentle', width: 4.4, length: 6.8, height: 0.95, lipPitchBoostDeg: 12 },
      22,
      14,
    );
    const standardRun = runRampPreset(
      { id: 'ski_ramp_standard', width: 4.2, length: 6.5, height: 1.35, lipPitchBoostDeg: 18 },
      22,
      14,
    );
    const steepRun = runRampPreset(
      { id: 'ski_ramp_steep', width: 4.0, length: 6.0, height: 2.25, lipPitchBoostDeg: 25 },
      22,
      14,
    );
    expect(gentleRun.launched).toBe(true);
    expect(standardRun.launched).toBe(true);
    expect(steepRun.launched).toBe(true);
    expect(gentleRun.maxAir).toBeLessThan(standardRun.maxAir);
    expect(standardRun.maxAir).toBeLessThan(steepRun.maxAir);

    // Natural high-speed (33 m/s, 28 deg) lip launches preserve hierarchy without self-wipeout
    const gentleHigh = runRampPreset(
      { id: 'ski_ramp_gentle', width: 4.4, length: 6.8, height: 0.95, lipPitchBoostDeg: 12 },
      33,
      28,
    );
    const standardHigh = runRampPreset(
      { id: 'ski_ramp_standard', width: 4.2, length: 6.5, height: 1.35, lipPitchBoostDeg: 18 },
      33,
      28,
    );
    const steepHigh = runRampPreset(
      { id: 'ski_ramp_steep', width: 4.0, length: 6.0, height: 2.25, lipPitchBoostDeg: 25 },
      33,
      28,
    );
    expect(gentleHigh.launched).toBe(true);
    expect(standardHigh.launched).toBe(true);
    expect(steepHigh.launched).toBe(true);
    expect(gentleHigh.maxAir).toBeLessThan(standardHigh.maxAir);
    expect(standardHigh.maxAir).toBeLessThan(steepHigh.maxAir);
    expect(steepHigh.maxAir).toBeGreaterThan(3.0);
    expect(steepHigh.landed).toBe(true);
    expect(steepHigh.wipeout).toBe(false);

    // Side-rail exit on front deck of steep ramp must not fire full kicker launch
    const sideExit = runRampPreset(
      { id: 'ski_ramp_steep', width: 4.0, length: 6.0, height: 2.25, lipPitchBoostDeg: 25 },
      18,
      14,
      1.0,
      -0.35,
    );
    expect(sideExit.launched).toBe(false);
  });

  it('detaches unconditionally over steep convex crests at slow speed (< 13 m/s) and deflects solid 3D wipeout tumbles off boulders', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const skierDef = getSkierDef('skier_fox')!;

    // 1. Sharp convex crest: 5 deg mild lead-in (z >= -6), dropping to 48 deg steep slope (z < -6)
    const leadTan = Math.tan(degToRad(5));
    const dropTan = Math.tan(degToRad(48));
    const crestHarness = createAnalyticHarness({
      heightAt: (_x, z) => (z >= -6 ? z * leadTan : -6 * leadTan + (z + 6) * dropTan),
      surfaceTypeAt: () => 'packed',
    });

    const pools = new EntityPools();
    const solver = new JoltContactSolver(runtime);
    const physics = new SkiPhysics();
    const pose = createMutableSkierPose();
    const surf = createSurfaceSample();
    const outcome = createPhysicsStepOutcome();
    const intent = createMutablePlayerIntent();
    const ctx: PhysicsStepContext = {
      skierDef,
      surfaceQuery: crestHarness.surfaceQuery,
      terrain: crestHarness.terrain,
      pools,
      contactSolver: solver,
      surface: surf,
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
    };

    try {
      // Approach crest at SLOW speed (9.5 m/s < 13 m/s legacy threshold!)
      pose.posX = 0;
      pose.posZ = -3.0;
      pose.posY = crestHarness.terrain.evaluateHeight(0, -3.0);
      pose.headingRad = 0;
      pose.velX = 0;
      pose.velY = -9.5 * Math.sin(degToRad(5));
      pose.velZ = -9.5 * Math.cos(degToRad(5));
      pose.grounded = true;

      let sawAirborne = false;
      let maxCrestClearance = 0;
      for (let t = 0; t < 45; t++) {
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        const clr = pose.posY - pose.groundY;
        if (clr > maxCrestClearance) maxCrestClearance = clr;
        if (!pose.grounded && clr > 0.2) sawAirborne = true;
      }
      expect(sawAirborne).toBe(true);
      expect(maxCrestClearance).toBeGreaterThan(0.35);
    } finally {
      solver.dispose();
    }

    // 2. Solid 3D wipeout tumble: slides downhill (never uphill) and physically deflects off a solid boulder
    const slopeTan = Math.tan(degToRad(22));
    const tumbleHarness = createAnalyticHarness({
      heightAt: (_x, z) => z * slopeTan,
      surfaceTypeAt: () => 'packed',
    });
    const tumblePools = new EntityPools();
    const boulderZ = -7.0;
    const boulderY = boulderZ * slopeTan;
    tumblePools.hazards.add(
      'boulder_large',
      1,
      0.35, // slightly off-center so tumbling skier deflects sideways around solid granite boulder
      boulderY,
      boulderZ,
      0,
      Math.cos(degToRad(22)),
      -Math.sin(degToRad(22)),
      0,
      1.0,
      1.85,
      2.35,
      true,
    );
    const tumbleSolver = new JoltContactSolver(runtime);
    const tumblePhysics = new SkiPhysics();
    const tumblePose = createMutableSkierPose();
    const tumbleSurf = createSurfaceSample();
    const tumbleCtx: PhysicsStepContext = {
      skierDef,
      surfaceQuery: tumbleHarness.surfaceQuery,
      terrain: tumbleHarness.terrain,
      pools: tumblePools,
      contactSolver: tumbleSolver,
      surface: tumbleSurf,
      ramps: tumblePools.ramps,
      skiTracks: tumblePools.skiTracks,
      invulnerable: true,
    };

    try {
      tumblePose.posX = 0;
      tumblePose.posZ = -2.0;
      tumblePose.posY = -2.0 * slopeTan;
      tumblePose.velX = 0;
      tumblePose.velY = -16 * Math.sin(degToRad(22));
      tumblePose.velZ = -16 * Math.cos(degToRad(22));
      tumblePose.grounded = true;

      let minDistToBoulderCenter = Infinity;
      for (let t = 0; t < 60; t++) {
        tumblePhysics.stepWipeout(FIXED_DT, tumblePose, tumbleCtx);
        const d = Math.hypot(tumblePose.posX - 0.35, tumblePose.posZ - boulderZ);
        if (d < minDistToBoulderCenter) minDistToBoulderCenter = d;
      }

      // Tumbling skier NEVER ghosted inside the 1.85m solid boulder and decelerated via tumble friction
      expect(minDistToBoulderCenter).toBeGreaterThan(1.75);
      expect(tumblePose.speed).toBeLessThan(8.0);
    } finally {
      tumbleSolver.dispose();
    }
  });

  it('refreshes heightfield patch on overlapping dirtyRects after ackDirtyRects() resets dirtyRects.length to 0', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    let baseElevation = 0;
    const dirtyRects: TerrainDirtyRect[] = [];
    let fieldRevision = 1;

    const baseHarness = createAnalyticHarness({
      heightAt: () => baseElevation,
      surfaceTypeAt: () => 'packed',
    });
    const terrain: TerrainFieldView = {
      ...baseHarness.terrain,
      get fieldRevision() {
        return fieldRevision;
      },
      dirtyRects,
      ackDirtyRects() {
        dirtyRects.length = 0;
      },
    };

    const pools = new EntityPools();
    const solver = new JoltContactSolver(runtime);
    const patchOut = { valid: false, normalX: 0, normalY: 1, normalZ: 0, heightY: 0 };

    try {
      // 1. Initial sync at origin (fieldRevision=1, dirtyRects=[])
      solver.syncWorld(0, 0, 0, FIXED_DT, terrain, pools);
      solver.samplePatchNormal(0, 0, patchOut);
      expect(patchOut.valid).toBe(true);
      expect(patchOut.heightY).toBeCloseTo(0, 3);

      // 2. Non-overlapping topology update (fieldRevision=2, 1 rect far away)
      dirtyRects.push({ minAbsX: 250, maxAbsX: 280, minAbsZ: 250, maxAbsZ: 280 });
      fieldRevision = 2;
      solver.syncWorld(0, 0, 0, FIXED_DT, terrain, pools);

      // 3. Renderer acknowledges dirty rects -> dirtyRects.length drops 1 -> 0
      terrain.ackDirtyRects();
      expect(dirtyRects.length).toBe(0);

      // 4. Next topology change mutates height at (0, 0) and pushes 1 overlapping rect
      baseElevation = 2.5;
      dirtyRects.push({ minAbsX: -4, maxAbsX: 4, minAbsZ: -4, maxAbsZ: 4 });
      fieldRevision = 3;
      solver.syncWorld(0, 0, 0, FIXED_DT, terrain, pools);

      solver.samplePatchNormal(0, 0, patchOut);
      expect(patchOut.valid).toBe(true);
      expect(patchOut.heightY).toBeCloseTo(2.5, 2);
    } finally {
      solver.dispose();
    }
  });

  it('keeps hard sideways carving within <= 6 cm of MountainField.evaluateHeight across sharp shoulders', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const skierDef = getSkierDef('skier_fox')!;
    const out = { valid: false, normalX: 0, normalY: 1, normalZ: 0, heightY: 0 };

    // 1. Analytic sharp lateral shoulder peaking at x = +3.0m (off 2m lattice!) after initial -Z travel
    const sharpShoulderHarness = createAnalyticHarness({
      heightAt: (x, z) => {
        const dx = Math.abs(x - 3.0);
        const ridge = dx < 1.2 ? 0.45 * (1 - dx / 1.2) : 0;
        return z * Math.tan(degToRad(14)) + ridge;
      },
      surfaceTypeAt: () => 'packed',
    });
    const pools = new EntityPools();
    const solver = new JoltContactSolver(runtime);
    const physics = new SkiPhysics();
    const pose = createMutableSkierPose();
    const surf = createSurfaceSample();
    const outcome = createPhysicsStepOutcome();
    const intent = createMutablePlayerIntent();
    const ctx: PhysicsStepContext = {
      skierDef,
      surfaceQuery: sharpShoulderHarness.surfaceQuery,
      terrain: sharpShoulderHarness.terrain,
      pools,
      contactSolver: solver,
      surface: surf,
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
    };

    try {
      pose.posX = 0;
      pose.posZ = 0;
      pose.posY = sharpShoulderHarness.terrain.evaluateHeight(0, 0);
      pose.headingRad = 0;
      pose.velX = 0;
      pose.velY = -16 * Math.sin(degToRad(14));
      pose.velZ = -16 * Math.cos(degToRad(14));
      pose.grounded = true;

      // First establish -Z moveDir, then hard carve right (+X) across the sharp off-lattice shoulder
      let maxPatchErrM = 0;
      for (let t = 0; t < 45; t++) {
        intent.steer = t < 5 ? 0 : -1.0;
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        solver.samplePatchNormal(pose.posX, pose.posZ, out);
        expect(out.valid).toBe(true);
        const exactH = sharpShoulderHarness.terrain.evaluateHeight(pose.posX, pose.posZ);
        const err = Math.abs(out.heightY - exactH);
        if (err > maxPatchErrM) maxPatchErrM = err;
      }
      expect(maxPatchErrM).toBeLessThanOrEqual(0.06);
    } finally {
      solver.dispose();
    }

    // 2. Live MountainField hard sideways carving on granite-gorge & sunny-blue
    for (const stageId of ['granite-gorge', 'sunny-blue'] as const) {
      const sim = new SkiSimulation({ seed: 1337, startStageId: stageId, physicsRuntime: runtime });
      const st = sim.getState();
      const mf = st.mountainField;
      const internals = sim as unknown as { contactSolver: JoltContactSolver };
      let maxLiveErrM = 0;
      let worstClipM = 0;
      for (let t = 0; t < 240; t++) {
        intent.steer = t % 80 < 40 ? 1.0 : -1.0;
        sim.savePreviousPoses();
        sim.step(FIXED_DT, intent);
        const sx = st.currSkier.posX;
        const sz = st.currSkier.posZ;
        const exactH = mf.evaluateHeight(sx, sz);
        internals.contactSolver.samplePatchNormal(sx, sz, out);
        if (out.valid) {
          const err = Math.abs(out.heightY - exactH);
          if (err > maxLiveErrM) maxLiveErrM = err;
        }
        const clip = exactH - st.currSkier.posY;
        if (clip > worstClipM) worstClipM = clip;
      }
      expect(maxLiveErrM).toBeLessThanOrEqual(0.06);
      expect(worstClipM).toBeLessThanOrEqual(0.06);
      sim.dispose();
    }
  });

  it('recovers skier onto terrain via defense-in-depth floor safety clamp when forced 1.2 m below groundY', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const skierDef = getSkierDef('skier_fox')!;
    const slopeTan = Math.tan(degToRad(18));
    const { terrain, surfaceQuery } = createAnalyticHarness({
      heightAt: (_x, z) => z * slopeTan,
      surfaceTypeAt: () => 'packed',
    });

    const pools = new EntityPools();
    const solver = new JoltContactSolver(runtime);
    const physics = new SkiPhysics();
    const pose = createMutableSkierPose();
    const surf = createSurfaceSample();
    const outcome = createPhysicsStepOutcome();
    const intent = createMutablePlayerIntent();
    const ctx: PhysicsStepContext = {
      skierDef,
      surfaceQuery,
      terrain,
      pools,
      contactSolver: solver,
      surface: surf,
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
    };

    try {
      // 1. Skiing recovery after being forced 1.2m below groundY with downward velocity
      pose.posX = 0;
      pose.posZ = -4;
      pose.posY = terrain.evaluateHeight(0, -4) - 1.2;
      pose.headingRad = 0;
      pose.velX = 0;
      pose.velY = -12.0;
      pose.velZ = -14.0;
      pose.grounded = false;

      for (let t = 0; t < 20; t++) {
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        expect(pose.posY).toBeGreaterThanOrEqual(pose.groundY - 0.05);
      }
      expect(pose.grounded).toBe(true);
      expect(Math.abs(pose.posY - pose.groundY)).toBeLessThanOrEqual(0.06);

      // 2. Wipeout tumble recovery after being forced 1.2m below groundY
      pose.posX = 0;
      pose.posZ = -10;
      pose.posY = terrain.evaluateHeight(0, -10) - 1.2;
      pose.velX = 0;
      pose.velY = -10.0;
      pose.velZ = -8.0;
      pose.grounded = false;

      for (let t = 0; t < 20; t++) {
        physics.stepWipeout(FIXED_DT, pose, ctx);
        expect(pose.posY).toBeGreaterThanOrEqual(pose.groundY - 0.05);
      }
      expect(pose.grounded).toBe(true);
      expect(Math.abs(pose.posY - pose.groundY)).toBeLessThanOrEqual(0.06);
    } finally {
      solver.dispose();
    }
  });

  it('walks uphill over a crest when stalled anywhere (off-piste and on-piste), and respects gentle vs steep rock and brake', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const skierDef = getSkierDef('skier_fox')!;

    // 1. Off-piste ridge profile: rises 10 deg uphill from z=0 to z=-8, then drops 14 deg downhill past z=-8
    const upTan = Math.tan(degToRad(10));
    const downTan = Math.tan(degToRad(14));
    let onPisteMode = false;
    const ridgeHarness = createAnalyticHarness({
      heightAt: (_x, z) => (z >= -8 ? -z * upTan : 8 * upTan + (z + 8) * downTan),
      surfaceTypeAt: () => (onPisteMode ? 'packed' : 'powder'),
      onPisteAt: () => onPisteMode,
    });

    const pools = new EntityPools();
    const solver = new JoltContactSolver(runtime);
    const physics = new SkiPhysics();
    const pose = createMutableSkierPose();
    const surf = createSurfaceSample();
    const outcome = createPhysicsStepOutcome();
    const intent = createMutablePlayerIntent();
    const ctx: PhysicsStepContext = {
      skierDef,
      surfaceQuery: ridgeHarness.surfaceQuery,
      terrain: ridgeHarness.terrain,
      pools,
      contactSolver: solver,
      surface: surf,
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
    };

    try {
      // Off-piste stall at z = -1 facing uphill (-Z)
      pose.posX = 0;
      pose.posZ = -1;
      pose.posY = ridgeHarness.terrain.evaluateHeight(0, -1);
      pose.velX = 0;
      pose.velY = 0;
      pose.velZ = 0;
      pose.headingRad = 0;
      pose.grounded = true;
      pose.walking = false;
      pose.walkPhaseRad = 0;
      physics.reset();
      solver.reset();

      let enteredWalk = false;
      let trackCountDuringWalkStart = -1;
      let trackCountDuringWalkEnd = -1;
      let maxPhase = 0;
      let resumedSkiingAfterCrest = false;
      for (let t = 0; t < 420; t++) {
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        if (pose.walking && !enteredWalk) {
          enteredWalk = true;
          trackCountDuringWalkStart = pools.skiTracks.count;
        }
        if (pose.walking) {
          if (pose.walkPhaseRad > maxPhase) maxPhase = pose.walkPhaseRad;
          trackCountDuringWalkEnd = pools.skiTracks.count;
        } else if (enteredWalk && pose.posZ < -8.5 && pose.speed > 3.5) {
          resumedSkiingAfterCrest = true;
          break;
        }
      }

      expect(enteredWalk).toBe(true);
      expect(maxPhase).toBeGreaterThan(Math.PI * 2);
      expect(pose.posZ).toBeLessThan(-8.5);
      expect(resumedSkiingAfterCrest).toBe(true);
      // Only at most the clean track-break sample pushed when walk starts
      expect(trackCountDuringWalkEnd - trackCountDuringWalkStart).toBeLessThanOrEqual(1);

      // 2. On 0 deg flat snow, a stopped skier poles toward minSpeed without entering walking;
      //    on a steep 14 deg on-piste uphill, poling yields to gravity -> enters walking, and brake cancels walking
      onPisteMode = true;
      const flatHarness = createAnalyticHarness({
        heightAt: () => 0,
        surfaceTypeAt: () => 'packed',
        onPisteAt: () => true,
      });
      const flatCtx: PhysicsStepContext = {
        ...ctx,
        surfaceQuery: flatHarness.surfaceQuery,
        terrain: flatHarness.terrain,
      };
      pose.posX = 0;
      pose.posY = 0;
      pose.posZ = 0;
      pose.velX = 0;
      pose.velY = 0;
      pose.velZ = 0;
      pose.headingRad = 0;
      pose.grounded = true;
      pose.walking = false;
      pose.walkPhaseRad = 0;
      pose.poling = false;
      pose.polingPhaseRad = 0;
      physics.reset();
      solver.reset();

      let sawFlatPoling = false;
      for (let t = 0; t < 300; t++) {
        physics.stepSkiing(FIXED_DT, intent, pose, flatCtx, outcome);
        if (pose.poling) sawFlatPoling = true;
        expect(pose.walking).toBe(false);
      }
      expect(sawFlatPoling).toBe(true);
      expect(pose.speed).toBeGreaterThan(skierDef.stats.minSpeed - 1.5);

      const steepUpTan = Math.tan(degToRad(14));
      const steepUpHarness = createAnalyticHarness({
        heightAt: (_x, z) => -z * steepUpTan,
        surfaceTypeAt: () => 'packed',
        onPisteAt: () => true,
      });
      const steepUpCtx: PhysicsStepContext = {
        ...ctx,
        surfaceQuery: steepUpHarness.surfaceQuery,
        terrain: steepUpHarness.terrain,
      };
      pose.posX = 0;
      pose.posY = 0;
      pose.posZ = 0;
      pose.velX = 0;
      pose.velY = 0;
      pose.velZ = 0;
      pose.headingRad = 0;
      pose.grounded = true;
      pose.walking = false;
      pose.walkPhaseRad = 0;
      pose.poling = false;
      pose.polingPhaseRad = 0;
      physics.reset();
      solver.reset();

      for (let t = 0; t < 30; t++) {
        physics.stepSkiing(FIXED_DT, intent, pose, steepUpCtx, outcome);
      }
      expect(pose.walking).toBe(true);
      expect(pose.poling).toBe(false);
      expect(pose.speed).toBeGreaterThan(1.8);

      // Brake stops walking and brings skier to a halt -> releasing brake re-enters walking
      const brakeIntent = createMutablePlayerIntent();
      brakeIntent.brake = true;
      for (let t = 0; t < 15; t++) {
        physics.stepSkiing(FIXED_DT, brakeIntent, pose, steepUpCtx, outcome);
      }
      expect(pose.walking).toBe(false);
      expect(pose.poling).toBe(false);
      expect(pose.speed).toBeLessThan(0.5);

      for (let t = 0; t < 30; t++) {
        physics.stepSkiing(FIXED_DT, intent, pose, steepUpCtx, outcome);
      }
      expect(pose.walking).toBe(true);
    } finally {
      solver.dispose();
    }

    // 3. Gentle rock (20 deg) allows slower walking; steep rock (45 deg) blocks walking
    const testRockSlope = (slopeDeg: number): { walking: boolean; speed: number } => {
      const slopeTan = Math.tan(degToRad(slopeDeg));
      const rockH = createAnalyticHarness({
        heightAt: (_x, z) => -z * slopeTan,
        surfaceTypeAt: () => 'rock',
        onPisteAt: () => false,
      });
      const rSolver = new JoltContactSolver(runtime);
      const rPhysics = new SkiPhysics();
      const rPose = createMutableSkierPose();
      const rSurf = createSurfaceSample();
      const rOut = createPhysicsStepOutcome();
      const rPools = new EntityPools();
      const rCtx: PhysicsStepContext = {
        skierDef,
        surfaceQuery: rockH.surfaceQuery,
        terrain: rockH.terrain,
        pools: rPools,
        contactSolver: rSolver,
        surface: rSurf,
        ramps: rPools.ramps,
        skiTracks: rPools.skiTracks,
        invulnerable: false,
      };
      try {
        rPose.posX = 0;
        rPose.posY = 0;
        rPose.posZ = 0;
        rPose.velX = 0;
        rPose.velY = 0;
        rPose.velZ = 0;
        rPose.headingRad = 0;
        rPose.grounded = true;
        rPose.walking = false;
        rPose.walkPhaseRad = 0;
        for (let t = 0; t < 40; t++) {
          rPhysics.stepSkiing(FIXED_DT, intent, rPose, rCtx, rOut);
        }
        return { walking: rPose.walking, speed: rPose.speed };
      } finally {
        rSolver.dispose();
      }
    };

    const gentleRock = testRockSlope(20);
    expect(gentleRock.walking).toBe(true);
    expect(gentleRock.speed).toBeGreaterThan(0.8);
    expect(gentleRock.speed).toBeLessThan(2.5);

    const steepRock = testRockSlope(45);
    expect(steepRock.walking).toBe(false);

    // 4. Flat on-piste snow ('packed' and 'ice') poles up toward minSpeed instead of walking;
    //    steep 14 deg uphill on 'packed' and 'ice' slows down despite poling and enters walking
    for (const flatSurface of ['packed', 'ice'] as const) {
      const flatIceHarness = createAnalyticHarness({
        heightAt: () => 0,
        surfaceTypeAt: () => flatSurface,
        onPisteAt: () => true,
      });
      const fSolver = new JoltContactSolver(runtime);
      const fPhysics = new SkiPhysics();
      const fPose = createMutableSkierPose();
      const fSurf = createSurfaceSample();
      const fOut = createPhysicsStepOutcome();
      const fPools = new EntityPools();
      const fCtx: PhysicsStepContext = {
        skierDef,
        surfaceQuery: flatIceHarness.surfaceQuery,
        terrain: flatIceHarness.terrain,
        pools: fPools,
        contactSolver: fSolver,
        surface: fSurf,
        ramps: fPools.ramps,
        skiTracks: fPools.skiTracks,
        invulnerable: false,
      };
      try {
        fPose.posX = 0;
        fPose.posY = 0;
        fPose.posZ = 0;
        fPose.velX = 0;
        fPose.velY = 0;
        fPose.velZ = -1.6;
        fPose.headingRad = 0;
        fPose.grounded = true;
        fPose.walking = false;
        fPose.walkPhaseRad = 0;
        fPose.poling = false;
        fPose.polingPhaseRad = 0;
        let sawPoling = false;
        for (let t = 0; t < 300; t++) {
          fPhysics.stepSkiing(FIXED_DT, intent, fPose, fCtx, fOut);
          if (fPose.poling) sawPoling = true;
          expect(fPose.walking, `flat ${flatSurface} poles instead of walking`).toBe(false);
        }
        expect(sawPoling, `flat ${flatSurface} activates poling`).toBe(true);
        expect(fPose.speed, `flat ${flatSurface} accelerates with poles`).toBeGreaterThan(
          skierDef.stats.minSpeed - 1.5,
        );
      } finally {
        fSolver.dispose();
      }

      const upTan14 = Math.tan(degToRad(14));
      const upHarness14 = createAnalyticHarness({
        heightAt: (_x, z) => -z * upTan14,
        surfaceTypeAt: () => flatSurface,
        onPisteAt: () => true,
      });
      const uSolver = new JoltContactSolver(runtime);
      const uPhysics = new SkiPhysics();
      const uPose = createMutableSkierPose();
      const uSurf = createSurfaceSample();
      const uOut = createPhysicsStepOutcome();
      const uPools = new EntityPools();
      const uCtx: PhysicsStepContext = {
        skierDef,
        surfaceQuery: upHarness14.surfaceQuery,
        terrain: upHarness14.terrain,
        pools: uPools,
        contactSolver: uSolver,
        surface: uSurf,
        ramps: uPools.ramps,
        skiTracks: uPools.skiTracks,
        invulnerable: false,
      };
      try {
        uPose.posX = 0;
        uPose.posY = 0;
        uPose.posZ = 0;
        uPose.velX = 0;
        uPose.velY = 3.0 * Math.sin(degToRad(14));
        uPose.velZ = -3.0 * Math.cos(degToRad(14));
        uPose.headingRad = 0;
        uPose.grounded = true;
        uPose.walking = false;
        uPose.walkPhaseRad = 0;
        uPose.poling = false;
        uPose.polingPhaseRad = 0;
        let sawUphillPoling = false;
        for (let t = 0; t < 240 && !uPose.walking; t++) {
          uPhysics.stepSkiing(FIXED_DT, intent, uPose, uCtx, uOut);
          if (uPose.poling) sawUphillPoling = true;
        }
        expect(sawUphillPoling, `14 deg uphill ${flatSurface} attempts poling`).toBe(true);
        expect(uPose.walking, `14 deg uphill ${flatSurface} transitions from glide into walking`).toBe(
          true,
        );
        expect(uPose.poling, `14 deg uphill ${flatSurface} stops poling once walking`).toBe(false);
      } finally {
        uSolver.dispose();
      }
    }
  });

  it('blocks skier movement, downhill undercutting, and wipeout tumbles with solid rotated building OBBs (0 B WASM leak)', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const skierDef = getSkierDef('skier_fox')!;
    const slopeTan = Math.tan(degToRad(25));
    const harness = createAnalyticHarness({
      heightAt: (_x, z) => z * slopeTan,
      surfaceTypeAt: () => 'packed',
    });

    const yaw = 0.7;
    const hw = 2.55;
    const hd = 3.3;
    const h = 5.4;
    const skirt = 2.0;
    const structX = 0;
    const structZ = -24;
    const structY = structZ * slopeTan;

    const obbSignedDist = (px: number, pz: number): number => {
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      const dx = px - structX;
      const dz = pz - structZ;
      const lx = dx * cosY - dz * sinY;
      const lz = dx * sinY + dz * cosY;
      const ax = Math.abs(lx) - hw;
      const az = Math.abs(lz) - hd;
      return ax > 0 || az > 0 ? Math.hypot(Math.max(0, ax), Math.max(0, az)) : Math.max(ax, az);
    };

    const runStructureProbe = (): void => {
      const pools = new EntityPools();
      pools.structures.add(
        'building_folk_log',
        1,
        structX,
        structY,
        structZ,
        yaw,
        hw,
        hd,
        h,
        skirt,
        Math.hypot(hw, hd),
        true,
        3,
        0,
      );
      const solver = new JoltContactSolver(runtime, {
        skierRadius: skierDef.stats.collisionRadius,
        skierHeight: skierDef.stats.skierHeight,
      });
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const surf = createSurfaceSample();
      const outcome = createPhysicsStepOutcome();
      const intent = createMutablePlayerIntent();
      const ctx: PhysicsStepContext = {
        skierDef,
        surfaceQuery: harness.surfaceQuery,
        terrain: harness.terrain,
        pools,
        contactSolver: solver,
        surface: surf,
        ramps: pools.ramps,
        skiTracks: pools.skiTracks,
        invulnerable: false,
      };

      try {
        // 1. High-speed uphill approach at 24 m/s stops outside rotated building OBB and reports hitStructureIndex === 0
        pose.posX = 0;
        pose.posZ = -12;
        pose.posY = -12 * slopeTan;
        pose.headingRad = 0;
        pose.velX = 0;
        pose.velY = -24 * Math.sin(degToRad(25));
        pose.velZ = -24 * Math.cos(degToRad(25));
        pose.grounded = true;

        let sawStructureHit = false;
        let firstHitPosZ = NaN;
        let minSignedDist = Infinity;
        for (let t = 0; t < 45; t++) {
          physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
          if (outcome.hitStructureIndex === 0) {
            if (!sawStructureHit) firstHitPosZ = pose.posZ;
            sawStructureHit = true;
          }
          minSignedDist = Math.min(minSignedDist, obbSignedDist(pose.posX, pose.posZ));
        }
        expect(sawStructureHit).toBe(true);
        expect(firstHitPosZ).toBeGreaterThan(structZ);
        expect(minSignedDist).toBeGreaterThanOrEqual(skierDef.stats.collisionRadius - 0.12);
        // Rotated front wall deflects skier laterally outside around the corner rather than straight through
        expect(pose.posZ > structZ || Math.abs(pose.posX) > 2.0).toBe(true);

        // 2. Downhill-side approach cannot undercut beneath sloped floor thanks to skirtDepth = 2.0
        physics.reset();
        pose.posX = 0;
        pose.posZ = -29.0;
        pose.posY = -29.0 * slopeTan;
        pose.headingRad = Math.PI;
        pose.carveAngleRad = 0;
        pose.braking = false;
        pose.walking = false;
        pose.walkPhaseRad = 0;
        pose.velX = 0;
        pose.velY = 12 * Math.sin(degToRad(25));
        pose.velZ = 12 * Math.cos(degToRad(25));
        pose.grounded = true;

        let sawDownhillHit = false;
        let firstDownhillHitZ = NaN;
        let minDownhillDist = Infinity;
        for (let t = 0; t < 45; t++) {
          physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
          if (outcome.hitStructureIndex === 0) {
            if (!sawDownhillHit) firstDownhillHitZ = pose.posZ;
            sawDownhillHit = true;
          }
          minDownhillDist = Math.min(minDownhillDist, obbSignedDist(pose.posX, pose.posZ));
        }
        expect(sawDownhillHit).toBe(true);
        expect(firstDownhillHitZ).toBeLessThan(structZ);
        expect(minDownhillDist).toBeGreaterThanOrEqual(skierDef.stats.collisionRadius - 0.12);
        expect(pose.posZ < structZ || Math.abs(pose.posX) > 2.0).toBe(true);

        // 3. Wipeout tumble (invulnerable) still physically deflects outside OBB
        physics.reset();
        pose.carveAngleRad = 0;
        pose.braking = false;
        pose.walking = false;
        pose.posX = 1.0;
        pose.posZ = -17;
        pose.posY = -17 * slopeTan;
        pose.velX = 0;
        pose.velY = -18 * Math.sin(degToRad(25));
        pose.velZ = -18 * Math.cos(degToRad(25));
        pose.grounded = true;
        let minTumbleDist = Infinity;
        for (let t = 0; t < 60; t++) {
          physics.stepWipeout(FIXED_DT, pose, ctx);
          minTumbleDist = Math.min(minTumbleDist, obbSignedDist(pose.posX, pose.posZ));
        }
        expect(minTumbleDist).toBeGreaterThanOrEqual(skierDef.stats.collisionRadius - 0.15);
      } finally {
        solver.dispose();
      }
    };

    // Warmup shape/body allocations then verify exact 0 B WASM memory delta on full structure probe
    runStructureProbe();
    const freeBefore = runtime.getFreeMemory();
    runStructureProbe();
    const freeAfter = runtime.getFreeMemory();
    expect(freeBefore - freeAfter).toBe(0);
  });

  it('rides 62 deg groomed snow walls at speed while capping slow/walk <= 52 deg, rock <= 42 deg, conserving uphill energy, stalling smoothly, and lazy-evaluating terrain', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const skierDef = getSkierDef('skier_fox')!;
    const pools = new EntityPools();
    const intent = createMutablePlayerIntent();
    const outcome = createPhysicsStepOutcome();

    // 1. Pure dynamic slope helper & tuning sanitizer bounds
    expect(computeDynamicMaxSlopeRad(true, 'packed', 20, false, SKI_FEEL_TUNING)).toBeCloseTo(
      degToRad(70),
      5,
    );
    expect(computeDynamicMaxSlopeRad(true, 'packed', 8, false, SKI_FEEL_TUNING)).toBeCloseTo(
      degToRad(52),
      5,
    );
    expect(computeDynamicMaxSlopeRad(true, 'packed', 20, true, SKI_FEEL_TUNING)).toBeCloseTo(
      degToRad(52),
      5,
    );
    expect(computeDynamicMaxSlopeRad(false, 'powder', 22, false, SKI_FEEL_TUNING)).toBeCloseTo(
      degToRad(52),
      5,
    );
    expect(computeDynamicMaxSlopeRad(true, 'rock', 25, false, SKI_FEEL_TUNING)).toBeCloseTo(
      degToRad(42),
      5,
    );
    const sanitized = resolveGameplayTuning({
      skiFeel: {
        snowWallMaxSlopeDeg: 95,
        snowWallMinSpeedMps: 14,
        snowWallFullSpeedMps: 10,
        rockMaxSlopeDeg: 60,
        snowWallCarveFloor: -0.5,
        bankFlowAlignRatePerSec: 99,
        bankTurnRateBoost: -0.4,
      },
      recoveryAndRescue: {
        chasmEarlyWipeoutDropM: -3,
        steepRockFallSlopeDeg: 10,
        canyonFallSpeedRetention: 2.0,
        canyonFallTumbleSec: -1,
      },
    });
    expect(sanitized.skiFeel.snowWallMaxSlopeDeg).toBe(74);
    expect(sanitized.skiFeel.snowWallFullSpeedMps).toBe(14);
    expect(sanitized.skiFeel.rockMaxSlopeDeg).toBe(52);
    expect(sanitized.skiFeel.snowWallCarveFloor).toBe(0);
    expect(sanitized.skiFeel.bankFlowAlignRatePerSec).toBe(6.0);
    expect(sanitized.skiFeel.bankTurnRateBoost).toBe(0);
    expect(sanitized.recoveryAndRescue.chasmEarlyWipeoutDropM).toBe(
      DEFAULT_GAMEPLAY_TUNING.recoveryAndRescue.chasmEarlyWipeoutDropM,
    );
    expect(sanitized.recoveryAndRescue.steepRockFallSlopeDeg).toBe(30);
    expect(sanitized.recoveryAndRescue.canyonFallSpeedRetention).toBe(1);
    expect(sanitized.recoveryAndRescue.canyonFallTumbleSec).toBe(
      DEFAULT_GAMEPLAY_TUNING.recoveryAndRescue.canyonFallTumbleSec,
    );

    // 2. 62 deg concave groomed snow superpipe wall: supported at speed (>= 17 m/s), zero wall penalties
    const wallSlope62 = Math.tan(degToRad(62));
    const concaveWallHeight = (x: number, z: number): number => {
      const base = z * Math.tan(degToRad(8));
      if (x <= 1.0) return base;
      const u = Math.min((x - 1.0) / 4.0, 1.0);
      const curved = x <= 5.0 ? 0.5 * wallSlope62 * ((x - 1.0) * (x - 1.0)) / 4.0 : 0.5 * wallSlope62 * 4.0 + (x - 5.0) * wallSlope62;
      return base + (u >= 0 ? curved : 0);
    };
    const snowWallHarness = createAnalyticHarness({
      heightAt: concaveWallHeight,
      surfaceTypeAt: () => 'packed',
      onPisteAt: () => true,
    });
    const solverSnow = new JoltContactSolver(runtime, {
      skierRadius: skierDef.stats.collisionRadius,
      skierHeight: skierDef.stats.skierHeight,
    });
    const physicsSnow = new SkiPhysics();
    const pose = createMutableSkierPose();
    const surf = createSurfaceSample();
    const snowCtx: PhysicsStepContext = {
      skierDef,
      surfaceQuery: snowWallHarness.surfaceQuery,
      terrain: snowWallHarness.terrain,
      pools,
      contactSolver: solverSnow,
      surface: surf,
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
    };
    try {
      // Ride fast (20 m/s) diagonally up onto the 62 deg groomed snow wall
      pose.posX = 2.0;
      pose.posZ = -2.0;
      pose.posY = concaveWallHeight(2.0, -2.0);
      pose.velX = 12.0;
      pose.velY = 0;
      pose.velZ = -16.0;
      pose.headingRad = -Math.atan2(12.0, 16.0);
      pose.grounded = true;
      physicsSnow.reset();
      solverSnow.reset();

      let maxGroundedSlopeDeg = 0;
      let sawWallPenalty = false;
      for (let t = 0; t < 40; t++) {
        intent.steer = 0.2;
        physicsSnow.stepSkiing(FIXED_DT, intent, pose, snowCtx, outcome);
        if (outcome.wallImpactKind !== 'none') sawWallPenalty = true;
        if (pose.grounded) {
          const slopeDeg = (Math.acos(Math.min(1, Math.max(-1, surf.normalY))) * 180) / Math.PI;
          if (slopeDeg > maxGroundedSlopeDeg) maxGroundedSlopeDeg = slopeDeg;
        }
      }
      expect(maxGroundedSlopeDeg).toBeGreaterThanOrEqual(61.0);
      expect(sawWallPenalty).toBe(false);

      // Slow speed (< 10 m/s) on the 62 deg groomed snow wall must NOT be supported or walkable
      pose.posX = 7.0;
      pose.posZ = -4.0;
      pose.posY = concaveWallHeight(7.0, -4.0);
      pose.velX = 0;
      pose.velY = 0;
      pose.velZ = -4.0;
      pose.headingRad = 0;
      pose.grounded = true;
      pose.walking = false;
      physicsSnow.reset();
      solverSnow.reset();
      intent.steer = 0;
      for (let t = 0; t < 15; t++) {
        physicsSnow.stepSkiing(FIXED_DT, intent, pose, snowCtx, outcome);
        if (surf.normalY < Math.cos(degToRad(55))) {
          expect(pose.grounded).toBe(false);
          expect(pose.walking).toBe(false);
        }
      }

      // Smooth snow-wall stall slide: riding straight up the 62 deg wall until speed stalls
      // below snowWallMinSpeedMps slides smoothly back toward the trough with zero wall penalties
      pose.posX = 2.5;
      pose.posZ = -2.0;
      pose.posY = concaveWallHeight(2.5, -2.0);
      pose.velX = 13.5;
      pose.velY = 4.0;
      pose.velZ = -4.0;
      pose.headingRad = -Math.atan2(13.5, 4.0);
      pose.grounded = true;
      physicsSnow.reset();
      solverSnow.reset();
      let stallPenalty = false;
      let slidBackDown = false;
      for (let t = 0; t < 70; t++) {
        intent.steer = 0;
        physicsSnow.stepSkiing(FIXED_DT, intent, pose, snowCtx, outcome);
        if (outcome.wallImpactKind !== 'none') stallPenalty = true;
        if (t > 15 && pose.velX < -1.0) slidBackDown = true;
      }
      expect(stallPenalty).toBe(false);
      expect(slidBackDown).toBe(true);
    } finally {
      solverSnow.dispose();
    }

    // 3. Zero uphill energy pumping on a 60 deg groomed snow wall (zero downhill pitch)
    const wallSlope60 = Math.tan(degToRad(60));
    const flatBaseWall60 = (x: number, _z: number): number => {
      if (x <= 1.0) return 0;
      if (x <= 4.0) return 0.5 * wallSlope60 * ((x - 1.0) * (x - 1.0)) / 3.0;
      return 0.5 * wallSlope60 * 3.0 + (x - 4.0) * wallSlope60;
    };
    const energyHarness = createAnalyticHarness({
      heightAt: flatBaseWall60,
      surfaceTypeAt: () => 'packed',
      onPisteAt: () => true,
    });
    const solverEnergy = new JoltContactSolver(runtime, {
      skierRadius: skierDef.stats.collisionRadius,
      skierHeight: skierDef.stats.skierHeight,
    });
    const physicsEnergy = new SkiPhysics();
    const energySurf = createSurfaceSample();
    const energyCtx: PhysicsStepContext = {
      skierDef,
      surfaceQuery: energyHarness.surfaceQuery,
      terrain: energyHarness.terrain,
      pools,
      contactSolver: solverEnergy,
      surface: energySurf,
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
    };
    try {
      pose.posX = 2.0;
      pose.posZ = 0;
      pose.posY = flatBaseWall60(2.0, 0);
      pose.velX = 10.0;
      pose.velY = 3.0;
      pose.velZ = -16.0;
      pose.headingRad = -Math.atan2(10.0, 16.0);
      pose.grounded = true;
      physicsEnergy.reset();
      solverEnergy.reset();

      const g = SKI_FEEL_TUNING.gravityMps2;
      let prevEnergy = 0.5 * (pose.velX ** 2 + pose.velY ** 2 + pose.velZ ** 2) + g * pose.posY;
      for (let t = 0; t < 40; t++) {
        intent.steer = 0.7; // actively carve uphill into the steep snow wall
        physicsEnergy.stepSkiing(FIXED_DT, intent, pose, energyCtx, outcome);
        const curEnergy = 0.5 * (pose.velX ** 2 + pose.velY ** 2 + pose.velZ ** 2) + g * pose.posY;
        if (t > 1) {
          expect(curEnergy).toBeLessThanOrEqual(prevEnergy + 0.5);
        }
        prevEnergy = curEnergy;
      }
    } finally {
      solverEnergy.dispose();
    }

    // 4. 46 deg rock slope is NEVER climbable even at 20 m/s & onPiste=true, and stepWipeout
    // tumbles downhill with live momentum instead of braking dead under WIPEOUT_TUMBLE_MU
    const rockTan46 = Math.tan(degToRad(46));
    const rock46Harness = createAnalyticHarness({
      heightAt: (_x, z) => z * rockTan46,
      surfaceTypeAt: () => 'rock',
      onPisteAt: () => true,
    });
    const solverRock46 = new JoltContactSolver(runtime, {
      skierRadius: skierDef.stats.collisionRadius,
      skierHeight: skierDef.stats.skierHeight,
    });
    const physicsRock46 = new SkiPhysics();
    const rockSurf = createSurfaceSample();
    const rockCtx: PhysicsStepContext = {
      skierDef,
      surfaceQuery: rock46Harness.surfaceQuery,
      terrain: rock46Harness.terrain,
      pools,
      contactSolver: solverRock46,
      surface: rockSurf,
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
    };
    try {
      pose.posX = 0;
      pose.posZ = 0;
      pose.posY = 0;
      pose.velX = 0;
      pose.velY = -20 * Math.sin(degToRad(46));
      pose.velZ = -20 * Math.cos(degToRad(46));
      pose.headingRad = 0;
      pose.grounded = true;
      intent.steer = 0;
      for (let t = 0; t < 10; t++) {
        physicsRock46.stepSkiing(FIXED_DT, intent, pose, rockCtx, outcome);
        expect(pose.grounded).toBe(false);
      }

      // Rock stepWipeout on 46 deg face keeps tumbling downhill cleanly (no dead-stop brake)
      pose.posX = 0;
      pose.posZ = -2;
      pose.posY = -2 * rockTan46;
      pose.velX = 0;
      pose.velY = -6 * Math.sin(degToRad(46));
      pose.velZ = -6 * Math.cos(degToRad(46));
      pose.grounded = false;
      physicsRock46.reset();
      solverRock46.reset();
      for (let t = 0; t < 40; t++) {
        physicsRock46.stepWipeout(FIXED_DT, pose, rockCtx);
      }
      expect(pose.grounded).toBe(false);
      expect(pose.speed).toBeGreaterThan(6.0);
      expect(pose.posZ).toBeLessThan(-5.0);
    } finally {
      solverRock46.dispose();
    }

    // 5. Lazy ctx.terrain.evaluate invariant: 0 extra terrain.evaluate calls on gentle 15 deg snow
    const gentleTan = Math.tan(degToRad(15));
    const gentleHarness = createAnalyticHarness({
      heightAt: (_x, z) => z * gentleTan,
      surfaceTypeAt: () => 'packed',
      onPisteAt: () => true,
    });
    let lazyEvalCalls = 0;
    const countedTerrain: TerrainFieldView = {
      ...gentleHarness.terrain,
      evaluate(wx, wz, out, candidateSpines) {
        lazyEvalCalls++;
        return gentleHarness.terrain.evaluate(wx, wz, out, candidateSpines);
      },
    };
    const solverGentle = new JoltContactSolver(runtime);
    const physicsGentle = new SkiPhysics();
    const gentleSurf = createSurfaceSample();
    const gentleCtx: PhysicsStepContext = {
      skierDef,
      surfaceQuery: gentleHarness.surfaceQuery,
      terrain: countedTerrain,
      pools,
      contactSolver: solverGentle,
      surface: gentleSurf,
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
    };
    try {
      pose.posX = 0;
      pose.posZ = 0;
      pose.posY = 0;
      pose.velX = 0;
      pose.velY = -22 * Math.sin(degToRad(15));
      pose.velZ = -22 * Math.cos(degToRad(15));
      pose.headingRad = 0;
      pose.grounded = true;
      intent.steer = 0;
      for (let t = 0; t < 60; t++) {
        physicsGentle.stepSkiing(FIXED_DT, intent, pose, gentleCtx, outcome);
      }
      expect(lazyEvalCalls).toBe(0);
    } finally {
      solverGentle.dispose();
    }
  });

  it('applies bankFlowAlignRatePerSec smoothly downhill on a 43 deg groomed snow bank with zero flat-snow effect and zero uphill energy pumping', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const skierDef = getSkierDef('skier_fox')!;
    const pools = new EntityPools();
    const outcomeA = createPhysicsStepOutcome();
    const outcomeB = createPhysicsStepOutcome();

    const defaultFeel = SKI_FEEL_TUNING;
    const disabledBankFeel = resolveGameplayTuning({
      skiFeel: {
        bankFlowAlignRatePerSec: 0,
        bankTurnRateBoost: 0,
      },
    }).skiFeel;

    // 1. Zero effect on gentle/flat groomed snow (12 deg -> ny = cos(12 deg) = 0.978 > 0.95 -> bankWeight === 0)
    const gentleTan12 = Math.tan(degToRad(12));
    const flatHarness = createAnalyticHarness({
      heightAt: (_x, z) => z * gentleTan12,
      surfaceTypeAt: () => 'packed',
      onPisteAt: () => true,
    });
    const solverFlatA = new JoltContactSolver(runtime, {
      skierRadius: skierDef.stats.collisionRadius,
      skierHeight: skierDef.stats.skierHeight,
    });
    const solverFlatB = new JoltContactSolver(runtime, {
      skierRadius: skierDef.stats.collisionRadius,
      skierHeight: skierDef.stats.skierHeight,
    });
    try {
      const physA = new SkiPhysics(defaultFeel);
      const physB = new SkiPhysics(disabledBankFeel);
      const poseA = createMutableSkierPose();
      const poseB = createMutableSkierPose();
      const surfA = createSurfaceSample();
      const surfB = createSurfaceSample();
      for (const p of [poseA, poseB]) {
        p.posX = 0;
        p.posZ = 0;
        p.posY = 0;
        p.velX = 4.5;
        p.velY = -18 * Math.sin(degToRad(12));
        p.velZ = -18 * Math.cos(degToRad(12));
        p.headingRad = 0;
        p.grounded = true;
      }
      const ctxA: PhysicsStepContext = {
        skierDef,
        surfaceQuery: flatHarness.surfaceQuery,
        terrain: flatHarness.terrain,
        pools,
        contactSolver: solverFlatA,
        surface: surfA,
        ramps: pools.ramps,
        skiTracks: pools.skiTracks,
        invulnerable: false,
      };
      const ctxB: PhysicsStepContext = {
        ...ctxA,
        contactSolver: solverFlatB,
        surface: surfB,
      };
      const intent = createMutablePlayerIntent();
      for (let t = 0; t < 40; t++) {
        intent.steer = t < 20 ? 0 : 0.4;
        physA.stepSkiing(FIXED_DT, intent, poseA, ctxA, outcomeA);
        physB.stepSkiing(FIXED_DT, intent, poseB, ctxB, outcomeB);
      }
      expect(poseA.headingRad).toBeCloseTo(poseB.headingRad, 10);
      expect(poseA.posX).toBeCloseTo(poseB.posX, 10);
      expect(poseA.posZ).toBeCloseTo(poseB.posZ, 10);
      expect(poseA.velX).toBeCloseTo(poseB.velX, 10);
      expect(poseA.velZ).toBeCloseTo(poseB.velZ, 10);
    } finally {
      solverFlatA.dispose();
      solverFlatB.dispose();
    }

    // 2. Smooth passive downhill heading alignment on a 43 deg groomed snow bank (zero longitudinal pitch)
    // with zero speed/energy injection, plus zero uphill energy pumping when carving uphill into the bank
    const bankTan43 = Math.tan(degToRad(43));
    const bankHarness = createAnalyticHarness({
      heightAt: (x, _z) => x * bankTan43,
      surfaceTypeAt: () => 'packed',
      onPisteAt: () => true,
    });
    const solverBankA = new JoltContactSolver(runtime, {
      skierRadius: skierDef.stats.collisionRadius,
      skierHeight: skierDef.stats.skierHeight,
    });
    const solverBankB = new JoltContactSolver(runtime, {
      skierRadius: skierDef.stats.collisionRadius,
      skierHeight: skierDef.stats.skierHeight,
    });
    try {
      const physA = new SkiPhysics(defaultFeel);
      const physB = new SkiPhysics(disabledBankFeel);
      const poseA = createMutableSkierPose();
      const poseB = createMutableSkierPose();
      const surfA = createSurfaceSample();
      const surfB = createSurfaceSample();
      for (const p of [poseA, poseB]) {
        p.posX = 8.0;
        p.posZ = 0;
        p.posY = 8.0 * bankTan43;
        p.velX = 0;
        p.velY = 0;
        p.velZ = -18.0;
        p.headingRad = 0;
        p.grounded = true;
      }
      const ctxA: PhysicsStepContext = {
        skierDef,
        surfaceQuery: bankHarness.surfaceQuery,
        terrain: bankHarness.terrain,
        pools,
        contactSolver: solverBankA,
        surface: surfA,
        ramps: pools.ramps,
        skiTracks: pools.skiTracks,
        invulnerable: false,
      };
      const ctxB: PhysicsStepContext = {
        ...ctxA,
        contactSolver: solverBankB,
        surface: surfB,
      };

      const g = defaultFeel.gravityMps2;
      const intent = createMutablePlayerIntent();
      intent.steer = 0;
      let prevEnergyA =
        0.5 * (poseA.velX ** 2 + poseA.velY ** 2 + poseA.velZ ** 2) + g * poseA.posY;
      let prevHeadingA = poseA.headingRad;

      for (let t = 0; t < 30; t++) {
        physA.stepSkiing(FIXED_DT, intent, poseA, ctxA, outcomeA);
        physB.stepSkiing(FIXED_DT, intent, poseB, ctxB, outcomeB);

        const curEnergyA =
          0.5 * (poseA.velX ** 2 + poseA.velY ** 2 + poseA.velZ ** 2) + g * poseA.posY;
        if (t > 1) {
          expect(curEnergyA).toBeLessThanOrEqual(prevEnergyA + 0.2);
          // Heading smoothly turns left/downhill (positive headingRad) without reversing
          expect(poseA.headingRad).toBeGreaterThanOrEqual(prevHeadingA - 1e-6);
        }
        prevEnergyA = curEnergyA;
        prevHeadingA = poseA.headingRad;
      }

      // Passive bank flow aligns heading smoothly downhill while disabled bank flow leaves heading fixed at 0
      expect(poseB.headingRad).toBeCloseTo(0, 5);
      expect(poseA.headingRad).toBeGreaterThan(0.15);
      expect(poseA.headingRad).toBeLessThan(1.2);

      // 3. Zero uphill energy pumping when actively steering uphill into the 43 deg groomed snow bank
      physA.reset();
      solverBankA.reset();
      poseA.posX = 4.0;
      poseA.posZ = 0;
      poseA.posY = 4.0 * bankTan43;
      poseA.velX = 9.0;
      poseA.velY = 9.0 * bankTan43;
      poseA.velZ = -14.0;
      poseA.headingRad = -Math.atan2(9.0, 14.0);
      poseA.carveAngleRad = 0;
      poseA.grounded = true;

      let prevUpEnergy =
        0.5 * (poseA.velX ** 2 + poseA.velY ** 2 + poseA.velZ ** 2) + g * poseA.posY;
      for (let t = 0; t < 40; t++) {
        intent.steer = 0.5;
        physA.stepSkiing(FIXED_DT, intent, poseA, ctxA, outcomeA);
        const curUpEnergy =
          0.5 * (poseA.velX ** 2 + poseA.velY ** 2 + poseA.velZ ** 2) + g * poseA.posY;
        if (t > 1) {
          expect(curUpEnergy).toBeLessThanOrEqual(prevUpEnergy + 0.35);
        }
        prevUpEnergy = curUpEnergy;
      }
    } finally {
      solverBankA.dispose();
      solverBankB.dispose();
    }
  });

  it('releases body-owned deck compounds, caps shapeCache at 128, and leaks 0 B WASM across repeated reset() cycles without dispose()', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    expect(runtime.getActiveWorldSlotCount()).toBe(0);

    const { terrain } = createAnalyticHarness({
      heightAt: () => 0,
      surfaceTypeAt: () => 'packed',
    });
    const solver = new JoltContactSolver(runtime, {
      skierRadius: 0.45,
      skierHeight: 1.7,
    });
    const shapeCache = (solver as unknown as { shapeCache: Map<string, unknown> }).shapeCache;
    const pools = new EntityPools();
    const runBatch = (): void => {
      for (let cycle = 0; cycle < 4; cycle++) {
        pools.clear();
        // 16 distinct curved bridge deck lengths (body-owned, never cached in shapeCache)
        for (let b = 0; b < 16; b++) {
          const deckDefId = b % 2 === 0 ? 'snow_bridge_suspension' : 'snow_bridge_arch';
          const len = 18.0 + b * 0.137 + cycle * 0.041;
          pools.decks.add(deckDefId, 1, b * 0.25, 0, -10 - (b % 4) * 2, 0, 0, 6.0, len, 1.5, 2.5, 0.8);
        }
        // 150 distinct scaled village building OBBs (exceeds MAX_SHAPE_CACHE_ENTRIES = 128)
        for (let s = 0; s < 150; s++) {
          const scale = 0.85 + s * 0.002 + cycle * 0.0003;
          pools.structures.add(
            'folk_cabin',
            1,
            (s % 10) * 1.5,
            0,
            -6 - Math.floor(s / 10) * 1.2,
            0,
            2.2 * scale,
            2.0 * scale,
            4.5 * scale,
            0.5 * scale,
            3.5 * scale,
            false,
            0,
            0.5,
          );
        }
        solver.syncWorld(0, 0, -10, FIXED_DT, terrain, pools, true);
        expect(shapeCache.size).toBeLessThanOrEqual(128);
        // Prune all decks & structures while bodies are live, then reset without disposing
        pools.decks.pruneBySegment(1, (kind, rm, mv) => solver.onPoolSlotRemoved(kind, rm, mv));
        pools.structures.pruneBySegment(1, (kind, rm, mv) => solver.onPoolSlotRemoved(kind, rm, mv));
        solver.finalizePoolsPruned(pools);
        solver.reset();
        expect(shapeCache.size).toBe(0);
      }
    };

    try {
      // Warm up Jolt's internal broadphase/allocator pools once
      runBatch();
      const freeBefore = runtime.getFreeMemory();

      runBatch();
      runBatch();
      const freeAfter = runtime.getFreeMemory();
      expect(freeBefore - freeAfter).toBe(0);
      expect(shapeCache.size).toBe(0);
    } finally {
      solver.dispose();
    }
    expect(runtime.getActiveWorldSlotCount()).toBe(0);
  });

  it('produces C0-continuous smooth normals across curved ridges and bails out near steep cliff creases', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const pools = new EntityPools();
    const outSmooth = createHeightPatchNormalOut();
    const outRaw = createHeightPatchNormalOut();
    const normalAngleDeg = (
      ax: number,
      ay: number,
      az: number,
      bx: number,
      by: number,
      bz: number,
    ): number =>
      (Math.acos(Math.min(1, Math.max(-1, ax * bx + ay * by + az * bz))) * 180) / Math.PI;

    // 1. Curved ridge mimicking an IslandDivider crest (1.25 m high, ~3.0 m half-width)
    const ridgeHarness = createAnalyticHarness({
      heightAt: (x, z) => {
        const u = Math.min(1, Math.abs(x) / 3.0);
        const hDiv = 1.25 * (1 - u) * (1 - u) * (1 + 2 * u);
        return hDiv + z * Math.tan(degToRad(12));
      },
      surfaceTypeAt: () => 'packed',
    });
    const solverRidge = new JoltContactSolver(runtime, { skierRadius: 0.55, skierHeight: 1.7 });
    try {
      solverRidge.syncWorld(0, 0, -4, FIXED_DT, ridgeHarness.terrain, pools, true);
      let prevNx = 0;
      let prevNy = 1;
      let prevNz = 0;
      let hasPrev = false;
      let maxSmoothJumpDeg = 0;
      let maxRawJumpDeg = 0;
      let prevRawNx = 0;
      let prevRawNy = 1;
      let prevRawNz = 0;
      const cos52 = Math.cos(degToRad(52));

      for (let x = -2.5; x <= 2.5; x += 0.05) {
        solverRidge.samplePatchSmoothNormal(x, -4, cos52, outSmooth);
        solverRidge.samplePatchNormal(x, -4, outRaw);
        expect(outSmooth.valid).toBe(true);
        expect(outSmooth.nearSteepCrease).toBe(false);
        if (hasPrev) {
          const dSmooth = normalAngleDeg(
            outSmooth.normalX,
            outSmooth.normalY,
            outSmooth.normalZ,
            prevNx,
            prevNy,
            prevNz,
          );
          const dRaw = normalAngleDeg(
            outRaw.normalX,
            outRaw.normalY,
            outRaw.normalZ,
            prevRawNx,
            prevRawNy,
            prevRawNz,
          );
          if (dSmooth > maxSmoothJumpDeg) maxSmoothJumpDeg = dSmooth;
          if (dRaw > maxRawJumpDeg) maxRawJumpDeg = dRaw;
        }
        prevNx = outSmooth.normalX;
        prevNy = outSmooth.normalY;
        prevNz = outSmooth.normalZ;
        prevRawNx = outRaw.normalX;
        prevRawNy = outRaw.normalY;
        prevRawNz = outRaw.normalZ;
        hasPrev = true;
      }
      // Smooth bilinear vertex normal avoids the sharp 0.5m facet snap across the ridge crest!
      expect(maxSmoothJumpDeg).toBeLessThan(2.5);
      expect(maxSmoothJumpDeg).toBeLessThan(maxRawJumpDeg);
    } finally {
      solverRidge.dispose();
    }

    // 2. Flat snow leading into a 65 deg cliff: bails out with nearSteepCrease === true near base
    const wallSlope = Math.tan(degToRad(65));
    const cliffHarness = createAnalyticHarness({
      heightAt: (_x, z) => (z < -6 ? (-6 - z) * wallSlope : 0),
      surfaceTypeAt: (_x, _z, ny) => (ny < 0.72 ? 'rock' : 'packed'),
    });
    const solverCliff = new JoltContactSolver(runtime, { skierRadius: 0.55, skierHeight: 1.7 });
    try {
      solverCliff.syncWorld(0, 0, -4, FIXED_DT, cliffHarness.terrain, pools, true);
      const cos52 = Math.cos(degToRad(52));
      solverCliff.samplePatchSmoothNormal(0, -5.6, cos52, outSmooth);
      expect(outSmooth.valid).toBe(false);
      expect(outSmooth.nearSteepCrease).toBe(true);

      // Well away from the cliff crease, smooth normal remains valid
      solverCliff.samplePatchSmoothNormal(0, -2.0, cos52, outSmooth);
      expect(outSmooth.valid).toBe(true);
      expect(outSmooth.nearSteepCrease).toBe(false);
      expect(outSmooth.normalY).toBeCloseTo(1, 5);
    } finally {
      solverCliff.dispose();
    }

    // 3. Single raised corner v01 creates a 54.7 deg Jolt v00->v11 diagonal triangle (0.50 > 0.4096)
    //    that the wrong v10->v01 diagonal pairing (0.25, 0.25) would miss.
    const diagSpikeHarness = createAnalyticHarness({
      heightAt: (x, z) => (Math.abs(x - 0.25) < 0.05 && Math.abs(z - 0.75) < 0.05 ? 0.5 : 0),
      surfaceTypeAt: () => 'packed',
    });
    const solverDiag = new JoltContactSolver(runtime, { skierRadius: 0.55, skierHeight: 1.7 });
    try {
      solverDiag.syncWorld(0, 0, 0, FIXED_DT, diagSpikeHarness.terrain, pools, true);
      const cos52 = Math.cos(degToRad(52));
      solverDiag.samplePatchSmoothNormal(0.5, 0.5, cos52, outSmooth);
      expect(outSmooth.valid).toBe(false);
      expect(outSmooth.nearSteepCrease).toBe(true);
    } finally {
      solverDiag.dispose();
    }
  });

  it('prefetches into a rebase-invariant toroidal height cache and respects dirtyRects invalidation', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const pools = new EntityPools();
    let evalCount = 0;
    let elevationBias = 0;
    let fieldRevision = 1;
    let originOffsetX = 0;
    let originOffsetY = 0;
    let originOffsetZ = 0;
    const dirtyRects: TerrainDirtyRect[] = [];

    const heightFn = (wx: number, wz: number) => {
      const absX = wx + originOffsetX;
      const absZ = wz + originOffsetZ;
      return (
        elevationBias +
        0.15 * absZ +
        0.4 * Math.sin(absX * 0.25) * Math.cos(absZ * 0.2) -
        originOffsetY
      );
    };

    const terrain: TerrainFieldView = {
      worldSeed: 7,
      get originOffsetX() { return originOffsetX; },
      get originOffsetY() { return originOffsetY; },
      get originOffsetZ() { return originOffsetZ; },
      get fieldRevision() { return fieldRevision; },
      get dirtyRects() { return dirtyRects; },
      stageIdTable: ['sunny-blue'],
      collectSpinesInBounds() {},
      evaluateHeight(wx, wz) {
        evalCount++;
        return heightFn(wx, wz);
      },
      evaluateColumn(_wx, _wz, out) { return out; },
      evaluate(_wx, _wz, out) { return out; },
      evaluateSample(_wx, _wz, out) { return out; },
      sampleColumnGrid() {},
      ackDirtyRects() { dirtyRects.length = 0; },
    };

    const solver = new JoltContactSolver(runtime, { skierRadius: 0.55, skierHeight: 1.7 });
    const patchOut = createHeightPatchNormalOut();

    try {
      // Initial sync populates [16..48] (33x33 = 1089 cells)
      solver.syncWorld(0, heightFn(0, 0), 0, FIXED_DT, terrain, pools, true);
      expect(evalCount).toBe(1089);

      // Advance smoothly in 0.5m steps from z=0 through recenter (>5.5m)
      let recenterTickEvals = -1;
      for (let step = 1; step <= 14; step++) {
        const z = -step * 0.5;
        const y = heightFn(0, z);
        const before = evalCount;
        solver.syncWorld(0, y, z, FIXED_DT, terrain, pools);
        const delta = evalCount - before;
        // On the recenter tick (step 12, z=-6.0), prefetch already cached the next strip
        if (step === 12) recenterTickEvals = delta;
      }
      expect(recenterTickEvals).toBeGreaterThanOrEqual(0);
      expect(recenterTickEvals).toBeLessThan(120);

      // Verify exact height parity on exact 0.5m lattice vertices (.25/.75) inside the recentered patch
      for (const x of [-3.75, -1.75, 0.25, 2.25]) {
        for (const z of [-9.75, -7.75, -5.75, -3.75]) {
          solver.samplePatchNormal(x, z, patchOut);
          expect(patchOut.valid).toBe(true);
          expect(Math.abs(patchOut.heightY - heightFn(x, z))).toBeLessThan(1e-5);
        }
      }

      // Apply 128m floating-origin rebase: cache stays valid with zero drift
      const dx = 128;
      const dy = -40;
      const dz = -128;
      originOffsetX += dx;
      originOffsetY += dy;
      originOffsetZ += dz;
      solver.shiftOrigin(dx, dy, dz);
      for (let step = 15; step <= 26; step++) {
        const x = -dx;
        const z = -step * 0.5 - dz;
        solver.syncWorld(x, heightFn(x, z), z, FIXED_DT, terrain, pools);
      }
      const checkX = -dx + 0.25;
      const checkZ = -11.75 - dz;
      solver.samplePatchNormal(checkX, checkZ, patchOut);
      expect(patchOut.valid).toBe(true);
      expect(Math.abs(patchOut.heightY - heightFn(checkX, checkZ))).toBeLessThan(1e-5);

      // Distant dirtyRect (250..280m away from patch center in abs coords) preserves prefetched heights
      const patchAbsZ = -12;
      elevationBias = 5.0;
      dirtyRects.push({ minAbsX: 250, maxAbsX: 280, minAbsZ: 250, maxAbsZ: 280 });
      fieldRevision = 2;
      solver.syncWorld(-dx, heightFn(-dx, -12 - dz), -12 - dz, FIXED_DT, terrain, pools);
      solver.samplePatchNormal(checkX, checkZ, patchOut);
      // Old cached/active elevation (~height without +5 bias) must still be served
      expect(patchOut.heightY).toBeLessThan(heightFn(checkX, checkZ) - 4.0);
      terrain.ackDirtyRects();

      // Overlapping dirtyRect around predicted next patch (±20m) invalidates prefetched cache
      dirtyRects.push({
        minAbsX: -20,
        maxAbsX: 20,
        minAbsZ: patchAbsZ - 20,
        maxAbsZ: patchAbsZ + 20,
      });
      fieldRevision = 3;
      const beforeOverlap = evalCount;
      solver.syncWorld(-dx, heightFn(-dx, -12 - dz), -12 - dz, FIXED_DT, terrain, pools);
      // Overlapping invalidation forces full re-evaluation of the active patch
      expect(evalCount - beforeOverlap).toBe(1089);
      solver.samplePatchNormal(checkX, checkZ, patchOut);
      expect(Math.abs(patchOut.heightY - heightFn(checkX, checkZ))).toBeLessThan(1e-5);
    } finally {
      solver.dispose();
    }
  });

  it('rejects uphill normal smearing across a steep 55 deg concave wall meeting a gentle 14 deg rim', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const skierDef = getSkierDef('skier_fox')!;
    const rimSlope = Math.tan(degToRad(14));
    const wallSlope = Math.tan(degToRad(55));
    // For z > -6: steep 55 deg downhill ramp dropping into z = -6; for z <= -6: gentle 14 deg exit rim
    const harness = createAnalyticHarness({
      heightAt: (_x, z) => (z > -6 ? (z + 6) * wallSlope : (z + 6) * rimSlope),
      surfaceTypeAt: () => 'packed',
      onPisteAt: () => true,
    });
    const pools = new EntityPools();
    const solver = new JoltContactSolver(runtime, { skierRadius: 0.55, skierHeight: 1.7 });
    const physics = new SkiPhysics();
    const pose = createMutableSkierPose();
    const surface = createSurfaceSample();
    const intent = createMutablePlayerIntent();
    const outcome = createPhysicsStepOutcome();
    const ctx: PhysicsStepContext = {
      skierDef,
      surfaceQuery: harness.surfaceQuery,
      terrain: harness.terrain,
      pools,
      contactSolver: solver,
      surface,
      ramps: pools.ramps,
      skiTracks: pools.skiTracks,
      invulnerable: false,
    };

    try {
      // Seed contact on the gentle 14 deg rim right past the 55 deg concave crease
      const startZ = -6.3;
      const startY = harness.terrain.evaluateHeight(0, startZ);
      pose.posX = 0;
      pose.posZ = startZ;
      pose.posY = startY + 0.06;
      pose.velX = 0;
      pose.velY = -20 * Math.sin(degToRad(14));
      pose.velZ = -20 * Math.cos(degToRad(14));
      pose.headingRad = 0;
      pose.grounded = true;
      pose.contactWeight = 1;

      const smoothCheck = createHeightPatchNormalOut();
      solver.syncWorld(0, startY, startZ, FIXED_DT, harness.terrain, pools, true);
      solver.samplePatchSmoothNormal(0, startZ, Math.cos(degToRad(70)), smoothCheck);

      // Even if samplePatchSmoothNormal returns a steep smeared normal under high snowWallMaxSlopeDeg,
      // SkiPhysics must reject it and never launch upward off the gentle 14 deg exit rim.
      let maxVelY = -Infinity;
      for (let t = 0; t < 6; t++) {
        physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
        if (pose.velY > maxVelY) maxVelY = pose.velY;
      }
      expect(maxVelY).toBeLessThan(0.5);
    } finally {
      solver.dispose();
    }
  });

  it('enforces per-character minSpeed with force-limited poling, halfpipe-turnout momentum, uphill stall-to-walk, and safety guards', () => {
    const runtime = resolveDefaultPhysicsRuntime()!;
    const intent = createMutablePlayerIntent();

    // 1. Flat packed snow equilibrium across all 4 selectable characters (Badger < Gnome < Fox < Jackalope)
    const flatPacked = createAnalyticHarness({
      heightAt: () => 0,
      surfaceTypeAt: () => 'packed',
      onPisteAt: () => true,
    });
    const endSpeeds: number[] = [];
    for (const skierId of ['skier_badger', 'skier_gnome', 'skier_fox', 'skier_jackalope'] as const) {
      const def = getSkierDef(skierId)!;
      const pools = new EntityPools();
      const solver = new JoltContactSolver(runtime, {
        skierRadius: def.stats.collisionRadius,
        skierHeight: def.stats.skierHeight,
      });
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const surf = createSurfaceSample();
      const outcome = createPhysicsStepOutcome();
      const ctx: PhysicsStepContext = {
        skierDef: def,
        surfaceQuery: flatPacked.surfaceQuery,
        terrain: flatPacked.terrain,
        pools,
        contactSolver: solver,
        surface: surf,
        ramps: pools.ramps,
        skiTracks: pools.skiTracks,
        invulnerable: false,
      };
      try {
        pose.posX = 0;
        pose.posY = 0;
        pose.posZ = 0;
        pose.velX = 0;
        pose.velY = 0;
        pose.velZ = -4.0;
        pose.headingRad = 0;
        pose.grounded = true;
        let sawPoling = false;
        let maxPhase = 0;
        for (let t = 0; t < 420; t++) {
          physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
          if (pose.poling) sawPoling = true;
          if (pose.polingPhaseRad > maxPhase) maxPhase = pose.polingPhaseRad;
          expect(pose.walking).toBe(false);
          expect(pose.speed).toBeLessThanOrEqual(def.stats.minSpeed + 0.05);
        }
        expect(sawPoling, `${skierId} activates poling below minSpeed`).toBe(true);
        expect(maxPhase, `${skierId} advances polingPhaseRad`).toBeGreaterThan(Math.PI * 2);
        expect(pose.speed, `${skierId} reaches near minSpeed on flat packed snow`).toBeGreaterThan(
          def.stats.minSpeed - 1.5,
        );
        endSpeeds.push(pose.speed);
      } finally {
        solver.dispose();
      }
    }
    expect(endSpeeds[0]!).toBeLessThan(endSpeeds[1]!);
    expect(endSpeeds[1]!).toBeLessThan(endSpeeds[2]!);
    expect(endSpeeds[2]!).toBeLessThan(endSpeeds[3]!);

    // 2. Badger on a gentle 2 deg downhill powder turnout with moderate carving stays >= 9.5 m/s
    const badgerDef = getSkierDef('skier_badger')!;
    const downTan2 = Math.tan(degToRad(2));
    const powderTurnout = createAnalyticHarness({
      heightAt: (_x, z) => z * downTan2,
      surfaceTypeAt: () => 'powder',
      onPisteAt: () => true,
    });
    {
      const pools = new EntityPools();
      const solver = new JoltContactSolver(runtime, {
        skierRadius: badgerDef.stats.collisionRadius,
        skierHeight: badgerDef.stats.skierHeight,
      });
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const surf = createSurfaceSample();
      const outcome = createPhysicsStepOutcome();
      const ctx: PhysicsStepContext = {
        skierDef: badgerDef,
        surfaceQuery: powderTurnout.surfaceQuery,
        terrain: powderTurnout.terrain,
        pools,
        contactSolver: solver,
        surface: surf,
        ramps: pools.ramps,
        skiTracks: pools.skiTracks,
        invulnerable: false,
      };
      try {
        pose.posX = 0;
        pose.posY = 0;
        pose.posZ = 0;
        pose.velX = 0;
        pose.velY = -7.0 * Math.sin(degToRad(2));
        pose.velZ = -7.0 * Math.cos(degToRad(2));
        pose.headingRad = 0;
        pose.grounded = true;
        const carveIntent = createMutablePlayerIntent();
        let sawPoling = false;
        let minPostWarmupSpeed = Infinity;
        for (let t = 0; t < 240; t++) {
          carveIntent.steer = Math.sin(t * 0.08) * 0.35;
          physics.stepSkiing(FIXED_DT, carveIntent, pose, ctx, outcome);
          if (pose.poling) sawPoling = true;
          expect(pose.walking).toBe(false);
          if (t >= 120 && pose.speed < minPostWarmupSpeed) {
            minPostWarmupSpeed = pose.speed;
          }
        }
        expect(sawPoling).toBe(true);
        expect(minPostWarmupSpeed).toBeGreaterThanOrEqual(9.5);
      } finally {
        solver.dispose();
      }
    }

    // 3. Pole force cap: gentle 2 deg uphill sustains forward poling;
    //    steep 14 deg uphill stalls into walking, then exits walking onto a flat/downhill crest
    const upTan2 = Math.tan(degToRad(2));
    const gentleUp = createAnalyticHarness({
      heightAt: (_x, z) => -z * upTan2,
      surfaceTypeAt: () => 'packed',
      onPisteAt: () => true,
    });
    {
      const pools = new EntityPools();
      const solver = new JoltContactSolver(runtime);
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const surf = createSurfaceSample();
      const outcome = createPhysicsStepOutcome();
      const ctx: PhysicsStepContext = {
        skierDef: badgerDef,
        surfaceQuery: gentleUp.surfaceQuery,
        terrain: gentleUp.terrain,
        pools,
        contactSolver: solver,
        surface: surf,
        ramps: pools.ramps,
        skiTracks: pools.skiTracks,
        invulnerable: false,
      };
      try {
        pose.posX = 0;
        pose.posY = 0;
        pose.posZ = 0;
        pose.velX = 0;
        pose.velY = 3.0 * Math.sin(degToRad(2));
        pose.velZ = -3.0 * Math.cos(degToRad(2));
        pose.headingRad = 0;
        pose.grounded = true;
        for (let t = 0; t < 180; t++) {
          physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
          expect(pose.walking).toBe(false);
        }
        expect(pose.poling).toBe(true);
        expect(pose.speed).toBeGreaterThan(7.5);
      } finally {
        solver.dispose();
      }
    }

    const upTan14 = Math.tan(degToRad(14));
    const downTan10 = Math.tan(degToRad(10));
    const ridge14 = createAnalyticHarness({
      heightAt: (_x, z) => (z >= -8 ? -z * upTan14 : 8 * upTan14 + (z + 8) * downTan10),
      surfaceTypeAt: () => 'packed',
      onPisteAt: () => true,
    });
    {
      const pools = new EntityPools();
      const solver = new JoltContactSolver(runtime);
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const surf = createSurfaceSample();
      const outcome = createPhysicsStepOutcome();
      const ctx: PhysicsStepContext = {
        skierDef: badgerDef,
        surfaceQuery: ridge14.surfaceQuery,
        terrain: ridge14.terrain,
        pools,
        contactSolver: solver,
        surface: surf,
        ramps: pools.ramps,
        skiTracks: pools.skiTracks,
        invulnerable: false,
      };
      try {
        pose.posX = 0;
        pose.posY = 0;
        pose.posZ = 0;
        pose.velX = 0;
        pose.velY = 3.5 * Math.sin(degToRad(14));
        pose.velZ = -3.5 * Math.cos(degToRad(14));
        pose.headingRad = 0;
        pose.grounded = true;
        let sawPoling = false;
        let enteredWalk = false;
        let exitedWalkAfterCrest = false;
        for (let t = 0; t < 480; t++) {
          physics.stepSkiing(FIXED_DT, intent, pose, ctx, outcome);
          if (pose.poling) sawPoling = true;
          if (pose.walking && !enteredWalk) enteredWalk = true;
          if (enteredWalk && !pose.walking && pose.posZ < -8.0) {
            exitedWalkAfterCrest = true;
            break;
          }
        }
        expect(sawPoling).toBe(true);
        expect(enteredWalk).toBe(true);
        expect(exitedWalkAfterCrest).toBe(true);
      } finally {
        solver.dispose();
      }
    }

    // 4. Safety guards: braking, rock, steep 60 deg snow wall, and Goal Stage suppress poling
    const wallSlope60 = Math.tan(degToRad(60));
    const wall60Harness = createAnalyticHarness({
      heightAt: (x, _z) => (x <= 0 ? 0 : x * wallSlope60),
      surfaceTypeAt: () => 'packed',
      onPisteAt: () => true,
    });
    const rockFlatHarness = createAnalyticHarness({
      heightAt: () => 0,
      surfaceTypeAt: () => 'rock',
      onPisteAt: () => false,
    });
    const checkGuard = (
      harness: ReturnType<typeof createAnalyticHarness>,
      setup: (pose: ReturnType<typeof createMutableSkierPose>, guardIntent: ReturnType<typeof createMutablePlayerIntent>) => void,
      inGoalStage = false,
    ): boolean => {
      const pools = new EntityPools();
      const solver = new JoltContactSolver(runtime);
      const physics = new SkiPhysics();
      const pose = createMutableSkierPose();
      const surf = createSurfaceSample();
      const outcome = createPhysicsStepOutcome();
      const guardIntent = createMutablePlayerIntent();
      setup(pose, guardIntent);
      const ctx: PhysicsStepContext = {
        skierDef: badgerDef,
        surfaceQuery: harness.surfaceQuery,
        terrain: harness.terrain,
        pools,
        contactSolver: solver,
        surface: surf,
        ramps: pools.ramps,
        skiTracks: pools.skiTracks,
        invulnerable: false,
        inGoalStage,
      };
      try {
        let everPoled = false;
        for (let t = 0; t < 20; t++) {
          physics.stepSkiing(FIXED_DT, guardIntent, pose, ctx, outcome);
          if (pose.poling) everPoled = true;
        }
        return everPoled;
      } finally {
        solver.dispose();
      }
    };

    expect(
      checkGuard(flatPacked, (p, gi) => {
        p.velZ = -4.0;
        gi.brake = true;
        gi.brakeAmount = 1.0;
      }),
    ).toBe(false);
    expect(
      checkGuard(rockFlatHarness, (p) => {
        p.velZ = -4.0;
      }),
    ).toBe(false);
    expect(
      checkGuard(wall60Harness, (p) => {
        p.posX = 3.0;
        p.posY = 3.0 * wallSlope60;
        p.velX = 0;
        p.velY = 0;
        p.velZ = -12.0;
      }),
    ).toBe(false);
    expect(
      checkGuard(
        flatPacked,
        (p) => {
          p.velZ = -4.0;
        },
        true,
      ),
    ).toBe(false);
  });
});
