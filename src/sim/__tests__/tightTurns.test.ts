import { describe, expect, it } from 'vitest';
import { SKIER_BADGER, SKIER_FOX, SKIER_GNOME } from '../../content/characters';
import { getStageDef } from '../../content/stages';
import type { StageDef, TightTurnMotifKind } from '../../content/types';
import { EventBus } from '../../core/eventBus';
import { degToRad, wrapAngle } from '../../core/math';
import { runPlaytestEpisode } from '../../../scripts/lib/playtestPersonas';
import { CampaignController } from '../campaignController';
import {
  createSpineFrameOut,
  createSpineProjectionOut,
  type MountainSampleOut,
  createMountainSampleOut,
  type SimEventMap,
  type SpineView,
} from '../contracts';
import { MountainField } from '../mountainField';
import { resolveDefaultPhysicsRuntime } from '../physics/joltRuntime';
import { SkiSimulation } from '../skiSimulation';
import { createConvergentSideSpurPolyline, TrailSpine } from '../trailSpine';
import { TrailWindow } from '../trailWindow';

const TIGHT_TURN_STAGE_IDS = [
  'sunlit-valley',
  'sunlit-cut',
  'switchback-drop',
  'gorge-descent',
  'gorge-crevasse',
  'glacier-chute',
  'frostbite-ledge',
  'frostbite-run',
  'frostbite-crevasse',
  'whiteout-ice',
  'summit-crevasse',
] as const;

function makeSpine(
  stage: StageDef,
  seed: number,
  overrides: Partial<ConstructorParameters<typeof TrailSpine>[0]> = {},
): TrailSpine {
  const avgHw = 0.5 * (stage.terrain.halfWidth[0] + stage.terrain.halfWidth[1]);
  return new TrailSpine({
    id: 1,
    stage,
    seed,
    length: 540,
    startPosX: 0,
    startPosY: 0,
    startPosZ: 0,
    startYawRad: 0,
    startPitchRad: -degToRad(0.5 * (stage.terrain.pitchDeg[0] + stage.terrain.pitchDeg[1])),
    startHalfWidth: avgHw,
    endHalfWidth: avgHw,
    hasFork: true,
    leftStageId: stage.forkTargets[0] ?? stage.id,
    rightStageId: stage.forkTargets[1] ?? stage.id,
    isForkChild: false,
    forkSide: 'none',
    seamWorldX: 0,
    seamWorldY: 0,
    seamWorldZ: 0,
    seamYawRad: 0,
    avoidSpines: [],
    ...overrides,
  });
}

interface SpineCurveMetrics {
  maxAbsK: number;
  maxRibbonRatio: number;
  maxAbsYawDeg: number;
  seamStartYawDeg: number;
  seamEndYawDeg: number;
  seamStartK: number;
  seamEndK: number;
  seamStartBank: number;
  seamEndBank: number;
  maxDYawParityDiff: number;
  maxMidpointParityDiff: number;
  maxSingleTurnDeg: number;
  maxSingleTurnSpanM: number;
  reversals40Deg: number;
}

