import { describe, expect, it, vi } from 'vitest';
import { getCampaignLevelDef } from '../../content/campaignLevels';
import {
  STAGE_BLIZZARD_RIDGE,
  STAGE_GRANITE_GORGE,
  STAGE_ICY_BLACK,
  STAGE_SUNNY_BLUE,
} from '../../content/stages';
import { EventBus } from '../../core/eventBus';
import { FIXED_DT } from '../../core/fixedLoop';
import { wrapAngle } from '../../core/math';
import { createStubTerrainField } from '../../test/simTestFixtures';
import {
  createMountainColumnOut,
  createMutablePlayerIntent,
  createSpineFrameOut,
  createSpineProjectionOut,
  createTerrainGridSampleOut,
  type MountainSpineSource,
  type SimEventMap,
  type SpineView,
  type TerrainFieldView,
} from '../contracts';
import { buildCampaignTreeConfig } from '../campaignController';
import { EntityPools, type PoolPruneKind } from '../entityPools';
import { LayoutEngine } from '../layoutEngine';
import { MountainField } from '../mountainField';
import {
  COS_MAX_CLIMBABLE_SLOPE as JOLT_COS_MAX_CLIMBABLE_SLOPE,
  JoltContactSolver,
} from '../physics/joltContactSolver';
import { resolveDefaultPhysicsRuntime } from '../physics/joltRuntime';
import { COS_MAX_CLIMBABLE_SLOPE } from '../physics/worldContactSolver';
import { SkiSimulation } from '../skiSimulation';
import { TrailSegment } from '../trailSegment';
import { TrailSpine } from '../trailSpine';
import { TrailWindow } from '../trailWindow';

function getRuntime() {
  const rt = resolveDefaultPhysicsRuntime();
  if (!rt) throw new Error('Jolt test runtime not initialized');
  return rt;
}

function makeHeightField(heightFn: (wx: number, wz: number) => number): TerrainFieldView {
  return createStubTerrainField({
    evaluateHeight: (wx, wz) => heightFn(wx, wz),
    sampleColumnGrid: (originAbsX, originAbsZ, cols, rows, stepM, blockOriginY, out) => {
      for (let r = 0; r < rows; r++) {
        const wz = originAbsZ + r * stepM;
        const rowOff = r * cols;
        for (let c = 0; c < cols; c++) {
          const wx = originAbsX + c * stepM;
          const idx = rowOff + c;
          const h = heightFn(wx, wz);
          out.heights[idx] = h - blockOriginY;
          out.macroY[idx] = h - blockOriginY;
          out.normals[idx * 3] = 0;
          out.normals[idx * 3 + 1] = 1;
          out.normals[idx * 3 + 2] = 0;
        }
      }
    },
  });
}

function makeSpineSource(spines: readonly SpineView[]): MountainSpineSource {
  return {
    elevationSpines: spines,
    collectSpinesInBounds(_minX, _maxX, _minZ, _maxZ, _padM, outSpines) {
      outSpines.length = 0;
      for (let i = 0; i < spines.length; i++) outSpines.push(spines[i]!);
    },
  };
}

function makeSpineConfig(
  overrides: Partial<ConstructorParameters<typeof TrailSpine>[0]> = {},
): ConstructorParameters<typeof TrailSpine>[0] & { readonly endHalfWidth: number } {
  return {
    id: 1,
    stage: STAGE_SUNNY_BLUE,
    seed: 42,
    startDistanceM: 0,
    length: 280,
    startPosX: 0,
    startPosY: 0,
    startPosZ: 0,
    startYawRad: 0,
    startPitchRad: -0.22,
    startHalfWidth: 16,
    hasFork: false,
    leftStageId: null,
    rightStageId: null,
    isForkChild: false,
    forkSide: 'none',
    seamWorldX: 0,
    seamWorldY: 0,
    seamWorldZ: 0,
    seamYawRad: 0,
    avoidSpines: [],
    ...overrides,
    endHalfWidth: overrides.endHalfWidth ?? 16,
  };
}

