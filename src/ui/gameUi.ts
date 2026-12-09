import { getAllSkiers } from '../content/characters';
import type { EventBus, Unsubscribe } from '../core/eventBus';
import type { TiltControlStatus } from '../core/input';
import { clamp, damp, smoothstep } from '../core/math';
import type { SimEventMap } from '../sim/contracts';
import {
  computeDaylightElapsedRatio,
  computeRatio01,
  createSunsetBarVisualState,
  evaluateSunsetBarVisualState,
  evaluateSunsetColorPalette,
  formatControlsHint,
  formatDeliveryScrollCallout,
  formatDistanceM,
  formatLeakCheckSummary,
  formatScore,
  formatSkierCardInfo,
  formatTiltStatusText,
  formatTrianglesCount,
  getClockUrgency,
  getSunsetHeatTier,
  type ClockUrgency,
  type SunsetBarVisualState,
  type SunsetHeatTier,
} from './hudFormatting';
import { HUD_STYLES } from './styles';
import type {
  GameUICallbacks,
  GameUIUpdateData,
  OverlayMode,
  ProjectedScreenPoint,
  WorldToScreenProjector,
} from './types';

const LAZY_HINT_DELAY_SEC = 8.0;
const DELIVERY_POPUP_POOL_SIZE = 4;

const CORNER_VINE_LEFT_SVG =
  '<svg viewBox="0 0 24 44" aria-hidden="true">' +
  '<path d="M18 6C12 6 8 9 5 15C10 13.5 14.5 11 18 6Z" fill="#4A7560" stroke="#543620" stroke-width="1.2" stroke-linejoin="round"/>' +
  '<path d="M9 12C6 8.5 5 5 5 3.5C8 5 10.5 8 9 12Z" fill="#5D8C73" stroke="#543620" stroke-width="1.1" stroke-linejoin="round"/>' +
  '<circle cx="4.5" cy="14" r="2" fill="#BF4637" stroke="#543620" stroke-width="1"/>' +
  '<path d="M18 38C12 38 8 35 5 29C10 30.5 14.5 33 18 38Z" fill="#4A7560" stroke="#543620" stroke-width="1.2" stroke-linejoin="round"/>' +
  '<path d="M9 32C6 35.5 5 39 5 40.5C8 39 10.5 36 9 32Z" fill="#5D8C73" stroke="#543620" stroke-width="1.1" stroke-linejoin="round"/>' +
  '<circle cx="4.5" cy="30" r="2" fill="#BF4637" stroke="#543620" stroke-width="1"/>' +
  '</svg>';

const CORNER_VINE_RIGHT_SVG =
  '<svg viewBox="0 0 24 44" aria-hidden="true">' +
  '<path d="M6 6C12 6 16 9 19 15C14 13.5 9.5 11 6 6Z" fill="#4A7560" stroke="#543620" stroke-width="1.2" stroke-linejoin="round"/>' +
  '<path d="M15 12C18 8.5 19 5 19 3.5C16 5 13.5 8 15 12Z" fill="#5D8C73" stroke="#543620" stroke-width="1.1" stroke-linejoin="round"/>' +
  '<circle cx="19.5" cy="14" r="2" fill="#BF4637" stroke="#543620" stroke-width="1"/>' +
  '<path d="M6 38C12 38 16 35 19 29C14 30.5 9.5 33 6 38Z" fill="#4A7560" stroke="#543620" stroke-width="1.2" stroke-linejoin="round"/>' +
  '<path d="M15 32C18 35.5 19 39 19 40.5C16 39 13.5 36 15 32Z" fill="#5D8C73" stroke="#543620" stroke-width="1.1" stroke-linejoin="round"/>' +
  '<circle cx="19.5" cy="30" r="2" fill="#BF4637" stroke="#543620" stroke-width="1"/>' +
  '</svg>';

const GIFT_PILL_ICON_SVG =
  '<svg viewBox="0 0 26 26" aria-hidden="true">' +
  '<rect x="3.5" y="9.5" width="19" height="13" rx="2.5" fill="#C94534" stroke="#543620" stroke-width="1.8"/>' +
  '<rect x="2.2" y="6" width="21.6" height="4.4" rx="1.6" fill="#D95744" stroke="#543620" stroke-width="1.8"/>' +
  '<rect x="11.2" y="6" width="3.6" height="16.5" fill="#F2AD26" stroke="#543620" stroke-width="1.2"/>' +
  '<path d="M13 6C10 2.5 6 3.5 7.5 6.2M13 6C16 2.5 20 3.5 18.5 6.2" fill="none" stroke="#F2AD26" stroke-width="2.2" stroke-linecap="round"/>' +
  '</svg>';

const BAR_DIVIDER_SVG =
  '<svg viewBox="0 0 14 34" aria-hidden="true">' +
  '<circle cx="7" cy="4.5" r="1.4" fill="#9E734B"/>' +
  '<path d="M7 9.5L9.2 12L7 14.5L4.8 12Z" fill="#4A7560" stroke="#543620" stroke-width="0.9"/>' +
  '<path d="M7 15.5L9.8 18.5L7 21.5L4.2 18.5Z" fill="#D99B38" stroke="#543620" stroke-width="1"/>' +
  '<path d="M7 22.5L9.2 25L7 27.5L4.8 25Z" fill="#4A7560" stroke="#543620" stroke-width="0.9"/>' +
  '<circle cx="7" cy="30.5" r="1.4" fill="#9E734B"/>' +
  '</svg>';

const SUNSET_MORNING_ART_SVG =
  '<svg viewBox="0 0 90 26" aria-hidden="true">' +
  '<circle cx="21" cy="11.5" r="8.5" fill="#FFF7D0" opacity="0.28"/>' +
  '<circle cx="21" cy="11.5" r="5.2" fill="#FFF4C6"/>' +
  '<path d="M8 22.5H33C32.4 20.4 30.2 19.6 28.4 20.1C27.2 17.5 23.6 16.8 21.2 18.2C19.2 16.4 15.2 17.1 14 19.6C11.8 19.2 9.2 20.4 8 22.5Z" fill="#EFF7FD" opacity="0.9"/>' +
  '<path d="M48 19.5H75C74.2 17.4 72 16.6 70 17.1C68.6 14.8 65 14.2 62.6 15.5C60.6 13.9 56.6 14.3 55 16.6C52.6 16.1 49.4 17.3 48 19.5Z" fill="#DAEAF9" opacity="0.84"/>' +
  '</svg>';

const SUNSET_RIDGE_ART_SVG =
  '<svg viewBox="0 0 132 26" aria-hidden="true">' +
  '<g fill="#F8FBFF">' +
  '<circle cx="9" cy="6.5" r="0.75" opacity="0.82"/><circle cx="13" cy="9.2" r="0.55" opacity="0.7"/>' +
  '<circle cx="29" cy="6" r="0.7" opacity="0.8"/><circle cx="42" cy="19.5" r="0.65" opacity="0.75"/>' +
  '<circle cx="52" cy="8.5" r="0.7" opacity="0.8"/><circle cx="78" cy="6.2" r="0.75" opacity="0.85"/>' +
  '<circle cx="88" cy="8" r="0.6" opacity="0.75"/><circle cx="97" cy="5" r="0.8" opacity="0.85"/>' +
  '<circle cx="113" cy="5.5" r="0.65" opacity="0.8"/><circle cx="127" cy="6.5" r="0.7" opacity="0.8"/>' +
  '<path d="M18 14.5L18.8 16.4L20.7 17.2L18.8 18L18 19.9L17.2 18L15.3 17.2L17.2 16.4Z" opacity="0.92"/>' +
  '<path d="M120 7.2L120.7 8.9L122.4 9.6L120.7 10.3L120 12L119.3 10.3L117.6 9.6L119.3 8.9Z" opacity="0.95"/>' +
  '</g>' +
  '<path d="M69 6.4A6.2 6.2 0 1 0 71.9 17.3A5.8 5.8 0 0 1 69 6.4Z" fill="#F9ECAC"/>' +
  '<path d="M74 26L92 12.5L97.5 16.5L108 6.5L122 17.5L132 11.5V26Z" fill="#46558B" stroke="#182046" stroke-width="1.05" stroke-linejoin="round"/>' +
  '<path d="M92 12.5L96.2 15.6L93.8 14.9L92.2 16.3L90.4 14.8L88.3 15.4Z" fill="#F1F5FF"/>' +
  '<path d="M108 6.5L114.6 11.7L111.5 10.9L109.2 12.9L106.8 10.6L103.2 11.5Z" fill="#F1F5FF"/>' +
  '<path d="M76 26L91 15.5L105 22L121 13.5L132 19.5V26Z" fill="#5E70A6" stroke="#182046" stroke-width="1.05" stroke-linejoin="round"/>' +
  '</svg>';

