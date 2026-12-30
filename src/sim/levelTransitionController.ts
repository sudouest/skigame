import type { EventBus } from '../core/eventBus';
import { clamp } from '../core/math';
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
import {
  evaluateAngelCameraWeight,
  evaluateWhiteoutClosingIntensity,
  evaluateWhiteoutOpeningFrame,
  evaluateWhiteoutTailIntensity,
  type WhiteoutOpeningSample,
} from './transitionCurves';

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
  private continueDismissAfterOpening = false;
  private lastCommittedGoalSegmentId = -1;
  private readonly intentScratch = createMutablePlayerIntent();
  private readonly openingSampleScratch: WhiteoutOpeningSample = {
    whiteout: 0,
    daylight: 0,
    dropAltitudeM: 0,
  };

  private readonly evLevelTimedOut = {
    levelNumber: 1,
    attemptNumber: 1,
    revertedScore: 0,
  };
  private readonly evLevelCrevasseFall = {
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
    return this.phase === 'closing' && (this.kind === 'timeout' || this.kind === 'crevasse')
      ? this.intentScratch
      : null;
  }

  getAngelCameraWeight(campaignController: CampaignController): number {
    const tr = campaignController.state.transition;
    return evaluateAngelCameraWeight(this.phase, tr.angelPhase, tr.angelProgress);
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
    this.continueDismissAfterOpening = false;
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
    this.beginWhiteoutReplay('timeout', campaignController, eventBus);
  }

  beginCrevasseReplay(
    campaignController: CampaignController,
    eventBus: EventBus<SimEventMap>,
  ): void {
    this.beginWhiteoutReplay('crevasse', campaignController, eventBus);
  }

  private beginWhiteoutReplay(
    kind: 'timeout' | 'crevasse',
    campaignController: CampaignController,
    eventBus: EventBus<SimEventMap>,
  ): void {
    const c = campaignController.state;
    const snap = campaignController.getSnapshot();
    const nextAttempt = Math.max(1, c.attemptNumber) + 1;

    if (kind === 'timeout') {
      this.evLevelTimedOut.levelNumber = c.levelNumber;
      this.evLevelTimedOut.attemptNumber = c.attemptNumber;
      this.evLevelTimedOut.revertedScore = snap.score;
      eventBus.emit('LEVEL_TIMED_OUT', this.evLevelTimedOut);
    } else {
      this.evLevelCrevasseFall.levelNumber = c.levelNumber;
      this.evLevelCrevasseFall.attemptNumber = c.attemptNumber;
      this.evLevelCrevasseFall.revertedScore = snap.score;
      eventBus.emit('LEVEL_CREVASSE_FALL', this.evLevelCrevasseFall);
    }

    this.phase = 'closing';
    this.kind = kind;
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
      kind,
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

  private resetBannerState(
    kind: LevelTransitionKind,
    campaignController: CampaignController,
  ): void {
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
    this.continueDismissAfterOpening = false;
    campaignController.setTransitionWhiteout(0);
    campaignController.setTransitionWhiteoutDaylight(0);
    campaignController.setTransitionAngelState('none', 0, 0);
  }

  beginChapterBanner(
    campaignController: CampaignController,
    kind: 'next' | 'replay' | 'restart' = 'next',
  ): void {
    const c = campaignController.state;
    this.resetBannerState(kind, campaignController);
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
    campaignController.setTransitionFrame('opening', 'banner', 0);
  }

  beginContinueBanner(
    campaignController: CampaignController,
    stageName: string,
    score: number,
  ): void {
    const c = campaignController.state;
    this.resetBannerState('continue', campaignController);
    this.openingSec = LEVEL_TRANSITION_TUNING.continueBannerEnterSec;
    if (c.active) {
      campaignController.setTransitionContext(
        'continue',
        'dawn_banner',
        'banner',
        c.levelNumber,
        c.levelName,
        c.band,
        c.attemptNumber,
        score,
        stageName,
      );
    } else {
      campaignController.setTransitionContext(
        'continue',
        'dawn_banner',
        'banner',
        0,
        '',
        'jackalope',
        1,
        score,
        stageName,
      );
    }
    campaignController.setTransitionFrame('opening', 'banner', 0);
  }

  beginArrivalBanner(
    choice: GoalGateChoice,
    transition: GoalGateTransition,
    campaignController: CampaignController,
  ): void {
    this.resetBannerState(transition.kind === 'enter_endless' ? 'endless' : choice, campaignController);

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
        if (this.kind === 'continue') {
          if (this.continueDismissAfterOpening) {
            this.phase = 'dismissing';
            this.elapsedSec = 0;
            this.dismissSec = LEVEL_TRANSITION_TUNING.timeoutDismissSec;
            this.continueDismissAfterOpening = false;
            campaignController.setTransitionFrame('dismissing', 'banner', 0);
          } else {
            this.phase = 'awaiting_push_off';
            this.elapsedSec = 0;
            campaignController.setTransitionFrame('awaiting_push_off', 'banner', 0);
          }
          return false;
        }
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
    const sample = evaluateWhiteoutOpeningFrame(openP, this.openingSampleScratch);
    campaignController.setTransitionFrame('opening', 'angels', openP);
    campaignController.setTransitionWhiteout(sample.whiteout);
    campaignController.setTransitionWhiteoutDaylight(sample.daylight);
    campaignController.setTransitionAngelState('descending', openP, sample.dropAltitudeM);
    return true;
  }

  beginDismissIfAwaiting(campaignController: CampaignController): boolean {
    if (this.phase === 'opening' && this.theme === 'dawn_banner' && this.kind === 'continue') {
      this.continueDismissAfterOpening = true;
      return true;
    }
    if (this.phase !== 'awaiting_push_off') return false;
    this.phase = 'dismissing';
    this.elapsedSec = 0;
    this.dismissSec = LEVEL_TRANSITION_TUNING.timeoutDismissSec;
    const stage = this.theme === 'dawn_banner' ? 'banner' : 'angels';
    campaignController.setTransitionFrame('dismissing', stage, 0);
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
    const stage = this.theme === 'dawn_banner' ? 'banner' : 'angels';
    campaignController.setTransitionFrame('dismissing', stage, dismissP);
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
        campaignController.setTransitionWhiteout(evaluateWhiteoutTailIntensity(tailP));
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
    campaignController.setTransitionWhiteout(evaluateWhiteoutClosingIntensity(closeP));
    campaignController.setTransitionWhiteoutDaylight(0);
    return false;
  }
}
