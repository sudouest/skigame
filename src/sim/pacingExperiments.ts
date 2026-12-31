/**
 * Toggleable Track B Pacing Experiments (pure headless, zero DOM / zero Three.js):
 * - B1 (`bag2zone`): Deterministic Tier-1 shuffle-bag cooldown ring (length 2) + 2-zone 500-620 m blueprints.
 * - B2 (`director`): Precomputed 4-state Tension-Release Director (`BuildUp -> SustainPeak -> PeakFade -> RelaxVista`).
 * - B3 (`forks`): Telegraphed L/R Fork Contracts (`big_air`, `safe_breather`, `express_cut`, or unflavored `null`) + Progressive Endless Segment-1 forks.
 * - B4 (`setpieces`): 5 terrain-coupled 60-120 m micro-setpieces + analytical "fake player" speed & jump reachability estimator.
 * - B5 (`chapter-arc`): Kishōtenketsu (`Ki -> Shō -> Ten -> Ketsu`) beat resolution and budget composition.
 */
import { clamp, degToRad, radToDeg } from '../core/math';
import type { SeededRng } from '../core/rng';
import {
  DEFAULT_COURIER_REACHABILITY_ENVELOPE,
  type CourierReachabilityEnvelope,
} from '../content/campaignLevels';
import { SKI_FEEL_TUNING } from '../content/gameplayTuning';
import { getRampDef } from '../content/hazards';
import { getAllPresents } from '../content/presents';
import { evaluateStageDifficultyScore } from '../content/stageDifficulty';
import {
  DEFAULT_PACING_EXPERIMENT_MODE,
  type ChapterBeatSpec,
  type ForkContractInfo,
  type ForkContractKind,
  type MacroFeatureKind,
  type MicroSetpieceKind,
  type PacingExperimentMode,
  type RampDef,
  type SkierDef,
  type StageDef,
} from '../content/types';
import { createSpineFrameOut, type SpineFrameOut } from './contracts';
import {
  AIR_DRAG_LINEAR,
  AIR_DRAG_QUADRATIC,
  computeRampLaunchPitchRad,
} from './skiPhysics';

// ---------------------------------------------------------------------------
// Mode Feature Flags (pre-allocated singletons for zero allocation)
// ---------------------------------------------------------------------------

export interface PacingExperimentFlags {
  readonly mode: PacingExperimentMode;
  readonly bag2zone: boolean;
  readonly director: boolean;
  readonly forks: boolean;
  readonly setpieces: boolean;
  readonly chapterArc: boolean;
}

const FLAGS_BY_MODE: Readonly<Record<PacingExperimentMode, PacingExperimentFlags>> = {
  baseline: {
    mode: 'baseline',
    bag2zone: false,
    director: false,
    forks: false,
    setpieces: false,
    chapterArc: false,
  },
  bag2zone: {
    mode: 'bag2zone',
    bag2zone: true,
    director: false,
    forks: false,
    setpieces: false,
    chapterArc: false,
  },
  director: {
    mode: 'director',
    bag2zone: false,
    director: true,
    forks: false,
    setpieces: false,
    chapterArc: false,
  },
  forks: {
    mode: 'forks',
    bag2zone: false,
    director: false,
    forks: true,
    setpieces: false,
    chapterArc: false,
  },
  setpieces: {
    mode: 'setpieces',
    bag2zone: false,
    director: false,
    forks: false,
    setpieces: true,
    chapterArc: false,
  },
  'chapter-arc': {
    mode: 'chapter-arc',
    bag2zone: false,
    director: false,
    forks: false,
    setpieces: false,
    chapterArc: true,
  },
  all: {
    mode: 'all',
    bag2zone: true,
    director: true,
    forks: true,
    setpieces: true,
    chapterArc: true,
  },
};

export function resolvePacingFlags(
  mode: PacingExperimentMode = DEFAULT_PACING_EXPERIMENT_MODE,
): PacingExperimentFlags {
  return FLAGS_BY_MODE[mode] ?? FLAGS_BY_MODE[DEFAULT_PACING_EXPERIMENT_MODE];
}

// ---------------------------------------------------------------------------
// Structural Read-Only Segment Interface (avoids circular imports)
// ---------------------------------------------------------------------------

export interface PacingSpineLike {
  readonly pisteFeatureKind: 'none' | 'halfpipe' | 'crevasse' | 'powderGully';
  readonly hasBankedBerms: boolean;
  readonly featureStartS: number;
  readonly featureEndS: number;
  readonly featureOffsetX: number;
  readonly featureCrevasseCrossing: 'bridge' | 'jump';
  readonly divider: { readonly startS: number; readonly endS: number } | null;
}

export interface PacingSegmentLike {
  readonly id: number;
  readonly length: number;
  readonly stage: StageDef;
  readonly spine: PacingSpineLike;
  readonly fork: {
    readonly hasFork: boolean;
    readonly isForkChild: boolean;
    readonly obstacleFreeStartS: number;
  };
  readonly sideSpurs: readonly {
    readonly parentStartS: number;
    readonly parentEndS: number;
  }[];
  sampleSpineFrame(s: number, out: SpineFrameOut): void;
  sampleSafeX(s: number): number;
  isNearCrestPocket(s: number): boolean;
}

export interface BlockedSpanLike {
  readonly startS: number;
  readonly endS: number;
}

// ---------------------------------------------------------------------------
// B1: Shuffle-Bag Tier-1 Cooldown Ring (Length 2) + 2-Zone Blueprints
// ---------------------------------------------------------------------------

export const TIER1_COOLDOWN_CAPACITY = 2;

export interface MacroFeatureWeightSet {
  readonly none: number;
  readonly islandDivider: number;
  readonly crevasse: number;
  readonly halfpipe: number;
  readonly sideSpur: number;
}

/**
 * Appends a realized Tier-1 macro feature onto the length-2 cooldown history ring
 * (`[mostRecent, secondMostRecent]`).
 */
export function pushTier1Cooldown(
  history: readonly MacroFeatureKind[],
  realized: MacroFeatureKind,
): readonly MacroFeatureKind[] {
  if (history.length === 0) {
    return [realized];
  }
  return [realized, history[0]!];
}

/**
 * Applies the length-2 Tier-1 shuffle-bag cooldown ring to pre-filtered eligible weights.
 * Steps down gracefully to length-1 (immediate predecessor) if all candidates are cooling down,
 * and falls back to full eligible weights if only a single candidate exists.
 */
export function applyTier1CooldownWeights(
  weights: MacroFeatureWeightSet,
  recentTier1: readonly MacroFeatureKind[],
): MacroFeatureWeightSet {
  if (recentTier1.length === 0) {
    return weights;
  }

  const filterWith = (blockedA: MacroFeatureKind | null, blockedB: MacroFeatureKind | null): MacroFeatureWeightSet => ({
    none: blockedA === 'none' || blockedB === 'none' ? 0 : weights.none,
    islandDivider:
      blockedA === 'islandDivider' || blockedB === 'islandDivider' ? 0 : weights.islandDivider,
    crevasse: blockedA === 'crevasse' || blockedB === 'crevasse' ? 0 : weights.crevasse,
    halfpipe: blockedA === 'halfpipe' || blockedB === 'halfpipe' ? 0 : weights.halfpipe,
    sideSpur: blockedA === 'sideSpur' || blockedB === 'sideSpur' ? 0 : weights.sideSpur,
  });

  const sumOf = (w: MacroFeatureWeightSet): number =>
    w.none + w.islandDivider + w.crevasse + w.halfpipe + w.sideSpur;

  const fullFiltered = filterWith(recentTier1[0] ?? null, recentTier1[1] ?? null);
  if (sumOf(fullFiltered) > 0) {
    return fullFiltered;
  }

  // Step-down fallback: avoid immediate back-to-back repeat when <= 2 eligible candidates exist
  if (recentTier1.length >= 2) {
    const immediateFiltered = filterWith(recentTier1[0] ?? null, null);
    if (sumOf(immediateFiltered) > 0) {
      return immediateFiltered;
    }
  }

  return weights;
}

