import { evaluateChapterStars } from '../../content/campaignLevels';
import { clampFinite, lerp } from '../../core/math';
import type { LevelTransitionState } from '../../sim/contracts';
import {
  createBottomMessageMotionOut,
  evaluateBottomMessageMotion,
  getBottomMessageConfig,
  getTransitionMessageId,
  type BottomMessageId,
  type BottomMessageMotionConfig,
  type BottomMessageMotionOut,
} from '../bottomMessageMotion';
import {
  formatControlsHint,
  formatPushOffPrompt,
  type DeviceInputCapabilities,
} from '../controlsCopy';
import { addLabeledValue, createEl, createHtmlEl, setAttr } from '../domUtils';
import {
  createTransitionVisualsOut,
  evaluateTransitionVisuals,
  formatCampaignGoalDisplay,
  formatChapterStarsAriaLabel,
  formatLevelTransitionCopy,
  formatScore,
} from '../hudFormatting';
import { svgUse } from '../svgSpriteSheet';
import type { GameUIUpdateData, OverlayMode } from '../types';

const LAZY_HINT_DELAY_SEC = 8.0;

interface BottomMessageSlot {
  logicalActive: boolean;
  visible: boolean;
  elapsedSec: number;
  messageId: BottomMessageId | '';
  opacityQ: number;
  liftQ: number;
  heroQ: number;
  detailsExpandQ: number;
  detailsOpacityQ: number;
  readonly rootEl: HTMLElement;
  readonly heroEl: HTMLElement | null;
  readonly detailsEl: HTMLElement | null;
}

function createSlot(
  rootEl: HTMLElement,
  heroEl: HTMLElement | null,
  detailsEl: HTMLElement | null,
): BottomMessageSlot {
  return {
    logicalActive: false,
    visible: false,
    elapsedSec: 0,
    messageId: '',
    opacityQ: -1,
    liftQ: -1,
    heroQ: -1,
    detailsExpandQ: -1,
    detailsOpacityQ: -1,
    rootEl,
    heroEl,
    detailsEl,
  };
}

export class BottomMessageViews {
  readonly transitionVeilEl: HTMLDivElement;
  readonly bottomStackEl: HTMLDivElement;

  private readonly capabilities: DeviceInputCapabilities;
  private readonly prefersReducedMotion: boolean;
  private readonly pushOffPromptEl: HTMLDivElement;
  private readonly pushOffGoalEl: HTMLDivElement;
  private readonly pushOffActionEl: HTMLDivElement;
  private readonly goalPanelEl: HTMLDivElement;
  private readonly goalHeadingEl: HTMLDivElement;
  private readonly goalStarsEl: HTMLSpanElement;
  private readonly goalStarEls: HTMLSpanElement[] = [];
  private readonly goalNewBestEl: HTMLSpanElement;
  private readonly goalSubEl: HTMLDivElement;
  private readonly goalLevelScoreEl: HTMLSpanElement;
  private readonly goalTotalScoreEl: HTMLSpanElement;
  private readonly goalDeliveredEl: HTMLSpanElement;
  private readonly goalTimeLeftEl: HTMLSpanElement;
  private readonly transitionCardEl: HTMLDivElement;
  private readonly transitionKickerEl: HTMLDivElement;
  private readonly transitionTitleEl: HTMLDivElement;
  private readonly transitionSubEl: HTMLDivElement;
  private readonly hintPillEl: HTMLDivElement;

  private readonly transitionSlot: BottomMessageSlot;
  private readonly goalSlot: BottomMessageSlot;
  private readonly pushOffSlot: BottomMessageSlot;
  private readonly hintSlot: BottomMessageSlot;
  private readonly transitionVisualsOut = createTransitionVisualsOut();
  private readonly bottomMotionScratch = createBottomMessageMotionOut();

