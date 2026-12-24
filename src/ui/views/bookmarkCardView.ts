import { nonNegativeFiniteOr } from '../../core/math';
import type { ReadonlySimState } from '../../sim/contracts';
import {
  addLabeledValue,
  appendCorners,
  clearInputIgnore,
  clearTimer,
  createBtn,
  createEl,
  createHtmlEl,
  quantizeDistanceKey,
  setAttr,
  setInputIgnore,
} from '../domUtils';
import { formatDistanceM, formatPauseBookmarkSummary, formatScore } from '../hudFormatting';
import { getChapterStampCropPosition, STAMP_BAND_URLS } from '../storybookArt';
import { svgUse } from '../svgSpriteSheet';
import type { OverlayMode } from '../types';

const PAUSE_EXIT_ANIM_MS = 240;

export interface BookmarkCardCallbacks {
  readonly onResume: () => void;
  readonly onRestart: () => void;
  readonly onRetryLevel?: () => void;
  readonly onReturnToMenu?: () => void;
  readonly onOpenHelpFromPause: () => void;
  readonly onUiSound?: (kind: 'click' | 'locked') => void;
  readonly onCloseSubpages: () => void;
}

export class BookmarkCardView {
  readonly pauseScrimEl: HTMLDivElement;
  readonly bookmarkWrapEl: HTMLDivElement;
  readonly gameoverWrapEl: HTMLDivElement;

  private readonly prefersReducedMotion: boolean;
  private readonly callbacks: BookmarkCardCallbacks;
  private readonly bookmarkStampImgEl: HTMLImageElement;
  private readonly bookmarkStampEndlessEl: HTMLDivElement;
  private readonly bookmarkChapterEl: HTMLDivElement;
  private readonly bookmarkChapterNameEl: HTMLDivElement;
  private readonly bookmarkStat1El: HTMLDivElement;
  private readonly bookmarkStat2El: HTMLDivElement;
  private readonly bookmarkResumeBtn: HTMLButtonElement;
  private readonly bookmarkRestartBtn: HTMLButtonElement;
  private readonly bookmarkRestartLabelEl: HTMLSpanElement;
  private readonly bookmarkHelpBtn: HTMLButtonElement;
  private readonly bookmarkMenuBtn: HTMLButtonElement;
  private readonly summaryScoreEl: HTMLDivElement;
  private readonly summaryDistEl: HTMLDivElement;
  private readonly summaryDeliveredEl: HTMLDivElement;
  private readonly summaryGoldenEl: HTMLDivElement;
  private readonly gameoverRestartBtn: HTMLButtonElement;
  private readonly gameoverMenuBtn: HTMLButtonElement;

  private pauseExitTimerId: ReturnType<typeof setTimeout> | null = null;
  private lastBmCampaign: boolean | null = null;
  private lastBmLevel = -1;
  private lastBmBand = '';
  private lastBmName = '';
  private lastBmScore = -1;
  private lastBmDelivered = -1;
  private lastBmDistKey = -1;
  private lastBookmarkCampaign: boolean | null = null;
  private lastSumScore = -1;
  private lastSumDistKey = -1;
  private lastSumDelivered = -1;
  private lastSumGolden = -1;
  private disposed = false;

  private readonly onBookmarkResumeClick = (): void => {
    this.bookmarkResumeBtn.blur?.();
    this.callbacks.onCloseSubpages();
    this.callbacks.onResume();
  };

  private readonly onBookmarkRestartClick = (): void => {
    this.bookmarkRestartBtn.blur?.();
    this.callbacks.onCloseSubpages();
    if (this.lastBookmarkCampaign && typeof this.callbacks.onRetryLevel === 'function') {
      this.callbacks.onRetryLevel();
    } else {
      this.callbacks.onRestart();
    }
  };

  private readonly onBookmarkHelpClick = (): void => {
    this.bookmarkHelpBtn.blur?.();
    this.callbacks.onUiSound?.('click');
    this.callbacks.onOpenHelpFromPause();
  };

  private readonly onGameoverRestartClick = (): void => {
    this.gameoverRestartBtn.blur?.();
    this.callbacks.onCloseSubpages();
    this.callbacks.onRestart();
  };

  private readonly onMenuActionClick = (): void => {
    this.bookmarkMenuBtn.blur?.();
    this.gameoverMenuBtn.blur?.();
    this.callbacks.onCloseSubpages();
    this.callbacks.onReturnToMenu?.();
  };