export interface SegmentZoneSpan {
  readonly startS: number;
  readonly endS: number;
}

export type ZoneBeatKind =
  | 'macro_feature'
  | 'slalom_flow'
  | 'kicker_run'
  | 'vista_breather'
  | 'complementary_weave';

export interface SegmentZoneBlueprint {
  readonly enabled: boolean;
  readonly zoneA: SegmentZoneSpan;
  readonly transition: SegmentZoneSpan;
  readonly zoneB: SegmentZoneSpan;
  readonly hasParallelSpur: boolean;
  readonly zoneAKind: ZoneBeatKind;
  readonly zoneBKind: ZoneBeatKind;
  readonly transitionDeliveryS: number;
  readonly tailDeliveryS: number | null;
}

/**
 * Computes the deterministic 2-zone pacing blueprint on 500-620 m segments:
 * `Zone A [45..220 m] -> Delivery/Vista Transition [240..310 m] -> Zone B [320..520 m]`.
 * Keeps 240-360 m `sideSpur` loops intact and gives the parallel main trail a lighter
 * complementary Zone B weave beat.
 */
export function computeSegmentZoneBlueprint(
  segment: Pick<PacingSegmentLike, 'length' | 'spine' | 'fork' | 'sideSpurs'>,
): SegmentZoneBlueprint {
  const len = segment.length;
  const maxContentS = segment.fork.hasFork
    ? Math.max(120, segment.fork.obstacleFreeStartS - 5)
    : Math.max(120, len - 20);

  if (len < 420) {
    return {
      enabled: false,
      zoneA: { startS: 30, endS: Math.min(len * 0.5, maxContentS) },
      transition: { startS: len * 0.5, endS: Math.min(len * 0.65, maxContentS) },
      zoneB: { startS: len * 0.65, endS: maxContentS },
      hasParallelSpur: segment.sideSpurs.length > 0,
      zoneAKind: 'slalom_flow',
      zoneBKind: 'vista_breather',
      transitionDeliveryS: clamp(len * 0.52, 40, maxContentS),
      tailDeliveryS: null,
    };
  }

  const zoneAStart = 45;
  const zoneAEnd = Math.min(220, Math.round(len * 0.4));
  const transStart = Math.max(zoneAEnd + 16, 240);
  const transEnd = Math.min(310, Math.max(transStart + 45, maxContentS - 95));
  const zoneBStart = Math.max(transEnd + 10, 320);
  const zoneBEnd = Math.min(520, maxContentS);
  const hasParallelSpur = segment.sideSpurs.length > 0;

  const hasZoneAMacro =
    segment.spine.pisteFeatureKind === 'crevasse' ||
    segment.spine.pisteFeatureKind === 'halfpipe' ||
    segment.spine.divider !== null;

  const zoneAKind: ZoneBeatKind = hasZoneAMacro ? 'macro_feature' : 'slalom_flow';
  const zoneBKind: ZoneBeatKind = hasParallelSpur
    ? 'complementary_weave'
    : zoneAKind === 'macro_feature'
      ? 'slalom_flow'
      : 'kicker_run';

  const transitionDeliveryS = clamp(0.5 * (transStart + transEnd), 245, Math.min(305, maxContentS));
  const tailCandidateS = transitionDeliveryS + 185;
  const tailDeliveryS =
    len - transitionDeliveryS > 195 && tailCandidateS <= maxContentS
      ? clamp(tailCandidateS, zoneBStart + 60, maxContentS)
      : null;

  return {
    enabled: true,
    zoneA: { startS: zoneAStart, endS: zoneAEnd },
    transition: { startS: transStart, endS: transEnd },
    zoneB: { startS: zoneBStart, endS: zoneBEnd },
    hasParallelSpur,
    zoneAKind,
    zoneBKind,
    transitionDeliveryS,
    tailDeliveryS,
  };
}

/**
 * Returns the obstacle spacing multiplier contributed by the 2-zone blueprint at arc-length `s`.
 */
export function getZoneBlueprintObstacleSpacingMult(
  blueprint: SegmentZoneBlueprint | null | undefined,
  s: number,
): number {
  if (!blueprint || !blueprint.enabled) return 1.0;
  if (s >= blueprint.transition.startS && s <= blueprint.transition.endS) {
    return 1.2;
  }
  if (blueprint.hasParallelSpur && s >= blueprint.zoneB.startS && s <= blueprint.zoneB.endS) {
    return 1.15;
  }
  return 1.0;
}

// ---------------------------------------------------------------------------
// B2: 4-State Tension-Release Director
// ---------------------------------------------------------------------------

export type DirectorTensionState = 'BuildUp' | 'SustainPeak' | 'PeakFade' | 'RelaxVista';

export interface DirectorEnvelopeWindow {
  readonly state: DirectorTensionState;
  readonly startS: number;
  readonly endS: number;
  readonly forbidLethalHazards: boolean;
  readonly obstacleSpacingMult: number;
  readonly presentDensityMult: number;
}

export interface DirectorPeakFadeCushion {
  readonly startS: number;
  readonly endS: number;
  readonly source: 'crevasse' | 'steep_ramp';
}

export interface DirectorRelaxVistaWindow {
  readonly startS: number;
  readonly endS: number;
  readonly source: 'delivery' | 'fork';
}

export interface SegmentTensionEnvelope {
  readonly enabled: boolean;
  readonly segmentId: number;
  readonly lengthM: number;
  readonly windows: readonly DirectorEnvelopeWindow[];
  readonly peakFadeCushions: readonly DirectorPeakFadeCushion[];
  readonly relaxVistaWindows: readonly DirectorRelaxVistaWindow[];
}

export interface BuildTensionEnvelopeParams {
  readonly segmentId: number;
  readonly lengthM: number;
  readonly hasFork: boolean;
  readonly approachSpeedMps: number;
  readonly crevasseRange: BlockedSpanLike | null;
  readonly steepRampRanges: readonly BlockedSpanLike[];
  readonly deliveryPositions: readonly number[];
}

/**
 * Precomputes the per-segment 4-state tension envelope (`BuildUp -> SustainPeak -> PeakFade -> RelaxVista`).
 * Enforces:
 * - A 4-6 s (~100-130 m) strictly lethal-hazard-free `PeakFade` cushion after crevasse landings & steep jump sets.
 * - An 8-12 s (~180-220 m) sunlit `RelaxVista` breather window ahead of delivery cabins / forks.
 */
