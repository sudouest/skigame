/// <reference types="vite/client" />
import type { CampaignBand } from '../content/campaignLevels';
import coverSceneUrl from './assets/coverScene.jpg';
import helpHazardsUrl from './assets/helpHazards.jpg';
import helpMissionUrl from './assets/helpMission.jpg';
import menuVistaUrl from './assets/menuVista.jpg';
import stampBand1Url from './assets/stampBand1.jpg';
import stampBand2Url from './assets/stampBand2.jpg';
import stampBand3Url from './assets/stampBand3.jpg';
import stampBand4Url from './assets/stampBand4.jpg';

export const COVER_SCENE_URL = coverSceneUrl;
export const MENU_VISTA_URL = menuVistaUrl;
export const HELP_MISSION_URL = helpMissionUrl;
export const HELP_HAZARDS_URL = helpHazardsUrl;

export const STAMP_BAND_URLS: Readonly<Record<CampaignBand, string>> = {
  badger: stampBand1Url,
  gnome: stampBand2Url,
  fox: stampBand3Url,
  jackalope: stampBand4Url,
};

/**
 * Returns distinct horizontal crop stops across each 3-chapter band panorama
 * so chapters 1-12 each show a distinct scenic postage-stamp thumbnail.
 */
export function getChapterStampCropPosition(
  levelNumber: number,
  band?: CampaignBand,
): string {
  const slot = Math.max(0, Math.floor(levelNumber) - 1) % 3;
  if (slot === 0) return band === 'badger' ? '36% 52%' : '22% 50%';
  if (slot === 1) return '50% 50%';
  return '82% 50%';
}

export const COVER_CORNER_SVG =
  '<svg viewBox="0 0 64 64" aria-hidden="true">' +
  '<g fill="none" stroke="#D9B467" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M4 58V14C4 8.5 8.5 4 14 4H58"/>' +
  '<path d="M10 48V18C10 13.5 13.5 10 18 10H48"/>' +
  '<path d="M14 26C19 21 21 19 26 14"/>' +
  '<path d="M18 18C22 20 26 24 28 28"/>' +
  '<path d="M14 38C18 35 20 31 20 26"/>' +
  '<path d="M38 14C35 18 31 20 26 20"/>' +
  // Subtle pine sprig
  '<path d="M34 10L39 15M38 9L42 13M42 9L45 12" stroke="#6E9E82" stroke-width="1.5"/>' +
  '<path d="M10 34L15 39M9 38L13 42M9 42L12 45" stroke="#6E9E82" stroke-width="1.5"/>' +
  // Corner snowflake
  '<g transform="translate(18,18)" stroke="#EED08B" stroke-width="1.2">' +
  '<line x1="-6" y1="0" x2="6" y2="0"/><line x1="0" y1="-6" x2="0" y2="6"/>' +
  '<line x1="-4.2" y1="-4.2" x2="4.2" y2="4.2"/><line x1="-4.2" y1="4.2" x2="4.2" y2="-4.2"/>' +
  '</g>' +
  '</g>' +
  '</svg>';

export const COVER_CLASP_KEYHOLE_SVG =
  '<svg viewBox="0 0 64 80" aria-hidden="true">' +
  '<path d="M2 10H36C48 10 56 19 56 31V49C56 61 48 70 36 70H2Z" fill="#C69A4A" stroke="#4C3213" stroke-width="2.4" stroke-linejoin="round"/>' +
  '<path d="M4 12H36C46.5 12 53.5 19.5 54 29H4Z" fill="#DFBE71" opacity="0.72"/>' +
  '<path d="M4 51H54C53.5 60.5 46.5 68 36 68H4Z" fill="#8C6429" opacity="0.58"/>' +
  '<path d="M8 16H35C44 16 50 22.5 50 32V48C50 57.5 44 64 35 64H8" fill="none" stroke="#F4DF9F" stroke-width="1.2" opacity="0.72"/>' +
  '<circle cx="14" cy="21" r="2.2" fill="#6E4D1F"/><circle cx="14" cy="59" r="2.2" fill="#6E4D1F"/>' +
  '<circle cx="33" cy="34" r="6.5" fill="#3A2510" stroke="#F4DF9F" stroke-width="1"/>' +
  '<path d="M29.6 38L27.8 53H38.2L36.4 38Z" fill="#3A2510"/>' +
  '</svg>';

