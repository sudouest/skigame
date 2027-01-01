---
title: Gameplay Loop, Declarative Content Registries, Input & HUD/UI
scope: Campaign/Endless modes, stages, 6 skiers (4 selectable + 2 preserved), 5 present tiers, hazards/ramps, delivery zones, input/tilt/wake-lock, HUD & DevPanel
tags: [gameplay, content, stages, campaign, characters, hazards, presents, delivery-zones, input, tilt, ui, hud]
source_files:
  - src/content/types.ts
  - src/content/baseStages.ts
  - src/content/offPisteThemes.ts
  - src/content/campaignStages.ts
  - src/content/stages.ts
  - src/content/campaignLevels.ts
  - src/content/characters.ts
  - src/content/hazards.ts
  - src/content/creatures.ts
  - src/content/presents.ts
  - src/content/deliveryZones.ts
  - src/content/sceneryRules.ts
  - src/content/gameplayTuning.ts
  - src/content/visibilityTuning.ts
  - src/core/input.ts
  - src/core/tiltInput.ts
  - src/core/screenWakeLock.ts
  - src/ui/gameUi.ts
  - src/ui/hudFormatting.ts
  - src/ui/devPanel.ts
  - src/ui/types.ts
  - src/ui/domUtils.ts
  - src/ui/storageUtils.ts
  - src/ui/svgSpriteSheet.ts
  - src/ui/sunsetPalette.ts
  - src/ui/controlsCopy.ts
  - src/ui/portraitSvgs.ts
  - src/ui/storybookArt.ts
  - src/ui/bottomMessageMotion.ts
  - src/ui/campaignProgress.ts
  - src/ui/steeringPref.ts
  - src/ui/views/
  - src/ui/styles/tokens.css
  - src/ui/styles/hud.css
  - src/ui/styles/cover-menu.css
  - src/ui/styles/overlays.css
  - src/ui/styles/dev-panel.css
  - index.html
last_verified: 2026-12-31
---

# Gameplay Loop, Content Registries, Input & HUD/UI

## 1. Core Gameplay Loop & Modes

1. **Push Off:** Campaign runs (`175 m` entry segment) and Goal Stage stops wait for a push-off launch (`Space`/`Enter`/`W`/`Up` or forward swipe).
2. **Collect Presents & Golden Glow:** Carve through 5 tiers of presents (`gift_common`..`gift_deluxe`) to stack gifts on the skier's backpack and lock base points + whole-second time bonuses. Skiing through **slalom gates** activates `6.0 s` of **Golden Glow**, locking `2×` points on pickups while active.
3. **Deliver & Earn Time:** Pass through glowing **Delivery Zones** (`150–220 m` cadence, accelerated when bag `>= 75%` full) to auto-toss gifts in parabolic arcs and restore daylight time (capped at `maxTimeSec`).
4. **Wipeout & Helicopter Airlift:** Stumbles (`boulder_small`) drop 1 gift and slow to `58%`; full wipeouts (`boulder_large`, `pine_tree`, cabin structures, `bear_patrol`) drop `'all'` carried gifts and recover locally or via **Helicopter Airlift** (`approach` → `hoist` → `transit` → `dropoff` → `depart`) when off-piste or in a chasm.
5. **Modes:**
   - **Alpine Journey (`campaign`, default):** 12 levels across 4 bands with per-level daylight countdowns, dusk/dawn timeout retry (score reverts to level start), and Goal Stage 3-way gates (`Replay`, `Next` / `Endless Slopes`, `Restart`).
   - **Endless Slopes (`endless`):** Free ski with progressive difficulty ramp and continuous `240 s` day–night cycle (no countdown timeout).
   - **Legacy / test modes:** `scoreAttack` and `livesRemaining` have been **removed**. Headless `sunset` mode remains available to `SUNSET_CLOCK_TUNING`, `gameover`, and `sunsetAndAirlift.test.ts` test suites.

---

## 2. Declarative Content Registries (`src/content/`)

Pure data modules with zero `three`, DOM, or `sim` dependencies (`src/content/content.test.ts` validates all invariants).

### Stages, Derivation & Weather (`src/content/baseStages.ts`, `offPisteThemes.ts`, `campaignStages.ts`, `stages.ts`)
Canonical constants: `STAGE_IDS`, `DEFAULT_ENTRY_STAGE_ID` (`'powder-bowl'`), `DEFAULT_STAGE_ID` (`'sunny-blue'`), `STAGE_ORDER`, and `GOAL_STAGE_ID`.