describe('WS-3 Sim, Physics & Controller Regressions', () => {
  it('BUG-SIM-01: defers Goal Stage latch while in active helicopter airlift (zero mid-air drop) and keeps depart phase', () => {
    const bus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ eventBus: bus, physicsRuntime: getRuntime() });
    sim.startCampaignLevel(1, 'start');

    const internal = sim as unknown as {
      trailWindow: {
        curr: {
          id: number;
          length: number;
          isGoalStage: boolean;
          sampleSpineFrame: (s: number, out: ReturnType<typeof createSpineFrameOut>) => void;
        };
        nextLeft: {
          id: number;
          length: number;
          isGoalStage: boolean;
          sampleSpineFrame: (s: number, out: ReturnType<typeof createSpineFrameOut>) => void;
        } | null;
        nextCenter: {
          id: number;
          length: number;
          isGoalStage: boolean;
          sampleSpineFrame: (s: number, out: ReturnType<typeof createSpineFrameOut>) => void;
        } | null;
        updateProgression: (
          id: number,
          s: number,
          pruneDist: number,
          x: number,
          z: number,
        ) => { prunedIds: number[] };
      };
      airliftController: {
        onWipeoutStarted: (mode: 'local' | 'safeX') => void;
        targetSegmentId: number;
        targetS: number;
      };
      state: {
        currSkier: { posX: number; posY: number; posZ: number; groundY: number; grounded: boolean };
        skierState: string;
        wipeoutTimerSec: number;
        airlift: {
          active: boolean;
          phase: string;
          startX: number;
          startY: number;
          startZ: number;
          targetX: number;
          targetY: number;
          targetZ: number;
        };
      };
      awaitingStartPushOff: boolean;
    };

    const frame = createSpineFrameOut();
    for (
      let i = 0;
      i < 10 && !internal.trailWindow.nextLeft?.isGoalStage && !internal.trailWindow.nextCenter?.isGoalStage;
      i++
    ) {
      const next = internal.trailWindow.nextCenter ?? internal.trailWindow.nextLeft!;
      next.sampleSpineFrame(next.length * 0.5, frame);
      internal.trailWindow.updateProgression(next.id, next.length * 0.5, 40, frame.posX, frame.posZ);
    }
    const goalSeg = internal.trailWindow.nextCenter?.isGoalStage
      ? internal.trailWindow.nextCenter
      : internal.trailWindow.nextLeft;
    expect(goalSeg?.isGoalStage).toBe(true);

    internal.awaitingStartPushOff = false;
    internal.trailWindow.curr.sampleSpineFrame(internal.trailWindow.curr.length - 5, frame);
    internal.state.currSkier.posX = frame.posX;
    internal.state.currSkier.posY = frame.posY;
    internal.state.currSkier.posZ = frame.posZ;
    internal.state.skierState = 'wipeout';
    internal.state.wipeoutTimerSec = 0.05;
    internal.airliftController.onWipeoutStarted('safeX');

    const goalFrame = createSpineFrameOut();

    const intent = createMutablePlayerIntent();
    let droppedHighAltitude = false;
    let sawTouchdown = false;
    let altitudeAtTouchdown = Infinity;
    let groundedAtTouchdown = false;
    let phaseAtTouchdown = '';
    let latchedGoalStage = false;

    for (let tick = 0; tick < 360; tick++) {
      const stBefore = sim.getState();
      const wasAirlift = stBefore.skierState === 'airlift';
      if (wasAirlift && stBefore.airlift.phase === 'hoist') {
        goalSeg!.sampleSpineFrame(25, goalFrame);
        internal.airliftController.targetSegmentId = goalSeg!.id;
        internal.airliftController.targetS = 25;
        internal.state.airlift.targetX = goalFrame.posX;
        internal.state.airlift.targetY = goalFrame.posY;
        internal.state.airlift.targetZ = goalFrame.posZ;
      }
      sim.step(FIXED_DT, intent);
      const st = sim.getState();
      if (wasAirlift && st.skierState === 'skiing') {
        sawTouchdown = true;
        altitudeAtTouchdown = st.currSkier.posY - st.currSkier.groundY;
        groundedAtTouchdown = st.currSkier.grounded;
        phaseAtTouchdown = st.airlift.phase;
        if (altitudeAtTouchdown >= 5.0 && !st.currSkier.grounded) {
          droppedHighAltitude = true;
        }
      }
      if (sawTouchdown && st.campaign.inGoalStage) {
        latchedGoalStage = true;
        break;
      }
    }

    expect(sawTouchdown).toBe(true);
    expect(droppedHighAltitude).toBe(false);
    expect(altitudeAtTouchdown).toBeLessThan(1.0);
    expect(groundedAtTouchdown).toBe(true);
    expect(phaseAtTouchdown).toBe('depart');
    expect(latchedGoalStage).toBe(true);
    sim.dispose();
  });

  it('BUG-SIM-01/04: local wipeout during helicopter depart uses character wipeoutRecoverySec and does not defer Goal Stage latch', () => {
    const bus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ eventBus: bus, physicsRuntime: getRuntime() });
    sim.startCampaignLevel(1, 'start');
    expect(sim.jumpToGoalStageForQA()).toBe(true);

    const internal = sim as unknown as {
      state: {
        skierState: string;
        wipeoutTimerSec: number;
        wipeoutDurationSec: number;
        airlift: { active: boolean; phase: string };
      };
      campaignController: { state: { inGoalStage: boolean; goalReachedLatched: boolean } };
      awaitingStartPushOff: boolean;
    };

    // Simulate active helicopter depart after a prior airlift, followed by a local wipeout
    internal.awaitingStartPushOff = false;
    internal.state.skierState = 'wipeout';
    internal.state.wipeoutTimerSec = 0.5;
    internal.state.airlift.active = true;
    internal.state.airlift.phase = 'depart';

    // setSkier must use character wipeoutRecoverySec (not airliftTumbleSec ~0.95s)
    sim.setSkier('skier_fox');
    expect(sim.getState().wipeoutDurationSec).toBeGreaterThan(1.1);

    // Goal Stage latch must NOT be deferred during local wipeout in 'depart' phase
    internal.campaignController.state.inGoalStage = false;
    internal.campaignController.state.goalReachedLatched = false;
    sim.step(FIXED_DT, createMutablePlayerIntent());
    expect(sim.getState().campaign.inGoalStage).toBe(true);
    sim.dispose();
  });

  it('BUG-SIM-02: JoltContactSolver rolling sub-rect SetHeights clamps inner/outer apron borders across all 4 cardinal and diagonal directions', () => {
    const runtime = getRuntime();
    const cases: Array<{
      name: string;
      heightFn: (wx: number, wz: number) => number;
      move: (i: number) => [number, number];
      check: (
        getY: (c: number, r: number) => number,
      ) => Array<{ a: number; b: number }>;
    }> = [
      {
        name: '-Z',
        heightFn: (_wx, wz) => (wz > -10 ? 0 : -40),
        move: (i) => [0, -6 * i],
        check: (getY) => [
          { a: getY(32, 15), b: getY(32, 16) },
          { a: getY(32, 14), b: getY(32, 16) },
          { a: getY(32, 49), b: getY(32, 48) },
        ],
      },
      {
        name: '+Z',
        heightFn: (_wx, wz) => (wz < 10 ? 0 : -40),
        move: (i) => [0, 6 * i],
        check: (getY) => [
          { a: getY(32, 15), b: getY(32, 16) },
          { a: getY(32, 14), b: getY(32, 16) },
          { a: getY(32, 49), b: getY(32, 48) },
        ],
      },
      {
        name: '-X',
        heightFn: (wx, _wz) => (wx > -10 ? 0 : -40),
        move: (i) => [-6 * i, 0],
        check: (getY) => [
          { a: getY(15, 32), b: getY(16, 32) },
          { a: getY(14, 32), b: getY(16, 32) },
          { a: getY(49, 32), b: getY(48, 32) },
        ],
      },
      {
        name: '+X',
        heightFn: (wx, _wz) => (wx < 10 ? 0 : -40),
        move: (i) => [6 * i, 0],
        check: (getY) => [
          { a: getY(15, 32), b: getY(16, 32) },
          { a: getY(14, 32), b: getY(16, 32) },
          { a: getY(49, 32), b: getY(48, 32) },
        ],
      },
      {
        name: 'diagonal (-X, -Z)',
        heightFn: (wx, wz) => (wx + wz > -16 ? 0 : -40),
        move: (i) => [-6 * i, -6 * i],
        check: (getY) => [
          { a: getY(14, 14), b: getY(16, 16) },
          { a: getY(15, 15), b: getY(16, 16) },
          { a: getY(49, 14), b: getY(48, 16) },
          { a: getY(14, 49), b: getY(16, 48) },
          { a: getY(49, 49), b: getY(48, 48) },
        ],
      },
    ];

    for (const tc of cases) {
      const solver = new JoltContactSolver(runtime);
      const pools = new EntityPools();
      const stepField = makeHeightField(tc.heightFn);
      solver.syncWorld(0, 0, 0, FIXED_DT, stepField, pools, true);
      for (let i = 1; i <= 10; i++) {
        const [x, z] = tc.move(i);
        const gy = tc.heightFn(x, z);
        solver.syncWorld(x, gy, z, FIXED_DT, stepField, pools, false);
      }
      const s = solver as unknown as {
        hfShape: { GetPosition: (c: number, r: number) => { GetY: () => number } };
      };
      const getY = (c: number, r: number) => s.hfShape.GetPosition(c, r).GetY();
      for (const pair of tc.check(getY)) {
        expect(Math.abs(pair.a - pair.b), tc.name).toBeLessThan(1e-3);
      }
      solver.dispose();
    }
  });

  it('BUG-SIM-03: stationary skier still syncs patrolling bears entering and exiting the 50m Jolt bubble', () => {
    const runtime = getRuntime();
    const solver = new JoltContactSolver(runtime);
    const pools = new EntityPools();
    const field = makeHeightField(() => 0);

    pools.creatures.add('grizzly_bear', 1, 0, 0, -55, 0, 1, 0, 0, 0, -55, 6, 1);

    const internal = solver as unknown as {
      activeBubbleIndices: number[];
      hasNearbyObstacle: boolean;
    };
    solver.syncWorld(0, 0, 0, FIXED_DT, field, pools, true);
    expect(internal.activeBubbleIndices.length).toBe(0);

    // Bear patrols right up to stationary skier at z=-1; skier moves 0m (< BUBBLE_RESYNC_DIST_M)
    pools.creatures.posZ[0] = -1;
    solver.syncWorld(0, 0, 0, FIXED_DT, field, pools, false);
    expect(internal.activeBubbleIndices.length).toBe(1);
    expect(internal.hasNearbyObstacle).toBe(true);

    // Bear patrols back outside exit hysteresis radius; bubble cleans up cleanly
    pools.creatures.posZ[0] = -65;
    solver.syncWorld(0, 0, 0, FIXED_DT, field, pools, false);
    expect(internal.activeBubbleIndices.length).toBe(0);
    expect(internal.hasNearbyObstacle).toBe(false);
    solver.dispose();
  });

  it('BUG-SIM-04: setSkier clamps active wipeoutTimerSec and invulnerableTimerSec to new character durations', () => {
    const bus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ eventBus: bus, physicsRuntime: getRuntime() });
    sim.setSkier('skier_fox');
    const foxDur = sim.getState().wipeoutDurationSec;
    sim.setSkier('skier_badger');
    const badgerDur = sim.getState().wipeoutDurationSec;
    sim.setSkier('skier_jackalope');
    const jackDur = sim.getState().wipeoutDurationSec;

    const slowId =
      jackDur >= foxDur && jackDur >= badgerDur
        ? 'skier_jackalope'
        : foxDur >= badgerDur
          ? 'skier_fox'
          : 'skier_badger';
    const fastId =
      badgerDur <= foxDur && badgerDur <= jackDur
        ? 'skier_badger'
        : foxDur <= jackDur
          ? 'skier_fox'
          : 'skier_jackalope';

    sim.setSkier(slowId);
    const slowDur = sim.getState().wipeoutDurationSec;
    sim.triggerWipeoutForQA();
    expect(sim.getState().wipeoutTimerSec).toBeCloseTo(slowDur, 4);

    // Also set a large active invulnerability timer to verify both timers are clamped
    const internal = sim as unknown as { state: { invulnerableTimerSec: number } };
    internal.state.invulnerableTimerSec = 99;

    sim.setSkier(fastId);
    expect(sim.getState().wipeoutDurationSec).toBeLessThan(slowDur);
    expect(sim.getState().wipeoutTimerSec).toBeLessThanOrEqual(sim.getState().wipeoutDurationSec);
    expect(sim.getState().invulnerableTimerSec).toBeLessThanOrEqual(
      sim.getState().invulnerableDurationSec,
    );
    sim.dispose();
  });

  it('BUG-SIM-05: state.elapsedSec stays paused during awaitingStartPushOff so sunset drain rate starts at base rate', () => {
    const bus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ eventBus: bus, physicsRuntime: getRuntime() });
    sim.reset(1337, undefined, { gameMode: 'sunset', startStationary: true });

    const idleIntent = createMutablePlayerIntent();
    for (let i = 0; i < 60 * 120; i++) {
      sim.step(FIXED_DT, idleIntent);
    }
    expect(sim.getState().pushOff.ready).toBe(true);
    expect(sim.getState().pushOff.context).toBe('start');
    expect(sim.getState().elapsedSec).toBe(0);

    const launchIntent = createMutablePlayerIntent();
    launchIntent.pushOff = true;
    sim.step(FIXED_DT, launchIntent);

    expect(sim.getState().elapsedSec).toBeCloseTo(FIXED_DT, 6);
    expect(sim.getState().clockDrainRate).toBeLessThan(1.1);
    sim.dispose();
  });

  it('BUG-SIM-06: DebugDrawBuffer includes trailWindow.nextCenter on 3-way Goal Stage split', () => {
    const bus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ eventBus: bus, physicsRuntime: getRuntime() });
    sim.startCampaignLevel(1, 'start');
    expect(sim.jumpToGoalStageForQA()).toBe(true);
    sim.setDebugDrawEnabled(true);

    const st = sim.getState();
    const nextCenter = st.trailWindow.nextCenter;
    expect(nextCenter).not.toBeNull();

    const segIds: number[] = [];
    for (let i = 0; i < st.debugDraw.safePathPointCount; i++) {
      segIds.push(st.debugDraw.safePathSegmentIds[i]!);
    }
    expect(segIds).toContain(st.trailWindow.curr.id);
    expect(segIds).toContain(st.trailWindow.nextLeft!.id);
    expect(segIds).toContain(st.trailWindow.nextRight!.id);
    expect(segIds).toContain(nextCenter!.id);
    sim.dispose();
  });

  it('BUG-SIM-07: debugDrawBuffer skierPos stays synchronized on closing -> hold chapter swap tick', () => {
    const bus = new EventBus<SimEventMap>();
    const sim = new SkiSimulation({ eventBus: bus, physicsRuntime: getRuntime() });
    sim.startCampaignLevel(1, 'start');
    sim.setDebugDrawEnabled(true);

    const internal = sim as unknown as {
      state: { timeRemainingSec: number };
      awaitingStartPushOff: boolean;
    };
    internal.awaitingStartPushOff = false;
    internal.state.timeRemainingSec = 0.001;

    const intent = createMutablePlayerIntent();
    let sawSwapTick = false;
    let currPosYAtSwap = 0;
    let debugSkierPosYAtSwap = 0;

    for (let tick = 0; tick < 600; tick++) {
      const prevPhase = sim.getState().campaign.transition.phase;
      sim.step(FIXED_DT, intent);
      const nextPhase = sim.getState().campaign.transition.phase;
      if (prevPhase === 'closing' && nextPhase === 'hold') {
        sawSwapTick = true;
        currPosYAtSwap = sim.getState().currSkier.posY;
        debugSkierPosYAtSwap = sim.getState().debugDraw.skierPos[1]!;
        break;
      }
    }

    expect(sawSwapTick).toBe(true);
    expect(Math.abs(currPosYAtSwap - debugSkierPosYAtSwap)).toBeLessThan(1e-3);
    sim.dispose();
  });

  it('PERF-SIM-02: incremental segment pruning removes only evicted bodies across hazards/ramps/creatures/structures, remaps swap-removed indices, and skips broadphase optimize when 0 evicted', () => {
    const runtime = getRuntime();
    const solver = new JoltContactSolver(runtime);
    const pools = new EntityPools();
    const field = makeHeightField(() => 0);

    // Populate hazards, ramps, creatures, and structures across segments 1, 2, 3, and far 99
    pools.hazards.add('rock_small', 1, 2, 0, -5, 0, 1.0, 0, 1, 0, 1.2, 1.2, true);
    pools.hazards.add('rock_small', 2, -2, 0, -6, 0, 1.0, 0, 1, 0, 1.2, 1.2, true);
    pools.hazards.add('rock_small', 2, 3, 0, -8, 0, 1.0, 0, 1, 0, 1.2, 1.2, true);
    pools.hazards.add('rock_small', 99, 0, 0, -200, 0, 1.0, 0, 1, 0, 1.2, 1.2, true);

    pools.ramps.add('ski_ramp_standard', 1, -6, 0, -10, 0, -0.2, 5, 8, 1.5, 16);
    pools.ramps.add('ski_ramp_standard', 2, 6, 0, -12, 0, -0.2, 5, 8, 1.5, 16);

    pools.creatures.add('grizzly_bear', 1, -4, 0, -14, 0, 1, 0, 0, -4, -14, 6, 1);
    pools.creatures.add('grizzly_bear', 3, 4, 0, -15, 0, 1, 0, 0, 4, -15, 6, -1);

    pools.structures.add('building_folk_aframe', 1, -12, 0, -18, 0, 3, 3, 5, 2, 4.5, true, 5, 0);
    pools.structures.add('building_folk_aframe', 2, 12, 0, -20, 0, 3, 3, 5, 2, 4.5, true, 5, 0);

    solver.syncWorld(0, 0, 0, FIXED_DT, field, pools, true);

    const internal = solver as unknown as {
      activeBubbleIndices: number[];
      hazardSlotToBubble: Int32Array;
      rampSlotToBubble: Int32Array;
      creatureSlotToBubble: Int32Array;
      structureSlotToBubble: Int32Array;
      bubbleSlots: Array<{ active: boolean; poolIndex: number; bodyIndex: number }>;
      bodyPoolIdxByIndex: Int32Array;
    };
    // 3 nearby hazards + 2 ramps + 2 creatures + 2 structures = 9 active bubble bodies
    expect(internal.activeBubbleIndices.length).toBe(9);

    const swapCb = (
      kind: PoolPruneKind,
      removedIdx: number,
      movedFromIdx: number,
    ) => solver.onPoolSlotRemoved(kind, removedIdx, movedFromIdx);

    const optSpy = vi.spyOn(runtime.physicsSystem, 'OptimizeBroadPhase');

    // Prune segment 99 (outside bubble -> 0 active Jolt bodies evicted -> zero OptimizeBroadPhase)
    pools.pruneBySegment(99, swapCb);
    solver.finalizePoolsPruned(pools);
    expect(optSpy).not.toHaveBeenCalled();
    expect(internal.activeBubbleIndices.length).toBe(9);

    // Add a second segment-1 hazard at the tail so slot 0's swap-remove pulls another segment-1 body
    pools.hazards.add('rock_small', 1, -3, 0, -9, 0, 1.0, 0, 1, 0, 1.2, 1.2, true);
    solver.syncWorld(0, 0, 0, FIXED_DT, field, pools, false);
    expect(internal.activeBubbleIndices.length).toBe(10);

    // Multi-segment prune (segments 1 and 3 together in one batch before finalizePoolsPruned)
    pools.pruneBySegment(1, swapCb);
    pools.pruneBySegment(3, swapCb);
    solver.finalizePoolsPruned(pools);
    expect(optSpy).toHaveBeenCalledTimes(1);
    expect(pools.hazards.count).toBe(2);
    expect(pools.ramps.count).toBe(1);
    expect(pools.creatures.count).toBe(0);
    expect(pools.structures.count).toBe(1);
    expect(internal.activeBubbleIndices.length).toBe(4);

    // Verify every surviving swap-remapped slot across hazards, ramps, and structures matches live Jolt bodies
    const verifyPoolMap = (count: number, map: Int32Array) => {
      for (let poolIdx = 0; poolIdx < count; poolIdx++) {
        const bSlotIdx = map[poolIdx]!;
        expect(bSlotIdx).toBeGreaterThanOrEqual(0);
        const bSlot = internal.bubbleSlots[bSlotIdx]!;
        expect(bSlot.active).toBe(true);
        expect(bSlot.poolIndex).toBe(poolIdx);
        expect(internal.bodyPoolIdxByIndex[bSlot.bodyIndex]).toBe(poolIdx);
      }
    };
    verifyPoolMap(pools.hazards.count, internal.hazardSlotToBubble);
    verifyPoolMap(pools.ramps.count, internal.rampSlotToBubble);
    verifyPoolMap(pools.structures.count, internal.structureSlotToBubble);
    expect(internal.hazardSlotToBubble[2]).toBe(-1);
    expect(internal.hazardSlotToBubble[3]).toBe(-1);
    expect(internal.rampSlotToBubble[1]).toBe(-1);
    expect(internal.creatureSlotToBubble[0]).toBe(-1);
    expect(internal.creatureSlotToBubble[1]).toBe(-1);
    expect(internal.structureSlotToBubble[1]).toBe(-1);

    optSpy.mockRestore();
    solver.dispose();
  });

  it('ABS-SIM-04: COS_MAX_CLIMBABLE_SLOPE is shared through worldContactSolver and re-exported by joltContactSolver', () => {
    expect(COS_MAX_CLIMBABLE_SLOPE).toBe(JOLT_COS_MAX_CLIMBABLE_SLOPE);
    expect(COS_MAX_CLIMBABLE_SLOPE).toBeCloseTo(Math.cos((52 * Math.PI) / 180), 8);
  });
});