export const COVER_CLASP_STRAP_SVG =
  '<svg viewBox="0 0 112 36" aria-hidden="true">' +
  '<path d="M2 6H48C56 6 62 11 66 13C72 15.5 82 10 88 18C82 26 72 20.5 66 23C62 25 56 30 48 30H2Z" fill="#C39444" stroke="#4A3012" stroke-width="2" stroke-linejoin="round"/>' +
  '<path d="M4 8H48C54 8 59 11.5 63 13.5H4Z" fill="#E6C374" opacity="0.75"/>' +
  '<path d="M4 22H63C59 24.5 54 28 48 28H4Z" fill="#865E24" opacity="0.58"/>' +
  '<path d="M6 11H46C52 11 57 14.5 61 16.5C64 18 68 18 72 18C68 18 64 18 61 19.5C57 21.5 52 25 46 25H6" fill="none" stroke="#F8E7B2" stroke-width="1.1" opacity="0.7"/>' +
  '<circle cx="16" cy="18" r="2.6" fill="#5E4016"/><circle cx="34" cy="18" r="2.2" fill="#5E4016"/>' +
  '<circle cx="48" cy="18" r="3" fill="#EBD08A" stroke="#5E4016" stroke-width="1.2"/>' +
  '<circle cx="96" cy="18" r="9.5" fill="#C39444" stroke="#4A3012" stroke-width="2"/>' +
  '<circle cx="96" cy="18" r="4.5" fill="#F8E7B2" stroke="#5E4016" stroke-width="1.1"/>' +
  '</svg>';

export const BOOK_WINTER_BOUGH_SVG =
  '<svg viewBox="0 0 120 96" aria-hidden="true">' +
  '<g stroke="#4E341F" stroke-width="1.25" stroke-linejoin="round" stroke-linecap="round">' +
  // Pine branch stems & needles
  '<path d="M8 82C22 50 48 26 98 14" fill="none" stroke="#5C3D24" stroke-width="2.2"/>' +
  '<path d="M18 64C20 48 28 36 38 28C32 42 28 54 18 64Z" fill="#467257"/>' +
  '<path d="M36 42C44 26 56 18 70 14C60 28 48 36 36 42Z" fill="#59896B"/>' +
  '<path d="M52 28C66 24 82 24 96 30C80 34 66 34 52 28Z" fill="#3D684E"/>' +
  '<path d="M16 48C8 34 10 20 18 12C22 24 22 36 16 48Z" fill="#3B634A"/>' +
  // Holly leaves
  '<path d="M30 22C24 16 26 8 34 8C36 14 40 16 44 16C40 22 36 24 30 22Z" fill="#336243"/>' +
  '<path d="M12 68C6 60 8 52 16 52C18 58 22 60 26 60C22 66 18 68 12 68Z" fill="#336243"/>' +
  // Pinecone
  '<g transform="translate(26,40) rotate(-32)">' +
  '<ellipse cx="0" cy="0" rx="8.5" ry="12" fill="#8D5B34"/>' +
  '<path d="M-6 -6L0 -1L6 -6M-7 0L0 5L7 0M-6 6L0 10L6 6" fill="none" stroke="#533219" stroke-width="1.3"/>' +
  '<path d="M-4 -8Q0 -5 4 -8M-5 -2Q0 1 5 -2M-4 4Q0 7 4 4" fill="none" stroke="#C59262" stroke-width="0.9" opacity="0.7"/>' +
  '</g>' +
  // Decorative swirl
  '<path d="M58 14C78 8 98 10 112 22C102 18 92 20 88 26" fill="none" stroke="#9B754B" stroke-width="1.2"/>' +
  '<path d="M12 76C8 84 12 90 20 92" fill="none" stroke="#9B754B" stroke-width="1.2"/>' +
  // Red winter berries
  '<circle cx="42" cy="19" r="3.4" fill="#B93B30"/>' +
  '<circle cx="48" cy="24" r="3.1" fill="#CA493B"/>' +
  '<circle cx="38" cy="25" r="2.9" fill="#A63026"/>' +
  '<circle cx="20" cy="59" r="3.1" fill="#B93B30"/>' +
  '<circle cx="25" cy="64" r="2.7" fill="#CA493B"/>' +
  // Tiny snow flecks on needles
  '<ellipse cx="55" cy="19" rx="5" ry="2" fill="#FBF8EE" stroke="none" opacity="0.88"/>' +
  '<ellipse cx="29" cy="31" rx="4.2" ry="1.8" fill="#FBF8EE" stroke="none" opacity="0.85"/>' +
  '</g>' +
  '</svg>';

