import { describe, expect, it } from 'vitest';
import type { SideLandscapeSpec } from '../../content/types';
import {
  createMountainColumnOut,
  createMountainSampleOut,
  createTerrainGridSampleOut,
  type SpineCorridorSideView,
} from '../contracts';
import { MountainField } from '../mountainField';
import { TerrainClearanceCache } from '../terrainClearanceCache';
import {
  accumulateCorridorSideScalar,
  computeCorridorSmoothDenom,
  computePisteHeightBlendW,
  createCorridorReliefAccum,
  createCorridorReliefOut,
  evaluateOuterValleyRim,
  evaluateRimModulation,
  evaluateSideModulation,
  finalizeCorridorRelief,
  OUTER_RIM_START_M,
  resetCorridorReliefAccum,
} from '../terrainFieldMath';
import { TrailWindow } from '../trailWindow';

function makeCorridorSide(
  xs: number[],
  zs: number[],
  radii: number[],
  weights: number[],
  amps: number[],
): SpineCorridorSideView {
  const invRSq = new Float32Array(radii.map((r) => 1 / (r * r)));
  return {
    sideSign: 1,
    count: xs.length,
    posX: new Float64Array(xs),
    posZ: new Float64Array(zs),
    radius: new Float32Array(radii),
    invRadiusSq: invRSq,
    kernelWeight: new Float32Array(weights),
    ampMag: new Float32Array(amps),
    boundsMinX: Math.min(...xs.map((x, i) => x - radii[i]!)),
    boundsMaxX: Math.max(...xs.map((x, i) => x + radii[i]!)),
    boundsMinZ: Math.min(...zs.map((z, i) => z - radii[i]!)),
    boundsMaxZ: Math.max(...zs.map((z, i) => z + radii[i]!)),
  };
}

describe('terrainFieldMath kernels', () => {
  it('enforces exact endpoints, monotonicity, and mid-shoulder softening in computePisteHeightBlendW', () => {
    expect(computePisteHeightBlendW(0)).toBe(0);
    expect(computePisteHeightBlendW(-0.2)).toBe(0);
    expect(computePisteHeightBlendW(1)).toBe(1);
    expect(computePisteHeightBlendW(1 - 1e-10)).toBe(1);
    expect(computePisteHeightBlendW(0.5)).toBeLessThan(0.5);

    let prev = 0;
    for (let i = 1; i <= 20; i++) {
      const val = computePisteHeightBlendW(i / 20);
      expect(val).toBeGreaterThan(prev);
      prev = val;
    }
  });

  it('bounds corridor smooth-max denominator strictly above max(1, totalD)', () => {
    for (const d of [0, 0.25, 1, 2.5, 10]) {
      const denom = computeCorridorSmoothDenom(d);
      expect(denom).toBeGreaterThan(Math.max(1, d));
    }
  });

  it('evaluates side/rim modulation across archetypes and zeroes outer rim inside OUTER_RIM_START_M', () => {
    const specs: SideLandscapeSpec[] = [
      { archetype: 'canyonWalls', reliefScale: 1, transitionWidth: 12, noiseFrequency: 0.02 },
      { archetype: 'alpineBowl', reliefScale: 1, transitionWidth: 12, noiseFrequency: 0.02 },
      { archetype: 'rollingHills', reliefScale: 1, transitionWidth: 12, noiseFrequency: 0.02 },
      {
        archetype: 'chasm',
        reliefScale: 1,
        transitionWidth: 12,
        noiseFrequency: 0.02,
        chasmWipeoutDepth: 16,
      },
    ];

    for (const spec of specs) {
      const mod = evaluateSideModulation(spec, 34, -71);
      if (spec.archetype === 'chasm') {
        expect(mod).toBeLessThan(0);
      } else if (spec.archetype === 'rollingHills') {
        // rollingHills is zero-mean fbm2D * 0.8 (signed in [-0.8, 0.8])
        expect(Math.abs(mod)).toBeLessThanOrEqual(0.8);
      } else {
        expect(mod).toBeGreaterThan(0);
      }
      const rim = evaluateRimModulation(spec, 34, -71);
      expect(rim).toBeGreaterThanOrEqual(0.77);
      expect(rim).toBeLessThanOrEqual(1.01);
    }

    expect(evaluateOuterValleyRim(0, 12, 34)).toBe(0);
    expect(evaluateOuterValleyRim(OUTER_RIM_START_M, 12, 34)).toBe(0);
    expect(evaluateOuterValleyRim(OUTER_RIM_START_M + 45, 12, 34)).toBeGreaterThan(0);
  });

  it('accumulates opposing positive/negative corridor relief and tracks chasm wipeout depth', () => {
    const acc = createCorridorReliefAccum();
    const out = createCorridorReliefOut();
    resetCorridorReliefAccum(acc);

    const wallSpec: SideLandscapeSpec = {
      archetype: 'canyonWalls',
      reliefScale: 1,
      transitionWidth: 12,
      noiseFrequency: 0.02,
    };
    const chasmSpec: SideLandscapeSpec = {
      archetype: 'chasm',
      reliefScale: 1,
      transitionWidth: 12,
      noiseFrequency: 0.02,
      chasmWipeoutDepth: 18,
    };

    const wallSide = makeCorridorSide([0], [0], [30], [1], [20]);
    const chasmSide = makeCorridorSide([0], [0], [30], [1], [18]);
    accumulateCorridorSideScalar(0, 0, 0, 0, wallSide, undefined, wallSpec, acc);
    accumulateCorridorSideScalar(0, 0, 0, 0, chasmSide, undefined, chasmSpec, acc);
    finalizeCorridorRelief(acc, 0, 1, 0, 0, out);

    expect(acc.posD).toBeGreaterThan(0);
    expect(acc.negD).toBeGreaterThan(0);
    expect(acc.chasmD).toBeGreaterThan(0);
    expect(out.maxChasmWipeoutDepth).toBe(18);
    expect(Number.isFinite(out.offPisteRelief)).toBe(true);
    expect(out.chasmRelief).toBeLessThan(0);
  });
});

