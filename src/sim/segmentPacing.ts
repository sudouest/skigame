/**
 * Unified Segment Pacing & Reachability (pure headless, zero DOM / zero Three.js):
 * - Immutable `SegmentPacingPlan` context carrier threaded from TrailWindow -> TrailSpine -> TrailSegment -> LayoutEngine.
 * - Deterministic Tier-1 shuffle-bag cooldown ring (length 2).
 * - Uniform lightweight `ChapterPhase` arc (`opening -> escalation -> climax -> finale`) across all 12 chapters.
 * - Unified `SegmentRhythmPlan` merging 2-zone blueprints, delivery vista anchoring, RelaxVista, and O(1) PeakFade cushions.
 * - Non-contradictory Fork Contracts (`big_air`, `safe_breather`, `express_cut`).
 * - Analytical "fake player" speed/ballistic reachability estimator & 5 terrain-coupled micro-setpieces.
 */
import { clamp, degToRad, radToDeg } from '../core/math';
import type { SeededRng } from '../core/rng';
import {
  DEFAULT_COURIER_REACHABILITY_ENVELOPE,
  type CourierReachabilityEnvelope,
} from '../content/campaignLevels';
import { SKI_FEEL_TUNING } from '../content/gameplayTuning';
import { getRampDef, getRampDefByTier } from '../content/hazards';
import { promotePresentDefId } from '../content/presents';
export { promotePresentDefId };
import {
  classifyForkPair,
  evaluateStageDifficultyScore,
  type ForkDifficultyRole,
  type ForkPairDifficulty,
} from '../content/stageDifficulty';
import type {
  ChapterPhase,
  ForkContractInfo,
  ForkContractKind,
  MacroFeatureKind,
  MicroSetpieceKind,
  RampDef,
  RampTier,
  SkierDef,
  StageDef,
} from '../content/types';
import { createSpineFrameOut, type SpineFrameOut } from './contracts';
import {
  AIR_DRAG_LINEAR,
  AIR_DRAG_QUADRATIC,
  computeRampLaunchPitchRad,
} from './skiPhysics';

// ---------------------------------------------------------------------------
// Immutable Segment Pacing Context Carrier
// ---------------------------------------------------------------------------

export interface SegmentPacingPlan {
  readonly forkContract: ForkContractInfo | null;
  readonly forkDifficultyRole: ForkDifficultyRole;
  readonly chapterPhase: ChapterPhase | null;
  readonly courierEnvelope: CourierReachabilityEnvelope;
  readonly tier1CooldownHistory: readonly MacroFeatureKind[];
}