export function buildSegmentTensionEnvelope(
  params: BuildTensionEnvelopeParams,
): SegmentTensionEnvelope {
  const len = Math.max(60, params.lengthM);
  const speed = clamp(params.approachSpeedMps, 16, 38);
  const peakFadeLenM = clamp(Math.round(speed * 4.8), 100, 130);
  const relaxVistaLenM = clamp(Math.round(speed * 8.2), 180, 220);

  const peakFadeCushions: DirectorPeakFadeCushion[] = [];
  if (params.crevasseRange !== null) {
    const startS = clamp(params.crevasseRange.endS, 0, len);
    const endS = clamp(startS + peakFadeLenM, startS, len);
    if (endS > startS) {
      peakFadeCushions.push({ startS, endS, source: 'crevasse' });
    }
  }
  for (let i = 0; i < params.steepRampRanges.length; i++) {
    const r = params.steepRampRanges[i]!;
    const startS = clamp(r.endS, 0, len);
    const endS = clamp(startS + peakFadeLenM, startS, len);
    if (endS > startS) {
      peakFadeCushions.push({ startS, endS, source: 'steep_ramp' });
    }
  }

  // Anchor the sunlit 180-220 m RelaxVista window ahead of the downstream fork or final delivery cabin
  const lastDeliveryS =
    params.deliveryPositions.length > 0
      ? params.deliveryPositions[params.deliveryPositions.length - 1]!
      : null;
  const vistaAnchorS = params.hasFork
    ? len
    : lastDeliveryS !== null && lastDeliveryS >= 220
      ? lastDeliveryS
      : len;
  const relaxStartS = clamp(vistaAnchorS - relaxVistaLenM, Math.round(len * 0.45), len);
  const relaxEndS = clamp(vistaAnchorS, relaxStartS, len);

  const relaxVistaWindows: DirectorRelaxVistaWindow[] = [];
  if (relaxEndS > relaxStartS) {
    relaxVistaWindows.push({
      startS: relaxStartS,
      endS: relaxEndS,
      source: params.hasFork ? 'fork' : 'delivery',
    });
  }

  // Partition [0..len] into canonical 4-state progression: BuildUp -> SustainPeak -> PeakFade -> RelaxVista
  const windows: DirectorEnvelopeWindow[] = [];
  const primaryCrevasse = params.crevasseRange;

  let buildUpEndS: number;
  let sustainEndS: number;
  let peakFadeEndS: number;

  if (primaryCrevasse !== null) {
    buildUpEndS = clamp(primaryCrevasse.startS - 18, 45, len * 0.35);
    sustainEndS = clamp(primaryCrevasse.endS, buildUpEndS + 20, len * 0.55);
    peakFadeEndS = clamp(sustainEndS + peakFadeLenM, sustainEndS + 60, relaxStartS);
  } else {
    buildUpEndS = clamp(Math.round(len * 0.22), 45, 140);
    sustainEndS = clamp(Math.round(len * 0.46), buildUpEndS + 60, relaxStartS - 80);
    peakFadeEndS = clamp(
      Math.min(relaxStartS, sustainEndS + peakFadeLenM),
      sustainEndS + 40,
      relaxStartS,
    );
  }

  if (buildUpEndS > 0) {
    windows.push({
      state: 'BuildUp',
      startS: 0,
      endS: buildUpEndS,
      forbidLethalHazards: false,
      obstacleSpacingMult: 1.0,
      presentDensityMult: 1.0,
    });
  }
  if (sustainEndS > buildUpEndS) {
    windows.push({
      state: 'SustainPeak',
      startS: buildUpEndS,
      endS: sustainEndS,
      forbidLethalHazards: false,
      obstacleSpacingMult: 0.78,
      presentDensityMult: 1.15,
    });
  }
  if (peakFadeEndS > sustainEndS) {
    windows.push({
      state: 'PeakFade',
      startS: sustainEndS,
      endS: peakFadeEndS,
      forbidLethalHazards: true,
      obstacleSpacingMult: 1.28,
      presentDensityMult: 1.22,
    });
  }
  if (relaxStartS > peakFadeEndS) {
    windows.push({
      state: 'BuildUp',
      startS: peakFadeEndS,
      endS: relaxStartS,
      forbidLethalHazards: false,
      obstacleSpacingMult: 0.96,
      presentDensityMult: 1.05,
    });
  }
  if (relaxEndS > relaxStartS) {
    windows.push({
      state: 'RelaxVista',
      startS: relaxStartS,
      endS: relaxEndS,
      forbidLethalHazards: false,
      obstacleSpacingMult: 1.26,
      presentDensityMult: 1.1,
    });
  }
  if (len > relaxEndS) {
    windows.push({
      state: 'RelaxVista',
      startS: relaxEndS,
      endS: len,
      forbidLethalHazards: false,
      obstacleSpacingMult: 1.24,
      presentDensityMult: 1.05,
    });
  }

  return {
    enabled: true,
    segmentId: params.segmentId,
    lengthM: len,
    windows,
    peakFadeCushions,
    relaxVistaWindows,
  };
}

export function sampleDirectorStateAtS(
  envelope: SegmentTensionEnvelope | null | undefined,
  s: number,
): DirectorTensionState {
  if (!envelope || !envelope.enabled) return 'BuildUp';
  for (let i = 0; i < envelope.peakFadeCushions.length; i++) {
    const c = envelope.peakFadeCushions[i]!;
    if (s >= c.startS && s <= c.endS) return 'PeakFade';
  }
  for (let i = 0; i < envelope.windows.length; i++) {
    const w = envelope.windows[i]!;
    if (s >= w.startS && s <= w.endS) return w.state;
  }
  return 'RelaxVista';
}

export function isLethalHazardForbiddenByDirector(
  envelope: SegmentTensionEnvelope | null | undefined,
  s: number,
): boolean {
  if (!envelope || !envelope.enabled) return false;
  for (let i = 0; i < envelope.peakFadeCushions.length; i++) {
    const c = envelope.peakFadeCushions[i]!;
    if (s >= c.startS && s <= c.endS) return true;
  }
  for (let i = 0; i < envelope.windows.length; i++) {
    const w = envelope.windows[i]!;
    if (w.forbidLethalHazards && s >= w.startS && s <= w.endS) return true;
  }
  return false;
}

export function getDirectorObstacleSpacingMult(
  envelope: SegmentTensionEnvelope | null | undefined,
  s: number,
): number {
  if (!envelope || !envelope.enabled) return 1.0;
  for (let i = 0; i < envelope.peakFadeCushions.length; i++) {
    const c = envelope.peakFadeCushions[i]!;
    if (s >= c.startS && s <= c.endS) return 1.55;
  }
  for (let i = 0; i < envelope.windows.length; i++) {
    const w = envelope.windows[i]!;
    if (s >= w.startS && s <= w.endS) return w.obstacleSpacingMult;
  }
  return 1.0;
}

// ---------------------------------------------------------------------------
// B3: Telegraphed Fork Contracts
// ---------------------------------------------------------------------------

