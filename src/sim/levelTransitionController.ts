import type { EventBus } from '../core/eventBus';
import { clamp, lerp, smoothstep, smootherstep } from '../core/math';
import { LEVEL_TRANSITION_TUNING, type GoalGateChoice } from '../content/campaignLevels';
import type {
  CampaignController,
  GoalGateTransition,
  LevelStartSnapshot,
} from './campaignController';
import {
  createMutablePlayerIntent,
  type LevelTransitionKind,
  type LevelTransitionPhase,
  type LevelTransitionTheme,
  type PlayerIntent,
  type SimEventMap,
} from './contracts';

/**
 * Pure headless whiteout-and-angels and arrival-banner transition state machine
 * owned by `SkiSimulation`. Coordinates timing, timeout braking intent,
 * angel descent/departure progress, and `LEVEL_TIMED_OUT` / `GOAL_GATE_ENTERED` emission.
 */
export class LevelTransitionController {
  private phase: LevelTransitionPhase = 'none';
  private kind: LevelTransitionKind = 'none';
  private theme: LevelTransitionTheme = 'whiteout_angels';
  private elapsedSec = 0;
  private closingSec = 0;
  private holdSec = 0;
  private openingSec = 0;
  private dismissSec = 0;
  private angelDepartActive = false;
  private angelDepartElapsedSec = 0;
  private angelDepartSec = 0;
  private whiteoutTailActive = false;
  private whiteoutTailElapsedSec = 0;
  private whiteoutTailSec = 0;
  private lastCommittedGoalSegmentId = -1;
  private readonly intentScratch = createMutablePlayerIntent();

  private readonly evLevelTimedOut = {
    levelNumber: 1,
    attemptNumber: 1,
    revertedScore: 0,
  };
  private readonly evGoalGateEntered: {
    choice: 'next' | 'replay' | 'restart';
    fromLevel: number;
    toLevel: number | null;
    enteredEndless: boolean;
  } = {
    choice: 'next',
    fromLevel: 1,
    toLevel: 2,
    enteredEndless: false,
  };

  getPhase(): LevelTransitionPhase {
    return this.phase;
  }

  getKind(): LevelTransitionKind {
    return this.kind;
  }

  isHolding(): boolean {
    return this.phase === 'hold';
  }

  isClosing(): boolean {
    return this.phase === 'closing';
  }

  isAwaitingPushOff(): boolean {
    return this.phase === 'awaiting_push_off';
  }

  blocksStartPushOff(): boolean {
    return (
      this.theme === 'whiteout_angels' &&
      (this.phase === 'closing' || this.phase === 'hold' || this.phase === 'opening')
    );
  }

  getTimeoutClosingIntent(): PlayerIntent | null {
    return this.phase === 'closing' && this.kind === 'timeout' ? this.intentScratch : null;
  }

  getAngelCameraWeight(campaignController: CampaignController): number {
    const tr = campaignController.state.transition;
    if (tr.angelPhase !== 'descending') return 0;
    if (this.phase === 'hold' || tr.angelProgress < 0.70) return 1;
    return 1 - smootherstep(0.70, 1.0, tr.angelProgress);
  }

  cancel(campaignController: CampaignController): void {
    this.phase = 'none';
    this.kind = 'none';
    this.theme = 'whiteout_angels';
    this.elapsedSec = 0;
    this.closingSec = 0;
    this.holdSec = 0;
    this.openingSec = 0;
    this.dismissSec = 0;
    this.angelDepartActive = false;
    this.angelDepartElapsedSec = 0;
    this.angelDepartSec = 0;
    this.whiteoutTailActive = false;
    this.whiteoutTailElapsedSec = 0;
    this.whiteoutTailSec = 0;
    campaignController.clearTransition();
  }

  resetGoalSegmentLatch(): void {
    this.lastCommittedGoalSegmentId = -1;
  }

  canCommitGoalSegment(goalSegmentId: number): boolean {
    return goalSegmentId >= 0 && this.lastCommittedGoalSegmentId !== goalSegmentId;
  }