export const NEUTRAL_SEGMENT_PACING_PLAN: SegmentPacingPlan = {
  forkContract: null,
  forkDifficultyRole: 'neutral',
  chapterPhase: null,
  courierEnvelope: DEFAULT_COURIER_REACHABILITY_ENVELOPE,
  tier1CooldownHistory: [],
};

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
// Tier-1 Shuffle-Bag Cooldown Ring (Length 2)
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

  const filterWith = (
    blockedA: MacroFeatureKind | null,
    blockedB: MacroFeatureKind | null,
  ): MacroFeatureWeightSet => ({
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

  if (recentTier1.length >= 2) {
    const immediateFiltered = filterWith(recentTier1[0] ?? null, null);
    if (sumOf(immediateFiltered) > 0) {
      return immediateFiltered;
    }
  }

  return weights;
}

// ---------------------------------------------------------------------------
// Uniform Lightweight ChapterPhase Arc (all 12 campaign chapters)
// ---------------------------------------------------------------------------

export interface ChapterPhaseProfile {
  readonly obstacleSpacingMult: number;
  readonly rampChanceMult: number;
  readonly deliveryCadenceMult: number;
  readonly preferredSetpiece: MicroSetpieceKind | null;
  readonly highlightCrevasseBranch: boolean;
}

const PHASE_PROFILES: Readonly<Record<ChapterPhase, ChapterPhaseProfile>> = {
  opening: {
    obstacleSpacingMult: 1.1,
    rampChanceMult: 1.0,
    deliveryCadenceMult: 0.95,
    preferredSetpiece: null,
    highlightCrevasseBranch: false,
  },
  escalation: {
    obstacleSpacingMult: 1.0,
    rampChanceMult: 1.0,
    deliveryCadenceMult: 1.0,
    preferredSetpiece: null,
    highlightCrevasseBranch: false,
  },
  climax: {
    obstacleSpacingMult: 1.0,
    rampChanceMult: 1.08,
    deliveryCadenceMult: 1.0,
    preferredSetpiece: null,
    highlightCrevasseBranch: true,
  },
  finale: {
    obstacleSpacingMult: 1.15,
    rampChanceMult: 1.3,
    deliveryCadenceMult: 0.9,
    preferredSetpiece: 'slalom_kicker_combo',
    highlightCrevasseBranch: false,
  },
};

const NEUTRAL_PHASE_PROFILE: ChapterPhaseProfile = {
  obstacleSpacingMult: 1.0,
  rampChanceMult: 1.0,
  deliveryCadenceMult: 1.0,
  preferredSetpiece: null,
  highlightCrevasseBranch: false,
};

/**
 * Resolves the uniform `ChapterPhase` for playable depth `depth` in a campaign tree of `treeDepth`.
 * Returns `null` in Endless mode or outside `[1..treeDepth]`.
 */
export function resolveChapterPhase(
  depth: number,
  treeDepth: number | undefined,
): ChapterPhase | null {
  if (treeDepth === undefined || !Number.isFinite(treeDepth) || treeDepth <= 0 || depth <= 0) {
    return null;
  }
  const total = Math.max(1, Math.round(treeDepth));
  if (depth > total) return null;
  if (depth === 1) return 'opening';
  if (depth === total) return 'finale';
  if (total >= 4 && depth === total - 1) return 'climax';
  return 'escalation';
}

export function getChapterPhaseProfile(
  phase: ChapterPhase | null | undefined,
): ChapterPhaseProfile {
  return phase ? PHASE_PROFILES[phase] : NEUTRAL_PHASE_PROFILE;
}

// ---------------------------------------------------------------------------
// Unified SegmentRhythmPlan (2-Zone Blueprint + RelaxVista + O(1) PeakFade Cushions)
// ---------------------------------------------------------------------------

export type RhythmPhaseState = 'BuildUp' | 'SustainPeak' | 'PeakFade' | 'RelaxVista';

export type ZoneBeatKind =
  | 'macro_feature'
  | 'slalom_flow'
  | 'kicker_run'
  | 'vista_breather'
  | 'complementary_weave';

export interface RhythmSpan {
  readonly startS: number;
  readonly endS: number;
}

export interface RhythmPeakFadeCushion {
  readonly startS: number;
  readonly endS: number;
  readonly source: 'crevasse' | 'steep_ramp';
}

export interface SegmentRhythmPlan {
  readonly segmentId: number;
  readonly lengthM: number;
  readonly twoZoneEnabled: boolean;
  readonly hasParallelSpur: boolean;
  readonly zoneA: RhythmSpan;
  readonly deliveryTransition: RhythmSpan;
  readonly zoneB: RhythmSpan;
  readonly zoneAKind: ZoneBeatKind;
  readonly zoneBKind: ZoneBeatKind;
  readonly transitionDeliveryS: number;
  readonly tailDeliveryS: number | null;
  readonly peakFadeLenM: number;
  readonly relaxVistaLenM: number;
  readonly sustainPeakSpan: RhythmSpan;
  readonly relaxVista: RhythmSpan;
  readonly relaxVistaSource: 'delivery' | 'fork';
  readonly peakFadeCushions: RhythmPeakFadeCushion[];
}

/**
 * Builds the single unified rhythm timeline for a segment:
 * - 2-zone structure (`Zone A [45..220 m] -> Delivery/Vista Transition [240..310 m] -> Zone B [320..520 m]`)
 * - Pre-fork / pre-delivery sunlit `RelaxVista` breather (`180-220 m` scaled by band approach speed)
 * - Overlay `peakFadeCushions` (`100-130 m` strictly lethal-free landing buffers, appended in O(1) via `addPeakFadeCushion`)
 */
export function createSegmentRhythmPlan(
  segment: Pick<PacingSegmentLike, 'id' | 'length' | 'spine' | 'fork' | 'sideSpurs'>,
  approachSpeedMps: number,
  crevasseRange: BlockedSpanLike | null,
  deliveryAnchorS?: number | null,
): SegmentRhythmPlan {
  const len = Math.max(60, segment.length);
  const speed = clamp(approachSpeedMps, 16, 42.5);
  const peakFadeLenM = clamp(Math.round(speed * 4.8), 100, 130);
  const relaxVistaLenM = clamp(Math.round(speed * 8.2), 180, 220);
  const maxContentS = segment.fork.hasFork
    ? Math.max(120, segment.fork.obstacleFreeStartS - 5)
    : Math.max(120, len - 20);
  const hasParallelSpur = segment.sideSpurs.length > 0;

  let twoZoneEnabled = false;
  let zoneA: RhythmSpan;
  let deliveryTransition: RhythmSpan;
  let zoneB: RhythmSpan;
  let zoneAKind: ZoneBeatKind;
  let zoneBKind: ZoneBeatKind;
  let transitionDeliveryS: number;
  let tailDeliveryS: number | null;

  if (len < 420) {
    zoneA = { startS: 30, endS: Math.min(len * 0.5, maxContentS) };
    deliveryTransition = { startS: len * 0.5, endS: Math.min(len * 0.65, maxContentS) };
    zoneB = { startS: len * 0.65, endS: maxContentS };
    zoneAKind = 'slalom_flow';
    zoneBKind = 'vista_breather';
    transitionDeliveryS = clamp(len * 0.52, 40, maxContentS);
    tailDeliveryS = null;
  } else {
    twoZoneEnabled = true;
    const zoneAStart = 45;
    const zoneAEnd = Math.min(220, Math.round(len * 0.4));
    const transStart = Math.max(zoneAEnd + 16, 240);
    const transEnd = Math.min(310, Math.max(transStart + 45, maxContentS - 95));
    const zoneBStart = Math.max(transEnd + 10, 320);
    const zoneBEnd = Math.min(520, maxContentS);

    const hasZoneAMacro =
      segment.spine.pisteFeatureKind === 'crevasse' ||
      segment.spine.pisteFeatureKind === 'halfpipe' ||
      segment.spine.divider !== null;

    zoneAKind = hasZoneAMacro ? 'macro_feature' : 'slalom_flow';
    zoneBKind = hasParallelSpur
      ? 'complementary_weave'
      : zoneAKind === 'macro_feature'
        ? 'slalom_flow'
        : 'kicker_run';
    transitionDeliveryS = clamp(0.5 * (transStart + transEnd), 245, Math.min(305, maxContentS));
    const tailCandidateS = transitionDeliveryS + 185;
    tailDeliveryS =
      len - transitionDeliveryS > 195 && tailCandidateS <= maxContentS
        ? clamp(tailCandidateS, zoneBStart + 60, maxContentS)
        : null;
    zoneA = { startS: zoneAStart, endS: zoneAEnd };
    deliveryTransition = { startS: transStart, endS: transEnd };
    zoneB = { startS: zoneBStart, endS: zoneBEnd };
  }

  const vistaAnchorS = segment.fork.hasFork
    ? len
    : deliveryAnchorS !== undefined && deliveryAnchorS !== null && deliveryAnchorS >= 220
      ? deliveryAnchorS
      : len;
  const relaxStartS = clamp(vistaAnchorS - relaxVistaLenM, Math.round(len * 0.45), len);
  const relaxVista: RhythmSpan = { startS: relaxStartS, endS: vistaAnchorS };
  const relaxVistaSource: 'delivery' | 'fork' = segment.fork.hasFork ? 'fork' : 'delivery';

  let sustainStartS: number;
  let sustainEndS: number;
  if (crevasseRange !== null) {
    sustainStartS = clamp(crevasseRange.startS - 18, 45, len * 0.35);
    sustainEndS = clamp(crevasseRange.endS, sustainStartS + 20, Math.max(sustainStartS + 20, len * 0.55));
  } else {
    sustainStartS = clamp(Math.round(len * 0.22), 45, 140);
    sustainEndS = clamp(
      Math.round(len * 0.46),
      sustainStartS + 40,
      Math.max(sustainStartS + 40, relaxStartS),
    );
  }
  const sustainPeakSpan: RhythmSpan = { startS: sustainStartS, endS: sustainEndS };

  const peakFadeCushions: RhythmPeakFadeCushion[] = [];
  const plan: SegmentRhythmPlan = {
    segmentId: segment.id,
    lengthM: len,
    twoZoneEnabled,
    hasParallelSpur,
    zoneA,
    deliveryTransition,
    zoneB,
    zoneAKind,
    zoneBKind,
    transitionDeliveryS,
    tailDeliveryS,
    peakFadeLenM,
    relaxVistaLenM,
    sustainPeakSpan,
    relaxVista,
    relaxVistaSource,
    peakFadeCushions,
  };

  if (crevasseRange !== null) {
    addPeakFadeCushion(plan, crevasseRange.endS, 'crevasse');
  }

  return plan;
}

/**
 * O(1) appends a full speed-scaled `PeakFade` lethal-hazard-free cushion anchored at a
 * crevasse or steep-ramp landing without rebuilding the segment rhythm plan or clamping
 * against `relaxVista`.
 */
export function addPeakFadeCushion(
  plan: SegmentRhythmPlan,
  landingStartS: number,
  source: 'crevasse' | 'steep_ramp',
): void {
  const startS = clamp(landingStartS, 0, plan.lengthM);
  const endS = clamp(startS + plan.peakFadeLenM, startS, plan.lengthM);
  if (endS > startS) {
    plan.peakFadeCushions.push({ startS, endS, source });
  }
}

export function sampleRhythmStateAtS(
  plan: SegmentRhythmPlan | null | undefined,
  s: number,
): RhythmPhaseState {
  if (!plan) return 'BuildUp';
  for (let i = 0; i < plan.peakFadeCushions.length; i++) {
    const c = plan.peakFadeCushions[i]!;
    if (s >= c.startS && s <= c.endS) return 'PeakFade';
  }
  if (s >= plan.relaxVista.startS && s <= plan.relaxVista.endS) {
    return 'RelaxVista';
  }
  if (s >= plan.sustainPeakSpan.startS && s <= plan.sustainPeakSpan.endS) {
    return 'SustainPeak';
  }
  return 'BuildUp';
}

export function isLethalHazardForbiddenByRhythm(
  plan: SegmentRhythmPlan | null | undefined,
  s: number,
): boolean {
  if (!plan) return false;
  for (let i = 0; i < plan.peakFadeCushions.length; i++) {
    const c = plan.peakFadeCushions[i]!;
    if (s >= c.startS && s <= c.endS) return true;
  }
  return false;
}

/**
 * Returns the single non-stacked obstacle spacing multiplier from the unified rhythm plan.
 */
export function getRhythmObstacleSpacingMult(
  plan: SegmentRhythmPlan | null | undefined,
  s: number,
): number {
  if (!plan) return 1.0;
  for (let i = 0; i < plan.peakFadeCushions.length; i++) {
    const c = plan.peakFadeCushions[i]!;
    if (s >= c.startS && s <= c.endS) return 1.55;
  }
  if (
    (plan.twoZoneEnabled &&
      s >= plan.deliveryTransition.startS &&
      s <= plan.deliveryTransition.endS) ||
    (s >= plan.relaxVista.startS && s <= plan.relaxVista.endS)
  ) {
    return 1.25;
  }
  if (
    plan.twoZoneEnabled &&
    plan.hasParallelSpur &&
    s >= plan.zoneB.startS &&
    s <= plan.zoneB.endS
  ) {
    return 1.15;
  }
  if (s >= plan.sustainPeakSpan.startS && s <= plan.sustainPeakSpan.endS) {
    return 0.82;
  }
  return 1.0;
}

// ---------------------------------------------------------------------------
// Non-Contradictory Telegraphed Fork Contracts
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
  readonly curveStrengthMult: number;
  readonly rampChanceMult: number;
  readonly preferSteepRamps: boolean;
  readonly slalomGateChanceMult: number;
  readonly speedPatchChanceMult: number;
  readonly obstacleSpacingMult: number;
  readonly deliveryCadenceMult: number;
  readonly preferredSetpiece: MicroSetpieceKind | null;
}

