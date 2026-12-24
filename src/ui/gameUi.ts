import {
  CAMPAIGN_LEVEL_COUNT,
  ENDLESS_MODE_NAME,
  getAllCampaignLevels,
  getCampaignLevelDef,
} from '../content/campaignLevels';
import { getSelectableSkiers } from '../content/characters';
import type { EventBus, Unsubscribe } from '../core/eventBus';
import {
  INPUT_IGNORE_ATTR,
  isEditableKeyboardTarget,
  type TiltControlStatus,
} from '../core/input';
import { clamp, damp, lerp, smoothstep } from '../core/math';
import type { LevelTransitionState, ReadonlySimState, SimEventMap } from '../sim/contracts';
import { isChapterUnlocked } from './campaignProgress';
import {
  createBottomMessageMotionOut,
  evaluateBottomMessageMotion,
  getBottomMessageConfig,
  getTransitionMessageId,
  type BottomMessageId,
  type BottomMessageMotionConfig,
  type BottomMessageMotionOut,
} from './bottomMessageMotion';
import {
  buildControlsHelpModel,
  buildStorybookControlsCards,
  computeDaylightElapsedRatio,
  computeRatio01,
  createSunsetBarVisualState,
  createTransitionVisualsOut,
  detectDeviceInputCapabilities,
  evaluateSunsetBarVisualState,
  evaluateSunsetColorPalette,
  evaluateTransitionVisuals,
  formatCampaignGoalDisplay,
  formatChapterStampLabel,
  formatControlsHint,
  formatDeliveryScrollCallout,
  formatDistanceM,
  formatLeakCheckSummary,
  formatLevelTransitionCopy,
  formatPauseBookmarkSummary,
  formatPushOffPrompt,
  formatScore,
  formatSkierCardInfo,
  formatTiltStatusText,
  formatTrianglesCount,
  getClockUrgency,
  getSunsetHeatTier,
  type ClockUrgency,
  type DeviceInputCapabilities,
  type SunsetBarVisualState,
  type SunsetHeatTier,
} from './hudFormatting';
import {
  BOOK_WINTER_BOUGH_SVG,
  BOOKMARK_CORD_SVG,
  BOOKMARK_CORNER_SVG,
  BOOKMARK_TASSEL_SVG,
  CHAPTER_LOCK_SVG,
  COVER_BACK_FLOURISH_SVG,
  CONTROLS_KEYBOARD_SVG,
  CONTROLS_TILT_SVG,
  CONTROLS_TOUCH_SVG,
  COVER_CLASP_KEYHOLE_SVG,
  COVER_CLASP_STRAP_SVG,
  COVER_CORNER_SVG,
  COVER_SCENE_URL,
  ENDLESS_STAMP_SVG,
  HELP_HAZARDS_URL,
  HELP_MISSION_URL,
  MENU_VISTA_URL,
  OPEN_BOOK_ICON_SVG,
  SETTINGS_GEAR_SVG,
  STAMP_BAND_URLS,
  STORYBOOK_RIBBON_SVG,
  getChapterStampCropPosition,
} from './storybookArt';
import { HUD_STYLES } from './styles';
import type {
  BookOpenSource,
  GameUICallbacks,
  GameUIUpdateData,
  OverlayMode,
  ProjectedScreenPoint,
  WorldToScreenProjector,
} from './types';

const LAZY_HINT_DELAY_SEC = 8.0;
const DELIVERY_POPUP_POOL_SIZE = 4;
const DEV_UNLOCK_TAP_COUNT = 5;
const DEV_UNLOCK_TAP_MAX_GAP_MS = 800;
const COVER_OPEN_ANIM_MS = 460;
const COVER_CLOSE_ANIM_MS = 460;
const PAGE_TURN_ANIM_MS = 460;
const BOOK_EXIT_ANIM_MS = 440;
const PAUSE_EXIT_ANIM_MS = 240;
const BOOK_SWIPE_MIN_DX_PX = 56;
const BOOK_SWIPE_AXIS_RATIO = 1.35;
const BOOK_SWIPE_MAX_MS = 700;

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

const DISTANCE_PILL_ICON_SVG =
  '<svg viewBox="0 0 26 26" aria-hidden="true">' +
  '<path d="M2.8 21.5L10.4 6.5L15.4 15.2L18.4 10.6L23.4 21.5Z" fill="#5D87A3" stroke="#543620" stroke-width="1.7" stroke-linejoin="round"/>' +
  '<path d="M10.4 6.5L12.8 10.8L11 10.2L9.9 11.4L8.6 10.1L7.3 11Z" fill="#FBF6EA"/>' +
  '<path d="M18.4 10.6L20.1 14.3L18.7 13.7L17.6 14.5L16.7 13.4Z" fill="#FBF6EA"/>' +
  '<path d="M10.2 12.2C12.2 14.2 8.2 16 11.4 17.8C13.6 19 11.8 20.5 9.2 21.5" fill="none" stroke="#F2AD26" stroke-width="2" stroke-linecap="round"/>' +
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

const CTA_FLOURISH_LEFT_SVG =
  '<svg viewBox="0 0 28 24" aria-hidden="true">' +
  '<path d="M25 12H11" stroke="#F8D88E" stroke-width="1.3" stroke-linecap="round"/>' +
  '<path d="M17 12C14 7 9 5 5 7C8 11 12 13 17 12Z" fill="#F8D88E"/>' +
  '<path d="M17 12C14 17 9 19 5 17C8 13 12 11 17 12Z" fill="#E8BA66"/>' +
  '<circle cx="23" cy="12" r="2" fill="#FBEBC2"/>' +
  '</svg>';

const CTA_FLOURISH_RIGHT_SVG =
  '<svg viewBox="0 0 28 24" aria-hidden="true">' +
  '<path d="M3 12H17" stroke="#F8D88E" stroke-width="1.3" stroke-linecap="round"/>' +
  '<path d="M11 12C14 7 19 5 23 7C20 11 16 13 11 12Z" fill="#F8D88E"/>' +
  '<path d="M11 12C14 17 19 19 23 17C20 13 16 11 11 12Z" fill="#E8BA66"/>' +
  '<circle cx="5" cy="12" r="2" fill="#FBEBC2"/>' +
  '</svg>';

const PAUSE_PLAY_ICON_SVG =
  '<span class="sg-icon-pause"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="2.5" width="3.2" height="11" rx="1" fill="currentColor"/><rect x="9.3" y="2.5" width="3.2" height="11" rx="1" fill="currentColor"/></svg></span>' +
  '<span class="sg-icon-play"><svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M4.2 2.6L13 8L4.2 13.4Z"/></svg></span>';

