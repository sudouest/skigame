# Audio Asset Credits

## Bundled Cast-Bronze Bell Sample (`alpine_bell.mp3`, fallback)

- **Asset:** `alpine_bell.mp3` (isolated single bronze bell strike; used as procedural/bell-sample fallback if `fanfare_*.mp3` clips are not loaded)
- **Source:** User-provided reference video (`authenticated_video_d583e8063bc2ac6f74f1d6356f312f54bfea3d204784c0c2a18760907bf2e569.mp4`, Strike 1 at `2.705 s..5.205 s`)
- **Measured Strike Pitch:** `~372.0 Hz` (~`F#4`)
- **Processing:** Mono `44.1 kHz` resample, `-5 dB` pre-gain (`-2.7 dBFS` peak, zero clipping), `110 Hz` 2nd-order highpass, `3 ms` fade-in, `0.45 s` half-sine fade-out starting at `2.05 s`, encoded mono `44.1 kHz` MP3 @ `128 kbps` (`~40 KB`).

## Bundled Chapter-Completion Stings (`chapter_end_harp.mp3`, `chapter_end_sleigh.mp3`, `chapter_end_bell.mp3`)

- **Role:** One chosen at random on `GOAL_REACHED` (`chapter_fanfare`); all three can be previewed directly from the QA drawer (`Chapter SFX: Harp | Sleigh | Bell`).
- **Assets & Sources:**
  - `chapter_end_harp.mp3` (`2.50 s`, `41 KB`, peak `-3.5 dB`, `mean -18.1 dB`): *"harp flourish"* by `nathanmanaker` — <https://freesound.org/people/nathanmanaker/sounds/486952/> (**CC0 1.0**, <http://creativecommons.org/publicdomain/zero/1.0/>)
  - `chapter_end_sleigh.mp3` (`2.84 s`, `46 KB`, peak `-3.2 dB`, `mean -20.7 dB`): layered VCSL `sleighbell2_shake1.wav` (**CC0 1.0**) + *"Windchime Chord 4 [D Major I Think]"* by `deadrobotmusic` — <https://freesound.org/people/deadrobotmusic/sounds/654709/> (**CC0 1.0**, <http://creativecommons.org/publicdomain/zero/1.0/>)
  - `chapter_end_bell.mp3` (`3.25 s`, `53 KB`, peak `-3.4 dB`, `mean -20.9 dB`): 5-strike village bell motif (`G4 → B4 → D5 → G4 + G3`) rendered from `alpine_bell.mp3` (`372.0 Hz` user-provided reference bronze bell).
- **Processing:** Mono `44.1 kHz`, gentle highpass (`60–120 Hz`), smooth half-sine fade-in/out, normalized via float32 WAV near `-3 dBFS` (zero clipping), encoded mono `44.1 kHz` MP3 @ `128 kbps`.

## Bundled `present_pickup` Foley Samples (All 3 Audition Presets)

All six clips are mono `44.1 kHz` MP3 @ `128 kbps` (`~5–9 KB` each), peak-normalized near **`-3 dBFS`** with zero clipping, tight onset, `3–4 ms` half-sine fade-in, and smooth half-sine fade-out tail.

### 1. Paper Crinkle (`pickup_paper_1.mp3`, `pickup_paper_2.mp3` — `'paper_pop'` preset)

- **Source:** BigSoundBank (`0785`, *"Paper"*) by Joseph Sardin — <https://bigsoundbank.com/detail-0785.html>
- **License:** Creative Commons Zero 1.0 Universal (**CC0 1.0**, public domain dedication — no attribution required)
- **Segments & Processing:**
  - `pickup_paper_1.mp3`: `2.63 s..3.02 s` (`0.39 s`), `+10.2 dB` pre-gain, `80 Hz` highpass, `3 ms` fade-in, `0.08 s` fade-out (`-2.9 dBFS` peak)
  - `pickup_paper_2.mp3`: `11.38 s..11.78 s` (`0.40 s`), `+9.0 dB` pre-gain, `80 Hz` highpass, `3 ms` fade-in, `0.08 s` fade-out (`-3.1 dBFS` peak)

### 2. Sleigh-Bell Shake (`sleigh_pickup_1.mp3`, `sleigh_pickup_2.mp3` — `'sleigh_shake'` preset)

