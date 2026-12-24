/// <reference types="vite/client" />
import alpineBellUrl from './assets/alpine_bell.mp3';
import childCheerSolo1Url from './assets/child_cheer_solo_1.mp3';
import childCheerSolo2Url from './assets/child_cheer_solo_2.mp3';
import childCheerSolo3Url from './assets/child_cheer_solo_3.mp3';
import childrenCheer1Url from './assets/children_cheer_1.mp3';
import childrenCheer2Url from './assets/children_cheer_2.mp3';
import childrenCheer3Url from './assets/children_cheer_3.mp3';
import deliverPaper1Url from './assets/deliver_paper_1.mp3';
import deliverPaper2Url from './assets/deliver_paper_2.mp3';
import chapterEndBellUrl from './assets/chapter_end_bell.mp3';
import chapterEndHarpUrl from './assets/chapter_end_harp.mp3';
import chapterEndSleighUrl from './assets/chapter_end_sleigh.mp3';
import goldenGlowHarpUrl from './assets/golden_glow_harp.mp3';
import pickupPaper1Url from './assets/pickup_paper_1.mp3';
import pickupPaper2Url from './assets/pickup_paper_2.mp3';
import pickupSack1Url from './assets/pickup_sack_1.mp3';
import pickupSack2Url from './assets/pickup_sack_2.mp3';
import sleighPickup1Url from './assets/sleigh_pickup_1.mp3';
import sleighPickup2Url from './assets/sleigh_pickup_2.mp3';
import timeoutAlpineHornUrl from './assets/timeout_alpine_horn.mp3';
import timeoutWhiteoutSwellUrl from './assets/timeout_whiteout_swell.mp3';
import type {
  GoldenGlowSampleManifest,
  PickupSampleManifest,
  PitchedSampleSpec,
  SampleManifest,
  TimeoutSampleManifest,
} from './types';

/**
 * Isolated cast-bronze bell strike from the reference video.
 * DFT-verified strike pitch is ~372.0 Hz (~F#4); kept as procedural/bell-sample fallback.
 */
export const DEFAULT_HANDBELL_SAMPLES: readonly PitchedSampleSpec[] = [
  { url: alpineBellUrl, rootHz: 372.0 },
];

/**
 * Bundled CC0 1.0 / reference-bell chapter-completion stings (`Harp`, `Sleigh + Chime`, `Village Bell`).
 * One is chosen at random on `GOAL_REACHED`; all three can be previewed in the QA drawer.
 */
export const DEFAULT_FANFARE_SAMPLES: readonly string[] = [
  chapterEndHarpUrl,
  chapterEndSleighUrl,
  chapterEndBellUrl,
];

/**
 * Active in-game CC0 1.0 `golden_glow` sample (`harp_pluck`, calibrated runtime gain `0.098`).
 * Additional audition candidates live in `goldenGlowAuditionAssets.ts` so they are omitted from `dist/`.
 */
export const DEFAULT_GOLDEN_GLOW_SAMPLES: GoldenGlowSampleManifest = {
  harp_pluck: goldenGlowHarpUrl,
};

/**
 * Active in-game CC0 1.0 timeout sequence samples (`alpine_horn` + `4.75 s` `whiteout_swell`).
 * Audition-only alternatives (`vespers_bell`, `harp_sigh`, `music_box`) live in `timeoutAuditionAssets.ts`
 * so they are omitted from production `dist/`.
 */
export const DEFAULT_TIMEOUT_SAMPLES: TimeoutSampleManifest = {
  alpine_horn: timeoutAlpineHornUrl,
  whiteout_swell: timeoutWhiteoutSwellUrl,
};

/**
 * Bundled CC0 1.0 round-robin acoustic foley clips for all 3 `present_pickup` presets.
 * See `src/audio/assets/CREDITS.md` for full source & processing notes.
 */
export const DEFAULT_PICKUP_SAMPLES: PickupSampleManifest = {
  paper_pop: [pickupPaper1Url, pickupPaper2Url],
  sleigh_shake: [sleighPickup1Url, sleighPickup2Url],
  sack_plop: [pickupSack1Url, pickupSack2Url],
};

/**
 * Bundled CC0 1.0 `3.0 s` wrapping-paper unwrapping clips layered under cheering
 * on `PRESENT_DELIVERED`, scaled in duration proportionally to parcel count (`0.55..2.75 s`).
 */
export const DEFAULT_DELIVERY_PAPER_SAMPLES: readonly string[] = [
  deliverPaper1Url,
  deliverPaper2Url,
];

/**
 * Bundled CC0 1.0 single-child cheering clips (`"Yay!"`, `"Woohoo!"`, `"Oh boy!"`)
 * rotated sequentially on `'child_solo'` delivery zones (`childVisuals.length === 1`).
 */
export const DEFAULT_SOLO_CHEER_SAMPLES: readonly string[] = [
  childCheerSolo1Url,
  childCheerSolo2Url,
  childCheerSolo3Url,
];

/**
 * Bundled CC0 1.0 multi-child cheering clips rotated sequentially on `'sled_duo'` / `'village_plaza'`.
 */
export const DEFAULT_SAMPLE_MANIFEST: SampleManifest = {
  children_cheer: [childrenCheer1Url, childrenCheer2Url, childrenCheer3Url],
};
