import { SKIERS } from '../content/characters';
import { getPresentDef, resolvePresentTier } from '../content/presents';
import type { PresentTier } from '../content/types';
import type { EventBus, Unsubscribe } from '../core/eventBus';
import type { TiltControlStatus } from '../core/input';
import { clamp } from '../core/math';
import type { SimEventMap } from '../sim/contracts';
import {
  computeRatio01,
  formatControlsHint,
  formatDeliveryRibbon,
  formatDistanceM,
  formatLeakCheckSummary,
  formatMultiplier,
  formatPickupBurstChip,
  formatScore,
  formatSkierCardInfo,
  formatStageDisplay,
  formatStumbleChip,
  formatSunsetClock,
  formatTiltStatusText,
  formatTimeBonusTag,
  formatTrianglesCount,
  getClockUrgency,
  type ClockUrgency,
} from './hudFormatting';
import { HUD_STYLES } from './styles';
import type { GameUICallbacks, GameUIUpdateData, OverlayMode } from './types';

const LAZY_HINT_DELAY_SEC = 8.0;
const POINTS_FADE_DELAY_SEC = 2.4;
const PICKUP_CHIP_DURATION_SEC = 1.45;
const STAGE_ANNOUNCE_DURATION_SEC = 2.3;
const STUMBLE_FLASH_DURATION_SEC = 0.28;
const CLOCK_BONUS_DURATION_SEC = 1.65;

const GIFT_ICON_SVG =
  '<svg class="sg-bag-icon" viewBox="0 0 24 24" aria-hidden="true">' +
  '<rect x="3" y="9" width="18" height="12" rx="2.5" fill="#d9483b" stroke="#1c312b" stroke-width="1.8"/>' +
  '<rect x="2" y="5.5" width="20" height="4.2" rx="1.6" fill="#f2a922" stroke="#1c312b" stroke-width="1.8"/>' +
  '<rect x="10.4" y="5.5" width="3.2" height="15.5" fill="#fffaf0"/>' +
  '</svg>';

const STAR_ICON_SVG =
  '<svg viewBox="0 0 16 16" aria-hidden="true">' +
  '<path fill="currentColor" d="M8 1.2L9.9 5.3L14.4 5.9L11.1 9L11.9 13.5L8 11.3L4.1 13.5L4.9 9L1.6 5.9L6.1 5.3Z"/>' +
  '</svg>';

const SUNSET_DIAL_ICON_SVG =
  '<svg viewBox="0 0 28 20" aria-hidden="true">' +
  '<circle class="sg-clock-sun-disc" cx="14" cy="7.5" r="5" fill="#f2a922" stroke="#1c312b" stroke-width="1.6"/>' +
  '<path d="M1 16L8.5 8.5L13.8 14L19 7.8L27 16Z" fill="#2d7a53" stroke="#1c312b" stroke-width="1.6" stroke-linejoin="round"/>' +
  '<line x1="1" y1="16" x2="27" y2="16" stroke="#1c312b" stroke-width="1.8" stroke-linecap="round"/>' +
  '</svg>';

const STORYBOOK_CREST_SVG =
  '<svg viewBox="0 0 68 48" aria-hidden="true">' +
  '<rect x="2" y="2" width="64" height="44" rx="10" fill="#ffe7b3" stroke="#1c312b" stroke-width="2.4"/>' +
  '<circle cx="46" cy="17" r="8" fill="#d9483b" stroke="#1c312b" stroke-width="2"/>' +
  '<path d="M6 42L22 17L34 33L44 21L62 42Z" fill="#2d7a53" stroke="#1c312b" stroke-width="2.2" stroke-linejoin="round"/>' +
  '<path d="M18 23.2L22 17L26 22.4L23.5 23.8L22 22.1L20 24.1Z" fill="#fffaf0"/>' +
  '<path d="M40.5 25L44 21L47.5 25.2L45.3 26.2L44 25.1L42.2 26.2Z" fill="#fffaf0"/>' +
  '</svg>';

const PAUSE_PLAY_ICON_SVG =
  '<span class="sg-icon-pause"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="2.5" width="3.2" height="11" rx="1" fill="currentColor"/><rect x="9.3" y="2.5" width="3.2" height="11" rx="1" fill="currentColor"/></svg></span>' +
  '<span class="sg-icon-play"><svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M4.2 2.6L13 8L4.2 13.4Z"/></svg></span>';

/**
 * Minimal Vibrant Storybook Flat Folk-Tale HTML/CSS overlay HUD.
 * - Keeps active play screen serene: Sunset Clock Dial + quiet corner pause button.
 * - Fades points HUD in only when points change, then fades smoothly back out.
 * - Zero bear peripheral alerts, zero frosted-glass blur, zero per-frame DOM allocations.
 */
export class GameUI {
  private readonly mountEl: HTMLElement;
  private readonly callbacks: GameUICallbacks;
  private readonly rootEl: HTMLDivElement;
  private readonly unsubscribers: Unsubscribe[] = [];
  private readonly skierClickHandlers: Array<{ btn: HTMLButtonElement; handler: () => void }> = [];

  // Visual reminders & flashes
  private readonly sunsetVignetteEl: HTMLDivElement;
  private readonly stumbleFlashEl: HTMLDivElement;
  private stumbleFlashTimerSec = 0;

  // Auto-Fading Score, Combo & Gift Pack (Top-Left, hidden by default)
  private readonly pointsHudEl: HTMLDivElement;
  private readonly scoreValueEl: HTMLSpanElement;
  private readonly comboBadgeEl: HTMLSpanElement;
  private readonly comboFillEl: HTMLDivElement;
  private readonly bagCardEl: HTMLDivElement;
  private readonly bagCountEl: HTMLSpanElement;
  private readonly bagFullTagEl: HTMLSpanElement;
  private readonly deliveredSubEl: HTMLSpanElement;
  private pointsVisibleTimerSec = 0;
  private lastTrackedScore = 0;
  private lastPointsVisible = false;

  // Coalesced Pickup / Stumble Micro-Chip
  private readonly pickupChipEl: HTMLDivElement;
  private readonly pickupPointsEl: HTMLSpanElement;
  private readonly pickupStarEl: HTMLSpanElement;
  private readonly pickupCountEl: HTMLSpanElement;
  private pickupAccumPoints = 0;
  private pickupAccumCount = 0;
  private pickupHighestTier: PresentTier = 'common';
  private pickupHighestTierRank = 0;
  private pickupTimerSec = 0;
  private pickupTone: '' | 'gift' | 'rare' | 'gold' | 'stumble' = '';
  private pickupBumpToggle = false;

  // Sunset Delivery Clock Dial (Top-Center)
  private readonly clockWrapEl: HTMLDivElement;
  private readonly clockPillEl: HTMLDivElement;
  private readonly clockIconWrapEl: HTMLSpanElement;
  private readonly clockTimeEl: HTMLSpanElement;
  private readonly clockBonusEl: HTMLSpanElement;
  private readonly clockFillEl: HTMLDivElement;
  private readonly clockCountdownEl: HTMLDivElement;
  private clockBonusTimerSec = 0;
  private clockBonusBumpToggle = false;
  private countdownBumpToggle = false;

  // Top-Right Subtle Pause & Transient Fork Toast
  private readonly stagePillEl: HTMLDivElement;
  private readonly stageBadgeEl: HTMLSpanElement;
  private readonly stageGlyphEl: HTMLSpanElement;
  private readonly stageNameEl: HTMLSpanElement;
  private readonly stageMultEl: HTMLSpanElement;
  private readonly pauseBtn: HTMLButtonElement;
  private stageAnnounceTimerSec = 0;

  // Modal Utility Toggle Buttons
  private readonly tiltBtn: HTMLButtonElement;
  private readonly snowBtn: HTMLButtonElement;
  private readonly debugBtn: HTMLButtonElement;
  private readonly statsBtn: HTMLButtonElement;

  // Top Broadcast Rail (Single-Slot Ribbon)
  private readonly ribbonEl: HTMLDivElement;
  private readonly ribbonPrimaryEl: HTMLSpanElement;
  private readonly ribbonSepEl: HTMLSpanElement;
  private readonly ribbonDetailEl: HTMLSpanElement;
  private readonly ribbonTimeEl: HTMLSpanElement;
  private readonly ribbonComboEl: HTMLSpanElement;
  private ribbonTimerSec = 0;
  private ribbonBumpToggle = false;