const SUN_RAY_TICKS_SVG =
  '<svg viewBox="0 0 52 52" aria-hidden="true">' +
  '<g stroke="currentColor" stroke-width="2" stroke-linecap="round">' +
  '<line x1="26" y1="2" x2="26" y2="6.5"/>' +
  '<line x1="26" y1="45.5" x2="26" y2="50"/>' +
  '<line x1="2" y1="26" x2="6.5" y2="26"/>' +
  '<line x1="45.5" y1="26" x2="50" y2="26"/>' +
  '<line x1="9" y1="9" x2="12.4" y2="12.4"/>' +
  '<line x1="39.6" y1="39.6" x2="43" y2="43"/>' +
  '<line x1="43" y1="9" x2="39.6" y2="12.4"/>' +
  '<line x1="12.4" y1="39.6" x2="9" y2="43"/>' +
  '</g>' +
  '</svg>';

const SUN_EMBLEM_SVG =
  '<svg viewBox="0 0 40 40" aria-hidden="true">' +
  '<path class="sg-sun-rays-outer" stroke-width="1.1" stroke-linejoin="round" d="M20 2L22.6 8.3L29.1 4.5L27.9 11.2L35.5 11L30.9 16.2L37.8 20L30.9 23.8L35.5 29L27.9 28.8L29.1 35.5L22.6 31.7L20 38L17.4 31.7L10.9 35.5L12.1 28.8L4.5 29L9.1 23.8L2.2 20L9.1 16.2L4.5 11L12.1 11.2L10.9 4.5L17.4 8.3Z"/>' +
  '<path class="sg-sun-rays-inner" stroke-width="0.95" stroke-linejoin="round" d="M20 5.5L22.2 10L26.8 7.8L26.2 12.6L31.4 13.3L28.8 17.5L33.5 20L28.8 22.5L31.4 26.7L26.2 27.4L26.8 32.2L22.2 30L20 34.5L17.8 30L13.2 32.2L13.8 27.4L8.6 26.7L11.2 22.5L6.5 20L11.2 17.5L8.6 13.3L13.8 12.6L13.2 7.8L17.8 10Z"/>' +
  '<circle class="sg-sun-face" cx="20" cy="20" r="9.4" stroke-width="1.35"/>' +
  '<circle class="sg-sun-cheek" cx="15" cy="21.5" r="1.45" opacity="0.65"/>' +
  '<circle class="sg-sun-cheek" cx="25" cy="21.5" r="1.45" opacity="0.65"/>' +
  '<path class="sg-sun-detail" d="M15.4 18.8C16.2 17.6 17.5 17.6 18.2 18.8" fill="none" stroke-width="1.3" stroke-linecap="round"/>' +
  '<path class="sg-sun-detail" d="M21.8 18.8C22.5 17.6 23.8 17.6 24.6 18.8" fill="none" stroke-width="1.3" stroke-linecap="round"/>' +
  '<path class="sg-sun-detail" d="M17.2 22.8C18.5 24.2 21.5 24.2 22.8 22.8" fill="none" stroke-width="1.3" stroke-linecap="round"/>' +
  '</svg>';

const DELIVERY_SPARKLES_SVG =
  '<svg viewBox="0 0 64 42" aria-hidden="true">' +
  '<g fill="#FFF8DC">' +
  '<circle cx="14" cy="30" r="1.4" opacity="0.68"/>' +
  '<circle cx="24" cy="22" r="1.1" opacity="0.58"/>' +
  '<circle cx="33" cy="14" r="1.5" opacity="0.72"/>' +
  '<circle cx="42" cy="9" r="1.1" opacity="0.55"/>' +
  '<circle cx="51" cy="24" r="1.3" opacity="0.65"/>' +
  '<circle cx="27" cy="35" r="1.2" opacity="0.62"/>' +
  '<path d="M40 16L41.1 18.6L43.7 19.7L41.1 20.8L40 23.4L38.9 20.8L36.3 19.7L38.9 18.6Z" opacity="0.88"/>' +
  '<path d="M21 10L21.9 12L23.9 12.9L21.9 13.8L21 15.8L20.1 13.8L18.1 12.9L20.1 12Z" opacity="0.75"/>' +
  '<path d="M48 31L48.8 32.8L50.6 33.6L48.8 34.4L48 36.2L47.2 34.4L45.4 33.6L47.2 32.8Z" opacity="0.78"/>' +
  '</g>' +
  '</svg>';

const DELIVERY_SUN_ICON_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true">' +
  '<path d="M12 1.6L13.8 5.2L17.6 3.1L16.9 7L21.1 7.2L18.4 10.2L22.4 12L18.4 13.8L21.1 16.8L16.9 17L17.6 20.9L13.8 18.8L12 22.4L10.2 18.8L6.4 20.9L7.1 17L2.9 16.8L5.6 13.8L1.6 12L5.6 10.2L2.9 7.2L7.1 7L6.4 3.1L10.2 5.2Z" fill="#F4B02A" stroke="#9C5C16" stroke-width="0.9" stroke-linejoin="round"/>' +
  '<circle cx="12" cy="12" r="5.1" fill="#FFE169" stroke="#9C5C16" stroke-width="0.95"/>' +
  '</svg>';

const STORYBOOK_CREST_SVG =
  '<svg viewBox="0 0 68 48" aria-hidden="true">' +
  '<rect x="2" y="2" width="64" height="44" rx="10" fill="#FDE8BE" stroke="#543620" stroke-width="2.4"/>' +
  '<circle cx="46" cy="17" r="8" fill="#C94534" stroke="#543620" stroke-width="2"/>' +
  '<path d="M6 42L22 17L34 33L44 21L62 42Z" fill="#3F735B" stroke="#543620" stroke-width="2.2" stroke-linejoin="round"/>' +
  '<path d="M18 23.2L22 17L26 22.4L23.5 23.8L22 22.1L20 24.1Z" fill="#FDF8EC"/>' +
  '<path d="M40.5 25L44 21L47.5 25.2L45.3 26.2L44 25.1L42.2 26.2Z" fill="#FDF8EC"/>' +
  '</svg>';

const PAUSE_PLAY_ICON_SVG =
  '<span class="sg-icon-pause"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="2.5" width="3.2" height="11" rx="1" fill="currentColor"/><rect x="9.3" y="2.5" width="3.2" height="11" rx="1" fill="currentColor"/></svg></span>' +
  '<span class="sg-icon-play"><svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M4.2 2.6L13 8L4.2 13.4Z"/></svg></span>';