- **Instrument:** Sleigh Bells (round-robin continuous shake pair)
- **Source:** Versilian Community Sample Library (VCSL) by Sam Gossner — <https://github.com/sgossner/VCSL>
- **License:** Creative Commons Zero 1.0 Universal (**CC0 1.0**, public domain dedication — no attribution required)
- **Source Files & Processing:**
  - `Idiophones/Struck Idiophones/Sleigh Bells/sleighbell1_shake1.wav` (`1.58 s..2.08 s`, `0.50 s`) → `sleigh_pickup_1.mp3` (`+24.6 dB` pre-gain, `80 Hz` highpass, `4 ms` fade-in, `0.12 s` fade-out, `-3.1 dBFS` peak)
  - `Idiophones/Struck Idiophones/Sleigh Bells/sleighbell2_shake1.wav` (`0.00 s..0.52 s`, `0.52 s`) → `sleigh_pickup_2.mp3` (`+27.8 dB` pre-gain, `80 Hz` highpass, `4 ms` fade-in, `0.12 s` fade-out, `-3.3 dBFS` peak)

### 3. Cloth Sack Plop (`pickup_sack_1.mp3`, `pickup_sack_2.mp3` — default `'sack_plop'` preset)

- **Source:** **BigSoundBank** (`0576`, *"Canvas bag on floor"*) by Joseph Sardin — <https://bigsoundbank.com/canvas-bag-on-floor-s0576.html>
- **License:** Creative Commons Zero 1.0 Universal (**CC0 1.0**, public domain dedication — no attribution required)
- **Cleanup & Processing:** Single clean drop takes only (removed the layered Kenney cloth room-slap track and trimmed before secondary floor bounces to eliminate multi-transient clutter and mismatching reflections):
  - `pickup_sack_1.mp3` (`0.21 s`): Drop 8 (`5.97 s..6.18 s`), `50 Hz` highpass, `+4 dB` low-shelf at `180 Hz`, `-5 dB` high-shelf at `1.1 kHz`, `2.2 kHz` lowpass, `3 ms` fade-in, `0.07 s` half-sine fade-out (`-2.9 dBFS` peak, `RMS -20.3 dB`, crest `7.4`)
  - `pickup_sack_2.mp3` (`0.21 s`): Drop 9 (`6.925 s..7.135 s`), same warm sculpted EQ & fade envelope (`-2.9 dBFS` peak, `RMS -18.7 dB`, crest `6.1`)

## Bundled Present-Delivery Samples (`PRESENT_DELIVERED`)

### 1. Wrapping-Paper Unwrapping (`deliver_paper_1.mp3`, `deliver_paper_2.mp3`)

- **Role:** Base unwrapping layer on `PRESENT_DELIVERED`, played with duration proportional to parcel count (`0.55 s` for 1 parcel up to `2.75 s` for 12+ parcels; runtime gain `0.82..0.94`).
- **Source:** BigSoundBank (`0785`, *"Paper"*) by Joseph Sardin — <https://bigsoundbank.com/detail-0785.html>
- **License:** Creative Commons Zero 1.0 Universal (**CC0 1.0**, public domain dedication — no attribution required)
- **Processing:** 11 distinct active crinkle bursts per variation, individually pre-leveled toward `-9 dBFS` peak (clamped `+16 dB` max), `80 Hz` highpass, stitched via `60 ms` half-sine `acrossfade`, trimmed to `3.00 s` with `4 ms` fade-in and `0.15 s` half-sine fade-out, normalized near `-3 dBFS`, encoded mono `44.1 kHz` MP3 @ `128 kbps` (`~48 KB` each):
  - `deliver_paper_1.mp3`: `3.00 s`, `-3.5 dBFS` peak
  - `deliver_paper_2.mp3`: `3.00 s`, `-3.4 dBFS` peak

### 2. Multi-Child Cheering (`children_cheer_1.mp3`, `children_cheer_2.mp3`, `children_cheer_3.mp3`)