- **Registry split:** `getAllStages()` returns the 5 canonical **Endless Slopes** base stages (`STAGE_ORDER`); `getAllRegisteredStages()` returns all 37 playable stages (5 base + 32 dedicated campaign stages); `getStageDef(id)` resolves all 38 (including `goal-basin`).
- **Single-level derivation (`deriveStage()`):** Acyclic DAG `types.ts` → `baseStages.ts` & `offPisteThemes.ts` → `campaignStages.ts` → `stages.ts` → `campaignLevels.ts`. Each campaign stage derives 1 hop from a base archetype (`baseStageId` guard prevents multi-level chains), applies its chapter's open-dial `ChapterThemeDef` (`landscape`, `scenery`, plus optional `palette?` / `weather?`; `OffPisteThemeDef` retained as an alias), keeps unoverridden base stage gameplay/weather/palette references, and sets unique `id`, `shortName` (fork signs), and chapter-scoped `forkTargets`.

| Weather Profile | Snow Particles | Wind Lateral | Fog Min / Max (m) | `blizzardDim` |
| :--- | :---: | :---: | :---: | :---: |
| `weather_sunny` | `24` | `1.5 m/s` | `210 / 320` | `0.00` |
| `weather_crisp_mountain` | `85` | `4.5 m/s` | `100 / 210` | `0.12` |
| `weather_blizzard` | `240` | `12.5 m/s` | `68 / 125` (floor `65 m`) | `0.35` |

### Campaign Levels (`src/content/campaignLevels.ts`)
12 levels (`CAMPAIGN_LEVEL_COUNT = 12`) across 4 bands (`badger`, `gnome`, `fox`, `jackalope`), each wired to its own dedicated campaign stage IDs (no Endless base IDs or cross-chapter stage sharing). See [piste-elements-and-parameters.md](./piste-elements-and-parameters.md) §7 for the full 32-stage table. Also defines canonical `GOAL_FINISH_SIGN_DEF`, `GOAL_CHOICE_GATE_SPECS`, `GOAL_STAGE_LENGTH_M = 125`, `LEVEL_ENTRY_LENGTH_M = 175`, `GOAL_STAGE_MOTION_TUNING`, `PUSH_OFF_TUNING`, `LEVEL_TRANSITION_TUNING`, and `ENDLESS_DAY_NIGHT_CYCLE_SEC = 240`.
- **Daylight budget curve:** Within each 3-chapter band, `clockLimitSec` steps down **Opener → Mid → Capstone** using transparent `1.0×` real-time campaign clock drain paired with `PresentDef.timeBonusSec`, calibrated and audited via `npm run calibrate:clocks` so openers welcome casual runs while capstones demand fast, clean, mostly high-scoring-fork runs with ≥ 2★ deliveries.

### Skier Characters (`src/content/characters.ts`)

| ID | Name | Selectable | Skill Tier | Max Speed | Bag Cap | Perk |
| :--- | :--- | :---: | :--- | :---: | :---: | :--- |
| `skier_badger` | Badger | Yes | Novice | `25.5` | `16` | `stumbleGuard: 1` |
| `skier_gnome` | Gnome | Yes | Intermediate | `30.5` | `14` | `powderFloat: 1.65` |
| `skier_fox` *(default)* | Fox | Yes | Expert | `34.5` | `12` | — |
| `skier_jackalope` | Jackalope | Yes | Master | `42.5` | `10` | `airBoost: 1.24` |
| `skier_nutcracker` | Nutcracker | **No** *(preserved)* | Expert | `41.5` | `11` | `iceGrip: 1.65` |
| `skier_clockwork` | Clockwork Man | **No** *(preserved)* | Intermediate | `40.0` | `13` | `daylightClock: 1` |

*(Unwired `ogreThrower`, `yetiFlankAmbush`, and `yetiRepellent` union members were removed from `src/content/types.ts`.)*

### Presents (`src/content/presents.ts`)