  // Wipeout / Airlift Banner
  private readonly wipeoutBannerEl: HTMLDivElement;
  private readonly wipeoutTitleEl: HTMLDivElement;
  private readonly wipeoutSubEl: HTMLDivElement;
  private readonly wipeoutFillEl: HTMLDivElement;

  // Lazy onboarding hint
  private readonly hintPillEl: HTMLDivElement;
  private activePlaySec = 0;

  // Telemetry Panel (Opt-in [P])
  private readonly telemetryEl: HTMLDivElement;
  private readonly teleFpsEl: HTMLSpanElement;
  private readonly teleFrameEl: HTMLSpanElement;
  private readonly teleTimingsEl: HTMLSpanElement;
  private readonly teleDrawsEl: HTMLSpanElement;
  private readonly teleChunksEl: HTMLSpanElement;
  private readonly teleRebasesEl: HTMLSpanElement;
  private readonly teleObjsEl: HTMLSpanElement;
  private readonly teleResEl: HTMLSpanElement;
  private readonly teleGeoTexEl: HTMLSpanElement;
  private readonly teleLeakEl: HTMLSpanElement;

  // Overlay Modal
  private readonly overlayEl: HTMLDivElement;
  private readonly overlayKickerEl: HTMLSpanElement;
  private readonly overlayTitleEl: HTMLHeadingElement;
  private readonly overlaySubEl: HTMLParagraphElement;
  private readonly summaryStripEl: HTMLDivElement;
  private readonly summaryScoreEl: HTMLDivElement;
  private readonly summaryDistEl: HTMLDivElement;
  private readonly summaryDeliveredEl: HTMLDivElement;
  private readonly summaryComboEl: HTMLDivElement;
  private readonly skierButtons = new Map<string, HTMLButtonElement>();
  private readonly dragModeBtn: HTMLButtonElement;
  private readonly tiltModeBtn: HTMLButtonElement;
  private readonly tiltStatusEl: HTMLDivElement;
  private readonly modalTogglesEl: HTMLDivElement;
  private readonly primaryActionBtn: HTMLButtonElement;
  private readonly restartActionBtn: HTMLButtonElement;

  // Dirty-checking cache
  private lastScoreText = '';
  private lastComboText = '';
  private lastComboIdle = true;
  private lastComboWidth = '';
  private lastBagText = '';
  private lastBagFull = false;
  private lastDeliveredText = '';
  private lastClockEnabled: boolean | null = null;
  private lastClockText = '';
  private lastClockUrgency: ClockUrgency = 'normal';
  private lastClockWidth = '';
  private lastCountdownSec = 0;
  private lastSunCy = '';
  private lastStageId = '';
  private lastSnowActive = false;
  private lastDebugActive = false;
  private lastStatsActive = false;
  private lastTiltEnabled = false;
  private lastTiltStatus: TiltControlStatus | '' = '';
  private lastHintText = '';
  private tiltFeedbackPending = false;
  private lastOverlayMode: OverlayMode | '' = '';
  private lastSelectedSkierId = '';
  private lastBannerMode: 'none' | 'wipeout' | 'airlift' = 'none';
  private lastWipeoutWidth = '';
  private lastHintVisible = false;
  private lastTelemetryVisible = false;
  private lastTelemetryTextKey = '';
  private lastSummaryKey = '';
  private disposed = false;

  // Bound event listeners
  private readonly onTiltToggleClick = (): void => {
    const currentlyActive =
      this.lastTiltEnabled &&
      (this.lastTiltStatus === 'active' || this.lastTiltStatus === 'waiting');
    const shouldEnable = !currentlyActive;
    this.tiltFeedbackPending = shouldEnable;
    this.callbacks.onSetTiltEnabled(shouldEnable);
    this.tiltBtn.blur();
  };
  private readonly onDragModeClick = (): void => {
    this.tiltFeedbackPending = false;
    this.callbacks.onSetTiltEnabled(false);
    this.dragModeBtn.blur();
  };
  private readonly onTiltModeClick = (): void => {
    this.tiltFeedbackPending = false;
    this.callbacks.onSetTiltEnabled(true);
    this.tiltModeBtn.blur();
  };
  private readonly onSnowClick = (): void => {
    this.snowBtn.blur();
    this.callbacks.onToggleBlizzard();
  };
  private readonly onDebugClick = (): void => {
    this.debugBtn.blur();
    this.callbacks.onToggleDebugDraw();
  };
  private readonly onStatsClick = (): void => {
    this.statsBtn.blur();
    this.callbacks.onToggleTelemetry();
  };
  private readonly onPauseClick = (): void => {
    this.pauseBtn.blur();
    this.callbacks.onTogglePause();
  };
  private readonly onPrimaryActionClick = (): void => {
    this.primaryActionBtn.blur();
    if (this.lastOverlayMode === 'paused') {
      this.callbacks.onResume();
    } else if (this.lastOverlayMode === 'gameover') {
      this.callbacks.onRestart();
    } else {
      this.callbacks.onStart();
    }
  };
  private readonly onRestartActionClick = (): void => {
    this.restartActionBtn.blur();
    this.callbacks.onRestart();
  };

