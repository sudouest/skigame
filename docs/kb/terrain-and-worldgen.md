---
title: Terrain Generation, Trail Topology & MountainField Heightfield
scope: TrailSpine, TrailSegment, TrailWindow + TrailLookaheadTree, 5-module MountainField, TerrainFieldView, MountainSurfaceSampler, precision & caching
tags: [terrain, worldgen, splines, trail-window, lookahead, forks, mountain-field, heightfield, surface-sampler, model3]
source_files:
  - src/core/noise.ts
  - src/sim/trailSpine.ts
  - src/sim/spine/
  - src/sim/trailSegment.ts
  - src/sim/trailWindow.ts
  - src/sim/runModePolicy.ts
  - src/sim/trailSegmentPlanner.ts
  - src/sim/trailLookaheadBuilder.ts
  - src/sim/lookaheadTree.ts
  - src/sim/segmentPacing.ts
  - src/sim/mountainField.ts
  - src/sim/terrainFieldMath.ts
  - src/sim/terrainClearanceCache.ts
  - src/sim/terrainMacroCache.ts
  - src/sim/terrainStripEvaluator.ts
  - src/sim/surfaceSampler.ts
  - src/sim/layoutEngine.ts
  - src/sim/layout/
  - src/sim/contracts.ts
last_verified: 2026-12-31
---

# Terrain Generation, Trail Topology & `MountainField` (Model 3)

## 1. End-to-End Terrain Architecture

```text
TrailWindow (src/sim/trailWindow.ts)
 ├── Policy & Planning:       RunModePolicy (runModePolicy.ts) + trailSegmentPlanner.ts + trailLookaheadBuilder.ts
 ├── Active Gameplay Slots:   [prev] ─► [curr] ─┬─► [nextLeft]   (and nextRight, or 3-way Goal choice gates)
 │                                              └─► [nextRight]  (TrailSegment = TrailSpine + safeX + patches + landmarks)
 ├── Tier-1 & Tier-2 Lookahead (TrailLookaheadTree: pooled N-ary branch slots indexed by parent ID)
 │     ├── tier1Spines: geometry-only TrailSpine children of active next segments (~500–600 m ahead)
 │     └── tier2Spines: geometry-only grandchildren (8-rib umbrella fan or Goal-Stage 3-way continuations)
 └── ≤44 Ghost History:       [ghostSpines] (pruned active + unchosen Tier-1 spines, pruned > 960 m AABB dist)
        │
        ▼ (rebuildElevationSpines() BEFORE onSegmentCreated; topology listeners notified)
MountainField (src/sim/mountainField.ts — facade over 4 focused terrain modules, implements TerrainFieldView)
 ├── terrainFieldMath.ts       (constants, corridor/rim math, landscape resolvers, grid texel weights)
 ├── terrainClearanceCache.ts  (incremental cross-spine corridor & downstream extension clearance masks)
 ├── terrainMacroCache.ts      (16 m macro-node + open-leaf extension caches & dual-order macro evaluation)
 └── terrainStripEvaluator.ts  (vectorized 1D clipmap strip fast-path: 256×1 / 1×256, zero hot-loop allocs)
        │
        ├──► MountainSurfaceSampler (src/sim/surfaceSampler.ts) ──► SkiPhysics, CameraRig, CreatureSystem, LayoutEngine
        └──► TerrainFieldView.sampleColumnGrid(...) / ClipmapDataStore + SceneryCellStreamer + LandmarkStreamer (via trailWindowIterators.ts in src/render/three/)
```

---

## 2. `TrailSpine` (`src/sim/trailSpine.ts` + `src/sim/spine/`)

Pure geometry and piste evaluator (zero gameplay entities), shared by active `TrailSegment`s, `TrailLookaheadTree` Tier-1/Tier-2 spines, and `ghostSpines`. Decomposed into a thin facade (`trailSpine.ts`) over 7 acyclic modules under `src/sim/spine/`: `spineConstants.ts`, `halfpipeGeometry.ts`, `sideSpurGeometry.ts`, `tightTurns.ts`, `spineIntegrator.ts`, `corridorAndMacroBuilder.ts`, and `pisteSurfaceEvaluator.ts`.

### Precomputed Tables (`Float64Array` positions for 50 km rebase precision)
- **Spine LUT (`SPINE_LUT_STEP_M = 1.0`):** Midpoint-integrated `(posX, posY, posZ, yawRad, pitchRad, bankRad, curvature, halfWidth, dividerHalfWidth)` every `1 m`.
- **Centerline Polyline (`POLYLINE_SPACING_M = 3.0`):** Derived from the 1 m LUT (zero trig) for fast `projectXZ`.
- **Macro Nodes (`MACRO_NODE_STEP_M = 16`, `MACRO_LEAF_EXTENSION_M = 224`):** Midpoint-spaced `16 m` nodes plus straight tangent-projected open-leaf extensions `224 m` upstream (when `!hasUpstreamParent`) and downstream (controlled by `setHasDownstreamChildren(!hasChildren)`).
- **Corridor Side Chains (`CORRIDOR_NODE_STEP_M = 12`, `CORRIDOR_MAX_AMP_TO_RADIUS = 0.70`):** Left/right `12 m` capsule chains with medial-safe inner-turn clamping `dEff <= 0.70 * cos(pitch) / |k(s)|`, concave inner-turn amplitude attenuation (`normalY >= 0.38`), and bounded chasm far-rim nodes.
- **2D AABB:** `boundsMin/MaxX/Z` padded by `maxHalfWidth + skirtWidth + 2`.

