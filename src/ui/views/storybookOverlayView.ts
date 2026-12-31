import {
  CAMPAIGN_LEVEL_COUNT,
  ENDLESS_MODE_NAME,
  getAllCampaignLevels,
  getCampaignLevelDef,
} from '../../content/campaignLevels';
import { getSelectableSkiers } from '../../content/characters';
import type { TiltControlStatus } from '../../core/input';
import { clampFinite } from '../../core/math';
import { hasPlayedChapterInMask, type ChapterScoreRecords } from '../campaignProgress';
import {
  buildControlsHelpModel,
  type DeviceInputCapabilities,
  type StorybookControlsCardInfo,
} from '../controlsCopy';
import {
  appendCorners,
  clearTimer,
  createBtn,
  createEl,
  createHtmlEl,
  nowMs,
  removeAttr,
  setAttr,
} from '../domUtils';
import {
  formatChapterBestScoreLabel,
  formatChapterStampLabel,
  formatChapterStarsAriaLabel,
  formatPlayChapterLabel,
  formatSkierCardInfo,
} from '../hudFormatting';
import {
  COVER_SCENE_URL,
  getChapterStampCropPosition,
  HELP_HAZARDS_URL,
  HELP_MISSION_URL,
  MENU_VISTA_URL,
  STAMP_BAND_URLS,
} from '../storybookArt';
import { svgRibbonBanner, svgUse } from '../svgSpriteSheet';
import type { BookOpenSource, MenuLoadingAction, OverlayMode } from '../types';

const DEV_UNLOCK_TAP_COUNT = 5;
const DEV_UNLOCK_TAP_MAX_GAP_MS = 800;
const COVER_OPEN_ANIM_MS = 460;
const COVER_CLOSE_ANIM_MS = 460;
const PAGE_TURN_ANIM_MS = 460;
const BOOK_EXIT_ANIM_MS = 440;
const ACTION_SWAP_ANIM_OPTIONS: KeyframeAnimationOptions = {
  duration: 360,
  easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
};

export interface StorybookSelectionData {
  readonly simState?: { readonly skierId: string };
  readonly selectedSkierId?: string;
  readonly hasPausedRun?: boolean;
  readonly hasSavedRun?: boolean;
  readonly actionsSwapped?: boolean;
  readonly selectedChapter?: number;
  readonly chapterRecords?: ChapterScoreRecords;
  readonly chapterRecordsVersion?: number;
  readonly playedChaptersMask?: number;
}

const LOADING_CTA_LABEL = 'Preparing slopes…';

export interface StorybookOverlayCallbacks {
  readonly onOpenBook?: (source?: BookOpenSource) => void;
  readonly onCloseBook?: () => void;
  readonly onSelectChapter?: (levelNumber: number) => void;
  readonly onStart: (chapterNumber?: number) => void;
  readonly onStartEndless?: () => void;
  readonly onResume: () => void;
  readonly onContinueSavedRun?: () => void;
  readonly onSelectSkier: (skierId: string) => void;
  readonly onToggleDevMode?: () => void;
  readonly onToggleSettings: () => void;
  readonly onCloseSettings: () => void;
  readonly onCloseSubpages: () => void;
  readonly onHideGameover: () => void;
  readonly onShowToast: (message: string) => void;
  readonly getOverlayMode: () => OverlayMode | '';
}

export class StorybookOverlayView {
  readonly coverStageEl: HTMLDivElement;
  readonly bookStageEl: HTMLDivElement;
  readonly bookExitVeilEl: HTMLDivElement;
  readonly settingsBtn: HTMLButtonElement;

  private readonly overlayEl: HTMLDivElement;
  private readonly capabilities: DeviceInputCapabilities;
  private readonly prefersReducedMotion: boolean;
  private readonly callbacks: StorybookOverlayCallbacks;

  private readonly coverBookEl: HTMLDivElement;
  private readonly coverOpenBtn: HTMLButtonElement;
  private readonly coverBackTabBtn: HTMLButtonElement;
  private readonly bookBoughTlEl: HTMLSpanElement;
  private readonly menuPageEl: HTMLDivElement;
  private readonly modalBannerEl: HTMLDivElement;
  private readonly overlaySubEl: HTMLParagraphElement;
  private readonly chapterBestRowEl: HTMLDivElement;
  private readonly chapterBestStarEls: HTMLSpanElement[] = [];
  private readonly chapterBestScoreEl: HTMLSpanElement;
  private readonly actionsRowEl: HTMLDivElement;
  private readonly resumeActionBtn: HTMLButtonElement;
  private readonly primaryActionBtn: HTMLButtonElement;
  private readonly primaryActionLabelEl: HTMLSpanElement;
  private readonly endlessStartBtn: HTMLButtonElement;
  private readonly helpBtn: HTMLButtonElement;

  private readonly helpPageEl: HTMLDivElement;
  private readonly helpStatusEl: HTMLDivElement;
  private readonly helpPrimaryGroupEl: HTMLDivElement;
  private readonly helpPrimaryDiagramEl: HTMLDivElement;
  private readonly helpPrimaryHeadingEl: HTMLDivElement;
  private readonly helpPrimaryBodyEl: HTMLDivElement;
  private readonly helpSecondaryGroupEl: HTMLDivElement;
  private readonly helpSecondaryDiagramEl: HTMLDivElement;
  private readonly helpSecondaryHeadingEl: HTMLDivElement;
  private readonly helpSecondaryBodyEl: HTMLDivElement;

  private readonly skierButtons = new Map<string, HTMLButtonElement>();
  private readonly chapterButtons = new Map<number, HTMLButtonElement>();
  private readonly chapterStarRowEls = new Map<number, HTMLSpanElement>();
  private readonly chapterStarEls = new Map<number, readonly HTMLSpanElement[]>();
  private readonly skierClickHandlers: Array<{ btn: HTMLButtonElement; handler: () => void }> = [];
  private readonly chapterClickHandlers: Array<{ btn: HTMLButtonElement; handler: () => void }> = [];
  private readonly menuLazyImgs: HTMLImageElement[] = [];
  private readonly helpLazyImgs: HTMLImageElement[] = [];
  private menuImagesActivated = false;
  private helpImagesActivated = false;

  private coverOpenTimerId: ReturnType<typeof setTimeout> | null = null;
  private coverCloseTimerId: ReturnType<typeof setTimeout> | null = null;
  private pageTurnTimerId: ReturnType<typeof setTimeout> | null = null;
  private bookExitTimerId: ReturnType<typeof setTimeout> | null = null;
  private activeSwapAnims: Animation[] = [];

  private bannerTapCount = 0;
  private lastBannerTapMs = 0;
  private bannerTouchPointerId: number | null = null;
  private bannerTouchStartX = 0;
  private bannerTouchStartY = 0;
  private suppressBannerClickUntilMs = 0;
  private helpOpen = false;
  private coverActivated = false;
  private closeBookActivated = false;
  private selectedChapter = 1;
  private chapterRecords: ChapterScoreRecords | undefined = undefined;
  private chapterRecordsVersion = 0;
  private playedChaptersMask = 0;
  private lastChaptersSel = -1;
  private lastChaptersRecordsRef: ChapterScoreRecords | undefined = undefined;
  private lastChaptersRecordsVer = -1;
  private lastPlayedChaptersMask = -1;
  private lastPrimaryActionLabel = '';
  private lastResumeLabel = 'Resume Run';
  private loadingAction: MenuLoadingAction = null;
  private lastSelectedChapterCaption = '';
  private lastSelectedSkierId = '';
  private lastPausedRun = false;
  private lastSavedRun = false;
  private actionsSwapped = false;
  private lastHelpKey = '';