const AIRLIFT_HELI_ICON_SVG =
  '<svg viewBox="0 0 56 42" aria-hidden="true">' +
  // Landing skids & struts
  '<path d="M23 30L21 36M37 30L39 36M16 36.5H44C45.5 36.5 46.5 35.5 47 34.2" fill="none" stroke="#543620" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M16 36.5H44" fill="none" stroke="#F4BE42" stroke-width="0.9" stroke-linecap="round"/>' +
  // Tail boom & tail fin
  '<path d="M22 20L8 17.5L5.5 13.5L9.5 13.8L12 17L22 17.5Z" fill="#EBA62B" stroke="#543620" stroke-width="1.5" stroke-linejoin="round"/>' +
  '<circle cx="7.5" cy="17.5" r="2.2" fill="#FFF8E6" stroke="#543620" stroke-width="1.2"/>' +
  // Main rotor mast & blades
  '<line x1="31" y1="7" x2="31" y2="13" stroke="#543620" stroke-width="2" stroke-linecap="round"/>' +
  '<rect x="12" y="5.5" width="38" height="2.4" rx="1.2" fill="#FFE07D" stroke="#543620" stroke-width="1.2"/>' +
  '<circle cx="31" cy="6.7" r="1.8" fill="#EBA62B" stroke="#543620" stroke-width="1.1"/>' +
  // Fuselage cabin
  '<path d="M19 20.5C19 14.5 24 12 31.5 12C39 12 44.5 16 44.5 22.5C44.5 27.8 40 31 32 31H24.5C20.8 31 19 26.5 19 20.5Z" fill="#F5BE40" stroke="#543620" stroke-width="1.7" stroke-linejoin="round"/>' +
  // Highlight arc on top of cabin
  '<path d="M23.5 15C26.5 13.4 33 13.2 37.5 14.8" fill="none" stroke="#FFE99A" stroke-width="1.8" stroke-linecap="round"/>' +
  // Nose windshield accent
  '<path d="M40.5 17.2C42.2 18.6 43 20.5 43 22.5H39.8C39.8 20.5 39.8 18.6 40.5 17.2Z" fill="#FFF8E6" stroke="#543620" stroke-width="1.2" stroke-linejoin="round"/>' +
  // Clock face porthole window
  '<circle cx="31.5" cy="21.5" r="5.6" fill="#FFF8E6" stroke="#543620" stroke-width="1.4"/>' +
  '<path d="M31.5 18V21.5L34 22.8" fill="none" stroke="#543620" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<circle cx="31.5" cy="21.5" r="0.9" fill="#543620"/>' +
  // Sparkle near nose
  '<path d="M46.5 12.5L47.3 14.4L49.2 15.2L47.3 16L46.5 17.9L45.7 16L43.8 15.2L45.7 14.4Z" fill="#FFFDF4" stroke="#E5A228" stroke-width="0.6" stroke-linejoin="round"/>' +
  '</svg>';

interface PooledDeliverySlot {
  readonly el: HTMLDivElement;
  readonly pointsEl: HTMLSpanElement;
  readonly timeRowEl: HTMLDivElement;
  readonly timeEl: HTMLSpanElement;
  active: boolean;
  worldX: number;
  worldY: number;
  worldZ: number;
  elapsedSec: number;
  durationSec: number;
  anchorScreenX: number;
  anchorScreenY: number;
  hasProjected: boolean;
}

type SvgAttrEl = { setAttribute?: (name: string, val: string) => void };

/**
 * Returns true when the current browser/document supports element fullscreen
 * (e.g. desktop/Android browsers, returning false on iOS Safari).
 */
export function isFullscreenSupported(doc: Document): boolean {
  const root = (doc as { documentElement?: { requestFullscreen?: unknown } }).documentElement;
  return Boolean(
    (doc as { fullscreenEnabled?: boolean }).fullscreenEnabled &&
      root &&
      typeof root.requestFullscreen === 'function',
  );
}

/**
 * Warm Parchment & Carved-Wood Storybook Folk-Tale HTML/CSS HUD.
 * - Top Bar: Unified parchment/wood plaque with fixed-width score slot, stylized
 *   morning-to-mountain-ridge sunset progress bar with smooth continuous sun glide/halo/color/pulse,
 *   and integrated pause control.
 * - World-Space Pop-ups: Fixed pooled floating delivery scroll ribbons above children.
 * - Zero per-frame DOM node creation and zero imports from Three.js or renderer modules.
 */
export class GameUI {
  private readonly mountEl: HTMLElement;
  private readonly callbacks: GameUICallbacks;
  private readonly rootEl: HTMLDivElement;
  private readonly unsubscribers: Unsubscribe[] = [];
  private readonly skierClickHandlers: Array<{ btn: HTMLButtonElement; handler: () => void }> = [];

  // Sunset Edge Reminder Vignette
  private readonly sunsetVignetteEl: HTMLDivElement;

  // Single Unified Top Carved-Wood Parchment HUD Bar (Score | Sunset Progress Bar | Pause)
  private readonly hudBarEl: HTMLDivElement;
  private readonly scoreValueEl: HTMLSpanElement;
  private readonly barDividerEl: HTMLSpanElement;
  private readonly sunsetTrackWrapEl: HTMLDivElement;
  private readonly sunsetTrackEl: HTMLDivElement;
  private readonly sunsetWarmthEl: HTMLDivElement;
  private readonly sunMarkerEl: HTMLDivElement;
  private readonly sunHaloEl: HTMLSpanElement;
  private readonly sunRaysEl: HTMLSpanElement;
  private readonly sunEmblemEl: HTMLSpanElement;
  private readonly sunOuterRaysEl: SvgAttrEl | null;
  private readonly sunInnerRaysEl: SvgAttrEl | null;
  private readonly sunFaceEl: SvgAttrEl | null;
  private readonly sunCheekEls: SvgAttrEl[] = [];
  private readonly sunDetailEls: SvgAttrEl[] = [];
  private readonly pauseBtn: HTMLButtonElement;
  private readonly prefersReducedMotion: boolean;
  private scoreBumpToggle = false;
  private lastTrackedScore = 0;

  // Smooth continuous Sunset Progress Bar state
  private displayedSunProgress = -1;
  private displayedActiveBlend = 0;
  private sunPulsePhaseRad = 0;
  private readonly sunsetVisualScratch: SunsetBarVisualState = createSunsetBarVisualState();

  // Pooled World-Space Pop-ups (delivery scroll ribbons)
  private readonly worldPopupsEl: HTMLDivElement;
  private readonly deliverySlots: PooledDeliverySlot[] = [];
  private readonly projScratch: ProjectedScreenPoint = { x: 0, y: 0, visible: false };
  private viewportW = 1280;
  private viewportH = 720;
  private deliveryCursor = 0;

  // Rare Warning Toast Pill (e.g., Tilt unavailable; stays hidden during normal play)
  private readonly toastEl: HTMLDivElement;
  private toastTimerSec = 0;

  // Modal Utility Toggle Buttons
  private readonly tiltBtn: HTMLButtonElement;
  private readonly snowBtn: HTMLButtonElement;
  private readonly debugBtn: HTMLButtonElement;
  private readonly statsBtn: HTMLButtonElement;

  // Wipeout / Airlift Banner
  private readonly wipeoutBannerEl: HTMLDivElement;
  private readonly wipeoutTitleEl: HTMLDivElement;
  private readonly wipeoutSubEl: HTMLDivElement;
  private readonly wipeoutFillEl: HTMLDivElement;
  private readonly wipeoutHeliEl: HTMLDivElement;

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
  private readonly summaryGoldenEl: HTMLDivElement;
  private readonly skierButtons = new Map<string, HTMLButtonElement>();
  private readonly dragModeBtn: HTMLButtonElement;
  private readonly tiltModeBtn: HTMLButtonElement;
  private readonly tiltStatusEl: HTMLDivElement;
  private readonly modalTogglesEl: HTMLDivElement;
  private readonly primaryActionBtn: HTMLButtonElement;
  private readonly restartActionBtn: HTMLButtonElement;
  private readonly menuActionBtn: HTMLButtonElement;
  private readonly fullscreenBtn: HTMLButtonElement;
  private readonly ownerDoc: Document;
  private readonly fullscreenSupported: boolean;

