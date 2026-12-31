---
title: Piste Elements, Features & Parametric Reference
scope: Complete player-organized inventory of everything that shapes, borders, and populates a piste, with parametric knobs and comparison across all 5 Endless base pistes, 32 derived campaign stages, and Finish Basin
tags: [pistes, stages, features, obstacles, presents, delivery-zones, creatures, scenery, landscape, weather, parameters, inventory]
source_files:
  - src/content/types.ts
  - src/content/baseStages.ts
  - src/content/offPisteThemes.ts
  - src/content/campaignStages.ts
  - src/content/stages.ts
  - src/content/sceneryRules.ts
  - src/content/hazards.ts
  - src/content/deliveryZones.ts
  - src/content/presents.ts
  - src/content/creatures.ts
  - src/content/campaignLevels.ts
  - src/content/goalVillage.ts
  - src/content/gameplayTuning.ts
  - src/sim/trailSpine.ts
  - src/sim/spine/
  - src/sim/crevasseFissure.ts
  - src/sim/trailWindow.ts
  - src/sim/segmentPacing.ts
  - src/sim/layoutEngine.ts
  - src/sim/layout/
  - src/sim/terrainFieldMath.ts
  - src/sim/sceneryCellStore.ts
  - src/render/three/spriteAtlas.ts
  - src/render/three/characterSpriteAtlas.ts
  - src/render/three/models/chapterGateModel.ts
  - src/render/three/models/snowBridgeModel.ts
  - src/render/three/models/rockModels.ts
last_verified: 2026-12-31
---

# Piste Elements, Features & Parametric Reference

This document inventories everything that defines, shapes, borders, and populates a piste in `skigame`, organized in the way a player experiences a run — from the snow under their skis out to the valley walls, set-pieces, interactive elements, and weather.

Where an item has a parametric knob in the stage/content definitions, the corresponding parameter is noted alongside it (primarily defined in `src/content/types.ts`, `src/content/baseStages.ts`, `src/content/offPisteThemes.ts`, `src/content/campaignStages.ts`, `src/content/stages.ts`, `src/content/sceneryRules.ts`, `src/content/hazards.ts`, `src/content/deliveryZones.ts`, `src/content/presents.ts`, `src/content/creatures.ts`, `src/content/campaignLevels.ts`, `src/content/goalVillage.ts`, and `src/content/gameplayTuning.ts`).

---

## 1. Trail Identity & Mountain Flow

*What the run is called, how hard it is rated, and how it connects to other pistes.*

- **Trail Signage & Rating (`StageDef`):**
  - **Name, Short Name & Subtitle:** Shown on overhead fork gates and UI.
  - **Difficulty & Badge:** `green` / `blue` / `black`, badge shape (`circle`, `square`, `diamond`), badge color, and label.
  - **Pacing Role:** `breather` (recovery/cruiser run) or `intense` (high-action run) — used at forks so branches pair a calmer option against an intense one.
- **Run Length & Branching:**
  - **Segment Length (`layout.forkIntervalM`):** Distance between forks (typically `500–620 m`; special segments use fixed lengths: `175 m` chapter entry, `125 m` finish basin).
  - **Connected Pistes (`forkTargets`):** Which pistes this run is allowed to split into at its exit fork.
  - **Progression / Chapter Modifiers:** Endless mode unlock distance (`stageUnlockDistanceM` in `src/content/gameplayTuning.ts`) and per-level or distance-ramped overrides (`extraHalfWidthM`, `pitchScale`, `obstacleSpacingScale`, `creaturesEnabled`).

---

## 2. Piste Geometry & Snow Conditions

*How the groomed corridor bends, drops, undulates, and grips beneath your skis (`StageDef.terrain`).*

- **Slope & Rollers:**
  - **Steepness (`pitchDeg` `[min, max]`):** Downhill slope range in degrees (from `1°` flat finish basins up to `36°` black-diamond chutes).
  - **Rollers & Crests (`rollerFrequency`, `rollerAmplitude`):** Downhill wave hills that create natural undulations and blind convex crest brows (which automatically keep lethal obstacles clear just past the drop-off).
