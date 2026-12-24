/// <reference types="vite/client" />
import type { CampaignBand } from '../content/campaignLevels';
import coverSceneUrl from './assets/coverScene.jpg?q=82&format=webp';
import helpHazardsUrl from './assets/helpHazards.jpg?q=82&format=webp';
import helpMissionUrl from './assets/helpMission.jpg?q=82&format=webp';
import menuVistaUrl from './assets/menuVista.jpg?q=82&format=webp';
import stampBand1Url from './assets/stampBand1.jpg?q=82&format=webp';
import stampBand2Url from './assets/stampBand2.jpg?q=82&format=webp';
import stampBand3Url from './assets/stampBand3.jpg?q=82&format=webp';
import stampBand4Url from './assets/stampBand4.jpg?q=82&format=webp';
import { svgUse } from './svgSpriteSheet';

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

export const COVER_CLASP_KEYHOLE_SVG = svgUse('sg-sym-cover-keyhole');
export const COVER_CLASP_STRAP_SVG = svgUse('sg-sym-cover-strap');