| ID | Tier (Rank) | Name | Base Points | Time Bonus | Pickup Radius | Motion / Effects |
| :--- | :---: | :--- | :---: | :---: | :---: | :--- |
| `gift_common` | `common` (1) | Parcel | `50` | `+1 s` | `2.2 m` | Grounded, slope-aligned |
| `gift_uncommon` | `uncommon` (2) | Ribbon Gift | `100` | `+2 s` | `2.3 m` | Hover `0.24 m`, bob |
| `gift_classic` | `classic` (3) | Golden Gift | `200` | `+4 s` | `2.4 m` | Hover `0.30 m`, bob + spin |
| `gift_rare` | `rare` (4) | Frost Gift | `350` | `+6 s` | `2.5 m` | Hover `0.36 m`, bob + spin + icy rim glow |
| `gift_deluxe` | `deluxe` (5) | Royal Gift | `600` | `+9 s` | `2.7 m` | Hover `0.42 m`, bob + spin + gold rim/halo/sparkles |

### Hazards, Ramps, Creatures, Presents & Delivery Zones (Declarative Traits)
- **Hazards (`hazards.ts`):** `boulder_small` (`stumble`, drops `1`, `0.58` retention, non-lethal; `placementRole: 'low_stumble'`, `renderPool: 'rock_mesh'`, `rockSize: 'small'`), `boulder_large` (`wipeout`, drops `'all'`, lethal; `placementRole: 'large_blocker'`, `renderPool: 'rock_mesh'`, `rockSize: 'large'`), `pine_tree` (`wipeout`, drops `'all'`, lethal; `placementRole: 'framing_tree'`, `renderPool: 'tree_billboard'`, `yawMode: 'free'`, `shadowRadiusMult: 2.1`). Resolved via O(1) helpers (`getHazardDefByRole`, `resolveHazardRenderPool`, `resolveHazardRockSize`, `resolveHazardYawMode`, `resolveHazardShadowRadiusMult`).
- **Ramps (`hazards.ts`):** `ski_ramp_gentle` (`tier: 'gentle'`, `16°` boost, `28 m` clearance), `ski_ramp_standard` (`tier: 'standard'`, `22°`, `38 m`), `ski_ramp_steep` (`tier: 'steep'`, `30°`, `58 m`, `triggersPeakFadeCushion: true`). Resolved via `getRampDefByTier`, `resolveRampTier`, `resolveRampAerialSpeedMult`, `resolveRampAerialDeluxeApexChance`, and `rampTriggersPeakFadeCushion`.
- **Presents (`presents.ts`):** Tier-ordered O(1) helpers (`getPresentDefByTier`, `getPresentIdByTier`, `getPresentTierIndex`, `isPresentTier`, `isHoveringPresentDef`, `demotePresentDefIdOneTier`, `promotePresentDefId`).
- **Creatures (`creatures.ts`):** `bear_patrol` (`role: 'patrol'`, `bearPatrol`, `wipeout`, drops `'all'`), resolved via `getCreatureDefByRole`.
- **Delivery Zones (`deliveryZones.ts`):** `child_solo` (`role: 'trailside'`, `r = 7.5 m`, single lantern), `sled_duo` (`role: 'trailside'`, `r = 8.0 m`, double lantern), `village_plaza` (`role: 'goal_plaza'`, `r = 9.0 m`, weighted `folk_log` / `folk_aframe` cabin with `LandmarkColliderSpec` box colliders), resolved via `getDeliveryZoneDefByRole` and `isGoalPlazaDeliveryZone`.
- **Reachability (`campaignLevels.ts`):** Each chapter carries a band-calibrated `CourierReachabilityEnvelope` (`minSkier`/`maxSkier`), while Endless Slopes uses the full `Badger..Jackalope` envelope.
- **Tuning Modules:** `gameplayTuning.ts` (`SUNSET_CLOCK_TUNING`, `GOLDEN_GLOW_TUNING`, `PROGRESSIVE_DIFFICULTY_TUNING`, `RECOVERY_AND_RESCUE_TUNING`, `SKI_FEEL_TUNING`) and `visibilityTuning.ts` (camera framing, fog, LOD visibility).

---

## 3. Input Handling (`src/core/input.ts`, `tiltInput.ts`, `screenWakeLock.ts`)

`InputManager` integrates keyboard, pointer, touch, and optional accelerometer tilt (`TiltInputController`) and excludes interactive UI via `INPUT_IGNORE_ATTR = 'data-input-ignore'` (zero `sg-*` class coupling in `core/`).