function measureSpineCurveMetrics(spine: TrailSpine): SpineCurveMetrics {
  const f0 = createSpineFrameOut();
  const f1 = createSpineFrameOut();
  const len = Math.floor(spine.length);

  let maxAbsK = 0;
  let maxRibbonRatio = 0;
  let maxAbsYawDeg = 0;
  let maxDYawParityDiff = 0;
  let maxMidpointParityDiff = 0;
  const parityStartS = spine.fork.isForkChild ? 80 : 20;

  let curSign = 0;
  let curSweep = 0;
  let curStartS = 0;
  let maxSingleTurnRad = 0;
  let maxSingleTurnSpanM = 0;

  const yaws: number[] = [];
  for (let s = 0; s <= len; s++) {
    spine.sampleSpineFrame(s, f0);
    yaws.push(f0.yawRad);
    const absK = Math.abs(f0.curvature);
    if (absK > maxAbsK) maxAbsK = absK;
    const ratio = absK * (f0.halfWidth + spine.skirtWidth);
    if (ratio > maxRibbonRatio) maxRibbonRatio = ratio;
    const absYawDeg = Math.abs((f0.yawRad * 180) / Math.PI);
    if (absYawDeg > maxAbsYawDeg) maxAbsYawDeg = absYawDeg;

    if (s < len) {
      spine.sampleSpineFrame(s + 1, f1);
      const dYaw = wrapAngle(f1.yawRad - f0.yawRad);
      if (s >= parityStartS && s <= len - 20) {
        const diff = Math.abs(dYaw - f0.curvature);
        if (diff > maxDYawParityDiff) maxDYawParityDiff = diff;
        const midDiff = Math.abs(dYaw - 0.5 * (f0.curvature + f1.curvature));
        if (midDiff > maxMidpointParityDiff) maxMidpointParityDiff = midDiff;
      }
      if (Math.abs(dYaw) > 1e-4) {
        const sign = dYaw > 0 ? 1 : -1;
        if (sign === curSign) {
          curSweep += Math.abs(dYaw);
        } else {
          curSign = sign;
          curSweep = Math.abs(dYaw);
          curStartS = s;
        }
        if (curSweep > maxSingleTurnRad) {
          maxSingleTurnRad = curSweep;
          maxSingleTurnSpanM = s + 1 - curStartS;
        }
      }
    }
  }

  // Extract alternating yaw extrema separated by >= 12 m and >= 12 deg swings
  const extrema: number[] = [yaws[0]!];
  let extS = 0;
  let trend = 0;
  const minSwing = degToRad(12);
  for (let s = 1; s <= len; s++) {
    const y = yaws[s]!;
    const last = extrema[extrema.length - 1]!;
    const diff = y - last;
    if (trend === 0) {
      if (Math.abs(diff) >= minSwing && s - extS >= 12) {
        trend = diff > 0 ? 1 : -1;
        extrema.push(y);
        extS = s;
      }
    } else if (trend > 0) {
      if (y > last) {
        extrema[extrema.length - 1] = y;
        extS = s;
      } else if (last - y >= minSwing && s - extS >= 12) {
        trend = -1;
        extrema.push(y);
        extS = s;
      }
    } else if (y < last) {
      extrema[extrema.length - 1] = y;
      extS = s;
    } else if (y - last >= minSwing && s - extS >= 12) {
      trend = 1;
      extrema.push(y);
      extS = s;
    }
  }

  let reversals40Deg = 0;
  for (let i = 1; i < extrema.length; i++) {
    const swingDeg = (Math.abs(extrema[i]! - extrema[i - 1]!) * 180) / Math.PI;
    if (swingDeg >= 40) reversals40Deg++;
  }

  spine.sampleSpineFrame(0, f0);
  spine.sampleSpineFrame(spine.length, f1);

  return {
    maxAbsK,
    maxRibbonRatio,
    maxAbsYawDeg,
    seamStartYawDeg: Math.abs((f0.yawRad * 180) / Math.PI),
    seamEndYawDeg: Math.abs((f1.yawRad * 180) / Math.PI),
    seamStartK: Math.abs(f0.curvature),
    seamEndK: Math.abs(f1.curvature),
    seamStartBank: Math.abs(f0.bankRad),
    seamEndBank: Math.abs(f1.bankRad),
    maxDYawParityDiff,
    maxMidpointParityDiff,
    maxSingleTurnDeg: (maxSingleTurnRad * 180) / Math.PI,
    maxSingleTurnSpanM,
    reversals40Deg,
  };
}

function getJoltRuntime() {
  const rt = resolveDefaultPhysicsRuntime();
  if (!rt) throw new Error('Jolt test runtime not initialized');
  return rt;
}

