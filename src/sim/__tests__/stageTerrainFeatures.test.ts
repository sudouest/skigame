import { describe, expect, it } from 'vitest';
import { getCampaignLevelDef } from '../../content/campaignLevels';
import { SNOW_BRIDGE_DEF_ID } from '../../content/hazards';
import {
  getAllStages,
  getStageDef,
  GOAL_STAGE_ID,
  isValidStageTerrainFeaturesSpec,
  STAGE_ORDER,
} from '../../content/stages';
import type { SideSpurTheme, StageDef, TerrainExperimentSpec } from '../../content/types';
import { FIXED_DT } from '../../core/fixedLoop';
import { angleDelta, clamp, degToRad } from '../../core/math';
import {
  createMutablePlayerIntent,
  createSpineFrameOut,
  GLACIAL_ICE_ARCH_DEF_ID,
  TIMBER_SNOW_SHED_DEF_ID,
} from '../contracts';
import { SkiSimulation } from '../skiSimulation';
import type { TrailSegment } from '../trailSegment';
import { TrailWindow } from '../trailWindow';

const MAX_CURVATURE_RATIO = 0.395;
const MAX_YAW_RAD = degToRad(60);

function assertSegmentAndSpurGeometry(seg: TrailSegment): void {
  const frame = createSpineFrameOut();
  for (let s = 0; s <= seg.length; s += 2) {
    seg.sampleSpineFrame(s, frame);
    expect(Math.abs(frame.curvature) * (frame.halfWidth + frame.skirtWidth)).toBeLessThanOrEqual(
      MAX_CURVATURE_RATIO + 1e-5,
    );
    expect(Math.abs(frame.yawRad)).toBeLessThanOrEqual(MAX_YAW_RAD + 1e-4);
  }

  if (seg.isGoalStage || seg.isLevelEntry) {
    expect(seg.spine.pisteFeatureKind).toBe('none');
    expect(seg.sideSpurs.length).toBe(0);
    return;
  }

  // Mutual exclusion & conflict guards
  const kind = seg.spine.pisteFeatureKind;
  if (kind === 'snowBridge' || kind === 'halfpipe' || kind === 'splitShelf' || kind === 'snowShed' || kind === 'iceArch') {
    expect(seg.divider).toBeNull();
    expect(seg.length).toBeGreaterThanOrEqual(220);
  }
  if (seg.sideSpurs.length > 0) {
    expect(kind).toBe('none');
    expect(seg.divider).toBeNull();
    expect(seg.length).toBeGreaterThanOrEqual(200);
    for (const spur of seg.sideSpurs) {
      expect(spur.parentStartS).toBeGreaterThanOrEqual(35);
      expect(spur.parentEndS).toBeLessThanOrEqual(
        seg.fork.hasFork ? seg.length - 54 : seg.length - 40,
      );
      // Never carve a SideSpur into a chasm side
      if (spur.spine.sideSpurSideSign < 0) {
        expect(seg.landscape.left.archetype).not.toBe('chasm');
      } else {
        expect(seg.landscape.right.archetype).not.toBe('chasm');
      }
      for (let s = 0; s <= spur.length; s += 2) {
        spur.sampleSpineFrame(s, frame);
        expect(Math.abs(frame.curvature) * (frame.halfWidth + frame.skirtWidth)).toBeLessThanOrEqual(
          MAX_CURVATURE_RATIO + 1e-5,
        );
        expect(Math.abs(frame.yawRad)).toBeLessThanOrEqual(MAX_YAW_RAD + 1e-4);
      }
    }
  }
}

