import {
  ENDLESS_DAY_NIGHT_CYCLE_SEC,
  LEVEL_TRANSITION_TUNING,
  computeEndlessDayNightProgress,
} from '../content/campaignLevels';
import {
  type SunsetClockTuning,
} from '../content/gameplayTuning';
import { clamp, damp, lerp, smootherstep } from '../core/math';
import type { CampaignController } from './campaignController';
import type { GameMode, LevelTransitionPhase } from './contracts';
import { resolveRunModePolicy } from './runModePolicy';

export interface DaylightClockState {
  gameMode: GameMode;
  elapsedSec: number;
  distanceM: number;
  gameOver: boolean;
  clockEnabled: boolean;
  timeRemainingSec: number;
  maxTimeSec: number;
  clockDrainRate: number;
  sunsetProgress: number;
}

export type ClockStepResult = 'ok' | 'campaign_timeout' | 'sunset_game_over';

export interface DaylightClockOptions {
  readonly autoTimerEnabled: boolean;
  readonly initialClockSec: number;
  readonly maxClockSec: number;
  readonly sunsetClockTuning: SunsetClockTuning;
}

export function computeClockUrgencySunsetProgress(timeRemainingSec: number): number {
  return 1 - clamp((timeRemainingSec - 4) / 62, 0, 1);
}

/**
 * Pure headless daylight/sunset clock, dawn sweep, and endless day-night cycle
 * controller owned by `SkiSimulation`. Zero allocations during `stepClock`.
 */
export class DaylightClockController {
  private autoTimerEnabled: boolean;
  private readonly initialClockSec: number;
  private readonly maxClockSec: number;
  private readonly sunsetClockTuning: SunsetClockTuning;

  private dawnSweepActive = false;
  private dawnSweepStartSunset = 0;
  private dawnSweepElapsedSec = 0;
  private dawnSweepDurationSec = 0;
  private dawnClockGraceSec = 0;
  private endlessDayCycleSec = 0;

  constructor(options: DaylightClockOptions) {
    this.autoTimerEnabled = options.autoTimerEnabled;
    this.initialClockSec = options.initialClockSec;
    this.maxClockSec = options.maxClockSec;
    this.sunsetClockTuning = options.sunsetClockTuning;
  }

  getAutoTimerEnabled(): boolean {
    return this.autoTimerEnabled;
  }

  getInitialClockSec(): number {
    return this.initialClockSec;
  }

  getMaxClockSec(): number {
    return this.maxClockSec;
  }

  setAutoTimerEnabled(
    enabled: boolean,
    state: DaylightClockState,
    inGoalStage: boolean,
  ): void {
    this.autoTimerEnabled = enabled;
    if (!state.clockEnabled) return;
    const policy = resolveRunModePolicy(state.gameMode);
    if (!enabled || (policy.supportsGoalStage && inGoalStage)) {
      state.clockDrainRate = 0;
    } else {
      state.clockDrainRate = policy.resolveClockDrainRate(
        state.elapsedSec,
        this.sunsetClockTuning,
      );
    }
  }

  /**
   * Immediately sets the clock elapsed ratio `[0, 1]` and snaps `sunsetProgress`
   * so QA scrubbing previews day-to-night lighting 1:1 without damping lag.
   */
  setClockElapsedRatio(
    elapsedRatio01: number,
    state: DaylightClockState,
    campaignController: CampaignController,
  ): void {
    if (!state.clockEnabled) return;
    this.dawnSweepActive = false;
    const ratio = clamp(Number.isFinite(elapsedRatio01) ? elapsedRatio01 : 0, 0, 1);
    state.timeRemainingSec = (1 - ratio) * state.maxTimeSec;
    const policy = resolveRunModePolicy(state.gameMode);
    state.sunsetProgress = policy.tracksCampaignProgress
      ? campaignController.computeCampaignSunsetProgress(
          state.timeRemainingSec,
          state.maxTimeSec,
        )
      : computeClockUrgencySunsetProgress(state.timeRemainingSec);
  }

