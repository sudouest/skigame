---
title: Trail Types, Procedural Generation & Branching Overview
scope: High-level guide to StageDef trail types, Alpine Journey campaign trees, Goal Stage, progressive difficulty, fork selection, and TrailWindow lifecycle
tags: [trails, stages, campaign, worldgen, branching, forks, progressive-difficulty, layout, overview]
source_files:
  - src/content/types.ts
  - src/content/stages.ts
  - src/content/campaignLevels.ts
  - src/content/gameplayTuning.ts
  - src/sim/trailSpine.ts
  - src/sim/spine/
  - src/sim/trailSegment.ts
  - src/sim/segmentPacing.ts
  - src/sim/layoutEngine.ts
  - src/sim/layout/
  - src/sim/trailWindow.ts
  - src/sim/runModePolicy.ts
  - src/sim/trailSegmentPlanner.ts
  - src/sim/trailLookaheadBuilder.ts
  - src/sim/lookaheadTree.ts
  - src/main.ts
last_verified: 2026-12-31
---

# Trail Types, Procedural Generation & Branching Overview

## 1. Overview (How the Mountain Works)

`skigame` builds its mountain out of branching procedural trail segments instantiated from declarative trail-type definitions (**stages**) with deterministic seeded randomness.

The live game (`src/main.ts`) starts paused on the storybook cover (`overlayMode = 'cover'`) in **Alpine Journey** campaign mode (`gameMode: 'campaign'`, `campaignLevel: 1`, `startStageId: DEFAULT_ENTRY_STAGE_ID` `'powder-bowl'`, `progressiveDifficulty: false`), and players can also enter **Endless Slopes** (`gameMode: 'endless'`, `progressiveDifficulty: true`):

1. **Alpine Journey (`campaign`, default):** 12 curated levels across 4 bands (`badger`, `gnome`, `fox`, `jackalope`). Each level starts on a `175 m` entry segment, branches through a finite-depth tree (`treeDepth` 2–6), and converges onto a `125 m` **Goal Stage** with 3-way choice gates (`Replay`, `Next` / `Endless Slopes`, `Restart`).
2. **Endless Slopes (`endless`):** Runs with `progressiveDifficulty: true`, chaining **two segments per chosen stage** (`hasFork: false` → `hasFork: true`, ~500–640 m total) before splitting into two branches, while scaling width, pitch, obstacle spacing, and stage unlocks smoothly over 0–13 km.
3. **Structured Fork Selection vs. Weighted In-Trail Spawning:** Fork targets are selected from `forkTargets`, distance/campaign stage filters, and a **breather-vs.-intense pairing rule** with uniform random draws inside each group. Numeric weights control *in-segment* spawning of obstacles, 5 tiers of presents, ski ramps, and delivery zones.

---

## 2. Trail Type Definitions (`src/content/stages.ts`)

| Stage ID | Name & Badge | Pacing Role | Pitch (°) | Half-Width (m) | Left / Right Landscape | Weather | Allowed `forkTargets` |
| :--- | :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| `powder-bowl` | **Powder Bowl Meadow** (Green ●) | `breather` | `[11, 19]` | `[16, 20]` | `alpineBowl` / `alpineBowl` | `weather_sunny` | `sunny-blue`, `granite-gorge`, `icy-black` |
| `sunny-blue` | **Sunny Blue Run** (Blue ■) | `breather` | `[13, 22]` | `[14, 18]` | `rollingHills` / `rollingHills` | `weather_sunny` | `powder-bowl`, `granite-gorge`, `icy-black` |
| `granite-gorge` | **Granite Gorge** (Blue ■) | `intense` | `[19, 29]` | `[11, 14]` | `canyonWalls` / `canyonWalls` | `weather_crisp_mountain` | `powder-bowl`, `sunny-blue`, `icy-black`, `blizzard-ridge` |
| `icy-black` | **Icy Black Diamond** (Black ◆) | `intense` | `[25, 36]` | `[8.5, 11.5]` | `canyonWalls` / `chasm` (`22 m` drop) | `weather_crisp_mountain` | `powder-bowl`, `sunny-blue`, `granite-gorge`, `blizzard-ridge` |
| `blizzard-ridge` | **Blizzard Ridge** (Black ◆) | `intense` | `[24, 34]` | `[9.5, 12.5]` | `chasm` (`22 m` drop) / `alpineBowl` | `weather_blizzard` | `powder-bowl`, `sunny-blue`, `granite-gorge`, `icy-black` |