- **Width, Winding & Banking:**
  - **Corridor Half-Width (`halfWidth` `[min, max]`):** How wide the playable groomed trail is (from narrow `8.5 m` chutes to wide `20 m` bowls and `30 m` finish plazas).
  - **Localized Narrow Pinches (`narrowPinch`):** Optional stage-level pinch zones (`minHalfWidth`, `spanM`, `countRange`, `rampM`) that smoothly narrow open stretches down to `3.0–4.0 m` half-width (`6–8 m` total) with `smootherstep` entry/exit tapers, damped curvature and berms, centered `safeX`, and no static hazards, deliveries, ramps, slalom gates, or bears inside the pinch core (while keeping centered single-file presents and speed patches). Skipped on goal/entry/side-spur/crevasse/halfpipe/experiment segments, cleared after dividers, and constrained inside `[165..295]` when a side spur is attached so spur mouths stay full width.
  - **Outer Shoulder (`skirtWidth`):** Transition envelope beyond the piste edge (also constrains maximum safe curvature).
  - **Curvature (`curveStrength` `[min, max]`):** Strength of the 3 sweeping S-curve lobes generated per segment.
  - **Progressive Tight Turns (`tightTurns`):** Optional `StageTightTurnsSpec` on narrow campaign stages (`motifWeights`, `peakClampFrac`, `sCurveSwingDeg`, `sCurveCountRange`, `sharpTurnDeg`, optional `pinchCurvatureRetention`). Replaces the weak mid-segment lobe sway with C² `smootherstep`-ramped flat-top curvature pulses rolled across 4 motifs (`sCurveChain`, `sharpCorner`, `compoundSwitchback`, `sweeping`) using an isolated `.fork('tight_turns')` RNG while keeping fork seams flat, global yaw inside `±60°`, crevasse notches straight, side-spur attachment capped, `narrowPinch` curvature retained at `62–80%`, and ski jump ramps off sharp corners (`|k| > 0.0115 rad/m`).
  - **Turn Banking (`bankingFactor`):** How much the groomed piste naturally tilts inward around turns.
- **Snow Surface & Bumpiness:**
  - **Moguls (`mogulDensity`, `0..1`):** Height/intensity of bumpy snow undulations across the corridor.
  - **Surface Patches (`icePatchChance`, `powderPatchChance`):** Frequency of elliptical patches laid onto the default **Packed Snow**:
    - **Packed Snow (`packed`):** Standard crisp carving grip.
    - **Deep Powder (`powder`):** Softer, slower, floaty snow (also appears along edges, dividers, halfpipe lips, and powder gullies).
    - **Glacier Ice (`ice`):** Fast, low-grip slick snow (also appears in split-shelf lower troughs, crevasse walls, and icy divider lanes).
    - *(Steep exposed off-piste slopes transition to **Rock (`rock`)** automatically above the steepness threshold.)*

---

## 3. Signature Piste Features (Terrain Set-Pieces)

*Big sculpted geography carved directly into a piste (`StageDef.terrainFeatures`, built in `src/sim/trailSpine.ts`, `src/sim/spine/`, `src/sim/crevasseFissure.ts`, and `src/sim/trailWindow.ts`).*

### A. Headline Set-Pieces *(at most one rolled per segment via `macroFeatureWeights`, alongside `none` for a clean open run)*

1. **Center Island Divider (`islandDivider`):**
   - A raised central snow ridge (`1.25 m` high, `3.0–3.8 m` half-width) that splits the piste into two side-by-side lanes with contrasting snow surfaces (e.g., icy vs. packed, or packed vs. powder).
2. **Glacial Crevasse (`crevasse`):**
   - A deep, jagged, ice-walled fissure (up to `32 m` deep, `28 m` across) slicing across the piste and flanking mountainsides. Crossed in one of two ways (50/50 roll, positioned laterally away from any chasm side):
     - **Bridge Crossing (`bridge`):** A rideable snow-blanketed bridge (`6.2 m` wide) with guardrails, flared snow aprons, and snow-capped timber gable portals, in two distinct architectures:
       - **Suspension Bridge (`suspension`):** Gently sagging deck (`-1.35 m` camber) with cables and rustic planks.
       - **Timber Arch Bridge (`arch`):** Crowned arched deck (`+1.15 m` camber) on timber supports.
     - **Big-Air Jump Crossing (`jump`):** A steep kicker ramp positioned at the lip to launch straight over the abyss.
