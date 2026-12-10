---
title: Trail Types, Procedural Generation & Branching Overview
scope: High-level guide to StageDef trail types, seeded instance generation, progressive difficulty scaling, fork target selection, and TrailWindow lifecycle
tags: [trails, stages, worldgen, branching, forks, progressive-difficulty, layout, overview]
source_files:
  - src/content/types.ts
  - src/content/stages.ts
  - src/content/gameplayTuning.ts
  - src/sim/trailSpine.ts
  - src/sim/trailSegment.ts
  - src/sim/layoutEngine.ts
  - src/sim/trailWindow.ts
  - src/main.ts
last_verified: 2026-12-10
---

# Trail Types, Procedural Generation & Branching Overview

## 1. Overview (How the Mountain Works)

`skigame` builds an endless mountain out of a branching sequence of procedural trail segments. Each segment is instantiated from a declarative trail-type definition (**stage**), combined with deterministic seeded randomness so the same run seed reproduces the same terrain and layout.

Two important nuances distinguish how the live game behaves from a naive "fork after every weighted random segment" model:

1. **Two-Segment Runs Before Forking (in Progressive Mode):** In the main game (`src/main.ts`, which launches with `gameMode: 'sunset'`, `startStageId: 'powder-bowl'`, and `progressiveDifficulty: true`), each chosen stage runs for **two chained segments** (~250–320 m each, ~500–640 m total) before splitting into two branches. When `progressiveDifficulty` is `false`, every single segment ends in a fork.
2. **Structured Fork Selection vs. Weighted In-Trail Spawning:** Trail types at a fork are **not** picked using numeric probability weights per stage. Instead, `TrailWindow` uses curated transition lists (`forkTargets`), distance-based unlocks, and a **breather-vs.-intense pairing rule** with uniform random draws inside each group. Numeric weights *are* used extensively *inside* a segment to spawn obstacles, presents, ski ramps, and delivery zones.

---

## 2. Trail Type Definitions ("Stages")

Trail types are defined as pure declarative data via `StageDef` (`src/content/types.ts`) and registered in `src/content/stages.ts`. There are currently **5 trail types**:

| Stage ID | Name & Badge | Pacing Role | Pitch (°) | Half-Width (m) | Left / Right Landscape | Weather | Allowed `forkTargets` |
| :--- | :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `powder-bowl` | **Powder Bowl Meadow** (Green ●) | `breather` | `[11, 19]` | `[16, 20]` | `alpineBowl` / `alpineBowl` | `weather_sunny` | `sunny-blue`, `granite-gorge`, `icy-black` |
| `sunny-blue` | **Sunny Blue Run** (Blue ■) | `breather` | `[13, 22]` | `[14, 18]` | `rollingHills` / `rollingHills` | `weather_sunny` | `powder-bowl`, `granite-gorge`, `icy-black` |
| `granite-gorge` | **Granite Gorge** (Blue ■) | `intense` | `[19, 29]` | `[11, 14]` | `canyonWalls` / `canyonWalls` | `weather_crisp_mountain` | `powder-bowl`, `sunny-blue`, `icy-black`, `blizzard-ridge` |
| `icy-black` | **Icy Black Diamond** (Black ◆) | `intense` | `[25, 36]` | `[8.5, 11.5]` | `canyonWalls` / `chasm` (`22 m` drop) | `weather_crisp_mountain` | `powder-bowl`, `sunny-blue`, `granite-gorge`, `blizzard-ridge` |
| `blizzard-ridge` | **Blizzard Ridge** (Black ◆) | `intense` | `[24, 34]` | `[9.5, 12.5]` | `chasm` (`22 m` drop) / `alpineBowl` | `weather_blizzard` | `powder-bowl`, `sunny-blue`, `granite-gorge`, `icy-black` |

Each `StageDef` specifies:

- **Terrain profile (`terrain`):** Min/max ranges for downhill pitch (`pitchDeg`), curve strength (`curveStrength`), playable corridor `halfWidth`, outer `skirtWidth`, turn banking, mogul bumpiness, roller frequency/amplitude, ice/powder patch chances, ramp frequency, and slalom gate frequency.
- **Surrounding landscape (`landscape`):** Independent left and right off-piste terrain archetypes (`rollingHills`, `alpineBowl`, `canyonWalls`, or `chasm`).
- **Atmosphere (`weather` & `palette`):** Sky/snow/fog colors, sun/ambient lighting, wind drift, snow particle density, and visibility fog bounds (`>= 65 m`).
- **Content layout (`layout`):** Segment length bounds (`forkIntervalM`), mid-trail `islandDividerChance`, delivery zone cadence, scenery densities, and **weighted spawn tables** for obstacles, 5 tiers of presents, delivery zones, ski jump ramps, and patrolling creatures.
- **Pacing & branching (`pacingRole` & `forkTargets`):** Whether the stage serves as a calmer `breather` or high-intensity `intense` run, plus which stages are valid downstream branches.