  private activePlaySec = 0;
  private lastPushOffText = '';
  private lastPushOffHasGoal = false;
  private lastHintText = '';
  private lastGoalLevel = -1;
  private lastGoalScore = -1;
  private lastGoalTotalScore = -1;
  private lastGoalDelivered = -1;
  private lastGoalTimeTenths = -1;
  private lastGoalStars = -1;
  private lastGoalNewBest = false;
  private lastTransitionVeilVisible = false;
  private lastTransitionTheme = '';
  private lastTransitionStage = '';
  private lastTransitionLighting: 'night' | 'day' | '' = '';
  private lastVeilDaylightQ = -1;
  private lastTransitionKind = '';
  private lastTransitionLevel = -1;
  private lastTransitionLevelName = '';
  private lastTransitionStageName = '';
  private lastTransitionEndless = false;
  private lastTransitionBand = '';
  private lastTransitionAttempt = -1;
  private lastTransitionScore = -1;
  private lastTransitionKicker = '';
  private lastTransitionTitle = '';
  private lastTransitionSub = '';
  private lastVeilOpacityQ = -1;

  constructor(
    doc: Document,
    capabilities: DeviceInputCapabilities,
    prefersReducedMotion: boolean,
  ) {
    this.capabilities = capabilities;
    this.prefersReducedMotion = prefersReducedMotion;

    this.bottomStackEl = createEl(doc, 'div', 'sg-bottom-stack');
    this.pushOffPromptEl = createEl(doc, 'div', 'sg-pushoff-prompt sg-hidden');
    this.pushOffPromptEl.dataset.hasGoal = 'false';
    setAttr(this.pushOffPromptEl, 'role', 'status');
    setAttr(this.pushOffPromptEl, 'aria-live', 'polite');

    this.pushOffGoalEl = createEl(doc, 'div', 'sg-pushoff-goal sg-hidden');
    this.pushOffGoalEl.append(
      createHtmlEl(doc, 'span', 'sg-pushoff-goal-sun', svgUse('sg-sym-delivery-sun')),
      createEl(doc, 'span', 'sg-pushoff-goal-text', 'Reach the village before night falls'),
    );
    this.pushOffActionEl = createEl(doc, 'div', 'sg-pushoff-action');
    this.pushOffPromptEl.append(this.pushOffGoalEl, this.pushOffActionEl);

    this.goalPanelEl = createEl(doc, 'div', 'sg-goal-panel sg-hidden');
    this.goalPanelEl.dataset.finale = 'false';
    setAttr(this.goalPanelEl, 'role', 'status');
    setAttr(this.goalPanelEl, 'aria-live', 'polite');

    this.goalHeadingEl = createEl(doc, 'div', 'sg-goal-heading');
    const goalDetailsEl = createEl(doc, 'div', 'sg-goal-details');
    const goalRatingEl = createEl(doc, 'div', 'sg-goal-rating');
    this.goalStarsEl = createEl(doc, 'span', 'sg-goal-stars');
    const starSvg = svgUse('sg-sym-star');
    for (let sIdx = 0; sIdx < 3; sIdx++) {
      const starEl = createHtmlEl(doc, 'span', 'sg-goal-star', starSvg, true);
      starEl.dataset.filled = 'false';
      this.goalStarEls.push(starEl);
      this.goalStarsEl.appendChild(starEl);
    }
    this.goalNewBestEl = createEl(doc, 'span', 'sg-goal-new-best sg-hidden', 'New Best!');
    goalRatingEl.append(this.goalStarsEl, this.goalNewBestEl);
    this.goalSubEl = createEl(doc, 'div', 'sg-goal-sub');
    const goalStatsRow = createEl(doc, 'div', 'sg-goal-stats');
    this.goalLevelScoreEl = addLabeledValue(doc, goalStatsRow, 'sg-goal-stat-box', 'span', 'sg-goal-stat-label', 'sg-goal-stat-val', 'Chapter Score', '0');
    this.goalTotalScoreEl = addLabeledValue(doc, goalStatsRow, 'sg-goal-stat-box', 'span', 'sg-goal-stat-label', 'sg-goal-stat-val', 'Total Score', '0');
    this.goalDeliveredEl = addLabeledValue(doc, goalStatsRow, 'sg-goal-stat-box', 'span', 'sg-goal-stat-label', 'sg-goal-stat-val', 'Delivered', '0');
    this.goalTimeLeftEl = addLabeledValue(doc, goalStatsRow, 'sg-goal-stat-box', 'span', 'sg-goal-stat-label', 'sg-goal-stat-val', 'Time Left', '0');
    goalDetailsEl.append(goalRatingEl, this.goalSubEl, goalStatsRow);
    this.goalPanelEl.append(this.goalHeadingEl, goalDetailsEl);

    this.transitionVeilEl = createEl(doc, 'div', 'sg-transition-veil sg-hidden');
    this.transitionVeilEl.dataset.theme = 'whiteout_angels';
    this.transitionVeilEl.dataset.stage = 'whiteout';
    this.transitionVeilEl.dataset.lighting = 'night';
    this.transitionVeilEl.style.opacity = '0';
    setAttr(this.transitionVeilEl, 'aria-hidden', 'true');

    this.transitionCardEl = createEl(doc, 'div', 'sg-transition-card sg-hidden');
    this.transitionCardEl.dataset.theme = 'whiteout_angels';
    this.transitionCardEl.dataset.stage = 'whiteout';
    this.transitionCardEl.dataset.kind = 'none';
    this.transitionCardEl.dataset.endless = 'false';
    this.transitionCardEl.style.opacity = '0';
    setAttr(this.transitionCardEl, 'role', 'status');
    setAttr(this.transitionCardEl, 'aria-live', 'polite');
    setAttr(this.transitionCardEl, 'aria-hidden', 'true');

    this.transitionKickerEl = createEl(doc, 'div', 'sg-transition-kicker');
    const transitionDetailsEl = createEl(doc, 'div', 'sg-transition-details');
    this.transitionTitleEl = createEl(doc, 'div', 'sg-transition-title');
    this.transitionSubEl = createEl(doc, 'div', 'sg-transition-sub');
    transitionDetailsEl.append(this.transitionTitleEl, this.transitionSubEl);
    this.transitionCardEl.append(this.transitionKickerEl, transitionDetailsEl);

    this.lastHintText = formatControlsHint(false);
    this.hintPillEl = createEl(doc, 'div', 'sg-hint-pill sg-hidden', this.lastHintText);

    this.bottomStackEl.append(
      this.pushOffPromptEl,
      this.goalPanelEl,
      this.transitionCardEl,
      this.hintPillEl,
    );

    this.transitionSlot = createSlot(this.transitionCardEl, this.transitionKickerEl, transitionDetailsEl);
    this.goalSlot = createSlot(this.goalPanelEl, this.goalHeadingEl, goalDetailsEl);
    this.pushOffSlot = createSlot(this.pushOffPromptEl, null, null);
    this.hintSlot = createSlot(this.hintPillEl, null, null);
  }