3. **Side Spur Loop (`sideSpur`):**
   - A bonus side path that peels off a non-chasm flank of the piste, curves around a dense **pine-tree island**, and smoothly rejoins `240–360 m` downhill. Stocked with weaving higher-tier presents and tilted 2× gates. Configured by `sideSpurThemeWeights`:
     - **Tree-Lined Halfpipe Spur (`treeHalfpipe`):** A sculpted U-bowl superpipe pocket with wall-tilted 2× gates, weaving gifts, and up to one floor-patrolling bear.
     - **Powder Gully Spur (`powderGully`):** A `2.5 m`-deep pillowy powder trough with weaving gifts and 2× gates.
4. **Main-Piste Halfpipe (`halfpipe`):**
   - A full U-bowl superpipe (up to `4.15 m`-tall curved walls topped with a powder lip) carved straight into the main run, featuring a wall/center-aligned 2× gate, full-bowl weaving presents, and a floor-clamped bear (or small boulder if bears are off).
   - *Note:* Fully implemented and parametrically supported in `macroFeatureWeights`, though currently set to `0`/omitted on the 5 default stages. *(Legacy `splitShelf` was removed.)*

### B. Additive Curve Feature *(independent roll via `bankedBermChance`, can stack with other features)*

- **Banked Outer-Edge Berms:** Sweeping raised snow walls (up to `3.2 m` tall with a powdery crest) sculpted along the outside of stronger turns so players can carve high along the rim.

---

## 4. Flanking Landscape & Off-Piste Scenery

*The valley walls, drop-offs, trees, bushes, and rocks framing the left and right sides of the piste.*

### A. Side Valley Shapes (`StageDef.landscape.left` & `.right`)

Left and right sides are tuned **independently**, allowing either symmetrical valleys or asymmetric runs (e.g., canyon wall on one side, sheer abyss on the other).

- **5 Side Archetypes (`archetype`):**
  1. **Rolling Hills (`rollingHills`):** Gentle, soft snow mounds outside the piste.
  2. **Alpine Bowl (`alpineBowl`):** Broad, sweeping upward valley flanks.
  3. **Canyon Walls (`canyonWalls`):** Tall, rugged ridged granite cliffs enclosing the piste.
  4. **Chasm / Abyss (`chasm`):** A steep drop-off beside the trail that triggers helicopter rescue if you fall below `chasmWipeoutDepth` (with an optional opposite canyon rim at `farWallOffsetM`).
  5. **Terraced Cliffs (`terracedCliffs`):** Stepped geological staircase cliffs alternating flat snow ledges (`6 m` steps) with sheer dark-granite risers. *(Implemented in `src/sim/terrainFieldMath.ts` and valid in `LandscapeProfile`; unused by the 5 Endless base stages, active in Campaign Chapters 3, 5, 7, 9, and 10.)*
- **Per-Side Shape Tuning:** Vertical height/depth scale (`reliefScale`), shoulder width (`transitionWidth`), and noise ruggedness (`noiseFrequency`).

### B. Off-Piste Trees, Shrubs & Rocks (`StageDef.layout.scenery`)

Populates the off-piste flanks deterministically around the trail (outside chasms and steep cliffs):

- **Density & Style Controls:**
  - `offPisteTreeDensity`, `rockDensity`, `shrubDensity`, `frostedPineChance` (green vs. snow-frosted tree mix), `rockStyle` (`'boulder'` vs. `'spiky'`), spacing floors (`canopyMinRadius`, `groundMinRadius`), and optional custom per-species `tierRules` (slope limits, distance from trail, elevation bias, width/height ranges).
- **5 Off-Piste Species (Visual Varieties & Collision Behavior):**
  1. **Green Pines (`pine_green` — solid trunk, wipeout):** 5 silhouettes (`pine_green`, `tree_swirling_evergreen`, `tree_nordic_cone`, `tree_tall_forest_pine`, `tree_layered_spruce`).
  2. **Frosted Pines (`pine_frosted` — solid trunk, wipeout):** 5 silhouettes (`pine_frosted`, `tree_scalloped_pine`, `tree_zigzag_folly`, `tree_wide_snow_pine`, `tree_slender_fir`).
  3. **Snow Shrubs (`snow_shrub` — pass-through decorative):** 5 silhouettes (blue-berry `snow_shrub`, `bush_red_berry`, `bush_spiky_tuft`, `bush_dwarf_pine`, `bush_mossy_mound`).
  4. **Alpine Rocks (`alpine_rock` — solid, stumble / drops 1 gift)** & **Rock Crags (`rock_crag` — solid, wipeout):**
     - Under **`boulder`** style: `rounded_stones`, `flat_ledge`, `large_boulder`, `conical_cluster`.
     - Under **`spiky`** style: `low_shards`, `shard_cluster`, `spiky_shard`.
     - Each rock rolls bare vs. snow-capped based on stage frostiness and slope flatness.