const CONTRACT_BUDGETS: Readonly<Record<ForkContractKind, ForkContractBudget>> = {
  big_air: {
    curveStrengthMult: 0.96,
    rampChanceMult: 1.75,
    preferSteepRamps: true,
    slalomGateChanceMult: 1.1,
    speedPatchChanceMult: 1.0,
    obstacleSpacingMult: 1.0,
    deliveryCadenceMult: 0.98,
    preferredSetpiece: 'slalom_kicker_combo',
  },
  safe_breather: {
    curveStrengthMult: 0.92,
    rampChanceMult: 0.65,
    preferSteepRamps: false,
    slalomGateChanceMult: 0.85,
    speedPatchChanceMult: 1.0,
    obstacleSpacingMult: 1.3,
    deliveryCadenceMult: 0.88,
    preferredSetpiece: null,
  },
  express_cut: {
    curveStrengthMult: 0.82,
    rampChanceMult: 1.15,
    preferSteepRamps: false,
    slalomGateChanceMult: 1.1,
    speedPatchChanceMult: 1.5,
    obstacleSpacingMult: 1.12,
    deliveryCadenceMult: 1.0,
    preferredSetpiece: null,
  },
};

const NEUTRAL_CONTRACT_BUDGET: ForkContractBudget = {
  curveStrengthMult: 1.0,
  rampChanceMult: 1.0,
  preferSteepRamps: false,
  slalomGateChanceMult: 1.0,
  speedPatchChanceMult: 1.0,
  obstacleSpacingMult: 1.0,
  deliveryCadenceMult: 1.0,
  preferredSetpiece: null,
};