  constructor(
    mountEl: HTMLElement,
    eventBus: EventBus<SimEventMap>,
    callbacks: GameUICallbacks,
  ) {
    this.mountEl = mountEl;
    this.callbacks = callbacks;

    const doc = mountEl.ownerDocument;
    this.rootEl = doc.createElement('div');
    this.rootEl.className = 'sg-root';

    const styleEl = doc.createElement('style');
    styleEl.textContent = HUD_STYLES;
    this.rootEl.appendChild(styleEl);

    // 0. Sunset Edge Reminder Vignette & Stumble Vignette Flash
    this.sunsetVignetteEl = doc.createElement('div');
    this.sunsetVignetteEl.className = 'sg-sunset-vignette';
    this.sunsetVignetteEl.dataset.urgency = 'normal';

    this.stumbleFlashEl = doc.createElement('div');
    this.stumbleFlashEl.className = 'sg-stumble-flash';

    // 1. Minimal Top Bar
    const topBar = doc.createElement('div');
    topBar.className = 'sg-topbar';

    // 1A. Top-Left Auto-Fading Points & Gift Pack Cluster (starts faded out)
    this.pointsHudEl = doc.createElement('div');
    this.pointsHudEl.className = 'sg-points-hud sg-points-faded';

    const scorePackCard = doc.createElement('div');
    scorePackCard.className = 'sg-hud-card sg-score-pack-card';

    const scoreBlock = doc.createElement('div');
    scoreBlock.className = 'sg-score-block';
    const scoreMain = doc.createElement('div');
    scoreMain.className = 'sg-score-main';
    this.scoreValueEl = doc.createElement('span');
    this.scoreValueEl.className = 'sg-score-value';
    this.scoreValueEl.textContent = '0';
    this.comboBadgeEl = doc.createElement('span');
    this.comboBadgeEl.className = 'sg-combo-badge sg-combo-idle';
    this.comboBadgeEl.textContent = '×1';
    scoreMain.append(this.scoreValueEl, this.comboBadgeEl);

    const comboTrack = doc.createElement('div');
    comboTrack.className = 'sg-bar-track';
    this.comboFillEl = doc.createElement('div');
    this.comboFillEl.className = 'sg-bar-fill';
    comboTrack.appendChild(this.comboFillEl);
    scoreBlock.append(scoreMain, comboTrack);

    const leftDivider = doc.createElement('div');
    leftDivider.className = 'sg-capsule-divider';

    this.bagCardEl = doc.createElement('div');
    this.bagCardEl.className = 'sg-bag-card';
    const bagIconWrap = doc.createElement('span');
    bagIconWrap.className = 'sg-bag-icon-wrap';
    bagIconWrap.innerHTML = GIFT_ICON_SVG;

    const bagNumbers = doc.createElement('div');
    bagNumbers.className = 'sg-bag-numbers';
    const bagCountRow = doc.createElement('div');
    bagCountRow.className = 'sg-bag-count-row';
    this.bagCountEl = doc.createElement('span');
    this.bagCountEl.className = 'sg-bag-count';
    this.bagCountEl.textContent = '0/12';
    this.bagFullTagEl = doc.createElement('span');
    this.bagFullTagEl.className = 'sg-bag-full-tag sg-hidden';
    this.bagFullTagEl.textContent = 'FULL';
    bagCountRow.append(this.bagCountEl, this.bagFullTagEl);

    this.deliveredSubEl = doc.createElement('span');
    this.deliveredSubEl.className = 'sg-delivered-sub';
    this.deliveredSubEl.textContent = '0 Delivered';
    bagNumbers.append(bagCountRow, this.deliveredSubEl);
    this.bagCardEl.append(bagIconWrap, bagNumbers);

    scorePackCard.append(scoreBlock, leftDivider, this.bagCardEl);

    this.pickupChipEl = doc.createElement('div');
    this.pickupChipEl.className = 'sg-pickup-chip sg-hidden';
    this.pickupChipEl.dataset.tone = 'gift';
    this.pickupPointsEl = doc.createElement('span');
    this.pickupPointsEl.className = 'sg-pickup-points';
    this.pickupStarEl = doc.createElement('span');
    this.pickupStarEl.className = 'sg-pickup-star sg-hidden';
    this.pickupStarEl.innerHTML = STAR_ICON_SVG;
    this.pickupCountEl = doc.createElement('span');
    this.pickupCountEl.className = 'sg-pickup-count sg-hidden';
    this.pickupChipEl.append(this.pickupPointsEl, this.pickupStarEl, this.pickupCountEl);

    this.pointsHudEl.append(scorePackCard, this.pickupChipEl);

    // 1B. Top-Center Sunset Delivery Clock Dial
    this.clockWrapEl = doc.createElement('div');
    this.clockWrapEl.className = 'sg-clock-wrap';

    this.clockPillEl = doc.createElement('div');
    this.clockPillEl.className = 'sg-clock-pill';
    this.clockPillEl.dataset.urgency = 'normal';

    const clockRow = doc.createElement('div');
    clockRow.className = 'sg-clock-row';
    this.clockIconWrapEl = doc.createElement('span');
    this.clockIconWrapEl.className = 'sg-clock-icon';
    this.clockIconWrapEl.innerHTML = SUNSET_DIAL_ICON_SVG;

    this.clockTimeEl = doc.createElement('span');
    this.clockTimeEl.className = 'sg-clock-time';
    this.clockTimeEl.textContent = '1:15';

    this.clockBonusEl = doc.createElement('span');
    this.clockBonusEl.className = 'sg-clock-bonus sg-hidden';
    this.clockBonusEl.textContent = '+3s';
    clockRow.append(this.clockIconWrapEl, this.clockTimeEl, this.clockBonusEl);

    const clockTrack = doc.createElement('div');
    clockTrack.className = 'sg-clock-track';
    this.clockFillEl = doc.createElement('div');
    this.clockFillEl.className = 'sg-clock-fill';
    clockTrack.appendChild(this.clockFillEl);
    this.clockPillEl.append(clockRow, clockTrack);

    this.clockCountdownEl = doc.createElement('div');
    this.clockCountdownEl.className = 'sg-clock-countdown sg-hidden';
    this.clockCountdownEl.textContent = '5s!';

    this.clockWrapEl.append(this.clockPillEl, this.clockCountdownEl);

    // 1C. Top-Right Quiet Pause Button + Transient Fork Toast
    const topRight = doc.createElement('div');
    topRight.className = 'sg-cluster-right';

    this.stagePillEl = doc.createElement('div');
    this.stagePillEl.className = 'sg-stage-pill';
    this.stageBadgeEl = doc.createElement('span');
    this.stageBadgeEl.className = 'sg-stage-badge';
    this.stageBadgeEl.dataset.shape = 'circle';
    this.stageGlyphEl = doc.createElement('span');
    this.stageGlyphEl.className = 'sg-stage-glyph';
    this.stageBadgeEl.appendChild(this.stageGlyphEl);

    const stageMeta = doc.createElement('span');
    stageMeta.className = 'sg-stage-meta';
    this.stageNameEl = doc.createElement('span');
    this.stageNameEl.className = 'sg-stage-name';
    this.stageMultEl = doc.createElement('span');
    this.stageMultEl.className = 'sg-stage-mult sg-hidden';
    stageMeta.append(this.stageNameEl, this.stageMultEl);
    this.stagePillEl.append(this.stageBadgeEl, stageMeta);

    this.pauseBtn = doc.createElement('button');
    this.pauseBtn.type = 'button';
    this.pauseBtn.className = 'sg-icon-btn sg-btn-pause';
    this.pauseBtn.dataset.paused = 'false';
    this.setAttr(this.pauseBtn, 'aria-label', 'Pause');
    this.setAttr(this.pauseBtn, 'title', 'Pause [Esc]');
    this.pauseBtn.innerHTML = PAUSE_PLAY_ICON_SVG;
    this.pauseBtn.addEventListener('click', this.onPauseClick);

    topRight.append(this.stagePillEl, this.pauseBtn);
    topBar.append(this.pointsHudEl, this.clockWrapEl, topRight);

    // 2. Single-Slot Top Broadcast Rail
    const topRail = doc.createElement('div');
    topRail.className = 'sg-top-rail';

    this.ribbonEl = doc.createElement('div');
    this.ribbonEl.className = 'sg-broadcast-ribbon sg-hidden';
    this.ribbonEl.dataset.tone = 'delivery';
    const ribbonContent = doc.createElement('div');
    ribbonContent.className = 'sg-ribbon-content';
    this.ribbonPrimaryEl = doc.createElement('span');
    this.ribbonPrimaryEl.className = 'sg-ribbon-primary';
    this.ribbonSepEl = doc.createElement('span');
    this.ribbonSepEl.className = 'sg-ribbon-sep';
    this.ribbonSepEl.textContent = '·';
    this.ribbonDetailEl = doc.createElement('span');
    this.ribbonDetailEl.className = 'sg-ribbon-detail';
    this.ribbonTimeEl = doc.createElement('span');
    this.ribbonTimeEl.className = 'sg-ribbon-time sg-hidden';
    this.ribbonComboEl = doc.createElement('span');
    this.ribbonComboEl.className = 'sg-ribbon-combo sg-hidden';
    ribbonContent.append(
      this.ribbonPrimaryEl,
      this.ribbonSepEl,
      this.ribbonDetailEl,
      this.ribbonTimeEl,
      this.ribbonComboEl,
    );
    this.ribbonEl.appendChild(ribbonContent);
    topRail.appendChild(this.ribbonEl);

    // 3. Wipeout / Helicopter Airlift Banner
    this.wipeoutBannerEl = doc.createElement('div');
    this.wipeoutBannerEl.className = 'sg-wipeout-banner sg-hidden';
    this.wipeoutBannerEl.dataset.mode = 'wipeout';
    this.wipeoutTitleEl = doc.createElement('div');
    this.wipeoutTitleEl.className = 'sg-wipeout-title';
    this.wipeoutTitleEl.textContent = 'Wipeout!';
    this.wipeoutSubEl = doc.createElement('div');
    this.wipeoutSubEl.className = 'sg-wipeout-sub';
    this.wipeoutSubEl.textContent = 'Back on your skis soon...';
    const wipeoutBar = doc.createElement('div');
    wipeoutBar.className = 'sg-wipeout-bar';
    this.wipeoutFillEl = doc.createElement('div');
    this.wipeoutFillEl.className = 'sg-wipeout-fill';
    wipeoutBar.appendChild(this.wipeoutFillEl);
    this.wipeoutBannerEl.append(this.wipeoutTitleEl, this.wipeoutSubEl, wipeoutBar);

    // 4. Lazy Onboarding Hint
    this.hintPillEl = doc.createElement('div');
    this.hintPillEl.className = 'sg-hint-pill sg-hidden';
    this.lastHintText = formatControlsHint(false);
    this.hintPillEl.textContent = this.lastHintText;

    // 5. Opt-in Telemetry Panel [P]
    this.telemetryEl = doc.createElement('div');
    this.telemetryEl.className = 'sg-telemetry sg-hidden';
    const teleTitle = doc.createElement('div');
    teleTitle.className = 'sg-tele-title';
    teleTitle.textContent = 'Telemetry & Leak Monitor';
    this.telemetryEl.appendChild(teleTitle);

    this.teleFpsEl = this.addTelemetryRow(doc, this.telemetryEl, 'FPS');
    this.teleFrameEl = this.addTelemetryRow(doc, this.telemetryEl, 'Frame (cur/avg)');
    this.teleTimingsEl = this.addTelemetryRow(doc, this.telemetryEl, 'Sim / Rnd / Strm');
    this.teleDrawsEl = this.addTelemetryRow(doc, this.telemetryEl, 'Draws / Tris');
    this.teleChunksEl = this.addTelemetryRow(doc, this.telemetryEl, 'Chunks (act/q)');
    this.teleRebasesEl = this.addTelemetryRow(doc, this.telemetryEl, 'Origin Rebases');
    this.teleObjsEl = this.addTelemetryRow(doc, this.telemetryEl, 'GPU Objects');
    this.teleResEl = this.addTelemetryRow(doc, this.telemetryEl, 'GPU Resources');
    this.teleGeoTexEl = this.addTelemetryRow(doc, this.telemetryEl, 'Geos / Textures');
    this.teleLeakEl = this.addTelemetryRow(doc, this.telemetryEl, 'Leak Check');

    // 6. Vibrant Storybook Flat Folk-Tale Start / Pause / Sundown Modal
    this.overlayEl = doc.createElement('div');
    this.overlayEl.className = 'sg-overlay';

    const modal = doc.createElement('div');
    modal.className = 'sg-modal';

    const headerRow = doc.createElement('div');
    headerRow.className = 'sg-modal-header-row';
    const headerLeft = doc.createElement('div');
    this.overlayKickerEl = doc.createElement('span');
    this.overlayKickerEl.className = 'sg-modal-kicker';
    this.overlayKickerEl.textContent = 'Alpine Gift Post';

    this.overlayTitleEl = doc.createElement('h1');
    this.overlayTitleEl.className = 'sg-modal-title';
    this.overlayTitleEl.textContent = 'Before Sunset';
    headerLeft.append(this.overlayKickerEl, this.overlayTitleEl);

    const crestEl = doc.createElement('div');
    crestEl.className = 'sg-modal-crest';
    crestEl.innerHTML = STORYBOOK_CREST_SVG;
    headerRow.append(headerLeft, crestEl);

    this.overlaySubEl = doc.createElement('p');
    this.overlaySubEl.className = 'sg-modal-sub';
    this.overlaySubEl.textContent =
      'Gather parcels down the mountain and toss them to villages before sundown to buy extra daylight!';

    this.summaryStripEl = doc.createElement('div');
    this.summaryStripEl.className = 'sg-summary-strip sg-hidden';
    this.summaryScoreEl = this.addSummaryBox(doc, this.summaryStripEl, 'Score');
    this.summaryDistEl = this.addSummaryBox(doc, this.summaryStripEl, 'Distance');
    this.summaryDeliveredEl = this.addSummaryBox(doc, this.summaryStripEl, 'Delivered');
    this.summaryComboEl = this.addSummaryBox(doc, this.summaryStripEl, 'Best Combo');

    const skierLabel = doc.createElement('div');
    skierLabel.className = 'sg-section-label';
    skierLabel.textContent = 'Choose Courier';

    const skierGrid = doc.createElement('div');
    skierGrid.className = 'sg-skier-grid';
    for (const skier of Object.values(SKIERS)) {
      const info = formatSkierCardInfo(skier);
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'sg-skier-card';
      btn.dataset.skierId = info.id;

      const top = doc.createElement('div');
      top.className = 'sg-skier-top';
      const swatch = doc.createElement('span');
      swatch.className = 'sg-skier-swatch';
      swatch.style.background = `linear-gradient(135deg, ${info.primaryColor} 50%, ${info.accentColor} 50%)`;
      const nameEl = doc.createElement('span');
      nameEl.className = 'sg-skier-name';
      nameEl.textContent = info.name;
      top.append(swatch, nameEl);

      const meta = doc.createElement('div');
      meta.className = 'sg-skier-meta';
      meta.textContent = `${info.maxSpeedLabel} · ${info.capacityLabel}`;

      const perk = doc.createElement('span');
      perk.className = 'sg-skier-perk';
      perk.textContent = info.perkLabel;

      btn.append(top, meta, perk);
      const handler = (): void => {
        btn.blur();
        this.callbacks.onSelectSkier(info.id);
      };
      btn.addEventListener('click', handler);
      this.skierClickHandlers.push({ btn, handler });
      this.skierButtons.set(info.id, btn);
      skierGrid.appendChild(btn);
    }

    const steerSection = doc.createElement('div');
    steerSection.className = 'sg-steer-section';
    const steerLabel = doc.createElement('div');
    steerLabel.className = 'sg-section-label';
    steerLabel.textContent = 'Steering';

    const steerRow = doc.createElement('div');
    steerRow.className = 'sg-steer-row';
    const steerSeg = doc.createElement('div');
    steerSeg.className = 'sg-steer-segment';

    this.dragModeBtn = doc.createElement('button');
    this.dragModeBtn.type = 'button';
    this.dragModeBtn.className = 'sg-steer-btn sg-btn-steer-drag';
    this.dragModeBtn.dataset.active = 'true';
    this.setAttr(this.dragModeBtn, 'aria-pressed', 'true');
    this.dragModeBtn.textContent = 'Touch / Drag';
    this.dragModeBtn.addEventListener('click', this.onDragModeClick);

    this.tiltModeBtn = doc.createElement('button');
    this.tiltModeBtn.type = 'button';
    this.tiltModeBtn.className = 'sg-steer-btn sg-btn-steer-tilt';
    this.tiltModeBtn.dataset.active = 'false';
    this.setAttr(this.tiltModeBtn, 'aria-pressed', 'false');
    this.tiltModeBtn.textContent = 'Tilt';
    this.tiltModeBtn.addEventListener('click', this.onTiltModeClick);

    steerSeg.append(this.dragModeBtn, this.tiltModeBtn);
    steerRow.appendChild(steerSeg);

    this.tiltStatusEl = doc.createElement('div');
    this.tiltStatusEl.className = 'sg-steer-status sg-hidden';
    this.tiltStatusEl.dataset.tone = '';
    this.setAttr(this.tiltStatusEl, 'aria-live', 'polite');

    steerSection.append(steerLabel, steerRow, this.tiltStatusEl);

    this.modalTogglesEl = doc.createElement('div');
    this.modalTogglesEl.className = 'sg-modal-toggles';
    this.tiltBtn = this.makeToggleButton(doc, 'Tilt', 'sg-modal-toggle-btn sg-btn-tilt', this.onTiltToggleClick);
    this.snowBtn = this.makeToggleButton(doc, 'Snow [B]', 'sg-modal-toggle-btn sg-btn-snow', this.onSnowClick);
    this.debugBtn = this.makeToggleButton(doc, 'Debug [G]', 'sg-modal-toggle-btn sg-btn-debug', this.onDebugClick);
    this.statsBtn = this.makeToggleButton(doc, 'Stats [P]', 'sg-modal-toggle-btn sg-btn-stats', this.onStatsClick);
    this.modalTogglesEl.append(this.tiltBtn, this.snowBtn, this.debugBtn, this.statsBtn);

    const controlsBox = doc.createElement('div');
    controlsBox.className = 'sg-controls-box';
    controlsBox.innerHTML =
      '<div class="sg-controls-line"><strong>Desktop:</strong> <span class="sg-kbd">A</span>/<span class="sg-kbd">D</span> or Arrows carve · <span class="sg-kbd">Space</span> jump · <span class="sg-kbd">S</span> brake</div>' +
      '<div class="sg-controls-line"><strong>Mobile:</strong> Drag or Tilt carve · Tap jump · 2-finger brake · <span class="sg-kbd">Esc</span> Pause</div>';

    const actionsRow = doc.createElement('div');
    actionsRow.className = 'sg-modal-actions';
    this.primaryActionBtn = doc.createElement('button');
    this.primaryActionBtn.type = 'button';
    this.primaryActionBtn.className = 'sg-cta-btn sg-cta-primary';
    this.primaryActionBtn.textContent = 'Hit the Slopes';
    this.primaryActionBtn.addEventListener('click', this.onPrimaryActionClick);

    this.restartActionBtn = doc.createElement('button');
    this.restartActionBtn.type = 'button';
    this.restartActionBtn.className = 'sg-cta-btn sg-cta-secondary sg-hidden';
    this.restartActionBtn.textContent = 'Restart';
    this.restartActionBtn.addEventListener('click', this.onRestartActionClick);

    actionsRow.append(this.primaryActionBtn, this.restartActionBtn);
    modal.append(
      headerRow,
      this.overlaySubEl,
      this.summaryStripEl,
      skierLabel,
      skierGrid,
      steerSection,
      this.modalTogglesEl,
      controlsBox,
      actionsRow,
    );
    this.overlayEl.appendChild(modal);

    this.rootEl.append(
      this.sunsetVignetteEl,
      this.stumbleFlashEl,
      topBar,
      topRail,
      this.wipeoutBannerEl,
      this.hintPillEl,
      this.telemetryEl,
      this.overlayEl,
    );
    this.mountEl.appendChild(this.rootEl);

    // Subscribe cleanly (4 EventBus channels; bear peripheral beacon removed)
    this.unsubscribers.push(
      eventBus.on('PRESENT_PICKED_UP', (ev) => {
        this.pushPickupBurst(ev);
      }),
      eventBus.on('PRESENT_DELIVERED', (ev) => {
        this.showDeliveryRibbon(ev);
      }),
      eventBus.on('FORK_ENTERED', () => {
        this.stageAnnounceTimerSec = STAGE_ANNOUNCE_DURATION_SEC;
        this.stagePillEl.classList.add('sg-stage-announce');
      }),
      eventBus.on('PLAYER_WIPEOUT', (ev) => {
        this.showStumbleChip(ev);
      }),
    );
  }

