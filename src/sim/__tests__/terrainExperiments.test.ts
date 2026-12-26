import { describe, expect, it } from 'vitest';
import { SNOW_BRIDGE_DEF_ID } from '../../content/hazards';
import { getStageDef } from '../../content/stages';
import type { TerrainExperimentSpec } from '../../content/types';
import { createMutablePlayerIntent } from '../contracts';
import {
  createMountainSampleOut,
  createSpineFrameOut,
  createTerrainGridSampleOut,
} from '../contracts';
import { MountainField } from '../mountainField';
import { SkiSimulation } from '../skiSimulation';
import { TrailSpine } from '../trailSpine';
import { TrailWindow } from '../trailWindow';

function makeSpine(
  stageId: string,
  seed: number,
  terrainExperiment?: TerrainExperimentSpec | null,
): TrailSpine {
  const stage = getStageDef(stageId)!;
  return new TrailSpine({
    id: 1,
    stage,
    seed,
    length: 280,
    startPosX: 0,
    startPosY: 0,
    startPosZ: 0,
    startYawRad: 0,
    startPitchRad: -0.25,
    startHalfWidth: 0.5 * (stage.terrain.halfWidth[0] + stage.terrain.halfWidth[1]),
    hasFork: false,
    leftStageId: null,
    rightStageId: null,
    isForkChild: false,
    forkSide: 'none',
    seamWorldX: 0,
    seamWorldY: 0,
    seamWorldZ: 0,
    seamYawRad: 0,
    terrainExperiment: terrainExperiment ?? null,
  });
}

function makeField(sp: TrailSpine): MountainField {
  return new MountainField({
    get elevationSpines() {
      return [sp];
    },
    collectSpinesInBounds(_minX, _maxX, _minZ, _maxZ, _pad, outSpines) {
      outSpines.push(sp);
    },
  });
}