| Action | Desktop Keyboard | Touch / Pointer / Tilt |
| :--- | :--- | :--- |
| **Carve Left / Right** | `KeyA`/`ArrowLeft`, `KeyD`/`ArrowRight` | Horizontal drag OR device tilt (`TiltInputController`, HTTPS + permission gated) |
| **Snowplow Brake (held)** | `KeyS`, `ArrowDown` | Touch & hold / 2+ simultaneous pointers |
| **Push Off (edge)** | `Space`, `Enter`, `KeyW`, `ArrowUp` *(replaces manual mid-run jump)* | Forward swipe from start / goal stop |
| **Toggles (edge)** | `KeyB` (blizzard), `KeyG` (3D debug), `KeyP` (stats), `Escape` (pause) | HUD / Pause modal buttons |

`ScreenWakeLock` keeps mobile screens awake during active runs and releases cleanly on pause/menu/`pagehide`.

---

## 4. HUD, Transition UI & `DevPanel` (`src/ui/`)

- **Native Vite CSS & Shared Assets (`src/ui/styles/`, `src/ui/assets/`, `svgSpriteSheet.ts`):**
  - Styles are split across 5 native Vite CSS modules (`tokens.css`, `hud.css`, `cover-menu.css`, `overlays.css`, `dev-panel.css`; `3,312` total CSS LOC) imported directly by `gameUi.ts` and `devPanel.ts` (replacing the legacy inline CSS string module). Node/Vitest CSS tests load them via `src/ui/__tests__/loadHudStyles.ts`.
  - `svgSpriteSheet.ts` mounts shared inline SVG `<symbol>` definitions once into the DOM (`svgUse(symbolId)`).
  - `storybookArt.ts` imports 8 JPEG artwork files from `src/ui/assets/` with `?q=82&format=webp` (lossy `q=82` WebP transcoding via `scripts/assetDownsamplePlugin.ts`).
- **`GameUI` (`src/ui/gameUi.ts`) & 8 Composed Views (`src/ui/views/`):** Builds its DOM once in the constructor (zero per-frame node creation, verified by `gameUi.test.ts`) with dirty-checked updates across 8 focused views (`TopBarView`, `BookmarkCardView`, `BottomMessageViews`, `DeliveryPopupPool`, `SettingsDialogView`, `StorybookOverlayView`, `TelemetryPanelView`, `WipeoutBannerView`) and shared helpers (`domUtils.ts`, `storageUtils.ts`, `sunsetPalette.ts`, `controlsCopy.ts`, `portraitSvgs.ts`, `bottomMessageMotion.ts`, `campaignProgress.ts`, `steeringPref.ts`):
  - **Unified Carved-Wood Parchment Top Bar (`TopBarView`):** Score (bump animation triggered via Web Animations API `SCORE_BUMP_KEYFRAMES`) | animated daylight sunset progress bar (`sunsetPalette.ts`: sun marker, warm→blue twilight pulse, glow halo) | Pause button.
  - **In-Run Overlays:** Pooled World-Space Delivery Popups (`DeliveryPopupPool`, `4` slots), Wipeout / Helicopter Airlift Banner (`WipeoutBannerView`), Push-Off Prompt & Level Transition Veil/Card (`BottomMessageViews`, driven by `bottomMessageMotion.ts` and `evaluateTransitionVisuals` / `formatLevelTransitionCopy` in `src/ui/hudFormatting.ts`).
  - **Storybook Overlays & Modals (`cover` / `start` / `paused` / `gameover`):** Boots to `overlayMode = 'cover'` (`StorybookOverlayView`); opens to the chapter selector (all 12 chapters always unlocked) & 4-skier selector (selectable couriers only), mode launch buttons (**Play Chapter N** for never-started chapters, switching to **Replay Chapter N** once started via `playedChapters` in `skigame:campaignProgress`, and **Endless Slopes** — adding **Resume Run** when a paused run is active, or **Continue Run** when a persisted run checkpoint exists in `skigame:runCheckpoint` via `runCheckpointStorage.ts`), pause bookmark card (`BookmarkCardView` — **Resume Run** and **Main Menu** only, preserving the paused run when returning to the menu), tilt steering & device-aware controls help (`SettingsDialogView`, `controlsCopy.ts`), telemetry & leak panel (`TelemetryPanelView`), and 5-tap QA mode unlock.