### Up-Locked Yaw-Pitch-Bank Frame & Guardrails (G1 / G2 / G3)
Never uses Frenet-Serret (flips 180° at S-curve inflections):
- `bank = clamp(bankingFactor * k * 18.0, -0.28, 0.28)` smoothed via EMA.
- **Curvature & Downhill Cone:** Sums 3 Gaussian S-curve lobes + fork separation, tapers `k = 0, bank = 0` at `s = 0` and `s = length`, enforces `|yaw| <= 60°` (`<= 48°` at fork seams), and clamps `|k| <= 0.395 / max(1, hw + skirtWidth)`.
- **G1 (Delayed Fork Pitch Divergence):** Locks child pitch to `startPitchRad` over `smootherstep(18, 56, s)` and applies neighbor `pitchBiasRad` strictly after `s > 18 m`.
- **G2 (Divergence Floor & `avoidSpines` Repulsion):** Enforces lateral divergence floor, deterministic `avoidSpines` repulsion with PD damping & EMA smoothing, and cliff-only vertical sheet coupling.
- **G3 (Flattened `IslandDivider`):** `maxHeight = 1.35 m`, `maxHalfWidth ∈ [3.0, 3.8] m` (`normalY >= 0.74`).

---

## 3. `TrailSegment` (`src/sim/trailSegment.ts`)

Composes a `TrailSpine` (adopting an existing lookahead spine with **0-delta geometry** via `config.existingSpine`) and seeds gameplay metadata via `new SeededRng(seed).fork('gameplay')`:
- **`crestBrows`:** Convex pitch drop-offs (`[brow, brow + 26]` blind-pocket clearance for lethal obstacles).
- **`patches`:** Elliptical `ice` / `powder` patches (~28 m cadence).
- **`safeX(s)`:** `2.0 m` LUT steering around `IslandDivider`s and toward fork openings.
- **Fork Gates & Goal Stage:** Emits twin `forkArch` requirements at `s = length` (`FORK_RUNWAY_OBSTACLE_FREE_M = 50`) on forking segments. The `125 m` × `±30 m` campaign finish basin (`isGoalStage = true`) emits only the Finish Arch (`s = 4 m`) and hosts the stop target (`s = 68 m`). Goal-Stage-spawned `isLevelEntry` segments own their `s = 0` choice gates (`Replay Chapter`, `Next Chapter` / `Endless Slopes`, `Begin Again`, surfaced via `TrailWindowView.lookaheadLandmarks` during approach), while all other campaign chapter `isLevelEntry` segments own a `Chapter N` gate at `s = 28 m` (`CHAPTER_START_GATE_S`).

---

## 4. `TrailWindow` (`src/sim/trailWindow.ts`), `RunModePolicy` & `TrailLookaheadTree`

Decomposed cleanly into:
- **`runModePolicy.ts`:** Strategy interface (`RunModePolicy`) isolating `CampaignRunModePolicy` (finite-depth trees, Goal Stage, `ChapterPhase` arc, `CourierReachabilityEnvelope`) vs. `EndlessRunModePolicy` (progressive ramp, 240 s day–night cycle, full `Badger..Jackalope` envelope).
- **`trailSegmentPlanner.ts`:** Pure deterministic segment-creation helpers (fork-target selection, `SegmentPacingPlan` construction, feature rolls via the length-2 Tier-1 cooldown ring).
- **`trailLookaheadBuilder.ts`:** Builds Tier-1/Tier-2/Goal-Stage 3-way lookahead spines and side spurs cleanly outside `TrailWindow`'s active-slot state machine.
- **`lookaheadTree.ts`:** Pooled N-ary tree indexing `LookaheadBranchSlots` (`left`, `center`, `right`) by parent ID.

- **Active Window & Modes:** Manages `prev`, `curr`, and outgoing branch slots (`nextLeft`, `nextRight`, or straight-through `nextLeft` in progressive 2-segment runs and level entry segments). Supports:
  - **Campaign finite-depth trees (`CampaignTreeConfig`):** Opens on a `175 m` entry segment (`LEVEL_ENTRY_LENGTH_M`), branches up to `treeDepth`, converges smoothly onto the `125 m` **Goal Stage**, and projects seamless 3-way continuation trees (`replay`, `next`, `restart`) beyond the choice gates.
  - **Endless / Progressive mode:** Infinite branching (`progressiveDifficulty = true` chains 2 same-stage segments before forking).
  - **QA `forkMode`:** `'normal'` (standard selection), `'lock'` (repeats current stage), `'tour'` (cycles through all stages deterministically).
