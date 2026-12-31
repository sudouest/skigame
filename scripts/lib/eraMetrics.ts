/**
 * Pure-Node PCG Expressive Range Analysis (ERA), AASHTO Blind-Crest Sightline Validator,
 * Swept-Corridor Pinch-Wall Detector, and Danesh Parameter Smoothness Analyzer.
 *
 * Strictly headless: zero Jolt WASM, zero Three.js, zero DOM, zero Math.random().
 */
import { clamp, degToRad, lerp, radToDeg, smoothstep } from '../../src/core/math';
import { SeededRng } from '../../src/core/rng';
import {
  CAMPAIGN_LEVELS,
  resolveCampaignClockLimitSec,
  type CampaignLevelDef,
} from '../../src/content/campaignLevels';
import {
  DEFAULT_SKIER_ID,
  getSkierDef,
  SKIER_FOX,
} from '../../src/content/characters';
import {
  PROGRESSIVE_DIFFICULTY_TUNING,
  SKI_FEEL_TUNING,
} from '../../src/content/gameplayTuning';
import { getPresentDef } from '../../src/content/presents';
import {
  getStageDef,
  STAGE_ORDER,
} from '../../src/content/stages';
import {
  DEFAULT_PACING_EXPERIMENT_MODE,
  type PacingExperimentMode,
  type SkierDef,
  type StageDef,
} from '../../src/content/types';
import { deriveCampaignLevelSeed } from '../../src/sim/campaignController';
import {
  createDeckSurfaceOut,
  createSpineFrameOut,
  createSpineProjectionOut,
  evaluateDeckSurfaceAt,
  MACRO_SPINE_QUERY_PAD_M,
  type CampaignTreeConfig,
  type DeckSurfaceOut,
  type SpineFrameOut,
  type SpineProjectionOut,
  type SpineView,
} from '../../src/sim/contracts';
import { isPointAtCrevasseCutout } from '../../src/sim/crevasseFissure';
import { EntityPools } from '../../src/sim/entityPools';
import { LayoutEngine, type LayoutBakeResult } from '../../src/sim/layoutEngine';
import { MountainField } from '../../src/sim/mountainField';
import type { TrailSegment } from '../../src/sim/trailSegment';
import {
  DEFAULT_FORK_PRUNE_DISTANCE_M,
  TrailWindow,
} from '../../src/sim/trailWindow';

// ---------------------------------------------------------------------------
// Public Constants
// ---------------------------------------------------------------------------

/** Typical CameraRig chase eye height above camera ground elevation (m). */
export const AASHTO_CAMERA_EYE_HEIGHT_M = 5.2;
/** Typical CameraRig chase trailing distance upstream behind the skier (m). */
export const AASHTO_CAMERA_UPSTREAM_M = 10.0;
/** Minimum acceptable uninterrupted visible reaction lead time (seconds). */
export const AASHTO_MIN_VISIBLE_LEAD_SEC = 0.85;
/** Renderer/content minimum fog visibility distance floor (m). */
export const MIN_FOG_CLAMP_M = 65.0;
/** Swept lateral skier+carve clearance envelope width along safeX (m). */
export const SWEPT_CORRIDOR_ENVELOPE_M = 3.2;
/** Longitudinal slop (m) within which two blockers act as a simultaneous lateral pinch. */
export const PINCH_LONGITUDINAL_SLOP_M = 2.0;
/** Default skier horizontal collider radius (m) from SkierDef.stats.collisionRadius. */
export const SKIER_COLLISION_RADIUS_M = SKIER_FOX.stats.collisionRadius;
/** Default Danesh smoothness symmetric perturbation fraction (+/-10%). */
export const DANESH_DEFAULT_PERTURB_FRAC = 0.10;
/** Absolute normalized elasticity threshold above which a parameter region is flagged unsmooth. */
export const DANESH_HIGH_SENSITIVITY_THRESHOLD = 3.0;

export const DANESH_KNOBS = [
  'pitchDeg',
  'halfWidth',
  'obstacleSpacingScale',
  'slalomGateChance',
  'rampChance',
] as const;

export type DaneshKnob = (typeof DANESH_KNOBS)[number];

export type SightlineTargetKind =
  | 'lethal_hazard'
  | 'crevasse_rim'
  | 'ramp_lip'
  | 'fork_apex';

export type EntitySpacingClass =
  | 'hazards'
  | 'lethalHazards'
  | 'presents'
  | 'ramps'
  | 'slalomGates'
  | 'deliveryZones';

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

export interface SightlineTarget {
  readonly id: string;
  readonly kind: SightlineTargetKind;
  readonly s: number;
  readonly x: number;
  readonly worldX: number;
  readonly worldY: number;
  readonly worldZ: number;
}

export interface SightlineSamplePose {
  readonly s: number;
  readonly camX: number;
  readonly camY: number;
  readonly camZ: number;
  readonly speedMps: number;
  readonly cumTimeSec: number;
}

export interface SightlineEvaluatorInput {
  readonly lengthM: number;
  readonly fogMaxDistM: number;
  readonly targets: readonly SightlineTarget[];
  /** Samples the camera eye pose & cumulative travel time at any arc-length s (including s < 0). */
  readonly sampleCameraAtSkierS: (skierS: number) => SightlineSamplePose;
  /** Evaluates authoritative terrain height Y at world XZ. */
  readonly evaluateTerrainHeight: (wx: number, wz: number) => number;
  readonly minVisibleLeadSec?: number;
  readonly rayStepM?: number;
}

export interface SightlineViolation {
  readonly segmentId: number;
  readonly stageId: string;
  readonly targetId: string;
  readonly targetKind: SightlineTargetKind;
  readonly targetS: number;
  readonly visibleLeadSec: number;
  readonly visibleDistM: number;
  readonly cruiseSpeedMps: number;
  readonly fogLimited: boolean;
}

export interface SightlineAnalysisResult {
  readonly targetCount: number;
  readonly visibleLeadSecSamples: readonly number[];
  readonly minVisibleLeadSec: number | null;
  readonly p5VisibleLeadSec: number | null;
  readonly medianVisibleLeadSec: number | null;
  readonly estimatedTransitSec: number;
  readonly violations: readonly SightlineViolation[];
  readonly violationsByKind: Readonly<Record<SightlineTargetKind, number>>;
}

export interface CorridorBlocker {
  readonly id: string;
  readonly kind: 'hazard' | 'structure';
  readonly s: number;
  readonly x: number;
  readonly halfWidthX: number;
  readonly halfDepthS: number;
  readonly worldX: number;
  readonly worldZ: number;
  readonly yawRad: number;
  readonly obbHalfWidth: number;
  readonly obbHalfDepth: number;
  readonly shape: 'circle' | 'obb';
  readonly height: number;
  readonly baseY: number;
}

export interface CorridorPresent {
  readonly id: string;
  readonly s: number;
  readonly x: number;
  readonly worldX: number;
  readonly worldY: number;
  readonly worldZ: number;
  readonly groundY: number;
  readonly pickupRadius: number;
  readonly isAerial: boolean;
}

export interface CorridorPinchInput {
  readonly segmentId: number;
  readonly stageId: string;
  readonly lengthM: number;
  readonly sampleHalfWidth: (s: number) => number;
  readonly sampleDividerHalfWidth: (s: number) => number;
  readonly sampleSafeX: (s: number) => number;
  readonly sampleTrackToWorld: (s: number, x: number, out: { x: number; z: number }) => void;
  readonly isUnbridgedCrevasseAt?: (wx: number, wz: number) => boolean;
  readonly blockers: readonly CorridorBlocker[];
  readonly presents: readonly CorridorPresent[];
  readonly envelopeWidthM?: number;
  readonly skierRadiusM?: number;
}

export interface PinchWallFinding {
  readonly segmentId: number;
  readonly stageId: string;
  readonly kind: 'safeX_envelope' | 'safeX_pinch_wall' | 'impassable_wall';
  readonly s: number;
  readonly gapM: number;
  readonly detail: string;
}

export interface UnreachablePresentFinding {
  readonly segmentId: number;
  readonly stageId: string;
  readonly presentId: string;
  readonly s: number;
  readonly x: number;
  readonly reason: 'outside_corridor' | 'unbridged_crevasse' | 'blocked_by_lethal';
}

export interface CorridorPinchAnalysisResult {
  readonly checkedBlockers: number;
  readonly checkedPresents: number;
  readonly minSafeXClearanceM: number | null;
  readonly safeXClearancesM: readonly number[];
  readonly minStraddlingGapM: number | null;
  readonly minCrossSectionMaxGapM: number;
  readonly navigableCorridorWidthFrac: number;
  readonly safeXEnvelopeViolations: number;
  readonly safeXPinchWalls: number;
  readonly impassableWalls: number;
  readonly unreachablePresents: number;
  readonly findings: readonly PinchWallFinding[];
  readonly unreachablePresentFindings: readonly UnreachablePresentFinding[];
}

export interface EntitySpacingSummary {
  readonly totalCount: number;
  readonly countPerKm: number;
  readonly gapSampleCount: number;
  readonly meanGapM: number | null;
  readonly p5GapM: number | null;
  readonly p95GapM: number | null;
  readonly gini: number;
}

export interface ForkContrastSummary {
  readonly forkCount: number;
  readonly distinctStageRate: number;
  readonly breatherVsIntenseRate: number;
  readonly meanDeltaHazardPerKm: number;
  readonly p95DeltaHazardPerKm: number;
  readonly meanDeltaPresentPerKm: number;
  readonly meanDeltaRewardPointsPerKm: number;
  readonly meanDeltaPitchDeg: number;
  readonly p95DeltaPitchDeg: number;
}

export interface FeatureFrequencySummary {
  readonly segmentCount: number;
  readonly tier1Frequencies: Readonly<Record<string, number>>;
  readonly sideSpurThemeFrequencies: Readonly<Record<string, number>>;
  readonly tier3BankedBermRate: number;
  readonly transitionCount: number;
  readonly tier1RepeatRate: number;
  readonly tier1NonNoneRepeatRate: number;
  readonly tier1MaxNonNoneStreak: number;
  readonly tier3BermRepeatRate: number;
}

export interface StageEraSummary {
  readonly stageId: string;
  readonly stageName: string;
  readonly seedsEvaluated: number;
  readonly segmentsEvaluated: number;
  readonly totalLengthKm: number;
  readonly meanSegmentLengthM: number;
  readonly meanPitchDeg: number;
  readonly meanHalfWidthM: number;
  readonly maxCurvatureRibbonRatio: number;
  readonly leniency: {
    readonly safeXClearanceMinM: number | null;
    readonly safeXClearanceP5M: number | null;
    readonly navigableCorridorWidthFrac: number;
    readonly minCrossSectionMaxGapM: number;
  };
  readonly linearity: {
    readonly curvatureIntegralPerKm: number;
    readonly meanSegmentCurvatureRad: number;
    readonly yawReversalsPerKm: number;
  };
  readonly spacing: Readonly<Record<EntitySpacingClass, EntitySpacingSummary>>;
  readonly creaturesPerKm: number;
  readonly features: FeatureFrequencySummary;
  readonly forkContrast: ForkContrastSummary;
  readonly sightlines: {
    readonly targetsChecked: number;
    readonly minVisibleLeadSec: number | null;
    readonly p5VisibleLeadSec: number | null;
    readonly medianVisibleLeadSec: number | null;
    readonly violationCount: number;
    readonly violationRate: number;
    readonly violationsByKind: Readonly<Record<SightlineTargetKind, number>>;
    readonly sampleViolations: readonly SightlineViolation[];
  };
  readonly pinchWalls: {
    readonly safeXEnvelopeViolations: number;
    readonly safeXPinchWalls: number;
    readonly impassableWalls: number;
    readonly unreachablePresents: number;
    readonly minStraddlingGapM: number | null;
    readonly sampleFindings: readonly PinchWallFinding[];
  };
}

export interface CampaignLevelEraSummary {
  readonly levelNumber: number;
  readonly levelId: string;
  readonly levelName: string;
  readonly band: CampaignLevelDef['band'];
  readonly treeDepth: number;
  readonly clockLimitSec: number;
  readonly recommendedSkierId: string;
  readonly seedsEvaluated: number;
  readonly playableSegmentsEvaluated: number;
  readonly meanCourseLengthM: number;
  readonly meanEstimatedCruiseTimeSec: number;
  readonly meanClockHeadroomSec: number;
  readonly meanPitchDeg: number;
  readonly meanHalfWidthM: number;
  readonly hazardsPerKm: number;
  readonly presentsPerKm: number;
  readonly deliveryZonesPerKm: number;
  readonly safeXClearanceMinM: number | null;
  readonly safeXClearanceP5M: number | null;
  readonly navigableCorridorWidthFrac: number;
  readonly sightlineMinLeadSec: number | null;
  readonly sightlineP5LeadSec: number | null;
  readonly sightlineViolations: number;
  readonly safeXEnvelopeViolations: number;
  readonly safeXPinchWalls: number;
  readonly impassableWalls: number;
  readonly unreachablePresents: number;
  readonly features: FeatureFrequencySummary;
  readonly forkContrast: ForkContrastSummary;
}

export interface DaneshMetricSensitivity {
  readonly metric: string;
  readonly baseline: number;
  readonly minusValue: number;
  readonly plusValue: number;
  readonly delta: number;
  readonly normalizedSensitivity: number;
  readonly highSensitivity: boolean;
}

export interface DaneshKnobSensitivity {
  readonly knob: DaneshKnob;
  readonly perturbFrac: number;
  readonly effectiveRelDelta: number;
  readonly maxAbsSensitivity: number;
  readonly highSensitivityCount: number;
  readonly metrics: readonly DaneshMetricSensitivity[];
}

export interface StageSmoothnessSummary {
  readonly stageId: string;
  readonly seedsEvaluated: number;
  readonly perturbFrac: number;
  readonly knobs: readonly DaneshKnobSensitivity[];
}

