import {
  CAMPAIGN_LEVEL_COUNT,
  ENDLESS_MODE_NAME,
  getAllCampaignLevels,
  getCampaignLevelDef,
} from '../../content/campaignLevels';
import { getSelectableSkiers } from '../../content/characters';
import { isEditableKeyboardTarget, type TiltControlStatus } from '../../core/input';
import { clampFinite } from '../../core/math';
import { isChapterUnlocked } from '../campaignProgress';
import {
  buildControlsHelpModel,
  type DeviceInputCapabilities,
  type StorybookControlsCardInfo,
} from '../controlsCopy';
import { appendCorners, clearTimer, createBtn, createEl, createHtmlEl, nowMs, setAttr } from '../domUtils';
import { formatChapterStampLabel, formatSkierCardInfo } from '../hudFormatting';
import {
  COVER_SCENE_URL,
  getChapterStampCropPosition,
  HELP_HAZARDS_URL,
  HELP_MISSION_URL,
  MENU_VISTA_URL,
  STAMP_BAND_URLS,
} from '../storybookArt';
import { svgUse } from '../svgSpriteSheet';
import type { BookOpenSource, GameUIUpdateData, OverlayMode } from '../types';

const DEV_UNLOCK_TAP_COUNT = 5;
const DEV_UNLOCK_TAP_MAX_GAP_MS = 800;
const COVER_OPEN_ANIM_MS = 460;
const COVER_CLOSE_ANIM_MS = 460;
const PAGE_TURN_ANIM_MS = 460;
const BOOK_EXIT_ANIM_MS = 440;
const BOOK_SWIPE_MIN_DX_PX = 56;
const BOOK_SWIPE_AXIS_RATIO = 1.35;
const BOOK_SWIPE_MAX_MS = 700;
const STAMP_SHAKE_KEYFRAMES: Keyframe[] = [
  { transform: 'translateX(0)' },
  { transform: 'translateX(-3px)', offset: 0.25 },
  { transform: 'translateX(3px)', offset: 0.55 },
  { transform: 'translateX(-2px)', offset: 0.8 },
  { transform: 'translateX(0)' },
];
const STAMP_SHAKE_OPTIONS: KeyframeAnimationOptions = { duration: 280, easing: 'ease' };

export interface StorybookOverlayCallbacks {
  readonly onOpenBook?: (source?: BookOpenSource) => void;
  readonly onCloseBook?: () => void;
  readonly onSelectChapter?: (levelNumber: number) => void;
  readonly onStart: (chapterNumber?: number) => void;
  readonly onStartEndless?: () => void;
  readonly onSelectSkier: (skierId: string) => void;
  readonly onToggleDevMode?: () => void;
  readonly onToggleSettings: () => void;
  readonly onCloseSettings: () => void;
  readonly onCloseSubpages: () => void;
  readonly onHidePauseBookmark: () => void;
  readonly onShowPauseBookmark: () => void;
  readonly onHideGameover: () => void;
  readonly onSyncBookmarkHelpExpanded: (expanded: boolean) => void;
  readonly onShowToast: (message: string) => void;
  readonly getOverlayMode: () => OverlayMode | '';
  readonly isSettingsOpen: () => boolean;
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
  private readonly primaryActionBtn: HTMLButtonElement;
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
  private readonly skierClickHandlers: Array<{ btn: HTMLButtonElement; handler: () => void }> = [];
  private readonly chapterClickHandlers: Array<{ btn: HTMLButtonElement; handler: () => void }> = [];

  private coverOpenTimerId: ReturnType<typeof setTimeout> | null = null;
  private coverCloseTimerId: ReturnType<typeof setTimeout> | null = null;
  private pageTurnTimerId: ReturnType<typeof setTimeout> | null = null;
  private bookExitTimerId: ReturnType<typeof setTimeout> | null = null;
  private shakeTimerId: ReturnType<typeof setTimeout> | null = null;
  private lastShakenChapterBtn: HTMLButtonElement | null = null;
  private activeStampShakeAnim: Animation | null = null;