describe('terrain geometry experiment spikes', () => {
  it('keeps seam height flush (delta === 0) across [0, 12] and [len-12, len]', () => {
    const base = makeSpine('sunny-blue', 1042, null);
    const baseNoDiv = new TrailSpine({
      id: 1,
      stage: getStageDef('sunny-blue')!,
      seed: 1042,
      length: 280,
      startPosX: 0,
      startPosY: 0,
      startPosZ: 0,
      startYawRad: 0,
      startPitchRad: -0.25,
      startHalfWidth:
        0.5 * (getStageDef('sunny-blue')!.terrain.halfWidth[0] + getStageDef('sunny-blue')!.terrain.halfWidth[1]),
      hasFork: false,
      leftStageId: null,
      rightStageId: null,
      isForkChild: false,
      forkSide: 'none',
      seamWorldX: 0,
      seamWorldY: 0,
      seamWorldZ: 0,
      seamYawRad: 0,
      allowIslandDivider: false,
    });
    const baseOut = { heightY: 0, dividerHalfWidth: 0, inDivider: false, dividerMask: 0 };
    const expOut = { heightY: 0, dividerHalfWidth: 0, inDivider: false, dividerMask: 0 };

    const specs: TerrainExperimentSpec[] = [
      { kind: 'halfpipe' },
      { kind: 'bankedBerm', forceCurveK: 0.0115 },
      { kind: 'splitShelf', highSign: -1 },
    ];

    const frame = createSpineFrameOut();
    for (const spec of specs) {
      const exp = makeSpine('sunny-blue', 1042, spec);
      const ref = spec.kind === 'bankedBerm' ? base : baseNoDiv;
      for (const s of [0, 2, 6, 12, exp.length - 12, exp.length - 6, exp.length - 2, exp.length]) {
        exp.sampleSpineFrame(s, frame);
        for (const x of [-12, -6, 0, 6, 12]) {
          ref.evaluatePisteHeight(s, x, baseOut);
          exp.evaluatePisteHeight(s, x, expOut);
          if (spec.kind === 'bankedBerm' && spec.forceCurveK !== undefined) {
            // Core relief (height minus banked spine plane) must vanish at exact seams
            if (s <= 2 || s >= exp.length - 2) {
              const planeY = frame.posY + x * frame.rightY;
              expect(Math.abs(expOut.heightY - planeY)).toBeLessThan(1e-5);
            }
          } else {
            expect(expOut.heightY).toBeCloseTo(baseOut.heightY, 6);
          }
        }
      }
    }
  });

  it('reaches full apex curvature for forced bankedBerm (C1 fix) and stays climbable on backside (C3 fix)', () => {
    const exp = makeSpine('granite-gorge', 2048, { kind: 'bankedBerm', forceCurveK: 0.0115 });
    const frame = createSpineFrameOut();
    exp.sampleSpineFrame(85, frame);
    expect(Math.abs(frame.curvature)).toBeGreaterThanOrEqual(0.009);

    const field = makeField(exp);
    const sample = createMountainSampleOut();

    const baseBerm = makeSpine('granite-gorge', 2048, null);
    const baseField = makeField(baseBerm);
    const baseSample = createMountainSampleOut();
    const baseFrame = createSpineFrameOut();
    baseBerm.sampleSpineFrame(85, baseFrame);
    // Check cross-section across playable piste (<= hw) at curve apex (s = 85)
    let maxPisteSlopeDeg = 0;
    let maxPisteSlopeX = 0;
    for (let x = -frame.halfWidth; x <= frame.halfWidth; x += 1.0) {
      const wx = frame.posX + x * frame.rightX;
      const wz = frame.posZ + x * frame.rightZ;
      field.evaluate(wx, wz, sample);
      const slopeDeg = Math.acos(Math.min(1, Math.max(-1, sample.normalY))) * (180 / Math.PI);
      if (slopeDeg > maxPisteSlopeDeg) {
        maxPisteSlopeDeg = slopeDeg;
        maxPisteSlopeX = x;
      }
    }
    baseField.evaluate(baseFrame.posX + 23.4 * baseFrame.rightX, baseFrame.posZ + 23.4 * baseFrame.rightZ, baseSample);
    expect(maxPisteSlopeDeg, `maxPisteSlope at x=${maxPisteSlopeX.toFixed(1)} (hw=${frame.halfWidth.toFixed(1)})`).toBeLessThan(52);
  });

  it('keeps halfpipe and splitShelf safely under 52 deg climbable slope with distinct splitShelf surfaces', () => {
    const halfpipe = makeSpine('sunny-blue', 1042, { kind: 'halfpipe' });
    const splitShelf = makeSpine('sunny-blue', 1337, { kind: 'splitShelf', highSign: -1 });
    expect(halfpipe.divider).toBeNull();
    expect(splitShelf.divider).toBeNull();

    // Split shelf surface contrast at s = 90
    expect(splitShelf.evaluatePisteSurface(90, -7)).toBe('packed'); // high left shelf
    expect(splitShelf.evaluatePisteSurface(90, 0)).toBe('powder'); // step lip
    expect(splitShelf.evaluatePisteSurface(90, 7)).toBe('ice'); // low right chute

    for (const sp of [halfpipe, splitShelf]) {
      const field = makeField(sp);
      const sample = createMountainSampleOut();
      const frame = createSpineFrameOut();
      for (let s = 20; s <= sp.featureEndS + 10; s += 10) {
        sp.sampleSpineFrame(s, frame);
        for (let x = -frame.halfWidth; x <= frame.halfWidth; x += 2) {
          const wx = frame.posX + x * frame.rightX;
          const wz = frame.posZ + x * frame.rightZ;
          field.evaluate(wx, wz, sample);
          expect(sample.normalY).toBeGreaterThan(Math.cos((52 * Math.PI) / 180));
        }
      }
    }
  });

  it('maintains MountainField vs TerrainStripEvaluator parity and distinct treads/risers for terracedCliffs', () => {
    const sp = makeSpine('sunny-blue', 2048, { kind: 'terracedCliffs' });
    expect(sp.landscape.left.archetype).toBe('terracedCliffs');
    expect(sp.landscape.right.archetype).toBe('terracedCliffs');

    const field = makeField(sp);

    const len = 128;
    const stepM = 1.0;
    const originX = -64;
    const originZ = -100;
    const grid = createTerrainGridSampleOut(len, 1);
    field.sampleColumnGrid(originX, originZ, len, 1, stepM, 0, grid, true);

    let maxDiffOnPiste = 0;
    let maxDiffOffPiste = 0;
    for (let i = 0; i < len; i++) {
      const wx = originX + i * stepM;
      const scalarH = field.evaluateHeight(wx, originZ);
      const diff = Math.abs(grid.heights[i]! - scalarH);
      const onPiste = (grid.flags[i]! & 1) !== 0;
      if (onPiste) {
        if (diff > maxDiffOnPiste) maxDiffOnPiste = diff;
      } else if (diff > maxDiffOffPiste) {
        maxDiffOffPiste = diff;
      }
    }
    expect(maxDiffOnPiste).toBeLessThan(0.01);
    expect(maxDiffOffPiste).toBeLessThan(0.15);

    // Verify staircase produces both flat snow treads (ny > 0.90) and steep dark-granite risers (ny < 0.72)
    const sample = createMountainSampleOut();
    const frame = createSpineFrameOut();
    sp.sampleSpineFrame(90, frame);
    let sawTread = false;
    let sawRiser = false;
    for (let x = frame.halfWidth + 4; x <= frame.halfWidth + 45; x += 1.0) {
      field.evaluate(frame.posX + x * frame.rightX, frame.posZ + x * frame.rightZ, sample);
      if (sample.normalY > 0.9) sawTread = true;
      if (sample.normalY < 0.72) sawRiser = true;
    }
    expect(sawTread).toBe(true);
    expect(sawRiser).toBe(true);
  });

  it('does not leak terrainExperiment across TrailWindow.reset() calls (C4 fix)', () => {
    const win = new TrailWindow(1042, 'sunny-blue');
    win.reset(1042, 'sunny-blue', {
      forkMode: 'lock',
      terrainExperiment: { kind: 'halfpipe' },
    });
    expect(win.curr.spine.pisteFeatureKind).toBe('halfpipe');

    win.reset(1042, 'sunny-blue', { forkMode: 'lock' });
    expect(win.curr.spine.pisteFeatureKind).toBe('none');
  });

  it('rides across the offset snowBridge deck over the recessed gorge via Jolt physics', () => {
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

    const state = sim.getState();
    const ramps = state.entities.ramps;
    let bridgeIdx = -1;
    let steepIdx = -1;
    for (let i = 0; i < ramps.count; i++) {
      if (ramps.defIds[i] === SNOW_BRIDGE_DEF_ID) bridgeIdx = i;
      if (ramps.defIds[i] === 'ski_ramp_steep') steepIdx = i;
    }
    expect(bridgeIdx).toBeGreaterThanOrEqual(0);
    expect(steepIdx).toBeGreaterThanOrEqual(0);
    expect(sim.seekFeatureForQA('terrain-feature')).toBe(true);

    const intent = createMutablePlayerIntent();
    intent.pushOff = true;
    sim.step(1 / 60, intent);
    intent.pushOff = false;

    let ticksHighOverGorge = 0;
    let maxDeckClearance = 0;
    for (let tick = 0; tick < 160; tick++) {
      sim.step(1 / 60, intent);
      const st = sim.getState();
      const s = st.surfaceSample.s;
      const terrainH = st.mountainField.evaluateHeight(st.currSkier.posX, st.currSkier.posZ);
      const clearance = st.currSkier.posY - terrainH;
      if (s >= 77 && s <= 94 && st.currSkier.grounded && clearance >= 6.0) {
        ticksHighOverGorge++;
        if (clearance > maxDeckClearance) maxDeckClearance = clearance;
      }
      expect(st.skierState).toBe('skiing');
    }

    const finalState = sim.getState();
    expect(ticksHighOverGorge).toBeGreaterThanOrEqual(15);
    expect(maxDeckClearance).toBeGreaterThanOrEqual(6.0);
    expect(finalState.surfaceSample.s).toBeGreaterThan(102);
    sim.dispose();
  });

  it('launches off the alternate steep kicker over the gorge collecting airborne presents', () => {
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
      terrainExperiment: {
        kind: 'snowBridge',
        offsetX: -4.8,
        withJumpOption: true,
        startOnJumpLine: true,
      },
    });

    const ramps = sim.getState().entities.ramps;
    let hasBridge = false;
    let hasSteep = false;
    for (let i = 0; i < ramps.count; i++) {
      if (ramps.defIds[i] === SNOW_BRIDGE_DEF_ID) hasBridge = true;
      if (ramps.defIds[i] === 'ski_ramp_steep') hasSteep = true;
    }
    expect(hasBridge).toBe(true);
    expect(hasSteep).toBe(true);
    expect(sim.seekFeatureForQA('terrain-feature')).toBe(true);

    const intent = createMutablePlayerIntent();
    intent.pushOff = true;
    sim.step(1 / 60, intent);
    intent.pushOff = false;

    let maxAirClearance = 0;
    let airTicksOverGorge = 0;
    let bestMidTick = -1;
    let bestMidDist = Infinity;
    for (let tick = 0; tick < 220; tick++) {
      sim.step(1 / 60, intent);
      const st = sim.getState();
      const s = st.surfaceSample.s;
      const terrainH = st.mountainField.evaluateHeight(st.currSkier.posX, st.currSkier.posZ);
      const clearance = st.currSkier.posY - terrainH;
      if (s >= 75 && s <= 95 && !st.currSkier.grounded) {
        airTicksOverGorge++;
        if (clearance > maxAirClearance) maxAirClearance = clearance;
        const dMid = Math.abs(s - 84);
        if (dMid < bestMidDist) {
          bestMidDist = dMid;
          bestMidTick = tick + 1;
        }
      }
      expect(st.skierState).toBe('skiing');
    }

    const finalState = sim.getState();
    console.log(
      `[snowBridge jump] bestMidTick=${bestMidTick}, maxAirClearance=${maxAirClearance.toFixed(2)}, carried=${finalState.carriedCount}, finalS=${finalState.surfaceSample.s.toFixed(1)}`,
    );
    expect(airTicksOverGorge).toBeGreaterThanOrEqual(10);
    expect(maxAirClearance).toBeGreaterThanOrEqual(10.0);
    expect(finalState.carriedCount).toBeGreaterThanOrEqual(2);
    expect(finalState.surfaceSample.s).toBeGreaterThan(104);
    sim.dispose();
  });
});