  constructor(doc: Document, prefersReducedMotion: boolean, callbacks: BookmarkCardCallbacks) {
    this.prefersReducedMotion = prefersReducedMotion;
    this.callbacks = callbacks;

    this.pauseScrimEl = createEl(doc, 'div', 'sg-pause-scrim sg-hidden');
    setAttr(this.pauseScrimEl, 'aria-hidden', 'true');

    const createShell = (
      wrapClass: string,
      bodyClass: string,
      ariaLabel: string,
      ribbonTitle: string,
    ) => {
      const wrap = createEl(doc, 'div', wrapClass);
      const cord = createHtmlEl(doc, 'div', 'sg-bookmark-cord', svgUse('sg-sym-bookmark-cord'), true);
      const body = createEl(doc, 'div', bodyClass);
      setAttr(body, 'role', 'dialog');
      setAttr(body, 'aria-label', ariaLabel);
      appendCorners(doc, body, 'sg-bookmark-corner', svgUse('sg-sym-bookmark-corner'));
      const ribbon = createHtmlEl(doc, 'div', 'sg-bookmark-ribbon', svgUse('sg-sym-ribbon'));
      ribbon.appendChild(createEl(doc, 'h2', 'sg-bookmark-title', ribbonTitle));
      const tassel = createHtmlEl(doc, 'div', 'sg-bookmark-tassel', svgUse('sg-sym-bookmark-tassel'), true);
      wrap.append(cord, body, tassel);
      return { wrap, body, ribbon };
    };

    const createMenuBtn = (cls: string): HTMLButtonElement => {
      const btn = createBtn(doc, `sg-bookmark-btn ${cls}`, undefined, this.onMenuActionClick);
      btn.dataset.action = 'menu';
      const icon = createHtmlEl(doc, 'span', 'sg-bookmark-btn-icon', svgUse('sg-sym-open-book'), true);
      btn.append(icon, createEl(doc, 'span', undefined, 'Return to Main Menu'));
      btn.classList.toggle('sg-hidden', !this.callbacks.onReturnToMenu);
      return btn;
    };

    // Pause Bookmark
    const pauseShell = createShell(
      'sg-bookmark-wrap sg-pause-bookmark-wrap sg-hidden',
      'sg-bookmark',
      'Journey Paused',
      'Journey Paused',
    );
    this.bookmarkWrapEl = pauseShell.wrap;
    setInputIgnore(this.bookmarkWrapEl);

    const bmHeader = createEl(doc, 'div', 'sg-bookmark-header');
    const bmStamp = createEl(doc, 'div', 'sg-bookmark-stamp');
    this.bookmarkStampImgEl = createEl(doc, 'img', 'sg-bookmark-stamp-img');
    this.bookmarkStampImgEl.src = STAMP_BAND_URLS.badger;
    this.bookmarkStampImgEl.alt = '';
    setAttr(this.bookmarkStampImgEl, 'aria-hidden', 'true');
    setAttr(this.bookmarkStampImgEl, 'decoding', 'async');
    this.bookmarkStampEndlessEl = createHtmlEl(
      doc,
      'div',
      'sg-bookmark-stamp-endless sg-hidden',
      svgUse('sg-sym-endless-stamp'),
      true,
    );
    bmStamp.append(this.bookmarkStampImgEl, this.bookmarkStampEndlessEl);

    const bmMeta = createEl(doc, 'div', 'sg-bookmark-meta');
    this.bookmarkChapterEl = createEl(doc, 'div', 'sg-bookmark-chapter', 'Chapter 1');
    this.bookmarkChapterNameEl = createEl(doc, 'div', 'sg-bookmark-chapter-name', 'Morning Meadow');
    this.bookmarkStat1El = createEl(doc, 'div', 'sg-bookmark-stat', 'Score: 0');
    this.bookmarkStat2El = createEl(doc, 'div', 'sg-bookmark-stat', 'Delivered: 0');
    bmMeta.append(this.bookmarkChapterEl, this.bookmarkChapterNameEl, this.bookmarkStat1El, this.bookmarkStat2El);
    bmHeader.append(bmStamp, bmMeta);

    const bmActions = createEl(doc, 'div', 'sg-bookmark-actions');
    this.bookmarkResumeBtn = createBtn(doc, 'sg-bookmark-resume', 'Resume Run', this.onBookmarkResumeClick);
    this.bookmarkResumeBtn.dataset.action = 'resume';

    this.bookmarkRestartBtn = createBtn(
      doc,
      'sg-bookmark-btn sg-bookmark-btn-wood sg-bookmark-restart',
      undefined,
      this.onBookmarkRestartClick,
    );
    this.bookmarkRestartBtn.dataset.action = 'retry-level';
    this.bookmarkRestartLabelEl = createEl(doc, 'span', undefined, 'Restart Chapter');
    this.bookmarkRestartBtn.appendChild(this.bookmarkRestartLabelEl);

    this.bookmarkHelpBtn = createBtn(doc, 'sg-bookmark-btn sg-bookmark-help', undefined, this.onBookmarkHelpClick);
    this.bookmarkHelpBtn.dataset.action = 'help';
    setAttr(this.bookmarkHelpBtn, 'aria-expanded', 'false');
    const bmHelpQ = createEl(doc, 'span', 'sg-bookmark-q-badge', '?');
    setAttr(bmHelpQ, 'aria-hidden', 'true');
    this.bookmarkHelpBtn.append(createEl(doc, 'span', undefined, 'Controls & Help'), bmHelpQ);

    this.bookmarkMenuBtn = createMenuBtn('sg-bookmark-menu');
    bmActions.append(this.bookmarkResumeBtn, this.bookmarkRestartBtn, this.bookmarkHelpBtn, this.bookmarkMenuBtn);
    pauseShell.body.append(bmHeader, pauseShell.ribbon, bmActions);

    // GameOver Bookmark
    const goShell = createShell(
      'sg-bookmark-wrap sg-gameover-wrap sg-hidden',
      'sg-bookmark sg-gameover-bookmark',
      "Time's Up",
      "Time's Up!",
    );
    this.gameoverWrapEl = goShell.wrap;

    const goSub = createEl(
      doc,
      'p',
      'sg-gameover-sub',
      'The alpine sun slipped behind the peaks — splendid delivery run!',
    );

    const summaryStripEl = createEl(doc, 'div', 'sg-summary-strip');
    const addBox = (label: string): HTMLDivElement =>
      addLabeledValue(doc, summaryStripEl, 'sg-summary-stat', 'div', 'sg-summary-stat-label', 'sg-summary-stat-val', label, '0');
    this.summaryScoreEl = addBox('Score');
    this.summaryDistEl = addBox('Distance');
    this.summaryDeliveredEl = addBox('Delivered');
    this.summaryGoldenEl = addBox('Golden Gifts');

    const goActions = createEl(doc, 'div', 'sg-bookmark-actions');
    this.gameoverRestartBtn = createBtn(
      doc,
      'sg-bookmark-resume sg-gameover-restart',
      'Ski Again',
      this.onGameoverRestartClick,
    );
    this.gameoverRestartBtn.dataset.action = 'restart';

    this.gameoverMenuBtn = createMenuBtn('sg-gameover-menu');
    goActions.append(this.gameoverRestartBtn, this.gameoverMenuBtn);
    goShell.body.append(goShell.ribbon, goSub, summaryStripEl, goActions);
  }