export const STORYBOOK_RIBBON_SVG =
  '<svg viewBox="0 0 380 68" aria-hidden="true">' +
  // Folded ribbon tails behind main banner
  '<path d="M2 22L44 18V54L4 58L19 40Z" fill="#DFC89E" stroke="#6B4728" stroke-width="2" stroke-linejoin="round"/>' +
  '<path d="M378 22L336 18V54L376 58L361 40Z" fill="#DFC89E" stroke="#6B4728" stroke-width="2" stroke-linejoin="round"/>' +
  '<path d="M44 18L56 26L44 54Z" fill="#B8996C" stroke="#6B4728" stroke-width="1.5" stroke-linejoin="round"/>' +
  '<path d="M336 18L324 26L336 54Z" fill="#B8996C" stroke="#6B4728" stroke-width="1.5" stroke-linejoin="round"/>' +
  // Gently arched main parchment banner
  '<path d="M40 16C116 4 264 4 340 16L342 54C264 42 116 42 38 54Z" fill="#FAF1DC" stroke="#6B4728" stroke-width="2.4" stroke-linejoin="round"/>' +
  '<path d="M48 21C118 10 262 10 332 21" fill="none" stroke="#CFAF82" stroke-width="1.2" stroke-linecap="round"/>' +
  '<path d="M47 48C118 37 262 37 333 48" fill="none" stroke="#CFAF82" stroke-width="1.2" stroke-linecap="round"/>' +
  '</svg>';

export const CHAPTER_LOCK_SVG =
  '<svg viewBox="0 0 28 32" aria-hidden="true">' +
  '<path d="M8.5 14V9.5C8.5 6.2 11 4 14 4C17 4 19.5 6.2 19.5 9.5V14" fill="none" stroke="#5A4024" stroke-width="2.8" stroke-linecap="round"/>' +
  '<rect x="5" y="13" width="18" height="15" rx="3" fill="#CFA15A" stroke="#5A4024" stroke-width="2"/>' +
  '<path d="M7.5 15.5H20.5" stroke="#F6E2AE" stroke-width="1.2" opacity="0.75"/>' +
  '<circle cx="14" cy="19.5" r="2.2" fill="#462C14"/>' +
  '<path d="M13 20.5L12.5 24.5H15.5L15 20.5Z" fill="#462C14"/>' +
  '</svg>';

export const ENDLESS_STAMP_SVG =
  '<svg viewBox="0 0 64 48" aria-hidden="true">' +
  '<rect x="0" y="0" width="64" height="48" fill="#89BEDF"/>' +
  '<circle cx="48" cy="12" r="7" fill="#FFE6A4" opacity="0.9"/>' +
  '<path d="M0 38L16 18L28 30L42 12L64 38V48H0Z" fill="#5A83A1" stroke="#364D60" stroke-width="1.2" stroke-linejoin="round"/>' +
  '<path d="M16 18L22 25L18.5 23.5L16 26L13.5 23.5L10 25Z" fill="#FBF8F0"/>' +
  '<path d="M42 12L49 21L45 19.5L42 22.5L39 19.5L35 21Z" fill="#FBF8F0"/>' +
  '<path d="M0 40C18 34 40 36 64 42V48H0Z" fill="#F5F0E3"/>' +
  '<path d="M22 36C27 33 34 39 39 36" fill="none" stroke="#C47A38" stroke-width="2" stroke-linecap="round"/>' +
  '</svg>';

export const SETTINGS_GEAR_SVG =
  '<svg viewBox="0 0 28 28" aria-hidden="true">' +
  '<path d="M14 2.5L16 5.2L19.2 4.3L19.7 7.6L23 8.4L21.9 11.6L24.5 14L21.9 16.4L23 19.6L19.7 20.4L19.2 23.7L16 22.8L14 25.5L12 22.8L8.8 23.7L8.3 20.4L5 19.6L6.1 16.4L3.5 14L6.1 11.6L5 8.4L8.3 7.6L8.8 4.3L12 5.2Z" fill="#8C6239" stroke="#472D17" stroke-width="1.4" stroke-linejoin="round"/>' +
  '<circle cx="14" cy="14" r="4.4" fill="#EFE0C2" stroke="#472D17" stroke-width="1.5"/>' +
  '</svg>';