export interface EraReportOptions {
  readonly seeds: number;
  readonly stages?: readonly string[];
  readonly baseSeed?: number;
  readonly includeCampaign?: boolean;
  readonly includeSmoothness?: boolean;
  readonly smoothnessSeeds?: number;
  readonly campaignSeeds?: number;
  readonly smoothnessPerturbFrac?: number;
  readonly pacing?: PacingExperimentMode;
}

export interface EraReport {
  readonly generatedAtIso: string;
  readonly elapsedMs: number;
  readonly config: {
    readonly seeds: number;
    readonly baseSeed: number;
    readonly stages: readonly string[];
    readonly includeCampaign: boolean;
    readonly includeSmoothness: boolean;
    readonly smoothnessSeeds: number;
    readonly campaignSeeds: number;
    readonly pacing: PacingExperimentMode;
  };
  readonly stages: readonly StageEraSummary[];
  readonly campaign: readonly CampaignLevelEraSummary[];
  readonly smoothness: readonly StageSmoothnessSummary[];
}

// ---------------------------------------------------------------------------
// Dynamic Catalog Accessors (Zero Hardcoded Stage Lists)
// ---------------------------------------------------------------------------

export function getAvailableStageIds(): readonly string[] {
  return STAGE_ORDER;
}

export function getAvailableCampaignLevels(): readonly CampaignLevelDef[] {
  return CAMPAIGN_LEVELS;
}

// ---------------------------------------------------------------------------
// Pure Statistical & Math Helpers
// ---------------------------------------------------------------------------

/**
 * Computes linear-interpolated quantile `q` in `[0, 1]` on a pre-sorted ascending array.
 * Returns `null` when empty.
 */
export function computeQuantile(sortedAsc: readonly number[], q: number): number | null {
  const n = sortedAsc.length;
  if (n === 0) return null;
  if (n === 1) return sortedAsc[0]!;
  const qc = clamp(q, 0, 1);
  const pos = qc * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(n - 1, lo + 1);
  const frac = pos - lo;
  return sortedAsc[lo]! * (1 - frac) + sortedAsc[hi]! * frac;
}

/**
 * Computes the standard Gini inequality/clustering coefficient in `[0, 1]` over non-negative
 * inter-event spacing intervals (`0` = perfectly uniform, `-> 1` = severe clustering + dead zones).
 */
export function computeGiniCoefficient(values: readonly number[]): number {
  const filtered: number[] = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (Number.isFinite(v) && v >= 0) {
      filtered.push(v);
      sum += v;
    }
  }
  const n = filtered.length;
  if (n <= 1 || sum <= 1e-12) return 0;
  filtered.sort((a, b) => a - b);

  let weightedSum = 0;
  for (let i = 0; i < n; i++) {
    weightedSum += (2 * (i + 1) - n - 1) * filtered[i]!;
  }
  return clamp(weightedSum / (n * sum), 0, 1);
}

/**
 * Computes symmetric arc-elasticity normalized sensitivity:
 * `((plusValue - minusValue) / max(|baseline|, floor)) / relParamDelta`.
 */
export function computeNormalizedSensitivity(
  baseline: number,
  minusValue: number,
  plusValue: number,
  relParamDelta: number,
): { readonly delta: number; readonly normalizedSensitivity: number } {
  const delta = plusValue - minusValue;
  if (!Number.isFinite(delta) || !Number.isFinite(relParamDelta) || Math.abs(relParamDelta) < 1e-9) {
    return { delta: 0, normalizedSensitivity: 0 };
  }
  if (Math.abs(delta) < 1e-12) {
    return { delta: 0, normalizedSensitivity: 0 };
  }
  const denom = Math.max(Math.abs(baseline), 1e-4);
  const normalizedSensitivity = delta / denom / relParamDelta;
  return { delta, normalizedSensitivity };
}

/**
 * Estimates physically grounded cruise speed `v(s)` (m/s) along a trail pitch profile using
 * `SKI_FEEL_TUNING.gravityMps2` and packed-snow `SkiPhysics` drag coefficients.
 */
export function estimateCruiseSpeedProfile(
  lengthM: number,
  stepM: number,
  samplePitchRad: (s: number) => number,
  skierDef: SkierDef = SKIER_FOX,
): Float32Array {
  const count = Math.max(2, Math.ceil(lengthM / stepM) + 1);
  const speeds = new Float32Array(count);
  const g = SKI_FEEL_TUNING.gravityMps2;
  const dragScale = skierDef.handling.dragScale;
  const muK = 0.024 * dragScale;
  const cPlough = 0.014 * dragScale;
  const cAero = 0.0044 * dragScale;
  const maxSpeed = skierDef.stats.maxSpeed;
  const minSpeed = 10.0;

  const solveTerminalSpeed = (downhillRad: number): number => {
    const theta = clamp(downhillRad, degToRad(1), degToRad(45));
    const drive = g * Math.sin(theta) - muK * g * Math.cos(theta);
    if (drive <= 0) return minSpeed;
    const disc = cPlough * cPlough + 4 * cAero * drive;
    const vEq = (-cPlough + Math.sqrt(Math.max(0, disc))) / (2 * cAero);
    return clamp(vEq, minSpeed, maxSpeed);
  };

  // Start near LayoutEngine's stage cruise speed blended toward local equilibrium
  const initDownhillRad = Math.max(0, -samplePitchRad(0));
  const initDeg = radToDeg(initDownhillRad);
  const layoutCruise = clamp(15.5 + initDeg * 0.65, minSpeed, maxSpeed);
  let v = clamp(0.5 * (layoutCruise + solveTerminalSpeed(initDownhillRad)), minSpeed, maxSpeed);
  speeds[0] = v;

  for (let i = 1; i < count; i++) {
    const s = Math.min(lengthM, i * stepM);
    const prevS = (i - 1) * stepM;
    const ds = Math.max(1e-4, s - prevS);
    const theta = clamp(-samplePitchRad(s), degToRad(0.5), degToRad(45));
    const netAccel =
      g * Math.sin(theta) - muK * g * Math.cos(theta) - cPlough * v - cAero * v * v;
    const dv = (netAccel / Math.max(v, 4.0)) * ds;
    v = clamp(v + dv, minSpeed, maxSpeed);
    speeds[i] = v;
  }
  return speeds;
}

/**
 * Dynamically identifies a segment's realized Tier-1 macro feature key without hardcoding
 * stage feature lists (future-proof against macro feature additions/removals).
 */
export function resolveSegmentMacroFeatureBase(segment: TrailSegment): string {
  if (segment.divider !== null) {
    return 'islandDivider';
  }
  if (segment.sideSpurs.length > 0) {
    return 'sideSpur';
  }
  const kind: string = segment.spine.pisteFeatureKind;
  return kind !== 'none' ? kind : 'none';
}

export function resolveSegmentSideSpurTheme(segment: TrailSegment): string | null {
  if (segment.sideSpurs.length === 0) return null;
  return segment.sideSpurs[0]?.spurTheme ?? 'unknown';
}

// ---------------------------------------------------------------------------
// Engine 2: AASHTO-Adapted Blind-Crest Sightline Validator
// ---------------------------------------------------------------------------

/**
 * Checks whether a sightline ray from `(camX, camY, camZ)` to `(targetX, targetY, targetZ)`
 * is unobstructed by terrain and within the stage's fog visibility clamp.
 */
export function checkSightlineRay(
  camX: number,
  camY: number,
  camZ: number,
  targetX: number,
  targetY: number,
  targetZ: number,
  fogMaxDistM: number,
  evaluateTerrainHeight: (wx: number, wz: number) => number,
  rayStepM = 3.5,
): { readonly visible: boolean; readonly fogLimited: boolean; readonly dist3dM: number } {
  const dx = targetX - camX;
  const dy = targetY - camY;
  const dz = targetZ - camZ;
  const distXZ = Math.hypot(dx, dz);
  const dist3dM = Math.hypot(distXZ, dy);
  const clampedFogM = Math.max(MIN_FOG_CLAMP_M, fogMaxDistM);

  if (dist3dM > clampedFogM) {
    return { visible: false, fogLimited: true, dist3dM };
  }
  if (distXZ <= 2.0) {
    return { visible: true, fogLimited: false, dist3dM };
  }

  // Test chord midpoint first: convex crests almost always occlude near u = 0.5
  const midTerrainY = evaluateTerrainHeight(camX + dx * 0.5, camZ + dz * 0.5);
  if (midTerrainY > camY + dy * 0.5 + 0.05) {
    return { visible: false, fogLimited: false, dist3dM };
  }

  const effectiveStep = distXZ <= 30 ? Math.min(rayStepM, 2.0) : rayStepM;
  const steps = Math.max(2, Math.ceil(distXZ / effectiveStep));
  for (let k = 1; k < steps; k++) {
    const u = k / steps;
    if (Math.abs(u - 0.5) < 1e-6) continue;
    const rx = camX + dx * u;
    const rz = camZ + dz * u;
    const rayY = camY + dy * u;
    const terrainY = evaluateTerrainHeight(rx, rz);
    if (terrainY > rayY + 0.05) {
      return { visible: false, fogLimited: false, dist3dM };
    }
  }
  return { visible: true, fogLimited: false, dist3dM };
}

/**
 * Pure, fixture-testable AASHTO blind-crest validator over any track profile and target list.
 * Walks backward from each target to find the exact uninterrupted visible lead time `t_vis`.
 */
export function evaluateSightlinesFromProfile(
  input: SightlineEvaluatorInput,
  meta: { readonly segmentId: number; readonly stageId: string } = {
    segmentId: 0,
    stageId: 'synthetic',
  },
): SightlineAnalysisResult {
  const minLeadSec = input.minVisibleLeadSec ?? AASHTO_MIN_VISIBLE_LEAD_SEC;
  const clampedFogM = Math.max(MIN_FOG_CLAMP_M, input.fogMaxDistM);
  const rayStepM = input.rayStepM ?? 3.5;
  // Cap lookback distance at min(fogMaxDistM, 130 m): even at 42.5 m/s, 130 m > 3.0 s lead time
  const maxSearchAheadM = Math.min(Math.max(12, clampedFogM - AASHTO_CAMERA_UPSTREAM_M + 4), 130);

  const visibleLeadSecSamples: number[] = [];
  const violations: SightlineViolation[] = [];
  const violationsByKind: Record<SightlineTargetKind, number> = {
    lethal_hazard: 0,
    crevasse_rim: 0,
    ramp_lip: 0,
    fork_apex: 0,
  };

  // Coarse lookback offsets (m ahead of skier) dense across the <40m blind-crest zone
  // before binary refinement narrows any occlusion boundary to <0.75m precision.
  const coarseOffsets = [4, 14, 26, 40, 56, 76, 100, 130];

  for (let i = 0; i < input.targets.length; i++) {
    const target = input.targets[i]!;
    const targetPose = input.sampleCameraAtSkierS(target.s);

    let lastClearD = 0;
    let firstBlockedD = -1;
    let blockedByFog = false;

    for (let c = 0; c < coarseOffsets.length; c++) {
      const d = Math.min(coarseOffsets[c]!, maxSearchAheadM);
      const skierS = target.s - d;
      const pose = input.sampleCameraAtSkierS(skierS);
      const check = checkSightlineRay(
        pose.camX,
        pose.camY,
        pose.camZ,
        target.worldX,
        target.worldY,
        target.worldZ,
        clampedFogM,
        input.evaluateTerrainHeight,
        rayStepM,
      );
      if (check.visible) {
        lastClearD = d;
        if (d >= maxSearchAheadM - 1e-6) {
          break;
        }
      } else {
        firstBlockedD = d;
        blockedByFog = check.fogLimited;
        break;
      }
    }

    let visibleDistM = lastClearD;
    if (firstBlockedD > lastClearD) {
      let lo = lastClearD;
      let hi = firstBlockedD;
      // 4 bisection iterations narrow the occlusion distance to < 0.75 m precision
      for (let iter = 0; iter < 4; iter++) {
        const mid = 0.5 * (lo + hi);
        if (hi - lo <= 1.0) break;
        const pose = input.sampleCameraAtSkierS(target.s - mid);
        const check = checkSightlineRay(
          pose.camX,
          pose.camY,
          pose.camZ,
          target.worldX,
          target.worldY,
          target.worldZ,
          clampedFogM,
          input.evaluateTerrainHeight,
          Math.min(rayStepM, 2.0),
        );
        if (check.visible) {
          lo = mid;
        } else {
          hi = mid;
          blockedByFog = check.fogLimited;
        }
      }
      visibleDistM = lo;
    }

    const firstVisPose = input.sampleCameraAtSkierS(target.s - visibleDistM);
    const visibleLeadSec = Math.max(0, targetPose.cumTimeSec - firstVisPose.cumTimeSec);
    visibleLeadSecSamples.push(visibleLeadSec);

    if (visibleLeadSec < minLeadSec) {
      violationsByKind[target.kind]++;
      violations.push({
        segmentId: meta.segmentId,
        stageId: meta.stageId,
        targetId: target.id,
        targetKind: target.kind,
        targetS: target.s,
        visibleLeadSec,
        visibleDistM,
        cruiseSpeedMps: targetPose.speedMps,
        fogLimited: blockedByFog,
      });
    }
  }

  const endPose = input.sampleCameraAtSkierS(input.lengthM);
  const startPose = input.sampleCameraAtSkierS(0);
  const sorted = [...visibleLeadSecSamples].sort((a, b) => a - b);
  return {
    targetCount: input.targets.length,
    visibleLeadSecSamples,
    minVisibleLeadSec: computeQuantile(sorted, 0),
    p5VisibleLeadSec: computeQuantile(sorted, 0.05),
    medianVisibleLeadSec: computeQuantile(sorted, 0.5),
    estimatedTransitSec: Math.max(0, endPose.cumTimeSec - startPose.cumTimeSec),
    violations,
    violationsByKind,
  };
}

// Reusable scratch buffers for real-segment validators
const _frameScratch: SpineFrameOut = createSpineFrameOut();
const _projScratch: SpineProjectionOut = createSpineProjectionOut();
const _deckScratch: DeckSurfaceOut = createDeckSurfaceOut();
const _segSpinesScratch: SpineView[] = [];
const _trackWorldScratch = { x: 0, z: 0 };