describe('TerrainClearanceCache', () => {
  it('matches full rebuild after incremental spine additions and removals', () => {
    const win = new TrailWindow(909, 'icy-black');
    const spines = win.elevationSpines;
    expect(spines.length).toBeGreaterThanOrEqual(2);

    const full = new TerrainClearanceCache();
    full.rebuild(spines, 1, true);

    const inc = new TerrainClearanceCache();
    inc.rebuild(spines.slice(0, 1), 1, true);
    inc.rebuild(spines, 2, false);

    for (const sp of spines) {
      const f = full.get(sp.id);
      const i = inc.get(sp.id);
      expect(i).toBeDefined();
      expect(f).toBeDefined();
      for (let k = 0; k < f!.left.length; k++) {
        expect(i!.left[k]!).toBeCloseTo(f!.left[k]!, 5);
      }
      for (let k = 0; k < f!.right.length; k++) {
        expect(i!.right[k]!).toBeCloseTo(f!.right[k]!, 5);
      }
    }

    // Remove the last spine incrementally and compare against fresh full rebuild
    const reduced = spines.slice(0, spines.length - 1);
    const fullReduced = new TerrainClearanceCache();
    fullReduced.rebuild(reduced, 3, true);
    inc.rebuild(reduced, 3, false);

    for (const sp of reduced) {
      const f = fullReduced.get(sp.id);
      const i = inc.get(sp.id);
      for (let k = 0; k < f!.left.length; k++) {
        expect(i!.left[k]!).toBeCloseTo(f!.left[k]!, 5);
      }
      for (let k = 0; k < f!.right.length; k++) {
        expect(i!.right[k]!).toBeCloseTo(f!.right[k]!, 5);
      }
    }
  });
});

describe('MountainField cross-path parity after decomposition', () => {
  it('agrees across evaluate, evaluateColumn, 2D sampleColumnGrid, and 1D strip fast path (including rebase)', () => {
    const win = new TrailWindow(4242, 'sunny-blue');
    const field = new MountainField(win);

    const colOut = createMountainColumnOut();
    const sampOut = createMountainSampleOut();
    const stripOut = createTerrainGridSampleOut(64, 1);
    const gridOut = createTerrainGridSampleOut(16, 4);

    // Check un-rebased and rebased frames
    for (const offset of [
      { ox: 0, oy: 0, oz: 0 },
      { ox: 256, oy: -40, oz: -128 },
    ]) {
      field.setOriginOffset(offset.ox, offset.oz, offset.oy);
      const originAbsX = Math.round(-64 + offset.ox);
      const originAbsZ = Math.round(-90 + offset.oz);
      const stepM = 2.0;

      field.sampleColumnGrid(originAbsX, originAbsZ, 64, 1, stepM, 0, stripOut, true);
      field.sampleColumnGrid(originAbsX, originAbsZ, 16, 4, stepM * 2, 0, gridOut, false);

      let maxStripErr = 0;
      for (let c = 0; c < 64; c++) {
        const wx = originAbsX + c * stepM - offset.ox;
        const wz = originAbsZ - offset.oz;
        field.evaluate(wx, wz, sampOut);
        field.evaluateColumn(wx, wz, colOut);
        expect(Math.abs(colOut.heightY - sampOut.heightY)).toBeLessThan(1e-6);
        const stripWorldH = stripOut.heights[c]! - offset.oy;
        const err = Math.abs(stripWorldH - sampOut.heightY);
        if (err > maxStripErr) maxStripErr = err;
      }
      // At stepM=2.0 (L2, 8m strided macro knots), off-piste linear knot error stays well under 0.15m
      expect(maxStripErr).toBeLessThan(0.15);

      for (let r = 0; r < 4; r++) {
        for (let c = 0; c < 16; c++) {
          const wx = originAbsX + c * stepM * 2 - offset.ox;
          const wz = originAbsZ + r * stepM * 2 - offset.oz;
          const h = field.evaluateHeight(wx, wz);
          const gridWorldH = gridOut.heights[r * 16 + c]! - offset.oy;
          expect(Math.abs(gridWorldH - h)).toBeLessThan(1e-5);
        }
      }
    }
  });
});