  reset(preserveTransition: boolean): void {
    this.activePlaySec = 0;
    this.lastPushOffText = '';
    this.lastPushOffHasGoal = false;
    this.pushOffPromptEl.dataset.hasGoal = 'false';
    this.pushOffGoalEl.classList.add('sg-hidden');
    this.resetSlot(this.pushOffSlot);
    this.lastGoalLevel = -1;
    this.lastGoalScore = -1;
    this.lastGoalTotalScore = -1;
    this.lastGoalDelivered = -1;
    this.lastGoalTimeTenths = -1;
    this.lastGoalStars = -1;
    this.lastGoalNewBest = false;
    this.resetSlot(this.goalSlot);
    this.goalPanelEl.dataset.finale = 'false';
    this.goalPanelEl.dataset.stars = '0';
    this.goalNewBestEl.classList.add('sg-hidden');
    this.resetSlot(this.hintSlot);
    if (!preserveTransition) {
      this.resetTransitionOverlay();
    }
  }

  update(data: GameUIUpdateData, dt: number): void {
    const { simState, overlayMode, hasSteered, tiltEnabled, tiltStatus } = data;
    const campaign = simState.campaign;
    const inGoalStage = Boolean(campaign.active && campaign.inGoalStage);
    const isActivelyPlaying = overlayMode === 'playing' && !simState.paused;
    const isRunActiveOrSuspended =
      overlayMode === 'playing' || overlayMode === 'paused' || Boolean(data.hasPausedRun);

    this.syncTransitionOverlay(campaign.transition, overlayMode, Boolean(simState.paused));

    const goalLogicalActive = isRunActiveOrSuspended && inGoalStage && !simState.pushOff.goalPushedOff;
    const showGoalPanel = isActivelyPlaying && goalLogicalActive;
    const isFinale = campaign.levelNumber >= campaign.totalLevels;
    if (showGoalPanel) {
      const timeTenths = Math.max(0, Math.round(campaign.goalTimeRemainingSec * 10));
      const stars = evaluateChapterStars(
        campaign.levelScore,
        campaign.levelMaxScore,
        campaign.levelNumber,
        true,
      );
      const isNewBest = Boolean(data.goalNewBest);
      if (
        campaign.levelNumber !== this.lastGoalLevel ||
        campaign.levelScore !== this.lastGoalScore ||
        simState.score !== this.lastGoalTotalScore ||
        campaign.levelDelivered !== this.lastGoalDelivered ||
        timeTenths !== this.lastGoalTimeTenths ||
        stars !== this.lastGoalStars ||
        isNewBest !== this.lastGoalNewBest
      ) {
        this.lastGoalLevel = campaign.levelNumber;
        this.lastGoalScore = campaign.levelScore;
        this.lastGoalTotalScore = simState.score;
        this.lastGoalDelivered = campaign.levelDelivered;
        this.lastGoalTimeTenths = timeTenths;
        this.lastGoalStars = stars;
        this.lastGoalNewBest = isNewBest;
        const info = formatCampaignGoalDisplay(campaign);
        this.goalPanelEl.dataset.finale = String(isFinale);
        this.goalPanelEl.dataset.stars = String(stars);
        for (let sIdx = 0; sIdx < this.goalStarEls.length; sIdx++) {
          this.goalStarEls[sIdx]!.dataset.filled = String(sIdx < stars);
        }
        setAttr(this.goalStarsEl, 'aria-label', formatChapterStarsAriaLabel(stars));
        this.goalNewBestEl.classList.toggle('sg-hidden', !isNewBest);
        this.goalHeadingEl.textContent = info.goalHeading;
        this.goalSubEl.textContent = info.goalSubtext;
        this.goalLevelScoreEl.textContent = formatScore(campaign.levelScore);
        this.goalTotalScoreEl.textContent = formatScore(simState.score);
        this.goalDeliveredEl.textContent = `${campaign.levelDelivered}`;
        this.goalTimeLeftEl.textContent = `${(timeTenths / 10).toFixed(1)}s`;
      }
    }
    this.stepTimedSlot(
      this.goalSlot,
      isFinale ? 'goal_finale' : 'goal_complete',
      goalLogicalActive,
      showGoalPanel,
      dt,
    );

    const tr = campaign.transition;
    const transitionBlocksPushOff =
      tr.active &&
      tr.theme === 'whiteout_angels' &&
      (tr.phase === 'closing' || tr.phase === 'hold' || tr.phase === 'opening');
    const pushOffLogicalActive = isRunActiveOrSuspended && simState.pushOff.ready && !transitionBlocksPushOff;
    const showPushOffPrompt = isActivelyPlaying && pushOffLogicalActive;
    if (showPushOffPrompt) {
      const showPushOffGoal = Boolean(
        campaign.active && !inGoalStage && simState.clockEnabled && !tr.active,
      );
      if (showPushOffGoal !== this.lastPushOffHasGoal) {
        this.lastPushOffHasGoal = showPushOffGoal;
        this.pushOffPromptEl.dataset.hasGoal = String(showPushOffGoal);
        this.pushOffGoalEl.classList.toggle('sg-hidden', !showPushOffGoal);
      }
      const promptText = formatPushOffPrompt(this.capabilities, tiltEnabled, data.lastInputSource);
      if (promptText !== this.lastPushOffText) {
        this.lastPushOffText = promptText;
        this.pushOffActionEl.textContent = promptText;
      }
    }
    this.stepTimedSlot(this.pushOffSlot, 'push_off', pushOffLogicalActive, showPushOffPrompt, dt);

    if (isActivelyPlaying) {
      this.activePlaySec += dt;
    }

    const hintLogicalActive =
      isRunActiveOrSuspended &&
      !goalLogicalActive &&
      !pushOffLogicalActive &&
      !(isRunActiveOrSuspended && tr.active) &&
      !hasSteered &&
      this.activePlaySec >= LAZY_HINT_DELAY_SEC;
    const hintVisible = isActivelyPlaying && hintLogicalActive;
    if (hintVisible) {
      const hintText = formatControlsHint(tiltStatus === 'active');
      if (hintText !== this.lastHintText) {
        this.lastHintText = hintText;
        this.hintPillEl.textContent = hintText;
      }
    }
    this.stepTimedSlot(this.hintSlot, 'controls_hint', hintLogicalActive, hintVisible, dt);
  }