---

## 5. Things That Populate the Piste

*Interactive collectibles, bonus gates, jumps, delivery stops, hazards, wildlife, and overhead structures placed along the run (`StageDef.layout`).*

> **Placement Parameters (for obstacles & presents):** Each spawn rule specifies `targetId`, `weight`, spatial `pattern` (`scatter`, `sequence`, `staggered`, `gate`, `cluster`), lateral `band` (`onPath`, `slalom`, `nearEdge`, `middle`, `offPiste`), `countRange`, `spacingM`, and `minSafeClearanceM` from the guaranteed safe line.

### A. Collectibles — Presents (`layout.presents`)

Five escalating tiers (doubled to `2×` points if collected during Golden Glow; time bonuses stay `1×`):

1. **Parcel (`gift_common`, Tier 1):** `50 pts`, `+1 s` — rests flat on the snow.
2. **Ribbon Gift (`gift_uncommon`, Tier 2):** `100 pts`, `+2 s` — hovers and gently bobs.
3. **Golden Gift (`gift_classic`, Tier 3):** `200 pts`, `+3 s` — hovers, bobs, and spins.
4. **Frost Gift (`gift_rare`, Tier 4):** `300 pts`, `+4 s` — hovers, spins, icy-blue rim glow.
5. **Royal Gift (`gift_deluxe`, Tier 5):** `500 pts`, `+5 s` — hovers, spins, golden rim glow, halo, and rising sparkles.

*(Besides ground sequences, presents also spawn in floating parabolic arcs over ski ramps and along high-value weaving lines through halfpipes and side spurs.)*

### B. Score Multipliers & Jumps

- **2× Slalom Flag Gates (`terrain.slalomGateChance`):**
  - Pairs of wooden poles with fluttering smiling-sun pennants (spring-flexing if brushed). Passing between them triggers `6.0 s` of **Golden Glow** (`2×` points on pickups).
  - On halfpipes and side spurs, gates align to the left, center, or right third and tilt smoothly with the banked wall.
- **Ski Jump Ramps (`terrain.rampChance` + weighted `layout.ramps`):**
  - Each ramp automatically guarantees a hazard-free landing runway and places a matching floating aerial arc of presents:
    1. **Gentle Roller Kicker (`ski_ramp_gentle`):** `0.95 m` tall, `16°` launch boost, `28 m` landing clearance.
    2. **Powder Kicker Ramp (`ski_ramp_standard`):** `1.35 m` tall, `22°` launch boost, `38 m` landing clearance.
    3. **Big Air Steep Kicker (`ski_ramp_steep`):** `2.25 m` tall, `30°` launch boost, `58 m` landing clearance *(also placed at crevasse jumps)*.

### C. Gift Delivery Stops — Children & Landmarks (`layout.deliveryCadenceM` + weighted `layout.deliveryZones`)

Guaranteed along the trail edges every `150–220 m` (tossing all carried gifts to earn points and restore daylight). Children appear in 4 outfit palettes (`red`, `teal`, `blue`, `ochre`):

1. **Trailside Camper (`child_solo`):** 1 child waiting by a **Single Hanging Lantern Post** (`7.5 m` trigger radius; wooden post is solid).
2. **Sledding Siblings (`sled_duo`):** 2 children waiting by a **Double Hanging Lantern Post** (`8.0 m` trigger radius; wooden post is solid).
3. **Alpine Cabin Plaza (`village_plaza`):** 3 children waiting in front of a smoking alpine house (`9.0 m` trigger radius; cabin is solid and triggers airlift on crash), chosen randomly between:
   - **Folk Log Cabin (`folk_log`)**
   - **Folk A-Frame Chalet (`folk_aframe`)**

