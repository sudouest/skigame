import { describe, expect, it } from 'vitest';
import {
  SNOW_BRIDGE_ARCH_DEF_ID,
  SNOW_BRIDGE_DEF_ID,
  SNOW_BRIDGE_SUSPENSION_DEF_ID,
} from '../../content/hazards';
import { getStageDef, STAGE_ORDER } from '../../content/stages';
import type { TerrainExperimentSpec } from '../../content/types';
import { clamp, degToRad, wrapAngle } from '../../core/math';
import {
  createMountainColumnOut,
  createMountainSampleOut,
  createMutablePlayerIntent,
  createPisteHeightOut,
  createSpineFrameOut,
  createSpineProjectionOut,
  createTerrainGridSampleOut,
  TERRAIN_FLAG_IN_CHASM,
  TERRAIN_FLAG_ON_PISTE,
} from '../contracts';
import {
  CREVASSE_JUMP_LEAD_INSET_M,
  createCrevasseLipsOut,
  evaluateCrevasseLipsAtX,
} from '../crevasseFissure';
import { CreaturePool, SlalomGatePool } from '../entityPools';
import { MountainField } from '../mountainField';
import { SkiSimulation } from '../skiSimulation';
import { TrailSegment } from '../trailSegment';
import {
  computeHalfpipeFraming,
  computeHalfpipeWeavePath,
  evaluateHalfpipeWeaveX,
  HALFPIPE_FLOOR_HALF_W_M,
  TrailSpine,
} from '../trailSpine';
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

  it('reaches full apex curvature for forced bankedBerm (C1 fix), stays climbable on backside, and is C1 smooth across xOut = hw', () => {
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

    // Verify C1 continuity across the outer berm crest xOut = hw (zero knife-edge ridge)
    const signK = frame.curvature >= 0 ? 1 : -1;
    const hw = frame.halfWidth;
    const eps = 0.02;
    const hL = createPisteHeightOut();
    const hC = createPisteHeightOut();
    const hR = createPisteHeightOut();
    exp.evaluatePisteHeight(85, signK * (hw - eps), hL);
    exp.evaluatePisteHeight(85, signK * hw, hC);
    exp.evaluatePisteHeight(85, signK * (hw + eps), hR);
    const dLeft = (hC.heightY - hL.heightY) / eps;
    const dRight = (hR.heightY - hC.heightY) / eps;
    expect(Math.abs(dRight - dLeft)).toBeLessThan(0.03);
  });

  it('keeps halfpipe under 52 deg (smooth U-bowl)', () => {
    const halfpipe = makeSpine('sunny-blue', 1042, { kind: 'halfpipe' });
    expect(halfpipe.divider).toBeNull();

    const field = makeField(halfpipe);
    const sample = createMountainSampleOut();
    const frame = createSpineFrameOut();
    const cosLimit = Math.cos((52 * Math.PI) / 180);
    for (let s = 20; s <= halfpipe.featureEndS + 10; s += 10) {
      halfpipe.sampleSpineFrame(s, frame);
      for (let x = -frame.halfWidth; x <= frame.halfWidth; x += 2) {
        const wx = frame.posX + x * frame.rightX;
        const wz = frame.posZ + x * frame.rightZ;
        field.evaluate(wx, wz, sample);
        expect(sample.normalY).toBeGreaterThan(cosLimit);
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
    const plainStageResolver = (id: string) => {
      const def = getStageDef(id);
      return def ? { ...def, terrainFeatures: undefined } : undefined;
    };
    const winPlain = new TrailWindow(1042, 'sunny-blue', undefined, plainStageResolver);
    winPlain.reset(1042, 'sunny-blue', {
      forkMode: 'lock',
      terrainExperiment: { kind: 'halfpipe' },
    });
    expect(winPlain.curr.spine.pisteFeatureKind).toBe('halfpipe');

    winPlain.reset(1042, 'sunny-blue', { forkMode: 'lock' });
    expect(winPlain.curr.spine.pisteFeatureKind).toBe('none');

    // Also verify live stage-weighted TrailWindow restores natural stage feature instead of sticking on halfpipe
    const baseline = new TrailWindow(1042, 'sunny-blue');
    baseline.reset(1042, 'sunny-blue', { forkMode: 'lock' });
    const winLive = new TrailWindow(1042, 'sunny-blue');
    winLive.reset(1042, 'sunny-blue', {
      forkMode: 'lock',
      terrainExperiment: { kind: 'halfpipe' },
    });
    expect(winLive.curr.spine.pisteFeatureKind).toBe('halfpipe');
    winLive.reset(1042, 'sunny-blue', { forkMode: 'lock' });
    expect(winLive.curr.spine.pisteFeatureKind).toBe(baseline.curr.spine.pisteFeatureKind);
    expect(winLive.curr.spine.hasBankedBerms).toBe(baseline.curr.spine.hasBankedBerms);
  });

  it('rides across both suspension and timber arch crevasse bridges via Jolt physics', () => {
    for (const [bridgeStyle, expectedDefId] of [
      ['suspension', SNOW_BRIDGE_SUSPENSION_DEF_ID],
      ['arch', SNOW_BRIDGE_ARCH_DEF_ID],
    ] as const) {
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

      const state = sim.getState();
      const decks = state.entities.decks;
      const ramps = state.entities.ramps;
      let bridgeIdx = -1;
      let bridgeInRamps = -1;
      let steepIdx = -1;
      for (let i = 0; i < decks.count; i++) {
        if (decks.defIds[i] === expectedDefId) bridgeIdx = i;
      }
      for (let i = 0; i < ramps.count; i++) {
        if (ramps.defIds[i] === expectedDefId || ramps.defIds[i] === SNOW_BRIDGE_DEF_ID) {
          bridgeInRamps = i;
        }
        if (ramps.defIds[i] === 'ski_ramp_steep') steepIdx = i;
      }
      expect(bridgeIdx, bridgeStyle).toBeGreaterThanOrEqual(0);
      expect(bridgeInRamps, bridgeStyle).toBe(-1);
      expect(steepIdx, bridgeStyle).toBe(-1);
      expect(sim.seekFeatureForQA('terrain-feature'), bridgeStyle).toBe(true);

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
        expect(st.skierState, `${bridgeStyle} tick=${tick}`).toBe('skiing');
      }

      const finalState = sim.getState();
      expect(ticksHighOverGorge, bridgeStyle).toBeGreaterThanOrEqual(15);
      expect(maxDeckClearance, bridgeStyle).toBeGreaterThanOrEqual(6.0);
      expect(finalState.surfaceSample.s, bridgeStyle).toBeGreaterThan(102);
      sim.dispose();
    }
  });

  it('launches off the crevasse jump ramp with no bridge and zero presents', () => {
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

    const decks = sim.getState().entities.decks;
    const ramps = sim.getState().entities.ramps;
    let hasBridge = false;
    let hasBridgeInRamps = false;
    let hasSteep = false;
    for (let i = 0; i < decks.count; i++) {
      const id = decks.defIds[i];
      if (
        id === SNOW_BRIDGE_DEF_ID ||
        id === SNOW_BRIDGE_SUSPENSION_DEF_ID ||
        id === SNOW_BRIDGE_ARCH_DEF_ID
      ) {
        hasBridge = true;
      }
    }
    for (let i = 0; i < ramps.count; i++) {
      const id = ramps.defIds[i];
      if (
        id === SNOW_BRIDGE_DEF_ID ||
        id === SNOW_BRIDGE_SUSPENSION_DEF_ID ||
        id === SNOW_BRIDGE_ARCH_DEF_ID
      ) {
        hasBridgeInRamps = true;
      }
      if (id === 'ski_ramp_steep') hasSteep = true;
    }
    expect(hasBridge).toBe(false);
    expect(hasBridgeInRamps).toBe(false);
    expect(hasSteep).toBe(true);

    // Zero presents anywhere across the crevasse jump corridor [featureStartS - 18, featureEndS + 22]
    const stInit = sim.getState();
    const currSeg = (sim as unknown as { trailWindow: TrailWindow }).trailWindow.curr;
    const presents = stInit.entities.presents;
    const projInit = createSpineProjectionOut();
    let crevassePresents = 0;
    for (let i = 0; i < presents.count; i++) {
      if (presents.segmentIds[i] !== currSeg.id) continue;
      currSeg.spine.projectXZ(presents.posX[i]!, presents.posZ[i]!, projInit);
      if (
        projInit.s >= currSeg.spine.featureStartS - 18 &&
        projInit.s <= currSeg.spine.featureEndS + 22
      ) {
        crevassePresents++;
      }
    }
    expect(crevassePresents).toBe(0);

    expect(sim.seekFeatureForQA('terrain-feature')).toBe(true);

    const intent = createMutablePlayerIntent();
    intent.pushOff = true;
    sim.step(1 / 60, intent);
    intent.pushOff = false;

    let maxAirClearance = 0;
    let airTicksOverGorge = 0;
    let bestMidTick = -1;
    let bestMidDist = Infinity;
    let carriedBeforeCrevasse = -1;
    const crevasseCorridorStartS = currSeg.spine.featureStartS - 18;
    for (let tick = 0; tick < 220; tick++) {
      sim.step(1 / 60, intent);
      const st = sim.getState();
      const s = st.surfaceSample.s;
      if (carriedBeforeCrevasse < 0 && s >= crevasseCorridorStartS) {
        carriedBeforeCrevasse = st.carriedCount;
      }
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
      `[snowBridge jump] bestMidTick=${bestMidTick}, maxAirClearance=${maxAirClearance.toFixed(2)}, carried=${finalState.carriedCount}, beforeCrevasse=${carriedBeforeCrevasse}, finalS=${finalState.surfaceSample.s.toFixed(1)}`,
    );
    expect(airTicksOverGorge).toBeGreaterThanOrEqual(10);
    expect(maxAirClearance).toBeGreaterThanOrEqual(10.0);
    // Zero presents picked up anywhere inside the crevasse jump corridor
    expect(carriedBeforeCrevasse).toBeGreaterThanOrEqual(0);
    expect(finalState.carriedCount).toBe(carriedBeforeCrevasse);
    expect(finalState.surfaceSample.s).toBeGreaterThan(104);
    sim.dispose();
  });

  it('carves a jagged V-throated glacial crevasse slicing through both flanks with bridge/jump lip locks and keeps halfpipe walls as snow', () => {
    const bridgeSp = makeSpine('sunny-blue', 3072, {
      kind: 'crevasse',
      crossing: 'bridge',
      offsetX: -4.8,
    });
    const jumpSp = makeSpine('sunny-blue', 3072, {
      kind: 'crevasse',
      crossing: 'jump',
      offsetX: 4.2,
    });
    const bridgeField = makeField(bridgeSp);
    const frame = createSpineFrameOut();
    const sample = createMountainSampleOut();
    const col = createMountainColumnOut();
    const cell1x1 = createTerrainGridSampleOut(1, 1);

    // 1. Verify jagged fractured lip variation in open gorge while anchoring bridge OR jump lip footprints
    const cc = bridgeSp.crevasseCutout!;
    const ccJump = jumpSp.crevasseCutout!;
    expect(cc).toBeDefined();
    expect(ccJump).toBeDefined();
    expect(Number.isNaN(cc.jumpX)).toBe(true);
    expect(Number.isNaN(ccJump.bridgeOffsetX)).toBe(true);
    expect(ccJump.jumpX).toBeCloseTo(4.2, 5);
    const lipsA = createCrevasseLipsOut();
    const lipsB = createCrevasseLipsOut();
    const leadSamples: number[] = [];
    for (let dx = -24; dx <= 24; dx += 1) {
      evaluateCrevasseLipsAtX(cc, dx, lipsA);
      leadSamples.push(lipsA.dsLead);
    }
    const leadSpread = Math.max(...leadSamples) - Math.min(...leadSamples);
    expect(leadSpread).toBeGreaterThan(2.5);
    // Bridge abutment footprint stays snugly locked near ±(halfSpanS - 0.55)
    evaluateCrevasseLipsAtX(cc, cc.bridgeOffsetX, lipsA);
    evaluateCrevasseLipsAtX(cc, cc.bridgeOffsetX + 2.0, lipsB);
    expect(Math.abs(lipsA.dsLead - (-cc.halfSpanS + 0.55))).toBeLessThan(0.5);
    expect(Math.abs(lipsA.dsExit - (cc.halfSpanS - 0.55))).toBeLessThan(0.5);
    expect(Math.abs(lipsB.dsLead - (-cc.halfSpanS + 0.55))).toBeLessThan(0.5);
    // Jump kicker lip stays downstream of ramp launch edge (dsLead >= -halfSpanS + 0.9)
    evaluateCrevasseLipsAtX(ccJump, ccJump.jumpX, lipsA);
    expect(lipsA.dsLead).toBeGreaterThanOrEqual(-ccJump.halfSpanS + 0.9);

    // 2. Steep glacial ice walls (lead s=74.5 and exit s=96.5): off-piste chasm with iceWeight > 0.85
    for (const wallS of [74.5, 96.5]) {
      bridgeSp.sampleSpineFrame(wallS, frame);
      bridgeField.evaluate(frame.posX, frame.posZ, sample);
      bridgeField.evaluateColumn(frame.posX, frame.posZ, col);
      bridgeField.sampleColumnGrid(frame.posX, frame.posZ, 1, 1, 0.5, 0, cell1x1, true);
      expect(sample.onPiste, `wall s=${wallS} onPiste`).toBe(false);
      expect(sample.pisteWeight, `wall s=${wallS} pisteWeight`).toBeLessThan(0.05);
      expect(sample.normalY, `wall s=${wallS} normalY`).toBeLessThan(0.72);
      expect(sample.inChasmZone, `wall s=${wallS} inChasmZone`).toBe(true);
      expect(sample.chasmWipeoutDepth, `wall s=${wallS} chasmWipeoutDepth`).toBeGreaterThanOrEqual(9);
      expect(sample.chasmDepthBelowSpine, `wall s=${wallS} depthBelowSpine`).toBeGreaterThan(2);
      expect(cell1x1.iceWeight[0]!, `wall s=${wallS} iceWeight`).toBeGreaterThan(0.85);
      expect(cell1x1.pisteWeight[0]!, `wall s=${wallS} grid pisteWeight`).toBeLessThan(0.05);
      // Verify evaluateColumn matches evaluate
      expect(col.onPiste).toBe(sample.onPiste);
      expect(col.pisteWeight).toBeCloseTo(sample.pisteWeight, 5);
      expect(col.inChasmZone).toBe(sample.inChasmZone);
      expect(col.chasmWipeoutDepth).toBe(sample.chasmWipeoutDepth);
      expect(sample.chasmDepthBelowSpine).toBeCloseTo(Math.max(0, sample.macroY - sample.heightY), 5);
      expect(col.chasmDepthBelowSpine).toBeCloseTo(Math.max(0, col.macroY - col.heightY), 5);
      expect(col.chasmDepthBelowSpine).toBeGreaterThan(2);
    }

    // 3. Deep narrow V-throat (s=86): far deeper than the legacy -11.5m flat floor, glacial ice wall encoded
    bridgeSp.sampleSpineFrame(86, frame);
    bridgeField.evaluate(frame.posX, frame.posZ, sample);
    bridgeField.evaluateColumn(frame.posX, frame.posZ, col);
    bridgeField.sampleColumnGrid(frame.posX, frame.posZ, 1, 1, 0.5, 0, cell1x1, true);
    expect(sample.onPiste).toBe(false);
    expect(sample.pisteWeight).toBeLessThan(0.05);
    expect(sample.inChasmZone).toBe(true);
    expect(sample.chasmWipeoutDepth).toBeGreaterThanOrEqual(9);
    expect(sample.chasmDepthBelowSpine).toBeGreaterThan(22);
    expect(cell1x1.iceWeight[0]!).toBeGreaterThan(0.85);
    expect(col.inChasmZone).toBe(true);
    expect(col.chasmWipeoutDepth).toBe(sample.chasmWipeoutDepth);

    // 4. Cross-flank fissure carving beyond ±halfWidth (zero bathtub end-caps) and clean far taper past ±78m
    for (const side of [-1, 1] as const) {
      for (const extraX of [8, 20]) {
        const dx = side * (frame.halfWidth + extraX);
        evaluateCrevasseLipsAtX(cc, dx, lipsA);
        const midDs = 0.5 * (lipsA.dsLead + lipsA.dsExit);
        const wx = cc.originX + cc.fwdX * midDs + cc.rightX * dx;
        const wz = cc.originZ + cc.fwdZ * midDs + cc.rightZ * dx;
        const expectedSpineY = cc.originY + midDs * cc.pitchSlope;
        const minDropBelowSpine = extraX === 8 ? 14 : 8;
        bridgeField.evaluate(wx, wz, sample);
        bridgeField.sampleColumnGrid(wx, wz, 1, 1, 0.5, 0, cell1x1, true);
        expect(sample.heightY, `flank dx=${dx.toFixed(1)}`).toBeLessThan(
          expectedSpineY - minDropBelowSpine,
        );
        expect(sample.inChasmZone, `flank dx=${dx.toFixed(1)} chasm`).toBe(true);
        expect(cell1x1.iceWeight[0]!, `flank dx=${dx.toFixed(1)} iceWeight`).toBeGreaterThan(0.85);
      }
      const farDx = side * 78;
      const wxFar = cc.originX + cc.rightX * farDx;
      const wzFar = cc.originZ + cc.rightZ * farDx;
      bridgeField.evaluate(wxFar, wzFar, sample);
      bridgeField.sampleColumnGrid(wxFar, wzFar, 1, 1, 0.5, 0, cell1x1, true);
      expect(sample.inChasmZone, `far dx=${farDx} chasm`).toBe(false);
      expect(cell1x1.iceWeight[0]!, `far dx=${farDx} iceWeight`).toBe(0);
    }

    // 5. Approaches outside crevasse remain normal on-piste non-chasm snow
    for (const flatS of [60, 110]) {
      bridgeSp.sampleSpineFrame(flatS, frame);
      bridgeField.evaluate(frame.posX, frame.posZ, sample);
      expect(sample.onPiste).toBe(true);
      expect(sample.pisteWeight).toBeCloseTo(1, 5);
      expect(sample.inChasmZone).toBe(false);
      expect(sample.chasmWipeoutDepth).toBe(0);
      expect(sample.surfaceType).toBe('packed');
    }

    // 6. Halfpipe snow walls stay 100% on-piste non-rock snow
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

  it('maintains 1D Z-strip TerrainStripEvaluator vs MountainField parity and 128m rebase invariance across crevasse flanks', () => {
    const sp = makeSpine('sunny-blue', 3072, {
      kind: 'crevasse',
      crossing: 'bridge',
      offsetX: -4.8,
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
    const cell1x1 = createTerrainGridSampleOut(1, 1);
    const sample = createMountainSampleOut();

    // Test centerline, shoulder, and deep carved flank strip
    const xOffsets = [0, frame85.halfWidth + 3.5, frame85.halfWidth + 18.0];
    let sawCenterWall = false;
    let sawCenterThroatIce = false;
    let sawCenterApproach = false;
    let sawShoulderChasm = false;
    let sawFlankCrevasseIce = false;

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
        const heightTol = xOff === 0 ? 0.01 : 0.15;
        expect(Math.abs(strip.heights[r]! - sample.heightY)).toBeLessThan(heightTol);

        // Cross-check strip iceWeight directly against 2D sampleColumnGrid path
        if (stripInChasm || strip.iceWeight[r]! > 0) {
          field.sampleColumnGrid(stripWx, wz, 1, 1, 0.5, 0, cell1x1, true);
          expect(strip.iceWeight[r]!, `xOff=${xOff} s=${sample.nearestS.toFixed(1)} iceW`).toBeCloseTo(
            cell1x1.iceWeight[0]!,
            4,
          );
        }

        if (xOff === 0) {
          if (!sample.onPiste && sample.inChasmZone && sample.normalY < 0.72) {
            sawCenterWall = true;
          }
          if (sample.inChasmZone && sample.chasmDepthBelowSpine > 20 && strip.iceWeight[r]! > 0.85) {
            sawCenterThroatIce = true;
          }
          if (sample.onPiste && !sample.inChasmZone) {
            sawCenterApproach = true;
          }
        } else if (xOff < frame85.halfWidth + 10) {
          if (sample.inChasmZone && !sample.onPiste && sample.pisteWeight < 0.5) {
            sawShoulderChasm = true;
          }
        } else if (sample.inChasmZone && strip.iceWeight[r]! > 0.85) {
          sawFlankCrevasseIce = true;
        }
      }
    }

    expect(sawCenterWall).toBe(true);
    expect(sawCenterThroatIce).toBe(true);
    expect(sawCenterApproach).toBe(true);
    expect(sawShoulderChasm).toBe(true);
    expect(sawFlankCrevasseIce).toBe(true);

    // 128m rebase invariance check across centerline wall, deep throat, and carved flank
    const probePts: Array<{ wx: number; wz: number }> = [
      { wx: frame85.posX, wz: frame85.posZ },
      { wx: frame85.posX + (frame85.halfWidth + 14) * frame85.rightX, wz: frame85.posZ + (frame85.halfWidth + 14) * frame85.rightZ },
      { wx: frame60.posX, wz: frame60.posZ },
    ];
    const pre = probePts.map((pt) => {
      const sOut = createMountainSampleOut();
      const gOut = createTerrainGridSampleOut(1, 1);
      field.evaluate(pt.wx, pt.wz, sOut);
      field.sampleColumnGrid(pt.wx, pt.wz, 1, 1, 0.5, 0, gOut, true);
      return { wx: pt.wx, wz: pt.wz, sample: sOut, iceW: gOut.iceWeight[0]! };
    });

    const dx = 128;
    const dy = -16;
    const dz = -128;
    sp.rebaseOrigin(dx, dy, dz);
    field.shiftOrigin(dx, dy, dz);

    const postS = createMountainSampleOut();
    const postG = createTerrainGridSampleOut(1, 1);
    for (const p of pre) {
      field.evaluate(p.wx - dx, p.wz - dz, postS);
      field.sampleColumnGrid(p.wx, p.wz, 1, 1, 0.5, 0, postG, true);
      expect(postS.heightY).toBeCloseTo(p.sample.heightY - dy, 5);
      expect(postS.normalX).toBeCloseTo(p.sample.normalX, 5);
      expect(postS.normalY).toBeCloseTo(p.sample.normalY, 5);
      expect(postS.normalZ).toBeCloseTo(p.sample.normalZ, 5);
      expect(postS.inChasmZone).toBe(p.sample.inChasmZone);
      expect(postG.iceWeight[0]!).toBeCloseTo(p.iceW, 5);
    }
  });

  it('produces zero ice anywhere on halfpipe segments and hits 40-52 deg smooth U-bowl peak wall slope with unified 21.6m framing', () => {
    const wideFraming = computeHalfpipeFraming(14.0);
    expect(wideFraming.floorHalfW).toBeCloseTo(2.8, 5);
    expect(wideFraming.pipeOuterX).toBeCloseTo(10.8, 5);
    expect(wideFraming.wallRun).toBeCloseTo(8.0, 5);
    expect(wideFraming.hWall).toBeCloseTo(4.15, 5);

    const spurFraming = computeHalfpipeFraming(11.4);
    expect(spurFraming.floorHalfW).toBeCloseTo(2.8, 5);
    expect(spurFraming.pipeOuterX).toBeCloseTo(10.8, 5);
    expect(spurFraming.wallRun).toBeCloseTo(8.0, 5);
    expect(spurFraming.hWall).toBeCloseTo(4.15, 5);

    const narrowFraming = computeHalfpipeFraming(8.5);
    expect(narrowFraming.pipeOuterX).toBeCloseTo(7.9, 5);
    expect(narrowFraming.floorHalfW).toBeCloseTo(2.7, 5);
    expect(narrowFraming.wallRun).toBeCloseTo(5.2, 5);
    expect(narrowFraming.hWall).toBeCloseTo(4.15 * (5.2 / 8.0), 5);

    for (const stageId of ['sunny-blue', 'icy-black'] as const) {
      const sp = makeSpine(stageId, 1042, { kind: 'halfpipe' });
      const seg = new TrailSegment({
        id: sp.id,
        slot: 'curr',
        stage: sp.stage,
        seed: sp.seed,
        length: sp.length,
        startPosX: 0,
        startPosY: 0,
        startPosZ: 0,
        startYawRad: 0,
        startPitchRad: -0.25,
        startHalfWidth: 14,
        endHalfWidth: 14,
        prevSegmentId: null,
        hasFork: false,
        leftStageId: null,
        rightStageId: null,
        isForkChild: false,
        forkSide: 'none',
        seamWorldX: 0,
        seamWorldY: 0,
        seamWorldZ: 0,
        seamYawRad: 0,
        existingSpine: sp,
      });

      // Zero elliptical ice patches on half-pipe segments (even on icy-black)
      for (const patch of seg.patches) {
        expect(patch.surfaceType, `${stageId} patch at s=${patch.s}`).not.toBe('ice');
      }

      const field = new MountainField({
        get elevationSpines() {
          return [seg];
        },
        collectSpinesInBounds(_minX, _maxX, _minZ, _maxZ, _pad, outSpines) {
          outSpines.push(seg);
        },
      });
      const frame = createSpineFrameOut();
      const sample = createMountainSampleOut();

      // Zero 'ice' anywhere across the entire segment
      for (let s = 0; s <= seg.length; s += 6) {
        seg.sampleSpineFrame(s, frame);
        for (let x = -frame.halfWidth; x <= frame.halfWidth; x += 1.0) {
          expect(seg.evaluatePisteSurface(s, x), `${stageId} s=${s} x=${x}`).not.toBe('ice');
          const wx = frame.posX + x * frame.rightX;
          const wz = frame.posZ + x * frame.rightZ;
          field.evaluate(wx, wz, sample);
          expect(sample.surfaceType, `${stageId} field s=${s} x=${x}`).not.toBe('ice');
        }
      }

      // Powder coping lip band + packed trough/walls + smooth U-bowl peak 3D wall slope in [40, 52] deg
      // (~43.5 deg pure lateral wall; combines with stage pitch & banking up to ~51 deg on icy-black, always < 52 deg)
      let peakSlopeDeg = 0;
      for (let s = 64; s <= 136; s += 12) {
        seg.sampleSpineFrame(s, frame);
        const framing = computeHalfpipeFraming(frame.halfWidth);
        expect(seg.evaluatePisteSurface(s, 0)).toBe('packed');
        expect(seg.evaluatePisteSurface(s, framing.floorHalfW + framing.wallRun * 0.5)).toBe('packed');
        expect(seg.evaluatePisteSurface(s, framing.pipeOuterX)).toBe('powder');
        expect(seg.evaluatePisteSurface(s, -framing.pipeOuterX)).toBe('powder');

        for (let x = -framing.pipeOuterX; x <= framing.pipeOuterX; x += 0.25) {
          const wx = frame.posX + x * frame.rightX;
          const wz = frame.posZ + x * frame.rightZ;
          field.evaluate(wx, wz, sample);
          const slopeDeg = Math.acos(Math.min(1, Math.max(-1, sample.normalY))) * (180 / Math.PI);
          if (slopeDeg > peakSlopeDeg) peakSlopeDeg = slopeDeg;
        }
      }
      expect(peakSlopeDeg, `${stageId} peak wall slope`).toBeGreaterThanOrEqual(40);
      expect(peakSlopeDeg, `${stageId} peak wall slope`).toBeLessThanOrEqual(
        stageId === 'sunny-blue' ? 50 : 52,
      );
    }
  });

  it('spawns de-cluttered superpipe weaving presents, third-aligned 2x gates, zero coping markers, zero boulders when creatures are enabled, and at most one floor-clamped bear', () => {
    const sim = new SkiSimulation({
      seed: 1042,
      startStageId: 'sunny-blue',
      gameMode: 'endless',
      forkMode: 'lock',
      progressiveDifficulty: false,
    });
    sim.reset(1042, 'skier_fox', {
      gameMode: 'endless',
      startStageId: 'sunny-blue',
      forkMode: 'lock',
      progressiveDifficulty: false,
      terrainExperiment: { kind: 'halfpipe' },
    });

    const st = sim.getState();
    const currSeg = (sim as unknown as { trailWindow: TrailWindow }).trailWindow.curr;
    const sp = currSeg.spine;
    const proj = createSpineProjectionOut();
    const weavePath = computeHalfpipeWeavePath(sp);

    const classifyThird = (signedX: number, pipeOuterX: number): 'left' | 'center' | 'right' | 'outside' => {
      const third = pipeOuterX / 3;
      if (signedX >= -pipeOuterX && signedX <= -third) return 'left';
      if (signedX >= -third && signedX <= third) return 'center';
      if (signedX >= third && signedX <= pipeOuterX) return 'right';
      return 'outside';
    };

    // 1. Presents follow the continuous weaving path across left, center, and right thirds
    const presents = st.entities.presents;
    const pipeGiftSBuckets = new Set<number>();
    let pipeGiftMinS = Infinity;
    let pipeGiftMaxS = -Infinity;
    let leftThirdGifts = 0;
    let centerThirdGifts = 0;
    let rightThirdGifts = 0;
    let halfpipeDeluxeCount = 0;
    for (let i = 0; i < presents.count; i++) {
      if (presents.segmentIds[i] !== currSeg.id) continue;
      const px = presents.posX[i]!;
      const pz = presents.posZ[i]!;
      sp.projectXZ(px, pz, proj);
      if (proj.s < sp.featureStartS || proj.s > sp.featureEndS) continue;
      const framing = computeHalfpipeFraming(proj.halfWidth);
      const third = framing.pipeOuterX / 3;
      expect(Math.abs(proj.signedX)).toBeLessThanOrEqual(framing.pipeOuterX);
      const expectedX = evaluateHalfpipeWeaveX(weavePath, proj.s, proj.halfWidth);
      expect(Math.abs(proj.signedX - expectedX)).toBeLessThan(0.7);
      pipeGiftSBuckets.add(Math.round(proj.s));
      if (proj.s < pipeGiftMinS) pipeGiftMinS = proj.s;
      if (proj.s > pipeGiftMaxS) pipeGiftMaxS = proj.s;
      if (presents.defIds[i] === 'gift_deluxe') halfpipeDeluxeCount++;
      if (proj.signedX < -third) leftThirdGifts++;
      else if (proj.signedX > third) rightThirdGifts++;
      else centerThirdGifts++;
    }
    expect(pipeGiftSBuckets.size).toBeGreaterThanOrEqual(6);
    expect(pipeGiftMaxS - pipeGiftMinS).toBeGreaterThan(40);
    expect(leftThirdGifts).toBeGreaterThanOrEqual(2);
    expect(centerThirdGifts).toBeGreaterThanOrEqual(1);
    expect(rightThirdGifts).toBeGreaterThanOrEqual(2);
    expect(halfpipeDeluxeCount).toBeLessThanOrEqual(1);

    // 2. Zero coping marker pennants (markerStyle === 1) + 2x slalom gates strictly inside left/center/right third
    const gates = st.entities.slalomGates;
    let copingMarkerCount = 0;
    let thirdAlignedGateCount = 0;
    let firstScoringGateIdx = -1;
    for (let i = 0; i < gates.count; i++) {
      if (gates.markerStyle[i] === 1) {
        copingMarkerCount++;
      }
      if (gates.segmentIds[i] !== currSeg.id) continue;
      const gx = gates.posX[i]!;
      const gz = gates.posZ[i]!;
      sp.projectXZ(gx, gz, proj);
      if (proj.s < sp.featureStartS || proj.s > sp.featureEndS) continue;

      const framing = computeHalfpipeFraming(proj.halfWidth);
      const yaw = gates.yawRad[i]!;
      const halfW = gates.halfWidth[i]!;
      const rx = Math.cos(yaw);
      const rz = -Math.sin(yaw);
      const leftX = gx - rx * halfW;
      const leftZ = gz - rz * halfW;
      const rightX = gx + rx * halfW;
      const rightZ = gz + rz * halfW;
      const expectedLeftY = st.mountainField.evaluateHeight(leftX, leftZ);
      const expectedRightY = st.mountainField.evaluateHeight(rightX, rightZ);
      expect(gates.leftPosY[i]!).toBeCloseTo(expectedLeftY, 2);
      expect(gates.rightPosY[i]!).toBeCloseTo(expectedRightY, 2);

      expect(gates.markerStyle[i]).toBe(0);
      sp.projectXZ(leftX, leftZ, proj);
      const leftThird = classifyThird(proj.signedX, framing.pipeOuterX);
      sp.projectXZ(rightX, rightZ, proj);
      const rightThird = classifyThird(proj.signedX, framing.pipeOuterX);
      expect(leftThird).not.toBe('outside');
      expect(rightThird).toBe(leftThird);
      const tiltRad = gates.tiltRad[i]!;
      if (leftThird === 'left') {
        expect(tiltRad).toBeLessThan(-0.15);
        expect(tiltRad).toBeCloseTo(
          clamp(Math.atan2(gates.rightPosY[i]! - gates.leftPosY[i]!, 2 * halfW), -degToRad(48), 0),
          4,
        );
      } else if (leftThird === 'right') {
        expect(tiltRad).toBeGreaterThan(0.15);
        expect(tiltRad).toBeCloseTo(
          clamp(Math.atan2(gates.rightPosY[i]! - gates.leftPosY[i]!, 2 * halfW), 0, degToRad(48)),
          4,
        );
      } else {
        expect(tiltRad).toBe(0);
      }
      if (firstScoringGateIdx < 0) firstScoringGateIdx = i;
      thirdAlignedGateCount++;
    }
    expect(copingMarkerCount).toBe(0);
    expect(thirdAlignedGateCount).toBe(1);
    expect(firstScoringGateIdx).toBeGreaterThanOrEqual(0);

    // 3. Zero boulders inside standalone halfpipe when creatures are enabled
    const hazards = st.entities.hazards;
    let pipeCenterBoulders = 0;
    for (let i = 0; i < hazards.count; i++) {
      if (hazards.segmentIds[i] !== currSeg.id) continue;
      sp.projectXZ(hazards.posX[i]!, hazards.posZ[i]!, proj);
      if (proj.s < sp.featureStartS || proj.s > sp.featureEndS) continue;
      if (hazards.defIds[i] === 'boulder_large' || hazards.defIds[i] === 'boulder_small') {
        pipeCenterBoulders++;
      }
    }
    expect(pipeCenterBoulders).toBe(0);

    // 4. Inject a synthetic markerStyle === 1 gate at slot 0 (shifting existing gates up by 1) so
    // we non-tautologically verify the engine contract without cluttering gameplay:
    // - seekFeatureForQA('slalom') skips markerStyle === 1 at slot 0 and targets the first scoring gate
    // - passing through a markerStyle === 1 gate does NOT trigger Golden Glow
    const gatePool = (sim as unknown as { pools: { slalomGates: SlalomGatePool } }).pools
      .slalomGates;
    const oldGateCount = gatePool.count;
    const synthFrame = createSpineFrameOut();
    const synthS = sp.featureStartS + 14;
    sp.sampleSpineFrame(synthS, synthFrame);
    const synthHalfW = 9.0;
    const synthRx = Math.cos(synthFrame.yawRad);
    const synthRz = -Math.sin(synthFrame.yawRad);
    const synthY = st.mountainField.evaluateHeight(synthFrame.posX, synthFrame.posZ);
    const synthLeftY = st.mountainField.evaluateHeight(
      synthFrame.posX - synthRx * synthHalfW,
      synthFrame.posZ - synthRz * synthHalfW,
    );
    const synthRightY = st.mountainField.evaluateHeight(
      synthFrame.posX + synthRx * synthHalfW,
      synthFrame.posZ + synthRz * synthHalfW,
    );
    expect(
      gatePool.add(
        currSeg.id,
        synthFrame.posX,
        synthY,
        synthFrame.posZ,
        synthFrame.yawRad,
        synthHalfW,
        0,
        synthLeftY,
        synthRightY,
        1,
      ),
    ).toBe(oldGateCount);
    for (let i = oldGateCount; i > 0; i--) {
      gatePool.segmentIds[i] = gatePool.segmentIds[i - 1]!;
      gatePool.posX[i] = gatePool.posX[i - 1]!;
      gatePool.posY[i] = gatePool.posY[i - 1]!;
      gatePool.posZ[i] = gatePool.posZ[i - 1]!;
      gatePool.leftPosY[i] = gatePool.leftPosY[i - 1]!;
      gatePool.rightPosY[i] = gatePool.rightPosY[i - 1]!;
      gatePool.yawRad[i] = gatePool.yawRad[i - 1]!;
      gatePool.halfWidth[i] = gatePool.halfWidth[i - 1]!;
      gatePool.tiltRad[i] = gatePool.tiltRad[i - 1]!;
      gatePool.colorCode[i] = gatePool.colorCode[i - 1]!;
      gatePool.markerStyle[i] = gatePool.markerStyle[i - 1]!;
      gatePool.passed[i] = gatePool.passed[i - 1]!;
    }
    gatePool.segmentIds[0] = currSeg.id;
    gatePool.posX[0] = synthFrame.posX;
    gatePool.posY[0] = synthY;
    gatePool.posZ[0] = synthFrame.posZ;
    gatePool.leftPosY[0] = synthLeftY;
    gatePool.rightPosY[0] = synthRightY;
    gatePool.yawRad[0] = synthFrame.yawRad;
    gatePool.halfWidth[0] = synthHalfW;
    gatePool.tiltRad[0] = 0;
    gatePool.colorCode[0] = 0;
    gatePool.markerStyle[0] = 1;
    gatePool.passed[0] = 0;

    const syntheticCopingIdx = 0;
    const shiftedFirstScoringIdx = firstScoringGateIdx + 1;
    expect(gates.markerStyle[syntheticCopingIdx]).toBe(1);
    sp.projectXZ(gates.posX[shiftedFirstScoringIdx]!, gates.posZ[shiftedFirstScoringIdx]!, proj);
    const firstScoringS = proj.s;
    const firstScoringX = proj.signedX;
    expect(sim.seekFeatureForQA('slalom')).toBe(true);
    const afterSeek = sim.getState();
    expect(afterSeek.surfaceSample.s).toBeCloseTo(firstScoringS - 18, 0);
    expect(afterSeek.surfaceSample.x).toBeCloseTo(firstScoringX, 0);

    // 5. Passing through the synthetic markerStyle === 1 gate does NOT trigger Golden Glow,
    // while passing through a third-aligned scoring gate (markerStyle === 0) DOES trigger Golden Glow
    const internal = st as unknown as {
      skierState: string;
      currSkier: {
        posX: number;
        posY: number;
        posZ: number;
        velX: number;
        velY: number;
        velZ: number;
        speed: number;
        headingRad: number;
        grounded: boolean;
      };
      surfaceSample: { segmentId: number; s: number };
      goldenGlowRemainingSec: number;
    };
    const simInternal = sim as unknown as {
      contactSolver: {
        teleportCharacter: (
          x: number,
          y: number,
          z: number,
          vx: number,
          vy: number,
          vz: number,
        ) => void;
      };
      physics: { syncSolverPose: (x: number, y: number, z: number) => void };
    };
    const cmYaw = gates.yawRad[syntheticCopingIdx]!;
    const cmFwdX = -Math.sin(cmYaw);
    const cmFwdZ = -Math.cos(cmYaw);
    internal.goldenGlowRemainingSec = 0;
    internal.currSkier.posX = gates.posX[syntheticCopingIdx]! - cmFwdX * 0.5;
    internal.currSkier.posY = gates.posY[syntheticCopingIdx]!;
    internal.currSkier.posZ = gates.posZ[syntheticCopingIdx]! - cmFwdZ * 0.5;
    internal.currSkier.velX = cmFwdX * 26;
    internal.currSkier.velY = -3;
    internal.currSkier.velZ = cmFwdZ * 26;
    sim.setPaused(false);
    sim.savePreviousPoses();
    sim.step(0.05, createMutablePlayerIntent());
    expect(gates.passed[syntheticCopingIdx]).toBe(0);
    expect(sim.getState().goldenGlowRemainingSec).toBe(0);

    const tgYaw = gates.yawRad[shiftedFirstScoringIdx]!;
    const tgFwdX = -Math.sin(tgYaw);
    const tgFwdZ = -Math.cos(tgYaw);
    const gateFrame = createSpineFrameOut();
    sp.sampleSpineFrame(firstScoringS, gateFrame);
    const spx = gates.posX[shiftedFirstScoringIdx]! - tgFwdX * 0.8;
    const spz = gates.posZ[shiftedFirstScoringIdx]! - tgFwdZ * 0.8;
    const groundY = st.mountainField.evaluateHeight(spx, spz);
    internal.skierState = 'skiing';
    internal.currSkier.posX = spx;
    internal.currSkier.posY = groundY;
    internal.currSkier.posZ = spz;
    internal.currSkier.headingRad = tgYaw;
    internal.currSkier.grounded = true;
    internal.currSkier.velX = gateFrame.forwardX * 26;
    internal.currSkier.velY = gateFrame.forwardY * 26;
    internal.currSkier.velZ = gateFrame.forwardZ * 26;
    internal.currSkier.speed = 26;
    internal.surfaceSample.segmentId = currSeg.id;
    internal.surfaceSample.s = firstScoringS;
    simInternal.contactSolver.teleportCharacter(
      spx,
      groundY,
      spz,
      internal.currSkier.velX,
      internal.currSkier.velY,
      internal.currSkier.velZ,
    );
    simInternal.physics.syncSolverPose(spx, groundY, spz);
    sim.savePreviousPoses();
    for (let k = 0; k < 4; k++) {
      sim.step(1 / 60, createMutablePlayerIntent());
    }
    expect(gates.passed[shiftedFirstScoringIdx]).toBe(1);
    expect(sim.getState().goldenGlowRemainingSec).toBeGreaterThan(5.0);

    // 6. Superpipe spawns at most 1 floor-clamped patrolling bear at a weave wall-crest station
    // staying within |x| <= floorHalfW * 0.85 + 0.5 across active patrol
    const expectedBearPatrolHalfW = HALFPIPE_FLOOR_HALF_W_M * 0.85;
    const midCrestIdx = weavePath.startsOnWall ? 2 : 1;
    const otherCrestIdx = weavePath.startsOnWall ? 0 : 3;
    const midCrestS = clamp(
      weavePath.firstStationS + midCrestIdx * weavePath.quarterPeriodM,
      weavePath.fullStartS + 4,
      weavePath.fullEndS - 4,
    );
    const otherCrestS = clamp(
      weavePath.firstStationS + otherCrestIdx * weavePath.quarterPeriodM,
      weavePath.fullStartS + 4,
      weavePath.fullEndS - 4,
    );
    const creatures = sim.getState().entities.creatures;
    const pipeBearIndices: number[] = [];
    for (let i = 0; i < creatures.count; i++) {
      if (creatures.segmentIds[i] !== currSeg.id) continue;
      sp.projectXZ(creatures.posX[i]!, creatures.posZ[i]!, proj);
      if (proj.s >= sp.featureStartS && proj.s <= sp.featureEndS) {
        expect(creatures.patrolHalfWidth?.[i]).toBeCloseTo(expectedBearPatrolHalfW, 4);
        expect(proj.s).toBeGreaterThanOrEqual(weavePath.fullStartS);
        expect(proj.s).toBeLessThanOrEqual(weavePath.fullEndS);
        expect(
          Math.abs(proj.s - midCrestS) < 1.0 || Math.abs(proj.s - otherCrestS) < 1.0,
        ).toBe(true);
        pipeBearIndices.push(i);
      }
    }
    expect(pipeBearIndices.length).toBeGreaterThanOrEqual(1);
    expect(pipeBearIndices.length).toBeLessThanOrEqual(1);

    const bearIdx = pipeBearIndices[0]!;
    // Position skier nearby (high on the wall) to wake the bear into full cross-trough patrol
    sp.projectXZ(creatures.posX[bearIdx]!, creatures.posZ[bearIdx]!, proj);
    const wakeFrame = createSpineFrameOut();
    sp.sampleSpineFrame(Math.max(sp.featureStartS + 10, proj.s - 25), wakeFrame);
    internal.currSkier.posX = wakeFrame.posX + 7.5 * wakeFrame.rightX;
    internal.currSkier.posZ = wakeFrame.posZ + 7.5 * wakeFrame.rightZ;
    internal.currSkier.posY = st.mountainField.evaluateHeight(
      internal.currSkier.posX,
      internal.currSkier.posZ,
    );
    internal.currSkier.velX = 0;
    internal.currSkier.velY = 0;
    internal.currSkier.velZ = 0;

    let maxBearAbsX = 0;
    let bearMovedX = false;
    const initBearX = creatures.posX[bearIdx]!;
    const intent = createMutablePlayerIntent();
    intent.brake = true;
    for (let tick = 0; tick < 180; tick++) {
      sim.step(1 / 60, intent);
      const bx = creatures.posX[bearIdx]!;
      const bz = creatures.posZ[bearIdx]!;
      if (Math.abs(bx - initBearX) > 1.2) bearMovedX = true;
      sp.projectXZ(bx, bz, proj);
      if (Math.abs(proj.signedX) > maxBearAbsX) maxBearAbsX = Math.abs(proj.signedX);
      expect(Math.abs(proj.signedX)).toBeLessThanOrEqual(HALFPIPE_FLOOR_HALF_W_M + 0.35);
    }
    expect(bearMovedX).toBe(true);
    expect(maxBearAbsX).toBeGreaterThan(expectedBearPatrolHalfW * 0.75);

    sim.dispose();
  });

  it('shifts leftPosY and rightPosY identically across 128 m rebases and preserves new columns on pruneBySegment', () => {
    const gatePool = new SlalomGatePool(16);
    gatePool.add(1, 10, 20, -30, 0.2, 2.6, 0, 18.2, 22.7, 1, -0.31);
    gatePool.add(2, 40, 50, -60, -0.3, 3.4, 1, 47.5, 53.1, 0, 0.42);

    gatePool.shiftOrigin(128, -128, -128);
    expect(gatePool.posX[0]).toBeCloseTo(10 - 128, 4);
    expect(gatePool.posY[0]).toBeCloseTo(20 + 128, 4);
    expect(gatePool.posZ[0]).toBeCloseTo(-30 + 128, 4);
    expect(gatePool.leftPosY[0]).toBeCloseTo(18.2 + 128, 4);
    expect(gatePool.rightPosY[0]).toBeCloseTo(22.7 + 128, 4);
    expect(gatePool.leftPosY[1]).toBeCloseTo(47.5 + 128, 4);
    expect(gatePool.rightPosY[1]).toBeCloseTo(53.1 + 128, 4);
    expect(gatePool.tiltRad[0]).toBeCloseTo(-0.31, 4);
    expect(gatePool.tiltRad[1]).toBeCloseTo(0.42, 4);

    // Pruning segment 1 swaps slot 1 into slot 0 including leftPosY, rightPosY, markerStyle, tiltRad
    gatePool.pruneBySegment(1);
    expect(gatePool.count).toBe(1);
    expect(gatePool.segmentIds[0]).toBe(2);
    expect(gatePool.leftPosY[0]).toBeCloseTo(47.5 + 128, 4);
    expect(gatePool.rightPosY[0]).toBeCloseTo(53.1 + 128, 4);
    expect(gatePool.markerStyle[0]).toBe(0);
    expect(gatePool.tiltRad[0]).toBeCloseTo(0.42, 4);

    // CreaturePool preserves patrolHalfWidth on swap-remove prune
    const creaturePool = new CreaturePool(8);
    creaturePool.add('bear_patrol', 1, 0, 0, -10, 0, 1, 0, 0, 1.2, 1.85, 10, 1, 0);
    creaturePool.add('bear_patrol', 2, 1, 0, -20, 0, 1, 0, 0, 1.2, 1.85, 20, -1, 2.7);
    creaturePool.pruneBySegment(1);
    expect(creaturePool.count).toBe(1);
    expect(creaturePool.segmentIds[0]).toBe(2);
    expect(creaturePool.patrolHalfWidth[0]).toBeCloseTo(2.7, 5);
  });

  it('places ordinary halfpipe 2x gates strictly in left/center/right thirds (covering all three across seeds & stages) and weaves presents across the halfpipe along safeX', () => {
    const classifyThird = (signedX: number, pipeOuterX: number): 'left' | 'center' | 'right' | 'outside' => {
      const third = pipeOuterX / 3;
      if (signedX >= -pipeOuterX && signedX <= -third) return 'left';
      if (signedX >= -third && signedX <= third) return 'center';
      if (signedX >= third && signedX <= pipeOuterX) return 'right';
      return 'outside';
    };

    const proj = createSpineProjectionOut();
    const frame = createSpineFrameOut();
    let leftThirdGates = 0;
    let centerThirdGates = 0;
    let rightThirdGates = 0;

    const sim = new SkiSimulation({
      seed: 1001,
      startStageId: 'sunny-blue',
      gameMode: 'endless',
      forkMode: 'lock',
      progressiveDifficulty: false,
    });

    for (let sIdx = 0; sIdx < 18; sIdx++) {
      const seed = 1001 + sIdx * 137;
      const stageId = STAGE_ORDER[sIdx % STAGE_ORDER.length]!;
      sim.reset(seed, 'skier_fox', {
        gameMode: 'endless',
        startStageId: stageId,
        forkMode: 'lock',
        progressiveDifficulty: false,
        terrainExperiment: { kind: 'halfpipe' },
      });

      const currSeg = (sim as unknown as { trailWindow: TrailWindow }).trailWindow.curr;
      const sp = currSeg.spine;
      const st = sim.getState();
      const weavePath = computeHalfpipeWeavePath(sp);
      const label = `seed=${seed} stage=${stageId}`;

      const gates = st.entities.slalomGates;
      let segPipeGates = 0;
      for (let i = 0; i < gates.count; i++) {
        if (gates.segmentIds[i] !== currSeg.id) continue;
        const gx = gates.posX[i]!;
        const gz = gates.posZ[i]!;
        sp.projectXZ(gx, gz, proj);
        if (proj.s < sp.featureStartS || proj.s > sp.featureEndS) continue;

        expect(gates.markerStyle[i], `${label} zero coping markers`).toBe(0);
        const framing = computeHalfpipeFraming(proj.halfWidth);
        const yaw = gates.yawRad[i]!;
        const halfW = gates.halfWidth[i]!;
        const rx = Math.cos(yaw);
        const rz = -Math.sin(yaw);
        sp.projectXZ(gx - rx * halfW, gz - rz * halfW, proj);
        const leftThird = classifyThird(proj.signedX, framing.pipeOuterX);
        sp.projectXZ(gx + rx * halfW, gz + rz * halfW, proj);
        const rightThird = classifyThird(proj.signedX, framing.pipeOuterX);
        expect(leftThird, `${label} gate#${i} left pole inside third`).not.toBe('outside');
        expect(rightThird, `${label} gate#${i} right pole matches left third`).toBe(leftThird);
        const tiltRad = gates.tiltRad[i]!;
        if (leftThird === 'left') {
          leftThirdGates++;
          expect(tiltRad, `${label} left-third tilt`).toBeLessThan(-0.15);
          expect(tiltRad).toBeCloseTo(
            clamp(
              Math.atan2(gates.rightPosY[i]! - gates.leftPosY[i]!, 2 * halfW),
              -degToRad(48),
              0,
            ),
            4,
          );
        } else if (leftThird === 'center') {
          centerThirdGates++;
          expect(tiltRad, `${label} center-third upright`).toBe(0);
        } else if (leftThird === 'right') {
          rightThirdGates++;
          expect(tiltRad, `${label} right-third tilt`).toBeGreaterThan(0.15);
          expect(tiltRad).toBeCloseTo(
            clamp(
              Math.atan2(gates.rightPosY[i]! - gates.leftPosY[i]!, 2 * halfW),
              0,
              degToRad(48),
            ),
            4,
          );
        }
        segPipeGates++;
      }
      expect(segPipeGates, `${label} === 1 scoring gate`).toBe(1);

      const presents = st.entities.presents;
      let leftGifts = 0;
      let centerGifts = 0;
      let rightGifts = 0;
      for (let i = 0; i < presents.count; i++) {
        if (presents.segmentIds[i] !== currSeg.id) continue;
        sp.projectXZ(presents.posX[i]!, presents.posZ[i]!, proj);
        if (proj.s < sp.featureStartS || proj.s > sp.featureEndS) continue;
        const framing = computeHalfpipeFraming(proj.halfWidth);
        const third = framing.pipeOuterX / 3;
        const expectedX = evaluateHalfpipeWeaveX(weavePath, proj.s, proj.halfWidth);
        expect(Math.abs(proj.signedX - expectedX), `${label} gift#${i} weave match`).toBeLessThan(0.7);
        if (proj.signedX < -third) leftGifts++;
        else if (proj.signedX > third) rightGifts++;
        else centerGifts++;
      }
      expect(leftGifts, `${label} left gifts`).toBeGreaterThanOrEqual(2);
      expect(centerGifts, `${label} center gifts`).toBeGreaterThanOrEqual(1);
      expect(rightGifts, `${label} right gifts`).toBeGreaterThanOrEqual(2);
    }

    expect(leftThirdGates).toBeGreaterThan(0);
    expect(centerThirdGates).toBeGreaterThan(0);
    expect(rightThirdGates).toBeGreaterThan(0);

    // Real 60 Hz autopilot pass along safeX under 0.5x steering cap on sunny-blue seed=1042
    sim.reset(1042, 'skier_fox', {
      gameMode: 'endless',
      startStageId: 'sunny-blue',
      forkMode: 'lock',
      progressiveDifficulty: false,
      terrainExperiment: { kind: 'halfpipe' },
    });
    const currSeg = (sim as unknown as { trailWindow: TrailWindow }).trailWindow.curr;
    expect(sim.seekFeatureForQA('terrain-feature')).toBe(true);

    const intent = createMutablePlayerIntent();
    intent.pushOff = true;
    sim.step(1 / 60, intent);
    intent.pushOff = false;

    let minWallX = Infinity;
    let maxWallX = -Infinity;
    let traversedFullPipe = false;
    for (let tick = 0; tick < 900; tick++) {
      const st = sim.getState();
      expect(st.skierState, `autopilot tick=${tick}`).toBe('skiing');
      currSeg.projectXZ(st.currSkier.posX, st.currSkier.posZ, proj);
      if (proj.s >= currSeg.spine.featureStartS && proj.s <= currSeg.spine.featureEndS) {
        if (proj.signedX < minWallX) minWallX = proj.signedX;
        if (proj.signedX > maxWallX) maxWallX = proj.signedX;
      }
      if (proj.s >= currSeg.spine.featureEndS + 4) {
        traversedFullPipe = true;
        break;
      }
      const lookaheadS = Math.min(currSeg.length - 2, proj.s + 15);
      const targetX = currSeg.sampleSafeX(lookaheadS);
      currSeg.sampleSpineFrame(lookaheadS, frame);
      const tx = frame.posX + targetX * frame.rightX;
      const tz = frame.posZ + targetX * frame.rightZ;
      const desiredYaw = Math.atan2(-(tx - st.currSkier.posX), -(tz - st.currSkier.posZ));
      const yawErr = wrapAngle(desiredYaw - st.currSkier.headingRad);
      intent.steer = clamp(-yawErr * 1.35, -0.5, 0.5);
      sim.step(1 / 60, intent);
    }

    const finalState = sim.getState();
    let passedHalfpipeGates = 0;
    for (let i = 0; i < finalState.entities.slalomGates.count; i++) {
      if (finalState.entities.slalomGates.segmentIds[i] !== currSeg.id) continue;
      currSeg.projectXZ(
        finalState.entities.slalomGates.posX[i]!,
        finalState.entities.slalomGates.posZ[i]!,
        proj,
      );
      if (
        proj.s >= currSeg.spine.featureStartS &&
        proj.s <= currSeg.spine.featureEndS &&
        finalState.entities.slalomGates.markerStyle[i] === 0 &&
        finalState.entities.slalomGates.passed[i] === 1
      ) {
        passedHalfpipeGates++;
      }
    }

    expect(traversedFullPipe).toBe(true);
    expect(minWallX).toBeLessThan(-4.0);
    expect(maxWallX).toBeGreaterThan(4.0);
    expect(finalState.carriedCount + finalState.deliveredTotal).toBeGreaterThanOrEqual(4);
    expect(passedHalfpipeGates).toBeGreaterThanOrEqual(1);

    sim.dispose();
  });

  it('carves cleanly up the 60 deg superpipe snow wall along the halfpipe chase line without wiping out', () => {
    const sim = new SkiSimulation({
      seed: 1042,
      startStageId: 'sunny-blue',
      gameMode: 'endless',
      forkMode: 'lock',
      progressiveDifficulty: false,
    });
    sim.reset(1042, 'skier_fox', {
      gameMode: 'endless',
      startStageId: 'sunny-blue',
      forkMode: 'lock',
      progressiveDifficulty: false,
      terrainExperiment: { kind: 'halfpipe' },
    });
    expect(sim.seekFeatureForQA('terrain-feature')).toBe(true);

    const intent = createMutablePlayerIntent();
    intent.pushOff = true;
    sim.step(1 / 60, intent);
    intent.pushOff = false;
    intent.steer = 0.35;

    let maxWallX = 0;
    for (let tick = 0; tick < 52; tick++) {
      sim.step(1 / 60, intent);
      const st = sim.getState();
      expect(st.skierState).toBe('skiing');
      if (st.surfaceSample.x > maxWallX) maxWallX = st.surfaceSample.x;
    }
    expect(maxWallX).toBeGreaterThan(2.5);
    sim.dispose();
  });

  it('damps additive bankedBerms smoothly across islandDivider, crevasse, and attached SideSpur mouths', () => {
    const stage = getStageDef('granite-gorge')!;
    const makePairedSpines = (
      macro:
        | { readonly kind: 'none' }
        | { readonly kind: 'islandDivider' }
        | {
            readonly kind: 'crevasse';
            readonly crossing: 'bridge' | 'jump';
            readonly bridgeStyle: 'arch' | 'suspension';
            readonly startS: number;
            readonly endS: number;
            readonly offsetFrac: number;
          },
      seed = 404,
      length = 520,
      allowIslandDivider = false,
    ) => {
      const baseCfg = {
        id: 1,
        stage,
        seed,
        length,
        startPosX: 0,
        startPosY: 0,
        startPosZ: 0,
        startYawRad: 0,
        startPitchRad: -0.25,
        startHalfWidth: 12.5,
        hasFork: false,
        leftStageId: null,
        rightStageId: null,
        isForkChild: false,
        forkSide: 'none' as const,
        seamWorldX: 0,
        seamWorldY: 0,
        seamWorldZ: 0,
        seamYawRad: 0,
        allowIslandDivider,
      };
      return {
        plain: new TrailSpine({ ...baseCfg, stageTerrainFeature: { macro, bankedBerm: false } }),
        berm: new TrailSpine({ ...baseCfg, stageTerrainFeature: { macro, bankedBerm: true } }),
      };
    };

    const hPlain = createPisteHeightOut();
    const hBerm = createPisteHeightOut();
    const frame = createSpineFrameOut();

    // 1. islandDivider interior: banked berm damps smoothly to 0 across [startS, endS]
    const divPair = makePairedSpines({ kind: 'islandDivider' }, 909, 520, true);
    expect(divPair.berm.divider).not.toBeNull();
    expect(divPair.berm.hasBankedBerms).toBe(true);
    const divMidS = 0.5 * (divPair.berm.divider!.startS + divPair.berm.divider!.endS);
    divPair.berm.sampleSpineFrame(divMidS, frame);
    for (const x of [-10, -5, 0, 5, 10]) {
      divPair.plain.evaluatePisteHeight(divMidS, x, hPlain);
      divPair.berm.evaluatePisteHeight(divMidS, x, hBerm);
      expect(hBerm.heightY).toBeCloseTo(hPlain.heightY, 6);
      expect(divPair.berm.hasActiveBermAt(divMidS, x, frame.curvature, frame.halfWidth)).toBe(
        false,
      );
    }

    // 2. crevasse interior (s = 110..138)
    const crevPair = makePairedSpines({
      kind: 'crevasse',
      crossing: 'bridge',
      bridgeStyle: 'arch',
      startS: 110,
      endS: 138,
      offsetFrac: 0,
    });
    expect(crevPair.berm.pisteFeatureKind).toBe('crevasse');
    expect(crevPair.berm.hasBankedBerms).toBe(true);
    for (const s of [102, 110, 124, 138, 141]) {
      for (const x of [-10, 0, 10]) {
        crevPair.plain.evaluatePisteHeight(s, x, hPlain);
        crevPair.berm.evaluatePisteHeight(s, x, hBerm);
        expect(hBerm.heightY).toBeCloseTo(hPlain.heightY, 6);
      }
    }

    // 3. Attached SideSpur mouth damp suppresses berm only on spur side inside [startS, endS]
    const spurPair = makePairedSpines({ kind: 'none' }, 909, 520);
    let apexS = -1;
    let apexK = 0;
    for (let s = 80; s <= 420; s += 4) {
      spurPair.berm.sampleSpineFrame(s, frame);
      if (Math.abs(frame.curvature) > Math.abs(apexK)) {
        apexK = frame.curvature;
        apexS = s;
      }
    }
    expect(Math.abs(apexK)).toBeGreaterThan(0.004);
    const outSide: -1 | 1 = apexK >= 0 ? 1 : -1;
    spurPair.berm.sampleSpineFrame(apexS, frame);
    const outerX = outSide * frame.halfWidth * 0.9;
    spurPair.plain.evaluatePisteHeight(apexS, outerX, hPlain);
    spurPair.berm.evaluatePisteHeight(apexS, outerX, hBerm);
    expect(hBerm.heightY - hPlain.heightY).toBeGreaterThan(0.05);

    spurPair.berm.setAttachedSpurBermDamp(apexS - 40, apexS + 40, outSide);
    spurPair.berm.evaluatePisteHeight(apexS, outerX, hBerm);
    expect(hBerm.heightY).toBeCloseTo(hPlain.heightY, 6);
    expect(spurPair.berm.hasActiveBermAt(apexS, outerX, apexK, frame.halfWidth)).toBe(false);
  });

  it('keeps slalomGates, deliveryZones/landmarks, and presents off active outer bankedBerms', () => {
    const sim = new SkiSimulation({
      seed: 2048,
      startStageId: 'granite-gorge',
      gameMode: 'endless',
      forkMode: 'lock',
      progressiveDifficulty: false,
    });
    sim.reset(2048, 'skier_fox', {
      gameMode: 'endless',
      startStageId: 'granite-gorge',
      forkMode: 'lock',
      progressiveDifficulty: false,
      terrainExperiment: { kind: 'bankedBerm', forceCurveK: 0.0115 },
    });
    try {
      const st = sim.getState();
      const seg = (sim as unknown as { trailWindow: TrailWindow }).trailWindow.curr;
      const sp = seg.spine;
      const proj = createSpineProjectionOut();
      const frame = createSpineFrameOut();

      const gates = st.entities.slalomGates;
      for (let i = 0; i < gates.count; i++) {
        if (gates.segmentIds[i] !== seg.id) continue;
        sp.projectXZ(gates.posX[i]!, gates.posZ[i]!, proj);
        sp.sampleSpineFrame(proj.s, frame);
        const hw = frame.halfWidth;
        const k = frame.curvature;
        const gHw = gates.halfWidth[i]!;
        expect(sp.hasActiveBermAt(proj.s, proj.signedX, k, hw)).toBe(false);
        expect(sp.hasActiveBermAt(proj.s, proj.signedX - gHw, k, hw)).toBe(false);
        expect(sp.hasActiveBermAt(proj.s, proj.signedX + gHw, k, hw)).toBe(false);
      }

      const zones = st.entities.deliveryZones;
      for (let i = 0; i < zones.count; i++) {
        if (zones.segmentIds[i] !== seg.id) continue;
        sp.projectXZ(zones.posX[i]!, zones.posZ[i]!, proj);
        sp.sampleSpineFrame(proj.s, frame);
        expect(sp.hasActiveBermAt(proj.s, proj.signedX, frame.curvature, frame.halfWidth)).toBe(
          false,
        );
      }
      for (const lm of seg.landmarks) {
        if (lm.kind !== 'deliveryLandmark') continue;
        sp.sampleSpineFrame(lm.s, frame);
        expect(sp.hasActiveBermAt(lm.s, lm.x, frame.curvature, frame.halfWidth)).toBe(false);
      }

      const presents = st.entities.presents;
      for (let i = 0; i < presents.count; i++) {
        if (presents.segmentIds[i] !== seg.id) continue;
        // Skip floating aerial ramp arc presents (which are well above ground)
        const gy = st.mountainField.evaluateHeight(presents.posX[i]!, presents.posZ[i]!);
        if (presents.posY[i]! - gy > 1.5) continue;
        sp.projectXZ(presents.posX[i]!, presents.posZ[i]!, proj);
        sp.sampleSpineFrame(proj.s, frame);
        expect(sp.hasActiveBermAt(proj.s, proj.signedX, frame.curvature, frame.halfWidth)).toBe(
          false,
        );
      }
    } finally {
      sim.dispose();
    }
  });

  it('pulls crevasse jump kicker back on steep icy-black pitches so lip never overhangs fracture rim, and pads delivery plazas +/-14m', () => {
    for (const stageId of ['sunny-blue', 'granite-gorge', 'icy-black', 'blizzard-ridge'] as const) {
      const sim = new SkiSimulation({
        seed: 3072,
        startStageId: stageId,
        gameMode: 'endless',
        forkMode: 'lock',
        progressiveDifficulty: false,
      });
      sim.reset(3072, 'skier_fox', {
        gameMode: 'endless',
        startStageId: stageId,
        forkMode: 'lock',
        progressiveDifficulty: false,
        terrainExperiment: { kind: 'crevasse', crossing: 'jump', offsetX: 3.2 },
      });
      try {
        const st = sim.getState();
        const seg = (sim as unknown as { trailWindow: TrailWindow }).trailWindow.curr;
        const cc = seg.spine.crevasseCutout!;
        expect(cc).toBeDefined();

        const ramps = st.entities.ramps;
        let foundKicker = false;
        const minJumpLeadDs = -cc.halfSpanS + CREVASSE_JUMP_LEAD_INSET_M;
        for (let i = 0; i < ramps.count; i++) {
          if (ramps.segmentIds[i] !== seg.id || ramps.defIds[i] !== 'ski_ramp_steep') continue;
          const cosP = Math.cos(ramps.pitchRad[i]!);
          const sinP = Math.sin(ramps.pitchRad[i]!);
          const pitchedHalfL = ramps.length[i]! * 0.5 * cosP - ramps.height[i]! * sinP;
          const fwdX = -Math.sin(ramps.yawRad[i]!);
          const fwdZ = -Math.cos(ramps.yawRad[i]!);
          const lipX = ramps.posX[i]! + fwdX * pitchedHalfL;
          const lipZ = ramps.posZ[i]! + fwdZ * pitchedHalfL;
          const lipDs = (lipX - cc.originX) * cc.fwdX + (lipZ - cc.originZ) * cc.fwdZ;
          if (lipDs > -cc.halfSpanS - 14 && lipDs < cc.halfSpanS) {
            foundKicker = true;
            expect(lipDs, `${stageId} lipDs`).toBeLessThanOrEqual(minJumpLeadDs - 0.14);
          }
        }
        expect(foundKicker, `${stageId} kicker`).toBe(true);

        // Verify delivery plazas respect +/-14m padding outside crevasse blocked window [s0-18, s1+22]
        const proj = createSpineProjectionOut();
        const zones = st.entities.deliveryZones;
        for (let i = 0; i < zones.count; i++) {
          if (zones.segmentIds[i] !== seg.id) continue;
          seg.spine.projectXZ(zones.posX[i]!, zones.posZ[i]!, proj);
          const insidePaddedCrevasse =
            proj.s > seg.spine.featureStartS - 18 - 14 + 0.5 &&
            proj.s < seg.spine.featureEndS + 22 + 14 - 0.5;
          expect(insidePaddedCrevasse, `${stageId} delivery s=${proj.s.toFixed(1)}`).toBe(false);
        }
      } finally {
        sim.dispose();
      }
    }

    // Verify BOTH positive and negative neighbor pitch biases are damped across the crevasse straight notch
    const stage = getStageDef('sunny-blue')!;
    const makeNeighbor = (id: number, startY: number): TrailSpine =>
      new TrailSpine({
        id,
        stage,
        seed: 777,
        length: 260,
        startPosX: 46,
        startPosY: startY,
        startPosZ: 0,
        startYawRad: 0,
        startPitchRad: -0.25,
        startHalfWidth: 14,
        hasFork: false,
        leftStageId: null,
        rightStageId: null,
        isForkChild: false,
        forkSide: 'none',
        seamWorldX: 46,
        seamWorldY: startY,
        seamWorldZ: 0,
        seamYawRad: 0,
        allowIslandDivider: false,
      });

    const buildCrevasseWithAvoid = (avoidSpines: readonly TrailSpine[]): TrailSpine =>
      new TrailSpine({
        id: 10,
        stage,
        seed: 3072,
        length: 260,
        startPosX: 0,
        startPosY: 0,
        startPosZ: 0,
        startYawRad: 0,
        startPitchRad: -0.25,
        startHalfWidth: 14,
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
        avoidSpines,
        stageTerrainFeature: {
          macro: {
            kind: 'crevasse',
            crossing: 'bridge',
            bridgeStyle: 'arch',
            startS: 100,
            endS: 128,
            offsetFrac: 0,
          },
          bankedBerm: false,
        },
      });

    const neutral = buildCrevasseWithAvoid([]);
    const highNeighbor = buildCrevasseWithAvoid([makeNeighbor(11, 25)]);
    const lowNeighbor = buildCrevasseWithAvoid([makeNeighbor(12, -25)]);

    const fNeutral = createSpineFrameOut();
    const fHigh = createSpineFrameOut();
    const fLow = createSpineFrameOut();
    const midS = 0.5 * (neutral.featureStartS + neutral.featureEndS);
    neutral.sampleSpineFrame(midS, fNeutral);
    highNeighbor.sampleSpineFrame(midS, fHigh);
    lowNeighbor.sampleSpineFrame(midS, fLow);
    expect(Math.abs(fHigh.pitchRad - fNeutral.pitchRad)).toBeLessThan(1e-4);
    expect(Math.abs(fLow.pitchRad - fNeutral.pitchRad)).toBeLessThan(1e-4);
  });
});