export const FORK_CONTRACT_CATALOG: Readonly<Record<ForkContractKind, ForkContractInfo>> = {
  big_air: {
    kind: 'big_air',
    label: 'BIG AIR',
    steepnessPip: 3,
    curvesPip: 2,
    stuntsPip: 3,
  },
  safe_breather: {
    kind: 'safe_breather',
    label: 'BREATHER',
    steepnessPip: 1,
    curvesPip: 1,
    stuntsPip: 1,
  },
  express_cut: {
    kind: 'express_cut',
    label: 'EXPRESS',
    steepnessPip: 3,
    curvesPip: 1,
    stuntsPip: 2,
  },
};

export interface ForkContractBudget {
  readonly pitchScaleMult: number;
  readonly curveStrengthMult: number;
  readonly rampChanceMult: number;
  readonly preferSteepRamps: boolean;
  readonly slalomGateChanceMult: number;
  readonly presentDensityMult: number;
  /** Whole-tier promotion shift applied to selected presents when non-zero. */
  readonly presentTierShift: number;
  readonly obstacleSpacingMult: number;
  readonly deliveryCadenceMult: number;
}

const CONTRACT_BUDGETS: Readonly<Record<ForkContractKind, ForkContractBudget>> = {
  big_air: {
    pitchScaleMult: 1.03,
    curveStrengthMult: 0.96,
    rampChanceMult: 1.85,
    preferSteepRamps: true,
    slalomGateChanceMult: 1.15,
    presentDensityMult: 1.0,
    presentTierShift: 0,
    obstacleSpacingMult: 1.0,
    deliveryCadenceMult: 0.98,
  },
  safe_breather: {
    pitchScaleMult: 0.9,
    curveStrengthMult: 0.88,
    rampChanceMult: 0.65,
    preferSteepRamps: false,
    slalomGateChanceMult: 0.8,
    presentDensityMult: 0.85,
    presentTierShift: 0,
    obstacleSpacingMult: 1.32,
    deliveryCadenceMult: 0.88,
  },
  express_cut: {
    pitchScaleMult: 1.04,
    curveStrengthMult: 0.78,
    rampChanceMult: 1.25,
    preferSteepRamps: false,
    slalomGateChanceMult: 1.15,
    presentDensityMult: 0.95,
    presentTierShift: 0,
    obstacleSpacingMult: 1.12,
    deliveryCadenceMult: 1.02,
  },
};

const NEUTRAL_CONTRACT_BUDGET: ForkContractBudget = {
  pitchScaleMult: 1.0,
  curveStrengthMult: 1.0,
  rampChanceMult: 1.0,
  preferSteepRamps: false,
  slalomGateChanceMult: 1.0,
  presentDensityMult: 1.0,
  presentTierShift: 0,
  obstacleSpacingMult: 1.0,
  deliveryCadenceMult: 1.0,
};

export function getForkContractInfo(kind: ForkContractKind): ForkContractInfo {
  return FORK_CONTRACT_CATALOG[kind];
}

export function getForkContractBudget(
  contract: ForkContractInfo | null | undefined,
): ForkContractBudget {
  return contract ? CONTRACT_BUDGETS[contract.kind] : NEUTRAL_CONTRACT_BUDGET;
}

function stageRiskScore(stage: StageDef): number {
  return evaluateStageDifficultyScore(stage);
}

/**
 * Assigns optional Left vs. Right `ForkContractInfo` contracts for a 2-way fork so unflavored
 * (`null`) branches stay common (~50–60% of branches) and flavored emblems feel special.
 * Whenever both sides are non-null, `left.kind !== right.kind` strictly holds.
 */
export function assignForkContracts(
  leftStage: StageDef,
  rightStage: StageDef,
  rng: SeededRng,
): { readonly left: ForkContractInfo | null; readonly right: ForkContractInfo | null } {
  const leftRisk = stageRiskScore(leftStage);
  const rightRisk = stageRiskScore(rightStage);
  const leftIntense = leftStage.pacingRole === 'intense' || leftStage.difficulty === 'black';
  const rightIntense = rightStage.pacingRole === 'intense' || rightStage.difficulty === 'black';

  let leftKind: ForkContractKind | null = null;
  let rightKind: ForkContractKind | null = null;
  const roll = rng.next();

  if (leftIntense !== rightIntense) {
    // 45% intense gets big_air/express_cut & breather is null;
    // 35% breather gets safe_breather & intense is null;
    // 20% contrasted (big_air/express_cut vs safe_breather).
    if (roll < 0.45) {
      const riskKind: ForkContractKind = rng.nextBool(0.55) ? 'big_air' : 'express_cut';
      if (leftIntense) {
        leftKind = riskKind;
      } else {
        rightKind = riskKind;
      }
    } else if (roll < 0.8) {
      if (leftIntense) {
        rightKind = 'safe_breather';
      } else {
        leftKind = 'safe_breather';
      }
    } else {
      const riskKind: ForkContractKind = rng.nextBool(0.55) ? 'big_air' : 'express_cut';
      if (leftIntense) {
        leftKind = riskKind;
        rightKind = 'safe_breather';
      } else {
        leftKind = 'safe_breather';
        rightKind = riskKind;
      }
    }
  } else if (roll < 0.35) {
    // 35% both null (classic clean stage choice)
    leftKind = null;
    rightKind = null;
  } else if (roll < 0.85) {
    // 50% one branch gets stage-matching flavor & other is null
    if (leftIntense) {
      const flavor: ForkContractKind = rng.nextBool(0.55) ? 'big_air' : 'express_cut';
      if (rng.nextBool(0.5)) {
        leftKind = flavor;
      } else {
        rightKind = flavor;
      }
    } else {
      const flavor: ForkContractKind = rng.nextBool(0.5) ? 'big_air' : 'safe_breather';
      let flavorOnLeft: boolean;
      if (leftRisk > rightRisk + 1e-3) {
        flavorOnLeft = flavor === 'big_air';
      } else if (rightRisk > leftRisk + 1e-3) {
        flavorOnLeft = flavor === 'safe_breather';
      } else {
        flavorOnLeft = rng.nextBool(0.5);
      }
      if (flavorOnLeft) {
        leftKind = flavor;
      } else {
        rightKind = flavor;
      }
    }
  } else if (leftIntense) {
    // 15% two distinct intense flavors
    const swap = rng.nextBool(0.5);
    leftKind = swap ? 'express_cut' : 'big_air';
    rightKind = swap ? 'big_air' : 'express_cut';
  } else {
    // 15% two distinct breather flavors
    const activeKind: ForkContractKind = rng.nextBool(0.7) ? 'big_air' : 'express_cut';
    if (leftRisk > rightRisk + 1e-3) {
      leftKind = activeKind;
      rightKind = 'safe_breather';
    } else if (rightRisk > leftRisk + 1e-3) {
      leftKind = 'safe_breather';
      rightKind = activeKind;
    } else {
      const swap = rng.nextBool(0.5);
      leftKind = swap ? activeKind : 'safe_breather';
      rightKind = swap ? 'safe_breather' : activeKind;
    }
  }

  return {
    left: leftKind ? FORK_CONTRACT_CATALOG[leftKind] : null,
    right: rightKind ? FORK_CONTRACT_CATALOG[rightKind] : null,
  };
}

const PRESENT_IDS_BY_RANK: readonly string[] = [...getAllPresents()]
  .sort((a, b) => a.tierRank - b.tierRank)
  .map((p) => p.id);

/**
 * Promotes a present ID upward by `tierShift` tiers when a positive shift is configured.
 */