export const OPEN_BOOK_ICON_SVG =
  '<svg viewBox="0 0 24 20" aria-hidden="true">' +
  '<path d="M2 4C5 2.5 9 3 12 5C15 3 19 2.5 22 4V16C19 14.5 15 15 12 17C9 15 5 14.5 2 16Z" fill="#FBF3E0" stroke="#5A391E" stroke-width="1.7" stroke-linejoin="round"/>' +
  '<line x1="12" y1="5" x2="12" y2="17" stroke="#5A391E" stroke-width="1.5"/>' +
  '<path d="M5 7.5H9.5M5 10.5H9.5M14.5 7.5H19M14.5 10.5H19" stroke="#9B754B" stroke-width="1.1" stroke-linecap="round"/>' +
  '</svg>';

export const COVER_BACK_FLOURISH_SVG =
  '<svg viewBox="0 0 120 96" aria-hidden="true">' +
  '<g stroke="#4E341F" stroke-linecap="round" stroke-linejoin="round">' +
  // Delicate curved botanical vine tendrils along top & left edges
  '<path d="M40 22C62 7 88 8 111 19" fill="none" stroke="#8C6239" stroke-width="1.35"/>' +
  '<path d="M72 12C82 9 92 12 96 20" fill="none" stroke="#9B754B" stroke-width="1.15"/>' +
  '<path d="M18 54C9 68 11 83 22 91" fill="none" stroke="#8C6239" stroke-width="1.35"/>' +
  '<path d="M17 70C14 78 16 84 22 86" fill="none" stroke="#9B754B" stroke-width="1.1"/>' +
  '<path d="M32 63C28 73 22 79 14 79" fill="none" stroke="#9B754B" stroke-width="1.1"/>' +
  // Pine branch & fanning evergreen needles behind upper-right of arrow
  '<path d="M38 35C54 24 72 18 89 17" fill="none" stroke="#5C3D24" stroke-width="2.1"/>' +
  '<g stroke="#32503D" stroke-width="1.35">' +
  '<path d="M48 28L46 13M52 26L56 10M56 24L64 11M62 22L72 12M68 20L80 12M75 18L88 14" fill="none"/>' +
  '<path d="M51 30L61 24M58 27L70 23M66 24L79 22M74 21L87 21" fill="none" stroke="#4F7E62"/>' +
  '<path d="M45 31L40 19M41 32L32 23" fill="none" stroke="#3E6B50"/>' +
  '</g>' +
  '<path d="M44 33C45 20 53 12 63 10C57 20 51 28 44 33Z" fill="#467257" stroke-width="1.1"/>' +
  '<path d="M56 28C63 17 74 12 86 13C76 21 66 26 56 28Z" fill="#59896B" stroke-width="1.1"/>' +
  '<path d="M62 30C71 24 81 24 91 28C80 32 71 33 62 30Z" fill="#3D684E" stroke-width="1.1"/>' +
  // Subtle snow flecks on pine sprig
  '<ellipse cx="64" cy="18" rx="4.2" ry="1.6" fill="#FBF8EE" stroke="none" opacity="0.88"/>' +
  '<ellipse cx="47" cy="24" rx="3.4" ry="1.3" fill="#FBF8EE" stroke="none" opacity="0.84"/>' +
  // Small red winter berries tucked beside arrow
  '<circle cx="43" cy="21" r="3.4" fill="#B93B30" stroke-width="1.2"/>' +
  '<circle cx="49" cy="26" r="3.1" fill="#CA493B" stroke-width="1.2"/>' +
  '<circle cx="38" cy="27" r="2.7" fill="#A63026" stroke-width="1.15"/>' +
  '<circle cx="42" cy="19.8" r="0.9" fill="#F6C5BC" stroke="none"/>' +
  '<circle cx="48" cy="24.8" r="0.85" fill="#F6C5BC" stroke="none"/>' +
  // Foreground ornate carved-wood & antique-gold curved left arrow
  '<path d="M12 46C17 39 27 32 39 26C41 25 43.2 26.5 42.6 28.8L40.4 37.8C58.5 34.8 75.5 39.2 80.6 50.8C85.2 61.2 79.4 72.2 68.5 74.2C61.2 75.5 55.2 70.6 56.2 64.6C56.9 60.4 60.8 58 64.5 59.4C67.4 60.5 68.4 63.8 66.8 65.8C65.4 67.5 63.2 67.2 62.5 65.6C61.8 64.2 63.2 63 64.2 63.6C64.2 61.4 61.2 60.8 59.8 63.1C58.2 65.8 60.8 69.8 65.8 69.4C72.4 68.8 75.8 61.8 72.6 55.2C68.6 46.8 54.6 44.2 38.6 49.4L40.8 58.6C41.4 61 39 62.8 36.8 61.6C26.5 56.2 17.5 51.6 12 46Z" fill="#D59A46" stroke="#4A2E16" stroke-width="2.2"/>' +
  // Lower bevel wood shading inside arrow tail & head
  '<path d="M15.8 46.2C21.2 50.6 29.2 55 37.2 59.1L35.4 51.2C35.1 49.9 35.8 48.6 37 48.2C53.6 42.6 69.6 44.8 74.8 54.5C77.4 59.4 76.2 65.4 72.5 68.8C78.4 66.4 81.2 59.2 78.2 52.2C73.8 42.2 58.4 37.6 40.6 41.2L38.2 31.2L39.6 44.2C30.8 45.2 21.8 45.8 15.8 46.2Z" fill="#9E6A30" opacity="0.58" stroke="none"/>' +
  // Warm antique-gold highlight ridge along upper curve & arrowhead
  '<path d="M16.5 44.4C22.4 38.4 30.8 32.8 39.2 28.8" fill="none" stroke="#F4D384" stroke-width="1.8"/>' +
  '<path d="M40.6 40.4C56.6 37.4 72.4 40.8 77.6 51.2C80.8 57.6 78.6 66.4 71.2 70.6" fill="none" stroke="#F4D384" stroke-width="1.45" opacity="0.88"/>' +
  // Decorative carved inner dots & spine line
  '<path d="M23 46C38 41.2 56 39.4 68.5 46.5" fill="none" stroke="#5A361A" stroke-width="1.25" stroke-dasharray="1 5"/>' +
  '<circle cx="29.5" cy="44.8" r="2.2" fill="#F2CE7D" stroke="#5A361A" stroke-width="1.05"/>' +
  '<circle cx="65.2" cy="64.8" r="1.5" fill="#F2CE7D" stroke="#5A361A" stroke-width="0.9"/>' +
  '</g>' +
  '</svg>';

