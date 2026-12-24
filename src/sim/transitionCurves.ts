import { clamp, lerp, smootherstep, smoothstep } from '../core/math';
import { LEVEL_TRANSITION_TUNING } from '../content/campaignLevels';

export interface WhiteoutOpeningSample {
  whiteout: number;
  daylight: number;
  dropAltitudeM: number;
}

export function evaluateWhiteoutClosingIntensity(closeP: number): number {
  return smootherstep(0, 1, closeP);
}

export function evaluateWhiteoutOpeningFrame(
  openP: number,
  out: WhiteoutOpeningSample,
): WhiteoutOpeningSample {
  const openS = smoothstep(0.05, 1.0, openP);
  const clearT = 1 - Math.pow(1 - openS, 1.4);
  out.whiteout = lerp(1, LEVEL_TRANSITION_TUNING.whiteoutTouchdownResidual, clearT);
  out.daylight = smootherstep(0.04, 0.4, openP);
  const normDesc = clamp(openP / 0.96, 0, 1);
  out.dropAltitudeM = LEVEL_TRANSITION_TUNING.angelDropHeightM * Math.pow(1 - normDesc, 2.35);
  return out;
}

export function evaluateWhiteoutTailIntensity(tailP: number): number {
  return LEVEL_TRANSITION_TUNING.whiteoutTouchdownResidual * (1 - smoothstep(0, 1, tailP));
}

export function evaluateAngelCameraWeight(
  phase: string,
  angelPhase: string,
  angelProgress: number,
): number {
  if (angelPhase !== 'descending') return 0;
  if (phase === 'hold' || angelProgress < 0.7) return 1;
  return 1 - smootherstep(0.7, 1.0, angelProgress);
}
