/// <reference types="vite/client" />
import timeoutAlpineHornUrl from './assets/timeout_alpine_horn.mp3';
import timeoutHarpSighUrl from './assets/timeout_harp_sigh.mp3';
import timeoutMusicBoxUrl from './assets/timeout_music_box.mp3';
import timeoutVespersBellUrl from './assets/timeout_vespers_bell.mp3';
import timeoutWhiteoutSwellUrl from './assets/timeout_whiteout_swell.mp3';
import type { TimeoutSampleManifest } from './types';

/**
 * Full CC0 1.0 `timeout_whiteout` audition manifest for the standalone Sound Mixer (`sound-mixer.html`).
 * Intentionally excluded from `src/audio/index.ts` and `src/main.ts` so production `dist/`
 * stays lean while the in-game default remains `'synth'`.
 */
export const AUDITION_TIMEOUT_SAMPLES: TimeoutSampleManifest = {
  vespers_bell: timeoutVespersBellUrl,
  harp_sigh: timeoutHarpSighUrl,
  alpine_horn: timeoutAlpineHornUrl,
  music_box: timeoutMusicBoxUrl,
  whiteout_swell: timeoutWhiteoutSwellUrl,
};