export function getForkContractInfo(kind: ForkContractKind): ForkContractInfo {
  return FORK_CONTRACT_CATALOG[kind];
}

export function getForkContractBudget(
  contract: ForkContractInfo | null | undefined,
): ForkContractBudget {
  return contract ? CONTRACT_BUDGETS[contract.kind] : NEUTRAL_CONTRACT_BUDGET;
}

/**
 * Enforces non-contradictory fork-contract eligibility:
 * - `safe_breather` is forbidden on `'harder'` and guaranteed-crevasse branches.
 * - `express_cut` is forbidden on `tightTurns` and guaranteed-crevasse stages.
 * - `big_air` is always eligible.
 */
export function isForkContractAllowedForBranch(
  kind: ForkContractKind,
  stage: StageDef,
  role: ForkDifficultyRole,
): boolean {
  const isGuaranteedCrevasse = (stage.terrainFeatures?.macroFeatureWeights?.crevasse ?? 0) >= 0.99;
  if (kind === 'safe_breather') {
    return role !== 'harder' && !isGuaranteedCrevasse;
  }
  if (kind === 'express_cut') {
    return stage.terrain.tightTurns === undefined && !isGuaranteedCrevasse;
  }
  return true;
}

function stageRiskScore(stage: StageDef): number {
  return evaluateStageDifficultyScore(stage);
}

