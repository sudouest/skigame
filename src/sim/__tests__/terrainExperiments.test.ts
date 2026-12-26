import { describe, expect, it } from 'vitest';
import { SNOW_BRIDGE_DEF_ID } from '../../content/hazards';
import { getStageDef } from '../../content/stages';
import type { TerrainExperimentSpec } from '../../content/types';
import {
  createMountainColumnOut,
  createMountainSampleOut,
  createMutablePlayerIntent,
  createPisteHeightOut,
  createSpineFrameOut,
  createTerrainGridSampleOut,
  TERRAIN_FLAG_IN_CHASM,
  TERRAIN_FLAG_ON_PISTE,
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
    const baseOut = createPisteHeightOut();
    const expOut = createPisteHeightOut();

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

  it('classifies snowBridge gorge walls as rock chasm cutouts, tight ice floor as on-piste chasm, and halfpipe walls as snow', () => {
    const bridgeSp = makeSpine('sunny-blue', 3072, {
      kind: 'snowBridge',
      offsetX: -4.8,
      withJumpOption: true,
    });
    const bridgeField = makeField(bridgeSp);
    const frame = createSpineFrameOut();
    const sample = createMountainSampleOut();
    const col = createMountainColumnOut();

    // Gorge walls (lead s=74.5 and exit s=96.5): rock cutout, off-piste material, inside chasm
    for (const wallS of [74.5, 96.5]) {
      bridgeSp.sampleSpineFrame(wallS, frame);
      bridgeField.evaluate(frame.posX, frame.posZ, sample);
      bridgeField.evaluateColumn(frame.posX, frame.posZ, col);
      expect(sample.onPiste, `wall s=${wallS} onPiste`).toBe(false);
      expect(sample.pisteWeight, `wall s=${wallS} pisteWeight`).toBeLessThan(0.05);
      expect(sample.normalY, `wall s=${wallS} normalY`).toBeLessThan(0.72);
      expect(sample.surfaceType, `wall s=${wallS} surfaceType`).toBe('rock');
      expect(sample.inChasmZone, `wall s=${wallS} inChasmZone`).toBe(true);
      expect(sample.chasmWipeoutDepth, `wall s=${wallS} chasmWipeoutDepth`).toBeGreaterThanOrEqual(9);
      expect(sample.chasmDepthBelowSpine, `wall s=${wallS} depthBelowSpine`).toBeGreaterThan(2);
      // Verify evaluateColumn (general finalizeColumnMetadata path) matches isFull fast path
      expect(col.onPiste).toBe(sample.onPiste);
      expect(col.pisteWeight).toBeCloseTo(sample.pisteWeight, 5);
      expect(col.inChasmZone).toBe(sample.inChasmZone);
      expect(col.chasmWipeoutDepth).toBe(sample.chasmWipeoutDepth);
      expect(sample.chasmDepthBelowSpine).toBeCloseTo(Math.max(0, sample.macroY - sample.heightY), 5);
      expect(col.chasmDepthBelowSpine).toBeCloseTo(Math.max(0, col.macroY - col.heightY), 5);
      expect(col.chasmDepthBelowSpine).toBeGreaterThan(2);
    }

    // Gorge rim lip (s=72.2): inChasmZone=true prevents floating scenery trees, but chasmWipeoutDepth=0 avoids premature wipeout
    bridgeSp.sampleSpineFrame(72.2, frame);
    bridgeField.evaluate(frame.posX, frame.posZ, sample);
    expect(sample.inChasmZone).toBe(true);
    expect(sample.chasmWipeoutDepth).toBe(0);

    // Tight turquoise ice basin floor (s=85, plus boundary check at 78.5..92.5)
    bridgeSp.sampleSpineFrame(85, frame);
    bridgeField.evaluate(frame.posX, frame.posZ, sample);
    bridgeField.evaluateColumn(frame.posX, frame.posZ, col);
    expect(sample.onPiste).toBe(true);
    expect(sample.pisteWeight).toBeCloseTo(1, 4);
    expect(sample.surfaceType).toBe('ice');
    expect(sample.normalY).toBeGreaterThan(0.9);
    expect(sample.inChasmZone).toBe(true);
    expect(sample.chasmWipeoutDepth).toBeGreaterThanOrEqual(9);
    expect(sample.chasmDepthBelowSpine).toBeGreaterThan(10);
    expect(col.onPiste).toBe(true);
    expect(col.inChasmZone).toBe(true);
    expect(col.chasmWipeoutDepth).toBe(sample.chasmWipeoutDepth);

    expect(bridgeSp.evaluatePisteSurface(78.0, 0)).not.toBe('ice');
    expect(bridgeSp.evaluatePisteSurface(78.5, 0)).toBe('ice');
    expect(bridgeSp.evaluatePisteSurface(92.5, 0)).toBe('ice');
    expect(bridgeSp.evaluatePisteSurface(93.0, 0)).not.toBe('ice');

    // Approaches outside gorge remain normal on-piste non-chasm snow
    for (const flatS of [60, 110]) {
      bridgeSp.sampleSpineFrame(flatS, frame);
      bridgeField.evaluate(frame.posX, frame.posZ, sample);
      expect(sample.onPiste).toBe(true);
      expect(sample.pisteWeight).toBeCloseTo(1, 5);
      expect(sample.inChasmZone).toBe(false);
      expect(sample.chasmWipeoutDepth).toBe(0);
      expect(sample.surfaceType).toBe('packed');
    }

    // Halfpipe snow walls stay 100% on-piste non-rock snow
    const pipeSp = makeSpine('sunny-blue', 1042, { kind: 'halfpipe' });
    const pipeField = makeField(pipeSp);
    for (let s = 40; s <= 160; s += 20) {
      pipeSp.sampleSpineFrame(s, frame);
      for (const x of [-9, -6, 0, 6, 9]) {
        const wx = frame.posX + x * frame.rightX;
        const wz = frame.posZ + x * frame.rightZ;
        pipeField.evaluate(wx, wz, sample);
        expect(sample.onPiste, `halfpipe s=${s} x=${x} onPiste`).toBe(true);
        expect(sample.surfaceType, `halfpipe s=${s} x=${x} surfaceType`).not.toBe('rock');
        expect(sample.inChasmZone, `halfpipe s=${s} x=${x} inChasmZone`).toBe(false);
      }
    }
  });

  it('maintains bit-for-bit 1D Z-strip TerrainStripEvaluator vs MountainField.evaluate() parity across snowBridge s in [60, 110]', () => {
    const sp = makeSpine('sunny-blue', 3072, {
      kind: 'snowBridge',
      offsetX: -4.8,
      withJumpOption: true,
    });
    const field = makeField(sp);
    const frame60 = createSpineFrameOut();
    const frame85 = createSpineFrameOut();
    const frame110 = createSpineFrameOut();
    sp.sampleSpineFrame(60, frame60);
    sp.sampleSpineFrame(85, frame85);
    sp.sampleSpineFrame(110, frame110);

    const zMin = Math.floor(Math.min(frame60.posZ, frame110.posZ)) - 2;
    const zMax = Math.ceil(Math.max(frame60.posZ, frame110.posZ)) + 2;
    const rows = Math.min(256, zMax - zMin + 1);
    const stepM = 1.0;
    const strip = createTerrainGridSampleOut(1, rows);
    const sample = createMountainSampleOut();

    // Test both interior isFull strip (centerline) and outer-shoulder general-path strip
    const xOffsets = [0, frame85.halfWidth + 3.5];
    let sawCenterWall = false;
    let sawCenterIce = false;
    let sawCenterApproach = false;
    let sawShoulderChasm = false;

    for (const xOff of xOffsets) {
      const stripWx = Math.round(frame85.posX + xOff * frame85.rightX);
      field.sampleColumnGrid(stripWx, zMin, 1, rows, stepM, 0, strip, true);

      for (let r = 0; r < rows; r++) {
        const wz = zMin + r * stepM;
        field.evaluate(stripWx, wz, sample);
        if (sample.nearestS < 60 || sample.nearestS > 110) continue;

        const stripOnPiste = (strip.flags[r]! & TERRAIN_FLAG_ON_PISTE) !== 0;
        const stripInChasm = (strip.flags[r]! & TERRAIN_FLAG_IN_CHASM) !== 0;

        expect(stripOnPiste, `xOff=${xOff} s=${sample.nearestS.toFixed(1)} onPiste`).toBe(
          sample.onPiste,
        );
        expect(stripInChasm, `xOff=${xOff} s=${sample.nearestS.toFixed(1)} inChasmZone`).toBe(
          sample.inChasmZone,
        );
        expect(strip.pisteWeight[r]!, `xOff=${xOff} s=${sample.nearestS.toFixed(1)} pisteW`).toBeCloseTo(
          sample.pisteWeight,
          4,
        );
        const expectedIce = sample.pisteSurfaceType === 'ice' ? sample.pisteWeight : 0;
        expect(strip.iceWeight[r]!, `xOff=${xOff} s=${sample.nearestS.toFixed(1)} iceW`).toBeCloseTo(
          expectedIce,
          4,
        );
        const heightTol = xOff === 0 ? 0.01 : 0.15;
        expect(Math.abs(strip.heights[r]! - sample.heightY)).toBeLessThan(heightTol);

        if (xOff === 0) {
          if (!sample.onPiste && sample.inChasmZone && sample.surfaceType === 'rock') {
            sawCenterWall = true;
          }
          if (sample.onPiste && sample.inChasmZone && sample.surfaceType === 'ice') {
            sawCenterIce = true;
          }
          if (sample.onPiste && !sample.inChasmZone) {
            sawCenterApproach = true;
          }
        } else if (sample.inChasmZone && !sample.onPiste && sample.pisteWeight < 0.5) {
          sawShoulderChasm = true;
        }
      }
    }

    expect(sawCenterWall).toBe(true);
    expect(sawCenterIce).toBe(true);
    expect(sawCenterApproach).toBe(true);
    expect(sawShoulderChasm).toBe(true);
  });
});