  private disposed = false;

  private readonly onCoverActivate = (ev?: { stopPropagation?: () => void }): void => {
    ev?.stopPropagation?.();
    this.coverOpenBtn.blur?.();
    this.triggerOpenBook('pointer');
  };

  private readonly onCoverBackClick = (): void => {
    this.coverBackTabBtn.blur?.();
    if (this.helpOpen) {
      this.setHelpOpen(false);
    } else {
      this.triggerCloseBook();
    }
  };

  private readonly onHelpBtnClick = (): void => {
    this.helpBtn.blur?.();
    this.setHelpOpen(true);
  };

  private readonly onSettingsBtnClick = (): void => {
    this.settingsBtn.blur?.();
    this.callbacks.onToggleSettings();
  };

  private readonly onResumeActionClick = (): void => {
    this.resumeActionBtn.blur?.();
    if (this.loadingAction !== null) return;
    this.callbacks.onCloseSubpages();
    if (!this.lastPausedRun && this.lastSavedRun && this.callbacks.onContinueSavedRun) {
      this.callbacks.onContinueSavedRun();
      return;
    }
    this.callbacks.onResume();
  };

  private readonly onPrimaryActionClick = (): void => {
    this.primaryActionBtn.blur?.();
    if (this.loadingAction !== null) return;
    this.callbacks.onCloseSubpages();
    this.callbacks.onStart(this.selectedChapter);
  };

  private readonly onEndlessStartClick = (): void => {
    this.endlessStartBtn.blur?.();
    if (this.loadingAction !== null) return;
    this.callbacks.onCloseSubpages();
    this.callbacks.onStartEndless?.();
  };

  private recordBannerTap(): void {
    const now = nowMs();
    this.bannerTapCount =
      this.bannerTapCount > 0 && now - this.lastBannerTapMs <= DEV_UNLOCK_TAP_MAX_GAP_MS
        ? this.bannerTapCount + 1
        : 1;
    this.lastBannerTapMs = now;
    if (this.bannerTapCount >= DEV_UNLOCK_TAP_COUNT) {
      this.bannerTapCount = 0;
      this.lastBannerTapMs = 0;
      this.callbacks.onToggleDevMode?.();
    }
  }

  private readonly onBannerPointerDown = (ev?: {
    pointerId?: number;
    pointerType?: string;
    clientX?: number;
    clientY?: number;
  }): void => {
    if (this.disposed || !ev || ev.pointerType !== 'touch') return;
    const pid = ev.pointerId ?? 0;
    if (this.bannerTouchPointerId !== null && this.bannerTouchPointerId !== pid) {
      this.bannerTouchPointerId = null;
      return;
    }
    this.bannerTouchPointerId = pid;
    this.bannerTouchStartX = typeof ev.clientX === 'number' ? ev.clientX : 0;
    this.bannerTouchStartY = typeof ev.clientY === 'number' ? ev.clientY : 0;
  };

  private readonly onBannerPointerUp = (ev?: {
    pointerId?: number;
    pointerType?: string;
    clientX?: number;
    clientY?: number;
  }): void => {
    if (!ev || ev.pointerType !== 'touch') return;
    const pid = ev.pointerId ?? 0;
    if (this.bannerTouchPointerId === null || pid !== this.bannerTouchPointerId) return;
    const dx = (typeof ev.clientX === 'number' ? ev.clientX : this.bannerTouchStartX) - this.bannerTouchStartX;
    const dy = (typeof ev.clientY === 'number' ? ev.clientY : this.bannerTouchStartY) - this.bannerTouchStartY;
    this.bannerTouchPointerId = null;
    if (this.disposed || typeof this.callbacks.onToggleDevMode !== 'function') return;
    if (Math.hypot(dx, dy) >= 24) return;
    this.suppressBannerClickUntilMs = nowMs() + 450;
    this.recordBannerTap();
  };

  private readonly onBannerPointerCancel = (): void => {
    this.bannerTouchPointerId = null;
  };

  private readonly onBannerClick = (): void => {
    if (this.disposed || typeof this.callbacks.onToggleDevMode !== 'function') return;
    if (nowMs() < this.suppressBannerClickUntilMs) {
      this.suppressBannerClickUntilMs = 0;
      return;
    }
    this.recordBannerTap();
  };