- **Role:** Sequential 3-clip rotation for multi-child delivery zones (`sled_duo`, `village_plaza`), delayed `80 ms` after wrapping-paper onset (runtime gain `0.34..0.44`).
- **Sources (all verified CC0 1.0, <http://creativecommons.org/publicdomain/zero/1.0/>):**
  - `children_cheer_1.mp3` (`1.65 s`, `27 KB`, `-2.9 dBFS` peak, `mean -16.3 dB`): *"G29-61-Children Cheering.wav"* by `craigsmith` (USC Cinema archive) — <https://freesound.org/people/craigsmith/sounds/438421/> (`4.08 s..5.73 s`, slate skipped)
  - `children_cheer_2.mp3` (`1.65 s`, `27 KB`, `-2.9 dBFS` peak, `mean -15.5 dB`): *"S13-18 Large group of children cheer and yell at sports event.wav"* by `craigsmith` (USC Cinema archive) — <https://freesound.org/people/craigsmith/sounds/675109/> (`0.85 s..2.50 s`, slate skipped)
  - `children_cheer_3.mp3` (`1.75 s`, `28 KB`, `-3.4 dBFS` peak, `mean -20.8 dB`): *"Crowd Cheer , Smokin , kids laughing ,.mp3"* by `mrrap4food` — <https://freesound.org/people/mrrap4food/sounds/619022/> (`0.00 s..1.75 s`, cheerful group + applause)
- **Processing:** Mono `44.1 kHz`, `120 Hz` highpass, `7.5 kHz` lowpass, `8 ms` half-sine fade-in, `0.25 s` half-sine fade-out, normalized via float32 WAV near `-3 dBFS` (zero clipping), encoded mono `44.1 kHz` MP3 @ `128 kbps`.

### 3. Single-Child Cheering (`child_cheer_solo_1.mp3`, `child_cheer_solo_2.mp3`, `child_cheer_solo_3.mp3`)

- **Role:** Sequential 3-clip rotation for single-child delivery zones (`child_solo`, `childVisuals.length === 1`), delayed `80 ms` after wrapping-paper onset (runtime gain `0.32..0.40`).
- **Sources (all verified CC0 1.0, <http://creativecommons.org/publicdomain/zero/1.0/>):**
  - `child_cheer_solo_1.mp3` (`0.83 s`, `14 KB`, `-3.4 dBFS` peak, `mean -16.4 dB`): *"Voice_Child_WowCelebration.wav"* (*"Yay!"*) by `MrFossy` — <https://freesound.org/people/MrFossy/sounds/521900/> (`5.82 s..6.65 s`)
  - `child_cheer_solo_2.mp3` (`1.04 s`, `17 KB`, `-3.4 dBFS` peak, `mean -17.7 dB`): *"little girl saying woo hoo"* (*"Woohoo!"*) by `LadyImperatrix` — <https://freesound.org/people/LadyImperatrix/sounds/620397/> (`0.28 s..1.32 s`)
  - `child_cheer_solo_3.mp3` (`0.90 s`, `15 KB`, `-3.5 dBFS` peak, `mean -17.3 dB`): *"oh boy.m4a"* (*"Oh boy!"*) by `tab.tmg020` — <https://freesound.org/people/tab.tmg020/sounds/472873/> (`1.58 s..2.48 s`)
- **Processing:** Mono `44.1 kHz`, `120 Hz` highpass, `9.0 kHz` lowpass, `6–8 ms` half-sine fade-in, `0.14–0.16 s` half-sine fade-out, normalized via float32 WAV near `-3 dBFS` (zero clipping), encoded mono `44.1 kHz` MP3 @ `128 kbps`.

## Bundled `golden_glow` Samples (`GOLDEN_GLOW_ACTIVATED`)

All four clips are mono `44.1 kHz` MP3 @ `128 kbps` (`~18–19 KB` each), peak-normalized via float32 WAV (`-3.3 dBFS` target pre-MP3; zero clipping after encoding), with half-sine fade-in (`3–5 ms`) and smooth half-sine fade-out (`0.22 s`). `golden_glow_harp.mp3` (`'harp_pluck'`, calibrated runtime gain `0.098`) is the active in-game `golden_glow` chime shipped in production `dist/`; the other three remain in `src/audio/assets/` for Sound Mixer auditioning.

- `golden_glow_harp.mp3` (**active in-game default**, `'harp_pluck'`, `1.10 s`, `18.4 KB`, peak `-3.7 dB`, `mean -19.2 dB`, runtime gain `0.098`): ascending Cmaj9 pluck roll (`C5, E5, G5, B5, D6` at `0, 52, 104, 156, 210 ms`, slight crescendo `0.78..1.00`) from VCSL `KSHarp_{C5,E5,G5,B5,D6}.wav` — <https://github.com/sgossner/VCSL> (**CC0 1.0**); `100 Hz` highpass, `3 ms` fade-in, `0.22 s` fade-out.
- `golden_glow_celesta.mp3` (Sound Mixer audition, `'celesta_gliss'`, `1.15 s`, `19.2 KB`, peak `-3.8 dB`, `mean -13.1 dB`): *"glissando_celesta"* by `HappyPizzaBread` — <https://freesound.org/people/HappyPizzaBread/sounds/823181/> (**CC0 1.0**, <http://creativecommons.org/publicdomain/zero/1.0/>); trimmed `0.00 s..1.15 s`, `120 Hz` highpass, `4 ms` fade-in, `0.22 s` fade-out.
- `golden_glow_wind_chime.mp3` (Sound Mixer audition, `'wind_chime'`, `1.08 s`, `18.0 KB`, peak `-4.1 dB`, `mean -20.0 dB`): `windchimes_fastAsc1.wav` from **Versilian Community Sample Library (VCSL)** by Sam Gossner — <https://github.com/sgossner/VCSL> (**CC0 1.0**); trimmed `0.08 s..1.16 s`, `180 Hz` highpass, `5 ms` fade-in, `0.22 s` fade-out.
- `golden_glow_sleigh_chime.mp3` (Sound Mixer audition, `'sleigh_chime'`, `1.06 s`, `17.6 KB`, peak `-3.7 dB`, `mean -16.7 dB`): layered VCSL `Sleighbells_Hit_rr1_Mid.wav` (`0.00 s..0.42 s`, `180 Hz` highpass, `0.56` peak weight) + VCSL `sus_Fsharp5.wav` hand chime starting at `+70 ms` (`120 Hz` highpass, `0.90` peak weight) — <https://github.com/sgossner/VCSL> (**CC0 1.0**).

## Bundled `timeout_whiteout` & `whiteout_angels` Samples

All five clips are mono `44.1 kHz` MP3 @ `128 kbps`, peak-normalized via float32 WAV (`-3.3 dBFS` target pre-MP3; zero clipping after encoding) with smooth half-sine fades. **`timeout_alpine_horn.mp3`** (`timeout_whiteout`, runtime gain `0.14`) and **`timeout_whiteout_swell.mp3`** (`whiteout_angels`, `4.75 s`, runtime gain `0.14`) are the active in-game timeout sequence samples shipped in production `dist/`; the other three remain in `src/audio/assets/` for Sound Mixer auditioning.

- `timeout_alpine_horn.mp3` (**active in-game default**, `'alpine_horn'`, `2.50 s`, `40.0 KB`, peak `-3.8 dB`, `mean -16.5 dB`, runtime gain `0.14`): warm legato F-major horn dusk call (`C4 → A3 → F3` concert pitch) rendered from **VSCO-2-CE** `Brass/F Horn/sus/MOHorn_sus_{C3,A2,F2}_v1_1.wav` — <https://github.com/sgossner/VSCO-2-CE> (**CC0 1.0**) — with soft valley echoes (`+240 ms`, `+480 ms`) and subtle winter wind (`TRP/574564`, **CC0 1.0**).
- `timeout_whiteout_swell.mp3` (**active in-game default**, `'whiteout_swell'` / `whiteout_angels`, `4.75 s`, `75.1 KB`, peak `-3.8 dB`, `mean -17.6 dB`, runtime gain `0.14`): 3-act choreography envelope (`0.00–0.55 s` wind swell-in & choir bloom, `0.55–3.10 s` warm angel choir anchored on **F** + descending mark-tree shimmer, `3.10–4.75 s` cosine fade-out timed to angel disappearance). Layered from winter wind (`2.00 s..6.75 s` of `TRP/574564`, **CC0 1.0**), warm angelic choir (`0.30 s..5.05 s` of *"Angelic Choir.wav"* by `BuytheField` — <https://freesound.org/people/BuytheField/sounds/434700/>, **CC0 1.0**), and descending mark-tree shimmer (`0.20 s..4.95 s` of VCSL `windchimes_desc1.wav`, **CC0 1.0**).
- `timeout_vespers_bell.mp3` (Sound Mixer audition, `'vespers_bell'`, `2.50 s`, `40.0 KB`, peak `-3.7 dB`, `mean -19.4 dB`): two deep bronze-bell tolls (`B3` at `0.00 s`, `G3` at `0.85 s`) resampled from `alpine_bell.mp3` (`372.0 Hz` user-provided reference bronze bell) over a gentle winter wind swell (`2.00 s..4.50 s` of *"Wind winter trees gusty cold 77mel 190120.flac"* by `TRP` — <https://freesound.org/people/TRP/sounds/574564/>, **CC0 1.0**).
- `timeout_harp_sigh.mp3` (Sound Mixer audition, `'harp_sigh'`, `2.30 s`, `37.2 KB`, peak `-3.8 dB`, `mean -17.5 dB`): descending G-major concert-harp cadence (`E5 → D5 → B4 → G4 + G3`) rendered from VCSL `KSHarp_{E5,C5,A4,G3}_mf1.wav` — <https://github.com/sgossner/VCSL> (**CC0 1.0**) — over a soft whisper of winter wind (`TRP/574564`, **CC0 1.0**).
- `timeout_music_box.mp3` (Sound Mixer audition, `'music_box'`, `2.25 s`, `36.4 KB`, peak `-3.7 dB`, `mean -22.3 dB`): ending lullaby cadence (`7.20 s..9.45 s`) from *"Music Box 2 (G)"* by `sonically_sound` — <https://freesound.org/people/sonically_sound/sounds/625234/> (**CC0 1.0**, <http://creativecommons.org/publicdomain/zero/1.0/>); `180 Hz` highpass, `12 ms` fade-in, `0.45 s` fade-out.