export const BOOKMARK_CORD_SVG =
  '<svg viewBox="0 0 80 76" aria-hidden="true">' +
  '<path d="M28 0C30 22 36 38 40 50C44 38 50 22 52 0" fill="none" stroke="#8C663F" stroke-width="6.5" stroke-linecap="round"/>' +
  '<path d="M28 0C30 22 36 38 40 50C44 38 50 22 52 0" fill="none" stroke="#C8A373" stroke-width="2.4" stroke-dasharray="5 4" stroke-linecap="round"/>' +
  '<ellipse cx="40" cy="54" rx="11" ry="8" fill="#8C663F" stroke="#4D3117" stroke-width="1.5"/>' +
  '<ellipse cx="40" cy="54" rx="5.5" ry="3.8" fill="#C9A26B" stroke="#4D3117" stroke-width="1"/>' +
  '</svg>';

export const BOOKMARK_TASSEL_SVG =
  '<svg viewBox="0 0 60 66" aria-hidden="true">' +
  '<path d="M30 0V16" stroke="#8C663F" stroke-width="4" stroke-linecap="round"/>' +
  '<rect x="22" y="13" width="16" height="8" rx="3" fill="#B98E55" stroke="#4D3117" stroke-width="1.5"/>' +
  '<path d="M23 21L13 58C20 62 40 62 47 58L37 21Z" fill="#C7A26B" stroke="#5A3A1B" stroke-width="1.6" stroke-linejoin="round"/>' +
  '<path d="M26 22L20 59M30 22V60M34 22L40 59" stroke="#8D663A" stroke-width="1.2" stroke-linecap="round"/>' +
  '</svg>';

export const BOOKMARK_CORNER_SVG =
  '<svg viewBox="0 0 42 42" aria-hidden="true">' +
  '<path d="M4 38V12C4 7.5 7.5 4 12 4H38" fill="none" stroke="#8D663E" stroke-width="1.4" stroke-linecap="round"/>' +
  '<path d="M8 22C13 18 18 13 22 8" fill="none" stroke="#4B7558" stroke-width="1.4" stroke-linecap="round"/>' +
  '<path d="M10 15C14 14 17 17 16 21C12 20 9 18 10 15Z" fill="#528264" stroke="#4A321D" stroke-width="0.9"/>' +
  '<circle cx="10" cy="10" r="2.2" fill="#B93B30" stroke="#4A321D" stroke-width="0.9"/>' +
  '<circle cx="24" cy="8" r="1.6" fill="#C98D3E"/>' +
  '<circle cx="8" cy="24" r="1.6" fill="#C98D3E"/>' +
  '</svg>';