  setHelpExpanded(expanded: boolean): void {
    setAttr(this.bookmarkHelpBtn, 'aria-expanded', String(expanded));
  }

  setGameoverVisible(visible: boolean): void {
    this.gameoverWrapEl.classList.toggle('sg-hidden', !visible);
    if (visible) {
      this.gameoverMenuBtn.classList.toggle('sg-hidden', !this.callbacks.onReturnToMenu);
    }
  }

  showPauseBookmark(): void {
    this.pauseExitTimerId = clearTimer(this.pauseExitTimerId);
    this.bookmarkMenuBtn.classList.toggle('sg-hidden', !this.callbacks.onReturnToMenu);
    this.pauseScrimEl.classList.remove('sg-hidden');
    this.pauseScrimEl.classList.add('sg-pause-scrim-visible');
    setInputIgnore(this.bookmarkWrapEl);
    this.bookmarkWrapEl.classList.remove('sg-hidden', 'sg-bookmark-exiting');
    this.bookmarkWrapEl.classList.add('sg-bookmark-entering');
  }

  hidePauseBookmarkImmediate(): void {
    this.pauseExitTimerId = clearTimer(this.pauseExitTimerId);
    this.pauseScrimEl.classList.remove('sg-pause-scrim-visible');
    this.pauseScrimEl.classList.add('sg-hidden');
    this.bookmarkWrapEl.classList.remove('sg-bookmark-entering', 'sg-bookmark-exiting');
    this.bookmarkWrapEl.classList.add('sg-hidden');
  }

  exitPauseBookmarkToPlaying(getOverlayMode: () => OverlayMode | ''): void {
    this.pauseExitTimerId = clearTimer(this.pauseExitTimerId);
    clearInputIgnore(this.bookmarkWrapEl);
    if (this.prefersReducedMotion || typeof setTimeout !== 'function') {
      this.hidePauseBookmarkImmediate();
      return;
    }
    this.pauseScrimEl.classList.remove('sg-pause-scrim-visible');
    this.bookmarkWrapEl.classList.remove('sg-bookmark-entering');
    this.bookmarkWrapEl.classList.add('sg-bookmark-exiting');
    this.pauseExitTimerId = setTimeout(() => {
      this.pauseExitTimerId = null;
      if (!this.disposed && getOverlayMode() === 'playing') {
        this.hidePauseBookmarkImmediate();
      }
    }, PAUSE_EXIT_ANIM_MS);
  }