  constructor(
    doc: Document,
    overlayEl: HTMLDivElement,
    capabilities: DeviceInputCapabilities,
    prefersReducedMotion: boolean,
    callbacks: StorybookOverlayCallbacks,
  ) {
    this.overlayEl = overlayEl;
    this.capabilities = capabilities;
    this.prefersReducedMotion = prefersReducedMotion;
    this.callbacks = callbacks;

    // 1. Launch Cover Stage
    this.coverStageEl = createEl(doc, 'div', 'sg-cover-stage');
    this.coverBookEl = createEl(doc, 'div', 'sg-cover-book');
    setAttr(this.coverBookEl, 'role', 'region');
    setAttr(this.coverBookEl, 'aria-label', 'Before Sunset Storybook Cover');
    this.coverBookEl.addEventListener('click', this.onCoverActivate);
    appendCorners(doc, this.coverBookEl, 'sg-cover-corner', svgUse('sg-sym-cover-corner'));
    this.coverBookEl.appendChild(
      createHtmlEl(doc, 'span', 'sg-cover-clasp-keyhole', svgUse('sg-sym-cover-keyhole'), true),
    );

    const coverHeader = createEl(doc, 'div', 'sg-cover-header');
    const coverSubtitle = 'Tales of the Snowy Slopes';
    const coverRibbonWrap = createHtmlEl(
      doc,
      'div',
      'sg-cover-ribbon-wrap',
      svgRibbonBanner('cover', coverSubtitle, 'sg-ribbon-text-cover'),
    );
    coverRibbonWrap.appendChild(createEl(doc, 'span', 'sg-cover-subtitle', coverSubtitle));
    coverHeader.append(
      createEl(doc, 'div', 'sg-cover-eyebrow', 'An Alpine Storybook'),
      createEl(doc, 'h1', 'sg-cover-title', 'Before Sunset'),
      coverRibbonWrap,
    );

    const coverArtFrame = createEl(doc, 'div', 'sg-cover-art-frame');
    const coverArtImg = createEl(doc, 'img', 'sg-cover-art-img');
    coverArtImg.src = COVER_SCENE_URL;
    coverArtImg.alt = 'Before Sunset couriers skiing above a snowy alpine village';
    setAttr(coverArtImg, 'decoding', 'async');
    setAttr(coverArtImg, 'fetchpriority', 'high');
    coverArtFrame.appendChild(coverArtImg);

    const coverStrapSeam = createEl(doc, 'div', 'sg-cover-strap-seam');
    setAttr(coverStrapSeam, 'aria-hidden', 'true');
    const strapSvg = svgUse('sg-sym-cover-strap');
    coverStrapSeam.append(
      createHtmlEl(doc, 'span', 'sg-cover-strap sg-cover-strap-left', strapSvg),
      createHtmlEl(doc, 'span', 'sg-cover-strap sg-cover-strap-right', strapSvg),
    );

    const coverFooter = createEl(doc, 'div', 'sg-cover-footer');
    this.coverOpenBtn = createBtn(doc, 'sg-cover-open-btn', 'Open Book to Play', this.onCoverActivate);
    coverFooter.append(createEl(doc, 'div', 'sg-cover-tagline', 'A Storybook Alpine Adventure'), this.coverOpenBtn);
    this.coverBookEl.append(coverHeader, coverArtFrame, coverStrapSeam, coverFooter);
    this.coverStageEl.appendChild(this.coverBookEl);

    // 2. Opaque Open Book Stage (Main Menu & Help Pages)
    this.bookStageEl = createEl(doc, 'div', 'sg-book-stage sg-hidden');
    const bookFrame = createEl(doc, 'div', 'sg-book-frame');
    const bookSpread = createEl(doc, 'div', 'sg-book-spread');

    const bookGutter = createEl(doc, 'div', 'sg-book-gutter');
    setAttr(bookGutter, 'aria-hidden', 'true');
    bookSpread.appendChild(bookGutter);
    this.bookBoughTlEl = appendCorners(doc, bookSpread, 'sg-book-bough', svgUse('sg-sym-book-bough'));

    const pageCurl = createEl(doc, 'div', 'sg-book-page-curl');
    setAttr(pageCurl, 'aria-hidden', 'true');
    bookSpread.appendChild(pageCurl);

    // Main Menu Page
    this.menuPageEl = createEl(doc, 'div', 'sg-menu-page');
    this.modalBannerEl = createEl(doc, 'div', 'sg-modal-banner');
    if (typeof callbacks.onToggleDevMode === 'function') {
      this.modalBannerEl.addEventListener('click', this.onBannerClick);
      this.modalBannerEl.addEventListener('pointerdown', this.onBannerPointerDown as EventListener);
      this.modalBannerEl.addEventListener('pointerup', this.onBannerPointerUp as EventListener);
      this.modalBannerEl.addEventListener('pointercancel', this.onBannerPointerCancel as EventListener);
    }
    const menuTitle = 'Before Sunset';
    const bannerArtWrap = createEl(doc, 'div', 'sg-banner-art-wrap');
    bannerArtWrap.append(
      createHtmlEl(doc, 'div', 'sg-banner-backdrop', svgRibbonBanner('menu', menuTitle, 'sg-ribbon-text-menu')),
      createEl(doc, 'h1', 'sg-modal-title', menuTitle),
    );
    this.modalBannerEl.appendChild(bannerArtWrap);

    const menuColumns = createEl(doc, 'div', 'sg-menu-columns');
    const makeSectionHeader = (label: string): HTMLDivElement => {
      const header = createEl(doc, 'div', 'sg-section-header');
      header.append(
        createEl(doc, 'span', 'sg-section-rule'),
        createEl(doc, 'span', 'sg-section-label', label),
        createEl(doc, 'span', 'sg-section-rule'),
      );
      return header;
    };

    const menuColLeft = createEl(doc, 'div', 'sg-menu-col-left');
    const chapterGrid = createEl(doc, 'div', 'sg-chapter-grid');
    const starSvg = svgUse('sg-sym-star');
    for (const lvl of getAllCampaignLevels()) {
      const info = formatChapterStampLabel(lvl);
      const levelNumber = lvl.levelNumber;
      const handler = (): void => {
        btn.blur?.();
        this.onChapterStampClick(levelNumber);
      };
      const btn = createBtn(doc, 'sg-chapter-stamp', undefined, handler);
      btn.dataset.levelNumber = String(levelNumber);
      btn.dataset.locked = 'false';
      btn.dataset.selected = String(levelNumber === 1);
      btn.dataset.stars = '0';
      setAttr(btn, 'aria-label', `Chapter ${info.numberText}: ${info.name}`);
      setAttr(btn, 'aria-pressed', String(levelNumber === 1));
      setAttr(btn, 'aria-disabled', 'false');

      const thumb = createEl(doc, 'div', 'sg-chapter-thumb');
      const img = createEl(doc, 'img', 'sg-chapter-thumb-img');
      img.src = STAMP_BAND_URLS[lvl.band];
      img.alt = '';
      img.style.objectPosition = getChapterStampCropPosition(levelNumber, lvl.band);
      setAttr(img, 'aria-hidden', 'true');
      setAttr(img, 'decoding', 'async');
      setAttr(img, 'loading', 'lazy');
      setAttr(img, 'fetchpriority', 'low');
      this.menuLazyImgs.push(img);
      const starsRow = createEl(doc, 'span', 'sg-chapter-stars sg-hidden');
      setAttr(starsRow, 'aria-hidden', 'true');
      const starEls: HTMLSpanElement[] = [];
      for (let sIdx = 0; sIdx < 3; sIdx++) {
        const starEl = createHtmlEl(doc, 'span', 'sg-chapter-star', starSvg, true);
        starEl.dataset.filled = 'false';
        starEls.push(starEl);
        starsRow.appendChild(starEl);
      }
      thumb.append(
        img,
        createEl(doc, 'span', 'sg-chapter-num', info.numberText),
        starsRow,
      );
      this.chapterStarRowEls.set(levelNumber, starsRow);
      this.chapterStarEls.set(levelNumber, starEls);
      btn.append(thumb, createEl(doc, 'span', 'sg-chapter-name', info.name));
      this.chapterClickHandlers.push({ btn, handler });
      this.chapterButtons.set(levelNumber, btn);
      chapterGrid.appendChild(btn);
    }

    const skierGrid = createEl(doc, 'div', 'sg-skier-grid');
    for (const skier of getSelectableSkiers()) {
      const info = formatSkierCardInfo(skier);
      const handler = (): void => {
        btn.blur?.();
        this.callbacks.onSelectSkier(info.id);
      };
      const btn = createBtn(doc, 'sg-skier-card', undefined, handler);
      btn.dataset.skierId = info.id;
      btn.dataset.tier = info.skillTier.toLowerCase();

      const top = createEl(doc, 'div', 'sg-skier-top');
      const portrait = createHtmlEl(doc, 'span', 'sg-skier-portrait', info.portraitSvg);
      portrait.dataset.variant = info.variant;
      const heading = createEl(doc, 'div', 'sg-skier-heading');
      const tierEl = createEl(doc, 'span', 'sg-skier-tier', info.skillTier);
      tierEl.style.backgroundColor = info.tierColor;
      heading.append(createEl(doc, 'span', 'sg-skier-name', info.name), tierEl);
      top.append(portrait, heading);

      btn.append(top, createEl(doc, 'span', 'sg-skier-tagline', info.tagline));
      this.skierClickHandlers.push({ btn, handler });
      this.skierButtons.set(info.id, btn);
      skierGrid.appendChild(btn);
    }
    menuColLeft.append(makeSectionHeader('Chapter Select'), chapterGrid, makeSectionHeader('Courier Select'), skierGrid);

    const menuColRight = createEl(doc, 'div', 'sg-menu-col-right');
    const vistaWrap = createEl(doc, 'div', 'sg-menu-vista-wrap');
    const vistaImg = createEl(doc, 'img', 'sg-menu-vista-img');
    vistaImg.src = MENU_VISTA_URL;
    vistaImg.alt = 'Snowy alpine ski valley with chalet cabin and mountain peaks';
    setAttr(vistaImg, 'decoding', 'async');
    setAttr(vistaImg, 'loading', 'lazy');
    setAttr(vistaImg, 'fetchpriority', 'low');
    this.menuLazyImgs.push(vistaImg);
    vistaWrap.appendChild(vistaImg);

    const captionWrap = createEl(doc, 'div', 'sg-chapter-caption-wrap');
    this.overlaySubEl = createEl(doc, 'p', 'sg-modal-sub', 'Chapter 1 · Morning Meadow — Novice Trail');
    this.chapterBestRowEl = createEl(doc, 'div', 'sg-chapter-best-row sg-hidden');
    const bestStarsWrap = createEl(doc, 'span', 'sg-chapter-best-stars');
    setAttr(bestStarsWrap, 'aria-hidden', 'true');
    for (let sIdx = 0; sIdx < 3; sIdx++) {
      const starEl = createHtmlEl(doc, 'span', 'sg-chapter-best-star', starSvg, true);
      starEl.dataset.filled = 'false';
      this.chapterBestStarEls.push(starEl);
      bestStarsWrap.appendChild(starEl);
    }
    this.chapterBestScoreEl = createEl(doc, 'span', 'sg-chapter-best-score', 'Best 0');
    this.chapterBestRowEl.append(bestStarsWrap, this.chapterBestScoreEl);
    captionWrap.append(this.overlaySubEl, this.chapterBestRowEl);

    const actionsRow = createEl(doc, 'div', 'sg-modal-actions');
    actionsRow.dataset.pausedRun = 'false';
    actionsRow.dataset.savedRun = 'false';
    actionsRow.dataset.hasResume = 'false';
    actionsRow.dataset.actionsSwapped = 'false';
    this.actionsRowEl = actionsRow;

    this.resumeActionBtn = createBtn(
      doc,
      'sg-cta-btn sg-cta-resume sg-hidden',
      'Resume Run',
      this.onResumeActionClick,
    );
    this.resumeActionBtn.dataset.action = 'resume';

    this.primaryActionBtn = createBtn(doc, 'sg-cta-btn sg-cta-primary', undefined, this.onPrimaryActionClick);
    const ctaFlourishSvg = svgUse('sg-sym-cta-flourish');
    const initialPrimaryLabel = formatPlayChapterLabel(this.selectedChapter, false);
    this.primaryActionLabelEl = createEl(doc, 'span', 'sg-cta-label', initialPrimaryLabel);
    this.lastPrimaryActionLabel = initialPrimaryLabel;
    this.primaryActionBtn.append(
      createHtmlEl(doc, 'span', 'sg-cta-flourish sg-cta-flourish-left', ctaFlourishSvg, true),
      this.primaryActionLabelEl,
      createHtmlEl(doc, 'span', 'sg-cta-flourish sg-cta-flourish-right', ctaFlourishSvg, true),
    );
    this.primaryActionBtn.dataset.action = 'start';

    this.endlessStartBtn = createBtn(
      doc,
      'sg-cta-btn sg-cta-secondary sg-cta-endless',
      ENDLESS_MODE_NAME,
      this.onEndlessStartClick,
    );
    this.endlessStartBtn.dataset.action = 'start-endless';
    this.endlessStartBtn.classList.toggle('sg-hidden', !this.callbacks.onStartEndless);
    actionsRow.append(this.resumeActionBtn, this.primaryActionBtn, this.endlessStartBtn);

    const utilityRow = createEl(doc, 'div', 'sg-menu-utilities');
    this.helpBtn = createBtn(doc, 'sg-utility-medallion sg-help-btn sg-btn-help', '?', this.onHelpBtnClick);
    this.helpBtn.dataset.alert = 'false';
    setAttr(this.helpBtn, 'aria-label', 'Controls & Help');
    setAttr(this.helpBtn, 'aria-expanded', 'false');

    this.settingsBtn = createBtn(doc, 'sg-utility-medallion sg-btn-settings', undefined, this.onSettingsBtnClick);
    this.settingsBtn.innerHTML = svgUse('sg-sym-gear');
    this.settingsBtn.dataset.alert = 'false';
    setAttr(this.settingsBtn, 'aria-label', 'Settings');
    setAttr(this.settingsBtn, 'aria-haspopup', 'dialog');
    setAttr(this.settingsBtn, 'aria-expanded', 'false');
    utilityRow.append(this.helpBtn, this.settingsBtn);

    menuColRight.append(vistaWrap, captionWrap, actionsRow, utilityRow);
    menuColumns.append(menuColLeft, menuColRight);
    this.menuPageEl.append(this.modalBannerEl, menuColumns);

    // Controls & Help Page
    this.helpPageEl = createEl(doc, 'div', 'sg-help-page sg-hidden');
    setAttr(this.helpPageEl, 'role', 'dialog');
    setAttr(this.helpPageEl, 'aria-label', 'Controls & Rules');

    const helpBanner = createEl(doc, 'div', 'sg-help-banner-wrap');
    helpBanner.append(
      createEl(doc, 'h2', 'sg-help-page-title', 'How to Deliver Gifts'),
      createEl(doc, 'div', 'sg-help-page-sub', 'Controls & Rules'),
    );

    this.helpStatusEl = createEl(doc, 'div', 'sg-help-status sg-hidden');
    this.helpStatusEl.dataset.tone = '';
    setAttr(this.helpStatusEl, 'aria-live', 'polite');

    const helpPanels = createEl(doc, 'div', 'sg-help-panels');
    const controlsPanel = createEl(doc, 'div', 'sg-help-panel sg-help-panel-controls');
    const controlsContent = createEl(doc, 'div', 'sg-help-panel-content');

    const makeHelpGroup = (hidden: boolean) => {
      const group = createEl(doc, 'div', hidden ? 'sg-help-group sg-hidden' : 'sg-help-group');
      const diagram = createEl(doc, 'div', 'sg-help-diagram');
      const text = createEl(doc, 'div', 'sg-help-group-text');
      const heading = createEl(doc, 'div', 'sg-help-heading');
      const body = createEl(doc, 'div', 'sg-help-lines');
      text.append(heading, body);
      group.append(diagram, text);
      return { group, diagram, heading, body };
    };
    const pHelp = makeHelpGroup(false);
    this.helpPrimaryGroupEl = pHelp.group;
    this.helpPrimaryDiagramEl = pHelp.diagram;
    this.helpPrimaryHeadingEl = pHelp.heading;
    this.helpPrimaryBodyEl = pHelp.body;

    const sHelp = makeHelpGroup(true);
    this.helpSecondaryGroupEl = sHelp.group;
    this.helpSecondaryDiagramEl = sHelp.diagram;
    this.helpSecondaryHeadingEl = sHelp.heading;
    this.helpSecondaryBodyEl = sHelp.body;
    controlsContent.append(this.helpPrimaryGroupEl, this.helpSecondaryGroupEl);
    controlsPanel.append(createEl(doc, 'div', 'sg-help-panel-ribbon', 'The Controls'), controlsContent);

    const makeArtPanel = (ribbonText: string, imgUrl: string, alt: string, copyHtml: string) => {
      const panel = createEl(doc, 'div', 'sg-help-panel');
      const content = createEl(doc, 'div', 'sg-help-panel-content');
      const artWrap = createEl(doc, 'div', 'sg-help-art-wrap');
      const img = createEl(doc, 'img', 'sg-help-art-img');
      img.src = imgUrl;
      img.alt = alt;
      setAttr(img, 'decoding', 'async');
      setAttr(img, 'loading', 'lazy');
      setAttr(img, 'fetchpriority', 'low');
      this.helpLazyImgs.push(img);
      artWrap.appendChild(img);
      content.append(artWrap, createHtmlEl(doc, 'div', 'sg-help-panel-copy', copyHtml));
      panel.append(createEl(doc, 'div', 'sg-help-panel-ribbon', ribbonText), content);
      return panel;
    };

    helpPanels.append(
      controlsPanel,
      makeArtPanel(
        'Your Mission',
        HELP_MISSION_URL,
        'Courier delivering gifts past a slalom gate to village children',
        '<p><strong>Deliver Gifts:</strong> Carve through glowing delivery zones to toss parcels to waiting children and restore daylight.</p>' +
          '<p><strong>Slalom Gates:</strong> Ski through blue gates for 2× Golden Glow, or crimson gates on harder trails for 3×! Passing a gate replaces your active boost.</p>',
      ),
      makeArtPanel(
        'Beware the Slopes!',
        HELP_HAZARDS_URL,
        'Alpine boulders, pine trees, icy patch, patrolling bear, and blizzard',
        '<p><strong>Avoid Hazards:</strong> Watch for boulders, pine trees, cabins, icy patches, and patrolling bears.</p>' +
          '<p><strong>Storms:</strong> Blizzards narrow visibility — stay sharp before night falls!</p>',
      ),
    );

    const challengeRibbon = createEl(
      doc,
      'div',
      'sg-help-challenge-ribbon',
      `Challenge: Deliver gifts across all ${CAMPAIGN_LEVEL_COUNT} chapters before sundown!`,
    );
    this.helpPageEl.append(helpBanner, this.helpStatusEl, helpPanels, challengeRibbon);

    this.coverBackTabBtn = createBtn(doc, 'sg-cover-back-tab sg-btn-cover sg-hidden', undefined, this.onCoverBackClick);
    setAttr(this.coverBackTabBtn, 'aria-label', 'Return to Cover');
    setAttr(this.coverBackTabBtn, 'title', 'Return to Cover [Esc]');
    this.coverBackTabBtn.appendChild(
      createHtmlEl(doc, 'span', 'sg-cover-back-icon', svgUse('sg-sym-cover-back'), true),
    );

    bookSpread.append(this.menuPageEl, this.helpPageEl, this.coverBackTabBtn);
    bookFrame.appendChild(bookSpread);
    this.bookStageEl.appendChild(bookFrame);

    this.bookExitVeilEl = createEl(doc, 'div', 'sg-book-exit-veil sg-hidden');
    setAttr(this.bookExitVeilEl, 'aria-hidden', 'true');

    this.syncChapterStamps();
  }