- **`hudFormatting.ts`:** Pure formatting helpers (dead/test-only exports `StageDisplayInfo`, `CreatureBeaconDisplay`, `formatSunsetClock`, `getBadgeSymbol`, `formatStageDisplay`, and `formatCreatureEdgeBeacon` were removed; internally used helpers `formatTimeBonusTag`, `computeSunsetWarmth`, and `formatCampaignBandLabel` are kept).
- **`DevPanel` (`src/ui/devPanel.ts`):** Collapsible QA drawer enabled via `?dev=1|0`, `localStorage`, or dev build default. Supports jumping to any campaign level, switching stages via a level-scoped Stage dropdown (`Level Entry (Start)`, the chapter's dedicated stages, and `Finish Basin (Goal)` — or the 5 base stages in Endless Slopes), toggling `forkMode` (`normal` / `lock` / `tour`), freezing auto-timer, scrubbing daylight clock ratio, slow-motion time scales (`0`, `0.25`, `0.5`, `1`), and single-tick stepping.

---

## 5. Gotchas / Don't Break

- Keep `src/ui/` production imports limited to `../sim/contracts`, `../content/*`, and `../core/*` (`architecture.test.ts` + `uiFormatting.test.ts`).
- Keep `INPUT_IGNORE_ATTR = 'data-input-ignore'` on interactive HUD/modal containers so pointer/key events never bleed into steering or push-off.
- Keep `SKIER_NUTCRACKER` and `SKIER_CLOCKWORK` intact (`selectable: false`) — their portraits and perks (`iceGrip`, `daylightClock`) are tested and preserved intentionally.

---

## 6. "How to Extend" Checklists

1. **New Chapter Theme / Lighting / Weather (`src/content/`):**
   - Define or update a `ChapterThemeDef` preset in `src/content/offPisteThemes.ts` with `landscape`, `scenery`, and optional open-dial `palette?` / `weather?` overrides.
   - Attach it via `chapterTheme` in `src/content/campaignStages.ts` (`deriveStage()` applies theme defaults before explicit per-stage overrides).
   - Run `npm run typecheck && npx vitest run src/content/content.test.ts` and capture affected visual scenarios via `npm run capture`.
2. **New Hazard, Ramp, Creature, Present, or Delivery Zone (`src/content/`):**
   - Add the typed def with explicit declarative traits (`placementRole`, `renderPool`, `rockSize`, `yawMode`, `shadowRadiusMult`, `cameraBounds` for hazards; `tier`, `aerialSpeedMult`, `aerialDeluxeApexChance`, `triggersPeakFadeCushion` for ramps; `role` for creatures/delivery zones; `tier` + `tierRank` for presents).
   - Register it in `HAZARDS` / `RAMPS` / `CREATURES` / `PRESENTS` / `DELIVERY_ZONES` and reference its ID only from stage spawn rules (`baseStages.ts` / `campaignStages.ts`) — never from `src/sim/layout/` or `src/render/three/` dispatch switches (guarded by `architecture.test.ts`).
   - Add tests in `src/content/__tests__/contentTraits.test.ts` (and `rockModels.test.ts` / `skiRampModel.test.ts` if introducing a new visual preset).
3. **New Terrain Macro Feature or Micro-Setpiece (`src/sim/`):**
   - **Macro feature:** Add the weight/kind to `StageTerrainFeaturesSpec` / `MacroFeatureKind`, implement pure geometry under `src/sim/spine/`, wire cooldown rolling in `src/sim/trailSegmentPlanner.ts` + `src/sim/segmentPacing.ts`, and populate entities in a dedicated `src/sim/layout/` track with its own salted sub-RNG and `SegmentClearanceLedger` window.
   - **Micro-setpiece:** Add the kind to `MicroSetpieceKind`, implement anchor selection + reachability checks in `planSegmentMicroSetpieces()` (`src/sim/segmentPacing.ts`), and add its placement branch in `src/sim/layout/microSetpieceTrack.ts` using trait helpers.
4. **New `RunModePolicy` (`src/sim/runModePolicy.ts`):**
   - Implement the `RunModePolicy` interface (`resolveEntryHalfWidthM`, `resolveCourierEnvelope`, `resolveChapterPhase`, `shouldUnlockStage`, etc.) without mutating `TrailWindow`'s active-slot machinery.
   - Wire mode selection in `resolveRunModePolicy()` and add unit coverage in `src/sim/__tests__/runModePolicyAndWindowParity.test.ts`.