/**
 * Validates AASHTO blind-crest sightlines across a real `TrailSegment` against `MountainField`.
 */
export function validateSegmentSightlines(
  segment: TrailSegment,
  pools: EntityPools,
  mountainField: MountainField,
  options?: {
    readonly prevSegment?: TrailSegment | null;
    readonly skierDef?: SkierDef;
    readonly fogMaxDistM?: number;
    readonly minVisibleLeadSec?: number;
    readonly candidateSpines?: readonly SpineView[];
  },
): SightlineAnalysisResult {
  let segSpines = options?.candidateSpines;
  if (segSpines === undefined) {
    _segSpinesScratch.length = 0;
    mountainField.collectSpinesInBounds(
      segment.boundsMinX,
      segment.boundsMaxX,
      segment.boundsMinZ,
      segment.boundsMaxZ,
      MACRO_SPINE_QUERY_PAD_M + 30,
      _segSpinesScratch,
    );
    segSpines = _segSpinesScratch.length > 0 ? _segSpinesScratch : undefined;
  }

  const skierDef = options?.skierDef ?? SKIER_FOX;
  const fogMaxDistM = options?.fogMaxDistM ?? segment.stage.weather.fogMinDist;
  const prevSegment = options?.prevSegment ?? null;

  // Precompute 2 m cruise-speed + cumulative travel-time + camera-eye profile for [s = -140 .. length]
  const profileStepM = 2.0;
  const speedLut = estimateCruiseSpeedProfile(
    segment.length,
    profileStepM,
    (s) => {
      segment.sampleSpineFrame(s, _frameScratch);
      return _frameScratch.pitchRad;
    },
    skierDef,
  );
  const segCount = speedLut.length;
  const cumTimeLut = new Float32Array(segCount);
  for (let i = 1; i < segCount; i++) {
    const sPrev = (i - 1) * profileStepM;
    const sCur = Math.min(segment.length, i * profileStepM);
    const avgV = 0.5 * (speedLut[i - 1]! + speedLut[i]!);
    cumTimeLut[i] = cumTimeLut[i - 1]! + (sCur - sPrev) / Math.max(4.0, avgV);
  }

  // Precompute start-frame tangent & smooth upstream fork-approach blending when prevSegment exists
  segment.sampleSpineFrame(0, _frameScratch);
  const startPosX = _frameScratch.posX;
  const startPosZ = _frameScratch.posZ;
  const startFwdX = _frameScratch.forwardX;
  const startFwdZ = _frameScratch.forwardZ;
  const startRightX = _frameScratch.rightX;
  const startRightZ = _frameScratch.rightZ;
  const startSafeX = segment.sampleSafeX(0);
  const startSpeedMps = speedLut[0]!;

  // Project this segment's safeX entry point into prevSegment's exit frame so camera position
  // blends smoothly across 2-way fork seams (zero lateral teleport when prev.safeX chose the sibling).
  let prevEntryLatX = startSafeX;
  let prevStartPosX = startPosX;
  let prevStartPosZ = startPosZ;
  let prevStartFwdX = startFwdX;
  let prevStartFwdZ = startFwdZ;
  let prevStartRightX = startRightX;
  let prevStartRightZ = startRightZ;
  let prevStartSafeX = startSafeX;
  if (prevSegment !== null) {
    const childEntryX = startPosX + startSafeX * startRightX;
    const childEntryZ = startPosZ + startSafeX * startRightZ;
    prevSegment.sampleSpineFrame(prevSegment.length, _frameScratch);
    prevEntryLatX =
      (childEntryX - _frameScratch.posX) * _frameScratch.rightX +
      (childEntryZ - _frameScratch.posZ) * _frameScratch.rightZ;

    prevSegment.sampleSpineFrame(0, _frameScratch);
    prevStartPosX = _frameScratch.posX;
    prevStartPosZ = _frameScratch.posZ;
    prevStartFwdX = _frameScratch.forwardX;
    prevStartFwdZ = _frameScratch.forwardZ;
    prevStartRightX = _frameScratch.rightX;
    prevStartRightZ = _frameScratch.rightZ;
    prevStartSafeX = prevSegment.sampleSafeX(0);
  }

  // Cache evaluated camera poses on a 2 m grid covering [-140, segment.length]
  const minGridS = -140;
  const gridCount = Math.ceil((segment.length - minGridS) / profileStepM) + 1;
  const camCached = new Uint8Array(gridCount);
  const camXCache = new Float64Array(gridCount);
  const camYCache = new Float64Array(gridCount);
  const camZCache = new Float64Array(gridCount);
  const forkBlendSpanM = 50.0;

  const sampleCamWorldAtCamS = (camS: number, out: { x: number; y: number; z: number }): void => {
    let refSpineY = Number.NEGATIVE_INFINITY;
    let activeCrevasse = segment.crevasseCutout;
    if (camS >= 0 && camS <= segment.length) {
      segment.sampleSpineFrame(camS, _frameScratch);
      const sx = segment.sampleSafeX(camS);
      out.x = _frameScratch.posX + sx * _frameScratch.rightX;
      out.z = _frameScratch.posZ + sx * _frameScratch.rightZ;
      refSpineY = _frameScratch.posY + sx * _frameScratch.rightY;
    } else if (camS < 0 && prevSegment !== null) {
      const prevS = prevSegment.length + camS;
      if (prevS >= 0) {
        prevSegment.sampleSpineFrame(prevS, _frameScratch);
        const blendStart = Math.max(0, prevSegment.length - forkBlendSpanM);
        const approachT = smoothstep(blendStart, prevSegment.length, prevS);
        const sx = lerp(prevSegment.sampleSafeX(prevS), prevEntryLatX, approachT);
        out.x = _frameScratch.posX + sx * _frameScratch.rightX;
        out.z = _frameScratch.posZ + sx * _frameScratch.rightZ;
        refSpineY = _frameScratch.posY + sx * _frameScratch.rightY;
        activeCrevasse = prevSegment.crevasseCutout;
      } else {
        // Past the upstream start of prevSegment: extrapolate cleanly along prevSegment's start frame
        out.x = prevStartPosX + prevStartFwdX * prevS + prevStartSafeX * prevStartRightX;
        out.z = prevStartPosZ + prevStartFwdZ * prevS + prevStartSafeX * prevStartRightZ;
        activeCrevasse = undefined;
      }
    } else if (camS < 0) {
      // MountainField extends root spines smoothly 224 m upstream via tangent leaf extension
      out.x = startPosX + startFwdX * camS + startSafeX * startRightX;
      out.z = startPosZ + startFwdZ * camS + startSafeX * startRightZ;
    } else {
      segment.sampleSpineFrame(segment.length, _frameScratch);
      const sx = segment.sampleSafeX(segment.length);
      const ext = camS - segment.length;
      out.x = _frameScratch.posX + _frameScratch.forwardX * ext + sx * _frameScratch.rightX;
      out.z = _frameScratch.posZ + _frameScratch.forwardZ * ext + sx * _frameScratch.rightZ;
    }
    let groundY = mountainField.evaluateHeight(out.x, out.z, segSpines);
    // Match CameraRig: stay above rideable bridge decks and never drop 32m into crevasse canyons
    if (
      pools.decks.count > 0 &&
      evaluateDeckSurfaceAt(out.x, out.z, Number.NaN, pools.decks, _deckScratch, 1.8)
    ) {
      groundY = Math.max(groundY, _deckScratch.heightY);
    }
    if (
      activeCrevasse !== undefined &&
      Number.isFinite(refSpineY) &&
      isPointAtCrevasseCutout(activeCrevasse, out.x, out.z, 2.0)
    ) {
      groundY = Math.max(groundY, refSpineY);
    }
    out.y = groundY + AASHTO_CAMERA_EYE_HEIGHT_M;
  };

  const tmpCam = { x: 0, y: 0, z: 0 };
  const sampleCameraAtSkierS = (skierS: number): SightlineSamplePose => {
    const camS = skierS - AASHTO_CAMERA_UPSTREAM_M;
    const gridIdx = Math.round((camS - minGridS) / profileStepM);
    let cx: number;
    let cy: number;
    let cz: number;
    if (gridIdx >= 0 && gridIdx < gridCount) {
      if (camCached[gridIdx] === 0) {
        const snappedCamS = minGridS + gridIdx * profileStepM;
        sampleCamWorldAtCamS(snappedCamS, tmpCam);
        camXCache[gridIdx] = tmpCam.x;
        camYCache[gridIdx] = tmpCam.y;
        camZCache[gridIdx] = tmpCam.z;
        camCached[gridIdx] = 1;
      }
      cx = camXCache[gridIdx]!;
      cy = camYCache[gridIdx]!;
      cz = camZCache[gridIdx]!;
    } else {
      sampleCamWorldAtCamS(camS, tmpCam);
      cx = tmpCam.x;
      cy = tmpCam.y;
      cz = tmpCam.z;
    }

    let speedMps: number;
    let cumTimeSec: number;
    if (skierS <= 0) {
      speedMps = startSpeedMps;
      cumTimeSec = skierS / Math.max(4.0, startSpeedMps);
    } else if (skierS >= segment.length) {
      speedMps = speedLut[segCount - 1]!;
      cumTimeSec = cumTimeLut[segCount - 1]! + (skierS - segment.length) / Math.max(4.0, speedMps);
    } else {
      const f = skierS / profileStepM;
      const i0 = Math.min(segCount - 2, Math.floor(f));
      const t = f - i0;
      speedMps = speedLut[i0]! * (1 - t) + speedLut[i0 + 1]! * t;
      cumTimeSec = cumTimeLut[i0]! * (1 - t) + cumTimeLut[i0 + 1]! * t;
    }

    return { s: skierS, camX: cx, camY: cy, camZ: cz, speedMps, cumTimeSec };
  };

  // Collect all 4 target classes on this segment
  const targets: SightlineTarget[] = [];

  // 1. Lethal hazards
  const hazards = pools.hazards;
  for (let i = 0; i < hazards.count; i++) {
    if (hazards.segmentIds[i] !== segment.id || hazards.lethalFlags[i] !== 1) continue;
    const hx = hazards.posX[i]!;
    const hy = hazards.posY[i]!;
    const hz = hazards.posZ[i]!;
    segment.projectXZ(hx, hz, _projScratch);
    const visHeightM = clamp(hazards.height[i]! * 0.6, 0.6, 1.6);
    targets.push({
      id: `${hazards.defIds[i]!}_${i}`,
      kind: 'lethal_hazard',
      s: clamp(_projScratch.s, 0, segment.length),
      x: _projScratch.signedX,
      worldX: hx,
      worldY: hy + visHeightM,
      worldZ: hz,
    });
  }

  // 2. Crevasse leading rim
  if (segment.spine.pisteFeatureKind === 'crevasse' || segment.crevasseCutout !== undefined) {
    const sRim = clamp(segment.spine.featureStartS, 2, segment.length - 2);
    const xRim = segment.sampleSafeX(sRim);
    // Sample solid snow lip elevation 1.5 m upstream of fracture edge so we don't drop into abyss
    const lipSampleS = Math.max(0, sRim - 1.5);
    segment.sampleSpineFrame(lipSampleS, _frameScratch);
    const rimWx = _frameScratch.posX + xRim * _frameScratch.rightX;
    const rimWz = _frameScratch.posZ + xRim * _frameScratch.rightZ;
    const rimGroundY = mountainField.evaluateHeight(rimWx, rimWz, segSpines);
    targets.push({
      id: `crevasse_rim_${segment.id}`,
      kind: 'crevasse_rim',
      s: sRim,
      x: xRim,
      worldX: rimWx,
      worldY: rimGroundY + 0.35,
      worldZ: rimWz,
    });
  }

  // 3. Ski ramp lips (matching LayoutEngine.placeRampAerialPresentsInner geometry)
  const ramps = pools.ramps;
  for (let i = 0; i < ramps.count; i++) {
    if (ramps.segmentIds[i] !== segment.id) continue;
    const yaw = ramps.yawRad[i]!;
    const pitch = ramps.pitchRad[i]!;
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const halfL = ramps.length[i]! * 0.5;
    const rHeight = ramps.height[i]!;
    const pitchedHalfL = halfL * cosP - rHeight * sinP;
    const lipX = ramps.posX[i]! + fwdX * pitchedHalfL;
    const lipZ = ramps.posZ[i]! + fwdZ * pitchedHalfL;
    const lipY = ramps.posY[i]! + rHeight * cosP + halfL * sinP;
    segment.projectXZ(lipX, lipZ, _projScratch);
    targets.push({
      id: `${ramps.defIds[i]!}_${i}`,
      kind: 'ramp_lip',
      s: clamp(_projScratch.s, 0, segment.length),
      x: _projScratch.signedX,
      worldX: lipX,
      worldY: lipY,
      worldZ: lipZ,
    });
  }

  // 4. Fork apex (V-wedge nose at s = segment.length, x = 0)
  if (segment.fork.hasFork) {
    const endPose = segment.getEndPose();
    targets.push({
      id: `fork_apex_${segment.id}`,
      kind: 'fork_apex',
      s: segment.length,
      x: 0,
      worldX: endPose.posX,
      worldY: endPose.posY + 1.0,
      worldZ: endPose.posZ,
    });
  }

  return evaluateSightlinesFromProfile(
    {
      lengthM: segment.length,
      fogMaxDistM,
      targets,
      sampleCameraAtSkierS,
      evaluateTerrainHeight: (wx, wz) => mountainField.evaluateHeight(wx, wz, segSpines),
      minVisibleLeadSec: options?.minVisibleLeadSec,
    },
    { segmentId: segment.id, stageId: segment.stageId },
  );
}

// ---------------------------------------------------------------------------
// Engine 3: Swept-Corridor Pinch-Wall & Unreachable Present Detector
// ---------------------------------------------------------------------------

interface LateralInterval {
  readonly lo: number;
  readonly hi: number;
}

/**
 * Merges overlapping blocked intervals inside `[-hw, +hw]` and returns total free width
 * plus the widest single contiguous open gap across the cross-section.
 */