  beginTimeout(
    campaignController: CampaignController,
    eventBus: EventBus<SimEventMap>,
  ): void {
    const c = campaignController.state;
    const snap = campaignController.getSnapshot();
    const nextAttempt = Math.max(1, c.attemptNumber) + 1;

    this.evLevelTimedOut.levelNumber = c.levelNumber;
    this.evLevelTimedOut.attemptNumber = c.attemptNumber;
    this.evLevelTimedOut.revertedScore = snap.score;
    eventBus.emit('LEVEL_TIMED_OUT', this.evLevelTimedOut);

    this.phase = 'closing';
    this.kind = 'timeout';
    this.theme = 'whiteout_angels';
    this.elapsedSec = 0;
    this.closingSec = LEVEL_TRANSITION_TUNING.timeoutClosingSec;
    this.holdSec = LEVEL_TRANSITION_TUNING.timeoutHoldSec;
    this.openingSec = LEVEL_TRANSITION_TUNING.timeoutOpeningSec;
    this.dismissSec = LEVEL_TRANSITION_TUNING.timeoutDismissSec;
    this.angelDepartActive = false;
    this.angelDepartElapsedSec = 0;
    this.angelDepartSec = 0;
    this.whiteoutTailActive = false;
    this.whiteoutTailElapsedSec = 0;
    this.whiteoutTailSec = 0;
    this.intentScratch.steer = 0;
    this.intentScratch.pointerSteerDelta = 0;
    this.intentScratch.brake = true;
    this.intentScratch.brakeAmount = 0.55;

    campaignController.setTransitionContext(
      'timeout',
      'whiteout_angels',
      'whiteout',
      c.levelNumber,
      c.levelName,
      c.band,
      nextAttempt,
      snap.score,
    );
    campaignController.setTransitionFrame('closing', 'whiteout', 0);
    campaignController.setTransitionWhiteout(0);
    campaignController.setTransitionWhiteoutDaylight(0);
    campaignController.setTransitionAngelState('none', 0, 0);
  }

  resolveSeamlessGoalGate(
    goalSegmentId: number,
    choice: GoalGateChoice,
    campaignController: CampaignController,
    eventBus: EventBus<SimEventMap>,
    totals: Readonly<LevelStartSnapshot>,
  ): GoalGateTransition {
    const fromLevel = campaignController.state.levelNumber || 1;
    const transition = campaignController.resolveGateChoice(
      choice,
      totals.score,
      totals.deliveredTotal,
      totals.goldenPickupsTotal,
      true,
    );

    this.lastCommittedGoalSegmentId = goalSegmentId;
    this.evGoalGateEntered.choice = choice;
    this.evGoalGateEntered.fromLevel = fromLevel;
    this.evGoalGateEntered.toLevel =
      transition.kind === 'enter_endless' ? null : transition.levelDef.levelNumber;
    this.evGoalGateEntered.enteredEndless = transition.kind === 'enter_endless';
    eventBus.emit('GOAL_GATE_ENTERED', this.evGoalGateEntered);

    return transition;
  }

  beginChapterBanner(
    campaignController: CampaignController,
    kind: 'next' | 'replay' | 'restart' = 'next',
  ): void {
    const c = campaignController.state;
    this.phase = 'opening';
    this.kind = kind;
    this.theme = 'dawn_banner';
    this.elapsedSec = 0;
    this.closingSec = 0;
    this.holdSec = 0;
    this.openingSec = LEVEL_TRANSITION_TUNING.arrivalBannerDurationSec;
    this.angelDepartActive = false;
    this.angelDepartElapsedSec = 0;
    this.angelDepartSec = 0;
    this.whiteoutTailActive = false;
    this.whiteoutTailElapsedSec = 0;
    this.whiteoutTailSec = 0;
    campaignController.setTransitionContext(
      kind,
      'dawn_banner',
      'banner',
      c.levelNumber,
      c.levelName,
      c.band,
      c.attemptNumber,
      campaignController.getSnapshot().score,
    );
    campaignController.setTransitionWhiteout(0);
    campaignController.setTransitionWhiteoutDaylight(0);
    campaignController.setTransitionAngelState('none', 0, 0);
    campaignController.setTransitionFrame('opening', 'banner', 0);
  }