export function promotePresentDefId(defId: string, tierShift: number): string {
  if (tierShift <= 0) return defId;
  const idx = PRESENT_IDS_BY_RANK.indexOf(defId);
  if (idx < 0) return defId;
  const nextIdx = Math.min(PRESENT_IDS_BY_RANK.length - 1, idx + Math.round(tierShift));
  return PRESENT_IDS_BY_RANK[nextIdx] ?? defId;
}

// ---------------------------------------------------------------------------
// B4: Analytical "Fake Player" Speed Estimator & 5 Terrain-Coupled Micro-Setpieces
// ---------------------------------------------------------------------------

const _approachFrameScratch: SpineFrameOut = createSpineFrameOut();
const _ballisticFrameScratch: SpineFrameOut = createSpineFrameOut();

export interface ApproachSpeedEstimate {
  readonly speedMps: number;
  readonly skierId: string;
  readonly meanUpstreamPitchDeg: number;
  readonly approachSpanM: number;
}

/**
 * Solves steady-state equilibrium downhill speed (m/s) on a constant slope for `skierDef`.
 */
export function estimateEquilibriumSpeedMps(pitchDeg: number, skierDef: SkierDef): number {
  const g = SKI_FEEL_TUNING.gravityMps2;
  const dragScale = skierDef.handling.dragScale;
  const muK = 0.024 * dragScale;
  const cPlough = 0.014 * dragScale;
  const cAero = 0.0044 * dragScale;
  const maxSpeed = skierDef.stats.maxSpeed;
  const minSpeed = 10.0;
  const theta = clamp(degToRad(pitchDeg), degToRad(1), degToRad(45));
  const drive = g * Math.sin(theta) - muK * g * Math.cos(theta);
  if (drive <= 0) return minSpeed;
  const disc = cPlough * cPlough + 4 * cAero * drive;
  return clamp((-cPlough + Math.sqrt(Math.max(0, disc))) / (2 * cAero), minSpeed, maxSpeed);
}

/**
 * Analytical "fake player" upstream speed estimator integrating slope gravity, packed-snow
 * friction/drag, aerodynamic drag, and curvature carve scrub over the `upstreamWindowM`
 * leading into `targetS` for any `SkierDef` (Badger 25.5 m/s through Jackalope 42.5 m/s).
 */
export function estimateApproachSpeedMps(
  segment: Pick<PacingSegmentLike, 'length' | 'sampleSpineFrame'>,
  targetS: number,
  skierDef: SkierDef,
  upstreamWindowM = 90,
): ApproachSpeedEstimate {
  const clampedTargetS = clamp(targetS, 0, segment.length);
  const startS = Math.max(0, clampedTargetS - Math.max(10, upstreamWindowM));
  const spanM = Math.max(0, clampedTargetS - startS);
  const g = SKI_FEEL_TUNING.gravityMps2;
  const dragScale = skierDef.handling.dragScale;
  const muK = 0.024 * dragScale;
  const cPlough = 0.014 * dragScale;
  const cAero = 0.0044 * dragScale;
  const maxSpeed = skierDef.stats.maxSpeed;
  const minSpeed = 10.0;

  segment.sampleSpineFrame(startS, _approachFrameScratch);
  const initDownhill = Math.max(degToRad(1), -_approachFrameScratch.pitchRad);
  const initEq = estimateEquilibriumSpeedMps(radToDeg(initDownhill), skierDef);
  let v = clamp(0.65 * initEq + 0.35 * Math.min(maxSpeed, 14.0 + radToDeg(initDownhill) * 0.55), minSpeed, maxSpeed);

  const stepM = 2.0;
  let pitchDegSum = radToDeg(initDownhill);
  let sampleCount = 1;

  for (let s = startS + stepM; s <= clampedTargetS + 1e-4; s += stepM) {
    const sampleS = Math.min(clampedTargetS, s);
    const ds = Math.max(0.5, sampleS - (s - stepM));
    segment.sampleSpineFrame(sampleS, _approachFrameScratch);
    const theta = clamp(-_approachFrameScratch.pitchRad, degToRad(0.5), degToRad(44));
    pitchDegSum += radToDeg(theta);
    sampleCount++;

    const carveDrag =
      skierDef.handling.carveScrub * Math.min(0.02, Math.abs(_approachFrameScratch.curvature)) * 8.0 * v;
    const netAccel =
      g * Math.sin(theta) - muK * g * Math.cos(theta) - cPlough * v - cAero * v * v - carveDrag;
    const dv = (netAccel / Math.max(v, 4.0)) * ds;
    v = clamp(v + dv, minSpeed, maxSpeed);
  }

  return {
    speedMps: v,
    skierId: skierDef.id,
    meanUpstreamPitchDeg: pitchDegSum / Math.max(1, sampleCount),
    approachSpanM: spanM,
  };
}

function simulateBallisticJumpRangeM(
  segment: Pick<PacingSegmentLike, 'length' | 'sampleSpineFrame'>,
  takeoffS: number,
  approachSpeedMps: number,
  skierDef: SkierDef,
  rampDef: RampDef,
): number {
  segment.sampleSpineFrame(takeoffS, _ballisticFrameScratch);
  const slopePitchRad = _ballisticFrameScratch.pitchRad;
  const startY = _ballisticFrameScratch.posY + rampDef.height * Math.cos(slopePitchRad);
  const launchPitch = computeRampLaunchPitchRad(
    approachSpeedMps,
    slopePitchRad,
    rampDef.height,
    rampDef.length,
    rampDef.lipPitchBoostDeg,
  );
  const airBoost = skierDef.perk?.type === 'airBoost' ? skierDef.perk.value : 1.0;
  const dragScale = skierDef.handling.dragScale;
  const g = SKI_FEEL_TUNING.gravityMps2;
  const dt = 1 / 60;

  let vHoriz = approachSpeedMps * Math.cos(launchPitch);
  let vy = approachSpeedMps * Math.sin(launchPitch) * airBoost;
  let distS = 0;
  let y = startY;

  for (let step = 0; step < 240; step++) {
    vy -= g * dt;
    const spd = Math.hypot(vHoriz, vy);
    const drag = Math.exp(-(AIR_DRAG_LINEAR + AIR_DRAG_QUADRATIC * spd) * dragScale * dt);
    vHoriz *= drag;
    vy *= drag;
    distS += vHoriz * dt;
    y += vy * dt;

    const queryS = Math.min(segment.length, takeoffS + distS);
    segment.sampleSpineFrame(queryS, _ballisticFrameScratch);
    const extraS = takeoffS + distS - queryS;
    const groundY =
      _ballisticFrameScratch.posY +
      (extraS > 0 ? extraS * Math.tan(clamp(_ballisticFrameScratch.pitchRad, -1.0, 1.0)) : 0);

    if (step > 6 && y <= groundY + 0.15) {
      return distS;
    }
  }
  return distS;
}

/**
 * Checks whether `skierDef` clears a crevasse fissure of width `gapSpanM` off `ski_ramp_steep`
 * at 92% equilibrium speed on a constant slope of `avgPitchDeg`.
 */