function analyzeCrossSectionGaps(
  hw: number,
  blocked: LateralInterval[],
): { readonly freeWidthM: number; readonly maxOpenGapM: number } {
  const totalWidth = Math.max(0, 2 * hw);
  if (totalWidth <= 1e-6) {
    return { freeWidthM: 0, maxOpenGapM: 0 };
  }
  if (blocked.length === 0) {
    return { freeWidthM: totalWidth, maxOpenGapM: totalWidth };
  }

  blocked.sort((a, b) => a.lo - b.lo);
  let cursor = -hw;
  let freeWidthM = 0;
  let maxOpenGapM = 0;

  for (let i = 0; i < blocked.length; i++) {
    const iv = blocked[i]!;
    const lo = clamp(iv.lo, -hw, hw);
    const hi = clamp(iv.hi, -hw, hw);
    if (hi <= lo) continue;
    if (lo > cursor) {
      const gap = lo - cursor;
      freeWidthM += gap;
      if (gap > maxOpenGapM) maxOpenGapM = gap;
    }
    if (hi > cursor) {
      cursor = hi;
    }
  }
  if (hw > cursor) {
    const tailGap = hw - cursor;
    freeWidthM += tailGap;
    if (tailGap > maxOpenGapM) maxOpenGapM = tailGap;
  }
  return { freeWidthM, maxOpenGapM };
}

function pointClearOfBlocker(
  wx: number,
  wz: number,
  worldY: number,
  isAerial: boolean,
  blocker: CorridorBlocker,
  skierRadiusM: number,
): boolean {
  // Aerial presents flying cleanly above a blocker's height are not blocked by it
  if (isAerial && worldY > blocker.baseY + blocker.height + 0.5) {
    return true;
  }
  const dx = wx - blocker.worldX;
  const dz = wz - blocker.worldZ;
  if (blocker.shape === 'circle') {
    const minDist = blocker.halfWidthX + skierRadiusM;
    return dx * dx + dz * dz >= minDist * minDist;
  }
  const cosY = Math.cos(blocker.yawRad);
  const sinY = Math.sin(blocker.yawRad);
  const lx = dx * cosY - dz * sinY;
  const lz = dx * sinY + dz * cosY;
  const ax = Math.max(0, Math.abs(lx) - blocker.obbHalfWidth);
  const az = Math.max(0, Math.abs(lz) - blocker.obbHalfDepth);
  return ax * ax + az * az >= skierRadiusM * skierRadiusM;
}

/**
 * Pure, fixture-testable swept-corridor pinch-wall and unreachable-present detector.
 */
export function detectCorridorPinchesFromInput(
  input: CorridorPinchInput,
): CorridorPinchAnalysisResult {
  const envelopeWidthM = input.envelopeWidthM ?? SWEPT_CORRIDOR_ENVELOPE_M;
  const halfEnvelopeM = envelopeWidthM * 0.5;
  const skierRadiusM = input.skierRadiusM ?? SKIER_COLLISION_RADIUS_M;

  const findings: PinchWallFinding[] = [];
  const unreachablePresentFindings: UnreachablePresentFinding[] = [];
  const safeXClearancesM: number[] = [];

  let minSafeXClearanceM: number | null = null;
  let minStraddlingGapM: number | null = null;
  let safeXEnvelopeViolations = 0;
  let safeXPinchWalls = 0;
  let impassableWalls = 0;

  // 1. Check swept 3.2 m lateral envelope along safeX(s) against every lethal blocker
  for (let i = 0; i < input.blockers.length; i++) {
    const b = input.blockers[i]!;
    const safeX = input.sampleSafeX(b.s);
    const edgeClearance = Math.max(0, Math.abs(b.x - safeX) - b.halfWidthX);
    if (b.kind === 'hazard') {
      safeXClearancesM.push(edgeClearance);
      if (minSafeXClearanceM === null || edgeClearance < minSafeXClearanceM) {
        minSafeXClearanceM = edgeClearance;
      }
    }
    if (edgeClearance < halfEnvelopeM) {
      safeXEnvelopeViolations++;
      findings.push({
        segmentId: input.segmentId,
        stageId: input.stageId,
        kind: 'safeX_envelope',
        s: b.s,
        gapM: edgeClearance * 2,
        detail: `${b.kind} '${b.id}' intrudes into ${envelopeWidthM.toFixed(1)}m safeX envelope (edge=${edgeClearance.toFixed(2)}m < ${halfEnvelopeM.toFixed(2)}m)`,
      });
    }
  }

  // 2. Pairwise lethal-blocker straddling pinch check along safeX
  for (let i = 0; i < input.blockers.length; i++) {
    const a = input.blockers[i]!;
    for (let j = i + 1; j < input.blockers.length; j++) {
      const b = input.blockers[j]!;
      const ds = Math.abs(a.s - b.s);
      if (ds > a.halfDepthS + b.halfDepthS + PINCH_LONGITUDINAL_SLOP_M) continue;

      const midS = 0.5 * (a.s + b.s);
      const safeX = input.sampleSafeX(midS);
      const left = a.x <= b.x ? a : b;
      const right = a.x <= b.x ? b : a;
      // Pairwise pinch applies when two blockers straddle the safeX corridor
      if (left.x <= safeX && right.x >= safeX) {
        const gapM = right.x - right.halfWidthX - (left.x + left.halfWidthX);
        if (minStraddlingGapM === null || gapM < minStraddlingGapM) {
          minStraddlingGapM = gapM;
        }
        if (gapM < envelopeWidthM) {
          safeXPinchWalls++;
          findings.push({
            segmentId: input.segmentId,
            stageId: input.stageId,
            kind: 'safeX_pinch_wall',
            s: midS,
            gapM,
            detail: `Pair '${left.id}' (x=${left.x.toFixed(1)}) & '${right.id}' (x=${right.x.toFixed(1)}) pinch safeX to ${gapM.toFixed(2)}m < ${envelopeWidthM.toFixed(1)}m`,
          });
        }
      }
    }
  }

  // 3. Cross-sectional navigable corridor width fraction & full impassable-wall scan
  const crossSectionS: number[] = [];
  for (let s = 2; s <= input.lengthM - 2; s += 4) {
    crossSectionS.push(s);
  }
  // Collect blocker centers AND exact interval-intersection midpoints for every longitudinally
  // overlapping pair so staggered full-width walls (even of unequal radii) are always sampled.
  const halfSlop = PINCH_LONGITUDINAL_SLOP_M * 0.5;
  const wallCheckSet = new Set<number>();
  for (let i = 0; i < input.blockers.length; i++) {
    const a = input.blockers[i]!;
    wallCheckSet.add(Math.round(a.s * 4) / 4);
    const ra = a.halfDepthS + halfSlop;
    for (let j = i + 1; j < input.blockers.length; j++) {
      const b = input.blockers[j]!;
      const rb = b.halfDepthS + halfSlop;
      const overlapLo = Math.max(a.s - ra, b.s - rb);
      const overlapHi = Math.min(a.s + ra, b.s + rb);
      if (overlapLo <= overlapHi) {
        const midS = clamp(0.5 * (overlapLo + overlapHi), 0, input.lengthM);
        wallCheckSet.add(Math.round(midS * 4) / 4);
      }
    }
  }
  const sortedWallCheckS = [...wallCheckSet].sort((a, b) => a - b);

  let navigableFracSum = 0;
  let navigableFracCount = 0;
  let minCrossSectionMaxGapM = Infinity;
  const intervals: LateralInterval[] = [];

  const evaluateSection = (s: number, recordImpassable: boolean): void => {
    const hw = input.sampleHalfWidth(s);
    const divHw = input.sampleDividerHalfWidth(s);
    intervals.length = 0;
    // IslandDivider is a rideable flattened 1.25m snow spine (<=42 deg): deduct from groomed lane
    // width fraction for leniency, but do NOT treat it as an impassable lethal wall.
    if (!recordImpassable && divHw > 0.1) {
      intervals.push({ lo: -divHw, hi: divHw });
    }
    for (let i = 0; i < input.blockers.length; i++) {
      const b = input.blockers[i]!;
      if (Math.abs(b.s - s) <= b.halfDepthS + halfSlop) {
        intervals.push({ lo: b.x - b.halfWidthX, hi: b.x + b.halfWidthX });
      }
    }
    const { freeWidthM, maxOpenGapM } = analyzeCrossSectionGaps(hw, intervals);
    if (recordImpassable && maxOpenGapM < minCrossSectionMaxGapM) {
      minCrossSectionMaxGapM = maxOpenGapM;
    }
    if (!recordImpassable) {
      if (hw > 0.5) {
        navigableFracSum += freeWidthM / (2 * hw);
        navigableFracCount++;
      }
    } else if (maxOpenGapM < envelopeWidthM) {
      impassableWalls++;
      findings.push({
        segmentId: input.segmentId,
        stageId: input.stageId,
        kind: 'impassable_wall',
        s,
        gapM: maxOpenGapM,
        detail: `Cross-section at s=${s.toFixed(1)}m has max open gap ${maxOpenGapM.toFixed(2)}m < ${envelopeWidthM.toFixed(1)}m`,
      });
    }
  };

  for (let i = 0; i < crossSectionS.length; i++) {
    evaluateSection(crossSectionS[i]!, false);
  }
  const reportedWallS: number[] = [];
  for (let i = 0; i < sortedWallCheckS.length; i++) {
    const s = sortedWallCheckS[i]!;
    // Deduplicate nearby cross-sections belonging to the same wall cluster (sorted ascending)
    const prevWallCount = impassableWalls;
    evaluateSection(s, true);
    if (impassableWalls > prevWallCount) {
      const tooClose = reportedWallS.some((rs) => Math.abs(rs - s) < 4.0);
      if (tooClose) {
        impassableWalls--;
        findings.pop();
      } else {
        reportedWallS.push(s);
      }
    }
  }
  if (!Number.isFinite(minCrossSectionMaxGapM)) {
    minCrossSectionMaxGapM = input.sampleHalfWidth(input.lengthM * 0.5) * 2;
  }

  // 4. Unreachable present detector
  const reachOffsets = [
    [0, 0],
    [-0.75, 0],
    [0.75, 0],
    [0, -0.75],
    [0, 0.75],
    [-0.55, -0.55],
    [0.55, -0.55],
    [-0.55, 0.55],
    [0.55, 0.55],
  ] as const;

  for (let i = 0; i < input.presents.length; i++) {
    const p = input.presents[i]!;
    const hw = input.sampleHalfWidth(p.s);

    // Must be reachable within playable corridor + magnetic pickup radius
    if (Math.abs(p.x) > hw + p.pickupRadius) {
      unreachablePresentFindings.push({
        segmentId: input.segmentId,
        stageId: input.stageId,
        presentId: p.id,
        s: p.s,
        x: p.x,
        reason: 'outside_corridor',
      });
      continue;
    }

    // Ground presents sitting over an unbridged crevasse cutout are unreachable
    if (!p.isAerial && input.isUnbridgedCrevasseAt?.(p.worldX, p.worldZ)) {
      unreachablePresentFindings.push({
        segmentId: input.segmentId,
        stageId: input.stageId,
        presentId: p.id,
        s: p.s,
        x: p.x,
        reason: 'unbridged_crevasse',
      });
      continue;
    }

    // Verify at least one skier contact point within pickupRadius clears all lethal blockers
    let reachable = false;
    for (let k = 0; k < reachOffsets.length; k++) {
      const [ox, os] = reachOffsets[k]!;
      const candS = clamp(p.s + os * p.pickupRadius, 0, input.lengthM);
      const candX = p.x + ox * p.pickupRadius;
      const candHw = input.sampleHalfWidth(candS);
      if (Math.abs(candX) > candHw + 0.25) continue;

      input.sampleTrackToWorld(candS, candX, _trackWorldScratch);
      if (!p.isAerial && input.isUnbridgedCrevasseAt?.(_trackWorldScratch.x, _trackWorldScratch.z)) {
        continue;
      }

      let blocked = false;
      for (let bIdx = 0; bIdx < input.blockers.length; bIdx++) {
        const b = input.blockers[bIdx]!;
        if (Math.abs(b.s - candS) > b.halfDepthS + b.halfWidthX + p.pickupRadius + 2.0) continue;
        if (
          !pointClearOfBlocker(
            _trackWorldScratch.x,
            _trackWorldScratch.z,
            p.worldY,
            p.isAerial,
            b,
            skierRadiusM,
          )
        ) {
          blocked = true;
          break;
        }
      }
      if (!blocked) {
        reachable = true;
        break;
      }
    }

    if (!reachable) {
      unreachablePresentFindings.push({
        segmentId: input.segmentId,
        stageId: input.stageId,
        presentId: p.id,
        s: p.s,
        x: p.x,
        reason: 'blocked_by_lethal',
      });
    }
  }

  return {
    checkedBlockers: input.blockers.length,
    checkedPresents: input.presents.length,
    minSafeXClearanceM,
    safeXClearancesM,
    minStraddlingGapM,
    minCrossSectionMaxGapM,
    navigableCorridorWidthFrac: navigableFracCount > 0 ? navigableFracSum / navigableFracCount : 1,
    safeXEnvelopeViolations,
    safeXPinchWalls,
    impassableWalls,
    unreachablePresents: unreachablePresentFindings.length,
    findings,
    unreachablePresentFindings,
  };
}

/**
 * Validates swept-corridor pinch walls and present reachability on a real `TrailSegment`.
 */