  // Dirty-checking cache & rebase tracking
  private lastScoreText = '';
  private lastGoldenActive = false;
  private lastClockEnabled: boolean | null = null;
  private lastClockUrgency: ClockUrgency = 'normal';
  private lastHeatTier: SunsetHeatTier = 'cool';
  private lastColorKey = '';
  private lastRimRgb = '245, 166, 62';
  private lastSunLeftPct = '';
  private lastWarmthOpacity = '';
  private lastHaloOpacity = '';
  private lastRaysOpacity = '';
  private lastSunTransform = '';
  private lastHaloTransform = '';
  private lastRaysTransform = '';
  private lastTrackBoxShadow = '';
  private lastVignetteOpacity = '';
  private lastProgressAria = '';
  private lastWorldPopupsVisible = false;
  private lastRebaseCount = 0;
  private lastOriginOffsetX = 0;
  private lastOriginOffsetY = 0;
  private lastOriginOffsetZ = 0;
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
  private readonly onMenuActionClick = (): void => {
    this.menuActionBtn.blur();
    this.callbacks.onReturnToMenu?.();
  };
  private readonly onFullscreenClick = (): void => {
    this.fullscreenBtn.blur();
    if (!this.fullscreenSupported) return;
    const doc = this.ownerDoc as Document & {
      fullscreenElement?: Element | null;
      exitFullscreen?: () => Promise<void>;
    };
    const root = doc.documentElement as (HTMLElement & {
      requestFullscreen?: () => Promise<void>;
    }) | null;
    if (doc.fullscreenElement) {
      if (typeof doc.exitFullscreen === 'function') {
        void Promise.resolve(doc.exitFullscreen()).catch(() => {});
      }
    } else if (root && typeof root.requestFullscreen === 'function') {
      void Promise.resolve(root.requestFullscreen()).catch(() => {});
    }
  };
  private readonly onFullscreenChange = (): void => {
    this.syncFullscreenButtonState();
  };