  private bannerTapCount = 0;
  private lastBannerTapMs = 0;
  private bannerTouchPointerId: number | null = null;
  private bannerTouchStartX = 0;
  private bannerTouchStartY = 0;
  private suppressBannerClickUntilMs = 0;
  private helpOpen = false;
  private helpOrigin: 'start' | 'paused' = 'start';
  private coverActivated = false;
  private closeBookActivated = false;
  private selectedChapter = 1;
  private highestUnlockedChapter = 1;
  private allChaptersUnlocked = false;
  private lastChaptersSel = -1;
  private lastChaptersMax = -1;
  private lastChaptersAll: boolean | null = null;
  private lastSelectedChapterCaption = '';
  private lastSelectedSkierId = '';
  private lastHelpKey = '';

  private readonly activeBookSwipePointers = new Set<number>();
  private bookSwipePointerId: number | null = null;
  private bookSwipeStartX = 0;
  private bookSwipeStartY = 0;
  private bookSwipeStartMs = 0;
  private suppressBookClickUntilMs = 0;
  private disposed = false;

  private readonly onCoverActivate = (ev?: { stopPropagation?: () => void }): void => {
    ev?.stopPropagation?.();
    if (nowMs() < this.suppressBookClickUntilMs) return;
    this.coverOpenBtn.blur?.();
    this.triggerOpenBook('pointer');
  };

  private readonly onOverlayClickCapture = (ev?: {
    stopPropagation?: () => void;
    preventDefault?: () => void;
  }): void => {
    if (nowMs() < this.suppressBookClickUntilMs) {
      this.suppressBookClickUntilMs = 0;
      ev?.preventDefault?.();
      ev?.stopPropagation?.();
    }
  };

  private readonly onBookSwipePointerDown = (ev?: {
    pointerId?: number;
    pointerType?: string;
    button?: number;
    clientX?: number;
    clientY?: number;
    target?: unknown;
  }): void => {
    this.suppressBookClickUntilMs = 0;
    if (!ev || !this.isBookSwipeEnabled()) {
      this.cancelBookSwipeCandidate();
      return;
    }
    const pid = ev.pointerId ?? 0;
    if (ev.pointerType === 'mouse' && ev.button !== undefined && ev.button !== 0) return;
    if (isEditableKeyboardTarget(ev.target)) return;
    this.activeBookSwipePointers.add(pid);
    if (this.activeBookSwipePointers.size > 1) {
      this.cancelBookSwipeCandidate();
      return;
    }
    if (typeof ev.clientX !== 'number' || typeof ev.clientY !== 'number') return;
    this.bookSwipePointerId = pid;
    this.bookSwipeStartX = ev.clientX;
    this.bookSwipeStartY = ev.clientY;
    this.bookSwipeStartMs = nowMs();
  };

  private readonly onBookSwipePointerMove = (ev?: {
    pointerId?: number;
    clientX?: number;
    clientY?: number;
  }): void => {
    if (!ev || this.bookSwipePointerId === null) return;
    if ((ev.pointerId ?? 0) !== this.bookSwipePointerId) return;
    if (!this.isBookSwipeEnabled()) {
      this.cancelBookSwipeCandidate();
      return;
    }
    if (typeof ev.clientX !== 'number' || typeof ev.clientY !== 'number') return;
    const dx = ev.clientX - this.bookSwipeStartX;
    const dy = ev.clientY - this.bookSwipeStartY;
    if (Math.abs(dy) >= 24 && Math.abs(dy) > Math.abs(dx)) {
      this.cancelBookSwipeCandidate();
    }
  };