function resolveAllowedKind(
  candidate: ForkContractKind | null,
  stage: StageDef,
  role: ForkDifficultyRole,
  otherKind: ForkContractKind | null,
  rng: SeededRng,
): ForkContractKind | null {
  if (candidate === null) return null;
  if (candidate !== otherKind && isForkContractAllowedForBranch(candidate, stage, role)) {
    return candidate;
  }
  const alternates: ForkContractKind[] = [];
  if (candidate === 'express_cut') {
    alternates.push('big_air');
  } else if (candidate === 'safe_breather') {
    return null;
  }
  for (let i = 0; i < alternates.length; i++) {
    const alt = alternates[i]!;
    if (alt !== otherKind && isForkContractAllowedForBranch(alt, stage, role)) {
      return alt;
    }
  }
  if (candidate !== otherKind && !isForkContractAllowedForBranch(candidate, stage, role)) {
    return rng.nextBool(0.5) && 'big_air' !== otherKind ? 'big_air' : null;
  }
  return null;
}

/**
 * Assigns optional Left vs. Right `ForkContractInfo` contracts for a 2-way fork so unflavored
 * (`null`) branches stay common (~45–60% of branches), flavored emblems never contradict stage
 * identity or difficulty role, and whenever both sides are non-null `left.kind !== right.kind`.
 */
