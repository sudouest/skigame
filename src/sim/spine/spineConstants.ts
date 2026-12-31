import { degToRad, wrapAngle } from '../../core/math';
import type {
  CrevasseBridgeStyle,
  CrevasseCrossingKind,
  PisteSurfaceType,
  SideSpurTheme,
} from '../../content/types';
import type {
  SpineCorridorSideView,
  SpineFrameOut,
  SpineMacroNodesView,
} from '../contracts';

export const POLYLINE_SPACING_M = 3.0;
export const SPINE_LUT_STEP_M = 1.0;
export const MACRO_NODE_STEP_M = 16;
export const MACRO_LEAF_EXTENSION_M = 224;
export const CORRIDOR_NODE_STEP_M = 12;
export const CORRIDOR_MAX_AMP_TO_RADIUS = 0.70;
export const INNER_WALL_RAMP_LENGTH_M = 25;
export const SEAM_NOSE_RADIUS_M = 1.5;
export const MAX_CURVATURE_RIBBON_RATIO = 0.4;
export const SAFE_CURVATURE_RATIO = 0.395;
export const RIEMANN_KERNEL_NORM = 35 / 32;
export const HALFPIPE_ENVELOPE_RAMP_M = 24;

export interface NarrowPinchSpan {
  readonly startS: number;
  readonly endS: number;
  readonly rampM: number;
  readonly targetHalfWidth: number;
}

export const HALFPIPE_FLOOR_HALF_W_M = 2.8;
export const HALFPIPE_MAX_OUTER_X_M = 10.8;
export const HALFPIPE_WALL_EXPONENT = 1.5;
export const HALFPIPE_REF_WALL_HEIGHT_M = 4.15;
export const HALFPIPE_REF_WALL_RUN_M = 8.0;
export const HALFPIPE_WEAVE_HALF_PERIOD_M = 56;
export const SIDE_SPUR_DEFAULT_PEAK_OFFSET_M = 46.0;
export const SIDE_SPUR_MIN_SPAN_M = 240;
export const SIDE_SPUR_MAX_SPAN_M = 360;
export const SIDE_SPUR_MIN_ISLAND_GAP_M = 6.0;
export const SIDE_SPUR_OVERLAP_CORE_PAD_M = 2.0;
export const SIDE_SPUR_RELIEF_MIN_START_M = 28.0;
export const SIDE_SPUR_RELIEF_RAMP_M = 20.0;
export const SIDE_SPUR_MAX_CURVATURE_RATIO = 0.385;
export const SIDE_SPUR_MAX_YAW_RAD = degToRad(58);
export const SIDE_SPUR_MIN_PITCH_RAD = -degToRad(38);
export const SIDE_SPUR_MAX_PITCH_RAD = -degToRad(5);
export const SIDE_SPUR_MAX_RETRIES = 4;
export const SIDE_SPUR_RETRY_SCALE = 0.9;
export const SIDE_SPUR_SAMPLE_COUNT = 320;
export const SIDE_SPUR_POWDER_GULLY_DEPTH_M = 2.5;

export const DEG_TO_RAD = Math.PI / 180;
export const TWO_PI = Math.PI * 2;
export const THREE_PI = Math.PI * 3;

export function wrapAngleFast(rad: number): number {
  if (rad >= -Math.PI && rad < Math.PI) return rad;
  if (rad >= Math.PI && rad < THREE_PI) return rad - TWO_PI;
  if (rad >= -THREE_PI && rad < -Math.PI) return rad + TWO_PI;
  return wrapAngle(rad);
}

export function evalHermitePosY(
  lutPosY: Float64Array,
  lutSinPitch: Float32Array,
  i0: number,
  i1: number,
  span: number,
  t: number,
): number {
  const y0 = lutPosY[i0]!;
  const y1 = lutPosY[i1]!;
  if (span <= 1e-6) return y0;
  const t2 = t * t;
  const t3 = t2 * t;
  const m0 = lutSinPitch[i0]! * span;
  const m1 = lutSinPitch[i1]! * span;
  return (
    (2 * t3 - 3 * t2 + 1) * y0 +
    (t3 - 2 * t2 + t) * m0 +
    (-2 * t3 + 3 * t2) * y1 +
    (t3 - t2) * m1
  );
}

