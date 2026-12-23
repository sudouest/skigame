import { clampFinite, nonNegativeFiniteOr, smootherstep } from '../core/math';
import type { LevelTransitionState } from '../sim/contracts';

export type BottomMessageId =
  | 'timeout'
  | 'banner_next'
  | 'banner_replay'
  | 'banner_restart'
  | 'banner_endless'
  | 'goal_complete'
  | 'goal_finale'
  | 'push_off'
  | 'controls_hint';

/**
 * Controls how a bottom-anchored HUD message enters and settles:
 * - 'two_stage': Fades in at screen center showing only the hero heading, floats down,
 *   then shrinks the heading while expanding/fading in the secondary details.
 * - 'float_down': Fades in at screen center with full text, then floats down to the bottom.
 * - 'bottom_fade': Fades in directly at its resting bottom position with full text.
 */
export type BottomMessageStyle = 'two_stage' | 'float_down' | 'bottom_fade';

export interface BottomMessageMotionConfig {
  readonly style: BottomMessageStyle;
  readonly liftVh: number;
  readonly fadeInSec: number;
  readonly centerHoldSec: number;
  readonly floatDownSec: number;
  readonly heroShrinkSec: number;
  readonly detailsExpandDelaySec: number;
  readonly detailsExpandSec: number;
  readonly detailsFadeDelaySec: number;
  readonly detailsFadeSec: number;
  readonly heroScaleBoost: number;
  readonly restingHeroOpacity: number;
  readonly restingHeroMarginBottomPx: number;
  readonly detailsMaxHeightPx: number;
}

export interface BottomMessageMotionOut {
  cardOpacity: number;
  cardLift: number;
  heroWeight: number;
  detailsExpand: number;
  detailsOpacity: number;
}

export function createBottomMessageMotionOut(): BottomMessageMotionOut {
  return {
    cardOpacity: 0,
    cardLift: 0,
    heroWeight: 0,
    detailsExpand: 1,
    detailsOpacity: 1,
  };
}

const BANNER_TWO_STAGE_CONFIG: BottomMessageMotionConfig = {
  style: 'two_stage',
  liftVh: 40,
  fadeInSec: 0.18,
  centerHoldSec: 0.35,
  floatDownSec: 0.55,
  heroShrinkSec: 0.38,
  detailsExpandDelaySec: 0.06,
  detailsExpandSec: 0.34,
  detailsFadeDelaySec: 0.16,
  detailsFadeSec: 0.24,
  heroScaleBoost: 0.52,
  restingHeroOpacity: 0.78,
  restingHeroMarginBottomPx: 3,
  detailsMaxHeightPx: 64,
};

const GOAL_TWO_STAGE_CONFIG: BottomMessageMotionConfig = {
  style: 'two_stage',
  liftVh: 40,
  fadeInSec: 0.22,
  centerHoldSec: 0.45,
  floatDownSec: 0.72,
  heroShrinkSec: 0.38,
  detailsExpandDelaySec: 0.06,
  detailsExpandSec: 0.38,
  detailsFadeDelaySec: 0.16,
  detailsFadeSec: 0.28,
  heroScaleBoost: 0.14,
  restingHeroOpacity: 1,
  restingHeroMarginBottomPx: 3,
  detailsMaxHeightPx: 140,
};

/**
 * Declarative per-message presentation table.
 * Edit a single entry's `style` or timing fields here to retune or opt out any message.
 */
export const BOTTOM_MESSAGE_PRESENTATIONS: Readonly<
  Record<BottomMessageId, BottomMessageMotionConfig>