const SOUND_MUTE_ICON_SVG =
  '<span class="sg-icon-sound-on"><svg viewBox="0 0 16 16" aria-hidden="true">' +
  '<path fill="currentColor" d="M2.2 5.6H5.2L8.9 2.6V13.4L5.2 10.4H2.2C1.7 10.4 1.4 10.1 1.4 9.6V6.4C1.4 5.9 1.7 5.6 2.2 5.6Z"/>' +
  '<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M11 5.4C12 6.2 12.5 7.1 12.5 8C12.5 8.9 12 9.8 11 10.6"/>' +
  '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M13 3.7C14.3 4.8 15 6.3 15 8C15 9.7 14.3 11.2 13 12.3"/>' +
  '</svg></span>' +
  '<span class="sg-icon-sound-off"><svg viewBox="0 0 16 16" aria-hidden="true">' +
  '<path fill="currentColor" d="M2.2 5.6H5.2L8.9 2.6V13.4L5.2 10.4H2.2C1.7 10.4 1.4 10.1 1.4 9.6V6.4C1.4 5.9 1.7 5.6 2.2 5.6Z"/>' +
  '<path fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" d="M11 5.5L14.8 10.5M14.8 5.5L11 10.5"/>' +
  '</svg></span>';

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
  private readonly capabilities: DeviceInputCapabilities;
  private readonly rootEl: HTMLDivElement;
  private readonly unsubscribers: Unsubscribe[] = [];
  private readonly skierClickHandlers: Array<{ btn: HTMLButtonElement; handler: () => void }> = [];
  private readonly chapterClickHandlers: Array<{ btn: HTMLButtonElement; handler: () => void }> = [];
  private readonly chapterButtons = new Map<number, HTMLButtonElement>();
  private coverOpenTimerId: ReturnType<typeof setTimeout> | null = null;
  private coverCloseTimerId: ReturnType<typeof setTimeout> | null = null;
  private pageTurnTimerId: ReturnType<typeof setTimeout> | null = null;
  private bookExitTimerId: ReturnType<typeof setTimeout> | null = null;
  private pauseExitTimerId: ReturnType<typeof setTimeout> | null = null;
  private shakeTimerId: ReturnType<typeof setTimeout> | null = null;
  private lastShakenChapterBtn: HTMLButtonElement | null = null;
  private shakeToggle = false;

  // Sunset Edge Reminder Vignette
  private readonly sunsetVignetteEl: HTMLDivElement;

  // Single Unified Top Carved-Wood Parchment HUD Bar (Score | Sunset Progress Bar | Pause)
  private readonly topBarEl: HTMLDivElement;
  private readonly hudBarEl: HTMLDivElement;
  private readonly scoreValueEl: HTMLSpanElement;
  private readonly barDividerEl: HTMLSpanElement;
  private readonly distanceSegEl: HTMLDivElement;
  private readonly distanceValueEl: HTMLSpanElement;
  private readonly sunsetTrackWrapEl: HTMLDivElement;
  private readonly sunsetTrackEl: HTMLDivElement;
  private readonly sunsetWarmthEl: HTMLDivElement;
  private readonly sunLaneEl: HTMLDivElement;
  private readonly sunMarkerEl: HTMLDivElement;
  private readonly sunHaloEl: HTMLSpanElement;
  private readonly sunRaysEl: HTMLSpanElement;
  private readonly sunEmblemEl: HTMLSpanElement;
  private readonly sunOuterRaysEl: SvgAttrEl | null;
  private readonly sunInnerRaysEl: SvgAttrEl | null;
  private readonly sunFaceEl: SvgAttrEl | null;
  private readonly sunCheekEls: SvgAttrEl[] = [];
  private readonly sunDetailEls: SvgAttrEl[] = [];
  private readonly muteBtn: HTMLButtonElement;
  private readonly pauseBtn: HTMLButtonElement;
  private readonly prefersReducedMotion: boolean;
  private scoreBumpToggle = false;
  private lastTrackedScore = 0;

  // Smooth continuous Sunset Progress Bar state
  private displayedSunProgress = -1;
  private displayedActiveBlend = 0;
  private sunPulsePhaseRad = 0;
  private readonly sunsetVisualScratch: SunsetBarVisualState = createSunsetBarVisualState();
  private scrubEnabled = false;
  private isScrubbingClock = false;
  private activeScrubPointerId: number | null = null;
  private snapSunProgressOnce = false;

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
  private toastShownAtMs = 0;

  // Wipeout / Airlift Banner
  private readonly wipeoutBannerEl: HTMLDivElement;
  private readonly wipeoutTitleEl: HTMLDivElement;
  private readonly wipeoutSubEl: HTMLDivElement;
  private readonly wipeoutFillEl: HTMLDivElement;
  private readonly wipeoutHeliEl: HTMLDivElement;

  // Bottom Stack: Push-Off Prompt & Goal Stage Landing Card
  private readonly bottomStackEl: HTMLDivElement;
  private readonly pushOffPromptEl: HTMLDivElement;
  private readonly goalPanelEl: HTMLDivElement;

  // Fullscreen Whiteout Frost Backdrop & Persistent Transition Card (pre-built once in constructor)
  private readonly transitionVeilEl: HTMLDivElement;
  private readonly transitionCardEl: HTMLDivElement;
  private readonly transitionKickerEl: HTMLDivElement;
  private readonly transitionDetailsEl: HTMLDivElement;
  private readonly transitionTitleEl: HTMLDivElement;
  private readonly transitionSubEl: HTMLDivElement;
  private readonly goalHeadingEl: HTMLDivElement;
  private readonly goalDetailsEl: HTMLDivElement;
  private readonly goalSubEl: HTMLDivElement;
  private readonly goalLevelScoreEl: HTMLSpanElement;
  private readonly goalTotalScoreEl: HTMLSpanElement;
  private readonly goalDeliveredEl: HTMLSpanElement;
  private readonly goalTimeLeftEl: HTMLSpanElement;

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

  // Storybook Overlay Container & Sub-screens
  private readonly overlayEl: HTMLDivElement;
  private readonly coverStageEl: HTMLDivElement;
  private readonly coverBookEl: HTMLDivElement;
  private readonly coverOpenBtn: HTMLButtonElement;
  private readonly coverBackTabBtn: HTMLButtonElement;
  private bookBoughTlEl!: HTMLSpanElement;
  private readonly bookStageEl: HTMLDivElement;
  private readonly bookExitVeilEl: HTMLDivElement;
  private readonly pauseScrimEl: HTMLDivElement;
  private readonly menuPageEl: HTMLDivElement;
  private readonly modalBannerEl: HTMLDivElement;
  private readonly overlayTitleEl: HTMLHeadingElement;
  private bannerTapCount = 0;
  private lastBannerTapMs = 0;
  private readonly overlaySubEl: HTMLParagraphElement;
  private readonly skierButtons = new Map<string, HTMLButtonElement>();
  private readonly primaryActionBtn: HTMLButtonElement;
  private readonly primaryActionLabelEl: HTMLSpanElement;
  private readonly endlessStartBtn: HTMLButtonElement;
  private readonly helpBtn: HTMLButtonElement;
  private readonly settingsBtn: HTMLButtonElement;

  // Controls & Help Book Page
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

  // Settings Popover (Sound, Steering Mode & Fullscreen)
  private readonly settingsBackdropEl: HTMLDivElement;
  private readonly settingsCloseBtn: HTMLButtonElement;
  private readonly soundRowEl: HTMLDivElement;
  private readonly soundToggleBtn: HTMLButtonElement;
  private readonly settingsTiltStatusEl: HTMLDivElement;
  private readonly steerRowEl: HTMLDivElement;
  private readonly steerSegmentEl: HTMLDivElement;
  private readonly dragModeBtn: HTMLButtonElement;
  private readonly tiltModeBtn: HTMLButtonElement;
  private readonly fullscreenRowEl: HTMLDivElement;
  private readonly fullscreenBtn: HTMLButtonElement;

  // Translucent Hanging Pause Bookmark
  private readonly bookmarkWrapEl: HTMLDivElement;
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

  // GameOver Bookmark Card (Headless Sunset Mode)
  private readonly gameoverWrapEl: HTMLDivElement;
  private readonly summaryStripEl: HTMLDivElement;
  private readonly summaryScoreEl: HTMLDivElement;
  private readonly summaryDistEl: HTMLDivElement;
  private readonly summaryDeliveredEl: HTMLDivElement;
  private readonly summaryGoldenEl: HTMLDivElement;
  private readonly gameoverRestartBtn: HTMLButtonElement;
  private readonly gameoverMenuBtn: HTMLButtonElement;

  private readonly ownerDoc: Document;
  private readonly fullscreenSupported: boolean;

  // Dirty-checking cache & rebase tracking
  private lastScoreText = '';
  private lastShowDistance = false;
  private lastDistanceText = '0 m';
  private lastGoldenActive = false;
  private lastClockEnabled: boolean | null = null;
  private lastClockHidden: boolean | null = null;
  private lastWorldGeneration = -1;
  private lastPushOffText = '';
  private lastTransitionVeilVisible = false;
  private lastTransitionTheme = '';
  private lastTransitionStage = '';
  private lastTransitionLighting: 'night' | 'day' | '' = '';
  private lastVeilDaylightQ = -1;
  private lastTransitionKind = '';
  private lastTransitionLevel = -1;
  private lastTransitionLevelName = '';
  private lastTransitionBand = '';
  private lastTransitionAttempt = -1;
  private lastTransitionScore = -1;
  private lastTransitionKicker = '';
  private lastTransitionTitle = '';
  private lastTransitionSub = '';
  private lastVeilOpacityQ = -1;
  private readonly transitionVisualsOut = createTransitionVisualsOut();
  private readonly bottomMotionScratch = createBottomMessageMotionOut();
  private readonly transitionSlot: BottomMessageSlot;
  private readonly goalSlot: BottomMessageSlot;
  private readonly pushOffSlot: BottomMessageSlot;
  private readonly hintSlot: BottomMessageSlot;
  private lastGoalLevel = -1;
  private lastGoalScore = -1;
  private lastGoalTotalScore = -1;
  private lastGoalDelivered = -1;
  private lastGoalTimeTenths = -1;
  private lastPausedCampaign: boolean | null = null;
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
  private lastTiltEnabled = false;
  private lastTiltStatus: TiltControlStatus | '' = '';
  private lastMuted: boolean | null = null;
  private lastHintText = '';
  private tiltFeedbackPending = false;
  private steerToggleVisibilityLocked = false;
  private steerToggleHidden = false;
  private lastHelpKey = '';
  private helpOpen = false;
  private helpOrigin: 'start' | 'paused' = 'start';
  private settingsOpen = false;
  private coverActivated = false;
  private closeBookActivated = false;
  private selectedChapter = 1;
  private highestUnlockedChapter = 1;
  private allChaptersUnlocked = false;
  private lastChaptersKey = '';
  private lastSelectedChapterCaption = '';
  private lastBookmarkKey = '';
  private lastBookmarkCampaign: boolean | null = null;
  private lastOverlayMode: OverlayMode | '' = '';
  private lastSelectedSkierId = '';
  private lastBannerMode: 'none' | 'wipeout' | 'airlift' = 'none';
  private lastWipeoutWidth = '';
  private lastTelemetryVisible = false;
  private lastTelemetryTextKey = '';
  private lastSummaryKey = '';
  private readonly activeBookSwipePointers = new Set<number>();
  private bookSwipePointerId: number | null = null;
  private bookSwipeStartX = 0;
  private bookSwipeStartY = 0;
  private bookSwipeStartMs = 0;
  private suppressBookClickUntilMs = 0;
  private disposed = false;

  // Bound event listeners
  private readonly onCoverActivate = (ev?: { stopPropagation?: () => void }): void => {
    ev?.stopPropagation?.();
    if (this.nowMs() < this.suppressBookClickUntilMs) return;
    this.coverOpenBtn.blur?.();
    this.triggerOpenBook('pointer');
  };
  private readonly onOverlayClickCapture = (ev?: {
    stopPropagation?: () => void;
    preventDefault?: () => void;
  }): void => {
    if (this.nowMs() < this.suppressBookClickUntilMs) {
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
    // A fresh pointer press supersedes any trailing click suppression from the previous gesture
    this.suppressBookClickUntilMs = 0;
    if (!ev || !this.isBookSwipeEnabled()) {
      this.cancelBookSwipeCandidate();
      return;
    }
    const pid = ev.pointerId ?? 0;
    if (ev.pointerType === 'mouse' && ev.button !== undefined && ev.button !== 0) {
      return;
    }
    if (isEditableKeyboardTarget(ev.target)) {
      return;
    }
    this.activeBookSwipePointers.add(pid);
    if (this.activeBookSwipePointers.size > 1) {
      // Multi-touch gesture (e.g. pinch) — cancel swipe until all fingers lift
      this.cancelBookSwipeCandidate();
      return;
    }
    if (typeof ev.clientX !== 'number' || typeof ev.clientY !== 'number') {
      return;
    }
    this.bookSwipePointerId = pid;
    this.bookSwipeStartX = ev.clientX;
    this.bookSwipeStartY = ev.clientY;
    this.bookSwipeStartMs = this.nowMs();
  };
  private readonly onBookSwipePointerMove = (ev?: {
    pointerId?: number;
    clientX?: number;
    clientY?: number;
  }): void => {
    if (!ev || this.bookSwipePointerId === null) return;
    const pid = ev.pointerId ?? 0;
    if (pid !== this.bookSwipePointerId) return;
    if (!this.isBookSwipeEnabled()) {
      this.cancelBookSwipeCandidate();
      return;
    }
    if (typeof ev.clientX !== 'number' || typeof ev.clientY !== 'number') return;
    const dx = ev.clientX - this.bookSwipeStartX;
    const dy = ev.clientY - this.bookSwipeStartY;
    // Cancel early if the user is clearly scrolling vertically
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
    const elapsedMs = this.nowMs() - this.bookSwipeStartMs;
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
      this.handleBookSwipe(dir) || (this.lastOverlayMode === 'cover' && dir === 'right');
    if (shouldSuppressClick) {
      this.suppressBookClickUntilMs = this.nowMs() + 350;
    }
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
      this.callbacks.onUiSound?.('click');
      this.setHelpOpen(false);
    } else {
      this.triggerCloseBook();
    }
  };
  private readonly onDragModeClick = (): void => {
    this.tiltFeedbackPending = false;
    this.hideToast();
    this.callbacks.onUiSound?.('click');
    this.callbacks.onSetTiltEnabled(false);
    this.dragModeBtn.blur?.();
  };
  private readonly onTiltModeClick = (): void => {
    this.tiltFeedbackPending = true;
    this.callbacks.onUiSound?.('click');
    this.callbacks.onSetTiltEnabled(true);
    this.tiltModeBtn.blur?.();
  };
  private readonly onHelpBtnClick = (): void => {
    this.helpBtn.blur?.();
    this.callbacks.onUiSound?.('click');
    this.setHelpOpen(true, 'start');
  };
  private readonly onBookmarkHelpClick = (): void => {
    this.bookmarkHelpBtn.blur?.();
    this.callbacks.onUiSound?.('click');
    this.setHelpOpen(true, 'paused');
  };
  private readonly onSettingsBtnClick = (): void => {
    this.settingsBtn.blur?.();
    this.callbacks.onUiSound?.('click');
    this.setSettingsOpen(!this.settingsOpen);
  };
  private readonly onSettingsCloseClick = (): void => {
    this.settingsCloseBtn.blur?.();
    this.callbacks.onUiSound?.('click');
    this.setSettingsOpen(false);
  };
  private readonly onMuteClick = (): void => {
    this.muteBtn.blur?.();
    this.callbacks.onToggleMute?.();
  };
  private readonly onSoundToggleClick = (): void => {
    this.soundToggleBtn.blur?.();
    this.callbacks.onToggleMute?.();
  };
  private readonly onSettingsBackdropClick = (ev?: { target?: unknown }): void => {
    if (!ev || ev.target === this.settingsBackdropEl) {
      if (this.settingsOpen) {
        this.callbacks.onUiSound?.('click');
      }
      this.setSettingsOpen(false);
    }
  };
  private readonly onDocKeyDown = (ev?: {
    key?: string;
    code?: string;
    repeat?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    target?: unknown;
    preventDefault?: () => void;
    stopPropagation?: () => void;
  }): void => {
    if (!ev || ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (isEditableKeyboardTarget(ev.target)) return;
    const key = ev.key;
    const code = ev.code;
    if (key === 'Escape') {
      if (this.settingsOpen) {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        this.callbacks.onUiSound?.('click');
        this.setSettingsOpen(false);
        return;
      }
      if (this.helpOpen) {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        this.callbacks.onUiSound?.('click');
        this.setHelpOpen(false);
        return;
      }
      if (
        this.lastOverlayMode === 'start' &&
        typeof this.callbacks.onCloseBook === 'function'
      ) {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        this.triggerCloseBook();
        return;
      }
    }
    if (
      this.lastOverlayMode === 'cover' &&
      (key === 'Enter' || key === ' ' || code === 'Enter' || code === 'Space')
    ) {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      this.triggerOpenBook('keyboard');
    }
  };
  private readonly onPauseClick = (): void => {
    this.pauseBtn.blur?.();
    this.callbacks.onTogglePause();
  };
  private readonly onPrimaryActionClick = (): void => {
    this.primaryActionBtn.blur?.();
    this.closeSubpages();
    this.callbacks.onStart(this.selectedChapter);
  };
  private readonly onEndlessStartClick = (): void => {
    this.endlessStartBtn.blur?.();
    this.closeSubpages();
    this.callbacks.onStartEndless?.();
  };
  private readonly onBookmarkResumeClick = (): void => {
    this.bookmarkResumeBtn.blur?.();
    this.closeSubpages();
    this.callbacks.onResume();
  };
  private readonly onBookmarkRestartClick = (): void => {
    this.bookmarkRestartBtn.blur?.();
    this.closeSubpages();
    if (this.lastBookmarkCampaign && typeof this.callbacks.onRetryLevel === 'function') {
      this.callbacks.onRetryLevel();
    } else {
      this.callbacks.onRestart();
    }
  };
  private readonly onGameoverRestartClick = (): void => {
    this.gameoverRestartBtn.blur?.();
    this.closeSubpages();
    this.callbacks.onRestart();
  };
  private readonly onMenuActionClick = (): void => {
    this.bookmarkMenuBtn.blur?.();
    this.gameoverMenuBtn.blur?.();
    this.closeSubpages();
    this.callbacks.onReturnToMenu?.();
  };
  private readonly onFullscreenClick = (): void => {
    this.fullscreenBtn.blur?.();
    this.callbacks.onUiSound?.('click');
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
  private readonly onSunPointerDown = (ev: unknown): void => {
    const e = ev as {
      readonly clientX?: unknown;
      readonly pointerId?: unknown;
      readonly button?: unknown;
      stopPropagation?: () => void;
      preventDefault?: () => void;
    } | undefined;
    if (!e || typeof e.clientX !== 'number') return;
    if (typeof e.button === 'number' && e.button !== 0) return;
    e.stopPropagation?.();
    e.preventDefault?.();

    const pid = typeof e.pointerId === 'number' ? e.pointerId : 0;
    this.isScrubbingClock = true;
    this.activeScrubPointerId = pid;
    this.sunsetTrackWrapEl.classList.add('sg-sunset-scrubbing');

    const capEl = this.sunsetTrackWrapEl as unknown as {
      setPointerCapture?: (pointerId: number) => void;
    };
    if (typeof capEl.setPointerCapture === 'function' && typeof e.pointerId === 'number') {
      try {
        capEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer capture errors
      }
    }

    this.applySunScrubClientX(e.clientX);
  };
  private readonly onSunPointerMove = (ev: unknown): void => {
    if (!this.isScrubbingClock) return;
    const e = ev as {
      readonly clientX?: unknown;
      readonly pointerId?: unknown;
      stopPropagation?: () => void;
    } | undefined;
    if (!e || typeof e.clientX !== 'number') return;
    const pid = typeof e.pointerId === 'number' ? e.pointerId : 0;
    if (this.activeScrubPointerId !== null && pid !== this.activeScrubPointerId) return;
    e.stopPropagation?.();
    this.applySunScrubClientX(e.clientX);
  };
  private readonly onSunPointerUp = (ev: unknown): void => {
    if (!this.isScrubbingClock) return;
    const e = ev as {
      readonly pointerId?: unknown;
      stopPropagation?: () => void;
    } | undefined;
    const pid = typeof e?.pointerId === 'number' ? e.pointerId : 0;
    if (this.activeScrubPointerId !== null && pid !== this.activeScrubPointerId) return;
    e?.stopPropagation?.();
    this.endSunScrub(typeof e?.pointerId === 'number' ? e.pointerId : undefined);
  };
  private readonly onSunTouchStopPropagation = (ev: unknown): void => {
    const e = ev as { stopPropagation?: () => void } | undefined;
    e?.stopPropagation?.();
  };
  private readonly onBannerClick = (): void => {
    if (this.disposed || typeof this.callbacks.onToggleDevMode !== 'function') return;
    const now = this.nowMs();
    if (this.bannerTapCount > 0 && now - this.lastBannerTapMs <= DEV_UNLOCK_TAP_MAX_GAP_MS) {
      this.bannerTapCount += 1;
    } else {
      this.bannerTapCount = 1;
    }
    this.lastBannerTapMs = now;
    if (this.bannerTapCount >= DEV_UNLOCK_TAP_COUNT) {
      this.bannerTapCount = 0;
      this.lastBannerTapMs = 0;
      this.callbacks.onToggleDevMode();
    }
  };

  constructor(
    mountEl: HTMLElement,
    eventBus: EventBus<SimEventMap>,
    callbacks: GameUICallbacks,
    capabilities: DeviceInputCapabilities = detectDeviceInputCapabilities(),
  ) {
    this.mountEl = mountEl;
    this.callbacks = callbacks;
    this.capabilities = capabilities;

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

    // 1. Single Unified Carved-Wood Parchment Top HUD Bar (hidden while start/pause/gameover overlay is open)
    this.topBarEl = doc.createElement('div');
    this.topBarEl.className = 'sg-topbar sg-hidden';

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

    this.sunLaneEl = doc.createElement('div');
    this.sunLaneEl.className = 'sg-sunset-sun-lane';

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
    this.sunLaneEl.appendChild(this.sunMarkerEl);
    this.sunsetTrackWrapEl.append(this.sunsetTrackEl, this.sunLaneEl);

    this.setClockScrubEnabled(typeof callbacks.onScrubClockRatio === 'function');

    this.distanceSegEl = doc.createElement('div');
    this.distanceSegEl.className = 'sg-distance-seg sg-hidden';
    this.setAttr(this.distanceSegEl, 'aria-label', 'Distance travelled');
    const distanceIcon = doc.createElement('span');
    distanceIcon.className = 'sg-distance-icon';
    distanceIcon.innerHTML = DISTANCE_PILL_ICON_SVG;
    this.distanceValueEl = doc.createElement('span');
    this.distanceValueEl.className = 'sg-distance-value';
    this.distanceValueEl.textContent = '0 m';
    this.distanceSegEl.append(distanceIcon, this.distanceValueEl);

    const hudActions = doc.createElement('div');
    hudActions.className = 'sg-hud-actions';

    this.muteBtn = doc.createElement('button');
    this.muteBtn.type = 'button';
    this.muteBtn.className = 'sg-icon-btn sg-btn-mute';
    this.muteBtn.dataset.muted = 'false';
    this.muteBtn.dataset.inputIgnore = 'true';
    this.setAttr(this.muteBtn, INPUT_IGNORE_ATTR, 'true');
    this.setAttr(this.muteBtn, 'aria-label', 'Mute sound');
    this.setAttr(this.muteBtn, 'aria-pressed', 'false');
    this.setAttr(this.muteBtn, 'title', 'Toggle Sound [M]');
    this.muteBtn.innerHTML = SOUND_MUTE_ICON_SVG;
    this.muteBtn.addEventListener('click', this.onMuteClick);

    this.pauseBtn = doc.createElement('button');
    this.pauseBtn.type = 'button';
    this.pauseBtn.className = 'sg-icon-btn sg-btn-pause';
    this.pauseBtn.dataset.paused = 'false';
    this.setAttr(this.pauseBtn, 'aria-label', 'Pause');
    this.setAttr(this.pauseBtn, 'title', 'Pause [Esc]');
    this.pauseBtn.innerHTML = PAUSE_PLAY_ICON_SVG;
    this.pauseBtn.addEventListener('click', this.onPauseClick);

    hudActions.append(this.muteBtn, this.pauseBtn);

    this.hudBarEl.append(
      flourishLeft,
      scoreSeg,
      this.barDividerEl,
      this.sunsetTrackWrapEl,
      this.distanceSegEl,
      hudActions,
      flourishRight,
    );
    this.topBarEl.append(this.hudBarEl);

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

    // Minimal rare toast pill (tilt permission/sensor warning)
    this.toastEl = doc.createElement('div');
    this.toastEl.className = 'sg-toast-pill sg-hidden';
    this.toastEl.dataset.overlay = 'true';
    this.setAttr(this.toastEl, 'role', 'status');
    this.setAttr(this.toastEl, 'aria-live', 'polite');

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

    // 3b. Bottom Stack: Push-Off Prompt & Non-blocking Goal Stage Landing Card
    this.bottomStackEl = doc.createElement('div');
    this.bottomStackEl.className = 'sg-bottom-stack';

    this.pushOffPromptEl = doc.createElement('div');
    this.pushOffPromptEl.className = 'sg-pushoff-prompt sg-hidden';
    this.setAttr(this.pushOffPromptEl, 'role', 'status');
    this.setAttr(this.pushOffPromptEl, 'aria-live', 'polite');

    this.goalPanelEl = doc.createElement('div');
    this.goalPanelEl.className = 'sg-goal-panel sg-hidden';
    this.goalPanelEl.dataset.finale = 'false';
    this.setAttr(this.goalPanelEl, 'role', 'status');
    this.setAttr(this.goalPanelEl, 'aria-live', 'polite');

    this.goalHeadingEl = doc.createElement('div');
    this.goalHeadingEl.className = 'sg-goal-heading';
    this.goalDetailsEl = doc.createElement('div');
    this.goalDetailsEl.className = 'sg-goal-details';
    this.goalSubEl = doc.createElement('div');
    this.goalSubEl.className = 'sg-goal-sub';

    const goalStatsRow = doc.createElement('div');
    goalStatsRow.className = 'sg-goal-stats';
    const addGoalStat = (label: string): HTMLSpanElement => {
      const box = doc.createElement('div');
      box.className = 'sg-goal-stat-box';
      const lbl = doc.createElement('span');
      lbl.className = 'sg-goal-stat-label';
      lbl.textContent = label;
      const val = doc.createElement('span');
      val.className = 'sg-goal-stat-val';
      val.textContent = '0';
      box.append(lbl, val);
      goalStatsRow.appendChild(box);
      return val;
    };
    this.goalLevelScoreEl = addGoalStat('Chapter Score');
    this.goalTotalScoreEl = addGoalStat('Total Score');
    this.goalDeliveredEl = addGoalStat('Delivered');
    this.goalTimeLeftEl = addGoalStat('Time Left');

    this.goalDetailsEl.append(this.goalSubEl, goalStatsRow);
    this.goalPanelEl.append(this.goalHeadingEl, this.goalDetailsEl);

    // 3c. Whiteout & Angels Transition Frost Backdrop & Persistent Bottom Card
    this.transitionVeilEl = doc.createElement('div');
    this.transitionVeilEl.className = 'sg-transition-veil sg-hidden';
    this.transitionVeilEl.dataset.theme = 'whiteout_angels';
    this.transitionVeilEl.dataset.stage = 'whiteout';
    this.transitionVeilEl.dataset.lighting = 'night';
    this.transitionVeilEl.style.opacity = '0';
    this.setAttr(this.transitionVeilEl, 'aria-hidden', 'true');

    this.transitionCardEl = doc.createElement('div');
    this.transitionCardEl.className = 'sg-transition-card sg-hidden';
    this.transitionCardEl.dataset.theme = 'whiteout_angels';
    this.transitionCardEl.dataset.stage = 'whiteout';
    this.transitionCardEl.dataset.kind = 'none';
    this.transitionCardEl.style.opacity = '0';
    this.setAttr(this.transitionCardEl, 'role', 'status');
    this.setAttr(this.transitionCardEl, 'aria-live', 'polite');
    this.setAttr(this.transitionCardEl, 'aria-hidden', 'true');

    this.transitionKickerEl = doc.createElement('div');
    this.transitionKickerEl.className = 'sg-transition-kicker';
    this.transitionDetailsEl = doc.createElement('div');
    this.transitionDetailsEl.className = 'sg-transition-details';
    this.transitionTitleEl = doc.createElement('div');
    this.transitionTitleEl.className = 'sg-transition-title';
    this.transitionSubEl = doc.createElement('div');
    this.transitionSubEl.className = 'sg-transition-sub';
    this.transitionDetailsEl.append(this.transitionTitleEl, this.transitionSubEl);
    this.transitionCardEl.append(this.transitionKickerEl, this.transitionDetailsEl);

    // 4. Lazy Onboarding Hint (kept inside bottomStackEl so lift transforms preserve centering)
    this.hintPillEl = doc.createElement('div');
    this.hintPillEl.className = 'sg-hint-pill sg-hidden';
    this.lastHintText = formatControlsHint(false);
    this.hintPillEl.textContent = this.lastHintText;
    this.bottomStackEl.append(
      this.pushOffPromptEl,
      this.goalPanelEl,
      this.transitionCardEl,
      this.hintPillEl,
    );

    this.transitionSlot = this.createBottomMessageSlot(
      this.transitionCardEl,
      this.transitionKickerEl,
      this.transitionDetailsEl,
    );
    this.goalSlot = this.createBottomMessageSlot(
      this.goalPanelEl,
      this.goalHeadingEl,
      this.goalDetailsEl,
    );
    this.pushOffSlot = this.createBottomMessageSlot(this.pushOffPromptEl, null, null);
    this.hintSlot = this.createBottomMessageSlot(this.hintPillEl, null, null);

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

    // 6. Storybook Overlay Shell (Cover / Opaque Open Book / Controls & Help / Translucent Pause Bookmark)
    this.overlayEl = doc.createElement('div');
    this.overlayEl.className = 'sg-overlay';
    this.overlayEl.dataset.mode = 'cover';
    this.overlayEl.dataset.inputIgnore = 'true';
    this.setAttr(this.overlayEl, INPUT_IGNORE_ATTR, 'true');

    // 6a. Launch Cover Stage (01_cover.jpg)
    this.coverStageEl = doc.createElement('div');
    this.coverStageEl.className = 'sg-cover-stage';

    this.coverBookEl = doc.createElement('div');
    this.coverBookEl.className = 'sg-cover-book';
    this.setAttr(this.coverBookEl, 'role', 'region');
    this.setAttr(this.coverBookEl, 'aria-label', 'Before Sunset Storybook Cover');
    this.coverBookEl.addEventListener('click', this.onCoverActivate);

    for (const posClass of [
      'sg-cover-corner-tl',
      'sg-cover-corner-tr',
      'sg-cover-corner-bl',
      'sg-cover-corner-br',
    ]) {
      const corner = doc.createElement('span');
      corner.className = `sg-cover-corner ${posClass}`;
      corner.innerHTML = COVER_CORNER_SVG;
      this.setAttr(corner, 'aria-hidden', 'true');
      this.coverBookEl.appendChild(corner);
    }

    const coverKeyhole = doc.createElement('span');
    coverKeyhole.className = 'sg-cover-clasp-keyhole';
    coverKeyhole.innerHTML = COVER_CLASP_KEYHOLE_SVG;
    this.setAttr(coverKeyhole, 'aria-hidden', 'true');
    this.coverBookEl.appendChild(coverKeyhole);

    const coverHeader = doc.createElement('div');
    coverHeader.className = 'sg-cover-header';
    const coverEyebrow = doc.createElement('div');
    coverEyebrow.className = 'sg-cover-eyebrow';
    coverEyebrow.textContent = 'An Alpine Storybook';
    const coverTitle = doc.createElement('h1');
    coverTitle.className = 'sg-cover-title';
    coverTitle.textContent = 'Before Sunset';
    const coverRibbonWrap = doc.createElement('div');
    coverRibbonWrap.className = 'sg-cover-ribbon-wrap';
    coverRibbonWrap.innerHTML = STORYBOOK_RIBBON_SVG;
    const coverSub = doc.createElement('span');
    coverSub.className = 'sg-cover-subtitle';
    coverSub.textContent = 'Tales of the Snowy Slopes';
    coverRibbonWrap.appendChild(coverSub);
    coverHeader.append(coverEyebrow, coverTitle, coverRibbonWrap);

    const coverArtFrame = doc.createElement('div');
    coverArtFrame.className = 'sg-cover-art-frame';
    const coverArtImg = doc.createElement('img');
    coverArtImg.className = 'sg-cover-art-img';
    coverArtImg.src = COVER_SCENE_URL;
    coverArtImg.alt = 'Before Sunset couriers skiing above a snowy alpine village';
    this.setAttr(coverArtImg, 'decoding', 'async');
    coverArtFrame.appendChild(coverArtImg);

    const coverStrapSeam = doc.createElement('div');
    coverStrapSeam.className = 'sg-cover-strap-seam';
    this.setAttr(coverStrapSeam, 'aria-hidden', 'true');
    const coverStrapLeft = doc.createElement('span');
    coverStrapLeft.className = 'sg-cover-strap sg-cover-strap-left';
    coverStrapLeft.innerHTML = COVER_CLASP_STRAP_SVG;
    const coverStrapRight = doc.createElement('span');
    coverStrapRight.className = 'sg-cover-strap sg-cover-strap-right';
    coverStrapRight.innerHTML = COVER_CLASP_STRAP_SVG;
    coverStrapSeam.append(coverStrapLeft, coverStrapRight);

    const coverFooter = doc.createElement('div');
    coverFooter.className = 'sg-cover-footer';
    const coverTagline = doc.createElement('div');
    coverTagline.className = 'sg-cover-tagline';
    coverTagline.textContent = 'A Storybook Alpine Adventure';
    this.coverOpenBtn = doc.createElement('button');
    this.coverOpenBtn.type = 'button';
    this.coverOpenBtn.className = 'sg-cover-open-btn';
    this.coverOpenBtn.textContent = 'Open Book to Play';
    this.coverOpenBtn.addEventListener('click', this.onCoverActivate);
    coverFooter.append(coverTagline, this.coverOpenBtn);

    this.coverBookEl.append(
      coverHeader,
      coverArtFrame,
      coverStrapSeam,
      coverFooter,
    );
    this.coverStageEl.appendChild(this.coverBookEl);

    // 6b. Opaque Open Book Stage (Main Menu & Controls/Help Pages)
    this.bookStageEl = doc.createElement('div');
    this.bookStageEl.className = 'sg-book-stage sg-hidden';

    const bookFrame = doc.createElement('div');
    bookFrame.className = 'sg-book-frame';

    const bookSpread = doc.createElement('div');
    bookSpread.className = 'sg-book-spread';

    const bookGutter = doc.createElement('div');
    bookGutter.className = 'sg-book-gutter';
    this.setAttr(bookGutter, 'aria-hidden', 'true');
    bookSpread.appendChild(bookGutter);

    for (const posClass of [
      'sg-book-bough-tl',
      'sg-book-bough-tr',
      'sg-book-bough-bl',
      'sg-book-bough-br',
    ]) {
      const bough = doc.createElement('span');
      bough.className = `sg-book-bough ${posClass}`;
      bough.innerHTML = BOOK_WINTER_BOUGH_SVG;
      this.setAttr(bough, 'aria-hidden', 'true');
      if (posClass === 'sg-book-bough-tl') {
        this.bookBoughTlEl = bough;
      }
      bookSpread.appendChild(bough);
    }

    const pageCurl = doc.createElement('div');
    pageCurl.className = 'sg-book-page-curl';
    this.setAttr(pageCurl, 'aria-hidden', 'true');
    bookSpread.appendChild(pageCurl);

    // Main Menu Page (02_main_menu.jpg)
    this.menuPageEl = doc.createElement('div');
    this.menuPageEl.className = 'sg-menu-page';

    this.modalBannerEl = doc.createElement('div');
    this.modalBannerEl.className = 'sg-modal-banner';
    if (typeof callbacks.onToggleDevMode === 'function') {
      this.modalBannerEl.addEventListener('click', this.onBannerClick);
    }
    const bannerArtWrap = doc.createElement('div');
    bannerArtWrap.className = 'sg-banner-art-wrap';
    const bannerBackdrop = doc.createElement('div');
    bannerBackdrop.className = 'sg-banner-backdrop';
    bannerBackdrop.innerHTML = STORYBOOK_RIBBON_SVG;
    this.overlayTitleEl = doc.createElement('h1');
    this.overlayTitleEl.className = 'sg-modal-title';
    this.overlayTitleEl.textContent = 'Before Sunset';
    bannerArtWrap.append(bannerBackdrop, this.overlayTitleEl);
    this.modalBannerEl.appendChild(bannerArtWrap);

    const menuColumns = doc.createElement('div');
    menuColumns.className = 'sg-menu-columns';

    // Left Page: Chapter Select (12 postage stamps) + Courier Select (4 portrait stamps)
    const menuColLeft = doc.createElement('div');
    menuColLeft.className = 'sg-menu-col-left';

    const chapterHeader = this.createSectionHeader(doc, 'Chapter Select');
    const chapterGrid = doc.createElement('div');
    chapterGrid.className = 'sg-chapter-grid';
    const decodedBands = new Set<string>();
    for (const lvl of getAllCampaignLevels()) {
      const info = formatChapterStampLabel(lvl);
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'sg-chapter-stamp';
      btn.dataset.levelNumber = String(lvl.levelNumber);
      btn.dataset.locked = String(lvl.levelNumber > 1);
      btn.dataset.selected = String(lvl.levelNumber === 1);
      this.setAttr(btn, 'aria-label', `Chapter ${info.numberText}: ${info.name}`);
      this.setAttr(btn, 'aria-pressed', String(lvl.levelNumber === 1));

      const thumb = doc.createElement('div');
      thumb.className = 'sg-chapter-thumb';
      const img = doc.createElement('img');
      img.className = 'sg-chapter-thumb-img';
      img.src = STAMP_BAND_URLS[lvl.band];
      img.alt = '';
      img.style.objectPosition = getChapterStampCropPosition(lvl.levelNumber, lvl.band);
      this.setAttr(img, 'aria-hidden', 'true');
      this.setAttr(img, 'decoding', 'sync');
      this.setAttr(img, 'loading', 'eager');
      if (!decodedBands.has(lvl.band) && typeof img.decode === 'function') {
        decodedBands.add(lvl.band);
        void img.decode().catch(() => {});
      }
      const lockEl = doc.createElement('span');
      lockEl.className = 'sg-chapter-lock';
      lockEl.innerHTML = CHAPTER_LOCK_SVG;
      this.setAttr(lockEl, 'aria-hidden', 'true');
      const numEl = doc.createElement('span');
      numEl.className = 'sg-chapter-num';
      numEl.textContent = info.numberText;
      thumb.append(img, lockEl, numEl);

      const nameEl = doc.createElement('span');
      nameEl.className = 'sg-chapter-name';
      nameEl.textContent = info.name;

      btn.append(thumb, nameEl);
      const levelNumber = lvl.levelNumber;
      const handler = (): void => {
        btn.blur?.();
        this.onChapterStampClick(levelNumber);
      };
      btn.addEventListener('click', handler);
      this.chapterClickHandlers.push({ btn, handler });
      this.chapterButtons.set(levelNumber, btn);
      chapterGrid.appendChild(btn);
    }

    const courierHeader = this.createSectionHeader(doc, 'Courier Select');
    const skierGrid = doc.createElement('div');
    skierGrid.className = 'sg-skier-grid';
    for (const skier of getSelectableSkiers()) {
      const info = formatSkierCardInfo(skier);
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'sg-skier-card';
      btn.dataset.skierId = info.id;
      btn.dataset.tier = info.skillTier.toLowerCase();

      const top = doc.createElement('div');
      top.className = 'sg-skier-top';
      const portrait = doc.createElement('span');
      portrait.className = 'sg-skier-portrait';
      portrait.dataset.variant = info.variant;
      portrait.innerHTML = info.portraitSvg;

      const heading = doc.createElement('div');
      heading.className = 'sg-skier-heading';
      const nameEl = doc.createElement('span');
      nameEl.className = 'sg-skier-name';
      nameEl.textContent = info.name;
      const tierEl = doc.createElement('span');
      tierEl.className = 'sg-skier-tier';
      tierEl.textContent = info.skillTier;
      tierEl.style.backgroundColor = info.tierColor;
      heading.append(nameEl, tierEl);
      top.append(portrait, heading);

      const taglineEl = doc.createElement('span');
      taglineEl.className = 'sg-skier-tagline';
      taglineEl.textContent = info.tagline;

      btn.append(top, taglineEl);
      const handler = (): void => {
        btn.blur?.();
        this.callbacks.onUiSound?.('click');
        this.callbacks.onSelectSkier(info.id);
      };
      btn.addEventListener('click', handler);
      this.skierClickHandlers.push({ btn, handler });
      this.skierButtons.set(info.id, btn);
      skierGrid.appendChild(btn);
    }

    menuColLeft.append(chapterHeader, chapterGrid, courierHeader, skierGrid);

    // Right Page: Alpine Vista + Selected Chapter Caption + CTAs + Utility Medallions (? & Gear)
    const menuColRight = doc.createElement('div');
    menuColRight.className = 'sg-menu-col-right';

    const vistaWrap = doc.createElement('div');
    vistaWrap.className = 'sg-menu-vista-wrap';
    const vistaImg = doc.createElement('img');
    vistaImg.className = 'sg-menu-vista-img';
    vistaImg.src = MENU_VISTA_URL;
    vistaImg.alt = 'Snowy alpine ski valley with chalet cabin and mountain peaks';
    this.setAttr(vistaImg, 'decoding', 'sync');
    this.setAttr(vistaImg, 'loading', 'eager');
    if (typeof vistaImg.decode === 'function') {
      void vistaImg.decode().catch(() => {});
    }
    vistaWrap.appendChild(vistaImg);

    this.overlaySubEl = doc.createElement('p');
    this.overlaySubEl.className = 'sg-modal-sub';
    this.overlaySubEl.textContent = 'Chapter 1 · Morning Meadow — Novice Trail';

    const actionsRow = doc.createElement('div');
    actionsRow.className = 'sg-modal-actions';
    this.primaryActionBtn = doc.createElement('button');
    this.primaryActionBtn.type = 'button';
    this.primaryActionBtn.className = 'sg-cta-btn sg-cta-primary';
    const ctaFlourishLeft = doc.createElement('span');
    ctaFlourishLeft.className = 'sg-cta-flourish sg-cta-flourish-left';
    ctaFlourishLeft.innerHTML = CTA_FLOURISH_LEFT_SVG;
    this.setAttr(ctaFlourishLeft, 'aria-hidden', 'true');
    this.primaryActionLabelEl = doc.createElement('span');
    this.primaryActionLabelEl.className = 'sg-cta-label';
    this.primaryActionLabelEl.textContent = 'Start Journey';
    const ctaFlourishRight = doc.createElement('span');
    ctaFlourishRight.className = 'sg-cta-flourish sg-cta-flourish-right';
    ctaFlourishRight.innerHTML = CTA_FLOURISH_RIGHT_SVG;
    this.setAttr(ctaFlourishRight, 'aria-hidden', 'true');
    this.primaryActionBtn.append(ctaFlourishLeft, this.primaryActionLabelEl, ctaFlourishRight);
    this.primaryActionBtn.dataset.action = 'start';
    this.primaryActionBtn.addEventListener('click', this.onPrimaryActionClick);

    this.endlessStartBtn = doc.createElement('button');
    this.endlessStartBtn.type = 'button';
    this.endlessStartBtn.className = 'sg-cta-btn sg-cta-secondary sg-cta-endless';
    this.endlessStartBtn.dataset.action = 'start-endless';
    this.endlessStartBtn.textContent = ENDLESS_MODE_NAME;
    this.endlessStartBtn.addEventListener('click', this.onEndlessStartClick);
    this.endlessStartBtn.classList.toggle('sg-hidden', !this.callbacks.onStartEndless);

    actionsRow.append(this.primaryActionBtn, this.endlessStartBtn);

    const utilityRow = doc.createElement('div');
    utilityRow.className = 'sg-menu-utilities';

    this.helpBtn = doc.createElement('button');
    this.helpBtn.type = 'button';
    this.helpBtn.className = 'sg-utility-medallion sg-help-btn sg-btn-help';
    this.helpBtn.textContent = '?';
    this.helpBtn.dataset.alert = 'false';
    this.setAttr(this.helpBtn, 'aria-label', 'Controls & Help');
    this.setAttr(this.helpBtn, 'aria-expanded', 'false');
    this.helpBtn.addEventListener('click', this.onHelpBtnClick);

    this.settingsBtn = doc.createElement('button');
    this.settingsBtn.type = 'button';
    this.settingsBtn.className = 'sg-utility-medallion sg-btn-settings';
    this.settingsBtn.innerHTML = SETTINGS_GEAR_SVG;
    this.settingsBtn.dataset.alert = 'false';
    this.setAttr(this.settingsBtn, 'aria-label', 'Settings');
    this.setAttr(this.settingsBtn, 'aria-haspopup', 'dialog');
    this.setAttr(this.settingsBtn, 'aria-expanded', 'false');
    this.settingsBtn.addEventListener('click', this.onSettingsBtnClick);

    utilityRow.append(this.helpBtn, this.settingsBtn);
    menuColRight.append(vistaWrap, this.overlaySubEl, actionsRow, utilityRow);

    menuColumns.append(menuColLeft, menuColRight);
    this.menuPageEl.append(this.modalBannerEl, menuColumns);

    // Controls & Help Page (03_controls_help.jpg)
    this.helpPageEl = doc.createElement('div');
    this.helpPageEl.className = 'sg-help-page sg-hidden';
    this.setAttr(this.helpPageEl, 'role', 'dialog');
    this.setAttr(this.helpPageEl, 'aria-label', 'Controls & Rules');

    const helpBanner = doc.createElement('div');
    helpBanner.className = 'sg-help-banner-wrap';
    const helpTitle = doc.createElement('h2');
    helpTitle.className = 'sg-help-page-title';
    helpTitle.textContent = 'How to Deliver Gifts';
    const helpSub = doc.createElement('div');
    helpSub.className = 'sg-help-page-sub';
    helpSub.textContent = 'Controls & Rules';
    helpBanner.append(helpTitle, helpSub);

    this.helpStatusEl = doc.createElement('div');
    this.helpStatusEl.className = 'sg-help-status sg-hidden';
    this.helpStatusEl.dataset.tone = '';
    this.setAttr(this.helpStatusEl, 'aria-live', 'polite');

    const helpPanels = doc.createElement('div');
    helpPanels.className = 'sg-help-panels';

    // Column 1: The Controls
    const controlsPanel = doc.createElement('div');
    controlsPanel.className = 'sg-help-panel sg-help-panel-controls';
    const controlsRibbon = doc.createElement('div');
    controlsRibbon.className = 'sg-help-panel-ribbon';
    controlsRibbon.textContent = 'The Controls';
    const controlsContent = doc.createElement('div');
    controlsContent.className = 'sg-help-panel-content';

    this.helpPrimaryGroupEl = doc.createElement('div');
    this.helpPrimaryGroupEl.className = 'sg-help-group';
    this.helpPrimaryDiagramEl = doc.createElement('div');
    this.helpPrimaryDiagramEl.className = 'sg-help-diagram';
    const pText = doc.createElement('div');
    pText.className = 'sg-help-group-text';
    this.helpPrimaryHeadingEl = doc.createElement('div');
    this.helpPrimaryHeadingEl.className = 'sg-help-heading';
    this.helpPrimaryBodyEl = doc.createElement('div');
    this.helpPrimaryBodyEl.className = 'sg-help-lines';
    pText.append(this.helpPrimaryHeadingEl, this.helpPrimaryBodyEl);
    this.helpPrimaryGroupEl.append(this.helpPrimaryDiagramEl, pText);

    this.helpSecondaryGroupEl = doc.createElement('div');
    this.helpSecondaryGroupEl.className = 'sg-help-group sg-hidden';
    this.helpSecondaryDiagramEl = doc.createElement('div');
    this.helpSecondaryDiagramEl.className = 'sg-help-diagram';
    const sText = doc.createElement('div');
    sText.className = 'sg-help-group-text';
    this.helpSecondaryHeadingEl = doc.createElement('div');
    this.helpSecondaryHeadingEl.className = 'sg-help-heading';
    this.helpSecondaryBodyEl = doc.createElement('div');
    this.helpSecondaryBodyEl.className = 'sg-help-lines';
    sText.append(this.helpSecondaryHeadingEl, this.helpSecondaryBodyEl);
    this.helpSecondaryGroupEl.append(this.helpSecondaryDiagramEl, sText);

    controlsContent.append(this.helpPrimaryGroupEl, this.helpSecondaryGroupEl);
    controlsPanel.append(controlsRibbon, controlsContent);

    // Column 2: Your Mission
    const missionPanel = doc.createElement('div');
    missionPanel.className = 'sg-help-panel';
    const missionRibbon = doc.createElement('div');
    missionRibbon.className = 'sg-help-panel-ribbon';
    missionRibbon.textContent = 'Your Mission';
    const missionContent = doc.createElement('div');
    missionContent.className = 'sg-help-panel-content';
    const missionArtWrap = doc.createElement('div');
    missionArtWrap.className = 'sg-help-art-wrap';
    const missionImg = doc.createElement('img');
    missionImg.className = 'sg-help-art-img';
    missionImg.src = HELP_MISSION_URL;
    missionImg.alt = 'Courier delivering gifts past a slalom gate to village children';
    this.setAttr(missionImg, 'decoding', 'sync');
    this.setAttr(missionImg, 'loading', 'eager');
    if (typeof missionImg.decode === 'function') {
      void missionImg.decode().catch(() => {});
    }
    missionArtWrap.appendChild(missionImg);
    const missionCopy = doc.createElement('div');
    missionCopy.className = 'sg-help-panel-copy';
    missionCopy.innerHTML =
      '<p><strong>Deliver Gifts:</strong> Carve through glowing delivery zones to toss parcels to waiting children and restore daylight.</p>' +
      '<p><strong>Slalom Gates:</strong> Ski through gates for a 6s Golden Glow (2× points)!</p>';
    missionContent.append(missionArtWrap, missionCopy);
    missionPanel.append(missionRibbon, missionContent);

    // Column 3: Beware the Slopes!
    const hazardsPanel = doc.createElement('div');
    hazardsPanel.className = 'sg-help-panel';
    const hazardsRibbon = doc.createElement('div');
    hazardsRibbon.className = 'sg-help-panel-ribbon';
    hazardsRibbon.textContent = 'Beware the Slopes!';
    const hazardsContent = doc.createElement('div');
    hazardsContent.className = 'sg-help-panel-content';
    const hazardsArtWrap = doc.createElement('div');
    hazardsArtWrap.className = 'sg-help-art-wrap';
    const hazardsImg = doc.createElement('img');
    hazardsImg.className = 'sg-help-art-img';
    hazardsImg.src = HELP_HAZARDS_URL;
    hazardsImg.alt = 'Alpine boulders, pine trees, icy patch, patrolling bear, and blizzard';
    this.setAttr(hazardsImg, 'decoding', 'sync');
    this.setAttr(hazardsImg, 'loading', 'eager');
    if (typeof hazardsImg.decode === 'function') {
      void hazardsImg.decode().catch(() => {});
    }
    hazardsArtWrap.appendChild(hazardsImg);
    const hazardsCopy = doc.createElement('div');
    hazardsCopy.className = 'sg-help-panel-copy';
    hazardsCopy.innerHTML =
      '<p><strong>Avoid Hazards:</strong> Watch for boulders, pine trees, cabins, icy patches, and patrolling bears.</p>' +
      '<p><strong>Storms:</strong> Blizzards narrow visibility — stay sharp before night falls!</p>';
    hazardsContent.append(hazardsArtWrap, hazardsCopy);
    hazardsPanel.append(hazardsRibbon, hazardsContent);

    helpPanels.append(controlsPanel, missionPanel, hazardsPanel);

    const challengeRibbon = doc.createElement('div');
    challengeRibbon.className = 'sg-help-challenge-ribbon';
    challengeRibbon.textContent =
      'Challenge: Deliver gifts across all 12 chapters before sundown!';

    this.helpPageEl.append(
      helpBanner,
      this.helpStatusEl,
      helpPanels,
      challengeRibbon,
    );

    this.coverBackTabBtn = doc.createElement('button');
    this.coverBackTabBtn.type = 'button';
    this.coverBackTabBtn.className = 'sg-cover-back-tab sg-btn-cover sg-hidden';
    this.setAttr(this.coverBackTabBtn, 'aria-label', 'Return to Cover');
    this.setAttr(this.coverBackTabBtn, 'title', 'Return to Cover [Esc]');
    const coverBackIcon = doc.createElement('span');
    coverBackIcon.className = 'sg-cover-back-icon';
    coverBackIcon.innerHTML = COVER_BACK_FLOURISH_SVG;
    this.setAttr(coverBackIcon, 'aria-hidden', 'true');
    this.coverBackTabBtn.appendChild(coverBackIcon);
    this.coverBackTabBtn.addEventListener('click', this.onCoverBackClick);

    bookSpread.append(
      this.menuPageEl,
      this.helpPageEl,
      this.coverBackTabBtn,
    );
    bookFrame.appendChild(bookSpread);
    this.bookStageEl.appendChild(bookFrame);

    // 6c. Settings Popover (Steering Mode & Fullscreen)
    this.settingsBackdropEl = doc.createElement('div');
    this.settingsBackdropEl.className = 'sg-settings-backdrop sg-hidden';
    this.settingsBackdropEl.dataset.inputIgnore = 'true';
    this.setAttr(this.settingsBackdropEl, INPUT_IGNORE_ATTR, 'true');
    this.settingsBackdropEl.addEventListener('click', this.onSettingsBackdropClick as EventListener);

    const settingsModal = doc.createElement('div');
    settingsModal.className = 'sg-settings-modal';
    this.setAttr(settingsModal, 'role', 'dialog');
    this.setAttr(settingsModal, 'aria-modal', 'true');
    this.setAttr(settingsModal, 'aria-label', 'Settings');

    const settingsHeader = doc.createElement('div');
    settingsHeader.className = 'sg-settings-header';
    const settingsTitle = doc.createElement('h2');
    settingsTitle.className = 'sg-settings-title';
    settingsTitle.textContent = 'Settings';
    this.settingsCloseBtn = doc.createElement('button');
    this.settingsCloseBtn.type = 'button';
    this.settingsCloseBtn.className = 'sg-settings-close';
    this.settingsCloseBtn.textContent = '×';
    this.setAttr(this.settingsCloseBtn, 'aria-label', 'Close settings');
    this.settingsCloseBtn.addEventListener('click', this.onSettingsCloseClick);
    settingsHeader.append(settingsTitle, this.settingsCloseBtn);

    this.soundRowEl = doc.createElement('div');
    this.soundRowEl.className = 'sg-settings-row sg-settings-sound-row';
    const soundLabel = doc.createElement('span');
    soundLabel.className = 'sg-settings-label';
    soundLabel.textContent = 'Sound';
    this.soundToggleBtn = doc.createElement('button');
    this.soundToggleBtn.type = 'button';
    this.soundToggleBtn.className = 'sg-help-fs-btn sg-btn-sound-toggle';
    this.soundToggleBtn.textContent = 'On';
    this.soundToggleBtn.dataset.muted = 'false';
    this.soundToggleBtn.dataset.active = 'true';
    this.setAttr(this.soundToggleBtn, 'aria-pressed', 'true');
    this.setAttr(this.soundToggleBtn, 'aria-label', 'Toggle sound');
    this.soundToggleBtn.addEventListener('click', this.onSoundToggleClick);
    this.soundRowEl.append(soundLabel, this.soundToggleBtn);

    this.steerRowEl = doc.createElement('div');
    this.steerRowEl.className = 'sg-settings-row';
    const steerLabel = doc.createElement('span');
    steerLabel.className = 'sg-settings-label';
    steerLabel.textContent = 'Steering Mode';
    this.steerSegmentEl = doc.createElement('div');
    this.steerSegmentEl.className = 'sg-steer-segment';

    this.dragModeBtn = doc.createElement('button');
    this.dragModeBtn.type = 'button';
    this.dragModeBtn.className = 'sg-steer-btn sg-btn-steer-drag';
    this.dragModeBtn.dataset.active = 'true';
    this.setAttr(this.dragModeBtn, 'aria-pressed', 'true');
    this.dragModeBtn.textContent = 'Standard';
    this.dragModeBtn.addEventListener('click', this.onDragModeClick);

    this.tiltModeBtn = doc.createElement('button');
    this.tiltModeBtn.type = 'button';
    this.tiltModeBtn.className = 'sg-steer-btn sg-btn-steer-tilt';
    this.tiltModeBtn.dataset.active = 'false';
    this.setAttr(this.tiltModeBtn, 'aria-pressed', 'false');
    this.tiltModeBtn.textContent = 'Tilt';
    this.tiltModeBtn.addEventListener('click', this.onTiltModeClick);

    this.steerSegmentEl.append(this.dragModeBtn, this.tiltModeBtn);
    this.settingsTiltStatusEl = doc.createElement('div');
    this.settingsTiltStatusEl.className = 'sg-settings-tilt-status sg-hidden';
    this.settingsTiltStatusEl.dataset.tone = '';
    this.setAttr(this.settingsTiltStatusEl, 'aria-live', 'polite');

    if (this.capabilities.definitivelyNoTilt) {
      this.steerToggleHidden = true;
      this.steerSegmentEl.classList.add('sg-hidden');
      this.steerRowEl.classList.add('sg-hidden');
    }
    this.steerRowEl.append(steerLabel, this.steerSegmentEl, this.settingsTiltStatusEl);

    this.fullscreenRowEl = doc.createElement('div');
    this.fullscreenRowEl.className = 'sg-settings-row';
    const fsLabel = doc.createElement('span');
    fsLabel.className = 'sg-settings-label';
    fsLabel.textContent = 'Display';
    this.fullscreenBtn = doc.createElement('button');
    this.fullscreenBtn.type = 'button';
    this.fullscreenBtn.className = 'sg-help-fs-btn sg-btn-fullscreen';
    this.fullscreenBtn.textContent = 'Fullscreen';
    this.fullscreenBtn.dataset.active = 'false';
    this.setAttr(this.fullscreenBtn, 'aria-pressed', 'false');
    this.fullscreenBtn.addEventListener('click', this.onFullscreenClick);
    if (!this.fullscreenSupported) {
      this.fullscreenBtn.classList.add('sg-hidden');
      this.fullscreenRowEl.classList.add('sg-hidden');
    } else if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('fullscreenchange', this.onFullscreenChange);
      this.syncFullscreenButtonState();
    }
    this.fullscreenRowEl.append(fsLabel, this.fullscreenBtn);

    settingsModal.append(settingsHeader, this.soundRowEl, this.steerRowEl, this.fullscreenRowEl);
    this.settingsBackdropEl.appendChild(settingsModal);

    // 6d. Non-blocking Book Exit Turn Veil (shown briefly when launching into gameplay)
    this.bookExitVeilEl = doc.createElement('div');
    this.bookExitVeilEl.className = 'sg-book-exit-veil sg-hidden';
    this.setAttr(this.bookExitVeilEl, 'aria-hidden', 'true');

    // 6e. Frosted Pause Scrim & Translucent Hanging Pause Bookmark (04_pause_bookmark.jpg)
    this.pauseScrimEl = doc.createElement('div');
    this.pauseScrimEl.className = 'sg-pause-scrim sg-hidden';
    this.setAttr(this.pauseScrimEl, 'aria-hidden', 'true');

    this.bookmarkWrapEl = doc.createElement('div');
    this.bookmarkWrapEl.className = 'sg-bookmark-wrap sg-pause-bookmark-wrap sg-hidden';
    this.bookmarkWrapEl.dataset.inputIgnore = 'true';
    this.setAttr(this.bookmarkWrapEl, INPUT_IGNORE_ATTR, 'true');

    const bmCord = doc.createElement('div');
    bmCord.className = 'sg-bookmark-cord';
    bmCord.innerHTML = BOOKMARK_CORD_SVG;
    this.setAttr(bmCord, 'aria-hidden', 'true');

    const bmBody = doc.createElement('div');
    bmBody.className = 'sg-bookmark';
    this.setAttr(bmBody, 'role', 'dialog');
    this.setAttr(bmBody, 'aria-label', 'Journey Paused');

    for (const posClass of [
      'sg-bookmark-corner-tl',
      'sg-bookmark-corner-tr',
      'sg-bookmark-corner-bl',
      'sg-bookmark-corner-br',
    ]) {
      const c = doc.createElement('span');
      c.className = `sg-bookmark-corner ${posClass}`;
      c.innerHTML = BOOKMARK_CORNER_SVG;
      this.setAttr(c, 'aria-hidden', 'true');
      bmBody.appendChild(c);
    }

    const bmHeader = doc.createElement('div');
    bmHeader.className = 'sg-bookmark-header';
    const bmStamp = doc.createElement('div');
    bmStamp.className = 'sg-bookmark-stamp';
    this.bookmarkStampImgEl = doc.createElement('img');
    this.bookmarkStampImgEl.className = 'sg-bookmark-stamp-img';
    this.bookmarkStampImgEl.src = STAMP_BAND_URLS.badger;
    this.bookmarkStampImgEl.alt = '';
    this.setAttr(this.bookmarkStampImgEl, 'aria-hidden', 'true');
    this.bookmarkStampEndlessEl = doc.createElement('div');
    this.bookmarkStampEndlessEl.className = 'sg-bookmark-stamp-endless sg-hidden';
    this.bookmarkStampEndlessEl.innerHTML = ENDLESS_STAMP_SVG;
    this.setAttr(this.bookmarkStampEndlessEl, 'aria-hidden', 'true');
    bmStamp.append(this.bookmarkStampImgEl, this.bookmarkStampEndlessEl);

    const bmMeta = doc.createElement('div');
    bmMeta.className = 'sg-bookmark-meta';
    this.bookmarkChapterEl = doc.createElement('div');
    this.bookmarkChapterEl.className = 'sg-bookmark-chapter';
    this.bookmarkChapterEl.textContent = 'Chapter 1';
    this.bookmarkChapterNameEl = doc.createElement('div');
    this.bookmarkChapterNameEl.className = 'sg-bookmark-chapter-name';
    this.bookmarkChapterNameEl.textContent = 'Morning Meadow';
    this.bookmarkStat1El = doc.createElement('div');
    this.bookmarkStat1El.className = 'sg-bookmark-stat';
    this.bookmarkStat1El.textContent = 'Score: 0';
    this.bookmarkStat2El = doc.createElement('div');
    this.bookmarkStat2El.className = 'sg-bookmark-stat';
    this.bookmarkStat2El.textContent = 'Delivered: 0';
    bmMeta.append(
      this.bookmarkChapterEl,
      this.bookmarkChapterNameEl,
      this.bookmarkStat1El,
      this.bookmarkStat2El,
    );
    bmHeader.append(bmStamp, bmMeta);

    const bmRibbon = doc.createElement('div');
    bmRibbon.className = 'sg-bookmark-ribbon';
    bmRibbon.innerHTML = STORYBOOK_RIBBON_SVG;
    const bmTitle = doc.createElement('h2');
    bmTitle.className = 'sg-bookmark-title';
    bmTitle.textContent = 'Journey Paused';
    bmRibbon.appendChild(bmTitle);

    const bmActions = doc.createElement('div');
    bmActions.className = 'sg-bookmark-actions';

    this.bookmarkResumeBtn = doc.createElement('button');
    this.bookmarkResumeBtn.type = 'button';
    this.bookmarkResumeBtn.className = 'sg-bookmark-resume';
    this.bookmarkResumeBtn.dataset.action = 'resume';
    this.bookmarkResumeBtn.textContent = 'Resume Run';
    this.bookmarkResumeBtn.addEventListener('click', this.onBookmarkResumeClick);

    this.bookmarkRestartBtn = doc.createElement('button');
    this.bookmarkRestartBtn.type = 'button';
    this.bookmarkRestartBtn.className = 'sg-bookmark-btn sg-bookmark-btn-wood sg-bookmark-restart';
    this.bookmarkRestartBtn.dataset.action = 'retry-level';
    this.bookmarkRestartLabelEl = doc.createElement('span');
    this.bookmarkRestartLabelEl.textContent = 'Restart Chapter';
    this.bookmarkRestartBtn.appendChild(this.bookmarkRestartLabelEl);
    this.bookmarkRestartBtn.addEventListener('click', this.onBookmarkRestartClick);

    this.bookmarkHelpBtn = doc.createElement('button');
    this.bookmarkHelpBtn.type = 'button';
    this.bookmarkHelpBtn.className = 'sg-bookmark-btn sg-bookmark-help';
    this.bookmarkHelpBtn.dataset.action = 'help';
    this.setAttr(this.bookmarkHelpBtn, 'aria-expanded', 'false');
    const bmHelpLabel = doc.createElement('span');
    bmHelpLabel.textContent = 'Controls & Help';
    const bmHelpQ = doc.createElement('span');
    bmHelpQ.className = 'sg-bookmark-q-badge';
    bmHelpQ.textContent = '?';
    this.setAttr(bmHelpQ, 'aria-hidden', 'true');
    this.bookmarkHelpBtn.append(bmHelpLabel, bmHelpQ);
    this.bookmarkHelpBtn.addEventListener('click', this.onBookmarkHelpClick);

    this.bookmarkMenuBtn = doc.createElement('button');
    this.bookmarkMenuBtn.type = 'button';
    this.bookmarkMenuBtn.className = 'sg-bookmark-btn sg-bookmark-menu';
    this.bookmarkMenuBtn.dataset.action = 'menu';
    const bmMenuIcon = doc.createElement('span');
    bmMenuIcon.className = 'sg-bookmark-btn-icon';
    bmMenuIcon.innerHTML = OPEN_BOOK_ICON_SVG;
    this.setAttr(bmMenuIcon, 'aria-hidden', 'true');
    const bmMenuLabel = doc.createElement('span');
    bmMenuLabel.textContent = 'Return to Main Menu';
    this.bookmarkMenuBtn.append(bmMenuIcon, bmMenuLabel);
    this.bookmarkMenuBtn.addEventListener('click', this.onMenuActionClick);
    this.bookmarkMenuBtn.classList.toggle('sg-hidden', !this.callbacks.onReturnToMenu);

    bmActions.append(
      this.bookmarkResumeBtn,
      this.bookmarkRestartBtn,
      this.bookmarkHelpBtn,
      this.bookmarkMenuBtn,
    );

    bmBody.append(bmHeader, bmRibbon, bmActions);

    const bmTassel = doc.createElement('div');
    bmTassel.className = 'sg-bookmark-tassel';
    bmTassel.innerHTML = BOOKMARK_TASSEL_SVG;
    this.setAttr(bmTassel, 'aria-hidden', 'true');

    this.bookmarkWrapEl.append(bmCord, bmBody, bmTassel);

    // 6f. GameOver Bookmark Card (Headless Sunset Mode)
    this.gameoverWrapEl = doc.createElement('div');
    this.gameoverWrapEl.className = 'sg-bookmark-wrap sg-gameover-wrap sg-hidden';

    const goCord = doc.createElement('div');
    goCord.className = 'sg-bookmark-cord';
    goCord.innerHTML = BOOKMARK_CORD_SVG;
    this.setAttr(goCord, 'aria-hidden', 'true');

    const goBody = doc.createElement('div');
    goBody.className = 'sg-bookmark sg-gameover-bookmark';
    this.setAttr(goBody, 'role', 'dialog');
    this.setAttr(goBody, 'aria-label', "Time's Up");

    for (const posClass of [
      'sg-bookmark-corner-tl',
      'sg-bookmark-corner-tr',
      'sg-bookmark-corner-bl',
      'sg-bookmark-corner-br',
    ]) {
      const c = doc.createElement('span');
      c.className = `sg-bookmark-corner ${posClass}`;
      c.innerHTML = BOOKMARK_CORNER_SVG;
      this.setAttr(c, 'aria-hidden', 'true');
      goBody.appendChild(c);
    }

    const goRibbon = doc.createElement('div');
    goRibbon.className = 'sg-bookmark-ribbon';
    goRibbon.innerHTML = STORYBOOK_RIBBON_SVG;
    const goTitle = doc.createElement('h2');
    goTitle.className = 'sg-bookmark-title';
    goTitle.textContent = "Time's Up!";
    goRibbon.appendChild(goTitle);

    const goSub = doc.createElement('p');
    goSub.className = 'sg-gameover-sub';
    goSub.textContent = 'The alpine sun slipped behind the peaks — splendid delivery run!';

    this.summaryStripEl = doc.createElement('div');
    this.summaryStripEl.className = 'sg-summary-strip';
    this.summaryScoreEl = this.addSummaryBox(doc, this.summaryStripEl, 'Score');
    this.summaryDistEl = this.addSummaryBox(doc, this.summaryStripEl, 'Distance');
    this.summaryDeliveredEl = this.addSummaryBox(doc, this.summaryStripEl, 'Delivered');
    this.summaryGoldenEl = this.addSummaryBox(doc, this.summaryStripEl, 'Golden Gifts');

    const goActions = doc.createElement('div');
    goActions.className = 'sg-bookmark-actions';
    this.gameoverRestartBtn = doc.createElement('button');
    this.gameoverRestartBtn.type = 'button';
    this.gameoverRestartBtn.className = 'sg-bookmark-resume sg-gameover-restart';
    this.gameoverRestartBtn.dataset.action = 'restart';
    this.gameoverRestartBtn.textContent = 'Ski Again';
    this.gameoverRestartBtn.addEventListener('click', this.onGameoverRestartClick);

    this.gameoverMenuBtn = doc.createElement('button');
    this.gameoverMenuBtn.type = 'button';
    this.gameoverMenuBtn.className = 'sg-bookmark-btn sg-gameover-menu';
    this.gameoverMenuBtn.dataset.action = 'menu';
    const goMenuIcon = doc.createElement('span');
    goMenuIcon.className = 'sg-bookmark-btn-icon';
    goMenuIcon.innerHTML = OPEN_BOOK_ICON_SVG;
    this.setAttr(goMenuIcon, 'aria-hidden', 'true');
    const goMenuLabel = doc.createElement('span');
    goMenuLabel.textContent = 'Return to Main Menu';
    this.gameoverMenuBtn.append(goMenuIcon, goMenuLabel);
    this.gameoverMenuBtn.addEventListener('click', this.onMenuActionClick);
    this.gameoverMenuBtn.classList.toggle('sg-hidden', !this.callbacks.onReturnToMenu);

    goActions.append(this.gameoverRestartBtn, this.gameoverMenuBtn);
    goBody.append(goRibbon, goSub, this.summaryStripEl, goActions);

    const goTassel = doc.createElement('div');
    goTassel.className = 'sg-bookmark-tassel';
    goTassel.innerHTML = BOOKMARK_TASSEL_SVG;
    this.setAttr(goTassel, 'aria-hidden', 'true');

    this.gameoverWrapEl.append(goCord, goBody, goTassel);

    if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('keydown', this.onDocKeyDown as EventListener);
    }

    if (typeof this.overlayEl.addEventListener === 'function') {
      this.overlayEl.addEventListener(
        'pointerdown',
        this.onBookSwipePointerDown as EventListener,
      );
      this.overlayEl.addEventListener(
        'pointermove',
        this.onBookSwipePointerMove as EventListener,
      );
      this.overlayEl.addEventListener(
        'pointerup',
        this.onBookSwipePointerUp as EventListener,
      );
      this.overlayEl.addEventListener(
        'pointercancel',
        this.onBookSwipePointerCancel as EventListener,
      );
      this.overlayEl.addEventListener(
        'click',
        this.onOverlayClickCapture as EventListener,
        true,
      );
    }

    this.overlayEl.append(
      this.bookStageEl,
      this.coverStageEl,
      this.gameoverWrapEl,
    );

    this.rootEl.append(
      this.sunsetVignetteEl,
      this.worldPopupsEl,
      this.topBarEl,
      this.wipeoutBannerEl,
      this.transitionVeilEl,
      this.bottomStackEl,
      this.telemetryEl,
      this.pauseScrimEl,
      this.overlayEl,
      this.bookmarkWrapEl,
      this.bookExitVeilEl,
      this.settingsBackdropEl,
      this.toastEl,
    );
    this.mountEl.appendChild(this.rootEl);

    this.syncControlsHelp(false, false, 'inactive');
    this.syncChapterStamps();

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

  /**
   * Dismisses Help or Settings if currently open (returning true so Escape/togglePause
   * returns cleanly to Main Menu or Pause Bookmark instead of resuming gameplay).
   */
  dismissSubpageIfOpen(): boolean {
    if (this.settingsOpen) {
      this.setSettingsOpen(false);
      return true;
    }
    if (this.helpOpen) {
      this.setHelpOpen(false);
      return true;
    }
    return false;
  }

  resetRunState(): void {
    this.bannerTapCount = 0;
    this.lastBannerTapMs = 0;
    this.resetTransientRunVisuals(-1, 0);
    this.hideToast();
    this.tiltFeedbackPending = false;
  }

  private resetTransientRunVisuals(
    worldGeneration: number,
    initialScore: number,
    rebase?: ReadonlySimState['rebase'],
    preserveTransition = false,
  ): void {
    this.lastWorldGeneration = worldGeneration;
    this.activePlaySec = 0;
    this.lastTrackedScore = initialScore;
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
    this.isScrubbingClock = false;
    this.activeScrubPointerId = null;
    this.snapSunProgressOnce = false;
    this.sunsetTrackWrapEl.classList.remove('sg-sunset-scrubbing');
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

    this.lastPushOffText = '';
    this.resetBottomMessageSlot(this.pushOffSlot);
    this.lastGoalLevel = -1;
    this.lastGoalScore = -1;
    this.lastGoalTotalScore = -1;
    this.lastGoalDelivered = -1;
    this.lastGoalTimeTenths = -1;
    this.resetBottomMessageSlot(this.goalSlot);
    this.goalPanelEl.dataset.finale = 'false';
    this.resetBottomMessageSlot(this.hintSlot);
    if (!preserveTransition) {
      this.resetTransitionOverlay();
    }

    this.lastRebaseCount = rebase ? rebase.rebaseCount : 0;
    this.lastOriginOffsetX = rebase ? rebase.offsetX : 0;
    this.lastOriginOffsetY = rebase ? rebase.offsetY : 0;
    this.lastOriginOffsetZ = rebase ? rebase.offsetZ : 0;
    this.deliveryCursor = 0;
    for (let i = 0; i < this.deliverySlots.length; i++) {
      const slot = this.deliverySlots[i]!;
      slot.active = false;
      slot.hasProjected = false;
      slot.el.style.opacity = '0';
      slot.el.classList.add('sg-hidden');
    }
  }

  update(data: GameUIUpdateData, frameDtSec: number): void {
    if (this.disposed) return;

    const {
      simState,
      overlayMode,
      hasSteered,
      telemetryVisible,
      tiltEnabled,
      tiltStatus,
      projectWorldToScreen,
    } = data;
    const dt = Number.isFinite(frameDtSec) && frameDtSec > 0 ? frameDtSec : 0;

    if (this.lastWorldGeneration < 0) {
      this.lastWorldGeneration = simState.worldGeneration;
    } else if (simState.worldGeneration !== this.lastWorldGeneration) {
      this.resetTransientRunVisuals(
        simState.worldGeneration,
        simState.score,
        simState.rebase,
        Boolean(simState.campaign.transition.active),
      );
    }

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
    const showDistance = !clockEnabled && simState.gameMode === 'endless';
    const showDivider = clockEnabled || showDistance;
    if (clockEnabled !== this.lastClockEnabled || showDistance !== this.lastShowDistance) {
      this.lastClockEnabled = clockEnabled;
      this.lastShowDistance = showDistance;
      this.barDividerEl.classList.toggle('sg-hidden', !showDivider);
      this.sunsetTrackWrapEl.classList.toggle('sg-hidden', !clockEnabled);
      this.distanceSegEl.classList.toggle('sg-hidden', !showDistance);
    }
    if (showDistance) {
      const distText = formatDistanceM(simState.distanceM);
      if (distText !== this.lastDistanceText) {
        this.lastDistanceText = distText;
        this.distanceValueEl.textContent = distText;
      }
    }
    const clockHidden = !clockEnabled;
    if (clockHidden !== this.lastClockHidden) {
      this.lastClockHidden = clockHidden;
      this.hudBarEl.dataset.clockHidden = String(clockHidden);
    }

    const campaign = simState.campaign;
    const inGoalStage = Boolean(campaign.active && campaign.inGoalStage);

    if (clockEnabled) {
      const targetElapsed = computeDaylightElapsedRatio(simState.timeRemainingSec, simState.maxTimeSec);
      const isActive = overlayMode === 'playing' && !simState.paused && !inGoalStage;

      if (this.displayedSunProgress < 0 || this.isScrubbingClock || this.snapSunProgressOnce) {
        this.displayedSunProgress = targetElapsed;
        this.snapSunProgressOnce = false;
      } else if (!simState.paused && !inGoalStage && dt > 0) {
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

    // 3. Sound Mute & Steering Mode / Tilt Status
    const muted = Boolean(data.muted);
    if (muted !== this.lastMuted) {
      this.lastMuted = muted;
      const mutedStr = String(muted);
      const soundOnStr = String(!muted);
      const muteLabel = muted ? 'Unmute sound' : 'Mute sound';
      this.muteBtn.dataset.muted = mutedStr;
      this.setAttr(this.muteBtn, 'aria-pressed', mutedStr);
      this.setAttr(this.muteBtn, 'aria-label', muteLabel);
      this.soundToggleBtn.textContent = muted ? 'Muted' : 'On';
      this.soundToggleBtn.dataset.muted = mutedStr;
      this.soundToggleBtn.dataset.active = soundOnStr;
      this.setAttr(this.soundToggleBtn, 'aria-pressed', soundOnStr);
    }

    const overlayChanged = overlayMode !== this.lastOverlayMode;
    const lockingInitialToggle = !this.steerToggleVisibilityLocked;
    if (lockingInitialToggle) {
      this.steerToggleVisibilityLocked = true;
      if (!this.steerToggleHidden && tiltStatus === 'unsupported') {
        this.steerToggleHidden = true;
        this.steerSegmentEl.classList.add('sg-hidden');
      }
    }

    if (
      lockingInitialToggle ||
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

      const dragSelectedStr = String(!tiltSelected);
      const tiltSelectedStr = String(tiltSelected);
      this.dragModeBtn.dataset.active = dragSelectedStr;
      this.setAttr(this.dragModeBtn, 'aria-pressed', dragSelectedStr);
      this.tiltModeBtn.dataset.active = tiltSelectedStr;
      this.setAttr(this.tiltModeBtn, 'aria-pressed', tiltSelectedStr);
      this.tiltModeBtn.dataset.disabled = String(tiltUnavailable);
      this.setAttr(this.tiltModeBtn, 'aria-disabled', String(tiltUnavailable));

      this.syncControlsHelp(tiltSelected, tiltEnabled, tiltStatus);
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
        if (msg.length > 0) {
          this.showToastWarning(msg);
        }
      }
    }

    // 4. Wipeout / Helicopter Airlift Banner (suppressed behind pause/gameover or whiteout timeout)
    const bannerMode: 'none' | 'wipeout' | 'airlift' =
      overlayMode !== 'playing' ||
      (campaign.transition.active && campaign.transition.theme === 'whiteout_angels')
        ? 'none'
        : simState.skierState === 'airlift'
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

    const isActivelyPlaying = overlayMode === 'playing' && !simState.paused;
    const isPlayingOrPaused = overlayMode === 'playing' || overlayMode === 'paused';

    this.syncTransitionOverlay(campaign.transition, overlayMode, Boolean(simState.paused));

    const goalPushedOff = simState.pushOff.goalPushedOff;
    const goalLogicalActive = isPlayingOrPaused && inGoalStage && !goalPushedOff;
    const showGoalPanel = isActivelyPlaying && goalLogicalActive;
    const isFinale = campaign.levelNumber >= campaign.totalLevels;
    if (showGoalPanel) {
      const timeTenths = Math.max(0, Math.round(campaign.goalTimeRemainingSec * 10));
      if (
        campaign.levelNumber !== this.lastGoalLevel ||
        campaign.levelScore !== this.lastGoalScore ||
        simState.score !== this.lastGoalTotalScore ||
        campaign.levelDelivered !== this.lastGoalDelivered ||
        timeTenths !== this.lastGoalTimeTenths
      ) {
        this.lastGoalLevel = campaign.levelNumber;
        this.lastGoalScore = campaign.levelScore;
        this.lastGoalTotalScore = simState.score;
        this.lastGoalDelivered = campaign.levelDelivered;
        this.lastGoalTimeTenths = timeTenths;
        const info = formatCampaignGoalDisplay(campaign);
        this.goalPanelEl.dataset.finale = String(isFinale);
        this.goalHeadingEl.textContent = info.goalHeading;
        this.goalSubEl.textContent = info.goalSubtext;
        this.goalLevelScoreEl.textContent = formatScore(campaign.levelScore);
        this.goalTotalScoreEl.textContent = formatScore(simState.score);
        this.goalDeliveredEl.textContent = `${campaign.levelDelivered}`;
        this.goalTimeLeftEl.textContent = `${(timeTenths / 10).toFixed(1)}s`;
      }
    }
    this.stepTimedBottomMessage(
      this.goalSlot,
      isFinale ? 'goal_finale' : 'goal_complete',
      goalLogicalActive,
      showGoalPanel,
      dt,
    );

    const pushOffReady = simState.pushOff.ready;
    const transitionBlocksPushOff =
      campaign.transition.active &&
      campaign.transition.theme === 'whiteout_angels' &&
      (campaign.transition.phase === 'closing' ||
        campaign.transition.phase === 'hold' ||
        campaign.transition.phase === 'opening');
    const pushOffLogicalActive = isPlayingOrPaused && pushOffReady && !transitionBlocksPushOff;
    const showPushOffPrompt = isActivelyPlaying && pushOffLogicalActive;
    if (showPushOffPrompt) {
      const promptText = formatPushOffPrompt(this.capabilities, tiltEnabled, data.lastInputSource);
      if (promptText !== this.lastPushOffText) {
        this.lastPushOffText = promptText;
        this.pushOffPromptEl.textContent = promptText;
      }
    }
    this.stepTimedBottomMessage(this.pushOffSlot, 'push_off', pushOffLogicalActive, showPushOffPrompt, dt);

    // 5. Advance Pooled World-Space Pop-ups, Warnings & Lazy Hint
    const showWorldPopups = isPlayingOrPaused;
    if (showWorldPopups !== this.lastWorldPopupsVisible) {
      this.lastWorldPopupsVisible = showWorldPopups;
      this.worldPopupsEl.classList.toggle('sg-hidden', !showWorldPopups);
    }

    if (isActivelyPlaying) {
      this.activePlaySec += dt;
    }

    if (this.toastTimerSec > 0) {
      if (dt > 0) {
        this.toastTimerSec = Math.max(0, this.toastTimerSec - dt);
      } else if (this.nowMs() - this.toastShownAtMs >= 2800) {
        this.toastTimerSec = 0;
      }
      if (this.toastTimerSec === 0) {
        this.toastEl.classList.add('sg-hidden');
      }
    }

    this.stepWorldPopups(isActivelyPlaying ? dt : 0, projectWorldToScreen);

    const transitionCardLogicalActive = isPlayingOrPaused && campaign.transition.active;
    const hintLogicalActive =
      isPlayingOrPaused &&
      !goalLogicalActive &&
      !pushOffLogicalActive &&
      !transitionCardLogicalActive &&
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
    this.stepTimedBottomMessage(this.hintSlot, 'controls_hint', hintLogicalActive, hintVisible, dt);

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

  setClockScrubEnabled(enabled: boolean): void {
    if (this.disposed) return;
    const next = enabled && typeof this.callbacks.onScrubClockRatio === 'function';
    if (next === this.scrubEnabled) return;
    this.scrubEnabled = next;

    if (next) {
      this.sunsetTrackWrapEl.classList.add('sg-sunset-scrubbable');
      this.sunsetTrackWrapEl.dataset.inputIgnore = 'true';
      this.setAttr(this.sunsetTrackWrapEl, INPUT_IGNORE_ATTR, 'true');
      this.setAttr(this.sunsetTrackWrapEl, 'title', 'Drag sun to scrub time of day');
      this.sunsetTrackWrapEl.addEventListener('pointerdown', this.onSunPointerDown as EventListener);
      this.sunsetTrackWrapEl.addEventListener('pointermove', this.onSunPointerMove as EventListener);
      this.sunsetTrackWrapEl.addEventListener('pointerup', this.onSunPointerUp as EventListener);
      this.sunsetTrackWrapEl.addEventListener('pointercancel', this.onSunPointerUp as EventListener);
      this.sunsetTrackWrapEl.addEventListener(
        'touchstart',
        this.onSunTouchStopPropagation as EventListener,
        { passive: true },
      );
      this.sunsetTrackWrapEl.addEventListener(
        'touchmove',
        this.onSunTouchStopPropagation as EventListener,
        { passive: true },
      );
      return;
    }

    if (this.isScrubbingClock) {
      this.endSunScrub(this.activeScrubPointerId ?? undefined);
    }
    this.sunsetTrackWrapEl.classList.remove('sg-sunset-scrubbable');
    delete this.sunsetTrackWrapEl.dataset.inputIgnore;
    this.removeAttr(this.sunsetTrackWrapEl, INPUT_IGNORE_ATTR);
    this.removeAttr(this.sunsetTrackWrapEl, 'title');
    this.sunsetTrackWrapEl.removeEventListener('pointerdown', this.onSunPointerDown as EventListener);
    this.sunsetTrackWrapEl.removeEventListener('pointermove', this.onSunPointerMove as EventListener);
    this.sunsetTrackWrapEl.removeEventListener('pointerup', this.onSunPointerUp as EventListener);
    this.sunsetTrackWrapEl.removeEventListener('pointercancel', this.onSunPointerUp as EventListener);
    this.sunsetTrackWrapEl.removeEventListener(
      'touchstart',
      this.onSunTouchStopPropagation as EventListener,
    );
    this.sunsetTrackWrapEl.removeEventListener(
      'touchmove',
      this.onSunTouchStopPropagation as EventListener,
    );
  }

  showToast(message: string): void {
    if (this.disposed || message.length === 0) return;
    this.showToastWarning(message);
  }

  dispose(): void {
    if (this.disposed) return;
    this.setClockScrubEnabled(false);
    this.disposed = true;

    if (this.coverOpenTimerId !== null) {
      clearTimeout(this.coverOpenTimerId);
      this.coverOpenTimerId = null;
    }
    if (this.coverCloseTimerId !== null) {
      clearTimeout(this.coverCloseTimerId);
      this.coverCloseTimerId = null;
    }
    if (this.pageTurnTimerId !== null) {
      clearTimeout(this.pageTurnTimerId);
      this.pageTurnTimerId = null;
    }
    if (this.bookExitTimerId !== null) {
      clearTimeout(this.bookExitTimerId);
      this.bookExitTimerId = null;
    }
    if (this.pauseExitTimerId !== null) {
      clearTimeout(this.pauseExitTimerId);
      this.pauseExitTimerId = null;
    }
    if (this.shakeTimerId !== null) {
      clearTimeout(this.shakeTimerId);
      this.shakeTimerId = null;
    }

    for (let i = 0; i < this.unsubscribers.length; i++) {
      this.unsubscribers[i]!();
    }
    this.unsubscribers.length = 0;

    for (let i = 0; i < this.skierClickHandlers.length; i++) {
      const entry = this.skierClickHandlers[i]!;
      entry.btn.removeEventListener('click', entry.handler);
    }
    this.skierClickHandlers.length = 0;

    for (let i = 0; i < this.chapterClickHandlers.length; i++) {
      const entry = this.chapterClickHandlers[i]!;
      entry.btn.removeEventListener('click', entry.handler);
    }
    this.chapterClickHandlers.length = 0;

    this.coverBookEl.removeEventListener('click', this.onCoverActivate);
    this.coverOpenBtn.removeEventListener('click', this.onCoverActivate);
    this.coverBackTabBtn.removeEventListener('click', this.onCoverBackClick);
    this.dragModeBtn.removeEventListener('click', this.onDragModeClick);
    this.tiltModeBtn.removeEventListener('click', this.onTiltModeClick);
    this.helpBtn.removeEventListener('click', this.onHelpBtnClick);
    this.settingsBtn.removeEventListener('click', this.onSettingsBtnClick);
    this.settingsCloseBtn.removeEventListener('click', this.onSettingsCloseClick);
    this.settingsBackdropEl.removeEventListener(
      'click',
      this.onSettingsBackdropClick as EventListener,
    );
    if (typeof this.ownerDoc.removeEventListener === 'function') {
      this.ownerDoc.removeEventListener('keydown', this.onDocKeyDown as EventListener);
    }
    if (typeof this.overlayEl.removeEventListener === 'function') {
      this.overlayEl.removeEventListener(
        'pointerdown',
        this.onBookSwipePointerDown as EventListener,
      );
      this.overlayEl.removeEventListener(
        'pointermove',
        this.onBookSwipePointerMove as EventListener,
      );
      this.overlayEl.removeEventListener(
        'pointerup',
        this.onBookSwipePointerUp as EventListener,
      );
      this.overlayEl.removeEventListener(
        'pointercancel',
        this.onBookSwipePointerCancel as EventListener,
      );
      this.overlayEl.removeEventListener(
        'click',
        this.onOverlayClickCapture as EventListener,
        true,
      );
    }
    this.resetBookSwipe();
    this.suppressBookClickUntilMs = 0;
    this.fullscreenBtn.removeEventListener('click', this.onFullscreenClick);
    if (this.fullscreenSupported && typeof this.ownerDoc.removeEventListener === 'function') {
      this.ownerDoc.removeEventListener('fullscreenchange', this.onFullscreenChange);
    }
    this.muteBtn.removeEventListener('click', this.onMuteClick);
    this.soundToggleBtn.removeEventListener('click', this.onSoundToggleClick);
    this.pauseBtn.removeEventListener('click', this.onPauseClick);
    this.primaryActionBtn.removeEventListener('click', this.onPrimaryActionClick);
    this.endlessStartBtn.removeEventListener('click', this.onEndlessStartClick);
    this.bookmarkResumeBtn.removeEventListener('click', this.onBookmarkResumeClick);
    this.bookmarkRestartBtn.removeEventListener('click', this.onBookmarkRestartClick);
    this.bookmarkHelpBtn.removeEventListener('click', this.onBookmarkHelpClick);
    this.bookmarkMenuBtn.removeEventListener('click', this.onMenuActionClick);
    this.gameoverRestartBtn.removeEventListener('click', this.onGameoverRestartClick);
    this.gameoverMenuBtn.removeEventListener('click', this.onMenuActionClick);
    if (typeof this.callbacks.onToggleDevMode === 'function') {
      this.modalBannerEl.removeEventListener('click', this.onBannerClick);
    }

    if (this.rootEl.parentElement === this.mountEl) {
      this.mountEl.removeChild(this.rootEl);
    }
  }

  private applySunScrubClientX(clientX: number): void {
    const lane = this.sunLaneEl as unknown as {
      getBoundingClientRect?: () => { left: number; width: number };
    };
    const wrap = this.sunsetTrackWrapEl as unknown as {
      getBoundingClientRect?: () => { left: number; width: number };
    };
    const laneRect =
      typeof lane.getBoundingClientRect === 'function' ? lane.getBoundingClientRect() : null;
    const wrapRect =
      typeof wrap.getBoundingClientRect === 'function' ? wrap.getBoundingClientRect() : null;
    const rect = laneRect && laneRect.width > 0 ? laneRect : wrapRect;
    if (!rect || !Number.isFinite(rect.width) || rect.width <= 0) return;

    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
    this.displayedSunProgress = ratio;
    this.snapSunProgressOnce = true;
    this.callbacks.onScrubClockRatio?.(ratio);
  }

  private endSunScrub(pointerId?: number): void {
    this.isScrubbingClock = false;
    this.activeScrubPointerId = null;
    this.sunsetTrackWrapEl.classList.remove('sg-sunset-scrubbing');
    const capEl = this.sunsetTrackWrapEl as unknown as {
      releasePointerCapture?: (id: number) => void;
    };
    if (typeof capEl.releasePointerCapture === 'function' && pointerId !== undefined) {
      try {
        capEl.releasePointerCapture(pointerId);
      } catch {
        // Ignore if capture was already released
      }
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

  private nowMs(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  private showToastWarning(message: string): void {
    this.toastTimerSec = 2.8;
    this.toastShownAtMs = this.nowMs();
    this.toastEl.textContent = message;
    this.toastEl.classList.remove('sg-hidden');
  }

  private hideToast(): void {
    this.toastTimerSec = 0;
    this.toastEl.classList.add('sg-hidden');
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
    let anyActive = false;
    for (let i = 0; i < this.deliverySlots.length; i++) {
      if (this.deliverySlots[i]!.active) {
        anyActive = true;
        break;
      }
    }
    if (!anyActive) return;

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

  private createSectionHeader(doc: Document, label: string): HTMLDivElement {
    const header = doc.createElement('div');
    header.className = 'sg-section-header';
    const ruleLeft = doc.createElement('span');
    ruleLeft.className = 'sg-section-rule';
    const text = doc.createElement('span');
    text.className = 'sg-section-label';
    text.textContent = label;
    const ruleRight = doc.createElement('span');
    ruleRight.className = 'sg-section-rule';
    header.append(ruleLeft, text, ruleRight);
    return header;
  }

  private isBookSwipeEnabled(): boolean {
    if (this.disposed || this.settingsOpen) return false;
    return (
      this.helpOpen || this.lastOverlayMode === 'cover' || this.lastOverlayMode === 'start'
    );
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
    if (dir === 'left') {
      // Forward page turn: cover -> start (menu) -> help (info)
      if (this.helpOpen) return false;
      if (this.lastOverlayMode === 'cover') {
        if (this.coverActivated || typeof this.callbacks.onOpenBook !== 'function') return false;
        this.triggerOpenBook('pointer');
        return true;
      }
      if (this.lastOverlayMode === 'start') {
        this.callbacks.onUiSound?.('click');
        this.setHelpOpen(true, 'start');
        return true;
      }
      return false;
    }

    // Back page turn: help (info) -> origin (menu or pause), start (menu) -> cover
    if (this.helpOpen) {
      this.callbacks.onUiSound?.('click');
      this.setHelpOpen(false);
      return true;
    }
    if (this.lastOverlayMode === 'start') {
      if (this.closeBookActivated || typeof this.callbacks.onCloseBook !== 'function') return false;
      this.triggerCloseBook();
      return true;
    }
    return false;
  }

  private triggerOpenBook(source: BookOpenSource = 'pointer'): void {
    if (this.lastOverlayMode !== 'cover' || this.coverActivated) return;
    if (typeof this.callbacks.onOpenBook !== 'function') return;
    this.coverActivated = true;
    this.clearCoverCloseTimer();
    this.callbacks.onOpenBook(source);
  }

  private triggerCloseBook(): void {
    if (this.lastOverlayMode !== 'start' || this.closeBookActivated) return;
    if (typeof this.callbacks.onCloseBook !== 'function') return;
    this.closeBookActivated = true;
    this.closeSubpages();
    this.clearCoverOpenTimer();
    this.callbacks.onCloseBook();
  }

  private clearBookExitVeil(): void {
    if (this.bookExitTimerId !== null) {
      clearTimeout(this.bookExitTimerId);
      this.bookExitTimerId = null;
    }
    this.bookExitVeilEl.classList.add('sg-hidden');
  }

  private clearCoverOpenTimer(): void {
    if (this.coverOpenTimerId !== null) {
      clearTimeout(this.coverOpenTimerId);
      this.coverOpenTimerId = null;
    }
    this.coverStageEl.classList.remove('sg-cover-opening');
  }

  private clearCoverCloseTimer(): void {
    if (this.coverCloseTimerId !== null) {
      clearTimeout(this.coverCloseTimerId);
      this.coverCloseTimerId = null;
    }
    this.coverStageEl.classList.remove('sg-cover-closing');
    this.bookStageEl.classList.remove('sg-book-closing');
  }

  private clearPageTurnTimer(): void {
    if (this.pageTurnTimerId !== null) {
      clearTimeout(this.pageTurnTimerId);
      this.pageTurnTimerId = null;
    }
    this.menuPageEl.classList.remove('sg-page-flip-fwd', 'sg-page-flip-back');
    this.helpPageEl.classList.remove('sg-page-flip-fwd', 'sg-page-flip-back');
  }

  private clearPauseExitTimer(): void {
    if (this.pauseExitTimerId !== null) {
      clearTimeout(this.pauseExitTimerId);
      this.pauseExitTimerId = null;
    }
  }

  private showPauseBookmark(): void {
    this.clearPauseExitTimer();
    this.pauseScrimEl.classList.remove('sg-hidden');
    this.pauseScrimEl.classList.add('sg-pause-scrim-visible');
    this.bookmarkWrapEl.dataset.inputIgnore = 'true';
    this.setAttr(this.bookmarkWrapEl, INPUT_IGNORE_ATTR, 'true');
    this.bookmarkWrapEl.classList.remove('sg-hidden', 'sg-bookmark-exiting');
    this.bookmarkWrapEl.classList.add('sg-bookmark-entering');
  }

  private hidePauseBookmarkImmediate(): void {
    this.clearPauseExitTimer();
    this.pauseScrimEl.classList.remove('sg-pause-scrim-visible');
    this.pauseScrimEl.classList.add('sg-hidden');
    this.bookmarkWrapEl.classList.remove('sg-bookmark-entering', 'sg-bookmark-exiting');
    this.bookmarkWrapEl.classList.add('sg-hidden');
  }

  private exitPauseBookmarkToPlaying(): void {
    this.clearPauseExitTimer();
    delete this.bookmarkWrapEl.dataset.inputIgnore;
    this.removeAttr(this.bookmarkWrapEl, INPUT_IGNORE_ATTR);
    if (this.prefersReducedMotion || typeof setTimeout !== 'function') {
      this.hidePauseBookmarkImmediate();
      return;
    }
    this.pauseScrimEl.classList.remove('sg-pause-scrim-visible');
    this.bookmarkWrapEl.classList.remove('sg-bookmark-entering');
    this.bookmarkWrapEl.classList.add('sg-bookmark-exiting');
    this.pauseExitTimerId = setTimeout(() => {
      this.pauseExitTimerId = null;
      if (!this.disposed && this.lastOverlayMode === 'playing') {
        this.hidePauseBookmarkImmediate();
      }
    }, PAUSE_EXIT_ANIM_MS);
  }

  private triggerBookExitVeil(): void {
    if (this.prefersReducedMotion || typeof setTimeout !== 'function') return;
    this.bookExitVeilEl.classList.remove('sg-hidden');
    if (this.bookExitTimerId !== null) {
      clearTimeout(this.bookExitTimerId);
    }
    this.bookExitTimerId = setTimeout(() => {
      this.bookExitTimerId = null;
      if (!this.disposed) {
        this.bookExitVeilEl.classList.add('sg-hidden');
      }
    }, BOOK_EXIT_ANIM_MS);
  }

  private onChapterStampClick(levelNumber: number): void {
    const unlocked = isChapterUnlocked(
      levelNumber,
      this.highestUnlockedChapter,
      this.allChaptersUnlocked,
    );
    if (!unlocked) {
      const btn = this.chapterButtons.get(levelNumber);
      if (btn) {
        if (this.lastShakenChapterBtn && this.lastShakenChapterBtn !== btn) {
          this.lastShakenChapterBtn.classList.remove(
            'sg-stamp-locked-shake-a',
            'sg-stamp-locked-shake-b',
          );
        }
        this.shakeToggle = !this.shakeToggle;
        btn.classList.remove('sg-stamp-locked-shake-a', 'sg-stamp-locked-shake-b');
        btn.classList.add(this.shakeToggle ? 'sg-stamp-locked-shake-a' : 'sg-stamp-locked-shake-b');
        this.lastShakenChapterBtn = btn;
        if (this.shakeTimerId !== null) {
          clearTimeout(this.shakeTimerId);
        }
        if (typeof setTimeout === 'function') {
          this.shakeTimerId = setTimeout(() => {
            this.shakeTimerId = null;
            btn.classList.remove('sg-stamp-locked-shake-a', 'sg-stamp-locked-shake-b');
          }, 300);
        }
      }
      this.callbacks.onUiSound?.('locked');
      this.showToastWarning(`Complete Chapter ${Math.max(1, levelNumber - 1)} to unlock`);
      return;
    }

    this.callbacks.onUiSound?.('click');
    this.selectedChapter = levelNumber;
    this.syncChapterStamps();
    this.callbacks.onSelectChapter?.(levelNumber);
  }

  private syncChapterStamps(): void {
    const key = `${this.selectedChapter}|${this.highestUnlockedChapter}|${this.allChaptersUnlocked ? 1 : 0}`;
    if (key === this.lastChaptersKey) return;
    this.lastChaptersKey = key;

    for (const [levelNumber, btn] of this.chapterButtons) {
      const unlocked = isChapterUnlocked(
        levelNumber,
        this.highestUnlockedChapter,
        this.allChaptersUnlocked,
      );
      const selected = levelNumber === this.selectedChapter;
      btn.dataset.locked = String(!unlocked);
      btn.dataset.selected = String(selected);
      this.setAttr(btn, 'aria-pressed', String(selected));
      this.setAttr(btn, 'aria-disabled', String(!unlocked));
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

  private updateOverlay(data: GameUIUpdateData): void {
    const { overlayMode, simState } = data;
    if (simState.skierId !== this.lastSelectedSkierId) {
      this.lastSelectedSkierId = simState.skierId;
      for (const [id, btn] of this.skierButtons) {
        const selected = id === simState.skierId;
        btn.dataset.selected = String(selected);
        this.setAttr(btn, 'aria-pressed', String(selected));
      }
    }

    // Sync chapter progression props cleanly when provided by composition root
    if (typeof data.highestUnlockedChapter === 'number') {
      this.highestUnlockedChapter = clamp(Math.floor(data.highestUnlockedChapter), 1, CAMPAIGN_LEVEL_COUNT);
    }
    if (typeof data.allChaptersUnlocked === 'boolean') {
      this.allChaptersUnlocked = data.allChaptersUnlocked;
    }
    if (typeof data.selectedChapter === 'number') {
      const clampedSel = clamp(Math.floor(data.selectedChapter), 1, CAMPAIGN_LEVEL_COUNT);
      this.selectedChapter = this.allChaptersUnlocked
        ? clampedSel
        : Math.min(clampedSel, this.highestUnlockedChapter);
    } else if (!this.allChaptersUnlocked && this.selectedChapter > this.highestUnlockedChapter) {
      this.selectedChapter = this.highestUnlockedChapter;
    }
    this.syncChapterStamps();

    const prevMode = this.lastOverlayMode;
    if (overlayMode !== prevMode) {
      this.lastOverlayMode = overlayMode;
      this.resetBookSwipe();
      const showOverlay = overlayMode !== 'playing';
      this.overlayEl.classList.toggle('sg-hidden', !showOverlay);
      this.topBarEl.classList.toggle('sg-hidden', showOverlay);
      this.toastEl.dataset.overlay = String(showOverlay);
      this.pauseBtn.dataset.paused = String(overlayMode === 'paused');
      this.setAttr(this.pauseBtn, 'aria-label', overlayMode === 'paused' ? 'Resume' : 'Pause');

      if (overlayMode === 'playing') {
        this.bannerTapCount = 0;
        this.lastBannerTapMs = 0;
        this.closeBookActivated = false;
        this.closeSubpages();
        this.clearCoverOpenTimer();
        this.clearCoverCloseTimer();
        this.coverStageEl.classList.add('sg-hidden');
        this.bookStageEl.classList.add('sg-hidden');
        this.syncCoverBackVisibility(false);
        this.gameoverWrapEl.classList.add('sg-hidden');
        if (prevMode === 'paused') {
          this.exitPauseBookmarkToPlaying();
        } else {
          this.hidePauseBookmarkImmediate();
        }
        if (prevMode === 'start' || prevMode === 'cover') {
          this.triggerBookExitVeil();
        }
      } else if (overlayMode === 'cover') {
        this.coverActivated = false;
        this.closeBookActivated = false;
        this.closeSubpages();
        this.clearCoverOpenTimer();
        this.clearBookExitVeil();
        this.hidePauseBookmarkImmediate();
        this.overlayEl.dataset.mode = 'cover';
        this.coverStageEl.classList.remove('sg-hidden');
        this.syncCoverBackVisibility(false);
        this.gameoverWrapEl.classList.add('sg-hidden');
        if (prevMode === 'start' && !this.prefersReducedMotion && typeof setTimeout === 'function') {
          this.clearCoverCloseTimer();
          this.bookStageEl.classList.remove('sg-hidden');
          this.bookStageEl.classList.add('sg-book-closing');
          this.coverStageEl.classList.add('sg-cover-closing');
          this.coverCloseTimerId = setTimeout(() => {
            this.coverCloseTimerId = null;
            if (!this.disposed) {
              this.coverStageEl.classList.remove('sg-cover-closing');
              this.bookStageEl.classList.remove('sg-book-closing');
              if (this.lastOverlayMode === 'cover') {
                this.bookStageEl.classList.add('sg-hidden');
              }
            }
          }, COVER_CLOSE_ANIM_MS);
        } else {
          this.clearCoverCloseTimer();
          this.bookStageEl.classList.add('sg-hidden');
        }
      } else if (overlayMode === 'start') {
        this.closeBookActivated = false;
        this.closeSubpages();
        this.clearCoverCloseTimer();
        this.clearBookExitVeil();
        this.hidePauseBookmarkImmediate();
        this.overlayEl.dataset.mode = 'start';
        // Unhide and prepare the stationary Main Menu underneath BEFORE starting any cover turn
        this.bookStageEl.classList.remove('sg-hidden');
        this.clearPageTurnTimer();
        this.menuPageEl.classList.remove('sg-hidden');
        this.helpPageEl.classList.add('sg-hidden');
        this.syncCoverBackVisibility(typeof this.callbacks.onCloseBook === 'function');
        this.gameoverWrapEl.classList.add('sg-hidden');
        this.endlessStartBtn.classList.toggle('sg-hidden', !this.callbacks.onStartEndless);

        if (prevMode === 'cover' && !this.prefersReducedMotion && typeof setTimeout === 'function') {
          this.clearCoverOpenTimer();
          void this.bookStageEl.offsetWidth;
          this.coverStageEl.classList.remove('sg-hidden');
          void this.coverBookEl.offsetWidth;
          this.coverStageEl.classList.add('sg-cover-opening');
          this.coverOpenTimerId = setTimeout(() => {
            this.coverOpenTimerId = null;
            if (!this.disposed) {
              this.coverStageEl.classList.remove('sg-cover-opening');
              if (this.lastOverlayMode !== 'cover') {
                this.coverStageEl.classList.add('sg-hidden');
              }
            }
          }, COVER_OPEN_ANIM_MS);
        } else {
          this.clearCoverOpenTimer();
          this.coverStageEl.classList.add('sg-hidden');
          // Keep Main Menu stationary when the cover swings away; only animate in from pause/gameover
          if (
            (prevMode === 'paused' || prevMode === 'gameover') &&
            !this.prefersReducedMotion &&
            typeof setTimeout === 'function'
          ) {
            this.menuPageEl.classList.add('sg-page-flip-back');
            this.pageTurnTimerId = setTimeout(() => {
              this.pageTurnTimerId = null;
              if (!this.disposed) {
                this.menuPageEl.classList.remove('sg-page-flip-back');
              }
            }, PAGE_TURN_ANIM_MS);
          }
        }
      } else if (overlayMode === 'paused') {
        this.closeBookActivated = false;
        this.closeSubpages();
        this.clearCoverOpenTimer();
        this.clearCoverCloseTimer();
        this.clearBookExitVeil();
        this.overlayEl.dataset.mode = 'paused';
        this.coverStageEl.classList.add('sg-hidden');
        this.bookStageEl.classList.add('sg-hidden');
        this.syncCoverBackVisibility(false);
        this.gameoverWrapEl.classList.add('sg-hidden');
        this.bookmarkMenuBtn.classList.toggle('sg-hidden', !this.callbacks.onReturnToMenu);
        this.showPauseBookmark();
      } else if (overlayMode === 'gameover') {
        this.closeBookActivated = false;
        this.closeSubpages();
        this.clearCoverOpenTimer();
        this.clearCoverCloseTimer();
        this.clearBookExitVeil();
        this.hidePauseBookmarkImmediate();
        this.overlayEl.dataset.mode = 'gameover';
        this.coverStageEl.classList.add('sg-hidden');
        this.bookStageEl.classList.add('sg-hidden');
        this.syncCoverBackVisibility(false);
        this.gameoverWrapEl.classList.remove('sg-hidden');
        this.gameoverMenuBtn.classList.toggle('sg-hidden', !this.callbacks.onReturnToMenu);
      }
    }

    if (overlayMode === 'paused') {
      const bm = formatPauseBookmarkSummary(simState);
      if (bm.isCampaign !== this.lastBookmarkCampaign || simState.campaign.active !== this.lastPausedCampaign) {
        this.lastBookmarkCampaign = bm.isCampaign;
        this.lastPausedCampaign = simState.campaign.active;
        const canRetry = bm.isCampaign && typeof this.callbacks.onRetryLevel === 'function';
        this.bookmarkRestartBtn.dataset.action = canRetry ? 'retry-level' : 'restart';
        this.bookmarkRestartLabelEl.textContent = canRetry ? 'Restart Chapter' : 'Restart Run';
        this.bookmarkStampImgEl.classList.toggle('sg-hidden', !bm.isCampaign);
        this.bookmarkStampEndlessEl.classList.toggle('sg-hidden', bm.isCampaign);
      }
      const lvlNum = simState.campaign.active ? simState.campaign.levelNumber : 0;
      const bmKey = `${bm.isCampaign ? 1 : 0}|${lvlNum}|${bm.chapterName}|${bm.primaryStatValue}|${bm.secondaryStatValue}`;
      if (bmKey !== this.lastBookmarkKey) {
        this.lastBookmarkKey = bmKey;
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

    if (overlayMode === 'gameover') {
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

  private closeSubpages(): void {
    if (this.settingsOpen) {
      this.settingsOpen = false;
      this.settingsBackdropEl.classList.add('sg-hidden');
      this.setAttr(this.settingsBtn, 'aria-expanded', 'false');
    }
    this.clearPageTurnTimer();
    this.helpPageEl.classList.add('sg-hidden');
    if (this.helpOpen) {
      this.helpOpen = false;
      this.setAttr(this.helpBtn, 'aria-expanded', 'false');
      this.setAttr(this.bookmarkHelpBtn, 'aria-expanded', 'false');
    }
  }

  private setSettingsOpen(open: boolean): void {
    if (this.settingsOpen === open) return;
    this.settingsOpen = open;
    this.settingsBackdropEl.classList.toggle('sg-hidden', !open);
    this.setAttr(this.settingsBtn, 'aria-expanded', String(open));
  }

  private setHelpOpen(open: boolean, origin?: 'start' | 'paused'): void {
    if (open) {
      this.setSettingsOpen(false);
      this.clearCoverOpenTimer();
      this.clearPageTurnTimer();
      this.helpOrigin = origin ?? (this.lastOverlayMode === 'paused' ? 'paused' : 'start');
      this.helpOpen = true;
      this.overlayEl.dataset.mode = 'help';
      this.coverStageEl.classList.add('sg-hidden');
      this.hidePauseBookmarkImmediate();
      this.gameoverWrapEl.classList.add('sg-hidden');
      this.bookStageEl.classList.remove('sg-hidden');
      this.helpPageEl.classList.remove('sg-hidden');

      if (this.helpOrigin === 'start' && !this.prefersReducedMotion && typeof setTimeout === 'function') {
        // Ensure Help layout is committed before Menu starts its turn animation
        void this.helpPageEl.offsetWidth;
        // Forward turn: outgoing front page (Menu) swings away while Help sits stationary underneath
        this.menuPageEl.classList.remove('sg-hidden');
        this.menuPageEl.classList.add('sg-page-flip-fwd');
        this.pageTurnTimerId = setTimeout(() => {
          this.pageTurnTimerId = null;
          if (!this.disposed) {
            this.menuPageEl.classList.remove('sg-page-flip-fwd');
            if (this.helpOpen) {
              this.menuPageEl.classList.add('sg-hidden');
            }
          }
        }, PAGE_TURN_ANIM_MS);
      } else {
        this.menuPageEl.classList.add('sg-hidden');
        if (
          this.helpOrigin === 'paused' &&
          !this.prefersReducedMotion &&
          typeof setTimeout === 'function'
        ) {
          this.helpPageEl.classList.add('sg-page-flip-back');
          this.pageTurnTimerId = setTimeout(() => {
            this.pageTurnTimerId = null;
            if (!this.disposed) {
              this.helpPageEl.classList.remove('sg-page-flip-back');
            }
          }, PAGE_TURN_ANIM_MS);
        }
      }

      this.syncCoverBackVisibility(true);
      this.setAttr(this.helpBtn, 'aria-expanded', String(this.helpOrigin === 'start'));
      this.setAttr(this.bookmarkHelpBtn, 'aria-expanded', String(this.helpOrigin === 'paused'));
      return;
    }

    if (!this.helpOpen) return;
    this.helpOpen = false;
    this.clearPageTurnTimer();
    this.setAttr(this.helpBtn, 'aria-expanded', 'false');
    this.setAttr(this.bookmarkHelpBtn, 'aria-expanded', 'false');

    if (this.helpOrigin === 'paused' && this.lastOverlayMode === 'paused') {
      this.helpPageEl.classList.add('sg-hidden');
      this.overlayEl.dataset.mode = 'paused';
      this.bookStageEl.classList.add('sg-hidden');
      this.syncCoverBackVisibility(false);
      this.showPauseBookmark();
    } else if (
      this.lastOverlayMode === 'start' ||
      this.lastOverlayMode === 'cover' ||
      this.lastOverlayMode === ''
    ) {
      this.overlayEl.dataset.mode = 'start';
      this.bookStageEl.classList.remove('sg-hidden');
      this.menuPageEl.classList.remove('sg-hidden');

      if (!this.prefersReducedMotion && typeof setTimeout === 'function') {
        // Ensure Menu layout is committed before starting the backward turn animation
        void this.menuPageEl.offsetWidth;
        // Backward turn: incoming page (Menu) swings in over the stationary Help page underneath
        this.helpPageEl.classList.remove('sg-hidden');
        this.menuPageEl.classList.add('sg-page-flip-back');
        this.pageTurnTimerId = setTimeout(() => {
          this.pageTurnTimerId = null;
          if (!this.disposed) {
            this.menuPageEl.classList.remove('sg-page-flip-back');
            if (!this.helpOpen) {
              this.helpPageEl.classList.add('sg-hidden');
            }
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

  private syncCoverBackVisibility(visible: boolean): void {
    this.coverBackTabBtn.classList.toggle('sg-hidden', !visible);
    this.bookBoughTlEl.classList.toggle('sg-hidden', visible);
    if (!visible) return;
    const label = this.helpOpen
      ? this.helpOrigin === 'paused'
        ? 'Back to Pause'
        : 'Back to Menu'
      : 'Return to Cover';
    this.setAttr(this.coverBackTabBtn, 'aria-label', label);
    this.setAttr(this.coverBackTabBtn, 'title', `${label} [Esc]`);
  }

  private getControlDiagramSvg(kind: 'tilt' | 'touch' | 'keyboard'): string {
    if (kind === 'tilt') return CONTROLS_TILT_SVG;
    if (kind === 'touch') return CONTROLS_TOUCH_SVG;
    return CONTROLS_KEYBOARD_SVG;
  }

  private syncControlsHelp(
    tiltSelected: boolean,
    tiltEnabled: boolean,
    tiltStatus: TiltControlStatus,
  ): void {
    const key = `${this.capabilities.hasTouch ? 1 : 0}|${this.capabilities.hasKeyboard ? 1 : 0}|${this.steerToggleHidden ? 1 : 0}|${tiltSelected ? 1 : 0}|${tiltEnabled ? 1 : 0}|${tiltStatus}`;
    if (key === this.lastHelpKey) return;
    this.lastHelpKey = key;

    const model = buildControlsHelpModel(
      this.capabilities,
      tiltSelected,
      tiltEnabled,
      tiltStatus,
      this.steerToggleHidden,
    );

    const hasStatus = model.statusText.length > 0;
    this.helpStatusEl.textContent = hasStatus ? model.statusText : '';
    this.helpStatusEl.dataset.tone = hasStatus ? model.statusTone : '';
    this.helpStatusEl.classList.toggle('sg-hidden', !hasStatus);

    this.settingsTiltStatusEl.textContent = hasStatus ? model.statusText : '';
    this.settingsTiltStatusEl.dataset.tone = hasStatus ? model.statusTone : '';
    this.settingsTiltStatusEl.classList.toggle('sg-hidden', !hasStatus);

    const alertStr = String(model.hasAlert);
    this.helpBtn.dataset.alert = alertStr;
    this.settingsBtn.dataset.alert = alertStr;

    const cards = buildStorybookControlsCards(
      this.capabilities,
      tiltSelected,
      this.steerToggleHidden,
    );
    const primaryCard = cards[0];
    if (primaryCard) {
      this.helpPrimaryDiagramEl.innerHTML = this.getControlDiagramSvg(primaryCard.diagramKind);
      this.helpPrimaryHeadingEl.textContent = primaryCard.heading;
      this.helpPrimaryBodyEl.innerHTML = `<div class="sg-help-line">${primaryCard.summaryHtml}</div>`;
      this.helpPrimaryGroupEl.classList.remove('sg-hidden');
    } else {
      this.helpPrimaryGroupEl.classList.add('sg-hidden');
    }

    const secondaryCard = cards[1];
    if (secondaryCard) {
      this.helpSecondaryDiagramEl.innerHTML = this.getControlDiagramSvg(secondaryCard.diagramKind);
      this.helpSecondaryHeadingEl.textContent = secondaryCard.heading;
      this.helpSecondaryBodyEl.innerHTML = `<div class="sg-help-line">${secondaryCard.summaryHtml}</div>`;
      this.helpSecondaryGroupEl.classList.remove('sg-hidden');
    } else {
      this.helpSecondaryDiagramEl.innerHTML = '';
      this.helpSecondaryHeadingEl.textContent = '';
      this.helpSecondaryBodyEl.innerHTML = '';
      this.helpSecondaryGroupEl.classList.add('sg-hidden');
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

  private removeAttr(el: HTMLElement, name: string): void {
    if (typeof el.removeAttribute === 'function') {
      el.removeAttribute(name);
    }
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

  private createBottomMessageSlot(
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

  private resetBottomMessageSlot(slot: BottomMessageSlot, setAriaHidden = false): void {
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
    if (setAriaHidden) {
      this.setAttr(slot.rootEl, 'aria-hidden', 'true');
    }
    slot.rootEl.style.opacity = '0';
    slot.rootEl.style.transform = '';
    if (slot.heroEl) {
      slot.heroEl.style.transform = '';
      slot.heroEl.style.opacity = '';
      slot.heroEl.style.marginBottom = '';
    }
    if (slot.detailsEl) {
      slot.detailsEl.style.maxHeight = '';
      slot.detailsEl.style.opacity = '';
    }
  }

  private applyBottomMessageVisuals(
    slot: BottomMessageSlot,
    visible: boolean,
    config: BottomMessageMotionConfig,
    motion: BottomMessageMotionOut,
    setAriaHidden = false,
  ): void {
    if (visible !== slot.visible) {
      slot.visible = visible;
      slot.rootEl.classList.toggle('sg-hidden', !visible);
      if (setAriaHidden) {
        this.setAttr(slot.rootEl, 'aria-hidden', String(!visible));
      }
    }

    const opacityQ = visible ? Math.round(clamp(motion.cardOpacity, 0, 1) * 1000) : 0;
    if (opacityQ !== slot.opacityQ) {
      slot.opacityQ = opacityQ;
      slot.rootEl.style.opacity = String(opacityQ / 1000);
    }

    const liftQ = visible ? Math.round(clamp(motion.cardLift, 0, 1) * 1000) : 0;
    if (liftQ !== slot.liftQ) {
      slot.liftQ = liftQ;
      slot.rootEl.style.transform =
        liftQ > 0 ? `translateY(${(-(liftQ / 1000) * config.liftVh).toFixed(2)}dvh)` : '';
    }

    if (slot.heroEl) {
      const heroQ = visible ? Math.round(clamp(motion.heroWeight, 0, 1) * 1000) : 0;
      if (heroQ !== slot.heroQ) {
        slot.heroQ = heroQ;
        if (heroQ <= 0) {
          slot.heroEl.style.transform = '';
          slot.heroEl.style.opacity = '';
          slot.heroEl.style.marginBottom = '';
        } else {
          const h = heroQ / 1000;
          slot.heroEl.style.transform = `scale(${(1 + h * config.heroScaleBoost).toFixed(3)})`;
          slot.heroEl.style.opacity = String(
            Number(lerp(config.restingHeroOpacity, 1.0, h).toFixed(3)),
          );
          slot.heroEl.style.marginBottom = `${lerp(config.restingHeroMarginBottomPx, 0, h).toFixed(2)}px`;
        }
      }
    }

    if (slot.detailsEl) {
      const expandQ = visible ? Math.round(clamp(motion.detailsExpand, 0, 1) * 1000) : 1000;
      if (expandQ !== slot.detailsExpandQ) {
        slot.detailsExpandQ = expandQ;
        if (expandQ <= 0) {
          slot.detailsEl.style.maxHeight = '0px';
        } else if (expandQ >= 1000) {
          slot.detailsEl.style.maxHeight = '';
        } else {
          slot.detailsEl.style.maxHeight = `${Math.round((expandQ / 1000) * config.detailsMaxHeightPx)}px`;
        }
      }

      const detailsOpacityQ = visible ? Math.round(clamp(motion.detailsOpacity, 0, 1) * 1000) : 1000;
      if (detailsOpacityQ !== slot.detailsOpacityQ) {
        slot.detailsOpacityQ = detailsOpacityQ;
        slot.detailsEl.style.opacity =
          detailsOpacityQ >= 1000 ? '' : String(detailsOpacityQ / 1000);
      }
    }
  }

  private stepTimedBottomMessage(
    slot: BottomMessageSlot,
    messageId: BottomMessageId,
    logicalActive: boolean,
    visible: boolean,
    dtSec: number,
  ): void {
    const config = getBottomMessageConfig(messageId);
    if (!logicalActive) {
      if (slot.logicalActive || slot.visible || slot.elapsedSec > 0) {
        this.resetBottomMessageSlot(slot);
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

    if (visible) {
      slot.elapsedSec += dtSec;
    }
    evaluateBottomMessageMotion(
      slot.elapsedSec,
      config,
      this.bottomMotionScratch,
      this.prefersReducedMotion,
    );
    this.applyBottomMessageVisuals(slot, visible, config, this.bottomMotionScratch);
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
    this.lastTransitionBand = '';
    this.lastTransitionAttempt = -1;
    this.lastTransitionScore = -1;
    this.lastTransitionKicker = '';
    this.lastTransitionTitle = '';
    this.lastTransitionSub = '';
    this.lastVeilOpacityQ = -1;
    this.transitionVeilEl.classList.add('sg-hidden');
    this.setAttr(this.transitionVeilEl, 'aria-hidden', 'true');
    this.transitionVeilEl.dataset.lighting = 'night';
    this.transitionVeilEl.style.opacity = '0';
    this.transitionVeilEl.style.backgroundColor = '';
    this.resetBottomMessageSlot(this.transitionSlot, true);
  }

  private syncTransitionOverlay(
    tr: LevelTransitionState,
    overlayMode: OverlayMode,
    paused: boolean,
  ): void {
    const messageId = getTransitionMessageId(tr);
    const config = getBottomMessageConfig(messageId);
    const visuals = evaluateTransitionVisuals(
      tr,
      this.transitionVisualsOut,
      this.prefersReducedMotion,
    );
    const isPlaying = overlayMode === 'playing' && !paused;
    const showCard = isPlaying && tr.active;
    const showVeil =
      isPlaying &&
      tr.theme === 'whiteout_angels' &&
      (tr.phase === 'closing' ||
        tr.phase === 'hold' ||
        tr.phase === 'opening' ||
        visuals.veilOpacity > 0.001);

    if (showVeil !== this.lastTransitionVeilVisible) {
      this.lastTransitionVeilVisible = showVeil;
      this.transitionVeilEl.classList.toggle('sg-hidden', !showVeil);
      this.setAttr(this.transitionVeilEl, 'aria-hidden', String(!showVeil));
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
        const daylightQ = Math.round(clamp(tr.whiteoutDaylight, 0, 1) * 100);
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
        if (
          kindChanged ||
          stageChanged ||
          tr.levelNumber !== this.lastTransitionLevel ||
          tr.levelName !== this.lastTransitionLevelName ||
          tr.band !== this.lastTransitionBand ||
          tr.attemptNumber !== this.lastTransitionAttempt ||
          tr.snapshotScore !== this.lastTransitionScore
        ) {
          this.lastTransitionLevel = tr.levelNumber;
          this.lastTransitionLevelName = tr.levelName;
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

    const veilQ = showVeil ? Math.round(clamp(visuals.veilOpacity, 0, 1) * 1000) : 0;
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
    this.applyBottomMessageVisuals(
      this.transitionSlot,
      showCard,
      config,
      this.bottomMotionScratch,
      true,
    );
  }
}
