---
title: Piste Elements, Features & Parametric Reference
scope: Complete player-organized inventory of everything that shapes, borders, and populates a piste, with parametric knobs and comparison across all 5 playable pistes plus Finish Basin
tags: [pistes, stages, features, obstacles, presents, delivery-zones, creatures, scenery, landscape, weather, parameters, inventory]
source_files:
  - src/content/types.ts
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
  - src/sim/crevasseFissure.ts
  - src/sim/trailWindow.ts
  - src/sim/layoutEngine.ts
  - src/sim/terrainFieldMath.ts
  - src/sim/sceneryCellStore.ts
  - src/render/three/spriteAtlas.ts
  - src/render/three/characterSpriteAtlas.ts
  - src/render/three/models/chapterGateModel.ts
  - src/render/three/models/snowBridgeModel.ts
  - src/render/three/models/rockModels.ts
last_verified: 2026-12-29
---

# Piste Elements, Features & Parametric Reference

This document inventories everything that defines, shapes, borders, and populates a piste in `skigame`, organized in the way a player experiences a run — from the snow under their skis out to the valley walls, set-pieces, interactive elements, and weather.

Where an item has a parametric knob in the stage/content definitions, the corresponding parameter is noted alongside it (primarily defined in `src/content/types.ts`, `src/content/stages.ts`, `src/content/sceneryRules.ts`, `src/content/hazards.ts`, `src/content/deliveryZones.ts`, `src/content/presents.ts`, `src/content/creatures.ts`, `src/content/campaignLevels.ts`, `src/content/goalVillage.ts`, and `src/content/gameplayTuning.ts`).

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
  - **Outer Shoulder (`skirtWidth`):** Transition envelope beyond the piste edge (also constrains maximum safe curvature).
  - **Curvature (`curveStrength` `[min, max]`):** Strength of the 3 sweeping S-curve lobes generated per segment.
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

*Big sculpted geography carved directly into a piste (`StageDef.terrainFeatures`, built in `src/sim/trailSpine.ts`, `src/sim/crevasseFissure.ts`, and `src/sim/trailWindow.ts`).*

### A. Headline Set-Pieces *(at most one rolled per segment via `macroFeatureWeights`, alongside `none` for a clean open run)*

1. **Center Island Divider (`islandDivider`):**
   - A raised central snow ridge (`1.25 m` high, `3.0–3.8 m` half-width) that splits the piste into two side-by-side lanes with contrasting snow surfaces (e.g., icy vs. packed, or packed vs. powder).
2. **Glacial Crevasse (`crevasse`):**
   - A deep, jagged, ice-walled fissure (up to `32 m` deep, `28 m` across) slicing across the piste and flanking mountainsides. Crossed in one of two ways (50/50 roll, positioned laterally away from any chasm side):
     - **Bridge Crossing (`bridge`):** A rideable snow-blanketed bridge (`6.2 m` wide) with guardrails, flared snow aprons, and snow-capped timber gable portals, in two distinct architectures:
       - **Suspension Bridge (`suspension`):** Gently sagging deck (`-1.35 m` camber) with cables and rustic planks.
       - **Timber Arch Bridge (`arch`):** Crowned arched deck (`+1.15 m` camber) on timber supports.
     - **Big-Air Jump Crossing (`jump`):** A steep kicker ramp positioned at the lip to launch straight over the abyss.
3. **Split Shelf (`splitShelf`):**
   - Splits the piste lengthwise into two stepped terraces (`3.4 m` height difference, left or right side higher): an upper packed-snow shelf, a powdery transition lip, and a lower glacier-ice trough.
4. **Side Spur Loop (`sideSpur`):**
   - A bonus side path that peels off a non-chasm flank of the piste, curves around a dense **pine-tree island**, and smoothly rejoins `240–360 m` downhill. Stocked with weaving higher-tier presents and tilted 2× gates. Configured by `sideSpurThemeWeights`:
     - **Tree-Lined Halfpipe Spur (`treeHalfpipe`):** A sculpted U-bowl superpipe pocket with wall-tilted 2× gates, weaving gifts, and up to one floor-patrolling bear.
     - **Powder Gully Spur (`powderGully`):** A `2.5 m`-deep pillowy powder trough with weaving gifts and 2× gates.
5. **Main-Piste Halfpipe (`halfpipe`):**
   - A full U-bowl superpipe (up to `4.15 m`-tall curved walls topped with a powder lip) carved straight into the main run, featuring a wall/center-aligned 2× gate, full-bowl weaving presents, and a floor-clamped bear (or small boulder if bears are off).
   - *Note:* Fully implemented and parametrically supported in `macroFeatureWeights`, though currently set to `0`/omitted on the 5 default stages.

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
  5. **Terraced Cliffs (`terracedCliffs`):** Stepped geological staircase cliffs alternating flat snow ledges (`6 m` steps) with sheer dark-granite risers. *(Implemented in `src/sim/terrainFieldMath.ts` and valid in `LandscapeProfile`, currently unused by the 5 default stages.)*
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
| **Powder Bowl Meadow** | Green ● · Breather | `11–19°` · `16–20 m` | Alpine Bowl / Alpine Bowl | Sunny · `boulder` | Side Spur `40%`, Split Shelf `19%`, Divider `15%`, None `26%` · Berms `28%` | `0.65 / 0.15 / 0.28` · `12%` frost |
| **Sunny Blue Run** | Blue ■ · Breather | `13–22°` · `14–18 m` | Rolling Hills / Rolling Hills | Sunny · `boulder` | Side Spur `32%`, Divider `20%`, Crevasse `18%`, Split Shelf `12%`, None `18%` · Berms `32%` | `0.55 / 0.25 / 0.22` · `20%` frost |
| **Granite Gorge** | Blue ■ · Intense | `19–29°` · `11–14 m` | Canyon Walls / Canyon Walls | Crisp Mtn · `boulder` | Side Spur `28%`, Crevasse `24%`, Divider `22%`, Split Shelf `12%`, None `14%` · Berms `38%` | `0.32 / 0.72 / 0.12` · `45%` frost |
| **Icy Black Diamond** | Black ◆ · Intense | `25–36°` · `8.5–11.5 m` | Canyon Walls / Chasm (`22 m`) | Crisp Mtn · `spiky` | Crevasse `26%`, Side Spur `24%`, Divider `22%`, Split Shelf `16%`, None `12%` · Berms `35%` | `0.35 / 0.55 / 0.10` · `65%` frost |
| **Blizzard Ridge** | Black ◆ · Intense | `24–34°` · `9.5–12.5 m` | Chasm (`22 m`) / Alpine Bowl | Blizzard · `spiky` | Side Spur `28%`, Crevasse `24%`, Divider `20%`, Split Shelf `14%`, None `14%` · Berms `38%` | `0.28 / 0.65 / 0.08` · `85%` frost |

*(Plus the non-forking **Finish Basin** (`goal-basin`): `1–1.5°`, `30 m` half-width, alpine bowls, sunny weather, and the growing Alpine Village.)*

---

## Related Documentation

- [trail-generation-and-branching.md](./trail-generation-and-branching.md) — Stage definitions, campaign finite-depth trees, Goal Stage, progressive difficulty, and branching overview
- [terrain-and-worldgen.md](./terrain-and-worldgen.md) — Spine math, 5-module Model 3 `MountainField`, and `TrailLookaheadTree` details
- [gameplay-content-and-ui.md](./gameplay-content-and-ui.md) — Declarative content registries, skiers, input/tilt, HUD, and `DevPanel`
- [INDEX.md](./INDEX.md) — Master Knowledge Base index and core invariants