export interface IslandDividerConfig {
  readonly startS: number;
  readonly endS: number;
  readonly maxHalfWidth: number;
  readonly maxHeight: number;
  readonly leftLaneSurface: PisteSurfaceType;
  readonly rightLaneSurface: PisteSurfaceType;
}

export interface OverlapParentWaveParams {
  readonly parentLength: number;
  readonly mogulPhaseA: number;
  readonly mogulPhaseB: number;
  readonly mogulAmplitude: number;
  readonly pisteWavePhaseA: number;
  readonly pisteWavePhaseB: number;
  readonly pisteWaveAmplitude: number;
}

export interface CustomSpinePolyline {
  readonly length: number;
  readonly lutStep: number;
  readonly lutCount: number;
  readonly lutPosX: Float64Array;
  readonly lutPosY: Float64Array;
  readonly lutPosZ: Float64Array;
  readonly lutYaw: Float32Array;
  readonly lutPitch: Float32Array;
  readonly lutBank: Float32Array;
  readonly lutCurvature: Float32Array;
  readonly lutHalfWidth: Float32Array;
  readonly lutDividerHalfWidth: Float32Array;
  readonly skirtWidth: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly maxHalfWidth: number;
  readonly endHalfWidth: number;
  readonly peakOffsetM: number;
  readonly sideSign: -1 | 1;
  readonly parentStartS: number;
  readonly parentEndS: number;
  readonly reliefStartS: number;
  readonly reliefEndS: number;
  readonly reliefRampM: number;
  readonly lutParentS?: Float32Array;
  readonly lutParentD?: Float32Array;
  readonly lutParentYaw?: Float32Array;
  readonly lutParentPitch?: Float32Array;
  readonly lutParentHw?: Float32Array;
  readonly overlapParentWaves?: OverlapParentWaveParams;
}

export type StageRolledMacroFeature =
  | { readonly kind: 'none' }
  | { readonly kind: 'islandDivider' }
  | { readonly kind: 'halfpipe' }
  | {
      readonly kind: 'crevasse';
      readonly crossing: CrevasseCrossingKind;
      readonly bridgeStyle: CrevasseBridgeStyle;
      readonly startS: number;
      readonly endS: number;
      readonly offsetFrac: number;
    }
  | { readonly kind: 'sideSpur'; readonly spurTheme: SideSpurTheme };

export interface StageRolledTerrainFeature {
  readonly macro: StageRolledMacroFeature;
  readonly bankedBerm: boolean;
}

export interface MutableMacroNodes extends SpineMacroNodesView {
  useUpstreamExt: boolean;
  useDownstreamExt: boolean;
  upBoundsMinX: number;
  upBoundsMaxX: number;
  upBoundsMinZ: number;
  upBoundsMaxZ: number;
  downBoundsMinX: number;
  downBoundsMaxX: number;
  downBoundsMinZ: number;
  downBoundsMaxZ: number;
}

export interface MutableCorridorSide extends SpineCorridorSideView {
  boundsMinX: number;
  boundsMaxX: number;
  boundsMinZ: number;
  boundsMaxZ: number;
}

export interface TightTurnBuildContext {
  readonly tightYawByHalfStep: Float64Array;
  readonly tightKByHalfStep: Float64Array;
  readonly tightEnvByHalfStep: Float64Array;
  hasTightTurns: boolean;
  pinchCurvatureDamp: number;
}

export interface HalfpipeWeaveSpineInput {
  readonly seed: number;
  readonly featureStartS: number;
  readonly featureEndS: number;
  getHalfpipeEnvelopeRampM(): number;
}

export interface SideSpurOverlapSource {
  readonly length: number;
  readonly parentStartS: number;
  readonly parentEndS: number;
  readonly spurReliefStartS: number;
  readonly spurReliefEndS: number;
  sampleOverlapInfo(
    s: number,
    out: { parentS: number; parentD: number; parentHw: number; spurHw: number },
  ): boolean;
}

export interface SideSpurWeaveSource extends SideSpurOverlapSource {
  readonly seed: number;
}

export interface ConvergentSideSpurParent {
  readonly length: number;
  readonly seed: number;
  readonly stage: { readonly terrain: { readonly bankingFactor: number } };
  sampleSpineFrame(s: number, out: SpineFrameOut): void;
  getOverlapWaveParams(): OverlapParentWaveParams;
}