export function assignForkContracts(
  leftStage: StageDef,
  rightStage: StageDef,
  rng: SeededRng,
  pairDifficulty?: ForkPairDifficulty,
): { readonly left: ForkContractInfo | null; readonly right: ForkContractInfo | null } {
  const pair = pairDifficulty ?? classifyForkPair(leftStage, rightStage);
  const leftRisk = stageRiskScore(leftStage);
  const rightRisk = stageRiskScore(rightStage);
  const leftIntense = leftStage.pacingRole === 'intense' || leftStage.difficulty === 'black';
  const rightIntense = rightStage.pacingRole === 'intense' || rightStage.difficulty === 'black';

  let leftKind: ForkContractKind | null = null;
  let rightKind: ForkContractKind | null = null;
  const roll = rng.next();

  if (leftIntense !== rightIntense) {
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
    leftKind = null;
    rightKind = null;
  } else if (roll < 0.85) {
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
    const swap = rng.nextBool(0.5);
    leftKind = swap ? 'express_cut' : 'big_air';
    rightKind = swap ? 'big_air' : 'express_cut';
  } else {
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

  leftKind = resolveAllowedKind(leftKind, leftStage, pair.left, null, rng);
  rightKind = resolveAllowedKind(rightKind, rightStage, pair.right, leftKind, rng);

  if (leftKind !== null && rightKind !== null && leftKind === rightKind) {
    rightKind = null;
  }

  return {
    left: leftKind ? FORK_CONTRACT_CATALOG[leftKind] : null,
    right: rightKind ? FORK_CONTRACT_CATALOG[rightKind] : null,
  };
}

// ---------------------------------------------------------------------------
// Composed Segment Pacing Budget (no slope-pitch or present-economy overrides)
// ---------------------------------------------------------------------------

export interface ComposedSegmentBudget {
  readonly curveStrengthMult: number;
  readonly rampChanceMult: number;
  readonly preferSteepRamps: boolean;
  readonly slalomGateChanceMult: number;
  readonly speedPatchChanceMult: number;
  readonly obstacleSpacingMult: number;
  readonly deliveryCadenceMult: number;
  readonly preferredSetpiece: MicroSetpieceKind | null;
}

export function composeSegmentBudget(
  contract: ForkContractInfo | null | undefined,
  chapterPhase: ChapterPhase | null | undefined,
): ComposedSegmentBudget {
  const cb = getForkContractBudget(contract);
  const pp = getChapterPhaseProfile(chapterPhase);

  return {
    curveStrengthMult: clamp(cb.curveStrengthMult, 0.7, 1.15),
    rampChanceMult: clamp(cb.rampChanceMult * pp.rampChanceMult, 0.3, 2.5),
    preferSteepRamps: cb.preferSteepRamps,
    slalomGateChanceMult: clamp(cb.slalomGateChanceMult, 0.5, 1.25),
    speedPatchChanceMult: clamp(cb.speedPatchChanceMult, 0.5, 2.0),
    obstacleSpacingMult: clamp(cb.obstacleSpacingMult * pp.obstacleSpacingMult, 0.75, 2.0),
    deliveryCadenceMult: clamp(cb.deliveryCadenceMult * pp.deliveryCadenceMult, 0.8, 1.2),
    preferredSetpiece: cb.preferredSetpiece ?? pp.preferredSetpiece,
  };
}

// ---------------------------------------------------------------------------
// Analytical "Fake Player" Speed Estimator & 5 Terrain-Coupled Micro-Setpieces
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
  let v = clamp(
    0.65 * initEq + 0.35 * Math.min(maxSpeed, 14.0 + radToDeg(initDownhill) * 0.55),
    minSpeed,
    maxSpeed,
  );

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
  const steepDef = getRampDefByTier('steep');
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
  readonly requiredClearanceM: number;
  readonly recommendedRampId: string;
}

const FALLBACK_RAMP_TIERS: readonly RampTier[] = ['standard', 'gentle', 'steep'];

/**
 * Validates kicker & crevasse jump reachability across the target courier envelope
 * (`envelope.minSkier` clears the gap; `envelope.maxSkier` sets landing runout clearance).
 * Defaults to `Badger..Jackalope` for Endless Slopes.
 */