  resetForWorld(
    state: DaylightClockState,
    gameMode: GameMode,
    maxTimeSec: number,
    initialClockSec: number,
    startStationary: boolean,
  ): void {
    const policy = resolveRunModePolicy(gameMode);
    const clockEnabled = policy.clockEnabled;
    state.clockEnabled = clockEnabled;
    state.maxTimeSec = maxTimeSec;
    state.timeRemainingSec = clockEnabled ? initialClockSec : 0;
    state.clockDrainRate = policy.resolveInitialClockDrainRate(
      this.autoTimerEnabled,
      startStationary,
      this.sunsetClockTuning,
    );
    state.sunsetProgress = 0;
    this.endlessDayCycleSec = 0;
    this.dawnSweepActive = false;
  }

  cancelDawnSweep(): void {
    this.dawnSweepActive = false;
  }

  resetEndlessDayCycle(): void {
    this.endlessDayCycleSec = 0;
  }

  getEndlessDayCycleSec(): number {
    return this.endlessDayCycleSec;
  }

  restoreFromCheckpoint(
    state: DaylightClockState,
    cp: {
      readonly clockEnabled: boolean;
      readonly timeRemainingSec: number;
      readonly maxTimeSec: number;
      readonly sunsetProgress: number;
      readonly endlessDayCycleSec: number;
    },
    startStationary: boolean,
    inGoalStage: boolean,
  ): void {
    state.clockEnabled = cp.clockEnabled;
    state.maxTimeSec = cp.maxTimeSec;
    state.timeRemainingSec = cp.clockEnabled
      ? clamp(cp.timeRemainingSec, 0, Math.max(0, cp.maxTimeSec))
      : 0;
    state.sunsetProgress = clamp(cp.sunsetProgress, 0, 1);
    this.endlessDayCycleSec = Math.max(0, cp.endlessDayCycleSec);
    this.dawnSweepActive = false;
    const policy = resolveRunModePolicy(state.gameMode);
    state.clockDrainRate = !cp.clockEnabled
      ? 1
      : !this.autoTimerEnabled ||
          startStationary ||
          (policy.supportsGoalStage && inGoalStage)
        ? 0
        : policy.resolveClockDrainRate(state.elapsedSec, this.sunsetClockTuning);
  }

  beginDawnSweep(currentSunsetProgress: number): void {
    this.dawnSweepStartSunset = currentSunsetProgress;
    this.dawnSweepElapsedSec = 0;
    this.dawnSweepDurationSec = LEVEL_TRANSITION_TUNING.dawnSweepDurationSec;
    this.dawnClockGraceSec = LEVEL_TRANSITION_TUNING.dawnSweepClockGraceSec;
    this.dawnSweepActive = true;
  }

  advanceDawnSweepTimer(dt: number): boolean {
    if (!this.dawnSweepActive) return false;
    this.dawnSweepElapsedSec += dt;
    return this.dawnSweepElapsedSec < this.dawnClockGraceSec;
  }

