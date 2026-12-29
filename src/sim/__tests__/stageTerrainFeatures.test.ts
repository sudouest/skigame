import { describe, expect, it } from 'vitest';
import { getCampaignLevelDef } from '../../content/campaignLevels';
import {
  SNOW_BRIDGE_ARCH_DEF_ID,
  SNOW_BRIDGE_SUSPENSION_DEF_ID,
} from '../../content/hazards';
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
  createSpineProjectionOut,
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
    expect(seg.spine.hasBankedBerms).toBe(false);
    expect(seg.divider).toBeNull();
    expect(seg.sideSpurs.length).toBe(0);
    return;
  }

  // Strict Tier-1 mutual exclusion: at most ONE of { divider, pisteFeatureKind, sideSpur } active
  const kind = seg.spine.pisteFeatureKind;
  const activeTier1Count =
    (seg.divider !== null ? 1 : 0) +
    (kind !== 'none' ? 1 : 0) +
    (seg.sideSpurs.length > 0 ? 1 : 0);
  expect(activeTier1Count).toBeLessThanOrEqual(1);

  if (kind === 'crevasse' || kind === 'halfpipe') {
    expect(seg.length).toBeGreaterThanOrEqual(220);
  }
  if (seg.sideSpurs.length > 0) {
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

describe('3-tier segment composition: unified Tier 1 macro features + additive bankedBerms', () => {
  it('validates finite non-negative terrainFeatures bounds across every stage and forbids them on Goal Stage', () => {
    for (const stage of getAllStages()) {
      expect(isValidStageTerrainFeaturesSpec(stage.terrainFeatures)).toBe(true);
      expect(stage.terrainFeatures).toBeDefined();
      expect(stage.terrainFeatures!.macroFeatureWeights).toBeDefined();
      const bermChance = stage.terrainFeatures!.bankedBermChance ?? 0;
      expect(Number.isFinite(bermChance)).toBe(true);
      expect(bermChance).toBeGreaterThan(0);
      expect(bermChance).toBeLessThanOrEqual(1);
    }
    expect(getStageDef(GOAL_STAGE_ID)?.terrainFeatures).toBeUndefined();
  });

  it('spawns unified Tier-1 macro features cleanly with orthogonal bankedBerms across Endless rollouts', () => {
    const seenMacroFeatures = new Set<string>();
    let seenBankedBerm = false;
    const seenBermPairedWithMacro = new Set<string>();
    const seenCrevasseCrossings = new Set<string>();
    const seenDeckDefIds = new Set<string>();
    const seenSpurThemes = new Set<SideSpurTheme>();
    let checkedMainSegments = 0;

    // 1. Seeded Endless rollout (NO terrainExperiment override!) across all stages via normal mode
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
      const proj = createSpineProjectionOut();

      const inspectActiveWindow = (): void => {
        const st = sim.getState();
        const decks = st.entities.decks;
        const ramps = st.entities.ramps;
        const presents = st.entities.presents;
        const segs = [tw.prev, tw.curr, tw.nextLeft, tw.nextCenter, tw.nextRight];
        for (const seg of segs) {
          if (!seg || checkedIds.has(seg.id)) continue;
          checkedIds.add(seg.id);
          checkedMainSegments++;
          assertSegmentAndSpurGeometry(seg);
          const macroKind =
            seg.divider !== null
              ? 'islandDivider'
              : seg.sideSpurs.length > 0
                ? 'sideSpur'
                : seg.spine.pisteFeatureKind;
          seenMacroFeatures.add(macroKind);
          if (seg.spine.hasBankedBerms) {
            seenBankedBerm = true;
            if (macroKind !== 'none') {
              seenBermPairedWithMacro.add(macroKind);
            }
          }

          // Verify matching exclusive entity pool backing for crevasse bridge vs jump variants
          let segDecks = 0;
          for (let i = 0; i < decks.count; i++) {
            if (decks.segmentIds[i] === seg.id) {
              segDecks++;
              seenDeckDefIds.add(decks.defIds[i]!);
            }
          }
          if (seg.spine.pisteFeatureKind === 'crevasse') {
            seenCrevasseCrossings.add(seg.spine.featureCrevasseCrossing);
            let crevasseRamps = 0;
            for (let i = 0; i < ramps.count; i++) {
              if (ramps.segmentIds[i] !== seg.id) continue;
              seg.spine.projectXZ(ramps.posX[i]!, ramps.posZ[i]!, proj);
              if (
                proj.s >= seg.spine.featureStartS - 18 &&
                proj.s <= seg.spine.featureEndS + 22
              ) {
                crevasseRamps++;
                if (seg.spine.featureCrevasseCrossing === 'jump') {
                  expect(ramps.defIds[i]).toBe('ski_ramp_steep');
                }
              }
            }
            if (seg.spine.featureCrevasseCrossing === 'bridge') {
              expect(segDecks).toBe(1);
              expect(crevasseRamps).toBe(0);
            } else {
              expect(segDecks).toBe(0);
              expect(crevasseRamps).toBe(1);
              let crevassePresents = 0;
              for (let i = 0; i < presents.count; i++) {
                if (presents.segmentIds[i] !== seg.id) continue;
                seg.spine.projectXZ(presents.posX[i]!, presents.posZ[i]!, proj);
                if (
                  proj.s >= seg.spine.featureStartS - 18 &&
                  proj.s <= seg.spine.featureEndS + 22
                ) {
                  crevassePresents++;
                }
              }
              expect(crevassePresents).toBe(0);
            }
          } else {
            expect(segDecks).toBe(0);
          }

          for (const spur of seg.sideSpurs) {
            if (spur.spurTheme) {
              seenSpurThemes.add(spur.spurTheme);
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

    expect(checkedMainSegments).toBeGreaterThan(100);

    // Main trails spawn unified Tier-1 features (NEVER main-trail halfpipe) and pair orthogonally with bankedBerms
    expect(seenMacroFeatures.has('halfpipe')).toBe(false);
    expect(seenMacroFeatures.has('none')).toBe(true);
    expect(seenMacroFeatures.has('islandDivider')).toBe(true);
    expect(seenMacroFeatures.has('crevasse')).toBe(true);
    expect(seenMacroFeatures.has('sideSpur')).toBe(true);
    expect(seenBankedBerm).toBe(true);
    expect(seenBermPairedWithMacro.size).toBeGreaterThanOrEqual(2);
    expect(seenCrevasseCrossings.has('bridge')).toBe(true);
    expect(seenCrevasseCrossings.has('jump')).toBe(true);
    expect(seenDeckDefIds.has(SNOW_BRIDGE_SUSPENSION_DEF_ID)).toBe(true);
    expect(seenDeckDefIds.has(SNOW_BRIDGE_ARCH_DEF_ID)).toBe(true);
    expect(seenSpurThemes.has('treeHalfpipe')).toBe(true);
    expect(seenSpurThemes.has('powderGully')).toBe(true);
  });

  it('keeps Campaign isLevelEntry & isGoalStage feature-free while spawning playable late-level crevasses', () => {
    // Campaign rollout (Levels 1, 5, 8, 9, 10, 11, 12 across multiple seeds): verify isLevelEntry &
    // isGoalStage NEVER get features/spurs, while playable late-level segments DO spawn crevasses cleanly!
    let checkedLevelEntries = 0;
    let checkedGoalStages = 0;
    let campaignPlayableFeatures = 0;
    let lateCampaignCrevasses = 0;
    for (const levelNumber of [1, 5, 8, 9, 10, 11, 12]) {
      const lvl = getCampaignLevelDef(levelNumber)!;
      // With 3-4 min chapters (treeDepth 11-15 on L8-L12), 2 seeds per late level
      // inspects 130+ segments (exceeding the prior 3-seed depth 4-6 coverage) well within 15s.
      const seedCount = levelNumber >= 8 ? 2 : 1;
      for (let sIdx = 0; sIdx < seedCount; sIdx++) {
        const sim = new SkiSimulation({
          seed: 700 + levelNumber * 17 + sIdx * 97,
          gameMode: 'campaign',
          campaignLevel: levelNumber,
        });
        const tw = (sim as unknown as { trailWindow: TrailWindow }).trailWindow;
        const frame = createSpineFrameOut();
        expect(tw.curr.isLevelEntry).toBe(true);
        if (sIdx === 0 && (levelNumber === 1 || levelNumber === 5 || levelNumber === 8 || levelNumber === 12)) {
          checkedLevelEntries++;
        }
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
            if (sIdx === 0 && (levelNumber === 1 || levelNumber === 5 || levelNumber === 8 || levelNumber === 12)) {
              checkedGoalStages++;
            }
          } else if (!tw.curr.isLevelEntry) {
            if (
              tw.curr.divider !== null ||
              tw.curr.spine.pisteFeatureKind !== 'none' ||
              tw.curr.sideSpurs.length > 0 ||
              tw.curr.spine.hasBankedBerms
            ) {
              campaignPlayableFeatures++;
            }
            if (levelNumber >= 8 && tw.curr.spine.pisteFeatureKind === 'crevasse') {
              lateCampaignCrevasses++;
            }
          }
        }
        sim.dispose();
      }
    }

    expect(checkedLevelEntries).toBe(4);
    expect(checkedGoalStages).toBe(4);
    expect(campaignPlayableFeatures).toBeGreaterThan(0);
    expect(lateCampaignCrevasses).toBeGreaterThanOrEqual(4);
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
      if (fullSeg) {
        if (fullSeg.spine.pisteFeatureKind !== 'none') {
          traversedKinds.add(fullSeg.spine.pisteFeatureKind);
        }
        if (fullSeg.divider !== null) {
          traversedKinds.add('islandDivider');
        }
        if (fullSeg.sideSpurs.length > 0) {
          traversedKinds.add('sideSpur');
        }
        if (fullSeg.spine.hasBankedBerms) {
          traversedKinds.add('bankedBerm');
        }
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
      const approachingCrevasseJump =
        fullSeg !== null &&
        fullSeg.spine.pisteFeatureKind === 'crevasse' &&
        fullSeg.spine.featureCrevasseCrossing === 'jump' &&
        st.surfaceSample.s >= fullSeg.spine.featureStartS - 45 &&
        st.surfaceSample.s <= fullSeg.spine.featureEndS + 10;
      const shouldTrimSpeed =
        !approachingCrevasseJump &&
        st.currSkier.speed > 8 &&
        (Math.abs(headingErr) > 0.22 || Math.abs(latErr) > 2.2 || st.currSkier.speed > 24);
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
      { kind: 'crevasse', crossing: 'bridge', offsetX: -4.2 },
      { kind: 'crevasse', crossing: 'jump', offsetX: 3.5 },
      { kind: 'sideSpur', spurTheme: 'powderGully', sideSign: 1 },
    ];

    for (const exp of experiments) {
      const winA = new TrailWindow(1042, 'sunny-blue');
      const winB = new TrailWindow(1042, 'sunny-blue');
      winA.reset(1042, 'sunny-blue', { forkMode: 'lock', terrainExperiment: exp });
      winB.reset(1042, 'sunny-blue', { forkMode: 'lock', terrainExperiment: exp });

      expect(winA.curr.seed).toBe(winB.curr.seed);
      expect(winA.curr.spine.pisteFeatureKind).toBe(winB.curr.spine.pisteFeatureKind);
      expect(winA.curr.spine.hasBankedBerms).toBe(winB.curr.spine.hasBankedBerms);

      if (exp.kind === 'sideSpur') {
        expect(winA.curr.spine.pisteFeatureKind).toBe('none');
        expect(winA.curr.sideSpurs).toHaveLength(1);
        expect(winA.curr.sideSpurs[0]!.spurTheme).toBe('powderGully');
      } else if (exp.kind === 'bankedBerm') {
        expect(winA.curr.spine.pisteFeatureKind).toBe('none');
        expect(winA.curr.spine.hasBankedBerms).toBe(true);
        expect(winA.curr.sideSpurs).toHaveLength(0);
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

  it('re-rolls from remaining eligible non-sideSpur Tier-1 features when createSideSpurSpine polyline generation fails', () => {
    const baseStage = getStageDef('sunny-blue')!;
    const forcedSpurFallbackStage: StageDef = {
      ...baseStage,
      terrainFeatures: {
        macroFeatureWeights: {
          none: 0,
          islandDivider: 0.5,
          crevasse: 0.5,
          sideSpur: 0.99,
        },
        sideSpurThemeWeights: {
          powderGully: 0.5,
          treeHalfpipe: 0.5,
        },
        bankedBermChance: 0,
      },
    };

    const win = new TrailWindow(
      42,
      forcedSpurFallbackStage.id,
      undefined,
      (id) => (id === forcedSpurFallbackStage.id ? forcedSpurFallbackStage : getStageDef(id)),
      false,
    );

    // Stub createSideSpurSpine to simulate polyline generation failure across many seeds
    const internal = win as unknown as {
      createSideSpurSpine: () => null;
    };
    internal.createSideSpurSpine = () => null;

    const seenFallbacks = new Set<string>();
    for (let seed = 1; seed <= 40; seed++) {
      win.reset(seed, forcedSpurFallbackStage.id, { forkMode: 'lock' });
      const seg = win.curr;
      expect(seg.sideSpurs).toHaveLength(0);
      const kind =
        seg.divider !== null ? 'islandDivider' : seg.spine.pisteFeatureKind;
      // Must never silently collapse to 'none' when eligible non-sideSpur Tier-1 weights > 0
      expect(kind).not.toBe('none');
      seenFallbacks.add(kind);
    }

    // Both remaining Tier-1 features (islandDivider & crevasse) should be sampled fairly
    expect(seenFallbacks.has('islandDivider')).toBe(true);
    expect(seenFallbacks.has('crevasse')).toBe(true);
  });
});