  get isHelpOpen(): boolean {
    return this.helpOpen;
  }

  resetBannerTaps(): void {
    this.bannerTapCount = 0;
    this.lastBannerTapMs = 0;
    this.bannerTouchPointerId = null;
    this.suppressBannerClickUntilMs = 0;
  }

  resetActionSwap(): void {
    this.setActionsSwapped(false, false);
  }

  triggerOpenBook(source: BookOpenSource = 'pointer'): void {
    if (this.callbacks.getOverlayMode() !== 'cover' || this.coverActivated) return;
    if (typeof this.callbacks.onOpenBook !== 'function') return;
    this.coverActivated = true;
    this.clearCoverCloseTimer();
    this.callbacks.onOpenBook(source);
  }

  triggerCloseBook(): void {
    if (this.callbacks.getOverlayMode() !== 'start' || this.closeBookActivated) return;
    if (typeof this.callbacks.onCloseBook !== 'function') return;
    this.closeBookActivated = true;
    this.callbacks.onCloseSubpages();
    this.clearCoverOpenTimer();
    this.callbacks.onCloseBook();
  }

  closeHelpImmediate(): void {
    this.clearPageTurnTimer();
    this.helpPageEl.classList.add('sg-hidden');
    if (this.helpOpen) {
      this.helpOpen = false;
      setAttr(this.helpBtn, 'aria-expanded', 'false');
    }
  }