### D. Static On-Piste Hazards (`layout.obstacles`)

1. **Low Boulder / Low Shards (`boulder_small`):** Non-lethal **stumble** — drops `1` gift and slows to `58%` speed. Uses rounded stones/flat ledges on `boulder` pistes or low shards on `spiky` pistes.
2. **Giant Granite Boulder / Spiky Spire (`boulder_large`):** Lethal **wipeout** — drops all carried gifts. Uses large boulders/conical clusters on `boulder` pistes or tall spiky shards/clusters on `spiky` pistes.
3. **Tall Alpine Pine (`pine_tree`):** Lethal **wipeout** — drops all carried gifts. Also forms the dividing forest island between a Side Spur and the main piste.

### E. Moving Wildlife (`layout.creatures`)

Configured by `weight`, `band`, `spacingM`, and `maxPerSegment` (and toggleable per level via `creaturesEnabled`):

- **Patrolling Mountain Bear (`bear_patrol`):** Telegraphs when you approach, then patrols back and forth laterally across the piste (or stays clamped to the flat center floor inside a halfpipe). Collision causes a **wipeout** (drops all gifts).

### F. Overhead Gates & Finish-Basin Village Landmarks

- **Fork Trail Gates (`forkArch`):** Twin timber arches spanning the exit of a forking segment, showing each upcoming piste's name, badge, and mounted or hanging wooden signboard (solid uprights).
- **Chapter & Choice Gates (`chapter_gate`):** Modular carved storybook arches (36 visual combinations: 3 headers — `trussGable`, `mountainPediment`, `alpineHorn` — paired with 2 distinct carved woodland animals from `bear`, `owl`, `badger`, `fox`) placed at campaign chapter starts and Finish Basin exits (`Replay Chapter`, `Next Chapter` / `Endless Slopes`, `Begin Again`).
- **Finish Basin / Alpine Village (Campaign Goal Stage, `src/content/goalVillage.ts`):** A flat, wide landing piste (`125 m × ±30 m`) lined with an organic V-funnel wooden railing and a chapter-scaling alpine hamlet populated by:
  - **6 Building Types:** Folk Log Cabin, Village Cottage, Folk A-Frame, Timber House (unlocks Ch 3), Alpine Stone Church (unlocks Ch 4), Grand 2-Story Chalet (unlocks Ch 6).
  - **Village Props:** Festive decorated pines, mailboxes, and firewood piles.
  - **Cheering Crowd:** 6–52 village children spectators (4 outfit colors) whose cheering energy scales with your chapter score, plus a Finish Arch and guaranteed delivery zone.

---

## 6. Weather, Lighting & Visual Palette

*How the piste looks, feels, and limits visibility (`StageDef.weather` and `StageDef.palette`).*

- **Weather Profile (`WeatherProfile`):**
  - **Precipitation Style (`precipitationStyle`):** `sunny`, `crisp`, or `blizzard` (controls snow sprites, flutter, streaks, and spindrift).
  - **Snowfall & Wind:** `snowParticleCount` (`24` sunny / `85` crisp / `240` blizzard), `windLateral` (`1.5` / `4.5` / `12.5 m/s` — pushes snow, chimney smoke, and slalom flag flutter), `durationRangeSec`.
  - **Visibility & Dimming:** `fogMinDist` (hard floor `≥ 65 m`), `fogMaxDist`, and `blizzardDim` (`0..1` uniform darkening).
- **Color Palette (`StagePalette`):**
  - **Sky & Fog:** `skyTop`, `skyBottom`, `fogColor`.
  - **Snow & Surfaces:** `snowColor`, `shadowSnowTint`, `bankTint`, `iceTint`, `powderTint`.
  - **Rock & Abyss:** `cliffColor`, optional `chasmFloorColor`.
  - **Lighting:** `sunColor`, `ambientColor`, `biomeTint`.

---

## Quick Reference: How the 5 Playable Pistes Combine These Parameters