  private readonly onBookSwipePointerUp = (ev?: {
    pointerId?: number;
    clientX?: number;
    clientY?: number;
  }): void => {
    if (!ev) return;
    const pid = ev.pointerId ?? 0;
    this.activeBookSwipePointers.delete(pid);
    if (this.bookSwipePointerId === null || pid !== this.bookSwipePointerId) return;

    const startX = this.bookSwipeStartX;
    const startY = this.bookSwipeStartY;
    const elapsedMs = nowMs() - this.bookSwipeStartMs;
    this.cancelBookSwipeCandidate();

    if (!this.isBookSwipeEnabled() || elapsedMs > BOOK_SWIPE_MAX_MS) return;
    if (typeof ev.clientX !== 'number' || typeof ev.clientY !== 'number') return;

    const dx = ev.clientX - startX;
    const dy = ev.clientY - startY;
    if (Math.abs(dx) < BOOK_SWIPE_MIN_DX_PX || Math.abs(dx) < Math.abs(dy) * BOOK_SWIPE_AXIS_RATIO) {
      return;
    }
    const dir: 'left' | 'right' = dx < 0 ? 'left' : 'right';
    const shouldSuppressClick =
      this.handleBookSwipe(dir) || (this.callbacks.getOverlayMode() === 'cover' && dir === 'right');
    if (shouldSuppressClick) {
      this.suppressBookClickUntilMs = nowMs() + 350;
    }
  };

  private readonly onBookSwipeWindowBlur = (): void => {
    this.resetBookSwipe();
  };

  private readonly onBookSwipePointerCancel = (ev?: { pointerId?: number }): void => {
    if (ev && ev.pointerId !== undefined) {
      this.activeBookSwipePointers.delete(ev.pointerId);
    } else {
      this.activeBookSwipePointers.clear();
    }
    this.cancelBookSwipeCandidate();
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
    this.setHelpOpen(true, 'start');
  };

  private readonly onSettingsBtnClick = (): void => {
    this.settingsBtn.blur?.();
    this.callbacks.onToggleSettings();
  };

  private readonly onPrimaryActionClick = (): void => {
    this.primaryActionBtn.blur?.();
    this.callbacks.onCloseSubpages();
    this.callbacks.onStart(this.selectedChapter);
  };

