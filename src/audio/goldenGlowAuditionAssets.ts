/// <reference types="vite/client" />
import goldenGlowCelestaUrl from './assets/golden_glow_celesta.mp3';
import goldenGlowHarpUrl from './assets/golden_glow_harp.mp3';
import goldenGlowSleighChimeUrl from './assets/golden_glow_sleigh_chime.mp3';
import goldenGlowWindChimeUrl from './assets/golden_glow_wind_chime.mp3';
import type { GoldenGlowSampleManifest } from './types';

/**
 * Full CC0 1.0 `golden_glow` audition manifest for the standalone Sound Mixer (`sound-mixer.html`).
 * Intentionally excluded from `src/audio/index.ts` and `src/main.ts` so production `dist/`
 * bundles only `golden_glow_harp.mp3`.
 */
export const AUDITION_GOLDEN_GLOW_SAMPLES: GoldenGlowSampleManifest = {
  harp_pluck: goldenGlowHarpUrl,
  celesta_gliss: goldenGlowCelestaUrl,
  wind_chime: goldenGlowWindChimeUrl,
  sleigh_chime: goldenGlowSleighChimeUrl,
};