> = {
  // Phase-locked to the whiteout/angels timeline when style === 'two_stage'.
  timeout: {
    style: 'two_stage',
    liftVh: 40,
    fadeInSec: 0.26,
    centerHoldSec: 0.26,
    floatDownSec: 1.13,
    heroShrinkSec: 0.42,
    detailsExpandDelaySec: 0.08,
    detailsExpandSec: 0.38,
    detailsFadeDelaySec: 0.35,
    detailsFadeSec: 0.51,
    heroScaleBoost: 0.92,
    restingHeroOpacity: 0.78,
    restingHeroMarginBottomPx: 3,
    detailsMaxHeightPx: 64,
  },
  banner_next: { ...BANNER_TWO_STAGE_CONFIG },
  banner_replay: { ...BANNER_TWO_STAGE_CONFIG },
  banner_restart: { ...BANNER_TWO_STAGE_CONFIG },
  banner_endless: { ...BANNER_TWO_STAGE_CONFIG },
  goal_complete: { ...GOAL_TWO_STAGE_CONFIG },
  goal_finale: { ...GOAL_TWO_STAGE_CONFIG },
  push_off: {
    style: 'bottom_fade',
    liftVh: 36,
    fadeInSec: 0.18,
    centerHoldSec: 0.28,
    floatDownSec: 0.52,
    heroShrinkSec: 0,
    detailsExpandDelaySec: 0,
    detailsExpandSec: 0,
    detailsFadeDelaySec: 0,
    detailsFadeSec: 0,
    heroScaleBoost: 0,
    restingHeroOpacity: 1,
    restingHeroMarginBottomPx: 0,
    detailsMaxHeightPx: 0,
  },
  controls_hint: {
    style: 'bottom_fade',
    liftVh: 40,
    fadeInSec: 0.22,
    centerHoldSec: 0.45,
    floatDownSec: 0.65,
    heroShrinkSec: 0,
    detailsExpandDelaySec: 0,
    detailsExpandSec: 0,
    detailsFadeDelaySec: 0,
    detailsFadeSec: 0,
    heroScaleBoost: 0,
    restingHeroOpacity: 1,
    restingHeroMarginBottomPx: 0,
    detailsMaxHeightPx: 0,
  },
};

export function getTransitionMessageId(tr: LevelTransitionState): BottomMessageId {
  switch (tr.kind) {
    case 'timeout':
      return 'timeout';
    case 'replay':
      return 'banner_replay';
    case 'restart':
      return 'banner_restart';
    case 'endless':
      return 'banner_endless';
    case 'next':
    case 'none':
    default:
      return 'banner_next';
  }
}

export function getBottomMessageConfig(
  id: BottomMessageId,
  overrides?: Partial<Record<BottomMessageId, BottomMessageMotionConfig>>,
): BottomMessageMotionConfig {
  return overrides?.[id] ?? BOTTOM_MESSAGE_PRESENTATIONS[id];
}

export function evaluateBottomMessageMotion(
  elapsedSec: number,
  config: BottomMessageMotionConfig,
  out: BottomMessageMotionOut,
  prefersReducedMotion = false,
  fadeOutOpacity = 1,
): BottomMessageMotionOut {
  const t = nonNegativeFiniteOr(elapsedSec, 0);
  const fadeInSec = nonNegativeFiniteOr(config.fadeInSec, 0);
  const fadeIn = fadeInSec > 0 ? smootherstep(0, fadeInSec, t) : 1;
  out.cardOpacity = fadeIn * clampFinite(fadeOutOpacity, 0, 1, 1);

  if (prefersReducedMotion || config.style === 'bottom_fade') {
    out.cardLift = 0;
    out.heroWeight = 0;
    out.detailsExpand = 1;
    out.detailsOpacity = 1;
    return out;
  }

  const settleStart = nonNegativeFiniteOr(config.centerHoldSec, 0);
  const floatDownSec = nonNegativeFiniteOr(config.floatDownSec, 0);
  const settleEnd = settleStart + floatDownSec;
  out.cardLift = floatDownSec > 0 ? 1 - smootherstep(settleStart, settleEnd, t) : 0;

  if (config.style === 'float_down') {
    out.heroWeight = 0;
    out.detailsExpand = 1;
    out.detailsOpacity = 1;
    return out;
  }

  const heroShrinkSec = nonNegativeFiniteOr(config.heroShrinkSec, 0);
  out.heroWeight =
    heroShrinkSec > 0 ? 1 - smootherstep(settleEnd, settleEnd + heroShrinkSec, t) : 0;

  const expandStart = settleEnd + nonNegativeFiniteOr(config.detailsExpandDelaySec, 0);
  const detailsExpandSec = nonNegativeFiniteOr(config.detailsExpandSec, 0);
  out.detailsExpand =
    detailsExpandSec > 0
      ? smootherstep(expandStart, expandStart + detailsExpandSec, t)
      : t >= expandStart
        ? 1
        : 0;

  const fadeStart = settleEnd + nonNegativeFiniteOr(config.detailsFadeDelaySec, 0);
  const detailsFadeSec = nonNegativeFiniteOr(config.detailsFadeSec, 0);
  out.detailsOpacity =
    detailsFadeSec > 0
      ? smootherstep(fadeStart, fadeStart + detailsFadeSec, t)
      : t >= fadeStart
        ? 1
        : 0;

  return out;
}