  beginArrivalBanner(
    choice: GoalGateChoice,
    transition: GoalGateTransition,
    campaignController: CampaignController,
  ): void {
    this.phase = 'opening';
    this.kind = transition.kind === 'enter_endless' ? 'endless' : choice;
    this.theme = 'dawn_banner';
    this.elapsedSec = 0;
    this.closingSec = 0;
    this.holdSec = 0;
    this.openingSec = LEVEL_TRANSITION_TUNING.arrivalBannerDurationSec;
    this.angelDepartActive = false;
    this.angelDepartElapsedSec = 0;
    this.angelDepartSec = 0;
    this.whiteoutTailActive = false;
    this.whiteoutTailElapsedSec = 0;
    this.whiteoutTailSec = 0;
    campaignController.setTransitionWhiteout(0);
    campaignController.setTransitionWhiteoutDaylight(0);
    campaignController.setTransitionAngelState('none', 0, 0);

    if (transition.kind === 'enter_endless') {
      campaignController.setTransitionContext(
        'endless',
        'dawn_banner',
        'banner',
        transition.fromLevel,
        '',
        'jackalope',
        1,
        transition.snapshot.score,
      );
    } else if (choice === 'next') {
      campaignController.setTransitionContext(
        'next',
        'dawn_banner',
        'banner',
        transition.levelDef.levelNumber,
        transition.levelDef.name,
        transition.levelDef.band,
        campaignController.state.attemptNumber,
        transition.snapshot.score,
      );
    } else if (choice === 'replay') {
      campaignController.setTransitionContext(
        'replay',
        'dawn_banner',
        'banner',
        transition.fromLevel,
        transition.levelDef.name,
        transition.levelDef.band,
        campaignController.state.attemptNumber,
        transition.snapshot.score,
      );
    } else {
      campaignController.setTransitionContext(
        'restart',
        'dawn_banner',
        'banner',
        transition.levelDef.levelNumber,
        transition.levelDef.name,
        transition.levelDef.band,
        campaignController.state.attemptNumber,
        transition.snapshot.score,
      );
    }
    campaignController.setTransitionFrame('opening', 'banner', 0);
  }

  stepHold(dt: number, campaignController: CampaignController): void {
    this.elapsedSec += dt;
    campaignController.setTransitionWhiteout(1);
    campaignController.setTransitionWhiteoutDaylight(0);
    campaignController.setTransitionAngelState(
      'descending',
      0,
      LEVEL_TRANSITION_TUNING.angelDropHeightM,
    );
    if (this.elapsedSec >= this.holdSec) {
      this.phase = 'opening';
      this.elapsedSec = 0;
      campaignController.setTransitionFrame('opening', 'angels', 0);
    } else {
      const holdP = clamp(this.elapsedSec / Math.max(1e-4, this.holdSec), 0, 1);
      campaignController.setTransitionFrame('hold', 'angels', holdP);
    }
  }

  /** Returns `true` when the campaign clock should remain frozen during the opening reveal. */
  stepOpening(dt: number, campaignController: CampaignController): boolean {
    if (this.phase !== 'opening') return false;
    this.elapsedSec += dt;
    const openP = clamp(this.elapsedSec / Math.max(1e-4, this.openingSec), 0, 1);
    if (this.theme === 'dawn_banner') {
      if (this.elapsedSec >= this.openingSec) {
        this.cancel(campaignController);
        return false;
      }
      campaignController.setTransitionFrame('opening', 'banner', openP);
      return false;
    }
    if (this.elapsedSec >= this.openingSec) {
      this.phase = 'awaiting_push_off';
      this.elapsedSec = 0;
      this.angelDepartActive = true;
      this.angelDepartElapsedSec = 0;
      this.angelDepartSec = LEVEL_TRANSITION_TUNING.angelDepartSec;
      this.whiteoutTailActive = true;
      this.whiteoutTailElapsedSec = 0;
      this.whiteoutTailSec =
        LEVEL_TRANSITION_TUNING.angelDepartSec +
        LEVEL_TRANSITION_TUNING.whiteoutClearAfterDepartSec;
      campaignController.setTransitionFrame('awaiting_push_off', 'angels', 0);
      campaignController.setTransitionWhiteout(LEVEL_TRANSITION_TUNING.whiteoutTouchdownResidual);
      campaignController.setTransitionWhiteoutDaylight(1);
      campaignController.setTransitionAngelState('departing', 0, 0);
      return false;
    }
    const openS = smoothstep(0.05, 1.0, openP);
    const clearT = 1 - Math.pow(1 - openS, 1.4);
    const whiteout = lerp(1, LEVEL_TRANSITION_TUNING.whiteoutTouchdownResidual, clearT);
    const daylight = smootherstep(0.04, 0.40, openP);
    const normDesc = clamp(openP / 0.96, 0, 1);
    const dropAlt = LEVEL_TRANSITION_TUNING.angelDropHeightM * Math.pow(1 - normDesc, 2.35);
    campaignController.setTransitionFrame('opening', 'angels', openP);
    campaignController.setTransitionWhiteout(whiteout);
    campaignController.setTransitionWhiteoutDaylight(daylight);
    campaignController.setTransitionAngelState('descending', openP, dropAlt);
    return true;
  }