describe('WS-3 Terrain, Spline, Layout & Rebase Regressions', () => {
  it('BUG-TERR-01: TrailSpine RK2 midK uses smoothed repulsion so lutCurvature matches dYaw/ds', () => {
    const spineA = new TrailSpine(
      makeSpineConfig({ id: 1, seed: 42, startPosX: 0, isForkChild: true, forkSide: 'left' }),
    );
    const spineB = new TrailSpine(
      makeSpineConfig({
        id: 2,
        seed: 43,
        startPosX: 28,
        isForkChild: true,
        forkSide: 'right',
        avoidSpines: [spineA],
      }),
    );

    const f0 = createSpineFrameOut();
    const f1 = createSpineFrameOut();
    let maxDiff = 0;
    for (let s = 20; s < 200; s++) {
      spineB.sampleSpineFrame(s, f0);
      spineB.sampleSpineFrame(s + 1, f1);
      const dYawDs = wrapAngle(f1.yawRad - f0.yawRad);
      const diff = Math.abs(dYawDs - f0.curvature);
      if (diff > maxDiff) maxDiff = diff;
    }

    // Previously spiked to ~0.0049 rad/m from unsmoothed avoidRepelScratch in RK2 midK
    expect(maxDiff).toBeLessThan(0.001);
  });

  it('BUG-TERR-02: non-forking TrailSpine smoothly blends endHalfWidth across seam with zero width step and safe curvature', () => {
    const win = new TrailWindow();
    const fEnd = createSpineFrameOut();
    const fNext = createSpineFrameOut();
    const fSample = createSpineFrameOut();

    let checked = 0;
    let maxStep = 0;
    let maxCurvProd = 0;
    for (let levelNumber = 1; levelNumber <= 12; levelNumber++) {
      const level = getCampaignLevelDef(levelNumber)!;
      win.reset(levelNumber * 17, level.startStageId, {
        forkMode: 'normal',
        progressiveDifficulty: false,
        campaignTree: buildCampaignTreeConfig(level),
        startWithLevelEntry: true,
      });
      if (!win.curr.fork.hasFork && win.nextLeft) {
        checked++;
        win.curr.sampleSpineFrame(win.curr.length, fEnd);
        win.nextLeft.sampleSpineFrame(0, fNext);
        const step = Math.abs(fEnd.halfWidth - fNext.halfWidth);
        if (step > maxStep) maxStep = step;

        for (let s = 0; s <= win.curr.length; s += 2) {
          win.curr.sampleSpineFrame(s, fSample);
          const prod = Math.abs(fSample.curvature) * (fSample.halfWidth + win.curr.skirtWidth);
          if (prod > maxCurvProd) maxCurvProd = prod;
        }
        // Flat seam invariant preserved
        expect(Math.abs(fEnd.curvature)).toBeLessThan(1e-4);
        expect(Math.abs(fEnd.bankRad)).toBeLessThan(1e-4);
      }
    }

    expect(checked).toBeGreaterThan(0);
    expect(maxStep).toBeLessThan(1e-3);
    expect(maxCurvProd).toBeLessThanOrEqual(0.4);
  });

  it('BUG-TERR-04: TerrainStripEvaluator normalizes downhillAcc across the 120m far-blend boundary', () => {
    const sp1 = new TrailSpine(
      makeSpineConfig({ id: 1, seed: 10, length: 300, startPosX: 0, startPitchRad: -0.25 }),
    );
    const sp2 = new TrailSpine(
      makeSpineConfig({
        id: 2,
        seed: 20,
        length: 300,
        startPosX: 260,
        startPosY: -40,
        startYawRad: -0.85,
        startPitchRad: -0.25,
      }),
    );

    const field = new MountainField(makeSpineSource([sp1, sp2]));
    field.setWorldSeed(10);

    const wz = -150;
    const grid = createTerrainGridSampleOut(256, 1);
    field.sampleColumnGrid(40, wz, 256, 1, 2.0, 0, grid, true);

    const col = createMountainColumnOut();
    let maxFlowAngleErr = 0;
    for (let t = 0; t < 160; t++) {
      const wx = 40 + t * 2.0;
      field.evaluateColumn(wx, wz, col);
      const sx = grid.flowXZ[t * 2]!;
      const sz = grid.flowXZ[t * 2 + 1]!;
      const lenCol = Math.hypot(col.downhillX, col.downhillZ) || 1;
      const dot = Math.max(-1, Math.min(1, sx * (col.downhillX / lenCol) + sz * (col.downhillZ / lenCol)));
      const angleErr = Math.acos(dot);
      if (angleErr > maxFlowAngleErr) maxFlowAngleErr = angleErr;
    }

    const evalInternal = (
      field as unknown as {
        stripEvaluator: {
          stripKnotDhX: Float64Array;
          stripKnotDhZ: Float64Array;
          stripKnotValid: Uint8Array;
        };
      }
    ).stripEvaluator;

    let maxRatio = 1;
    for (let t = 4; t < 200; t += 4) {
      if (!evalInternal.stripKnotValid[t - 4] || !evalInternal.stripKnotValid[t]) continue;
      const mPrev = Math.hypot(evalInternal.stripKnotDhX[t - 4]!, evalInternal.stripKnotDhZ[t - 4]!);
      const mCurr = Math.hypot(evalInternal.stripKnotDhX[t]!, evalInternal.stripKnotDhZ[t]!);
      if (mPrev > 1e-12 && mCurr > 1e-12) {
        const r = Math.max(mCurr / mPrev, mPrev / mCurr);
        if (r > maxRatio) maxRatio = r;
      }
    }

    expect(maxRatio).toBeLessThan(1.01);
    expect(maxFlowAngleErr).toBeLessThan(0.15);
  });

  it('BUG-TERR-05: LayoutEngine lethal safeX nudge respects IslandDivider crest and early fork V-wedge', () => {
    const proj = createSpineProjectionOut();
    const frame = createSpineFrameOut();

    let dividerSegsSeen = 0;
    let dividerViolations = 0;
    let forkVwedgeViolations = 0;

    const stages = [STAGE_GRANITE_GORGE, STAGE_ICY_BLACK, STAGE_BLIZZARD_RIDGE];
    for (const stage of stages) {
      for (let seed = 1; seed <= 120; seed++) {
        const pools = new EntityPools();
        const layout = new LayoutEngine();
        const divSeg = new TrailSegment({
          ...makeSpineConfig({
            id: seed * 2,
            stage,
            seed,
            startDistanceM: 400,
            startPitchRad: -0.32,
            startHalfWidth: 14,
            endHalfWidth: 14,
            allowIslandDivider: true,
          }),
          slot: 'curr',
          prevSegmentId: null,
        });
        if (divSeg.divider) dividerSegsSeen++;
        layout.bakeSegment(divSeg, pools, undefined);

        for (let i = 0; i < pools.hazards.count; i++) {
          if (pools.hazards.lethalFlags[i] !== 1) continue;
          divSeg.projectXZ(pools.hazards.posX[i]!, pools.hazards.posZ[i]!, proj);
          divSeg.sampleSpineFrame(proj.s, frame);
          if (frame.dividerHalfWidth > 0.1 && Math.abs(proj.signedX) < frame.dividerHalfWidth + 1.2) {
            dividerViolations++;
          }
        }

        const pools2 = new EntityPools();
        const layout2 = new LayoutEngine();
        const forkSeg = new TrailSegment({
          ...makeSpineConfig({
            id: seed * 2 + 1,
            stage,
            seed: seed + 1000,
            startDistanceM: 400,
            startPitchRad: -0.32,
            startHalfWidth: 10,
            endHalfWidth: 10,
            isForkChild: true,
            forkSide: 'left',
          }),
          slot: 'nextLeft',
          prevSegmentId: null,
        });
        layout2.bakeSegment(forkSeg, pools2, undefined);
        for (let i = 0; i < pools2.hazards.count; i++) {
          if (pools2.hazards.lethalFlags[i] !== 1) continue;
          forkSeg.projectXZ(pools2.hazards.posX[i]!, pools2.hazards.posZ[i]!, proj);
          if (proj.s < 45 && proj.signedX > proj.halfWidth - 1.0) {
            forkVwedgeViolations++;
          }
        }
      }
    }

    expect(dividerSegsSeen).toBeGreaterThan(0);
    expect(dividerViolations).toBe(0);
    expect(forkVwedgeViolations).toBe(0);
  });

  it('BUG-TERR-06: LayoutEngine excludes non-lethal hazards from ski ramp takeoff and landing windows', () => {
    const proj = createSpineProjectionOut();
    let rampsSeen = 0;
    let landingViolations = 0;

    for (let seed = 1; seed <= 120; seed++) {
      const pools = new EntityPools();
      const layout = new LayoutEngine();
      const seg = new TrailSegment({
        ...makeSpineConfig({
          id: seed,
          stage: STAGE_SUNNY_BLUE,
          seed,
          startDistanceM: 300,
          startPitchRad: -0.25,
          startHalfWidth: 16,
          endHalfWidth: 16,
        }),
        slot: 'curr',
        prevSegmentId: null,
      });
      layout.bakeSegment(seg, pools, undefined);

      rampsSeen += pools.ramps.count;
      for (let r = 0; r < pools.ramps.count; r++) {
        seg.projectXZ(pools.ramps.posX[r]!, pools.ramps.posZ[r]!, proj);
        const rampS = proj.s;
        for (let h = 0; h < pools.hazards.count; h++) {
          if (pools.hazards.lethalFlags[h] !== 0) continue;
          seg.projectXZ(pools.hazards.posX[h]!, pools.hazards.posZ[h]!, proj);
          if (proj.s > rampS + 4 && proj.s < rampS + 28) {
            landingViolations++;
          }
        }
      }
    }

    expect(rampsSeen).toBeGreaterThan(0);
    expect(landingViolations).toBe(0);
  });

  it('BUG-TERR-08: MountainField.internStageId safely caps _stageIdTable and stageIdToIndex at 256 entries without overflow', () => {
    const field = new MountainField(makeSpineSource([]));
    const intern = (field as unknown as { internStageId: (id: string) => number }).internStageId.bind(
      field,
    );
    const stageIdToIndex = (field as unknown as { stageIdToIndex: Map<string, number> }).stageIdToIndex;
    for (let i = 0; i < 400; i++) {
      const idx = intern(`synthetic_stage_${i}`);
      expect(idx).toBeGreaterThanOrEqual(0);
      expect(idx).toBeLessThanOrEqual(255);
    }
    expect(field.stageIdTable.length).toBe(256);
    expect(stageIdToIndex.size).toBeLessThanOrEqual(256);
    expect(intern('synthetic_stage_398')).toBe(255);
    expect(field.stageIdTable.length).toBe(256);
    expect(stageIdToIndex.size).toBeLessThanOrEqual(256);
  });

  it('PERF-TERR-03: MountainField.shiftOrigin translates TerrainMacroCache in place (O(1) cache hit, zero height/flow drift) and is a safe no-op when uninitialized', () => {
    // 1. Uninitialized / empty MountainField before first sample: shiftOrigin safely updates offsets without throwing
    const emptyField = new MountainField(makeSpineSource([]));
    const emptyCache = (emptyField as unknown as { macroCache: { valid: boolean } }).macroCache;
    expect(emptyCache.valid).toBe(false);
    emptyField.shiftOrigin(128.5, -16.25, -128.75);
    expect(emptyField.originOffsetX).toBe(128.5);
    expect(emptyField.originOffsetY).toBe(-16.25);
    expect(emptyField.originOffsetZ).toBe(-128.75);
    expect(emptyCache.valid).toBe(false);

    // 2. Populated field: verify O(1) cache hit (zero rebuild via internStageId) & exact parity across fractional + 128m rebases
    const win = new TrailWindow();
    const field = new MountainField(win);
    win.reset(1337, 'powder-bowl', {
      forkMode: 'normal',
      progressiveDifficulty: true,
      campaignTree: null,
      startWithLevelEntry: false,
    });
    field.setWorldSeed(1337);

    const frame = createSpineFrameOut();
    win.curr.sampleSpineFrame(80, frame);
    const absX = Math.floor(frame.posX) - 64;
    const absZ = Math.floor(frame.posZ);
    const blockOriginY = Math.floor(frame.posY);

    const gridBefore = createTerrainGridSampleOut(256, 1);
    const gridAfter = createTerrainGridSampleOut(256, 1);
    field.sampleColumnGrid(absX, absZ, 256, 1, 0.5, blockOriginY, gridBefore, true);

    const revBefore = field.fieldRevision;
    const macroCache = (
      field as unknown as {
        macroCache: {
          valid: boolean;
          cacheOriginX: number;
          cacheOriginY: number;
          cacheOriginZ: number;
          nodeX: Float64Array;
          internStageId: (stageId: string) => number;
        };
      }
    ).macroCache;
    expect(macroCache.valid).toBe(true);
    const nodeXRefBefore = macroCache.nodeX;
    const node0XBefore = macroCache.nodeX[0]!;
    const rebuildSpy = vi.spyOn(macroCache, 'internStageId');

    const shifts: Array<[number, number, number]> = [
      [128.37, -19.42, -128.61],
      [-128.0, -31.25, -128.0],
      [64.125, -14.75, -128.5],
    ];
    let totalDx = 0;
    for (const [dx, dy, dz] of shifts) {
      totalDx += dx;
      win.rebaseOrigin(dx, dy, dz);
      field.shiftOrigin(dx, dy, dz);
      expect(macroCache.cacheOriginX).toBe(field.originOffsetX);
      expect(macroCache.cacheOriginY).toBe(field.originOffsetY);
      expect(macroCache.cacheOriginZ).toBe(field.originOffsetZ);
    }

    expect(field.fieldRevision).toBe(revBefore);

    // Sample the exact same absolute strip after 3 fractional+128m rebases — must hit O(1) cache (zero rebuild!)
    field.sampleColumnGrid(absX, absZ, 256, 1, 0.5, blockOriginY, gridAfter, true);
    expect(rebuildSpy).not.toHaveBeenCalled();
    expect(macroCache.nodeX).toBe(nodeXRefBefore);
    expect(macroCache.nodeX[0]).toBeCloseTo(node0XBefore - totalDx, 9);
    rebuildSpy.mockRestore();

    let maxHeightDiff = 0;
    let maxFlowDiff = 0;
    for (let i = 0; i < 256; i++) {
      const dh = Math.abs(gridAfter.heights[i]! - gridBefore.heights[i]!);
      if (dh > maxHeightDiff) maxHeightDiff = dh;
      const dfx = Math.abs(gridAfter.flowXZ[i * 2]! - gridBefore.flowXZ[i * 2]!);
      const dfz = Math.abs(gridAfter.flowXZ[i * 2 + 1]! - gridBefore.flowXZ[i * 2 + 1]!);
      if (dfx > maxFlowDiff) maxFlowDiff = dfx;
      if (dfz > maxFlowDiff) maxFlowDiff = dfz;
    }

    // Also compare shifted in-place cache against a freshly constructed MountainField at the exact same shifted state
    const freshField = new MountainField(win);
    freshField.setWorldSeed(1337);
    freshField.setOriginOffset(field.originOffsetX, field.originOffsetZ, field.originOffsetY);
    const gridFresh = createTerrainGridSampleOut(256, 1);
    freshField.sampleColumnGrid(absX, absZ, 256, 1, 0.5, blockOriginY, gridFresh, true);

    let maxFreshDiff = 0;
    for (let i = 0; i < 256; i++) {
      const dh = Math.abs(gridAfter.heights[i]! - gridFresh.heights[i]!);
      if (dh > maxFreshDiff) maxFreshDiff = dh;
    }

    expect(maxHeightDiff).toBeLessThan(1e-5);
    expect(maxFlowDiff).toBeLessThan(1e-5);
    expect(maxFreshDiff).toBeLessThan(1e-5);
  });

  it('TerrainClearanceCache.rebuild(forceFull=true) replaces colliding reset segment IDs and clears scratch arrays', () => {
    const winA = new TrailWindow();
    winA.reset(101, 'sunny-blue', { startWithLevelEntry: true });
    const spineA = winA.elevationSpines[0]!;

    const winB = new TrailWindow();
    winB.reset(202, 'sunny-blue', { startWithLevelEntry: true });
    const spineB = winB.elevationSpines[0]!;
    expect(spineB.id).toBe(spineA.id);
    expect(spineB).not.toBe(spineA);

    const field = new MountainField(winA);
    const cache = (field as unknown as {
      clearanceCache: {
        get: (id: number) => { spine: unknown } | undefined;
        rebuild: (spines: readonly typeof spineA[], rev: number, forceFull: boolean) => void;
        addedSpinesScratch: unknown[];
        removedSpinesScratch: unknown[];
      };
    }).clearanceCache;

    cache.rebuild([spineA], 1, true);
    expect(cache.get(spineA.id)?.spine).toBe(spineA);
    expect(cache.addedSpinesScratch).toHaveLength(0);
    expect(cache.removedSpinesScratch).toHaveLength(0);

    // Colliding ID with forceFull=true must replace entry.spine instead of pinning spineA
    cache.rebuild([spineB], 2, true);
    expect(cache.get(spineB.id)?.spine).toBe(spineB);
    expect(cache.addedSpinesScratch).toHaveLength(0);
    expect(cache.removedSpinesScratch).toHaveLength(0);
  });
});
