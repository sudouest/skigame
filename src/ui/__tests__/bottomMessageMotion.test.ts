import { describe, expect, it } from 'vitest';
import { createInactiveLevelTransitionState } from '../../sim/contracts';
import {
  BOTTOM_MESSAGE_PRESENTATIONS,
  createBottomMessageMotionOut,
  evaluateBottomMessageMotion,
  getBottomMessageConfig,
  getTransitionMessageId,
  type BottomMessageId,
  type BottomMessageMotionConfig,
} from '../bottomMessageMotion';

describe('bottomMessageMotion', () => {
  it('defines declarative presentation configs for every bottom-anchored message', () => {
    const expectedStyles: Record<BottomMessageId, BottomMessageMotionConfig['style']> = {
      timeout: 'two_stage',
      banner_continue: 'two_stage',
      banner_next: 'two_stage',
      banner_replay: 'two_stage',
      banner_restart: 'two_stage',
      banner_endless: 'two_stage',
      goal_complete: 'two_stage',
      goal_finale: 'two_stage',
      push_off: 'bottom_fade',
      controls_hint: 'bottom_fade',
    };

    for (const [id, style] of Object.entries(expectedStyles) as Array<
      [BottomMessageId, BottomMessageMotionConfig['style']]
    >) {
      const cfg = BOTTOM_MESSAGE_PRESENTATIONS[id];
      expect(cfg).toBeDefined();
      expect(cfg.style).toBe(style);
      expect(cfg.liftVh).toBeGreaterThanOrEqual(0);
    }
  });

  it('maps transition kinds to message ids and applies per-message overrides', () => {
    const base = createInactiveLevelTransitionState();
    expect(getTransitionMessageId({ ...base, kind: 'timeout' })).toBe('timeout');
    expect(getTransitionMessageId({ ...base, kind: 'continue' })).toBe('banner_continue');
    expect(getTransitionMessageId({ ...base, kind: 'next' })).toBe('banner_next');
    expect(getTransitionMessageId({ ...base, kind: 'replay' })).toBe('banner_replay');
    expect(getTransitionMessageId({ ...base, kind: 'restart' })).toBe('banner_restart');
    expect(getTransitionMessageId({ ...base, kind: 'endless' })).toBe('banner_endless');
    expect(getTransitionMessageId({ ...base, kind: 'none' })).toBe('banner_next');

    const override: BottomMessageMotionConfig = {
      ...BOTTOM_MESSAGE_PRESENTATIONS.push_off,
      style: 'float_down',
    };
    expect(getBottomMessageConfig('push_off', { push_off: override }).style).toBe('float_down');
    expect(getBottomMessageConfig('controls_hint', { push_off: override }).style).toBe(
      'bottom_fade',
    );
  });

  it('evaluates two-stage center hero -> float down -> shrink/expand -> resting lifecycle', () => {
    const cfg = BOTTOM_MESSAGE_PRESENTATIONS.goal_complete;
    const out = createBottomMessageMotionOut();

    // Negative elapsed time clamps cleanly to 0
    evaluateBottomMessageMotion(-0.5, cfg, out);
    expect(out.cardOpacity).toBe(0);
    expect(out.cardLift).toBe(1);
    expect(out.heroWeight).toBe(1);
    expect(out.detailsExpand).toBe(0);
    expect(out.detailsOpacity).toBe(0);

    // Mid center hold: visible hero-only at screen center
    evaluateBottomMessageMotion(0.3, cfg, out);
    expect(out.cardOpacity).toBe(1);
    expect(out.cardLift).toBe(1);
    expect(out.heroWeight).toBe(1);
    expect(out.detailsExpand).toBe(0);
    expect(out.detailsOpacity).toBe(0);

    // Mid float-down: descending while details remain hidden
    evaluateBottomMessageMotion(cfg.centerHoldSec + cfg.floatDownSec * 0.5, cfg, out);
    expect(out.cardLift).toBeGreaterThan(0);
    expect(out.cardLift).toBeLessThan(1);
    expect(out.heroWeight).toBe(1);
    expect(out.detailsExpand).toBe(0);
    expect(out.detailsOpacity).toBe(0);

    // Mid stage-2 shrink/expand/fade
    const settleEnd = cfg.centerHoldSec + cfg.floatDownSec;
    evaluateBottomMessageMotion(settleEnd + 0.22, cfg, out);
    expect(out.cardLift).toBe(0);
    expect(out.heroWeight).toBeGreaterThan(0);
    expect(out.heroWeight).toBeLessThan(1);
    expect(out.detailsExpand).toBeGreaterThan(0);
    expect(out.detailsExpand).toBeLessThan(1);
    expect(out.detailsOpacity).toBeGreaterThan(0);
    expect(out.detailsOpacity).toBeLessThan(1);

    // Settled resting state with external fade-out applied
    evaluateBottomMessageMotion(settleEnd + 1.0, cfg, out, false, 0.4);
    expect(out.cardOpacity).toBeCloseTo(0.4, 5);
    expect(out.cardLift).toBe(0);
    expect(out.heroWeight).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);
  });

  it('evaluates float_down, bottom_fade, prefersReducedMotion, and zero-duration configs', () => {
    const out = createBottomMessageMotionOut();

    // float_down keeps full text while descending
    const floatCfg: BottomMessageMotionConfig = {
      ...BOTTOM_MESSAGE_PRESENTATIONS.controls_hint,
      style: 'float_down',
    };
    evaluateBottomMessageMotion(0.1, floatCfg, out);
    expect(out.cardOpacity).toBeGreaterThan(0);
    expect(out.cardOpacity).toBeLessThan(1);
    expect(out.cardLift).toBe(1);
    expect(out.heroWeight).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);

    evaluateBottomMessageMotion(floatCfg.centerHoldSec + floatCfg.floatDownSec * 0.5, floatCfg, out);
    expect(out.cardLift).toBeGreaterThan(0);
    expect(out.cardLift).toBeLessThan(1);

    evaluateBottomMessageMotion(floatCfg.centerHoldSec + floatCfg.floatDownSec + 0.1, floatCfg, out);
    expect(out.cardLift).toBe(0);

    // bottom_fade (default for controls_hint / push_off) never lifts or collapses
    const fadeCfg = BOTTOM_MESSAGE_PRESENTATIONS.controls_hint;
    evaluateBottomMessageMotion(0.1, fadeCfg, out);
    expect(out.cardOpacity).toBeGreaterThan(0);
    expect(out.cardLift).toBe(0);
    expect(out.heroWeight).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);

    // prefersReducedMotion collapses all styles to in-place fade
    evaluateBottomMessageMotion(0.1, BOTTOM_MESSAGE_PRESENTATIONS.banner_next, out, true);
    expect(out.cardLift).toBe(0);
    expect(out.heroWeight).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);

    // Zero durations resolve immediately without NaN
    const instantCfg: BottomMessageMotionConfig = {
      ...BOTTOM_MESSAGE_PRESENTATIONS.banner_next,
      fadeInSec: 0,
      centerHoldSec: 0,
      floatDownSec: 0,
      heroShrinkSec: 0,
      detailsExpandDelaySec: 0,
      detailsExpandSec: 0,
      detailsFadeDelaySec: 0,
      detailsFadeSec: 0,
    };
    evaluateBottomMessageMotion(0, instantCfg, out);
    expect(out.cardOpacity).toBe(1);
    expect(out.cardLift).toBe(0);
    expect(out.heroWeight).toBe(0);
    expect(out.detailsExpand).toBe(1);
    expect(out.detailsOpacity).toBe(1);
  });

  it('sanitizes NaN/Infinity inputs without propagating NaN outputs (BUG-UI-02)', () => {
    const out = evaluateBottomMessageMotion(
      Number.NaN,
      BOTTOM_MESSAGE_PRESENTATIONS.banner_next,
      createBottomMessageMotionOut(),
      false,
      Number.NaN,
    );
    expect(Number.isFinite(out.cardOpacity)).toBe(true);
    expect(Number.isFinite(out.cardLift)).toBe(true);
    expect(Number.isFinite(out.heroWeight)).toBe(true);
    expect(Number.isFinite(out.detailsExpand)).toBe(true);
    expect(Number.isFinite(out.detailsOpacity)).toBe(true);
    expect(out.cardOpacity).toBe(0);
    expect(out.cardLift).toBe(1);
  });
});