  private resetSlot(slot: BottomMessageSlot, setAriaHidden = false): void {
    slot.logicalActive = false;
    slot.visible = false;
    slot.elapsedSec = 0;
    slot.messageId = '';
    slot.opacityQ = -1;
    slot.liftQ = -1;
    slot.heroQ = -1;
    slot.detailsExpandQ = -1;
    slot.detailsOpacityQ = -1;
    slot.rootEl.classList.add('sg-hidden');
    if (setAriaHidden) setAttr(slot.rootEl, 'aria-hidden', 'true');
    slot.rootEl.style.opacity = '0';
    slot.rootEl.style.transform = '';
    if (slot.heroEl) {
      slot.heroEl.style.transform = '';
      slot.heroEl.style.opacity = '';
    }
    if (slot.detailsEl) {
      slot.detailsEl.style.maxHeight = '';
      slot.detailsEl.style.opacity = '';
    }
  }

  private applySlotVisuals(
    slot: BottomMessageSlot,
    visible: boolean,
    config: BottomMessageMotionConfig,
    motion: BottomMessageMotionOut,
    setAriaHidden = false,
  ): void {
    if (visible !== slot.visible) {
      slot.visible = visible;
      slot.rootEl.classList.toggle('sg-hidden', !visible);
      if (setAriaHidden) setAttr(slot.rootEl, 'aria-hidden', String(!visible));
    }

    const opacityQ = visible ? Math.round(clampFinite(motion.cardOpacity, 0, 1) * 1000) : 0;
    if (opacityQ !== slot.opacityQ) {
      slot.opacityQ = opacityQ;
      slot.rootEl.style.opacity = String(opacityQ / 1000);
    }

    const liftQ = visible ? Math.round(clampFinite(motion.cardLift, 0, 1) * 1000) : 0;
    if (liftQ !== slot.liftQ) {
      slot.liftQ = liftQ;
      slot.rootEl.style.transform =
        liftQ > 0 ? `translate3d(0, ${(-(liftQ / 1000) * config.liftVh).toFixed(2)}dvh, 0)` : '';
    }

    if (slot.heroEl) {
      const heroQ = visible ? Math.round(clampFinite(motion.heroWeight, 0, 1) * 1000) : 0;
      if (heroQ !== slot.heroQ) {
        slot.heroQ = heroQ;
        if (heroQ <= 0) {
          slot.heroEl.style.transform = '';
          slot.heroEl.style.opacity = '';
        } else {
          const h = heroQ / 1000;
          slot.heroEl.style.transform = `scale(${(1 + h * config.heroScaleBoost).toFixed(3)})`;
          slot.heroEl.style.opacity = String(Number(lerp(config.restingHeroOpacity, 1.0, h).toFixed(3)));
        }
      }
    }

    if (slot.detailsEl) {
      const expand = visible ? clampFinite(motion.detailsExpand, 0, 1) : 1;
      const expandKey =
        expand <= 0
          ? 0
          : expand >= 0.999
            ? 10000
            : Math.round((expand * config.detailsMaxHeightPx) / 2) * 2;
      if (expandKey !== slot.detailsExpandQ) {
        slot.detailsExpandQ = expandKey;
        slot.detailsEl.style.maxHeight =
          expandKey === 10000 ? '' : expandKey <= 0 ? '0px' : `${expandKey}px`;
      }

      const detailsOpacityQ = visible ? Math.round(clampFinite(motion.detailsOpacity, 0, 1) * 1000) : 1000;
      if (detailsOpacityQ !== slot.detailsOpacityQ) {
        slot.detailsOpacityQ = detailsOpacityQ;
        slot.detailsEl.style.opacity = detailsOpacityQ >= 1000 ? '' : String(detailsOpacityQ / 1000);
      }
    }
  }