export function canSkierClearCrevassePitch(
  avgPitchDeg: number,
  skierDef: SkierDef,
  gapSpanM = 28,
): boolean {
  const steepDef = getRampDef('ski_ramp_steep');
  if (!steepDef) return false;
  const approachSpeedMps = estimateEquilibriumSpeedMps(avgPitchDeg, skierDef) * 0.92;
  const slopePitchRad = -degToRad(clamp(avgPitchDeg, 1, 45));
  const launchPitch = computeRampLaunchPitchRad(
    approachSpeedMps,
    slopePitchRad,
    steepDef.height,
    steepDef.length,
    steepDef.lipPitchBoostDeg,
  );
  const airBoost = skierDef.perk?.type === 'airBoost' ? skierDef.perk.value : 1.0;
  const dragScale = skierDef.handling.dragScale;
  const g = SKI_FEEL_TUNING.gravityMps2;
  const dt = 1 / 60;
  const tanSlope = Math.tan(slopePitchRad);

  let vHoriz = approachSpeedMps * Math.cos(launchPitch);
  let vy = approachSpeedMps * Math.sin(launchPitch) * airBoost;
  let distS = 0;
  let y = steepDef.height * Math.cos(slopePitchRad);

  for (let step = 0; step < 300; step++) {
    vy -= g * dt;
    const spd = Math.hypot(vHoriz, vy);
    const drag = Math.exp(-(AIR_DRAG_LINEAR + AIR_DRAG_QUADRATIC * spd) * dragScale * dt);
    vHoriz *= drag;
    vy *= drag;
    distS += vHoriz * dt;
    y += vy * dt;

    if (step > 6 && y <= distS * tanSlope + 0.15) {
      return distS >= gapSpanM;
    }
  }
  return distS >= gapSpanM;
}

export interface JumpReachabilityResult {
  readonly reachableForTargetBand: boolean;
  readonly minSkierId: string;
  readonly maxSkierId: string;
  readonly minSkierSpeedMps: number;
  readonly maxSkierSpeedMps: number;
  readonly minSkierRangeM: number;
  readonly maxSkierRangeM: number;
  readonly reachableForAllSkiers: boolean;
  readonly badgerSpeedMps: number;
  readonly jackalopeSpeedMps: number;
  readonly badgerRangeM: number;
  readonly jackalopeRangeM: number;
  readonly requiredClearanceM: number;
  readonly recommendedRampId: string;
}

/**
 * Validates kicker & crevasse jump reachability across the target courier envelope
 * (`envelope.minSkier` clears the gap; `envelope.maxSkier` sets landing runout clearance).
 * Defaults to `Badger..Jackalope` for Endless Slopes and backward compatibility.
 */
export function validateJumpReachability(
  segment: Pick<PacingSegmentLike, 'length' | 'sampleSpineFrame'>,
  takeoffS: number,
  gapSpanM: number,
  rampId = 'ski_ramp_standard',
  envelope: CourierReachabilityEnvelope = DEFAULT_COURIER_REACHABILITY_ENVELOPE,
): JumpReachabilityResult {
  const minSkier = envelope.minSkier;
  const maxSkier = envelope.maxSkier;
  const sameSkier = minSkier.id === maxSkier.id;
  const minEst = estimateApproachSpeedMps(segment, takeoffS, minSkier);
  const maxEst = sameSkier ? minEst : estimateApproachSpeedMps(segment, takeoffS, maxSkier);

  const candidates = [rampId, 'ski_ramp_standard', 'ski_ramp_gentle', 'ski_ramp_steep'];
  let bestRampId = rampId;
  let bestMinRange = 0;
  let bestMaxRange = 0;
  let bestClearance = 30;
  let bestReachable = false;

  const maxLandingEndS = segment.length - 22;

  for (let i = 0; i < candidates.length; i++) {
    const cid = candidates[i]!;
    const def = getRampDef(cid);
    if (!def) continue;

    const minRange = simulateBallisticJumpRangeM(segment, takeoffS, minEst.speedMps, minSkier, def);
    const maxRange = sameSkier
      ? minRange
      : simulateBallisticJumpRangeM(segment, takeoffS, maxEst.speedMps, maxSkier, def);
    const reqClear = Math.max(def.landingClearanceM ?? 28, Math.ceil(Math.min(maxRange + 6, 48)));
    const clearsGap = gapSpanM <= 0 ? minRange >= 8.0 : minRange >= gapSpanM + 1.5;
    const fitsRunout = takeoffS + reqClear <= maxLandingEndS;
    const ok = clearsGap && fitsRunout;

    if (i === 0 || (ok && !bestReachable)) {
      bestRampId = cid;
      bestMinRange = minRange;
      bestMaxRange = maxRange;
      bestClearance = reqClear;
      bestReachable = ok;
      if (ok) break;
    }
  }

  return {
    reachableForTargetBand: bestReachable,
    minSkierId: minSkier.id,
    maxSkierId: maxSkier.id,
    minSkierSpeedMps: minEst.speedMps,
    maxSkierSpeedMps: maxEst.speedMps,
    minSkierRangeM: bestMinRange,
    maxSkierRangeM: bestMaxRange,
    reachableForAllSkiers: bestReachable,
    badgerSpeedMps: minEst.speedMps,
    jackalopeSpeedMps: maxEst.speedMps,
    badgerRangeM: bestMinRange,
    jackalopeRangeM: bestMaxRange,
    requiredClearanceM: bestClearance,
    recommendedRampId: bestRampId,
  };
}

export interface PlannedMicroSetpiece {
  readonly kind: MicroSetpieceKind;
  readonly startS: number;
  readonly endS: number;
  readonly anchorS: number;
  /** Signed curvature / weave direction (+1 or -1) anchored to local terrain geometry. */
  readonly directionSign: 1 | -1;
  readonly recommendedRampId: string;
  readonly requiredLandingClearanceM: number;
  readonly badgerSpeedMps: number;
  readonly jackalopeSpeedMps: number;
}

function overlapsAnySpan(
  startS: number,
  endS: number,
  spans: readonly BlockedSpanLike[],
  padM = 8,
): boolean {
  for (let i = 0; i < spans.length; i++) {
    const w = spans[i]!;
    if (startS <= w.endS + padM && endS >= w.startS - padM) {
      return true;
    }
  }
  return false;
}

/**
 * Selects 1-2 non-overlapping 60-120 m terrain-coupled micro-setpieces anchored to real
 * curvature apexes, validated jump crests, crevasses, delivery cabins, and wide corridors.
 */