  private readonly onEndlessStartClick = (): void => {
    this.endlessStartBtn.blur?.();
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
    if (nowMs() < this.suppressBookClickUntilMs) return;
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
    const coverRibbonWrap = createHtmlEl(doc, 'div', 'sg-cover-ribbon-wrap', svgUse('sg-sym-ribbon'));
    coverRibbonWrap.appendChild(createEl(doc, 'span', 'sg-cover-subtitle', 'Tales of the Snowy Slopes'));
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
    const bannerArtWrap = createEl(doc, 'div', 'sg-banner-art-wrap');
    bannerArtWrap.append(
      createHtmlEl(doc, 'div', 'sg-banner-backdrop', svgUse('sg-sym-ribbon')),
      createEl(doc, 'h1', 'sg-modal-title', 'Before Sunset'),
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
    const lockSvg = svgUse('sg-sym-lock');
    for (const lvl of getAllCampaignLevels()) {
      const info = formatChapterStampLabel(lvl);
      const levelNumber = lvl.levelNumber;
      const handler = (): void => {
        btn.blur?.();
        this.onChapterStampClick(levelNumber);
      };
      const btn = createBtn(doc, 'sg-chapter-stamp', undefined, handler);
      btn.dataset.levelNumber = String(levelNumber);
      btn.dataset.locked = String(levelNumber > 1);
      btn.dataset.selected = String(levelNumber === 1);
      setAttr(btn, 'aria-label', `Chapter ${info.numberText}: ${info.name}`);
      setAttr(btn, 'aria-pressed', String(levelNumber === 1));

      const thumb = createEl(doc, 'div', 'sg-chapter-thumb');
      const img = createEl(doc, 'img', 'sg-chapter-thumb-img');
      img.src = STAMP_BAND_URLS[lvl.band];
      img.alt = '';
      img.style.objectPosition = getChapterStampCropPosition(levelNumber, lvl.band);
      setAttr(img, 'aria-hidden', 'true');
      setAttr(img, 'decoding', 'async');
      thumb.append(
        img,
        createHtmlEl(doc, 'span', 'sg-chapter-lock', lockSvg, true),
        createEl(doc, 'span', 'sg-chapter-num', info.numberText),
      );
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
    vistaWrap.appendChild(vistaImg);

    this.overlaySubEl = createEl(doc, 'p', 'sg-modal-sub', 'Chapter 1 · Morning Meadow — Novice Trail');

    const actionsRow = createEl(doc, 'div', 'sg-modal-actions');
    this.primaryActionBtn = createBtn(doc, 'sg-cta-btn sg-cta-primary', undefined, this.onPrimaryActionClick);
    const ctaFlourishSvg = svgUse('sg-sym-cta-flourish');
    this.primaryActionBtn.append(
      createHtmlEl(doc, 'span', 'sg-cta-flourish sg-cta-flourish-left', ctaFlourishSvg, true),
      createEl(doc, 'span', 'sg-cta-label', 'Start Journey'),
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
    actionsRow.append(this.primaryActionBtn, this.endlessStartBtn);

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

    menuColRight.append(vistaWrap, this.overlaySubEl, actionsRow, utilityRow);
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
          '<p><strong>Slalom Gates:</strong> Ski through gates for a 6s Golden Glow (2× points)!</p>',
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

    this.bindSwipeListeners(true);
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
      this.callbacks.onSyncBookmarkHelpExpanded(false);
    }
  }

  setHelpOpen(open: boolean, origin?: 'start' | 'paused'): void {
    const mode = this.callbacks.getOverlayMode();
    if (open) {
      this.callbacks.onCloseSettings();
      this.clearCoverOpenTimer();
      this.clearPageTurnTimer();
      this.helpOrigin = origin ?? (mode === 'paused' ? 'paused' : 'start');
      this.helpOpen = true;
      this.overlayEl.dataset.mode = 'help';
      this.coverStageEl.classList.add('sg-hidden');
      this.callbacks.onHidePauseBookmark();
      this.callbacks.onHideGameover();
      this.bookStageEl.classList.remove('sg-hidden');
      this.helpPageEl.classList.remove('sg-hidden');

      if (this.helpOrigin === 'start' && !this.prefersReducedMotion && typeof setTimeout === 'function') {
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
        if (this.helpOrigin === 'paused' && !this.prefersReducedMotion && typeof setTimeout === 'function') {
          this.helpPageEl.classList.add('sg-page-flip-back');
          this.pageTurnTimerId = setTimeout(() => {
            this.pageTurnTimerId = null;
            if (!this.disposed) this.helpPageEl.classList.remove('sg-page-flip-back');
          }, PAGE_TURN_ANIM_MS);
        }
      }

      this.syncCoverBackVisibility(true);
      setAttr(this.helpBtn, 'aria-expanded', String(this.helpOrigin === 'start'));
      this.callbacks.onSyncBookmarkHelpExpanded(this.helpOrigin === 'paused');
      return;
    }

    if (!this.helpOpen) return;
    this.helpOpen = false;
    this.clearPageTurnTimer();
    setAttr(this.helpBtn, 'aria-expanded', 'false');
    this.callbacks.onSyncBookmarkHelpExpanded(false);

    if (this.helpOrigin === 'paused' && mode === 'paused') {
      this.helpPageEl.classList.add('sg-hidden');
      this.overlayEl.dataset.mode = 'paused';
      this.bookStageEl.classList.add('sg-hidden');
      this.syncCoverBackVisibility(false);
      this.callbacks.onShowPauseBookmark();
    } else if (mode === 'start' || mode === 'cover' || mode === '') {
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

  syncSelections(data: GameUIUpdateData): void {
    const { simState } = data;
    if (simState.skierId !== this.lastSelectedSkierId) {
      this.lastSelectedSkierId = simState.skierId;
      for (const [id, btn] of this.skierButtons) {
        const selected = id === simState.skierId;
        btn.dataset.selected = String(selected);
        setAttr(btn, 'aria-pressed', String(selected));
      }
    }

    if (typeof data.highestUnlockedChapter === 'number') {
      this.highestUnlockedChapter = clampFinite(
        Math.floor(data.highestUnlockedChapter),
        1,
        CAMPAIGN_LEVEL_COUNT,
        1,
      );
    }
    if (typeof data.allChaptersUnlocked === 'boolean') {
      this.allChaptersUnlocked = data.allChaptersUnlocked;
    }
    if (typeof data.selectedChapter === 'number') {
      const clampedSel = clampFinite(Math.floor(data.selectedChapter), 1, CAMPAIGN_LEVEL_COUNT, 1);
      this.selectedChapter = this.allChaptersUnlocked
        ? clampedSel
        : Math.min(clampedSel, this.highestUnlockedChapter);
    } else if (!this.allChaptersUnlocked && this.selectedChapter > this.highestUnlockedChapter) {
      this.selectedChapter = this.highestUnlockedChapter;
    }
    this.syncChapterStamps();
  }

  syncOverlayTransition(prevMode: OverlayMode | '', nextMode: OverlayMode): void {
    this.resetBookSwipe();
    this.closeBookActivated = false;
    this.clearCoverOpenTimer();
    this.clearCoverCloseTimer();

    if (nextMode === 'playing') {
      this.resetBannerTaps();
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
    this.shakeTimerId = clearTimer(this.shakeTimerId);
    if (this.activeStampShakeAnim) {
      this.activeStampShakeAnim.cancel?.();
      this.activeStampShakeAnim = null;
    }
    this.lastShakenChapterBtn = null;
    this.bindSwipeListeners(false);
    this.resetBookSwipe();
    this.suppressBookClickUntilMs = 0;

    for (const entry of this.skierClickHandlers) entry.btn.removeEventListener('click', entry.handler);
    this.skierClickHandlers.length = 0;
    for (const entry of this.chapterClickHandlers) entry.btn.removeEventListener('click', entry.handler);
    this.chapterClickHandlers.length = 0;
    this.skierButtons.clear();
    this.chapterButtons.clear();

    this.coverBookEl.removeEventListener('click', this.onCoverActivate);
    this.coverOpenBtn.removeEventListener('click', this.onCoverActivate);
    this.coverBackTabBtn.removeEventListener('click', this.onCoverBackClick);
    this.helpBtn.removeEventListener('click', this.onHelpBtnClick);
    this.settingsBtn.removeEventListener('click', this.onSettingsBtnClick);
    this.primaryActionBtn.removeEventListener('click', this.onPrimaryActionClick);
    this.endlessStartBtn.removeEventListener('click', this.onEndlessStartClick);
    if (typeof this.callbacks.onToggleDevMode === 'function') {
      this.modalBannerEl.removeEventListener('click', this.onBannerClick);
      this.modalBannerEl.removeEventListener('pointerdown', this.onBannerPointerDown as EventListener);
      this.modalBannerEl.removeEventListener('pointerup', this.onBannerPointerUp as EventListener);
      this.modalBannerEl.removeEventListener('pointercancel', this.onBannerPointerCancel as EventListener);
    }
  }

  private bindSwipeListeners(add: boolean): void {
    const m = add ? 'addEventListener' : 'removeEventListener';
    if (typeof this.overlayEl[m] === 'function') {
      this.overlayEl[m]('pointerdown', this.onBookSwipePointerDown as EventListener);
      this.overlayEl[m]('pointermove', this.onBookSwipePointerMove as EventListener);
      this.overlayEl[m]('pointerup', this.onBookSwipePointerUp as EventListener);
      this.overlayEl[m]('pointercancel', this.onBookSwipePointerCancel as EventListener);
      this.overlayEl[m]('click', this.onOverlayClickCapture as EventListener, true);
    }
    if (typeof window !== 'undefined') {
      if (add && typeof window.addEventListener === 'function') {
        window.addEventListener('pointerup', this.onBookSwipePointerUp as EventListener);
        window.addEventListener('pointercancel', this.onBookSwipePointerCancel as EventListener);
        window.addEventListener('blur', this.onBookSwipeWindowBlur);
      } else if (!add && typeof window.removeEventListener === 'function') {
        window.removeEventListener('pointerup', this.onBookSwipePointerUp as EventListener);
        window.removeEventListener('pointercancel', this.onBookSwipePointerCancel as EventListener);
        window.removeEventListener('blur', this.onBookSwipeWindowBlur);
      }
    }
  }

  private isBookSwipeEnabled(): boolean {
    if (this.disposed || this.callbacks.isSettingsOpen()) return false;
    const mode = this.callbacks.getOverlayMode();
    return this.helpOpen || mode === 'cover' || mode === 'start';
  }

  private cancelBookSwipeCandidate(): void {
    this.bookSwipePointerId = null;
    this.bookSwipeStartX = 0;
    this.bookSwipeStartY = 0;
    this.bookSwipeStartMs = 0;
  }

  private resetBookSwipe(): void {
    this.activeBookSwipePointers.clear();
    this.cancelBookSwipeCandidate();
  }

  private handleBookSwipe(dir: 'left' | 'right'): boolean {
    const mode = this.callbacks.getOverlayMode();
    if (dir === 'left') {
      if (this.helpOpen) return false;
      if (mode === 'cover') {
        if (this.coverActivated || typeof this.callbacks.onOpenBook !== 'function') return false;
        this.triggerOpenBook('pointer');
        return true;
      }
      if (mode === 'start') {
        this.setHelpOpen(true, 'start');
        return true;
      }
      return false;
    }

    if (this.helpOpen) {
      this.setHelpOpen(false);
      return true;
    }
    if (mode === 'start') {
      if (this.closeBookActivated || typeof this.callbacks.onCloseBook !== 'function') return false;
      this.triggerCloseBook();
      return true;
    }
    return false;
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
    if (!isChapterUnlocked(levelNumber, this.highestUnlockedChapter, this.allChaptersUnlocked)) {
      const btn = this.chapterButtons.get(levelNumber);
      if (btn && !this.prefersReducedMotion) {
        const anim = (btn as HTMLElement & { animate?: Element['animate'] }).animate;
        if (typeof anim === 'function') {
          if (this.activeStampShakeAnim) {
            this.activeStampShakeAnim.cancel?.();
            this.activeStampShakeAnim = null;
          }
          const created = anim.call(btn, STAMP_SHAKE_KEYFRAMES, STAMP_SHAKE_OPTIONS);
          this.activeStampShakeAnim = created ?? null;
        } else {
          if (this.lastShakenChapterBtn && this.lastShakenChapterBtn !== btn) {
            this.lastShakenChapterBtn.classList.remove('sg-stamp-locked-shake');
          }
          btn.classList.add('sg-stamp-locked-shake');
          this.lastShakenChapterBtn = btn;
          this.shakeTimerId = clearTimer(this.shakeTimerId);
          if (typeof setTimeout === 'function') {
            this.shakeTimerId = setTimeout(() => {
              this.shakeTimerId = null;
              btn.classList.remove('sg-stamp-locked-shake');
            }, 300);
          }
        }
      }
      this.callbacks.onShowToast(`Complete Chapter ${Math.max(1, levelNumber - 1)} to unlock`);
      return;
    }

    this.selectedChapter = levelNumber;
    this.syncChapterStamps();
    this.callbacks.onSelectChapter?.(levelNumber);
  }

  private syncChapterStamps(): void {
    if (
      this.selectedChapter === this.lastChaptersSel &&
      this.highestUnlockedChapter === this.lastChaptersMax &&
      this.allChaptersUnlocked === this.lastChaptersAll
    ) {
      return;
    }
    this.lastChaptersSel = this.selectedChapter;
    this.lastChaptersMax = this.highestUnlockedChapter;
    this.lastChaptersAll = this.allChaptersUnlocked;

    for (const [levelNumber, btn] of this.chapterButtons) {
      const unlocked = isChapterUnlocked(levelNumber, this.highestUnlockedChapter, this.allChaptersUnlocked);
      const selected = levelNumber === this.selectedChapter;
      btn.dataset.locked = String(!unlocked);
      btn.dataset.selected = String(selected);
      setAttr(btn, 'aria-pressed', String(selected));
      setAttr(btn, 'aria-disabled', String(!unlocked));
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
  }

  private syncCoverBackVisibility(visible: boolean): void {
    this.coverBackTabBtn.classList.toggle('sg-hidden', !visible);
    this.bookBoughTlEl.classList.toggle('sg-hidden', visible);
    if (!visible) return;
    const label = this.helpOpen
      ? this.helpOrigin === 'paused'
        ? 'Back to Pause'
        : 'Back to Menu'
      : 'Return to Cover';
    setAttr(this.coverBackTabBtn, 'aria-label', label);
    setAttr(this.coverBackTabBtn, 'title', `${label} [Esc]`);
  }
}