describe('Wave 4: Per-stage terrain feature weights & live enablement', () => {
  it('validates finite non-negative terrainFeatures bounds across every stage and forbids them on Goal Stage', () => {
    for (const stage of getAllStages()) {
      expect(isValidStageTerrainFeaturesSpec(stage.terrainFeatures)).toBe(true);
      expect(stage.terrainFeatures).toBeDefined();
      const chance = stage.terrainFeatures!.sideSpurChance ?? 0;
      expect(Number.isFinite(chance)).toBe(true);
      expect(chance).toBeGreaterThanOrEqual(0);
      expect(chance).toBeLessThanOrEqual(1);
    }
    expect(getStageDef(GOAL_STAGE_ID)?.terrainFeatures).toBeUndefined();
  });

  it('spawns halfpipe, bankedBerm, splitShelf, snowBridge, timber_snow_shed, glacial_ice_arch, and all 3 SideSpur themes naturally across Endless & Campaign rollouts without conflicts', () => {
    const seenFeatureKinds = new Set<string>();
    const seenDeckDefIds = new Set<string>();
    const seenOverhangDefIds = new Set<string>();
    const seenSpurThemes = new Set<SideSpurTheme>();
    let checkedMainSegments = 0;
    let checkedLevelEntries = 0;
    let checkedGoalStages = 0;

    // 1. Seeded Endless rollout (NO terrainExperiment override!) across all stages via tour + normal modes
    for (const startStageId of STAGE_ORDER) {
      const sim = new SkiSimulation({
        seed: 2026 + STAGE_ORDER.indexOf(startStageId) * 31,
        startStageId,
        gameMode: 'endless',
        forkMode: 'normal',
        progressiveDifficulty: false,
      });
      const tw = (sim as unknown as { trailWindow: TrailWindow }).trailWindow;
      const checkedIds = new Set<number>();
      const frame = createSpineFrameOut();

      const inspectActiveWindow = (): void => {
        const st = sim.getState();
        const decks = st.entities.decks;
        const overhangs = st.entities.overhangs;
        const segs = [tw.prev, tw.curr, tw.nextLeft, tw.nextCenter, tw.nextRight];
        for (const seg of segs) {
          if (!seg || checkedIds.has(seg.id)) continue;
          checkedIds.add(seg.id);
          checkedMainSegments++;
          assertSegmentAndSpurGeometry(seg);
          seenFeatureKinds.add(seg.spine.pisteFeatureKind);

          // Verify matching entity pool backing for snowBridge decks & overhangs
          let segDecks = 0;
          for (let i = 0; i < decks.count; i++) {
            if (decks.segmentIds[i] === seg.id) {
              segDecks++;
              seenDeckDefIds.add(decks.defIds[i]!);
            }
          }
          let segOverhangs = 0;
          for (let i = 0; i < overhangs.count; i++) {
            if (overhangs.segmentIds[i] === seg.id) {
              segOverhangs++;
              seenOverhangDefIds.add(overhangs.defIds[i]!);
            }
          }
          if (seg.spine.pisteFeatureKind === 'snowBridge') {
            expect(segDecks).toBe(1);
            expect(segOverhangs).toBe(0);
          } else if (
            seg.spine.pisteFeatureKind === 'snowShed' ||
            seg.spine.pisteFeatureKind === 'iceArch'
          ) {
            expect(segOverhangs).toBe(1);
            expect(segDecks).toBe(0);
          } else {
            expect(segDecks).toBe(0);
            expect(segOverhangs).toBe(0);
          }

          for (const spur of seg.sideSpurs) {
            if (spur.spurTheme) {
              seenSpurThemes.add(spur.spurTheme);
            }
            if (spur.spurTheme === 'shedShortcut') {
              let spurOh = 0;
              for (let i = 0; i < overhangs.count; i++) {
                if (overhangs.segmentIds[i] === spur.id) {
                  spurOh++;
                  seenOverhangDefIds.add(overhangs.defIds[i]!);
                }
              }
              expect(spurOh).toBe(1);
            }
          }
        }
      };

      inspectActiveWindow();
      for (let hop = 0; hop < 18; hop++) {
        const next = hop % 2 === 0 ? tw.nextLeft : (tw.nextRight ?? tw.nextLeft);
        if (!next) break;
        const advS = Math.min(next.length - 10, 60);
        next.sampleSpineFrame(advS, frame);
        const res = tw.updateProgression(next.id, advS, 40, frame.posX, frame.posZ);
        if (res.prunedIds.length > 0) {
          (sim as unknown as { pruneAndSyncPools: (ids: readonly number[]) => void }).pruneAndSyncPools(
            res.prunedIds,
          );
        }
        inspectActiveWindow();
      }
      sim.dispose();
    }

    // 2. Campaign rollout (Levels 1, 5, 8, 12): verify isLevelEntry & isGoalStage NEVER get features/spurs,
    // while playable campaign segments DO spawn live features!
    let campaignPlayableFeatures = 0;
    for (const levelNumber of [1, 5, 8, 12]) {
      const lvl = getCampaignLevelDef(levelNumber)!;
      const sim = new SkiSimulation({
        seed: 700 + levelNumber * 17,
        gameMode: 'campaign',
        campaignLevel: levelNumber,
      });
      const tw = (sim as unknown as { trailWindow: TrailWindow }).trailWindow;
      const frame = createSpineFrameOut();
      expect(tw.curr.isLevelEntry).toBe(true);
      checkedLevelEntries++;
      assertSegmentAndSpurGeometry(tw.curr);

      for (let hop = 0; hop < lvl.treeDepth + 2 && !tw.curr.isGoalStage; hop++) {
        const next = tw.nextCenter ?? tw.nextLeft;
        if (!next) break;
        const advS = Math.min(next.length - 10, 55);
        next.sampleSpineFrame(advS, frame);
        const res = tw.updateProgression(next.id, advS, 40, frame.posX, frame.posZ);
        if (res.prunedIds.length > 0) {
          (sim as unknown as { pruneAndSyncPools: (ids: readonly number[]) => void }).pruneAndSyncPools(
            res.prunedIds,
          );
        }
        assertSegmentAndSpurGeometry(tw.curr);
        if (tw.curr.isGoalStage) {
          checkedGoalStages++;
        } else if (
          !tw.curr.isLevelEntry &&
          (tw.curr.spine.pisteFeatureKind !== 'none' || tw.curr.sideSpurs.length > 0)
        ) {
          campaignPlayableFeatures++;
        }
      }
      sim.dispose();
    }

    expect(checkedMainSegments).toBeGreaterThan(100);
    expect(checkedLevelEntries).toBe(4);
    expect(checkedGoalStages).toBe(4);
    expect(campaignPlayableFeatures).toBeGreaterThan(0);

    // Every single new feature & SideSpur theme spawned naturally with zero terrainExperiment override!
    expect(seenFeatureKinds.has('halfpipe')).toBe(true);
    expect(seenFeatureKinds.has('bankedBerm')).toBe(true);
    expect(seenFeatureKinds.has('splitShelf')).toBe(true);
    expect(seenFeatureKinds.has('snowBridge')).toBe(true);
    expect(seenFeatureKinds.has('snowShed')).toBe(true);
    expect(seenFeatureKinds.has('iceArch')).toBe(true);
    expect(seenDeckDefIds.has(SNOW_BRIDGE_DEF_ID)).toBe(true);
    expect(seenOverhangDefIds.has(TIMBER_SNOW_SHED_DEF_ID)).toBe(true);
    expect(seenOverhangDefIds.has(GLACIAL_ICE_ARCH_DEF_ID)).toBe(true);
    expect(seenSpurThemes.has('treeHalfpipe')).toBe(true);
    expect(seenSpurThemes.has('powderGully')).toBe(true);
    expect(seenSpurThemes.has('shedShortcut')).toBe(true);
  });

  it('traverses live-spawned terrain features cleanly along safeX with 0 feature/terrain wipeout traps', () => {
    const sim = new SkiSimulation({
      seed: 4242,
      startStageId: 'granite-gorge',
      gameMode: 'endless',
      forkMode: 'normal',
      progressiveDifficulty: false,
    });
    const intent = createMutablePlayerIntent();
    const traversedKinds = new Set<string>();
    const nonBearWipeouts: string[] = [];
    let forkCount = 0;

    sim.eventBus.on('FORK_ENTERED', () => {
      forkCount++;
    });
    sim.eventBus.on('PLAYER_WIPEOUT', (ev) => {
      if (ev.effect === 'wipeout' && ev.hazardId !== 'bear_patrol') {
        nonBearWipeouts.push(ev.hazardId);
      }
    });

    for (let tick = 0; tick < 18000; tick++) {
      const st = sim.getState();
      if (st.distanceM >= 4500) break;

      const activeSegId = st.surfaceSample.segmentId;
      const activeSeg =
        st.trailWindow.curr.id === activeSegId
          ? st.trailWindow.curr
          : st.trailWindow.nextLeft?.id === activeSegId
            ? st.trailWindow.nextLeft
            : st.trailWindow.nextRight?.id === activeSegId
              ? st.trailWindow.nextRight
              : st.trailWindow.curr;
      const tw = (sim as unknown as { trailWindow: TrailWindow }).trailWindow;
      const fullSeg = tw.getActiveSegmentById(activeSeg.id);
      if (fullSeg && fullSeg.spine.pisteFeatureKind !== 'none') {
        traversedKinds.add(fullSeg.spine.pisteFeatureKind);
      }

      const lookAheadS = clamp(st.surfaceSample.s + 14, 0, activeSeg.length);
      let targetX = activeSeg.sampleSafeX(lookAheadS);
      if (
        activeSeg.id === st.trailWindow.curr.id &&
        activeSeg.fork.hasFork &&
        st.surfaceSample.s > activeSeg.length - 45
      ) {
        targetX = forkCount % 2 === 1 ? 9.0 : -9.0;
      }
      const downhillYaw = Math.atan2(-st.surfaceSample.tangentX, -st.surfaceSample.tangentZ);
      const latErr = targetX - st.surfaceSample.x;
      const desiredYaw = downhillYaw - clamp(latErr * 0.11, -0.65, 0.65);
      const headingErr = angleDelta(st.currSkier.headingRad, desiredYaw);
      intent.steer = clamp(-headingErr * 2.6, -1, 1);
      const shouldTrimSpeed =
        Math.abs(headingErr) > 0.22 || Math.abs(latErr) > 2.2 || st.currSkier.speed > 24;
      intent.brake = shouldTrimSpeed;
      intent.brakeAmount = shouldTrimSpeed ? 0.55 : 0;

      sim.savePreviousPoses();
      sim.step(FIXED_DT, intent);
    }

    expect(sim.getState().distanceM).toBeGreaterThanOrEqual(4500);
    expect(traversedKinds.size).toBeGreaterThanOrEqual(3);
    expect(nonBearWipeouts).toEqual([]);
    sim.dispose();
  });

  it('gives explicit terrainExperiment deterministic precedence over stage terrainFeatures and isolates segment RNG stream', () => {
    const experiments: readonly TerrainExperimentSpec[] = [
      { kind: 'halfpipe' },
      { kind: 'bankedBerm', forceCurveK: 0.011 },
      { kind: 'splitShelf', highSign: 1 },
      { kind: 'snowBridge', offsetX: -4.2, withJumpOption: true },
      { kind: 'snowShed' },
      { kind: 'iceArch' },
      { kind: 'sideSpur', spurTheme: 'powderGully', sideSign: 1 },
    ];

    for (const exp of experiments) {
      const winA = new TrailWindow(1042, 'sunny-blue');
      const winB = new TrailWindow(1042, 'sunny-blue');
      winA.reset(1042, 'sunny-blue', { forkMode: 'lock', terrainExperiment: exp });
      winB.reset(1042, 'sunny-blue', { forkMode: 'lock', terrainExperiment: exp });

      expect(winA.curr.seed).toBe(winB.curr.seed);
      expect(winA.curr.spine.pisteFeatureKind).toBe(winB.curr.spine.pisteFeatureKind);

      if (exp.kind === 'sideSpur') {
        expect(winA.curr.spine.pisteFeatureKind).toBe('none');
        expect(winA.curr.sideSpurs).toHaveLength(1);
        expect(winA.curr.sideSpurs[0]!.spurTheme).toBe('powderGully');
      } else {
        expect(winA.curr.spine.pisteFeatureKind).toBe(exp.kind);
        // Non-sideSpur experiments must never allow stage weights to attach an unrequested SideSpur
        expect(winA.curr.sideSpurs).toHaveLength(0);
      }
    }

    // Isolated forked sub-RNG check: enabling vs disabling terrainFeatures on a stage MUST NOT
    // alter main segment seeds or segment lengths!
    const strippedStages = new Map<string, StageDef>();
    for (const st of getAllStages()) {
      strippedStages.set(st.id, { ...st, terrainFeatures: undefined });
    }
    const winWithFeatures = new TrailWindow(9001, 'sunny-blue');
    const winNoFeatures = new TrailWindow(9001, 'sunny-blue', undefined, (id) =>
      strippedStages.get(id),
    );
    expect(winWithFeatures.curr.id).toBe(winNoFeatures.curr.id);
    expect(winWithFeatures.curr.seed).toBe(winNoFeatures.curr.seed);
    expect(winWithFeatures.curr.length).toBe(winNoFeatures.curr.length);
    expect(winWithFeatures.nextLeft?.seed).toBe(winNoFeatures.nextLeft?.seed);
    expect(winWithFeatures.nextRight?.seed).toBe(winNoFeatures.nextRight?.seed);
  });
});