  updatePaused(simState: ReadonlySimState): void {
    const isCampaign = Boolean(simState.campaign.active);
    if (isCampaign !== this.lastBookmarkCampaign) {
      this.lastBookmarkCampaign = isCampaign;
      const canRetry = isCampaign && typeof this.callbacks.onRetryLevel === 'function';
      this.bookmarkRestartBtn.dataset.action = canRetry ? 'retry-level' : 'restart';
      this.bookmarkRestartLabelEl.textContent = canRetry ? 'Restart Chapter' : 'Restart Run';
      this.bookmarkStampImgEl.classList.toggle('sg-hidden', !isCampaign);
      this.bookmarkStampEndlessEl.classList.toggle('sg-hidden', isCampaign);
    }

    const lvlNum = isCampaign ? simState.campaign.levelNumber : 0;
    const band = isCampaign ? simState.campaign.band : '';
    const lvlName = isCampaign ? simState.campaign.levelName : '';
    const scoreInt = Math.round(nonNegativeFiniteOr(simState.score, 0));
    const deliveredInt = Math.round(nonNegativeFiniteOr(simState.deliveredTotal, 0));
    const distKey = quantizeDistanceKey(nonNegativeFiniteOr(simState.distanceM, 0));
    if (
      isCampaign !== this.lastBmCampaign ||
      lvlNum !== this.lastBmLevel ||
      band !== this.lastBmBand ||
      lvlName !== this.lastBmName ||
      scoreInt !== this.lastBmScore ||
      deliveredInt !== this.lastBmDelivered ||
      distKey !== this.lastBmDistKey
    ) {
      this.lastBmCampaign = isCampaign;
      this.lastBmLevel = lvlNum;
      this.lastBmBand = band;
      this.lastBmName = lvlName;
      this.lastBmScore = scoreInt;
      this.lastBmDelivered = deliveredInt;
      this.lastBmDistKey = distKey;
      const bm = formatPauseBookmarkSummary(simState);
      this.bookmarkChapterEl.textContent = bm.chapterHeading;
      this.bookmarkChapterNameEl.textContent = bm.chapterName;
      this.bookmarkStat1El.textContent = `${bm.primaryStatLabel}: ${bm.primaryStatValue}`;
      this.bookmarkStat2El.textContent = `${bm.secondaryStatLabel}: ${bm.secondaryStatValue}`;
      if (bm.isCampaign) {
        this.bookmarkStampImgEl.src = STAMP_BAND_URLS[simState.campaign.band];
        this.bookmarkStampImgEl.style.objectPosition = getChapterStampCropPosition(
          lvlNum,
          simState.campaign.band,
        );
      }
    }
  }

  updateGameover(simState: ReadonlySimState): void {
    const scoreInt = Math.round(nonNegativeFiniteOr(simState.score, 0));
    const safeDistM = nonNegativeFiniteOr(simState.distanceM, 0);
    const distKey = quantizeDistanceKey(safeDistM);
    const deliveredInt = Math.round(nonNegativeFiniteOr(simState.deliveredTotal, 0));
    const goldenInt = Math.round(nonNegativeFiniteOr(simState.goldenPickupsTotal, 0));
    if (
      scoreInt !== this.lastSumScore ||
      distKey !== this.lastSumDistKey ||
      deliveredInt !== this.lastSumDelivered ||
      goldenInt !== this.lastSumGolden
    ) {
      this.lastSumScore = scoreInt;
      this.lastSumDistKey = distKey;
      this.lastSumDelivered = deliveredInt;
      this.lastSumGolden = goldenInt;
      this.summaryScoreEl.textContent = formatScore(scoreInt);
      this.summaryDistEl.textContent = formatDistanceM(safeDistM);
      this.summaryDeliveredEl.textContent = `${deliveredInt}`;
      this.summaryGoldenEl.textContent = `${goldenInt}`;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.pauseExitTimerId = clearTimer(this.pauseExitTimerId);
    this.bookmarkResumeBtn.removeEventListener('click', this.onBookmarkResumeClick);
    this.bookmarkRestartBtn.removeEventListener('click', this.onBookmarkRestartClick);
    this.bookmarkHelpBtn.removeEventListener('click', this.onBookmarkHelpClick);
    this.bookmarkMenuBtn.removeEventListener('click', this.onMenuActionClick);
    this.gameoverRestartBtn.removeEventListener('click', this.onGameoverRestartClick);
    this.gameoverMenuBtn.removeEventListener('click', this.onMenuActionClick);
  }
}