  private stepTimedSlot(
    slot: BottomMessageSlot,
    messageId: BottomMessageId,
    logicalActive: boolean,
    visible: boolean,
    dtSec: number,
  ): void {
    const config = getBottomMessageConfig(messageId);
    if (!logicalActive) {
      if (slot.logicalActive || slot.visible || slot.elapsedSec > 0) {
        this.resetSlot(slot);
      }
      return;
    }

    if (!slot.logicalActive || slot.messageId !== messageId) {
      slot.logicalActive = true;
      slot.elapsedSec = 0;
      slot.messageId = messageId;
      slot.liftQ = -1;
      slot.heroQ = -1;
      slot.detailsExpandQ = -1;
      slot.detailsOpacityQ = -1;
    }
    if (visible) slot.elapsedSec += dtSec;

    evaluateBottomMessageMotion(
      slot.elapsedSec,
      config,
      this.bottomMotionScratch,
      this.prefersReducedMotion,
    );
    this.applySlotVisuals(slot, visible, config, this.bottomMotionScratch);
  }

  private resetTransitionOverlay(): void {
    this.lastTransitionVeilVisible = false;
    this.lastTransitionTheme = '';
    this.lastTransitionStage = '';
    this.lastTransitionLighting = '';
    this.lastVeilDaylightQ = -1;
    this.lastTransitionKind = '';
    this.lastTransitionLevel = -1;
    this.lastTransitionLevelName = '';
    this.lastTransitionStageName = '';
    this.lastTransitionEndless = false;
    this.lastTransitionBand = '';
    this.lastTransitionAttempt = -1;
    this.lastTransitionScore = -1;
    this.lastTransitionKicker = '';
    this.lastTransitionTitle = '';
    this.lastTransitionSub = '';
    this.lastVeilOpacityQ = -1;
    this.transitionVeilEl.classList.add('sg-hidden');
    setAttr(this.transitionVeilEl, 'aria-hidden', 'true');
    this.transitionVeilEl.dataset.lighting = 'night';
    this.transitionVeilEl.style.opacity = '0';
    this.transitionVeilEl.style.backgroundColor = '';
    this.resetSlot(this.transitionSlot, true);
  }