| Piste | Rating / Role | Pitch / Half-Width | Left & Right Sides | Weather & Rock Style | Signature Features (Weights / Berm %) | Off-Piste Mix (Tree / Rock / Shrub / Frost) |
| :--- | :--- | :---: | :--- | :--- | :--- | :---: |
| **Powder Bowl Meadow** | Green ● · Breather | `11–19°` · `16–20 m` | Alpine Bowl / Alpine Bowl | Sunny · `boulder` | Side Spur `49%`, Divider `19%`, None `32%` · Berms `28%` | `0.65 / 0.15 / 0.28` · `12%` frost |
| **Sunny Blue Run** | Blue ■ · Breather | `13–22°` · `14–18 m` | Rolling Hills / Rolling Hills | Sunny · `boulder` | Side Spur `36%`, Divider `23%`, Crevasse `21%`, None `20%` · Berms `32%` | `0.55 / 0.25 / 0.22` · `20%` frost |
| **Granite Gorge** | Blue ■ · Intense | `19–29°` · `11–14 m` | Canyon Walls / Canyon Walls | Crisp Mtn · `boulder` | Side Spur `32%`, Crevasse `27%`, Divider `25%`, None `16%` · Berms `38%` | `0.32 / 0.72 / 0.12` · `45%` frost |
| **Icy Black Diamond** | Black ◆ · Intense | `25–36°` · `8.5–11.5 m` | Canyon Walls / Chasm (`22 m`) | Crisp Mtn · `spiky` | Crevasse `31%`, Side Spur `29%`, Divider `26%`, None `14%` · Berms `35%` | `0.35 / 0.55 / 0.10` · `65%` frost |
| **Blizzard Ridge** | Black ◆ · Intense | `24–34°` · `9.5–12.5 m` | Chasm (`22 m`) / Alpine Bowl | Blizzard · `spiky` | Side Spur `33%`, Crevasse `28%`, Divider `23%`, None `16%` · Berms `38%` | `0.28 / 0.65 / 0.08` · `85%` frost |

*(Plus the non-forking **Finish Basin** (`goal-basin`): `1–1.5°`, `30 m` half-width, alpine bowls, sunny weather, and the growing Alpine Village.)*

---

## 7. Campaign Stages & Single-Level Derivation Architecture

**Endless Slopes** stays on the 5 canonical base stages (`STAGE_ORDER` / `getAllStages()`). **Alpine Journey** uses **32 dedicated campaign stages** (`2–3` per chapter) derived 1 hop from those base archetypes via `deriveStage()` so every stage has its own real unique `stage.id`, clean fork signage, and chapter-consistent off-piste landscape & scenery — while keeping each base stage's gameplay, weather, and visual palette untouched.

### Acyclic Module DAG (`src/content/`)

`types.ts` → `baseStages.ts` & `offPisteThemes.ts` → `campaignStages.ts` → `stages.ts` → `campaignLevels.ts`

- **`baseStages.ts`:** 5 canonical Endless archetypes (`BASE_STAGES`), weather profiles, `goal-basin`, and pure depth-1 `deriveStage(baseStage, spec)` (throws if given an already-derived stage).
- **`offPisteThemes.ts`:** 12 reusable open-dial `ChapterThemeDef` presets (`{ landscape, scenery, palette?, weather? }`; `OffPisteThemeDef` retained as an alias).
- **`campaignStages.ts`:** 32 derived campaign stages (`CAMPAIGN_STAGES`), each with `baseStageId`, distinct `shortName` for fork signs, chapter-scoped `forkTargets`, and its chapter's `chapterTheme`.
- **`stages.ts`:** Re-exports base stages and registers all 37 playable stages in `STAGES` (`getStageDef(id)` resolves all 38 including `goal-basin`). `getAllStages()` stays on the 5 Endless base stages; `getAllRegisteredStages()` returns all 37 playable stages (used by `MountainField` pre-interning and `cameraClearanceParity.test.ts`).

### The 12 Chapters & 32 Dedicated Campaign Stages