  resetRunState(): void {
    this.activePlaySec = 0;
    this.stageAnnounceTimerSec = 0;
    this.stagePillEl.classList.remove('sg-stage-announce');

    this.pointsVisibleTimerSec = 0;
    this.lastTrackedScore = 0;
    this.lastPointsVisible = false;
    this.pointsHudEl.classList.remove('sg-points-visible');
    this.pointsHudEl.classList.add('sg-points-faded');

    this.clockBonusTimerSec = 0;
    this.clockBonusEl.classList.add('sg-hidden');
    this.clockCountdownEl.classList.add('sg-hidden');
    this.sunsetVignetteEl.dataset.urgency = 'normal';
    this.lastClockUrgency = 'normal';
    this.lastCountdownSec = 0;

    this.pickupAccumPoints = 0;
    this.pickupAccumCount = 0;
    this.pickupHighestTier = 'common';
    this.pickupHighestTierRank = 0;
    this.pickupTimerSec = 0;
    this.pickupTone = '';
    this.pickupChipEl.classList.remove('sg-chip-visible', 'sg-bump-a', 'sg-bump-b');
    this.pickupChipEl.classList.add('sg-hidden');

    this.ribbonTimerSec = 0;
    this.ribbonEl.classList.remove('sg-ribbon-visible', 'sg-bump-a', 'sg-bump-b');
    this.ribbonEl.classList.add('sg-hidden');

    this.stumbleFlashTimerSec = 0;
    this.stumbleFlashEl.classList.remove('sg-stumble-active');
    this.tiltFeedbackPending = false;
  }