---

## 3. Generating a Trail Instance

When a segment is created, a `SeededRng` derives deterministic sub-streams from the parent segment seed (`fork_left`, `fork_right`, or `fork_next`), splitting geometry (`new SeededRng(seed).fork('spine')`) from gameplay layout (`new SeededRng(seed).fork('gameplay')`) so pre-computed horizon geometry can be promoted identically.

### Layer 1 — Shape & Geometry (`TrailSpine`, `src/sim/trailSpine.ts`)

1. **Length & Width:** Picks segment length from `forkIntervalM` clamped to `250–320 m` (exact bounds `[max(250, min), min(320, max)]`) and rolls a base corridor half-width within the stage's `halfWidth` range.
2. **Curves, Hills & Moguls:** Generates 3 smooth Gaussian S-curve lobes, multi-harmonic downhill pitch rollers, and surface mogul wave phases.
3. **Optional Island Divider:** With probability `islandDividerChance` (on segments `>= 220 m`), spawns a `75–115 m` long, low (`1.35 m` high, `3.0–3.8 m` half-width) snow ridge down the middle of the trail, splitting it briefly into two contrasting surface lanes (such as `ice` vs. `packed` or `packed` vs. `powder`) before merging back together.
4. **Geometric Guardrails:**
   - Enforces a curvature safety clamp (`|k| * (halfWidth + skirtWidth) <= 0.395`) so inner turns never fold over themselves.
   - Keeps the trail inside a broad downhill cone (`|yaw| <= 60°` mid-segment, `<= 48°` at fork seams) with flat tangents and zero banking (`k = 0`, `bank = 0`) at segment start and end seams.
   - Applies lateral repulsion and height-sheet coupling against `avoidSpines` so twin fork branches and neighboring cousins diverge cleanly without crossing.

### Layer 2 — Gameplay & Content (`TrailSegment` & `LayoutEngine`)

1. **Safe Line & Surface Patches (`src/sim/trailSegment.ts`):**
   - Carves an invisible, reachable **`safeX`** spline from segment start to finish, steering smoothly around any Island Divider and toward fork openings.
   - Detects convex **crest brows** (`crestBrows`), marking a `26 m` blind-pocket buffer past each crest drop-off.
   - Sprinkles elliptical **ice** and **powder** patches roughly every `28 m` according to `icePatchChance` and `powderPatchChance`.
   - When the segment ends in a fork, places twin **`forkArch`** gates at `s = length` and reserves the final **`50 m`** (`FORK_RUNWAY_OBSTACLE_FREE_M`) as an obstacle-free fork runway.
2. **Weighted Content Placement (`LayoutEngine` & `PacingDirector`, `src/sim/layoutEngine.ts`):**
   - **Delivery Zones:** `PacingDirector` schedules guaranteed delivery stops every `150–220 m` continuously across segment/fork seams, picking `child_solo`, `sled_duo`, or `village_plaza` by stage weights.
   - **Ski Ramps & Aerial Arcs:** Evaluates `75 m` slots against `rampChance`, choosing among weighted ramp presets (`ski_ramp_gentle`, `ski_ramp_standard`, `ski_ramp_steep`) and suspending matching parabolic arcs of floating presents overhead.
   - **Slalom Flag Gates:** Evaluates `58 m` slots against `slalomGateChance` (passing through grants `6 s` of Golden Glow 2× pickup points).
   - **Obstacles, Presents & Bears:** Walks the segment picking rules by **weight** for obstacles (`boulder_small`, `boulder_large`, `pine_tree`), 5 present tiers (`gift_common` through `gift_deluxe`), and patrolling bears (`bear_patrol`).
   - **Safety Invariants:** Lethal hazards (`boulder_large`, `pine_tree`) are excluded from the `safeX` corridor, blind crest pockets, ramp landing zones, and the `50 m` pre-fork runway.

### Progressive Summit-to-Valley Scaling (`src/content/gameplayTuning.ts`)

When `progressiveDifficulty` is enabled, `PROGRESSIVE_DIFFICULTY_TUNING` smooths out the early mountain and gradually ramps up to full stage intensity over ~10–13 km:

- **Wider opening runs:** Adds `+7.5 m` extra half-width at `0 m`, tapering smoothly to `0 m` over `12,500 m`.
- **Gentler opening pitch:** Starts at `0.78×` stage pitch at `0 m`, easing to `1.0×` over `10,000 m`.
- **Sparser early obstacles:** Multiplies obstacle spacing by `1.65×` at `0 m`, tightening linearly to `1.0×` over `13,000 m`.
- **Delayed bears:** Holds back patrolling bears until cumulative distance reaches `650 m`.

---

## 4. Branching & Selecting the Next Two Trails

### When Forks Occur

```text
Progressive Mode (default live game):
  [ Stage A: Seg 1 (hasFork=false) ] ──straight──► [ Stage A: Seg 2 (hasFork=true) ] ──┬──► [ Left: Stage B Seg 1 ]
                                                                                         └──► [ Right: Stage C Seg 1 ]

Non-Progressive Mode (progressiveDifficulty=false):
  [ Stage A: Seg 1 (hasFork=true) ] ──┬──► [ Left: Stage B Seg 1 ]
                                      └──► [ Right: Stage C Seg 1 ]
```

- In **progressive mode**, entering a stage creates Segment 1 with `hasFork = false`. Its end flows straight into Segment 2 of the **same stage** (`hasFork = true`), which then widens smoothly and splits into two branches at twin entrance arches.
- In **non-progressive mode**, every `250–320 m` segment ends in a fork.

### How the Two Next Stage Types Are Picked (`pickForkTargets`, `src/sim/trailWindow.ts`)

At each forking segment, `pickForkTargets` chooses the left and right branch stage IDs in three steps:

1. **Candidate Pool (`forkTargets`):** Collects unique, valid stage IDs from the current stage's `forkTargets` array (stages never list themselves).
2. **Distance Unlocks (Progressive Mode):** Filters out stages whose `stageUnlockDistanceM` exceeds the run's upcoming cumulative distance:
   - `0 m`: `powder-bowl`, `sunny-blue`
   - `2,500 m`: `granite-gorge`
   - `6,500 m`: `icy-black`
   - `10,500 m`: `blizzard-ridge`
   *(If fewer than 2 candidates remain unlocked, unlocked fallback stages are added so early forks always offer both `powder-bowl` and `sunny-blue`.)*
3. **Pair Selection & Side Assignment:**
   - **2 eligible targets:** Uses both, flipping a 50/50 coin to assign left vs. right.
   - **3+ eligible targets with both roles present:** Splits candidates into `breather` and `intense` groups, picks **1 `breather` uniformly at random** and **1 `intense` uniformly at random**, then flips a 50/50 coin for left vs. right. *(This creates an intentional risk/reward choice at forks rather than relying on per-stage numeric weights.)*
   - **3+ eligible targets all sharing one role:** Picks 2 distinct targets uniformly at random and assigns sides 50/50.

---

## 5. Keeping the World Endless (`TrailWindow` Sliding Window)

To keep memory and terrain generation bounded over arbitrary distances, `TrailWindow` (`src/sim/trailWindow.ts`) maintains a **4-slot sliding window** of full gameplay segments paired with lightweight geometry lookahead and history:

- **Active Gameplay Window (4 slots):** `prev`, `curr`, `nextLeft`, and `nextRight` (or `nextLeft` only when `curr` is a straight Stage-1 → Stage-2 continuation).
- **Tier-1 & Tier-2 Horizon Lookahead:** Geometry-only `TrailSpine` lookaheads extend 1 fork deeper (`4` Tier-1 spines, promoted directly into `nextLeft`/`nextRight` with zero geometry changes when you advance) and 2 forks deeper (`8` Tier-2 spines forming an 8-rib fan for distant macro terrain).
- **Advancing & Pruning:** Once the skier skis ~40 m (`DEFAULT_FORK_PRUNE_DISTANCE_M`, capped at 35% of branch length) past a fork onto a chosen branch, that branch becomes `curr`, the unchosen branch and old `prev` are pruned into lightweight geometry-only **ghost spines** (up to 44 retained within 960 m) so nearby terrain never pops, and new lookahead branches are generated ahead.

---

## 6. Related Documentation

- [terrain-and-worldgen.md](./terrain-and-worldgen.md) — Low-level spine math, Model 3 heightfield blending, macro sheets, and terrain parity details
- [gameplay-content-and-ui.md](./gameplay-content-and-ui.md) — Content registries (characters, hazards, presents, delivery zones, scenery), input, and HUD
- [physics-and-simulation.md](./physics-and-simulation.md) — Simulation step loop, 3D ski physics, Jolt WASM contact solver, and `LayoutEngine` invariants
- [INDEX.md](./INDEX.md) — Master Knowledge Base index and core architectural invariants