*(A non-forkable `GOAL_STAGE_ID` finish basin with pitch `[1.0, 1.5]°` and half-width `30 m` caps every Alpine Journey level.)*

---

## 3. Campaign Finite-Depth Trees & Goal Stage (`src/content/campaignLevels.ts`)

Each `CampaignLevelDef` configures a `CampaignTreeConfig` passed into `TrailWindow`:

- **Entry & Modifiers:** Opens with a `175 m` (`LEVEL_ENTRY_LENGTH_M`) quiet entry segment carrying the level's `extraHalfWidthM`, `pitchScale`, `obstacleSpacingScale`, and `creaturesEnabled` flags. Every chapter entry segment owns a chapter gate: Goal-Stage-spawned entries carry **Replay Chapter** / **Next Chapter** (or **Endless Slopes**) / **Begin Again** at `s = 0`, while all other chapter entries carry a **Chapter N** gate at `s = 28 m` (~2 s after push-off).
- **Bands & Depth:**
  - **Badger Band (Levels 1–3):** `treeDepth` 2–3, `powder-bowl` / `sunny-blue` / `granite-gorge`, wider & gentler slopes (bears disabled on Levels 1–2).
  - **Gnome Band (Levels 4–6):** `treeDepth` 3–4, introduces `icy-black`.
  - **Fox Band (Levels 7–9):** `treeDepth` 4–5, introduces `blizzard-ridge`.
  - **Jackalope Band (Levels 10–12):** `treeDepth` 5–6, full speed `icy-black` / `blizzard-ridge` runs.
- **Goal Stage (`125 m` × `±30 m`):** Displays the finish arch (`s = 4 m`) and stop target (`s = 68 m`). `TrailLookaheadTree` pre-generates seamless continuation entry trees behind all 3 choice lanes (`±18.5 m` and `0 m`), each starting with its own chapter gate at `s = 0` (also surfaced via `TrailWindowView.lookaheadLandmarks` during approach so gates never pop in on promotion).

---

## 4. Generating a Trail Instance & Branching Rules

- **Shape & Geometry (`TrailSpine`, `src/sim/trailSpine.ts` + `src/sim/spine/`):** Deterministic `new SeededRng(seed).fork('spine')` integrates segment length (`250–320 m`), 3 Gaussian S-curve lobes, pitch rollers, moguls, optional flattened `IslandDivider` (`1.35 m` high, `3.0–3.8 m` half-width), curvature clamp (`|k| * (hw + skirt) <= 0.395`), downhill cone (`|yaw| <= 60°`, seams `<= 48°`), and `avoidSpines` lateral repulsion.
- **Pacing & Layout (`SegmentPacingPlan`, `TrailSegment`, `LayoutEngine` + `src/sim/layout/`):** Single-owner immutable `SegmentPacingPlan` carries `forkContract`, `forkDifficultyRole`, `chapterPhase`, `courierEnvelope`, and length-2 `tier1CooldownHistory` from `TrailWindow` into `TrailSpine`, `TrailSegment`, and `LayoutEngine`. Independent salted per-track sub-RNGs populate `safeX`, `crestBrows`, ice/powder patches, `50 m` obstacle-free fork runways, `PacingDirector` delivery zones (`150–220 m`), weighted ramps (`gentle`/`standard`/`steep` traits) with parabolic aerial gift arcs, Golden Glow slalom gates, 5 tiers of presents, hazards, and bears.
- **Progressive Ramp (Endless Mode, `src/content/gameplayTuning.ts`):** `+7.5 m` opening extra half-width (over `12.5 km`), `0.78×` opening pitch (over `10 km`), `1.65×` opening obstacle spacing (over `13 km`), and distance-gated stage unlocks (`powder-bowl`/`sunny-blue` `0 m`, `granite-gorge` `2.5 km`, `icy-black` `6.5 km`, `blizzard-ridge` `10.5 km`).
- **QA Fork Modes (`TrailWindow`):** `DevPanel` switches `forkMode` between `'normal'` (standard selection), `'lock'` (repeats selected stage), and `'tour'` (cycles through all 5 stages).