All 12 campaign levels set `modifiers.extraHalfWidthM = 0` so `stage.terrain.halfWidth` is the single source of truth for corridor width, and author an explicit `entryHalfWidthM` for the 175 m `isLevelEntry` opening runway (smoothly tapering into Depth 1's stage width over its final ~48 m; Endless Slopes `progressiveDifficulty` stays untouched).

| Ch | Chapter | Entry `hw` | Dedicated Stages (`id` ← base · half-width) | Flanking Landscape (`Left / Right`) | Off-Piste Scenery (`Tree / Rock / Shrub / Frost · Style`) |
| :-: | :--- | :-: | :--- | :--- | :--- |
| **1** | Morning Meadow | `21 m` | `meadow-bowl` ← `powder-bowl` (`19–23`), `meadow-cruiser` ← `sunny-blue` (`15.5–19.5`) | `rollingHills (10, 30)` / `rollingHills (12, 30)` | `0.42 / 0.08 / 0.40 / 0%` · `boulder` |
| **2** | Pinecrest Trail | `10 m` | `pinecrest-glade` ← `powder-bowl` (`15.5–19.5`), `pinecrest-trail` ← `sunny-blue` (`9–11.5`, entry `startStageId`) | `alpineBowl (22, 24)` / `canyonWalls (19, 24)` | `0.92 / 0.16 / 0.22 / 35%` · `boulder` |
| **3** | Sunlit Valley | `10 m` | `sunlit-basin` ← `powder-bowl` (`9.5–12`), `sunlit-valley` ← `sunny-blue` (`9–11.5`), `sunlit-cut` ← `granite-gorge` (`8.5–11`) | `terracedCliffs (18, 24)` / `alpineBowl (22, 26)` | `0.28 / 0.24 / 0.46 / 78%` · `boulder` |
| **4** | Cedar Ridge | `17 m` | `cedar-hollow` ← `powder-bowl` (`15.5–19.5`), `cedar-ridge` ← `sunny-blue` (`15.5–19.5`), `cedar-gully` ← `granite-gorge` (`9–11.5`) | `canyonWalls (24, 20)` / `rollingHills (15, 26)` | `0.76 / 0.38 / 0.16 / 18%` · `boulder` |
| **5** | Granite Switchback | `13.5 m` | `switchback-bench` ← `sunny-blue` (`15.5–19.5`), `granite-switchback` ← `granite-gorge` (`12–14.5`), `switchback-drop` ← `icy-black` (`8.5–11`) | `terracedCliffs (28, 16)` / `terracedCliffs (26, 17)` | `0.26 / 0.72 / 0.06 / 72%` · `spiky` |
| **6** | Gorge Descent | `10.5 m` | `gorge-runout` ← `sunny-blue` (`15.5–19.5`), `gorge-descent` ← `granite-gorge` (`9.5–12`), **`gorge-crevasse`** ← `icy-black` (`9–11.5`) | `canyonWalls (30, 15)` / `canyonWalls (32, 15)` | `0.40 / 0.76 / 0.10 / 42%` · `boulder` |
| **7** | Alpine Spire | `16.5 m` | `spire-traverse` ← `sunny-blue` (`15.5–19.5`), `alpine-spire` ← `granite-gorge` (`15.5–19.5`), `spire-plunge` ← `icy-black` (`8.5–11`) | `terracedCliffs (35, 13)` / `alpineBowl (28, 20)` | `0.58 / 0.52 / 0.08 / 80%` · `spiky` |
| **8** | Glacier Chute | `10 m` | `glacier-moraine` ← `granite-gorge` (`15.5–19.5`), `glacier-chute` ← `icy-black` (`8.5–11`), `glacier-squall` ← `blizzard-ridge` (`12–14.5`) | `canyonWalls (30, 16)` / `chasm (36, 16, drop 22, rim 75)` | `0.14 / 0.82 / 0.00 / 95%` · `boulder` |
| **9** | Frostbite Run | `10 m` | `frostbite-ledge` ← `granite-gorge` (`9.5–12`), `frostbite-run` ← `icy-black` (`8.5–11`), **`frostbite-crevasse`** ← `blizzard-ridge` (`9–11.5`) | `chasm (36, 16, drop 22, rim 80)` / `terracedCliffs (34, 13)` | `0.44 / 0.58 / 0.04 / 92%` · `spiky` |
| **10** | Razorback Pass | `10 m` | `razorback-shelf` ← `granite-gorge` (`15.5–19.5`), `razorback-pass` ← `icy-black` (`8.5–11`), `razorback-storm` ← `blizzard-ridge` (`15.5–19.5`) | `terracedCliffs (38, 12)` / `chasm (40, 15, drop 22, rim 70)` | `0.10 / 0.90 / 0.00 / 98%` · `spiky` |
| **11** | Whiteout Wall | `17 m` | `whiteout-ice` ← `icy-black` (`8.5–11`), `whiteout-wall` ← `blizzard-ridge` (`15.5–19.5`) | `chasm (40, 15, drop 22, rim 85)` / `canyonWalls (38, 14)` | `0.34 / 0.56 / 0.00 / 100%` · `spiky` |
| **12** | Sunset Summit | `15 m` | **`summit-crevasse`** ← `icy-black` (`8.5–11`), `sunset-summit` ← `blizzard-ridge` (`13.5–16.5`) | `canyonWalls (40, 14)` / `chasm (42, 15, drop 22, rim 90)` | `0.08 / 0.92 / 0.00 / 100%` · `spiky` |

- **Campaign width variation:** Width is decoupled from difficulty: Level 1 is all extra-wide/wide, Level 2 opens narrow (`entryHalfWidthM: 10`, `startStageId: 'pinecrest-trail'`) and forks between wide `pinecrest-glade` and narrow `pinecrest-trail`, Levels 3 and 9 are all-narrow gauntlets, and Chapters 7–12 include wide blue and wide black runs (`razorback-storm`, `whiteout-wall`) alongside narrow chutes.
- **Localized narrow pinches:** Five green/blue non-chasm, non-crevasse campaign stages add `terrain.narrowPinch` (`1–2` pinches per eligible segment, `28 m` taper ramps): `pinecrest-trail` (`3.0–3.5 m` hw, `90–130 m`), `sunlit-basin` (`3.0–3.5 m` hw, `90–130 m`), `sunlit-valley` (`3.2–3.8 m` hw, `85–125 m`), `cedar-gully` (`3.2–3.8 m` hw, `85–125 m`), and `gorge-descent` (`3.5–4.0 m` hw, `80–115 m`). All other 27 campaign stages and all 5 Endless base stages omit `narrowPinch`.
- **Progressive tight turns (`terrain.tightTurns`):** Twelve narrow campaign stages introduce escalating tight-turn presets (preserving base-stage `bankedBermChance`): Band 1 climax Ch 3 (`sunlit-basin` playful, `sunlit-valley` & `sunlit-cut` crisp), Band 2 Ch 5 accent (`switchback-drop` crisp) & Ch 6 climax (`gorge-descent` & `gorge-crevasse` canyon), Band 3 Ch 8 accent (`glacier-chute` canyon) & Ch 9 climax (`frostbite-ledge` canyon, `frostbite-run` & `frostbite-crevasse` alpine), and Band 4 Ch 11 accent (`whiteout-ice` alpine) & Ch 12 finale (`summit-crevasse` summit). Band openers (Ch 1, 2, 4, 7, 10), wide breathers (`gorge-runout`, `sunset-summit`), and all 5 Endless base stages omit `tightTurns`.

- **Campaign crevasse restriction:** Glacial crevasses are restricted to the 3 bolded non-start fork-branch stages above (`gorge-crevasse` in Ch 6, `frostbite-crevasse` in Ch 9, and `summit-crevasse` in Ch 12), each guaranteeing a crevasse on every playable segment (`macroFeatureWeights: { crevasse: 1 }`). In `trailSegmentPlanner.ts` (`rollStageTerrainFeature()`), all feature rolls are guarded by positive stage weight and the length-2 Tier-1 cooldown ring (`applyTier1CooldownWeights` in `src/sim/segmentPacing.ts`) only suppresses candidates when more than one macro feature is eligible (falling back to `crevasse` on consecutive crevasse-stage segments). The `climax` `ChapterPhase` highlights crevasse branches without overriding stage weights. All other 29 campaign stages set `crevasse: 0`, and Endless Slopes base stages remain unchanged.

---

## Related Documentation

- [trail-generation-and-branching.md](./trail-generation-and-branching.md) — Stage definitions, campaign finite-depth trees, Goal Stage, progressive difficulty, and branching overview
- [terrain-and-worldgen.md](./terrain-and-worldgen.md) — Spine math, 5-module Model 3 `MountainField`, and `TrailLookaheadTree` details
- [gameplay-content-and-ui.md](./gameplay-content-and-ui.md) — Declarative content registries, skiers, input/tilt, HUD, and `DevPanel`
- [INDEX.md](./INDEX.md) — Master Knowledge Base index and core invariants