export const CONTROLS_TILT_SVG =
  '<svg viewBox="0 0 180 78" aria-hidden="true">' +
  // Left tilted phone
  '<g transform="translate(52,40) rotate(-18)">' +
  '<rect x="-15" y="-25" width="30" height="50" rx="5" fill="#463E38" stroke="#2C221A" stroke-width="1.8"/>' +
  '<rect x="-12" y="-20" width="24" height="39" rx="2" fill="#DCECF6"/>' +
  '<path d="M-12 6L-2 -6L12 10V19H-12Z" fill="#7D9FB5"/>' +
  '<circle cx="0" cy="22" r="1.6" fill="#A99E93"/>' +
  '</g>' +
  // Curved sway arrow between phones
  '<path d="M68 18C84 10 96 10 112 18" fill="none" stroke="#B77832" stroke-width="2.4" stroke-linecap="round"/>' +
  '<path d="M72 13L66 19L74 21M108 13L114 19L106 21" fill="none" stroke="#B77832" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>' +
  // Right tilted phone
  '<g transform="translate(128,40) rotate(18)">' +
  '<rect x="-15" y="-25" width="30" height="50" rx="5" fill="#463E38" stroke="#2C221A" stroke-width="1.8"/>' +
  '<rect x="-12" y="-20" width="24" height="39" rx="2" fill="#DCECF6"/>' +
  '<path d="M-12 6L2 -8L12 10V19H-12Z" fill="#7D9FB5"/>' +
  '<circle cx="0" cy="22" r="1.6" fill="#A99E93"/>' +
  '</g>' +
  '</svg>';

export const CONTROLS_TOUCH_SVG =
  '<svg viewBox="0 0 180 78" aria-hidden="true">' +
  '<rect x="34" y="10" width="112" height="58" rx="8" fill="#463E38" stroke="#2C221A" stroke-width="2"/>' +
  '<rect x="42" y="15" width="96" height="48" rx="3" fill="#DFEFF7"/>' +
  '<path d="M42 52C64 36 86 30 90 15C96 30 114 38 138 52V63H42Z" fill="#F8F4EA"/>' +
  '<path d="M72 63L86 24M108 63L94 24" stroke="#9CC0D4" stroke-width="1.5"/>' +
  // Drag arrow left/right
  '<path d="M62 40H118" stroke="#B77832" stroke-width="2.8" stroke-linecap="round"/>' +
  '<path d="M68 34L60 40L68 46M112 34L120 40L112 46" fill="none" stroke="#B77832" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>' +
  // Subtle concentric touch rings
  '<circle cx="90" cy="40" r="8" fill="rgba(232,175,86,0.38)" stroke="#B77832" stroke-width="1.4"/>' +
  '<circle cx="90" cy="40" r="3.5" fill="#C24B36"/>' +
  '</svg>';

export const CONTROLS_KEYBOARD_SVG =
  '<svg viewBox="0 0 180 74" aria-hidden="true">' +
  // W/Space hint key above center
  '<rect x="64" y="8" width="52" height="20" rx="5" fill="#FBF3E0" stroke="#6B4728" stroke-width="1.8"/>' +
  '<rect x="66" y="10" width="48" height="14" rx="3" fill="#FFFDF6"/>' +
  // A / S / D keys
  '<rect x="44" y="34" width="28" height="28" rx="5" fill="#FBF3E0" stroke="#6B4728" stroke-width="1.8"/>' +
  '<rect x="76" y="34" width="28" height="28" rx="5" fill="#FBF3E0" stroke="#6B4728" stroke-width="1.8"/>' +
  '<rect x="108" y="34" width="28" height="28" rx="5" fill="#FBF3E0" stroke="#6B4728" stroke-width="1.8"/>' +
  // Directional arrows carved inside keys
  '<path d="M90 13L85 21H95Z" fill="#6B4728"/>' +
  '<path d="M62 48L54 43V53Z" fill="#B74A33"/>' +
  '<path d="M90 54L85 44H95Z" fill="#3C6B82"/>' +
  '<path d="M118 48L126 43V53Z" fill="#B74A33"/>' +
  '</svg>';