  setHelpOpen(open: boolean): void {
    const mode = this.callbacks.getOverlayMode();
    if (open) {
      if (!this.helpImagesActivated) {
        this.helpImagesActivated = true;
        this.activateLazyImages(this.helpLazyImgs);
      }
      this.callbacks.onCloseSettings();
      this.clearCoverOpenTimer();
      this.clearPageTurnTimer();
      this.helpOpen = true;
      this.overlayEl.dataset.mode = 'help';
      this.coverStageEl.classList.add('sg-hidden');
      this.callbacks.onHideGameover();
      this.bookStageEl.classList.remove('sg-hidden');
      this.helpPageEl.classList.remove('sg-hidden');

      if (!this.prefersReducedMotion && typeof setTimeout === 'function') {
        this.menuPageEl.classList.remove('sg-hidden');
        this.menuPageEl.classList.add('sg-page-flip-fwd');
        this.pageTurnTimerId = setTimeout(() => {
          this.pageTurnTimerId = null;
          if (!this.disposed) {
            this.menuPageEl.classList.remove('sg-page-flip-fwd');
            if (this.helpOpen) this.menuPageEl.classList.add('sg-hidden');
          }
        }, PAGE_TURN_ANIM_MS);
      } else {
        this.menuPageEl.classList.add('sg-hidden');
      }

      this.syncCoverBackVisibility(true);
      setAttr(this.helpBtn, 'aria-expanded', 'true');
      return;
    }

    if (!this.helpOpen) return;
    this.helpOpen = false;
    this.clearPageTurnTimer();
    setAttr(this.helpBtn, 'aria-expanded', 'false');

    if (mode === 'start' || mode === 'cover' || mode === '') {
      this.overlayEl.dataset.mode = 'start';
      this.bookStageEl.classList.remove('sg-hidden');
      this.menuPageEl.classList.remove('sg-hidden');

      if (!this.prefersReducedMotion && typeof setTimeout === 'function') {
        this.helpPageEl.classList.remove('sg-hidden');
        this.menuPageEl.classList.add('sg-page-flip-back');
        this.pageTurnTimerId = setTimeout(() => {
          this.pageTurnTimerId = null;
          if (!this.disposed) {
            this.menuPageEl.classList.remove('sg-page-flip-back');
            if (!this.helpOpen) this.helpPageEl.classList.add('sg-hidden');
          }
        }, PAGE_TURN_ANIM_MS);
      } else {
        this.helpPageEl.classList.add('sg-hidden');
      }
      this.syncCoverBackVisibility(typeof this.callbacks.onCloseBook === 'function');
    } else {
      this.helpPageEl.classList.add('sg-hidden');
    }
  }