export function validateJumpReachability(
  segment: Pick<PacingSegmentLike, 'length' | 'sampleSpineFrame'>,
  takeoffS: number,
  gapSpanM: number,
  rampId = getRampDefByTier('standard').id,
  envelope: CourierReachabilityEnvelope = DEFAULT_COURIER_REACHABILITY_ENVELOPE,
): JumpReachabilityResult {
  const minSkier = envelope.minSkier;
  const maxSkier = envelope.maxSkier;
  const sameSkier = minSkier.id === maxSkier.id;
  const minEst = estimateApproachSpeedMps(segment, takeoffS, minSkier);
  const maxEst = sameSkier ? minEst : estimateApproachSpeedMps(segment, takeoffS, maxSkier);

  let bestRampId = rampId;
  let bestMinRange = 0;
  let bestMaxRange = 0;
  let bestClearance = 30;
  let bestReachable = false;

  const maxLandingEndS = segment.length - 22;

  for (let i = 0; i <= FALLBACK_RAMP_TIERS.length; i++) {
    const def = i === 0 ? getRampDef(rampId) : getRampDefByTier(FALLBACK_RAMP_TIERS[i - 1]!);
    if (!def) continue;
    const cid = def.id;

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
    requiredClearanceM: bestClearance,
    recommendedRampId: bestRampId,
  };
}