  update(data: GameUIUpdateData, frameDtSec: number): void {
    if (this.disposed) return;

    const {
      simState,
      overlayMode,
      hasSteered,
      debugDrawEnabled,
      telemetryVisible,
      tiltEnabled,
      tiltStatus,
    } = data;
    const dt = Number.isFinite(frameDtSec) && frameDtSec > 0 ? frameDtSec : 0;

    // 1. Auto-Fading Score & Pack (only visible when points change, fades out otherwise)
    if (simState.score !== this.lastTrackedScore) {
      if (simState.score > 0 || this.lastTrackedScore > 0) {
        this.pointsVisibleTimerSec = POINTS_FADE_DELAY_SEC;
      }
      this.lastTrackedScore = simState.score;
    }

    const scoreText = formatScore(simState.score);
    if (scoreText !== this.lastScoreText) {
      this.lastScoreText = scoreText;
      this.scoreValueEl.textContent = scoreText;
    }

    const comboActive = simState.comboTimerSec > 0 || simState.comboMultiplier > 1;
    const comboText = formatMultiplier(simState.comboMultiplier).replace(/^x/, '×');
    if (comboText !== this.lastComboText) {
      this.lastComboText = comboText;
      this.comboBadgeEl.textContent = comboText;
    }
    if (!comboActive !== this.lastComboIdle) {
      this.lastComboIdle = !comboActive;
      this.comboBadgeEl.classList.toggle('sg-combo-idle', this.lastComboIdle);
    }

    const comboRatio = computeRatio01(simState.comboTimerSec, simState.comboDurationSec);
    const comboWidth = `${Math.round(comboRatio * 1000) / 10}%`;
    if (comboWidth !== this.lastComboWidth) {
      this.lastComboWidth = comboWidth;
      this.comboFillEl.style.width = comboWidth;
    }

    const bagText = `${simState.carriedCount}/${simState.maxCarryCapacity}`;
    if (bagText !== this.lastBagText) {
      this.lastBagText = bagText;
      this.bagCountEl.textContent = bagText;
    }
    const bagFull = simState.maxCarryCapacity > 0 && simState.carriedCount >= simState.maxCarryCapacity;
    if (bagFull !== this.lastBagFull) {
      this.lastBagFull = bagFull;
      this.bagCardEl.classList.toggle('sg-bag-full', bagFull);
      this.bagFullTagEl.classList.toggle('sg-hidden', !bagFull);
    }
    const deliveredText = `${simState.deliveredTotal} Delivered`;
    if (deliveredText !== this.lastDeliveredText) {
      this.lastDeliveredText = deliveredText;
      this.deliveredSubEl.textContent = deliveredText;
    }

    // 2. Sunset Delivery Clock Dial & Low-Time Reminders
    const clockEnabled = Boolean(simState.clockEnabled);
    if (clockEnabled !== this.lastClockEnabled) {
      this.lastClockEnabled = clockEnabled;
      this.clockWrapEl.classList.toggle('sg-hidden', !clockEnabled);
    }

    if (clockEnabled) {
      const timeSec = simState.timeRemainingSec;
      const clockText = formatSunsetClock(timeSec);
      if (clockText !== this.lastClockText) {
        this.lastClockText = clockText;
        this.clockTimeEl.textContent = clockText;
      }

      const urgency = getClockUrgency(timeSec, overlayMode === 'playing' && !simState.paused);
      if (urgency !== this.lastClockUrgency) {
        this.lastClockUrgency = urgency;
        this.clockPillEl.dataset.urgency = urgency;
        this.sunsetVignetteEl.dataset.urgency = urgency;
      }

      const clockRatio = computeRatio01(timeSec, simState.maxTimeSec);
      const clockWidth = `${Math.round(clockRatio * 1000) / 10}%`;
      if (clockWidth !== this.lastClockWidth) {
        this.lastClockWidth = clockWidth;
        this.clockFillEl.style.width = clockWidth;
      }

      // Sink the dial sun icon cleanly as sunset progresses
      const sunDisc = this.clockIconWrapEl.children?.[0]?.children?.[0] as SVGElement | undefined;
      if (sunDisc && typeof sunDisc.setAttribute === 'function') {
        const sunCy = (7.2 + clamp(simState.sunsetProgress, 0, 1) * 7.8).toFixed(2);
        if (sunCy !== this.lastSunCy) {
          this.lastSunCy = sunCy;
          sunDisc.setAttribute('cy', sunCy);
        }
      }

      const showCountdown =
        overlayMode === 'playing' && !simState.paused && timeSec > 0 && timeSec <= 5.0;
      const ceilSec = showCountdown ? Math.ceil(timeSec) : 0;
      if (ceilSec !== this.lastCountdownSec) {
        this.lastCountdownSec = ceilSec;
        if (ceilSec > 0) {
          this.clockCountdownEl.textContent = `${ceilSec}s!`;
          this.clockCountdownEl.classList.remove('sg-hidden');
          this.countdownBumpToggle = this.triggerBump(
            this.clockCountdownEl,
            this.countdownBumpToggle,
          );
        } else {
          this.clockCountdownEl.classList.add('sg-hidden');
        }
      }
    } else if (this.lastClockUrgency !== 'normal') {
      this.lastClockUrgency = 'normal';
      this.sunsetVignetteEl.dataset.urgency = 'normal';
      this.clockCountdownEl.classList.add('sg-hidden');
    }

    // 3. Stage Display Info (revealed transiently only on FORK_ENTERED)
    if (simState.activeStageId !== this.lastStageId) {
      this.lastStageId = simState.activeStageId;
      const stage = formatStageDisplay(simState.activeStageId);
      this.stagePillEl.dataset.stage = stage.id;
      this.stageBadgeEl.dataset.shape = stage.badgeShape;
      this.stageGlyphEl.style.backgroundColor = stage.badgeColor;
      this.stageNameEl.textContent = stage.name;
      if (stage.multiplier > 1) {
        this.stageMultEl.textContent = stage.multiplierLabel.replace(/x$/i, '×');
        this.stageMultEl.classList.remove('sg-hidden');
      } else {
        this.stageMultEl.textContent = '';
        this.stageMultEl.classList.add('sg-hidden');
      }
    }

    // 4. Modal Utility Toggles
    const blizzardOn = simState.activeWeather.blizzardEnabled;
    if (blizzardOn !== this.lastSnowActive) {
      this.lastSnowActive = blizzardOn;
      const val = String(blizzardOn);
      this.snowBtn.dataset.active = val;
      this.setAttr(this.snowBtn, 'aria-pressed', val);
    }
    if (debugDrawEnabled !== this.lastDebugActive) {
      this.lastDebugActive = debugDrawEnabled;
      const val = String(debugDrawEnabled);
      this.debugBtn.dataset.active = val;
      this.setAttr(this.debugBtn, 'aria-pressed', val);
    }
    if (telemetryVisible !== this.lastStatsActive) {
      this.lastStatsActive = telemetryVisible;
      const val = String(telemetryVisible);
      this.statsBtn.dataset.active = val;
      this.setAttr(this.statsBtn, 'aria-pressed', val);
    }
    const overlayChanged = overlayMode !== this.lastOverlayMode;
    if (
      tiltEnabled !== this.lastTiltEnabled ||
      tiltStatus !== this.lastTiltStatus ||
      overlayChanged
    ) {
      this.lastTiltEnabled = tiltEnabled;
      this.lastTiltStatus = tiltStatus;
      const tiltActiveOrWaiting =
        tiltEnabled && (tiltStatus === 'active' || tiltStatus === 'waiting');
      const tiltSelected = tiltActiveOrWaiting || tiltStatus === 'requesting';
      const tiltSupported = tiltStatus !== 'unsupported';
      const tiltUnavailable = !tiltSupported || tiltStatus === 'insecure';

      this.tiltBtn.classList.toggle('sg-hidden', !tiltSupported);
      const tiltBtnActiveStr = String(tiltActiveOrWaiting);
      this.tiltBtn.dataset.active = tiltBtnActiveStr;
      this.setAttr(this.tiltBtn, 'aria-pressed', tiltBtnActiveStr);

      const dragSelectedStr = String(!tiltSelected);
      const tiltSelectedStr = String(tiltSelected);
      this.dragModeBtn.dataset.active = dragSelectedStr;
      this.setAttr(this.dragModeBtn, 'aria-pressed', dragSelectedStr);
      this.tiltModeBtn.dataset.active = tiltSelectedStr;
      this.setAttr(this.tiltModeBtn, 'aria-pressed', tiltSelectedStr);
      this.tiltModeBtn.dataset.disabled = String(tiltUnavailable);
      this.setAttr(this.tiltModeBtn, 'aria-disabled', String(tiltUnavailable));

      const statusText = formatTiltStatusText(tiltEnabled, tiltStatus);
      this.tiltStatusEl.textContent = statusText;
      this.tiltStatusEl.classList.toggle('sg-hidden', statusText.length === 0);
      const isWarn =
        tiltStatus === 'denied' ||
        tiltStatus === 'insecure' ||
        tiltStatus === 'no-sensor' ||
        tiltStatus === 'unsupported';
      this.tiltStatusEl.dataset.tone = tiltStatus === 'active' ? 'ok' : isWarn ? 'warn' : '';
    }

    if (this.tiltFeedbackPending) {
      if (tiltStatus === 'active') {
        this.tiltFeedbackPending = false;
      } else if (
        tiltStatus === 'denied' ||
        tiltStatus === 'insecure' ||
        tiltStatus === 'no-sensor' ||
        tiltStatus === 'unsupported'
      ) {
        this.tiltFeedbackPending = false;
        const msg = formatTiltStatusText(tiltEnabled, tiltStatus);
        if (overlayMode === 'playing' && msg.length > 0) {
          this.showTiltWarningRibbon(msg);
        }
      }
    }

    // 5. Wipeout / Helicopter Airlift Banner
    const bannerMode: 'none' | 'wipeout' | 'airlift' =
      simState.skierState === 'airlift'
        ? 'airlift'
        : simState.skierState === 'wipeout'
          ? 'wipeout'
          : 'none';

    if (bannerMode !== this.lastBannerMode) {
      this.lastBannerMode = bannerMode;
      this.wipeoutBannerEl.classList.toggle('sg-hidden', bannerMode === 'none');
      if (bannerMode === 'airlift') {
        this.wipeoutBannerEl.dataset.mode = 'airlift';
        this.wipeoutTitleEl.textContent = 'Helicopter Rescue!';
        this.wipeoutSubEl.textContent = 'Airlifting back to trail — clock ticking!';
      } else if (bannerMode === 'wipeout') {
        this.wipeoutBannerEl.dataset.mode = 'wipeout';
        this.wipeoutTitleEl.textContent = 'Wipeout!';
        this.wipeoutSubEl.textContent = simState.airlift.active
          ? 'Rescue flare lit — chopper inbound!'
          : 'Back on your skis soon...';
      }
    }
    if (bannerMode === 'airlift') {
      const prog = clamp(simState.airlift.progress, 0, 1);
      const wStr = `${Math.round(prog * 1000) / 10}%`;
      if (wStr !== this.lastWipeoutWidth) {
        this.lastWipeoutWidth = wStr;
        this.wipeoutFillEl.style.width = wStr;
      }
    } else if (bannerMode === 'wipeout') {
      const prog = 1 - computeRatio01(simState.wipeoutTimerSec, simState.wipeoutDurationSec);
      const wStr = `${Math.round(prog * 1000) / 10}%`;
      if (wStr !== this.lastWipeoutWidth) {
        this.lastWipeoutWidth = wStr;
        this.wipeoutFillEl.style.width = wStr;
      }
    }

    // 6. Advance HUD fade & notification timers during active play
    if (overlayMode === 'playing' && !simState.paused) {
      this.activePlaySec += dt;
      this.stepNotifications(dt);
    }

    const pointsVisible =
      overlayMode === 'playing' &&
      !simState.paused &&
      (this.pointsVisibleTimerSec > 0 || this.pickupTimerSec > 0);
    if (pointsVisible !== this.lastPointsVisible) {
      this.lastPointsVisible = pointsVisible;
      this.pointsHudEl.classList.toggle('sg-points-visible', pointsVisible);
      this.pointsHudEl.classList.toggle('sg-points-faded', !pointsVisible);
    }

    const hintVisible =
      overlayMode === 'playing' &&
      !simState.paused &&
      !hasSteered &&
      this.activePlaySec >= LAZY_HINT_DELAY_SEC;
    if (hintVisible !== this.lastHintVisible) {
      this.lastHintVisible = hintVisible;
      this.hintPillEl.classList.toggle('sg-hidden', !hintVisible);
    }
    if (hintVisible) {
      const hintText = formatControlsHint(tiltStatus === 'active');
      if (hintText !== this.lastHintText) {
        this.lastHintText = hintText;
        this.hintPillEl.textContent = hintText;
      }
    }

    // 7. Telemetry Panel
    if (telemetryVisible !== this.lastTelemetryVisible) {
      this.lastTelemetryVisible = telemetryVisible;
      this.telemetryEl.classList.toggle('sg-hidden', !telemetryVisible);
    }
    if (telemetryVisible) {
      this.updateTelemetryPanel(data);
    }

    // 8. Overlay Modal
    this.updateOverlay(data);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (let i = 0; i < this.unsubscribers.length; i++) {
      this.unsubscribers[i]!();
    }
    this.unsubscribers.length = 0;

    for (let i = 0; i < this.skierClickHandlers.length; i++) {
      const entry = this.skierClickHandlers[i]!;
      entry.btn.removeEventListener('click', entry.handler);
    }
    this.skierClickHandlers.length = 0;

    this.tiltBtn.removeEventListener('click', this.onTiltToggleClick);
    this.dragModeBtn.removeEventListener('click', this.onDragModeClick);
    this.tiltModeBtn.removeEventListener('click', this.onTiltModeClick);
    this.snowBtn.removeEventListener('click', this.onSnowClick);
    this.debugBtn.removeEventListener('click', this.onDebugClick);
    this.statsBtn.removeEventListener('click', this.onStatsClick);
    this.pauseBtn.removeEventListener('click', this.onPauseClick);
    this.primaryActionBtn.removeEventListener('click', this.onPrimaryActionClick);
    this.restartActionBtn.removeEventListener('click', this.onRestartActionClick);

    if (this.rootEl.parentElement === this.mountEl) {
      this.mountEl.removeChild(this.rootEl);
    }
  }