  constructor(
    mountEl: HTMLElement,
    eventBus: EventBus<SimEventMap>,
    callbacks: GameUICallbacks,
  ) {
    this.mountEl = mountEl;
    this.callbacks = callbacks;

    const doc = mountEl.ownerDocument;
    this.ownerDoc = doc;
    this.fullscreenSupported = isFullscreenSupported(doc);
    this.rootEl = doc.createElement('div');
    this.rootEl.className = 'sg-root';

    const styleEl = doc.createElement('style');
    styleEl.textContent = HUD_STYLES;
    this.rootEl.appendChild(styleEl);

    // 0. Sunset Edge Reminder Vignette
    this.sunsetVignetteEl = doc.createElement('div');
    this.sunsetVignetteEl.className = 'sg-sunset-vignette';
    this.sunsetVignetteEl.dataset.urgency = 'normal';

    // 1. Single Unified Carved-Wood Parchment Top HUD Bar
    const topBar = doc.createElement('div');
    topBar.className = 'sg-topbar';

    this.hudBarEl = doc.createElement('div');
    this.hudBarEl.className = 'sg-hud-bar';

    const flourishLeft = doc.createElement('span');
    flourishLeft.className = 'sg-bar-flourish sg-bar-flourish-left';
    flourishLeft.innerHTML = CORNER_VINE_LEFT_SVG;

    const flourishRight = doc.createElement('span');
    flourishRight.className = 'sg-bar-flourish sg-bar-flourish-right';
    flourishRight.innerHTML = CORNER_VINE_RIGHT_SVG;

    const scoreSeg = doc.createElement('div');
    scoreSeg.className = 'sg-score-seg';
    const giftIcon = doc.createElement('span');
    giftIcon.className = 'sg-gift-icon';
    giftIcon.innerHTML = GIFT_PILL_ICON_SVG;
    this.scoreValueEl = doc.createElement('span');
    this.scoreValueEl.className = 'sg-score-value';
    this.scoreValueEl.textContent = '0';
    scoreSeg.append(giftIcon, this.scoreValueEl);

    this.barDividerEl = doc.createElement('span');
    this.barDividerEl.className = 'sg-bar-divider';
    this.barDividerEl.innerHTML = BAR_DIVIDER_SVG;

    // Stylized Sunset Progress Bar (Morning Sky -> Fiery Mountain Ridge)
    this.sunsetTrackWrapEl = doc.createElement('div');
    this.sunsetTrackWrapEl.className = 'sg-sunset-track-wrap';
    this.sunsetTrackWrapEl.dataset.urgency = 'normal';
    this.sunsetTrackWrapEl.dataset.heat = 'cool';
    this.setAttr(this.sunsetTrackWrapEl, 'role', 'progressbar');
    this.setAttr(this.sunsetTrackWrapEl, 'aria-label', 'Daylight remaining until sunset');
    this.setAttr(this.sunsetTrackWrapEl, 'aria-valuemin', '0');
    this.setAttr(this.sunsetTrackWrapEl, 'aria-valuemax', '100');
    this.setAttr(this.sunsetTrackWrapEl, 'aria-valuenow', '100');

    this.sunsetTrackEl = doc.createElement('div');
    this.sunsetTrackEl.className = 'sg-sunset-track';

    this.sunsetWarmthEl = doc.createElement('div');
    this.sunsetWarmthEl.className = 'sg-sunset-sky-warmth';

    const morningArt = doc.createElement('div');
    morningArt.className = 'sg-sunset-morning-art';
    morningArt.innerHTML = SUNSET_MORNING_ART_SVG;

    const ridgeArt = doc.createElement('div');
    ridgeArt.className = 'sg-sunset-ridge-art';
    ridgeArt.innerHTML = SUNSET_RIDGE_ART_SVG;

    this.sunsetTrackEl.append(this.sunsetWarmthEl, morningArt, ridgeArt);

    const sunLane = doc.createElement('div');
    sunLane.className = 'sg-sunset-sun-lane';

    this.sunMarkerEl = doc.createElement('div');
    this.sunMarkerEl.className = 'sg-sunset-sun-marker';

    this.sunHaloEl = doc.createElement('span');
    this.sunHaloEl.className = 'sg-sunset-sun-halo';

    this.sunRaysEl = doc.createElement('span');
    this.sunRaysEl.className = 'sg-sunset-sun-rays';
    this.sunRaysEl.innerHTML = SUN_RAY_TICKS_SVG;

    this.sunEmblemEl = doc.createElement('span');
    this.sunEmblemEl.className = 'sg-sunset-sun-emblem';
    this.sunEmblemEl.innerHTML = SUN_EMBLEM_SVG;

    const sunQuery = (this.sunEmblemEl as unknown as { querySelector?: (sel: string) => unknown })
      .querySelector;
    const sunQueryAll = (
      this.sunEmblemEl as unknown as { querySelectorAll?: (sel: string) => Iterable<unknown> }
    ).querySelectorAll;
    this.sunOuterRaysEl =
      typeof sunQuery === 'function'
        ? ((sunQuery.call(this.sunEmblemEl, '.sg-sun-rays-outer') as SvgAttrEl | null) ?? null)
        : null;
    this.sunInnerRaysEl =
      typeof sunQuery === 'function'
        ? ((sunQuery.call(this.sunEmblemEl, '.sg-sun-rays-inner') as SvgAttrEl | null) ?? null)
        : null;
    this.sunFaceEl =
      typeof sunQuery === 'function'
        ? ((sunQuery.call(this.sunEmblemEl, '.sg-sun-face') as SvgAttrEl | null) ?? null)
        : null;
    if (typeof sunQueryAll === 'function') {
      for (const el of sunQueryAll.call(this.sunEmblemEl, '.sg-sun-cheek')) {
        this.sunCheekEls.push(el as SvgAttrEl);
      }
      for (const el of sunQueryAll.call(this.sunEmblemEl, '.sg-sun-detail')) {
        this.sunDetailEls.push(el as SvgAttrEl);
      }
    }

    this.prefersReducedMotion =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
        : false;

    this.sunMarkerEl.append(this.sunHaloEl, this.sunRaysEl, this.sunEmblemEl);
    sunLane.appendChild(this.sunMarkerEl);
    this.sunsetTrackWrapEl.append(this.sunsetTrackEl, sunLane);

    this.pauseBtn = doc.createElement('button');
    this.pauseBtn.type = 'button';
    this.pauseBtn.className = 'sg-icon-btn sg-btn-pause';
    this.pauseBtn.dataset.paused = 'false';
    this.setAttr(this.pauseBtn, 'aria-label', 'Pause');
    this.setAttr(this.pauseBtn, 'title', 'Pause [Esc]');
    this.pauseBtn.innerHTML = PAUSE_PLAY_ICON_SVG;
    this.pauseBtn.addEventListener('click', this.onPauseClick);

    this.hudBarEl.append(
      flourishLeft,
      scoreSeg,
      this.barDividerEl,
      this.sunsetTrackWrapEl,
      this.pauseBtn,
      flourishRight,
    );
    topBar.appendChild(this.hudBarEl);

    // 2. Pooled World-Space Pop-up Layer (lightweight delivery callouts; zero per-frame DOM allocations)
    this.worldPopupsEl = doc.createElement('div');
    this.worldPopupsEl.className = 'sg-world-popups sg-hidden';

    for (let i = 0; i < DELIVERY_POPUP_POOL_SIZE; i++) {
      const el = doc.createElement('div');
      el.className = 'sg-world-delivery sg-hidden';
      const glow = doc.createElement('div');
      glow.className = 'sg-world-delivery-glow';
      const sparkles = doc.createElement('div');
      sparkles.className = 'sg-world-delivery-sparkles';
      sparkles.innerHTML = DELIVERY_SPARKLES_SVG;
      const pointsEl = doc.createElement('span');
      pointsEl.className = 'sg-world-delivery-points';
      const timeRowEl = doc.createElement('div');
      timeRowEl.className = 'sg-world-delivery-time-row';
      const sunIcon = doc.createElement('span');
      sunIcon.className = 'sg-world-delivery-sun';
      sunIcon.innerHTML = DELIVERY_SUN_ICON_SVG;
      const timeEl = doc.createElement('span');
      timeEl.className = 'sg-world-delivery-time';
      timeRowEl.append(sunIcon, timeEl);
      el.append(glow, sparkles, pointsEl, timeRowEl);
      this.worldPopupsEl.appendChild(el);
      this.deliverySlots.push({
        el,
        pointsEl,
        timeRowEl,
        timeEl,
        active: false,
        worldX: 0,
        worldY: 0,
        worldZ: 0,
        elapsedSec: 0,
        durationSec: 1.35,
        anchorScreenX: 0,
        anchorScreenY: 0,
        hasProjected: false,
      });
    }

    // Minimal rare toast pill (tilt permission error only)
    this.toastEl = doc.createElement('div');
    this.toastEl.className = 'sg-toast-pill sg-hidden';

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
    const wipeoutBarWrap = doc.createElement('div');
    wipeoutBarWrap.className = 'sg-wipeout-bar-wrap';
    const wipeoutBar = doc.createElement('div');
    wipeoutBar.className = 'sg-wipeout-bar';
    this.wipeoutFillEl = doc.createElement('div');
    this.wipeoutFillEl.className = 'sg-wipeout-fill';
    wipeoutBar.appendChild(this.wipeoutFillEl);
    this.wipeoutHeliEl = doc.createElement('div');
    this.wipeoutHeliEl.className = 'sg-wipeout-heli';
    this.wipeoutHeliEl.innerHTML = AIRLIFT_HELI_ICON_SVG;
    wipeoutBarWrap.append(wipeoutBar, this.wipeoutHeliEl);
    this.wipeoutBannerEl.append(this.wipeoutTitleEl, this.wipeoutSubEl, wipeoutBarWrap);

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

    // 6. Warm Parchment & Carved-Wood Start / Pause / Sundown Modal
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
      'Ski through slalom gates for a 6s Golden Glow (2× points!), then deliver parcels before sundown!';

    this.summaryStripEl = doc.createElement('div');
    this.summaryStripEl.className = 'sg-summary-strip sg-hidden';
    this.summaryScoreEl = this.addSummaryBox(doc, this.summaryStripEl, 'Score');
    this.summaryDistEl = this.addSummaryBox(doc, this.summaryStripEl, 'Distance');
    this.summaryDeliveredEl = this.addSummaryBox(doc, this.summaryStripEl, 'Delivered');
    this.summaryGoldenEl = this.addSummaryBox(doc, this.summaryStripEl, 'Golden Gifts');

    const skierLabel = doc.createElement('div');
    skierLabel.className = 'sg-section-label';
    skierLabel.textContent = 'Choose Courier';

    const skierGrid = doc.createElement('div');
    skierGrid.className = 'sg-skier-grid';
    for (const skier of getAllSkiers()) {
      const info = formatSkierCardInfo(skier);
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'sg-skier-card';
      btn.dataset.skierId = info.id;

      const top = doc.createElement('div');
      top.className = 'sg-skier-top';
      const portrait = doc.createElement('span');
      portrait.className = 'sg-skier-portrait';
      portrait.dataset.variant = info.variant;
      portrait.innerHTML = info.portraitSvg;
      const nameEl = doc.createElement('span');
      nameEl.className = 'sg-skier-name';
      nameEl.textContent = info.name;
      top.append(portrait, nameEl);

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
    this.fullscreenBtn = this.makeToggleButton(
      doc,
      'Fullscreen',
      'sg-modal-toggle-btn sg-btn-fullscreen',
      this.onFullscreenClick,
    );
    if (!this.fullscreenSupported) {
      this.fullscreenBtn.classList.add('sg-hidden');
    } else if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('fullscreenchange', this.onFullscreenChange);
      this.syncFullscreenButtonState();
    }
    this.modalTogglesEl.append(this.tiltBtn, this.snowBtn, this.debugBtn, this.statsBtn, this.fullscreenBtn);

    const controlsBox = doc.createElement('div');
    controlsBox.className = 'sg-controls-box';
    controlsBox.innerHTML =
      '<div class="sg-controls-line"><strong>Desktop:</strong> <span class="sg-kbd">A</span>/<span class="sg-kbd">D</span> or Arrows carve · <span class="sg-kbd">Space</span> jump · <span class="sg-kbd">S</span> brake</div>' +
      '<div class="sg-controls-line"><strong>Mobile:</strong> Drag (+ 2-finger brake) or Tilt (left/right carve, upright brake) · Tap jump · <span class="sg-kbd">Esc</span> Pause</div>';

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

    this.menuActionBtn = doc.createElement('button');
    this.menuActionBtn.type = 'button';
    this.menuActionBtn.className = 'sg-cta-btn sg-cta-secondary sg-hidden';
    this.menuActionBtn.textContent = 'Main Menu';
    this.menuActionBtn.addEventListener('click', this.onMenuActionClick);

    actionsRow.append(this.primaryActionBtn, this.restartActionBtn, this.menuActionBtn);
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
      this.worldPopupsEl,
      topBar,
      this.toastEl,
      this.wipeoutBannerEl,
      this.hintPillEl,
      this.telemetryEl,
      this.overlayEl,
    );
    this.mountEl.appendChild(this.rootEl);