---

## 5. Sliding Window, `RunModePolicy` & `TrailLookaheadTree` (`src/sim/trailWindow.ts`, `runModePolicy.ts`, `trailSegmentPlanner.ts`, `trailLookaheadBuilder.ts`, `lookaheadTree.ts`)

`TrailWindow` delegates mode-specific branching/depth/reachability rules to `RunModePolicy` (`CampaignRunModePolicy` vs. `EndlessRunModePolicy`), segment-planning/feature-rolling to `trailSegmentPlanner.ts`, and lookahead spine construction to `trailLookaheadBuilder.ts` + `TrailLookaheadTree` (an N-ary tree with pooled `LookaheadBranchSlots`). Once the skier crosses ~40 m (`DEFAULT_FORK_PRUNE_DISTANCE_M`, capped at 35% of branch length) into a chosen branch, pruned segments and unchosen Tier-1 lookahead spines retire into `ghostSpines` (up to `44` retained within `960 m`) so distant terrain never pops.

### Deterministic Replay & `RunCheckpoint` Foundation (`src/sim/runCheckpoint.ts`)

To support compact cross-quit checkpoints at **Chapter Start, Endless Start, Forks, and Goal Stage** (stationary push-off on resume, zero entity/bear/physics delta serialization):

- **Pure branch-driven topology:** `TrailWindow.promoteBranch()` always prunes `ghostSpines` from `chosen.sampleSpineFrame(pruneThreshold)` rather than live `(skierPosX, skierPosZ)`, so downstream `avoidSpines` repulsion and `nextSegmentId` allocation depend strictly on `(rootRecipe, branchSteps[])`.
- **Geometry-only replay:** `TrailWindow.reset(..., { deferSegmentCreation: true })` + `replayBranchSteps(steps)` advances spine topology without firing `onSegmentCreated` or `MountainField` rebuilds; `finalizeDeferredReset()` then rebuilds `elevationSpines` once at the final origin-rebased coordinates and bakes `[prev, curr, next*]`.
- **Delivery-gap continuity:** `TrailSegment` records `prevEndDeliveryGapM` / `endDeliveryGapM` and `LayoutEngine.seedSegmentEndDeliveryGap()` / `PacingDirector.seedSegmentEndDeliveryGap()` seeds `prev.prevSegmentId` before deferred baking so delivery cadence stays bit-identical while keeping `PacingDirector` / `LayoutEngine`'s existing `this.rng.fork(...)` layout streams untouched.
- **Zero-alloc latching & atomic restore:** `SkiSimulation` latches durable state into a pre-allocated `MutableRunCheckpoint` buffer on milestone events (`chapter_start`, `endless_start`, `fork`, `goal_stage` at rest) and exposes `getCheckpointSequence()`, `getLatestCheckpoint()`, and `restoreFromCheckpoint(cp)` (strict `validateRunCheckpoint()` + dry-run replay check via `skipInitialReset` before mutating live state). `src/sim/terrainContracts.ts` owns shared `GameMode`, `TrailForkMode`, and `TrailBranchSlot` types to keep imports acyclic, and `src/sim/contracts.ts` re-exports the public checkpoint API.

---

## 6. Related Documentation

- [piste-elements-and-parameters.md](./piste-elements-and-parameters.md) — Complete player-organized inventory of piste geometry, set-pieces, off-piste scenery, interactive elements, and parametric stage knobs
- [terrain-and-worldgen.md](./terrain-and-worldgen.md) — Spine math, 5-module Model 3 `MountainField`, and `TrailLookaheadTree` details
- [gameplay-content-and-ui.md](./gameplay-content-and-ui.md) — Content registries, controls, HUD, and `DevPanel`
- [physics-and-simulation.md](./physics-and-simulation.md) — Simulation loop, collaborators, Jolt WASM solver, and `LayoutEngine`
- [INDEX.md](./INDEX.md) — Master Knowledge Base index and core invariants