  private revealPointsCluster(): void {
    this.pointsVisibleTimerSec = POINTS_FADE_DELAY_SEC;
    if (!this.lastPointsVisible) {
      this.lastPointsVisible = true;
      this.pointsHudEl.classList.add('sg-points-visible');
      this.pointsHudEl.classList.remove('sg-points-faded');
    }
  }

  private showTiltWarningRibbon(message: string): void {
    this.ribbonTimerSec = 2.4;
    this.ribbonEl.dataset.tone = 'warning';
    this.ribbonPrimaryEl.textContent = 'TILT UNAVAILABLE';
    this.ribbonDetailEl.textContent = message;
    this.ribbonTimeEl.classList.add('sg-hidden');
    this.ribbonComboEl.classList.add('sg-hidden');
    this.ribbonEl.classList.remove('sg-hidden');
    this.ribbonEl.classList.add('sg-ribbon-visible');
    this.ribbonBumpToggle = this.triggerBump(this.ribbonEl, this.ribbonBumpToggle);
  }

  private pushPickupBurst(ev: SimEventMap['PRESENT_PICKED_UP']): void {
    this.revealPointsCluster();
    const def = getPresentDef(ev.presentDefId);
    const tier = def?.tier ?? resolvePresentTier(ev.presentDefId);
    const rank = def?.tierRank ?? 1;

    if (this.pickupTimerSec > 0 && this.pickupTone !== 'stumble') {
      this.pickupAccumPoints += ev.pickupPoints;
      this.pickupAccumCount += 1;
      if (rank > this.pickupHighestTierRank) {
        this.pickupHighestTierRank = rank;
        this.pickupHighestTier = tier;
      }
    } else {
      this.pickupAccumPoints = ev.pickupPoints;
      this.pickupAccumCount = 1;
      this.pickupHighestTierRank = rank;
      this.pickupHighestTier = tier;
    }

    const chip = formatPickupBurstChip(
      this.pickupAccumPoints,
      this.pickupAccumCount,
      this.pickupHighestTier,
    );
    this.pickupTimerSec = PICKUP_CHIP_DURATION_SEC;
    if (this.pickupTone !== chip.tone) {
      this.pickupTone = chip.tone;
      this.pickupChipEl.dataset.tone = chip.tone;
    }
    this.pickupPointsEl.textContent = chip.pointsText;
    this.pickupStarEl.classList.toggle('sg-hidden', !chip.hasHighlight);
    this.pickupCountEl.textContent = chip.countText;
    this.pickupCountEl.classList.toggle('sg-hidden', chip.countText.length === 0);

    this.pickupChipEl.classList.remove('sg-hidden');
    this.pickupChipEl.classList.add('sg-chip-visible');
    this.pickupBumpToggle = this.triggerBump(this.pickupChipEl, this.pickupBumpToggle);
  }