  syncSelections(data: StorybookSelectionData): void {
    const activeSkierId = data.selectedSkierId ?? data.simState?.skierId ?? '';
    if (activeSkierId && activeSkierId !== this.lastSelectedSkierId) {
      this.lastSelectedSkierId = activeSkierId;
      for (const [id, btn] of this.skierButtons) {
        const selected = id === activeSkierId;
        btn.dataset.selected = String(selected);
        setAttr(btn, 'aria-pressed', String(selected));
      }
    }

    const hasPausedRun = Boolean(data.hasPausedRun);
    const hasSavedRun = !hasPausedRun && Boolean(data.hasSavedRun);
    const hasResume = hasPausedRun || hasSavedRun;
    if (hasPausedRun !== this.lastPausedRun || hasSavedRun !== this.lastSavedRun) {
      this.lastPausedRun = hasPausedRun;
      this.lastSavedRun = hasSavedRun;
      this.actionsRowEl.dataset.pausedRun = String(hasPausedRun);
      this.actionsRowEl.dataset.savedRun = String(hasSavedRun);
      this.actionsRowEl.dataset.hasResume = String(hasResume);
      this.resumeActionBtn.classList.toggle('sg-hidden', !hasResume);
      if (hasPausedRun) {
        this.lastResumeLabel = 'Resume Run';
        this.resumeActionBtn.dataset.action = 'resume';
        if (this.loadingAction !== 'continue') {
          this.resumeActionBtn.textContent = this.lastResumeLabel;
        }
      } else if (hasSavedRun) {
        this.lastResumeLabel = 'Continue Run';
        this.resumeActionBtn.dataset.action = 'continue';
        if (this.loadingAction !== 'continue') {
          this.resumeActionBtn.textContent = this.lastResumeLabel;
        }
      }
    }
    if (!hasResume) {
      this.setActionsSwapped(false, false);
    } else if (typeof data.actionsSwapped === 'boolean') {
      this.setActionsSwapped(data.actionsSwapped, false);
    }

    this.chapterRecords = data.chapterRecords;
    this.chapterRecordsVersion = data.chapterRecordsVersion ?? 0;
    this.playedChaptersMask =
      typeof data.playedChaptersMask === 'number' && Number.isFinite(data.playedChaptersMask)
        ? data.playedChaptersMask | 0
        : 0;
    if (typeof data.selectedChapter === 'number') {
      this.selectedChapter = clampFinite(Math.floor(data.selectedChapter), 1, CAMPAIGN_LEVEL_COUNT, 1);
    }
    this.syncChapterStamps();
  }

  setLoadingAction(action: MenuLoadingAction): void {
    if (action === this.loadingAction) return;
    this.loadingAction = action;
    const isLoading = action !== null;

    if (isLoading) {
      this.actionsRowEl.dataset.loadingAction = action;
    } else {
      delete this.actionsRowEl.dataset.loadingAction;
    }

    this.primaryActionBtn.disabled = isLoading;
    this.resumeActionBtn.disabled = isLoading;
    this.endlessStartBtn.disabled = isLoading;

    setAttr(this.primaryActionBtn, 'aria-busy', String(action === 'start'));
    setAttr(this.resumeActionBtn, 'aria-busy', String(action === 'continue'));
    setAttr(this.endlessStartBtn, 'aria-busy', String(action === 'endless'));

    this.primaryActionLabelEl.textContent =
      action === 'start' ? LOADING_CTA_LABEL : this.lastPrimaryActionLabel;
    this.resumeActionBtn.textContent =
      action === 'continue' ? LOADING_CTA_LABEL : this.lastResumeLabel;
    this.endlessStartBtn.textContent =
      action === 'endless' ? LOADING_CTA_LABEL : ENDLESS_MODE_NAME;
  }

  syncOverlayTransition(prevMode: OverlayMode | '', nextMode: OverlayMode): void {
    this.closeBookActivated = false;
    this.clearCoverOpenTimer();
    this.clearCoverCloseTimer();

    if (nextMode === 'playing') {
      this.resetBannerTaps();
      this.setActionsSwapped(false, false);
      this.clearPageTurnTimer();
      this.coverStageEl.classList.add('sg-hidden');
      this.bookStageEl.classList.add('sg-hidden');
      this.syncCoverBackVisibility(false);
      if (prevMode === 'start' || prevMode === 'cover') {
        this.triggerBookExitVeil();
      }
      return;
    }

    this.clearBookExitVeil();
    if (nextMode === 'cover') {
      this.coverActivated = false;
      this.coverStageEl.classList.remove('sg-hidden');
      this.syncCoverBackVisibility(false);
      if (prevMode === 'start' && !this.prefersReducedMotion && typeof setTimeout === 'function') {
        this.bookStageEl.classList.remove('sg-hidden');
        this.bookStageEl.classList.add('sg-book-closing');
        this.coverStageEl.classList.add('sg-cover-closing');
        this.coverCloseTimerId = setTimeout(() => {
          this.coverCloseTimerId = null;
          if (!this.disposed) {
            this.coverStageEl.classList.remove('sg-cover-closing');
            this.bookStageEl.classList.remove('sg-book-closing');
            if (this.callbacks.getOverlayMode() === 'cover') {
              this.bookStageEl.classList.add('sg-hidden');
            }
          }
        }, COVER_CLOSE_ANIM_MS);
      } else {
        this.bookStageEl.classList.add('sg-hidden');
      }
    } else if (nextMode === 'start') {
      if (!this.menuImagesActivated) {
        this.menuImagesActivated = true;
        this.activateLazyImages(this.menuLazyImgs);
      }
      this.bookStageEl.classList.remove('sg-hidden');
      this.clearPageTurnTimer();
      this.menuPageEl.classList.remove('sg-hidden');
      this.helpPageEl.classList.add('sg-hidden');
      this.syncCoverBackVisibility(typeof this.callbacks.onCloseBook === 'function');
      this.endlessStartBtn.classList.toggle('sg-hidden', !this.callbacks.onStartEndless);

      if (prevMode === 'cover' && !this.prefersReducedMotion && typeof setTimeout === 'function') {
        this.coverStageEl.classList.remove('sg-hidden');
        this.coverStageEl.classList.add('sg-cover-opening');
        this.coverOpenTimerId = setTimeout(() => {
          this.coverOpenTimerId = null;
          if (!this.disposed) {
            this.coverStageEl.classList.remove('sg-cover-opening');
            if (this.callbacks.getOverlayMode() !== 'cover') {
              this.coverStageEl.classList.add('sg-hidden');
            }
          }
        }, COVER_OPEN_ANIM_MS);
      } else {
        this.coverStageEl.classList.add('sg-hidden');
        if (
          (prevMode === 'paused' || prevMode === 'gameover') &&
          !this.prefersReducedMotion &&
          typeof setTimeout === 'function'
        ) {
          this.menuPageEl.classList.add('sg-page-flip-back');
          this.pageTurnTimerId = setTimeout(() => {
            this.pageTurnTimerId = null;
            if (!this.disposed) this.menuPageEl.classList.remove('sg-page-flip-back');
          }, PAGE_TURN_ANIM_MS);
        }
      }
    } else {
      this.coverStageEl.classList.add('sg-hidden');
      this.bookStageEl.classList.add('sg-hidden');
      this.syncCoverBackVisibility(false);
    }
  }