export function validateSegmentPinchWalls(
  segment: TrailSegment,
  pools: EntityPools,
  mountainField: MountainField,
  candidateSpines?: readonly SpineView[],
  skierRadiusM: number = SKIER_COLLISION_RADIUS_M,
): CorridorPinchAnalysisResult {
  const blockers: CorridorBlocker[] = [];

  // Lethal static hazards on this segment
  const hazards = pools.hazards;
  for (let i = 0; i < hazards.count; i++) {
    if (hazards.segmentIds[i] !== segment.id || hazards.lethalFlags[i] !== 1) continue;
    const wx = hazards.posX[i]!;
    const wy = hazards.posY[i]!;
    const wz = hazards.posZ[i]!;
    const r = hazards.radius[i]!;
    segment.projectXZ(wx, wz, _projScratch);
    blockers.push({
      id: `${hazards.defIds[i]!}_${i}`,
      kind: 'hazard',
      s: clamp(_projScratch.s, 0, segment.length),
      x: _projScratch.signedX,
      halfWidthX: r,
      halfDepthS: r,
      worldX: wx,
      worldZ: wz,
      yawRad: hazards.yawRad[i]!,
      obbHalfWidth: r,
      obbHalfDepth: r,
      shape: 'circle',
      height: hazards.height[i]!,
      baseY: wy,
    });
  }

  // Lethal solid structures (cabins, gate uprights) on this segment
  const structures = pools.structures;
  for (let i = 0; i < structures.count; i++) {
    if (structures.segmentIds[i] !== segment.id || structures.lethalFlags[i] !== 1) continue;
    const wx = structures.posX[i]!;
    const wy = structures.posY[i]!;
    const wz = structures.posZ[i]!;
    segment.projectXZ(wx, wz, _projScratch);
    const s = clamp(_projScratch.s, 0, segment.length);
    segment.sampleSpineFrame(s, _frameScratch);
    const relYaw = structures.yawRad[i]! - _frameScratch.yawRad;
    const c = Math.abs(Math.cos(relYaw));
    const sn = Math.abs(Math.sin(relYaw));
    const hwBox = structures.halfWidth[i]!;
    const hdBox = structures.halfDepth[i]!;
    const projHalfX = hwBox * c + hdBox * sn;
    const projHalfS = hwBox * sn + hdBox * c;
    blockers.push({
      id: `${structures.defIds[i]!}_${i}`,
      kind: 'structure',
      s,
      x: _projScratch.signedX,
      halfWidthX: projHalfX,
      halfDepthS: projHalfS,
      worldX: wx,
      worldZ: wz,
      yawRad: structures.yawRad[i]!,
      obbHalfWidth: hwBox,
      obbHalfDepth: hdBox,
      shape: 'obb',
      height: structures.height[i]!,
      baseY: wy,
    });
  }

  // Presents on this segment
  const presents: CorridorPresent[] = [];
  const presentPool = pools.presents;
  for (let i = 0; i < presentPool.count; i++) {
    if (presentPool.segmentIds[i] !== segment.id) continue;
    const wx = presentPool.posX[i]!;
    const wy = presentPool.posY[i]!;
    const wz = presentPool.posZ[i]!;
    const defId = presentPool.defIds[i]!;
    const def = getPresentDef(defId);
    const groundY = mountainField.evaluateHeight(wx, wz, candidateSpines);
    segment.projectXZ(wx, wz, _projScratch);
    presents.push({
      id: `${defId}_${i}`,
      s: clamp(_projScratch.s, 0, segment.length),
      x: _projScratch.signedX,
      worldX: wx,
      worldY: wy,
      worldZ: wz,
      groundY,
      pickupRadius: def?.pickupRadius ?? 2.2,
      isAerial: wy - groundY > 1.5,
    });
  }

  // Reuse authoritative pitched-deck evaluator so bridge crossings are never flagged as unbridged crevasses
  const crevasseCutout = segment.crevasseCutout;
  const isUnbridgedCrevasseAt =
    crevasseCutout === undefined
      ? undefined
      : (wx: number, wz: number): boolean => {
          if (!isPointAtCrevasseCutout(crevasseCutout, wx, wz, 0.5)) return false;
          if (
            pools.decks.count > 0 &&
            evaluateDeckSurfaceAt(wx, wz, Number.NaN, pools.decks, _deckScratch, 0.5)
          ) {
            return false;
          }
          return true;
        };

  return detectCorridorPinchesFromInput({
    segmentId: segment.id,
    stageId: segment.stageId,
    lengthM: segment.length,
    sampleHalfWidth: (s) => {
      segment.sampleSpineFrame(s, _frameScratch);
      return _frameScratch.halfWidth;
    },
    sampleDividerHalfWidth: (s) => {
      segment.sampleSpineFrame(s, _frameScratch);
      return _frameScratch.dividerHalfWidth;
    },
    sampleSafeX: (s) => segment.sampleSafeX(s),
    sampleTrackToWorld: (s, x, out) => {
      segment.sampleSpineFrame(s, _frameScratch);
      out.x = _frameScratch.posX + x * _frameScratch.rightX;
      out.z = _frameScratch.posZ + x * _frameScratch.rightZ;
    },
    isUnbridgedCrevasseAt,
    blockers,
    presents,
    skierRadiusM,
  });
}

// ---------------------------------------------------------------------------
// Standalone Segment Geometry & Entity Accumulator
// ---------------------------------------------------------------------------

interface SegmentGeometryMetrics {
  readonly lengthM: number;
  readonly meanPitchDeg: number;
  readonly meanHalfWidthM: number;
  readonly curvatureIntegralRad: number;
  readonly yawReversals: number;
  readonly maxCurvatureRibbonRatio: number;
}

function measureSegmentGeometry(segment: TrailSegment): SegmentGeometryMetrics {
  const stepM = 2.0;
  const steps = Math.max(1, Math.floor(segment.length / stepM));
  let pitchSumDeg = 0;
  let hwSum = 0;
  let sampleCount = 0;
  let curvatureIntegralRad = 0;
  let maxCurvatureRibbonRatio = 0;
  let yawReversals = 0;
  let lastCurvSign = 0;
  const deadbandK = 0.0015;

  for (let i = 0; i <= steps; i++) {
    const s = Math.min(segment.length, i * stepM);
    segment.sampleSpineFrame(s, _frameScratch);
    const pitchDeg = Math.max(0, -radToDeg(_frameScratch.pitchRad));
    const hw = _frameScratch.halfWidth;
    const k = _frameScratch.curvature;
    const absK = Math.abs(k);
    pitchSumDeg += pitchDeg;
    hwSum += hw;
    sampleCount++;
    if (i > 0) {
      const ds = s - (i - 1) * stepM;
      curvatureIntegralRad += absK * ds;
    }
    const ratio = absK * (hw + _frameScratch.skirtWidth);
    if (ratio > maxCurvatureRibbonRatio) {
      maxCurvatureRibbonRatio = ratio;
    }
    if (absK >= deadbandK) {
      const sign = k > 0 ? 1 : -1;
      if (lastCurvSign !== 0 && sign !== lastCurvSign) {
        yawReversals++;
      }
      lastCurvSign = sign;
    }
  }

  return {
    lengthM: segment.length,
    meanPitchDeg: sampleCount > 0 ? pitchSumDeg / sampleCount : 0,
    meanHalfWidthM: sampleCount > 0 ? hwSum / sampleCount : 0,
    curvatureIntegralRad,
    yawReversals,
    maxCurvatureRibbonRatio,
  };
}

interface SegmentEntityPositions {
  readonly hazards: number[];
  readonly lethalHazards: number[];
  readonly presents: number[];
  readonly ramps: number[];
  readonly slalomGates: number[];
  readonly deliveryZones: number[];
}

function collectSegmentEntityPositions(
  segment: TrailSegment,
  pools: EntityPools,
): SegmentEntityPositions {
  const hazards: number[] = [];
  const lethalHazards: number[] = [];
  const presents: number[] = [];
  const ramps: number[] = [];
  const slalomGates: number[] = [];
  const deliveryZones: number[] = [];

  for (let i = 0; i < pools.hazards.count; i++) {
    if (pools.hazards.segmentIds[i] !== segment.id) continue;
    segment.projectXZ(pools.hazards.posX[i]!, pools.hazards.posZ[i]!, _projScratch);
    const s = clamp(_projScratch.s, 0, segment.length);
    hazards.push(s);
    if (pools.hazards.lethalFlags[i] === 1) {
      lethalHazards.push(s);
    }
  }
  for (let i = 0; i < pools.presents.count; i++) {
    if (pools.presents.segmentIds[i] !== segment.id) continue;
    segment.projectXZ(pools.presents.posX[i]!, pools.presents.posZ[i]!, _projScratch);
    presents.push(clamp(_projScratch.s, 0, segment.length));
  }
  for (let i = 0; i < pools.ramps.count; i++) {
    if (pools.ramps.segmentIds[i] !== segment.id) continue;
    segment.projectXZ(pools.ramps.posX[i]!, pools.ramps.posZ[i]!, _projScratch);
    ramps.push(clamp(_projScratch.s, 0, segment.length));
  }
  for (let i = 0; i < pools.slalomGates.count; i++) {
    if (pools.slalomGates.segmentIds[i] !== segment.id) continue;
    segment.projectXZ(pools.slalomGates.posX[i]!, pools.slalomGates.posZ[i]!, _projScratch);
    slalomGates.push(clamp(_projScratch.s, 0, segment.length));
  }
  for (let i = 0; i < pools.deliveryZones.count; i++) {
    if (pools.deliveryZones.segmentIds[i] !== segment.id) continue;
    segment.projectXZ(pools.deliveryZones.posX[i]!, pools.deliveryZones.posZ[i]!, _projScratch);
    deliveryZones.push(clamp(_projScratch.s, 0, segment.length));
  }

  hazards.sort((a, b) => a - b);
  lethalHazards.sort((a, b) => a - b);
  presents.sort((a, b) => a - b);
  ramps.sort((a, b) => a - b);
  slalomGates.sort((a, b) => a - b);
  deliveryZones.sort((a, b) => a - b);

  return { hazards, lethalHazards, presents, ramps, slalomGates, deliveryZones };
}

class FeatureAccumulator {
  segmentCount = 0;
  readonly tier1Counts = new Map<string, number>();
  readonly spurThemeCounts = new Map<string, number>();
  bermCount = 0;
  transitionCount = 0;
  tier1Repeats = 0;
  tier1NonNoneRepeats = 0;
  tier1MaxNonNoneStreak = 0;
  tier3BermRepeats = 0;

  recordSegment(segment: TrailSegment): void {
    this.segmentCount++;
    const macro = resolveSegmentMacroFeatureBase(segment);
    this.tier1Counts.set(macro, (this.tier1Counts.get(macro) ?? 0) + 1);
    const theme = resolveSegmentSideSpurTheme(segment);
    if (theme !== null) {
      this.spurThemeCounts.set(theme, (this.spurThemeCounts.get(theme) ?? 0) + 1);
    }
    if (segment.spine.hasBankedBerms) {
      this.bermCount++;
    }
  }

  recordTransition(prevSeg: TrailSegment, nextSeg: TrailSegment): void {
    this.transitionCount++;
    const mPrev = resolveSegmentMacroFeatureBase(prevSeg);
    const mNext = resolveSegmentMacroFeatureBase(nextSeg);
    if (mPrev === mNext) {
      this.tier1Repeats++;
      if (mPrev !== 'none') {
        this.tier1NonNoneRepeats++;
      }
    }
    if (prevSeg.spine.hasBankedBerms && nextSeg.spine.hasBankedBerms) {
      this.tier3BermRepeats++;
    }
  }

  recordSequenceStreaks(segments: readonly TrailSegment[]): void {
    let curKind = 'none';
    let curLen = 0;
    for (let i = 0; i < segments.length; i++) {
      const m = resolveSegmentMacroFeatureBase(segments[i]!);
      if (m !== 'none' && m === curKind) {
        curLen++;
      } else if (m !== 'none') {
        curKind = m;
        curLen = 1;
      } else {
        curKind = 'none';
        curLen = 0;
      }
      if (curLen > this.tier1MaxNonNoneStreak) {
        this.tier1MaxNonNoneStreak = curLen;
      }
    }
  }