  private showDeliveryRibbon(ev: SimEventMap['PRESENT_DELIVERED']): void {
    this.revealPointsCluster();
    const ribbon = formatDeliveryRibbon(ev);
    this.ribbonTimerSec = ribbon.durationSec;
    this.ribbonEl.dataset.tone = 'delivery';
    this.ribbonPrimaryEl.textContent = ribbon.pointsText;
    this.ribbonDetailEl.textContent = ribbon.detailText;

    const bonusText = formatTimeBonusTag(ev.timeBonusSec ?? 0);
    if (bonusText.length > 0) {
      this.ribbonTimeEl.textContent = bonusText;
      this.ribbonTimeEl.classList.remove('sg-hidden');
      this.clockBonusTimerSec = CLOCK_BONUS_DURATION_SEC;
      this.clockBonusEl.textContent = bonusText;
      this.clockBonusEl.classList.remove('sg-hidden');
      this.clockBonusBumpToggle = this.triggerBump(
        this.clockBonusEl,
        this.clockBonusBumpToggle,
      );
    } else {
      this.ribbonTimeEl.classList.add('sg-hidden');
    }

    this.ribbonComboEl.textContent = ribbon.comboText;
    this.ribbonComboEl.classList.toggle('sg-hidden', ribbon.comboText.length === 0);

    this.ribbonEl.classList.remove('sg-hidden');
    this.ribbonEl.classList.add('sg-ribbon-visible');
    this.ribbonBumpToggle = this.triggerBump(this.ribbonEl, this.ribbonBumpToggle);
  }

  private showStumbleChip(ev: SimEventMap['PLAYER_WIPEOUT']): void {
    const stumble = formatStumbleChip(ev);
    if (!stumble) return;

    this.revealPointsCluster();
    this.pickupAccumPoints = 0;
    this.pickupAccumCount = 0;
    this.pickupHighestTier = 'common';
    this.pickupHighestTierRank = 0;
    this.pickupTimerSec = stumble.durationSec;
    if (this.pickupTone !== 'stumble') {
      this.pickupTone = 'stumble';
      this.pickupChipEl.dataset.tone = 'stumble';
    }
    this.pickupPointsEl.textContent = stumble.text;
    this.pickupStarEl.classList.add('sg-hidden');
    this.pickupCountEl.classList.add('sg-hidden');
    this.pickupChipEl.classList.remove('sg-hidden');
    this.pickupChipEl.classList.add('sg-chip-visible');
    this.pickupBumpToggle = this.triggerBump(this.pickupChipEl, this.pickupBumpToggle);

    this.stumbleFlashTimerSec = STUMBLE_FLASH_DURATION_SEC;
    this.stumbleFlashEl.classList.add('sg-stumble-active');
  }