    // Subscribe cleanly to delivery callouts & floating-origin rebasing
    this.unsubscribers.push(
      eventBus.on('PRESENT_DELIVERED', (ev) => {
        this.spawnDeliveryCallout(ev);
      }),
      eventBus.on('WORLD_REBASED', (ev) => {
        if (ev.rebaseCount > this.lastRebaseCount) {
          const dx = ev.totalOffsetX - this.lastOriginOffsetX;
          const dy = ev.totalOffsetY - this.lastOriginOffsetY;
          const dz = ev.totalOffsetZ - this.lastOriginOffsetZ;
          this.lastRebaseCount = ev.rebaseCount;
          this.lastOriginOffsetX = ev.totalOffsetX;
          this.lastOriginOffsetY = ev.totalOffsetY;
          this.lastOriginOffsetZ = ev.totalOffsetZ;
          this.shiftWorldPopupAnchors(dx, dy, dz);
        }
      }),
    );
  }

  resetRunState(): void {
    this.activePlaySec = 0;
    this.lastTrackedScore = 0;
    this.lastGoldenActive = false;
    this.hudBarEl.classList.remove('sg-golden-active');
    this.scoreValueEl.classList.remove('sg-bump-a', 'sg-bump-b');

    this.sunsetVignetteEl.dataset.urgency = 'normal';
    this.sunsetVignetteEl.style.opacity = '0';
    this.sunsetTrackWrapEl.dataset.urgency = 'normal';
    this.sunsetTrackWrapEl.dataset.heat = 'cool';
    this.sunsetWarmthEl.style.opacity = '0';
    this.sunMarkerEl.style.left = '0%';
    this.sunHaloEl.style.opacity = '0';
    this.sunHaloEl.style.transform = 'scale(0.84)';
    this.sunRaysEl.style.opacity = '0';
    this.sunRaysEl.style.transform = 'scale(0.92)';
    this.sunEmblemEl.style.transform = 'scale(1)';
    this.sunsetTrackEl.style.boxShadow = '';
    this.displayedSunProgress = -1;
    this.displayedActiveBlend = 0;
    this.sunPulsePhaseRad = 0;
    this.lastClockUrgency = 'normal';
    this.lastHeatTier = 'cool';
    this.lastColorKey = '';
    this.applySunsetColorPalette(0, 0);
    this.lastSunLeftPct = '0%';
    this.lastWarmthOpacity = '0';
    this.lastHaloOpacity = '0';
    this.lastRaysOpacity = '0';
    this.lastSunTransform = 'scale(1)';
    this.lastHaloTransform = 'scale(0.84)';
    this.lastRaysTransform = 'scale(0.92)';
    this.lastTrackBoxShadow = '';
    this.lastVignetteOpacity = '0';
    this.lastProgressAria = '100';
    this.setAttr(this.sunsetTrackWrapEl, 'aria-valuenow', '100');

    this.toastTimerSec = 0;
    this.toastEl.classList.add('sg-hidden');

    this.lastRebaseCount = 0;
    this.lastOriginOffsetX = 0;
    this.lastOriginOffsetY = 0;
    this.lastOriginOffsetZ = 0;
    this.deliveryCursor = 0;
    for (let i = 0; i < this.deliverySlots.length; i++) {
      const slot = this.deliverySlots[i]!;
      slot.active = false;
      slot.hasProjected = false;
      slot.el.style.opacity = '0';
      slot.el.classList.add('sg-hidden');
    }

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
      projectWorldToScreen,
    } = data;
    const dt = Number.isFinite(frameDtSec) && frameDtSec > 0 ? frameDtSec : 0;

    if (simState.rebase.rebaseCount < this.lastRebaseCount) {
      this.lastRebaseCount = simState.rebase.rebaseCount;
      this.lastOriginOffsetX = simState.rebase.offsetX;
      this.lastOriginOffsetY = simState.rebase.offsetY;
      this.lastOriginOffsetZ = simState.rebase.offsetZ;
    }

    // 1. Unified Top Bar: Score + Golden Glow highlight + Sunset Progress Bar
    if (simState.score > this.lastTrackedScore) {
      this.scoreBumpToggle = this.triggerBump(this.scoreValueEl, this.scoreBumpToggle);
    }
    this.lastTrackedScore = simState.score;

    const scoreText = formatScore(simState.score);
    if (scoreText !== this.lastScoreText) {
      this.lastScoreText = scoreText;
      this.scoreValueEl.textContent = scoreText;
    }

    const goldenActive = simState.goldenGlowRemainingSec > 0;
    if (goldenActive !== this.lastGoldenActive) {
      this.lastGoldenActive = goldenActive;
      this.hudBarEl.classList.toggle('sg-golden-active', goldenActive);
    }

    // 2. Stylized Sunset Progress Bar (Morning Left -> Fiery Mountain Ridge Right)
    const clockEnabled = Boolean(simState.clockEnabled);
    if (clockEnabled !== this.lastClockEnabled) {
      this.lastClockEnabled = clockEnabled;
      this.barDividerEl.classList.toggle('sg-hidden', !clockEnabled);
      this.sunsetTrackWrapEl.classList.toggle('sg-hidden', !clockEnabled);
    }

    if (clockEnabled) {
      const targetElapsed = computeDaylightElapsedRatio(simState.timeRemainingSec, simState.maxTimeSec);
      const isActive = overlayMode === 'playing' && !simState.paused;

      if (this.displayedSunProgress < 0) {
        this.displayedSunProgress = targetElapsed;
      } else if (!simState.paused && dt > 0) {
        // Adding time glides smoothly leftward while natural drain tracks smoothly rightward
        const lambda = targetElapsed < this.displayedSunProgress ? 5.5 : 10.0;
        this.displayedSunProgress = damp(this.displayedSunProgress, targetElapsed, lambda, dt);
        if (Math.abs(targetElapsed - this.displayedSunProgress) < 1e-4) {
          this.displayedSunProgress = targetElapsed;
        }
      }

      const targetActive = isActive ? 1 : 0;
      this.displayedActiveBlend =
        dt > 0 ? damp(this.displayedActiveBlend, targetActive, 8.0, dt) : targetActive;
      if (Math.abs(targetActive - this.displayedActiveBlend) < 1e-3) {
        this.displayedActiveBlend = targetActive;
      }

      const vis = evaluateSunsetBarVisualState(
        this.displayedSunProgress,
        this.sunPulsePhaseRad,
        this.displayedActiveBlend,
        this.prefersReducedMotion,
        this.sunsetVisualScratch,
      );
      if (isActive && dt > 0 && vis.pulseStrength > 0.001) {
        this.sunPulsePhaseRad =
          (this.sunPulsePhaseRad + dt * vis.pulseFreqHz * Math.PI * 2) % (Math.PI * 2);
        evaluateSunsetBarVisualState(
          this.displayedSunProgress,
          this.sunPulsePhaseRad,
          this.displayedActiveBlend,
          this.prefersReducedMotion,
          vis,
        );
      }

      const safeMaxTime = simState.maxTimeSec > 0 ? simState.maxTimeSec : 90;
      const displayedTimeSec = (1 - this.displayedSunProgress) * safeMaxTime;

      const leftPct = `${(this.displayedSunProgress * 100).toFixed(2)}%`;
      if (leftPct !== this.lastSunLeftPct) {
        this.lastSunLeftPct = leftPct;
        this.sunMarkerEl.style.left = leftPct;
      }

      const warmthOpacity = vis.skyWarmthOpacity.toFixed(3);
      if (warmthOpacity !== this.lastWarmthOpacity) {
        this.lastWarmthOpacity = warmthOpacity;
        this.sunsetWarmthEl.style.opacity = warmthOpacity;
      }

      const haloOpacity = vis.haloOpacity.toFixed(3);
      if (haloOpacity !== this.lastHaloOpacity) {
        this.lastHaloOpacity = haloOpacity;
        this.sunHaloEl.style.opacity = haloOpacity;
      }

      const raysOpacity = vis.raysOpacity.toFixed(3);
      if (raysOpacity !== this.lastRaysOpacity) {
        this.lastRaysOpacity = raysOpacity;
        this.sunRaysEl.style.opacity = raysOpacity;
      }

      const sunTransform = `scale(${vis.sunScale.toFixed(4)})`;
      if (sunTransform !== this.lastSunTransform) {
        this.lastSunTransform = sunTransform;
        this.sunEmblemEl.style.transform = sunTransform;
      }

      const haloTransform = `scale(${vis.haloScale.toFixed(4)})`;
      if (haloTransform !== this.lastHaloTransform) {
        this.lastHaloTransform = haloTransform;
        this.sunHaloEl.style.transform = haloTransform;
      }

      const raysTransform = `scale(${vis.raysScale.toFixed(4)}) rotate(${vis.raysAngleDeg.toFixed(1)}deg)`;
      if (raysTransform !== this.lastRaysTransform) {
        this.lastRaysTransform = raysTransform;
        this.sunRaysEl.style.transform = raysTransform;
      }

      const journeyStep = Math.round(vis.sunJourney * 60);
      const blueStep = Math.round(vis.bluePulseMix * 50);
      const colorKey = `${journeyStep}|${blueStep}`;
      if (colorKey !== this.lastColorKey) {
        this.lastColorKey = colorKey;
        this.applySunsetColorPalette(journeyStep / 60, blueStep / 50);
      }

      const trackBoxShadow =
        vis.rimGlowAlpha > 0.005
          ? `inset 0 1.5px 3px rgba(59, 35, 19, 0.34), 0 1px 0 rgba(255, 250, 238, 0.75), 0 0 ${vis.rimGlowBlurPx.toFixed(1)}px rgba(${this.lastRimRgb}, ${vis.rimGlowAlpha.toFixed(3)})`
          : '';
      if (trackBoxShadow !== this.lastTrackBoxShadow) {
        this.lastTrackBoxShadow = trackBoxShadow;
        this.sunsetTrackEl.style.boxShadow = trackBoxShadow;
      }

      const vignetteOpacity = vis.vignetteOpacity.toFixed(3);
      if (vignetteOpacity !== this.lastVignetteOpacity) {
        this.lastVignetteOpacity = vignetteOpacity;
        this.sunsetVignetteEl.style.opacity = vignetteOpacity;
      }

      const ariaPct = `${Math.round((1 - this.displayedSunProgress) * 100)}`;
      if (ariaPct !== this.lastProgressAria) {
        this.lastProgressAria = ariaPct;
        this.setAttr(this.sunsetTrackWrapEl, 'aria-valuenow', ariaPct);
      }

      const heatTier = getSunsetHeatTier(displayedTimeSec, safeMaxTime, isActive);
      if (heatTier !== this.lastHeatTier) {
        this.lastHeatTier = heatTier;
        this.sunsetTrackWrapEl.dataset.heat = heatTier;
      }

      const urgency = getClockUrgency(displayedTimeSec, isActive);
      if (urgency !== this.lastClockUrgency) {
        this.lastClockUrgency = urgency;
        this.sunsetTrackWrapEl.dataset.urgency = urgency;
        this.sunsetVignetteEl.dataset.urgency = urgency;
      }
    } else {
      this.displayedActiveBlend = 0;
      if (this.lastVignetteOpacity !== '0') {
        this.lastVignetteOpacity = '0';
        this.sunsetVignetteEl.style.opacity = '0';
      }
      if (this.lastClockUrgency !== 'normal') {
        this.lastClockUrgency = 'normal';
        this.sunsetTrackWrapEl.dataset.urgency = 'normal';
        this.sunsetVignetteEl.dataset.urgency = 'normal';
      }
      if (this.lastHeatTier !== 'cool') {
        this.lastHeatTier = 'cool';
        this.sunsetTrackWrapEl.dataset.heat = 'cool';
      }
    }

    // 3. Modal Utility Toggles & Tilt Status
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
          this.showToastWarning(msg);
        }
      }
    }

    // 4. Wipeout / Helicopter Airlift Banner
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
        this.wipeoutHeliEl.style.left = wStr;
      }
    } else if (bannerMode === 'wipeout') {
      const prog = 1 - computeRatio01(simState.wipeoutTimerSec, simState.wipeoutDurationSec);
      const wStr = `${Math.round(prog * 1000) / 10}%`;
      if (wStr !== this.lastWipeoutWidth) {
        this.lastWipeoutWidth = wStr;
        this.wipeoutFillEl.style.width = wStr;
      }
    }

    // 5. Advance Pooled World-Space Pop-ups, Warnings & Lazy Hint
    const isActivelyPlaying = overlayMode === 'playing' && !simState.paused;
    const showWorldPopups = overlayMode === 'playing' || overlayMode === 'paused';
    if (showWorldPopups !== this.lastWorldPopupsVisible) {
      this.lastWorldPopupsVisible = showWorldPopups;
      this.worldPopupsEl.classList.toggle('sg-hidden', !showWorldPopups);
    }

    if (isActivelyPlaying) {
      this.activePlaySec += dt;
      if (this.toastTimerSec > 0) {
        this.toastTimerSec = Math.max(0, this.toastTimerSec - dt);
        if (this.toastTimerSec === 0) {
          this.toastEl.classList.add('sg-hidden');
        }
      }
    }

    this.stepWorldPopups(isActivelyPlaying ? dt : 0, projectWorldToScreen);

    const hintVisible =
      isActivelyPlaying && !hasSteered && this.activePlaySec >= LAZY_HINT_DELAY_SEC;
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

    // 6. Telemetry Panel
    if (telemetryVisible !== this.lastTelemetryVisible) {
      this.lastTelemetryVisible = telemetryVisible;
      this.telemetryEl.classList.toggle('sg-hidden', !telemetryVisible);
    }
    if (telemetryVisible) {
      this.updateTelemetryPanel(data);
    }

    // 7. Overlay Modal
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
    this.fullscreenBtn.removeEventListener('click', this.onFullscreenClick);
    if (this.fullscreenSupported && typeof this.ownerDoc.removeEventListener === 'function') {
      this.ownerDoc.removeEventListener('fullscreenchange', this.onFullscreenChange);
    }
    this.pauseBtn.removeEventListener('click', this.onPauseClick);
    this.primaryActionBtn.removeEventListener('click', this.onPrimaryActionClick);
    this.restartActionBtn.removeEventListener('click', this.onRestartActionClick);
    this.menuActionBtn.removeEventListener('click', this.onMenuActionClick);

    if (this.rootEl.parentElement === this.mountEl) {
      this.mountEl.removeChild(this.rootEl);
    }
  }

  private refreshViewportSize(): void {
    const rawW = (this.mountEl as { clientWidth?: number }).clientWidth;
    const rawH = (this.mountEl as { clientHeight?: number }).clientHeight;
    const winW = typeof window !== 'undefined' ? window.innerWidth : 0;
    const winH = typeof window !== 'undefined' ? window.innerHeight : 0;
    this.viewportW = rawW !== undefined && rawW > 0 ? rawW : winW > 0 ? winW : 1280;
    this.viewportH = rawH !== undefined && rawH > 0 ? rawH : winH > 0 ? winH : 720;
  }

  private showToastWarning(message: string): void {
    this.toastTimerSec = 2.4;
    this.toastEl.textContent = message;
    this.toastEl.classList.remove('sg-hidden');
  }

  private claimDeliverySlot(): PooledDeliverySlot {
    for (let i = 0; i < this.deliverySlots.length; i++) {
      const s = this.deliverySlots[i]!;
      if (!s.active) return s;
    }
    const idx = this.deliveryCursor++ % this.deliverySlots.length;
    return this.deliverySlots[idx]!;
  }

  private spawnDeliveryCallout(ev: SimEventMap['PRESENT_DELIVERED']): void {
    const callout = formatDeliveryScrollCallout(ev);
    const slot = this.claimDeliverySlot();
    slot.active = true;
    slot.worldX = ev.worldX;
    slot.worldY = ev.worldY + 2.5;
    slot.worldZ = ev.worldZ;
    slot.elapsedSec = 0;
    slot.durationSec = callout.durationSec;
    slot.hasProjected = false;

    slot.pointsEl.textContent = callout.pointsText;
    slot.timeEl.textContent = callout.timeText;
    slot.timeRowEl.classList.toggle('sg-hidden', callout.timeText.length === 0);
    slot.el.style.opacity = '0';
    slot.el.classList.remove('sg-hidden');
  }

  private shiftWorldPopupAnchors(dx: number, dy: number, dz: number): void {
    for (let i = 0; i < this.deliverySlots.length; i++) {
      const slot = this.deliverySlots[i]!;
      if (!slot.active || slot.hasProjected) continue;
      slot.worldX -= dx;
      slot.worldY -= dy;
      slot.worldZ -= dz;
    }
  }

  private stepWorldPopups(
    dt: number,
    projectWorldToScreen: WorldToScreenProjector | undefined,
  ): void {
    this.refreshViewportSize();
    const vw = this.viewportW;
    const vh = this.viewportH;
    const minX = 64;
    const maxX = Math.max(minX, vw - 64);
    const minY = 96;
    const maxY = Math.max(minY, vh - 120);

    for (let i = 0; i < this.deliverySlots.length; i++) {
      const slot = this.deliverySlots[i]!;
      if (!slot.active) continue;
      slot.elapsedSec += dt;
      if (slot.elapsedSec >= slot.durationSec) {
        slot.active = false;
        slot.hasProjected = false;
        slot.el.style.opacity = '0';
        slot.el.classList.add('sg-hidden');
        continue;
      }

      if (!slot.hasProjected) {
        if (projectWorldToScreen) {
          const ok =
            projectWorldToScreen(slot.worldX, slot.worldY, slot.worldZ, this.projScratch) &&
            this.projScratch.visible;
          if (!ok) {
            slot.el.style.opacity = '0';
            continue;
          }
          slot.anchorScreenX = clamp(this.projScratch.x, minX, maxX);
          slot.anchorScreenY = clamp(this.projScratch.y, minY, maxY);
          slot.hasProjected = true;
        } else {
          slot.anchorScreenX = vw * 0.5;
          slot.anchorScreenY = clamp(vh * 0.42, minY, maxY);
          slot.hasProjected = true;
        }
      }

      const u = clamp(slot.elapsedSec / slot.durationSec, 0, 1);
      const fadeIn = smoothstep(0, 0.1, u);
      const fadeOut = 1 - smoothstep(0.58, 1.0, u);
      const alpha = clamp(fadeIn * fadeOut, 0, 1);
      const scale = this.prefersReducedMotion
        ? 1
        : u < 0.1
          ? 0.72 + 0.36 * (u / 0.1)
          : u < 0.22
            ? 1.08 - 0.08 * ((u - 0.1) / 0.12)
            : 1.0;

      slot.el.style.opacity = alpha.toFixed(3);
      slot.el.style.transform = `translate3d(${slot.anchorScreenX.toFixed(1)}px, ${slot.anchorScreenY.toFixed(1)}px, 0) translate(-50%, -100%) scale(${scale.toFixed(3)})`;
    }
  }

  private applySunsetColorPalette(journey01: number, blueMix01: number): void {
    const palette = evaluateSunsetColorPalette(journey01, blueMix01);
    this.lastRimRgb = palette.rimRgb;
    this.sunRaysEl.style.color = palette.raysTint;
    this.sunHaloEl.style.background = palette.haloBackground;

    this.sunOuterRaysEl?.setAttribute?.('fill', palette.outerRays);
    this.sunOuterRaysEl?.setAttribute?.('stroke', palette.stroke);
    this.sunInnerRaysEl?.setAttribute?.('fill', palette.innerRays);
    this.sunInnerRaysEl?.setAttribute?.('stroke', palette.stroke);
    this.sunFaceEl?.setAttribute?.('fill', palette.face);
    this.sunFaceEl?.setAttribute?.('stroke', palette.stroke);
    for (let i = 0; i < this.sunCheekEls.length; i++) {
      this.sunCheekEls[i]!.setAttribute?.('fill', palette.cheek);
    }
    for (let i = 0; i < this.sunDetailEls.length; i++) {
      this.sunDetailEls[i]!.setAttribute?.('stroke', palette.stroke);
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
          'Ski through slalom gates for a 6s Golden Glow (2× points!), then deliver parcels before sundown!';
        this.summaryStripEl.classList.add('sg-hidden');
        this.primaryActionBtn.textContent = 'Hit the Slopes';
        this.restartActionBtn.classList.add('sg-hidden');
        this.menuActionBtn.classList.add('sg-hidden');
      } else if (overlayMode === 'paused') {
        this.overlayKickerEl.textContent = 'Resting by the Fire';
        this.overlayTitleEl.textContent = 'Run Paused';
        this.overlaySubEl.textContent =
          'Switch couriers, toggle mountain weather, or drop right back into your descent.';
        this.summaryStripEl.classList.remove('sg-hidden');
        this.primaryActionBtn.textContent = 'Resume Run';
        this.restartActionBtn.classList.remove('sg-hidden');
        this.menuActionBtn.classList.toggle('sg-hidden', !this.callbacks.onReturnToMenu);
      } else if (overlayMode === 'gameover') {
        this.overlayKickerEl.textContent = 'Sundown';
        this.overlayTitleEl.textContent = "Time's Up!";
        this.overlaySubEl.textContent =
          'The alpine sun slipped behind the peaks — splendid delivery run!';
        this.summaryStripEl.classList.remove('sg-hidden');
        this.primaryActionBtn.textContent = 'Ski Again';
        this.restartActionBtn.classList.add('sg-hidden');
        this.menuActionBtn.classList.add('sg-hidden');
      }
    }

    if (overlayMode === 'paused' || overlayMode === 'gameover') {
      const summaryKey = `${simState.score}|${Math.floor(simState.distanceM)}|${simState.deliveredTotal}|${simState.goldenPickupsTotal}`;
      if (summaryKey !== this.lastSummaryKey) {
        this.lastSummaryKey = summaryKey;
        this.summaryScoreEl.textContent = formatScore(simState.score);
        this.summaryDistEl.textContent = formatDistanceM(simState.distanceM);
        this.summaryDeliveredEl.textContent = `${simState.deliveredTotal}`;
        this.summaryGoldenEl.textContent = `${simState.goldenPickupsTotal}`;
      }
    }
  }

  private syncFullscreenButtonState(): void {
    const isFs = Boolean((this.ownerDoc as { fullscreenElement?: Element | null }).fullscreenElement);
    this.fullscreenBtn.dataset.active = String(isFs);
    this.setAttr(this.fullscreenBtn, 'aria-pressed', String(isFs));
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