export function planSegmentMicroSetpieces(
  segment: PacingSegmentLike,
  deliveryPositions: readonly number[],
  blockedWindows: readonly BlockedSpanLike[],
  preferredKind: MicroSetpieceKind | null,
  rng: SeededRng,
  envelope: CourierReachabilityEnvelope = DEFAULT_COURIER_REACHABILITY_ENVELOPE,
): PlannedMicroSetpiece[] {
  const minS = segment.fork.isForkChild ? 44 : 42;
  const maxS = segment.fork.hasFork
    ? Math.max(minS + 70, segment.fork.obstacleFreeStartS - 10)
    : Math.max(minS + 70, segment.length - 26);

  if (maxS - minS < 75) return [];

  const minSkier = envelope.minSkier;
  const maxSkier = envelope.maxSkier;
  const sameSkier = minSkier.id === maxSkier.id;
  const planned: PlannedMicroSetpiece[] = [];
  const usedSpans: BlockedSpanLike[] = [...blockedWindows];
  const frame = _approachFrameScratch;

  // Helper to build each of the 5 named terrain-coupled setpiece candidates
  const tryBuild = (kind: MicroSetpieceKind): PlannedMicroSetpiece | null => {
    if (kind === 'crevasse_vista_sprint') {
      if (segment.spine.pisteFeatureKind === 'crevasse') {
        const s0 = segment.spine.featureStartS;
        const s1 = segment.spine.featureEndS;
        const startS = clamp(s0 - 54, minS, Math.max(minS, s0 - 26));
        const endS = clamp(s1 + 44, startS + 68, maxS);
        if (endS - startS < 60) return null;
        const gapSpanM = Math.max(12, s1 - s0 - 4);
        const reach = validateJumpReachability(
          segment,
          Math.max(minS, s0 - 6),
          gapSpanM,
          'ski_ramp_steep',
          envelope,
        );
        return {
          kind,
          startS,
          endS,
          anchorS: s0,
          directionSign: segment.spine.featureOffsetX >= 0 ? 1 : -1,
          recommendedRampId: reach.recommendedRampId,
          requiredLandingClearanceM: reach.requiredClearanceM,
          badgerSpeedMps: reach.minSkierSpeedMps,
          jackalopeSpeedMps: reach.maxSkierSpeedMps,
        };
      }
      // Fallback when explicitly requested on non-crevasse beat: anchor on steepest straightaway sprint
      let bestS = -1;
      let bestScore = -Infinity;
      for (let s = minS + 40; s <= maxS - 50; s += 8) {
        const spanStart = s - 38;
        const spanEnd = s + 52;
        if (overlapsAnySpan(spanStart, spanEnd, usedSpans, 6)) continue;
        segment.sampleSpineFrame(s, frame);
        if (frame.dividerHalfWidth > 0.1 || Math.abs(frame.curvature) > 0.008) continue;
        const score = -frame.pitchRad - Math.abs(frame.curvature) * 18;
        if (score > bestScore) {
          bestScore = score;
          bestS = s;
        }
      }
      if (bestS < 0) return null;
      const bEst = estimateApproachSpeedMps(segment, bestS, minSkier);
      const jEst = sameSkier ? bEst : estimateApproachSpeedMps(segment, bestS, maxSkier);
      return {
        kind,
        startS: bestS - 38,
        endS: bestS + 52,
        anchorS: bestS,
        directionSign: rng.nextBool(0.5) ? 1 : -1,
        recommendedRampId: 'ski_ramp_standard',
        requiredLandingClearanceM: 32,
        badgerSpeedMps: bEst.speedMps,
        jackalopeSpeedMps: jEst.speedMps,
      };
    }

    if (kind === 'berm_apex_ribbon') {
      let bestApexS = -1;
      let bestScore = -Infinity;
      let bestSign: 1 | -1 = 1;
      for (let s = minS + 38; s <= maxS - 42; s += 4) {
        const startS = s - 38;
        const endS = s + 42;
        if (overlapsAnySpan(startS, endS, usedSpans, 6)) continue;
        segment.sampleSpineFrame(s, frame);
        if (frame.dividerHalfWidth > 0.1) continue;
        const absK = Math.abs(frame.curvature);
        if (absK < 0.0022) continue;
        const bermBonus = segment.spine.hasBankedBerms ? 0.004 : 0;
        const score = absK + bermBonus;
        if (score > bestScore) {
          bestScore = score;
          bestApexS = s;
          bestSign = frame.curvature >= 0 ? 1 : -1;
        }
      }
      if (bestApexS < 0) return null;
      const bEst = estimateApproachSpeedMps(segment, bestApexS, minSkier);
      const jEst = sameSkier ? bEst : estimateApproachSpeedMps(segment, bestApexS, maxSkier);
      return {
        kind,
        startS: bestApexS - 38,
        endS: bestApexS + 42,
        anchorS: bestApexS,
        directionSign: bestSign,
        recommendedRampId: 'ski_ramp_standard',
        requiredLandingClearanceM: 28,
        badgerSpeedMps: bEst.speedMps,
        jackalopeSpeedMps: jEst.speedMps,
      };
    }

    if (kind === 'slalom_kicker_combo') {
      let bestS = -1;
      let bestReach: JumpReachabilityResult | null = null;
      let bestScore = -Infinity;
      for (let s = minS + 52; s <= maxS - 56; s += 8) {
        const startS = s - 50;
        const endS = s + 52;
        if (overlapsAnySpan(startS, endS, usedSpans, 8)) continue;
        if (segment.isNearCrestPocket(s)) continue;
        segment.sampleSpineFrame(s, frame);
        if (frame.dividerHalfWidth > 0.1 || frame.halfWidth < 9.5) continue;
        const takeoffAbsK = Math.abs(frame.curvature);
        if (takeoffAbsK > 0.0115) continue;
        segment.sampleSpineFrame(Math.min(maxS, s + 15), frame);
        if (Math.abs(frame.curvature) > 0.0115) continue;
        segment.sampleSpineFrame(Math.min(maxS, s + 28), frame);
        if (Math.abs(frame.curvature) > 0.0115) continue;
        const reach = validateJumpReachability(segment, s, 0, 'ski_ramp_standard', envelope);
        if (!reach.reachableForTargetBand) continue;
        if (s + reach.requiredClearanceM > maxS) continue;
        // Prefer smooth downhill straightaways / mild rolls where target band couriers get crisp air
        const score = reach.minSkierRangeM - takeoffAbsK * 400;
        if (score > bestScore) {
          bestScore = score;
          bestS = s;
          bestReach = reach;
        }
      }
      if (bestS < 0 || !bestReach) return null;
      return {
        kind,
        startS: bestS - 50,
        endS: Math.min(maxS, bestS + Math.max(46, bestReach.requiredClearanceM)),
        anchorS: bestS,
        directionSign: segment.sampleSafeX(bestS) >= 0 ? 1 : -1,
        recommendedRampId: bestReach.recommendedRampId,
        requiredLandingClearanceM: bestReach.requiredClearanceM,
        badgerSpeedMps: bestReach.minSkierSpeedMps,
        jackalopeSpeedMps: bestReach.maxSkierSpeedMps,
      };
    }

    if (kind === 'twin_lane_cabin') {
      for (let i = 0; i < deliveryPositions.length; i++) {
        const delivS = deliveryPositions[i]!;
        const startS = delivS - 68;
        const endS = Math.min(maxS, delivS + 14);
        if (startS < minS || endS - startS < 64) continue;
        if (overlapsAnySpan(startS, delivS - 12, usedSpans, 4)) continue;
        segment.sampleSpineFrame(delivS - 28, frame);
        if (frame.halfWidth < 10.0) continue;
        const bEst = estimateApproachSpeedMps(segment, delivS - 28, minSkier);
        const jEst = sameSkier ? bEst : estimateApproachSpeedMps(segment, delivS - 28, maxSkier);
        return {
          kind,
          startS,
          endS,
          anchorS: delivS,
          directionSign: segment.sampleSafeX(delivS) >= 0 ? -1 : 1,
          recommendedRampId: 'ski_ramp_gentle',
          requiredLandingClearanceM: 26,
          badgerSpeedMps: bEst.speedMps,
          jackalopeSpeedMps: jEst.speedMps,
        };
      }
      return null;
    }

    // 'forest_slalom_weave'
    let bestStart = -1;
    let bestWidth = -Infinity;
    for (let s = minS + 10; s <= maxS - 94; s += 10) {
      const startS = s;
      const endS = s + 92;
      if (overlapsAnySpan(startS, endS, usedSpans, 8)) continue;
      segment.sampleSpineFrame(s + 46, frame);
      if (frame.dividerHalfWidth > 0.1 || frame.halfWidth < 10.2) continue;
      if (frame.halfWidth > bestWidth) {
        bestWidth = frame.halfWidth;
        bestStart = startS;
      }
    }
    if (bestStart < 0) return null;
    const anchorS = bestStart + 46;
    const bEst = estimateApproachSpeedMps(segment, anchorS, minSkier);
    const jEst = sameSkier ? bEst : estimateApproachSpeedMps(segment, anchorS, maxSkier);
    return {
      kind,
      startS: bestStart,
      endS: bestStart + 92,
      anchorS,
      directionSign: rng.nextBool(0.5) ? 1 : -1,
      recommendedRampId: 'ski_ramp_standard',
      requiredLandingClearanceM: 28,
      badgerSpeedMps: bEst.speedMps,
      jackalopeSpeedMps: jEst.speedMps,
    };
  };

  // Priority order: explicit chapter-arc preference first, crevasse vista on crevasse segments,
  // then rotated setpiece pool so all 5 micro-setpieces appear organically across a run.
  const allKinds: readonly MicroSetpieceKind[] = [
    'berm_apex_ribbon',
    'slalom_kicker_combo',
    'twin_lane_cabin',
    'forest_slalom_weave',
    'crevasse_vista_sprint',
  ];
  const ordered: MicroSetpieceKind[] = [];
  if (preferredKind !== null) {
    ordered.push(preferredKind);
  }
  if (segment.spine.pisteFeatureKind === 'crevasse' && !ordered.includes('crevasse_vista_sprint')) {
    ordered.push('crevasse_vista_sprint');
  }
  const offset = rng.nextInt(0, allKinds.length);
  for (let i = 0; i < allKinds.length; i++) {
    const k = allKinds[(offset + i) % allKinds.length]!;
    if (!ordered.includes(k)) {
      ordered.push(k);
    }
  }

  const maxSetpieces = segment.length >= 460 ? 2 : 1;
  for (let i = 0; i < ordered.length && planned.length < maxSetpieces; i++) {
    const built = tryBuild(ordered[i]!);
    if (built === null) continue;
    if (
      built.kind !== 'crevasse_vista_sprint' &&
      overlapsAnySpan(built.startS, built.endS, planned, 14)
    ) {
      continue;
    }
    planned.push(built);
    usedSpans.push({ startS: built.startS, endS: built.endS });
  }

  return planned;
}