  summarize(): FeatureFrequencySummary {
    const n = Math.max(1, this.segmentCount);
    const tier1Frequencies: Record<string, number> = {};
    for (const [k, v] of [...this.tier1Counts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      tier1Frequencies[k] = v / n;
    }
    const spurTotal = [...this.spurThemeCounts.values()].reduce((a, b) => a + b, 0);
    const sideSpurThemeFrequencies: Record<string, number> = {};
    for (const [k, v] of [...this.spurThemeCounts.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      sideSpurThemeFrequencies[k] = spurTotal > 0 ? v / spurTotal : 0;
    }
    const tr = Math.max(1, this.transitionCount);
    return {
      segmentCount: this.segmentCount,
      tier1Frequencies,
      sideSpurThemeFrequencies,
      tier3BankedBermRate: this.bermCount / n,
      transitionCount: this.transitionCount,
      tier1RepeatRate: this.transitionCount > 0 ? this.tier1Repeats / tr : 0,
      tier1NonNoneRepeatRate: this.transitionCount > 0 ? this.tier1NonNoneRepeats / tr : 0,
      tier1MaxNonNoneStreak: this.tier1MaxNonNoneStreak,
      tier3BermRepeatRate: this.transitionCount > 0 ? this.tier3BermRepeats / tr : 0,
    };
  }
}

class ForkContrastAccumulator {
  forkCount = 0;
  distinctStageCount = 0;
  breatherVsIntenseCount = 0;
  readonly deltaHazardPerKm: number[] = [];
  readonly deltaPresentPerKm: number[] = [];
  readonly deltaRewardPointsPerKm: number[] = [];
  readonly deltaPitchDeg: number[] = [];

  recordFork(
    left: TrailSegment,
    leftBake: LayoutBakeResult,
    right: TrailSegment,
    rightBake: LayoutBakeResult,
  ): void {
    if (left.isGoalStage || right.isGoalStage) return;
    this.forkCount++;
    if (left.stageId !== right.stageId) {
      this.distinctStageCount++;
    }
    if (left.stage.pacingRole !== right.stage.pacingRole) {
      this.breatherVsIntenseCount++;
    }
    const lKm = Math.max(0.01, left.length / 1000);
    const rKm = Math.max(0.01, right.length / 1000);
    this.deltaHazardPerKm.push(Math.abs(leftBake.hazardCount / lKm - rightBake.hazardCount / rKm));
    this.deltaPresentPerKm.push(Math.abs(leftBake.presentCount / lKm - rightBake.presentCount / rKm));
    this.deltaRewardPointsPerKm.push(
      Math.abs(leftBake.maxDoublePresentPoints / lKm - rightBake.maxDoublePresentPoints / rKm),
    );
    const leftPitch = measureSegmentGeometry(left).meanPitchDeg;
    const rightPitch = measureSegmentGeometry(right).meanPitchDeg;
    this.deltaPitchDeg.push(Math.abs(leftPitch - rightPitch));
  }

  summarize(): ForkContrastSummary {
    const n = this.forkCount;
    if (n === 0) {
      return {
        forkCount: 0,
        distinctStageRate: 0,
        breatherVsIntenseRate: 0,
        meanDeltaHazardPerKm: 0,
        p95DeltaHazardPerKm: 0,
        meanDeltaPresentPerKm: 0,
        meanDeltaRewardPointsPerKm: 0,
        meanDeltaPitchDeg: 0,
        p95DeltaPitchDeg: 0,
      };
    }
    const mean = (arr: readonly number[]): number =>
      arr.reduce((acc, v) => acc + v, 0) / Math.max(1, arr.length);
    const sortedHaz = [...this.deltaHazardPerKm].sort((a, b) => a - b);
    const sortedPitch = [...this.deltaPitchDeg].sort((a, b) => a - b);
    return {
      forkCount: n,
      distinctStageRate: this.distinctStageCount / n,
      breatherVsIntenseRate: this.breatherVsIntenseCount / n,
      meanDeltaHazardPerKm: mean(this.deltaHazardPerKm),
      p95DeltaHazardPerKm: computeQuantile(sortedHaz, 0.95) ?? 0,
      meanDeltaPresentPerKm: mean(this.deltaPresentPerKm),
      meanDeltaRewardPointsPerKm: mean(this.deltaRewardPointsPerKm),
      meanDeltaPitchDeg: mean(this.deltaPitchDeg),
      p95DeltaPitchDeg: computeQuantile(sortedPitch, 0.95) ?? 0,
    };
  }
}

// ---------------------------------------------------------------------------
// Standalone Pure-Node World Harness
// ---------------------------------------------------------------------------

interface HeadlessWorldHarness {
  readonly trailWindow: TrailWindow;
  readonly mountainField: MountainField;
  readonly layoutEngine: LayoutEngine;
  readonly pools: EntityPools;
  readonly bakeResults: Map<number, LayoutBakeResult>;
  resetWorld(
    seed: number,
    startStageId: string,
    opts?: {
      readonly forkMode?: 'normal' | 'lock' | 'tour';
      readonly progressiveDifficulty?: boolean;
      readonly campaignTree?: CampaignTreeConfig | null;
      readonly startWithLevelEntry?: boolean;
      readonly pacingMode?: PacingExperimentMode;
    },
  ): void;
  advanceToChild(child: TrailSegment): void;
}

function createHeadlessWorldHarness(
  initialStageId: string,
  stageResolver?: (id: string) => StageDef | undefined,
  pacingMode: PacingExperimentMode = DEFAULT_PACING_EXPERIMENT_MODE,
): HeadlessWorldHarness {
  const pools = new EntityPools();
  const layoutEngine = new LayoutEngine(1);
  layoutEngine.setPacingMode(pacingMode);
  const bakeResults = new Map<number, LayoutBakeResult>();
  let mountainField: MountainField | undefined;
  let ready = false;

  const onSegmentCreated = (segment: TrailSegment): void => {
    if (!ready) return;
    const res = layoutEngine.bakeSegment(segment, pools, mountainField);
    bakeResults.set(segment.id, res);
  };

  const trailWindow = new TrailWindow(
    1,
    initialStageId,
    onSegmentCreated,
    stageResolver,
    false,
    PROGRESSIVE_DIFFICULTY_TUNING,
    'normal',
    null,
    pacingMode,
  );
  mountainField = new MountainField(trailWindow);
  ready = true;

  return {
    trailWindow,
    mountainField,
    layoutEngine,
    pools,
    bakeResults,
    resetWorld(seed, startStageId, opts) {
      const nextPacing = opts?.pacingMode ?? pacingMode;
      pools.clear();
      bakeResults.clear();
      layoutEngine.reset(seed, nextPacing);
      mountainField!.setWorldSeed(seed);
      trailWindow.reset(seed, startStageId, {
        forkMode: opts?.forkMode ?? 'normal',
        progressiveDifficulty: opts?.progressiveDifficulty ?? false,
        campaignTree: opts?.campaignTree ?? null,
        startWithLevelEntry: opts?.startWithLevelEntry ?? false,
        pacingMode: nextPacing,
      });
    },
    advanceToChild(child) {
      const advanceS = Math.min(child.length * 0.5, DEFAULT_FORK_PRUNE_DISTANCE_M + 5);
      child.sampleSpineFrame(advanceS, _frameScratch);
      const res = trailWindow.updateProgression(
        child.id,
        advanceS,
        DEFAULT_FORK_PRUNE_DISTANCE_M,
        _frameScratch.posX,
        _frameScratch.posZ,
      );
      for (let i = 0; i < res.prunedIds.length; i++) {
        const pid = res.prunedIds[i]!;
        pools.pruneBySegment(pid);
        layoutEngine.pruneSegment(pid);
        bakeResults.delete(pid);
      }
    },
  };
}

function collectCandidateSpines(
  segment: TrailSegment,
  mountainField: MountainField,
): readonly SpineView[] | undefined {
  _segSpinesScratch.length = 0;
  mountainField.collectSpinesInBounds(
    segment.boundsMinX,
    segment.boundsMaxX,
    segment.boundsMinZ,
    segment.boundsMaxZ,
    MACRO_SPINE_QUERY_PAD_M + 30,
    _segSpinesScratch,
  );
  return _segSpinesScratch.length > 0 ? _segSpinesScratch : undefined;
}

function appendEntityGapsAlongChain(
  chainPositions: readonly SegmentEntityPositions[],
  chainLengths: readonly number[],
  gapStore: Record<EntitySpacingClass, number[]>,
): void {
  const classes: readonly EntitySpacingClass[] = [
    'hazards',
    'lethalHazards',
    'presents',
    'ramps',
    'slalomGates',
    'deliveryZones',
  ];
  for (let c = 0; c < classes.length; c++) {
    const cls = classes[c]!;
    let offsetM = 0;
    let prevGlobalS: number | null = null;
    for (let segIdx = 0; segIdx < chainPositions.length; segIdx++) {
      const arr = chainPositions[segIdx]![cls];
      for (let i = 0; i < arr.length; i++) {
        const gS = offsetM + arr[i]!;
        if (prevGlobalS !== null) {
          const gap = gS - prevGlobalS;
          if (gap >= 0) {
            gapStore[cls].push(gap);
          }
        }
        prevGlobalS = gS;
      }
      offsetM += chainLengths[segIdx]!;
    }
  }
}

function buildSpacingSummary(
  totalCount: number,
  totalKm: number,
  gaps: readonly number[],
): EntitySpacingSummary {
  const sorted = [...gaps].sort((a, b) => a - b);
  const meanGapM =
    sorted.length > 0 ? sorted.reduce((acc, v) => acc + v, 0) / sorted.length : null;
  return {
    totalCount,
    countPerKm: totalKm > 0 ? totalCount / totalKm : 0,
    gapSampleCount: sorted.length,
    meanGapM,
    p5GapM: computeQuantile(sorted, 0.05),
    p95GapM: computeQuantile(sorted, 0.95),
    gini: computeGiniCoefficient(sorted),
  };
}

// ---------------------------------------------------------------------------
// Engine 1: Per-Stage Expressive Range Analysis
// ---------------------------------------------------------------------------

export function runStageEra(
  stageId: string,
  options: {
    readonly seeds: number;
    readonly baseSeed?: number;
    readonly skierDef?: SkierDef;
    readonly pacing?: PacingExperimentMode;
  },
): StageEraSummary {
  const stage = getStageDef(stageId);
  if (!stage) {
    throw new Error(`Unknown stageId '${stageId}'. Available: ${STAGE_ORDER.join(', ')}`);
  }
  const seeds = Math.max(1, Math.trunc(options.seeds));
  const baseSeed = options.baseSeed ?? 2026;
  const skierDef = options.skierDef ?? getSkierDef(DEFAULT_SKIER_ID) ?? SKIER_FOX;
  const pacing: PacingExperimentMode = options.pacing ?? DEFAULT_PACING_EXPERIMENT_MODE;

  const harness = createHeadlessWorldHarness(stageId, undefined, pacing);
  const seedRng = new SeededRng(baseSeed).fork(`era_stage_${stageId}`);

  let segmentsEvaluated = 0;
  let totalLengthM = 0;
  let pitchDegSum = 0;
  let halfWidthSum = 0;
  let maxCurvatureRibbonRatio = 0;
  let curvatureIntegralTotal = 0;
  let yawReversalsTotal = 0;
  let navigableFracSum = 0;
  let minCrossSectionMaxGapM = Infinity;
  let minStraddlingGapM: number | null = null;

  let creaturesTotal = 0;
  const entityTotals: Record<EntitySpacingClass, number> = {
    hazards: 0,
    lethalHazards: 0,
    presents: 0,
    ramps: 0,
    slalomGates: 0,
    deliveryZones: 0,
  };
  const entityGaps: Record<EntitySpacingClass, number[]> = {
    hazards: [],
    lethalHazards: [],
    presents: [],
    ramps: [],
    slalomGates: [],
    deliveryZones: [],
  };

  const safeXClearancesAll: number[] = [];
  const sightlineLeadsAll: number[] = [];
  let sightlineTargetsChecked = 0;
  let sightlineViolationCount = 0;
  const sightlineViolationsByKind: Record<SightlineTargetKind, number> = {
    lethal_hazard: 0,
    crevasse_rim: 0,
    ramp_lip: 0,
    fork_apex: 0,
  };
  const sampleViolations: SightlineViolation[] = [];

  let safeXEnvelopeViolations = 0;
  let safeXPinchWalls = 0;
  let impassableWalls = 0;
  let unreachablePresents = 0;
  const samplePinchFindings: PinchWallFinding[] = [];

  const features = new FeatureAccumulator();
  const forkContrast = new ForkContrastAccumulator();

  const evaluatePureSegment = (
    seg: TrailSegment,
    prevSeg: TrailSegment | null,
  ): SegmentEntityPositions => {
    const bake = harness.bakeResults.get(seg.id);
    const segSpines = collectCandidateSpines(seg, harness.mountainField);
    const geom = measureSegmentGeometry(seg);
    const pos = collectSegmentEntityPositions(seg, harness.pools);
    const pinch = validateSegmentPinchWalls(
      seg,
      harness.pools,
      harness.mountainField,
      segSpines,
      skierDef.stats.collisionRadius,
    );
    const sight = validateSegmentSightlines(seg, harness.pools, harness.mountainField, {
      prevSegment: prevSeg,
      skierDef,
      candidateSpines: segSpines,
    });

    segmentsEvaluated++;
    totalLengthM += geom.lengthM;
    pitchDegSum += geom.meanPitchDeg;
    halfWidthSum += geom.meanHalfWidthM;
    if (geom.maxCurvatureRibbonRatio > maxCurvatureRibbonRatio) {
      maxCurvatureRibbonRatio = geom.maxCurvatureRibbonRatio;
    }
    curvatureIntegralTotal += geom.curvatureIntegralRad;
    yawReversalsTotal += geom.yawReversals;
    navigableFracSum += pinch.navigableCorridorWidthFrac;
    if (pinch.minCrossSectionMaxGapM < minCrossSectionMaxGapM) {
      minCrossSectionMaxGapM = pinch.minCrossSectionMaxGapM;
    }
    if (
      pinch.minStraddlingGapM !== null &&
      (minStraddlingGapM === null || pinch.minStraddlingGapM < minStraddlingGapM)
    ) {
      minStraddlingGapM = pinch.minStraddlingGapM;
    }

    entityTotals.hazards += bake?.hazardCount ?? pos.hazards.length;
    entityTotals.lethalHazards += pos.lethalHazards.length;
    entityTotals.presents += bake?.presentCount ?? pos.presents.length;
    entityTotals.ramps += bake?.rampCount ?? pos.ramps.length;
    entityTotals.slalomGates += bake?.slalomGateCount ?? pos.slalomGates.length;
    entityTotals.deliveryZones += bake?.deliveryZoneCount ?? pos.deliveryZones.length;
    creaturesTotal += bake?.creatureCount ?? 0;

    for (let i = 0; i < pinch.safeXClearancesM.length; i++) {
      safeXClearancesAll.push(pinch.safeXClearancesM[i]!);
    }
    safeXEnvelopeViolations += pinch.safeXEnvelopeViolations;
    safeXPinchWalls += pinch.safeXPinchWalls;
    impassableWalls += pinch.impassableWalls;
    unreachablePresents += pinch.unreachablePresents;
    for (let i = 0; i < pinch.findings.length && samplePinchFindings.length < 10; i++) {
      samplePinchFindings.push(pinch.findings[i]!);
    }

    sightlineTargetsChecked += sight.targetCount;
    for (let i = 0; i < sight.visibleLeadSecSamples.length; i++) {
      sightlineLeadsAll.push(sight.visibleLeadSecSamples[i]!);
    }
    sightlineViolationCount += sight.violations.length;
    sightlineViolationsByKind.lethal_hazard += sight.violationsByKind.lethal_hazard;
    sightlineViolationsByKind.crevasse_rim += sight.violationsByKind.crevasse_rim;
    sightlineViolationsByKind.ramp_lip += sight.violationsByKind.ramp_lip;
    sightlineViolationsByKind.fork_apex += sight.violationsByKind.fork_apex;
    for (let i = 0; i < sight.violations.length && sampleViolations.length < 10; i++) {
      sampleViolations.push(sight.violations[i]!);
    }

    features.recordSegment(seg);
    return pos;
  };

  for (let sIdx = 0; sIdx < seeds; sIdx++) {
    const runSeed = seedRng.nextInt(1, 0x7fffffff);

    // 1. Pure single-stage locked 3-segment chain (S0 -> S1 -> S2):
    // Evaluating S1 and S2 (both startDistanceM > 0, strictly same stageId) eliminates
    // startDistanceM === 0 forced opening slalom bias, eliminates cross-stage spacing/Gini
    // contamination, and measures genuine same-stage feature streaks (> 2 possible).
    harness.resetWorld(runSeed, stageId, {
      forkMode: 'lock',
      progressiveDifficulty: false,
      campaignTree: null,
      startWithLevelEntry: false,
    });
    const seg0 = harness.trailWindow.curr;
    const seg1 =
      (sIdx & 1) === 0
        ? (harness.trailWindow.nextLeft ?? harness.trailWindow.nextRight)
        : (harness.trailWindow.nextRight ?? harness.trailWindow.nextLeft);

    if (seg1 !== null) {
      harness.advanceToChild(seg1);
      const pos1 = evaluatePureSegment(seg1, harness.trailWindow.prev);
      const seg2 =
        ((sIdx >> 1) & 1) === 0
          ? (harness.trailWindow.nextLeft ?? harness.trailWindow.nextRight)
          : (harness.trailWindow.nextRight ?? harness.trailWindow.nextLeft);

      if (seg2 !== null) {
        const pos2 = evaluatePureSegment(seg2, seg1);
        appendEntityGapsAlongChain([pos1, pos2], [seg1.length, seg2.length], entityGaps);
        features.recordTransition(seg0, seg1);
        features.recordTransition(seg1, seg2);
        features.recordSequenceStreaks([seg0, seg1, seg2]);
      } else {
        appendEntityGapsAlongChain([pos1], [seg1.length], entityGaps);
        features.recordTransition(seg0, seg1);
        features.recordSequenceStreaks([seg0, seg1]);
      }
    } else {
      const pos0 = evaluatePureSegment(seg0, null);
      appendEntityGapsAlongChain([pos0], [seg0.length], entityGaps);
      features.recordSequenceStreaks([seg0]);
    }

    // 2. Real outgoing fork contrast (forkMode: 'normal') comparing nextLeft vs nextRight
    harness.resetWorld(runSeed, stageId, {
      forkMode: 'normal',
      progressiveDifficulty: false,
      campaignTree: null,
      startWithLevelEntry: false,
    });
    const normalCurr = harness.trailWindow.curr;
    const nextLeft = harness.trailWindow.nextLeft;
    const nextRight = harness.trailWindow.nextRight;
    if (normalCurr.fork.hasFork && nextLeft && nextRight) {
      const leftBake = harness.bakeResults.get(nextLeft.id);
      const rightBake = harness.bakeResults.get(nextRight.id);
      if (leftBake && rightBake) {
        forkContrast.recordFork(nextLeft, leftBake, nextRight, rightBake);
      }
    }
  }

  const totalLengthKm = totalLengthM / 1000;
  const sortedClearance = [...safeXClearancesAll].sort((a, b) => a - b);
  const sortedLeads = [...sightlineLeadsAll].sort((a, b) => a - b);

  return {
    stageId: stage.id,
    stageName: stage.shortName,
    seedsEvaluated: seeds,
    segmentsEvaluated,
    totalLengthKm,
    meanSegmentLengthM: totalLengthM / Math.max(1, segmentsEvaluated),
    meanPitchDeg: pitchDegSum / Math.max(1, segmentsEvaluated),
    meanHalfWidthM: halfWidthSum / Math.max(1, segmentsEvaluated),
    maxCurvatureRibbonRatio,
    leniency: {
      safeXClearanceMinM: computeQuantile(sortedClearance, 0),
      safeXClearanceP5M: computeQuantile(sortedClearance, 0.05),
      navigableCorridorWidthFrac: navigableFracSum / Math.max(1, segmentsEvaluated),
      minCrossSectionMaxGapM: Number.isFinite(minCrossSectionMaxGapM) ? minCrossSectionMaxGapM : 0,
    },
    linearity: {
      curvatureIntegralPerKm: totalLengthKm > 0 ? curvatureIntegralTotal / totalLengthKm : 0,
      meanSegmentCurvatureRad: curvatureIntegralTotal / Math.max(1, segmentsEvaluated),
      yawReversalsPerKm: totalLengthKm > 0 ? yawReversalsTotal / totalLengthKm : 0,
    },
    spacing: {
      hazards: buildSpacingSummary(entityTotals.hazards, totalLengthKm, entityGaps.hazards),
      lethalHazards: buildSpacingSummary(
        entityTotals.lethalHazards,
        totalLengthKm,
        entityGaps.lethalHazards,
      ),
      presents: buildSpacingSummary(entityTotals.presents, totalLengthKm, entityGaps.presents),
      ramps: buildSpacingSummary(entityTotals.ramps, totalLengthKm, entityGaps.ramps),
      slalomGates: buildSpacingSummary(
        entityTotals.slalomGates,
        totalLengthKm,
        entityGaps.slalomGates,
      ),
      deliveryZones: buildSpacingSummary(
        entityTotals.deliveryZones,
        totalLengthKm,
        entityGaps.deliveryZones,
      ),
    },
    creaturesPerKm: totalLengthKm > 0 ? creaturesTotal / totalLengthKm : 0,
    features: features.summarize(),
    forkContrast: forkContrast.summarize(),
    sightlines: {
      targetsChecked: sightlineTargetsChecked,
      minVisibleLeadSec: computeQuantile(sortedLeads, 0),
      p5VisibleLeadSec: computeQuantile(sortedLeads, 0.05),
      medianVisibleLeadSec: computeQuantile(sortedLeads, 0.5),
      violationCount: sightlineViolationCount,
      violationRate:
        sightlineTargetsChecked > 0 ? sightlineViolationCount / sightlineTargetsChecked : 0,
      violationsByKind: sightlineViolationsByKind,
      sampleViolations,
    },
    pinchWalls: {
      safeXEnvelopeViolations,
      safeXPinchWalls,
      impassableWalls,
      unreachablePresents,
      minStraddlingGapM,
      sampleFindings: samplePinchFindings,
    },
  };
}

// ---------------------------------------------------------------------------
// Campaign Level Expressive Range Analysis
// ---------------------------------------------------------------------------

function toCampaignTreeConfig(def: CampaignLevelDef): CampaignTreeConfig {
  return {
    levelNumber: def.levelNumber,
    treeDepth: def.treeDepth,
    ...(def.entryHalfWidthM !== undefined ? { entryHalfWidthM: def.entryHalfWidthM } : {}),
    recommendedSkierId: def.recommendedSkierId,
    startStageId: def.startStageId,
    allowedStageIds: def.allowedStageIds,
    modifiers: def.modifiers,
    segmentLengthRangeM: def.segmentLengthRangeM,
    isFinaleLevel: def.levelNumber === CAMPAIGN_LEVELS.length,
    beats: def.beats,
  };
}

export function runCampaignLevelEra(
  levelDef: CampaignLevelDef,
  options: {
    readonly seeds: number;
    readonly baseSeed?: number;
    readonly pacing?: PacingExperimentMode;
  },
): CampaignLevelEraSummary {
  const seeds = Math.max(1, Math.trunc(options.seeds));
  const baseSeed = options.baseSeed ?? 2026;
  const pacing: PacingExperimentMode = options.pacing ?? DEFAULT_PACING_EXPERIMENT_MODE;
  const skierDef = getSkierDef(levelDef.recommendedSkierId) ?? SKIER_FOX;
  const effectiveClockLimitSec = resolveCampaignClockLimitSec(levelDef, pacing);
  const treeCfg = toCampaignTreeConfig(levelDef);
  const harness = createHeadlessWorldHarness(levelDef.startStageId, undefined, pacing);
  const choiceRng = new SeededRng(baseSeed).fork(`campaign_choice_l${levelDef.levelNumber}`);

  let playableSegCount = 0;
  let totalPlayableLengthM = 0;
  let courseLengthSumM = 0;
  let cruiseTimeSumSec = 0;
  let pitchSumDeg = 0;
  let halfWidthSum = 0;
  let hazardsTotal = 0;
  let presentsTotal = 0;
  let deliveryZonesTotal = 0;
  let navigableFracSum = 0;
  let sightlineViolations = 0;
  let safeXEnvelopeViolations = 0;
  let safeXPinchWalls = 0;
  let impassableWalls = 0;
  let unreachablePresents = 0;

  const safeXClearances: number[] = [];
  const sightlineLeads: number[] = [];
  const features = new FeatureAccumulator();
  const forkContrast = new ForkContrastAccumulator();

  for (let sIdx = 0; sIdx < seeds; sIdx++) {
    const levelSeed = deriveCampaignLevelSeed(baseSeed + sIdx * 1009, levelDef.levelNumber, 1);
    harness.resetWorld(levelSeed, levelDef.startStageId, {
      forkMode: 'normal',
      progressiveDifficulty: false,
      campaignTree: treeCfg,
      startWithLevelEntry: true,
    });

    const traversedPlayable: TrailSegment[] = [];
    let courseLenM = harness.trailWindow.curr.length;
    let courseCruiseSec = 0;

    // Estimate entry segment transit time
    {
      const entrySeg = harness.trailWindow.curr;
      const entrySpeeds = estimateCruiseSpeedProfile(
        entrySeg.length,
        4.0,
        (s) => {
          entrySeg.sampleSpineFrame(s, _frameScratch);
          return _frameScratch.pitchRad;
        },
        skierDef,
      );
      let avgV = 0;
      for (let k = 0; k < entrySpeeds.length; k++) avgV += entrySpeeds[k]!;
      courseCruiseSec += entrySeg.length / Math.max(8, avgV / entrySpeeds.length);
    }

    // Advance from level-entry through depth 1..treeDepth until Goal Stage
    const maxSteps = levelDef.treeDepth + 3;
    let prevPlayable: TrailSegment | null = null;
    for (let step = 0; step < maxSteps; step++) {
      const tw = harness.trailWindow;
      const nextSeg: TrailSegment | null =
        tw.nextCenter ??
        (tw.nextLeft && tw.nextRight
          ? choiceRng.nextBool(0.5)
            ? tw.nextLeft
            : tw.nextRight
          : (tw.nextLeft ?? tw.nextRight));
      if (!nextSeg || nextSeg.isGoalStage) {
        break;
      }

      harness.advanceToChild(nextSeg);
      const seg = harness.trailWindow.curr;
      if (seg.isGoalStage) break;

      traversedPlayable.push(seg);
      courseLenM += seg.length;
      playableSegCount++;
      totalPlayableLengthM += seg.length;

      const segSpines = collectCandidateSpines(seg, harness.mountainField);
      const geom = measureSegmentGeometry(seg);
      const bake = harness.bakeResults.get(seg.id);
      const pinch = validateSegmentPinchWalls(
        seg,
        harness.pools,
        harness.mountainField,
        segSpines,
        skierDef.stats.collisionRadius,
      );
      const sight = validateSegmentSightlines(seg, harness.pools, harness.mountainField, {
        prevSegment: harness.trailWindow.prev,
        skierDef,
        candidateSpines: segSpines,
      });

      courseCruiseSec += sight.estimatedTransitSec;

      pitchSumDeg += geom.meanPitchDeg;
      halfWidthSum += geom.meanHalfWidthM;
      hazardsTotal += bake?.hazardCount ?? 0;
      presentsTotal += bake?.presentCount ?? 0;
      deliveryZonesTotal += bake?.deliveryZoneCount ?? 0;
      navigableFracSum += pinch.navigableCorridorWidthFrac;

      for (let i = 0; i < pinch.safeXClearancesM.length; i++) {
        safeXClearances.push(pinch.safeXClearancesM[i]!);
      }
      safeXEnvelopeViolations += pinch.safeXEnvelopeViolations;
      safeXPinchWalls += pinch.safeXPinchWalls;
      impassableWalls += pinch.impassableWalls;
      unreachablePresents += pinch.unreachablePresents;

      for (let i = 0; i < sight.visibleLeadSecSamples.length; i++) {
        sightlineLeads.push(sight.visibleLeadSecSamples[i]!);
      }
      sightlineViolations += sight.violations.length;

      features.recordSegment(seg);
      if (prevPlayable !== null) {
        features.recordTransition(prevPlayable, seg);
      }
      prevPlayable = seg;

      // Measure outgoing 2-way fork contrast inside this campaign chapter
      if (harness.trailWindow.nextLeft && harness.trailWindow.nextRight) {
        const lb = harness.bakeResults.get(harness.trailWindow.nextLeft.id);
        const rb = harness.bakeResults.get(harness.trailWindow.nextRight.id);
        if (lb && rb) {
          forkContrast.recordFork(
            harness.trailWindow.nextLeft,
            lb,
            harness.trailWindow.nextRight,
            rb,
          );
        }
      }
    }

    features.recordSequenceStreaks(traversedPlayable);
    courseLengthSumM += courseLenM;
    cruiseTimeSumSec += courseCruiseSec;
  }

  const totalKm = totalPlayableLengthM / 1000;
  const sortedClearance = [...safeXClearances].sort((a, b) => a - b);
  const sortedLeads = [...sightlineLeads].sort((a, b) => a - b);
  const meanCruiseSec = cruiseTimeSumSec / seeds;

  return {
    levelNumber: levelDef.levelNumber,
    levelId: levelDef.id,
    levelName: levelDef.name,
    band: levelDef.band,
    treeDepth: levelDef.treeDepth,
    clockLimitSec: effectiveClockLimitSec,
    recommendedSkierId: levelDef.recommendedSkierId,
    seedsEvaluated: seeds,
    playableSegmentsEvaluated: playableSegCount,
    meanCourseLengthM: courseLengthSumM / seeds,
    meanEstimatedCruiseTimeSec: meanCruiseSec,
    meanClockHeadroomSec: effectiveClockLimitSec - meanCruiseSec,
    meanPitchDeg: pitchSumDeg / Math.max(1, playableSegCount),
    meanHalfWidthM: halfWidthSum / Math.max(1, playableSegCount),
    hazardsPerKm: totalKm > 0 ? hazardsTotal / totalKm : 0,
    presentsPerKm: totalKm > 0 ? presentsTotal / totalKm : 0,
    deliveryZonesPerKm: totalKm > 0 ? deliveryZonesTotal / totalKm : 0,
    safeXClearanceMinM: computeQuantile(sortedClearance, 0),
    safeXClearanceP5M: computeQuantile(sortedClearance, 0.05),
    navigableCorridorWidthFrac: navigableFracSum / Math.max(1, playableSegCount),
    sightlineMinLeadSec: computeQuantile(sortedLeads, 0),
    sightlineP5LeadSec: computeQuantile(sortedLeads, 0.05),
    sightlineViolations,
    safeXEnvelopeViolations,
    safeXPinchWalls,
    impassableWalls,
    unreachablePresents,
    features: features.summarize(),
    forkContrast: forkContrast.summarize(),
  };
}

export function runCampaignEra(options: {
  readonly seeds: number;
  readonly baseSeed?: number;
  readonly levels?: readonly CampaignLevelDef[];
  readonly pacing?: PacingExperimentMode;
}): CampaignLevelEraSummary[] {
  const levels = options.levels ?? CAMPAIGN_LEVELS;
  return levels.map((levelDef) => runCampaignLevelEra(levelDef, options));
}

// ---------------------------------------------------------------------------
// Engine 4: Danesh Parameter Smoothness Analysis (+/-10% Perturbation)
// ---------------------------------------------------------------------------

/**
 * Produces a perturbed copy of `stage` for Danesh smoothness sensitivity analysis via
 * `TrailWindow`'s `stageResolver` override, returning the effective post-clamp ratio.
 */
export function createPerturbedStageDef(
  stage: StageDef,
  knob: DaneshKnob,
  factor: number,
): { readonly stage: StageDef; readonly effectiveRatio: number } {
  const safeFactor = Math.max(0.05, factor);
  switch (knob) {
    case 'pitchDeg': {
      const minP = clamp(stage.terrain.pitchDeg[0] * safeFactor, 4.5, 40);
      const maxP = clamp(stage.terrain.pitchDeg[1] * safeFactor, minP, 40);
      const baseMid = 0.5 * (stage.terrain.pitchDeg[0] + stage.terrain.pitchDeg[1]);
      const newMid = 0.5 * (minP + maxP);
      return {
        stage: {
          ...stage,
          terrain: {
            ...stage.terrain,
            pitchDeg: [minP, maxP],
          },
        },
        effectiveRatio: baseMid > 1e-6 ? newMid / baseMid : safeFactor,
      };
    }
    case 'halfWidth': {
      const minW = Math.max(5.0, stage.terrain.halfWidth[0] * safeFactor);
      const maxW = Math.max(minW, stage.terrain.halfWidth[1] * safeFactor);
      const baseMid = 0.5 * (stage.terrain.halfWidth[0] + stage.terrain.halfWidth[1]);
      const newMid = 0.5 * (minW + maxW);
      return {
        stage: {
          ...stage,
          terrain: {
            ...stage.terrain,
            halfWidth: [minW, maxW],
          },
        },
        effectiveRatio: baseMid > 1e-6 ? newMid / baseMid : safeFactor,
      };
    }
    case 'obstacleSpacingScale': {
      // Scaling every obstacle rule's spacingM by `factor` is mathematically identical to scaling
      // LayoutEngine's `obstacleSpacingScale` on standalone stage rollouts.
      return {
        stage: {
          ...stage,
          layout: {
            ...stage.layout,
            obstacles: stage.layout.obstacles.map((rule) => ({
              ...rule,
              spacingM: [
                Math.max(4.0, rule.spacingM[0] * safeFactor),
                Math.max(4.0, rule.spacingM[1] * safeFactor),
              ] as const,
            })),
          },
        },
        effectiveRatio: safeFactor,
      };
    }
    case 'slalomGateChance': {
      const base = stage.terrain.slalomGateChance;
      const next = clamp(base * safeFactor, 0, 1);
      return {
        stage: {
          ...stage,
          terrain: {
            ...stage.terrain,
            slalomGateChance: next,
          },
        },
        effectiveRatio: base > 1e-6 ? next / base : safeFactor,
      };
    }
    case 'rampChance': {
      const base = stage.terrain.rampChance;
      const next = clamp(base * safeFactor, 0, 1);
      return {
        stage: {
          ...stage,
          terrain: {
            ...stage.terrain,
            rampChance: next,
          },
        },
        effectiveRatio: base > 1e-6 ? next / base : safeFactor,
      };
    }
    default: {
      const _exhaustive: never = knob;
      throw new Error(`Unhandled Danesh knob: ${String(_exhaustive)}`);
    }
  }
}

const SMOOTHNESS_METRICS = [
  'meanPitchDeg',
  'meanHalfWidthM',
  'hazardsPerKm',
  'presentsPerKm',
  'rampsPerKm',
  'slalomGatesPerKm',
  'navigableWidthFrac',
  'curvaturePerKm',
  'p5VisibleLeadSec',
] as const;

type SmoothnessMetricName = (typeof SMOOTHNESS_METRICS)[number];
type SmoothnessMetricBag = Record<SmoothnessMetricName, number>;

function evaluateSmoothnessSample(
  harness: HeadlessWorldHarness,
  stageId: string,
  fixedSeeds: readonly number[],
): SmoothnessMetricBag {
  let segCount = 0;
  let totalKm = 0;
  let pitchSum = 0;
  let hwSum = 0;
  let hazards = 0;
  let presents = 0;
  let ramps = 0;
  let slalomGates = 0;
  let navSum = 0;
  let curvRadSum = 0;
  const leads: number[] = [];

  for (let i = 0; i < fixedSeeds.length; i++) {
    const seed = fixedSeeds[i]!;
    // Lock fork target to `stageId` so nextLeft & nextRight are BOTH `stageId` with startDistanceM > 0
    // (avoiding the startDistanceM === 0 forced opening slalom gate bias on curr).
    harness.resetWorld(seed, stageId, {
      forkMode: 'lock',
      progressiveDifficulty: false,
      campaignTree: null,
      startWithLevelEntry: false,
    });

    const evalSegs: TrailSegment[] = [];
    if (harness.trailWindow.nextLeft) evalSegs.push(harness.trailWindow.nextLeft);
    if (harness.trailWindow.nextRight) evalSegs.push(harness.trailWindow.nextRight);
    if (evalSegs.length === 0) evalSegs.push(harness.trailWindow.curr);

    for (let k = 0; k < evalSegs.length; k++) {
      const seg = evalSegs[k]!;
      const bake = harness.bakeResults.get(seg.id);
      const geom = measureSegmentGeometry(seg);
      const segSpines = collectCandidateSpines(seg, harness.mountainField);
      const pinch = validateSegmentPinchWalls(
        seg,
        harness.pools,
        harness.mountainField,
        segSpines,
        SKIER_FOX.stats.collisionRadius,
      );
      const sight = validateSegmentSightlines(seg, harness.pools, harness.mountainField, {
        prevSegment: harness.trailWindow.curr,
        candidateSpines: segSpines,
      });

      segCount++;
      totalKm += geom.lengthM / 1000;
      pitchSum += geom.meanPitchDeg;
      hwSum += geom.meanHalfWidthM;
      hazards += bake?.hazardCount ?? 0;
      presents += bake?.presentCount ?? 0;
      ramps += bake?.rampCount ?? 0;
      slalomGates += bake?.slalomGateCount ?? 0;
      navSum += pinch.navigableCorridorWidthFrac;
      curvRadSum += geom.curvatureIntegralRad;
      for (let j = 0; j < sight.visibleLeadSecSamples.length; j++) {
        leads.push(sight.visibleLeadSecSamples[j]!);
      }
    }
  }

  const safeSegs = Math.max(1, segCount);
  const safeKm = Math.max(1e-4, totalKm);
  leads.sort((a, b) => a - b);

  return {
    meanPitchDeg: pitchSum / safeSegs,
    meanHalfWidthM: hwSum / safeSegs,
    hazardsPerKm: hazards / safeKm,
    presentsPerKm: presents / safeKm,
    rampsPerKm: ramps / safeKm,
    slalomGatesPerKm: slalomGates / safeKm,
    navigableWidthFrac: navSum / safeSegs,
    curvaturePerKm: curvRadSum / safeKm,
    p5VisibleLeadSec: computeQuantile(leads, 0.05) ?? 0,
  };
}

/**
 * Runs Danesh parameter smoothness perturbation (+/-10% by default) over fixed seeds for a stage
 * via `TrailWindow`'s `stageResolver` override.
 */
export function runDaneshSmoothness(
  stageId: string,
  options: {
    readonly seeds: number;
    readonly baseSeed?: number;
    readonly perturbFrac?: number;
    readonly knobs?: readonly DaneshKnob[];
    readonly pacing?: PacingExperimentMode;
  },
): StageSmoothnessSummary {
  const baseStage = getStageDef(stageId);
  if (!baseStage) {
    throw new Error(`Unknown stageId '${stageId}'. Available: ${STAGE_ORDER.join(', ')}`);
  }
  const seeds = Math.max(1, Math.trunc(options.seeds));
  const baseSeed = options.baseSeed ?? 2026;
  const perturbFrac = clamp(options.perturbFrac ?? DANESH_DEFAULT_PERTURB_FRAC, 0.01, 0.5);
  const knobs = options.knobs ?? DANESH_KNOBS;
  const pacing: PacingExperimentMode = options.pacing ?? DEFAULT_PACING_EXPERIMENT_MODE;

  const seedRng = new SeededRng(baseSeed).fork(`danesh_${stageId}`);
  const fixedSeeds: number[] = [];
  for (let i = 0; i < seeds; i++) {
    fixedSeeds.push(seedRng.nextInt(1, 0x7fffffff));
  }

  let activeStageOverride: StageDef | null = null;
  const harness = createHeadlessWorldHarness(
    stageId,
    (id) => (id === stageId && activeStageOverride !== null ? activeStageOverride : getStageDef(id)),
    pacing,
  );

  const baseline = evaluateSmoothnessSample(harness, stageId, fixedSeeds);
  const knobResults: DaneshKnobSensitivity[] = [];

  for (let k = 0; k < knobs.length; k++) {
    const knob = knobs[k]!;
    const minusPerturb = createPerturbedStageDef(baseStage, knob, 1 - perturbFrac);
    const plusPerturb = createPerturbedStageDef(baseStage, knob, 1 + perturbFrac);
    const relParamDelta = plusPerturb.effectiveRatio - minusPerturb.effectiveRatio;

    activeStageOverride = minusPerturb.stage;
    const minusBag = evaluateSmoothnessSample(harness, stageId, fixedSeeds);
    activeStageOverride = plusPerturb.stage;
    const plusBag = evaluateSmoothnessSample(harness, stageId, fixedSeeds);
    activeStageOverride = null;

    const metrics: DaneshMetricSensitivity[] = [];
    let maxAbsSensitivity = 0;
    let highSensitivityCount = 0;

    for (let m = 0; m < SMOOTHNESS_METRICS.length; m++) {
      const metricName = SMOOTHNESS_METRICS[m]!;
      const bVal = baseline[metricName];
      const mVal = minusBag[metricName];
      const pVal = plusBag[metricName];
      const { delta, normalizedSensitivity } = computeNormalizedSensitivity(
        bVal,
        mVal,
        pVal,
        relParamDelta,
      );
      const absS = Math.abs(normalizedSensitivity);
      if (absS > maxAbsSensitivity) maxAbsSensitivity = absS;
      const highSensitivity = absS > DANESH_HIGH_SENSITIVITY_THRESHOLD;
      if (highSensitivity) highSensitivityCount++;
      metrics.push({
        metric: metricName,
        baseline: bVal,
        minusValue: mVal,
        plusValue: pVal,
        delta,
        normalizedSensitivity,
        highSensitivity,
      });
    }

    knobResults.push({
      knob,
      perturbFrac,
      effectiveRelDelta: relParamDelta,
      maxAbsSensitivity,
      highSensitivityCount,
      metrics,
    });
  }

  return {
    stageId,
    seedsEvaluated: seeds,
    perturbFrac,
    knobs: knobResults,
  };
}

// ---------------------------------------------------------------------------
// Top-Level Report Orchestrator
// ---------------------------------------------------------------------------

export function runEraReport(options: EraReportOptions): EraReport {
  const startMs = performance.now();
  const seeds = Math.max(1, Math.trunc(options.seeds));
  const baseSeed = options.baseSeed ?? 2026;
  const stageIds = options.stages && options.stages.length > 0 ? options.stages : STAGE_ORDER;
  const includeCampaign = Boolean(options.includeCampaign);
  const includeSmoothness = Boolean(options.includeSmoothness);
  const pacing: PacingExperimentMode = options.pacing ?? DEFAULT_PACING_EXPERIMENT_MODE;
  // Keep smoothness and campaign bounded smoothly when --seeds is very large unless overridden
  const smoothnessSeeds = Math.max(1, Math.trunc(options.smoothnessSeeds ?? Math.min(seeds, 20)));
  const campaignSeeds = Math.max(1, Math.trunc(options.campaignSeeds ?? Math.min(seeds, 20)));

  const stageSummaries: StageEraSummary[] = [];
  for (let i = 0; i < stageIds.length; i++) {
    stageSummaries.push(runStageEra(stageIds[i]!, { seeds, baseSeed, pacing }));
  }

  const campaignSummaries = includeCampaign
    ? runCampaignEra({ seeds: campaignSeeds, baseSeed, pacing })
    : [];

  const smoothnessSummaries: StageSmoothnessSummary[] = [];
  if (includeSmoothness) {
    for (let i = 0; i < stageIds.length; i++) {
      smoothnessSummaries.push(
        runDaneshSmoothness(stageIds[i]!, {
          seeds: smoothnessSeeds,
          baseSeed,
          perturbFrac: options.smoothnessPerturbFrac,
          pacing,
        }),
      );
    }
  }

  return {
    generatedAtIso: new Date().toISOString(),
    elapsedMs: performance.now() - startMs,
    config: {
      seeds,
      baseSeed,
      stages: [...stageIds],
      includeCampaign,
      includeSmoothness,
      smoothnessSeeds,
      campaignSeeds,
      pacing,
    },
    stages: stageSummaries,
    campaign: campaignSummaries,
    smoothness: smoothnessSummaries,
  };
}
