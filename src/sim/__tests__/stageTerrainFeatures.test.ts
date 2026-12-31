import { describe, expect, it } from 'vitest';
import { getCampaignLevelDef } from '../../content/campaignLevels';
import {
  SKIER_BADGER,
  SKIER_FOX,
  SKIER_GNOME,
  SKIER_JACKALOPE,
} from '../../content/characters';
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
  createTerrainGridSampleOut,
} from '../contracts';
import { buildCampaignTreeConfig } from '../campaignController';
import { EntityPools } from '../entityPools';
import { LayoutEngine } from '../layoutEngine';
import { MountainField } from '../mountainField';
import { SkiSimulation } from '../skiSimulation';
import {
  BASE_CREST_POCKET_LENGTH_M,
  computeBrowPocketLengthM,
  computeCrestPocketLengthM,
  type TrailSegment,
} from '../trailSegment';
import { DEFAULT_FORK_PRUNE_DISTANCE_M, TrailWindow } from '../trailWindow';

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
                  if (seg.forkDifficultyRole === 'harder') {
                    const groundY = st.mountainField.evaluateHeight(
                      presents.posX[i]!,
                      presents.posZ[i]!,
                    );
                    expect(presents.posY[i]!).toBeGreaterThan(groundY + 1.5);
                  }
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

  it('spawns zero crevasses on non-crevasse campaign stages (even on crevasse beats) and frequent crevasses on the 3 dedicated stages', () => {
    // 1. Non-crevasse campaign stages produce 0 crevasses across fresh seeds
    const nonCrevasseStageIds = [
      'sunlit-cut',
      'switchback-drop',
      'glacier-chute',
      'razorback-pass',
      'gorge-runout',
      'sunset-summit',
    ];
    for (const stageId of nonCrevasseStageIds) {
      let crevasses = 0;
      for (let seed = 100; seed < 125; seed++) {
        const win = new TrailWindow(seed, stageId, undefined, undefined, false, undefined, 'lock', null);
        if (win.curr.spine.pisteFeatureKind === 'crevasse') {
          crevasses++;
        }
      }
      expect(crevasses, `${stageId} must spawn zero crevasses`).toBe(0);
    }

    // 2. Climax/ChapterPhase progression must NOT leak crevasses onto non-crevasse sibling branches
    const ch6 = getCampaignLevelDef(6)!;
    const ch6Tree = {
      levelNumber: ch6.levelNumber,
      treeDepth: ch6.treeDepth,
      recommendedSkierId: ch6.recommendedSkierId,
      startStageId: ch6.startStageId,
      allowedStageIds: ch6.allowedStageIds,
      isFinaleLevel: false,
      modifiers: ch6.modifiers,
    };
    const ch12 = getCampaignLevelDef(12)!;
    const ch12Tree = {
      levelNumber: ch12.levelNumber,
      treeDepth: ch12.treeDepth,
      recommendedSkierId: ch12.recommendedSkierId,
      startStageId: ch12.startStageId,
      allowedStageIds: ch12.allowedStageIds,
      isFinaleLevel: true,
      modifiers: ch12.modifiers,
    };
    for (let seed = 200; seed < 216; seed++) {
      const w6 = new TrailWindow(seed, 'gorge-runout', undefined, undefined, false, undefined, 'lock', ch6Tree);
      w6.reset(seed, 'gorge-runout', { startWithLevelEntry: false, forkMode: 'lock', campaignTree: ch6Tree });
      expect(w6.curr.spine.pisteFeatureKind).not.toBe('crevasse');
      expect(w6.nextLeft?.spine.pisteFeatureKind).not.toBe('crevasse');

      const w12 = new TrailWindow(seed, 'sunset-summit', undefined, undefined, false, undefined, 'lock', ch12Tree);
      w12.reset(seed, 'sunset-summit', { startWithLevelEntry: false, forkMode: 'lock', campaignTree: ch12Tree });
      expect(w12.curr.spine.pisteFeatureKind).not.toBe('crevasse');
      expect(w12.nextLeft?.spine.pisteFeatureKind).not.toBe('crevasse');
    }

    // 3. Dedicated crevasse stages ALWAYS spawn a crevasse (30/30 fresh seeds, consecutive locked
    //    hops verifying Tier-1 cooldown fallback, and across all Ch 6 / Ch 12 ChapterPhase depths)
    const frame = createSpineFrameOut();
    for (const stageId of ['gorge-crevasse', 'frostbite-crevasse', 'summit-crevasse']) {
      let crevasses = 0;
      for (let seed = 300; seed < 330; seed++) {
        const win = new TrailWindow(seed, stageId, undefined, undefined, false, undefined, 'lock', null);
        if (
          win.curr.spine.pisteFeatureKind === 'crevasse' &&
          win.curr.spine.crevasseCutout !== undefined
        ) {
          crevasses++;
        }
      }
      expect(crevasses, `${stageId} must spawn a crevasse on every seed (got ${crevasses}/30)`).toBe(30);

      // 4 consecutive locked hops: Tier-1 cooldown must fall back to crevasse every time
      const lockWin = new TrailWindow(
        515,
        stageId,
        undefined,
        undefined,
        false,
        undefined,
        'lock',
        null,
      );
      for (let hop = 0; hop < 4; hop++) {
        expect(
          lockWin.curr.spine.pisteFeatureKind,
          `${stageId} locked hop ${hop}`,
        ).toBe('crevasse');
        expect(
          lockWin.curr.spine.crevasseCutout,
          `${stageId} locked hop ${hop} cutout`,
        ).toBeDefined();
        const next = lockWin.nextLeft ?? lockWin.nextRight;
        expect(next).not.toBeNull();
        const advanceS = Math.min(next!.length * 0.5, DEFAULT_FORK_PRUNE_DISTANCE_M + 5);
        next!.sampleSpineFrame(advanceS, frame);
        lockWin.updateProgression(
          next!.id,
          advanceS,
          DEFAULT_FORK_PRUNE_DISTANCE_M,
          frame.posX,
          frame.posZ,
        );
      }
    }

    // ChapterPhase progression must never override a guaranteed-crevasse stage away from crevasse
    for (const { stageId, tree, seed } of [
      { stageId: 'gorge-crevasse', tree: ch6Tree, seed: 606 },
      { stageId: 'summit-crevasse', tree: ch12Tree, seed: 1212 },
    ]) {
      const win = new TrailWindow(
        seed,
        stageId,
        undefined,
        undefined,
        false,
        undefined,
        'lock',
        tree,
      );
      win.reset(seed, stageId, {
        startWithLevelEntry: false,
        forkMode: 'lock',
        campaignTree: tree,
      });
      let playableCount = 0;
      for (let hop = 0; hop < tree.treeDepth + 2 && !win.curr.isGoalStage; hop++) {
        expect(
          win.curr.spine.pisteFeatureKind,
          `${stageId} B5 depth ${win.curr.treeDepth} (hop ${hop})`,
        ).toBe('crevasse');
        expect(
          win.curr.spine.crevasseCutout,
          `${stageId} B5 depth ${win.curr.treeDepth} (hop ${hop}) cutout`,
        ).toBeDefined();
        playableCount++;
        const next = win.nextLeft ?? win.nextRight ?? win.nextCenter;
        if (!next) break;
        const advanceS = Math.min(next.length * 0.5, DEFAULT_FORK_PRUNE_DISTANCE_M + 5);
        next.sampleSpineFrame(advanceS, frame);
        win.updateProgression(
          next.id,
          advanceS,
          DEFAULT_FORK_PRUNE_DISTANCE_M,
          frame.posX,
          frame.posZ,
        );
      }
      expect(playableCount).toBe(tree.treeDepth);
    }
  });

  it('shapes localized narrow pinches cleanly with layout clearances and 1D strip parity', () => {
    const pinchedStageIds = [
      'pinecrest-trail',
      'sunlit-basin',
      'sunlit-valley',
      'cedar-gully',
      'gorge-descent',
      'alpine-spire',
    ];
    const frame = createSpineFrameOut();
    const proj = createSpineProjectionOut();
    const stripCols = 65;
    const stripStepM = 0.5;
    const stripOut = createTerrainGridSampleOut(stripCols, 1);

    let totalPinchesChecked = 0;
    let totalSpurPinches = 0;
    let totalDividerPinches = 0;

    for (const stageId of pinchedStageIds) {
      const stage = getStageDef(stageId)!;
      const spec = stage.terrain.narrowPinch!;
      expect(spec).toBeDefined();

      for (let seedOffset = 0; seedOffset < 10; seedOffset++) {
        const seed = 9100 + pinchedStageIds.indexOf(stageId) * 53 + seedOffset * 17;
        const win = new TrailWindow(
          seed,
          stageId,
          undefined,
          undefined,
          false,
          undefined,
          'lock',
          null,
        );
        const field = new MountainField(win);
        const pools = new EntityPools();
        const layout = new LayoutEngine(seed);
        const seg = win.curr;
        layout.bakeSegment(seg, pools, field);

        const pinches = seg.narrowPinches;
        expect(pinches.length, `${stageId} seed ${seed} pinch count`).toBeGreaterThanOrEqual(1);
        expect(pinches.length, `${stageId} seed ${seed} pinch count`).toBeLessThanOrEqual(2);

        // Seam half-widths untouched
        seg.sampleSpineFrame(0, frame);
        expect(frame.halfWidth, `${stageId} seam s=0`).toBeGreaterThanOrEqual(
          stage.terrain.halfWidth[0] - 0.05,
        );
        seg.sampleSpineFrame(seg.length, frame);
        expect(frame.halfWidth, `${stageId} seam s=length`).toBeGreaterThanOrEqual(
          stage.terrain.halfWidth[0] - 0.05,
        );

        for (let pi = 0; pi < pinches.length; pi++) {
          const p = pinches[pi]!;
          totalPinchesChecked++;
          expect(p.startS, `${stageId} startS`).toBeGreaterThanOrEqual(
            seg.fork.isForkChild ? 85 : 70,
          );
          expect(p.endS, `${stageId} endS`).toBeLessThanOrEqual(
            seg.fork.hasFork ? seg.length - 105 : seg.length - 75,
          );
          expect(p.targetHalfWidth).toBeGreaterThanOrEqual(spec.minHalfWidth[0] - 1e-4);
          expect(p.targetHalfWidth).toBeLessThanOrEqual(spec.minHalfWidth[1] + 1e-4);
          expect(p.targetHalfWidth).toBeGreaterThanOrEqual(3.0 - 1e-4);
          expect(p.targetHalfWidth).toBeLessThanOrEqual(4.0 + 1e-4);

          if (seg.divider !== null) {
            totalDividerPinches++;
            expect(p.startS, `${stageId} divider gap`).toBeGreaterThanOrEqual(
              seg.divider.endS + 26 - 1e-4,
            );
          }
          if (seg.sideSpurs.length > 0) {
            totalSpurPinches++;
            expect(pinches.length, `${stageId} sideSpur pinch count`).toBe(1);
            expect(p.startS, `${stageId} sideSpur startS`).toBeGreaterThanOrEqual(165 - 1e-4);
            expect(p.endS, `${stageId} sideSpur endS`).toBeLessThanOrEqual(295 + 1e-4);
          }

          let minSampledHw = Infinity;
          for (let s = p.startS; s <= p.endS; s += 1) {
            seg.sampleSpineFrame(s, frame);
            if (frame.halfWidth < minSampledHw) minSampledHw = frame.halfWidth;
            expect(
              Math.abs(frame.curvature) * (frame.halfWidth + frame.skirtWidth),
            ).toBeLessThanOrEqual(MAX_CURVATURE_RATIO + 1e-5);
          }
          expect(Math.abs(minSampledHw - p.targetHalfWidth)).toBeLessThanOrEqual(0.15);

          // 1D strip fast-path parity at pinch midpoint
          const midS = 0.5 * (p.startS + p.endS);
          seg.sampleSpineFrame(midS, frame);
          const originAbsX = Math.floor(frame.posX - 0.5 * (stripCols - 1) * stripStepM);
          const originAbsZ = Math.floor(frame.posZ);
          field.sampleColumnGrid(originAbsX, originAbsZ, stripCols, 1, stripStepM, 0, stripOut, true);
          let maxParityErr = 0;
          for (let c = 0; c < stripCols; c++) {
            const wx = originAbsX + c * stripStepM;
            const exactH = field.evaluateHeight(wx, originAbsZ);
            const err = Math.abs(stripOut.heights[c]! - exactH);
            if (err > maxParityErr) maxParityErr = err;
          }
          expect(maxParityErr, `${stageId} seed ${seed} strip parity`).toBeLessThan(0.05);
        }

        // Verify layout exclusions across deliveries, ramps, slalom gates, bears, and hazards
        for (let i = 0; i < pools.deliveryZones.count; i++) {
          if (pools.deliveryZones.segmentIds[i] !== seg.id) continue;
          seg.spine.projectXZ(pools.deliveryZones.posX[i]!, pools.deliveryZones.posZ[i]!, proj);
          for (const p of pinches) {
            expect(proj.s < p.startS - 6 || proj.s > p.endS + 6, `${stageId} delivery in pinch`).toBe(true);
          }
        }
        for (let i = 0; i < pools.ramps.count; i++) {
          if (pools.ramps.segmentIds[i] !== seg.id) continue;
          seg.spine.projectXZ(pools.ramps.posX[i]!, pools.ramps.posZ[i]!, proj);
          for (const p of pinches) {
            expect(proj.s < p.startS - 6 || proj.s > p.endS + 6, `${stageId} ramp in pinch`).toBe(true);
          }
        }
        for (let i = 0; i < pools.slalomGates.count; i++) {
          if (pools.slalomGates.segmentIds[i] !== seg.id) continue;
          seg.spine.projectXZ(pools.slalomGates.posX[i]!, pools.slalomGates.posZ[i]!, proj);
          for (const p of pinches) {
            expect(proj.s < p.startS - 4 || proj.s > p.endS + 4, `${stageId} slalom gate in pinch`).toBe(true);
          }
        }
        for (let i = 0; i < pools.creatures.count; i++) {
          if (pools.creatures.segmentIds[i] !== seg.id) continue;
          seg.spine.projectXZ(pools.creatures.posX[i]!, pools.creatures.posZ[i]!, proj);
          for (const p of pinches) {
            expect(proj.s < p.startS - 10 || proj.s > p.endS + 10, `${stageId} bear in pinch`).toBe(true);
          }
        }
        for (let i = 0; i < pools.hazards.count; i++) {
          if (pools.hazards.segmentIds[i] !== seg.id) continue;
          seg.spine.projectXZ(pools.hazards.posX[i]!, pools.hazards.posZ[i]!, proj);
          for (const p of pinches) {
            const inset = p.rampM * 0.3;
            expect(
              proj.s < p.startS + inset || proj.s > p.endS - inset,
              `${stageId} hazard ${pools.hazards.defIds[i]} in pinch core`,
            ).toBe(true);
          }
        }
      }
    }

    expect(totalPinchesChecked).toBeGreaterThanOrEqual(50);
    expect(totalSpurPinches + totalDividerPinches).toBeGreaterThan(0);
  });

  it('scales post-brow blind-pocket clearance with courier envelope speed and brow severity, keeping bridge crevasse run-ins brow-free', () => {
    expect(computeCrestPocketLengthM(SKIER_BADGER.stats.maxSpeed)).toBe(26);
    expect(computeCrestPocketLengthM(SKIER_GNOME.stats.maxSpeed)).toBe(28);
    expect(computeCrestPocketLengthM(SKIER_FOX.stats.maxSpeed)).toBe(32);
    expect(computeCrestPocketLengthM(SKIER_JACKALOPE.stats.maxSpeed)).toBe(39);
    expect(computeCrestPocketLengthM(0)).toBe(26);
    expect(computeCrestPocketLengthM(Number.NaN)).toBe(26);
    expect(computeBrowPocketLengthM(-0.011, 39)).toBe(26);
    expect(computeBrowPocketLengthM(-0.017, 39)).toBe(39);
    expect(computeBrowPocketLengthM(-0.01425, 39)).toBeCloseTo(32.5, 4);

    const l1 = getCampaignLevelDef(1)!;
    const l12 = getCampaignLevelDef(12)!;
    const frame = createSpineFrameOut();

    const poolsBadger = new EntityPools();
    const layoutBadger = new LayoutEngine(101);
    let mfBadger: MountainField | undefined;
    const twBadger = new TrailWindow(
      101,
      l1.startStageId,
      (seg) => {
        layoutBadger.bakeSegment(seg, poolsBadger, mfBadger);
      },
      undefined,
      false,
    );
    mfBadger = new MountainField(twBadger);
    twBadger.reset(101, l1.startStageId, {
      forkMode: 'normal',
      progressiveDifficulty: false,
      campaignTree: {
        levelNumber: l1.levelNumber,
        treeDepth: l1.treeDepth,
        recommendedSkierId: l1.recommendedSkierId,
        startStageId: l1.startStageId,
        allowedStageIds: l1.allowedStageIds,
        modifiers: l1.modifiers,
        entryHalfWidthM: l1.entryHalfWidthM,
        isFinaleLevel: false,
      },
      startWithLevelEntry: false,
    });
    const badgerSeg = twBadger.curr;
    expect(badgerSeg.crestPocketLengthM).toBe(26);
    const badgerBrow = badgerSeg.crestBrows[0];
    if (badgerBrow !== undefined) {
      expect(badgerSeg.isNearLethalCrestPocket(badgerBrow + 20)).toBe(true);
      expect(badgerSeg.isNearLethalCrestPocket(badgerBrow + 34)).toBe(false);
    }

    // Steep L12 summit-crevasse: verify Jackalope crest pocket (39 m) and smooth run-in [s0 - 46, s0]
    let checkedCrevasses = 0;
    let checkedSharpBrow = 0;
    for (let seed = 4100; seed < 4120; seed++) {
      const pools = new EntityPools();
      const layout = new LayoutEngine(seed);
      let mf: MountainField | undefined;
      const tw = new TrailWindow(
        seed,
        'summit-crevasse',
        (seg) => {
          layout.bakeSegment(seg, pools, mf);
        },
        undefined,
        false,
      );
      mf = new MountainField(tw);
      tw.reset(seed, 'summit-crevasse', {
        forkMode: 'normal',
        progressiveDifficulty: false,
        campaignTree: {
          levelNumber: l12.levelNumber,
          treeDepth: l12.treeDepth,
          recommendedSkierId: l12.recommendedSkierId,
          startStageId: 'summit-crevasse',
          allowedStageIds: l12.allowedStageIds,
          modifiers: l12.modifiers,
          entryHalfWidthM: l12.entryHalfWidthM,
          isFinaleLevel: true,
        },
        startWithLevelEntry: false,
      });
      const seg = tw.curr;
      expect(seg.crestPocketLengthM).toBe(39);
      const lastBrowIdx = seg.crestBrows.length - 1;
      if (lastBrowIdx >= 0) {
        const lastBrow = seg.crestBrows[lastBrowIdx]!;
        const pocketLen = seg.crestPocketLengths[lastBrowIdx]!;
        expect(seg.isNearLethalCrestPocket(lastBrow + pocketLen - 0.5)).toBe(true);
        expect(seg.isNearLethalCrestPocket(lastBrow + pocketLen + 1.5)).toBe(false);
        if (pocketLen > BASE_CREST_POCKET_LENGTH_M + 2) {
          checkedSharpBrow++;
          expect(seg.isNearCrestPocket(lastBrow + pocketLen - 0.5)).toBe(false);
        }
      }
      if (
        seg.spine.pisteFeatureKind === 'crevasse' &&
        seg.spine.featureCrevasseCrossing === 'bridge'
      ) {
        checkedCrevasses++;
        const s0 = seg.spine.featureStartS;
        const runInStart = Math.max(6, Math.round(s0 - 46));
        for (let s = runInStart; s <= Math.round(s0) - 6; s += 2) {
          seg.sampleSpineFrame(s - 6, frame);
          const p0 = frame.pitchRad;
          seg.sampleSpineFrame(s + 6, frame);
          const p1 = frame.pitchRad;
          const dropSlope = (p1 - p0) / 12;
          expect(dropSlope).toBeGreaterThanOrEqual(-0.0075);
        }
      }
    }
    expect(checkedCrevasses).toBeGreaterThanOrEqual(3);
    expect(checkedSharpBrow).toBeGreaterThanOrEqual(1);
  });

  it('enforces Proposal A staged onboarding at runtime across Ch 1-3 and Ch 6/9/12 crevasse policies', () => {
    // 1. Ch 6 (gorge-crevasse): 100% bridge crossings across 30 seeds under Ch 6 Gnome envelope, both suspension & arch seen
    const ch6Tree = buildCampaignTreeConfig(getCampaignLevelDef(6)!);
    const ch6BridgeStyles = new Set<string>();
    for (let seed = 600; seed < 630; seed++) {
      const win = new TrailWindow(
        seed,
        'gorge-crevasse',
        undefined,
        undefined,
        false,
        undefined,
        'lock',
        ch6Tree,
      );
      win.reset(seed, 'gorge-crevasse', {
        startWithLevelEntry: false,
        forkMode: 'lock',
        campaignTree: ch6Tree,
      });
      expect(win.curr.spine.pisteFeatureKind).toBe('crevasse');
      expect(win.curr.spine.featureCrevasseCrossing, `seed=${seed}`).toBe('bridge');
      ch6BridgeStyles.add(win.curr.spine.featureBridgeStyle);
    }
    expect(ch6BridgeStyles.has('suspension')).toBe(true);
    expect(ch6BridgeStyles.has('arch')).toBe(true);

    // Ch 9 & Ch 12: both bridge and jump crevasse crossings appear under their chapter band envelopes
    for (const [levelNumber, stageId] of [
      [9, 'frostbite-crevasse'],
      [12, 'summit-crevasse'],
    ] as const) {
      const tree = buildCampaignTreeConfig(getCampaignLevelDef(levelNumber)!);
      const crossings = new Set<string>();
      for (let seed = 900; seed < 930; seed++) {
        const win = new TrailWindow(
          seed,
          stageId,
          undefined,
          undefined,
          false,
          undefined,
          'lock',
          tree,
        );
        win.reset(seed, stageId, {
          startWithLevelEntry: false,
          forkMode: 'lock',
          campaignTree: tree,
        });
        expect(win.curr.spine.pisteFeatureKind).toBe('crevasse');
        crossings.add(win.curr.spine.featureCrevasseCrossing);
      }
      expect(crossings.has('bridge'), stageId).toBe(true);
      expect(crossings.has('jump'), stageId).toBe(true);
    }

    // 2. Ch 1 (meadow-bowl, meadow-cruiser): 0 boulder_large, 0 ski_ramp_steep (even under BIG AIR), 0 islandDivider, 0 sideSpur
    for (const stageId of ['meadow-bowl', 'meadow-cruiser'] as const) {
      let checkedRamps = 0;
      for (let seed = 100; seed < 120; seed++) {
        const pools = new EntityPools();
        const layout = new LayoutEngine(seed);
        let mf: MountainField | undefined;
        const win = new TrailWindow(
          seed,
          stageId,
          (seg) => {
            layout.bakeSegment(seg, pools, mf);
          },
          undefined,
          false,
          undefined,
          'lock',
          null,
        );
        mf = new MountainField(win);
        win.reset(seed, stageId, { forkMode: 'lock' });
        const seg = win.curr;
        expect(seg.divider, `${stageId} seed=${seed} divider`).toBeNull();
        expect(seg.sideSpurs.length, `${stageId} seed=${seed} sideSpurs`).toBe(0);
        for (let i = 0; i < pools.hazards.count; i++) {
          if (pools.hazards.segmentIds[i] !== seg.id) continue;
          expect(pools.hazards.defIds[i], `${stageId} seed=${seed}`).not.toBe('boulder_large');
        }
        for (let i = 0; i < pools.ramps.count; i++) {
          if (pools.ramps.segmentIds[i] !== seg.id) continue;
          checkedRamps++;
          expect(pools.ramps.defIds[i], `${stageId} seed=${seed}`).not.toBe('ski_ramp_steep');
        }
      }
      expect(checkedRamps, `${stageId} checked ramps`).toBeGreaterThan(0);
    }

    // 3. Ch 2-3 (pinecrest-glade, sunlit-valley): 0 ski_ramp_steep, 0 treeHalfpipe spurs, >=1 powderGully seen
    for (const stageId of ['pinecrest-glade', 'sunlit-valley'] as const) {
      let sawPowderGully = false;
      for (let seed = 200; seed < 235; seed++) {
        const pools = new EntityPools();
        const layout = new LayoutEngine(seed);
        let mf: MountainField | undefined;
        const win = new TrailWindow(
          seed,
          stageId,
          (seg) => {
            layout.bakeSegment(seg, pools, mf);
          },
          undefined,
          false,
          undefined,
          'lock',
          null,
        );
        mf = new MountainField(win);
        win.reset(seed, stageId, { forkMode: 'lock' });
        const seg = win.curr;
        for (const spur of seg.sideSpurs) {
          expect(spur.spurTheme, `${stageId} seed=${seed}`).toBe('powderGully');
          sawPowderGully = true;
        }
        for (let i = 0; i < pools.ramps.count; i++) {
          if (pools.ramps.segmentIds[i] !== seg.id) continue;
          expect(pools.ramps.defIds[i], `${stageId} seed=${seed}`).not.toBe('ski_ramp_steep');
        }
      }
      expect(sawPowderGully, `${stageId} should spawn powderGully spurs`).toBe(true);
    }
  });
});