  private stepNotifications(dt: number): void {
    if (this.pointsVisibleTimerSec > 0) {
      this.pointsVisibleTimerSec = Math.max(0, this.pointsVisibleTimerSec - dt);
    }

    if (this.clockBonusTimerSec > 0) {
      this.clockBonusTimerSec = Math.max(0, this.clockBonusTimerSec - dt);
      if (this.clockBonusTimerSec === 0) {
        this.clockBonusEl.classList.add('sg-hidden');
      }
    }

    if (this.pickupTimerSec > 0) {
      this.pickupTimerSec -= dt;
      if (this.pickupTimerSec <= 0.16 && this.pickupChipEl.classList.contains('sg-chip-visible')) {
        this.pickupChipEl.classList.remove('sg-chip-visible');
      }
      if (this.pickupTimerSec <= 0) {
        this.pickupTimerSec = 0;
        this.pickupAccumPoints = 0;
        this.pickupAccumCount = 0;
        this.pickupHighestTier = 'common';
        this.pickupHighestTierRank = 0;
        this.pickupTone = '';
        this.pickupChipEl.classList.add('sg-hidden');
      }
    }

    if (this.ribbonTimerSec > 0) {
      this.ribbonTimerSec -= dt;
      if (this.ribbonTimerSec <= 0.18 && this.ribbonEl.classList.contains('sg-ribbon-visible')) {
        this.ribbonEl.classList.remove('sg-ribbon-visible');
      }
      if (this.ribbonTimerSec <= 0) {
        this.ribbonTimerSec = 0;
        this.ribbonEl.classList.add('sg-hidden');
      }
    }

    if (this.stageAnnounceTimerSec > 0) {
      this.stageAnnounceTimerSec = Math.max(0, this.stageAnnounceTimerSec - dt);
      if (this.stageAnnounceTimerSec === 0) {
        this.stagePillEl.classList.remove('sg-stage-announce');
      }
    }

    if (this.stumbleFlashTimerSec > 0) {
      this.stumbleFlashTimerSec = Math.max(0, this.stumbleFlashTimerSec - dt);
      if (this.stumbleFlashTimerSec === 0) {
        this.stumbleFlashEl.classList.remove('sg-stumble-active');
      }
    }
  }

  private triggerBump(el: HTMLElement, useA: boolean): boolean {
    const next = !useA;
    el.classList.remove('sg-bump-a', 'sg-bump-b');
    el.classList.add(next ? 'sg-bump-a' : 'sg-bump-b');
    return next;
  }

  private updateTelemetryPanel(data: GameUIUpdateData): void {
    const { profiler, renderStats, leakStatus, simState } = data;
    const fpsStr = profiler.fps.toFixed(1);
    const frameStr = `${profiler.frameMs.toFixed(2)} / ${profiler.avgFrameMs.toFixed(2)} ms`;
    const timingsStr = `${profiler.simMs.toFixed(2)} / ${profiler.renderMs.toFixed(2)} / ${profiler.streamMs.toFixed(2)}`;
    const drawsStr = `${renderStats.drawCalls} / ${formatTrianglesCount(renderStats.triangles)}`;
    const chunksStr = `${renderStats.activeChunks} / ${renderStats.queuedChunks}`;
    const rebaseStr = `${simState.rebase.rebaseCount}`;
    const objsStr = `${renderStats.activeObjects} (${renderStats.cachedObjects} cached)`;
    const resStr = `${renderStats.activeResources} (${renderStats.cachedResources} cached)`;
    const geoTexStr = `${renderStats.geometries} / ${renderStats.textures}`;
    const leakStr = formatLeakCheckSummary(leakStatus);

    const key = `${fpsStr}|${frameStr}|${timingsStr}|${drawsStr}|${chunksStr}|${rebaseStr}|${objsStr}|${resStr}|${geoTexStr}|${leakStr}`;
    if (key === this.lastTelemetryTextKey) return;
    this.lastTelemetryTextKey = key;

    this.teleFpsEl.textContent = fpsStr;
    this.teleFrameEl.textContent = frameStr;
    this.teleTimingsEl.textContent = timingsStr;
    this.teleDrawsEl.textContent = drawsStr;
    this.teleChunksEl.textContent = chunksStr;
    this.teleRebasesEl.textContent = rebaseStr;
    this.teleObjsEl.textContent = objsStr;
    this.teleResEl.textContent = resStr;
    this.teleGeoTexEl.textContent = geoTexStr;
    this.teleLeakEl.textContent = leakStr;
    this.teleLeakEl.classList.toggle('sg-leak-ok', leakStatus.hasRun && leakStatus.totalLeaks === 0);
    this.teleLeakEl.classList.toggle('sg-leak-bad', leakStatus.hasRun && leakStatus.totalLeaks > 0);
  }

  private updateOverlay(data: GameUIUpdateData): void {
    const { overlayMode, simState } = data;
    if (simState.skierId !== this.lastSelectedSkierId) {
      this.lastSelectedSkierId = simState.skierId;
      for (const [id, btn] of this.skierButtons) {
        btn.dataset.selected = String(id === simState.skierId);
      }
    }

    if (overlayMode !== this.lastOverlayMode) {
      this.lastOverlayMode = overlayMode;
      const showOverlay = overlayMode !== 'playing';
      this.overlayEl.classList.toggle('sg-hidden', !showOverlay);
      this.pauseBtn.dataset.paused = String(overlayMode === 'paused');
      this.setAttr(this.pauseBtn, 'aria-label', overlayMode === 'paused' ? 'Resume' : 'Pause');

      if (overlayMode === 'start') {
        this.overlayKickerEl.textContent = 'Alpine Gift Post';
        this.overlayTitleEl.textContent = 'Before Sunset';
        this.overlaySubEl.textContent =
          'Gather parcels down the mountain and toss them to villages before sundown to buy extra daylight!';
        this.summaryStripEl.classList.add('sg-hidden');
        this.primaryActionBtn.textContent = 'Hit the Slopes';
        this.restartActionBtn.classList.add('sg-hidden');
      } else if (overlayMode === 'paused') {
        this.overlayKickerEl.textContent = 'Resting by the Fire';
        this.overlayTitleEl.textContent = 'Run Paused';
        this.overlaySubEl.textContent =
          'Switch couriers, toggle mountain weather, or drop right back into your descent.';
        this.summaryStripEl.classList.remove('sg-hidden');
        this.primaryActionBtn.textContent = 'Resume Run';
        this.restartActionBtn.classList.remove('sg-hidden');
      } else if (overlayMode === 'gameover') {
        this.overlayKickerEl.textContent = 'Sundown';
        this.overlayTitleEl.textContent = "Time's Up!";
        this.overlaySubEl.textContent =
          'The alpine sun slipped behind the peaks — splendid delivery run!';
        this.summaryStripEl.classList.remove('sg-hidden');
        this.primaryActionBtn.textContent = 'Ski Again';
        this.restartActionBtn.classList.add('sg-hidden');
      }
    }

    if (overlayMode === 'paused' || overlayMode === 'gameover') {
      const summaryKey = `${simState.score}|${Math.floor(simState.distanceM)}|${simState.deliveredTotal}|${simState.highCombo}`;
      if (summaryKey !== this.lastSummaryKey) {
        this.lastSummaryKey = summaryKey;
        this.summaryScoreEl.textContent = formatScore(simState.score);
        this.summaryDistEl.textContent = formatDistanceM(simState.distanceM);
        this.summaryDeliveredEl.textContent = `${simState.deliveredTotal}`;
        this.summaryComboEl.textContent = `${simState.highCombo}`;
      }
    }
  }

  private setAttr(el: HTMLElement, name: string, value: string): void {
    if (typeof el.setAttribute === 'function') {
      el.setAttribute(name, value);
    }
  }

  private makeToggleButton(
    doc: Document,
    label: string,
    className: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.textContent = label;
    btn.dataset.active = 'false';
    this.setAttr(btn, 'aria-pressed', 'false');
    btn.addEventListener('click', onClick);
    return btn;
  }

  private addTelemetryRow(doc: Document, parent: HTMLElement, label: string): HTMLSpanElement {
    const row = doc.createElement('div');
    row.className = 'sg-tele-row';
    const key = doc.createElement('span');
    key.className = 'sg-tele-key';
    key.textContent = label;
    const val = doc.createElement('span');
    val.className = 'sg-tele-val';
    val.textContent = '—';
    row.append(key, val);
    parent.appendChild(row);
    return val;
  }

  private addSummaryBox(doc: Document, parent: HTMLElement, label: string): HTMLDivElement {
    const box = doc.createElement('div');
    box.className = 'sg-summary-stat';
    const lbl = doc.createElement('div');
    lbl.className = 'sg-summary-stat-label';
    lbl.textContent = label;
    const val = doc.createElement('div');
    val.className = 'sg-summary-stat-val';
    val.textContent = '0';
    box.append(lbl, val);
    parent.appendChild(box);
    return val;
  }
}