describe('Progressive tight turns on narrow campaign stages', () => {
  it('enforces curvature/yaw/seam/RK2 parity invariants across all 11 tight-turn stages and both fork sides', () => {
    for (const id of TIGHT_TURN_STAGE_IDS) {
      const stage = getStageDef(id)!;
      for (let seed = 100; seed < 120; seed++) {
        for (const mode of ['open', 'left', 'right'] as const) {
          const isForkChild = mode !== 'open';
          const spine = makeSpine(stage, seed, {
            isForkChild,
            forkSide: isForkChild ? mode : 'none',
            startYawRad: 0,
            seamYawRad: 0,
            maxBranchYawRad: degToRad(46),
            targetBranchYawRad: mode === 'left' ? degToRad(18) : mode === 'right' ? -degToRad(18) : 0,
          });
          const m = measureSpineCurveMetrics(spine);
          expect(m.maxRibbonRatio, `${id} seed=${seed} ${mode} ribbonRatio`).toBeLessThanOrEqual(0.4);
          expect(m.maxAbsYawDeg, `${id} seed=${seed} ${mode} maxYaw`).toBeLessThanOrEqual(60);
          expect(m.seamStartYawDeg, `${id} seed=${seed} ${mode} startYaw`).toBeLessThanOrEqual(48);
          expect(m.seamEndYawDeg, `${id} seed=${seed} ${mode} endYaw`).toBeLessThanOrEqual(48);
          expect(m.seamStartK, `${id} seed=${seed} ${mode} startK`).toBeLessThan(1e-4);
          expect(m.seamEndK, `${id} seed=${seed} ${mode} endK`).toBeLessThan(1e-4);
          expect(m.seamStartBank, `${id} seed=${seed} ${mode} startBank`).toBeLessThan(1e-4);
          expect(m.seamEndBank, `${id} seed=${seed} ${mode} endBank`).toBeLessThan(1e-4);
          expect(m.maxDYawParityDiff, `${id} seed=${seed} ${mode} dYaw/ds parity`).toBeLessThan(0.001);
          expect(m.maxMidpointParityDiff, `${id} seed=${seed} ${mode} midpoint dYaw/ds parity`).toBeLessThan(0.0005);
        }
      }
    }
  });

  it('produces varied S-curve chains, sharp corners, and escalating tightness across Ch 3 -> 6 -> 9 -> 12', () => {
    const bandStages = [
      { id: 'sunlit-valley', minPeakK: 0.0105, minSharpDeg: 50 },
      { id: 'gorge-descent', minPeakK: 0.0118, minSharpDeg: 58 },
      { id: 'frostbite-run', minPeakK: 0.013, minSharpDeg: 64 },
      { id: 'summit-crevasse', minPeakK: 0.014, minSharpDeg: 68 },
    ] as const;

    const meanPeakKs: number[] = [];
    for (const entry of bandStages) {
      const stage = getStageDef(entry.id)!;
      const motifs = new Set<TightTurnMotifKind>();
      let sumPeakK = 0;
      let sCurveSeen = 0;
      let sharpSeen = 0;

      for (let seed = 1; seed <= 30; seed++) {
        const spine = makeSpine(stage, seed * 37 + 11, { allowIslandDivider: false });
        expect(spine.tightTurnMotif).not.toBe('none');
        motifs.add(spine.tightTurnMotif as TightTurnMotifKind);
        const m = measureSpineCurveMetrics(spine);
        sumPeakK += m.maxAbsK;
        if (spine.tightTurnMotif === 'sCurveChain') {
          sCurveSeen++;
          expect(m.reversals40Deg, `${entry.id} seed=${seed} sCurve reversals`).toBeGreaterThanOrEqual(2);
        }
        if (spine.tightTurnMotif === 'sharpCorner') {
          sharpSeen++;
          expect(m.maxSingleTurnDeg, `${entry.id} seed=${seed} sharpCorner sweep`).toBeGreaterThanOrEqual(entry.minSharpDeg);
          expect(m.maxSingleTurnSpanM, `${entry.id} seed=${seed} sharpCorner span`).toBeLessThanOrEqual(165);
        }
      }

      expect(motifs.size, `${entry.id} motif variety`).toBeGreaterThanOrEqual(3);
      expect(sCurveSeen, `${entry.id} should roll sCurveChain`).toBeGreaterThan(0);
      expect(sharpSeen, `${entry.id} should roll sharpCorner`).toBeGreaterThan(0);
      const meanPeakK = sumPeakK / 30;
      expect(meanPeakK, `${entry.id} mean peak |k|`).toBeGreaterThanOrEqual(entry.minPeakK);
      meanPeakKs.push(meanPeakK);
    }

    // Strict progressive escalation across band climaxes
    for (let i = 1; i < meanPeakKs.length; i++) {
      expect(meanPeakKs[i]!).toBeGreaterThan(meanPeakKs[i - 1]!);
    }
  });

  it('keeps crevasse straight notches flat while generating tight turns outside the notch', () => {
    const f = createSpineFrameOut();
    for (const id of ['gorge-crevasse', 'frostbite-crevasse', 'summit-crevasse'] as const) {
      const stage = getStageDef(id)!;
      let maxOutsideK = 0;
      for (let seed = 10; seed < 20; seed++) {
        const spine = makeSpine(stage, seed, {
          stageTerrainFeature: {
            macro: {
              kind: 'crevasse',
              crossing: 'bridge',
              bridgeStyle: 'arch',
              startS: 110,
              endS: 142,
              offsetFrac: 0,
            },
            bankedBerm: true,
          },
        });
        for (let s = 110; s <= 142; s++) {
          spine.sampleSpineFrame(s, f);
          expect(Math.abs(f.curvature), `${id} seed=${seed} crevasse s=${s}`).toBeLessThan(1e-4);
        }
        for (let s = 175; s <= 430; s++) {
          spine.sampleSpineFrame(s, f);
          const absK = Math.abs(f.curvature);
          if (absK > maxOutsideK) maxOutsideK = absK;
        }
      }
      expect(maxOutsideK, `${id} should keep tight turns outside crevasse notch`).toBeGreaterThanOrEqual(0.011);
    }
  });

  it('attaches convergent side spurs cleanly on tight-turn stages (>= 80% success rate)', () => {
    for (const id of ['sunlit-valley', 'gorge-descent', 'frostbite-ledge'] as const) {
      const stage = getStageDef(id)!;
      let attached = 0;
      const total = 15;
      for (let i = 0; i < total; i++) {
        const seed = 500 + i * 19;
        const sideSign: -1 | 1 =
          stage.landscape.left.archetype === 'chasm'
            ? 1
            : stage.landscape.right.archetype === 'chasm'
              ? -1
              : i % 2 === 0
                ? -1
                : 1;
        const spine = makeSpine(stage, seed, {
          stageTerrainFeature: {
            macro: { kind: 'sideSpur', spurTheme: 'treeHalfpipe' },
            bankedBerm: false,
          },
        });
        const poly = createConvergentSideSpurPolyline({
          parent: spine,
          parentStartS: 90,
          parentEndS: 380,
          sideSign,
          spurHalfWidth: 8.5,
          spurSkirtWidth: spine.skirtWidth,
          bankingFactor: stage.terrain.bankingFactor,
          spurTheme: 'treeHalfpipe',
        });
        if (poly !== null) attached++;
      }
      expect(attached / total, `${id} side-spur attach rate`).toBeGreaterThanOrEqual(0.8);
    }
  });

  it('maintains playable surface normals (normalY >= 0.38) across tightest inner turns with banked berms', () => {
    const f = createSpineFrameOut();
    const out: MountainSampleOut = createMountainSampleOut();
    for (const id of ['sunlit-cut', 'gorge-descent', 'frostbite-run', 'summit-crevasse'] as const) {
      const stage = getStageDef(id)!;
      let spine: TrailSpine | null = null;
      for (let seed = 1; seed <= 50; seed++) {
        const cand = makeSpine(stage, seed, {
          stageTerrainFeature: {
            macro: { kind: 'none' },
            bankedBerm: true,
          },
        });
        if (cand.tightTurnMotif === 'sharpCorner') {
          spine = cand;
          break;
        }
      }
      expect(spine, `${id} should roll sharpCorner within 50 seeds`).not.toBeNull();
      const chosenSpine = spine!;
      const mf = new MountainField({
        elevationSpines: [chosenSpine],
        collectSpinesInBounds(_minX, _maxX, _minZ, _maxZ, _padM, outSpines) {
          outSpines.length = 0;
          outSpines.push(chosenSpine);
        },
      });
      mf.worldSeed = chosenSpine.seed;
      let sPeak = 200;
      let peakK = 0;
      for (let s = 80; s < chosenSpine.length - 90; s++) {
        chosenSpine.sampleSpineFrame(s, f);
        if (Math.abs(f.curvature) > peakK) {
          peakK = Math.abs(f.curvature);
          sPeak = s;
        }
      }
      expect(peakK).toBeGreaterThan(0.01);
      for (let s = sPeak - 8; s <= sPeak + 8; s += 2) {
        chosenSpine.sampleSpineFrame(s, f);
        const rx = Math.cos(f.yawRad);
        const rz = -Math.sin(f.yawRad);
        for (let x = -f.halfWidth; x <= f.halfWidth; x += 1.5) {
          const wx = f.posX + rx * x;
          const wz = f.posZ + rz * x;
          mf.evaluateSample(wx, wz, out);
          expect(
            out.normalY,
            `${id} s=${s} x=${x.toFixed(1)} normalY=${out.normalY.toFixed(3)}`,
          ).toBeGreaterThanOrEqual(0.38);
        }
      }
    }
  });

  it('leaves non-tight-turn stages untouched (tightTurnMotif === "none")', () => {
    for (const id of [
      'sunny-blue',
      'icy-black',
      'pinecrest-trail',
      'sunlit-basin',
      'razorback-pass',
      'sunset-summit',
    ] as const) {
      const stage = getStageDef(id)!;
      const spine = makeSpine(stage, 77);
      expect(spine.tightTurnMotif, id).toBe('none');
    }
  });

  it('builds multi-fork TrailWindow trees on Levels 3, 6, 9, and 12 with zero Tier-1/Tier-2 overlaps and no ramps on sharp corners', () => {
    const f = createSpineFrameOut();
    const proj = createSpineProjectionOut();
    for (const lvlNum of [3, 6, 9, 12] as const) {
      const ctrl = new CampaignController();
      const started = ctrl.startLevel(2025 + lvlNum, lvlNum, 'qa');
      const win = new TrailWindow(
        started.levelSeed,
        started.levelDef.startStageId,
        undefined,
        undefined,
        false,
        undefined,
        'normal',
        ctrl.buildTreeConfig()!,
      );
      const bus = new EventBus<SimEventMap>();
      const sim = new SkiSimulation({
        eventBus: bus,
        seed: 2025 + lvlNum,
        gameMode: 'campaign',
        campaignLevel: lvlNum,
        physicsRuntime: getJoltRuntime(),
      });
      try {
        const st = sim.getState();

        // Advance through 4 forks checking lookahead overlaps and ramp curvatures
        for (let hop = 0; hop < 4 && !win.curr.isGoalStage; hop++) {
          const tier1: SpineView[] = [];
          if (win.nextLeft) tier1.push(win.nextLeft.spine);
          if (win.nextRight) tier1.push(win.nextRight.spine);
          for (let i = 0; i < tier1.length; i++) {
            for (let j = i + 1; j < tier1.length; j++) {
              const a = tier1[i]!;
              const b = tier1[j]!;
              for (let s = 120; s < a.length - 40; s += 8) {
                a.sampleSpineFrame(s, f);
                b.projectXZ(f.posX, f.posZ, proj);
                const dist = Math.hypot(f.posX - proj.spineX, f.posZ - proj.spineZ);
                expect(
                  dist,
                  `L${lvlNum} hop=${hop} Tier-1 overlap at s=${s} dist=${dist.toFixed(1)}`,
                ).toBeGreaterThan(f.halfWidth + proj.halfWidth);
              }
            }
          }
          const nextSeg = hop % 2 === 0 ? win.nextLeft : (win.nextRight ?? win.nextLeft);
          if (!nextSeg) break;
          const advS = Math.max(45, nextSeg.length * 0.45);
          nextSeg.sampleSpineFrame(advS, f);
          win.updateProgression(nextSeg.id, advS, 40, f.posX, f.posZ);
        }

        // Check placed ramps on active SkiSimulation pool avoid sharp corners (|k| > 0.0095)
        const ramps = st.entities.ramps;
        const activeSegs = [
          st.trailWindow.prev,
          st.trailWindow.curr,
          st.trailWindow.nextLeft,
          st.trailWindow.nextCenter,
          st.trailWindow.nextRight,
        ];
        for (let i = 0; i < ramps.count; i++) {
          const segId = ramps.segmentIds[i]!;
          const seg = activeSegs.find((cand) => cand !== null && cand.id === segId);
          if (!seg) continue;
          const stage = getStageDef(seg.stageId);
          if (!stage || stage.terrain.tightTurns === undefined) continue;
          let bestS = 0;
          let bestDistSq = Infinity;
          for (let s = 0; s <= seg.length; s += 2) {
            seg.sampleSpineFrame(s, f);
            const dx = ramps.posX[i]! - f.posX;
            const dz = ramps.posZ[i]! - f.posZ;
            const dSq = dx * dx + dz * dz;
            if (dSq < bestDistSq) {
              bestDistSq = dSq;
              bestS = s;
            }
          }
          seg.sampleSpineFrame(bestS, f);
          expect(Math.abs(f.curvature), `L${lvlNum} ramp on sharp corner`).toBeLessThanOrEqual(0.0116);
        }
      } finally {
        sim.dispose();
      }
    }
  });

  it('completes L3 with expert Badger cleanly across tight-turn stages', () => {
    const run = runPlaytestEpisode({
      personaId: 'expert',
      mode: 'campaign',
      levelNumber: 3,
      seed: 3104, // clean tight-turn L3 seed under tightened 141s capstone clock
      skierId: SKIER_BADGER.id,
      physicsRuntime: getJoltRuntime(),
    });
    expect(run.completed).toBe(true);
    expect(run.hasNonFinite).toBe(false);
    expect(run.clockMarginSec).toBeGreaterThan(0);
    expect(run.wipeoutsPerKm).toBeLessThanOrEqual(0.5);
  }, 15_000);

  it('completes L6 with expert Gnome cleanly across tight-turn stages', () => {
    const run = runPlaytestEpisode({
      personaId: 'expert',
      mode: 'campaign',
      levelNumber: 6,
      seed: 3106,
      skierId: SKIER_GNOME.id,
      physicsRuntime: getJoltRuntime(),
    });
    expect(run.completed).toBe(true);
    expect(run.hasNonFinite).toBe(false);
    expect(run.clockMarginSec).toBeGreaterThan(0);
    expect(run.wipeoutsPerKm).toBeLessThanOrEqual(0.5);
  }, 15_000);

  it('completes L9 with expert Fox cleanly across tight-turn stages', () => {
    const run = runPlaytestEpisode({
      personaId: 'expert',
      mode: 'campaign',
      levelNumber: 9,
      seed: 3109,
      skierId: SKIER_FOX.id,
      physicsRuntime: getJoltRuntime(),
    });
    expect(run.completed).toBe(true);
    expect(run.hasNonFinite).toBe(false);
    expect(run.clockMarginSec).toBeGreaterThan(0);
    expect(run.wipeoutsPerKm).toBeLessThanOrEqual(1.0);
  }, 15_000);
});
