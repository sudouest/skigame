# Audio Samples (`src/audio/assets/`)

`skigame` uses a **hybrid native Web Audio engine**: procedural synthesis powers continuous ski/helicopter audio and percussive/effect cues, while `SampleBank` plays real acoustic recordings when bundled (with automatic procedural fallbacks if missing or failing to decode).

## Bundled Samples

| Cue Group | Files | Source / License | Procedural Fallback |
| :--- | :--- | :--- | :--- |
| Chapter end sting (`chapter_fanfare`) | `chapter_end_harp.mp3`, `chapter_end_sleigh.mp3`, `chapter_end_bell.mp3` | Harp flourish (`nathanmanaker`), sleigh bells + D-major windchime (`VCSL` + `deadrobotmusic`), short village bell motif (`alpine_bell.mp3`) (`2.50–3.25 s`, mono 44.1 kHz 128 kbps MP3, `-3.2..-3.5 dBFS`; random on `GOAL_REACHED`) | Wedding church-bell peal (`alpine_bell.mp3`) |
| Church bells fallback (`chapter_fanfare`) | `alpine_bell.mp3` | Isolated reference-video bronze bell (`372.0 Hz`, mono 44.1 kHz 128 kbps MP3, `-2.7 dBFS` — see `CREDITS.md`) | Chowning FM bronze bell + split-mode partials + clapper transient |
| Present delivery — Multi-child cheer (`children_cheer`) | `children_cheer_1.mp3`, `children_cheer_2.mp3`, `children_cheer_3.mp3` | Freesound `craigsmith` (×2) & `mrrap4food` (CC0 1.0, `1.65–1.75 s`, mono 44.1 kHz 128 kbps MP3, `-2.9..-3.4 dBFS`; sequential 3-clip rotation on `sled_duo` / `village_plaza`) | Sleigh-bells + joyful harmonic chime cascade |
| Present delivery — Single-child cheer (`soloCheerSamples`) | `child_cheer_solo_1.mp3`, `child_cheer_solo_2.mp3`, `child_cheer_solo_3.mp3` | Freesound `MrFossy` (*"Yay!"*), `LadyImperatrix` (*"Woohoo!"*), `tab.tmg020` (*"Oh boy!"*) (CC0 1.0, `0.83–1.04 s`, mono 44.1 kHz 128 kbps MP3, `-3.4..-3.5 dBFS`; sequential 3-clip rotation on `child_solo`) | Falls back to `children_cheer` or procedural chime cascade |
| Present delivery — Wrapping paper (`deliveryPaperSamples`) | `deliver_paper_1.mp3`, `deliver_paper_2.mp3` | BigSoundBank `0785` *"Paper"* stitched `3.0 s` continuous unwrapping (CC0 1.0, mono 44.1 kHz 128 kbps MP3, `~-3.5 dBFS`; played `0.55..2.75 s` by parcel count, layered under cheer at `80 ms` offset) | Sleigh-bells + joyful harmonic chime cascade (when neither layer loads) |
| Present pickup — Sack (`present_pickup`, default `'sack_plop'`) | `pickup_sack_1.mp3`, `pickup_sack_2.mp3` | BigSoundBank `0576` *"Canvas bag on floor"* cleaned single-drop takes (CC0 1.0, mono 44.1 kHz 128 kbps MP3, `-2.9 dBFS`) | Ribbon zip + soft hollow cloth-sack plop |
| Present pickup — Paper (`present_pickup`, `'paper_pop'`) | `pickup_paper_1.mp3`, `pickup_paper_2.mp3` | BigSoundBank `0785` *"Paper"* (CC0 1.0, mono 44.1 kHz 128 kbps MP3, `~-3 dBFS`) | Hollow pop + filtered wrapping-paper crinkle noise bursts |
| Present pickup — Sleigh (`present_pickup`, `'sleigh_shake'`) | `sleigh_pickup_1.mp3`, `sleigh_pickup_2.mp3` | VCSL Sleigh Bells shakes (CC0 1.0, mono 44.1 kHz 128 kbps MP3, `~-3 dBFS`) | Layered metallic sleigh-jingle noise bursts |
| Golden Glow chime (`golden_glow`, default `'harp_pluck'`) | `golden_glow_harp.mp3` | VCSL Concert Harp ascending Cmaj9 pluck roll (CC0 1.0, `1.10 s`, mono 44.1 kHz 128 kbps MP3, `-3.7 dB`, runtime gain `0.098`) | Ascending pentatonic synth arpeggio (`'synth'` or missing clip) |
| Timeout / Sundown call (`timeout_whiteout`, default `'alpine_horn'`) | `timeout_alpine_horn.mp3` | VSCO-2-CE French horn dusk call `C4 → A3 → F3` + soft valley echoes (CC0 1.0, `2.50 s`, mono 44.1 kHz 128 kbps MP3, `-3.8 dB`, runtime gain `0.14`) | Descending dusk bell / wind-chime synth cadence |
| Whiteout & Angels (`whiteout_angels`) | `timeout_whiteout_swell.mp3` | Winter snow wind (`TRP/574564`) + warm angel choir (`BuytheField/434700`) + VCSL mark-tree shimmer (CC0 1.0, `4.75 s`, mono 44.1 kHz 128 kbps MP3, `-3.8 dB`, runtime gain `0.14`; timed to end as angels vanish) | Soft filtered wind swell + sustained F-major sine pad |

## Encoding & Normalization Spec

- **Format:** **Mono, 44.1 kHz MP3 @ 96–128 kbps** (~5–48 KB per clip).
  - **Do not rely on `.ogg` alone:** iOS Safari does not decode Ogg Vorbis/Opus via `AudioContext.decodeAudioData()`. MP3 plays universally across desktop browsers, iOS Safari, and Android Chrome with a single asset per clip.
- **Levels & trimming:** Peak-normalize to **`-3 dBFS`** and trim leading silence so cues trigger tightly on impact/delivery.
- **Licensing:** CC0 / public domain or original recordings only. Document any added third-party clips (source, author, license) in `src/audio/assets/CREDITS.md`.

## Wiring with Vite `base: '/skigame/'`

Always import clips via Vite static ES imports (with `/// <reference types="vite/client" />`) rather than hardcoding root-relative paths, so Vite automatically rewrites asset URLs under `/skigame/assets/...` in `dist/`:

Pass `sampleManifest` (`DEFAULT_SAMPLE_MANIFEST`), `handbellSamples` (`DEFAULT_HANDBELL_SAMPLES`), `pickupSamples` (`DEFAULT_PICKUP_SAMPLES`), `deliveryPaperSamples` (`DEFAULT_DELIVERY_PAPER_SAMPLES`), and `soloCheerSamples` (`DEFAULT_SOLO_CHEER_SAMPLES`) from `src/audio/handbellAssets.ts` into `new AudioEngine(eventBus, { sampleManifest, handbellSamples, pickupSamples, deliveryPaperSamples, soloCheerSamples })`. `SampleBank` fetches and decodes lazily after the first user gesture (`unlock()`) and falls back silently to procedural synths if any file is missing or fails to decode.