- **`TrailLookaheadTree`:** Extracted strongly-typed N-ary tree indexing pooled `LookaheadBranchSlots` (`left`, `center`, `right`) by parent segment/spine ID, exposing flat `tier1Spines` and `tier2Spines` arrays with zero per-advance slot churn.
- **Ghost Spine History:** Pruned `prev`, unchosen branches, and unchosen Tier-1 spines remain in `_ghostSpines` (`MAX_GHOST_SPINES = 44`, `GHOST_SPINE_PRUNE_DISTANCE_M = 960 m`), restoring `setHasDownstreamChildren(false)` when a ghost loses its last surviving child so no truncated ridge stubs appear inside fog range.
- **S6 Ordering Guarantee:** `reset()` and `advanceFork()` always run `rebuildElevationSpines()` and notify topology listeners **before** firing `onSegmentCreated`.

---

## 5. 5-Module `MountainField` Heightfield (Model 3)

Decomposed cleanly into 5 headless, zero-alloc modules implementing `TerrainFieldView`:

| Module (`src/sim/`) | Role |
| :--- | :--- |
| `mountainField.ts` | Public `TerrainFieldView` facade (`evaluate`, `evaluateHeight`, `evaluateColumn`, `sampleColumnGrid`, `fieldRevision`, `dirtyRects`, `ackDirtyRects`, `stageIdTable`, `setOriginOffset`, `shiftOrigin`). |
| `terrainFieldMath.ts` | Shared constants (`PISTE_*`, `MACRO_*`, `OUTER_RIM_*`, `ROCK_SLOPE_NORMAL_Y_THRESHOLD`), corridor scalar accumulation, `computePisteHeightBlendW` (`K = 0.31`), `evaluateOuterValleyRim`, `evaluateAlpineUndulation`, landscape resolvers, and grid texel surface weight encoding. |
| `terrainClearanceCache.ts` | `TerrainClearanceCache`: incremental cross-spine corridor and open-leaf downstream extension clearance masks keyed by topology `fieldRevision` (zero hot-loop allocations). |
| `terrainMacroCache.ts` | `TerrainMacroCache`: precomputed coarse `16 m` macro-node and `224 m` open-leaf extension caches, in-place `shiftOrigin(...)` preserving valid cached nodes across 128 m rebases, and dual-order inverse-distance macro sheet evaluation (including relative-window `[120, 180] m` far-field handoff over unclipped `allSpines`). |
| `terrainStripEvaluator.ts` | `TerrainStripEvaluator`: vectorized 1D clipmap strip fast-path (`256×1` or `1×256`, `skipNormals = true`) backed by pre-allocated typed arrays. |

### Evaluation Pipeline
1. **Pass 1 — Inverse-Barrier Piste Blending:** Interior-core lock (`coreW`) + rational `C^1/C^2` shoulder blend (`heightBlendW = 0.31 * w / (1 - 0.69 * w)`).
2. **Pass 2A — Dual-Order Inverse-Distance Macro Sheet:** Evaluates `TerrainMacroCache` `16 m` nodes + `224 m` open-leaf extensions (with `downExtClear` masking) and blends smoothly into far-field `allSpines` beyond `120 m`.
3. **Pass 2B — Curvature-Clamped Corridor Capsules & Outer Rim:** Evaluates `(1 - q)³` side chains modulated by `fbm2D` / `C²` `smoothRidgedNoise2D`, scaled by `TerrainClearanceCache`, plus subtle `3.2 m` alpine undulation and flat-topped outer valley rim (`110..200 m`).

---

## 6. `MountainSurfaceSampler` (`src/sim/surfaceSampler.ts`)

Zero-allocation bridge combining `TrailWindow.projectActiveWindow` and `MountainField.evaluate`, caching spines across `±10 m` keyed by `fieldRevision` + `originOffset` and computing true steepest-descent `fallLine{X,Y,Z}` (`-∇H` tangent projection) alongside trail `tangent`.

---

## 7. Gotchas / Don't Break

- **Module-local `_`-prefixed snapshots in terrain hot loops:** In `mountainField.ts`, `terrainFieldMath.ts`, `terrainMacroCache.ts`, and `terrainStripEvaluator.ts`, imported constants and pure helpers called inside inner loops are snapshotted to `_`-prefixed module-local `const`s (e.g., `const _clamp = clamp;`) so Vite's unbundled SSR module runner in Vitest does not execute live ESM getter lookups millions of times per test (which otherwise causes `mountainField.test.ts` and `soak50km.test.ts` to regress sharply).
- **Never omit `TrailLookaheadTree` spines or `ghostSpines` from `elevationSpines`:** Removing them causes visible macro elevation pops inside the fog radius.
- **Keep `TrailSegment` gameplay RNG isolated via `.fork('gameplay')`** so promoting a lookahead spine produces bit-identical geometry.
- **Keep `originOffsetX/Y/Z` synchronized:** `MountainField.shiftOrigin(dx, dy, dz)` delegates to `TerrainMacroCache.shiftOrigin(...)` to translate cached macro nodes in place without rebuilding, and keeps `originOffsetX/Y/Z` synchronized with `TerrainStripEvaluator` on every rebase.