  stepClock(
    dt: number,
    state: DaylightClockState,
    campaignController: CampaignController,
    inGoalAtStart: boolean,
    transitionPhase: LevelTransitionPhase,
    openingClockFrozen: boolean,
    dawnClockGrace: boolean,
  ): ClockStepResult {
    const policy = resolveRunModePolicy(state.gameMode);
    if (state.clockEnabled) {
      if (
        (policy.clockDrainBehavior === 'constant_campaign' &&
          (inGoalAtStart ||
            transitionPhase === 'closing' ||
            transitionPhase === 'hold' ||
            transitionPhase === 'awaiting_push_off' ||
            openingClockFrozen ||
            dawnClockGrace)) ||
        !this.autoTimerEnabled
      ) {
        state.clockDrainRate = 0;
        if (policy.tracksCampaignProgress && this.dawnSweepActive) {
          const dawnP = clamp(
            this.dawnSweepElapsedSec / Math.max(1e-4, this.dawnSweepDurationSec),
            0,
            1,
          );
          const sweepEnd = campaignController.computeCampaignSunsetProgress(
            state.timeRemainingSec,
            state.maxTimeSec,
          );
          state.sunsetProgress = lerp(
            this.dawnSweepStartSunset,
            sweepEnd,
            smootherstep(0, 1, dawnP),
          );
          if (dawnP >= 1) {
            this.dawnSweepActive = false;
          }
        }
        return 'ok';
      }

      if (policy.clockDrainBehavior === 'constant_campaign') {
        state.clockDrainRate = policy.resolveClockDrainRate(
          state.elapsedSec,
          this.sunsetClockTuning,
        );
        state.timeRemainingSec = Math.max(0, state.timeRemainingSec - dt);
        const targetSunset = campaignController.computeCampaignSunsetProgress(
          state.timeRemainingSec,
          state.maxTimeSec,
        );
        if (this.dawnSweepActive) {
          const dawnP = clamp(
            this.dawnSweepElapsedSec / Math.max(1e-4, this.dawnSweepDurationSec),
            0,
            1,
          );
          state.sunsetProgress = lerp(
            this.dawnSweepStartSunset,
            targetSunset,
            smootherstep(0, 1, dawnP),
          );
          if (dawnP >= 1) {
            this.dawnSweepActive = false;
          }
        } else {
          state.sunsetProgress = damp(state.sunsetProgress, targetSunset, 3.5, dt);
        }
        if (
          state.timeRemainingSec <= 0 &&
          (transitionPhase === 'none' ||
            transitionPhase === 'dismissing' ||
            (transitionPhase === 'opening' && !openingClockFrozen))
        ) {
          return 'campaign_timeout';
        }
        return 'ok';
      }

      const clockDrainRate = policy.resolveClockDrainRate(
        state.elapsedSec,
        this.sunsetClockTuning,
      );
      state.clockDrainRate = clockDrainRate;
      state.timeRemainingSec = Math.max(0, state.timeRemainingSec - dt * clockDrainRate);
      const clockUrgency = computeClockUrgencySunsetProgress(state.timeRemainingSec);
      const journeyWarmth = clamp(state.distanceM / 14000, 0, 0.52);
      const targetSunset = clamp(Math.max(clockUrgency, journeyWarmth), 0, 1);
      state.sunsetProgress = damp(state.sunsetProgress, targetSunset, 1.8, dt);
      if (state.timeRemainingSec <= 0) {
        state.gameOver = true;
        return 'sunset_game_over';
      }
      return 'ok';
    }

    state.clockDrainRate = 1;
    if (this.dawnSweepActive) {
      const dawnP = clamp(
        this.dawnSweepElapsedSec / Math.max(1e-4, this.dawnSweepDurationSec),
        0,
        1,
      );
      state.sunsetProgress = lerp(this.dawnSweepStartSunset, 0, smootherstep(0, 1, dawnP));
      if (dawnP >= 1) {
        this.dawnSweepActive = false;
        this.endlessDayCycleSec = 0;
      }
    } else if (policy.usesEndlessDayNightCycle) {
      if (this.autoTimerEnabled) {
        this.endlessDayCycleSec = (this.endlessDayCycleSec + dt) % ENDLESS_DAY_NIGHT_CYCLE_SEC;
      }
      state.sunsetProgress = computeEndlessDayNightProgress(this.endlessDayCycleSec);
    } else if (state.sunsetProgress > 0.0001) {
      state.sunsetProgress = damp(state.sunsetProgress, 0, 3.5, dt);
    }
    return 'ok';
  }

  applyDeliveryTimeBonus(
    state: DaylightClockState,
    baseTimeSumSec: number,
    deliverCount: number,
    clockBonusPerGift: number,
  ): number {
    if (!state.clockEnabled || !this.autoTimerEnabled || state.gameOver) return 0;
    const appliedTimeBonus = baseTimeSumSec + deliverCount * clockBonusPerGift;
    state.timeRemainingSec = Math.min(state.maxTimeSec, state.timeRemainingSec + appliedTimeBonus);
    return appliedTimeBonus;
  }
}