  syncControlsHelp(
    tiltSelected: boolean,
    tiltEnabled: boolean,
    tiltStatus: TiltControlStatus,
    steerToggleHidden: boolean,
  ): { readonly statusText: string; readonly statusTone: '' | 'info' | 'warn' } | null {
    const key = `${this.capabilities.hasTouch ? 1 : 0}|${this.capabilities.hasKeyboard ? 1 : 0}|${steerToggleHidden ? 1 : 0}|${tiltSelected ? 1 : 0}|${tiltEnabled ? 1 : 0}|${tiltStatus}`;
    if (key === this.lastHelpKey) return null;
    this.lastHelpKey = key;

    const model = buildControlsHelpModel(
      this.capabilities,
      tiltSelected,
      tiltEnabled,
      tiltStatus,
      steerToggleHidden,
    );
    const hasStatus = model.statusText.length > 0;
    this.helpStatusEl.textContent = hasStatus ? model.statusText : '';
    this.helpStatusEl.dataset.tone = hasStatus ? model.statusTone : '';
    this.helpStatusEl.classList.toggle('sg-hidden', !hasStatus);

    const alertStr = String(model.hasAlert);
    this.helpBtn.dataset.alert = alertStr;
    this.settingsBtn.dataset.alert = alertStr;

    const applyCard = (
      card: StorybookControlsCardInfo | undefined,
      groupEl: HTMLDivElement,
      diagramEl: HTMLDivElement,
      headingEl: HTMLDivElement,
      bodyEl: HTMLDivElement,
      clearWhenHidden: boolean,
    ): void => {
      if (card) {
        const symId =
          card.diagramKind === 'tilt'
            ? 'sg-sym-controls-tilt'
            : card.diagramKind === 'touch'
              ? 'sg-sym-controls-touch'
              : 'sg-sym-controls-keyboard';
        diagramEl.innerHTML = svgUse(symId);
        headingEl.textContent = card.heading;
        bodyEl.innerHTML = `<div class="sg-help-line">${card.summaryHtml}</div>`;
        groupEl.classList.remove('sg-hidden');
      } else {
        if (clearWhenHidden) {
          diagramEl.innerHTML = '';
          headingEl.textContent = '';
          bodyEl.innerHTML = '';
        }
        groupEl.classList.add('sg-hidden');
      }
    };
    applyCard(model.cards[0], this.helpPrimaryGroupEl, this.helpPrimaryDiagramEl, this.helpPrimaryHeadingEl, this.helpPrimaryBodyEl, false);
    applyCard(model.cards[1], this.helpSecondaryGroupEl, this.helpSecondaryDiagramEl, this.helpSecondaryHeadingEl, this.helpSecondaryBodyEl, true);

    return { statusText: model.statusText, statusTone: model.statusTone };
  }

  dispose(): void {
    this.disposed = true;
    this.clearCoverOpenTimer();
    this.clearCoverCloseTimer();
    this.clearPageTurnTimer();
    this.clearBookExitVeil();
    this.cancelSwapAnimations();

    for (const entry of this.skierClickHandlers) entry.btn.removeEventListener('click', entry.handler);
    this.skierClickHandlers.length = 0;
    for (const entry of this.chapterClickHandlers) entry.btn.removeEventListener('click', entry.handler);
    this.chapterClickHandlers.length = 0;
    this.skierButtons.clear();
    this.chapterButtons.clear();
    this.chapterStarRowEls.clear();
    this.chapterStarEls.clear();

    this.coverBookEl.removeEventListener('click', this.onCoverActivate);
    this.coverOpenBtn.removeEventListener('click', this.onCoverActivate);
    this.coverBackTabBtn.removeEventListener('click', this.onCoverBackClick);
    this.helpBtn.removeEventListener('click', this.onHelpBtnClick);
    this.settingsBtn.removeEventListener('click', this.onSettingsBtnClick);
    this.resumeActionBtn.removeEventListener('click', this.onResumeActionClick);
    this.primaryActionBtn.removeEventListener('click', this.onPrimaryActionClick);
    this.endlessStartBtn.removeEventListener('click', this.onEndlessStartClick);
    if (typeof this.callbacks.onToggleDevMode === 'function') {
      this.modalBannerEl.removeEventListener('click', this.onBannerClick);
      this.modalBannerEl.removeEventListener('pointerdown', this.onBannerPointerDown as EventListener);
      this.modalBannerEl.removeEventListener('pointerup', this.onBannerPointerUp as EventListener);
      this.modalBannerEl.removeEventListener('pointercancel', this.onBannerPointerCancel as EventListener);
    }
  }

  private clearBookExitVeil(): void {
    this.bookExitTimerId = clearTimer(this.bookExitTimerId);
    this.bookExitVeilEl.classList.add('sg-hidden');
  }

  private clearCoverOpenTimer(): void {
    this.coverOpenTimerId = clearTimer(this.coverOpenTimerId);
    this.coverStageEl.classList.remove('sg-cover-opening');
  }

  private clearCoverCloseTimer(): void {
    this.coverCloseTimerId = clearTimer(this.coverCloseTimerId);
    this.coverStageEl.classList.remove('sg-cover-closing');
    this.bookStageEl.classList.remove('sg-book-closing');
  }

  private clearPageTurnTimer(): void {
    this.pageTurnTimerId = clearTimer(this.pageTurnTimerId);
    this.menuPageEl.classList.remove('sg-page-flip-fwd', 'sg-page-flip-back');
    this.helpPageEl.classList.remove('sg-page-flip-fwd', 'sg-page-flip-back');
  }

  private triggerBookExitVeil(): void {
    if (this.prefersReducedMotion || typeof setTimeout !== 'function') return;
    this.bookExitVeilEl.classList.remove('sg-hidden');
    this.bookExitTimerId = clearTimer(this.bookExitTimerId);
    this.bookExitTimerId = setTimeout(() => {
      this.bookExitTimerId = null;
      if (!this.disposed) this.bookExitVeilEl.classList.add('sg-hidden');
    }, BOOK_EXIT_ANIM_MS);
  }

  private onChapterStampClick(levelNumber: number): void {
    const chapterChanged = levelNumber !== this.selectedChapter;
    this.selectedChapter = levelNumber;
    this.syncChapterStamps();
    if (chapterChanged && (this.lastPausedRun || this.lastSavedRun) && !this.actionsSwapped) {
      this.setActionsSwapped(true, true);
    }
    this.callbacks.onSelectChapter?.(levelNumber);
  }

  private cancelSwapAnimations(): void {
    for (let i = 0; i < this.activeSwapAnims.length; i++) {
      this.activeSwapAnims[i]!.cancel?.();
    }
    this.activeSwapAnims.length = 0;
  }