  private syncTransitionOverlay(
    tr: LevelTransitionState,
    overlayMode: OverlayMode,
    paused: boolean,
  ): void {
    const messageId = getTransitionMessageId(tr);
    const config = getBottomMessageConfig(messageId);
    const visuals = evaluateTransitionVisuals(tr, this.transitionVisualsOut, this.prefersReducedMotion);
    const isPlaying = overlayMode === 'playing' && !paused;
    const showCard = isPlaying && tr.active;
    const showVeil =
      isPlaying &&
      tr.theme === 'whiteout_angels' &&
      (tr.phase === 'closing' || tr.phase === 'hold' || tr.phase === 'opening' || visuals.veilOpacity > 0.001);

    if (showVeil !== this.lastTransitionVeilVisible) {
      this.lastTransitionVeilVisible = showVeil;
      this.transitionVeilEl.classList.toggle('sg-hidden', !showVeil);
      setAttr(this.transitionVeilEl, 'aria-hidden', String(!showVeil));
    }

    if (showVeil || showCard) {
      if (tr.theme !== this.lastTransitionTheme) {
        this.lastTransitionTheme = tr.theme;
        this.transitionVeilEl.dataset.theme = tr.theme;
        this.transitionCardEl.dataset.theme = tr.theme;
      }
      const stageChanged = tr.stage !== this.lastTransitionStage;
      if (stageChanged) {
        this.lastTransitionStage = tr.stage;
        this.transitionVeilEl.dataset.stage = tr.stage;
        this.transitionCardEl.dataset.stage = tr.stage;
      }
      if (showVeil) {
        const lighting: 'night' | 'day' = tr.whiteoutDaylight >= 0.35 ? 'day' : 'night';
        if (lighting !== this.lastTransitionLighting) {
          this.lastTransitionLighting = lighting;
          this.transitionVeilEl.dataset.lighting = lighting;
        }
        const daylightQ = Math.round(clampFinite(tr.whiteoutDaylight, 0, 1) * 100);
        if (daylightQ !== this.lastVeilDaylightQ) {
          this.lastVeilDaylightQ = daylightQ;
          const d = daylightQ / 100;
          const dawnPulse = Math.sin(d * Math.PI) * 0.22;
          const vr = Math.round(lerp(lerp(18, 234, d), 235, dawnPulse));
          const vg = Math.round(lerp(lerp(40, 245, d), 212, dawnPulse));
          const vb = Math.round(lerp(lerp(72, 253, d), 214, dawnPulse));
          const va = lerp(0.28, 0.22, d).toFixed(3);
          this.transitionVeilEl.style.backgroundColor = `rgba(${vr}, ${vg}, ${vb}, ${va})`;
        }
      }
      if (showCard) {
        const kindChanged = tr.kind !== this.lastTransitionKind;
        if (kindChanged) {
          this.lastTransitionKind = tr.kind;
          this.transitionCardEl.dataset.kind = tr.kind;
        }
        const isEndlessBanner =
          tr.kind === 'endless' || (tr.kind === 'continue' && tr.levelNumber <= 0);
        if (isEndlessBanner !== this.lastTransitionEndless) {
          this.lastTransitionEndless = isEndlessBanner;
          this.transitionCardEl.dataset.endless = String(isEndlessBanner);
        }
        if (
          kindChanged ||
          stageChanged ||
          tr.levelNumber !== this.lastTransitionLevel ||
          tr.levelName !== this.lastTransitionLevelName ||
          tr.stageName !== this.lastTransitionStageName ||
          tr.band !== this.lastTransitionBand ||
          tr.attemptNumber !== this.lastTransitionAttempt ||
          tr.snapshotScore !== this.lastTransitionScore
        ) {
          this.lastTransitionLevel = tr.levelNumber;
          this.lastTransitionLevelName = tr.levelName;
          this.lastTransitionStageName = tr.stageName;
          this.lastTransitionBand = tr.band;
          this.lastTransitionAttempt = tr.attemptNumber;
          this.lastTransitionScore = tr.snapshotScore;
          const copy = formatLevelTransitionCopy(tr);
          if (copy.kicker !== this.lastTransitionKicker) {
            this.lastTransitionKicker = copy.kicker;
            this.transitionKickerEl.textContent = copy.kicker;
          }
          if (copy.title !== this.lastTransitionTitle) {
            this.lastTransitionTitle = copy.title;
            this.transitionTitleEl.textContent = copy.title;
          }
          if (copy.subtitle !== this.lastTransitionSub) {
            this.lastTransitionSub = copy.subtitle;
            this.transitionSubEl.textContent = copy.subtitle;
          }
        }
      }
    }

    const veilQ = showVeil ? Math.round(clampFinite(visuals.veilOpacity, 0, 1) * 1000) : 0;
    if (veilQ !== this.lastVeilOpacityQ) {
      this.lastVeilOpacityQ = veilQ;
      this.transitionVeilEl.style.opacity = String(veilQ / 1000);
    }

    if (showCard && this.transitionSlot.messageId !== messageId) {
      this.transitionSlot.messageId = messageId;
      this.transitionSlot.liftQ = -1;
      this.transitionSlot.heroQ = -1;
      this.transitionSlot.detailsExpandQ = -1;
      this.transitionSlot.detailsOpacityQ = -1;
    }
    this.bottomMotionScratch.cardOpacity = visuals.cardOpacity;
    this.bottomMotionScratch.cardLift = visuals.cardLift;
    this.bottomMotionScratch.heroWeight = visuals.kickerHero;
    this.bottomMotionScratch.detailsExpand = visuals.detailsExpand;
    this.bottomMotionScratch.detailsOpacity = visuals.detailsOpacity;
    this.applySlotVisuals(this.transitionSlot, showCard, config, this.bottomMotionScratch, true);
  }
}