export interface PlannedMicroSetpiece {
  readonly kind: MicroSetpieceKind;
  readonly startS: number;
  readonly endS: number;
  readonly anchorS: number;
  readonly directionSign: 1 | -1;
  readonly recommendedRampId: string;
  readonly requiredLandingClearanceM: number;
  readonly minSkierSpeedMps: number;
  readonly maxSkierSpeedMps: number;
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
  const overlapsDeliveryZone = (startS: number, endS: number, padM = 14): boolean => {
    for (let i = 0; i < deliveryPositions.length; i++) {
      const ds = deliveryPositions[i]!;
      if (ds >= startS - padM && ds <= endS + padM) return true;
    }
    return false;
  };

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
          getRampDefByTier('steep').id,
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
          minSkierSpeedMps: reach.minSkierSpeedMps,
          maxSkierSpeedMps: reach.maxSkierSpeedMps,
        };
      }
      let bestS = -1;
      let bestScore = -Infinity;
      for (let s = minS + 40; s <= maxS - 50; s += 8) {
        const spanStart = s - 38;
        const spanEnd = s + 52;
        if (overlapsAnySpan(spanStart, spanEnd, usedSpans, 6)) continue;
        if (overlapsDeliveryZone(s - 16, s + 16, 14)) continue;
        segment.sampleSpineFrame(s, frame);
        if (frame.dividerHalfWidth > 0.1 || Math.abs(frame.curvature) > 0.008) continue;
        const score = -frame.pitchRad - Math.abs(frame.curvature) * 18;
        if (score > bestScore) {
          bestScore = score;
          bestS = s;
        }
      }
      if (bestS < 0) return null;
      const minEst = estimateApproachSpeedMps(segment, bestS, minSkier);
      const maxEst = sameSkier ? minEst : estimateApproachSpeedMps(segment, bestS, maxSkier);
      return {
        kind,
        startS: bestS - 38,
        endS: bestS + 52,
        anchorS: bestS,
        directionSign: rng.nextBool(0.5) ? 1 : -1,
        recommendedRampId: getRampDefByTier('standard').id,
        requiredLandingClearanceM: 32,
        minSkierSpeedMps: minEst.speedMps,
        maxSkierSpeedMps: maxEst.speedMps,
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
        if (overlapsDeliveryZone(s - 16, s + 16, 14)) continue;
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
      const minEst = estimateApproachSpeedMps(segment, bestApexS, minSkier);
      const maxEst = sameSkier ? minEst : estimateApproachSpeedMps(segment, bestApexS, maxSkier);
      return {
        kind,
        startS: bestApexS - 38,
        endS: bestApexS + 42,
        anchorS: bestApexS,
        directionSign: bestSign,
        recommendedRampId: getRampDefByTier('standard').id,
        requiredLandingClearanceM: 28,
        minSkierSpeedMps: minEst.speedMps,
        maxSkierSpeedMps: maxEst.speedMps,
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
        if (overlapsDeliveryZone(s - 10, s + 38, 0)) continue;
        if (segment.isNearCrestPocket(s)) continue;
        segment.sampleSpineFrame(s, frame);
        if (frame.dividerHalfWidth > 0.1 || frame.halfWidth < 9.5) continue;
        const takeoffHw = frame.halfWidth;
        const takeoffK = frame.curvature;
        const takeoffAbsK = Math.abs(takeoffK);
        if (takeoffAbsK > 0.0115) continue;
        segment.sampleSpineFrame(Math.min(maxS, s + 15), frame);
        if (Math.abs(frame.curvature) > 0.0115) continue;
        segment.sampleSpineFrame(Math.min(maxS, s + 28), frame);
        if (Math.abs(frame.curvature) > 0.0115) continue;
        const reach = validateJumpReachability(
          segment,
          s,
          0,
          getRampDefByTier('standard').id,
          envelope,
        );
        if (!reach.reachableForTargetBand) continue;
        if (s + reach.requiredClearanceM > maxS) continue;
        const flightL = Math.min(48, Math.max(24, reach.requiredClearanceM));
        let maxAbsK = takeoffAbsK;
        let peakK = takeoffK;
        for (let ds = 8; ds <= flightL; ds += 8) {
          segment.sampleSpineFrame(Math.min(maxS, s + ds), frame);
          if (Math.abs(frame.curvature) > maxAbsK) {
            maxAbsK = Math.abs(frame.curvature);
            peakK = frame.curvature;
          }
        }
        const ballisticDriftM = 0.5 * maxAbsK * flightL * flightL;
        const outerArch =
          peakK < 0
            ? segment.stage.landscape.left.archetype
            : segment.stage.landscape.right.archetype;
        const maxSafeDriftM = outerArch === 'chasm' ? takeoffHw - 5.5 : takeoffHw - 4.0;
        if (ballisticDriftM > maxSafeDriftM) continue;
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
        minSkierSpeedMps: bestReach.minSkierSpeedMps,
        maxSkierSpeedMps: bestReach.maxSkierSpeedMps,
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
        const minEst = estimateApproachSpeedMps(segment, delivS - 28, minSkier);
        const maxEst = sameSkier ? minEst : estimateApproachSpeedMps(segment, delivS - 28, maxSkier);
        return {
          kind,
          startS,
          endS,
          anchorS: delivS,
          directionSign: segment.sampleSafeX(delivS) >= 0 ? -1 : 1,
          recommendedRampId: getRampDefByTier('gentle').id,
          requiredLandingClearanceM: 26,
          minSkierSpeedMps: minEst.speedMps,
          maxSkierSpeedMps: maxEst.speedMps,
        };
      }
      return null;
    }

    let bestStart = -1;
    let bestWidth = -Infinity;
    for (let s = minS + 10; s <= maxS - 94; s += 10) {
      const startS = s;
      const endS = s + 92;
      if (overlapsAnySpan(startS, endS, usedSpans, 8)) continue;
      if (overlapsDeliveryZone(s + 26, s + 64, 14)) continue;
      segment.sampleSpineFrame(s + 46, frame);
      if (frame.dividerHalfWidth > 0.1 || frame.halfWidth < 10.2) continue;
      if (frame.halfWidth > bestWidth) {
        bestWidth = frame.halfWidth;
        bestStart = startS;
      }
    }
    if (bestStart < 0) return null;
    const anchorS = bestStart + 46;
    const minEst = estimateApproachSpeedMps(segment, anchorS, minSkier);
    const maxEst = sameSkier ? minEst : estimateApproachSpeedMps(segment, anchorS, maxSkier);
    return {
      kind,
      startS: bestStart,
      endS: bestStart + 92,
      anchorS,
      directionSign: rng.nextBool(0.5) ? 1 : -1,
      recommendedRampId: getRampDefByTier('standard').id,
      requiredLandingClearanceM: 28,
      minSkierSpeedMps: minEst.speedMps,
      maxSkierSpeedMps: maxEst.speedMps,
    };
  };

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