  private setActionsSwapped(swapped: boolean, animate: boolean): void {
    if (swapped === this.actionsSwapped) return;
    this.cancelSwapAnimations();

    const resumeEl = this.resumeActionBtn as HTMLElement & {
      animate?: Element['animate'];
      getBoundingClientRect?: () => DOMRect;
    };
    const primaryEl = this.primaryActionBtn as HTMLElement & {
      animate?: Element['animate'];
      getBoundingClientRect?: () => DOMRect;
    };
    const canFlip =
      animate &&
      !this.prefersReducedMotion &&
      typeof resumeEl.getBoundingClientRect === 'function' &&
      typeof primaryEl.getBoundingClientRect === 'function' &&
      typeof resumeEl.animate === 'function' &&
      typeof primaryEl.animate === 'function';

    if (!canFlip) {
      this.actionsSwapped = swapped;
      this.actionsRowEl.dataset.actionsSwapped = String(swapped);
      return;
    }

    const resumeBefore = resumeEl.getBoundingClientRect();
    const primaryBefore = primaryEl.getBoundingClientRect();
    this.actionsSwapped = swapped;
    this.actionsRowEl.dataset.actionsSwapped = String(swapped);
    const resumeAfter = resumeEl.getBoundingClientRect();
    const primaryAfter = primaryEl.getBoundingClientRect();

    if (
      resumeBefore.width <= 0 ||
      resumeBefore.height <= 0 ||
      resumeAfter.width <= 0 ||
      resumeAfter.height <= 0 ||
      primaryBefore.width <= 0 ||
      primaryBefore.height <= 0 ||
      primaryAfter.width <= 0 ||
      primaryAfter.height <= 0
    ) {
      return;
    }

    const startFlip = (
      el: HTMLElement & { animate: Element['animate'] },
      before: DOMRect,
      after: DOMRect,
      arcX: number,
      zIndex: string,
    ): void => {
      const dx = before.left + before.width * 0.5 - (after.left + after.width * 0.5);
      const dy = before.top + before.height * 0.5 - (after.top + after.height * 0.5);
      const sx = before.width / after.width;
      const sy = before.height / after.height;
      const anim = el.animate(
        [
          {
            transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`,
            zIndex,
          },
          {
            transform: `translate3d(${(dx * 0.45 + arcX).toFixed(1)}px, ${(dy * 0.45).toFixed(1)}px, 0) scale(${((sx + 1) * 0.5).toFixed(3)}, ${((sy + 1) * 0.5).toFixed(3)})`,
            zIndex,
            offset: 0.48,
          },
          { transform: 'translate3d(0, 0, 0) scale(1, 1)', zIndex },
        ],
        ACTION_SWAP_ANIM_OPTIONS,
      );
      if (anim) {
        this.activeSwapAnims.push(anim);
        const removeAnim = (): void => {
          const idx = this.activeSwapAnims.indexOf(anim);
          if (idx >= 0) this.activeSwapAnims.splice(idx, 1);
        };
        anim.addEventListener?.('finish', removeAnim);
        anim.addEventListener?.('cancel', removeAnim);
      }
    };

    const risingArcX = swapped ? -12 : 12;
    const fallingArcX = swapped ? 12 : -12;
    startFlip(primaryEl, primaryBefore, primaryAfter, swapped ? risingArcX : fallingArcX, swapped ? '2' : '1');
    startFlip(resumeEl, resumeBefore, resumeAfter, swapped ? fallingArcX : risingArcX, swapped ? '1' : '2');
  }

  private syncChapterStamps(): void {
    if (
      this.selectedChapter === this.lastChaptersSel &&
      this.chapterRecords === this.lastChaptersRecordsRef &&
      this.chapterRecordsVersion === this.lastChaptersRecordsVer &&
      this.playedChaptersMask === this.lastPlayedChaptersMask
    ) {
      return;
    }
    this.lastChaptersSel = this.selectedChapter;
    this.lastChaptersRecordsRef = this.chapterRecords;
    this.lastChaptersRecordsVer = this.chapterRecordsVersion;
    this.lastPlayedChaptersMask = this.playedChaptersMask;

    for (const [levelNumber, btn] of this.chapterButtons) {
      const selected = levelNumber === this.selectedChapter;
      const rec = this.chapterRecords?.[levelNumber];
      const hasPlayed =
        Boolean(rec) || hasPlayedChapterInMask(this.playedChaptersMask, levelNumber);
      const stars = rec ? rec.bestStars : 0;
      btn.dataset.locked = 'false';
      btn.dataset.selected = String(selected);
      btn.dataset.stars = String(stars);
      setAttr(btn, 'aria-pressed', String(selected));
      setAttr(btn, 'aria-disabled', 'false');

      const starRowEl = this.chapterStarRowEls.get(levelNumber);
      if (starRowEl) {
        starRowEl.classList.toggle('sg-hidden', !hasPlayed);
      }
      const starEls = this.chapterStarEls.get(levelNumber);
      if (starEls) {
        for (let sIdx = 0; sIdx < starEls.length; sIdx++) {
          starEls[sIdx]!.dataset.filled = String(sIdx < stars);
        }
      }

      const lvl = getCampaignLevelDef(levelNumber);
      if (lvl) {
        const info = formatChapterStampLabel(lvl);
        const baseLabel = `Chapter ${info.numberText}: ${info.name}`;
        setAttr(
          btn,
          'aria-label',
          rec
            ? `${baseLabel}, ${formatChapterStarsAriaLabel(rec.bestStars, rec.bestScore)}`
            : hasPlayed
              ? `${baseLabel}, 0 of 3 stars`
              : baseLabel,
        );
      }
    }

    const selRec = this.chapterRecords?.[this.selectedChapter];
    const hasPlayedSelected =
      Boolean(selRec) || hasPlayedChapterInMask(this.playedChaptersMask, this.selectedChapter);
    const primaryLabel = formatPlayChapterLabel(this.selectedChapter, hasPlayedSelected);
    if (primaryLabel !== this.lastPrimaryActionLabel) {
      this.lastPrimaryActionLabel = primaryLabel;
      if (this.loadingAction !== 'start') {
        this.primaryActionLabelEl.textContent = primaryLabel;
      }
    }

    const lvlDef = getCampaignLevelDef(this.selectedChapter);
    if (lvlDef) {
      const info = formatChapterStampLabel(lvlDef);
      const caption = `Chapter ${info.numberText} · ${info.name} — ${info.bandLabel}`;
      if (caption !== this.lastSelectedChapterCaption) {
        this.lastSelectedChapterCaption = caption;
        this.overlaySubEl.textContent = caption;
      }
    }

    if (selRec) {
      this.chapterBestRowEl.classList.remove('sg-hidden');
      for (let sIdx = 0; sIdx < this.chapterBestStarEls.length; sIdx++) {
        this.chapterBestStarEls[sIdx]!.dataset.filled = String(sIdx < selRec.bestStars);
      }
      this.chapterBestScoreEl.textContent = formatChapterBestScoreLabel(selRec.bestScore);
      setAttr(
        this.chapterBestRowEl,
        'aria-label',
        formatChapterStarsAriaLabel(selRec.bestStars, selRec.bestScore),
      );
    } else {
      this.chapterBestRowEl.classList.add('sg-hidden');
      setAttr(this.chapterBestRowEl, 'aria-label', '');
    }
  }

  private activateLazyImages(imgs: readonly HTMLImageElement[]): void {
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i]!;
      img.loading = 'eager';
      removeAttr(img, 'loading');
      removeAttr(img, 'fetchpriority');
    }
  }

  private syncCoverBackVisibility(visible: boolean): void {
    this.coverBackTabBtn.classList.toggle('sg-hidden', !visible);
    this.bookBoughTlEl.classList.toggle('sg-hidden', visible);
    if (!visible) return;
    const label = this.helpOpen ? 'Back to Menu' : 'Return to Cover';
    setAttr(this.coverBackTabBtn, 'aria-label', label);
    setAttr(this.coverBackTabBtn, 'title', `${label} [Esc]`);
  }
}