  beginDismissIfAwaiting(campaignController: CampaignController): boolean {
    if (this.phase !== 'awaiting_push_off') return false;
    this.phase = 'dismissing';
    this.elapsedSec = 0;
    this.dismissSec = LEVEL_TRANSITION_TUNING.timeoutDismissSec;
    campaignController.setTransitionFrame('dismissing', 'angels', 0);
    return true;
  }

  stepDismissing(dt: number, campaignController: CampaignController): void {
    if (this.phase !== 'dismissing') return;
    this.elapsedSec += dt;
    if (this.elapsedSec >= this.dismissSec) {
      if (this.angelDepartActive || this.whiteoutTailActive) {
        this.phase = 'none';
        this.kind = 'none';
        this.elapsedSec = 0;
        campaignController.clearTransitionUiPhase();
      } else {
        this.cancel(campaignController);
      }
      return;
    }
    const dismissP = clamp(this.elapsedSec / Math.max(1e-4, this.dismissSec), 0, 1);
    campaignController.setTransitionFrame('dismissing', 'angels', dismissP);
  }

  stepAngelDepart(dt: number, campaignController: CampaignController): void {
    if (this.angelDepartActive) {
      this.angelDepartElapsedSec += dt;
      if (this.angelDepartElapsedSec >= this.angelDepartSec) {
        this.angelDepartActive = false;
        this.angelDepartElapsedSec = 0;
        campaignController.setTransitionAngelState('none', 0, 0);
      } else {
        const departP = clamp(
          this.angelDepartElapsedSec / Math.max(1e-4, this.angelDepartSec),
          0,
          1,
        );
        campaignController.setTransitionAngelState('departing', departP, 0);
      }
    }

    if (this.whiteoutTailActive) {
      this.whiteoutTailElapsedSec += dt;
      if (this.whiteoutTailElapsedSec >= this.whiteoutTailSec) {
        this.whiteoutTailActive = false;
        this.whiteoutTailElapsedSec = 0;
        campaignController.setTransitionWhiteout(0);
      } else {
        const tailP = clamp(
          this.whiteoutTailElapsedSec / Math.max(1e-4, this.whiteoutTailSec),
          0,
          1,
        );
        const whiteout =
          LEVEL_TRANSITION_TUNING.whiteoutTouchdownResidual * (1 - smoothstep(0, 1, tailP));
        campaignController.setTransitionWhiteout(whiteout);
      }
    }

    if (!this.angelDepartActive && !this.whiteoutTailActive && this.phase === 'none') {
      campaignController.clearTransition();
    }
  }

  /**
   * Advances the whiteout closing phase. When complete, executes `onExecuteWorldSwap`,
   * transitions into `'hold'`, and returns `true` so the caller can stop the tick early.
   */
  stepClosing(
    dt: number,
    campaignController: CampaignController,
    onExecuteWorldSwap: () => void,
  ): boolean {
    if (this.phase !== 'closing') return false;
    this.elapsedSec += dt;
    const closeP = clamp(this.elapsedSec / Math.max(1e-4, this.closingSec), 0, 1);
    if (this.elapsedSec >= this.closingSec) {
      onExecuteWorldSwap();
      this.phase = 'hold';
      this.elapsedSec = 0;
      campaignController.setTransitionFrame('hold', 'angels', 0);
      campaignController.setTransitionWhiteout(1);
      campaignController.setTransitionWhiteoutDaylight(0);
      campaignController.setTransitionAngelState(
        'descending',
        0,
        LEVEL_TRANSITION_TUNING.angelDropHeightM,
      );
      return true;
    }
    campaignController.setTransitionFrame('closing', 'whiteout', closeP);
    campaignController.setTransitionWhiteout(smootherstep(0, 1, closeP));
    campaignController.setTransitionWhiteoutDaylight(0);
    return false;
  }
}