// ---------------------------------------------------------------------------
// B5: Kishōtenketsu Chapter-Arc Beat Resolution & Combined Layout Budget
// ---------------------------------------------------------------------------

/**
 * Resolves the chapter beat for `depth` across a chapter's full `treeDepth` by normalized progress:
 * - `depth === 1` -> opening `Ki` beat (`beats[0]`)
 * - `depth === treeDepth` -> closing `Ketsu` beat (`beats[beats.length - 1]`)
 * - intermediate depths `2..treeDepth-1` -> linearly mapped across interior `Shō`/`Ten` beats.
 * When `treeDepth` is omitted, performs direct `b.depth === depth` lookup.
 */
export function resolveChapterBeatForDepth(
  beats: readonly ChapterBeatSpec[] | undefined,
  depth: number,
  treeDepth?: number,
): ChapterBeatSpec | null {
  if (!beats || beats.length === 0 || depth <= 0) return null;
  if (treeDepth === undefined || !Number.isFinite(treeDepth) || treeDepth <= 0) {
    for (let i = 0; i < beats.length; i++) {
      const b = beats[i]!;
      if (b.depth === depth) return b;
    }
    return null;
  }

  const total = Math.max(1, Math.round(treeDepth));
  if (depth > total) return null;
  if (beats.length === 1) return beats[0]!;
  if (depth === 1) return beats[0]!;
  if (depth === total) return beats[beats.length - 1]!;

  if (beats.length === 2) {
    const u = (depth - 1) / Math.max(1, total - 1);
    return u < 0.5 ? beats[0]! : beats[1]!;
  }

  const midCount = beats.length - 2;
  const interiorSpan = Math.max(1, total - 2);
  const t = (depth - 2) / interiorSpan;
  const midIdx = clamp(Math.floor(t * midCount), 0, midCount - 1);
  return beats[1 + midIdx]!;
}

export interface ComposedSegmentBudget {
  readonly pitchScaleMult: number;
  readonly curveStrengthMult: number;
  readonly rampChanceMult: number;
  readonly preferSteepRamps: boolean;
  readonly slalomGateChanceMult: number;
  readonly presentDensityMult: number;
  readonly presentTierShift: number;
  readonly obstacleSpacingMult: number;
  readonly deliveryCadenceMult: number;
}

export function composeSegmentBudget(
  contract: ForkContractInfo | null | undefined,
  beat: ChapterBeatSpec | null | undefined,
  stageBasePitchDeg?: number,
): ComposedSegmentBudget {
  const cb = getForkContractBudget(contract);
  const isSteepStage =
    stageBasePitchDeg !== undefined &&
    Number.isFinite(stageBasePitchDeg) &&
    stageBasePitchDeg >= 24;
  // Cap pitch boosts on already-steep stages (>= 24 deg, e.g. icy-black / blizzard-ridge)
  // so express_cut & chapter beats never pile onto steep chutes and cause blind-crest sightline drops.
  const contractPitchMult =
    isSteepStage && cb.pitchScaleMult > 1.0
      ? contract?.kind === 'express_cut'
        ? 0.98
        : 1.0
      : cb.pitchScaleMult;
  const beatPitchMult =
    isSteepStage && (beat?.pitchScaleMult ?? 1.0) > 1.0 ? 1.0 : (beat?.pitchScaleMult ?? 1.0);
  const maxPitchMult = isSteepStage ? 1.0 : 1.05;

  return {
    pitchScaleMult: clamp(contractPitchMult * beatPitchMult, 0.82, maxPitchMult),
    curveStrengthMult: clamp(cb.curveStrengthMult, 0.7, 1.15),
    rampChanceMult: clamp(cb.rampChanceMult * (beat?.rampChanceMult ?? 1.0), 0.3, 2.5),
    preferSteepRamps: cb.preferSteepRamps,
    slalomGateChanceMult: clamp(cb.slalomGateChanceMult, 0.5, 1.25),
    presentDensityMult: clamp(cb.presentDensityMult * (beat?.presentDensityMult ?? 1.0), 0.5, 1.15),
    presentTierShift: cb.presentTierShift,
    obstacleSpacingMult: clamp(cb.obstacleSpacingMult * (beat?.obstacleSpacingMult ?? 1.0), 0.75, 2.2),
    deliveryCadenceMult: clamp(cb.deliveryCadenceMult * (beat?.deliveryCadenceMult ?? 1.0), 0.8, 1.2),
  };
}
